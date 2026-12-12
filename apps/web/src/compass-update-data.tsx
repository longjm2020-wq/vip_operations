import { useCallback, useEffect, useRef, useState } from "react";
import { Alert, App, Button, Modal } from "antd";
import {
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
  runLocalCompassDownload,
} from "./desktop-client";
import { readWorkbook } from "./sheet-excel";
import {
  compassLabels,
  normalizeCompassWorkbook,
} from "../../../packages/contracts/src/compass-analytics";
import "./compass-update-data.css";

const SILENT_UPDATE_MSG_KEY = "compass-silent-update";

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
 * 唯品会魔方罗盘数据更新组件（桌面端本机 WebView2 全静默后台更新模式，不弹进度面板）。
 */
export function CompassUpdateData({ manage }: { manage: boolean }) {
  const { message } = App.useApp();
  const [installGuideOpen, setInstallGuideOpen] = useState(false);
  const [running, setRunning] = useState(false);
  const [waitingLogin, setWaitingLogin] = useState(false);
  const [buttonHint, setButtonHint] = useState("");
  const runningRef = useRef(false);
  const unmountedRef = useRef(false);

  const inDesktop = isDesktopClient();
  const hubReady = canUseLocalSessionHub();

  useEffect(() => {
    unmountedRef.current = false;
    return () => {
      unmountedRef.current = true;
      message.destroy(SILENT_UPDATE_MSG_KEY);
    };
  }, [message]);

  /** 仅在等待用户扫码/安全验证时低频查询桌面端纯内存会话状态，扫码成功后自动继续后台静默更新。 */
  const loginWatch = useQuery({
    queryKey: ["local-session-hub-status"],
    queryFn: () => getLocalSessionsStatus(),
    enabled: hubReady && waitingLogin && !running,
    refetchInterval: 2500,
    retry: false,
  });

  /** 在后台静默下载三张近 30 天报表并完成前端解析与分块入库闭环（不弹进度面板）。 */
  const startSilentUpdate = useCallback(async () => {
    if (runningRef.current) return;
    if (!hubReady) {
      setInstallGuideOpen(true);
      return;
    }

    runningRef.current = true;
    setRunning(true);
    setWaitingLogin(false);
    setButtonHint("下载报表中…");
    message.open({
      key: SILENT_UPDATE_MSG_KEY,
      type: "loading",
      content: "正在后台静默更新魔方罗盘数据…",
      duration: 0,
    });

    try {
      const dl = await runLocalCompassDownload(["style", "article", "barcode"]);
      if (unmountedRef.current) return;

      if (dl.status !== "OK" || !dl.reports?.length) {
        const needsLoginOrVerify =
          dl.status === "LOGIN_REQUIRED" || dl.status === "VERIFICATION_REQUIRED";
        if (needsLoginOrVerify) {
          setWaitingLogin(true);
        }
        const note =
          dl.note ||
          (needsLoginOrVerify
            ? "请在本机弹出的魔方罗盘窗口完成扫码登录或安全验证，完成后窗口会自动收起并继续后台更新"
            : "魔方罗盘后台更新暂未完成，请稍后重试");
        message.warning({
          key: SILENT_UPDATE_MSG_KEY,
          content: note,
          duration: 5,
        });
        void queryClient.invalidateQueries({ queryKey: ["local-session-hub-status"] });
        return;
      }

      for (const item of dl.reports) {
        const dim = item.dimension;
        const dimLabel = compassLabels[dim];
        setButtonHint(`解析${dimLabel}…`);
        message.open({
          key: SILENT_UPDATE_MSG_KEY,
          type: "loading",
          content: `正在后台解析按${dimLabel}报表…`,
          duration: 0,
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

        setButtonHint(`入库${dimLabel}…`);
        message.open({
          key: SILENT_UPDATE_MSG_KEY,
          type: "loading",
          content: `正在后台导入按${dimLabel}报表（${report.records.length.toLocaleString("zh-CN")} 行）…`,
          duration: 0,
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
          }
          await api(`/analytics/compass/imports/${importId}/finish`, "POST", {});
        }
      }

      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["compass-dashboard"] }),
        queryClient.invalidateQueries({ queryKey: ["compass-ai-report"] }),
        queryClient.invalidateQueries({ queryKey: ["compass-update-status"] }),
        queryClient.invalidateQueries({ queryKey: ["local-session-hub-status"] }),
      ]);
      if (!unmountedRef.current) {
        message.success({
          key: SILENT_UPDATE_MSG_KEY,
          content: "魔方罗盘三张报表已静默更新入库，经营分析已刷新",
          duration: 4,
        });
      }
    } catch (e) {
      const msg = (e as Error).message || "魔方罗盘后台更新未完成，请稍后重试";
      if (!unmountedRef.current) {
        message.error({
          key: SILENT_UPDATE_MSG_KEY,
          content: msg,
          duration: 5,
        });
      }
    } finally {
      runningRef.current = false;
      if (!unmountedRef.current) {
        setRunning(false);
        setButtonHint("");
      }
    }
  }, [hubReady, message]);

  useEffect(() => {
    if (!waitingLogin || running) return;
    if (loginWatch.data?.sessions?.compass?.status === "READY") {
      setWaitingLogin(false);
      void startSilentUpdate();
    }
  }, [loginWatch.data?.sessions?.compass?.status, running, startSilentUpdate, waitingLogin]);

  if (!manage) return null;

  return (
    <>
      <Button
        type="primary"
        icon={<SyncOutlined spin={running} />}
        loading={running}
        onClick={() => void startSilentUpdate()}
      >
        {running ? buttonHint || "后台更新中…" : waitingLogin ? "等待扫码…" : "更新数据"}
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
                ? "请升级至 XUTI 桌面端 v1.10.1+ 以启用后台静默更新"
                : "魔方罗盘已升级为桌面端本机持久化静默更新模式"
            }
            description="安装或升级 XUTI 桌面端后，点击「更新数据」将直接在后台静默完成三张报表下载与入库，无需弹出进度面板。"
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
