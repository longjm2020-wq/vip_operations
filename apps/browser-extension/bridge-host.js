(() => {
  const ext = globalThis.chrome;
  const CHANNEL = "xuti-extension-host";
  const PROTOCOL_VERSION = 1;
  const manifest = ext.runtime.getManifest();

  function markReady() {
    const root = document.documentElement;
    if (!root) return false;
    root.dataset.xutiExtensionVersion = manifest.version;
    root.dataset.xutiExtensionProtocol = String(PROTOCOL_VERSION);
    return true;
  }

  if (!markReady()) {
    document.addEventListener("DOMContentLoaded", () => {
      if (markReady()) {
        window.dispatchEvent(
          new CustomEvent("xuti-extension-ready", {
            detail: { version: manifest.version, protocolVersion: PROTOCOL_VERSION },
          }),
        );
      }
    });
  } else {
    window.dispatchEvent(
      new CustomEvent("xuti-extension-ready", {
        detail: { version: manifest.version, protocolVersion: PROTOCOL_VERSION },
      }),
    );
  }

  // 页面加载即主动登记为工作台宿主标签，确保动态会话头解锁 rules 立即生效
  ext.runtime
    .sendMessage({ source: "xuti-host", action: "register-host" })
    .catch(() => {});

  window.addEventListener("message", (event) => {
    if (event.source !== window || event.origin !== window.location.origin) {
      return;
    }
    const payload = event.data;
    if (
      !payload ||
      typeof payload !== "object" ||
      payload.channel !== CHANNEL ||
      payload.direction !== "page-to-ext" ||
      typeof payload.id !== "string" ||
      typeof payload.action !== "string"
    ) {
      return;
    }
    if (payload.action === "workspace.open") {
      let site;
      try { site = new URL(payload.payload.url); } catch { return; }
      if (site.protocol !== "https:" || site.username || site.password ||
          !window.confirm("允许小序为本次任务在后台打开 " + site.origin +
            "？将使用此浏览器的登录状态，并将网页文字和控件摘要发给工作台模型。可切换到该标签接手。")) {
        window.postMessage({ channel: CHANNEL, direction: "ext-to-page", id: payload.id,
          ok: false, error: "未授权本次后台浏览" }, location.origin);
        return;
      }
    }
    ext.runtime
      .sendMessage({
        source: "xuti-host",
        action: payload.action,
        payload: payload.payload,
      })
      .then((reply) => {
        window.postMessage(
          {
            channel: CHANNEL,
            direction: "ext-to-page",
            id: payload.id,
            ok: Boolean(reply && reply.ok),
            data: reply?.data,
            error: reply?.error,
          },
          window.location.origin,
        );
      })
      .catch((cause) => {
        window.postMessage(
          {
            channel: CHANNEL,
            direction: "ext-to-page",
            id: payload.id,
            ok: false,
            error: cause instanceof Error ? cause.message : "扩展通信失败",
          },
          window.location.origin,
        );
      });
  });

  ext.runtime.onMessage.addListener((message) => {
    if (!message || typeof message !== "object") return false;
    if (
      message.type === "xuti-frame-state" ||
      message.type === "xuti-frame-open-tab"
    ) {
      window.postMessage(
        {
          channel: CHANNEL,
          direction: "ext-event",
          event: message.type,
          payload: message.payload,
        },
        window.location.origin,
      );
    }
    return false;
  });
})();
