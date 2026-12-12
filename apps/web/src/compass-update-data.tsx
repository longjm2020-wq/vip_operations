import { useCallback, useEffect, useRef, useState } from "react";
import { Alert, App, Button, Modal, Progress, Tag } from "antd";
import {
  CloseOutlined,
  DesktopOutlined,
  DownloadOutlined,
  SyncOutlined,
} from "@ant-design/icons";
import { useQuery } from "@tanstack/react-query";
import { api, queryClient } from "./api";
import {
  canUseLocalSessionHub,
  getLocalSessionsStatus,
  isDesktopClient,
  openLocalSessionWindow,
  runLocalCompassDownload,
} from "./desktop-client";
import { readWorkbook } from "./sheet-excel";
import {
  compassDimensions,
  compassLabels,
  normalizeCompassWorkbook,
  type CompassDimension,
} from "../../../packages/contracts/src/compass-analytics";
import "./compass-update-data.css";

type DimProgressState = {
  stage: "IDLE" | "DOWNLOADING" | "PARSING" | "IMPORTING" | "COMPLETE" | "ERROR";
  percent: number;
  note: string;
};

const initialDimState = (): Record<CompassDimension, DimProgressState> => ({
  style: { stage: "IDLE", percent: 0, note: "等待开始" },
  article: { stage: "IDLE", percent: 0, note: "等待开始" },
  barcode: { stage: "IDLE", percent: 0, note: "等待开始" },
});

function base64ToUint8Array(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const buf = new Uint8Array(bytes).buffer;
  const hash = await crypto.subtle.digest("SHA-256", buf);
  return Array.from(new Uint8Array(hash))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

/**
 * 唯品会魔方罗盘数据更新组件：
 * - 点击后直接后台逐维度下载并入库，通过右上角非模态实时进度条浮卡展示进度，不阻断页面操作；
 * - 登录会话过期或触发安全验证时自动弹出本机魔方罗盘窗口扫码登录，扫码完成后自动收起并续跑未完成维度。
 */
export function CompassUpdateData({ manage }: { manage: boolean }) {
  const { message } = App.useApp();
  const [installGuideOpen, setInstallGuideOpen] = useState(false);
  const [trackerOpen, setTrackerOpen] = useState(false);
  const [running, setRunning] = useState(false);
  const [waitingLogin, setWaitingLogin] = useState(false);
  const [statusNotice, setStatusNotice] = useState("");
  const [dimStates, setDimStates] =
    useState<Record<CompassDimension, DimProgressState>>(initialDimState);

  const runningRef = useRef(false);
  const dimStatesRef = useRef<Record<CompassDimension, DimProgressState>>(
    initialDimState(),
  );
  const autoHideTimerRef = useRef<number | null>(null);
  const unmountedRef = useRef(false);

  const inDesktop = isDesktopClient();
  const hubReady = canUseLocalSessionHub();

  const clearAutoHide = useCallback(() => {
    if (autoHideTimerRef.current !== null) {
      window.clearTimeout(autoHideTimerRef.current);
      autoHideTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    unmountedRef.current = false;
    return () => {
      unmountedRef.current = true;
      clearAutoHide();
    };
  }, [clearAutoHide]);

  const updateDim = useCallback((dim: CompassDimension, next: DimProgressState) => {
    dimStatesRef.current = { ...dimStatesRef.current, [dim]: next };
    if (!unmountedRef.current) {
      setDimStates(dimStatesRef.current);
    }
  }, []);

  /** 仅在等待用户扫码/安全验证时低频查询桌面端纯内存会话状态，扫码成功后自动继续后台更新。 */
  const loginWatch = useQuery({
    queryKey: ["local-session-hub-status"],
    queryFn: () => getLocalSessionsStatus(),
    enabled: hubReady && waitingLogin && !running,
    refetchInterval: 2500,
    retry: false,
  });

  /** 逐维度后台下载三张近 30 天报表并实时更新进度条（已完成维度续跑时自动跳过）。 */
  const runProgressiveUpdate = useCallback(
    async (resetCompleted: boolean) => {
      if (runningRef.current) return;
      if (!hubReady) {
        setInstallGuideOpen(true);
        return;
      }

      clearAutoHide();
      runningRef.current = true;
      setRunning(true);
      setWaitingLogin(false);
      setStatusNotice("");
      setTrackerOpen(true);

      const baseState = resetCompleted
        ? initialDimState()
        : { ...dimStatesRef.current };
      for (const d of compassDimensions) {
        if (baseState[d].stage !== "COMPLETE") {
          baseState[d] = { stage: "IDLE", percent: 0, note: "等待执行" };
        }
      }
      dimStatesRef.current = baseState;
      setDimStates(baseState);

      let anyImported = false;
      try {
        for (const dim of compassDimensions) {
          if (dimStatesRef.current[dim].stage === "COMPLETE") continue;
          const dimLabel = compassLabels[dim];

          updateDim(dim, {
            stage: "DOWNLOADING",
            percent: 15,
            note: "正在后台下载原始报表…",
          });

          const dl = await runLocalCompassDownload([dim]);
          if (unmountedRef.current) return;

          if (dl.status !== "OK" || !dl.reports?.length) {
            const needsLoginOrVerify =
              dl.status === "LOGIN_REQUIRED" ||
              dl.status === "VERIFICATION_REQUIRED";
            const note =
              dl.note ||
              (needsLoginOrVerify
                ? "魔方罗盘会话已过期，请在弹出的窗口扫码登录或完成验证，完成后将自动继续更新"
                : `「按${dimLabel}（近30天）」后台下载未完成，请重试`);
            updateDim(dim, {
              stage: "ERROR",
              percent: 0,
              note: needsLoginOrVerify ? "等待扫码登录后继续" : note,
            });
            setStatusNotice(note);
            if (needsLoginOrVerify) {
              setWaitingLogin(true);
            } else {
              message.warning(note);
            }
            void queryClient.invalidateQueries({
              queryKey: ["local-session-hub-status"],
            });
            return;
          }

          const item = dl.reports[0];
          updateDim(dim, {
            stage: "PARSING",
            percent: 45,
            note: `正在解析 ${item.fileName}…`,
          });

          const bytes = base64ToUint8Array(item.base64);
          const fileHash = await sha256Hex(bytes);
          const file = new File([new Uint8Array(bytes)], item.fileName);
          const sheets = await readWorkbook(file, {
            formattedCells: true,
            dateTimeColumns: ["首次上架时间"],
            maxFileSizeMB: 100,
            maxRows: 200000,
          });
          if (sheets.length !== 1) {
            throw new Error(
              `按${dimLabel}报表不是单工作表原始文件，请稍后重试`,
            );
          }
          const report = normalizeCompassWorkbook(sheets[0].rows, item.fileName);
          if (report.dimension !== dim) {
            throw new Error(`下载的报表维度与按${dimLabel}不一致`);
          }

          updateDim(dim, {
            stage: "IMPORTING",
            percent: 60,
            note: `已解析 ${report.records.length.toLocaleString("zh-CN")} 行，正在入库…`,
          });

          const begin = await api("/analytics/compass/imports", "POST", {
            dimension: dim,
            fileName: item.fileName,
            fileHash,
            startDate: report.startDate,
            endDate: report.endDate,
            expectedRows: report.records.length,
            normalizationVersion: 3,
          });
          const importId = String(begin.data.id);

          if (begin.data.status !== "COMPLETE") {
            const chunkSize = 1000;
            const total = report.records.length;
            for (let offset = 0; offset < total; offset += chunkSize) {
              const slice = report.records.slice(offset, offset + chunkSize);
              await api(`/analytics/compass/imports/${importId}/chunks`, "POST", {
                records: slice,
              });
              const imported = Math.min(offset + slice.length, total);
              const pct = Math.min(95, 60 + Math.round((imported / total) * 35));
              updateDim(dim, {
                stage: "IMPORTING",
                percent: pct,
                note: `已入库 ${imported.toLocaleString("zh-CN")} / ${total.toLocaleString("zh-CN")} 行`,
              });
            }
            await api(`/analytics/compass/imports/${importId}/finish`, "POST", {});
          }

          anyImported = true;
          updateDim(dim, {
            stage: "COMPLETE",
            percent: 100,
            note: `已核验入库（${report.startDate} 至 ${report.endDate}，共 ${report.records.length.toLocaleString("zh-CN")} 行）`,
          });
        }

        await Promise.all([
          queryClient.invalidateQueries({ queryKey: ["compass-dashboard"] }),
          queryClient.invalidateQueries({ queryKey: ["compass-ai-report"] }),
          queryClient.invalidateQueries({ queryKey: ["compass-update-status"] }),
          queryClient.invalidateQueries({
            queryKey: ["local-session-hub-status"],
          }),
        ]);
        if (!unmountedRef.current) {
          message.success("魔方罗盘三张报表已核验入库，经营分析已刷新");
          autoHideTimerRef.current = window.setTimeout(() => {
            if (!runningRef.current && !unmountedRef.current) {
              setTrackerOpen(false);
            }
          }, 5000);
        }
      } catch (e) {
        const msg = (e as Error).message || "魔方罗盘后台更新未完成，请稍后重试";
        const activeDim = compassDimensions.find(
          (d) =>
            dimStatesRef.current[d].stage === "DOWNLOADING" ||
            dimStatesRef.current[d].stage === "PARSING" ||
            dimStatesRef.current[d].stage === "IMPORTING",
        );
        if (activeDim) {
          updateDim(activeDim, { stage: "ERROR", percent: 0, note: msg });
        }
        if (anyImported) {
          void queryClient.invalidateQueries({ queryKey: ["compass-dashboard"] });
          void queryClient.invalidateQueries({ queryKey: ["compass-update-status"] });
        }
        if (!unmountedRef.current) {
          setStatusNotice(msg);
          message.error(msg);
        }
      } finally {
        runningRef.current = false;
        if (!unmountedRef.current) {
          setRunning(false);
        }
      }
    },
    [clearAutoHide, hubReady, message, updateDim],
  );

  useEffect(() => {
    if (!waitingLogin || running) return;
    if (loginWatch.data?.sessions?.compass?.status === "READY") {
      setWaitingLogin(false);
      setStatusNotice("");
      message.info("魔方罗盘登录成功，正在自动继续更新剩余报表");
      void runProgressiveUpdate(false);
    }
  }, [
    loginWatch.data?.sessions?.compass?.status,
    message,
    runProgressiveUpdate,
    running,
    waitingLogin,
  ]);

  const completedCount = compassDimensions.filter(
    (d) => dimStates[d].stage === "COMPLETE",
  ).length;
  const overallPercent = Math.round(
    compassDimensions.reduce((sum, d) => sum + dimStates[d].percent, 0) /
      compassDimensions.length,
  );

  const handleOpenCompassWindow = async () => {
    try {
      await openLocalSessionWindow("compass");
      setWaitingLogin(true);
    } catch (e) {
      message.error((e as Error).message || "无法打开本机魔方罗盘窗口");
    }
  };

  if (!manage) return null;

  return (
    <>
      <Button
        type="primary"
        icon={<SyncOutlined spin={running} />}
        loading={running}
        onClick={() => {
          const allDone = completedCount === compassDimensions.length;
          void runProgressiveUpdate(allDone || !trackerOpen);
        }}
      >
        {running
          ? `更新中 ${overallPercent}%`
          : waitingLogin
            ? "等待扫码…"
            : "更新数据"}
      </Button>

      {trackerOpen && hubReady && (
        <aside
          className="compass-silent-progress-card"
          role="status"
          aria-live="polite"
        >
          <div className="compass-silent-progress-header">
            <div className="compass-silent-progress-title">
              <SyncOutlined spin={running} />
              <strong>
                {completedCount === compassDimensions.length
                  ? "魔方罗盘数据已更新"
                  : waitingLogin
                    ? "等待魔方罗盘扫码登录"
                    : running
                      ? "正在更新魔方罗盘数据"
                      : "魔方罗盘更新暂停"}
              </strong>
              <span className="compass-silent-progress-pct">
                {overallPercent}%
              </span>
            </div>
            {!running && (
              <Button
                type="text"
                size="small"
                aria-label="收起进度卡片"
                icon={<CloseOutlined />}
                onClick={() => {
                  clearAutoHide();
                  setWaitingLogin(false);
                  setTrackerOpen(false);
                }}
              />
            )}
          </div>

          <Progress
            percent={overallPercent}
            size="small"
            showInfo={false}
            status={
              completedCount === compassDimensions.length
                ? "success"
                : running
                  ? "active"
                  : statusNotice
                    ? "exception"
                    : "normal"
            }
          />

          {statusNotice && (
            <Alert
              type="warning"
              showIcon
              className="compass-silent-progress-alert"
              title={statusNotice}
              action={
                waitingLogin ? (
                  <Button
                    size="small"
                    type="primary"
                    onClick={() => void handleOpenCompassWindow()}
                  >
                    打开登录窗
                  </Button>
                ) : !running ? (
                  <Button
                    size="small"
                    type="primary"
                    onClick={() => void runProgressiveUpdate(false)}
                  >
                    重试
                  </Button>
                ) : null
              }
            />
          )}

          <div className="compass-silent-progress-list">
            {compassDimensions.map((dim) => {
              const st = dimStates[dim];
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
      )}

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
                href="/downloads/xuti-desktop.zip"
                download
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
