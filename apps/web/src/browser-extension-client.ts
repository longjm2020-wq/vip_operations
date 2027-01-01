import { useCallback, useEffect, useState } from "react";
import {
  XUTI_EXTENSION_CHANNEL,
  isValidExtensionAutomationAction,
  parseExtensionFrameKey,
  type BrowserExtensionAutomationActResult,
  type BrowserExtensionAutomationAction,
  type BrowserExtensionAutomationInspectResult,
  type BrowserExtensionFrameCommand,
  type BrowserExtensionFrameState,
  type BrowserExtensionInfo,
} from "../../../packages/contracts/src/browser-extension.js";
import { assistantWebsiteUrl } from "../../../packages/contracts/src/assistant-web-command.js";
import { localCollectorUrl } from "../../../packages/contracts/src/competitor-local.js";

const DEFAULT_TIMEOUT = 10000;
const EMBED_PREF_KEY_PREFIX = "xuti:browser-embed-enabled:";
export const BROWSER_EMBED_PREF_EVENT = "xuti-browser-embed-pref-changed";

function embedPrefStorageKey(userId?: string | number) {
  const normalized = userId === undefined || userId === null ? "" : String(userId).trim();
  return `${EMBED_PREF_KEY_PREFIX}${normalized || "default"}`;
}

/** 读取当前账号是否允许在工作台右栏启用浏览器扩展框架内嵌（默认开启）。 */
export function getBrowserEmbedPreference(userId?: string | number): boolean {
  if (typeof window === "undefined") return true;
  try {
    const raw = window.localStorage?.getItem(embedPrefStorageKey(userId));
    if (raw === "0" || raw === "false") return false;
    return true;
  } catch {
    return true;
  }
}

/** 保存当前账号的框架内嵌偏好并通知同页所有组件立即生效。 */
export function setBrowserEmbedPreference(
  enabled: boolean,
  userId?: string | number,
): void {
  if (typeof window === "undefined") return;
  const key = embedPrefStorageKey(userId);
  const normalized = userId === undefined || userId === null ? "" : String(userId).trim();
  try {
    window.localStorage?.setItem(key, enabled ? "1" : "0");
  } catch {
    // 隐私模式或禁用存储时仍通过事件维持当前页状态
  }
  window.dispatchEvent(
    new CustomEvent(BROWSER_EMBED_PREF_EVENT, {
      detail: { userId: normalized || "default", enabled },
    }),
  );
}

/** React Hook：实时订阅工作台「浏览器内嵌」偏好开关变化。 */
export function useBrowserEmbedPreference(
  userId?: string | number,
): [boolean, (enabled: boolean) => void] {
  const [enabled, setEnabled] = useState<boolean>(() =>
    getBrowserEmbedPreference(userId),
  );

  useEffect(() => {
    setEnabled(getBrowserEmbedPreference(userId));
    if (typeof window === "undefined") return;
    const targetKey = embedPrefStorageKey(userId);
    const onCustom = () => setEnabled(getBrowserEmbedPreference(userId));
    const onStorage = (event: StorageEvent) => {
      if (!event.key || event.key === targetKey) {
        setEnabled(getBrowserEmbedPreference(userId));
      }
    };
    window.addEventListener(BROWSER_EMBED_PREF_EVENT, onCustom);
    window.addEventListener("storage", onStorage);
    return () => {
      window.removeEventListener(BROWSER_EMBED_PREF_EVENT, onCustom);
      window.removeEventListener("storage", onStorage);
    };
  }, [userId]);

  const update = useCallback(
    (next: boolean) => {
      setEnabled(next);
      setBrowserEmbedPreference(next, userId);
    },
    [userId],
  );

  return [enabled, update];
}

export type ExtensionInstallOption = {
  href: string;
  label: string;
  isStore: boolean;
  storeName?: "Edge" | "Chrome";
};

export type BrowserExtensionFamily =
  | "chrome"
  | "edge"
  | "brave"
  | "opera"
  | "vivaldi";

export type BrowserExtensionChannel = {
  family: BrowserExtensionFamily;
  name: string;
  description: string;
  installUrl: string;
  fallbackZipUrl: string;
  storeBadge: string;
};

/** 识别当前运行的 Chromium 系浏览器家族（只读检测 User-Agent，不读取任何用户配置或凭证） */
export function detectBrowserFamily(
  userAgent?: string,
  hasBraveApi?: boolean,
): BrowserExtensionFamily {
  const ua =
    userAgent ?? (typeof navigator !== "undefined" ? navigator.userAgent : "");
  const isBrave =
    hasBraveApi ??
    (typeof navigator !== "undefined" &&
      Boolean((navigator as Navigator & { brave?: unknown }).brave));
  if (/\bEdg\//i.test(ua)) return "edge";
  if (/\bOPR\/|\bOpera\b/i.test(ua)) return "opera";
  if (/\bVivaldi\//i.test(ua)) return "vivaldi";
  if (isBrave || /\bBrave\b/i.test(ua)) return "brave";
  return "chrome";
}

/** 面向工作台「Browser 插件设置」的五大主流浏览器扩展安装/连接目录 */
export function getBrowserExtensionChannels(options?: {
  edgeStoreUrl?: string;
  chromeStoreUrl?: string;
}): BrowserExtensionChannel[] {
  const env = (import.meta as { env?: Record<string, string | undefined> }).env;
  const chromeUrl =
    validHttpsStoreUrl(
      options?.chromeStoreUrl ??
        env?.VITE_CHROME_EXTENSION_STORE_URL ??
        DEFAULT_CHROME_EXTENSION_STORE_URL,
    ) || "/downloads/xuti-browser-extension.zip";
  const edgeUrl =
    validHttpsStoreUrl(
      options?.edgeStoreUrl ??
        env?.VITE_EDGE_EXTENSION_STORE_URL ??
        DEFAULT_EDGE_EXTENSION_STORE_URL,
    ) || "/downloads/xuti-browser-extension.zip";
  const fallbackZipUrl = "/downloads/xuti-browser-extension.zip";
  return [
    {
      family: "chrome",
      name: "XUTI for Chrome",
      description: "在 Chrome 中安装此扩展程序，将小序连接到你的浏览器",
      installUrl: chromeUrl,
      fallbackZipUrl,
      storeBadge: "Chrome 应用商店",
    },
    {
      family: "edge",
      name: "XUTI for Edge",
      description: "在 Edge 中安装此扩展程序，将小序连接到你的浏览器",
      installUrl: edgeUrl,
      fallbackZipUrl,
      storeBadge: "Edge 加载项商店",
    },
    {
      family: "brave",
      name: "XUTI 浏览器扩展程序（Brave）",
      description: "在 Brave 中通过 Chrome 商店或离线包安装扩展，将小序连接到你的浏览器",
      installUrl: chromeUrl,
      fallbackZipUrl,
      storeBadge: "兼容 Chrome 扩展",
    },
    {
      family: "opera",
      name: "XUTI 浏览器扩展程序（Opera）",
      description: "在 Opera 中安装此扩展程序，将小序连接到你的浏览器",
      installUrl: chromeUrl,
      fallbackZipUrl,
      storeBadge: "兼容 Chrome 扩展",
    },
    {
      family: "vivaldi",
      name: "XUTI 浏览器扩展程序（Vivaldi）",
      description: "在 Vivaldi 中安装此扩展程序，将小序连接到你的浏览器",
      installUrl: chromeUrl,
      fallbackZipUrl,
      storeBadge: "兼容 Chrome 扩展",
    },
  ];
}

/** 已审核上线的 Microsoft Edge 加载项商店直链（支持环境变量或参数覆盖）。 */
export const DEFAULT_EDGE_EXTENSION_STORE_URL =
  "https://microsoftedge.microsoft.com/addons/detail/hmdpliidpfflpdjbbgcfdngnjlfffahn";

/** 已审核上线的 Google Chrome 应用商店直链（支持环境变量或参数覆盖）。 */
export const DEFAULT_CHROME_EXTENSION_STORE_URL =
  "https://chromewebstore.google.com/detail/hngbjefpjgaoiobaooggnjofbnnhkmii";

export type BrowserSearchEngine = "google" | "baidu";

export type BrowserSearchEngineOption = {
  id: BrowserSearchEngine;
  label: string;
  placeholder: string;
  homeUrl: string;
  buildUrl: (query: string) => string;
};

/** 本地浏览器新标签页默认搜索引擎配置：默认谷歌，支持下拉切换为百度。 */
export const BROWSER_SEARCH_ENGINES: Record<
  BrowserSearchEngine,
  BrowserSearchEngineOption
> = {
  google: {
    id: "google",
    label: "Google",
    placeholder: "使用 Google 搜索，或输入网址…",
    homeUrl: "https://www.google.com/",
    buildUrl: (query: string) =>
      `https://www.google.com/search?q=${encodeURIComponent(query)}`,
  },
  baidu: {
    id: "baidu",
    label: "百度",
    placeholder: "使用百度搜索，或输入网址…",
    homeUrl: "https://www.baidu.com/",
    buildUrl: (query: string) =>
      `https://www.baidu.com/s?wd=${encodeURIComponent(query)}`,
  },
};

/** 将搜索框或地址栏输入解析为安全 HTTPS 目标：合法 HTTPS 网址直接打开，关键词使用选定搜索引擎检索，拒绝不安全协议或凭据地址。 */
export function resolveBrowserInputUrl(
  rawInput: string,
  engine: BrowserSearchEngine = "google",
): { url: string; kind: "url" | "search"; title: string } | undefined {
  const trimmed = rawInput.trim();
  if (!trimmed || trimmed.length > 2048) return undefined;

  if (/^(?:javascript|data|vbscript|file|blob|about):/i.test(trimmed)) {
    return undefined;
  }

  const explicitScheme = /^([a-z][a-z0-9+.-]*):\/\//i.exec(trimmed);
  if (explicitScheme) {
    const scheme = explicitScheme[1].toLowerCase();
    if (scheme === "http") {
      try {
        const parsed = new URL(trimmed);
        if (
          (parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1") &&
          !parsed.username &&
          !parsed.password
        ) {
          return {
            url: parsed.href,
            kind: "url",
            title: parsed.host,
          };
        }
      } catch {
        return undefined;
      }
      return undefined;
    }
    if (scheme !== "https") {
      return undefined;
    }
    const safe = assistantWebsiteUrl(trimmed);
    if (!safe) return undefined;
    return { url: safe, kind: "url", title: new URL(safe).hostname };
  }

  // 支持简写 localhost:PORT 或 127.0.0.1:PORT 本地开发页面测试
  const bareLocalhost = /^(localhost|127\.0\.0\.1)(:\d{2,5})(\/[^\s]*)?$/i.exec(
    trimmed,
  );
  if (bareLocalhost) {
    try {
      const parsed = new URL(`http://${trimmed}`);
      return { url: parsed.href, kind: "url", title: parsed.host };
    } catch {
      return undefined;
    }
  }

  const directUrl = assistantWebsiteUrl(trimmed);
  if (directUrl) {
    return {
      url: directUrl,
      kind: "url",
      title: new URL(directUrl).hostname,
    };
  }

  const targetEngine =
    BROWSER_SEARCH_ENGINES[engine] ?? BROWSER_SEARCH_ENGINES.google;
  return {
    url: targetEngine.buildUrl(trimmed),
    kind: "search",
    title: `${trimmed} - ${targetEngine.label}`,
  };
}

function validHttpsStoreUrl(raw?: string): string | undefined {
  const value = raw?.trim();
  if (!value) return undefined;
  try {
    const parsed = new URL(value);
    if (parsed.protocol === "https:" && !parsed.username && !parsed.password) {
      return parsed.href;
    }
  } catch {
    return undefined;
  }
  return undefined;
}

/** 解析当前浏览器的扩展安装入口：已配商店链接优先一键商店安装，未配置则回退站内 ZIP 安装包。 */
export function getExtensionInstallOption(options?: {
  userAgent?: string;
  edgeStoreUrl?: string;
  chromeStoreUrl?: string;
}): ExtensionInstallOption {
  const env = (import.meta as { env?: Record<string, string | undefined> }).env;
  const ua =
    options?.userAgent ??
    (typeof navigator !== "undefined" ? navigator.userAgent : "");
  const isEdge = /\bEdg\//.test(ua);
  const edgeUrl = validHttpsStoreUrl(
    options?.edgeStoreUrl !== undefined
      ? options.edgeStoreUrl
      : (env?.VITE_EDGE_EXTENSION_STORE_URL ?? DEFAULT_EDGE_EXTENSION_STORE_URL),
  );
  const chromeUrl = validHttpsStoreUrl(
    options?.chromeStoreUrl !== undefined
      ? options.chromeStoreUrl
      : (env?.VITE_CHROME_EXTENSION_STORE_URL ??
          DEFAULT_CHROME_EXTENSION_STORE_URL),
  );

  if (isEdge) {
    if (edgeUrl) {
      return {
        href: edgeUrl,
        label: "前往 Edge 商店一键添加",
        isStore: true,
        storeName: "Edge",
      };
    }
    if (chromeUrl) {
      return {
        href: chromeUrl,
        label: "前往 Chrome 商店一键添加",
        isStore: true,
        storeName: "Chrome",
      };
    }
  } else {
    if (chromeUrl) {
      return {
        href: chromeUrl,
        label: "前往 Chrome 商店一键添加",
        isStore: true,
        storeName: "Chrome",
      };
    }
    if (edgeUrl) {
      return {
        href: edgeUrl,
        label: "前往 Edge 商店一键添加",
        isStore: true,
        storeName: "Edge",
      };
    }
  }

  return {
    href: "/downloads/xuti-browser-extension.zip",
    label: "下载 Chrome / Edge 扩展包",
    isStore: false,
  };
}

/** 检查页面 DOM 标记，判断浏览器是否已注入 XUTI 小序浏览器助手扩展。 */
export function isBrowserExtensionDetected(): boolean {
  if (typeof document === "undefined") return false;
  return Boolean(document.documentElement?.dataset?.xutiExtensionVersion);
}

export function requestExtensionBridge<T>(
  action: string,
  payload?: unknown,
  timeout = DEFAULT_TIMEOUT,
  signal?: AbortSignal,
): Promise<T> {
  if (typeof window === "undefined") {
    return Promise.reject(new Error("当前环境不支持浏览器扩展"));
  }
  const id =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(16).slice(2)}`;
  const origin = window.location.origin;

  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const cleanup = () => {
      window.clearTimeout(timer);
      window.removeEventListener("message", onMessage);
      signal?.removeEventListener("abort", onAbort);
    };
    const finish = (error?: Error, data?: T) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (error) reject(error);
      else resolve(data as T);
    };
    const onAbort = () => finish(new Error("扩展请求已取消"));
    const onMessage = (event: MessageEvent) => {
      if (event.source !== window || event.origin !== origin) return;
      const msg = event.data;
      if (
        !msg ||
        typeof msg !== "object" ||
        msg.channel !== XUTI_EXTENSION_CHANNEL ||
        msg.direction !== "ext-to-page" ||
        msg.id !== id
      ) {
        return;
      }
      if (msg.ok) finish(undefined, msg.data as T);
      else
        finish(
          new Error(typeof msg.error === "string" ? msg.error : "扩展执行失败"),
        );
    };
    const timer = window.setTimeout(
      () => finish(new Error("浏览器扩展响应超时，请确认扩展已启用并刷新页面")),
      timeout,
    );

    if (signal?.aborted) {
      onAbort();
      return;
    }
    signal?.addEventListener("abort", onAbort, { once: true });
    window.addEventListener("message", onMessage);
    window.postMessage(
      {
        channel: XUTI_EXTENSION_CHANNEL,
        direction: "page-to-ext",
        id,
        action,
        payload,
      },
      origin,
    );
  });
}

/** 通过统一「XUTI 小序浏览器助手」扩展执行竞品只读采集指令。 */
export function extensionCompetitorCollectorRequest(
  cmd: "PING" | "NAVIGATE" | "READ" | "FOCUS" | "RELEASE",
  runId: string,
  url?: string,
  signal?: AbortSignal,
): Promise<any> {
  if (!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(runId)) {
    return Promise.reject(new Error("任务无效"));
  }
  let normalizedUrl: string | undefined;
  if (cmd === "NAVIGATE") {
    const safe = localCollectorUrl(url);
    if (!safe) {
      return Promise.reject(
        new Error("只支持指定品牌销量第一页和唯品会商品详情页"),
      );
    }
    normalizedUrl = safe;
  }
  const timeout = cmd === "NAVIGATE" ? 15000 : 10000;
  return requestExtensionBridge<any>(
    `competitor.${cmd.toLowerCase()}`,
    {
      runId,
      ...(normalizedUrl ? { url: normalizedUrl } : {}),
    },
    timeout,
    signal,
  );
}

/** 握手检测扩展可用性并登记当前工作台标签页，激活域内框架解锁规则。 */
export function pingBrowserExtension(
  signal?: AbortSignal,
): Promise<BrowserExtensionInfo> {
  return requestExtensionBridge<BrowserExtensionInfo>(
    "ping",
    undefined,
    3000,
    signal,
  );
}

export function registerExtensionHost(
  signal?: AbortSignal,
): Promise<{ ok: boolean; tabId?: number }> {
  return requestExtensionBridge<{ ok: boolean; tabId?: number }>(
    "register-host",
    undefined,
    3000,
    signal,
  );
}

/** 控制工作台内嵌的指定扩展标签页执行后退、前进或刷新。 */
export function controlExtensionFrame(
  frameKey: string,
  command: BrowserExtensionFrameCommand,
  signal?: AbortSignal,
): Promise<{ ok: boolean }> {
  if (!parseExtensionFrameKey(`xuti-embed-tab:${frameKey}`)) {
    return Promise.reject(new Error("无效的内嵌标签页标识"));
  }
  return requestExtensionBridge<{ ok: boolean }>(
    "frame-navigate",
    { frameKey, command },
    6000,
    signal,
  );
}

/** 通过扩展在新浏览器标签页打开经过安全校验的 HTTPS 网址（兜底模式）。 */
export function openExtensionBrowserTab(
  url: string,
  signal?: AbortSignal,
): Promise<{ ok: boolean }> {
  const safeUrl = assistantWebsiteUrl(url.trim());
  if (!safeUrl) {
    return Promise.reject(new Error("请输入不含账号和密码的 HTTPS 网址"));
  }
  return requestExtensionBridge<{ ok: boolean }>(
    "open-tab",
    { url: safeUrl },
    5000,
    signal,
  );
}

/** 获取内嵌标签页的可交互元素与文本快照，供后续网页端自动化能力使用。 */
export function inspectExtensionFrame(
  frameKey: string,
  signal?: AbortSignal,
): Promise<BrowserExtensionAutomationInspectResult> {
  if (!parseExtensionFrameKey(`xuti-embed-tab:${frameKey}`)) {
    return Promise.reject(new Error("无效的内嵌标签页标识"));
  }
  return requestExtensionBridge<BrowserExtensionAutomationInspectResult>(
    "automation.inspect",
    { frameKey },
    10000,
    signal,
  );
}

/** 对工作台内嵌标签页执行标准化 DOM 自动化动作（click/type/scroll/press/focus/waitForSelector）。 */
export function actOnExtensionFrame(
  frameKey: string,
  action: BrowserExtensionAutomationAction,
  signal?: AbortSignal,
): Promise<BrowserExtensionAutomationActResult> {
  if (!parseExtensionFrameKey(`xuti-embed-tab:${frameKey}`)) {
    return Promise.reject(new Error("无效的内嵌标签页标识"));
  }
  if (!isValidExtensionAutomationAction(action)) {
    return Promise.reject(new Error("自动化操作参数无效或超出安全范围"));
  }
  return requestExtensionBridge<BrowserExtensionAutomationActResult>(
    "automation.act",
    { frameKey, action },
    20000,
    signal,
  );
}

/** 采集当前工作台可见窗口截图（为后续视觉+DOM 混合自动化预留）。 */
export function captureExtensionViewport(
  signal?: AbortSignal,
): Promise<{ dataUrl: string; capturedAt: number }> {
  return requestExtensionBridge<{ dataUrl: string; capturedAt: number }>(
    "automation.capture",
    undefined,
    10000,
    signal,
  );
}

/** 订阅来自扩展内嵌帧的状态同步（URL/标题）与新标签页打开事件。 */
export function subscribeExtensionEvents(handlers: {
  onFrameState?: (state: BrowserExtensionFrameState) => void;
  onOpenTab?: (payload: { frameKey: string; url: string }) => void;
}): () => void {
  if (typeof window === "undefined") return () => {};
  const origin = window.location.origin;
  const listener = (event: MessageEvent) => {
    if (event.source !== window || event.origin !== origin) return;
    const msg = event.data;
    if (
      !msg ||
      typeof msg !== "object" ||
      msg.channel !== XUTI_EXTENSION_CHANNEL ||
      msg.direction !== "ext-event"
    ) {
      return;
    }
    if (msg.event === "xuti-frame-state" && msg.payload) {
      const payload = msg.payload as Partial<BrowserExtensionFrameState>;
      if (typeof payload.frameKey === "string") {
        handlers.onFrameState?.({
          frameKey: payload.frameKey,
          url: typeof payload.url === "string" ? payload.url : "",
          title: typeof payload.title === "string" ? payload.title : "",
          updatedAt:
            typeof payload.updatedAt === "number"
              ? payload.updatedAt
              : Date.now(),
        });
      }
    } else if (msg.event === "xuti-frame-open-tab" && msg.payload) {
      const payload = msg.payload as { frameKey?: unknown; url?: unknown };
      if (
        typeof payload.frameKey === "string" &&
        typeof payload.url === "string"
      ) {
        const safeUrl = assistantWebsiteUrl(payload.url);
        if (safeUrl) {
          handlers.onOpenTab?.({ frameKey: payload.frameKey, url: safeUrl });
        }
      }
    }
  };
  window.addEventListener("message", listener);
  return () => window.removeEventListener("message", listener);
}

/** 自动检测并维持 XUTI 浏览器扩展握手状态。 */
export function useBrowserExtension(enabled: boolean): {
  ready: boolean;
  info?: BrowserExtensionInfo;
} {
  const [info, setInfo] = useState<BrowserExtensionInfo>();

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    const controller = new AbortController();

    const probe = () => {
      if (!isBrowserExtensionDetected()) return;
      void pingBrowserExtension(controller.signal)
        .then((result) => {
          if (!cancelled) setInfo(result);
        })
        .catch(() => {});
    };

    probe();
    const timer = window.setTimeout(probe, 250);
    const onReady = () => probe();
    window.addEventListener("xuti-extension-ready", onReady);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      controller.abort();
      window.removeEventListener("xuti-extension-ready", onReady);
    };
  }, [enabled]);

  return {
    ready: Boolean(enabled && info),
    info: enabled ? info : undefined,
  };
}
