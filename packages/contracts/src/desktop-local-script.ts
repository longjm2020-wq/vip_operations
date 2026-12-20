import { z } from "zod";

export const localScriptKinds = [
  "retouch_batch",
  "video_edit_batch",
  "silent_data_batch",
] as const;
export type LocalScriptKind = (typeof localScriptKinds)[number];

export const silentDataOperations = [
  "folder_inventory",
  "table_clean_merge",
  "batch_rename",
  "doc_extract_merge",
] as const;
export type SilentDataOperation = (typeof silentDataOperations)[number];

export const localScriptJobStatuses = [
  "QUEUED",
  "PREPARING_ENV",
  "RUNNING",
  "UPLOADING_PREVIEWS",
  "DONE",
  "FAILED",
  "CANCELED",
] as const;
export type LocalScriptJobStatus = (typeof localScriptJobStatuses)[number];

export const localScriptStatusLabels: Record<LocalScriptJobStatus, string> = {
  QUEUED: "等待本机领取",
  PREPARING_ENV: "自动配置本机环境",
  RUNNING: "本机脚本执行中",
  UPLOADING_PREVIEWS: "回传压缩预览图",
  DONE: "本机已完成",
  FAILED: "本机执行失败",
  CANCELED: "已停止",
};

const forbiddenRootNames = new Set([
  "windows",
  "program files",
  "program files (x86)",
  "programdata",
  "system volume information",
  "$recycle.bin",
]);

/** 校验 Windows 普通本地磁盘绝对路径，拒绝 UNC 网络路径、路径穿越与系统敏感目录 */
export function isValidLocalWindowsDir(raw: string): boolean {
  if (typeof raw !== "string") return false;
  const trimmed = raw.trim().replace(/^["']|["']$/g, "");
  if (trimmed.length < 3 || trimmed.length > 240) return false;
  if (trimmed.startsWith("\\\\")) return false;
  if (!/^[A-Za-z]:\\/.test(trimmed)) return false;
  const rest = trimmed.slice(3);
  if (/[<>:"|?*\x00-\x1f]/.test(rest)) return false;
  const segments = rest.split("\\").filter(Boolean);
  if (!segments.length) return false;
  if (segments.some((seg) => seg === "." || seg === "..")) return false;
  if (forbiddenRootNames.has(segments[0].toLowerCase())) return false;
  return true;
}

export const localWindowsDirSchema = z
  .string()
  .trim()
  .transform((value) => value.replace(/^["']|["']$/g, "").replace(/\\+$/, ""))
  .refine(
    (value) => isValidLocalWindowsDir(value),
    "请提供有效的本机文件夹路径（例如 D:\\Desktop\\修图测试），不支持网络共享或系统敏感目录",
  );

export const safeSubdirNameSchema = z
  .string()
  .trim()
  .max(80)
  .refine(
    (val) =>
      val === "" ||
      (!/[\\/:*?"<>|\x00-\x1f]/.test(val) &&
        val !== "." &&
        val !== ".." &&
        !val.includes("..")),
    "输出子目录名包含非法字符",
  );

export const localPythonEnvSchema = z
  .object({
    ready: z.boolean(),
    status: z
      .enum(["uninitialized", "installing", "ready", "error"])
      .optional(),
    pythonVersion: z.string().trim().max(40).optional(),
    packages: z.array(z.string().trim().max(40)).max(12).optional(),
    ffmpegReady: z.boolean().optional(),
    hwEncoder: z.string().trim().max(40).optional(),
    cpuCores: z.number().int().min(1).max(256).optional(),
    multiChannelReady: z.boolean().optional(),
    desktopVersion: z.string().trim().max(32).optional(),
    stage: z.string().trim().max(240).optional(),
    error: z.string().trim().max(400).optional(),
    updatedAt: z.string().trim().max(64).optional(),
  })
  .strict();

export type LocalPythonEnvState = z.infer<typeof localPythonEnvSchema>;

export const localRetouchOutputKinds = [
  "original",
  "1:1",
  "3:4",
  "white_bg",
] as const;

export const localRetouchParamsSchema = z
  .object({
    title: z.string().trim().min(1).max(120),
    inputDir: localWindowsDirSchema,
    outputSubdir: safeSubdirNameSchema.default(""),
    outputs: z
      .array(z.enum(localRetouchOutputKinds))
      .min(1)
      .max(4)
      .default(["original", "1:1"]),
    targetSize: z.number().int().min(800).max(4000).default(1600),
    exposure: z.number().min(-0.5).max(0.5).default(0.03),
    gamma: z.number().min(0.6).max(1.6).default(1.0),
    contrast: z.number().min(0.7).max(1.5).default(1.04),
    saturation: z.number().min(0.6).max(1.5).default(1.01),
    warmth: z.number().min(-0.3).max(0.3).default(0),
    wrinkleSmooth: z.number().min(0).max(1).default(0.3),
    sharpen: z.number().min(0).max(1).default(0.25),
    backgroundMode: z
      .enum(["keep", "clean_light", "pure_white"])
      .default("clean_light"),
    engine: z.enum(["local", "ai_cloud", "hybrid"]).default("local"),
    hybridHeroCount: z.number().int().min(1).max(6).optional(),
    channelPreset: z
      .enum(["default", "taobao", "xiaohongshu", "vipshop", "douyin"])
      .default("default"),
    seriesLock: z.boolean().optional(),
    includeBeforeAfter: z.boolean().optional(),
    aiStage: z.enum(["prepare_sources", "finalize_ai_outputs"]).optional(),
    maxAiImages: z.number().int().min(1).max(20).optional(),
    aiPromptHint: z.string().trim().max(500).optional(),
    aiRefinedAssets: z
      .array(
        z
          .object({
            sourceName: z.string().trim().min(1).max(180),
            fileId: z.string().uuid(),
          })
          .strict(),
      )
      .max(24)
      .optional(),
    referenceMode: z
      .enum(["auto", "reference_guided", "none"])
      .default("auto"),
    referenceImage: z.string().trim().max(260).optional(),
    referenceImageBase64: z.string().max(1_600_000).optional(),
    referenceImageName: z.string().trim().max(180).optional(),
    maxFileKb: z.number().int().min(0).max(20480).default(0),
    maxPreviewCount: z.number().int().min(1).max(12).default(4),
    note: z.string().trim().max(500).default(""),
  })
  .strict();

export type LocalRetouchParams = z.infer<typeof localRetouchParamsSchema>;

export const localVideoEditModes = [
  "probe_only",
  "plan_driven",
  "montage",
  "single",
  "polish",
] as const;
export type LocalVideoEditMode = (typeof localVideoEditModes)[number];

/** 本机 GPU 视频精修/精剪可选参数（取自 auto-editor / PySceneDetect / Real-ESRGAN / RIFE / CodeFormer / DeepFilterNet 规范） */
export const localVideoPolishOptionsSchema = z
  .object({
    trimSilence: z.boolean().default(true),
    loudnorm: z.boolean().default(true),
    bgmDucking: z.boolean().default(true),
    denoiseAudio: z.boolean().default(true),
    upscale: z.boolean().default(false),
    interpolate60fps: z.boolean().default(false),
    faceRestore: z.boolean().default(false),
    sceneDetect: z.boolean().default(true),
    colorGrade: z
      .enum(["keep", "cinema_oriental", "luxury_clean", "douyin_vivid", "film_kodak"])
      .default("cinema_oriental"),
  })
  .strict();
export type LocalVideoPolishOptions = z.infer<typeof localVideoPolishOptionsSchema>;

export const localVideoHdrModes = ["fast", "accurate"] as const;
export type LocalVideoHdrMode = (typeof localVideoHdrModes)[number];

export const localVideoFilters = [
  "fashion_editorial",
  "warm_film",
  "teal_orange",
  "clean_bright",
  "cream_soft",
  "vintage_hongkong",
  "high_contrast_pop",
  "bw_cinema",
  "neutral",
] as const;
export type LocalVideoFilter = (typeof localVideoFilters)[number];

export const localVideoEffects = [
  "none",
  "flash_in",
  "flash_black",
  "focus_in",
  "rgb_shake",
  "glitch_pulse",
  "glow_soft",
  "dreamy_sparkle",
  "vignette_cinema",
  "film_grain",
  "sharpen_pop",
  "cinema_bars",
  "split_blur_bg",
  "stutter_frame",
] as const;
export type LocalVideoEffect = (typeof localVideoEffects)[number];

export const localVideoMotions = [
  "none",
  "zoom_in",
  "zoom_out",
  "pop_in",
  "pan_left",
  "pan_right",
  "sway",
  "breathe",
  "dynamic_zoom",
  "subtle_zoom",
] as const;
export type LocalVideoMotion = (typeof localVideoMotions)[number];

export const localVideoTransitions = [
  "fashion_mix",
  "cut",
  "fadewhite",
  "fadeblack",
  "dissolve",
  "smoothleft",
  "smoothright",
  "smoothup",
  "smoothdown",
  "slideleft",
  "slideright",
  "zoomin",
  "wipeleft",
  "wiperight",
  "diagtl",
  "circleopen",
  "radial",
  "pixelize",
  "none",
] as const;
export type LocalVideoTransition = (typeof localVideoTransitions)[number];

export const localVideoSubtitleStyles = [
  "hormozi_pop",
  "karaoke_glow",
  "editorial_luxury",
  "minimal_bar",
  "neon_pink",
  "cinema_sub",
] as const;
export type LocalVideoSubtitleStyle = (typeof localVideoSubtitleStyles)[number];

export const localVideoBgmStyles = [
  "fashion_house",
  "runway_chic",
  "luxury_minimal",
  "upbeat_pop",
  "none",
] as const;
export type LocalVideoBgmStyle = (typeof localVideoBgmStyles)[number];

/** 剪辑精细调节参数（曝光、对比度、饱和度、色温、色调、高光、阴影、锐化、暗角、褪色、颗粒） */
export const localVideoAdjustSchema = z
  .object({
    exposure: z.number().min(-0.4).max(0.4).optional(),
    contrast: z.number().min(0.6).max(1.6).optional(),
    saturation: z.number().min(0.0).max(1.8).optional(),
    temperature: z.number().min(-1.0).max(1.0).optional(),
    tint: z.number().min(-1.0).max(1.0).optional(),
    highlights: z.number().min(-1.0).max(1.0).optional(),
    shadows: z.number().min(-1.0).max(1.0).optional(),
    sharpen: z.number().min(0.0).max(1.0).optional(),
    vignette: z.number().min(0.0).max(1.0).optional(),
    fade: z.number().min(0.0).max(0.5).optional(),
    grain: z.number().min(0.0).max(1.0).optional(),
  })
  .strict();

export type LocalVideoAdjust = z.infer<typeof localVideoAdjustSchema>;

/** 独立时间轴字幕片段定义 */
export const localVideoSubtitleItemSchema = z
  .object({
    startSec: z.number().min(0).max(36000),
    endSec: z.number().positive().max(36000),
    text: z.string().trim().min(1).max(80),
    style: z.enum(localVideoSubtitleStyles).optional(),
    position: z.enum(["bottom", "center", "top"]).default("bottom"),
  })
  .strict()
  .refine((v) => v.endSec > v.startSec, "字幕结束时间必须大于开始时间");

export type LocalVideoSubtitleItem = z.infer<typeof localVideoSubtitleItemSchema>;

const safeSingleVideoFileName = z
  .string()
  .trim()
  .min(1)
  .max(180)
  .refine(
    (v) =>
      !/[\\/:\x00-\x1f]/.test(v) && v !== "." && v !== ".." && !v.includes(".."),
    "片段文件名仅填写当前目录内文件名，不可包含路径或上级目录",
  );

export const localVideoClipSpecSchema = z
  .object({
    fileName: safeSingleVideoFileName,
    startSec: z.number().min(0).max(36000),
    endSec: z.number().positive().max(36000).optional(),
    speed: z.number().min(0.5).max(2.0).default(1.0),
  })
  .strict()
  .refine(
    (v) => v.endSec === undefined || v.endSec > v.startSec,
    "片段结束时间必须大于开始时间",
  );

/** 方案驱动模式下单个分镜的完整指令（特效、转场、字幕/花字、滤镜、精细调节） */
export const localVideoPlanShotSchema = z
  .object({
    fileName: safeSingleVideoFileName,
    startSec: z.number().min(0).max(36000).default(0),
    durationSec: z.number().min(0.4).max(120),
    speed: z.number().min(0.5).max(2.0).default(1.0),
    motion: z.enum(localVideoMotions).optional(),
    effect: z.enum(localVideoEffects).optional(),
    effects: z.array(z.enum(localVideoEffects)).max(3).optional(),
    transition: z.enum(localVideoTransitions).optional(),
    transitionSec: z.number().min(0).max(1.2).optional(),
    filter: z.enum(localVideoFilters).optional(),
    filterIntensity: z.number().min(0).max(1).optional(),
    adjust: localVideoAdjustSchema.optional(),
    subtitle: z.string().trim().max(80).optional(),
    subtitleStyle: z.enum(localVideoSubtitleStyles).optional(),
    titleOverlay: z.string().trim().max(32).optional(),
    note: z.string().trim().max(120).optional(),
  })
  .strict();

export type LocalVideoPlanShot = z.infer<typeof localVideoPlanShotSchema>;

/** 方案驱动模式下单条成片的完整编排脚本 */
export const localVideoPlanVideoSchema = z
  .object({
    outputName: z
      .string()
      .trim()
      .max(80)
      .refine(
        (v) =>
          v === "" ||
          (!/[\\/:*?"<>|\x00-\x1f]/.test(v) &&
            v !== "." &&
            v !== ".." &&
            !v.includes("..")),
        "输出文件名包含非法字符",
      )
      .optional(),
    titleText: z.string().trim().max(60).optional(),
    targetDurationSec: z.number().min(3).max(180).optional(),
    bgmStyle: z.enum(localVideoBgmStyles).optional(),
    bgmVolume: z.number().min(0).max(1.5).optional(),
    filter: z.enum(localVideoFilters).optional(),
    filterIntensity: z.number().min(0).max(1).optional(),
    adjust: localVideoAdjustSchema.optional(),
    subtitleStyle: z.enum(localVideoSubtitleStyles).optional(),
    subtitles: z.array(localVideoSubtitleItemSchema).max(40).optional(),
    shots: z.array(localVideoPlanShotSchema).min(1).max(24),
  })
  .strict();

export type LocalVideoPlanVideo = z.infer<typeof localVideoPlanVideoSchema>;

/** 结构化视频剪辑方案（由 AI 策划或用户审定后，严格交由本地脚本驱动执行） */
export const localVideoEditPlanSchema = z
  .object({
    concept: z.string().trim().max(300).optional(),
    bpm: z.number().min(60).max(180).optional(),
    beatSync: z.boolean().optional(),
    globalFilter: z.enum(localVideoFilters).optional(),
    filterIntensity: z.number().min(0).max(1).optional(),
    globalEffect: z.enum(localVideoEffects).optional(),
    globalAdjust: localVideoAdjustSchema.optional(),
    subtitleStyle: z.enum(localVideoSubtitleStyles).optional(),
    videos: z.array(localVideoPlanVideoSchema).min(1).max(30),
  })
  .strict();

export type LocalVideoEditPlan = z.infer<typeof localVideoEditPlanSchema>;

export const localVideoEditParamsSchema = z
  .object({
    title: z.string().trim().min(1).max(120),
    inputDir: localWindowsDirSchema,
    outputSubdir: safeSubdirNameSchema.default(""),
    editMode: z.enum(localVideoEditModes).default("montage"),
    hdrMode: z.enum(localVideoHdrModes).default("fast"),
    beatSync: z.boolean().default(true),
    outputCount: z.number().int().min(1).max(30).default(1),
    targetDurationSec: z.number().min(3).max(180).optional(),
    shotsPerVideo: z.number().int().min(2).max(16).default(6),
    transitionStyle: z.enum(localVideoTransitions).default("fashion_mix"),
    transitionSec: z.number().min(0).max(1.2).default(0.32),
    motionStyle: z.enum(localVideoMotions).default("dynamic_zoom"),
    colorPreset: z.enum(localVideoFilters).default("fashion_editorial"),
    filterIntensity: z.number().min(0).max(1).default(0.85),
    effect: z.enum(localVideoEffects).default("none"),
    subtitleStyle: z.enum(localVideoSubtitleStyles).default("hormozi_pop"),
    subtitles: z.array(localVideoSubtitleItemSchema).max(40).default([]),
    adjust: localVideoAdjustSchema.optional(),
    bgmStyle: z.enum(localVideoBgmStyles).default("fashion_house"),
    bgmPath: z.string().trim().max(260).optional(),
    bgmVolume: z.number().min(0).max(1.5).default(0.85),
    keepOriginalAudio: z.boolean().default(false),
    originalAudioVolume: z.number().min(0).max(1.0).default(0.18),
    titleText: z.string().trim().max(60).optional(),
    hdrTonemap: z.boolean().default(true),
    aspectRatio: z
      .enum(["original", "9:16", "16:9", "1:1", "3:4"])
      .default("9:16"),
    fitMode: z.enum(["crop", "pad_blur", "pad_black"]).default("crop"),
    clips: z.array(localVideoClipSpecSchema).max(60).default([]),
    mergeClips: z.boolean().default(false),
    brightness: z.number().min(-0.4).max(0.4).default(0),
    contrast: z.number().min(0.6).max(1.6).default(1.04),
    saturation: z.number().min(0.0).max(1.8).default(1.05),
    mute: z.boolean().default(false),
    fadeSec: z.number().min(0).max(2).default(0),
    maxDurationSec: z.number().min(3).max(600).default(60),
    maxPreviewCount: z.number().int().min(1).max(10).default(4),
    editPlan: localVideoEditPlanSchema.optional(),
    polishOptions: localVideoPolishOptionsSchema.optional(),
    note: z.string().trim().max(500).default(""),
  })
  .strict();

export type LocalVideoEditParams = z.infer<typeof localVideoEditParamsSchema>;

/** 通用本机静默数据/文件批处理参数（0 Token、后台无窗、绝不抢占前台键鼠，只读原目录 + 独立输出目录）。 */
export const localSilentDataParamsSchema = z
  .object({
    title: z.string().trim().min(1).max(120),
    inputDir: localWindowsDirSchema,
    outputSubdir: safeSubdirNameSchema.default(""),
    operation: z.enum(silentDataOperations).default("folder_inventory"),
    extensions: z.array(z.string().trim().max(16)).max(24).default([]),
    recursive: z.boolean().default(true),
    renamePrefix: z.string().trim().max(40).default(""),
    renameSuffix: z.string().trim().max(40).default(""),
    renameFind: z.string().max(80).default(""),
    renameReplace: z.string().max(80).default(""),
    dedupeByColumns: z.array(z.string().trim().max(60)).max(8).default([]),
    groupByColumn: z.string().trim().max(60).default(""),
    sumColumns: z.array(z.string().trim().max(60)).max(12).default([]),
    maxSummaryChars: z.number().int().min(500).max(24000).default(8000),
    note: z.string().trim().max(500).default(""),
  })
  .strict();

export type LocalSilentDataParams = z.infer<typeof localSilentDataParamsSchema>;

export const localScriptProgressSchema = z
  .object({
    attemptId: z.string().uuid(),
    status: z.enum(["PREPARING_ENV", "RUNNING", "UPLOADING_PREVIEWS"]),
    stage: z
      .string()
      .trim()
      .min(1)
      .max(600)
      .transform((v) => v.slice(0, 240)),
    progress: z.number().int().min(0).max(100),
  })
  .strict();

export const localScriptPreviewUploadSchema = z
  .object({
    attemptId: z.string().uuid(),
    fileName: z.string().trim().min(1).max(180),
    mime: z.enum(["image/jpeg", "image/png", "image/webp"]),
    base64: z
      .string()
      .min(16)
      .max(6_000_000)
      .regex(/^[A-Za-z0-9+/]+={0,2}$/),
    originalName: z.string().trim().min(1).max(180).optional(),
    width: z.number().int().min(1).max(20000).optional(),
    height: z.number().int().min(1).max(20000).optional(),
    originalBytes: z.number().int().nonnegative().optional(),
  })
  .strict();

export const localScriptCompleteSchema = z
  .object({
    attemptId: z.string().uuid(),
    ok: z.boolean(),
    localOutputDir: z
      .string()
      .trim()
      .max(520)
      .transform((v) => v.slice(0, 260))
      .default(""),
    summary: z.record(z.string(), z.unknown()).default({}),
    errorNote: z
      .string()
      .trim()
      .max(2000)
      .transform((v) => v.slice(0, 500))
      .default(""),
  })
  .strict();

export type LocalScriptJobView = {
  id: string;
  deviceId: string;
  teamRunId: string | null;
  employeeKind: "image" | "video" | "writing" | "research" | "review" | "custom";
  scriptKind: LocalScriptKind;
  title: string;
  status: LocalScriptJobStatus;
  stage: string;
  progress: number;
  localOutputDir: string;
  resultSummary: Record<string, unknown>;
  previewFileIds: string[];
  errorNote: string;
  createdAt: string;
  updatedAt: string;
};

export type DesktopPolledScriptJob = {
  id: string;
  attemptId: string;
  scriptKind: LocalScriptKind;
  title: string;
  params: Record<string, unknown>;
  workspaceGrantRoot?: string;
};

export const desktopFolderPickStatuses = [
  "IDLE",
  "PENDING",
  "OPENING",
  "DONE",
  "CONSUMED",
  "CANCELED",
  "FAILED",
] as const;
export type DesktopFolderPickStatus =
  (typeof desktopFolderPickStatuses)[number];

export const desktopFolderPickStateSchema = z
  .object({
    requestId: z.string().uuid().optional(),
    status: z.enum(desktopFolderPickStatuses).default("IDLE"),
    path: z.string().trim().max(260).default(""),
    error: z.string().trim().max(300).default(""),
    requestedAt: z.string().trim().max(64).optional(),
    updatedAt: z.string().trim().max(64).optional(),
    consumedJobId: z.string().uuid().optional(),
  })
  .strict();

export type DesktopFolderPickState = z.infer<
  typeof desktopFolderPickStateSchema
>;

export const desktopFolderPickReportSchema = z
  .object({
    requestId: z.string().uuid(),
    canceled: z.boolean().default(false),
    path: z.string().trim().max(260).default(""),
    error: z.string().trim().max(300).default(""),
  })
  .strict();
