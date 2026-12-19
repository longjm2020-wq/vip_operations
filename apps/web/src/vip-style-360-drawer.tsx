import { useEffect, useId, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  Alert,
  App,
  Button,
  Checkbox,
  DatePicker,
  Drawer,
  Empty,
  Input,
  InputNumber,
  Modal,
  Radio,
  Space,
  Spin,
  Table,
  Tag,
  Tooltip,
} from "antd";
import {
  AuditOutlined,
  BarChartOutlined,
  CheckOutlined,
  InboxOutlined,
  ReloadOutlined,
  ThunderboltOutlined,
} from "@ant-design/icons";
import dayjs from "dayjs";
import { Link } from "react-router-dom";
import { api, queryClient } from "./api";
import {
  CompassImagePreview,
  CompassProductImage,
  type CompassImageTarget,
} from "./compass-product-image";
import { CopyableCode } from "./copyable-code";
import { resolveDualTrendHoverIndex } from "./compass-trend-data";
import {
  supplyReasonLabels,
  type OperatingFeedback,
} from "../../../packages/contracts/src/product-operating-decisions";
import {
  alertSeverityLabels,
  decisionGateLabels,
  sortSkusByCodeAsc,
  type AlertSeverity,
  type DecisionGateState,
  type SmartReplenishmentSkuPlan,
} from "../../../packages/contracts/src/vip-operations-hub";
import { replenishmentStatusLabels } from "../../../packages/contracts/src/inventory-replenishment";
import "./vip-operations-hub.css";

function normalizePreviewImageUrl(url?: string | null): string | undefined {
  if (!url) return undefined;
  const trimmed = url.trim();
  if (!trimmed) return undefined;
  if (/^http:\/\/[^/]*(?:vpimg\d*|appsimg|vipstatic|sursung)\.com\//i.test(trimmed)) {
    return "https://" + trimmed.slice(7);
  }
  return trimmed;
}

const supplyReasons = Object.keys(
  supplyReasonLabels,
) as OperatingFeedback["supplyReasons"];

export function MiniDualTrendChart({
  series,
}: {
  series: Array<{
    date: string;
    salesQty: number;
    returnsQty: number;
    saleableStock: number | null;
  }>;
}) {
  const [activeIndex, setActiveIndex] = useState<number | null>(null);
  const [chartWidth, setChartWidth] = useState<number>(560);
  const plotRef = useRef<HTMLDivElement | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const tooltipId = useId();
  const seriesKey = series.length
    ? `${series[0].date}:${series[series.length - 1].date}:${series.length}`
    : "";

  useEffect(() => {
    setActiveIndex(null);
  }, [seriesKey]);

  // 实时同步容器真实像素宽度到 SVG viewBox，彻底消除 preserveAspectRatio 留白导致的悬停与浮窗错位。
  useEffect(() => {
    const el = plotRef.current;
    if (!el) return;
    const syncWidth = () => {
      const next = Math.round(el.getBoundingClientRect().width);
      if (next >= 200) {
        setChartWidth((prev) => (prev === next ? prev : next));
      }
    };
    syncWidth();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(syncWidth);
    observer.observe(el);
    return () => observer.disconnect();
  }, [seriesKey]);

  if (!series.length) {
    return (
      <div className="vip-style360-chart">
        <span className="secondary">暂无近 30 天罗盘日级趋势记录</span>
      </div>
    );
  }
  const width = chartWidth;
  const height = 118;
  const padX = 14;
  const padTop = 12;
  const padBottom = 22;
  const plotW = width - padX * 2;
  const plotH = height - padTop - padBottom;
  const maxSales = Math.max(1, ...series.map((d) => Math.max(d.salesQty, d.returnsQty)));
  const stockValues = series
    .map((d) => d.saleableStock)
    .filter((v): v is number => v != null);
  const maxStock = Math.max(1, ...stockValues);
  const barW = Math.max(4, Math.min(14, plotW / Math.max(1, series.length) - 3));
  const xAt = (idx: number) =>
    series.length === 1
      ? padX + plotW / 2
      : padX + (idx / (series.length - 1)) * plotW;
  const yStockAt = (val: number) =>
    padTop + plotH - (val / maxStock) * plotH;

  const stockPoints = series
    .map((d, i) =>
      d.saleableStock == null
        ? null
        : `${xAt(i).toFixed(1)},${yStockAt(d.saleableStock).toFixed(1)}`,
    )
    .filter(Boolean)
    .join(" ");

  const safeActiveIndex =
    activeIndex != null && activeIndex >= 0 && activeIndex < series.length
      ? activeIndex
      : null;
  const activeItem = safeActiveIndex != null ? series[safeActiveIndex] : null;
  const activeX = safeActiveIndex != null ? xAt(safeActiveIndex) : null;
  const placeLeft = activeX != null && activeX > width * 0.55;

  const handlePointerMove = (clientX: number) => {
    const svg = svgRef.current;
    if (!svg) return;
    const rect = svg.getBoundingClientRect();
    if (rect.width <= 0) return;
    setActiveIndex(
      resolveDualTrendHoverIndex(
        clientX,
        rect.left,
        rect.width,
        padX / width,
        series.length,
      ),
    );
  };

  return (
    <div className="vip-style360-chart">
      <div className="vip-style360-chart-legend">
        <span>
          近 {series.length} 天趋势（{series[0].date.slice(5)} ~{" "}
          {series[series.length - 1].date.slice(5)}）
        </span>
        <span>蓝柱：日销量 · 绿线：平台可售库存</span>
      </div>
      <div
        ref={plotRef}
        className="vip-style360-chart-plot"
        onMouseLeave={() => setActiveIndex(null)}
      >
        <svg
          ref={svgRef}
          width={width}
          height={height}
          viewBox={`0 0 ${width} ${height}`}
          className="vip-style360-chart-svg"
          role="img"
          aria-label="近30天销量与平台库存趋势图"
          onMouseMove={(e) => handlePointerMove(e.clientX)}
          onClick={(e) => handlePointerMove(e.clientX)}
        >
          <line
            x1={padX}
            y1={padTop + plotH}
            x2={width - padX}
            y2={padTop + plotH}
            stroke="var(--app-border)"
            strokeWidth={1}
          />
          {activeX != null && (
            <line
              className="vip-style360-chart-guide"
              x1={activeX}
              y1={padTop - 2}
              x2={activeX}
              y2={padTop + plotH}
              stroke="var(--app-border-strong, var(--app-border))"
              strokeWidth={1}
              strokeDasharray="3 3"
              pointerEvents="none"
            />
          )}
          {series.map((d, i) => {
            const cx = xAt(i);
            const barH = (d.salesQty / maxSales) * plotH;
            const isHovered = safeActiveIndex === i;
            const barOpacity =
              safeActiveIndex == null
                ? i === series.length - 1
                  ? 1
                  : 0.72
                : isHovered
                  ? 1
                  : 0.34;
            return (
              <g
                key={d.date}
                className="vip-style360-chart-col"
                data-chart-date={d.date}
              >
                <rect
                  x={cx - barW / 2}
                  y={padTop + plotH - Math.max(1.5, barH)}
                  width={barW}
                  height={Math.max(1.5, barH)}
                  rx={2}
                  fill="var(--app-accent)"
                  opacity={barOpacity}
                />
              </g>
            );
          })}
          {stockPoints && (
            <polyline
              fill="none"
              stroke="var(--app-success)"
              strokeWidth={1.8}
              strokeLinecap="round"
              strokeLinejoin="round"
              points={stockPoints}
              pointerEvents="none"
            />
          )}
          {activeItem && activeX != null && activeItem.saleableStock != null && (
            <g pointerEvents="none">
              <circle
                cx={activeX}
                cy={yStockAt(activeItem.saleableStock)}
                r={6.5}
                fill="var(--app-success)"
                opacity={0.22}
              />
              <circle
                cx={activeX}
                cy={yStockAt(activeItem.saleableStock)}
                r={3.2}
                fill="var(--app-success)"
                stroke="var(--app-surface, #ffffff)"
                strokeWidth={1.5}
              />
            </g>
          )}
          <text
            x={padX}
            y={height - 5}
            fill="var(--app-secondary)"
            fontSize={10}
          >
            {series[0].date.slice(5)}
          </text>
          <text
            x={width - padX}
            y={height - 5}
            textAnchor="end"
            fill="var(--app-secondary)"
            fontSize={10}
          >
            {series[series.length - 1].date.slice(5)}
          </text>
        </svg>
        {activeItem && activeX != null && (
          <div
            id={tooltipId}
            role="tooltip"
            className="vip-style360-chart-tooltip"
            style={
              placeLeft
                ? { right: `${Math.max(4, Math.round(width - activeX + 12))}px` }
                : { left: `${Math.max(4, Math.round(activeX + 12))}px` }
            }
          >
            <div className="vip-style360-chart-tooltip-date">{activeItem.date}</div>
            <div className="vip-style360-chart-tooltip-row">
              <span>
                <i className="is-sales" />
                日销量
              </span>
              <strong>{activeItem.salesQty} 件</strong>
            </div>
            <div className="vip-style360-chart-tooltip-row">
              <span>
                <i className="is-stock" />
                平台可售库存
              </span>
              <strong>
                {activeItem.saleableStock != null
                  ? `${activeItem.saleableStock} 件`
                  : "—"}
              </strong>
            </div>
            <div className="vip-style360-chart-tooltip-row">
              <span>
                <i className="is-returns" />
                日退货
              </span>
              <strong>{activeItem.returnsQty} 件</strong>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * 唯品会同款 360° 全景抽屉：
 * 在「库存明细 / 经营分析 / 经营决策 / 预警中心 / 智能补货」任意页面点击款号，
 * 一屏联动查看销退趋势、经营决策（支持快捷拍板保存）、分色码库存与智能补货确认。
 */
export function VipStyle360Drawer({
  styleNo,
  onClose,
  onChanged,
}: {
  styleNo: string | null;
  onClose: () => void;
  onChanged?: () => void;
}) {
  const { message } = App.useApp();
  const [editingDecision, setEditingDecision] = useState(false);
  const [supply, setSupply] = useState<OperatingFeedback["supply"]>("pending");
  const [supplyReasonsDraft, setSupplyReasonsDraft] = useState<
    OperatingFeedback["supplyReasons"]
  >([]);
  const [backlogDraft, setBacklogDraft] = useState(false);
  const [savingDecision, setSavingDecision] = useState(false);

  const [orderModal, setOrderModal] = useState<"ORDERED" | "DEFERRED" | null>(
    null,
  );
  const [orderQty, setOrderQty] = useState<number>(0);
  const [orderArrival, setOrderArrival] = useState<string | null>(null);
  const [deferDays, setDeferDays] = useState<number>(7);
  const [orderNote, setOrderNote] = useState("");
  const [submittingOrder, setSubmittingOrder] = useState(false);
  const [imagePreview, setImagePreview] = useState<CompassImageTarget | null>(
    null,
  );

  const query = useQuery({
    queryKey: ["vip-hub-style-360", styleNo],
    queryFn: async () =>
      (
        await api(
          `/vip-hub/style-360?${new URLSearchParams({ styleNo: styleNo! }).toString()}`,
        )
      ).data,
    enabled: Boolean(styleNo),
  });

  useEffect(() => {
    setEditingDecision(false);
    setOrderModal(null);
  }, [styleNo]);

  useEffect(() => {
    if (!query.data?.decision) return;
    setSupply(query.data.decision.feedback?.supply ?? "pending");
    setSupplyReasonsDraft(query.data.decision.feedback?.supplyReasons ?? []);
    setBacklogDraft(Boolean(query.data.decision.feedback?.backlog));
  }, [query.data?.decision]);

  const data = query.data;
  const styleQuery = styleNo
    ? `?${new URLSearchParams({ styleNo }).toString()}`
    : "";

  const invalidateAll = () => {
    void query.refetch();
    void queryClient.invalidateQueries({ queryKey: ["vip-hub-monitoring"] });
    void queryClient.invalidateQueries({ queryKey: ["vip-hub-replenishment"] });
    void queryClient.invalidateQueries({ queryKey: ["vip-hub-style-metrics"] });
    void queryClient.invalidateQueries({ queryKey: ["product-operating-decisions"] });
    void queryClient.invalidateQueries({ queryKey: ["inventory-summary"] });
    onChanged?.();
  };

  const saveQuickDecision = async () => {
    if (!data?.decision || !data.archiveTableId) return;
    if (supply !== "pending" && !supplyReasonsDraft.length) {
      message.warning("请选择生产采购判断原因");
      return;
    }
    setSavingDecision(true);
    try {
      const nextFeedback: OperatingFeedback = {
        ...data.decision.feedback,
        supply,
        supplyReasons: supply === "pending" ? [] : supplyReasonsDraft,
        backlog: backlogDraft,
      };
      await api(
        `/style-selections/${data.decision.rowId}/operating-decision?tableId=${data.archiveTableId}`,
        "POST",
        {
          version: data.decision.version,
          rowVersion: data.decision.rowVersion,
          styleNo: data.styleNo,
          feedback: nextFeedback,
        },
      );
      message.success("经营决策已更新，库存补货资格已同步");
      setEditingDecision(false);
      invalidateAll();
    } catch (error) {
      message.error((error as Error).message);
    } finally {
      setSavingDecision(false);
    }
  };

  const openOrderModal = (mode: "ORDERED" | "DEFERRED") => {
    const plan = data?.inventory?.plan;
    setOrderQty(Math.max(1, plan?.netSuggestedQty || 1));
    setOrderArrival(
      dayjs()
        .add(data?.inventory?.policy?.purchaseLeadDays ?? 20, "day")
        .format("YYYY-MM-DD"),
    );
    setDeferDays(7);
    setOrderNote("");
    setOrderModal(mode);
  };

  const submitOrder = async () => {
    if (!data || !orderModal) return;
    const plan = data.inventory?.plan;
    if (orderModal === "DEFERRED" && !orderNote.trim()) {
      message.warning("暂缓补货请填写简短原因");
      return;
    }
    setSubmittingOrder(true);
    try {
      const skus: SmartReplenishmentSkuPlan[] = plan?.skus || [];
      await api("/vip-hub/replenishment/orders", "POST", {
        styleNo: data.styleNo,
        actionType: orderModal,
        totalQty: orderModal === "ORDERED" ? orderQty : 0,
        skuItems:
          orderModal === "ORDERED"
            ? skus
                .filter((s) => s.netSuggestedQty > 0)
                .map((s) => ({
                  skuId: s.skuId,
                  skuCode: s.skuCode,
                  barcode: s.barcode,
                  colorName: s.colorName,
                  sizeName: s.sizeName,
                  suggestedQty: s.netSuggestedQty,
                  orderedQty: s.netSuggestedQty,
                  brokenSizeEstimated: s.brokenSizeEstimated,
                }))
            : [],
        expectedArrivalDate: orderModal === "ORDERED" ? orderArrival : null,
        deferDays: orderModal === "DEFERRED" ? deferDays : undefined,
        note: orderNote.trim(),
      });
      message.success(
        orderModal === "ORDERED"
          ? "已确认补货在途，关联断货红警已自动解除"
          : `已暂缓该款补货提醒 ${deferDays} 天`,
      );
      setOrderModal(null);
      invalidateAll();
    } catch (error) {
      message.error((error as Error).message);
    } finally {
      setSubmittingOrder(false);
    }
  };

  const handleAlertAction = async (
    alertId: string,
    action: "acknowledge" | "resolve",
  ) => {
    try {
      await api(`/vip-hub/monitoring/alerts/${alertId}/action`, "POST", {
        action,
      });
      message.success(action === "resolve" ? "预警已标记处理" : "预警已确认");
      invalidateAll();
    } catch (error) {
      message.error((error as Error).message);
    }
  };

  const snapshot = data?.compass?.snapshot;
  const plan = data?.inventory?.plan;
  const headerImageUrl = normalizePreviewImageUrl(
    data?.mainImageUrl || plan?.mainImageUrl,
  );
  const ratioText =
    snapshot?.yesterdaySales != null &&
    snapshot?.last7DaysAvg != null &&
    snapshot.last7DaysAvg > 0
      ? `${(((snapshot.yesterdaySales - snapshot.last7DaysAvg) / snapshot.last7DaysAvg) * 100).toFixed(0)}%`
      : "—";

  return (
    <>
      <Drawer
        open={Boolean(styleNo)}
        onClose={onClose}
        width="min(760px, 100vw)"
        className="vip-hub-drawer"
        title={
          <Space size={8}>
            <span>同款 360° 全景</span>
            {styleNo && (
              <Tag color="blue">
                <CopyableCode value={styleNo} label="款号" />
              </Tag>
            )}
          </Space>
        }
        extra={
          <Button
            size="small"
            icon={<ReloadOutlined />}
            loading={query.isFetching}
            onClick={() => void query.refetch()}
          >
            刷新
          </Button>
        }
      >
        {query.isLoading ? (
          <Spin />
        ) : query.error ? (
          <Alert type="error" title={(query.error as Error).message} />
        ) : !data ? (
          <Empty description="暂无该款数据" />
        ) : (
          <>
            <div className="vip-style360-header">
              <div className="vip-style360-identity">
                {headerImageUrl && (
                  <button
                    type="button"
                    className="vip-style360-thumb-btn"
                    aria-label={`放大图片 ${data.styleNo}`}
                    onClick={() =>
                      setImagePreview({
                        image: headerImageUrl,
                        code: data.styleNo,
                      })
                    }
                  >
                    <img
                      className="vip-style360-thumb"
                      src={headerImageUrl}
                      alt={data.styleNo}
                      referrerPolicy="no-referrer"
                    />
                  </button>
                )}
                <div className="vip-style360-title">
                  <Space size={6} wrap>
                    <CopyableCode value={data.styleNo} label="款号">
                      <h3>{data.styleNo}</h3>
                    </CopyableCode>
                    {plan?.gate && (
                      <Tag
                        color={
                          plan.gate === "ALLOWED"
                            ? "green"
                            : plan.gate === "PENDING_DECISION"
                              ? "orange"
                              : plan.gate === "BLOCKED"
                                ? "red"
                                : "default"
                        }
                      >
                        {decisionGateLabels[plan.gate as DecisionGateState]}
                      </Tag>
                    )}
                  </Space>
                  {plan?.gateReason && (
                    <span className="secondary">{plan.gateReason}</span>
                  )}
                </div>
              </div>
              <div className="vip-style360-links">
                {data.permissions?.inventory && (
                  <Link to={`/operations/vip/inventory${styleQuery}`} onClick={onClose}>
                    <Button size="small" icon={<InboxOutlined />}>
                      库存明细
                    </Button>
                  </Link>
                )}
                {data.permissions?.analytics && (
                  <Link to={`/analytics/compass${styleQuery}`} onClick={onClose}>
                    <Button size="small" icon={<BarChartOutlined />}>
                      经营分析
                    </Button>
                  </Link>
                )}
                {data.permissions?.product && (
                  <Link
                    to={`/operations/vip/operating-decisions${styleQuery}`}
                    onClick={onClose}
                  >
                    <Button size="small" icon={<AuditOutlined />}>
                      经营决策
                    </Button>
                  </Link>
                )}
              </div>
            </div>

            {data.alerts?.length > 0 && (
              <div className="vip-style360-section">
                <div className="vip-style360-section-head">
                  <h4>当前活跃监控预警（{data.alerts.length}）</h4>
                </div>
                {data.alerts.map((alert: any) => (
                  <div
                    key={alert.id}
                    className={`vip-alert-card is-${String(alert.severity).toLowerCase()}`}
                  >
                    <div className="vip-alert-card-head">
                      <Space size={6}>
                        <Tag
                          color={
                            alert.severity === "P0"
                              ? "red"
                              : alert.severity === "P1"
                                ? "orange"
                                : "blue"
                          }
                        >
                          {alertSeverityLabels[alert.severity as AlertSeverity]}
                        </Tag>
                        <strong>{alert.title}</strong>
                      </Space>
                      <Space size={4}>
                        {alert.status === "OPEN" && (
                          <Button
                            size="small"
                            onClick={() =>
                              void handleAlertAction(alert.id, "acknowledge")
                            }
                          >
                            已读
                          </Button>
                        )}
                        <Button
                          size="small"
                          type="primary"
                          ghost
                          icon={<CheckOutlined />}
                          onClick={() =>
                            void handleAlertAction(alert.id, "resolve")
                          }
                        >
                          标记处理
                        </Button>
                      </Space>
                    </div>
                    <p className="vip-alert-card-summary">{alert.summary}</p>
                  </div>
                ))}
              </div>
            )}

            {data.compass && (
              <div className="vip-style360-section">
                <div className="vip-style360-section-head">
                  <h4>销量与退货趋势（经营分析）</h4>
                  <span className="secondary">
                    截止：{data.compass.latestDate || "暂无罗盘报表"}
                  </span>
                </div>
                <div className="vip-style360-kpi-grid">
                  <div className="vip-style360-kpi">
                    <small>昨日销量</small>
                    <strong>{snapshot?.yesterdaySales ?? "—"} 件</strong>
                  </div>
                  <div className="vip-style360-kpi">
                    <small>近7日日均（对比）</small>
                    <strong>
                      {snapshot?.last7DaysAvg ?? "—"} ({ratioText})
                    </strong>
                  </div>
                  <div className="vip-style360-kpi">
                    <small>近30天总销</small>
                    <strong>{snapshot?.periodSalesQty ?? "—"} 件</strong>
                  </div>
                  <div className="vip-style360-kpi">
                    <small>期间退货率</small>
                    <strong>
                      {snapshot?.periodReturnRate != null
                        ? `${(snapshot.periodReturnRate * 100).toFixed(1)}%`
                        : "—"}
                    </strong>
                  </div>
                </div>
                <MiniDualTrendChart series={data.compass.series || []} />
              </div>
            )}

            {data.decision && (
              <div className="vip-style360-section">
                <div className="vip-style360-section-head">
                  <h4>三端经营结论（经营决策）</h4>
                  {data.permissions?.canEditDecision && (
                    <Button
                      size="small"
                      onClick={() => setEditingDecision((v) => !v)}
                    >
                      {editingDecision ? "收起快捷拍板" : "快捷修改补货资格"}
                    </Button>
                  )}
                </div>
                <Space size={[6, 6]} wrap style={{ marginBottom: 8 }}>
                  <Tag>阶段：{data.decision.phase}</Tag>
                  <Tag
                    color={
                      data.decision.replenishment === "允许补货"
                        ? "green"
                        : data.decision.replenishment === "不允许补货"
                          ? "orange"
                          : "default"
                    }
                  >
                    补货资格：{data.decision.replenishment}
                  </Tag>
                  <Tag
                    color={
                      data.decision.sales === "继续销售"
                        ? "green"
                        : data.decision.sales === "已确认停售"
                          ? "red"
                          : data.decision.sales === "建议停售"
                            ? "orange"
                            : "default"
                    }
                  >
                    销售状态：{data.decision.sales}
                  </Tag>
                  {(data.decision.tags || []).map((tag: string) => (
                    <Tag key={tag}>{tag}</Tag>
                  ))}
                </Space>
                {data.decision.reasons?.length > 0 && (
                  <p className="secondary" style={{ margin: "0 0 8px" }}>
                    {data.decision.reasons.join("；")}
                  </p>
                )}
                {editingDecision && (
                  <div
                    style={{
                      padding: 10,
                      borderRadius: 8,
                      border: "1px solid var(--app-border)",
                      background: "var(--app-glass-muted)",
                    }}
                  >
                    <Space
                      orientation="vertical"
                      size={8}
                      style={{ width: "100%" }}
                    >
                      <Radio.Group
                        size="small"
                        optionType="button"
                        value={supply}
                        options={[
                          { value: "pending", label: "待确认" },
                          { value: "allow", label: "允许补货" },
                          { value: "deny", label: "不允许补货" },
                        ]}
                        onChange={(e) => {
                          setSupply(e.target.value);
                          setSupplyReasonsDraft([]);
                        }}
                      />
                      {supply !== "pending" && (
                        <Checkbox.Group
                          value={supplyReasonsDraft}
                          options={supplyReasons
                            .filter(
                              (key) =>
                                (supply === "allow") ===
                                ["stock", "fast"].includes(key),
                            )
                            .map((value) => ({
                              value,
                              label: supplyReasonLabels[value],
                            }))}
                          onChange={(vals) =>
                            setSupplyReasonsDraft(
                              vals as OperatingFeedback["supplyReasons"],
                            )
                          }
                        />
                      )}
                      <Checkbox
                        checked={backlogDraft}
                        onChange={(e) => setBacklogDraft(e.target.checked)}
                      >
                        标记压仓库存（不推新补货，继续消化）
                      </Checkbox>
                      <Space>
                        <Button
                          type="primary"
                          size="small"
                          loading={savingDecision}
                          onClick={() => void saveQuickDecision()}
                        >
                          保存并同步补货资格
                        </Button>
                        <Button
                          size="small"
                          onClick={() => setEditingDecision(false)}
                        >
                          取消
                        </Button>
                      </Space>
                    </Space>
                  </div>
                )}
              </div>
            )}

            {data.inventory && (
              <div className="vip-style360-section">
                <div className="vip-style360-section-head">
                  <h4>分色码库存与智能补货（库存明细）</h4>
                  {data.permissions?.canManageReplenishment && (
                    <Space size={6}>
                      <Button
                        size="small"
                        type="primary"
                        icon={<ThunderboltOutlined />}
                        disabled={!plan || plan.gate === "BLOCKED"}
                        onClick={() => openOrderModal("ORDERED")}
                      >
                        确认补货下单
                      </Button>
                      <Button
                        size="small"
                        disabled={!plan}
                        onClick={() => openOrderModal("DEFERRED")}
                      >
                        暂缓提醒
                      </Button>
                    </Space>
                  )}
                </div>
                {plan ? (
                  <>
                    <div className="vip-style360-kpi-grid">
                      <Tooltip title="仅对同色同码合并净库存后汇总正库存，不同色码的负库存不跨色码抵扣">
                        <div className="vip-style360-kpi">
                          <small>在仓总库存</small>
                          <strong>{plan.totalAvailableQty ?? "—"} 件</strong>
                          {(plan.negativeStockQty ?? 0) > 0 && (
                            <small style={{ color: "var(--app-danger)" }}>
                              另欠货 {plan.negativeStockQty} 件（不抵扣）
                            </small>
                          )}
                        </div>
                      </Tooltip>
                      <div className="vip-style360-kpi">
                        <small>最短可售天数</small>
                        <strong>
                          {plan.minCoverageDays != null
                            ? `${plan.minCoverageDays} 天`
                            : "—"}
                        </strong>
                      </div>
                      <div className="vip-style360-kpi">
                        <small>建议净补总量</small>
                        <strong>{plan.netSuggestedQty} 件</strong>
                      </div>
                      <div className="vip-style360-kpi">
                        <small>已确认在途</small>
                        <strong>{plan.confirmedOrderedQty} 件</strong>
                      </div>
                    </div>
                    <Table<SmartReplenishmentSkuPlan>
                      size="small"
                      rowKey="skuId"
                      pagination={false}
                      dataSource={sortSkusByCodeAsc(plan.skus)}
                      scroll={{ x: 700, y: 260 }}
                      columns={[
                        {
                          title: "图片",
                          width: 54,
                          align: "center",
                          className: "vip-replenish-img-cell",
                          render: (_, r) => (
                            <CompassProductImage
                              image={normalizePreviewImageUrl(
                                r.mainImageUrl || plan.mainImageUrl || data.mainImageUrl,
                              )}
                              code={[r.skuCode || data.styleNo, r.colorName]
                                .filter(Boolean)
                                .join(" · ")}
                              onPreview={setImagePreview}
                            />
                          ),
                        },
                        {
                          title: "颜色 / 尺码",
                          width: 110,
                          render: (_, r) => `${r.colorName} / ${r.sizeName}`,
                        },
                        {
                          title: "商品编码",
                          dataIndex: "skuCode",
                          width: 170,
                          render: (_, r) => (
                            <div>
                              <CopyableCode value={r.skuCode} label="商品编码" />
                              {r.barcode && r.barcode !== r.skuCode && (
                                <div className="secondary">
                                  <CopyableCode value={r.barcode} label="条码" />
                                </div>
                              )}
                            </div>
                          ),
                        },
                        {
                          title: "在仓库存",
                          width: 80,
                          align: "right",
                          render: (_, r) =>
                            r.availableQty == null ? "—" : r.availableQty,
                        },
                        {
                          title: "日销参考",
                          width: 80,
                          align: "right",
                          render: (_, r) =>
                            r.dailySales == null
                              ? "—"
                              : Number(r.dailySales).toFixed(2),
                        },
                        {
                          title: "可售天数",
                          width: 80,
                          align: "right",
                          render: (_, r) =>
                            r.coverageDays == null ? "—" : `${r.coverageDays}天`,
                        },
                        {
                          title: "状态",
                          width: 100,
                          render: (_, r) => (
                            <Space size={4}>
                              <Tag
                                color={
                                  r.replenishmentStatus === "URGENT"
                                    ? "red"
                                    : r.replenishmentStatus === "REORDER"
                                      ? "orange"
                                      : r.replenishmentStatus === "OVERSTOCK"
                                        ? "purple"
                                        : "default"
                                }
                              >
                                {
                                  replenishmentStatusLabels[
                                    r.replenishmentStatus
                                  ]
                                }
                              </Tag>
                              {r.brokenSizeEstimated && (
                                <Tooltip title={r.estimateNote || "断码估算"}>
                                  <Tag color="magenta">断码</Tag>
                                </Tooltip>
                              )}
                            </Space>
                          ),
                        },
                        {
                          title: "净建议补货",
                          width: 95,
                          align: "right",
                          render: (_, r) => (
                            <strong>
                              {r.netSuggestedQty > 0 ? `+${r.netSuggestedQty}` : "0"}
                            </strong>
                          ),
                        },
                      ]}
                    />
                  </>
                ) : (
                  <Empty description="库存明细中暂未匹配到该款 SKU" />
                )}
              </div>
            )}
          </>
        )}
      </Drawer>

      <Modal
        open={Boolean(orderModal)}
        title={
          orderModal === "ORDERED" ? (
            <>
              确认补货下单 ·{" "}
              <CopyableCode
                value={data?.styleNo || ""}
                label="款号"
                fallback=""
              />
            </>
          ) : (
            <>
              暂缓补货提醒 ·{" "}
              <CopyableCode
                value={data?.styleNo || ""}
                label="款号"
                fallback=""
              />
            </>
          )
        }
        onCancel={() => !submittingOrder && setOrderModal(null)}
        onOk={() => void submitOrder()}
        confirmLoading={submittingOrder}
        okText={orderModal === "ORDERED" ? "确认已下单" : "确认暂缓"}
        destroyOnHidden
      >
        <Space orientation="vertical" size={12} style={{ width: "100%" }}>
          {orderModal === "ORDERED" ? (
            <>
              <div>
                <div style={{ marginBottom: 4 }}>本次下单总件数</div>
                <InputNumber
                  min={1}
                  max={1000000}
                  style={{ width: "100%" }}
                  value={orderQty}
                  onChange={(v) => setOrderQty(Number(v || 0))}
                />
              </div>
              <div>
                <div style={{ marginBottom: 4 }}>预计到货日期</div>
                <DatePicker
                  style={{ width: "100%" }}
                  value={orderArrival ? dayjs(orderArrival) : null}
                  onChange={(d) =>
                    setOrderArrival(d ? d.format("YYYY-MM-DD") : null)
                  }
                />
              </div>
            </>
          ) : (
            <div>
              <div style={{ marginBottom: 4 }}>暂缓天数（期间不再重复红警）</div>
              <InputNumber
                min={1}
                max={90}
                style={{ width: "100%" }}
                value={deferDays}
                onChange={(v) => setDeferDays(Number(v || 7))}
              />
            </div>
          )}
          <div>
            <div style={{ marginBottom: 4 }}>
              {orderModal === "ORDERED" ? "补货备注（选填）" : "暂缓原因（必填）"}
            </div>
            <Input.TextArea
              rows={2}
              value={orderNote}
              placeholder={
                orderModal === "ORDERED"
                  ? "如：已发工厂加急，预计月底分批入仓"
                  : "如：待月底大促后再看转化决定"
              }
              onChange={(e) => setOrderNote(e.target.value)}
            />
          </div>
        </Space>
      </Modal>

      <CompassImagePreview
        target={imagePreview}
        onClose={() => setImagePreview(null)}
      />
    </>
  );
}
