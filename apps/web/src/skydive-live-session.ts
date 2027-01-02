/**
 * 小序 Skydive 实况副驾核心会话引擎（浏览器 / Windows WebView2 通用）。
 *
 * 链路：
 * - 音频采集：复用 `/realtime-pcm-capture.js`（16kHz PCM16 20ms），攒够 5 帧（100ms）合并发送，降低开销；
 * - 网络传输：优先通过服务端免代理 WebSocket 中继 `relayWsPath`（单次票据鉴权），国内免代理直连；
 * - 看屏推流：每 1000ms 调用本机 `captureLiveStreamFrame(960, 44000)`，结合智能帧差去重推送活动窗口 JPEG；
 * - 音频播放：24kHz PCM16 无间隙排播，支持 `output.interrupted` 毫秒级打断清空队列；
 * - 工具闭环：`highlight_screen_area` 直接画透明穿透激光框，`propose_desktop_action` 安全派发或纠偏电脑任务；
 * - 后台常驻：最小化主工作台窗口绝不断开，仅在主动停止、`pagehide` 或连接异常时清理资源并吊销临时令牌。
 */
import {
  desktopLaunchableApps,
  desktopPureLaunchAppIntent,
  type DesktopLaunchableApp,
  type DesktopLiveStreamModel,
  type DesktopLiveStreamSession,
} from "../../../packages/contracts/src/assistant-desktop";
import { api } from "./api";
import {
  canUseLiveStreamBridge,
  captureLiveStreamFrame,
  showLiveGuideHighlight,
  syncSkydiveHudLiveState,
} from "./desktop-client";
import {
  buildLiveRelayWsUrl,
  buildSilentPcm16kBase64,
  computeLiveFrameFingerprint,
  extractLiveAudioBase64,
  extractServerLiveEvents,
  shouldPushLiveVideoFrame,
  unwrapLiveStreamEnvelope,
} from "./desktop-live-stream-helpers";
import { bytesBase64, pcmBuffer, pcmBytes } from "./voice-pcm";

export type SkydiveLivePhase =
  | "idle"
  | "connecting"
  | "listening"
  | "thinking"
  | "speaking"
  | "error";

export type SkydiveLiveCaption = {
  key: string;
  source: "user" | "model";
  text: string;
};

export type SkydiveLiveSnapshot = {
  phase: SkydiveLivePhase;
  active: boolean;
  muted: boolean;
  micAvailable: boolean;
  micLevel: number;
  watchingWindow: string;
  captions: SkydiveLiveCaption[];
  error: string;
  model: DesktopLiveStreamModel;
};

export interface SkydiveLiveSessionCallbacks {
  onChange: (snapshot: SkydiveLiveSnapshot) => void;
  onProposeAction: (instruction: string) => Promise<void>;
  onLaunchApp?: (
    app: DesktopLaunchableApp,
  ) => Promise<{ label: string; switched?: boolean }>;
}

export interface SkydiveLiveStartOptions {
  model?: DesktopLiveStreamModel;
  minimizeHost?: boolean;
}

const MAX_CAPTIONS = 3;
const PCM_MERGE_FRAMES = 3; // 3 * 20ms = 60ms，降低语音上行分包延迟
const HUD_SYNC_THROTTLE_MS = 250;
const MIC_LEVEL_THROTTLE_MS = 120;
const RELAY_READY_TIMEOUT_MS = 18_000;

/** 计算 16-bit LE 单声道 PCM 帧的归一化音量电平（0..1）。 */
function computePcm16Level(buffer: ArrayBuffer): number {
  const view = new DataView(buffer);
  const sampleCount = Math.floor(view.byteLength / 2);
  if (sampleCount <= 0) return 0;
  let sumSq = 0;
  for (let i = 0; i < sampleCount; i++) {
    const sample = view.getInt16(i * 2, true) / 32768;
    sumSq += sample * sample;
  }
  const rms = Math.sqrt(sumSq / sampleCount);
  return Math.min(1, rms * 4.5);
}

export class SkydiveLiveSession {
  private callbacks: SkydiveLiveSessionCallbacks;
  private phase: SkydiveLivePhase = "idle";
  private model: DesktopLiveStreamModel = "gemini-live-1";
  private muted = false;
  private micAvailable = true;
  private micLevel = 0;
  private lastMicLevelAt = 0;
  private watchingWindow = "";
  private captions: SkydiveLiveCaption[] = [];
  private error = "";
  private closed = false;
  private ready = false;
  private connectedOnce = false;
  private minimizeOnReady = false;
  private hasMinimized = false;

  private sessionInfo: DesktopLiveStreamSession | null = null;
  private socket: WebSocket | null = null;
  private audioCtx: AudioContext | null = null;
  private mediaStream: MediaStream | null = null;
  private sourceNode: MediaStreamAudioSourceNode | null = null;
  private captureNode: AudioWorkletNode | null = null;
  private silenceGain: GainNode | null = null;
  private pcmChunks: Uint8Array[] = [];
  private playingSources = new Set<AudioBufferSourceNode>();
  private outputUntil = 0;

  private frameTimer: number | null = null;
  private keepaliveTimer: number | null = null;
  private readyTimer: number | null = null;
  private hudSyncTimer: number | null = null;
  private lastHudSyncAt = 0;
  private lastFrameFingerprint = "";
  private lastFramePushedAt = 0;
  private frameBusy = false;

  constructor(callbacks: SkydiveLiveSessionCallbacks) {
    this.callbacks = callbacks;
  }

  getSnapshot(): SkydiveLiveSnapshot {
    return {
      phase: this.phase,
      active: this.phase !== "idle" && this.phase !== "error",
      muted: this.muted,
      micAvailable: this.micAvailable,
      micLevel: this.micLevel,
      watchingWindow: this.watchingWindow,
      captions: this.captions,
      error: this.error,
      model: this.model,
    };
  }

  private emit(immediateHud = false) {
    const snap = this.getSnapshot();
    this.callbacks.onChange(snap);
    this.scheduleHudSync(snap, immediateHud);
  }

  private latestCaptionText(): string {
    const last = this.captions[this.captions.length - 1];
    if (!last) return "";
    const prefix = last.source === "user" ? "你：" : "小序：";
    return (prefix + last.text).slice(0, 180);
  }

  private pushHudNow(snap: SkydiveLiveSnapshot, minimizeHost = false) {
    if (!canUseLiveStreamBridge()) return;
    this.lastHudSyncAt = Date.now();
    void syncSkydiveHudLiveState({
      active: snap.active,
      phase: snap.phase,
      windowTitle: snap.watchingWindow,
      caption: snap.active ? this.latestCaptionText() : "",
      ...(minimizeHost ? { minimizeHost: true } : {}),
    }).catch(() => {});
  }

  private scheduleHudSync(snap: SkydiveLiveSnapshot, immediate: boolean) {
    if (!canUseLiveStreamBridge()) return;
    const now = Date.now();
    if (immediate || now - this.lastHudSyncAt >= HUD_SYNC_THROTTLE_MS) {
      if (this.hudSyncTimer !== null) {
        window.clearTimeout(this.hudSyncTimer);
        this.hudSyncTimer = null;
      }
      this.pushHudNow(snap, false);
      return;
    }
    if (this.hudSyncTimer === null) {
      const wait = Math.max(40, HUD_SYNC_THROTTLE_MS - (now - this.lastHudSyncAt));
      this.hudSyncTimer = window.setTimeout(() => {
        this.hudSyncTimer = null;
        this.pushHudNow(this.getSnapshot(), false);
      }, wait);
    }
  }

  private sendJson(payload: Record<string, unknown>): boolean {
    if (this.closed || !this.socket || this.socket.readyState !== WebSocket.OPEN) {
      return false;
    }
    try {
      this.socket.send(JSON.stringify(payload));
      return true;
    } catch {
      return false;
    }
  }

  private clearPlayback() {
    for (const node of this.playingSources) {
      node.onended = null;
      try {
        node.stop();
      } catch {
        /* 已停止 */
      }
      node.disconnect();
    }
    this.playingSources.clear();
    this.outputUntil = 0;
  }

  private playPcmChunk(base64: string) {
    const ctx = this.audioCtx;
    if (!ctx || this.closed) return;
    const schedulePlay = () => {
      if (this.closed || this.audioCtx !== ctx) return;
      try {
        const bytes = pcmBytes(base64);
        if (!bytes.length || bytes.length % 2 !== 0) return;
        const buffer = pcmBuffer(ctx, bytes);
        const startAt = Math.max(ctx.currentTime + 0.02, this.outputUntil);
        const source = ctx.createBufferSource();
        source.buffer = buffer;
        source.connect(ctx.destination);
        this.playingSources.add(source);
        this.outputUntil = startAt + buffer.duration;
        if (this.phase !== "speaking") {
          this.phase = "speaking";
          this.emit(true);
        }
        source.onended = () => {
          this.playingSources.delete(source);
          source.disconnect();
          if (!this.closed && this.playingSources.size === 0 && this.ready) {
            this.phase = "listening";
            this.emit(true);
          }
        };
        source.start(startAt);
      } catch {
        /* 忽略单包音频解码异常 */
      }
    };
    if (ctx.state === "suspended") {
      void ctx
        .resume()
        .then(schedulePlay)
        .catch(() => {});
      return;
    }
    schedulePlay();
  }

  private flushPcmFrames() {
    if (!this.pcmChunks.length || !this.ready || this.muted) {
      this.pcmChunks = [];
      return;
    }
    let total = 0;
    for (const chunk of this.pcmChunks) total += chunk.byteLength;
    const merged = new Uint8Array(total);
    let offset = 0;
    for (const chunk of this.pcmChunks) {
      merged.set(chunk, offset);
      offset += chunk.byteLength;
    }
    this.pcmChunks = [];
    this.sendJson({
      event_type: "input.audio.append",
      data: bytesBase64(merged),
    });
  }

  private appendCaption(
    transcriptId: string,
    source: "user" | "model",
    text: string,
    replace: boolean,
  ) {
    if (!text) return;
    const key = `${source}:${transcriptId}`;
    const idx = this.captions.findIndex((item) => item.key === key);
    if (idx >= 0) {
      const next = [...this.captions];
      next[idx] = {
        ...next[idx],
        text: replace ? text : next[idx].text + text,
      };
      this.captions = next.slice(-MAX_CAPTIONS);
    } else {
      this.captions = [...this.captions, { key, source, text }].slice(-MAX_CAPTIONS);
    }
    this.emit(false);
  }

  private async handleToolCall(msg: Record<string, unknown>) {
    const callId = typeof msg.call_id === "string" ? msg.call_id : "";
    const name = typeof msg.name === "string" ? msg.name : "";
    const args =
      msg.arguments && typeof msg.arguments === "object"
        ? (msg.arguments as Record<string, unknown>)
        : {};
    if (!callId || !name) return;

    if (name === "highlight_screen_area") {
      try {
        const label = String(args.label ?? "指点位置");
        const stepHint = args.stepHint ? String(args.stepHint) : undefined;
        if (canUseLiveStreamBridge()) {
          await showLiveGuideHighlight({
            x: Number(args.x ?? 500),
            y: Number(args.y ?? 500),
            w: args.w !== undefined ? Number(args.w) : 120,
            h: args.h !== undefined ? Number(args.h) : 56,
            label,
            stepHint,
          });
        }
        this.appendCaption(
          `guide-${callId}`,
          "model",
          stepHint ? `${label}：${stepHint}` : `已指点位置：${label}`,
          true,
        );
        this.sendJson({
          event_type: "function_result",
          call_id: callId,
          name,
          is_error: false,
          result: { ok: true, highlighted: true },
        });
      } catch (err) {
        this.sendJson({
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
        this.sendJson({
          event_type: "function_result",
          call_id: callId,
          name,
          is_error: true,
          result: { error: "不允许自动启动非白名单应用" },
        });
        return;
      }
      if (!this.callbacks.onLaunchApp) {
        this.sendJson({
          event_type: "function_result",
          call_id: callId,
          name,
          is_error: true,
          result: { error: "当前环境暂不支持秒开应用" },
        });
        return;
      }
      try {
        const res = await this.callbacks.onLaunchApp(appKey);
        this.appendCaption(
          `launch-${callId}`,
          "model",
          res.switched ? `已切到「${res.label}」` : `已秒开「${res.label}」`,
          true,
        );
        this.pushHudNow(this.getSnapshot(), false);
        this.sendJson({
          event_type: "function_result",
          call_id: callId,
          name,
          is_error: false,
          result: { ok: true, launched: true, switched: Boolean(res.switched), app: appKey },
        });
      } catch (err) {
        this.appendCaption(
          `launch-err-${callId}`,
          "model",
          `暂无法打开该应用：${(err as Error).message}`,
          true,
        );
        this.pushHudNow(this.getSnapshot(), false);
        this.sendJson({
          event_type: "function_result",
          call_id: callId,
          name,
          is_error: true,
          result: { error: (err as Error).message },
        });
      }
      return;
    }

    if (name === "propose_desktop_action") {
      const instruction = String(args.instruction ?? "").trim().slice(0, 400);
      if (!instruction) {
        this.sendJson({
          event_type: "function_result",
          call_id: callId,
          name,
          is_error: true,
          result: { error: "指令为空" },
        });
        return;
      }
      // 兜底加速：若模型仍通过 propose_desktop_action 发出纯“打开某白名单应用”，优先走本机秒开，失败再平滑回退云端队列
      const pureApp = desktopPureLaunchAppIntent(instruction);
      if (pureApp && this.callbacks.onLaunchApp) {
        try {
          const res = await this.callbacks.onLaunchApp(pureApp);
          this.appendCaption(
            `launch-${callId}`,
            "model",
            res.switched ? `已切到「${res.label}」` : `已秒开「${res.label}」`,
            true,
          );
          this.pushHudNow(this.getSnapshot(), false);
          this.sendJson({
            event_type: "function_result",
            call_id: callId,
            name,
            is_error: false,
            result: { ok: true, launched: true, switched: Boolean(res.switched), app: pureApp },
          });
          return;
        } catch {
          // 本机秒开失败时自动回退至常规任务队列
        }
      }
      try {
        await this.callbacks.onProposeAction(instruction);
        this.appendCaption(
          `action-${callId}`,
          "model",
          `已派发电脑指令：${instruction}`,
          true,
        );
        this.pushHudNow(this.getSnapshot(), false);
        this.sendJson({
          event_type: "function_result",
          call_id: callId,
          name,
          is_error: false,
          result: { ok: true, submitted: instruction },
        });
      } catch (err) {
        this.appendCaption(
          `action-err-${callId}`,
          "model",
          `暂无法执行「${instruction}」：${(err as Error).message}`,
          true,
        );
        this.pushHudNow(this.getSnapshot(), false);
        this.sendJson({
          event_type: "function_result",
          call_id: callId,
          name,
          is_error: true,
          result: { error: (err as Error).message },
        });
      }
    }
  }

  private handleServerMessage(rawText: string) {
    const events = extractServerLiveEvents(rawText);
    for (const msg of events) {
      const evType = typeof msg.event_type === "string" ? msg.event_type : "";
      if (evType === "xuti.relay_ready" || evType === "interaction.connected") {
        this.markConnected();
        continue;
      }
      const audioB64 = extractLiveAudioBase64(msg);
      if (audioB64) {
        this.playPcmChunk(audioB64);
        continue;
      }
      if (
        evType === "output.transcript.start" ||
        evType === "output.transcript.delta" ||
        evType === "output.transcript.stop"
      ) {
        const tid = String(msg.transcript_id ?? "default");
        const source = msg.source === "user" ? "user" : "model";
        const text = typeof msg.text === "string" ? msg.text : "";
        const replace =
          evType === "output.transcript.stop" || msg.replace === true;
        this.appendCaption(tid, source, text, replace);
        if (source === "user" && evType === "output.transcript.stop" && text.trim()) {
          this.phase = "thinking";
          this.emit(true);
        }
        continue;
      }
      if (evType === "output.interrupted") {
        this.clearPlayback();
        if (this.ready) {
          this.phase = "listening";
          this.emit(true);
        }
        continue;
      }
      if (evType === "interaction.status_update") {
        const status = typeof msg.status === "string" ? msg.status : "";
        if (status === "in_progress" && this.playingSources.size === 0 && this.ready) {
          this.phase = "thinking";
          this.emit(true);
        } else if (status === "idle" && this.playingSources.size === 0 && this.ready) {
          this.phase = "listening";
          this.emit(true);
        }
        continue;
      }
      if (evType === "function_call") {
        void this.handleToolCall(msg);
        continue;
      }
      if (evType === "error") {
        const errObj = msg.error as { message?: string; code?: string } | undefined;
        this.fail(errObj?.message || errObj?.code || "实况副驾连接出现异常");
        return;
      }
    }
  }

  private markConnected() {
    if (this.closed || this.connectedOnce) return;
    if (this.readyTimer !== null) {
      window.clearTimeout(this.readyTimer);
      this.readyTimer = null;
    }
    this.connectedOnce = true;
    this.ready = true;
    this.phase = "listening";
    this.captureNode?.port.postMessage({ active: !this.muted });
    const shouldMinimize = this.minimizeOnReady && !this.hasMinimized;
    if (shouldMinimize) this.hasMinimized = true;
    this.pushHudNow(this.getSnapshot(), shouldMinimize);
    this.callbacks.onChange(this.getSnapshot());
    this.startFrameLoop();
    this.startKeepaliveLoop();
  }

  private async pushOneFrame() {
    if (this.closed || !this.ready || this.frameBusy || !canUseLiveStreamBridge()) {
      return;
    }
    this.frameBusy = true;
    try {
      const frame = await captureLiveStreamFrame(960, 44000, undefined, false);
      if (this.closed || !this.ready || frame.busy || !frame.hasWindow || !frame.jpegBase64) {
        return;
      }
      const nextWin = [frame.app, frame.title].filter(Boolean).join(" · ") || "当前窗口";
      if (nextWin !== this.watchingWindow) {
        this.watchingWindow = nextWin;
        this.emit(false);
      }
      const fingerprint = computeLiveFrameFingerprint(frame);
      const nowMs = Date.now();
      if (
        shouldPushLiveVideoFrame({
          fingerprint,
          lastFingerprint: this.lastFrameFingerprint,
          nowMs,
          lastPushedAtMs: this.lastFramePushedAt,
        })
      ) {
        const sent = this.sendJson({
          event_type: "input.video.append",
          data: frame.jpegBase64,
          mime_type: "image/jpeg",
        });
        if (sent) {
          this.lastFrameFingerprint = fingerprint;
          this.lastFramePushedAt = nowMs;
        }
      }
    } catch {
      /* 单帧抓屏失败不影响双向语音 */
    } finally {
      this.frameBusy = false;
    }
  }

  private startFrameLoop() {
    if (this.frameTimer !== null || !canUseLiveStreamBridge()) return;
    void this.pushOneFrame();
    this.frameTimer = window.setInterval(() => {
      void this.pushOneFrame();
    }, 1000);
  }

  private startKeepaliveLoop() {
    if (this.keepaliveTimer !== null) return;
    // gemini-live-duplex-1 需在静音/无麦克风时持续发送 16kHz 静音 PCM 帧避免 60s 空闲超时
    if (this.model !== "gemini-live-duplex-1") return;
    const silentB64 = buildSilentPcm16kBase64(200);
    this.keepaliveTimer = window.setInterval(() => {
      if (this.closed || !this.ready) return;
      if (!this.micAvailable || this.muted) {
        this.sendJson({ event_type: "input.audio.append", data: silentB64 });
      }
    }, 200);
  }

  async start(options: SkydiveLiveStartOptions = {}) {
    this.model = options.model || "gemini-live-1";
    this.minimizeOnReady = Boolean(options.minimizeHost);
    this.hasMinimized = false;
    this.closed = false;
    this.ready = false;
    this.connectedOnce = false;
    this.micLevel = 0;
    this.lastMicLevelAt = 0;
    this.error = "";
    this.captions = [];
    this.watchingWindow = "";
    this.lastFrameFingerprint = "";
    this.lastFramePushedAt = 0;
    this.phase = "connecting";
    this.emit(true);

    try {
      const ctx = new AudioContext({ latencyHint: "interactive" });
      this.audioCtx = ctx;
      await ctx.resume();
      if (this.closed) return;

      // 在最小化主窗口之前申请麦克风权限，确保授权弹窗不会被遮挡
      if (navigator.mediaDevices?.getUserMedia) {
        try {
          const stream = await navigator.mediaDevices.getUserMedia({
            audio: {
              echoCancellation: true,
              noiseSuppression: true,
              autoGainControl: true,
              channelCount: 1,
            },
            video: false,
          });
          if (this.closed) {
            stream.getTracks().forEach((tr) => tr.stop());
            return;
          }
          this.mediaStream = stream;
          this.micAvailable = true;
          await ctx.audioWorklet.addModule("/realtime-pcm-capture.js");
          if (this.closed) return;
          const capture = new AudioWorkletNode(ctx, "xuti-realtime-pcm", {
            numberOfInputs: 1,
            numberOfOutputs: 1,
            outputChannelCount: [1],
          });
          capture.port.onmessage = (ev: MessageEvent<ArrayBuffer>) => {
            if (this.closed || !this.ready || this.muted) return;
            if (!(ev.data instanceof ArrayBuffer) || ev.data.byteLength !== 640) {
              return;
            }
            const now = Date.now();
            if (now - this.lastMicLevelAt >= MIC_LEVEL_THROTTLE_MS) {
              this.lastMicLevelAt = now;
              this.micLevel = computePcm16Level(ev.data);
              this.callbacks.onChange(this.getSnapshot());
            }
            this.pcmChunks.push(new Uint8Array(ev.data));
            if (this.pcmChunks.length >= PCM_MERGE_FRAMES) {
              this.flushPcmFrames();
            }
          };
          const source = ctx.createMediaStreamSource(stream);
          const silence = ctx.createGain();
          silence.gain.value = 0;
          source.connect(capture);
          capture.connect(silence);
          silence.connect(ctx.destination);
          this.captureNode = capture;
          this.sourceNode = source;
          this.silenceGain = silence;
        } catch {
          // 无麦克风或暂未授权时降级为“仅听 + 看屏 + 文字插话”模式
          this.micAvailable = false;
        }
      } else {
        this.micAvailable = false;
      }

      if (this.closed) return;
      const rawSession = await api(
        "/my-workspace/assistant/desktop/live-stream/session",
        "POST",
        { model: this.model },
      );
      const session = unwrapLiveStreamEnvelope<DesktopLiveStreamSession>(rawSession);
      if (!session?.interactionId || !session.authToken || !session.relayWsPath || !session.relayTicket) {
        throw new Error("服务端未返回有效的实况副驾中继凭证，请稍后重试。");
      }
      if (this.closed) {
        void api("/my-workspace/assistant/desktop/live-stream/revoke", "POST", {
          interactionId: session.interactionId,
          authToken: session.authToken,
        }).catch(() => {});
        return;
      }
      this.sessionInfo = session;

      const relayUrl = buildLiveRelayWsUrl(session.relayWsPath, window.location.href);
      const socket = new WebSocket(relayUrl);
      this.socket = socket;
      if (this.readyTimer !== null) {
        window.clearTimeout(this.readyTimer);
      }
      this.readyTimer = window.setTimeout(() => {
        this.readyTimer = null;
        if (!this.closed && !this.connectedOnce) {
          this.fail("实况副驾连接超时，请稍后重试");
        }
      }, RELAY_READY_TIMEOUT_MS);

      socket.onopen = () => {
        if (this.closed) return;
        socket.send(
          JSON.stringify({
            type: "authenticate",
            ticket: session.relayTicket,
          }),
        );
      };
      socket.onmessage = (ev) => {
        if (typeof ev.data === "string") {
          this.handleServerMessage(ev.data);
          return;
        }
        if (ev.data instanceof Blob) {
          void ev.data
            .text()
            .then((text) => {
              if (!this.closed) this.handleServerMessage(text);
            })
            .catch(() => {});
        }
      };
      socket.onerror = () => {
        if (!this.closed) {
          this.fail("实况副驾连接失败，请检查网络后重试。");
        }
      };
      socket.onclose = (ev) => {
        if (!this.closed) {
          const reason = ev.reason ? `：${ev.reason}` : "";
          this.fail(
            this.connectedOnce
              ? `实况副驾连接已断开（代码 ${ev.code}${reason}）`
              : `实况副驾未能建立连接（代码 ${ev.code}${reason}）`,
          );
        }
      };
    } catch (err) {
      if (!this.closed) {
        this.fail((err as Error).message || "开启实况副驾失败");
      }
    }
  }

  toggleMute() {
    this.muted = !this.muted;
    this.captureNode?.port.postMessage({ active: this.ready && !this.muted });
    if (this.muted) {
      this.pcmChunks = [];
      this.micLevel = 0;
    }
    this.mediaStream?.getAudioTracks().forEach((tr) => {
      tr.enabled = !this.muted;
    });
    this.emit(false);
    return this.muted;
  }

  sendText(text: string): boolean {
    const clean = text.trim();
    if (!clean || !this.ready || this.closed) return false;
    if (this.model === "gemini-live-duplex-1") return false;
    this.clearPlayback();
    const sent = this.sendJson({
      event_type: "input",
      content: [{ type: "text", text: clean }],
      mode: "immediate",
    });
    if (sent) {
      this.appendCaption(`local-${Date.now()}`, "user", clean, true);
      this.phase = "thinking";
      this.emit(true);
    }
    return sent;
  }

  private fail(message: string) {
    if (this.closed) return;
    this.error = message;
    this.cleanupResources();
    this.phase = "error";
    this.emit(true);
  }

  stop() {
    if (this.closed) return;
    this.micLevel = 0;
    this.lastMicLevelAt = 0;
    this.error = "";
    this.cleanupResources();
    this.phase = "idle";
    this.emit(true);
  }

  private cleanupResources() {
    this.closed = true;
    this.ready = false;
    this.micLevel = 0;
    if (this.readyTimer !== null) {
      window.clearTimeout(this.readyTimer);
      this.readyTimer = null;
    }
    if (this.frameTimer !== null) {
      window.clearInterval(this.frameTimer);
      this.frameTimer = null;
    }
    if (this.keepaliveTimer !== null) {
      window.clearInterval(this.keepaliveTimer);
      this.keepaliveTimer = null;
    }
    if (this.hudSyncTimer !== null) {
      window.clearTimeout(this.hudSyncTimer);
      this.hudSyncTimer = null;
    }
    this.pcmChunks = [];
    this.clearPlayback();

    const sock = this.socket;
    this.socket = null;
    if (sock) {
      try {
        if (sock.readyState === WebSocket.OPEN) {
          sock.send(JSON.stringify({ event_type: "interaction.complete" }));
        }
        sock.close(1000);
      } catch {
        /* 忽略关闭异常 */
      }
    }

    if (this.captureNode) {
      try {
        this.captureNode.port.postMessage({ active: false });
        this.captureNode.port.onmessage = null;
        this.captureNode.port.close();
        this.captureNode.disconnect();
      } catch {
        /* 忽略 */
      }
      this.captureNode = null;
    }
    if (this.sourceNode) {
      try {
        this.sourceNode.disconnect();
      } catch {
        /* 忽略 */
      }
      this.sourceNode = null;
    }
    if (this.silenceGain) {
      try {
        this.silenceGain.disconnect();
      } catch {
        /* 忽略 */
      }
      this.silenceGain = null;
    }
    if (this.mediaStream) {
      for (const track of this.mediaStream.getTracks()) {
        try {
          track.stop();
        } catch {
          /* 忽略 */
        }
      }
      this.mediaStream = null;
    }
    if (this.audioCtx) {
      void this.audioCtx.close().catch(() => {});
      this.audioCtx = null;
    }

    const oldSession = this.sessionInfo;
    this.sessionInfo = null;
    if (oldSession) {
      void api("/my-workspace/assistant/desktop/live-stream/revoke", "POST", {
        interactionId: oldSession.interactionId,
        authToken: oldSession.authToken,
      }).catch(() => {});
    }
  }
}
