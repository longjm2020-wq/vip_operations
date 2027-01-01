import { z } from "zod";
import type {
  TeamGroupMessage,
  TeamModel,
  TeamVideoModel,
  TeamRun,
} from "./assistant-team.js";

export const maxEmployees = 120;
export const maxEmployeesPerTask = 18;
export const maxOpenEmployeeTasks = 150;
export const recentClosedEmployeeTasks = 30;

export const employeeKinds = [
  "image",
  "video",
  "review",
  "writing",
  "research",
  "custom",
] as const;
export const employeeReviewModes = ["adaptive", "fast", "final_only", "strict"] as const;
export const employeeReviewOptions = [
  { value: "adaptive", label: "智能验收", title: "复杂、研究、关键交付和返工独立复审，批量图片按组试修抽检，常规文字由代码核验" },
  { value: "fast", label: "快速直出", title: "代码检查后交付，逐张精修仍需首图模型验收" },
  { value: "final_only", label: "仅终审", title: "代码检查中间步骤，合并审核最终交付，样图仍需先验收" },
  { value: "strict", label: "严格验收", title: "每步独立模型复审，目标任务强制使用" },
] as const;
export const employeeWritingTemplates = [
  { title: "商品卖点", prefix: "根据以下商品资料写一份卖点文案：", instruction: "把已给出的商品事实转为卖点与适用场景，保留款号、颜色、版型和限制。" },
  { title: "社媒短文", prefix: "根据以下素材写一篇社媒短文：", instruction: "结合给定受众与素材，一次交付标题、正文和行动建议。" },
  { title: "周度复盘", prefix: "根据以下数据写一份周度复盘：", instruction: "按数据表现、可能原因和下周行动整理周报，区分事实与推断，缺失数据不外推。" },
] as const;
export const employeeInspectionGoal = "检查上传图片的尺寸、文件大小、亮度、整体色彩与重复项，输出素材体检报告。";
export const employeeReuseRetouchGoal = "逐张精修，优先沿用相同原图和相同设置下已验收的成品。其余原图先验样图再处理。";
export const isRetouchPreset = (goal: string) =>
  goal === employeeSampleRetouchGoal || goal === employeeReuseRetouchGoal;
export const employeeBatchPrefix = "【逐项执行】";
export const employeeSampleRetouchGoal =
  "逐张精修所附商品原图，每张独立输出一张成品。先对首张做模型验收，通过后并行处理其余图片。保留服装原色、版型、面料纹理和人物身份，仅清理杂点和多余褶皱。";
export type EmployeeReviewMode = (typeof employeeReviewModes)[number];
export const employeeKindLabels: Record<
  (typeof employeeKinds)[number],
  string
> = {
  image: "修图师",
  video: "视频师",
  review: "质检员",
  writing: "文案师",
  research: "研究员",
  custom: "自定义",
};
export const employeeModelPolicySchema = z
  .object({
    mode: z.enum(["auto", "fixed", "candidates", "fallback"]),
    modelIds: z.array(z.string().trim().min(1).max(200)).max(4),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (
      (value.mode === "auto" && value.modelIds.length) ||
      (value.mode === "fixed" && value.modelIds.length !== 1) ||
      (["candidates", "fallback"].includes(value.mode) &&
        value.modelIds.length < 2) ||
      new Set(value.modelIds).size !== value.modelIds.length
    )
      ctx.addIssue({
        code: "custom",
        message:
          "自动模式不指定型号，固定模式选一个型号，候选或备用模式选二至四个不同型号",
      });
  });
export type EmployeeModelPolicy = z.infer<typeof employeeModelPolicySchema>;
export const employeeLessonSources = [
  "owner_feedback",
  "review_reject",
  "manual",
  "benchmark",
] as const;
export type EmployeeLessonSource = (typeof employeeLessonSources)[number];

export const employeeLessonSchema = z
  .object({
    id: z.string().trim().min(1).max(64),
    rule: z.string().trim().min(2, "请填写至少两个字的守则内容").max(240),
    source: z.enum(employeeLessonSources).default("manual"),
    pinned: z.boolean().default(false),
    hitCount: z.number().int().min(0).default(0),
    createdAt: z.string().trim().max(64),
  })
  .strict();
export type EmployeeLesson = z.infer<typeof employeeLessonSchema>;

export const employeeLessonCreateSchema = z
  .object({
    rule: z.string().trim().min(2, "请填写至少两个字的带教规范").max(240),
    pinned: z.boolean().default(true),
    source: z.enum(employeeLessonSources).default("manual"),
  })
  .strict();

export type EmployeeGrowthStats = {
  completedSteps: number;
  firstPassCount: number;
  reworkCount: number;
  firstPassRate: number;
  lessonsCount: number;
  lastActiveAt: string | null;
};

/** 终极版 MAP-Elites 三血统精英基因槽（按任务复杂度/成本路由动态召唤最佳血统）。 */
export const employeeGeneLineageSchema = z
  .object({
    promptOverlay: z.string().trim().max(1200).default(""),
    score: z.number().min(0).max(100).default(0),
    generation: z.number().int().min(1).default(1),
    updatedAt: z.string().trim().max(64).default(""),
  })
  .strict();
export type EmployeeGeneLineage = z.infer<typeof employeeGeneLineageSchema>;

export const employeeGeneLineagesSchema = z
  .object({
    speed: employeeGeneLineageSchema.optional(),
    quality: employeeGeneLineageSchema.optional(),
    balanced: employeeGeneLineageSchema.optional(),
  })
  .strict();
export type EmployeeGeneLineages = z.infer<typeof employeeGeneLineagesSchema>;

/** 终极版：高频任务固化的本机零 Token 静默脚本技能。 */
export const employeeLocalSkillSchema = z
  .object({
    id: z.string().trim().min(1).max(40),
    name: z.string().trim().min(2, "请填写至少两个字的技能名称").max(60),
    scriptKind: z.enum(["retouch_batch", "video_edit_batch", "silent_data_batch"]),
    triggerHint: z.string().trim().min(2).max(160),
    params: z.record(z.string(), z.unknown()).default({}),
    runCount: z.number().int().min(0).default(0),
    savedRmbTotal: z.number().min(0).default(0),
    createdAt: z.string().trim().max(64),
  })
  .strict();
export type EmployeeLocalSkill = z.infer<typeof employeeLocalSkillSchema>;

export const employeeLocalSkillCreateSchema = z
  .object({
    name: z.string().trim().min(2, "请填写至少两个字的技能名称").max(60),
    scriptKind: z.enum(["retouch_batch", "video_edit_batch", "silent_data_batch"]),
    triggerHint: z.string().trim().min(2, "请说明触发场景").max(160),
    params: z.record(z.string(), z.unknown()).default({}),
  })
  .strict();

export const employeeCliPolicySchema = z
  .object({
    enabled: z.boolean().default(true),
    allowedCommands: z
      .array(z.string().trim().min(1).max(64))
      .max(40)
      .default([]),
    requireApprovalCommands: z
      .array(z.string().trim().min(1).max(64))
      .max(40)
      .default([]),
    maxCallsPerRun: z.number().int().min(1).max(40).default(12),
    maxLocalJobsPerRun: z.number().int().min(1).max(10).default(4),
  })
  .strict();
export type EmployeeCliPolicy = z.infer<typeof employeeCliPolicySchema>;

export type EmployeeCostStats = {
  totalCalls: number;
  totalTokens: number;
  inputTokens: number;
  outputTokens: number;
  reasoningTokens: number;
  cachedTokens: number;
  cacheHitRate: number;
  totalCostRmb: number;
  avgCostPerRunRmb: number;
  reworkCostRmb: number;
  reworkWasteRate: number;
  localSilentJobs: number;
  estimatedSavedRmb: number;
  topModel: string | null;
  paretoTip: string;
};

export type ActuaryRecommendation = {
  id: string;
  severity: "high" | "medium" | "low";
  title: string;
  detail: string;
  estimatedMonthlySaveRmb: number;
  employeeId?: string;
};

export type ActuaryAuditReport = {
  days: number;
  totalRuns: number;
  totalCalls: number;
  totalTokens: number;
  cachedTokens: number;
  cacheHitRate: number;
  totalCostRmb: number;
  reworkCostRmb: number;
  reworkWasteRate: number;
  localSilentJobs: number;
  codeRefereeBlocked: number;
  cascadeEscalations: number;
  estimatedSavedRmb: number;
  byModel: Array<{
    model: string;
    calls: number;
    totalTokens: number;
    costRmb: number;
    cacheHitRate: number;
  }>;
  topRuns: Array<{
    runId: string;
    groupName: string;
    status: string;
    totalTokens: number;
    costRmb: number;
    reworkCostRmb: number;
    localSilentJobs: number;
    createdAt: string;
  }>;
  recommendations: ActuaryRecommendation[];
};

export const employeeProfileSchema = z
  .object({
    name: z.string().trim().min(1, "请填写员工称呼").max(30),
    kind: z.enum(employeeKinds),
    color: z
      .enum(["blue", "purple", "teal", "amber", "rose", "gray"])
      .default("blue"),
    instructions: z
      .string()
      .trim()
      .min(2, "请填写至少两个字的工作职责")
      .max(3000),
    skill: z.string().max(6000).default(""),
    knowledge: z.string().max(6000).default(""),
    acceptance: z.string().trim().max(3000).default(""),
    lessons: z.array(employeeLessonSchema).max(30).default([]),
    localSkills: z.array(employeeLocalSkillSchema).max(20).default([]),
    cliPolicy: employeeCliPolicySchema.optional(),
    generation: z.number().int().min(1).max(999).default(1),
    geneLineages: employeeGeneLineagesSchema.default({}),
    taskBudgetRmb: z.number().min(0.5).max(200).default(8),
    preferredEngine: z.enum(["codex", "antigravity"]).optional(),
    workModel: employeeModelPolicySchema.default({
      mode: "auto",
      modelIds: [],
    }),
    imageModel: employeeModelPolicySchema.default({
      mode: "auto",
      modelIds: [],
    }),
    videoModel: employeeModelPolicySchema.default({
      mode: "auto",
      modelIds: [],
    }),
    allowDispatch: z.boolean().default(true),
    accepting: z.boolean().default(true),
    concurrency: z.number().int().min(1).max(3).default(1),
    priority: z.number().int().min(0).max(9).default(5),
    maxRevisions: z.number().int().min(0).max(2).default(1),
    maxSteps: z.number().int().min(1).max(8).default(4),
    maxModelCalls: z.number().int().min(6).max(120).default(40),
  })
  .strict();
export type EmployeeProfile = z.infer<typeof employeeProfileSchema>;
export const employeeSaveSchema = z
  .object({
    id: z.string().uuid(),
    version: z.number().int().nonnegative(),
    profile: employeeProfileSchema,
  })
  .strict();
export type Employee = EmployeeProfile & {
  id: string;
  version: number;
  archived: boolean;
  createdAt: string;
  updatedAt: string;
  activeTasks: number;
  queuedTasks: number;
  growthStats?: EmployeeGrowthStats;
  costStats?: EmployeeCostStats;
};
export const employeeCreativeSpecSchema = z
  .object({
    mediaKind: z.enum(["image", "video", "auto"]).optional(),
    modelId: z.string().trim().max(200).optional(),
    modelName: z.string().trim().max(120).optional(),
    mode: z.string().trim().max(40).optional(),
    aspectRatio: z.string().trim().max(20).optional(),
    resolution: z.string().trim().max(20).optional(),
    duration: z.number().int().min(1).max(30).optional(),
    count: z.number().int().min(1).max(4).optional(),
    characterIds: z.array(z.string().uuid()).max(6).default([]),
    voiceIds: z.array(z.string().uuid()).max(4).default([]),
    assetIds: z.array(z.string().uuid()).max(12).default([]),
  })
  .strict();
export type EmployeeCreativeSpec = z.infer<typeof employeeCreativeSpecSchema>;

export function supportsSampleRetouch(spec?: EmployeeCreativeSpec) {
  return !spec || (spec.mediaKind === "image" && !spec.mode && !spec.duration &&
    (spec.count ?? 1) === 1 && !spec.characterIds.length && !spec.voiceIds.length && !spec.assetIds.length);
}

export const employeeTaskCreateSchema = z
  .object({
    id: z.string().uuid(),
    employeeId: z.string().uuid().optional(),
    employeeIds: z
      .array(z.string().uuid())
      .max(maxEmployeesPerTask)
      .default([]),
    goal: z.string().trim().min(2).max(8000),
    groupName: z.string().trim().max(40).optional(),
    attachmentIds: z.array(z.string().uuid()).max(6).default([]),
    creativeSpec: employeeCreativeSpecSchema.optional(),
    reviewMode: z.enum(employeeReviewModes).optional(),
    carryHistory: z.boolean().optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (
      (value.employeeId && value.employeeIds.length) ||
      new Set(value.employeeIds).size !== value.employeeIds.length
    )
      ctx.addIssue({
        code: "custom",
        message: "独立任务只选择一位员工，协作成员不能重复",
      });
  });
export type EmployeeTaskCreate = z.infer<typeof employeeTaskCreateSchema>;
export const employeeTaskSupplementSchema = z
  .object({
    requestId: z.string().uuid(),
    text: z.string().trim().max(8000),
    attachmentIds: z.array(z.string().uuid()).max(6),
  })
  .strict()
  .refine(
    (v) => v.text.length > 0 || v.attachmentIds.length > 0,
    "请填写补充说明或上传素材",
  );
export const employeeTaskContinueSchema = z
  .object({
    text: z.string().trim().max(8000).default(""),
    attachmentIds: z.array(z.string().uuid()).max(6).default([]),
  })
  .strict();
export const employeeTaskContextSchema = z
  .object({
    origin: z.enum(["direct", "dispatch"]),
    goalId: z.string().uuid().optional(),
    goalBudgetRmb: z.number().min(0.5).max(200).optional(),
    goalDeadline: z.string().datetime().optional(),
    goalCompass: z.literal(true).optional(),
    employeeId: z.string().uuid().optional(),
    employees: z
      .array(
        z
          .object({
            id: z.string().uuid(),
            version: z.number().int().positive(),
            profile: employeeProfileSchema,
          })
          .strict(),
      )
      .min(1)
      .max(maxEmployeesPerTask),
    maxModelCalls: z.number().int().min(6).max(120),
    creativeSpec: employeeCreativeSpecSchema.optional(),
    reviewMode: z.enum(employeeReviewModes).optional(),
    carryHistory: z.boolean().optional(),
    recruitedEmployeeIds: z
      .array(z.string().uuid())
      .max(maxEmployeesPerTask)
      .optional(),
  })
  .strict();
export type EmployeeTaskContext = z.infer<typeof employeeTaskContextSchema>;
export type EmployeeTask = TeamRun & {
  inputRequestId?: string;
  origin: "direct" | "dispatch";
  employeeId?: string;
  employeeIds: string[];
  paused: boolean;
  modelCalls: number;
  maxModelCalls: number;
  attachments: import("./assistant-agent.js").AgentFile[];
  resultFiles?: import("./assistant-agent.js").AgentFile[];
  profiles: {
    id: string;
    version: number;
    profile: Pick<EmployeeProfile, "name" | "kind">;
  }[];
  recruitedEmployees?: {
    id: string;
    name: string;
    kind: EmployeeProfile["kind"];
  }[];
  summaryOnly?: boolean;
  stepCount?: number;
  completedSteps?: number;
  mediaJobs?: {
    id: string;
    title: string;
    kind: string;
    model: string | null;
    status: string;
    stage: string;
  }[];
  latestGroupMessage?: TeamGroupMessage;
};
export type EmployeeDirectory = { employees: Employee[]; maxEmployees: number };
export type EmployeeSkillDocument = {
  id: string;
  name: string;
  content: string;
};
export type EmployeeSkillsApplied = {
  applied: string[];
  kept: string[];
  unmatched: string[];
};
export type EmployeeCatalog = {
  ready: boolean;
  notice: string;
  models: TeamModel[];
  imageModels: {
    id: string;
    name: string;
    model: string;
    reference: boolean;
    aspects?: string[];
    resolutions?: string[];
    maxImages?: number;
  }[];
  videoModels?: TeamVideoModel[];
};
export const employeeMemberId = (id: string) => `employee_${id}`;
export function employeeTemplate(
  kind: EmployeeProfile["kind"],
): EmployeeProfile {
  const duties: Record<EmployeeProfile["kind"], string> = {
    image:
      "根据授权参考图生成或编辑商品图片，保持服装结构、颜色、纹样和品牌信息一致；只有实际生成的文件才算交付。",
    video:
      "根据已验收图片与脚本制作视频；按当前模型真实支持的画幅、时长和参考图限制执行，交付可播放的视频文件。",
    review:
      "根据原始素材和验收标准检查图片、视频或文字，给出通过依据或具体返工要求。视频只按可见抽样画面与元数据核对，不冒充完整人工验收。",
    writing:
      "根据实际商品资料与已授权素材撰写文案和脚本，不虚构商品参数、价格或用户评价。",
    research:
      "研究公开信息并提供可核验来源，注明时效与不确定性，不在搜索中发送私有业务资料。",
    custom:
      "按用户明确交办的目标完成工作，核对实际产物与来源，缺少必要条件时说明具体缺项。",
  };
  return employeeProfileSchema.parse({
    name: employeeKindLabels[kind],
    kind,
    instructions: duties[kind],
    color: kind === "video" ? "purple" : kind === "review" ? "teal" : "blue",
    acceptance:
      "交付与任务要求一致；文件可打开，来源与素材可追溯；未完成或无法核验的部分明确说明。",
  });
}
