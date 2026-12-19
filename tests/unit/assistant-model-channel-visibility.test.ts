import { describe, expect, it } from "vitest";
import {
  resolveAssistantModelPickerState,
  stripModelChannelLabel,
} from "../../packages/contracts/src/assistant-model-picker.js";
import { publicModelLabel } from "../../apps/api/src/modules/workspace/model-fallback.js";
import type { AgentCatalog } from "../../packages/contracts/src/assistant-agent.js";

describe("assistant model channel visibility", () => {
  it("strips known and custom channel prefixes and suffixes without damaging model names", () => {
    expect(stripModelChannelLabel("Gemini Helium · AiHubMix")).toBe(
      "Gemini Helium",
    );
    expect(stripModelChannelLabel("GPT-6.2 Sol · AiHubMix")).toBe(
      "GPT-6.2 Sol",
    );
    expect(
      stripModelChannelLabel("GPT-6.3 Astra · 自建一号中转", "自建一号中转"),
    ).toBe("GPT-6.3 Astra");
    expect(stripModelChannelLabel("AgentAI · GT Image 2.6 Sunb 高端版")).toBe(
      "GT Image 2.6 Sunb 高端版",
    );
    expect(stripModelChannelLabel("三宝影像工坊 · Seedance 2.0")).toBe(
      "Seedance 2.0",
    );
    expect(stripModelChannelLabel("Gemini 4 Neon")).toBe("Gemini 4 Neon");
    expect(stripModelChannelLabel("AiHubMix", "AiHubMix")).toBe("AiHubMix");
  });

  it("hides channel names from picker title and fallback notices when showChannel is false", () => {
    const catalog: AgentCatalog = {
      models: [
        {
          id: "relay/s1/gemini-helium",
          name: "Gemini Helium · AiHubMix",
          displayName: "Gemini Helium · AiHubMix",
          vision: true,
          pdf: false,
          structured: true,
          parameters: ["tools"],
        },
        {
          id: "relay/s1/gpt-6.2-sol",
          name: "GPT-6.2 Sol · AiHubMix",
          displayName: "GPT-6.2 Sol · AiHubMix",
          vision: true,
          pdf: false,
          structured: true,
          parameters: ["tools"],
        },
      ],
      imageModels: [],
      defaultModel: "relay/s1/gemini-helium",
      notice: "",
      fallbackNotice:
        "已自动切换到 Gemini Helium · AiHubMix（原默认模型未接通或最近一次调用未成功）",
    };

    const forUser = resolveAssistantModelPickerState({
      catalog,
      value: "relay/s1/gemini-helium",
      showChannel: false,
    });
    expect(forUser.title).toBe("Gemini Helium");
    expect(forUser.hint).toBe(
      "已自动切换到 Gemini Helium（原默认模型未接通或最近一次调用未成功）",
    );

    const forAdmin = resolveAssistantModelPickerState({
      catalog,
      value: "relay/s1/gemini-helium",
      showChannel: true,
    });
    expect(forAdmin.title).toBe("Gemini Helium · AiHubMix");
    expect(forAdmin.hint).toContain("AiHubMix");

    const missingAgentAiForUser = resolveAssistantModelPickerState({
      catalog,
      value: "agentai/gpt-6.2-sol",
      showChannel: false,
    });
    expect(missingAgentAiForUser.title).toBe("所选模型不可用");
    expect(missingAgentAiForUser.hint).not.toContain("AgentAI");
  });

  it("applies showChannel flag in publicModelLabel while keeping default compatible", () => {
    const model = {
      name: "GPT-6.3 Astra · 企业专线",
      displayName: "GPT-6.3 Astra · 企业专线",
      stationName: "企业专线",
    };
    expect(publicModelLabel(model)).toBe("GPT-6.3 Astra · 企业专线");
    expect(publicModelLabel(model, { showChannel: false })).toBe(
      "GPT-6.3 Astra",
    );
  });
});
