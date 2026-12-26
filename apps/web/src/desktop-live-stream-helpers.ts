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
