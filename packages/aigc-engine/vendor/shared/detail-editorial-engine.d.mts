export interface DetailCategoryTemplate {
  id: "apparel" | "jewelry" | "beauty" | "electronics" | "home" | "food";
  label: string;
  defaultStylePreset: string;
  slotLabels: { front: string; back: string; side: string; detail: string };
  specTitle: string;
  specPlaceholders: string[];
  sceneStillDirective: string;
  compactModules: Array<{ id: string; name: string; type: string; shot: string; angle: string }> | null;
}

export const DETAIL_CATEGORY_TEMPLATES: Record<DetailCategoryTemplate["id"], DetailCategoryTemplate>;
export function resolveCategoryTemplate(categoryId?: string): DetailCategoryTemplate;

export interface DetailPlatformPresetSpec {
  id: string;
  label: string;
  shortDesc: string;
  detailWidth: number;
  maxSliceHeight: number;
  mainSize: [number, number];
  mainMaxBytes: number;
  ratios: { parse_sheet: string; detail_page: string; main_image: string };
  recommendedDetailCount: string;
  recommendedMainCount: number;
  focus: string;
}

export const DETAIL_PLATFORM_PRESETS: Record<
  | "taobao"
  | "jd"
  | "vipshop"
  | "douyin"
  | "xiaohongshu"
  | "pdd"
  | "wechat"
  | "dewu"
  | "overseas",
  DetailPlatformPresetSpec
>;

export interface VisualStylePresetSpec {
  id: string;
  label: string;
  keywords: string;
  defaultTheme: string;
  sceneFallback: string;
  stylingPalette: string;
}

export const VISUAL_STYLE_PRESETS: VisualStylePresetSpec[];
export const DEFAULT_PROMPT_PREFIX: string;
export const DEFAULT_PHOTOGRAPHY_PRESET: string;
export const DEFAULT_STILL_LIFE_PHOTOGRAPHY_PRESET: string;
export const PORTRAIT_REALISM_RULES: string;
export const FACE_LOCKED_PORTRAIT_REALISM_RULES: string;
export const GLOBAL_NEGATIVE_RULES: string;
export const QUIET_LUXURY_DIRECTIVE: string;
export const DEFAULT_CRAFT_KEYWORDS: Record<string, string[]>;

export function distillEditorialCopy(project?: Record<string, any> | null): {
  shortTitle: string;
  shortSubtitle: string;
};
export function resolveModuleVisualRole(
  module?: Record<string, any> | null,
): "parse_sheet" | "spec_sheet" | "macro_still" | "cover" | "ending" | "pure_editorial" | "editorial_model";

export interface HemlineDropResult {
  garmentLengthCm: number;
  referenceLabel: string;
  referenceCm: number;
  clearanceCm: number;
  coverageRatio: number;
  zone: string;
  description: string;
}

export interface InferredSizeChart {
  standard: string;
  standardLabel: string;
  baseSize: string;
  targetSizeRange: string;
  columns: string[];
  rows: string[][];
  markdownTable: string;
  summaryRows: Array<{ label: string; value: string }>;
  note: string;
}

export interface CraftTriggerResult {
  kind: string;
  group: string;
  groupLabel: string;
  term: string;
  visualAction: string;
  message: string;
}

export function resolveVisualStylePreset(presetId?: string): VisualStylePresetSpec;
export function resolvePlatformPreset(platformId?: string): DetailPlatformPresetSpec;
export function computeHemlineDrop(personFit?: Record<string, unknown> | null): HemlineDropResult | null;
export function parseSizeRange(rangeStr?: string): string[];
export function inferSizeChart(personFit?: Record<string, unknown> | null): InferredSizeChart | null;
export function evaluateCraftTriggers(
  project?: Record<string, any> | null,
  customRules?: Record<string, string[]>,
): CraftTriggerResult[];
export function buildStylingAnchor(project?: Record<string, any> | null): string;
export function buildAssetRoleLegend(
  project?: Record<string, any> | null,
  parseSheetAssetId?: string | null,
  styleAnchorAssetId?: string | null,
  faceAnchorAssetId?: string | null,
): string[];
export function buildEditorialPromptUnit(params: Record<string, any>): {
  positive_prompt: string;
  negative_prompt: string;
  copyable_prompt: string;
  sections: Record<string, string>;
};
export function buildEditorialMarkdownPack(project: any, compiled: any): string;
