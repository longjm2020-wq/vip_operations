import type { AiFeatureId } from "../../../../../packages/contracts/src/ai-management.js";
import {
  AUTO_CHAT_MODEL_ID,
  scoreModelForTaskTier,
  TASK_COMPLEXITY_LABELS,
  type TaskComplexityTier,
} from "../../../../../packages/contracts/src/task-model-routing.js";
import { isProviderCoolingDown } from "../../ai-quota-cooldown.js";
import {
  agentModelCandidates,
  resolveAgentModel,
  resolveChatModel,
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

/** 判断模型引用是否为自动性价比分级模式（未指定或显式传 "auto"）。 */
export function isAutoModelRef(ref?: string | null): boolean {
  const normalized = (ref || "").trim().toLowerCase();
  return !normalized || normalized === AUTO_CHAT_MODEL_ID;
}

/**
 * 全站统一按任务难易度路由最优性价比模型：
 * - 用户显式锁定特定型号（非空且非 "auto"）时，100% 尊重用户选择；
 * - 未指定或选择「智能性价比（auto）」时，从已接通的健康模型池中按目标档位（simple / standard / complex）
 *   精确挑选成本最低且能力达标的最佳模型，避免简单任务误烧高价旗舰模型。
 */
export async function resolveTieredModel(options: {
  tier: TaskComplexityTier;
  explicitModelRef?: string | null;
  feature?: AiFeatureId;
  needsVision?: boolean;
  needsTools?: boolean;
  needsStructured?: boolean;
  /** 仅当管理员显式配置的固定槽位也允许按难易度自动优化时置为 false（默认按 explicitModelRef 控制）。 */
  respectFeaturePin?: boolean;
}): Promise<TieredModelResolution> {
  const tierLabel = TASK_COMPLEXITY_LABELS[options.tier];

  // 1. 用户显式指定了具体型号 → 直接沿用既有解析，绝不擅自降档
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
        : await resolveChatModel(options.explicitModelRef || undefined, {
            vision: options.needsVision,
          });
    return {
      model: resolved.model,
      tier: options.tier,
      tierLabel,
      autoRouted: false,
      notice: resolved.notice,
    };
  }

  // 2. 自动性价比路由：收集已接通且满足能力约束的健康模型池
  const data = await agentModelCandidates();
  const pool = data.models;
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

  // 优先已接通且未冷却的模型，无匹配时依次平滑放宽（冷却 → 能力满足），确保 0 可用性回退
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
      // 优先已通过对话验证的型号
      const vDiff = Number(Boolean(b.chatVerifiedAt)) - Number(Boolean(a.chatVerifiedAt));
      if (vDiff !== 0) return vDiff;
      const scoreDiff =
        scoreModelForTaskTier(a.actual, options.tier, Boolean(options.needsVision)) -
        scoreModelForTaskTier(b.actual, options.tier, Boolean(options.needsVision));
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

  // 3. 兜底回退到既定槽位解析
  const fallback =
    options.feature && options.feature !== "assistant_chat"
      ? {
          model: await resolveAgentModel(undefined, options.feature),
          notice: "",
        }
      : await resolveChatModel(undefined, { vision: options.needsVision });
  return {
    model: fallback.model,
    tier: options.tier,
    tierLabel,
    autoRouted: false,
    notice: fallback.notice,
  };
}
