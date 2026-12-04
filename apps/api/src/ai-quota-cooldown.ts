import { agentAiChatError } from "./agentai-chat-error.js";

/** 失败分类：整条渠道无余额/鉴权失效、当前模型临时不可用、请求参数/业务致命错误 */
export type QuotaChatFailureKind =
  | "channel_exhausted"
  | "model_unavailable"
  | "fatal";

type CooldownEntry = {
  until: number;
  markedAt: number;
  reason: string;
};

const providerCooldowns = new Map<string, CooldownEntry>();
const DEFAULT_COOLDOWN_MS = 5 * 60_000;

/** 记录某条 API 渠道因余额/额度耗尽进入短期冷却（保存/验证配置后会自动失效） */
export function markProviderQuotaExhausted(
  providerKey: string,
  reason: string,
  ttlMs = DEFAULT_COOLDOWN_MS,
) {
  const now = Date.now();
  providerCooldowns.set(providerKey, {
    until: now + ttlMs,
    markedAt: now,
    reason,
  });
}

/** 清除指定或全部渠道的额度冷却缓存（用于配置更新、验证成功或测试隔离） */
export function clearProviderQuotaCooldown(providerKey?: string) {
  if (providerKey) {
    providerCooldowns.delete(providerKey);
    return;
  }
  providerCooldowns.clear();
}

/** 判断渠道是否仍处于额度冷却期；若渠道配置在冷却后更新，自动解除冷却 */
export function isProviderCoolingDown(
  providerKey: string,
  settingsUpdatedAt?: Date | string | null,
): boolean {
  const entry = providerCooldowns.get(providerKey);
  if (!entry) return false;
  const now = Date.now();
  if (entry.until <= now) {
    providerCooldowns.delete(providerKey);
    return false;
  }
  if (settingsUpdatedAt) {
    const updatedMs = new Date(settingsUpdatedAt).getTime();
    if (Number.isFinite(updatedMs) && updatedMs > entry.markedAt) {
      providerCooldowns.delete(providerKey);
      return false;
    }
  }
  return true;
}

const QUOTA_BODY_PATTERN =
  /insufficient[_\s-]*(quota|balance|credit|funds)|api[_\s-]*key[_\s-]*quota[_\s-]*exceeded|payment[_\s-]*required|out[_\s-]*of[_\s-]*credit|arrearage|allocationquota|token[_\s-]*limit[_\s-]*exceeded|exceeded\s+your\s+current\s+quota|budget[\s_-]*limit|key[\s_-]*limit|limit_source|invalid[\s_-]*api[\s_-]*key|api[\s_-]*key[\s_-]*(?:expired|inactive|disabled)|user\s+not\s+found|余额不足|额度不足|额度已用完|欠费/i;

const QUOTA_LIMIT_SOURCE_PATTERN =
  /budget|key_limit|workspace_limit|credit|quota/i;

const ACCESS_QUOTA_WORD_PATTERN =
  /insufficient|credit|balance|quota|billing|payment|overdue|arrear/i;

function extractErrorMeta(payload: unknown) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return { code: undefined, type: undefined, limitSource: "", text: "" };
  }
  const record = payload as Record<string, unknown>;
  const err =
    record.error && typeof record.error === "object"
      ? (record.error as Record<string, unknown>)
      : undefined;
  const meta =
    err?.metadata && typeof err.metadata === "object"
      ? (err.metadata as Record<string, unknown>)
      : undefined;
  return {
    code: err?.code ?? record.code,
    type: meta?.error_type ?? err?.type ?? record.type,
    limitSource: typeof meta?.limit_source === "string" ? meta.limit_source : "",
    text: JSON.stringify(payload).slice(0, 4000),
  };
}

/** 判断 HTTP 状态码或响应体是否属于账户余额/额度不足、或凭据鉴权失败 */
export function isQuotaOrAccessExhausted(
  status: number,
  bodyOrPayload?: unknown,
): boolean {
  if (status === 402) return true;

  const text =
    typeof bodyOrPayload === "string"
      ? bodyOrPayload
      : bodyOrPayload !== undefined
        ? extractErrorMeta(bodyOrPayload).text
        : "";

  let parsed: unknown =
    typeof bodyOrPayload === "string" ? undefined : bodyOrPayload;
  if (typeof bodyOrPayload === "string" && bodyOrPayload.trim()) {
    try {
      parsed = JSON.parse(bodyOrPayload);
    } catch {
      parsed = undefined;
    }
  }

  let limitSource = "";
  if (parsed && typeof parsed === "object") {
    const agentAiErr = agentAiChatError(parsed);
    if (
      agentAiErr &&
      [
        "AGENTAI_INSUFFICIENT_FUNDS",
        "AGENTAI_API_KEY_QUOTA_EXCEEDED",
        "AGENTAI_MISSING_API_KEY",
        "AGENTAI_INVALID_API_KEY",
        "AGENTAI_API_KEY_INACTIVE",
        "AGENTAI_STATUS_402",
      ].includes(agentAiErr.code)
    ) {
      return true;
    }
    const meta = extractErrorMeta(parsed);
    limitSource = meta.limitSource;
    if (meta.code === 402) return true;
    if (
      (status === 429 || meta.code === 429 || status === 200) &&
      typeof meta.type === "string" &&
      /^(payment_required|token_limit_exceeded|insufficient_quota|insufficient_funds|api_key_quota_exceeded)$/i.test(
        meta.type,
      )
    ) {
      return true;
    }
  }

  if (status === 401 || status === 403) {
    // 空响应体的 401/403（如 AgentAI 策略拒绝测试）不视作可跨线路由的额度耗尽
    if (!text.trim()) return false;
    if (limitSource && QUOTA_LIMIT_SOURCE_PATTERN.test(limitSource)) {
      return true;
    }
    if (/access denied by security policy/i.test(text)) {
      return false;
    }
    return QUOTA_BODY_PATTERN.test(text) || ACCESS_QUOTA_WORD_PATTERN.test(text);
  }

  if ((status === 429 || status === 200 || status === 400 || status >= 500) && text) {
    return QUOTA_BODY_PATTERN.test(text);
  }
  return false;
}

/** 细粒度分类失败：整条渠道额度耗尽 vs 单模型/端点不可用 vs 致命请求错误 */
export function classifyQuotaChatFailure(
  status: number,
  bodyText: string,
): QuotaChatFailureKind {
  if (isQuotaOrAccessExhausted(status, bodyText)) {
    return "channel_exhausted";
  }
  if (status === 404 || status === 408 || status === 429 || status >= 500) {
    return "model_unavailable";
  }
  if (
    status === 400 &&
    /image|vision|multimodal|response_format|json_schema|json_object|tool|not supported|unsupported|does not support|invalid model|model.*not found/i.test(
      bodyText,
    )
  ) {
    return "model_unavailable";
  }
  return "fatal";
}

/** 将渠道失败状态格式化为简明中文原因，用于日志或前端提示 */
export function summarizeQuotaReason(status: number, bodyText: string): string {
  if (status === 402) return "原模型额度或余额不足";
  if (status === 401 || status === 403) return "原模型连接权限或密钥受限";
  if (QUOTA_BODY_PATTERN.test(bodyText)) return "原模型额度或余额不足";
  if (status === 429) return "原模型请求限流或配额受限";
  if (status >= 500) return `原模型服务暂不可用（HTTP ${status}）`;
  if (status === 404 || status === 400) return `原模型暂不支持当前请求（HTTP ${status}）`;
  return status ? `原模型调用受限（HTTP ${status}）` : "原模型网络异常";
}

/** 清理可能携带的 Markdown 代码围栏并解析 JSON 对象 */
export function parseJsonContent(rawText: string): unknown {
  const trimmed = rawText.trim();
  if (!trimmed) return undefined;
  const cleaned = trimmed
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();
  try {
    return JSON.parse(cleaned);
  } catch {
    return undefined;
  }
}
