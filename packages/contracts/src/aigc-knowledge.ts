import { z } from "zod";

/** AIGC 创作工作台四大板块标识（全部接入公司知识库增强能力）。 */
export const aigcKnowledgeDomains = [
  "talk_video",
  "detail",
  "digital_human",
  "drama",
] as const;
export type AigcKnowledgeDomain = (typeof aigcKnowledgeDomains)[number];

/** 各创作板块优先推荐召回的知识库主分类（对应 knowledge-taxonomy.ts 分类名）。 */
export const AIGC_KNOWLEDGE_DOMAIN_CATEGORIES: Record<
  AigcKnowledgeDomain,
  readonly string[]
> = {
  talk_video: [
    "视频与导演",
    "后期与剪辑",
    "视觉与品牌",
    "运营与增长",
    "业务与规范",
  ],
  detail: ["视觉与品牌", "运营与增长", "业务与规范"],
  digital_human: ["视频与导演", "运营与增长", "视觉与品牌", "业务与规范"],
  drama: ["剧本与内容", "视频与导演", "后期与剪辑", "视觉与品牌"],
};

/** 各创作板块知识库增强文案元数据（供前端统一展示）。 */
export const AIGC_KNOWLEDGE_DOMAIN_META: Record<
  AigcKnowledgeDomain,
  { label: string; hint: string; emptyHint: string }
> = {
  talk_video: {
    label: "AI 智能成片",
    hint: "自动召回导演分镜、爆款拆解、剪辑卡点与品牌视觉规范，强化编排、脚本文案与剪辑方案",
    emptyHint: "尚未匹配到知识笔记，可在「工作台 → 知识库」补充导演/剪辑/品牌 SOP",
  },
  detail: {
    label: "电商详情页制作",
    hint: "自动召回品牌 VI、视觉风格、卖点转化与面料规范，一键策划整套详情页文案与生图视觉守则",
    emptyHint: "尚未匹配到知识笔记，可在「工作台 → 知识库」补充品牌 VI、卖点或面料规范",
  },
  digital_human: {
    label: "数字人",
    hint: "支持结合知识库一键生成/润色去 AI 味口播稿，并在实时互动中作为知识库智能问答大脑",
    emptyHint: "尚未匹配到知识笔记，可在「工作台 → 知识库」补充产品卖点、FAQ 与话术规范",
  },
  drama: {
    label: "短剧工坊",
    hint: "自动召回短剧编剧、戏剧引擎、防吃书账本与分镜一致性规范，强化剧本写作、精修与智能拆镜",
    emptyHint: "尚未匹配到知识笔记，可在「工作台 → 知识库」补充编剧方法论与世界观设定",
  },
};

/** 单条可选知识库笔记（保密授权笔记严禁携带 excerpt 正文摘要）。 */
export interface AigcKnowledgeOption {
  id: string;
  title: string;
  category: string;
  tags: string[];
  version: number;
  updatedAt: string;
  excerpt?: string;
  sharedReadOnly?: boolean;
  ownerName?: string;
  recommended: boolean;
}

/** `GET /api/v1/aigc/knowledge/options` 响应体。 */
export interface AigcKnowledgeOptionsResponse {
  available: boolean;
  domain: AigcKnowledgeDomain;
  recommendedCategories: readonly string[];
  totalCount: number;
  ownedCount: number;
  confidentialCount: number;
  notes: AigcKnowledgeOption[];
}

/** 前端可安全展示的知识库命中依据摘要（保密笔记 heading 强制为空）。 */
export const aigcKnowledgeHitSummarySchema = z
  .object({
    noteId: z.string().min(1).max(80),
    title: z.string().trim().min(1).max(180),
    category: z.string().trim().max(40).default(""),
    heading: z.string().trim().max(160).default(""),
    pinned: z.boolean().default(false),
    confidential: z.boolean().default(false),
  })
  .strict();
export type AigcKnowledgeHitSummary = z.infer<
  typeof aigcKnowledgeHitSummarySchema
>;

/** 跨四大板块统一的知识库启用与挂载配置字段。 */
export const aigcKnowledgeConfigSchema = z.object({
  knowledgeEnabled: z.boolean().default(true),
  knowledgeNoteIds: z.array(z.string().uuid()).max(12).default([]),
});
export type AigcKnowledgeConfig = z.infer<typeof aigcKnowledgeConfigSchema>;

/** 数字人知识库增强请求体（支持生成/润色口播稿 与 实时互动问答回复）。 */
export const digitalHumanKnowledgeAssistSchema = z
  .object({
    mode: z.enum(["script", "qa_reply"]),
    prompt: z.string().trim().min(1, "请输入需求或观众问题").max(2000),
    existingScript: z.string().trim().max(3000).optional(),
    style: z.string().trim().max(80).optional(),
    maxChars: z.number().int().min(40).max(1500).optional(),
    avatarName: z.string().trim().max(80).optional(),
    history: z
      .array(
        z
          .object({
            role: z.enum(["user", "assistant"]),
            content: z.string().trim().min(1).max(800),
          })
          .strict(),
      )
      .max(8)
      .optional(),
    knowledgeEnabled: z.boolean().default(true),
    knowledgeNoteIds: z.array(z.string().uuid()).max(12).default([]),
  })
  .strict();
export type DigitalHumanKnowledgeAssistInput = z.infer<
  typeof digitalHumanKnowledgeAssistSchema
>;

/** 电商详情页知识库 AI 策划增强请求体。 */
export const detailKnowledgeEnhanceSchema = z
  .object({
    knowledgeEnabled: z.boolean().default(true),
    knowledgeNoteIds: z.array(z.string().uuid()).max(12).default([]),
    focusInstruction: z.string().trim().max(800).default(""),
    applyToProject: z.boolean().default(true),
  })
  .strict();
export type DetailKnowledgeEnhanceInput = z.infer<
  typeof detailKnowledgeEnhanceSchema
>;

/** 短剧工坊知识库 AI 编剧/医生/拆镜/圣经补全请求体。 */
export const dramaKnowledgeAssistSchema = z
  .object({
    action: z.enum([
      "write_script",
      "polish_script",
      "smart_split",
      "enrich_bible",
    ]),
    prompt: z.string().trim().max(2000).default(""),
    targetShotCount: z.number().int().min(3).max(24).default(8),
    targetDurationSec: z.number().int().min(15).max(180).default(60),
    knowledgeEnabled: z.boolean().default(true),
    knowledgeNoteIds: z.array(z.string().uuid()).max(12).default([]),
  })
  .strict();
export type DramaKnowledgeAssistInput = z.infer<
  typeof dramaKnowledgeAssistSchema
>;
