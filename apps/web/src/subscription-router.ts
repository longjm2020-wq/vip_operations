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
  T extends Pick<OccupiedRoute, "profile" | "engine">,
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
        ? Number(b.engine === preferred) - Number(a.engine === preferred) ||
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
  supportsModels?: boolean;
  now?: number;
  limit?: number;
}

const EXHAUSTED_THRESHOLD = 2;
const DEFAULT_COOLDOWN_MS = 120_000;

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

/** 评估模型对指定任务难易度（simple / standard / complex）的匹配亲和分。 */
function tierAffinityScore(
  engine: SubscriptionEngine,
  modelId: string,
  tier: SubscriptionTaskTier,
): number {
  const lower = (modelId || "").toLowerCase();
  const isLight = /(?:luna|helium|hydrogen|carbon|flash|mini|nano|haiku|lite|low)/i.test(
    lower,
  );
  const isFlagship =
    /(?:6\.3-astra|6\.2-astra|opus|4-neon-high|4-neon-xhigh|pro-high|xhigh)/i.test(
      lower,
    );
  const isMid = /(?:6\.2-sol|sonnet|4-neon|medium|pro)/i.test(lower);

  if (tier === "simple") {
    if (/(?:luna|helium|hydrogen|flash|mini|haiku|lite)/i.test(lower)) return 75;
    if (isLight) return 68;
    if (isMid && !isFlagship) return 45;
    if (isFlagship) return 15;
    return engine === "antigravity" ? 50 : 48;
  }
  if (tier === "complex") {
    if (isFlagship) return 80;
    if (isMid) return 58;
    if (isLight) return 22;
    return engine === "codex" ? 54 : 52;
  }
  // standard
  if (isMid && !isFlagship) return 76;
  if (/(?:helium|sol|sonnet|4-neon)/i.test(lower)) return 72;
  if (isFlagship) return 50;
  if (isLight) return 48;
  return 52;
}

/** 根据任务难易度与模型可用档位选定最佳推理强度参数。 */
export function pickTierEffort(
  tier: SubscriptionTaskTier,
  allowedEfforts: readonly SubscriptionEffortLevel[],
  taskEffort?: string,
): string {
  if (!allowedEfforts.length) return "";
  const normalizedTask = (taskEffort || "").trim().toLowerCase();
  if (
    normalizedTask &&
    allowedEfforts.includes(normalizedTask as SubscriptionEffortLevel)
  ) {
    return normalizedTask;
  }
  const preferenceOrder: SubscriptionEffortLevel[] =
    tier === "simple"
      ? ["low", "minimal", "none", "medium", "high"]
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
 * 在本机所有已登录就绪的 Codex / Antigravity 账号与模型中生成最多 3 步自由路由执行计划。
 */
export function planSubscriptionRoute(
  input: PlanSubscriptionRouteInput,
): SubscriptionRoutePlanItem[] {
  const now = input.now ?? Date.now();
  const limit = input.limit ?? 3;
  const requiresCodex = Boolean(input.needsVision || input.needsSearch);

  const candidates: SubscriptionRoutePlanItem[] = [];

  for (const account of input.accounts) {
    if (!account.status || account.status === "已退出") continue;
    if (account.busy) continue;
    if (!input.readyEngines.has(account.engine)) continue;
    if (requiresCodex && account.engine !== "codex") continue;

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

      const remainingScore =
        remaining === null ? 60 : Math.min(100, Math.max(0, remaining)) * 1.2;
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
      const exhaustedPenalty =
        remaining !== null && remaining <= EXHAUSTED_THRESHOLD ? -500 : 0;

      const accountCooldown = input.cooldownsByKey[account.profile] ?? 0;
      const groupCooldown =
        input.cooldownsByKey[
          subscriptionCooldownKey(account.profile, modelChoice.quotaGroup)
        ] ?? 0;
      const isCoolingDown = accountCooldown > now || groupCooldown > now;
      const cooldownPenalty = isCoolingDown ? -1000 : 0;

      const score = Math.round(
        remainingScore + affinity + healthBonus + exhaustedPenalty + cooldownPenalty,
      );
      const remainingLabel =
        remaining === null
          ? "额度读取中"
          : remaining < 1 && remaining > 0
            ? "剩余<1%"
            : `剩余${Math.round(remaining)}%`;
      const reason = `${account.label} · ${modelChoice.label}（${remainingLabel} · ${input.tier}）`;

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
      });
    }
  }

  candidates.sort((a, b) => b.score - a.score);

  // 优先分散在不同账号/模型组，最多返回 limit 步执行计划
  const picked: SubscriptionRoutePlanItem[] = [];
  const seenKey = new Set<string>();
  for (const item of candidates) {
    const key = `${item.profile}:${subscriptionQuotaGroupForModel(item.engine, item.model)}`;
    if (seenKey.has(key)) continue;
    seenKey.add(key);
    picked.push(item);
    if (picked.length >= limit) break;
  }
  return picked;
}
