import { InventorySearch } from "./inventory-search";
import { PermissionAccessNotice } from "./permission-access-notice";
import { InventoryTrend, type InventoryTrendTarget } from "./inventory-trend";
import { CopyableCode, CopyCodeButton } from "./copyable-code";
import { Table, exportTableData } from "./data-table";
import { JushuitanInventory } from "./jushuitan-inventory";
import { JushuitanVirtualStockExport } from "./jushuitan-virtual-stock-export";
import { jushuitanStockFields } from "../../../packages/contracts/src/jushuitan-inventory";
import { InventoryFormulaPanel } from "./inventory-formula-panel";
import type { InventoryCalculationField } from "../../../packages/contracts/src/inventory-formula";
import { InventoryReferenceValue, InventoryEstimateValue } from "./inventory-reference-value";
import { InventoryCalculationPanel, ReplenishmentStatusTag, ReplenishmentValue, replenishmentExportNote, replenishmentStatusText } from "./inventory-replenishment";
import { inventoryReferenceMethodLabels, type InventoryReferenceMethod } from "../../../packages/contracts/src/compass-inventory-reference";
import { InventoryColumnPinning } from "./inventory-column-pinning";
import { InventoryColumnGroups } from "./inventory-column-groups";
import { inventoryTableComponents, inventoryVirtualTableComponents, useInventoryTableHeight } from "./inventory-table-layout";
import { InventoryPlatformSync } from "./inventory-platform-sync";
import { InventorySourceNotice } from "./inventory-source-notice";
import { InventorySummaryInfo } from "./inventory-summary-info";
import { InventoryStatusCards } from "./inventory-status-cards";
import { InventoryListingStatus, InventoryListingTime, inventoryListingLabel, inventoryListingChange, inventoryListingOperation } from "./inventory-listing";
import { InventoryImageCell } from "./inventory-image-cell";
import { InventoryImageImport } from "./inventory-image-import";
import { InventorySkuImport } from "./inventory-sku-import";
import {
  CompassImagePreview,
  type CompassImageTarget,
} from "./compass-product-image";
import { useEffect, useRef, useState, type CSSProperties } from "react";
import type { TableRef } from "antd/es/table";
import { useQuery } from "@tanstack/react-query";
import {
  App,
  Alert,
  Button,
  Card,
  Descriptions,
  Pagination,
  Select,
  Tabs,
  Tag,
  Table as AntTable,
  Tooltip,
  type TableProps,
} from "antd";
import {
  DeleteOutlined,
  ExportOutlined,
  ThunderboltOutlined,
} from "@ant-design/icons";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { api } from "./api";
import { MasterPage } from "./master";
import {
  Header,
  Row,
  Status,
  useCan,
  useList,
  QueryState,
  empty,
  Refresh,
  amount,
  when,
} from "./shared";
import {
  inventoryDimensions,
  inventoryPageSizes,
  inventoryReferencePeriods,
  type InventoryDecisionGate,
  type InventoryDimension,
  type InventoryReferencePeriod,
  type InventoryReportMatch,
  type InventoryBarcodeState,
  type InventoryStyleState,
} from "../../../packages/contracts/src/inventory-summary";
import { VipMonitoringBanner } from "./vip-monitoring-banner";
import { VipStyle360Drawer } from "./vip-style-360-drawer";
import { VipSmartReplenishmentDrawer } from "./vip-smart-replenishment-drawer";
import "./inventory-summary.css";
import "./vip-operations-hub.css";

const decisionGateOptions: { key: InventoryDecisionGate; label: string }[] = [
  { key: "all", label: "全部决策" },
  { key: "actionable", label: "可立即补货" },
  { key: "pending_decision", label: "缺货待确认" },
  { key: "urgent_stock", label: "紧急/断码" },
  { key: "blocked_excluded", label: "屏蔽不补" },
];

function decisionBadgeColor(value?: string) {
  if (value === "允许补货" || value === "继续销售") return "green";
  if (value === "已确认停售") return "red";
  if (value === "不允许补货" || value === "建议停售") return "orange";
  return "default";
}

function formatOperatingDecisionExport(row: Row) {
  const parts: string[] = [];
  if (row.operatingDecision) {
    parts.push(
      [row.operatingDecision.replenishment, row.operatingDecision.sales]
        .filter(Boolean)
        .join(" / "),
    );
    if (row.operatingDecision.backlog) parts.push("压仓库存");
  }
  if (row.activeReplenishment) {
    parts.push(
      row.activeReplenishment.actionType === "ORDERED"
        ? `已下单在途 ${row.activeReplenishment.totalQty} 件`
        : "已暂缓补货",
    );
  }
  return parts.join("；") || "—";
}
export function InventoryDetailsPage() {
  const canRead = useCan("inventory.read");
  return (
    <section aria-label="库存明细">
      {canRead ? (
        <InventoryBalances />
      ) : (
        <PermissionAccessNotice
          title="库存明细"
          description="查看聚水潭杭州总仓库存、在途数量与经营参考。"
          permissionLabel="库存查看权限"
          backTo="/operations?platform=vip"
          backLabel="返回运营中心"
        />
      )}
    </section>
  );
}
function InventoryBalances() {
  const [params, setParams] = useSearchParams();
  const styleNo = params.get("styleNo")?.trim() || "";
  const canEditImages = useCan("inventory.adjust");
  const canCreateProducts = useCan("product.create"), canUpdateProducts = useCan("product.update");
  const canImportSku = canCreateProducts || canUpdateProducts;
  const canDeleteSku = canUpdateProducts;
  const [dimension, setDimension] = useState<InventoryDimension>("sku");
  const [pageSize, setPageSize] = useState(20);
  const { height: tableHeight, surface: tableSurface } = useInventoryTableHeight();
  const virtual = pageSize > 100;
  const tableRef = useRef<TableRef>(null);
  const skuView = dimension === "sku";
  const showSelection = skuView && canDeleteSku;
  const [selectedRowKeys, setSelectedRowKeys] = useState<string[]>([]);
  const [deletingSkus, setDeletingSkus] = useState(false);
  const [reportMatch, setReportMatch] = useState<InventoryReportMatch>("all");
  const [decisionGate, setDecisionGate] = useState<InventoryDecisionGate>("all");
  const [barcodeState, setBarcodeState] = useState<InventoryBarcodeState>();
  const [styleState, setStyleState] = useState<InventoryStyleState>();
  const [referencePeriod, setReferencePeriod] =
    useState<InventoryReferencePeriod>();
  const [imagePreview, setImagePreview] = useState<CompassImageTarget | null>(
    null,
  );
  const { message, modal } = App.useApp();
  const [exporting, setExporting] = useState(false);
  const [search, setSearch] = useState("");
  const [searchCodes, setSearchCodes] = useState<string[]>([]);
  const [trend, setTrend] = useState<InventoryTrendTarget | null>(null);
  const [style360, setStyle360] = useState<string | null>(null);
  const [replenishOpen, setReplenishOpen] = useState(false);
  const q = useList("/inventory/summary", {
    stockSource: "jushuitan",
    dimension,
    ...(barcodeState ? { barcodeState } : {}),
    ...(styleState ? { styleState } : {}),
    ...(decisionGate !== "all" ? { decisionGate } : {}),
    ...(skuView ? { reportMatch, ...(referencePeriod ? { referencePeriod } : {}) } : {}),
    ...(search ? { q: search } : {}),
    ...(searchCodes.length ? { codes: searchCodes } : {}),
    ...(styleNo ? { styleNo } : {}),
  }, pageSize, searchCodes.length ? "POST" : "GET");
  const { setPage } = q;
  useEffect(() => { setPage(1); }, [setPage, styleNo]);
  useEffect(() => {
    setSelectedRowKeys([]);
  }, [dimension, q.page, pageSize, search, searchCodes, styleNo, reportMatch, decisionGate, referencePeriod, barcodeState, styleState]);
  const selectedRows: Row[] = showSelection
    ? (q.items as Row[]).filter((row: Row) => selectedRowKeys.includes(String(row.id)))
    : [];
  const confirmDeleteSkus = () => {
    if (!selectedRows.length || deletingSkus) return;
    const targets = selectedRows.map((row: Row) => ({
      skuId: String(row.skuId ?? row.id),
      label: [row.skuCode || row.styleNo || row.id, [row.colorName, row.sizeName].filter(Boolean).join(" / ")].filter(Boolean).join(" · "),
    }));
    const preview = targets.slice(0, 5).map((item) => item.label).join("、");
    const more = targets.length > 5 ? ` 等 ${targets.length} 条` : "";
    modal.confirm({
      title: `确认删除选中的 ${targets.length} 条 SKU？`,
      content: (
        <div>
          <p style={{ marginBottom: 8 }}>{preview}{more}</p>
          <p style={{ marginBottom: 0, color: "var(--app-secondary)" }}>
            仅支持删除未关联库存流水、非零库存余额、采购单或业务单据的 SKU；删除后不删除商品档案主记录，如需重新维护可使用「导入SKU」。
          </p>
        </div>
      ),
      okText: "确认删除",
      cancelText: "取消",
      okButtonProps: { danger: true },
      onOk: async () => {
        setDeletingSkus(true);
        try {
          const result = await api("/inventory/skus/delete", "POST", {
            skuIds: targets.map((item) => item.skuId),
          });
          setSelectedRowKeys([]);
          message.success(`已删除 ${result.data?.deletedCount ?? targets.length} 条 SKU`);
          await q.refetch();
        } catch (error) {
          message.error((error as Error).message);
        } finally {
          setDeletingSkus(false);
        }
      },
    });
  };
  const clearStyleFilter = () => {
    const next = new URLSearchParams(params);
    next.delete("styleNo");
    setPage(1);
    setParams(next, { replace: true });
  };
  const calculationFields: InventoryCalculationField[] = q.data?.calculationFields ?? [];
  const calculationLabel = (field: InventoryCalculationField) => calculationFields.filter(other => other.name === field.name).length > 1
    ? `${field.name}（${field.ownerName} · ${field.id}）` : field.name;
  const allColumns: NonNullable<TableProps<Row>["columns"]> = [
    {
      title: "图片",
      dataIndex: "mainImageUrl",
      className: "inventory-image-cell",
      render: (_, r) => (
        <InventoryImageCell
          row={r}
          code={[r.articleNo || r.styleNo, dimension === "style" ? "" : r.colorName]
            .filter(Boolean)
            .join(" · ")}
          canEdit={canEditImages}
          onPreview={setImagePreview}
          onChanged={() => void q.refetch()}
        />
      ),
    },
    {
      title: "款号",
      dataIndex: "styleNo",
      render: (v: string) =>
        v ? (
          <CopyableCode value={v} label="款号">
            <Button
              type="link"
              size="small"
              className="vip-style-link-btn"
              title={`查看 ${v} 同款 360° 全景`}
              onClick={() => setStyle360(v)}
            >
              {v}
            </Button>
          </CopyableCode>
        ) : (
          "—"
        ),
    },
    {
      title: "货号",
      dataIndex: "articleNo",
      render: (v, r) =>
        v ? (
          <CopyableCode value={v} label="货号" />
        ) : dimension === "article" ? (
          <>
            未维护货号
            <div className="secondary">
              <CopyableCode value={r.skuCode} label="商品编码" />
            </div>
          </>
        ) : (
          "—"
        ),
    },
    {
      title: "商品编码",
      dataIndex: "skuCode",
      render: (_, r) => (
        <>
          <CopyableCode value={r.skuCode} label="商品编码" />
          {r.barcode && <div className="secondary"><CopyableCode value={r.barcode} label="条码" /></div>}
        </>
      ),
    },
    {
      title: "供应商款式编码",
      dataIndex: "supplierStyleCode",
      render: (v) => <CopyableCode value={v} label="供应商款式编码" />,
    },
    { title: "颜色", dataIndex: "colorName" },
    { title: "尺码", dataIndex: "sizeName" },
    ...calculationFields.map(field => ({
      title: calculationLabel(field), dataIndex: field.key,
      render: (value: number | null) => <Tooltip title={field.formula}><span>{value == null ? skuView ? "无法计算" : "不完整" : value.toLocaleString("zh-CN", { maximumFractionDigits: 4 })}</span></Tooltip>,
    })),
    ...[
      "physicalQty",
      "inTransitQty",
      "transferTransitQty",
      "incomingQty",
      "virtualQty",
      "periodSalesQty",
      "estimatedReturns",
      "dailySales",
    ].map((k, i) => ({
      title: [
        "实际库存数",
        "采购在途数",
        "调拨在途数",
        "进货仓库存",
        "虚拟库存数",
        "期间销量",
        "预估销退数",
        "渠道日销参考",
      ][i],
      dataIndex: k,
      render: (v: number, r: Row) =>
        k === "dailySales" || k === "estimatedReturns" || k === "periodSalesQty" ? (
          <InventoryReferenceValue row={r} field={k} onTrend={k === "periodSalesQty" ? () => setTrend({ row: r, period: effectivePeriod, endDate: referenceWindow?.endDate ?? undefined }) : undefined} />
        ) : (
          (v ?? "暂无数据")
        ),
    })),
      { title: "订单占有数", dataIndex: "reservedQty", render: (v: number|null) => v ?? "暂无数据" },
      { title: "销退仓库存", dataIndex: "returnQty", render: (v: number|null) => v ?? "暂无数据" },
    {
      title: "退货率",
      dataIndex: "returnRate",
      render: (_, r) => <InventoryReferenceValue row={r} field="returnRate" />,
    },
    {
      title: "补货日均",
      dataIndex: "planningDailySales",
      render: (_, row) => <ReplenishmentValue row={row} field="planningDailySales" />,
    },
    {
      title: "可售天数",
      dataIndex: "coverageDays",
      render: (_, row) => <InventoryEstimateValue row={row} field="coverageDays" />,
    },
    {
      title: "补货建议",
      dataIndex: "replenishmentQty",
      render: (_, row) => <InventoryEstimateValue row={row} field="replenishmentQty" />,
    },
    {
      title: "补货状态",
      dataIndex: "replenishmentStatus",
      render: (_, row) => <ReplenishmentStatusTag row={row} />,
    },
    {
      title: "经营决策",
      dataIndex: "operatingDecision",
      render: (_, row) => {
        const dec = row.operatingDecision;
        const order = row.activeReplenishment;
        if (!dec && !order) return "—";
        return (
          <div
            className="vip-cross-cell"
            role="button"
            tabIndex={0}
            style={{ cursor: row.styleNo ? "pointer" : "default" }}
            onClick={() => {
              if (row.styleNo) setStyle360(row.styleNo);
            }}
            onKeyDown={(e) => {
              if ((e.key === "Enter" || e.key === " ") && row.styleNo) {
                e.preventDefault();
                setStyle360(row.styleNo);
              }
            }}
          >
            {dec && (
              <div className="vip-cross-cell-row">
                <Tag
                  color={decisionBadgeColor(dec.replenishment)}
                  style={{ marginInlineEnd: 0 }}
                >
                  {dec.replenishment}
                </Tag>
                {dec.sales && dec.sales !== "继续销售" && (
                  <Tag
                    color={decisionBadgeColor(dec.sales)}
                    style={{ marginInlineEnd: 0 }}
                  >
                    {dec.sales}
                  </Tag>
                )}
              </div>
            )}
            {(order || dec?.backlog) && (
              <div className="vip-cross-cell-row">
                {order?.actionType === "ORDERED" && (
                  <Tag color="blue" style={{ marginInlineEnd: 0 }}>
                    在途 +{order.totalQty}
                  </Tag>
                )}
                {order?.actionType === "DEFERRED" && (
                  <Tag style={{ marginInlineEnd: 0 }}>已暂缓</Tag>
                )}
                {dec?.backlog && (
                  <Tag color="gold" style={{ marginInlineEnd: 0 }}>
                    压仓
                  </Tag>
                )}
              </div>
            )}
          </div>
        );
      },
    },
    { title: "条码状态", dataIndex: "barcodeListingState", render: (_, row) => <InventoryListingStatus row={row} /> },
    { title: "款号状态", dataIndex: "styleListingState", render: (_, row) => <InventoryListingStatus row={row} style /> },
    { title: "状态核验时间", dataIndex: "listingCheckedAt", render: (_, row) => <InventoryListingTime row={row} checked /> },
    { title: "最后上下架时间", dataIndex: "lastListingChangeAt", render: (_, row) => <InventoryListingTime row={row} /> },
    { title: "最后上下架操作", dataIndex: "lastListingChangeType", render: (_, row) => inventoryListingOperation(row) },
  ];
  const skuOnly = new Set([
    "skuCode",
    "sizeName",
    "periodSalesQty",
    "estimatedReturns",
    "dailySales",
    "returnRate",
    "coverageDays",
    "replenishmentQty",
    "planningDailySales",
    "replenishmentStatus",
    "barcodeListingState",
  ]);
  const columns = allColumns.filter((column) => {
    const key =
      "dataIndex" in column ? String(column.dataIndex) : String(column.key);
    if (!skuView && skuOnly.has(key)) return false;
    return dimension !== "style" || !["articleNo", "colorName"].includes(key);
  });
  const count = (value: unknown) => Number(value).toLocaleString("zh-CN");
  const totalValue = (column: (typeof columns)[number], totals: Row) => {
    const key =
      "dataIndex" in column ? String(column.dataIndex) : String(column.key);
    if (key === "mainImageUrl")
      return <span title="当前筛选范围内全部库存，包含所有分页">总计</span>;
    if (
      ([...calculationFields.map(field => field.key), ...jushuitanStockFields] as string[]).includes(key)
    )
      return totals[key] == null ? "不完整" : Number(totals[key]).toLocaleString("zh-CN", { maximumFractionDigits: 4 });
    return (skuOnly.has(key) && key !== "skuCode" && key !== "sizeName") || ["operatingDecision", "styleListingState", "listingCheckedAt", "lastListingChangeAt", "lastListingChangeType"].includes(key)
      ? "—"
      : null;
  };
  const referenceWindow = q.data?.reportCoverage?.window;
  const effectivePeriod: InventoryReferencePeriod = referencePeriod ?? referenceWindow?.period ?? "30d";
  const methodLabel = (method?: InventoryReferenceMethod) => inventoryReferenceMethodLabels[method ?? "median"];
  const periodLabel = inventoryReferencePeriods.find(
    (item) => item.value === effectivePeriod,
  )!.label;
  const exportReference = (row?: Row) => ({
    referencePeriodLabel: periodLabel,
    referenceStartDate: referenceWindow?.startDate ?? null,
    referenceEndDate: referenceWindow?.endDate ?? null,
    referenceCoveredDays: referenceWindow?.coveredDays ?? 0,
    referenceExpectedDays: referenceWindow?.days ?? null,
    referenceCalculation: row
      ? [
          `期间销量：${row.channelReference?.salesQty != null ? "所选期间已记录销量合计" : "暂无数据"}`,
          ...(
          [
            ["dailySales", "日销"],
            ["returnRate", "退货率"],
            ["estimatedReturns", "预估销退"],
          ] as const
        )
          .map(
            ([key, label]) =>
              `${label}：${row.channelReference?.[key]?.value != null ? (key === "estimatedReturns" ? `期间销量×退货率${methodLabel(row.channelReference.returnRate?.method)}` : `罗盘${methodLabel(row.channelReference[key].method)}`) : row[key] != null ? "人工参考" : "暂无数据"}`,
          ),
          replenishmentExportNote(row) || "补货数据尚未加载",
        ].join("；")
      : "库存总计；经营参考不汇总",
  });
  const summaryInfo = (
    <>
      <div className="inventory-report-coverage secondary">
        {`库存来源：聚水潭 · ${q.data?.stockSourceInfo?.warehouseName ?? "序缇杭州总仓"}。未匹配编码或字段显示暂无数据，汇总含缺失值时显示不完整。在仓总库存按当前账号公式计算；补货建议以在仓总库存为可用库存，采购在途、调拨在途和进货仓没有预计可售日，不抵扣、仅提示核对。`}
      </div>
      {skuView && q.data?.reportCoverage && (
        <div className="inventory-report-coverage secondary" role="status">
          {referenceWindow?.endDate ? (
            <>
              罗盘匹配 {count(q.data.reportCoverage.matched)} /{" "}
              {count(q.data.reportCoverage.total)} · {periodLabel} ·{" "}
              {referenceWindow.startDate ?? "—"} —{" "}
              {referenceWindow.endDate ?? "—"} · 报表覆盖{" "}
              {referenceWindow.coveredDays} / {referenceWindow.days} 天 · 日销
              {methodLabel(
                q.data.replenishmentPolicy?.policy.dailySalesMethod ??
                  referenceWindow.method,
              )}{" "}
              · 退货率
              {methodLabel(q.data.replenishmentPolicy?.policy.returnRateMethod)}
              {!referenceWindow.complete && (
                <span className="inventory-reference-incomplete">
                  {" "}
                  · 历史覆盖不足，缺{" "}
                  {Math.max(
                    0,
                    referenceWindow.days - referenceWindow.coveredDays,
                  )}{" "}
                  天
                </span>
              )}
            </>
          ) : q.data.reportCoverage.source ? (
            `罗盘匹配 ${count(q.data.reportCoverage.matched)} / ${count(q.data.reportCoverage.total)} · ${q.data.reportCoverage.source.startDate} — ${q.data.reportCoverage.source.endDate}`
          ) : (
            "尚未导入完整的条码报表"
          )}
        </div>
      )}

    </>
  );
  return (
    <>
      <InventoryColumnGroups source="jushuitan" dimension={dimension} columns={columns}>
      {({ manager, tabs, groupKeys, visit }) => <Card className="inventory-details-card">
        <InventoryStatusCards
          counts={q.error ? undefined : q.data?.listingCounts}
          barcodeState={barcodeState}
          styleState={styleState}
          loading={q.isFetching}
          onBarcodeChange={(value) => { setBarcodeState(value); q.setPage(1); }}
          onStyleChange={(value) => { setStyleState(value); q.setPage(1); }}
        />
        <VipMonitoringBanner compact />
        <InventorySearch codes={searchCodes} onSearch={(value, codes) => { setSearch(value); setSearchCodes(codes); q.setPage(1); }} />
        <div className="table-toolbar inventory-toolbar">
          <JushuitanInventory onView={()=>{q.setPage(1);void q.refetch();}} />
          <InventoryPlatformSync />
          {canEditImages && <InventoryImageImport onDone={() => void q.refetch()} />}
          {styleNo && (
            <Tag closable={{ "aria-label": "清除款号筛选" }} onClose={clearStyleFilter}>
              款号 <CopyableCode value={styleNo} label="款号" />
            </Tag>
          )}
          <Select<InventoryDimension>
            aria-label="库存汇总维度"
            size="small"
            popupMatchSelectWidth={false}
            style={{ width: 132 }}
            value={dimension}
            options={inventoryDimensions.map(({ key, label }) => ({ value: key, label }))}
            onChange={(value) => {
              setDimension(value);
              q.setPage(1);
            }}
          />
          {skuView && (
            <Select<InventoryReferencePeriod>
              aria-label="经营参考周期"
              size="small"
              popupMatchSelectWidth={false}
              style={{ width: 78 }}
              value={effectivePeriod}
              options={[...inventoryReferencePeriods]}
              onChange={(value) => {
                setReferencePeriod(value);
                q.setPage(1);
              }}
            />
          )}
          {skuView && (
            <Select<InventoryReportMatch>
              aria-label="筛选罗盘匹配情况"
              size="small"
              popupMatchSelectWidth={false}
              style={{ width: 154 }}
              value={reportMatch}
              options={[
                { value: "all", label: "全部商品 · 已匹配优先" },
                { value: "matched", label: "仅看罗盘已匹配" },
                { value: "unmatched", label: "仅看未匹配报表" },
              ]}
              onChange={(v) => {
                setReportMatch(v);
                q.setPage(1);
              }}
            />
          )}
          <InventorySummaryInfo key={dimension}>{summaryInfo}</InventorySummaryInfo>
          <span className="inventory-toolbar-divider" aria-hidden="true" />
          {manager}
          {skuView && (
            <InventoryCalculationPanel
              referencePeriod={effectivePeriod}
              onSaved={(period) => { setReferencePeriod(period); q.setPage(1); }}
            />
          )}
          <InventoryFormulaPanel records={q.items} skuView={skuView} />
          {canImportSku && <InventorySkuImport onDone={() => void q.refetch()} />}
          {showSelection && (
            <Button
              danger
              icon={<DeleteOutlined />}
              disabled={!selectedRows.length || deletingSkus || q.isFetching}
              loading={deletingSkus}
              onClick={confirmDeleteSkus}
            >
              删除{selectedRows.length ? ` (${selectedRows.length})` : ""}
            </Button>
          )}
          <JushuitanVirtualStockExport
            dimension={dimension}
            search={search}
            searchCodes={searchCodes}
            styleNo={styleNo}
            barcodeState={barcodeState}
            styleState={styleState}
            reportMatch={reportMatch}
            referencePeriod={effectivePeriod}
            decisionGate={decisionGate}
            selectedSkuIds={selectedRows.map((r: Row) => String(r.skuId ?? r.id))}
            disabled={!q.data?.stockSourceInfo || !!q.error}
          />
          <Button
            aria-label="导出"
            icon={<ExportOutlined />}
            disabled={!q.items.length || q.isFetching || !!q.error}
            loading={exporting}
            onClick={async () => {
              setExporting(true);
              try {
                const exportColumns = [
                  ...columns,
                  ...(skuView
                    ? [{ title: "条码", dataIndex: "barcode" }]
                    : []),
                ];
                const keys = exportColumns.flatMap((c) =>
                  "dataIndex" in c && typeof c.dataIndex === "string"
                    ? [c.dataIndex]
                    : [],
                );
                if (skuView)
                  exportColumns.push(
                    {
                      title: "经营参考周期",
                      dataIndex: "referencePeriodLabel",
                    },
                    {
                      title: "经营参考起始日期",
                      dataIndex: "referenceStartDate",
                    },
                    {
                      title: "经营参考截止日期",
                      dataIndex: "referenceEndDate",
                    },
                    {
                      title: "报表覆盖天数",
                      dataIndex: "referenceCoveredDays",
                    },
                    {
                      title: "应覆盖天数",
                      dataIndex: "referenceExpectedDays",
                    },
                    {
                      title: "参考数据口径",
                      dataIndex: "referenceCalculation",
                    },
                  );
                const exportRow = (row: Row, total = false) => ({
                  stockSourceNote: `聚水潭 · ${q.data?.stockSourceInfo?.warehouseName} · 同步 ${when(q.data?.stockSourceInfo?.finishedAt)}；空白库存表示未匹配或原表未提供数量；补货按在仓总库存估算`,
                  calculationNote: calculationFields.length ? `${calculationFields.map(field => `${calculationLabel(field)}：${field.formula}`).join("；")}；逐商品计算并保留4位小数后汇总，缺失值和除零不补0` : "未显示计算字段",
                  ...Object.fromEntries(
                    keys.map((key) => [
                      key,
                      ["barcodeListingState", "styleListingState"].includes(key)
                        ? total ? "—" : inventoryListingLabel(row[key])
                        : key === "mainImageUrl" && typeof row[key] === "string" && row[key].startsWith("/")
                        ? new URL(row[key], window.location.origin).href
                        : key === "listingCheckedAt" ? when(row[key])
                        : key === "lastListingChangeAt" ? inventoryListingChange(row)
                        : key === "lastListingChangeType" ? inventoryListingOperation(row)
                        : key === "replenishmentStatus"
                        ? total ? "—" : replenishmentStatusText(row)
                        : key === "operatingDecision"
                        ? total ? "—" : formatOperatingDecisionExport(row)
                        : key === "periodSalesQty"
                        ? total ? "—" : (row.channelReference?.salesQty ?? null)
                        : key === "articleNo" &&
                      dimension === "article" &&
                      !row[key] &&
                      row.skuCode
                        ? `未维护货号（${row.skuCode}）`
                        : key === "returnRate" && row[key] != null
                          ? Number((Number(row[key]) * 100).toFixed(4))
                          : (row[key] ?? null),
                    ]),
                  ),
                  ...(skuView
                    ? exportReference(total ? undefined : row)
                    : {}),
                  listingScopeNote: [total ? "平台状态不汇总" : skuView
                    ? "条码状态与时间按款号及完整条码匹配；款号状态汇总平台全部已采集条码"
                    : "款号状态汇总平台全部已采集条码；核验时间取最早，最后上下架时间取最近已知值",
                    ...(barcodeState ? [`条码状态筛选：${inventoryListingLabel(barcodeState)}；库存只汇总符合条件的条码`] : []),
                    ...(styleState ? [`款号状态筛选：${inventoryListingLabel(styleState)}`] : []),
                  ].join("；"),
                });
                exportColumns.push({ title: "平台状态口径", dataIndex: "listingScopeNote" });
                exportColumns.push({ title: "库存来源", dataIndex: "stockSourceNote" });
                if (calculationFields.length) exportColumns.push({ title: "计算字段口径", dataIndex: "calculationNote" });
                await exportTableData({
                  dataSource: [
                    exportRow(
                      {
                        styleNo: "总计（全部筛选结果）",
                        ...q.data!.totals,
                      },
                      true,
                    ),
                    ...q.items.map((row: Row) => exportRow(row)),
                  ],
                  columns: exportColumns,
                });
              } catch (error) {
                message.error((error as Error).message);
              } finally {
                setExporting(false);
              }
            }}
          >
            导出
          </Button>
          <Refresh onClick={() => q.refetch()} />
        </div>
        <QueryState error={q.error} reload={() => q.refetch()} />
        <InventorySourceNotice source={q.data?.stockSourceInfo} />
        <div className="inventory-view-toolbar">
          {tabs}
          <div className="inventory-gate-strip" style={{ marginBottom: 0 }} role="group" aria-label="决策与补货门控筛选">
            {decisionGateOptions.map((option) => (
              <button
                key={option.key}
                type="button"
                className="inventory-gate-pill"
                aria-pressed={decisionGate === option.key}
                onClick={() => {
                  setDecisionGate(option.key);
                  q.setPage(1);
                }}
              >
                {option.label}
              </button>
            ))}
            <Button
              size="small"
              type="link"
              className="inventory-replenish-entry-btn"
              icon={<ThunderboltOutlined />}
              onClick={() => setReplenishOpen(true)}
            >
              智能补货工作台
            </Button>
          </div>
        </div>
        <InventoryColumnPinning dimension={dimension} columns={columns} groupKeys={groupKeys} groupVisit={visit} tableRef={tableRef}>
          {(displayedColumns) => {
            const hasFixedLeft = displayedColumns.some((column) => column.fixed === "left");
            return (
            <div ref={tableSurface} className="inventory-summary-table" style={{ "--inventory-table-height": `${tableHeight}px` } as CSSProperties}>
            {/* Match the virtual list's row estimate to the fixed CSS height so
                dragging straight to the bottom reaches the last record. */}
            <Table<Row>
              tableRef={tableRef}
              key={JSON.stringify([q.page, pageSize, dimension, search, reportMatch, decisionGate, referencePeriod, barcodeState, styleState])}
              {...(virtual ? { virtual: true, listItemHeight: 84 } : {})}
              components={virtual ? inventoryVirtualTableComponents : inventoryTableComponents}
              tableLayout="fixed"
              showExport={false}
              rowKey="id"
              rowSelection={showSelection ? {
                columnWidth: 48,
                fixed: hasFixedLeft ? "left" : undefined,
                selectedRowKeys,
                onChange: (keys) => setSelectedRowKeys(keys.map(String)),
                getCheckboxProps: (record) => ({
                  "aria-label": `选择 ${record.skuCode || record.styleNo || record.id}`,
                  disabled: deletingSkus,
                }),
              } : undefined}
              loading={q.isLoading}
              locale={empty}
              dataSource={q.items}
              scroll={{
                x: displayedColumns.reduce(
                  (width, column) => width + Number(column.width),
                  0,
                ) + (showSelection ? 48 : 0),
                y: tableHeight,
              }}
              columns={displayedColumns}
              summary={() =>
                q.data?.totals ? (
                  <AntTable.Summary fixed="top">
                    <AntTable.Summary.Row
                      className="inventory-total-row"
                      aria-label="当前筛选库存总计"
                    >
                      {showSelection && <AntTable.Summary.Cell index={0} />}
                      {displayedColumns.map((column, index) => (
                        <AntTable.Summary.Cell key={column.key} index={showSelection ? index + 1 : index}>
                          {totalValue(column, q.data!.totals)}
                        </AntTable.Summary.Cell>
                      ))}
                    </AntTable.Summary.Row>
                  </AntTable.Summary>
                ) : null
              }
              pagination={false}
            />
            <div className="inventory-footer-bar">
              <div className="inventory-footer-meta">
                {selectedRows.length > 0 && (
                  <span className="inventory-footer-chip is-selected">
                    已选 <strong>{selectedRows.length}</strong> 项
                  </span>
                )}
                <span className="inventory-footer-chip">
                  维度：
                  {inventoryDimensions.find((d) => d.key === dimension)?.label ||
                    dimension}
                </span>
                {q.data?.stockSourceInfo?.warehouseName && (
                  <span className="inventory-footer-chip is-live">
                    <span className="inventory-footer-dot" aria-hidden="true" />
                    {q.data.stockSourceInfo.warehouseName}
                  </span>
                )}
                {skuView && q.data?.reportCoverage?.source && (
                  <span className="inventory-footer-chip inventory-footer-chip-optional">
                    罗盘已匹配 {count(q.data.reportCoverage.matched)} /{" "}
                    {count(q.data.reportCoverage.total)}
                  </span>
                )}
              </div>
              <Pagination
                className="inventory-pagination"
                current={q.page}
                total={q.total}
                pageSize={pageSize}
                pageSizeOptions={inventoryPageSizes}
                showSizeChanger={{ "aria-label": "每页条数" }}
                showTotal={(total) => !q.data ? q.isFetching ? "加载中…" : "尚未加载" : `共 ${total} 条`}
                onChange={(nextPage, nextPageSize) => {
                  if (nextPageSize !== pageSize) {
                    setPageSize(nextPageSize);
                    q.setPage(1);
                  } else q.setPage(nextPage);
                }}
              />
            </div>
            </div>
            );
          }}
        </InventoryColumnPinning>
      </Card>}
      </InventoryColumnGroups>
      <CompassImagePreview
        target={imagePreview}
        onClose={() => setImagePreview(null)}
      />
      {trend && <InventoryTrend target={trend} fields={calculationFields} onClose={() => setTrend(null)} />}
      <VipStyle360Drawer
        styleNo={style360}
        onClose={() => setStyle360(null)}
      />
      <VipSmartReplenishmentDrawer
        open={replenishOpen}
        onClose={() => setReplenishOpen(false)}
        onOpenStyle360={(no) => setStyle360(no)}
      />
    </>
  );
}
export function ProductDetail() {
  const [activeTab, setActiveTab] = useState("overview");
  const canInventory = useCan("inventory.read"),
    canVip = useCan("vip.settings"),
    canAudit = useCan("audit.read");
  const { id } = useParams(),
    q = useQuery({
      queryKey: ["product", id],
      queryFn: () => api("/products/" + id),
    });
  if (!q.data) return <QueryState error={q.error} reload={() => q.refetch()} />;
  const p = q.data.data;
  return (
    <>
      <Header title={p.name} subtitle={"款号 " + p.styleNo} subtitleExtra={<CopyCodeButton value={p.styleNo} label="款号" />} />
      <Card>
        <Tabs
          activeKey={activeTab}
          onChange={setActiveTab}
          items={[
            {
              key: "overview",
              label: "基本资料",
              children: (
                <Descriptions
                  items={[
                    { label: "款号", children: <CopyableCode value={p.styleNo} label="款号" /> },
                    { label: "状态", children: <Status value={p.status} /> },
                    { label: "吊牌价", children: amount(p.tagPrice) },
                    {
                      label: "年份 / 季节",
                      children:
                        [p.year, p.season].filter(Boolean).join(" / ") || "—",
                    },
                    { label: "备注", children: p.remark || "—" },
                  ]}
                />
              ),
            },
            {
              key: "skus",
              label: "SKU",
              children: (
                <MasterPage
                  resource="skus"
                  filter={{ productId: id }}
                  searchActive={activeTab === "skus"}
                />
              ),
            },
            {
              key: "integration",
              label: "唯品会信息",
              children: (
                <Alert
                  type="info"
                  title="唯品会平台资料由接入服务独立同步"
                  description={canVip ? <Link to="/operations/vip/integration">查看唯品会接入</Link> : "可在唯品会库存明细中查看已匹配的商品状态。"}
                />
              ),
            },
            ...(canInventory
              ? [
                  {
                    key: "inventory",
                    label: "库存",
                    children: (
                      <ProductRelated
                        path={"/inventory?productId=" + id}
                        kind="inventory"
                      />
                    ),
                  },
                ]
              : []),
            ...(canAudit
              ? [
                  {
                    key: "audit",
                    label: "操作日志",
                    children: (
                      <ProductRelated
                        path={"/audit-logs?entityType=products&entityId=" + id}
                        kind="audit"
                      />
                    ),
                  },
                ]
              : []),
          ]}
        />
      </Card>
    </>
  );
}
function ProductRelated({ path, kind }: { path: string; kind: string }) {
  const [page, setPage] = useState(1);
  const q = useQuery({
    queryKey: [path, page],
    queryFn: () => api(path + "&page=" + page + "&pageSize=20"),
  });
  const columns =
    kind === "inventory"
      ? [
          { title: "SKU", dataIndex: "skuCode" },
          { title: "仓库", dataIndex: "warehouseName" },
          { title: "实际", dataIndex: "physicalQty" },
          { title: "可售", dataIndex: "availableQty" },
          { title: "在途", dataIndex: "inTransitQty" },
        ]
      : [
            { title: "时间", dataIndex: "occurredAt", render: when },
            { title: "操作者", dataIndex: "actorLabel" },
            { title: "操作", dataIndex: "action" },
          ];
  return (
    <>
      <QueryState error={q.error} reload={() => q.refetch()} />
      <Table<Row>
        rowKey="id"
        loading={q.isLoading}
        dataSource={q.data?.data || []}
        columns={columns}
        pagination={{
          current: page,
          pageSize: 20,
          total: q.data?.total || 0,
          onChange: setPage,
          showSizeChanger: false,
        }}
        expandable={
          kind === "audit"
            ? {
                expandedRowRender: (r) => (
                  <pre>
                    {JSON.stringify(
                      { before: r.beforeData, after: r.afterData },
                      null,
                      2,
                    )}
                  </pre>
                ),
              }
            : undefined
        }
      />
    </>
  );
}
