import { fail } from "../../core.js";
import { featureModelRef } from "../../ai-model-routing.js";
import type { TeamDifficulty } from "../../../../../packages/contracts/src/assistant-team.js";
import type { EmployeeModelPolicy } from "../../../../../packages/contracts/src/assistant-employees.js";
import {
  agentModelCandidates,
  isAiHubMixModel,
  SUBSCRIPTION_PRIMARY_MODEL,
  type AgentInternalModel,
} from "./agent-models.js";
import {
  firstEligibleConnected,
  modelFallbackNotice,
  publicModelLabel,
  safeConnectedModelRefs,
} from "./model-fallback.js";
import { stripModelChannelLabel } from "../../../../../packages/contracts/src/assistant-model-picker.js";
import {
  smartRankImageModels,
  smartRankTeamModels,
} from "./smart-models.js";
import { decideTeamModelRouting } from "./decision-router.js";
import { isProviderCoolingDown } from "../../ai-quota-cooldown.js";
import { evaluateFrontierChatModel } from "../../../../../packages/contracts/src/frontier-chat-models.js";

export type TeamModelTier = "fast" | "standard" | "strong";

/** 提取模型所属供应商渠道标识，用于冷却检测与跨渠道回退。 */
export function teamModelProviderKey(model: AgentInternalModel): string {
  return model.provider === "relay"
    ? `relay:${model.stationId || ""}`
    : model.provider || "openrouter";
}

/** Explicit endpoint modes are not interchangeable with synchronous Chat calls. */
function supportsSynchronousTeamChat(model: AgentInternalModel): boolean {
  return (
    model.provider !== "bailian" &&
    (model.provider !== "agentai" ||
      (model.structured && model.parameters.includes("tools"))) &&
    (model.provider !== "relay" ||
      (model.structured && model.parameters.includes("tools"))) &&
    (model.provider !== "runware" ||
      (model.structured && model.parameters.includes("tools"))) &&
    !/(?:^|:)(?:batch|async|asynchronous)(?=:|$)/i.test(model.actual)
  );
}

/** A routing policy for the available configured catalog, not a global ranking. */
export function teamModelTier(model: AgentInternalModel): TeamModelTier {
  if (
    model.reasoningEffort === "none" ||
    /(?:flash|mini|nano|haiku|lite|small|argon|turbo)(?:[-/:.@]|$)/i.test(
      model.actual,
    )
  )
    return "fast";
  if (
    /(?:gpt-6|gpt-5|opus|(?:^|[-/:])pro(?:[-/.:]|$)|qwen[^/]*max|deepseek-v[4-9])/i.test(
      model.actual,
    ) ||
    evaluateFrontierChatModel({
      modelId: model.actual,
      name: model.displayName || model.name,
      vision: model.vision,
      tools: model.parameters.includes("tools"),
      structured: model.structured,
    }).tier === "flagship"
  )
    return "strong";
  return "standard";
}

async function connectedTeamModels(models: AgentInternalModel[]) {
  return safeConnectedModelRefs(models.filter(supportsSynchronousTeamChat));
}

export async function readTeamModelCatalog(options?: {
  showChannel?: boolean;
  includeAiHubMix?: boolean;
}) {
  const showChannel = options?.showChannel ?? true;
  const includeAiHubMix = options?.includeAiHubMix ?? showChannel;
  const catalog = await agentModelCandidates();
  return {
    models: catalog.models
      .filter(
        (model) =>
          supportsSynchronousTeamChat(model) &&
          (includeAiHubMix || !isAiHubMixModel(model)),
      )
      .map((model) => ({
      id: model.id,
      name: showChannel
        ? model.name
        : stripModelChannelLabel(model.name, model.stationName),
      model: model.actual,
      tier: teamModelTier(model),
      vision: model.vision,
      pdf: model.pdf,
      structured: model.structured,
      parameters: model.parameters,
    })),
    imageModels: catalog.imageModels.map((model) => ({
      id: model.id,
      name: showChannel ? model.name : stripModelChannelLabel(model.name),
      model: model.actual,
      reference: model.reference,
      aspects: model.aspects,
      resolutions: model.resolutions,
      maxImages: model.maxImages,
    })),
    defaultModel: catalog.defaultModel,
    notice: showChannel
      ? "员工按任务难度、输入类型与岗位配置选择工作模型。小序按需求复杂度选择规划档位，常规单篇写作可免规划。AgentAI 员工型号须通过工具和结构化输出验证。执行详情记录实际型号和共享连接的访问错误回退情况。"
      : "员工按任务难度、输入类型与岗位配置选择工作模型。小序按需求复杂度选择规划档位，常规单篇写作可免规划。执行详情记录实际型号和回退情况。",
  };
}

// An explicit planning difficulty takes precedence over the historical role default.
function strongPlanner(options: { orchestrator?: boolean; difficulty?: TeamDifficulty }) {
  return options.orchestrator && (!options.difficulty || options.difficulty === "complex");
}

export async function resolveTeamModel(options: {
  policy?: EmployeeModelPolicy;
  taskModel?: string;
  profileModel?: string;
  difficulty?: TeamDifficulty;
  orchestrator?: boolean;
  vision?: boolean;
  pdf?: boolean;
  structured?: boolean;
  /** 可选任务提示摘要：自动路由且未固定默认型号时交由 gemini-decision-2 动态决策性价比/质量/效率档位。 */
  promptText?: string;
  /** First-pass routine goal work only, never a fixed or explicitly ordered choice. */
  routineGoal?: boolean;
}) {
  const catalog = await agentModelCandidates();
  const managed = await featureModelRef("assistant_employee");
  const policy = options.policy;
  const restricted = policy && policy.mode !== "auto";
  const fixed = restricted
    ? policy.mode === "fixed"
      ? policy.modelIds[0]
      : undefined
    : options.taskModel || options.profileModel || managed;
  // 默认未显式绑定工作模型且未限制候选时，统一走本机个人订阅主通道（Codex / Antigravity 智能自由路由），绝不自动路由 AiHubMix。
  if (!fixed && !restricted) {
    const tier: TeamModelTier =
      strongPlanner(options) || options.difficulty === "complex"
        ? "strong"
        : options.difficulty === "simple"
          ? "fast"
          : "standard";
    return {
      ...SUBSCRIPTION_PRIMARY_MODEL,
      tier,
      selectionReason: "个人订阅主通道 · 按任务难度与额度智能自由路由",
    };
  }
  const matches = (model: AgentInternalModel) =>
    supportsSynchronousTeamChat(model) &&
    (!restricted || policy.modelIds.includes(model.id)) &&
    model.parameters.includes("tools") &&
    (!options.vision || model.vision) &&
    (!options.pdf || model.pdf) &&
    (!options.structured || model.structured);
  const connected = await connectedTeamModels(catalog.models);
  const connectedMatch = (excluded: string[] = []) =>
    firstEligibleConnected(
      catalog.models,
      connected,
      (model) =>
        matches(model) &&
        model.provider !== "agentai" &&
        !isAiHubMixModel(model),
      excluded,
    );
  if (fixed) {
    const model = catalog.models.find((item) => item.id === fixed);
    if (!model)
      fail(
        "TEAM_MODEL_UNAVAILABLE",
        "指定的员工模型当前不可用，请更新模型选择后重新发起任务",
        409,
      );
    if (!supportsSynchronousTeamChat(model))
      fail(
        "TEAM_MODEL_CAPABILITY",
        "员工需要支持同步对话和工具调用的工作模型，请检查所选型号",
        409,
      );
    if (!matches(model))
      fail(
        "TEAM_MODEL_CAPABILITY",
        "指定模型不支持本步骤需要的输入或结构化输出能力；未切换到其他模型",
        409,
      );
    if (
      (model.provider === "agentai" ||
        model.provider === "relay" ||
        model.provider === "runware") &&
      !connected.has(model.id)
    )
      fail(
        "TEAM_MODEL_UNAVAILABLE",
        "所选外部中转型号尚未通过当前连接的调用验证；未切换其他连接",
        409,
      );
    if (policy?.mode === "fixed" || !connected.size || connected.has(model.id)) {
      if (
        policy?.mode !== "fixed" &&
        !options.taskModel &&
        isProviderCoolingDown(teamModelProviderKey(model))
      ) {
        const healthyMatch = firstEligibleConnected(
          catalog.models,
          connected,
          (candidate) =>
            matches(candidate) &&
            candidate.provider !== "agentai" &&
            !isAiHubMixModel(candidate) &&
            !isProviderCoolingDown(teamModelProviderKey(candidate)),
          [model.id],
        );
        if (healthyMatch) {
          return {
            ...healthyMatch,
            tier: teamModelTier(healthyMatch),
            selectionReason: modelFallbackNotice(
              publicModelLabel(healthyMatch),
              "原模型渠道冷却中，已自动切换健康渠道",
            ),
          };
        }
      }
      return {
        ...model,
        explicitManualSelection: true,
        tier: teamModelTier(model),
        selectionReason: options.taskModel
          ? "本次任务指定模型"
          : options.profileModel
            ? "成员固定模型"
            : "AI 模型管理默认值",
      };
    }
    const fallback = connectedMatch([model.id]);
    if (fallback)
      return {
        ...fallback,
        tier: teamModelTier(fallback),
        selectionReason: modelFallbackNotice(
          publicModelLabel(fallback),
          options.taskModel
            ? "本次任务指定模型未接通"
            : options.profileModel
              ? "成员固定模型未接通"
              : "AI 模型管理默认值未接通或最近一次调用未成功",
        ),
      };
    fail(
      "TEAM_MODEL_UNAVAILABLE",
      "此步骤缺少已接通且兼容的员工模型，请在 AI 模型管理中核对工作模型及连接",
      409,
    );
  }
  let available = catalog.models
    .filter(
      (model) =>
        matches(model) &&
        (connected.has(model.id) ||
          (!connected.size &&
            model.provider !== "agentai" &&
            model.provider !== "relay" &&
            model.provider !== "runware")),
    );
  const healthyAvailable = available.filter(
    (model) => !isProviderCoolingDown(teamModelProviderKey(model)),
  );
  if (healthyAvailable.length) {
    available = healthyAvailable;
  }
  const decision =
    !restricted && options.promptText && new Set(available.map(teamModelTier)).size > 1
      ? await decideTeamModelRouting({
          promptText: options.promptText,
          vision: options.vision,
          pdf: options.pdf,
          orchestrator: strongPlanner(options),
        })
      : null;
  const desired: TeamModelTier = decision
    ? decision.desiredTier
    : strongPlanner(options)
      ? "strong"
      : options.difficulty === "simple"
        ? "fast"
        : options.difficulty === "complex"
          ? "strong"
          : "standard";
  const priorities: TeamModelTier[] =
    desired === "fast"
      ? ["fast", "standard", "strong"]
      : desired === "strong"
        ? ["strong", "standard", "fast"]
        : ["standard", "strong", "fast"];
  available.sort((left, right) =>
    priorities.indexOf(teamModelTier(left)) - priorities.indexOf(teamModelTier(right)),
  );
  let economyReason: string | undefined;
  let smartReason: string | undefined;
  if (restricted && policy.mode === "fallback") {
    // Only catalog availability/capability can select a backup before submission.
    // Provider timeouts and uncertain media submissions never trigger a retry.
    const smart =
      available.length > 1
        ? await smartRankTeamModels(available, {
            orchestrator: strongPlanner(options),
            difficulty: options.difficulty,
          })
        : undefined;
    const isShielded = (m: AgentInternalModel) =>
      Boolean(
        smart &&
          (smart.shieldedIds.has(m.id) || smart.shieldedIds.has(m.actual)),
      );
    available.sort(
      (a, b) =>
        Number(isShielded(a)) - Number(isShielded(b)) ||
        policy.modelIds.indexOf(a.id) - policy.modelIds.indexOf(b.id),
    );
  } else if (!restricted && available.length) {
    const smart = await smartRankTeamModels(available, {
      orchestrator: strongPlanner(options),
      difficulty: options.difficulty,
    });
    const unshielded = smart.ranked.filter(
      (m) => !smart.shieldedIds.has(m.id) && !smart.shieldedIds.has(m.actual),
    );
    const pool = unshielded.length ? unshielded : smart.ranked;
    const rankIndex = new Map(smart.ranked.map((m, i) => [m.id, i]));
    const expensiveFlagship = (m: AgentInternalModel) =>
      desired === "strong" ? 0 : /(?:opus|fable)/i.test(m.actual) ? 1 : 0;
    available = [...pool].sort(
      (left, right) =>
        priorities.indexOf(teamModelTier(left)) -
          priorities.indexOf(teamModelTier(right)) ||
        expensiveFlagship(left) - expensiveFlagship(right) ||
        (rankIndex.get(left.id) ?? 0) - (rankIndex.get(right.id) ?? 0),
    );
    const top = available[0];
    if (
      options.routineGoal &&
      options.difficulty === "simple" &&
      desired !== "strong" &&
      top?.aiHubMix &&
      decision?.deliveryPriority !== "quality_first" &&
      !decision?.needsVision &&
      !options.orchestrator &&
      !options.vision &&
      !options.pdf &&
      top?.provider === "relay" &&
      top.stationId &&
      (top.actual === "gpt-6.2-astra" || top.actual === "gpt-6.3-astra")
    ) {
      // Only reorder the already verified, eligible pool. Do not widen access or change channels.
      const sol = available.find(m => m.provider === "relay" && m.stationId === top.stationId &&
        m.actual === "gpt-6.2-sol" && teamModelTier(m) === teamModelTier(top) &&
        !smart.shieldedIds.has(m.id) && !smart.shieldedIds.has(m.actual) &&
        !isProviderCoolingDown(teamModelProviderKey(m)));
      if (sol) {
        available = [sol, ...available.filter(m => m.id !== sol.id)];
        economyReason = "目标常规文字或文档步骤，优先同站已验证的 GPT-6.2 Sol";
      }
    }
    if (available[0]) {
      smartReason = smart.reasons.get(available[0].id);
    }
  }
  const preferred = available[0];
  // A "flash" model can expose both a normal reasoning profile and an explicit
  // quick profile. For simple work, prefer that configured profile of the same
  // actual model; never invent unsupported reasoning options or change providers.
  const model =
    desired === "fast" && preferred
      ? available.find(
          (candidate) =>
            candidate.provider === preferred.provider &&
            candidate.actual === preferred.actual &&
            candidate.reasoningEffort === "none",
        ) || preferred
      : preferred;
  // 若员工配置了 candidates/fallback 候选列表但当前均未接通（非 fixed、非 PDF），
  // 自动平滑回退至本机个人订阅主通道（绝不自动切至 AiHubMix），避免任务链被失效候选列表卡死。
  if (!model && restricted && policy.mode !== "fixed" && !options.pdf) {
    const fallbackTier: TeamModelTier =
      strongPlanner(options) || options.difficulty === "complex"
        ? "strong"
        : options.difficulty === "simple"
          ? "fast"
          : "standard";
    return {
      ...SUBSCRIPTION_PRIMARY_MODEL,
      tier: fallbackTier,
      selectionReason:
        "员工原候选模型当前不可用，已自动回退至个人订阅主通道按难易度匹配模型",
    };
  }
  if (!model)
    fail(
      "TEAM_MODEL_UNAVAILABLE",
      connected.size
        ? "请在员工配置中选择满足本步骤能力要求的工作模型"
        : "当前缺少可用于此步骤的员工模型，请在 AI 模型管理中核对连接",
      409,
    );
  const tier = teamModelTier(model);
  return {
    ...model,
    tier,
    selectionReason: economyReason ?? (restricted
      ? `员工${policy.mode === "fallback" ? "主备顺序" : "限定候选"}：${model.name}`
      : decision
        ? `${decision.reason}${tier === desired ? "" : `（当前${desired}候选不可用，自动回落至${tier}）`}`
        : tier === desired
          ? smartReason ||
            `按${options.orchestrator ? "主智能体" : "任务"}的${desired}能力偏好自动匹配${desired === "fast" && model.reasoningEffort === "none" ? "，使用同型号已配置的快速模式" : ""}`
          : `当前${desired}候选不可用，自动选择满足输入能力的${tier}候选`),
  };
}

export async function resolveTeamImageModel(options: {
  policy?: EmployeeModelPolicy;
  taskImageModel?: string;
  profileImageModel?: string;
  reference?: boolean;
  aspectRatio?: string;
}) {
  const { imageModels } = await agentModelCandidates();
  const policy = options.policy;
  const restricted = policy && policy.mode !== "auto";
  const fixed = restricted
    ? policy.mode === "fixed"
      ? policy.modelIds[0]
      : undefined
    : options.taskImageModel || options.profileImageModel;
  const rawCandidates = restricted
    ? policy.modelIds.flatMap((id) => imageModels.filter((m) => m.id === id))
    : imageModels;
  const candidates =
    !fixed && !restricted
      ? await smartRankImageModels(rawCandidates)
      : rawCandidates;
  const model = fixed
    ? imageModels.find((item) => item.id === fixed)
    : candidates.find(
        (item) =>
          (!options.reference || item.reference) &&
          (!options.aspectRatio || item.aspects.includes(options.aspectRatio)),
      );
  if (!model)
    fail(
      "TEAM_IMAGE_MODEL_UNAVAILABLE",
      "图像模型当前不可用，请检查员工图像模型配置后重试",
      409,
    );
  if (
    (options.reference && !model.reference) ||
    (options.aspectRatio && !model.aspects.includes(options.aspectRatio))
  )
    fail(
      "TEAM_IMAGE_MODEL_CAPABILITY",
      "指定图像模型不支持本次参考图或画幅要求，未切换到其他模型",
      409,
    );
  return {
    ...model,
    selectionReason: fixed
      ? options.taskImageModel
        ? "本次任务指定图像模型"
        : "成员固定图像模型"
      : "按图像输入能力自动匹配",
  };
}

export async function fallbackTeamModel(
  current: AgentInternalModel,
  options: Parameters<typeof resolveTeamModel>[0],
  excluded: string[] = [current.id],
) {
  if (options.policy?.mode === "fixed" || current.provider === "agentai")
    return undefined;
  const catalog = await agentModelCandidates();
  const connected = await connectedTeamModels(catalog.models);
  const rawPool =
    options.policy && options.policy.mode !== "auto"
      ? options.policy.modelIds.flatMap((id) =>
          catalog.models.filter((m) => m.id === id),
        )
      : catalog.models;
  let ordered = rawPool.filter(
    (model) =>
      supportsSynchronousTeamChat(model) &&
      !isAiHubMixModel(model) &&
      model.provider === current.provider &&
      (current.provider !== "relay" ||
        !current.stationId ||
        model.stationId === current.stationId) &&
      model.parameters.includes("tools") &&
      (!options.vision || model.vision) &&
      (!options.pdf || model.pdf) &&
      (!options.structured || model.structured),
  );
  if (ordered.length > 1) {
    const smart = await smartRankTeamModels(ordered, {
      orchestrator: strongPlanner(options),
      difficulty: options.difficulty,
    });
    const isShielded = (m: AgentInternalModel) =>
      smart.shieldedIds.has(m.id) || smart.shieldedIds.has(m.actual);
    if (options.policy && options.policy.mode === "fallback") {
      ordered = [...ordered].sort(
        (a, b) =>
          Number(isShielded(a)) - Number(isShielded(b)) ||
          options.policy!.modelIds.indexOf(a.id) -
            options.policy!.modelIds.indexOf(b.id),
      );
    } else if (
      (!options.policy || options.policy.mode === "auto") &&
      (options.orchestrator || options.difficulty)
    ) {
      // 自动模式且明确任务档位时，优先选择同站未屏蔽的高健康度匹配档位模型
      const rankIndex = new Map(smart.ranked.map((m, i) => [m.id, i]));
      const desired: TeamModelTier = strongPlanner(options)
        ? "strong"
        : options.difficulty === "simple"
          ? "fast"
          : options.difficulty === "complex"
            ? "strong"
            : "standard";
      const priorities: TeamModelTier[] =
        desired === "fast"
          ? ["fast", "standard", "strong"]
          : desired === "strong"
            ? ["strong", "standard", "fast"]
            : ["standard", "strong", "fast"];
      const expensiveFlagship = (m: AgentInternalModel) =>
        /(?:opus|fable)/i.test(m.actual) ? 1 : 0;
      ordered = [...ordered].sort(
        (left, right) =>
          Number(isShielded(left)) - Number(isShielded(right)) ||
          priorities.indexOf(teamModelTier(left)) -
            priorities.indexOf(teamModelTier(right)) ||
          expensiveFlagship(left) - expensiveFlagship(right) ||
          (rankIndex.get(left.id) ?? 0) - (rankIndex.get(right.id) ?? 0),
      );
    } else {
      ordered = [...ordered].sort(
        (a, b) => Number(isShielded(a)) - Number(isShielded(b)),
      );
    }
  }
  const fallback = firstEligibleConnected(
    ordered,
    connected,
    () => true,
    excluded,
  );
  if (!fallback) return undefined;
  return {
    ...fallback,
    tier: teamModelTier(fallback),
    selectionReason: modelFallbackNotice(
      publicModelLabel(fallback),
      "原模型访问被拒绝或额度不足",
    ),
  };
}

/**
 * 跨渠道额度不足兜底：当同一渠道无可用模型或整条渠道报 402/额度耗尽时，
 * 在非 fixed 策略下允许切换到其他有额度的可用渠道（OpenRouter / AgentAI / Relay）。
 */
export async function fallbackTeamModelCrossProvider(
  current: AgentInternalModel,
  options: Parameters<typeof resolveTeamModel>[0],
  excluded: string[] = [current.id],
  exhaustedProviders: Iterable<string> = [],
) {
  const skipIds = new Set(excluded);
  const skipProviders = new Set(exhaustedProviders);
  const currentKey = teamModelProviderKey(current);

  if (!skipProviders.has(currentKey) && !isProviderCoolingDown(currentKey)) {
    const sameProvider = await fallbackTeamModel(current, options, excluded);
    if (sameProvider) return sameProvider;
  }
  if (options.policy?.mode === "fixed") return undefined;

  skipProviders.add(currentKey);

  const catalog = await agentModelCandidates();
  const connected = await connectedTeamModels(catalog.models);
  const pool =
    options.policy && options.policy.mode !== "auto"
      ? options.policy.modelIds.flatMap((id) =>
          catalog.models.filter((m) => m.id === id),
        )
      : catalog.models;

  const eligible = (model: AgentInternalModel) => {
    const key = teamModelProviderKey(model);
    if (isAiHubMixModel(model)) return false;
    if (skipIds.has(model.id) || skipProviders.has(key)) return false;
    if (isProviderCoolingDown(key)) return false;
    if (!supportsSynchronousTeamChat(model)) return false;
    if (!model.parameters.includes("tools")) return false;
    if (options.vision && !model.vision) return false;
    if (options.pdf && !model.pdf) return false;
    if (options.structured && !model.structured) return false;
    return true;
  };

  let candidates = pool.filter(eligible);
  if (!candidates.length && options.policy?.mode && options.policy.mode !== "auto") {
    candidates = catalog.models.filter(eligible);
  }
  const picked =
    firstEligibleConnected(candidates, connected, () => true, skipIds) ||
    candidates[0];
  if (!picked) return undefined;
  return {
    ...picked,
    tier: teamModelTier(picked),
    selectionReason: modelFallbackNotice(
      publicModelLabel(picked),
      "原渠道额度不足，已跨渠道自动切换",
    ),
  };
}
