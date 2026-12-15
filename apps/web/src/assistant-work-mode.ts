import {
  independentRoute,
  localChildPlan,
  type IndependentWork,
  type WorkSetupAction,
} from "./independent-work.js";
import { isNativeDesktopAppCommand } from "../../../packages/contracts/src/assistant-execution.js";
import {
  desktopEntryGuidance,
  desktopEntryIntent,
  desktopFolderCreationRequest,
  desktopFolderCompoundRequest,
} from "../../../packages/contracts/src/desktop-folder-creation.js";
import { parseAssistantSiteSearch } from "../../../packages/contracts/src/assistant-web-command.js";

export type WorkMode = "smart" | "independent" | "assist";
type Options = Parameters<typeof independentRoute>[1] & {
  native: boolean;
  route?: string;
  namedDevice?: string;
};
type Plan =
  | IndependentWork
  | {
      kind: "files";
      id: string;
      name: string;
      instruction: string;
      summary: string;
    }
  | { kind: "assist"; id: string; name: string; instruction: string };
const dedicated = /^AI(?:子会话|虚拟机) · /u;
const block = (reason: string, next?: WorkSetupAction): Plan => ({
  kind: "blocked",
  reason,
  next,
});
const paused = block("自动操作已暂停。恢复后请重新发送指令。", "resume");

// A protected draft can use the ordinary chat path but never automatic desktop
// routing, including an inferred continuation of a previous screen operation.
export function chatOnly(mode: WorkMode, enabled: boolean) {
  return !enabled || mode === "independent";
}

export function planWork(
  input: string,
  mode: WorkMode,
  opts: Options,
): Plan | undefined {
  const text = input.trim().replace(/^(?:请帮我|请你|帮我|请)\s*/u, "");
  if (!text) return;
  // Respect an explicit request to keep the foreground free, even in smart mode.
  const quiet = text.replace(
    /[，,。\s]*(?:请)?(?:不要|别|不)(?:影响|打扰)我(?:正常)?(?:使用|操作)?(?:这台)?(?:电脑)?[。！!\s]*$/u,
    "",
  );
  if (quiet !== text) {
    if (!opts.enabled) return paused;
    const plan = quiet && resolvePlan(quiet, quiet, "independent", opts);
    return (
      plan ||
      block("请说明要在后台处理的网页、文件或软件。当前桌面不会被操作。")
    );
  }
  return resolvePlan(input, text, mode, opts);
}

function resolvePlan(
  input: string,
  text: string,
  mode: WorkMode,
  opts: Options,
): Plan | undefined {
  const explicit =
    mode === "assist" && /^(打开|访问)/.test(text)
      ? undefined
      : independentRoute(text, opts);
  if (explicit) {
    if (explicit.kind === "blocked" && !opts.enabled) return paused;
    return explicit;
  }
  const app = isNativeDesktopAppCommand(text) || opts.route === "desktop";
  if (!opts.enabled) {
    if (app || opts.route === "browser" || mode === "assist") return paused;
    return;
  }
  // A complete, typed local operation needs neither a foreground desktop nor a VM.
  const entries = desktopEntryIntent(input);
  if (entries === "invalid") return block(desktopEntryGuidance.format);
  const compound = entries ? undefined : desktopFolderCompoundRequest(input);
  const filePlan = entries ?? compound ?? desktopFolderCreationRequest(input);
  if (filePlan) {
    if (!opts.enabled) return paused;
    const name = filePlan.deviceName?.trim().toLowerCase();
    const preferred =
      mode === "assist" && opts.native
        ? opts.local
        : (opts.preferred ?? opts.local);
    const matches = opts.devices.filter((d) =>
      name ? d.name.trim().toLowerCase() === name : d.id === preferred,
    );
    if (
      matches.length !== 1 ||
      (mode === "assist" && opts.native && matches[0].id !== opts.local)
    )
      return block("请先核对文件要保存在哪台电脑上。", "manage");
    const device = matches[0];
    if (!device.online || !device.crossWindowAuthorized)
      return block(
        "请连接并授权要保存文件的电脑。",
        device.id === opts.local ? "connect" : "manage",
      );
    const files = entries?.plan.textFileNames;
    const target =
      "桌面" +
      (filePlan.plan.parentName ? " / " + filePlan.plan.parentName : "");
    const numbered = files?.every(
      (file, i) =>
        file ===
        "记事本" +
          String(i + 1).padStart(
            Math.max(2, String(files.length).length),
            "0",
          ) +
          ".txt",
    );
    const preview =
      files && numbered && files.length > 1
        ? files[0] + " 至 " + files[files.length - 1]
        : files?.slice(0, 3).join("、") +
          ((files?.length ?? 0) > 3 ? " 等" : "");
    const summary = files?.length
      ? target + " · " + files.length + " 个文本文件（" + preview + "）"
      : "folderNames" in filePlan.plan
        ? target +
          " · " +
          filePlan.plan.folderNames.length +
          " 个子文件夹" +
          (compound ? "，并创建文本文件" : "")
        : target;
    return {
      kind: "files",
      id: device.id,
      name: device.name,
      instruction: input.trim(),
      summary,
    };
  }
  if (mode === "assist") {
    const id = opts.native ? opts.local : opts.preferred;
    const device = opts.devices.find(
      (d) => d.id === id && !dedicated.test(d.name),
    );
    if (!device?.online || !device.crossWindowAuthorized)
      return block("请先连接并允许操作这台电脑。", "connect");
    if (opts.namedDevice && opts.namedDevice !== device.name)
      return block("指令指定的是另一台电脑，请核对名称或切回智能模式。");
    return {
      kind: "assist",
      id: device.id,
      name: device.name,
      instruction: input.trim(),
    };
  }
  const search = parseAssistantSiteSearch(text);
  if (mode === "smart") {
    if (opts.namedDevice) return;
    if (
      search &&
      (opts.desktop || opts.extension) &&
      /^(?:在|去|到|前往|进入)/u.test(text) &&
      !/^(?:在|去|到|前往|进入)\s*(?:右侧|当前)?浏览器/u.test(text)
    ) {
      const web = independentRoute("后台打开" + search.url, opts);
      if (web?.kind === "web") return { ...web, instruction: input.trim() };
    }
    // Only start a fresh utility. Existing windows, signed-in apps and a
    // selected remote machine must retain their own desktop and confirmation.
    if (
      opts.native &&
      opts.smartApps &&
      (!opts.preferred || opts.preferred === opts.local) &&
      /^(?:打开|启动)\s*(?:记事本|计算器)(?:[。！!\s]*$|[，,、\s]+(?:并|然后)?(?:输入|写入|键入|计算))/u.test(
        text,
      ) &&
      !/(?:当前|已有|已打开|主桌面|前台|切换到)/u.test(text) &&
      isNativeDesktopAppCommand(text)
    ) {
      return localChildPlan(text, opts);
    }
    return;
  }
  const site =
    search?.url ||
    /^(?:打开|访问|进入)\s*(.+)$/u.exec(text)?.[1] ||
    (/^https:\/\//i.test(text) ? text : undefined);
  if (site) {
    const web = independentRoute("后台打开" + site, opts);
    if (web?.kind === "web") {
      return { ...web, instruction: input.trim() };
    }
    if (
      !app &&
      !/^(?:打开|进入).*(?:软件|应用|客户端|Excel|Word|PPT|表格|记事本|微信|计算器)/iu.test(
        text,
      )
    )
      return web || block("请提供完整的网站地址。");
  }
  if (opts.route === "browser")
    return block(
      "请提供要独立打开的网址，例如「打开 https://example.org/ 总结页面」。",
    );
  if (
    !app &&
    !site &&
    !/^(?:启动|切换到|操作电脑|操作我的电脑|控制电脑)/u.test(text)
  )
    return;
  if (opts.namedDevice)
    return block(
      "请在「我的电脑」选定独立设备。当前桌面不会被操作。",
      "manage",
    );
  const instruction = text.replace(
    /^(?:在|用)(?:我的|这台|本机)?电脑(?:上|中|里)?[，,\s]*/u,
    "",
  );
  if (!instruction) return block("请描述要在独立电脑上执行的任务。");
  const localChild = localChildPlan(instruction, opts);
  if (localChild) return localChild;
  const workers = opts.devices.filter(
    (d) => dedicated.test(d.name) && d.id !== opts.local,
  );
  const available = workers.filter((d) => d.online && d.crossWindowAuthorized);
  const chosen =
    workers.find((d) => d.id === opts.preferred) ??
    (available.length === 1 ? available[0] : undefined);
  if (!chosen?.online || !chosen.crossWindowAuthorized) {
    if (available.length > 1 || (chosen && available.length))
      return block("请在「我的电脑」选择一台可用的独立电脑。", "manage");
    return block("后台操作软件需要一台独立电脑。当前电脑不会被占用。", "setup");
  }
  return {
    kind: "worker",
    id: chosen.id,
    name: chosen.name,
    instruction: "在我的电脑上" + instruction,
  };
}
