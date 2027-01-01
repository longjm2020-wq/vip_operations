/**
 * 小序实况副驾（Skydive / Gemini Live API v1beta）免代理双向 WebSocket 中继模块。
 *
 * 设计要点：
 * 1. 浏览器 / Windows 桌面端 WebView2 仅连接同源 `wss://<APP_ORIGIN>/api/v1/my-workspace/assistant/desktop/live-stream/sessions/:interactionId/socket`，
 *    由海外部署的 `vip-api` 持有临时 `auth_token` 转发至 Google Gemini Live，彻底绕开国内直连 Google 阻断。
 * 2. 使用单次有效 43 位 `base64url` 票据完成 WebSocket 首帧鉴权，主 `GEMINI_API_KEY` 与 `auth_token` 均不经浏览器明文暴露至上游地址。
 * 3. 与 `attachRealtimeRelay` 共存同一个 HTTP Server：非本路由的 `upgrade` 请求直接 `return`，严禁误杀其他 WebSocket。
 * 4. 具备严格客户端事件白名单、反压丢弃视频帧保语音、上游错误脱敏、20s 心跳保活以及断连自动吊销临时令牌机制。
 */
import type { IncomingMessage, Server } from "node:http";
import type { Duplex } from "node:stream";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import WebSocket, { WebSocketServer } from "ws";
import type { DesktopLiveStreamModel } from "../../../../../packages/contracts/src/assistant-desktop.js";
import type { Context } from "../../core.js";
import { assertUserAiQuota } from "../../ai-user-quota.js";
import { actorForSessionHash } from "../auth/service.js";
import { requireAssistant } from "./assistant-memory.js";
import {
  GEMINI_LIVE_WS_BASE,
  revokeDesktopLiveStreamToken,
  sanitizeUpstreamText,
} from "./desktop-live-stream.js";

const RELAY_ROUTE =
  /^\/api\/v1\/my-workspace\/assistant\/desktop\/live-stream\/sessions\/([^/?#]+)\/socket(?:\?.*)?$/i;
const INTERACTION_ID_PATTERN = /^[A-Za-z0-9_.:-]{4,160}$/;
const RELAY_TICKET_PATTERN = /^[\w-]{43}$/;
const TICKET_TTL_MS = 120_000;
const MAX_PENDING_TICKETS = 512;
const AUTH_TIMEOUT_MS = 15_000;
const HEARTBEAT_INTERVAL_MS = 20_000;
const MAX_SESSION_DURATION_MS = 60 * 60 * 1000;
const VIDEO_DROP_BACKPRESSURE_BYTES = 512 * 1024;
const HARD_CLOSE_BACKPRESSURE_BYTES = 2 * 1024 * 1024;

export interface RelayTicketRecord {
  interactionId: string;
  userId: string;
  authToken: string;
  model: DesktopLiveStreamModel;
  expiresAt: number;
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
  let heartbeatTimer: ReturnType<typeof setInterval> | undefined;
  let lifetimeTimer: ReturnType<typeof setTimeout> | undefined;

  const sendToClient = (payload: Record<string, unknown>) => {
    if (closed || client.readyState !== WebSocket.OPEN) return;
    if (client.bufferedAmount > 2 * 1024 * 1024) {
      closeRelay("实况连接缓冲拥塞，已自动断开");
      return;
    }
    client.send(JSON.stringify(payload));
  };

  const closeRelay = (errorMessage?: string) => {
    if (closed) return;
    if (errorMessage) {
      sendToClient({
        event_type: "error",
        error: { code: "RELAY_CLOSED", message: errorMessage },
      });
    }
    closed = true;
    activeRelayClosers.delete(closeNow);
    clearTimeout(authTimer);
    clearTimeout(lifetimeTimer);
    clearInterval(heartbeatTimer);

    if (upstream) {
      try {
        if (upstream.readyState === WebSocket.OPEN) {
          upstream.send(JSON.stringify({ event_type: "interaction.complete" }));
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

      const upstreamUrl = `${GEMINI_LIVE_WS_BASE}?auth_token=${encodeURIComponent(record.authToken)}`;
      upstream = new WebSocket(upstreamUrl, {
        handshakeTimeout: 15_000,
        maxPayload: 4 * 1024 * 1024,
        perMessageDeflate: false,
        followRedirects: false,
      });

      upstream.on("open", () => {
        if (closed || !upstream) return;
        // 由服务端中继统一完成官方 interaction.connect 首包握手，防止客户端重复发送
        upstream.send(
          JSON.stringify({
            event_type: "interaction.connect",
            id: record.interactionId,
          }),
        );
        sendToClient({
          event_type: "xuti.relay_ready",
          interactionId: record.interactionId,
          model: record.model,
        });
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
      });

      upstream.on("message", (data, upstreamBinary) => {
        if (closed || upstreamBinary || client.readyState !== WebSocket.OPEN) {
          return;
        }
        const text = sanitizeUpstreamMessage(data.toString("utf8"));
        if (client.bufferedAmount > 2 * 1024 * 1024) {
          closeRelay("实况副驾下行缓冲拥塞，已自动断开");
          return;
        }
        client.send(text);
      });

      upstream.on("error", () => {
        closeRelay("连接 Gemini Live 实况服务失败，请检查服务端密钥或稍后重试");
      });

      upstream.on("unexpected-response", (_req, res) => {
        res.resume();
        closeRelay(
          `Gemini Live 实况服务握手被拒绝（HTTP ${res.statusCode ?? 502}），请检查 API 配额或权限`,
        );
      });

      upstream.on("close", () => {
        closeRelay();
      });
      return;
    }

    const validated = validateLiveRelayClientEvent(parsed);
    if (!validated) {
      return;
    }
    // 首包 interaction.connect 已由服务端中继发出，此处幂等忽略客户端重复发送
    if (validated.event_type === "interaction.connect") {
      return;
    }
    if (!upstream || upstream.readyState !== WebSocket.OPEN) {
      return;
    }
    if (validated.event_type === "interaction.complete") {
      closeRelay();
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
    upstream.send(JSON.stringify(validated));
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
