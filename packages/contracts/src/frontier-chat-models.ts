/** 近 1 个月前沿活跃且受欢迎的强能力聊天/编程模型评选策略 */
export const FRONTIER_ACTIVE_WINDOW_DAYS = 30;
export const CORE_FRONTIER_PLATFORMS = [
  "gemini",
  "openai",
  "anthropic",
  "deepseek",
] as const;

export type FrontierPlatform =
  | (typeof CORE_FRONTIER_PLATFORMS)[number]
  | "qwen"
  | "xai"
  | "other";

export interface FrontierChatModelEvaluation {
  platform: FrontierPlatform;
  isCorePlatform: boolean;
  isRecentActive: boolean;
  isCodingStrong: boolean;
  isLegacy: boolean;
  frontierScore: number;
  tier: "flagship" | "standard" | "fast";
  badges: string[];
}

const MS_PER_DAY = 86_400_000;

/** 识别模型所属平台（兼容 OpenRouter / Runware AIR / AgentAI 等多格式命名） */
export function detectFrontierPlatform(
  modelId: string,
  name = "",
): FrontierPlatform {
  const text = `${modelId} ${name}`.toLowerCase();
  if (/(?:^|[:/._\-\s])(gemini|google|gm-4|gm-nb|palm|gemma)/.test(text)) {
    return "gemini";
  }
  if (
    /(?:^|[:/._\-\s])(openai|gpt-|chatgpt|gt-6|o1|o3|o4|codex)/.test(text)
  ) {
    return "openai";
  }
  if (/(?:^|[:/._\-\s])(anthropic|claude|cl-)/.test(text)) {
    return "anthropic";
  }
  if (/(?:^|[:/._\-\s])(deepseek|ds-)/.test(text)) {
    return "deepseek";
  }
  if (/(?:^|[:/._\-\s])(qwen|qwq|qvq|alibaba|tongyi)/.test(text)) {
    return "qwen";
  }
  if (/(?:^|[:/._\-\s])(x-ai|xai|grok|gk-)/.test(text)) {
    return "xai";
  }
  return "other";
}

/** 识别应淘汰的明显过时/弱能力/非同步对话模型 */
export function isLegacyOrWeakChatModel(
  modelId: string,
  name = "",
): boolean {
  const id = modelId.toLowerCase();
  const text = `${id} ${name.toLowerCase()}`;
  if (
    /(?:^|:)(?:batch|async|asynchronous)(?=:|$)/.test(id) ||
    /(:free|:extended|:nitro)$/.test(id) ||
    /(?:embed|embedding|rerank|bge-|moderation|whisper|tts|speech|audio|dall-e|imagen|flux|seedance|wanx|gemini-decision)/.test(
      id,
    )
  ) {
    return true;
  }
  if (
    /gpt-3\.5|text-davinci|gpt-4-(?:0314|0613|1106|32k)|gpt-4-turbo-preview|o1-preview|o1-mini/.test(
      text,
    )
  ) {
    return true;
  }
  if (
    /claude-(?:instant|1\.|2(?:\.|$)|3-(?:haiku|sonnet|opus)(?:-2024|$))/.test(
      text,
    )
  ) {
    return true;
  }
  if (/gemini-(?:1\.0|1\.5|pro-vision)/.test(text)) {
    return true;
  }
  if (/deepseek-(?:v2|coder-1|llm-7b)/.test(text)) {
    return true;
  }
  if (/(?:^|[-/:_.])(?:1b|1\.5b|3b|7b|8b)(?:[-/:_.\s]|$)/.test(text)) {
    return true;
  }
  return false;
}

/** 解析 Unix 秒/毫秒/ISO 时间戳为毫秒数值 */
export function parseModelTimestampMs(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) {
    return value < 1_000_000_000_000 ? value * 1000 : value;
  }
  if (value instanceof Date) {
    const ms = value.getTime();
    return Number.isFinite(ms) ? ms : null;
  }
  if (typeof value === "string" && value.trim()) {
    const num = Number(value.trim());
    if (Number.isFinite(num) && num > 0) {
      return num < 1_000_000_000_000 ? num * 1000 : num;
    }
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function clampScore(value: number): number {
  if (!Number.isFinite(value)) return 50;
  return Math.max(0, Math.min(100, Math.round(value)));
}

/** 评估单个聊天/编程模型在近 1 个月活跃度与强能力维度下的表现 */
export function evaluateFrontierChatModel(input: {
  modelId: string;
  name?: string;
  createdAt?: number | string | Date | null;
  popularityRank?: number | null;
  vision?: boolean;
  tools?: boolean;
  structured?: boolean;
  reasoningEffort?: string;
  nowMs?: number;
}): FrontierChatModelEvaluation {
  const id = input.modelId.toLowerCase();
  const name = (input.name || "").toLowerCase();
  const combined = `${id} ${name}`;
  const platform = detectFrontierPlatform(input.modelId, input.name);
  const isCorePlatform = (
    CORE_FRONTIER_PLATFORMS as readonly string[]
  ).includes(platform);
  const isLegacy = isLegacyOrWeakChatModel(input.modelId, input.name);

  const nowMs = input.nowMs ?? Date.now();
  const createdMs = parseModelTimestampMs(input.createdAt);
  const in30Days =
    createdMs !== null &&
    createdMs <= nowMs + MS_PER_DAY &&
    nowMs - createdMs <= FRONTIER_ACTIVE_WINDOW_DAYS * MS_PER_DAY;
  const rank =
    typeof input.popularityRank === "number" &&
    Number.isFinite(input.popularityRank) &&
    input.popularityRank >= 0
      ? input.popularityRank
      : null;
  const topPopular = rank !== null && rank < 12;
  const isRecentActive = !isLegacy && (in30Days || topPopular);

  const isFast =
    input.reasoningEffort === "none" ||
    /(?:^|[-/:.\s@_])(?:flash|mini|nano|haiku|lite|small|argon|hydrogen|turbo)(?:[-/:.\s@]|$)/.test(
      combined,
    );

  const isCodingStrong =
    !isLegacy &&
    /(?:opus|sonnet|fable|codex|coder|gpt-6|gpt-5|astra|sol|\bo[34]\b|o3-|o4-|deepseek-r|deepseek-v[3-9]|deepseek:v[3-9]|gemini-(?:2\.5|3|4)|gemini:4|carbon|neon|argon|helium|(?:^|[-/:@])pro(?:[-/.:\s]|$)|thinking|reasoning|qwen[^/]*max|grok-4)/.test(
      combined,
    );

  let tier: "flagship" | "standard" | "fast" = "standard";
  if (isFast && !/(?:opus|sonnet|codex|astra|pro)/.test(combined)) {
    tier = "fast";
  } else if (/\bhelium\b/.test(combined) && !/(?:opus|sonnet|astra|neon)/.test(combined)) {
    // Gemini Helium 定位为高速均衡主力档，避免与旗舰档混排导致自动路由跳过动态决策
    tier = "standard";
  } else if (isCodingStrong) {
    tier = "flagship";
  }

  let score = isCorePlatform ? 78 : platform === "qwen" || platform === "xai" ? 73 : 68;
  if (isLegacy) {
    score -= 38;
  } else if (tier === "flagship") {
    score += 11;
  } else if (tier === "fast") {
    score -= 2;
  } else {
    score += 4;
  }

  if (isCodingStrong && !isFast) score += 4;
  if (in30Days) score += 8;
  else if (topPopular) score += 5;

  if (rank !== null && !isLegacy) {
    score += Math.max(0, 6 - Math.floor(rank / 4));
  }
  if (input.vision) score += 2;
  if (input.tools) score += 2;
  if (input.structured) score += 2;

  const badges: string[] = [];
  if (isRecentActive) badges.push("近1个月活跃");
  if (isCodingStrong) badges.push("强推理/编程");
  if (isLegacy) badges.push("早期版本");

  return {
    platform,
    isCorePlatform,
    isRecentActive,
    isCodingStrong,
    isLegacy,
    frontierScore: clampScore(score),
    tier,
    badges,
  };
}

export interface FrontierCurateItem {
  modelId: string;
  name?: string;
  createdAt?: number | string | Date | null;
  popularityRank?: number | null;
  vision?: boolean;
  tools?: boolean;
  structured?: boolean;
}

/**
 * 筛选并排序前沿活跃的强能力聊天/编程模型：
 * 1. 自动过滤明显过时或非聊天旧模型（若全为旧模型则保底保留原集合）；
 * 2. 优先置顶 Gemini / OpenAI / Anthropic / DeepSeek 近 1 个月活跃强能力模型；
 * 3. 若某核心平台近 30 天未发布新大版本，自动保留其最新最高分强能力模型不断档。
 */
export function curateFrontierChatModels<T extends FrontierCurateItem>(
  items: readonly T[],
  options: { nowMs?: number; maxCount?: number } = {},
): Array<T & { frontier: FrontierChatModelEvaluation }> {
  const nowMs = options.nowMs ?? Date.now();
  const evaluated = items.map((item, idx) => ({
    ...item,
    frontier: evaluateFrontierChatModel({
      modelId: item.modelId,
      name: item.name,
      createdAt: item.createdAt,
      popularityRank: item.popularityRank ?? idx,
      vision: item.vision,
      tools: item.tools,
      structured: item.structured,
      nowMs,
    }),
  }));

  const nonLegacy = evaluated.filter((item) => !item.frontier.isLegacy);
  const pool = nonLegacy.length > 0 ? nonLegacy : evaluated;

  // 为四大核心平台各保留至少 1 个最高分模型作为不断档锚点
  const platformAnchor = new Set<string>();
  for (const platform of CORE_FRONTIER_PLATFORMS) {
    const best = [...pool]
      .filter((item) => item.frontier.platform === platform)
      .sort((a, b) => b.frontier.frontierScore - a.frontier.frontierScore)[0];
    if (best) platformAnchor.add(best.modelId);
  }

  pool.sort((a, b) => {
    const aPriority =
      (a.frontier.isCorePlatform && a.frontier.isRecentActive ? 4 : 0) +
      (platformAnchor.has(a.modelId) ? 2 : 0) +
      (a.frontier.isCorePlatform ? 1 : 0);
    const bPriority =
      (b.frontier.isCorePlatform && b.frontier.isRecentActive ? 4 : 0) +
      (platformAnchor.has(b.modelId) ? 2 : 0) +
      (b.frontier.isCorePlatform ? 1 : 0);
    if (aPriority !== bPriority) return bPriority - aPriority;
    if (a.frontier.frontierScore !== b.frontier.frontierScore) {
      return b.frontier.frontierScore - a.frontier.frontierScore;
    }
    const aTime = parseModelTimestampMs(a.createdAt) ?? 0;
    const bTime = parseModelTimestampMs(b.createdAt) ?? 0;
    return bTime - aTime;
  });

  if (options.maxCount && options.maxCount > 0) {
    return pool.slice(0, options.maxCount);
  }
  return pool;
}
