export const SUBSCRIPTION_LIVE_STREAM_EVENT = "xuti-subscription-live-stream";
export const SUBSCRIPTION_WAKE_EVENT = "xuti-subscription-wake";
export const SUBSCRIPTION_ONLINE_EVENT = "xuti-subscription-online";

export type SubscriptionLiveStreamPhase =
  | "idle"
  | "thinking"
  | "streaming"
  | "tool"
  | "done";

export type SubscriptionLiveStreamState = {
  owner: string;
  taskId?: string;
  phase: SubscriptionLiveStreamPhase;
  text: string;
  engine?: "codex" | "antigravity";
  modelLabel?: string;
};

/** 按桌面端 engine-progress 阶段增量拼接原始响应缓冲。 */
export function applyDesktopProgressToBuffer(
  prevBuffer: string,
  phase: string,
  chunk: string,
): string {
  if (phase === "replace" || phase === "complete") {
    return chunk;
  }
  if (phase === "append") {
    return prevBuffer + chunk;
  }
  return prevBuffer;
}

/**
 * 从正在流式到达的个人订阅输出中提取可立即渲染的正文：
 * - 普通文本 / Markdown 原样透出；
 * - JSON 包装（`{"text": "..."}` / `{"answer": "..."}`）逐字增量解码并隐藏 JSON 外壳，安全处理半截转义序列；
 * - `{"tool_calls": [...]}` 工具调用静默标记为 `isToolCall: true`，避免向用户闪烁原始 JSON。
 */
export function extractSubscriptionStreamPreview(rawBuffer: string): {
  text: string;
  isToolCall: boolean;
} {
  let trimmedStart = rawBuffer.trimStart();
  if (!trimmedStart) {
    return { text: "", isToolCall: false };
  }

  // 剥离模型偶发输出的开头 ```json 或 ``` 代码围栏
  if (trimmedStart.startsWith("```")) {
    const firstNewline = trimmedStart.indexOf("\n");
    if (firstNewline === -1) {
      return { text: "", isToolCall: false };
    }
    trimmedStart = trimmedStart.slice(firstNewline + 1).trimStart();
    if (!trimmedStart) {
      return { text: "", isToolCall: false };
    }
  }

  if (!trimmedStart.startsWith("{")) {
    return { text: rawBuffer, isToolCall: false };
  }

  const keyMatch = /"(?:text|answer)"\s*:\s*"/u.exec(trimmedStart);
  const toolMatch = /"tool_calls"\s*:/u.exec(trimmedStart);
  if (toolMatch && (!keyMatch || toolMatch.index < keyMatch.index)) {
    return { text: "", isToolCall: true };
  }
  if (!keyMatch) {
    return { text: "", isToolCall: false };
  }

  const start = keyMatch.index + keyMatch[0].length;
  let out = "";
  let i = start;
  while (i < trimmedStart.length) {
    const ch = trimmedStart[i];
    if (ch === '"') {
      break;
    }
    if (ch === "\\") {
      if (i + 1 >= trimmedStart.length) {
        break;
      }
      const next = trimmedStart[i + 1];
      if (next === "n") {
        out += "\n";
        i += 2;
      } else if (next === "r") {
        i += 2;
      } else if (next === "t") {
        out += "\t";
        i += 2;
      } else if (next === '"' || next === "\\" || next === "/") {
        out += next;
        i += 2;
      } else if (next === "u") {
        if (i + 6 > trimmedStart.length) {
          break;
        }
        const hex = trimmedStart.slice(i + 2, i + 6);
        if (/^[0-9a-fA-F]{4}$/.test(hex)) {
          out += String.fromCharCode(parseInt(hex, 16));
          i += 6;
        } else {
          i += 2;
        }
      } else {
        out += next;
        i += 2;
      }
      continue;
    }
    out += ch;
    i += 1;
  }

  return { text: out, isToolCall: false };
}

/**
 * 将发送瞬间生成的乐观用户气泡与服务端消息列表合并并无缝去重，
 * 避免 0ms 上屏后在服务端落库返回时出现重复气泡或闪屏。
 */
export function mergeOptimisticUserMessage<
  T extends { id: string; role: string; text: string },
>(messages: readonly T[], optimistic: (T & { requestId: string }) | null): T[] {
  if (!optimistic) {
    return [...messages];
  }
  const recentFour = messages.slice(-4);
  if (recentFour.some((m) => m.id === optimistic.requestId)) {
    return [...messages];
  }
  const recentTwo = messages.slice(-2);
  const trimmedTarget = optimistic.text.trim();
  if (
    trimmedTarget &&
    recentTwo.some((m) => m.role === "user" && m.text.trim() === trimmedTarget)
  ) {
    return [...messages];
  }
  return [...messages, optimistic];
}

/** 广播个人订阅主对话本机逐字流状态给 `<AssistantLiveTrace />`。 */
export function emitSubscriptionLiveStream(
  state: SubscriptionLiveStreamState,
): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(
    new CustomEvent<SubscriptionLiveStreamState>(
      SUBSCRIPTION_LIVE_STREAM_EVENT,
      { detail: state },
    ),
  );
}

/** 发送主对话消息后立即唤醒本机订阅桥 poll，省去默认 1.3s 起步空等。 */
export function wakeSubscriptionInference(owner?: string): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(
    new CustomEvent<string | undefined>(SUBSCRIPTION_WAKE_EVENT, {
      detail: owner,
    }),
  );
}

/** 广播本机个人订阅主通道已成功注册在线租约，便于业务弹窗自动刷新就绪态。 */
export function emitSubscriptionOnline(owner?: string): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(
    new CustomEvent<string | undefined>(SUBSCRIPTION_ONLINE_EVENT, {
      detail: owner,
    }),
  );
}
