import { useEffect, useRef } from "react";
import { Alert, App, Button, Progress, Tag, Tooltip } from "antd";
import {
  CloseOutlined,
  MinusOutlined,
  SyncOutlined,
} from "@ant-design/icons";
import { useQuery } from "@tanstack/react-query";
import {
  canUseLocalSessionHub,
  getLocalSessionsStatus,
} from "./desktop-client";
import {
  dismissCompassTracker,
  getCompassOverallStats,
  getCompassUpdateSnapshot,
  openCompassLoginWindow,
  resetCompassUpdateForUser,
  resumeCompassUpdateAfterLogin,
  setCompassTrackerMinimized,
  startCompassUpdate,
  useCompassUpdateSnapshot,
} from "./compass-update-store";
import {
  compassDimensions,
  compassLabels,
} from "../../../packages/contracts/src/compass-analytics";
import "./compass-update-data.css";

/**
 * 魔方罗盘跨页面后台更新宿主组件：
 * - 挂载于工作台主壳层（Routes 之外），切换任意页面都不会卸载或中断更新任务；
 * - 负责同步账号生命周期、监听扫码登录状态自动续跑、全局消息提示与常驻进度浮卡/胶囊展示。
 */
export function CompassUpdateGlobalHost({ userId }: { userId: string }) {
  const { message } = App.useApp();
  const snapshot = useCompassUpdateSnapshot();
  const hubReady = canUseLocalSessionHub();
  const lastSeenSeqRef = useRef<number>(
    getCompassUpdateSnapshot().lastEvent?.seq ?? 0,
  );

  // 同步当前登录账号，卸载或切号时安全中止旧账号后台入库任务，防止串号。
  useEffect(() => {
    resetCompassUpdateForUser(userId);
    return () => {
      resetCompassUpdateForUser(null);
    };
  }, [userId]);

  // 通过全局 App message 消费状态存储发出的通知事件，避免页面组件卸载后丢失提示。
  useEffect(() => {
    const evt = snapshot.lastEvent;
    if (!evt || evt.seq <= lastSeenSeqRef.current) return;
    lastSeenSeqRef.current = evt.seq;
    if (evt.type === "success") message.success(evt.text);
    else if (evt.type === "warning") message.warning(evt.text);
    else if (evt.type === "error") message.error(evt.text);
    else message.info(evt.text);
  }, [message, snapshot.lastEvent]);

  // 任务运行期间仅在整页刷新/关闭窗口时温和拦截，不影响应用内 SPA 路由切换。
  useEffect(() => {
    if (!snapshot.running) return;
    const handleBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => {
      window.removeEventListener("beforeunload", handleBeforeUnload);
    };
  }, [snapshot.running]);

  // 仅在等待用户扫码或安全验证时低频查询本机纯内存会话状态，就绪后跨页自动续跑。
  const loginWatch = useQuery({
    queryKey: ["local-session-hub-status"],
    queryFn: () => getLocalSessionsStatus(),
    enabled: hubReady && snapshot.waitingLogin && !snapshot.running,
    refetchInterval: 2500,
    retry: false,
  });

  useEffect(() => {
    if (!snapshot.waitingLogin || snapshot.running) return;
    if (loginWatch.data?.sessions?.compass?.status === "READY") {
      resumeCompassUpdateAfterLogin(userId);
    }
  }, [
    loginWatch.data?.sessions?.compass?.status,
    snapshot.running,
    snapshot.waitingLogin,
    userId,
  ]);

  if (!hubReady) return null;
  if (!snapshot.trackerOpen && !snapshot.running && !snapshot.waitingLogin) {
    return null;
  }

  const { allDone, overallPercent } = getCompassOverallStats(snapshot);
  const statusLabel = allDone
    ? "魔方罗盘数据已更新"
    : snapshot.waitingLogin
      ? "等待魔方罗盘扫码登录"
      : snapshot.running
        ? "正在更新魔方罗盘数据"
        : "魔方罗盘更新暂停";

  if (snapshot.minimized) {
    const pillText = allDone
      ? "魔方罗盘已更新"
      : snapshot.waitingLogin
        ? "罗盘等待扫码"
        : snapshot.running
          ? `魔方罗盘更新 ${overallPercent}%`
          : `罗盘更新暂停 ${overallPercent}%`;
    return (
      <button
        type="button"
        className="compass-silent-mini-pill"
        aria-label="展开魔方罗盘更新进度"
        onClick={() => setCompassTrackerMinimized(false)}
      >
        <SyncOutlined spin={snapshot.running} />
        <span>{pillText}</span>
      </button>
    );
  }

  return (
    <aside
      className="compass-silent-progress-card"
      role="status"
      aria-live="polite"
    >
      <div className="compass-silent-progress-header">
        <div className="compass-silent-progress-title">
          <SyncOutlined spin={snapshot.running} />
          <strong>{statusLabel}</strong>
          <span className="compass-silent-progress-pct">
            {overallPercent}%
          </span>
        </div>
        <div className="compass-silent-progress-actions">
          <Tooltip title="收起为右上角胶囊（不中断后台更新）">
            <Button
              type="text"
              size="small"
              aria-label="最小化进度卡片"
              icon={<MinusOutlined />}
              onClick={() => setCompassTrackerMinimized(true)}
            />
          </Tooltip>
          {!snapshot.running && (
            <Button
              type="text"
              size="small"
              aria-label="收起进度卡片"
              icon={<CloseOutlined />}
              onClick={() => dismissCompassTracker()}
            />
          )}
        </div>
      </div>

      {(snapshot.running || snapshot.waitingLogin) && (
        <div className="compass-silent-progress-subtitle">
          切换页面不影响后台更新
        </div>
      )}

      <Progress
        percent={overallPercent}
        size="small"
        showInfo={false}
        status={
          allDone
            ? "success"
            : snapshot.running
              ? "active"
              : snapshot.statusNotice
                ? "exception"
                : "normal"
        }
      />

      {snapshot.statusNotice && (
        <Alert
          type="warning"
          showIcon
          className="compass-silent-progress-alert"
          title={snapshot.statusNotice}
          action={
            snapshot.waitingLogin ? (
              <Button
                size="small"
                type="primary"
                onClick={() => void openCompassLoginWindow(userId)}
              >
                打开登录窗
              </Button>
            ) : !snapshot.running ? (
              <Button
                size="small"
                type="primary"
                onClick={() => startCompassUpdate(false, userId)}
              >
                重试
              </Button>
            ) : null
          }
        />
      )}

      <div className="compass-silent-progress-list">
        {compassDimensions.map((dim) => {
          const st = snapshot.dimStates[dim];
          return (
            <div key={dim} className="compass-silent-progress-row">
              <div className="compass-silent-progress-row-head">
                <span>按{compassLabels[dim]}（近30天）</span>
                <Tag
                  color={
                    st.stage === "COMPLETE"
                      ? "success"
                      : st.stage === "ERROR"
                        ? "error"
                        : st.stage === "IDLE"
                          ? "default"
                          : "processing"
                  }
                >
                  {st.stage === "COMPLETE"
                    ? "已入库"
                    : st.stage === "DOWNLOADING"
                      ? "下载中"
                      : st.stage === "PARSING"
                        ? "解析中"
                        : st.stage === "IMPORTING"
                          ? `入库 ${st.percent}%`
                          : st.stage === "ERROR"
                            ? "未完成"
                            : "等待中"}
                </Tag>
              </div>
              <Progress
                percent={st.percent}
                size={[-1, 4]}
                showInfo={false}
                status={
                  st.stage === "COMPLETE"
                    ? "success"
                    : st.stage === "ERROR"
                      ? "exception"
                      : st.stage !== "IDLE"
                        ? "active"
                        : "normal"
                }
              />
              <div className="compass-silent-progress-note secondary">
                {st.note}
              </div>
            </div>
          );
        })}
      </div>
    </aside>
  );
}
