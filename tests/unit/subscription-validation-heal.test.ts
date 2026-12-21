import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  trySubscriptionWithDiagnostics: vi.fn(),
  subscriptionOnline: vi.fn(async () => true),
}));

vi.mock("../../apps/api/src/subscription-inference.js", async (original) => {
  const actual =
    await original<
      typeof import("../../apps/api/src/subscription-inference.js")
    >();
  return {
    ...actual,
    subscriptionOnline: mocks.subscriptionOnline,
    trySubscriptionWithDiagnostics: mocks.trySubscriptionWithDiagnostics,
  };
});

vi.mock("../../apps/api/src/modules/analytics/secrets.js", () => ({
  encryptionReady: () => false,
  decryptSecret: (v: string) => v,
}));

vi.mock("../../packages/database/src/index.js", async (original) => {
  const actual =
    await original<typeof import("../../packages/database/src/index.js")>();
  return {
    ...actual,
    db: {
      $queryRawUnsafe: async () => [],
      $executeRawUnsafe: async () => 0,
    },
  };
});

import { executeChatWithQuotaFallback } from "../../apps/api/src/ai-quota-router.js";

describe("个人订阅主通道结构化输出自愈重试", () => {
  beforeEach(() => {
    mocks.trySubscriptionWithDiagnostics.mockReset();
    mocks.subscriptionOnline.mockResolvedValue(true);
  });

  it("首轮格式校验失败后自动追加纠偏指令重试 1 次并成功返回", async () => {
    mocks.trySubscriptionWithDiagnostics
      .mockResolvedValueOnce({
        outcome: "ok",
        engine: "codex",
        model: "gpt-6-luna",
        answerLength: 18,
        payload: {
          id: "r1",
          model: "Codex · gpt-6-luna",
          choices: [{ finish_reason: "stop", message: { content: "not-json" } }],
        },
      })
      .mockResolvedValueOnce({
        outcome: "ok",
        engine: "codex",
        model: "gpt-6-luna",
        answerLength: 12,
        payload: {
          id: "r2",
          model: "Codex · gpt-6-luna",
          choices: [
            { finish_reason: "stop", message: { content: '{"ok":true}' } },
          ],
        },
      });

    const result = await executeChatWithQuotaFallback({
      feature: "product_standards",
      messages: [{ role: "user", content: "生成标准 JSON" }],
      maxTokens: 1024,
      timeoutMs: 30000,
      validateResponse: (payload) => {
        const text = String(payload.choices?.[0]?.message?.content || "");
        return text.trim().startsWith("{");
      },
    });

    expect(mocks.trySubscriptionWithDiagnostics).toHaveBeenCalledTimes(2);
    const secondMessages =
      mocks.trySubscriptionWithDiagnostics.mock.calls[1]?.[1]?.messages;
    expect(secondMessages.at(-1)?.content).toContain("未通过格式校验");
    expect(result.payload.choices?.[0]?.message?.content).toBe('{"ok":true}');
  });

  it("连续两次未通过格式校验时抛出 502 AI_RESPONSE_INVALID，绝不自动切换至 AiHubMix", async () => {
    mocks.trySubscriptionWithDiagnostics.mockResolvedValue({
      outcome: "ok",
      engine: "codex",
      model: "gpt-6-luna",
      answerLength: 10,
      payload: {
        id: "r-bad",
        model: "Codex · gpt-6-luna",
        choices: [{ finish_reason: "stop", message: { content: "broken" } }],
      },
    });

    await expect(
      executeChatWithQuotaFallback({
        feature: "product_standards",
        messages: [{ role: "user", content: "生成标准 JSON" }],
        maxTokens: 1024,
        timeoutMs: 30000,
        validateResponse: () => false,
      }),
    ).rejects.toMatchObject({ status: 502 });

    expect(mocks.trySubscriptionWithDiagnostics).toHaveBeenCalledTimes(2);
  });
});
