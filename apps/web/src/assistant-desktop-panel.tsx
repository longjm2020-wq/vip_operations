import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { Alert, App, Button, Space, Tag, Typography } from "antd";
import {
  DownloadOutlined,
  DesktopOutlined,
  ReloadOutlined,
} from "@ant-design/icons";
import { api } from "./api";
import {
  canUseDesktopCopilot,
  canUseSkydiveHud,
  clearDesktopGuideOverlay,
  desktopClientRequest,
  hideSkydiveHud,
  isDesktopClient,
  previewDesktopGuideOverlay,
  showSkydiveHud,
  type DesktopClientState,
} from "./desktop-client";
import { desktopReceiverProblem, macCopyExample } from "./desktop-setup";
import {
  desktopExecutionModeHints,
  desktopExecutionModeLabels,
  desktopExecutionModes,
  type DesktopDevice,
  type DesktopExecutionMode,
  type DesktopState,
} from "../../../packages/contracts/src/assistant-desktop";
import { AssistantDesktopTaskCard } from "./assistant-desktop-task-card";
import { AssistantDesktopLiveStream } from "./assistant-desktop-live-stream";
import { SkydiveCompanionCard } from "./skydive-companion-card";

/**
 * 组装单台设备的 Python 环境简短提示与完整悬停详情。
 */
function formatPythonEnvSummary(device: DesktopDevice) {
  const env = device.localPythonEnv;
  if (!device.localPythonWorker) return null;
  if (env?.ready) {
    const details = [
      env.pythonVersion ? `Python ${env.pythonVersion}` : "",
      env.cpuCores ? `${Math.min(8, env.cpuCores)}核并行` : "",
      env.hwEncoder && env.hwEncoder !== "libx264"
        ? env.hwEncoder.toUpperCase()
        : "",
    ]
      .filter(Boolean)
      .join(" · ");
    return {
      label: "修图/剪辑就绪",
      detail: details
        ? `Python 修图/剪辑已就绪 (${details})`
        : "Python 修图/剪辑已就绪",
      tone: "ready" as const,
    };
  }
  if (env?.status === "installing") {
    return {
      label: "正在配置 Python 环境…",
      detail: env.stage || "正在后台自动配置 Python 运行环境",
      tone: "installing" as const,
    };
  }
  if (env?.status === "error") {
    return {
      label: "Python 环境配置失败",
      detail: env.error || env.stage || "Python 环境配置失败",
      tone: "error" as const,
    };
  }
  return {
    label: "Python 环境待配置",
    detail: env?.stage || "可在管理中一键自动配置",
    tone: "pending" as const,
  };
}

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
  executionMode = "drive",
  onChangeExecutionMode,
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
  executionMode?: DesktopExecutionMode;
  onChangeExecutionMode?: (mode: DesktopExecutionMode) => void;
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
  const showConnectLocal =
    native && !showComposer && (!localAuthorized || !composingOnLocal);

  // 按「平台 + 规范化设备名」去重（在线全留；有在线则隐藏同名离线残留；全离线仅保留首选/最新一条），再按状态排序
  const sortedDevices = useMemo(() => {
    const list = data?.devices ?? [];
    const groups = new Map<string, DesktopDevice[]>();
    const order: string[] = [];
    for (const device of list) {
      const normalizedName = device.name.trim().toLowerCase();
      const key = normalizedName
        ? `${device.platform ?? "windows"}::${device.purpose ?? "personal"}::${normalizedName}`
        : `id::${device.id}`;
      let bucket = groups.get(key);
      if (!bucket) {
        bucket = [];
        groups.set(key, bucket);
        order.push(key);
      }
      bucket.push(device);
    }

    const deduped: DesktopDevice[] = [];
    for (const key of order) {
      const bucket = groups.get(key)!;
      if (bucket.length === 1) {
        deduped.push(bucket[0]);
        continue;
      }
      const onlineOnes = bucket.filter((d) => d.online);
      if (onlineOnes.length > 0) {
        deduped.push(...onlineOnes);
      } else {
        const bestOffline = [...bucket].sort((a, b) => {
          const priorityDiff =
            Number(b.id === selectedId) - Number(a.id === selectedId) ||
            Number(b.id === preferredId) - Number(a.id === preferredId) ||
            Number(!!b.crossWindowAuthorized) - Number(!!a.crossWindowAuthorized) ||
            Number(!!b.localPythonEnv?.ready) - Number(!!a.localPythonEnv?.ready);
          if (priorityDiff !== 0) return priorityDiff;
          const seenA = a.lastSeenAt ? new Date(a.lastSeenAt).getTime() : 0;
          const seenB = b.lastSeenAt ? new Date(b.lastSeenAt).getTime() : 0;
          return seenB - seenA;
        })[0];
        deduped.push(bestOffline);
      }
    }

    return deduped.sort((a, b) => {
      const score = (device: DesktopDevice) => {
        if (device.id === selectedId && device.online) return 0;
        if (device.online) return 1;
        if (device.id === selectedId) return 2;
        return 3;
      };
      return score(a) - score(b);
    });
  }, [data?.devices, preferredId, selectedId]);

  const onlineCount = sortedDevices.filter((d) => d.online).length;
  const showOnboardingBanner =
    (!native && !sortedDevices.length) ||
    (native && (!!problem || !localAuthorized || !composingOnLocal));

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
      {/* 极简顶栏：标题、内联连接状态与高频操作合一 */}
      <div className="assistant-desktop-heading">
        <div className="assistant-desktop-title-group">
          <h3>
            <DesktopOutlined /> 我的电脑
          </h3>
          {native && localAuthorized && !problem && (
            <span className="assistant-desktop-inline-status is-online">
              <span className="assistant-desktop-dot is-online" aria-hidden />
              本机已连接
            </span>
          )}
        </div>
        <Space size={6} wrap className="assistant-desktop-header-actions">
          {showComposer && (
            <Button
              size="small"
              type="primary"
              disabled={!!busy || disabled}
              onClick={compose}
            >
              下达指令
            </Button>
          )}
          {showConnectLocal && (
            <Button
              size="small"
              type="primary"
              loading={connecting}
              disabled={!!busy || disabled || client?.engineReady === false}
              onClick={connectLocal}
            >
              使用我的电脑
            </Button>
          )}
          {native && (
            <Button
              size="small"
              onClick={() =>
                void run("native-tasks", () =>
                  desktopClientRequest("show-tasks"),
                )
              }
              disabled={!!busy}
            >
              打开电脑任务
            </Button>
          )}
          <Button
            size="small"
            type="text"
            icon={<ReloadOutlined />}
            onClick={refresh}
          >
            刷新
          </Button>
          {collapseTools}
        </Space>
      </div>

      {/* 仅在 Mac 文件复制场景保留简短用法提示，避免常规状态下文字冗余 */}
      {selected?.platform === "macos" && (
        <p className="assistant-desktop-subtitle">
          在输入框写明源文件和目标目录，例如“{macCopyExample}”。
        </p>
      )}

      {/* 仅在异常、未授权或首次空态时展示紧凑引导/告警条 */}
      {showOnboardingBanner && (
        <Alert
          className="assistant-desktop-alert"
          type={problem ? "warning" : "info"}
          showIcon
          title={
            native
              ? problem
                ? "本机暂时无法接收任务"
                : localAuthorized
                  ? "本机已连接"
                  : local
                    ? "本机已连接，尚未授权"
                    : "连接本机"
              : "使用小序桌面端"
          }
          description={
            native
              ? problem ||
                (localAuthorized
                  ? "点击「使用我的电脑」将本机选为执行设备。"
                  : "点击「使用我的电脑」并在弹窗确认即可使用，授权可随时撤销。")
              : "Windows 运行安装包自动配置，登录后点「使用我的电脑」；Mac 请在下方生成配对码填入 Finder 助手。"
          }
          action={
            !native && !sortedDevices.length ? (
              <Space wrap size={6}>
                <Button
                  size="small"
                  type="primary"
                  href="/downloads/xuti-setup.exe"
                  download="xuti-setup.exe"
                  icon={<DownloadOutlined />}
                >
                  {latestVersion
                    ? `下载 Windows 桌面端 · 自动安装 (v${latestVersion})`
                    : "下载 Windows 桌面端 · 自动安装"}
                </Button>
                <Button
                  size="small"
                  href="/downloads/xuti-finder-macos.zip"
                  download
                  icon={<DownloadOutlined />}
                >
                  下载 Mac Finder 助手
                </Button>
              </Space>
            ) : undefined
          }
        />
      )}

      {/* 状态变更/异常提示条：单行紧凑展示并直接提供重连操作 */}
      {setupNote && (
        <div className="assistant-desktop-notice" role="status">
          <span className="assistant-desktop-dot is-warn" aria-hidden />
          <span className="assistant-desktop-notice-text">{setupNote}</span>
          {native && (
            <Button
              size="small"
              type="link"
              loading={connecting}
              disabled={!!busy || disabled}
              onClick={connectLocal}
            >
              重新连接
            </Button>
          )}
        </div>
      )}

      {error && (
        <Alert
          className="assistant-desktop-alert"
          type="error"
          showIcon
          title={error}
        />
      )}

      {/* 桌面副驾四级操控模式（Freefall / Dive Makeup / UFO2 融合） */}
      {onChangeExecutionMode && (
        <section
          className="assistant-desktop-section"
          style={{
            padding: "10px 12px",
            borderRadius: 10,
            border: "1px solid rgba(56, 189, 248, 0.22)",
            background: "rgba(15, 23, 42, 0.35)",
          }}
        >
          <div className="assistant-desktop-section-head" style={{ marginBottom: 8 }}>
            <h4 style={{ margin: 0 }}>Computer Use · 电脑操作</h4>
            <Space size={4} wrap>
              <Tag color="green" style={{ marginInlineEnd: 0 }}>
                动态窗口追踪
              </Tag>
              <Tag color="blue" style={{ marginInlineEnd: 0 }}>
                本机实时 OCR+UIA
              </Tag>
              <Tag color="cyan" style={{ marginInlineEnd: 0 }}>
                Esc 急停
              </Tag>
              <Tag color="geekblue" style={{ marginInlineEnd: 0 }}>
                Ctrl+Shift+Space 语音看屏
              </Tag>
            </Space>
          </div>
          <Space size={6} wrap style={{ marginBottom: 6 }}>
            {desktopExecutionModes.map((mode) => (
              <Button
                key={mode}
                size="small"
                type={executionMode === mode ? "primary" : "default"}
                onClick={() => onChangeExecutionMode(mode)}
              >
                {desktopExecutionModeLabels[mode]}
              </Button>
            ))}
          </Space>
          <p
            style={{
              margin: 0,
              fontSize: 12,
              lineHeight: 1.5,
              opacity: 0.82,
            }}
          >
            {desktopExecutionModeHints[executionMode]}
          </p>
          {canUseDesktopCopilot() && (
            <Space size={6} wrap style={{ marginTop: 8 }}>
              {canUseSkydiveHud() && (
                <>
                  <Button
                    size="small"
                    type="primary"
                    onClick={() => {
                      try {
                        void showSkydiveHud().catch((e: Error) => message.error(e.message));
                      } catch (e) {
                        message.error((e as Error).message);
                      }
                    }}
                  >
                    唤出实况悬浮条
                  </Button>
                  <Button
                    size="small"
                    onClick={() => void hideSkydiveHud()}
                  >
                    隐藏悬浮条
                  </Button>
                </>
              )}
              <Button
                size="small"
                onClick={() =>
                  void previewDesktopGuideOverlay().then(
                    () => message.success("已在屏幕中央弹出透明穿透引导框（3.5 秒）"),
                    (e: Error) => message.error(e.message),
                  )
                }
              >
                测试引导框
              </Button>
              <Button
                size="small"
                onClick={() => void clearDesktopGuideOverlay()}
              >
                清除引导
              </Button>
              <Button
                size="small"
                type="text"
                onClick={() =>
                  void navigator.clipboard
                    ?.writeText("XutiDesktop.exe --mcp-stdio")
                    .then(
                      () => message.success("已复制本机受控 MCP stdio 启动参数"),
                      () => message.error("复制失败，请手动输入：XutiDesktop.exe --mcp-stdio"),
                    )
                }
              >
                复制 MCP 桥接命令
              </Button>
            </Space>
          )}
          <AssistantDesktopLiveStream
            deviceId={localId}
            activeTask={data?.tasks.find((t) =>
              ["WAITING", "RUNNING", "PAUSED", "NEEDS_USER"].includes(t.status),
            )}
            onTaskChanged={() => refresh()}
          />
          <SkydiveCompanionCard />
        </section>
      )}

      {/* 主体：精简设备列表 */}
      {!!sortedDevices.length && (
        <section className="assistant-desktop-section">
          <div className="assistant-desktop-section-head">
            <h4>选择我的电脑</h4>
            <span className="assistant-desktop-count">
              {onlineCount} 台在线 / 共 {sortedDevices.length} 台
            </span>
          </div>
          <div className="assistant-desktop-list">
            {sortedDevices.map((d) => {
              const isSelected = selectedId === d.id;
              const isPreferred = automatic && preferredId === d.id;
              const statusText = !d.online
                ? "离线"
                : d.engineReady === false ||
                    (d.id === localId && client?.engineReady === false)
                  ? "在线 · 未接收任务"
                  : d.engineReady === true
                    ? "在线 · 可接收任务"
                    : "在线 · 接单待确认";
              const authText =
                d.platform === "macos"
                  ? d.crossWindowAuthorized
                    ? "已授权 Finder"
                    : "等待 Finder 授权"
                  : d.crossWindowAuthorized
                    ? "已记住跨窗口授权"
                    : "逐次允许";
              const pythonSummary = formatPythonEnvSummary(d);
              const receiverProblem = desktopReceiverProblem(d, client);
              const showChooseBtn =
                selectedId !== d.id || (automatic && preferredId !== d.id);

              return (
                <div
                  className={`assistant-desktop-item${d.online ? " is-online" : " is-offline"}${isSelected ? " is-selected" : ""}`}
                  key={d.id}
                >
                  <div className="assistant-desktop-item-head">
                    <div className="assistant-desktop-item-title">
                      <span
                        className={`assistant-desktop-dot${d.online ? " is-online" : " is-offline"}`}
                        aria-hidden
                      />
                      <strong>{d.name}</strong>
                      {d.platform === "macos" && (
                        <span className="assistant-desktop-chip">
                          macOS · Finder
                        </span>
                      )}
                      {d.somCapable && (
                        <Tag color="blue" style={{ marginInlineEnd: 0 }}>
                          SoM 精准定位
                        </Tag>
                      )}
                      {d.guideOverlayCapable && (
                        <Tag color="green" style={{ marginInlineEnd: 0 }}>
                          透明引导层
                        </Tag>
                      )}
                      {isSelected && (
                        <span className="assistant-desktop-chip is-primary">
                          {isPreferred ? "常用电脑" : "当前执行电脑"}
                        </span>
                      )}
                    </div>
                    {showChooseBtn && (
                      <Button
                        size="small"
                        className="assistant-desktop-choose-btn"
                        disabled={!!receiverProblem || !!busy || disabled}
                        onClick={() => choose(d.id)}
                      >
                        {automatic ? "设为常用电脑" : "在这台电脑执行"}
                      </Button>
                    )}
                  </div>

                  <div className="assistant-desktop-item-meta">
                    <span
                      className={
                        d.online ? "assistant-desktop-meta-online" : undefined
                      }
                    >
                      {statusText}
                    </span>
                    <span className="assistant-desktop-sep" aria-hidden>
                      ·
                    </span>
                    <span>{authText}</span>
                    {pythonSummary && (
                      <>
                        <span className="assistant-desktop-sep" aria-hidden>
                          ·
                        </span>
                        <span
                          className={`assistant-desktop-meta-python is-${pythonSummary.tone}`}
                          title={pythonSummary.detail}
                        >
                          {pythonSummary.label}
                        </span>
                      </>
                    )}
                  </div>

                  <details className="assistant-desktop-management">
                    <summary>管理连接与授权</summary>
                    <div className="assistant-desktop-management-body">
                      <Space wrap size={6}>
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
                                message.success(
                                  d.platform === "macos"
                                    ? "Finder 授权已撤销，当前电脑任务已暂停"
                                    : "跨窗口授权已撤销，当前电脑任务已暂停",
                                );
                              })
                            }
                          >
                            {d.platform === "macos"
                              ? "撤销 Finder 授权"
                              : "撤销跨窗口授权"}
                          </Button>
                        )}
                        {d.localPythonWorker &&
                          d.online &&
                          !d.localPythonEnv?.ready && (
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
                      {pythonSummary && (
                        <div className="assistant-desktop-env-detail">
                          {pythonSummary.detail}
                          {d.localPythonEnv?.stage &&
                          d.localPythonEnv.stage !== pythonSummary.detail
                            ? ` · ${d.localPythonEnv.stage}`
                            : ""}
                          {d.localPythonEnv?.error
                            ? `（${d.localPythonEnv.error}）`
                            : ""}
                        </div>
                      )}
                    </div>
                  </details>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* 底部统一收拢低频折叠区：任务记录、连接与更新、Python 作业 */}
      <div className="assistant-desktop-footer">
        {data && (data.devices.length > 0 || data.tasks.length > 0) && (
          <details className="assistant-desktop-task-list assistant-desktop-collapse">
            <summary>操作任务</summary>
            <div className="assistant-desktop-collapse-body">
              {data.tasks.length === 0 && (
                <p className="assistant-desktop-empty">暂无电脑任务</p>
              )}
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
                  {client?.stopShortcut &&
                    `本机快捷键为 ${client.stopShortcut}。`}
                  登录、付款、对外发送和删除等操作由你接手。
                </p>
              )}
            </div>
          </details>
        )}

        <details className="assistant-desktop-collapse">
          <summary>其他连接方式与客户端更新</summary>
          <div className="assistant-desktop-collapse-body">
            {(installedVersion || latestVersion) && (
              <Typography.Text
                type="secondary"
                className="assistant-desktop-version-note"
              >
                {installedVersion
                  ? `当前客户端 v${installedVersion}${latestVersion ? ` · 线上最新 v${latestVersion}` : ""}${latestVersion && installedVersion === latestVersion ? "（已对齐最新，后续支持应用内平滑升级）" : ""}`
                  : `线上最新 Windows 桌面端 v${latestVersion}（安装后支持应用内平滑升级）`}
              </Typography.Text>
            )}
            <Space wrap size={8}>
              <Button
                size="small"
                href="/downloads/xuti-setup.exe"
                download="xuti-setup.exe"
                icon={<DownloadOutlined />}
              >
                {latestVersion
                  ? `下载新版桌面端安装版 (v${latestVersion})`
                  : "下载新版桌面端安装版"}
              </Button>
              {(native || !!sortedDevices.length) && (
                <Button
                  size="small"
                  href="/downloads/xuti-finder-macos.zip"
                  download
                  icon={<DownloadOutlined />}
                >
                  下载 Mac Finder 助手
                </Button>
              )}
              <Button
                size="small"
                loading={busy === "pair"}
                disabled={!!busy || disabled}
                onClick={() =>
                  void run("pair", async () =>
                    setPair(
                      (
                        await api(
                          "/my-workspace/assistant/desktop/pair-code",
                          "POST",
                        )
                      ).data,
                    ),
                  )
                }
              >
                生成配对码
              </Button>
            </Space>
            {pair && (
              <Alert
                className="assistant-desktop-alert"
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
          </div>
        </details>

        {!!data?.scriptJobs?.length && (
          <details className="assistant-desktop-task-list assistant-desktop-collapse">
            <summary>
              本机 Python 修图 / 剪辑作业（{data.scriptJobs.length}）
            </summary>
            <div className="assistant-desktop-collapse-body">
              {data.scriptJobs.map((job) => (
                <div className="assistant-desktop-item" key={job.id}>
                  <div className="assistant-desktop-item-head">
                    <strong>{job.title}</strong>
                    <Tag
                      color={
                        job.status === "DONE"
                          ? "green"
                          : job.status === "FAILED" ||
                              job.status === "CANCELED"
                            ? "red"
                            : "processing"
                      }
                    >
                      {job.status} · {job.progress}%
                    </Tag>
                  </div>
                  <div className="assistant-desktop-item-meta">{job.stage}</div>
                  {job.localOutputDir && (
                    <div className="assistant-desktop-env-detail">
                      本机输出目录：{job.localOutputDir}
                    </div>
                  )}
                </div>
              ))}
            </div>
          </details>
        )}
      </div>
    </div>
  );
}
