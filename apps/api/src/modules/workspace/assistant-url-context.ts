import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
const MAX_CONTENT_CHARS = 12000;
const MAX_REDIRECTS = 3;
const FETCH_TIMEOUT_MS = 12000;

/** 判断一个 IPv4/IPv6 地址是否属于内网、回环、链路本地或保留网段 */
export function isPrivateOrReservedIp(ip: string): boolean {
  const normalized = ip.trim().toLowerCase();
  if (!normalized) return true;
  if (normalized.startsWith("::ffff:")) {
    return isPrivateOrReservedIp(normalized.slice(7));
  }
  const kind = isIP(normalized);
  if (kind === 4) {
    const parts = normalized.split(".").map(Number);
    if (parts.length !== 4 || parts.some((n) => Number.isNaN(n))) return true;
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a >= 224) return true;
    return false;
  }
  if (kind === 6) {
    if (normalized === "::" || normalized === "::1") return true;
    if (/^(?:fc|fd|fe[89ab]|ff)/i.test(normalized)) return true;
    return false;
  }
  return true;
}

/** 校验目标 URL 为公开网络 HTTPS 链接，并对 DNS 解析后的全部 IP 做 SSRF 阻断 */
export async function assertSafePublicHttpsUrl(rawUrl: string): Promise<URL> {
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > 2048 || /[\s\u0000-\u001f\u007f]/u.test(trimmed)) {
    throw new Error("网址格式无效");
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error("无法解析网址");
  }
  if (parsed.protocol !== "https:") {
    throw new Error("仅允许读取公开 HTTPS 网页链接");
  }
  if (parsed.username || parsed.password || parsed.port) {
    throw new Error("不允许在网址中携带凭据或自定义端口");
  }
  const host = parsed.hostname.toLowerCase();
  if (
    !host ||
    host === "localhost" ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host.endsWith(".arpa") ||
    host.endsWith(".localhost")
  ) {
    throw new Error("禁止访问本地或内网域名");
  }
  if (isIP(host)) {
    if (isPrivateOrReservedIp(host)) {
      throw new Error("禁止访问私网或保留 IP 地址");
    }
    return parsed;
  }
  const records = await lookup(host, { all: true }).catch(() => []);
  if (!records.length) {
    throw new Error("目标域名无法解析");
  }
  for (const rec of records) {
    if (isPrivateOrReservedIp(rec.address)) {
      throw new Error("目标域名解析到受限内网地址，已拦截访问");
    }
  }
  return parsed;
}

function decodeHtmlEntities(text: string): string {
  return text
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_, num) => {
      const code = Number(num);
      return Number.isFinite(code) && code > 0 && code < 0x110000
        ? String.fromCodePoint(code)
        : "";
    });
}

/** 从 HTML 源码提取标题与可读正文（剥离脚本、样式与冗余导航） */
export function extractReadableHtml(html: string): { title: string; content: string } {
  const titleMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  const title = titleMatch
    ? decodeHtmlEntities(titleMatch[1]).replace(/\s+/g, " ").trim().slice(0, 160)
    : "";
  const bodyMatch =
    /<main\b[^>]*>([\s\S]*?)<\/main>/i.exec(html) ??
    /<article\b[^>]*>([\s\S]*?)<\/article>/i.exec(html) ??
    /<body\b[^>]*>([\s\S]*?)<\/body>/i.exec(html);
  const target = bodyMatch ? bodyMatch[1] : html;
  const cleaned = target
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(script|style|noscript|svg|template|iframe|canvas)[^>]*>[\s\S]*?<\/\1>/gi, " ")
    .replace(/<(nav|footer|aside)[^>]*>[\s\S]*?<\/\1>/gi, " ")
    .replace(/<\/?(?:p|div|section|br|li|tr|h[1-6]|blockquote|pre)[^>]*>/gi, "\n")
    .replace(/<[^>]+>/g, " ");
  const decoded = decodeHtmlEntities(cleaned)
    .split(/\r?\n/)
    .map((line) => line.replace(/[ \t]+/g, " ").trim())
    .filter(Boolean)
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return { title, content: decoded };
}

async function readLimitedText(response: Response, maxBytes: number): Promise<string> {
  if (!response.body) return "";
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      const remain = maxBytes - total;
      if (remain <= 0) break;
      if (value.byteLength > remain) {
        chunks.push(value.subarray(0, remain));
        total += remain;
        break;
      }
      chunks.push(value);
      total += value.byteLength;
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  const merged = Buffer.concat(chunks.map((c) => Buffer.from(c)));
  return merged.toString("utf8");
}

export type UrlContextResult = {
  url: string;
  title: string;
  content: string;
  contentLength: number;
  truncated: boolean;
};

/**
 * 抓取并提取公开 HTTPS 网页正文作为上下文（受 SSRF 防护、最大 2MB 与 12 秒超时约束）。
 */
export async function fetchUrlContext(rawUrl: string): Promise<UrlContextResult> {
  let currentUrl = await assertSafePublicHttpsUrl(rawUrl);
  let response: Response | undefined;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    response = await fetch(currentUrl.href, {
      method: "GET",
      redirect: "manual",
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      headers: {
        "User-Agent": "XutiAssistant/1.0 (+https://vip-web-production.up.railway.app)",
        Accept: "text/html,application/xhtml+xml,text/plain,text/markdown,application/json;q=0.9,*/*;q=0.5",
      },
    });
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("location");
      await response.body?.cancel().catch(() => {});
      if (!location || hop === MAX_REDIRECTS) {
        throw new Error("网页重定向次数过多或缺少跳转目标");
      }
      const next = new URL(location, currentUrl.href);
      currentUrl = await assertSafePublicHttpsUrl(next.href);
      continue;
    }
    break;
  }
  if (!response || !response.ok) {
    throw new Error(`无法读取网页内容（HTTP ${response?.status ?? "未知"}）`);
  }
  const contentType = (response.headers.get("content-type") || "").toLowerCase();
  if (
    contentType &&
    !/(text\/|application\/(?:json|xml|xhtml\+xml))/i.test(contentType)
  ) {
    await response.body?.cancel().catch(() => {});
    throw new Error(`该链接返回非文本类型（${contentType.split(";")[0]}），暂不支持直接读取正文`);
  }

  const rawText = await readLimitedText(response, MAX_RESPONSE_BYTES);
  let title = currentUrl.hostname;
  let extracted = rawText.trim();
  if (contentType.includes("html") || /<html\b|<body\b|<title\b/i.test(rawText.slice(0, 2000))) {
    const parsed = extractReadableHtml(rawText);
    if (parsed.title) title = parsed.title;
    extracted = parsed.content;
  }
  const truncated = extracted.length > MAX_CONTENT_CHARS;
  const content = truncated ? extracted.slice(0, MAX_CONTENT_CHARS) : extracted;
  if (!content) {
    throw new Error("页面正文为空或依赖前端动态渲染，未能读取到可读文本");
  }
  return {
    url: currentUrl.href,
    title,
    content,
    contentLength: extracted.length,
    truncated,
  };
}
