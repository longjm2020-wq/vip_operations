/**
 * 电商详情页第 3 步 · 矢量叠层默认布局共享引擎（前后端同源，确保预览与导出 1:1 对齐）。
 * 坐标系：x / y / width 均为相对于单屏画布的百分比（0..100），字号以 1200px 基准画布定义。
 */

export const DETAIL_OVERLAY_THEME_TOKENS = {
  morandi_orient: {
    canvasBg: "#F4F1EC",
    panelBg: "rgba(251,249,245,0.94)",
    panelBorder: "rgba(140,90,60,0.22)",
    textPrimary: "#24211E",
    textSecondary: "#6C665F",
    accent: "#8C5A3C",
    accentText: "#FBF9F5",
    rowAlt: "#EBE5DC",
    gradientTop: "rgba(244,241,236,0)",
    gradientBottom: "rgba(244,241,236,0.95)",
    divider: "rgba(140,90,60,0.18)",
  },
  editorial_light: {
    canvasBg: "#F7F5F2",
    panelBg: "rgba(255,255,255,0.92)",
    panelBorder: "rgba(24,24,27,0.08)",
    textPrimary: "#18181B",
    textSecondary: "#52525B",
    accent: "#18181B",
    accentText: "#FFFFFF",
    rowAlt: "#F1EFEA",
    gradientTop: "rgba(255,255,255,0)",
    gradientBottom: "rgba(247,245,242,0.96)",
    divider: "rgba(24,24,27,0.1)",
  },
  editorial_dark: {
    canvasBg: "#111216",
    panelBg: "rgba(20,22,28,0.88)",
    panelBorder: "rgba(255,255,255,0.12)",
    textPrimary: "#F4F4F5",
    textSecondary: "#A1A1AA",
    accent: "#E4E4E7",
    accentText: "#111216",
    rowAlt: "rgba(255,255,255,0.04)",
    gradientTop: "rgba(17,18,22,0)",
    gradientBottom: "rgba(17,18,22,0.95)",
    divider: "rgba(255,255,255,0.1)",
  },
  minimal_luxury: {
    canvasBg: "#FBF9F6",
    panelBg: "rgba(251,249,246,0.9)",
    panelBorder: "rgba(120,98,74,0.16)",
    textPrimary: "#2B2620",
    textSecondary: "#6B6257",
    accent: "#7C5F42",
    accentText: "#FFFFFF",
    rowAlt: "#F3EEE7",
    gradientTop: "rgba(251,249,246,0)",
    gradientBottom: "rgba(251,249,246,0.96)",
    divider: "rgba(120,98,74,0.14)",
  },
  promo_bold: {
    canvasBg: "#FFFFFF",
    panelBg: "rgba(255,255,255,0.96)",
    panelBorder: "rgba(194,65,12,0.18)",
    textPrimary: "#18181B",
    textSecondary: "#52525B",
    accent: "#B45309",
    accentText: "#FFFFFF",
    rowAlt: "#FEF3C7",
    gradientTop: "rgba(255,255,255,0)",
    gradientBottom: "rgba(255,255,255,0.96)",
    divider: "rgba(24,24,27,0.1)",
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
  custom: "自由文字",
};

function isMainModule(mod) {
  return String(mod?.id || "").startsWith("MAIN-") || mod?.type === "main";
}

/**
 * 根据模块现有内容与项目品牌信息，生成可自由选中编辑与拖拽移动的默认矢量叠加元素列表。
 */
export function buildDefaultOverlayElements(mod, project, themeOverride) {
  if (!mod || PURE_DATA_TYPES.has(mod.type)) return [];
  const themeKey = themeOverride || mod.overlay?.theme || "morandi_orient";
  const t = DETAIL_OVERLAY_THEME_TOKENS[themeKey] || DETAIL_OVERLAY_THEME_TOKENS.morandi_orient;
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
      assetId: brandAssetId,
      x: 5.5,
      y: 3.5,
      width: 18,
      fontSize: 22,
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
      text: brandName,
      x: 5.5,
      y: 4.5,
      width: 42,
      fontSize: 22,
      fontWeight: "500",
      color: t.textPrimary,
      align: "left",
      letterSpacing: 4,
      visible: true,
    });
  }

  if (eyebrow && (brandName || brandAssetId || headline || subheadline)) {
    elements.push({
      id: "eyebrow",
      kind: "text",
      role: "eyebrow",
      text: eyebrow,
      x: 52,
      y: 4.5,
      width: 42.5,
      fontSize: 18,
      fontWeight: "400",
      color: t.accent,
      align: "right",
      letterSpacing: 3,
      visible: true,
    });
  }

  const stack = [];
  if (badge) {
    stack.push({
      id: "badge",
      kind: "badge",
      role: "badge",
      text: badge,
      width: 28,
      fontSize: 20,
      fontWeight: "500",
      color: t.accentText,
      bgColor: t.accent,
      align: "center",
      letterSpacing: 2,
      estHeight: 4.5,
    });
  }
  if (headline) {
    stack.push({
      id: "headline",
      kind: "text",
      role: "headline",
      text: headline,
      width: 84,
      fontSize: 54,
      fontWeight: "600",
      color: t.textPrimary,
      align: "left",
      letterSpacing: 1,
      estHeight: headline.length > 12 ? 9.5 : 5.5,
    });
  }
  if (subheadline) {
    stack.push({
      id: "subheadline",
      kind: "text",
      role: "subheadline",
      text: subheadline,
      width: 82,
      fontSize: 27,
      fontWeight: "400",
      color: t.textSecondary,
      align: "left",
      letterSpacing: 1,
      estHeight: 4.2,
    });
  }
  if (body) {
    stack.push({
      id: "body",
      kind: "text",
      role: "body",
      text: body,
      width: 84,
      fontSize: 24,
      fontWeight: "400",
      color: t.textSecondary,
      align: "left",
      letterSpacing: 0,
      estHeight: body.length > 26 ? 6.5 : 3.8,
    });
  }
  if (price) {
    stack.push({
      id: "price",
      kind: "text",
      role: "price",
      text: price,
      width: 40,
      fontSize: 42,
      fontWeight: "600",
      color: t.accent,
      align: "left",
      letterSpacing: 0,
      estHeight: 5,
    });
  }

  if (stack.length) {
    const totalH = stack.reduce((sum, item) => sum + item.estHeight, 0) + (stack.length - 1) * 1.2;
    let curY = position === "top" ? 13 : Math.max(18, 94 - totalH);
    for (const item of stack) {
      const { estHeight, ...rest } = item;
      elements.push({
        ...rest,
        x: 5.5,
        y: Math.round(curY * 10) / 10,
        visible: true,
      });
      curY += estHeight + 1.2;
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
export const OVERLAY_ELEMENTS_SCHEMA_VERSION = 2;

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
  const byWidth = (boxPxW / maxUnits) * 0.94;
  const raw =
    lineCount === 1 && maxUnits >= 2.5
      ? Math.min(byHeight, byWidth)
      : Math.min(byHeight, byWidth * 1.05);
  return Math.round(Math.max(14, Math.min(96, raw)));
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
  const neededW = ((textPx * 1.06 + extraPx) / 1200) * 100;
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
  if (!textStr.includes("\n") && el?.kind !== "logo" && neededW > nextW + 0.2) {
    const fittedFontSize = Math.round(
      Math.max(12, Math.max(fontSize * 0.72, fontSize * (nextW / neededW))),
    );
    if (fittedFontSize < fontSize) {
      out.fontSize = fittedFontSize;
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
