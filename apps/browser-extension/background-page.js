// Shared by the extension's isolated content script and the desktop WebView2 worker.
// Fixed verbs only. Never pass a selector from the model to querySelector.
function xutiBackgroundPage(packet) {
  if (packet.requireHidden && !document.hidden)
    return { ok: false, error: "页面已接手" };
  const stop = (error) => ({ ok: false, error });
  if (
    location.protocol !== "https:" ||
    location.origin !== packet.origin ||
    window !== window.top
  )
    return stop("页面来源已改变，请接手核对");
  if (document.readyState === "loading" || !document.body)
    return { ok: false, loading: true };
  const clean = (s, limit = 130) =>
    String(s || "")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, limit);
  const risky =
    /登录|登陆|注册|验证|密码|支付|付款|下单|购买|充值|转账|删除|移除|清空|提交|发布|发送|上传|下载|授权|同意|绑定|保存|确认|注销|退款|修改|退出|导出|审批|邀请|订阅|加入购物车|checkout|sign.?in|log.?in|password|passcode|token|otp|secret|captcha|credit|delete|remove|save|purchase|accept|submit|send|publish|order|pay|upload|download|confirm|authorize|approve|logout/i;
  const visible = (el) => {
    const r = el.getBoundingClientRect(),
      s = getComputedStyle(el);
    return (
      r.width > 0 &&
      r.height > 0 &&
      r.top < innerHeight &&
      r.left < innerWidth &&
      r.bottom > 0 &&
      r.right > 0 &&
      s.visibility === "visible" &&
      Number(s.opacity) > 0 &&
      !el.closest("[hidden],[inert],[aria-hidden=true],[aria-disabled=true]") &&
      !el.disabled
    );
  };
  if (
    Array.from(
      document.querySelectorAll(
        "input[type=password],input[autocomplete=one-time-code],input[autocomplete^='cc-']",
      ),
    ).some(visible)
  )
    return stop("请接手登录、验证或处理敏感资料");
  const url = location.origin + location.pathname;
  const controls = [];
  const elements = [];
  for (const el of document.querySelectorAll(
    "a[href],input,button,textarea,[role=button],[role=link]",
  )) {
    if (!visible(el)) continue;
    const tag = el.tagName.toLowerCase();
    const type = clean(el.type, 40);
    const text = clean(
      el.getAttribute("aria-label") ||
        el.innerText ||
        el.title ||
        el.labels?.[0]?.innerText,
    );
    const placeholder = clean(el.placeholder);
    const descriptor = [
      text,
      placeholder,
      el.name,
      el.id,
      el.autocomplete,
      el.title,
      el.innerText,
    ].join(" ");
    const field = tag === "input" || tag === "textarea";
    if (
      risky.test(descriptor) ||
      el.hasAttribute("download") ||
      el.isContentEditable
    )
      continue;
    if (
      field &&
      (el.readOnly || !["search", "text", "textarea"].includes(type))
    )
      continue;
    if (
      !field &&
      el.closest("form") &&
      !/搜索|查询|筛选|查找|search/i.test(text)
    )
      continue;
    let href;
    if (tag === "a") {
      let u;
      try {
        u = new URL(el.href);
      } catch {
        continue;
      }
      if (
        u.origin !== packet.origin ||
        u.username ||
        u.password ||
        (el.target && el.target !== "_self") ||
        risky.test(u.pathname)
      )
        continue;
      href = u.origin + u.pathname;
    }
    const index = controls.length;
    const item = {
      index,
      tag,
      type,
      text,
      placeholder,
      selector: "ref-" + index,
    };
    if (href && href.length <= 2048) item.href = href;
    elements.push(item);
    controls.push({ el, field, descriptor });
    if (controls.length === 60) break;
  }
  // Short-lived identity of this document and the enumerated controls. No URL query sent to the model.
  let hash = 2166136261;
  const key = JSON.stringify([
    location.href,
    performance.timeOrigin,
    elements,
    controls.map((c) => c.el.href || ""),
  ]);
  for (let i = 0; i < key.length; i++)
    hash = Math.imul(hash ^ key.charCodeAt(i), 16777619);
  const revision = String(hash >>> 0);
  if (packet.op === "inspect") {
    return {
      ok: true,
      revision,
      page: {
        url,
        title: clean(document.title, 250),
        textExcerpt: clean(document.body.innerText, 3000),
        elements,
      },
    };
  }
  if (packet.op !== "act" || revision !== packet.revision)
    return stop("网页已变化，旧操作已取消");
  const a = packet.action;
  if (
    a.kind === "scroll" &&
    Number.isInteger(a.deltaY) &&
    Math.abs(a.deltaY) <= 1600
  ) {
    window.scrollBy(0, a.deltaY);
    return { ok: true };
  }
  const index = elements.findIndex((item) => item.selector === a.selector);
  if (index < 0) return stop("网页控件已失效");
  const { el, field, descriptor } = controls[index];
  const rect = el.getBoundingClientRect();
  const hit = document.elementFromPoint(
    (rect.left + rect.right) / 2,
    (rect.top + rect.bottom) / 2,
  );
  if (!hit || !el.contains(hit)) return stop("控件被遮挡，请接手");
  if (a.kind === "click" && !field) {
    if (
      el.tagName !== "A" &&
      !/搜索|查询|查找|筛选|下一页|上一页|展开|更多|search|next|previous|filter/i.test(
        descriptor,
      )
    )
      return stop("请接手核对该按钮");
    if (el.form && el.type === "submit") {
      const action =
        el.getAttribute("formaction") === null ? el.form.action : el.formAction;
      const method =
        el.getAttribute("formmethod") === null ? el.form.method : el.formMethod;
      const target =
        el.getAttribute("formtarget") === null ? el.form.target : el.formTarget;
      if (
        method.toLowerCase() !== "get" ||
        new URL(action).origin !== packet.origin ||
        (target && target !== "_self") ||
        risky.test(new URL(action).pathname)
      )
        return stop("仅允许同站搜索，其他提交请接手");
    }
    el.click();
    return { ok: true };
  }
  if (
    a.kind !== "type" ||
    !field ||
    typeof a.text !== "string" ||
    a.text.length > 500
  )
    return stop("仅支持普通文本与搜索框");
  const search =
    el.type === "search" || /查询|搜索|查找|search/i.test(descriptor);
  const form = el.form;
  if (
    a.submit &&
    (!search ||
      !form ||
      form.method.toLowerCase() !== "get" ||
      new URL(form.action).origin !== packet.origin ||
      (form.target && form.target !== "_self"))
  )
    return stop("仅自动提交同站搜索，其他表单请接手");
  const proto =
    el.tagName === "INPUT"
      ? HTMLInputElement.prototype
      : HTMLTextAreaElement.prototype;
  Object.getOwnPropertyDescriptor(proto, "value").set.call(el, a.text);
  el.dispatchEvent(new Event("input", { bubbles: true }));
  el.dispatchEvent(new Event("change", { bubbles: true }));
  if (!el.isConnected || el.value !== a.text)
    return stop("输入结果已变化，请核对");
  if (a.submit) {
    if (
      el.form !== form ||
      form.method.toLowerCase() !== "get" ||
      new URL(form.action).origin !== packet.origin ||
      (form.target && form.target !== "_self")
    )
      return stop("搜索表单已变化，请核对");
    form.requestSubmit();
  }
  return { ok: true };
}

if (
  typeof chrome !== "undefined" &&
  chrome.runtime?.onMessage &&
  window === window.top
) {
  chrome.runtime.onMessage.addListener((message, sender, respond) => {
    if (
      sender.id !== chrome.runtime.id ||
      message?.type !== "xuti-dedicated-page"
    )
      return false;
    try {
      respond(xutiBackgroundPage(message.packet));
    } catch {
      respond({ ok: false, error: "网页拒绝操作，请手动核对" });
    }
    return false;
  });
}
