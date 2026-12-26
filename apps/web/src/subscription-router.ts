import type { LimitWindow } from "./subscription-quota.js";
import {
  availableEffortsForModel,
  type SubscriptionEffortLevel,
  type SubscriptionModelOption,
} from "./subscription-preferences.js";

export type SubscriptionEngine = "codex" | "antigravity";
export type SubscriptionRoutingMode = "auto" | "pinned" | "off";
export type SubscriptionTaskTier = "simple" | "standard" | "complex";

export type EmployeeAgentStatus = {
  employeeId?: string;
  name: string;
  phase: "plan" | "knowledge" | "execute" | "review";
  title?: string;
  preferredEngine?: SubscriptionEngine;
  engine?: SubscriptionEngine;
  model?: string;
};
export type AgentActivity = {
  sessions: EmployeeAgentStatus[];
  waiting: number;
  parallel: boolean;
};
export type OccupiedRoute = {
  profile: string;
  engine: SubscriptionEngine;
  agent: boolean;
};

// Capability checks and an explicit account pin are applied before this step.
// Regular conversations remain exclusive on their profile. A full engine
// delays dispatch, it never turns a busy response into a billable retry.
export function availableAgentRoutes<
  T extends Pick<OccupiedRoute, "profile" | "engine"> & {
    stripImages?: boolean;
  },
>(
  candidates: readonly T[],
  occupied: readonly OccupiedRoute[],
  parallel: boolean,
  agent: boolean,
  preferred?: SubscriptionEngine,
) {
  const load = (item: T) =>
    occupied.filter((o) => o.agent && o.engine === item.engine).length;
  return candidates
    .filter((item) => {
      if (agent && !parallel && occupied.some((o) => o.agent)) return false;
      if (agent && load(item) >= 2) return false;
      return !occupied.some(
        (o) => o.profile === item.profile && !(parallel && agent && o.agent),
      );
    })
    .sort((a, b) =>
      agent
        ? Number(Boolean(a.stripImages)) - Number(Boolean(b.stripImages)) ||
          Number(b.engine === preferred) - Number(a.engine === preferred) ||
          load(a) - load(b)
        : 0,
    );
}

export interface SubscriptionRouteAccount {
  profile: string;
  engine: SubscriptionEngine;
  label: string;
  status: string;
  busy: boolean;
}

export interface SubscriptionRoutePlanItem {
  profile: string;
  engine: SubscriptionEngine;
  accountLabel: string;
  model: string;
  modelLabel: string;
  effort: string;
  remainingPercent: number | null;
  score: number;
  reason: string;
  /** 为 true 时表示所有支持识图的 Codex 账号均不可用，本步降级为纯文本交由 Antigravity 执行。 */
  stripImages?: boolean;
}

export interface PlanSubscriptionRouteInput {
  accounts: SubscriptionRouteAccount[];
  readyEngines: ReadonlySet<SubscriptionEngine>;
  quotasByProfile: Readonly<Record<string, readonly LimitWindow[] | undefined>>;
  modelsByProfile: Readonly<
    Record<string, readonly SubscriptionModelOption[] | undefined>
  >;
  cooldownsByKey: Readonly<Record<string, number | undefined>>;
  tier: SubscriptionTaskTier;
  taskEffort?: string;
  needsVision?: boolean;
  needsSearch?: boolean;
  /** 桌面端 v1.22.0+ 支持 Antigravity 通过单次隔离目录 read_file 安全识图。 */
  antigravityVision?: boolean;
  /** 桌面端 v1.22.0+ 支持 Antigravity 原生 search_web 联网检索。 */
  antigravitySearch?: boolean;
  /** 岗位带图任务优先路由至 Codex 原生 Base64 直传识图，避免无头 read_file 工具审批挂起。 */
  preferCodexForVision?: boolean;
  /** 是否允许在带图（且非联网）任务中，于 Codex 全部耗尽或冷却时降级剥离图片转交 Antigravity。 */
  allowVisionTextFallback?: boolean;
  supportsModels?: boolean;
  now?: number;
  limit?: number;
}

const EXHAUSTED_THRESHOLD = 2;
const DEFAULT_COOLDOWN_MS = 120_000;
const VISION_FALLBACK_PENALTY = -260;
const SUBSCRIPTION_ERROR_TEXT_RE =
  /(?:本次回答未完成|本轮未收到符合结构的|quota\s*(?:exceeded|exhausted|limit)|rate\s*limit(?:ed)?|usage\s*limit|too\s*many\s*requests|insufficient\s*(?:quota|credits|balance)|credit\s*balance\s*is\s*too\s*low|hit\s*your\s*(?:usage|rate)\s*limit|out\s*of\s*quota|429\s+too\s+many)/i;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function scanBalancedJsonOk(
  text: string,
  openChar: "{" | "[",
  closeChar: "}" | "]",
): boolean {
  let start = -1;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      if (start >= 0) inString = true;
      continue;
    }
    if (ch === openChar) {
      if (depth === 0) start = i;
      depth += 1;
    } else if (ch === closeChar && depth > 0) {
      depth -= 1;
      if (depth === 0 && start >= 0) {
        try {
          const parsed = JSON.parse(text.slice(start, i + 1));
          if (isPlainObject(parsed) || Array.isArray(parsed)) return true;
        } catch {
          /* 继续扫描后续片段 */
        }
        start = -1;
      }
    }
  }
  return false;
}

/** 轻量校验文本中是否包含合法 JSON 对象或数组（兼容说明文字包裹与代码围栏）。 */
function hasValidJsonPayload(rawText: string): boolean {
  const trimmed = rawText.trim();
  if (!trimmed) return false;
  try {
    const direct = JSON.parse(trimmed);
    if (isPlainObject(direct) || Array.isArray(direct)) return true;
  } catch {
    /* 继续扫描围栏块 */
  }
  const fenceRegex = /```(?:json)?\s*([\s\S]*?)\s*```/gi;
  let match: RegExpExecArray | null;
  while ((match = fenceRegex.exec(trimmed)) !== null) {
    const inner = match[1]?.trim();
    if (!inner) continue;
    try {
      const parsed = JSON.parse(inner);
      if (isPlainObject(parsed) || Array.isArray(parsed)) return true;
    } catch {
      /* 继续尝试下一个围栏块 */
    }
  }
  return (
    scanBalancedJsonOk(trimmed, "{", "}") ||
    scanBalancedJsonOk(trimmed, "[", "]")
  );
}

/**
 * 判断本轮订阅 CLI 返回文本是否可用；若不可用则允许路由器立即标记冷却并切换下一个有额度账号。
 */
export function isUsableSubscriptionReply(
  text: string,
  expectJson?: boolean,
): boolean {
  if (typeof text !== "string" || text.length > 90000) return false;
  const trimmed = text.trim();
  if (!trimmed) return false;
  if (expectJson) {
    return hasValidJsonPayload(trimmed);
  }
  if (
    trimmed.length <= 360 &&
    !hasValidJsonPayload(trimmed) &&
    SUBSCRIPTION_ERROR_TEXT_RE.test(trimmed)
  ) {
    return false;
  }
  return true;
}

/** 识别模型所属额度分组（用于精准区分 Antigravity 的 Gemini 与 Claude/GPT 独立窗口）。 */
export function subscriptionQuotaGroupForModel(
  engine: SubscriptionEngine,
  modelId: string,
): "codex" | "gemini" | "claude_gpt" {
  if (engine === "codex") return "codex";
  const lower = modelId.toLowerCase();
  if (/(?:claude|gpt|opus|sonnet|haiku|o1|o3|o4)/i.test(lower)) {
    return "claude_gpt";
  }
  return "gemini";
}

/** 计算某个账号在指定模型上的有效最低剩余额度百分比（未知返回 null）。 */
export function effectiveRemainingPercent(
  engine: SubscriptionEngine,
  modelId: string,
  limits?: readonly LimitWindow[],
): number | null {
  if (!limits || !limits.length) return null;
  const known = limits.filter((w) => w.remaining != null);
  if (!known.length) return null;

  if (engine === "codex") {
    const codexWindows = known.filter((w) =>
      /codex/i.test(w.group || ""),
    );
    const pool = codexWindows.length ? codexWindows : known;
    return Math.min(...pool.map((w) => Number(w.remaining)));
  }

  const targetGroup = subscriptionQuotaGroupForModel(engine, modelId);
  const matched = known.filter((w) => {
    const g = (w.group || "").toLowerCase();
    return targetGroup === "claude_gpt"
      ? g.includes("claude") || g.includes("gpt")
      : g.includes("gemini");
  });
  const pool = matched.length ? matched : known;
  return Math.min(...pool.map((w) => Number(w.remaining)));
}

/** 评估模型对指定任务难易度（simple / standard / complex）的匹配亲和分（效果与质量优先）。 */
function tierAffinityScore(
  engine: SubscriptionEngine,
  modelId: string,
  tier: SubscriptionTaskTier,
): number {
  const lower = (modelId || "").toLowerCase();
  const isLight =
    /(?:luna|hydrogen|carbon|flash|mini|nano|haiku|lite|-low$|\blow\b)/i.test(
      lower,
    );
  const isFlagship =
    /(?:6\.3-astra|6\.2-astra|gpt-5\.[2-9]|gpt-5-codex|5\.[2-9]-codex|\bo[34](?:[-.]|$)|opus|4-neon-high|4-neon-xhigh|3\.1-pro|2\.5-pro|pro-high|xhigh|\bmax\b)/i.test(
      lower,
    );
  const isMid =
    /(?:6\.2-sol|sonnet|4-neon|helium|gpt-5(?:\.1)?(?![.\d])|pro|medium)/i.test(
      lower,
    );

  if (tier === "simple") {
    if (isLight) return 145;
    if (isMid && !isFlagship) return 105;
    if (isFlagship) return 55;
    return engine === "antigravity" ? 105 : 100;
  }
  if (tier === "complex") {
    if (isFlagship) return 180;
    if (isMid && !isLight) return 115;
    if (isLight) return 20;
    return engine === "codex" ? 105 : 100;
  }
  // standard：主力优先，不可用或低余量时平滑上探旗舰而非降级到轻量
  if (isMid && !isFlagship && !isLight) return 155;
  if (isFlagship) return 148;
  if (isLight) return 65;
  return 115;
}

/** 根据任务难易度与模型可用档位选定最佳推理强度参数（保护高难度任务思考深度）。 */
export function pickTierEffort(
  tier: SubscriptionTaskTier,
  allowedEfforts: readonly SubscriptionEffortLevel[],
  taskEffort?: string,
): string {
  if (!allowedEfforts.length) return "";
  const normalizedTask = (taskEffort || "").trim().toLowerCase();
  const skipTaskEffort =
    (tier === "complex" &&
      (normalizedTask === "none" ||
        normalizedTask === "minimal" ||
        normalizedTask === "low")) ||
    (tier === "standard" &&
      (normalizedTask === "none" || normalizedTask === "minimal"));
  if (
    !skipTaskEffort &&
    normalizedTask &&
    allowedEfforts.includes(normalizedTask as SubscriptionEffortLevel)
  ) {
    return normalizedTask;
  }
  const preferenceOrder: SubscriptionEffortLevel[] =
    tier === "simple"
      ? ["none", "minimal", "low", "medium", "high"]
      : tier === "complex"
        ? ["high", "xhigh", "max", "medium", "low"]
        : ["medium", "high", "low", "minimal"];
  for (const level of preferenceOrder) {
    if (allowedEfforts.includes(level)) return level;
  }
  return allowedEfforts[0] || "";
}

/** 构造冷却键（同时支持账号级与模型组级冷却）。 */
export function subscriptionCooldownKey(
  profile: string,
  quotaGroup?: "codex" | "gemini" | "claude_gpt",
): string {
  return quotaGroup ? `${profile}:${quotaGroup}` : profile;
}

export function createCooldownTimestamp(now = Date.now()): number {
  return now + DEFAULT_COOLDOWN_MS;
}

/**
 * 依据能力硬约束、官方实时剩余额度、任务难易度与失败冷却，
 * 在本机所有已登录就绪的 Codex / Antigravity 账号与模型中生成按优先级排序的执行计划。
 */
export function planSubscriptionRoute(
  input: PlanSubscriptionRouteInput,
): SubscriptionRoutePlanItem[] {
  const now = input.now ?? Date.now();
  const limit = input.limit ?? 3;
  const visionNeedsCodex = Boolean(input.needsVision && !input.antigravityVision);
  const searchNeedsCodex = Boolean(input.needsSearch && !input.antigravitySearch);
  const allowVisionTextFallback = Boolean(
    input.allowVisionTextFallback && visionNeedsCodex && !input.needsSearch,
  );
  const requiresCodex = Boolean(
    searchNeedsCodex || (visionNeedsCodex && !allowVisionTextFallback),
  );

  const candidates: Array<SubscriptionRoutePlanItem & { healthy: boolean }> =
    [];

  for (const account of input.accounts) {
    if (!account.status || account.status === "已退出") continue;
    if (account.busy) continue;
    if (!input.readyEngines.has(account.engine)) continue;
    if (requiresCodex && account.engine !== "codex") continue;

    const stripImages = Boolean(
      allowVisionTextFallback && account.engine !== "codex",
    );

    const limits = input.quotasByProfile[account.profile];
    const catalog = input.modelsByProfile[account.profile] ?? [];

    // 对 Antigravity 拆分 Gemini 与 Claude/GPT 两个独立模型组分别评估最优候选，
    // 防止某一组额度耗尽（<1%）时错失同账号另一组 100% 满额度模型。
    const candidateModels: Array<{
      id: string;
      label: string;
      quotaGroup: "codex" | "gemini" | "claude_gpt";
    }> = [];

    if (input.supportsModels && catalog.length > 0) {
      if (account.engine === "antigravity") {
        const geminiModels = catalog.filter(
          (m) => subscriptionQuotaGroupForModel("antigravity", m.id) === "gemini",
        );
        const claudeGptModels = catalog.filter(
          (m) =>
            subscriptionQuotaGroupForModel("antigravity", m.id) === "claude_gpt",
        );
        const pickBestFrom = (list: readonly SubscriptionModelOption[]) =>
          [...list].sort(
            (a, b) =>
              tierAffinityScore("antigravity", b.id, input.tier) -
              tierAffinityScore("antigravity", a.id, input.tier),
          )[0];
        const bestGemini = pickBestFrom(geminiModels);
        const bestClaudeGpt = pickBestFrom(claudeGptModels);
        if (bestGemini) {
          candidateModels.push({
            id: bestGemini.id,
            label: bestGemini.label,
            quotaGroup: "gemini",
          });
        }
        if (bestClaudeGpt) {
          candidateModels.push({
            id: bestClaudeGpt.id,
            label: bestClaudeGpt.label,
            quotaGroup: "claude_gpt",
          });
        }
      } else {
        const bestCodex = [...catalog].sort(
          (a, b) =>
            tierAffinityScore("codex", b.id, input.tier) -
            tierAffinityScore("codex", a.id, input.tier),
        )[0];
        if (bestCodex) {
          candidateModels.push({
            id: bestCodex.id,
            label: bestCodex.label,
            quotaGroup: "codex",
          });
        }
      }
    }

    if (!candidateModels.length) {
      candidateModels.push({
        id: "",
        label: account.engine === "codex" ? "Codex 官方默认" : "Antigravity 官方默认",
        quotaGroup: account.engine === "codex" ? "codex" : "gemini",
      });
    }

    for (const modelChoice of candidateModels) {
      const remaining = effectiveRemainingPercent(
        account.engine,
        modelChoice.id,
        limits,
      );
      const allowedEfforts = availableEffortsForModel(
        account.engine,
        modelChoice.id,
        [...catalog],
        Boolean(input.supportsModels),
      );
      const effort = pickTierEffort(input.tier, allowedEfforts, input.taskEffort);

      // 余量分限制在 0~45（低余量 <15% 额外 -25），确保同能力档位优先高余量负载均衡，
      // 但绝不让满额弱模型在 complex/standard 任务中反杀健康旗舰模型。
      const remainingScore =
        remaining === null
          ? 24
          : remaining <= EXHAUSTED_THRESHOLD
            ? remaining * 0.45
            : remaining < 15
              ? Math.round(remaining * 0.45) - 25
              : Math.round(Math.min(100, remaining) * 0.45);
      const affinity = tierAffinityScore(
        account.engine,
        modelChoice.id,
        input.tier,
      );
      const healthBonus = account.status.includes("已验证")
        ? 12
        : account.status.includes("失败")
          ? -25
          : 0;
      const isExhausted =
        remaining !== null && remaining <= EXHAUSTED_THRESHOLD;
      const exhaustedPenalty = isExhausted ? -500 : 0;

      const accountCooldown = input.cooldownsByKey[account.profile] ?? 0;
      const groupCooldown =
        input.cooldownsByKey[
          subscriptionCooldownKey(account.profile, modelChoice.quotaGroup)
        ] ?? 0;
      const isCoolingDown = accountCooldown > now || groupCooldown > now;
      const cooldownPenalty = isCoolingDown ? -1000 : 0;
      const visionFallbackPenalty = stripImages ? VISION_FALLBACK_PENALTY : 0;
      const directVisionBonus =
        input.needsVision &&
        input.preferCodexForVision &&
        account.engine === "codex"
          ? 80
          : 0;

      const score = Math.round(
        remainingScore +
          affinity +
          healthBonus +
          exhaustedPenalty +
          cooldownPenalty +
          visionFallbackPenalty +
          directVisionBonus,
      );
      const remainingLabel =
        remaining === null
          ? "额度读取中"
          : remaining < 1 && remaining > 0
            ? "剩余<1%"
            : `剩余${Math.round(remaining)}%`;
      const reason =
        `${account.label} · ${modelChoice.label}（${remainingLabel} · ${input.tier}` +
        (stripImages ? " · 纯文本降级" : "") +
        "）";

      candidates.push({
        profile: account.profile,
        engine: account.engine,
        accountLabel: account.label,
        model: modelChoice.id,
        modelLabel: modelChoice.label,
        effort,
        remainingPercent: remaining,
        score,
        reason,
        healthy: !isExhausted && !isCoolingDown,
        ...(stripImages ? { stripImages: true } : {}),
      });
    }
  }

  candidates.sort((a, b) => b.score - a.score);

  // 若存在至少 1 个未耗尽且未冷却的健康候选，则只从健康候选中去重选取；
  // 仅当全部候选都已耗尽或冷却时，才从全量排序列表中兜底取前 Math.min(limit, 2) 个。
  const healthyCandidates = candidates.filter((item) => item.healthy);
  const pool = healthyCandidates.length > 0 ? healthyCandidates : candidates;
  const maxPick =
    healthyCandidates.length > 0 ? limit : Math.min(limit, 2);

  const picked: SubscriptionRoutePlanItem[] = [];
  const seenKey = new Set<string>();
  for (const { healthy: _healthy, ...item } of pool) {
    const key = `${item.profile}:${subscriptionQuotaGroupForModel(item.engine, item.model)}`;
    if (seenKey.has(key)) continue;
    seenKey.add(key);
    picked.push(item);
    if (picked.length >= maxPick) break;
  }
  return picked;
}
