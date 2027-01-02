/**
 * 小序实况副驾（Skydive / Gemini Live API v1beta）免代理双向 WebSocket 中继模块。
 *
 * 设计要点：
 * 1. 浏览器 / Windows 桌面端 WebView2 仅连接同源
 *    `wss://<APP_ORIGIN>/api/v1/my-workspace/assistant/desktop/live-stream/sessions/:interactionId/socket`，
 *    由海外部署的 `vip-api` 使用请求头 `x-goog-api-key` 直连 Google Gemini Live，彻底绕开国内网络阻断且主密钥绝不离开服务端。
 * 2. 兼容双通道：
 *    - 默认模型 `gemini-live-1` 直连官方文档 100% 完备稳定的 `BidiGenerateContent` WebSocket（v1beta），
 *      严格等待上游返回 `setupComplete` 后才下发 `xuti.relay_ready`；
 *    - `gemini-live-duplex-1` 走 Live Interactions WebSocket（v1beta），使用请求头 `x-goog-api-key` 传临时 `auth_token`，
 *      等待 `interaction.connected` 或首个有效服务端事件后下发 `xuti.relay_ready`。
 * 3. 统一使用 `decodeWsPayloadToUtf8` 解码上游文本/Binary JSON 帧，彻底修复此前丢弃 Binary 帧导致 0 语音/0 字幕的根因。
 * 4. 保留单次 43 位票据鉴权、上行事件白名单、反压丢弃视频帧保语音、错误脱敏、20s 客户端心跳、45s 空闲静音保活、断连吊销令牌与脱敏结构化日志。
 */
import type { IncomingMessage, Server } from "node:http";
import type { Duplex } from "node:stream";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import WebSocket, { WebSocketServer, type RawData } from "ws";
import type { DesktopLiveStreamModel } from "../../../../../packages/contracts/src/assistant-desktop.js";
import type { Context } from "../../core.js";
import { assertUserAiQuota } from "../../ai-user-quota.js";
import { actorForSessionHash } from "../auth/service.js";
import { requireAssistant } from "./assistant-memory.js";
import {
  buildSafeLiveTools,
  DEFAULT_LIVE_SYSTEM_INSTRUCTION,
  GEMINI_LIVE_WS_BASE,
  resolveGeminiLiveCredential,
  revokeDesktopLiveStreamToken,
  sanitizeUpstreamText,
} from "./desktop-live-stream.js";

/** Gemini Live BidiGenerateContent（v1beta）官方稳定 WebSocket 地址。 */
export const GEMINI_BIDI_LIVE_WS_URL =
  "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent";

const RELAY_ROUTE =
  /^\/api\/v1\/my-workspace\/assistant\/desktop\/live-stream\/sessions\/([^/?#]+)\/socket(?:\?.*)?$/i;
const INTERACTION_ID_PATTERN = /^[A-Za-z0-9_.:-]{4,160}$/;
const RELAY_TICKET_PATTERN = /^[\w-]{43}$/;
const TICKET_TTL_MS = 120_000;
const MAX_PENDING_TICKETS = 512;
const AUTH_TIMEOUT_MS = 15_000;
const UPSTREAM_SETUP_TIMEOUT_MS = 12_000;
const HEARTBEAT_INTERVAL_MS = 20_000;
const BIDI_KEEPALIVE_CHECK_MS = 15_000;
const BIDI_IDLE_KEEPALIVE_MS = 45_000;
const MAX_SESSION_DURATION_MS = 60 * 60 * 1000;
const VIDEO_DROP_BACKPRESSURE_BYTES = 512 * 1024;
const HARD_CLOSE_BACKPRESSURE_BYTES = 2 * 1024 * 1024;
/** 20ms 16kHz 16-bit 单声道全零静音 PCM，防止 BidiGenerateContent 120 秒空闲超时（WS 1008）。 */
const SILENT_20MS_PCM_B64 = Buffer.alloc(640).toString("base64");

export interface RelayTicketRecord {
  interactionId: string;
  userId: string;
  authToken: string;
  model: DesktopLiveStreamModel;
  systemInstruction: string;
  voice: string;
  language: string;
  expiresAt: number;
}

export interface BidiRelayTranslatorState {
  userSpeaking: boolean;
  userTurnSeq: number;
  modelSpeaking: boolean;
  modelTurnSeq: number;
}

/** 创建 BidiGenerateContent 下行事件翻译器状态。 */
export function createBidiTranslatorState(): BidiRelayTranslatorState {
  return {
    userSpeaking: false,
    userTurnSeq: 0,
    modelSpeaking: false,
    modelTurnSeq: 0,
  };
}

const pendingTickets = new Map<string, RelayTicketRecord>();
const activeRelayClosers = new Set<() => void>();

function pruneExpiredTickets(now = Date.now()) {
  for (const [ticket, record] of pendingTickets) {
    if (record.expiresAt <= now) {
      pendingTickets.delete(ticket);
    }
  }
}

/** 为刚创建的 Gemini Live 会话签发一次性短期中继鉴权票据（43 位 base64url）。 */
export function registerDesktopLiveRelayTicket(input: {
  interactionId: string;
  userId: string;
  authToken: string;
  model: DesktopLiveStreamModel;
  systemInstruction?: string;
  voice?: string;
  language?: string;
}): string {
  const now = Date.now();
  pruneExpiredTickets(now);
  while (pendingTickets.size >= MAX_PENDING_TICKETS) {
    const oldestKey = pendingTickets.keys().next().value;
    if (!oldestKey) break;
    pendingTickets.delete(oldestKey);
  }
  const ticket = randomBytes(32).toString("base64url");
  pendingTickets.set(ticket, {
    interactionId: input.interactionId,
    userId: input.userId,
    authToken: input.authToken,
    model: input.model,
    systemInstruction:
      input.systemInstruction?.trim() || DEFAULT_LIVE_SYSTEM_INSTRUCTION,
    voice: input.voice?.trim() || "Fola",
    language: input.language?.trim() || "zh-CN",
    expiresAt: now + TICKET_TTL_MS,
  });
  return ticket;
}

/** 原子认领并销毁一次性中继票据；任何格式错误、过期或归属不匹配均返回 null。 */
export function claimDesktopLiveRelayTicket(
  interactionId: string,
  userId: string,
  ticket: string,
): RelayTicketRecord | null {
  if (!RELAY_TICKET_PATTERN.test(ticket)) return null;
  const record = pendingTickets.get(ticket);
  if (!record) return null;
  if (record.expiresAt <= Date.now()) {
    pendingTickets.delete(ticket);
    return null;
  }
  if (record.interactionId !== interactionId || record.userId !== userId) {
    return null;
  }
  pendingTickets.delete(ticket);
  return record;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * 统一将 ws 接收到的 RawData（string / Buffer / Buffer[] / ArrayBuffer）解码为 UTF-8 字符串，
 * 避免 Google Live WebSocket 以 Binary frame 下发 UTF-8 JSON 时被静默丢弃。
 */
export function decodeWsPayloadToUtf8(data: RawData | string): string {
  if (typeof data === "string") return data;
  if (Buffer.isBuffer(data)) return data.toString("utf8");
  if (Array.isArray(data)) return Buffer.concat(data).toString("utf8");
  if (data instanceof ArrayBuffer) return Buffer.from(data).toString("utf8");
  return String(data ?? "");
}

/** 将 JSON Schema 的 type 字段递归转换为 BidiGenerateContent 要求的大写枚举格式。 */
function uppercaseSchemaTypes(node: unknown): unknown {
  if (Array.isArray(node)) {
    return node.map((item) => uppercaseSchemaTypes(item));
  }
  if (!isPlainObject(node)) return node;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(node)) {
    if (key === "type" && typeof value === "string") {
      out[key] = value.toUpperCase();
    } else if (key === "properties" && isPlainObject(value)) {
      const props: Record<string, unknown> = {};
      for (const [propKey, propVal] of Object.entries(value)) {
        props[propKey] = uppercaseSchemaTypes(propVal);
      }
      out[key] = props;
    } else {
      out[key] = uppercaseSchemaTypes(value);
    }
  }
  return out;
}

/** 严格按官方 v1beta BidiGenerateContentSetup schema 构造首包配置。 */
export function buildBidiSetupMessage(params: {
  model: DesktopLiveStreamModel;
  voice: string;
  systemInstruction: string;
}): Record<string, unknown> {
  const functionDeclarations = buildSafeLiveTools().map((tool) => ({
    name: tool.name,
    description: tool.description,
    parameters: uppercaseSchemaTypes(tool.parameters),
  }));

  return {
    setup: {
      model: `models/${params.model}`,
      generationConfig: {
        responseModalities: ["AUDIO"],
        speechConfig: {
          voiceConfig: {
            prebuiltVoiceConfig: {
              voiceName: params.voice || "Fola",
            },
          },
        },
        // BidiGenerateContent 必须使用全大写枚举值 MINIMAL（小写会导致 WS 1007）
        thinkingConfig: {
          thinkingLevel: "MINIMAL",
        },
      },
      // 低延迟 VAD 配置：缩短说完后的静默等待，加速工具触发与首包响应
      realtimeInputConfig: {
        automaticActivityDetection: {
          startOfSpeechSensitivity: "START_SENSITIVITY_HIGH",
          endOfSpeechSensitivity: "END_SENSITIVITY_HIGH",
          prefixPaddingMs: 100,
          silenceDurationMs: 400,
        },
      },
      systemInstruction: {
        parts: [{ text: params.systemInstruction || DEFAULT_LIVE_SYSTEM_INSTRUCTION }],
      },
      inputAudioTranscription: {},
      outputAudioTranscription: {},
      contextWindowCompression: {
        slidingWindow: {},
      },
      tools: [{ functionDeclarations }],
    },
  };
}

/** 严格白名单校验前端发往 Gemini Live 中继的上行 JSON 事件。 */
export function validateLiveRelayClientEvent(
  raw: unknown,
): Record<string, unknown> | null {
  if (!isPlainObject(raw)) return null;
  const eventType = raw.event_type;
  if (typeof eventType !== "string") return null;

  if (
    eventType === "interaction.complete" ||
    eventType === "interaction.cancel" ||
    eventType === "interaction.disconnect" ||
    eventType === "interaction.connect"
  ) {
    return { event_type: eventType };
  }

  if (eventType === "input.audio.append") {
    const data = raw.data;
    if (typeof data !== "string" || data.length === 0 || data.length > 65536) {
      return null;
    }
    return { event_type: "input.audio.append", data };
  }

  if (eventType === "input.video.append") {
    const data = raw.data;
    if (
      typeof data !== "string" ||
      data.length === 0 ||
      data.length > 180000 ||
      raw.mime_type !== "image/jpeg"
    ) {
      return null;
    }
    return {
      event_type: "input.video.append",
      data,
      mime_type: "image/jpeg",
    };
  }

  if (eventType === "input") {
    const content = raw.content;
    if (!Array.isArray(content) || content.length === 0 || content.length > 8) {
      return null;
    }
    const mode = raw.mode;
    if (mode !== undefined && mode !== "queue" && mode !== "immediate") {
      return null;
    }
    const out: Record<string, unknown> = { event_type: "input", content };
    if (mode !== undefined) out.mode = mode;
    return out;
  }

  if (eventType === "function_result") {
    const callId = raw.call_id;
    const name = raw.name;
    const isError = raw.is_error;
    const result = raw.result;
    if (
      typeof callId !== "string" ||
      callId.length === 0 ||
      callId.length > 160 ||
      typeof name !== "string" ||
      name.length === 0 ||
      name.length > 80 ||
      typeof isError !== "boolean" ||
      !isPlainObject(result)
    ) {
      return null;
    }
    return {
      event_type: "function_result",
      call_id: callId,
      name,
      is_error: isError,
      result,
    };
  }

  return null;
}

/** 将前端统一上行事件转换为 BidiGenerateContent 客户端 JSON 消息。 */
export function translateClientEventToBidi(
  event: Record<string, unknown>,
): Record<string, unknown> | null {
  const eventType = event.event_type;
  if (eventType === "input.audio.append" && typeof event.data === "string") {
    return {
      realtimeInput: {
        audio: {
          data: event.data,
          mimeType: "audio/pcm;rate=16000",
        },
      },
    };
  }
  if (eventType === "input.video.append" && typeof event.data === "string") {
    return {
      realtimeInput: {
        video: {
          data: event.data,
          mimeType: "image/jpeg",
        },
      },
    };
  }
  if (eventType === "input" && Array.isArray(event.content)) {
    const texts: string[] = [];
    for (const part of event.content) {
      if (isPlainObject(part) && part.type === "text" && typeof part.text === "string") {
        const trimmed = part.text.trim();
        if (trimmed) texts.push(trimmed);
      }
    }
    if (!texts.length) return null;
    return {
      realtimeInput: {
        text: texts.join("\n"),
      },
    };
  }
  if (
    eventType === "function_result" &&
    typeof event.call_id === "string" &&
    typeof event.name === "string" &&
    isPlainObject(event.result)
  ) {
    return {
      toolResponse: {
        functionResponses: [
          {
            id: event.call_id,
            name: event.name,
            response: event.is_error
              ? {
                  ...event.result,
                  error: String(event.result.error ?? "工具执行失败"),
                }
              : event.result,
          },
        ],
      },
    };
  }
  return null;
}

/** 将 BidiGenerateContent 上行 JSON 消息翻译为前端统一的 Live 事件数组。 */
export function translateBidiServerMessage(
  rawText: string,
  state: BidiRelayTranslatorState,
): { setupComplete: boolean; events: Array<Record<string, unknown>> } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return { setupComplete: false, events: [] };
  }
  if (!isPlainObject(parsed)) {
    return { setupComplete: false, events: [] };
  }

  let setupComplete = false;
  const events: Array<Record<string, unknown>> = [];

  if (parsed.setupComplete !== undefined) {
    setupComplete = true;
    events.push({ event_type: "interaction.connected" });
  }

  if (isPlainObject(parsed.serverContent)) {
    const sc = parsed.serverContent;
    if (sc.interrupted === true) {
      state.modelSpeaking = false;
      state.modelTurnSeq += 1;
      events.push({ event_type: "output.interrupted" });
    }

    if (
      isPlainObject(sc.interimInputTranscription) &&
      typeof sc.interimInputTranscription.text === "string" &&
      sc.interimInputTranscription.text.length > 0
    ) {
      if (!state.userSpeaking) {
        state.userSpeaking = true;
        state.userTurnSeq += 1;
      }
      events.push({
        event_type: "output.transcript.delta",
        transcript_id: `u-${state.userTurnSeq}`,
        source: "user",
        text: sc.interimInputTranscription.text,
        replace: true,
      });
    }

    if (
      isPlainObject(sc.inputTranscription) &&
      typeof sc.inputTranscription.text === "string" &&
      sc.inputTranscription.text.length > 0
    ) {
      if (!state.userSpeaking) {
        state.userSpeaking = true;
        state.userTurnSeq += 1;
      }
      events.push({
        event_type: "output.transcript.delta",
        transcript_id: `u-${state.userTurnSeq}`,
        source: "user",
        text: sc.inputTranscription.text,
      });
    }

    if (isPlainObject(sc.modelTurn) && Array.isArray(sc.modelTurn.parts)) {
      state.userSpeaking = false;
      for (const part of sc.modelTurn.parts) {
        if (!isPlainObject(part) || !isPlainObject(part.inlineData)) continue;
        const inlineData = part.inlineData;
        if (typeof inlineData.data !== "string" || inlineData.data.length === 0) {
          continue;
        }
        const mimeType =
          typeof inlineData.mimeType === "string"
            ? inlineData.mimeType.toLowerCase()
            : "";
        if (!mimeType || mimeType.startsWith("audio/pcm")) {
          events.push({
            event_type: "output.audio.append",
            data: inlineData.data,
          });
        }
      }
    }

    if (
      isPlainObject(sc.outputTranscription) &&
      typeof sc.outputTranscription.text === "string" &&
      sc.outputTranscription.text.length > 0
    ) {
      state.userSpeaking = false;
      if (!state.modelSpeaking) {
        state.modelSpeaking = true;
        state.modelTurnSeq += 1;
      }
      events.push({
        event_type: "output.transcript.delta",
        transcript_id: `m-${state.modelTurnSeq}`,
        source: "model",
        text: sc.outputTranscription.text,
      });
    }

    if (sc.turnComplete === true) {
      state.modelSpeaking = false;
      state.userSpeaking = false;
      events.push({
        event_type: "interaction.status_update",
        status: "idle",
      });
    }
  }

  if (isPlainObject(parsed.toolCall) && Array.isArray(parsed.toolCall.functionCalls)) {
    state.userSpeaking = false;
    for (const fc of parsed.toolCall.functionCalls) {
      if (!isPlainObject(fc) || typeof fc.name !== "string" || !fc.name.trim()) {
        continue;
      }
      events.push({
        event_type: "function_call",
        call_id:
          typeof fc.id === "string" && fc.id.trim() ? fc.id : randomUUID(),
        name: fc.name,
        arguments: isPlainObject(fc.args) ? fc.args : {},
      });
    }
  }

  if (parsed.goAway !== undefined) {
    events.push({ event_type: "interaction.requires_reconnection" });
  }

  if (isPlainObject(parsed.error)) {
    const safeErr: Record<string, unknown> = {};
    if (
      typeof parsed.error.code === "string" ||
      typeof parsed.error.code === "number"
    ) {
      safeErr.code = String(parsed.error.code);
    }
    if (typeof parsed.error.status === "string") {
      safeErr.code = sanitizeUpstreamText(parsed.error.status);
    }
    if (typeof parsed.error.message === "string") {
      safeErr.message = sanitizeUpstreamText(parsed.error.message);
    }
    events.push({
      event_type: "error",
      error: safeErr,
    });
  }

  return { setupComplete, events };
}

function readSessionHash(request: IncomingMessage): string {
  const token = /(?:^|;\s*)session=([^;]+)/.exec(
    request.headers.cookie || "",
  )?.[1];
  if (!token || token.length > 512) throw Error("unauthenticated");
  return createHash("sha256").update(decodeURIComponent(token)).digest("hex");
}

function rejectUpgrade(socket: Duplex, status = 403) {
  socket.end(
    `HTTP/1.1 ${status} Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`,
  );
}

/** 清理上游错误帧中的潜在密钥或令牌片段后再转发给前端。 */
function sanitizeUpstreamMessage(rawText: string): string {
  try {
    const parsed = JSON.parse(rawText) as unknown;
    if (isPlainObject(parsed) && isPlainObject(parsed.error)) {
      const err = parsed.error;
      const safeErr: Record<string, unknown> = { ...err };
      if (typeof safeErr.message === "string") {
        safeErr.message = sanitizeUpstreamText(safeErr.message);
      }
      return JSON.stringify({ ...parsed, error: safeErr });
    }
  } catch {
    // 非 JSON 文本原样交由上层忽略或脱敏处理
  }
  return rawText;
}

/** 从 Live Interactions 下行帧中判断是否已收到有效非错误事件（用于就绪门控）。 */
function detectLiveInteractionsReadyEvent(rawText: string): boolean {
  try {
    const parsed = JSON.parse(rawText) as unknown;
    if (!isPlainObject(parsed)) return false;
    if (Array.isArray(parsed.events)) {
      return parsed.events.some(
        (item) =>
          isPlainObject(item) &&
          typeof item.event_type === "string" &&
          item.event_type !== "error",
      );
    }
    return typeof parsed.event_type === "string" && parsed.event_type !== "error";
  } catch {
    return false;
  }
}

function logRelayEvent(payload: Record<string, unknown>) {
  console.info(JSON.stringify(payload));
}

function runDesktopLiveRelay(
  client: WebSocket,
  context: Context,
  interactionId: string,
) {
  let upstream: WebSocket | undefined;
  let claimed: RelayTicketRecord | undefined;
  let authenticated = false;
  let closed = false;
  let pong = true;
  let upstreamReady = false;
  let useBidi = false;
  let protocol: "bidi" | "interactions" = "interactions";
  let errorSentToClient = false;
  let startedAt = Date.now();
  let connectStartedAt = 0;
  let lastUpstreamSendAt = 0;
  let clientAudioFrames = 0;
  let clientVideoFrames = 0;
  let upstreamAudioChunks = 0;
  let upstreamToolCalls = 0;
  let firstAudioOutLogged = false;
  let upstreamCloseCode: number | undefined;
  let upstreamCloseReason = "";
  const bidiState = createBidiTranslatorState();

  let setupTimer: ReturnType<typeof setTimeout> | undefined;
  let heartbeatTimer: ReturnType<typeof setInterval> | undefined;
  let keepaliveTimer: ReturnType<typeof setInterval> | undefined;
  let lifetimeTimer: ReturnType<typeof setTimeout> | undefined;

  const sendToClient = (payload: Record<string, unknown>) => {
    if (closed || client.readyState !== WebSocket.OPEN) return;
    if (client.bufferedAmount > HARD_CLOSE_BACKPRESSURE_BYTES) {
      closeRelay("实况连接缓冲拥塞，已自动断开");
      return;
    }
    if (payload.event_type === "error") {
      errorSentToClient = true;
    }
    client.send(JSON.stringify(payload));
  };

  const sendUpstreamJson = (payload: Record<string, unknown>) => {
    if (closed || !upstream || upstream.readyState !== WebSocket.OPEN) return;
    upstream.send(JSON.stringify(payload));
    lastUpstreamSendAt = Date.now();
  };

  const startActiveTimers = (record: RelayTicketRecord) => {
    heartbeatTimer = setInterval(() => {
      if (closed) return;
      if (!pong) {
        closeRelay("实况副驾网络连接已超时，请重新开启");
        return;
      }
      pong = false;
      try {
        client.ping();
      } catch {
        closeRelay();
      }
    }, HEARTBEAT_INTERVAL_MS);

    lifetimeTimer = setTimeout(() => {
      closeRelay("本次实况副驾已达到单次时长上限，如需继续请重新开启");
    }, MAX_SESSION_DURATION_MS);

    // BidiGenerateContent 无上行 120s 会被 WS 1008 强断，超过 45s 无上行自动补发 20ms 全零 PCM
    if (record.model === "gemini-live-1") {
      keepaliveTimer = setInterval(() => {
        if (closed || !upstreamReady || !upstream || upstream.readyState !== WebSocket.OPEN) {
          return;
        }
        if (Date.now() - lastUpstreamSendAt > BIDI_IDLE_KEEPALIVE_MS) {
          sendUpstreamJson({
            realtimeInput: {
              audio: {
                data: SILENT_20MS_PCM_B64,
                mimeType: "audio/pcm;rate=16000",
              },
            },
          });
        }
      }, BIDI_KEEPALIVE_CHECK_MS);
    }
  };

  const markUpstreamReady = (record: RelayTicketRecord) => {
    if (closed || upstreamReady) return;
    upstreamReady = true;
    clearTimeout(setupTimer);
    logRelayEvent({
      event: "desktop_live_relay_ready",
      requestId: context.requestId,
      model: record.model,
      protocol,
      handshakeMs: connectStartedAt ? Date.now() - connectStartedAt : 0,
    });
    sendToClient({
      event_type: "xuti.relay_ready",
      interactionId: record.interactionId,
      model: record.model,
    });
    startActiveTimers(record);
  };

  const closeRelay = (errorMessage?: string) => {
    if (closed) return;
    if (errorMessage && !errorSentToClient) {
      sendToClient({
        event_type: "error",
        error: { code: "RELAY_CLOSED", message: errorMessage },
      });
    }
    closed = true;
    activeRelayClosers.delete(closeNow);
    clearTimeout(authTimer);
    clearTimeout(setupTimer);
    clearTimeout(lifetimeTimer);
    clearInterval(heartbeatTimer);
    clearInterval(keepaliveTimer);

    if (claimed) {
      logRelayEvent({
        event: "desktop_live_relay_closed",
        requestId: context.requestId,
        model: claimed.model,
        protocol,
        durationMs: Date.now() - startedAt,
        upstreamCloseCode,
        upstreamCloseReason,
        clientAudioFrames,
        clientVideoFrames,
        upstreamAudioChunks,
        upstreamToolCalls,
      });
    }

    if (upstream) {
      try {
        if (upstream.readyState === WebSocket.OPEN) {
          // BidiGenerateContent 协议直接 close(1000)，不发送 interaction.complete
          if (!useBidi) {
            upstream.send(JSON.stringify({ event_type: "interaction.complete" }));
          }
          upstream.close(1000);
        } else if (upstream.readyState === WebSocket.CONNECTING) {
          upstream.terminate();
        }
      } catch {
        // 忽略关闭期异常
      }
    }
    try {
      if (client.readyState === WebSocket.OPEN) {
        client.close(1000);
      } else if (client.readyState === WebSocket.CONNECTING) {
        client.terminate();
      }
    } catch {
      // 忽略关闭期异常
    }

    if (claimed) {
      const target = claimed;
      claimed = undefined;
      void revokeDesktopLiveStreamToken(context, {
        interactionId: target.interactionId,
        authToken: target.authToken,
      }).catch(() => {});
    }
  };

  const closeNow = () => closeRelay();
  activeRelayClosers.add(closeNow);

  const authTimer = setTimeout(() => {
    closeRelay("实况副驾鉴权超时，请重新开启");
  }, AUTH_TIMEOUT_MS);

  client.on("error", () => closeRelay());
  client.on("pong", () => {
    pong = true;
  });
  client.on("close", () => closeRelay());

  const connectUpstream = async (record: RelayTicketRecord) => {
    useBidi = record.model === "gemini-live-1";
    protocol = useBidi ? "bidi" : "interactions";
    connectStartedAt = Date.now();
    startedAt = connectStartedAt;

    let upstreamUrl: string;
    let headers: Record<string, string>;
    if (useBidi) {
      const cred = await resolveGeminiLiveCredential();
      if (closed) return;
      if (!cred) {
        closeRelay("服务端未配置可用的 Gemini API Key，无法开启实况语音");
        return;
      }
      upstreamUrl = GEMINI_BIDI_LIVE_WS_URL;
      headers = { "x-goog-api-key": cred.apiKey };
    } else {
      upstreamUrl = GEMINI_LIVE_WS_BASE;
      headers = { "x-goog-api-key": record.authToken };
    }

    logRelayEvent({
      event: "desktop_live_relay_connecting",
      requestId: context.requestId,
      model: record.model,
      protocol,
    });

    const socket = new WebSocket(upstreamUrl, {
      headers,
      handshakeTimeout: 15_000,
      maxPayload: 4 * 1024 * 1024,
      perMessageDeflate: false,
      followRedirects: false,
    });
    upstream = socket;

    socket.on("open", () => {
      if (closed || upstream !== socket) return;
      if (useBidi) {
        sendUpstreamJson(
          buildBidiSetupMessage({
            model: record.model,
            voice: record.voice,
            systemInstruction: record.systemInstruction,
          }),
        );
      } else {
        sendUpstreamJson({
          event_type: "interaction.connect",
          id: record.interactionId,
        });
      }
      setupTimer = setTimeout(() => {
        closeRelay("Gemini Live 握手确认超时，请稍后重试");
      }, UPSTREAM_SETUP_TIMEOUT_MS);
    });

    socket.on("message", (data) => {
      if (closed || client.readyState !== WebSocket.OPEN) return;
      // 关键修复：绝不能丢弃 isBinary=true 帧，Google Live 常以 Binary frame 返回 UTF-8 JSON
      const rawText = decodeWsPayloadToUtf8(data);
      if (!rawText) return;

      if (useBidi) {
        const translated = translateBidiServerMessage(rawText, bidiState);
        if (translated.setupComplete && !upstreamReady) {
          markUpstreamReady(record);
        }
        for (const ev of translated.events) {
          if (ev.event_type === "output.audio.append") {
            upstreamAudioChunks += 1;
            if (!firstAudioOutLogged) {
              firstAudioOutLogged = true;
              logRelayEvent({
                event: "desktop_live_relay_first_audio_out",
                requestId: context.requestId,
                model: record.model,
                protocol,
              });
            }
          } else if (ev.event_type === "function_call") {
            upstreamToolCalls += 1;
            logRelayEvent({
              event: "desktop_live_relay_tool_call",
              requestId: context.requestId,
              model: record.model,
              protocol,
              toolName: typeof ev.name === "string" ? ev.name : "unknown",
            });
          }
          sendToClient(ev);
        }
        return;
      }

      if (!upstreamReady && detectLiveInteractionsReadyEvent(rawText)) {
        markUpstreamReady(record);
      }
      const safeText = sanitizeUpstreamMessage(rawText);
      if (client.bufferedAmount > HARD_CLOSE_BACKPRESSURE_BYTES) {
        closeRelay("实况副驾下行缓冲拥塞，已自动断开");
        return;
      }
      try {
        const parsed = JSON.parse(safeText) as unknown;
        if (isPlainObject(parsed)) {
          if (parsed.event_type === "output.audio.append") {
            upstreamAudioChunks += 1;
            if (!firstAudioOutLogged) {
              firstAudioOutLogged = true;
              logRelayEvent({
                event: "desktop_live_relay_first_audio_out",
                requestId: context.requestId,
                model: record.model,
                protocol,
              });
            }
          } else if (parsed.event_type === "function_call") {
            upstreamToolCalls += 1;
            logRelayEvent({
              event: "desktop_live_relay_tool_call",
              requestId: context.requestId,
              model: record.model,
              protocol,
              toolName:
                typeof parsed.name === "string" ? parsed.name : "unknown",
            });
          } else if (parsed.event_type === "error") {
            errorSentToClient = true;
          }
        }
      } catch {
        // 解析失败仅用于观测统计，仍继续转发
      }
      client.send(safeText);
    });

    socket.on("error", () => {
      closeRelay("连接 Gemini Live 实况服务失败，请检查服务端密钥或稍后重试");
    });

    socket.on("unexpected-response", (_req, res) => {
      res.resume();
      closeRelay(
        `Gemini Live 实况服务握手被拒绝（HTTP ${res.statusCode ?? 502}），请检查 API 配额或权限`,
      );
    });

    socket.on("close", (code, reasonBuf) => {
      upstreamCloseCode = code;
      upstreamCloseReason = sanitizeUpstreamText(
        Buffer.isBuffer(reasonBuf) ? reasonBuf.toString("utf8") : "",
      );
      if (!closed && !errorSentToClient && (!upstreamReady || (code !== 1000 && code !== 1005))) {
        const suffix = upstreamCloseReason ? `：${upstreamCloseReason}` : "";
        closeRelay(
          `Gemini Live 实况连接${upstreamReady ? "异常断开" : "握手失败"}（代码 ${code}${suffix}）`,
        );
        return;
      }
      closeRelay();
    });
  };

  client.on("message", (raw, isBinary) => {
    if (closed) return;
    if (isBinary) {
      closeRelay("实况副驾数据格式无效");
      return;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw.toString("utf8"));
    } catch {
      closeRelay("实况副驾消息解析失败");
      return;
    }

    if (!authenticated) {
      if (
        !isPlainObject(parsed) ||
        parsed.type !== "authenticate" ||
        typeof parsed.ticket !== "string"
      ) {
        closeRelay("实况副驾鉴权凭证无效");
        return;
      }
      const record = claimDesktopLiveRelayTicket(
        interactionId,
        context.actor.id,
        parsed.ticket,
      );
      if (!record) {
        closeRelay("实况副驾会话凭证已失效，请重新开启");
        return;
      }
      authenticated = true;
      claimed = record;
      clearTimeout(authTimer);
      void connectUpstream(record).catch(() => {
        closeRelay("连接 Gemini Live 实况服务失败，请稍后重试");
      });
      return;
    }

    const validated = validateLiveRelayClientEvent(parsed);
    if (!validated) {
      return;
    }
    if (validated.event_type === "interaction.connect") {
      return;
    }
    if (validated.event_type === "interaction.complete") {
      closeRelay();
      return;
    }
    if (!upstreamReady || !upstream || upstream.readyState !== WebSocket.OPEN) {
      return;
    }
    // 反压保护：优先丢弃瞬态视频帧保障实时语音流畅；极端拥塞则安全断连
    if (upstream.bufferedAmount > HARD_CLOSE_BACKPRESSURE_BYTES) {
      closeRelay("实况副驾上行持续拥塞，已自动停止");
      return;
    }
    if (
      validated.event_type === "input.video.append" &&
      upstream.bufferedAmount > VIDEO_DROP_BACKPRESSURE_BYTES
    ) {
      return;
    }

    if (validated.event_type === "input.audio.append") {
      clientAudioFrames += 1;
    } else if (validated.event_type === "input.video.append") {
      clientVideoFrames += 1;
    }

    if (useBidi) {
      const bidiPayload = translateClientEventToBidi(validated);
      if (bidiPayload) {
        sendUpstreamJson(bidiPayload);
      }
      return;
    }
    sendUpstreamJson(validated);
  });
}

/** 将 Skydive Gemini Live 免代理 WebSocket 中继挂载到 HTTP Server。 */
export function attachDesktopLiveStreamRelay(server: Server) {
  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: 256 * 1024,
    perMessageDeflate: false,
  });

  const upgrade = (request: IncomingMessage, socket: Duplex, head: Buffer) => {
    const matched = RELAY_ROUTE.exec(request.url || "");
    // 关键：多个 WebSocket upgrade 监听器共存时，非本路由必须直接放行
    if (!matched) return;
    socket.on("error", () => {});

    let interactionId = "";
    try {
      interactionId = decodeURIComponent(matched[1]);
    } catch {
      rejectUpgrade(socket, 400);
      return;
    }
    if (!INTERACTION_ID_PATTERN.test(interactionId)) {
      rejectUpgrade(socket, 400);
      return;
    }
    if (request.headers.origin !== process.env.APP_ORIGIN) {
      rejectUpgrade(socket, 403);
      return;
    }

    void (async () => {
      const hash = readSessionHash(request);
      const c: Context = {
        actor: await actorForSessionHash(hash),
        requestId: randomUUID(),
      };
      requireAssistant(c);
      await assertUserAiQuota(c.actor.id);
      if (socket.destroyed) return;
      wss.handleUpgrade(request, socket, head, (client) => {
        runDesktopLiveRelay(client, c, interactionId);
      });
    })().catch(() => rejectUpgrade(socket, 403));
  };

  server.on("upgrade", upgrade);
  return () => {
    server.off("upgrade", upgrade);
    for (const closer of [...activeRelayClosers]) {
      closer();
    }
    wss.close();
  };
}
