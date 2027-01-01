/**
 * 全局 Skydive 实况副驾 React Hook（挂载在 PersonalAssistantProvider 顶层，
 * 确保切换标签页或最小化桌面端主窗口后持续保持双向语音与看屏连接）。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import type {
  DesktopExecutionMode,
  DesktopLiveStreamModel,
  DesktopLiveStreamStatus,
  DesktopTask,
} from "../../../packages/contracts/src/assistant-desktop";
import { api } from "./api";
import { canUseLiveStreamBridge } from "./desktop-client";
import { unwrapLiveStreamEnvelope } from "./desktop-live-stream-helpers";
import {
  SkydiveLiveSession,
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
        onProposeAction: async (instruction) => {
          const latest = latestRef.current;
          const active = latest.activeTask;
          if (
            active &&
            ["WAITING", "RUNNING", "PAUSED", "NEEDS_USER"].includes(active.status)
          ) {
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
          await latest.onTaskChanged();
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
