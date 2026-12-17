import { z } from "zod";
import {
  replenishmentStatusLabels,
  type ReplenishmentStatus,
} from "./inventory-replenishment.js";

const isoDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "日期格式应为 YYYY-MM-DD")
  .refine((value) => {
    const date = new Date(value + "T00:00:00Z");
    return (
      Number.isFinite(date.getTime()) &&
      date.toISOString().slice(0, 10) === value
    );
  }, "日期无效");

export const alertSeveritySchema = z.enum(["P0", "P1", "P2"]);
export type AlertSeverity = z.infer<typeof alertSeveritySchema>;

export const alertTypeSchema = z.enum([
  "STOCKOUT_URGENT",
  "SALES_SPIKE",
  "DECISION_BLOCKED",
  "SALES_DROP",
  "BROKEN_SIZE",
  "HIGH_RETURN",
  "OVERSTOCK",
]);
export type AlertType = z.infer<typeof alertTypeSchema>;

export const alertStatusSchema = z.enum([
  "OPEN",
  "ACKNOWLEDGED",
  "SNOOZED",
  "RESOLVED",
]);
export type AlertStatus = z.infer<typeof alertStatusSchema>;

export const alertTypeLabels: Record<AlertType, string> = {
  STOCKOUT_URGENT: "紧急断货待补",
  SALES_SPIKE: "爆量库存告急",
  DECISION_BLOCKED: "缺货待采购确认",
  SALES_DROP: "销量骤降/零销",
  BROKEN_SIZE: "热销款核心断码",
  HIGH_RETURN: "退货率越线复核",
  OVERSTOCK: "库存积压滞销",
};

export const alertSeverityLabels: Record<AlertSeverity, string> = {
  P0: "P0 紧急",
  P1: "P1 异动",
  P2: "P2 关注",
};

export const webhookProviderSchema = z.enum([
  "wecom",
  "dingtalk",
  "feishu",
  "custom",
]);
export type WebhookProvider = z.infer<typeof webhookProviderSchema>;

export const webhookProviderLabels: Record<WebhookProvider, string> = {
  wecom: "企业微信群机器人",
  dingtalk: "钉钉群机器人",
  feishu: "飞书群机器人",
  custom: "自定义 Webhook",
};

export const monitoringConfigSchema = z
  .object({
    /** 爆量判定：昨日销量 >= 近 7 日均值 * spikeMultiplier。 */
    spikeMultiplier: z.coerce.number().min(1.2).max(20).default(2),
    /** 爆量判定最低昨日销量件数，避免极低基数误报。 */
    spikeMinSales: z.coerce.number().int().min(1).max(10000).default(5),
    /** 爆量同时满足可售天数不超过该阈值时升为 P0。 */
    spikeMaxCoverageDays: z.coerce.number().int().min(1).max(180).default(15),
    /** 紧急断货可售天数阈值（默认与采购周期对齐）。 */
    urgentCoverageDays: z.coerce.number().int().min(1).max(180).default(15),
    /** 销量骤降比例阈值（近 3 天日均 <= 前期 7 天日均 * dropRatio）。 */
    dropRatio: z.coerce.number().min(0.05).max(0.95).default(0.45),
    /** 触发骤降/零销监控的最低前期日均销量门槛。 */
    dropMinBaseline: z.coerce.number().min(0.5).max(1000).default(2),
    /** 连续有库存但零销量触发预警天数。 */
    zeroSalesDays: z.coerce.number().int().min(2).max(30).default(3),
    /** 高退货率复核预警阈值（0~1）。 */
    returnRateThreshold: z.coerce.number().min(0.1).max(1).default(0.8),
    /** 滞销可售天数预警阈值。 */
    overstockDays: z.coerce.number().int().min(15).max(730).default(90),
    /** 每日早报推送小时（北京时间 0-23）。 */
    dailyDigestHour: z.coerce.number().int().min(0).max(23).default(9),
    /** 每日早报推送分钟（0-59）。 */
    dailyDigestMinute: z.coerce.number().int().min(0).max(59).default(30),
    /** 同一 P0 预警重复推送最小冷却小时数。 */
    p0CooldownHours: z.coerce.number().int().min(1).max(168).default(12),
  })
  .strict();

export type MonitoringConfig = z.infer<typeof monitoringConfigSchema>;
export const defaultMonitoringConfig: MonitoringConfig =
  monitoringConfigSchema.parse({});

export const webhookChannelWriteSchema = z
  .object({
    id: z.string().trim().min(1).max(64),
    name: z.string().trim().min(1).max(80),
    provider: webhookProviderSchema,
    /** 新增或替换时填写完整 https:// URL；保留原 URL 时留空。 */
    url: z.string().trim().max(1000).optional().default(""),
    enabled: z.boolean().default(true),
    pushP0Instant: z.boolean().default(true),
    pushDailyDigest: z.boolean().default(true),
  })
  .strict();

export type WebhookChannelWrite = z.infer<typeof webhookChannelWriteSchema>;

export const monitoringSettingsWriteSchema = z
  .object({
    version: z.number().int().min(1),
    enabled: z.boolean(),
    config: monitoringConfigSchema,
    webhookChannels: z.array(webhookChannelWriteSchema).max(10),
  })
  .strict();

export const alertActionSchema = z
  .object({
    action: z.enum(["acknowledge", "snooze", "resolve", "reopen"]),
    snoozeDays: z.coerce.number().int().min(1).max(60).optional(),
    note: z.string().trim().max(500).optional().default(""),
  })
  .strict();

export const replenishmentOrderSkuItemSchema = z
  .object({
    skuId: z.string().trim().min(1).max(40),
    skuCode: z.string().trim().max(150).default(""),
    barcode: z.string().trim().max(150).default(""),
    colorName: z.string().trim().max(100).default(""),
    sizeName: z.string().trim().max(100).default(""),
    suggestedQty: z.coerce.number().int().min(0).max(1_000_000).default(0),
    orderedQty: z.coerce.number().int().min(0).max(1_000_000).default(0),
    brokenSizeEstimated: z.boolean().optional().default(false),
  })
  .strict();

export type ReplenishmentOrderSkuItem = z.infer<
  typeof replenishmentOrderSkuItemSchema
>;

export const replenishmentOrderCreateSchema = z
  .object({
    styleNo: z.string().trim().min(1).max(150),
    actionType: z.enum(["ORDERED", "DEFERRED"]),
    totalQty: z.coerce.number().int().min(0).max(10_000_000).default(0),
    skuItems: z.array(replenishmentOrderSkuItemSchema).max(500).default([]),
    expectedArrivalDate: isoDate.nullable().optional().default(null),
    deferDays: z.coerce.number().int().min(1).max(90).optional(),
    note: z.string().trim().max(1000).optional().default(""),
  })
  .strict()
  .superRefine((v, ctx) => {
    if (v.actionType === "ORDERED" && v.totalQty <= 0) {
      ctx.addIssue({
        code: "custom",
        path: ["totalQty"],
        message: "确认补货时总下单数量须大于 0",
      });
    }
    if (v.actionType === "DEFERRED" && !v.note.trim()) {
      ctx.addIssue({
        code: "custom",
        path: ["note"],
        message: "暂缓补货请填写简短原因",
      });
    }
  });

export const replenishmentOrderStatusSchema = z
  .object({
    status: z.enum(["ARRIVED", "CANCELLED"]),
    note: z.string().trim().max(500).optional().default(""),
  })
  .strict();

export type DecisionGateState =
  | "ALLOWED"
  | "PENDING_DECISION"
  | "ORDERED"
  | "DEFERRED"
  | "BLOCKED"
  | "OK";

export const decisionGateLabels: Record<DecisionGateState, string> = {
  ALLOWED: "可立即补货",
  PENDING_DECISION: "缺货待采购确认",
  ORDERED: "已安排在途",
  DEFERRED: "已暂缓",
  BLOCKED: "决策不补",
  OK: "库存充足",
};

export interface SmartReplenishmentSkuInput {
  skuId: string;
  skuCode: string;
  barcode: string;
  articleNo?: string | null;
  supplierStyleCode?: string | null;
  styleNo: string;
  colorName: string;
  sizeName: string;
  mainImageUrl?: string | null;
  availableQty: number | null;
  inTransitQty: number;
  dailySales: number | null;
  periodSalesQty: number | null;
  coverageDays: number | null;
  replenishmentQty: number | null;
  replenishmentStatus: ReplenishmentStatus;
  barcodeListingState?: string | null;
}

export interface StyleDecisionLite {
  rowId?: string | null;
  phase: string;
  replenishment: "允许补货" | "不允许补货" | "待确认";
  sales: "继续销售" | "建议停售" | "已确认停售" | "待确认";
  tags: string[];
  reasons?: string[];
  backlog?: boolean;
}

export interface ActiveReplenishmentOrderLite {
  id: string;
  styleNo: string;
  actionType: "ORDERED" | "DEFERRED";
  status: "ACTIVE" | "ARRIVED" | "CANCELLED";
  totalQty: number;
  skuItems: ReplenishmentOrderSkuItem[];
  expectedArrivalDate: string | null;
  deferUntil: string | null;
  note: string;
  createdByName: string;
  createdAt: string;
}

export interface SmartReplenishmentSkuPlan extends SmartReplenishmentSkuInput {
  /** 本 SKU 已确认在途的补货数量（来自 vip_replenishment_orders）。 */
  confirmedOrderedQty: number;
  /** 是否属于热销款缺货断码且通过尺码占比反推估算的补货量。 */
  brokenSizeEstimated: boolean;
  /** 扣减已确认在途后的净建议补货数量。 */
  netSuggestedQty: number;
  /** 估算说明。 */
  estimateNote: string | null;
}

export interface SmartReplenishmentStylePlan {
  styleNo: string;
  supplierStyleCode?: string | null;
  mainImageUrl: string | null;
  gate: DecisionGateState;
  gateReason: string;
  decision: StyleDecisionLite;
  totalAvailableQty: number | null;
  /** 按同色同码合并后仍为负库存的色码欠货件数总和（不跨色码抵扣正库存）。 */
  negativeStockQty: number;
  minCoverageDays: number | null;
  dailySalesTotal: number;
  urgentSkuCount: number;
  reorderSkuCount: number;
  brokenSizeCount: number;
  rawSuggestedQty: number;
  confirmedOrderedQty: number;
  netSuggestedQty: number;
  moqMet: boolean;
  moqShortfall: number;
  activeOrder: ActiveReplenishmentOrderLite | null;
  skus: SmartReplenishmentSkuPlan[];
}

const normalizeStyle = (value: string) => value.trim().toUpperCase();
const colorSizeKey = (colorName: string, sizeName: string) =>
  `${colorName.trim().toLowerCase()}\u0000${sizeName.trim().toLowerCase()}`;

/**
 * 统一商品编码 / 条码升序比较器：
 * 去除首尾空格后按自然数字顺序不区分大小写升序，再以严格字符序兜底保证跨环境确定性。
 */
export function compareProductCodeAsc(
  left: string | null | undefined,
  right: string | null | undefined,
): number {
  const a = String(left ?? "").trim();
  const b = String(right ?? "").trim();
  if (a === b) return 0;
  if (!a) return 1;
  if (!b) return -1;
  const natural = a.localeCompare(b, "en", {
    numeric: true,
    sensitivity: "base",
  });
  if (natural !== 0) return natural;
  return a < b ? -1 : 1;
}

/** 按商品编码 / 条码升序返回新数组，供智能补货、360° 全景与导出统一复用。 */
export function sortSkusByCodeAsc<
  T extends {
    skuCode?: string | null;
    barcode?: string | null;
    skuId?: string | null;
  },
>(items: readonly T[]): T[] {
  return [...items].sort(
    (a, b) =>
      compareProductCodeAsc(a.skuCode || a.barcode, b.skuCode || b.barcode) ||
      compareProductCodeAsc(a.barcode, b.barcode) ||
      compareProductCodeAsc(a.skuId, b.skuId),
  );
}

/**
 * 确定性智能补货聚合引擎：
 * 1. 按款号聚合色码库存与基础算法建议；
 * 2. 结合经营决策进行门控（允许补货 / 待确认 / 拦截）；
 * 3. 对热销款中因断货导致销量归零的色码按在售尺码均值进行断码配比补齐估算（显式标注）；
 * 4. 扣减已确认在途补货单，输出款级 MOQ 校验与色码明细矩阵。
 */
export function buildSmartReplenishmentStyles(input: {
  skus: SmartReplenishmentSkuInput[];
  decisionsByStyle: Map<string, StyleDecisionLite>;
  activeOrdersByStyle: Map<string, ActiveReplenishmentOrderLite[]>;
  horizonDays: number;
  minOrderQty: number;
  packSize: number;
  today: string;
}): SmartReplenishmentStylePlan[] {
  const byStyle = new Map<string, SmartReplenishmentSkuInput[]>();
  for (const sku of input.skus) {
    const key = normalizeStyle(sku.styleNo);
    if (!key) continue;
    const list = byStyle.get(key) || [];
    list.push(sku);
    byStyle.set(key, list);
  }

  const results: SmartReplenishmentStylePlan[] = [];
  for (const [styleKey, styleSkus] of byStyle.entries()) {
    const canonicalStyleNo = styleSkus[0].styleNo.trim();
    const supplierStyleCode =
      styleSkus
        .map((s) => (s.supplierStyleCode || "").trim())
        .find(Boolean) ?? "";
    const mainImageUrl =
      styleSkus.find((s) => s.mainImageUrl)?.mainImageUrl ?? null;
    const decision: StyleDecisionLite = input.decisionsByStyle.get(
      styleKey,
    ) ?? {
      phase: "待确认",
      replenishment: "待确认",
      sales: "待确认",
      tags: [],
    };
    const orders = (input.activeOrdersByStyle.get(styleKey) || []).filter(
      (order) => order.status === "ACTIVE",
    );
    const activeOrdered = orders.filter((o) => o.actionType === "ORDERED");
    const activeDeferred = orders.find(
      (o) =>
        o.actionType === "DEFERRED" &&
        (!o.deferUntil || o.deferUntil >= input.today),
    );
    const orderedBySku = new Map<string, number>();
    let styleConfirmedOrderedTotal = 0;
    for (const order of activeOrdered) {
      styleConfirmedOrderedTotal += order.totalQty;
      for (const item of order.skuItems) {
        orderedBySku.set(
          item.skuId,
          (orderedBySku.get(item.skuId) ?? 0) + item.orderedQty,
        );
      }
    }

    // 计算同款有动销色码的平均日销，供热销款断码配比估算参考。
    const activeSalesSkus = styleSkus.filter(
      (s) => (s.dailySales ?? 0) > 0 || (s.periodSalesQty ?? 0) > 0,
    );
    const styleDailySalesTotal = styleSkus.reduce(
      (sum, s) => sum + (s.dailySales != null && s.dailySales > 0 ? s.dailySales : 0),
      0,
    );
    const avgActiveSkuDaily =
      activeSalesSkus.length > 0
        ? styleDailySalesTotal / activeSalesSkus.length
        : 0;
    const horizon = Math.max(1, input.horizonDays);
    const pack = Math.max(1, input.packSize);

    let knownStock = false;
    // 同款下只有同色同码的 SKU 才合并计算净库存，不同色码间的负库存绝不冲减其他色码的正库存。
    const stockByColorSize = new Map<string, number>();
    for (const sku of styleSkus) {
      if (sku.availableQty != null && Number.isFinite(sku.availableQty)) {
        knownStock = true;
        const csKey = colorSizeKey(sku.colorName, sku.sizeName);
        stockByColorSize.set(
          csKey,
          (stockByColorSize.get(csKey) ?? 0) + sku.availableQty,
        );
      }
    }
    let totalAvailableQty = 0;
    let negativeStockQty = 0;
    for (const groupQty of stockByColorSize.values()) {
      if (groupQty > 0) totalAvailableQty += groupQty;
      else if (groupQty < 0) negativeStockQty += Math.abs(groupQty);
    }
    const countedBrokenColorSizes = new Set<string>();
    let minCoverageDays: number | null = null;
    let urgentSkuCount = 0;
    let reorderSkuCount = 0;
    let brokenSizeCount = 0;
    let rawSuggestedQty = 0;
    let netSuggestedQty = 0;

    const skuPlans: SmartReplenishmentSkuPlan[] = styleSkus.map((sku) => {
      if (
        sku.coverageDays != null &&
        Number.isFinite(sku.coverageDays) &&
        (minCoverageDays == null || sku.coverageDays < minCoverageDays)
      ) {
        minCoverageDays = sku.coverageDays;
      }
      if (sku.replenishmentStatus === "URGENT") urgentSkuCount++;
      if (sku.replenishmentStatus === "REORDER") reorderSkuCount++;

      const confirmedForSku = orderedBySku.get(sku.skuId) ?? 0;
      let baseSuggested = Math.max(0, sku.replenishmentQty ?? 0);
      let brokenSizeEstimated = false;
      let estimateNote: string | null = null;

      // 断码智能识别：同款正在动销（>= 0.5件/天且有其他色码在卖），且该色码同色同码合并净库存 <= 0。
      const csKey = colorSizeKey(sku.colorName, sku.sizeName);
      const colorSizeNetQty = stockByColorSize.get(csKey);
      const isBrokenOutOfStock =
        styleDailySalesTotal >= 0.5 &&
        activeSalesSkus.length >= 1 &&
        colorSizeNetQty != null &&
        colorSizeNetQty <= 0 &&
        sku.barcodeListingState !== "UNPUBLISHED";
      if (isBrokenOutOfStock) {
        if (!countedBrokenColorSizes.has(csKey)) {
          countedBrokenColorSizes.add(csKey);
          brokenSizeCount++;
          if (baseSuggested === 0 && avgActiveSkuDaily > 0) {
            // 保守按同款在售尺码均值的一半（0.6 系数）估算断码齐码需求，并显式标注“断码估算”。
            const estRaw = Math.ceil(avgActiveSkuDaily * 0.6 * horizon);
            baseSuggested = Math.max(
              pack,
              Math.ceil(estRaw / pack) * pack,
            );
            brokenSizeEstimated = true;
            estimateNote = `断码估算：同款在售均日销 ${avgActiveSkuDaily.toFixed(2)} 件，按 60% 尺码配比推算`;
          }
        }
      }

      const netForSku = Math.max(0, baseSuggested - confirmedForSku);
      rawSuggestedQty += baseSuggested;
      netSuggestedQty += netForSku;

      return {
        ...sku,
        confirmedOrderedQty: confirmedForSku,
        brokenSizeEstimated,
        netSuggestedQty: netForSku,
        estimateNote,
      };
    });

    // 若确认补货单未细化到 skuId，则按款总量扣减净需求。
    if (
      styleConfirmedOrderedTotal > 0 &&
      orderedBySku.size === 0 &&
      netSuggestedQty > 0
    ) {
      netSuggestedQty = Math.max(
        0,
        rawSuggestedQty - styleConfirmedOrderedTotal,
      );
    }

    // 决策门控判定（优先级：拦截 > 暂缓 > 已安排在途覆盖 > 可立即补货 / 待确认 > 充足）
    const isBlockedByDecision =
      decision.replenishment === "不允许补货" ||
      decision.sales === "已确认停售" ||
      decision.sales === "建议停售" ||
      Boolean(decision.backlog) ||
      decision.tags.includes("压仓库存");

    const hasDemand =
      rawSuggestedQty > 0 || urgentSkuCount > 0 || reorderSkuCount > 0 || brokenSizeCount > 0;

    let gate: DecisionGateState = "OK";
    let gateReason = "当前库存可满足销售周期";

    if (isBlockedByDecision) {
      gate = "BLOCKED";
      gateReason =
        decision.sales === "已确认停售" || decision.sales === "建议停售"
          ? `经营决策为「${decision.sales}」，已自动屏蔽补货建议`
          : decision.backlog || decision.tags.includes("压仓库存")
            ? "已标记压仓库存，优先消化现有库存"
            : "经营决策为「不允许补货」，已自动屏蔽";
    } else if (activeDeferred) {
      gate = "DEFERRED";
      gateReason = `已暂缓至 ${activeDeferred.deferUntil || "待定"}：${activeDeferred.note}`;
    } else if (!hasDemand) {
      gate = "OK";
      gateReason = "当前库存充足，暂无补货缺口";
    } else if (netSuggestedQty === 0 && styleConfirmedOrderedTotal > 0) {
      gate = "ORDERED";
      gateReason = `已确认补货 ${styleConfirmedOrderedTotal} 件在途，已覆盖当前缺口`;
    } else if (decision.replenishment === "允许补货") {
      gate = "ALLOWED";
      gateReason =
        urgentSkuCount > 0
          ? `允许补货 · ${urgentSkuCount} 个色码紧急断货`
          : brokenSizeCount > 0
            ? `允许补货 · ${brokenSizeCount} 个色码断码待补`
            : `允许补货 · 建议净补 ${netSuggestedQty} 件`;
    } else {
      gate = "PENDING_DECISION";
      gateReason = `库存已触发补货需求（建议 ${netSuggestedQty} 件），但经营决策补货资格仍为「待确认」`;
    }

    const moq = Math.max(0, input.minOrderQty);
    const moqMet = netSuggestedQty === 0 || netSuggestedQty >= moq;
    const moqShortfall =
      netSuggestedQty > 0 && moq > netSuggestedQty
        ? moq - netSuggestedQty
        : 0;

    const primaryOrder = activeOrdered[0] ?? activeDeferred ?? null;
    skuPlans.sort(
      (a, b) =>
        compareProductCodeAsc(a.skuCode || a.barcode, b.skuCode || b.barcode) ||
        compareProductCodeAsc(a.barcode, b.barcode) ||
        compareProductCodeAsc(a.skuId, b.skuId),
    );

    results.push({
      styleNo: canonicalStyleNo,
      supplierStyleCode,
      mainImageUrl,
      gate,
      gateReason,
      decision,
      totalAvailableQty: knownStock ? totalAvailableQty : null,
      negativeStockQty,
      minCoverageDays,
      dailySalesTotal: Number(styleDailySalesTotal.toFixed(2)),
      urgentSkuCount,
      reorderSkuCount,
      brokenSizeCount,
      rawSuggestedQty,
      confirmedOrderedQty: styleConfirmedOrderedTotal,
      netSuggestedQty,
      moqMet,
      moqShortfall,
      activeOrder: primaryOrder,
      skus: skuPlans,
    });
  }

  const gateWeight: Record<DecisionGateState, number> = {
    ALLOWED: 0,
    PENDING_DECISION: 1,
    ORDERED: 2,
    DEFERRED: 3,
    BLOCKED: 4,
    OK: 5,
  };
  results.sort(
    (a, b) =>
      gateWeight[a.gate] - gateWeight[b.gate] ||
      b.urgentSkuCount - a.urgentSkuCount ||
      b.netSuggestedQty - a.netSuggestedQty ||
      (a.minCoverageDays ?? 9999) - (b.minCoverageDays ?? 9999),
  );
  return results;
}

/** 采购补货单导出标准列定义（严格对应 20 列模板 A~T）。 */
export const replenishmentExportColumns = [
  { key: "image", label: "图片", width: 14 },
  { key: "styleNo", label: "款号", width: 18 },
  { key: "articleNo", label: "货号", width: 20 },
  { key: "barcode", label: "条码", width: 24 },
  { key: "supplierStyleCode", label: "供应商款式编码", width: 20 },
  { key: "colorName", label: "颜色", width: 12 },
  { key: "sizeName", label: "尺码", width: 10 },
  { key: "dailySales", label: "日销参考", width: 12 },
  { key: "availableQty", label: "在仓库存", width: 12 },
  { key: "coverageDays", label: "可售天数", width: 12 },
  { key: "confirmedOrderedQty", label: "已确认在途", width: 12 },
  { key: "netSuggestedQty", label: "净建议补货数", width: 14 },
  { key: "styleTotalQty", label: "款级总建议", width: 12 },
  { key: "gate", label: "补货门控", width: 16 },
  { key: "replenishment", label: "补货资格", width: 14 },
  { key: "sales", label: "销售状态", width: 14 },
  { key: "replenishmentStatus", label: "补货状态", width: 12 },
  { key: "brokenSizeEstimated", label: "是否断码估算", width: 14 },
  { key: "moqCheck", label: "MOQ校验", width: 14 },
  { key: "note", label: "说明", width: 38 },
] as const;

export const replenishmentExportInstructions = [
  "本采购建议单由唯品会智能补货闭环工作台生成，结合经营决策门控、分色码销量/库存及断码估算。",
  "款号、货号、条码与供应商款式编码保留文本格式；同款下分色码按条码升序排列；净建议补货数已扣减已确认的在途下单数量。",
  "标为「断码估算」的尺码代表当前缺货且近 7 天零销，系统已按同款有货尺码占比反推需求，请下单前结合历史码比核对。",
] as const;

export interface ReplenishmentExportRow {
  image: string;
  imageUrl: string | null;
  styleNo: string;
  articleNo: string;
  barcode: string;
  supplierStyleCode: string;
  colorName: string;
  sizeName: string;
  dailySales: number | null;
  availableQty: number | null;
  coverageDays: number | null;
  confirmedOrderedQty: number;
  netSuggestedQty: number;
  styleTotalQty: number;
  gate: string;
  replenishment: string;
  sales: string;
  replenishmentStatus: string;
  brokenSizeEstimated: string;
  moqCheck: string;
  note: string;
}

/** 将智能补货计划转换为标准 20 列采购补货单明细行（同款下按条码/商品编码升序）。 */
export function buildReplenishmentExportRows(
  plans: readonly SmartReplenishmentStylePlan[],
): ReplenishmentExportRow[] {
  return plans.flatMap((plan) =>
    sortSkusByCodeAsc(plan.skus)
      .filter((sku) => sku.netSuggestedQty > 0 || sku.brokenSizeEstimated)
      .map((sku) => ({
        image: "",
        imageUrl: sku.mainImageUrl || plan.mainImageUrl || null,
        styleNo: plan.styleNo,
        articleNo: (sku.articleNo || "").trim(),
        barcode: (sku.barcode || sku.skuCode || "").trim(),
        supplierStyleCode: (
          sku.supplierStyleCode ||
          plan.supplierStyleCode ||
          ""
        ).trim(),
        colorName: sku.colorName,
        sizeName: sku.sizeName,
        dailySales:
          sku.dailySales != null && Number.isFinite(sku.dailySales)
            ? Number(sku.dailySales.toFixed(2))
            : null,
        availableQty:
          sku.availableQty != null && Number.isFinite(sku.availableQty)
            ? sku.availableQty
            : null,
        coverageDays:
          sku.coverageDays != null && Number.isFinite(sku.coverageDays)
            ? sku.coverageDays
            : null,
        confirmedOrderedQty: sku.confirmedOrderedQty,
        netSuggestedQty: sku.netSuggestedQty,
        styleTotalQty: plan.netSuggestedQty,
        gate: decisionGateLabels[plan.gate],
        replenishment: plan.decision.replenishment,
        sales: plan.decision.sales,
        replenishmentStatus: replenishmentStatusLabels[sku.replenishmentStatus],
        brokenSizeEstimated: sku.brokenSizeEstimated ? "是" : "否",
        moqCheck: plan.moqMet ? "满足" : `差 ${plan.moqShortfall} 件`,
        note: sku.estimateNote || plan.gateReason,
      })),
  );
}

export interface StyleDailySalesSnapshot {
  styleNo: string;
  latestDate: string | null;
  yesterdaySales: number | null;
  last3DaysAvg: number | null;
  last7DaysAvg: number | null;
  prev7DaysAvg: number | null;
  consecutiveZeroSalesInStockDays: number;
  periodReturnRate: number | null;
  periodSalesQty: number | null;
}

export interface MonitoringAlertCandidate {
  alertKey: string;
  severity: AlertSeverity;
  alertType: AlertType;
  styleNo: string;
  title: string;
  summary: string;
  metrics: Record<string, unknown>;
}

/**
 * 确定性每日销量与库存监控巡检引擎。
 * 综合经营分析每日销量波动 + 经营决策资格 + 库存明细缺口，输出 P0/P1/P2 分级强提醒。
 */
export function evaluateDailyMonitoringAlerts(input: {
  plans: SmartReplenishmentStylePlan[];
  salesByStyle: Map<string, StyleDailySalesSnapshot>;
  config: MonitoringConfig;
}): MonitoringAlertCandidate[] {
  const alerts: MonitoringAlertCandidate[] = [];
  const { config } = input;
  const planMap = new Map<string, SmartReplenishmentStylePlan>();
  for (const plan of input.plans) {
    planMap.set(normalizeStyle(plan.styleNo), plan);
  }
  const allStyles = new Set<string>([
    ...planMap.keys(),
    ...input.salesByStyle.keys(),
  ]);

  for (const styleKey of allStyles) {
    const plan = planMap.get(styleKey);
    const sales = input.salesByStyle.get(styleKey);
    const styleNo = plan?.styleNo || sales?.styleNo || styleKey;
    const baseMetrics = {
      latestDate: sales?.latestDate ?? null,
      yesterdaySales: sales?.yesterdaySales ?? null,
      last7DaysAvg: sales?.last7DaysAvg ?? null,
      totalAvailableQty: plan?.totalAvailableQty ?? null,
      minCoverageDays: plan?.minCoverageDays ?? null,
      urgentSkuCount: plan?.urgentSkuCount ?? 0,
      brokenSizeCount: plan?.brokenSizeCount ?? 0,
      netSuggestedQty: plan?.netSuggestedQty ?? 0,
      confirmedOrderedQty: plan?.confirmedOrderedQty ?? 0,
      replenishmentQualification: plan?.decision.replenishment ?? "待确认",
      salesStatus: plan?.decision.sales ?? "待确认",
      gate: plan?.gate ?? "OK",
      periodReturnRate: sales?.periodReturnRate ?? null,
    };

    // 1. P0 · 可立即补货款出现紧急断货或覆盖天数跌破阈值
    if (
      plan &&
      plan.gate === "ALLOWED" &&
      (plan.urgentSkuCount > 0 ||
        (plan.minCoverageDays != null &&
          plan.minCoverageDays <= config.urgentCoverageDays &&
          plan.netSuggestedQty > 0))
    ) {
      alerts.push({
        alertKey: `STOCKOUT_URGENT:${styleKey}`,
        severity: "P0",
        alertType: "STOCKOUT_URGENT",
        styleNo,
        title: `${styleNo} 紧急断货待补（建议净补 ${plan.netSuggestedQty} 件）`,
        summary: `允许补货 · ${plan.urgentSkuCount} 个色码紧急，最短可售 ${plan.minCoverageDays ?? "—"} 天，在仓 ${plan.totalAvailableQty ?? "—"} 件`,
        metrics: baseMetrics,
      });
    }

    // 2. P0 · 昨日爆量且库存吃紧（即使已在途，爆量超出预期也强提醒）
    if (
      sales?.yesterdaySales != null &&
      sales.yesterdaySales >= config.spikeMinSales &&
      sales.last7DaysAvg != null &&
      sales.last7DaysAvg > 0 &&
      sales.yesterdaySales >= sales.last7DaysAvg * config.spikeMultiplier &&
      plan?.gate !== "BLOCKED" &&
      (plan?.minCoverageDays == null ||
        plan.minCoverageDays <= config.spikeMaxCoverageDays)
    ) {
      const ratio = Number(
        (sales.yesterdaySales / sales.last7DaysAvg).toFixed(1),
      );
      alerts.push({
        alertKey: `SALES_SPIKE:${styleKey}`,
        severity: "P0",
        alertType: "SALES_SPIKE",
        styleNo,
        title: `${styleNo} 昨日爆量 ${sales.yesterdaySales} 件（7日均 ${ratio} 倍）`,
        summary: `近7日日均 ${sales.last7DaysAvg.toFixed(1)} 件，在仓 ${plan?.totalAvailableQty ?? "—"} 件，最短可售 ${plan?.minCoverageDays ?? "—"} 天`,
        metrics: { ...baseMetrics, spikeRatio: ratio },
      });
    }

    // 3. P0 · 库存已出现急需补货，但经营决策补货资格仍卡在「待确认」
    if (
      plan &&
      plan.gate === "PENDING_DECISION" &&
      (plan.urgentSkuCount > 0 ||
        (plan.netSuggestedQty > 0 &&
          plan.minCoverageDays != null &&
          plan.minCoverageDays <= config.urgentCoverageDays))
    ) {
      alerts.push({
        alertKey: `DECISION_BLOCKED:${styleKey}`,
        severity: "P0",
        alertType: "DECISION_BLOCKED",
        styleNo,
        title: `${styleNo} 缺货但补货资格「待确认」（缺口 ${plan.netSuggestedQty} 件）`,
        summary: `${plan.urgentSkuCount} 个色码紧急、最短可售 ${plan.minCoverageDays ?? "—"} 天，请采购端尽快确认是否允许补货`,
        metrics: baseMetrics,
      });
    }

    // 4. P1 · 热销款出现断码风险（未停售且非屏蔽款）
    if (
      plan &&
      plan.brokenSizeCount > 0 &&
      plan.dailySalesTotal >= 1 &&
      plan.gate !== "BLOCKED" &&
      plan.gate !== "ORDERED" &&
      plan.gate !== "DEFERRED"
    ) {
      alerts.push({
        alertKey: `BROKEN_SIZE:${styleKey}`,
        severity: "P1",
        alertType: "BROKEN_SIZE",
        styleNo,
        title: `${styleNo} 热销断码（${plan.brokenSizeCount} 个色码售罄）`,
        summary: `整款日销 ${plan.dailySalesTotal} 件，但有 ${plan.brokenSizeCount} 个在售色码库存为 0，存在掉转化风险`,
        metrics: baseMetrics,
      });
    }

    // 5. P1 · 主力款销量骤降或有库存连续零销
    if (
      sales &&
      plan?.gate !== "BLOCKED" &&
      plan?.decision.sales !== "已确认停售"
    ) {
      const zeroAlert =
        sales.consecutiveZeroSalesInStockDays >= config.zeroSalesDays &&
        (sales.prev7DaysAvg ?? 0) >= config.dropMinBaseline;
      const dropAlert =
        sales.prev7DaysAvg != null &&
        sales.prev7DaysAvg >= config.dropMinBaseline &&
        sales.last3DaysAvg != null &&
        sales.last3DaysAvg <= sales.prev7DaysAvg * config.dropRatio;
      if (zeroAlert || dropAlert) {
        alerts.push({
          alertKey: `SALES_DROP:${styleKey}`,
          severity: "P1",
          alertType: "SALES_DROP",
          styleNo,
          title: zeroAlert
            ? `${styleNo} 有库存连续 ${sales.consecutiveZeroSalesInStockDays} 天零销量`
            : `${styleNo} 近3天销量骤降（${sales.last3DaysAvg?.toFixed(1)} vs 前期 ${sales.prev7DaysAvg?.toFixed(1)} 件/天）`,
          summary: `在仓 ${plan?.totalAvailableQty ?? "—"} 件，请结合罗盘曝光与转化排查是否降权、断码或活动结束`,
          metrics: {
            ...baseMetrics,
            last3DaysAvg: sales.last3DaysAvg,
            prev7DaysAvg: sales.prev7DaysAvg,
            consecutiveZeroSalesInStockDays:
              sales.consecutiveZeroSalesInStockDays,
          },
        });
      }
    }

    // 6. P2 · 退货率越线复核
    if (
      sales?.periodReturnRate != null &&
      sales.periodReturnRate > config.returnRateThreshold &&
      (sales.periodSalesQty ?? 0) >= 5 &&
      plan?.decision.sales !== "已确认停售"
    ) {
      alerts.push({
        alertKey: `HIGH_RETURN:${styleKey}`,
        severity: "P2",
        alertType: "HIGH_RETURN",
        styleNo,
        title: `${styleNo} 期间退货率 ${(sales.periodReturnRate * 100).toFixed(1)}% 越线`,
        summary: `近30天销量 ${sales.periodSalesQty} 件，退货率高于 ${(config.returnRateThreshold * 100).toFixed(0)}%，建议复核尺码/品质与补货决策`,
        metrics: baseMetrics,
      });
    }

    // 7. P2 · 库存积压滞销
    if (
      plan &&
      plan.totalAvailableQty != null &&
      plan.totalAvailableQty >= 20 &&
      plan.minCoverageDays != null &&
      plan.minCoverageDays > config.overstockDays &&
      plan.decision.sales !== "已确认停售"
    ) {
      alerts.push({
        alertKey: `OVERSTOCK:${styleKey}`,
        severity: "P2",
        alertType: "OVERSTOCK",
        styleNo,
        title: `${styleNo} 可售天数达 ${plan.minCoverageDays} 天（积压预警）`,
        summary: `在仓 ${plan.totalAvailableQty} 件、整款日销 ${plan.dailySalesTotal} 件，建议在经营决策评估压仓或营销消化`,
        metrics: baseMetrics,
      });
    }
  }

  const severityOrder: Record<AlertSeverity, number> = { P0: 0, P1: 1, P2: 2 };
  alerts.sort(
    (a, b) =>
      severityOrder[a.severity] - severityOrder[b.severity] ||
      a.alertType.localeCompare(b.alertType) ||
      a.styleNo.localeCompare(b.styleNo),
  );
  return alerts;
}

/** 生成企微 / 钉钉 / 飞书 / 自定义 Webhook 推送报文。 */
export function formatMonitoringWebhookPayload(
  provider: WebhookProvider,
  input: {
    mode: "p0_instant" | "daily_digest" | "test";
    appOrigin: string;
    reportDate: string | null;
    yesterdaySalesTotal: number;
    last7DaysAvgTotal: number;
    p0Count: number;
    p1Count: number;
    p2Count: number;
    actionableStyleCount: number;
    actionableTotalQty: number;
    pendingDecisionCount: number;
    topAlerts: Array<{
      severity: AlertSeverity;
      styleNo: string;
      title: string;
      summary: string;
    }>;
  },
): Record<string, unknown> {
  const origin = input.appOrigin.replace(/\/+$/, "");
  const inventoryLink = `${origin}/operations/vip/inventory`;
  const decisionsLink = `${origin}/operations/vip/operating-decisions`;
  const heading =
    input.mode === "test"
      ? "【XUTI 监控测试】唯品会销量与库存强提醒通道已连通"
      : input.mode === "p0_instant"
        ? `【XUTI P0 强预警】发现 ${input.p0Count} 条紧急断货/爆量/待确认提醒`
        : `【XUTI 每日监控早报】${input.reportDate || "最新"} 销量与智能补货摘要`;

  const lines = [
    `### ${heading}`,
    `- 昨日总销量：**${input.yesterdaySalesTotal}** 件（近7日日均 ${input.last7DaysAvgTotal.toFixed(1)} 件）`,
    `- 活跃预警：**P0 紧急 ${input.p0Count}** · P1 异动 ${input.p1Count} · P2 关注 ${input.p2Count}`,
    `- 智能补货：可立即补货 **${input.actionableStyleCount} 款（${input.actionableTotalQty} 件）** · 缺货待采购确认 **${input.pendingDecisionCount} 款**`,
  ];
  if (input.topAlerts.length) {
    lines.push("", "**重点预警 Top 项：**");
    for (const item of input.topAlerts.slice(0, 8)) {
      lines.push(`- [${item.severity}] **${item.title}** — ${item.summary}`);
    }
  }
  lines.push(
    "",
    `[进入库存明细处理补货](${inventoryLink}) · [进入经营决策拍板](${decisionsLink})`,
  );
  const markdown = lines.join("\n");

  if (provider === "wecom") {
    return { msgtype: "markdown", markdown: { content: markdown } };
  }
  if (provider === "dingtalk") {
    return {
      msgtype: "markdown",
      markdown: { title: heading, text: markdown },
    };
  }
  if (provider === "feishu") {
    return {
      msg_type: "interactive",
      card: {
        header: {
          title: { tag: "plain_text", content: heading },
          template:
            input.mode === "p0_instant" || input.p0Count > 0 ? "red" : "blue",
        },
        elements: [{ tag: "markdown", content: markdown }],
      },
    };
  }
  return {
    event: `vip_monitoring.${input.mode}`,
    title: heading,
    summary: input,
    markdown,
    links: { inventory: inventoryLink, decisions: decisionsLink },
  };
}
