/** AgentAI 明确允许的模型清单：仅保留图片与视频模型，聊天与音频模型均不接入。 */
export const agentaiAllowedModels = [
  {
    model: "gpt-image-2.6-sunburst",
    publicId: "gt-image-2.6-sunburst",
    name: "GT Image 2.6 Sunb 高端版",
    type: "image",
  },
  {
    model: "gpt-image-2.6-flare",
    publicId: "gt-image-2.6-flare",
    name: "GT Image 2.6 Flare 快速版",
    type: "image",
  },
  {
    model: "gemini-nano-banana-2.1-image",
    publicId: "gm-nb-2.1-image",
    name: "GM NB 2.1 Image",
    type: "image",
  },
  {
    model: "seedance-2-5-special",
    publicId: "seedance-2-5-special",
    name: "Seedance 2.5 · 特价按次",
    type: "video",
  },
  {
    model: "seedance-2-5-promo",
    publicId: "seedance-2-5-promo",
    name: "Seedance 2.5 · 特价按秒",
    type: "video",
  },
  {
    model: "seedance-2-5",
    publicId: "seedance-2-5",
    name: "Seedance 2.5 · 官方直连",
    type: "video",
  },
  {
    model: "seedance-2-0-special",
    publicId: "seedance-2-0-special",
    name: "Seedance 2.0 · 特价按次",
    type: "video",
  },
  {
    model: "seedance-2-0-promo",
    publicId: "seedance-2-0-promo",
    name: "Seedance 2.0 · 特价按秒",
    type: "video",
  },
  {
    model: "seedance-2-0-official",
    publicId: "seedance-2-0-official",
    name: "Seedance 2.0 · 官方直连",
    type: "video",
  },
  {
    model: "grok-imagine-1-5-7tu-special",
    publicId: "gk-imagine-1-5-7tu-special",
    name: "GK Imagine 1.5 Pro",
    type: "video",
  },
  {
    model: "minimax-h3",
    publicId: "minimax-h3",
    name: "MiniMax H3",
    type: "video",
  },
  {
    model: "muse-video",
    publicId: "mu-video",
    name: "MU Video",
    type: "video",
  },
  {
    model: "wan-3-0",
    publicId: "wan-3-0",
    name: "Wan 3.0",
    type: "video",
  },
  {
    model: "wan-3-0-special",
    publicId: "wan-3-0-special",
    name: "Wan 3.0 · 特价按次",
    type: "video",
  },
  {
    model: "kling-v4",
    publicId: "kling-v4",
    name: "可灵 4.0",
    type: "video",
  },
  {
    model: "grok-imagine-1.5",
    publicId: "gk-imagine-1.5",
    name: "GK Imagine 1.5",
    type: "video",
  },
  {
    model: "magi-2",
    publicId: "magi-2",
    name: "MAGI-2",
    type: "video",
  },
  {
    model: "magi-2-special",
    publicId: "magi-2-special",
    name: "MAGI-2 · 特价按次",
    type: "video",
  },
  {
    model: "veo-4-omni",
    publicId: "vo-4-omni",
    name: "VO-4 Omni",
    type: "video",
  },
  {
    model: "omni-flash-1-2",
    publicId: "gm-omni-flash-1-2",
    name: "Omni Flash 1.2",
    type: "video",
  },
  {
    model: "flux-3-video",
    publicId: "fx-3-video",
    name: "FX-3 Video",
    type: "video",
  },
  {
    model: "viduq4",
    publicId: "viduq4",
    name: "Vidu Q4",
    type: "video",
  },
  {
    model: "happyhorse-1-1",
    publicId: "happyhorse-1-1",
    name: "HappyHorse 1.1",
    type: "video",
  },
] as const;

const safeDynamicModelPattern = /^[a-zA-Z0-9][a-zA-Z0-9._:@/-]{0,119}$/;

/** 规范化 AgentAI 模型 ID：内置精选优先映射为标准名，其余合规动态 ID 原样保留 */
export function canonicalAgentAiModel(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const id = value.replace(/^agentai\//, "").trim();
  if (!id || id.includes("://") || id.includes("..")) return undefined;
  const matched = agentaiAllowedModels.find(
    (m) => m.model === id || m.publicId === id,
  );
  if (matched) return matched.model;
  return safeDynamicModelPattern.test(id) ? id : undefined;
}

/** 校验 AgentAI 模型是否允许接入：仅保留图片与视频模型，聊天与音频均禁止接入 */
export function isAllowedAgentAiModel(value: unknown, type?: string): boolean {
  const id = canonicalAgentAiModel(value);
  if (!id) return false;
  if (type === "image" || type === "video") return true;
  if (type !== undefined) return false;
  return true;
}
