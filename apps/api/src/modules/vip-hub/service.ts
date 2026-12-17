import ExcelJS from "exceljs";
import sharp from "sharp";
import { z } from "zod";
import {
  camel,
  db,
  one,
  rows,
  type Row,
  type Tx,
} from "../../../../../packages/database/src/index.js";
import { selectionScope, selectionSchema } from "../../../../../packages/database/src/selection-scope.js";
import {
  emptyOperatingFeedback,
  evaluateOperatingDecision,
  operatingFeedbackSchema,
  type OperatingDay,
  type OperatingSource,
} from "../../../../../packages/contracts/src/product-operating-decisions.js";
import {
  calculateReplenishmentPlan,
  type ReplenishmentPolicy,
} from "../../../../../packages/contracts/src/inventory-replenishment.js";
import {
  alertActionSchema,
  buildReplenishmentExportRows,
  buildSmartReplenishmentStyles,
  defaultMonitoringConfig,
  evaluateDailyMonitoringAlerts,
  formatMonitoringWebhookPayload,
  monitoringConfigSchema,
  monitoringSettingsWriteSchema,
  replenishmentExportColumns,
  replenishmentExportInstructions,
  replenishmentOrderCreateSchema,
  replenishmentOrderStatusSchema,
  webhookProviderSchema,
  type ActiveReplenishmentOrderLite,
  type MonitoringConfig,
  type SmartReplenishmentSkuInput,
  type SmartReplenishmentStylePlan,
  type StyleDailySalesSnapshot,
  type StyleDecisionLite,
  type WebhookProvider,
} from "../../../../../packages/contracts/src/vip-operations-hub.js";
import {
  audit,
  command,
  fail,
  id,
  parse,
  type Context,
} from "../../core.js";
import {
  decryptSecret,
  encryptionReady,
  encryptSecret,
} from "../analytics/secrets.js";
import { applyCompassReferences } from "../inventory/compass-reference.js";
import { applyCompassImages } from "../inventory/compass-images.js";
import { applyInventoryUserImages, readInventoryImage } from "../inventory/images.js";
import { applyVipInventoryCatalog, inventoryListingCte } from "../inventory/vip-catalog.js";
import { jushuitanSource } from "../inventory/jushuitan.js";
import { replenishmentPolicy } from "../inventory/replenishment-policy.js";
import {
  inventoryCalculationPolicy,
  inventoryFormulaSql,
} from "../inventory/calculation-policy.js";
import { inventoryCalculationFields } from "../inventory/calculation-fields.js";
import { readStoredImage } from "../style-selections/image-storage.js";

const normalizeStyle = (value: string) => value.trim().toUpperCase();

const shanghaiToday = () =>
  new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());

const shanghaiClock = () => {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(new Date());
  const pick = (type: string) =>
    parts.find((part) => part.type === type)?.value || "00";
  return {
    date: `${pick("year")}-${pick("month")}-${pick("day")}`,
    hour: Number(pick("hour")),
    minute: Number(pick("minute")),
  };
};

const addIsoDays = (date: string, days: number) => {
  const value = new Date(`${date}T00:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
};

interface StoredWebhookChannel {
  id: string;
  name: string;
  provider: WebhookProvider;
  urlEncrypted?: string | null;
  urlPlain?: string | null;
  urlMasked: string;
  enabled: boolean;
  pushP0Instant: boolean;
  pushDailyDigest: boolean;
  lastPushAt?: string | null;
  lastError?: string | null;
}

function maskWebhookUrl(url: string) {
  try {
    const parsed = new URL(url);
    const tail = url.slice(-6);
    return `${parsed.origin}${parsed.pathname.slice(0, 18)}…${tail}`;
  } catch {
    return "已配置";
  }
}

function assertSafeWebhookUrl(raw: string) {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    fail("VALIDATION_ERROR", "Webhook 地址格式无效", 400);
  }
  if (parsed.protocol !== "https:") {
    fail("VALIDATION_ERROR", "外部推送 Webhook 仅支持 https:// 地址", 400);
  }
  const host = parsed.hostname.toLowerCase();
  if (
    host === "localhost" ||
    host === "127.0.0.1" ||
    host === "::1" ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    /^10\./.test(host) ||
    /^192\.168\./.test(host) ||
    /^172\.(1[6-9]|2\d|3[0-1])\./.test(host) ||
    /^169\.254\./.test(host)
  ) {
    fail("VALIDATION_ERROR", "禁止配置内网或回环地址作为 Webhook 目标", 400);
  }
  return parsed.toString();
}

function encodeWebhookUrl(rawUrl: string): Pick<
  StoredWebhookChannel,
  "urlEncrypted" | "urlPlain" | "urlMasked"
> {
  const safeUrl = assertSafeWebhookUrl(rawUrl);
  if (encryptionReady()) {
    return {
      urlEncrypted: encryptSecret(safeUrl),
      urlPlain: null,
      urlMasked: maskWebhookUrl(safeUrl),
    };
  }
  return {
    urlEncrypted: null,
    urlPlain: safeUrl,
    urlMasked: maskWebhookUrl(safeUrl),
  };
}

function decodeWebhookUrl(channel: StoredWebhookChannel): string | null {
  if (channel.urlEncrypted) {
    if (!encryptionReady()) return null;
    try {
      return decryptSecret(channel.urlEncrypted);
    } catch {
      return null;
    }
  }
  return channel.urlPlain || null;
}

function sanitizeChannelForClient(channel: StoredWebhookChannel) {
  return {
    id: channel.id,
    name: channel.name,
    provider: channel.provider,
    urlConfigured: Boolean(channel.urlEncrypted || channel.urlPlain),
    urlMasked: channel.urlMasked || "",
    enabled: channel.enabled,
    pushP0Instant: channel.pushP0Instant,
    pushDailyDigest: channel.pushDailyDigest,
    lastPushAt: channel.lastPushAt ?? null,
    lastError: channel.lastError ?? null,
  };
}

/** 批量读取指定款号（或全量档案款）的经营决策结论，按权限决定是否引入罗盘销售依据。 */
export async function loadStyleDecisionsByStyleNos(
  tx: Tx,
  styleNos: string[] | null,
  includeSales: boolean,
): Promise<{
  tableId: string | null;
  byStyle: Map<
    string,
    StyleDecisionLite & {
      rowId: string;
      rowVersion: number;
      version: number;
      feedback: ReturnType<typeof operatingFeedbackSchema.parse>;
      updatedAt: string | null;
      updatedBy: string | null;
      evidence: ReturnType<typeof evaluateOperatingDecision>["evidence"];
      needsReconfirmation: boolean;
    }
  >;
}> {
  const byStyle = new Map<
    string,
    StyleDecisionLite & {
      rowId: string;
      rowVersion: number;
      version: number;
      feedback: ReturnType<typeof operatingFeedbackSchema.parse>;
      updatedAt: string | null;
      updatedBy: string | null;
      evidence: ReturnType<typeof evaluateOperatingDecision>["evidence"];
      needsReconfirmation: boolean;
    }
  >();
  const archive = await one(
    tx,
    "SELECT id::text FROM public.project_tables WHERE system_key='PRODUCT_ARCHIVE' AND deleted_at IS NULL",
  );
  if (!archive) return { tableId: null, byStyle };
  const schema = selectionSchema(archive.id);
  const normalizedFilter = styleNos
    ? [...new Set(styleNos.map(normalizeStyle).filter(Boolean))]
    : null;
  if (normalizedFilter && !normalizedFilter.length) {
    return { tableId: archive.id, byStyle };
  }

  const archiveRows = normalizedFilter
    ? await rows(
        tx,
        `SELECT id::text, xuti_style_no, version
         FROM ${schema}.style_selections
         WHERE NULLIF(btrim(xuti_style_no), '') IS NOT NULL
           AND upper(btrim(xuti_style_no)) = ANY($1::text[])
         ORDER BY id`,
        normalizedFilter,
      )
    : await rows(
        tx,
        `SELECT id::text, xuti_style_no, version
         FROM ${schema}.style_selections
         WHERE NULLIF(btrim(xuti_style_no), '') IS NOT NULL
         ORDER BY id`,
      );
  if (!archiveRows.length) return { tableId: archive.id, byStyle };

  const saved = await rows(
    tx,
    `SELECT d.*, u.display_name AS updated_by_name
     FROM public.product_operating_decisions d
     JOIN public.users u ON u.id = d.updated_by
     WHERE d.table_id = $1::bigint AND d.row_id = ANY($2::bigint[])`,
    archive.id,
    archiveRows.map((row) => row.id),
  );
  const savedById = new Map(saved.map((row) => [String(row.row_id), row]));

  let source: OperatingSource | null = null;
  const daysByStyle = new Map<string, OperatingDay[]>();
  const unavailable = includeSales
    ? undefined
    : "需要经营分析查看权限才能读取销售依据";
  if (includeSales) {
    const rawSource = await one(
      tx,
      `SELECT i.id::text, i.start_date::text, i.end_date::text, i.completed_at
       FROM public.compass_active_imports a
       JOIN public.compass_imports i ON i.id = a.import_id
       WHERE a.dimension='style' AND i.dimension='style' AND i.status='COMPLETE'`,
    );
    if (rawSource) {
      source = {
        id: rawSource.id,
        startDate: rawSource.start_date,
        endDate: rawSource.end_date,
        importedAt: rawSource.completed_at
          ? new Date(rawSource.completed_at).toISOString()
          : null,
      };
      const styles = [
        ...new Set(archiveRows.map((row) => normalizeStyle(row.xuti_style_no))),
      ];
      const records = await rows(
        tx,
        `SELECT upper(btrim(style_no)) AS style_key, business_date::text AS date, entity_key,
          payload->'saleAge' AS sale_age, payload->>'firstListedAt' AS first_listed_at,
          jsonb_build_object(
            'salesQty', payload->'metrics'->'salesQty',
            'returnsQty', payload->'metrics'->'returnsQty',
            'exposure', payload->'metrics'->'exposure',
            'detailViews', payload->'metrics'->'detailViews',
            'cartUsers', payload->'metrics'->'cartUsers',
            'onSaleStock', payload->'metrics'->'onSaleStock',
            'saleableStock', payload->'metrics'->'saleableStock'
          ) AS metrics
         FROM public.compass_records
         WHERE import_id=$1::bigint
           AND upper(btrim(style_no))=ANY($2::text[])
           AND business_date BETWEEN $3::date AND $4::date
         ORDER BY style_no, business_date, entity_key`,
        source.id,
        styles,
        source.startDate,
        source.endDate,
      );
      for (const record of records) {
        const metrics = Object.fromEntries(
          Object.entries(record.metrics).map(([key, value]) => {
            const stock = key === "onSaleStock" || key === "saleableStock";
            return [
              key,
              value == null || (stock && typeof value !== "number")
                ? null
                : Number(value),
            ];
          }),
        ) as OperatingDay["metrics"];
        const list = daysByStyle.get(record.style_key) || [];
        list.push({
          date: record.date,
          entityKey: record.entity_key,
          saleAge: record.sale_age == null ? null : Number(record.sale_age),
          firstListedAt: record.first_listed_at,
          metrics,
        });
        daysByStyle.set(record.style_key, list);
      }
    }
  }

  const evaluationDate = shanghaiToday();
  for (const row of archiveRows) {
    const key = normalizeStyle(row.xuti_style_no);
    if (byStyle.has(key)) continue;
    const stored = savedById.get(String(row.id));
    const renamed =
      stored != null &&
      normalizeStyle(stored.style_no) !== normalizeStyle(row.xuti_style_no);
    const feedback =
      stored && !renamed
        ? operatingFeedbackSchema.parse(stored.feedback)
        : emptyOperatingFeedback();
    const decision = evaluateOperatingDecision(
      feedback,
      daysByStyle.get(key) || [],
      source,
      evaluationDate,
      unavailable,
    );
    byStyle.set(key, {
      rowId: String(row.id),
      rowVersion: Number(row.version || 0),
      version: stored?.version || 0,
      phase: decision.phase,
      replenishment: decision.replenishment,
      sales: decision.sales,
      tags: decision.tags,
      reasons: decision.reasons,
      backlog: feedback.backlog,
      feedback,
      updatedAt: stored?.updated_at
        ? new Date(stored.updated_at).toISOString()
        : null,
      updatedBy: stored?.updated_by_name || null,
      evidence: decision.evidence,
      needsReconfirmation: renamed,
    });
  }

  return { tableId: archive.id, byStyle };
}

/** 读取活跃（或含历史）智能补货确认/暂缓单，按款号归组。 */
export async function loadActiveReplenishmentOrders(
  tx: Tx,
  styleNos: string[] | null = null,
  includeHistory = false,
): Promise<Map<string, ActiveReplenishmentOrderLite[]>> {
  const byStyle = new Map<string, ActiveReplenishmentOrderLite[]>();
  const normalized = styleNos
    ? [...new Set(styleNos.map(normalizeStyle).filter(Boolean))]
    : null;
  if (normalized && !normalized.length) return byStyle;
  const conditions = [includeHistory ? "true" : "status = 'ACTIVE'"];
  const params: unknown[] = [];
  if (normalized) {
    params.push(normalized);
    conditions.push(`upper(btrim(style_no)) = ANY($${params.length}::text[])`);
  }
  const list = await rows(
    tx,
    `SELECT id::text, style_no, action_type, status, total_qty, sku_items,
      expected_arrival_date::text, defer_until::text, note, created_by_name, created_at
     FROM public.vip_replenishment_orders
     WHERE ${conditions.join(" AND ")}
     ORDER BY created_at DESC, id DESC
     LIMIT 2000`,
    ...params,
  );
  for (const item of list) {
    const key = normalizeStyle(item.style_no);
    const group = byStyle.get(key) || [];
    group.push({
      id: item.id,
      styleNo: item.style_no,
      actionType: item.action_type,
      status: item.status,
      totalQty: Number(item.total_qty || 0),
      skuItems: Array.isArray(item.sku_items) ? item.sku_items : [],
      expectedArrivalDate: item.expected_arrival_date || null,
      deferUntil: item.defer_until || null,
      note: item.note || "",
      createdByName: item.created_by_name || "",
      createdAt: new Date(item.created_at).toISOString(),
    });
    byStyle.set(key, group);
  }
  return byStyle;
}

/** 聚合罗盘款号日报：返回单款近 30 天日级趋势与全店昨日/近 7 日日均销量摘要。 */
export async function loadStyleSalesSnapshots(
  tx: Tx,
  styleNos: string[] | null = null,
): Promise<{
  latestDate: string | null;
  yesterdaySalesTotal: number;
  last7DaysAvgTotal: number;
  byStyle: Map<string, StyleDailySalesSnapshot>;
  seriesByStyle: Map<
    string,
    Array<{
      date: string;
      salesQty: number;
      returnsQty: number;
      exposure: number;
      detailViews: number;
      cartUsers: number;
      saleableStock: number | null;
    }>
  >;
}> {
  const byStyle = new Map<string, StyleDailySalesSnapshot>();
  const seriesByStyle = new Map<
    string,
    Array<{
      date: string;
      salesQty: number;
      returnsQty: number;
      exposure: number;
      detailViews: number;
      cartUsers: number;
      saleableStock: number | null;
    }>
  >();
  const active = await one(
    tx,
    `SELECT i.id::text, i.start_date::text, i.end_date::text
     FROM public.compass_active_imports a
     JOIN public.compass_imports i ON i.id = a.import_id
     WHERE a.dimension='style' AND i.dimension='style' AND i.status='COMPLETE'`,
  );
  if (!active) {
    return {
      latestDate: null,
      yesterdaySalesTotal: 0,
      last7DaysAvgTotal: 0,
      byStyle,
      seriesByStyle,
    };
  }
  const latestDate: string = active.end_date;
  const windowStart = addIsoDays(latestDate, -29);
  const normalized = styleNos
    ? [...new Set(styleNos.map(normalizeStyle).filter(Boolean))]
    : null;
  if (normalized && !normalized.length) {
    return {
      latestDate,
      yesterdaySalesTotal: 0,
      last7DaysAvgTotal: 0,
      byStyle,
      seriesByStyle,
    };
  }

  const params: unknown[] = [active.id, windowStart, latestDate];
  let styleClause = "";
  if (normalized) {
    params.push(normalized);
    styleClause = `AND upper(btrim(style_no)) = ANY($${params.length}::text[])`;
  }
  const list = await rows(
    tx,
    `SELECT upper(btrim(style_no)) AS style_key,
       min(btrim(style_no)) AS style_no,
       business_date::text AS business_date,
       sum(COALESCE((payload->'metrics'->>'salesQty')::numeric, 0))::int AS sales_qty,
       sum(COALESCE((payload->'metrics'->>'returnsQty')::numeric, 0))::int AS returns_qty,
       sum(COALESCE((payload->'metrics'->>'exposure')::numeric, 0))::int AS exposure,
       sum(COALESCE((payload->'metrics'->>'detailViews')::numeric, 0))::int AS detail_views,
       sum(COALESCE((payload->'metrics'->>'cartUsers')::numeric, 0))::int AS cart_users,
       CASE WHEN count((payload->'metrics'->>'saleableStock')) > 0
         THEN sum(COALESCE((payload->'metrics'->>'saleableStock')::numeric, 0))::int
         ELSE NULL END AS saleable_stock
     FROM public.compass_records
     WHERE import_id = $1::bigint
       AND business_date BETWEEN $2::date AND $3::date
       AND NULLIF(btrim(style_no), '') IS NOT NULL
       ${styleClause}
     GROUP BY upper(btrim(style_no)), business_date
     ORDER BY style_key, business_date`,
    ...params,
  );

  type StyleSalesDayPoint = {
    date: string;
    salesQty: number;
    returnsQty: number;
    exposure: number;
    detailViews: number;
    cartUsers: number;
    saleableStock: number | null;
  };
  const rawByStyle = new Map<
    string,
    {
      styleNo: string;
      days: StyleSalesDayPoint[];
    }
  >();
  for (const row of list) {
    const entry: { styleNo: string; days: StyleSalesDayPoint[] } =
      rawByStyle.get(row.style_key) ?? {
        styleNo: String(row.style_no),
        days: [],
      };
    entry.days.push({
      date: row.business_date,
      salesQty: Number(row.sales_qty || 0),
      returnsQty: Number(row.returns_qty || 0),
      exposure: Number(row.exposure || 0),
      detailViews: Number(row.detail_views || 0),
      cartUsers: Number(row.cart_users || 0),
      saleableStock:
        row.saleable_stock == null ? null : Number(row.saleable_stock),
    });
    rawByStyle.set(row.style_key, entry);
  }

  const d3Start = addIsoDays(latestDate, -2);
  const d7Start = addIsoDays(latestDate, -6);
  const prev7Start = addIsoDays(latestDate, -13);
  const prev7End = addIsoDays(latestDate, -7);

  let yesterdaySalesTotal = 0;
  let last7Total = 0;

  for (const [styleKey, entry] of rawByStyle.entries()) {
    seriesByStyle.set(styleKey, entry.days);
    const byDate = new Map(entry.days.map((day) => [day.date, day]));
    const latestDay = byDate.get(latestDate);
    const yesterdaySales = latestDay ? latestDay.salesQty : 0;
    yesterdaySalesTotal += yesterdaySales;

    let sum3 = 0;
    let sum7 = 0;
    let sumPrev7 = 0;
    let periodSales = 0;
    let periodReturns = 0;
    for (const day of entry.days) {
      periodSales += day.salesQty;
      periodReturns += day.returnsQty;
      if (day.date >= d3Start && day.date <= latestDate) sum3 += day.salesQty;
      if (day.date >= d7Start && day.date <= latestDate) {
        sum7 += day.salesQty;
        last7Total += day.salesQty;
      }
      if (day.date >= prev7Start && day.date <= prev7End) {
        sumPrev7 += day.salesQty;
      }
    }

    // 从最新一天倒推连续有可售库存却零销量的天数。
    let consecutiveZero = 0;
    for (let offset = 0; offset < 14; offset++) {
      const date = addIsoDays(latestDate, -offset);
      const day = byDate.get(date);
      if (!day) break;
      if (day.salesQty === 0 && (day.saleableStock == null || day.saleableStock > 0)) {
        consecutiveZero++;
      } else {
        break;
      }
    }

    byStyle.set(styleKey, {
      styleNo: entry.styleNo,
      latestDate,
      yesterdaySales,
      last3DaysAvg: Number((sum3 / 3).toFixed(2)),
      last7DaysAvg: Number((sum7 / 7).toFixed(2)),
      prev7DaysAvg: Number((sumPrev7 / 7).toFixed(2)),
      consecutiveZeroSalesInStockDays: consecutiveZero,
      periodReturnRate:
        periodSales > 0 ? Number((periodReturns / periodSales).toFixed(4)) : null,
      periodSalesQty: periodSales,
    });
  }

  return {
    latestDate,
    yesterdaySalesTotal,
    last7DaysAvgTotal: Number((last7Total / 7).toFixed(1)),
    byStyle,
    seriesByStyle,
  };
}

/** 内部全量计算智能补货计划（复用聚水潭快照、个人补货策略、计算公式、经营决策与确认在途单）。 */
export async function computeSmartReplenishmentPlans(
  tx: Tx,
  options: {
    userId?: string;
    styleNos?: string[] | null;
    includeSales?: boolean;
    includeImages?: boolean;
  } = {},
): Promise<{
  policy: ReplenishmentPolicy;
  stockSource: "jushuitan" | "internal";
  stockUpdatedAt: string | null;
  reportEndDate: string | null;
  plans: SmartReplenishmentStylePlan[];
  decisionDetails: Awaited<ReturnType<typeof loadStyleDecisionsByStyleNos>>;
}> {
  const storedPolicy = await replenishmentPolicy(options.userId, tx);
  const policy = storedPolicy.policy;
  const externalSource = await jushuitanSource(tx);
  const external = Boolean(externalSource?.finished_at);
  const calculation = external
    ? await inventoryCalculationPolicy(options.userId, tx)
    : null;
  const allCalcFields = external
    ? await inventoryCalculationFields(options.userId, tx)
    : [];
  const visibleCalcFields = allCalcFields.filter((f) => !f.hidden);
  const replenishmentStockField = external
    ? allCalcFields.find((f) => f.name === "在仓总库存") ??
      allCalcFields.find((f) => f.name === "在仓可用库存") ??
      visibleCalcFields[0]
    : null;
  const replenishmentFormula = external
    ? replenishmentStockField?.formula ?? calculation?.formula ?? null
    : null;
  const replenishmentStockLabel = external
    ? replenishmentStockField?.name ?? "在仓总库存"
    : "可售库存";

  const period = policy.referencePeriod || "30d";
  const referenceStart = period.endsWith("d")
    ? `i.end_date-${Number(period.slice(0, -1)) - 1}`
    : `(i.end_date-interval '${period === "1y" ? 12 : Number(period.slice(0, -1))} months'+interval '1 day')::date`;

  const normalizedFilter = options.styleNos
    ? [...new Set(options.styleNos.map(normalizeStyle).filter(Boolean))]
    : null;
  if (normalizedFilter && !normalizedFilter.length) {
    const decisionDetails = await loadStyleDecisionsByStyleNos(
      tx,
      [],
      options.includeSales !== false,
    );
    return {
      policy,
      stockSource: external ? "jushuitan" : "internal",
      stockUpdatedAt: externalSource?.finished_at
        ? new Date(externalSource.finished_at).toISOString()
        : null,
      reportEndDate: null,
      plans: [],
      decisionDetails,
    };
  }

  const vals: unknown[] = [];
  let styleWhere = "NULLIF(btrim(pr.style_no), '') IS NOT NULL";
  if (normalizedFilter) {
    vals.push(normalizedFilter);
    styleWhere += ` AND upper(btrim(pr.style_no)) = ANY($${vals.length}::text[])`;
  }

  const meta = await one(
    tx,
    `WITH compass_source AS (
       SELECT i.id, i.file_name, i.start_date, i.end_date, i.normalization_version
       FROM compass_active_imports a
       JOIN compass_imports i ON i.id = a.import_id
       WHERE a.dimension='barcode' AND i.dimension='barcode' AND i.status='COMPLETE'
     ), reference_window AS (
       SELECT ${referenceStart} AS start_date, i.end_date FROM compass_source i
     ), history_coverage AS (
       SELECT count(d.business_date)::int AS covered_days
       FROM reference_window i
       JOIN compass_barcode_history_days d ON d.business_date BETWEEN i.start_date AND i.end_date
     )
     SELECT i.id::text AS source_id, i.file_name AS source_file_name,
       i.start_date::text AS source_start_date, i.end_date::text AS source_end_date,
       i.normalization_version AS source_version,
       rw.start_date::text AS window_start_date, rw.end_date::text AS window_end_date,
       COALESCE(hc.covered_days, 0) AS window_covered_days
     FROM history_coverage hc
     LEFT JOIN compass_source i ON true
     LEFT JOIN reference_window rw ON true`,
  );

  const source = meta?.source_id
    ? {
        id: meta.source_id,
        file_name: meta.source_file_name,
        start_date: meta.source_start_date,
        end_date: meta.source_end_date,
        normalization_version: meta.source_version,
      }
    : null;
  const window = {
    period,
    start_date: meta?.window_start_date || null,
    end_date: meta?.window_end_date || null,
    days: meta?.window_start_date
      ? Math.round(
          (Date.parse(meta.window_end_date) -
            Date.parse(meta.window_start_date)) /
            86400000,
        ) + 1
      : 0,
    covered_days: Number(meta?.window_covered_days || 0),
    complete: false,
    method: policy.dailySalesMethod,
  };
  window.complete =
    Boolean(source) && window.days > 0 && window.covered_days === window.days;

  const rawSkus = await rows(
    tx,
    `${inventoryListingCte}, shipment_stock AS (
       SELECT i.sku_id, sh.warehouse_id,
         COALESCE(sum(i.quantity) FILTER (WHERE sh.purchase_order_id IS NOT NULL AND sh.status IN ('SHIPPED','DELIVERED')),0) AS in_transit_qty,
         COALESCE(sum(i.quantity) FILTER (WHERE sh.transfer_id IS NOT NULL AND sh.status IN ('SHIPPED','DELIVERED')),0) AS transfer_transit_qty,
         COALESCE(sum(i.qualified_qty-i.putaway_qty) FILTER (WHERE sh.status='INSPECTED'),0) AS incoming_qty
       FROM inventory_shipment_items i
       JOIN inventory_shipments sh ON sh.id = i.shipment_id
       GROUP BY i.sku_id, sh.warehouse_id
     )
     SELECT s.id::text AS sku_id, s.product_id::text AS product_id, s.sku_code, s.barcode,
       s.color_name, s.size_name, pr.style_no, pr.main_image_url,
       NULLIF(trim(pr.custom_fields->>'f00000000000000000000000000000001'), '') AS supplier_style_code,
       lower(COALESCE(NULLIF(trim(s.barcode),''), trim(s.sku_code))) AS barcode_key,
       CASE WHEN bs.matches>1 THEN 'AMBIGUOUS' WHEN bs.style_no=trim(pr.style_no) THEN bs.barcode_listing_state
         WHEN bs.matches=1 THEN 'CONFLICT' ELSE 'UNMATCHED' END AS barcode_listing_state,
       ${
         external
           ? `${inventoryFormulaSql(replenishmentFormula)} AS warehouse_total_qty,
              COALESCE(jst.in_transit_qty, 0) AS in_transit_qty,
              COALESCE(jst.transfer_transit_qty, 0) AS transfer_transit_qty,
              COALESCE(jst.incoming_qty, 0) AS incoming_qty`
           : `COALESCE(sum(b.physical_qty - b.reserved_qty - b.damaged_qty), 0) AS available_qty,
              COALESCE(sum(sh.in_transit_qty), 0) AS in_transit_qty,
              COALESCE(sum(sh.transfer_transit_qty), 0) AS transfer_transit_qty,
              COALESCE(sum(sh.incoming_qty), 0) AS incoming_qty`
       },
       max(NULLIF(trim(ref.article_no), '')) AS article_no,
       max(ref.daily_sales::text) AS daily_sales,
       max(ref.return_rate::text) AS return_rate
     FROM skus s
     JOIN products pr ON pr.id = s.product_id
     ${
       external
         ? `CROSS JOIN (SELECT active_run_id FROM jushuitan_inventory_settings WHERE id=1) w
            LEFT JOIN jushuitan_inventory_snapshots jst ON jst.run_id = w.active_run_id AND jst.sku_code = s.sku_code`
         : `LEFT JOIN inventory_balances b ON b.sku_id = s.id
            LEFT JOIN shipment_stock sh ON sh.sku_id = s.id AND sh.warehouse_id = b.warehouse_id`
     }
     LEFT JOIN inventory_sku_references ref ON ref.sku_id = s.id
     LEFT JOIN inventory_barcode_status bs ON bs.barcode_key = lower(COALESCE(NULLIF(trim(s.barcode),''), trim(s.sku_code)))
     WHERE ${styleWhere}
     GROUP BY s.id, s.product_id, s.sku_code, s.barcode, s.color_name, s.size_name, pr.style_no, pr.main_image_url,
       pr.custom_fields->>'f00000000000000000000000000000001',
       bs.matches, bs.style_no, bs.barcode_listing_state${external ? ", jst.physical_qty, jst.in_transit_qty, jst.transfer_transit_qty, jst.incoming_qty, jst.reserved_qty, jst.return_qty, jst.virtual_qty, jst.available_qty" : ""}
     ORDER BY upper(COALESCE(NULLIF(trim(pr.style_no), ''), '')) ASC,
       upper(COALESCE(NULLIF(trim(s.sku_code), ''), trim(s.barcode), '')) ASC,
       upper(COALESCE(NULLIF(trim(s.barcode), ''), '')) ASC,
       s.id ASC`,
    ...vals,
  );

  const enriched =
    rawSkus.length && options.includeSales !== false
      ? await applyCompassReferences(
          rawSkus,
          tx,
          source,
          window,
          {
            dailySales: policy.dailySalesMethod,
            returnRate: policy.returnRateMethod,
          },
          policy,
        )
      : rawSkus.map((row) => ({
          ...row,
          planning_demand: {
            source: "missing" as const,
            salesQty: null,
            days: 0,
            dailySales: null,
            reason: "无经营分析权限或缺少罗盘数据",
          },
          channel_reference: null,
        }));

  const withImages =
    enriched.length && normalizedFilter && normalizedFilter.length <= 20
      ? await applyInventoryUserImages(
          await applyVipInventoryCatalog(
            await applyCompassImages(enriched, tx, source),
            "sku",
            tx,
          ),
          "sku",
          tx,
        )
      : enriched;

  const today = shanghaiToday();
  const skuInputs: SmartReplenishmentSkuInput[] = withImages.map((row: Row) => {
    const availRaw = external ? row.warehouse_total_qty : row.available_qty;
    const availableQty =
      availRaw == null || !Number.isFinite(Number(availRaw))
        ? null
        : Number(availRaw);
    const inbound =
      (Number(row.in_transit_qty) || 0) +
      (Number(row.transfer_transit_qty) || 0) +
      (Number(row.incoming_qty) || 0);
    const plan = calculateReplenishmentPlan(
      {
        demand: row.planning_demand,
        availableQty,
        availableStockLabel: replenishmentStockLabel,
        unconfirmedInboundQty: inbound,
        referenceReturnRate:
          row.return_rate == null ? null : Number(row.return_rate),
        today,
      },
      policy,
    );
    return {
      skuId: String(row.sku_id),
      skuCode: row.sku_code || "",
      barcode: row.barcode || row.sku_code || "",
      articleNo: row.article_no || "",
      supplierStyleCode: row.supplier_style_code || "",
      styleNo: row.style_no || "",
      colorName: row.color_name || "未分色",
      sizeName: row.size_name || "均码",
      mainImageUrl: row.main_image_url || null,
      availableQty,
      inTransitQty: inbound,
      dailySales: plan.demand.dailySales,
      periodSalesQty:
        row.channel_reference?.sales_qty == null
          ? null
          : Number(row.channel_reference.sales_qty),
      coverageDays: plan.coverageDays,
      replenishmentQty: plan.quantity,
      replenishmentStatus: plan.status,
      barcodeListingState: row.barcode_listing_state || null,
    };
  });

  const allStyles = [
    ...new Set(skuInputs.map((sku) => sku.styleNo).filter(Boolean)),
  ];
  const decisionDetails = await loadStyleDecisionsByStyleNos(
    tx,
    normalizedFilter ?? allStyles,
    options.includeSales !== false,
  );
  const activeOrders = await loadActiveReplenishmentOrders(
    tx,
    normalizedFilter ?? allStyles,
    false,
  );

  const plans = buildSmartReplenishmentStyles({
    skus: skuInputs,
    decisionsByStyle: decisionDetails.byStyle,
    activeOrdersByStyle: activeOrders,
    horizonDays: policy.purchaseLeadDays + policy.reviewDays + policy.safetyDays,
    minOrderQty: policy.minOrderQty,
    packSize: policy.packSize,
    today,
  });

  // 全量查询且调用方需要商品图片时，仅对需要展示/补货的款号子集批量解析颜色级商品图，兼顾速度与精度。
  const alreadyResolvedImages = Boolean(
    enriched.length && normalizedFilter && normalizedFilter.length <= 20,
  );
  if (options.includeImages && !alreadyResolvedImages && plans.length) {
    const visibleStyleKeys = new Set(
      plans
        .filter((p) => p.gate !== "OK" || p.brokenSizeCount > 0)
        .map((p) => normalizeStyle(p.styleNo)),
    );
    const targetRawRows = enriched.filter((row: Row) =>
      visibleStyleKeys.has(normalizeStyle(String(row.style_no || ""))),
    );
    if (targetRawRows.length) {
      const resolvedRows = await applyInventoryUserImages(
        await applyVipInventoryCatalog(
          await applyCompassImages(targetRawRows, tx, source),
          "sku",
          tx,
        ),
        "sku",
        tx,
      );
      const imageBySkuId = new Map<string, string | null>(
        resolvedRows.map((row) => [
          String(row.sku_id),
          typeof row.main_image_url === "string" && row.main_image_url.trim()
            ? row.main_image_url.trim()
            : null,
        ]),
      );
      for (const plan of plans) {
        if (!visibleStyleKeys.has(normalizeStyle(plan.styleNo))) continue;
        for (const sku of plan.skus) {
          if (imageBySkuId.has(sku.skuId)) {
            sku.mainImageUrl = imageBySkuId.get(sku.skuId) ?? null;
          }
        }
        plan.mainImageUrl =
          plan.skus.find((sku) => sku.mainImageUrl)?.mainImageUrl ??
          plan.mainImageUrl;
      }
    }
  }

  return {
    policy,
    stockSource: external ? "jushuitan" : "internal",
    stockUpdatedAt: externalSource?.finished_at
      ? new Date(externalSource.finished_at).toISOString()
      : null,
    reportEndDate: source?.end_date || null,
    plans,
    decisionDetails,
  };
}

/** 供「经营决策」与「经营分析」页面批量拉取每款的库存摘要、补货门控与最高告警级别。 */
export async function getStyleBatchMetrics(c: Context, input: unknown) {
  const body = parse(
    z.object({
      styleNos: z.array(z.string().trim().min(1).max(150)).min(1).max(2000),
    }),
    input,
  );
  const canInventory = c.actor.permissions.includes("inventory.read");
  const canAnalytics = c.actor.permissions.includes("analytics.read");
  const canProduct = c.actor.permissions.includes("product.read");
  if (!canInventory && !canAnalytics && !canProduct) {
    fail("FORBIDDEN", "没有唯品会运营查看权限", 403);
  }
  const normalized = [...new Set(body.styleNos.map(normalizeStyle))];
  return db.$transaction(
    async (tx) => {
      await tx.$executeRawUnsafe("SET TRANSACTION READ ONLY");
      const planResult = canInventory
        ? await computeSmartReplenishmentPlans(tx, {
            userId: c.actor.id,
            styleNos: normalized,
            includeSales: canAnalytics,
          })
        : null;
      const decisionResult =
        !planResult && canProduct
          ? await loadStyleDecisionsByStyleNos(tx, normalized, canAnalytics)
          : planResult?.decisionDetails ?? null;
      const alertRows = await rows(
        tx,
        `SELECT upper(btrim(style_no)) AS style_key, severity, alert_type, title
         FROM public.vip_monitoring_alerts
         WHERE status IN ('OPEN', 'ACKNOWLEDGED')
           AND upper(btrim(style_no)) = ANY($1::text[])
         ORDER BY CASE severity WHEN 'P0' THEN 0 WHEN 'P1' THEN 1 ELSE 2 END, last_triggered_at DESC`,
        normalized,
      );
      const alertsByStyle = new Map<
        string,
        Array<{ severity: string; alertType: string; title: string }>
      >();
      for (const row of alertRows) {
        const list = alertsByStyle.get(row.style_key) || [];
        list.push({
          severity: row.severity,
          alertType: row.alert_type,
          title: row.title,
        });
        alertsByStyle.set(row.style_key, list);
      }

      const planByStyle = new Map(
        (planResult?.plans || []).map((p) => [normalizeStyle(p.styleNo), p]),
      );

      const items: Record<
        string,
        {
          styleNo: string;
          totalAvailableQty: number | null;
          minCoverageDays: number | null;
          dailySalesTotal: number | null;
          urgentSkuCount: number;
          brokenSizeCount: number;
          netSuggestedQty: number;
          confirmedOrderedQty: number;
          gate: string | null;
          decision: {
            rowId: string | null;
            phase: string;
            replenishment: string;
            sales: string;
            tags: string[];
          } | null;
          topAlert: {
            severity: string;
            alertType: string;
            title: string;
          } | null;
          alertCount: number;
        }
      > = {};

      for (const key of normalized) {
        const plan = planByStyle.get(key);
        const dec = decisionResult?.byStyle.get(key);
        const alerts = alertsByStyle.get(key) || [];
        items[key] = {
          styleNo: plan?.styleNo || key,
          totalAvailableQty: canInventory ? (plan?.totalAvailableQty ?? null) : null,
          minCoverageDays: canInventory ? (plan?.minCoverageDays ?? null) : null,
          dailySalesTotal:
            canInventory && plan ? plan.dailySalesTotal : null,
          urgentSkuCount: canInventory ? (plan?.urgentSkuCount ?? 0) : 0,
          brokenSizeCount: canInventory ? (plan?.brokenSizeCount ?? 0) : 0,
          netSuggestedQty: canInventory ? (plan?.netSuggestedQty ?? 0) : 0,
          confirmedOrderedQty: canInventory
            ? (plan?.confirmedOrderedQty ?? 0)
            : 0,
          gate: canInventory ? (plan?.gate ?? null) : null,
          decision:
            canProduct && dec
              ? {
                  rowId: dec.rowId ?? null,
                  phase: dec.phase,
                  replenishment: dec.replenishment,
                  sales: dec.sales,
                  tags: dec.tags,
                }
              : null,
          topAlert: alerts[0] ?? null,
          alertCount: alerts.length,
        };
      }

      return { items };
    },
    { isolationLevel: "RepeatableRead", timeout: 20000 },
  );
}

/** 同款 360° 全景视图：一次汇总经营分析趋势 + 经营决策状态 + 分色码库存与智能补货 + 活跃预警。 */
export async function getStyle360(c: Context, rawStyleNo: string) {
  const styleNo = parse(z.string().trim().min(1).max(150), rawStyleNo);
  const canInventory = c.actor.permissions.includes("inventory.read");
  const canAnalytics = c.actor.permissions.includes("analytics.read");
  const canProduct = c.actor.permissions.includes("product.read");
  if (!canInventory && !canAnalytics && !canProduct) {
    fail("FORBIDDEN", "没有唯品会运营查看权限", 403);
  }
  const key = normalizeStyle(styleNo);

  return db.$transaction(
    async (tx) => {
      await tx.$executeRawUnsafe("SET TRANSACTION READ ONLY");
      const salesResult = canAnalytics
        ? await loadStyleSalesSnapshots(tx, [styleNo])
        : null;
      const planResult = canInventory
        ? await computeSmartReplenishmentPlans(tx, {
            userId: c.actor.id,
            styleNos: [styleNo],
            includeSales: canAnalytics,
          })
        : null;
      const decisionResult =
        canProduct
          ? planResult?.decisionDetails ??
            (await loadStyleDecisionsByStyleNos(tx, [styleNo], canAnalytics))
          : null;
      const ordersHistory = canInventory
        ? (await loadActiveReplenishmentOrders(tx, [styleNo], true)).get(key) || []
        : [];
      const alerts = await rows(
        tx,
        `SELECT id::text, alert_key, severity, alert_type, style_no, title, summary, metrics, status,
           snoozed_until, action_note, first_triggered_at, last_triggered_at, handled_by_name, handled_at
         FROM public.vip_monitoring_alerts
         WHERE upper(btrim(style_no)) = $1::text
           AND status <> 'RESOLVED'
         ORDER BY CASE severity WHEN 'P0' THEN 0 WHEN 'P1' THEN 1 ELSE 2 END, last_triggered_at DESC`,
        key,
      );

      const plan = planResult?.plans[0] ?? null;
      const dec = decisionResult?.byStyle.get(key) ?? null;
      const salesSnapshot = salesResult?.byStyle.get(key) ?? null;
      const salesSeries = salesResult?.seriesByStyle.get(key) || [];
      const canEditDecision =
        canProduct &&
        (c.actor.permissions.includes("product.update") ||
          c.actor.permissions.includes("selection.manage"));
      const canManageReplenishment =
        c.actor.permissions.includes("inventory.adjust") ||
        c.actor.permissions.includes("product.update");

      return {
        styleNo: plan?.styleNo || salesSnapshot?.styleNo || styleNo,
        mainImageUrl: plan?.mainImageUrl ?? null,
        permissions: {
          inventory: canInventory,
          analytics: canAnalytics,
          product: canProduct,
          canEditDecision,
          canManageReplenishment,
        },
        archiveTableId: decisionResult?.tableId ?? null,
        compass: canAnalytics
          ? {
              latestDate: salesResult?.latestDate ?? null,
              snapshot: salesSnapshot,
              series: salesSeries,
            }
          : null,
        decision:
          canProduct && dec
            ? {
                rowId: dec.rowId,
                rowVersion: dec.rowVersion,
                version: dec.version,
                phase: dec.phase,
                replenishment: dec.replenishment,
                sales: dec.sales,
                tags: dec.tags,
                reasons: dec.reasons || [],
                feedback: dec.feedback,
                updatedAt: dec.updatedAt,
                updatedBy: dec.updatedBy,
                needsReconfirmation: dec.needsReconfirmation,
              }
            : null,
        inventory: canInventory
          ? {
              stockSource: planResult?.stockSource ?? "internal",
              stockUpdatedAt: planResult?.stockUpdatedAt ?? null,
              reportEndDate: planResult?.reportEndDate ?? null,
              policy: planResult?.policy ?? null,
              plan,
              orders: ordersHistory,
            }
          : null,
        alerts: camel(alerts),
      };
    },
    { isolationLevel: "RepeatableRead", timeout: 20000 },
  );
}

/** 读取监控规则与推送配置（内部使用含解密 URL，外部响应脱敏）。 */
async function readSettingsRow(tx: Tx): Promise<{
  enabled: boolean;
  config: MonitoringConfig;
  channels: StoredWebhookChannel[];
  lastScanAt: string | null;
  lastDigestDate: string | null;
  version: number;
  updatedAt: string;
}> {
  const row = await one(
    tx,
    `SELECT enabled, config, webhook_channels, last_scan_at, last_digest_date::text, version, updated_at
     FROM public.vip_monitoring_settings WHERE id = 1`,
  );
  if (!row) {
    return {
      enabled: true,
      config: defaultMonitoringConfig,
      channels: [],
      lastScanAt: null,
      lastDigestDate: null,
      version: 1,
      updatedAt: new Date().toISOString(),
    };
  }
  const config = monitoringConfigSchema.parse(row.config || {});
  const channels: StoredWebhookChannel[] = Array.isArray(row.webhook_channels)
    ? row.webhook_channels
    : [];
  return {
    enabled: Boolean(row.enabled),
    config,
    channels,
    lastScanAt: row.last_scan_at ? new Date(row.last_scan_at).toISOString() : null,
    lastDigestDate: row.last_digest_date || null,
    version: Number(row.version || 1),
    updatedAt: new Date(row.updated_at).toISOString(),
  };
}

async function dispatchWebhook(
  channel: StoredWebhookChannel,
  payload: Record<string, unknown>,
): Promise<{ ok: boolean; error?: string }> {
  const targetUrl = decodeWebhookUrl(channel);
  if (!targetUrl) return { ok: false, error: "Webhook 地址未配置或无法解密" };
  try {
    assertSafeWebhookUrl(targetUrl);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10000);
    try {
      const response = await fetch(targetUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
      if (!response.ok) {
        const text = (await response.text()).slice(0, 200);
        return { ok: false, error: `HTTP ${response.status}: ${text || "推送失败"}` };
      }
      return { ok: true };
    } finally {
      clearTimeout(timer);
    }
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : "网络请求失败",
    };
  }
}

/**
 * 全盘执行一次每日销量与库存监控巡检，幂等更新 vip_monitoring_alerts，
 * 并视需要向开启即时推送的外部 Webhook 发送 P0 强提醒。
 */
export async function runVipMonitoringScan(options: {
  notifyWebhooks?: boolean;
  userId?: string;
} = {}) {
  const outcome = await db.$transaction(
    async (tx) => {
      const settings = await readSettingsRow(tx);
      const sales = await loadStyleSalesSnapshots(tx, null);
      const planBundle = await computeSmartReplenishmentPlans(tx, {
        userId: options.userId,
        styleNos: null,
        includeSales: true,
      });
      const candidates = evaluateDailyMonitoringAlerts({
        plans: planBundle.plans,
        salesByStyle: sales.byStyle,
        config: settings.config,
      });

      const existingRows = await rows(
        tx,
        `SELECT id::text, alert_key, status, snoozed_until, last_notified_at
         FROM public.vip_monitoring_alerts`,
      );
      const existingByKey = new Map(
        existingRows.map((row) => [String(row.alert_key), row]),
      );
      const activeKeys = new Set<string>();
      const newlyAlertedP0: Array<{
        alertKey: string;
        severity: "P0";
        styleNo: string;
        title: string;
        summary: string;
      }> = [];
      const now = Date.now();
      const cooldownMs = settings.config.p0CooldownHours * 3600 * 1000;

      for (const item of candidates) {
        activeKeys.add(item.alertKey);
        const existing = existingByKey.get(item.alertKey);
        const snoozeExpired =
          existing?.status === "SNOOZED" &&
          existing.snoozed_until &&
          Date.parse(existing.snoozed_until) <= now;
        const nextStatus =
          !existing || existing.status === "RESOLVED" || snoozeExpired
            ? "OPEN"
            : existing.status;

        await rows(
          tx,
          `INSERT INTO public.vip_monitoring_alerts
             (alert_key, severity, alert_type, style_no, title, summary, metrics, status, first_triggered_at, last_triggered_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, 'OPEN', now(), now())
           ON CONFLICT (alert_key) DO UPDATE SET
             severity = EXCLUDED.severity,
             alert_type = EXCLUDED.alert_type,
             style_no = EXCLUDED.style_no,
             title = EXCLUDED.title,
             summary = EXCLUDED.summary,
             metrics = EXCLUDED.metrics,
             status = $8,
             snoozed_until = CASE WHEN $8 = 'OPEN' THEN NULL ELSE vip_monitoring_alerts.snoozed_until END,
             resolved_reason = CASE WHEN $8 = 'OPEN' THEN '' ELSE vip_monitoring_alerts.resolved_reason END,
             last_triggered_at = now()`,
          item.alertKey,
          item.severity,
          item.alertType,
          item.styleNo,
          item.title,
          item.summary,
          JSON.stringify(item.metrics),
          nextStatus,
        );

        if (item.severity === "P0" && nextStatus === "OPEN") {
          const lastNotified = existing?.last_notified_at
            ? Date.parse(existing.last_notified_at)
            : 0;
          if (!lastNotified || now - lastNotified >= cooldownMs) {
            newlyAlertedP0.push({
              alertKey: item.alertKey,
              severity: "P0",
              styleNo: item.styleNo,
              title: item.title,
              summary: item.summary,
            });
          }
        }
      }

      // 本轮不再命中的旧未关闭预警自动解除。
      const toResolveKeys = existingRows
        .filter(
          (row) => row.status !== "RESOLVED" && !activeKeys.has(row.alert_key),
        )
        .map((row) => row.alert_key);
      if (toResolveKeys.length) {
        await rows(
          tx,
          `UPDATE public.vip_monitoring_alerts
           SET status = 'RESOLVED', resolved_reason = '最新数据已恢复或已安排补货覆盖', handled_at = now()
           WHERE alert_key = ANY($1::text[])`,
          toResolveKeys,
        );
      }

      await rows(
        tx,
        "UPDATE public.vip_monitoring_settings SET last_scan_at = now() WHERE id = 1",
      );

      const actionablePlans = planBundle.plans.filter(
        (p) => p.gate === "ALLOWED" && p.netSuggestedQty > 0,
      );
      const pendingPlans = planBundle.plans.filter(
        (p) => p.gate === "PENDING_DECISION",
      );

      return {
        settings,
        reportDate: sales.latestDate,
        yesterdaySalesTotal: sales.yesterdaySalesTotal,
        last7DaysAvgTotal: sales.last7DaysAvgTotal,
        totalAlerts: candidates.length,
        p0Count: candidates.filter((a) => a.severity === "P0").length,
        p1Count: candidates.filter((a) => a.severity === "P1").length,
        p2Count: candidates.filter((a) => a.severity === "P2").length,
        resolvedCount: toResolveKeys.length,
        actionableStyleCount: actionablePlans.length,
        actionableTotalQty: actionablePlans.reduce(
          (sum, p) => sum + p.netSuggestedQty,
          0,
        ),
        pendingDecisionCount: pendingPlans.length,
        newlyAlertedP0,
      };
    },
    { timeout: 45000 },
  );

  // 事务提交后再执行外部 HTTP Webhook 推送，绝不阻塞数据库事务。
  let webhooksPushed = 0;
  if (
    options.notifyWebhooks &&
    outcome.settings.enabled &&
    outcome.newlyAlertedP0.length > 0
  ) {
    const targets = outcome.settings.channels.filter(
      (ch) => ch.enabled && ch.pushP0Instant,
    );
    if (targets.length) {
      const origin = process.env.APP_ORIGIN || "https://vip-web-production.up.railway.app";
      const updatedChannels = [...outcome.settings.channels];
      for (const target of targets) {
        const payload = formatMonitoringWebhookPayload(target.provider, {
          mode: "p0_instant",
          appOrigin: origin,
          reportDate: outcome.reportDate,
          yesterdaySalesTotal: outcome.yesterdaySalesTotal,
          last7DaysAvgTotal: outcome.last7DaysAvgTotal,
          p0Count: outcome.p0Count,
          p1Count: outcome.p1Count,
          p2Count: outcome.p2Count,
          actionableStyleCount: outcome.actionableStyleCount,
          actionableTotalQty: outcome.actionableTotalQty,
          pendingDecisionCount: outcome.pendingDecisionCount,
          topAlerts: outcome.newlyAlertedP0,
        });
        const res = await dispatchWebhook(target, payload);
        if (res.ok) webhooksPushed++;
        const idx = updatedChannels.findIndex((c) => c.id === target.id);
        if (idx >= 0) {
          updatedChannels[idx] = {
            ...updatedChannels[idx],
            lastPushAt: new Date().toISOString(),
            lastError: res.ok ? null : res.error || "推送失败",
          };
        }
      }
      await rows(
        db,
        "UPDATE public.vip_monitoring_settings SET webhook_channels = $1::jsonb WHERE id = 1",
        JSON.stringify(updatedChannels),
      );
      if (webhooksPushed > 0) {
        await rows(
          db,
          "UPDATE public.vip_monitoring_alerts SET last_notified_at = now() WHERE alert_key = ANY($1::text[])",
          outcome.newlyAlertedP0.map((a) => a.alertKey),
        );
      }
    }
  }

  return {
    scannedAt: new Date().toISOString(),
    reportDate: outcome.reportDate,
    totalAlerts: outcome.totalAlerts,
    p0Count: outcome.p0Count,
    p1Count: outcome.p1Count,
    p2Count: outcome.p2Count,
    resolvedCount: outcome.resolvedCount,
    actionableStyleCount: outcome.actionableStyleCount,
    actionableTotalQty: outcome.actionableTotalQty,
    pendingDecisionCount: outcome.pendingDecisionCount,
    webhooksPushed,
  };
}

/** 每日经营早报推送（可供 Worker 定时触发，也可在监控设置里手动立即发送）。 */
export async function sendDailyMonitoringDigest(options: {
  force?: boolean;
  userId?: string;
} = {}) {
  const clock = shanghaiClock();
  const settings = await readSettingsRow(db);
  if (!options.force) {
    if (!settings.enabled) return { sent: 0, skipped: "disabled" };
    if (settings.lastDigestDate === clock.date) {
      return { sent: 0, skipped: "already_sent_today" };
    }
    const targetMinutes =
      settings.config.dailyDigestHour * 60 + settings.config.dailyDigestMinute;
    const nowMinutes = clock.hour * 60 + clock.minute;
    if (nowMinutes < targetMinutes) {
      return { sent: 0, skipped: "before_schedule" };
    }
  }
  const targets = settings.channels.filter(
    (ch) => ch.enabled && ch.pushDailyDigest,
  );
  if (!targets.length) return { sent: 0, skipped: "no_channels" };

  // 先做一次最新巡检再发早报，确保早报数据新鲜一致。
  await runVipMonitoringScan({ notifyWebhooks: false, userId: options.userId });

  const snapshot = await db.$transaction(async (tx) => {
    await tx.$executeRawUnsafe("SET TRANSACTION READ ONLY");
    const sales = await loadStyleSalesSnapshots(tx, null);
    const planBundle = await computeSmartReplenishmentPlans(tx, {
      userId: options.userId,
      styleNos: null,
      includeSales: true,
    });
    const alerts = await rows(
      tx,
      `SELECT severity, style_no, title, summary
       FROM public.vip_monitoring_alerts
       WHERE status IN ('OPEN', 'ACKNOWLEDGED')
       ORDER BY CASE severity WHEN 'P0' THEN 0 WHEN 'P1' THEN 1 ELSE 2 END, last_triggered_at DESC
       LIMIT 10`,
    );
    const counts = await one(
      tx,
      `SELECT
         count(*) FILTER (WHERE severity='P0')::int AS p0,
         count(*) FILTER (WHERE severity='P1')::int AS p1,
         count(*) FILTER (WHERE severity='P2')::int AS p2
       FROM public.vip_monitoring_alerts
       WHERE status IN ('OPEN', 'ACKNOWLEDGED')`,
    );
    const actionable = planBundle.plans.filter(
      (p) => p.gate === "ALLOWED" && p.netSuggestedQty > 0,
    );
    const pending = planBundle.plans.filter(
      (p) => p.gate === "PENDING_DECISION",
    );
    return {
      reportDate: sales.latestDate,
      yesterdaySalesTotal: sales.yesterdaySalesTotal,
      last7DaysAvgTotal: sales.last7DaysAvgTotal,
      p0Count: Number(counts?.p0 || 0),
      p1Count: Number(counts?.p1 || 0),
      p2Count: Number(counts?.p2 || 0),
      actionableStyleCount: actionable.length,
      actionableTotalQty: actionable.reduce(
        (sum, p) => sum + p.netSuggestedQty,
        0,
      ),
      pendingDecisionCount: pending.length,
      topAlerts: alerts.map((a) => ({
        severity: a.severity as "P0" | "P1" | "P2",
        styleNo: a.style_no,
        title: a.title,
        summary: a.summary,
      })),
    };
  });

  const origin = process.env.APP_ORIGIN || "https://vip-web-production.up.railway.app";
  const updatedChannels = [...settings.channels];
  let sent = 0;
  const errors: string[] = [];
  for (const target of targets) {
    const payload = formatMonitoringWebhookPayload(target.provider, {
      mode: "daily_digest",
      appOrigin: origin,
      ...snapshot,
    });
    const res = await dispatchWebhook(target, payload);
    if (res.ok) sent++;
    else if (res.error) errors.push(`${target.name}: ${res.error}`);
    const idx = updatedChannels.findIndex((c) => c.id === target.id);
    if (idx >= 0) {
      updatedChannels[idx] = {
        ...updatedChannels[idx],
        lastPushAt: new Date().toISOString(),
        lastError: res.ok ? null : res.error || "发送失败",
      };
    }
  }
  await rows(
    db,
    `UPDATE public.vip_monitoring_settings
     SET webhook_channels = $1::jsonb,
         last_digest_date = CASE WHEN $2::int > 0 THEN $3::date ELSE last_digest_date END
     WHERE id = 1`,
    JSON.stringify(updatedChannels),
    sent,
    clock.date,
  );
  return { sent, total: targets.length, errors };
}

/** 获取监控总览（顶栏铃铛预警中心 + 唯品会工作区强提示横幅 + 我的工作台早报卡共用）。 */
export async function getMonitoringOverview(c: Context) {
  const canInventory = c.actor.permissions.includes("inventory.read");
  const canAnalytics = c.actor.permissions.includes("analytics.read");
  const canProduct = c.actor.permissions.includes("product.read");
  if (!canInventory && !canAnalytics && !canProduct) {
    fail("FORBIDDEN", "没有唯品会运营监控查看权限", 403);
  }
  const canManageSettings =
    c.actor.permissions.includes("vip.settings") ||
    c.actor.permissions.includes("inventory.adjust") ||
    c.actor.permissions.includes("analytics.manage");

  return db.$transaction(
    async (tx) => {
      await tx.$executeRawUnsafe("SET TRANSACTION READ ONLY");
      const settings = await readSettingsRow(tx);
      const sales = canAnalytics ? await loadStyleSalesSnapshots(tx, null) : null;
      const planBundle = canInventory
        ? await computeSmartReplenishmentPlans(tx, {
            userId: c.actor.id,
            styleNos: null,
            includeSales: canAnalytics,
          })
        : null;
      const alerts = await rows(
        tx,
        `SELECT id::text, alert_key, severity, alert_type, style_no, title, summary, metrics, status,
           snoozed_until, action_note, resolved_reason, first_triggered_at, last_triggered_at,
           handled_by_name, handled_at
         FROM public.vip_monitoring_alerts
         WHERE status IN ('OPEN', 'ACKNOWLEDGED', 'SNOOZED')
            OR (status = 'RESOLVED' AND handled_at >= now() - interval '3 days')
         ORDER BY
           CASE status WHEN 'OPEN' THEN 0 WHEN 'ACKNOWLEDGED' THEN 1 WHEN 'SNOOZED' THEN 2 ELSE 3 END,
           CASE severity WHEN 'P0' THEN 0 WHEN 'P1' THEN 1 ELSE 2 END,
           last_triggered_at DESC
         LIMIT 200`,
      );

      const openAlerts = alerts.filter((a) => a.status === "OPEN");
      const activeAlerts = alerts.filter(
        (a) => a.status === "OPEN" || a.status === "ACKNOWLEDGED",
      );
      const actionable = (planBundle?.plans || []).filter(
        (p) => p.gate === "ALLOWED" && p.netSuggestedQty > 0,
      );
      const pendingDecision = (planBundle?.plans || []).filter(
        (p) => p.gate === "PENDING_DECISION",
      );
      const ordered = (planBundle?.plans || []).filter(
        (p) => p.gate === "ORDERED",
      );

      return {
        enabled: settings.enabled,
        lastScanAt: settings.lastScanAt,
        lastDigestDate: settings.lastDigestDate,
        reportDate: sales?.latestDate ?? planBundle?.reportEndDate ?? null,
        stockUpdatedAt: planBundle?.stockUpdatedAt ?? null,
        canManageSettings,
        kpis: {
          yesterdaySalesTotal: sales?.yesterdaySalesTotal ?? null,
          last7DaysAvgTotal: sales?.last7DaysAvgTotal ?? null,
          p0OpenCount: openAlerts.filter((a) => a.severity === "P0").length,
          p1OpenCount: openAlerts.filter((a) => a.severity === "P1").length,
          p2OpenCount: openAlerts.filter((a) => a.severity === "P2").length,
          openTotal: openAlerts.length,
          activeTotal: activeAlerts.length,
          actionableStyleCount: actionable.length,
          actionableTotalQty: actionable.reduce(
            (sum, p) => sum + p.netSuggestedQty,
            0,
          ),
          pendingDecisionCount: pendingDecision.length,
          orderedInTransitCount: ordered.length,
        },
        alerts: camel(alerts),
      };
    },
    { isolationLevel: "RepeatableRead", timeout: 25000 },
  );
}

/** 处理单条预警（确认 / 暂缓 N 天 / 解决 / 重开）。 */
export async function handleMonitoringAlertAction(
  c: Context,
  rawAlertId: string,
  input: unknown,
) {
  const alertId = parse(id, rawAlertId);
  const body = parse(alertActionSchema, input);
  return command(c, `vip-monitoring-alert/${alertId}`, body, async (tx) => {
    const existing = await one(
      tx,
      "SELECT * FROM public.vip_monitoring_alerts WHERE id = $1::bigint FOR UPDATE",
      alertId,
    );
    if (!existing) fail("NOT_FOUND", "预警记录不存在", 404);
    const nextStatus =
      body.action === "acknowledge"
        ? "ACKNOWLEDGED"
        : body.action === "snooze"
          ? "SNOOZED"
          : body.action === "resolve"
            ? "RESOLVED"
            : "OPEN";
    const snoozedUntil =
      body.action === "snooze"
        ? new Date(
            Date.now() + (body.snoozeDays ?? 7) * 86400000,
          ).toISOString()
        : null;
    const [updated] = await rows(
      tx,
      `UPDATE public.vip_monitoring_alerts
       SET status = $2,
           snoozed_until = $3::timestamptz,
           action_note = CASE WHEN $4 <> '' THEN $4 ELSE action_note END,
           resolved_reason = CASE WHEN $2 = 'RESOLVED' THEN COALESCE(NULLIF($4, ''), '人工标记已处理') ELSE '' END,
           handled_by = $5::bigint,
           handled_by_name = $6,
           handled_at = now()
       WHERE id = $1::bigint
       RETURNING id::text, alert_key, severity, alert_type, style_no, title, summary, metrics, status,
         snoozed_until, action_note, resolved_reason, first_triggered_at, last_triggered_at,
         handled_by_name, handled_at`,
      alertId,
      nextStatus,
      snoozedUntil,
      body.note || "",
      c.actor.id,
      c.actor.displayName,
    );
    await audit(
      tx,
      c,
      "UPDATE",
      "vip-monitoring-alert",
      alertId,
      { status: existing.status },
      { status: nextStatus, note: body.note },
    );
    return camel(updated);
  });
}

export async function getMonitoringSettings(c: Context) {
  const settings = await readSettingsRow(db);
  return {
    enabled: settings.enabled,
    config: settings.config,
    webhookChannels: settings.channels.map(sanitizeChannelForClient),
    lastScanAt: settings.lastScanAt,
    lastDigestDate: settings.lastDigestDate,
    version: settings.version,
    encryptionReady: encryptionReady(),
    canEdit:
      c.actor.permissions.includes("vip.settings") ||
      c.actor.permissions.includes("inventory.adjust") ||
      c.actor.permissions.includes("analytics.manage"),
  };
}

export async function saveMonitoringSettings(c: Context, input: unknown) {
  const canEdit =
    c.actor.permissions.includes("vip.settings") ||
    c.actor.permissions.includes("inventory.adjust") ||
    c.actor.permissions.includes("analytics.manage");
  if (!canEdit) fail("FORBIDDEN", "需要唯品会接入或库存/分析管理权限才能保存监控配置", 403);
  const body = parse(monitoringSettingsWriteSchema, input);

  return command(c, "vip-monitoring-settings", body, async (tx) => {
    const current = await readSettingsRow(tx);
    if (current.version !== body.version) {
      fail("VERSION_CONFLICT", "监控配置已被其他人更新，请刷新后重试", 409);
    }
    const existingById = new Map(current.channels.map((ch) => [ch.id, ch]));
    const nextChannels: StoredWebhookChannel[] = body.webhookChannels.map(
      (ch) => {
        const prev = existingById.get(ch.id);
        if (ch.url && ch.url.trim()) {
          const encoded = encodeWebhookUrl(ch.url.trim());
          return {
            id: ch.id,
            name: ch.name,
            provider: ch.provider,
            ...encoded,
            enabled: ch.enabled,
            pushP0Instant: ch.pushP0Instant,
            pushDailyDigest: ch.pushDailyDigest,
            lastPushAt: prev?.lastPushAt ?? null,
            lastError: null,
          };
        }
        if (!prev || (!prev.urlEncrypted && !prev.urlPlain)) {
          fail("VALIDATION_ERROR", `推送通道「${ch.name}」请填写有效的 https:// Webhook 地址`, 400);
        }
        return {
          ...prev,
          name: ch.name,
          provider: ch.provider,
          enabled: ch.enabled,
          pushP0Instant: ch.pushP0Instant,
          pushDailyDigest: ch.pushDailyDigest,
        };
      },
    );

    const [updated] = await rows(
      tx,
      `UPDATE public.vip_monitoring_settings
       SET enabled = $1,
           config = $2::jsonb,
           webhook_channels = $3::jsonb,
           version = version + 1,
           updated_by = $4::bigint,
           updated_at = now()
       WHERE id = 1
       RETURNING version`,
      body.enabled,
      JSON.stringify(body.config),
      JSON.stringify(nextChannels),
      c.actor.id,
    );
    await audit(
      tx,
      c,
      "UPDATE",
      "vip-monitoring-settings",
      "1",
      { enabled: current.enabled, config: current.config, channelCount: current.channels.length },
      { enabled: body.enabled, config: body.config, channelCount: nextChannels.length },
    );
    return {
      enabled: body.enabled,
      config: body.config,
      webhookChannels: nextChannels.map(sanitizeChannelForClient),
      version: Number(updated.version),
    };
  });
}

export async function testMonitoringWebhook(c: Context, input: unknown) {
  const canEdit =
    c.actor.permissions.includes("vip.settings") ||
    c.actor.permissions.includes("inventory.adjust") ||
    c.actor.permissions.includes("analytics.manage");
  if (!canEdit) fail("FORBIDDEN", "没有测试外部推送通道权限", 403);
  const body = parse(
    z.object({
      channelId: z.string().trim().optional(),
      provider: webhookProviderSchema.optional(),
      url: z.string().trim().optional(),
    }),
    input,
  );
  const settings = await readSettingsRow(db);
  let target: StoredWebhookChannel | null = null;
  if (body.url) {
    const safe = assertSafeWebhookUrl(body.url);
    target = {
      id: "test",
      name: "测试通道",
      provider: body.provider || "wecom",
      urlPlain: safe,
      urlMasked: maskWebhookUrl(safe),
      enabled: true,
      pushP0Instant: true,
      pushDailyDigest: true,
    };
  } else if (body.channelId) {
    target = settings.channels.find((ch) => ch.id === body.channelId) || null;
  }
  if (!target) fail("NOT_FOUND", "未找到待测试的 Webhook 通道", 404);
  const origin = process.env.APP_ORIGIN || "https://vip-web-production.up.railway.app";
  const payload = formatMonitoringWebhookPayload(target.provider, {
    mode: "test",
    appOrigin: origin,
    reportDate: shanghaiToday(),
    yesterdaySalesTotal: 0,
    last7DaysAvgTotal: 0,
    p0Count: 0,
    p1Count: 0,
    p2Count: 0,
    actionableStyleCount: 0,
    actionableTotalQty: 0,
    pendingDecisionCount: 0,
    topAlerts: [],
  });
  const res = await dispatchWebhook(target, payload);
  if (!res.ok) fail("WEBHOOK_FAILED", res.error || "测试推送失败", 502);
  return { ok: true };
}

/** 智能补货闭环工作台：按款返回门控分类、色码矩阵、断码估算与历史执行单。 */
export async function getSmartReplenishmentPlan(c: Context) {
  const canInventory = c.actor.permissions.includes("inventory.read");
  if (!canInventory) fail("FORBIDDEN", "需要库存查看权限", 403);
  const canAnalytics = c.actor.permissions.includes("analytics.read");
  const canManage =
    c.actor.permissions.includes("inventory.adjust") ||
    c.actor.permissions.includes("product.update");
  return db.$transaction(
    async (tx) => {
      await tx.$executeRawUnsafe("SET TRANSACTION READ ONLY");
      const bundle = await computeSmartReplenishmentPlans(tx, {
        userId: c.actor.id,
        styleNos: null,
        includeSales: canAnalytics,
        includeImages: true,
      });
      const recentOrders = await rows(
        tx,
        `SELECT id::text, style_no, action_type, status, total_qty, sku_items,
           expected_arrival_date::text, defer_until::text, note, created_by_name, created_at, updated_at
         FROM public.vip_replenishment_orders
         ORDER BY created_at DESC, id DESC
         LIMIT 200`,
      );
      const counts = {
        actionable: bundle.plans.filter(
          (p) => p.gate === "ALLOWED" && p.netSuggestedQty > 0,
        ).length,
        actionableQty: bundle.plans
          .filter((p) => p.gate === "ALLOWED" && p.netSuggestedQty > 0)
          .reduce((sum, p) => sum + p.netSuggestedQty, 0),
        pendingDecision: bundle.plans.filter((p) => p.gate === "PENDING_DECISION")
          .length,
        ordered: bundle.plans.filter((p) => p.gate === "ORDERED").length,
        deferred: bundle.plans.filter((p) => p.gate === "DEFERRED").length,
        blocked: bundle.plans.filter((p) => p.gate === "BLOCKED").length,
        brokenSizeStyles: bundle.plans.filter(
          (p) => p.brokenSizeCount > 0 && p.gate !== "BLOCKED",
        ).length,
      };
      return {
        stockSource: bundle.stockSource,
        stockUpdatedAt: bundle.stockUpdatedAt,
        reportEndDate: bundle.reportEndDate,
        policy: bundle.policy,
        canManage,
        counts,
        plans: bundle.plans.filter(
          (p) => p.gate !== "OK" || p.brokenSizeCount > 0,
        ),
        recentOrders: camel(recentOrders),
      };
    },
    { isolationLevel: "RepeatableRead", timeout: 30000 },
  );
}

/** 创建补货确认单（ORDERED 计入在途并消除红警）或暂缓单（DEFERRED 暂缓 N 天）。 */
export async function createReplenishmentOrder(c: Context, input: unknown) {
  const canManage =
    c.actor.permissions.includes("inventory.adjust") ||
    c.actor.permissions.includes("product.update") ||
    c.actor.permissions.includes("selection.manage");
  if (!canManage) fail("FORBIDDEN", "需要库存调整或商品编辑权限才能确认补货或暂缓", 403);
  const body = parse(replenishmentOrderCreateSchema, input);
  const styleKey = normalizeStyle(body.styleNo);
  const today = shanghaiToday();
  const deferUntil =
    body.actionType === "DEFERRED"
      ? addIsoDays(today, body.deferDays ?? 7)
      : null;

  return command(
    c,
    `vip-replenishment-order/${styleKey}`,
    body,
    async (tx) => {
      // 同款如已有同类型活跃暂缓单先结束，避免多条重叠。
      if (body.actionType === "DEFERRED") {
        await rows(
          tx,
          `UPDATE public.vip_replenishment_orders
           SET status = 'CANCELLED', updated_at = now()
           WHERE upper(btrim(style_no)) = $1::text
             AND action_type = 'DEFERRED' AND status = 'ACTIVE'`,
          styleKey,
        );
      }
      const [created] = await rows(
        tx,
        `INSERT INTO public.vip_replenishment_orders
           (style_no, action_type, status, total_qty, sku_items, expected_arrival_date, defer_until, note, created_by, created_by_name)
         VALUES ($1, $2, 'ACTIVE', $3, $4::jsonb, $5::date, $6::date, $7, $8::bigint, $9)
         RETURNING id::text, style_no, action_type, status, total_qty, sku_items,
           expected_arrival_date::text, defer_until::text, note, created_by_name, created_at, updated_at`,
        body.styleNo,
        body.actionType,
        body.actionType === "ORDERED" ? body.totalQty : 0,
        JSON.stringify(body.skuItems),
        body.actionType === "ORDERED" ? body.expectedArrivalDate : null,
        deferUntil,
        body.note || "",
        c.actor.id,
        c.actor.displayName,
      );

      // 确认补货后自动解决该款紧急断货/断码预警；暂缓后自动暂缓对应断货预警。
      if (body.actionType === "ORDERED") {
        await rows(
          tx,
          `UPDATE public.vip_monitoring_alerts
           SET status = 'RESOLVED',
               resolved_reason = $2,
               handled_by = $3::bigint,
               handled_by_name = $4,
               handled_at = now()
           WHERE upper(btrim(style_no)) = $1::text
             AND alert_type IN ('STOCKOUT_URGENT', 'BROKEN_SIZE')
             AND status IN ('OPEN', 'ACKNOWLEDGED')`,
          styleKey,
          `已确认补货 ${body.totalQty} 件${body.expectedArrivalDate ? `（预计 ${body.expectedArrivalDate} 到货）` : ""}`,
          c.actor.id,
          c.actor.displayName,
        );
      } else if (deferUntil) {
        await rows(
          tx,
          `UPDATE public.vip_monitoring_alerts
           SET status = 'SNOOZED',
               snoozed_until = ($2::date + interval '1 day')::timestamptz,
               action_note = $3,
               handled_by = $4::bigint,
               handled_by_name = $5,
               handled_at = now()
           WHERE upper(btrim(style_no)) = $1::text
             AND alert_type IN ('STOCKOUT_URGENT', 'BROKEN_SIZE', 'DECISION_BLOCKED')
             AND status IN ('OPEN', 'ACKNOWLEDGED')`,
          styleKey,
          deferUntil,
          body.note || `暂缓至 ${deferUntil}`,
          c.actor.id,
          c.actor.displayName,
        );
      }

      await audit(
        tx,
        c,
        "CREATE",
        "vip-replenishment-order",
        created.id,
        null,
        {
          styleNo: body.styleNo,
          actionType: body.actionType,
          totalQty: created.total_qty,
          expectedArrivalDate: created.expected_arrival_date,
          deferUntil: created.defer_until,
        },
      );
      return camel(created);
    },
  );
}

/** 更新补货确认单状态（标记已到货或取消）。 */
export async function updateReplenishmentOrderStatus(
  c: Context,
  rawOrderId: string,
  input: unknown,
) {
  const canManage =
    c.actor.permissions.includes("inventory.adjust") ||
    c.actor.permissions.includes("product.update") ||
    c.actor.permissions.includes("selection.manage");
  if (!canManage) fail("FORBIDDEN", "没有更新补货执行单权限", 403);
  const orderId = parse(id, rawOrderId);
  const body = parse(replenishmentOrderStatusSchema, input);
  return command(
    c,
    `vip-replenishment-order-status/${orderId}`,
    body,
    async (tx) => {
      const existing = await one(
        tx,
        "SELECT * FROM public.vip_replenishment_orders WHERE id = $1::bigint FOR UPDATE",
        orderId,
      );
      if (!existing) fail("NOT_FOUND", "补货记录不存在", 404);
      const [updated] = await rows(
        tx,
        `UPDATE public.vip_replenishment_orders
         SET status = $2,
             note = CASE WHEN $3 <> '' THEN $3 ELSE note END,
             updated_at = now()
         WHERE id = $1::bigint
         RETURNING id::text, style_no, action_type, status, total_qty, sku_items,
           expected_arrival_date::text, defer_until::text, note, created_by_name, created_at, updated_at`,
        orderId,
        body.status,
        body.note || "",
      );
      await audit(
        tx,
        c,
        "UPDATE",
        "vip-replenishment-order",
        orderId,
        { status: existing.status },
        { status: body.status, note: body.note },
      );
      return camel(updated);
    },
  );
}

/** 校验外部商品图片地址是否安全（禁止私网/回环/非 http(s)），唯品会图床自动升 https。 */
function normalizeSafeExportImageUrl(raw: string): string | null {
  try {
    const parsed = new URL(raw.trim());
    if (!["http:", "https:"].includes(parsed.protocol)) return null;
    if (parsed.username || parsed.password) return null;
    const host = parsed.hostname.toLowerCase();
    if (
      !host ||
      host === "localhost" ||
      host === "::1" ||
      host.endsWith(".local") ||
      host.endsWith(".internal") ||
      /^(?:0\.|10\.|127\.|169\.254\.|192\.168\.|172\.(?:1[6-9]|2\d|3[0-1])\.)/.test(host) ||
      /^\[?(?:fc|fd|fe80)/i.test(host)
    ) {
      return null;
    }
    if (
      parsed.protocol === "http:" &&
      /(?:\.vpimg\d*\.com|\.appsimg\.com|\.vipstatic\.com|sursung\.com)$/i.test(host)
    ) {
      parsed.protocol = "https:";
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

/** 读取并缩放单张采购单商品缩略图，失败返回 null 绝不阻断整份导出。 */
async function loadExportThumbnail(
  c: Context,
  rawUrl: string,
): Promise<{ base64: string; width: number; height: number } | null> {
  const url = rawUrl.trim();
  if (!url) return null;
  let bytes: Buffer | null = null;
  try {
    const invMatch = /^\/api\/v1\/inventory\/images\/([0-9a-f-]{36})$/iu.exec(url);
    const selMatch =
      /^\/api\/v1\/style-selections\/images\/([0-9a-f-]{36})(?:\?tableId=([1-9]\d*))?$/iu.exec(
        url,
      );
    if (invMatch) {
      const file = await readInventoryImage(invMatch[1]);
      bytes = Buffer.from(file.content);
    } else if (
      selMatch &&
      (c.actor.permissions.includes("selection.read") ||
        c.actor.permissions.includes("product.read"))
    ) {
      const file = await selectionScope.run(selMatch[2] || "", () =>
        readStoredImage(selMatch[1]),
      );
      bytes = Buffer.from(file.content);
    } else if (/^https?:\/\//i.test(url)) {
      const safe = normalizeSafeExportImageUrl(url);
      if (!safe) return null;
      const response = await fetch(safe, {
        redirect: "follow",
        signal: AbortSignal.timeout(6000),
        headers: { Accept: "image/jpeg,image/png,image/webp,image/*;q=0.8" },
      });
      if (!response.ok) {
        await response.body?.cancel();
        return null;
      }
      const contentType = response.headers.get("content-type") || "";
      if (contentType && !/^image\//i.test(contentType)) {
        await response.body?.cancel();
        return null;
      }
      const maxBytes = 10 * 1024 * 1024;
      if (Number(response.headers.get("content-length")) > maxBytes) {
        await response.body?.cancel();
        return null;
      }
      const reader = response.body?.getReader();
      if (!reader) return null;
      const chunks: Uint8Array[] = [];
      let total = 0;
      try {
        for (;;) {
          const next = await reader.read();
          if (next.done) break;
          total += next.value.length;
          if (total > maxBytes) return null;
          chunks.push(next.value);
        }
      } finally {
        await reader.cancel();
      }
      bytes = Buffer.concat(chunks);
    }
    if (!bytes || !bytes.length) return null;
    const { data, info } = await sharp(bytes, {
      limitInputPixels: 20_000_000,
      animated: false,
      failOn: "error",
    })
      .rotate()
      .resize({ width: 144, height: 144, fit: "inside", withoutEnlargement: true })
      .flatten({ background: "#ffffff" })
      .jpeg({ quality: 82 })
      .toBuffer({ resolveWithObject: true });
    return {
      base64: data.toString("base64"),
      width: Math.max(1, info.width || 144),
      height: Math.max(1, info.height || 144),
    };
  } catch {
    return null;
  }
}

const exportReplenishmentInputSchema = z
  .object({
    styleNos: z.array(z.string().trim().min(1).max(150)).max(2000).optional(),
  })
  .strict();

/**
 * 服务端生成标准 20 列采购补货单 .xlsx（内嵌分色码商品缩略图、货号、条码、供应商款式编码，同款条码升序）。
 */
export async function exportSmartReplenishmentWorkbook(
  c: Context,
  input: unknown,
): Promise<{ buffer: Buffer; fileName: string; rowCount: number }> {
  const canInventory = c.actor.permissions.includes("inventory.read");
  if (!canInventory) fail("FORBIDDEN", "需要库存查看权限", 403);
  const canAnalytics = c.actor.permissions.includes("analytics.read");
  const body = parse(exportReplenishmentInputSchema, input ?? {});
  const requestedStyles = body.styleNos?.length
    ? [...new Set(body.styleNos.map(normalizeStyle).filter(Boolean))]
    : null;

  const bundle = await db.$transaction(
    async (tx) => {
      await tx.$executeRawUnsafe("SET TRANSACTION READ ONLY");
      return computeSmartReplenishmentPlans(tx, {
        userId: c.actor.id,
        styleNos: requestedStyles,
        includeSales: canAnalytics,
        includeImages: true,
      });
    },
    { isolationLevel: "RepeatableRead", timeout: 30000 },
  );

  let targetPlans: SmartReplenishmentStylePlan[];
  if (requestedStyles) {
    const byKey = new Map(
      bundle.plans.map((plan) => [normalizeStyle(plan.styleNo), plan]),
    );
    targetPlans = requestedStyles
      .map((key) => byKey.get(key))
      .filter((p): p is SmartReplenishmentStylePlan => Boolean(p));
  } else {
    targetPlans = bundle.plans.filter(
      (p) => p.gate === "ALLOWED" && p.netSuggestedQty > 0,
    );
  }

  const exportRows = buildReplenishmentExportRows(targetPlans);
  if (!exportRows.length) {
    fail("VALIDATION_ERROR", "当前列表没有可导出的分色码补货建议", 400);
  }

  // 去重后并发拉取图片缩略图（同色多尺码复用单张图，限制并发与上限避免长时间阻塞）。
  const uniqueUrls = [
    ...new Set(
      exportRows
        .map((row) => row.imageUrl)
        .filter((u): u is string => Boolean(u && u.trim())),
    ),
  ].slice(0, 250);

  const thumbMap = new Map<
    string,
    { base64: string; width: number; height: number }
  >();
  let cursor = 0;
  const workerCount = Math.min(8, uniqueUrls.length);
  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (cursor < uniqueUrls.length) {
        const url = uniqueUrls[cursor++];
        const thumb = await loadExportThumbnail(c, url);
        if (thumb) thumbMap.set(url, thumb);
      }
    }),
  );

  const book = new ExcelJS.Workbook();
  const sheet = book.addWorksheet("数据");
  sheet.columns = replenishmentExportColumns.map((col) => ({
    header: col.label,
    key: col.key,
    width: col.width,
    style: { numFmt: col.key === "dailySales" ? "0.00_ " : "@" },
  }));

  const headerRow = sheet.getRow(1);
  headerRow.height = 24;
  headerRow.font = { bold: true, color: { argb: "FFFFFFFF" } };
  headerRow.fill = {
    type: "pattern",
    pattern: "solid",
    fgColor: { argb: "FF28685F" },
  };
  headerRow.alignment = { vertical: "middle", horizontal: "center" };
  sheet.views = [{ state: "frozen", ySplit: 1 }];

  // 同一图片 URL 在工作簿中只注册一次媒体资源，多尺码行复用 imageId 减小文件体积。
  const imageIdByUrl = new Map<string, number>();
  for (const [url, thumb] of thumbMap.entries()) {
    imageIdByUrl.set(
      url,
      book.addImage({ base64: thumb.base64, extension: "jpeg" }),
    );
  }

  const maxImgBox = 76;
  for (const item of exportRows) {
    const thumb = item.imageUrl ? thumbMap.get(item.imageUrl) : undefined;
    const row = sheet.addRow({
      image: "",
      styleNo: item.styleNo,
      articleNo: item.articleNo,
      barcode: item.barcode,
      supplierStyleCode: item.supplierStyleCode,
      colorName: item.colorName,
      sizeName: item.sizeName,
      dailySales: item.dailySales ?? "",
      availableQty: item.availableQty ?? "",
      coverageDays: item.coverageDays ?? "",
      confirmedOrderedQty: item.confirmedOrderedQty,
      netSuggestedQty: item.netSuggestedQty,
      styleTotalQty: item.styleTotalQty,
      gate: item.gate,
      replenishment: item.replenishment,
      sales: item.sales,
      replenishmentStatus: item.replenishmentStatus,
      brokenSizeEstimated: item.brokenSizeEstimated,
      moqCheck: item.moqCheck,
      note: item.note,
    });
    row.height = thumb ? 64 : 22;
    row.eachCell({ includeEmpty: true }, (cell, colNumber) => {
      const colDef = replenishmentExportColumns[colNumber - 1];
      cell.alignment = { vertical: "middle", wrapText: colDef?.key === "note" };
      if (colDef?.key === "dailySales") {
        cell.numFmt = "0.00_ ";
      } else {
        cell.numFmt = "@";
      }
    });
    if (thumb && item.imageUrl) {
      const imageId = imageIdByUrl.get(item.imageUrl);
      if (imageId !== undefined) {
        const scale = Math.min(1, maxImgBox / thumb.width, maxImgBox / thumb.height);
        const extWidth = Math.max(1, Math.round(thumb.width * scale));
        const extHeight = Math.max(1, Math.round(thumb.height * scale));
        sheet.addImage(imageId, {
          tl: { col: 0.12, row: row.number - 1 + 0.08 },
          ext: { width: extWidth, height: extHeight },
          editAs: "oneCell",
        });
      }
    }
  }

  const notes = book.addWorksheet("填写说明");
  notes.columns = [{ width: 42 }, { width: 12 }, { width: 16 }];
  notes.addRows([
    ...replenishmentExportInstructions.map((line) => [line]),
    ...replenishmentExportColumns.map((col) => [
      col.label,
      "选填",
      col.key === "image" ? "图片" : col.key === "dailySales" ? "数值" : "文本",
    ]),
  ]);

  const raw = await book.xlsx.writeBuffer();
  const dateTag = shanghaiToday().replaceAll("-", "");
  return {
    buffer: Buffer.from(raw),
    fileName: `唯品会智能补货单-${dateTag}.xlsx`,
    rowCount: exportRows.length,
  };
}

/** 检查最新数据是否晚于上次监控扫描，供 Worker 周期调度判断是否需要自动重扫。 */
export async function shouldRunAutoMonitoringScan(tx: Tx = db): Promise<boolean> {
  const settings = await readSettingsRow(tx);
  if (!settings.enabled) return false;
  if (!settings.lastScanAt) return true;
  const lastScanMs = Date.parse(settings.lastScanAt);
  if (Date.now() - lastScanMs >= 6 * 3600 * 1000) return true;
  const latest = await one(
    tx,
    `SELECT GREATEST(
       (SELECT max(i.completed_at) FROM public.compass_active_imports a JOIN public.compass_imports i ON i.id = a.import_id WHERE i.status = 'COMPLETE'),
       (SELECT max(finished_at) FROM public.jushuitan_inventory_runs WHERE status = 'SUCCESS'),
       (SELECT max(updated_at) FROM public.product_operating_decisions)
     ) AS latest_change_at`,
  );
  if (!latest?.latest_change_at) return false;
  return Date.parse(latest.latest_change_at) > lastScanMs;
}
