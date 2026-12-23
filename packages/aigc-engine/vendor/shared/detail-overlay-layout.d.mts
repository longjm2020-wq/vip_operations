export type DetailOverlayElementKind = "text" | "badge" | "logo";
export type DetailOverlayElementRole =
  | "logo"
  | "brand"
  | "eyebrow"
  | "badge"
  | "headline"
  | "subheadline"
  | "body"
  | "price"
  | "custom";

export interface DetailOverlayElement {
  id: string;
  kind: DetailOverlayElementKind;
  role?: DetailOverlayElementRole;
  text?: string;
  assetId?: string;
  x: number;
  y: number;
  width?: number;
  fontSize?: number;
  fontWeight?: string;
  color?: string;
  bgColor?: string;
  align?: "left" | "center" | "right";
  letterSpacing?: number;
  visible?: boolean;
}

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
