import {
  runVipMonitoringScan,
  sendDailyMonitoringDigest,
  shouldRunAutoMonitoringScan,
} from "../../api/src/modules/vip-hub/service.js";

/**
 * 唯品会每日销量与库存监控定时巡检器：
 * - 每 15 分钟检查罗盘报表、聚水潭快照或经营决策是否有更新，若有则自动重算分级预警并即时推送 P0；
 * - 到达配置的北京时间每日早报时间后，自动向外部 Webhook 推送一次「每日销量与智能补货早报」。
 */
export function startVipMonitoring() {
  let running = false;
  let stopped = false;

  const tick = async () => {
    if (running || stopped) return;
    running = true;
    try {
      const needsScan = await shouldRunAutoMonitoringScan();
      if (needsScan) {
        const res = await runVipMonitoringScan({ notifyWebhooks: true });
        console.log(
          JSON.stringify({
            event: "vip_monitoring_scan",
            totalAlerts: res.totalAlerts,
            p0Count: res.p0Count,
            webhooksPushed: res.webhooksPushed,
          }),
        );
      }
      const digest = await sendDailyMonitoringDigest({ force: false });
      if (digest.sent > 0) {
        console.log(
          JSON.stringify({
            event: "vip_monitoring_digest",
            sent: digest.sent,
          }),
        );
      }
    } catch (error) {
      console.warn(
        JSON.stringify({
          event: "vip_monitoring_error",
          message: error instanceof Error ? error.message : String(error),
        }),
      );
    } finally {
      running = false;
    }
  };

  // 启动后延迟 30 秒做首次检查，之后每 15 分钟巡检一次。
  const warmup = setTimeout(() => {
    void tick();
  }, 30_000);
  warmup.unref?.();
  const timer = setInterval(() => {
    void tick();
  }, 15 * 60 * 1000);
  timer.unref?.();

  return async () => {
    stopped = true;
    clearTimeout(warmup);
    clearInterval(timer);
  };
}
