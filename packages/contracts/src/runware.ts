import { z } from "zod";
import type { FrontierPlatform } from "./frontier-chat-models.js";

export const runwareBaseUrl = "https://api.runware.ai/v1";
export const runwareApiKeysUrl = "https://runware.ai/api-keys";
export const runwareChatEndpoint = `${runwareBaseUrl}/chat/completions`;

export const runwareModelCategories = ["chat"] as const;
export type RunwareModelCategory = (typeof runwareModelCategories)[number];

export type RunwareAllowedPlatform =
  | "gemini"
  | "anthropic"
  | "openai"
  | "deepseek";

export interface RunwareAllowedSpec {
  key: string;
  defaultModel: string;
  name: string;
  platform: RunwareAllowedPlatform;
  vision: boolean;
  isCodingStrong: boolean;
  matches: (normalizedText: string) => boolean;
}

function normalizeRunwareToken(value: string): string {
  return value
    .toLowerCase()
    .replace(/[:/@_.\-\s]+/g, " ")
    .trim();
}

/**
 * Runware 渠道严格限定的 11 个聊天/编程模型白名单（按平台与推荐优先级排序）。
 * 仅以下指定模型可同步、展示、验证与参与全站聊天/编程及额度兜底路由。
 */
export const runwareAllowedModels: readonly RunwareAllowedSpec[] = [
  {
    key: "gemini-4-carbon",
    defaultModel: "google:gemini@4-carbon",
    name: "Gemini 4 Carbon",
    platform: "gemini",
    vision: true,
    isCodingStrong: true,
    matches: (t) => /\bgemini\s*4(?:\s+0)?\s+carbon\b/.test(t),
  },
  {
    key: "gemini-4-argon",
    defaultModel: "google:gemini@4-argon",
    name: "Gemini 4 Argon",
    platform: "gemini",
    vision: true,
    isCodingStrong: true,
    matches: (t) => /\bgemini\s*4(?:\s+0)?\s+argon\b/.test(t),
  },
  {
    key: "gemini-4-neon",
    defaultModel: "google:gemini@4-neon",
    name: "Gemini 4 Neon",
    platform: "gemini",
    vision: true,
    isCodingStrong: true,
    matches: (t) => /\bgemini\s*4(?:\s+0)?\s+neon\b/.test(t),
  },
  {
    key: "gemini-4-hydrogen",
    defaultModel: "google:gemini@4-hydrogen",
    name: "Gemini 4 Hydrogen",
    platform: "gemini",
    vision: true,
    isCodingStrong: false,
    matches: (t) => /\bgemini\s*4(?:\s+0)?\s+hydrogen\b/.test(t),
  },
  {
    key: "claude-fable-5-2",
    defaultModel: "anthropic:claude@fable-5.2",
    name: "Claude Fable 5.2",
    platform: "anthropic",
    vision: true,
    isCodingStrong: true,
    matches: (t) =>
      /\bclaude\b/.test(t) && /\bfable\b/.test(t) && /\b5\s+2\b/.test(t),
  },
  {
    key: "claude-opus-5-5",
    defaultModel: "anthropic:claude@opus-5.5",
    name: "Claude Opus 5.5",
    platform: "anthropic",
    vision: true,
    isCodingStrong: true,
    matches: (t) =>
      /\bclaude\b/.test(t) && /\bopus\b/.test(t) && /\b5\s+5\b/.test(t),
  },
  {
    key: "claude-sonnet-5-5",
    defaultModel: "anthropic:claude@sonnet-5.5",
    name: "Claude Sonnet 5.5",
    platform: "anthropic",
    vision: true,
    isCodingStrong: true,
    matches: (t) =>
      /\bclaude\b/.test(t) && /\bsonnet\b/.test(t) && /\b5\s+5\b/.test(t),
  },
  {
    key: "gpt-6-2-astra",
    defaultModel: "openai:gpt@6.2-astra",
    name: "GPT-6.2 Astra",
    platform: "openai",
    vision: true,
    isCodingStrong: true,
    matches: (t) => /\bgpt\s+6\s+2\b/.test(t) && /\bastra\b/.test(t),
  },
  {
    key: "gpt-6-2-sol",
    defaultModel: "openai:gpt@6.2-sol",
    name: "GPT-6.2 Sol",
    platform: "openai",
    vision: true,
    isCodingStrong: true,
    matches: (t) => /\bgpt\s+6\s+2\b/.test(t) && /\bsol\b/.test(t),
  },
  {
    key: "deepseek-v4-1-flash-1017",
    defaultModel: "deepseek:v4.1@flash-1017",
    name: "DeepSeek V4.1 Flash 1017",
    platform: "deepseek",
    vision: false,
    isCodingStrong: true,
    matches: (t) =>
      /\bdeepseek\b/.test(t) && /\bv?4\s+1\s+flash\s+1017\b/.test(t),
  },
  {
    key: "deepseek-v4-pro",
    defaultModel: "deepseek:v4@pro",
    name: "DeepSeek V4 Pro",
    platform: "deepseek",
    vision: false,
    isCodingStrong: true,
    matches: (t) => /\bdeepseek\b/.test(t) && /\bv?4\s+pro\b/.test(t),
  },
] as const;

/** 校验并匹配上游模型 ID/名称是否属于 Runware 指定的 11 个白名单模型 */
export function matchRunwareAllowedModel(
  modelId: string,
  name = "",
): RunwareAllowedSpec | undefined {
  const idNorm = normalizeRunwareToken(modelId);
  if (idNorm) {
    const direct = runwareAllowedModels.find((spec) => spec.matches(idNorm));
    if (direct) return direct;
  }
  const combinedNorm = normalizeRunwareToken(`${modelId} ${name}`);
  if (!combinedNorm) return undefined;
  return runwareAllowedModels.find((spec) => spec.matches(combinedNorm));
}

function toDashRunwareId(defaultModel: string): string {
  return defaultModel
    .toLowerCase()
    .replace(/[:/@.\s]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function isDashStyleRunwareId(modelId: string): boolean {
  return !modelId.includes(":") && !modelId.includes("@") && modelId.includes("-");
}

/**
 * 当 Runware `/v1/models` 仅返回部分白名单模型时，结合同平台或全局已匹配型号的命名风格，
 * 为缺失的白名单规格推导一致的预置接入 ID。
 */
export function deriveRunwareFallbackModelId(
  spec: RunwareAllowedSpec,
  existingModels: readonly Pick<RunwareCatalogModel, "model" | "platform">[],
): string {
  const samePlatform = existingModels.filter((m) => m.platform === spec.platform);
  const sample = samePlatform.length ? samePlatform : existingModels;
  const dashCount = sample.filter((m) => isDashStyleRunwareId(m.model)).length;
  if (sample.length > 0 && dashCount >= Math.ceil(sample.length / 2)) {
    return toDashRunwareId(spec.defaultModel);
  }
  return spec.defaultModel;
}

/**
 * 生成 Runware 模型在验证或调用时可顺序回退的兼容 ID 别名列表（去重，最多 4 个）。
 */
export function runwareModelIdAliases(
  modelId: string,
  spec?: RunwareAllowedSpec,
): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  const push = (id?: string) => {
    const clean = (id || "").trim();
    if (!clean || seen.has(clean) || out.length >= 4) return;
    seen.add(clean);
    out.push(clean);
  };

  push(modelId);
  if (spec) {
    push(spec.defaultModel);
    push(toDashRunwareId(spec.defaultModel));
    if (spec.defaultModel.includes(":")) {
      push(spec.defaultModel.replace(":", "/").replace("@", "-"));
    }
    const bare = spec.key;
    if (bare) push(bare);
  }
  return out;
}

export type RunwareCatalogModel = {
  model: string;
  name: string;
  type: RunwareModelCategory;
  vision: boolean;
  tools: boolean;
  structured: boolean;
  available: boolean;
  specKey?: string;
  platform?: FrontierPlatform;
  isCodingStrong?: boolean;
  isRecentActive?: boolean;
  frontierScore?: number;
  createdAt?: string | null;
  verifiedAt?: string | null;
  lastLatencyMs?: number | null;
  badges?: string[];
};

export type RunwareStatus = {
  enabled: boolean;
  endpoint: string;
  apiKeysUrl: string;
  apiKeyConfigured: boolean;
  encryptionReady: boolean;
  verifiedAt: string | null;
  catalogAt: string | null;
  errorNote: string;
  version: number;
  models: RunwareCatalogModel[];
};

export const runwareSaveSchema = z
  .object({
    version: z.number().int().nonnegative(),
    enabled: z.boolean(),
    apiKey: z
      .union([
        z.literal(""),
        z
          .string()
          .trim()
          .min(10, "Runware API Key 长度过短")
          .max(512, "Runware API Key 过长")
          .regex(/^[!-~]+$/, "Runware API Key 不能包含空格或控制字符"),
      ])
      .optional(),
    clearKey: z.boolean().default(false),
  })
  .strict();

export const runwareTestSchema = z
  .object({
    model: z.string().trim().min(1).max(160),
  })
  .strict();
