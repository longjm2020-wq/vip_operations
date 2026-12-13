import { describe, expect, it } from "vitest";
import {
  applyRelayPromptCaching,
  derivePromptCacheKey,
  isClaudeModelId,
  isOpenAiCacheKeyModelId,
  isPromptCacheParamError,
} from "../../apps/api/src/modules/workspace/prompt-cache.js";
import { providerUsage } from "../../apps/api/src/ai-metering.js";

describe("Prompt Caching 协议适配与缓存回执解析 (prompt-cache)", () => {
  it("detects Claude and OpenAI cache-capable model families accurately", () => {
    expect(isClaudeModelId("claude-sonnet-5-5")).toBe(true);
    expect(isClaudeModelId("anthropic/claude-opus-5-5")).toBe(true);
    expect(isClaudeModelId("gpt-6.2-sol")).toBe(false);

    expect(isOpenAiCacheKeyModelId("gpt-6.2-sol")).toBe(true);
    expect(isOpenAiCacheKeyModelId("gpt-6.2-astra")).toBe(true);
    expect(isOpenAiCacheKeyModelId("openai/o3")).toBe(true);
    expect(isOpenAiCacheKeyModelId("gemini-4-argon")).toBe(false);
    expect(isOpenAiCacheKeyModelId("claude-sonnet-5-5")).toBe(false);
  });

  it("injects up to 4 ephemeral cache_control breakpoints for Claude models without mutating input", () => {
    const raw = {
      model: "claude-sonnet-5-5",
      prompt_cache_key: "assistant-chat:1:std",
      tools: [
        { type: "function", function: { name: "search_web" } },
        { type: "function", function: { name: "create_document" } },
      ],
      messages: [
        { role: "system", content: "静态规则 A" },
        { role: "system", content: "静态规则 B" },
        { role: "user", content: "第 1 轮提问" },
        { role: "assistant", content: "第 1 轮回答" },
        { role: "user", content: "第 2 轮提问" },
      ],
    };

    const res = applyRelayPromptCaching(raw);
    expect(res.appliedOpenAiCacheKey).toBe(false);
    expect(res.payload.prompt_cache_key).toBeUndefined();
    expect(res.appliedClaudeBreakpoints).toBe(3);

    const tools = res.payload.tools as Array<Record<string, unknown>>;
    expect(tools[0].cache_control).toBeUndefined();
    expect(tools[1].cache_control).toEqual({ type: "ephemeral" });

    const msgs = res.payload.messages as Array<Record<string, unknown>>;
    // 最后一个前置 system 被打断点
    expect(msgs[1].content).toEqual([
      { type: "text", text: "静态规则 B", cache_control: { type: "ephemeral" } },
    ]);
    // 倒数第 2 条非 system 历史消息被打断点
    expect(msgs[3].content).toEqual([
      { type: "text", text: "第 1 轮回答", cache_control: { type: "ephemeral" } },
    ]);
    // 最新一条 user 消息不打断点，原始对象未被修改
    expect(msgs[4].content).toBe("第 2 轮提问");
    expect((raw.messages[1] as { content: unknown }).content).toBe("静态规则 B");
  });

  it("derives deterministic hashed prompt_cache_key for GPT models and omits it for Gemini", () => {
    const k1 = derivePromptCacheKey("team:run-123:plan");
    const k2 = derivePromptCacheKey("team:run-123:plan");
    expect(k1).toBe(k2);
    expect(k1).toMatch(/^xuti-pc-[a-f0-9]{24}$/);

    const gptRes = applyRelayPromptCaching({
      model: "gpt-6.2-sol",
      prompt_cache_key: "team:run-123:plan",
      messages: [{ role: "user", content: "hi" }],
    });
    expect(gptRes.appliedOpenAiCacheKey).toBe(true);
    expect(gptRes.payload.prompt_cache_key).toBe(k1);

    const geminiRes = applyRelayPromptCaching({
      model: "gemini-4-argon",
      prompt_cache_key: "team:run-123:plan",
      messages: [{ role: "user", content: "hi" }],
    });
    expect(geminiRes.appliedOpenAiCacheKey).toBe(false);
    expect(geminiRes.payload.prompt_cache_key).toBeUndefined();
  });

  it("extracts cached tokens across OpenAI, Anthropic and Gemini usage payload shapes", () => {
    expect(
      providerUsage(
        {
          model: "gpt-6.2-sol",
          usage: {
            prompt_tokens: 10000,
            completion_tokens: 500,
            prompt_tokens_details: { cached_tokens: 7500 },
          },
        },
        "aihubmix.com",
      ).cached,
    ).toBe(7500);

    expect(
      providerUsage(
        {
          model: "claude-sonnet-5-5",
          usage: {
            input_tokens: 8000,
            output_tokens: 300,
            cache_read_input_tokens: 6400,
          },
        },
        "aihubmix.com",
      ).cached,
    ).toBe(6400);

    expect(
      providerUsage(
        {
          model: "gemini-4-argon",
          usage: {
            prompt_tokens: 4000,
            completion_tokens: 200,
            cached_content_token_count: 3200,
          },
        },
        "aihubmix.com",
      ).cached,
    ).toBe(3200);

    expect(isPromptCacheParamError("Unknown parameter: 'prompt_cache_key'")).toBe(true);
    expect(isPromptCacheParamError("Invalid field cache_control")).toBe(true);
    expect(isPromptCacheParamError("Rate limit exceeded")).toBe(false);
  });
});
