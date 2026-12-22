import { db, rows, type Row } from "../../../packages/database/src/index.js";
import type {
  AiChannelUsageSummary,
  AiDailyBucket,
  AiDailyDetailRow,
  AiDailyUsageOverviewResponse,
  AiModelUsageSummary,
  AiUsageCategory,
} from "../../../packages/contracts/src/ai-daily-usage.js";
import type { UserAiAmountBucket } from "../../../packages/contracts/src/user-ai-quota.js";
import { USER_AI_USD_TO_CNY_RATE } from "./ai-user-quota.js";
import { estimateUnbilledTokensCostCny } from "./modules/workspace/token-actuary.js";

const toNum = (v: unknown) => {
  const n = Number(v ?? 0);
  return Number.isFinite(n) ? n : 0;
};

const round4 = (v: number) => Math.round(v * 10000) / 10000;
const calcCacheHitRate = (cached: number, input: number): number | null => {
  if (!Number.isFinite(input) || input <= 0) return null;
  const pct = Math.min(100, Math.max(0, (cached / input) * 100));
  return Math.round(pct * 10) / 10;
};

const USAGE_TYPE_LABELS: Record<AiUsageCategory, string> = {
  text: "文本与推理",
  image: "图像创作",
  video: "视频与口播",
  audio: "语音与配音",
  other: "其他",
};

/** 将功能 ID 归类为使用类型（文本/图像/视频/语音/其他） */
export function classifyFeatureUsageCategory(featureId: string): AiUsageCategory {
  if (["assistant_image", "aigc_image"].includes(featureId)) return "image";
  if (["aigc_video", "aigc_lip_sync", "aigc_compile"].includes(featureId))
    return "video";
  if (
    [
      "voice_realtime",
      "voice_audio",
      "commerce_bailian_speech",
      "commerce_bailian_voice_enrollment",
      "browser_dictation",
      "agentai_speech",
      "agentai_voice_clone",
    ].includes(featureId)
  ) {
    return "audio";
  }
  if (
    [
      "assistant_chat",
      "assistant_subscription",
      "assistant_employee",
      "assistant_learning",
      "assistant_intent",
      "assistant_task_planner",
      "assistant_search",
      "assistant_website",
      "assistant_desktop",
      "assistant_browser",
      "ai_decision_router",
      "compass_analysis",
      "product_titles",
      "product_standards",
      "aigc_commerce_script",
      "assistant_team",
      "mastra_team",
      "deerflow_team",
    ].includes(featureId)
  ) {
    return "text";
  }
  return "other";
}

/** 将来源域名归一化为可读算力渠道标识与中文名 */
export function resolveAiChannelMeta(
  rawSource: string,
  relayNameByHost: Map<string, string>,
): { key: string; label: string } {
  const source = String(rawSource || "").trim().toLowerCase();
  if (!source) return { key: "unknown", label: "未知渠道" };
  if (source === "aihubmix.com" || source.endsWith(".aihubmix.com")) {
    return {
      key: "aihubmix.com",
      label: relayNameByHost.get("aihubmix.com") || "AiHubMix",
    };
  }
  if (source === "agentai.token6688.com") {
    return { key: "agentai.token6688.com", label: "AgentAI" };
  }
  if (source === "sanbaobeauty.com" || source.endsWith(".sanbaobeauty.com")) {
    return { key: "sanbaobeauty.com", label: "三宝影像工坊" };
  }
  if (
    source.endsWith(".maas.aliyuncs.com") ||
    source.endsWith(".aliyuncs.com") ||
    source === "dashscope.aliyuncs.com"
  ) {
    return { key: "bailian", label: "阿里云百炼" };
  }
  if (source === "api.runware.ai") {
    return { key: "api.runware.ai", label: "Runware（历史）" };
  }
  if (source === "openrouter.ai") {
    return { key: "openrouter.ai", label: "OpenRouter（历史）" };
  }
  if (source === "queue.fal.run" || source.endsWith(".fal.run")) {
    return { key: "queue.fal.run", label: "fal.ai" };
  }
  if (source === "openspeech.bytedance.com") {
    return { key: "openspeech.bytedance.com", label: "火山引擎" };
  }
  const stationName = relayNameByHost.get(source);
  if (stationName) return { key: source, label: stationName };
  return { key: source, label: source };
}

function parseDays(raw?: unknown): number {
  const n = Number(raw ?? 7);
  if ([7, 14, 30, 90].includes(n)) return n;
  return 7;
}

/** 生成连续 N 天北京时间日期序列（含今天，升序） */
function buildShanghaiDateSeries(days: number, now = new Date()): string[] {
  const fmt = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  const out: string[] = [];
  for (let offset = days - 1; offset >= 0; offset -= 1) {
    const dt = new Date(now.getTime() - offset * 24 * 60 * 60 * 1000);
    out.push(fmt.format(dt));
  }
  return out;
}

function addAmount(map: Map<string, number>, unit: string, amount: number) {
  if (!unit || !Number.isFinite(amount) || amount <= 0) return;
  map.set(unit, round4((map.get(unit) || 0) + amount));
}

function toAmountList(map?: Map<string, number>): UserAiAmountBucket[] {
  if (!map || !map.size) return [];
  return [...map.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([unit, amount]) => ({ unit, amount: round4(amount) }));
}

function addNestedAmount(
  outer: Map<string, Map<string, number>>,
  key: string,
  unit: string,
  amount: number,
) {
  if (!unit || !Number.isFinite(amount) || amount <= 0) return;
  let inner = outer.get(key);
  if (!inner) {
    inner = new Map<string, number>();
    outer.set(key, inner);
  }
  addAmount(inner, unit, amount);
}

/**
 * 按渠道、模型型号、消耗算力（Token 与费用）及调用次数，汇总每日 AI 算力使用情况。
 * 统计周期严格按北京时间（Asia/Shanghai）连续补齐每一天。
 */
export async function readAiDailyUsageOverview(options?: {
  days?: unknown;
  channel?: unknown;
  model?: unknown;
}): Promise<AiDailyUsageOverviewResponse> {
  const days = parseDays(options?.days);
  const filterChannel =
    typeof options?.channel === "string" ? options.channel.trim() : "";
  const filterModel =
    typeof options?.model === "string" ? options.model.trim() : "";

  const dateSeries = buildShanghaiDateSeries(days);
  const dateSet = new Set(dateSeries);

  const [stationRows, usageRows, amountRows] = await Promise.all([
    rows(db, "SELECT name, base_url FROM public.ai_relay_stations").catch(
      () => [] as Row[],
    ),
    rows(
      db,
      `WITH bounds AS (
         SELECT (date_trunc('day', now() AT TIME ZONE 'Asia/Shanghai') - make_interval(days => $1::int)) AT TIME ZONE 'Asia/Shanghai' AS start_at
       )
       SELECT
         to_char(u.started_at AT TIME ZONE 'Asia/Shanghai', 'YYYY-MM-DD') AS day,
         u.source,
         COALESCE(NULLIF(u.response_model, ''), NULLIF(u.model, ''), '未返回型号') AS model_name,
         u.feature_id,
         COUNT(*)::bigint AS requests,
         COUNT(*) FILTER (WHERE u.status IN ('success', 'responded'))::bigint AS succeeded,
         COUNT(*) FILTER (WHERE u.status = 'failed')::bigint AS failed,
         COALESCE(SUM(u.input_tokens), 0)::numeric AS input_tokens,
         COALESCE(SUM(u.output_tokens), 0)::numeric AS output_tokens,
         COALESCE(SUM(u.cached_tokens), 0)::numeric AS cached_tokens,
         COALESCE(SUM(u.total_tokens), 0)::numeric AS total_tokens,
         COALESCE(SUM(u.input_tokens) FILTER (WHERE u.amount IS NULL), 0)::numeric AS unbilled_input_tokens,
         COALESCE(SUM(u.output_tokens) FILTER (WHERE u.amount IS NULL), 0)::numeric AS unbilled_output_tokens,
         COALESCE(SUM(u.cached_tokens) FILTER (WHERE u.amount IS NULL), 0)::numeric AS unbilled_cached_tokens,
         COALESCE(SUM(u.total_tokens) FILTER (WHERE u.amount IS NULL), 0)::numeric AS unbilled_total_tokens,
         COALESCE(SUM(
           CASE
             WHEN u.amount_unit = 'CNY' THEN u.amount
             WHEN u.amount_unit = 'USD' THEN u.amount * $2::numeric
             ELSE 0
           END
         ), 0)::numeric AS cost_cny,
         MAX(u.started_at) AS last_called_at,
         (ARRAY_AGG(u.error_code ORDER BY u.started_at DESC, u.id DESC) FILTER (WHERE u.error_code IS NOT NULL))[1] AS last_error
       FROM public.ai_model_usage u
       CROSS JOIN bounds b
       WHERE u.started_at >= b.start_at
       GROUP BY day, u.source, model_name, u.feature_id`,
      days - 1,
      USER_AI_USD_TO_CNY_RATE,
    ),
    rows(
      db,
      `WITH bounds AS (
         SELECT (date_trunc('day', now() AT TIME ZONE 'Asia/Shanghai') - make_interval(days => $1::int)) AT TIME ZONE 'Asia/Shanghai' AS start_at
       )
       SELECT
         to_char(u.started_at AT TIME ZONE 'Asia/Shanghai', 'YYYY-MM-DD') AS day,
         u.source,
         COALESCE(NULLIF(u.response_model, ''), NULLIF(u.model, ''), '未返回型号') AS model_name,
         u.amount_unit,
         COALESCE(SUM(u.amount), 0)::numeric AS amount
       FROM public.ai_model_usage u
       CROSS JOIN bounds b
       WHERE u.started_at >= b.start_at
         AND u.amount IS NOT NULL
         AND u.amount_unit IS NOT NULL
       GROUP BY day, u.source, model_name, u.amount_unit`,
      days - 1,
    ),
  ]);

  const relayNameByHost = new Map<string, string>();
  for (const st of stationRows) {
    try {
      const host = new URL(String(st.base_url)).hostname.toLowerCase();
      if (host && st.name) relayNameByHost.set(host, String(st.name));
    } catch {
      /* 忽略异常 URL */
    }
  }

  // 先收集全量可选渠道与型号（用于筛选下拉，不受当前筛选限制）
  const availableChannelMap = new Map<string, string>();
  const availableModelSet = new Set<string>();
  for (const r of usageRows) {
    const day = String(r.day);
    if (!dateSet.has(day)) continue;
    const ch = resolveAiChannelMeta(String(r.source || ""), relayNameByHost);
    availableChannelMap.set(ch.key, ch.label);
    availableModelSet.add(String(r.model_name));
  }

  // 聚合原始金额映射：按 day / channel / model / day|channel|model
  const totalAmounts = new Map<string, number>();
  const dayAmounts = new Map<string, Map<string, number>>();
  const channelAmounts = new Map<string, Map<string, number>>();
  const modelAmounts = new Map<string, Map<string, number>>();
  const detailAmounts = new Map<string, Map<string, number>>();

  for (const r of amountRows) {
    const day = String(r.day);
    if (!dateSet.has(day)) continue;
    const ch = resolveAiChannelMeta(String(r.source || ""), relayNameByHost);
    const model = String(r.model_name);
    if (filterChannel && ch.key !== filterChannel) continue;
    if (filterModel && model !== filterModel) continue;

    const unit = String(r.amount_unit);
    const amount = toNum(r.amount);
    addAmount(totalAmounts, unit, amount);
    addNestedAmount(dayAmounts, day, unit, amount);
    addNestedAmount(channelAmounts, ch.key, unit, amount);
    addNestedAmount(modelAmounts, `${model}|${ch.key}`, unit, amount);
    addNestedAmount(detailAmounts, `${day}|${ch.key}|${model}`, unit, amount);
  }

  // 初始化每一天的累加容器
  type DailyAcc = {
    day: string;
    requests: number;
    succeeded: number;
    failed: number;
    inputTokens: number;
    outputTokens: number;
    cachedTokens: number;
    totalTokens: number;
    costCny: number;
    byModel: Map<
      string,
      {
        model: string;
        channelKey: string;
        channelLabel: string;
        requests: number;
        succeeded: number;
        failed: number;
        totalTokens: number;
        costCny: number;
      }
    >;
    byChannel: Map<
      string,
      {
        channelKey: string;
        channelLabel: string;
        requests: number;
        succeeded: number;
        failed: number;
        totalTokens: number;
        costCny: number;
      }
    >;
    byType: Map<
      AiUsageCategory,
      {
        type: AiUsageCategory;
        label: string;
        requests: number;
        totalTokens: number;
        costCny: number;
      }
    >;
  };

  const dailyMap = new Map<string, DailyAcc>();
  for (const day of dateSeries) {
    dailyMap.set(day, {
      day,
      requests: 0,
      succeeded: 0,
      failed: 0,
      inputTokens: 0,
      outputTokens: 0,
      cachedTokens: 0,
      totalTokens: 0,
      costCny: 0,
      byModel: new Map(),
      byChannel: new Map(),
      byType: new Map(),
    });
  }

  const channelMap = new Map<
    string,
    {
      channelKey: string;
      channelLabel: string;
      requests: number;
      succeeded: number;
      failed: number;
      inputTokens: number;
      outputTokens: number;
      cachedTokens: number;
      totalTokens: number;
      costCny: number;
      models: Set<string>;
      lastCalledAt: string | null;
    }
  >();

  const modelMap = new Map<
    string,
    {
      model: string;
      channelKey: string;
      channelLabel: string;
      requests: number;
      succeeded: number;
      failed: number;
      inputTokens: number;
      outputTokens: number;
      cachedTokens: number;
      totalTokens: number;
      costCny: number;
      lastCalledAt: string | null;
      lastError: string | null;
    }
  >();

  const detailMap = new Map<string, AiDailyDetailRow>();

  let totalRequests = 0;
  let totalSucceeded = 0;
  let totalFailed = 0;
  let totalInputTokens = 0;
  let totalOutputTokens = 0;
  let totalCachedTokens = 0;
  let totalTokens = 0;
  let totalCostCny = 0;
  let totalEstimatedCostCny = 0;

  for (const r of usageRows) {
    const day = String(r.day);
    const dayAcc = dailyMap.get(day);
    if (!dayAcc) continue;

    const ch = resolveAiChannelMeta(String(r.source || ""), relayNameByHost);
    const model = String(r.model_name);
    if (filterChannel && ch.key !== filterChannel) continue;
    if (filterModel && model !== filterModel) continue;

    const featureId = String(r.feature_id || "");
    const category = classifyFeatureUsageCategory(featureId);
    const reqs = toNum(r.requests);
    const succ = toNum(r.succeeded);
    const failCount = toNum(r.failed);
    const inTok = toNum(r.input_tokens);
    const outTok = toNum(r.output_tokens);
    const cachedTok = Math.min(inTok > 0 ? inTok : toNum(r.cached_tokens), toNum(r.cached_tokens));
    const totTok = toNum(r.total_tokens);
    const exactCostCny = round4(toNum(r.cost_cny));
    const estCostCny = estimateUnbilledTokensCostCny(
      model,
      toNum(r.unbilled_input_tokens),
      toNum(r.unbilled_output_tokens),
      toNum(r.unbilled_cached_tokens),
      toNum(r.unbilled_total_tokens),
    );
    const costCny = round4(exactCostCny + estCostCny);
    const lastCalledAt = r.last_called_at
      ? new Date(String(r.last_called_at)).toISOString()
      : null;
    const lastError = r.last_error ? String(r.last_error) : null;

    totalRequests += reqs;
    totalSucceeded += succ;
    totalFailed += failCount;
    totalInputTokens += inTok;
    totalOutputTokens += outTok;
    totalCachedTokens += cachedTok;
    totalTokens += totTok;
    totalCostCny = round4(totalCostCny + costCny);
    totalEstimatedCostCny = round4(totalEstimatedCostCny + estCostCny);

    // 1) 日总计
    dayAcc.requests += reqs;
    dayAcc.succeeded += succ;
    dayAcc.failed += failCount;
    dayAcc.inputTokens += inTok;
    dayAcc.outputTokens += outTok;
    dayAcc.cachedTokens += cachedTok;
    dayAcc.totalTokens += totTok;
    dayAcc.costCny = round4(dayAcc.costCny + costCny);

    // 2) 日内按模型（同日同模型合并不同功能）
    const dayModelEntry = dayAcc.byModel.get(model) || {
      model,
      channelKey: ch.key,
      channelLabel: ch.label,
      requests: 0,
      succeeded: 0,
      failed: 0,
      totalTokens: 0,
      costCny: 0,
    };
    dayModelEntry.requests += reqs;
    dayModelEntry.succeeded += succ;
    dayModelEntry.failed += failCount;
    dayModelEntry.totalTokens += totTok;
    dayModelEntry.costCny = round4(dayModelEntry.costCny + costCny);
    dayAcc.byModel.set(model, dayModelEntry);

    // 3) 日内按渠道
    const dayChannelEntry = dayAcc.byChannel.get(ch.key) || {
      channelKey: ch.key,
      channelLabel: ch.label,
      requests: 0,
      succeeded: 0,
      failed: 0,
      totalTokens: 0,
      costCny: 0,
    };
    dayChannelEntry.requests += reqs;
    dayChannelEntry.succeeded += succ;
    dayChannelEntry.failed += failCount;
    dayChannelEntry.totalTokens += totTok;
    dayChannelEntry.costCny = round4(dayChannelEntry.costCny + costCny);
    dayAcc.byChannel.set(ch.key, dayChannelEntry);

    // 4) 日内按使用类型
    const dayTypeEntry = dayAcc.byType.get(category) || {
      type: category,
      label: USAGE_TYPE_LABELS[category],
      requests: 0,
      totalTokens: 0,
      costCny: 0,
    };
    dayTypeEntry.requests += reqs;
    dayTypeEntry.totalTokens += totTok;
    dayTypeEntry.costCny = round4(dayTypeEntry.costCny + costCny);
    dayAcc.byType.set(category, dayTypeEntry);

    // 5) 全局按渠道汇总
    const chAcc = channelMap.get(ch.key) || {
      channelKey: ch.key,
      channelLabel: ch.label,
      requests: 0,
      succeeded: 0,
      failed: 0,
      inputTokens: 0,
      outputTokens: 0,
      cachedTokens: 0,
      totalTokens: 0,
      costCny: 0,
      models: new Set<string>(),
      lastCalledAt: null,
    };
    chAcc.requests += reqs;
    chAcc.succeeded += succ;
    chAcc.failed += failCount;
    chAcc.inputTokens += inTok;
    chAcc.outputTokens += outTok;
    chAcc.cachedTokens += cachedTok;
    chAcc.totalTokens += totTok;
    chAcc.costCny = round4(chAcc.costCny + costCny);
    chAcc.models.add(model);
    if (lastCalledAt && (!chAcc.lastCalledAt || lastCalledAt > chAcc.lastCalledAt)) {
      chAcc.lastCalledAt = lastCalledAt;
    }
    channelMap.set(ch.key, chAcc);

    // 6) 全局按模型汇总
    const mKey = `${model}|${ch.key}`;
    const mAcc = modelMap.get(mKey) || {
      model,
      channelKey: ch.key,
      channelLabel: ch.label,
      requests: 0,
      succeeded: 0,
      failed: 0,
      inputTokens: 0,
      outputTokens: 0,
      cachedTokens: 0,
      totalTokens: 0,
      costCny: 0,
      lastCalledAt: null,
      lastError: null,
    };
    mAcc.requests += reqs;
    mAcc.succeeded += succ;
    mAcc.failed += failCount;
    mAcc.inputTokens += inTok;
    mAcc.outputTokens += outTok;
    mAcc.cachedTokens += cachedTok;
    mAcc.totalTokens += totTok;
    mAcc.costCny = round4(mAcc.costCny + costCny);
    if (lastCalledAt && (!mAcc.lastCalledAt || lastCalledAt > mAcc.lastCalledAt)) {
      mAcc.lastCalledAt = lastCalledAt;
      if (lastError) mAcc.lastError = lastError;
    } else if (!mAcc.lastError && lastError) {
      mAcc.lastError = lastError;
    }
    modelMap.set(mKey, mAcc);

    // 7) 每日 × 渠道 × 模型明细
    const dKey = `${day}|${ch.key}|${model}`;
    const dAcc = detailMap.get(dKey) || {
      id: dKey,
      day,
      channelKey: ch.key,
      channelLabel: ch.label,
      model,
      requests: 0,
      succeeded: 0,
      failed: 0,
      inputTokens: 0,
      outputTokens: 0,
      cachedTokens: 0,
      totalTokens: 0,
      costCny: 0,
      amounts: [],
    };
    dAcc.requests += reqs;
    dAcc.succeeded += succ;
    dAcc.failed += failCount;
    dAcc.inputTokens += inTok;
    dAcc.outputTokens += outTok;
    dAcc.cachedTokens += cachedTok;
    dAcc.totalTokens += totTok;
    dAcc.costCny = round4(dAcc.costCny + costCny);
    detailMap.set(dKey, dAcc);
  }

  const daily: AiDailyBucket[] = dateSeries.map((day) => {
    const acc = dailyMap.get(day)!;
    return {
      day,
      requests: acc.requests,
      succeeded: acc.succeeded,
      failed: acc.failed,
      inputTokens: acc.inputTokens,
      outputTokens: acc.outputTokens,
      cachedTokens: acc.cachedTokens,
      cacheHitRate: calcCacheHitRate(acc.cachedTokens, acc.inputTokens),
      totalTokens: acc.totalTokens,
      costCny: acc.costCny,
      amounts: toAmountList(dayAmounts.get(day)),
      byModel: [...acc.byModel.values()].sort(
        (a, b) =>
          b.costCny - a.costCny ||
          b.totalTokens - a.totalTokens ||
          b.requests - a.requests,
      ),
      byChannel: [...acc.byChannel.values()].sort(
        (a, b) =>
          b.costCny - a.costCny ||
          b.totalTokens - a.totalTokens ||
          b.requests - a.requests,
      ),
      byType: [...acc.byType.values()].sort(
        (a, b) =>
          b.costCny - a.costCny ||
          b.totalTokens - a.totalTokens ||
          b.requests - a.requests,
      ),
    };
  });

  const channels: AiChannelUsageSummary[] = [...channelMap.values()]
    .map((c) => ({
      channelKey: c.channelKey,
      channelLabel: c.channelLabel,
      requests: c.requests,
      succeeded: c.succeeded,
      failed: c.failed,
      inputTokens: c.inputTokens,
      outputTokens: c.outputTokens,
      cachedTokens: c.cachedTokens,
      cacheHitRate: calcCacheHitRate(c.cachedTokens, c.inputTokens),
      totalTokens: c.totalTokens,
      costCny: c.costCny,
      amounts: toAmountList(channelAmounts.get(c.channelKey)),
      modelsCount: c.models.size,
      lastCalledAt: c.lastCalledAt,
    }))
    .sort(
      (a, b) =>
        b.totalTokens - a.totalTokens ||
        b.costCny - a.costCny ||
        b.requests - a.requests,
    );

  const models: AiModelUsageSummary[] = [...modelMap.values()]
    .map((m) => ({
      model: m.model,
      channelKey: m.channelKey,
      channelLabel: m.channelLabel,
      requests: m.requests,
      succeeded: m.succeeded,
      failed: m.failed,
      inputTokens: m.inputTokens,
      outputTokens: m.outputTokens,
      cachedTokens: m.cachedTokens,
      cacheHitRate: calcCacheHitRate(m.cachedTokens, m.inputTokens),
      totalTokens: m.totalTokens,
      costCny: m.costCny,
      amounts: toAmountList(modelAmounts.get(`${m.model}|${m.channelKey}`)),
      lastCalledAt: m.lastCalledAt,
      lastError: m.lastError,
    }))
    .sort(
      (a, b) =>
        b.totalTokens - a.totalTokens ||
        b.costCny - a.costCny ||
        b.requests - a.requests,
    );

  const dailyDetails: AiDailyDetailRow[] = [...detailMap.values()]
    .map((row) => ({
      ...row,
      amounts: toAmountList(detailAmounts.get(row.id)),
    }))
    .sort(
      (a, b) =>
        b.day.localeCompare(a.day) ||
        b.totalTokens - a.totalTokens ||
        b.requests - a.requests,
    );

  return {
    days,
    generatedAt: new Date().toISOString(),
    timezone: "Asia/Shanghai",
    usdToCnyRate: USER_AI_USD_TO_CNY_RATE,
    filters: {
      channel: filterChannel,
      model: filterModel,
    },
    availableChannels: [...availableChannelMap.entries()]
      .map(([key, label]) => ({ key, label }))
      .sort((a, b) => a.label.localeCompare(b.label, "zh-CN")),
    availableModels: [...availableModelSet].sort((a, b) => a.localeCompare(b)),
    summary: {
      requests: totalRequests,
      succeeded: totalSucceeded,
      failed: totalFailed,
      inputTokens: totalInputTokens,
      outputTokens: totalOutputTokens,
      cachedTokens: totalCachedTokens,
      cacheHitRate: calcCacheHitRate(totalCachedTokens, totalInputTokens),
      totalTokens,
      costCny: totalCostCny,
      estimatedCostCny: totalEstimatedCostCny,
      amounts: toAmountList(totalAmounts),
      activeDays: daily.filter((d) => d.requests > 0).length,
      activeChannels: channels.length,
      activeModels: models.length,
    },
    daily,
    channels,
    models,
    dailyDetails,
  };
}
