import { z } from "zod";

export const inventoryImageLimit = 500 * 1024;
export const inventoryImageBatchSize = 8;
export const inventoryImageArticleBatchSize = 100;
export const inventoryImageArticleMaxRows = 5000;
const productId = z.string().regex(/^[1-9]\d{0,18}$/);
/** '' means the whole style. A color row stores its own picture. */
export const inventoryImageColor = z
  .string()
  .trim()
  .max(64)
  .refine((value) => value !== "多颜色", "汇总含多种颜色时不能上传颜色图片")
  .default("");
const data = z.string().max(1_500_000);
const fileName = z.string().trim().max(255).optional();

export const inventoryImageWriteSchema = z
  .object({ productId, colorName: inventoryImageColor, data, fileName })
  .strict();
export const inventoryImageDeleteSchema = z
  .object({ productId, colorName: inventoryImageColor })
  .strict();
export const inventoryImageBatchSchema = z
  .object({
    items: z
      .array(
        z
          .object({
            styleNo: z.string().trim().min(1).max(64),
            colorName: inventoryImageColor,
            data: data.optional(),
            /** Excel image links are stored as links; the server never fetches them. */
            url: z.url().max(2048).regex(/^https:\/\//i, "图片链接需为 https 地址").optional(),
            fileName,
            source: z.enum(["batch", "excel"]).default("batch"),
            overridePlatform: z.boolean().optional(),
          })
          .strict()
          .refine((item) => !!item.data !== !!item.url, "每张图片需提供文件或链接其中一项"),
      )
      .min(1)
      .max(inventoryImageBatchSize),
  })
  .strict();
export const inventoryImageArticleBatchSchema = z
  .object({
    items: z
      .array(
        z
          .object({
            articleNo: z.string().trim().min(1).max(100),
            url: z.url().max(2048).regex(/^https:\/\//i, "图片链接需为 https 地址"),
            fileName,
            overridePlatform: z.boolean().default(true),
          })
          .strict(),
      )
      .min(1)
      .max(inventoryImageArticleBatchSize),
  })
  .strict();
export type InventoryImageBatchResult = {
  styleNo: string;
  colorName: string;
  fileName?: string;
  status: "SAVED" | "NOT_FOUND" | "INVALID";
  message?: string;
};
export type InventoryImageArticleBatchResult = {
  articleNo: string;
  styleNo?: string;
  colorName: string;
  fileName?: string;
  status: "SAVED" | "NOT_FOUND" | "INVALID";
  message?: string;
};
export type InventoryImageSource = "vip" | "vip-style" | "compass" | "user" | "archive";
export const inventoryImageSourceLabels: Record<InventoryImageSource, string> = {
  vip: "唯品会商品图",
  "vip-style": "唯品会整款图",
  compass: "唯品会罗盘图",
  user: "导入／上传图片",
  archive: "选款登记档案图",
};

/** 判断图片 URL 是否为唯品会 / 图片批量命名规范中的 50 号列表图。 */
export function isVipList50ImageUrl(raw: string): boolean {
  try {
    const pathname = new URL(raw).pathname;
    const base = pathname.split("/").filter(Boolean).at(-1) ?? "";
    return /(?:^|[_-])50(?:[_-]\d+x\d+)?(?:\.[a-z0-9]+)?$/i.test(base);
  } catch {
    return false;
  }
}

/** 从平台图片列表中优先挑选 50 号列表图；若列表不含带编号的 50 号图则回退首图。 */
export function pickVipList50ImageUrl(urls: readonly string[]): string | null {
  const clean = urls.filter((item): item is string => typeof item === "string" && item.trim().length > 0);
  if (!clean.length) return null;
  return clean.find(isVipList50ImageUrl) ?? clean[0];
}

const styleFolder = /^[A-Za-z][A-Za-z0-9-]*\d[A-Za-z0-9-]*$/;
const styleFile = /^[A-Za-z0-9][A-Za-z0-9-]{1,63}$/;
const genericColorSubfolder =
  /^(?:\d+|颜色分组(?:文件夹)?(?:[（(]\d+[）)])?|分组\d*|轮播图?|列表图?|主图|详情图?|平铺图?|吊牌图?|图片|images?|pics?)$/i;

/** 将本地文件匹配到款号/颜色。支持 `S22X20130.jpg`、`S22X20130_黑色.jpg`，
 * 以及「图片批量命名」生成的款号目录（严格仅选用 50 号列表图，如 `S22X20130/50.jpg`
 * 或 `S22X20130/粉色/50.jpg`；1 号及其他轮播图、6xx 详情、30 平铺与 826 吊牌一律忽略）。 */
export function inventoryImageFileTarget(path: string): { styleNo: string; colorName: string; rank: number } | null {
  const parts = path.replace(/\\/g, "/").split("/").filter(Boolean);
  const file = parts.at(-1) ?? "";
  if (!/\.(jpe?g|png|webp)$/i.test(file)) return null;
  const stem = file.replace(/\.[^.]+$/, "").trim();
  const folders = parts.slice(0, -1);
  let styleIndex = -1;
  for (let i = folders.length - 1; i >= 0; i--) if (styleFolder.test(folders[i])) { styleIndex = i; break; }
  if (styleIndex >= 0 && /^\d+$/.test(stem)) {
    const n = Number(stem);
    if (n !== 50) return null;
    const depth = folders.length - 1 - styleIndex;
    const subFolder = depth >= 1 ? folders[styleIndex + 1].trim() : "";
    const colorName =
      depth === 1 &&
      subFolder &&
      subFolder !== "多颜色" &&
      !genericColorSubfolder.test(subFolder) &&
      !styleFolder.test(subFolder)
        ? subFolder.slice(0, 64)
        : "";
    return {
      styleNo: folders[styleIndex],
      colorName,
      rank: 1 + (colorName ? 0 : depth * 100),
    };
  }
  const [style, ...color] = stem.split(/[_＿]/);
  const styleNo = style.trim();
  if (!styleFile.test(styleNo) || /^\d+$/.test(styleNo)) return null;
  return { styleNo, colorName: color.join("_").trim().slice(0, 64), rank: 0 };
}

/** Pick one picture per style/colour from a local selection. */
export function planInventoryImageFiles<T extends { path: string }>(files: readonly T[]) {
  const chosen = new Map<string, { file: T; styleNo: string; colorName: string; rank: number }>();
  const skipped: { file: T; reason: string }[] = [];
  for (const file of files) {
    const target = inventoryImageFileTarget(file.path);
    if (!target) {
      skipped.push({ file, reason: "文件名未识别为款号，或非 50 号列表图" });
      continue;
    }
    const key = `${target.styleNo.toUpperCase()}\u0000${target.colorName}`;
    const old = chosen.get(key);
    if (!old || target.rank < old.rank || (target.rank === old.rank && file.path.localeCompare(old.file.path, "zh-CN", { numeric: true }) < 0)) {
      if (old) skipped.push({ file: old.file, reason: "同一款号已选用其他 50 号列表图" });
      chosen.set(key, { file, ...target });
    } else skipped.push({ file, reason: "同一款号已选用其他 50 号列表图" });
  }
  return { chosen: [...chosen.values()], skipped };
}

/** 「表格批量导入图片（货号 + 图片URL）」模板列定义。 */
export const inventoryImageArticleTemplate = [
  { key: "articleNo", label: "货号", required: true },
  { key: "url", label: "图片URL", required: true },
] as const;

const articleHeaderAliases = new Set([
  "货号",
  "商品货号",
  "唯品会货号",
  "款色货号",
  "ARTICLENO",
  "ARTICLE_NO",
]);
const imageUrlHeaderAliases = new Set([
  "图片URL",
  "图片链接",
  "图片地址",
  "图片",
  "主图URL",
  "主图链接",
  "列表图URL",
  "列表图链接",
  "50号列表图",
  "50号列表图URL",
  "IMAGEURL",
  "IMAGE_URL",
  "IMAGE",
  "URL",
]);

function normalizeSheetHeader(raw: string): string {
  return raw
    .trim()
    .replace(/\s+/g, "")
    .replaceAll("（", "(")
    .replaceAll("）", ")")
    .replace(/\((必填|选填|可选)\)$/, "")
    .replace(/[*＊]$/, "")
    .toUpperCase();
}

/** 校验并规范化表格中的图片 URL；自动将唯品会官方 http 图床升级为 https。 */
export function normalizeInventoryImageUrl(raw: string): { url: string } | { error: string } {
  const trimmed = raw.trim();
  if (!trimmed) return { error: "图片URL不能为空" };
  if (trimmed.length > 2048) return { error: "图片URL不能超过 2048 个字符" };
  if (/\s/.test(trimmed)) return { error: "图片URL不能包含空格" };
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { error: "图片URL格式无效，请填写完整 https 图片链接" };
  }
  if (parsed.username || parsed.password) {
    return { error: "图片URL不允许包含账号或密码信息" };
  }
  if (parsed.protocol === "http:" && /^(a|b)\.vpimg\d+\.com$/i.test(parsed.hostname)) {
    parsed.protocol = "https:";
    return { url: parsed.href };
  }
  if (parsed.protocol !== "https:") {
    return {
      error:
        parsed.protocol === "http:"
          ? "图片URL需为 https 地址，浏览器无法加载普通 http 图片"
          : "图片URL需为 https 地址",
    };
  }
  return { url: parsed.href };
}

export type ParsedInventoryImageArticleEntry = {
  line: number;
  articleNo: string;
  url: string;
};

export type ParsedInventoryImageArticleInvalid = {
  line: number;
  articleNo: string;
  url: string;
  reason: string;
};

/** 解析「货号 + 图片URL」批量导入表格（自动忽略无关列，同货号保留最后一条有效链接）。 */
export function parseInventoryImageArticleRows(rows: readonly (readonly string[])[]): {
  entries: ParsedInventoryImageArticleEntry[];
  invalid: ParsedInventoryImageArticleInvalid[];
  dedupedCount: number;
} {
  const header = rows[0] ?? [];
  const articleIdx = header.findIndex((label) =>
    articleHeaderAliases.has(normalizeSheetHeader(String(label ?? ""))),
  );
  const urlIdx = header.findIndex((label) =>
    imageUrlHeaderAliases.has(normalizeSheetHeader(String(label ?? ""))),
  );
  const missing: string[] = [];
  if (articleIdx < 0) missing.push("货号");
  if (urlIdx < 0) missing.push("图片URL");
  if (missing.length) {
    throw Error(`缺少必填列：${missing.join("、")}。请确认首行为列名（如「货号」「图片URL」）或先下载模板。`);
  }
  if (rows.length > inventoryImageArticleMaxRows + 1) {
    throw Error(`每次最多导入 ${inventoryImageArticleMaxRows} 行，请拆分文件后重试。`);
  }

  const byArticle = new Map<string, ParsedInventoryImageArticleEntry>();
  const invalid: ParsedInventoryImageArticleInvalid[] = [];
  let dedupedCount = 0;

  for (let i = 1; i < rows.length; i++) {
    const line = i + 1;
    const row = rows[i] ?? [];
    const articleNo = String(row[articleIdx] ?? "").trim();
    const rawUrl = String(row[urlIdx] ?? "").trim();
    if (!articleNo && !rawUrl) continue;
    if (!articleNo) {
      invalid.push({ line, articleNo: "—", url: rawUrl, reason: "「货号」必填" });
      continue;
    }
    if (articleNo.length > 100) {
      invalid.push({ line, articleNo, url: rawUrl, reason: "「货号」最多 100 个字符" });
      continue;
    }
    const normalized = normalizeInventoryImageUrl(rawUrl);
    if ("error" in normalized) {
      invalid.push({ line, articleNo, url: rawUrl, reason: normalized.error });
      continue;
    }
    const key = articleNo.toUpperCase();
    if (byArticle.has(key)) dedupedCount++;
    byArticle.set(key, { line, articleNo, url: normalized.url });
  }

  const entries = [...byArticle.values()];
  if (!entries.length && !invalid.length) {
    throw Error("表格中没有可导入的数据行，请填写「货号」与「图片URL」后重试。");
  }
  return { entries, invalid, dedupedCount };
}
