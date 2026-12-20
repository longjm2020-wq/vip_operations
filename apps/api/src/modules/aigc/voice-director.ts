/**
 * AI 剧情情绪智能配音导演：
 * 通读全片标题、创意简报与各分镜的画面/台词/时长/位置，
 * 为每镜编排贴合剧情起承转合的百炼 TTS 自然语言情绪指令（instruction）、语速（rate）与音高（pitch），
 * 支持大模型导演编排与零延迟确定性启发式降级，彻底告别“千句一调、机械平读”。
 */

export type VoiceEmotionPreset =
  | "auto"
  | "hook_suspense"
  | "poetic_warm"
  | "confident_modern"
  | "viral_energetic"
  | "intimate_story"
  | "grand_cta"
  | "calm_pro";

export interface VoiceEmotionMeta {
  label: string;
  description: string;
  instruction: string;
  rate: number;
  pitch: number;
}

export const voiceEmotionPresetMeta: Record<VoiceEmotionPreset, VoiceEmotionMeta> = {
  auto: {
    label: "随剧情自动起伏（AI 导演）",
    description: "根据全片起承转合自动编排每镜情绪、重音与语速",
    instruction: "",
    rate: 1.0,
    pitch: 1.0,
  },
  hook_suspense: {
    label: "悬念破题",
    description: "前 3 秒抓人，轻起慢入带留白感，尾音微扬引人追看",
    instruction:
      "开场抓人语气，声音略微压低并富有悬念感，关键转折词前稍作气口停顿，尾音轻扬带思考感，不要平读。",
    rate: 0.94,
    pitch: 0.98,
  },
  poetic_warm: {
    label: "温润叙事",
    description: "柔和细腻有画面感，适合非遗工艺、品牌故事与东方美学",
    instruction:
      "用温柔细腻、富有东方诗意与画面感的叙事语气朗读，呼吸自然轻柔，句间有舒缓起伏，像在轻声讲述匠心故事。",
    rate: 0.93,
    pitch: 0.99,
  },
  confident_modern: {
    label: "明快笃定",
    description: "干净利落、自信有质感，适合设计剪裁、卖点升级与专业解读",
    instruction:
      "用明快利落、自信笃定的现代都市口吻表达，吐字清晰有质感，重音落在核心卖点上，节奏紧凑不拖沓。",
    rate: 1.05,
    pitch: 1.02,
  },
  viral_energetic: {
    label: "热情种草",
    description: "高能量轻快上扬，适合抖音爆款开场、福利亮点与快节奏混剪",
    instruction:
      "用热情饱满、轻快有感染力的种草推荐语气，语调上扬明亮，像发现宝藏一样兴奋地分享给好友。",
    rate: 1.12,
    pitch: 1.05,
  },
  intimate_story: {
    label: "松弛共情",
    description: "亲切贴耳、温暖松弛，适合都市日常穿搭与生活场景兑现",
    instruction:
      "用松弛自在、亲切贴近生活的朋友聊天语气朗读，柔和带微微笑意，自然流露出舒适与共情。",
    rate: 0.98,
    pitch: 1.0,
  },
  grand_cta: {
    label: "铿锵收尾",
    description: "大气沉稳有回响，适合品牌 Slogan、排比金句与结尾定格",
    instruction:
      "品牌收尾定格语气，情绪饱满大气、咬字清晰铿锵有力，排比短句层层递进，最后一句略放慢沉稳收束留有余韵。",
    rate: 0.9,
    pitch: 0.96,
  },
  calm_pro: {
    label: "专业干货",
    description: "冷静克制、条理清晰，适合参数对比、面料测评与知识科普",
    instruction:
      "用客观沉稳、专业克制的讲解口吻，节奏均匀清晰，关键词适度强调，避免夸张喊叫。",
    rate: 1.0,
    pitch: 0.99,
  },
};

export interface ShotForVoiceDirector {
  id: string;
  order?: number;
  title?: string;
  caption?: string;
  action?: string;
  camera?: string;
  type?: string;
  durationSec?: number;
}

export interface DirectedVoiceSpec {
  emotionPreset: Exclude<VoiceEmotionPreset, "auto">;
  emotionLabel: string;
  instruction: string;
  rate: number;
  pitch: number;
}

function clamp(value: number, min: number, max: number): number {
  return Number(Math.max(min, Math.min(max, value)).toFixed(2));
}

/** 根据分镜台词字数与目标时长，微调语速以贴合口播节奏 */
function calibrateRateForDuration(
  baseRate: number,
  caption: string,
  durationSec: number,
): number {
  const chars = Array.from(
    String(caption || "").replace(/[\s，。！？；：、“”‘’（）()—…,.!?;:]/gu, ""),
  ).length;
  if (chars < 4 || !Number.isFinite(durationSec) || durationSec < 1.5) {
    return clamp(baseRate, 0.82, 1.25);
  }
  const charsPerSec = chars / durationSec;
  if (charsPerSec > 4.6) {
    return clamp(baseRate + 0.08, 0.85, 1.25);
  }
  if (charsPerSec > 3.8) {
    return clamp(baseRate + 0.04, 0.82, 1.22);
  }
  if (charsPerSec < 1.8) {
    return clamp(baseRate - 0.04, 0.82, 1.18);
  }
  return clamp(baseRate, 0.82, 1.25);
}

/** 识别单个分镜最贴合剧情与文本张力的情绪预设 */
function pickHeuristicPresetForShot(
  shot: ShotForVoiceDirector,
  index: number,
  total: number,
): Exclude<VoiceEmotionPreset, "auto"> {
  const text = `${shot.title || ""} ${shot.caption || ""} ${shot.action || ""}`;
  const isFirst = index === 0;
  const isLast = total > 1 && index === total - 1;

  if (isLast || /收尾|CTA|logo|品牌|传承|口号|广告语|关注|下单/i.test(text)) {
    return "grand_cta";
  }
  if (isFirst || /钩子|破局|开场|悬念|为什么|凭什么|抓人/i.test(text)) {
    return /爆款|必买|炸裂|疯抢|太香|！|!/.test(text)
      ? "viral_energetic"
      : "hook_suspense";
  }
  if (/爆款|种草|秒杀|上新|抢|太显瘦|绝了|惊喜/.test(text)) {
    return "viral_energetic";
  }
  if (/非遗|工艺|江南|烟雨|丝线|绣|染|诗意|匠心|东方|水墨|时光/.test(text)) {
    return "poetic_warm";
  }
  if (/现代|当代|剪裁|升级|利落|工作室|转场|版型|挺括|设计|重构/.test(text)) {
    return "confident_modern";
  }
  if (/日常|生活|午后|茶室|都市|松弛|街头|写字楼|陪伴|共情|行走/.test(text)) {
    return "intimate_story";
  }
  if (/测评|对比|参数|面料成分|干货|实测|解析/.test(text)) {
    return "calm_pro";
  }

  // 无明确关键词时按全片起承转合位置编排情绪弧光
  const ratio = total > 1 ? index / (total - 1) : 0.5;
  if (ratio < 0.25) return "hook_suspense";
  if (ratio < 0.5) return "poetic_warm";
  if (ratio < 0.72) return "confident_modern";
  return "intimate_story";
}

/** 根据标点张力细化单镜自然语言情绪提示词 */
function enrichInstructionWithPunctuation(
  baseInstruction: string,
  caption: string,
): string {
  const hints: string[] = [];
  if (/[？?]/u.test(caption)) hints.push("问句结尾自然上扬制造悬念");
  if (/[！!]/u.test(caption)) hints.push("感叹处加强情感爆发力");
  if (/—|……|\.\.\./u.test(caption)) hints.push("破折号或省略号处留出呼吸停顿");
  if (/[，,、]/u.test(caption)) hints.push("句中按逗号层次轻重错落换气");
  if (!hints.length) return baseInstruction;
  return `${baseInstruction}${hints.join("，")}。`.slice(0, 240);
}

/**
 * 确定性启发式全片情绪弧光编排（零延迟、零额外 Token）：
 * 自动让每镜根据剧情位置、语义关键词、标点与时长密度拥有跌宕起伏的语气变化。
 */
export function buildHeuristicVoiceDirection(
  shots: readonly ShotForVoiceDirector[],
  options?: { customInstruction?: string },
): Record<string, DirectedVoiceSpec> {
  const result: Record<string, DirectedVoiceSpec> = {};
  const total = shots.length;
  const custom = options?.customInstruction?.trim();

  shots.forEach((shot, index) => {
    const preset = pickHeuristicPresetForShot(shot, index, total);
    const meta = voiceEmotionPresetMeta[preset];
    const baseInstr = enrichInstructionWithPunctuation(
      meta.instruction,
      shot.caption || "",
    );
    const mergedInstr = custom
      ? `${custom}；${baseInstr}`.slice(0, 240)
      : baseInstr;
    const rate = calibrateRateForDuration(
      meta.rate,
      shot.caption || "",
      Number(shot.durationSec || 5),
    );
    // 相邻两镜若恰好同预设，微调 pitch/rate 制造自然呼吸推进感
    const prevShot = index > 0 ? shots[index - 1] : undefined;
    const prevSpec = prevShot ? result[prevShot.id] : undefined;
    const sameAsPrev = prevSpec && prevSpec.emotionPreset === preset;
    const finalPitch = clamp(
      sameAsPrev ? meta.pitch + (index % 2 === 0 ? 0.02 : -0.02) : meta.pitch,
      0.92,
      1.1,
    );
    result[shot.id] = {
      emotionPreset: preset,
      emotionLabel: meta.label,
      instruction: mergedInstr,
      rate: sameAsPrev ? clamp(rate + 0.03, 0.82, 1.25) : rate,
      pitch: finalPitch,
    };
  });
  return result;
}

/** 提取并严格校验大模型返回的 JSON 情绪编排 */
function parseLlmVoiceDirectionResponse(
  raw: string,
  fallback: Record<string, DirectedVoiceSpec>,
  shots: readonly ShotForVoiceDirector[],
): Record<string, DirectedVoiceSpec> {
  const jsonMatch = raw.match(/\{[\s\S]*\}/);
  if (!jsonMatch) return fallback;
  let parsed: {
    shots?: Array<{
      id?: unknown;
      emotionPreset?: unknown;
      emotionLabel?: unknown;
      instruction?: unknown;
      rate?: unknown;
      pitch?: unknown;
    }>;
  };
  try {
    parsed = JSON.parse(jsonMatch[0]) as typeof parsed;
  } catch {
    return fallback;
  }
  if (!Array.isArray(parsed.shots) || !parsed.shots.length) return fallback;

  const validPresets = new Set<Exclude<VoiceEmotionPreset, "auto">>([
    "hook_suspense",
    "poetic_warm",
    "confident_modern",
    "viral_energetic",
    "intimate_story",
    "grand_cta",
    "calm_pro",
  ]);
  const merged: Record<string, DirectedVoiceSpec> = { ...fallback };
  const shotMap = new Map(shots.map((s) => [s.id, s]));

  for (const item of parsed.shots) {
    const id = typeof item.id === "string" ? item.id.trim() : "";
    if (!id || !shotMap.has(id)) continue;
    const base = fallback[id];
    const presetRaw =
      typeof item.emotionPreset === "string" ? item.emotionPreset.trim() : "";
    const emotionPreset = validPresets.has(
      presetRaw as Exclude<VoiceEmotionPreset, "auto">,
    )
      ? (presetRaw as Exclude<VoiceEmotionPreset, "auto">)
      : base.emotionPreset;
    const emotionLabel =
      typeof item.emotionLabel === "string" && item.emotionLabel.trim()
        ? item.emotionLabel.trim().slice(0, 12)
        : voiceEmotionPresetMeta[emotionPreset].label;
    const instruction =
      typeof item.instruction === "string" && item.instruction.trim()
        ? item.instruction.trim().slice(0, 240)
        : base.instruction;
    const rawRate = Number(item.rate);
    const rate = Number.isFinite(rawRate)
      ? clamp(rawRate, 0.82, 1.25)
      : base.rate;
    const rawPitch = Number(item.pitch);
    const pitch = Number.isFinite(rawPitch)
      ? clamp(rawPitch, 0.92, 1.1)
      : base.pitch;
    merged[id] = {
      emotionPreset,
      emotionLabel,
      instruction,
      rate,
      pitch,
    };
  }
  return merged;
}

/**
 * 统一入口：为工作流全片或指定分镜编排配音情绪与韵律参数。
 * - 指定固定情绪预设时直接按预设 + 自定义指令 + 时长密度校准生成；
 * - 选择 auto 时优先调用 LLM 导演结合全片起承转合设计情绪弧光，失败无缝降级启发式引擎。
 */
export async function planWorkflowVoiceDirections(params: {
  title?: string;
  creativeBrief?: string;
  shots: readonly ShotForVoiceDirector[];
  targetIndices?: readonly number[];
  emotionPreset?: VoiceEmotionPreset;
  customInstruction?: string;
  rateOverride?: number;
  pitchOverride?: number;
  callLlm?: (systemPrompt: string, userPrompt: string) => Promise<string>;
}): Promise<{
  directions: Record<string, DirectedVoiceSpec>;
  engine: "llm" | "heuristic" | "preset";
}> {
  const {
    title = "",
    creativeBrief = "",
    shots,
    targetIndices,
    emotionPreset = "auto",
    customInstruction,
    rateOverride,
    pitchOverride,
    callLlm,
  } = params;
  const custom = customInstruction?.trim();
  const applyOverrides = (spec: DirectedVoiceSpec): DirectedVoiceSpec => ({
    ...spec,
    rate:
      typeof rateOverride === "number" && Number.isFinite(rateOverride)
        ? clamp(rateOverride, 0.82, 1.25)
        : spec.rate,
    pitch:
      typeof pitchOverride === "number" && Number.isFinite(pitchOverride)
        ? clamp(pitchOverride, 0.92, 1.1)
        : spec.pitch,
  });

  if (emotionPreset !== "auto") {
    const meta = voiceEmotionPresetMeta[emotionPreset];
    const directions: Record<string, DirectedVoiceSpec> = {};
    for (const shot of shots) {
      const baseInstr = enrichInstructionWithPunctuation(
        meta.instruction,
        shot.caption || "",
      );
      directions[shot.id] = applyOverrides({
        emotionPreset,
        emotionLabel: meta.label,
        instruction: custom ? `${custom}；${baseInstr}`.slice(0, 240) : baseInstr,
        rate: calibrateRateForDuration(
          meta.rate,
          shot.caption || "",
          Number(shot.durationSec || 5),
        ),
        pitch: meta.pitch,
      });
    }
    return { directions, engine: "preset" };
  }

  const fallback = buildHeuristicVoiceDirection(shots, {
    customInstruction: custom,
  });
  let directions = fallback;
  let engine: "llm" | "heuristic" = "heuristic";

  if (callLlm && shots.length > 0) {
    try {
      const systemPrompt = [
        "你是顶级品牌广告与短视频配音导演，擅长让 AI 克隆音色演绎出有起伏、有呼吸、有电影感的情绪弧光。",
        "请通读全片标题与所有分镜剧情，为每一镜设计情绪起伏与朗读指令，避免所有镜头同一种语调。",
        "可用 emotionPreset 枚举：hook_suspense, poetic_warm, confident_modern, viral_energetic, intimate_story, grand_cta, calm_pro。",
        "约束：emotionLabel 为 2~6 个汉字（如 悬念破题、温润铺陈、明快笃定、松弛共情、铿锵收尾）；",
        "instruction 为 30~90 字自然语言中文导演指令（描述语气、重音、停顿、情绪推进）；",
        "rate 语速范围 [0.85, 1.22]；pitch 音高范围 [0.94, 1.08]。",
        "仅输出合法 JSON：{\"shots\":[{\"id\":\"shot-1\",\"emotionPreset\":\"hook_suspense\",\"emotionLabel\":\"悬念破题\",\"instruction\":\"...\",\"rate\":0.94,\"pitch\":0.98}]}",
      ].join("\n");
      const userPrompt = JSON.stringify({
        title,
        creativeBrief,
        userPreference: custom || "",
        targetShotIds: targetIndices?.length
          ? targetIndices.map((idx) => shots[idx]?.id).filter(Boolean)
          : shots.map((s) => s.id),
        shots: shots.map((s, idx) => ({
          order: idx + 1,
          id: s.id,
          title: s.title || "",
          durationSec: s.durationSec || 5,
          camera: s.camera || "",
          action: s.action || "",
          caption: s.caption || "",
        })),
      });
      const raw = await callLlm(systemPrompt, userPrompt);
      directions = parseLlmVoiceDirectionResponse(raw, fallback, shots);
      engine = "llm";
    } catch {
      directions = fallback;
      engine = "heuristic";
    }
  }

  for (const id of Object.keys(directions)) {
    directions[id] = applyOverrides(directions[id]);
  }
  return { directions, engine };
}
