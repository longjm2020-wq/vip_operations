import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Alert,
  App,
  Button,
  Drawer,
  Input,
  InputNumber,
  Segmented,
  Space,
  Table,
  Tag,
  Tooltip,
  Typography,
} from "antd";
import {
  CloudDownloadOutlined,
  DownloadOutlined,
  ExclamationCircleOutlined,
  ReloadOutlined,
  WarningOutlined,
} from "@ant-design/icons";
import { api, csrf } from "./api";
import { CopyableCode } from "./copyable-code";
import { when } from "./shared";
import {
  JUSHUITAN_VIRTUAL_STOCK_DEFAULT_THRESHOLD,
  jushuitanVirtualStockStatusLabels,
  unwrapJushuitanVirtualStockPreviewResponse,
  type JushuitanVirtualStockFilter,
  type JushuitanVirtualStockStatus,
} from "../../../packages/contracts/src/jushuitan-virtual-stock";
import type {
  InventoryBarcodeState,
  InventoryDecisionGate,
  InventoryDimension,
  InventoryReferencePeriod,
  InventoryReportMatch,
  InventoryStyleState,
} from "../../../packages/contracts/src/inventory-summary";

type VirtualStockRow = {
  skuId: string;
  skuCode: string;
  exportSkuCode: string;
  barcode: string | null;
  styleNo: string;
  articleNo: string | null;
  colorName: string;
  sizeName: string;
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
  usedLegacyFallback: boolean;
};

type VirtualStockPreviewResponse = {
  snapshot: {
    runId: string;
    warehouseName: string;
    finishedAt: string;
    exportedCount: number;
    receivedCount: number;
    requestedCount: number;
  };
  threshold: number;
  filter: JushuitanVirtualStockFilter;
  summary: {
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
  total: number;
  page: number;
  pageSize: number;
  data: VirtualStockRow[];
};

type Props = {
  dimension: InventoryDimension;
  search: string;
  searchCodes: string[];
  styleNo: string;
  barcodeState?: InventoryBarcodeState;
  styleState?: InventoryStyleState;
  reportMatch: InventoryReportMatch;
  referencePeriod: InventoryReferencePeriod;
  decisionGate: InventoryDecisionGate;
  selectedSkuIds: string[];
  disabled?: boolean;
};

function statusTagColor(status: JushuitanVirtualStockStatus) {
  if (status === "BOOST_TO_THRESHOLD") return "blue";
  if (status === "RESET_TO_ZERO") return "cyan";
  if (status === "CLEAR_RESERVED_FIRST") return "error";
  if (status === "KEEP_INITIAL") return "default";
  return "warning";
}

function displayQty(value: number | null | undefined, emptyText = "—") {
  return value == null ? emptyText : value.toLocaleString("zh-CN");
}

/**
 * 【聚水潭虚拟库存导出】抽屉工作台：
 * 按「合并在仓可用库存 - 唯品款号实际库存」计算初始虚拟库存，并依据唯品会熔断值执行防熔断增补与负库存提醒，
 * 支持核验预览与双工作表 Excel 导出（明确提醒导入聚水潭前删除核验列）。
 */
export function JushuitanVirtualStockExport(props: Props) {
  const { message } = App.useApp();
  const [open, setOpen] = useState(false);
  const [threshold, setThreshold] = useState<number>(
    JUSHUITAN_VIRTUAL_STOCK_DEFAULT_THRESHOLD,
  );
  const [filter, setFilter] = useState<JushuitanVirtualStockFilter>("all");
  const [keyword, setKeyword] = useState("");
  const [appliedKeyword, setAppliedKeyword] = useState("");
  const [scope, setScope] = useState<"all" | "selected">("all");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(50);
  const [loading, setLoading] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState("");
  const [preview, setPreview] = useState<VirtualStockPreviewResponse | null>(
    null,
  );

  // 稳定化已勾选 SKU 列表引用，避免父表格重渲染触发不必要的预览重拉
  const selectedSkuKey = props.selectedSkuIds.join(",");
  const stableSelectedSkuIds = useMemo(
    () => (selectedSkuKey ? selectedSkuKey.split(",") : []),
    [selectedSkuKey],
  );
  const effectiveSelected =
    scope === "selected" && stableSelectedSkuIds.length > 0
      ? stableSelectedSkuIds
      : undefined;

  const buildPayload = useCallback(
    (overrides?: { page?: number; pageSize?: number }) => ({
      threshold,
      filter,
      ...(appliedKeyword ? { keyword: appliedKeyword } : {}),
      ...(effectiveSelected ? { skuIds: effectiveSelected } : {}),
      ...(props.search ? { q: props.search } : {}),
      ...(props.styleNo ? { styleNo: props.styleNo } : {}),
      ...(props.searchCodes.length ? { codes: props.searchCodes } : {}),
      ...(props.barcodeState ? { barcodeState: props.barcodeState } : {}),
      ...(props.styleState ? { styleState: props.styleState } : {}),
      ...(props.dimension === "sku"
        ? {
            reportMatch: props.reportMatch,
            referencePeriod: props.referencePeriod,
          }
        : {}),
      ...(props.decisionGate !== "all"
        ? { decisionGate: props.decisionGate }
        : {}),
      page: overrides?.page ?? page,
      pageSize: overrides?.pageSize ?? pageSize,
    }),
    [
      threshold,
      filter,
      appliedKeyword,
      effectiveSelected,
      props.search,
      props.styleNo,
      props.searchCodes,
      props.barcodeState,
      props.styleState,
      props.dimension,
      props.reportMatch,
      props.referencePeriod,
      props.decisionGate,
      page,
      pageSize,
    ],
  );

  const loadPreview = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const response = await api(
        "/inventory/jushuitan/virtual-stock/preview",
        "POST",
        buildPayload(),
      );
      setPreview(
        unwrapJushuitanVirtualStockPreviewResponse<VirtualStockPreviewResponse>(
          response,
        ),
      );
    } catch (err) {
      setError((err as Error).message || "计算虚拟库存导出预览失败");
    } finally {
      setLoading(false);
    }
  }, [buildPayload]);

  useEffect(() => {
    if (!open) return;
    void loadPreview();
  }, [open, loadPreview]);

  useEffect(() => {
    if (scope === "selected" && props.selectedSkuIds.length === 0) {
      setScope("all");
    }
  }, [scope, props.selectedSkuIds.length]);

  const handleExport = async () => {
    setExporting(true);
    try {
      const response = await fetch(
        "/api/v1/inventory/jushuitan/virtual-stock/export",
        {
          method: "POST",
          credentials: "include",
          headers: {
            "Content-Type": "application/json",
            "X-CSRF-Token": csrf,
            "Idempotency-Key": crypto.randomUUID(),
          },
          body: JSON.stringify(buildPayload({ page: 1, pageSize: 200 })),
        },
      );
      const contentType = response.headers.get("content-type") || "";
      if (
        !response.ok ||
        !contentType.includes(
          "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        )
      ) {
        const errBody = await response.json().catch(() => null);
        throw new Error(errBody?.error?.message || "导出虚拟库存 Excel 失败");
      }
      const blob = await response.blob();
      const disposition = response.headers.get("content-disposition") || "";
      const utf8Match = disposition.match(/filename\*=UTF-8''([^;]+)/i);
      const fileName = utf8Match
        ? decodeURIComponent(utf8Match[1])
        : `聚水潭虚拟库存导出_熔断${threshold}.xlsx`;
      const blobUrl = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = blobUrl;
      link.download = fileName;
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(blobUrl), 10000);
      const totalCount = Number(response.headers.get("x-total-count") ?? 0);
      const boostedCount = Number(response.headers.get("x-boosted-count") ?? 0);
      const warningCount = Number(response.headers.get("x-warning-count") ?? 0);
      message.success(
        `已导出 ${totalCount} 条（增补 ${boostedCount} 条${warningCount > 0 ? `，需先清零订单占有提醒 ${warningCount} 条` : ""}）。正式导入聚水潭前，请删除「初始虚拟库存数」「增补操作后的虚拟库存数」等核验列！`,
        8,
      );
    } catch (err) {
      message.error((err as Error).message || "导出虚拟库存 Excel 失败");
    } finally {
      setExporting(false);
    }
  };

  const summary = preview?.summary;
  const filterOptions = useMemo(
    () => [
      {
        key: "all" as const,
        label: `全部 (${summary?.total ?? 0})`,
      },
      {
        key: "actionable" as const,
        label: `需增补／有提醒 (${summary?.actionable ?? 0})`,
      },
      {
        key: "changed" as const,
        label: `有变化 (${summary?.changed ?? 0})`,
      },
      {
        key: "boosted" as const,
        label: `已增补 (${summary?.boosted ?? 0})`,
      },
      {
        key: "warning" as const,
        label: `需先清零占有 (${summary?.warning ?? 0})`,
      },
    ],
    [summary],
  );

  const columns = useMemo(
    () => [
      {
        title: "商品编码（导出）",
        dataIndex: "exportSkuCode",
        width: 190,
        fixed: "left" as const,
        render: (val: string, row: VirtualStockRow) => (
          <div className="virtual-stock-sku-cell">
            <CopyableCode value={val} label="商品编码" />
            {row.barcode && row.barcode !== val && (
              <div className="secondary" style={{ fontSize: 11 }}>
                条码 <CopyableCode value={row.barcode} label="条码" />
              </div>
            )}
          </div>
        ),
      },
      {
        title: "款号 / 规格",
        width: 145,
        render: (_: unknown, row: VirtualStockRow) => (
          <div style={{ lineHeight: 1.45 }}>
            <div>
              <CopyableCode value={row.styleNo} label="款号" />
            </div>
            <div className="secondary" style={{ fontSize: 11 }}>
              {[row.colorName, row.sizeName].filter(Boolean).join(" / ") || "—"}
            </div>
          </div>
        ),
      },
      {
        title: (
          <Tooltip title="唯品款号净可用 + max(0, 标准款号／别名净可用)；标准款号（如 XFW19-31391L）的订单占有仅扣减自身库存，最低按 0 计，不倒扣唯品款号（如 XFW19X31391L）库存；已匹配来源中无库存记录的空白数量项自动按 0 计">
            <span>在仓可用（合并）</span>
          </Tooltip>
        ),
        dataIndex: "mergedAvailableQty",
        width: 120,
        align: "right" as const,
        render: (v: number | null) => displayQty(v, "暂无数据"),
      },
      {
        title: (
          <Tooltip title="仅取聚水潭唯品款号（如 XFW19X31391L）来源的实际库存数">
            <span>唯品实际库存</span>
          </Tooltip>
        ),
        dataIndex: "standardPhysicalQty",
        width: 105,
        align: "right" as const,
        render: (v: number | null) => displayQty(v, "暂无数据"),
      },
      {
        title: (
          <Tooltip title="仅取聚水潭唯品款号（如 XFW19X31391L）来源的 进货仓 / 销退仓 / 订单占有">
            <span>唯品 进/退/占</span>
          </Tooltip>
        ),
        width: 125,
        align: "center" as const,
        render: (_: unknown, row: VirtualStockRow) => (
          <span className="secondary" style={{ fontSize: 12 }}>
            {displayQty(row.standardIncomingQty)} /{" "}
            {displayQty(row.standardReturnQty)} /{" "}
            <strong
              style={{
                color:
                  row.status === "CLEAR_RESERVED_FIRST"
                    ? "var(--app-danger)"
                    : "inherit",
              }}
            >
              {displayQty(row.standardReservedQty)}
            </strong>
          </span>
        ),
      },
      {
        title: "当前虚拟库存",
        dataIndex: "currentVirtualQty",
        width: 105,
        align: "right" as const,
        render: (v: number | null) => displayQty(v, "空"),
      },
      {
        title: (
          <Tooltip title="在仓可用库存（合并） - 唯品款号实际库存数。此列仅用于核验，导入聚水潭前请删除">
            <span>初始虚拟库存数</span>
          </Tooltip>
        ),
        dataIndex: "initialVirtualQty",
        width: 118,
        align: "right" as const,
        render: (v: number | null) => (
          <span style={{ color: v != null && v < 0 ? "var(--app-warning)" : undefined }}>
            {displayQty(v)}
          </span>
        ),
      },
      {
        title: (
          <Tooltip title="满足防熔断或置零条件时的增补值。此列仅用于核验，导入聚水潭前请删除">
            <span>增补后虚拟库存</span>
          </Tooltip>
        ),
        dataIndex: "adjustedVirtualQty",
        width: 118,
        align: "right" as const,
        render: (v: number | null, row: VirtualStockRow) =>
          v == null ? (
            <span className="secondary">
              {row.status === "CLEAR_RESERVED_FIRST" ? "待清零占有" : "—"}
            </span>
          ) : (
            <strong style={{ color: "var(--app-accent)" }}>
              {displayQty(v)}
            </strong>
          ),
      },
      {
        title: (
          <Tooltip title="最终导出至主表 B 列「虚拟库存数」的值（若需先清零订单占有，则保留初始虚拟库存数原值）">
            <span>导出虚拟库存数</span>
          </Tooltip>
        ),
        dataIndex: "exportVirtualQty",
        width: 118,
        align: "right" as const,
        render: (v: number | null, row: VirtualStockRow) => (
          <strong
            className="virtual-stock-export-value"
            data-changed={row.changed || undefined}
          >
            {displayQty(v)}
          </strong>
        ),
      },
      {
        title: "计算状态与操作提醒",
        width: 280,
        render: (_: unknown, row: VirtualStockRow) => (
          <div className="virtual-stock-status-cell">
            <Tag
              color={statusTagColor(row.status)}
              icon={
                row.status === "CLEAR_RESERVED_FIRST" ? (
                  <ExclamationCircleOutlined />
                ) : undefined
              }
              style={{ marginInlineEnd: 0 }}
            >
              {jushuitanVirtualStockStatusLabels[row.status]}
            </Tag>
            {row.reminder && (
              <div
                className={
                  row.status === "CLEAR_RESERVED_FIRST"
                    ? "virtual-stock-reminder-danger"
                    : "secondary"
                }
                style={{ fontSize: 12, lineHeight: 1.4 }}
              >
                {row.reminder}
              </div>
            )}
          </div>
        ),
      },
    ],
    [],
  );

  return (
    <>
      <Tooltip title="按合并在仓可用库存与唯品款号实际库存计算并导出唯品会同步用虚拟库存表">
        <Button
          aria-label="虚拟库存导出"
          icon={<CloudDownloadOutlined />}
          disabled={props.disabled}
          onClick={() => {
            setPage(1);
            setOpen(true);
          }}
        >
          虚拟库存导出
        </Button>
      </Tooltip>
      <Drawer
        title="聚水潭虚拟库存导出（唯品会可售库存同步）"
        open={open}
        size="large"
        styles={{ wrapper: { width: "min(1260px, 94vw)" } }}
        onClose={() => !exporting && setOpen(false)}
        extra={
          <Space>
            <Button
              icon={<ReloadOutlined />}
              loading={loading}
              onClick={() => void loadPreview()}
            >
              刷新重算
            </Button>
            <Button
              type="primary"
              icon={<DownloadOutlined />}
              loading={exporting}
              disabled={loading || !preview || preview.total === 0}
              onClick={() => void handleExport()}
            >
              导出 Excel（{preview?.total ?? 0} 条）
            </Button>
          </Space>
        }
      >
        <div className="virtual-stock-export-body">
          <Alert
            type="warning"
            showIcon
            icon={<WarningOutlined />}
            title="正式导入聚水潭前，请删除核验列"
            description="导出的主表包含「商品编码」「虚拟库存数」「初始虚拟库存数」「增补操作后的虚拟库存数」及计算核验字段。将表格正式导入聚水潭时，请务必把 C 列起的「初始虚拟库存数」「增补操作后的虚拟库存数」等核验字段全部删除（仅保留「商品编码」与「虚拟库存数」两列）；标记「需先清零订单占有」的行请先把订单占有数发完清零后再手动调整。"
          />
          {preview?.summary?.usedLegacyFallback && (
            <Alert
              type="info"
              showIcon
              title="当前聚水潭快照同步于本次升级前"
              description="部分来源记录尚未保存原始款式编码，已自动按主商品编码／条码兜底识别唯品款号；下次执行「聚水潭同步 → 立即同步（本机）」后将直接按款式编码精准识别。"
            />
          )}
          {props.dimension !== "sku" && (
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              当前库存明细处于货号／款号汇总视图，本计算已自动按当前筛选范围展开至条码（商品编码）维度。
            </Typography.Text>
          )}
          {error && <Alert type="error" showIcon title={error} />}

          <div className="virtual-stock-export-controls">
            <Space wrap size={10}>
              <span className="virtual-stock-control-label">
                唯品会熔断值：
                <InputNumber
                  aria-label="唯品会熔断值"
                  min={0}
                  max={9999}
                  precision={0}
                  value={threshold}
                  style={{ width: 88, marginInlineStart: 6 }}
                  onChange={(value) => {
                    const next =
                      typeof value === "number" && Number.isFinite(value)
                        ? Math.max(0, Math.min(9999, Math.trunc(value)))
                        : JUSHUITAN_VIRTUAL_STOCK_DEFAULT_THRESHOLD;
                    setThreshold(next);
                    setPage(1);
                  }}
                />
              </span>
              {props.selectedSkuIds.length > 0 && (
                <Segmented<"all" | "selected">
                  value={scope}
                  onChange={(val) => {
                    setScope(val);
                    setPage(1);
                  }}
                  options={[
                    { label: "当前筛选全量", value: "all" },
                    {
                      label: `仅已勾选 (${props.selectedSkuIds.length})`,
                      value: "selected",
                    },
                  ]}
                />
              )}
              <Input.Search
                allowClear
                placeholder="筛选款号 / 商品编码 / 条码 / 提醒"
                style={{ width: 250 }}
                value={keyword}
                onChange={(e) => {
                  const val = e.target.value;
                  setKeyword(val);
                  if (!val) {
                    setAppliedKeyword("");
                    setPage(1);
                  }
                }}
                onSearch={(val) => {
                  setAppliedKeyword(val.trim());
                  setPage(1);
                }}
              />
            </Space>
            {preview?.snapshot && (
              <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                来源：{preview.snapshot.warehouseName} · 快照{" "}
                {when(preview.snapshot.finishedAt)}
              </Typography.Text>
            )}
          </div>

          <div className="virtual-stock-summary-strip">
            <div className="virtual-stock-stat">
              <span>筛选总条码</span>
              <strong>{displayQty(summary?.total ?? 0)}</strong>
            </div>
            <div className="virtual-stock-stat is-accent">
              <span>防熔断增补</span>
              <strong>{displayQty(summary?.boostToThreshold ?? 0)}</strong>
            </div>
            <div className="virtual-stock-stat is-cyan">
              <span>负库存置零</span>
              <strong>{displayQty(summary?.resetToZero ?? 0)}</strong>
            </div>
            <div
              className={`virtual-stock-stat${(summary?.warning ?? 0) > 0 ? " is-danger" : ""}`}
            >
              <span>需先清零订单占有</span>
              <strong>{displayQty(summary?.warning ?? 0)}</strong>
            </div>
            <div className="virtual-stock-stat">
              <span>较当前有变化</span>
              <strong>{displayQty(summary?.changed ?? 0)}</strong>
            </div>
            <div className="virtual-stock-stat">
              <span>无法计算 / 未匹配</span>
              <strong>{displayQty(summary?.unavailable ?? 0)}</strong>
            </div>
          </div>

          <div
            className="virtual-stock-filter-pills"
            role="group"
            aria-label="虚拟库存计算结果筛选"
          >
            {filterOptions.map((option) => (
              <button
                key={option.key}
                type="button"
                className="inventory-gate-pill"
                aria-pressed={filter === option.key}
                onClick={() => {
                  setFilter(option.key);
                  setPage(1);
                }}
              >
                {option.label}
              </button>
            ))}
          </div>

          <Table<VirtualStockRow>
            size="small"
            rowKey="skuId"
            loading={loading}
            dataSource={preview?.data ?? []}
            columns={columns}
            scroll={{ x: 1380, y: "calc(100dvh - 410px)" }}
            rowClassName={(row) =>
              row.status === "CLEAR_RESERVED_FIRST"
                ? "virtual-stock-row-warning"
                : row.status === "BOOST_TO_THRESHOLD" ||
                    row.status === "RESET_TO_ZERO"
                  ? "virtual-stock-row-boosted"
                  : ""
            }
            pagination={{
              current: page,
              pageSize,
              total: preview?.total ?? 0,
              pageSizeOptions: [20, 50, 100, 200],
              showSizeChanger: true,
              showTotal: (total) => `共 ${total} 条`,
              onChange: (nextPage, nextPageSize) => {
                if (nextPageSize !== pageSize) {
                  setPageSize(nextPageSize);
                  setPage(1);
                } else {
                  setPage(nextPage);
                }
              },
            }}
          />
        </div>
      </Drawer>
    </>
  );
}
