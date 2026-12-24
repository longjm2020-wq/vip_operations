export type DetailOverlayElementKind = "text" | "badge" | "logo" | "divider";
export type DetailOverlayFontFamily = "sans" | "serif";
export type DetailOverlayElementRole =
  | "logo"
  | "brand"
  | "eyebrow"
  | "badge"
  | "headline"
  | "subheadline"
  | "body"
  | "price"
  | "divider"
  | "custom";

export interface DetailOverlayOrigBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface DetailOverlayElement {
  id: string;
  kind: DetailOverlayElementKind;
  role?: DetailOverlayElementRole;
  source?: "detected" | "custom" | "layered";
  label?: string;
  text?: string;
  origText?: string;
  assetId?: string;
  x: number;
  y: number;
  width?: number;
  height?: number;
  origBox?: DetailOverlayOrigBox;
  eraseBg?: string;
  modified?: boolean;
  deleted?: boolean;
  fontSize?: number;
  fontWeight?: string;
  fontFamily?: DetailOverlayFontFamily;
  color?: string;
  bgColor?: string;
  align?: "left" | "center" | "right";
  letterSpacing?: number;
  visible?: boolean;
}

export const OVERLAY_ELEMENTS_SCHEMA_VERSION: number;

export const MOBILE_READABLE_TYPOGRAPHY: {
  minFontSize: number;
  minBodyFontSize: number;
  headline: number;
  coverHeadline: number;
  subheadline: number;
  coverSubheadline: number;
  body: number;
  coverBody: number;
  badge: number;
  eyebrow: number;
  brand: number;
  price: number;
};

export function estimateTextBlockHeightPct(
  text: string,
  widthPct: number,
  fontSize: number,
  letterSpacing?: number,
  canvasHeight?: number,
): number;

export const OVERLAY_FONT_STACKS: Record<DetailOverlayFontFamily, string>;

export function measureCjkTextUnits(line: string): number;

export function estimateDetectedFontSize(params: {
  text: string;
  widthPct: number;
  heightPct: number;
  imageWidth?: number;
  imageHeight?: number;
}): number;

export function fitElementBoxForText(
  el: DetailOverlayElement,
  nextText: string,
): { x: number; width: number; fontSize?: number };

export function isElementEquivalentToOriginal(
  el: DetailOverlayElement | null | undefined,
): boolean;

export function isDetectedElementDirty(el: DetailOverlayElement | null | undefined): boolean;

export const DETAIL_OVERLAY_THEME_TOKENS: Record<
  string,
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
>;

export const OVERLAY_ROLE_LABELS: Record<DetailOverlayElementRole, string>;

export function buildDefaultOverlayElements(
  mod: any,
  project: any,
  themeOverride?: string,
): DetailOverlayElement[];

export function resolveModuleOverlayElements(
  mod: any,
  project: any,
  themeOverride?: string,
): DetailOverlayElement[];

export interface RegionLumaStats {
  meanLuma: number;
  p15Luma: number;
  p85Luma: number;
}

export function parseCssColor(color?: string | null): { r: number; g: number; b: number; a: number } | null;
export function relativeLuminance(r: number, g: number, b: number): number;
export function wcagContrastRatio(lumA: number, lumB: number): number;
export function isLightHexOrRgba(color?: string | null): boolean;
export function estimateElementBoxPct(el: DetailOverlayElement): DetailOverlayOrigBox;
export function resolveReadableTextStyle(
  sample: RegionLumaStats | null | undefined,
  options?: {
    themeKey?: string;
    kind?: DetailOverlayElementKind;
    role?: DetailOverlayElementRole;
    currentBgColor?: string;
  },
): { color: string; bgColor?: string; mode: string };
export function applyAutoContrastToElements(
  elements: DetailOverlayElement[],
  sampleFn: (box: DetailOverlayOrigBox, el: DetailOverlayElement) => RegionLumaStats | null | undefined,
  themeKey?: string,
  options?: { includePristineDetected?: boolean },
): { elements: DetailOverlayElement[]; changed: number };

export interface InkAwareBoxResult {
  rawX0: number;
  rawY0: number;
  rawX1: number;
  rawY1: number;
  inkX0: number;
  inkY0: number;
  inkX1: number;
  inkY1: number;
  stopTopLineY: number;
  stopBotLineY: number;
  stopLeftLineX: number;
  stopRightLineX: number;
  predBg: (px: number, py: number) => [number, number, number];
  inkThreshold: number;
}

export interface SeamlessErasePatchResult {
  rgba: Uint8ClampedArray;
  left: number;
  top: number;
  width: number;
  height: number;
}

export function expandInkAwareBox(
  pixels: Uint8Array | Uint8ClampedArray,
  width: number,
  height: number,
  channels: number,
  box: DetailOverlayOrigBox,
): InkAwareBoxResult;

export function refineDetectedOrigBoxPct(
  pixels: Uint8Array | Uint8ClampedArray,
  width: number,
  height: number,
  channels: number,
  box: DetailOverlayOrigBox,
): DetailOverlayOrigBox;

export function computeSeamlessErasePatch(
  pixels: Uint8Array | Uint8ClampedArray,
  width: number,
  height: number,
  channels: number,
  box: DetailOverlayOrigBox,
): SeamlessErasePatchResult | null;
