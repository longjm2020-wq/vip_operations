import { describe, expect, it } from "vitest";
import {
  AUTO_CHAT_MODEL_ID,
  assessBrowserStepComplexity,
  assessChatTaskComplexity,
  assessDesktopStepComplexity,
  classifyModelCostBucket,
  scoreModelForTaskTier,
} from "../../packages/contracts/src/task-model-routing.js";
import { resolveAssistantModelPickerState } from "../../packages/contracts/src/assistant-model-picker.js";
import { defaultFeatureModel } from "../../apps/api/src/modules/workspace/agent-models.js";
import type { AgentInternalModel } from "../../apps/api/src/modules/workspace/agent-models.js";

const mockModels: AgentInternalModel[] = [
  {
    id: "relay/s1/gpt-6.2-astra",
    actual: "gpt-6.2-astra",
    provider: "relay",
    stationId: "s1",
    name: "GPT-6.2 Astra",
    displayName: "GPT-6.2 Astra · AiHubMix",
    vision: true,
    pdf: false,
    structured: true,
    parameters: ["tools", "structured_outputs"],
    chatVerifiedAt: "2026-12-15T00:00:00Z",
  },
  {
    id: "relay/s1/claude-opus-5-5",
    actual: "claude-opus-5-5",
    provider: "relay",
    stationId: "s1",
    name: "Claude Opus 5.5",
    displayName: "Claude Opus 5.5 · AiHubMix",
    vision: true,
    pdf: false,
    structured: true,
    parameters: ["tools", "structured_outputs"],
    chatVerifiedAt: "2026-12-15T00:00:00Z",
  },
  {
    id: "relay/s1/gpt-6.2-sol",
    actual: "gpt-6.2-sol",
    provider: "relay",
    stationId: "s1",
    name: "GPT-6.2 Sol",
    displayName: "GPT-6.2 Sol · AiHubMix",
    vision: true,
    pdf: false,
    structured: true,
    parameters: ["tools", "structured_outputs"],
    chatVerifiedAt: "2026-12-15T00:00:00Z",
  },
  {
    id: "relay/s1/gemini-4-hydrogen",
    actual: "gemini-4-hydrogen",
    provider: "relay",
    stationId: "s1",
    name: "Gemini 4 Hydrogen",
    displayName: "Gemini 4 Hydrogen · AiHubMix",
    vision: true,
    pdf: false,
    structured: true,
    parameters: ["tools", "structured_outputs"],
    chatVerifiedAt: "2026-12-15T00:00:00Z",
  },
  {
    id: "relay/s1/gemini-3.8-flash",
    actual: "gemini-3.8-flash",
    provider: "relay",
    stationId: "s1",
    name: "Gemini 3.8 Flash",
    displayName: "Gemini 3.8 Flash · AiHubMix",
    vision: true,
    pdf: false,
    structured: true,
    parameters: ["tools", "structured_outputs"],
    chatVerifiedAt: "2026-12-15T00:00:00Z",
  },
  {
    id: "relay/s1/deepseek-v4.1-flash-1017",
    actual: "deepseek-v4.1-flash-1017",
    provider: "relay",
    stationId: "s1",
    name: "DeepSeek V4.1 Flash",
    displayName: "DeepSeek V4.1 Flash · AiHubMix",
    vision: false,
    pdf: false,
    structured: true,
    parameters: ["tools", "structured_outputs"],
    chatVerifiedAt: "2026-12-15T00:00:00Z",
  },
  {
    id: "relay/s1/deepseek-v4-pro-0813",
    actual: "deepseek-v4-pro-0813",
    provider: "relay",
    stationId: "s1",
    name: "DeepSeek V4 Pro",
    displayName: "DeepSeek V4 Pro · AiHubMix",
    vision: false,
    pdf: false,
    structured: true,
    parameters: ["tools", "structured_outputs"],
    chatVerifiedAt: "2026-12-15T00:00:00Z",
  },
];

describe("全站任务难易度评估与极致性价比算力分级路由", () => {
  it("准确将模型划入 4 档成本梯队并把超高价旗舰隔离到 ultra 档", () => {
    expect(classifyModelCostBucket("deepseek-v4.1-flash-1017")).toBe("economy");
    expect(classifyModelCostBucket("gemini-3.8-flash")).toBe("economy");
    expect(classifyModelCostBucket("gemini-4-argon")).toBe("economy");
    expect(classifyModelCostBucket("gemini-4-hydrogen")).toBe("balanced");
    expect(classifyModelCostBucket("deepseek-v4-pro-0813")).toBe("balanced");
    expect(classifyModelCostBucket("gpt-6.2-sol")).toBe("flagship");
    expect(classifyModelCostBucket("claude-sonnet-5-5")).toBe("flagship");
    expect(classifyModelCostBucket("gpt-6.2-astra")).toBe("ultra");
    expect(classifyModelCostBucket("gpt-6.3-astra")).toBe("ultra");
    expect(classifyModelCostBucket("gemini-helium")).toBe("balanced");
    expect(classifyModelCostBucket("claude-opus-5-5")).toBe("ultra");
    expect(classifyModelCostBucket("claude-fable-5-2")).toBe("ultra");
  });

  it("按难易度与视觉约束稳定选出最具性价比模型，绝不让超高价 ultra 抢占自动档", () => {
    const pick = (tier: "simple" | "standard" | "complex", vision: boolean) => {
      const pool = mockModels.filter((m) => !vision || m.vision);
      return [...pool].sort(
        (a, b) =>
          scoreModelForTaskTier(a.actual, tier, vision) -
          scoreModelForTaskTier(b.actual, tier, vision),
      )[0].actual;
    };

    expect(pick("simple", false)).toBe("deepseek-v4.1-flash-1017");
    expect(pick("simple", true)).toBe("gemini-3.8-flash");
    expect(pick("standard", false)).toBe("deepseek-v4-pro-0813");
    expect(pick("standard", true)).toBe("gemini-4-hydrogen");
    expect(pick("complex", false)).toBe("gpt-6.2-sol");
    expect(pick("complex", true)).toBe("gpt-6.2-sol");
  });

  it("在 AiHubMix 现行 4 款聊天模型池内合理分档且绝不自动乱烧 gpt-6.3-astra", () => {
    const hubChatModels: AgentInternalModel[] = [
      "gpt-6.3-astra",
      "gpt-6.2-sol",
      "gemini-4-neon",
      "gemini-helium",
    ].map((id) => ({
      id: `relay/s1/${id}`,
      actual: id,
      provider: "relay",
      stationId: "s1",
      name: id,
      displayName: `${id} · AiHubMix`,
      vision: true,
      pdf: false,
      structured: true,
      parameters: ["tools", "structured_outputs"],
      chatVerifiedAt: "2026-12-19T00:00:00Z",
    }));
    const pick = (tier: "simple" | "standard" | "complex", vision: boolean) =>
      [...hubChatModels].sort(
        (a, b) =>
          scoreModelForTaskTier(a.actual, tier, vision) -
          scoreModelForTaskTier(b.actual, tier, vision),
      )[0].actual;

    expect(pick("simple", false)).toBe("gemini-helium");
    expect(pick("simple", true)).toBe("gemini-helium");
    expect(pick("standard", false)).toBe("gemini-helium");
    expect(pick("standard", true)).toBe("gemini-helium");
    expect(pick("complex", false)).toBe("gpt-6.2-sol");
    expect(pick("complex", true)).toBe("gpt-6.2-sol");
  });

  it("主对话难度评估：简单寒暄/短问答走 L1 并关闭思考，业务查询走 L2，深度策划走 L3", () => {
    const simple = assessChatTaskComplexity({ text: "你好，帮我把这句话润色一下" });
    expect(simple.tier).toBe("simple");
    expect(simple.reasoningEffort).toBe("none");
    expect(simple.maxTokens).toBeLessThanOrEqual(2048);

    const standard = assessChatTaskComplexity({
      text: "帮我查一下最近7天的经营分析销售额和聚水潭库存变化",
    });
    expect(standard.tier).toBe("standard");
    expect(standard.reasoningEffort).toBe("low");

    const complex = assessChatTaskComplexity({
      text: "请帮我做一份完整的春季供应链系统架构设计与多维度归因深度复盘方案",
    });
    expect(complex.tier).toBe("complex");
    expect(complex.reasoningEffort).toBe("medium");

    const deep = assessChatTaskComplexity({
      text: "你好",
      deepReasoning: true,
    });
    expect(deep.tier).toBe("complex");
    expect(deep.reasoningEffort).toBe("high");

    const game = assessChatTaskComplexity({
      text: "制作一个可马上玩的网页版超级玛丽游戏",
    });
    expect(game.tier).toBe("complex");
    expect(game.reasoningEffort).toBe("medium");
    expect(game.maxTokens).toBeGreaterThanOrEqual(16384);

    const webTool = assessChatTaskComplexity({
      text: "帮我做一个尺码换算网页小工具",
    });
    expect(webTool.tier).toBe("standard");
  });

  it("Computer Use 桌面识屏逐帧自适应：常规步骤极速省钱压缩，遇阻自动升档高清攻坚", () => {
    const normal = assessDesktopStepComplexity({
      step: 1,
      recentSteps: [{ action: "click", result: "ok" }],
      isDesktopSurface: true,
      instruction: "打开汽水音乐，搜索并播放《爱你》",
    });
    expect(normal.tier).toBe("simple");
    expect(normal.reasoningEffort).toBe("none");
    expect(normal.maxImageWidth).toBe(1152);
    expect(normal.jpegQuality).toBe(72);

    const retryOnce = assessDesktopStepComplexity({
      step: 3,
      recentSteps: [{ action: "click", result: "blocked" }],
    });
    expect(retryOnce.tier).toBe("standard");
    expect(retryOnce.reasoningEffort).toBe("low");

    const stuckTwice = assessDesktopStepComplexity({
      step: 5,
      recentSteps: [
        { action: "click", result: "blocked" },
        { action: "click", result: "uncertain" },
      ],
    });
    expect(stuckTwice.tier).toBe("complex");
    expect(stuckTwice.maxImageWidth).toBe(1400);
    expect(stuckTwice.jpegQuality).toBe(82);
  });

  it("Browser Use 浏览器逐帧自适应：常规浏览极速省钱，大量控件或同页停滞自动升档", () => {
    const easy = assessBrowserStepComplexity({
      step: 2,
      controlCount: 25,
      recentSteps: [{ kind: "goto", url: "https://example.com" }],
    });
    expect(easy.tier).toBe("simple");
    expect(easy.reasoningEffort).toBe("none");

    const heavy = assessBrowserStepComplexity({
      step: 4,
      controlCount: 90,
      recentSteps: [],
    });
    expect(heavy.tier).toBe("standard");

    const stuck = assessBrowserStepComplexity({
      step: 9,
      controlCount: 40,
      recentSteps: [
        { kind: "click", url: "https://example.com/form" },
        { kind: "click", url: "https://example.com/form" },
        { kind: "click", url: "https://example.com/form" },
      ],
    });
    expect(stuck.tier).toBe("complex");
  });

  it("defaultFeatureModel 按槽位性质自动避开昂贵首项模型", () => {
    const desktopDefault = defaultFeatureModel(mockModels, "assistant_desktop");
    expect(desktopDefault?.actual).toBe("gemini-3.8-flash");

    const intentDefault = defaultFeatureModel(mockModels, "assistant_intent");
    expect(intentDefault?.actual).toBe("deepseek-v4.1-flash-1017");

    const chatDefault = defaultFeatureModel(mockModels, "assistant_chat");
    expect(chatDefault?.actual).toBe("deepseek-v4-pro-0813");
  });

  it("前端模型选择器原生支持智能性价比模式 AUTO_CHAT_MODEL_ID", () => {
    const state = resolveAssistantModelPickerState({
      catalog: {
        defaultModel: "relay/s1/gpt-6.2-sol",
        notice: "",
        models: mockModels,
        imageModels: [],
      },
      value: AUTO_CHAT_MODEL_ID,
    });
    expect(state.selectedId).toBe(AUTO_CHAT_MODEL_ID);
    expect(state.isAutoRouting).toBe(true);
    expect(state.title).toBe("智能性价比");
    expect(state.autoSwitched).toBe(false);
  });
});
