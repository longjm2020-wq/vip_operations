import { randomUUID } from "node:crypto";
import { db, one } from "../../../../../packages/database/src/index.js";
import {
  employeeLocalSkillCreateSchema,
  employeeMemberId,
  employeeProfileSchema,
  type ActuaryAuditReport,
  type ActuaryRecommendation,
  type EmployeeCostStats,
  type EmployeeLocalSkill,
} from "../../../../../packages/contracts/src/assistant-employees.js";
import type {
  TeamDifficulty,
  TeamExecutionRouteMode,
  TeamStep,
  TeamTokenLedger,
  TeamTokenUsageBucket,
} from "../../../../../packages/contracts/src/assistant-team.js";
import type { AgentFile } from "../../../../../packages/contracts/src/assistant-agent.js";
import { fail, parse, type Context } from "../../core.js";
import type { CultivationQueryExecutor } from "./employee-cultivation.js";

const USD_TO_RMB = 7.25;
const DEFAULT_TASK_BUDGET_RMB = 12;

export type LedgerPurpose =
  | "plan"
  | "knowledge"
  | "execute"
  | "review"
  | "rework";

export type UsageSample = {
  model: string;
  provider?: string;
  inputTokens: number;
  outputTokens: number;
  reasoningTokens: number;
  cachedTokens: number;
  totalTokens: number;
  costRmb: number;
  exactCost: boolean;
  cacheReported?: boolean;
  estimatedWrites?: boolean;
  reportedInput?: number;
  reportedOutput?: number;
  receipt?: { unit: "CNY" | "USD"; amount: number };
};

export type ZeroTokenRefereeResult =
  | { passed: true }
  | { passed: false; reason: string; code: string };

/** 按主流大模型百万 Token 单价（USD / 1M tokens）估算费用，优先用于上游未返回实付金额时的精准精算。 */
const MODEL_PRICE_PER_MILLION_USD: Array<{
  pattern: RegExp;
  input: number;
  cachedInput: number;
  output: number;
}> = [
  // OpenAI GPT-5 / GPT-6 / o3 / o4 系列
  { pattern: /gpt-5\.4-mini|gpt-5-mini|gpt-4o-mini|o4-mini|o3-mini/i, input: 0.4, cachedInput: 0.1, output: 1.6 },
  { pattern: /gpt-5\.4-nano|gpt-5-nano|gpt-4\.1-nano/i, input: 0.12, cachedInput: 0.03, output: 0.5 },
  { pattern: /gpt-6|gpt-5|o3|o1/i, input: 2.5, cachedInput: 0.625, output: 10.0 },
  { pattern: /gpt-4\.1|gpt-4o/i, input: 2.0, cachedInput: 0.5, output: 8.0 },
  // Google Gemini 系列（含 AiHubMix VertexAI Gemini 4 / Helium / Decision 实测结算单价）
  { pattern: /gemini(?:[-_.\s]?4)?.*helium/i, input: 1.65, cachedInput: 0.0825, output: 8.25 },
  { pattern: /gemini.*decision/i, input: 0.1, cachedInput: 0.025, output: 0.3 },
  { pattern: /gemini-4.*argon/i, input: 4.4, cachedInput: 1.1, output: 22.0 },
  { pattern: /gemini-4.*neon/i, input: 3.3, cachedInput: 0.825, output: 16.5 },
  { pattern: /gemini-4.*carbon/i, input: 1.65, cachedInput: 0.41, output: 8.25 },
  { pattern: /gemini-4.*hydrogen/i, input: 0.44, cachedInput: 0.11, output: 2.2 },
  { pattern: /gemini.*flash-lite|gemini-2\.0-flash-lite/i, input: 0.1, cachedInput: 0.025, output: 0.4 },
  { pattern: /gemini.*flash/i, input: 0.3, cachedInput: 0.075, output: 2.5 },
  { pattern: /gemini.*pro/i, input: 1.25, cachedInput: 0.31, output: 10.0 },
  // Anthropic Claude 系列
  { pattern: /claude.*haiku/i, input: 0.8, cachedInput: 0.08, output: 4.0 },
  { pattern: /claude.*sonnet/i, input: 3.0, cachedInput: 0.3, output: 15.0 },
  { pattern: /claude.*opus/i, input: 15.0, cachedInput: 1.5, output: 75.0 },
  // DeepSeek / Qwen / Doubao 等高性价比国产主力
  { pattern: /deepseek-r1|deepseek-reasoner/i, input: 0.55, cachedInput: 0.14, output: 2.19 },
  { pattern: /deepseek/i, input: 0.27, cachedInput: 0.07, output: 1.1 },
  { pattern: /qwen.*turbo|qwen.*flash/i, input: 0.08, cachedInput: 0.02, output: 0.3 },
  { pattern: /qwen.*plus|qwen3|doubao|glm|kimi|moonshot/i, input: 0.4, cachedInput: 0.1, output: 1.6 },
  { pattern: /qwen.*max/i, input: 1.4, cachedInput: 0.35, output: 5.6 },
];

const roundRmb = (n: number) => Math.round(Math.max(0, n) * 10000) / 10000;

export function emptyUsageBucket(): TeamTokenUsageBucket {
  return {
    calls: 0,
    inputTokens: 0,
    outputTokens: 0,
    reasoningTokens: 0,
    cachedTokens: 0,
    totalTokens: 0,
    costRmb: 0,
    exactCostCalls: 0,
  };
}

export function estimateModelCostRmb(
  model: string,
  inputTokens: number,
  outputTokens: number,
  cachedTokens = 0,
  cacheWriteTokens = 0,
): number {
  // AiHubMix model cards (2026-12-15 / 2026-12-19). The long-context tier applies to the whole request.
  const variant = /(?:^|[/:])gpt-6\.[23]-(astra|sol)(?:-\d{4}-\d{2}-\d{2})?$/i.exec(model)?.[1]?.toLowerCase();
  const long = inputTokens > 272000;
  const base = variant === "astra" ? 8 : 2;
  const matched = variant
    ? { input: base * (long ? 2 : 1), cachedInput: base * (long ? 0.1 : 0.05), output: base * (long ? 7.5 : 5) }
    : MODEL_PRICE_PER_MILLION_USD.find((row) => row.pattern.test(model || "")) ||
      { input: 1.0, cachedInput: 0.25, output: 4.0 };
  const safeCached = Math.min(Math.max(0, cachedTokens), Math.max(0, inputTokens));
  const uncachedInput = Math.max(0, inputTokens - safeCached);
  const writes = variant ? Math.min(uncachedInput, Math.max(0, cacheWriteTokens)) : 0;
  const usd =
    ((uncachedInput - writes) * matched.input +
      writes * matched.input * 1.25 +
      safeCached * matched.cachedInput +
      Math.max(0, outputTokens) * matched.output) /
    1_000_000;
  return roundRmb(usd * USD_TO_RMB);
}

/**
 * 为上游未回传实付金额（amount IS NULL）但已产生有效 Token 的调用估算参考人民币费用，
 * 供全员算力监控、费用上限护栏与每日看板统一复用。
 */
export function estimateUnbilledTokensCostCny(
  model: string,
  inputTokens: number,
  outputTokens: number,
  cachedTokens = 0,
  totalTokens = 0,
): number {
  const safeIn = Number.isFinite(inputTokens) && inputTokens > 0 ? inputTokens : 0;
  const safeOut = Number.isFinite(outputTokens) && outputTokens > 0 ? outputTokens : 0;
  const safeTotal = Number.isFinite(totalTokens) && totalTokens > 0 ? totalTokens : 0;
  if (safeIn <= 0 && safeOut <= 0 && safeTotal <= 0) return 0;
  const effIn = safeIn > 0 || safeOut > 0 ? safeIn : Math.round(safeTotal * 0.8);
  const effOut = safeIn > 0 || safeOut > 0 ? safeOut : Math.max(0, safeTotal - effIn);
  const effCached = Number.isFinite(cachedTokens) && cachedTokens > 0 ? Math.min(effIn, cachedTokens) : 0;
  return estimateModelCostRmb(model, effIn, effOut, effCached);
}

const reportedNumber = (v: unknown): number | undefined => {
  const n = typeof v === "number" ? v :
    typeof v === "string" && /^\d+(?:\.\d+)?$/.test(v.trim()) ? Number(v) : NaN;
  return Number.isFinite(n) && n >= 0 && n <= 1e15 ? n : undefined;
};
const finiteNonNeg = (v: unknown) => reportedNumber(v) ?? 0;

export function extractUsageSample(
  payload: unknown,
  modelName: string,
  provider?: string,
  aiHubMix = false,
): UsageSample | null {
  if (!payload || typeof payload !== "object") return null;
  const root = payload as Record<string, any>;
  const usage = root.usage && typeof root.usage === "object" ? root.usage : {};
  const input = reportedNumber(usage.prompt_tokens ?? usage.input_tokens);
  const output = reportedNumber(usage.completion_tokens ?? usage.output_tokens);
  const total = reportedNumber(usage.total_tokens);
  const inputTokens = Math.round(input ?? (total != null && output != null ? Math.max(0, total-output) : 0));
  const outputTokens = Math.round(output ?? (total != null && input != null ? Math.max(0, total-input) : 0));
  const reasoningTokens = Math.round(
    finiteNonNeg(
      usage.completion_tokens_details?.reasoning_tokens ??
        usage.output_tokens_details?.reasoning_tokens ??
        usage.reasoning_tokens,
    ),
  );
  const details = usage.prompt_tokens_details ?? usage.input_tokens_details;
  const read = reportedNumber(details?.cached_tokens ?? usage.cache_read_input_tokens ??
    usage.cached_content_token_count ?? usage.cached_tokens);
  const cachedTokens = Math.min(inputTokens, Math.round(read ?? 0));
  const totalTokens = Math.round(total || inputTokens + outputTokens);
  const actualModel = (typeof root.model === "string" && root.model.trim()) || modelName;
  const cny = reportedNumber(usage.cost_rmb);
  const microUsd = reportedNumber(root.actual_cost_micro_usd);
  const amount = reportedNumber(usage.cost ?? usage.total_cost);
  const unit = String(usage.currency || usage.cost_currency || "").toUpperCase();
  let receipt: UsageSample["receipt"];
  if (cny != null) receipt = { unit: "CNY", amount: cny };
  else if (microUsd != null) receipt = { unit: "USD", amount: microUsd / 1_000_000 };
  else if (amount != null && (unit === "CNY" || unit === "USD"))
    receipt = { unit, amount };

  // Missing input/output cannot be priced as zero. Leave the goal hold in place.
  if (!receipt && (!totalTokens || (input == null && output == null) ||
      (total == null && (input == null || output == null)))) return null;
  // Some relay responses omit cache writes entirely. Use a conservative
  // write-rate budget for eligible 6.2 prompts, never a fabricated token receipt.
  const writes = reportedNumber(details?.cache_write_tokens ?? usage.cache_write_tokens);
  const estimatedWrites = !receipt && aiHubMix && writes == null &&
    inputTokens >= 1024 && inputTokens > cachedTokens &&
    /(?:^|[/:])gpt-6\.[23]-(?:astra|sol)(?:-\d{4}-\d{2}-\d{2})?$/i.test(actualModel);
  const costRmb = receipt
    ? roundRmb(receipt.amount * (receipt.unit === "USD" ? USD_TO_RMB : 1))
    : estimateModelCostRmb(actualModel, inputTokens, outputTokens, cachedTokens,
        writes ?? (estimatedWrites ? inputTokens - cachedTokens : 0));

  return {
    model: actualModel,
    provider,
    inputTokens,
    outputTokens,
    reasoningTokens,
    cachedTokens,
    totalTokens,
    costRmb,
    exactCost: !!receipt,
    receipt,
    cacheReported: read != null && input != null,
    estimatedWrites,
    reportedInput: input,
    reportedOutput: output,
  };
}

/**
 * 事前路由精算：判断本任务应采用纯本机静默、云端+本机混合，还是云端分级路由，并输出理由。
 */
export function evaluateTaskRoutingPlan(
  goal: string,
  hasLocalDir: boolean,
  localDesktopReady: boolean,
): {
  recommendedRoute: TeamExecutionRouteMode;
  routeReason: string;
  preFlightQuotes: {
    localSilent: string;
    hybrid: string;
    cloudTiered: string;
  };
} {
  const g = String(goal || "");
  const isMediaBatch =
    /修图|精修|抠图|白底|主图|调色|换背景|剪辑|剪视频|混剪|成片|拼接|裁切/u.test(g);
  const isDataBatch =
    /表格|excel|xlsx|csv|重命名|整理文件夹|盘点|汇总|去重|合并文件|批量导出|文档提取|pdf/i.test(
      g,
    );
  const wantsAiDeepRetouch =
    /碎发|重褶|换景|ai精修|深度精修|混合模式|hybrid|高端商业/i.test(g);

  if (hasLocalDir && localDesktopReady) {
    if (isMediaBatch && wantsAiDeepRetouch) {
      return {
        recommendedRoute: "hybrid",
        routeReason:
          "检测到本机目录且要求深度商业精修：推荐「混合模式（前 2~3 张主图走云端标杆 + 其余辅图由本机 GPU 静默对齐）」，省 75%~85% 云端费用且零前台冲突。",
        preFlightQuotes: {
          localSilent: "纯本地静默档：约 ¥0.02（0 生图费，~1.6s/张）",
          hybrid: "推荐混合档：约 ¥0.60~1.20（主图云端精修 + 辅图本机对齐，省 80%）",
          cloudTiered: "全云端旗舰档：约 ¥3.50~8.00（全量云端 AI + 视觉盲审）",
        },
      };
    }
    if (isMediaBatch || isDataBatch) {
      return {
        recommendedRoute: "local_silent",
        routeReason:
          "检测到本机目录与确定性批处理需求，小序桌面端在线：优先走本机后台无窗 Python 静默脚本（0 生图/处理 Token、零前台键鼠抢占、多通道并发不排队）。",
        preFlightQuotes: {
          localSilent: "推荐本地静默档：约 ¥0.02~0.08（仅调度 Token，执行 0 费用）",
          hybrid: "混合档：约 ¥0.50~1.20（局部云端创意 + 本机批处理）",
          cloudTiered: "纯云端档：约 ¥2.00~6.00（全量上传+大模型逐件处理）",
        },
      };
    }
  }

  return {
    recommendedRoute: "cloud_tiered",
    routeReason:
      "纯认知创作/研究或无本机目录任务：启用「云端分级级联路由（Fast 探路 → 返工才升档旗舰）+ 三层 Prompt Cache 冻结 + DAG 真并行」控本保质。",
    preFlightQuotes: {
      localSilent: "本地静默档：不适用（当前无本机批处理目录）",
      hybrid: "混合档：如需落盘本机文件可随时附带本机文件夹路径",
      cloudTiered: "推荐云端分级档：约 ¥0.15~1.50（按难度分档 + 缓存复用 + 0 Token 代码初审）",
    },
  };
}

export function createEmptyTokenLedger(options: {
  budgetLimitRmb?: number;
  recommendedRoute?: TeamExecutionRouteMode;
  routeReason?: string;
}): TeamTokenLedger {
  const limit =
    typeof options.budgetLimitRmb === "number" &&
    Number.isFinite(options.budgetLimitRmb) &&
    options.budgetLimitRmb >= 0.5
      ? roundRmb(options.budgetLimitRmb)
      : DEFAULT_TASK_BUDGET_RMB;
  return {
    ...emptyUsageBucket(),
    cacheHitRate: 0,
    reworkTokens: 0,
    reworkCostRmb: 0,
    estimatedSavedRmb: 0,
    localSilentJobs: 0,
    codeRefereeBlocked: 0,
    cascadeEscalations: 0,
    contextFoldedChars: 0,
    budgetLimitRmb: limit,
    budgetWarned: false,
    budgetExceeded: false,
    recommendedRoute: options.recommendedRoute || "cloud_tiered",
    routeReason: options.routeReason || "",
    byPurpose: {
      plan: emptyUsageBucket(),
      knowledge: emptyUsageBucket(),
      execute: emptyUsageBucket(),
      review: emptyUsageBucket(),
      rework: emptyUsageBucket(),
    },
    byModel: [],
    byEmployee: [],
  };
}

function addIntoBucket(target: TeamTokenUsageBucket, s: UsageSample): void {
  target.calls += 1;
  target.inputTokens += s.inputTokens;
  target.outputTokens += s.outputTokens;
  target.reasoningTokens += s.reasoningTokens;
  target.cachedTokens += s.cachedTokens;
  target.totalTokens += s.totalTokens;
  target.costRmb = roundRmb(target.costRmb + s.costRmb);
  if (s.exactCost) target.exactCostCalls += 1;
  if (s.cacheReported) {
    const stats = target.reportedCache ??= { calls: 0, input: 0, read: 0 };
    stats.calls++;
    stats.input += s.inputTokens;
    stats.read += s.cachedTokens;
  }
  const costs = target.receipts ??= { usd: 0, cny: 0, calls: 0, estimatedRmb: 0, estimates: 0 };
  if (s.receipt) {
    costs.calls++;
    if (s.receipt.unit === "USD") costs.usd += s.receipt.amount;
    else costs.cny += s.receipt.amount;
  } else if (!s.exactCost) {
    costs.estimates++;
    costs.estimatedRmb = roundRmb(costs.estimatedRmb + s.costRmb);
  }
}

/**
 * 将单次模型调用消耗实时记入多维精算账本（同步更新总账、分环节、分模型、分员工、缓存命中率与返工浪费）。
 */
export function recordLedgerUsage(
  ledger: TeamTokenLedger,
  sample: UsageSample,
  meta: {
    purpose: "plan" | "knowledge" | "execute" | "review";
    attempt?: number;
    memberId?: string;
    memberName?: string;
    step?: TeamStep;
  },
): { hitBudgetWarning: boolean; hitBudgetExceeded: boolean } {
  const isRework = (meta.attempt || 1) > 1 && (meta.purpose === "execute" || meta.purpose === "review");
  const purposeKey: LedgerPurpose = isRework ? "rework" : meta.purpose;

  addIntoBucket(ledger, sample);
  addIntoBucket(ledger.byPurpose[purposeKey], sample);

  if (isRework) {
    ledger.reworkTokens += sample.totalTokens;
    ledger.reworkCostRmb = roundRmb(ledger.reworkCostRmb + sample.costRmb);
  }

  // 缓存命中带来的估算节省（缓存输入比普通输入约省 75%）
  if (sample.cachedTokens > 0) {
    const fullIn = estimateModelCostRmb(sample.model, sample.cachedTokens, 0, 0);
    const cachedIn = estimateModelCostRmb(
      sample.model,
      sample.cachedTokens,
      0,
      sample.cachedTokens,
    );
    ledger.estimatedSavedRmb = roundRmb(
      ledger.estimatedSavedRmb + Math.max(0, fullIn - cachedIn),
    );
  }

  ledger.cacheHitRate =
    ledger.inputTokens > 0
      ? Math.min(100, Math.round((ledger.cachedTokens / ledger.inputTokens) * 100))
      : 0;

  // 分模型汇总
  let modelRow = ledger.byModel.find((m) => m.model === sample.model);
  if (!modelRow) {
    modelRow = { ...emptyUsageBucket(), model: sample.model, provider: sample.provider };
    ledger.byModel.push(modelRow);
  }
  addIntoBucket(modelRow, sample);

  // 分员工汇总
  if (meta.memberId) {
    let empRow = ledger.byEmployee.find((e) => e.memberId === meta.memberId);
    if (!empRow) {
      empRow = {
        ...emptyUsageBucket(),
        memberId: meta.memberId,
        memberName: meta.memberName || meta.memberId,
        reworkTokens: 0,
        reworkCostRmb: 0,
      };
      ledger.byEmployee.push(empRow);
    }
    addIntoBucket(empRow, sample);
    if (isRework) {
      empRow.reworkTokens += sample.totalTokens;
      empRow.reworkCostRmb = roundRmb(empRow.reworkCostRmb + sample.costRmb);
    }
  }

  // 单步汇总
  if (meta.step) {
    if (!meta.step.tokenUsage) meta.step.tokenUsage = emptyUsageBucket();
    addIntoBucket(meta.step.tokenUsage, sample);
  }

  let hitBudgetWarning = false;
  let hitBudgetExceeded = false;
  if (ledger.budgetLimitRmb > 0) {
    if (!ledger.budgetWarned && ledger.costRmb >= ledger.budgetLimitRmb * 0.8) {
      ledger.budgetWarned = true;
      hitBudgetWarning = true;
    }
    if (!ledger.budgetExceeded && ledger.costRmb >= ledger.budgetLimitRmb) {
      ledger.budgetExceeded = true;
      hitBudgetExceeded = true;
    }
  }

  return { hitBudgetWarning, hitBudgetExceeded };
}

/** 估算本机静默脚本替代云端处理所省下的金额（元）：每张修图约 ¥0.45，每段剪辑约 ¥1.20，每批表格/文件处理约 ¥0.25。 */
export function estimateLocalSilentSavingRmb(
  scriptKind: "retouch_batch" | "video_edit_batch" | "silent_data_batch",
  itemCount = 1,
): number {
  const count = Math.max(1, Math.min(200, Math.round(itemCount)));
  const unitSave =
    scriptKind === "retouch_batch"
      ? 0.45
      : scriptKind === "video_edit_batch"
        ? 1.2
        : 0.25;
  return roundRmb(Math.min(80, unitSave * count));
}

/** 记录本机静默脚本替代云端处理所省下的估算费用（如每张本机修图约省 ¥0.45，每批本地表格/文件静默批处理约省 ¥0.35）。 */
export function recordLedgerLocalSilentSaving(
  ledger: TeamTokenLedger,
  scriptKind: "retouch_batch" | "video_edit_batch" | "silent_data_batch",
  itemCount = 1,
): void {
  ledger.localSilentJobs += 1;
  ledger.estimatedSavedRmb = roundRmb(
    ledger.estimatedSavedRmb + estimateLocalSilentSavingRmb(scriptKind, itemCount),
  );
}

/**
 * 加强版核心策略 1：构建注入 PLANNING 阶段的「Token 消耗精算师 × 静默优先 × 真并行」调度协议。
 */
export function buildActuaryPlanningProtocol(
  hasLocalDir: boolean,
  localDesktopReady: boolean,
  savedLocalSkillHints: string[],
): string {
  const lines: string[] = [
    "【Token 消耗精算师 & 高效并行调度准则（强制执行）】",
    "1. 能并行绝不串行：严禁把互相没有严格数据依赖的工作人为排成一条长串！凡可同步推进的步骤（如市场调研与卖点拆解、多组物料同步制作、多目录独立处理），必须将 dependencies 设为 [] 立即并发起飞。",
    "2. 精准标定 difficulty 省成本：常规资料整理、参数转发、标准文本整理标为 simple（自动走轻量低价 Fast 档）；常规业务写作/分析标为 standard；仅复杂创意决策、多模态视觉精修与高难推理标为 complex（避免杀鸡用牛刀）。",
    "3. 优先本机静默脚本，严禁与用户抢前台：仅当用户原话中明确提供了本机盘符文件夹路径且小序桌面端在线时，才派发本机后台静默脚本（run_local_retouch_python / run_local_video_python / run_local_silent_python），0 执行 Token、无窗后台多通道并发、绝不抢占用户键鼠与前台窗口；若用户未给出任何本机路径，严禁自行编造或猜测本机文件夹路径。",
  ];
  if (hasLocalDir && localDesktopReady) {
    lines.push(
      "4. 当前已检测到本机路径且小序桌面端在线：本机批处理任务一步到位，禁止先让云端大模型逐件重复读文件或徒增中间冗余步骤。",
    );
  }
  if (savedLocalSkillHints.length) {
    lines.push(
      `5. 团队已固化的高频零 Token 本机技能（若匹配需求请直接复用）：\n- ${savedLocalSkillHints.slice(0, 6).join("\n- ")}`,
    );
  }
  return lines.join("\n");
}

/**
 * 加强版核心策略 2：三层 Prompt Cache 冻结组装器。
 * 严格保持 [1. 静态岗位宪法] -> [2. 任务级固定规则] -> [3. 动态尾部] 的确定性前缀顺序，最大化上游 Prompt Caching 命中率。
 */
export function buildCacheFriendlySystemPrompt(
  staticCoreParts: string[],
  taskFrozenParts: string[],
  dynamicTailParts: string[],
): string {
  return [
    ...staticCoreParts.map((s) => s.trim()).filter(Boolean),
    ...taskFrozenParts.map((s) => s.trim()).filter(Boolean),
    ...dynamicTailParts.map((s) => s.trim()).filter(Boolean),
  ].join("\n\n");
}

/**
 * 加强版核心策略 3：级联动态升档（Cascade Routing）。
 * - 首轮（attempt === 1）：本机脚本转发或 simple 步优先压低到 simple（Fast 档低价高并发）；
 * - 返工（attempt > 1）：经历质检驳回后，精算师自动升档为 complex（唤醒旗舰 Strong 模型精准一次性过关）。
 */
export function resolveCascadeDifficulty(options: {
  plannedDifficulty: TeamDifficulty;
  attempt: number;
  hasLocalScriptFastPath: boolean;
  deliverable: TeamStep["deliverable"];
}): { difficulty: TeamDifficulty; escalated: boolean; reason: string } {
  if (options.attempt > 1) {
    const escalated = options.plannedDifficulty !== "complex";
    return {
      difficulty: "complex",
      escalated,
      reason: escalated
        ? "精算师级联升档：首轮未过质检，返工自动升档至旗舰模型攻坚保一次改过"
        : "返工保持旗舰档位精准修复",
    };
  }
  if (
    options.hasLocalScriptFastPath &&
    options.plannedDifficulty === "standard" &&
    (options.deliverable === "image" ||
      options.deliverable === "video" ||
      options.deliverable === "document")
  ) {
    return {
      difficulty: "simple",
      escalated: false,
      reason: "精算师省钱路由：核心算力已下沉本机静默脚本，调度层自动降档为高性价比 Fast 模型",
    };
  }
  return {
    difficulty: options.plannedDifficulty,
    escalated: false,
    reason: "",
  };
}

/**
 * 加强版核心策略 4：多轮工具循环历史上下文智能折叠。
 * 保留最近 2 轮完整工具返回，将更早期超过 2200 字符的巨型 tool result 压缩为结构化关键信息摘要，切断输入 Token 滚雪球。
 */
export function compressOldToolMessages(
  messages: Array<Record<string, unknown>>,
  options?: { minFoldChars?: number },
): { foldedCount: number; savedChars: number } {
  const minFoldChars = Math.max(800, options?.minFoldChars ?? 2200);
  const toolIndices: number[] = [];
  for (let i = 0; i < messages.length; i += 1) {
    if (messages[i]?.role === "tool") toolIndices.push(i);
  }
  if (toolIndices.length <= 2) return { foldedCount: 0, savedChars: 0 };

  const oldIndices = toolIndices.slice(0, -2);
  let foldedCount = 0;
  let savedChars = 0;

  for (const idx of oldIndices) {
    const msg = messages[idx];
    const raw = typeof msg.content === "string" ? msg.content : "";
    if (raw.length <= minFoldChars || raw.startsWith('{"_foldedByActuary":true')) {
      continue;
    }
    const summaryPayload: Record<string, unknown> = {
      _foldedByActuary: true,
      note: "较早轮次的大体积工具结果已由 Token 精算师折叠以节省输入上下文；关键结果已保留",
      originalChars: raw.length,
    };
    try {
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      for (const key of [
        "ok",
        "status",
        "stage",
        "localOutputDir",
        "outputDir",
        "processedCount",
        "failedCount",
        "previewCount",
        "engine",
        "error",
        "message",
        "fileId",
        "fileName",
        "summary",
      ]) {
        if (parsed[key] !== undefined) {
          const val = parsed[key];
          summaryPayload[key] =
            typeof val === "string" ? val.slice(0, 420) : val;
        }
      }
      if (Array.isArray(parsed.files)) {
        summaryPayload.filesCount = parsed.files.length;
      }
      if (Array.isArray(parsed.citations)) {
        summaryPayload.citationsCount = parsed.citations.length;
      }
    } catch {
      summaryPayload.head = raw.slice(0, 600);
      summaryPayload.tail = raw.slice(-300);
    }
    const compact = JSON.stringify(summaryPayload);
    if (compact.length < raw.length - 400) {
      savedChars += raw.length - compact.length;
      foldedCount += 1;
      msg.content = compact;
    }
  }

  // 加强版核心策略 4B：多轮工具循环历史视觉图片折叠，阻断每轮重复计费巨量 base64 视觉 Token
  const imageMsgIndices: number[] = [];
  for (let i = 0; i < messages.length; i += 1) {
    const content = messages[i]?.content;
    if (
      messages[i]?.role === "user" &&
      Array.isArray(content) &&
      content.some(
        (part) =>
          part &&
          typeof part === "object" &&
          (part as { type?: unknown }).type === "image_url",
      )
    ) {
      imageMsgIndices.push(i);
    }
  }
  // 当工具已推进 2 轮以上时，折叠较早 user 消息里的 image_url（仅保留最新 1 条含图消息；若仅有首轮原图且已进入第 3+ 次工具回传也予以折叠）
  const foldableImageIndices =
    imageMsgIndices.length > 1
      ? imageMsgIndices.slice(0, -1)
      : toolIndices.length >= 3
        ? imageMsgIndices
        : [];
  for (const idx of foldableImageIndices) {
    const content = messages[idx]?.content;
    if (!Array.isArray(content)) continue;
    let imgCount = 0;
    let imgSaved = 0;
    const nextParts = content.map((part) => {
      if (
        part &&
        typeof part === "object" &&
        (part as { type?: unknown }).type === "image_url"
      ) {
        const url = String(
          ((part as { image_url?: { url?: unknown } }).image_url?.url as string) || "",
        );
        imgCount += 1;
        imgSaved += Math.max(2000, url.length);
        return {
          type: "text",
          text: "[历史视觉图片已由前期轮次审阅，已由 Token 精算师折叠以节省视觉 Token；文字描述与文件 ID 已保留]",
        };
      }
      return part;
    });
    if (imgCount > 0) {
      messages[idx].content = nextParts;
      foldedCount += imgCount;
      savedChars += imgSaved;
    }
  }

  return { foldedCount, savedChars };
}

/**
 * 加强版核心策略 5：0 Token 代码裁判前置硬审。
 * 在调用视觉/文本大模型质检员之前 10ms 拦截明显硬伤，避免把钱花在“一眼假/缺文件/占位符”的废审上。
 */
export function runZeroTokenCodeReferee(options: {
  deliverable: TeamStep["deliverable"];
  content: string;
  files: AgentFile[];
  stepTitle: string;
}): ZeroTokenRefereeResult {
  const text = String(options.content || "").trim();
  const hasImage = options.files.some((f) => f.mime.startsWith("image/"));
  const hasVideoOrLocalPreview = options.files.some(
    (f) =>
      f.mime.startsWith("video/") ||
      (f.mime.startsWith("image/") &&
        typeof f.note === "string" &&
        f.note.includes("本机 Python")),
  );
  const hasDoc = options.files.some((f) => !/^(image|video)\//.test(f.mime));

  if (options.deliverable === "image" && !hasImage) {
    return {
      passed: false,
      code: "MISSING_IMAGE_DELIVERABLE",
      reason:
        "【0 Token 代码裁判拦截】本步骤为图像交付，但尚未产出任何可核验的图片/预览文件，请实际调用修图或生图工具生成产物后再提交，避免无效送审。",
    };
  }
  if (options.deliverable === "video" && !hasVideoOrLocalPreview) {
    return {
      passed: false,
      code: "MISSING_VIDEO_DELIVERABLE",
      reason:
        "【0 Token 代码裁判拦截】本步骤为视频交付，但未检测到视频文件或本机剪辑预览图，请先完成实际视频生成/剪辑。",
    };
  }
  if (options.deliverable === "document" && !hasDoc && text.length < 180) {
    return {
      passed: false,
      code: "MISSING_DOC_DELIVERABLE",
      reason:
        "【0 Token 代码裁判拦截】本步骤为文档交付，但既未生成实际文件且正文内容过短，请完整产出文档后再提交验收。",
    };
  }
  // A concise answer may be the entire requested deliverable. Let the independent
  // reviewer check it instead of automatically buying another generation.
  if ((!text || (options.deliverable !== "text" && text.length < 20)) && options.files.length === 0) {
    return {
      passed: false,
      code: "EMPTY_OR_TRIVIAL_CONTENT",
      reason:
        "【0 Token 代码裁判拦截】交付正文过于简短且无附件，请按四段式规范补充完整结果、核心参数与自检结论。",
    };
  }
  const placeholderHit = text.match(
    /(?:\[待补充\]|\[TODO\]|TODO:|TBD|此处省略\d+字|假装已完成|模拟输出路径)/i,
  );
  if (placeholderHit) {
    return {
      passed: false,
      code: "PLACEHOLDER_DETECTED",
      reason: `【0 Token 代码裁判拦截】交付正文包含未完成占位符「${placeholderHit[0]}」，请补齐真实可执行结果后再提交。`,
    };
  }
  if (
    options.deliverable === "image" &&
    /deltaE.*warn|"status"\s*:\s*"warn"/i.test(text) &&
    !/无损备份|防色偏|原片色彩/u.test(text)
  ) {
    return {
      passed: false,
      code: "COLOR_DRIFT_UNADDRESSED",
      reason:
        "【0 Token 代码裁判拦截】检测到色彩保真 ΔE 预警（status: warn），但交付说明未确认已启用防色偏无损备份或处理方案，请核查服装原色后重新提交。",
    };
  }

  return { passed: true };
}

/** 格式化数字 Token（如 42600 -> 42.6k） */
export function formatCompactTokens(tokens: number): string {
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(2)}M`;
  if (tokens >= 1_000) return `${(tokens / 1_000).toFixed(1)}k`;
  return String(Math.round(tokens));
}

/** 生成结案精算小票，附带总费用、缓存节省、返工占比、代码裁判拦截与本机静默免单额。 */
export function formatActuaryReceipt(ledger: TeamTokenLedger): string {
  const parts: string[] = [
    `【Token 精算小票】总消耗 ${formatCompactTokens(ledger.totalTokens)} Tokens（约 ¥${ledger.costRmb.toFixed(3)}，${ledger.calls} 次模型调用）`,
  ];
  const extras: string[] = [];
  if (ledger.cacheHitRate > 0) {
    extras.push(`缓存命中 ${ledger.cacheHitRate}%`);
  }
  if (ledger.reasoningTokens > 0 && ledger.outputTokens > 0) {
    const rRatio = Math.min(
      100,
      Math.round((ledger.reasoningTokens / Math.max(1, ledger.outputTokens)) * 100),
    );
    extras.push(`思考占输出 ${rRatio}%`);
  }
  if (ledger.reworkTokens > 0) {
    const rwPct = Math.round(
      (ledger.reworkTokens / Math.max(1, ledger.totalTokens)) * 100,
    );
    extras.push(`返工消耗占比 ${rwPct}%（¥${ledger.reworkCostRmb.toFixed(3)}）`);
  } else {
    extras.push("零返工浪费");
  }
  if (ledger.localSilentJobs > 0) {
    extras.push(`本机静默执行 ${ledger.localSilentJobs} 次`);
  }
  if (ledger.codeRefereeBlocked > 0) {
    extras.push(`0 Token 代码初审拦截 ${ledger.codeRefereeBlocked} 次`);
  }
  if (ledger.estimatedSavedRmb > 0.005) {
    extras.push(`累计已为您省约 ¥${ledger.estimatedSavedRmb.toFixed(2)}`);
  }
  if (extras.length) parts.push(extras.join(" · "));
  return parts.join(" | ");
}

/**
 * 从现有 personal_assistant_team_runs.state->'tokenLedger' 实时零迁移聚合每位 AI 员工的成本 ROI 画像。
 */
export async function loadEmployeeCostStats(
  executor: CultivationQueryExecutor,
  userId: string,
  days = 30,
): Promise<Map<string, EmployeeCostStats>> {
  const map = new Map<string, EmployeeCostStats>();
  try {
    const runRows = (await executor.$queryRawUnsafe(
      `SELECT id, state->'tokenLedger' AS ledger
       FROM public.personal_assistant_team_runs
       WHERE user_id = $1::bigint
         AND state ? 'tokenLedger'
         AND ($2::int = 0 OR created_at >= now() - ($2::int * interval '1 day'))
       ORDER BY created_at DESC
       LIMIT 300`,
      userId,
      days,
    )) as Array<{ id: string; ledger?: TeamTokenLedger | null }>;

    const acc = new Map<
      string,
      {
        runs: Set<string>;
        calls: number;
        inputTokens: number;
        outputTokens: number;
        reasoningTokens: number;
        cachedTokens: number;
        totalTokens: number;
        totalCostRmb: number;
        reworkCostRmb: number;
        localSilentJobs: number;
        estimatedSavedRmb: number;
        modelCost: Map<string, number>;
      }
    >();

    for (const r of runRows) {
      const ledger = r.ledger;
      if (!ledger || typeof ledger !== "object" || !Array.isArray(ledger.byEmployee)) {
        continue;
      }
      const empCount = Math.max(1, ledger.byEmployee.length);
      for (const e of ledger.byEmployee) {
        const key = String(e.memberId || "");
        if (!key) continue;
        let bucket = acc.get(key);
        if (!bucket) {
          bucket = {
            runs: new Set(),
            calls: 0,
            inputTokens: 0,
            outputTokens: 0,
            reasoningTokens: 0,
            cachedTokens: 0,
            totalTokens: 0,
            totalCostRmb: 0,
            reworkCostRmb: 0,
            localSilentJobs: 0,
            estimatedSavedRmb: 0,
            modelCost: new Map(),
          };
          acc.set(key, bucket);
        }
        bucket.runs.add(String(r.id));
        bucket.calls += Number(e.calls || 0);
        bucket.inputTokens += Number(e.inputTokens || 0);
        bucket.outputTokens += Number(e.outputTokens || 0);
        bucket.reasoningTokens += Number(e.reasoningTokens || 0);
        bucket.cachedTokens += Number(e.cachedTokens || 0);
        bucket.totalTokens += Number(e.totalTokens || 0);
        bucket.totalCostRmb = roundRmb(bucket.totalCostRmb + Number(e.costRmb || 0));
        bucket.reworkCostRmb = roundRmb(
          bucket.reworkCostRmb + Number(e.reworkCostRmb || 0),
        );
        bucket.localSilentJobs += Math.round(
          Number(ledger.localSilentJobs || 0) / empCount,
        );
        bucket.estimatedSavedRmb = roundRmb(
          bucket.estimatedSavedRmb + Number(ledger.estimatedSavedRmb || 0) / empCount,
        );
        for (const m of ledger.byModel || []) {
          bucket.modelCost.set(
            m.model,
            (bucket.modelCost.get(m.model) || 0) + Number(m.costRmb || 0),
          );
        }
      }
    }

    for (const [memberId, b] of acc.entries()) {
      const runCount = Math.max(1, b.runs.size);
      const cacheHitRate =
        b.inputTokens > 0
          ? Math.min(100, Math.round((b.cachedTokens / b.inputTokens) * 100))
          : 0;
      const reworkWasteRate =
        b.totalCostRmb > 0
          ? Math.min(100, Math.round((b.reworkCostRmb / b.totalCostRmb) * 100))
          : 0;
      const topModelEntry = [...b.modelCost.entries()].sort((a, c) => c[1] - a[1])[0];
      const topModel = topModelEntry ? topModelEntry[0] : null;
      let paretoTip = "当前成本结构健康，继续保持自动分级路由。";
      if (reworkWasteRate >= 25) {
        paretoTip = `返工烧钱占比达 ${reworkWasteRate}%，建议在「自我修养」置顶高频避坑红线以提升首过率。`;
      } else if (b.totalCostRmb / runCount >= 1.5 && topModel) {
        paretoTip = `单次任务均价 ¥${(b.totalCostRmb / runCount).toFixed(2)}，常规步骤建议启用自动模型降档或固化本机静默技能。`;
      } else if (b.localSilentJobs > 0) {
        paretoTip = `已通过本机静默执行免除约 ¥${b.estimatedSavedRmb.toFixed(2)} 云端费用，性价比优异。`;
      }

      map.set(memberId, {
        totalCalls: b.calls,
        totalTokens: b.totalTokens,
        inputTokens: b.inputTokens,
        outputTokens: b.outputTokens,
        reasoningTokens: b.reasoningTokens,
        cachedTokens: b.cachedTokens,
        cacheHitRate,
        totalCostRmb: b.totalCostRmb,
        avgCostPerRunRmb: roundRmb(b.totalCostRmb / runCount),
        reworkCostRmb: b.reworkCostRmb,
        reworkWasteRate,
        localSilentJobs: b.localSilentJobs,
        estimatedSavedRmb: b.estimatedSavedRmb,
        topModel,
        paretoTip,
      });
    }
  } catch {
    // 兼容精简测试环境，不阻断员工列表加载
  }
  return map;
}

export function buildCostStatsView(
  employeeId: string,
  statsMap: Map<string, EmployeeCostStats>,
): EmployeeCostStats {
  return (
    statsMap.get(employeeMemberId(employeeId)) || {
      totalCalls: 0,
      totalTokens: 0,
      inputTokens: 0,
      outputTokens: 0,
      reasoningTokens: 0,
      cachedTokens: 0,
      cacheHitRate: 0,
      totalCostRmb: 0,
      avgCostPerRunRmb: 0,
      reworkCostRmb: 0,
      reworkWasteRate: 0,
      localSilentJobs: 0,
      estimatedSavedRmb: 0,
      topModel: null,
      paretoTip: "尚无计费记录；开启任务后精算师将自动分析其性价比。",
    }
  );
}

/**
 * 全局「Token 精算审计报告」：汇总近 N 天总消耗、返工浪费、缓存命中率、高耗任务 Top 5 与可执行降本处方。
 */
export async function buildActuaryAuditReport(
  executor: CultivationQueryExecutor,
  userId: string,
  days = 30,
): Promise<ActuaryAuditReport> {
  const safeDays = Math.max(1, Math.min(90, Math.round(days || 30)));
  const runRows = (await executor.$queryRawUnsafe(
    `SELECT id, status, created_at,
       state->>'groupName' AS group_name,
       state->'tokenLedger' AS ledger
     FROM public.personal_assistant_team_runs
     WHERE user_id = $1::bigint
       AND state ? 'tokenLedger'
       AND created_at >= now() - ($2::int * interval '1 day')
     ORDER BY created_at DESC
     LIMIT 400`,
    userId,
    safeDays,
  )) as Array<{
    id: string;
    status: string;
    created_at: string | Date;
    group_name?: string | null;
    ledger?: TeamTokenLedger | null;
  }>;

  let totalCalls = 0;
  let totalTokens = 0;
  let totalInput = 0;
  let cachedTokens = 0;
  let totalCostRmb = 0;
  let reworkCostRmb = 0;
  let localSilentJobs = 0;
  let codeRefereeBlocked = 0;
  let cascadeEscalations = 0;
  let estimatedSavedRmb = 0;

  const modelAgg = new Map<
    string,
    { calls: number; totalTokens: number; inputTokens: number; cachedTokens: number; costRmb: number }
  >();
  const topRunsRaw: ActuaryAuditReport["topRuns"] = [];

  for (const r of runRows) {
    const l = r.ledger;
    if (!l || typeof l !== "object") continue;
    totalCalls += Number(l.calls || 0);
    totalTokens += Number(l.totalTokens || 0);
    totalInput += Number(l.inputTokens || 0);
    cachedTokens += Number(l.cachedTokens || 0);
    totalCostRmb = roundRmb(totalCostRmb + Number(l.costRmb || 0));
    reworkCostRmb = roundRmb(reworkCostRmb + Number(l.reworkCostRmb || 0));
    localSilentJobs += Number(l.localSilentJobs || 0);
    codeRefereeBlocked += Number(l.codeRefereeBlocked || 0);
    cascadeEscalations += Number(l.cascadeEscalations || 0);
    estimatedSavedRmb = roundRmb(
      estimatedSavedRmb + Number(l.estimatedSavedRmb || 0),
    );

    for (const m of l.byModel || []) {
      const cur = modelAgg.get(m.model) || {
        calls: 0,
        totalTokens: 0,
        inputTokens: 0,
        cachedTokens: 0,
        costRmb: 0,
      };
      cur.calls += Number(m.calls || 0);
      cur.totalTokens += Number(m.totalTokens || 0);
      cur.inputTokens += Number(m.inputTokens || 0);
      cur.cachedTokens += Number(m.cachedTokens || 0);
      cur.costRmb = roundRmb(cur.costRmb + Number(m.costRmb || 0));
      modelAgg.set(m.model, cur);
    }

    topRunsRaw.push({
      runId: String(r.id),
      groupName: String(r.group_name || "协作任务"),
      status: String(r.status || "DONE"),
      totalTokens: Number(l.totalTokens || 0),
      costRmb: roundRmb(Number(l.costRmb || 0)),
      reworkCostRmb: roundRmb(Number(l.reworkCostRmb || 0)),
      localSilentJobs: Number(l.localSilentJobs || 0),
      createdAt:
        r.created_at instanceof Date
          ? r.created_at.toISOString()
          : String(r.created_at || ""),
    });
  }

  const cacheHitRate =
    totalInput > 0 ? Math.min(100, Math.round((cachedTokens / totalInput) * 100)) : 0;
  const reworkWasteRate =
    totalCostRmb > 0
      ? Math.min(100, Math.round((reworkCostRmb / totalCostRmb) * 100))
      : 0;

  const byModel = [...modelAgg.entries()]
    .map(([model, v]) => ({
      model,
      calls: v.calls,
      totalTokens: v.totalTokens,
      costRmb: v.costRmb,
      cacheHitRate:
        v.inputTokens > 0
          ? Math.min(100, Math.round((v.cachedTokens / v.inputTokens) * 100))
          : 0,
    }))
    .sort((a, b) => b.costRmb - a.costRmb)
    .slice(0, 10);

  const topRuns = topRunsRaw.sort((a, b) => b.costRmb - a.costRmb).slice(0, 6);

  const recommendations: ActuaryRecommendation[] = [];
  if (reworkWasteRate >= 20 && reworkCostRmb > 0.1) {
    recommendations.push({
      id: "reduce-rework",
      severity: "high",
      title: `返工消耗占总花费 ${reworkWasteRate}%`,
      detail:
        "建议在「全员管理 → 自我修养」中将高频打回原因置顶为红线守则，可显著减少二次调用与视觉返工费。",
      estimatedMonthlySaveRmb: roundRmb((reworkCostRmb / safeDays) * 30 * 0.65),
    });
  }
  const expensiveModel = byModel.find(
    (m) => m.costRmb > 1 && /pro|opus|gpt-5(?!-mini|-nano)|gpt-6/i.test(m.model),
  );
  if (expensiveModel) {
    recommendations.push({
      id: "tier-routing",
      severity: "medium",
      title: `模型 ${expensiveModel.model} 贡献主要账单（¥${expensiveModel.costRmb.toFixed(2)}）`,
      detail:
        "建议将员工工作模型设为「自动」由精算师执行级联路由（Fast 档探路 + 返工再升档旗舰），预计节省 45%~65%。",
      estimatedMonthlySaveRmb: roundRmb(
        (expensiveModel.costRmb / safeDays) * 30 * 0.5,
      ),
    });
  }
  if (localSilentJobs === 0 && runRows.length > 0) {
    recommendations.push({
      id: "enable-local-silent",
      severity: "low",
      title: "尚未使用本机静默批处理通道",
      detail:
        "涉及本机文件夹的修图、剪辑、Excel/CSV 清洗合并与文档提取时，保持小序桌面端 v1.9 在线即可 0 Token 后台静默并发完成。",
      estimatedMonthlySaveRmb: roundRmb(Math.max(5, (totalCostRmb / safeDays) * 30 * 0.35)),
    });
  }
  if (!recommendations.length) {
    recommendations.push({
      id: "healthy",
      severity: "low",
      title: "Token 消耗结构健康",
      detail:
        "三层 Prompt Cache 冻结、0 Token 代码裁判与级联降档路由已生效，继续保持即可。",
      estimatedMonthlySaveRmb: 0,
    });
  }

  return {
    days: safeDays,
    totalRuns: runRows.length,
    totalCalls,
    totalTokens,
    cachedTokens,
    cacheHitRate,
    totalCostRmb,
    reworkCostRmb,
    reworkWasteRate,
    localSilentJobs,
    codeRefereeBlocked,
    cascadeEscalations,
    estimatedSavedRmb,
    byModel,
    topRuns,
    recommendations,
  };
}

/** 终极版：一键将高频本机静默任务固化为员工的零 Token 专属本机技能。 */
export async function addEmployeeLocalSkill(
  c: Context,
  employeeId: string,
  input: unknown,
): Promise<{ skill: EmployeeLocalSkill; localSkills: EmployeeLocalSkill[] }> {
  parse(
    employeeLocalSkillCreateSchema.pick({ name: true, scriptKind: true, triggerHint: true, params: true }),
    input,
  );
  const body = parse(employeeLocalSkillCreateSchema, input);
  return db.$transaction(async (tx) => {
    const row = await one(
      tx,
      "SELECT id, version, profile FROM public.personal_assistant_employees WHERE id=$1::uuid AND user_id=$2::bigint AND NOT archived FOR UPDATE",
      employeeId,
      c.actor.id,
    );
    if (!row) fail("NOT_FOUND", "AI 员工不存在或已归档", 404);
    const profile = employeeProfileSchema.parse(row.profile);
    const existing = profile.localSkills || [];
    if (existing.some((s) => s.name === body.name)) {
      fail("DUPLICATE_SKILL", `已存在同名本机技能「${body.name}」`, 409);
    }
    const skill: EmployeeLocalSkill = {
      id: randomUUID().slice(0, 12),
      name: body.name,
      scriptKind: body.scriptKind,
      triggerHint: body.triggerHint,
      params: body.params || {},
      runCount: 0,
      savedRmbTotal: 0,
      createdAt: new Date().toISOString(),
    };
    const nextSkills = [skill, ...existing].slice(0, 20);
    const nextProfile = { ...profile, localSkills: nextSkills };
    await tx.$executeRawUnsafe(
      "UPDATE public.personal_assistant_employees SET profile=$3::jsonb, version=version+1, updated_at=now() WHERE id=$1::uuid AND user_id=$2::bigint",
      employeeId,
      c.actor.id,
      JSON.stringify(nextProfile),
    );
    return { skill, localSkills: nextSkills };
  });
}

export async function deleteEmployeeLocalSkill(
  c: Context,
  employeeId: string,
  skillId: string,
): Promise<{ localSkills: EmployeeLocalSkill[] }> {
  return db.$transaction(async (tx) => {
    const row = await one(
      tx,
      "SELECT id, profile FROM public.personal_assistant_employees WHERE id=$1::uuid AND user_id=$2::bigint AND NOT archived FOR UPDATE",
      employeeId,
      c.actor.id,
    );
    if (!row) fail("NOT_FOUND", "AI 员工不存在或已归档", 404);
    const profile = employeeProfileSchema.parse(row.profile);
    const nextSkills = (profile.localSkills || []).filter((s) => s.id !== skillId);
    const nextProfile = { ...profile, localSkills: nextSkills };
    await tx.$executeRawUnsafe(
      "UPDATE public.personal_assistant_employees SET profile=$3::jsonb, version=version+1, updated_at=now() WHERE id=$1::uuid AND user_id=$2::bigint",
      employeeId,
      c.actor.id,
      JSON.stringify(nextProfile),
    );
    return { localSkills: nextSkills };
  });
}

/** 回写员工已固化本机零费技能（localSkills）的真实执行次数与累计节省金额。 */
export async function recordEmployeeLocalSkillExecution(
  userId: string,
  employeeId: string,
  scriptKind: "retouch_batch" | "video_edit_batch" | "silent_data_batch",
  itemCount = 1,
): Promise<{ updated: boolean; savedRmb: number }> {
  const savedRmb = Math.round(estimateLocalSilentSavingRmb(scriptKind, itemCount) * 100) / 100;
  try {
    return await db.$transaction(async (tx) => {
      const row = await one(
        tx,
        "SELECT id, profile FROM public.personal_assistant_employees WHERE id=$1::uuid AND user_id=$2::bigint AND NOT archived FOR UPDATE",
        employeeId,
        userId,
      );
      if (!row) return { updated: false, savedRmb };
      const profile = employeeProfileSchema.parse(row.profile);
      const localSkills = [...(profile.localSkills || [])];
      const idx = localSkills.findIndex((s) => s.scriptKind === scriptKind);
      if (idx < 0) return { updated: false, savedRmb };

      const target = localSkills[idx]!;
      localSkills[idx] = {
        ...target,
        runCount: (target.runCount || 0) + 1,
        savedRmbTotal: Math.round(((target.savedRmbTotal || 0) + savedRmb) * 100) / 100,
      };
      const nextProfile = { ...profile, localSkills };
      await tx.$executeRawUnsafe(
        "UPDATE public.personal_assistant_employees SET profile=$3::jsonb, updated_at=now() WHERE id=$1::uuid AND user_id=$2::bigint",
        employeeId,
        userId,
        JSON.stringify(nextProfile),
      );
      return { updated: true, savedRmb };
    });
  } catch {
    return { updated: false, savedRmb };
  }
}
