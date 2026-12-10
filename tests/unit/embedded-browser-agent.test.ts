import { afterEach, describe, expect, it, vi } from "vitest";
import { assistantWebOpenText } from "../../packages/contracts/src/assistant-web-command.js";

const envFlags = vi.hoisted(() => ({
  desktop: false,
  extensionDetected: true,
  embedPref: true,
}));

vi.mock("../../apps/web/src/desktop-client.js", () => ({
  isDesktopClient: () => envFlags.desktop,
  canEmbedLocalBrowser: () => envFlags.desktop,
}));

vi.mock("../../apps/web/src/browser-extension-client.js", () => ({
  isBrowserExtensionDetected: () => envFlags.extensionDetected,
  getBrowserEmbedPreference: () => envFlags.embedPref,
  inspectExtensionFrame: vi.fn(),
  actOnExtensionFrame: vi.fn(),
}));

import { parseEmbeddedBrowserTask } from "../../apps/web/src/embedded-browser-agent.js";

describe("embedded browser agent intent & copy", () => {
  afterEach(() => {
    envFlags.desktop = false;
    envFlags.extensionDetected = true;
    envFlags.embedPref = true;
  });

  it("formats clear right-pane embedded browser confirmation copy", () => {
    expect(
      assistantWebOpenText(
        { url: "https://www.qq.com/", title: "腾讯网" },
        "embedded",
      ),
    ).toContain("已在右侧浏览器中打开腾讯网（https://www.qq.com/）");
  });

  it("parses compound website open + in-page action requests for extension embedded browser", () => {
    const task = parseEmbeddedBrowserTask(
      "打开qq.com 查看星座相关的内容",
      undefined,
      "u1",
    );
    expect(task).toEqual({
      startUrl: "https://www.qq.com/",
      siteTitle: "腾讯网",
      instruction: "打开qq.com 查看星座相关的内容",
    });

    const cnTask = parseEmbeddedBrowserTask(
      "帮我打开腾讯网搜索汽车相关内容",
      undefined,
      "u1",
    );
    expect(cnTask?.startUrl).toBe("https://www.qq.com/");
  });

  it("keeps plain website opening on the fast direct-open channel", () => {
    expect(
      parseEmbeddedBrowserTask("打开腾讯网", undefined, "u1"),
    ).toBeUndefined();
    expect(
      parseEmbeddedBrowserTask("打开https://www.qq.com/", undefined, "u1"),
    ).toBeUndefined();
  });

  it("parses followup actions targeting an already-open embedded extension tab", () => {
    const live = {
      source: "extension" as const,
      open: true,
      frameKey: "ext-1",
      url: "https://www.qq.com/",
      title: "腾讯网",
      updatedAt: Date.now(),
    };
    const followup = parseEmbeddedBrowserTask("点击星座频道", live, "u1");
    expect(followup).toEqual({ instruction: "点击星座频道" });

    // 桌面端不走扩展自动化通道
    envFlags.desktop = true;
    expect(parseEmbeddedBrowserTask("点击星座频道", live, "u1")).toBeUndefined();
  });
});
