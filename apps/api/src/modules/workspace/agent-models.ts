import { createHash } from "node:crypto";
import type {
  AgentCatalog,
  AgentModel,
} from "../../../../../packages/contracts/src/assistant-agent.js";
import { matchRunwareAllowedModel } from "../../../../../packages/contracts/src/runware.js";
import type { Row } from "../../../../../packages/database/src/index.js";
import { matchesModelOrOmitted } from "../../ai-chat-response.js";
import { fail } from "../../core.js";
import { featureModelRef } from "../../ai-model-routing.js";
import { readAssistantModelPickerConfig } from "../../assistant-model-picker-store.js";
import {
  aiFeatures,
  subscriptionFeatures,
  type AiFeatureId,
} from "../../../../../packages/contracts/src/ai-management.js";
import {
  AUTO_CHAT_MODEL_ID,
  scoreModelForTaskTier,
  type TaskComplexityTier,
} from "../../../../../packages/contracts/src/task-model-routing.js";
import { stripModelChannelLabel } from "../../../../../packages/contracts/src/assistant-model-picker.js";
import {
  firstEligibleConnected,
  modelFallbackNotice,
  publicModelLabel,
  safeConnectedModelRefs,
} from "./model-fallback.js";
import { isProviderCoolingDown } from "../../ai-quota-cooldown.js";
import { readAgentAiConnection } from "./agentai-connection.js";
import { relayModelCandidates } from "./smart-models.js";
// @ts-expect-error 复用 AgentAI 图片模型默认列表（ESM 模块）
import { AGENTAI_IMAGES } from "../../../../../packages/aigc-engine/vendor/cloud/agentai-media.mjs";

export const modelRef = (id: string) =>
  "engine/" + createHash("sha256").update(id).digest("hex").slice(0, 24);
export type AgentInternalModel = AgentModel & {
  actual: string;
  provider?: "subscription" | "bailian" | "agentai" | "relay" | "runware";
  stationId?: string;
  stationName?: string;
  aiHubMix?: boolean;
  /** 仅超级管理员手动绑定或本次请求显式指定时置为 true；自动路由严禁选用 AiHubMix。 */
  explicitManualSelection?: boolean;
  chatVerifiedAt?: string | null;
  reasoningEffort?: "none" | "low" | "medium" | "high";
};

/** 全站默认的本机个人订阅主通道模型占位符（跨 Codex / Antigravity 智能自由路由）。 */
export const SUBSCRIPTION_PRIMARY_MODEL: AgentInternalModel = {
  id: "subscription/auto",
  actual: "subscription-auto",
  provider: "subscription",
  name: "个人订阅主通道 · Codex / Antigravity",
  displayName: "个人订阅主通道 · Codex / Antigravity",
  vision: true,
  pdf: false,
  structured: true,
  parameters: ["tools", "structured_outputs", "response_format"],
};

/** 判断模型是否属于 AiHubMix 渠道（禁止自动路由，仅超级管理员手动选择可用）。 */
export function isAiHubMixModel(
  model?: Pick<AgentInternalModel, "provider" | "aiHubMix" | "stationName" | "id"> | null,
): boolean {
  if (!model) return false;
  if (model.aiHubMix === true) return true;
  if (typeof model.stationName === "string" && /^aihubmix$/i.test(model.stationName.trim())) {
    return true;
  }
  return false;
}

/** 判断模型是否为个人订阅主通道占位模型。 */
export function isSubscriptionPrimaryModel(
  model?: Pick<AgentInternalModel, "provider" | "id"> | null,
): boolean {
  return Boolean(
    model &&
      (model.provider === "subscription" || model.id === SUBSCRIPTION_PRIMARY_MODEL.id),
  );
}
type Model = AgentInternalModel;
export type AgentInternalImageModel = AgentCatalog["imageModels"][number] & {
  actual: string;
  aspects: string[];
  resolutions: string[];
  maxImages: number;
};
type ImageModel = AgentInternalImageModel;

const defaultImageAspects = ["1:1", "16:9", "9:16", "4:3", "3:4"];
const defaultImageResolutions = ["1K", "2K", "4K"];

function agentaiImageCandidates(agentaiRow?: Row): ImageModel[] {
  const rawCatalog =
    agentaiRow?.catalog_at && Array.isArray(agentaiRow.model_catalog)
      ? (agentaiRow.model_catalog as Row[])
      : [];
  const catalogImages = rawCatalog
    .filter(
      (m) =>
        m?.type === "image" &&
        m.available !== false &&
        typeof m.model === "string",
    )
    .map(
      (m): ImageModel => ({
        id: `agentai/${m.model}`,
        actual: String(m.model),
        name: String(m.name || m.model),
        reference: true,
        aspects:
          Array.isArray(m.aspects) && m.aspects.length
            ? (m.aspects as string[])
            : defaultImageAspects,
        resolutions:
          Array.isArray(m.resolutions) && m.resolutions.length
            ? (m.resolutions as string[])
            : defaultImageResolutions,
        maxImages:
          typeof m.maxImages === "number" && m.maxImages > 0
            ? Math.min(16, m.maxImages)
            : 8,
      }),
    );
  if (catalogImages.length) return catalogImages;
  return (
    AGENTAI_IMAGES as Array<{
      model: string;
      label: string;
      aspects?: string[];
      maxImages?: number;
    }>
  ).map(
    (m): ImageModel => ({
      id: `agentai/${m.model}`,
      actual: m.model,
      name: m.label,
      reference: true,
      aspects: m.aspects?.length ? m.aspects : defaultImageAspects,
      resolutions: defaultImageResolutions,
      maxImages: m.maxImages || 8,
    }),
  );
}

export function matchesAgentModel(model: Model, returnedModel: unknown) {
  return matchesModelOrOmitted(model.actual, returnedModel, model.provider);
}

function findPoolModel(pool: Model[], ref?: string): Model | undefined {
  if (!ref) return undefined;
  const direct = pool.find((m) => m.id === ref || m.actual === ref);
  if (direct) return direct;
  if (ref.startsWith("runware/")) {
    const spec = matchRunwareAllowedModel(ref.slice("runware/".length));
    if (spec) {
      return pool.find(
        (m) =>
          m.provider === "runware" &&
          matchRunwareAllowedModel(m.actual)?.key === spec.key,
      );
    }
  }
  return undefined;
}

export async function publicAgentCatalog(options?: {
  showChannel?: boolean;
  includeAiHubMix?: boolean;
}): Promise<AgentCatalog> {
  const showChannel = options?.showChannel ?? true;
  const includeAiHubMix = options?.includeAiHubMix ?? showChannel;
  const [data, pickerConfig, chatBinding] = await Promise.all([
    agentModelCandidates(),
    readAssistantModelPickerConfig(),
    featureModelRef("assistant_chat"),
  ]);
  const connected = await safeConnectedModelRefs(data.models);
  const connectedModels = data.models.filter(
    (model) =>
      connected.has(model.id) && (includeAiHubMix || !isAiHubMixModel(model)),
  );
  let models = connectedModels;
  if (pickerConfig.configured) {
    const picked: Model[] = [];
    const seen = new Set<string>();
    for (const ref of pickerConfig.allowedModels) {
      const matched = findPoolModel(connectedModels, ref);
      if (matched && !seen.has(matched.id)) {
        seen.add(matched.id);
        picked.push(matched);
      }
    }
    models = picked;
  }
  const configured = chatBinding || "";
  const matchedConfigured = configured ? findPoolModel(models, configured) : undefined;
  const defaultModel = configured
    ? matchedConfigured?.id ||
      (includeAiHubMix ? configured : AUTO_CHAT_MODEL_ID)
    : AUTO_CHAT_MODEL_ID;
  const switched =
    Boolean(configured) &&
    !pickerConfig.configured &&
    !matchedConfigured &&
    models.length > 0 &&
    defaultModel !== configured;
  const fallback = switched
    ? firstEligibleConnected(models, connected, (model) => model.vision === true) ||
      models[0]
    : undefined;
  return {
    models: models.map(
      ({
        actual: _actual,
        provider: _provider,
        stationId: _stationId,
        stationName,
        aiHubMix: _aiHubMix,
        explicitManualSelection: _explicitManualSelection,
        reasoningEffort: _reasoningEffort,
        ...m
      }) =>
        showChannel
          ? (_aiHubMix ? { ...m, aiHubMix: true } : m)
          : {
              ...m,
              name: stripModelChannelLabel(m.name, stationName),
              ...(m.displayName
                ? {
                    displayName: stripModelChannelLabel(
                      m.displayName,
                      stationName,
                    ),
                  }
                : {}),
            },
    ),
    imageModels: data.imageModels.map(
      ({
        actual: _actual,
        aspects: _aspects,
        resolutions: _resolutions,
        maxImages: _maxImages,
        ...m
      }) =>
        showChannel
          ? m
          : {
              ...m,
              name: stripModelChannelLabel(m.name),
            },
    ),
    defaultModel,
    ...(pickerConfig.configured ? { pickerConfigured: true } : {}),
    notice: !configured
      ? showChannel
        ? "默认使用本机个人订阅主通道（Codex / Antigravity 智能自由路由）；AiHubMix 仅限超级管理员手动选择，不参与自动路由。"
        : "默认使用本机个人订阅主通道（Codex / Antigravity 智能自由路由）。"
      : models.length
        ? pickerConfig.configured
          ? "当前对话模型列表由超级管理员配置，仅显示已接通模型。"
          : "仅显示当前连接已验证的聊天模型，图片能力按型号标明。"
        : pickerConfig.configured
          ? "超级管理员配置的可选模型当前均未接通，请联系超级管理员在 AI 模型管理中调整。"
          : showChannel
            ? "当前仅可使用本机个人订阅主通道；AiHubMix 仅限超级管理员手动指定。"
            : "当前默认使用本机个人订阅主通道。",
    ...(switched && fallback
      ? {
          fallbackNotice: modelFallbackNotice(
            publicModelLabel(fallback, { showChannel }),
            "原默认模型未接通或最近一次调用未成功",
          ),
        }
      : {}),
  };
}

export async function resolveChatModel(
  ref?: string,
  needs: { vision?: boolean; pdf?: boolean } = {},
  options?: { allowAiHubMix?: boolean },
) {
  const explicitRef =
    ref && ref.trim().toLowerCase() !== AUTO_CHAT_MODEL_ID ? ref : undefined;
  const bindingRef = explicitRef ? undefined : await featureModelRef("assistant_chat");
  const requested = explicitRef || bindingRef;
  if (!requested) {
    return { model: SUBSCRIPTION_PRIMARY_MODEL, notice: "" };
  }
  if (requested.startsWith("bailian/")) {
    fail(
      "BAILIAN_CHAT_DISABLED",
      "阿里云百炼聊天模型已停用，请在模型管理中改选个人订阅主通道或手动指定模型",
      409,
    );
  }
  if (requested.startsWith("agentai/")) {
    fail(
      "AGENTAI_CHAT_DISABLED",
      "AgentAI 聊天模型已移除，请在模型管理中改选个人订阅主通道或手动指定模型",
      409,
    );
  }
  if (requested.startsWith("runware/")) {
    fail(
      "RUNWARE_DISABLED",
      "Runware 渠道模型已移除，请在模型管理中改选个人订阅主通道或手动指定模型",
      409,
    );
  }
  const pool = (await agentModelCandidates()).models;
  const preferred = findPoolModel(pool, requested);
  // 只有超级管理员显式手动选择（allowAiHubMix: true）或管理员在后台绑定了具体功能槽位（bindingRef）才允许使用 AiHubMix。
  if (explicitRef && isAiHubMixModel(preferred) && options?.allowAiHubMix !== true) {
    fail(
      "AIHUBMIX_SUPER_ADMIN_ONLY",
      "AiHubMix 模型仅限超级管理员手动选择使用，不能自动路由或由普通账号调用",
      403,
    );
  }
  const connected = await safeConnectedModelRefs(pool);
  const eligible = (model: Model) =>
    (!needs.vision || model.vision) && (!needs.pdf || model.pdf);

  if (preferred && eligible(preferred) && connected.has(preferred.id)) {
    return {
      model: { ...preferred, explicitManualSelection: true },
      notice: "",
    };
  }

  // 回退候选池严格排除所有 AiHubMix 模型，杜绝隐式自动路由到 AiHubMix。
  const nonAiHubMixPool = pool.filter((model) => !isAiHubMixModel(model));
  const fallback = firstEligibleConnected(
    nonAiHubMixPool,
    connected,
    (model) => eligible(model),
    preferred ? [preferred.id] : [],
  );
  if (fallback) {
    return {
      model: fallback,
      notice: preferred
        ? modelFallbackNotice(
            publicModelLabel(fallback),
            connected.has(preferred.id)
              ? "原选型不满足本次输入能力"
              : "原默认或所选模型尚未验证或最近调用失败",
          )
        : "",
    };
  }

  if (requested.startsWith("relay/")) {
    if (!preferred || preferred.provider !== "relay")
      fail(
        "RELAY_MODEL_UNAVAILABLE",
        "此算力中转站型号已不在当前可用目录；未自动切换线路",
        409,
      );
    if (!preferred.chatVerifiedAt || !connected.has(preferred.id))
      fail(
        "RELAY_MODEL_UNVERIFIED",
        "此算力中转站型号尚未测速验证或最近调用失败，请在智选模型中测速验证；未自动切换线路",
        409,
      );
    if (!eligible(preferred))
      fail(
        "AI_MODEL_CAPABILITY",
        "此中转站型号不支持本次附件类型，请选择匹配型号",
        409,
      );
    return {
      model: { ...preferred, explicitManualSelection: true },
      notice: "",
    };
  }
  return { model: await resolveAgentModel(requested), notice: "" };
}

const modelProviderKey = (model: Pick<Model, "provider" | "stationId">) =>
  model.provider === "relay"
    ? `relay:${model.stationId || ""}`
    : model.provider || "runware";

/** 保留导出签名以兼容已有模块引用；已移除的 OpenRouter 缓存列表固定返回空数组 */
export function cachedOpenRouterChatModels(): AgentInternalModel[] {
  return [];
}

export async function fallbackChatModel(
  current: Model,
  needs: { vision?: boolean; pdf?: boolean } = {},
  excludedIds: Iterable<string> = [],
  exhaustedProviders: Iterable<string> = [],
) {
  const skipIds = new Set([current.id, ...excludedIds]);
  const skipProviders = new Set(exhaustedProviders);
  const currentProviderKey = modelProviderKey(current);
  const { collectAllChatCandidates } = await import("../../ai-quota-router.js");
  const candidates = await collectAllChatCandidates({
    needsVision: needs.vision,
    excludedModelIds: skipIds,
    exhaustedProviders: skipProviders,
    allowExplicitAiHubMix: false,
  });
  const eligible = candidates.filter((c) => {
    if (c.isAiHubMix) return false;
    if (isProviderCoolingDown(c.providerKey)) return false;
    if (needs.vision && !c.vision) return false;
    if (needs.pdf && !c.internalModel.pdf) return false;
    if (
      (c.provider === "agentai" || c.provider === "relay") &&
      !c.verified
    ) {
      return false;
    }
    return true;
  });
  eligible.sort((a, b) => {
    const aDiff = a.providerKey !== currentProviderKey ? 0 : 1;
    const bDiff = b.providerKey !== currentProviderKey ? 0 : 1;
    if (aDiff !== bDiff) return aDiff - bDiff;
    return Number(b.verified) - Number(a.verified);
  });
  const picked = eligible[0];
  return picked
    ? {
        model: picked.internalModel,
        notice: modelFallbackNotice(
          publicModelLabel(picked.internalModel),
          "原模型访问被拒绝或额度不足",
        ),
      }
    : undefined;
}

/** 查询当前活跃渠道（Runware + 算力中转站聊天 / AgentAI 图像）模型目录（零已移除渠道请求） */
export async function readOpenRouterModels(_options?: {
  forceRefresh?: boolean;
}) {
  const data = await agentModelCandidates();
  const chatModels = data.models;
  const connected = await safeConnectedModelRefs(chatModels);
  return {
    fetchedAt: new Date().toISOString(),
    chatModels: chatModels.map((m) => ({
      id: m.id,
      model: m.actual,
      name: m.displayName || m.name,
      roleLabel: m.name,
      vision: m.vision,
      pdf: m.pdf,
      structured: m.structured,
      connected: connected.has(m.id),
    })),
    imageModels: data.imageModels.map((m) => ({
      id: m.id,
      model: m.actual,
      name: m.name,
      reference: m.reference,
      aspects: m.aspects,
      resolutions: m.resolutions,
      maxImages: m.maxImages,
    })),
  };
}

/** Full routing metadata remains available to administrators for configuration. */
export async function agentModelCandidates() {
  const [relay, agentaiRow] = await Promise.all([
    relayModelCandidates().catch(() => []),
    readAgentAiConnection().catch(() => undefined),
  ]);
  const imageModels = agentaiImageCandidates(agentaiRow);
  const nonAiHubMixRelay = relay.filter((m) => !isAiHubMixModel(m));
  const verifiedRelayDefault =
    nonAiHubMixRelay.find(
      (m) => Boolean(m.chatVerifiedAt) && /gemini-helium/i.test(m.actual),
    ) ||
    nonAiHubMixRelay.find(
      (m) => Boolean(m.chatVerifiedAt) && /gpt-6\.2-sol/i.test(m.actual),
    ) ||
    nonAiHubMixRelay.find(
      (m) => Boolean(m.chatVerifiedAt) && /gemini-4-argon/i.test(m.actual),
    ) ||
    nonAiHubMixRelay.find(
      (m) => Boolean(m.chatVerifiedAt) && /gemini-3\.8-flash/i.test(m.actual),
    ) ||
    nonAiHubMixRelay.find(
      (m) => Boolean(m.chatVerifiedAt) && /gemini-4-neon/i.test(m.actual),
    ) ||
    nonAiHubMixRelay.find((m) => Boolean(m.chatVerifiedAt) && m.vision);
  return {
    models: [...relay] as Model[],
    imageModels,
    defaultModel: verifiedRelayDefault?.id || nonAiHubMixRelay[0]?.id || "",
  };
}
function featureSupportsKind(kind: string | undefined, m: Model) {
  return (
    (!["vision", "vision_structured", "aigc_compile"].includes(kind || "") ||
      m.vision) &&
    (!["structured", "vision_structured"].includes(kind || "") || m.structured)
  );
}

/**
 * 根据功能槽位的默认任务难度选择默认模型：
 * - 严格过滤所有 AiHubMix 模型（AiHubMix 禁止自动路由，仅限超级管理员手动指定）；
 * - 归属个人订阅主通道的 12 项功能返回 undefined，由调用方统一走个人订阅主通道。
 */
export function defaultFeatureModel(
  models: Model[],
  feature: AiFeatureId,
  connected?: ReadonlySet<string>,
): Model | undefined {
  if (subscriptionFeatures.includes(feature)) return undefined;
  const nonAiHubMix = models.filter((m) => !isAiHubMixModel(m));
  if (!nonAiHubMix.length) return undefined;
  const kind = aiFeatures.find((item) => item.id === feature)?.kind;
  const needsVision = ["vision", "vision_structured", "aigc_compile"].includes(
    kind || "",
  );
  const eligible = (m: Model) => featureSupportsKind(kind, m);

  const simpleFeatures = new Set<AiFeatureId>([
    "product_titles",
    "product_standards",
    "assistant_intent",
    "assistant_website",
    "assistant_search",
    "voice_audio",
    "browser_dictation",
    "assistant_desktop",
    "assistant_browser",
  ]);
  const targetTier: TaskComplexityTier = simpleFeatures.has(feature)
    ? "simple"
    : "standard";

  const pickBest = (list: Model[]): Model | undefined => {
    if (!list.length) return undefined;
    return [...list].sort((a, b) => {
      const vDiff =
        Number(Boolean(b.chatVerifiedAt)) - Number(Boolean(a.chatVerifiedAt));
      if (vDiff !== 0) return vDiff;
      const sDiff =
        scoreModelForTaskTier(a.actual, targetTier, needsVision) -
        scoreModelForTaskTier(b.actual, targetTier, needsVision);
      if (sDiff !== 0) return sDiff;
      return a.id.localeCompare(b.id);
    })[0];
  };

  if (connected && connected.size) {
    const connectedPool = nonAiHubMix.filter(
      (m) => eligible(m) && connected.has(m.id),
    );
    const bestConnected = pickBest(connectedPool);
    if (bestConnected) return bestConnected;
  }
  const eligiblePool = nonAiHubMix.filter((m) => eligible(m));
  return pickBest(eligiblePool);
}

export async function resolveAgentModel(
  ref?: string,
  feature: AiFeatureId = "assistant_chat",
): Promise<Model> {
  const explicitRef =
    ref && ref.trim().toLowerCase() !== AUTO_CHAT_MODEL_ID ? ref : undefined;
  const requested = explicitRef || (await featureModelRef(feature));
  if (!requested) {
    if (subscriptionFeatures.includes(feature)) {
      return SUBSCRIPTION_PRIMARY_MODEL;
    }
    const data = await agentModelCandidates();
    const connected = await safeConnectedModelRefs(data.models);
    const model = defaultFeatureModel(data.models, feature, connected);
    if (!model) {
      fail(
        "MODEL_UNAVAILABLE",
        "当前无可用的非 AiHubMix 默认模型，请由超级管理员在「AI 模型管理」手动选择模型",
        400,
      );
    }
    return model;
  }
  if (requested.startsWith("bailian/")) {
    fail(
      "BAILIAN_CHAT_DISABLED",
      "阿里云百炼聊天模型已停用，请在模型管理中改选个人订阅主通道或手动指定模型",
      409,
    );
  }
  if (requested.startsWith("runware/")) {
    fail(
      "RUNWARE_DISABLED",
      "Runware 渠道模型已移除，请在模型管理中改选个人订阅主通道或手动指定模型",
      409,
    );
  }
  const data = await agentModelCandidates();
  const kind = aiFeatures.find((item) => item.id === feature)?.kind;
  const supportsKind = (m: Model) => featureSupportsKind(kind, m);

  const model = findPoolModel(data.models, requested);
  if (!model || !supportsKind(model))
    fail(
      "MODEL_UNAVAILABLE",
      "所选模型已不可用、不满足功能能力要求或所属渠道已移除，请刷新 AI 模型管理后重新选择",
      400,
    );
  return { ...model, explicitManualSelection: true };
}
export async function resolveFeatureModel(feature: AiFeatureId) {
  const model = await resolveAgentModel(undefined, feature);
  if (isSubscriptionPrimaryModel(model)) return model;
  const kind = aiFeatures.find((item) => item.id === feature)?.kind;
  if (
    (kind === "vision" ||
      kind === "vision_structured" ||
      kind === "aigc_compile") &&
    !model.vision
  )
    fail(
      "AI_MODEL_CAPABILITY",
      "当前功能需要支持图片输入的模型，请在 AI 模型管理中重新选择",
      409,
    );
  if (
    (kind === "structured" || kind === "vision_structured") &&
    !model.structured
  )
    fail(
      "AI_MODEL_CAPABILITY",
      "当前功能需要结构化输出，请在 AI 模型管理中重新选择",
      409,
    );
  return model;
}
/**
 * 为深度策划、复杂推理与交付物生成解析可用模型：
 * - 用户显式指定时透传 allowAiHubMix 权限校验；
 * - 未显式绑定时默认返回个人订阅主通道（Codex / Antigravity），禁止自动路由至 AiHubMix。
 */
export async function resolveDeepReasoningModel(
  ref?: string,
  needs: { vision?: boolean; pdf?: boolean } = {},
  options?: { allowAiHubMix?: boolean },
): Promise<{
  model: Model;
  notice: string;
  sourceFeature: "assistant_employee" | "assistant_chat";
}> {
  if (ref && ref.trim().toLowerCase() !== AUTO_CHAT_MODEL_ID) {
    const chosen = await resolveChatModel(ref, needs, options);
    return { ...chosen, sourceFeature: "assistant_chat" };
  }
  const eligible = (model: Model) =>
    model.provider !== "bailian" &&
    model.parameters.includes("tools") &&
    (!needs.vision || model.vision) &&
    (!needs.pdf || model.pdf) &&
    ((model.provider !== "agentai" && model.provider !== "relay") ||
      (model.structured && !!model.chatVerifiedAt));

  try {
    const employeeRef = await featureModelRef("assistant_employee");
    if (employeeRef) {
      const data = await agentModelCandidates();
      const connected = await safeConnectedModelRefs(data.models);
      const preferred = findPoolModel(data.models, employeeRef);
      if (
        preferred &&
        eligible(preferred) &&
        (!connected.size || connected.has(preferred.id))
      ) {
        return {
          model: { ...preferred, explicitManualSelection: true },
          notice: "",
          sourceFeature: "assistant_employee",
        };
      }
    }
  } catch {
    // 若员工槽位解析失败，继续回退到对话槽位或个人订阅主通道。
  }

  const chatBinding = await featureModelRef("assistant_chat");
  if (!chatBinding) {
    return {
      model: SUBSCRIPTION_PRIMARY_MODEL,
      notice: "",
      sourceFeature: "assistant_chat",
    };
  }

  const fallback = await resolveChatModel(undefined, needs, options);
  return { ...fallback, sourceFeature: "assistant_chat" };
}

export async function resolveImageModel(ref?: string) {
  ref ||= await featureModelRef("assistant_image");
  const list = (await agentModelCandidates()).imageModels;
  const model = list.find((m) => (ref ? m.id === ref || m.actual === ref : true));
  if (!model)
    fail("IMAGE_UNAVAILABLE", "图像服务暂不可用，请检查 AgentAI 图像模型目录", 503);
  return model;
}
