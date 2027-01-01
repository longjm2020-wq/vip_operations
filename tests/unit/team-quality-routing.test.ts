import { beforeEach, describe, expect, it, vi } from "vitest";
import { clearProviderQuotaCooldown } from "../../apps/api/src/ai-quota-cooldown.js";

const mockState = vi.hoisted(() => ({
  models: [] as any[],
  connectedIds: new Set<string>(),
  decision: null as any,
}));

const subscriptionPrimary = vi.hoisted(() => ({
  id: "subscription/auto",
  actual: "subscription-auto",
  provider: "subscription",
  name: "个人订阅主通道 · Codex / Antigravity",
  displayName: "个人订阅主通道 · Codex / Antigravity",
  vision: true,
  pdf: false,
  structured: true,
  parameters: ["tools", "structured_outputs", "response_format"],
}));

vi.mock("../../apps/api/src/modules/workspace/decision-router.js", () => ({
  decideTeamModelRouting: vi.fn(async () => mockState.decision),
}));

vi.mock("../../apps/api/src/modules/workspace/agent-models.js", () => ({
  SUBSCRIPTION_PRIMARY_MODEL: subscriptionPrimary,
  isAiHubMixModel: (model: any) => Boolean(model?.aiHubMix),
  agentModelCandidates: vi.fn(async () => ({
    models: mockState.models,
    imageModels: [],
    defaultModel: mockState.models[0]?.id || "",
  })),
}));

vi.mock("../../apps/api/src/modules/workspace/model-fallback.js", () => ({
  firstEligibleConnected: (
    models: any[],
    connected: Set<string>,
    match: (m: any) => boolean,
    excluded: Iterable<string> = [],
  ) => {
    const excludedSet = new Set(excluded);
    return models.find(
      (m) => !excludedSet.has(m.id) && connected.has(m.id) && match(m),
    );
  },
  modelFallbackNotice: (label: string, reason: string) =>
    `${reason}，已切换 ${label}`,
  publicModelLabel: (m: any) => m.name,
  safeConnectedModelRefs: vi.fn(async () => mockState.connectedIds),
}));

vi.mock("../../apps/api/src/ai-model-routing.js", () => ({
  featureModelRef: vi.fn(async () => undefined),
}));

vi.mock("../../apps/api/src/modules/workspace/smart-models.js", () => ({
  smartRankTeamModels: vi.fn(async (models: any[]) => ({
    ranked: models,
    shieldedIds: new Set<string>(),
    reasons: new Map<string, string>(),
  })),
  smartRankImageModels: vi.fn(async (models: any[]) => models),
}));

import { resolveTeamModel } from "../../apps/api/src/modules/workspace/team-models.js";
import {
  resolveTeamSubscriptionTier,
  shouldReserveGoalModelBudget,
} from "../../apps/api/src/modules/workspace/team-executor.js";

describe("团队质量优先智能路由 (team-quality-routing)", () => {
  beforeEach(() => {
    clearProviderQuotaCooldown();
    mockState.decision = null;
    mockState.models = [
      {
        id: "openrouter:anthropic/claude-opus-4.6",
        name: "Claude Opus 4.6",
        displayName: "Claude Opus 4.6",
        actual: "anthropic/claude-opus-4.6",
        provider: "openrouter",
        vision: true,
        pdf: true,
        structured: true,
        parameters: ["tools", "reasoning"],
        reasoningEffort: "low",
      },
      {
        id: "openrouter:openai/gpt-6.2-astra",
        name: "GPT-6.2 Astra",
        displayName: "GPT-6.2 Astra",
        actual: "openai/gpt-6.2-astra",
        provider: "openrouter",
        vision: true,
        pdf: true,
        structured: true,
        parameters: ["tools", "reasoning"],
        reasoningEffort: "low",
      },
      {
        id: "relay:aihubmix:gpt-6.3-astra",
        name: "GPT-6.3 Astra (AiHubMix)",
        displayName: "GPT-6.3 Astra",
        actual: "gpt-6.3-astra",
        provider: "relay",
        stationId: "st-aihubmix",
        aiHubMix: true,
        vision: true,
        pdf: true,
        structured: true,
        parameters: ["tools", "reasoning"],
        reasoningEffort: "low",
      },
    ];
    mockState.connectedIds = new Set([
      "openrouter:anthropic/claude-opus-4.6",
      "openrouter:openai/gpt-6.2-astra",
    ]);
  });

  it("resolveTeamSubscriptionTier 按阶段/交付物/上下文长度动态升档", () => {
    for (const [modelTier, difficulty] of [["fast", "simple"], ["standard", "standard"], ["strong", "complex"]] as const) {
      expect(resolveTeamSubscriptionTier({ modelTier, purpose: "plan", difficulty })).toBe(difficulty);
    }

    // 复杂难度执行或研究/长文档交付自动升档 complex
    expect(
      resolveTeamSubscriptionTier({
        modelTier: "standard",
        purpose: "execute",
        difficulty: "standard",
        deliverable: "research",
      }),
    ).toBe("complex");
    expect(
      resolveTeamSubscriptionTier({
        modelTier: "standard",
        purpose: "execute",
        difficulty: "standard",
        deliverable: "document",
      }),
    ).toBe("complex");
    expect(
      resolveTeamSubscriptionTier({
        modelTier: "standard",
        purpose: "execute",
        difficulty: "standard",
        deliverable: "text",
        payloadChars: 15000,
      }),
    ).toBe("complex");

    // 简单任务保持 simple，其余为 standard
    expect(
      resolveTeamSubscriptionTier({
        modelTier: "fast",
        purpose: "execute",
        difficulty: "simple",
      }),
    ).toBe("simple");
    expect(
      resolveTeamSubscriptionTier({
        modelTier: "standard",
        purpose: "review",
        difficulty: "standard",
      }),
    ).toBe("standard");
  });

  it("candidates / fallback 候选失效（非 PDF）时平滑回退至个人订阅主通道，不抛 409 也不切 AiHubMix", async () => {
    const candidatesResult = await resolveTeamModel({
      policy: {
        mode: "candidates",
        modelIds: ["relay:dead-1", "relay:dead-2"],
      },
      difficulty: "complex",
      structured: true,
    });
    expect(candidatesResult.id).toBe("subscription/auto");
    expect(candidatesResult.provider).toBe("subscription");
    expect(candidatesResult.tier).toBe("strong");
    expect(candidatesResult.selectionReason).toContain("个人订阅主通道");

    const fallbackResult = await resolveTeamModel({
      policy: {
        mode: "fallback",
        modelIds: ["relay:dead-1", "relay:dead-2"],
      },
      difficulty: "standard",
      structured: true,
    });
    expect(fallbackResult.id).toBe("subscription/auto");
    expect(fallbackResult.tier).toBe("standard");
  });

  it("fixed 模式候选失效时严格拦截报错，PDF 步骤不回退个人订阅主通道", async () => {
    await expect(
      resolveTeamModel({
        policy: {
          mode: "fixed",
          modelIds: ["relay:dead-1"],
        },
        difficulty: "standard",
        structured: true,
      }),
    ).rejects.toThrow();

    await expect(
      resolveTeamModel({
        policy: {
          mode: "candidates",
          modelIds: ["relay:dead-1", "relay:dead-2"],
        },
        difficulty: "standard",
        pdf: true,
        structured: true,
      }),
    ).rejects.toThrow();
  });

  it("desired 为 strong 时不对 opus 旗舰降权，保留最强模型优先顺序", async () => {
    const selected = await resolveTeamModel({
      policy: {
        mode: "candidates",
        modelIds: [
          "openrouter:anthropic/claude-opus-4.6",
          "openrouter:openai/gpt-6.2-astra",
        ],
      },
      difficulty: "complex",
      orchestrator: true,
      structured: true,
    });
    expect(selected.id).toBe("openrouter:anthropic/claude-opus-4.6");
  });

  it("shouldReserveGoalModelBudget 在走个人订阅主通道且无 profileModel 阻塞时返回 false", () => {
    expect(
      shouldReserveGoalModelBudget({
        isGoal: true,
        useSubscriptionModel: true,
        hasConfidentialNotes: false,
        hasPdf: false,
        hasProfileModel: false,
      }),
    ).toBe(false);
    expect(
      shouldReserveGoalModelBudget({
        isGoal: true,
        useSubscriptionModel: false,
        hasConfidentialNotes: false,
        hasPdf: false,
        hasProfileModel: false,
      }),
    ).toBe(true);
  });
});
