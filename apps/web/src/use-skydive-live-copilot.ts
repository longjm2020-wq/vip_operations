/**
 * 全局 Skydive 实况副驾 React Hook（挂载在 PersonalAssistantProvider 顶层，
 * 确保切换标签页或最小化桌面端主窗口后持续保持双向语音与看屏连接）。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  desktopLaunchableAppLabels,
  type DesktopExecutionMode,
  type DesktopLaunchableApp,
  type DesktopLiveStreamModel,
  type DesktopLiveStreamStatus,
  type DesktopTask,
} from "../../../packages/contracts/src/assistant-desktop";
import { api } from "./api";
import {
  canUseLiveDirectControl,
  canUseLiveQuickLaunch,
  canUseLiveStreamBridge,
  executeLiveDesktopAction,
  launchDesktopAppDirect,
  showLiveGuideHighlight,
  wakeDesktopTaskPoll,
} from "./desktop-client";
import { unwrapLiveStreamEnvelope } from "./desktop-live-stream-helpers";
import {
  SkydiveLiveSession,
  type SkydiveLiveDirectActionPayload,
  type SkydiveLiveSnapshot,
} from "./skydive-live-session";

export type SkydiveLiveCopilotController = SkydiveLiveSnapshot & {
  configured: boolean;
  canStart: boolean;
  hasBridge: boolean;
  statusHint: string;
  setModel: (model: DesktopLiveStreamModel) => void;
  start: (options?: { minimizeHost?: boolean }) => Promise<void>;
  stop: () => void;
  toggleMute: () => void;
  sendText: (text: string) => boolean;
};

const INITIAL_SNAPSHOT: SkydiveLiveSnapshot = {
  phase: "idle",
  active: false,
  muted: false,
  micAvailable: true,
  micLevel: 0,
  watchingWindow: "",
  captions: [],
  error: "",
  model: "gemini-live-1",
};

export function useSkydiveLiveCopilot(params: {
  enabled: boolean;
  targetDeviceId?: string;
  activeTask?: DesktopTask;
  executionMode: DesktopExecutionMode;
  onTaskChanged: () => Promise<unknown>;
}): SkydiveLiveCopilotController {
  const [model, setModel] = useState<DesktopLiveStreamModel>("gemini-live-1");
  const [snapshot, setSnapshot] = useState<SkydiveLiveSnapshot>(INITIAL_SNAPSHOT);
  const sessionRef = useRef<SkydiveLiveSession | null>(null);
  const latestRef = useRef(params);
  latestRef.current = params;

  const hasBridge = canUseLiveStreamBridge();

  const statusQuery = useQuery({
    queryKey: ["desktop-live-stream-status"],
    enabled: params.enabled,
    staleTime: 60_000,
    retry: false,
    queryFn: async () => {
      const res = await api("/my-workspace/assistant/desktop/live-stream/status", "GET");
      return unwrapLiveStreamEnvelope<DesktopLiveStreamStatus>(res);
    },
  });

  const configured = Boolean(statusQuery.data?.configured);
  const canStart = params.enabled && configured && hasBridge;

  const stop = useCallback(() => {
    const current = sessionRef.current;
    sessionRef.current = null;
    current?.stop();
  }, []);

  const start = useCallback(
    async (options?: { minimizeHost?: boolean }) => {
      if (sessionRef.current) {
        sessionRef.current.stop();
        sessionRef.current = null;
      }
      const session = new SkydiveLiveSession({
        onChange: (next) => {
          setSnapshot(next);
          if (!next.active && sessionRef.current === session) {
            sessionRef.current = null;
          }
        },
        onLaunchApp: async (app: DesktopLaunchableApp) => {
          const latest = latestRef.current;
          const label = desktopLaunchableAppLabels[app];
          if (
            latest.executionMode === "dry_run" ||
            latest.executionMode === "guide"
          ) {
            return {
              label,
              executed: false,
              guideOnly: true,
              note: "当前为引导/预演模式，未自动打开应用，请亲自打开",
            };
          }
          const active = latest.activeTask;
          const hasBlockingTask = Boolean(
            active && ["WAITING", "RUNNING"].includes(active.status),
          );
          if (!hasBlockingTask && canUseLiveQuickLaunch()) {
            const direct = await launchDesktopAppDirect(app);
            return {
              label: direct.label,
              executed: direct.launched,
              switched: direct.switched,
              pending: direct.pending,
              verifiedWindow: direct.verifiedWindow,
              verifiedForeground: direct.verifiedForeground,
              windowTitle: direct.windowTitle,
              note: direct.note,
            };
          }
          if (hasBlockingTask && active) {
            await api(
              `/my-workspace/assistant/desktop/tasks/${active.id}/control`,
              "POST",
              { action: "steer", note: `打开${label}`, source: "voice" },
            );
            wakeDesktopTaskPoll();
            void latest.onTaskChanged().catch(() => {});
            return {
              label,
              executed: false,
              queued: true,
              note: "尚未直接打开，已提交后台任务队列等待本机执行",
            };
          }
          if (latest.targetDeviceId) {
            await api("/my-workspace/assistant/desktop/tasks", "POST", {
              deviceId: latest.targetDeviceId,
              requestId: crypto.randomUUID(),
              instruction: `打开${label}`,
              executionMode: latest.executionMode,
            });
            wakeDesktopTaskPoll();
            void latest.onTaskChanged().catch(() => {});
            return {
              label,
              executed: false,
              queued: true,
              note: "尚未直接打开，已提交后台任务队列等待本机执行",
            };
          }
          throw new Error("未找到已连接且已授权的电脑设备");
        },
        onDirectAction: async (payload: SkydiveLiveDirectActionPayload) => {
          const latest = latestRef.current;
          if (
            latest.executionMode === "dry_run" ||
            latest.executionMode === "guide"
          ) {
            const hasCoords =
              (payload.kind === "click" || payload.kind === "scroll") ||
              (payload.kind === "type" &&
                payload.x !== undefined &&
                payload.y !== undefined);
            if (hasCoords && canUseLiveStreamBridge()) {
              await showLiveGuideHighlight({
                x: payload.x!,
                y: payload.y!,
                w: 120,
                h: 52,
                label: payload.description.slice(0, 20),
                stepHint: "当前为引导/预演模式，请亲自在此处操作",
              }).catch(() => {});
            }
            return {
              executed: false,
              kind: payload.kind,
              guideOnly: true,
              note: "当前为引导/预演模式，仅画框提示未执行真实键鼠操作",
            };
          }
          const active = latest.activeTask;
          const hasBlockingTask = Boolean(
            active && ["WAITING", "RUNNING"].includes(active.status),
          );
          if (!hasBlockingTask && canUseLiveDirectControl()) {
            const res = await executeLiveDesktopAction(payload);
            return {
              executed: res.executed,
              actionSent: res.actionSent,
              effectVerified: res.effectVerified,
              likelyMissed: res.likelyMissed,
              targetNotFound: res.targetNotFound,
              snapped: res.snapped,
              matchedLabel: res.matchedLabel,
              hitControl: res.hitControl,
              visualDiffPercent: res.visualDiffPercent,
              x: res.x,
              y: res.y,
              kind: payload.kind,
              app: res.app,
              windowTitle: res.windowTitle,
              verifiedForeground: res.verifiedForeground,
              enterSent: res.enterSent,
              enterBlockedForChat: res.enterBlockedForChat,
              note: res.note,
            };
          }
          const fallbackInstruction =
            payload.kind === "type"
              ? `输入「${payload.text.slice(0, 120)}」（${payload.description}）`
              : payload.kind === "key"
                ? `按下快捷键 ${payload.key}（${payload.description}）`
                : payload.kind === "scroll"
                  ? `在画面${payload.direction === "up" ? "向上" : "向下"}滚动（${payload.description}）`
                  : payload.description;
          if (hasBlockingTask && active) {
            await api(
              `/my-workspace/assistant/desktop/tasks/${active.id}/control`,
              "POST",
              { action: "steer", note: fallbackInstruction, source: "voice" },
            );
          } else if (latest.targetDeviceId) {
            await api("/my-workspace/assistant/desktop/tasks", "POST", {
              deviceId: latest.targetDeviceId,
              requestId: crypto.randomUUID(),
              instruction: fallbackInstruction,
              executionMode: latest.executionMode,
            });
          } else {
            throw new Error("当前桌面端需更新至 v1.24.6+ 且已授权连接后再执行直接操作");
          }
          wakeDesktopTaskPoll();
          void latest.onTaskChanged().catch(() => {});
          return {
            executed: false,
            kind: payload.kind,
            queued: true,
            note: "当前桌面端暂未开启直控或已有任务运行，已转交后台队列等待执行，尚未完成实际操作",
          };
        },
        onProposeAction: async (instruction) => {
          const latest = latestRef.current;
          const active = latest.activeTask;
          if (active && ["WAITING", "RUNNING"].includes(active.status)) {
            await api(
              `/my-workspace/assistant/desktop/tasks/${active.id}/control`,
              "POST",
              { action: "steer", note: instruction, source: "voice" },
            );
          } else if (latest.targetDeviceId) {
            await api("/my-workspace/assistant/desktop/tasks", "POST", {
              deviceId: latest.targetDeviceId,
              requestId: crypto.randomUUID(),
              instruction,
              executionMode: latest.executionMode,
            });
          } else {
            throw new Error("未找到已连接且已授权的电脑设备");
          }
          wakeDesktopTaskPoll();
          // 异步刷新列表，避免阻塞给 Gemini Live 返回 function_result
          void latest.onTaskChanged().catch(() => {});
        },
      });
      sessionRef.current = session;
      await session.start({
        model,
        minimizeHost: options?.minimizeHost ?? true,
      });
    },
    [model],
  );

  const toggleMute = useCallback(() => {
    sessionRef.current?.toggleMute();
  }, []);

  const sendText = useCallback((text: string) => {
    return sessionRef.current?.sendText(text) ?? false;
  }, []);

  useEffect(() => {
    const onPageHide = () => stop();
    window.addEventListener("pagehide", onPageHide);
    return () => {
      window.removeEventListener("pagehide", onPageHide);
      stop();
    };
  }, [stop]);

  return {
    ...snapshot,
    model: snapshot.active ? snapshot.model : model,
    configured,
    canStart,
    hasBridge,
    statusHint: statusQuery.data?.hint || "",
    setModel,
    start,
    stop,
    toggleMute,
    sendText,
  };
}
