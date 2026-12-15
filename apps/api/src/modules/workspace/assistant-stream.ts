import type { Row } from "../../../../../packages/database/src/index.js";

/**
 * 从正在流式到达的原始模型输出中提取可立即展示给用户的纯净正文：
 * - 若模型按 response_format 输出 `{"text": "...", "schedules": [], "tools": []}`，
 *   增量解码 `"text"` 字段内部字符串并自动转义 `\n` / `\"` / `\uXXXX`，彻底隐藏 JSON 外壳；
 * - 若模型直接输出普通文本 / Markdown，则原样透出。
 */
export function extractIncrementalAssistantText(rawBuffer: string): string {
  const trimmedStart = rawBuffer.trimStart();
  if (!trimmedStart) return "";
  // 非 JSON 对象包装时直接按纯文本流式展示（去除可能的开头 ```json 代码围栏前先判断）
  if (!trimmedStart.startsWith("{") && !trimmedStart.startsWith("```json")) {
    return rawBuffer;
  }
  const keyMatch = /"text"\s*:\s*"/u.exec(trimmedStart);
  if (!keyMatch) return "";
  const start = keyMatch.index + keyMatch[0].length;
  let out = "";
  let i = start;
  while (i < trimmedStart.length) {
    const ch = trimmedStart[i];
    if (ch === '"') {
      break;
    }
    if (ch === "\\") {
      if (i + 1 >= trimmedStart.length) break;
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
        if (i + 6 > trimmedStart.length) break;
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
    i++;
  }
  return out;
}

type ToolCallAccumulator = {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
};

/**
 * 消费 OpenAI 兼容的 text/event-stream 流式响应，边读边通过 onDelta 推送正文与思考增量，
 * 并在流结束时拼装出与非流式完全同构的 ChatCompletion Payload，实现零侵入复用全套校验与工具循环。
 */
export async function consumeChatCompletionStream(
  response: Response,
  maxRawChars: number,
  onDelta: (delta: { streamedText?: string; reasoning?: string }) => void,
): Promise<Row> {
  if (!response.body) {
    throw new Error("流式响应体为空");
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let sseBuffer = "";
  let totalRaw = 0;

  let id = "";
  let model = "";
  let finishReason: string | null = null;
  let content = "";
  let reasoning = "";
  let refusal = "";
  let usage: Row | undefined;
  let streamError: unknown;
  const toolCalls = new Map<number, ToolCallAccumulator>();

  let lastEmitAt = 0;
  let lastTextLen = 0;
  let lastReasoningLen = 0;

  const maybeEmit = (force = false) => {
    const now = Date.now();
    if (!force && now - lastEmitAt < 75) return;
    const extracted = content ? extractIncrementalAssistantText(content) : "";
    if (
      extracted.length !== lastTextLen ||
      reasoning.length !== lastReasoningLen
    ) {
      lastEmitAt = now;
      lastTextLen = extracted.length;
      lastReasoningLen = reasoning.length;
      onDelta({
        ...(extracted ? { streamedText: extracted } : {}),
        ...(reasoning ? { reasoning } : {}),
      });
    }
  };

  const processLine = (line: string) => {
    const trimmed = line.trim();
    if (!trimmed.startsWith("data:")) return;
    const data = trimmed.slice(5).trim();
    if (!data || data === "[DONE]") return;
    let chunk: Row;
    try {
      chunk = JSON.parse(data);
    } catch {
      return;
    }
    if (chunk.error) {
      streamError = chunk.error;
      return;
    }
    if (typeof chunk.id === "string" && chunk.id) id = chunk.id;
    if (typeof chunk.model === "string" && chunk.model) model = chunk.model;
    if (chunk.usage && typeof chunk.usage === "object") {
      usage = { ...(usage || {}), ...chunk.usage };
    }
    const choice = chunk.choices?.[0];
    if (!choice) return;
    if (choice.finish_reason !== undefined && choice.finish_reason !== null) {
      finishReason = String(choice.finish_reason);
    }
    const delta = choice.delta || choice.message;
    if (!delta || typeof delta !== "object") return;
    if (typeof delta.content === "string") {
      content += delta.content;
    } else if (Array.isArray(delta.content)) {
      for (const part of delta.content) {
        if (typeof part?.text === "string") content += part.text;
      }
    }
    const rChunk =
      typeof delta.reasoning_content === "string"
        ? delta.reasoning_content
        : typeof delta.reasoning === "string"
          ? delta.reasoning
          : "";
    if (rChunk) {
      reasoning += rChunk;
    }
    if (typeof delta.refusal === "string") {
      refusal += delta.refusal;
    }
    if (Array.isArray(delta.tool_calls)) {
      for (const tc of delta.tool_calls) {
        const idx = typeof tc.index === "number" ? tc.index : toolCalls.size;
        const current = toolCalls.get(idx) ?? {
          id: "",
          type: "function",
          function: { name: "", arguments: "" },
        };
        if (typeof tc.id === "string" && tc.id) current.id = tc.id;
        if (typeof tc.function?.name === "string") {
          current.function.name += tc.function.name;
        }
        if (typeof tc.function?.arguments === "string") {
          current.function.arguments += tc.function.arguments;
        }
        toolCalls.set(idx, current);
      }
    }
    maybeEmit(false);
  };

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      totalRaw += value.byteLength;
      if (totalRaw > maxRawChars * 3) {
        throw new Error("OVERSIZED_STREAM");
      }
      sseBuffer += decoder.decode(value, { stream: true });
      const lines = sseBuffer.split(/\r?\n/);
      sseBuffer = lines.pop() ?? "";
      for (const line of lines) {
        processLine(line);
      }
    }
    sseBuffer += decoder.decode();
    if (sseBuffer.trim()) {
      for (const line of sseBuffer.split(/\r?\n/)) {
        processLine(line);
      }
    }
    maybeEmit(true);
  } finally {
    await reader.cancel().catch(() => {});
  }

  const orderedTools = [...toolCalls.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([, item]) => item)
    .filter((item) => item.function.name);

  return {
    ...(id ? { id } : {}),
    ...(model ? { model } : {}),
    ...(streamError ? { error: streamError } : {}),
    ...(usage ? { usage } : {}),
    choices: [
      {
        index: 0,
        finish_reason: finishReason || (orderedTools.length ? "tool_calls" : "stop"),
        message: {
          role: "assistant",
          content: content || (orderedTools.length ? null : ""),
          ...(reasoning ? { reasoning_content: reasoning } : {}),
          ...(refusal ? { refusal } : {}),
          ...(orderedTools.length ? { tool_calls: orderedTools } : {}),
        },
      },
    ],
  };
}
