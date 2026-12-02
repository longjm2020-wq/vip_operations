import { bailianChatModel } from "../../../packages/contracts/src/bailian-chat.js";
import type { AiFeatureId } from "../../../packages/contracts/src/ai-management.js";
import { db, one, rows, type Row } from "../../../packages/database/src/index.js";
import { agentAiChatError } from "./agentai-chat-error.js";
import { aiFetch } from "./ai-metering.js";
import { COMPASS_AI_ENDPOINT } from "./ai-model-constants.js";
import {
  classifyQuotaChatFailure,
  isProviderCoolingDown,
  isQuotaOrAccessExhausted,
  markProviderQuotaExhausted,
  summarizeQuotaReason,
} from "./ai-quota-cooldown.js";
import { fail } from "./core.js";
import { decryptSecret, encryptionReady } from "./modules/analytics/secrets.js";
import {
  cachedOpenRouterChatModels,
  matchesAgentModel,
  modelRef,
  type AgentInternalModel,
} from "./modules/workspace/agent-models.js";
import { canonicalAgentAiModel } from "../../../packages/contracts/src/agentai-policy.js";
import {
  agentaiChatBody,
  agentaiEndpoint,
  agentaiReady,
} from "./modules/workspace/agentai-connection.js";
import {
  bailianChatBody,
  bailianChatEndpoint,
  bailianChatReady,
  readBailianChatCatalogModels,
} from "./modules/workspace/bailian-chat.js";
import {
  assertPublicRelayHost,
  normalizeRelayBaseUrl,
} from "./modules/workspace/smart-models.js";

export type ChatProviderKind = "openrouter" | "agentai" | "relay" | "bailian";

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
  timeoutMs?: number;
  signal?: AbortSignal;
  maxAttempts?: number;
  allowProviders?: Set<ChatProviderKind>;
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

const MAX_RESPONSE_BYTES = 240_000;

async function safeOne(sql: string, ...params: unknown[]): Promise<Row | undefined> {
  try {
    return (await one(db, sql, ...params)) ?? undefined;
  } catch {
    return undefined;
  }
}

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

/** 判断系统中是否至少配置并启用了任意一条可用聊天模型渠道 */
export async function hasAnyReadyChatChannel(): Promise<boolean> {
  if (!encryptionReady()) return false;
  const [openrouter, agentai, bailian, relay] = await Promise.all([
    safeOne(
      "SELECT 1 FROM public.compass_ai_settings WHERE id=1 AND enabled AND api_key_encrypted IS NOT NULL AND verified_at IS NOT NULL",
    ),
    safeOne(
      "SELECT 1 FROM public.agentai_settings WHERE id=1 AND enabled AND api_key_encrypted IS NOT NULL AND verified_at IS NOT NULL",
    ),
    safeOne(
      "SELECT 1 FROM public.bailian_chat_settings WHERE id=1 AND enabled AND workspace_id IS NOT NULL AND api_key_encrypted IS NOT NULL AND verified_at IS NOT NULL",
    ),
    safeOne(
      "SELECT 1 FROM public.ai_relay_stations WHERE enabled AND api_key_encrypted IS NOT NULL LIMIT 1",
    ),
  ]);
  return Boolean(openrouter || agentai || bailian || relay);
}

/**
 * 收集全站当前所有已连接且未禁用的聊天/多模态模型候选（OpenRouter / AgentAI / Relay / 百炼）。
 * 严格排除任何 AgentAI 音频模型；同一渠道冷却期降权至未冷却渠道之后。
 */
export async function collectAllChatCandidates(options: {
  preferredModel?: AgentInternalModel;
  needsVision?: boolean;
  needsTools?: boolean;
  needsStructured?: boolean;
  excludedModelIds?: Iterable<string>;
  exhaustedProviders?: Iterable<string>;
  allowProviders?: Set<ChatProviderKind>;
} = {}): Promise<QuotaChatCandidate[]> {
  if (!encryptionReady()) return [];

  const allow = options.allowProviders;
  const excludedIds = new Set(options.excludedModelIds || []);
  const exhaustedProviders = new Set(options.exhaustedProviders || []);
  const candidates: QuotaChatCandidate[] = [];

  const [openrouterRow, agentaiRow, bailianRow, relayRows] =
    await Promise.all([
      !allow || allow.has("openrouter")
        ? safeOne("SELECT * FROM public.compass_ai_settings WHERE id=1")
        : Promise.resolve(undefined),
      !allow || allow.has("agentai")
        ? safeOne("SELECT * FROM public.agentai_settings WHERE id=1")
        : Promise.resolve(undefined),
      !allow || allow.has("bailian")
        ? safeOne("SELECT * FROM public.bailian_chat_settings WHERE id=1")
        : Promise.resolve(undefined),
      !allow || allow.has("relay")
        ? safeRows(
            "SELECT *, id::text AS id FROM public.ai_relay_stations WHERE enabled AND api_key_encrypted IS NOT NULL",
          )
        : Promise.resolve([]),
    ]);
  const cachedOrModels = cachedOpenRouterChatModels();

  // 1. OpenRouter 渠道（使用内存缓存，不发起额外网络发现请求）
  if (
    openrouterRow?.enabled &&
    openrouterRow.api_key_encrypted &&
    openrouterRow.verified_at
  ) {
    const apiKey = decryptSecret(String(openrouterRow.api_key_encrypted));
    const cooling = isProviderCoolingDown("openrouter", openrouterRow.updated_at);
    const orModels = cachedOrModels;
    for (const m of orModels) {
      candidates.push({
        id: m.id,
        provider: "openrouter",
        providerKey: "openrouter",
        modelId: m.actual,
        label: `${m.displayName || m.name}（OpenRouter）`,
        endpoint: COMPASS_AI_ENDPOINT,
        apiKey,
        vision: m.vision,
        structured: m.structured,
        tools: m.parameters.includes("tools"),
        parameters: m.parameters,
        reasoningEffort: m.reasoningEffort,
        coolingDown: cooling,
        verified: true,
        internalModel: m,
      });
    }
    if (
      options.preferredModel &&
      !options.preferredModel.provider &&
      !orModels.some((m) => m.id === options.preferredModel!.id)
    ) {
      const m = options.preferredModel;
      candidates.push({
        id: m.id,
        provider: "openrouter",
        providerKey: "openrouter",
        modelId: m.actual,
        label: `${m.displayName || m.name}（OpenRouter）`,
        endpoint: COMPASS_AI_ENDPOINT,
        apiKey,
        vision: m.vision,
        structured: m.structured,
        tools: m.parameters.includes("tools"),
        parameters: m.parameters,
        reasoningEffort: m.reasoningEffort,
        coolingDown: cooling,
        verified: true,
        internalModel: m,
      });
    }
  }

  // 2. AgentAI 渠道（仅收集 chat 模态，绝不接入 audio 模态）
  if (agentaiReady(agentaiRow)) {
    const apiKey = decryptSecret(String(agentaiRow!.api_key_encrypted));
    const cooling = isProviderCoolingDown("agentai", agentaiRow!.updated_at);
    const verifications = await safeRows(
      "SELECT model, chat_verified_at, tools_verified_at, structured_verified_at FROM public.agentai_model_verifications WHERE settings_version=$1",
      agentaiRow!.version,
    );
    const verifyMap = new Map(verifications.map((v) => [String(v.model), v]));
    const rawCatalog =
      agentaiRow!.catalog_at && Array.isArray(agentaiRow!.model_catalog)
        ? (agentaiRow!.model_catalog as Row[])
        : [];
    const agentaiCatalog =
      rawCatalog.length > 0
        ? rawCatalog
        : options.preferredModel?.provider === "agentai"
          ? [
              {
                model: options.preferredModel.actual,
                name:
                  options.preferredModel.displayName ||
                  options.preferredModel.name,
                type: "chat",
                vision: options.preferredModel.vision,
                available: true,
              },
            ]
          : [];

    for (const m of agentaiCatalog) {
      if (m.type !== "chat" || m.available === false) continue;
      const modelId = canonicalAgentAiModel(m.model);
      if (!modelId) continue;
      const check = verifyMap.get(modelId);
      const hasTools = Boolean(check?.tools_verified_at);
      const hasStructured = Boolean(check?.structured_verified_at);
      const parameters = [
        ...(hasTools ? ["tools", "tool_choice"] : []),
        ...(hasStructured ? ["structured_outputs", "response_format"] : []),
      ];
      const internalModel: AgentInternalModel = {
        id: "agentai/" + modelId,
        actual: modelId,
        provider: "agentai",
        name: String(m.name || modelId),
        displayName: String(m.name || modelId),
        vision: Boolean(m.vision),
        pdf: false,
        structured: hasStructured,
        parameters,
        chatOnly: !hasTools || !hasStructured,
        chatVerifiedAt: check?.chat_verified_at
          ? new Date(check.chat_verified_at).toISOString()
          : null,
      };
      candidates.push({
        id: internalModel.id,
        provider: "agentai",
        providerKey: "agentai",
        modelId,
        label: `${internalModel.displayName}（AgentAI）`,
        endpoint: agentaiEndpoint,
        apiKey,
        vision: internalModel.vision,
        structured: internalModel.structured,
        tools: hasTools,
        parameters,
        coolingDown: cooling,
        verified: Boolean(check?.chat_verified_at),
        internalModel,
      });
    }
  }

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
    for (const m of stationCatalog) {
      if (m.category !== "chat" || m.available === false) continue;
      const modelId = String(m.model || "").trim();
      if (!modelId) continue;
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
        internalModel,
      });
    }
  }

  // 4. 阿里云百炼 Bailian 渠道
  if (bailianChatReady(bailianRow)) {
    const apiKey = decryptSecret(String(bailianRow!.api_key_encrypted));
    const cooling = isProviderCoolingDown("bailian", bailianRow!.updated_at);
    const endpoint = bailianChatEndpoint(String(bailianRow!.workspace_id));
    const catalog = await readBailianChatCatalogModels().catch(() => []);
    const list = catalog.length
      ? catalog.filter((m) => m.available)
      : [
          {
            model: bailianChatModel,
            name: "DeepSeek V4.1 Flash",
            vision: false,
            available: true,
            verifiedAt: bailianRow!.verified_at
              ? new Date(bailianRow!.verified_at).toISOString()
              : null,
          },
        ];
    for (const m of list) {
      const id = modelRef("bailian/" + m.model);
      const internalModel: AgentInternalModel = {
        id,
        actual: m.model,
        provider: "bailian",
        name: m.name,
        displayName: `${m.name} · 百炼`,
        chatOnly: true,
        vision: Boolean(m.vision),
        pdf: false,
        structured: false,
        parameters: ["tools", "tool_choice", "response_format"],
        chatVerifiedAt: m.verifiedAt ?? null,
      };
      candidates.push({
        id,
        provider: "bailian",
        providerKey: "bailian",
        modelId: m.model,
        label: `${m.name}（阿里云百炼）`,
        endpoint,
        apiKey,
        vision: Boolean(m.vision),
        structured: false,
        tools: true,
        parameters: internalModel.parameters,
        coolingDown: cooling,
        verified: Boolean(m.verifiedAt || m.model === bailianChatModel),
        internalModel,
      });
    }
  }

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
    ? deduped.find((c) => c.id === options.preferredModel!.id)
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

  // 未冷却渠道优先，能力匹配度高优先
  remaining.sort((a, b) => {
    if (a.coolingDown !== b.coolingDown) return a.coolingDown ? 1 : -1;
    const diff = capabilityScore(b) - capabilityScore(a);
    if (diff !== 0) return diff;
    return 0;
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

function buildCandidateBody(
  candidate: QuotaChatCandidate,
  options: ExecuteChatFallbackOptions,
  formatOverride?: "json_object" | "none",
): Row {
  let responseFormat = options.responseFormat;
  if (formatOverride === "none") {
    responseFormat = undefined;
  } else if (
    formatOverride === "json_object" ||
    (responseFormat &&
      typeof responseFormat === "object" &&
      (responseFormat as Row).type === "json_schema" &&
      !candidate.structured)
  ) {
    responseFormat = responseFormat ? { type: "json_object" } : undefined;
  }

  const base: Row = {
    model: candidate.modelId,
    stream: false,
    max_tokens: options.maxTokens,
    messages: options.messages,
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
    return {
      ...base,
      ...(candidate.parameters.includes("reasoning")
        ? {
            reasoning: {
              effort: candidate.reasoningEffort ?? "low",
            },
          }
        : {}),
      provider: { require_parameters: true, data_collection: "deny" },
      ...(options.plugins?.length ? { plugins: options.plugins } : {}),
    };
  }
  if (candidate.provider === "agentai") {
    return agentaiChatBody(base);
  }
  if (candidate.provider === "bailian") {
    return bailianChatBody(base, candidate.modelId);
  }
  return {
    ...Object.fromEntries(
      RELAY_FIELDS.filter((k) => base[k] !== undefined).map((k) => [k, base[k]]),
    ),
    stream: false,
  };
}

/**
 * 全站统一聊天/多模态模型调用入口（支持跨 OpenRouter / AgentAI / Relay / 百炼自动路由）：
 * - 当当前模型或 API 渠道返回 HTTP 402 / 欠费配额型 429 / 401 / 403 或内嵌余额不足时，
 *   立即标记该渠道冷却并跳过同渠道其余模型，自动路由至有使用额度的兼容模型；
 * - 若因跨渠道切换导致 json_schema 不被支持，自动降级为 json_object / 纯提示 JSON 重试；
 * - 所有请求仍经过 aiFetch 计量入账。
 */
export async function executeChatWithQuotaFallback(
  options: ExecuteChatFallbackOptions,
): Promise<ExecuteChatFallbackResult> {
  const candidates = await collectAllChatCandidates({
    preferredModel: options.preferredModel,
    needsVision: options.needsVision,
    needsTools: options.needsTools,
    needsStructured: options.needsStructured,
    excludedModelIds: options.excludedModelIds,
    allowProviders: options.allowProviders,
  });

  if (!candidates.length) {
    fail(
      "AI_NOT_READY",
      "尚未配置任何可用的智能模型渠道，请在系统设置 → AI 模型管理中启用并配置",
      503,
    );
  }

  const maxAttempts = options.maxAttempts ?? 8;
  const exhaustedChannels = new Set<string>();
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
    if (exhaustedChannels.has(candidate.providerKey)) continue;
    if (options.needsVision && !candidate.vision && attempts > 0) {
      // 多模态图片任务尽量优先选视觉模型，仅在无可替代视觉模型时允许尝试
      if (candidates.some((c) => c.vision && !exhaustedChannels.has(c.providerKey))) {
        continue;
      }
    }
    if (attempts >= maxAttempts) break;
    attempts += 1;

    const invokeOnce = async (formatOverride?: "json_object" | "none") => {
      const timeoutSignal = AbortSignal.timeout(options.timeoutMs ?? 90_000);
      const signal = options.signal
        ? AbortSignal.any([options.signal, timeoutSignal])
        : timeoutSignal;
      const body = buildCandidateBody(candidate, options, formatOverride);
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
        if (
          response.status === 400 &&
          options.responseFormat &&
          /response_format|json_schema|json_object/i.test(errText)
        ) {
          response = await invokeOnce("none");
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
          exhaustedChannels.add(candidate.providerKey);
          markProviderQuotaExhausted(candidate.providerKey, reason);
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
      const msg = error instanceof Error ? error.message : "网络请求失败";
      if (!firstFailure) {
        firstFailure = {
          modelId: candidate.modelId,
          label: candidate.label,
          reason: msg.slice(0, 60),
          status: 502,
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
