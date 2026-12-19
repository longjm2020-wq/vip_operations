import { describe, expect, it, vi } from "vitest";
import sharp from "sharp";
import { subscriptionFeatures } from "../../packages/contracts/src/ai-management.js";
import {
  defaultFeatureModel,
  isAiHubMixModel,
  SUBSCRIPTION_PRIMARY_MODEL,
  type AgentInternalModel,
} from "../../apps/api/src/modules/workspace/agent-models.js";
import {
  inferSubscriptionTaskTier,
  prepareSubscriptionTask,
} from "../../apps/api/src/subscription-inference.js";

const mockModels: AgentInternalModel[] = [
  {
    id: "relay/hub/gpt-6.3-astra",
    actual: "gpt-6.3-astra",
    provider: "relay",
    stationId: "hub",
    stationName: "AiHubMix",
    aiHubMix: true,
    name: "GPT-6.3 Astra · AiHubMix",
    displayName: "GPT-6.3 Astra · AiHubMix",
    vision: true,
    pdf: false,
    structured: true,
    parameters: ["tools", "structured_outputs", "response_format"],
    chatVerifiedAt: "2026-12-19T10:00:00Z",
  },
  {
    id: "relay/hub/gemini-helium",
    actual: "gemini-helium",
    provider: "relay",
    stationId: "hub",
    stationName: "AiHubMix",
    aiHubMix: true,
    name: "Gemini Helium · AiHubMix",
    displayName: "Gemini Helium · AiHubMix",
    vision: true,
    pdf: false,
    structured: true,
    parameters: ["tools", "structured_outputs", "response_format"],
    chatVerifiedAt: "2026-12-19T10:00:00Z",
  },
  {
    id: "relay/other/custom-model",
    actual: "custom-model",
    provider: "relay",
    stationId: "other",
    stationName: "自建中转站",
    aiHubMix: false,
    name: "Custom Model · 自建中转站",
    displayName: "Custom Model · 自建中转站",
    vision: true,
    pdf: false,
    structured: true,
    parameters: ["tools", "structured_outputs", "response_format"],
    chatVerifiedAt: "2026-12-19T10:00:00Z",
  },
];

describe("AiHubMix 仅限超级管理员手动指定 & 12 项默认订阅主通道", () => {
  it("subscriptionFeatures 完整包含红框 11 项及 aigc_commerce_script 共 12 项", () => {
    const required = [
      "assistant_chat",
      "assistant_intent",
      "assistant_task_planner",
      "assistant_search",
      "assistant_website",
      "assistant_desktop",
      "assistant_employee",
      "compass_analysis",
      "product_titles",
      "product_standards",
      "aigc_compile",
      "aigc_commerce_script",
    ] as const;
    for (const id of required) {
      expect(subscriptionFeatures).toContain(id);
    }
    expect(subscriptionFeatures).toHaveLength(12);
  });

  it("defaultFeatureModel 对 12 项订阅功能及非订阅功能均绝不自动返回 AiHubMix 模型", () => {
    expect(isAiHubMixModel(mockModels[0])).toBe(true);
    expect(isAiHubMixModel(mockModels[2])).toBe(false);
    expect(SUBSCRIPTION_PRIMARY_MODEL.provider).toBe("subscription");

    for (const id of subscriptionFeatures) {
      expect(defaultFeatureModel(mockModels, id)).toBeUndefined();
    }
    const nonSub = defaultFeatureModel(mockModels.slice(0, 2), "browser_dictation");
    expect(nonSub).toBeUndefined();
  });

  it("prepareSubscriptionTask 支持提取最多 3 张 JPEG 图片、联网检索标记与任务难度", async () => {
    const pngBuffer = await sharp({
      create: { width: 16, height: 16, channels: 3, background: { r: 20, g: 120, b: 220 } },
    })
      .png()
      .toBuffer();
    const pngUrl = `data:image/png;base64,${pngBuffer.toString("base64")}`;

    const task = await prepareSubscriptionTask(
      "aigc_compile",
      {
        messages: [
          {
            role: "user",
            content: [
              { type: "text", text: "分析关键帧" },
              { type: "image_url", image_url: { url: pngUrl } },
              { type: "image_url", image_url: { url: pngUrl } },
              { type: "image_url", image_url: { url: pngUrl } },
              { type: "image_url", image_url: { url: pngUrl } },
            ],
          },
        ],
        web_search_options: {},
      },
      { tier: "complex" },
    );

    expect(task).toBeDefined();
    expect(task?.tier).toBe("complex");
    expect(task?.search).toBe("live");
    const images = (task?.images || "").split("|").filter(Boolean);
    expect(images).toHaveLength(3);
    for (const img of images) {
      expect(img.startsWith("/9j/")).toBe(true);
    }
    expect(inferSubscriptionTaskTier("assistant_intent", {})).toBe("simple");
    expect(inferSubscriptionTaskTier("compass_analysis", { reasoning_effort: "high" })).toBe("complex");
  });

  it("prepareSubscriptionTask 拒绝包含音频输入的消息", async () => {
    const task = await prepareSubscriptionTask("assistant_chat", {
      messages: [
        {
          role: "user",
          content: [{ type: "input_audio", input_audio: { data: "AAAA", format: "wav" } }],
        },
      ],
    });
    expect(task).toBeUndefined();
  });

  it("collectAllChatCandidates 默认彻底排除 AiHubMix，显式指定时仅放行唯一目标模型", async () => {
    vi.resetModules();
    vi.doMock("../../apps/api/src/modules/analytics/secrets.js", () => ({
      encryptionReady: () => true,
      decryptSecret: (v: string) => v,
    }));
    vi.doMock("../../apps/api/src/modules/workspace/smart-models.js", async (orig) => {
      const mod = await orig<typeof import("../../apps/api/src/modules/workspace/smart-models.js")>();
      return {
        ...mod,
        assertPublicRelayHost: async () => undefined,
      };
    });
    vi.doMock("../../packages/database/src/index.js", () => ({
      db: {},
      one: async () => undefined,
      rows: async () => [
        {
          id: "hub",
          name: "AiHubMix",
          base_url: "https://aihubmix.com/v1",
          enabled: true,
          api_key_encrypted: "sk-test",
          updated_at: "2026-12-19T10:00:00Z",
          probe_stats: {
            "gpt-6.3-astra": { verifiedAt: "2026-12-19T10:00:00Z" },
            "gemini-helium": { verifiedAt: "2026-12-19T10:00:00Z" },
          },
          models_snapshot: [
            { model: "gpt-6.3-astra", name: "GPT-6.3 Astra", category: "chat", available: true, vision: true, tools: true, structured: true },
            { model: "gemini-helium", name: "Gemini Helium", category: "chat", available: true, vision: true, tools: true, structured: true },
          ],
        },
      ],
    }));

    const { collectAllChatCandidates } = await import("../../apps/api/src/ai-quota-router.js");
    const autoList = await collectAllChatCandidates({
      preferredModel: mockModels[0],
      allowExplicitAiHubMix: false,
    });
    expect(autoList).toHaveLength(0);

    const manualList = await collectAllChatCandidates({
      preferredModel: mockModels[0],
      allowExplicitAiHubMix: true,
    });
    expect(manualList).toHaveLength(1);
    expect(manualList[0]?.id).toBe("relay/hub/gpt-6.3-astra");
    vi.doUnmock("../../packages/database/src/index.js");
    vi.doUnmock("../../apps/api/src/modules/analytics/secrets.js");
    vi.doUnmock("../../apps/api/src/modules/workspace/smart-models.js");
  });

  it("publicAgentCatalog 对非超级管理员过滤掉 AiHubMix 且不暴露渠道名", async () => {
    vi.resetModules();
    vi.doMock("../../apps/api/src/assistant-model-picker-store.js", () => ({
      readAssistantModelPickerConfig: async () => ({
        configured: false,
        allowedModels: [],
        revision: 1,
        updatedAt: null,
      }),
    }));
    vi.doMock("../../apps/api/src/ai-model-routing.js", () => ({
      featureModelRef: async () => undefined,
    }));
    vi.doMock("../../apps/api/src/modules/workspace/model-fallback.js", async (orig) => {
      const mod = await orig<typeof import("../../apps/api/src/modules/workspace/model-fallback.js")>();
      return {
        ...mod,
        safeConnectedModelRefs: async (list: AgentInternalModel[]) => new Set(list.map((m) => m.id)),
      };
    });
    vi.doMock("../../apps/api/src/modules/workspace/smart-models.js", async (orig) => {
      const mod = await orig<typeof import("../../apps/api/src/modules/workspace/smart-models.js")>();
      return {
        ...mod,
        relayModelCandidates: async () => mockModels,
      };
    });
    vi.doMock("../../apps/api/src/modules/workspace/agentai-connection.js", () => ({
      readAgentAiConnection: async () => undefined,
    }));

    const { publicAgentCatalog } = await import("../../apps/api/src/modules/workspace/agent-models.js");
    const nonAdmin = await publicAgentCatalog({ showChannel: false, includeAiHubMix: false });
    expect(nonAdmin.defaultModel).toBe("auto");
    expect(nonAdmin.models.some((m) => m.id.startsWith("relay/hub/"))).toBe(false);
    expect(nonAdmin.models.every((m) => !/aihubmix|自建中转站/i.test(m.name))).toBe(true);

    const admin = await publicAgentCatalog({ showChannel: true, includeAiHubMix: true });
    expect(admin.models.some((m) => m.id === "relay/hub/gpt-6.3-astra")).toBe(true);

    vi.doUnmock("../../apps/api/src/assistant-model-picker-store.js");
    vi.doUnmock("../../apps/api/src/ai-model-routing.js");
    vi.doUnmock("../../apps/api/src/modules/workspace/model-fallback.js");
    vi.doUnmock("../../apps/api/src/modules/workspace/smart-models.js");
    vi.doUnmock("../../apps/api/src/modules/workspace/agentai-connection.js");
  });
});
