import { z } from "zod";
import {
  inventoryBarcodeStateSchema,
  inventoryDecisionGateSchema,
  inventoryReferencePeriodSchema,
  inventoryReportMatchSchema,
  inventoryStyleStateSchema,
} from "./inventory-summary.js";
import { inventorySearchCodesSchema } from "./inventory-search.js";

/** 唯品会库存同步默认熔断值（条码库存低于该值将无法上线售卖）。 */
export const JUSHUITAN_VIRTUAL_STOCK_DEFAULT_THRESHOLD = 2;

/** 负初始虚拟库存且唯品款号净可用库存达到或超过熔断值时的强制提醒文案。 */
export const JUSHUITAN_CLEAR_RESERVED_REMINDER =
  "请先把当前订单占有数发完清零后再设置增补操作后的虚拟库存数";

export const jushuitanVirtualStockFilters = [
  "all",
  "actionable",
  "changed",
  "boosted",
  "warning",
] as const;
export type JushuitanVirtualStockFilter =
  (typeof jushuitanVirtualStockFilters)[number];

export type JushuitanVirtualStockStatus =
  | "BOOST_TO_THRESHOLD"
  | "RESET_TO_ZERO"
  | "CLEAR_RESERVED_FIRST"
  | "KEEP_INITIAL"
  | "MISSING_STANDARD"
  | "DATA_INCOMPLETE"
  | "UNMATCHED";

export const jushuitanVirtualStockStatusLabels: Record<
  JushuitanVirtualStockStatus,
  string
> = {
  BOOST_TO_THRESHOLD: "已增补（防熔断）",
  RESET_TO_ZERO: "已增补（置零）",
  CLEAR_RESERVED_FIRST: "需先清零订单占有",
  KEEP_INITIAL: "按初始值（不增补）",
  MISSING_STANDARD: "缺唯品款号记录",
  DATA_INCOMPLETE: "数据不完整",
  UNMATCHED: "未匹配聚水潭",
};

export const jushuitanVirtualStockQuerySchema = z
  .object({
    threshold: z.coerce
      .number()
      .int()
      .min(0)
      .max(9999)
      .default(JUSHUITAN_VIRTUAL_STOCK_DEFAULT_THRESHOLD),
    filter: z.enum(jushuitanVirtualStockFilters).default("all"),
    keyword: z.string().trim().max(150).optional(),
    skuIds: z
      .array(z.string().regex(/^[1-9]\d{0,18}$/))
      .max(5000)
      .optional(),
    q: z.string().trim().max(150).optional(),
    styleNo: z.string().trim().max(150).optional(),
    codes: inventorySearchCodesSchema.optional(),
    barcodeState: inventoryBarcodeStateSchema.optional(),
    styleState: inventoryStyleStateSchema.optional(),
    reportMatch: inventoryReportMatchSchema.optional(),
    referencePeriod: inventoryReferencePeriodSchema.optional(),
    decisionGate: inventoryDecisionGateSchema.optional(),
    page: z.coerce.number().int().min(1).default(1),
    pageSize: z.coerce.number().int().min(1).max(200).default(50),
  })
  .strict();

export type JushuitanVirtualStockQuery = z.infer<
  typeof jushuitanVirtualStockQuerySchema
>;

export type JushuitanSourceEntry = {
  sourceSku: string;
  targetCode: string;
  styleCode?: string | null;
  mappedCode?: string | null;
  colorSize?: string | null;
  physicalQty: number | null;
  incomingQty: number | null;
  returnQty: number | null;
  reservedQty: number | null;
  virtualQty: number | null;
};

export type JushuitanMergedStockInput = {
  matched: boolean;
  physicalQty: number | null;
  incomingQty: number | null;
  returnQty: number | null;
  reservedQty: number | null;
  virtualQty: number | null;
};

export type JushuitanVirtualStockCalcInput = {
  skuCode: string;
  barcode?: string | null;
  styleNo: string;
  threshold: number;
  merged: JushuitanMergedStockInput;
  sources: JushuitanSourceEntry[];
};

/**
 * 虚拟库存计算结果。
 * 说明：为兼容滚动发布期间的前后端协议，`standard*` JSON 键名与 `MISSING_STANDARD` 枚举值保持不变，
 * 其业务口径均严格对应「唯品款号（如 XFW19X31391L）」来源记录。
 */
export type JushuitanVirtualStockCalcResult = {
  exportSkuCode: string;
  standardSourceSkus: string[];
  usedLegacyFallback: boolean;
  mergedAvailableQty: number | null;
  standardPhysicalQty: number | null;
  standardIncomingQty: number | null;
  standardReturnQty: number | null;
  standardReservedQty: number | null;
  standardNetAvailableQty: number | null;
  currentVirtualQty: number | null;
  initialVirtualQty: number | null;
  adjustedVirtualQty: number | null;
  exportVirtualQty: number | null;
  status: JushuitanVirtualStockStatus;
  reminder: string;
  detailNote: string;
  changed: boolean;
};

/** 规范化唯品款号（如 XFW19X31391L：将连字符替换为 X 并转大写）。 */
export function normalizeVipStyleCode(styleNo: string) {
  return styleNo.trim().replaceAll("-", "X").toUpperCase();
}

/** 规范化标准款号（如 XFW19-31391L：保留前缀 X 如 XFA/XFW，仅替换中间分隔符 X 为连字符）。 */
export function normalizeStandardStyleCode(styleNo: string) {
  const trimmed = styleNo.trim();
  if (!trimmed) return "";
  return (trimmed[0] + trimmed.slice(1).replaceAll("X", "-")).toUpperCase();
}

function sumNullable(values: (number | null)[]): number | null {
  if (!values.length) return null;
  let total = 0;
  for (const value of values) {
    if (value == null || !Number.isSafeInteger(value)) return null;
    total += value;
    if (!Number.isSafeInteger(total)) return null;
  }
  return total;
}

/**
 * 对可空整数数组求和；将 `null`/`undefined`（聚水潭无仓库记录留空）自动视为 `0`。
 * 若遇到非安全整数或累加溢出，则返回 `null` 作为安全兜底。
 */
function sumOrZero(values: (number | null)[]): number | null {
  let total = 0;
  for (const value of values) {
    if (value == null) continue;
    if (!Number.isSafeInteger(value)) return null;
    total += value;
    if (!Number.isSafeInteger(total)) return null;
  }
  return total;
}

/**
 * 从某网站 SKU 关联的聚水潭来源明细中筛选唯品款号（如 XFW19X31391L）来源记录：
 * - 新快照优先精确匹配 `styleCode === 唯品款号`；
 * - 旧快照（所有来源 `styleCode` 均为空）兜底按主商品编码或款号前缀识别。
 */
export function selectVipJushuitanSources(
  sku: { skuCode: string; barcode?: string | null; styleNo: string },
  sources: JushuitanSourceEntry[],
): { vipSources: JushuitanSourceEntry[]; usedLegacyFallback: boolean } {
  if (!sources.length) {
    return { vipSources: [], usedLegacyFallback: false };
  }
  const vipStyle = normalizeVipStyleCode(sku.styleNo);
  const standardStyle = normalizeStandardStyleCode(sku.styleNo);
  const hasStyleCode = sources.some((src) => Boolean(src.styleCode?.trim()));
  if (hasStyleCode) {
    const matched = vipStyle
      ? sources.filter(
          (src) => (src.styleCode ?? "").trim().toUpperCase() === vipStyle,
        )
      : [];
    return { vipSources: matched, usedLegacyFallback: false };
  }

  // 迁移前旧快照未写入 style_code，优先按主商品编码/条码匹配，再兜底按唯品款号前缀识别
  const primaryCodes = new Set(
    [sku.skuCode, sku.barcode]
      .filter((code): code is string => Boolean(code?.trim()))
      .map((code) => code.trim().toUpperCase()),
  );
  const exactMatches = sources.filter((src) =>
    primaryCodes.has(src.sourceSku.trim().toUpperCase()),
  );
  if (exactMatches.length) {
    return { vipSources: exactMatches, usedLegacyFallback: true };
  }
  const prefixMatches = vipStyle
    ? sources.filter((src) => {
        const upper = src.sourceSku.trim().toUpperCase();
        return (
          upper.startsWith(vipStyle) &&
          (standardStyle === vipStyle || !upper.startsWith(standardStyle))
        );
      })
    : [];
  return { vipSources: prefixMatches, usedLegacyFallback: true };
}

/**
 * 计算单条 SKU 的【聚水潭虚拟库存导出】结果：
 * - 聚水潭已匹配来源中无仓库库存记录留空（`null`）的数量字段（实际/进货/销退/订单占有）
 *   自动按 `0` 参与计算，避免拖累合并可用库存与虚拟库存计算（当前虚拟库存参考值仍保留 `null`）；
 * - 在仓可用（合并） = 唯品款号净可用 + max(0, 标准/非唯品来源净可用)；
 *   标准款号（如 XFW19-31391L）的订单占有仅扣减其自身实际/进货/销退库存，净可用最低按 0 计，
 *   不倒扣唯品款号（如 XFW19X31391L）的实际/进货/销退库存；
 * - 初始虚拟库存数 = 在仓可用（合并） - 唯品款号实际库存数；
 * - 增补判断条件严格只取唯品款号（如 XFW19X31391L）来源的实际/进货/销退/订单占有数据；
 * - 负初始虚拟库存且唯品款号净可用库存 >= 熔断值时，保留初始虚拟库存数原值并强制提醒先清零订单占有数。
 */
export function calculateJushuitanVirtualStock(
  input: JushuitanVirtualStockCalcInput,
): JushuitanVirtualStockCalcResult {
  const { skuCode, barcode, styleNo, threshold, merged, sources } = input;
  const { vipSources: standardSources, usedLegacyFallback } =
    selectVipJushuitanSources({ skuCode, barcode, styleNo }, sources);
  const vipSourceSet = new Set(standardSources);
  const nonVipSources = sources.filter((src) => !vipSourceSet.has(src));

  const primarySkuUpper = skuCode.trim().toUpperCase();
  const preferredSource =
    standardSources.find(
      (src) => src.sourceSku.trim().toUpperCase() === primarySkuUpper,
    ) ?? standardSources[0];
  const exportSkuCode = preferredSource?.sourceSku ?? skuCode;
  const standardSourceSkus = standardSources.map((src) => src.sourceSku);

  const rawMergedPhysicalQty = merged.matched
    ? sumOrZero([merged.physicalQty])
    : null;
  const rawMergedReturnQty = merged.matched
    ? sumOrZero([merged.returnQty])
    : null;
  const rawMergedIncomingQty = merged.matched
    ? sumOrZero([merged.incomingQty])
    : null;
  const rawMergedReservedQty = merged.matched
    ? sumOrZero([merged.reservedQty])
    : null;
  const rawMergedAvailableQty =
    rawMergedPhysicalQty == null ||
    rawMergedReturnQty == null ||
    rawMergedIncomingQty == null ||
    rawMergedReservedQty == null
      ? null
      : rawMergedPhysicalQty +
        rawMergedReturnQty +
        rawMergedIncomingQty -
        rawMergedReservedQty;

  const standardPhysicalQty = standardSources.length
    ? sumOrZero(standardSources.map((src) => src.physicalQty))
    : null;
  const standardIncomingQty = standardSources.length
    ? sumOrZero(standardSources.map((src) => src.incomingQty))
    : null;
  const standardReturnQty = standardSources.length
    ? sumOrZero(standardSources.map((src) => src.returnQty))
    : null;
  const standardReservedQty = standardSources.length
    ? sumOrZero(standardSources.map((src) => src.reservedQty))
    : null;
  // 当前虚拟库存仅作参考对比，原表未设值仍保持 null（页面显示「空」），不补 0
  const standardCurrentVirtual = standardSources.length
    ? sumNullable(standardSources.map((src) => src.virtualQty))
    : null;
  const currentVirtualQty = standardSources.length
    ? standardCurrentVirtual
    : merged.virtualQty;

  const standardNetAvailableQty =
    standardPhysicalQty == null ||
    standardIncomingQty == null ||
    standardReturnQty == null ||
    standardReservedQty == null
      ? null
      : standardPhysicalQty +
        standardIncomingQty +
        standardReturnQty -
        standardReservedQty;

  // 非唯品（标准款号/别名）来源先扣自身订单占有，净可用最低按 0 计，不倒扣唯品款号库存
  const nonVipPhysicalQty = nonVipSources.length
    ? sumOrZero(nonVipSources.map((src) => src.physicalQty))
    : 0;
  const nonVipIncomingQty = nonVipSources.length
    ? sumOrZero(nonVipSources.map((src) => src.incomingQty))
    : 0;
  const nonVipReturnQty = nonVipSources.length
    ? sumOrZero(nonVipSources.map((src) => src.returnQty))
    : 0;
  const nonVipReservedQty = nonVipSources.length
    ? sumOrZero(nonVipSources.map((src) => src.reservedQty))
    : 0;
  const nonVipNetAvailableQty =
    nonVipPhysicalQty == null ||
    nonVipIncomingQty == null ||
    nonVipReturnQty == null ||
    nonVipReservedQty == null
      ? null
      : nonVipPhysicalQty +
        nonVipIncomingQty +
        nonVipReturnQty -
        nonVipReservedQty;

  const mergedAvailableQty = standardSources.length
    ? standardNetAvailableQty === null || nonVipNetAvailableQty === null
      ? null
      : standardNetAvailableQty + Math.max(0, nonVipNetAvailableQty)
    : sources.length
      ? nonVipNetAvailableQty
      : rawMergedAvailableQty;

  const base = {
    exportSkuCode,
    standardSourceSkus,
    usedLegacyFallback,
    mergedAvailableQty,
    standardPhysicalQty,
    standardIncomingQty,
    standardReturnQty,
    standardReservedQty,
    standardNetAvailableQty,
    currentVirtualQty,
  };

  if (!merged.matched && !sources.length) {
    return {
      ...base,
      initialVirtualQty: null,
      adjustedVirtualQty: null,
      exportVirtualQty: null,
      status: "UNMATCHED",
      reminder: "聚水潭未匹配到该商品，暂无法计算虚拟库存",
      detailNote: "当前聚水潭同步快照中未匹配到该条码",
      changed: false,
    };
  }

  if (!standardSources.length) {
    return {
      ...base,
      initialVirtualQty: null,
      adjustedVirtualQty: null,
      exportVirtualQty: null,
      status: "MISSING_STANDARD",
      reminder: "聚水潭未查到唯品款号来源记录，请核对款号映射后重算",
      detailNote: `仅找到 ${sources.length} 条非唯品款号来源记录`,
      changed: false,
    };
  }

  if (mergedAvailableQty === null || standardPhysicalQty === null) {
    return {
      ...base,
      initialVirtualQty: null,
      adjustedVirtualQty: null,
      exportVirtualQty: null,
      status: "DATA_INCOMPLETE",
      reminder: "合并库存或唯品款号实际库存存在未知值，无法计算",
      detailNote: "请先确认聚水潭原始导出表对应数量字段是否为空",
      changed: false,
    };
  }

  const initialVirtualQty = mergedAvailableQty - standardPhysicalQty;
  const isChanged = (exportQty: number | null) =>
    exportQty !== null && exportQty !== currentVirtualQty;

  // 条件 1：低库存防熔断增补（覆盖 T=2 时：初始=1 & 实际=0 -> 2；初始=0 & 实际=1 -> 1）
  if (
    threshold >= 2 &&
    initialVirtualQty >= 0 &&
    standardPhysicalQty >= 0 &&
    initialVirtualQty + standardPhysicalQty >= 1 &&
    initialVirtualQty + standardPhysicalQty < threshold
  ) {
    const adjustedVirtualQty = threshold - standardPhysicalQty;
    return {
      ...base,
      initialVirtualQty,
      adjustedVirtualQty,
      exportVirtualQty: adjustedVirtualQty,
      status: "BOOST_TO_THRESHOLD",
      reminder: `已按熔断值 ${threshold} 增补：${threshold} - ${standardPhysicalQty} = ${adjustedVirtualQty}`,
      detailNote: `合并总可用 ${mergedAvailableQty}，唯品实际库存 ${standardPhysicalQty}，防熔断增补`,
      changed: isChanged(adjustedVirtualQty),
    };
  }

  // 条件 2：负初始虚拟库存处理（判断唯品款号 实际+进货+销退-订单占有 与熔断值关系）
  if (initialVirtualQty < 0) {
    if (standardNetAvailableQty === null) {
      return {
        ...base,
        initialVirtualQty,
        adjustedVirtualQty: null,
        exportVirtualQty: initialVirtualQty,
        status: "DATA_INCOMPLETE",
        reminder: "唯品款号进货/销退/订单占有存在未知值，保留初始虚拟库存数",
        detailNote: `初始虚拟库存 ${initialVirtualQty} < 0，但唯品款号字段不完整`,
        changed: isChanged(initialVirtualQty),
      };
    }
    if (standardNetAvailableQty < threshold) {
      return {
        ...base,
        initialVirtualQty,
        adjustedVirtualQty: 0,
        exportVirtualQty: 0,
        status: "RESET_TO_ZERO",
        reminder: `唯品款号净可用 ${standardNetAvailableQty} < 熔断值 ${threshold}，已置为 0`,
        detailNote: `初始虚拟库存 ${initialVirtualQty} < 0，唯品款号净可用 ${standardNetAvailableQty}`,
        changed: isChanged(0),
      };
    }
    return {
      ...base,
      initialVirtualQty,
      adjustedVirtualQty: null,
      exportVirtualQty: initialVirtualQty,
      status: "CLEAR_RESERVED_FIRST",
      reminder: JUSHUITAN_CLEAR_RESERVED_REMINDER,
      detailNote: `唯品款号净可用 ${standardNetAvailableQty} ≥ 熔断值 ${threshold}（当前订单占有 ${standardReservedQty}），已保留初始值 ${initialVirtualQty}`,
      changed: isChanged(initialVirtualQty),
    };
  }

  // 其他条件：不做增补操作，按初始虚拟库存数
  return {
    ...base,
    initialVirtualQty,
    adjustedVirtualQty: null,
    exportVirtualQty: initialVirtualQty,
    status: "KEEP_INITIAL",
    reminder: "",
    detailNote: `合并总可用 ${mergedAvailableQty} - 唯品实际库存 ${standardPhysicalQty} = ${initialVirtualQty}`,
    changed: isChanged(initialVirtualQty),
  };
}

/**
 * 解包并校验【聚水潭虚拟库存导出】预览接口响应。
 * 后端 Envelope 拦截器会对包含数组型 data 与 total 的分页响应直接顶层展开；
 * 此处同时兼容顶层展开与外层 `{ data }` 封装，并在结构异常时显式报错，避免前端渲染崩溃。
 */
export function unwrapJushuitanVirtualStockPreviewResponse<
  T extends { summary: Record<string, unknown>; data: unknown[] },
>(response: unknown): T {
  const wrapped =
    response &&
    typeof response === "object" &&
    "data" in response &&
    !Array.isArray((response as { data?: unknown }).data) &&
    (response as { data?: unknown }).data &&
    typeof (response as { data?: unknown }).data === "object"
      ? (response as { data: unknown }).data
      : response;
  if (
    wrapped &&
    typeof wrapped === "object" &&
    "summary" in wrapped &&
    (wrapped as { summary?: unknown }).summary &&
    typeof (wrapped as { summary?: unknown }).summary === "object" &&
    !Array.isArray((wrapped as { summary?: unknown }).summary) &&
    "data" in wrapped &&
    Array.isArray((wrapped as { data?: unknown }).data)
  ) {
    return wrapped as T;
  }
  throw new Error("虚拟库存预览数据格式异常，请刷新重试");
}
