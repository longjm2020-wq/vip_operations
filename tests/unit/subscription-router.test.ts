import { describe, expect, it } from "vitest";
import {
  createCooldownTimestamp,
  availableAgentRoutes,
  effectiveRemainingPercent,
  isUsableSubscriptionReply,
  pickTierEffort,
  planSubscriptionRoute,
  subscriptionCooldownKey,
  subscriptionQuotaGroupForModel,
  type SubscriptionRouteAccount,
} from "../../apps/web/src/subscription-router.js";
import type { SubscriptionModelOption } from "../../apps/web/src/subscription-preferences.js";

const codexModels: SubscriptionModelOption[] = [
  { id: "gpt-6-luna", label: "GPT-6 Luna", isDefault: false, defaultEffort: "low", efforts: ["low", "medium"] },
  { id: "gpt-6.2-sol", label: "GPT-6.2 Sol", isDefault: true, defaultEffort: "medium", efforts: ["low", "medium", "high"] },
  { id: "gpt-6.3-astra", label: "GPT-6.3 Astra", isDefault: false, defaultEffort: "high", efforts: ["medium", "high", "xhigh"] },
];

const antigravityModels: SubscriptionModelOption[] = [
  { id: "gemini-helium-low", label: "Gemini Helium Low", isDefault: false, defaultEffort: "low", efforts: ["low"] },
  { id: "gemini-4-neon-medium", label: "Gemini 4 Neon Medium", isDefault: true, defaultEffort: "medium", efforts: ["medium"] },
  { id: "gemini-4-neon-high", label: "Gemini 4 Neon High", isDefault: false, defaultEffort: "high", efforts: ["high"] },
  { id: "claude-sonnet-5-5-medium", label: "Claude Sonnet 5.5 Medium", isDefault: false, defaultEffort: "medium", efforts: ["medium"] },
  { id: "claude-opus-5-5-high", label: "Claude Opus 5.5 High", isDefault: false, defaultEffort: "high", efforts: ["high"] },
];

const baseAccounts: SubscriptionRouteAccount[] = [
  { profile: "ag-exhausted", engine: "antigravity", label: "AG-耗尽", status: "对话已验证", busy: false },
  { profile: "ag-full", engine: "antigravity", label: "AG-满额", status: "对话已验证", busy: false },
  { profile: "cx-low", engine: "codex", label: "CX-低额", status: "对话已验证", busy: false },
  { profile: "cx-high", engine: "codex", label: "CX-高额", status: "对话已验证", busy: false },
];

describe("subscription-router 自由路由策略", () => {
  it("双引擎各两路，满载排队，员工偏好不增加可用引擎", () => {
    const codex = { profile: "a", engine: "codex" as const, agent: true };
    const google = {
      profile: "b",
      engine: "antigravity" as const,
      agent: true,
    };
    const routes = [codex, google];
    expect(availableAgentRoutes(routes, [codex], true, true)[0]).toBe(google);
    expect(availableAgentRoutes(routes, [codex], true, true, "codex")[0]).toBe(
      codex,
    );
    expect(
      availableAgentRoutes(routes, [codex, codex], true, true, "codex"),
    ).toEqual([google]);
    expect(
      availableAgentRoutes(routes, [codex, codex, google, google], true, true),
    ).toEqual([]);
    expect(
      availableAgentRoutes([codex], [], true, true, "antigravity"),
    ).toEqual([codex]);
    expect(availableAgentRoutes(routes, [codex], false, true)).toEqual([]);
    expect(availableAgentRoutes(routes, [codex], true, false)).toEqual([
      google,
    ]);
    expect(
      availableAgentRoutes(routes, [{ ...codex, agent: false }], true, true),
    ).toEqual([google]);
  });

  it("识别模型所属额度窗口并准确提取最低余量", () => {
    expect(subscriptionQuotaGroupForModel("codex", "gpt-6.3-astra")).toBe("codex");
    expect(subscriptionQuotaGroupForModel("antigravity", "gemini-4-neon-high")).toBe("gemini");
    expect(subscriptionQuotaGroupForModel("antigravity", "claude-opus-5-5-high")).toBe("claude_gpt");

    const limits = [
      { group: "Gemini Models", window: "每周", remaining: 0.5, reset: null },
      { group: "Gemini Models", window: "5 小时", remaining: 99, reset: null },
      { group: "Claude and GPT models", window: "每周", remaining: 100, reset: null },
    ];
    expect(effectiveRemainingPercent("antigravity", "gemini-4-neon-high", limits)).toBe(0.5);
    expect(effectiveRemainingPercent("antigravity", "claude-opus-5-5-high", limits)).toBe(100);
  });

  it("优先调度高余量账号并跳过剩余 <= 2% 的耗尽模型组", () => {
    const plan = planSubscriptionRoute({
      accounts: baseAccounts,
      readyEngines: new Set(["codex", "antigravity"]),
      quotasByProfile: {
        "ag-exhausted": [
          { group: "Gemini Models", window: "每周", remaining: 0.8, reset: null },
          { group: "Claude and GPT models", window: "每周", remaining: 0, reset: null },
        ],
        "ag-full": [
          { group: "Gemini Models", window: "每周", remaining: 98, reset: null },
          { group: "Claude and GPT models", window: "每周", remaining: 95, reset: null },
        ],
        "cx-low": [{ group: "Codex", window: "每周", remaining: 8, reset: null }],
        "cx-high": [{ group: "Codex", window: "每周", remaining: 92, reset: null }],
      },
      modelsByProfile: {
        "ag-exhausted": antigravityModels,
        "ag-full": antigravityModels,
        "cx-low": codexModels,
        "cx-high": codexModels,
      },
      cooldownsByKey: {},
      tier: "standard",
      supportsModels: true,
    });

    expect(plan.length).toBe(3);
    expect(plan[0]?.profile).toBe("ag-full");
    expect(plan.some((item) => item.profile === "ag-exhausted")).toBe(false);
    expect(plan.some((item) => item.profile === "cx-high")).toBe(true);
  });

  it("Antigravity Gemini 耗尽但 Claude/GPT 满额时自动切换至同账号 Claude/GPT", () => {
    const plan = planSubscriptionRoute({
      accounts: [
        { profile: "ag-split", engine: "antigravity", label: "AG-双组", status: "对话已验证", busy: false },
      ],
      readyEngines: new Set(["antigravity"]),
      quotasByProfile: {
        "ag-split": [
          { group: "Gemini Models", window: "每周", remaining: 0.5, reset: null },
          { group: "Claude and GPT models", window: "每周", remaining: 100, reset: null },
        ],
      },
      modelsByProfile: {
        "ag-split": antigravityModels,
      },
      cooldownsByKey: {},
      tier: "complex",
      supportsModels: true,
    });

    expect(plan[0]?.model).toBe("claude-opus-5-5-high");
    expect(plan[0]?.remainingPercent).toBe(100);
  });

  it("按任务难易度匹配对应档位模型与推理强度", () => {
    const simplePlan = planSubscriptionRoute({
      accounts: [baseAccounts[3]!],
      readyEngines: new Set(["codex"]),
      quotasByProfile: { "cx-high": [{ group: "Codex", window: "每周", remaining: 90, reset: null }] },
      modelsByProfile: { "cx-high": codexModels },
      cooldownsByKey: {},
      tier: "simple",
      supportsModels: true,
    });
    expect(simplePlan[0]?.model).toBe("gpt-6-luna");
    expect(simplePlan[0]?.effort).toBe("low");

    const complexPlan = planSubscriptionRoute({
      accounts: [baseAccounts[3]!],
      readyEngines: new Set(["codex"]),
      quotasByProfile: { "cx-high": [{ group: "Codex", window: "每周", remaining: 90, reset: null }] },
      modelsByProfile: { "cx-high": codexModels },
      cooldownsByKey: {},
      tier: "complex",
      supportsModels: true,
    });
    expect(complexPlan[0]?.model).toBe("gpt-6.3-astra");
    expect(complexPlan[0]?.effort).toBe("high");
    expect(pickTierEffort("standard", ["low", "medium", "high"])).toBe("medium");
    expect(pickTierEffort("simple", ["none", "minimal", "low", "medium"])).toBe("none");
    expect(pickTierEffort("simple", ["minimal", "low", "medium"])).toBe("minimal");
  });

  it("识图与联网任务强制仅路由至有额度的 Codex 账号", () => {
    const visionPlan = planSubscriptionRoute({
      accounts: baseAccounts,
      readyEngines: new Set(["codex", "antigravity"]),
      quotasByProfile: {
        "ag-full": [{ group: "Gemini Models", window: "每周", remaining: 100, reset: null }],
        "cx-low": [{ group: "Codex", window: "每周", remaining: 10, reset: null }],
        "cx-high": [{ group: "Codex", window: "每周", remaining: 88, reset: null }],
      },
      modelsByProfile: {
        "ag-full": antigravityModels,
        "cx-low": codexModels,
        "cx-high": codexModels,
      },
      cooldownsByKey: {},
      tier: "standard",
      needsVision: true,
      supportsModels: true,
    });
    expect(visionPlan.every((item) => item.engine === "codex")).toBe(true);
    expect(visionPlan[0]?.profile).toBe("cx-high");

    const searchPlan = planSubscriptionRoute({
      accounts: baseAccounts,
      readyEngines: new Set(["codex", "antigravity"]),
      quotasByProfile: {
        "ag-full": [{ group: "Gemini Models", window: "每周", remaining: 100, reset: null }],
        "cx-high": [{ group: "Codex", window: "每周", remaining: 80, reset: null }],
      },
      modelsByProfile: {
        "ag-full": antigravityModels,
        "cx-high": codexModels,
      },
      cooldownsByKey: {},
      tier: "simple",
      needsSearch: true,
      supportsModels: true,
    });
    expect(searchPlan.every((item) => item.engine === "codex")).toBe(true);
  });

  it("antigravityVision / antigravitySearch 开启时，Antigravity 同权参与识图与联网自由路由", () => {
    const visionPlan = planSubscriptionRoute({
      accounts: baseAccounts,
      readyEngines: new Set(["codex", "antigravity"]),
      quotasByProfile: {
        "ag-full": [{ group: "Gemini Models", window: "每周", remaining: 100, reset: null }],
        "cx-high": [{ group: "Codex", window: "每周", remaining: 80, reset: null }],
      },
      modelsByProfile: {
        "ag-full": antigravityModels,
        "cx-high": codexModels,
      },
      cooldownsByKey: {},
      tier: "standard",
      needsVision: true,
      antigravityVision: true,
      allowVisionTextFallback: true,
      supportsModels: true,
      limit: 6,
    });
    expect(visionPlan[0]?.profile).toBe("ag-full");
    expect(visionPlan[0]?.engine).toBe("antigravity");
    expect(visionPlan[0]?.stripImages).toBeUndefined();

    const searchPlan = planSubscriptionRoute({
      accounts: baseAccounts,
      readyEngines: new Set(["codex", "antigravity"]),
      quotasByProfile: {
        "ag-full": [{ group: "Gemini Models", window: "每周", remaining: 99, reset: null }],
        "cx-high": [{ group: "Codex", window: "每周", remaining: 70, reset: null }],
      },
      modelsByProfile: {
        "ag-full": antigravityModels,
        "cx-high": codexModels,
      },
      cooldownsByKey: {},
      tier: "simple",
      needsSearch: true,
      antigravitySearch: true,
      supportsModels: true,
      limit: 6,
    });
    expect(searchPlan[0]?.profile).toBe("ag-full");
    expect(searchPlan[0]?.engine).toBe("antigravity");
    expect(searchPlan.some((item) => item.engine === "codex")).toBe(true);
  });

  it("跳过 120s 失败冷却期内的账号或模型组并顺位切下一个健康账号", () => {
    const now = 1_700_000_000_000;
    const plan = planSubscriptionRoute({
      accounts: [baseAccounts[2]!, baseAccounts[3]!],
      readyEngines: new Set(["codex"]),
      quotasByProfile: {
        "cx-low": [{ group: "Codex", window: "每周", remaining: 99, reset: null }],
        "cx-high": [{ group: "Codex", window: "每周", remaining: 75, reset: null }],
      },
      modelsByProfile: {
        "cx-low": codexModels,
        "cx-high": codexModels,
      },
      cooldownsByKey: {
        [subscriptionCooldownKey("cx-low", "codex")]: createCooldownTimestamp(now),
      },
      tier: "standard",
      supportsModels: true,
      now,
    });

    expect(plan[0]?.profile).toBe("cx-high");
  });

  it("6 账号按额度排序并自动剔除 <= 2% 耗尽账号", () => {
    const sixAccounts: SubscriptionRouteAccount[] = [
      { profile: "ag-1", engine: "antigravity", label: "AG1", status: "已登录", busy: false },
      { profile: "ag-2", engine: "antigravity", label: "AG2", status: "已登录", busy: false },
      { profile: "ag-3", engine: "antigravity", label: "AG3", status: "已登录", busy: false },
      { profile: "ag-4", engine: "antigravity", label: "AG4", status: "已登录", busy: false },
      { profile: "cx-1", engine: "codex", label: "CX1", status: "对话已验证", busy: false },
      { profile: "cx-2", engine: "codex", label: "CX2", status: "上次对话失败", busy: false },
    ];
    const plan = planSubscriptionRoute({
      accounts: sixAccounts,
      readyEngines: new Set(["codex", "antigravity"]),
      quotasByProfile: {
        "ag-1": [{ group: "Gemini Models", window: "每周", remaining: 1, reset: null }],
        "ag-2": [{ group: "Gemini Models", window: "每周", remaining: 95, reset: null }],
        "ag-3": [{ group: "Gemini Models", window: "每周", remaining: 60, reset: null }],
        "ag-4": [{ group: "Gemini Models", window: "每周", remaining: 88, reset: null }],
        "cx-1": [{ group: "Codex", window: "每周", remaining: 2, reset: null }],
        "cx-2": [{ group: "Codex", window: "每周", remaining: 70, reset: null }],
      },
      modelsByProfile: {
        "ag-1": antigravityModels,
        "ag-2": antigravityModels,
        "ag-3": antigravityModels,
        "ag-4": antigravityModels,
        "cx-1": codexModels,
        "cx-2": codexModels,
      },
      cooldownsByKey: {},
      tier: "simple",
      supportsModels: true,
      limit: 12,
    });

    expect(plan.some((item) => item.profile === "ag-1")).toBe(false);
    expect(plan.some((item) => item.profile === "cx-1")).toBe(false);
    expect(plan[0]?.profile).toBe("ag-2");
    expect(plan.length).toBeGreaterThanOrEqual(4);
  });

  it("allowVisionTextFallback 开启时：Codex 健康优先带图，Codex 耗尽/冷却自动降级至 Antigravity（联网绝不降级）", () => {
    const accounts: SubscriptionRouteAccount[] = [
      { profile: "ag-full", engine: "antigravity", label: "AG-满额", status: "已登录", busy: false },
      { profile: "cx-1", engine: "codex", label: "CX-1", status: "对话已验证", busy: false },
      { profile: "cx-2", engine: "codex", label: "CX-2", status: "已登录", busy: false },
    ];
    const healthyPlan = planSubscriptionRoute({
      accounts,
      readyEngines: new Set(["codex", "antigravity"]),
      quotasByProfile: {
        "ag-full": [{ group: "Gemini Models", window: "每周", remaining: 100, reset: null }],
        "cx-1": [{ group: "Codex", window: "每周", remaining: 80, reset: null }],
        "cx-2": [{ group: "Codex", window: "每周", remaining: 0, reset: null }],
      },
      modelsByProfile: {
        "ag-full": antigravityModels,
        "cx-1": codexModels,
        "cx-2": codexModels,
      },
      cooldownsByKey: {},
      tier: "simple",
      needsVision: true,
      allowVisionTextFallback: true,
      supportsModels: true,
      limit: 12,
    });
    expect(healthyPlan[0]?.profile).toBe("cx-1");
    expect(healthyPlan[0]?.stripImages).toBeUndefined();
    expect(healthyPlan.some((item) => item.profile === "ag-full" && item.stripImages === true)).toBe(true);
    expect(healthyPlan.some((item) => item.profile === "cx-2")).toBe(false);

    const now = 1_700_000_000_000;
    const degradedPlan = planSubscriptionRoute({
      accounts,
      readyEngines: new Set(["codex", "antigravity"]),
      quotasByProfile: {
        "ag-full": [{ group: "Gemini Models", window: "每周", remaining: 100, reset: null }],
        "cx-1": [{ group: "Codex", window: "每周", remaining: 80, reset: null }],
        "cx-2": [{ group: "Codex", window: "每周", remaining: 0, reset: null }],
      },
      modelsByProfile: {
        "ag-full": antigravityModels,
        "cx-1": codexModels,
        "cx-2": codexModels,
      },
      cooldownsByKey: {
        [subscriptionCooldownKey("cx-1", "codex")]: createCooldownTimestamp(now),
      },
      tier: "simple",
      needsVision: true,
      allowVisionTextFallback: true,
      supportsModels: true,
      now,
      limit: 12,
    });
    expect(degradedPlan[0]?.profile).toBe("ag-full");
    expect(degradedPlan[0]?.engine).toBe("antigravity");
    expect(degradedPlan[0]?.stripImages).toBe(true);

    // 联网任务即使开启 allowVisionTextFallback 也绝不降级至 Antigravity
    const searchPlan = planSubscriptionRoute({
      accounts,
      readyEngines: new Set(["codex", "antigravity"]),
      quotasByProfile: {
        "ag-full": [{ group: "Gemini Models", window: "每周", remaining: 100, reset: null }],
        "cx-1": [{ group: "Codex", window: "每周", remaining: 0, reset: null }],
        "cx-2": [{ group: "Codex", window: "每周", remaining: 0, reset: null }],
      },
      modelsByProfile: {
        "ag-full": antigravityModels,
        "cx-1": codexModels,
        "cx-2": codexModels,
      },
      cooldownsByKey: {},
      tier: "simple",
      needsVision: true,
      needsSearch: true,
      allowVisionTextFallback: true,
      supportsModels: true,
      limit: 12,
    });
    expect(searchPlan.every((item) => item.engine === "codex")).toBe(true);
  });

  it("isUsableSubscriptionReply 拦截非 JSON 与限流报错文本，放行说明文字包裹的合法 JSON", () => {
    expect(isUsableSubscriptionReply("", false)).toBe(false);
    expect(isUsableSubscriptionReply("   ", true)).toBe(false);
    expect(isUsableSubscriptionReply("You have hit your usage limit, please try later.", false)).toBe(false);
    expect(isUsableSubscriptionReply("本次回答未完成。请检查网络、登录和官方额度后重试", false)).toBe(false);
    expect(isUsableSubscriptionReply("纯文本回复，不是JSON", true)).toBe(false);
    expect(
      isUsableSubscriptionReply('生成如下：\n```json\n{"rows":[{"id":"1"}]}\n```', true),
    ).toBe(true);
    expect(isUsableSubscriptionReply('结果：[{"id":"1"}]', true)).toBe(true);
    expect(isUsableSubscriptionReply("正常中文对话回复，没有错误关键词。", false)).toBe(true);
  });

  it("availableAgentRoutes 保证正常识图候选永远排在 stripImages 剥图降级候选之前（防止负载倒挂）", () => {
    const codex1 = { profile: "cx-1", engine: "codex" as const, agent: true };
    const codex2: {
      profile: string;
      engine: "codex" | "antigravity";
      agent: boolean;
      stripImages?: boolean;
    } = { profile: "cx-2", engine: "codex", agent: true };
    const googleDegraded = {
      profile: "ag-1",
      engine: "antigravity" as const,
      agent: true,
      stripImages: true,
    };
    // Codex 上已有 1 个任务在跑（load = 1），Antigravity 空闲（load = 0）但被标记为 stripImages: true
    const ranked = availableAgentRoutes(
      [codex2, googleDegraded],
      [codex1],
      true,
      true,
    );
    expect(ranked[0]).toBe(codex2);
    expect(ranked[0]?.stripImages).toBeUndefined();
    expect(ranked[1]).toBe(googleDegraded);
  });

  it("allowVisionTextFallback 为 false（如商品标题强制识图）时，即使 Codex 耗尽也绝不返回 Antigravity 剥图候选", () => {
    const accounts: SubscriptionRouteAccount[] = [
      { profile: "ag-full", engine: "antigravity", label: "AG-满额", status: "对话已验证", busy: false },
      { profile: "cx-exhausted", engine: "codex", label: "CX-耗尽", status: "对话已验证", busy: false },
    ];
    const strictVisionPlan = planSubscriptionRoute({
      accounts,
      readyEngines: new Set(["codex", "antigravity"]),
      quotasByProfile: {
        "ag-full": [{ group: "Gemini Models", window: "每周", remaining: 100, reset: null }],
        "cx-exhausted": [{ group: "Codex", window: "每周", remaining: 0, reset: null }],
      },
      modelsByProfile: {
        "ag-full": antigravityModels,
        "cx-exhausted": codexModels,
      },
      cooldownsByKey: {},
      tier: "standard",
      needsVision: true,
      allowVisionTextFallback: false,
      supportsModels: true,
      limit: 12,
    });
    expect(strictVisionPlan.every((item) => item.engine === "codex" && !item.stripImages)).toBe(true);
    expect(strictVisionPlan.some((item) => item.profile === "ag-full")).toBe(false);
  });

  it("complex 复杂任务下，即使轻量账号 100% 余量而旗舰账号仅 30% 余量，仍稳选旗舰模型", () => {
    const lightOnlyAccount: SubscriptionRouteAccount = {
      profile: "ag-light",
      engine: "antigravity",
      label: "AG-轻量满额",
      status: "对话已验证",
      busy: false,
    };
    const flagshipAccount: SubscriptionRouteAccount = {
      profile: "cx-flagship",
      engine: "codex",
      label: "CX-旗舰30%",
      status: "对话已验证",
      busy: false,
    };
    const plan = planSubscriptionRoute({
      accounts: [lightOnlyAccount, flagshipAccount],
      readyEngines: new Set(["codex", "antigravity"]),
      quotasByProfile: {
        "ag-light": [{ group: "Gemini Models", window: "每周", remaining: 100, reset: null }],
        "cx-flagship": [{ group: "Codex", window: "每周", remaining: 30, reset: null }],
      },
      modelsByProfile: {
        "ag-light": [
          { id: "gemini-helium-low", label: "Gemini Helium Low", isDefault: true, defaultEffort: "low", efforts: ["low"] },
        ],
        "cx-flagship": codexModels,
      },
      cooldownsByKey: {},
      tier: "complex",
      supportsModels: true,
    });
    expect(plan[0]?.profile).toBe("cx-flagship");
    expect(plan[0]?.model).toBe("gpt-6.3-astra");
  });

  it("standard 常规任务下，主力不可用时平滑上探旗舰而非落入轻量", () => {
    const lightAccount: SubscriptionRouteAccount = {
      profile: "ag-light",
      engine: "antigravity",
      label: "AG-轻量",
      status: "对话已验证",
      busy: false,
    };
    const flagshipAccount: SubscriptionRouteAccount = {
      profile: "cx-flagship",
      engine: "codex",
      label: "CX-旗舰",
      status: "对话已验证",
      busy: false,
    };
    const plan = planSubscriptionRoute({
      accounts: [lightAccount, flagshipAccount],
      readyEngines: new Set(["codex", "antigravity"]),
      quotasByProfile: {
        "ag-light": [{ group: "Gemini Models", window: "每周", remaining: 100, reset: null }],
        "cx-flagship": [{ group: "Codex", window: "每周", remaining: 80, reset: null }],
      },
      modelsByProfile: {
        "ag-light": [
          { id: "gemini-helium-low", label: "Gemini Helium Low", isDefault: true, defaultEffort: "low", efforts: ["low"] },
        ],
        "cx-flagship": [
          { id: "gpt-6.3-astra", label: "GPT-6.3 Astra", isDefault: true, defaultEffort: "high", efforts: ["medium", "high", "xhigh"] },
        ],
      },
      cooldownsByKey: {},
      tier: "standard",
      supportsModels: true,
    });
    expect(plan[0]?.profile).toBe("cx-flagship");
    expect(plan[0]?.model).toBe("gpt-6.3-astra");
  });

  it("pickTierEffort 保护高难与常规任务的思考深度不被过低 taskEffort 压低", () => {
    expect(pickTierEffort("complex", ["low", "medium", "high"], "low")).toBe("high");
    expect(pickTierEffort("complex", ["low", "medium", "high"], "none")).toBe("high");
    expect(pickTierEffort("standard", ["none", "minimal", "low", "medium", "high"], "minimal")).toBe("medium");
    expect(pickTierEffort("standard", ["none", "minimal", "low", "medium", "high"], "none")).toBe("medium");
    expect(pickTierEffort("simple", ["none", "minimal", "low", "medium"], "low")).toBe("low");
  });

  it("带图岗位任务（preferCodexForVision）在 Codex 健康时优先原生直传识图，不可用时回退 Antigravity", () => {
    const planWithCodex = planSubscriptionRoute({
      accounts: baseAccounts,
      readyEngines: new Set(["codex", "antigravity"]),
      quotasByProfile: {
        "ag-full": [{ group: "Gemini Models", window: "每周", remaining: 100, reset: null }],
        "cx-high": [{ group: "Codex", window: "每周", remaining: 60, reset: null }],
      },
      modelsByProfile: {
        "ag-full": antigravityModels,
        "cx-high": codexModels,
      },
      cooldownsByKey: {},
      tier: "simple",
      needsVision: true,
      antigravityVision: true,
      preferCodexForVision: true,
      supportsModels: true,
    });
    expect(planWithCodex[0]?.engine).toBe("codex");
    expect(planWithCodex[0]?.profile).toBe("cx-high");
    expect(planWithCodex.some((item) => item.engine === "antigravity")).toBe(true);

    const now = 1_700_000_000_000;
    const planFallback = planSubscriptionRoute({
      accounts: baseAccounts,
      readyEngines: new Set(["codex", "antigravity"]),
      quotasByProfile: {
        "ag-full": [{ group: "Gemini Models", window: "每周", remaining: 100, reset: null }],
        "cx-high": [{ group: "Codex", window: "每周", remaining: 0, reset: null }],
      },
      modelsByProfile: {
        "ag-full": antigravityModels,
        "cx-high": codexModels,
      },
      cooldownsByKey: {
        [subscriptionCooldownKey("cx-low", "codex")]: now + 60_000,
      },
      tier: "simple",
      needsVision: true,
      antigravityVision: true,
      preferCodexForVision: true,
      supportsModels: true,
      now,
    });
    expect(planFallback[0]?.engine).toBe("antigravity");
    expect(planFallback[0]?.profile).toBe("ag-full");
  });
});
