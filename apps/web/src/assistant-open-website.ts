import {
  assistantWebsiteUrl,
  type AssistantWebOpenResult,
} from "../../../packages/contracts/src/assistant-web-command.js";
import { canEmbedLocalBrowser, isDesktopClient } from "./desktop-client.js";

/** 桌面端通知工作台展开右侧原生内嵌浏览器并导航的自定义事件名。 */
export const EMBEDDED_BROWSER_OPEN_EVENT = "xuti-open-embedded-url";

let pendingEmbeddedBrowserUrl: string | undefined;

/** 供右侧原生内嵌浏览器面板在挂载同步矩形时消费一次待打开网址。 */
export function consumePendingEmbeddedBrowserUrl(): string | undefined {
  const url = pendingEmbeddedBrowserUrl;
  pendingEmbeddedBrowserUrl = undefined;
  return url;
}

/** 触发工作台展开右侧原生内嵌 WebView2 浏览器，并可选导航至指定 HTTPS 网址。 */
export function openInEmbeddedBrowser(url?: string): boolean {
  if (!canEmbedLocalBrowser() || typeof window === "undefined") return false;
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
export function openAssistantWebsite(url: string): AssistantWebOpenResult {
  const target = assistantWebsiteUrl(url);
  if (!target) return "blocked";
  if (openInEmbeddedBrowser(target)) {
    return "opened";
  }
  return openWindow(target, false);
}

export function prepareAssistantWebsite(
  requestId: string,
): AssistantWebOpenResult {
  if (
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      requestId,
    )
  )
    return "blocked";
  // 支持原生内嵌浏览器的桌面端先展开右侧面板等待后端解析官网，避免弹出空白独立窗口
  if (canEmbedLocalBrowser() && openInEmbeddedBrowser()) {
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
