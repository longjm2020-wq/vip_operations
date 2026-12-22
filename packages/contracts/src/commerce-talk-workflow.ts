import { z } from "zod";
import { maxEmployees } from "./assistant-employees.js";

/** 服装口播工作流运行模式：全自动 / 人工介入修改 */
export const workflowRunModes = ["auto", "assisted"] as const;
export type WorkflowRunMode = (typeof workflowRunModes)[number];

/** 服装口播工作流阶段状态机 */
export const workflowStages = [
  "draft",
  "importing",
  "deconstructing",
  "review_deconstruct",
  "scripting",
  "review_script",
  "storyboarding",
  "review_storyboard",
  "previs",
  "producing",
  "review_clips",
  "rendering",
  "completed",
  "failed",
  "uncertain",
] as const;
export type WorkflowStage = (typeof workflowStages)[number];

/** 后台轮询需要自动推进的活动阶段 */
export const workflowActiveStages: readonly WorkflowStage[] = [
  "importing",
  "deconstructing",
  "scripting",
  "storyboarding",
  "producing",
  "rendering",
];

/** 人工介入等待审核的阶段 */
export const workflowReviewStages: readonly WorkflowStage[] = [
  "review_deconstruct",
  "review_script",
  "review_storyboard",
  "previs",
  "review_clips",
];

/** 分镜类型 */
export const workflowShotTypes = [
  "talking_head", // 数字人口播对口型
  "previs_video", // CozyClay 三维预演 + 多模态参考生视频
  "broll_video", // AI 视频生成（穿搭展示/空镜/动作）
  "product_insert", // 商品实拍特写（图文动效）
] as const;
export type WorkflowShotType = (typeof workflowShotTypes)[number];

/** 数字人出镜视角与站位（打破固定正面口播局限，支持三视图多角度出镜） */
export const workflowCharacterAngles = [
  "auto",
  "front_closeup",
  "front_medium",
  "side_profile",
  "back_turn",
  "walking_full",
  "over_shoulder",
] as const;
export type WorkflowCharacterAngle = (typeof workflowCharacterAngles)[number];

/** 数字人角色库单条定义（面部 + 正面/背面/侧面三视图 + 克隆音色） */
export const digitalHumanCharacterSchema = z
  .object({
    id: z.string().uuid(),
    name: z.string().trim().min(1).max(60),
    persona: z.string().trim().max(400).default(""),
    faceAssetId: z.string().uuid().optional(),
    frontAssetId: z.string().uuid().optional(),
    backAssetId: z.string().uuid().optional(),
    sideAssetId: z.string().uuid().optional(),
    faceUrl: z.string().max(500).optional(),
    frontUrl: z.string().max(500).optional(),
    backUrl: z.string().max(500).optional(),
    sideUrl: z.string().max(500).optional(),
    voiceId: z.string().trim().max(180).default(""),
    voiceName: z.string().trim().max(120).default(""),
    voiceProvider: z.string().trim().max(40).default(""),
    voiceModel: z.string().trim().max(80).default(""),
    authorized: z.boolean().default(false),
    employeeIds: z.array(z.string().uuid()).max(maxEmployees).default([]),
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .strict();
export type DigitalHumanCharacter = z.infer<typeof digitalHumanCharacterSchema>;

/** 创建/更新数字人角色请求体 */
export const upsertDigitalHumanCharacterSchema = z
  .object({
    name: z.string().trim().min(1).max(60),
    persona: z.string().trim().max(400).default(""),
    voiceId: z.string().trim().max(180).default(""),
    voiceName: z.string().trim().max(120).default(""),
    voiceProvider: z.string().trim().max(40).default(""),
    voiceModel: z.string().trim().max(80).default(""),
    authorized: z.boolean().default(true),
    employeeIds: z.array(z.string().uuid()).max(maxEmployees).optional(),
  })
  .strict();
export type UpsertDigitalHumanCharacterInput = z.infer<
  typeof upsertDigitalHumanCharacterSchema
>;

/** 账号级可复用创作素材库类型（服饰 / 道具 / 场景，可像知识库一样授权给 AI 员工引用） */
export const creativeAssetKinds = ["garment", "prop", "scene"] as const;
export type CreativeAssetKind = (typeof creativeAssetKinds)[number];

export const creativeAssetSchema = z
  .object({
    id: z.string().uuid(),
    kind: z.enum(creativeAssetKinds),
    name: z.string().trim().min(1).max(80),
    description: z.string().trim().max(600).default(""),
    tags: z.array(z.string().trim().min(1).max(24)).max(8).default([]),
    imageAssetId: z.string().uuid().optional(),
    imageUrl: z.string().max(500).optional(),
    employeeIds: z.array(z.string().uuid()).max(maxEmployees).default([]),
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .strict();
export type CreativeAsset = z.infer<typeof creativeAssetSchema>;

export const upsertCreativeAssetSchema = z
  .object({
    kind: z.enum(creativeAssetKinds),
    name: z.string().trim().min(1).max(80),
    description: z.string().trim().max(600).default(""),
    tags: z.array(z.string().trim().min(1).max(24)).max(8).default([]),
    employeeIds: z.array(z.string().uuid()).max(maxEmployees).optional(),
  })
  .strict();
export type UpsertCreativeAssetInput = z.infer<typeof upsertCreativeAssetSchema>;

/** AI 剧情情绪配音导演预设 */
export const workflowVoiceEmotionPresets = [
  "auto",
  "hook_suspense",
  "poetic_warm",
  "confident_modern",
  "viral_energetic",
  "intimate_story",
  "grand_cta",
  "calm_pro",
] as const;
export type WorkflowVoiceEmotionPreset =
  (typeof workflowVoiceEmotionPresets)[number];

/** 商业视频精修 / 精剪预设 */
export const workflowPolishPresets = [
  "standard",
  "commercial_luxury",
  "douyin_fast",
  "local_gpu_flagship",
] as const;
export type WorkflowPolishPreset = (typeof workflowPolishPresets)[number];

/** 商业电影级调色曲线 */
export const workflowPolishColorGrades = [
  "keep",
  "cinema_oriental",
  "luxury_clean",
  "douyin_vivid",
  "film_kodak",
] as const;
export type WorkflowPolishColorGrade = (typeof workflowPolishColorGrades)[number];

/** 工作流商业级视频精修 / 精剪参数（同步驱动云端 FFmpeg 与本机 GPU 精修引擎） */
export const workflowPolishConfigSchema = z
  .object({
    enabled: z.boolean().default(false),
    preset: z.enum(workflowPolishPresets).default("commercial_luxury"),
    trimSilence: z.boolean().default(true),
    audioMastering: z.boolean().default(true),
    visualPolish: z.boolean().default(true),
    colorGrade: z.enum(workflowPolishColorGrades).default("keep"),
    smoothFps: z.union([z.literal(30), z.literal(60)]).default(30),
    preferLocalGpu: z.boolean().default(false),
  })
  .strict();
export type WorkflowPolishConfig = z.infer<typeof workflowPolishConfigSchema>;

/** 镜头转场预设（对应 FFmpeg xfade 与 AE 转场关键帧） */
export const workflowTransitions = [
  "none",
  "fade",
  "wipeleft",
  "wiperight",
  "slideleft",
  "slideright",
  "circleopen",
  "zoomin",
  "dissolve",
  "fadeblack",
] as const;
export type WorkflowTransition = (typeof workflowTransitions)[number];

/** 画面色彩滤镜预设 */
export const workflowFilters = [
  "none",
  "warm_fashion",
  "cool_editorial",
  "vintage_film",
  "high_contrast",
  "soft_beauty",
  "bw_cinema",
] as const;
export type WorkflowFilter = (typeof workflowFilters)[number];

/** 画面特效预设 */
export const workflowEffects = [
  "none",
  "vignette",
  "flash_in",
  "rgb_shake",
  "sharpen_pop",
  "film_grain",
  "glow_soft",
] as const;
export type WorkflowEffect = (typeof workflowEffects)[number];

/** 运镜与关键帧动画预设 */
export const workflowMotions = [
  "none",
  "zoom_in",
  "zoom_out",
  "pan_left",
  "pan_right",
  "pop_in",
] as const;
export type WorkflowMotion = (typeof workflowMotions)[number];

/** 动态字幕样式预设（ASS 关键帧动效） */
export const workflowSubtitleStyles = [
  "classic",
  "hormozi_pop",
  "karaoke_glow",
  "minimal_bar",
  "neon_pink",
] as const;
export type WorkflowSubtitleStyle = (typeof workflowSubtitleStyles)[number];

/** 单个字幕分句时间片（按时间顺序逐句输出） */
export const workflowSubtitleCueSchema = z
  .object({
    id: z.string().min(1).max(64),
    text: z.string().trim().min(1).max(60),
    startSec: z.number().min(0).max(300),
    endSec: z.number().min(0).max(300),
  })
  .strict();
export type WorkflowSubtitleCue = z.infer<typeof workflowSubtitleCueSchema>;

/** 单个分镜的后期剪辑与 AE 动效配置 */
export const workflowShotPostEditSchema = z
  .object({
    transition: z.enum(workflowTransitions).default("none"),
    transitionDurationSec: z.number().min(0.2).max(1.5).default(0.4),
    filter: z.enum(workflowFilters).default("none"),
    effect: z.enum(workflowEffects).default("none"),
    motion: z.enum(workflowMotions).default("none"),
    subtitleStyle: z.enum(workflowSubtitleStyles).default("classic"),
    titleOverlay: z.string().trim().max(24).default(""),
    subtitlePosX: z.number().min(0.05).max(0.95).optional(),
    subtitlePosY: z.number().min(0.08).max(0.94).optional(),
    subtitleMaxChars: z.number().int().min(6).max(20).optional(),
  })
  .strict();
export type WorkflowShotPostEdit = z.infer<typeof workflowShotPostEditSchema>;

/**
 * 将较长分镜台词按中英文标点与最大字数均匀切分为按时间顺序排列的短句字幕，
 * 避免整段全部输出及末尾出现孤字，并单调连续分配 [startOffsetSec, startOffsetSec + durationSec]。
 */
export function splitShotCaptionIntoCues(
  caption: string,
  durationSec: number,
  maxChars = 12,
  startOffsetSec = 0,
): WorkflowSubtitleCue[] {
  const safeDuration = Number.isFinite(durationSec) ? durationSec : 0;
  const safeStart = Math.max(0, Number.isFinite(startOffsetSec) ? startOffsetSec : 0);
  const cleaned = String(caption || "")
    .replace(/[\p{Cc}\p{Cf}]/gu, " ")
    .replace(/\r?\n/g, "，")
    .replace(/\s+/gu, " ")
    .trim();
  if (!cleaned || safeDuration <= 0.05) return [];

  const limit = Math.max(6, Math.min(20, Math.floor(maxChars || 12)));
  const rawParts = cleaned
    .split(/(?<=[，。！？；、：,!?])/u)
    .map((part) => part.replace(/[，、；：,;:。]+$/u, "").trim())
    .filter((part) => part.length > 0 && !/^[，。！？；、：,!?\s]+$/u.test(part));

  const balancedSplit = (text: string): string[] => {
    const chars = Array.from(text);
    if (chars.length <= limit) return [text];
    const chunksCount = Math.ceil(chars.length / limit);
    const baseSize = Math.floor(chars.length / chunksCount);
    const remainder = chars.length % chunksCount;
    const result: string[] = [];
    let pos = 0;
    for (let i = 0; i < chunksCount; i++) {
      const size = baseSize + (i < remainder ? 1 : 0);
      const piece = chars.slice(pos, pos + size).join("").trim();
      if (piece) result.push(piece);
      pos += size;
    }
    return result;
  };

  const splitPieces: string[] = [];
  for (const part of rawParts) {
    splitPieces.push(...balancedSplit(part));
  }
  const merged: string[] = [];
  const mergeMax = Math.min(limit, 9);
  for (const piece of splitPieces) {
    const prev = merged.at(-1);
    const prevLen = prev ? Array.from(prev).length : 0;
    const pieceLen = Array.from(piece).length;
    if (prev && prevLen <= 3 && prevLen + pieceLen <= mergeMax) {
      merged[merged.length - 1] = `${prev}${piece}`;
    } else {
      merged.push(piece);
    }
  }
  if (!merged.length) return [];

  const weights = merged.map((text) => Math.max(2, Array.from(text).length));
  const totalWeight = weights.reduce((sum, w) => sum + w, 0);
  const endTotal = Number((safeStart + safeDuration).toFixed(3));
  let cursor = safeStart;

  return merged.map((text, idx) => {
    const isLast = idx === merged.length - 1;
    const cueStart = Number(cursor.toFixed(3));
    const cueEnd = isLast
      ? endTotal
      : Number(Math.min(endTotal, cursor + (safeDuration * weights[idx]) / totalWeight).toFixed(3));
    cursor = cueEnd;
    return {
      id: `cue-${idx + 1}`,
      text,
      startSec: cueStart,
      endSec: Math.max(cueStart, cueEnd),
    };
  });
}

/** AI 代码自动化智能剪辑请求体 */
export const aiEditWorkflowInputSchema = z
  .object({
    instruction: z.string().trim().max(1000).default(""),
    preset: z
      .enum(["douyin_viral", "editorial_cool", "vintage_fashion", "clean_talk", "custom"])
      .default("douyin_viral"),
    knowledgeEnabled: z.boolean().default(true),
    knowledgeNoteIds: z.array(z.string().uuid()).max(12).default([]),
  })
  .strict();
export type AiEditWorkflowInput = z.infer<typeof aiEditWorkflowInputSchema>;

/** 参考视频来源平台 */
export const workflowSourcePlatforms = [
  "douyin",
  "xhs",
  "url",
  "upload",
  "manual",
] as const;
export type WorkflowSourcePlatform = (typeof workflowSourcePlatforms)[number];

/** 预设强脚本/拆解模型推荐项（优先 Runware 与算力中转站） */
export const recommendedScriptModels = [
  {
    id: "runware|google:gemini@4-carbon",
    provider: "runware" as const,
    model: "google:gemini@4-carbon",
    label: "Gemini 4 Carbon（Runware 默认）",
    description: "全面均衡的多模态理解与口播脚本拆解生成",
  },
  {
    id: "runware|google:gemini@4-neon",
    provider: "runware" as const,
    model: "google:gemini@4-neon",
    label: "Gemini 4 Neon（Runware）",
    description: "强多模态视觉理解与爆款结构逆向拆解、分镜脚本生成",
  },
  {
    id: "runware|openai:gpt@6.2-astra",
    provider: "runware" as const,
    model: "openai:gpt@6.2-astra",
    label: "GPT-6.2 Astra（Runware）",
    description: "高一致性中文带货口播文案、强结构化 JSON 输出",
  },
  {
    id: "runware|openai:gpt@6.2-sol",
    provider: "runware" as const,
    model: "openai:gpt@6.2-sol",
    label: "GPT-6.2 Sol（Runware）",
    description: "稳定快速的通用口播脚本模型",
  },
] as const;

/** Magi-2 视频模型动态接入定义（支持 AgentAI / fal / 中转站动态发现） */
export const magi2VideoModelSpec = {
  id: "magi-2",
  label: "Magi-2",
  providerCandidates: ["agentai", "fal", "relay"] as const,
  modelSlugs: ["magi-2", "sand-ai/magi-2", "fal-ai/magi-2"] as const,
  durations: [4, 5, 6, 8, 10, 12, 15] as const,
  resolutions: ["720p", "1080p"] as const,
  aspects: ["9:16", "16:9", "1:1", "3:4", "4:3"] as const,
  maxImages: 4,
  note: "通过已接入的 AgentAI / fal / 中转站目录动态调用；支持高连贯服装动态与口播切镜。",
} as const;

/** 单个资产引用（角色/道具/场景图片或预演文件） */
export const workflowAssetItemSchema = z
  .object({
    id: z.string().min(1).max(120),
    name: z.string().trim().min(1).max(80),
    assetId: z.string().min(1).max(120),
    url: z.string().max(500).optional(),
    role: z.string().trim().max(40).optional(),
    note: z.string().trim().max(240).optional(),
  })
  .strict();
export type WorkflowAssetItem = z.infer<typeof workflowAssetItemSchema>;

/** 逆向拆解结构化结果 */
export const workflowDeconstructSchema = z
  .object({
    summary: z.string().trim().max(1200).default(""),
    hook: z.string().trim().max(400).default(""),
    pacing: z.string().trim().max(400).default(""),
    sellingPoints: z.array(z.string().trim().max(200)).max(12).default([]),
    targetAudience: z.string().trim().max(240).default(""),
    estimatedDurationSec: z.number().positive().max(300).optional(),
    referenceShots: z
      .array(
        z
          .object({
            index: z.number().int().positive(),
            timeRange: z.string().trim().max(40).default(""),
            shotType: z.string().trim().max(40).default(""),
            camera: z.string().trim().max(300).default(""),
            action: z.string().trim().max(400).default(""),
            transcript: z.string().trim().max(400).default(""),
            visualHook: z.string().trim().max(300).default(""),
          })
          .strict(),
      )
      .max(24)
      .default([]),
  })
  .strict();
export type WorkflowDeconstructData = z.infer<typeof workflowDeconstructSchema>;

/** 创作资产配置（数字人形象、角色、产品、道具、场景、拍摄需求） */
export const workflowAspectRatios = ["9:16", "16:9", "3:4", "4:3", "1:1"] as const;
export type WorkflowAspectRatio = (typeof workflowAspectRatios)[number];

/** 参考视频源探测出的物理分辨率、画幅比例与真实时长 */
export const workflowSourceVideoMetaSchema = z
  .object({
    width: z.number().int().positive().optional(),
    height: z.number().int().positive().optional(),
    aspectRatio: z.enum(workflowAspectRatios).optional(),
    durationSec: z.number().positive().max(3600).optional(),
  })
  .strict();
export type WorkflowSourceVideoMeta = z.infer<typeof workflowSourceVideoMetaSchema>;

export const workflowAssetsConfigSchema = z
  .object({
    presenterId: z.string().uuid().optional(),
    characterLibraryIds: z.array(z.string().uuid()).max(6).default([]),
    productId: z.string().regex(/^\d+$/).optional(),
    productStyleNo: z.string().trim().max(80).optional(),
    productImageIds: z.array(z.string().min(1).max(100)).max(8).default([]),
    characters: z.array(workflowAssetItemSchema).max(8).default([]),
    props: z.array(workflowAssetItemSchema).max(12).default([]),
    scenes: z.array(workflowAssetItemSchema).max(8).default([]),
    garments: z.array(workflowAssetItemSchema).max(12).default([]),
    sceneKeywords: z.array(z.string().trim().max(80)).max(12).default([]),
    propKeywords: z.array(z.string().trim().max(80)).max(16).default([]),
    garmentKeywords: z.array(z.string().trim().max(80)).max(16).default([]),
    sceneMode: z.enum(["reference", "smart", "custom"]).default("smart"),
    creativeBrief: z.string().trim().max(2000).default(""),
    aspectRatio: z.enum(workflowAspectRatios).default("9:16"),
    targetDurationSec: z.number().int().min(3).max(300).default(20),
    renderQuality: z.enum(["1080p", "720p"]).optional(),
    aspectRatioCustom: z.boolean().optional(),
    targetDurationCustom: z.boolean().optional(),
    sourceVideoMeta: workflowSourceVideoMetaSchema.optional(),
    pauseBeforePrevis: z.boolean().default(true),
    postEditDefaults: workflowShotPostEditSchema.partial().optional(),
    polishConfig: workflowPolishConfigSchema.optional(),
    knowledgeEnabled: z.boolean().default(true),
    knowledgeNoteIds: z.array(z.string().uuid()).max(12).default([]),
    knowledgeLastHits: z
      .array(
        z
          .object({
            noteId: z.string().min(1).max(80),
            title: z.string().trim().min(1).max(180),
            category: z.string().trim().max(40).default(""),
            heading: z.string().trim().max(160).default(""),
            pinned: z.boolean().default(false),
            confidential: z.boolean().default(false),
          })
          .strict(),
      )
      .max(8)
      .optional(),
  })
  .strict();
export type WorkflowAssetsConfig = z.infer<typeof workflowAssetsConfigSchema>;

const workflowAspectTargets: ReadonlyArray<{
  key: WorkflowAspectRatio;
  ratio: number;
}> = [
  { key: "9:16", ratio: 9 / 16 },
  { key: "16:9", ratio: 16 / 9 },
  { key: "3:4", ratio: 3 / 4 },
  { key: "4:3", ratio: 4 / 3 },
  { key: "1:1", ratio: 1 },
];

/** 根据物理宽高推断最接近的标准工作流画幅比例 */
export function inferWorkflowAspectRatio(
  width?: number,
  height?: number,
): WorkflowAspectRatio | undefined {
  if (
    typeof width !== "number" ||
    typeof height !== "number" ||
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    width <= 0 ||
    height <= 0
  ) {
    return undefined;
  }
  const actual = width / height;
  let best = workflowAspectTargets[0];
  let bestDiff = Infinity;
  for (const target of workflowAspectTargets) {
    const diff = Math.abs(Math.log(actual / target.ratio));
    if (diff < bestDiff) {
      best = target;
      bestDiff = diff;
    }
  }
  return best.key;
}

/** 将真实视频时长归一化为契约允许的目标秒数（3-300 秒） */
export function normalizeWorkflowDurationSec(durationSec?: number): number | undefined {
  if (typeof durationSec !== "number" || !Number.isFinite(durationSec) || durationSec <= 0) {
    return undefined;
  }
  return Math.max(3, Math.min(300, Math.round(durationSec)));
}

/** 将视频源元数据应用至工作流配置：未自定义时优先覆盖默认画幅比例与目标时长 */
export function applySourceVideoMetaToAssetsConfig(
  assetsConfig: Partial<WorkflowAssetsConfig>,
  rawMeta: {
    width?: number;
    height?: number;
    durationSec?: number;
    aspectRatio?: WorkflowAspectRatio;
  },
): Partial<WorkflowAssetsConfig> {
  const validWidth =
    typeof rawMeta.width === "number" && Number.isFinite(rawMeta.width) && rawMeta.width > 0
      ? Math.round(rawMeta.width)
      : undefined;
  const validHeight =
    typeof rawMeta.height === "number" && Number.isFinite(rawMeta.height) && rawMeta.height > 0
      ? Math.round(rawMeta.height)
      : undefined;
  const aspectRatio =
    rawMeta.aspectRatio ?? inferWorkflowAspectRatio(validWidth, validHeight);
  const validDurationSec =
    typeof rawMeta.durationSec === "number" &&
    Number.isFinite(rawMeta.durationSec) &&
    rawMeta.durationSec > 0 &&
    rawMeta.durationSec <= 3600
      ? Number(rawMeta.durationSec.toFixed(2))
      : undefined;

  if (!validWidth && !validHeight && !aspectRatio && !validDurationSec) {
    return assetsConfig;
  }

  const nextSourceMeta: WorkflowSourceVideoMeta = {
    ...(assetsConfig.sourceVideoMeta || {}),
    ...(validWidth ? { width: validWidth } : {}),
    ...(validHeight ? { height: validHeight } : {}),
    ...(aspectRatio ? { aspectRatio } : {}),
    ...(validDurationSec ? { durationSec: validDurationSec } : {}),
  };

  const next: Partial<WorkflowAssetsConfig> = {
    ...assetsConfig,
    sourceVideoMeta: nextSourceMeta,
  };

  if (aspectRatio && assetsConfig.aspectRatioCustom !== true) {
    next.aspectRatio = aspectRatio;
    next.aspectRatioCustom = false;
  }
  const normalizedDuration = normalizeWorkflowDurationSec(validDurationSec);
  if (normalizedDuration !== undefined && assetsConfig.targetDurationCustom !== true) {
    next.targetDurationSec = normalizedDuration;
    next.targetDurationCustom = false;
  }
  return next;
}

/** 各环节独立执行模型配置 */
export const workflowModelConfigSchema = z
  .object({
    /** 爆款逆向拆解模型，格式 provider|modelId */
    deconstructModel: z.string().trim().max(200).optional(),
    /** 分镜脚本重构模型，格式 provider|modelId */
    scriptModel: z.string().trim().max(200).optional(),
    /** 分镜图生成模型 ID */
    storyboardImageModel: z.string().trim().max(120).optional(),
    /** 克隆音频模型（百炼或 AgentAI，覆盖或指示音色偏好） */
    voiceModel: z.string().trim().max(120).optional(),
    /** 对口型模型 ID（默认 fal-minimax-h3-max-lip-sync） */
    lipSyncModel: z.string().trim().max(120).optional(),
    /** 默认视频生成模型，格式 provider|modelId（如 bailian|minimax-h3、agentai|seedance-2-5、agentai|magi-2） */
    videoModel: z.string().trim().max(160).optional(),
    /** 视频画质 */
    videoResolution: z.string().trim().max(32).optional(),
  })
  .strict();
export type WorkflowModelConfig = z.infer<typeof workflowModelConfigSchema>;

/** 单个分镜定义（含脚本、分镜图、CozyClay 预演绑定、配音与成片片段） */
export const workflowShotSchema = z
  .object({
    id: z.string().regex(/^[\w-]{1,64}$/),
    order: z.number().int().min(1).max(60),
    title: z.string().trim().max(80).default(""),
    type: z.enum(workflowShotTypes).default("talking_head"),
    caption: z.string().trim().max(180).default(""),
    camera: z.string().trim().max(600).default(""),
    action: z.string().trim().max(800).default(""),
    props: z.string().trim().max(300).default(""),
    scene: z.string().trim().max(400).default(""),
    characterNames: z.array(z.string().trim().max(60)).max(6).default([]),
    characterId: z.string().uuid().optional(),
    characterAngle: z.enum(workflowCharacterAngles).optional(),
    productImageId: z.string().max(100).optional(),
    durationSec: z.number().min(2).max(30).default(5),
    storyboardPrompt: z.string().trim().max(2000).default(""),
    storyboardAssetId: z.string().max(120).optional(),
    cozyclayShotId: z.string().max(120).optional(),
    greyboxAssetId: z.string().max(120).optional(),
    referenceVideoAssetId: z.string().max(120).optional(),
    referenceVideoLabel: z.string().trim().max(120).optional(),
    useGreyboxAsVideoRef: z.boolean().optional(),
    firstFrameAssetId: z.string().max(120).optional(),
    lastFrameAssetId: z.string().max(120).optional(),
    audioAssetId: z.string().max(120).optional(),
    audioMuted: z.boolean().optional(),
    audioLabel: z.string().trim().max(120).optional(),
    audioSource: z
      .enum(["detached", "library_voice", "library_asset", "upload"])
      .optional(),
    audioVoiceId: z.string().trim().max(180).optional(),
    audioEmotion: z.enum(workflowVoiceEmotionPresets).optional(),
    audioEmotionLabel: z.string().trim().max(32).optional(),
    audioInstruction: z.string().trim().max(260).optional(),
    audioRate: z.number().min(0.75).max(1.35).optional(),
    audioPitch: z.number().min(0.85).max(1.18).optional(),
    useAudioAsVideoRef: z.boolean().optional(),
    subtitleCues: z.array(workflowSubtitleCueSchema).max(30).optional(),
    clipAssetId: z.string().max(120).optional(),
    operationId: z.string().max(200).optional(),
    videoModelOverride: z.string().trim().max(160).optional(),
    postEdit: workflowShotPostEditSchema.optional(),
    status: z
      .enum([
        "pending",
        "storyboarding",
        "ready",
        "producing",
        "completed",
        "failed",
      ])
      .default("pending"),
    error: z.string().max(300).optional(),
  })
  .strict();
export type WorkflowShot = z.infer<typeof workflowShotSchema>;

/** CozyClay 预演状态 */
export const workflowCozyClayStateSchema = z
  .object({
    exportedAt: z.string().optional(),
    importedProjectAssetId: z.string().max(120).optional(),
    importedProjectName: z.string().max(120).optional(),
    importedShots: z
      .array(
        z.object({
          id: z.string(),
          name: z.string(),
          sceneName: z.string(),
          startFrame: z.number().int(),
          endFrame: z.number().int(),
          characters: z.array(z.object({ id: z.string(), name: z.string() })),
        }),
      )
      .max(100)
      .default([]),
    skipped: z.boolean().default(false),
    authorized: z.boolean().default(false),
    depthJob: z
      .object({
        status: z.enum(["running", "completed", "failed"]),
        targetShotIds: z.array(z.string().max(64)).max(24).default([]),
        completedCount: z.number().int().min(0).default(0),
        totalCount: z.number().int().min(0).default(0),
        message: z.string().max(300).optional(),
        updatedAt: z.string().max(60),
      })
      .strict()
      .optional(),
  })
  .strict();
export type WorkflowCozyClayState = z.infer<typeof workflowCozyClayStateSchema>;

/** 创建工作流请求体 */
export const createWorkflowInputSchema = z
  .object({
    title: z.string().trim().min(1).max(120).optional(),
    runMode: z.enum(workflowRunModes).default("assisted"),
    sourcePlatform: z.enum(workflowSourcePlatforms).default("manual"),
    sourceUrl: z.string().trim().max(4096).optional(),
    sourceMeta: z
      .object({
        title: z.string().trim().max(200).optional(),
        author: z.string().trim().max(100).optional(),
        coverUrl: z.string().trim().max(2048).optional(),
        fallbackVideoUrl: z.string().trim().max(4096).optional(),
        description: z.string().trim().max(2000).optional(),
        fromExtension: z.boolean().optional(),
      })
      .optional(),
    assetsConfig: workflowAssetsConfigSchema.partial().optional(),
    modelConfig: workflowModelConfigSchema.partial().optional(),
    maxSpeechCny: z.number().positive().multipleOf(0.01).max(50).optional(),
    autoStart: z.boolean().default(false),
  })
  .strict();

/** 更新工作流（人工介入修改）请求体 */
export const updateWorkflowInputSchema = z
  .object({
    title: z.string().trim().min(1).max(120).optional(),
    runMode: z.enum(workflowRunModes).optional(),
    deconstructData: workflowDeconstructSchema.optional(),
    assetsConfig: workflowAssetsConfigSchema.partial().optional(),
    modelConfig: workflowModelConfigSchema.partial().optional(),
    shots: z.array(workflowShotSchema).max(24).optional(),
    cozyclayState: workflowCozyClayStateSchema.partial().optional(),
    maxSpeechCny: z
      .number()
      .positive()
      .multipleOf(0.01)
      .max(50)
      .nullable()
      .optional(),
  })
  .strict();

/** 推进工作流请求体 */
export const advanceWorkflowInputSchema = z
  .object({
    action: z.enum([
      "deconstruct",
      "script",
      "storyboard",
      "skip_previs",
      "produce",
      "render",
      "auto_finish",
    ]),
  })
  .strict();

/** 智能导入 / AI 对话 / 爆款链接 / 剧本建项模式 */
export const smartCreateModes = [
  "auto",
  "chat",
  "viral_link",
  "script",
] as const;
export type SmartCreateMode = (typeof smartCreateModes)[number];

/** AI 智能意图识别建项请求体 */
export const smartCreateWorkflowInputSchema = z
  .object({
    mode: z.enum(smartCreateModes).default("auto"),
    prompt: z.string().trim().max(12000).default(""),
    messages: z
      .array(
        z
          .object({
            role: z.enum(["user", "assistant"]),
            content: z.string().trim().min(1).max(4000),
          })
          .strict(),
      )
      .max(16)
      .default([]),
    scriptFileName: z.string().trim().max(160).optional(),
    scriptContent: z.string().trim().max(20000).optional(),
    attachmentNames: z.array(z.string().trim().max(160)).max(10).default([]),
    orchestratorModel: z.string().trim().max(200).optional(),
    modelConfig: workflowModelConfigSchema.partial().optional(),
    previewOnly: z.boolean().default(false),
    knowledgeEnabled: z.boolean().default(true),
    knowledgeNoteIds: z.array(z.string().uuid()).max(12).default([]),
  })
  .strict();
export type SmartCreateWorkflowInput = z.infer<
  typeof smartCreateWorkflowInputSchema
>;
