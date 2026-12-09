import type { AiFeatureId } from "../../../packages/contracts/src/ai-management.js";
import { db, one, rows, type Row } from "../../../packages/database/src/index.js";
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
  matchesAgentModel,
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
  readRunwareConnection,
  runwareChatBody,
  runwareChatEndpoint,
  runwareReady,
  usesMaxCompletionTokens,
} from "./modules/workspace/runware-connection.js";
import { evaluateFrontierChatModel } from "../../../packages/contracts/src/frontier-chat-models.js";
import { matchRunwareAllowedModel } from "../../../packages/contracts/src/runware.js";
import { isAiHubMixBaseUrl } from "../../../packages/contracts/src/smart-models.js";

export type ChatProviderKind =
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
  reasoningEffort?: "none" | "low" | "medium" | "high";
  /** 优先选择高性价比模型回退（将 Claude Opus / Fable 等超昂贵旗舰置于队尾兜底） */
  preferCostEffective?: boolean;
  timeoutMs?: number;
  totalBudgetMs?: number;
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

const MAX_RESPONSE_BYTES = 360_000;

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

/** 判断系统中是否至少配置并启用了任意一条可用聊天模型渠道（OpenRouter / AgentAI 聊天 / 百炼聊天均已停用，仅看 Runware / Relay） */
export async function hasAnyReadyChatChannel(): Promise<boolean> {
  if (!encryptionReady()) return false;
  const [relay, runware] = await Promise.all([
    safeOne(
      "SELECT 1 FROM public.ai_relay_stations WHERE enabled AND api_key_encrypted IS NOT NULL LIMIT 1",
    ),
    safeOne(
      "SELECT 1 FROM public.runware_settings WHERE id=1 AND enabled AND api_key_encrypted IS NOT NULL AND verified_at IS NOT NULL",
    ),
  ]);
  return Boolean(relay || runware);
}

/**
 * 收集全站当前所有已连接且未禁用的聊天/多模态模型候选（Runware / Relay）。
 * 已移除的 OpenRouter、AgentAI 聊天/音频与百炼聊天均不再纳入。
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
} = {}): Promise<QuotaChatCandidate[]> {
  if (!encryptionReady()) return [];

  const allow = options.allowProviders;
  const excludedIds = new Set(options.excludedModelIds || []);
  const exhaustedProviders = new Set(options.exhaustedProviders || []);
  const candidates: QuotaChatCandidate[] = [];

  const [relayRows, runwareRow] =
    await Promise.all([
      !allow || allow.has("relay")
        ? safeRows(
            "SELECT *, id::text AS id FROM public.ai_relay_stations WHERE enabled AND api_key_encrypted IS NOT NULL",
          )
        : Promise.resolve([]),
      !allow || allow.has("runware")
        ? readRunwareConnection()
        : Promise.resolve(undefined),
    ]);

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
         isAiHubMix: isAiHubMixBaseUrl(baseUrl),
         internalModel,
      });
    }
  }

  // 4. 阿里云百炼聊天模型已停用（百炼/百炼北京仅保留实时语音与复刻配音）

  // 5. Runware 渠道（覆盖聊天与编程强能力模型）
  if (runwareReady(runwareRow)) {
    const apiKey = decryptSecret(String(runwareRow!.api_key_encrypted));
    const cooling = isProviderCoolingDown("runware", runwareRow!.updated_at);
    const verifiedMap =
      runwareRow!.verified_models && typeof runwareRow!.verified_models === "object"
        ? (runwareRow!.verified_models as Record<string, { verifiedAt?: string | null }>)
        : {};
    const catalog = Array.isArray(runwareRow!.model_catalog)
      ? (runwareRow!.model_catalog as Row[])
      : [];
    const rwList = catalog.length
      ? catalog
      : options.preferredModel?.provider === "runware"
        ? [
            {
              model: options.preferredModel.actual,
              name:
                options.preferredModel.displayName || options.preferredModel.name,
              type: "chat",
              vision: options.preferredModel.vision,
              tools: options.preferredModel.parameters.includes("tools"),
              structured: options.preferredModel.structured,
              available: true,
            },
          ]
        : [];
    for (const m of rwList) {
      if (m.type !== "chat" || m.available === false) continue;
      const modelId = String(m.model || "").trim();
      if (!modelId) continue;
      const spec = matchRunwareAllowedModel(modelId, String(m.name || ""));
      if (!spec) continue;
      const hasTools = m.tools !== false;
      const hasStructured = m.structured !== false;
      const parameters = [
        ...(hasTools ? ["tools", "tool_choice"] : []),
        ...(hasStructured ? ["structured_outputs", "response_format"] : []),
      ];
      const verifiedAt =
        verifiedMap[modelId]?.verifiedAt ||
        (runwareRow!.verified_at ? new Date(runwareRow!.verified_at).toISOString() : null);
      const presetOnly = Boolean(
        Array.isArray(m.badges) &&
          m.badges.includes("预置接入") &&
          !verifiedMap[modelId]?.verifiedAt,
      );
      const internalModel: AgentInternalModel = {
        id: `runware/${modelId}`,
        actual: modelId,
        provider: "runware",
        name: `${spec.name} · Runware`,
        displayName: `${spec.name} · Runware`,
        vision: Boolean(m.vision ?? spec.vision),
        pdf: false,
        structured: hasStructured,
        parameters,
        chatOnly: !hasTools || !hasStructured,
        chatVerifiedAt: verifiedAt,
      };
      candidates.push({
        id: internalModel.id,
        provider: "runware",
        providerKey: "runware",
        modelId,
        label: `${spec.name}（Runware）`,
        endpoint: runwareChatEndpoint,
        apiKey,
        vision: internalModel.vision,
        structured: internalModel.structured,
        tools: hasTools,
        parameters,
        coolingDown: cooling,
        verified: Boolean(verifiedAt),
        presetOnly,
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

  const costTier = (modelId: string): number => {
    const lower = modelId.toLowerCase();
    if (/(?:argon|hydrogen|flash|mini|nano|haiku|lite)/i.test(lower)) return 0;
    if (/(?:sol|sonnet|neon|deepseek)/i.test(lower)) return 1;
    if (/(?:opus|fable)/i.test(lower)) return 3;
    return 2;
  };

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
      const tierDiff = costTier(a.modelId) - costTier(b.modelId);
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
  return {
    ...Object.fromEntries(
      RELAY_FIELDS.filter((k) => base[k] !== undefined).map((k) => [k, base[k]]),
    ),
    ...(reasoningEffort ? { reasoning_effort: reasoningEffort } : {}),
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
    preferCostEffective: options.preferCostEffective,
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
  const perAttemptTimeoutMs = options.timeoutMs ?? 90_000;
  const deadline =
    options.totalBudgetMs && options.totalBudgetMs > 0
      ? Date.now() + options.totalBudgetMs
      : undefined;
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
