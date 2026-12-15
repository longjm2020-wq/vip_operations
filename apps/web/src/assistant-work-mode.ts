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
export type Options = Parameters<typeof independentRoute>[1] & {
  native: boolean;
  route?: string;
  namedDevice?: string;
};
export type Plan =
  | IndependentWork
  | {
      kind: "files";
      id: string;
      name: string;
      instruction: string;
      summary: string;
      numberedFolders?: number;
    }
  | { kind: "assist"; id: string; name: string; instruction: string };
const dedicated = /^AI(?:子会话|虚拟机) · /u;
const block = (reason: string, next?: WorkSetupAction): Plan => ({
  kind: "blocked",
  reason,
  next,
});
const paused = block("自动操作已暂停。恢复后请重新发送指令。", "resume");

function stripQuietSuffix(text: string) {
  return text.replace(
    /[，,。\s]*(?:请)?(?:不要|别|不)(?:影响|打扰)我(?:正常)?(?:使用|操作)?(?:这台)?(?:电脑)?[。！!\s]*$/u,
    "",
  );
}

// A request for the current window must not open a different player session.
export function musicPlayback(input: string) {
  const text = stripQuietSuffix(input.trim()).replace(
    /^(?:小序[，,\s]*)?(?:请帮我|请你|帮我|请|替我)?\s*/u,
    "",
  );
  const request =
    /^(?:后台\s*)?(?:(?:在|用|使用)?(?:我的|这台|本地)?(?:电脑|本机)(?:上|中|里)?[，,\s]*)?(?:在|用|使用|打开|启动|找到|找一下|帮我打开)?\s*(汽水音乐|网易云音乐|QQ音乐|酷狗音乐|酷我音乐)(?:客户端|软件)?(?:上|中|里)?[，,、\s]*(?:然后|并且?|再|帮我)?\s*(?:搜索并播放|播放|放一首|放一下)\s*(?:一首|歌曲)?\s*(.{1,100}?)\s*[。！!]?$/iu.exec(
      text,
    );
  if (!request) return;
  const title = request[2]
    .trim()
    .replace(/^(?:《([^》]+)》|“([^”]+)”|"([^"]+)")$/u, "$1$2$3")
    .trim();
  if (
    !title ||
    /[，,；;。！？?!《》\n]|然后|接着|并且|再帮我|并(?:打开|删除|修改|购买|发送)|[吗呢么]$|怎么|能否|如何|可不可以|可以吗|当前窗口|已打开的|请勿|不要操作/u.test(
      title,
    )
  )
    return;
  return { player: request[1], title };
}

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
  const quiet = stripQuietSuffix(text);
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
  const music = musicPlayback(text);
  if (music && mode !== "assist") {
    if (!opts.enabled) return paused;
    if (opts.namedDevice)
      return block("请在「我的电脑」选择对应的 AI 桌面后再点歌。", "manage");
    const playback =
      "打开" +
      music.player +
      "，搜索并播放《" +
      music.title +
      "》。仅在这个独立桌面操作。核对曲名和播放状态后再报告结果。如需登录、付费或无法在此桌面打开，请暂停并说明原因。";
    const child = localChildPlan(playback, opts);
    if (child) return child;
    // Only use an explicitly selected independent device. A different player
    // session may have a different account, audio output or subscription.
    const selected = opts.devices.find(
      (d) =>
        d.id === opts.preferred &&
        d.id !== opts.local &&
        dedicated.test(d.name),
    );
    if (selected?.online && selected.crossWindowAuthorized)
      return {
        kind: "worker",
        id: selected.id,
        name: selected.name,
        instruction: "在我的电脑上" + playback,
      };
    return block(
      "请连接 AI 桌面后再点歌。要用当前播放器，请选「协助操作」。",
      opts.native && opts.autoChild ? "manage" : "setup",
    );
  }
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
    const folders =
      "folderNames" in filePlan.plan ? filePlan.plan.folderNames : [];
    const numberedFolders =
      !compound &&
      folders.length > 0 &&
      folders.every(
        (name, i) =>
          name ===
          "文件夹" +
            String(i + 1).padStart(folders.length === 100 ? 3 : 2, "0"),
      );
    const folderPreview =
      numberedFolders && folders.length > 1
        ? folders[0] + " 至 " + folders[folders.length - 1]
        : folders.slice(0, 3).join("、") + (folders.length > 3 ? " 等" : "");
    const summary = files?.length
      ? target + " · " + files.length + " 个文本文件（" + preview + "）"
      : "folderNames" in filePlan.plan
        ? target +
          " · " +
          filePlan.plan.folderNames.length +
          " 个子文件夹（" +
          folderPreview +
          "）" +
          (compound ? "，并创建文本文件" : "")
        : target;
    return {
      kind: "files",
      id: device.id,
      name: device.name,
      instruction: input.trim(),
      summary,
      ...(numberedFolders ? { numberedFolders: folders.length } : {}),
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
