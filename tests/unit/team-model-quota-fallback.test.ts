import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  clearProviderQuotaCooldown,
  markProviderQuotaExhausted,
} from "../../apps/api/src/ai-quota-cooldown.js";

const routeDecision = vi.hoisted(() => vi.fn(async () => null));
vi.mock("../../apps/api/src/modules/workspace/decision-router.js", () => ({
  decideTeamModelRouting: routeDecision,
}));

const mockModels = vi.hoisted(() => [
  {
    id: "runware:google-gemini-4-argon",
    name: "Gemini 4 Argon (Runware)",
    displayName: "Gemini 4 Argon",
    actual: "google-gemini-4-argon",
    provider: "runware",
    vision: true,
    pdf: true,
    structured: true,
    parameters: ["tools", "reasoning"],
    reasoningEffort: "low",
  },
  {
    id: "runware:google-gemini-4-carbon",
    name: "Gemini 4 Carbon (Runware)",
    displayName: "Gemini 4 Carbon",
    actual: "google-gemini-4-carbon",
    provider: "runware",
    vision: true,
    pdf: true,
    structured: true,
    parameters: ["tools", "reasoning"],
    reasoningEffort: "low",
  },
  {
    id: "openrouter:google/gemini-2.5-pro",
    name: "Gemini 2.5 Pro",
    displayName: "Gemini 2.5 Pro",
    actual: "google/gemini-2.5-pro",
    provider: "openrouter",
    vision: true,
    pdf: true,
    structured: true,
    parameters: ["tools", "reasoning"],
    reasoningEffort: "low",
  },
]);
const catalogOverride = vi.hoisted(() => ({
  models: null as any[] | null,
  shieldedIds: new Set<string>(),
}));

vi.mock("../../apps/api/src/modules/workspace/agent-models.js", () => ({
  agentModelCandidates: vi.fn(async () => {
    const models = catalogOverride.models ?? mockModels;
    return {
      models,
      imageModels: [],
      defaultModel: models[0]?.id || "",
    };
  }),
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
  safeConnectedModelRefs: vi.fn(
    async (models: any[]) => new Set(models.map((m) => m.id)),
  ),
}));

vi.mock("../../apps/api/src/ai-model-routing.js", () => ({
  featureModelRef: vi.fn(async () => undefined),
}));

vi.mock("../../apps/api/src/modules/workspace/smart-models.js", () => ({
  smartRankTeamModels: vi.fn(async (models: any[]) => ({
    ranked: models,
    shieldedIds: new Set(catalogOverride.shieldedIds),
    reasons: new Map<string, string>(),
  })),
  smartRankImageModels: vi.fn(async (models: any[]) => models),
}));

import {
  fallbackTeamModelCrossProvider,
  resolveTeamModel,
} from "../../apps/api/src/modules/workspace/team-models.js";

describe("team model cross-provider quota fallback", () => {
  beforeEach(() => {
    clearProviderQuotaCooldown();
    catalogOverride.models = null;
    catalogOverride.shieldedIds = new Set();
  });

  afterEach(() => {
    clearProviderQuotaCooldown();
    catalogOverride.models = null;
    catalogOverride.shieldedIds = new Set();
  });

  it("avoids a paid single-tier decision and uses Sol only for eligible automatic goal steps", async () => {
    const relay = (name: string) => ({
      ...mockModels[0], id: "relay/st/" + name, provider: "relay", stationId: "st",
      aiHubMix: true, actual: name, pdf: false, name,
    });
    const astra = relay("gpt-6.2-astra"), sol = relay("gpt-6.2-sol");
    catalogOverride.models = [astra, sol];
    const opts = { promptText: "拆分周表", routineGoal: true, structured: true };
    expect(await resolveTeamModel(opts)).toMatchObject({ id: sol.id, selectionReason: expect.stringContaining("同站") });
    expect(routeDecision).not.toHaveBeenCalled();
    expect((await resolveTeamModel({...opts, taskModel: astra.id})).id).toBe(astra.id);
    expect((await resolveTeamModel({...opts, policy: {mode:"fixed", modelIds:[astra.id]}})).id).toBe(astra.id);
    expect((await resolveTeamModel({...opts, difficulty:"complex"})).id).toBe(astra.id);
    expect((await resolveTeamModel({...opts, vision:true})).id).toBe(astra.id);
    catalogOverride.shieldedIds.add(sol.id);
    expect((await resolveTeamModel(opts)).id).toBe(astra.id);
    catalogOverride.shieldedIds.clear();
    catalogOverride.models = [astra, {...sol, stationId:"other"}];
    expect((await resolveTeamModel(opts)).id).toBe(astra.id);
    catalogOverride.models = [astra, sol, mockModels[0]];
    await resolveTeamModel(opts);
    expect(routeDecision).toHaveBeenCalledTimes(1);

    // 验证 gpt-6.3-astra 同样走同站 gpt-6.2-sol 优先护栏
    routeDecision.mockClear();
    const astra63 = relay("gpt-6.3-astra");
    catalogOverride.models = [astra63, sol];
    expect(await resolveTeamModel(opts)).toMatchObject({
      id: sol.id,
      selectionReason: expect.stringContaining("同站"),
    });
    expect(routeDecision).not.toHaveBeenCalled();

    // 验证现行 4 款聊天模型（含 standard 档 gemini-helium）跨档触发动态决策路由
    routeDecision.mockClear();
    const neon = relay("gemini-4-neon");
    const helium = relay("gemini-helium");
    catalogOverride.models = [astra63, sol, neon, helium];
    await resolveTeamModel(opts);
    expect(routeDecision).toHaveBeenCalledTimes(1);
  });

  it("skips same-provider models when runware is exhausted and switches to a healthy provider", async () => {
    markProviderQuotaExhausted("runware", "HTTP 400 Insufficient credits");
    const fallback = await fallbackTeamModelCrossProvider(
      mockModels[0] as any,
      {
        policy: {
          mode: "candidates",
          modelIds: [
            "runware:google-gemini-4-argon",
            "runware:google-gemini-4-carbon",
          ],
        },
        vision: true,
        structured: true,
      },
      ["runware:google-gemini-4-argon"],
      ["runware"],
    );
    expect(fallback?.provider).toBe("openrouter");
    expect(fallback?.id).toBe("openrouter:google/gemini-2.5-pro");
  });

  it("avoids cooling-down providers during initial model resolution", async () => {
    markProviderQuotaExhausted("runware", "HTTP 400 Insufficient credits");
    const resolved = await resolveTeamModel({
      difficulty: "complex",
      orchestrator: true,
      vision: true,
      structured: true,
    });
    expect(resolved.provider).toBe("openrouter");
    expect(resolved.id).toBe("openrouter:google/gemini-2.5-pro");
  });

  it("falls back to another healthy model on the same relay station when a single model fails 403", async () => {
    const aihubmixModels = [
      {
        id: "relay/st-aihubmix/gpt-6.2-astra",
        name: "GPT-6.2 Astra · AiHubMix",
        displayName: "GPT-6.2 Astra · AiHubMix",
        actual: "gpt-6.2-astra",
        provider: "relay",
        stationId: "st-aihubmix",
        vision: true,
        pdf: false,
        structured: true,
        parameters: ["tools", "structured_outputs"],
      },
      {
        id: "relay/st-aihubmix/claude-fable-5-2",
        name: "Claude Fable 5.2 · AiHubMix",
        displayName: "Claude Fable 5.2 · AiHubMix",
        actual: "claude-fable-5-2",
        provider: "relay",
        stationId: "st-aihubmix",
        vision: true,
        pdf: false,
        structured: true,
        parameters: ["tools", "structured_outputs"],
      },
      {
        id: "relay/st-aihubmix/gpt-6.2-sol",
        name: "GPT-6.2 Sol · AiHubMix",
        displayName: "GPT-6.2 Sol · AiHubMix",
        actual: "gpt-6.2-sol",
        provider: "relay",
        stationId: "st-aihubmix",
        vision: true,
        pdf: false,
        structured: true,
        parameters: ["tools", "structured_outputs"],
      },
    ];
    catalogOverride.models = aihubmixModels;
    const fallback = await fallbackTeamModelCrossProvider(
      aihubmixModels[0] as any,
      {
        orchestrator: true,
        difficulty: "complex",
        structured: true,
      },
      ["relay/st-aihubmix/gpt-6.2-astra"],
      [],
    );
    expect(fallback?.provider).toBe("relay");
    expect(fallback?.id).toBe("relay/st-aihubmix/gpt-6.2-sol");
  });

  it("skips a smart-shielded primary model in employee fallback policy and picks the next healthy backup", async () => {
    const aihubmixModels = [
      {
        id: "relay/st-aihubmix/gpt-6.2-astra",
        name: "GPT-6.2 Astra · AiHubMix",
        displayName: "GPT-6.2 Astra · AiHubMix",
        actual: "gpt-6.2-astra",
        provider: "relay",
        stationId: "st-aihubmix",
        vision: true,
        pdf: false,
        structured: true,
        parameters: ["tools", "structured_outputs"],
      },
      {
        id: "relay/st-aihubmix/claude-sonnet-5-5",
        name: "Claude Sonnet 5.5 · AiHubMix",
        displayName: "Claude Sonnet 5.5 · AiHubMix",
        actual: "claude-sonnet-5-5",
        provider: "relay",
        stationId: "st-aihubmix",
        vision: true,
        pdf: false,
        structured: true,
        parameters: ["tools", "structured_outputs"],
      },
      {
        id: "relay/st-aihubmix/gemini-4-argon",
        name: "Gemini 4 Argon · AiHubMix",
        displayName: "Gemini 4 Argon · AiHubMix",
        actual: "gemini-4-argon",
        provider: "relay",
        stationId: "st-aihubmix",
        vision: true,
        pdf: false,
        structured: true,
        parameters: ["tools", "structured_outputs"],
      },
    ];
    catalogOverride.models = aihubmixModels;
    catalogOverride.shieldedIds = new Set(["relay/st-aihubmix/gpt-6.2-astra"]);

    const resolved = await resolveTeamModel({
      policy: {
        mode: "fallback",
        modelIds: [
          "relay/st-aihubmix/gpt-6.2-astra",
          "relay/st-aihubmix/claude-sonnet-5-5",
          "relay/st-aihubmix/gemini-4-argon",
        ],
      },
      structured: true,
    });
    expect(resolved.id).toBe("relay/st-aihubmix/claude-sonnet-5-5");
  });
});
