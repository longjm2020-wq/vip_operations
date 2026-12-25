/**
 * 电商详情页商业分层排版与导出服务（Phase 1）：
 * 1. 直连商品档案：搜索款号并一键回填名称、面料、主色、卖点、实测字段与实拍图；
 * 2. 确定性 SVG + Sharp 图文分层渲染：AI 仅产出无字干净底图，中文标题/卖点/尺码表/价格贴片由代码精准叠层；
 * 3. 平台规范 ZIP 一键切片导出：淘宝 750px 自动切片、唯品会 790px、抖音 1080px、小红书 3:4 与原图图层包。
 */
import { randomUUID } from "node:crypto";
import type { Request, Response } from "express";
import JSZip from "jszip";
import sharp, { type OverlayOptions, type Sharp } from "sharp";
import { z } from "zod";
import type { Studio } from "../../../../../packages/aigc-engine/index.mjs";
import {
  listDetailAssetGroups,
  useDetailAssetGroup,
} from "../../../../../packages/aigc-engine/vendor/cloud/detail-asset-library.mjs";
import {
  compileDetailPrompts,
  detailRules,
  getDetailProject,
  listDetailFrameworks,
  planDetailProject,
  saveDetailProject,
} from "../../../../../packages/aigc-engine/vendor/cloud/detail-workspace.mjs";
import {
  DETAIL_CATEGORY_TEMPLATES,
  DETAIL_PLATFORM_PRESETS,
  buildEditorialMarkdownPack,
  computeHemlineDrop,
  inferSizeChart,
} from "../../../../../packages/aigc-engine/vendor/shared/detail-editorial-engine.mjs";
import {
  OVERLAY_ELEMENTS_SCHEMA_VERSION,
  OVERLAY_FONT_STACKS,
  computeSeamlessErasePatch,
  estimateDetectedFontSize,
  isDetectedElementDirty,
  isLightHexOrRgba,
  measureCjkTextUnits,
  parseCssColor,
  refineDetectedOrigBoxPct,
  resolveModuleOverlayElements,
  resolveReadableTextStyle,
  type DetailOverlayElement,
  type RegionLumaStats,
} from "../../../../../packages/aigc-engine/vendor/shared/detail-overlay-layout.mjs";
import { encodeLayeredPsd, type PsdLayerInput, type PsdTextLayerMeta } from "./psd-writer.js";
import { extractJsonObject, extractMessageText } from "../../ai-chat-response.js";
import { executeChatWithQuotaFallback } from "../../ai-quota-router.js";
import { canUsePersonalAssistant } from "../../../../../packages/contracts/src/personal-assistant.js";
import { db, one, rows } from "../../../../../packages/database/src/index.js";
import { fail, parse, type Actor } from "../../core.js";
import {
  commerceProduct,
  commerceProductImage,
  findCommerceProducts,
} from "./commerce-products.js";
import { listCreativeAssets } from "./creative-assets.js";
import {
  listDigitalHumanCharacters,
  loadDigitalHumanCharactersByIds,
} from "./digital-human-characters.js";
import {
  detailKnowledgeEnhanceSchema,
} from "../../../../../packages/contracts/src/aigc-knowledge.js";
import {
  callAigcKnowledgeLlm,
  parseLooseJsonObject,
  resolveAigcKnowledgeContext,
} from "./aigc-knowledge.js";
import { evaluateImageQa, type MediaQaReport } from "./media-qa.js";
import { swapFacePhysical, verifyFaceIdentity } from "./cloud-face-lock.js";

export type DetailOverlayTheme =
  | "morandi_orient"
  | "editorial_light"
  | "editorial_dark"
  | "minimal_luxury"
  | "promo_bold";

export type DetailPlatformPreset =
  | "taobao"
  | "jd"
  | "vipshop"
  | "douyin"
  | "xiaohongshu"
  | "pdd"
  | "wechat"
  | "dewu"
  | "overseas"
  | "original";

export interface DetailOverlayRow {
  label: string;
  value: string;
}

export interface DetailModuleOverlay {
  enabled?: boolean;
  theme?: DetailOverlayTheme;
  position?: "top" | "bottom" | "card" | "table";
  badgeText?: string;
  priceText?: string;
  tableRows?: DetailOverlayRow[];
  tableColumns?: string[];
  tableMatrix?: string[][];
  elements?: DetailOverlayElement[];
  elementsSourceAssetId?: string;
  cleanBaseAssetId?: string;
  elementsVersion?: number;
}

export interface DetailModuleInput {
  id: string;
  name: string;
  type: string;
  enabled?: boolean;
  content?: {
    headline?: string;
    subheadline?: string;
    body?: string;
  };
  overlay?: DetailModuleOverlay;
  asset_bindings?: {
    brand_asset_ids?: string[];
    person_asset_ids?: string[];
    product_asset_ids?: string[];
    scene_asset_ids?: string[];
  };
  composedAssetId?: string;
  selectedAssetId?: string;
}

export interface DetailProjectLike {
  id: string;
  ownerId: string;
  name: string;
  renderMode?: "layered" | "direct";
  productionMode?: "model_retouch" | "flatlay_ai";
  platformPreset?: DetailPlatformPreset | "custom";
  outputRatios?: { parse_sheet?: string; detail_page?: string; main_image?: string };
  brand?: { name?: string; tone?: string; intro?: string; story?: string; slogan?: string };
  personFit?: Record<string, unknown>;
  editorialConfig?: Record<string, unknown>;
  product?: {
    name?: string;
    category?: string;
    primaryColor?: string;
    material?: string;
    sellingPoints?: string[];
    truthFields?: Array<{ name: string; value: string }>;
  };
  assets?: { product?: string[]; person?: string[]; brand?: string[]; scene?: string[] };
  flatlayAssets?: {
    front?: string[];
    back?: string[];
    side?: string[];
    detail?: string[];
  };
  linkedLibraries?: {
    character?: {
      id: string;
      name: string;
      faceAssetId?: string;
      viewAssetIds?: string[];
      lockedFace?: boolean;
    };
    scene?: { id: string; name: string };
    creativeAssets?: Array<{ id: string; kind: string; name: string; targetKind: string }>;
    knowledgeNotes?: Array<{ id: string; title: string; version?: number; targetKind?: string }>;
  };
  modules: DetailModuleInput[];
  jobs?: Array<{
    id: string;
    moduleId: string;
    status: string;
    outputAssetId?: string;
    completedAt?: string;
    createdAt?: string;
  }>;
}

const FONT_STACK =
  '"Noto Sans CJK SC", "Source Han Sans SC", "PingFang SC", "Microsoft YaHei", "WenQuanYi Micro Hei", sans-serif';

const THEME_TOKENS: Record<
  DetailOverlayTheme,
  {
    canvasBg: string;
    panelBg: string;
    panelBorder: string;
    textPrimary: string;
    textSecondary: string;
    accent: string;
    accentText: string;
    rowAlt: string;
    gradientTop: string;
    gradientBottom: string;
    divider: string;
  }
> = {
  morandi_orient: {
    canvasBg: "#F4F1EC",
    panelBg: "rgba(251,249,245,0.94)",
    panelBorder: "rgba(140,90,60,0.28)",
    textPrimary: "#1E1B18",
    textSecondary: "#3F3A35",
    accent: "#7A4B2F",
    accentText: "#FBF9F5",
    rowAlt: "#EBE5DC",
    gradientTop: "rgba(244,241,236,0)",
    gradientBottom: "rgba(244,241,236,0.95)",
    divider: "rgba(140,90,60,0.45)",
  },
  editorial_light: {
    canvasBg: "#F7F5F2",
    panelBg: "rgba(255,255,255,0.92)",
    panelBorder: "rgba(24,24,27,0.12)",
    textPrimary: "#18181B",
    textSecondary: "#3F3F46",
    accent: "#18181B",
    accentText: "#FFFFFF",
    rowAlt: "#F1EFEA",
    gradientTop: "rgba(255,255,255,0)",
    gradientBottom: "rgba(247,245,242,0.96)",
    divider: "rgba(24,24,27,0.36)",
  },
  editorial_dark: {
    canvasBg: "#111216",
    panelBg: "rgba(20,22,28,0.88)",
    panelBorder: "rgba(255,255,255,0.16)",
    textPrimary: "#F7F7F8",
    textSecondary: "#D4D4D8",
    accent: "#E4E4E7",
    accentText: "#111216",
    rowAlt: "rgba(255,255,255,0.04)",
    gradientTop: "rgba(17,18,22,0)",
    gradientBottom: "rgba(17,18,22,0.95)",
    divider: "rgba(255,255,255,0.42)",
  },
  minimal_luxury: {
    canvasBg: "#FBF9F6",
    panelBg: "rgba(251,249,246,0.9)",
    panelBorder: "rgba(120,98,74,0.24)",
    textPrimary: "#231F1A",
    textSecondary: "#433C34",
    accent: "#6B5035",
    accentText: "#FFFFFF",
    rowAlt: "#F3EEE7",
    gradientTop: "rgba(251,249,246,0)",
    gradientBottom: "rgba(251,249,246,0.96)",
    divider: "rgba(120,98,74,0.42)",
  },
  promo_bold: {
    canvasBg: "#FFFFFF",
    panelBg: "rgba(255,255,255,0.96)",
    panelBorder: "rgba(194,65,12,0.22)",
    textPrimary: "#18181B",
    textSecondary: "#3F3F46",
    accent: "#B45309",
    accentText: "#FFFFFF",
    rowAlt: "#FEF3C7",
    gradientTop: "rgba(255,255,255,0)",
    gradientBottom: "rgba(255,255,255,0.96)",
    divider: "rgba(24,24,27,0.36)",
  },
};

const PLATFORM_SPECS: Record<
  DetailPlatformPreset,
  {
    label: string;
    detailWidth: number;
    maxSliceHeight: number;
    mainSize: [number, number];
    mainMaxBytes: number;
  }
> = {
  taobao: DETAIL_PLATFORM_PRESETS.taobao,
  jd: DETAIL_PLATFORM_PRESETS.jd,
  vipshop: DETAIL_PLATFORM_PRESETS.vipshop,
  douyin: DETAIL_PLATFORM_PRESETS.douyin,
  xiaohongshu: DETAIL_PLATFORM_PRESETS.xiaohongshu,
  pdd: DETAIL_PLATFORM_PRESETS.pdd,
  wechat: DETAIL_PLATFORM_PRESETS.wechat,
  dewu: DETAIL_PLATFORM_PRESETS.dewu,
  overseas: DETAIL_PLATFORM_PRESETS.overseas,
  original: {
    label: "原图与图层包",
    detailWidth: 0,
    maxSliceHeight: 0,
    mainSize: [0, 0],
    mainMaxBytes: 0,
  },
};

const PURE_DATA_TYPES = new Set(["material", "size", "fitting"]);

const importProductSchema = z
  .object({
    productId: z.string().regex(/^\d{1,20}$/, "请选择有效的商品档案款号"),
    imageIds: z.array(z.string().min(1).max(100)).max(24).optional(),
    colorPlan: z
      .array(
        z
          .object({
            color: z.string().trim().min(1).max(40),
            detailCount: z.number().int().min(0).max(20),
            mainCount: z.number().int().min(0).max(20),
          })
          .strict(),
      )
      .max(24)
      .optional(),
  })
  .strict();

const composeSchema = z
  .object({
    moduleId: z.string().regex(/^[\w-]{1,40}$/).optional(),
    theme: z
      .enum(["morandi_orient", "editorial_light", "editorial_dark", "minimal_luxury", "promo_bold"])
      .optional(),
    autoRetouch: z.boolean().optional(),
    forceVector: z.boolean().optional(),
  })
  .strict();

const characterViewSlotSchema = z.enum(["face", "front", "back", "side"]);
const flatlaySlotSchema = z.enum(["front", "back", "side", "detail"]);

const importLibrarySchema = z.discriminatedUnion("source", [
  z
    .object({
      source: z.literal("character"),
      characterId: z.string().uuid("请选择有效的数字人角色"),
      slots: z.array(characterViewSlotSchema).max(4).optional(),
      mode: z.enum(["replace", "append"]).default("replace"),
    })
    .strict(),
  z
    .object({
      source: z.literal("creative_asset"),
      assetId: z.string().uuid("请选择有效的创作资产"),
      targetKind: z.enum(["product", "brand", "scene"]),
      mode: z.enum(["replace", "append"]).optional(),
      flatlaySlot: flatlaySlotSchema.optional(),
    })
    .strict(),
  z
    .object({
      source: z.literal("knowledge"),
      noteId: z.string().uuid("请选择有效的知识库笔记"),
      targetKind: z.enum(["brand", "product", "scene", "person"]).default("brand"),
      applyExtracted: z.boolean().default(true),
    })
    .strict(),
  z
    .object({
      source: z.literal("detail_group"),
      groupId: z.string().trim().min(1).max(120),
    })
    .strict(),
]);

const syncToVaultSchema = z
  .object({
    kind: z.enum(["garment", "prop", "scene"]),
    assetId: z.string().trim().min(1).max(80),
    name: z.string().trim().min(1, "请填写资产名称").max(60),
    description: z.string().trim().max(800).optional(),
    tags: z.array(z.string().trim().min(1).max(24)).max(12).optional(),
  })
  .strict();

const VIEW_SLOT_LABELS: Record<"face" | "front" | "back" | "side", string> = {
  face: "面部",
  front: "正面",
  side: "侧面",
  back: "背面",
};

export interface ExtractedDetailKnowledge {
  brandName?: string;
  brandTone?: string;
  brandIntro?: string;
  brandStory?: string;
  sellingPoints: string[];
  truthFields: Array<{ name: string; value: string }>;
  summaryText: string;
}

/** 清洗常见 Markdown 符号，得到适合表单与 Prompt 的纯文本 */
function stripMarkdownInline(raw: string): string {
  return String(raw || "")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/\*([^*]+)\*/g, "$1")
    .replace(/__([^_]+)__/g, "$1")
    .replace(/~~([^~]+)~~/g, "$1")
    .replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_m, a: string, b?: string) => b || a)
    .replace(/\s+/g, " ")
    .trim();
}

const TRUTH_KEY_PATTERN =
  /^(面料|面料成分|成分|克重|工艺|版型|产地|尺码|洗涤|保养|颜色|主色|厚度|弹力)$/;

/**
 * 从知识库 Markdown 笔记中确定性抽取详情页可用资料：
 * 品牌名、调性、简介、故事、卖点列表与面料/实测参数。
 */
export function extractDetailKnowledge(
  _title: string,
  content: string,
): ExtractedDetailKnowledge {
  const lines = String(content || "").replace(/\r\n/g, "\n").split("\n");
  let brandName: string | undefined;
  let brandTone: string | undefined;
  let brandIntro: string | undefined;
  let brandStory: string | undefined;
  const sellingPoints: string[] = [];
  const truthFields: Array<{ name: string; value: string }> = [];
  const seenPoints = new Set<string>();
  const seenFields = new Set<string>();
  const plainParagraphs: string[] = [];

  const pushPoint = (raw: string) => {
    const clean = stripMarkdownInline(raw)
      .replace(/^[-*+•\d.)、\s]+/, "")
      .trim()
      .slice(0, 80);
    if (!clean || clean.length < 2 || seenPoints.has(clean) || sellingPoints.length >= 8) {
      return;
    }
    seenPoints.add(clean);
    sellingPoints.push(clean);
  };

  const pushField = (rawKey: string, rawVal: string) => {
    const name = stripMarkdownInline(rawKey).trim().slice(0, 40);
    const value = stripMarkdownInline(rawVal).trim().slice(0, 180);
    if (!name || !value || seenFields.has(name) || truthFields.length >= 10) return;
    seenFields.add(name);
    truthFields.push({ name, value });
  };

  let currentSection = "";
  const storyLines: string[] = [];
  const introLines: string[] = [];

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;

    // 标题行用于切换当前解析章节
    const headingMatch = /^#{1,4}\s+(.+)$/.exec(trimmed);
    if (headingMatch) {
      currentSection = stripMarkdownInline(headingMatch[1]);
      continue;
    }

    // Markdown 两列参数表格（跳过表头分隔线）
    if (trimmed.startsWith("|") && trimmed.endsWith("|")) {
      const cells = trimmed
        .slice(1, -1)
        .split("|")
        .map((c) => stripMarkdownInline(c).trim());
      if (
        cells.length >= 2 &&
        cells[0] &&
        cells[1] &&
        !/^:?-{2,}:?$/.test(cells[0]) &&
        !/^(项目|参数|属性|字段|名称)$/.test(cells[0])
      ) {
        if (TRUTH_KEY_PATTERN.test(cells[0])) {
          pushField(cells[0], cells[1]);
        } else if (/卖点|参数|规格|面料|实测/.test(currentSection)) {
          pushField(cells[0], cells[1]);
        }
      }
      continue;
    }

    // 显式「键：值」匹配（支持列表前缀 "- 品牌名称：..."）
    const kvLine = trimmed.replace(/^[-*+•\d.)、]+\s*/, "");
    const kvMatch = /^([^:：]{1,18})\s*[:：]\s*(.+)$/.exec(kvLine);
    if (kvMatch) {
      const key = stripMarkdownInline(kvMatch[1]);
      const val = stripMarkdownInline(kvMatch[2]);
      if (/^品牌(?:名称|名)$/.test(key) && val && !brandName) {
        brandName = val.slice(0, 80);
        continue;
      }
      if (/^品牌$/.test(key) && val && !brandName) {
        brandName = val.slice(0, 80);
        continue;
      }
      if (/^品牌?(?:调性|风格|定位|视觉调性)$/.test(key) && val && !brandTone) {
        brandTone = val.slice(0, 120);
        continue;
      }
      if (/^品牌?(?:简介|介绍|概述)$/.test(key) && val && !brandIntro) {
        brandIntro = val.slice(0, 240);
        continue;
      }
      if (/^品牌?(?:故事|理念|主张)$/.test(key) && val && !brandStory) {
        brandStory = val.slice(0, 400);
        continue;
      }
      if (/^(?:核心)?卖点|产品亮点|核心优势$/.test(key) && val) {
        for (const item of val.split(/[；;、,，]+/)) pushPoint(item);
        continue;
      }
      if (TRUTH_KEY_PATTERN.test(key) && val) {
        pushField(key, val);
        continue;
      }
    }

    // 章节内的无序/有序列表与段落采集
    const isListItem = /^(?:[-*+•]|\d+[.)、])\s+/.test(trimmed);
    if (/卖点|核心卖点|核心优势|产品亮点/.test(currentSection) && isListItem) {
      pushPoint(trimmed);
      continue;
    }
    if (/品牌(?:故事|理念|主张)/.test(currentSection)) {
      const cleaned = stripMarkdownInline(trimmed);
      if (cleaned) storyLines.push(cleaned);
      continue;
    }
    if (/品牌(?:简介|介绍|概述)/.test(currentSection)) {
      const cleaned = stripMarkdownInline(trimmed);
      if (cleaned) introLines.push(cleaned);
      continue;
    }

    if (!isListItem) {
      const cleaned = stripMarkdownInline(trimmed);
      if (cleaned) plainParagraphs.push(cleaned);
    } else {
      const cleaned = stripMarkdownInline(trimmed.replace(/^[-*+•\d.)、\s]+/, ""));
      if (cleaned) plainParagraphs.push(cleaned);
    }
  }

  if (!brandStory && storyLines.length) {
    brandStory = storyLines.join(" ").slice(0, 400);
  }
  if (!brandIntro && introLines.length) {
    brandIntro = introLines.join(" ").slice(0, 240);
  }
  if (!brandIntro && plainParagraphs.length) {
    brandIntro = plainParagraphs[0].slice(0, 240);
  }

  const summaryText = plainParagraphs.join("\n").slice(0, 500) ||
    brandIntro ||
    brandStory ||
    stripMarkdownInline(content).slice(0, 500);

  return {
    ...(brandName ? { brandName } : {}),
    ...(brandTone ? { brandTone } : {}),
    ...(brandIntro ? { brandIntro } : {}),
    ...(brandStory ? { brandStory } : {}),
    sellingPoints,
    truthFields,
    summaryText,
  };
}

/** 构造详情页项目内可安全展示的资源缩略图地址 */
function previewAssetUrl(assetId?: string | null): string | undefined {
  return assetId ? `/api/v1/aigc/assets/${assetId}?preview=1` : undefined;
}

/** 检查指定笔记是否属于当前账号的保密共享授权（严禁读取或导入正文） */
async function isConfidentialSharedNote(
  userId: string,
  noteId: string,
): Promise<boolean> {
  const tableCheck = await one(
    db,
    "SELECT to_regclass('public.assistant_knowledge_user_grants') IS NOT NULL AS ok",
  );
  if (tableCheck?.ok !== true) return false;
  const hit = await one(
    db,
    `SELECT 1 FROM public.assistant_knowledge_user_grants
     WHERE grantee_user_id=$1::bigint AND note_id=$2::uuid LIMIT 1`,
    userId,
    noteId,
  );
  return Boolean(hit);
}

/**
 * 确定性商业暗房轻度精修（0 元即时执行）：
 * 自动校正方向、适度提亮通透肤色与织物色彩饱和度、轻对比及微锐化增强面料纹理清晰度。
 */
export async function retouchCommercialPhoto(buffer: Buffer): Promise<Buffer> {
  return sharp(buffer, { limitInputPixels: 64_000_000 })
    .rotate()
    .modulate({ brightness: 1.03, saturation: 1.04 })
    .linear(1.04, -3)
    .sharpen({ sigma: 0.85, m1: 0.8, m2: 1.5 })
    .toColourspace("srgb")
    .png()
    .toBuffer();
}

/** 转义 XML 文本，防止 SVG 注入或解析失败 */
export function escapeXml(raw: string): string {
  return String(raw || "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;")
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "");
}

/** 按中英文字符视觉宽度进行确定性折行 */
export function wrapCjkText(
  text: string,
  maxVisualUnits: number,
  maxLines = 4,
): string[] {
  const normalized = String(text || "").replace(/\r\n/g, "\n").trim();
  if (!normalized) return [];
  const lines: string[] = [];
  for (const para of normalized.split("\n")) {
    const clean = para.trim();
    if (!clean) continue;
    let current = "";
    let width = 0;
    for (const ch of Array.from(clean)) {
      const unit = /[^\x00-\xff]/.test(ch) ? 1.0 : 0.56;
      if (current && width + unit > maxVisualUnits) {
        lines.push(current);
        current = ch;
        width = unit;
        if (lines.length >= maxLines) break;
      } else {
        current += ch;
        width += unit;
      }
    }
    if (lines.length >= maxLines) break;
    if (current) lines.push(current);
    if (lines.length >= maxLines) break;
  }
  return lines.slice(0, maxLines);
}

/** 根据画幅比例计算合成画布像素尺寸 */
function resolveCanvasSize(ratio: string | undefined, isMain: boolean): {
  width: number;
  height: number;
} {
  const baseW = 1200;
  const fallback = isMain ? "1:1" : "3:4";
  const match = /^(\d+):(\d+)$/.exec(ratio || fallback);
  const rw = match ? Number(match[1]) : isMain ? 1 : 3;
  const rh = match ? Number(match[2]) : isMain ? 1 : 4;
  if (!rw || !rh) return { width: baseW, height: isMain ? baseW : 1600 };
  // 允许 16:9（1200x675）等横版画幅按真实比例输出，避免被误夹到 800px 导致裁切变形
  const height = Math.max(600, Math.min(2200, Math.round((baseW * rh) / rw)));
  return { width: baseW, height };
}

function isMainModule(module: DetailModuleInput): boolean {
  return module.id.startsWith("MAIN-") || module.type === "main";
}

function resolveTableRows(
  module: DetailModuleInput,
  project: DetailProjectLike,
): DetailOverlayRow[] {
  if (module.overlay?.tableRows?.length) return module.overlay.tableRows;
  const product = project.product || {};
  if (module.type === "material") {
    const out: DetailOverlayRow[] = [];
    if (product.material) out.push({ label: "面料成分", value: product.material });
    if (product.primaryColor) out.push({ label: "主色", value: product.primaryColor });
    if (product.category) out.push({ label: "品类", value: product.category });
    for (const field of product.truthFields || []) {
      if (field.name && field.value) out.push({ label: field.name, value: field.value });
    }
    return out.slice(0, 14);
  }
  if (module.type === "size" || module.type === "fitting") {
    const out = (product.truthFields || [])
      .filter((f) => f.name && f.value)
      .map((f) => ({ label: f.name, value: f.value }));
    if (out.length) return out.slice(0, 14);
    const bodyLines = String(module.content?.body || "")
      .split(/[；;\n]/)
      .map((s) => s.trim())
      .filter(Boolean);
    return bodyLines.slice(0, 12).map((line, i) => {
      const idx = line.indexOf("：");
      const idxAscii = line.indexOf(":");
      const splitAt = idx > 0 ? idx : idxAscii;
      if (splitAt > 0) {
        return {
          label: line.slice(0, splitAt).trim(),
          value: line.slice(splitAt + 1).trim(),
        };
      }
      return { label: `条目 ${i + 1}`, value: line };
    });
  }
  return [];
}

interface VectorDataCardTextLayer {
  name: string;
  meta: PsdTextLayerMeta;
  svgFragment: string;
}

interface VectorDataCardSpec {
  width: number;
  height: number;
  bgSvg: string;
  fullSvg: string;
  textLayers: VectorDataCardTextLayer[];
  photoSlot?: { left: number; top: number; width: number; height: number; radius: number };
}

function colorToRgbTuple(hex: string, fallback: [number, number, number] = [30, 27, 24]): [number, number, number] {
  const parsed = parseCssColor(hex);
  if (!parsed) return fallback;
  return [parsed.r, parsed.g, parsed.b];
}

/**
 * 构造 Lemaire / COS 宣纸极简高定规格数据卡的结构化渲染规格（同时服务于高清 PNG 与原生可编辑 PSD `TySh` 文字层）。
 */
function buildVectorDataCardSpec(params: {
  width: number;
  height: number;
  theme: DetailOverlayTheme;
  module: DetailModuleInput;
  project: DetailProjectLike;
  rows: DetailOverlayRow[];
}): VectorDataCardSpec {
  const { width, height, module, project, rows } = params;
  const t = THEME_TOKENS[params.theme] || THEME_TOKENS.morandi_orient;
  const scale = width / 1200;
  const padX = Math.round(72 * scale);
  const innerX = padX + Math.round(16 * scale);
  const innerW = width - innerX * 2;
  const serifStack = OVERLAY_FONT_STACKS.serif;
  const sansStack = OVERLAY_FONT_STACKS.sans;

  const primaryRgb = colorToRgbTuple(t.textPrimary, [30, 27, 24]);
  const secondaryRgb = colorToRgbTuple(t.textSecondary, [63, 58, 53]);
  const accentRgb = colorToRgbTuple(t.accent, [122, 75, 47]);

  const rawHeadline =
    module.content?.headline ||
    (module.type === "size"
      ? "规格与成分表"
      : module.type === "material"
        ? "面料成分档案"
        : module.name || "规格与说明");
  const titleLines = wrapCjkText(rawHeadline, 12, 2);
  const inferred = module.type === "size" ? inferSizeChart(project.personFit) : null;
  const hemlineDrop =
    module.type === "size" || module.type === "fitting"
      ? computeHemlineDrop(project.personFit)
      : null;
  const matrixCols = module.overlay?.tableColumns?.length
    ? module.overlay.tableColumns
    : inferred?.columns || [];
  const matrixRows = module.overlay?.tableMatrix?.length
    ? module.overlay.tableMatrix
    : inferred?.rows || [];
  const hasMatrix = matrixCols.length >= 3 && matrixRows.length >= 1;

  const bgParts: string[] = [
    `<rect width="${width}" height="${height}" fill="${t.canvasBg}"/>`,
    `<rect x="${Math.round(padX - 18 * scale)}" y="${Math.round(52 * scale)}" width="${width - Math.round((padX - 18 * scale) * 2)}" height="${height - Math.round(104 * scale)}" rx="${Math.round(14 * scale)}" fill="${t.panelBg}" stroke="${t.panelBorder}" stroke-width="${Math.max(1, Math.round(1.2 * scale * 10) / 10)}"/>`,
  ];
  const textLayers: VectorDataCardTextLayer[] = [];

  const pushTextLayer = (cfg: {
    name: string;
    lines: string[];
    anchorX: number;
    firstBaselineY: number;
    boxLeft: number;
    boxWidth: number;
    fontSize: number;
    lineHeight: number;
    letterSpacing?: number;
    fontFamily: "sans" | "serif";
    fontWeight: string;
    align: "left" | "center" | "right";
    color: string;
    colorRgb: [number, number, number];
  }) => {
    const cleanLines = cfg.lines.map((l) => String(l ?? "")).filter((l) => l.length > 0);
    if (!cleanLines.length) return;
    const stack = cfg.fontFamily === "serif" ? serifStack : sansStack;
    const textAnchor =
      cfg.align === "center" ? "middle" : cfg.align === "right" ? "end" : "start";
    const ls = Math.round(cfg.letterSpacing || 0);
    const svgFragment = cleanLines
      .map(
        (line, idx) =>
          `<text x="${Math.round(cfg.anchorX)}" y="${Math.round(cfg.firstBaselineY + idx * cfg.lineHeight)}" text-anchor="${textAnchor}" font-family="${escapeXml(stack)}" font-size="${cfg.fontSize}" font-weight="${escapeXml(cfg.fontWeight)}" letter-spacing="${ls}" fill="${escapeXml(cfg.color)}">${escapeXml(line)}</text>`,
      )
      .join("");
    textLayers.push({
      name: cfg.name,
      svgFragment,
      meta: {
        text: cleanLines.join("\n"),
        boxLeft: Math.round(cfg.boxLeft),
        boxTop: Math.max(0, Math.round(cfg.firstBaselineY - cfg.fontSize)),
        boxWidth: Math.max(20, Math.round(cfg.boxWidth)),
        boxHeight: Math.max(
          Math.round(cfg.fontSize * 1.6),
          Math.round(cleanLines.length * cfg.lineHeight + cfg.fontSize * 0.4),
        ),
        anchorX: Math.round(cfg.anchorX),
        firstBaselineY: Math.round(cfg.firstBaselineY),
        lineCount: cleanLines.length,
        fontSize: cfg.fontSize,
        lineHeight: cfg.lineHeight,
        letterSpacing: ls,
        fontFamily: cfg.fontFamily,
        fontWeight: cfg.fontWeight,
        align: cfg.align,
        colorRgb: cfg.colorRgb,
      },
    });
  };

  // 1. 顶部居中衬线大标题 + 纤细顶线
  const titleFontSize = Math.round(62 * scale);
  const titleLineH = Math.round(78 * scale);
  const titleFirstY = Math.round(168 * scale);
  pushTextLayer({
    name: "标题",
    lines: titleLines,
    anchorX: Math.round(width / 2),
    firstBaselineY: titleFirstY,
    boxLeft: innerX,
    boxWidth: innerW,
    fontSize: titleFontSize,
    lineHeight: titleLineH,
    letterSpacing: Math.round(4 * scale),
    fontFamily: "serif",
    fontWeight: "600",
    align: "center",
    color: t.textPrimary,
    colorRgb: primaryRgb,
  });

  let cursorY = titleFirstY + (titleLines.length - 1) * titleLineH + Math.round(52 * scale);
  bgParts.push(
    `<line x1="${innerX}" y1="${cursorY}" x2="${innerX + innerW}" y2="${cursorY}" stroke="${t.divider}" stroke-width="${Math.max(1, Math.round(1.4 * scale * 10) / 10)}"/>`,
  );

  // 2. 极简高定三线表（无厚重灰块表头，仅纤细水平横线）
  if (hasMatrix) {
    const colCount = matrixCols.length;
    const colW = innerW / colCount;
    const headFontSize = Math.round((colCount >= 6 ? 26 : 30) * scale);
    const cellFontSize = Math.round((colCount >= 6 ? 26 : 32) * scale);
    const headerH = Math.round(78 * scale);
    const shownRows = matrixRows.slice(0, 10);
    const availForRows = Math.max(240 * scale, height - cursorY - 560 * scale);
    const rowH = Math.round(
      Math.min(82 * scale, Math.max(60 * scale, availForRows / Math.max(shownRows.length, 4))),
    );

    const headerBaseY = cursorY + Math.round(headerH * 0.63);
    bgParts.push(
      `<line x1="${innerX}" y1="${cursorY + headerH}" x2="${innerX + innerW}" y2="${cursorY + headerH}" stroke="${t.divider}" stroke-width="${Math.max(0.8, Math.round(1.0 * scale * 10) / 10)}"/>`,
    );
    matrixCols.forEach((col, cIdx) => {
      const cx = Math.round(innerX + colW * cIdx + colW / 2);
      pushTextLayer({
        name: `表头_${cIdx + 1}`,
        lines: [String(col ?? "")],
        anchorX: cx,
        firstBaselineY: headerBaseY,
        boxLeft: Math.round(innerX + colW * cIdx),
        boxWidth: Math.round(colW),
        fontSize: headFontSize,
        lineHeight: Math.round(headFontSize * 1.25),
        letterSpacing: Math.round(1 * scale),
        fontFamily: "serif",
        fontWeight: "600",
        align: "center",
        color: t.textPrimary,
        colorRgb: primaryRgb,
      });
    });

    shownRows.forEach((row, rIdx) => {
      const ry = cursorY + headerH + rIdx * rowH;
      const lineY = ry + rowH;
      bgParts.push(
        `<line x1="${innerX}" y1="${lineY}" x2="${innerX + innerW}" y2="${lineY}" stroke="${t.divider}" stroke-width="${rIdx === shownRows.length - 1 ? Math.max(1, 1.4 * scale) : Math.max(0.7, 0.85 * scale)}"/>`,
      );
      row.slice(0, colCount).forEach((cell, cIdx) => {
        const cx = Math.round(innerX + colW * cIdx + colW / 2);
        const isFirst = cIdx === 0;
        pushTextLayer({
          name: `尺码_${rIdx + 1}_${cIdx + 1}`,
          lines: [String(cell ?? "")],
          anchorX: cx,
          firstBaselineY: ry + Math.round(rowH * 0.63),
          boxLeft: Math.round(innerX + colW * cIdx),
          boxWidth: Math.round(colW),
          fontSize: isFirst ? Math.round((colCount >= 6 ? 27 : 33) * scale) : cellFontSize,
          lineHeight: Math.round(cellFontSize * 1.25),
          fontFamily: "serif",
          fontWeight: isFirst ? "600" : "400",
          align: "center",
          color: isFirst ? t.textPrimary : t.textSecondary,
          colorRgb: isFirst ? primaryRgb : secondaryRgb,
        });
      });
    });
    cursorY = cursorY + headerH + shownRows.length * rowH;
  } else if (rows.length) {
    const shownRows = rows.slice(0, 10);
    const availH = Math.max(300 * scale, height - cursorY - 460 * scale);
    const rowH = Math.round(
      Math.min(82 * scale, Math.max(60 * scale, availH / Math.max(shownRows.length, 4))),
    );
    const labelColW = Math.round(innerW * 0.3);
    shownRows.forEach((row, idx) => {
      const ry = cursorY + idx * rowH;
      bgParts.push(
        `<line x1="${innerX}" y1="${ry + rowH}" x2="${innerX + innerW}" y2="${ry + rowH}" stroke="${t.divider}" stroke-width="${idx === shownRows.length - 1 ? 1.4 * scale : 0.85 * scale}"/>`,
      );
      pushTextLayer({
        name: `参数名_${idx + 1}`,
        lines: wrapCjkText(row.label, 8, 1),
        anchorX: innerX + Math.round(18 * scale),
        firstBaselineY: ry + Math.round(rowH * 0.63),
        boxLeft: innerX + Math.round(18 * scale),
        boxWidth: labelColW - Math.round(24 * scale),
        fontSize: Math.round(30 * scale),
        lineHeight: Math.round(38 * scale),
        fontFamily: "serif",
        fontWeight: "600",
        align: "left",
        color: t.textPrimary,
        colorRgb: primaryRgb,
      });
      pushTextLayer({
        name: `参数值_${idx + 1}`,
        lines: wrapCjkText(row.value, 18, 1),
        anchorX: innerX + labelColW,
        firstBaselineY: ry + Math.round(rowH * 0.63),
        boxLeft: innerX + labelColW,
        boxWidth: innerW - labelColW - Math.round(12 * scale),
        fontSize: Math.round(32 * scale),
        lineHeight: Math.round(40 * scale),
        fontFamily: "serif",
        fontWeight: "400",
        align: "left",
        color: t.textSecondary,
        colorRgb: secondaryRgb,
      });
    });
    cursorY += shownRows.length * rowH;
  } else {
    const bodyLines = wrapCjkText(
      module.content?.body || "请补充已核实的商品数据后刷新排版。",
      24,
      6,
    );
    pushTextLayer({
      name: "说明正文",
      lines: bodyLines,
      anchorX: innerX + Math.round(12 * scale),
      firstBaselineY: cursorY + Math.round(64 * scale),
      boxLeft: innerX + Math.round(12 * scale),
      boxWidth: innerW - Math.round(24 * scale),
      fontSize: Math.round(32 * scale),
      lineHeight: Math.round(50 * scale),
      fontFamily: "serif",
      fontWeight: "400",
      align: "left",
      color: t.textSecondary,
      colorRgb: secondaryRgb,
    });
    cursorY += Math.round(64 * scale) + bodyLines.length * Math.round(50 * scale);
  }

  // 3. 面料成分两栏信息区
  const labelX = innerX + Math.round(16 * scale);
  const valueX = innerX + Math.round(196 * scale);
  const valueW = innerW - Math.round(212 * scale);

  if (project.product?.material) {
    const matRaw = String(project.product.material).trim();
    const matSegments = matRaw
      .split(/[\n；;]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    const matLines: string[] = [];
    for (const seg of matSegments) {
      matLines.push(...wrapCjkText(seg, 24, 2));
    }
    const finalMatLines = matLines.slice(0, 4);
    if (finalMatLines.length) {
      const matFontSize = Math.round(28 * scale);
      const matLineH = Math.round(44 * scale);
      const matBaseY = cursorY + Math.round(68 * scale);
      pushTextLayer({
        name: "面料成分标签",
        lines: ["面料成分："],
        anchorX: labelX,
        firstBaselineY: matBaseY,
        boxLeft: labelX,
        boxWidth: Math.round(170 * scale),
        fontSize: matFontSize,
        lineHeight: matLineH,
        fontFamily: "serif",
        fontWeight: "600",
        align: "left",
        color: t.textPrimary,
        colorRgb: primaryRgb,
      });
      pushTextLayer({
        name: "面料成分内容",
        lines: finalMatLines,
        anchorX: valueX,
        firstBaselineY: matBaseY,
        boxLeft: valueX,
        boxWidth: valueW,
        fontSize: matFontSize,
        lineHeight: matLineH,
        fontFamily: "serif",
        fontWeight: "400",
        align: "left",
        color: t.textPrimary,
        colorRgb: primaryRgb,
      });
      cursorY = matBaseY + (finalMatLines.length - 1) * matLineH + Math.round(38 * scale);
      bgParts.push(
        `<line x1="${innerX}" y1="${cursorY}" x2="${innerX + innerW}" y2="${cursorY}" stroke="${t.divider}" stroke-width="${Math.max(0.7, 0.85 * scale)}"/>`,
      );
    }
  }

  // 4. 试穿参考两栏信息区
  if (hemlineDrop?.description) {
    const fitLines = wrapCjkText(hemlineDrop.description, 24, 3);
    if (fitLines.length) {
      const fitFontSize = Math.round(28 * scale);
      const fitLineH = Math.round(42 * scale);
      const fitBaseY = cursorY + Math.round(64 * scale);
      pushTextLayer({
        name: "试穿参考标签",
        lines: ["试穿参考："],
        anchorX: labelX,
        firstBaselineY: fitBaseY,
        boxLeft: labelX,
        boxWidth: Math.round(170 * scale),
        fontSize: fitFontSize,
        lineHeight: fitLineH,
        fontFamily: "serif",
        fontWeight: "600",
        align: "left",
        color: t.textPrimary,
        colorRgb: primaryRgb,
      });
      pushTextLayer({
        name: "试穿参考内容",
        lines: fitLines,
        anchorX: valueX,
        firstBaselineY: fitBaseY,
        boxLeft: valueX,
        boxWidth: valueW,
        fontSize: fitFontSize,
        lineHeight: fitLineH,
        fontFamily: "serif",
        fontWeight: "400",
        align: "left",
        color: t.accent,
        colorRgb: accentRgb,
      });
      cursorY = fitBaseY + (fitLines.length - 1) * fitLineH + Math.round(38 * scale);
      bgParts.push(
        `<line x1="${innerX}" y1="${cursorY}" x2="${innerX + innerW}" y2="${cursorY}" stroke="${t.divider}" stroke-width="${Math.max(0.7, 0.85 * scale)}"/>`,
      );
    }
  }

  // 5. 国标推算说明（居中清晰折行）
  const footerText =
    hasMatrix && inferred
      ? inferred.note
      : "数据来源：商品档案与实测记录 · 确定性矢量排版";
  const footerLines = wrapCjkText(footerText, 34, 2);
  const footerFontSize = Math.round(24 * scale);
  const footerLineH = Math.round(36 * scale);
  const footerBaseY = Math.min(height - Math.round(112 * scale), cursorY + Math.round(62 * scale));
  pushTextLayer({
    name: "国标说明",
    lines: footerLines,
    anchorX: Math.round(width / 2),
    firstBaselineY: footerBaseY,
    boxLeft: innerX,
    boxWidth: innerW,
    fontSize: footerFontSize,
    lineHeight: footerLineH,
    fontFamily: "serif",
    fontWeight: "400",
    align: "center",
    color: t.textSecondary,
    colorRgb: secondaryRgb,
  });
  const contentBottomY = footerBaseY + (footerLines.length - 1) * footerLineH + Math.round(18 * scale);

  // 6. 底部高清商品/面料实拍微距拼贴槽位（留白充裕时自动启用）
  const remainingH = height - contentBottomY;
  const photoSlot =
    remainingH >= Math.round(260 * scale)
      ? {
          left: innerX,
          top: contentBottomY + Math.round(42 * scale),
          width: innerW,
          height: Math.min(Math.round(340 * scale), remainingH - Math.round(96 * scale)),
          radius: Math.round(12 * scale),
        }
      : undefined;

  const bgSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${bgParts.join("")}</svg>`;
  const fullSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${bgParts.join("")}${textLayers.map((l) => l.svgFragment).join("")}</svg>`;

  return { width, height, bgSvg, fullSvg, textLayers, photoSlot };
}

/** 裁切并圆角化底部高清商品实拍微距图。 */
async function buildRoundedProductStripPng(
  imgBuffer: Buffer,
  slot: { width: number; height: number; radius: number },
): Promise<Buffer | undefined> {
  try {
    const maskSvg = Buffer.from(
      `<svg xmlns="http://www.w3.org/2000/svg" width="${slot.width}" height="${slot.height}"><rect width="${slot.width}" height="${slot.height}" rx="${slot.radius}" ry="${slot.radius}" fill="#FFFFFF"/></svg>`,
    );
    return await sharp(imgBuffer, { limitInputPixels: 64_000_000 })
      .rotate()
      .resize(slot.width, slot.height, { fit: "cover", position: "attention" })
      .toColourspace("srgb")
      .ensureAlpha()
      .composite([{ input: maskSvg, blend: "dest-in" }])
      .png({ compressionLevel: 8 })
      .toBuffer();
  } catch {
    return undefined;
  }
}

/**
 * 0 Token 渲染 1200×1600 高清纯矢量规格数据卡（`size` / `material` / `fitting` 专用，零错字、印刷级锐利）。
 */
export async function renderVectorDataCardBuffer(params: {
  module: DetailModuleInput;
  project: DetailProjectLike;
  themeOverride?: DetailOverlayTheme;
  readAssetBuffer?: (assetId: string) => Promise<Buffer | undefined>;
}): Promise<{ buffer: Buffer; width: number; height: number }> {
  const { module, project, readAssetBuffer } = params;
  const main = isMainModule(module);
  const ratio = main
    ? project.outputRatios?.main_image || "1:1"
    : project.outputRatios?.detail_page || "3:4";
  const { width, height } = resolveCanvasSize(ratio, main);
  const theme: DetailOverlayTheme =
    params.themeOverride || module.overlay?.theme || "morandi_orient";

  const spec = buildVectorDataCardSpec({
    width,
    height,
    theme,
    module,
    project,
    rows: resolveTableRows(module, project),
  });

  const productAssetId = project.assets?.product?.[0];
  let stripPng: Buffer | undefined;
  if (spec.photoSlot && productAssetId && readAssetBuffer) {
    const prodBuf = await readAssetBuffer(productAssetId).catch(() => undefined);
    if (prodBuf?.length) {
      stripPng = await buildRoundedProductStripPng(prodBuf, spec.photoSlot);
    }
  }

  if (stripPng && spec.photoSlot) {
    const textSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${spec.textLayers.map((l) => l.svgFragment).join("")}</svg>`;
    const buffer = await sharp(Buffer.from(spec.bgSvg))
      .resize(width, height)
      .composite([
        { input: stripPng, left: spec.photoSlot.left, top: spec.photoSlot.top },
        { input: Buffer.from(textSvg), left: 0, top: 0 },
      ])
      .png({ compressionLevel: 8 })
      .toBuffer();
    return { buffer, width, height };
  }

  const buffer = await sharp(Buffer.from(spec.fullSvg))
    .resize(width, height)
    .png({ compressionLevel: 8 })
    .toBuffer();
  return { buffer, width, height };
}

/**
 * 从已解码的 raw RGB/RGBA 缓冲中采样百分比区域的明暗统计（mean / p15 / p85，范围 0..255）。
 * 与前端 InteractiveOverlayCanvas 离屏 Canvas 采样口径完全一致，供对比度引擎复用。
 */
export function sampleRegionLumaStatsFromRaw(
  rawBuf: Buffer,
  width: number,
  height: number,
  channels: number,
  box: { x: number; y: number; width: number; height: number },
): RegionLumaStats | null {
  if (!rawBuf?.length || width < 1 || height < 1 || channels < 3) return null;
  const x0 = Math.max(0, Math.min(width - 1, Math.floor((Number(box.x || 0) / 100) * width)));
  const y0 = Math.max(0, Math.min(height - 1, Math.floor((Number(box.y || 0) / 100) * height)));
  const x1 = Math.max(x0 + 1, Math.min(width, Math.ceil(((Number(box.x || 0) + Number(box.width || 10)) / 100) * width)));
  const y1 = Math.max(y0 + 1, Math.min(height, Math.ceil(((Number(box.y || 0) + Number(box.height || 5)) / 100) * height)));
  const area = (x1 - x0) * (y1 - y0);
  const step = Math.max(1, Math.floor(Math.sqrt(area / 600)));
  const lumas: number[] = [];
  let sum = 0;
  for (let py = y0; py < y1; py += step) {
    for (let px = x0; px < x1; px += step) {
      const idx = (py * width + px) * channels;
      if (idx + 2 >= rawBuf.length) continue;
      const luma = 0.2126 * rawBuf[idx] + 0.7152 * rawBuf[idx + 1] + 0.0722 * rawBuf[idx + 2];
      lumas.push(luma);
      sum += luma;
    }
  }
  if (!lumas.length) return null;
  lumas.sort((a, b) => a - b);
  return {
    meanLuma: Math.round((sum / lumas.length) * 10) / 10,
    p15Luma: Math.round(lumas[Math.floor((lumas.length - 1) * 0.15)] * 10) / 10,
    p85Luma: Math.round(lumas[Math.floor((lumas.length - 1) * 0.85)] * 10) / 10,
  };
}

/**
 * 依据归一化人脸框（0..1000）计算商业头肩特写裁切矩形。
 * 若人脸高度已占原图 ≥ 48%（本身已是清晰大头特写）或坐标非法，返回 null（直接使用原图）。
 */
export function computeHeadshotCropRect(
  width: number,
  height: number,
  faceBox?: { ymin?: number; xmin?: number; ymax?: number; xmax?: number } | null,
): { left: number; top: number; width: number; height: number } | null {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width < 160 || height < 160) return null;
  if (!faceBox || typeof faceBox !== "object") return null;
  const ymin = Number(faceBox.ymin);
  const xmin = Number(faceBox.xmin);
  const ymax = Number(faceBox.ymax);
  const xmax = Number(faceBox.xmax);
  if (![ymin, xmin, ymax, xmax].every(Number.isFinite)) return null;
  if (xmin < 0 || ymin < 0 || xmax > 1000 || ymax > 1000 || xmax <= xmin || ymax <= ymin) return null;
  const fwNorm = (xmax - xmin) / 1000;
  const fhNorm = (ymax - ymin) / 1000;
  if (fwNorm < 0.04 || fhNorm < 0.04 || fwNorm > 0.95 || fhNorm > 0.95) return null;
  // 本身已是清晰大头特写时无需多余裁切
  if (fhNorm >= 0.48) return null;

  const fx0 = (xmin / 1000) * width;
  const fy0 = (ymin / 1000) * height;
  const fx1 = (xmax / 1000) * width;
  const fy1 = (ymax / 1000) * height;
  const fw = fx1 - fx0;
  const fh = fy1 - fy0;
  const cx = (fx0 + fx1) / 2;

  // 按黄金商业头肩特写外扩：保发顶/发际线(+0.65h)、下颌/颈部(+0.75h)、耳廓/鬓角(±0.65w)
  let cropTop = Math.max(0, fy0 - fh * 0.65);
  let cropBottom = Math.min(height, fy1 + fh * 0.75);
  const cropH = cropBottom - cropTop;
  let cropW = Math.max(fw * 2.3, cropH * 0.8);
  cropW = Math.min(width, cropW);
  let cropLeft = cx - cropW / 2;
  if (cropLeft < 0) cropLeft = 0;
  if (cropLeft + cropW > width) cropLeft = width - cropW;
  const left = Math.max(0, Math.round(cropLeft));
  const top = Math.max(0, Math.round(cropTop));
  const outW = Math.min(width - left, Math.round(cropW));
  const outH = Math.min(height - top, Math.round(cropBottom - cropTop));
  if (outW < 120 || outH < 120) return null;
  return { left, top, width: outW, height: outH };
}

/**
 * 复用站内 aigc_compile 视觉模型定位主模特人脸框，并从原始高清图像无损裁出头肩特写锚点。
 * 任何离线、低置信度或异常情况均安全返回 null（优雅回退使用原图作为锁脸基准）。
 */
async function extractHeadshotFaceCrop(
  buffer: Buffer,
): Promise<{ croppedBuffer: Buffer | null; reason?: string }> {
  try {
    const rotated = sharp(buffer, { limitInputPixels: 64_000_000 }).rotate();
    const meta = await rotated.clone().metadata();
    const origW = meta.width || 0;
    const origH = meta.height || 0;
    if (origW < 160 || origH < 160) {
      return { croppedBuffer: null, reason: "原图尺寸较小，直接使用原图" };
    }
    const probe = await rotated
      .clone()
      .resize({ width: 768, height: 768, fit: "inside", withoutEnlargement: true })
      .jpeg({ quality: 82 })
      .toBuffer();
    const routed = await executeChatWithQuotaFallback({
      feature: "aigc_compile",
      needsVision: true,
      needsStructured: true,
      maxTokens: 400,
      responseFormat: { type: "json_object" },
      messages: [
        {
          role: "system",
          content: "你是精确的人脸边界框检测助手，只输出合法 JSON，不输出解释文本。",
        },
        {
          role: "user",
          content: [
            {
              type: "text",
              text: '请定位图中主模特（面积最大、最清晰的人物）的人脸边界框（仅面部五官轮廓，含额头与下巴），按 0~1000 归一化坐标严格返回 JSON：{"hasFace": true, "confidence": 0.95, "faceBox": {"ymin": 0, "xmin": 0, "ymax": 0, "xmax": 0}}。若无清晰人脸则返回 {"hasFace": false, "confidence": 0, "faceBox": null}。',
            },
            {
              type: "image_url",
              image_url: { url: `data:image/jpeg;base64,${probe.toString("base64")}` },
            },
          ],
        },
      ],
    });
    const rawText = extractMessageText(routed.payload?.choices?.[0]?.message) || routed.rawText || "";
    const parsed = extractJsonObject(rawText) as Record<string, any> | null;
    if (!parsed || parsed.hasFace !== true || Number(parsed.confidence || 0) < 0.55) {
      return { croppedBuffer: null, reason: "未检出高置信度人脸，直接使用原图锁定" };
    }
    const rect = computeHeadshotCropRect(origW, origH, parsed.faceBox);
    if (!rect) {
      return { croppedBuffer: null, reason: "当前已是清晰人脸特写，直接使用原图锁定" };
    }
    const croppedBuffer = await sharp(buffer, { limitInputPixels: 64_000_000 })
      .rotate()
      .extract(rect)
      .resize({ width: 1024, height: 1280, fit: "inside", withoutEnlargement: true })
      .jpeg({ quality: 95, chromaSubsampling: "4:4:4" })
      .toBuffer();
    return { croppedBuffer };
  } catch {
    return { croppedBuffer: null, reason: "视觉特写提取暂不可用，已自动回退使用原图锁定" };
  }
}

/** 构造杂志画册级底图叠加文字 SVG（纤细眉标 + 柔雾渐变 + 安全留白 + 自动高对比度） */
function buildPhotoOverlaySvg(params: {
  width: number;
  height: number;
  theme: DetailOverlayTheme;
  module: DetailModuleInput;
  project: DetailProjectLike;
  bgSample?: RegionLumaStats | null;
}): string {
  const { width, height, module, project, bgSample } = params;
  const t = THEME_TOKENS[params.theme] || THEME_TOKENS.editorial_light;
  const titleStyle = bgSample
    ? resolveReadableTextStyle(bgSample, { themeKey: params.theme, kind: "text", role: "headline" })
    : { color: t.textPrimary, bgColor: undefined, mode: "default" };
  const subStyle = bgSample
    ? resolveReadableTextStyle(bgSample, { themeKey: params.theme, kind: "text", role: "subheadline" })
    : { color: t.textSecondary, bgColor: undefined, mode: "default" };
  const accentStyle = bgSample
    ? resolveReadableTextStyle(bgSample, { themeKey: params.theme, kind: "text", role: "price" })
    : { color: t.accent, bgColor: undefined, mode: "default" };
  const isDarkBgSample = Boolean(bgSample && titleStyle.mode.includes("dark"));
  const effectiveGradBottom = isDarkBgSample
    ? "rgba(18,16,14,0.88)"
    : titleStyle.mode === "split-light"
      ? "rgba(248,245,240,0.92)"
      : t.gradientBottom;
  const effectiveGradTop = isDarkBgSample ? "rgba(18,16,14,0)" : t.gradientTop;
  const padX = 68;
  const headline = module.content?.headline || (module.type === "hero" ? project.product?.name : "") || "";
  const subheadline = module.content?.subheadline || "";
  const body = module.content?.body || "";
  const badge = module.overlay?.badgeText || "";
  const price = module.overlay?.priceText || "";
  const brandName = (isMainModule(module) || module.id === "DP-01" || module.id === "DP-07")
    ? (project.brand?.name || "")
    : "";
  const eyebrowMap: Record<string, string> = {
    hero: "01 / EDITORIAL",
    styling: "02 / LOOKBOOK",
    detail: "04 / CRAFTSMANSHIP",
    story: "05 / HERITAGE",
    model: "06 / GALLERY",
    ending: "07 / MAISON",
  };
  const eyebrow = eyebrowMap[module.type] || "";

  const titleLines = wrapCjkText(headline, 11, 2);
  const subLines = wrapCjkText(subheadline, 18, 2);
  const bodyLines = wrapCjkText(body, 22, module.type === "ending" ? 4 : 2);
  const position = module.overlay?.position === "top" ? "top" : "bottom";

  // 模特大片与微距细节若无任何手动文案/角标/价格，100% 返回零遮罩透明层保留纯净摄影
  const isPurePhotoModule = ["model", "detail"].includes(module.type);
  const hasExplicitCopy = Boolean(titleLines.length || subLines.length || bodyLines.length || badge || price);
  if (isPurePhotoModule && !hasExplicitCopy) {
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"></svg>`;
  }

  const hasText = Boolean(hasExplicitCopy || brandName);
  if (!hasText) {
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"></svg>`;
  }

  const blockH =
    88 +
    titleLines.length * 82 +
    subLines.length * 48 +
    bodyLines.length * 44 +
    (badge ? 68 : 0) +
    (price ? 66 : 0);

  const gradId = "xutiEditorialGrad";
  const parts: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`,
    `<defs><linearGradient id="${gradId}" x1="0" y1="${position === "top" ? "1" : "0"}" x2="0" y2="${position === "top" ? "0" : "1"}">`,
    `<stop offset="0%" stop-color="${effectiveGradTop}"/>`,
    `<stop offset="68%" stop-color="${effectiveGradBottom}" stop-opacity="0.78"/>`,
    `<stop offset="100%" stop-color="${effectiveGradBottom}"/>`,
    `</linearGradient></defs>`,
  ];

  // 顶部极简眉标与发丝分隔线
  if ((brandName || eyebrow) && position === "bottom") {
    parts.push(
      `<line x1="${padX}" y1="98" x2="${width - padX}" y2="98" stroke="${t.divider}" stroke-width="1"/>`,
    );
    if (brandName) {
      parts.push(
        `<text x="${padX}" y="76" font-family="${escapeXml(FONT_STACK)}" font-size="30" font-weight="500" letter-spacing="4" fill="${t.textPrimary}">${escapeXml(brandName)}</text>`,
      );
    }
    if (eyebrow) {
      parts.push(
        `<text x="${width - padX}" y="76" text-anchor="end" font-family="${escapeXml(FONT_STACK)}" font-size="26" letter-spacing="2" fill="${t.accent}">${escapeXml(eyebrow)}</text>`,
      );
    }
  }

  const bandH = Math.min(Math.round(height * 0.52), Math.max(280, blockH + 140));
  const bandY = position === "top" ? 0 : height - bandH;
  parts.push(`<rect x="0" y="${bandY}" width="${width}" height="${bandH}" fill="url(#${gradId})"/>`);

  let y = position === "top" ? 92 : height - blockH - 26;
  if (badge) {
    const bw = Math.max(136, Array.from(badge).length * 32 + 44);
    parts.push(
      `<rect x="${padX}" y="${y - 40}" width="${bw}" height="48" rx="6" fill="${t.accent}"/>`,
      `<text x="${padX + 22}" y="${y - 7}" font-family="${escapeXml(FONT_STACK)}" font-size="28" font-weight="500" letter-spacing="2" fill="${t.accentText}">${escapeXml(badge)}</text>`,
    );
    y += 66;
  }
  for (const line of titleLines) {
    parts.push(
      `<text x="${padX}" y="${y + 24}" font-family="${escapeXml(FONT_STACK)}" font-size="64" font-weight="600" letter-spacing="1" fill="${titleStyle.color}">${escapeXml(line)}</text>`,
    );
    y += 82;
  }
  for (const line of subLines) {
    parts.push(
      `<text x="${padX}" y="${y + 12}" font-family="${escapeXml(FONT_STACK)}" font-size="36" font-weight="400" letter-spacing="1" fill="${subStyle.color}">${escapeXml(line)}</text>`,
    );
    y += 48;
  }
  for (const line of bodyLines) {
    parts.push(
      `<text x="${padX}" y="${y + 10}" font-family="${escapeXml(FONT_STACK)}" font-size="32" fill="${subStyle.color}">${escapeXml(line)}</text>`,
    );
    y += 44;
  }
  if (price) {
    parts.push(
      `<text x="${padX}" y="${y + 30}" font-family="${escapeXml(FONT_STACK)}" font-size="52" font-weight="600" fill="${accentStyle.color}">${escapeXml(price)}</text>`,
    );
  }
  parts.push(`</svg>`);
  return parts.join("");
}

/** 将 #RRGGBB 或 rgba(...) 字符串归一化为 sharp 可用的安全 RGB hex（非法值返回 fallback） */
function normalizeGapHex(raw: unknown, fallback = "#FFFFFF"): string {
  const s = typeof raw === "string" ? raw.trim() : "";
  if (/^#[0-9a-fA-F]{6}$/.test(s)) return s.toUpperCase();
  if (/^#[0-9a-fA-F]{3}$/.test(s)) {
    const [, r, g, b] = s;
    return `#${r}${r}${g}${g}${b}${b}`.toUpperCase();
  }
  return fallback;
}

interface BgSampler {
  data: Buffer;
  width: number;
  height: number;
  channels: number;
}

/** 服务端并发去重表：避免预加载与手动点击重复调用视觉模型识别同一底图。 */
const inFlightElementExtractions = new Map<string, Promise<DetailOverlayElement[]>>();

/** 将底图一次性解码至轻量 RGB 缓冲，用于为多个文字框快速采样四周背景中位色。 */
async function prepareBgSampler(baseImage: Buffer): Promise<BgSampler | undefined> {
  try {
    const { data, info } = await sharp(baseImage, { limitInputPixels: 64_000_000 })
      .rotate()
      .resize({ width: 900, withoutEnlargement: true })
      .removeAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    if (!data?.length || info.width < 8 || info.height < 8) return undefined;
    return { data, width: info.width, height: info.height, channels: info.channels };
  } catch {
    return undefined;
  }
}

function medianChannel(values: number[], fallback: number): number {
  if (!values.length) return fallback;
  values.sort((a, b) => a - b);
  return values[Math.floor(values.length / 2)];
}

/** 沿元素四周外扩 3~8px 窄带采样 RGB 中位数，生成用于无痕擦除的底色 Hex。 */
function sampleSurroundingBgColor(
  sampler: BgSampler | undefined,
  box: { x: number; y: number; width: number; height: number },
  fallback = "#F4F1EC",
): string {
  if (!sampler) return fallback;
  const { data, width, height, channels } = sampler;
  const x0 = Math.max(0, Math.min(width - 1, Math.round((box.x / 100) * width)));
  const y0 = Math.max(0, Math.min(height - 1, Math.round((box.y / 100) * height)));
  const x1 = Math.max(x0 + 1, Math.min(width, Math.round(((box.x + box.width) / 100) * width)));
  const y1 = Math.max(y0 + 1, Math.min(height, Math.round(((box.y + box.height) / 100) * height)));
  const padOut = Math.max(3, Math.min(7, Math.round(Math.min(width, height) * 0.008)));
  const padIn = 2;
  const rs: number[] = [];
  const gs: number[] = [];
  const bs: number[] = [];

  const pushPixel = (px: number, py: number) => {
    if (px < 0 || px >= width || py < 0 || py >= height) return;
    const idx = (py * width + px) * channels;
    rs.push(data[idx]);
    gs.push(data[idx + 1]);
    bs.push(data[idx + 2]);
  };

  const stepX = Math.max(1, Math.floor((x1 - x0 + padOut * 2) / 36));
  const stepY = Math.max(1, Math.floor((y1 - y0 + padOut * 2) / 24));
  for (let x = Math.max(0, x0 - padOut); x < Math.min(width, x1 + padOut); x += stepX) {
    for (let dy = padIn; dy <= padOut; dy += 2) {
      pushPixel(x, y0 - dy);
      pushPixel(x, y1 + dy);
    }
  }
  for (let y = Math.max(0, y0 - padOut); y < Math.min(height, y1 + padOut); y += stepY) {
    for (let dx = padIn; dx <= padOut; dx += 2) {
      pushPixel(x0 - dx, y);
      pushPixel(x1 + dx, y);
    }
  }
  if (!rs.length) return fallback;
  const r = medianChannel(rs, 244);
  const g = medianChannel(gs, 241);
  const b = medianChannel(bs, 236);
  const toHex = (n: number) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, "0");
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`.toUpperCase();
}

function contrastTextColorForBg(hex: string): string {
  const m = /^#([0-9a-fA-F]{6})$/.exec(hex);
  if (!m) return "#24211E";
  const r = parseInt(m[1].slice(0, 2), 16);
  const g = parseInt(m[1].slice(2, 4), 16);
  const b = parseInt(m[1].slice(4, 6), 16);
  const luma = 0.299 * r + 0.587 * g + 0.114 * b;
  return luma < 140 ? "#F8FAFC" : "#24211E";
}

/** 委托共享墨迹自适应 + 外置羽化 Coons 无痕修补算法生成 RGBA 缓冲。 */
function buildCoonsPatchRgba(
  rawRgb: Buffer,
  width: number,
  height: number,
  channels: number,
  box: { x: number; y: number; width: number; height: number },
): { rgba: Buffer; left: number; top: number; width: number; height: number } | null {
  const res = computeSeamlessErasePatch(rawRgb, width, height, channels, box);
  if (!res) return null;
  return {
    rgba: Buffer.from(res.rgba.buffer, res.rgba.byteOffset, res.rgba.byteLength),
    left: res.left,
    top: res.top,
    width: res.width,
    height: res.height,
  };
}

/** 构造用户自定义可视化元素叠加 SVG（支持原图识别元素自定义纯色擦除 + 新坐标矢量重绘）。 */
function buildCustomElementsOverlaySvg(params: {
  width: number;
  height: number;
  theme: DetailOverlayTheme;
  elements: DetailOverlayElement[];
}): string {
  const { width, height, elements } = params;
  const t = THEME_TOKENS[params.theme] || THEME_TOKENS.editorial_light;
  const scale = width / 1200;
  const parts: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`,
    `<defs><filter id="dst-erase-blur" x="-15%" y="-15%" width="130%" height="130%"><feGaussianBlur stdDeviation="${Math.max(1.2, Math.round(1.8 * scale * 10) / 10)}"/></filter></defs>`,
  ];

  // 第一层：仅对显式指定纯色 eraseBg 的脏元素绘制羽化补丁（auto 由 Coons Patch 像素合成，transparent 跳过）
  for (const el of elements) {
    if (!el || !el.origBox) continue;
    const shouldErase =
      el.source === "detected" ? isDetectedElementDirty(el) : true;
    if (!shouldErase || !el.eraseBg || el.eraseBg === "auto" || el.eraseBg === "transparent") continue;
    const padX = Math.max(4, Math.round(0.006 * width));
    const padY = Math.max(3, Math.round(0.0035 * height));
    const ex = Math.max(0, Math.round((Number(el.origBox.x || 0) / 100) * width) - padX);
    const ey = Math.max(0, Math.round((Number(el.origBox.y || 0) / 100) * height) - padY);
    const ew = Math.min(width - ex, Math.round((Number(el.origBox.width || 20) / 100) * width) + padX * 2);
    const eh = Math.min(height - ey, Math.round((Number(el.origBox.height || 6) / 100) * height) + padY * 2);
    if (ew <= 0 || eh <= 0) continue;
    const fill = el.eraseBg || t.canvasBg;
    parts.push(
      `<rect x="${ex}" y="${ey}" width="${ew}" height="${eh}" rx="${Math.round(4 * scale)}" fill="${escapeXml(fill)}" filter="url(#dst-erase-blur)"/>`,
    );
  }

  // 第二层：仅绘制新增元素或已被修改的原图识别元素（未改动 detected 保留原图 100% 原始像素）
  for (const el of elements) {
    if (!el || el.deleted === true || el.visible === false || el.kind === "logo") continue;
    if (el.source === "detected" && !el.modified) continue;
    if (el.kind === "divider") {
      const pxX = Math.round((Number(el.x || 0) / 100) * width);
      const pxY = Math.round((Number(el.y || 0) / 100) * height);
      const pxW = Math.max(16, Math.round((Number(el.width ?? 14) / 100) * width));
      const lineThick = Math.max(2, Math.round(2.5 * scale));
      const color = el.color || t.divider;
      parts.push(
        `<rect x="${pxX}" y="${pxY}" width="${pxW}" height="${lineThick}" rx="${Math.round(lineThick / 2)}" fill="${escapeXml(color)}"/>`,
      );
      continue;
    }
    const text = String(el.text || "").trim();
    if (!text) continue;
    const pxX = Math.round((Number(el.x || 0) / 100) * width);
    const pxY = Math.round((Number(el.y || 0) / 100) * height);
    const pxW = Math.max(40, Math.round((Number(el.width ?? (el.kind === "badge" ? 28 : 80)) / 100) * width));
    const minReadablePx = width >= 1000 ? 24 : 20;
    const fontSize = Math.max(minReadablePx, Math.round(Number(el.fontSize || 34) * scale));
    const fontWeight = el.fontWeight || (el.role === "headline" ? "600" : "500");
    const fontStack = el.fontFamily === "serif" ? OVERLAY_FONT_STACKS.serif : OVERLAY_FONT_STACKS.sans;
    const letterSpacing = Number.isFinite(Number(el.letterSpacing)) ? Math.round(Number(el.letterSpacing) * scale) : 0;
    const align = el.align === "center" ? "center" : el.align === "right" ? "right" : "left";
    const textAnchor = align === "center" ? "middle" : align === "right" ? "end" : "start";
    const color = el.color || (el.kind === "badge" ? t.accentText : t.textPrimary);

    if (el.kind === "badge") {
      const bg = el.bgColor || t.accent;
      const lineH = Math.round(fontSize * 1.9);
      const textUnits = measureCjkTextUnits(text);
      const maxBadgeW = Math.max(Math.round(fontSize * 2.5), width - Math.round(24 * scale));
      const estW = Math.max(
        Math.round(fontSize * 2.5),
        Math.min(maxBadgeW, Math.round(textUnits * fontSize + fontSize * 1.8)),
      );
      const rawBoxX = align === "center" ? Math.round(pxX + (pxW - estW) / 2) : align === "right" ? pxX + pxW - estW : pxX;
      const boxX = Math.max(0, Math.min(width - estW, rawBoxX));
      parts.push(
        `<rect x="${boxX}" y="${pxY}" width="${estW}" height="${lineH}" rx="${Math.round(6 * scale)}" fill="${escapeXml(bg)}"/>`,
        `<text x="${Math.round(boxX + estW / 2)}" y="${Math.round(pxY + lineH * 0.66)}" text-anchor="middle" font-family="${escapeXml(fontStack)}" font-size="${fontSize}" font-weight="${escapeXml(fontWeight)}" letter-spacing="${letterSpacing}" fill="${escapeXml(color)}">${escapeXml(text)}</text>`,
      );
      continue;
    }

    const lineHeight = Math.round(fontSize * 1.32);
    const effectiveCharW = Math.max(1, fontSize + Math.max(0, letterSpacing));
    const maxUnits = Math.max(2, (pxW / effectiveCharW) * 1.04);
    const lines = wrapCjkText(text, maxUnits, 8);
    if (!lines.length) continue;

    if (el.bgColor) {
      const pad = Math.round(12 * scale);
      const bgH = lines.length * lineHeight + pad * 2;
      parts.push(
        `<rect x="${Math.max(0, pxX - pad)}" y="${Math.max(0, pxY - pad)}" width="${Math.min(width, pxW + pad * 2)}" height="${bgH}" rx="${Math.round(8 * scale)}" fill="${escapeXml(el.bgColor)}"/>`,
      );
    }

    const tx = align === "center" ? Math.round(pxX + pxW / 2) : align === "right" ? pxX + pxW : pxX;
    const boxH = el.height ? Math.round((Number(el.height) / 100) * height) : 0;
    const singleCentered = lines.length === 1 && boxH > fontSize * 1.05;
    // 无衬底透明文字自动施加克制反向护读微描边（paint-order="stroke fill"），确保 librsvg 渲染锐利抗融色
    const strokeAttrs = el.bgColor
      ? ""
      : isLightHexOrRgba(color)
        ? ` paint-order="stroke fill" stroke="rgba(16,14,12,0.42)" stroke-width="${Math.max(1.5, Math.round(fontSize * 0.065 * 10) / 10)}" stroke-linejoin="round"`
        : ` paint-order="stroke fill" stroke="rgba(255,255,255,0.48)" stroke-width="${Math.max(1.2, Math.round(fontSize * 0.055 * 10) / 10)}" stroke-linejoin="round"`;
    lines.forEach((line, idx) => {
      const ty = singleCentered
        ? pxY + Math.round((boxH + fontSize * 0.78) / 2)
        : pxY + fontSize + idx * lineHeight;
      parts.push(
        `<text x="${tx}" y="${ty}" text-anchor="${textAnchor}" font-family="${escapeXml(fontStack)}" font-size="${fontSize}" font-weight="${escapeXml(fontWeight)}" letter-spacing="${letterSpacing}" fill="${escapeXml(color)}"${strokeAttrs}>${escapeXml(line)}</text>`,
      );
    });
  }

  parts.push("</svg>");
  return parts.join("");
}

/**
 * 将单个元素渲染为与整屏画布同尺寸的透明底 RGBA 与 PNG 缓冲（供分层导出与 PSD 打包）。
 */
async function renderSingleElementLayerRgba(params: {
  width: number;
  height: number;
  theme: DetailOverlayTheme;
  el: DetailOverlayElement;
  readAssetBuffer?: (assetId: string) => Promise<Buffer | undefined>;
}): Promise<{ rgba: Buffer; png: Buffer } | null> {
  const { width, height, theme, el, readAssetBuffer } = params;
  if (!el || el.deleted === true) return null;

  if (el.kind === "logo" && el.assetId && readAssetBuffer) {
    const logoRaw = await readAssetBuffer(el.assetId).catch(() => undefined);
    if (!logoRaw?.length) return null;
    try {
      const targetW = Math.max(24, Math.min(width, Math.round(((el.width ?? 18) / 100) * width)));
      const left = Math.max(0, Math.min(width - 8, Math.round((Number(el.x || 0) / 100) * width)));
      const top = Math.max(0, Math.min(height - 8, Math.round((Number(el.y || 0) / 100) * height)));
      const logoBuf = await sharp(logoRaw, { limitInputPixels: 32_000_000 })
        .rotate()
        .resize({ width: targetW, height: Math.round(height * 0.4), fit: "inside", withoutEnlargement: false })
        .png()
        .toBuffer();
      const canvasPipe = sharp({
        create: { width, height, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } },
      }).composite([{ input: logoBuf, left, top }]);
      const [rgba, png] = await Promise.all([
        canvasPipe.clone().ensureAlpha().raw().toBuffer(),
        canvasPipe.clone().png({ compressionLevel: 8 }).toBuffer(),
      ]);
      return { rgba, png };
    } catch {
      return null;
    }
  }

  const singleSvg = buildCustomElementsOverlaySvg({
    width,
    height,
    theme,
    elements: [{ ...el, source: el.source === "detected" ? "layered" : el.source, visible: true, deleted: false, origBox: undefined, eraseBg: "transparent" }],
  });
  const canvasPipe = sharp({
    create: { width, height, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } },
  }).composite([{ input: Buffer.from(singleSvg), left: 0, top: 0 }]);
  const [rgba, png] = await Promise.all([
    canvasPipe.clone().ensureAlpha().raw().toBuffer(),
    canvasPipe.clone().png({ compressionLevel: 8 }).toBuffer(),
  ]);
  return { rgba, png };
}

/**
 * 清理图层文件名，确保 ZIP 路径安全跨平台且可读。
 */
function sanitizeLayerFileName(raw: string, fallback: string): string {
  const cleaned = String(raw || "")
    .replace(/[\\/:*?"<>|\r\n\t]+/g, "_")
    .replace(/\s+/g, "_")
    .replace(/_+/g, "_")
    .replace(/^_|_$/g, "")
    .slice(0, 24);
  return cleaned || fallback;
}

/**
 * 将单个叠加元素渲染为：
 * 1) 完整合并透明 PNG/RGBA（用于 PNG 图层包与合成）；
 * 2) Photoshop 图层列表 `psdParts`：文字/角标自动拆出独立底框像素层 + 原生可编辑 `T` 文字层（TySh）。
 */
async function renderElementPsdParts(params: {
  width: number;
  height: number;
  theme: DetailOverlayTheme;
  el: DetailOverlayElement;
  displayName: string;
  visible: boolean;
  readAssetBuffer?: (assetId: string) => Promise<Buffer | undefined>;
}): Promise<{ rgba: Buffer; png: Buffer; psdParts: PsdLayerInput[] } | null> {
  const { width, height, theme, el, displayName, visible, readAssetBuffer } = params;
  if (!el || el.deleted === true) return null;

  const baseRendered = await renderSingleElementLayerRgba({
    width,
    height,
    theme,
    el,
    readAssetBuffer,
  });
  if (!baseRendered) return null;

  if (el.kind === "logo" || el.kind === "divider") {
    return {
      ...baseRendered,
      psdParts: [{ name: displayName, rgba: baseRendered.rgba, width, height, visible }],
    };
  }

  const text = String(el.text || "").trim();
  if (!text) {
    return {
      ...baseRendered,
      psdParts: [{ name: displayName, rgba: baseRendered.rgba, width, height, visible }],
    };
  }

  const t = THEME_TOKENS[theme];
  const scale = width / 1200;
  const pxX = Math.round((Number(el.x || 0) / 100) * width);
  const pxY = Math.round((Number(el.y || 0) / 100) * height);
  const pxW = Math.max(40, Math.round((Number(el.width ?? (el.kind === "badge" ? 28 : 80)) / 100) * width));
  const minReadablePx = width >= 1000 ? 24 : 20;
  const fontSize = Math.max(minReadablePx, Math.round(Number(el.fontSize || 34) * scale));
  const fontWeight = el.fontWeight || (el.role === "headline" ? "600" : "500");
  const fontFamily: "sans" | "serif" = el.fontFamily === "serif" ? "serif" : "sans";
  const fontStack = fontFamily === "serif" ? OVERLAY_FONT_STACKS.serif : OVERLAY_FONT_STACKS.sans;
  const letterSpacing = Number.isFinite(Number(el.letterSpacing)) ? Math.round(Number(el.letterSpacing) * scale) : 0;
  const align: "left" | "center" | "right" = el.align === "center" ? "center" : el.align === "right" ? "right" : "left";
  const colorStr = el.color || (el.kind === "badge" ? t.accentText : t.textPrimary);
  const parsedColor = parseCssColor(colorStr) || { r: 30, g: 27, b: 24, a: 1 };
  const colorRgb: [number, number, number] = [parsedColor.r, parsedColor.g, parsedColor.b];

  const renderSvgLayer = async (svg: string) => {
    const pipe = sharp({
      create: { width, height, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } },
    }).composite([{ input: Buffer.from(svg), left: 0, top: 0 }]);
    return pipe.ensureAlpha().raw().toBuffer();
  };

  if (el.kind === "badge") {
    const bg = el.bgColor || t.accent;
    const lineH = Math.round(fontSize * 1.9);
    const textUnits = measureCjkTextUnits(text);
    const maxBadgeW = Math.max(Math.round(fontSize * 2.5), width - Math.round(24 * scale));
    const estW = Math.max(
      Math.round(fontSize * 2.5),
      Math.min(maxBadgeW, Math.round(textUnits * fontSize + fontSize * 1.8)),
    );
    const rawBoxX =
      align === "center" ? Math.round(pxX + (pxW - estW) / 2) : align === "right" ? pxX + pxW - estW : pxX;
    const boxX = Math.max(0, Math.min(width - estW, rawBoxX));

    const bgSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"><rect x="${boxX}" y="${pxY}" width="${estW}" height="${lineH}" rx="${Math.round(6 * scale)}" fill="${escapeXml(bg)}"/></svg>`;
    const textSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"><text x="${Math.round(boxX + estW / 2)}" y="${Math.round(pxY + lineH * 0.66)}" text-anchor="middle" font-family="${escapeXml(fontStack)}" font-size="${fontSize}" font-weight="${escapeXml(fontWeight)}" letter-spacing="${letterSpacing}" fill="${escapeXml(colorStr)}">${escapeXml(text)}</text></svg>`;
    const [bgRgba, textRgba] = await Promise.all([renderSvgLayer(bgSvg), renderSvgLayer(textSvg)]);

    const textMeta: PsdTextLayerMeta = {
      text,
      boxLeft: boxX,
      boxTop: Math.max(0, Math.round(pxY + (lineH - fontSize * 1.25) / 2)),
      boxWidth: estW,
      boxHeight: Math.max(Math.round(fontSize * 1.8), lineH),
      anchorX: Math.round(boxX + estW / 2),
      firstBaselineY: Math.round(pxY + lineH * 0.66),
      lineCount: 1,
      fontSize,
      lineHeight: Math.round(fontSize * 1.25),
      letterSpacing,
      fontFamily,
      fontWeight,
      align: "center",
      colorRgb,
    };
    return {
      ...baseRendered,
      psdParts: [
        { name: `${displayName}_底框`, rgba: bgRgba, width, height, visible },
        { name: `${displayName}_文字`, rgba: textRgba, width, height, visible, textLayer: textMeta },
      ],
    };
  }

  const lineHeight = Math.round(fontSize * 1.32);
  const effectiveCharW = Math.max(1, fontSize + Math.max(0, letterSpacing));
  const maxUnits = Math.max(2, (pxW / effectiveCharW) * 1.04);
  const lines = wrapCjkText(text, maxUnits, 8);
  const tx = align === "center" ? Math.round(pxX + pxW / 2) : align === "right" ? pxX + pxW : pxX;
  const boxH = el.height ? Math.round((Number(el.height) / 100) * height) : 0;
  const singleCentered = lines.length === 1 && boxH > fontSize * 1.05;
  const firstBaselineY = singleCentered
    ? pxY + Math.round((boxH + fontSize * 0.78) / 2)
    : pxY + fontSize;
  const textMeta: PsdTextLayerMeta = {
    text: lines.join("\n"),
    boxLeft: Math.max(0, pxX),
    boxTop: Math.max(0, pxY),
    boxWidth: Math.max(fontSize * 2, pxW),
    boxHeight: Math.max(Math.round(fontSize * 1.8), lines.length * lineHeight + Math.round(fontSize * 0.6)),
    anchorX: tx,
    firstBaselineY,
    lineCount: Math.max(1, lines.length),
    fontSize,
    lineHeight,
    letterSpacing,
    fontFamily,
    fontWeight,
    align,
    colorRgb,
  };

  if (el.bgColor) {
    const pad = Math.round(12 * scale);
    const bgH = Math.max(1, lines.length) * lineHeight + pad * 2;
    const bgSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"><rect x="${Math.max(0, pxX - pad)}" y="${Math.max(0, pxY - pad)}" width="${Math.min(width, pxW + pad * 2)}" height="${bgH}" rx="${Math.round(8 * scale)}" fill="${escapeXml(el.bgColor)}"/></svg>`;
    const textAnchor = align === "center" ? "middle" : align === "right" ? "end" : "start";
    const textNodes = lines.map((line, idx) => {
      const ty = singleCentered ? firstBaselineY : firstBaselineY + idx * lineHeight;
      return `<text x="${tx}" y="${ty}" text-anchor="${textAnchor}" font-family="${escapeXml(fontStack)}" font-size="${fontSize}" font-weight="${escapeXml(fontWeight)}" letter-spacing="${letterSpacing}" fill="${escapeXml(colorStr)}">${escapeXml(line)}</text>`;
    });
    const textSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${textNodes.join("")}</svg>`;
    const [bgRgba, textRgba] = await Promise.all([renderSvgLayer(bgSvg), renderSvgLayer(textSvg)]);
    return {
      ...baseRendered,
      psdParts: [
        { name: `${displayName}_衬底`, rgba: bgRgba, width, height, visible },
        { name: displayName, rgba: textRgba, width, height, visible, textLayer: textMeta },
      ],
    };
  }

  return {
    ...baseRendered,
    psdParts: [{ name: displayName, rgba: baseRendered.rgba, width, height, visible, textLayer: textMeta }],
  };
}

/**
 * 为单屏生成完整透明分层包：纯净底图 PNG/RGBA + 各独立透明元素 PNG/RGBA + 合成图 + 原生可编辑文字层 PSD。
 */
export async function renderModuleLayerPackage(params: {
  module: DetailModuleInput;
  project: DetailProjectLike;
  baseImage?: Buffer;
  cleanBaseImage?: Buffer;
  themeOverride?: DetailOverlayTheme;
  readAssetBuffer?: (assetId: string) => Promise<Buffer | undefined>;
}): Promise<{
  width: number;
  height: number;
  basePng: Buffer;
  baseRgba: Buffer;
  elementLayers: Array<{ index: number; id: string; name: string; png: Buffer; rgba: Buffer; visible: boolean }>;
  psdSubLayers: PsdLayerInput[];
  compositePng: Buffer;
  compositeRgba: Buffer;
  psdBuffer: Buffer;
}> {
  const { module, project, baseImage, cleanBaseImage, readAssetBuffer } = params;
  const main = isMainModule(module);
  const ratio = main
    ? project.outputRatios?.main_image || "1:1"
    : module.type === "parse_sheet"
      ? project.outputRatios?.parse_sheet || "16:9"
      : project.outputRatios?.detail_page || "3:4";
  const { width, height } = resolveCanvasSize(ratio, main);
  const theme: DetailOverlayTheme =
    params.themeOverride || module.overlay?.theme || "morandi_orient";

  // 纯数据规格屏（未手工转层/未绑定外部精修底图）直接以宣纸底+三线+底部实拍图为底，所有文字导出为原生可编辑 `T` 文字层
  const useVectorCardPsd =
    PURE_DATA_TYPES.has(module.type) &&
    !Array.isArray(module.overlay?.elements) &&
    !cleanBaseImage &&
    !module.overlay?.cleanBaseAssetId;
  if (useVectorCardPsd) {
    const spec = buildVectorDataCardSpec({
      width,
      height,
      theme,
      module,
      project,
      rows: resolveTableRows(module, project),
    });
    const baseComposites: OverlayOptions[] = [];
    const productAssetId = project.assets?.product?.[0];
    if (spec.photoSlot && productAssetId && readAssetBuffer) {
      const prodBuf = await readAssetBuffer(productAssetId).catch(() => undefined);
      if (prodBuf?.length) {
        const stripPng = await buildRoundedProductStripPng(prodBuf, spec.photoSlot);
        if (stripPng) {
          baseComposites.push({ input: stripPng, left: spec.photoSlot.left, top: spec.photoSlot.top });
        }
      }
    }
    const basePipe = sharp(Buffer.from(spec.bgSvg)).resize(width, height).ensureAlpha();
    const baseWithPhoto = baseComposites.length ? basePipe.composite(baseComposites) : basePipe;
    const baseRgba = await baseWithPhoto.clone().raw().toBuffer();
    const basePng = await baseWithPhoto.clone().png({ compressionLevel: 8 }).toBuffer();

    const elementLayers: Array<{ index: number; id: string; name: string; png: Buffer; rgba: Buffer; visible: boolean }> = [];
    const psdSubLayers: PsdLayerInput[] = [
      { name: "00_纯净底图", rgba: baseRgba, width, height, visible: true },
    ];
    const compOverlays: OverlayOptions[] = [];
    for (let i = 0; i < spec.textLayers.length; i++) {
      const item = spec.textLayers[i];
      const layerSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${item.svgFragment}</svg>`;
      const layerPipe = sharp({
        create: { width, height, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } },
      }).composite([{ input: Buffer.from(layerSvg), left: 0, top: 0 }]);
      const [rgba, png] = await Promise.all([
        layerPipe.clone().ensureAlpha().raw().toBuffer(),
        layerPipe.clone().png({ compressionLevel: 8 }).toBuffer(),
      ]);
      const safeName = sanitizeLayerFileName(item.name, `text_${i + 1}`);
      const displayName = `${String(i + 1).padStart(2, "0")}_${safeName}`;
      elementLayers.push({ index: i + 1, id: `vec-${i + 1}`, name: safeName, png, rgba, visible: true });
      psdSubLayers.push({ name: displayName, rgba, width, height, visible: true, textLayer: item.meta });
      compOverlays.push({ input: png, left: 0, top: 0 });
    }

    const compPipe = sharp(baseRgba, { raw: { width, height, channels: 4 } });
    const compWithLayers = compOverlays.length ? compPipe.composite(compOverlays) : compPipe;
    const [compositeRgba, compositePng] = await Promise.all([
      compWithLayers.clone().ensureAlpha().raw().toBuffer(),
      compWithLayers.clone().png({ compressionLevel: 8 }).toBuffer(),
    ]);
    const psdBuffer = encodeLayeredPsd({ width, height, compositeRgba, layers: psdSubLayers });
    return { width, height, basePng, baseRgba, elementLayers, psdSubLayers, compositePng, compositeRgba, psdBuffer };
  }

  let effectiveBase = cleanBaseImage || baseImage;
  if (!effectiveBase && module.overlay?.cleanBaseAssetId && readAssetBuffer) {
    effectiveBase = await readAssetBuffer(module.overlay.cleanBaseAssetId).catch(() => undefined);
  }

  const resolvedElements: DetailOverlayElement[] = Array.isArray(module.overlay?.elements)
    ? module.overlay.elements
    : resolveModuleOverlayElements(module, project, theme);

  // 构造纯净无字底图 RGBA
  const baseSharp = effectiveBase
    ? sharp(effectiveBase, { limitInputPixels: 64_000_000 })
        .rotate()
        .resize(width, height, { fit: "cover", position: "attention" })
        .toColourspace("srgb")
        .ensureAlpha()
    : sharp({
        create: { width, height, channels: 4, background: THEME_TOKENS[theme].canvasBg },
      });
  const baseRawObj = await baseSharp.clone().raw().toBuffer({ resolveWithObject: true });
  let baseRgba = baseRawObj.data;

  // 若无现成 cleanBase 且存在带 origBox 的原图元素，自动在导出时执行 Coons 无痕修补得到干净底图
  const needCleanBoxes =
    !cleanBaseImage && !module.overlay?.cleanBaseAssetId
      ? resolvedElements.filter((el) => el?.origBox && el.eraseBg !== "transparent")
      : [];
  if (effectiveBase && needCleanBoxes.length) {
    let working = sharp(baseRgba, { raw: { width, height, channels: 4 } });
    const patches: OverlayOptions[] = [];
    for (const el of needCleanBoxes) {
      const p = buildCoonsPatchRgba(baseRgba, width, height, 4, el.origBox!);
      if (!p) continue;
      const patchPng = await sharp(p.rgba, {
        raw: { width: p.width, height: p.height, channels: 4 },
      })
        .png()
        .toBuffer();
      patches.push({ input: patchPng, left: p.left, top: p.top });
    }
    if (patches.length) {
      working = working.composite(patches);
      baseRgba = await working.ensureAlpha().raw().toBuffer();
    }
  }
  const basePng = await sharp(baseRgba, { raw: { width, height, channels: 4 } })
    .png({ compressionLevel: 8 })
    .toBuffer();

  // 逐个渲染独立透明元素图层与原生可编辑 Photoshop 文字层
  const elementLayers: Array<{ index: number; id: string; name: string; png: Buffer; rgba: Buffer; visible: boolean }> = [];
  const psdSubLayers: PsdLayerInput[] = [
    { name: "00_纯净底图", rgba: baseRgba, width, height, visible: true },
  ];
  const composites: OverlayOptions[] = [];
  let layerIdx = 0;
  for (const el of resolvedElements) {
    if (!el || el.deleted === true) continue;
    const rawName =
      el.label ||
      (el.kind === "logo" ? "品牌LOGO" : el.kind === "divider" ? "装饰细线" : (el.text || "文字层").slice(0, 12));
    const safeName = sanitizeLayerFileName(rawName, `layer_${layerIdx + 1}`);
    const visible = el.visible !== false;
    const rendered = await renderElementPsdParts({
      width,
      height,
      theme,
      el,
      displayName: `${String(layerIdx + 1).padStart(2, "0")}_${safeName}`,
      visible,
      readAssetBuffer,
    });
    if (!rendered) continue;
    layerIdx++;
    elementLayers.push({
      index: layerIdx,
      id: el.id,
      name: safeName,
      png: rendered.png,
      rgba: rendered.rgba,
      visible,
    });
    psdSubLayers.push(...rendered.psdParts);
    if (visible) {
      composites.push({ input: rendered.png, left: 0, top: 0 });
    }
  }

  const compPipe = sharp(baseRgba, { raw: { width, height, channels: 4 } });
  const compWithLayers = composites.length ? compPipe.composite(composites) : compPipe;
  const [compositeRgba, compositePng] = await Promise.all([
    compWithLayers.clone().ensureAlpha().raw().toBuffer(),
    compWithLayers.clone().png({ compressionLevel: 8 }).toBuffer(),
  ]);

  const psdBuffer = encodeLayeredPsd({ width, height, compositeRgba, layers: psdSubLayers });

  return { width, height, basePng, baseRgba, elementLayers, psdSubLayers, compositePng, compositeRgba, psdBuffer };
}

/**
 * 将整套详情页纵向合并为单个长图 PSD（每一屏独立建立 Photoshop 文件夹组 + 屏间间距 + 原生可编辑 `T` 文字层）。
 * 当总高超过 PSD v1 30,000px 硬上限时，自动等比缩放至 29,000px 以内确保 Photoshop 正常打开。
 */
export async function renderMergedDetailPsd(params: {
  project: DetailProjectLike;
  items: Array<{
    module: DetailModuleInput;
    baseImage?: Buffer;
    cleanBaseImage?: Buffer;
  }>;
  screenGapPx?: number;
  screenGapColor?: string;
  readAssetBuffer?: (assetId: string) => Promise<Buffer | undefined>;
}): Promise<{ buffer: Buffer; fileName: string; width: number; height: number; screenCount: number }> {
  const { project, items, readAssetBuffer } = params;
  if (!items.length) {
    throw new Error("暂无可合并导出的详情页分镜");
  }
  const packages = [];
  for (const item of items) {
    packages.push({
      module: item.module,
      pkg: await renderModuleLayerPackage({
        module: item.module,
        project,
        baseImage: item.baseImage,
        cleanBaseImage: item.cleanBaseImage,
        readAssetBuffer,
      }),
    });
  }

  const rawWidth = Math.max(...packages.map((p) => p.pkg.width));
  const rawGap = Math.max(0, Math.min(200, Math.round(Number(params.screenGapPx ?? 0))));
  const scaledRawGap = rawGap > 0 ? Math.round((rawGap * rawWidth) / 750) : 0;
  const rawTotalH =
    packages.reduce((sum, p) => sum + p.pkg.height, 0) +
    Math.max(0, packages.length - 1) * scaledRawGap;

  const MAX_PSD_HEIGHT = 29000;
  const scaleFactor = rawTotalH > MAX_PSD_HEIGHT ? MAX_PSD_HEIGHT / rawTotalH : 1;
  const finalW = Math.max(100, Math.round(rawWidth * scaleFactor));
  const finalGap = scaledRawGap > 0 ? Math.max(1, Math.round(scaledRawGap * scaleFactor)) : 0;

  const gapHex = normalizeGapHex(params.screenGapColor, "#FFFFFF");
  const gapRgb = parseCssColor(gapHex) || { r: 255, g: 255, b: 255, a: 1 };

  const scaledEntries: Array<{
    folderName: string;
    yOffset: number;
    w: number;
    h: number;
    compRgba: Buffer;
    subLayers: PsdLayerInput[];
  }> = [];

  let cursorY = 0;
  for (let i = 0; i < packages.length; i++) {
    const { module: mod, pkg } = packages[i];
    const targetW = Math.max(1, Math.round(pkg.width * scaleFactor));
    const targetH = Math.max(1, Math.round(pkg.height * scaleFactor));
    const subRatioX = targetW / pkg.width;
    const subRatioY = targetH / pkg.height;

    const compRgba =
      scaleFactor < 1
        ? await sharp(pkg.compositeRgba, { raw: { width: pkg.width, height: pkg.height, channels: 4 } })
            .resize(targetW, targetH, { fit: "fill" })
            .ensureAlpha()
            .raw()
            .toBuffer()
        : pkg.compositeRgba;

    const subLayers: PsdLayerInput[] = [];
    for (const sub of pkg.psdSubLayers) {
      if (sub.folderType) continue;
      const rgba =
        scaleFactor < 1 && sub.rgba
          ? await sharp(sub.rgba, { raw: { width: sub.width, height: sub.height, channels: 4 } })
              .resize(targetW, targetH, { fit: "fill" })
              .ensureAlpha()
              .raw()
              .toBuffer()
          : sub.rgba;
      subLayers.push({
        ...sub,
        rgba,
        width: targetW,
        height: targetH,
        left: Math.round((sub.left ?? 0) * subRatioX),
        top: cursorY + Math.round((sub.top ?? 0) * subRatioY),
        ...(sub.textLayer
          ? {
              textLayer: {
                ...sub.textLayer,
                boxLeft: Math.round(sub.textLayer.boxLeft * subRatioX),
                boxTop: cursorY + Math.round(sub.textLayer.boxTop * subRatioY),
                boxWidth: Math.max(10, Math.round(sub.textLayer.boxWidth * subRatioX)),
                boxHeight: Math.max(10, Math.round(sub.textLayer.boxHeight * subRatioY)),
                ...(sub.textLayer.anchorX !== undefined
                  ? { anchorX: Math.round(sub.textLayer.anchorX * subRatioX) }
                  : {}),
                ...(sub.textLayer.firstBaselineY !== undefined
                  ? { firstBaselineY: cursorY + Math.round(sub.textLayer.firstBaselineY * subRatioY) }
                  : {}),
                fontSize: Math.max(8, Math.round(sub.textLayer.fontSize * subRatioY * 100) / 100),
                lineHeight: Math.max(8, Math.round(sub.textLayer.lineHeight * subRatioY * 100) / 100),
                letterSpacing: Math.round((sub.textLayer.letterSpacing || 0) * subRatioX),
              },
            }
          : {}),
      });
    }

    const folderName = `${String(i + 1).padStart(2, "0")}_${sanitizeLayerFileName(mod.name || mod.id, mod.id)}`;
    scaledEntries.push({ folderName, yOffset: cursorY, w: targetW, h: targetH, compRgba, subLayers });
    cursorY += targetH + (i < packages.length - 1 ? finalGap : 0);
  }

  const finalH = Math.max(1, cursorY);
  // 拼装整页合成预览图与最底层背景
  const compositeRgba = Buffer.alloc(finalW * finalH * 4);
  for (let i = 0; i < finalW * finalH; i++) {
    const off = i * 4;
    compositeRgba[off] = gapRgb.r;
    compositeRgba[off + 1] = gapRgb.g;
    compositeRgba[off + 2] = gapRgb.b;
    compositeRgba[off + 3] = 255;
  }
  const bgRgba = Buffer.from(compositeRgba);
  for (const entry of scaledEntries) {
    const rowBytes = Math.min(entry.w, finalW) * 4;
    for (let y = 0; y < entry.h; y++) {
      const dstY = entry.yOffset + y;
      if (dstY >= finalH) break;
      const srcOff = y * entry.w * 4;
      const dstOff = dstY * finalW * 4;
      entry.compRgba.copy(compositeRgba, dstOff, srcOff, srcOff + rowBytes);
    }
  }

  // 自底向上构造图层栈：底层背景 → 各屏文件夹（底部先放 end，再放内容层，顶部放 open）
  const psdLayers: PsdLayerInput[] = [
    { name: "00_整页背景底色", rgba: bgRgba, width: finalW, height: finalH, visible: true },
  ];
  for (let i = scaledEntries.length - 1; i >= 0; i--) {
    const entry = scaledEntries[i];
    psdLayers.push({ name: "</Layer group>", folderType: "end", width: 0, height: 0 });
    psdLayers.push(...entry.subLayers);
    psdLayers.push({ name: entry.folderName, folderType: "open", width: 0, height: 0 });
  }

  const buffer = encodeLayeredPsd({ width: finalW, height: finalH, compositeRgba, layers: psdLayers });
  const slug = sanitizeLayerFileName(project.name || "detail", "detail");
  return {
    buffer,
    fileName: `${slug}-整套详情页-合并长图.psd`,
    width: finalW,
    height: finalH,
    screenCount: scaledEntries.length,
  };
}

/**
 * 将指定范围（整套详情页 / 整套商品主图）的分镜逐屏打包为独立可编辑 `.psd` 压缩包。
 */
export async function buildScopedPsdZip(params: {
  project: DetailProjectLike;
  scopeLabel: string;
  items: Array<{
    module: DetailModuleInput;
    baseImage?: Buffer;
    cleanBaseImage?: Buffer;
  }>;
  readAssetBuffer?: (assetId: string) => Promise<Buffer | undefined>;
}): Promise<{ buffer: Buffer; fileName: string; fileCount: number }> {
  const { project, scopeLabel, items, readAssetBuffer } = params;
  const zip = new JSZip();
  let fileCount = 0;
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    const pkg = await renderModuleLayerPackage({
      module: item.module,
      project,
      baseImage: item.baseImage,
      cleanBaseImage: item.cleanBaseImage,
      readAssetBuffer,
    });
    const name = `${String(i + 1).padStart(2, "0")}_${sanitizeLayerFileName(item.module.name || item.module.id, item.module.id)}.psd`;
    zip.file(name, pkg.psdBuffer);
    fileCount++;
  }
  const buffer = await zip.generateAsync({
    type: "nodebuffer",
    compression: "DEFLATE",
    compressionOptions: { level: 5 },
  });
  const slug = sanitizeLayerFileName(project.name || "detail", "detail");
  return {
    buffer,
    fileName: `${slug}-${scopeLabel}-PSD包.zip`,
    fileCount,
  };
}

/** 确定性合成单屏详情页或主图 PNG（纯服务端 SVG + Sharp，零错字可秒改，支持自定义元素与图A LOGO） */
export async function composeDetailModuleImage(params: {
  module: DetailModuleInput;
  project: DetailProjectLike;
  baseImage?: Buffer;
  themeOverride?: DetailOverlayTheme;
  forceVector?: boolean;
  readAssetBuffer?: (assetId: string) => Promise<Buffer | undefined>;
}): Promise<{ buffer: Buffer; width: number; height: number }> {
  const { module, project, readAssetBuffer } = params;
  let { baseImage } = params;
  if (!baseImage && module.overlay?.cleanBaseAssetId && readAssetBuffer) {
    baseImage = await readAssetBuffer(module.overlay.cleanBaseAssetId).catch(() => undefined);
  }
  const main = isMainModule(module);
  const ratio = main
    ? project.outputRatios?.main_image || "1:1"
    : project.outputRatios?.detail_page || "3:4";
  const { width, height } = resolveCanvasSize(ratio, main);
  const theme: DetailOverlayTheme =
    params.themeOverride || module.overlay?.theme || "editorial_light";
  const overlayEnabled = module.overlay?.enabled !== false;

  if (PURE_DATA_TYPES.has(module.type) && (!baseImage || params.forceVector)) {
    return renderVectorDataCardBuffer({
      module,
      project,
      themeOverride: theme,
      readAssetBuffer,
    });
  }

  const base = baseImage
    ? sharp(baseImage, { limitInputPixels: 64_000_000 })
        .rotate()
        .resize(width, height, { fit: "cover", position: "attention" })
        .toColourspace("srgb")
    : sharp({
        create: {
          width,
          height,
          channels: 3,
          background: THEME_TOKENS[theme].canvasBg,
        },
      });

  if (!overlayEnabled) {
    const buffer = await base.png({ compressionLevel: 8 }).toBuffer();
    return { buffer, width, height };
  }

  // 若用户已自定义矢量叠层元素（自由移动/改字/加LOGO），则 1:1 按百分比坐标合成
  if (Array.isArray(module.overlay?.elements)) {
    const composites: OverlayOptions[] = [];
    const customElements = module.overlay.elements;
    const autoEraseElements = customElements.filter((el) => {
      if (!el?.origBox) return false;
      const shouldErase = el.source === "detected" ? isDetectedElementDirty(el) : true;
      return shouldErase && (!el.eraseBg || el.eraseBg === "auto");
    });
    if (baseImage && autoEraseElements.length) {
      const { data: rawRgb, info } = await base
        .clone()
        .removeAlpha()
        .raw()
        .toBuffer({ resolveWithObject: true });
      for (const el of autoEraseElements) {
        const patch = buildCoonsPatchRgba(rawRgb, info.width, info.height, info.channels, el.origBox!);
        if (!patch) continue;
        const patchPng = await sharp(patch.rgba, {
          raw: { width: patch.width, height: patch.height, channels: 4 },
        })
          .png()
          .toBuffer();
        composites.push({ input: patchPng, left: patch.left, top: patch.top });
      }
    }
    const svg = buildCustomElementsOverlaySvg({
      width,
      height,
      theme,
      elements: customElements,
    });
    composites.push({ input: Buffer.from(svg), top: 0, left: 0 });

    if (readAssetBuffer) {
      for (const el of customElements) {
        if (!el || el.deleted === true || el.visible === false || el.kind !== "logo" || !el.assetId) continue;
        if (el.source === "detected" && !el.modified) continue;
        const logoRaw = await readAssetBuffer(el.assetId).catch(() => undefined);
        if (!logoRaw?.length) continue;
        try {
          const targetW = Math.max(24, Math.min(width, Math.round(((el.width ?? 18) / 100) * width)));
          const left = Math.max(0, Math.min(width - 8, Math.round((Number(el.x || 0) / 100) * width)));
          const top = Math.max(0, Math.min(height - 8, Math.round((Number(el.y || 0) / 100) * height)));
          const logoBuf = await sharp(logoRaw, { limitInputPixels: 32_000_000 })
            .rotate()
            .resize({ width: targetW, height: Math.round(height * 0.4), fit: "inside", withoutEnlargement: false })
            .png()
            .toBuffer();
          composites.push({ input: logoBuf, left, top });
        } catch {
          // 单张 LOGO 图异常不阻断文字与主图合成
        }
      }
    }

    const buffer = await base
      .composite(composites)
      .png({ compressionLevel: 8 })
      .toBuffer();
    return { buffer, width, height };
  }

  // 一体直出模式（direct）且未编辑元素时，保持原图纯净输出，不强行叠字
  if (baseImage && project.renderMode === "direct") {
    const buffer = await base.png({ compressionLevel: 8 }).toBuffer();
    return { buffer, width, height };
  }

  // 对传统无 elements 的叠层路径按局部底图明暗动态适配高对比字色与渐层衬底
  let bgSample: RegionLumaStats | null = null;
  if (baseImage) {
    try {
      const { data: rawData, info } = await base
        .clone()
        .removeAlpha()
        .raw()
        .toBuffer({ resolveWithObject: true });
      const sampleBox =
        module.overlay?.position === "top"
          ? { x: 4, y: 2, width: 92, height: 32 }
          : { x: 4, y: 62, width: 92, height: 36 };
      bgSample = sampleRegionLumaStatsFromRaw(rawData, info.width, info.height, info.channels, sampleBox);
    } catch {
      bgSample = null;
    }
  }
  const svg = buildPhotoOverlaySvg({ width, height, theme, module, project, bgSample });
  const buffer = await base
    .composite([{ input: Buffer.from(svg), top: 0, left: 0 }])
    .png({ compressionLevel: 8 })
    .toBuffer();
  return { buffer, width, height };
}

/** 按指定字节上限压出高质量 JPEG */
async function encodeBoundedJpeg(
  image: Sharp,
  maxBytes: number,
  initialQuality = 90,
): Promise<Buffer> {
  let quality = initialQuality;
  let out = await image.clone().jpeg({ quality, mozjpeg: true }).toBuffer();
  while (maxBytes > 0 && out.byteLength > maxBytes && quality > 55) {
    quality -= 8;
    out = await image.clone().jpeg({ quality, mozjpeg: true }).toBuffer();
  }
  return out;
}

/** 将项目已启用模块的成图按平台规范自动缩放切片并打包 ZIP（支持非末屏自定义屏间间距真图扩展） */
export async function buildDetailPlatformExportZip(params: {
  project: DetailProjectLike;
  platform: DetailPlatformPreset;
  assets: Array<{
    module: DetailModuleInput;
    buffer: Buffer;
    rawBaseBuffer?: Buffer;
    cleanBaseBuffer?: Buffer;
  }>;
  screenGapPx?: number;
  screenGapColor?: string;
  readAssetBuffer?: (assetId: string) => Promise<Buffer | undefined>;
}): Promise<{ buffer: Buffer; fileName: string; fileCount: number }> {
  const spec = PLATFORM_SPECS[params.platform] || PLATFORM_SPECS.taobao;
  const zip = new JSZip();
  const detailHtmlImgs: string[] = [];
  let detailIdx = 0;
  let mainIdx = 0;
  let fileCount = 0;

  const rawGap =
    params.screenGapPx !== undefined
      ? Number(params.screenGapPx)
      : Number(params.project.editorialConfig?.screenGapPx ?? 0);
  const screenGapPx = Number.isFinite(rawGap)
    ? Math.max(0, Math.min(120, Math.round(rawGap)))
    : 0;
  const firstTheme =
    (params.assets.find((a) => !isMainModule(a.module))?.module.overlay?.theme as DetailOverlayTheme | undefined) ||
    "morandi_orient";
  const themeCanvasBg = THEME_TOKENS[firstTheme]?.canvasBg || "#FFFFFF";
  const resolvedGapColor = normalizeGapHex(
    params.screenGapColor || params.project.editorialConfig?.screenGapColor,
    themeCanvasBg,
  );
  const totalDetailCount = params.assets.filter(
    (item) => !isMainModule(item.module) && item.module.type !== "parse_sheet",
  ).length;

  for (const { module, buffer, rawBaseBuffer, cleanBaseBuffer } of params.assets) {
    const main = isMainModule(module);
    if (params.platform === "original") {
      const folder = main ? "main" : "detail";
      const curDetailIdx = main ? 0 : ++detailIdx;
      const curSeq = String(main ? ++mainIdx : curDetailIdx).padStart(2, "0");
      const file = `${folder}/${curSeq}_${module.id}.png`;
      let pngPipe = sharp(buffer, { limitInputPixels: 64_000_000 });
      if (!main && module.type !== "parse_sheet" && screenGapPx > 0 && curDetailIdx < totalDetailCount) {
        pngPipe = pngPipe.extend({ bottom: screenGapPx, background: resolvedGapColor });
      }
      const png = await pngPipe.png().toBuffer();
      zip.file(file, png);
      if (!main) detailHtmlImgs.push(file);
      fileCount++;

      // 对非解析图视觉屏同步附带透明分层 PNG 目录与标准多图层 .psd
      if (module.type !== "parse_sheet" && (rawBaseBuffer || cleanBaseBuffer || Array.isArray(module.overlay?.elements))) {
        try {
          const pkg = await renderModuleLayerPackage({
            module,
            project: params.project,
            baseImage: rawBaseBuffer || buffer,
            cleanBaseImage: cleanBaseBuffer,
            readAssetBuffer: params.readAssetBuffer,
          });
          const layerDir = `layers/${curSeq}_${module.id}`;
          zip.file(`${layerDir}/00_base.png`, pkg.basePng);
          fileCount++;
          for (const layer of pkg.elementLayers) {
            zip.file(`${layerDir}/${String(layer.index).padStart(2, "0")}_${layer.name}.png`, layer.png);
            fileCount++;
          }
          zip.file(`psd/${curSeq}_${module.id}.psd`, pkg.psdBuffer);
          fileCount++;
        } catch {
          // 单屏分层打包异常不阻断主成品图导出
        }
      }
      continue;
    }

    if (main) {
      mainIdx++;
      const [mw, mh] = spec.mainSize;
      const resized = sharp(buffer, { limitInputPixels: 64_000_000 })
        .rotate()
        .resize(mw, mh, { fit: "cover", position: "attention" })
        .toColourspace("srgb");
      const jpg = await encodeBoundedJpeg(resized, spec.mainMaxBytes);
      zip.file(`main/main_${String(mainIdx).padStart(2, "0")}.jpg`, jpg);
      fileCount++;
      continue;
    }

    detailIdx++;
    const meta = await sharp(buffer, { limitInputPixels: 64_000_000 }).metadata();
    const targetW = spec.detailWidth;
    const baseTargetH = meta.width && meta.height
      ? Math.max(1, Math.round((meta.height * targetW) / meta.width))
      : targetW;
    const exportGapPx =
      module.type !== "parse_sheet" && screenGapPx > 0 && detailIdx < totalDetailCount
        ? Math.max(1, Math.round((screenGapPx * targetW) / 750))
        : 0;
    const targetH = baseTargetH + exportGapPx;
    let pipe = sharp(buffer, { limitInputPixels: 64_000_000 })
      .rotate()
      .resize(targetW, baseTargetH, { fit: "fill" })
      .toColourspace("srgb");
    if (exportGapPx > 0) {
      pipe = pipe.extend({ bottom: exportGapPx, background: resolvedGapColor });
    }
    const normalized = await pipe.toBuffer();

    if (spec.maxSliceHeight > 0 && targetH > spec.maxSliceHeight) {
      const slices = Math.ceil(targetH / spec.maxSliceHeight);
      for (let i = 0; i < slices; i++) {
        const top = i * spec.maxSliceHeight;
        const h = Math.min(spec.maxSliceHeight, targetH - top);
        const suffix = String.fromCharCode(97 + (i % 26));
        const file = `detail/detail_${String(detailIdx).padStart(2, "0")}_${suffix}.jpg`;
        const slice = await sharp(normalized)
          .extract({ left: 0, top, width: targetW, height: h })
          .jpeg({ quality: 90, mozjpeg: true })
          .toBuffer();
        zip.file(file, slice);
        detailHtmlImgs.push(file);
        fileCount++;
      }
    } else {
      const file = `detail/detail_${String(detailIdx).padStart(2, "0")}.jpg`;
      const jpg = await sharp(normalized).jpeg({ quality: 90, mozjpeg: true }).toBuffer();
      zip.file(file, jpg);
      detailHtmlImgs.push(file);
      fileCount++;
    }
  }

  // 导出时随包附带《全套策划与分阶段生图提示词.md》便于团队复盘归档
  try {
    const compiled = compileDetailPrompts(
      {
        ...params.project,
        mode: (params.project as unknown as Record<string, unknown>).mode || "autonomous",
        outputTypes: (params.project as unknown as Record<string, unknown>).outputTypes || ["detail_page"],
      },
      undefined,
    );
    zip.file("editorial-prompts.md", buildEditorialMarkdownPack(params.project, compiled));
    fileCount++;
  } catch {
    // 导出图片包时若个别模型配置缺失不阻断图片下载
  }

  zip.file(
    "layers.json",
    JSON.stringify(
      {
        projectId: params.project.id,
        name: params.project.name,
        platform: params.platform,
        platformLabel: spec.label,
        exportedAt: new Date().toISOString(),
        renderMode: params.project.renderMode || "layered",
        screenGapPx,
        screenGapColor: resolvedGapColor,
        product: params.project.product || {},
        modules: params.project.modules.map((m) => ({
          id: m.id,
          name: m.name,
          type: m.type,
          enabled: m.enabled !== false,
          content: m.content || {},
          overlay: m.overlay || {},
        })),
      },
      null,
      2,
    ),
  );
  fileCount++;

  const previewHtml = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>${escapeXml(params.project.name)} · ${escapeXml(spec.label)}预览</title>
<style>
  body { margin: 0; background: #141416; color: #f4f4f5; font-family: ${FONT_STACK}; display: flex; flex-direction: column; align-items: center; padding: 24px 12px; }
  header { width: 100%; max-width: 420px; margin-bottom: 12px; font-size: 13px; color: #a1a1aa; display: flex; justify-content: space-between; }
  main { width: 100%; max-width: 420px; background: ${escapeXml(resolvedGapColor)}; border-radius: 14px; overflow: hidden; box-shadow: 0 24px 48px rgba(0,0,0,0.45); }
  img { display: block; width: 100%; height: auto; }
</style>
</head>
<body>
<header><span>${escapeXml(params.project.name)}</span><span>${escapeXml(spec.label)}</span></header>
<main>${detailHtmlImgs.map((src) => `<img src="${escapeXml(src)}" alt="" />`).join("\n")}</main>
</body>
</html>`;
  zip.file("preview.html", previewHtml);
  fileCount++;

  const safeSlug =
    params.project.name
      .replace(/[^\w\u4e00-\u9fff-]+/g, "_")
      .replace(/^_+|_+$/g, "")
      .slice(0, 40) || "detail";
  const buffer = await zip.generateAsync({
    type: "nodebuffer",
    compression: "DEFLATE",
    compressionOptions: { level: 6 },
  });
  return {
    buffer,
    fileName: `xuti-detail-${safeSlug}-${params.platform}.zip`,
    fileCount,
  };
}

function latestDoneAssetForModule(
  project: DetailProjectLike,
  moduleId: string,
): string | undefined {
  const jobs = (project.jobs || [])
    .filter(
      (job) =>
        job.moduleId === moduleId &&
        job.status === "done" &&
        Boolean(job.outputAssetId),
    )
    .sort((a, b) =>
      String(b.completedAt || b.createdAt || "").localeCompare(
        String(a.completedAt || a.createdAt || ""),
      ),
    );
  return jobs[0]?.outputAssetId;
}

/** 按优先级解析当前项目归属于该用户的人脸锁死基准资产 ID */
function resolveProjectFaceAnchorAssetId(
  project: DetailProjectLike,
  store: Studio["store"],
  userId: string,
): string | undefined {
  const editorial = (project as Record<string, any>).editorialConfig;
  const linkedChar = (project as Record<string, any>).linkedLibraries?.character;
  const candidates = [
    editorial?.faceAnchorCropAssetId,
    editorial?.faceAnchorAssetId,
    linkedChar?.faceAssetId,
    ...(Array.isArray(project.assets?.person) ? project.assets.person : []),
  ];
  for (const id of candidates) {
    if (typeof id === "string" && id && store.data.assets?.[id]?.ownerId === userId) {
      return id;
    }
  }
  return undefined;
}

const faceLockRepairSchema = z
  .object({
    moduleId: z.string().min(1).max(64).optional(),
    moduleIds: z.array(z.string().min(1).max(64)).min(1).max(24).optional(),
    sourceAssetId: z.string().min(1).max(80).optional(),
    enhance: z.boolean().optional(),
  })
  .strict();

const applyFaceLockSchema = z
  .object({
    moduleId: z.string().min(1).max(64),
    imageBase64: z.string().min(32),
    beforeScore: z.number().min(0).max(100).optional(),
    afterScore: z.number().min(0).max(100).optional(),
    beforeCosine: z.number().min(-1).max(1).nullable().optional(),
    afterCosine: z.number().min(-1).max(1).nullable().optional(),
    provider: z.string().max(64).optional(),
    durationMs: z.number().min(0).max(600000).optional(),
    enhanced: z.boolean().optional(),
  })
  .strict();

/** 将 0 Token 物理锁脸新底图落盘为新版本资产，不覆盖历史抽卡记录 */
async function commitFaceLockedModuleAsset(params: {
  studio: Studio;
  user: { id: string };
  project: DetailProjectLike;
  projectId: string;
  mod: DetailModuleInput;
  repairedBuffer: Buffer;
  sourceLabel: string;
  meta: {
    beforeScore?: number;
    afterScore?: number;
    beforeCosine?: number | null;
    afterCosine?: number | null;
    provider?: string;
    durationMs?: number;
    enhanced?: boolean;
  };
}): Promise<{ assetId: string; composedAssetId?: string }> {
  const { studio, user, project, projectId, mod, repairedBuffer, sourceLabel, meta } = params;
  const stored = await studio.store.putAsset({
    buffer: repairedBuffer,
    name: `${mod.id}-face-locked.png`,
    kind: "output",
    mime: "image/png",
    ownerId: user.id,
    projectId,
    source: sourceLabel,
  });

  // 若模块已有分层排版成品或属于分层模式且非纯数据卡，使用新底图自动重渲染成品图
  let nextComposedAssetId: string | undefined;
  if (!PURE_DATA_TYPES.has(mod.type) && mod.type !== "parse_sheet" && mod.composedAssetId) {
    try {
      const modWithNewBase: DetailModuleInput = {
        ...mod,
        selectedAssetId: stored.path,
        overlay: mod.overlay ? { ...mod.overlay, cleanBaseAssetId: undefined } : undefined,
      };
      const rendered = await composeDetailModuleImage({
        module: modWithNewBase,
        project,
        baseImage: repairedBuffer,
        readAssetBuffer: async (assetId) => {
          if (studio.store.data.assets[assetId]?.ownerId !== user.id) return undefined;
          const loaded = await studio.store.readAsset(assetId).catch(() => undefined);
          return loaded?.buffer;
        },
      });
      const composedStored = await studio.store.putAsset({
        buffer: rendered.buffer,
        name: `${mod.id}-layered.png`,
        kind: "output",
        mime: "image/png",
        ownerId: user.id,
        projectId,
        source: "detail-composed",
      });
      nextComposedAssetId = composedStored.path;
    } catch {
      nextComposedAssetId = undefined;
    }
  }

  const nowIso = new Date().toISOString();
  const jobId = randomUUID();
  await studio.store.mutate((data: Record<string, any>) => {
    const saved = data.detailProjects?.[projectId];
    if (!saved) return;
    const prevJobs = Array.isArray(saved.jobs) ? saved.jobs : [];
    const nextVersion =
      prevJobs.filter((j: { moduleId?: string }) => j.moduleId === mod.id).length + 1;
    const jobRecord = {
      id: jobId,
      projectId,
      ownerId: user.id,
      moduleId: mod.id,
      moduleName: mod.name,
      outputType: isMainModule(mod) ? "main_image" : "detail_page",
      status: "done",
      version: nextVersion,
      outputAssetId: stored.path,
      imageModelId: meta.provider || "0-token-onnx-face-lock",
      faceLockMeta: meta,
      createdAt: nowIso,
      completedAt: nowIso,
    };
    saved.jobs = [...prevJobs, jobRecord];
    data.detailJobs = data.detailJobs || {};
    data.detailJobs[jobId] = jobRecord;
    saved.modules = (saved.modules as DetailModuleInput[]).map((item) => {
      if (item.id !== mod.id) return item;
      const updated: DetailModuleInput = {
        ...item,
        selectedAssetId: stored.path,
      };
      if (nextComposedAssetId) {
        updated.composedAssetId = nextComposedAssetId;
      } else if (item.composedAssetId) {
        // 清理过期旧底图排版引用，确保界面立即呈现修复后的人脸
        delete updated.composedAssetId;
      }
      if (updated.overlay?.cleanBaseAssetId) {
        updated.overlay = { ...updated.overlay, cleanBaseAssetId: undefined };
      }
      return updated;
    });
    saved.updatedAt = nowIso;
    saved.version = Number(saved.version || 0) + 1;
  });

  return { assetId: stored.path, composedAssetId: nextComposedAssetId };
}

/** 拦截处理电商详情页商业增强接口，其余路径返回 false 交由原引擎处理 */
export async function handleDetailCommerce(
  studio: Studio,
  actor: Actor,
  suffix: string,
  req: Request,
  res: Response,
  readJson: () => Promise<unknown>,
): Promise<boolean> {
  if (suffix === "/detail-projects/archive-products" && req.method === "GET") {
    if (!actor.permissions.includes("product.read")) {
      res.status(403).json({ error: "当前账号没有商品档案查看权限" });
      return true;
    }
    const q = String(req.query.q || "").trim().slice(0, 60);
    const items = await findCommerceProducts(actor, q);
    res.json(
      items
        .filter((item): item is NonNullable<typeof item> => item !== null)
        .map((item) => ({
          id: item.id,
          styleNo: item.styleNo,
          name: item.name,
          standardColors: item.standardColors,
          colorSource: item.colorSource,
          colors: item.facts.colors || "",
          material: item.facts.material || "",
          sellingPoints: item.facts.sellingPoints || "",
          images: item.images.map((img) => ({
            id: img.id,
            color: img.color,
            url: `/api/v1/aigc/commerce-video/products/${item.id}/images/${encodeURIComponent(img.id)}`,
          })),
        })),
    );
    return true;
  }

  if (suffix === "/detail-projects/libraries" && req.method === "GET") {
    const q = String(req.query.q || "").trim().slice(0, 60);
    const qLower = q.toLowerCase();
    const user = {
      id: actor.id,
      username: actor.username,
      displayName: actor.displayName,
      role: actor.permissions.includes("aigc.manage") ? "super_admin" : "operator",
    };

    const matchText = (...values: Array<string | string[] | undefined>) => {
      if (!qLower) return true;
      return values.some((value) =>
        Array.isArray(value)
          ? value.some((item) => item.toLowerCase().includes(qLower))
          : String(value || "").toLowerCase().includes(qLower),
      );
    };

    const [characters, allCreativeAssets, knowledgePayload] = await Promise.all([
      listDigitalHumanCharacters(actor)
        .then((list) =>
          list
            .filter((ch) => matchText(ch.name, ch.persona, ch.voiceName))
            .map((ch) => {
              const views = (["face", "front", "side", "back"] as const)
                .map((slot) => {
                  const assetId =
                    slot === "face"
                      ? ch.faceAssetId
                      : slot === "front"
                        ? ch.frontAssetId
                        : slot === "side"
                          ? ch.sideAssetId
                          : ch.backAssetId;
                  if (
                    !assetId ||
                    studio.store.data.assets[assetId]?.ownerId !== actor.id
                  ) {
                    return null;
                  }
                  return {
                    slot,
                    label: VIEW_SLOT_LABELS[slot],
                    assetId,
                    url: previewAssetUrl(assetId)!,
                  };
                })
                .filter((v): v is NonNullable<typeof v> => v !== null);
              return {
                id: ch.id,
                name: ch.name,
                persona: ch.persona,
                authorized: ch.authorized,
                voiceName: ch.voiceName,
                views,
              };
            }),
        )
        .catch(() => []),
      listCreativeAssets(actor).catch(() => []),
      (async () => {
        if (!canUsePersonalAssistant(actor)) {
          return { available: false, notes: [] };
        }
        try {
          const matchSql = q
            ? `AND (position(lower($2) in lower(n.title))>0
                OR position(lower($2) in lower(n.category))>0
                OR EXISTS (SELECT 1 FROM unnest(n.tags) t WHERE position(lower($2) in lower(t))>0)
                OR position(lower($2) in lower(r.content))>0)`
            : "";
          // 严格仅返回本人自有笔记，严禁读取 assistant_knowledge_user_grants 保密授权笔记
          const list = await rows(
            db,
            `SELECT n.id, n.title, n.category, n.tags, n.version, n.updated_at, r.content
             FROM public.assistant_knowledge_notes n
             JOIN public.assistant_knowledge_revisions r
               ON (r.user_id, r.note_id, r.version) = (n.user_id, n.id, n.version)
             WHERE n.user_id = $1::bigint ${matchSql}
             ORDER BY n.updated_at DESC, n.id
             LIMIT 50`,
            actor.id,
            ...(q ? [q] : []),
          );
          return {
            available: true,
            notes: list.map((row) => ({
              id: String(row.id),
              title: String(row.title),
              category: String(row.category || "未分类"),
              tags: Array.isArray(row.tags)
                ? row.tags.filter((t): t is string => typeof t === "string" && t.trim().length > 0)
                : [],
              version: Number(row.version || 1),
              updatedAt: new Date(row.updated_at).toISOString(),
              excerpt: stripMarkdownInline(String(row.content || "")).slice(0, 160),
            })),
          };
        } catch {
          return { available: false, notes: [] };
        }
      })(),
    ]);

    const formatCreative = (asset: (typeof allCreativeAssets)[number]) => ({
      id: asset.id,
      kind: asset.kind,
      name: asset.name,
      description: asset.description,
      tags: asset.tags,
      hasImage: Boolean(
        asset.imageAssetId &&
          studio.store.data.assets[asset.imageAssetId]?.ownerId === actor.id,
      ),
      previewUrl:
        asset.imageAssetId &&
        studio.store.data.assets[asset.imageAssetId]?.ownerId === actor.id
          ? previewAssetUrl(asset.imageAssetId)
          : undefined,
    });
    const matchedAssets = allCreativeAssets.filter((asset) =>
      matchText(asset.name, asset.description, asset.tags),
    );
    const scenes = matchedAssets.filter((a) => a.kind === "scene").map(formatCreative);
    const garments = matchedAssets.filter((a) => a.kind === "garment").map(formatCreative);
    const props = matchedAssets.filter((a) => a.kind === "prop").map(formatCreative);

    const rawGroups = listDetailAssetGroups(studio.store, user) as Array<
      Record<string, unknown>
    >;
    const assetGroups = rawGroups
      .filter((group) => matchText(String(group.name || "")))
      .map((group) => {
        const images = Array.isArray(group.images)
          ? (group.images as Array<{ path?: string }>)
          : [];
        const docs = Array.isArray(group.documents) ? group.documents : [];
        const info = (group.information || {}) as Record<string, unknown>;
        const summary = [
          String(info.tone || ""),
          String(info.intro || ""),
          String(info.notes || ""),
          String(info.identityNotes || ""),
          String(info.material || ""),
        ]
          .find((s) => s.trim().length > 0)
          ?.trim()
          .slice(0, 80);
        return {
          id: String(group.id),
          kind: String(group.kind),
          name: String(group.name || "未命名资产组"),
          origin: group.origin === "personal" ? "personal" : "detail",
          revision: String(group.revision || ""),
          updatedAt: String(group.updatedAt || ""),
          imageCount: images.length,
          coverUrl: previewAssetUrl(images[0]?.path),
          documentCount: docs.length,
          summary: summary || "",
        };
      });

    res.json({
      characters,
      scenes,
      garments,
      props,
      knowledgeAvailable: knowledgePayload.available,
      knowledgeNotes: knowledgePayload.notes,
      assetGroups,
    });
    return true;
  }

  if (suffix === "/detail-projects/default-preset" && req.method === "GET") {
    const storeData = studio.store.data as Record<string, any>;
    const preset = storeData.detailUserDefaults?.[actor.id];
    if (!preset) {
      res.json({ preset: null });
      return true;
    }
    const validIds = (ids: unknown) =>
      Array.isArray(ids)
        ? ids.filter((id): id is string => typeof id === "string" && storeData.assets?.[id]?.ownerId === actor.id)
        : [];
    const brandIds = validIds(preset.assets?.brand);
    const personIds = validIds(preset.assets?.person);
    const sceneIds = validIds(preset.assets?.scene);
    res.json({
      preset: {
        ...preset,
        assets: { brand: brandIds, person: personIds, scene: sceneIds },
        counts: { brand: brandIds.length, person: personIds.length, scene: sceneIds.length },
      },
    });
    return true;
  }

  if (suffix === "/detail-projects/default-preset" && req.method === "PUT") {
    const body = parse(
      z.object({ projectId: z.string().min(1).max(120) }).strict(),
      await readJson(),
    );
    const user = {
      id: actor.id,
      username: actor.username,
      displayName: actor.displayName,
      role: actor.permissions.includes("aigc.manage") ? "super_admin" : "operator",
    };
    const sourceProject = getDetailProject(studio.store, user, body.projectId) as DetailProjectLike;
    const savedPreset = await studio.store.mutate((data: Record<string, any>) => {
      data.detailUserDefaults ||= {};
      const ownIds = (ids: unknown) =>
        Array.isArray(ids)
          ? ids.filter((id): id is string => typeof id === "string" && data.assets?.[id]?.ownerId === actor.id).slice(0, 12)
          : [];
      const next = {
        savedAt: new Date().toISOString(),
        platformPreset: sourceProject.platformPreset || "taobao",
        outputRatios: sourceProject.outputRatios,
        renderMode: sourceProject.renderMode || "direct",
        productionMode: sourceProject.productionMode || "flatlay_ai",
        brand: sourceProject.brand || {},
        person: (sourceProject as unknown as Record<string, unknown>).person || {},
        personFit: sourceProject.personFit || {},
        scene: (sourceProject as unknown as Record<string, unknown>).scene || {},
        editorialConfig: sourceProject.editorialConfig
          ? {
              ...sourceProject.editorialConfig,
              // 不继承具体款的光影基准图与人脸成图基准，避免跨款串图污染
              styleAnchorAssetId: undefined,
              faceAnchorAssetId: undefined,
              faceAnchorCropAssetId: undefined,
            }
          : undefined,
        assets: {
          brand: ownIds(sourceProject.assets?.brand),
          person: ownIds(sourceProject.assets?.person),
          scene: ownIds(sourceProject.assets?.scene),
        },
        ...(sourceProject.linkedLibraries?.character
          ? { linkedLibraries: { character: sourceProject.linkedLibraries.character } }
          : {}),
      };
      data.detailUserDefaults[actor.id] = next;
      return next;
    });
    res.json({
      preset: {
        ...savedPreset,
        counts: {
          brand: savedPreset.assets.brand.length,
          person: savedPreset.assets.person.length,
          scene: savedPreset.assets.scene.length,
        },
      },
    });
    return true;
  }

  if (suffix === "/detail-projects/batch-create" && req.method === "POST") {
    if (!actor.permissions.includes("product.read")) {
      fail("FORBIDDEN", "当前账号没有商品档案查看权限", 403);
    }
    const input = parse(
      z
        .object({
          productIds: z.array(z.string().regex(/^\d{1,20}$/)).min(1).max(10),
          templateProjectId: z.string().min(1).max(120).optional(),
        })
        .strict(),
      await readJson(),
    );
    const user = {
      id: actor.id,
      username: actor.username,
      displayName: actor.displayName,
      role: actor.permissions.includes("aigc.manage") ? "super_admin" : "operator",
    };
    const storeData = studio.store.data as Record<string, any>;
    const templateProj = input.templateProjectId
      ? (getDetailProject(studio.store, user, input.templateProjectId) as DetailProjectLike)
      : storeData.detailUserDefaults?.[actor.id];
    const created: Array<{ id: string; name: string; styleNo: string; moduleCount: number }> = [];
    for (const productId of input.productIds) {
      try {
        const product = await commerceProduct(actor, productId);
        const chosen = product.images.slice(0, 6);
        if (!chosen.length) continue;
        const importedIds: string[] = [];
        for (const photo of chosen) {
          const file = await commerceProductImage(photo.source, product.tableId);
          const ext = file.type === "image/png" ? "png" : file.type === "image/webp" ? "webp" : "jpg";
          const savedImg = await studio.store.putAsset({
            buffer: file.content,
            name: `${product.styleNo}-${photo.id}.${ext}`,
            kind: "product",
            mime: file.type,
            ownerId: user.id,
            source: "product-archive",
          });
          importedIds.push(savedImg.path);
        }
        const copyRefBucket = async (ids: unknown) => {
          const out: string[] = [];
          const map = new Map<string, string>();
          for (const rawId of Array.isArray(ids) ? ids : []) {
            if (typeof rawId !== "string" || storeData.assets?.[rawId]?.ownerId !== actor.id) continue;
            const copy = await studio.store.copyAsset(rawId, { source: "upload", ownerId: user.id });
            out.push(copy.path);
            map.set(rawId, copy.path);
          }
          return { out: out.slice(0, 10), map };
        };
        const [brandRes, personRes, sceneRes] = await Promise.all([
          copyRefBucket(templateProj?.assets?.brand),
          copyRefBucket(templateProj?.assets?.person),
          copyRefBucket(templateProj?.assets?.scene),
        ]);
        const brandCopy = brandRes.out;
        const personCopy = personRes.out;
        const sceneCopy = sceneRes.out;
        const tplChar = templateProj?.linkedLibraries?.character;
        const remappedFaceId =
          (tplChar?.faceAssetId && personRes.map.get(tplChar.faceAssetId)) || personCopy[0];
        const remappedViewIds = Array.isArray(tplChar?.viewAssetIds)
          ? tplChar.viewAssetIds
              .map((id: string) => personRes.map.get(id))
              .filter((id: string | undefined): id is string => Boolean(id))
          : personCopy;
        const nextLinkedLibraries =
          tplChar && personCopy.length
            ? {
                character: {
                  id: tplChar.id,
                  name: tplChar.name,
                  ...(remappedFaceId ? { faceAssetId: remappedFaceId } : {}),
                  viewAssetIds: remappedViewIds,
                  lockedFace: tplChar.lockedFace !== false,
                },
              }
            : undefined;
        const sellingPoints = String(product.facts.sellingPoints || "")
          .split(/[\n；;]+/)
          .map((s) => s.trim())
          .filter(Boolean)
          .slice(0, 12);
        const colors = String(product.facts.colors || "").trim();
        const material = String(product.facts.material || "").trim();
        const draftPayload: Record<string, any> = {
          name: `${product.name || product.styleNo} · 详情页`.slice(0, 100),
          mode: "autonomous",
          productionMode: templateProj?.productionMode || "flatlay_ai",
          renderMode: templateProj?.renderMode || "direct",
          platformPreset: templateProj?.platformPreset || "taobao",
          outputTypes: ["detail_page", "main_image"],
          outputRatios: templateProj?.outputRatios || { parse_sheet: "16:9", detail_page: "9:16", main_image: "1:1" },
          mainImageCount: 5,
          brand: templateProj?.brand || {},
          person: templateProj?.person || {},
          personFit: templateProj?.personFit || {},
          scene: templateProj?.scene || { name: "", preset: "智能适配", notes: "" },
          editorialConfig: templateProj?.editorialConfig
            ? {
                ...templateProj.editorialConfig,
                styleAnchorAssetId: undefined,
                faceAnchorAssetId: undefined,
                faceAnchorCropAssetId: undefined,
              }
            : { productCategory: "apparel", visualStylePreset: "morandi_orient", includeParseSheet: true, compactLuxury: true, modelShotCount: 4 },
          productArchive: { productId: product.id, styleNo: product.styleNo },
          product: {
            name: product.name || product.styleNo,
            category: "",
            primaryColor: colors,
            material,
            sellingPoints,
            truthFields: [
              { name: "款号", value: product.styleNo },
              ...(colors ? [{ name: "颜色", value: colors }] : []),
              ...(material ? [{ name: "面料成分", value: material }] : []),
            ],
          },
          flatlayAssets: { front: importedIds, back: [], side: [], detail: [] },
          assets: { brand: brandCopy, person: personCopy, product: importedIds, scene: sceneCopy, templates: [] },
          ...(nextLinkedLibraries ? { linkedLibraries: nextLinkedLibraries } : {}),
          modules: [],
        };
        const savedProj = await saveDetailProject(studio.store, user, draftPayload);
        const plan = planDetailProject(savedProj, detailRules(studio.store.data), listDetailFrameworks(studio.store, user));
        await studio.store.mutate((data: Record<string, any>) => {
          data.detailProjects[savedProj.id].modules = plan.modules;
        });
        created.push({
          id: savedProj.id,
          name: savedProj.name,
          styleNo: product.styleNo,
          moduleCount: plan.modules.length,
        });
      } catch {
        // 单款缺少图片或读取失败时跳过其余款正常批量创建
      }
    }
    if (!created.length) {
      fail("BATCH_CREATE_EMPTY", "所选款号均暂无可用实拍图，无法创建详情页项目", 422);
    }
    res.status(201).json({ created });
    return true;
  }

  const match =
    /^\/detail-projects\/([^/]+)\/(import-product|import-library|sync-to-vault|compose|export-zip|export-psd|qa|editorial-pack|apply-default-preset|vision-autofill|knowledge-enhance|extract-elements|split-layers|lock-face-anchor|face-lock-repair|apply-face-lock)$/.exec(
      suffix,
    );
  if (!match) return false;
  const projectId = decodeURIComponent(match[1]);
  const action = match[2];
  const user = {
    id: actor.id,
    username: actor.username,
    displayName: actor.displayName,
    role: actor.permissions.includes("aigc.manage") ? "super_admin" : "operator",
  };
  const project = getDetailProject(studio.store, user, projectId) as DetailProjectLike;

  if (action === "lock-face-anchor" && req.method === "POST") {
    const input = parse(
      z
        .object({
          assetId: z.string().trim().min(1).max(80).nullable(),
          extractFaceCrop: z.boolean().optional(),
        })
        .strict(),
      await readJson(),
    );
    if (input.assetId === null) {
      await studio.store.mutate((data: Record<string, any>) => {
        const saved = data.detailProjects[projectId];
        if (!saved) return;
        const cfg = { ...(saved.editorialConfig || {}) };
        delete cfg.faceAnchorAssetId;
        delete cfg.faceAnchorCropAssetId;
        saved.editorialConfig = cfg;
        saved.updatedAt = new Date().toISOString();
        saved.version = Number(saved.version || 0) + 1;
      });
      res.json({
        project: getDetailProject(studio.store, user, projectId),
        faceAnchorAssetId: null,
        faceAnchorCropAssetId: null,
        cropped: false,
        notice: "已取消人脸锁死基准",
      });
      return true;
    }

    const meta = studio.store.data.assets?.[input.assetId];
    if (!meta || meta.ownerId !== user.id || !String(meta.mime || "").startsWith("image/")) {
      fail("ASSET_NOT_FOUND", "图片不存在或不属于当前账号", 404);
    }

    let croppedAssetId: string | undefined;
    let notice = "已锁定此模特人脸为全套基准";
    if (input.extractFaceCrop !== false) {
      const read = await studio.store.readAsset(input.assetId);
      if (read?.buffer?.length) {
        const extracted = await extractHeadshotFaceCrop(read.buffer);
        if (extracted.croppedBuffer?.length) {
          const savedCrop = await studio.store.putAsset({
            buffer: extracted.croppedBuffer,
            name: "face-anchor-crop.jpg",
            kind: "model",
            mime: "image/jpeg",
            ownerId: user.id,
            projectId,
            source: "detail-face-anchor",
          });
          croppedAssetId = savedCrop.path;
          notice = "已锁定此模特人脸为全套基准（已自动提取高清头肩特写锚点）";
        } else if (extracted.reason) {
          notice = `已锁定此模特人脸为全套基准（${extracted.reason}）`;
        }
      }
    }

    await studio.store.mutate((data: Record<string, any>) => {
      const saved = data.detailProjects[projectId];
      if (!saved) return;
      const cfg = { ...(saved.editorialConfig || {}), faceAnchorAssetId: input.assetId };
      if (croppedAssetId) cfg.faceAnchorCropAssetId = croppedAssetId;
      else delete cfg.faceAnchorCropAssetId;
      saved.editorialConfig = cfg;
      saved.updatedAt = new Date().toISOString();
      saved.version = Number(saved.version || 0) + 1;
    });

    res.json({
      project: getDetailProject(studio.store, user, projectId),
      faceAnchorAssetId: input.assetId,
      faceAnchorCropAssetId: croppedAssetId || null,
      cropped: Boolean(croppedAssetId),
      notice,
    });
    return true;
  }

  if (action === "face-lock-repair" && req.method === "POST") {
    const input = parse(faceLockRepairSchema, await readJson());
    const explicitSource =
      input.sourceAssetId && studio.store.data.assets?.[input.sourceAssetId]?.ownerId === user.id
        ? input.sourceAssetId
        : undefined;
    const sourceId = explicitSource || resolveProjectFaceAnchorAssetId(project, studio.store, user.id);
    if (!sourceId) {
      fail("FACE_ANCHOR_REQUIRED", "请先点击「锁定此人脸」或上传固定模特图作为锁脸基准", 422);
    }
    const sourceRead = await studio.store.readAsset(sourceId);
    if (!sourceRead?.buffer?.length) {
      fail("FACE_ANCHOR_MISSING", "基准人脸图片读取失败，请重新锁定基准人脸", 422);
    }

    const wantedIds = input.moduleIds?.length
      ? input.moduleIds
      : input.moduleId
        ? [input.moduleId]
        : [];
    if (!wantedIds.length) {
      fail("MODULE_REQUIRED", "请指定需要执行 0 Token 物理锁脸的分镜", 422);
    }
    const wantedSet = new Set(wantedIds);
    const targets = (project.modules || []).filter(
      (m) => wantedSet.has(m.id) && !PURE_DATA_TYPES.has(m.type) && m.type !== "parse_sheet",
    );
    if (!targets.length) {
      fail("NOT_FOUND", "未找到可执行物理锁脸的人像分镜", 404);
    }

    const repaired: Array<{
      moduleId: string;
      assetId: string;
      beforeScore: number;
      afterScore: number;
      beforeCosine: number | null;
      afterCosine: number | null;
      enhanced: boolean;
      provider: string;
      durationMs: number;
    }> = [];
    const skipped: Array<{ moduleId: string; reason: string }> = [];

    for (const mod of targets) {
      const selectedId =
        mod.selectedAssetId && studio.store.data.assets[mod.selectedAssetId]?.ownerId === user.id
          ? mod.selectedAssetId
          : undefined;
      const targetId = selectedId || latestDoneAssetForModule(project, mod.id);
      if (!targetId || studio.store.data.assets[targetId]?.ownerId !== user.id) {
        skipped.push({ moduleId: mod.id, reason: "当前分镜尚无底图" });
        continue;
      }
      const targetRead = await studio.store.readAsset(targetId);
      if (!targetRead?.buffer?.length) {
        skipped.push({ moduleId: mod.id, reason: "底图读取失败" });
        continue;
      }
      try {
        const result = await swapFacePhysical(sourceRead.buffer, targetRead.buffer, {
          enhance: input.enhance !== false,
        });
        const committed = await commitFaceLockedModuleAsset({
          studio,
          user,
          project,
          projectId,
          mod,
          repairedBuffer: result.buffer,
          sourceLabel: "detail-face-lock-cloud",
          meta: {
            beforeScore: result.beforeScore,
            afterScore: result.afterScore,
            beforeCosine: result.beforeCosine,
            afterCosine: result.afterCosine,
            provider: result.provider,
            durationMs: result.durationMs,
            enhanced: result.enhanced,
          },
        });
        repaired.push({
          moduleId: mod.id,
          assetId: committed.assetId,
          beforeScore: result.beforeScore,
          afterScore: result.afterScore,
          beforeCosine: result.beforeCosine,
          afterCosine: result.afterCosine,
          enhanced: result.enhanced,
          provider: result.provider,
          durationMs: result.durationMs,
        });
      } catch (err) {
        skipped.push({
          moduleId: mod.id,
          reason: err instanceof Error ? err.message : "物理锁脸执行失败",
        });
      }
    }

    if (!repaired.length) {
      fail(
        "FACE_LOCK_FAILED",
        skipped[0]?.reason || "未完成任何分镜的物理锁脸，请确认图片中包含清晰正侧脸",
        422,
      );
    }

    res.json({
      project: getDetailProject(studio.store, user, projectId),
      repaired,
      skipped,
    });
    return true;
  }

  if (action === "apply-face-lock" && req.method === "POST") {
    const input = parse(applyFaceLockSchema, await readJson());
    const mod = (project.modules || []).find((m) => m.id === input.moduleId);
    if (!mod) {
      fail("NOT_FOUND", "未找到对应的详情页分镜模块", 404);
    }
    const rawBase64 = input.imageBase64.replace(/^data:image\/[a-zA-Z0-9+.-]+;base64,/, "").trim();
    const decoded = Buffer.from(rawBase64, "base64");
    if (!decoded.length || decoded.byteLength > 25 * 1024 * 1024) {
      fail("INVALID_IMAGE", "回传的修脸图片为空或超过 25 MB 上限", 422);
    }
    let normalizedPng: Buffer;
    try {
      const meta = await sharp(decoded, { limitInputPixels: 64_000_000 }).metadata();
      if (!meta.width || !meta.height) {
        throw new Error("missing dimensions");
      }
      normalizedPng = await sharp(decoded, { limitInputPixels: 64_000_000 })
        .png({ compressionLevel: 6 })
        .toBuffer();
    } catch {
      fail("INVALID_IMAGE", "回传的修脸文件不是有效图片", 422);
    }
    const committed = await commitFaceLockedModuleAsset({
      studio,
      user,
      project,
      projectId,
      mod,
      repairedBuffer: normalizedPng,
      sourceLabel: "detail-face-lock-desktop",
      meta: {
        beforeScore: input.beforeScore,
        afterScore: input.afterScore,
        beforeCosine: input.beforeCosine,
        afterCosine: input.afterCosine,
        provider: input.provider || "DirectML GPU",
        durationMs: input.durationMs,
        enhanced: input.enhanced,
      },
    });
    res.json({
      project: getDetailProject(studio.store, user, projectId),
      moduleId: mod.id,
      assetId: committed.assetId,
      beforeScore: input.beforeScore ?? null,
      afterScore: input.afterScore ?? null,
      provider: input.provider || "DirectML GPU",
    });
    return true;
  }

  if (action === "knowledge-enhance" && req.method === "POST") {
    const input = parse(detailKnowledgeEnhanceSchema, await readJson());
    const kbQuery = [
      project.name,
      project.brand?.name || "",
      project.brand?.tone || "",
      project.product?.name || "",
      project.product?.category || "",
      project.product?.material || "",
      project.product?.primaryColor || "",
      (project.product?.sellingPoints || []).join(" "),
      input.focusInstruction,
    ]
      .filter(Boolean)
      .join(" ");
    const kb = await resolveAigcKnowledgeContext(actor, {
      domain: "detail",
      query: kbQuery,
      enabled: input.knowledgeEnabled,
      pinnedNoteIds: input.knowledgeNoteIds,
      limit: 6,
    });
    const enabledModules = (project.modules || []).filter((m) => m.enabled !== false);
    const systemPrompt = [
      "你是顶尖电商服装详情页创意总监与品牌视觉文案专家。",
      "请结合商品真实资料、当前模块列表与公司知识库规范，输出整套高转化且严禁违反广告法极限词（严禁最/第一/顶级/100%绝对化表述）的详情页增强策划。",
      '严格输出合法 JSON：{"summary":"一句话策划亮点","brandTone":"品牌视觉调性(<=80字)","brandIntro":"品牌简介(<=200字)","sellingPoints":["核心卖点短句1(<=14字)","卖点短句2(<=14字)"],"recommendedTheme":"morandi_orient|editorial_light|editorial_dark|minimal_luxury|promo_bold","visualGuideline":"用于AI底图生成的统一光影构图配色守则(<=500字，严禁抄录保密笔记原文)","moduleUpdates":[{"moduleId":"对应模块ID","headline":"主标题(<=12字)","subheadline":"副标题(<=18字)","body":"正文卖点(<=36字)","badgeText":"角标(<=6字，可空)"}]}。',
      kb.promptBlock ? `\n${kb.promptBlock}` : "",
    ]
      .filter(Boolean)
      .join("\n");
    const userContent = JSON.stringify({
      项目名称: project.name,
      平台预设: project.platformPreset || "taobao",
      品牌现状: project.brand || {},
      商品资料: project.product || {},
      模块清单: enabledModules.map((m) => ({
        moduleId: m.id,
        name: m.name,
        type: m.type,
        headline: m.content?.headline || "",
        subheadline: m.content?.subheadline || "",
        body: m.content?.body || "",
      })),
      补充策划重点: input.focusInstruction || "突出高级品牌调性、真实面料价值与清晰转化引导",
    });

    const llm = await callAigcKnowledgeLlm(actor, {
      systemPrompt,
      userContent,
      jsonMode: true,
      complexityText: `${project.name} ${input.focusInstruction}`,
    });
    const raw = parseLooseJsonObject(llm.content);
    const validThemes: DetailOverlayTheme[] = [
      "morandi_orient",
      "editorial_light",
      "editorial_dark",
      "minimal_luxury",
      "promo_bold",
    ];
    const recommendedTheme = validThemes.includes(raw.recommendedTheme as DetailOverlayTheme)
      ? (raw.recommendedTheme as DetailOverlayTheme)
      : undefined;
    const visualGuideline = String(raw.visualGuideline || "").trim().slice(0, 600);
    const sellingPoints = Array.isArray(raw.sellingPoints)
      ? raw.sellingPoints
          .map((x) => String(x).trim().slice(0, 60))
          .filter(Boolean)
          .slice(0, 10)
      : [];
    const moduleUpdatesRaw = Array.isArray(raw.moduleUpdates) ? raw.moduleUpdates : [];
    const updateMap = new Map<
      string,
      { headline?: string; subheadline?: string; body?: string; badgeText?: string }
    >();
    for (const item of moduleUpdatesRaw) {
      if (!item || typeof item !== "object") continue;
      const obj = item as Record<string, unknown>;
      const moduleId = String(obj.moduleId || "").trim();
      if (!moduleId) continue;
      updateMap.set(moduleId, {
        ...(obj.headline ? { headline: String(obj.headline).trim().slice(0, 40) } : {}),
        ...(obj.subheadline ? { subheadline: String(obj.subheadline).trim().slice(0, 80) } : {}),
        ...(obj.body ? { body: String(obj.body).trim().slice(0, 260) } : {}),
        ...(typeof obj.badgeText === "string"
          ? { badgeText: obj.badgeText.trim().slice(0, 16) }
          : {}),
      });
    }

    if (input.applyToProject !== false) {
      await studio.store.mutate((data: Record<string, unknown>) => {
        const projects = data.detailProjects as Record<string, Record<string, unknown>>;
        const saved = projects[projectId];
        const prevBrand = { ...((saved.brand || {}) as Record<string, string>) };
        if (raw.brandTone) prevBrand.tone = String(raw.brandTone).trim().slice(0, 160);
        if (raw.brandIntro) prevBrand.intro = String(raw.brandIntro).trim().slice(0, 400);
        saved.brand = prevBrand;

        if (sellingPoints.length) {
          const prevProd = { ...((saved.product || {}) as Record<string, unknown>) };
          prevProd.sellingPoints = sellingPoints;
          saved.product = prevProd;
        }

        if (visualGuideline) {
          // 仅写入 AI 脱敏提炼后的视觉守则，严禁把保密笔记原文落盘至可导出的 assetDocuments
          const prevDocs = (saved.assetDocuments || {}) as Record<
            string,
            Array<{ name: string; text: string }>
          >;
          const docName = "[知识库AI策划] 视觉与转化守则";
          saved.assetDocuments = {
            ...prevDocs,
            brand: [
              { name: docName, text: visualGuideline },
              ...(prevDocs.brand || []).filter((d) => d.name !== docName),
            ].slice(0, 10),
          };
        }

        if (Array.isArray(saved.modules)) {
          saved.modules = (saved.modules as DetailModuleInput[]).map((mod) => {
            const patch = updateMap.get(mod.id);
            if (!patch && !recommendedTheme) return mod;
            return {
              ...mod,
              content: {
                ...(mod.content || {}),
                ...(patch?.headline ? { headline: patch.headline } : {}),
                ...(patch?.subheadline ? { subheadline: patch.subheadline } : {}),
                ...(patch?.body ? { body: patch.body } : {}),
              },
              overlay: {
                ...(mod.overlay || {}),
                ...(recommendedTheme ? { theme: recommendedTheme } : {}),
                ...(patch?.badgeText !== undefined ? { badgeText: patch.badgeText } : {}),
              },
            };
          });
        }

        saved.knowledgeConfig = {
          enabled: input.knowledgeEnabled,
          noteIds: input.knowledgeNoteIds,
          lastAppliedAt: new Date().toISOString(),
          lastHits: kb.hits,
        };
        saved.updatedAt = new Date().toISOString();
        saved.version = Number(saved.version || 0) + 1;
      });
    }

    res.json({
      project: getDetailProject(studio.store, user, projectId),
      knowledgeHits: kb.hits,
      confidentialHitCount: kb.confidentialHitCount,
      modelUsed: llm.modelUsed,
      recommendedTheme,
      summary: String(raw.summary || "已结合知识库完成详情页策划增强").slice(0, 220),
    });
    return true;
  }

  if (action === "import-library" && req.method === "POST") {
    const input = parse(importLibrarySchema, await readJson());

    if (input.source === "detail_group") {
      const updated = await useDetailAssetGroup(
        studio.store,
        user,
        input.groupId,
        projectId,
      );
      res.json({
        project: updated,
        summary: { groupId: input.groupId },
      });
      return true;
    }

    if (input.source === "character") {
      const found = await loadDigitalHumanCharactersByIds(actor, [input.characterId]);
      const character = found[0];
      if (!character) {
        fail("CHARACTER_NOT_FOUND", "找不到该数字人角色或无权访问", 404);
      }
      const order = input.slots?.length
        ? input.slots
        : (["face", "front", "side", "back"] as const);
      const sourceEntries: Array<{ slot: "face" | "front" | "side" | "back"; assetId: string }> = [];
      const seenSourceIds = new Set<string>();
      for (const slot of order) {
        const assetId =
          slot === "face"
            ? character.faceAssetId
            : slot === "front"
              ? character.frontAssetId
              : slot === "side"
                ? character.sideAssetId
                : character.backAssetId;
        if (
          assetId &&
          studio.store.data.assets[assetId]?.ownerId === actor.id &&
          !seenSourceIds.has(assetId)
        ) {
          seenSourceIds.add(assetId);
          sourceEntries.push({ slot, assetId });
        }
      }
      const copiedIds: string[] = [];
      let copiedFaceAssetId: string | undefined;
      for (const entry of sourceEntries) {
        const copy = await studio.store.copyAsset(entry.assetId, {
          projectId,
          source: "upload",
          ownerId: user.id,
        });
        copiedIds.push(copy.path);
        if (entry.slot === "face" && !copiedFaceAssetId) {
          copiedFaceAssetId = copy.path;
        }
      }
      if (!copiedFaceAssetId && copiedIds.length > 0) {
        copiedFaceAssetId = copiedIds[0];
      }

      let unlockedModules = 0;
      await studio.store.mutate((data: Record<string, unknown>) => {
        const projects = data.detailProjects as Record<string, Record<string, unknown>>;
        const saved = projects[projectId];
        const assets = saved.assets as Record<string, string[]>;
        const oldPersonIds = new Set(assets.person || []);
        const nextPersonAssets =
          input.mode === "append"
            ? [
                ...new Set([
                  ...(copiedFaceAssetId ? [copiedFaceAssetId] : []),
                  ...(assets.person || []).filter((id) => id !== copiedFaceAssetId),
                  ...copiedIds,
                ]),
              ].slice(0, 30)
            : [
                ...new Set([
                  ...(copiedFaceAssetId ? [copiedFaceAssetId] : []),
                  ...copiedIds,
                ]),
              ].slice(0, 30);
        if (input.mode === "replace" && Array.isArray(saved.modules)) {
          for (const mod of saved.modules as Array<Record<string, unknown>>) {
            const bindings = mod.asset_bindings as Record<string, string[]> | undefined;
            if (!bindings) continue;
            for (const [k, ids] of Object.entries(bindings)) {
              if (Array.isArray(ids)) {
                bindings[k] = ids.filter((id) => !oldPersonIds.has(id));
              }
            }
          }
        }
        assets.person = nextPersonAssets;
        const prevPerson = (saved.person || {}) as Record<string, unknown>;
        saved.person = {
          ...prevPerson,
          name: character.name,
          identityNotes: character.persona || String(prevPerson.identityNotes || ""),
        };
        const prevLinks = (saved.linkedLibraries || {}) as Record<string, unknown>;
        saved.linkedLibraries = {
          ...prevLinks,
          character: {
            id: character.id,
            name: character.name,
            ...(copiedFaceAssetId ? { faceAssetId: copiedFaceAssetId } : {}),
            viewAssetIds: copiedIds.slice(0, 4),
            lockedFace: true,
          },
        };
        if (nextPersonAssets.length > 0 && Array.isArray(saved.modules)) {
          for (const mod of saved.modules as Array<Record<string, unknown>>) {
            if (
              ["model", "styling", "fitting"].includes(String(mod.type)) &&
              mod.autoDisabled === true
            ) {
              mod.enabled = true;
              mod.autoDisabled = false;
              unlockedModules++;
            }
          }
        }
        saved.updatedAt = new Date().toISOString();
        saved.version = Number(saved.version || 0) + 1;
      });
      res.json({
        project: getDetailProject(studio.store, user, projectId),
        summary: {
          importedImages: copiedIds.length,
          characterName: character.name,
          unlockedModules,
          ...(copiedIds.length === 0
            ? { notice: "该角色暂未上传视图照片，已为您回填姓名与人设信息。" }
            : {}),
        },
      });
      return true;
    }

    if (input.source === "creative_asset") {
      const row = await one(
        db,
        `SELECT id, kind, name, description, tags, image_asset_id
         FROM public.aigc_creative_assets
         WHERE id=$1::uuid AND user_id=$2::bigint`,
        input.assetId,
        actor.id,
      );
      if (!row) {
        fail("CREATIVE_ASSET_NOT_FOUND", "找不到该创作资产或无权访问", 404);
      }
      const assetKind = String(row.kind) as "garment" | "prop" | "scene";
      const assetName = String(row.name || "");
      const description = String(row.description || "").trim();
      const tags = Array.isArray(row.tags)
        ? row.tags.filter((t): t is string => typeof t === "string" && t.trim().length > 0)
        : [];
      const sourceImageId = (row.image_asset_id as string) || undefined;
      let copiedId: string | undefined;
      if (
        sourceImageId &&
        studio.store.data.assets[sourceImageId]?.ownerId === actor.id
      ) {
        const copy = await studio.store.copyAsset(sourceImageId, {
          projectId,
          source: "upload",
          ownerId: user.id,
        });
        copiedId = copy.path;
      }
      const mode =
        input.mode || (input.targetKind === "scene" ? "replace" : "append");
      const tagsText = tags.length ? `标签：${tags.join("、")}` : "";
      const noteText = [description, tagsText].filter(Boolean).join("\n");

      await studio.store.mutate((data: Record<string, unknown>) => {
        const projects = data.detailProjects as Record<string, Record<string, unknown>>;
        const saved = projects[projectId];
        const assets = saved.assets as Record<string, string[]>;
        if (copiedId) {
          const prevIds = assets[input.targetKind] || [];
          if (mode === "replace" && Array.isArray(saved.modules)) {
            const oldSet = new Set(prevIds);
            for (const mod of saved.modules as Array<Record<string, unknown>>) {
              const bindings = mod.asset_bindings as Record<string, string[]> | undefined;
              if (!bindings) continue;
              for (const [k, ids] of Object.entries(bindings)) {
                if (Array.isArray(ids)) {
                  bindings[k] = ids.filter((id) => !oldSet.has(id));
                }
              }
            }
          }
          assets[input.targetKind] =
            mode === "replace"
              ? [copiedId]
              : [...new Set([...prevIds, copiedId])].slice(0, 30);
          if (input.targetKind === "product" && input.flatlaySlot) {
            const prevFlatlay = (saved.flatlayAssets || {
              front: [],
              back: [],
              side: [],
              detail: [],
            }) as Record<string, string[]>;
            const prevSlotIds = Array.isArray(prevFlatlay[input.flatlaySlot])
              ? prevFlatlay[input.flatlaySlot]
              : [];
            saved.flatlayAssets = {
              ...prevFlatlay,
              [input.flatlaySlot]:
                mode === "replace"
                  ? [copiedId]
                  : [...new Set([...prevSlotIds, copiedId])].slice(0, 15),
            };
          }
        }

        const prevDocs = (saved.assetDocuments || {}) as Record<
          string,
          Array<{ name: string; text: string }>
        >;
        if (input.targetKind === "scene") {
          const prevScene = (saved.scene || {}) as Record<string, unknown>;
          saved.scene = {
            ...prevScene,
            name: assetName,
            preset: assetName,
            notes: noteText || String(prevScene.notes || ""),
          };
        } else if (input.targetKind === "brand" && noteText) {
          const docName = `[资产库] ${assetName}`.slice(0, 180);
          const filtered = (prevDocs.brand || []).filter((d) => d.name !== docName);
          saved.assetDocuments = {
            ...prevDocs,
            brand: [{ name: docName, text: noteText.slice(0, 10000) }, ...filtered].slice(0, 10),
          };
        } else if (input.targetKind === "product") {
          const prevProduct = (saved.product || {}) as Record<string, unknown>;
          if (!String(prevProduct.name || "").trim()) {
            saved.product = { ...prevProduct, name: assetName };
          }
          if (noteText) {
            const docName = `[资产库] ${assetName}`.slice(0, 180);
            const filtered = (prevDocs.product || []).filter((d) => d.name !== docName);
            saved.assetDocuments = {
              ...prevDocs,
              product: [{ name: docName, text: noteText.slice(0, 10000) }, ...filtered].slice(0, 10),
            };
          }
        }

        const prevLinks = (saved.linkedLibraries || {}) as Record<string, unknown>;
        const prevCreative = Array.isArray(prevLinks.creativeAssets)
          ? (prevLinks.creativeAssets as Array<{
              id: string;
              kind: string;
              name: string;
              targetKind: string;
            }>)
          : [];
        const nextCreative = [
          {
            id: String(row.id),
            kind: assetKind,
            name: assetName,
            targetKind: input.targetKind,
          },
          ...prevCreative.filter((item) => item.id !== String(row.id)),
        ].slice(0, 20);
        saved.linkedLibraries = {
          ...prevLinks,
          ...(input.targetKind === "scene"
            ? { scene: { id: String(row.id), name: assetName } }
            : {}),
          creativeAssets: nextCreative,
        };
        saved.updatedAt = new Date().toISOString();
        saved.version = Number(saved.version || 0) + 1;
      });
      res.json({
        project: getDetailProject(studio.store, user, projectId),
        summary: {
          importedImages: copiedId ? 1 : 0,
          assetName,
          targetKind: input.targetKind,
        },
      });
      return true;
    }

    // source === "knowledge"：仅允许导入当前账号本人自有知识库笔记，严禁绕过保密共享边界
    if (!canUsePersonalAssistant(actor)) {
      fail("FORBIDDEN", "当前账号没有工作台知识库使用权限", 403);
    }
    const noteRow = await one(
      db,
      `SELECT n.id, n.title, n.version, r.content
       FROM public.assistant_knowledge_notes n
       JOIN public.assistant_knowledge_revisions r
         ON (r.user_id, r.note_id, r.version) = (n.user_id, n.id, n.version)
       WHERE n.user_id=$1::bigint AND n.id=$2::uuid`,
      actor.id,
      input.noteId,
    );
    if (!noteRow) {
      if (await isConfidentialSharedNote(actor.id, input.noteId)) {
        fail(
          "CONFIDENTIAL_SHARED_NOTE",
          "该笔记为超级管理员保密授权，详情不可导入至电商详情页编辑区",
          403,
        );
      }
      fail("NOT_FOUND", "找不到该知识库笔记", 404);
    }
    const noteTitle = String(noteRow.title || "未命名笔记");
    const noteVersion = Number(noteRow.version || 1);
    const noteContent = String(noteRow.content || "");
    const extracted = extractDetailKnowledge(noteTitle, noteContent);
    const appliedFields: string[] = [];
    let addedSellingPoints = 0;
    let addedTruthFields = 0;

    await studio.store.mutate((data: Record<string, unknown>) => {
      const projects = data.detailProjects as Record<string, Record<string, unknown>>;
      const saved = projects[projectId];
      const prevDocs = (saved.assetDocuments || {}) as Record<
        string,
        Array<{ name: string; text: string }>
      >;
      const docName = `[知识库] ${noteTitle}`.slice(0, 180);
      const nextDocs = [
        { name: docName, text: noteContent.slice(0, 10000) },
        ...(prevDocs[input.targetKind] || []).filter((d) => d.name !== docName),
      ].slice(0, 10);
      saved.assetDocuments = { ...prevDocs, [input.targetKind]: nextDocs };

      if (input.applyExtracted) {
        if (input.targetKind === "brand") {
          const prevBrand = { ...((saved.brand || {}) as Record<string, string>) };
          if (extracted.brandName) {
            prevBrand.name = extracted.brandName;
            appliedFields.push("品牌名称");
          }
          if (extracted.brandTone) {
            prevBrand.tone = extracted.brandTone;
            appliedFields.push("品牌调性");
          }
          if (extracted.brandIntro) {
            prevBrand.intro = extracted.brandIntro;
            appliedFields.push("品牌简介");
          }
          if (extracted.brandStory) {
            prevBrand.story = extracted.brandStory;
            appliedFields.push("品牌故事");
          }
          saved.brand = prevBrand;
        } else if (input.targetKind === "scene" && extracted.summaryText) {
          const prevScene = { ...((saved.scene || {}) as Record<string, string>) };
          const currentNotes = String(prevScene.notes || "").trim();
          if (!currentNotes) {
            prevScene.notes = extracted.summaryText;
            appliedFields.push("场景说明");
          } else if (!currentNotes.includes(extracted.summaryText.slice(0, 40))) {
            prevScene.notes = `${currentNotes}\n${extracted.summaryText}`.slice(0, 10000);
            appliedFields.push("场景说明");
          }
          saved.scene = prevScene;
        } else if (input.targetKind === "person" && extracted.summaryText) {
          const prevPerson = { ...((saved.person || {}) as Record<string, unknown>) };
          const currentNotes = String(prevPerson.identityNotes || "").trim();
          if (!currentNotes) {
            prevPerson.identityNotes = extracted.summaryText;
            appliedFields.push("人物设定");
          } else if (!currentNotes.includes(extracted.summaryText.slice(0, 40))) {
            prevPerson.identityNotes = `${currentNotes}\n${extracted.summaryText}`.slice(0, 10000);
            appliedFields.push("人物设定");
          }
          saved.person = prevPerson;
        }

        const prevProduct = { ...((saved.product || {}) as Record<string, unknown>) };
        const existingPoints = Array.isArray(prevProduct.sellingPoints)
          ? (prevProduct.sellingPoints as string[]).map((s) => String(s).trim()).filter(Boolean)
          : [];
        const pointSet = new Set(existingPoints);
        for (const pt of extracted.sellingPoints) {
          if (!pointSet.has(pt) && existingPoints.length < 20) {
            existingPoints.push(pt);
            pointSet.add(pt);
            addedSellingPoints++;
          }
        }
        prevProduct.sellingPoints = existingPoints;

        const existingTruth = Array.isArray(prevProduct.truthFields)
          ? ([...(prevProduct.truthFields as Array<{ name: string; value: string }>)] )
          : [];
        const truthNames = new Set(existingTruth.map((f) => f.name));
        for (const tf of extracted.truthFields) {
          if (!truthNames.has(tf.name) && existingTruth.length < 50) {
            existingTruth.push(tf);
            truthNames.add(tf.name);
            addedTruthFields++;
          }
        }
        prevProduct.truthFields = existingTruth;
        saved.product = prevProduct;
      }

      const prevLinks = (saved.linkedLibraries || {}) as Record<string, unknown>;
      const prevNotes = Array.isArray(prevLinks.knowledgeNotes)
        ? (prevLinks.knowledgeNotes as Array<{
            id: string;
            title: string;
            version?: number;
            targetKind?: string;
          }>)
        : [];
      saved.linkedLibraries = {
        ...prevLinks,
        knowledgeNotes: [
          {
            id: String(noteRow.id),
            title: noteTitle,
            version: noteVersion,
            targetKind: input.targetKind,
          },
          ...prevNotes.filter((n) => n.id !== String(noteRow.id)),
        ].slice(0, 10),
      };
      saved.updatedAt = new Date().toISOString();
      saved.version = Number(saved.version || 0) + 1;
    });

    res.json({
      project: getDetailProject(studio.store, user, projectId),
      summary: {
        noteTitle,
        targetKind: input.targetKind,
        appliedFields,
        addedSellingPoints,
        addedTruthFields,
      },
    });
    return true;
  }

  if (action === "sync-to-vault" && req.method === "POST") {
    const input = parse(syncToVaultSchema, await readJson());
    const meta = studio.store.data.assets[input.assetId];
    if (!meta || meta.ownerId !== actor.id || !String(meta.mime || "").startsWith("image/")) {
      fail("ASSET_NOT_FOUND", "图片不存在或不属于当前账号", 404);
    }
    const read = await studio.store.readAsset(input.assetId);
    if (!read?.buffer?.length) {
      fail("ASSET_NOT_FOUND", "图片文件不存在或已清理", 404);
    }
    const normalized = await sharp(read.buffer, { limitInputPixels: 100_000_000 })
      .autoOrient()
      .resize({
        width: 2048,
        height: 2048,
        fit: "inside",
        withoutEnlargement: true,
      })
      .png()
      .toBuffer();
    const newId = randomUUID();
    const stored = await studio.store.putAsset({
      buffer: normalized,
      name: `${input.name}.png`,
      kind: `creative_asset_${input.kind}`,
      mime: "image/png",
      ownerId: actor.id,
      projectId: newId,
      source: `aigc-creative-asset:${input.kind}:${newId}`,
    });
    const tags = [...new Set((input.tags || []).map((t) => t.trim()).filter(Boolean))].slice(0, 12);
    const inserted = await one(
      db,
      `INSERT INTO public.aigc_creative_assets (id, user_id, kind, name, description, tags, image_asset_id)
       VALUES ($1::uuid, $2::bigint, $3, $4, $5, $6::text[], $7::uuid)
       RETURNING id, kind, name, description, tags, image_asset_id, created_at, updated_at`,
      newId,
      actor.id,
      input.kind,
      input.name,
      input.description || "",
      tags,
      stored.path,
    );
    res.status(201).json({
      asset: {
        id: String(inserted!.id),
        kind: String(inserted!.kind),
        name: String(inserted!.name),
        description: String(inserted!.description || ""),
        tags: Array.isArray(inserted!.tags) ? inserted!.tags : [],
        imageAssetId: String(inserted!.image_asset_id),
        imageUrl: `/api/v1/aigc/assets/${String(inserted!.image_asset_id)}`,
        previewUrl: previewAssetUrl(String(inserted!.image_asset_id)),
        createdAt: new Date(inserted!.created_at).toISOString(),
        updatedAt: new Date(inserted!.updated_at).toISOString(),
      },
    });
    return true;
  }

  if (action === "import-product" && req.method === "POST") {
    if (!actor.permissions.includes("product.read")) {
      fail("FORBIDDEN", "当前账号没有商品档案查看权限", 403);
    }
    const input = parse(importProductSchema, await readJson());
    const product = await commerceProduct(actor, input.productId);
    const requestedColorPlan = Array.isArray(input.colorPlan)
      ? input.colorPlan.map((entry) => ({
          color: entry.color.trim(),
          detailCount: entry.detailCount,
          mainCount: entry.mainCount,
        }))
      : [];
    const activeColorPlan = requestedColorPlan.filter(
      (entry) => entry.detailCount > 0 || entry.mainCount > 0,
    );

    let chosen: typeof product.images;
    if (input.imageIds?.length) {
      chosen = product.images
        .filter((img) => input.imageIds!.includes(img.id))
        .slice(0, 24);
    } else if (activeColorPlan.length > 0) {
      const picked: typeof product.images = [];
      const seenIds = new Set<string>();
      const pushImg = (img: (typeof product.images)[number]) => {
        if (picked.length >= 24 || seenIds.has(img.id)) return;
        seenIds.add(img.id);
        picked.push(img);
      };
      let needsFallback = false;
      for (const entry of activeColorPlan) {
        const matched = product.images
          .filter((img) => (img.color || "").trim() === entry.color)
          .slice(0, 6);
        if (matched.length) {
          matched.forEach(pushImg);
        } else {
          needsFallback = true;
        }
      }
      if (needsFallback || !picked.length) {
        const uncolored = product.images.filter((img) => !(img.color || "").trim());
        uncolored.slice(0, 6).forEach(pushImg);
        if (!picked.length) {
          product.images.slice(0, 6).forEach(pushImg);
        }
      }
      chosen = picked;
    } else {
      chosen = product.images.slice(0, 6);
    }

    if (!chosen.length) {
      fail("COMMERCE_IMAGE_REQUIRED", "该款号暂无可用实拍图，请先在商品档案上传", 422);
    }
    const importedIds: string[] = [];
    const colorAssetMap: Record<string, string[]> = {};
    for (const photo of chosen) {
      const file = await commerceProductImage(photo.source, product.tableId);
      const ext = file.type === "image/png" ? "png" : file.type === "image/webp" ? "webp" : "jpg";
      const saved = await studio.store.putAsset({
        buffer: file.content,
        name: `${product.styleNo}-${photo.id}.${ext}`,
        kind: "product",
        mime: file.type,
        ownerId: user.id,
        source: "product-archive",
      });
      importedIds.push(saved.path);
      const cName = (photo.color || "").trim();
      if (cName) {
        colorAssetMap[cName] ||= [];
        colorAssetMap[cName].push(saved.path);
      }
    }
    const sellingPoints = String(product.facts.sellingPoints || "")
      .split(/[\n；;]+/)
      .map((s) => s.trim())
      .filter(Boolean)
      .slice(0, 12);
    const activeColorsLabel = activeColorPlan.map((c) => c.color).join(" / ");
    const colors = activeColorsLabel || String(product.facts.colors || "").trim();
    const material = String(product.facts.material || "").trim();
    const truthFields: Array<{ name: string; value: string }> = [
      { name: "款号", value: product.styleNo },
      ...(colors ? [{ name: "颜色", value: colors }] : []),
      ...(material ? [{ name: "面料成分", value: material }] : []),
    ];

    await studio.store.mutate((data: Record<string, unknown>) => {
      const projects = data.detailProjects as Record<string, Record<string, unknown>>;
      const saved = projects[projectId];
      if (
        !String(saved.name || "").trim() ||
        /^(未命名电商项目|未命名详情页|新建详情页)$/.test(String(saved.name || "").trim())
      ) {
        saved.name = `${product.name || product.styleNo} · 详情页`.slice(0, 100);
      }
      saved.renderMode = saved.renderMode || "layered";
      saved.productArchive = {
        productId: product.id,
        styleNo: product.styleNo,
        ...(product.standardColors?.length ? { standardColors: product.standardColors } : {}),
      };
      saved.product = {
        ...(saved.product as Record<string, unknown>),
        name: product.name || product.styleNo,
        primaryColor: colors || (saved.product as Record<string, unknown>)?.primaryColor || "",
        material: material || (saved.product as Record<string, unknown>)?.material || "",
        sellingPoints: sellingPoints.length
          ? sellingPoints
          : (saved.product as Record<string, unknown>)?.sellingPoints || [],
        truthFields,
      };
      const assets = saved.assets as Record<string, string[]>;
      assets.product = importedIds;
      const mode = String(saved.productionMode || "flatlay_ai");
      if (mode === "model_retouch" && !(assets.person || []).length) {
        assets.person = [...importedIds].slice(0, 30);
      } else if (mode === "flatlay_ai") {
        const prevFlatlay = (saved.flatlayAssets || {
          front: [],
          back: [],
          side: [],
          detail: [],
        }) as Record<string, string[]>;
        if (!Array.isArray(prevFlatlay.front) || !prevFlatlay.front.length || activeColorPlan.length > 0) {
          saved.flatlayAssets = {
            ...prevFlatlay,
            front: [...importedIds].slice(0, 15),
          };
        }
      }

      const prevEditorial =
        saved.editorialConfig && typeof saved.editorialConfig === "object"
          ? (saved.editorialConfig as Record<string, unknown>)
          : {};
      if (requestedColorPlan.length > 0 && activeColorPlan.length > 0) {
        const totalDetail = activeColorPlan.reduce((s, c) => s + c.detailCount, 0);
        const totalMain = activeColorPlan.reduce((s, c) => s + c.mainCount, 0);
        saved.outputTypes = [
          ...(totalDetail > 0 ? ["detail_page"] : []),
          ...(totalMain > 0 ? ["main_image"] : []),
        ];
        if (totalMain > 0) saved.mainImageCount = totalMain;
        saved.editorialConfig = {
          ...prevEditorial,
          colorPlan: requestedColorPlan.map((entry) => ({
            color: entry.color,
            detailCount: entry.detailCount,
            mainCount: entry.mainCount,
            ...(colorAssetMap[entry.color]?.length
              ? { assetIds: colorAssetMap[entry.color].slice(0, 8) }
              : {}),
          })),
        };
        // 按新配色配额重建干净分镜列表
        saved.modules = [];
      } else if (product.standardColors?.length) {
        saved.editorialConfig = {
          ...prevEditorial,
          colorPlan: product.standardColors.map((color) => ({
            color,
            detailCount: 0,
            mainCount: 0,
            ...(colorAssetMap[color]?.length
              ? { assetIds: colorAssetMap[color].slice(0, 8) }
              : {}),
          })),
        };
      }

      const plan = planDetailProject(
        saved,
        detailRules(data),
        listDetailFrameworks(studio.store, user),
      );
      saved.modules = plan.modules.map((mod: DetailModuleInput) => {
        if (mod.type === "material" && truthFields.length) {
          return {
            ...mod,
            overlay: {
              ...mod.overlay,
              enabled: true,
              tableRows: truthFields.map((f) => ({ label: f.name, value: f.value })),
            },
          };
        }
        return mod;
      });
      saved.updatedAt = new Date().toISOString();
      saved.version = Number(saved.version || 0) + 1;
    });
    res.json(getDetailProject(studio.store, user, projectId));
    return true;
  }

  if (action === "vision-autofill" && req.method === "POST") {
    const input = parse(
      z.object({ overwrite: z.boolean().optional() }).strict(),
      await readJson(),
    );
    const flatlay = project.flatlayAssets || { front: [], back: [], side: [], detail: [] };
    const candidateIds = [
      ...new Set([
        ...(flatlay.front || []),
        ...(flatlay.back || []),
        ...(flatlay.side || []),
        ...(flatlay.detail || []),
        ...(project.assets?.product || []),
        ...((project.assets?.person || []).slice(0, 2)),
      ]),
    ]
      .filter((id) => studio.store.data.assets[id]?.ownerId === user.id)
      .slice(0, 4);
    if (!candidateIds.length) {
      fail("NO_IMAGES", "请先上传至少 1 张商品实拍图再使用 AI 识图填料", 422);
    }
    const contentParts: Array<Record<string, unknown>> = [
      {
        type: "text",
        text: `请仔细观察以下 ${candidateIds.length} 张商品图片（按序号 0..${candidateIds.length - 1}），严禁编造看不到的面料百分比或参数，严格返回 JSON 对象：
{
  "productCategory": "apparel | jewelry | beauty | electronics | home | food 中选最匹配的一项",
  "categoryName": "具体品类名称，如 连衣裙 / 精华液 / 蓝牙耳机 / 项链",
  "shortTitle": "高定画册短标题，不超过 10 个字，禁止【】或促销词",
  "primaryColor": "直观主色调，如 莫兰迪藕灰 / 象牙白",
  "materialHint": "肉眼可见的材质肌理或质感描述，若无法确定百分比请不要写百分比",
  "sellingPoints": ["3~4 条克制真实、符合广告法的短句视觉亮点，每条严格不超过 14 字（如：拉贡皮毛一体 · 细腻垂坠保暖）"],
  "designDetails": [{"name":"领型或结构","value":"具体可见特征"}],
  "slotSuggestions": [{"index": 0, "slot": "front | back | side | detail"}]
}`,
      },
    ];
    for (const id of candidateIds) {
      const read = await studio.store.readAsset(id);
      if (!read?.buffer) continue;
      const thumb = await sharp(read.buffer, { limitInputPixels: 64_000_000 })
        .rotate()
        .resize({ width: 768, height: 768, fit: "inside", withoutEnlargement: true })
        .jpeg({ quality: 80 })
        .toBuffer();
      contentParts.push({
        type: "image_url",
        image_url: { url: `data:image/jpeg;base64,${thumb.toString("base64")}` },
      });
    }
    const routed = await executeChatWithQuotaFallback({
      feature: "aigc_compile",
      needsVision: true,
      needsStructured: true,
      maxTokens: 1600,
      responseFormat: { type: "json_object" },
      messages: [
        {
          role: "system",
          content: "你是资深高定电商视觉总监与商品质检专家，仅输出合法 JSON，严格依据图片真实可见特征作答，绝不臆造。",
        },
        { role: "user", content: contentParts },
      ],
    });
    const rawText = extractMessageText(routed.payload?.choices?.[0]?.message) || routed.rawText || "";
    const parsed = extractJsonObject(rawText) as Record<string, any> | null;
    if (!parsed || typeof parsed !== "object") {
      fail("AI_RESPONSE_INVALID", "AI 识图未返回有效结构化结果，请重试", 502);
    }
    const validCategories = Object.keys(DETAIL_CATEGORY_TEMPLATES);
    const detectedCategory = validCategories.includes(String(parsed.productCategory || ""))
      ? String(parsed.productCategory)
      : "apparel";
    const slotMap: Record<"front" | "back" | "side" | "detail", string[]> = {
      front: [],
      back: [],
      side: [],
      detail: [],
    };
    if (Array.isArray(parsed.slotSuggestions)) {
      for (const item of parsed.slotSuggestions) {
        const idx = Number(item?.index);
        const slot = String(item?.slot || "") as "front" | "back" | "side" | "detail";
        if (Number.isInteger(idx) && idx >= 0 && idx < candidateIds.length && slot in slotMap) {
          const aid = candidateIds[idx];
          if (!slotMap[slot].includes(aid)) slotMap[slot].push(aid);
        }
      }
    }
    const assigned = new Set([...slotMap.front, ...slotMap.back, ...slotMap.side, ...slotMap.detail]);
    for (const id of candidateIds) {
      if (!assigned.has(id)) slotMap.front.push(id);
    }
    const overwrite = Boolean(input.overwrite);
    await studio.store.mutate((data: Record<string, any>) => {
      const saved = data.detailProjects[projectId];
      if (!saved) return;
      saved.editorialConfig = {
        ...(saved.editorialConfig || {}),
        productCategory: overwrite || !saved.editorialConfig?.productCategory || saved.editorialConfig.productCategory === "apparel"
          ? detectedCategory
          : saved.editorialConfig.productCategory,
      };
      const prevProd = saved.product || {};
      const nextPoints = Array.isArray(parsed.sellingPoints)
        ? parsed.sellingPoints.map((s: unknown) => String(s || "").trim()).filter(Boolean).slice(0, 6)
        : [];
      const nextDetails = Array.isArray(parsed.designDetails)
        ? parsed.designDetails
            .filter((d: any) => d?.name && d?.value)
            .map((d: any) => ({ name: String(d.name).slice(0, 40), value: String(d.value).slice(0, 120) }))
            .slice(0, 8)
        : [];
      saved.product = {
        ...prevProd,
        name: overwrite || !String(prevProd.name || "").trim() ? String(parsed.shortTitle || prevProd.name || "").slice(0, 100) : prevProd.name,
        category: overwrite || !String(prevProd.category || "").trim() ? String(parsed.categoryName || prevProd.category || "").slice(0, 40) : prevProd.category,
        primaryColor: overwrite || !String(prevProd.primaryColor || "").trim() ? String(parsed.primaryColor || prevProd.primaryColor || "").slice(0, 40) : prevProd.primaryColor,
        material: overwrite || !String(prevProd.material || "").trim() ? String(parsed.materialHint || prevProd.material || "").slice(0, 120) : prevProd.material,
        sellingPoints: overwrite || !prevProd.sellingPoints?.length ? nextPoints : prevProd.sellingPoints,
        truthFields: nextDetails.length
          ? [...(prevProd.truthFields || []), ...nextDetails.filter((d: { name: string }) => !(prevProd.truthFields || []).some((f: { name: string }) => f.name === d.name))].slice(0, 20)
          : prevProd.truthFields || [],
      };
      if (saved.productionMode !== "model_retouch") {
        saved.flatlayAssets = slotMap;
      }
      saved.updatedAt = new Date().toISOString();
      saved.version = Number(saved.version || 0) + 1;
    });
    res.json({
      project: getDetailProject(studio.store, user, projectId),
      recognized: {
        productCategory: detectedCategory,
        categoryName: String(parsed.categoryName || ""),
        shortTitle: String(parsed.shortTitle || ""),
        primaryColor: String(parsed.primaryColor || ""),
        materialHint: String(parsed.materialHint || ""),
        sellingPoints: Array.isArray(parsed.sellingPoints) ? parsed.sellingPoints : [],
      },
      modelUsed: routed.candidate.label,
    });
    return true;
  }

  if (action === "apply-default-preset" && req.method === "POST") {
    const storeData = studio.store.data as Record<string, any>;
    const preset = storeData.detailUserDefaults?.[actor.id];
    if (!preset) {
      fail("PRESET_NOT_FOUND", "尚未保存个人默认品牌预设，请先在满意项目中点击「存为默认预设」", 404);
    }
    const copyBucket = async (ids: unknown): Promise<{ out: string[]; map: Map<string, string> }> => {
      const out: string[] = [];
      const map = new Map<string, string>();
      for (const rawId of Array.isArray(ids) ? ids : []) {
        if (typeof rawId !== "string" || storeData.assets?.[rawId]?.ownerId !== actor.id) continue;
        const copy = await studio.store.copyAsset(rawId, {
          projectId,
          source: "upload",
          ownerId: user.id,
        });
        out.push(copy.path);
        map.set(rawId, copy.path);
      }
      return { out: out.slice(0, 12), map };
    };
    const [brandRes, personRes, sceneRes] = await Promise.all([
      copyBucket(preset.assets?.brand),
      copyBucket(preset.assets?.person),
      copyBucket(preset.assets?.scene),
    ]);
    const brandCopy = brandRes.out;
    const personCopy = personRes.out;
    const sceneCopy = sceneRes.out;
    await studio.store.mutate((data: Record<string, any>) => {
      const saved = data.detailProjects[projectId];
      if (!saved) return;
      saved.platformPreset = preset.platformPreset || saved.platformPreset;
      saved.outputRatios = { ...(saved.outputRatios || {}), ...(preset.outputRatios || {}) };
      saved.renderMode = preset.renderMode || saved.renderMode;
      saved.productionMode = preset.productionMode || saved.productionMode;
      saved.brand = { ...(saved.brand || {}), ...(preset.brand || {}) };
      if (preset.person && Object.keys(preset.person).length) {
        saved.person = { ...(saved.person || {}), ...preset.person };
      }
      if (preset.personFit && Object.keys(preset.personFit).length) {
        saved.personFit = { ...(saved.personFit || {}), ...preset.personFit };
      }
      if (preset.scene && Object.keys(preset.scene).length) {
        saved.scene = { ...(saved.scene || {}), ...preset.scene };
      }
      if (preset.editorialConfig) {
        saved.editorialConfig = {
          ...(saved.editorialConfig || {}),
          ...preset.editorialConfig,
          styleAnchorAssetId: undefined,
          faceAnchorAssetId: undefined,
          faceAnchorCropAssetId: undefined,
        };
      }
      saved.assets = saved.assets || {};
      if (brandCopy.length) saved.assets.brand = brandCopy;
      if (personCopy.length) {
        saved.assets.person = personCopy;
        const presetChar = preset.linkedLibraries?.character;
        if (presetChar) {
          const remappedFaceId =
            (presetChar.faceAssetId && personRes.map.get(presetChar.faceAssetId)) || personCopy[0];
          const remappedViewIds = Array.isArray(presetChar.viewAssetIds)
            ? presetChar.viewAssetIds
                .map((id: string) => personRes.map.get(id))
                .filter((id: string | undefined): id is string => Boolean(id))
            : personCopy;
          saved.linkedLibraries = {
            ...(saved.linkedLibraries || {}),
            character: {
              id: presetChar.id,
              name: presetChar.name,
              ...(remappedFaceId ? { faceAssetId: remappedFaceId } : {}),
              viewAssetIds: remappedViewIds,
              lockedFace: presetChar.lockedFace !== false,
            },
          };
        }
      }
      if (sceneCopy.length) saved.assets.scene = sceneCopy;
      saved.updatedAt = new Date().toISOString();
      saved.version = Number(saved.version || 0) + 1;
    });
    res.json({ project: getDetailProject(studio.store, user, projectId) });
    return true;
  }

  if (action === "editorial-pack" && req.method === "POST") {
    const compiled = compileDetailPrompts(project, detailRules(studio.store.data));
    const markdown = buildEditorialMarkdownPack(project, compiled);
    const batchSize = compiled.editorial?.batchSize || 10;
    const stageMap = new Map<number, typeof compiled.units>();
    for (const unit of compiled.units) {
      const s = unit.stage || 1;
      const list = stageMap.get(s) || [];
      list.push(unit);
      stageMap.set(s, list);
    }
    const stages = [...stageMap.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([stage, units]) => ({ stage, count: units.length, units }));
    res.json({
      summary: {
        total: compiled.units.length,
        batchSize,
        stageCount: Math.ceil(compiled.units.length / batchSize),
        valid: compiled.valid,
        issues: compiled.issues,
      },
      anchors: compiled.editorial?.anchors || {},
      sizeChart: compiled.editorial?.sizeChart || null,
      hemlineDrop: compiled.editorial?.hemlineDrop || null,
      triggers: compiled.triggers || [],
      stages,
      markdown,
    });
    return true;
  }

  if (action === "extract-elements" && req.method === "POST") {
    const input = parse(
      z
        .object({
          moduleId: z.string().min(1).max(64),
          force: z.boolean().optional(),
        })
        .strict(),
      await readJson(),
    );
    const mod = (project.modules || []).find((m) => m.id === input.moduleId);
    if (!mod) fail("NOT_FOUND", "未找到对应的详情页分镜模块", 404);
    const selectedId =
      mod.selectedAssetId && studio.store.data.assets[mod.selectedAssetId]?.ownerId === user.id
        ? mod.selectedAssetId
        : undefined;
    const latestDoneId = latestDoneAssetForModule(project, mod.id);
    const composedId =
      mod.composedAssetId && studio.store.data.assets[mod.composedAssetId]?.ownerId === user.id
        ? mod.composedAssetId
        : undefined;
    const sourceId = selectedId || latestDoneId || composedId;
    if (!sourceId) {
      res.json({ project, moduleId: mod.id, elements: [], sourceAssetId: "" });
      return true;
    }
    if (
      !input.force &&
      mod.overlay?.elementsSourceAssetId === sourceId &&
      Array.isArray(mod.overlay?.elements) &&
      Number(mod.overlay?.elementsVersion || 0) >= OVERLAY_ELEMENTS_SCHEMA_VERSION
    ) {
      res.json({
        project,
        moduleId: mod.id,
        elements: mod.overlay.elements,
        sourceAssetId: sourceId,
        cached: true,
      });
      return true;
    }
    const inflightKey = `${user.id}:${projectId}:${mod.id}:${sourceId}`;
    if (!input.force && inFlightElementExtractions.has(inflightKey)) {
      const sharedElements = await inFlightElementExtractions.get(inflightKey)!;
      res.json({
        project: getDetailProject(studio.store, user, projectId),
        moduleId: mod.id,
        elements: sharedElements,
        sourceAssetId: sourceId,
        deduped: true,
      });
      return true;
    }

    const read = await studio.store.readAsset(sourceId);
    if (!read?.buffer?.length) {
      res.json({ project, moduleId: mod.id, elements: [], sourceAssetId: "" });
      return true;
    }

    const extractionTask = (async (): Promise<DetailOverlayElement[]> => {
      const [meta, sampler, thumb] = await Promise.all([
        sharp(read.buffer, { limitInputPixels: 64_000_000 }).rotate().metadata(),
        prepareBgSampler(read.buffer),
        sharp(read.buffer, { limitInputPixels: 64_000_000 })
          .rotate()
          .resize({ width: 768, height: 768, fit: "inside", withoutEnlargement: true })
          .jpeg({ quality: 74 })
          .toBuffer(),
      ]);

      const routed = await executeChatWithQuotaFallback({
        feature: "aigc_compile",
        needsVision: true,
        needsStructured: true,
        preferCostEffective: true,
        reasoningEffort: "none",
        tier: "simple",
        parallel: true,
        maxTokens: 1200,
        timeoutMs: 25000,
        responseFormat: { type: "json_object" },
        messages: [
          {
            role: "system",
            content:
              "你是精确的电商详情页 OCR 与版式分析引擎。只识别图中真实已有的文字块或角标（严禁臆造），坐标为相对整图左上角的百分比数字（0-100）。仅输出合法 JSON。",
          },
          {
            role: "user",
            content: [
              {
                type: "text",
                text: `识别图中真实存在的独立文字区域/标题/副标题/角标/款号/面料说明（最多16个，不识别照片物体）。要求：
1. 同属一行或一段的连续文字合并为一个完整元素，严禁拆碎或只提取末尾几个字。
2. x/y/width/height 紧贴文字字符外接矩形，严禁把文字下方独立的装饰细线、分割线或大面积留白包进框内。
3. align 依据视觉排版准确标注（贴右边界返回 right，居中返回 center，靠左返回 left）。
4. fontFamily 必须仔细辨别笔画特征：凡横细竖粗、笔画收尾带三角形衬线/明体/宋体/楷体杂志质感的汉字（包括小字副标题与正文）一律返回 "serif"；仅笔画等宽、无衬线装饰的现代黑体/圆体或深底胶囊角标返回 "sans"。
5. fontWeight 支持 "400" | "500" | "600" | "700"（极细填 400，常规正文填 500，中粗主标题填 600，特粗大字填 700）。
返回严格 JSON：
{"elements":[{"label":"<=10字标签","kind":"text|badge","text":"完整文字(换行用\\n)","x":0,"y":0,"width":20,"height":4,"color":"#24211E","fontWeight":"400|500|600|700","fontFamily":"serif|sans","align":"left|center|right"}]}`,
              },
              {
                type: "image_url",
                image_url: { url: `data:image/jpeg;base64,${thumb.toString("base64")}` },
              },
            ],
          },
        ],
      });
      const rawText = extractMessageText(routed.payload?.choices?.[0]?.message) || routed.rawText || "";
      const parsed = extractJsonObject(rawText) as { elements?: unknown[] } | null;
      const rawItems = Array.isArray(parsed?.elements) ? parsed.elements : [];

      // 若模型误返回 0..1000 归一化坐标，统一自动除以 10
      let maxCoord = 0;
      for (const row of rawItems) {
        if (!row || typeof row !== "object") continue;
        const r = row as Record<string, unknown>;
        for (const k of ["x", "y", "width", "height"]) {
          const n = Number(r[k]);
          if (Number.isFinite(n) && n > maxCoord) maxCoord = n;
        }
      }
      const coordDiv = maxCoord > 100.5 ? 10 : 1;

      const clampPct = (v: unknown, min: number, max: number, fb: number) => {
        const n = Number(v) / coordDiv;
        if (!Number.isFinite(n)) return fb;
        return Math.round(Math.max(min, Math.min(max, n)) * 100) / 100;
      };

      const detectedElements: DetailOverlayElement[] = [];
      for (const row of rawItems.slice(0, 16)) {
        if (!row || typeof row !== "object" || Array.isArray(row)) continue;
        const r = row as Record<string, unknown>;
        const txt = String(r.text ?? "").trim().slice(0, 400);
        if (!txt) continue;
        const x = clampPct(r.x, 0, 96, 8);
        const y = clampPct(r.y, 0, 96, 8);
        const w = clampPct(r.width, 2, Math.max(4, 100 - x), 40);
        const h = clampPct(r.height, 1.2, Math.max(2, 100 - y), 5);
        if (w * h < 2) continue;
        const rawOrigBox = { x, y, width: w, height: h };
        const origBox = sampler
          ? refineDetectedOrigBoxPct(sampler.data, sampler.width, sampler.height, sampler.channels, rawOrigBox)
          : rawOrigBox;
        const sampledBg = sampleSurroundingBgColor(sampler, origBox);
        const estFont = estimateDetectedFontSize({
          text: txt,
          widthPct: origBox.width,
          heightPct: origBox.height,
          imageWidth: meta.width,
          imageHeight: meta.height,
        });
        const rawColor = String(r.color || "").trim();
        const color = /^#[0-9a-fA-F]{6}$/.test(rawColor)
          ? rawColor.toUpperCase()
          : contrastTextColorForBg(sampledBg);
        const rawWeight = String(r.fontWeight || "").trim();
        const weight = ["400", "500", "600", "700"].includes(rawWeight)
          ? rawWeight
          : estFont >= 42
            ? "600"
            : "500";
        const rawFamily = String(r.fontFamily || "").trim();
        const themeKey = String(mod.overlay?.theme || project.editorialConfig?.visualStylePreset || "morandi_orient");
        const isSerifTheme = ["morandi_orient", "minimal_luxury", "editorial_light", "editorial_dark"].includes(themeKey);
        const fontFamily = /serif|song|ming|kai|fang|宋|明|楷|仿宋|衬线/i.test(rawFamily)
          ? "serif"
          : /sans|hei|gothic|yahei|黑体|无衬线/i.test(rawFamily)
            ? "sans"
            : r.kind !== "badge" && isSerifTheme
              ? "serif"
              : "sans";
        const align =
          r.align === "center" ? "center" : r.align === "right" ? "right" : "left";
        detectedElements.push({
          id: `det-${detectedElements.length + 1}`,
          kind: r.kind === "badge" ? "badge" : "text",
          role: "custom",
          source: "detected",
          label: String(r.label || txt.slice(0, 8)).trim().slice(0, 24),
          text: txt,
          origText: txt,
          x: origBox.x,
          y: origBox.y,
          width: origBox.width,
          height: origBox.height,
          origBox,
          eraseBg: "auto",
          modified: false,
          deleted: false,
          fontSize: estFont,
          fontWeight: weight,
          fontFamily,
          color,
          align,
          letterSpacing: 0,
          visible: true,
        });
      }

      await studio.store.mutate((data: Record<string, unknown>) => {
        const projects = data.detailProjects as Record<string, Record<string, unknown>>;
        const saved = projects[projectId];
        if (!saved) return;
        saved.modules = (saved.modules as DetailModuleInput[]).map((item) => {
          if (item.id !== mod.id) return item;
          // 后台预加载绝不覆盖用户已有的同源脏编辑
          if (
            !input.force &&
            item.overlay?.elementsSourceAssetId === sourceId &&
            Array.isArray(item.overlay?.elements) &&
            item.overlay.elements.some((el) => isDetectedElementDirty(el))
          ) {
            return item;
          }
          return {
            ...item,
            overlay: {
              ...item.overlay,
              enabled: true,
              elements: detectedElements,
              elementsSourceAssetId: sourceId,
              elementsVersion: OVERLAY_ELEMENTS_SCHEMA_VERSION,
            },
          };
        });
        saved.updatedAt = new Date().toISOString();
      });

      return detectedElements;
    })();

    if (!input.force) {
      inFlightElementExtractions.set(inflightKey, extractionTask);
    }
    let detectedElements: DetailOverlayElement[];
    try {
      detectedElements = await extractionTask;
    } finally {
      if (!input.force && inFlightElementExtractions.get(inflightKey) === extractionTask) {
        inFlightElementExtractions.delete(inflightKey);
      }
    }

    const latestProject = getDetailProject(studio.store, user, projectId);
    const latestMod = (latestProject.modules || []).find((m: DetailModuleInput) => m.id === mod.id);
    const returnedElements =
      !input.force &&
      latestMod?.overlay?.elementsSourceAssetId === sourceId &&
      Array.isArray(latestMod?.overlay?.elements)
        ? latestMod.overlay.elements
        : detectedElements;

    res.json({
      project: latestProject,
      moduleId: mod.id,
      elements: returnedElements,
      sourceAssetId: sourceId,
      elementsVersion: OVERLAY_ELEMENTS_SCHEMA_VERSION,
    });
    return true;
  }

  if (action === "split-layers" && req.method === "POST") {
    const input = parse(
      z
        .object({
          moduleId: z.string().min(1).max(64),
          replaceLogoWithBrandAsset: z.boolean().optional(),
        })
        .strict(),
      await readJson(),
    );
    const mod = (project.modules || []).find((m) => m.id === input.moduleId);
    if (!mod) fail("NOT_FOUND", "未找到对应的详情页分镜模块", 404);
    const selectedId =
      mod.selectedAssetId && studio.store.data.assets[mod.selectedAssetId]?.ownerId === user.id
        ? mod.selectedAssetId
        : undefined;
    const latestDoneId = latestDoneAssetForModule(project, mod.id);
    const sourceId = selectedId || latestDoneId;
    if (!sourceId) fail("NO_SOURCE_IMAGE", "当前屏尚未生成底图，无法拆分透明图层", 422);
    const read = await studio.store.readAsset(sourceId);
    if (!read?.buffer?.length) fail("NO_SOURCE_IMAGE", "读取当前屏底图失败", 422);

    // 若当前屏尚无识别结果，先即时执行一次视觉识别
    const sourceElements: DetailOverlayElement[] =
      mod.overlay?.elementsSourceAssetId === sourceId && Array.isArray(mod.overlay?.elements)
        ? mod.overlay.elements
        : [];
    if (!sourceElements.length) {
      const [meta, sampler, thumb] = await Promise.all([
        sharp(read.buffer, { limitInputPixels: 64_000_000 }).rotate().metadata(),
        prepareBgSampler(read.buffer),
        sharp(read.buffer, { limitInputPixels: 64_000_000 })
          .rotate()
          .resize({ width: 768, height: 768, fit: "inside", withoutEnlargement: true })
          .jpeg({ quality: 74 })
          .toBuffer(),
      ]);
      const routed = await executeChatWithQuotaFallback({
        feature: "aigc_compile",
        needsVision: true,
        needsStructured: true,
        preferCostEffective: true,
        reasoningEffort: "none",
        tier: "simple",
        parallel: true,
        maxTokens: 1200,
        timeoutMs: 25000,
        responseFormat: { type: "json_object" },
        messages: [
          {
            role: "system",
            content:
              "你是精确的电商详情页 OCR 与版式分析引擎。只识别图中真实已有的文字块、品牌 LOGO 或角标（严禁臆造），坐标为相对整图左上角的百分比数字（0-100）。仅输出合法 JSON。",
          },
          {
            role: "user",
            content: [
              {
                type: "text",
                text: `识别图中真实存在的独立文字区域/标题/副标题/角标/品牌LOGO（最多16个）。要求同属一行或一段合并为一个完整元素，框紧贴外接矩形，标注 align 与 fontFamily（衬线填 serif，无衬线填 sans）。返回严格 JSON：{"elements":[{"label":"<=10字标签","kind":"text|badge","text":"完整文字","x":0,"y":0,"width":20,"height":4,"color":"#24211E","fontWeight":"400|500|600|700","fontFamily":"serif|sans","align":"left|center|right"}]}`,
              },
              {
                type: "image_url",
                image_url: { url: `data:image/jpeg;base64,${thumb.toString("base64")}` },
              },
            ],
          },
        ],
      });
      const rawText = extractMessageText(routed.payload?.choices?.[0]?.message) || routed.rawText || "";
      const parsed = extractJsonObject(rawText) as { elements?: unknown[] } | null;
      const rawItems = Array.isArray(parsed?.elements) ? parsed.elements : [];
      let maxCoord = 0;
      for (const row of rawItems) {
        if (!row || typeof row !== "object") continue;
        const r = row as Record<string, unknown>;
        for (const k of ["x", "y", "width", "height"]) {
          const n = Number(r[k]);
          if (Number.isFinite(n) && n > maxCoord) maxCoord = n;
        }
      }
      const coordDiv = maxCoord > 100.5 ? 10 : 1;
      const clampPct = (v: unknown, min: number, max: number, fb: number) => {
        const n = Number(v) / coordDiv;
        if (!Number.isFinite(n)) return fb;
        return Math.round(Math.max(min, Math.min(max, n)) * 100) / 100;
      };
      for (const row of rawItems.slice(0, 16)) {
        if (!row || typeof row !== "object" || Array.isArray(row)) continue;
        const r = row as Record<string, unknown>;
        const txt = String(r.text ?? "").trim().slice(0, 400);
        if (!txt) continue;
        const x = clampPct(r.x, 0, 96, 8);
        const y = clampPct(r.y, 0, 96, 8);
        const w = clampPct(r.width, 2, Math.max(4, 100 - x), 40);
        const h = clampPct(r.height, 1.2, Math.max(2, 100 - y), 5);
        if (w * h < 2) continue;
        const rawOrigBox = { x, y, width: w, height: h };
        const origBox = sampler
          ? refineDetectedOrigBoxPct(sampler.data, sampler.width, sampler.height, sampler.channels, rawOrigBox)
          : rawOrigBox;
        const sampledBg = sampleSurroundingBgColor(sampler, origBox);
        const estFont = estimateDetectedFontSize({
          text: txt,
          widthPct: origBox.width,
          heightPct: origBox.height,
          imageWidth: meta.width,
          imageHeight: meta.height,
        });
        const rawColor = String(r.color || "").trim();
        const color = /^#[0-9a-fA-F]{6}$/.test(rawColor) ? rawColor.toUpperCase() : contrastTextColorForBg(sampledBg);
        const rawWeight = String(r.fontWeight || "").trim();
        const weight = ["400", "500", "600", "700"].includes(rawWeight) ? rawWeight : estFont >= 42 ? "600" : "500";
        const rawFamily = String(r.fontFamily || "").trim();
        const fontFamily = /serif|song|ming|kai|fang|宋|明|楷|仿宋|衬线/i.test(rawFamily) ? "serif" : "sans";
        const align = r.align === "center" ? "center" : r.align === "right" ? "right" : "left";
        sourceElements.push({
          id: `det-${sourceElements.length + 1}`,
          kind: r.kind === "badge" ? "badge" : "text",
          role: "custom",
          source: "detected",
          label: String(r.label || txt.slice(0, 8)).trim().slice(0, 24),
          text: txt,
          origText: txt,
          x: origBox.x,
          y: origBox.y,
          width: origBox.width,
          height: origBox.height,
          origBox,
          eraseBg: "auto",
          modified: false,
          deleted: false,
          fontSize: estFont,
          fontWeight: weight,
          fontFamily,
          color,
          align,
          letterSpacing: 0,
          visible: true,
        });
      }
    }

    // 在原图完整尺寸上对所有识别框运行 Coons 光影修补生成纯净无字底图
    const baseObj = await sharp(read.buffer, { limitInputPixels: 64_000_000 })
      .rotate()
      .toColourspace("srgb")
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    let cleanSharp = sharp(baseObj.data, {
      raw: { width: baseObj.info.width, height: baseObj.info.height, channels: 4 },
    });
    const erasePatches: OverlayOptions[] = [];
    for (const el of sourceElements) {
      const box = el.origBox || (el.source === "detected" ? { x: el.x, y: el.y, width: el.width ?? 20, height: el.height ?? 6 } : undefined);
      if (!box) continue;
      const patch = buildCoonsPatchRgba(baseObj.data, baseObj.info.width, baseObj.info.height, 4, box);
      if (!patch) continue;
      const patchPng = await sharp(patch.rgba, {
        raw: { width: patch.width, height: patch.height, channels: 4 },
      })
        .png()
        .toBuffer();
      erasePatches.push({ input: patchPng, left: patch.left, top: patch.top });
    }
    if (erasePatches.length) cleanSharp = cleanSharp.composite(erasePatches);
    const cleanBaseBuffer = await cleanSharp.png({ compressionLevel: 8 }).toBuffer();
    const storedCleanBase = await studio.store.putAsset({
      buffer: cleanBaseBuffer,
      name: `${mod.id}-clean-base.png`,
      kind: "output",
      mime: "image/png",
      ownerId: user.id,
      source: "detail-clean-base",
    });

    // 将元素转化为独立透明前景层（不含 origBox / eraseBg）；若命中品牌 LOGO 且存在图A 则自动替换
    const brandAssetId =
      project.assets?.brand?.[0] && studio.store.data.assets[project.assets.brand[0]]?.ownerId === user.id
        ? project.assets.brand[0]
        : undefined;
    const brandNameNorm = String(project.brand?.name || "").trim().toLowerCase();
    const layeredElements: DetailOverlayElement[] = [];
    let logoReplaced = false;
    for (const el of sourceElements) {
      if (!el || el.deleted === true) continue;
      const labelStr = String(el.label || "");
      const textStr = String(el.text || "").trim().toLowerCase();
      const isLogoMatch =
        !logoReplaced &&
        Boolean(brandAssetId) &&
        input.replaceLogoWithBrandAsset !== false &&
        (/logo|品牌|标识/i.test(labelStr) || (brandNameNorm && textStr.includes(brandNameNorm)));
      if (isLogoMatch && brandAssetId) {
        logoReplaced = true;
        layeredElements.push({
          id: `layer-${layeredElements.length + 1}`,
          kind: "logo",
          role: "logo",
          source: "layered",
          label: "品牌 LOGO",
          assetId: brandAssetId,
          x: el.x,
          y: el.y,
          width: el.width ?? 18,
          fontSize: 22,
          fontWeight: "500",
          align: "left",
          letterSpacing: 0,
          modified: true,
          deleted: false,
          visible: true,
        });
        continue;
      }
      const { origBox: _ob, eraseBg: _eb, origText: _ot, ...rest } = el;
      layeredElements.push({
        ...rest,
        id: `layer-${layeredElements.length + 1}`,
        source: "layered",
        modified: true,
        deleted: false,
        visible: el.visible !== false,
      });
    }

    const updatedMod: DetailModuleInput = {
      ...mod,
      overlay: {
        ...mod.overlay,
        enabled: true,
        elements: layeredElements,
        elementsSourceAssetId: sourceId,
        cleanBaseAssetId: storedCleanBase.path,
        elementsVersion: OVERLAY_ELEMENTS_SCHEMA_VERSION,
      },
    };
    const composedOut = await composeDetailModuleImage({
      module: updatedMod,
      project,
      baseImage: cleanBaseBuffer,
      readAssetBuffer: async (assetId) => {
        if (studio.store.data.assets[assetId]?.ownerId !== user.id) return undefined;
        const loaded = await studio.store.readAsset(assetId).catch(() => undefined);
        return loaded?.buffer;
      },
    });
    const storedComposed = await studio.store.putAsset({
      buffer: composedOut.buffer,
      name: `${mod.id}-layered.png`,
      kind: "output",
      mime: "image/png",
      ownerId: user.id,
      source: "detail-composed",
    });

    await studio.store.mutate((data: Record<string, unknown>) => {
      const projects = data.detailProjects as Record<string, Record<string, unknown>>;
      const saved = projects[projectId];
      if (!saved) return;
      saved.modules = (saved.modules as DetailModuleInput[]).map((item) =>
        item.id === mod.id
          ? {
              ...updatedMod,
              composedAssetId: storedComposed.path,
            }
          : item,
      );
      saved.updatedAt = new Date().toISOString();
      saved.version = Number(saved.version || 0) + 1;
    });

    res.json({
      project: getDetailProject(studio.store, user, projectId),
      moduleId: mod.id,
      cleanBaseAssetId: storedCleanBase.path,
      composedAssetId: storedComposed.path,
      elements: layeredElements,
    });
    return true;
  }

  if (action === "export-psd" && req.method === "GET") {
    const scope = String(req.query.scope || "").trim();
    const readAssetBuffer = async (assetId: string) => {
      if (studio.store.data.assets[assetId]?.ownerId !== user.id) return undefined;
      const loaded = await studio.store.readAsset(assetId).catch(() => undefined);
      return loaded?.buffer;
    };
    const loadModuleBuffers = async (mod: DetailModuleInput) => {
      const selectedId =
        mod.selectedAssetId && studio.store.data.assets[mod.selectedAssetId]?.ownerId === user.id
          ? mod.selectedAssetId
          : undefined;
      const rawId = selectedId || latestDoneAssetForModule(project, mod.id);
      const cleanId =
        mod.overlay?.cleanBaseAssetId && studio.store.data.assets[mod.overlay.cleanBaseAssetId]?.ownerId === user.id
          ? mod.overlay.cleanBaseAssetId
          : undefined;
      const [rawBuf, cleanBuf] = await Promise.all([
        rawId ? readAssetBuffer(rawId) : Promise.resolve(undefined),
        cleanId ? readAssetBuffer(cleanId) : Promise.resolve(undefined),
      ]);
      return { module: mod, baseImage: rawBuf, cleanBaseImage: cleanBuf };
    };

    if (scope === "detail_merged" || scope === "detail_zip" || scope === "main_zip") {
      const enabledMods = (project.modules || []).filter(
        (m) => m.enabled !== false && m.type !== "parse_sheet",
      );
      const targetMods =
        scope === "main_zip"
          ? enabledMods.filter((m) => isMainModule(m))
          : enabledMods.filter((m) => !isMainModule(m));
      if (!targetMods.length) {
        fail(
          "EMPTY_EXPORT",
          scope === "main_zip" ? "暂无可导出的商品主图" : "暂无可导出的详情页分镜",
          422,
        );
      }
      const items = await Promise.all(targetMods.map(loadModuleBuffers));
      if (scope === "detail_merged") {
        const rawGap = req.query.gap;
        const screenGapPx =
          rawGap !== undefined && rawGap !== ""
            ? Number(rawGap)
            : Number((project as Record<string, any>).editorialConfig?.screenGapPx ?? 0);
        const rawGapColor = typeof req.query.gapColor === "string" ? req.query.gapColor.trim() : "";
        const screenGapColor = /^#[0-9a-fA-F]{6}$/.test(rawGapColor)
          ? rawGapColor.toUpperCase()
          : (project as Record<string, any>).editorialConfig?.screenGapColor;
        const merged = await renderMergedDetailPsd({
          project,
          items,
          ...(Number.isFinite(screenGapPx) ? { screenGapPx } : {}),
          ...(screenGapColor ? { screenGapColor } : {}),
          readAssetBuffer,
        });
        res.setHeader("Content-Type", "application/octet-stream");
        res.setHeader("Content-Disposition", `attachment; filename*=UTF-8''${encodeURIComponent(merged.fileName)}`);
        res.setHeader("Content-Length", String(merged.buffer.byteLength));
        res.end(merged.buffer);
        return true;
      }
      const zipRes = await buildScopedPsdZip({
        project,
        scopeLabel: scope === "main_zip" ? "整套主图" : "整套详情页",
        items,
        readAssetBuffer,
      });
      res.setHeader("Content-Type", "application/zip");
      res.setHeader("Content-Disposition", `attachment; filename*=UTF-8''${encodeURIComponent(zipRes.fileName)}`);
      res.setHeader("Content-Length", String(zipRes.buffer.byteLength));
      res.end(zipRes.buffer);
      return true;
    }

    const moduleId = String(req.query.moduleId || "").trim();
    const mod = (project.modules || []).find((m) => m.id === moduleId);
    if (!mod) fail("NOT_FOUND", "未找到对应的详情页分镜模块", 404);
    const loaded = await loadModuleBuffers(mod);
    const pkg = await renderModuleLayerPackage({
      module: mod,
      project,
      baseImage: loaded.baseImage,
      cleanBaseImage: loaded.cleanBaseImage,
      readAssetBuffer,
    });
    const fileName = `${sanitizeLayerFileName(project.name || "detail", "detail")}-${sanitizeLayerFileName(mod.name || mod.id, mod.id)}.psd`;
    res.setHeader("Content-Type", "application/octet-stream");
    res.setHeader("Content-Disposition", `attachment; filename*=UTF-8''${encodeURIComponent(fileName)}`);
    res.setHeader("Content-Length", String(pkg.psdBuffer.byteLength));
    res.end(pkg.psdBuffer);
    return true;
  }

  if (action === "compose" && req.method === "POST") {
    const input = parse(composeSchema, await readJson());
    const targets = (input.moduleId
      ? project.modules.filter((m) => m.id === input.moduleId)
      : project.modules.filter((m) => m.enabled !== false)
    ).filter((m) => m.type !== "parse_sheet");
    if (!targets.length) {
      fail("NOT_FOUND", "未找到可排版的详情页模块", 404);
    }
    const composed: Array<{
      moduleId: string;
      assetId: string;
      width: number;
      height: number;
      resetToVector?: boolean;
    }> = [];
    const productionMode = project.productionMode || "flatlay_ai";
    const pool =
      productionMode === "model_retouch"
        ? [...(project.assets?.person || []), ...(project.assets?.product || [])]
        : [...(project.assets?.product || []), ...(project.assets?.person || [])];
    const shouldRetouchRaw =
      input.autoRetouch === true ||
      (productionMode === "model_retouch" && input.autoRetouch !== false);
    let poolIndex = 0;
    for (const mod of targets) {
      const isPureData = PURE_DATA_TYPES.has(mod.type);
      const resetToVector =
        isPureData && (input.forceVector === true || mod.overlay?.elements === undefined);
      const selectedId =
        mod.selectedAssetId && studio.store.data.assets[mod.selectedAssetId]?.ownerId === user.id
          ? mod.selectedAssetId
          : undefined;
      const generatedId = selectedId || latestDoneAssetForModule(project, mod.id);
      const boundId =
        mod.asset_bindings?.person_asset_ids?.[0] ||
        mod.asset_bindings?.product_asset_ids?.[0];
      const fallbackId = !isPureData
        ? boundId || (pool.length ? pool[poolIndex++ % pool.length] : undefined)
        : undefined;
      const cleanId =
        mod.overlay?.cleanBaseAssetId && studio.store.data.assets[mod.overlay.cleanBaseAssetId]?.ownerId === user.id
          ? mod.overlay.cleanBaseAssetId
          : undefined;
      const sourceId = resetToVector ? undefined : cleanId || generatedId || fallbackId;
      let baseImage: Buffer | undefined;
      if (sourceId && studio.store.data.assets[sourceId]?.ownerId === user.id) {
        const read = await studio.store.readAsset(sourceId);
        if (read?.buffer) {
          // 仅对未经过 AI 底图生成的原始实拍图执行确定性商业棚拍精修
          baseImage =
            !cleanId && !generatedId && shouldRetouchRaw && !isPureData
              ? await retouchCommercialPhoto(read.buffer)
              : read.buffer;
        }
      }
      const rendered = await composeDetailModuleImage({
        module: mod,
        project,
        baseImage,
        forceVector: resetToVector,
        themeOverride: input.theme,
        readAssetBuffer: async (assetId) => {
          if (studio.store.data.assets[assetId]?.ownerId !== user.id) return undefined;
          const loaded = await studio.store.readAsset(assetId).catch(() => undefined);
          return loaded?.buffer;
        },
      });
      const stored = await studio.store.putAsset({
        buffer: rendered.buffer,
        name: resetToVector ? `${mod.id}-vector.png` : `${mod.id}-layered.png`,
        kind: "output",
        mime: "image/png",
        ownerId: user.id,
        source: resetToVector ? "detail-vector-data-card" : "detail-composed",
      });
      composed.push({
        moduleId: mod.id,
        assetId: stored.path,
        width: rendered.width,
        height: rendered.height,
        resetToVector,
      });
    }
    await studio.store.mutate((data: Record<string, unknown>) => {
      const projects = data.detailProjects as Record<string, Record<string, unknown>>;
      const saved = projects[projectId];
      const map = new Map(composed.map((item) => [item.moduleId, item]));
      saved.modules = (saved.modules as DetailModuleInput[]).map((mod) => {
        const item = map.get(mod.id);
        if (!item) return mod;
        const baseOverlay = {
          ...mod.overlay,
          enabled: mod.overlay?.enabled !== false,
          ...(input.theme ? { theme: input.theme } : {}),
        };
        if (item.resetToVector) {
          delete baseOverlay.elements;
          delete baseOverlay.elementsSourceAssetId;
          delete baseOverlay.cleanBaseAssetId;
        }
        return {
          ...mod,
          ...(item.resetToVector ? { selectedAssetId: item.assetId } : {}),
          composedAssetId: item.assetId,
          overlay: baseOverlay,
        };
      });
      saved.updatedAt = new Date().toISOString();
      saved.version = Number(saved.version || 0) + 1;
    });
    res.json({
      project: getDetailProject(studio.store, user, projectId),
      composed,
    });
    return true;
  }

  if (action === "export-zip" && req.method === "GET") {
    const rawPlatform = String(req.query.platform || "taobao");
    const allowedExportPlatforms: DetailPlatformPreset[] = [
      "taobao",
      "jd",
      "vipshop",
      "douyin",
      "xiaohongshu",
      "pdd",
      "wechat",
      "dewu",
      "overseas",
      "original",
    ];
    const platform: DetailPlatformPreset = allowedExportPlatforms.includes(
      rawPlatform as DetailPlatformPreset,
    )
      ? (rawPlatform as DetailPlatformPreset)
      : "taobao";
    const readAssetBuffer = async (assetId: string) => {
      if (studio.store.data.assets[assetId]?.ownerId !== user.id) return undefined;
      const loaded = await studio.store.readAsset(assetId).catch(() => undefined);
      return loaded?.buffer;
    };
    const assets: Array<{
      module: DetailModuleInput;
      buffer: Buffer;
      rawBaseBuffer?: Buffer;
      cleanBaseBuffer?: Buffer;
    }> = [];
    for (const mod of project.modules.filter((m) => m.enabled !== false)) {
      const selectedId =
        mod.selectedAssetId && studio.store.data.assets[mod.selectedAssetId]?.ownerId === user.id
          ? mod.selectedAssetId
          : undefined;
      const rawId = selectedId || latestDoneAssetForModule(project, mod.id);
      const cleanId =
        mod.overlay?.cleanBaseAssetId && studio.store.data.assets[mod.overlay.cleanBaseAssetId]?.ownerId === user.id
          ? mod.overlay.cleanBaseAssetId
          : undefined;
      const chosenId = mod.composedAssetId || rawId;
      if (!chosenId || studio.store.data.assets[chosenId]?.ownerId !== user.id) continue;
      const read = await studio.store.readAsset(chosenId);
      if (!read?.buffer) continue;
      let rawBaseBuffer: Buffer | undefined;
      let cleanBaseBuffer: Buffer | undefined;
      if (platform === "original" && mod.type !== "parse_sheet") {
        [rawBaseBuffer, cleanBaseBuffer] = await Promise.all([
          rawId ? readAssetBuffer(rawId) : Promise.resolve(undefined),
          cleanId ? readAssetBuffer(cleanId) : Promise.resolve(undefined),
        ]);
      }
      assets.push({ module: mod, buffer: read.buffer, rawBaseBuffer, cleanBaseBuffer });
    }
    if (!assets.length) {
      fail("EMPTY_EXPORT", "暂无可导出的成品图，请先生成底图或点击「刷新排版」", 422);
    }
    const rawGapQuery = req.query.gap;
    const screenGapPx =
      rawGapQuery !== undefined && rawGapQuery !== ""
        ? Number(rawGapQuery)
        : undefined;
    const rawGapColorQuery = typeof req.query.gapColor === "string" ? req.query.gapColor.trim() : "";
    const screenGapColor = /^#[0-9a-fA-F]{6}$/.test(rawGapColorQuery)
      ? rawGapColorQuery.toUpperCase()
      : undefined;
    const zip = await buildDetailPlatformExportZip({
      project,
      platform,
      assets,
      readAssetBuffer,
      ...(screenGapPx !== undefined && Number.isFinite(screenGapPx) ? { screenGapPx } : {}),
      ...(screenGapColor ? { screenGapColor } : {}),
    });
    res.setHeader("Content-Type", "application/zip");
    res.setHeader(
      "Content-Disposition",
      `attachment; filename*=UTF-8''${encodeURIComponent(zip.fileName)}`,
    );
    res.setHeader("Content-Length", String(zip.buffer.byteLength));
    res.end(zip.buffer);
    return true;
  }

  if (action === "qa" && req.method === "POST") {
    const enabled = project.modules.filter((m) => m.enabled !== false);
    const refId = project.assets?.product?.[0];
    let referenceBuffer: Buffer | undefined;
    if (refId && studio.store.data.assets[refId]?.ownerId === user.id) {
      const read = await studio.store.readAsset(refId).catch(() => undefined);
      referenceBuffer = read?.buffer;
    }
    const editorialFaceAnchorId = (project as Record<string, any>).editorialConfig?.faceAnchorAssetId as string | undefined;
    const faceAnchorId = resolveProjectFaceAnchorAssetId(project, studio.store, user.id);
    let faceAnchorBuffer: Buffer | undefined;
    if (faceAnchorId && studio.store.data.assets[faceAnchorId]?.ownerId === user.id) {
      const read = await studio.store.readAsset(faceAnchorId).catch(() => undefined);
      faceAnchorBuffer = read?.buffer;
    }
    const items: Record<string, MediaQaReport> = {};
    let pass = 0;
    let warn = 0;
    let failCount = 0;
    let totalScore = 0;
    for (const mod of enabled) {
      const selectedId =
        mod.selectedAssetId && studio.store.data.assets[mod.selectedAssetId]?.ownerId === user.id
          ? mod.selectedAssetId
          : undefined;
      const rawId = selectedId || latestDoneAssetForModule(project, mod.id);
      const chosenId = mod.composedAssetId || rawId;
      if (!chosenId || studio.store.data.assets[chosenId]?.ownerId !== user.id) {
        const missing: MediaQaReport = {
          score: 0,
          grade: "fail",
          summary: `${mod.name} 尚未生成图片，请生成底图或点击「刷新排版」`,
          checks: [
            {
              key: "missing",
              label: "成图状态",
              status: "fail",
              detail: "缺少可检测的成品图",
            },
          ],
        };
        items[mod.id] = missing;
        failCount++;
        continue;
      }
      const read = await studio.store.readAsset(chosenId);
      const isPureData = PURE_DATA_TYPES.has(mod.type);
      const main = isMainModule(mod);
      const textToCheck = [
        mod.content?.headline,
        mod.content?.subheadline,
        mod.content?.body,
        mod.overlay?.badgeText,
      ]
        .filter(Boolean)
        .join(" ");
      const report = await evaluateImageQa(read.buffer, {
        referenceBuffer: isPureData ? undefined : referenceBuffer,
        minWidth: 720,
        expectedRatio: main
          ? project.outputRatios?.main_image
          : project.outputRatios?.detail_page,
        textToCheck,
      });

      // 0 Token 512 维 ArcFace 人脸一致性自动检测（异常或无人脸时优雅跳过，不阻断原质检）
      if (faceAnchorBuffer && !isPureData && mod.type !== "parse_sheet") {
        const checkId = rawId || chosenId;
        if (checkId === faceAnchorId || (editorialFaceAnchorId && checkId === editorialFaceAnchorId)) {
          report.checks.push({
            key: "face_identity",
            label: "人脸一致性 (0 Token)",
            status: "pass",
            detail: "当前屏即全套基准人脸（100 分）",
          });
        } else {
          try {
            const rawRead =
              checkId === chosenId
                ? read
                : await studio.store.readAsset(checkId).catch(() => undefined);
            if (rawRead?.buffer?.length) {
              const faceRes = await verifyFaceIdentity(faceAnchorBuffer, rawRead.buffer);
              if (faceRes.detected) {
                report.checks.push({
                  key: "face_identity",
                  label: "人脸一致性 (0 Token)",
                  status: faceRes.status,
                  detail: faceRes.detail,
                });
                if (faceRes.status === "fail") {
                  report.grade = "fail";
                  report.score = Math.min(report.score, 62);
                  report.summary = `${mod.name} 人脸明显漂移（${faceRes.score} 分），建议点击「0 Token 物理锁脸」一键修正`;
                } else if (faceRes.status === "warn") {
                  if (report.grade === "pass") report.grade = "warn";
                  report.score = Math.min(report.score, 82);
                  report.summary = `${mod.name} 人脸轻微漂移（${faceRes.score} 分），可点击「0 Token 物理锁脸」增强锁定`;
                }
              }
            }
          } catch {
            // 推理模型首次不可用或单图异常时静默跳过，保障基础质检正常返回
          }
        }
      }

      items[mod.id] = report;
      totalScore += report.score;
      if (report.grade === "pass") pass++;
      else if (report.grade === "warn") warn++;
      else failCount++;
    }
    const total = enabled.length;
    res.json({
      summary: {
        total,
        pass,
        warn,
        fail: failCount,
        avgScore: total ? Math.round(totalScore / total) : 0,
      },
      items,
    });
    return true;
  }

  return false;
}
