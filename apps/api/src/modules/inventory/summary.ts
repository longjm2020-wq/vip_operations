import {
  db,
  rows,
  snake,
  type Row,
  type Tx,
} from "../../../../../packages/database/src/index.js";
import { fail, parse } from "../../core.js";
import { balanceFilters } from "./service.js";
import { calculateReplenishmentPlan } from "../../../../../packages/contracts/src/inventory-replenishment.js";
import { replenishmentPolicy } from "./replenishment-policy.js";
import {
  inventoryDimensionSchema,
  inventoryDecisionGateSchema,
  inventoryPaginationSchema,
  inventoryReportMatchSchema,
  inventoryReferencePeriodSchema,
  inventoryStockFields,
  inventoryBarcodeStateSchema,
  inventoryStyleStateSchema,
} from "../../../../../packages/contracts/src/inventory-summary.js";
import {
  computeSmartReplenishmentPlans,
  loadActiveReplenishmentOrders,
  loadStyleDecisionsByStyleNos,
} from "../vip-hub/service.js";
import { applyCompassReferences } from "./compass-reference.js";
import { applyCompassImages } from "./compass-images.js";
import { applyVipInventoryCatalog, inventoryListingCte } from "./vip-catalog.js";
import { applyInventoryUserImages } from "./images.js";
import { jushuitanSource } from "./jushuitan.js";
import { jushuitanStockFields } from "../../../../../packages/contracts/src/jushuitan-inventory.js";
import { inventoryCalculationPolicy, inventoryFormulaSql } from "./calculation-policy.js";
import { inventoryCalculationFields } from "./calculation-fields.js";
import { inventorySearchCodesSchema } from "../../../../../packages/contracts/src/inventory-search.js";
import { z } from "zod";

export async function inventorySummary(
  q: Row,
  tx: Tx = db,
  userId?: string,
  permissions?: string[],
) {
  // A report import can replace whole history days while a page is loading.
  // Match coverage, pagination, reference values and images must share a snapshot.
  if (tx === db) return db.$transaction(async (snapshot) => {
    await snapshot.$executeRawUnsafe("SET TRANSACTION READ ONLY");
    return inventorySummarySnapshot(q, snapshot, userId, permissions);
  }, { isolationLevel: "RepeatableRead", timeout: 15000 });
  return inventorySummarySnapshot(q, tx, userId, permissions);
}

async function inventorySummarySnapshot(
  q: Row,
  tx: Tx,
  userId?: string,
  permissions?: string[],
) {
  const stockSource = q.stockSource ?? "internal";
  if (!["internal", "jushuitan"].includes(stockSource)) fail("VALIDATION_ERROR", "库存来源无效", 400);
  const external = stockSource === "jushuitan";
  const externalSource = external ? await jushuitanSource(tx) : null;
  if (external && !externalSource?.finished_at) fail("JST_NO_SNAPSHOT", "聚水潭尚无完整同步数据，请先配置杭州总仓并完成同步", 422);
  if (external && q.warehouseId) fail("JST_WAREHOUSE_SCOPE", "聚水潭库存使用接入设置中已核验的仓库，请勿混用内部仓库编号", 400);
  const dimension = parse(inventoryDimensionSchema, q.dimension ?? "sku");
  const skuView = dimension === "sku";
  const policy = skuView ? await replenishmentPolicy(userId, tx) : null;
  const reportMatch = parse(inventoryReportMatchSchema, q.reportMatch ?? "all");
  const decisionGate = parse(inventoryDecisionGateSchema, q.decisionGate ?? "all");
  const canProductDecision = !permissions || permissions.includes("product.read");
  const canAnalytics = !permissions || permissions.includes("analytics.read");
  const barcodeState = parse(inventoryBarcodeStateSchema.optional(), q.barcodeState);
  const styleState = parse(inventoryStyleStateSchema.optional(), q.styleState);
  const referencePeriod = parse(inventoryReferencePeriodSchema, q.referencePeriod ?? policy?.policy.referencePeriod ?? "30d");
  const referenceStart = referencePeriod.endsWith("d")
    ? `i.end_date-${Number(referencePeriod.slice(0, -1)) - 1}`
    : `(i.end_date-interval '${referencePeriod === "1y" ? 12 : Number(referencePeriod.slice(0, -1))} months'+interval '1 day')::date`;
  const p = parse(inventoryPaginationSchema, q),
    { vals, conditions } = balanceFilters(q);
  const styleNo = parse(z.string().trim().max(150).optional(), q.styleNo);
  if (styleNo) {
    vals.push(styleNo);
    conditions.push(`lower(trim(pr.style_no))=lower($${vals.length}::text)`);
  }
  if (decisionGate !== "all" && canProductDecision) {
    const planBundle = await computeSmartReplenishmentPlans(tx, {
      userId,
      styleNos: styleNo ? [styleNo] : null,
      includeSales: canAnalytics,
    });
    const matchedStyles = planBundle.plans
      .filter((plan) => {
        if (decisionGate === "actionable") {
          return plan.gate === "ALLOWED" && plan.netSuggestedQty > 0;
        }
        if (decisionGate === "pending_decision") {
          return plan.gate === "PENDING_DECISION";
        }
        if (decisionGate === "urgent_stock") {
          return (
            plan.gate !== "BLOCKED" &&
            (plan.urgentSkuCount > 0 || plan.brokenSizeCount > 0)
          );
        }
        if (decisionGate === "blocked_excluded") {
          return plan.gate !== "BLOCKED";
        }
        return true;
      })
      .map((plan) => plan.styleNo.trim().toUpperCase());
    if (matchedStyles.length) {
      vals.push(matchedStyles);
      conditions.push(`upper(btrim(pr.style_no))=ANY($${vals.length}::text[])`);
    } else {
      conditions.push("false");
    }
  }
  if (q.codes !== undefined) {
    const codes = parse(inventorySearchCodesSchema, q.codes).map(code => code.toLocaleLowerCase());
    if (codes.length) {
      vals.push(codes);
      conditions.push(`(lower(s.sku_code)=ANY($${vals.length}::text[]) OR lower(s.barcode)=ANY($${vals.length}::text[])
        OR lower(pr.style_no)=ANY($${vals.length}::text[]) OR lower(ref.article_no)=ANY($${vals.length}::text[]))`);
    }
  }
  const groupKey = skuView
    ? "'sku:'||s.id::text"
    : dimension === "style"
      ? "'style:'||pr.id::text"
      : "'article:'||pr.id::text||':'||CASE WHEN trim(COALESCE(ref.article_no,''))<>'' THEN 'code:'||trim(ref.article_no) ELSE 'sku:'||s.id::text END";
  const calculation = external ? await inventoryCalculationPolicy(userId, tx) : null;
  const allCalculationFields = external ? await inventoryCalculationFields(userId, tx) : [];
  const calculationFields = allCalculationFields.filter(field => !field.hidden);
  const replenishmentStockField = external
    ? allCalculationFields.find(field => field.name === "在仓总库存") ??
      allCalculationFields.find(field => field.name === "在仓可用库存") ??
      calculationFields[0]
    : null;
  const replenishmentFormula = external ? (replenishmentStockField?.formula ?? calculation?.formula ?? null) : null;
  const replenishmentStockLabel = external ? (replenishmentStockField?.name ?? "在仓总库存") : "可售库存";
  const formulas = new Map(calculationFields.map(field => [snake(field.key), field.formula as string]));
  const stockFields = (external ? ["warehouseTotalQty", ...calculationFields.map(field => field.key), ...jushuitanStockFields] : inventoryStockFields).map(snake);
  const sumStock = (key: string) => external ? `CASE WHEN count(${key})=count(*) THEN sum(${key}) END` : `sum(${key})`;
  const reportCondition =
    !skuView || reportMatch === "all"
      ? "true"
      : reportMatch === "matched"
        ? "compass_matched"
        : "NOT compass_matched";
  const statusConditions = [reportCondition];
  if (barcodeState) {
    vals.push(barcodeState);
    statusConditions.push(`barcode_listing_state=$${vals.length}`);
  }
  if (styleState) {
    vals.push(styleState);
    statusConditions.push(`style_listing_state=$${vals.length}`);
  }
  const countStates = (field: "barcode" | "style", states: readonly string[]) => {
    const key = field === "barcode" ? "(style_no,barcode_key)" : "style_no";
    return `jsonb_build_object('total',count(DISTINCT ${key}),
      'other',count(DISTINCT ${key}) FILTER(WHERE ${field}_listing_state NOT IN (${states.map(state => `'${state}'`).join(",")})),
      ${states.map(state => `'${state}',count(DISTINCT ${key}) FILTER(WHERE ${field}_listing_state='${state}')`).join(",")})`;
  };
  // One statement keeps the page and full filtered totals on the same snapshot.
  // Shipment quantities are aggregated before the stock join to avoid multiplying
  // a balance when a SKU has several purchase and transfer packages.
  const result = await rows(
    tx,
    `${inventoryListingCte}, compass_source AS (
      SELECT i.id,i.file_name,i.start_date,i.end_date,i.normalization_version
      FROM compass_active_imports a JOIN compass_imports i ON i.id=a.import_id
      WHERE a.dimension='barcode' AND i.dimension='barcode' AND i.status='COMPLETE'
    ), reference_window AS (
      SELECT ${referenceStart} AS start_date,i.end_date FROM compass_source i
    ), history_coverage AS (
      SELECT count(d.business_date)::int AS covered_days
      FROM reference_window i JOIN compass_barcode_history_days d ON d.business_date BETWEEN i.start_date AND i.end_date
    ), shipment_stock AS (
      SELECT i.sku_id,sh.warehouse_id,
        COALESCE(sum(i.quantity) FILTER (WHERE sh.purchase_order_id IS NOT NULL AND sh.status IN ('SHIPPED','DELIVERED')),0) AS in_transit_qty,
        COALESCE(sum(i.quantity) FILTER (WHERE sh.transfer_id IS NOT NULL AND sh.status IN ('SHIPPED','DELIVERED')),0) AS transfer_transit_qty,
        COALESCE(sum(i.qualified_qty-i.putaway_qty) FILTER (WHERE sh.status='INSPECTED'),0) AS incoming_qty
      FROM inventory_shipment_items i JOIN inventory_shipments sh ON sh.id=i.shipment_id
      GROUP BY i.sku_id,sh.warehouse_id
    ), stock AS (
      SELECT ${groupKey} AS group_key,s.id AS sku_id,s.product_id,s.sku_code,s.barcode,s.color_name,s.size_name,
        lower(COALESCE(NULLIF(trim(s.barcode),''),trim(s.sku_code))) AS barcode_key,
        CASE WHEN bs.matches>1 THEN 'AMBIGUOUS' WHEN bs.style_no=trim(pr.style_no) THEN bs.barcode_listing_state
          WHEN bs.matches=1 THEN 'CONFLICT' ELSE 'UNMATCHED' END AS barcode_listing_state,
        COALESCE(ss.style_listing_state,'UNMATCHED') AS style_listing_state,
        EXISTS(SELECT 1 FROM reference_window i JOIN compass_barcode_history_records r
          ON r.barcode=COALESCE(NULLIF(trim(s.barcode),''),trim(s.sku_code))
          AND r.business_date BETWEEN i.start_date AND i.end_date) AS compass_matched,
        pr.style_no,pr.name AS product_name,pr.main_image_url,
        pr.custom_fields->>'f00000000000000000000000000000001' AS supplier_style_code,
        w.id AS warehouse_id,w.name AS warehouse_name,
        ${external ? stockFields.map(k => `${k === "warehouse_total_qty" ? inventoryFormulaSql(replenishmentFormula) : formulas.has(k) ? inventoryFormulaSql(formulas.get(k)!) : `jst.${k}`} AS ${k}`).join(",") : `COALESCE(b.physical_qty,0) AS physical_qty,COALESCE(b.reserved_qty,0) AS reserved_qty,
        COALESCE(b.damaged_qty,0) AS damaged_qty,
        COALESCE(b.physical_qty-b.reserved_qty-b.damaged_qty,0) AS available_qty,
        COALESCE(sh.in_transit_qty,0) AS in_transit_qty,COALESCE(sh.transfer_transit_qty,0) AS transfer_transit_qty,
        COALESCE(sh.incoming_qty,0) AS incoming_qty`},
        NULLIF(trim(ref.article_no),'') AS article_no,ref.daily_sales::text AS daily_sales,
        ref.return_rate::text AS return_rate,ref.estimated_returns,ref.target_days,ref.source_note,ref.reference_date
      FROM skus s JOIN products pr ON pr.id=s.product_id
      ${external ? `CROSS JOIN (SELECT warehouse_id AS id,warehouse_name AS name,active_run_id FROM jushuitan_inventory_settings WHERE id=1) w
        LEFT JOIN jushuitan_inventory_snapshots jst ON jst.run_id=w.active_run_id AND jst.sku_code=s.sku_code`
        : `CROSS JOIN warehouses w LEFT JOIN inventory_balances b ON b.sku_id=s.id AND b.warehouse_id=w.id`}
      LEFT JOIN inventory_sku_references ref ON ref.sku_id=s.id
      ${external ? "" : "LEFT JOIN shipment_stock sh ON sh.sku_id=s.id AND sh.warehouse_id=w.id"}
      LEFT JOIN inventory_barcode_status bs ON bs.barcode_key=lower(COALESCE(NULLIF(trim(s.barcode),''),trim(s.sku_code)))
      LEFT JOIN inventory_style_status ss ON ss.style_no=trim(pr.style_no)
      WHERE ${conditions.join(" AND ")}
    ), coverage AS (
      SELECT count(DISTINCT group_key)::int AS coverage_total,
        count(DISTINCT group_key) FILTER(WHERE compass_matched)::int AS coverage_matched FROM stock
    ), listing_counts AS (
      SELECT jsonb_build_object(
        'barcode',${countStates("barcode", inventoryBarcodeStateSchema.options)},
        'style',${countStates("style", inventoryStyleStateSchema.options)}) AS listing_counts
      FROM stock WHERE ${reportCondition}
    ), filtered_stock AS (
      SELECT * FROM stock WHERE ${statusConditions.join(" AND ")}
    ), grouped AS (
      SELECT group_key AS id,min(sku_id) AS sort_id,min(product_id) AS product_id,
        bool_or(compass_matched) AS compass_matched,
        ${skuView ? "min(sku_id)" : "NULL::bigint"} AS sku_id,
        ${skuView ? "min(sku_code)" : "CASE WHEN count(DISTINCT sku_id)=1 THEN min(sku_code) END"} AS sku_code,
        ${skuView ? "min(barcode)" : "NULL::text"} AS barcode,
        ${skuView ? "NULL::text[]" : "array_agg(DISTINCT lower(COALESCE(NULLIF(trim(barcode),''),trim(sku_code))))"} AS inventory_barcode_keys,
        min(style_no) AS style_no,min(product_name) AS product_name,min(main_image_url) AS main_image_url,
        min(supplier_style_code) AS supplier_style_code,
        ${dimension === "style" ? "NULL::text" : "min(article_no)"} AS article_no,
        CASE WHEN count(DISTINCT color_name)=1 THEN min(color_name) ELSE '多颜色' END AS color_name,
        ${skuView ? "min(size_name)" : "NULL::text"} AS size_name,
        CASE WHEN count(DISTINCT warehouse_id)=1 THEN min(warehouse_id) END AS warehouse_id,
        ${external ? "min(warehouse_name)" : "CASE WHEN count(DISTINCT warehouse_id)=1 THEN min(warehouse_name) ELSE '全部仓库' END"} AS warehouse_name,
        ${stockFields.map((k) => `${sumStock(k)} AS ${k}`).join(",")},
        ${[
          "daily_sales",
          "return_rate",
          "estimated_returns",
          "target_days",
          "source_note",
          "reference_date",
        ]
          .map((k) => `${skuView ? `max(${k})` : "NULL"} AS ${k}`)
          .join(",")}
      FROM filtered_stock GROUP BY group_key
    ), totals AS (
      SELECT count(*)::int AS group_count,
        ${stockFields.map((k) => `${external ? `CASE WHEN count(*)=0 THEN 0 ELSE ${sumStock(k)} END` : `COALESCE(sum(${k}),0)`} AS total_${k}`).join(",")}
      FROM grouped
    )
    SELECT totals.*,coverage.*,lc.listing_counts,i.id::text AS source_id,i.file_name AS source_file_name,
      i.start_date::text AS source_start_date,i.end_date::text AS source_end_date,i.normalization_version AS source_version,
      rw.start_date::text AS window_start_date,rw.end_date::text AS window_end_date,hc.covered_days AS window_covered_days,page.*
    FROM totals CROSS JOIN coverage CROSS JOIN listing_counts lc CROSS JOIN history_coverage hc LEFT JOIN compass_source i ON true
    LEFT JOIN reference_window rw ON true LEFT JOIN LATERAL (
      SELECT * FROM grouped ORDER BY ${
        skuView
          ? "compass_matched DESC,upper(COALESCE(NULLIF(trim(style_no),''),'')) ASC,upper(COALESCE(NULLIF(trim(article_no),''),'')) ASC,upper(COALESCE(NULLIF(trim(sku_code),''),trim(barcode),'')) ASC,upper(COALESCE(NULLIF(trim(barcode),''),'')) ASC,"
          : dimension === "article"
            ? "upper(COALESCE(NULLIF(trim(style_no),''),'')) ASC,upper(COALESCE(NULLIF(trim(article_no),''),'')) ASC,"
            : "upper(COALESCE(NULLIF(trim(style_no),''),'')) ASC,"
      }sort_id,id LIMIT ${p.pageSize} OFFSET ${(p.page - 1) * p.pageSize}
    ) page ON true`,
    ...vals,
  );
  const quantity = (value: unknown, key: string) => {
    if (external && value == null) return null;
    const n = Number(String(value));
    if (key === "warehouse_total_qty" || formulas.has(key)) return Number.isFinite(n) && Math.abs(n) <= Number.MAX_SAFE_INTEGER ? n : null;
    if (!Number.isSafeInteger(n) || (!external && n < 0))
      fail("INVENTORY_SUMMARY_RANGE", "库存汇总数量超出可展示范围", 422);
    return n;
  };
  const first = result[0];
  const source = first.source_id
    ? {
        id: first.source_id,
        file_name: first.source_file_name,
        start_date: first.source_start_date,
        end_date: first.source_end_date,
        normalization_version: first.source_version,
      }
    : null;
  const window = {
    period: referencePeriod,
    start_date: first.window_start_date || null,
    end_date: first.window_end_date || null,
    days: first.window_start_date
      ? Math.round((Date.parse(first.window_end_date) - Date.parse(first.window_start_date)) / 86400000) + 1
      : 0,
    covered_days: first.window_covered_days,
    complete: false,
    method: policy?.policy.dailySalesMethod ?? "median",
  };
  window.complete = !!source && window.days > 0 && window.covered_days === window.days;
  const totals = Object.fromEntries(
    stockFields.map((k) => [k, quantity(first["total_" + k], k)]),
  );
  const data = result
    .filter((r) => r.id != null)
    .map((r) => {
      const record = Object.fromEntries(
        Object.entries(r).filter(
          ([k]) =>
            !k.startsWith("total_") &&
            !k.startsWith("source_") &&
            !k.startsWith("coverage_") &&
            !k.startsWith("window_") &&
            !["group_count", "sort_id", "listing_counts"].includes(k),
        ),
      );
      for (const k of stockFields) record[k] = quantity(record[k], k);
      return record;
    });
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai" }).format(new Date());
  const references = skuView
    ? (await applyCompassReferences(data, tx, source, window, {
      dailySales: policy!.policy.dailySalesMethod, returnRate: policy!.policy.returnRateMethod,
    }, policy!.policy)).map((row: Row) => {
      // JST: the account's warehouse-total formula is the stock that covers demand.
      // Purchase/transfer in transit and the receiving warehouse have no ETA and are
      // shown for checking only, never credited.
      const inbound = external
        ? ["in_transit_qty", "transfer_transit_qty", "incoming_qty"].reduce((sum, key) => sum + (Number(row[key]) || 0), 0)
        : row.in_transit_qty + row.transfer_transit_qty + row.incoming_qty;
      const plan = calculateReplenishmentPlan({ demand: row.planning_demand,
        availableQty: external ? row.warehouse_total_qty ?? null : row.available_qty,
        availableStockLabel: replenishmentStockLabel,
        unconfirmedInboundQty: inbound,
        referenceReturnRate: row.return_rate == null ? null : Number(row.return_rate),
        today,
      }, policy!.policy);
      return { ...row, planning_daily_sales: plan.demand.dailySales,
        replenishment_qty: plan.quantity, coverage_days: plan.coverageDays,
        replenishment_status: plan.status, replenishment_plan: plan };
    })
    : data;
  const images = dimension === "style" ? references : await applyCompassImages(references, tx, source);
  const baseRows = await applyInventoryUserImages(
    await applyVipInventoryCatalog(images, dimension, tx),
    dimension,
    tx,
  );
  const pageStyles = [
    ...new Set(
      baseRows
        .map((row: Row) => String(row.style_no || "").trim())
        .filter(Boolean),
    ),
  ];
  const [decisionsMap, ordersMap] = await Promise.all([
    canProductDecision && pageStyles.length
      ? loadStyleDecisionsByStyleNos(tx, pageStyles, canAnalytics)
          .then((res) => res.byStyle)
          .catch(() => new Map())
      : Promise.resolve(new Map()),
    pageStyles.length
      ? loadActiveReplenishmentOrders(tx, pageStyles, false).catch(
          () => new Map(),
        )
      : Promise.resolve(new Map()),
  ]);
  const enrichedRows = baseRows.map((row: Row) => {
    const key = String(row.style_no || "").trim().toUpperCase();
    const dec = key ? decisionsMap.get(key) : null;
    const activeOrders = key ? ordersMap.get(key) || [] : [];
    const orderedQty = activeOrders
      .filter((order: { actionType: string }) => order.actionType === "ORDERED")
      .reduce(
        (sum: number, order: { totalQty: number }) => sum + order.totalQty,
        0,
      );
    const primaryOrder = activeOrders[0] || null;
    return {
      ...row,
      operating_decision: dec
        ? {
            row_id: dec.rowId ?? null,
            phase: dec.phase,
            replenishment: dec.replenishment,
            sales: dec.sales,
            tags: dec.tags,
            backlog: Boolean(dec.backlog),
          }
        : null,
      active_replenishment: primaryOrder
        ? {
            id: primaryOrder.id,
            action_type: primaryOrder.actionType,
            total_qty: orderedQty || primaryOrder.totalQty,
            expected_arrival_date: primaryOrder.expectedArrivalDate,
            defer_until: primaryOrder.deferUntil,
            note: primaryOrder.note,
          }
        : null,
    };
  });
  return {
    data: enrichedRows,
    ...p,
    total: first.group_count,
    totals,
    stock_source: stockSource,
    stock_source_info: externalSource,
    ...(external ? { calculation_policy: calculation, calculation_fields: calculationFields } : {}),
    dimension,
    listing_counts: first.listing_counts,
    ...(skuView
      ? {
          replenishment_policy: policy,
          report_coverage: {
            total: first.coverage_total,
            matched: first.coverage_matched,
            unmatched: first.coverage_total - first.coverage_matched,
            source,
            window,
          },
        }
      : {}),
  };
}
