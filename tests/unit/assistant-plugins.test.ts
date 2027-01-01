import { describe, expect, it } from "vitest";
import {
  assistantPluginSettingsInputSchema,
  DEFAULT_PLUGIN_HOOKS,
  defaultPluginSettings,
  evaluatePluginHooks,
  isAppAllowedByWhitelist,
  normalizePluginHooks,
  PLUGIN_SKILL_DOCUMENTS,
  resolveBrowserSurface,
  resolvePluginSkill,
} from "../../packages/contracts/src/assistant-plugins.js";
import {
  detectBrowserFamily,
  getBrowserEmbedPreference,
  getBrowserExtensionChannels,
  resolveBrowserInputUrl,
  setBrowserEmbedPreference,
} from "../../apps/web/src/browser-extension-client.js";
import { parseAssistantSiteSearch } from "../../packages/contracts/src/assistant-web-command.js";
import { independentRoute } from "../../apps/web/src/independent-work.js";
import { interpretDraft } from "../../apps/web/src/assistant-work-intent.js";

describe("Computer Use 与 Browser 插件策略、表面路由与生命周期钩子", () => {
  it("默认配置包含完整内置生命周期钩子与技能文档，且支持幂等归一化", () => {
    const defaults = defaultPluginSettings();
    expect(defaults.computerUseEnabled).toBe(true);
    expect(defaults.browserEnabled).toBe(true);
    expect(defaults.hooks).toHaveLength(DEFAULT_PLUGIN_HOOKS.length);
    expect(PLUGIN_SKILL_DOCUMENTS.computer_use.quickPrompts.length).toBeGreaterThan(0);
    expect(PLUGIN_SKILL_DOCUMENTS.browser.quickPrompts.length).toBeGreaterThan(0);

    const parsed = assistantPluginSettingsInputSchema.safeParse(defaults);
    expect(parsed.success).toBe(true);

    const normalized = normalizePluginHooks([
      { id: "pause_on_login_wall", enabled: false },
      { id: "unknown_hook", enabled: true },
    ]);
    expect(normalized).toHaveLength(DEFAULT_PLUGIN_HOOKS.length);
    expect(
      normalized.find((h) => h.id === "pause_on_login_wall")?.enabled,
    ).toBe(false);
    expect(
      normalized.find((h) => h.id === "require_app_whitelist")?.enabled,
    ).toBe(true);
  });

  it("表面路由严格遵守显式浏览器约束，不静默替换指定浏览器", () => {
    const settings = defaultPluginSettings();

    // 用户显式指定 Chrome，但当前仅在 Edge 中连接扩展 -> 严禁静默切到 Edge
    const mismatch = resolveBrowserSurface({
      instruction: "用 Chrome 打开 https://example.com 检查登录按钮",
      settings,
      isDesktopApp: false,
      extensionConnected: true,
      detectedBrowserFamily: "edge",
    });
    expect(mismatch).toMatchObject({
      surface: "unavailable",
      requested: "chrome",
      explicit: true,
      action: "install_extension",
    });

    // 用户显式指定 Edge 且当前在已装扩展的 Edge 中 -> 命中 edge
    const matched = resolveBrowserSurface({
      instruction: "在 Edge 中打开 https://example.com 并点击搜索框",
      settings,
      isDesktopApp: false,
      extensionConnected: true,
      detectedBrowserFamily: "edge",
    });
    expect(matched).toMatchObject({
      surface: "edge",
      explicit: true,
    });

    // 用户显式指定应用内浏览器，桌面端原生就绪 -> 命中 in_app
    const inApp = resolveBrowserSurface({
      instruction: "在应用内浏览器打开 localhost:5173 测试结账流程",
      settings,
      isDesktopApp: true,
      extensionConnected: false,
    });
    expect(inApp).toMatchObject({
      surface: "in_app",
      explicit: true,
    });
  });

  it("纯语义 URL 查询优先使用 API / 抓取工具，测试 localhost 则走浏览器表面", () => {
    const settings = defaultPluginSettings();

    const semantic = resolveBrowserSurface({
      instruction: "帮我总结这篇网页要点 https://news.example.com/report",
      settings,
      isDesktopApp: false,
      extensionConnected: true,
      detectedBrowserFamily: "chrome",
    });
    expect(semantic).toMatchObject({
      surface: "prefer_tool",
      explicit: false,
    });

    const localhostTest = resolveBrowserSurface({
      instruction: "帮我测试 localhost:3000 的结账流程",
      settings,
      isDesktopApp: false,
      extensionConnected: true,
      detectedBrowserFamily: "chrome",
    });
    expect(localhostTest).toMatchObject({
      surface: "chrome",
      explicit: false,
    });

    // 关闭 Browser 插件时直接阻断并提示开启
    const disabled = resolveBrowserSurface({
      instruction: "打开百度搜索女装",
      settings: { ...settings, browserEnabled: false },
      isDesktopApp: true,
      extensionConnected: false,
    });
    expect(disabled).toMatchObject({
      surface: "unavailable",
      action: "enable_browser_plugin",
    });
  });

  it("Computer Use 应用白名单与敏感操作生命周期钩子精准拦截未授权与高风险动作", () => {
    expect(isAppAllowedByWhitelist("notepad.exe", [])).toBe(true);
    expect(isAppAllowedByWhitelist("notepad.exe", ["记事本"])).toBe(true);
    expect(isAppAllowedByWhitelist("devenv.exe", ["Visual Studio"])).toBe(true);
    expect(isAppAllowedByWhitelist("powershell.exe", ["记事本", "微信"])).toBe(
      false,
    );

    const restrictedSettings = {
      ...defaultPluginSettings(),
      allowedApps: ["记事本", "汽水音乐"],
    };

    const blockedApp = evaluatePluginHooks(restrictedSettings, {
      plugin: "computer_use",
      event: "before_action",
      application: "WeChat.exe",
      actionSummary: "点击联系人发送消息",
    });
    expect(blockedApp.decision).toBe("block");
    expect(blockedApp.matchedHookIds).toContain("require_app_whitelist");

    const sensitiveConfirm = evaluatePluginHooks(restrictedSettings, {
      plugin: "computer_use",
      event: "before_action",
      application: "notepad.exe",
      actionSummary: "点击确认删除全部草稿",
    });
    expect(sensitiveConfirm.decision).toBe("require_confirmation");
    expect(sensitiveConfirm.matchedHookIds).toContain("block_sensitive_ui");

    const safeAction = evaluatePluginHooks(restrictedSettings, {
      plugin: "computer_use",
      event: "before_action",
      application: "notepad.exe",
      actionSummary: "输入今日工作要点草稿",
    });
    expect(safeAction.decision).toBe("allow");
  });

  it("Browser 登录墙钩子自动暂停并要求用户亲自登录，绝不静默绕过", () => {
    const settings = defaultPluginSettings();

    const loginWall = evaluatePluginHooks(settings, {
      plugin: "browser",
      event: "on_auth_wall",
      pageUrl: "https://passport.example.com/login",
      pageTitle: "账号密码登录",
      pageExcerpt: "请扫码登录或输入密码后继续",
    });
    expect(loginWall.decision).toBe("pause_for_login");
    expect(loginWall.matchedHookIds).toContain("pause_on_login_wall");

    const sensitivePay = evaluatePluginHooks(settings, {
      plugin: "browser",
      event: "before_action",
      actionSummary: "点击立即支付按钮",
      targetText: "确认付款 ¥299",
      pageUrl: "https://shop.example.com/order",
    });
    expect(sensitivePay.decision).toBe("require_confirmation");
    expect(sensitivePay.matchedHookIds).toContain("audit_step_log");
  });

  it("多浏览器家族识别、五大浏览器连接目录与 localhost 本地测试地址解析正确", () => {
    expect(
      detectBrowserFamily(
        "Mozilla/5.0 Chrome/134.0.0.0 Safari/537.36 Edg/134.0.0.0",
        false,
      ),
    ).toBe("edge");
    expect(
      detectBrowserFamily(
        "Mozilla/5.0 Chrome/134.0.0.0 Safari/537.36 OPR/118.0.0.0",
        false,
      ),
    ).toBe("opera");
    expect(
      detectBrowserFamily(
        "Mozilla/5.0 Chrome/134.0.0.0 Safari/537.36 Vivaldi/7.1",
        false,
      ),
    ).toBe("vivaldi");
    expect(
      detectBrowserFamily("Mozilla/5.0 Chrome/134.0.0.0 Safari/537.36", true),
    ).toBe("brave");
    expect(
      detectBrowserFamily("Mozilla/5.0 Chrome/134.0.0.0 Safari/537.36", false),
    ).toBe("chrome");

    const channels = getBrowserExtensionChannels();
    expect(channels.map((c) => c.family)).toEqual([
      "chrome",
      "edge",
      "brave",
      "opera",
      "vivaldi",
    ]);

    expect(resolveBrowserInputUrl("http://localhost:5173/checkout")).toEqual({
      url: "http://localhost:5173/checkout",
      kind: "url",
      title: "localhost:5173",
    });
    expect(resolveBrowserInputUrl("localhost:3000")).toEqual({
      url: "http://localhost:3000/",
      kind: "url",
      title: "localhost:3000",
    });
    expect(resolveBrowserInputUrl("http://127.0.0.1:8080/health")).toEqual({
      url: "http://127.0.0.1:8080/health",
      kind: "url",
      title: "127.0.0.1:8080",
    });
    // 非本机明文 HTTP 与危险协议依然严格拒绝
    expect(resolveBrowserInputUrl("http://example.com")).toBeUndefined();
    expect(resolveBrowserInputUrl("javascript:alert(1)")).toBeUndefined();
  });

  it("抖音/B站等常用网站加播放动作指令可被直接识别与兜底路由，不误报「请说明要打开的网站」", async () => {
    const search = parseAssistantSiteSearch("打开抖音 播放一首爱你");
    expect(search).toEqual({
      url: "https://www.douyin.com/search/%E7%88%B1%E4%BD%A0",
      title: "抖音搜索 · 爱你",
      siteTitle: "抖音",
      query: "爱你",
    });

    const opts = {
      enabled: true,
      desktop: true,
      extension: false,
      autoChild: true,
      native: true,
      devices: [],
    };
    const routed = independentRoute("打开抖音 播放一首爱你", opts);
    expect(routed).toMatchObject({
      kind: "web",
      mode: "desktop",
      url: "https://www.douyin.com/",
    });

    // 即使语义识别模型未返回 website 槽位，本地网站兜底仍应成功构造后台浏览计划
    const fallback = await interpretDraft(
      "去抖音放一首爱你",
      opts,
      async () => ({ kind: "unclear", name: "", count: "", song: "" }),
    );
    expect(fallback.plan).toMatchObject({
      kind: "web",
      mode: "desktop",
      url: "https://www.douyin.com/search/%E7%88%B1%E4%BD%A0",
    });
  });

  it("兼容后端 Envelope camel() 转换后的 skills.computerUse 键名与数值型 userId", () => {
    const camelizedSkills = {
      computerUse: {
        ...PLUGIN_SKILL_DOCUMENTS.computer_use,
        title: "Computer Use (Camelized)",
      },
      browser: PLUGIN_SKILL_DOCUMENTS.browser,
    };
    expect(resolvePluginSkill(camelizedSkills, "computer_use").title).toBe(
      "Computer Use (Camelized)",
    );
    expect(resolvePluginSkill(camelizedSkills, "browser").id).toBe("browser");
    expect(resolvePluginSkill(undefined, "computer_use").id).toBe(
      "computer_use",
    );

    // 数值型 userId 不应因调用 .trim() 抛出 TypeError
    expect(() => setBrowserEmbedPreference(true, 1001)).not.toThrow();
    expect(getBrowserEmbedPreference(1001)).toBe(true);
  });
});
