import { mkdtemp, lstat, open, rename, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, extname, relative, resolve } from "node:path";
import {
  type Download,
  type Frame,
  type Locator,
  type Page,
} from "@playwright/test";
import {
  type CompassDimension,
  compassDimensions,
  compassLabels,
} from "../../../packages/contracts/src/compass-analytics.js";
import { isCompassBrowserOrigin } from "../../../packages/contracts/src/compass-update.js";

export const compassSourceUrl = "https://vis.vip.com/index.php";
export const compassReportTitles: Record<CompassDimension, string> = {
  style: "按款号（近30天）",
  article: "按货号（近30天）",
  barcode: "按条码（近30天）",
};
export type CompassBrowserCode =
  | "LOGIN_REQUIRED"
  | "HUMAN_VERIFICATION"
  | "REPORT_NOT_READY"
  | "UNSUPPORTED_PAGE"
  | "DOWNLOAD_FAILED"
  | "CANCELLED";
type CompassReportOperation =
  | "FIND_REPORT"
  | "READ_REPORT_ROW"
  | "CLICK"
  | "WAIT_DOWNLOAD"
  | "SAVE_FILE"
  | "VALIDATE_FILE";
export class CompassBrowserError extends Error {
  readonly operation?: CompassReportOperation;

  constructor(
    public readonly code: CompassBrowserCode,
    message: string,
    options?: ErrorOptions & { operation?: CompassReportOperation },
  ) {
    super(message, options);
    this.name = "CompassBrowserError";
    this.operation = options?.operation;
  }
}
export type CompassDownloadedReport = {
  dimension: CompassDimension;
  fileName: string;
  path: string;
  tempDirectory: string;
};
export type CompassLoginCheck = {
  verified: boolean;
  reason: "READY" | "LOGIN_REQUIRED" | "HUMAN_VERIFICATION" | "UNKNOWN_PAGE";
  note: string;
};
const downloadDirectories = new Set<string>();
const navTimeout = 30000;
const maxFileSize = 100 * 1024 * 1024;
const ssoSettleMs = 6000;
const reportName = (dimension: CompassDimension) =>
  new RegExp(
    `按${{ style: "款号", article: "货号", barcode: "条码" }[dimension]}\\s*[（(]?\\s*近\\s*30\\s*天\\s*[）)]?`,
  );
const downloadAction = /^\s*(?:立即)?下载(?:报表|文件|Excel|EXCEL)?\s*$/;
const generateAction =
  /^\s*(?:生成(?:报表)?|申请(?:报表|下载)|导出(?:报表|Excel|EXCEL)?)\s*$/;
const pendingReport = /正在生成|生成中|导出中|处理中|排队中|等待生成|准备中/;
const failedReport = /生成失败|导出失败|下载失败|任务失败/;
const humanChallenge =
  /请完成(?:安全)?验证|完成安全验证|滑动.{0,12}验证|拖动.{0,20}(?:拼图|滑块)|依次点击|按顺序.{0,12}点击|异常访问|访问受限|机器人验证/;

function cancelled(signal?: AbortSignal) {
  if (signal?.aborted)
    throw new CompassBrowserError("CANCELLED", "罗盘报表更新已取消");
}
function officialPage(page: Page) {
  if (!isCompassBrowserOrigin(page.url()))
    throw new CompassBrowserError(
      "UNSUPPORTED_PAGE",
      "罗盘页面离开了唯品会官方站点，已停止更新",
    );
}
async function pause(ms: number, signal?: AbortSignal) {
  cancelled(signal);
  await new Promise<void>((resolveWait, reject) => {
    const abort = () => {
      clearTimeout(timer);
      reject(new CompassBrowserError("CANCELLED", "罗盘报表更新已取消"));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", abort);
      resolveWait();
    }, ms);
    signal?.addEventListener("abort", abort, { once: true });
  });
}

/** Navigation follows visible platform links. CDN resources are not restricted. */
export async function configureCompassContext(page: Page) {
  await page.context().route("**/*", async (route) => {
    if (
      route.request().isNavigationRequest() &&
      !isCompassBrowserOrigin(route.request().url())
    )
      await route.abort();
    else await route.fallback();
  });
}

async function visibleFrames(page: Page): Promise<Frame[]> {
  officialPage(page);
  const result: Frame[] = [];
  for (const frame of page.frames()) {
    if (!isCompassBrowserOrigin(frame.url())) continue;
    if (frame === page.mainFrame()) result.push(frame);
    else if (await (await frame.frameElement()).isVisible().catch(() => false))
      result.push(frame);
  }
  return result;
}
async function visibleText(
  page: Page,
  pattern: string | RegExp,
  exact = false,
): Promise<Locator | undefined> {
  for (const frame of await visibleFrames(page)) {
    const nodes = frame.getByText(pattern, { exact }).filter({ visible: true });
    for (let index = 0; index < Math.min(await nodes.count(), 20); index++) {
      const node = nodes.nth(index);
      if (await node.isVisible().catch(() => false)) return node;
    }
  }
  return undefined;
}
async function reportCatalog(page: Page) {
  const menu = await visibleText(page, /^(?:自助报表|下载中心)$/);
  if (!menu) return false;
  for (const dimension of compassDimensions)
    if (!(await visibleText(page, reportName(dimension)))) return false;
  return true;
}
/** Platform navigation includes icon-font glyphs alongside its visible caption. */
async function visibleNavigation(page: Page, label: string): Promise<Locator | undefined> {
  const plain = await visibleText(page, label, true);
  if (plain) return plain;
  const expected = label.replace(/\s/g, "");
  for (const frame of await visibleFrames(page)) {
    for (const role of ["menuitem", "link", "button"] as const) {
      const controls = frame.getByRole(role).filter({ visible: true });
      const texts = (await controls.allInnerTexts().catch(() => [])).slice(0, 100);
      for (let index = 0; index < texts.length; index++) {
        const caption = texts[index].replace(/[\uE000-\uF8FF\s]/g, "");
        if (caption === expected) return controls.nth(index);
      }
    }
  }
  return undefined;
}
/** Safe observability only: no URLs, storage keys/values, body text or names. */
export async function compassPageDiagnostics(page: Page) {
  const observe = async () => {
    const pages = [];
    for (const candidate of page.context().pages().filter(item => !item.isClosed() && isCompassBrowserOrigin(item.url())).slice(-5)) {
      const hostname = new URL(candidate.url()).hostname;
      const currentUrl = new URL(candidate.url());
      const surface = hostname === "vis.vip.com" && currentUrl.pathname === "/index.php" ? (currentUrl.hash === "#/homepage" ? "SUPPLIER_LEGACY" : !currentUrl.hash || currentUrl.hash === "#/" ? "SUPPLIER_ENTRY" : "SUPPLIER_APP") : hostname === "vis.vip.com" && /\/(?:login|newlogin)\.php$/.test(currentUrl.pathname) ? "SUPPLIER_LOGIN" : hostname === "passport.vip.com" ? "PASSPORT" : hostname === "compass.vip.com" ? "COMPASS" : "OTHER_OFFICIAL";
      const frames = [];
      for (const frame of candidate.frames().filter(item => isCompassBrowserOrigin(item.url())).slice(0, 10)) {
        const origin = new URL(frame.url()).origin;
        const counts = await frame.evaluate(expected => {
          if (location.origin !== expected) return null;
          let sessionStorageEntries: number | null = null;
          try { sessionStorageEntries = sessionStorage.length; } catch { /* Inaccessible storage remains unknown. */ }
          const readyState = document.readyState;
          return { readyState: readyState === "loading" || readyState === "interactive" || readyState === "complete" ? readyState : null, sessionStorageEntries, windowNameLength: window.name.length, scriptSources: document.querySelectorAll("script[src]").length, bodyElements: document.body?.querySelectorAll("*").length ?? 0 };
        }, origin).catch(() => null);
        frames.push({ hostname: new URL(origin).hostname, readyState: counts?.readyState ?? null, sessionStorageEntries: counts?.sessionStorageEntries ?? null, windowNameLength: counts?.windowNameLength ?? null, scriptSources: counts?.scriptSources ?? null, bodyElements: counts?.bodyElements ?? null });
      }
      let menuPresent: boolean | null = null, reportMenuPresent: boolean | null = null;
      const reports: Record<CompassDimension, boolean | null> = { style: null, article: null, barcode: null };
      try {
        menuPresent = Boolean(await visibleText(candidate, /^(?:魔方罗盘|罗盘|自助工具|自助报表|下载中心)$/));
        reportMenuPresent = Boolean(await visibleText(candidate, /^(?:自助报表|下载中心)$/));
        for (const dimension of compassDimensions) reports[dimension] = Boolean(await visibleText(candidate, reportName(dimension)));
      } catch { /* A detached frame produces unknown booleans, never raw errors. */ }
      pages.push({ hostname, surface, frames, menuPresent, reportMenuPresent, reports });
    }
    return pages;
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      observe().catch(() => null),
      new Promise<null>(resolveWait => { timer = setTimeout(() => resolveWait(null), 1500); }),
    ]);
  } finally { if (timer) clearTimeout(timer); }
}
async function currentState(page: Page): Promise<CompassLoginCheck> {
  if (!isCompassBrowserOrigin(page.url()))
    return {
      verified: false,
      reason: "UNKNOWN_PAGE",
      note: "未打开唯品会官方罗盘页面",
    };
  if (await visibleText(page, humanChallenge))
    return {
      verified: false,
      reason: "HUMAN_VERIFICATION",
      note: "罗盘要求人工验证，请在服务器登录画面完成后重新核验",
    };
  if (await reportCatalog(page))
    return {
      verified: true,
      reason: "READY",
      note: "已核验罗盘自助报表和款号、货号、条码近30天报表",
    };
  for (const frame of await visibleFrames(page)) {
    const url = new URL(frame.url());
    if (
      url.hostname === "passport.vip.com" ||
      /\/(?:login|newlogin)(?:\.php|\/|$)/i.test(url.pathname)
    )
      return {
        verified: false,
        reason: "LOGIN_REQUIRED",
        note: "罗盘服务器会话未登录或已失效，请扫码后重新核验",
      };
  }
  return {
    verified: false,
    reason: "UNKNOWN_PAGE",
    note: "尚未读到罗盘三张自助报表；供应商门户或水印页面不能作为登录成功",
  };
}
async function importantNotice(page: Page, signal?: AbortSignal) {
  for (const frame of await visibleFrames(page)) {
    // Supplier portal announcements have an explicit close action after their
    // reading countdown. Dismiss only that visible action, never the detail or
    // acknowledgement button, and leave agreement/verification notices alone.
    const announcements = frame.locator('.vis-notice-force-read-dialog .el-dialog').filter({ visible: true });
    for (let index = 0; index < Math.min(await announcements.count(), 5); index++) {
      const announcement = announcements.nth(index);
      if (!(await announcement.getByText(/^本页面有\s*\d+\s*条关联的公告$/).filter({ visible: true }).count())) continue;
      const text = (await announcement.innerText()).replace(/\s+/g, "");
      if (/协议|条款|隐私|授权|同意|承诺|签约|签署|签订|接受|免责声明|验证码|安全验证|人机验证|支付|付款|订购|购买|收费|开通/.test(text) || await announcement.locator('input,textarea,select,[contenteditable="true"]').count()) return "REQUIRES_USER";
      const close = announcement.getByRole("button", { name: "关闭", exact: true }).filter({ visible: true }).first();
      if (!(await close.count()) || !(await close.isEnabled())) return "WAITING";
      cancelled(signal);
      // A separate floating announcement can overlap the footer. Use the
      // enabled button's ordinary keyboard activation instead of coordinates.
      await close.press("Enter", { timeout: 2000 });
      await pause(150, signal);
      return "DISMISSED";
    }
    const dialogs = frame.locator('[role="dialog"],[role="alertdialog"],.ant-modal,.el-dialog,.modal-dialog,[class*="modal"],[class*="Modal"],[class*="dialog"],[class*="Dialog"]').filter({ visible: true });
    for (let index = 0; index < Math.min(await dialogs.count(), 20); index++) {
      const dialog = dialogs.nth(index);
      if (!(await dialog.getByText("重要提醒", { exact: true }).filter({ visible: true }).count())) continue;
      const ack = dialog.getByRole("button", { name: /^(?:已知晓|已知悉)$/ }).filter({ visible: true }).first();
      if (!(await ack.count())) continue;
      const text = (await dialog.innerText()).replace(/\s+/g, "");
      const restockMetrics = text.includes("用户授权抢货/订阅提醒待补货提醒") && text.includes("断货商品数") && text.includes("授权待补货商品数") && text.includes("订阅待补货商品数");
      const checkedText = restockMetrics ? text.replaceAll("用户授权抢货/订阅提醒待补货提醒", "").replaceAll("授权待补货商品数", "") : text;
      const editable = restockMetrics ? 'input:not([readonly]):not([disabled]),textarea:not([readonly]):not([disabled]),select:not([disabled]),[contenteditable="true"]' : 'input,textarea,select,[contenteditable="true"]';
      if (text.length > 4000 || /协议|条款|隐私|授权|同意|承诺|签约|签署|签订|接受|免责声明|责任|验证码|安全验证|人机验证|支付|付款|订购|购买|费用|收费|开通/.test(checkedText) || await dialog.locator(editable).count()) return "REQUIRES_USER";
      cancelled(signal);
      await ack.press("Enter", { timeout: 2000 });
      await pause(150, signal);
      return "DISMISSED";
    }
  }
  return "NONE";
}
async function settledState(page: Page, signal?: AbortSignal): Promise<CompassLoginCheck> {
  const deadline = Date.now() + ssoSettleMs;
  let announcementDeadline: number | undefined;
  let last: CompassLoginCheck;
  while (true) {
    cancelled(signal);
    try {
      last = await currentState(page);
      if (last.reason === "HUMAN_VERIFICATION") return last;
      const notice = await importantNotice(page, signal);
      if (notice === "REQUIRES_USER") return { verified: false, reason: "HUMAN_VERIFICATION", note: "罗盘的重要提醒需本人确认，请在服务器画面处理后重新核验" };
      if (notice === "WAITING") {
        announcementDeadline ??= Date.now() + 60000;
        if (Date.now() >= announcementDeadline) return { verified: false, reason: "UNKNOWN_PAGE", note: "供应商公告仍不可关闭，请等待平台倒计时完成后重新核验" };
        await pause(500, signal);
        continue;
      }
      if (notice === "DISMISSED") last = await currentState(page);
      // A visible passport iframe can be a transient SSO handoff. Its
      // disappearance never proves login; only the actual catalogue can.
      if (last.reason !== "LOGIN_REQUIRED") return last;
    } catch (error) {
      if (!(error instanceof Error) || !/frame.{0,30}detach|execution context.{0,30}destroy|cannot find context|navigation.{0,25}(?:progress|interrupt)|net::ERR_ABORTED/i.test(error.message)) throw error;
      last = { verified: false, reason: "UNKNOWN_PAGE", note: "罗盘登录跳转尚未完成，请等待画面稳定后重新核验" };
    }
    if (Date.now() >= deadline) return last;
    await pause(Math.min(500, deadline - Date.now()), signal);
  }
}
function throwState(state: CompassLoginCheck) {
  if (
    state.reason === "LOGIN_REQUIRED" ||
    state.reason === "HUMAN_VERIFICATION"
  )
    throw new CompassBrowserError(state.reason, state.note);
}

/** 检查当前可见帧内是否存在任意未关闭的模态对话框，防止误越过未知弹层或协议弹窗 */
async function hasVisibleDialog(page: Page): Promise<boolean> {
  for (const frame of await visibleFrames(page)) {
    const count = await frame
      .locator('[role="dialog"],[role="alertdialog"],.ant-modal,.el-dialog,.modal-dialog')
      .filter({ visible: true })
      .count()
      .catch(() => 0);
    if (count > 0) return true;
  }
  return false;
}

/**
 * 统一点击控件并处理遮挡恢复：
 * 1. 先以较短超时尝试普通点击；
 * 2. 若被拦截，优先识别并关闭平台普通公告/重要提醒（严守协议与人工验证边界）；
 * 3. 若无已知公告且确认页面不存在任何模态对话框（仅悬浮气泡/表头等非模态遮挡），
 *    尝试移开指针并滚动定位后点击，仍受遮挡则通过合规无障碍键盘焦点击活。
 */
async function clickWithRecovery(
  page: Page,
  control: Locator,
  signal?: AbortSignal,
  options?: { initialTimeout?: number; retryTimeout?: number },
): Promise<void> {
  cancelled(signal);
  try {
    await control.click({ timeout: options?.initialTimeout ?? 4000 });
    return;
  } catch (error) {
    if (!(error instanceof Error) || !/intercepts pointer events/.test(error.message))
      throw error;
    const notice = await importantNotice(page, signal);
    if (notice === "REQUIRES_USER")
      throw new CompassBrowserError(
        "HUMAN_VERIFICATION",
        "平台提示需本人确认，请在服务器登录画面处理后重新更新",
      );
    if (notice === "WAITING") {
      throwState(await settledState(page, signal));
      const remaining = await importantNotice(page, signal);
      if (remaining === "REQUIRES_USER")
        throw new CompassBrowserError(
          "HUMAN_VERIFICATION",
          "平台提示需本人确认，请在服务器登录画面处理后重新更新",
        );
      if (remaining === "WAITING") throw error;
      cancelled(signal);
      await control.click({ timeout: options?.retryTimeout ?? 10000 });
      return;
    }
    if (notice === "DISMISSED") {
      cancelled(signal);
      await control.click({ timeout: options?.retryTimeout ?? 10000 });
      return;
    }
    // 非已知公告：检查登录/人工验证及是否存在未识别模态对话框，存在则绝不绕过
    throwState(await currentState(page));
    if (await hasVisibleDialog(page)) throw error;
    await page.mouse.move(0, 0).catch(() => {});
    await control.scrollIntoViewIfNeeded({ timeout: 3000 }).catch(() => {});
    try {
      cancelled(signal);
      await control.click({ timeout: 4000 });
      return;
    } catch (retryError) {
      if (
        !(retryError instanceof Error) ||
        !/intercepts pointer events/.test(retryError.message)
      )
        throw retryError;
      throwState(await currentState(page));
      if (await hasVisibleDialog(page)) throw retryError;
      const activatable = control
        .locator(
          "xpath=ancestor-or-self::*[self::a or self::button or @role='button' or @role='link'][1]",
        )
        .first();
      const targetControl =
        (await activatable.count().catch(() => 0)) > 0 ? activatable : control;
      if (
        !(await targetControl.isVisible().catch(() => false)) ||
        !(await targetControl.isEnabled().catch(() => false))
      )
        throw retryError;
      cancelled(signal);
      await targetControl.focus({ timeout: 2000 });
      await targetControl.press("Enter", { timeout: 3000 });
    }
  }
}

async function clickNavigation(
  page: Page,
  control: Locator,
  signal?: AbortSignal,
) {
  cancelled(signal);
  const link = await control.getAttribute("href");
  let popupTimeout = 250;
  if (link && !link.startsWith("#") && !link.startsWith("javascript:")) {
    const url = new URL(link, page.url()).href;
    if (!isCompassBrowserOrigin(url))
      throw new CompassBrowserError(
        "UNSUPPORTED_PAGE",
        "页面导航链接不是唯品会官方站点",
      );
    const currentHost = new URL(page.url()).hostname;
    const linkHost = new URL(url).hostname;
    if (linkHost !== currentHost) popupTimeout = 1200;
  }
  const targetAttr = await control.getAttribute("target").catch(() => null);
  if (targetAttr === "_blank") popupTimeout = 1200;
  let popup: Page | null = null;
  const onPopup = (candidate: Page) => {
    if (!popup) popup = candidate;
  };
  page.on("popup", onPopup);
  try {
    await clickWithRecovery(page, control, signal, {
      initialTimeout: 4000,
      retryTimeout: 10000,
    });
    if (!popup) {
      popup = await page
        .waitForEvent("popup", { timeout: popupTimeout })
        .catch(() => null);
    }
  } finally {
    page.off("popup", onPopup);
  }
  const target = popup ?? page;
  await target
    .waitForLoadState("domcontentloaded", { timeout: navTimeout })
    .catch(() => {});
  await pause(popup ? 350 : 150, signal);
  officialPage(target);
  return target;
}

/** Only an actual report catalogue verifies this browser's independent session. */
export async function checkCompassLogin(
  page: Page,
  options: {
    load?: boolean;
    alreadyLoaded?: boolean;
    signal?: AbortSignal;
  } = {},
): Promise<CompassLoginCheck> {
  cancelled(options.signal);
  try {
    if (options.load !== false && !options.alreadyLoaded)
      await page.goto(compassSourceUrl, {
        waitUntil: "domcontentloaded",
        timeout: navTimeout,
      });
    // The supplier login redirects asynchronously and uses a visible passport iframe.
    for (let attempt = 0; attempt < 4; attempt++) {
      const state = await settledState(page, options.signal);
      if (state.reason !== "UNKNOWN_PAGE") return state;
      if (
        await visibleText(
          page,
          /^(?:魔方罗盘|罗盘|自助工具|自助报表|下载中心)$/,
        )
      ) {
        const reports = await openCompassReports(page, options.signal);
        return settledState(reports, options.signal);
      }
      await pause(500, options.signal);
    }
    return settledState(page, options.signal);
  } catch (error) {
    if (error instanceof CompassBrowserError) {
      if (error.code === "CANCELLED") throw error;
      if (
        error.code === "LOGIN_REQUIRED" ||
        error.code === "HUMAN_VERIFICATION"
      )
        return { verified: false, reason: error.code, note: error.message };
    }
    return {
      verified: false,
      reason: "UNKNOWN_PAGE",
      note: "罗盘入口加载或报表导航未完成，请查看服务器画面后重新核验",
    };
  }
}

/** No guessed route or private data API: follow the rendered supplier navigation. */
export async function openCompassReports(
  page: Page,
  signal?: AbortSignal,
): Promise<Page> {
  cancelled(signal);
  if (page.url() === "about:blank")
    await page.goto(compassSourceUrl, {
      waitUntil: "domcontentloaded",
      timeout: navTimeout,
    });
  let target = page;
  const clicked = new Set<string>();
  for (let attempt = 0; attempt < 7; attempt++) {
    cancelled(signal);
    const state = await settledState(target, signal);
    throwState(state);
    if (state.verified) return target;
    let moved = false;
    for (const label of [
      "自助报表",
      "魔方罗盘",
      "罗盘",
      "自助工具",
      "下载中心",
    ]) {
      const key = `${target.url()}|${label}`;
      if (clicked.has(key)) continue;
      const control = await visibleNavigation(target, label);
      if (!control) continue;
      clicked.add(key);
      target = await clickNavigation(target, control, signal);
      moved = true;
      break;
    }
    if (!moved) await pause(650, signal);
  }
  throwState(await currentState(target));
  throw new CompassBrowserError(
    "UNSUPPORTED_PAGE",
    "未找到罗盘款号、货号、条码近30天自助报表，已停止自动下载",
  );
}

export function compassVisibleRange(
  text: string,
): { start: string; end: string } | null {
  const match = text.match(
    /(\d{4}[-/]\d{1,2}[-/]\d{1,2}|\d{8})\s*(?:至|到|~|～|—|–|-)\s*(\d{4}[-/]\d{1,2}[-/]\d{1,2}|\d{8})/,
  );
  if (!match) return null;
  const date = (value: string) =>
    (/^\d{8}$/.test(value) ? `${value.slice(0,4)}-${value.slice(4,6)}-${value.slice(6,8)}` : value)
      .split(/[-/]/)
      .map((part, index) => (index ? part.padStart(2, "0") : part))
      .join("-");
  return { start: date(match[1]), end: date(match[2]) };
}

async function reportRows(
  page: Page,
  dimension: CompassDimension,
): Promise<Locator[]> {
  const result: Locator[] = [];
  for (const frame of await visibleFrames(page)) {
    const textNames = frame
      .getByText(reportName(dimension))
      .filter({ visible: true });
    const names = (await textNames.all()).slice(0, 30);
    if (!names.length) {
      // Download-centre cells can render an abbreviated filename while their
      // visible hover tooltip still identifies the full original filename.
      const titled = frame.locator("[title]").filter({ visible: true });
      const titles = await titled
        .evaluateAll((nodes) =>
          nodes.slice(0, 200).map((node) => node.getAttribute("title") || ""),
        )
        .catch(() => []);
      const matcher = reportName(dimension);
      for (let index = 0; index < titles.length && names.length < 30; index++) {
        if (matcher.test(titles[index])) names.push(titled.nth(index));
      }
    }
    for (const name of names) {
      for (let depth = 1; depth <= 6; depth++) {
        const ancestor = name.locator(
          `xpath=${"../".repeat(depth).slice(0, -1)}`,
        );
        if (!(await ancestor.count())) break;
        const text = await ancestor.innerText().catch(() => "");
        if (text.length > 2000) break;
        // Never select an ancestor containing another dimension's controls.
        if (
          compassDimensions.some(
            (other) => other !== dimension && reportName(other).test(text),
          )
        )
          break;
        if (
          (await ancestor
            .getByText(downloadAction)
            .filter({ visible: true })
            .count()) ||
          (await ancestor
            .getByText(generateAction)
            .filter({ visible: true })
            .count()) ||
          pendingReport.test(text) ||
          failedReport.test(text)
        ) {
          result.push(ancestor);
          break;
        }
      }
    }
  }
  return result;
}
async function usableControl(
  row: Locator,
  expression: RegExp,
): Promise<Locator | null> {
  const controls = row.getByText(expression).filter({ visible: true });
  for (let index = 0; index < Math.min(await controls.count(), 10); index++) {
    const control = controls.nth(index);
    if (!(await control.isEnabled().catch(() => false))) continue;
    // Several Vue controls put the disabled state on the ancestor button.
    if (
      await control
        .locator(
          "xpath=ancestor-or-self::*[@disabled or @aria-disabled='true'][1]",
        )
        .count()
    )
      continue;
    return control;
  }
  return null;
}
/** A SPA menu changes before its asynchronously fetched rows are rendered. */
async function loadedReportRows(page: Page, dimension: CompassDimension, signal?: AbortSignal, waitMs = 10000): Promise<Locator[]> {
  const deadline = Date.now() + Math.max(0, Math.min(waitMs, 10000));
  while (true) {
    cancelled(signal);
    const found = await reportRows(page, dimension);
    if (found.length || Date.now() >= deadline) return found;
    throwState(await currentState(page));
    await pause(Math.min(250, deadline - Date.now()), signal);
  }
}
async function menu(page: Page, label: string, signal?: AbortSignal) {
  const control = await visibleNavigation(page, label);
  return control ? clickNavigation(page, control, signal) : page;
}
async function generateReport(
  page: Page,
  dimension: CompassDimension,
  signal?: AbortSignal,
): Promise<Page> {
  let target = await menu(page, "自助报表", signal);
  let rows = await loadedReportRows(target, dimension, signal);
  let control: Locator | null = null;
  for (const row of rows) {
    control = await usableControl(row, generateAction);
    if (control) break;
  }
  if (!control) {
    const title = await visibleText(target, reportName(dimension));
    if (title) {
      target = await clickNavigation(target, title, signal);
      rows = await reportRows(target, dimension);
      for (const row of rows) {
        control = await usableControl(row, generateAction);
        if (control) break;
      }
    }
  }
  if (!control)
    throw new CompassBrowserError(
      "UNSUPPORTED_PAGE",
      `未找到「${compassReportTitles[dimension]}」的生成控件，请查看罗盘报表页面`,
    );
  cancelled(signal);
  await clickWithRecovery(target, control, signal, {
    initialTimeout: 4000,
    retryTimeout: 10000,
  });
  await pause(500, signal);
  throwState(await currentState(target));
  // A confirmation is accepted only inside a dialog naming the same report.
  for (const frame of await visibleFrames(target)) {
    const dialogs = frame
      .locator('[role="dialog"],.el-dialog,.ant-modal')
      .filter({ visible: true });
    for (let index = 0; index < (await dialogs.count()); index++) {
      const dialog = dialogs.nth(index),
        text = await dialog.innerText();
      if (!reportName(dimension).test(text)) continue;
      const confirmation = await usableControl(
        dialog,
        /^(?:确认|确定|生成报表|申请下载)$/,
      );
      if (confirmation)
        await clickWithRecovery(target, confirmation, signal, {
          initialTimeout: 4000,
          retryTimeout: 10000,
        });
    }
  }
  return menu(target, "下载中心", signal);
}

async function downloadFrom(
  page: Page,
  control: Locator,
  signal?: AbortSignal,
): Promise<Download> {
  cancelled(signal);
  const context = page.context();
  let resolveDownload!: (download: Download) => void;
  let rejectDownload!: (error: Error) => void;
  const download = new Promise<Download>((resolveEvent, rejectEvent) => {
    resolveDownload = resolveEvent;
    rejectDownload = rejectEvent;
  });
  const watched = new Set<Page>();
  const listener = (file: Download) => resolveDownload(file);
  const watch = (target: Page) => {
    watched.add(target);
    target.on("download", listener);
  };
  watch(page);
  context.on("page", watch);
  const abort = () =>
    rejectDownload(new CompassBrowserError("CANCELLED", "罗盘报表更新已取消"));
  const timer = setTimeout(
    () =>
      rejectDownload(
        new CompassBrowserError(
          "DOWNLOAD_FAILED",
          "罗盘下载按钮没有返回报表文件，可能需要重新登录或人工验证",
          { operation: "WAIT_DOWNLOAD" },
        ),
      ),
    navTimeout,
  );
  signal?.addEventListener("abort", abort, { once: true });
  try {
    // Attach listeners before clicking, including target=_blank downloads.
    const clicking = clickWithRecovery(page, control, signal, {
      initialTimeout: 4000,
      retryTimeout: 10000,
    }).catch((error) => {
      rejectDownload(error);
    });
    const result = await download;
    await clicking;
    return result;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", abort);
    context.off("page", watch);
    for (const target of watched) target.off("download", listener);
  }
}
async function saveReport(
  download: Download,
  dimension: CompassDimension,
  directory: string,
  signal?: AbortSignal,
  visibleFileName?: string,
) {
  cancelled(signal);
  const transportName = basename(download.suggestedFilename()).slice(0, 255);
  const transportExtension = extname(transportName).toLowerCase();
  let fileName = [".xlsx", ".csv"].includes(transportExtension) ? transportName : visibleFileName ?? transportName;
  let extension = extname(fileName).toLowerCase();
  if (extension !== "" && ![".xlsx", ".csv"].includes(extension)) {
    await download.cancel();
    throw new CompassBrowserError(
      "DOWNLOAD_FAILED",
      `「${compassReportTitles[dimension]}」返回的文件不是原始 XLSX 或 CSV 报表`,
      { operation: "VALIDATE_FILE" },
    );
  }
  const savePath = resolve(
    directory,
    extension ? `${dimension}${extension}` : `${dimension}.download`,
  );
  const abort = () => void download.cancel().catch(() => {});
  signal?.addEventListener("abort", abort, { once: true });
  try {
    await download.saveAs(savePath);
    cancelled(signal);
    const failure = await download.failure();
    if (failure)
      throw new CompassBrowserError(
        "DOWNLOAD_FAILED",
        `「${compassReportTitles[dimension]}」文件下载未完成`,
        { cause: new Error(failure), operation: "SAVE_FILE" },
      );
    const info = await lstat(savePath);
    if (!info.isFile() || info.size === 0 || info.size > maxFileSize)
      throw new CompassBrowserError(
        "DOWNLOAD_FAILED",
        "罗盘报表为空或超过100MB，已停止导入",
        { operation: "VALIDATE_FILE" },
      );
    let isZip = false;
    let isErrorPayload = false;
    let isCompassCsv = false;
    const handle = await open(savePath, "r");
    try {
      const buffer = Buffer.alloc(2048),
        { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
      const text = buffer
        .subarray(0, bytesRead)
        .toString("utf8")
        .replace(/^\uFEFF/, "")
        .trimStart();
      isZip = bytesRead >= 2 && buffer[0] === 0x50 && buffer[1] === 0x4b;
      isErrorPayload = /^(?:<!doctype\s+html|<html|<head|<script|\{\s*"(?:error|code|message)")/i.test(
        text,
      );
      const firstLine = text.split(/\r?\n/, 1)[0] ?? "";
      isCompassCsv =
        firstLine.includes(",") &&
        firstLine.includes("日期") &&
        firstLine.includes(compassLabels[dimension]);
      console.warn(JSON.stringify({ event: "compass_download_format", dimension, browserFormat: [".xlsx", ".csv", ".xls", ".zip", ".json", ".html", ".htm", ".bin", ".txt"].includes(transportExtension) ? transportExtension : transportExtension ? "OTHER" : "NONE", usedVisibleName: fileName !== transportName, content: isZip ? "ZIP" : /^(?:<!doctype\s+html|<html|<head|<script)/i.test(text) ? "HTML" : /^[{[]/.test(text) ? "JSON" : "TEXT" }));
    } finally {
      await handle.close();
    }

    let finalPath = savePath;
    if (extension === "") {
      if (isZip) {
        extension = ".xlsx";
        fileName = `${compassReportTitles[dimension]}.xlsx`;
        finalPath = resolve(directory, `${dimension}.xlsx`);
        await rename(savePath, finalPath);
      } else if (isErrorPayload) {
        await rm(savePath, { force: true });
        throw new CompassBrowserError(
          "DOWNLOAD_FAILED",
          "罗盘返回登录页或错误响应，未取得有效原始报表",
          { operation: "VALIDATE_FILE" },
        );
      } else if (isCompassCsv) {
        extension = ".csv";
        fileName = `${compassReportTitles[dimension]}.csv`;
        finalPath = resolve(directory, `${dimension}.csv`);
        await rename(savePath, finalPath);
      } else {
        await rm(savePath, { force: true });
        throw new CompassBrowserError(
          "DOWNLOAD_FAILED",
          `「${compassReportTitles[dimension]}」返回的文件不是原始 XLSX 或 CSV 报表`,
          { operation: "VALIDATE_FILE" },
        );
      }
    } else if (extension === ".xlsx" ? !isZip : isErrorPayload) {
      throw new CompassBrowserError(
        "DOWNLOAD_FAILED",
        "罗盘返回登录页或错误响应，未取得有效原始报表",
        { operation: "VALIDATE_FILE" },
      );
    }
    return { dimension, fileName, path: finalPath, tempDirectory: directory };
  } finally {
    signal?.removeEventListener("abort", abort);
  }
}

async function originalReportFileName(
  row: Locator,
  rowText: string,
  dimension: CompassDimension,
): Promise<string | undefined> {
  const expectedName = reportName(dimension);
  const matchingName = (candidates: string[]) =>
    candidates.map((value) => value.trim()).find(
      (value) => expectedName.test(value) && /\.(?:xlsx|csv)$/i.test(value),
    );
  const visibleName = matchingName(rowText.split(/[\r\n\t]+/));
  if (visibleName) return basename(visibleName).slice(0, 255);

  // The row and title are optional naming hints. Read them before clicking
  // because the download can replace the row or navigate its frame.
  const titles = await row
    .locator("[title]")
    .filter({ visible: true })
    .evaluateAll((nodes) => nodes.map((node) => node.getAttribute("title") || ""))
    .catch(() => []);
  const titledName = matchingName(titles);
  return titledName ? basename(titledName).slice(0, 255) : undefined;
}

/** 仅当当前视图已包含带 .xlsx/.csv 原始文件名的下载中心行时，才跳过切换「下载中心」菜单 */
async function hasDownloadCenterRow(
  page: Page,
  dimension: CompassDimension,
): Promise<boolean> {
  for (const row of await reportRows(page, dimension)) {
    const rowText = await row.innerText().catch(() => "");
    if (await originalReportFileName(row, rowText, dimension)) return true;
  }
  return false;
}

/** Original downloads only. The caller must still validate every sheet/date/row. */
export async function downloadCompassReports(
  page: Page,
  missingDimensions: readonly CompassDimension[],
  targetStart: string,
  targetEnd: string,
  onProgress: (
    note: string,
    dimension?: CompassDimension,
    stage?: "FINDING" | "PREPARING" | "DOWNLOADING",
  ) => void | Promise<void>,
  signal?: AbortSignal,
  options: { maxWaitMs?: number; forceGenerate?: boolean } = {},
): Promise<CompassDownloadedReport[]> {
  cancelled(signal);
  const dimensions = [...new Set(missingDimensions)];
  if (
    dimensions.some((dimension) => !compassDimensions.includes(dimension)) ||
    !/^\d{4}-\d{2}-\d{2}$/.test(targetStart) ||
    !/^\d{4}-\d{2}-\d{2}$/.test(targetEnd) ||
    targetStart > targetEnd
  )
    throw new CompassBrowserError(
      "UNSUPPORTED_PAGE",
      "报表维度或目标日期不合法",
    );
  if (!dimensions.length) return [];
  let target = (await reportCatalog(page))
    ? page
    : await openCompassReports(page, signal);
  const directory = resolve(
    await mkdtemp(resolve(tmpdir(), "compass-reports-")),
  );
  downloadDirectories.add(directory);
  const files: CompassDownloadedReport[] = [];
  let operation: CompassReportOperation = "FIND_REPORT";
  try {
    for (const dimension of dimensions) {
      operation = "FIND_REPORT";
      await onProgress(
        `正在取得「${compassReportTitles[dimension]}」原始报表`,
        dimension,
        "FINDING",
      );
      const notice = await importantNotice(target, signal);
      if (notice === "REQUIRES_USER")
        throw new CompassBrowserError(
          "HUMAN_VERIFICATION",
          "平台提示需本人确认，请在服务器登录画面处理后重新更新",
        );
      if (notice === "WAITING") throwState(await settledState(target, signal));
      if (!(await hasDownloadCenterRow(target, dimension))) {
        target = await menu(target, "下载中心", signal);
      }
      let generated = false;
      const existingRows = new Set<string>();
      const rememberReadyRows = async () => {
        for (const row of await reportRows(target, dimension)) {
          const text = (await row.innerText()).replace(/\s+/g, " ").trim();
          if (!pendingReport.test(text)) existingRows.add(text);
        }
      };
      if (options.forceGenerate) {
        await onProgress(`正在重新生成「${compassReportTitles[dimension]}」，等待平台准备文件`, dimension, "PREPARING");
        await rememberReadyRows();
        target = await generateReport(target, dimension, signal);
        generated = true;
      }
      const deadline =
        Date.now() +
        Math.min(Math.max(options.maxWaitMs ?? 120000, 1000), 180000);
      let lastRefresh = Date.now();
      let retriedDetached = false;
      let file: CompassDownloadedReport | null = null;
      while (Date.now() < deadline) {
        cancelled(signal);
        operation = "FIND_REPORT";
        throwState(await currentState(target));
        const rows = await loadedReportRows(target, dimension, signal, deadline - Date.now());
        let pending = false;
        let rescanRequested = false;
        for (const row of rows) {
          operation = "READ_REPORT_ROW";
          const text = await row.innerText();
          // A forced generation must not return the unchanged previous task.
          // New timestamps/task rows, or a pending task becoming complete,
          // provide UI evidence that a new original file is ready.
          if (generated && existingRows.has(text.replace(/\s+/g, " ").trim()))
            continue;
          const range = compassVisibleRange(text);
          if (range && (range.start !== targetStart || range.end !== targetEnd))
            continue;
          if (failedReport.test(text)) continue;
          if (pendingReport.test(text)) {
            pending = true;
            continue;
          }
          const control = await usableControl(row, downloadAction);
          if (!control) continue;
          const visibleFileName = await originalReportFileName(row, text, dimension);
          await onProgress(`正在下载「${compassReportTitles[dimension]}」原始文件`, dimension, "DOWNLOADING");
          operation = "CLICK";
          let download: Download;
          try {
            download = await downloadFrom(target, control, signal);
          } catch (clickError) {
            if (
              clickError instanceof CompassBrowserError ||
              retriedDetached ||
              !(clickError instanceof Error) ||
              !/frame.{0,30}detach|execution context.{0,30}destroy|cannot find context|Element is not attached|not attached to the DOM/i.test(
                clickError.message,
              )
            )
              throw clickError;
            // 弹窗关闭或列表刷新导致当前行 DOM 脱离时，重新扫描一次行列表重试
            retriedDetached = true;
            rescanRequested = true;
            break;
          }
          operation = "SAVE_FILE";
          file = await saveReport(
            download,
            dimension,
            directory,
            signal,
            visibleFileName,
          );
          const fileRange = compassVisibleRange(file.fileName);
          if (
            fileRange &&
            (fileRange.start !== targetStart || fileRange.end !== targetEnd)
          ) {
            await rm(file.path, { force: true });
            file = null;
            continue;
          }
          break;
        }
        if (file) break;
        if (rescanRequested) continue;
        operation = "FIND_REPORT";
        if (!generated && !pending) {
          await onProgress(
            `正在生成「${compassReportTitles[dimension]}」，等待平台准备文件`,
            dimension,
            "PREPARING",
          );
          await rememberReadyRows();
          target = await generateReport(target, dimension, signal);
          generated = true;
        } else {
          if (pending) await onProgress(`「${compassReportTitles[dimension]}」正在由平台生成，等待文件就绪`, dimension, "PREPARING");
          if (Date.now() - lastRefresh >= 5000) {
            const refresh = await visibleText(target, /^(?:刷新|刷新列表)$/);
            if (refresh)
              await clickWithRecovery(target, refresh, signal, {
                initialTimeout: 4000,
                retryTimeout: 10000,
              });
            else
              await target.reload({
                waitUntil: "domcontentloaded",
                timeout: navTimeout,
              });
            lastRefresh = Date.now();
          }
          await pause(
            Math.min(1000, Math.max(1, deadline - Date.now())),
            signal,
          );
        }
      }
      if (!file)
        throw new CompassBrowserError(
          "REPORT_NOT_READY",
          `「${compassReportTitles[dimension]}」尚未生成目标区间报表，请稍后再更新；已有数据已保留`,
        );
      files.push(file);
      await onProgress(
        `「${compassReportTitles[dimension]}」原始文件已下载，等待校验导入`,
        dimension,
        "DOWNLOADING",
      );
    }
    return files;
  } catch (error) {
    await cleanupCompassDownloads([
      {
        dimension: dimensions[0],
        fileName: "",
        path: resolve(directory, "unused"),
        tempDirectory: directory,
      },
    ]);
    if (error instanceof CompassBrowserError) throw error;
    const state = await currentState(target).catch(() => null);
    if (state) throwState(state);
    throw new CompassBrowserError(
      "DOWNLOAD_FAILED",
      "罗盘报表下载未完成，已保留现有数据，请查看平台任务或登录状态",
      { cause: error, operation },
    );
  }
}

export async function cleanupCompassDownloads(
  files: readonly CompassDownloadedReport[],
) {
  const root = resolve(tmpdir());
  for (const file of files) {
    const directory = resolve(file.tempDirectory),
      child = relative(root, directory),
      inside = relative(directory, resolve(file.path));
    if (
      !downloadDirectories.has(directory) ||
      !child ||
      child.startsWith("..") ||
      resolve(root, child) !== directory ||
      !inside ||
      inside.startsWith("..")
    )
      continue;
    const info = await lstat(directory).catch(() => null);
    if (info?.isDirectory() && !info.isSymbolicLink())
      await rm(directory, { recursive: true, force: true });
    downloadDirectories.delete(directory);
  }
}
