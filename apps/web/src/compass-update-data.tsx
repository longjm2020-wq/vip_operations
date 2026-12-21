import { useState } from "react";
import { Alert, Button, Modal } from "antd";
import {
  DesktopOutlined,
  DownloadOutlined,
  SyncOutlined,
} from "@ant-design/icons";
import {
  canUseLocalSessionHub,
  isDesktopClient,
} from "./desktop-client";
import { useUser } from "./shared";
import {
  getCompassOverallStats,
  setCompassTrackerOpen,
  startCompassUpdate,
  useCompassUpdateSnapshot,
} from "./compass-update-store";
import "./compass-update-data.css";

/**
 * 唯品会魔方罗盘「更新数据」触发按钮：
 * - 任务状态与进度浮卡由工作台壳层 CompassUpdateGlobalHost 持久化承载；
 * - 点击按钮后启动后台更新，切换到任意其他页面均不会中断下载、解析与入库。
 */
export function CompassUpdateData({ manage }: { manage: boolean }) {
  const user = useUser();
  const snapshot = useCompassUpdateSnapshot();
  const [installGuideOpen, setInstallGuideOpen] = useState(false);

  const inDesktop = isDesktopClient();
  const hubReady = canUseLocalSessionHub();
  const { allDone, overallPercent } = getCompassOverallStats(snapshot);

  if (!manage) return null;

  const userId = user?.id ? String(user.id) : "";

  return (
    <>
      <Button
        type="primary"
        icon={<SyncOutlined spin={snapshot.running} />}
        loading={snapshot.running}
        onClick={() => {
          if (snapshot.running) {
            setCompassTrackerOpen(true);
            return;
          }
          if (!userId) return;
          const result = startCompassUpdate(
            allDone || !snapshot.trackerOpen,
            userId,
          );
          if (result === "NEEDS_DESKTOP") {
            setInstallGuideOpen(true);
          }
        }}
      >
        {snapshot.running
          ? `更新中 ${overallPercent}%`
          : snapshot.waitingLogin
            ? "等待扫码…"
            : "更新数据"}
      </Button>

      {!hubReady && (
        <Modal
          title="请在 XUTI 桌面端更新魔方罗盘数据"
          open={installGuideOpen}
          width={520}
          onCancel={() => setInstallGuideOpen(false)}
          footer={
            <Button onClick={() => setInstallGuideOpen(false)}>关闭</Button>
          }
        >
          <Alert
            type="warning"
            showIcon
            icon={<DesktopOutlined />}
            title={
              inDesktop
                ? "请升级至 XUTI 桌面端 v1.10.2+ 以启用后台静默更新"
                : "魔方罗盘已升级为桌面端本机持久化静默更新模式"
            }
            description="安装或升级 XUTI 桌面端后，点击「更新数据」将在后台静默更新三张报表并展示实时进度条，仅在登录过期时自动弹窗登录。"
            action={
              <Button
                size="small"
                type="primary"
                icon={<DownloadOutlined />}
                href="/downloads/xuti-setup.exe"
                download="xuti-setup.exe"
              >
                下载桌面端
              </Button>
            }
          />
        </Modal>
      )}
    </>
  );
}
