import { randomUUID } from "node:crypto";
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
  runwareModelIdAliases,
  runwareSaveSchema,
  runwareTestSchema,
  type RunwareCatalogModel,
  type RunwareStatus,
} from "../../../../../packages/contracts/src/runware.js";
import {
  db,
  one,
  type Row,
} from "../../../../../packages/database/src/index.js";
import { extractMessageText } from "../../ai-chat-response.js";
import { aiFetch } from "../../ai-metering.js";
import { clearProviderQuotaCooldown } from "../../ai-quota-cooldown.js";
import { audit, command, fail, parse, type Context } from "../../core.js";
import { requireAIConfiguration } from "../analytics/ai.js";
import {
  decryptSecret,
  encryptSecret,
  encryptionReady,
} from "../analytics/secrets.js";
import type { AgentInternalModel } from "./agent-models.js";

export { runwareBaseUrl, runwareChatEndpoint };
export const runwareSource = "api.runware.ai";
export const defaultRunwareChatModel = runwareAllowedModels[0].defaultModel;
export const defaultRunwareModelRef = `runware/${defaultRunwareChatModel}`;

const safeText = (value: unknown, max = 160) =>
  typeof value === "string"
    ? value.replace(/[\u0000-\u001f<>]/g, "").trim().slice(0, max)
    : "";

const iso = (value: unknown) =>
  value ? new Date(String(value)).toISOString() : null;

export const runwareReady = (s?: Row) =>
  Boolean(
    encryptionReady() && s?.enabled && s.api_key_encrypted && s.verified_at,
  );

export async function readRunwareConnection() {
  try {
    return await one(db, "SELECT * FROM public.runware_settings WHERE id=1");
  } catch {
    return undefined;
  }
}

export async function runwareConnection() {
  const s = await readRunwareConnection();
  if (!runwareReady(s)) {
    fail("RUNWARE_NOT_READY", "请管理员先启用 Runware 并同步验证连接", 503);
  }
  return s!;
}

async function readBoundedJson(
  response: Response,
  signal: AbortSignal,
  maxBytes: number,
): Promise<Row> {
  if (!response.body) {
    return fail("RUNWARE_RESPONSE_INVALID", "Runware 返回空响应", 502);
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  const aborted = () => {
    void reader.cancel().catch(() => {});
  };
  signal.addEventListener("abort", aborted, { once: true });
  try {
    while (true) {
      signal.throwIfAborted();
      const { done, value } = await reader.read();
      signal.throwIfAborted();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) {
        return fail("RUNWARE_RESPONSE_INVALID", "Runware 响应超过大小限制", 502);
      }
      chunks.push(value);
    }
    try {
      return JSON.parse(Buffer.concat(chunks).toString("utf8")) as Row;
    } catch {
      return fail("RUNWARE_RESPONSE_INVALID", "Runware 返回的数据格式无效", 502);
    }
  } finally {
    signal.removeEventListener("abort", aborted);
    void reader.cancel().catch(() => {});
    try {
      reader.releaseLock();
    } catch {
      /* 清理锁异常不覆盖原始结果 */
    }
  }
}

function normalizeModelListFromRow(s?: Row): RunwareCatalogModel[] {
  const rawList: Row[] = Array.isArray(s?.model_catalog)
    ? (s.model_catalog as Row[])
    : [];
  const verifiedMap =
    s?.verified_models && typeof s.verified_models === "object"
      ? (s.verified_models as Record<
          string,
          { verifiedAt?: string; lastLatencyMs?: number }
        >)
      : {};
  const enabled = Boolean(
    s?.enabled && s?.api_key_encrypted && encryptionReady(),
  );

  const byKey = new Map<string, RunwareCatalogModel>();
  for (const item of rawList) {
    if (!item || typeof item !== "object" || typeof item.model !== "string") {
      continue;
    }
    const model = safeText(item.model, 160);
    if (!model) continue;
    const matched = matchRunwareAllowedModel(model, safeText(item.name, 120));
    if (!matched || byKey.has(matched.key)) continue;

    const ver = verifiedMap[model];
    const verifiedAt = enabled && ver?.verifiedAt ? ver.verifiedAt : null;
    const rawBadges = Array.isArray(item.badges)
      ? item.badges.map((b) => String(b))
      : [];
    const badges: string[] = [];
    if (matched.isCodingStrong) badges.push("强推理/编程");
    if (item.isRecentActive) badges.push("近1个月活跃");
    if (rawBadges.includes("预置接入") && !verifiedAt) badges.push("预置接入");

    byKey.set(matched.key, {
      model,
      name: matched.name,
      type: "chat",
      vision: Boolean(item.vision ?? matched.vision),
      tools: item.tools !== false,
      structured: item.structured !== false,
      available: item.available !== false,
      specKey: matched.key,
      platform: matched.platform,
      isCodingStrong: matched.isCodingStrong,
      isRecentActive: Boolean(item.isRecentActive ?? true),
      frontierScore:
        typeof item.frontierScore === "number" ? item.frontierScore : undefined,
      createdAt: typeof item.createdAt === "string" ? item.createdAt : null,
      verifiedAt,
      lastLatencyMs:
        enabled && typeof ver?.lastLatencyMs === "number"
          ? ver.lastLatencyMs
          : null,
      badges,
    });
  }

  return runwareAllowedModels.flatMap((spec) => {
    const entry = byKey.get(spec.key);
    return entry ? [entry] : [];
  });
}

function view(s?: Row): RunwareStatus {
  return {
    enabled: Boolean(s?.enabled),
    endpoint: runwareBaseUrl,
    apiKeysUrl: runwareApiKeysUrl,
    apiKeyConfigured: Boolean(s?.api_key_encrypted),
    encryptionReady: encryptionReady(),
    verifiedAt: iso(s?.verified_at),
    catalogAt: iso(s?.catalog_at),
    errorNote: safeText(s?.error_note, 300),
    version: Number(s?.version || 0),
    models: s ? normalizeModelListFromRow(s) : [],
  };
}

export async function readRunware(c: Context): Promise<RunwareStatus> {
  requireAIConfiguration(c);
  return view(await readRunwareConnection());
}

export async function saveRunware(
  c: Context,
  input: unknown,
): Promise<RunwareStatus> {
  requireAIConfiguration(c);
  const b = parse(runwareSaveSchema, input);
  if (b.clearKey && b.apiKey) {
    fail("RUNWARE_KEY_INVALID", "填写与清除密钥不能同时进行", 400);
  }
  if (!encryptionReady()) {
    fail("MAIL_KEY_MISSING", "服务器尚未配置凭据加密密钥，请联系管理员", 503);
  }

  return command(c, "runware.settings", b, async (tx) => {
    await tx.$executeRawUnsafe(
      "INSERT INTO public.runware_settings(id) VALUES(1) ON CONFLICT DO NOTHING",
    );
    const old = (await one(
      tx,
      "SELECT * FROM public.runware_settings WHERE id=1 FOR UPDATE",
    ))!;
    if (old.version !== b.version) {
      fail("VERSION_CONFLICT", "配置已被修改，请刷新后重试", 409);
    }
    const key = b.clearKey
      ? null
      : b.apiKey
        ? encryptSecret(b.apiKey)
        : old.api_key_encrypted;
    if (b.enabled && !b.clearKey && !key) {
      fail("RUNWARE_KEY_MISSING", "请先填写 Runware API Key", 400);
    }

    const keyChanged = Boolean(b.clearKey || b.apiKey);
    const saved = (await one(
      tx,
      `UPDATE public.runware_settings
       SET enabled=$1,
           api_key_encrypted=$2,
           verified_at=${keyChanged ? "NULL" : "verified_at"},
           last_test_at=${keyChanged ? "NULL" : "last_test_at"},
           verified_models=${keyChanged ? "'{}'::jsonb" : "verified_models"},
           error_note='',
           version=version+1,
           updated_by=$3::bigint,
           updated_at=now()
       WHERE id=1 RETURNING *`,
      b.enabled && !b.clearKey,
      key,
      c.actor.id,
    ))!;

    await audit(
      tx,
      c,
      "RUNWARE_SETTINGS",
      "runware_settings",
      1,
      { enabled: old.enabled, configured: Boolean(old.api_key_encrypted) },
      { enabled: saved.enabled, configured: Boolean(saved.api_key_encrypted) },
    );
    return view(saved);
  }).then((res) => {
    clearProviderQuotaCooldown("runware");
    return res;
  });
}

/**
 * 解析 Runware `/v1/models` 返回列表并严格收敛至指定 11 个白名单聊天/编程模型，
 * 其余任何模型一律丢弃。
 */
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
  const s = await readRunwareConnection();
  if (!encryptionReady() || !s?.enabled || !s.api_key_encrypted) {
    fail("RUNWARE_NOT_READY", "请先启用并保存 Runware API Key", 409);
  }
  const apiKey = decryptSecret(String(s.api_key_encrypted));
  const signal = AbortSignal.timeout(25000);
  const nowMs = Date.now();

  try {
    const openAiRes = await fetch(`${runwareBaseUrl}/models`, {
      redirect: "error",
      signal,
      headers: { Authorization: `Bearer ${apiKey}` },
    });

    if (openAiRes.status === 401 || openAiRes.status === 403) {
      void openAiRes.body?.cancel().catch(() => {});
      fail(
        "RUNWARE_AUTH_FAILED",
        "Runware API Key 无效或无权访问，请核对后重试",
        401,
      );
    }

    if (!openAiRes.ok) {
      void openAiRes.body?.cancel().catch(() => {});
      fail(
        "RUNWARE_SYNC_FAILED",
        `Runware 模型目录拉取失败（HTTP ${openAiRes.status}）`,
        502,
      );
    }

    const json = await readBoundedJson(openAiRes, signal, 4 * 1024 * 1024);
    const curatedModels = normalizeRunwareOpenAiModels(json, nowMs);

    if (!curatedModels.length) {
      fail(
        "RUNWARE_SYNC_EMPTY",
        "Runware 当前账号未返回指定的 11 个白名单模型（Gemini 4 / Claude 5 / GPT-6.2 / DeepSeek V4），请核对型号权限",
        502,
      );
    }

    const saved = await one(
      db,
      `UPDATE public.runware_settings
       SET verified_at=now(),
           catalog_at=now(),
           model_catalog=$2::jsonb,
           error_note=''
       WHERE id=1 AND enabled AND version=$1
       RETURNING *`,
      s.version,
      JSON.stringify(curatedModels),
    );
    if (!saved) {
      fail("VERSION_CONFLICT", "配置已变更，请重新同步", 409);
    }
    clearProviderQuotaCooldown("runware");
    return view(saved);
  } catch (error) {
    const note =
      error instanceof Error
        ? safeText(error.message, 200)
        : "Runware 目录同步失败";
    await one(
      db,
      "UPDATE public.runware_settings SET error_note=$2 WHERE id=1 AND version=$1 RETURNING id",
      s.version,
      note,
    ).catch(() => {});
    throw error;
  }
}

export async function testRunwareModel(
  c: Context,
  input: unknown,
): Promise<RunwareStatus> {
  requireAIConfiguration(c);
  const b = parse(runwareTestSchema, input);
  const s = await readRunwareConnection();
  if (!encryptionReady() || !s?.enabled || !s.api_key_encrypted) {
    fail("RUNWARE_NOT_READY", "请先启用并保存 Runware API Key", 409);
  }
  const catalogList = normalizeModelListFromRow(s);
  const target = catalogList.find((m) => m.model === b.model);
  if (!target || !target.available || !matchRunwareAllowedModel(target.model, target.name)) {
    fail(
      "RUNWARE_MODEL_UNAVAILABLE",
      "仅支持验证指定的 11 个 Runware 白名单聊天/编程模型，请先同步目录",
      400,
    );
  }

  const claim = await one(
    db,
    `UPDATE public.runware_settings SET last_test_at=now()
     WHERE id=1 AND version=$1 AND (last_test_at IS NULL OR last_test_at<now()-interval '2 seconds')
     RETURNING id`,
    s.version,
  );
  if (!claim) {
    fail("RUNWARE_TEST_BUSY", "请稍候再验证，未重复提交", 409);
  }

  const apiKey = decryptSecret(String(s.api_key_encrypted));
  const startedAt = Date.now();
  const signal = AbortSignal.timeout(45000);

  try {
    const spec = matchRunwareAllowedModel(target.model, target.name);
    const candidateIds = runwareModelIdAliases(target.model, spec).slice(0, 2);
    let effectiveModel = target.model;
    let passed = false;
    let lastStatus = 0;

    for (let i = 0; i < candidateIds.length; i++) {
      const candidateId = candidateIds[i];
      const nonce = randomUUID().slice(0, 8);
      const res = await aiFetch("assistant_chat", runwareChatEndpoint, {
        method: "POST",
        redirect: "error",
        signal,
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(
          runwareChatBody({
            model: candidateId,
            max_tokens: 64,
            messages: [
              {
                role: "user",
                content: `Reply with exactly this token: ${nonce}`,
              },
            ],
          }),
        ),
      });
      if (!res.ok) {
        lastStatus = res.status;
        void res.body?.cancel().catch(() => {});
        if ((res.status === 400 || res.status === 404) && i + 1 < candidateIds.length) {
          continue;
        }
        if (res.status === 404) {
          fail(
            "RUNWARE_TEST_FAILED",
            `Runware 上游暂未开放此型号（${target.name}，HTTP 404），请等待 Runware 开放后再试`,
            502,
          );
        }
        fail(
          "RUNWARE_TEST_FAILED",
          `Runware 验证失败（HTTP ${res.status}），请核对密钥权限与额度`,
          502,
        );
      }
      const payload = await readBoundedJson(res, signal, 256 * 1024);
      const content = extractMessageText(payload?.choices?.[0]?.message);
      if (typeof content !== "string" || !content.includes(nonce)) {
        fail("RUNWARE_TEST_FAILED", "模型返回内容未通过校验，未标记已验证", 502);
      }
      effectiveModel = candidateId;
      passed = true;
      break;
    }

    if (!passed) {
      fail(
        "RUNWARE_TEST_FAILED",
        `Runware 上游暂未开放此型号（${target.name}，HTTP ${lastStatus || 404}），请等待 Runware 开放后再试`,
        502,
      );
    }

    const latencyMs = Math.max(1, Date.now() - startedAt);
    const verifiedModels =
      s.verified_models && typeof s.verified_models === "object"
        ? { ...(s.verified_models as Record<string, unknown>) }
        : {};
    if (effectiveModel !== target.model) {
      delete verifiedModels[target.model];
    }
    verifiedModels[effectiveModel] = {
      verifiedAt: new Date().toISOString(),
      latencyMs,
    };

    const nextCatalog = catalogList.map((entry) =>
      entry.model === target.model || (spec && entry.specKey === spec.key)
        ? {
            ...entry,
            model: effectiveModel,
            badges: (entry.badges || []).filter((badge) => badge !== "预置接入"),
          }
        : entry,
    );

    const updated = await one(
      db,
      `UPDATE public.runware_settings
       SET verified_at=COALESCE(verified_at, now()),
           verified_models=$2::jsonb,
           model_catalog=$3::jsonb,
           error_note=''
       WHERE id=1 AND version=$1
       RETURNING *`,
      s.version,
      JSON.stringify(verifiedModels),
      JSON.stringify(nextCatalog),
    );
    if (!updated) {
      fail("VERSION_CONFLICT", "配置已变更，请重新验证", 409);
    }
    clearProviderQuotaCooldown("runware");
    return view(updated);
  } catch (error) {
    const note =
      error instanceof Error ? safeText(error.message, 200) : "Runware 模型验证失败";
    await one(
      db,
      "UPDATE public.runware_settings SET error_note=$2 WHERE id=1 AND version=$1 RETURNING id",
      s.version,
      note,
    ).catch(() => {});
    throw error;
  }
}

/** 将当前 Runware 连接状态转换为统一内部模型候选列表；未同步目录时仍提供 11 个标准白名单型号用于选型展示 */
export function runwareCatalogCandidates(s?: Row): AgentInternalModel[] {
  const ready = runwareReady(s);
  const normalized = s ? normalizeModelListFromRow(s) : [];
  const items = normalized.filter((m) => m.available);
  if (items.length) {
    const sorted = [...items].sort((a, b) => {
      const aPresetOnly =
        Boolean(a.badges?.includes("预置接入")) && !a.verifiedAt ? 1 : 0;
      const bPresetOnly =
        Boolean(b.badges?.includes("预置接入")) && !b.verifiedAt ? 1 : 0;
      return aPresetOnly - bPresetOnly;
    });
    return sorted.map((m) => ({
      id: "runware/" + m.model,
      actual: m.model,
      provider: "runware" as const,
      name: m.name + " · Runware",
      displayName: m.name + " · Runware",
      vision: m.vision,
      pdf: false,
      structured: m.structured,
      parameters: [
        ...(m.tools ? ["tools", "tool_choice"] : []),
        ...(m.structured ? ["structured_outputs", "response_format"] : []),
      ],
      chatOnly: !m.tools || !m.structured,
      chatVerifiedAt: ready ? m.verifiedAt || iso(s?.verified_at) : null,
    }));
  }
  return runwareAllowedModels.map((spec) => ({
    id: `runware/${spec.defaultModel}`,
    actual: spec.defaultModel,
    provider: "runware" as const,
    name: `${spec.name} · Runware`,
    displayName: `${spec.name} · Runware`,
    vision: spec.vision,
    pdf: false,
    structured: true,
    parameters: [
      "tools",
      "tool_choice",
      "structured_outputs",
      "response_format",
    ],
    chatOnly: false,
    chatVerifiedAt: ready ? iso(s?.verified_at) : null,
  }));
}

export async function runwareModelCandidates(): Promise<AgentInternalModel[]> {
  const s = await readRunwareConnection();
  if (!runwareReady(s)) return [];
  return runwareCatalogCandidates(s);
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
  s: Row,
  body: Row,
  signal: AbortSignal,
  feature: AiFeatureId = "assistant_chat",
): Promise<Response> {
  const current = await readRunwareConnection();
  if (!current || current.version !== s.version || !runwareReady(current)) {
    fail("RUNWARE_NOT_READY", "Runware 连接已变更或未验证，未提交请求", 409);
  }
  const requested = String(body.model || "").trim();
  const allowed = normalizeModelListFromRow(current).find(
    (m) => m.model === requested && m.available,
  );
  if (!allowed && !matchRunwareAllowedModel(requested)) {
    fail("RUNWARE_MODEL_UNAVAILABLE", "该型号不在 Runware 允许的白名单内", 409);
  }
  const apiKey = decryptSecret(String(current.api_key_encrypted));
  const sendChat = (payload: Row) =>
    aiFetch(feature, runwareChatEndpoint, {
      method: "POST",
      redirect: "error",
      signal,
      headers: {
        Authorization: "Bearer " + apiKey,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(runwareChatBody(payload)),
    });

  let currentBody: Row = body;
  let res = await sendChat(currentBody);
  if (!res.ok && (res.status === 400 || res.status === 422)) {
    const errPreview =
      typeof res.clone === "function"
        ? (await res.clone().text().catch(() => "")).slice(0, 1024)
        : "";
    const needsCompletionTokens =
      /max_completion_tokens|unsupported parameter:\s*['"]?max_tokens['"]?/i.test(
        errPreview,
      );
    if (
      needsCompletionTokens &&
      currentBody.max_tokens !== undefined &&
      currentBody.max_completion_tokens === undefined
    ) {
      void res.body?.cancel().catch(() => {});
      const { max_tokens: maxTokensValue, ...rest } = currentBody;
      currentBody = { ...rest, max_completion_tokens: maxTokensValue };
      res = await sendChat(currentBody);
    }
    if (
      !res.ok &&
      (res.status === 400 || res.status === 422) &&
      currentBody.reasoning_effort !== undefined
    ) {
      void res.body?.cancel().catch(() => {});
      const { reasoning_effort: _ignored, ...withoutReasoning } = currentBody;
      currentBody = withoutReasoning;
      res = await sendChat(currentBody);
    }
  }
  if (!res.ok && res.status === 404 && allowed?.badges?.includes("预置接入")) {
    const spec = matchRunwareAllowedModel(requested);
    const fallbackAlias = spec
      ? runwareModelIdAliases(requested, spec).find((id) => id !== requested)
      : undefined;
    if (fallbackAlias) {
      void res.body?.cancel().catch(() => {});
      return sendChat({ ...currentBody, model: fallbackAlias });
    }
  }
  return res;
}
