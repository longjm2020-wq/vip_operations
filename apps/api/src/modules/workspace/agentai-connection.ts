import {
  db,
  one,
  rows,
  type Row,
  type Tx,
} from "../../../../../packages/database/src/index.js";
import {
  agentaiBaseUrl,
  agentaiModelName,
  agentaiSaveSchema,
  type AgentAiCatalogModel,
  type AgentAiModel,
  type AgentAiStatus,
  type AgentAiModelPricing,
  type AgentAiPriceChannel,
} from "../../../../../packages/contracts/src/agentai.js";
import {
  agentaiAllowedModels,
  canonicalAgentAiModel,
  isAllowedAgentAiModel,
} from "../../../../../packages/contracts/src/agentai-policy.js";
import type { AiFeatureId } from "../../../../../packages/contracts/src/ai-management.js";
import { audit, command, fail, parse, type Context } from "../../core.js";
import { clearProviderQuotaCooldown } from "../../ai-quota-cooldown.js";
import { requireAIConfiguration } from "../analytics/ai.js";
import {
  decryptSecret,
  encryptSecret,
  encryptionReady,
} from "../analytics/secrets.js";
import { agentaiCatalogSnapshot } from "./agentai-catalog.js";

export { agentaiBaseUrl };
export const agentaiEndpoint = agentaiBaseUrl + "/chat/completions";
export const agentaiSource = "agentai.token6688.com";
const iso = (value: unknown) =>
  value ? new Date(String(value)).toISOString() : null;
export const agentaiReady = (s?: Row) =>
  Boolean(
    encryptionReady() && s?.enabled && s.api_key_encrypted && s.verified_at,
  );
export const readAgentAiConnection = () =>
  one(db, "SELECT * FROM public.agentai_settings WHERE id=1");
export async function agentaiConnection() {
  const s = await readAgentAiConnection();
  if (!agentaiReady(s))
    fail("AGENTAI_NOT_READY", "请管理员先启用 AgentAI 并验证目录连接", 503);
  return s!;
}

/** Fixed endpoints only. Neither a model name nor provider data can select a URL. */
async function readJson(
  response: Response,
  signal: AbortSignal,
  maxBytes: number,
) {
  if (!response.body)
    fail("AGENTAI_RESPONSE_INVALID", "AgentAI 返回空响应", 502);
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
      if (size > maxBytes)
        fail("AGENTAI_RESPONSE_INVALID", "AgentAI 响应超过大小限制", 502);
      chunks.push(value);
    }
    try {
      return JSON.parse(Buffer.concat(chunks).toString("utf8")) as Row;
    } catch {
      fail("AGENTAI_RESPONSE_INVALID", "AgentAI 返回的数据格式无效", 502);
    }
  } finally {
    signal.removeEventListener("abort", aborted);
    void reader.cancel().catch(() => {});
    try {
      reader.releaseLock();
    } catch {
      /* cleanup never replaces the failure */
    }
  }
}
function httpFailure(response: Response) {
  void response.body?.cancel().catch(() => {});
  fail(
    "AGENTAI_REQUEST_FAILED",
    `AgentAI 请求失败（HTTP ${response.status}），请核对连接、权限与额度`,
    502,
  );
}
const safeNote = (error: unknown) => {
  const code = (
    error as { getResponse?: () => { error?: { code?: string } } }
  )?.getResponse?.()?.error?.code;
  return code === "VERSION_CONFLICT"
    ? "配置已变更，本次结果未用于新连接"
    : code === "AGENTAI_MODEL_MISMATCH"
      ? "返回型号与请求不一致，未验证通过"
      : code === "AGENTAI_RESPONSE_INCOMPLETE"
        ? "响应缺少可核对的请求标识，未验证通过"
        : code === "AGENTAI_CAPABILITY_UNVERIFIED"
          ? "未返回所要求的能力验证结果"
          : "AgentAI 验证未完成，请核对连接、权限与额度；未自动重试";
};
const catalogModalities = new Set(["image", "video"]);

function catalog(s?: Row): AgentAiCatalogModel[] {
  const models: AgentAiCatalogModel[] =
    s?.catalog_at && Array.isArray(s.model_catalog)
      ? s.model_catalog
      : agentaiCatalogSnapshot;
  const seen = new Set<string>();
  return models.flatMap((m) => {
    if (!m || typeof m !== "object" || m.available !== true) return [];
    if (typeof m.type !== "string" || !catalogModalities.has(m.type)) return [];
    const model = canonicalAgentAiModel(m.model);
    if (!model || !isAllowedAgentAiModel(model, m.type) || seen.has(model))
      return [];
    const policy = agentaiAllowedModels.find((item) => item.model === model);
    if (policy && policy.type !== m.type) return [];
    seen.add(model);
    return [
      {
        ...m,
        model,
        publicId: policy?.publicId || safeText(m.publicId, 120) || model,
        name: policy?.name || safeText(m.name, 100) || model,
      },
    ];
  });
}
async function modelsView(
  s: Row,
  connection: Tx = db,
): Promise<AgentAiModel[]> {
  const checks = await rows(
    connection,
    "SELECT * FROM public.agentai_model_verifications WHERE settings_version=$1",
    s.version,
  );
  return catalog(s).map((m) => {
    const check = checks.find((v) => v.model === m.model);
    const enabled = agentaiReady(s);
    const tools = enabled && !!check?.tools_verified_at;
    const structured = enabled && !!check?.structured_verified_at;
    return {
      ...m,
      pricing: Array.isArray(s.model_prices)
        ? s.model_prices.find((p: Row) => p.model === m.model)?.pricing || null
        : null,
      id: "agentai/" + m.model,
      pdf: false,
      parameters: [
        ...(tools ? ["tools", "tool_choice"] : []),
        ...(structured ? ["structured_outputs", "response_format"] : []),
      ],
      chatVerifiedAt: enabled ? iso(check?.chat_verified_at) : null,
      toolsVerifiedAt: tools ? iso(check?.tools_verified_at) : null,
      structuredVerifiedAt: structured
        ? iso(check?.structured_verified_at)
        : null,
    };
  });
}
async function view(s: Row, connection: Tx = db): Promise<AgentAiStatus> {
  return {
    enabled: s.enabled,
    endpoint: agentaiBaseUrl,
    apiKeyConfigured: !!s.api_key_encrypted,
    encryptionReady: encryptionReady(),
    verifiedAt: iso(s.verified_at),
    errorNote: s.error_note,
    version: s.version,
    catalogAt: iso(s.catalog_at),
    models: await modelsView(s, connection),
    pricesAt: iso(s.prices_at),
    pricesGeneratedAt: iso(s.prices_generated_at),
    pricesErrorNote: s.prices_error_note || "",
    strategy: "balanced",
  };
}
export async function readAgentAi(c: Context) {
  requireAIConfiguration(c);
  return view((await readAgentAiConnection())!);
}
export async function saveAgentAi(
  c: Context,
  input: unknown,
): Promise<AgentAiStatus> {
  requireAIConfiguration(c);
  const b = parse(agentaiSaveSchema, input);
  if (b.clearKey && b.apiKey)
    fail("AGENTAI_KEY_INVALID", "填写与清除密钥不能同时进行", 400);
  return command(c, "agentai.settings", b, async (tx) => {
    const old = (await one(
      tx,
      "SELECT * FROM public.agentai_settings WHERE id=1 FOR UPDATE",
    ))!;
    if (old.version !== b.version)
      fail("VERSION_CONFLICT", "连接已被更新，请刷新后重试", 409);
    const key = b.clearKey
      ? null
      : b.apiKey
        ? encryptSecret(b.apiKey)
        : old.api_key_encrypted;
    if (b.enabled && !b.clearKey && !key)
      fail("AGENTAI_KEY_MISSING", "请先填写 AgentAI API Key", 400);
    const saved = (await one(
      tx,
      `UPDATE public.agentai_settings SET enabled=$1,api_key_encrypted=$2,
      verified_at=NULL,last_test_at=NULL,error_note='',model_prices='[]'::jsonb,prices_at=NULL,prices_generated_at=NULL,prices_etag=NULL,prices_error_note='',prices_refresh_started_at=NULL,version=version+1,updated_by=$3::bigint,updated_at=now()
      WHERE id=1 RETURNING *`,
      b.enabled && !b.clearKey,
      key,
      c.actor.id,
    ))!;
    await audit(
      tx,
      c,
      "AGENTAI_SETTINGS",
      "agentai_settings",
      1,
      { enabled: old.enabled, configured: !!old.api_key_encrypted },
      { enabled: saved.enabled, configured: !!saved.api_key_encrypted },
    );
    return view(saved, tx);
  }).then((result) => {
    clearProviderQuotaCooldown("agentai");
    return result;
  });
}

/** Imported public metadata proves only the advertised modalities, never tools/schema support. */
export function normalizeAgentAiCatalog(
  payload: unknown,
  allowed?: Set<string>,
): AgentAiCatalogModel[] {
  const entries = (payload as Row)?.models;
  if (!Array.isArray(entries) || entries.length > 1000)
    fail("AGENTAI_RESPONSE_INVALID", "AgentAI 模型目录格式无效", 502);
  const seen = new Set<string>();
  return entries.flatMap((m: Row) => {
    const parsed = agentaiModelName.safeParse(m?.id);
    if (
      !parsed.success ||
      m.deprecated ||
      m.available !== true ||
      seen.has(parsed.data)
    )
      return [];
    if (
      typeof m.category !== "string" ||
      !catalogModalities.has(m.category) ||
      !/^[a-z_-]{1,30}$/.test(m.category)
    )
      return [];
    const model = canonicalAgentAiModel(parsed.data);
    if (!model || !isAllowedAgentAiModel(model, m.category) || seen.has(model))
      return [];
    const policy = agentaiAllowedModels.find((item) => item.model === model);
    if (policy && policy.type !== m.category) return [];
    const publicId =
      policy?.publicId || safeText(m.public_id, 120) || model;
    if (
      allowed &&
      !allowed.has(model) &&
      !allowed.has(publicId) &&
      !allowed.has(parsed.data)
    )
      return [];
    seen.add(model);
    return [
      {
        model,
        publicId,
        name:
          policy?.name ||
          safeText(m.display_name_zh || m.display_name || m.name || model, 100) ||
          model,
        type: m.category,
        vision:
          Array.isArray(m.capabilities) && m.capabilities.includes("vision"),
        available: true,
        billingMode: safeText(m.billing_mode, 40),
        billingUnit: safeText(m.billing_unit, 40),
        paramSchema: sanitizeAgentAiParamSchema(m.param_schema),
      },
    ];
  });
}
function safeText(value: unknown, max = 100) {
  return typeof value === "string"
    ? value.replace(/[\u0000-\u001f<>]/g, "").slice(0, max)
    : "";
}
/** Keep conditional provider schemas intact while bounding untrusted JSON. */
export function sanitizeAgentAiParamSchema(
  value: unknown,
): Record<string, unknown> {
  let budget = 12000;
  const clean = (v: unknown, depth: number): unknown => {
    if (--budget < 0 || depth > 10) return undefined;
    if (v === null || typeof v === "boolean") return v;
    if (typeof v === "number") return Number.isFinite(v) ? v : undefined;
    if (typeof v === "string") return safeText(v, 4000);
    if (Array.isArray(v))
      return v.slice(0, 150).map((item) => clean(item, depth + 1));
    if (v && typeof v === "object")
      return Object.fromEntries(
        Object.entries(v)
          .slice(0, 150)
          .flatMap(([key, item]) =>
            !["__proto__", "constructor", "prototype"].includes(key) &&
            key.length <= 100
              ? [[key, clean(item, depth + 1)]]
              : [],
          ),
      );
    return undefined;
  };
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return clean(value, 0) as Record<string, unknown>;
}

type StoredPrice = { model: string; pricing: AgentAiModelPricing };
const nonnegative = (v: unknown) =>
  typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : null;
const safeDate = (v: unknown) =>
  typeof v === "string" && Number.isFinite(Date.parse(v))
    ? new Date(v).toISOString()
    : null;
export function normalizeAgentAiPrices(payload: unknown): StoredPrice[] {
  const p = payload as Row;
  if (!Array.isArray(p?.models) || p.models.length > 1000)
    fail("AGENTAI_PRICES_INVALID", "AgentAI 价格目录格式无效", 502);
  const seen = new Set<string>();
  return p.models.flatMap((m: Row) => {
    const model = canonicalAgentAiModel(m.name);
    if (!model || seen.has(model) || !Array.isArray(m.channel_groups))
      return [];
    seen.add(model);
    const channels: AgentAiPriceChannel[] = m.channel_groups
      .slice(0, 150)
      .flatMap((g: Row) => {
        if (!g || g.is_active !== true) return [];
        const rate = nonnegative(g.success_rate_24h);
        const source =
          g.stats_source === "live" || g.stats_source === "estimate"
            ? g.stats_source
            : "unknown";
        return [
          {
            vendor: safeText(g.vendor, 60),
            laneNo:
              typeof g.lane_no === "number" &&
              Number.isSafeInteger(g.lane_no) &&
              g.lane_no >= 0
                ? g.lane_no
                : null,
            billingUnit: safeText(g.billing_unit, 40),
            billingMethod: safeText(g.billing_method, 40),
            defaultTotalRmb: nonnegative(g.user_price_rmb),
            billedSeconds: nonnegative(g.billed_seconds),
            inputPerMillionRmb: nonnegative(g.user_price_per_million_input_rmb),
            outputPerMillionRmb: nonnegative(
              g.user_price_per_million_output_rmb,
            ),
            // Default provider statistics must never appear as measured performance.
            successRate24h:
              source === "live" && rate !== null && rate <= 100 ? rate : null,
            avgResponseSeconds:
              source === "live" ? nonnegative(g.avg_response_seconds) : null,
            statsSource: source,
          },
        ];
      });
    if (!channels.length) return [];
    return [
      {
        model,
        pricing: {
          currency: "CNY",
          generatedAt: safeDate(p.generated_at),
          channels,
        },
      },
    ];
  });
}

/** Account-private, version-bound bulk price cache; no price request generates content. */
export async function refreshAgentAiPrices(c: Context): Promise<AgentAiStatus> {
  requireAIConfiguration(c);
  const s = await agentaiConnection();
  if (s.prices_at && Date.now() - new Date(s.prices_at).getTime() < 300000)
    return view(s);
  const claim = await one(
    db,
    `UPDATE public.agentai_settings SET prices_refresh_started_at=now()
    WHERE id=1 AND enabled AND version=$1 AND
    (prices_refresh_started_at IS NULL OR prices_refresh_started_at<now()-interval '5 minutes') RETURNING id`,
    s.version,
  );
  if (!claim) return view((await readAgentAiConnection())!);
  try {
    const signal = AbortSignal.timeout(20000);
    const headers: Record<string, string> = {
      Authorization: "Bearer " + decryptSecret(s.api_key_encrypted),
    };
    if (
      typeof s.prices_etag === "string" &&
      s.prices_etag.length < 200 &&
      !/[\r\n]/.test(s.prices_etag)
    )
      headers["If-None-Match"] = s.prices_etag;
    const response = await fetch(
      agentaiBaseUrl + "/skills/pricing?status=active",
      { redirect: "error", signal, headers },
    );
    let saved: Row | undefined;
    if (
      response.status === 304 &&
      s.prices_at &&
      Array.isArray(s.model_prices)
    ) {
      saved = await one(
        db,
        "UPDATE public.agentai_settings SET prices_at=now(),prices_error_note='' WHERE id=1 AND enabled AND version=$1 RETURNING *",
        s.version,
      );
    } else {
      if (!response.ok) httpFailure(response);
      const payload = await readJson(response, signal, 3 * 1024 * 1024);
      const prices = normalizeAgentAiPrices(payload);
      if (!prices.length)
        fail("AGENTAI_PRICES_INVALID", "AgentAI 未返回指定型号的账号价格", 502);
      const etag = response.headers.get("etag");
      saved = await one(
        db,
        `UPDATE public.agentai_settings SET model_prices=$2::jsonb,prices_at=now(),prices_generated_at=$3::timestamptz,prices_etag=$4,prices_error_note=''
        WHERE id=1 AND enabled AND version=$1 RETURNING *`,
        s.version,
        JSON.stringify(prices),
        safeDate(payload.generated_at),
        etag && etag.length < 200 && !/[\r\n]/.test(etag) ? etag : null,
      );
    }
    if (!saved)
      fail("VERSION_CONFLICT", "配置已变更，本次价格未用于新连接", 409);
    return view(saved);
  } catch (error) {
    await one(
      db,
      "UPDATE public.agentai_settings SET prices_error_note=$2 WHERE id=1 AND version=$1 RETURNING id",
      s.version,
      "账号价格同步未完成，请稍后重试；现有模型连接和能力验证不受影响",
    );
    throw error;
  }
}
export async function syncAgentAiModels(c: Context) {
  requireAIConfiguration(c);
  const s = await readAgentAiConnection();
  if (!encryptionReady() || !s?.enabled || !s.api_key_encrypted)
    fail("AGENTAI_NOT_READY", "请先启用并保存 AgentAI 密钥", 409);
  const signal = AbortSignal.timeout(20000);
  try {
    const authenticated = await fetch(agentaiBaseUrl + "/models", {
      redirect: "error",
      signal,
      headers: {
        Authorization: "Bearer " + decryptSecret(s.api_key_encrypted),
      },
    });
    if (!authenticated.ok) httpFailure(authenticated);
    const data = await readJson(authenticated, signal, 2 * 1024 * 1024);
    if (!Array.isArray(data.data) || data.data.length > 3000)
      fail("AGENTAI_RESPONSE_INVALID", "AgentAI 模型列表无效", 502);
    const allowed = new Set<string>(
      data.data.flatMap((m: Row) =>
        [m.id, m.public_id].filter(
          (id): id is string => typeof id === "string",
        ),
      ),
    );
    const logical = await fetch(agentaiBaseUrl + "/logical-models", {
      redirect: "error",
      signal,
    });
    if (!logical.ok) httpFailure(logical);
    const models = normalizeAgentAiCatalog(
      await readJson(logical, signal, 2 * 1024 * 1024),
      allowed,
    );
    if (!models.length)
      fail(
        "AGENTAI_RESPONSE_INVALID",
        "AgentAI 没有返回当前可用的模型目录",
        502,
      );
    const saved = await one(
      db,
      `UPDATE public.agentai_settings SET verified_at=now(),catalog_at=now(),model_catalog=$2::jsonb,error_note=''
      WHERE id=1 AND enabled AND version=$1 RETURNING *`,
      s.version,
      JSON.stringify(models),
    );
    if (!saved) fail("VERSION_CONFLICT", "配置已变更，请重新验证当前连接", 409);
    try {
      return await refreshAgentAiPrices(c);
    } catch {
      // Price availability is independent of directory or model capability verification.
      return view((await readAgentAiConnection())!);
    }
  } catch (error) {
    await one(
      db,
      "UPDATE public.agentai_settings SET verified_at=NULL,error_note=$2 WHERE id=1 AND version=$1 RETURNING id",
      s.version,
      safeNote(error),
    );
    throw error;
  }
}

export function agentaiChatBody(body: Row) {
  const fields = [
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
    "thinking_budget",
    "enable_thinking",
  ];
  return {
    ...Object.fromEntries(
      fields.filter((k) => body[k] !== undefined).map((k) => [k, body[k]]),
    ),
    stream: false,
    strategy: "balanced",
  };
}
export async function postAgentAiChat(
  _s: Row,
  _body: Row,
  _signal: AbortSignal,
  _feature: AiFeatureId = "assistant_chat",
): Promise<Response> {
  fail(
    "AGENTAI_CHAT_DISABLED",
    "AgentAI 聊天模型已移除，仅保留图片与视频模型",
    409,
  );
  throw new Error("unreachable");
}

export async function testAgentAiModel(
  c: Context,
  _input: unknown,
): Promise<AgentAiStatus> {
  requireAIConfiguration(c);
  fail(
    "AGENTAI_CHAT_DISABLED",
    "AgentAI 聊天模型已移除，仅保留图片与视频模型",
    409,
  );
  throw new Error("unreachable");
}

export async function agentaiModelCandidates(): Promise<
  Array<{
    id: string;
    actual: string;
    provider: "agentai";
    name: string;
    displayName?: string;
    vision: boolean;
    pdf: boolean;
    structured: boolean;
    parameters: string[];
    chatOnly?: boolean;
    chatVerifiedAt?: string | null;
  }>
> {
  return [];
}
