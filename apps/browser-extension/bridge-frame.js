(() => {
  const ext = globalThis.chrome;
  const VIP_HOSTS = new Set([
    "category.vip.com",
    "detail.vip.com",
    "passport.vip.com",
  ]);

  function allowedCompetitorUrl(value) {
    if (typeof value !== "string" || value.length > 2000) return null;
    try {
      const u = new URL(value);
      if (u.protocol !== "https:" || u.port || u.username || u.password) {
        return null;
      }
      if (
        u.hostname === "detail.vip.com" &&
        /^\/detail-\d+-\d+\.html$/.test(u.pathname)
      ) {
        return u.origin + u.pathname;
      }
      if (
        u.hostname !== "category.vip.com" ||
        u.pathname !== "/suggest.php" ||
        u.searchParams.get("orderId") !== "6" ||
        !/^\d{1,20}$/.test(u.searchParams.get("brand_sn") || "") ||
        !u.searchParams.get("keyword") ||
        (u.searchParams.has("page") && u.searchParams.get("page") !== "1")
      ) {
        return null;
      }
      const q = new URLSearchParams({
        keyword: u.searchParams.get("keyword"),
        orderId: "6",
        brand_sn: u.searchParams.get("brand_sn"),
      });
      return u.origin + u.pathname + "?" + q;
    } catch {
      return null;
    }
  }

  function collectVipPublicPage(input) {
    const doc = document,
      href = input.href,
      observedAt = input.observedAt;
    const url = new URL(href);
    const text = (selector, root = doc) =>
      root.querySelector(selector)?.textContent?.trim() || "";
    const number = (s) => {
      const value = s.replace(/[,¥￥\s]/g, "");
      return /^\d+(\.\d+)?$/.test(value) ? Number(value) : null;
    };
    const image = (value) => (value ? new URL(value, href).href : null);
    const date = new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Shanghai",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date(observedAt));
    if (url.hostname === "category.vip.com" && url.pathname === "/suggest.php") {
      if (
        url.searchParams.get("orderId") !== "6" ||
        !url.searchParams.get("brand_sn")
      ) {
        throw Error(
          "请先点击品牌筛选中的目标品牌，再选择「销量」排序，等待商品加载后采集。",
        );
      }
      const offset = (Number(url.searchParams.get("page") || 1) - 1) * 120;
      const anchors = Array.from(
        doc.querySelectorAll('a[href*="detail-"]'),
      ).filter((a) => a.querySelector(".c-goods-item__name"));
      const products = anchors.map((a, i) => ({
        productId: a.href.match(/-(\d+)\.html/)?.[1] || "",
        title: text(".c-goods-item__name", a),
        styleCode: "",
        productUrl: new URL(a.getAttribute("href"), href).href.split("?")[0],
        imageUrl: image(
          a
            .querySelector(".J-goods-item__img")
            ?.getAttribute("data-original") ||
            a.querySelector(".J-goods-item__img")?.getAttribute("src"),
        ),
        salePrice: number(text(".J-goods-item__sale-price", a)),
        marketPrice: number(text(".J-goods-item__market-price", a)),
        publicRank: offset + i + 1,
        salesCount: null,
        category: "",
        materialInfo: "",
        materialTags: [],
        seasons: [],
        detailVerified: false,
        detailObservedAt: null,
      }));
      if (!products.length) {
        throw Error("尚未读取到商品，请等待加载完成后重试。");
      }
      return {
        kind: "LIST",
        brandName: url.searchParams.get("keyword") || "",
        source: "PUBLIC_RANK",
        asOfDate: date,
        periodStart: null,
        periodEnd: null,
        sourceUrl: url.href,
        scope: `品牌销量排序第${Math.floor(offset / 120) + 1}页已加载的${products.length}款商品`,
        products,
      };
    }
    if (
      url.hostname === "detail.vip.com" &&
      /^\/detail-\d+-\d+\.html$/.test(url.pathname)
    ) {
      const props = {};
      doc.querySelectorAll(".dc-table-tit").forEach((th) => {
        props[(th.textContent || "").replace(/[：:\s]/g, "")] =
          th.nextElementSibling?.textContent?.trim() || "";
      });
      const title = text(".pib-title-detail"),
        brandName = text(".J_brandName");
      if (!title || !brandName || !Object.keys(props).length) {
        throw Error("商品详情或规格参数尚未加载，请打开「规格参数」后再采集。");
      }
      const season = props["适用季节"] || "";
      const product = {
        productId: url.pathname.match(/-(\d+)\.html$/)[1],
        title,
        styleCode: text("#J_detail_barCode").replace(/^商品编码[：:]\s*/, ""),
        productUrl: url.origin + url.pathname,
        imageUrl: image(
          doc.querySelector(".J-mer-bigImgZoom")?.getAttribute("href"),
        ),
        salePrice: number(text(".sp-price")),
        marketPrice: number(text(".marketPrice")),
        publicRank: null,
        salesCount: null,
        category: props["主款式"] || props["品类"] || "",
        materialInfo:
          props["详细材质信息"] || props["材质成分"] || props["面料"] || "",
        materialTags: [],
        seasons: season.includes("四季")
          ? ["春", "夏", "秋", "冬"]
          : ["春", "夏", "秋", "冬"].filter((x) => season.includes(x)),
        detailVerified: true,
        detailObservedAt: observedAt,
      };
      return { kind: "DETAILS", brandName, products: [product] };
    }
    throw Error("请在唯品会品牌销量排序页或商品详情页使用采集工具。");
  }

  if (window === window.top) {
    if (!VIP_HOSTS.has(window.location.hostname)) return;
    ext.runtime.onMessage.addListener((message, sender, sendResponse) => {
      if (
        sender?.id !== ext.runtime.id ||
        sender?.tab ||
        message?.type !== "xuti-competitor-read"
      ) {
        return false;
      }
      const text = document.body?.innerText || "";
      const visible = (el) => !!(el && el.offsetWidth && el.offsetHeight);
      if (
        window.location.hostname === "passport.vip.com" ||
        /^(扫码登录|账户登录)$/m.test(text)
      ) {
        sendResponse({ status: "LOGIN", note: "请在唯品会页面完成登录后继续" });
        return false;
      }
      if (
        /验证|captcha/i.test(window.location.pathname) ||
        /请输入图中的.*字符|请完成.*验证|拖动.*滑块/.test(text) ||
        Array.from(
          document.querySelectorAll('input[placeholder*="验证码"]'),
        ).some(visible)
      ) {
        sendResponse({
          status: "VERIFY",
          note: "唯品会要求验证，请亲自在采集标签页处理后继续",
        });
        return false;
      }
      if (allowedCompetitorUrl(window.location.href) !== message.expectedUrl) {
        sendResponse({
          status: "ERROR",
          note: "页面跳转到其他商品或品牌，已停止读取",
        });
        return false;
      }
      try {
        const data = collectVipPublicPage({
          href: window.location.href,
          observedAt: new Date().toISOString(),
        });
        if (data.kind === "LIST" && data.products.length < 50) {
          window.scrollBy({ top: 700, behavior: "instant" });
        }
        sendResponse({ status: "READY", data });
      } catch (error) {
        sendResponse({
          status: "WAIT",
          note: error instanceof Error ? error.message : "商品数据尚未加载",
        });
      }
      return false;
    });
    return;
  }

  const PREFIX = "xuti-embed-tab:";
  if (typeof window.name !== "string" || !window.name.startsWith(PREFIX)) return;
  const frameKey = window.name.slice(PREFIX.length);
  if (!/^[a-zA-Z0-9_-]{1,64}$/.test(frameKey)) return;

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

  const AI_CURSOR_ID = "__xuti_ai_visual_cursor__";
  const AI_RING_ID = "__xuti_ai_visual_ring__";
  const AI_BOX_ID = "__xuti_ai_visual_box__";
  let cursorHideTimer = null;
  let lastCursorPos = { x: 80, y: 80 };

  function ensureVisualOverlay() {
    let cursor = document.getElementById(AI_CURSOR_ID);
    if (!cursor && document.body) {
      cursor = document.createElement("div");
      cursor.id = AI_CURSOR_ID;
      cursor.style.cssText =
        "position:fixed;left:0;top:0;width:22px;height:22px;pointer-events:none;z-index:2147483647;" +
        "transform:translate3d(80px,80px,0);transition:transform 240ms cubic-bezier(0.22,1,0.36,1),opacity 220ms ease;" +
        "opacity:0;filter:drop-shadow(0 2px 6px rgba(59,130,246,0.65));";
      cursor.innerHTML =
        '<svg viewBox="0 0 24 24" width="22" height="22" fill="none">' +
        '<path d="M4 3L19 11.5L12.5 13.5L9.5 20L4 3Z" fill="#3B82F6" stroke="#FFFFFF" stroke-width="1.6" stroke-linejoin="round"/>' +
        "</svg>";
      document.body.appendChild(cursor);
    }
    let box = document.getElementById(AI_BOX_ID);
    if (!box && document.body) {
      box = document.createElement("div");
      box.id = AI_BOX_ID;
      box.style.cssText =
        "position:fixed;left:0;top:0;width:0;height:0;pointer-events:none;z-index:2147483646;" +
        "border:2px solid #3B82F6;border-radius:6px;background:rgba(59,130,246,0.10);" +
        "box-shadow:0 0 0 3px rgba(59,130,246,0.22);transition:all 180ms ease;opacity:0;";
      document.body.appendChild(box);
    }
    return { cursor, box };
  }

  function spawnClickRipple(cx, cy) {
    if (!document.body) return;
    const old = document.getElementById(AI_RING_ID);
    if (old) old.remove();
    const ring = document.createElement("div");
    ring.id = AI_RING_ID;
    ring.style.cssText =
      `position:fixed;left:${Math.round(cx - 16)}px;top:${Math.round(cy - 16)}px;width:32px;height:32px;` +
      "border-radius:9999px;border:2.5px solid #3B82F6;background:rgba(59,130,246,0.22);" +
      "pointer-events:none;z-index:2147483646;transform:scale(0.35);opacity:0.95;" +
      "transition:transform 360ms cubic-bezier(0.16,1,0.3,1),opacity 360ms ease;";
    document.body.appendChild(ring);
    requestAnimationFrame(() => {
      ring.style.transform = "scale(1.85)";
      ring.style.opacity = "0";
    });
    window.setTimeout(() => ring.remove(), 420);
  }

  async function animateVisualPointerTo(target, cx, cy, clickEffect) {
    const { cursor, box } = ensureVisualOverlay();
    if (cursorHideTimer) {
      window.clearTimeout(cursorHideTimer);
      cursorHideTimer = null;
    }
    if (box && target instanceof HTMLElement) {
      const r = target.getBoundingClientRect();
      box.style.left = `${Math.max(0, Math.round(r.left - 3))}px`;
      box.style.top = `${Math.max(0, Math.round(r.top - 3))}px`;
      box.style.width = `${Math.max(8, Math.round(r.width + 6))}px`;
      box.style.height = `${Math.max(8, Math.round(r.height + 6))}px`;
      box.style.opacity = "1";
    }
    if (cursor) {
      cursor.style.opacity = "1";
      cursor.style.transform = `translate3d(${Math.round(lastCursorPos.x)}px,${Math.round(lastCursorPos.y)}px,0)`;
      await new Promise((resolve) => requestAnimationFrame(resolve));
      cursor.style.transform = `translate3d(${Math.round(cx)}px,${Math.round(cy)}px,0)`;
      lastCursorPos = { x: cx, y: cy };
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    if (clickEffect) {
      spawnClickRipple(cx, cy);
      await new Promise((resolve) => setTimeout(resolve, 110));
    }
    cursorHideTimer = window.setTimeout(() => {
      if (cursor) cursor.style.opacity = "0";
      if (box) box.style.opacity = "0";
    }, 1400);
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

  async function animateNativeType(target, baseValue, textToType) {
    const chars = Array.from(textToType);
    if (chars.length === 0) {
      setNativeInputValue(target, baseValue);
      return;
    }
    const stepSize = chars.length > 32 ? Math.ceil(chars.length / 24) : 1;
    const delayMs = chars.length > 20 ? 18 : 34;
    let built = baseValue;
    for (let i = 0; i < chars.length; i += stepSize) {
      const chunk = chars.slice(i, i + stepSize).join("");
      built += chunk;
      target.dispatchEvent(
        new KeyboardEvent("keydown", { key: chunk[0], bubbles: true }),
      );
      setNativeInputValue(target, built);
      target.dispatchEvent(
        new KeyboardEvent("keyup", { key: chunk[chunk.length - 1], bubbles: true }),
      );
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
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
        target.scrollIntoView({ block: "center", inline: "center", behavior: "smooth" });
        await new Promise((resolve) => setTimeout(resolve, 140));
        target.focus?.();
        const rect = target.getBoundingClientRect();
        const cx = rect.left + rect.width / 2;
        const cy = rect.top + rect.height / 2;
        await animateVisualPointerTo(target, cx, cy, true);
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
        target.scrollIntoView({ block: "center", inline: "center", behavior: "smooth" });
        await new Promise((resolve) => setTimeout(resolve, 140));
        const rect = target.getBoundingClientRect();
        await animateVisualPointerTo(
          target,
          rect.left + Math.min(rect.width / 2, 48),
          rect.top + rect.height / 2,
          true,
        );
        target.focus();
        const current =
          "value" in target && typeof target.value === "string"
            ? target.value
            : "";
        const baseValue = action.clear === false ? current : "";
        if (action.clear !== false) {
          setNativeInputValue(target, "");
        }
        await animateNativeType(target, baseValue, action.text);
        if (action.submit) {
          await new Promise((resolve) => setTimeout(resolve, 120));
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
