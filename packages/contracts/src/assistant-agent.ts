import { z } from "zod";

export const agentModelId = z
  .string()
  .trim()
  .min(3)
  .max(160)
  .regex(/^[\w.:-]+\/[\w./:@-]+$/);
export type AgentFile = {
  id: string;
  name: string;
  mime: string;
  size: number;
  source: "upload" | "generated";
  createdAt: string;
  note?: string;
  duration?: number;
};
export type AgentModel = {
  id: string;
  name: string;
  displayName?: string;
  /** Only returned to administrators for channel-specific picker restrictions. */
  aiHubMix?: boolean;
  vision: boolean;
  pdf: boolean;
  structured: boolean;
  parameters: string[];
  chatOnly?: boolean;
  /** Current AgentAI connection has a successful chat capability receipt. */
  chatVerifiedAt?: string | null;
};
export type AgentCatalog = {
  models: AgentModel[];
  imageModels: { id: string; name: string; reference: boolean }[];
  defaultModel: string;
  notice: string;
  fallbackNotice?: string;
  /** 是否已由超级管理员显式配置工作台对话可选模型列表 */
  pickerConfigured?: boolean;
};
export type AgentJob = {
  id: string;
  requestId: string;
  kind: "document" | "image" | "video" | "audio";
  title: string;
  status: "QUEUED" | "RUNNING" | "DONE" | "FAILED" | "CANCELED";
  stage: string;
  progress: number;
  error: string;
  model?: string;
  files: AgentFile[];
  createdAt: string;
  updatedAt: string;
};
const cell = z.union([
  z.string().max(2000),
  z.number().finite(),
  z.boolean(),
  z.null(),
]);
export const documentJobSchema = z
  .object({
    title: z.string().trim().min(1).max(100),
    format: z.enum(["html", "docx", "xlsx", "pptx", "md", "txt", "csv"]),
    // HTML 格式可直接提供完整独立页面源码，也支持通过 sections 自动渲染为可视化 HTML 报告
    htmlContent: z.string().max(180000).optional(),
    // Each section is a Word heading, a worksheet or a slide. No executable code/formulas.
    sections: z
      .array(
        z
          .object({
            heading: z.string().max(100),
            text: z.string().max(12000),
            rows: z.array(z.array(cell).max(30)).max(200),
          })
          .strict(),
      )
      .max(24)
      .default([]),
  })
  .strict()
  .refine(
    (v) =>
      v.sections.length > 0 ||
      (v.format === "html" && Boolean(v.htmlContent?.trim())),
    "请提供文档章节内容或完整的 HTML 页面代码",
  )
  .refine(
    (v) => JSON.stringify(v).length <= 200000,
    "文档内容过大，请分成多个文件",
  );
export const imageJobSchema = z
  .object({
    title: z.string().trim().min(1).max(100),
    prompt: z.string().trim().min(1).max(6000),
    referenceIds: z.array(z.string().uuid()).max(8).default([]),
    aspectRatio: z
      .enum([
        "1:1",
        "16:9",
        "9:16",
        "4:3",
        "3:4",
        "3:2",
        "2:3",
        "4:5",
        "5:4",
        "21:9",
      ])
      .default("1:1"),
    resolution: z.string().trim().max(20).optional(),
    mode: z.string().trim().max(40).optional(),
  })
  .strict();
export const videoJobSchema = z
  .object({
    title: z.string().trim().min(1).max(100),
    clips: z
      .array(
        z
          .object({
            fileId: z.string().uuid(),
            start: z.number().min(0).max(1800),
            end: z.number().positive().max(1800),
            speed: z.number().min(0.5).max(2).default(1),
          })
          .strict()
          .refine((v) => v.end > v.start, "结束时间必须晚于开始时间"),
      )
      .min(1)
      .max(12),
    aspectRatio: z
      .enum(["original", "16:9", "9:16", "1:1"])
      .default("original"),
    mute: z.boolean().default(false),
    /** 可选配音或背景音轨文件 ID（需为本对话可用音频素材） */
    audioFileId: z.string().uuid().optional(),
    /** 配音合轨方式：replace 替换原声，mix 与原声混合 */
    audioMixMode: z.enum(["replace", "mix"]).default("replace"),
  })
  .strict()
  .refine(
    (v) => v.clips.reduce((s, c) => s + (c.end - c.start) / c.speed, 0) <= 600,
    "成片最长10分钟",
  );

export const videoGenerationSchema = z
  .object({
    title: z.string().trim().min(1).max(100),
    prompt: z.string().trim().min(1).max(6000),
    /** 可选参考图 ID 列表（0~8 张；留空时自动按提示词或参考视频生成分镜参考帧） */
    referenceIds: z.array(z.string().uuid()).max(8).default([]),
    /** 可选参考视频 ID（从参考视频提取关键帧引导画面生成） */
    videoReferenceId: z.string().uuid().optional(),
    /** 可选配音或背景音轨文件 ID（生成成片后自动合轨输出有声视频） */
    audioFileId: z.string().uuid().optional(),
    /** 配音合轨方式：replace 替换原声，mix 与原声混合 */
    audioMixMode: z.enum(["replace", "mix"]).default("replace"),
    duration: z.number().int().min(1).max(30),
    aspectRatio: z.enum([
      "16:9",
      "9:16",
      "1:1",
      "4:3",
      "3:4",
      "21:9",
      "3:2",
      "2:3",
    ]),
    resolution: z.string().trim().max(20).optional(),
  })
  .strict();

export const audioJobSchema = z
  .object({
    title: z.string().trim().min(1).max(100),
    /** 待合成为语音音频的播报/旁白/口播文本 */
    text: z.string().trim().min(1).max(4000),
    /** 可选内置音色 ID，留空时使用系统已配置音色 */
    voice: z
      .enum(["longanhuan", "longanyang", "longhuhu_v3", "longpaopao_v3"])
      .optional(),
  })
  .strict();
