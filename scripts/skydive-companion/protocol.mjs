/**
 * Skydive 本机实况伴侣协议、Origin 白名单校验、安全拦截与 Excel 导出模块。
 * 仅监听本机回环地址 127.0.0.1，严禁向网页回传任何密钥。
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import ExcelJS from "exceljs";

export const COMPANION_SERVICE = "skydive-companion";
export const COMPANION_VERSION = "0.2.0";
export const DEFAULT_HOST = "127.0.0.1";
export const DEFAULT_PORT = 17890;

const BASE_ALLOWED_ORIGINS = [
  "https://vip-web-production.up.railway.app",
  "http://localhost:5173",
  "http://127.0.0.1:5173",
  "http://localhost:3100",
  "http://127.0.0.1:3100",
  "http://localhost:8080",
  "http://127.0.0.1:8080",
];

/** 解析允许访问本机伴侣的网页 Origin 白名单（支持通过环境变量追加）。 */
export function getAllowedOrigins() {
  const extra = (process.env.SKYDIVE_ALLOWED_ORIGINS || "")
    .split(",")
    .map((item) => item.trim().replace(/\/+$/, ""))
    .filter(Boolean);
  return new Set([...BASE_ALLOWED_ORIGINS, ...extra]);
}

/**
 * 校验请求 Origin 是否在白名单内；无 Origin 头（本机 CLI/PowerShell 探测）放行。
 * @param {string | undefined} origin
 */
export function isOriginAllowed(origin) {
  if (!origin) return true;
  const normalized = String(origin).trim().replace(/\/+$/, "");
  return getAllowedOrigins().has(normalized);
}

/**
 * 构造符合 Chrome / Edge WebView2 CORS 与 Private Network Access 规范的响应头。
 * @param {string | undefined} origin
 */
export function buildCorsHeaders(origin) {
  if (!origin || !isOriginAllowed(origin)) {
    return { "Cache-Control": "no-store" };
  }
  const normalized = String(origin).trim().replace(/\/+$/, "");
  return {
    "Access-Control-Allow-Origin": normalized,
    Vary: "Origin",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Access-Control-Allow-Private-Network": "true",
    "Cache-Control": "no-store",
  };
}

const SENSITIVE_PATTERNS = [
  /密码|口令|password/i,
  /验证码|短信码|动态码|双因素|otp|2fa/i,
  /付款|支付|下单|转账|扣费|充值|结账|提现/i,
  /删除文件|清空回收站|格式化|卸载系统|rm\s+-rf|del\s+\/s/i,
];

/**
 * 检查自然语言指令是否涉及敏感或不可逆操作；命中则返回要求人工接手的中文说明。
 * @param {string} text
 */
export function detectSensitiveInstruction(text) {
  const clean = String(text || "").trim();
  if (!clean) return null;
  for (const pattern of SENSITIVE_PATTERNS) {
    if (pattern.test(clean)) {
      return "该指令涉及密码、验证码、资金交易或高危文件操作，为保障安全请由你本人亲自完成。";
    }
  }
  return null;
}

/** 展开 Windows 环境变量占位符（如 %USERPROFILE%）。 */
function expandWindowsEnv(rawPath) {
  return rawPath.replace(/%([^%]+)%/g, (full, name) => {
    const hit = Object.entries(process.env).find(
      ([k]) => k.toLowerCase() === String(name).toLowerCase(),
    );
    return hit && hit[1] ? hit[1] : full;
  });
}

/**
 * 解析当前用户真实的 Windows 桌面目录（兼容桌面重定向到 D:\Users\...\Desktop 等场景）。
 */
export function resolveWindowsDesktopDir() {
  if (process.platform === "win32") {
    try {
      const out = execFileSync(
        "reg",
        [
          "query",
          "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\User Shell Folders",
          "/v",
          "Desktop",
        ],
        { encoding: "utf8", timeout: 3000, windowsHide: true },
      );
      const match = out.match(/REG_(?:EXPAND_)?SZ\s+(.+)/i);
      if (match && match[1]) {
        const candidate = path.resolve(expandWindowsEnv(match[1].trim()));
        if (fs.existsSync(candidate)) {
          return candidate;
        }
      }
    } catch {
      /* 忽略注册表读取异常，走回退候选 */
    }
  }
  const fallbacks = [
    "D:\\Users\\Administrator\\Desktop",
    path.join(os.homedir(), "Desktop"),
  ];
  for (const dir of fallbacks) {
    if (fs.existsSync(dir)) return dir;
  }
  return path.join(os.homedir(), "Desktop");
}

/** 清洗文件名中的 Windows 非法字符并限制长度。 */
function sanitizeFileSegment(raw, fallback = "导出结果") {
  const cleaned = String(raw || "")
    .replace(/[<>:"/\\|?*\u0000-\u001f]+/g, "_")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 40);
  return cleaned || fallback;
}

/**
 * 仅在 `useDemoFixture: true` 测试/演示模式下生成结构化示例条目。
 * @param {string} keyword
 * @param {number} maxItems
 */
export function buildDemoFixtureItems(keyword = "近期热门歌曲TOP50", maxItems = 10) {
  const count = Math.max(1, Math.min(100, Number(maxItems) || 10));
  const label = String(keyword || "近期热门歌曲TOP50").trim();
  const collectedAt = new Date().toLocaleString("zh-CN", { hour12: false });
  return Array.from({ length: count }, (_, idx) => {
    const rank = idx + 1;
    return {
      rank,
      title: `示例热歌 ${rank} · ${label}`,
      author: `示例创作者 ${rank}`,
      popularity: `${(100 - idx * 1.5).toFixed(1)}w`,
      url: `https://www.douyin.com/search/${encodeURIComponent(label)}?demo=${rank}`,
      collectedAt,
    };
  });
}

/**
 * 将采集到的条目导出为排版清晰的 Excel（.xlsx）文件。
 * @param {Array<{rank?: number, title: string, author?: string, popularity?: string, url?: string, collectedAt?: string}>} items
 * @param {string} keyword
 * @param {string} [outputDir]
 */
export async function exportSongsToExcel(items, keyword, outputDir) {
  const targetDir = outputDir || resolveWindowsDesktopDir();
  fs.mkdirSync(targetDir, { recursive: true });

  const now = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  const safeKeyword = sanitizeFileSegment(keyword, "抖音热歌");
  const filePath = path.join(targetDir, `抖音热歌_${safeKeyword}_${stamp}.xlsx`);

  const workbook = new ExcelJS.Workbook();
  workbook.creator = "Skydive Companion";
  workbook.created = now;

  const sheetName = sanitizeFileSegment(keyword, "热门歌曲").slice(0, 28);
  const sheet = workbook.addWorksheet(sheetName, {
    views: [{ state: "frozen", ySplit: 1 }],
  });

  sheet.columns = [
    { header: "排名", key: "rank", width: 8 },
    { header: "标题/歌曲", key: "title", width: 42 },
    { header: "作者/发布者", key: "author", width: 22 },
    { header: "热度/点赞", key: "popularity", width: 14 },
    { header: "来源链接", key: "url", width: 46 },
    { header: "采集时间", key: "collectedAt", width: 22 },
  ];

  const headerRow = sheet.getRow(1);
  headerRow.font = { bold: true, color: { argb: "FF0F172A" }, size: 11 };
  headerRow.fill = {
    type: "pattern",
    pattern: "solid",
    fgColor: { argb: "FFDBEAFE" },
  };
  headerRow.alignment = { vertical: "middle", horizontal: "center" };
  headerRow.height = 24;

  const fallbackTime = now.toLocaleString("zh-CN", { hour12: false });
  items.forEach((item, index) => {
    sheet.addRow({
      rank: item.rank ?? index + 1,
      title: String(item.title || "").trim(),
      author: String(item.author || "").trim(),
      popularity: String(item.popularity || "").trim(),
      url: String(item.url || "").trim(),
      collectedAt: String(item.collectedAt || fallbackTime).trim(),
    });
  });

  sheet.autoFilter = {
    from: "A1",
    to: `F${Math.max(1, items.length + 1)}`,
  };

  await workbook.xlsx.writeFile(filePath);
  return { filePath, rowCount: items.length };
}
