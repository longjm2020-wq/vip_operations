import { beforeEach, describe, expect, it, vi } from "vitest";

const trySubscriptionWithDiagnosticsMock = vi.hoisted(() => vi.fn());
const subscriptionOnlineMock = vi.hoisted(() => vi.fn(async () => true));
const encryptionReadyMock = vi.hoisted(() => vi.fn(() => true));
const rowsMock = vi.hoisted(() => vi.fn(async () => []));

vi.mock("../../apps/api/src/subscription-inference.js", () => ({
  trySubscriptionWithDiagnostics: trySubscriptionWithDiagnosticsMock,
  subscriptionOnline: subscriptionOnlineMock,
}));

vi.mock("../../apps/api/src/modules/analytics/secrets.js", () => ({
  encryptionReady: encryptionReadyMock,
  decryptSecret: vi.fn((v: string) => v),
}));

vi.mock("../../packages/database/src/index.js", () => ({
  db: {},
  rows: rowsMock,
}));

import { executeChatWithQuotaFallback } from "../../apps/api/src/ai-quota-router.js";

function extractHttpError(error: unknown): { status: number; code?: string; message?: string } {
  const err = error as {
    getStatus?: () => number;
    getResponse?: () => { error?: { code?: string; message?: string } };
  };
  const body = err.getResponse?.();
  return {
    status: err.getStatus?.() ?? 0,
    code: body?.error?.code,
    message: body?.error?.message,
  };
}

describe("个人订阅诊断报错与 AiHubMix 硬隔离", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    trySubscriptionWithDiagnosticsMock.mockReset();
    rowsMock.mockResolvedValue([]);
    encryptionReadyMock.mockReturnValue(true);
  });

  it("decode_failed 返回 502 AI_RESPONSE_INVALID 且不误报离线或切换 AiHubMix", async () => {
    trySubscriptionWithDiagnosticsMock.mockResolvedValue({
      outcome: "decode_failed",
      engine: "codex",
      model: "gpt-6.2-sol",
      answerLength: 4140,
    });

    await expect(
      executeChatWithQuotaFallback({
        feature: "product_titles",
        messages: [{ role: "user", content: "生成标题" }],
        maxTokens: 1000,
        responseFormat: { type: "json_object" },
      }),
    ).rejects.toSatisfy((error) => {
      const info = extractHttpError(error);
      expect(info.status).toBe(502);
      expect(info.code).toBe("AI_RESPONSE_INVALID");
      expect(info.message).toContain("格式未通过校验");
      expect(info.message).toContain("未自动切换至 AiHubMix");
      return true;
    });
  });

  it("validateResponse 返回 false 时同样返回 502 AI_RESPONSE_INVALID", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    trySubscriptionWithDiagnosticsMock.mockResolvedValue({
      outcome: "ok",
      engine: "codex",
      model: "gpt-6.2-sol",
      answerLength: 512,
      payload: {
        model: "Codex · gpt-6.2-sol",
        choices: [{ message: { role: "assistant", content: '{"wrong":true}' }, finish_reason: "stop" }],
      },
    });

    await expect(
      executeChatWithQuotaFallback({
        feature: "product_titles",
        messages: [{ role: "user", content: "生成标题" }],
        maxTokens: 1000,
        validateResponse: () => false,
      }),
    ).rejects.toSatisfy((error) => {
      const info = extractHttpError(error);
      expect(info.status).toBe(502);
      expect(info.code).toBe("AI_RESPONSE_INVALID");
      expect(info.message).toContain("格式未通过校验");
      expect(info.message).toContain("未自动切换至 AiHubMix");
      return true;
    });

    expect(warnSpy).toHaveBeenCalledWith(
      "subscription_validation_failed",
      expect.objectContaining({
        feature: "product_titles",
        model: "Codex · gpt-6.2-sol",
        answerLength: 512,
      }),
    );
    warnSpy.mockRestore();
  });

  it("timeout 返回 504，empty 返回 503 且说明已尝试可用订阅账号", async () => {
    trySubscriptionWithDiagnosticsMock.mockResolvedValueOnce({
      outcome: "timeout",
      engine: "codex",
      answerLength: 0,
    });
    await expect(
      executeChatWithQuotaFallback({
        feature: "product_titles",
        messages: [{ role: "user", content: "生成标题" }],
        maxTokens: 1000,
      }),
    ).rejects.toSatisfy((error) => {
      const info = extractHttpError(error);
      expect(info.status).toBe(504);
      expect(info.message).toContain("超时");
      expect(info.message).toContain("未自动切换至 AiHubMix");
      return true;
    });

    trySubscriptionWithDiagnosticsMock.mockResolvedValue({
      outcome: "empty",
      engine: "codex",
      answerLength: 0,
    });
    await expect(
      executeChatWithQuotaFallback({
        feature: "product_titles",
        messages: [{ role: "user", content: "生成标题" }],
        maxTokens: 1000,
      }),
    ).rejects.toSatisfy((error) => {
      const info = extractHttpError(error);
      expect(info.status).toBe(503);
      expect(info.message).toContain("已尝试当前可用订阅账号");
      expect(info.message).toContain("未自动切换至 AiHubMix");
      return true;
    });
  });

  it("payload_rejected 返回 400 并提示减少单批数量", async () => {
    trySubscriptionWithDiagnosticsMock.mockResolvedValue({
      outcome: "payload_rejected",
      answerLength: 0,
    });
    await expect(
      executeChatWithQuotaFallback({
        feature: "product_titles",
        messages: [{ role: "user", content: "生成标题" }],
        maxTokens: 1000,
      }),
    ).rejects.toSatisfy((error) => {
      const info = extractHttpError(error);
      expect(info.status).toBe(400);
      expect(info.code).toBe("AI_RESPONSE_INVALID");
      expect(info.message).toContain("单次处理上限");
      expect(info.message).toContain("未自动切换至 AiHubMix");
      return true;
    });
  });
});
