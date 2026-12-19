import { connectedModelRefs } from "../../ai-model-connections.js";
import { stripModelChannelLabel } from "../../../../../packages/contracts/src/assistant-model-picker.js";
import type { Row } from "../../../../../packages/database/src/index.js";

/** Auth, permission and quota failures may retry once on another connected model. */
export function isModelAccessFallbackError(status: number, payload?: unknown) {
  if (status === 401 || status === 402 || status === 403) return true;
  const raw =
    payload && typeof payload === "object"
      ? ((payload as Row).error as Row | undefined)
      : undefined;
  const code = raw?.code;
  if (code === 401 || code === 402 || code === 403) return true;
  if (
    typeof code === "string" &&
    /^(insufficient_funds|api_key_quota_exceeded|insufficient_quota|payment_required)$/i.test(
      code,
    )
  ) {
    return true;
  }
  if (status !== 429 && code !== 429) return false;
  const type = raw?.metadata?.error_type ?? raw?.type;
  return (
    type === "payment_required" ||
    type === "token_limit_exceeded" ||
    type === "insufficient_quota" ||
    type === "insufficient_funds" ||
    type === "api_key_quota_exceeded"
  );
}

export function publicModelLabel(
  model: {
    displayName?: string;
    name: string;
    stationName?: string;
  },
  options?: { showChannel?: boolean },
) {
  const raw = (model.displayName || model.name).trim();
  if (!raw) return "已接通模型";
  if (options?.showChannel === false) {
    return stripModelChannelLabel(raw, model.stationName) || "已接通模型";
  }
  return raw;
}

export function modelFallbackNotice(toLabel: string, reason: string) {
  return `已自动切换到 ${toLabel}（${reason}）`;
}

export function firstEligibleConnected<T extends { id: string }>(
  models: T[],
  connected: Set<string>,
  eligible: (model: T) => boolean,
  excluded: Iterable<string> = [],
) {
  const skip = new Set(excluded);
  return models.find(
    (model) =>
      connected.has(model.id) && !skip.has(model.id) && eligible(model),
  );
}

export async function safeConnectedModelRefs(
  models: {
    id: string;
    actual: string;
    provider?: "subscription" | "bailian" | "agentai" | "relay" | "runware";
    stationId?: string;
  }[],
) {
  try {
    return await connectedModelRefs(models);
  } catch {
    return new Set<string>();
  }
}
