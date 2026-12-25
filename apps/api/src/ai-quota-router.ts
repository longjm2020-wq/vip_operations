import {
  trySubscriptionWithDiagnostics,
  subscriptionOnline,
  type SubscriptionAttemptResult,
  type SubscriptionTaskTier,
} from "./subscription-inference.js";
import { readUserDelegatedSubscriptionStatus } from "./subscription-grants.js";
import { getCurrentAiUser } from "./ai-user-context.js";
import { subscriptionFeatures, type AiFeatureId } from "../../../packages/contracts/src/ai-management.js";
import { db, rows, type Row } from "../../../packages/database/src/index.js";
import { agentAiChatError } from "./agentai-chat-error.js";
import { isCompatibleModelId } from "./ai-chat-response.js";
import {
  classifyQuotaChatFailure,
  isProviderCoolingDown,
  isQuotaOrAccessExhausted,
  markProviderQuotaExhausted,
  summarizeQuotaReason,
} from "./ai-quota-cooldown.js";
import { aiFetch } from "./ai-metering.js";
import { fail } from "./core.js";
import { decryptSecret, encryptionReady } from "./modules/analytics/secrets.js";
import {
  isAiHubMixModel,
  matchesAgentModel,
  resolveFeatureModel,
  type AgentInternalModel,
} from "./modules/workspace/agent-models.js";
import {
  agentaiChatBody,
} from "./modules/workspace/agentai-connection.js";
import {
  assertPublicRelayHost,
  normalizeRelayBaseUrl,
} from "./modules/workspace/smart-models.js";
import {
  runwareChatBody,
  usesMaxCompletionTokens,
} from "./modules/workspace/runware-connection.js";
import { evaluateFrontierChatModel } from "../../../packages/contracts/src/frontier-chat-models.js";
import {
  isAiHubMixBaseUrl,
  matchAiHubMixAllowedModel,
} from "../../../packages/contracts/src/smart-models.js";
import { applyRelayPromptCaching } from "./modules/workspace/prompt-cache.js";

export type ChatProviderKind =
  | "subscription"
  | "openrouter"
  | "agentai"
  | "relay"
  | "bailian"
  | "runware";

/** 统一的全站可用聊天/多模态模型候选描述 */
export interface QuotaChatCandidate {
  id: string;
  provider: ChatProviderKind;
  providerKey: string;
  modelId: string;
  label: string;
  endpoint: string;
  apiKey: string;
  vision: boolean;
  structured: boolean;
  tools: boolean;
  parameters: string[];
  reasoningEffort?: "none" | "low" | "medium" | "high";
  coolingDown: boolean;
  verified: boolean;
  presetOnly?: boolean;
  isAiHubMix?: boolean;
  internalModel: AgentInternalModel;
}

export interface ExecuteChatFallbackOptions {
  feature: AiFeatureId;
  preferredModel?: AgentInternalModel;
  needsVision?: boolean;
  needsTools?: boolean;
  needsStructured?: boolean;
  messages: Row[];
  maxTokens: number;
  responseFormat?: unknown;
  tools?: unknown[];
  toolChoice?: unknown;
  plugins?: unknown[];
  /** 可选启用支持中转站（如 AiHubMix）的原生联网搜索参数 `web_search_options`。 */
  webSearchOptions?: Record<string, unknown>;
  reasoningEffort?: "none" | "low" | "medium" | "high";
  /** 优先选择高性价比模型回退（将 Claude Opus / Fable 等超昂贵旗舰置于队尾兜底） */
  preferCostEffective?: boolean;
  timeoutMs?: number;
  totalBudgetMs?: number;
  signal?: AbortSignal;
  maxAttempts?: number;
  allowProviders?: Set<ChatProviderKind>;
  /** 仅超级管理员手动绑定或本次显式指定某个 AiHubMix 模型时置为 true；自动路由严禁选用 AiHubMix。 */
  allowExplicitAiHubMix?: boolean;
  /** 可选启用极速直连视觉快车道（仅选取已验证、未冷却、非 AiHubMix 的低延迟视觉模型）。 */
  preferFastDirectVision?: boolean;
  /** 订阅自由路由任务难易度提示（simple / standard / complex）。 */
  tier?: SubscriptionTaskTier;
  /** 订阅自由路由是否启用联网实时检索（search: "live"）。 */
  search?: boolean;
  /** 非员工批量任务是否启用订阅主通道多账号并行队列。 */
  parallel?: boolean;
  excludedModelIds?: Iterable<string>;
  validateResponse?: (payload: Row, candidate: QuotaChatCandidate) => boolean;
  onAllFailed?: (info: {
    status?: number;
    rawBody?: string;
    sawQuotaExhausted: boolean;
    summaries: string[];
  }) => never | void;
}

export interface ExecuteChatFallbackResult {
  payload: Row;
  rawText: string;
  candidate: QuotaChatCandidate;
  switchedFrom?: {
    modelId: string;
    label: string;
    reason: string;
  };
}

const MAX_RESPONSE_BYTES = 360_000;

async function safeRows(sql: string, ...params: unknown[]): Promise<Row[]> {
  try {
    return await rows(db, sql, ...params);
  } catch {
    return [];
  }
}

/** 校验响应体中的模型标识是否与实际发送的候选一致 */
export function matchesRoutedModel(
  candidate: Pick<QuotaChatCandidate, "internalModel">,
  returnedModel: unknown,
): boolean {
  return matchesAgentModel(candidate.internalModel, returnedModel);
}

function modelCostTier(modelId: string): number {
  const lower = modelId.toLowerCase();
  if (/(?:helium|argon|hydrogen|flash|mini|nano|haiku|lite)/i.test(lower)) return 0;
  if (/(?:sol|sonnet|neon|deepseek)/i.test(lower)) return 1;
  if (/(?:gpt-6\.[23]-astra|opus|fable)/i.test(lower)) return 3;
  return 2;
}

/** 判定候选模型是否符合极速直连视觉快车道条件（严禁选中 AiHubMix）。 */
export function isFastDirectVisionCandidate(
  candidate: QuotaChatCandidate,
): boolean {
  return (
    candidate.provider === "relay" &&
    !candidate.isAiHubMix &&
    !candidate.coolingDown &&
    candidate.verified &&
    candidate.vision &&
    !candidate.presetOnly &&
    modelCostTier(candidate.modelId) === 0
  );
}

let fastDirectVisionCache: { value: boolean; expiresAt: number } | undefined;

/** 清理极速直连视觉快车道探测缓存（仅供测试或配置变更后使用）。 */
export function clearFastDirectVisionCache(): void {
  fastDirectVisionCache = undefined;
}

/** 轻量探测系统当前是否存在可用的非 AiHubMix 极速直连视觉候选（30s 内存缓存）。 */
export async function hasReadyFastDirectVisionChannel(): Promise<boolean> {
  const now = Date.now();
  if (fastDirectVisionCache && now < fastDirectVisionCache.expiresAt) {
    return fastDirectVisionCache.value;
  }
  try {
    const candidates = await collectAllChatCandidates({
      needsVision: true,
      preferCostEffective: true,
      allowExplicitAiHubMix: false,
    });
    const ready = candidates.some(isFastDirectVisionCandidate);
    fastDirectVisionCache = { value: ready, expiresAt: now + 30_000 };
    return ready;
  } catch {
    fastDirectVisionCache = { value: false, expiresAt: now + 10_000 };
    return false;
  }
}

/** 判断系统中是否至少配置并启用了可用聊天模型通道（默认含在线个人订阅主通道，默认不含 AiHubMix）。 */
export async function hasAnyReadyChatChannel(options?: {
  includeSubscription?: boolean;
  includeAiHubMix?: boolean;
}): Promise<boolean> {
  const includeSubscription = options?.includeSubscription ?? true;
  const includeAiHubMix = options?.includeAiHubMix ?? false;
  if (includeSubscription && (await subscriptionOnline().catch(() => false))) {
    return true;
  }
  if (!encryptionReady()) return false;
  const relayRows = await safeRows(
    "SELECT base_url FROM public.ai_relay_stations WHERE enabled AND api_key_encrypted IS NOT NULL",
  );
  for (const row of relayRows) {
    if (!includeAiHubMix && isAiHubMixBaseUrl(String(row.base_url || ""))) {
      continue;
    }
    return true;
  }
  return false;
}

export interface FeatureChatReadiness {
  ready: boolean;
  mode: "subscription" | "manual" | "relay" | "unavailable";
  message: string;
}

/**
 * 统一检查某项 AI 功能当前是否就绪：
 * - 超级管理员显式手动绑定模型（含 AiHubMix）时，只要目标模型仍可用且加密就绪即返回 ready；
 * - 默认走「个人订阅主通道」或非 AiHubMix 自动路由时，校验本机订阅在线状态或非 AiHubMix 中转站，
 *   并在离线时给出准确的个人订阅离线指引，避免误报「未配置 AI」。
 */
export async function checkFeatureChatReady(
  feature: AiFeatureId,
): Promise<FeatureChatReadiness> {
  let selected: AgentInternalModel;
  try {
    selected = await resolveFeatureModel(feature);
  } catch (error) {
    const response =
      typeof (error as { getResponse?: () => unknown })?.getResponse ===
      "function"
        ? (
            error as {
              getResponse: () => { error?: { message?: string } };
            }
          ).getResponse()
        : undefined;
    const responseMsg =
      typeof response?.error?.message === "string"
        ? response.error.message.trim()
        : "";
    const fallbackMsg =
      error instanceof Error &&
      error.message &&
      error.message !== "Http Exception"
        ? error.message.trim()
        : "";
    return {
      ready: false,
      mode: "unavailable",
      message:
        responseMsg ||
        fallbackMsg ||
        "当前功能所选模型不可用，请在系统设置 → AI 模型管理中重新选择",
    };
  }
  if (selected.explicitManualSelection) {
    if (!encryptionReady()) {
      return {
        ready: false,
        mode: "unavailable",
        message: "AI 凭据加密尚未配置，请联系管理员",
      };
    }
    return { ready: true, mode: "manual", message: "AI 服务已就绪" };
  }
  if (await hasAnyReadyChatChannel()) {
    return {
      ready: true,
      mode: subscriptionFeatures.includes(feature) ? "subscription" : "relay",
      message: "AI 服务已就绪",
    };
  }
  const usesSubscription = subscriptionFeatures.includes(feature);
  if (usesSubscription) {
    const uid = getCurrentAiUser()?.userId;
    if (uid) {
      const delegated = await readUserDelegatedSubscriptionStatus(uid).catch(
        () => undefined,
      );
      if (delegated && delegated.grantedCount > 0 && !delegated.online) {
        return {
          ready: false,
          mode: "subscription",
          message:
            "管理员授权的订阅通道当前离线（未自动切换至 AiHubMix），请等待管理员桌面端上线或联系管理员",
        };
      }
    }
  }
  return {
    ready: false,
    mode: usesSubscription ? "subscription" : "unavailable",
    message: usesSubscription
      ? "个人订阅主通道当前离线（未自动切换至 AiHubMix），请打开小序桌面端登录 Codex / Antigravity 账号，或由超级管理员在「AI 模型管理」手动指定模型"
      : "尚未配置任何可用的智能模型渠道，请在系统设置 → AI 模型管理中启用并配置",
  };
}

/**
 * 收集全站当前所有已连接且未禁用的聊天/多模态模型候选（仅算力中转站 Relay）。
 * 硬红线：默认彻底排除 AiHubMix；仅当 allowExplicitAiHubMix === true 且指定了具体 preferredModel 时，
 * 才允许那唯一一个被手动锁定的 AiHubMix 模型进入候选，绝不放入同站其他 AiHubMix 模型。
 */
export async function collectAllChatCandidates(options: {
  preferredModel?: AgentInternalModel;
  needsVision?: boolean;
  needsTools?: boolean;
  needsStructured?: boolean;
  preferCostEffective?: boolean;
  excludedModelIds?: Iterable<string>;
  exhaustedProviders?: Iterable<string>;
  allowProviders?: Set<ChatProviderKind>;
  allowExplicitAiHubMix?: boolean;
} = {}): Promise<QuotaChatCandidate[]> {
  if (!encryptionReady()) return [];

  const allow = options.allowProviders;
  const excludedIds = new Set(options.excludedModelIds || []);
  const exhaustedProviders = new Set(options.exhaustedProviders || []);
  const candidates: QuotaChatCandidate[] = [];

  const relayRows =
    !allow || allow.has("relay")
      ? await safeRows(
          "SELECT *, id::text AS id FROM public.ai_relay_stations WHERE enabled AND api_key_encrypted IS NOT NULL",
        )
      : [];

  // 1-2. 已移除 OpenRouter、AgentAI 聊天与音频模型，此处不再收集对应候选。

  // 3. 算力中转站 Relay 渠道（仅收集 chat 分类）
  for (const st of relayRows) {
    if (!st.enabled || !st.api_key_encrypted) continue;
    let baseUrl = "";
    try {
      baseUrl = normalizeRelayBaseUrl(String(st.base_url));
      await assertPublicRelayHost(baseUrl);
    } catch {
      continue;
    }
    const providerKey = `relay:${st.id}`;
    const cooling = isProviderCoolingDown(providerKey, st.updated_at);
    const apiKey = decryptSecret(String(st.api_key_encrypted));
    const probeStats =
      st.probe_stats && typeof st.probe_stats === "object"
        ? (st.probe_stats as Record<string, { verifiedAt?: string | null }>)
        : {};
    const stationCatalog = Array.isArray(st.models_snapshot)
      ? (st.models_snapshot as Row[])
      : Array.isArray(st.model_catalog)
        ? (st.model_catalog as Row[])
        : [];
    const isAiHubMix = isAiHubMixBaseUrl(baseUrl);
    if (isAiHubMix && (!options.allowExplicitAiHubMix || !options.preferredModel)) {
      continue;
    }
    for (const m of stationCatalog) {
      if (m.category !== "chat" || m.available === false) continue;
      const modelId = String(m.model || "").trim();
      if (!modelId) continue;
      const candidateId = `relay/${st.id}/${modelId}`;
      // 对 AiHubMix 严格按精选白名单放行，并且仅允许与 preferredModel.id 精确一致的唯一手动指定模型进入候选。
      if (isAiHubMix) {
        const spec = matchAiHubMixAllowedModel(modelId, String(m.name || ""));
        if (!spec || spec.category !== "chat") continue;
        if (candidateId !== options.preferredModel!.id) continue;
      }
      const hasTools = Boolean(m.tools);
      const hasStructured = Boolean(m.structured);
      const parameters = [
        ...(hasTools ? ["tools", "tool_choice"] : []),
        ...(hasStructured ? ["structured_outputs", "response_format"] : []),
      ];
      const verified = Boolean(probeStats[modelId]?.verifiedAt);
      const internalModel: AgentInternalModel = {
        id: `relay/${st.id}/${modelId}`,
        actual: modelId,
        provider: "relay",
        stationId: String(st.id),
        stationName: String(st.name || "中转站"),
        name: `${m.name || modelId} · ${st.name || "中转站"}`,
        displayName: `${m.name || modelId} · ${st.name || "中转站"}`,
        vision: Boolean(m.vision),
        pdf: false,
        structured: hasStructured,
        parameters,
        chatOnly: !hasTools || !hasStructured,
        chatVerifiedAt: probeStats[modelId]?.verifiedAt ?? null,
      };
      candidates.push({
        id: internalModel.id,
        provider: "relay",
        providerKey,
        modelId,
        label: `${m.name || modelId}（${st.name || "中转站"}）`,
        endpoint: `${baseUrl}/chat/completions`,
        apiKey,
        vision: internalModel.vision,
        structured: internalModel.structured,
        tools: hasTools,
        parameters,
         coolingDown: cooling,
         verified,
         isAiHubMix: isAiHubMixBaseUrl(baseUrl),
         internalModel,
      });
    }
  }

  // 4-5. 阿里云百炼聊天与 Runware 渠道模型均已移除，不再纳入候选池。

  // 去重并过滤排除项
  const deduped: QuotaChatCandidate[] = [];
  const seen = new Set<string>();
  for (const item of candidates) {
    if (seen.has(item.id) || excludedIds.has(item.id)) continue;
    if (exhaustedProviders.has(item.providerKey)) continue;
    seen.add(item.id);
    deduped.push(item);
  }

  const ordered: QuotaChatCandidate[] = [];
  const preferred = options.preferredModel
    ? deduped.find((c) => c.id === options.preferredModel!.id) ||
      deduped.find(
        (c) =>
          c.provider === options.preferredModel!.provider &&
          isCompatibleModelId(
            options.preferredModel!.actual,
            c.modelId,
            c.provider,
          ),
      )
    : undefined;
  if (preferred && !preferred.coolingDown) {
    ordered.push(preferred);
  }

  const remaining = deduped.filter((c) => c !== preferred);
  const capabilityScore = (c: QuotaChatCandidate) =>
    (options.needsVision && c.vision ? 8 : 0) +
    (options.needsTools && c.tools ? 4 : 0) +
    (options.needsStructured && c.structured ? 2 : 0) +
    (c.verified ? 1 : 0);

  // 未冷却渠道优先，正式验证/目录可用型号优先于未验证预置接入，已验证 AiHubMix 优先，能力匹配度高优先；开启性价比优先时规避高价旗舰抢占前排
  remaining.sort((a, b) => {
    if (a.coolingDown !== b.coolingDown) return a.coolingDown ? 1 : -1;
    const aPreset = Boolean(a.presetOnly);
    const bPreset = Boolean(b.presetOnly);
    if (aPreset !== bPreset) return aPreset ? 1 : -1;
    const aHub = a.isAiHubMix && a.verified ? 1 : 0;
    const bHub = b.isAiHubMix && b.verified ? 1 : 0;
    if (aHub !== bHub) return bHub - aHub;
    const diff = capabilityScore(b) - capabilityScore(a);
    if (diff !== 0) return diff;
    if (options.preferCostEffective) {
      const tierDiff = modelCostTier(a.modelId) - modelCostTier(b.modelId);
      if (tierDiff !== 0) return tierDiff;
    }
    const fA = evaluateFrontierChatModel({
      modelId: a.modelId,
      name: a.label,
      vision: a.vision,
      tools: a.tools,
      structured: a.structured,
    }).frontierScore;
    const fB = evaluateFrontierChatModel({
      modelId: b.modelId,
      name: b.label,
      vision: b.vision,
      tools: b.tools,
      structured: b.structured,
    }).frontierScore;
    return fB - fA;
  });

  // 按渠道分桶交织轮询，确保一个渠道失败后立即切换另一条不同渠道
  const interleave = (items: QuotaChatCandidate[]) => {
    const buckets = new Map<string, QuotaChatCandidate[]>();
    for (const item of items) {
      const list = buckets.get(item.providerKey) || [];
      list.push(item);
      buckets.set(item.providerKey, list);
    }
    const queues = [...buckets.values()];
    while (queues.some((q) => q.length > 0)) {
      for (const q of queues) {
        const next = q.shift();
        if (next) ordered.push(next);
      }
    }
  };

  interleave(remaining.filter((c) => !c.coolingDown));
  interleave(remaining.filter((c) => c.coolingDown));
  if (preferred && preferred.coolingDown) {
    ordered.push(preferred);
  }

  return ordered;
}

const RELAY_FIELDS = [
  "model",
  "messages",
  "max_tokens",
  "max_completion_tokens",
  "temperature",
  "top_p",
  "stop",
  "presence_penalty",
  "frequency_penalty",
  "tools",
  "tool_choice",
  "response_format",
  "parallel_tool_calls",
  "reasoning_effort",
  "enable_thinking",
] as const;

function withCompletionTokenField(payload: Row): Row {
  if (payload.max_tokens === undefined) return payload;
  const { max_tokens: maxTokensValue, ...rest } = payload;
  return {
    ...rest,
    max_completion_tokens:
      payload.max_completion_tokens !== undefined
        ? payload.max_completion_tokens
        : maxTokensValue,
  };
}

function buildCandidateBody(
  candidate: QuotaChatCandidate,
  options: ExecuteChatFallbackOptions,
  override?: {
    format?: "json_object" | "none";
    omitReasoning?: boolean;
    useMaxCompletionTokens?: boolean;
  },
): Row {
  let responseFormat = options.responseFormat;
  if (override?.format === "none") {
    responseFormat = undefined;
  } else if (
    override?.format === "json_object" ||
    (responseFormat &&
      typeof responseFormat === "object" &&
      (responseFormat as Row).type === "json_schema" &&
      !candidate.structured)
  ) {
    responseFormat = responseFormat ? { type: "json_object" } : undefined;
  }

  const messages =
    override?.format === "none" && options.responseFormat
      ? [
          ...options.messages,
          {
            role: "system",
            content:
              "请严格只输出符合要求的纯 JSON 对象，不要包含额外说明或代码围栏。",
          },
        ]
      : options.messages;

  const reasoningEffort = override?.omitReasoning
    ? undefined
    : (options.reasoningEffort ?? candidate.reasoningEffort);

  const convertToCompletionTokens =
    Boolean(override?.useMaxCompletionTokens) ||
    ((candidate.provider === "relay" || candidate.provider === "runware") &&
      usesMaxCompletionTokens(candidate.modelId));

  const base: Row = {
    model: candidate.modelId,
    stream: false,
    ...(convertToCompletionTokens
      ? { max_completion_tokens: options.maxTokens }
      : { max_tokens: options.maxTokens }),
    messages,
    ...(responseFormat ? { response_format: responseFormat } : {}),
    ...(options.tools?.length && candidate.tools
      ? {
          tools: options.tools,
          ...(options.toolChoice !== undefined
            ? { tool_choice: options.toolChoice }
            : {}),
        }
      : {}),
  };

  if (candidate.provider === "openrouter") {
    const openrouterBody: Row = {
      ...base,
      ...(!override?.omitReasoning && candidate.parameters.includes("reasoning")
        ? {
            reasoning: {
              effort: reasoningEffort ?? "low",
            },
          }
        : {}),
      provider: { require_parameters: true, data_collection: "deny" },
      ...(options.plugins?.length ? { plugins: options.plugins } : {}),
    };
    return convertToCompletionTokens
      ? withCompletionTokenField(openrouterBody)
      : openrouterBody;
  }
  if (candidate.provider === "agentai") {
    const agentaiBody = agentaiChatBody(base);
    return convertToCompletionTokens
      ? withCompletionTokenField(agentaiBody)
      : agentaiBody;
  }
  if (candidate.provider === "runware") {
    return runwareChatBody({
      ...base,
      ...(reasoningEffort ? { reasoning_effort: reasoningEffort } : {}),
    });
  }
  const relayBody: Record<string, unknown> = {
    ...Object.fromEntries(
      RELAY_FIELDS.filter((k) => base[k] !== undefined).map((k) => [k, base[k]]),
    ),
    ...(reasoningEffort ? { reasoning_effort: reasoningEffort } : {}),
    ...(options.webSearchOptions ? { web_search_options: options.webSearchOptions } : {}),
    stream: false,
  };
  return applyRelayPromptCaching(relayBody, {
    cacheKey: `feature:${options.feature}:${candidate.modelId}`,
  }).payload;
}

/**
 * 全站统一聊天/多模态模型调用入口（支持跨 OpenRouter / AgentAI / Relay / 百炼自动路由）：
 * - 当当前模型或 API 渠道返回 HTTP 402 / 欠费配额型 429 / 401 / 403 或内嵌余额不足时，
 *   立即标记该渠道冷却并跳过同渠道其余模型，自动路由至有使用额度的兼容模型；
 * - 若因跨渠道切换导致 json_schema 不被支持，自动降级为 json_object / 纯提示 JSON 重试；
 * - 订阅由桌面端按轮上报，原通道仍经 aiFetch 计量。
 */
export async function executeChatWithQuotaFallback(
  options: ExecuteChatFallbackOptions,
): Promise<ExecuteChatFallbackResult> {
  const started = Date.now();
  const explicitAiHubMix = Boolean(
    (options.allowExplicitAiHubMix ||
      options.preferredModel?.explicitManualSelection) &&
      isAiHubMixModel(options.preferredModel),
  );
  const containsAudioPart = options.messages.some(
    (m) =>
      Array.isArray(m?.content) &&
      m.content.some(
        (p: Row) => p?.type === "input_audio" || p?.type === "audio",
      ),
  );
  // 极速直连视觉快车道：仅在调用方显式启用时，先尝试已验证、未冷却、非 AiHubMix 的低延迟视觉模型
  const fastTriedFailedIds = new Set<string>();
  const canTryFastDirectVision = Boolean(
    options.preferFastDirectVision &&
      options.needsVision &&
      !explicitAiHubMix &&
      !containsAudioPart &&
      (!options.allowProviders || options.allowProviders.has("relay")),
  );
  if (canTryFastDirectVision) {
    const fastPool = await collectAllChatCandidates({
      needsVision: true,
      needsTools: options.needsTools,
      needsStructured: options.needsStructured,
      preferCostEffective: true,
      excludedModelIds: options.excludedModelIds,
      allowProviders: new Set<ChatProviderKind>(["relay"]),
      allowExplicitAiHubMix: false,
    });
    const fastCandidates = fastPool.filter(isFastDirectVisionCandidate).slice(0, 2);
    const fastOptions: ExecuteChatFallbackOptions = {
      ...options,
      reasoningEffort: options.reasoningEffort ?? "low",
    };
    const fastTimeoutMs = Math.min(options.timeoutMs ?? 25_000, 25_000);
    for (const candidate of fastCandidates) {
      if (options.signal?.aborted) break;
      try {
        const timeoutSignal = AbortSignal.timeout(fastTimeoutMs);
        const signal = options.signal
          ? AbortSignal.any([options.signal, timeoutSignal])
          : timeoutSignal;
        const body = buildCandidateBody(candidate, fastOptions);
        const response = await aiFetch(options.feature, candidate.endpoint, {
          method: "POST",
          redirect: "error",
          signal,
          headers: {
            Authorization: `Bearer ${candidate.apiKey}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify(body),
        });
        if (!response.ok) {
          const errText = (await response.text().catch(() => "")).slice(0, 4096);
          const kind = classifyQuotaChatFailure(response.status, errText);
          if (kind === "channel_exhausted") {
            markProviderQuotaExhausted(
              candidate.providerKey,
              summarizeQuotaReason(response.status, errText),
            );
          }
          fastTriedFailedIds.add(candidate.id);
          continue;
        }
        const rawText = await response.text();
        if (rawText.length > MAX_RESPONSE_BYTES) {
          fastTriedFailedIds.add(candidate.id);
          continue;
        }
        const payload = JSON.parse(rawText) as Row;
        if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
          fastTriedFailedIds.add(candidate.id);
          continue;
        }
        if (payload.error || payload.choices?.[0]?.error) {
          if (isQuotaOrAccessExhausted(200, payload)) {
            markProviderQuotaExhausted(candidate.providerKey, "快车道返回配额不足");
          }
          fastTriedFailedIds.add(candidate.id);
          continue;
        }
        if (options.validateResponse && !options.validateResponse(payload, candidate)) {
          fastTriedFailedIds.add(candidate.id);
          continue;
        }
        return { payload, rawText, candidate };
      } catch (error) {
        if (options.signal?.aborted) throw error;
        fastTriedFailedIds.add(candidate.id);
      }
    }
  }
  const canTrySubscription =
    !explicitAiHubMix &&
    !containsAudioPart &&
    subscriptionFeatures.includes(options.feature) &&
    (!options.allowProviders || options.allowProviders.has("subscription"));

  let subscriptionAttempt: SubscriptionAttemptResult | undefined;
  let subscriptionValidationFailed = false;
  let subscriptionModelLabel = "";
  if (canTrySubscription) {
    const subBudgetMs = Math.min(
      options.timeoutMs ?? 75000,
      Math.max(1000, (options.totalBudgetMs ?? 90000) - 3000),
    );
    const subStartedAt = Date.now();
    const invokeSubscription = (msgs: ExecuteChatFallbackOptions["messages"]) =>
      trySubscriptionWithDiagnostics(
        options.feature,
        {
          messages: msgs,
          response_format: options.responseFormat,
          reasoning_effort: options.reasoningEffort,
          tools: options.tools,
          tool_choice: options.toolChoice,
          plugins: options.plugins,
          web_search_options: options.webSearchOptions,
        },
        options.signal,
        subBudgetMs,
        {
          tier: options.tier,
          search: options.search,
          parallel: options.parallel,
        },
      );
    const inspectSubscription = (
      attempt: SubscriptionAttemptResult,
    ): {
      payload?: Row;
      candidate?: QuotaChatCandidate;
      validationFailed: boolean;
    } => {
      if (attempt.outcome !== "ok") return { validationFailed: false };
      const { payload } = attempt;
      const name = payload.model;
      const candidate: QuotaChatCandidate = {
        id: name,
        provider: "subscription",
        providerKey: "subscription",
        modelId: name,
        label: name,
        endpoint: "",
        apiKey: "",
        vision: true,
        structured: true,
        tools: true,
        parameters: ["tools", "structured_outputs", "response_format"],
        coolingDown: false,
        verified: true,
        internalModel: {
          id: name,
          actual: name,
          provider: "subscription",
          name,
          vision: true,
          pdf: false,
          structured: true,
          parameters: ["tools", "structured_outputs", "response_format"],
        },
      };
      try {
        if (
          !options.validateResponse ||
          options.validateResponse(payload, candidate)
        ) {
          return { payload, candidate, validationFailed: false };
        }
        console.warn("subscription_validation_failed", {
          feature: options.feature,
          model: candidate.modelId,
          answerLength: attempt.answerLength,
          finishReason: payload.choices?.[0]?.finish_reason ?? null,
        });
        return { payload, candidate, validationFailed: true };
      } catch {
        console.warn("subscription_validation_failed", {
          feature: options.feature,
          model: candidate.modelId,
          answerLength: attempt.answerLength,
          finishReason: payload.choices?.[0]?.finish_reason ?? null,
        });
        return { payload, candidate, validationFailed: true };
      }
    };
    const labelOfSubscription = (
      attempt: SubscriptionAttemptResult,
      candidate?: QuotaChatCandidate,
    ) =>
      candidate?.modelId ||
      (attempt.model
        ? (attempt.engine === "codex" ? "Codex" : "Antigravity") +
          " · " +
          attempt.model
        : attempt.engine
          ? (attempt.engine === "codex" ? "Codex" : "Antigravity") +
            " · 个人订阅"
          : "");

    subscriptionAttempt = await invokeSubscription(options.messages);
    const firstEval = inspectSubscription(subscriptionAttempt);
    if (
      subscriptionAttempt.outcome === "ok" &&
      !firstEval.validationFailed &&
      firstEval.payload &&
      firstEval.candidate
    ) {
      return {
        payload: firstEval.payload,
        rawText: JSON.stringify(firstEval.payload),
        candidate: firstEval.candidate,
      };
    }
    subscriptionValidationFailed = firstEval.validationFailed;
    subscriptionModelLabel = labelOfSubscription(
      subscriptionAttempt,
      firstEval.candidate,
    );

    // 个人订阅自愈重试（最多 1 次）：仅对格式校验失败 / 解码失败 / 空响应追加纠偏指令重试，绝不自动切换至 AiHubMix
    const canSelfHeal =
      !options.signal?.aborted &&
      Date.now() - subStartedAt < Math.max(15000, subBudgetMs * 0.75) &&
      (subscriptionValidationFailed ||
        subscriptionAttempt.outcome === "decode_failed" ||
        subscriptionAttempt.outcome === "empty");
    if (canSelfHeal) {
      const healedAttempt = await invokeSubscription([
        ...options.messages,
        {
          role: "user",
          content:
            "上一轮输出未通过格式校验，请严格按照要求仅返回完整、合法的纯 JSON 结果，不要包含解释文字、多余前缀或截断。",
        },
      ]);
      const healedEval = inspectSubscription(healedAttempt);
      if (
        healedAttempt.outcome === "ok" &&
        !healedEval.validationFailed &&
        healedEval.payload &&
        healedEval.candidate
      ) {
        console.info("subscription_validation_healed", {
          feature: options.feature,
          model: healedEval.candidate.modelId,
        });
        return {
          payload: healedEval.payload,
          rawText: JSON.stringify(healedEval.payload),
          candidate: healedEval.candidate,
        };
      }
      subscriptionAttempt = healedAttempt;
      subscriptionValidationFailed = healedEval.validationFailed;
      subscriptionModelLabel = labelOfSubscription(
        healedAttempt,
        healedEval.candidate,
      );
    }
  }
  const combinedExcludedIds =
    fastTriedFailedIds.size > 0
      ? [...(options.excludedModelIds ?? []), ...fastTriedFailedIds]
      : options.excludedModelIds;
  const candidates = await collectAllChatCandidates({
    preferredModel: options.preferredModel,
    needsVision: options.needsVision,
    needsTools: options.needsTools,
    needsStructured: options.needsStructured,
    preferCostEffective: options.preferCostEffective,
    excludedModelIds: combinedExcludedIds,
    allowProviders: options.allowProviders,
    allowExplicitAiHubMix: explicitAiHubMix,
  });

  if (!candidates.length) {
    if (subscriptionFeatures.includes(options.feature)) {
      const modelLabel = subscriptionModelLabel || "个人订阅";
      if (
        subscriptionValidationFailed ||
        subscriptionAttempt?.outcome === "decode_failed"
      ) {
        fail(
          "AI_RESPONSE_INVALID",
          `个人订阅模型（${modelLabel}）本轮已返回结果，但格式未通过校验（未自动切换至 AiHubMix），请重试或减少单批数量`,
          502,
        );
      }
      if (subscriptionAttempt?.outcome === "timeout") {
        fail(
          "AI_PROVIDER_ERROR",
          "个人订阅主通道本轮推理超时（未自动切换至 AiHubMix），请适当减少单批数量或稍后重试",
          504,
        );
      }
      if (subscriptionAttempt?.outcome === "empty") {
        fail(
          "AI_NOT_READY",
          "个人订阅主通道已尝试当前可用订阅账号，但均未能完成本轮推理（可能额度不足、限流或登录已失效，未自动切换至 AiHubMix）。请在小序桌面端检查各账号剩余额度与登录状态，或由超级管理员在「AI 模型管理」手动指定模型",
          503,
        );
      }
      if (subscriptionAttempt?.outcome === "payload_rejected") {
        fail(
          "AI_RESPONSE_INVALID",
          "本轮待分析文本或图片体积超出个人订阅单次处理上限（未自动切换至 AiHubMix），请减少单批商品数量后重试",
          400,
        );
      }
    }
    fail(
      "AI_NOT_READY",
      subscriptionFeatures.includes(options.feature)
        ? "个人订阅主通道当前离线、无可用额度或本轮未返回有效结果（未自动切换至 AiHubMix）。请确认小序桌面端已登录 Codex / Antigravity 账号，或由超级管理员在「AI 模型管理」手动指定模型"
        : "尚未配置任何可用的智能模型渠道，请在系统设置 → AI 模型管理中启用并配置",
      503,
    );
  }

  const maxAttempts = options.maxAttempts ?? 8;
  const perAttemptTimeoutMs = options.timeoutMs ?? 90_000;
  const deadline =
    options.totalBudgetMs && options.totalBudgetMs > 0
      ? started + options.totalBudgetMs
      : undefined;
  const exhaustedChannels = new Set<string>();
  const relayAccessFailures = new Map<string, number>();
  const failureSummaries: string[] = [];
  let firstFailure:
    | {
        modelId: string;
        label: string;
        reason: string;
        status: number;
        rawBody: string;
      }
    | undefined;
  let sawQuotaExhausted = false;
  let attempts = 0;

  for (const candidate of candidates) {
    if (options.signal?.aborted) break;
    if (exhaustedChannels.has(candidate.providerKey)) continue;
    if (options.needsVision && !candidate.vision && attempts > 0) {
      // 多模态图片任务尽量优先选视觉模型，仅在无可替代视觉模型时允许尝试
      if (candidates.some((c) => c.vision && !exhaustedChannels.has(c.providerKey))) {
        continue;
      }
    }
    if (attempts >= maxAttempts) break;
    if (deadline) {
      const remainingMs = deadline - Date.now();
      if (remainingMs < 5_000 && attempts > 0) {
        failureSummaries.push("请求已达到时间上限，已停止继续切换模型");
        break;
      }
    }
    attempts += 1;

    const invokeOnce = async (override?: {
      format?: "json_object" | "none";
      omitReasoning?: boolean;
      useMaxCompletionTokens?: boolean;
    }) => {
      const attemptTimeoutMs = deadline
        ? Math.max(1_000, Math.min(perAttemptTimeoutMs, deadline - Date.now()))
        : perAttemptTimeoutMs;
      const timeoutSignal = AbortSignal.timeout(attemptTimeoutMs);
      const signal = options.signal
        ? AbortSignal.any([options.signal, timeoutSignal])
        : timeoutSignal;
      const body = buildCandidateBody(candidate, options, override);
      return aiFetch(options.feature, candidate.endpoint, {
        method: "POST",
        redirect: "error",
        signal,
        headers: {
          Authorization: `Bearer ${candidate.apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(body),
      });
    };

    try {
      let response = await invokeOnce();
      let errText = "";
      if (!response.ok) {
        errText = (await response.text().catch(() => "")).slice(0, 4096);
        const hasReasoning = Boolean(
          options.reasoningEffort || candidate.reasoningEffort,
        );
        const hasDowngradeBudget = () => !deadline || deadline - Date.now() >= 3_000;
        let usedMaxCompletionTokens = usesMaxCompletionTokens(candidate.modelId);
        const needsMaxCompletionTokens =
          !usedMaxCompletionTokens &&
          /max_completion_tokens|unsupported parameter:\s*['"]?max_tokens['"]?/i.test(
            errText,
          );
        if (
          (response.status === 400 || response.status === 422) &&
          needsMaxCompletionTokens &&
          hasDowngradeBudget()
        ) {
          void response.body?.cancel().catch(() => {});
          usedMaxCompletionTokens = true;
          response = await invokeOnce({ useMaxCompletionTokens: true });
          if (!response.ok) {
            errText = (await response.text().catch(() => "")).slice(0, 4096);
          }
        }
        if (
          !response.ok &&
          (response.status === 400 || response.status === 422) &&
          hasReasoning &&
          hasDowngradeBudget()
        ) {
          void response.body?.cancel().catch(() => {});
          // 优先仅剥离 reasoning_effort 而保留 json_schema 约束，避免不必要地放弃结构化校验
          response = await invokeOnce({
            omitReasoning: true,
            useMaxCompletionTokens: usedMaxCompletionTokens,
          });
          if (!response.ok) {
            errText = (await response.text().catch(() => "")).slice(0, 4096);
          }
        }
        if (
          !response.ok &&
          (response.status === 400 || response.status === 422) &&
          options.responseFormat &&
          hasDowngradeBudget()
        ) {
          void response.body?.cancel().catch(() => {});
          response = await invokeOnce({
            format: "none" as const,
            omitReasoning: true,
            useMaxCompletionTokens: usedMaxCompletionTokens,
          });
          if (!response.ok) {
            errText = (await response.text().catch(() => "")).slice(0, 4096);
          }
        }
      }

      if (!response.ok) {
        const kind = classifyQuotaChatFailure(response.status, errText);
        const reason = summarizeQuotaReason(response.status, errText);
        if (!firstFailure) {
          firstFailure = {
            modelId: candidate.modelId,
            label: candidate.label,
            reason,
            status: response.status,
            rawBody: errText,
          };
        }
        failureSummaries.push(`${candidate.label}: ${reason}`);
        if (kind === "channel_exhausted") {
          sawQuotaExhausted = true;
          const failures =
            (relayAccessFailures.get(candidate.providerKey) || 0) + 1;
          relayAccessFailures.set(candidate.providerKey, failures);
          const hasOtherHealthyProvider = candidates.some(
            (c) =>
              c.providerKey !== candidate.providerKey &&
              !exhaustedChannels.has(c.providerKey),
          );
          // 聚合中转站单模型报 HTTP 403（非 401 密钥无效）且同站仍有其他健康模型时，
          // 首次不直接拉黑整条中转站，优先尝试同站其他模型；若多站场景下出现 402/整站欠费或同站连续 ≥2 次受限则整站冷却
          const exhaustWholeChannel =
            candidate.provider !== "relay" ||
            response.status === 401 ||
            failures >= 2 ||
            (response.status !== 403 && hasOtherHealthyProvider);
          if (exhaustWholeChannel) {
            exhaustedChannels.add(candidate.providerKey);
            markProviderQuotaExhausted(candidate.providerKey, reason);
          }
        } else if (kind === "fatal") {
          // 非额度类致命错误（如安全策略拒绝或权限拒绝）不自动绕过重试其他线路
          break;
        }
        continue;
      }

      const rawText = await response.text();
      if (rawText.length > MAX_RESPONSE_BYTES) {
        failureSummaries.push(`${candidate.label}: 返回内容过大`);
        continue;
      }

      let payload: Row;
      try {
        payload = JSON.parse(rawText);
      } catch {
        failureSummaries.push(`${candidate.label}: 返回格式无效`);
        continue;
      }

      if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
        failureSummaries.push(`${candidate.label}: 返回结构无效`);
        continue;
      }

      // 检查 HTTP 200 内嵌的通道错误（常见于 AgentAI 等聚合通道）
      const agentErr =
        candidate.provider === "agentai" ? agentAiChatError(payload) : undefined;
      if (agentErr || payload.error || payload.choices?.[0]?.error) {
        const errPayload = agentErr || payload.error || payload.choices?.[0]?.error;
        const exhausted = isQuotaOrAccessExhausted(200, payload);
        const reason = agentErr?.message || "模型通道返回错误";
        if (!firstFailure) {
          firstFailure = {
            modelId: candidate.modelId,
            label: candidate.label,
            reason,
            status: exhausted ? 402 : 502,
            rawBody: rawText,
          };
        }
        failureSummaries.push(`${candidate.label}: ${reason}`);
        if (exhausted) {
          sawQuotaExhausted = true;
          exhaustedChannels.add(candidate.providerKey);
          markProviderQuotaExhausted(candidate.providerKey, reason);
        } else if (errPayload) {
          continue;
        }
        continue;
      }

      if (options.validateResponse && !options.validateResponse(payload, candidate)) {
        const choice = Array.isArray(payload.choices) ? (payload.choices[0] as Row | undefined) : undefined;
        const msg = choice?.message as Row | undefined;
        const rawContent = msg?.content;
        console.warn("ai_router_validation_failed", {
          feature: options.feature,
          requestedModel: candidate.modelId,
          returnedModel: typeof payload.model === "string" ? payload.model : null,
          finishReason: choice?.finish_reason ?? null,
          hasRefusal: Boolean(msg?.refusal),
          textLength: typeof rawContent === "string"
            ? rawContent.length
            : Array.isArray(rawContent)
              ? rawContent.length
              : 0,
        });
        failureSummaries.push(`${candidate.label}: 响应校验未通过`);
        continue;
      }

      return {
        payload,
        rawText,
        candidate,
        switchedFrom:
          firstFailure && firstFailure.modelId !== candidate.modelId
            ? {
                modelId: firstFailure.modelId,
                label: firstFailure.label,
                reason: firstFailure.reason,
              }
            : undefined,
      };
    } catch (error) {
      if (options.signal?.aborted) throw error;
      const isTimeout =
        error instanceof DOMException
          ? error.name === "TimeoutError" || error.name === "AbortError"
          : error instanceof Error &&
            (error.name === "TimeoutError" ||
              error.name === "AbortError" ||
              /timed out|aborted/i.test(error.message));
      const msg = isTimeout
        ? "模型响应超时"
        : error instanceof Error
          ? error.message
          : "网络请求失败";
      if (!firstFailure) {
        firstFailure = {
          modelId: candidate.modelId,
          label: candidate.label,
          reason: msg.slice(0, 60),
          status: isTimeout ? 504 : 502,
          rawBody: "",
        };
      }
      failureSummaries.push(`${candidate.label}: ${msg.slice(0, 60)}`);
    }
  }

  if (options.onAllFailed) {
    options.onAllFailed({
      status: firstFailure?.status,
      rawBody: firstFailure?.rawBody,
      sawQuotaExhausted,
      summaries: failureSummaries,
    });
  }

  if (sawQuotaExhausted) {
    fail(
      "AI_PROVIDER_ERROR",
      `AI 余额或额度不足，且暂无其他有额度的可用模型渠道（${failureSummaries.slice(0, 3).join("；")}），请联系管理员检查各渠道余额`,
      502,
    );
  }
  fail(
    "AI_PROVIDER_ERROR",
    `AI 服务暂不可用（${failureSummaries.slice(0, 3).join("；")}），请稍后重试`,
    502,
  );
}
