import { createHash } from "node:crypto";
import type {
  AgentCatalog,
  AgentModel,
} from "../../../../../packages/contracts/src/assistant-agent.js";
import type { Row } from "../../../../../packages/database/src/index.js";
import { fail } from "../../core.js";
import { COMPASS_AI_MODEL } from "../../ai-model-constants.js";
import { featureModelRef } from "../../ai-model-routing.js";
import {
  aiFeatures,
  type AiFeatureId,
} from "../../../../../packages/contracts/src/ai-management.js";
import {
  firstEligibleConnected,
  modelFallbackNotice,
  publicModelLabel,
  safeConnectedModelRefs,
} from "./model-fallback.js";
import { isProviderCoolingDown } from "../../ai-quota-cooldown.js";
import {
  evaluateFrontierChatModel,
  isLegacyOrWeakChatModel,
} from "../../../../../packages/contracts/src/frontier-chat-models.js";
import { agentaiModelCandidates } from "./agentai-connection.js";
import { runwareModelCandidates } from "./runware-connection.js";
import { relayModelCandidates } from "./smart-models.js";

export const modelRef = (id: string) =>
  "engine/" + createHash("sha256").update(id).digest("hex").slice(0, 24);
const flashModel = "deepseek/deepseek-v4.1-flash-1017";
const flashCanonicalModel = "deepseek/deepseek-v4.1-flash-20261017";
export type AgentInternalModel = AgentModel & {
  actual: string;
  provider?: "bailian" | "agentai" | "relay" | "runware";
  stationId?: string;
  stationName?: string;
  chatVerifiedAt?: string | null;
  reasoningEffort?: "none" | "low" | "medium" | "high";
};
type Model = AgentInternalModel;
export type AgentInternalImageModel = AgentCatalog["imageModels"][number] & {
  actual: string;
  aspects: string[];
};
type ImageModel = AgentInternalImageModel;
const primary: Model = {
  id: modelRef(COMPASS_AI_MODEL),
  actual: COMPASS_AI_MODEL,
  name: "通用助手",
  displayName: COMPASS_AI_MODEL.split("/").at(-1),
  vision: true,
  pdf: true,
  structured: true,
  parameters: ["tools", "structured_outputs", "reasoning"],
};
let cached:
  { until: number; models: Model[]; imageModels: ImageModel[] } | undefined;
let loading: Promise<NonNullable<typeof cached>> | undefined;
function chatModel(m: Row, name: string): Model {
  return {
    id: modelRef(m.id),
    actual: m.id,
    name,
    displayName: modelDisplayName(m),
    vision: m.architecture.input_modalities?.includes("image") || false,
    pdf: m.architecture.input_modalities?.includes("file") || false,
    structured: m.supported_parameters.includes("structured_outputs"),
    parameters: m.supported_parameters,
  };
}
function modelDisplayName(m: Row): string {
  return (
    typeof m.name === "string" && m.name.trim()
      ? m.name.trim().replace(/^[^:]{1,40}:\s*/, "")
      : String(m.id).split("/").at(-1) || "默认模型"
  ).slice(0, 100);
}
export function matchesAgentModel(model: Model, returnedModel: unknown) {
  return (
    returnedModel === model.actual ||
    (model.actual === flashModel && returnedModel === flashCanonicalModel)
  );
}
async function discover(path: string): Promise<Row[]> {
  const response = await fetch("https://openrouter.ai/api/v1/" + path, {
    signal: AbortSignal.timeout(12000),
    redirect: "error",
  });
  if (!response.ok) throw Error("服务列表暂不可用");
  const payload = await response.json();
  if (!Array.isArray(payload.data)) throw Error("服务列表无效");
  return payload.data;
}
async function catalog() {
  if (cached && cached.until > Date.now()) return cached;
  if (!loading)
    loading = (async () => {
      const [chat, images] = await Promise.allSettled([
        discover("models"),
        discover("images/models"),
      ]);
      const models: Model[] = [primary];
      if (chat.status === "fulfilled") {
        const current = chat.value.find((m) => m.id === primary.actual);
        if (current)
          models[0] = { ...primary, displayName: modelDisplayName(current) };
        const candidates = chat.value
          .filter(
            (m) =>
              typeof m.id === "string" &&
              Array.isArray(m.supported_parameters) &&
              m.supported_parameters.includes("tools") &&
              Array.isArray(m.architecture?.input_modalities) &&
              m.architecture.input_modalities.includes("text") &&
              m.architecture.input_modalities.includes("image") &&
              Array.isArray(m.architecture?.output_modalities) &&
              m.architecture.output_modalities.includes("text") &&
              !isLegacyOrWeakChatModel(m.id, String(m.name || "")) &&
              !/:online$/.test(m.id) &&
              !/:thinking$/.test(m.id),
          )
          .sort((a, b) => {
            const evA = evaluateFrontierChatModel({
              modelId: a.id,
              name: String(a.name || ""),
              createdAt: a.created,
              vision: true,
              tools: true,
              structured: a.supported_parameters.includes("structured_outputs"),
            });
            const evB = evaluateFrontierChatModel({
              modelId: b.id,
              name: String(b.name || ""),
              createdAt: b.created,
              vision: true,
              tools: true,
              structured: b.supported_parameters.includes("structured_outputs"),
            });
            if (evA.isRecentActive !== evB.isRecentActive) {
              return Number(evB.isRecentActive) - Number(evA.isRecentActive);
            }
            if (evA.frontierScore !== evB.frontierScore) {
              return evB.frontierScore - evA.frontierScore;
            }
            return (b.created || 0) - (a.created || 0);
          });
        // Only multimodal chat models enter the shared chat, team and management catalog.
        const groups = [
          { prefix: "deepseek/", label: "深度思考", count: 3 },
          { prefix: "openai/", label: "全能助手", count: 3 },
          { prefix: "google/", label: "视觉理解", count: 3 },
          { prefix: "anthropic/", label: "长文协作", count: 3 },
          { prefix: "qwen/", label: "中文助手", count: 2 },
        ];
        for (const group of groups) {
          const list = candidates
            .filter(
              (m) => m.id.startsWith(group.prefix) && m.id !== COMPASS_AI_MODEL,
            )
            .slice(0, group.count);
          list.forEach((m, i) =>
            models.push(chatModel(m, group.label + (i ? " · 备选" : ""))),
          );
        }
        const flash = candidates.find(
          (m) =>
            m.id === flashModel &&
            m.supported_parameters.includes("reasoning") &&
            m.supported_parameters.includes("tool_choice"),
        );
        if (flash)
          models.push({
            ...chatModel(flash, "快速问答"),
            id: modelRef(`${flashModel}:quick`),
            reasoningEffort: "none",
            displayName: modelDisplayName(flash) + " · 快速",
          });
      }
      const imageModels: ImageModel[] =
        images.status === "fulfilled"
          ? images.value
              .filter(
                (m) =>
                  typeof m.id === "string" &&
                  m.architecture?.output_modalities?.includes("image") &&
                  !/vector/i.test(m.id),
              )
              .sort(
                (a, b) =>
                  Number(b.id.startsWith("openai/")) -
                    Number(a.id.startsWith("openai/")) ||
                  (b.created || 0) - (a.created || 0),
              )
              .slice(0, 6)
              .map((m, i) => ({
                id: modelRef(m.id),
                actual: m.id,
                name: i ? `图像创作 ${i + 1}` : "图像创作",
                reference:
                  m.architecture.input_modalities?.includes("image") || false,
                aspects: m.supported_parameters?.aspect_ratio?.values || [
                  "1:1",
                ],
              }))
          : [];
      cached = {
        until:
          Date.now() +
          (chat.status === "fulfilled" && images.status === "fulfilled"
            ? 600000
            : 30000),
        models,
        imageModels,
      };
      return cached;
    })().finally(() => {
      loading = undefined;
    });
  return loading;
}
export async function publicAgentCatalog(): Promise<AgentCatalog> {
  const data = await agentModelCandidates();
  const connected = await safeConnectedModelRefs(data.models);
  const models = data.models.filter((model) => connected.has(model.id));
  const configured = (await featureModelRef("assistant_chat")) || primary.id;
  const fallback =
    configured.startsWith("agentai/") ||
    configured.startsWith("relay/") ||
    configured.startsWith("runware/")
      ? undefined
      : firstEligibleConnected(
          models,
          connected,
          (model) =>
            model.vision === true &&
            model.provider !== "agentai" &&
            model.provider !== "relay" &&
            model.provider !== "runware",
        );
  const defaultModel = models.some((model) => model.id === configured)
    ? configured
    : fallback?.id || configured;
  const switched = defaultModel !== configured && fallback;
  return {
    models: models.map(
      ({
        actual: _actual,
        provider: _provider,
        stationId: _stationId,
        stationName: _stationName,
        reasoningEffort: _reasoningEffort,
        ...m
      }) => m,
    ),
    imageModels: data.imageModels.map(
      ({ actual: _actual, aspects: _aspects, ...m }) => m,
    ),
    defaultModel,
    notice: models.length
      ? "仅显示当前连接已验证的聊天模型，图片能力按型号标明。"
      : "暂无已接通的聊天模型，请在 AI 模型管理中检查连接。",
    ...(switched
      ? {
          fallbackNotice: modelFallbackNotice(
            publicModelLabel(fallback),
            "原默认模型未接通或最近一次调用未成功",
          ),
        }
      : {}),
  };
}

async function chatModelPool(requested?: string): Promise<Model[]> {
  if (requested?.startsWith("agentai/")) return agentaiModelCandidates();
  if (requested?.startsWith("relay/")) return relayModelCandidates();
  if (requested?.startsWith("runware/")) return runwareModelCandidates();
  const baseline: Model[] = [primary];
  if (!requested || baseline.some((model) => model.id === requested))
    return baseline;
  try {
    return (await agentModelCandidates()).models;
  } catch {
    return baseline;
  }
}

export async function resolveChatModel(
  ref?: string,
  needs: { vision?: boolean; pdf?: boolean } = {},
) {
  const requested = ref || (await featureModelRef("assistant_chat"));
  const pool = await chatModelPool(requested);
  const preferred =
    pool.find((model) => model.id === (requested || primary.id)) ||
    (!requested ? primary : undefined);
  const connected = await safeConnectedModelRefs(pool);
  const eligible = (model: Model) =>
    (!needs.vision || model.vision) && (!needs.pdf || model.pdf);
  if (requested?.startsWith("bailian/")) {
    fail(
      "BAILIAN_CHAT_DISABLED",
      "阿里云百炼聊天模型已停用，请在模型管理中改选其他已接通聊天模型",
      409,
    );
  }
  if (requested?.startsWith("agentai/")) {
    if (!preferred || preferred.provider !== "agentai")
      fail(
        "AGENTAI_MODEL_UNAVAILABLE",
        "此 AgentAI 型号已不在当前可用目录；未自动切换线路",
        409,
      );
    if (!preferred.chatVerifiedAt || !connected.has(preferred.id))
      fail(
        "AGENTAI_MODEL_UNVERIFIED",
        "此 AgentAI 型号尚未验证通过或最近调用失败，请在模型管理中验证；未自动切换线路",
        409,
      );
    if (!eligible(preferred))
      fail(
        "AI_MODEL_CAPABILITY",
        "此 AgentAI 型号不支持本次附件类型，请选择匹配型号",
        409,
      );
    return { model: preferred, notice: "" };
  }
  if (requested?.startsWith("relay/")) {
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
    return { model: preferred, notice: "" };
  }
  if (requested?.startsWith("runware/")) {
    if (!preferred || preferred.provider !== "runware")
      fail(
        "RUNWARE_MODEL_UNAVAILABLE",
        "此 Runware 型号已不在当前可用目录；未自动切换线路",
        409,
      );
    if (!preferred.chatVerifiedAt || !connected.has(preferred.id))
      fail(
        "RUNWARE_MODEL_UNVERIFIED",
        "此 Runware 型号尚未验证通过或最近调用失败，请在 Runware 连接中验证；未自动切换线路",
        409,
      );
    if (!eligible(preferred))
      fail(
        "AI_MODEL_CAPABILITY",
        "此 Runware 型号不支持本次附件类型，请选择匹配型号",
        409,
      );
    return { model: preferred, notice: "" };
  }
  if (
    preferred &&
    eligible(preferred) &&
    (!connected.size || connected.has(preferred.id))
  )
    return { model: preferred, notice: "" };
  const fallback = firstEligibleConnected(
    pool,
    connected,
    (model) =>
      model.provider !== "agentai" &&
      model.provider !== "relay" &&
      model.provider !== "runware" &&
      eligible(model),
    preferred ? [preferred.id] : [],
  );
  if (fallback)
    return {
      model: fallback,
      notice: modelFallbackNotice(
        publicModelLabel(fallback),
        preferred && connected.has(preferred.id)
          ? "原选型不满足本次输入能力"
          : "原默认或所选模型未接通或最近一次调用未成功",
      ),
    };
  return { model: await resolveAgentModel(ref), notice: "" };
}

const modelProviderKey = (model: Pick<Model, "provider" | "stationId">) =>
  model.provider === "relay"
    ? `relay:${model.stationId || ""}`
    : model.provider || "openrouter";

/** 获取当前进程内存缓存的 OpenRouter 聊天模型列表（零外部 HTTP 请求，未拉取时返回主模型） */
export function cachedOpenRouterChatModels(): AgentInternalModel[] {
  if (cached && cached.until > Date.now()) {
    const list = cached.models
      .filter((m) => !m.provider)
      .map((m) => ({ ...m }));
    if (list.length > 0) return list;
  }
  return [{ ...primary }];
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
  });
  const eligible = candidates.filter((c) => {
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

/** 查询当前 OpenRouter 多模态聊天与图像创作模型目录（支持强制刷新缓存） */
export async function readOpenRouterModels(options?: {
  forceRefresh?: boolean;
}) {
  if (options?.forceRefresh) {
    cached = undefined;
  }
  const data = await catalog();
  const chatModels = data.models.filter((m) => m.provider !== "bailian");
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
    })),
  };
}

/** Full routing metadata remains available to administrators for configuration. */
export async function agentModelCandidates() {
  const data = await catalog();
  // A missing/unavailable independent connection cannot break existing providers.
  const [agentai, relay, runware] = await Promise.all([
    agentaiModelCandidates().catch(() => []),
    relayModelCandidates().catch(() => []),
    runwareModelCandidates().catch(() => []),
  ]);
  const openrouterPrimary =
    data.models.find((m) => m.id === primary.id) || primary;
  const openrouterOthers = data.models.filter(
    (m) => m.provider !== "bailian" && m.id !== openrouterPrimary.id,
  );
  return {
    models: [
      { ...openrouterPrimary },
      ...openrouterOthers.map((model) => ({ ...model })),
      ...agentai,
      ...relay,
      ...runware,
    ] as Model[],
    imageModels: data.imageModels.map((model) => ({ ...model })),
    defaultModel: primary.id,
  };
}
export async function resolveAgentModel(
  ref?: string,
  feature: AiFeatureId = "assistant_chat",
): Promise<Model> {
  ref ||= await featureModelRef(feature);
  if (!ref || ref === primary.id) return primary;
  if (ref.startsWith("bailian/")) {
    fail(
      "BAILIAN_CHAT_DISABLED",
      "阿里云百炼聊天模型已停用，请在模型管理中改选其他已接通聊天模型",
      409,
    );
  }
  const model = (
    ref.startsWith("agentai/")
      ? await agentaiModelCandidates()
      : ref.startsWith("relay/")
        ? await relayModelCandidates()
        : ref.startsWith("runware/")
          ? await runwareModelCandidates()
          : (await agentModelCandidates()).models.filter(
              (m) =>
                m.provider !== "agentai" &&
                m.provider !== "relay" &&
                m.provider !== "runware",
            )
  ).find((m) => m.id === ref);
  if (!model)
    fail(
      "MODEL_UNAVAILABLE",
      "所选模型不可用或不支持多模态对话，请刷新模型列表后重新选择",
      400,
    );
  if (model.provider === "bailian" && feature !== "assistant_chat")
    fail(
      "AI_MODEL_CAPABILITY",
      "此百炼模型用于网站内聊天，请为当前功能选择其他已接通模型",
      409,
    );
  if (
    (model.provider === "agentai" || model.provider === "relay") &&
    !["assistant_chat", "assistant_employee"].includes(feature)
  )
    fail(
      "AI_MODEL_CAPABILITY",
      "此功能尚未接入该独立中转线路，请选择已支持的模型",
      409,
    );
  return model;
}
export async function resolveFeatureModel(feature: AiFeatureId) {
  const model = await resolveAgentModel(undefined, feature);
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
 * 为深度策划、复杂推理与交付物生成解析最强可用模型。
 * 优先使用用户指定 ref，其次读取「工作台 AI 员工」(`assistant_employee`) 配置，
 * 再尝试智选最强编排模型 (`orchestrator` + `complex`)，最后平滑回退到默认对话模型。
 */
export async function resolveDeepReasoningModel(
  ref?: string,
  needs: { vision?: boolean; pdf?: boolean } = {},
): Promise<{
  model: Model;
  notice: string;
  sourceFeature: "assistant_employee" | "assistant_chat";
}> {
  if (ref) {
    const chosen = await resolveChatModel(ref, needs);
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
      const preferred = data.models.find((m) => m.id === employeeRef);
      if (
        preferred &&
        eligible(preferred) &&
        (!connected.size || connected.has(preferred.id))
      ) {
        return {
          model: preferred,
          notice: "",
          sourceFeature: "assistant_employee",
        };
      }
    }
  } catch {
    // 若员工槽位解析失败，继续尝试智选强推理模型或回退到聊天默认模型。
  }

  try {
    const { resolveTeamModel } = await import("./team-models.js");
    const teamModel = await resolveTeamModel({
      orchestrator: true,
      difficulty: "complex",
      vision: needs.vision,
      pdf: needs.pdf,
    });
    if (eligible(teamModel)) {
      return {
        model: teamModel,
        notice: "",
        sourceFeature: "assistant_employee",
      };
    }
  } catch {
    // 团队编排模型不可用时平滑降级到日常对话模型，保证通话业务不中断。
  }

  const fallback = await resolveChatModel(undefined, needs);
  return { ...fallback, sourceFeature: "assistant_chat" };
}

export async function resolveImageModel(ref?: string) {
  ref ||= await featureModelRef("assistant_image");
  const model = (await catalog()).imageModels.find((m) =>
    ref ? m.id === ref : true,
  );
  if (!model)
    fail("IMAGE_UNAVAILABLE", "图像服务暂不可用，请稍后刷新服务列表", 503);
  return model;
}
