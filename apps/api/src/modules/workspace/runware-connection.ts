import type { AiFeatureId } from "../../../../../packages/contracts/src/ai-management.js";
import {
  evaluateFrontierChatModel,
  parseModelTimestampMs,
} from "../../../../../packages/contracts/src/frontier-chat-models.js";
import {
  deriveRunwareFallbackModelId,
  matchRunwareAllowedModel,
  runwareAllowedModels,
  runwareApiKeysUrl,
  runwareBaseUrl,
  runwareChatEndpoint,
  type RunwareCatalogModel,
  type RunwareStatus,
} from "../../../../../packages/contracts/src/runware.js";
import type { Row } from "../../../../../packages/database/src/index.js";
import { fail, type Context } from "../../core.js";
import { requireAIConfiguration } from "../analytics/ai.js";
import { encryptionReady } from "../analytics/secrets.js";
import type { AgentInternalModel } from "./agent-models.js";

export { runwareBaseUrl, runwareChatEndpoint };
export const runwareSource = "api.runware.ai";
export const defaultRunwareChatModel = runwareAllowedModels[0].defaultModel;
export const defaultRunwareModelRef = `runware/${defaultRunwareChatModel}`;

const RUNWARE_DISABLED_MSG =
  "Runware 渠道及所有模型已移除，请在算力渠道中使用 AiHubMix 等算力中转站";

const safeText = (value: unknown, max = 160) =>
  typeof value === "string"
    ? value.replace(/[\u0000-\u001f<>]/g, "").trim().slice(0, max)
    : "";

/** Runware 渠道已彻底停用，恒返回未就绪 */
export const runwareReady = (_s?: Row) => false;

/** Runware 渠道已停用，不再读取旧连接 */
export async function readRunwareConnection(): Promise<Row | undefined> {
  return undefined;
}

export async function runwareConnection(): Promise<Row> {
  fail("RUNWARE_DISABLED", RUNWARE_DISABLED_MSG, 409);
  throw new Error("unreachable");
}

export async function readRunware(c: Context): Promise<RunwareStatus> {
  requireAIConfiguration(c);
  return {
    enabled: false,
    endpoint: runwareBaseUrl,
    apiKeysUrl: runwareApiKeysUrl,
    apiKeyConfigured: false,
    encryptionReady: encryptionReady(),
    verifiedAt: null,
    catalogAt: null,
    errorNote: RUNWARE_DISABLED_MSG,
    version: 0,
    models: [],
  };
}

export async function saveRunware(
  c: Context,
  _input: unknown,
): Promise<RunwareStatus> {
  requireAIConfiguration(c);
  fail("RUNWARE_DISABLED", RUNWARE_DISABLED_MSG, 409);
  throw new Error("unreachable");
}

/** 保留历史纯解析辅助函数以兼容旧工具引用 */
export function normalizeRunwareOpenAiModels(
  payload: unknown,
  nowMs = Date.now(),
): RunwareCatalogModel[] {
  const raw = payload as Row;
  const list: Row[] = Array.isArray(raw?.data)
    ? raw.data
    : Array.isArray(raw?.models)
      ? raw.models
      : [];
  const matchedByKey = new Map<string, RunwareCatalogModel>();
  list.forEach((item, idx) => {
    const model = safeText(item?.id || item?.model || item?.air, 160);
    if (
      !model ||
      model.includes("://") ||
      model.includes("..") ||
      item?.deprecated === true ||
      item?.available === false
    ) {
      return;
    }
    const rawName = safeText(item?.display_name || item?.name, 120);
    const spec = matchRunwareAllowedModel(model, rawName);
    if (!spec || matchedByKey.has(spec.key)) return;
    const inputModalities = Array.isArray(item?.architecture?.input_modalities)
      ? item.architecture.input_modalities
      : Array.isArray(item?.input_modalities)
        ? item.input_modalities
        : undefined;
    const params: unknown[] = Array.isArray(item?.supported_parameters)
      ? item.supported_parameters
      : [];
    const vision =
      spec.vision ||
      Boolean(item?.vision) ||
      Boolean(inputModalities?.some((m: unknown) => /image/i.test(String(m))));
    const tools =
      params.length === 0 ||
      params.includes("tools") ||
      params.includes("function_calling");
    const structured =
      params.length === 0 ||
      params.includes("structured_outputs") ||
      params.includes("response_format");
    const createdMs = parseModelTimestampMs(
      item?.created ?? item?.created_at ?? item?.released_at,
    );
    const ev = evaluateFrontierChatModel({
      modelId: model,
      name: spec.name,
      createdAt: createdMs,
      popularityRank: idx,
      vision,
      tools,
      structured,
      nowMs,
    });
    const badges: string[] = [];
    if (spec.isCodingStrong) badges.push("强推理/编程");
    if (ev.isRecentActive) badges.push("近1个月活跃");
    matchedByKey.set(spec.key, {
      model,
      name: spec.name,
      type: "chat",
      vision,
      tools,
      structured,
      available: true,
      specKey: spec.key,
      platform: spec.platform,
      isCodingStrong: spec.isCodingStrong,
      isRecentActive: ev.isRecentActive || true,
      frontierScore: ev.frontierScore,
      createdAt: createdMs ? new Date(createdMs).toISOString() : null,
      badges,
    });
  });
  if (matchedByKey.size > 0) {
    const existingList = [...matchedByKey.values()];
    for (const spec of runwareAllowedModels) {
      if (matchedByKey.has(spec.key)) continue;
      const fallbackModel = deriveRunwareFallbackModelId(spec, existingList);
      const ev = evaluateFrontierChatModel({
        modelId: fallbackModel,
        name: spec.name,
        popularityRank: runwareAllowedModels.indexOf(spec),
        vision: spec.vision,
        tools: true,
        structured: true,
        nowMs,
      });
      const badges: string[] = [];
      if (spec.isCodingStrong) badges.push("强推理/编程");
      badges.push("近1个月活跃", "预置接入");
      matchedByKey.set(spec.key, {
        model: fallbackModel,
        name: spec.name,
        type: "chat",
        vision: spec.vision,
        tools: true,
        structured: true,
        available: true,
        specKey: spec.key,
        platform: spec.platform,
        isCodingStrong: spec.isCodingStrong,
        isRecentActive: true,
        frontierScore: ev.frontierScore,
        createdAt: null,
        badges,
      });
    }
  }
  return runwareAllowedModels.flatMap((spec) => {
    const entry = matchedByKey.get(spec.key);
    return entry ? [entry] : [];
  });
}

export async function syncRunwareModels(c: Context): Promise<RunwareStatus> {
  requireAIConfiguration(c);
  fail("RUNWARE_DISABLED", RUNWARE_DISABLED_MSG, 409);
  throw new Error("unreachable");
}

export async function testRunwareModel(
  c: Context,
  _input: unknown,
): Promise<
  RunwareStatus & { ok: boolean; model: string; latencyMs: number; verifiedAt: string }
> {
  requireAIConfiguration(c);
  fail("RUNWARE_DISABLED", RUNWARE_DISABLED_MSG, 409);
  throw new Error("unreachable");
}

/** Runware 渠道模型已全部移除，恒返回空列表 */
export function runwareCatalogCandidates(_s?: Row): AgentInternalModel[] {
  return [];
}

/** Runware 渠道模型已全部移除，恒返回空列表 */
export async function runwareModelCandidates(): Promise<AgentInternalModel[]> {
  return [];
}

/** 判断模型是否需要使用 max_completion_tokens 替代 max_tokens（OpenAI GPT-5/GPT-6 与 o1/o3/o4 推理系列） */
export function usesMaxCompletionTokens(modelId: string): boolean {
  const normalized = String(modelId || "").trim().toLowerCase();
  if (!normalized) return false;
  return /(?:^|[:/._-])(?:openai[:/._@-]?(?:gpt[:/._@-]?[56]\b|o[134])|gpt[:/._@-]?[56]\b|o[134](?:[:/._@-]|$))/i.test(
    normalized,
  );
}

const RUNWARE_CHAT_FIELDS = [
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
] as const;

export function runwareChatBody(body: Row): Row {
  const result: Row = {
    ...Object.fromEntries(
      RUNWARE_CHAT_FIELDS.filter((k) => body[k] !== undefined).map((k) => [
        k,
        body[k],
      ]),
    ),
    stream: false,
  };
  if (result.max_completion_tokens !== undefined) {
    delete result.max_tokens;
  } else if (
    result.max_tokens !== undefined &&
    usesMaxCompletionTokens(String(result.model || ""))
  ) {
    result.max_completion_tokens = result.max_tokens;
    delete result.max_tokens;
  }
  return result;
}

export async function postRunwareChat(
  _s: Row,
  _body: Row,
  _signal: AbortSignal,
  _feature: AiFeatureId = "assistant_chat",
): Promise<Response> {
  fail("RUNWARE_DISABLED", RUNWARE_DISABLED_MSG, 409);
  throw new Error("unreachable");
}
