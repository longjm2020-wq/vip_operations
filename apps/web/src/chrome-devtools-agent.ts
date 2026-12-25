import {
  assistantWebsiteUrl,
  parseAssistantWebCommand,
} from "../../../packages/contracts/src/assistant-web-command.js";
import type {
  AssistantChromeDiagnostics,
  AssistantChromeScreenshot,
} from "../../../packages/contracts/src/personal-assistant.js";
import { api } from "./api.js";
import {
  callChromeDevToolsTool,
  canUseChromeDevTools,
  getChromeDevToolsStatus,
  retryChromeDevToolsSetup,
  type ChromeDevToolsCallResult,
  type ChromeDevToolsMode,
} from "./desktop-client.js";
import { KNOWN_SITE_PREFIXES } from "./embedded-browser-agent.js";

export type ChromeDevToolsTaskIntent = {
  startUrl?: string;
  siteTitle?: string;
  instruction: string;
  wantsScreenshot: boolean;
  wantsConsole: boolean;
  wantsNetwork: boolean;
  wantsPerformance: boolean;
  wantsMobile: boolean;
  wantsDark: boolean;
  isQuickDiagnostics: boolean;
};

export type ChromeDevToolsRunProgress = {
  step: number;
  title: string;
  detail: string;
};

export type ChromeDevToolsRunOutcome = {
  status: "done" | "needs_user";
  text: string;
  url?: string;
  title?: string;
  steps: string[];
  screenshots: AssistantChromeScreenshot[];
  diagnostics?: AssistantChromeDiagnostics;
};

const SCREENSHOT_RE = /(?:截图|截个图|截屏|拍张图|长图|看一眼|看看样子|视觉|布局|screenshot)/iu;
const CONSOLE_RE = /(?:控制台|console|报错|错误日志|日志)/iu;
const NETWORK_RE = /(?:网络请求|接口报错|network|404|500|资源加载|打不开)/iu;
const PERF_RE = /(?:性能|测速|加载速度|lighthouse|lcp|首屏|卡不卡|慢不慢)/iu;
const MOBILE_RE = /(?:手机视图|手机端|手机尺寸|移动端|mobile)/iu;
const DARK_RE = /(?:暗黑模式|深色模式|夜间模式|dark\s*mode)/iu;
const INTERACTION_RE =
  /(?:查看|看下|看看|搜索|搜一下|查一下|查找|找一下|点击|点开|点一下|输入|填写|滚动|下滑|上滑|翻页|总结|提取|读取|检查|体检|测试|诊断|验证)/iu;
const EXPLICIT_CHROME_RE = /(?:\bchrome\b|谷歌浏览器|原版\s*chrome)/iu;
const BIZ_QUERY_EXCLUDE_RE = /(?:聚水潭|魔方罗盘|罗盘数据|库存快照|采购单|供应商|选款|商品档案)/u;
const DESKTOP_COMPOUND_EXCLUDE_RE =
  /(?:桌面新建|建.*文件夹|子文件夹|子目录|记事本|企业微信|汽水音乐|资源管理器|Excel|WPS)/iu;
const CURRENT_PAGE_FOLLOWUP_RE =
  /^(?:小序[，,\s]*)?(?:请|帮我|麻烦)?(?:在|给|把)?(?:当前网页|这个网页|这个页面|刚才的网页|chrome\s*页面|页面|网页)/iu;

/** 从用户自然语言里提取安全 HTTPS / localhost 目标网址或已知站点。 */
function extractChromeTarget(text: string): { url: string; title: string } | undefined {
  const cleaned = text
    .replace(/^小序[，,、\s]*/u, "")
    .replace(/^(?:请|麻烦)?(?:帮我|替我)?(?:现在|马上)?/u, "")
    .replace(/^(?:用|在|通过)\s*(?:原版\s*)?(?:chrome|谷歌浏览器|浏览器)\s*(?:里|中)?/iu, "")
    .trim();

  // 1) 完整 URL 或 localhost:port
  const fullUrlMatch = text.match(
    /(https?:\/\/(?:localhost|127\.0\.0\.1):\d{2,5}(?:\/[^\s，,。！？、]*)?|\b(?:localhost|127\.0\.0\.1):\d{2,5}(?:\/[^\s，,。！？、]*)?|https:\/\/[a-z0-9-]+(?:\.[a-z0-9-]+)+(?::\d+)?(?:\/[^\s，,。！？、]*)?)/i,
  );
  if (fullUrlMatch) {
    const raw = fullUrlMatch[1];
    try {
      const candidate = /^https?:\/\//i.test(raw) ? raw : `http://${raw}`;
      const u = new URL(candidate);
      if (!u.username && !u.password) {
        return { url: u.href, title: u.host };
      }
    } catch {
      /* 忽略非法地址 */
    }
  }

  // 2) 「打开 xxx」后的常见站点名
  const openBody = cleaned.replace(/^(?:直接)?(?:打开|访问|前往|进入|去|测测|检查|给)\s*/u, "");
  for (const [pattern, site] of KNOWN_SITE_PREFIXES) {
    const m = openBody.match(pattern);
    if (m) return { url: site.url, title: site.title };
  }

  // 3) 裸域名（如 qq.com、github.com、openai.com）
  const bareDomain = openBody.match(/^([a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:com|cn|net|org|io|dev|ai|app|gov|edu|cc|me|co|top|vip|shop)(?:\/[^\s，,。！？、]*)?)/i);
  if (bareDomain) {
    const safe = assistantWebsiteUrl(bareDomain[1]);
    if (safe) {
      return { url: safe, title: new URL(safe).hostname };
    }
  }

  return undefined;
}

/** 解析用户输入是否应交由原版 Google Chrome（chrome-devtools-mcp）引擎执行。 */
export function parseChromeDevToolsTask(
  rawText: string,
  options?: {
    chromeAvailable?: boolean;
    hasActiveChromePage?: boolean;
    browserEnabled?: boolean;
  },
): ChromeDevToolsTaskIntent | undefined {
  const chromeAvailable = options?.chromeAvailable ?? canUseChromeDevTools();
  if (!chromeAvailable) return undefined;
  if (options?.browserEnabled === false) return undefined;

  const text = rawText.trim();
  if (!text || text.length > 1500) return undefined;
  if (BIZ_QUERY_EXCLUDE_RE.test(text) && !EXPLICIT_CHROME_RE.test(text)) {
    return undefined;
  }
  if (DESKTOP_COMPOUND_EXCLUDE_RE.test(text) && !EXPLICIT_CHROME_RE.test(text)) {
    return undefined;
  }

  const wantsScreenshot = SCREENSHOT_RE.test(text);
  const wantsConsole = CONSOLE_RE.test(text);
  const wantsNetwork = NETWORK_RE.test(text);
  const wantsPerformance = PERF_RE.test(text);
  const wantsMobile = MOBILE_RE.test(text);
  const wantsDark = DARK_RE.test(text);
  const wantsDiag = wantsScreenshot || wantsConsole || wantsNetwork || wantsPerformance || wantsMobile || wantsDark;
  const explicitChrome = EXPLICIT_CHROME_RE.test(text);

  // 纯「打开腾讯网」秒开指令且不要求截图/体检/指定 Chrome，继续沿用原有秒开体验
  if (parseAssistantWebCommand(text) && !wantsDiag && !explicitChrome) {
    return undefined;
  }

  const target = extractChromeTarget(text);
  const hasAction = INTERACTION_RE.test(text);

  const shouldRoute =
    Boolean(target && (wantsDiag || explicitChrome || hasAction)) ||
    Boolean(options?.hasActiveChromePage && (wantsDiag || CURRENT_PAGE_FOLLOWUP_RE.test(text) || explicitChrome)) ||
    Boolean(explicitChrome && (wantsDiag || hasAction || Boolean(target)));

  if (!shouldRoute) return undefined;

  const isQuickDiagnostics = Boolean(
    target &&
      (wantsScreenshot || wantsConsole || wantsNetwork || wantsPerformance) &&
      !/(?:点击|点开|输入|填写|登录|注册|下单|提交)/u.test(text),
  );

  return {
    ...(target ? { startUrl: target.url, siteTitle: target.title } : {}),
    instruction: text,
    wantsScreenshot: wantsScreenshot || wantsMobile || wantsDark || isQuickDiagnostics,
    wantsConsole: wantsConsole || isQuickDiagnostics,
    wantsNetwork: wantsNetwork || isQuickDiagnostics,
    wantsPerformance,
    wantsMobile,
    wantsDark,
    isQuickDiagnostics,
  };
}

function textFromResult(res: ChromeDevToolsCallResult | undefined): string {
  if (!res?.content) return "";
  return res.content
    .filter((item): item is { type: "text"; text: string } => item.type === "text")
    .map((item) => item.text)
    .join("\n")
    .trim();
}

function imageFromResult(res: ChromeDevToolsCallResult | undefined): string | undefined {
  const img = res?.content?.find(
    (item): item is { type: "image"; mimeType: string; data: string } =>
      item.type === "image" && Boolean(item.data),
  );
  if (!img) return undefined;
  const mime = img.mimeType || "image/jpeg";
  return `data:${mime};base64,${img.data}`;
}

/** 从 list_pages 文本输出中提取全部页面 ID 及当前选中页面。 */
export function parseChromePages(text: string): {
  pages: Array<{ pageId: number; title: string; url: string; selected: boolean }>;
  selectedPageId: number;
} {
  const pages: Array<{ pageId: number; title: string; url: string; selected: boolean }> = [];
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^\s*(\d+):\s*(.+?)(\s*\[selected\])?\s*$/);
    if (!m) continue;
    const pageId = Number(m[1]);
    const raw = m[2].trim();
    const urlMatch = raw.match(/\((https?:\/\/[^)]+)\)\s*$/);
    const url = urlMatch ? urlMatch[1] : raw;
    const title = urlMatch ? raw.slice(0, urlMatch.index).trim() : raw;
    pages.push({ pageId, title, url, selected: Boolean(m[3]) });
  }
  const selected = pages.find((p) => p.selected) || pages[pages.length - 1];
  return { pages, selectedPageId: selected ? selected.pageId : 1 };
}

/** 从控制台文本摘要中提取错误与警告数量。 */
export function parseConsoleStats(text: string): { errors: number; warnings: number } {
  if (!text) return { errors: 0, warnings: 0 };
  let errors = 0;
  let warnings = 0;
  for (const line of text.split(/\r?\n/)) {
    if (/\b(?:error|exception|uncaught|failed)\b|\[error\]/i.test(line) && !/no console/i.test(line)) {
      errors += 1;
    } else if (/\b(?:warn|warning)\b|\[warn/i.test(line)) {
      warnings += 1;
    }
  }
  return { errors, warnings };
}

/** 从网络请求文本摘要中提取总请求数与失败数（4xx/5xx/failed）。 */
export function parseNetworkStats(text: string): { total: number; failed: number } {
  if (!text) return { total: 0, failed: 0 };
  let total = 0;
  let failed = 0;
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (/^(?:reqid=|\d+\s|GET\s|POST\s|PUT\s|DELETE\s|OPTIONS\s|HEAD\s)/i.test(trimmed)) {
      total += 1;
      if (/\b(?:[45]\d{2}|failed|error|net::ERR_|aborted)\b/i.test(trimmed)) {
        failed += 1;
      }
    }
  }
  return { total, failed };
}

/** 从 Lighthouse 或性能追踪文本中提取性能分数（0-100）和 LCP（ms）。 */
export function parsePerformanceStats(text: string): {
  performanceScore?: number;
  lcpMs?: number;
} {
  if (!text) return {};
  let performanceScore: number | undefined;
  let lcpMs: number | undefined;

  const scoreMatch =
    text.match(/performance[\s":=]+(\d{1,3})\s*(?:\/\s*100|%|分)?/i) ||
    text.match(/Performance\s+score[\s:]+(\d{1,3})/i);
  if (scoreMatch) {
    const n = Number(scoreMatch[1]);
    if (n >= 0 && n <= 100) performanceScore = n;
  }

  const lcpSecMatch = text.match(/\bLCP[\s":=]+([\d.]+)\s*s\b/i);
  const lcpMsMatch = text.match(/\bLCP[\s":=]+([\d.]+)\s*ms\b/i);
  if (lcpMsMatch) {
    lcpMs = Math.round(Number(lcpMsMatch[1]));
  } else if (lcpSecMatch) {
    lcpMs = Math.round(Number(lcpSecMatch[1]) * 1000);
  }
  return { performanceScore, lcpMs };
}

type ChromeStepDecision =
  | { kind: "open_url" | "navigate"; url: string; reason: string }
  | { kind: "click"; uid: string; targetText?: string; reason: string }
  | { kind: "fill"; uid: string; value: string; submit?: boolean; reason: string }
  | { kind: "press_key"; key: string; reason: string }
  | { kind: "resize"; width: number; height: number; reason: string }
  | { kind: "emulate"; colorScheme: "dark" | "light" | "auto"; reason: string }
  | {
      kind: "inspect_diagnostics";
      includeScreenshot?: boolean;
      includeConsole?: boolean;
      includeNetwork?: boolean;
      includePerformance?: boolean;
      reason: string;
    }
  | { kind: "screenshot"; fullPage?: boolean; reason: string }
  | { kind: "needs_user"; reason: string; authWall?: boolean }
  | { kind: "done"; summary: string };

const delay = (ms: number) => new Promise((resolve) => window.setTimeout(resolve, ms));

async function waitForChromeReady(
  onProgress?: (p: ChromeDevToolsRunProgress) => void,
  signal?: AbortSignal,
): Promise<{ mode: ChromeDevToolsMode; chromeVersion: string }> {
  let status = await getChromeDevToolsStatus(signal);
  if (!status.chromeInstalled) {
    throw new Error(
      "这台电脑还没有安装 Google Chrome。请先安装原版 Chrome（https://www.google.com/chrome/）后再试，其他组件小序会自动配齐。",
    );
  }
  if (status.mode === "autoconnect" && !status.supportsAutoConnect) {
    throw new Error(
      `当前 Chrome 版本为 ${status.chromeVersion || "未知"}，直连日常 Chrome 模式需要 Chrome 144 及以上版本。请在「插件中心 → Browser」升级 Chrome 或切回「独立干净 Chrome」模式。`,
    );
  }
  if (status.ready) {
    return { mode: status.mode, chromeVersion: status.chromeVersion };
  }
  if (status.state === "idle" || status.state === "error") {
    status = await retryChromeDevToolsSetup(signal);
  }

  const deadline = Date.now() + 180000;
  while (Date.now() < deadline) {
    if (signal?.aborted) throw new Error("已取消等待原版 Chrome 引擎配置");
    onProgress?.({
      step: 0,
      title: status.stage || "正在为本机自动配置原版 Chrome 引擎（免手工安装）…",
      detail: `${status.progress || 0}%`,
    });
    await delay(1200);
    status = await getChromeDevToolsStatus(signal);
    if (status.ready) {
      return { mode: status.mode, chromeVersion: status.chromeVersion };
    }
    if (status.state === "error") {
      throw new Error(status.error || "原版 Chrome 引擎自动配置未完成，请检查网络后重试");
    }
  }
  throw new Error("首次自动配置原版 Chrome 引擎耗时较长，请稍后重试");
}

/** 驱动桌面端官方 chrome-devtools-mcp 完成原版 Chrome 实拍截图、控制台/网络/性能体检与交互操控。 */
export async function runChromeDevToolsTask(options: {
  intent: ChromeDevToolsTaskIntent;
  signal?: AbortSignal;
  onProgress?: (progress: ChromeDevToolsRunProgress) => void;
}): Promise<ChromeDevToolsRunOutcome> {
  const { intent, signal, onProgress } = options;
  const steps: string[] = [];
  const screenshots: AssistantChromeScreenshot[] = [];

  const env = await waitForChromeReady(onProgress, signal);
  const modeLabel =
    env.mode === "autoconnect" ? "直连日常 Chrome" : "独立干净 Chrome";

  let activePageId = 1;
  let pagesText = "";
  let currentUrl = intent.startUrl || "";
  let currentTitle = intent.siteTitle || "";
  let snapshotText = "";
  let consoleText = "";
  let networkText = "";
  let perfText = "";

  const ensurePageList = async () => {
    const res = await callChromeDevToolsTool("list_pages", {}, 90000, signal);
    pagesText = textFromResult(res);
    const parsed = parseChromePages(pagesText);
    activePageId = parsed.selectedPageId;
    const active = parsed.pages.find((p) => p.pageId === activePageId);
    if (active) {
      currentUrl = active.url || currentUrl;
      currentTitle = active.title || currentTitle;
    }
    return parsed;
  };

  const openTargetUrl = async (url: string, label: string) => {
    onProgress?.({
      step: 0,
      title: `正在用${modeLabel}打开 ${label}`,
      detail: url,
    });
    const list = await ensurePageList();
    const blank = list.pages.find((p) => p.url === "about:blank");
    const openRes = blank
      ? await callChromeDevToolsTool(
          "navigate_page",
          { pageId: blank.pageId, type: "url", url, timeout: 45000 },
          60000,
          signal,
        )
      : await callChromeDevToolsTool(
          "new_page",
          { url, timeout: 45000 },
          60000,
          signal,
        );
    const openText = textFromResult(openRes);
    if (openRes.isError) {
      throw new Error(openText || `打开 ${url} 失败`);
    }
    await ensurePageList();
    currentUrl = currentUrl || url;
    steps.push(`已在${modeLabel}打开 ${label}（${url}）`);
  };

  const collectDiagnostics = async (opts: {
    screenshot: boolean;
    console: boolean;
    network: boolean;
    performance: boolean;
    fullPage?: boolean;
  }) => {
    onProgress?.({
      step: 1,
      title: "正在采集页面结构、实拍截图与运行日志…",
      detail: currentUrl,
    });
    try {
      const snap = await callChromeDevToolsTool("take_snapshot", { pageId: activePageId }, 30000, signal);
      if (!snap.isError) {
        snapshotText = textFromResult(snap).slice(0, 6200);
        steps.push("已读取页面结构快照");
      }
    } catch {
      /* 单项采集失败不中断整轮体检 */
    }

    if (opts.console) {
      try {
        const res = await callChromeDevToolsTool(
          "list_console_messages",
          { pageId: activePageId, pageSize: 40 },
          25000,
          signal,
        );
        if (!res.isError) {
          consoleText = textFromResult(res).slice(0, 3800);
          steps.push("已检查浏览器控制台日志");
        }
      } catch {
        consoleText = "控制台日志采集超时（不影响页面截图与主体分析）";
      }
    }

    if (opts.network) {
      try {
        const res = await callChromeDevToolsTool(
          "list_network_requests",
          { pageId: activePageId, pageSize: 40 },
          25000,
          signal,
        );
        if (!res.isError) {
          networkText = textFromResult(res).slice(0, 3800);
          steps.push("已检查网络请求状态");
        }
      } catch {
        networkText = "网络请求采集超时（不影响页面截图与主体分析）";
      }
    }

    if (opts.performance) {
      onProgress?.({
        step: 1,
        title: "正在执行 Lighthouse 性能体检（约需 10~20 秒）…",
        detail: currentUrl,
      });
      try {
        const res = await callChromeDevToolsTool(
          "lighthouse_audit",
          { pageId: activePageId },
          90000,
          signal,
        );
        if (!res.isError) {
          perfText = textFromResult(res).slice(0, 3800);
          steps.push("已完成 Lighthouse 性能与体验体检");
        } else {
          perfText = textFromResult(res).slice(0, 600);
        }
      } catch {
        perfText = "Lighthouse 性能审计超时，已基于当前页面网络与资源加载情况进行综合分析。";
      }
    }

    if (opts.screenshot) {
      try {
        const shot = await callChromeDevToolsTool(
          "take_screenshot",
          {
            pageId: activePageId,
            format: "jpeg",
            quality: 82,
            ...(opts.fullPage ? { fullPage: true } : {}),
          },
          30000,
          signal,
        );
        const dataUrl = imageFromResult(shot);
        if (dataUrl) {
          screenshots.push({
            dataUrl,
            caption: `${currentTitle || currentUrl || "网页"} · 原版 Chrome 实拍`,
            url: currentUrl,
          });
          steps.push("已截取原版 Chrome 实拍画面");
        }
      } catch {
        steps.push("截图未完成（可能受目标页面渲染限制）");
      }
    }
  };

  if (intent.startUrl) {
    await openTargetUrl(intent.startUrl, intent.siteTitle || intent.startUrl);
  } else {
    await ensurePageList();
  }

  if (intent.wantsMobile) {
    await callChromeDevToolsTool(
      "resize_page",
      { pageId: activePageId, width: 390, height: 844 },
      15000,
      signal,
    ).catch(() => {});
    steps.push("已切换为手机端视口预览（390×844）");
  }
  if (intent.wantsDark) {
    await callChromeDevToolsTool(
      "emulate",
      { pageId: activePageId, colorScheme: "dark" },
      15000,
      signal,
    ).catch(() => {});
    steps.push("已切换为暗黑模式预览");
  }

  if (intent.isQuickDiagnostics) {
    await collectDiagnostics({
      screenshot: intent.wantsScreenshot,
      console: intent.wantsConsole,
      network: intent.wantsNetwork,
      performance: intent.wantsPerformance,
      fullPage: /长图|整页|fullpage/iu.test(intent.instruction),
    });
  } else if (intent.wantsScreenshot || intent.wantsConsole || intent.wantsNetwork || intent.wantsPerformance) {
    await collectDiagnostics({
      screenshot: intent.wantsScreenshot,
      console: intent.wantsConsole,
      network: intent.wantsNetwork,
      performance: intent.wantsPerformance,
    });
  } else {
    try {
      const snap = await callChromeDevToolsTool("take_snapshot", { pageId: activePageId }, 30000, signal);
      if (!snap.isError) snapshotText = textFromResult(snap).slice(0, 6200);
    } catch {
      /* 交由模型决策 */
    }
  }

  const buildDiagnostics = (): AssistantChromeDiagnostics => {
    const consoleStats = parseConsoleStats(consoleText);
    const networkStats = parseNetworkStats(networkText);
    const perfStats = parsePerformanceStats(perfText);
    return {
      mode: env.mode,
      chromeVersion: env.chromeVersion || undefined,
      consoleErrors: consoleStats.errors,
      consoleWarnings: consoleStats.warnings,
      failedRequests: networkStats.failed,
      totalRequests: networkStats.total,
      ...(perfStats.performanceScore !== undefined
        ? { performanceScore: perfStats.performanceScore }
        : {}),
      ...(perfStats.lcpMs !== undefined ? { lcpMs: perfStats.lcpMs } : {}),
    };
  };

  for (let step = 1; step <= 6; step += 1) {
    if (signal?.aborted) {
      return {
        status: "needs_user",
        text: "已停止原版 Chrome 自动操作。",
        url: currentUrl,
        title: currentTitle,
        steps,
        screenshots,
        diagnostics: buildDiagnostics(),
      };
    }

    onProgress?.({
      step,
      title: `第 ${step} 步：正在分析页面并整理大白话结论…`,
      detail: currentTitle || currentUrl,
    });

    const decision = (await api(
      "/my-workspace/assistant/browser/chrome-step",
      "POST",
      {
        instruction: intent.instruction,
        step,
        pages: pagesText.slice(0, 1400),
        currentUrl,
        currentTitle,
        snapshot: snapshotText.slice(0, 6200),
        consoleSummary: consoleText.slice(0, 3800),
        networkSummary: networkText.slice(0, 3800),
        performanceSummary: perfText.slice(0, 3800),
        screenshotCaptured: screenshots.length > 0,
        history: steps.slice(-14),
      },
    )) as ChromeStepDecision;

    if (decision.kind === "done") {
      return {
        status: "done",
        text: decision.summary,
        url: currentUrl,
        title: currentTitle,
        steps,
        screenshots,
        diagnostics: buildDiagnostics(),
      };
    }

    if (decision.kind === "needs_user") {
      return {
        status: "needs_user",
        text: decision.reason,
        url: currentUrl,
        title: currentTitle,
        steps,
        screenshots,
        diagnostics: buildDiagnostics(),
      };
    }

    if (decision.kind === "open_url" || decision.kind === "navigate") {
      await openTargetUrl(decision.url, decision.url);
      const snap = await callChromeDevToolsTool("take_snapshot", { pageId: activePageId }, 30000, signal).catch(() => undefined);
      if (snap && !snap.isError) snapshotText = textFromResult(snap).slice(0, 6200);
      continue;
    }

    if (decision.kind === "inspect_diagnostics") {
      await collectDiagnostics({
        screenshot: Boolean(decision.includeScreenshot),
        console: Boolean(decision.includeConsole),
        network: Boolean(decision.includeNetwork),
        performance: Boolean(decision.includePerformance),
      });
      continue;
    }

    if (decision.kind === "screenshot") {
      const shot = await callChromeDevToolsTool(
        "take_screenshot",
        {
          pageId: activePageId,
          format: "jpeg",
          quality: 82,
          ...(decision.fullPage ? { fullPage: true } : {}),
        },
        30000,
        signal,
      );
      const dataUrl = imageFromResult(shot);
      if (dataUrl) {
        screenshots.push({
          dataUrl,
          caption: `${currentTitle || currentUrl || "网页"} · 原版 Chrome 实拍`,
          url: currentUrl,
        });
        steps.push("已截取原版 Chrome 实拍画面");
      }
      continue;
    }

    if (decision.kind === "resize") {
      await callChromeDevToolsTool(
        "resize_page",
        { pageId: activePageId, width: decision.width, height: decision.height },
        15000,
        signal,
      );
      steps.push(`已调整视口为 ${decision.width}×${decision.height}`);
      continue;
    }

    if (decision.kind === "emulate") {
      await callChromeDevToolsTool(
        "emulate",
        { pageId: activePageId, colorScheme: decision.colorScheme },
        15000,
        signal,
      );
      steps.push(`已切换配色模拟：${decision.colorScheme}`);
      continue;
    }

    if (decision.kind === "click") {
      await callChromeDevToolsTool(
        "click",
        { pageId: activePageId, uid: decision.uid, includeSnapshot: true },
        30000,
        signal,
      ).then((res) => {
        if (!res.isError) snapshotText = textFromResult(res).slice(0, 6200);
      });
      steps.push(`已点击：${decision.targetText || decision.reason}`);
      await ensurePageList();
      continue;
    }

    if (decision.kind === "fill") {
      await callChromeDevToolsTool(
        "fill",
        { pageId: activePageId, uid: decision.uid, value: decision.value, includeSnapshot: true },
        30000,
        signal,
      ).then((res) => {
        if (!res.isError) snapshotText = textFromResult(res).slice(0, 6200);
      });
      if (decision.submit) {
        await callChromeDevToolsTool("press_key", { pageId: activePageId, key: "Enter" }, 15000, signal).catch(() => {});
      }
      steps.push(`已输入：${decision.reason}`);
      await ensurePageList();
      continue;
    }

    if (decision.kind === "press_key") {
      await callChromeDevToolsTool(
        "press_key",
        { pageId: activePageId, key: decision.key, includeSnapshot: true },
        15000,
        signal,
      ).then((res) => {
        if (!res.isError) snapshotText = textFromResult(res).slice(0, 6200);
      });
      steps.push(`已按键：${decision.key}`);
    }
  }

  return {
    status: "done",
    text: `已在原版 Chrome 完成检查与截图（${currentTitle || currentUrl || "目标网页"}）。你可以查看上方实拍图与体检标签，或继续告诉我想点击哪个按钮、检查哪一项。`,
    url: currentUrl,
    title: currentTitle,
    steps,
    screenshots,
    diagnostics: buildDiagnostics(),
  };
}
