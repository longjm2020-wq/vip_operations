import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { App, Button, Tooltip } from "antd";
import {
  BellOutlined,
  CloseOutlined,
  ReloadOutlined,
  SettingOutlined,
  ThunderboltOutlined,
} from "@ant-design/icons";
import { api, queryClient } from "./api";
import { useCan } from "./shared";
import { VipSmartReplenishmentDrawer } from "./vip-smart-replenishment-drawer";
import { VipStyle360Drawer } from "./vip-style-360-drawer";
import { VipMonitoringSettingsModal } from "./vip-monitoring-settings-modal";
import "./vip-operations-hub.css";

/** 唤起全局顶栏「消息与经营预警中心」的浏览器自定义事件。 */
export const OPEN_VIP_ALERTS_EVENT = "xuti:open-vip-alerts";

export function openVipAlertsCenter() {
  window.dispatchEvent(new CustomEvent(OPEN_VIP_ALERTS_EVENT));
}

/**
 * 唯品会工作区紧凑单行「每日销量与库存监控」强提醒横幅：
 * 自动展示昨日销量环比、P0 紧急红警、可立即补货与待采购确认款数，一键直达预警与智能补货闭环。
 */
export function VipMonitoringBanner({
  compact = false,
}: {
  compact?: boolean;
}) {
  const { message } = App.useApp();
  const canInventory = useCan("inventory.read");
  const canAnalytics = useCan("analytics.read");
  const canProduct = useCan("product.read");
  const canRead = canInventory || canAnalytics || canProduct;

  const [dismissed, setDismissed] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [replenishOpen, setReplenishOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [style360, setStyle360] = useState<string | null>(null);

  const overview = useQuery({
    queryKey: ["vip-hub-monitoring", "overview"],
    queryFn: async () => (await api("/vip-hub/monitoring/overview")).data,
    enabled: canRead,
    refetchInterval: 60_000,
    staleTime: 30_000,
  });

  if (!canRead || !overview.data || !overview.data.kpis) return null;
  const kpis = overview.data.kpis;
  const hasUrgent = (kpis?.p0OpenCount ?? 0) > 0;
  // 存在未处理 P0 红警时不允许隐藏强提醒；无 P0 且用户已收起则保持收起。
  if (dismissed && !hasUrgent) return null;

  const runScan = async () => {
    setScanning(true);
    try {
      const res = (await api("/vip-hub/monitoring/scan", "POST", {})).data;
      message.success(
        `巡检完成：P0 紧急 ${res.p0Count} 条 · 可立即补货 ${res.actionableStyleCount} 款（${res.actionableTotalQty} 件）`,
      );
      void queryClient.invalidateQueries({ queryKey: ["vip-hub-monitoring"] });
      void queryClient.invalidateQueries({
        queryKey: ["vip-hub-replenishment-plan"],
      });
      void queryClient.invalidateQueries({ queryKey: ["vip-hub-style-metrics"] });
    } catch (error) {
      message.error((error as Error).message);
    } finally {
      setScanning(false);
    }
  };

  const salesDelta =
    kpis?.yesterdaySalesTotal != null &&
    kpis?.last7DaysAvgTotal != null &&
    kpis.last7DaysAvgTotal > 0
      ? Math.round(
          ((kpis.yesterdaySalesTotal - kpis.last7DaysAvgTotal) /
            kpis.last7DaysAvgTotal) *
            100,
        )
      : null;

  return (
    <>
      <div
        className={`vip-monitor-banner${hasUrgent ? " is-urgent" : ""}`}
        role="region"
        aria-label="每日销量与库存监控提醒"
      >
        <div className="vip-monitor-banner-main">
          <span className="vip-monitor-banner-dot" aria-hidden="true" />
          <span className="vip-monitor-banner-stat">
            <strong>每日监控</strong>
            {overview.data.reportDate && !compact && (
              <span className="secondary">({overview.data.reportDate})</span>
            )}
          </span>
          {kpis?.yesterdaySalesTotal != null && (
            <>
              <span className="vip-monitor-banner-sep" aria-hidden="true">|</span>
              <span className="vip-monitor-banner-stat">
                昨日销量 <strong>{kpis.yesterdaySalesTotal}</strong> 件
                {salesDelta != null && (
                  <span className="secondary">
                    （{salesDelta >= 0 ? `+${salesDelta}%` : `${salesDelta}%`} vs 7日均）
                  </span>
                )}
              </span>
            </>
          )}
          <span className="vip-monitor-banner-sep" aria-hidden="true">|</span>
          <span
            className={`vip-monitor-banner-stat${hasUrgent ? " is-danger" : ""}`}
          >
            P0 紧急 <strong>{kpis?.p0OpenCount ?? 0}</strong>
          </span>
          <span className="vip-monitor-banner-stat is-warning">
            P1 异动 <strong>{kpis?.p1OpenCount ?? 0}</strong>
          </span>
          {canInventory && (
            <>
              <span className="vip-monitor-banner-sep" aria-hidden="true">|</span>
              <span className="vip-monitor-banner-stat is-success">
                可立即补货 <strong>{kpis?.actionableStyleCount ?? 0}</strong> 款（<strong>{kpis?.actionableTotalQty ?? 0}</strong> 件）
              </span>
              {(kpis?.pendingDecisionCount ?? 0) > 0 && (
                <span className="vip-monitor-banner-stat is-warning">
                  待采购确认 <strong>{kpis.pendingDecisionCount}</strong> 款
                </span>
              )}
            </>
          )}
        </div>

        <div className="vip-monitor-banner-actions">
          <Button
            size="small"
            type={hasUrgent ? "primary" : "default"}
            danger={hasUrgent}
            icon={<BellOutlined />}
            onClick={openVipAlertsCenter}
          >
            预警中心{kpis?.openTotal ? ` (${kpis.openTotal})` : ""}
          </Button>
          {canInventory && (
            <Button
              size="small"
              type={hasUrgent ? "default" : "primary"}
              icon={<ThunderboltOutlined />}
              onClick={() => setReplenishOpen(true)}
            >
              智能补货
            </Button>
          )}
          <Tooltip title="根据最新罗盘日报与聚水潭库存立即执行全盘巡检">
            <Button
              size="small"
              icon={<ReloadOutlined />}
              loading={scanning}
              onClick={() => void runScan()}
            >
              巡检
            </Button>
          </Tooltip>
          {overview.data.canManageSettings && (
            <Tooltip title="配置监控阈值与企微/钉钉/飞书强提醒 Webhook">
              <Button
                size="small"
                icon={<SettingOutlined />}
                aria-label="监控与推送设置"
                onClick={() => setSettingsOpen(true)}
              />
            </Tooltip>
          )}
          {!hasUrgent && (
            <Button
              size="small"
              type="text"
              icon={<CloseOutlined />}
              aria-label="暂时收起监控提醒条"
              onClick={() => setDismissed(true)}
            />
          )}
        </div>
      </div>

      <VipSmartReplenishmentDrawer
        open={replenishOpen}
        onClose={() => setReplenishOpen(false)}
        onOpenStyle360={(no) => setStyle360(no)}
      />
      <VipStyle360Drawer
        styleNo={style360}
        onClose={() => setStyle360(null)}
      />
      <VipMonitoringSettingsModal
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
      />
    </>
  );
}
