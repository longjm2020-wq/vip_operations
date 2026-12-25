import { describe, expect, it } from "vitest";
import {
  defaultPluginSettings,
  PLUGIN_SKILL_DOCUMENTS,
  resolveBrowserSurface,
} from "../../packages/contracts/src/assistant-plugins.js";
import {
  parseChromeDevToolsTask,
  parseChromePages,
  parseConsoleStats,
  parseNetworkStats,
  parsePerformanceStats,
} from "../../apps/web/src/chrome-devtools-agent.js";

describe("原版 Chrome 眼睛与手（chrome-devtools-mcp）任务解析与诊断指标", () => {
  it("准确识别用户截图原句「打开qq.com 并截图、检查控制台和性能概况」", () => {
    const intent = parseChromeDevToolsTask(
      "打开qq.com 并截图、检查控制台和性能概况",
      { chromeAvailable: true, browserEnabled: true },
    );
    expect(intent).toBeDefined();
    expect(intent?.startUrl).toBe("https://www.qq.com/");
    expect(intent?.wantsScreenshot).toBe(true);
    expect(intent?.wantsConsole).toBe(true);
    expect(intent?.wantsNetwork).toBe(true);
    expect(intent?.wantsPerformance).toBe(true);
    expect(intent?.isQuickDiagnostics).toBe(true);
  });

  it("支持裸域名、localhost、手机视图、暗黑模式以及显式 Chrome 指令", () => {
    const mobile = parseChromeDevToolsTask(
      "检查 example.com 在手机视图和暗黑模式下的截图",
      { chromeAvailable: true },
    );
    expect(mobile?.startUrl).toBe("https://example.com/");
    expect(mobile?.wantsMobile).toBe(true);
    expect(mobile?.wantsDark).toBe(true);
    expect(mobile?.wantsScreenshot).toBe(true);

    const local = parseChromeDevToolsTask("用 Chrome 测试 localhost:5173 的登录按钮", {
      chromeAvailable: true,
    });
    expect(local?.startUrl).toBe("http://localhost:5173/");
    expect(local?.isQuickDiagnostics).toBe(false);
  });

  it("不误拦截普通问答、纯秒开站点命令、业务查询或桌面端不可用场景", () => {
    expect(
      parseChromeDevToolsTask("打开qq.com 并截图、检查控制台和性能概况", {
        chromeAvailable: false,
      }),
    ).toBeUndefined();
    expect(
      parseChromeDevToolsTask("打开腾讯网", { chromeAvailable: true }),
    ).toBeUndefined();
    expect(
      parseChromeDevToolsTask("查询聚水潭库存快照 12345", {
        chromeAvailable: true,
      }),
    ).toBeUndefined();
    expect(
      parseChromeDevToolsTask("今天杭州天气怎么样", { chromeAvailable: true }),
    ).toBeUndefined();
    expect(
      parseChromeDevToolsTask(
        "先在桌面建一个春装文件夹，再去百度搜今年春款趋势",
        { chromeAvailable: true },
      ),
    ).toBeUndefined();
  });

  it("分析网址控制台报错与性能概况不被误判为纯语义 prefer_tool", () => {
    const decision = resolveBrowserSurface({
      instruction: "分析 https://qq.com 的控制台报错和性能概况",
      settings: defaultPluginSettings(),
      isDesktopApp: true,
      extensionConnected: false,
      chromeDevToolsAvailable: true,
    });
    expect(decision).toMatchObject({
      surface: "chrome",
      explicit: false,
    });
  });

  it("已有活动 Chrome 页面时识别连续追问", () => {
    const followup = parseChromeDevToolsTask("帮我再截个图看看控制台报错", {
      chromeAvailable: true,
      hasActiveChromePage: true,
    });
    expect(followup).toBeDefined();
    expect(followup?.wantsScreenshot).toBe(true);
    expect(followup?.wantsConsole).toBe(true);
  });

  it("resolveBrowserSurface 在桌面端具备 Chrome DevTools 时直连原版 Chrome", () => {
    const settings = defaultPluginSettings();
    const explicitChrome = resolveBrowserSurface({
      instruction: "用 Chrome 打开 qq.com 并截图",
      settings,
      isDesktopApp: true,
      extensionConnected: false,
      chromeDevToolsAvailable: true,
    });
    expect(explicitChrome).toMatchObject({
      surface: "chrome",
      explicit: true,
    });

    const autoDiag = resolveBrowserSurface({
      instruction: "打开qq.com 并截图、检查控制台和性能概况",
      settings,
      isDesktopApp: true,
      extensionConnected: false,
      chromeDevToolsAvailable: true,
    });
    expect(autoDiag).toMatchObject({
      surface: "chrome",
      explicit: false,
    });
    expect(PLUGIN_SKILL_DOCUMENTS.browser.version).toBe("1.2.0");
  });

  it("正确解析 list_pages、控制台、网络与 Lighthouse 指标", () => {
    const pages = parseChromePages(
      "## Pages\n1: about:blank\n2: Example Domain (https://example.com/) [selected]",
    );
    expect(pages.selectedPageId).toBe(2);
    expect(pages.pages[1]?.url).toBe("https://example.com/");

    expect(
      parseConsoleStats("1 [error] Failed to load resource\n2 [warning] Deprecated API"),
    ).toEqual({ errors: 1, warnings: 1 });

    expect(
      parseNetworkStats(
        "reqid=1 GET https://qq.com/ 200\nreqid=2 GET https://qq.com/missing.js 404",
      ),
    ).toEqual({ total: 2, failed: 1 });

    expect(
      parsePerformanceStats("Performance score: 78\nLCP: 2.4 s"),
    ).toEqual({ performanceScore: 78, lcpMs: 2400 });
  });
});
