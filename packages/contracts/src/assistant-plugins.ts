import { z } from "zod";

export const browserFamilyValues = [
  "in_app",
  "chrome",
  "edge",
  "brave",
  "opera",
  "vivaldi",
] as const;

export type BrowserFamily = (typeof browserFamilyValues)[number];

export const preferredBrowserSurfaceValues = [
  "auto",
  ...browserFamilyValues,
] as const;

export type PreferredBrowserSurface =
  (typeof preferredBrowserSurfaceValues)[number];

export const pluginHookEventValues = [
  "before_task",
  "before_action",
  "after_action",
  "on_auth_wall",
  "on_complete",
] as const;

export type PluginHookEvent = (typeof pluginHookEventValues)[number];

export const pluginHookRuleIdValues = [
  "require_app_whitelist",
  "block_sensitive_ui",
  "enforce_browser_surface",
  "pause_on_login_wall",
  "verify_action_receipt",
  "audit_step_log",
] as const;

export type PluginHookRuleId = (typeof pluginHookRuleIdValues)[number];

export const pluginHookSchema = z
  .object({
    id: z.enum(pluginHookRuleIdValues),
    plugin: z.enum(["computer_use", "browser"]),
    event: z.enum(pluginHookEventValues),
    name: z.string().trim().min(1).max(80),
    description: z.string().trim().min(1).max(240),
    enabled: z.boolean(),
  })
  .strict();

export type PluginHookConfig = z.infer<typeof pluginHookSchema>;

export const allowedAppEntrySchema = z
  .string()
  .trim()
  .min(1)
  .max(80)
  .regex(/^[a-zA-Z0-9\u4e00-\u9fa5 ._()+-]+$/, "应用名称包含不支持的特殊字符");

export const assistantPluginSettingsInputSchema = z
  .object({
    computerUseEnabled: z.boolean(),
    /** 允许 Computer Use 操控的应用白名单；留空表示沿用本机逐窗口确认模式 */
    allowedApps: z.array(allowedAppEntrySchema).max(40),
    confirmSensitiveActions: z.boolean(),
    allowOccludedCapture: z.boolean(),
    browserEnabled: z.boolean(),
    preferredBrowserSurface: z.enum(preferredBrowserSurfaceValues),
    preferApiOverBrowser: z.boolean(),
    strictExplicitBrowser: z.boolean(),
    hooks: z.array(pluginHookSchema).max(20),
  })
  .strict();

export type AssistantPluginSettings = z.infer<
  typeof assistantPluginSettingsInputSchema
>;

/** 默认内置的确定性生命周期钩子（受控规则，不执行任意系统脚本） */
export const DEFAULT_PLUGIN_HOOKS: readonly PluginHookConfig[] = [
  {
    id: "require_app_whitelist",
    plugin: "computer_use",
    event: "before_action",
    name: "应用授权白名单守卫",
    description:
      "当配置了允许访问的应用列表时，操作前校验目标窗口归属，未授权应用立即暂停拦截。",
    enabled: true,
  },
  {
    id: "block_sensitive_ui",
    plugin: "computer_use",
    event: "before_action",
    name: "敏感操作自动确认拦截",
    description:
      "检测到密码输入、支付转账、删除卸载、发送消息或系统权限变更时，自动暂停请求用户亲自确认。",
    enabled: true,
  },
  {
    id: "verify_action_receipt",
    plugin: "computer_use",
    event: "after_action",
    name: "操作回执与状态核验",
    description:
      "每步点击、输入或文件操作后核对窗口焦点与结果回执，避免在无反馈状态下盲目重试。",
    enabled: true,
  },
  {
    id: "enforce_browser_surface",
    plugin: "browser",
    event: "before_task",
    name: "显式浏览器表面强约束",
    description:
      "用户点名 Chrome、Edge 或内置浏览器时严格锁定该表面，不可用时给出安装引导而绝不静默替换。",
    enabled: true,
  },
  {
    id: "pause_on_login_wall",
    plugin: "browser",
    event: "on_auth_wall",
    name: "登录墙暂停接手守卫",
    description:
      "检测到登录框、扫码认证或验证码时暂停自动化并请用户亲自登录，严禁改走搜索或绕过认证。",
    enabled: true,
  },
  {
    id: "audit_step_log",
    plugin: "browser",
    event: "after_action",
    name: "浏览器步骤审计与敏感提交拦截",
    description:
      "记录每次导航、点击与输入回执，对下单支付、删除或外发提交按钮先请求人工确认。",
    enabled: true,
  },
] as const;

export const PRESET_COMPUTER_USE_APPS: readonly {
  id: string;
  label: string;
  processHint: string;
}[] = [
  { id: "notepad", label: "记事本", processHint: "notepad.exe" },
  { id: "explorer", label: "资源管理器", processHint: "explorer.exe" },
  { id: "wxwork", label: "企业微信", processHint: "WXWork.exe" },
  { id: "wechat", label: "微信", processHint: "WeChat.exe" },
  { id: "feishu", label: "飞书", processHint: "Feishu.exe" },
  { id: "excel", label: "Excel / WPS 表格", processHint: "EXCEL.EXE" },
  { id: "vscode", label: "VS Code", processHint: "Code.exe" },
  { id: "devenv", label: "Visual Studio", processHint: "devenv.exe" },
  { id: "soda_music", label: "汽水音乐", processHint: "SodaMusic.exe" },
  { id: "cloudmusic", label: "网易云音乐", processHint: "cloudmusic.exe" },
  { id: "mspaint", label: "画图", processHint: "mspaint.exe" },
] as const;

export function defaultPluginSettings(): AssistantPluginSettings {
  return {
    computerUseEnabled: true,
    allowedApps: [],
    confirmSensitiveActions: true,
    allowOccludedCapture: true,
    browserEnabled: true,
    preferredBrowserSurface: "auto",
    preferApiOverBrowser: true,
    strictExplicitBrowser: true,
    hooks: DEFAULT_PLUGIN_HOOKS.map((hook) => ({ ...hook })),
  };
}

/** 合并用户持久化的钩子开关与系统内置最新钩子定义，防止缺项或脏数据 */
export function normalizePluginHooks(
  raw: unknown,
): PluginHookConfig[] {
  const savedMap = new Map<string, boolean>();
  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (
        item &&
        typeof item === "object" &&
        typeof (item as Record<string, unknown>).id === "string" &&
        typeof (item as Record<string, unknown>).enabled === "boolean"
      ) {
        savedMap.set(
          String((item as Record<string, unknown>).id),
          Boolean((item as Record<string, unknown>).enabled),
        );
      }
    }
  }
  return DEFAULT_PLUGIN_HOOKS.map((base) => ({
    ...base,
    enabled: savedMap.has(base.id) ? Boolean(savedMap.get(base.id)) : base.enabled,
  }));
}

export type PluginSkillDocument = {
  id: "computer_use" | "browser";
  title: string;
  subtitle: string;
  version: string;
  category: string;
  capabilities: string;
  summary: string;
  quickPrompts: string[];
  sections: Array<{
    heading: string;
    bullets: string[];
  }>;
};

/** 供插件中心展示的真实能力技能规范文档（严格对应当前已实现的本地与云端能力） */
export const PLUGIN_SKILL_DOCUMENTS: Record<
  "computer_use" | "browser",
  PluginSkillDocument
> = {
  computer_use: {
    id: "computer_use",
    title: "Computer Use",
    subtitle: "安全控制 Windows 应用与本机工作流",
    version: "1.15.0",
    category: "Productivity",
    capabilities: "Interactive, Read, Write",
    summary:
      "通过 Windows 桌面客户端协同 SendInput、UI Automation (UIA) 控件树与 DWM 窗口表面捕获（PrintWindow PW_RENDERFULLCONTENT，支持部分遮挡窗口识别）操控授权应用，优先使用无干扰本机代码与 AI 独立桌面；你可以精细限定允许访问的应用白名单，并随时一键暂停或停止。",
    quickPrompts: [
      "帮我在汽水音乐播放一首轻松的歌单帮我专注工作",
      "打开记事本，把今天的工作要点整理成一份干净草稿",
      "在桌面新建一个「春装素材」文件夹并创建 10 个子目录",
    ],
    sections: [
      {
        heading: "核心运行时机制（Guidance）",
        bullets: [
          "优先分级路由：文件与目录批处理优先本机代码后台执行（零键鼠占用），软件交互优先 AI 独立桌面，仅必要时在主桌面按确认协助。",
          "三件套底层控制：结合 Win32 SendInput 安全键盘鼠标注入、Windows UI Automation 控件结构解析，以及基于 DWM 的窗口表面捕获（在目标窗口未被最小化时可穿透遮挡获取窗口内容）。",
          "单窗口聚焦核验：每步输入前核对窗口句柄、坐标矩形与焦点控件，窗口意外切换或被遮挡立即暂停等待人工核对。",
        ],
      },
      {
        heading: "应用白名单与安全确认规范（Confirmations）",
        bullets: [
          "逐应用授权：可在设置中维护「允许访问的应用」清单；一旦配置白名单，列表外的任意窗口均会被钩子自动阻断。",
          "不可自动越权项：遇到密码框、短信/图形验证码、支付下单、删除重要文件、外发消息或修改系统权限时，强制暂停并交由本人亲自操作。",
          "全局紧急急停：Windows 桌面端注册全局停止热键与悬浮急停按钮，且人工接管键盘鼠标时不会抢占控制权。",
        ],
      },
    ],
  },
  browser: {
    id: "browser",
    title: "Browser",
    subtitle: "直连原版 Google Chrome（chrome-devtools-mcp）与内嵌/扩展浏览器",
    version: "1.2.0",
    category: "Engineering",
    capabilities: "Interactive, Read, Write",
    summary:
      "桌面端 v1.22.9+ 内置官方 chrome-devtools-mcp 全自动免配置引擎，换新电脑打开即用（自动下载校验便携运行时，无需安装 Node.js）：可直接操控原版 Google Chrome 完成实拍截图、控制台报错检查、网络请求诊断、Lighthouse 性能体检、手机视图与暗黑模式预览；同时保留右侧内嵌浏览器与 Chrome/Edge/Brave/Opera/Vivaldi 扩展支持。",
    quickPrompts: [
      "打开 qq.com 并截图、检查控制台和性能概况",
      "在右侧浏览器打开 http://localhost:5173 并检查页面交互状态",
      "用浏览器打开百度并搜索今年春夏女装风衣流行趋势",
    ],
    sections: [
      {
        heading: "停止并先选对执行表面（Stop: choose the right surface）",
        bullets: [
          "显式浏览器意图优先：当用户明确点名内置浏览器、Chrome、Edge 或要求打开/展示页面、检查视觉与交互状态、测试 localhost 或点击填写表单时，必须走 Browser 表面，不擅自用其他接口替代，也不退化为 Computer Use 键鼠识屏。",
          "显式浏览器是硬约束：用户明确指定 Chrome 或 Edge 时，只使用该浏览器；若该浏览器尚未安装 XUTI 扩展，则明确提示前往插件设置安装，绝不静默切换到其他浏览器。",
          "纯语义 URL 优先工具与 API：若用户只附带网页链接或已有打开标签页上下文但仅需正文摘要、经营数据查询或联网检索，优先调用 fetch_url_context、业务查询工具或 search_web，不滥用浏览器自动化。",
        ],
      },
      {
        heading: "登录认证与隐私红线",
        bullets: [
          "遇登录墙绝不绕过：当目标页面要求登录或验证身份时，暂停操作并明确请用户在目标浏览器中亲自登录后继续，严禁改用搜索引擎或其他站点替代绕过。",
          "只读发现与零凭证窥探：扩展通信严格限制为受管页面可见 DOM 摘要与显式导航动作，绝不读取浏览器 cookies、localStorage、密码库或本地配置文件目录。",
        ],
      },
    ],
  },
};

export type BrowserSurfaceDecision =
  | {
      surface: "in_app" | "chrome" | "edge" | "brave" | "opera" | "vivaldi" | "extension";
      explicit: boolean;
      reason: string;
    }
  | {
      surface: "prefer_tool";
      explicit: false;
      reason: string;
    }
  | {
      surface: "unavailable";
      requested: BrowserFamily | "extension";
      explicit: true;
      reason: string;
      action: "install_extension" | "enable_browser_plugin";
    };

const EXPLICIT_BROWSER_PATTERNS: Array<{
  family: BrowserFamily | "extension";
  label: string;
  pattern: RegExp;
}> = [
  {
    family: "in_app",
    label: "应用内右侧浏览器",
    pattern:
      /(?:应用内浏览器|内置浏览器|右侧浏览器|侧边栏浏览器|右侧网页|in-?app\s*browser|\biab\b)/i,
  },
  {
    family: "chrome",
    label: "Chrome",
    pattern: /(?:\bchrome\b|谷歌浏览器)/i,
  },
  {
    family: "edge",
    label: "Edge",
    pattern: /(?:\bedge\b|微软浏览器)/i,
  },
  {
    family: "brave",
    label: "Brave",
    pattern: /\bbrave\b/i,
  },
  {
    family: "opera",
    label: "Opera",
    pattern: /\bopera\b/i,
  },
  {
    family: "vivaldi",
    label: "Vivaldi",
    pattern: /\bvivaldi\b/i,
  },
  {
    family: "extension",
    label: "外部浏览器扩展",
    pattern: /(?:外部浏览器|浏览器扩展|本地浏览器插件)/u,
  },
];

const EXPLICIT_BROWSER_ACTION_RE =
  /(?:打开|访问|前往|进入|展示|预览|测试|检查.*(?:页面|界面|交互|样式|按钮|结账|表单|控制台|性能|网络)|点击|点开|填写|输入|滚动|截图|控制台|console|性能|lighthouse|网络请求|手机视图|暗黑模式|localhost|127\.0\.0\.1)/iu;

const SEMANTIC_READ_ONLY_RE =
  /(?:总结|概括|翻译|提炼|分析|提取要点|解读|对比|查一下.*数据|这篇(?:文章|网页|链接)讲了什么)/u;

const HAS_URL_RE = /(?:https?:\/\/[^\s]+|\blocalhost:\d+)/i;

/**
 * 确定性执行「Stop: choose the right surface before any browser action」表面路由决策。
 * 统一服务于工作台智能发送分流、浏览器任务面板与单元测试。
 */
export function resolveBrowserSurface(input: {
  instruction: string;
  settings: AssistantPluginSettings;
  isDesktopApp: boolean;
  extensionConnected: boolean;
  detectedBrowserFamily?: BrowserFamily;
  hasActiveEmbeddedTab?: boolean;
  chromeDevToolsAvailable?: boolean;
}): BrowserSurfaceDecision {
  const text = input.instruction.trim();
  if (!input.settings.browserEnabled) {
    return {
      surface: "unavailable",
      requested: "in_app",
      explicit: true,
      reason: "Browser 插件当前已关闭，请在工作台「插件中心」启用后再操作浏览器。",
      action: "enable_browser_plugin",
    };
  }

  // 1) 检查是否显式点名了具体浏览器家族或应用内浏览器
  let explicitMatch:
    | { family: BrowserFamily | "extension"; label: string }
    | undefined;
  for (const candidate of EXPLICIT_BROWSER_PATTERNS) {
    if (candidate.pattern.test(text)) {
      explicitMatch = { family: candidate.family, label: candidate.label };
      break;
    }
  }

  if (explicitMatch) {
    const strict =
      input.settings.strictExplicitBrowser &&
      isHookEnabled(input.settings, "enforce_browser_surface");

    if (explicitMatch.family === "in_app") {
      if (input.isDesktopApp || input.extensionConnected) {
        return {
          surface: "in_app",
          explicit: true,
          reason: "用户显式指定应用内浏览器，已锁定右侧内嵌浏览器表面。",
        };
      }
      return {
        surface: "unavailable",
        requested: "in_app",
        explicit: true,
        reason:
          "当前网页尚未连接 XUTI 浏览器扩展，无法驱动应用内嵌浏览器；请前往「插件中心 → Browser」安装扩展，或使用 XUTI Windows 桌面端。",
        action: "install_extension",
      };
    }

    if (explicitMatch.family === "extension") {
      if (input.extensionConnected) {
        return {
          surface: input.detectedBrowserFamily || "extension",
          explicit: true,
          reason: "已连接当前外部浏览器扩展实例。",
        };
      }
      return {
        surface: "unavailable",
        requested: "extension",
        explicit: true,
        reason:
          "未检测到已连接的外部浏览器扩展。请前往「插件中心 → Browser」为你的浏览器安装 XUTI 扩展，不会静默改用其他通道。",
        action: "install_extension",
      };
    }

    // 明确点名了 Chrome / Edge / Brave / Opera / Vivaldi
    if (explicitMatch.family === "chrome" && input.chromeDevToolsAvailable) {
      return {
        surface: "chrome",
        explicit: true,
        reason: "用户显式指定 Google Chrome，已直连本机原版 Chrome DevTools MCP 引擎。",
      };
    }
    const matchesCurrentFamily =
      input.extensionConnected &&
      input.detectedBrowserFamily === explicitMatch.family;
    if (matchesCurrentFamily) {
      return {
        surface: explicitMatch.family,
        explicit: true,
        reason: `用户显式指定 ${explicitMatch.label}，已绑定当前已连接的 ${explicitMatch.label} 扩展。`,
      };
    }
    if (strict) {
      return {
        surface: "unavailable",
        requested: explicitMatch.family,
        explicit: true,
        reason: `你明确指定了 ${explicitMatch.label}，但当前未在已安装 XUTI 扩展的 ${explicitMatch.label} 中连接。请前往「插件中心 → Browser」安装并打开 ${explicitMatch.label} 扩展，不会静默改用其他浏览器。`,
        action: "install_extension",
      };
    }
  }

  // 2) 未显式指定浏览器：遵循「纯语义 URL 优先 API / 工具，不滥用浏览器」
  const hasLocalhost = /\b(?:localhost|127\.0\.0\.1)(?::\d+)?\b/i.test(text);
  const explicitUiIntent = EXPLICIT_BROWSER_ACTION_RE.test(text) || hasLocalhost;
  const pureSemanticUrl =
    HAS_URL_RE.test(text) &&
    !hasLocalhost &&
    SEMANTIC_READ_ONLY_RE.test(text) &&
    !/(?:打开|点击|填写|输入|滚动|截图|登录|查看页面|测试|控制台|console|性能|lighthouse|网络请求|手机视图|暗黑模式)/iu.test(text);

  if (input.settings.preferApiOverBrowser && pureSemanticUrl) {
    return {
      surface: "prefer_tool",
      explicit: false,
      reason:
        "该请求属于基于 URL 的纯文本语义分析，按策略优先调用 URL 上下文抓取或业务工具，不启动浏览器 UI 自动化。",
    };
  }

  if (!explicitUiIntent && !input.hasActiveEmbeddedTab) {
    return {
      surface: "prefer_tool",
      explicit: false,
      reason: "未包含明确浏览器交互意图，优先交由对话工具与业务 API 处理。",
    };
  }

  // 3) 按用户偏好或运行时默认选择最合适的可用浏览器表面
  if (input.isDesktopApp) {
    if (
      input.chromeDevToolsAvailable &&
      (input.settings.preferredBrowserSurface === "chrome" ||
        (input.settings.preferredBrowserSurface === "auto" &&
          /(?:截图|控制台|console|性能|lighthouse|网络请求|手机视图|暗黑模式)/iu.test(text)))
    ) {
      return {
        surface: "chrome",
        explicit: false,
        reason: "桌面端已就绪原版 Chrome DevTools MCP 引擎，优先处理截图与调试诊断请求。",
      };
    }
    return {
      surface: "in_app",
      explicit: false,
      reason: "桌面端默认优先使用原生内嵌浏览器表面。",
    };
  }
  if (input.extensionConnected) {
    const preferred = input.settings.preferredBrowserSurface;
    if (preferred !== "auto" && preferred === input.detectedBrowserFamily) {
      return {
        surface: preferred,
        explicit: false,
        reason: `使用你偏好的 ${preferred} 浏览器扩展表面。`,
      };
    }
    return {
      surface: input.detectedBrowserFamily || "in_app",
      explicit: false,
      reason: "使用当前已连接的 XUTI 浏览器扩展表面。",
    };
  }
  return {
    surface: "unavailable",
    requested: "in_app",
    explicit: true,
    reason:
      "尚未安装或启用 XUTI 浏览器扩展。请前往「插件中心 → Browser」一键安装 Chrome / Edge / Brave / Opera / Vivaldi 扩展。",
    action: "install_extension",
  };
}

export function isHookEnabled(
  settings: AssistantPluginSettings,
  hookId: PluginHookRuleId,
): boolean {
  const hook = settings.hooks.find((item) => item.id === hookId);
  return hook ? hook.enabled : true;
}

/** 规范化应用名称/进程名用于白名单比对（忽略大小写与 .exe 后缀） */
export function normalizeAppIdentifier(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/\.exe$/i, "")
    .replace(/\s+/g, " ");
}

/** 判断目标 Windows 应用是否在用户授权白名单内（白名单为空时放行，走既定逐窗口确认流程） */
export function isAppAllowedByWhitelist(
  application: string,
  allowedApps: readonly string[],
): boolean {
  if (!allowedApps.length) return true;
  const target = normalizeAppIdentifier(application);
  if (!target) return false;
  for (const entry of allowedApps) {
    const normalized = normalizeAppIdentifier(entry);
    if (!normalized) continue;
    if (target === normalized || target.includes(normalized)) return true;
    const preset = PRESET_COMPUTER_USE_APPS.find(
      (p) =>
        normalizeAppIdentifier(p.id) === normalized ||
        normalizeAppIdentifier(p.label) === normalized ||
        normalizeAppIdentifier(p.processHint) === normalized,
    );
    if (preset) {
      const candidates = [preset.id, preset.label, preset.processHint].map(
        normalizeAppIdentifier,
      );
      if (candidates.some((c) => target === c || target.includes(c))) {
        return true;
      }
    }
  }
  return false;
}

const SENSITIVE_ACTION_RE =
  /(?:支付|付款|结算|立即购买|确认下单|转账|充值|删除|清空|卸载|格式化|发送消息|确认发送|提交审批|重置密码|修改权限|授权登录|验证码|password|checkout|pay\s*now|delete|remove|uninstall|transfer)/i;

const LOGIN_WALL_URL_RE =
  /(?:\/login|\/signin|\/sign-in|\/auth|\/oauth|passport\.|sso\.|accounts\.google|login\.taobao|login\.live)/i;

const LOGIN_WALL_TEXT_RE =
  /(?:扫码登录|账号密码登录|手机验证码登录|请输入密码|请先登录|登录后继续|sign\s*in\s*to\s*continue|log\s*in\s*to\s*your\s*account)/i;

export type HookEvaluationContext = {
  plugin: "computer_use" | "browser";
  event: PluginHookEvent;
  application?: string;
  actionSummary?: string;
  targetText?: string;
  inputType?: string;
  pageUrl?: string;
  pageTitle?: string;
  pageExcerpt?: string;
};

export type HookEvaluationResult = {
  decision: "allow" | "require_confirmation" | "block" | "pause_for_login";
  matchedHookIds: PluginHookRuleId[];
  reason?: string;
};

/** 确定性执行任务生命周期钩子（白名单拦截、敏感操作确认、登录墙暂停与回执审计） */
export function evaluatePluginHooks(
  settings: AssistantPluginSettings,
  ctx: HookEvaluationContext,
): HookEvaluationResult {
  const matchedHookIds: PluginHookRuleId[] = [];

  if (ctx.plugin === "computer_use") {
    if (!settings.computerUseEnabled) {
      return {
        decision: "block",
        matchedHookIds: [],
        reason: "Computer Use 插件当前已关闭，请在工作台「插件中心」启用后再执行电脑任务。",
      };
    }

    if (
      (ctx.event === "before_task" || ctx.event === "before_action") &&
      ctx.application &&
      isHookEnabled(settings, "require_app_whitelist") &&
      !isAppAllowedByWhitelist(ctx.application, settings.allowedApps)
    ) {
      matchedHookIds.push("require_app_whitelist");
      return {
        decision: "block",
        matchedHookIds,
        reason: `应用「${ctx.application}」尚未加入 Computer Use 允许列表，已自动暂停拦截；请在「插件中心 → Computer Use」授权该应用后继续。`,
      };
    }

    if (
      ctx.event === "before_action" &&
      settings.confirmSensitiveActions &&
      isHookEnabled(settings, "block_sensitive_ui")
    ) {
      const combined = `${ctx.actionSummary || ""} ${ctx.targetText || ""}`.trim();
      if (
        ctx.inputType?.toLowerCase() === "password" ||
        SENSITIVE_ACTION_RE.test(combined)
      ) {
        matchedHookIds.push("block_sensitive_ui");
        return {
          decision: "require_confirmation",
          matchedHookIds,
          reason:
            "生命周期钩子检测到敏感操作（如密码输入、支付、删除或外发确认），已暂停自动化并交由你亲自确认。",
        };
      }
    }

    if (
      ctx.event === "after_action" &&
      isHookEnabled(settings, "verify_action_receipt")
    ) {
      matchedHookIds.push("verify_action_receipt");
    }
    return { decision: "allow", matchedHookIds };
  }

  // Browser 插件生命周期钩子
  if (!settings.browserEnabled) {
    return {
      decision: "block",
      matchedHookIds: [],
      reason: "Browser 插件当前已关闭，请在工作台「插件中心」启用后再操作浏览器。",
    };
  }

  if (
    (ctx.event === "on_auth_wall" || ctx.event === "before_action") &&
    isHookEnabled(settings, "pause_on_login_wall")
  ) {
    const looksLikeAuth =
      ctx.inputType?.toLowerCase() === "password" ||
      LOGIN_WALL_URL_RE.test(ctx.pageUrl || "") ||
      LOGIN_WALL_TEXT_RE.test(`${ctx.pageTitle || ""} ${(ctx.pageExcerpt || "").slice(0, 600)}`);
    if (looksLikeAuth) {
      matchedHookIds.push("pause_on_login_wall");
      return {
        decision: "pause_for_login",
        matchedHookIds,
        reason:
          "检测到当前页面需要登录或身份认证。请你在当前浏览器亲自完成登录后告诉我继续（不会自动绕过或改用其他来源）。",
      };
    }
  }

  if (
    ctx.event === "before_action" &&
    settings.confirmSensitiveActions &&
    isHookEnabled(settings, "audit_step_log")
  ) {
    const combined = `${ctx.actionSummary || ""} ${ctx.targetText || ""}`.trim();
    if (SENSITIVE_ACTION_RE.test(combined)) {
      matchedHookIds.push("audit_step_log");
      return {
        decision: "require_confirmation",
        matchedHookIds,
        reason:
          "浏览器生命周期钩子拦截到高风险动作（支付、删除或确认提交），请你在右侧浏览器中亲自核对并操作。",
      };
    }
  }

  if (
    ctx.event === "after_action" &&
    isHookEnabled(settings, "audit_step_log")
  ) {
    matchedHookIds.push("audit_step_log");
  }
  return { decision: "allow", matchedHookIds };
}

export type AssistantPluginCenterState = {
  settings: AssistantPluginSettings;
  skills: Partial<
    Record<"computer_use" | "computerUse" | "browser", PluginSkillDocument>
  >;
  computerUseRuntime: {
    onlineDeviceCount: number;
    authorizedDeviceCount: number;
    devices: Array<{
      id: string;
      name: string;
      platform: string;
      online: boolean;
      crossWindowAuthorized: boolean;
      version: string;
    }>;
  };
};

/**
 * 兼容后端全局 Envelope `camel()` 将 `skills.computer_use` 转为 `skills.computerUse` 的情况，
 * 并在缺省时安全回退至契约内置技能文档。
 */
export function resolvePluginSkill(
  skills:
    | Partial<
        Record<"computer_use" | "computerUse" | "browser", PluginSkillDocument>
      >
    | undefined,
  plugin: "computer_use" | "browser",
): PluginSkillDocument {
  if (plugin === "computer_use") {
    return (
      skills?.computer_use ??
      skills?.computerUse ??
      PLUGIN_SKILL_DOCUMENTS.computer_use
    );
  }
  return skills?.browser ?? PLUGIN_SKILL_DOCUMENTS.browser;
}
