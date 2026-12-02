vi.mock("../../apps/api/src/ai-model-routing.js", () => ({
  featureModelRef: async () => undefined,
}));
const connections = vi.hoisted(() => ({ allowed: null as string[] | null }));
vi.mock("../../apps/api/src/ai-model-connections.js", () => ({
  connectedModelRefs: async (models: { id: string }[]) =>
    new Set(connections.allowed ?? models.map((model) => model.id)),
}));
vi.mock("../../apps/api/src/modules/workspace/runware-connection.js", async (original) => {
  const real =
    await original<typeof import("../../apps/api/src/modules/workspace/runware-connection.js")>();
  return {
    ...real,
    readRunwareConnection: async () => ({
      id: 1,
      enabled: true,
      api_key_encrypted: "rw-enc",
      verified_at: new Date().toISOString(),
      model_catalog: [
        {
          model: "google:gemini@4-carbon",
          name: "Gemini 4 Carbon",
          type: "chat",
          vision: true,
          tools: true,
          structured: true,
          available: true,
        },
        {
          model: "google:gemini@4-neon",
          name: "Gemini 4 Neon",
          type: "chat",
          vision: true,
          tools: true,
          structured: true,
          available: true,
        },
        {
          model: "deepseek:deepseek-v4.1-flash-1017",
          name: "DeepSeek V4.1 Flash 1017",
          type: "chat",
          vision: false,
          tools: true,
          structured: true,
          available: true,
        },
      ],
    }),
  };
});
vi.mock("../../apps/api/src/modules/workspace/agentai-connection.js", async (original) => {
  const real =
    await original<typeof import("../../apps/api/src/modules/workspace/agentai-connection.js")>();
  return {
    ...real,
    readAgentAiConnection: async () => undefined,
  };
});
vi.mock("../../apps/api/src/modules/workspace/smart-models.js", async (original) => {
  const real =
    await original<typeof import("../../apps/api/src/modules/workspace/smart-models.js")>();
  return {
    ...real,
    listRelayStations: async () => [],
  };
});
vi.mock("../../apps/api/src/modules/analytics/secrets.js", () => ({
  encryptionReady: () => true,
  decryptSecret: () => "rw-key",
  encryptSecret: () => "rw-enc",
}));
import { afterEach, expect, it, vi } from "vitest";
import {
  publicAgentCatalog,
  resolveAgentModel,
  resolveImageModel,
  modelRef,
} from "../../apps/api/src/modules/workspace/agent-models.js";
import { assistantPublicText } from "../../packages/contracts/src/ai-presentation.js";
afterEach(() => {
  vi.unstubAllGlobals();
  connections.allowed = null;
});
it("only offers multimodal chat models from Runware and routes eligible selections to the exact provider model", async () => {
  const catalog = await publicAgentCatalog();
  expect(catalog.models.every((m) => m.id.startsWith("runware/"))).toBe(true);
  expect(catalog.models.every((m) => !Object.hasOwn(m, "actual"))).toBe(true);
  expect(catalog.models.map((m) => m.id)).toEqual([
    "runware/google:gemini@4-carbon",
    "runware/google:gemini@4-neon",
    "runware/deepseek:deepseek-v4.1-flash-1017",
  ]);
  expect(catalog.models.find((m) => m.id === "runware/google:gemini@4-neon")).toMatchObject({
    vision: true,
    id: "runware/google:gemini@4-neon",
    displayName: "Gemini 4 Neon · Runware",
  });
  connections.allowed = ["runware/google:gemini@4-neon"];
  const connectedCatalog = await publicAgentCatalog();
  expect(connectedCatalog.models.map((model) => model.id)).toEqual(
    connections.allowed,
  );
  expect(connectedCatalog.defaultModel).toBe("runware/google:gemini@4-neon");
  expect(connectedCatalog.fallbackNotice).toContain("已自动切换到");
  expect(connectedCatalog.fallbackNotice).toContain("未接通");
  connections.allowed = [];
  expect(await publicAgentCatalog()).toMatchObject({
    models: [],
    notice: expect.stringContaining("暂无已接通"),
  });
  expect(
    (await resolveAgentModel("runware/google:gemini@4-neon")).actual,
  ).toBe("google:gemini@4-neon");
  await expect(
    resolveAgentModel("runware/deepseek:deepseek-v4.1-flash-1017", "assistant_browser"),
  ).rejects.toMatchObject({
    response: { error: { code: "MODEL_UNAVAILABLE" } },
  });
  expect((await resolveImageModel()).aspects).toContain("16:9");
  await expect(resolveAgentModel("engine/unknown")).rejects.toThrow();
  expect(
    assistantPublicText("GPT语音、openai/gpt-6.1-sol、OpenRouter和DeepSeek"),
  ).not.toMatch(/gpt|openai|openrouter|deepseek/i);
});
