import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { runInNewContext } from "node:vm";
import JSZip from "jszip";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  XUTI_EXTENSION_CHANNEL,
  isValidExtensionAutomationAction,
  makeExtensionFrameName,
  parseExtensionFrameKey,
} from "../../packages/contracts/src/browser-extension.js";
import {
  BROWSER_EMBED_PREF_EVENT,
  BROWSER_SEARCH_ENGINES,
  DEFAULT_CHROME_EXTENSION_STORE_URL,
  DEFAULT_EDGE_EXTENSION_STORE_URL,
  actOnExtensionFrame,
  captureExtensionViewport,
  controlExtensionFrame,
  extensionCompetitorCollectorRequest,
  getBrowserEmbedPreference,
  getExtensionInstallOption,
  inspectExtensionFrame,
  isBrowserExtensionDetected,
  openExtensionBrowserTab,
  pingBrowserExtension,
  resolveBrowserInputUrl,
  setBrowserEmbedPreference,
  subscribeExtensionEvents,
} from "../../apps/web/src/browser-extension-client.js";

const root = path.resolve(import.meta.dirname, "../..");

function setupExtensionBridgeFixture(version = "1.0.0") {
  const listeners = new Set<(event: MessageEvent) => void>();
  const customListeners = new Map<string, Set<(event: Event) => void>>();
  const posted: unknown[] = [];
  const storageMap = new Map<string, string>();

  type MockExtensionWindow = {
    location: { origin: string };
    localStorage: {
      getItem: (key: string) => string | null;
      setItem: (key: string, value: string) => void;
    };
    addEventListener: (type: string, fn: (event: MessageEvent) => void) => void;
    removeEventListener: (type: string, fn: (event: MessageEvent) => void) => void;
    dispatchEvent: (event: Event) => boolean;
    setTimeout: typeof globalThis.setTimeout;
    clearTimeout: typeof globalThis.clearTimeout;
    postMessage: (data: unknown, targetOrigin: string) => void;
    dispatchMessage: (
      data: unknown,
      origin?: string,
      source?: unknown,
    ) => void;
  };

  const mockWindow: MockExtensionWindow = {
    location: { origin: "https://vip-web-production.up.railway.app" },
    localStorage: {
      getItem: (key: string) => storageMap.get(key) ?? null,
      setItem: (key: string, value: string) => {
        storageMap.set(key, value);
      },
    },
    addEventListener: (type: string, fn: (event: MessageEvent) => void) => {
      if (type === "message") listeners.add(fn);
      else {
        let set = customListeners.get(type);
        if (!set) {
          set = new Set();
          customListeners.set(type, set);
        }
        set.add(fn as unknown as (event: Event) => void);
      }
    },
    removeEventListener: (type: string, fn: (event: MessageEvent) => void) => {
      if (type === "message") listeners.delete(fn);
      else customListeners.get(type)?.delete(fn as unknown as (event: Event) => void);
    },
    dispatchEvent: (event: Event) => {
      customListeners.get(event.type)?.forEach((fn) => fn(event));
      return true;
    },
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    postMessage: (data: unknown, targetOrigin: string) => {
      posted.push({ data, targetOrigin });
    },
    dispatchMessage: (
      data: unknown,
      origin = "https://vip-web-production.up.railway.app",
      source?: unknown,
    ) => {
      const resolvedSource = source === undefined ? mockWindow : source;
      listeners.forEach((fn) =>
        fn({
          data,
          origin,
          source: resolvedSource,
        } as MessageEvent),
      );
    },
  };

  vi.stubGlobal("window", mockWindow);
  vi.stubGlobal("document", {
    documentElement: {
      dataset: version ? { xutiExtensionVersion: version } : {},
    },
  });

  return {
    posted,
    mockWindow,
    replyLast: (ok: boolean, data?: unknown, error?: string) => {
      const last = posted.at(-1) as { data?: { id?: string } } | undefined;
      mockWindow.dispatchMessage({
        channel: XUTI_EXTENSION_CHANNEL,
        direction: "ext-to-page",
        id: last?.data?.id,
        ok,
        data,
        error,
      });
    },
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("browser extension protocol and package", () => {
  it("validates managed iframe names and automation actions strictly", () => {
    expect(makeExtensionFrameName("ext-1")).toBe("xuti-embed-tab:ext-1");
    expect(parseExtensionFrameKey("xuti-embed-tab:ext-1")).toBe("ext-1");
    expect(parseExtensionFrameKey("other:ext-1")).toBeUndefined();
    expect(parseExtensionFrameKey("xuti-embed-tab:bad/key")).toBeUndefined();
    expect(() => makeExtensionFrameName("bad key")).toThrow();

    expect(
      isValidExtensionAutomationAction({ kind: "click", selector: "#submit" }),
    ).toBe(true);
    expect(
      isValidExtensionAutomationAction({ kind: "click", x: 100, y: 200 }),
    ).toBe(true);
    expect(
      isValidExtensionAutomationAction({
        kind: "type",
        selector: "input[name='q']",
        text: "连衣裙",
        submit: true,
      }),
    ).toBe(true);
    expect(
      isValidExtensionAutomationAction({
        kind: "waitForSelector",
        selector: ".result",
        timeoutMs: 3000,
      }),
    ).toBe(true);

    expect(isValidExtensionAutomationAction({ kind: "click" })).toBe(false);
    expect(
      isValidExtensionAutomationAction({
        kind: "type",
        selector: "#a",
        text: "x".repeat(4001),
      }),
    ).toBe(false);
    expect(
      isValidExtensionAutomationAction({
        kind: "waitForSelector",
        selector: "#a",
        timeoutMs: 90000,
      }),
    ).toBe(false);
    expect(
      isValidExtensionAutomationAction({ kind: "eval", code: "1+1" }),
    ).toBe(false);
  });

  it("contains valid Manifest V3 config, DNR rules, scripts and PNG icons", async () => {
    const extDir = path.join(root, "apps/browser-extension");
    const manifest = JSON.parse(
      await fs.readFile(path.join(extDir, "manifest.json"), "utf8"),
    );
    expect(manifest.manifest_version).toBe(3);
    expect(manifest.permissions).toEqual(["declarativeNetRequest", "storage"]);
    expect(manifest.permissions).not.toContain("scripting");
    expect(manifest.content_scripts).toHaveLength(3);
    expect(manifest.content_scripts[0]).toMatchObject({
      js: ["background-page.js"], matches: ["https://*/*"], all_frames: false,
    });
    expect(manifest.content_scripts[1].js).toContain("bridge-host.js");
    expect(manifest.content_scripts[2].js).toContain("bridge-frame.js");
    expect(manifest.content_scripts[2].all_frames).toBe(true);
    const worker = await fs.readFile(path.join(extDir, "background.js"), "utf8");
    expect(worker).toContain("ext.storage.session");
    expect(worker).not.toMatch(/storage\.(?:sync|local)\b/);

    const rules = JSON.parse(
      await fs.readFile(path.join(extDir, "rules.json"), "utf8"),
    );
    expect(rules[0].condition.resourceTypes).toEqual(["sub_frame"]);
    expect(rules[0].condition.initiatorDomains).toContain(
      "vip-web-production.up.railway.app",
    );

    for (const rel of [
      "background.js",
      "bridge-host.js",
      "bridge-frame.js",
      "popup.html",
      "popup.js",
      "README.txt",
      "icons/icon-16.png",
      "icons/icon-48.png",
      "icons/icon-128.png",
    ]) {
      const stat = await fs.stat(path.join(extDir, rel));
      expect(stat.size).toBeGreaterThan(0);
    }
  });

  it("packages xuti-browser-extension.zip cleanly with matching SHA-256", async () => {
    const scriptPath = path.join(root, "scripts/prepare-browser-extension.mjs");
    execFileSync(process.execPath, [scriptPath], { stdio: "pipe" });
    const manifest = JSON.parse(
      await fs.readFile(
        path.join(root, "apps/browser-extension/manifest.json"),
        "utf8",
      ),
    );
    const downloads = path.join(root, "apps/web/public/downloads");
    const zipBytes = await fs.readFile(
      path.join(downloads, "xuti-browser-extension.zip"),
    );
    const release = JSON.parse(
      await fs.readFile(
        path.join(downloads, "xuti-browser-extension-release.json"),
        "utf8",
      ),
    );
    const digest = createHash("sha256").update(zipBytes).digest("hex");
    expect(release.version).toBe(manifest.version);
    expect(release.sha256).toBe(digest);

    const archive = await JSZip.loadAsync(zipBytes);
    expect(archive.file("manifest.json")).toBeTruthy();
    expect(archive.file("background.js")).toBeTruthy();
    expect(archive.file("background-page.js")).toBeTruthy();
    expect(archive.file("bridge-host.js")).toBeTruthy();
    expect(archive.file("bridge-frame.js")).toBeTruthy();
    expect(archive.file("rules.json")).toBeTruthy();
    expect(archive.file("STORE_SUBMISSION.md")).toBeNull();
    expect(archive.file("content-xuti.js")).toBeNull();
    expect(archive.file("options.html")).toBeNull();
    expect(archive.file("options.js")).toBeNull();

    const privacyStat = await fs.stat(
      path.join(
        root,
        "apps/web/public/downloads/browser-extension-privacy.html",
      ),
    );
    expect(privacyStat.size).toBeGreaterThan(500);
  });
});

describe("browser extension web client bridge", () => {
  it("handles ping, frame commands, tab creation and automation RPC over same-origin postMessage", async () => {
    const f = setupExtensionBridgeFixture("1.0.0");
    expect(isBrowserExtensionDetected()).toBe(true);

    const pingPromise = pingBrowserExtension();
    f.replyLast(true, {
      version: "1.0.0",
      protocolVersion: 1,
      capabilities: ["embed-frame", "frame-sync", "dom-automation-v1"],
      tabId: 12,
    });
    await expect(pingPromise).resolves.toMatchObject({
      version: "1.0.0",
      tabId: 12,
    });

    const navPromise = controlExtensionFrame("ext-1", "reload");
    expect(f.posted.at(-1)).toMatchObject({
      targetOrigin: "https://vip-web-production.up.railway.app",
      data: {
        channel: XUTI_EXTENSION_CHANNEL,
        direction: "page-to-ext",
        action: "frame-navigate",
        payload: { frameKey: "ext-1", command: "reload" },
      },
    });
    f.replyLast(true, { ok: true });
    await expect(navPromise).resolves.toEqual({ ok: true });

    await expect(openExtensionBrowserTab("javascript:alert(1)")).rejects.toThrow(
      "HTTPS",
    );
    const tabPromise = openExtensionBrowserTab("qq.com");
    expect((f.posted.at(-1) as { data: { payload: { url: string } } }).data.payload.url).toBe(
      "https://qq.com/",
    );
    f.replyLast(true, { ok: true });
    await expect(tabPromise).resolves.toEqual({ ok: true });

    const inspectPromise = inspectExtensionFrame("ext-1");
    f.replyLast(true, {
      frameKey: "ext-1",
      url: "https://www.baidu.com/",
      title: "百度一下",
      viewport: { width: 800, height: 600, scrollX: 0, scrollY: 0 },
      textExcerpt: "百度",
      elements: [],
    });
    await expect(inspectPromise).resolves.toMatchObject({ title: "百度一下" });

    const actPromise = actOnExtensionFrame("ext-1", {
      kind: "click",
      selector: "#su",
    });
    f.replyLast(true, {
      ok: true,
      frameKey: "ext-1",
      action: "click",
      url: "https://www.baidu.com/",
      title: "百度一下",
    });
    await expect(actPromise).resolves.toMatchObject({ ok: true, action: "click" });

    const capturePromise = captureExtensionViewport();
    f.replyLast(true, { dataUrl: "data:image/jpeg;base64,abc", capturedAt: 1 });
    await expect(capturePromise).resolves.toMatchObject({ capturedAt: 1 });
  });

  it("ignores cross-origin bridge messages and unsafe URLs in frame events", () => {
    const f = setupExtensionBridgeFixture("1.0.0");
    const states: unknown[] = [];
    const opened: unknown[] = [];
    const unsub = subscribeExtensionEvents({
      onFrameState: (state) => states.push(state),
      onOpenTab: (payload) => opened.push(payload),
    });

    // 跨源消息应被忽略
    f.mockWindow.dispatchMessage(
      {
        channel: XUTI_EXTENSION_CHANNEL,
        direction: "ext-event",
        event: "xuti-frame-state",
        payload: { frameKey: "ext-1", url: "https://evil.test/", title: "evil" },
      },
      "https://evil.test",
    );
    expect(states).toHaveLength(0);

    // 同源合法消息被接收，而危险协议打开标签请求被过滤
    f.mockWindow.dispatchMessage({
      channel: XUTI_EXTENSION_CHANNEL,
      direction: "ext-event",
      event: "xuti-frame-state",
      payload: { frameKey: "ext-1", url: "https://www.qq.com/", title: "腾讯网" },
    });
    f.mockWindow.dispatchMessage({
      channel: XUTI_EXTENSION_CHANNEL,
      direction: "ext-event",
      event: "xuti-frame-open-tab",
      payload: { frameKey: "ext-1", url: "file:///C:/secret" },
    });
    f.mockWindow.dispatchMessage({
      channel: XUTI_EXTENSION_CHANNEL,
      direction: "ext-event",
      event: "xuti-frame-open-tab",
      payload: { frameKey: "ext-1", url: "https://github.com/" },
    });

    expect(states).toHaveLength(1);
    expect(opened).toEqual([{ frameKey: "ext-1", url: "https://github.com/" }]);
    unsub();
  });

  it("persists per-user embed toggle preference and resolves store install options", () => {
    const f = setupExtensionBridgeFixture("1.0.0");
    let eventCount = 0;
    f.mockWindow.addEventListener(BROWSER_EMBED_PREF_EVENT, () => {
      eventCount += 1;
    });

    expect(getBrowserEmbedPreference("u1")).toBe(true);
    setBrowserEmbedPreference(false, "u1");
    expect(getBrowserEmbedPreference("u1")).toBe(false);
    expect(getBrowserEmbedPreference("u2")).toBe(true);
    expect(eventCount).toBe(1);

    expect(
      getExtensionInstallOption({
        userAgent: "Mozilla/5.0 Edg/131.0.0.0",
        edgeStoreUrl: "https://microsoftedge.microsoft.com/addons/detail/abc",
        chromeStoreUrl: "https://chromewebstore.google.com/detail/xyz",
      }),
    ).toEqual({
      href: "https://microsoftedge.microsoft.com/addons/detail/abc",
      label: "前往 Edge 商店一键添加",
      isStore: true,
      storeName: "Edge",
    });

    expect(
      getExtensionInstallOption({
        userAgent: "Mozilla/5.0 Chrome/131.0.0.0",
        edgeStoreUrl: "https://microsoftedge.microsoft.com/addons/detail/abc",
        chromeStoreUrl: "https://chromewebstore.google.com/detail/xyz",
      }),
    ).toEqual({
      href: "https://chromewebstore.google.com/detail/xyz",
      label: "前往 Chrome 商店一键添加",
      isStore: true,
      storeName: "Chrome",
    });

    expect(
      getExtensionInstallOption({
        userAgent: "Mozilla/5.0 Chrome/131.0.0.0",
        edgeStoreUrl: "https://microsoftedge.microsoft.com/addons/detail/abc",
        chromeStoreUrl: "",
      }),
    ).toEqual({
      href: "https://microsoftedge.microsoft.com/addons/detail/abc",
      label: "前往 Edge 商店一键添加",
      isStore: true,
      storeName: "Edge",
    });

    expect(
      getExtensionInstallOption({
        userAgent: "Mozilla/5.0 Chrome/131.0.0.0",
      }),
    ).toEqual({
      href: DEFAULT_CHROME_EXTENSION_STORE_URL,
      label: "前往 Chrome 商店一键添加",
      isStore: true,
      storeName: "Chrome",
    });

    expect(
      getExtensionInstallOption({
        userAgent: "Mozilla/5.0 Edg/131.0.0.0",
      }),
    ).toEqual({
      href: DEFAULT_EDGE_EXTENSION_STORE_URL,
      label: "前往 Edge 商店一键添加",
      isStore: true,
      storeName: "Edge",
    });

    expect(
      getExtensionInstallOption({
        userAgent: "Mozilla/5.0 Chrome/131.0.0.0",
        edgeStoreUrl: "",
        chromeStoreUrl: "",
      }),
    ).toEqual({
      href: "/downloads/xuti-browser-extension.zip",
      label: "下载 Chrome / Edge 扩展包",
      isStore: false,
    });
  });

  it("resolves new-tab search queries with Google by default, supports Baidu switching, and rejects unsafe schemes", () => {
    expect(BROWSER_SEARCH_ENGINES.google.label).toBe("Google");
    expect(BROWSER_SEARCH_ENGINES.baidu.label).toBe("百度");

    expect(resolveBrowserInputUrl("2026 女装趋势")).toEqual({
      url: "https://www.google.com/search?q=2026%20%E5%A5%B3%E8%A3%85%E8%B6%8B%E5%8A%BF",
      kind: "search",
      title: "2026 女装趋势 - Google",
    });

    expect(resolveBrowserInputUrl("2026 女装趋势", "baidu")).toEqual({
      url: "https://www.baidu.com/s?wd=2026%20%E5%A5%B3%E8%A3%85%E8%B6%8B%E5%8A%BF",
      kind: "search",
      title: "2026 女装趋势 - 百度",
    });

    expect(resolveBrowserInputUrl("React: hooks")).toEqual({
      url: "https://www.google.com/search?q=React%3A%20hooks",
      kind: "search",
      title: "React: hooks - Google",
    });

    expect(resolveBrowserInputUrl("github.com/openai")).toEqual({
      url: "https://github.com/openai",
      kind: "url",
      title: "github.com",
    });

    expect(resolveBrowserInputUrl("https://vop.vip.com/login")).toEqual({
      url: "https://vop.vip.com/login",
      kind: "url",
      title: "vop.vip.com",
    });

    expect(resolveBrowserInputUrl("javascript:alert(1)")).toBeUndefined();
    expect(resolveBrowserInputUrl("file:///C:/Windows")).toBeUndefined();
    expect(resolveBrowserInputUrl("http://example.com")).toBeUndefined();
    expect(
      resolveBrowserInputUrl("https://user:pass@example.com"),
    ).toBeUndefined();
    expect(resolveBrowserInputUrl("   ")).toBeUndefined();
  });

  it("supports competitor collection via XUTI browser extension background & validates URLs and routes", async () => {
    const f = setupExtensionBridgeFixture("1.0.2");
    const runId = "55555555-5555-4555-8555-555555555555";
    await expect(
      extensionCompetitorCollectorRequest("NAVIGATE", runId, "https://evil.test/"),
    ).rejects.toThrow("唯品会");

    const pingPromise = extensionCompetitorCollectorRequest("PING", runId);
    expect(f.posted.at(-1)).toMatchObject({
      data: {
        channel: XUTI_EXTENSION_CHANNEL,
        direction: "page-to-ext",
        action: "competitor.ping",
        payload: { runId },
      },
    });
    f.replyLast(true, { version: "1.0.2", protocolVersion: 1 });
    await expect(pingPromise).resolves.toMatchObject({ version: "1.0.2" });

    const bgSource = await fs.readFile(
      path.join(root, "apps/browser-extension/background.js"),
      "utf8",
    );
    let onMessage: any;
    const createdTabs: any[] = [];
    const updatedTabs: any[] = [];
    const sentMessages: any[] = [];
    const focusedWindows: any[] = [];
    const chrome = {
      runtime: {
        getManifest: () => ({ version: "1.0.2" }),
        onInstalled: { addListener: () => {} },
        onMessage: {
          addListener: (fn: any) => {
            onMessage = fn;
          },
        },
      },
      declarativeNetRequest: {
        updateSessionRules: async () => {},
      },
      tabs: {
        onRemoved: { addListener: () => {} },
        onUpdated: { addListener: () => {} },
        get: async (id: number) => ({
          id,
          windowId: 7,
          status: "complete",
          url: "https://detail.vip.com/detail-1-2.html",
        }),
        create: async (opts: any) => {
          createdTabs.push(opts);
          return { id: 88, windowId: 7, ...opts };
        },
        update: async (id: number, opts: any) => {
          updatedTabs.push({ id, ...opts });
          return { id, windowId: 7, ...opts };
        },
        sendMessage: async (tabId: number, msg: any, opts?: any) => {
          sentMessages.push({ tabId, msg, opts });
          return { status: "READY", data: { kind: "DETAILS" } };
        },
      },
      windows: {
        update: async (id: number, opts: any) => {
          focusedWindows.push({ id, ...opts });
          return {};
        },
      },
    };
    runInNewContext(bgSource, {
      globalThis: { chrome },
      URL,
      URLSearchParams,
      Set,
      Map,
      Date,
      Error,
    });
    const hostSender = {
      tab: { id: 10, windowId: 7 },
      frameId: 0,
      origin: "https://vip-web-production.up.railway.app",
      url: "https://vip-web-production.up.railway.app/analytics/competitors",
    };
    const callBg = (action: string, payload?: unknown, sender = hostSender) =>
      new Promise<any>((resolve) =>
        onMessage(
          { source: "xuti-host", action, payload },
          sender,
          resolve,
        ),
      );

    const pingRes = await callBg("ping");
    expect(pingRes.ok).toBe(true);
    expect(pingRes.data.capabilities).toContain("competitor-collector-v1");

    expect(
      (
        await callBg(
          "competitor.ping",
          { runId },
          {
            ...hostSender,
            url: "https://vip-web-production.up.railway.app/my-workspace",
          },
        )
      ).ok,
    ).toBe(false);

    expect(
      (
        await callBg("competitor.navigate", {
          runId,
          url: "https://evil.test/",
        })
      ).ok,
    ).toBe(false);

    expect(
      (
        await callBg("competitor.navigate", {
          runId,
          url: "https://detail.vip.com/detail-1-2.html?from=test",
        })
      ).ok,
    ).toBe(true);
    expect(createdTabs).toEqual([
      { url: "https://detail.vip.com/detail-1-2.html", active: false },
    ]);

    const readRes = await callBg("competitor.read", { runId });
    expect(readRes).toEqual({
      ok: true,
      data: { status: "READY", data: { kind: "DETAILS" } },
    });
    expect(sentMessages[0]).toMatchObject({
      tabId: 88,
      msg: {
        type: "xuti-competitor-read",
        expectedUrl: "https://detail.vip.com/detail-1-2.html",
      },
      opts: { frameId: 0 },
    });

    expect((await callBg("competitor.focus", { runId })).ok).toBe(true);
    expect(updatedTabs).toContainEqual({ id: 88, active: true });
    expect(focusedWindows).toContainEqual({ id: 7, focused: true });

    expect(
      (
        await callBg(
          "competitor.release",
          { runId },
          {
            ...hostSender,
            url: "https://vip-web-production.up.railway.app/products",
          },
        )
      ).ok,
    ).toBe(true);
  });
});
