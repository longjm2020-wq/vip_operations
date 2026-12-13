import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { Alert, App, Button, Space, Tag, Typography } from "antd";
import {
  DownloadOutlined,
  DesktopOutlined,
  ReloadOutlined,
} from "@ant-design/icons";
import { api } from "./api";
import {
  desktopClientRequest,
  isDesktopClient,
  type DesktopClientState,
} from "./desktop-client";
import { desktopReceiverProblem, macCopyExample } from "./desktop-setup";
import type { DesktopState } from "../../../packages/contracts/src/assistant-desktop";
import { AssistantDesktopTaskCard } from "./assistant-desktop-task-card";

export function AssistantDesktopPanel({
  collapseTools,
  open,
  data,
  client,
  clientError,
  error,
  refresh,
  choose,
  compose,
  connectLocal,
  connecting = false,
  disabled = false,
  setupNote = "",
  selectedId,
  preferredId,
  automatic = false,
}: {
  collapseTools?: ReactNode;
  open: boolean;
  data?: DesktopState;
  client?: DesktopClientState;
  clientError?: string;
  error: string;
  refresh: () => Promise<unknown>;
  choose: (id: string) => void;
  compose: () => void;
  connectLocal: () => void;
  connecting?: boolean;
  disabled?: boolean;
  setupNote?: string;
  selectedId?: string;
  preferredId?: string;
  automatic?: boolean;
}) {
  const { message } = App.useApp();
  const panelRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!open) return;
    const scroller = panelRef.current?.closest<HTMLElement>(
      ".workspace-tool-panels, .ant-drawer-body",
    );
    if (scroller) scroller.scrollTop = 0;
  }, [open]);
  const [pair, setPair] = useState<{ code: string; expiresAt: string } | null>(
    null,
  );
  const [busy, setBusy] = useState("");
  const native = isDesktopClient();
  const installedVersion = native ? window.xutiDesktop?.version : undefined;
  const { data: latestVersion } = useQuery({
    queryKey: ["desktop-release-latest"],
    queryFn: async ({ signal }) => {
      const res = await fetch("/downloads/xuti-desktop-release.json", {
        cache: "no-store",
        credentials: "omit",
        redirect: "error",
        signal,
      });
      if (!res.ok) return null;
      const body = (await res.json()) as { version?: unknown };
      return typeof body?.version === "string" ? body.version : null;
    },
    staleTime: 10 * 60 * 1000,
    retry: false,
  });
  const localId = client?.connected ? client.deviceId : undefined;
  const local = data?.devices.find((d) => d.id === localId);
  const selected = data?.devices.find((d) => d.id === selectedId);
  const problem =
    clientError ||
    (local ? desktopReceiverProblem(local, client) : client?.engineError);
  const localAuthorized =
    local?.crossWindowAuthorized && client?.authorized === true;
  const composingOnLocal = !!localAuthorized && selectedId === localId;
  const showComposer =
    !!selected &&
    !desktopReceiverProblem(selected, client) &&
    (!native ||
      selected.platform === "macos" ||
      (composingOnLocal && !problem));
  async function run(key: string, fn: () => Promise<unknown>) {
    if (busy) return;
    setBusy(key);
    try {
      await fn();
      await refresh();
    } catch (e) {
      message.error((e as Error).message);
    } finally {
      setBusy("");
    }
  }
  return (
    <div className="assistant-desktop-panel" ref={panelRef}>
      <div className="assistant-desktop-heading">
        <h3>
          <DesktopOutlined /> 我的电脑
        </h3>
        <Space>
          <Button size="small" icon={<ReloadOutlined />} onClick={refresh}>
            刷新
          </Button>
          {collapseTools}
        </Space>
      </div>
      <p>
        {selected?.platform === "macos"
          ? `在小序输入框写明源文件和目标目录，例如“${macCopyExample}”。结果会显示在这条指令的任务卡中。`
          : automatic
            ? "在小序输入框发送「在我的电脑上切换到已打开的记事本窗口」。任务进度会显示在对话里。"
            : "选择执行任务的电脑。Windows 可操作网页和应用，Mac 可在 Finder 复制文件。"}
      </p>
      {(native || !data?.devices.length) && (
        <Alert
          type={problem ? "warning" : "info"}
          showIcon
          title={
            native
              ? problem
                ? "本机暂时无法接收任务"
                : localAuthorized
                  ? "本机已连接并记住授权"
                  : local
                    ? "本机已连接，尚未授权"
                    : "连接本机"
              : "使用小序桌面端"
          }
          description={
            native
              ? problem ||
                (localAuthorized
                  ? composingOnLocal
                    ? "可直接在小序输入框下达本机指令。"
                    : "点击「使用我的电脑」将本机选为执行设备。"
                  : "点击下方按钮，在本机弹窗确认后即可使用。授权会记住，可随时撤销。")
              : "Windows 电脑运行安装包即可自动配置，登录后点「使用我的电脑」。Mac 用户在「其他连接方式与客户端更新」生成配对码，输入 Finder 助手后点「开始接单」，选择允许操作的文件夹。"
          }
        />
      )}
      <Space wrap style={{ margin: "16px 0" }}>
        {showComposer && (
          <Button
            type="primary"
            disabled={!!busy || disabled}
            onClick={compose}
          >
            下达指令
          </Button>
        )}
        {native && (
          <>
            {!showComposer && (!localAuthorized || !composingOnLocal) && (
              <Button
                loading={connecting}
                disabled={!!busy || disabled || client?.engineReady === false}
                onClick={connectLocal}
              >
                使用我的电脑
              </Button>
            )}
            <Button
              onClick={() =>
                void run("native-tasks", () =>
                  desktopClientRequest("show-tasks"),
                )
              }
              disabled={!!busy}
            >
              打开电脑任务
            </Button>
          </>
        )}
        {!native && !data?.devices.length && (
          <>
            <Button
              href="/downloads/xuti-setup.exe"
              download
              icon={<DownloadOutlined />}
            >
              {latestVersion
                ? `下载 Windows 桌面端 · 自动安装 (v${latestVersion})`
                : "下载 Windows 桌面端 · 自动安装"}
            </Button>
            <Button
              href="/downloads/xuti-finder-macos.zip"
              download
              icon={<DownloadOutlined />}
            >
              下载 Mac Finder 助手
            </Button>
          </>
        )}
      </Space>
      {setupNote && <Alert type="info" showIcon title={setupNote} />}
      <details>
        <summary>其他连接方式与客户端更新</summary>
        {(installedVersion || latestVersion) && (
          <Typography.Text
            type="secondary"
            style={{ display: "block", fontSize: 12, marginBottom: 8 }}
          >
            {installedVersion
              ? `当前客户端 v${installedVersion}${latestVersion ? ` · 线上最新 v${latestVersion}` : ""}${latestVersion && installedVersion === latestVersion ? "（已对齐最新，后续支持应用内平滑升级）" : ""}`
              : `线上最新 Windows 桌面端 v${latestVersion}（安装后支持应用内平滑升级）`}
          </Typography.Text>
        )}
        <Button href="/downloads/xuti-setup.exe" download icon={<DownloadOutlined />}>
          Windows 自动安装包
        </Button>
        <Button
          href="/downloads/xuti-desktop.zip"
          download
          icon={<DownloadOutlined />}
        >
          {latestVersion
            ? `下载新版桌面端 ZIP (v${latestVersion})`
            : "下载新版桌面端 ZIP"}
        </Button>
        {(native || !!data?.devices.length) && (
          <Button
            href="/downloads/xuti-finder-macos.zip"
            download
            icon={<DownloadOutlined />}
          >
            下载 Mac Finder 助手
          </Button>
        )}
        <Button
          loading={busy === "pair"}
          disabled={!!busy || disabled}
          onClick={() =>
            void run("pair", async () =>
              setPair(
                (await api("/my-workspace/assistant/desktop/pair-code", "POST"))
                  .data,
              ),
            )
          }
        >
          生成配对码
        </Button>
        {pair && (
          <Alert
            showIcon
            type="info"
            title="请在自己的 Windows 桌面端或 Mac Finder 助手中输入配对码，10 分钟内有效"
            description={
              <>
                <Typography.Text copyable={{ text: pair.code }} code>
                  {pair.code}
                </Typography.Text>
                <div>
                  有效至 {new Date(pair.expiresAt).toLocaleTimeString()}
                </div>
              </>
            }
          />
        )}
      </details>
      {error && <Alert type="error" title={error} />}
      {!!data?.devices.length && <h4>选择我的电脑</h4>}
      {data?.devices.map((d) => (
        <div className="assistant-desktop-item" key={d.id}>
          <strong>{d.name}</strong>
          {d.platform === "macos" && <Tag>macOS · Finder</Tag>}
          <Tag color={d.online ? "processing" : undefined}>
            {!d.online
              ? "离线"
              : d.engineReady === false ||
                  (d.id === localId && client?.engineReady === false)
                ? "在线 · 未接收任务"
                : d.engineReady === true
                  ? "在线 · 可接收任务"
                  : "在线 · 接单待确认"}
          </Tag>
          <Tag color={d.crossWindowAuthorized ? "blue" : undefined}>
            {d.platform === "macos"
              ? d.crossWindowAuthorized ? "已授权 Finder" : "等待 Finder 授权"
              : d.crossWindowAuthorized ? "已记住跨窗口授权" : "逐次允许"}
          </Tag>
          {d.localPythonWorker && (
            <Tag
              color={
                d.localPythonEnv?.ready
                  ? "green"
                  : d.localPythonEnv?.status === "installing"
                    ? "processing"
                    : d.localPythonEnv?.status === "error"
                      ? "error"
                      : "gold"
              }
            >
              {d.localPythonEnv?.ready
                ? `Python 修图/剪辑已就绪${d.localPythonEnv.pythonVersion ? ` (${d.localPythonEnv.pythonVersion})` : ""}${d.localPythonEnv.cpuCores ? ` · ${Math.min(8, d.localPythonEnv.cpuCores)}核并行` : ""}${d.localPythonEnv.hwEncoder && d.localPythonEnv.hwEncoder !== "libx264" ? ` · ${d.localPythonEnv.hwEncoder.toUpperCase()}` : ""}`
                : d.localPythonEnv?.status === "installing"
                  ? "正在自动配置 Python 环境…"
                  : d.localPythonEnv?.status === "error"
                    ? "Python 环境配置失败"
                    : "Python 环境待配置"}
            </Tag>
          )}
          {selectedId === d.id && (
            <Tag color="blue">
              {automatic && preferredId === d.id ? "常用电脑" : "当前执行电脑"}
            </Tag>
          )}
          {(selectedId !== d.id || (automatic && preferredId !== d.id)) && (
            <Space>
              <Button
                size="small"
                disabled={
                  !!desktopReceiverProblem(d, client) || !!busy || disabled
                }
                onClick={() => choose(d.id)}
              >
                {automatic ? "设为常用电脑" : "在这台电脑执行"}
              </Button>
            </Space>
          )}
          <details className="assistant-desktop-management">
            <summary>管理连接与授权</summary>
            <Space wrap>
              <Button
                size="small"
                disabled={!!busy || connecting}
                onClick={() =>
                  void run(d.id, async () => {
                    await api(
                      `/my-workspace/assistant/desktop/devices/${d.id}/revoke`,
                      "POST",
                    );
                  })
                }
              >
                断开
              </Button>
              {d.crossWindowAuthorized && (
                <Button
                  size="small"
                  disabled={!!busy || connecting}
                  onClick={() =>
                    void run(`authorization-${d.id}`, async () => {
                      await api(
                        `/my-workspace/assistant/desktop/devices/${d.id}/authorization/revoke`,
                        "POST",
                      );
                      message.success(d.platform === "macos"
                        ? "Finder 授权已撤销，当前电脑任务已暂停"
                        : "跨窗口授权已撤销，当前电脑任务已暂停");
                    })
                  }
                >
                  {d.platform === "macos" ? "撤销 Finder 授权" : "撤销跨窗口授权"}
                </Button>
              )}
              {d.localPythonWorker && d.online && !d.localPythonEnv?.ready && (
                <Button
                  size="small"
                  loading={busy === `setup-python-${d.id}`}
                  disabled={!!busy || connecting}
                  onClick={() =>
                    void run(`setup-python-${d.id}`, async () => {
                      await api(
                        `/my-workspace/assistant/desktop/devices/${d.id}/setup-python`,
                        "POST",
                      );
                      message.success(
                        "已向桌面端发送自动配置指令，将在后台安装 Python / OpenCV / FFmpeg 运行环境",
                      );
                    })
                  }
                >
                  一键自动配置 Python 环境
                </Button>
              )}
            </Space>
            {d.localPythonWorker && d.localPythonEnv?.stage && (
              <div style={{ marginTop: 6, fontSize: 12, color: "#666" }}>
                {d.localPythonEnv.stage}
                {d.localPythonEnv.error ? `（${d.localPythonEnv.error}）` : ""}
              </div>
            )}
          </details>
        </div>
      ))}
      {data && (data.devices.length > 0 || data.tasks.length > 0) && (
        <details className="assistant-desktop-task-list">
          <summary>操作任务</summary>
          {data.tasks.length === 0 && <p>暂无电脑任务</p>}
          {data.tasks.map((task) => (
            <AssistantDesktopTaskCard
              key={task.id}
              task={task}
              device={data.devices.find(
                (device) => device.id === task.deviceId,
              )}
              localDeviceId={localId}
              refresh={refresh}
            />
          ))}
          {data.devices.length > 0 && (
            <p className="assistant-desktop-note">
              保持执行设备和客户端运行。可在任务卡暂停或停止，Mac 用户也可在 Finder 助手点「停止接单」。Windows 的紧急停止快捷键见本机「电脑任务」。
              {client?.stopShortcut && `本机快捷键为 ${client.stopShortcut}。`}
              登录、付款、对外发送和删除等操作由你接手。
            </p>
          )}
        </details>
      )}
      {!!data?.scriptJobs?.length && (
        <details className="assistant-desktop-task-list" style={{ marginTop: 12 }}>
          <summary>本机 Python 修图 / 剪辑作业（{data.scriptJobs.length}）</summary>
          {data.scriptJobs.map((job) => (
            <div className="assistant-desktop-item" key={job.id}>
              <div>
                <strong>{job.title}</strong>{" "}
                <Tag
                  color={
                    job.status === "DONE"
                      ? "green"
                      : job.status === "FAILED" || job.status === "CANCELED"
                        ? "red"
                        : "processing"
                  }
                >
                  {job.status} · {job.progress}%
                </Tag>
              </div>
              <div style={{ fontSize: 12, marginTop: 4 }}>{job.stage}</div>
              {job.localOutputDir && (
                <div style={{ fontSize: 12, marginTop: 2, color: "#666" }}>
                  本机输出目录：{job.localOutputDir}
                </div>
              )}
            </div>
          ))}
        </details>
      )}
    </div>
  );
}
