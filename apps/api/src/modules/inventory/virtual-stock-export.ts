import ExcelJS from "exceljs";
import {
  db,
  rows,
  type Tx,
} from "../../../../../packages/database/src/index.js";
import { fail, parse, type Actor } from "../../core.js";
import {
  calculateJushuitanVirtualStock,
  jushuitanVirtualStockQuerySchema,
  jushuitanVirtualStockStatusLabels,
  type JushuitanSourceEntry,
  type JushuitanVirtualStockCalcResult,
  type JushuitanVirtualStockFilter,
  type JushuitanVirtualStockQuery,
} from "../../../../../packages/contracts/src/jushuitan-virtual-stock.js";
import { balanceFilters } from "./service.js";
import { jushuitanSource } from "./jushuitan.js";
import { inventoryListingCte } from "./vip-catalog.js";
import { replenishmentPolicy } from "./replenishment-policy.js";
import { computeSmartReplenishmentPlans } from "../vip-hub/service.js";

const MAX_VIRTUAL_STOCK_ROWS = 50000;

export type VirtualStockDatasetRow = JushuitanVirtualStockCalcResult & {
  skuId: string;
  skuCode: string;
  barcode: string | null;
  styleNo: string;
  articleNo: string | null;
  colorName: string;
  sizeName: string;
  mergedPhysicalQty: number | null;
  mergedIncomingQty: number | null;
  mergedReturnQty: number | null;
  mergedReservedQty: number | null;
  mergedVirtualQty: number | null;
};

export type VirtualStockSummary = {
  total: number;
  actionable: number;
  changed: number;
  boosted: number;
  boostToThreshold: number;
  resetToZero: number;
  warning: number;
  keepInitial: number;
  unavailable: number;
  usedLegacyFallback: boolean;
};

const filterLabels: Record<JushuitanVirtualStockFilter, string> = {
  all: "全部条码",
  actionable: "需增补／有提醒",
  changed: "与当前虚拟库存有变化",
  boosted: "已增补（防熔断／置零）",
  warning: "需先清零订单占有",
};

function toNullableInt(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const num = Number(String(value));
  return Number.isSafeInteger(num) ? num : null;
}

function matchesFilter(
  row: VirtualStockDatasetRow,
  filter: JushuitanVirtualStockFilter,
) {
  if (filter === "all") return true;
  if (filter === "actionable") {
    return (
      row.status === "BOOST_TO_THRESHOLD" ||
      row.status === "RESET_TO_ZERO" ||
      row.status === "CLEAR_RESERVED_FIRST"
    );
  }
  if (filter === "changed") return row.changed;
  if (filter === "boosted") {
    return (
      row.status === "BOOST_TO_THRESHOLD" || row.status === "RESET_TO_ZERO"
    );
  }
  if (filter === "warning") return row.status === "CLEAR_RESERVED_FIRST";
  return true;
}

function matchesKeyword(row: VirtualStockDatasetRow, keyword: string) {
  if (!keyword) return true;
  const lower = keyword.toLocaleLowerCase();
  return [
    row.exportSkuCode,
    row.skuCode,
    row.barcode ?? "",
    row.styleNo,
    row.articleNo ?? "",
    row.colorName,
    row.sizeName,
    row.reminder,
    jushuitanVirtualStockStatusLabels[row.status],
  ].some((text) => text.toLocaleLowerCase().includes(lower));
}

function naturalCompare(a: string, b: string) {
  return a.localeCompare(b, "zh-CN", { numeric: true, sensitivity: "base" });
}

function styleHeaderCells(
  sheet: ExcelJS.Worksheet,
  importCols: number,
  verifyColor: string,
  importColor: string,
) {
  const headerRow = sheet.getRow(1);
  headerRow.height = 30;
  headerRow.eachCell((cell, colNumber) => {
    cell.font = { bold: true, color: { argb: "FFFFFFFF" }, size: 11 };
    cell.alignment = {
      vertical: "middle",
      horizontal: "center",
      wrapText: true,
    };
    cell.fill = {
      type: "pattern",
      pattern: "solid",
      fgColor: { argb: colNumber <= importCols ? importColor : verifyColor },
    };
    cell.border = {
      bottom: { style: "thin", color: { argb: "FFD1D5DB" } },
      right: { style: "thin", color: { argb: "FFD1D5DB" } },
    };
  });
  sheet.views = [{ state: "frozen", ySplit: 1 }];
}

/**
 * 在只读快照事务中计算符合筛选条件的全部 SKU 的聚水潭虚拟库存导出明细。
 */
export async function loadVirtualStockDataset(
  actor: Actor,
  rawInput: unknown,
  tx: Tx = db,
): Promise<{
  snapshot: {
    runId: string;
    warehouseName: string;
    finishedAt: string;
    exportedCount: number;
    receivedCount: number;
    requestedCount: number;
  };
  query: JushuitanVirtualStockQuery;
  summary: VirtualStockSummary;
  filteredRows: VirtualStockDatasetRow[];
}> {
  const query = parse(jushuitanVirtualStockQuerySchema, rawInput ?? {});
  if (tx === db) {
    return db.$transaction(
      async (snapshotTx) => {
        await snapshotTx.$executeRawUnsafe("SET TRANSACTION READ ONLY");
        return loadVirtualStockDataset(actor, query, snapshotTx);
      },
      { isolationLevel: "RepeatableRead", timeout: 30000 },
    );
  }

  const externalSource = await jushuitanSource(tx);
  if (!externalSource?.finished_at || !externalSource?.active_run_id) {
    fail(
      "JST_NO_SNAPSHOT",
      "聚水潭尚无完整同步数据，请先配置杭州总仓并完成同步",
      422,
    );
  }

  const canProductDecision =
    !actor.permissions || actor.permissions.includes("product.read");
  const canAnalytics =
    !actor.permissions || actor.permissions.includes("analytics.read");
  const policy = await replenishmentPolicy(actor.id, tx);
  const referencePeriod =
    query.referencePeriod ?? policy.policy.referencePeriod ?? "30d";
  const referenceStart = referencePeriod.endsWith("d")
    ? `i.end_date-${Number(referencePeriod.slice(0, -1)) - 1}`
    : `(i.end_date-interval '${referencePeriod === "1y" ? 12 : Number(referencePeriod.slice(0, -1))} months'+interval '1 day')::date`;

  const { vals, conditions } = balanceFilters({ q: query.q });
  if (query.styleNo) {
    vals.push(query.styleNo);
    conditions.push(`lower(trim(pr.style_no))=lower($${vals.length}::text)`);
  }
  if (query.skuIds?.length) {
    vals.push(query.skuIds);
    conditions.push(`s.id=ANY($${vals.length}::bigint[])`);
  }
  if (query.codes?.length) {
    vals.push(query.codes.map((code) => code.toLocaleLowerCase()));
    conditions.push(`(lower(s.sku_code)=ANY($${vals.length}::text[]) OR lower(s.barcode)=ANY($${vals.length}::text[])
      OR lower(pr.style_no)=ANY($${vals.length}::text[]) OR lower(ref.article_no)=ANY($${vals.length}::text[]))`);
  }
  const decisionGate = query.decisionGate ?? "all";
  if (decisionGate !== "all" && canProductDecision) {
    const planBundle = await computeSmartReplenishmentPlans(tx, {
      userId: actor.id,
      styleNos: query.styleNo ? [query.styleNo] : null,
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

  const reportMatch = query.reportMatch ?? "all";
  const statusConditions = [
    reportMatch === "all"
      ? "true"
      : reportMatch === "matched"
        ? "compass_matched"
        : "NOT compass_matched",
  ];
  if (query.barcodeState) {
    vals.push(query.barcodeState);
    statusConditions.push(`barcode_listing_state=$${vals.length}`);
  }
  if (query.styleState) {
    vals.push(query.styleState);
    statusConditions.push(`style_listing_state=$${vals.length}`);
  }

  const activeRunId = String(externalSource.active_run_id);
  vals.push(activeRunId);
  const runParam = `$${vals.length}::uuid`;

  const skuRows = await rows(
    tx,
    `${inventoryListingCte}, compass_source AS (
      SELECT i.id,i.end_date
      FROM compass_active_imports a JOIN compass_imports i ON i.id=a.import_id
      WHERE a.dimension='barcode' AND i.dimension='barcode' AND i.status='COMPLETE'
    ), reference_window AS (
      SELECT ${referenceStart} AS start_date,i.end_date FROM compass_source i
    ), base AS (
      SELECT s.id::text AS sku_id,
        s.sku_code,
        NULLIF(trim(s.barcode),'') AS barcode,
        trim(pr.style_no) AS style_no,
        NULLIF(trim(ref.article_no),'') AS article_no,
        COALESCE(s.color_name,'') AS color_name,
        COALESCE(s.size_name,'') AS size_name,
        CASE WHEN bs.matches>1 THEN 'AMBIGUOUS' WHEN bs.style_no=trim(pr.style_no) THEN bs.barcode_listing_state
          WHEN bs.matches=1 THEN 'CONFLICT' ELSE 'UNMATCHED' END AS barcode_listing_state,
        COALESCE(ss.style_listing_state,'UNMATCHED') AS style_listing_state,
        EXISTS(SELECT 1 FROM reference_window i JOIN compass_barcode_history_records r
          ON r.barcode=COALESCE(NULLIF(trim(s.barcode),''),trim(s.sku_code))
          AND r.business_date BETWEEN i.start_date AND i.end_date) AS compass_matched,
        (jst.sku_code IS NOT NULL) AS jst_matched,
        jst.physical_qty,
        jst.incoming_qty,
        jst.return_qty,
        jst.reserved_qty,
        jst.virtual_qty
      FROM skus s
      JOIN products pr ON pr.id=s.product_id
      LEFT JOIN jushuitan_inventory_snapshots jst
        ON jst.run_id=${runParam} AND jst.sku_code=s.sku_code
      LEFT JOIN inventory_sku_references ref ON ref.sku_id=s.id
      LEFT JOIN inventory_barcode_status bs
        ON bs.barcode_key=lower(COALESCE(NULLIF(trim(s.barcode),''),trim(s.sku_code)))
      LEFT JOIN inventory_style_status ss ON ss.style_no=trim(pr.style_no)
      WHERE ${conditions.join(" AND ")}
    )
    SELECT sku_id,sku_code,barcode,style_no,article_no,color_name,size_name,
      jst_matched,physical_qty,incoming_qty,return_qty,reserved_qty,virtual_qty
    FROM base
    WHERE ${statusConditions.join(" AND ")}
    LIMIT ${MAX_VIRTUAL_STOCK_ROWS + 1}`,
    ...vals,
  );

  if (skuRows.length > MAX_VIRTUAL_STOCK_ROWS) {
    fail(
      "JST_VIRTUAL_EXPORT_LIMIT",
      `当前筛选条码超过 ${MAX_VIRTUAL_STOCK_ROWS} 条，请先缩小筛选范围后再计算导出`,
      422,
    );
  }

  const targetCodes = skuRows.map((row) => String(row.sku_code));
  const sourcesByTarget = new Map<string, JushuitanSourceEntry[]>();
  if (targetCodes.length > 0) {
    const sourceRows = await rows(
      tx,
      `SELECT source_sku,target_code,COALESCE(style_code,'') AS style_code,
        COALESCE(mapped_code,'') AS mapped_code,COALESCE(color_size,'') AS color_size,
        quantities
       FROM jushuitan_inventory_sources
       WHERE run_id=$1::uuid AND target_code=ANY($2::text[])`,
      activeRunId,
      targetCodes,
    );
    for (const src of sourceRows) {
      const targetCode = String(src.target_code);
      const q = (src.quantities ?? {}) as Record<string, unknown>;
      const entry: JushuitanSourceEntry = {
        sourceSku: String(src.source_sku),
        targetCode,
        styleCode: String(src.style_code ?? ""),
        mappedCode: String(src.mapped_code ?? ""),
        colorSize: String(src.color_size ?? ""),
        physicalQty: toNullableInt(q.physical_qty),
        incomingQty: toNullableInt(q.incoming_qty),
        returnQty: toNullableInt(q.return_qty),
        reservedQty: toNullableInt(q.reserved_qty),
        virtualQty: toNullableInt(q.virtual_qty),
      };
      const list = sourcesByTarget.get(targetCode);
      if (list) list.push(entry);
      else sourcesByTarget.set(targetCode, [entry]);
    }
  }

  const allRows: VirtualStockDatasetRow[] = [];
  for (const row of skuRows) {
    const skuCode = String(row.sku_code);
    const barcode = row.barcode == null ? null : String(row.barcode);
    const styleNo = String(row.style_no ?? "");
    const mergedPhysicalQty = toNullableInt(row.physical_qty);
    const mergedIncomingQty = toNullableInt(row.incoming_qty);
    const mergedReturnQty = toNullableInt(row.return_qty);
    const mergedReservedQty = toNullableInt(row.reserved_qty);
    const mergedVirtualQty = toNullableInt(row.virtual_qty);
    const calc = calculateJushuitanVirtualStock({
      skuCode,
      barcode,
      styleNo,
      threshold: query.threshold,
      merged: {
        matched: Boolean(row.jst_matched),
        physicalQty: mergedPhysicalQty,
        incomingQty: mergedIncomingQty,
        returnQty: mergedReturnQty,
        reservedQty: mergedReservedQty,
        virtualQty: mergedVirtualQty,
      },
      sources: sourcesByTarget.get(skuCode) ?? [],
    });
    allRows.push({
      ...calc,
      skuId: String(row.sku_id),
      skuCode,
      barcode,
      styleNo,
      articleNo: row.article_no == null ? null : String(row.article_no),
      colorName: String(row.color_name ?? ""),
      sizeName: String(row.size_name ?? ""),
      mergedPhysicalQty,
      mergedIncomingQty,
      mergedReturnQty,
      mergedReservedQty,
      mergedVirtualQty,
    });
  }

  // 自然升序排列，便于按款号、货号及商品编码核对
  allRows.sort((a, b) => {
    const styleDiff = naturalCompare(a.styleNo, b.styleNo);
    if (styleDiff !== 0) return styleDiff;
    const articleDiff = naturalCompare(a.articleNo ?? "", b.articleNo ?? "");
    if (articleDiff !== 0) return articleDiff;
    return naturalCompare(a.exportSkuCode, b.exportSkuCode);
  });

  const keyword = (query.keyword ?? "").trim();
  const keywordRows = keyword
    ? allRows.filter((row) => matchesKeyword(row, keyword))
    : allRows;

  const summary: VirtualStockSummary = {
    total: keywordRows.length,
    actionable: 0,
    changed: 0,
    boosted: 0,
    boostToThreshold: 0,
    resetToZero: 0,
    warning: 0,
    keepInitial: 0,
    unavailable: 0,
    usedLegacyFallback: false,
  };
  for (const row of keywordRows) {
    if (row.usedLegacyFallback) summary.usedLegacyFallback = true;
    if (row.changed) summary.changed += 1;
    if (row.status === "BOOST_TO_THRESHOLD") {
      summary.boostToThreshold += 1;
      summary.boosted += 1;
      summary.actionable += 1;
    } else if (row.status === "RESET_TO_ZERO") {
      summary.resetToZero += 1;
      summary.boosted += 1;
      summary.actionable += 1;
    } else if (row.status === "CLEAR_RESERVED_FIRST") {
      summary.warning += 1;
      summary.actionable += 1;
    } else if (row.status === "KEEP_INITIAL") {
      summary.keepInitial += 1;
    } else {
      summary.unavailable += 1;
    }
  }

  const filteredRows = keywordRows.filter((row) =>
    matchesFilter(row, query.filter),
  );

  return {
    snapshot: {
      runId: activeRunId,
      warehouseName: String(externalSource.warehouse_name ?? "序缇杭州总仓"),
      finishedAt: new Date(String(externalSource.finished_at)).toISOString(),
      exportedCount: Number(externalSource.exported_count ?? 0),
      receivedCount: Number(externalSource.received_count ?? 0),
      requestedCount: Number(externalSource.requested_count ?? 0),
    },
    query,
    summary,
    filteredRows,
  };
}

/** 分页预览【聚水潭虚拟库存导出】计算结果与各维度计数。 */
export async function previewJushuitanVirtualStock(
  actor: Actor,
  rawInput: unknown,
) {
  const dataset = await loadVirtualStockDataset(actor, rawInput);
  const { page, pageSize, threshold, filter } = dataset.query;
  const start = (page - 1) * pageSize;
  return {
    snapshot: dataset.snapshot,
    threshold,
    filter,
    summary: dataset.summary,
    total: dataset.filteredRows.length,
    page,
    pageSize,
    data: dataset.filteredRows.slice(start, start + pageSize),
  };
}

/** 生成用于唯品会可售库存同步的【聚水潭虚拟库存导出】双工作表 Excel。 */
export async function exportJushuitanVirtualStockWorkbook(
  actor: Actor,
  rawInput: unknown,
) {
  const dataset = await loadVirtualStockDataset(actor, rawInput);
  const { snapshot, query, summary, filteredRows } = dataset;

  const workbook = new ExcelJS.Workbook();
  workbook.creator = "XUTI 唯品会经营管理系统";
  workbook.created = new Date();

  // Sheet 1：主表（A~B 为正式导入聚水潭字段；C~O 为核验查看字段，导入前务必删除）
  const sheet = workbook.addWorksheet("虚拟库存导出（导入前删核验列）");
  sheet.columns = [
    { header: "商品编码", key: "exportSkuCode", width: 26, style: { numFmt: "@" } },
    {
      header: "虚拟库存数",
      key: "exportVirtualQty",
      width: 15,
      style: { numFmt: "#,##0" },
    },
    {
      header: "初始虚拟库存数",
      key: "initialVirtualQty",
      width: 16,
      style: { numFmt: "#,##0" },
    },
    {
      header: "增补操作后的虚拟库存数",
      key: "adjustedVirtualQty",
      width: 22,
      style: { numFmt: "#,##0" },
    },
    { header: "操作提醒", key: "reminder", width: 46 },
    { header: "计算状态", key: "statusLabel", width: 18 },
    { header: "款号", key: "styleNo", width: 20, style: { numFmt: "@" } },
    { header: "颜色", key: "colorName", width: 12 },
    { header: "尺码", key: "sizeName", width: 10 },
    {
      header: "在仓可用库存（合并）",
      key: "mergedAvailableQty",
      width: 20,
      style: { numFmt: "#,##0" },
    },
    {
      header: "唯品款号实际库存数",
      key: "standardPhysicalQty",
      width: 18,
      style: { numFmt: "#,##0" },
    },
    {
      header: "唯品款号进货仓库存",
      key: "standardIncomingQty",
      width: 18,
      style: { numFmt: "#,##0" },
    },
    {
      header: "唯品款号销退仓库存",
      key: "standardReturnQty",
      width: 18,
      style: { numFmt: "#,##0" },
    },
    {
      header: "唯品款号订单占有数",
      key: "standardReservedQty",
      width: 18,
      style: { numFmt: "#,##0" },
    },
    {
      header: "聚水潭当前虚拟库存数",
      key: "currentVirtualQty",
      width: 20,
      style: { numFmt: "#,##0" },
    },
  ];

  for (const item of filteredRows) {
    const added = sheet.addRow({
      exportSkuCode: item.exportSkuCode,
      exportVirtualQty: item.exportVirtualQty ?? null,
      initialVirtualQty: item.initialVirtualQty ?? null,
      adjustedVirtualQty: item.adjustedVirtualQty ?? null,
      reminder: item.reminder,
      statusLabel: jushuitanVirtualStockStatusLabels[item.status],
      styleNo: item.styleNo,
      colorName: item.colorName,
      sizeName: item.sizeName,
      mergedAvailableQty: item.mergedAvailableQty ?? null,
      standardPhysicalQty: item.standardPhysicalQty ?? null,
      standardIncomingQty: item.standardIncomingQty ?? null,
      standardReturnQty: item.standardReturnQty ?? null,
      standardReservedQty: item.standardReservedQty ?? null,
      currentVirtualQty: item.currentVirtualQty ?? null,
    });
    if (item.status === "CLEAR_RESERVED_FIRST") {
      const reminderCell = added.getCell("reminder");
      reminderCell.fill = {
        type: "pattern",
        pattern: "solid",
        fgColor: { argb: "FFFEE2E2" },
      };
      reminderCell.font = { bold: true, color: { argb: "FF991B1B" } };
      const statusCell = added.getCell("statusLabel");
      statusCell.font = { bold: true, color: { argb: "FFB91C1C" } };
    } else if (
      item.status === "BOOST_TO_THRESHOLD" ||
      item.status === "RESET_TO_ZERO"
    ) {
      const adjustedCell = added.getCell("adjustedVirtualQty");
      adjustedCell.fill = {
        type: "pattern",
        pattern: "solid",
        fgColor: { argb: "FFDBEAFE" },
      };
      adjustedCell.font = { bold: true, color: { argb: "FF1D4ED8" } };
    }
  }

  styleHeaderCells(sheet, 2, "FF9A3412", "FF1E3A5F");
  if (filteredRows.length > 0) {
    sheet.autoFilter = { from: "A1", to: `O${sheet.rowCount}` };
  }

  // Sheet 2：导入前核验说明
  const guideSheet = workbook.addWorksheet("导入前核验说明");
  guideSheet.columns = [
    { header: "核验项目", key: "label", width: 32 },
    { header: "说明 / 数值", key: "value", width: 78 },
  ];
  const shanghaiTime = new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai",
    hour12: false,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).format(new Date(snapshot.finishedAt));

  guideSheet.addRows([
    {
      label: "⚠️ 导入聚水潭前必读提醒",
      value:
        "正式导入聚水潭前，请务必将第 1 张表 C 列起的所有核验列（含「初始虚拟库存数」「增补操作后的虚拟库存数」「操作提醒」等）全部删除，仅保留 A 列「商品编码」与 B 列「虚拟库存数」两列！",
    },
    { label: "数据来源仓库", value: `聚水潭 · ${snapshot.warehouseName}` },
    { label: "快照同步时间（北京时间）", value: shanghaiTime },
    { label: "唯品会库存同步熔断值", value: query.threshold },
    { label: "本次导出视图筛选", value: filterLabels[query.filter] },
    {
      label: "本次导出条码数 / 筛选总条码数",
      value: `${filteredRows.length} / ${summary.total}`,
    },
    { label: "已增补（防熔断）条码数", value: summary.boostToThreshold },
    { label: "已增补（置零）条码数", value: summary.resetToZero },
    {
      label: "需先清零订单占有提醒条码数",
      value: `${summary.warning}（这些行在主表「虚拟库存数」中保留初始值，请先将订单占有数发完清零后再手动设置虚拟库存）`,
    },
    { label: "与当前虚拟库存有变化条码数", value: summary.changed },
    { label: "无法计算／缺唯品款号条码数", value: summary.unavailable },
    {
      label: "初始虚拟库存数公式",
      value:
        "初始虚拟库存数 = 在仓可用库存（合并：唯品款号净可用 + max(0, 标准款号/别名净可用)，标准款号订单占有仅扣减自身库存，最低按 0 计，不倒扣唯品款号库存；已匹配来源中无仓库库存记录的空白数量项自动按 0 参与计算） - 唯品款号实际库存数",
    },
    {
      label: "增补操作规则（严格取唯品款号来源）",
      value: `1）低库存防熔断：若 0 < 初始虚拟库存数 + 唯品款号实际库存数 < 熔断值 ${query.threshold}（如熔断值 2 时初始=1&实际=0 → 2；初始=0&实际=1 → 1），增补为 熔断值 - 唯品款号实际库存数；\n2）负初始虚拟库存：若唯品款号（实际+进货+销退-订单占有）< 熔断值 ${query.threshold}，增补设为 0；若 ≥ 熔断值 ${query.threshold}，不可直接设为 0，保留初始值并提醒先将订单占有数发完清零；\n3）其他条件不做增补，直接按初始虚拟库存数。`,
    },
    ...(summary.usedLegacyFallback
      ? [
          {
            label: "唯品款号识别提示",
            value:
              "当前聚水潭快照同步于本次升级前，部分记录未保存原始款式编码，已按主商品编码/条码兜底识别唯品款号；下次执行「立即同步（本机）」后将直接按款式编码精准识别。",
          },
        ]
      : []),
  ]);
  styleHeaderCells(guideSheet, 2, "FF9A3412", "FF1E3A5F");
  guideSheet.eachRow((row, rowNumber) => {
    if (rowNumber === 1) return;
    row.alignment = { vertical: "middle", wrapText: true };
    if (rowNumber === 2) {
      row.height = 42;
      row.eachCell((cell) => {
        cell.fill = {
          type: "pattern",
          pattern: "solid",
          fgColor: { argb: "FFFEF3C7" },
        };
        cell.font = { bold: true, color: { argb: "FF92400E" }, size: 11 };
      });
    } else {
      row.height = rowNumber === 14 ? 54 : 24;
    }
  });

  const rawBuffer = await workbook.xlsx.writeBuffer();
  const dateTag = new Intl.DateTimeFormat("sv-SE", {
    timeZone: "Asia/Shanghai",
  }).format(new Date(snapshot.finishedAt));

  return {
    buffer: Buffer.from(rawBuffer as ArrayBuffer),
    fileName: `聚水潭虚拟库存导出_熔断${query.threshold}_${dateTag}.xlsx`,
    totalCount: filteredRows.length,
    boostedCount: summary.boosted,
    warningCount: summary.warning,
  };
}
