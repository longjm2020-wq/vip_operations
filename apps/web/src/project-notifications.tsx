import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import {
  Alert,
  App,
  Badge,
  Button,
  Card,
  Drawer,
  Empty,
  Segmented,
  Space,
  Spin,
  Switch,
  Tabs,
  Tag,
  Tooltip,
} from "antd";
import {
  BellOutlined,
  CheckOutlined,
  ClockCircleOutlined,
  EyeOutlined,
  ReloadOutlined,
  SettingOutlined,
  ThunderboltOutlined,
} from "@ant-design/icons";
import { api, queryClient } from "./api";
import { CopyableCode } from "./copyable-code";
import { type Row, useCan, when } from "./shared";
import {
  alertSeverityLabels,
  alertTypeLabels,
  type AlertSeverity,
  type AlertStatus,
  type AlertType,
} from "../../../packages/contracts/src/vip-operations-hub";
import { OPEN_VIP_ALERTS_EVENT } from "./vip-monitoring-banner";
import { VipStyle360Drawer } from "./vip-style-360-drawer";
import { VipSmartReplenishmentDrawer } from "./vip-smart-replenishment-drawer";
import { VipMonitoringSettingsModal } from "./vip-monitoring-settings-modal";
import "./vip-operations-hub.css";

interface MonitoringAlertRow {
  id: string;
  severity: AlertSeverity;
  alertType: AlertType;
  styleNo: string | null;
  title: string;
  summary: string;
  status: AlertStatus;
  snoozedUntil: string | null;
  lastTriggeredAt: string;
  handledAt?: string | null;
}

const severityColor: Record<AlertSeverity, string> = {
  P0: "red",
  P1: "orange",
  P2: "blue",
};

const alertStatusLabels: Record<string, string> = {
  OPEN: "待处理",
  ACKNOWLEDGED: "已阅跟进",
  SNOOZED: "已暂缓",
  RESOLVED: "已处理",
};

/**
 * 全局顶栏「消息与经营预警中心」：
 * 保持独立打包避免引入重型表格编辑器；聚合项目通知与唯品会每日销量/库存分级预警，
 * 支持一键直达同款 360° 全景抽屉、智能补货工作台与站外 Webhook 推送配置。
 */
export function ProjectNotifications() {
  const { message } = App.useApp();
  const canProject = useCan("project.read");
  const canInventory = useCan("inventory.read");
  const canAnalytics = useCan("analytics.read");
  const canProduct = useCan("product.read");
  const canVipMonitor = canInventory || canAnalytics || canProduct;

  const [open, setOpen] = useState(false);
  const [activeTab, setActiveTab] = useState<"alerts" | "projects">(
    canVipMonitor ? "alerts" : "projects",
  );
  const [severityFilter, setSeverityFilter] = useState<string>("ALL");
  const [includeHandled, setIncludeHandled] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [actingId, setActingId] = useState<string | null>(null);
  const [style360, setStyle360] = useState<string | null>(null);
  const [replenishOpen, setReplenishOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);

  const projectQuery = useQuery({
    queryKey: ["project-notifications"],
    queryFn: async () => (await api("/projects/notifications")).data,
    enabled: canProject,
    refetchInterval: 15000,
  });

  const overviewQuery = useQuery({
    queryKey: ["vip-hub-monitoring", "overview"],
    queryFn: async () => (await api("/vip-hub/monitoring/overview")).data,
    enabled: canVipMonitor,
    refetchInterval: 60000,
    staleTime: 30000,
  });

  useEffect(() => {
    if (!canVipMonitor) return;
    const handler = () => {
      setActiveTab("alerts");
      setOpen(true);
      void overviewQuery.refetch();
    };
    window.addEventListener(OPEN_VIP_ALERTS_EVENT, handler);
    return () => window.removeEventListener(OPEN_VIP_ALERTS_EVENT, handler);
  }, [canVipMonitor, overviewQuery]);

  const overview =
    overviewQuery.data && overviewQuery.data.kpis ? overviewQuery.data : null;
  const kpis = overview?.kpis;
  const allAlerts: MonitoringAlertRow[] = useMemo(
    () => (Array.isArray(overview?.alerts) ? overview.alerts : []),
    [overview?.alerts],
  );
  const filteredAlerts = useMemo(
    () =>
      allAlerts.filter((item) => {
        if (
          !includeHandled &&
          item.status !== "OPEN" &&
          item.status !== "ACKNOWLEDGED"
        ) {
          return false;
        }
        if (severityFilter !== "ALL" && item.severity !== severityFilter) {
          return false;
        }
        return true;
      }),
    [allAlerts, includeHandled, severityFilter],
  );

  if (!canProject && !canVipMonitor) return null;

  const notices: Row[] = Array.isArray(projectQuery.data)
    ? projectQuery.data
    : [];
  const unreadProjects = notices.filter((n: Row) => !n.readAt).length;

  const openAlertsCount = Number(kpis?.openTotal ?? 0);
  const p0OpenCount = Number(kpis?.p0OpenCount ?? 0);
  const totalBadge = unreadProjects + openAlertsCount;

  const invalidateMonitoring = () => {
    void queryClient.invalidateQueries({ queryKey: ["vip-hub-monitoring"] });
    void queryClient.invalidateQueries({ queryKey: ["vip-hub-style-metrics"] });
  };

  const runScan = async () => {
    setScanning(true);
    try {
      const res = (await api("/vip-hub/monitoring/scan", "POST", {})).data;
      message.success(
        `巡检完成：P0 紧急 ${res.p0Count} 条 · 可立即补货 ${res.actionableStyleCount} 款`,
      );
      invalidateMonitoring();
      void queryClient.invalidateQueries({
        queryKey: ["vip-hub-replenishment-plan"],
      });
    } catch (error) {
      message.error((error as Error).message);
    } finally {
      setScanning(false);
    }
  };

  const actOnAlert = async (
    id: string,
    action: "acknowledge" | "snooze" | "resolve" | "reopen",
    snoozeDays?: number,
  ) => {
    setActingId(id);
    try {
      await api(`/vip-hub/monitoring/alerts/${id}/action`, "POST", {
        action,
        ...(snoozeDays ? { snoozeDays } : {}),
      });
      const textMap = {
        acknowledge: "已标记已阅跟进",
        snooze: `已暂缓 ${snoozeDays ?? 7} 天`,
        resolve: "已标记处理完成",
        reopen: "已重新开启预警",
      };
      message.success(textMap[action]);
      invalidateMonitoring();
    } catch (error) {
      message.error((error as Error).message);
    } finally {
      setActingId(null);
    }
  };

  const openCenter = () => {
    if (canVipMonitor && (openAlertsCount > 0 || !canProject)) {
      setActiveTab("alerts");
    } else if (canProject && unreadProjects > 0) {
      setActiveTab("projects");
    }
    setOpen(true);
  };

  const bellTooltip =
    p0OpenCount > 0
      ? `消息与经营预警 · ${p0OpenCount} 条 P0 紧急预警待处理`
      : totalBadge > 0
        ? `消息与经营预警 · ${totalBadge} 条待处理`
        : "消息与经营预警中心";

  const renderAlertsTab = () => (
    <div>
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          flexWrap: "wrap",
          gap: 8,
          marginBottom: 12,
        }}
      >
        <Segmented
          size="small"
          value={severityFilter}
          onChange={(val) => setSeverityFilter(String(val))}
          options={[
            { label: `全部 (${kpis?.activeTotal ?? openAlertsCount})`, value: "ALL" },
            { label: `P0 紧急 (${kpis?.p0OpenCount ?? 0})`, value: "P0" },
            { label: `P1 异动 (${kpis?.p1OpenCount ?? 0})`, value: "P1" },
            { label: `P2 关注 (${kpis?.p2OpenCount ?? 0})`, value: "P2" },
          ]}
        />
        <Space size={6}>
          <span className="secondary" style={{ fontSize: 12 }}>
            含已处理/暂缓
          </span>
          <Switch
            size="small"
            checked={includeHandled}
            onChange={setIncludeHandled}
            aria-label="包含已处理或已暂缓预警"
          />
        </Space>
      </div>

      {overviewQuery.error && (
        <Alert
          type="error"
          showIcon
          style={{ marginBottom: 10 }}
          title={(overviewQuery.error as Error).message}
          action={
            <Button size="small" onClick={() => void overviewQuery.refetch()}>
              重试
            </Button>
          }
        />
      )}

      {overviewQuery.isLoading ? (
        <div style={{ textAlign: "center", padding: 32 }}>
          <Spin />
        </div>
      ) : !filteredAlerts.length ? (
        <Empty
          image={Empty.PRESENTED_IMAGE_SIMPLE}
          description={
            includeHandled
              ? "暂无经营预警记录，可点击右上角「巡检」立即扫描最新销量与库存"
              : "当前无未处理的经营预警"
          }
        />
      ) : (
        filteredAlerts.map((item) => {
          const busy = actingId === item.id;
          const isClosed =
            item.status === "RESOLVED" || item.status === "SNOOZED";
          return (
            <div
              key={item.id}
              className={`vip-alert-card is-${item.severity.toLowerCase()}`}
            >
              <div className="vip-alert-card-head">
                <div>
                  <Space size={4} wrap style={{ marginBottom: 4 }}>
                    <Tag color={severityColor[item.severity]}>
                      {alertSeverityLabels[item.severity]}
                    </Tag>
                    <Tag>
                      {alertTypeLabels[item.alertType] || item.alertType}
                    </Tag>
                    {item.styleNo && (
                      <Tag color="blue">
                        <CopyableCode value={item.styleNo} label="款号" />
                      </Tag>
                    )}
                    {item.status !== "OPEN" && (
                      <Tag
                        color={item.status === "RESOLVED" ? "green" : "default"}
                      >
                        {alertStatusLabels[item.status] || item.status}
                      </Tag>
                    )}
                  </Space>
                  <div>
                    <button
                      type="button"
                      className="vip-alert-card-title"
                      onClick={() => {
                        if (item.styleNo) setStyle360(item.styleNo);
                      }}
                    >
                      {item.title}
                    </button>
                  </div>
                </div>
                {item.styleNo && (
                  <Tooltip title={`打开 ${item.styleNo} 同款 360° 全景`}>
                    <Button
                      size="small"
                      type="link"
                      icon={<EyeOutlined />}
                      onClick={() => setStyle360(item.styleNo)}
                    >
                      全景
                    </Button>
                  </Tooltip>
                )}
              </div>
              <p className="vip-alert-card-summary">{item.summary}</p>
              <div className="vip-alert-card-footer">
                <span className="secondary" style={{ fontSize: 11 }}>
                  触发：{when(item.lastTriggeredAt)}
                  {item.status === "SNOOZED" && item.snoozedUntil
                    ? ` · 暂缓至 ${when(item.snoozedUntil)}`
                    : ""}
                </span>
                <Space size={4} wrap>
                  {!isClosed ? (
                    <>
                      {item.status === "OPEN" && (
                        <Button
                          size="small"
                          loading={busy}
                          onClick={() => void actOnAlert(item.id, "acknowledge")}
                        >
                          已阅
                        </Button>
                      )}
                      <Button
                        size="small"
                        icon={<ClockCircleOutlined />}
                        loading={busy}
                        onClick={() => void actOnAlert(item.id, "snooze", 7)}
                      >
                        暂缓7天
                      </Button>
                      <Button
                        size="small"
                        type="primary"
                        ghost
                        icon={<CheckOutlined />}
                        loading={busy}
                        onClick={() => void actOnAlert(item.id, "resolve")}
                      >
                        已处理
                      </Button>
                    </>
                  ) : (
                    <Button
                      size="small"
                      loading={busy}
                      onClick={() => void actOnAlert(item.id, "reopen")}
                    >
                      重新开启
                    </Button>
                  )}
                </Space>
              </div>
            </div>
          );
        })
      )}
    </div>
  );

  const renderProjectsTab = () => (
    <div>
      {projectQuery.error && (
        <Alert type="error" title={(projectQuery.error as Error).message} />
      )}
      {!notices.length && <Empty description="暂无项目通知" />}
      {notices.map((n: Row) => (
        <Card key={n.id} size="small" style={{ marginBottom: 8 }}>
          <Link
            to={"/projects/" + n.projectId}
            onClick={() => {
              setOpen(false);
              api(`/projects/${n.projectId}/read`, "POST", {})
                .then(() =>
                  queryClient.invalidateQueries({
                    predicate: (q) =>
                      String(q.queryKey[0]).startsWith("project-"),
                  }),
                )
                .catch(() => {});
            }}
          >
            {!n.readAt && <Badge status="processing" />}
            {n.body}
          </Link>
          <p className="secondary" style={{ margin: "4px 0 0", fontSize: 12 }}>
            {when(n.createdAt)}
          </p>
        </Card>
      ))}
    </div>
  );

  return (
    <>
      <Tooltip title={bellTooltip}>
        <Badge
          count={totalBadge}
          size="small"
          color={p0OpenCount > 0 ? "#cf1322" : undefined}
        >
          <Button
            type="text"
            aria-label="消息与经营预警"
            icon={<BellOutlined />}
            onClick={openCenter}
          />
        </Badge>
      </Tooltip>
      <Drawer
        title="消息与经营预警中心"
        open={open}
        width="min(560px, 100vw)"
        className="vip-hub-drawer"
        onClose={() => setOpen(false)}
        extra={
          canVipMonitor ? (
            <Space size={6}>
              <Tooltip title="立即根据最新销量与库存执行全盘巡检">
                <Button
                  size="small"
                  icon={<ReloadOutlined />}
                  loading={scanning}
                  onClick={() => void runScan()}
                >
                  巡检
                </Button>
              </Tooltip>
              {canInventory && (
                <Button
                  size="small"
                  type="primary"
                  icon={<ThunderboltOutlined />}
                  onClick={() => setReplenishOpen(true)}
                >
                  智能补货
                </Button>
              )}
              {overview?.canManageSettings && (
                <Tooltip title="配置监控阈值与企微/钉钉/飞书强提醒 Webhook">
                  <Button
                    size="small"
                    icon={<SettingOutlined />}
                    aria-label="监控与推送设置"
                    onClick={() => setSettingsOpen(true)}
                  />
                </Tooltip>
              )}
            </Space>
          ) : undefined
        }
      >
        {canVipMonitor && canProject ? (
          <Tabs
            activeKey={activeTab}
            onChange={(key) => setActiveTab(key as "alerts" | "projects")}
            items={[
              {
                key: "alerts",
                label: (
                  <span>
                    经营预警
                    {openAlertsCount > 0 && (
                      <Badge
                        count={openAlertsCount}
                        size="small"
                        color={p0OpenCount > 0 ? "#cf1322" : undefined}
                        style={{ marginLeft: 6 }}
                      />
                    )}
                  </span>
                ),
                children: renderAlertsTab(),
              },
              {
                key: "projects",
                label: (
                  <span>
                    项目通知
                    {unreadProjects > 0 && (
                      <Badge
                        count={unreadProjects}
                        size="small"
                        style={{ marginLeft: 6 }}
                      />
                    )}
                  </span>
                ),
                children: renderProjectsTab(),
              },
            ]}
          />
        ) : canVipMonitor ? (
          renderAlertsTab()
        ) : (
          renderProjectsTab()
        )}
      </Drawer>

      <VipStyle360Drawer
        styleNo={style360}
        onClose={() => setStyle360(null)}
      />
      <VipSmartReplenishmentDrawer
        open={replenishOpen}
        onClose={() => setReplenishOpen(false)}
        onOpenStyle360={(no) => setStyle360(no)}
      />
      <VipMonitoringSettingsModal
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
      />
    </>
  );
}
