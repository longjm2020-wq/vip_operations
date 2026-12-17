import {
  db,
  one,
  rows,
  type Row,
} from "../../../packages/database/src/index.js";
import { aiFeatures } from "../../../packages/contracts/src/ai-management.js";
import {
  userAiQuotaUpdateSchema,
  type UserAiAmountBucket,
  type UserAiPeriodUsage,
  type UserAiQuotaConfig,
  type UserAiQuotaStatus,
  type UserAiUsageDetailResponse,
  type UserAiUsageOverviewResponse,
  type UserAiUsageSummaryRow,
} from "../../../packages/contracts/src/user-ai-quota.js";
import { audit, command, entity, fail, parse, type Context } from "./core.js";
import { normalizeAiUserId } from "./ai-user-context.js";
import { estimateUnbilledTokensCostCny } from "./modules/workspace/token-actuary.js";

/** USD 到 CNY 的保守成本折算参考汇率（用于多币种统一费用护栏；分币种明细仍原样展示） */
export const USER_AI_USD_TO_CNY_RATE = 7.25;

const FEATURE_META = new Map(
  aiFeatures.map((item) => [item.id, { name: item.name, group: item.group }]),
);

const DEFAULT_QUOTA: UserAiQuotaConfig = {
  enabled: false,
  dailyRequestLimit: null,
  monthlyRequestLimit: null,
  dailyTokenLimit: null,
  monthlyTokenLimit: null,
  dailyCostCnyLimit: null,
  monthlyCostCnyLimit: null,
  note: "",
  updatedAt: null,
};

const toNum = (v: unknown) => {
  const n = Number(v ?? 0);
  return Number.isFinite(n) ? n : 0;
};

const toNullableNum = (v: unknown): number | null => {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

const round4 = (v: number) => Math.round(v * 10000) / 10000;

function isMissingSchemaError(error: unknown): boolean {
  const code =
    (error as { code?: string; meta?: { code?: string; driverAdapterError?: { cause?: { originalCode?: string } } } })
      ?.meta?.driverAdapterError?.cause?.originalCode ||
    (error as { code?: string; meta?: { code?: string } })?.meta?.code ||
    (error as { code?: string })?.code;
  return code === "42P01" || code === "42703";
}

function normalizeQuotaRow(row?: Row): UserAiQuotaConfig {
  if (!row) return { ...DEFAULT_QUOTA };
  return {
    enabled: Boolean(row.enabled),
    dailyRequestLimit: toNullableNum(row.daily_request_limit),
    monthlyRequestLimit: toNullableNum(row.monthly_request_limit),
    dailyTokenLimit: toNullableNum(row.daily_token_limit),
    monthlyTokenLimit: toNullableNum(row.monthly_token_limit),
    dailyCostCnyLimit: toNullableNum(row.daily_cost_cny_limit),
    monthlyCostCnyLimit: toNullableNum(row.monthly_cost_cny_limit),
    note: typeof row.note === "string" ? row.note : "",
    updatedAt: row.updated_at ? new Date(String(row.updated_at)).toISOString() : null,
  };
}

function hasAnyLimit(quota: UserAiQuotaConfig): boolean {
  return (
    quota.dailyRequestLimit !== null ||
    quota.monthlyRequestLimit !== null ||
    quota.dailyTokenLimit !== null ||
    quota.monthlyTokenLimit !== null ||
    quota.dailyCostCnyLimit !== null ||
    quota.monthlyCostCnyLimit !== null
  );
}

function computeQuotaStatus(
  quota: UserAiQuotaConfig,
  today: UserAiPeriodUsage,
  month: UserAiPeriodUsage,
): { status: UserAiQuotaStatus; exceededReasons: string[] } {
  if (!quota.enabled || !hasAnyLimit(quota)) {
    return { status: "unlimited", exceededReasons: [] };
  }
  const exceededReasons: string[] = [];
  let warning = false;

  const check = (
    used: number,
    limit: number | null,
    label: string,
    format: (n: number) => string,
  ) => {
    if (limit === null) return;
    if (used >= limit) {
      exceededReasons.push(`${label}已达上限（${format(used)} / ${format(limit)}）`);
    } else if (limit > 0 && used / limit >= 0.8) {
      warning = true;
    }
  };

  const fmtInt = (n: number) => Math.round(n).toLocaleString("zh-CN");
  const fmtMoney = (n: number) => `¥${round4(n).toFixed(2)}`;

  check(today.requests, quota.dailyRequestLimit, "今日调用次数", fmtInt);
  check(month.requests, quota.monthlyRequestLimit, "本月调用次数", fmtInt);
  check(today.tokens, quota.dailyTokenLimit, "今日 Token", fmtInt);
  check(month.tokens, quota.monthlyTokenLimit, "本月 Token", fmtInt);
  check(today.costCny, quota.dailyCostCnyLimit, "今日费用", fmtMoney);
  check(month.costCny, quota.monthlyCostCnyLimit, "本月费用", fmtMoney);

  if (exceededReasons.length) {
    return { status: "exceeded", exceededReasons };
  }
  return { status: warning ? "warning" : "normal", exceededReasons: [] };
}

/**
 * 在发起真实上游模型调用前校验当前用户是否已触达算力使用上限。
 * 若未配置或未启用上限则直接放行；达到任一已设日/月上限时立即拒绝，避免产生额外上游费用。
 */
export async function assertUserAiQuota(userId?: string): Promise<void> {
  const normalized = normalizeAiUserId(userId);
  if (!normalized) return;

  let quotaRow: Row | undefined;
  try {
    quotaRow = await one(
      db,
      `SELECT enabled, daily_request_limit, monthly_request_limit,
              daily_token_limit, monthly_token_limit,
              daily_cost_cny_limit, monthly_cost_cny_limit, note, updated_at
       FROM public.user_ai_quotas
       WHERE user_id = $1::bigint`,
      normalized,
    );
  } catch (error) {
    if (isMissingSchemaError(error)) return;
    throw error;
  }

  const quota = normalizeQuotaRow(quotaRow);
  if (!quota.enabled || !hasAnyLimit(quota)) return;

  let usageRows: Row[] = [];
  try {
    usageRows = await rows(
      db,
      `WITH bounds AS (
         SELECT
           date_trunc('day', now() AT TIME ZONE 'Asia/Shanghai') AT TIME ZONE 'Asia/Shanghai' AS day_start,
           date_trunc('month', now() AT TIME ZONE 'Asia/Shanghai') AT TIME ZONE 'Asia/Shanghai' AS month_start
       )
       SELECT
         COALESCE(NULLIF(u.response_model, ''), NULLIF(u.model, ''), '') AS model_name,
         COUNT(*) FILTER (WHERE u.started_at >= b.day_start AND u.status IN ('started','responded','success'))::bigint AS day_requests,
         COALESCE(SUM(u.total_tokens) FILTER (WHERE u.started_at >= b.day_start), 0)::numeric AS day_tokens,
         COALESCE(SUM(u.input_tokens) FILTER (WHERE u.started_at >= b.day_start AND u.amount IS NULL), 0)::numeric AS day_unbilled_in,
         COALESCE(SUM(u.output_tokens) FILTER (WHERE u.started_at >= b.day_start AND u.amount IS NULL), 0)::numeric AS day_unbilled_out,
         COALESCE(SUM(u.cached_tokens) FILTER (WHERE u.started_at >= b.day_start AND u.amount IS NULL), 0)::numeric AS day_unbilled_cached,
         COALESCE(SUM(u.total_tokens) FILTER (WHERE u.started_at >= b.day_start AND u.amount IS NULL), 0)::numeric AS day_unbilled_total,
         COALESCE(SUM(
           CASE
             WHEN u.amount_unit = 'CNY' THEN u.amount
             WHEN u.amount_unit = 'USD' THEN u.amount * $2::numeric
             ELSE 0
           END
         ) FILTER (WHERE u.started_at >= b.day_start), 0)::numeric AS day_cost_cny,
         COUNT(*) FILTER (WHERE u.started_at >= b.month_start AND u.status IN ('started','responded','success'))::bigint AS month_requests,
         COALESCE(SUM(u.total_tokens) FILTER (WHERE u.started_at >= b.month_start), 0)::numeric AS month_tokens,
         COALESCE(SUM(u.input_tokens) FILTER (WHERE u.started_at >= b.month_start AND u.amount IS NULL), 0)::numeric AS month_unbilled_in,
         COALESCE(SUM(u.output_tokens) FILTER (WHERE u.started_at >= b.month_start AND u.amount IS NULL), 0)::numeric AS month_unbilled_out,
         COALESCE(SUM(u.cached_tokens) FILTER (WHERE u.started_at >= b.month_start AND u.amount IS NULL), 0)::numeric AS month_unbilled_cached,
         COALESCE(SUM(u.total_tokens) FILTER (WHERE u.started_at >= b.month_start AND u.amount IS NULL), 0)::numeric AS month_unbilled_total,
         COALESCE(SUM(
           CASE
             WHEN u.amount_unit = 'CNY' THEN u.amount
             WHEN u.amount_unit = 'USD' THEN u.amount * $2::numeric
             ELSE 0
           END
         ) FILTER (WHERE u.started_at >= b.month_start), 0)::numeric AS month_cost_cny
       FROM bounds b
       JOIN public.ai_model_usage u
         ON u.user_id = $1::bigint
        AND u.started_at >= b.month_start
       GROUP BY model_name`,
      normalized,
      USER_AI_USD_TO_CNY_RATE,
    );
  } catch (error) {
    if (isMissingSchemaError(error)) return;
    throw error;
  }

  let dayRequests = 0;
  let dayTokens = 0;
  let dayCostCny = 0;
  let monthRequests = 0;
  let monthTokens = 0;
  let monthCostCny = 0;
  for (const r of usageRows) {
    const modelName = String(r.model_name || "");
    dayRequests += toNum(r.day_requests);
    dayTokens += toNum(r.day_tokens);
    dayCostCny = round4(
      dayCostCny +
        toNum(r.day_cost_cny) +
        estimateUnbilledTokensCostCny(
          modelName,
          toNum(r.day_unbilled_in),
          toNum(r.day_unbilled_out),
          toNum(r.day_unbilled_cached),
          toNum(r.day_unbilled_total),
        ),
    );
    monthRequests += toNum(r.month_requests);
    monthTokens += toNum(r.month_tokens);
    monthCostCny = round4(
      monthCostCny +
        toNum(r.month_cost_cny) +
        estimateUnbilledTokensCostCny(
          modelName,
          toNum(r.month_unbilled_in),
          toNum(r.month_unbilled_out),
          toNum(r.month_unbilled_cached),
          toNum(r.month_unbilled_total),
        ),
    );
  }

  const today: UserAiPeriodUsage = {
    requests: dayRequests,
    tokens: dayTokens,
    costCny: dayCostCny,
    amounts: [],
  };
  const month: UserAiPeriodUsage = {
    requests: monthRequests,
    tokens: monthTokens,
    costCny: monthCostCny,
    amounts: [],
  };

  const { status, exceededReasons } = computeQuotaStatus(quota, today, month);
  if (status === "exceeded") {
    fail(
      "USER_AI_QUOTA_EXCEEDED",
      `当前账号 AI 算力使用已达上限：${exceededReasons.join("；")}。已暂停模型调用，如需调整请联系管理员。`,
      429,
      {
        userId: normalized,
        exceededReasons,
        today,
        month,
        quota,
      },
    );
  }
}

function parseDays(raw?: unknown): number {
  const value = Number(raw ?? 30);
  if (value === 0) return 0; // 0 代表全部历史已记录
  if ([1, 7, 30, 90].includes(value)) return value;
  return 30;
}

function mergeAmounts(
  map: Map<string, Map<string, number>>,
  key: string,
  unit: string,
  amount: number,
) {
  if (!unit || !Number.isFinite(amount) || amount <= 0) return;
  let inner = map.get(key);
  if (!inner) {
    inner = new Map<string, number>();
    map.set(key, inner);
  }
  inner.set(unit, round4((inner.get(unit) || 0) + amount));
}

function toAmountList(inner?: Map<string, number>): UserAiAmountBucket[] {
  if (!inner || !inner.size) return [];
  return [...inner.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([unit, amount]) => ({ unit, amount: round4(amount) }));
}

function addAmountsInto(
  target: Map<string, number>,
  list: UserAiAmountBucket[],
) {
  for (const item of list) {
    target.set(item.unit, round4((target.get(item.unit) || 0) + item.amount));
  }
}

/** 读取所有用户账号的 AI 模型调用监控汇总与算力上限配置 */
export async function readUserAiUsageOverview(
  rawDays?: unknown,
): Promise<UserAiUsageOverviewResponse> {
  const days = parseDays(rawDays);

  const [userRows, quotaRows] = await Promise.all([
    rows(
      db,
      `SELECT u.id::text AS id, u.username, u.display_name, u.status,
              COALESCE((
                SELECT json_agg(r.name ORDER BY CASE r.code WHEN 'SUPER_ADMIN' THEN 0 WHEN 'ADMIN' THEN 1 ELSE 2 END, r.name)
                FROM public.user_roles ur JOIN public.roles r ON r.id = ur.role_id
                WHERE ur.user_id = u.id
              ), '[]') AS role_names
       FROM public.users u
       ORDER BY u.id ASC`,
    ),
    rows(
      db,
      `SELECT user_id::text AS user_id, enabled,
              daily_request_limit, monthly_request_limit,
              daily_token_limit, monthly_token_limit,
              daily_cost_cny_limit, monthly_cost_cny_limit,
              note, updated_at
       FROM public.user_ai_quotas`,
    ).catch((err) => {
      if (isMissingSchemaError(err)) return [];
      throw err;
    }),
  ]);

  const quotaMap = new Map<string, UserAiQuotaConfig>();
  for (const r of quotaRows) {
    quotaMap.set(String(r.user_id), normalizeQuotaRow(r));
  }

  const windowFilterSql =
    days > 0 ? `started_at >= now() - make_interval(days => $2::int)` : "true";
  const windowParams =
    days > 0 ? [USER_AI_USD_TO_CNY_RATE, days] : [USER_AI_USD_TO_CNY_RATE];

  const [periodRows, periodAmountRows, windowRows, windowAmountRows, latestRows, unattrRows, unattrAmountRows] =
    await Promise.all([
      rows(
        db,
        `WITH bounds AS (
           SELECT
             date_trunc('day', now() AT TIME ZONE 'Asia/Shanghai') AT TIME ZONE 'Asia/Shanghai' AS day_start,
             date_trunc('month', now() AT TIME ZONE 'Asia/Shanghai') AT TIME ZONE 'Asia/Shanghai' AS month_start
         )
         SELECT
           u.user_id::text AS user_id,
           COALESCE(NULLIF(u.response_model, ''), NULLIF(u.model, ''), '') AS model_name,
           COUNT(*) FILTER (WHERE u.started_at >= b.day_start AND u.status IN ('started','responded','success'))::bigint AS day_requests,
           COALESCE(SUM(u.total_tokens) FILTER (WHERE u.started_at >= b.day_start), 0)::numeric AS day_tokens,
           COALESCE(SUM(u.input_tokens) FILTER (WHERE u.started_at >= b.day_start AND u.amount IS NULL), 0)::numeric AS day_unbilled_in,
           COALESCE(SUM(u.output_tokens) FILTER (WHERE u.started_at >= b.day_start AND u.amount IS NULL), 0)::numeric AS day_unbilled_out,
           COALESCE(SUM(u.cached_tokens) FILTER (WHERE u.started_at >= b.day_start AND u.amount IS NULL), 0)::numeric AS day_unbilled_cached,
           COALESCE(SUM(u.total_tokens) FILTER (WHERE u.started_at >= b.day_start AND u.amount IS NULL), 0)::numeric AS day_unbilled_total,
           COALESCE(SUM(
             CASE
               WHEN u.amount_unit = 'CNY' THEN u.amount
               WHEN u.amount_unit = 'USD' THEN u.amount * $1::numeric
               ELSE 0
             END
           ) FILTER (WHERE u.started_at >= b.day_start), 0)::numeric AS day_cost_cny,
           COUNT(*) FILTER (WHERE u.started_at >= b.month_start AND u.status IN ('started','responded','success'))::bigint AS month_requests,
           COALESCE(SUM(u.total_tokens) FILTER (WHERE u.started_at >= b.month_start), 0)::numeric AS month_tokens,
           COALESCE(SUM(u.input_tokens) FILTER (WHERE u.started_at >= b.month_start AND u.amount IS NULL), 0)::numeric AS month_unbilled_in,
           COALESCE(SUM(u.output_tokens) FILTER (WHERE u.started_at >= b.month_start AND u.amount IS NULL), 0)::numeric AS month_unbilled_out,
           COALESCE(SUM(u.cached_tokens) FILTER (WHERE u.started_at >= b.month_start AND u.amount IS NULL), 0)::numeric AS month_unbilled_cached,
           COALESCE(SUM(u.total_tokens) FILTER (WHERE u.started_at >= b.month_start AND u.amount IS NULL), 0)::numeric AS month_unbilled_total,
           COALESCE(SUM(
             CASE
               WHEN u.amount_unit = 'CNY' THEN u.amount
               WHEN u.amount_unit = 'USD' THEN u.amount * $1::numeric
               ELSE 0
             END
           ) FILTER (WHERE u.started_at >= b.month_start), 0)::numeric AS month_cost_cny
         FROM public.ai_model_usage u
         CROSS JOIN bounds b
         WHERE u.user_id IS NOT NULL AND u.started_at >= b.month_start
         GROUP BY u.user_id, model_name`,
        USER_AI_USD_TO_CNY_RATE,
      ).catch((err) => (isMissingSchemaError(err) ? [] : Promise.reject(err))),
      rows(
        db,
        `WITH bounds AS (
           SELECT
             date_trunc('day', now() AT TIME ZONE 'Asia/Shanghai') AT TIME ZONE 'Asia/Shanghai' AS day_start,
             date_trunc('month', now() AT TIME ZONE 'Asia/Shanghai') AT TIME ZONE 'Asia/Shanghai' AS month_start
         )
         SELECT
           u.user_id::text AS user_id,
           u.amount_unit,
           COALESCE(SUM(u.amount) FILTER (WHERE u.started_at >= b.day_start), 0)::numeric AS day_amount,
           COALESCE(SUM(u.amount) FILTER (WHERE u.started_at >= b.month_start), 0)::numeric AS month_amount
         FROM public.ai_model_usage u
         CROSS JOIN bounds b
         WHERE u.user_id IS NOT NULL
           AND u.started_at >= b.month_start
           AND u.amount IS NOT NULL
           AND u.amount_unit IS NOT NULL
         GROUP BY u.user_id, u.amount_unit`,
      ).catch((err) => (isMissingSchemaError(err) ? [] : Promise.reject(err))),
      rows(
        db,
        `SELECT
           user_id::text AS user_id,
           COALESCE(NULLIF(response_model, ''), NULLIF(model, ''), '') AS model_name,
           COUNT(*)::bigint AS requests,
           COUNT(*) FILTER (WHERE status IN ('success','responded'))::bigint AS succeeded,
           COUNT(*) FILTER (WHERE status = 'failed')::bigint AS failed,
           COALESCE(SUM(input_tokens), 0)::numeric AS input_tokens,
           COALESCE(SUM(output_tokens), 0)::numeric AS output_tokens,
           COALESCE(SUM(total_tokens), 0)::numeric AS total_tokens,
           COALESCE(SUM(input_tokens) FILTER (WHERE amount IS NULL), 0)::numeric AS unbilled_in,
           COALESCE(SUM(output_tokens) FILTER (WHERE amount IS NULL), 0)::numeric AS unbilled_out,
           COALESCE(SUM(cached_tokens) FILTER (WHERE amount IS NULL), 0)::numeric AS unbilled_cached,
           COALESCE(SUM(total_tokens) FILTER (WHERE amount IS NULL), 0)::numeric AS unbilled_total,
           COALESCE(SUM(
             CASE
               WHEN amount_unit = 'CNY' THEN amount
               WHEN amount_unit = 'USD' THEN amount * $1::numeric
               ELSE 0
             END
           ), 0)::numeric AS cost_cny,
           MAX(started_at) AS last_called_at
         FROM public.ai_model_usage
         WHERE user_id IS NOT NULL AND ${windowFilterSql}
         GROUP BY user_id, model_name`,
        ...windowParams,
      ).catch((err) => (isMissingSchemaError(err) ? [] : Promise.reject(err))),
      rows(
        db,
        `SELECT user_id::text AS user_id, amount_unit, COALESCE(SUM(amount), 0)::numeric AS amount
         FROM public.ai_model_usage
         WHERE user_id IS NOT NULL
           AND ${days > 0 ? `started_at >= now() - make_interval(days => $1::int)` : "true"}
           AND amount IS NOT NULL
           AND amount_unit IS NOT NULL
         GROUP BY user_id, amount_unit`,
        ...(days > 0 ? [days] : []),
      ).catch((err) => (isMissingSchemaError(err) ? [] : Promise.reject(err))),
      rows(
        db,
        `SELECT DISTINCT ON (user_id)
           user_id::text AS user_id,
           model,
           feature_id,
           error_code,
           started_at
         FROM public.ai_model_usage
         WHERE user_id IS NOT NULL AND ${days > 0 ? `started_at >= now() - make_interval(days => $1::int)` : "true"}
         ORDER BY user_id, started_at DESC, id DESC`,
        ...(days > 0 ? [days] : []),
      ).catch((err) => (isMissingSchemaError(err) ? [] : Promise.reject(err))),
      rows(
        db,
        `SELECT
           COALESCE(NULLIF(response_model, ''), NULLIF(model, ''), '') AS model_name,
           COUNT(*)::bigint AS requests,
           COALESCE(SUM(total_tokens), 0)::numeric AS total_tokens,
           COALESCE(SUM(input_tokens) FILTER (WHERE amount IS NULL), 0)::numeric AS unbilled_in,
           COALESCE(SUM(output_tokens) FILTER (WHERE amount IS NULL), 0)::numeric AS unbilled_out,
           COALESCE(SUM(cached_tokens) FILTER (WHERE amount IS NULL), 0)::numeric AS unbilled_cached,
           COALESCE(SUM(total_tokens) FILTER (WHERE amount IS NULL), 0)::numeric AS unbilled_total,
           COALESCE(SUM(
             CASE
               WHEN amount_unit = 'CNY' THEN amount
               WHEN amount_unit = 'USD' THEN amount * $1::numeric
               ELSE 0
             END
           ), 0)::numeric AS cost_cny
         FROM public.ai_model_usage
         WHERE user_id IS NULL AND ${windowFilterSql}
         GROUP BY model_name`,
        ...windowParams,
      ).catch((err) => (isMissingSchemaError(err) ? [] : Promise.reject(err))),
      rows(
        db,
        `SELECT amount_unit, COALESCE(SUM(amount), 0)::numeric AS amount
         FROM public.ai_model_usage
         WHERE user_id IS NULL
           AND ${days > 0 ? `started_at >= now() - make_interval(days => $1::int)` : "true"}
           AND amount IS NOT NULL
           AND amount_unit IS NOT NULL
         GROUP BY amount_unit`,
        ...(days > 0 ? [days] : []),
      ).catch((err) => (isMissingSchemaError(err) ? [] : Promise.reject(err))),
    ]);

  const periodMap = new Map<
    string,
    {
      dayRequests: number;
      dayTokens: number;
      dayCostCny: number;
      monthRequests: number;
      monthTokens: number;
      monthCostCny: number;
    }
  >();
  for (const r of periodRows) {
    const uid = String(r.user_id);
    const modelName = String(r.model_name || "");
    const cur = periodMap.get(uid) || {
      dayRequests: 0,
      dayTokens: 0,
      dayCostCny: 0,
      monthRequests: 0,
      monthTokens: 0,
      monthCostCny: 0,
    };
    cur.dayRequests += toNum(r.day_requests);
    cur.dayTokens += toNum(r.day_tokens);
    cur.dayCostCny = round4(
      cur.dayCostCny +
        toNum(r.day_cost_cny) +
        estimateUnbilledTokensCostCny(
          modelName,
          toNum(r.day_unbilled_in),
          toNum(r.day_unbilled_out),
          toNum(r.day_unbilled_cached),
          toNum(r.day_unbilled_total),
        ),
    );
    cur.monthRequests += toNum(r.month_requests);
    cur.monthTokens += toNum(r.month_tokens);
    cur.monthCostCny = round4(
      cur.monthCostCny +
        toNum(r.month_cost_cny) +
        estimateUnbilledTokensCostCny(
          modelName,
          toNum(r.month_unbilled_in),
          toNum(r.month_unbilled_out),
          toNum(r.month_unbilled_cached),
          toNum(r.month_unbilled_total),
        ),
    );
    periodMap.set(uid, cur);
  }

  const dayAmountMap = new Map<string, Map<string, number>>();
  const monthAmountMap = new Map<string, Map<string, number>>();
  for (const r of periodAmountRows) {
    const uid = String(r.user_id);
    const unit = String(r.amount_unit);
    mergeAmounts(dayAmountMap, uid, unit, toNum(r.day_amount));
    mergeAmounts(monthAmountMap, uid, unit, toNum(r.month_amount));
  }

  const windowMap = new Map<
    string,
    {
      requests: number;
      succeeded: number;
      failed: number;
      inputTokens: number;
      outputTokens: number;
      totalTokens: number;
      costCny: number;
      estimatedCostCny: number;
      lastCalledAt: string | null;
    }
  >();
  for (const r of windowRows) {
    const uid = String(r.user_id);
    const modelName = String(r.model_name || "");
    const estCost = estimateUnbilledTokensCostCny(
      modelName,
      toNum(r.unbilled_in),
      toNum(r.unbilled_out),
      toNum(r.unbilled_cached),
      toNum(r.unbilled_total),
    );
    const lastAt = r.last_called_at
      ? new Date(String(r.last_called_at)).toISOString()
      : null;
    const cur = windowMap.get(uid) || {
      requests: 0,
      succeeded: 0,
      failed: 0,
      inputTokens: 0,
      outputTokens: 0,
      totalTokens: 0,
      costCny: 0,
      estimatedCostCny: 0,
      lastCalledAt: null,
    };
    cur.requests += toNum(r.requests);
    cur.succeeded += toNum(r.succeeded);
    cur.failed += toNum(r.failed);
    cur.inputTokens += toNum(r.input_tokens);
    cur.outputTokens += toNum(r.output_tokens);
    cur.totalTokens += toNum(r.total_tokens);
    cur.costCny = round4(cur.costCny + toNum(r.cost_cny) + estCost);
    cur.estimatedCostCny = round4(cur.estimatedCostCny + estCost);
    if (lastAt && (!cur.lastCalledAt || lastAt > cur.lastCalledAt)) {
      cur.lastCalledAt = lastAt;
    }
    windowMap.set(uid, cur);
  }

  const windowAmountMap = new Map<string, Map<string, number>>();
  for (const r of windowAmountRows) {
    mergeAmounts(windowAmountMap, String(r.user_id), String(r.amount_unit), toNum(r.amount));
  }

  const latestMap = new Map<string, Row>();
  for (const r of latestRows) latestMap.set(String(r.user_id), r);

  const totalAmounts = new Map<string, number>();
  let activeAiUsers = 0;
  let limitedUsers = 0;
  let warningUsers = 0;
  let exceededUsers = 0;
  let totalRequests = 0;
  let totalSucceeded = 0;
  let totalFailed = 0;
  let totalInputTokens = 0;
  let totalOutputTokens = 0;
  let totalTokens = 0;
  let totalCostCny = 0;
  let totalEstimatedCostCny = 0;

  const users: UserAiUsageSummaryRow[] = userRows.map((u) => {
    const uid = String(u.id);
    const quota = quotaMap.get(uid) || { ...DEFAULT_QUOTA };
    const pr = periodMap.get(uid);
    const wr = windowMap.get(uid);
    const lr = latestMap.get(uid);

    const today: UserAiPeriodUsage = {
      requests: pr?.dayRequests ?? 0,
      tokens: pr?.dayTokens ?? 0,
      costCny: pr?.dayCostCny ?? 0,
      amounts: toAmountList(dayAmountMap.get(uid)),
    };
    const month: UserAiPeriodUsage = {
      requests: pr?.monthRequests ?? 0,
      tokens: pr?.monthTokens ?? 0,
      costCny: pr?.monthCostCny ?? 0,
      amounts: toAmountList(monthAmountMap.get(uid)),
    };
    const winAmounts = toAmountList(windowAmountMap.get(uid));
    const win = {
      requests: wr?.requests ?? 0,
      succeeded: wr?.succeeded ?? 0,
      failed: wr?.failed ?? 0,
      inputTokens: wr?.inputTokens ?? 0,
      outputTokens: wr?.outputTokens ?? 0,
      totalTokens: wr?.totalTokens ?? 0,
      costCny: wr?.costCny ?? 0,
      amounts: winAmounts,
      lastCalledAt: wr?.lastCalledAt ?? null,
      lastModel: lr?.model ? String(lr.model) : null,
      lastFeatureId: lr?.feature_id ? String(lr.feature_id) : null,
      lastError: lr?.error_code ? String(lr.error_code) : null,
    };

    const { status: quotaStatus, exceededReasons } = computeQuotaStatus(
      quota,
      today,
      month,
    );

    if (win.requests > 0) activeAiUsers += 1;
    if (quota.enabled && hasAnyLimit(quota)) limitedUsers += 1;
    if (quotaStatus === "warning") warningUsers += 1;
    if (quotaStatus === "exceeded") exceededUsers += 1;

    totalRequests += win.requests;
    totalSucceeded += win.succeeded;
    totalFailed += win.failed;
    totalInputTokens += win.inputTokens;
    totalOutputTokens += win.outputTokens;
    totalTokens += win.totalTokens;
    totalCostCny = round4(totalCostCny + win.costCny);
    totalEstimatedCostCny = round4(totalEstimatedCostCny + (wr?.estimatedCostCny ?? 0));
    addAmountsInto(totalAmounts, winAmounts);

    return {
      userId: uid,
      username: String(u.username),
      displayName: String(u.display_name),
      status: String(u.status),
      roleNames: Array.isArray(u.role_names) ? u.role_names.map(String) : [],
      quota,
      quotaStatus,
      exceededReasons,
      today,
      month,
      window: win,
    };
  });

  const unattributedAmounts: UserAiAmountBucket[] = unattrAmountRows
    .map((r) => ({
      unit: String(r.amount_unit),
      amount: round4(toNum(r.amount)),
    }))
    .filter((x) => x.amount > 0);
  let unattrRequests = 0;
  let unattrTokens = 0;
  let unattrCostCny = 0;
  let unattrEstCostCny = 0;
  for (const r of unattrRows) {
    const estCost = estimateUnbilledTokensCostCny(
      String(r.model_name || ""),
      toNum(r.unbilled_in),
      toNum(r.unbilled_out),
      toNum(r.unbilled_cached),
      toNum(r.unbilled_total),
    );
    unattrRequests += toNum(r.requests);
    unattrTokens += toNum(r.total_tokens);
    unattrCostCny = round4(unattrCostCny + toNum(r.cost_cny) + estCost);
    unattrEstCostCny = round4(unattrEstCostCny + estCost);
  }

  return {
    days,
    generatedAt: new Date().toISOString(),
    timezone: "Asia/Shanghai",
    usdToCnyRate: USER_AI_USD_TO_CNY_RATE,
    summary: {
      totalUsers: users.length,
      activeAiUsers,
      limitedUsers,
      warningUsers,
      exceededUsers,
      requests: totalRequests,
      succeeded: totalSucceeded,
      failed: totalFailed,
      inputTokens: totalInputTokens,
      outputTokens: totalOutputTokens,
      totalTokens,
      costCny: totalCostCny,
      estimatedCostCny: totalEstimatedCostCny,
      amounts: toAmountList(totalAmounts),
      unattributed: {
        requests: unattrRequests,
        totalTokens: unattrTokens,
        costCny: unattrCostCny,
        estimatedCostCny: unattrEstCostCny,
        amounts: unattributedAmounts,
      },
    },
    users,
  };
}

/** 读取单个用户账号的 AI 调用下钻详情（按功能、按模型、按日趋势及最近流水） */
export async function readUserAiUsageDetail(
  userId: string,
  rawDays?: unknown,
): Promise<UserAiUsageDetailResponse> {
  const days = parseDays(rawDays);
  const overview = await readUserAiUsageOverview(days);
  const user = overview.users.find((item) => item.userId === userId);
  if (!user) fail("NOT_FOUND", "用户不存在", 404);

  const rangeSql =
    days > 0 ? `AND started_at >= now() - make_interval(days => $3::int)` : "";
  const rangeParams =
    days > 0
      ? [userId, USER_AI_USD_TO_CNY_RATE, days]
      : [userId, USER_AI_USD_TO_CNY_RATE];
  const simpleRangeSql =
    days > 0 ? `AND started_at >= now() - make_interval(days => $2::int)` : "";
  const simpleRangeParams = days > 0 ? [userId, days] : [userId];

  const [featureRows, featureAmountRows, modelRows, modelAmountRows, dailyRows, recentRows] =
    await Promise.all([
      rows(
        db,
        `SELECT
           feature_id,
           COALESCE(NULLIF(response_model, ''), NULLIF(model, ''), '') AS model_name,
           COUNT(*)::bigint AS requests,
           COUNT(*) FILTER (WHERE status IN ('success','responded'))::bigint AS succeeded,
           COUNT(*) FILTER (WHERE status = 'failed')::bigint AS failed,
           COALESCE(SUM(total_tokens), 0)::numeric AS total_tokens,
           COALESCE(SUM(input_tokens) FILTER (WHERE amount IS NULL), 0)::numeric AS unbilled_in,
           COALESCE(SUM(output_tokens) FILTER (WHERE amount IS NULL), 0)::numeric AS unbilled_out,
           COALESCE(SUM(cached_tokens) FILTER (WHERE amount IS NULL), 0)::numeric AS unbilled_cached,
           COALESCE(SUM(total_tokens) FILTER (WHERE amount IS NULL), 0)::numeric AS unbilled_total,
           COALESCE(SUM(
             CASE
               WHEN amount_unit = 'CNY' THEN amount
               WHEN amount_unit = 'USD' THEN amount * $2::numeric
               ELSE 0
             END
           ), 0)::numeric AS cost_cny,
           MAX(started_at) AS last_called_at,
           (ARRAY_AGG(error_code ORDER BY started_at DESC, id DESC) FILTER (WHERE error_code IS NOT NULL))[1] AS last_error
         FROM public.ai_model_usage
         WHERE user_id = $1::bigint ${rangeSql}
         GROUP BY feature_id, model_name`,
        ...rangeParams,
      ).catch((err) => (isMissingSchemaError(err) ? [] : Promise.reject(err))),
      rows(
        db,
        `SELECT feature_id, amount_unit, COALESCE(SUM(amount), 0)::numeric AS amount
         FROM public.ai_model_usage
         WHERE user_id = $1::bigint ${simpleRangeSql}
           AND amount IS NOT NULL AND amount_unit IS NOT NULL
         GROUP BY feature_id, amount_unit`,
        ...simpleRangeParams,
      ).catch((err) => (isMissingSchemaError(err) ? [] : Promise.reject(err))),
      rows(
        db,
        `SELECT
           COALESCE(NULLIF(response_model, ''), NULLIF(model, ''), '未返回型号') AS model_name,
           source,
           COUNT(*)::bigint AS requests,
           COUNT(*) FILTER (WHERE status IN ('success','responded'))::bigint AS succeeded,
           COUNT(*) FILTER (WHERE status = 'failed')::bigint AS failed,
           COALESCE(SUM(total_tokens), 0)::numeric AS total_tokens,
           COALESCE(SUM(input_tokens) FILTER (WHERE amount IS NULL), 0)::numeric AS unbilled_in,
           COALESCE(SUM(output_tokens) FILTER (WHERE amount IS NULL), 0)::numeric AS unbilled_out,
           COALESCE(SUM(cached_tokens) FILTER (WHERE amount IS NULL), 0)::numeric AS unbilled_cached,
           COALESCE(SUM(total_tokens) FILTER (WHERE amount IS NULL), 0)::numeric AS unbilled_total,
           COALESCE(SUM(
             CASE
               WHEN amount_unit = 'CNY' THEN amount
               WHEN amount_unit = 'USD' THEN amount * $2::numeric
               ELSE 0
             END
           ), 0)::numeric AS cost_cny,
           MAX(started_at) AS last_called_at,
           (ARRAY_AGG(error_code ORDER BY started_at DESC, id DESC) FILTER (WHERE error_code IS NOT NULL))[1] AS last_error
         FROM public.ai_model_usage
         WHERE user_id = $1::bigint ${rangeSql}
         GROUP BY model_name, source
         ORDER BY requests DESC, total_tokens DESC`,
        ...rangeParams,
      ).catch((err) => (isMissingSchemaError(err) ? [] : Promise.reject(err))),
      rows(
        db,
        `SELECT
           COALESCE(NULLIF(response_model, ''), NULLIF(model, ''), '未返回型号') AS model_name,
           source,
           amount_unit,
           COALESCE(SUM(amount), 0)::numeric AS amount
         FROM public.ai_model_usage
         WHERE user_id = $1::bigint ${simpleRangeSql}
           AND amount IS NOT NULL AND amount_unit IS NOT NULL
         GROUP BY model_name, source, amount_unit`,
        ...simpleRangeParams,
      ).catch((err) => (isMissingSchemaError(err) ? [] : Promise.reject(err))),
      rows(
        db,
        `SELECT
           to_char(started_at AT TIME ZONE 'Asia/Shanghai', 'YYYY-MM-DD') AS day,
           COALESCE(NULLIF(response_model, ''), NULLIF(model, ''), '') AS model_name,
           COUNT(*)::bigint AS requests,
           COUNT(*) FILTER (WHERE status IN ('success','responded'))::bigint AS succeeded,
           COUNT(*) FILTER (WHERE status = 'failed')::bigint AS failed,
           COALESCE(SUM(total_tokens), 0)::numeric AS total_tokens,
           COALESCE(SUM(input_tokens) FILTER (WHERE amount IS NULL), 0)::numeric AS unbilled_in,
           COALESCE(SUM(output_tokens) FILTER (WHERE amount IS NULL), 0)::numeric AS unbilled_out,
           COALESCE(SUM(cached_tokens) FILTER (WHERE amount IS NULL), 0)::numeric AS unbilled_cached,
           COALESCE(SUM(total_tokens) FILTER (WHERE amount IS NULL), 0)::numeric AS unbilled_total,
           COALESCE(SUM(
             CASE
               WHEN amount_unit = 'CNY' THEN amount
               WHEN amount_unit = 'USD' THEN amount * $2::numeric
               ELSE 0
             END
           ), 0)::numeric AS cost_cny
         FROM public.ai_model_usage
         WHERE user_id = $1::bigint ${rangeSql}
         GROUP BY day, model_name`,
        ...rangeParams,
      ).catch((err) => (isMissingSchemaError(err) ? [] : Promise.reject(err))),
      rows(
        db,
        `SELECT id::text, feature_id, source,
                COALESCE(NULLIF(response_model, ''), NULLIF(model, ''), '') AS model,
                status, input_tokens, output_tokens, cached_tokens, total_tokens,
                amount, amount_unit, http_status, error_code, started_at, completed_at
         FROM public.ai_model_usage
         WHERE user_id = $1::bigint ${simpleRangeSql}
         ORDER BY started_at DESC, id DESC
         LIMIT 30`,
        ...simpleRangeParams,
      ).catch((err) => (isMissingSchemaError(err) ? [] : Promise.reject(err))),
    ]);

  const featureAmountMap = new Map<string, Map<string, number>>();
  for (const r of featureAmountRows) {
    mergeAmounts(featureAmountMap, String(r.feature_id), String(r.amount_unit), toNum(r.amount));
  }

  const modelAmountMap = new Map<string, Map<string, number>>();
  for (const r of modelAmountRows) {
    mergeAmounts(
      modelAmountMap,
      `${r.model_name}|${r.source}`,
      String(r.amount_unit),
      toNum(r.amount),
    );
  }

  const featureAgg = new Map<
    string,
    {
      requests: number;
      succeeded: number;
      failed: number;
      totalTokens: number;
      costCny: number;
      lastCalledAt: string | null;
      lastError: string | null;
    }
  >();
  for (const r of featureRows) {
    const fid = String(r.feature_id);
    const estCost = estimateUnbilledTokensCostCny(
      String(r.model_name || ""),
      toNum(r.unbilled_in),
      toNum(r.unbilled_out),
      toNum(r.unbilled_cached),
      toNum(r.unbilled_total),
    );
    const lastAt = r.last_called_at ? new Date(String(r.last_called_at)).toISOString() : null;
    const cur = featureAgg.get(fid) || {
      requests: 0,
      succeeded: 0,
      failed: 0,
      totalTokens: 0,
      costCny: 0,
      lastCalledAt: null,
      lastError: null,
    };
    cur.requests += toNum(r.requests);
    cur.succeeded += toNum(r.succeeded);
    cur.failed += toNum(r.failed);
    cur.totalTokens += toNum(r.total_tokens);
    cur.costCny = round4(cur.costCny + toNum(r.cost_cny) + estCost);
    if (lastAt && (!cur.lastCalledAt || lastAt > cur.lastCalledAt)) {
      cur.lastCalledAt = lastAt;
      if (r.last_error) cur.lastError = String(r.last_error);
    } else if (!cur.lastError && r.last_error) {
      cur.lastError = String(r.last_error);
    }
    featureAgg.set(fid, cur);
  }

  const dailyAgg = new Map<
    string,
    { requests: number; succeeded: number; failed: number; totalTokens: number; costCny: number }
  >();
  for (const r of dailyRows) {
    const day = String(r.day);
    const estCost = estimateUnbilledTokensCostCny(
      String(r.model_name || ""),
      toNum(r.unbilled_in),
      toNum(r.unbilled_out),
      toNum(r.unbilled_cached),
      toNum(r.unbilled_total),
    );
    const cur = dailyAgg.get(day) || {
      requests: 0,
      succeeded: 0,
      failed: 0,
      totalTokens: 0,
      costCny: 0,
    };
    cur.requests += toNum(r.requests);
    cur.succeeded += toNum(r.succeeded);
    cur.failed += toNum(r.failed);
    cur.totalTokens += toNum(r.total_tokens);
    cur.costCny = round4(cur.costCny + toNum(r.cost_cny) + estCost);
    dailyAgg.set(day, cur);
  }

  return {
    days,
    generatedAt: new Date().toISOString(),
    user,
    byFeature: [...featureAgg.entries()]
      .map(([fid, agg]) => {
        const meta = FEATURE_META.get(fid as never);
        return {
          featureId: fid,
          featureName: meta?.name || fid,
          group: meta?.group || "其他",
          requests: agg.requests,
          succeeded: agg.succeeded,
          failed: agg.failed,
          totalTokens: agg.totalTokens,
          costCny: agg.costCny,
          amounts: toAmountList(featureAmountMap.get(fid)),
          lastCalledAt: agg.lastCalledAt,
          lastError: agg.lastError,
        };
      })
      .sort((a, b) => b.requests - a.requests || b.totalTokens - a.totalTokens),
    byModel: modelRows.map((r) => {
      const modelName = String(r.model_name);
      const source = String(r.source);
      const estCost = estimateUnbilledTokensCostCny(
        modelName,
        toNum(r.unbilled_in),
        toNum(r.unbilled_out),
        toNum(r.unbilled_cached),
        toNum(r.unbilled_total),
      );
      return {
        model: modelName,
        source,
        requests: toNum(r.requests),
        succeeded: toNum(r.succeeded),
        failed: toNum(r.failed),
        totalTokens: toNum(r.total_tokens),
        costCny: round4(toNum(r.cost_cny) + estCost),
        amounts: toAmountList(modelAmountMap.get(`${modelName}|${source}`)),
        lastCalledAt: r.last_called_at ? new Date(String(r.last_called_at)).toISOString() : null,
        lastError: r.last_error ? String(r.last_error) : null,
      };
    }),
    daily: [...dailyAgg.entries()]
      .map(([day, agg]) => ({ day, ...agg }))
      .sort((a, b) => b.day.localeCompare(a.day))
      .slice(0, 31),
    recentCalls: recentRows.map((r) => {
      const fid = String(r.feature_id);
      const meta = FEATURE_META.get(fid as never);
      const amount = toNullableNum(r.amount);
      const model = String(r.model || "");
      const inTok = toNullableNum(r.input_tokens);
      const outTok = toNullableNum(r.output_tokens);
      const totTok = toNullableNum(r.total_tokens);
      const estimatedCostCny =
        amount === null
          ? estimateUnbilledTokensCostCny(
              model,
              inTok ?? 0,
              outTok ?? 0,
              toNum(r.cached_tokens),
              totTok ?? 0,
            ) || null
          : null;
      return {
        id: String(r.id),
        featureId: fid,
        featureName: meta?.name || fid,
        source: String(r.source),
        model,
        status: String(r.status),
        inputTokens: inTok,
        outputTokens: outTok,
        totalTokens: totTok,
        amount,
        amountUnit: r.amount_unit ? String(r.amount_unit) : null,
        estimatedCostCny,
        httpStatus: toNullableNum(r.http_status),
        errorCode: r.error_code ? String(r.error_code) : null,
        startedAt: new Date(String(r.started_at)).toISOString(),
        completedAt: r.completed_at ? new Date(String(r.completed_at)).toISOString() : null,
      };
    }),
  };
}

/** 保存单个用户账号的 AI 算力使用上限配置，记录操作日志 */
export async function saveUserAiQuota(
  c: Context,
  userId: string,
  input: unknown,
): Promise<{ userId: string; quota: UserAiQuotaConfig }> {
  const b = parse(userAiQuotaUpdateSchema, input);
  return command(c, "users/" + userId + "/ai-quota", b, async (tx) => {
    const targetUser = await entity(tx, "users", userId, true);
    const targetSuper = await one(
      tx,
      "SELECT 1 FROM public.user_roles ur JOIN public.roles r ON r.id=ur.role_id WHERE ur.user_id=$1::bigint AND r.code='SUPER_ADMIN'",
      userId,
    );
    if (targetSuper) {
      const actorSuper = await one(
        tx,
        "SELECT 1 FROM public.user_roles ur JOIN public.roles r ON r.id=ur.role_id WHERE ur.user_id=$1::bigint AND r.code='SUPER_ADMIN'",
        c.actor.id,
      );
      if (!actorSuper) {
        fail("FORBIDDEN", "只有超级管理员可以调整超级管理员账号的算力上限", 403);
      }
    }

    const beforeRow = await one(
      tx,
      "SELECT * FROM public.user_ai_quotas WHERE user_id=$1::bigint",
      userId,
    );
    const saved = await one(
      tx,
      `INSERT INTO public.user_ai_quotas(
         user_id, enabled,
         daily_request_limit, monthly_request_limit,
         daily_token_limit, monthly_token_limit,
         daily_cost_cny_limit, monthly_cost_cny_limit,
         note, updated_by, updated_at
       ) VALUES ($1::bigint, $2, $3, $4, $5, $6, $7, $8, $9, $10::bigint, now())
       ON CONFLICT (user_id) DO UPDATE SET
         enabled = EXCLUDED.enabled,
         daily_request_limit = EXCLUDED.daily_request_limit,
         monthly_request_limit = EXCLUDED.monthly_request_limit,
         daily_token_limit = EXCLUDED.daily_token_limit,
         monthly_token_limit = EXCLUDED.monthly_token_limit,
         daily_cost_cny_limit = EXCLUDED.daily_cost_cny_limit,
         monthly_cost_cny_limit = EXCLUDED.monthly_cost_cny_limit,
         note = EXCLUDED.note,
         updated_by = EXCLUDED.updated_by,
         updated_at = now()
       RETURNING *`,
      userId,
      b.enabled,
      b.dailyRequestLimit,
      b.monthlyRequestLimit,
      b.dailyTokenLimit,
      b.monthlyTokenLimit,
      b.dailyCostCnyLimit,
      b.monthlyCostCnyLimit,
      b.note,
      c.actor.id,
    );

    const quota = normalizeQuotaRow(saved);
    await audit(
      tx,
      c,
      "USER_AI_QUOTA_WRITE",
      "user",
      targetUser.id,
      beforeRow ? normalizeQuotaRow(beforeRow) : null,
      quota,
    );

    return { userId, quota };
  });
}
