/**
 * 小序桌面端 Gemini Live API（v1beta Live Interactions）纯协议与响应解包辅助模块。
 * 零 React / DOM 依赖，便于前端组件复用与 Node 单元测试直接覆盖。
 */

/** 判断值是否为非数组普通对象。 */
function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * 解包后端全局 `Envelope` 拦截器返回的 `{ data, requestId }` 结构；
 * 若上游已返回裸对象则直接透传，若为空或结构异常则返回 `null`。
 */
export function unwrapLiveStreamEnvelope<T>(payload: unknown): T | null {
  if (!isPlainRecord(payload)) return null;
  if ("data" in payload) {
    const inner = payload.data;
    return isPlainRecord(inner) ? (inner as T) : null;
  }
  return payload as T;
}

/**
 * 构造 Live Interactions WebSocket 建连后必须发送的首包握手事件。
 */
export function buildWsConnectEvent(interactionId: string): {
  event_type: "interaction.connect";
  id: string;
} {
  return {
    event_type: "interaction.connect",
    id: interactionId,
  };
}

/**
 * 解析 Gemini Live 服务端下发的 JSON 文本帧，
 * 兼容单事件 `{ event_type: ... }` 与批帧 `{ events: [...] }`；非法 JSON 返回空数组。
 */
export function extractServerLiveEvents(
  rawText: string,
): Array<Record<string, unknown>> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return [];
  }
  if (!isPlainRecord(parsed)) return [];
  if (Array.isArray(parsed.events)) {
    return parsed.events.filter((item): item is Record<string, unknown> =>
      isPlainRecord(item),
    );
  }
  return [parsed];
}

/**
 * 生成指定时长的 16kHz 16-bit 单声道静音 PCM（全零字节）的 Base64 字符串，
 * 用于 `gemini-live-duplex-1` 直连 WebSocket 时保活，避免触发 60 秒空闲超时。
 */
export function buildSilentPcm16kBase64(durationMs = 200): string {
  const safeMs =
    Number.isFinite(durationMs) && durationMs > 0 ? Math.round(durationMs) : 200;
  // 16000 采样/秒 * 2 字节/采样 = 32 字节/毫秒
  const byteLength = safeMs * 32;
  const zeroBytes = new Uint8Array(byteLength);
  let binary = "";
  const chunkSize = 0x2000;
  for (let offset = 0; offset < zeroBytes.length; offset += chunkSize) {
    const slice = zeroBytes.subarray(
      offset,
      Math.min(offset + chunkSize, zeroBytes.length),
    );
    binary += String.fromCharCode(...slice);
  }
  if (typeof globalThis.btoa === "function") {
    return globalThis.btoa(binary);
  }
  return Buffer.from(zeroBytes).toString("base64");
}

/**
 * 将同源相对中继路径转换为 WebSocket URL（https -> wss，http -> ws）。
 */
export function buildLiveRelayWsUrl(
  relayWsPath: string,
  locationHref: string,
): string {
  const url = new URL(relayWsPath, locationHref);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  return url.toString();
}

/**
 * 计算窗口抓帧的轻量指纹（用于智能帧差去重，避免画面静止时重复推送视频帧）。
 */
export function computeLiveFrameFingerprint(frame: {
  app?: string;
  title?: string;
  width?: number;
  height?: number;
  jpegBase64?: string;
}): string {
  const b64 = frame.jpegBase64 || "";
  const len = b64.length;
  const sampleCount = 8;
  const slices: string[] = [];
  if (len > 0) {
    for (let i = 0; i < sampleCount; i++) {
      const start = Math.floor((len * i) / sampleCount);
      slices.push(b64.slice(start, start + 16));
    }
  }
  return [
    frame.app || "",
    frame.title || "",
    frame.width ?? 0,
    frame.height ?? 0,
    len,
    slices.join("."),
  ].join("|");
}

/**
 * 判断当前帧是否应该推送给 Gemini Live：
 * - 画面指纹变化且距上次推帧 >= minIntervalMs（默认 900ms）时立即推送；
 * - 画面静止时每隔 heartbeatMs（默认 4000ms）推送一帧心跳关键帧，节省静止算力。
 */
export function shouldPushLiveVideoFrame(params: {
  fingerprint: string;
  lastFingerprint: string;
  nowMs: number;
  lastPushedAtMs: number;
  minIntervalMs?: number;
  heartbeatMs?: number;
}): boolean {
  const minInterval = params.minIntervalMs ?? 900;
  const heartbeat = params.heartbeatMs ?? 4000;
  if (!params.fingerprint) return false;
  if (params.lastPushedAtMs <= 0) return true;
  const elapsed = params.nowMs - params.lastPushedAtMs;
  if (params.fingerprint !== params.lastFingerprint) {
    return elapsed >= minInterval;
  }
  return elapsed >= heartbeat;
}

function decodeBase64Bytes(value: string): Uint8Array | null {
  try {
    if (typeof globalThis.atob === "function") {
      const bin = globalThis.atob(value);
      const out = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) {
        out[i] = bin.charCodeAt(i);
      }
      return out;
    }
    return Uint8Array.from(Buffer.from(value, "base64"));
  } catch {
    return null;
  }
}

/**
 * 从 Gemini Live 下行事件中提取 24kHz PCM 音频 Base64：
 * 兼容 `output.audio.append`（data/audio）与 `step.delta`（delta.type === "audio"），
 * 并自动过滤空包或 `<= 4` 字节的全零前导静音碎片。
 */
export function extractLiveAudioBase64(
  msg: Record<string, unknown>,
): string | null {
  const eventType = typeof msg.event_type === "string" ? msg.event_type : "";
  let raw: string | null = null;
  if (eventType === "output.audio.append") {
    if (typeof msg.data === "string" && msg.data.length > 0) {
      raw = msg.data;
    } else if (typeof msg.audio === "string" && msg.audio.length > 0) {
      raw = msg.audio;
    }
  } else if (eventType === "step.delta" && isPlainRecord(msg.delta)) {
    const delta = msg.delta;
    if (
      delta.type === "audio" &&
      typeof delta.data === "string" &&
      delta.data.length > 0
    ) {
      raw = delta.data;
    }
  }
  if (!raw) return null;
  const bytes = decodeBase64Bytes(raw);
  if (!bytes || bytes.length === 0) return null;
  if (bytes.length <= 4 && bytes.every((byte) => byte === 0)) {
    return null;
  }
  return raw;
}

// Reject incomplete, fractional and pixel-space guesses instead of defaulting
// to the center of the window or clipping a bad estimate to an edge.
export function livePoint(args: Record<string,unknown>) {
  const parse = (value:unknown) => {
    const n = typeof value==="string" && /^\d{1,4}$/.test(value.trim()) ? Number(value) : value;
    if(typeof n!=="number" || !Number.isInteger(n) || n<0 || n>1000)
      throw Error("请按最新窗口刻度重新定位，x、y 必须同时为 0 至 1000 的整数。");
    return n;
  };
  return {x:parse(args.x),y:parse(args.y)};
}
