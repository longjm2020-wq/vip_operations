import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { Alert, App, Button, Input, Space, Tag, Typography } from "antd";
import {
  AudioMutedOutlined,
  AudioOutlined,
  DesktopOutlined,
  DownloadOutlined,
  EyeOutlined,
  PauseOutlined,
  PlayCircleOutlined,
  ReloadOutlined,
  SendOutlined,
  StopOutlined,
} from "@ant-design/icons";
import type { SkydiveLiveCopilotController } from "./use-skydive-live-copilot";
import { api } from "./api";
import {
  canUseSkydiveHud,
  desktopClientRequest,
  hideSkydiveHud,
  isDesktopClient,
  showSkydiveHud,
  wakeDesktopTaskPoll,
  type DesktopClientState,
} from "./desktop-client";
import { desktopReceiverProblem, macCopyExample } from "./desktop-setup";
import {
  desktopExecutionModeLabels,
  desktopExecutionModes,
  desktopStatusLabels,
  type DesktopDevice,
  type DesktopExecutionMode,
  type DesktopState,
} from "../../../packages/contracts/src/assistant-desktop";
import {
  AssistantDesktopTaskCard,
  isActiveDesktopTask,
} from "./assistant-desktop-task-card";

const PLAIN_MODE_HINTS: Record<DesktopExecutionMode, string> = {
  drive: "自动在目标窗口移动点击与输入；连续按两次 Esc 随时急停拿回鼠标。",
  background: "优先后台静默操作窗口控件，不抢占物理鼠标指针。",
  guide: "只在屏幕上画框标出下一步位置，由你亲自点击。",
  dry_run: "只分析界面并高亮计划位置，不执行任何点击或输入。",
};

const QUICK_EXAMPLES = [
  "在我的电脑上打开记事本",
  "在我的电脑桌面新建文件夹，命名为今日样品",
  "静音",
] as const;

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
  skydiveLive,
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
  skydiveLive?: SkydiveLiveCopilotController;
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
  const [directText, setDirectText] = useState("");
  const [steerText, setSteerText] = useState("");
  const [liveInputText, setLiveInputText] = useState("");
  const [lastSubmittedTaskId, setLastSubmittedTaskId] = useState("");

  const native = isDesktopClient();
  const hudAvailable = canUseSkydiveHud();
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
            Number(!!b.crossWindowAuthorized) -
              Number(!!a.crossWindowAuthorized) ||
            Number(!!b.localPythonEnv?.ready) -
              Number(!!a.localPythonEnv?.ready);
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

  // 自动匹配一台当前可直接执行任务的在线设备（优先当前选中 -> 已授权本机 -> 任一在线可用设备）
  const readyTargetDevice = useMemo(() => {
    if (
      selected &&
      selected.online &&
      !desktopReceiverProblem(selected, client)
    ) {
      return selected;
    }
    if (
      local &&
      local.online &&
      localAuthorized &&
      !problem &&
      !desktopReceiverProblem(local, client)
    ) {
      return local;
    }
    return sortedDevices.find(
      (d) =>
        d.online &&
        d.crossWindowAuthorized &&
        !desktopReceiverProblem(d, client),
    );
  }, [client, local, localAuthorized, problem, selected, sortedDevices]);

  // 置顶展示的焦点任务：优先当前活跃任务，其次刚在本面板提交的任务
  const activeTask = useMemo(
    () => data?.tasks.find((t) => isActiveDesktopTask(t)),
    [data?.tasks],
  );
  const spotlightTask = useMemo(() => {
    if (activeTask) return activeTask;
    if (!lastSubmittedTaskId) return undefined;
    return data?.tasks.find((t) => t.id === lastSubmittedTaskId);
  }, [activeTask, data?.tasks, lastSubmittedTaskId]);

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

  async function submitDirectTask() {
    const clean = directText.trim();
    if (!clean || busy || disabled) return;
    if (!readyTargetDevice) {
      if (native) {
        message.warning("请先点击「使用我的电脑」完成本机连接与授权");
      } else {
        message.warning("未找到在线且已授权的电脑，请先启动小序桌面端并完成授权");
      }
      return;
    }
    setBusy("direct-submit");
    try {
      if (selectedId !== readyTargetDevice.id) {
        choose(readyTargetDevice.id);
      }
      const res = await api("/my-workspace/assistant/desktop/tasks", "POST", {
        deviceId: readyTargetDevice.id,
        requestId: crypto.randomUUID(),
        instruction: clean,
        ...(readyTargetDevice.platform === "macos"
          ? {}
          : { executionMode }),
      });
      const createdId =
        typeof (res as { data?: { id?: unknown } })?.data?.id === "string"
          ? ((res as { data: { id: string } }).data.id)
          : "";
      if (createdId) setLastSubmittedTaskId(createdId);
      setDirectText("");
      wakeDesktopTaskPoll();
      await refresh();
      message.success(`已发送到「${readyTargetDevice.name}」执行`);
    } catch (e) {
      message.error((e as Error).message);
    } finally {
      setBusy("");
    }
  }

  async function controlSpotlightTask(action: "pause" | "resume" | "stop") {
    if (!spotlightTask || busy) return;
    await run(`spot-${action}`, () =>
      api(
        `/my-workspace/assistant/desktop/tasks/${spotlightTask.id}/control`,
        "POST",
        { action },
      ),
    );
  }

  async function steerSpotlightTask() {
    const note = steerText.trim();
    if (!spotlightTask || !note || busy) return;
    setBusy("spot-steer");
    try {
      await api(
        `/my-workspace/assistant/desktop/tasks/${spotlightTask.id}/control`,
        "POST",
        { action: "steer", note, source: "web" },
      );
      setSteerText("");
      await refresh();
      message.success("已发送实时纠偏指令");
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
              disabled={!!busy || disabled}
              title="跳转到对话面板（支持附带图片/文档分发）"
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

      {/* 仅在 Mac 文件复制场景保留简短用法提示 */}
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

      {/* 状态变更/异常提示条 */}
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

      {/* 实况副驾（Skydive）：一键开启实时语音看屏 + 屏幕透明画框指路 + 隐身悬浮胶囊 */}
      {skydiveLive && (native || skydiveLive.configured) && (
        <section
          className="assistant-desktop-section"
          style={{
            padding: "12px 14px",
            borderRadius: 12,
            border: skydiveLive.active
              ? "1px solid color-mix(in srgb, var(--app-accent-border) 56%, var(--app-glass-border-strong))"
              : "1px solid var(--app-glass-border)",
            background: "var(--app-glass-surface)",
            boxShadow: "inset 0 1px 0 var(--app-glass-highlight)",
            display: "flex",
            flexDirection: "column",
            gap: 8,
          }}
        >
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 8,
              flexWrap: "wrap",
            }}
          >
            <Space size={6} wrap>
              <EyeOutlined
                style={{
                  color: skydiveLive.active ? "#34d399" : "#38bdf8",
                }}
              />
              <strong style={{ fontSize: 13.5 }}>
                实况副驾 · {skydiveLive.active && skydiveLive.channel==="turn" ? "按需看屏" : "实时语音看屏"}
              </strong>
              {skydiveLive.active ? (
                <Tag
                  color={
                    skydiveLive.phase === "speaking"
                      ? "blue"
                      : skydiveLive.phase === "connecting"
                        ? "gold"
                        : "green"
                  }
                  style={{ margin: 0 }}
                >
                  {skydiveLive.phase === "connecting"
                    ? "正在连接…"
                    : skydiveLive.phase === "speaking"
                      ? "小序正在回答"
                      : skydiveLive.phase === "thinking"
                        ? "正在思考…"
                        : skydiveLive.muted ? "已静音" : skydiveLive.micAvailable ? "正在听你说话" : "文字模式"}
                </Tag>
              ) : (
                <Tag
                  color={skydiveLive.configured ? "cyan" : "default"}
                  style={{ margin: 0 }}
                >
                  {skydiveLive.configured ? "Gemini Live 已配置 · 待连接" : "Gemini Live 未就绪"}
                </Tag>
              )}
            </Space>
            {skydiveLive.active && (
              <Space size={6} wrap>
                <Button
                  size="small"
                  icon={
                    skydiveLive.muted ? (
                      <AudioMutedOutlined />
                    ) : (
                      <AudioOutlined />
                    )
                  }
                  onClick={skydiveLive.toggleMute}
                >
                  {skydiveLive.muted ? "取消静音" : "静音"}
                </Button>
                <Button
                  size="small"
                  danger
                  icon={<StopOutlined />}
                  onClick={skydiveLive.stop}
                >
                  结束实况副驾
                </Button>
              </Space>
            )}
          </div>

          <p
            style={{
              margin: 0,
              fontSize: 12,
              lineHeight: 1.5,
              color: "var(--app-secondary)",
            }}
          >
            {skydiveLive.phase==="connecting" ? "正在核对麦克风权限并等待实况连接确认…" : skydiveLive.active && skydiveLive.channel==="turn"
              ? "看屏等待中可插话，支持回声消除时可打断朗读。试试“圈出保存”“再指一次”“任务进度”。说“小序执行，打开记事本”派单，说“结束副驾”退出。"+(skydiveLive.watchingWindow ? "上次查看："+skydiveLive.watchingWindow : "")
              : skydiveLive.active
              ? skydiveLive.watchingWindow
                ? `正在观看：${skydiveLive.watchingWindow}${skydiveLive.micAvailable ? " · 可直接说“帮我打开记事本”“点一下右上角按钮”" : "（未检测到麦克风，可用下方文字插话）"}`
                : `已接通实时语音与画面流，可直接开口问或下指令（如“帮我打开记事本”“下一步点哪”）${skydiveLive.micAvailable ? "" : "（未检测到麦克风，可用下方文字插话）"}`
              : "智能接续优先使用 Gemini Live 实时语音与看屏，配额受限时切换按需副驾。按需模式将每句语音交给工作台听写，必要时发送当前窗口单帧给电脑识屏模型，按实际调用计费。"}
          </p>

          {skydiveLive.active && (
            <div
              style={{
                display: "flex",
                alignItems: "center",
                gap: 8,
                fontSize: 11.5,
                color: "var(--app-secondary)",
              }}
            >
              {skydiveLive.muted ? (
                <span>麦克风：已静音</span>
              ) : !skydiveLive.micAvailable ? (
                <span>麦克风：仅文字插话</span>
              ) : (
                <>
                  <span>收音</span>
                  <div
                    aria-label="麦克风收音电平"
                    style={{
                      width: 84,
                      height: 6,
                      borderRadius: 999,
                      background: "rgba(148, 163, 184, 0.24)",
                      overflow: "hidden",
                    }}
                  >
                    <div
                      style={{
                        width: `${Math.round(Math.max(0, Math.min(1, skydiveLive.micLevel)) * 100)}%`,
                        height: "100%",
                        borderRadius: 999,
                        background:
                          skydiveLive.micLevel > 0.08 ? "#34d399" : "#38bdf8",
                        transition: "width 80ms linear",
                      }}
                    />
                  </div>
                  <span style={{ opacity: 0.85 }}>
                    {skydiveLive.micLevel > 0.08 ? "已收到声音" : "等待说话"}
                  </span>
                </>
              )}
            </div>
          )}

          {!skydiveLive.active && (
            <Space size={8} wrap>
              <Button type={skydiveLive.configured?"primary":"default"} icon={<EyeOutlined />}
                disabled={!skydiveLive.canTurn || !skydiveLive.configured || !!busy}
                onClick={()=>void skydiveLive.start({minimizeHost:true,route:"auto"})}>
                开启实况副驾 · 智能接续
              </Button>
              <Button type={skydiveLive.configured?"default":"primary"}
                disabled={!skydiveLive.canTurn || !!busy}
                onClick={()=>void skydiveLive.start({minimizeHost:true,route:"turn"})}>
                按需副驾
              </Button>
              <Button disabled={!skydiveLive.canTurn || !!busy}
                onClick={()=>void skydiveLive.start({minimizeHost:false,route:skydiveLive.configured?"auto":"turn"})}>
                开启并留在本页
              </Button>
            </Space>
          )}

          {skydiveLive.hasBridge && !skydiveLive.canTurn && <span>请先连接本机并完成跨窗口授权。</span>}
          {skydiveLive.notice && <Alert type="warning" showIcon title={skydiveLive.notice}/>}
          {skydiveLive.task && <div role="status">
            电脑任务 · {desktopStatusLabels[skydiveLive.task.status]} · 已确认 {skydiveLive.task.confirmedSteps ?? 0} 步 · {skydiveLive.task.stage}
          </div>}
          {!skydiveLive.hasBridge && native && (
            <span style={{ fontSize: 11.5, color: "var(--app-secondary)" }}>
              请重启并更新至小序 Windows 桌面端 v1.24.0+ 以启用本机实时看屏桥接。
            </span>
          )}
          {!skydiveLive.active && !skydiveLive.configured && skydiveLive.statusHint && (
            <span style={{ fontSize: 11.5, color: "var(--app-secondary)" }}>
              {skydiveLive.statusHint}
            </span>
          )}
          {skydiveLive.error && (
            <Alert type="error" showIcon title={skydiveLive.error} />
          )}

          {skydiveLive.active && (
            <>
              {skydiveLive.captions.length > 0 && (
                <div
                  style={{
                    padding: "8px 10px",
                    borderRadius: 8,
                    background: "var(--app-glass-muted)",
                    border: "1px solid var(--app-glass-border)",
                    fontSize: 12,
                    lineHeight: 1.6,
                    display: "flex",
                    flexDirection: "column",
                    gap: 3,
                  }}
                >
                  {skydiveLive.captions.map((cap) => (
                    <div key={cap.key}>
                      <span
                        style={{
                          color:
                            cap.source === "user"
                              ? "var(--app-secondary)"
                              : "var(--app-accent)",
                          marginRight: 6,
                          fontWeight: 500,
                        }}
                      >
                        {cap.source === "user" ? "你：" : "小序："}
                      </span>
                      <span>{cap.text}</span>
                    </div>
                  ))}
                </div>
              )}
              <Space.Compact size="small" style={{ width: "100%" }}>
                <Input
                  aria-label="实况文字插话"
                  placeholder={skydiveLive.channel==="turn"?"看屏提问，或输入「执行：打开记事本」":"文字插话（回车立即打断并发送，如：下一步点哪里？）"}
                  value={liveInputText}
                  disabled={(skydiveLive.channel!=="turn" && skydiveLive.model === "gemini-live-duplex-1")}
                  onChange={(e) => setLiveInputText(e.target.value)}
                  onPressEnter={() => {
                    if (skydiveLive.sendText(liveInputText)) {
                      setLiveInputText("");
                    }
                  }}
                />
                <Button
                  type="primary"
                  disabled={
                    !liveInputText.trim() ||
                    (skydiveLive.channel!=="turn" && skydiveLive.model === "gemini-live-duplex-1")
                  }
                  onClick={() => {
                    if (skydiveLive.sendText(liveInputText)) {
                      setLiveInputText("");
                    }
                  }}
                >
                  发送
                </Button>
              </Space.Compact>
            </>
          )}
        </section>
      )}

      {/* 核心电脑直控台：一个真指令框 + 清晰模式切换 + 当前任务实时进度 */}
      <section
        className="assistant-desktop-section"
        style={{
          padding: "12px 14px",
          borderRadius: 12,
          border: "1px solid var(--app-glass-border-strong)",
          background: "var(--app-glass-surface)",
          display: "flex",
          flexDirection: "column",
          gap: 10,
        }}
      >
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 8,
            flexWrap: "wrap",
          }}
        >
          <Space size={6} wrap>
            <strong style={{ fontSize: 13.5 }}>直接控制电脑</strong>
            {readyTargetDevice ? (
              <Tag color="blue" style={{ margin: 0 }}>
                执行设备：{readyTargetDevice.name}
              </Tag>
            ) : (
              <Tag style={{ margin: 0 }}>未连接可用电脑</Tag>
            )}
          </Space>
          {hudAvailable && (
            <Space size={6}>
              <Button
                size="small"
                onClick={() => {
                  try {
                    void showSkydiveHud().catch((e: Error) =>
                      message.error(e.message),
                    );
                  } catch (e) {
                    message.error((e as Error).message);
                  }
                }}
              >
                打开桌面悬浮条
              </Button>
              <Button size="small" type="text" onClick={() => void hideSkydiveHud()}>
                隐藏
              </Button>
            </Space>
          )}
        </div>

        {/* 真指令输入框：回车直达本机 C# 引擎 */}
        <div style={{ display: "flex", gap: 8 }}>
          <Input
            aria-label="直接下发电脑操作指令"
            placeholder={
              readyTargetDevice
                ? "直接输入要让电脑做的事，例如：打开记事本、新建桌面文件夹“样品”…（回车执行）"
                : "请先连接并授权电脑后再下发指令"
            }
            value={directText}
            maxLength={2000}
            disabled={!!busy || disabled || !readyTargetDevice}
            onChange={(e) => setDirectText(e.target.value)}
            onPressEnter={() => void submitDirectTask()}
          />
          <Button
            type="primary"
            icon={<SendOutlined />}
            loading={busy === "direct-submit"}
            disabled={
              !!busy || disabled || !readyTargetDevice || !directText.trim()
            }
            onClick={() => void submitDirectTask()}
          >
            立即执行
          </Button>
        </div>

        {/* 零门槛快捷示例 */}
        {readyTargetDevice && readyTargetDevice.platform !== "macos" && (
          <div
            style={{
              display: "flex",
              alignItems: "center",
              flexWrap: "wrap",
              gap: 6,
            }}
          >
            <span style={{ fontSize: 12, color: "var(--app-secondary)" }}>
              试试：
            </span>
            {QUICK_EXAMPLES.map((example) => (
              <Button
                key={example}
                size="small"
                type="dashed"
                disabled={!!busy || disabled}
                onClick={() => setDirectText(example)}
              >
                {example}
              </Button>
            ))}
          </div>
        )}

        {/* 简洁执行模式选择 */}
        {onChangeExecutionMode && readyTargetDevice?.platform !== "macos" && (
          <div
            style={{
              display: "flex",
              flexDirection: "column",
              gap: 6,
              paddingTop: 4,
              borderTop: "1px solid var(--app-glass-border)",
            }}
          >
            <Space size={6} wrap>
              <span style={{ fontSize: 12, color: "var(--app-secondary)" }}>
                操作方式：
              </span>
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
                color: "var(--app-secondary)",
              }}
            >
              {PLAIN_MODE_HINTS[executionMode]}
            </p>
          </div>
        )}

        {/* 当前任务实时状态直显（发完立刻可见，无需翻到底部展开折叠栏） */}
        {spotlightTask && (
          <div
            className="assistant-desktop-live-task"
            style={{
              marginTop: 2,
              padding: "10px 12px",
              borderRadius: 10,
              border: isActiveDesktopTask(spotlightTask)
                ? "1px solid rgba(56, 189, 248, 0.35)"
                : "1px solid var(--app-glass-border)",
              background: "rgba(15, 23, 42, 0.48)",
              display: "flex",
              flexDirection: "column",
              gap: 8,
            }}
          >
            <div
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 8,
                flexWrap: "wrap",
              }}
            >
              <Space size={6} wrap>
                <Tag
                  color={
                    spotlightTask.status === "RUNNING" ||
                    spotlightTask.status === "WAITING"
                      ? "processing"
                      : spotlightTask.status === "PAUSED" ||
                          spotlightTask.status === "NEEDS_USER"
                        ? "warning"
                        : spotlightTask.status === "DONE"
                          ? "success"
                          : "error"
                  }
                  style={{ margin: 0 }}
                >
                  {desktopStatusLabels[spotlightTask.status]}
                </Tag>
                <strong style={{ fontSize: 13 }}>
                  {spotlightTask.instruction}
                </strong>
              </Space>
              {isActiveDesktopTask(spotlightTask) && (
                <Space size={6} wrap>
                  {(spotlightTask.status === "PAUSED" ||
                    spotlightTask.status === "NEEDS_USER") && (
                    <Button
                      size="small"
                      type="primary"
                      icon={<PlayCircleOutlined />}
                      loading={busy === "spot-resume"}
                      disabled={!!busy}
                      onClick={() => void controlSpotlightTask("resume")}
                    >
                      继续
                    </Button>
                  )}
                  {(spotlightTask.status === "RUNNING" ||
                    spotlightTask.status === "WAITING") && (
                    <Button
                      size="small"
                      icon={<PauseOutlined />}
                      loading={busy === "spot-pause"}
                      disabled={!!busy}
                      onClick={() => void controlSpotlightTask("pause")}
                    >
                      暂停
                    </Button>
                  )}
                  <Button
                    size="small"
                    danger
                    icon={<StopOutlined />}
                    loading={busy === "spot-stop"}
                    disabled={!!busy}
                    onClick={() => void controlSpotlightTask("stop")}
                  >
                    停止
                  </Button>
                </Space>
              )}
            </div>

            <div style={{ fontSize: 12.5, lineHeight: 1.5 }}>
              {spotlightTask.stage}
            </div>

            <div
              style={{
                fontSize: 11.5,
                color: "var(--app-secondary)",
              }}
            >
              {spotlightTask.deviceName || "执行电脑"}
              {spotlightTask.step > 0 ? ` · 已执行 ${spotlightTask.step} 步` : ""}
              {spotlightTask.window ? ` · 当前窗口：${spotlightTask.window}` : ""}
            </div>

            {isActiveDesktopTask(spotlightTask) &&
              !spotlightTask.nativeAction && (
                <Space.Compact size="small" style={{ width: "100%" }}>
                  <Input
                    aria-label="实时插话纠偏"
                    placeholder="执行方向不对？输入补充说明回车立即纠正…"
                    value={steerText}
                    disabled={!!busy}
                    onChange={(e) => setSteerText(e.target.value)}
                    onPressEnter={() => void steerSpotlightTask()}
                  />
                  <Button
                    type="primary"
                    loading={busy === "spot-steer"}
                    disabled={!!busy || !steerText.trim()}
                    onClick={() => void steerSpotlightTask()}
                  >
                    纠偏
                  </Button>
                </Space.Compact>
              )}
          </div>
        )}
      </section>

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

      {/* 底部统一收拢低频折叠区：历史任务记录、连接与更新、Python 作业 */}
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
