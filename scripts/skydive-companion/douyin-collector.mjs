/**
 * Skydive 本机抖音热歌可见浏览器采集模块。
 * - 使用本机已安装 Google Chrome 的独立持久化配置目录，便于保留用户手动登录态；
 * - 严格遵守安全护栏：遇到登录墙、滑块或验证码时绝不尝试绕过，立即保留可见窗口并交由用户亲自处理。
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { buildDemoFixtureItems, exportSongsToExcel } from "./protocol.mjs";

const DEFAULT_HANDOFF_REASON =
  "抖音页面需要你在已打开的 Chrome 窗口完成登录或安全验证，完成后请回到工作台点击「我已完成，继续」。";

const VERIFY_TEXT_PATTERNS = [
  /验证码/,
  /安全验证/,
  /请完成下列验证/,
  /拖动滑块/,
  /扫码登录/,
  /登录后/,
  /verify to continue/i,
];

let activeContext = null;

/** 查找系统已安装的 Google Chrome 可执行文件路径。 */
function findChromeExecutable() {
  const candidates = [
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
    process.env.LOCALAPPDATA
      ? path.join(process.env.LOCALAPPDATA, "Google", "Chrome", "Application", "chrome.exe")
      : "",
  ].filter(Boolean);
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return undefined;
}

/** 优雅关闭当前缓存的持久化浏览器上下文。 */
export async function closeActiveCollectorContext() {
  const ctx = activeContext;
  activeContext = null;
  if (!ctx) return;
  try {
    await ctx.close();
  } catch {
    /* 忽略关闭异常 */
  }
}

/** 获取或创建复用登录态的可见 Chrome 上下文。 */
async function ensureCollectorContext(chromeProfileDir) {
  if (activeContext) {
    try {
      // 探测上下文是否仍然存活
      activeContext.pages();
      return activeContext;
    } catch {
      activeContext = null;
    }
  }
  const { chromium } = await import("@playwright/test");
  const profileDir =
    chromeProfileDir ||
    path.join(
      process.env.LOCALAPPDATA || os.tmpdir(),
      "XutiSkydiveCompanion",
      "ChromeProfile",
    );
  fs.mkdirSync(profileDir, { recursive: true });
  const executablePath = findChromeExecutable();
  activeContext = await chromium.launchPersistentContext(profileDir, {
    headless: false,
    ...(executablePath ? { executablePath } : {}),
    viewport: { width: 1280, height: 820 },
  });
  activeContext.on("close", () => {
    activeContext = null;
  });
  return activeContext;
}

/**
 * 执行抖音热门歌曲/视频采集并导出桌面 Excel。
 * @param {{
 *   keyword?: string,
 *   maxItems?: number,
 *   useDemoFixture?: boolean,
 *   outputDir?: string,
 *   signal?: AbortSignal,
 *   chromeProfileDir?: string,
 * }} options
 */
export async function collectDouyinSongs(options = {}) {
  const keyword = String(options.keyword || "近期热门歌曲TOP50").trim();
  const maxItems = Math.max(1, Math.min(100, Number(options.maxItems) || 50));

  if (options.useDemoFixture) {
    const items = buildDemoFixtureItems(keyword, maxItems);
    const exported = await exportSongsToExcel(items, keyword, options.outputDir);
    return {
      requiresUserHandoff: false,
      rowCount: exported.rowCount,
      filePath: exported.filePath,
    };
  }

  const context = await ensureCollectorContext(options.chromeProfileDir);
  const page = await context.newPage();
  let keepPageOpenForHandoff = false;

  const onAbort = () => {
    if (!keepPageOpenForHandoff) {
      page.close().catch(() => {});
    }
  };
  options.signal?.addEventListener("abort", onAbort, { once: true });

  try {
    const searchUrl = `https://www.douyin.com/search/${encodeURIComponent(keyword)}?type=video`;
    await page.goto(searchUrl, { waitUntil: "domcontentloaded", timeout: 30_000 });
    await page.waitForTimeout(3500);

    if (options.signal?.aborted) {
      throw Object.assign(new Error("ABORTED"), { name: "AbortError" });
    }

    const bodyText = await page.evaluate(() => document.body?.innerText || "");
    const needVerify = VERIFY_TEXT_PATTERNS.some((pattern) => pattern.test(bodyText));

    const rawItems = await page.evaluate((limit) => {
      const links = Array.from(
        document.querySelectorAll('a[href*="/video/"], a[href*="/note/"]'),
      );
      const seen = new Set();
      const results = [];
      for (const anchor of links) {
        if (results.length >= limit) break;
        const href = anchor.getAttribute("href") || "";
        const fullUrl = href.startsWith("http")
          ? href
          : href.startsWith("//")
            ? `https:${href}`
            : `https://www.douyin.com${href.startsWith("/") ? "" : "/"}${href}`;
        if (seen.has(fullUrl)) continue;
        const card =
          anchor.closest("li") || anchor.closest('[data-e2e*="scroll-list"] > div') || anchor;
        const textLines = (card.textContent || "")
          .split(/\n+/)
          .map((line) => line.trim())
          .filter((line) => line.length >= 2);
        const title = (textLines[0] || anchor.getAttribute("title") || "").slice(0, 120);
        if (!title) continue;
        seen.add(fullUrl);
        results.push({
          title,
          author: (textLines[1] || "").slice(0, 60),
          popularity: (textLines.find((line) => /^\d+(?:\.\d+)?[万wW]?$/.test(line)) || "").slice(0, 20),
          url: fullUrl,
        });
      }
      return results;
    }, maxItems);

    if (options.signal?.aborted) {
      throw Object.assign(new Error("ABORTED"), { name: "AbortError" });
    }

    // 遇到登录墙、滑块验证码或未取到有效卡片时，保留可见窗口交还用户操作
    if (needVerify || !Array.isArray(rawItems) || rawItems.length === 0) {
      keepPageOpenForHandoff = true;
      return {
        requiresUserHandoff: true,
        handoffReason: DEFAULT_HANDOFF_REASON,
      };
    }

    const collectedAt = new Date().toLocaleString("zh-CN", { hour12: false });
    const normalized = rawItems.slice(0, maxItems).map((item, idx) => ({
      rank: idx + 1,
      title: item.title,
      author: item.author,
      popularity: item.popularity,
      url: item.url,
      collectedAt,
    }));

    const exported = await exportSongsToExcel(normalized, keyword, options.outputDir);
    return {
      requiresUserHandoff: false,
      rowCount: exported.rowCount,
      filePath: exported.filePath,
    };
  } finally {
    options.signal?.removeEventListener("abort", onAbort);
    if (!keepPageOpenForHandoff && !page.isClosed()) {
      await page.close().catch(() => {});
    }
  }
}
