import {
  filterSanbaoVideoModel,
  sanbaoApiKeysUrl,
  sanbaoDocsUrl,
  sanbaoOrigin,
  sanbaoSaveSchema,
  type SanbaoStatus,
  type SanbaoVideoModel,
} from "../../../../../packages/contracts/src/sanbao.js";
import {
  db,
  one,
  type Row,
} from "../../../../../packages/database/src/index.js";
import { clearProviderQuotaCooldown } from "../../ai-quota-cooldown.js";
import { audit, command, fail, parse, type Context } from "../../core.js";
import { requireAIConfiguration } from "../analytics/ai.js";
import {
  decryptSecret,
  encryptSecret,
  encryptionReady,
} from "../analytics/secrets.js";
import { sanbaoCatalogSnapshot } from "./sanbao-catalog.js";

export { sanbaoOrigin };
export const sanbaoSource = "sanbaobeauty.com";

const safeText = (value: unknown, max = 200) =>
  typeof value === "string"
    ? value.replace(/[\u0000-\u001f<>]/g, "").trim().slice(0, max)
    : "";

const iso = (value: unknown) =>
  value ? new Date(String(value)).toISOString() : null;

export const sanbaoReady = (s?: Row) =>
  Boolean(
    encryptionReady() && s?.enabled && s.api_key_encrypted && s.verified_at,
  );

export async function readSanbaoConnection() {
  try {
    return await one(db, "SELECT * FROM public.sanbao_settings WHERE id=1");
  } catch {
    return undefined;
  }
}

export async function sanbaoConnection() {
  const s = await readSanbaoConnection();
  if (!sanbaoReady(s)) {
    fail("SANBAO_NOT_READY", "请管理员先启用三宝影像工坊并同步模型目录", 503);
  }
  return s!;
}

async function readBoundedJson(
  response: Response,
  signal: AbortSignal,
  maxBytes: number,
): Promise<Row> {
  if (!response.body) {
    return fail("SANBAO_RESPONSE_INVALID", "三宝影像工坊返回空响应", 502);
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
        return fail(
          "SANBAO_RESPONSE_INVALID",
          "三宝影像工坊响应超过大小限制",
          502,
        );
      }
      chunks.push(value);
    }
    try {
      return JSON.parse(Buffer.concat(chunks).toString("utf8")) as Row;
    } catch {
      return fail(
        "SANBAO_RESPONSE_INVALID",
        "三宝影像工坊返回的数据格式无效",
        502,
      );
    }
  } finally {
    signal.removeEventListener("abort", aborted);
    void reader.cancel().catch(() => {});
    try {
      reader.releaseLock();
    } catch {
      /* 清理 reader 锁失败不影响主流程 */
    }
  }
}

function httpFailure(response: Response): never {
  void response.body?.cancel().catch(() => {});
  fail(
    "SANBAO_REQUEST_FAILED",
    `三宝影像工坊请求失败（HTTP ${response.status}），请核对 API Key 与积分余额`,
    502,
  );
}

/** 从配置行读取三宝运行时可用模型列表；未同步前返回内置预设快照用于展示 */
export function readSanbaoRuntimeModels(s?: Row): SanbaoVideoModel[] {
  const rawList: unknown[] =
    s?.catalog_at && Array.isArray(s.model_catalog)
      ? s.model_catalog
      : sanbaoCatalogSnapshot;
  const seen = new Set<string>();
  const models: SanbaoVideoModel[] = [];

  for (const item of rawList) {
    // 若已是筛选过的 SanbaoVideoModel 结构则先兜底再复检规则
    const normalized =
      item &&
      typeof item === "object" &&
      !Array.isArray(item) &&
      "family" in item &&
      "priceByResolutionRmb" in item
        ? normalizeStoredModel(item as Record<string, unknown>)
        : filterSanbaoVideoModel(item);
    if (!normalized || seen.has(normalized.model)) continue;
    seen.add(normalized.model);
    models.push(normalized);
  }
  return models;
}

function normalizeStoredModel(
  raw: Record<string, unknown>,
): SanbaoVideoModel | null {
  if (typeof raw.model !== "string" || !raw.model) return null;
  const creditsByRes =
    raw.priceByResolutionRmb &&
    typeof raw.priceByResolutionRmb === "object" &&
    !Array.isArray(raw.priceByResolutionRmb)
      ? Object.fromEntries(
          Object.entries(raw.priceByResolutionRmb as Record<string, unknown>)
            .filter(([, v]) => typeof v === "number" && Number.isFinite(v))
            .map(([k, v]) => [k, Number(v) * 10]),
        )
      : {};
  return filterSanbaoVideoModel({
    id: raw.model,
    name: raw.name,
    description: raw.description,
    type: "video",
    available: raw.available !== false,
    billing: raw.billing,
    resolutions: raw.resolutions,
    durations: raw.durations,
    ratios: raw.ratios,
    max_images: raw.maxImages,
    max_videos: raw.maxVideos,
    max_audios: raw.maxAudios,
    ...(raw.billing === "per_second"
      ? { price_per_second_by_resolution_credits: creditsByRes }
      : { price_by_resolution_credits: creditsByRes }),
  });
}

function view(s?: Row): SanbaoStatus {
  const account =
    s?.account_info && typeof s.account_info === "object"
      ? (s.account_info as Record<string, unknown>)
      : {};
  const creditsVal = account.credits ?? account.balance ?? account.points;
  const accountCredits =
    creditsVal !== undefined &&
    creditsVal !== null &&
    Number.isFinite(Number(creditsVal))
      ? Number(creditsVal)
      : null;

  return {
    enabled: Boolean(s?.enabled),
    endpoint: sanbaoOrigin,
    apiKeysUrl: sanbaoApiKeysUrl,
    docsUrl: sanbaoDocsUrl,
    apiKeyConfigured: Boolean(s?.api_key_encrypted),
    encryptionReady: encryptionReady(),
    verifiedAt: iso(s?.verified_at),
    catalogAt: iso(s?.catalog_at),
    errorNote: safeText(s?.error_note, 300),
    version: Number(s?.version || 0),
    accountCredits,
    models: readSanbaoRuntimeModels(s),
  };
}

export async function readSanbao(c: Context): Promise<SanbaoStatus> {
  requireAIConfiguration(c);
  return view(await readSanbaoConnection());
}

export async function saveSanbao(
  c: Context,
  input: unknown,
): Promise<SanbaoStatus> {
  requireAIConfiguration(c);
  const b = parse(sanbaoSaveSchema, input);
  if (b.clearKey && b.apiKey) {
    fail("SANBAO_KEY_INVALID", "填写与清除密钥不能同时进行", 400);
  }
  if (!encryptionReady()) {
    fail("MAIL_KEY_MISSING", "服务器尚未配置凭据加密密钥，请联系管理员", 503);
  }

  return command(c, "sanbao.settings", b, async (tx) => {
    await tx.$executeRawUnsafe(
      "INSERT INTO public.sanbao_settings(id) VALUES(1) ON CONFLICT DO NOTHING",
    );
    const old = (await one(
      tx,
      "SELECT * FROM public.sanbao_settings WHERE id=1 FOR UPDATE",
    ))!;
    if (old.version !== b.version) {
      fail("VERSION_CONFLICT", "连接配置已被修改，请刷新后重试", 409);
    }
    const key = b.clearKey
      ? null
      : b.apiKey
        ? encryptSecret(b.apiKey)
        : old.api_key_encrypted;
    if (b.enabled && !b.clearKey && !key) {
      fail("SANBAO_KEY_MISSING", "请先填写三宝影像工坊 API Key", 400);
    }

    const keyChanged = Boolean(b.clearKey || b.apiKey);
    const saved = (await one(
      tx,
      `UPDATE public.sanbao_settings
       SET enabled=$1,
           api_key_encrypted=$2,
           verified_at=${keyChanged ? "NULL" : "verified_at"},
           account_info=${keyChanged ? "'{}'::jsonb" : "account_info"},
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
      "SANBAO_SETTINGS",
      "sanbao_settings",
      1,
      { enabled: old.enabled, configured: Boolean(old.api_key_encrypted) },
      { enabled: saved.enabled, configured: Boolean(saved.api_key_encrypted) },
    );
    return view(saved);
  }).then((res) => {
    clearProviderQuotaCooldown("sanbao");
    return res;
  });
}

/** 规范化并严格筛选三宝 `/openapi/v1/models` 返回的视频模型 */
export function normalizeSanbaoCatalog(payload: unknown): SanbaoVideoModel[] {
  const entries = Array.isArray((payload as Row)?.data)
    ? (payload as Row).data
    : Array.isArray((payload as Row)?.models)
      ? (payload as Row).models
      : null;
  if (!Array.isArray(entries) || entries.length > 2000) {
    fail("SANBAO_RESPONSE_INVALID", "三宝影像工坊模型目录格式无效", 502);
  }
  const seen = new Set<string>();
  const results: SanbaoVideoModel[] = [];
  for (const item of entries) {
    const filtered = filterSanbaoVideoModel(item);
    if (!filtered || seen.has(filtered.model)) continue;
    seen.add(filtered.model);
    results.push(filtered);
  }
  return results;
}

export async function syncSanbaoModels(c: Context): Promise<SanbaoStatus> {
  requireAIConfiguration(c);
  const s = await readSanbaoConnection();
  if (!encryptionReady() || !s?.enabled || !s.api_key_encrypted) {
    fail("SANBAO_NOT_READY", "请先启用并保存三宝影像工坊 API Key", 409);
  }
  const apiKey = decryptSecret(String(s.api_key_encrypted));
  const signal = AbortSignal.timeout(20000);
  try {
    const response = await fetch(sanbaoOrigin + "/openapi/v1/models", {
      redirect: "error",
      signal,
      headers: {
        Authorization: "Bearer " + apiKey,
        Accept: "application/json",
      },
    });
    if (!response.ok) httpFailure(response);
    const payload = await readBoundedJson(response, signal, 4 * 1024 * 1024);
    const models = normalizeSanbaoCatalog(payload);
    if (!models.length) {
      fail(
        "SANBAO_RESPONSE_INVALID",
        "三宝影像工坊未返回符合指定条件的过真人视频模型",
        502,
      );
    }

    let accountInfo: Record<string, unknown> = {};
    try {
      const meRes = await fetch(sanbaoOrigin + "/openapi/v1/me", {
        redirect: "error",
        signal: AbortSignal.timeout(10000),
        headers: {
          Authorization: "Bearer " + apiKey,
          Accept: "application/json",
        },
      });
      if (meRes.ok) {
        const meJson = await readBoundedJson(
          meRes,
          AbortSignal.timeout(10000),
          100 * 1024,
        );
        const rawData = (meJson.data || meJson) as Record<string, unknown>;
        const credits = Number(
          rawData.credits ?? rawData.balance ?? rawData.points,
        );
        if (Number.isFinite(credits)) {
          accountInfo = { credits };
        }
      }
    } catch {
      /* 余额信息获取失败不阻塞目录同步 */
    }

    const saved = await one(
      db,
      `UPDATE public.sanbao_settings
       SET verified_at=now(),
           catalog_at=now(),
           model_catalog=$2::jsonb,
           account_info=$3::jsonb,
           error_note='',
           updated_at=now()
       WHERE id=1 AND enabled AND version=$1 RETURNING *`,
      s.version,
      JSON.stringify(models),
      JSON.stringify(accountInfo),
    );
    if (!saved) {
      fail("VERSION_CONFLICT", "连接配置已变更，请重新同步", 409);
    }
    return view(saved);
  } catch (error) {
    const code = (
      error as { getResponse?: () => { error?: { code?: string } } }
    )?.getResponse?.()?.error?.code;
    const note =
      code === "VERSION_CONFLICT"
        ? "配置已变更，本次同步结果未应用"
        : code === "SANBAO_RESPONSE_INVALID"
          ? "三宝影像工坊目录数据不符合要求，请核对官方接口状态"
          : "三宝影像工坊同步未完成，请核对 API Key 与网络连通性";
    await one(
      db,
      "UPDATE public.sanbao_settings SET verified_at=NULL, error_note=$2 WHERE id=1 AND version=$1 RETURNING id",
      s.version,
      note,
    ).catch(() => undefined);
    throw error;
  }
}
