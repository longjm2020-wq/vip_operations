import {
  assistantWebsiteUrl,
  type AssistantWebOpenResult,
} from "../../../packages/contracts/src/assistant-web-command.js";
import {
  getBrowserEmbedPreference,
  isBrowserExtensionDetected,
} from "./browser-extension-client.js";
import { canEmbedLocalBrowser, isDesktopClient } from "./desktop-client.js";

/** 通知工作台展开右侧内嵌浏览器并导航的自定义事件名（桌面端原生 WebView2 与浏览器扩展通用）。 */
export const EMBEDDED_BROWSER_OPEN_EVENT = "xuti-open-embedded-url";

/** 右侧内嵌浏览器状态变更事件名（同步当前标签页 frameKey / URL / 标题给左侧小序对话）。 */
export const EMBEDDED_BROWSER_STATE_EVENT = "xuti-embedded-browser-state";

export type EmbeddedBrowserLiveState = {
  source: "desktop" | "extension";
  open: boolean;
  frameKey?: string;
  url: string;
  title: string;
  updatedAt: number;
};

let pendingEmbeddedBrowserUrl: string | undefined;
let latestEmbeddedBrowserState: EmbeddedBrowserLiveState | undefined;

/** 判断当前环境是否支持在工作台右侧直接展开内嵌浏览器（桌面端原生 WebView2 或已安装 XUTI 扩展的网页端）。 */
export function canOpenInEmbeddedBrowser(owner?: string): boolean {
  if (canEmbedLocalBrowser()) return true;
  if (isDesktopClient()) return false;
  return isBrowserExtensionDetected() && getBrowserEmbedPreference(owner);
}

/** 供右侧内嵌浏览器面板在挂载或同步时消费一次待打开网址。 */
export function consumePendingEmbeddedBrowserUrl(): string | undefined {
  const url = pendingEmbeddedBrowserUrl;
  pendingEmbeddedBrowserUrl = undefined;
  return url;
}

/** 发布右侧内嵌浏览器当前活动标签页的实时状态，供左侧小序对话感知并续接网页操作。 */
export function publishEmbeddedBrowserState(
  state: EmbeddedBrowserLiveState | undefined,
): void {
  latestEmbeddedBrowserState = state;
  if (typeof window !== "undefined" && typeof CustomEvent === "function") {
    window.dispatchEvent(
      new CustomEvent<EmbeddedBrowserLiveState | undefined>(
        EMBEDDED_BROWSER_STATE_EVENT,
        { detail: state },
      ),
    );
  }
}

/** 读取右侧内嵌浏览器最近一次上报的活动标签页状态。 */
export function getLatestEmbeddedBrowserState():
  | EmbeddedBrowserLiveState
  | undefined {
  return latestEmbeddedBrowserState;
}

/** 触发工作台展开右侧内嵌浏览器（桌面端原生 WebView2 或扩展内嵌），并可选导航至指定 HTTPS 网址。 */
export function openInEmbeddedBrowser(url?: string, owner?: string): boolean {
  if (!canOpenInEmbeddedBrowser(owner) || typeof window === "undefined") {
    return false;
  }
  let safeUrl: string | undefined;
  if (url?.trim()) {
    safeUrl = assistantWebsiteUrl(url.trim());
    if (!safeUrl) return false;
    pendingEmbeddedBrowserUrl = safeUrl;
  }
  window.dispatchEvent(
    new CustomEvent<{ url?: string }>(EMBEDDED_BROWSER_OPEN_EVENT, {
      detail: { url: safeUrl },
    }),
  );
  return true;
}

/** Call synchronously from Send/Enter, while browser user activation is still present. */
export function openAssistantWebsite(
  url: string,
  owner?: string,
): AssistantWebOpenResult {
  const target = assistantWebsiteUrl(url);
  if (!target) return "blocked";
  if (openInEmbeddedBrowser(target, owner)) {
    return "embedded";
  }
  return openWindow(target, false);
}

export function prepareAssistantWebsite(
  requestId: string,
  owner?: string,
): AssistantWebOpenResult {
  if (
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      requestId,
    )
  )
    return "blocked";
  // 支持右侧内嵌浏览器（桌面端或扩展端）时先展开右侧面板等待后端解析官网，避免弹出空白独立窗口
  if (canOpenInEmbeddedBrowser(owner) && openInEmbeddedBrowser(undefined, owner)) {
    return "pending";
  }
  const target = new URL("/assistant/open-website", window.location.origin);
  target.searchParams.set("requestId", requestId);
  return openWindow(target.href, true);
}

function openWindow(target: string, pending: boolean): AssistantWebOpenResult {
  let opened: Window | null = null;
  try {
    if (isDesktopClient()) {
      // 旧版桌面端（无内嵌浏览器能力）回退为独立窗口
      window.open(target, "_blank", "noopener,noreferrer");
      return pending ? "pending" : "requested";
    }
    opened = window.open("about:blank", "_blank");
    if (!opened) return "blocked";
    opened.opener = null;
    const referrer = opened.document.createElement("meta");
    referrer.name = "referrer";
    referrer.content = "no-referrer";
    opened.document.head.appendChild(referrer);
    opened.location.replace(target);
    return pending ? "pending" : "opened";
  } catch {
    opened?.close();
    return "blocked";
  }
}
