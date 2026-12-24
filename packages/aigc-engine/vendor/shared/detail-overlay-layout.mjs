/**
 * 电商详情页第 3 步 · 矢量叠层默认布局共享引擎（前后端同源，确保预览与导出 1:1 对齐）。
 * 坐标系：x / y / width 均为相对于单屏画布的百分比（0..100），字号以 1200px 基准画布定义。
 */

export const DETAIL_OVERLAY_THEME_TOKENS = {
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

const PURE_DATA_TYPES = new Set(["material", "size", "fitting", "parse_sheet"]);
const EYEBROW_MAP = {
  hero: "01 / EDITORIAL",
  styling: "02 / LOOKBOOK",
  detail: "04 / CRAFTSMANSHIP",
  story: "05 / HERITAGE",
  model: "06 / GALLERY",
  ending: "07 / MAISON",
};

export const OVERLAY_ROLE_LABELS = {
  logo: "品牌 LOGO",
  brand: "品牌名",
  eyebrow: "眉标",
  badge: "角标",
  headline: "标题",
  subheadline: "副标题",
  body: "正文",
  price: "价格",
  divider: "装饰细线",
  custom: "自由文字",
};

function isMainModule(mod) {
  return String(mod?.id || "").startsWith("MAIN-") || mod?.type === "main";
}

/**
 * 移动端（375pt 逻辑屏宽）高可读字阶常量（基于 1200px 标准画布，缩放系数 ≈ 0.3125）。
 */
export const MOBILE_READABLE_TYPOGRAPHY = {
  minFontSize: 26,
  minBodyFontSize: 32,
  headline: 64,
  coverHeadline: 62,
  subheadline: 36,
  coverSubheadline: 34,
  body: 32,
  coverBody: 30,
  badge: 30,
  eyebrow: 26,
  brand: 32,
  price: 52,
};

/**
 * 根据文案长度、框宽、字号与字距估算文本块在画布中的真实百分比高度，防止大字号折行后重叠。
 */
export function estimateTextBlockHeightPct(
  text,
  widthPct,
  fontSize,
  letterSpacing = 0,
  canvasHeight = 1600,
) {
  const safeW = Math.max(8, Number(widthPct) || 50);
  const safeFont = Math.max(16, Number(fontSize) || 32);
  const boxPxW = (safeW / 100) * 1200;
  const effCharW = Math.max(1, safeFont + Math.max(0, Number(letterSpacing) || 0));
  const unitsPerLine = Math.max(2, (boxPxW / effCharW) * 0.96);
  const rawLines = String(text || "").split(/\r?\n/);
  let lineCount = 0;
  for (const rawLine of rawLines) {
    const units = measureCjkTextUnits(rawLine);
    lineCount += Math.max(1, Math.ceil(Math.max(0.1, units) / unitsPerLine));
  }
  const pxH = lineCount * safeFont * 1.38;
  return Math.round(((pxH / Math.max(800, Number(canvasHeight) || 1600)) * 100) * 10) / 10;
}

/**
 * 根据模块现有内容与项目品牌信息，生成高定杂志级、移动端高可读且防重叠的默认矢量元素列表。
 * 所有元素均标记 `source: "layered"` 且不带 `origBox`，拖动/改字/删隐零损底图。
 */
export function buildDefaultOverlayElements(mod, project, themeOverride) {
  if (!mod || PURE_DATA_TYPES.has(mod.type)) return [];
  const themeKey = themeOverride || mod.overlay?.theme || "morandi_orient";
  const t = DETAIL_OVERLAY_THEME_TOKENS[themeKey] || DETAIL_OVERLAY_THEME_TOKENS.morandi_orient;
  const defaultFontFamily = themeKey === "promo_bold" ? "sans" : "serif";
  const typo = MOBILE_READABLE_TYPOGRAPHY;
  const elements = [];
  const logoAllowed = isMainModule(mod) || mod.id === "DP-01" || mod.id === "DP-07";
  const brandAssetId = logoAllowed ? project?.assets?.brand?.[0] : undefined;
  const brandName = logoAllowed ? String(project?.brand?.name || "").trim() : "";
  const eyebrow = EYEBROW_MAP[mod.type] || "";
  const position = mod.overlay?.position === "top" ? "top" : "bottom";

  const headline = String(
    mod.content?.headline || (mod.type === "hero" ? project?.product?.name || "" : ""),
  ).trim();
  const subheadline = String(mod.content?.subheadline || "").trim();
  const body = String(mod.content?.body || "").trim();
  const badge = String(mod.overlay?.badgeText || "").trim();
  const price = String(mod.overlay?.priceText || "").trim();

  if (brandAssetId) {
    elements.push({
      id: "logo",
      kind: "logo",
      role: "logo",
      source: "layered",
      label: "品牌 LOGO",
      assetId: brandAssetId,
      x: 5.5,
      y: 4.5,
      width: 18,
      fontSize: typo.eyebrow,
      fontWeight: "500",
      align: "left",
      letterSpacing: 0,
      visible: true,
    });
  } else if (brandName) {
    elements.push({
      id: "brand",
      kind: "text",
      role: "brand",
      source: "layered",
      label: "品牌名",
      text: brandName,
      x: 5.5,
      y: 4.5,
      width: 40,
      fontSize: typo.brand,
      fontWeight: "500",
      fontFamily: defaultFontFamily,
      color: t.textPrimary,
      align: "left",
      letterSpacing: 4,
      visible: true,
    });
  }

  // 封面首屏未显式指定靠底时，采用右侧杂志留白区构图（按真实折行数动态顺移避免重叠）
  if (mod.type === "hero" && mod.overlay?.position !== "bottom") {
    let curY = 12;
    if (badge) {
      elements.push({
        id: "badge",
        kind: "badge",
        role: "badge",
        source: "layered",
        label: "角标",
        text: badge,
        x: 58,
        y: Math.round(curY * 10) / 10,
        width: 36,
        fontSize: typo.badge,
        fontWeight: "500",
        fontFamily: "sans",
        color: t.accentText,
        bgColor: t.accent,
        align: "right",
        letterSpacing: 2,
        visible: true,
      });
      curY += Math.max(4.4, estimateTextBlockHeightPct(badge, 36, typo.badge, 2) * 1.15) + 1.4;
    }
    if (headline) {
      const headW = 60;
      const headX = 34;
      elements.push({
        id: "headline",
        kind: "text",
        role: "headline",
        source: "layered",
        label: "主标题",
        text: headline,
        x: headX,
        y: Math.round(curY * 10) / 10,
        width: headW,
        fontSize: typo.coverHeadline,
        fontWeight: "600",
        fontFamily: defaultFontFamily,
        color: t.textPrimary,
        align: "right",
        letterSpacing: 1,
        visible: true,
      });
      curY += estimateTextBlockHeightPct(headline, headW, typo.coverHeadline, 1) + 1.6;
      elements.push({
        id: "divider-hero",
        kind: "divider",
        role: "divider",
        source: "layered",
        label: "装饰细线",
        x: 78,
        y: Math.round(curY * 10) / 10,
        width: 16,
        height: 0.25,
        color: t.divider,
        align: "right",
        visible: true,
      });
      curY += 2.0;
    }
    if (subheadline) {
      const subW = 60;
      elements.push({
        id: "subheadline",
        kind: "text",
        role: "subheadline",
        source: "layered",
        label: "副标题",
        text: subheadline,
        x: 34,
        y: Math.round(curY * 10) / 10,
        width: subW,
        fontSize: typo.coverSubheadline,
        fontWeight: "400",
        fontFamily: defaultFontFamily,
        color: t.textSecondary,
        align: "right",
        letterSpacing: 1,
        visible: true,
      });
      curY += estimateTextBlockHeightPct(subheadline, subW, typo.coverSubheadline, 1) + 1.4;
    }
    if (body) {
      const bodyW = 58;
      elements.push({
        id: "body",
        kind: "text",
        role: "body",
        source: "layered",
        label: "正文",
        text: body,
        x: 36,
        y: Math.round(curY * 10) / 10,
        width: bodyW,
        fontSize: typo.coverBody,
        fontWeight: "400",
        fontFamily: defaultFontFamily,
        color: t.textSecondary,
        align: "right",
        letterSpacing: 0,
        visible: true,
      });
      curY += estimateTextBlockHeightPct(body, bodyW, typo.coverBody, 0) + 1.5;
    }
    if (price) {
      elements.push({
        id: "price",
        kind: "text",
        role: "price",
        source: "layered",
        label: "价格",
        text: price,
        x: 48,
        y: Math.round(curY * 10) / 10,
        width: 46,
        fontSize: typo.price,
        fontWeight: "600",
        fontFamily: defaultFontFamily,
        color: t.accent,
        align: "right",
        letterSpacing: 0,
        visible: true,
      });
    }
    return elements;
  }

  if (eyebrow && (brandName || brandAssetId || headline || subheadline)) {
    elements.push({
      id: "eyebrow",
      kind: "text",
      role: "eyebrow",
      source: "layered",
      label: "眉标",
      text: eyebrow,
      x: 48,
      y: 4.5,
      width: 46.5,
      fontSize: typo.eyebrow,
      fontWeight: "400",
      fontFamily: "sans",
      color: t.accent,
      align: "right",
      letterSpacing: 2,
      visible: true,
    });
  }

  const stack = [];
  if (badge) {
    stack.push({
      id: "badge",
      kind: "badge",
      role: "badge",
      source: "layered",
      label: "角标",
      text: badge,
      width: 34,
      fontSize: typo.badge,
      fontWeight: "500",
      fontFamily: "sans",
      color: t.accentText,
      bgColor: t.accent,
      align: "center",
      letterSpacing: 2,
      estHeight: Math.max(4.6, estimateTextBlockHeightPct(badge, 34, typo.badge, 2) * 1.15),
    });
  }
  if (headline) {
    stack.push({
      id: "headline",
      kind: "text",
      role: "headline",
      source: "layered",
      label: "主标题",
      text: headline,
      width: 88,
      fontSize: typo.headline,
      fontWeight: "600",
      fontFamily: defaultFontFamily,
      color: t.textPrimary,
      align: "left",
      letterSpacing: 1,
      estHeight: estimateTextBlockHeightPct(headline, 88, typo.headline, 1),
    });
    stack.push({
      id: `divider-${mod.id || "sec"}`,
      kind: "divider",
      role: "divider",
      source: "layered",
      label: "装饰细线",
      width: 16,
      height: 0.25,
      color: t.divider,
      align: "left",
      estHeight: 1.5,
    });
  }
  if (subheadline) {
    stack.push({
      id: "subheadline",
      kind: "text",
      role: "subheadline",
      source: "layered",
      label: "副标题",
      text: subheadline,
      width: 88,
      fontSize: typo.subheadline,
      fontWeight: "400",
      fontFamily: defaultFontFamily,
      color: t.textSecondary,
      align: "left",
      letterSpacing: 1,
      estHeight: estimateTextBlockHeightPct(subheadline, 88, typo.subheadline, 1),
    });
  }
  if (body) {
    stack.push({
      id: "body",
      kind: "text",
      role: "body",
      source: "layered",
      label: "正文",
      text: body,
      width: 88,
      fontSize: typo.body,
      fontWeight: "400",
      fontFamily: defaultFontFamily,
      color: t.textSecondary,
      align: "left",
      letterSpacing: 0,
      estHeight: estimateTextBlockHeightPct(body, 88, typo.body, 0),
    });
  }
  if (price) {
    stack.push({
      id: "price",
      kind: "text",
      role: "price",
      source: "layered",
      label: "价格",
      text: price,
      width: 48,
      fontSize: typo.price,
      fontWeight: "600",
      fontFamily: defaultFontFamily,
      color: t.accent,
      align: "left",
      letterSpacing: 0,
      estHeight: estimateTextBlockHeightPct(price, 48, typo.price, 0),
    });
  }

  if (stack.length) {
    const gapPct = 1.4;
    const totalH = stack.reduce((sum, item) => sum + item.estHeight, 0) + (stack.length - 1) * gapPct;
    let curY = position === "top" ? 13 : Math.max(16, 94 - totalH);
    for (const item of stack) {
      const { estHeight, ...rest } = item;
      elements.push({
        ...rest,
        x: 5.5,
        y: Math.round(curY * 10) / 10,
        visible: true,
      });
      curY += estHeight + gapPct;
    }
  }

  return elements;
}

/** 获取模块当前有效的矢量叠加元素列表（已自定义则直接复用，否则生成默认布局）。 */
export function resolveModuleOverlayElements(mod, project, themeOverride) {
  if (Array.isArray(mod?.overlay?.elements)) {
    return mod.overlay.elements;
  }
  return buildDefaultOverlayElements(mod, project, themeOverride);
}

/**
 * 元素识别缓存与字体排版算法版本号（递增后前端对无脏编辑的旧缓存自动静默升级）。
 */
export const OVERLAY_ELEMENTS_SCHEMA_VERSION = 3;

/**
 * 前后端同源的中文字体栈（无衬线黑体 / 衬线宋体），确保预览与导出字体观感一致。
 */
export const OVERLAY_FONT_STACKS = {
  sans: '"Noto Sans SC", "Noto Sans CJK SC", "Source Han Sans SC", "PingFang SC", "Microsoft YaHei", "WenQuanYi Micro Hei", sans-serif',
  serif: '"Noto Serif SC", "Noto Serif CJK SC", "Source Han Serif SC", "STZhongsong", "Songti SC", "STSong", "SimSun", Georgia, serif',
};

const NARROW_ASCII_RE = /[\s.,:;!'|iIl]/;
const CJK_PUNCT_RE = /[，。、；：！？（）【】《》“”‘’]/;

/**
 * 统计单行文字的等效全角宽度单位，用于精准字号估算与防折行扩框。
 */
export function measureCjkTextUnits(line) {
  let units = 0;
  for (const ch of String(line || "")) {
    const code = ch.codePointAt(0) ?? 0;
    if (code <= 0x7f) {
      units += NARROW_ASCII_RE.test(ch) ? 0.38 : 0.58;
    } else if (CJK_PUNCT_RE.test(ch)) {
      units += 0.85;
    } else {
      units += 1.0;
    }
  }
  return units;
}

/**
 * 结合原图真实宽高比、文字框宽高及字符等效宽度反推识别元素字号（1200px 基准画布）。
 * 避免模型框高略大于实际字高时推算出虚高字号，导致稍作编辑即折行截断。
 */
export function estimateDetectedFontSize({ text, widthPct, heightPct, imageWidth, imageHeight }) {
  const normH =
    imageWidth > 0 && imageHeight > 0 ? 1200 * (imageHeight / imageWidth) : 1600;
  const rawLines = String(text || "").split(/\r?\n/).filter((l) => l.length > 0);
  const lines = rawLines.length ? rawLines : [String(text || "")];
  const lineCount = Math.max(1, lines.length);
  const maxUnits = Math.max(1, ...lines.map(measureCjkTextUnits));
  const boxPxW = (Math.max(2, Number(widthPct) || 20) / 100) * 1200;
  const boxPxH = (Math.max(1, Number(heightPct) || 4) / 100) * normH;
  const byHeight =
    lineCount === 1 ? boxPxH / 1.12 : boxPxH / (lineCount * 1.35 - 0.25);
  const byWidth = (boxPxW / maxUnits) * 0.92;
  const raw = Math.min(byHeight, byWidth);
  return Math.round(Math.max(24, Math.min(96, raw)));
}

/**
 * 根据新文本长度按对齐方式锁定锚点并自动扩宽（绝不改动 origBox）。
 * - right: 锁定右边界向左延展
 * - center: 锁定水平中心向两侧延展
 * - left: 锁定左边界向右延展
 */
export function fitElementBoxForText(el, nextText) {
  const curX = Number(el?.x || 0);
  const curW = Number(el?.width ?? (el?.kind === "badge" ? 28 : 60));
  const round2 = (v) => Math.round(v * 100) / 100;
  const textStr = String(nextText ?? "");
  if (!textStr || el?.kind === "logo") {
    return { x: round2(curX), width: round2(curW) };
  }
  const fontSize = Number(el?.fontSize || 32);
  const letterSpacing = Number(el?.letterSpacing || 0);
  const lines = textStr.split(/\r?\n/);
  const maxUnits = Math.max(0, ...lines.map(measureCjkTextUnits));
  if (maxUnits <= 0) {
    return { x: round2(curX), width: round2(curW) };
  }
  const textPx = maxUnits * fontSize + Math.max(0, maxUnits - 1) * letterSpacing;
  const extraPx = el?.kind === "badge" ? fontSize * 2.0 : 12;
  const neededW = ((textPx * 1.10 + extraPx) / 1200) * 100;
  if (neededW <= curW) {
    return { x: round2(curX), width: round2(curW) };
  }

  let nextX = curX;
  let nextW = curW;
  const align = el?.align === "right" ? "right" : el?.align === "center" ? "center" : "left";
  if (align === "right") {
    const rightEdge = Math.min(98, curX + curW);
    nextW = Math.min(rightEdge - 2, Math.max(curW, neededW));
    nextX = Math.max(2, rightEdge - nextW);
  } else if (align === "center") {
    const center = curX + curW / 2;
    nextW = Math.min(96, Math.max(curW, neededW));
    nextX = Math.max(2, Math.min(98 - nextW, center - nextW / 2));
  } else {
    nextW = Math.min(98 - curX, Math.max(curW, neededW));
    nextX = curX;
  }
  const out = { x: round2(nextX), width: round2(nextW) };
  // 长文本优先正常折行，仅对较短单行标题/角标温和缩字且硬锁 ≥ 26px 移动端可读底线
  if (!textStr.includes("\n") && el?.kind !== "logo" && neededW > nextW + 0.2) {
    if (el?.kind === "badge" || maxUnits <= 16) {
      const fittedFontSize = Math.round(
        Math.max(MOBILE_READABLE_TYPOGRAPHY.minFontSize, Math.max(fontSize * 0.82, fontSize * (nextW / neededW))),
      );
      if (fittedFontSize < fontSize) {
        out.fontSize = fittedFontSize;
      }
    }
  }
  return out;
}

/**
 * 判断已编辑的原图识别元素是否与原图文字和原始坐标等效（用于自动还原无损原图态）。
 */
export function isElementEquivalentToOriginal(el) {
  if (!el || typeof el !== "object") return false;
  if (el.source !== "detected") return false;
  if (el.deleted || el.visible === false) return false;
  if (String(el.text ?? "") !== String(el.origText ?? "")) return false;
  if (el.origBox && typeof el.origBox === "object") {
    const dx = Math.abs(Number(el.x || 0) - Number(el.origBox.x || 0));
    const dy = Math.abs(Number(el.y || 0) - Number(el.origBox.y || 0));
    const dw = Math.abs(Number(el.width ?? el.origBox.width ?? 0) - Number(el.origBox.width || 0));
    if (dx > 0.15 || dy > 0.15 || dw > 0.15) return false;
  }
  return true;
}

/**
 * 判断原图识别元素是否已被用户改动、隐藏或删除（决定是否绘制原位擦除补丁）。
 */
export function isDetectedElementDirty(el) {
  if (!el || typeof el !== "object") return false;
  if (el.source === "detected") {
    return Boolean(el.deleted || el.visible === false || el.modified);
  }
  return Boolean(el.origBox);
}

/**
 * 解析 CSS 颜色字符串为 RGB(0..255) 与 Alpha(0..1)，支持 #RGB/#RRGGBB/rgb()/rgba()。
 */
export function parseCssColor(color) {
  const s = String(color || "").trim();
  if (!s) return null;
  const hex6 = /^#([0-9a-fA-F]{2})([0-9a-fA-F]{2})([0-9a-fA-F]{2})(?:[0-9a-fA-F]{2})?$/.exec(s);
  if (hex6) {
    return {
      r: parseInt(hex6[1], 16),
      g: parseInt(hex6[2], 16),
      b: parseInt(hex6[3], 16),
      a: 1,
    };
  }
  const hex3 = /^#([0-9a-fA-F])([0-9a-fA-F])([0-9a-fA-F])$/.exec(s);
  if (hex3) {
    return {
      r: parseInt(hex3[1] + hex3[1], 16),
      g: parseInt(hex3[2] + hex3[2], 16),
      b: parseInt(hex3[3] + hex3[3], 16),
      a: 1,
    };
  }
  const rgba = /^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*(?:,\s*(0|1|0?\.\d+)\s*)?\)$/i.exec(s);
  if (rgba) {
    return {
      r: Math.min(255, Math.max(0, Number(rgba[1]))),
      g: Math.min(255, Math.max(0, Number(rgba[2]))),
      b: Math.min(255, Math.max(0, Number(rgba[3]))),
      a: rgba[4] !== undefined ? Math.min(1, Math.max(0, Number(rgba[4]))) : 1,
    };
  }
  return null;
}

/**
 * 计算 sRGB 颜色的 WCAG 2.1 相对亮度（0 = 纯黑, 1 = 纯白）。
 */
export function relativeLuminance(r, g, b) {
  const linearize = (v) => {
    const s = Math.max(0, Math.min(255, Number(v) || 0)) / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * linearize(r) + 0.7152 * linearize(g) + 0.0722 * linearize(b);
}

/**
 * 计算两个相对亮度值之间的 WCAG 2.1 对比度（1.0 .. 21.0）。
 */
export function wcagContrastRatio(lumA, lumB) {
  const l1 = Math.max(Number(lumA) || 0, Number(lumB) || 0);
  const l2 = Math.min(Number(lumA) || 0, Number(lumB) || 0);
  return (l1 + 0.05) / (l2 + 0.05);
}

/**
 * 判断 CSS 颜色是否属于浅色系（用于前端与服务端 SVG 自动匹配克制的反向护读微描边/投影）。
 */
export function isLightHexOrRgba(color) {
  const parsed = parseCssColor(color);
  if (!parsed) return false;
  return relativeLuminance(parsed.r, parsed.g, parsed.b) >= 0.42;
}

/**
 * 估算元素在画布上的百分比边界框，供前端 Canvas 与服务端 Sharp 采样局部底图明暗。
 */
export function estimateElementBoxPct(el) {
  const x = Math.max(0, Math.min(98, Number(el?.x || 0)));
  const y = Math.max(0, Math.min(98, Number(el?.y || 0)));
  const width = Math.max(2, Math.min(100 - x, Number(el?.width ?? (el?.kind === "badge" ? 28 : 60))));
  if (el?.kind === "divider") {
    return { x, y: Math.max(0, y - 0.8), width, height: Math.max(1.8, Number(el?.height || 0.25) + 1.6) };
  }
  if (el?.height && Number(el.height) > 0.5) {
    return { x, y, width, height: Math.min(100 - y, Number(el.height)) };
  }
  const fontSize = Number(el?.fontSize || 32);
  const letterSpacing = Number(el?.letterSpacing || 0);
  const text = String(el?.text || "");
  if (el?.kind === "badge") {
    const hPct = ((fontSize * 1.9) / 1600) * 100;
    return { x, y, width, height: Math.max(2.5, Math.min(100 - y, hPct)) };
  }
  const pxW = (width / 100) * 1200;
  const charW = Math.max(1, fontSize + Math.max(0, letterSpacing));
  const maxUnits = Math.max(2, (pxW / charW) * 1.04);
  const rawLines = text ? text.split(/\r?\n/) : [""];
  let totalLines = 0;
  for (const ln of rawLines) {
    totalLines += Math.max(1, Math.ceil(measureCjkTextUnits(ln) / maxUnits));
  }
  totalLines = Math.min(8, Math.max(1, totalLines));
  const estPxH = totalLines * fontSize * 1.35 + 8;
  // 按 3:4 标准竖屏 (1200×1600) 估算高度百分比
  const hPct = (estPxH / 1600) * 100;
  return { x, y, width, height: Math.max(2.8, Math.min(100 - y, hPct)) };
}

/**
 * 基于局部底图像素明暗统计（0..255），计算符合 WCAG 高对比度要求的元素文字/细线/角标配色。
 * - 均匀深色底：纯净浅米白字 + 透明底
 * - 均匀浅色底：深炭墨黑字 + 透明底（强调色对比不足时自动加深）
 * - 跨明暗高反差交界区（如同时压在浅墙与深色裙摆上）：自动切换高对比字色并叠加克制柔雾衬底
 */
export function resolveReadableTextStyle(sample, options = {}) {
  const themeKey = options.themeKey || "morandi_orient";
  const tokens = DETAIL_OVERLAY_THEME_TOKENS[themeKey] || DETAIL_OVERLAY_THEME_TOKENS.morandi_orient;
  const kind = options.kind || "text";
  const role = options.role || "custom";

  const meanLuma = Number.isFinite(Number(sample?.meanLuma)) ? Number(sample.meanLuma) : 200;
  const p15Luma = Number.isFinite(Number(sample?.p15Luma)) ? Number(sample.p15Luma) : meanLuma;
  const p85Luma = Number.isFinite(Number(sample?.p85Luma)) ? Number(sample.p85Luma) : meanLuma;
  const spread = Math.max(0, p85Luma - p15Luma);
  const bgLum = relativeLuminance(meanLuma, meanLuma, meanLuma);

  if (kind === "badge") {
    const curBg = parseCssColor(options.currentBgColor || tokens.accent);
    const curBgLum = curBg ? relativeLuminance(curBg.r, curBg.g, curBg.b) : 0.1;
    const contrast = wcagContrastRatio(curBgLum, bgLum);
    if (contrast >= 2.4 && spread < 80) {
      const textOnCur = curBgLum < 0.35 ? "#FAF8F4" : "#181614";
      return { color: textOnCur, bgColor: options.currentBgColor || tokens.accent, mode: "keep" };
    }
    if (meanLuma < 140) {
      return { color: "#181614", bgColor: "#F8F5F0", mode: "dark-bg" };
    }
    return { color: "#FAF8F4", bgColor: "#1C1917", mode: "light-bg" };
  }

  const isSplitZone = spread >= 75;
  const isUniformDark = !isSplitZone && meanLuma < 128 && p85Luma < 175;
  const isAccentRole = role === "eyebrow" || role === "price";
  const isSecondaryRole = role === "subheadline" || role === "body";

  if (kind === "divider") {
    if (isSplitZone) {
      return { color: meanLuma < 145 ? "#FAF8F4" : "rgba(24,22,20,0.72)", bgColor: undefined, mode: "split" };
    }
    if (isUniformDark) {
      return { color: "rgba(250,248,244,0.72)", bgColor: undefined, mode: "dark-bg" };
    }
    return { color: "rgba(24,22,20,0.52)", bgColor: undefined, mode: "light-bg" };
  }

  if (isSplitZone) {
    // 跨浅墙与深衣交界区：仅靠单一字色无法同时看清，必须配合克制柔雾衬底保证 WCAG ≥ 7:1
    if (meanLuma < 145) {
      return {
        color: isAccentRole ? "#F6E9D7" : isSecondaryRole ? "#F5F2EC" : "#FFFFFF",
        bgColor: "rgba(20,18,16,0.54)",
        mode: "split-dark",
      };
    }
    return {
      color: isAccentRole ? "#5C341F" : isSecondaryRole ? "#2D2925" : "#161412",
      bgColor: "rgba(248,245,240,0.82)",
      mode: "split-light",
    };
  }

  if (isUniformDark) {
    return {
      color: isAccentRole ? "#F5E8D8" : isSecondaryRole ? "#EDEAE4" : "#FAF8F4",
      bgColor: undefined,
      mode: "dark-bg",
    };
  }

  // 均匀浅色底（或亮部占优的轻度过渡区）
  let accentColor = tokens.accent;
  const parsedAccent = parseCssColor(accentColor);
  if (parsedAccent) {
    const accentLum = relativeLuminance(parsedAccent.r, parsedAccent.g, parsedAccent.b);
    if (wcagContrastRatio(accentLum, bgLum) < 4.5) {
      accentColor = bgLum > 0.35 ? "#5C341F" : "#FAF8F4";
    }
  } else {
    accentColor = "#181614";
  }

  const useLightForMidDark = meanLuma < 138;
  if (useLightForMidDark) {
    return {
      color: isAccentRole ? "#F5E8D8" : isSecondaryRole ? "#F2EFE9" : "#FFFFFF",
      bgColor: p85Luma >= 180 ? "rgba(20,18,16,0.48)" : undefined,
      mode: "dark-bg",
    };
  }

  return {
    color: isAccentRole ? accentColor : isSecondaryRole ? "#2F2B27" : "#181614",
    bgColor: undefined,
    mode: "light-bg",
  };
}

/**
 * 对一组叠层元素执行自动高对比度适配（跳过 LOGO 与未改动的原图检测热区）。
 */
export function applyAutoContrastToElements(elements, sampleFn, themeKey = "morandi_orient", options = {}) {
  const list = Array.isArray(elements) ? elements : [];
  let changed = 0;
  const next = list.map((el) => {
    if (!el || el.deleted === true || el.visible === false || el.kind === "logo") return el;
    if (el.source === "detected" && !el.modified && !options.includePristineDetected) return el;
    const box = estimateElementBoxPct(el);
    const sample = typeof sampleFn === "function" ? sampleFn(box, el) : null;
    if (!sample) return el;
    const styled = resolveReadableTextStyle(sample, {
      themeKey,
      kind: el.kind,
      role: el.role,
      currentBgColor: el.bgColor,
    });
    const nextColor = styled.color;
    const nextBg = el.kind === "badge" ? styled.bgColor : styled.bgColor;
    const colorDiff = nextColor !== el.color;
    const bgDiff = (nextBg || undefined) !== (el.bgColor || undefined);
    if (!colorDiff && !bgDiff) return el;
    changed++;
    const updated = { ...el, color: nextColor };
    if (nextBg) updated.bgColor = nextBg;
    else delete updated.bgColor;
    return updated;
  });
  return { elements: next, changed };
}
