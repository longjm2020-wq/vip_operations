import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  clearProviderQuotaCooldown,
  markProviderQuotaExhausted,
} from "../../apps/api/src/ai-quota-cooldown.js";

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

vi.mock("../../apps/api/src/modules/workspace/agent-models.js", () => ({
  agentModelCandidates: vi.fn(async () => ({
    models: mockModels,
    imageModels: [],
    defaultModel: mockModels[0].id,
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
    shieldedIds: new Set<string>(),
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
  });

  afterEach(() => {
    clearProviderQuotaCooldown();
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
});
