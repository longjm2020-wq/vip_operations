import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  Alert,
  App,
  Button,
  DatePicker,
  Drawer,
  Empty,
  Input,
  InputNumber,
  Modal,
  Space,
  Spin,
  Table,
  Tabs,
  Tag,
  Tooltip,
} from "antd";
import {
  CheckCircleOutlined,
  DownloadOutlined,
  EyeOutlined,
  ReloadOutlined,
  SettingOutlined,
  ThunderboltOutlined,
} from "@ant-design/icons";
import dayjs from "dayjs";
import { api, queryClient } from "./api";
import { downloadWorkbook } from "./sheet-excel";
import {
  decisionGateLabels,
  type SmartReplenishmentSkuPlan,
  type SmartReplenishmentStylePlan,
} from "../../../packages/contracts/src/vip-operations-hub";
import { replenishmentStatusLabels } from "../../../packages/contracts/src/inventory-replenishment";
import { VipMonitoringSettingsModal } from "./vip-monitoring-settings-modal";
import "./vip-operations-hub.css";

/**
 * 智能补货闭环工作台抽屉：
 * 结合经营决策门控 + 分色码算法 + 断码估算 + 在途扣减，
 * 实现“筛选可补款 → 查看色码矩阵 → 确认下单/暂缓/导出采购单”每天 5 分钟闭环。
 */
export function VipSmartReplenishmentDrawer({
  open,
  onClose,
  onOpenStyle360,
}: {
  open: boolean;
  onClose: () => void;
  onOpenStyle360?: (styleNo: string) => void;
}) {
  const { message } = App.useApp();
  const [tab, setTab] = useState<string>("actionable");
  const [search, setSearch] = useState("");
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [exporting, setExporting] = useState(false);

  const [actionTarget, setActionTarget] = useState<{
    plan: SmartReplenishmentStylePlan;
    mode: "ORDERED" | "DEFERRED";
  } | null>(null);
  const [skuQtys, setSkuQtys] = useState<Record<string, number>>({});
  const [arrivalDate, setArrivalDate] = useState<string | null>(null);
  const [deferDays, setDeferDays] = useState<number>(7);
  const [note, setNote] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const query = useQuery({
    queryKey: ["vip-hub-replenishment-plan"],
    queryFn: async () => (await api("/vip-hub/replenishment/plan")).data,
    enabled: open,
  });

  const data = query.data;
  const allPlans: SmartReplenishmentStylePlan[] = data?.plans || [];
  const counts = data?.counts || {
    actionable: 0,
    actionableQty: 0,
    pendingDecision: 0,
    ordered: 0,
    deferred: 0,
    blocked: 0,
    brokenSizeStyles: 0,
  };

  const filteredPlans = useMemo(() => {
    const q = search.trim().toLowerCase();
    return allPlans.filter((p) => {
      if (q && !p.styleNo.toLowerCase().includes(q)) return false;
      if (tab === "actionable") return p.gate === "ALLOWED" && p.netSuggestedQty > 0;
      if (tab === "pending") return p.gate === "PENDING_DECISION";
      if (tab === "ordered") return p.gate === "ORDERED";
      if (tab === "other") return p.gate === "DEFERRED" || p.gate === "BLOCKED";
      return true;
    });
  }, [allPlans, search, tab]);

  const invalidateAll = () => {
    void query.refetch();
    void queryClient.invalidateQueries({ queryKey: ["vip-hub-monitoring"] });
    void queryClient.invalidateQueries({ queryKey: ["vip-hub-style-metrics"] });
    void queryClient.invalidateQueries({ queryKey: ["inventory-summary"] });
  };

  const openActionModal = (
    plan: SmartReplenishmentStylePlan,
    mode: "ORDERED" | "DEFERRED",
  ) => {
    const map: Record<string, number> = {};
    for (const sku of plan.skus) {
      map[sku.skuId] = sku.netSuggestedQty;
    }
    setSkuQtys(map);
    setArrivalDate(
      dayjs()
        .add(data?.policy?.purchaseLeadDays ?? 20, "day")
        .format("YYYY-MM-DD"),
    );
    setDeferDays(7);
    setNote("");
    setActionTarget({ plan, mode });
  };

  const modalTotalQty = useMemo(() => {
    if (!actionTarget) return 0;
    return actionTarget.plan.skus.reduce(
      (sum, sku) => sum + Math.max(0, Number(skuQtys[sku.skuId] ?? 0)),
      0,
    );
  }, [actionTarget, skuQtys]);

  const submitAction = async () => {
    if (!actionTarget) return;
    const { plan, mode } = actionTarget;
    if (mode === "ORDERED" && modalTotalQty <= 0) {
      message.warning("请至少为一个颜色/尺码填写大于 0 的下单数量");
      return;
    }
    if (mode === "DEFERRED" && !note.trim()) {
      message.warning("暂缓补货请填写简短原因");
      return;
    }
    setSubmitting(true);
    try {
      await api("/vip-hub/replenishment/orders", "POST", {
        styleNo: plan.styleNo,
        actionType: mode,
        totalQty: mode === "ORDERED" ? modalTotalQty : 0,
        skuItems:
          mode === "ORDERED"
            ? plan.skus
                .map((sku) => ({
                  skuId: sku.skuId,
                  skuCode: sku.skuCode,
                  barcode: sku.barcode,
                  colorName: sku.colorName,
                  sizeName: sku.sizeName,
                  suggestedQty: sku.netSuggestedQty,
                  orderedQty: Math.max(0, Number(skuQtys[sku.skuId] ?? 0)),
                  brokenSizeEstimated: sku.brokenSizeEstimated,
                }))
                .filter((item) => item.orderedQty > 0)
            : [],
        expectedArrivalDate: mode === "ORDERED" ? arrivalDate : null,
        deferDays: mode === "DEFERRED" ? deferDays : undefined,
        note: note.trim(),
      });
      message.success(
        mode === "ORDERED"
          ? `${plan.styleNo} 已确认补货 ${modalTotalQty} 件，已计入在途并消除红警`
          : `${plan.styleNo} 已暂缓补货提醒 ${deferDays} 天`,
      );
      setActionTarget(null);
      invalidateAll();
    } catch (error) {
      message.error((error as Error).message);
    } finally {
      setSubmitting(false);
    }
  };

  const updateOrderStatus = async (
    orderId: string,
    status: "ARRIVED" | "CANCELLED",
  ) => {
    try {
      await api(`/vip-hub/replenishment/orders/${orderId}/status`, "POST", {
        status,
      });
      message.success(status === "ARRIVED" ? "已标记到货入仓" : "已取消该条记录");
      invalidateAll();
    } catch (error) {
      message.error((error as Error).message);
    }
  };

  const handleExport = async () => {
    const source = filteredPlans.length ? filteredPlans : allPlans.filter((p) => p.gate === "ALLOWED" && p.netSuggestedQty > 0);
    if (!source.length) {
      message.info("当前列表没有可导出的补货建议");
      return;
    }
    setExporting(true);
    try {
      const exportColumns = [
        { key: "styleNo", label: "款号" },
        { key: "gate", label: "补货门控" },
        { key: "replenishment", label: "补货资格" },
        { key: "sales", label: "销售状态" },
        { key: "colorName", label: "颜色" },
        { key: "sizeName", label: "尺码" },
        { key: "skuCode", label: "商品编码" },
        { key: "barcode", label: "条码" },
        { key: "availableQty", label: "在仓库存" },
        { key: "dailySales", label: "日销参考" },
        { key: "coverageDays", label: "可售天数" },
        { key: "replenishmentStatus", label: "补货状态" },
        { key: "brokenSizeEstimated", label: "是否断码估算" },
        { key: "confirmedOrderedQty", label: "已确认在途" },
        { key: "netSuggestedQty", label: "净建议补货数" },
        { key: "styleTotalQty", label: "款级总建议" },
        { key: "moqCheck", label: "MOQ校验" },
        { key: "note", label: "说明" },
      ];
      const sheetRows = source.flatMap((plan) =>
        plan.skus
          .filter((sku) => sku.netSuggestedQty > 0 || sku.brokenSizeEstimated)
          .map((sku) => ({
            styleNo: plan.styleNo,
            gate: decisionGateLabels[plan.gate],
            replenishment: plan.decision.replenishment,
            sales: plan.decision.sales,
            colorName: sku.colorName,
            sizeName: sku.sizeName,
            skuCode: sku.skuCode,
            barcode: sku.barcode,
            availableQty: sku.availableQty ?? "",
            dailySales: sku.dailySales ?? "",
            coverageDays: sku.coverageDays ?? "",
            replenishmentStatus:
              replenishmentStatusLabels[sku.replenishmentStatus],
            brokenSizeEstimated: sku.brokenSizeEstimated ? "是" : "否",
            confirmedOrderedQty: sku.confirmedOrderedQty,
            netSuggestedQty: sku.netSuggestedQty,
            styleTotalQty: plan.netSuggestedQty,
            moqCheck: plan.moqMet ? "满足" : `差 ${plan.moqShortfall} 件`,
            note: sku.estimateNote || plan.gateReason,
          })),
      );
      if (!sheetRows.length) {
        message.info("当前选中款号没有大于 0 的分色码补货建议");
        return;
      }
      await downloadWorkbook(
        `唯品会智能补货单-${dayjs().format("YYYYMMDD")}`,
        exportColumns,
        sheetRows,
        [
          "本采购建议单由唯品会智能补货闭环工作台生成，结合经营决策门控、分色码销量/库存及断码估算。",
          "商品编码和条码保留文本格式；净建议补货数已扣减已确认的在途下单数量。",
          "标为「断码估算」的尺码代表当前缺货且近 7 天零销，系统已按同款有货尺码占比反推需求，请下单前结合历史码比核对。",
        ],
      );
      message.success(`已导出 ${sheetRows.length} 条分色码补货建议`);
    } catch (error) {
      message.error((error as Error).message);
    } finally {
      setExporting(false);
    }
  };

  return (
    <>
      <Drawer
        open={open}
        onClose={onClose}
        width="min(1080px, 96vw)"
        className="vip-hub-drawer"
        title={
          <Space size={8}>
            <ThunderboltOutlined />
            <span>智能补货闭环工作台</span>
            {data?.reportEndDate && (
              <Tag>罗盘截止 {data.reportEndDate}</Tag>
            )}
          </Space>
        }
        extra={
          <Space size={6}>
            <Button
              size="small"
              icon={<DownloadOutlined />}
              loading={exporting}
              onClick={() => void handleExport()}
            >
              导出采购补货单
            </Button>
            <Button
              size="small"
              icon={<SettingOutlined />}
              onClick={() => setSettingsOpen(true)}
            >
              监控与推送设置
            </Button>
            <Button
              size="small"
              icon={<ReloadOutlined />}
              loading={query.isFetching}
              onClick={() => void query.refetch()}
            >
              刷新
            </Button>
          </Space>
        }
      >
        {query.isLoading ? (
          <Spin />
        ) : query.error ? (
          <Alert type="error" title={(query.error as Error).message} />
        ) : (
          <>
            <div className="vip-replenish-kpis">
              <div className="vip-replenish-kpi is-primary">
                <small>可立即补货（允许补货）</small>
                <strong>
                  {counts.actionable} 款 / {counts.actionableQty} 件
                </strong>
              </div>
              <div className="vip-replenish-kpi is-warning">
                <small>缺货待采购确认</small>
                <strong>{counts.pendingDecision} 款</strong>
              </div>
              <div className="vip-replenish-kpi is-danger">
                <small>热销断码款</small>
                <strong>{counts.brokenSizeStyles} 款</strong>
              </div>
              <div className="vip-replenish-kpi">
                <small>已安排在途</small>
                <strong>{counts.ordered} 款</strong>
              </div>
              <div className="vip-replenish-kpi">
                <small>已拦截不补 / 暂缓</small>
                <strong>
                  {counts.blocked} / {counts.deferred} 款
                </strong>
              </div>
            </div>

            <div
              style={{
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                flexWrap: "wrap",
                gap: 8,
                marginBottom: 8,
              }}
            >
              <Tabs
                size="small"
                activeKey={tab}
                onChange={setTab}
                style={{ marginBottom: 0 }}
                items={[
                  {
                    key: "actionable",
                    label: `可立即补货 (${counts.actionable})`,
                  },
                  {
                    key: "pending",
                    label: `缺货待确认 (${counts.pendingDecision})`,
                  },
                  { key: "ordered", label: `已安排在途 (${counts.ordered})` },
                  {
                    key: "other",
                    label: `已暂缓 / 已拦截 (${counts.deferred + counts.blocked})`,
                  },
                ]}
              />
              <Input.Search
                size="small"
                allowClear
                placeholder="筛选款号"
                style={{ width: 200 }}
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </div>

            <Table<SmartReplenishmentStylePlan>
              size="small"
              rowKey="styleNo"
              dataSource={filteredPlans}
              pagination={{ pageSize: 20, showSizeChanger: false }}
              locale={{
                emptyText: (
                  <Empty
                    image={Empty.PRESENTED_IMAGE_SIMPLE}
                    description="当前分类暂无款号"
                  />
                ),
              }}
              expandable={{
                expandedRowRender: (record) => (
                  <Table<SmartReplenishmentSkuPlan>
                    size="small"
                    className="vip-replenish-sku-table"
                    rowKey="skuId"
                    pagination={false}
                    dataSource={record.skus}
                    columns={[
                      { title: "颜色", dataIndex: "colorName", width: 90 },
                      { title: "尺码", dataIndex: "sizeName", width: 70 },
                      { title: "商品编码", dataIndex: "skuCode", width: 150 },
                      {
                        title: "在仓库存",
                        width: 80,
                        align: "right",
                        render: (_, s) => s.availableQty ?? "—",
                      },
                      {
                        title: "日销",
                        width: 70,
                        align: "right",
                        render: (_, s) =>
                          s.dailySales == null ? "—" : s.dailySales.toFixed(2),
                      },
                      {
                        title: "可售天数",
                        width: 80,
                        align: "right",
                        render: (_, s) =>
                          s.coverageDays == null ? "—" : `${s.coverageDays}天`,
                      },
                      {
                        title: "已确认在途",
                        width: 85,
                        align: "right",
                        dataIndex: "confirmedOrderedQty",
                      },
                      {
                        title: "净建议补货",
                        width: 120,
                        align: "right",
                        render: (_, s) => (
                          <Space size={4}>
                            <strong>{s.netSuggestedQty}</strong>
                            {s.brokenSizeEstimated && (
                              <Tooltip title={s.estimateNote || "断码估算"}>
                                <Tag color="magenta">断码估算</Tag>
                              </Tooltip>
                            )}
                          </Space>
                        ),
                      },
                    ]}
                  />
                ),
              }}
              columns={[
                {
                  title: "款号",
                  width: 150,
                  render: (_, r) => (
                    <Space size={4}>
                      <Button
                        type="link"
                        className="vip-style-link-btn"
                        onClick={() => onOpenStyle360?.(r.styleNo)}
                      >
                        {r.styleNo}
                      </Button>
                    </Space>
                  ),
                },
                {
                  title: "经营决策",
                  width: 170,
                  render: (_, r) => (
                    <Space size={[4, 4]} wrap>
                      <Tag
                        color={
                          r.decision.replenishment === "允许补货"
                            ? "green"
                            : r.decision.replenishment === "不允许补货"
                              ? "orange"
                              : "default"
                        }
                      >
                        {r.decision.replenishment}
                      </Tag>
                      <Tag>{r.decision.sales}</Tag>
                    </Space>
                  ),
                },
                {
                  title: "在仓 / 最短可售",
                  width: 130,
                  render: (_, r) => (
                    <div className="vip-cross-cell">
                      <Tooltip
                        title={
                          (r.negativeStockQty ?? 0) > 0
                            ? `按同色同码合并汇总正库存；另有色码负库存欠货 ${r.negativeStockQty} 件（不跨色码抵扣）`
                            : "按同色同码合并汇总正库存，跨色码负库存不抵扣"
                        }
                      >
                        <span>
                          在仓 {r.totalAvailableQty ?? "—"} 件
                          {(r.negativeStockQty ?? 0) > 0 && (
                            <span style={{ color: "var(--app-danger)", marginLeft: 4 }}>
                              (欠{r.negativeStockQty})
                            </span>
                          )}
                        </span>
                      </Tooltip>
                      <span className="secondary">
                        最短{" "}
                        {r.minCoverageDays != null ? `${r.minCoverageDays}天` : "—"}
                        {r.brokenSizeCount > 0 && ` · 断码${r.brokenSizeCount}`}
                      </span>
                    </div>
                  ),
                },
                {
                  title: "建议补货 / 在途",
                  width: 165,
                  render: (_, r) => (
                    <div className="vip-cross-cell">
                      <span className="vip-cross-cell-row">
                        <strong>净补 {r.netSuggestedQty} 件</strong>
                        {!r.moqMet && r.moqShortfall > 0 && (
                          <Tooltip
                            title={`当前策略起订量 ${data?.policy?.minOrderQty ?? 0} 件，还差 ${r.moqShortfall} 件`}
                          >
                            <Tag color="gold">差MOQ {r.moqShortfall}</Tag>
                          </Tooltip>
                        )}
                      </span>
                      {r.confirmedOrderedQty > 0 && (
                        <span className="secondary">
                          在途已确认 {r.confirmedOrderedQty} 件
                          {r.activeOrder?.expectedArrivalDate
                            ? `（预计 ${r.activeOrder.expectedArrivalDate}）`
                            : ""}
                        </span>
                      )}
                    </div>
                  ),
                },
                {
                  title: "原因 / 状态",
                  render: (_, r) => (
                    <span className="secondary">{r.gateReason}</span>
                  ),
                },
                {
                  title: "操作",
                  width: 210,
                  render: (_, r) => (
                    <Space size={4} wrap>
                      {r.gate === "ALLOWED" && data?.canManage && (
                        <>
                          <Button
                            size="small"
                            type="primary"
                            onClick={() => openActionModal(r, "ORDERED")}
                          >
                            确认补货
                          </Button>
                          <Button
                            size="small"
                            onClick={() => openActionModal(r, "DEFERRED")}
                          >
                            暂缓
                          </Button>
                        </>
                      )}
                      {r.gate === "PENDING_DECISION" && (
                        <Button
                          size="small"
                          type="primary"
                          ghost
                          icon={<EyeOutlined />}
                          onClick={() => onOpenStyle360?.(r.styleNo)}
                        >
                          去拍板
                        </Button>
                      )}
                      {r.gate === "ORDERED" &&
                        r.activeOrder &&
                        data?.canManage && (
                          <>
                            <Button
                              size="small"
                              type="primary"
                              ghost
                              icon={<CheckCircleOutlined />}
                              onClick={() =>
                                void updateOrderStatus(
                                  r.activeOrder!.id,
                                  "ARRIVED",
                                )
                              }
                            >
                              已到货
                            </Button>
                            <Button
                              size="small"
                              danger
                              onClick={() =>
                                void updateOrderStatus(
                                  r.activeOrder!.id,
                                  "CANCELLED",
                                )
                              }
                            >
                              取消
                            </Button>
                          </>
                        )}
                      {r.gate === "DEFERRED" &&
                        r.activeOrder &&
                        data?.canManage && (
                          <Button
                            size="small"
                            onClick={() =>
                              void updateOrderStatus(
                                r.activeOrder!.id,
                                "CANCELLED",
                              )
                            }
                          >
                            取消暂缓
                          </Button>
                        )}
                    </Space>
                  ),
                },
              ]}
            />
          </>
        )}
      </Drawer>

      <Modal
        open={Boolean(actionTarget)}
        width={actionTarget?.mode === "ORDERED" ? 680 : 480}
        title={
          actionTarget?.mode === "ORDERED"
            ? `确认分色码补货 · ${actionTarget.plan.styleNo}`
            : `暂缓补货提醒 · ${actionTarget?.plan.styleNo || ""}`
        }
        onCancel={() => !submitting && setActionTarget(null)}
        onOk={() => void submitAction()}
        confirmLoading={submitting}
        okText={
          actionTarget?.mode === "ORDERED"
            ? `确认下单（共 ${modalTotalQty} 件）`
            : "确认暂缓"
        }
        destroyOnHidden
      >
        {actionTarget && (
          <Space orientation="vertical" size={12} style={{ width: "100%" }}>
            {actionTarget.mode === "ORDERED" ? (
              <>
                <Table<SmartReplenishmentSkuPlan>
                  size="small"
                  rowKey="skuId"
                  pagination={false}
                  scroll={{ y: 260 }}
                  dataSource={actionTarget.plan.skus}
                  columns={[
                    {
                      title: "颜色 / 尺码",
                      render: (_, s) => `${s.colorName} / ${s.sizeName}`,
                    },
                    {
                      title: "在仓",
                      width: 70,
                      align: "right",
                      render: (_, s) => s.availableQty ?? "—",
                    },
                    {
                      title: "建议补货",
                      width: 110,
                      align: "right",
                      render: (_, s) => (
                        <Space size={4}>
                          <span>{s.netSuggestedQty}</span>
                          {s.brokenSizeEstimated && (
                            <Tag color="magenta">断码</Tag>
                          )}
                        </Space>
                      ),
                    },
                    {
                      title: "本次下单数",
                      width: 120,
                      render: (_, s) => (
                        <InputNumber
                          size="small"
                          min={0}
                          max={1000000}
                          style={{ width: 96 }}
                          value={skuQtys[s.skuId] ?? 0}
                          onChange={(val) =>
                            setSkuQtys((prev) => ({
                              ...prev,
                              [s.skuId]: Number(val || 0),
                            }))
                          }
                        />
                      ),
                    },
                  ]}
                />
                <div
                  style={{
                    display: "grid",
                    gridTemplateColumns: "180px 1fr",
                    gap: 10,
                  }}
                >
                  <div>
                    <div style={{ marginBottom: 4 }}>预计到货日期</div>
                    <DatePicker
                      style={{ width: "100%" }}
                      value={arrivalDate ? dayjs(arrivalDate) : null}
                      onChange={(d) =>
                        setArrivalDate(d ? d.format("YYYY-MM-DD") : null)
                      }
                    />
                  </div>
                  <div>
                    <div style={{ marginBottom: 4 }}>下单备注（选填）</div>
                    <Input
                      value={note}
                      placeholder="如：供应商现货加急，下周入仓"
                      onChange={(e) => setNote(e.target.value)}
                    />
                  </div>
                </div>
              </>
            ) : (
              <>
                <div>
                  <div style={{ marginBottom: 4 }}>暂缓天数</div>
                  <InputNumber
                    min={1}
                    max={90}
                    style={{ width: "100%" }}
                    value={deferDays}
                    onChange={(v) => setDeferDays(Number(v || 7))}
                  />
                </div>
                <div>
                  <div style={{ marginBottom: 4 }}>暂缓原因（必填）</div>
                  <Input.TextArea
                    rows={2}
                    value={note}
                    placeholder="请填写暂缓补货原因"
                    onChange={(e) => setNote(e.target.value)}
                  />
                </div>
              </>
            )}
          </Space>
        )}
      </Modal>

      <VipMonitoringSettingsModal
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
      />
    </>
  );
}
