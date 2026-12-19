import { describe, expect, it } from "vitest";
import {
  availableEffortsForModel,
  buildEffortSliderStops,
  formatSubscriptionPrefSummary,
  resolveEffortSliderState,
  resolveSubscriptionChatParams,
  sanitizeEffortForModel,
  type SubscriptionModelOption,
} from "../../apps/web/src/subscription-preferences.js";

const codexCatalog: SubscriptionModelOption[] = [
  {
    id: "gpt-6.3-astra",
    label: "GPT-6.3-Astra",
    defaultEffort: "low",
    isDefault: true,
    efforts: ["low", "medium", "high", "xhigh", "max"],
  },
  {
    id: "gpt-6-luna",
    label: "GPT-6-Luna",
    defaultEffort: "medium",
    isDefault: false,
    efforts: ["low", "medium", "high"],
  },
];

const agyCatalog: SubscriptionModelOption[] = [
  {
    id: "gemini-4-neon",
    label: "Gemini Neon",
    defaultEffort: "medium",
    isDefault: false,
    efforts: ["low", "medium", "high", "xhigh"],
    variants: {
      low: "gemini-4-neon-low",
      medium: "gemini-4-neon-medium",
      high: "gemini-4-neon-high",
      xhigh: "gemini-4-neon-xhigh",
    },
  },
  {
    id: "gemini-pro-orchestrator-neon",
    label: "Orchestrator (Neon)",
    defaultEffort: "",
    isDefault: false,
    efforts: [],
    variants: {},
  },
];

describe("subscription-preferences", () => {
  it("按引擎与模型动态返回可用推理档位并在旧桌面端收敛到基础档位", () => {
    expect(
      availableEffortsForModel("codex", "gpt-6-luna", codexCatalog, true),
    ).toEqual(["low", "medium", "high"]);
    expect(
      availableEffortsForModel("codex", "gpt-6.3-astra", codexCatalog, true),
    ).toEqual(["low", "medium", "high", "xhigh", "max"]);
    expect(
      availableEffortsForModel(
        "antigravity",
        "gemini-pro-orchestrator-neon",
        agyCatalog,
        true,
      ),
    ).toEqual([]);
    expect(
      availableEffortsForModel("codex", "gpt-6.3-astra", codexCatalog, false),
    ).toEqual(["low", "medium", "high"]);
  });

  it("切换模型后自动收敛不兼容的推理强度", () => {
    expect(sanitizeEffortForModel("xhigh", ["low", "medium", "high"])).toBe(
      "auto",
    );
    expect(sanitizeEffortForModel("high", ["low", "medium", "high"])).toBe(
      "high",
    );
    expect(sanitizeEffortForModel("high", [])).toBe("");
    expect(sanitizeEffortForModel("", ["low", "medium", "high"])).toBe("");
  });

  it("旧桌面端严格不返回 model 并将扩展档位安全降级", () => {
    expect(
      resolveSubscriptionChatParams({
        engine: "codex",
        pref: { model: "gpt-6.3-astra", effort: "xhigh" },
        taskEffort: "low",
        supportsModels: false,
        catalog: codexCatalog,
      }),
    ).toEqual({ model: "", effort: "high" });
    expect(
      resolveSubscriptionChatParams({
        engine: "antigravity",
        pref: { model: "gemini-4-neon", effort: "none" },
        taskEffort: "",
        supportsModels: false,
        catalog: agyCatalog,
      }),
    ).toEqual({ model: "", effort: "low" });
  });

  it("Codex 独立透传 model 与 effort，并遵循官方默认与自动强度策略", () => {
    expect(
      resolveSubscriptionChatParams({
        engine: "codex",
        pref: { model: "gpt-6.3-astra", effort: "xhigh" },
        taskEffort: "low",
        supportsModels: true,
        catalog: codexCatalog,
      }),
    ).toEqual({ model: "gpt-6.3-astra", effort: "xhigh" });
    expect(
      resolveSubscriptionChatParams({
        engine: "codex",
        pref: { model: "gpt-6.3-astra", effort: "" },
        taskEffort: "high",
        supportsModels: true,
        catalog: codexCatalog,
      }),
    ).toEqual({ model: "gpt-6.3-astra", effort: "" });
    expect(
      resolveSubscriptionChatParams({
        engine: "codex",
        pref: { model: "gpt-6-luna", effort: "max" },
        taskEffort: "",
        supportsModels: true,
        catalog: codexCatalog,
      }),
    ).toEqual({ model: "gpt-6-luna", effort: "high" });
  });

  it("Antigravity 变体模型映射精确 ID 且不重复传 effort，无变体模型保持空 effort", () => {
    expect(
      resolveSubscriptionChatParams({
        engine: "antigravity",
        pref: { model: "gemini-4-neon", effort: "xhigh" },
        taskEffort: "low",
        supportsModels: true,
        catalog: agyCatalog,
      }),
    ).toEqual({ model: "gemini-4-neon-xhigh", effort: "" });
    expect(
      resolveSubscriptionChatParams({
        engine: "antigravity",
        pref: { model: "gemini-4-neon", effort: "auto" },
        taskEffort: "high",
        supportsModels: true,
        catalog: agyCatalog,
      }),
    ).toEqual({ model: "gemini-4-neon-high", effort: "" });
    expect(
      resolveSubscriptionChatParams({
        engine: "antigravity",
        pref: {
          model: "gemini-4-neon",
          effort: "low",
          variants: agyCatalog[0].variants,
        },
        taskEffort: "",
        supportsModels: true,
      }),
    ).toEqual({ model: "gemini-4-neon-low", effort: "" });
    expect(
      resolveSubscriptionChatParams({
        engine: "antigravity",
        pref: { model: "gemini-pro-orchestrator-neon", effort: "high" },
        taskEffort: "low",
        supportsModels: true,
        catalog: agyCatalog,
      }),
    ).toEqual({ model: "gemini-pro-orchestrator-neon", effort: "" });
  });

  it("生成简洁可读的偏好摘要文案", () => {
    expect(formatSubscriptionPrefSummary()).toBe("官方默认 · 自动强度");
    expect(
      formatSubscriptionPrefSummary({
        model: "gemini-4-neon",
        modelLabel: "Gemini Neon",
        effort: "high",
      }),
    ).toBe("Gemini Neon · 高");
    expect(
      formatSubscriptionPrefSummary({
        model: "gpt-6.3-astra",
        modelLabel: "GPT-6.3-Astra",
        effort: "auto",
      }),
    ).toBe("GPT-6.3-Astra · 自动强度");
  });

  it("正确生成分段滑块档位并解析索引、短文案与内置禁用态", () => {
    expect(
      buildEffortSliderStops(["low", "medium", "high", "xhigh", "max"]),
    ).toEqual(["auto", "low", "medium", "high", "xhigh", "max"]);
    expect(buildEffortSliderStops([])).toEqual([]);

    expect(
      resolveEffortSliderState({
        effort: "auto",
        allowedEfforts: ["low", "medium", "high", "xhigh"],
      }),
    ).toEqual({
      stops: ["auto", "low", "medium", "high", "xhigh"],
      index: 0,
      label: "自动",
      disabled: false,
      isPeak: false,
    });

    expect(
      resolveEffortSliderState({
        effort: "high",
        allowedEfforts: ["low", "medium", "high", "xhigh", "max"],
      }),
    ).toEqual({
      stops: ["auto", "low", "medium", "high", "xhigh", "max"],
      index: 3,
      label: "高",
      disabled: false,
      isPeak: false,
    });

    expect(
      resolveEffortSliderState({
        effort: "max",
        allowedEfforts: ["low", "medium", "high", "xhigh", "max"],
      }),
    ).toEqual({
      stops: ["auto", "low", "medium", "high", "xhigh", "max"],
      index: 5,
      label: "极致",
      disabled: false,
      isPeak: true,
    });

    expect(
      resolveEffortSliderState({
        effort: "",
        allowedEfforts: ["low", "medium", "high"],
        defaultEffort: "medium",
      }),
    ).toEqual({
      stops: ["auto", "low", "medium", "high"],
      index: 2,
      label: "默认",
      disabled: false,
      isPeak: false,
    });

    expect(
      resolveEffortSliderState({
        effort: "high",
        allowedEfforts: [],
      }),
    ).toEqual({
      stops: [],
      index: 0,
      label: "内置",
      disabled: true,
      isPeak: false,
    });

    // 旧版桌面端仅允许基础三档，对应 4 个滑块刻度
    expect(
      buildEffortSliderStops(
        availableEffortsForModel("codex", "gpt-6.3-astra", codexCatalog, false),
      ),
    ).toEqual(["auto", "low", "medium", "high"]);
  });
});
