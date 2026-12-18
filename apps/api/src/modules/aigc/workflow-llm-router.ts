import { isModelAccessFallbackError } from "../workspace/model-fallback.js";
import {
  isProviderCoolingDown,
  markProviderQuotaExhausted,
} from "../../ai-quota-cooldown.js";

/** 工作流编排/拆解模型候选描述 */
export interface WorkflowLlmCandidate {
  spec: string;
  providerKey: string;
  provider: "subscription" | "runware" | "openrouter" | "agentai" | "relay" | "bailian";
  modelId: string;
  label: string;
  endpoint: string;
  apiKey: string;
  visionLikely: boolean;
}

/** 失败分类：整条渠道无余额/无权限、当前模型临时不可用、致命错误 */
export type WorkflowLlmFailureKind =
  | "channel_exhausted"
  | "model_unavailable"
  | "fatal";

/** 自动切换成功后的返回结果 */
export interface WorkflowLlmRoutedResult<T> {
  data: T;
  candidate: WorkflowLlmCandidate;
  switchedFrom?: {
    spec: string;
    reason: string;
  };
}

/** 单个候选调用时的异常信息（用于跨渠道路由决策） */
export class WorkflowLlmCallError extends Error {
  status: number;
  bodyText: string;
  failureKind: WorkflowLlmFailureKind;

  constructor(
    message: string,
    status: number,
    bodyText: string,
    failureKind: WorkflowLlmFailureKind,
  ) {
    super(message);
    this.name = "WorkflowLlmCallError";
    this.status = status;
    this.bodyText = bodyText;
    this.failureKind = failureKind;
  }
}

/** 根据模型标识粗略判断是否支持多模态视觉理解 */
export function isLikelyVisionModel(modelId: string): boolean {
  return /gemini|gpt-4o|gpt-5|gpt-6|claude|qwen.*(vl|omni)|vl|vision|seed|doubao.*vision|grok/i.test(
    modelId,
  );
}

/**
 * 判断大模型请求失败属于渠道额度/鉴权耗尽，还是单模型不可用。
 * 遇到 HTTP 401/402/403 或余额不足错误码时返回 channel_exhausted，
 * 以便路由器直接跳过整条无余额渠道，切换到其他可用渠道。
 */
export function classifyWorkflowLlmFailure(
  status: number,
  bodyText: string,
): WorkflowLlmFailureKind {
  let parsed: unknown;
  try {
    parsed = bodyText ? JSON.parse(bodyText) : undefined;
  } catch {
    parsed = undefined;
  }

  if (
    status === 401 ||
    status === 402 ||
    status === 403 ||
    isModelAccessFallbackError(status, parsed)
  ) {
    return "channel_exhausted";
  }

  if (
    /insufficient[_\s-]*(quota|balance|credit|funds)|payment\s*required|out\s*of\s*credit|arrears|exceeded\s+your\s+current\s+quota|余额不足|额度不足|欠费/i.test(
      bodyText,
    )
  ) {
    return "channel_exhausted";
  }

  if (status === 404 || status === 408 || status === 429 || status >= 500) {
    return "model_unavailable";
  }

  if (
    status === 400 &&
    /image|vision|multimodal|response_format|json_object|not supported|unsupported|does not support|invalid model|model.*not found/i.test(
      bodyText,
    )
  ) {
    return "model_unavailable";
  }

  return "fatal";
}

/** 根据失败状态提取简明中文原因，用于向用户展示路由切换说明 */
export function summarizeFailureReason(status: number, bodyText: string): string {
  if (status === 402) return "账户余额不足（HTTP 402）";
  if (status === 401 || status === 403) return `鉴权或权限受限（HTTP ${status}）`;
  if (status === 429) return "请求限流或配额受限（HTTP 429）";
  if (
    /insufficient[_\s-]*(quota|balance|credit)|余额不足|额度不足|欠费/i.test(
      bodyText,
    )
  ) {
    return "额度或余额不足";
  }
  if (status >= 500) return `上游服务暂不可用（HTTP ${status}）`;
  if (status === 404) return "模型或端点不可用（HTTP 404）";
  return status ? `调用受限（HTTP ${status}）` : "网络连接异常";
}

/**
 * 排序候选模型列表：
 * 1. 首选模型（若位于候选中）排最前；
 * 2. 多模态场景优先保留支持视觉的模型；
 * 3. 不同渠道交替排列，避免单一渠道异常时连续命中同渠道模型。
 */
export function prioritizeWorkflowLlmCandidates(
  candidates: WorkflowLlmCandidate[],
  preferredSpec: string | undefined,
  needsVision: boolean,
): WorkflowLlmCandidate[] {
  const deduped: WorkflowLlmCandidate[] = [];
  const seen = new Set<string>();
  for (const item of candidates) {
    if (!item.spec || seen.has(item.spec)) continue;
    seen.add(item.spec);
    deduped.push(item);
  }

  const ordered: WorkflowLlmCandidate[] = [];
  const preferred = preferredSpec
    ? deduped.find((c) => c.spec === preferredSpec)
    : undefined;
  if (preferred) ordered.push(preferred);

  const remaining = deduped.filter((c) => c !== preferred);
  const providerOrder: Record<WorkflowLlmCandidate["provider"], number> = {
    subscription: -1,
    runware: 0,
    relay: 1,
    agentai: 2,
    bailian: 3,
    openrouter: 4,
  };

  remaining.sort((a, b) => {
    if (needsVision && a.visionLikely !== b.visionLikely) {
      return a.visionLikely ? -1 : 1;
    }
    return (providerOrder[a.provider] ?? 9) - (providerOrder[b.provider] ?? 9);
  });

  const activeRemaining: WorkflowLlmCandidate[] = [];
  const coolingRemaining: WorkflowLlmCandidate[] = [];
  for (const item of remaining) {
    if (isProviderCoolingDown(item.providerKey)) {
      coolingRemaining.push(item);
    } else {
      activeRemaining.push(item);
    }
  }

  // 按渠道轮询交织，使每个可用渠道都能第一时间被尝试；冷却中渠道排到最后
  const interleave = (items: WorkflowLlmCandidate[]) => {
    const buckets = new Map<string, WorkflowLlmCandidate[]>();
    for (const item of items) {
      const list = buckets.get(item.providerKey) || [];
      list.push(item);
      buckets.set(item.providerKey, list);
    }
    const queues = [...buckets.values()];
    while (queues.some((q) => q.length > 0)) {
      for (const q of queues) {
        const next = q.shift();
        if (next) ordered.push(next);
      }
    }
  };
  interleave(activeRemaining);
  interleave(coolingRemaining);

  return ordered;
}

/**
 * 按优先级执行模型请求并在无余额/渠道不可用时自动跨渠道切换：
 * - 遇到 channel_exhausted（如 HTTP 402）立即标记该 providerKey 为已耗尽，跳过同渠道其余模型；
 * - 遇到 model_unavailable 或传输异常时继续尝试下一个可用候选模型；
 * - 最多尝试 6 个候选，确保响应时延可控。
 */
export async function executeWithWorkflowLlmFallback<T>(
  candidates: WorkflowLlmCandidate[],
  preferredSpec: string | undefined,
  needsVision: boolean,
  invoke: (candidate: WorkflowLlmCandidate) => Promise<T>,
  maxAttempts = 6,
): Promise<WorkflowLlmRoutedResult<T>> {
  const ordered = prioritizeWorkflowLlmCandidates(
    candidates,
    preferredSpec,
    needsVision,
  );
  if (!ordered.length) {
    throw new Error("尚未配置任何可用的聊天/多模态大模型，请在 AI 模型管理中配置后重试");
  }

  const exhaustedChannels = new Set<string>();
  const errors: string[] = [];
  let firstFailure: { spec: string; reason: string } | undefined;
  let attempts = 0;

  for (const candidate of ordered) {
    if (exhaustedChannels.has(candidate.providerKey)) continue;
    if (attempts >= maxAttempts) break;
    attempts += 1;

    try {
      const data = await invoke(candidate);
      return {
        data,
        candidate,
        switchedFrom:
          firstFailure && firstFailure.spec !== candidate.spec
            ? firstFailure
            : undefined,
      };
    } catch (error) {
      if (error instanceof WorkflowLlmCallError) {
        const reason = summarizeFailureReason(error.status, error.bodyText);
        if (!firstFailure) {
          firstFailure = { spec: candidate.spec, reason };
        }
        errors.push(`${candidate.label}: ${reason}`);
        if (error.failureKind === "channel_exhausted") {
          exhaustedChannels.add(candidate.providerKey);
          markProviderQuotaExhausted(candidate.providerKey, reason);
          continue;
        }
        if (error.failureKind === "model_unavailable") {
          continue;
        }
        // 非模型/渠道兼容类的致命错误若已命中首选且无其他渠道可尝试则上抛，否则继续兜底
        continue;
      }

      const msg = error instanceof Error ? error.message : String(error || "调用失败");
      if (!firstFailure) {
        firstFailure = { spec: candidate.spec, reason: msg.slice(0, 60) };
      }
      errors.push(`${candidate.label}: ${msg.slice(0, 80)}`);
    }
  }

  throw new Error(
    `所有可用模型渠道均调用失败（${errors.slice(0, 4).join("；")}），请在 AI 模型管理中检查余额或可用渠道`,
  );
}
