import { useCallback, useEffect, useRef, useState } from "react";
import { Alert, Button, Input, Select, Space, Tag } from "antd";
import {
  EyeOutlined,
  VideoCameraOutlined,
  StopOutlined,
  SendOutlined,
  AimOutlined,
} from "@ant-design/icons";
import {
  desktopLaunchableApps,
  type DesktopLaunchableApp,
  type DesktopLiveStreamModel,
  type DesktopLiveStreamSession,
  type DesktopLiveStreamStatus,
  type DesktopTask,
} from "../../../packages/contracts/src/assistant-desktop";
import { api } from "./api";
import {
  canUseLiveDirectControl,
  canUseLiveQuickLaunch,
  canUseLiveStreamBridge,
  captureLiveStreamFrame,
  executeLiveDesktopAction,
  getLivePerceptionStatus,
  launchDesktopAppDirect,
  showLiveGuideHighlight,
  wakeDesktopTaskPoll,
  type LiveDirectActionPayload,
  type LivePerceptionStatus,
  type LiveStreamOcrToken,
} from "./desktop-client";
import {
  buildLiveRelayWsUrl,
  buildSilentPcm16kBase64,
  buildWsConnectEvent,
  extractServerLiveEvents,
  unwrapLiveStreamEnvelope,
} from "./desktop-live-stream-helpers";

type RollingCaption = {
  key: string;
  source: "user" | "model";
  text: string;
};

type LiveWsState = "idle" | "connecting" | "connected" | "error";

export function AssistantDesktopLiveStream({
  deviceId,
  activeTask,
  onTaskChanged,
}: {
  deviceId?: string;
  activeTask?: DesktopTask;
  onTaskChanged?: () => Promise<unknown>;
}) {
  const [expanded, setExpanded] = useState(false);
  const [perception, setPerception] = useState<LivePerceptionStatus | null>(null);
  const [liveStatus, setLiveStatus] = useState<DesktopLiveStreamStatus | null>(null);
  const [statusError, setStatusError] = useState("");
  const [ocrWatching, setOcrWatching] = useState(false);
  const [ocrFrame, setOcrFrame] = useState<{
    title: string;
    app: string;
    width: number;
    height: number;
    byteLength: number;
    jpegDataUrl: string;
    tokens: LiveStreamOcrToken[];
    updatedAt: string;
  } | null>(null);
  const [ocrError, setOcrError] = useState("");

  const [selectedModel, setSelectedModel] =
    useState<DesktopLiveStreamModel>("gemini-live-1");
  const [streamState, setStreamState] = useState<LiveWsState>("idle");
  const [streamMode, setStreamMode] = useState<"none" | "desktop-ws" | "webrtc">(
    "none",
  );
  const [streamError, setStreamError] = useState("");
  const [captions, setCaptions] = useState<RollingCaption[]>([]);
  const [promptText, setPromptText] = useState("");

  const ocrTimerRef = useRef<number | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const wsFrameTimerRef = useRef<number | null>(null);
  const wsKeepaliveTimerRef = useRef<number | null>(null);
  const pcRef = useRef<RTCPeerConnection | null>(null);
  const dcRef = useRef<RTCDataChannel | null>(null);
  const mediaTracksRef = useRef<MediaStreamTrack[]>([]);
  const audioElRef = useRef<HTMLAudioElement | null>(null);
  const sessionRef = useRef<DesktopLiveStreamSession | null>(null);
  const activeTaskRef = useRef<DesktopTask | undefined>(activeTask);
  const deviceIdRef = useRef<string | undefined>(deviceId);

  activeTaskRef.current = activeTask;
  deviceIdRef.current = deviceId;

  const hasBridge = canUseLiveStreamBridge();

  const appendCaption = useCallback(
    (transcriptId: string, source: "user" | "model", delta: string, replace = false) => {
      if (!delta) return;
      const key = `${source}:${transcriptId}`;
      setCaptions((prev) => {
        const idx = prev.findIndex((item) => item.key === key);
        if (idx >= 0) {
          const next = [...prev];
          next[idx] = {
            ...next[idx],
            text: replace ? delta : next[idx].text + delta,
          };
          return next.slice(-3);
        }
        return [...prev, { key, source, text: delta }].slice(-3);
      });
    },
    [],
  );

  const sendLiveEvent = useCallback((payload: Record<string, unknown>) => {
    const raw = JSON.stringify(payload);
    if (dcRef.current && dcRef.current.readyState === "open") {
      dcRef.current.send(raw);
      return true;
    }
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      wsRef.current.send(raw);
      return true;
    }
    return false;
  }, []);

  const handleFunctionCall = useCallback(
    async (msg: Record<string, unknown>) => {
      const callId = typeof msg.call_id === "string" ? msg.call_id : "";
      const name = typeof msg.name === "string" ? msg.name : "";
      const args =
        msg.arguments && typeof msg.arguments === "object"
          ? (msg.arguments as Record<string, unknown>)
          : {};
      if (!callId || !name) return;

      if (name === "highlight_screen_area") {
        try {
          if (canUseLiveStreamBridge()) {
            await showLiveGuideHighlight({
              x: Number(args.x ?? 500),
              y: Number(args.y ?? 500),
              w: args.w !== undefined ? Number(args.w) : 120,
              h: args.h !== undefined ? Number(args.h) : 56,
              label: String(args.label ?? "指点位置"),
              stepHint: args.stepHint ? String(args.stepHint) : undefined,
            });
          }
          sendLiveEvent({
            event_type: "function_result",
            call_id: callId,
            name,
            is_error: false,
            result: { ok: true, highlighted: true },
          });
        } catch (err) {
          sendLiveEvent({
            event_type: "function_result",
            call_id: callId,
            name,
            is_error: true,
            result: { error: (err as Error).message },
          });
        }
        return;
      }

      if (name === "launch_desktop_app") {
        const appKey = String(args.app ?? "").trim() as DesktopLaunchableApp;
        if (!desktopLaunchableApps.includes(appKey)) {
          sendLiveEvent({
            event_type: "function_result",
            call_id: callId,
            name,
            is_error: true,
            result: { ok: false, executed: false, error: "不允许自动启动非白名单应用" },
          });
          return;
        }
        try {
          if (!canUseLiveQuickLaunch()) {
            throw new Error("当前桌面端暂不支持本机秒开应用");
          }
          const direct = await launchDesktopAppDirect(appKey);
          sendLiveEvent({
            event_type: "function_result",
            call_id: callId,
            name,
            is_error: false,
            result: direct.launched
              ? {
                  ok: true,
                  executed: true,
                  effectVerified: true,
                  launched: true,
                  switched: Boolean(direct.switched),
                  verifiedWindow: Boolean(direct.verifiedWindow),
                  verifiedForeground: Boolean(direct.verifiedForeground),
                  windowTitle: direct.windowTitle || "",
                  app: appKey,
                }
              : {
                  status: "pending_not_verified",
                  executed: false,
                  effectVerified: false,
                  completed: false,
                  launched: false,
                  pending: true,
                  verifiedWindow: false,
                  app: appKey,
                  warning:
                    direct.note ||
                    "已发起启动但暂未检测到窗口出现，请看新画面确认，切勿声称已打开",
                },
          });
        } catch (err) {
          sendLiveEvent({
            event_type: "function_result",
            call_id: callId,
            name,
            is_error: true,
            result: { ok: false, executed: false, error: (err as Error).message },
          });
        }
        return;
      }

      if (
        name === "click_screen_area" ||
        name === "type_into_screen" ||
        name === "press_shortcut_key" ||
        name === "scroll_screen"
      ) {
        try {
          if (!canUseLiveDirectControl()) {
            throw new Error("请更新至小序桌面端 v1.24.6+ 后使用实况直接操控");
          }
          const desc = String(args.description ?? "").trim().slice(0, 120) || "执行界面操作";
          const targetText =
            typeof args.targetText === "string" && args.targetText.trim()
              ? args.targetText.trim().slice(0, 80)
              : undefined;
          let payload: LiveDirectActionPayload;
          if (name === "click_screen_area") {
            const btn = String(args.button ?? "left");
            payload = {
              kind: "click",
              x: Number(args.x ?? 500),
              y: Number(args.y ?? 500),
              button: btn === "double" || btn === "right" ? btn : "left",
              ...(targetText ? { targetText } : {}),
              description: desc,
            };
          } else if (name === "type_into_screen") {
            const text = String(args.text ?? "");
            if (!text) throw new Error("输入文字为空");
            const hasCoords =
              args.x !== undefined &&
              args.y !== undefined &&
              Number.isFinite(Number(args.x)) &&
              Number.isFinite(Number(args.y));
            payload = {
              kind: "type",
              text,
              ...(hasCoords ? { x: Number(args.x), y: Number(args.y) } : {}),
              ...(args.pressEnter !== undefined
                ? { pressEnter: Boolean(args.pressEnter) }
                : {}),
              ...(targetText ? { targetText } : {}),
              description: desc,
            };
          } else if (name === "press_shortcut_key") {
            const key = String(args.key ?? "").trim().toUpperCase();
            if (!key) throw new Error("快捷键名称为空");
            payload = { kind: "key", key, description: desc };
          } else {
            payload = {
              kind: "scroll",
              x: Number(args.x ?? 500),
              y: Number(args.y ?? 500),
              direction: String(args.direction ?? "down") === "up" ? "up" : "down",
              amount: args.amount !== undefined ? Number(args.amount) : 3,
              description: desc,
            };
          }
          const res = await executeLiveDesktopAction(payload);
          const verified = res.executed && res.effectVerified !== false;
          if (!verified) {
            sendLiveEvent({
              event_type: "function_result",
              call_id: callId,
              name,
              is_error: true,
              result: {
                ok: false,
                executed: false,
                actionSent: Boolean(res.actionSent),
                effectVerified: false,
                likelyMissed: Boolean(res.likelyMissed),
                targetNotFound: Boolean(res.targetNotFound),
                hitControl: res.hitControl || "",
                visualDiffPercent: res.visualDiffPercent ?? 0,
                error:
                  res.note ||
                  "操作未生效或未找到目标文字，严禁向用户汇报已完成！",
              },
            });
          } else {
            sendLiveEvent({
              event_type: "function_result",
              call_id: callId,
              name,
              is_error: false,
              result: {
                ok: true,
                executed: true,
                effectVerified: true,
                kind: res.kind,
                app: res.app || "",
                windowTitle: res.windowTitle || "",
                snapped: Boolean(res.snapped),
                matchedLabel: res.matchedLabel || "",
                verifiedForeground: Boolean(res.verifiedForeground),
                enterSent: Boolean(res.enterSent),
                enterBlockedForChat: Boolean(res.enterBlockedForChat),
                visualDiffPercent: res.visualDiffPercent ?? 0,
                ...(res.note ? { note: res.note } : {}),
              },
            });
          }
        } catch (err) {
          sendLiveEvent({
            event_type: "function_result",
            call_id: callId,
            name,
            is_error: true,
            result: { ok: false, executed: false, error: (err as Error).message },
          });
        }
        return;
      }

      if (name === "propose_desktop_action") {
        const instruction = String(args.instruction ?? "").trim().slice(0, 400);
        if (!instruction) {
          sendLiveEvent({
            event_type: "function_result",
            call_id: callId,
            name,
            is_error: true,
            result: { ok: false, executed: false, error: "指令为空" },
          });
          return;
        }
        try {
          const current = activeTaskRef.current;
          if (current && ["WAITING", "RUNNING"].includes(current.status)) {
            await api(`/my-workspace/assistant/desktop/tasks/${current.id}/control`, "POST", {
              action: "steer",
              note: instruction,
              source: "voice",
            });
          } else if (deviceIdRef.current) {
            await api("/my-workspace/assistant/desktop/tasks", "POST", {
              deviceId: deviceIdRef.current,
              requestId: crypto.randomUUID(),
              instruction,
            });
          } else {
            throw new Error("未找到已连接的电脑设备");
          }
          wakeDesktopTaskPoll();
          if (onTaskChanged) void onTaskChanged();
          sendLiveEvent({
            event_type: "function_result",
            call_id: callId,
            name,
            is_error: false,
            result: {
              status: "queued_not_completed",
              executed: false,
              effectVerified: false,
              completed: false,
              queued: true,
              submitted: instruction,
              warning: "已提交后台队列，尚未完成，严禁汇报已完成！",
            },
          });
        } catch (err) {
          sendLiveEvent({
            event_type: "function_result",
            call_id: callId,
            name,
            is_error: true,
            result: { ok: false, executed: false, error: (err as Error).message },
          });
        }
      }
    },
    [onTaskChanged, sendLiveEvent],
  );

  const handleServerEvent = useCallback(
    (rawText: string) => {
      const events = extractServerLiveEvents(rawText);
      for (const msg of events) {
        const evType = typeof msg.event_type === "string" ? msg.event_type : "";
        if (
          evType === "output.transcript.start" ||
          evType === "output.transcript.delta" ||
          evType === "output.transcript.stop"
        ) {
          const tid = String(msg.transcript_id ?? "default");
          const src = msg.source === "user" ? "user" : "model";
          const text = typeof msg.text === "string" ? msg.text : "";
          appendCaption(tid, src, text, evType === "output.transcript.stop");
          continue;
        }
        if (evType === "output.interrupted") {
          if (audioElRef.current) {
            audioElRef.current.muted = false;
          }
          continue;
        }
        if (evType === "function_call") {
          void handleFunctionCall(msg);
          continue;
        }
        if (evType === "interaction.requires_reconnection") {
          setStreamError("会话正在自动续连，请保持画面共享…");
          continue;
        }
        if (evType === "error") {
          const errObj = msg.error as
            | { message?: string; code?: string }
            | undefined;
          setStreamError(errObj?.message || errObj?.code || "实时视频流出现异常");
        }
      }
    },
    [appendCaption, handleFunctionCall],
  );

  const stopLiveStream = useCallback(() => {
    if (wsFrameTimerRef.current !== null) {
      window.clearInterval(wsFrameTimerRef.current);
      wsFrameTimerRef.current = null;
    }
    if (wsKeepaliveTimerRef.current !== null) {
      window.clearInterval(wsKeepaliveTimerRef.current);
      wsKeepaliveTimerRef.current = null;
    }
    if (wsRef.current) {
      // 先清空引用再关闭，确保 onclose 能准确区分主动停止与异常断开
      const socket = wsRef.current;
      wsRef.current = null;
      try {
        if (socket.readyState === WebSocket.OPEN) {
          socket.send(JSON.stringify({ event_type: "interaction.complete" }));
        }
        socket.close();
      } catch {
        /* 忽略关闭异常 */
      }
    }
    if (dcRef.current) {
      try {
        dcRef.current.close();
      } catch {
        /* 忽略关闭异常 */
      }
      dcRef.current = null;
    }
    if (pcRef.current) {
      try {
        for (const sender of pcRef.current.getSenders()) {
          if (sender.track) {
            // 严格 stop 并移除轨道，避免继续发送黑帧并产生计费
            sender.track.stop();
            pcRef.current.removeTrack(sender);
          }
        }
        pcRef.current.close();
      } catch {
        /* 忽略关闭异常 */
      }
      pcRef.current = null;
    }
    for (const track of mediaTracksRef.current) {
      try {
        track.stop();
      } catch {
        /* 忽略 */
      }
    }
    mediaTracksRef.current = [];
    if (audioElRef.current) {
      audioElRef.current.srcObject = null;
    }
    const oldSession = sessionRef.current;
    sessionRef.current = null;
    if (oldSession) {
      void api("/my-workspace/assistant/desktop/live-stream/revoke", "POST", {
        interactionId: oldSession.interactionId,
        authToken: oldSession.authToken,
      }).catch(() => {});
    }
    setStreamState("idle");
    setStreamMode("none");
  }, []);

  const stopOcrWatch = useCallback(() => {
    if (ocrTimerRef.current !== null) {
      window.clearInterval(ocrTimerRef.current);
      ocrTimerRef.current = null;
    }
    setOcrWatching(false);
  }, []);

  useEffect(() => {
    return () => {
      stopOcrWatch();
      stopLiveStream();
    };
  }, [stopLiveStream, stopOcrWatch]);

  useEffect(() => {
    if (!expanded) return;
    setStatusError("");
    void api("/my-workspace/assistant/desktop/live-stream/status", "GET")
      .then((res) => {
        const status = unwrapLiveStreamEnvelope<DesktopLiveStreamStatus>(res);
        if (!status || typeof status.configured !== "boolean") {
          setStatusError("读取 Gemini Live 状态返回格式异常，请稍后重试。");
          return;
        }
        setLiveStatus(status);
      })
      .catch((err) => {
        setStatusError(
          (err as Error)?.message || "读取 Gemini Live 配置状态失败，请稍后重试。",
        );
      });
    if (hasBridge) {
      void getLivePerceptionStatus()
        .then((res) => setPerception(res))
        .catch(() => {});
    }
  }, [expanded, hasBridge]);

  const pollOneOcrFrame = useCallback(async () => {
    try {
      const frame = await captureLiveStreamFrame(640, 44000);
      if (frame.busy || !frame.hasWindow || !frame.jpegBase64) return;
      setOcrError("");
      setOcrFrame({
        title: frame.title || "当前窗口",
        app: frame.app || "",
        width: frame.width || 0,
        height: frame.height || 0,
        byteLength: frame.byteLength || 0,
        jpegDataUrl: `data:image/jpeg;base64,${frame.jpegBase64}`,
        tokens: frame.ocrTokens || [],
        updatedAt: new Date().toLocaleTimeString("zh-CN", { hour12: false }),
      });
    } catch (err) {
      setOcrError((err as Error).message);
    }
  }, []);

  const toggleOcrWatch = () => {
    if (ocrWatching) {
      stopOcrWatch();
      return;
    }
    setOcrWatching(true);
    setOcrError("");
    void pollOneOcrFrame();
    ocrTimerRef.current = window.setInterval(() => {
      void pollOneOcrFrame();
    }, 1000);
  };

  const startDesktopWsStream = async () => {
    if (!hasBridge) return;
    stopLiveStream();
    setStreamError("");
    setCaptions([]);
    setStreamState("connecting");
    setStreamMode("desktop-ws");
    try {
      const rawSession = await api(
        "/my-workspace/assistant/desktop/live-stream/session",
        "POST",
        { model: selectedModel },
      );
      const session = unwrapLiveStreamEnvelope<DesktopLiveStreamSession>(rawSession);
      if (
        !session?.interactionId ||
        !session.authToken ||
        (!session.relayWsPath && !session.wsUrl)
      ) {
        throw new Error("服务端未返回有效的 Gemini Live 会话信息，请稍后重试。");
      }
      sessionRef.current = session;
      const useRelay = Boolean(session.relayWsPath && session.relayTicket);
      const wsEndpoint = useRelay
        ? buildLiveRelayWsUrl(session.relayWsPath, window.location.href)
        : session.wsUrl;
      const ws = new WebSocket(wsEndpoint);
      wsRef.current = ws;
      ws.onopen = () => {
        if (useRelay) {
          // 同源免代理服务端中继：先发送一次性票据完成鉴权，由海外后端完成上游握手
          ws.send(
            JSON.stringify({
              type: "authenticate",
              ticket: session.relayTicket,
            }),
          );
        } else {
          // 旧版响应兜底：直接发送官方 interaction.connect 握手帧
          ws.send(JSON.stringify(buildWsConnectEvent(session.interactionId)));
        }
        setStreamState("connected");
        // 按 1 FPS 推送 <= 44KB 的自适应 JPEG 帧（不抢焦点、无需选屏弹窗）
        const pushFrame = async () => {
          if (ws.readyState !== WebSocket.OPEN) return;
          try {
            const frame = await captureLiveStreamFrame(960, 44000);
            if (!frame.busy && frame.hasWindow && frame.jpegBase64) {
              ws.send(
                JSON.stringify({
                  event_type: "input.video.append",
                  data: frame.jpegBase64,
                  mime_type: "image/jpeg",
                }),
              );
            }
          } catch {
            /* 单帧失败不中断流 */
          }
        };
        void pushFrame();
        wsFrameTimerRef.current = window.setInterval(() => {
          void pushFrame();
        }, 1000);
        // gemini-live-duplex-1 直连 WebSocket 需持续发送 16kHz 静音 PCM 帧保活
        if (selectedModel === "gemini-live-duplex-1") {
          const silentPcmB64 = buildSilentPcm16kBase64(200);
          wsKeepaliveTimerRef.current = window.setInterval(() => {
            if (ws.readyState !== WebSocket.OPEN) return;
            try {
              ws.send(
                JSON.stringify({
                  event_type: "input.audio.append",
                  data: silentPcmB64,
                }),
              );
            } catch {
              /* 连接中断将由 onclose 统一清理 */
            }
          }, 200);
        }
      };
      ws.onmessage = (ev) => {
        if (typeof ev.data === "string") handleServerEvent(ev.data);
      };
      ws.onerror = () => {
        setStreamError("Gemini Live WebSocket 连接失败，请检查网络或 API Key 配置。");
        setStreamState("error");
      };
      ws.onclose = (ev) => {
        const unexpected =
          wsRef.current === ws && ev.code !== 1000 && ev.code !== 1005;
        if (wsRef.current === ws) {
          wsRef.current = null;
        }
        if (wsFrameTimerRef.current !== null) {
          window.clearInterval(wsFrameTimerRef.current);
          wsFrameTimerRef.current = null;
        }
        if (wsKeepaliveTimerRef.current !== null) {
          window.clearInterval(wsKeepaliveTimerRef.current);
          wsKeepaliveTimerRef.current = null;
        }
        if (unexpected) {
          const reasonText = ev.reason ? `：${ev.reason}` : "";
          setStreamError(
            `Gemini Live WebSocket 已断开（代码 ${ev.code}${reasonText}），请检查网络或服务端 API Key。`,
          );
          setStreamState("error");
        } else {
          setStreamState((prev) => (prev === "error" ? prev : "idle"));
        }
        setStreamMode("none");
      };
    } catch (err) {
      setStreamError((err as Error).message);
      setStreamState("error");
      setStreamMode("none");
    }
  };

  const startWebRtcStream = async () => {
    stopLiveStream();
    setStreamError("");
    setCaptions([]);
    setStreamState("connecting");
    setStreamMode("webrtc");
    try {
      const displayStream = await navigator.mediaDevices.getDisplayMedia({
        video: { frameRate: 1, width: 1280, height: 720 },
        audio: false,
      });
      const micStream = await navigator.mediaDevices
        .getUserMedia({
          audio: {
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
          },
          video: false,
        })
        .catch(() => null);
      const tracks = [
        ...displayStream.getVideoTracks(),
        ...(micStream ? micStream.getAudioTracks() : []),
      ];
      mediaTracksRef.current = tracks;
      const vTrack = displayStream.getVideoTracks()[0];
      if (vTrack) {
        vTrack.onended = () => stopLiveStream();
      }

      const rawSession = await api(
        "/my-workspace/assistant/desktop/live-stream/session",
        "POST",
        { model: selectedModel },
      );
      const session = unwrapLiveStreamEnvelope<DesktopLiveStreamSession>(rawSession);
      if (!session?.interactionId || !session.authToken) {
        throw new Error("服务端未返回有效的 Gemini Live 会话信息，请稍后重试。");
      }
      sessionRef.current = session;

      const pc = new RTCPeerConnection();
      pcRef.current = pc;
      for (const track of tracks) {
        pc.addTrack(track, track.kind === "video" ? displayStream : micStream!);
      }
      // 无麦克风时显式声明 recvonly 音频轨，确保仍可接收模型语音流
      const hasLocalAudio = tracks.some((tr) => tr.kind === "audio");
      if (!hasLocalAudio && typeof pc.addTransceiver === "function") {
        pc.addTransceiver("audio", { direction: "recvonly" });
      }
      pc.ontrack = (ev) => {
        if (audioElRef.current && ev.streams[0]) {
          audioElRef.current.srcObject = ev.streams[0];
          void audioElRef.current.play().catch(() => {});
        }
      };
      const dc = pc.createDataChannel("events");
      dcRef.current = dc;
      dc.onopen = () => setStreamState("connected");
      dc.onmessage = (ev) => {
        if (typeof ev.data === "string") handleServerEvent(ev.data);
      };
      pc.onconnectionstatechange = () => {
        if (pc.connectionState === "failed") {
          stopLiveStream();
          setStreamError(
            "Gemini Live WebRTC 连接失败，请检查网络环境或防火墙设置。",
          );
          setStreamState("error");
          return;
        }
        if (pc.connectionState === "closed") {
          stopLiveStream();
        }
      };
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      const offerSdp = pc.localDescription?.sdp || offer.sdp || "";
      const rawSdp = await api(
        "/my-workspace/assistant/desktop/live-stream/webrtc-sdp",
        "POST",
        {
          interactionId: session.interactionId,
          authToken: session.authToken,
          offerSdp,
        },
      );
      const sdpPayload = unwrapLiveStreamEnvelope<{ answerSdp?: string }>(rawSdp);
      const answerSdp = sdpPayload?.answerSdp || "";
      if (!answerSdp) {
        throw new Error("Gemini Live 未返回有效的 WebRTC Answer SDP。");
      }
      await pc.setRemoteDescription({ type: "answer", sdp: answerSdp });
    } catch (err) {
      stopLiveStream();
      setStreamError((err as Error).message);
      setStreamState("error");
    }
  };

  const sendTextBargeIn = () => {
    const text = promptText.trim();
    if (!text) return;
    const sent = sendLiveEvent({
      event_type: "input",
      content: [{ type: "text", text }],
      mode: "immediate",
    });
    if (sent) {
      appendCaption(`local-${Date.now()}`, "user", text, true);
      setPromptText("");
    }
  };

  return (
    <div
      style={{
        marginTop: 8,
        padding: "8px 10px",
        borderRadius: 8,
        border: "1px solid rgba(56, 189, 248, 0.2)",
        background: "rgba(15, 23, 42, 0.45)",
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
          <EyeOutlined style={{ color: "#38bdf8" }} />
          <span style={{ fontSize: 12, fontWeight: 600 }}>
            实时看屏引擎（本机 OCR + Gemini Live）
          </span>
          {ocrWatching && <Tag color="processing">OCR 实况中</Tag>}
          {streamState === "connected" && (
            <Tag color="green">
              {streamMode === "webrtc" ? "WebRTC 实时流中" : "窗口 1 FPS 流中"}
            </Tag>
          )}
        </Space>
        <Button size="small" type="link" onClick={() => setExpanded((v) => !v)}>
          {expanded ? "收起" : "展开"}
        </Button>
      </div>

      {expanded && (
        <div style={{ marginTop: 8, display: "flex", flexDirection: "column", gap: 8 }}>
          {/* 本机实时 OCR + UIA 实况监视（0 费用立即可用） */}
          <div
            style={{
              padding: "8px 10px",
              borderRadius: 8,
              border: "1px solid rgba(148, 163, 184, 0.2)",
              background: "rgba(2, 6, 23, 0.4)",
            }}
          >
            <div
              style={{
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                flexWrap: "wrap",
                gap: 6,
              }}
            >
              <Space size={6} wrap>
                <span style={{ fontSize: 12, fontWeight: 500 }}>
                  本机实时 OCR + UIA（0 费用离线）
                </span>
                {perception && (
                  <Tag color={perception.ocrReady ? "success" : "default"}>
                    {perception.ocrReady
                      ? `Windows OCR 已就绪 · ${perception.languageTag}`
                      : "Windows OCR 未检测到中文包"}
                  </Tag>
                )}
              </Space>
              <Button
                size="small"
                type={ocrWatching ? "default" : "primary"}
                icon={ocrWatching ? <StopOutlined /> : <EyeOutlined />}
                disabled={!hasBridge}
                onClick={toggleOcrWatch}
              >
                {ocrWatching ? "停止监视" : "开启实况 OCR"}
              </Button>
            </div>
            {!hasBridge && (
              <p style={{ margin: "6px 0 0", fontSize: 11, opacity: 0.75 }}>
                请在小序 Windows 桌面端 v1.24.0+ 内使用本机实时 OCR 监视与窗口帧流桥接。
              </p>
            )}
            {ocrError && (
              <Alert
                type="warning"
                showIcon
                style={{ marginTop: 6 }}
                title={ocrError}
              />
            )}
            {ocrFrame && (
              <div style={{ marginTop: 8, display: "flex", flexDirection: "column", gap: 6 }}>
                <div style={{ fontSize: 11, opacity: 0.8 }}>
                  {ocrFrame.title} · {ocrFrame.width}×{ocrFrame.height} ·{" "}
                  {Math.round(ocrFrame.byteLength / 1024)} KB · 识别 {ocrFrame.tokens.length} 处文字 ·{" "}
                  {ocrFrame.updatedAt}
                </div>
                <img
                  src={ocrFrame.jpegDataUrl}
                  alt="本机实时窗口预览"
                  style={{
                    width: "100%",
                    maxHeight: 160,
                    objectFit: "contain",
                    borderRadius: 6,
                    border: "1px solid rgba(56, 189, 248, 0.2)",
                    background: "#020617",
                  }}
                />
                {ocrFrame.tokens.length > 0 && (
                  <div style={{ display: "flex", flexWrap: "wrap", gap: 4, maxHeight: 74, overflowY: "auto" }}>
                    {ocrFrame.tokens.slice(0, 24).map((tok) => (
                      <Tag
                        key={tok.id}
                        icon={<AimOutlined />}
                        style={{ cursor: "pointer", marginInlineEnd: 0, fontSize: 11 }}
                        title="点击在原窗口画出透明穿透激光指点框"
                        onClick={() =>
                          void showLiveGuideHighlight({
                            x: tok.x + tok.w / 2,
                            y: tok.y + tok.h / 2,
                            w: Math.max(40, tok.w),
                            h: Math.max(24, tok.h),
                            label: tok.text.slice(0, 24),
                            stepHint: "本机实时 OCR 定位",
                          }).catch(() => {})
                        }
                      >
                        {tok.text.slice(0, 14)}
                      </Tag>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Gemini Live API v1beta 实时视频流看屏 */}
          <div
            style={{
              padding: "8px 10px",
              borderRadius: 8,
              border: "1px solid rgba(56, 189, 248, 0.22)",
              background: "rgba(2, 6, 23, 0.4)",
            }}
          >
            <div
              style={{
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                flexWrap: "wrap",
                gap: 6,
              }}
            >
              <Space size={6} wrap>
                <VideoCameraOutlined style={{ color: "#38bdf8" }} />
                <span style={{ fontSize: 12, fontWeight: 500 }}>
                  Gemini Live 实时视频流（v1beta · 1 FPS）
                </span>
                {liveStatus && (
                  <Tag color={liveStatus.configured ? "success" : "default"}>
                    {liveStatus.configured ? "已配置直连" : "待配置 Key"}
                  </Tag>
                )}
              </Space>
              <Select
                size="small"
                value={selectedModel}
                onChange={(v) => setSelectedModel(v)}
                disabled={streamState !== "idle"}
                style={{ width: 175 }}
                options={[
                  { value: "gemini-live-1", label: "gemini-live-1（推荐）" },
                  { value: "gemini-live-duplex-1", label: "gemini-live-duplex-1" },
                ]}
              />
            </div>

            {liveStatus && !liveStatus.configured && (
              <p style={{ margin: "6px 0 0", fontSize: 11, opacity: 0.78, lineHeight: 1.5 }}>
                {liveStatus.hint}
              </p>
            )}
            <p style={{ margin: "4px 0 6px", fontSize: 11, opacity: 0.65 }}>
              仅在你点击开启期间共享画面/语音，绝不常驻后台；停止后立即释放轨道并吊销临时令牌。
            </p>

            <Space size={6} wrap>
              {streamState === "idle" || streamState === "error" ? (
                <>
                  {hasBridge && (
                    <Button
                      size="small"
                      type="primary"
                      disabled={!liveStatus?.configured}
                      onClick={() => void startDesktopWsStream()}
                    >
                      开启窗口 1 FPS 帧流
                    </Button>
                  )}
                  <Button
                    size="small"
                    disabled={!liveStatus?.configured}
                    onClick={() => void startWebRtcStream()}
                  >
                    WebRTC 屏幕 + 语音流
                  </Button>
                </>
              ) : (
                <Button
                  size="small"
                  danger
                  icon={<StopOutlined />}
                  onClick={stopLiveStream}
                >
                  停止实时流
                </Button>
              )}
            </Space>

            {statusError && (
              <Alert
                type="warning"
                showIcon
                style={{ marginTop: 6 }}
                title={statusError}
              />
            )}
            {streamError && (
              <Alert
                type="error"
                showIcon
                style={{ marginTop: 6 }}
                title={streamError}
              />
            )}

            {streamState === "connected" &&
              (selectedModel === "gemini-live-duplex-1" ? (
                <p style={{ margin: "6px 0 0", fontSize: 11, opacity: 0.72 }}>
                  当前为 gemini-live-duplex-1 全双工模式，不支持离散文字打断；请使用
                  WebRTC 语音实时打断，或切回 gemini-live-1 使用文字提问。
                </p>
              ) : (
                <div style={{ marginTop: 6, display: "flex", gap: 6 }}>
                  <Input
                    size="small"
                    value={promptText}
                    onChange={(e) => setPromptText(e.target.value)}
                    onPressEnter={sendTextBargeIn}
                    placeholder="即时打断提问，如：我该点哪里播放歌单？"
                  />
                  <Button
                    size="small"
                    type="primary"
                    icon={<SendOutlined />}
                    onClick={sendTextBargeIn}
                  >
                    发送
                  </Button>
                </div>
              ))}

            {captions.length > 0 && (
              <div
                style={{
                  marginTop: 6,
                  padding: "6px 8px",
                  borderRadius: 6,
                  background: "rgba(15, 23, 42, 0.72)",
                  fontSize: 12,
                  lineHeight: 1.5,
                }}
              >
                {captions.map((cap) => (
                  <div key={cap.key}>
                    <span style={{ opacity: 0.65, marginRight: 6 }}>
                      {cap.source === "user" ? "你：" : "小序："}
                    </span>
                    <span>{cap.text}</span>
                  </div>
                ))}
              </div>
            )}
            <audio ref={audioElRef} autoPlay style={{ display: "none" }} />
          </div>
        </div>
      )}
    </div>
  );
}
