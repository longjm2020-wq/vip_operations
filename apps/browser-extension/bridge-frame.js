(() => {
  if (window === window.top) return;
  const PREFIX = "xuti-embed-tab:";
  if (typeof window.name !== "string" || !window.name.startsWith(PREFIX)) return;
  const frameKey = window.name.slice(PREFIX.length);
  if (!/^[a-zA-Z0-9_-]{1,64}$/.test(frameKey)) return;

  const ext = globalThis.chrome;
  let lastUrl = "";
  let lastTitle = "";

  function reportState(force) {
    const url = window.location.href;
    const title = document.title || window.location.hostname || "网页";
    if (!force && url === lastUrl && title === lastTitle) return;
    lastUrl = url;
    lastTitle = title;
    ext.runtime
      .sendMessage({
        source: "xuti-frame",
        type: "frame-state",
        frameKey,
        url,
        title,
      })
      .catch(() => {});
  }

  ext.runtime
    .sendMessage({
      source: "xuti-frame",
      type: "frame-hello",
      frameKey,
      url: window.location.href,
      title: document.title || window.location.hostname || "网页",
    })
    .catch(() => {});

  reportState(true);
  window.addEventListener("load", () => reportState(true));
  window.addEventListener("pageshow", () => reportState(true));
  window.addEventListener("popstate", () => reportState(true));
  window.addEventListener("hashchange", () => reportState(true));

  const titleEl = document.querySelector("title");
  if (titleEl) {
    new MutationObserver(() => reportState(false)).observe(titleEl, {
      childList: true,
      characterData: true,
      subtree: true,
    });
  }
  // 轻量轮询覆盖 SPA history.pushState 等无标准事件的地址切换
  window.setInterval(() => reportState(false), 800);

  // 拦截左键点击的 target="_blank" 链接，改为在工作台右栏新建内嵌标签打开
  document.addEventListener(
    "click",
    (event) => {
      if (
        event.defaultPrevented ||
        event.button !== 0 ||
        event.metaKey ||
        event.ctrlKey ||
        event.shiftKey ||
        event.altKey
      ) {
        return;
      }
      const target = event.target;
      if (!(target instanceof Element)) return;
      const anchor = target.closest("a[href]");
      if (!anchor) return;
      const targetAttr = (anchor.getAttribute("target") || "").toLowerCase();
      if (targetAttr !== "_blank") return;
      const rawHref = anchor.getAttribute("href") || "";
      if (!rawHref) return;
      let resolved;
      try {
        resolved = new URL(rawHref, window.location.href);
      } catch {
        return;
      }
      if (resolved.protocol !== "https:") return;
      event.preventDefault();
      ext.runtime
        .sendMessage({
          source: "xuti-frame",
          type: "frame-open-tab",
          frameKey,
          url: resolved.href,
        })
        .catch(() => {});
    },
    true,
  );

  function buildUniqueSelector(el) {
    if (el.id && /^[a-zA-Z][\w-]*$/.test(el.id)) {
      return `#${CSS.escape(el.id)}`;
    }
    const parts = [];
    let current = el;
    let depth = 0;
    while (current && current.nodeType === 1 && depth < 5) {
      const tag = current.tagName.toLowerCase();
      if (tag === "html" || tag === "body") {
        parts.unshift(tag);
        break;
      }
      const testId = current.getAttribute("data-testid");
      if (testId) {
        parts.unshift(`${tag}[data-testid="${CSS.escape(testId)}"]`);
        break;
      }
      let nth = 1;
      let sibling = current.previousElementSibling;
      while (sibling) {
        if (sibling.tagName === current.tagName) nth += 1;
        sibling = sibling.previousElementSibling;
      }
      parts.unshift(`${tag}:nth-of-type(${nth})`);
      current = current.parentElement;
      depth += 1;
    }
    return parts.join(" > ");
  }

  function isVisibleElement(el) {
    const rect = el.getBoundingClientRect();
    if (rect.width < 2 || rect.height < 2) return false;
    const style = window.getComputedStyle(el);
    return (
      style.display !== "none" &&
      style.visibility !== "hidden" &&
      style.opacity !== "0"
    );
  }

  function collectInspectSnapshot() {
    const candidates = document.querySelectorAll(
      'a[href], button, input, textarea, select, [role="button"], [role="link"], [role="textbox"], [contenteditable="true"]',
    );
    const elements = [];
    for (const el of candidates) {
      if (elements.length >= 80) break;
      if (!(el instanceof HTMLElement) || !isVisibleElement(el)) continue;
      const rect = el.getBoundingClientRect();
      elements.push({
        index: elements.length,
        selector: buildUniqueSelector(el),
        tag: el.tagName.toLowerCase(),
        role: el.getAttribute("role") || undefined,
        text: (el.innerText || el.getAttribute("aria-label") || el.getAttribute("value") || "")
          .trim()
          .slice(0, 120),
        placeholder: el.getAttribute("placeholder") || undefined,
        href: el instanceof HTMLAnchorElement ? el.href : undefined,
        type: el instanceof HTMLInputElement ? el.type : undefined,
        rect: {
          x: Math.round(rect.left),
          y: Math.round(rect.top),
          width: Math.round(rect.width),
          height: Math.round(rect.height),
        },
      });
    }
    const textExcerpt = (document.body?.innerText || "")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 4000);
    return {
      frameKey,
      url: window.location.href,
      title: document.title || window.location.hostname || "网页",
      viewport: {
        width: window.innerWidth,
        height: window.innerHeight,
        scrollX: Math.round(window.scrollX),
        scrollY: Math.round(window.scrollY),
      },
      textExcerpt,
      elements,
    };
  }

  function setNativeInputValue(el, value) {
    const proto =
      el instanceof HTMLTextAreaElement
        ? HTMLTextAreaElement.prototype
        : el instanceof HTMLInputElement
          ? HTMLInputElement.prototype
          : null;
    const descriptor = proto
      ? Object.getOwnPropertyDescriptor(proto, "value")
      : null;
    if (descriptor && typeof descriptor.set === "function") {
      descriptor.set.call(el, value);
    } else if ("value" in el) {
      el.value = value;
    } else {
      el.textContent = value;
    }
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  }

  async function executeAutomationAction(action) {
    switch (action.kind) {
      case "click": {
        let target = action.selector
          ? document.querySelector(action.selector)
          : null;
        if (!target && typeof action.x === "number" && typeof action.y === "number") {
          target = document.elementFromPoint(action.x, action.y);
        }
        if (!(target instanceof HTMLElement)) {
          throw new Error("未找到要点击的元素");
        }
        target.scrollIntoView({ block: "center", inline: "center" });
        target.focus?.();
        const rect = target.getBoundingClientRect();
        const cx = rect.left + rect.width / 2;
        const cy = rect.top + rect.height / 2;
        for (const type of ["pointerdown", "mousedown", "mouseup", "click"]) {
          target.dispatchEvent(
            new MouseEvent(type, {
              bubbles: true,
              cancelable: true,
              clientX: cx,
              clientY: cy,
            }),
          );
        }
        return "clicked";
      }
      case "type": {
        const target = document.querySelector(action.selector);
        if (!(target instanceof HTMLElement)) {
          throw new Error("未找到要输入的文本框");
        }
        target.scrollIntoView({ block: "center", inline: "center" });
        target.focus();
        const current =
          "value" in target && typeof target.value === "string"
            ? target.value
            : "";
        const nextValue = action.clear === false ? current + action.text : action.text;
        setNativeInputValue(target, nextValue);
        if (action.submit) {
          target.dispatchEvent(
            new KeyboardEvent("keydown", { key: "Enter", code: "Enter", bubbles: true }),
          );
          target.dispatchEvent(
            new KeyboardEvent("keyup", { key: "Enter", code: "Enter", bubbles: true }),
          );
          if (target instanceof HTMLInputElement && target.form) {
            target.form.requestSubmit?.();
          }
        }
        return "typed";
      }
      case "scroll": {
        const dx = typeof action.deltaX === "number" ? action.deltaX : 0;
        const dy = typeof action.deltaY === "number" ? action.deltaY : 420;
        if (action.selector) {
          const target = document.querySelector(action.selector);
          if (!(target instanceof Element)) {
            throw new Error("未找到要滚动的容器");
          }
          target.scrollBy({ left: dx, top: dy, behavior: "smooth" });
        } else {
          window.scrollBy({ left: dx, top: dy, behavior: "smooth" });
        }
        return "scrolled";
      }
      case "press": {
        const target = action.selector
          ? document.querySelector(action.selector)
          : document.activeElement || document.body;
        if (!(target instanceof HTMLElement)) {
          throw new Error("未找到按键目标元素");
        }
        target.focus();
        target.dispatchEvent(
          new KeyboardEvent("keydown", { key: action.key, bubbles: true }),
        );
        target.dispatchEvent(
          new KeyboardEvent("keyup", { key: action.key, bubbles: true }),
        );
        return `pressed:${action.key}`;
      }
      case "focus": {
        const target = document.querySelector(action.selector);
        if (!(target instanceof HTMLElement)) {
          throw new Error("未找到要聚焦的元素");
        }
        target.scrollIntoView({ block: "center", inline: "center" });
        target.focus();
        return "focused";
      }
      case "waitForSelector": {
        const timeout = Math.min(15000, Math.max(100, action.timeoutMs || 5000));
        const startedAt = Date.now();
        while (Date.now() - startedAt < timeout) {
          const found = document.querySelector(action.selector);
          if (found instanceof HTMLElement && isVisibleElement(found)) {
            return "found";
          }
          await new Promise((resolve) => setTimeout(resolve, 150));
        }
        throw new Error(`等待元素超时：${action.selector}`);
      }
      default:
        throw new Error("不支持的自动化操作类型");
    }
  }

  ext.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!message || typeof message !== "object" || message.frameKey !== frameKey) {
      return false;
    }
    if (message.type === "xuti-frame-command") {
      if (message.command === "back") window.history.back();
      else if (message.command === "forward") window.history.forward();
      else if (message.command === "reload") window.location.reload();
      sendResponse({
        matched: true,
        url: window.location.href,
        title: document.title || "",
      });
      return false;
    }
    if (message.type === "xuti-automation-inspect") {
      sendResponse({ matched: true, ...collectInspectSnapshot() });
      return false;
    }
    if (message.type === "xuti-automation-act") {
      executeAutomationAction(message.action)
        .then((detail) => {
          reportState(true);
          sendResponse({
            matched: true,
            ok: true,
            frameKey,
            action: message.action.kind,
            url: window.location.href,
            title: document.title || "",
            detail,
          });
        })
        .catch((cause) => {
          sendResponse({
            matched: true,
            ok: false,
            frameKey,
            action: message.action?.kind || "unknown",
            url: window.location.href,
            title: document.title || "",
            detail: cause instanceof Error ? cause.message : "操作失败",
          });
        });
      return true;
    }
    return false;
  });
})();
