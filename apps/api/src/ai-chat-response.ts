import { matchRunwareAllowedModel } from "../../../packages/contracts/src/runware.js";

const VENDOR_GROUPS: Record<string, string> = {
  google: "google",
  vertex: "google",
  vertex_ai: "google",
  gemini: "google",
  anthropic: "anthropic",
  claude: "anthropic",
  openai: "openai",
  azure: "openai",
  deepseek: "deepseek",
  qwen: "qwen",
  alibaba: "qwen",
  dashscope: "qwen",
  bailian: "qwen",
  minimax: "minimax",
  "z-ai": "zhipu",
  zhipu: "zhipu",
  moonshot: "moonshot",
  kimi: "moonshot",
  "x-ai": "xai",
  xai: "xai",
  meta: "meta",
  "meta-llama": "meta",
  runware: "runware",
};

const SAFE_SUFFIX_RE =
  /^(?:20\d{6}|20\d{2}-\d{2}-\d{2}|v\d+(?:-\d+)?|\d{3,4}|latest|preview|stable|exp|free|nitro|floor)(?:-(?:20\d{6}|20\d{2}-\d{2}-\d{2}|v\d+|\d{3,4}|latest|preview|stable|exp|free|nitro|floor))*$/;

const FLASH_ALIAS_REQUESTED = "deepseek/deepseek-v4.1-flash-1017";
const FLASH_ALIAS_RETURNED = "deepseek/deepseek-v4.1-flash-20261017";

function normalizeModelSegment(value: string): string {
  return value
    .toLowerCase()
    .replace(/[:/@_.\-\s]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function splitVendorAndBare(rawModel: string): {
  vendor?: string;
  bare: string;
  full: string;
} {
  let cleaned = rawModel.trim().toLowerCase();
  cleaned = cleaned.replace(/^publishers\/[^/]+\/models\//, "");
  cleaned = cleaned.replace(/^models\//, "");

  let vendor: string | undefined;
  const prefixMatch = cleaned.match(/^([a-z0-9_-]+)[/:](.+)$/);
  if (prefixMatch) {
    const candidateVendor = VENDOR_GROUPS[prefixMatch[1]];
    if (candidateVendor) {
      vendor = candidateVendor;
      cleaned = prefixMatch[2];
    }
  }

  return {
    vendor,
    bare: normalizeModelSegment(cleaned),
    full: normalizeModelSegment(rawModel),
  };
}

/**
 * 校验模型响应中的 model 字段是否与实际请求的模型同源兼容。
 * 兼容 Runware AIR 与短横线格式别名、常见厂商前缀差异及日期/版本快照后缀，
 * 同时严格拦截明显跨型号或错误版本号的伪造响应。
 */
export function isCompatibleModelId(
  requestedModel: string,
  returnedModel: unknown,
  _provider?: string,
): boolean {
  if (typeof returnedModel !== "string") return false;
  const req = requestedModel.trim().toLowerCase();
  const ret = returnedModel.trim().toLowerCase();
  if (!req || !ret) return false;
  if (req === ret) return true;
  if (req === FLASH_ALIAS_REQUESTED && ret === FLASH_ALIAS_RETURNED) {
    return true;
  }

  const reqSpec = matchRunwareAllowedModel(req);
  const retSpec = matchRunwareAllowedModel(ret);
  if (reqSpec && retSpec) {
    return reqSpec.key === retSpec.key;
  }

  const reqParts = splitVendorAndBare(req);
  const retParts = splitVendorAndBare(ret);

  if (
    reqParts.vendor &&
    retParts.vendor &&
    reqParts.vendor !== "runware" &&
    retParts.vendor !== "runware" &&
    reqParts.vendor !== retParts.vendor
  ) {
    return false;
  }

  if (reqParts.full && reqParts.full === retParts.full) {
    return true;
  }
  if (!reqParts.bare || !retParts.bare) {
    return false;
  }
  if (reqParts.bare === retParts.bare) {
    return true;
  }

  if (retParts.bare.startsWith(reqParts.bare + "-")) {
    const suffix = retParts.bare.slice(reqParts.bare.length + 1);
    if (SAFE_SUFFIX_RE.test(suffix)) {
      return true;
    }
  }

  return false;
}

/**
 * 校验响应模型标识；对 Runware 与算力中转站允许上游省略 model 字段，
 * 但只要上游显式返回了非空 model 字符串，就必须严格通过同源兼容性校验。
 */
export function matchesModelOrOmitted(
  requestedModel: string,
  returnedModel: unknown,
  provider?: string,
): boolean {
  if (
    (provider === "runware" || provider === "relay") &&
    (returnedModel === undefined ||
      returnedModel === null ||
      (typeof returnedModel === "string" && !returnedModel.trim()))
  ) {
    return true;
  }
  return isCompatibleModelId(requestedModel, returnedModel, provider);
}

/**
 * 从聊天响应消息中提取可读正文，兼容纯字符串与 OpenAI content-parts 数组，
 * 自动跳过 thinking / reasoning 内部思考分段。
 */
export function extractMessageText(message: unknown): string | null {
  if (!message || typeof message !== "object") return null;
  const msg = message as Record<string, unknown>;
  if (typeof msg.content === "string") {
    return msg.content;
  }
  if (Array.isArray(msg.content)) {
    const parts: string[] = [];
    let sawTextBlock = false;
    for (const part of msg.content) {
      if (typeof part === "string") {
        sawTextBlock = true;
        parts.push(part);
        continue;
      }
      if (!part || typeof part !== "object") continue;
      const item = part as Record<string, unknown>;
      if (item.type === "thinking" || item.type === "reasoning") {
        continue;
      }
      if (typeof item.text === "string") {
        sawTextBlock = true;
        parts.push(item.text);
      }
    }
    const joined = parts.join("");
    if (joined.length > 0 || sawTextBlock) {
      return joined;
    }
    return null;
  }
  return null;
}

/** 归一化结束原因字符串（去空白并转小写） */
export function normalizeFinishReason(reason: unknown): string {
  return typeof reason === "string" ? reason.trim().toLowerCase() : "";
}

/**
 * 判断结束原因是否代表响应已完整生成；
 * 支持 stop / end_turn / eos / completed，并在已有有效正文时兼容缺省 finish_reason 的网关。
 */
export function isCompleteFinishReason(
  reason: unknown,
  hasContent: boolean,
): boolean {
  const norm = normalizeFinishReason(reason);
  if (
    norm === "stop" ||
    norm === "end_turn" ||
    norm === "eos" ||
    norm === "completed"
  ) {
    return true;
  }
  return norm === "" && hasContent;
}

/** 判断结束原因是否属于输出长度达到上限的截断 */
export function isTruncatedFinishReason(reason: unknown): boolean {
  const norm = normalizeFinishReason(reason);
  return norm === "length" || norm === "max_tokens";
}

/** 判断结束原因是否属于安全过滤或拒答 */
export function isRefusalFinishReason(reason: unknown): boolean {
  const norm = normalizeFinishReason(reason);
  return (
    norm === "content_filter" ||
    norm === "safety" ||
    norm === "recitation" ||
    norm === "refusal"
  );
}

/**
 * 从响应体或响应头中提取可核对的请求追踪 ID；缺失时返回空字符串。
 */
export function extractChatReceiptId(
  payload: unknown,
  headers?: Headers,
): string {
  const data =
    payload && typeof payload === "object"
      ? (payload as Record<string, unknown>)
      : undefined;
  const candidates: unknown[] = [
    data?.id,
    data?.request_id,
    data?.taskUUID,
    headers?.get("x-request-id"),
    headers?.get("request-id"),
    headers?.get("x-trace-id"),
    headers?.get("cf-ray"),
  ];
  for (const item of candidates) {
    if (typeof item === "string") {
      const trimmed = item.trim();
      if (trimmed) return trimmed.slice(0, 300);
    }
  }
  return "";
}

/**
 * 从模型输出文本中稳健解析 JSON 对象（自动剥离 Markdown 代码围栏与前后杂散说明）。
 */
export function extractJsonObject(rawText: string): unknown | undefined {
  const trimmed = rawText.trim();
  if (!trimmed) return undefined;
  const unwrapped = trimmed
    .replace(/^\s*```(?:json)?\s*/i, "")
    .replace(/\s*```\s*$/, "")
    .trim();
  try {
    return JSON.parse(unwrapped);
  } catch {
    const start = unwrapped.indexOf("{");
    const end = unwrapped.lastIndexOf("}");
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(unwrapped.slice(start, end + 1));
      } catch {
        return undefined;
      }
    }
    return undefined;
  }
}

/**
 * 在响应因 length 截断时尽可能从已生成的 JSON 草稿或纯文本中恢复可读正文。
 */
export function recoverTruncatedAssistantText(rawText: string): string | null {
  const trimmed = rawText.trim();
  if (!trimmed) return null;

  const unwrapped = trimmed
    .replace(/^\s*```(?:json)?\s*/i, "")
    .replace(/\s*```\s*$/, "")
    .trim();

  if (!unwrapped.startsWith("{")) {
    return unwrapped || null;
  }

  const parsed = extractJsonObject(unwrapped);
  if (
    parsed &&
    typeof parsed === "object" &&
    !Array.isArray(parsed) &&
    typeof (parsed as Record<string, unknown>).text === "string"
  ) {
    const text = ((parsed as Record<string, unknown>).text as string).trim();
    return text || null;
  }

  const keyMatch = /"text"\s*:\s*"/i.exec(unwrapped);
  if (!keyMatch) return null;

  const rawBody = unwrapped.slice(keyMatch.index + keyMatch[0].length);
  let out = "";
  for (let i = 0; i < rawBody.length; i++) {
    const ch = rawBody[i];
    if (ch === '"') {
      break;
    }
    if (ch === "\\") {
      if (i + 1 >= rawBody.length) break;
      const next = rawBody[i + 1];
      if (next === "n") {
        out += "\n";
        i += 1;
      } else if (next === "r") {
        out += "\r";
        i += 1;
      } else if (next === "t") {
        out += "\t";
        i += 1;
      } else if (next === '"' || next === "\\" || next === "/") {
        out += next;
        i += 1;
      } else if (next === "u") {
        const hex = rawBody.slice(i + 2, i + 6);
        if (/^[0-9a-fA-F]{4}$/.test(hex)) {
          out += String.fromCharCode(parseInt(hex, 16));
          i += 5;
        } else {
          break;
        }
      } else {
        out += next;
        i += 1;
      }
      continue;
    }
    out += ch;
  }
  const recovered = out.trim();
  return recovered || null;
}
