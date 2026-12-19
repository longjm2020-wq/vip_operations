import { z } from "zod";
import { db, rows } from "../../../../../packages/database/src/index.js";
import { isAiHubMixBaseUrl } from "../../../../../packages/contracts/src/smart-models.js";
import type { AiFeatureId } from "../../../../../packages/contracts/src/ai-management.js";
import { aiFetch } from "../../ai-metering.js";
import { decryptSecret, encryptionReady } from "../analytics/secrets.js";
import { fail, parse, type Context } from "../../core.js";
import { requireAIConfiguration } from "../analytics/ai.js";
import type { TeamModelTier } from "./team-models.js";

/** AiHubMix 承载 Google Gemini Decision 2 的专用 Decisions API 端点。 */
export const AIHUBMIX_DECISIONS_ENDPOINT =
  "https://aihubmix.com/gemini/v1beta/decisions";
export const GEMINI_DECISION_MODEL = "gemini-decision-2";

export type DecisionDeliveryPriority =
  | "cost_first"
  | "speed_first"
  | "quality_first";
export type DecisionMediaTier = "none" | "draft_preview" | "commercial_final";

export interface TeamRoutingDecision {
  rawTier: TeamModelTier;
  desiredTier: TeamModelTier;
  needsVision: boolean;
  visionProb: number;
  deliveryPriority: DecisionDeliveryPriority;
  reworkRisk: number;
  tierConfidence: number;
  mediaTier: DecisionMediaTier;
  guardrailNotes: string[];
  reason: string;
  latencyMs: number;
}

const TIER_ORDER: readonly TeamModelTier[] = ["fast", "standard", "strong"];

const decisionRouteRequestSchema = z
  .object({
    promptText: z.string().trim().min(1).max(4000),
    vision: z.boolean().optional(),
    pdf: z.boolean().optional(),
    orchestrator: z.boolean().optional(),
  })
  .strict();

/** 构建面向 XUTI 业务会话的并发模型编排决策问题集（0 输出 Token）。 */
export function buildTeamRoutingQuestions() {
  return {
    needs_vision: {
      type: "noul",
      instructions:
        "判断本次任务是否必须由大模型直接观看图像或视频帧才能完成（如审图、视觉质检、看参考图写分镜、识屏）；若仅纯文本问答、查库存、统计报表或固定规则脚本处理，判为 false。",
    },
    task_tier: {
      type: "choice",
      instructions:
        "在性价比、效率与质量交付之间权衡，选择最恰当的工作模型算力档位，避免简单任务盲目使用旗舰模型。",
      criteria: {
        fast: "极速性价比档：纯文本意图识别、简单查表汇总、公开网页检索提取、常规状态轮询汇总、简单标题改写或固定规则本地批处理。",
        standard:
          "均衡主力档：常规多模态看图理解、常规修图或剪辑参数编排、普通短视频脚本生成、日常商品运营分析与标准文案。",
        strong:
          "旗舰质量交付档：0到1品牌视觉创意提案、大促主图或终版成片严格审美质检定责、复杂系统故障根因排错、重要经营战略决策。",
      },
    },
    delivery_priority: {
      type: "choice",
      instructions: "判断用户当前诉求的核心优先级倾向。",
      criteria: {
        cost_first: "明确强调低成本、批量跑量、草稿测试或极速省钱。",
        speed_first: "强调快速响应、实时查询、简单流转或常规日常操作。",
        quality_first:
          "明确强调商业上线终版、精细审美、高端质感、严格验收或高风险决策。",
      },
    },
    rework_risk: {
      type: "score",
      instructions:
        "评估若使用中低档性价比模型执行该任务，导致输出不达标而引发返工重做的风险。",
      criteria: [
        "0分（低风险）：规则明确或容错高，性价比模型即可稳定一次做对",
        "1分（中风险）：需要一定理解与多模态能力，均衡主力模型即可稳定交付",
        "2分（高风险）：涉及深度审美、复杂推理或严格合规，降档极易出错返工，需旗舰模型把关",
      ],
    },
    media_tier: {
      type: "choice",
      instructions:
        "判断是否涉及 AI 生图/生视频媒体生成，以及应优先选择的媒体成本档位。",
      criteria: {
        none: "完全不涉及 AI 生图或 AI 生视频调用。",
        draft_preview:
          "涉及生图/生视频，但属于前期分镜试错、风格探索或草图预演，优先低价渠道。",
        commercial_final:
          "涉及生图/生视频，且明确要求商用上线、高清成品、客户交付或精细成片。",
      },
    },
  };
}

/** 根据 Decisions API 返回的校准概率与应用护栏，计算最终模型档位与可读理由。 */
export function resolveTeamRoutingFromAnswers(
  answers: Record<string, Record<string, unknown>>,
  options: {
    vision?: boolean;
    pdf?: boolean;
    orchestrator?: boolean;
    latencyMs?: number;
    minTierConfidence?: number;
  } = {},
): TeamRoutingDecision {
  const minConf = options.minTierConfidence ?? 0.65;
  const guardrailNotes: string[] = [];

  const visionProb = Number(answers.needs_vision?.noul ?? 0);
  const needsVision = Boolean(options.vision || options.pdf || visionProb >= 0.55);

  const rawChoice = String(answers.task_tier?.choice ?? "standard");
  const rawTier: TeamModelTier =
    rawChoice === "fast" || rawChoice === "standard" || rawChoice === "strong"
      ? rawChoice
      : "standard";
  const tierConfidence = Math.round(
    Number(answers.task_tier?.confidence ?? 0) * 10000,
  ) / 10000;

  const rawPriority = String(answers.delivery_priority?.choice ?? "speed_first");
  const deliveryPriority: DecisionDeliveryPriority =
    rawPriority === "cost_first" ||
    rawPriority === "speed_first" ||
    rawPriority === "quality_first"
      ? rawPriority
      : "speed_first";

  const reworkRisk =
    Math.round(Number(answers.rework_risk?.score ?? 1) * 1000) / 1000;

  const rawMedia = String(answers.media_tier?.choice ?? "none");
  const mediaTier: DecisionMediaTier =
    rawMedia === "none" ||
    rawMedia === "draft_preview" ||
    rawMedia === "commercial_final"
      ? rawMedia
      : "none";

  let desiredTier: TeamModelTier = rawTier;

  // 护栏 1：需要多模态看图/PDF 时，避免落入纯文本优先的 fast 档位
  if (needsVision && desiredTier === "fast") {
    desiredTier = "standard";
    guardrailNotes.push("多模态约束升档至 standard");
  }

  // 护栏 2：低置信度防翻车兜底，避免错判降档引发返工
  if (
    tierConfidence < minConf &&
    TIER_ORDER.indexOf(desiredTier) < TIER_ORDER.indexOf("standard")
  ) {
    desiredTier = "standard";
    guardrailNotes.push(`低置信兜底(conf=${tierConfidence.toFixed(2)})升档至 standard`);
  }

  // 护栏 3：高返工风险且质量优先时，或主协调器复杂任务，自动升档至 strong
  if (
    desiredTier === "standard" &&
    ((reworkRisk >= 1.55 && deliveryPriority === "quality_first") ||
      (options.orchestrator && reworkRisk >= 1.45))
  ) {
    desiredTier = "strong";
    guardrailNotes.push(`高质量交付护栏(risk=${reworkRisk.toFixed(2)})升档至 strong`);
  }

  // 护栏 4：用户明确 cost_first 且返工风险不高时，抑制过度使用旗舰模型
  if (
    desiredTier === "strong" &&
    deliveryPriority === "cost_first" &&
    reworkRisk < 1.35 &&
    !options.orchestrator
  ) {
    desiredTier = "standard";
    guardrailNotes.push(`性价比护栏(cost_first,risk=${reworkRisk.toFixed(2)})回落至 standard`);
  }

  const tierLabel =
    desiredTier === "fast"
      ? "极速性价比(fast)"
      : desiredTier === "strong"
        ? "旗舰质量交付(strong)"
        : "均衡主力(standard)";
  const guardSuffix = guardrailNotes.length
    ? ` · 护栏：${guardrailNotes.join("；")}`
    : "";
  const reason = `Gemini Decision 2 智能编排 → ${tierLabel}（倾向:${deliveryPriority} · 返工风险:${reworkRisk.toFixed(2)} · 置信度:${tierConfidence.toFixed(2)}${mediaTier !== "none" ? ` · 媒体:${mediaTier}` : ""}）${guardSuffix}`;

  return {
    rawTier,
    desiredTier,
    needsVision,
    visionProb: Math.round(visionProb * 1000) / 1000,
    deliveryPriority,
    reworkRisk,
    tierConfidence,
    mediaTier,
    guardrailNotes,
    reason,
    latencyMs: options.latencyMs ?? 0,
  };
}

/** 读取当前已启用且配置密钥的 AiHubMix 中转站密钥（优先复用现网加密配置）。 */
export async function resolveAiHubMixDecisionApiKey(): Promise<{
  apiKey: string;
  stationName: string;
} | null> {
  if (!encryptionReady()) return null;
  try {
    const stations = await rows(
      db,
      `SELECT name, base_url, api_key_encrypted
       FROM public.ai_relay_stations
       WHERE enabled = true AND api_key_encrypted IS NOT NULL
       ORDER BY updated_at DESC`,
    );
    const hit = stations.find((st) => isAiHubMixBaseUrl(String(st.base_url || "")));
    if (!hit?.api_key_encrypted) return null;
    const apiKey = decryptSecret(String(hit.api_key_encrypted)).trim();
    if (!apiKey) return null;
    return {
      apiKey,
      stationName: String(hit.name || "AiHubMix"),
    };
  } catch {
    return null;
  }
}

/** 向 AiHubMix 专用 Decisions API 端点发起调用并纳入中央统一计量。 */
export async function postAiHubMixDecision(
  payload: Record<string, unknown>,
  signal: AbortSignal,
  feature: AiFeatureId = "ai_decision_router",
): Promise<{ data: Record<string, unknown>; latencyMs: number }> {
  const conn = await resolveAiHubMixDecisionApiKey();
  if (!conn) {
    fail(
      "AIHUBMIX_DECISION_NOT_READY",
      "尚未启用并配置 AiHubMix 算力中转站密钥，无法调用 gemini-decision-2",
      503,
    );
  }
  const startedAt = Date.now();
  const res = await aiFetch(feature, AIHUBMIX_DECISIONS_ENDPOINT, {
    method: "POST",
    redirect: "error",
    signal,
    headers: {
      "x-goog-api-key": conn.apiKey,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model: GEMINI_DECISION_MODEL,
      ...payload,
    }),
  });
  const latencyMs = Math.max(1, Date.now() - startedAt);
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    fail(
      "DECISION_API_FAILED",
      `gemini-decision-2 决策接口调用失败（HTTP ${res.status}）${text ? `: ${text.slice(0, 180)}` : ""}`,
      502,
    );
  }
  const data = (await res.json()) as Record<string, unknown>;
  return { data, latencyMs };
}

/**
 * 为 AI 员工任务执行一次毫秒级动态编排决策。
 * 严格故障隔离：超时（3.5s）或渠道未就绪时静默返回 null，自动回退既有静态难度路由，永不阻断主业务。
 */
export async function decideTeamModelRouting(options: {
  promptText?: string;
  vision?: boolean;
  pdf?: boolean;
  orchestrator?: boolean;
}): Promise<TeamRoutingDecision | null> {
  const prompt = String(options.promptText || "").trim();
  if (!prompt) return null;
  const conn = await resolveAiHubMixDecisionApiKey();
  if (!conn) return null;

  try {
    const clipped = prompt.length > 1200 ? `${prompt.slice(0, 900)}\n...\n${prompt.slice(-260)}` : prompt;
    const contextHint = [
      options.vision ? "会话包含图片/视频视觉附件" : "",
      options.pdf ? "会话包含 PDF 附件" : "",
      options.orchestrator ? "当前为团队总控派单/协调步骤" : "",
    ]
      .filter(Boolean)
      .join("；");
    const inputText = contextHint ? `${clipped}\n[附件与角色提示]：${contextHint}` : clipped;

    const { data, latencyMs } = await postAiHubMixDecision(
      {
        input: [{ type: "text", text: inputText }],
        questions: buildTeamRoutingQuestions(),
      },
      AbortSignal.timeout(3500),
      "ai_decision_router",
    );
    const answers =
      data.answers && typeof data.answers === "object"
        ? (data.answers as Record<string, Record<string, unknown>>)
        : null;
    if (!answers) return null;
    return resolveTeamRoutingFromAnswers(answers, {
      vision: options.vision,
      pdf: options.pdf,
      orchestrator: options.orchestrator,
      latencyMs,
    });
  } catch {
    return null;
  }
}

/** 对 AiHubMix 专用 Decisions API 端点执行轻量连通性测速探活并纳入中央计量。 */
export async function probeAiHubMixDecisionEndpoint(
  apiKey: string,
  model: string,
  signal: AbortSignal,
): Promise<{ latencyMs: number }> {
  const startedAt = Date.now();
  const res = await aiFetch("ai_decision_router", AIHUBMIX_DECISIONS_ENDPOINT, {
    method: "POST",
    redirect: "error",
    signal,
    headers: {
      "x-goog-api-key": apiKey,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model,
      input: [{ type: "text", text: "XUTI connectivity check." }],
      questions: {
        connectivity_ok: {
          type: "noul",
          instructions: "Is this a valid connectivity check?",
        },
      },
    }),
  });
  const latencyMs = Math.max(1, Date.now() - startedAt);
  if (!res.ok) {
    void res.body?.cancel().catch(() => {});
    fail(
      "RELAY_PROBE_FAILED",
      `决策模型测速失败（HTTP ${res.status}），请核对模型权限或余额`,
      502,
    );
  }
  const data = (await res.json().catch(() => null)) as Record<
    string,
    unknown
  > | null;
  const answers =
    data?.answers && typeof data.answers === "object"
      ? (data.answers as Record<string, Record<string, unknown>>)
      : undefined;
  const noul = answers?.connectivity_ok?.noul;
  if (typeof noul !== "number" || !Number.isFinite(noul)) {
    fail(
      "RELAY_PROBE_FAILED",
      "决策模型返回结构未通过校验，未标记已验证",
      502,
    );
  }
  return { latencyMs };
}

/** 管理员在线验证/调试接口：实时测试 gemini-decision-2 对指定会话文本的智能编排决策。 */
export async function testAiHubMixDecisionRoute(
  c: Context,
  input: unknown,
): Promise<TeamRoutingDecision & { model: string; endpoint: string }> {
  requireAIConfiguration(c);
  const body = parse(decisionRouteRequestSchema, input);
  const contextHint = [
    body.vision ? "会话包含图片/视频视觉附件" : "",
    body.pdf ? "会话包含 PDF 附件" : "",
    body.orchestrator ? "当前为团队总控派单/协调步骤" : "",
  ]
    .filter(Boolean)
    .join("；");
  const inputText = contextHint
    ? `${body.promptText}\n[附件与角色提示]：${contextHint}`
    : body.promptText;
  const { data, latencyMs } = await postAiHubMixDecision(
    {
      input: [{ type: "text", text: inputText }],
      questions: buildTeamRoutingQuestions(),
    },
    AbortSignal.timeout(10000),
    "ai_decision_router",
  );
  const answers =
    data.answers && typeof data.answers === "object"
      ? (data.answers as Record<string, Record<string, unknown>>)
      : {};
  const decision = resolveTeamRoutingFromAnswers(answers, {
    vision: body.vision,
    pdf: body.pdf,
    orchestrator: body.orchestrator,
    latencyMs,
  });
  return {
    ...decision,
    model: GEMINI_DECISION_MODEL,
    endpoint: AIHUBMIX_DECISIONS_ENDPOINT,
  };
}
