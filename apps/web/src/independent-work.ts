import { api } from "./api.js";
import { isDesktopClient, requestDesktopBridge } from "./desktop-client.js";
import {
  isBrowserExtensionDetected,
  requestExtensionBridge,
} from "./browser-extension-client.js";
import {
  KNOWN_SITE_PREFIXES,
  type EmbeddedStepDecision,
} from "./embedded-browser-agent.js";

type BrowserMode = "desktop" | "extension";
export type WorkSetupAction = "resume" | "connect" | "manage" | "setup";
export type IndependentWork =
  | { kind: "web"; mode: BrowserMode; url: string; instruction: string }
  | { kind: "worker"; id: string; name: string; instruction: string }
  | {
      kind: "child";
      host: string;
      name: string;
      instruction: string;
      expected?: string;
    }
  | { kind: "tools"; tool: "inventory" | "panel" | "child" | "vm" }
  | { kind: "blocked"; reason: string; next?: WorkSetupAction };
type Device = {
  id: string;
  name: string;
  online: boolean;
  crossWindowAuthorized?: boolean;
};
type Options = {
  enabled: boolean;
  desktop: boolean;
  extension: boolean;
  autoChild?: boolean;
  smartApps?: boolean;
  devices: Device[];
  preferred?: string;
  local?: string;
};

export function localChildPlan(
  instruction: string,
  options: Options,
): IndependentWork | undefined {
  if (!options.enabled || !options.desktop || !options.autoChild) return;
  const host = options.devices.find((d) => d.id === options.local);
  const preferred = options.devices.find((d) => d.id === options.preferred);
  if (preferred && preferred.id !== host?.id) {
    // A previously selected remote machine must not be silently replaced.
    if (!host || preferred.name !== "AI子会话 · " + host.name) return;
  }
  if (
    !host?.online ||
    !host.crossWindowAuthorized ||
    /^AI(?:子会话|虚拟机) · /.test(host.name)
  )
    return {
      kind: "blocked",
      reason: "请先连接本机并允许小序操作。",
      next: "connect",
    };
  if (!instruction.trim()) return { kind: "tools", tool: "child" };
  const name = "AI子会话 · " + host.name;
  return {
    kind: "child",
    host: host.id,
    name,
    instruction: "在我的电脑上" + instruction.trim(),
    ...(preferred?.name === name ? { expected: preferred.id } : {}),
  };
}

export function independentRoute(
  input: string,
  options: Options,
): IndependentWork | undefined {
  const text = input.trim().replace(/^(?:请帮我|帮我|请)\s*/u, "");
  // Keep unqualified app commands on their original route. Only a known website
  // followed by an explicit page action can opt into the automatic browser route.
  const plain = text.match(/^(?:打开|访问)\s*(.+)$/u);
  if (
    plain &&
    options.enabled &&
    (options.desktop || options.extension) &&
    KNOWN_SITE_PREFIXES.some(([pattern]) => {
      const site = plain[1].match(pattern);
      return (
        site &&
        /^[，,、\s]*(?:然后|并|再|帮我)?(?:搜索|查找|查一下|翻页|查看|看下|看看|读取|总结|向下滚动|播放|放一首|放一下|听|刷|找一下|找)/u.test(
          plain[1].slice(site[0].length),
        )
      );
    })
  )
    return independentRoute("后台" + text, options);
  const worker = text.match(
    /^(?:(?:在|用)\s*)?AI\s*(桌面|子会话|虚拟机|虚拟电脑)[里上中]?[，,、\s]*([\s\S]*)$/iu,
  );
  const web = text.match(
    /^(后台|独立浏览器|用独立浏览器|用\s*Chrome|用\s*Edge|用浏览器扩展)\s*(?:打开|访问)\s*(.+)$/iu,
  );
  const tool = /^(?:打开)?(?:独立工作空间|AI工作空间)$/iu.test(text)
    ? "panel"
    : /^(?:后台)?(?:生成|导出|制作)(?:本地)?文件清单$/u.test(text)
      ? "inventory"
      : /^打开\s*AI\s*(?:子会话|桌面)$/iu.test(text)
        ? "child"
        : /^打开AI(?:虚拟机|虚拟电脑)$/iu.test(text)
          ? "vm"
          : undefined;
  if (!worker && !web && !tool) {
    if (
      /^(?:后台打开|后台访问|用独立浏览器|独立浏览器|用\s*Chrome|用\s*Edge|用浏览器扩展)/i.test(
        text,
      )
    )
      return {
        kind: "blocked",
        reason: "请写明目标，例如「后台打开百度搜索服装」。",
      };
    return;
  }
  if (tool) return { kind: "tools", tool };
  if (!options.enabled)
    return {
      kind: "blocked",
      reason: "自动接管已暂停。恢复后再发送，未切换到前台。",
    };
  if (worker) {
    const prefix = worker[1].startsWith("虚拟") ? "AI虚拟机 · " : "AI子会话 · ";
    if (prefix === "AI子会话 · ") {
      const child = localChildPlan(worker[2], options);
      if (child) return child;
    }
    const matches = options.devices.filter(
      (d) =>
        d.id !== options.local &&
        d.name.startsWith(prefix) &&
        d.online &&
        d.crossWindowAuthorized,
    );
    const bound = options.devices.find(
      (d) => d.id === options.preferred && d.name.startsWith(prefix),
    );
    const device = bound
      ? matches.find((d) => d.id === bound.id)
      : matches.length === 1
        ? matches[0]
        : undefined;
    if (!device || !worker[2].trim())
      return {
        kind: "blocked",
        reason:
          "请先连接并选择独立电脑，再写明操作内容。本次不会使用当前桌面。",
        next: matches.length ? "manage" : "setup",
      };
    return {
      kind: "worker",
      name: device.name,
      id: device.id,
      instruction: "在我的电脑上" + worker[2].trim(),
    };
  }
  if (!web || text.length > 1500)
    return { kind: "blocked", reason: "后台浏览指令过长或目标无效。" };
  const mode: BrowserMode =
    /chrome|edge|扩展/i.test(web[1]) || (web[1] === "后台" && !options.desktop)
      ? "extension"
      : "desktop";
  if (mode === "extension" ? !options.extension : !options.desktop)
    return {
      kind: "blocked",
      reason:
        mode === "extension"
          ? "请在已安装小序扩展 1.1 的 Chrome 或 Edge 中使用工作台。"
          : "请升级到支持独立浏览的 Windows 客户端。",
      next: "manage",
    };
  const target = web[2].trim();
  const direct = target.match(
    /^((?:https:\/\/)?[a-z0-9-]+(?:\.[a-z0-9-]+)+(?:\/[^\s，,。]*)?)(?=$|[\s，,。])/i,
  );
  const known = KNOWN_SITE_PREFIXES.find(([re]) => {
    const match = target.match(re);
    return !!match && !/^[A-Za-z0-9.-]/.test(target.slice(match[0].length));
  });
  const url = direct
    ? /^https:\/\//i.test(direct[1])
      ? direct[1]
      : "https://" + direct[1]
    : known?.[1].url;
  if (url && url.length <= 2048) {
    try {
      const u = new URL(url);
      if (
        u.protocol === "https:" &&
        !u.port &&
        !u.username &&
        !u.password &&
        !u.hostname.endsWith(".") &&
        !url.includes("\\")
      )
        return { kind: "web", mode, url: u.href, instruction: text };
    } catch {
      /* reject malformed targets */
    }
  }
  return {
    kind: "blocked",
    reason: "请提供完整 HTTPS 网站地址，网址和操作间加空格。",
  };
}

export function workOptions() {
  return {
    desktop: isDesktopClient() && window.xutiDesktop?.independentWork === true,
    autoChild: isDesktopClient() && window.xutiDesktop?.autoChild === true,
    smartApps: isDesktopClient() && window.xutiDesktop?.smartApps === true,
    extension:
      !isDesktopClient() &&
      isBrowserExtensionDetected() &&
      supportsBackgroundTabs(
        document.documentElement.dataset.xutiExtensionVersion,
      ),
  };
}

export function supportsBackgroundTabs(version?: string) {
  if (!version || !/^\d+\.\d+(?:\.\d+){0,2}$/.test(version)) return false;
  const [major, minor] = version.split(".").map(Number);
  return major > 1 || (major === 1 && minor >= 1);
}

type Page = {
  url: string;
  title: string;
  textExcerpt: string;
  elements: { selector: string }[];
};
type Response = {
  ok: boolean;
  error?: string;
  loading?: boolean;
  revision?: string;
  page?: Page;
};
type Payload = {
  run: string;
  url?: string;
  action?: EmbeddedStepDecision;
  revision?: string;
  tool?: string;
};
type Command = "open" | "inspect" | "act" | "takeover" | "stop" | "tools";
type Driver = (op: Command, payload: Payload) => Promise<Response>;

function bridge(mode: BrowserMode): Driver {
  return (op, payload) => {
    if (mode === "extension")
      return requestExtensionBridge<Response>(
        "workspace." + op,
        payload,
        90000,
      );
    const native = window.chrome?.webview;
    if (!native || !workOptions().desktop)
      throw new Error("请使用支持独立工作空间的桌面客户端");
    return requestDesktopBridge<Response>(
      native,
      {
        action: "workspace-" + op,
        run: payload.run,
        url: payload.url,
        tool: payload.tool,
        step: payload.action,
        revision: payload.revision,
      },
      {
        timeout: 90000,
        timeoutMessage: "独立环境响应超时",
        failureMessage: "独立工作环境不可用",
        valid: (value) => typeof value?.ok === "boolean",
      },
    );
  };
}

export async function openWorkTools(tool: string) {
  const result = await bridge("desktop")("tools", {
    run: crypto.randomUUID(),
    tool,
  });
  if (!result.ok) throw new Error(result.error || "无法打开独立工作空间");
}

export function browserRun(
  intent: Extract<IndependentWork, { kind: "web" }>,
  note: (s: string) => void,
  current: () => boolean,
  driver: Driver = bridge(intent.mode),
  decide: (
    body: unknown,
    signal: AbortSignal,
  ) => Promise<EmbeddedStepDecision> = async (body, signal) => {
    const result = await api(
      "/my-workspace/assistant/browser/embedded-step",
      "POST",
      body,
      undefined,
      { signal },
    );
    return result.data ?? result;
  },
) {
  const run = crypto.randomUUID(),
    abort = new AbortController(),
    history: string[] = [];
  let finish: "stop" | "takeover" = "stop";
  let paused = false,
    generation = 0;
  const setPaused = (next: boolean) => {
    if (paused === next || abort.signal.aborted) return;
    paused = next;
    // Any pending decision describes the page before the pause. Read it again.
    if (next) generation++;
  };
  const guard = () => {
    if (abort.signal.aborted || !current())
      throw new Error("本次自动操作已结束，请核对最后一步。");
  };
  const delay = (ms: number) =>
    new Promise<void>((resolve) => setTimeout(resolve, ms));
  const cancel = (takeover = false) => {
    finish = takeover ? "takeover" : "stop";
    abort.abort();
    void Promise.resolve()
      .then(() => driver(finish, { run }))
      .catch(() => {});
  };
  async function execute() {
    try {
      guard();
      const hostname = new URL(intent.url).hostname;
      note("等待你允许访问 " + hostname);
      const opened = await driver("open", { run, url: intent.url });
      if (!opened.ok) throw new Error(opened.error || "网页未打开");
      const deadline = Date.now() + 600000;
      const ready = async () => {
        while (paused) {
          guard();
          if (Date.now() >= deadline)
            throw new Error("本次浏览授权已到期，请重新发送。");
          await delay(180);
        }
        guard();
      };
      for (let step = 1; step <= 8; step++) {
        await ready();
        const observed = generation;
        note("正在后台浏览 " + hostname + " · 第 " + step + " 步");
        let frame = await driver("inspect", { run });
        // A document can briefly lose its snapshot while replacing the DOM.
        // Retry reads only. Never replay clicks or text with an uncertain receipt.
        for (let i = 0; i < 30; i++) {
          const incomplete = frame.ok && !frame.error && (!frame.page || !frame.revision);
          if (!frame.loading && !(incomplete && i < 2)) break;
          if (!frame.loading) note("网页正在更新，正在重新读取…");
          await delay(400);
          await ready();
          if (observed !== generation) break;
          frame = await driver("inspect", { run });
        }
        guard();
        if (paused || observed !== generation) {
          step--;
          continue;
        }
        if (frame.loading || !frame.ok || !frame.page || !frame.revision) {
          return frame.error || "页面未就绪，请接手。";
        }
        const page = frame.page;
        if (new URL(page.url).origin !== new URL(intent.url).origin)
          throw new Error("页面已跨站，已停止");
        const action = await decide(
          { instruction: intent.instruction, page, history: [...history] },
          abort.signal,
        );
        guard();
        if (paused || observed !== generation) continue;
        if (action.kind === "done") return action.summary;
        if (action.kind === "navigate" || action.kind === "needs_user") {
          return "请接手核对 · " + action.reason;
        }
        if (
          "selector" in action &&
          !page.elements.some((item) => item.selector === action.selector)
        )
          throw new Error("已拒绝无对应控件的操作");
        const label =
          action.kind === "click"
            ? "点击网页控件"
            : action.kind === "type"
              ? "输入文字"
              : "滚动页面";
        note("正在" + label + " · 第 " + step + " 步");
        const result = await driver("act", {
          run,
          action,
          revision: frame.revision,
        });
        guard();
        if (!result.ok) {
          return result.error || "操作结果待核对";
        }
        history.push((action.kind + " · " + action.reason).slice(0, 290));
        await delay(750);
      }
      return "已到达 8 步上限，任务未确认完成，请接手核对。";
    } finally {
      await Promise.resolve()
        .then(() => driver(finish, { run }))
        .catch(() => {});
    }
  }
  return { execute, cancel, setPaused };
}
