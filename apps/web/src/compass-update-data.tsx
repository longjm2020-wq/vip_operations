import { useState } from "react";
import { Alert, App, Button, Modal, Progress, Space, Tag } from "antd";
import {
  DesktopOutlined,
  DownloadOutlined,
  SyncOutlined,
} from "@ant-design/icons";
import { useQuery } from "@tanstack/react-query";
import { api, queryClient } from "./api";
import {
  canUseLocalSessionHub,
  isDesktopClient,
  runLocalCompassDownload,
} from "./desktop-client";
import { LocalSessionBadge } from "./local-session-badge";
import { readWorkbook } from "./sheet-excel";
import {
  compassDimensions,
  compassLabels,
  normalizeCompassWorkbook,
  type CompassDimension,
} from "../../../packages/contracts/src/compass-analytics";
import type { CompassUpdateStatusView } from "../../../packages/contracts/src/compass-update";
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
 * 唯品会魔方罗盘数据更新组件（纯桌面端本机 WebView2 + 后台低频保活模式，无云端会话依赖）。
 */
export function CompassUpdateData({ manage }: { manage: boolean }) {
  const { message } = App.useApp();
  const [open, setOpen] = useState(false);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState("");
  const [dimStates, setDimStates] =
    useState<Record<CompassDimension, DimProgressState>>(initialDimState);

  const inDesktop = isDesktopClient();
  const hubReady = canUseLocalSessionHub();

  const status = useQuery<CompassUpdateStatusView>({
    queryKey: ["compass-update-status"],
    queryFn: async () => (await api("/analytics/compass/updates")).data,
    enabled: open,
    staleTime: 30000,
  });

  const targetRange = status.data?.target;

  const setDim = (dim: CompassDimension, next: DimProgressState) => {
    setDimStates((prev) => ({ ...prev, [dim]: next }));
  };

  /** 执行本机 WebView2 下载三张近 30 天报表并前端解析分块入库闭环。 */
  async function startLocalUpdate() {
    setOpen(true);
    setError("");
    if (running) return;
    if (!hubReady) {
      setError(
        inDesktop
          ? "当前 XUTI 桌面端版本较旧，请升级至 v1.10.0+ 后更新罗盘数据"
          : "魔方罗盘已升级为桌面端本机持久化模式，请在 XUTI 桌面端打开并更新",
      );
      return;
    }

    setRunning(true);
    setDimStates({
      style: { stage: "DOWNLOADING", percent: 15, note: "等待本机罗盘下载…" },
      article: { stage: "DOWNLOADING", percent: 10, note: "等待本机罗盘下载…" },
      barcode: { stage: "DOWNLOADING", percent: 5, note: "等待本机罗盘下载…" },
    });

    try {
      const dl = await runLocalCompassDownload(["style", "article", "barcode"]);
      if (dl.status !== "OK" || !dl.reports?.length) {
        const note =
          dl.note ||
          "请在本机弹出的魔方罗盘窗口完成扫码登录或安全验证，再点击「继续更新」";
        setError(note);
        message.warning(note);
        setDimStates(initialDimState());
        return;
      }

      for (const item of dl.reports) {
        const dim = item.dimension;
        setDim(dim, {
          stage: "PARSING",
          percent: 40,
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
            `按${compassLabels[dim]}报表不是单工作表原始文件，请重新下载`,
          );
        }
        const report = normalizeCompassWorkbook(sheets[0].rows, item.fileName);
        if (report.dimension !== dim) {
          throw new Error(`下载的报表维度与按${compassLabels[dim]}不一致`);
        }

        setDim(dim, {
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
            const pct = Math.min(92, 60 + Math.round(((offset + slice.length) / total) * 32));
            setDim(dim, {
              stage: "IMPORTING",
              percent: pct,
              note: `已导入 ${Math.min(offset + slice.length, total).toLocaleString("zh-CN")} / ${total.toLocaleString("zh-CN")} 行`,
            });
          }
          await api(`/analytics/compass/imports/${importId}/finish`, "POST", {});
        }

        setDim(dim, {
          stage: "COMPLETE",
          percent: 100,
          note: `已核验导入（${report.startDate} 至 ${report.endDate}，共 ${report.records.length.toLocaleString("zh-CN")} 行）`,
        });
      }

      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["compass-dashboard"] }),
        queryClient.invalidateQueries({ queryKey: ["compass-ai-report"] }),
        queryClient.invalidateQueries({ queryKey: ["compass-update-status"] }),
        queryClient.invalidateQueries({ queryKey: ["local-session-hub-status"] }),
      ]);
      message.success("本机魔方罗盘三张报表已核验入库，经营分析已刷新");
    } catch (e) {
      const msg = (e as Error).message || "魔方罗盘本机更新未完成";
      setError(msg);
      message.error(msg);
    } finally {
      setRunning(false);
    }
  }

  const completedCount = compassDimensions.filter(
    (d) => dimStates[d].stage === "COMPLETE",
  ).length;
  const overallPercent = Math.round(
    compassDimensions.reduce((sum, d) => sum + dimStates[d].percent, 0) /
      compassDimensions.length,
  );

  if (!manage) return null;

  return (
    <>
      <Button
        type="primary"
        icon={<SyncOutlined spin={running} />}
        loading={running}
        onClick={() => setOpen(true)}
      >
        更新数据
      </Button>
      <Modal
        title="更新唯品会魔方罗盘数据（本机桌面端持久化）"
        open={open}
        width={680}
        onCancel={() => !running && setOpen(false)}
        footer={
          <Space wrap>
            <Button disabled={running} onClick={() => setOpen(false)}>
              关闭
            </Button>
            {hubReady && (
              <Button
                type="primary"
                icon={<SyncOutlined spin={running} />}
                loading={running}
                onClick={() => void startLocalUpdate()}
              >
                {running
                  ? "本机更新中…"
                  : completedCount === 3
                    ? "重新更新"
                    : error
                      ? "继续更新"
                      : "开始本机更新"}
              </Button>
            )}
          </Space>
        }
      >
        <Space orientation="vertical" size={14} style={{ width: "100%" }}>
          <Alert
            type="info"
            showIcon
            title="本机 WebView2 持久会话 + 后台低频保活"
            description={
              targetRange
                ? `目标统计区间：${targetRange.startDate} 至 ${targetRange.endDate}（连续近30天）。罗盘登录态仅保存在本机桌面端并后台低频自动续期，已移除云端登录托管。`
                : "罗盘登录态仅保存在本机桌面端并后台低频自动续期，已移除云端登录托管。"
            }
          />

          <LocalSessionBadge platform="compass" />

          {!hubReady && (
            <Alert
              type="warning"
              showIcon
              icon={<DesktopOutlined />}
              title={
                inDesktop
                  ? "请升级至 XUTI 桌面端 v1.10.0+ 以启用本机罗盘更新"
                  : "请在 XUTI 桌面端中执行魔方罗盘数据更新"
              }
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
          )}

          {error && <Alert type="warning" showIcon title={error} />}

          <Progress
            percent={overallPercent}
            status={
              completedCount === 3
                ? "success"
                : running
                  ? "active"
                  : error
                    ? "exception"
                    : "normal"
            }
          />

          <Space orientation="vertical" size={10} style={{ width: "100%" }}>
            {compassDimensions.map((dim) => {
              const st = dimStates[dim];
              return (
                <section key={dim} className="compass-update-report">
                  <div className="compass-update-report-heading">
                    <strong>按{compassLabels[dim]}（近30天）</strong>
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
                        ? "已核验入库"
                        : st.stage === "DOWNLOADING"
                          ? "本机下载中"
                          : st.stage === "PARSING"
                            ? "解析校验中"
                            : st.stage === "IMPORTING"
                              ? "分块入库中"
                              : "待执行"}
                    </Tag>
                  </div>
                  <Progress
                    percent={st.percent}
                    size="small"
                    status={
                      st.stage === "COMPLETE"
                        ? "success"
                        : running && st.stage !== "IDLE"
                          ? "active"
                          : "normal"
                    }
                  />
                  <p className="compass-update-report-note secondary">
                    {st.note}
                  </p>
                </section>
              );
            })}
          </Space>
        </Space>
      </Modal>
    </>
  );
}
