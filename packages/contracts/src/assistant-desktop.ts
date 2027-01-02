import { z } from "zod";
import type { DesktopFileCopy, DesktopPlatform } from "./desktop-file-copy.js";
import { maxDesktopFolderAttachments, type DesktopFolderAttachment, type DesktopFolderAttachmentItem, type DesktopFolderCreationPlan, type DesktopFolderStep, type DesktopEntryRequest } from "./desktop-folder-creation.js";
import type { LocalPythonEnvState, LocalScriptJobView } from "./desktop-local-script.js";
import type { DesktopExecutionMode } from "./desktop-safety-gate.js";

export type { DesktopExecutionMode } from "./desktop-safety-gate.js";

/** 桌面副驾四级执行模式（吸收 Freefall / Dive Makeup / UFO2 核心分层思想）。 */
export const desktopExecutionModes = [
  "dry_run",
  "guide",
  "background",
  "drive",
] as const;

/** L0 系统级零识屏媒体控制原生动作。 */
export const desktopMediaNativeActions = [
  "media_play_pause",
  "media_next",
  "media_prev",
  "volume_mute",
  "volume_up",
  "volume_down",
] as const;
export type DesktopMediaNativeAction =
  (typeof desktopMediaNativeActions)[number];

export const desktopMediaActionLabels: Record<DesktopMediaNativeAction, string> = {
  media_play_pause: "播放/暂停媒体",
  media_next: "切换下一首",
  media_prev: "切换上一首",
  volume_mute: "静音/取消静音",
  volume_up: "调大系统音量",
  volume_down: "调小系统音量",
};

/** 严格整句识别纯系统级媒体控制短句（避免误拦截含软件名、歌名或复合指令的任务）。 */
export function desktopMediaControlIntent(
  instruction: string,
): DesktopMediaNativeAction | undefined {
  if (typeof instruction !== "string") return undefined;
  const raw = instruction.normalize("NFKC").trim();
  if (!raw || raw.length > 40) return undefined;
  // 排除包含分号、换行或“然后/并/再”等复合句特征以及数字百分比（允许“小序，帮我…”开头称呼逗号）
  if (/[;；\n\r\d%]|然后|并且|接着|再去|顺便/u.test(raw)) return undefined;
  // 排除明确指向具体软件或应用名的指令（交给应用级流程）
  if (/汽水|网易云|qq音乐|酷狗|酷我|spotify|bilibili|b站|抖音|剪映|微信|企业微信|浏览器|chrome|edge|记事本/iu.test(raw)) {
    return undefined;
  }
  const command = raw
    .replace(/^(?:小序[\s,，、:：]*)?(?:请(?:你)?|帮我|麻烦你?)?\s*/u, "")
    .replace(
      /^(?:(?:在|使用|用)\s*)?(?:我的电脑|本机|这台电脑|(?:小序)?桌面端|XUTI\s+DESKTOP)(?:上|中|里)?\s*/iu,
      "",
    )
    .replace(/[。.!！?？]+$/u, "")
    .trim();
  if (!command || /[,，]/u.test(command)) return undefined;
  if (/^(?:暂停播放|暂停音乐|暂停一下|继续播放|恢复播放|恢复音乐|播放暂停|播放\/暂停|暂停\/播放)$/u.test(command)) {
    return "media_play_pause";
  }
  if (/^(?:下一首|切歌|切换下一首|换一首歌|播下一首|放下一首|下一曲)$/u.test(command)) {
    return "media_next";
  }
  if (/^(?:上一首|切换上一首|回到上一首|播上一首|放上一首|上一曲)$/u.test(command)) {
    return "media_prev";
  }
  if (/^(?:静音|取消静音|关闭声音|打开声音|静音模式|恢复声音)$/u.test(command)) {
    return "volume_mute";
  }
  if (/^(?:调大音量|音量调大|声音大一点|声音调大|增大音量|加大音量|音量加|音量加大|大声一点|大声点)$/u.test(command)) {
    return "volume_up";
  }
  if (/^(?:调小音量|音量调小|声音小一点|声音调小|减小音量|降低音量|调低音量|音量减|音量减小|小声一点|小声点)$/u.test(command)) {
    return "volume_down";
  }
  return undefined;
}

export const desktopExecutionModeLabels: Record<DesktopExecutionMode, string> = {
  dry_run: "预演",
  guide: "画圈引导",
  background: "后台无鼠标",
  drive: "全自动驾驶",
};

export const desktopExecutionModeHints: Record<DesktopExecutionMode, string> = {
  dry_run: "仅分析界面并在屏幕高亮目标位置与计划步骤，不触发任何键鼠输入",
  guide: "全屏鼠标穿透浮层画框指引，教人一步步点击，完全不抢鼠标",
  background: "优先通过 Windows UIA 后台无鼠标操控控件，绝不移动物理指针",
  drive: "点击前 180ms 蓝光预览并支持 SoM 编号精准定位与最多 4 步连续微动作",
};

/** OmniParser 风格的 Set-of-Mark 可交互控件结构化边界框。 */
export const desktopSomElementSchema = z
  .object({
    id: z.number().int().min(1).max(120),
    role: z.string().trim().min(1).max(48),
    name: z.string().max(160),
    x: z.number().int().min(0).max(1000),
    y: z.number().int().min(0).max(1000),
    w: z.number().int().min(0).max(1000),
    h: z.number().int().min(0).max(1000),
    patterns: z.array(z.string().trim().min(1).max(24)).max(8).default([]),
    enabled: z.boolean().optional(),
  })
  .strict();
export type DesktopSomElement = z.infer<typeof desktopSomElementSchema>;

/** 本机 Windows 原生 OCR 识别出的可见文字与归一化边界框。 */
export const desktopOcrElementSchema = z
  .object({
    id: z.number().int().min(1).max(120),
    text: z.string().max(160),
    x: z.number().int().min(0).max(1000),
    y: z.number().int().min(0).max(1000),
    w: z.number().int().min(0).max(1000),
    h: z.number().int().min(0).max(1000),
  })
  .strict();
export type DesktopOcrElement = z.infer<typeof desktopOcrElementSchema>;

export const desktopDevicePurposes = ["personal", "dedicated"] as const;
export type DesktopDevicePurpose = (typeof desktopDevicePurposes)[number];
export const desktopDevicePurposeSchema = z
  .object({ purpose: z.enum(desktopDevicePurposes) })
  .strict();

export const desktopTaskStatuses = [
  "WAITING",
  "RUNNING",
  "PAUSED",
  "NEEDS_USER",
  "DONE",
  "FAILED",
  "CANCELED",
] as const;
export const desktopStatusLabels: Record<
  (typeof desktopTaskStatuses)[number],
  string
> = {
  WAITING: "等待本机执行",
  RUNNING: "操作中",
  PAUSED: "已暂停",
  NEEDS_USER: "需要你接手",
  DONE: "已完成",
  FAILED: "未完成",
  CANCELED: "已停止",
};
// Windows 1.2.19 and 1.2.20 report the last path component in this receipt.
export function desktopMissingAttachmentDirectory(stage: string, plan?: DesktopFolderCreationPlan | null) {
  const name = /^无法核对目录 (.+)（Windows [23]）。$/u.exec(stage)?.[1];
  if (!name || !plan) return;
  const isParent = name === plan.parentName;
  const isChild = plan.folderNames.includes(name);
  if (isParent && isChild) return name;
  if (isParent) return `桌面\\${name}`;
  if (isChild) return `桌面\\${plan.parentName}\\${name}`;
}

export const desktopTaskSchema = z
  .object({
    deviceId: z.string().uuid(),
    requestId: z.string().uuid(),
    instruction: z.string().trim().min(2).max(4000),
    attachmentIds: z.array(z.string().uuid()).max(maxDesktopFolderAttachments).optional(),
    localBrowser: z.literal(true).optional(),
    requireFilePlan: z.literal(true).optional(),
    executionMode: z.enum(desktopExecutionModes).optional(),
    model: z
      .string()
      .regex(/^(?:engine\/[a-f0-9]{24}|[\w.:-]+\/[\w./:@-]+)$/)
      .optional(),
  })
  .strict();
const point = {
  x: z.number().int().min(0).max(1000),
  y: z.number().int().min(0).max(1000),
};
const description = z.string().trim().min(1).max(300);
const keyEnum = z.enum([
  "ENTER",
  "TAB",
  "SHIFT_TAB",
  "ESC",
  "BACKSPACE",
  "LEFT",
  "RIGHT",
  "UP",
  "DOWN",
  "HOME",
  "END",
  "PAGEUP",
  "PAGEDOWN",
  "CTRL_A",
  "CTRL_S",
  "CTRL_SHIFT_N",
  "COPY",
  "PASTE",
  "CTRL_Z",
]);
const atomicClickAction = z
  .object({
    kind: z.literal("click"),
    ...point,
    button: z.enum(["left", "right", "double"]),
    description,
  })
  .strict();
const atomicClickElementAction = z
  .object({
    kind: z.literal("click_element"),
    elementId: z.number().int().min(1).max(120),
    button: z.enum(["left", "right", "double"]),
    x: z.number().int().min(0).max(1000).optional(),
    y: z.number().int().min(0).max(1000).optional(),
    description,
  })
  .strict();
const atomicTypeAction = z
  .object({
    kind: z.literal("type"),
    text: z.string().min(1).max(3000),
    description,
  })
  .strict();
const atomicTypeElementAction = z
  .object({
    kind: z.literal("type_element"),
    elementId: z.number().int().min(1).max(120),
    text: z.string().min(1).max(3000),
    clearFirst: z.boolean().optional(),
    submit: z.boolean().optional(),
    description,
  })
  .strict();
const atomicKeyAction = z
  .object({
    kind: z.literal("key"),
    key: keyEnum,
    description,
  })
  .strict();
const atomicScrollAction = z
  .object({
    kind: z.literal("scroll"),
    ...point,
    direction: z.enum(["up", "down"]),
    amount: z.number().int().min(1).max(6),
    description,
  })
  .strict();
const atomicWaitAction = z.object({ kind: z.literal("wait"), description }).strict();
const batchStepSchema = z.discriminatedUnion("kind", [
  atomicClickAction,
  atomicClickElementAction,
  atomicTypeAction,
  atomicTypeElementAction,
  atomicKeyAction,
  atomicScrollAction,
  atomicWaitAction,
]);
const guideHighlightAction = z
  .object({
    kind: z.literal("guide_highlight"),
    elementId: z.number().int().min(1).max(120).optional(),
    ...point,
    w: z.number().int().min(10).max(1000).optional(),
    h: z.number().int().min(10).max(1000).optional(),
    label: z.string().trim().min(1).max(160),
    stepHint: z.string().trim().max(240).optional(),
    description,
  })
  .strict();
const batchAction = z
  .object({
    kind: z.literal("batch"),
    steps: z.array(batchStepSchema).min(1).max(4),
    description,
  })
  .strict();
/** 桌面副驾允许直接拉起的安全常用应用白名单（严禁包含任何命令行或系统管理解释器）。 */
export const desktopLaunchableApps = [
  "notepad",
  "explorer",
  "calc",
  "mspaint",
  "excel",
  "word",
  "powerpoint",
  "edge",
  "chrome",
  "wechat",
  "wecom",
  "jianying",
  "qishui",
  "cloudmusic",
  "qqmusic",
] as const;
export type DesktopLaunchableApp = (typeof desktopLaunchableApps)[number];

export const desktopLaunchableAppLabels: Record<DesktopLaunchableApp, string> = {
  notepad: "记事本",
  explorer: "文件资源管理器",
  calc: "计算器",
  mspaint: "画图",
  excel: "Excel",
  word: "Word",
  powerpoint: "PowerPoint",
  edge: "Microsoft Edge",
  chrome: "Google Chrome",
  wechat: "微信",
  wecom: "企业微信",
  jianying: "剪映专业版",
  qishui: "汽水音乐",
  cloudmusic: "网易云音乐",
  qqmusic: "QQ 音乐",
};

const desktopPureLaunchAppAliases: ReadonlyArray<
  readonly [DesktopLaunchableApp, readonly string[]]
> = [
  ["notepad", ["记事本", "notepad", "系统记事本", "windows记事本"]],
  ["explorer", ["文件资源管理器", "资源管理器", "我的电脑", "此电脑", "explorer"]],
  ["calc", ["计算器", "calc", "calculator"]],
  ["mspaint", ["画图", "画板", "mspaint"]],
  ["excel", ["excel", "表格", "电子表格"]],
  ["word", ["word", "文档"]],
  ["powerpoint", ["powerpoint", "ppt", "演示文稿"]],
  ["edge", ["edge", "microsoftedge", "微软浏览器"]],
  ["chrome", ["chrome", "googlechrome", "谷歌浏览器", "谷歌"]],
  ["wechat", ["微信", "wechat", "weixin"]],
  ["wecom", ["企业微信", "企微", "wecom", "wxwork"]],
  ["jianying", ["剪映", "剪映专业版", "jianying", "jianyingpro"]],
  ["qishui", ["汽水音乐", "汽水", "sodamusic", "qishui"]],
  ["cloudmusic", ["网易云音乐", "网易云", "cloudmusic"]],
  ["qqmusic", ["qq音乐", "qqmusic"]],
];

/** 严格整句识别“仅打开/切换到某个白名单桌面应用”的纯指令（复合或敏感指令一律返回 undefined）。 */
export function desktopPureLaunchAppIntent(
  instruction: string,
): DesktopLaunchableApp | undefined {
  if (typeof instruction !== "string") return undefined;
  const raw = instruction.normalize("NFKC").trim();
  if (!raw || raw.length > 40) return undefined;
  const command = raw
    .replace(/^(?:小序[\s,，、:：]*)?(?:请(?:你)?|帮我|麻烦(?:你)?|给我)?\s*/u, "")
    .replace(
      /^(?:(?:在|使用|用)\s*)?(?:我的电脑|本机|这台电脑|(?:小序)?桌面端|XUTI\s+DESKTOP)(?:上|中|里)?\s*/iu,
      "",
    )
    .replace(/[。.!！?？]+$/u, "")
    .trim();
  if (!command) return undefined;
  if (
    /[;；,，\n\r]|然后|并且|接着|再去|顺便|之后|再帮我|再把|搜索|搜一下|播放|放一首|输入|写|新建|创建|复制|粘贴|发送|发给|点击|点一下|关闭|退出|卸载|删除/u.test(
      command,
    )
  ) {
    return undefined;
  }
  const matched =
    /^(?:打开|启动|调出|切到|切换到|切换至|进入)\s*(?:一下|下)?\s*[「“"《『【\[]?(?<target>.+?)[」”"》』】\]]?(?:\s*(?:软件|应用|程序|客户端|窗口|app|一下|吧|呀))?$/iu.exec(
      command,
    );
  const rawTarget = matched?.groups?.target?.trim();
  if (!rawTarget) return undefined;
  const normTarget = rawTarget.replace(/\s+/g, "").toLowerCase();
  if (!normTarget) return undefined;
  for (const [app, aliases] of desktopPureLaunchAppAliases) {
    if (aliases.includes(normTarget)) return app;
  }
  return undefined;
}

const launchAppAction = z
  .object({
    kind: z.literal("launch_app"),
    app: z.enum(desktopLaunchableApps),
    description,
  })
  .strict();

export const desktopActionSchema = z.discriminatedUnion("kind", [
  atomicClickAction,
  atomicClickElementAction,
  atomicTypeAction,
  atomicTypeElementAction,
  atomicKeyAction,
  atomicScrollAction,
  atomicWaitAction,
  guideHighlightAction,
  launchAppAction,
  batchAction,
  z
    .object({
      kind: z.literal("switch_window"),
      windowId: z.string().uuid(),
      description,
    })
    .strict(),
  z.object({ kind: z.literal("done"), description }).strict(),
  z.object({ kind: z.literal("handoff"), description }).strict(),
]);
export type DesktopAction = z.infer<typeof desktopActionSchema>;
const desktopWindowSchema = z
  .object({
    id: z.string().uuid(),
    title: z.string().trim().min(1).max(200),
    application: z.string().trim().min(1).max(80),
  })
  .strict();
const visualObservationSchema = z
  .object({
    requestId: z.string().uuid(),
    image: z
      .string()
      .max(2800000)
      .regex(/^[A-Za-z0-9+/]+={0,2}$/),
    width: z.number().int().min(100).max(1600),
    height: z.number().int().min(100).max(1600),
    window: z.string().max(200),
    application: z.string().max(80),
    controls: z.string().max(12000),
    somElements: z.array(desktopSomElementSchema).max(120).optional(),
    somAnnotated: z.literal(true).optional(),
    ocrElements: z.array(desktopOcrElementSchema).max(100).optional(),
    frameHash: z.string().max(64).optional(),
    frameChanged: z.boolean().optional(),
    executionMode: z.enum(desktopExecutionModes).optional(),
    /** 新版客户端请求服务端通过安全校验后一步合签 permitIssued，省去二次 /permit 往返。 */
    fastPermit: z.literal(true).optional(),
    localBrowser: z.literal(true).optional(),
    windowId: z.string().uuid().optional(),
    foregroundWindowId: z.string().uuid().optional(),
    desktopExplorer: z.literal(true).optional(),
    fileShortcut: z.enum(["copy", "paste"]).optional(),
    windows: z
      .array(desktopWindowSchema)
      .min(1)
      .max(40)
      .refine((list) => new Set(list.map((w) => w.id)).size === list.length)
      .optional(),
  })
  .strict();
/** 本机直连推理上报的轻量用量元数据。 */
export const localUsageSchema = z
  .object({
    inputTokens: z.number().int().min(0).max(2000000).optional(),
    outputTokens: z.number().int().min(0).max(500000).optional(),
    totalTokens: z.number().int().min(0).max(2500000).optional(),
    cachedTokens: z.number().int().min(0).max(2000000).optional(),
  })
  .strict();

/** 本机直连零中转、技能缓存或实时 OCR+UIA 直达提交的轻量化动作提案（严禁包含截图位图）。 */
export const localProposalObservationSchema = visualObservationSchema
  .pick({
    requestId: true,
    window: true,
    application: true,
    windowId: true,
    foregroundWindowId: true,
    windows: true,
    somElements: true,
    ocrElements: true,
    frameHash: true,
    frameChanged: true,
    executionMode: true,
  })
  .extend({
    localProposal: z.literal(true),
    proposalSource: z.enum([
      "local_subscription",
      "local_skill_cache",
      "local_live_perception",
    ]),
    proposedAction: desktopActionSchema,
    localEngine: z.enum(["codex", "antigravity"]).optional(),
    localModel: z.string().trim().min(1).max(120).optional(),
    localUsage: localUsageSchema.optional(),
    skillKey: z.string().trim().min(1).max(80).optional(),
    liveKey: z.string().trim().min(1).max(120).optional(),
  })
  .strict();

/** 免截图纯文本快车道观察报文（仅传结构化 UIA + OCR 文本与坐标，大幅降低延迟与视觉 Token 消耗）。 */
export const textObservationSchema = visualObservationSchema
  .pick({
    requestId: true,
    window: true,
    application: true,
    controls: true,
    somElements: true,
    ocrElements: true,
    frameHash: true,
    frameChanged: true,
    executionMode: true,
    fastPermit: true,
    windowId: true,
    foregroundWindowId: true,
    windows: true,
  })
  .extend({
    textOnly: z.literal(true),
  })
  .strict();

/** A verified app transition, local proposal, text-only frame, or file copy needs identities only, no desktop bitmap. */
export const desktopObservationSchema = z.union([
  localProposalObservationSchema,
  textObservationSchema,
  visualObservationSchema,
  visualObservationSchema
    .pick({ requestId: true, window: true, application: true, windows: true, windowId: true })
    .required()
    .extend({ followWindowId: z.string().uuid() })
    .strict(),
  visualObservationSchema
    .pick({
      requestId: true,
      windowId: true,
      window: true,
      application: true,
      windows: true,
      fileShortcut: true,
    })
    .extend({ fileCopy: z.literal(true) })
    .strict(),
]);
export type DesktopDevice = {
  id: string;
  platform?: DesktopPlatform;
  name: string;
  online: boolean;
  /** Absent when this client's polling protocol cannot distinguish setup from execution. */
  engineReady?: boolean;
  lastSeenAt: string | null;
  expiresAt: string;
  crossWindowAuthorized: boolean;
  /** User-declared use, not a claim that virtualization was detected. */
  purpose?: DesktopDevicePurpose;
  localPythonWorker?: boolean;
  localPythonEnv?: LocalPythonEnvState;
  localFolderPicker?: boolean;
  copilotCapable?: boolean;
  somCapable?: boolean;
  guideOverlayCapable?: boolean;
};
export type DesktopCopilotSteerNote = {
  at: string;
  text: string;
  source?: "hud" | "web" | "voice";
};
export type DesktopCopilotSummary = {
  injectionBlockedCount?: number;
  somElementCount?: number;
  lastGuide?: {
    label: string;
    stepHint?: string;
    x: number;
    y: number;
    w?: number;
    h?: number;
    elementId?: number;
  };
  modeNote?: string;
  steerNotes?: DesktopCopilotSteerNote[];
  lastSpeakText?: string;
};

/** 从实时插话纠偏语句中识别是否明确要求切换操控模式。 */
export function parseLiveSteerModeHint(note: string): DesktopExecutionMode | undefined {
  const text = (note || "").trim();
  if (!text) return undefined;
  if (/(?:只画圈|画圈引导|画框引导|切(?:换)?(?:到|为|成)?引导)/u.test(text)) {
    return "guide";
  }
  if (/(?:后台无鼠标|后台模式|别动鼠标|不要动鼠标|切(?:换)?(?:到|为|成)?后台)/u.test(text)) {
    return "background";
  }
  if (/(?:预演模式|只预演|先预演|切(?:换)?(?:到|为|成)?预演)/u.test(text)) {
    return "dry_run";
  }
  if (/(?:全自动|自动驾驶|直接帮我点|切(?:换)?(?:到|为|成)?(?:全自动|驾驶))/u.test(text)) {
    return "drive";
  }
  return undefined;
}
export type DesktopTask = {
  id: string;
  requestId?: string;
  deviceId: string;
  deviceName?: string;
  instruction: string;
  status: (typeof desktopTaskStatuses)[number];
  stage: string;
  step: number;
  executionMode?: DesktopExecutionMode;
  copilotSummary?: DesktopCopilotSummary;
  /** The server may not have complete historical receipts for older tasks. */
  confirmedSteps?: number;
  recentSteps?: {
    step: number;
    action: "click" | "click_element" | "scroll" | "type" | "type_element" | "key" | "switch_window" | "launch_app" | "wait" | "guide_highlight" | "batch" | "media_control" | "file_copy" | "locate_wecom" | "create_folders" | "create_notes" | "create_folders_and_notes" | "create_desktop_entries" | "copy_attachment" | "copy_attachments";
    result: "ok" | "blocked" | "uncertain";
    fileShortcut?: "copy" | "paste";
    verifiedAfterPaste?: true;
  }[];
  /** Hint for the authorized client's automatic start on its real execution poll. */
  startLocation?: "desktopExplorer" | "wecom";
  /** Available to file-copy capable native clients on their execution polls. */
  fileCopy?: DesktopFileCopy;
  /** Execution poll only. This command refers to the original paste permit. */
  fileCopyVerification?: { commandId: string; authorizationId: string };
  fileCopyProgress?: "awaiting_verification" | "verified" | "retrying";
  fileCopyMode?: "background";
  /** Authenticated receiver only; a restarted client may inspect previous work without replaying writes. */
  backgroundCopyAttempt?: { attemptId: string; permitted: boolean };
  /** Batch folder targets and permit identity, available only to the authenticated receiver. */
  folderCreation?: DesktopFolderCreationPlan;
  desktopEntryPlan?: DesktopEntryRequest["plan"];
  folderCreationAttemptId?: string;
  folderSteps?: DesktopFolderStep[];
  /** Original upload metadata for the authenticated receiver. */
  folderAttachment?: DesktopFolderAttachment;
  folderAttachments?: DesktopFolderAttachmentItem[];
  window: string;
  scope: "window" | "device";
  nativeAction?:
    | "open_notepad"
    | "focus_notepad"
    | "type_notepad"
    | DesktopMediaNativeAction
    | "copy_finder_files"
    | "create_desktop_entries"
    | "create_desktop_folders"
    | "create_folder_notes"
    | "create_folders_with_notes"
    | "copy_folder_attachment"
    | "copy_folder_attachments"
    | "create_folders_with_attachments";
  /** 该任务是否显式绑定了特定模型（显式指定时跳过本机直连零中转闭环）。 */
  explicitModel?: boolean;
  nativeText?: string;
  previousTaskId?: string;
  boundWindowId?: string;
  canContinueTyping?: boolean;
  localBrowser?: boolean;
  createdAt: string;
  updatedAt: string;
};
/** 实况看屏问答请求契约（零键鼠操作，模型中立视觉答疑 + 屏幕指点）。 */
export const desktopLiveAskSchema = z
  .object({
    question: z.string().trim().min(1).max(600),
    image: z
      .string()
      .max(2800000)
      .regex(/^[A-Za-z0-9+/]+={0,2}$/),
    width: z.number().int().min(100).max(1600),
    height: z.number().int().min(100).max(1600),
    window: z.string().max(200),
    application: z.string().max(80),
    controls: z.string().max(12000).optional(),
    somElements: z.array(desktopSomElementSchema).max(120).optional(),
  })
  .strict();

export type DesktopLiveAskHighlight = {
  elementId?: number;
  x: number;
  y: number;
  w?: number;
  h?: number;
  label: string;
  stepHint?: string;
};

export type DesktopLiveAskResult = {
  answer: string;
  highlight?: DesktopLiveAskHighlight;
  model?: string;
};

export const desktopLiveStreamModels = [
  "gemini-live-1",
  "gemini-live-duplex-1",
] as const;
export type DesktopLiveStreamModel = (typeof desktopLiveStreamModels)[number];

export const desktopLiveStreamSessionRequestSchema = z
  .object({
    model: z.enum(desktopLiveStreamModels).optional(),
    voice: z.string().trim().min(1).max(64).optional(),
    language: z.string().trim().min(2).max(16).optional(),
    systemInstruction: z.string().trim().max(1200).optional(),
  })
  .strict();

export const desktopLiveStreamSdpSchema = z
  .object({
    interactionId: z.string().regex(/^[A-Za-z0-9_.:-]{4,160}$/),
    authToken: z.string().min(8).max(2048),
    offerSdp: z.string().min(16).max(200000),
  })
  .strict();

export const desktopLiveStreamRevokeSchema = z
  .object({
    interactionId: z.string().regex(/^[A-Za-z0-9_.:-]{4,160}$/),
    authToken: z.string().min(8).max(2048),
  })
  .strict();

/** 实况副驾免额外扣费实时公开网页/GitHub 联网检索请求契约。 */
export const desktopLiveSearchRequestSchema = z
  .object({
    query: z.string().trim().min(1).max(240),
  })
  .strict();

export type DesktopLiveSearchItem = {
  title: string;
  url: string;
  snippet: string;
  meta?: string;
};

export type DesktopLiveSearchResult = {
  query: string;
  searchedAt: string;
  items: DesktopLiveSearchItem[];
};

export type DesktopLiveStreamStatus = {
  configured: boolean;
  source?: "env" | "relay";
  defaultModel: DesktopLiveStreamModel;
  supportedModels: readonly DesktopLiveStreamModel[];
  apiVersion: "v1beta";
  hint: string;
};

export type DesktopLiveStreamSession = {
  interactionId: string;
  authToken: string;
  model: DesktopLiveStreamModel;
  apiVersion: "v1beta";
  wsUrl: string;
  /** 同源服务端免代理 WebSocket 中继路径 */
  relayWsPath: string;
  /** 一次性短期中继鉴权票据（43 位 base64url） */
  relayTicket: string;
};

export type DesktopState = {
  devices: DesktopDevice[];
  tasks: DesktopTask[];
  /** Missing on older servers; null/missing means no independent environment. */
  preferredDedicatedDeviceId?: string | null;
  scriptJobs?: LocalScriptJobView[];
};
