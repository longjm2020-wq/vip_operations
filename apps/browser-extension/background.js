const ext = globalThis.chrome;

const PROTOCOL_VERSION = 1;
const CAPABILITIES = [
  "embed-frame",
  "frame-sync",
  "dom-automation-v1",
  "background-tab-v1",
  "competitor-collector-v1",
];
const SESSION_RULE_ID = 10001;
const FRAME_KEY_RE = /^[a-zA-Z0-9_-]{1,64}$/;
const UUID_RE = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;

const hostTabs = new Set();
const tabFrames = new Map();
let competitorSession = null;

function isAllowedCompetitorUrl(value) {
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

function isAllowedHostOrigin(origin) {
  if (!origin || typeof origin !== "string") return false;
  try {
    const parsed = new URL(origin);
    if (
      parsed.protocol === "https:" &&
      parsed.hostname === "vip-web-production.up.railway.app"
    ) {
      return true;
    }
    if (
      (parsed.protocol === "http:" || parsed.protocol === "https:") &&
      (parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1")
    ) {
      return true;
    }
  } catch {
    return false;
  }
  return false;
}

function isAllowedWebUrl(value) {
  if (!value || typeof value !== "string" || value.length > 2048) return false;
  try {
    const parsed = new URL(value);
    return (
      (parsed.protocol === "https:" || parsed.protocol === "http:") &&
      !parsed.username &&
      !parsed.password
    );
  } catch {
    return false;
  }
}

async function syncSessionUnlockRules() {
  const tabIds = Array.from(hostTabs);
  const addRules =
    tabIds.length > 0
      ? [
          {
            id: SESSION_RULE_ID,
            priority: 2,
            action: {
              type: "modifyHeaders",
              responseHeaders: [
                { header: "x-frame-options", operation: "remove" },
                { header: "content-security-policy", operation: "remove" },
                {
                  header: "content-security-policy-report-only",
                  operation: "remove",
                },
              ],
            },
            condition: {
              tabIds,
              resourceTypes: ["sub_frame"],
            },
          },
        ]
      : [];
  try {
    await ext.declarativeNetRequest.updateSessionRules({
      removeRuleIds: [SESSION_RULE_ID],
      addRules,
    });
  } catch {
    // 忽略瞬时会话规则更新失败，静态规则仍会兜底生效
  }
}

function recordFrame(tabId, frameKey, frameId, url, title) {
  if (typeof tabId !== "number" || !FRAME_KEY_RE.test(frameKey)) return;
  let map = tabFrames.get(tabId);
  if (!map) {
    map = new Map();
    tabFrames.set(tabId, map);
  }
  map.set(frameKey, {
    frameId,
    url: typeof url === "string" ? url : "",
    title: typeof title === "string" ? title : "",
    updatedAt: Date.now(),
  });
}

async function sendToFrame(tabId, frameKey, payload) {
  if (typeof tabId !== "number" || !FRAME_KEY_RE.test(frameKey)) {
    throw new Error("无效的标签页上下文");
  }
  const cached = tabFrames.get(tabId)?.get(frameKey);
  if (cached && typeof cached.frameId === "number") {
    try {
      return await ext.tabs.sendMessage(tabId, payload, {
        frameId: cached.frameId,
      });
    } catch {
      tabFrames.get(tabId)?.delete(frameKey);
    }
  }
  const frames = await ext.webNavigation?.getAllFrames?.({ tabId }).catch(() => null);
  if (Array.isArray(frames)) {
    for (const frame of frames) {
      if (frame.frameId === 0) continue;
      try {
        const res = await ext.tabs.sendMessage(tabId, payload, {
          frameId: frame.frameId,
        });
        if (res && res.matched !== false) {
          recordFrame(tabId, frameKey, frame.frameId, res.url || "", res.title || "");
          return res;
        }
      } catch {
        // 跳过未加载受管脚本的帧
      }
    }
  }
  const fallback = await ext.tabs.sendMessage(tabId, payload);
  return fallback;
}

ext.tabs.onRemoved.addListener((tabId) => {
  const removed = hostTabs.delete(tabId);
  tabFrames.delete(tabId);
  if (competitorSession && competitorSession.owner === tabId) {
    competitorSession = null;
  }
  if (removed) {
    void syncSessionUnlockRules();
  }
});

ext.tabs.onUpdated?.addListener?.((tabId, changeInfo) => {
  if (
    changeInfo?.status === "loading" &&
    competitorSession &&
    competitorSession.owner === tabId
  ) {
    competitorSession = null;
  }
});

ext.runtime.onInstalled.addListener(() => {
  void syncSessionUnlockRules();
});

ext.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || typeof message !== "object") return false;

  if (message.type === "popup-status") {
    const manifest = ext.runtime.getManifest();
    sendResponse({
      version: manifest.version,
      protocolVersion: PROTOCOL_VERSION,
      activeHostCount: hostTabs.size,
    });
    return false;
  }

  if (message.source === "xuti-frame") {
    const tabId = sender?.tab?.id;
    const frameKey = message.frameKey;
    if (
      typeof tabId !== "number" ||
      typeof frameKey !== "string" ||
      !FRAME_KEY_RE.test(frameKey)
    ) {
      return false;
    }
    if (message.type === "frame-hello" || message.type === "frame-state") {
      recordFrame(tabId, frameKey, sender.frameId, message.url, message.title);
      void ext.tabs
        .sendMessage(
          tabId,
          {
            type: "xuti-frame-state",
            payload: {
              frameKey,
              url: typeof message.url === "string" ? message.url : "",
              title: typeof message.title === "string" ? message.title : "",
              updatedAt: Date.now(),
            },
          },
          { frameId: 0 },
        )
        .catch(() => {});
    } else if (message.type === "frame-open-tab") {
      if (isAllowedWebUrl(message.url)) {
        void ext.tabs
          .sendMessage(
            tabId,
            {
              type: "xuti-frame-open-tab",
              payload: { frameKey, url: message.url },
            },
            { frameId: 0 },
          )
          .catch(() => {});
      }
    }
    sendResponse({ ok: true });
    return false;
  }

  if (message.source !== "xuti-host") return false;

  const senderOrigin =
    sender?.origin ||
    (sender?.url ? new URL(sender.url).origin : "");
  const tabId = sender?.tab?.id;
  if (
    !isAllowedHostOrigin(senderOrigin) ||
    sender?.frameId !== 0 ||
    typeof tabId !== "number"
  ) {
    sendResponse({ ok: false, error: "当前页面无权调用 XUTI 浏览器扩展" });
    return false;
  }

  const manifest = ext.runtime.getManifest();

  (async () => {
    if (message.action?.startsWith("workspace.")) {
      if (senderOrigin !== "https://vip-web-production.up.railway.app" || !sender.documentId ||
          (message.action !== "workspace.stop" && new URL(sender.url).pathname !== "/my-workspace"))
        throw new Error("后台标签仅允许正式工作台调用");
      return dedicatedTab(sender, message.action.slice(10), message.payload);
    }
    switch (message.action) {
      case "ping": {
        hostTabs.add(tabId);
        await syncSessionUnlockRules();
        return {
          version: manifest.version,
          protocolVersion: PROTOCOL_VERSION,
          capabilities: CAPABILITIES,
          tabId,
        };
      }
      case "register-host": {
        hostTabs.add(tabId);
        await syncSessionUnlockRules();
        return { ok: true, tabId };
      }
      case "frame-navigate": {
        const { frameKey, command } = message.payload || {};
        if (!["back", "forward", "reload"].includes(command)) {
          throw new Error("不支持的导航指令");
        }
        await sendToFrame(tabId, frameKey, {
          type: "xuti-frame-command",
          frameKey,
          command,
        });
        return { ok: true };
      }
      case "open-tab": {
        const url = message.payload?.url;
        if (!isAllowedWebUrl(url)) {
          throw new Error("仅支持打开合法的 HTTP/HTTPS 网址");
        }
        await ext.tabs.create({ url });
        return { ok: true };
      }
      case "automation.inspect": {
        const frameKey = message.payload?.frameKey;
        return await sendToFrame(tabId, frameKey, {
          type: "xuti-automation-inspect",
          frameKey,
        });
      }
      case "automation.act": {
        const { frameKey, action } = message.payload || {};
        if (!action || typeof action !== "object") {
          throw new Error("缺少自动化操作指令");
        }
        return await sendToFrame(tabId, frameKey, {
          type: "xuti-automation-act",
          frameKey,
          action,
        });
      }
      case "automation.capture": {
        const windowId = sender.tab.windowId;
        const dataUrl = await ext.tabs.captureVisibleTab(windowId, {
          format: "jpeg",
          quality: 75,
        });
        return { dataUrl, capturedAt: Date.now() };
      }
      case "competitor.ping": {
        const pathname = new URL(sender.url || senderOrigin).pathname;
        if (pathname !== "/analytics/competitors") {
          throw new Error("来源无效");
        }
        return { version: manifest.version, protocolVersion: PROTOCOL_VERSION };
      }
      case "competitor.release": {
        const runId = message.payload?.runId;
        if (typeof runId !== "string" || !UUID_RE.test(runId)) {
          throw new Error("任务无效");
        }
        if (competitorSession && competitorSession.runId === runId) {
          competitorSession = null;
        }
        return {};
      }
      case "competitor.navigate":
      case "competitor.focus":
      case "competitor.read": {
        const pathname = new URL(sender.url || senderOrigin).pathname;
        if (pathname !== "/analytics/competitors") {
          throw new Error("来源无效");
        }
        const runId = message.payload?.runId;
        if (typeof runId !== "string" || !UUID_RE.test(runId)) {
          throw new Error("任务无效");
        }
        if (competitorSession && competitorSession.owner !== tabId) {
          try {
            await ext.tabs.get(competitorSession.owner);
            throw new Error("另一个经营系统标签页正在采集，请先在该页面停止任务");
          } catch (cause) {
            if (
              cause instanceof Error &&
              cause.message.includes("另一个经营系统标签页正在采集")
            ) {
              throw cause;
            }
            competitorSession = null;
          }
        }
        if (
          competitorSession &&
          competitorSession.runId !== runId
        ) {
          throw new Error("旧任务尚未停止，请刷新页面后重新连接");
        }
        if (message.action === "competitor.navigate") {
          const url = isAllowedCompetitorUrl(message.payload?.url);
          if (!url) {
            throw new Error("只支持指定品牌销量第一页和唯品会商品详情页");
          }
          if (
            competitorSession &&
            Date.now() - competitorSession.navigatedAt < 1800
          ) {
            throw new Error("页面切换过快，请稍后继续");
          }
          let targetTab;
          if (competitorSession) {
            try {
              targetTab = await ext.tabs.get(competitorSession.tabId);
            } catch {
              targetTab = null;
            }
          }
          if (targetTab) {
            targetTab = await ext.tabs.update(targetTab.id, { url });
          } else {
            targetTab = await ext.tabs.create({ url, active: false });
          }
          competitorSession = {
            owner: tabId,
            runId,
            tabId: targetTab.id,
            url,
            navigatedAt: Date.now(),
          };
          return {};
        }
        if (!competitorSession || competitorSession.runId !== runId) {
          throw new Error("本机任务已断开，请重新开始更新");
        }
        if (message.action === "competitor.focus") {
          const targetTab = await ext.tabs.update(competitorSession.tabId, {
            active: true,
          });
          if (typeof targetTab?.windowId === "number") {
            await ext.windows?.update?.(targetTab.windowId, { focused: true });
          }
          return {};
        }
        const targetTab = await ext.tabs.get(competitorSession.tabId);
        if (targetTab.url?.startsWith("https://passport.vip.com/")) {
          return {
            status: "LOGIN",
            note: "请在唯品会页面扫码登录，完成后返回这里继续",
          };
        }
        if (targetTab.status !== "complete" || targetTab.pendingUrl) {
          return { status: "WAIT" };
        }
        try {
          return await ext.tabs.sendMessage(
            competitorSession.tabId,
            {
              type: "xuti-competitor-read",
              expectedUrl: competitorSession.url,
            },
            { frameId: 0 },
          );
        } catch {
          return { status: "WAIT", note: "商品页面尚未就绪，请检查采集标签页" };
        }
      }
      default:
        throw new Error("不支持的扩展指令");
    }
  })()
    .then((data) => sendResponse({ ok: true, data }))
    .catch((cause) =>
      sendResponse({
        ok: false,
        error: cause instanceof Error ? cause.message : "扩展执行失败",
      }),
    );

  return true;
});

// Session metadata survives MV3 worker suspension. Never adopt an existing tab.
const activeRuns = new Set();
const stoppedRuns = new Set();
const runKey = (id) => "xuti-run:" + id;
const lookup = async (id) => (await ext.storage.session.get(runKey(id)))[runKey(id)];
const forget = (id) => ext.storage.session.remove(runKey(id));
async function abandonTab(tabId, includeOwner) {
  for (const [key, item] of Object.entries(await ext.storage.session.get(null))) {
    if (key.startsWith("xuti-run:") && (item.tab === tabId || (includeOwner && item.owner === tabId)))
      await ext.storage.session.remove(key);
  }
}
ext.tabs.onActivated?.addListener(({tabId}) => { void abandonTab(tabId, false); });
ext.tabs.onRemoved.addListener(tabId => { void abandonTab(tabId, true); });

async function dedicatedTab(sender, op, request) {
  const id = request?.run;
  if (!UUID_RE.test(id || "") || (activeRuns.has(id) && !["stop","takeover"].includes(op))) throw new Error("后台请求无效或正在执行");
  const interrupt = op === "stop" || op === "takeover";
  if (interrupt && activeRuns.has(id)) stoppedRuns.add(id);
  if (!interrupt) activeRuns.add(id);
  try {
    const run = await lookup(id);
    if (op === "open") {
      const url = new URL(request.url);
      if (run || url.protocol !== "https:" || url.port || url.username || url.password ||
          url.origin === sender.origin || url.href.length > 2048)
        throw new Error("仅允许打开外部 HTTPS 网站");
      const { id: tab } = await ext.tabs.create({ url: url.href, active: false, windowId: sender.tab.windowId });
      if (stoppedRuns.has(id)) throw new Error("后台操作已停止");
      await ext.storage.session.set({ [runKey(id)]: { owner: sender.tab.id, document: sender.documentId,
        tab, origin: url.origin, expires: Date.now() + 600000 } });
      return { ok: true };
    }
    if (!run || run.owner !== sender.tab.id || run.document !== sender.documentId)
      throw new Error("后台标签已接手、关闭或工作台已更换");
    if (op === "stop" || op === "takeover") {
      await forget(id);
      if (op === "takeover") await ext.tabs.update(run.tab, { active: true });
      return { ok: true };
    }
    const tab = await ext.tabs.get(run.tab);
    if (tab.active || run.expires < Date.now()) {
      await forget(id);
      throw new Error("标签已接手或超时");
    }
    if (tab.status !== "complete") {
      if (op === "inspect") return { ok: false, loading: true };
      throw new Error("页面已跳转，请核对");
    }
    if (new URL(tab.url).origin !== run.origin || !["act","inspect"].includes(op))
      throw new Error("网页来源已改变，请接手");
    if (!await lookup(id)) throw new Error("页面已接手");
    if (op === "act") {
      if (!run.revision || run.revision !== request.revision) throw new Error("页面观察已失效");
      await ext.storage.session.set({ [runKey(id)]: { ...run, revision: null } });
    }
    if (stoppedRuns.has(id) || !await lookup(id)) throw new Error("后台操作已停止");
    const result = await ext.tabs.sendMessage(run.tab, { type: "xuti-dedicated-page",
      packet: { op, requireHidden: true, origin: run.origin, revision: request.revision, action: request.action } }, { frameId: 0 });
    if (op === "inspect" && result?.ok && result.revision && await lookup(id))
      await ext.storage.session.set({ [runKey(id)]: { ...run, revision: result.revision } });
    return result;
  } finally {
    if (!interrupt) {
      if (stoppedRuns.delete(id)) await forget(id);
      activeRuns.delete(id);
    }
  }
}
