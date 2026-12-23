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
