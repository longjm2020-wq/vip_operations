import { createHash } from "node:crypto";
import type { Row } from "../../../../../packages/database/src/index.js";

/** 基于业务会话/任务范围生成不含敏感信息的稳定 Prompt Cache Key */
export function derivePromptCacheKey(scope: string): string {
  const clean = String(scope || "").trim();
  if (!clean) return "";
  const digest = createHash("sha256").update(clean).digest("hex").slice(0, 24);
  return `xuti-pc-${digest}`;
}

/** 判断模型是否属于 Anthropic Claude 家族（需要显式 cache_control 断点才能开启 Prompt Cache） */
export function isClaudeModelId(modelId: string): boolean {
  return /(?:^|[/:_.\-\s])claude(?:[/:_.\-\s]|$)/i.test(String(modelId || ""));
}

/** 判断模型是否属于 OpenAI GPT/o 系列（支持透传 prompt_cache_key 提高跨节点缓存分片命中率） */
export function isOpenAiCacheKeyModelId(modelId: string): boolean {
  return /(?:^|[/:_.\-\s])(?:gpt-[456]|chatgpt-4o|o1|o3|o4)(?:[/:_.\-\s]|$)/i.test(
    String(modelId || ""),
  );
}

/** 判断 400/422 响应体是否因上游端点不接受 cache_control 或 prompt_cache_key 导致 */
export function isPromptCacheParamError(errorText: string): boolean {
  return /cache_control|prompt_cache_key|ephemeral|unknown field.*cache|unsupported.*cache/i.test(
    String(errorText || ""),
  );
}

function attachEphemeralToMessage(message: Row): Row | null {
  const content = message.content;
  if (typeof content === "string") {
    if (!content.trim()) return null;
    return {
      ...message,
      content: [
        {
          type: "text",
          text: content,
          cache_control: { type: "ephemeral" },
        },
      ],
    };
  }
  if (Array.isArray(content) && content.length > 0) {
    // 优先在最后一个 text 块上打缓存断点
    for (let i = content.length - 1; i >= 0; i -= 1) {
      const part = content[i];
      if (part && typeof part === "object" && (part as Row).type === "text") {
        const nextParts = content.map((item, idx) =>
          idx === i
            ? { ...(item as Row), cache_control: { type: "ephemeral" } }
            : item,
        );
        return { ...message, content: nextParts };
      }
    }
  }
  return null;
}

/**
 * 为算力中转站聊天请求注入厂商级 Prompt Caching 优化（纯函数，不修改原对象）：
 * 1. Claude 系列：自动为前置静态 system 块、tools 末尾定义、以及多轮历史倒数第 2 条消息注入
 *    `cache_control: { type: "ephemeral" }`（严格控制在 ≤4 个断点内），实现最高 90% 缓存读折扣；
 * 2. GPT / o 系列：透传稳定 `prompt_cache_key`，把同会话/同任务群路由至同一缓存分片；
 * 3. 所有模型：保持 tools 数组原序与结构稳定，不破坏字节级前缀。
 */
export function applyRelayPromptCaching(
  rawPayload: Record<string, unknown>,
  options?: { cacheKey?: string; disableCacheControl?: boolean },
): {
  payload: Record<string, unknown>;
  appliedClaudeBreakpoints: number;
  appliedOpenAiCacheKey: boolean;
} {
  const payload: Record<string, unknown> = { ...rawPayload };
  const model = typeof payload.model === "string" ? payload.model : "";
  const explicitKey =
    typeof options?.cacheKey === "string"
      ? options.cacheKey.trim()
      : typeof payload.prompt_cache_key === "string"
        ? payload.prompt_cache_key.trim()
        : "";

  // 非 OpenAI 模型不发送 prompt_cache_key，避免部分端点报未知字段 400
  delete payload.prompt_cache_key;

  if (options?.disableCacheControl) {
    return {
      payload,
      appliedClaudeBreakpoints: 0,
      appliedOpenAiCacheKey: false,
    };
  }

  let appliedOpenAiCacheKey = false;
  if (explicitKey && isOpenAiCacheKeyModelId(model)) {
    payload.prompt_cache_key = explicitKey.startsWith("xuti-pc-")
      ? explicitKey
      : derivePromptCacheKey(explicitKey);
    appliedOpenAiCacheKey = true;
  }

  let appliedClaudeBreakpoints = 0;
  if (isClaudeModelId(model) && Array.isArray(payload.messages)) {
    const messages = (payload.messages as Row[]).map((m) => ({ ...m }));
    const maxBreakpoints = 4;

    // 断点 1：若携带 tools，在最后一个 tool 定义打断点，冻结整套函数声明前缀
    if (Array.isArray(payload.tools) && payload.tools.length > 0) {
      const tools = (payload.tools as Row[]).map((t) => ({ ...t }));
      const lastIdx = tools.length - 1;
      tools[lastIdx] = {
        ...tools[lastIdx],
        cache_control: { type: "ephemeral" },
      };
      payload.tools = tools;
      appliedClaudeBreakpoints += 1;
    }

    // 断点 2：找到连续前置的最后一条 system 消息（覆盖全部静态系统宪法）
    let lastLeadingSystemIdx = -1;
    for (let i = 0; i < messages.length; i += 1) {
      if (messages[i]?.role === "system") lastLeadingSystemIdx = i;
      else break;
    }
    if (lastLeadingSystemIdx >= 0 && appliedClaudeBreakpoints < maxBreakpoints) {
      const marked = attachEphemeralToMessage(messages[lastLeadingSystemIdx]);
      if (marked) {
        messages[lastLeadingSystemIdx] = marked;
        appliedClaudeBreakpoints += 1;
      }
    }

    // 断点 3：多轮对话/工具循环时，在倒数第 2 条非 system 消息上打断点，使已发生的全部历史轮次命中缓存
    const nonSystemIndices: number[] = [];
    for (let i = lastLeadingSystemIdx + 1; i < messages.length; i += 1) {
      if (messages[i]?.role && messages[i]?.role !== "system") {
        nonSystemIndices.push(i);
      }
    }
    if (nonSystemIndices.length >= 2 && appliedClaudeBreakpoints < maxBreakpoints) {
      // 优先选择倒数第 2 条，若为纯 tool_calls 且无 text 则往前找一条带 text 的历史消息
      for (let p = nonSystemIndices.length - 2; p >= 0; p -= 1) {
        const idx = nonSystemIndices[p];
        const marked = attachEphemeralToMessage(messages[idx]);
        if (marked) {
          messages[idx] = marked;
          appliedClaudeBreakpoints += 1;
          break;
        }
      }
    }

    payload.messages = messages;
  }

  return {
    payload,
    appliedClaudeBreakpoints,
    appliedOpenAiCacheKey,
  };
}
