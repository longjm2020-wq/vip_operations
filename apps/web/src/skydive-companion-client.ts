/**
 * 本机 Skydive 桌面伴侣（127.0.0.1:17890）前端轻量桥接客户端。
 * 仅使用浏览器标准 fetch 与 WebSocket，不引入额外依赖；
 * 若本机未启动伴侣服务，所有探测均静默返回 null，不影响工作台正常使用。
 */

export const SKYDIVE_COMPANION_HTTP_URL = "http://127.0.0.1:17890/health";
export const SKYDIVE_COMPANION_WS_URL = "ws://127.0.0.1:17890";

export interface SkydiveCompanionHealth {
  ok: true;
  service: "skydive-companion";
  version: string;
  mode: string;
  safetyState: string;
  realtimeRunning: boolean;
  realtimeBackend: string | null;
  activeClients: number;
  lastOutputFile?: string;
}

export type SkydiveCompanionSocketState =
  | "disconnected"
  | "connecting"
  | "connected";

export type SkydiveCompanionEvent =
  | { type: "status"; data: SkydiveCompanionHealth }
  | { type: "pong"; ts: number }
  | { type: "ack"; action: string; text?: string }
  | { type: "realtime_state"; running: boolean; backend: string | null }
  | { type: "transcript"; source: "user" | "model"; text: string }
  | { type: "task_progress"; stage: string; keyword?: string }
  | { type: "handoff_required"; reason: string; keyword?: string }
  | { type: "task_done"; keyword?: string; rowCount?: number; filePath?: string }
  | {
      type: "safety_changed";
      status: { state?: string; reason?: string; hookMode?: string };
    }
  | { type: "douyin_result"; data: Record<string, unknown> }
  | { type: "error"; message: string };

/** 校验健康检查返回是否符合 skydive-companion 契约。 */
function isCompanionHealth(value: unknown): value is SkydiveCompanionHealth {
  if (!value || typeof value !== "object") return false;
  const obj = value as Record<string, unknown>;
  return (
    obj.ok === true &&
    obj.service === "skydive-companion" &&
    typeof obj.version === "string"
  );
}

/**
 * 静默探测本机 Skydive 桌面伴侣是否在线。
 * 未运行、超时或非预期服务时统一返回 null，不抛出异常。
 */
export async function probeSkydiveCompanion(
  timeoutMs = 1500,
  healthUrl = SKYDIVE_COMPANION_HTTP_URL,
): Promise<SkydiveCompanionHealth | null> {
  if (typeof fetch !== "function") return null;
  const controller = new AbortController();
  const timer = globalThis.setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(healthUrl, {
      method: "GET",
      cache: "no-store",
      credentials: "omit",
      signal: controller.signal,
    });
    if (!res.ok) return null;
    const data = (await res.json()) as unknown;
    return isCompanionHealth(data) ? data : null;
  } catch {
    return null;
  } finally {
    globalThis.clearTimeout(timer);
  }
}

/**
 * 解析本机 Skydive 伴侣推送的 WebSocket JSON 事件。
 * 对非法 JSON 或未知类型安全返回 null。
 */
export function parseSkydiveCompanionEvent(
  raw: string,
): SkydiveCompanionEvent | null {
  let obj: Record<string, unknown>;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object") return null;
    obj = parsed as Record<string, unknown>;
  } catch {
    return null;
  }

  const type = typeof obj.type === "string" ? obj.type : "";
  switch (type) {
    case "status":
      return isCompanionHealth(obj.data) ? { type: "status", data: obj.data } : null;
    case "pong":
      return { type: "pong", ts: typeof obj.ts === "number" ? obj.ts : 0 };
    case "ack":
      return {
        type: "ack",
        action: typeof obj.action === "string" ? obj.action : "",
        text: typeof obj.text === "string" ? obj.text : undefined,
      };
    case "realtime_state":
      return {
        type: "realtime_state",
        running: Boolean(obj.running),
        backend: typeof obj.backend === "string" ? obj.backend : null,
      };
    case "transcript":
      return {
        type: "transcript",
        source: obj.source === "user" ? "user" : "model",
        text: typeof obj.text === "string" ? obj.text : "",
      };
    case "task_progress":
      return {
        type: "task_progress",
        stage: typeof obj.stage === "string" ? obj.stage : "running",
        keyword: typeof obj.keyword === "string" ? obj.keyword : undefined,
      };
    case "handoff_required":
      return {
        type: "handoff_required",
        reason:
          typeof obj.reason === "string" && obj.reason
            ? obj.reason
            : "请在浏览器窗口完成登录或安全验证后继续",
        keyword: typeof obj.keyword === "string" ? obj.keyword : undefined,
      };
    case "task_done":
      return {
        type: "task_done",
        keyword: typeof obj.keyword === "string" ? obj.keyword : undefined,
        rowCount: typeof obj.rowCount === "number" ? obj.rowCount : undefined,
        filePath: typeof obj.filePath === "string" ? obj.filePath : undefined,
      };
    case "safety_changed":
      return {
        type: "safety_changed",
        status:
          obj.status && typeof obj.status === "object"
            ? (obj.status as { state?: string; reason?: string; hookMode?: string })
            : {},
      };
    case "douyin_result":
      return {
        type: "douyin_result",
        data:
          obj.data && typeof obj.data === "object"
            ? (obj.data as Record<string, unknown>)
            : {},
      };
    case "error":
      return {
        type: "error",
        message: typeof obj.message === "string" ? obj.message : "伴侣服务返回异常",
      };
    default:
      return null;
  }
}

export interface SkydiveCompanionSocketOptions {
  wsUrl?: string;
  onStateChange?: (state: SkydiveCompanionSocketState) => void;
  onEvent?: (event: SkydiveCompanionEvent) => void;
}

/**
 * 本机 Skydive 桌面伴侣 WebSocket 长连接封装。
 */
export class SkydiveCompanionSocket {
  private ws: WebSocket | null = null;
  private state: SkydiveCompanionSocketState = "disconnected";
  private readonly wsUrl: string;
  private readonly onStateChange?: (state: SkydiveCompanionSocketState) => void;
  private readonly onEvent?: (event: SkydiveCompanionEvent) => void;

  constructor(options: SkydiveCompanionSocketOptions = {}) {
    this.wsUrl = options.wsUrl ?? SKYDIVE_COMPANION_WS_URL;
    this.onStateChange = options.onStateChange;
    this.onEvent = options.onEvent;
  }

  getState(): SkydiveCompanionSocketState {
    return this.state;
  }

  connect(): void {
    if (typeof WebSocket !== "function") return;
    if (
      this.ws &&
      (this.ws.readyState === WebSocket.OPEN ||
        this.ws.readyState === WebSocket.CONNECTING)
    ) {
      return;
    }

    this.updateState("connecting");
    const ws = new WebSocket(this.wsUrl);
    this.ws = ws;

    ws.onopen = () => {
      if (this.ws !== ws) return;
      this.updateState("connected");
      this.requestStatus();
    };

    ws.onmessage = (ev) => {
      if (typeof ev.data !== "string") return;
      const parsed = parseSkydiveCompanionEvent(ev.data);
      if (parsed) this.onEvent?.(parsed);
    };

    ws.onerror = () => {
      if (this.ws !== ws) return;
      this.updateState("disconnected");
    };

    ws.onclose = () => {
      if (this.ws !== ws) return;
      this.ws = null;
      this.updateState("disconnected");
    };
  }

  disconnect(): void {
    const ws = this.ws;
    this.ws = null;
    if (ws) {
      ws.onopen = null;
      ws.onmessage = null;
      ws.onerror = null;
      ws.onclose = null;
      try {
        ws.close();
      } catch {
        /* 忽略关闭异常 */
      }
    }
    this.updateState("disconnected");
  }

  requestStatus(): boolean {
    return this.send({ type: "get_status" });
  }

  startRealtime(): boolean {
    return this.send({ type: "start_realtime" });
  }

  stopRealtime(): boolean {
    return this.send({ type: "stop_realtime" });
  }

  stopAll(): boolean {
    return this.send({ type: "stop_all" });
  }

  sendInstruction(text: string): boolean {
    const clean = text.trim();
    if (!clean) return false;
    return this.send({ type: "send_instruction", text: clean });
  }

  runDouyinTask(req: {
    keyword: string;
    maxItems?: number;
    useDemoFixture?: boolean;
  }): boolean {
    return this.send({
      type: "run_douyin_task",
      keyword: req.keyword.trim() || "近期热门歌曲TOP50",
      maxItems: req.maxItems ?? 50,
      useDemoFixture: Boolean(req.useDemoFixture),
    });
  }

  private send(payload: Record<string, unknown>): boolean {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return false;
    this.ws.send(JSON.stringify(payload));
    return true;
  }

  private updateState(next: SkydiveCompanionSocketState): void {
    if (this.state === next) return;
    this.state = next;
    this.onStateChange?.(next);
  }
}
