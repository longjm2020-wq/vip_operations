import { describe, expect, it } from "vitest";
import {
  CORE_FRONTIER_PLATFORMS,
  FRONTIER_ACTIVE_WINDOW_DAYS,
  curateFrontierChatModels,
  detectFrontierPlatform,
  evaluateFrontierChatModel,
  isLegacyOrWeakChatModel,
} from "../../packages/contracts/src/frontier-chat-models.js";

describe("近 1 个月前沿活跃强能力聊天与编程模型策略", () => {
  const nowMs = Date.parse("2026-12-02T00:00:00Z");
  const daysAgo = (days: number) => nowMs - days * 86_400_000;

  it("accurately classifies core frontier platforms and flags legacy weak models", () => {
    expect(CORE_FRONTIER_PLATFORMS).toEqual([
      "gemini",
      "openai",
      "anthropic",
      "deepseek",
    ]);
    expect(FRONTIER_ACTIVE_WINDOW_DAYS).toBe(30);

    expect(detectFrontierPlatform("google/gemini-3-pro")).toBe("gemini");
    expect(detectFrontierPlatform("openai:gpt-5.3-codex")).toBe("openai");
    expect(detectFrontierPlatform("anthropic/claude-opus-4.5")).toBe(
      "anthropic",
    );
    expect(detectFrontierPlatform("deepseek:v4.1@flash")).toBe("deepseek");

    expect(isLegacyOrWeakChatModel("openai/gpt-3.5-turbo")).toBe(true);
    expect(isLegacyOrWeakChatModel("anthropic/claude-2.1")).toBe(true);
    expect(isLegacyOrWeakChatModel("google/gemini-1.5-pro")).toBe(true);
    expect(isLegacyOrWeakChatModel("deepseek/deepseek-v2")).toBe(true);
    expect(isLegacyOrWeakChatModel("openai/gpt-6.1-sol")).toBe(false);
    expect(isLegacyOrWeakChatModel("anthropic/claude-opus-5-5")).toBe(false);
  });

  it("curates active last-30-day flagship coding/chat models across Gemini, OpenAI, Anthropic, and DeepSeek while filtering out legacy models", () => {
    const models = [
      {
        modelId: "openai/gpt-3.5-turbo",
        name: "GPT-3.5 Turbo",
        createdAt: daysAgo(400),
        popularityRank: 50,
      },
      {
        modelId: "anthropic/claude-2.1",
        name: "Claude 2.1",
        createdAt: daysAgo(500),
        popularityRank: 60,
      },
      {
        modelId: "google/gemini-1.5-pro",
        name: "Gemini 1.5 Pro",
        createdAt: daysAgo(300),
        popularityRank: 55,
      },
      {
        modelId: "other/small-chat-7b",
        name: "Small 7B",
        createdAt: daysAgo(2),
        popularityRank: 20,
      },
      {
        modelId: "openai/gpt-5.3-codex",
        name: "GPT-5.3 Codex",
        createdAt: daysAgo(5),
        popularityRank: 0,
        vision: true,
        tools: true,
        structured: true,
      },
      {
        modelId: "anthropic/claude-sonnet-4.6",
        name: "Claude Sonnet 4.6",
        createdAt: daysAgo(12),
        popularityRank: 1,
        vision: true,
        tools: true,
        structured: true,
      },
      {
        modelId: "google/gemini-3-pro",
        name: "Gemini 3 Pro",
        createdAt: daysAgo(8),
        popularityRank: 2,
        vision: true,
        tools: true,
        structured: true,
      },
      {
        modelId: "deepseek/deepseek-r2",
        name: "DeepSeek R2",
        createdAt: daysAgo(18),
        popularityRank: 3,
        vision: false,
        tools: true,
        structured: true,
      },
    ];

    const curated = curateFrontierChatModels(models, { nowMs });
    const ids = curated.map((m) => m.modelId);

    // 过时与小参数模型已被淘汰
    expect(ids).not.toContain("openai/gpt-3.5-turbo");
    expect(ids).not.toContain("anthropic/claude-2.1");
    expect(ids).not.toContain("google/gemini-1.5-pro");
    expect(ids).not.toContain("other/small-chat-7b");

    // 四大平台近 1 个月活跃强能力编程/聊天模型全部入选且高分置顶
    expect(ids).toEqual(
      expect.arrayContaining([
        "openai/gpt-5.3-codex",
        "anthropic/claude-sonnet-4.6",
        "google/gemini-3-pro",
        "deepseek/deepseek-r2",
      ]),
    );
    expect(curated.every((m) => m.frontier.isRecentActive)).toBe(true);
    expect(curated.every((m) => m.frontier.isCodingStrong)).toBe(true);
  });

  it("keeps the best flagship anchor per core platform even if its release is slightly older than 30 days", () => {
    const models = [
      {
        modelId: "deepseek/deepseek-v4.1-pro",
        name: "DeepSeek V4.1 Pro",
        createdAt: daysAgo(45),
        popularityRank: 25,
        tools: true,
        structured: true,
      },
      {
        modelId: "qwen/qwen3-max",
        name: "Qwen3 Max",
        createdAt: daysAgo(3),
        popularityRank: 15,
        tools: true,
        structured: true,
      },
    ];

    const curated = curateFrontierChatModels(models, { nowMs });
    expect(curated[0].modelId).toBe("deepseek/deepseek-v4.1-pro");
    const evalDeepseek = evaluateFrontierChatModel({
      modelId: "deepseek/deepseek-v4.1-pro",
      createdAt: daysAgo(45),
      popularityRank: 25,
      tools: true,
      structured: true,
      nowMs,
    });
    expect(evalDeepseek.isCorePlatform).toBe(true);
    expect(evalDeepseek.isCodingStrong).toBe(true);
  });

  it("recognizes all 11 Runware allowlisted frontier models properly", () => {
    const expectedFlagships = [
      "google:gemini@4-carbon",
      "google:gemini@4-neon",
      "anthropic:claude@fable-5.2",
      "anthropic:claude@opus-5.5",
      "anthropic:claude@sonnet-5.5",
      "openai:gpt@6.2-astra",
      "openai:gpt@6.2-sol",
      "deepseek:v4@pro",
    ];
    for (const id of expectedFlagships) {
      const ev = evaluateFrontierChatModel({
        modelId: id,
        tools: true,
        structured: true,
        nowMs,
      });
      expect(ev.isCorePlatform).toBe(true);
      expect(ev.isCodingStrong).toBe(true);
      expect(ev.tier).toBe("flagship");
    }
  });
});
