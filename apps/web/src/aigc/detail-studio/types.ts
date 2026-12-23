/**
 * 电商详情页高定工作室共享类型与预设配置
 * 对齐 packages/aigc-engine/vendor/shared/detail-editorial-engine.mjs
 */
import type { Item } from "../api";
export type { DetailOverlayElement } from "../../../../../packages/aigc-engine/vendor/shared/detail-overlay-layout.mjs";

export type StudioStep = "setup" | "studio";
export type ProductionMode = "model_retouch" | "flatlay_ai";
export type FlatlaySlot = "front" | "back" | "side" | "detail";
export type LibraryTab = "characters" | "scenes" | "knowledge" | "creative" | "groups";

export const FLATLAY_SLOT_CONFIG: ReadonlyArray<{
  key: FlatlaySlot;
  label: string;
  shortLabel: string;
}> = [
  { key: "front", label: "正面平铺 / 挂拍", shortLabel: "正面" },
  { key: "back", label: "背面平铺 / 挂拍", shortLabel: "背面" },
  { key: "side", label: "侧面 / 廓形平铺", shortLabel: "侧面" },
  { key: "detail", label: "高清细节特写", shortLabel: "细节" },
];

export const EMPTY_FLATLAY: Record<FlatlaySlot, string[]> = {
  front: [],
  back: [],
  side: [],
  detail: [],
};

export interface LibraryCharacterItem {
  id: string;
  name: string;
  persona: string;
  authorized: boolean;
  voiceName: string;
  views: Array<{ slot: string; label: string; assetId: string; url: string }>;
}

export interface LibraryCreativeItem {
  id: string;
  kind: "garment" | "prop" | "scene";
  name: string;
  description: string;
  tags: string[];
  hasImage: boolean;
  previewUrl?: string;
}

export interface LibraryKnowledgeItem {
  id: string;
  title: string;
  category: string;
  tags: string[];
  version: number;
  updatedAt: string;
  excerpt: string;
}

export interface LibraryGroupItem {
  id: string;
  kind: string;
  name: string;
  origin: "detail" | "personal";
  revision: string;
  updatedAt: string;
  imageCount: number;
  coverUrl?: string;
  documentCount: number;
  summary: string;
}

export interface DetailLibrariesPayload {
  characters: LibraryCharacterItem[];
  scenes: LibraryCreativeItem[];
  garments: LibraryCreativeItem[];
  props: LibraryCreativeItem[];
  knowledgeAvailable: boolean;
  knowledgeNotes: LibraryKnowledgeItem[];
  assetGroups: LibraryGroupItem[];
}

export const GROUP_KIND_LABELS: Record<string, string> = {
  brand: "品牌",
  person: "人物",
  product: "商品",
  scene: "场景",
};

export type ProductCategoryId = "apparel" | "jewelry" | "beauty" | "electronics" | "home" | "food";

/** 6 大全品类选择器配置（切换联动视角标签、默认美学风格与参数表） */
export const CATEGORY_OPTIONS: ReadonlyArray<{
  id: ProductCategoryId;
  label: string;
  defaultStylePreset: string;
  slotLabels: Record<FlatlaySlot, string>;
  specFields: string[];
}> = [
  {
    id: "apparel",
    label: "服饰鞋帽",
    defaultStylePreset: "morandi_orient",
    slotLabels: { front: "正面", back: "背面", side: "侧面", detail: "细节" },
    specFields: ["面料成分", "克重", "版型", "洗护建议"],
  },
  {
    id: "jewelry",
    label: "珠宝配饰",
    defaultStylePreset: "morandi_orient",
    slotLabels: { front: "正视主图", back: "背面工艺", side: "立体侧影", detail: "镶嵌微距" },
    specFields: ["材质成色", "宝石/珍珠规格", "链长/尺寸", "总重量(g)", "保养建议"],
  },
  {
    id: "beauty",
    label: "美妆护肤",
    defaultStylePreset: "urban_luxury",
    slotLabels: { front: "瓶身正面", back: "成分背标", side: "侧面质感", detail: "质地/滴管" },
    specFields: ["净含量/容量", "核心活性成分", "适用肤质", "使用方法", "保质期"],
  },
  {
    id: "electronics",
    label: "3C 数码",
    defaultStylePreset: "studio_minimal",
    slotLabels: { front: "主机正面", back: "背面/散热", side: "接口/厚度", detail: "细节/配件" },
    specFields: ["尺寸(mm)", "重量(g)", "核心芯片/参数", "接口/续航", "包装清单"],
  },
  {
    id: "home",
    label: "家居百货",
    defaultStylePreset: "french_relaxed",
    slotLabels: { front: "整体外观", back: "背面/底部", side: "侧面比例", detail: "肌理细节" },
    specFields: ["长×宽×高(cm)", "主要材质", "重量", "适用空间", "清洁养护"],
  },
  {
    id: "food",
    label: "食品礼盒",
    defaultStylePreset: "morandi_orient",
    slotLabels: { front: "礼盒正面", back: "营养背标", side: "开盒侧景", detail: "食材特写" },
    specFields: ["净含量/规格", "原料产地", "配料表", "保质期", "储存方式"],
  },
];

/** 常用 4 平台快选（其余收纳到「更多平台」下拉，减少第 1 步视觉密度） */
export const PRIMARY_PLATFORM_VALUES = new Set(["taobao", "vipshop", "douyin", "xiaohongshu"]);

/** 第 2 步单屏快捷微调胶囊（免手写长提示词） */
export const QUICK_TWEAK_CHIPS = [
  { label: "留白更大", text: "进一步加大画面四周负空间呼吸留白，构图更克制空灵" },
  { label: "光线更柔和", text: "使用更柔和漫射的自然窗光，暗部过渡细腻柔和" },
  { label: "去掉画面文字", text: "画面保持 100% 纯摄影无任何文字、角标与线条框" },
  { label: "放大工艺细节", text: "重点呈现面料织纹、钉珠、系带与走线的真实微距光泽" },
  { label: "衣摆更显修长", text: "优化构图视角略低平视，自然拉长人物比例与垂坠感" },
  { label: "背景更极简", text: "背景进一步简化为纯净微水泥/宣纸白肌理，去除多余摆件" },
] as const;

export interface DefaultPresetSummary {
  savedAt: string;
  platformPreset: string;
  brand?: { name?: string; tone?: string };
  counts: { brand: number; person: number; scene: number };
}

/** 9 大主流电商平台快选规格 */
export const PLATFORM_OPTIONS = [
  {
    value: "taobao",
    label: "天猫 / 淘宝",
    desc: "详情 9:16 (750px 切片) · 主图 1:1",
    ratios: { parse_sheet: "16:9", detail_page: "9:16", main_image: "1:1" },
    mainImageCount: 5,
  },
  {
    value: "jd",
    label: "京东",
    desc: "详情 9:16 · 卖点参数直给",
    ratios: { parse_sheet: "16:9", detail_page: "9:16", main_image: "1:1" },
    mainImageCount: 5,
  },
  {
    value: "vipshop",
    label: "唯品会",
    desc: "详情 3:4 (790px) · 主图 3:4",
    ratios: { parse_sheet: "16:9", detail_page: "3:4", main_image: "3:4" },
    mainImageCount: 5,
  },
  {
    value: "douyin",
    label: "抖音电商",
    desc: "详情 9:16 (1080px) · 主图 3:4",
    ratios: { parse_sheet: "16:9", detail_page: "9:16", main_image: "3:4" },
    mainImageCount: 5,
  },
  {
    value: "xiaohongshu",
    label: "小红书",
    desc: "3:4 杂志画册 · PLOG 穿搭",
    ratios: { parse_sheet: "16:9", detail_page: "3:4", main_image: "3:4" },
    mainImageCount: 6,
  },
  {
    value: "pdd",
    label: "拼多多",
    desc: "详情 9:16 · 高对比直观卖点",
    ratios: { parse_sheet: "16:9", detail_page: "9:16", main_image: "1:1" },
    mainImageCount: 5,
  },
  {
    value: "wechat",
    label: "微信小店 / 视频号",
    desc: "详情 9:16 · 工艺与礼赠故事",
    ratios: { parse_sheet: "16:9", detail_page: "9:16", main_image: "1:1" },
    mainImageCount: 5,
  },
  {
    value: "dewu",
    label: "得物",
    desc: "极简棚拍质感 · 细节微距",
    ratios: { parse_sheet: "16:9", detail_page: "3:4", main_image: "1:1" },
    mainImageCount: 5,
  },
  {
    value: "overseas",
    label: "Amazon / Shopify",
    desc: "横屏 A+ 16:9 · 主图 4:5",
    ratios: { parse_sheet: "16:9", detail_page: "16:9", main_image: "4:5" },
    mainImageCount: 6,
  },
] as const;

/** 5 套高定视觉美学预设 */
export const STYLE_PRESETS = [
  {
    id: "morandi_orient",
    label: "新中式高定",
    keywords: "莫兰迪色系、国风、新中式、侘寂风、极简留白、克制高级、杂志叙事感",
    theme: "morandi_orient",
  },
  {
    id: "urban_luxury",
    label: "都市轻奢",
    keywords: "高级灰驼、静奢老钱风、利落建筑感、克制极简、杂志大片、通透自然光",
    theme: "editorial_light",
  },
  {
    id: "french_relaxed",
    label: "法式松弛",
    keywords: "奶油米白、法式复古、午后阳光、松弛叙事、胶片柔焦、自然呼吸感",
    theme: "minimal_luxury",
  },
  {
    id: "studio_minimal",
    label: "极简棚拍",
    keywords: "无杂物纯色棚拍、柔光箱塑形、材质高锐还原、版型精准、画册留白",
    theme: "editorial_light",
  },
  {
    id: "lifestyle_global",
    label: "跨境生活",
    keywords: "阳光户外生活感、真实松弛、自然肤色、清晰卖点层级、国际独立站审美",
    theme: "editorial_light",
  },
] as const;

/** 5 套商业杂志排版主题（默认首选新中式莫兰迪） */
export const THEME_OPTIONS = [
  { value: "morandi_orient", label: "新中式莫兰迪", bg: "#F4F1EC", fg: "#8C5A3C" },
  { value: "editorial_light", label: "杂志轻奢白", bg: "#F7F5F2", fg: "#18181B" },
  { value: "editorial_dark", label: "秀场深空暗", bg: "#111216", fg: "#F4F4F5" },
  { value: "minimal_luxury", label: "极简画册", bg: "#FBF9F6", fg: "#7C5F42" },
  { value: "promo_bold", label: "转化大促", bg: "#FFFFFF", fg: "#B45309" },
] as const;

/** 一键体验示例：【序缇】香云纱 100% 桑蚕丝连衣裙（来自用户模板案例） */
export const XUTI_DEMO_PATCH: Item = {
  name: "序缇 · 香云纱桑蚕丝连衣裙",
  platformPreset: "taobao",
  outputTypes: ["detail_page", "main_image"],
  outputRatios: { parse_sheet: "16:9", detail_page: "9:16", main_image: "1:1" },
  mainImageCount: 5,
  renderMode: "direct",
  brand: {
    name: "序缇",
    tone: "东方 / 极简 / 雅致",
    slogan: "传承美 发现美 感受美 / 传承有序，简约不凡。",
    intro:
      "序缇，充满东方意蕴的生活方式品牌。非遗工艺与当代设计语言融合创新，织造东方/雅致/极简/高端新中式服饰。",
    story:
      "“掬水月在手，弄花香满衣”。诗意，不该是博物馆里的标本，诗意，应是穿在身上的生活。于是，「序缇」诞生了。",
  },
  product: {
    name: "【香云纱100桑蚕丝】夏季非遗新中式系带圆领钉珠装饰短袖连衣裙",
    category: "连衣裙",
    primaryColor: "低饱和莫兰迪藕灰",
    material: "100%桑蚕丝（饰品辅料除外）",
    sellingPoints: [
      "顺德非遗香云纱与古法植物染工艺",
      "100% 桑蚕丝轻盈透气垂坠顺滑",
      "新中式系带圆领搭配手工钉珠细节",
      "优雅过踝长款修饰身形比例",
    ],
    truthFields: [
      { name: "面料成分", value: "100%桑蚕丝（饰品辅料除外）" },
      { name: "工艺", value: "香云纱非遗染织、系带圆领钉珠装饰" },
    ],
  },
  personFit: {
    heightCm: 168,
    highShoulderToFloorCm: 144,
    shoulderPointToFloorCm: 136,
    weightKg: 51,
    bustCm: 86,
    waistCm: 62,
    hipCm: 90,
    tryOnSize: "L",
    shoulderWidthCm: 41,
    garmentBustCm: 94,
    garmentWaistCm: 94,
    sleeveLengthCm: 24,
    garmentLengthCm: 117,
    autoInferSizeChart: true,
    baseSize: "M",
    targetSizeRange: "L-3XL",
    sizeStandard: "GB/T 1335.2-2008",
  },
  editorialConfig: {
    visualStylePreset: "morandi_orient",
    visualStyleKeywords:
      "莫兰迪色系、国风、新中式、侘寂风、极简留白、克制高级、杂志叙事感",
    includeParseSheet: true,
    compactLuxury: true,
    stageBatchSize: 10,
    overflowMode: "expand",
    promptPrefixEnabled: true,
    promptPrefixText: "直接生图，请深度思考，但禁止输出思考过程和询问我",
    modelShotCount: 4,
    copyLanguage: "简体中文",
  },
};

export const PURE_DATA_TYPES = new Set(["material", "size", "fitting"]);
export const RUNNING_STATUSES = new Set(["pending", "inflight", "submitted"]);

export function latestJobForModule(jobs: Item[], moduleId: string): Item | undefined {
  return jobs
    .filter((j) => j.moduleId === moduleId)
    .sort((a, b) =>
      String(b.completedAt || b.createdAt || "").localeCompare(
        String(a.completedAt || a.createdAt || ""),
      ),
    )[0];
}

/** 获取指定模块所有已完成的历史版本（按版本升序排列，供抽卡画廊对比切换） */
export function doneJobsForModule(jobs: Item[], moduleId: string): Item[] {
  return jobs
    .filter((j) => j.moduleId === moduleId && j.status === "done" && Boolean(j.outputAssetId))
    .sort((a, b) => Number(a.version || 0) - Number(b.version || 0));
}

/** 解析模块当前生效的原始底图 ID（优先用户抽卡选中的 selectedAssetId） */
export function activeRawAssetForModule(mod: Item | undefined, jobs: Item[]): string | undefined {
  if (!mod) return undefined;
  if (mod.selectedAssetId) return String(mod.selectedAssetId);
  const latest = latestJobForModule(jobs, mod.id);
  return latest?.status === "done" ? latest.outputAssetId : undefined;
}

export function normalizeFlatlay(raw?: Item): Record<FlatlaySlot, string[]> {
  return {
    front: Array.isArray(raw?.front) ? raw.front : [],
    back: Array.isArray(raw?.back) ? raw.back : [],
    side: Array.isArray(raw?.side) ? raw.side : [],
    detail: Array.isArray(raw?.detail) ? raw.detail : [],
  };
}

export interface QaSummaryPayload {
  summary: {
    total: number;
    pass: number;
    warn: number;
    fail: number;
    avgScore: number;
  };
  items: Record<
    string,
    {
      score: number;
      grade: "pass" | "warn" | "fail";
      summary: string;
      checks: Array<{
        key: string;
        label: string;
        status: "pass" | "warn" | "fail";
        detail: string;
        metric?: string;
      }>;
    }
  >;
}

export interface EditorialPackPayload {
  summary: {
    total: number;
    batchSize: number;
    stageCount: number;
    valid: boolean;
    issues: Array<{ level: string; field: string; message: string }>;
  };
  anchors: {
    roleLegend?: string[];
    stylingAnchor?: string;
    parseSheetAssetId?: string | null;
  };
  sizeChart: {
    standard: string;
    standardLabel: string;
    baseSize: string;
    targetSizeRange: string;
    columns: string[];
    rows: string[][];
    markdownTable: string;
    note: string;
  } | null;
  hemlineDrop: {
    garmentLengthCm: number;
    referenceLabel: string;
    referenceCm: number;
    clearanceCm: number;
    zone: string;
    description: string;
  } | null;
  triggers: Array<{
    kind: string;
    group?: string;
    groupLabel?: string;
    term: string;
    visualAction?: string;
    message: string;
  }>;
  stages: Array<{
    stage: number;
    count: number;
    units: Array<{
      id: string;
      moduleId: string;
      title: string;
      stage: number;
      output_ratio: string;
      pureDataModule?: boolean;
      positive_prompt: string;
      negative_prompt: string;
      copyable_prompt: string;
      bound_assets: string[];
    }>;
  }>;
  markdown: string;
}
