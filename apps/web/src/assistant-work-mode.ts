import {
  independentRoute,
  type IndependentWork,
  type WorkSetupAction,
} from "./independent-work.js";
import { isNativeDesktopAppCommand } from "../../../packages/contracts/src/assistant-execution.js";
import { parseAssistantSiteSearch } from "../../../packages/contracts/src/assistant-web-command.js";

export type WorkMode = "smart" | "independent" | "assist";
type Options = Parameters<typeof independentRoute>[1] & {
  native: boolean;
  route?: string;
  namedDevice?: string;
};
type Plan =
  | IndependentWork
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
  const explicit =
    mode === "assist" && /^(打开|访问)/.test(text)
      ? undefined
      : independentRoute(input, opts);
  if (explicit) {
    if (explicit.kind === "blocked" && !opts.enabled) return paused;
    return explicit;
  }
  const app = isNativeDesktopAppCommand(text) || opts.route === "desktop";
  if (!opts.enabled) {
    if (app || opts.route === "browser" || mode === "assist") return paused;
    return;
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
  if (mode !== "independent") return;
  const search = parseAssistantSiteSearch(text);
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
  const instruction = text.replace(
    /^(?:在|用)(?:我的|这台|本机)?电脑(?:上|中|里)?[，,\s]*/u,
    "",
  );
  if (!instruction) return block("请描述要在独立电脑上执行的任务。");
  return {
    kind: "worker",
    id: chosen.id,
    name: chosen.name,
    instruction: "在我的电脑上" + instruction,
  };
}
