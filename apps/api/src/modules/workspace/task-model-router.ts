import {
  subscriptionFeatures,
  type AiFeatureId,
} from "../../../../../packages/contracts/src/ai-management.js";
import {
  AUTO_CHAT_MODEL_ID,
  scoreModelForTaskTier,
  TASK_COMPLEXITY_LABELS,
  type TaskComplexityTier,
} from "../../../../../packages/contracts/src/task-model-routing.js";
import { featureModelRef } from "../../ai-model-routing.js";
import { isProviderCoolingDown } from "../../ai-quota-cooldown.js";
import {
  agentModelCandidates,
  isAiHubMixModel,
  resolveAgentModel,
  resolveChatModel,
  SUBSCRIPTION_PRIMARY_MODEL,
  type AgentInternalModel,
} from "./agent-models.js";
import { safeConnectedModelRefs } from "./model-fallback.js";

export interface TieredModelResolution {
  model: AgentInternalModel;
  tier: TaskComplexityTier;
  tierLabel: string;
  autoRouted: boolean;
  notice: string;
}

const providerKeyOf = (m: AgentInternalModel) =>
  m.provider === "relay" ? `relay:${m.stationId || ""}` : m.provider || "openrouter";

/** 判断模型引用是否为自动性价比分级或个人订阅主通道模式（未指定、"auto" 或 "subscription/auto"）。 */
export function isAutoModelRef(ref?: string | null): boolean {
  const normalized = (ref || "").trim().toLowerCase();
  return (
    !normalized ||
    normalized === AUTO_CHAT_MODEL_ID ||
    normalized === "subscription/auto"
  );
}

/**
 * 全站统一按任务难易度路由最优模型：
 * - 用户或后台显式锁定特定型号（非空且非 "auto"）时，尊重该手动选择（并按 allowAiHubMix 校验权限）；
 * - 未指定或选择自动模式时：归属个人订阅主通道的 12 项功能直接走 Codex / Antigravity 自由路由；
 *   其余自动候选池严格排除 AiHubMix，绝不隐式自动路由至 AiHubMix。
 */
export async function resolveTieredModel(options: {
  tier: TaskComplexityTier;
  explicitModelRef?: string | null;
  feature?: AiFeatureId;
  needsVision?: boolean;
  needsTools?: boolean;
  needsStructured?: boolean;
  allowAiHubMix?: boolean;
  /** 仅当管理员显式配置的固定槽位也允许按难易度自动优化时置为 false（默认按 explicitModelRef 控制）。 */
  respectFeaturePin?: boolean;
}): Promise<TieredModelResolution> {
  const tierLabel = TASK_COMPLEXITY_LABELS[options.tier];

  // 1. 用户显式指定了具体型号 → 直接沿用既有解析与权限校验，绝不擅自降档
  if (!isAutoModelRef(options.explicitModelRef)) {
    const resolved =
      options.feature && options.feature !== "assistant_chat"
        ? {
            model: await resolveAgentModel(
              options.explicitModelRef || undefined,
              options.feature,
            ),
            notice: "",
          }
        : await resolveChatModel(
            options.explicitModelRef || undefined,
            {
              vision: options.needsVision,
            },
            { allowAiHubMix: options.allowAiHubMix },
          );
    return {
      model: resolved.model,
      tier: options.tier,
      tierLabel,
      autoRouted: false,
      notice: resolved.notice,
    };
  }

  // 2. 若超级管理员在「AI 模型管理」为当前功能显式绑定了具体模型，尊重后台手动绑定
  const respectPin = options.respectFeaturePin !== false;
  const bindingRef =
    respectPin && options.feature
      ? await featureModelRef(options.feature)
      : undefined;
  if (bindingRef) {
    const resolved = await resolveAgentModel(
      bindingRef,
      options.feature || "assistant_chat",
    );
    return {
      model: resolved,
      tier: options.tier,
      tierLabel,
      autoRouted: false,
      notice: "",
    };
  }

  // 3. 归属个人订阅主通道的功能一律走本机订阅池智能自由路由，绝不自动路由至 AiHubMix
  if (options.feature && subscriptionFeatures.includes(options.feature)) {
    return {
      model: SUBSCRIPTION_PRIMARY_MODEL,
      tier: options.tier,
      tierLabel,
      autoRouted: true,
      notice: "",
    };
  }

  // 4. 非订阅功能的自动选型池严格排除 AiHubMix 模型
  const data = await agentModelCandidates();
  const pool = data.models.filter((m) => !isAiHubMixModel(m));
  if (!pool.length) {
    const fallback = await resolveAgentModel(
      undefined,
      options.feature || "assistant_chat",
    );
    return {
      model: fallback,
      tier: options.tier,
      tierLabel,
      autoRouted: false,
      notice: "",
    };
  }

  const connected = await safeConnectedModelRefs(pool);
  const meetsCaps = (m: AgentInternalModel) =>
    (!options.needsVision || m.vision) &&
    (!options.needsTools || m.parameters.includes("tools")) &&
    (!options.needsStructured || m.structured);

  // 优先已接通且未冷却的非 AiHubMix 模型
  const connectedEligible = pool.filter(
    (m) => meetsCaps(m) && (!connected.size || connected.has(m.id)),
  );
  const healthy = connectedEligible.filter(
    (m) => !isProviderCoolingDown(providerKeyOf(m)),
  );
  const candidates = healthy.length
    ? healthy
    : connectedEligible.length
      ? connectedEligible
      : pool.filter(meetsCaps);

  if (candidates.length) {
    const ranked = [...candidates].sort((a, b) => {
      const vDiff =
        Number(Boolean(b.chatVerifiedAt)) - Number(Boolean(a.chatVerifiedAt));
      if (vDiff !== 0) return vDiff;
      const scoreDiff =
        scoreModelForTaskTier(
          a.actual,
          options.tier,
          Boolean(options.needsVision),
        ) -
        scoreModelForTaskTier(
          b.actual,
          options.tier,
          Boolean(options.needsVision),
        );
      if (scoreDiff !== 0) return scoreDiff;
      return a.id.localeCompare(b.id);
    });
    return {
      model: ranked[0],
      tier: options.tier,
      tierLabel,
      autoRouted: true,
      notice: "",
    };
  }

  // 5. 兜底回退到既定槽位解析（非 AiHubMix）
  const fallback =
    options.feature && options.feature !== "assistant_chat"
      ? {
          model: await resolveAgentModel(undefined, options.feature),
          notice: "",
        }
      : await resolveChatModel(
          undefined,
          { vision: options.needsVision },
          { allowAiHubMix: options.allowAiHubMix },
        );
  return {
    model: fallback.model,
    tier: options.tier,
    tierLabel,
    autoRouted: false,
    notice: fallback.notice,
  };
}
