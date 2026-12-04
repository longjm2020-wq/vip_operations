import { useEffect, useState } from "react";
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

const DEFAULT_TIMEOUT = 10000;

/** 检查页面 DOM 标记，判断浏览器是否已注入 XUTI 小序浏览器助手扩展。 */
export function isBrowserExtensionDetected(): boolean {
  if (typeof document === "undefined") return false;
  return Boolean(document.documentElement?.dataset?.xutiExtensionVersion);
}

function requestExtensionBridge<T>(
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
