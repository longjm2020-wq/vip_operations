import { z } from "zod";

export type EvolutionEngineMode = "llm" | "heuristic_fallback";

export const ambitionAutonomyModes = [
  "advisor",
  "hybrid",
  "autonomous",
] as const;
export type AmbitionAutonomyMode = (typeof ambitionAutonomyModes)[number];

export const ambitionAutonomyLabels: Record<AmbitionAutonomyMode, string> = {
  advisor: "参谋模式（全部提案需审批）",
  hybrid: "混合自治（软基因自动进化 · 大改需审批）",
  autonomous: "全自动炼蛊（闲时自动盲测优胜劣汰）",
};

export const evolutionProposalCategories = [
  "skill_mutation",
  "workflow_leap",
  "local_skill_forge",
  "org_topology",
  "system_rfc",
] as const;
export type EvolutionProposalCategory =
  (typeof evolutionProposalCategories)[number];

export const evolutionProposalCategoryLabels: Record<
  EvolutionProposalCategory,
  string
> = {
  skill_mutation: "技能基因重写",
  workflow_leap: "工作流架构跃迁",
  local_skill_forge: "本机零费武器固化",
  org_topology: "组织拓扑重构 / 孵化新岗位",
  system_rfc: "系统级工程升级单 (RFC)",
};

export const geneLineageKinds = ["speed", "quality", "balanced"] as const;
export type GeneLineageKind = (typeof geneLineageKinds)[number];

export const geneLineageLabels: Record<GeneLineageKind, string> = {
  speed: "⚡ 极速省钱血统",
  quality: "💎 旗舰美学血统",
  balanced: "⚖️ 帕累托均衡血统",
};

export const ambitionNorthStarSchema = z
  .object({
    manifesto: z
      .string()
      .trim()
      .min(4)
      .max(600)
      .default(
        "打造零返工、极速并行、优先本机静默执行的商业级 AI 军团：30 天内将全员平均首过率冲到 95%+，单任务均价压低至 ¥0.30 以下，并持续沉淀可复用的自动化爆款生产线。",
      ),
    targetFirstPassRate: z.number().int().min(70).max(100).default(95),
    targetAvgCostRmb: z.number().min(0.05).max(20).default(0.3),
    dailyBudgetRmb: z.number().min(0.2).max(50).default(3.0),
    singleArenaBudgetRmb: z.number().min(0.1).max(10).default(0.8),
  })
  .strict();
export type AmbitionNorthStar = z.infer<typeof ambitionNorthStarSchema>;

export const visionaryConfigUpdateSchema = z
  .object({
    autonomyMode: z.enum(ambitionAutonomyModes).optional(),
    northStar: ambitionNorthStarSchema.partial().optional(),
  })
  .strict();
export type VisionaryConfigUpdate = z.infer<typeof visionaryConfigUpdateSchema>;

export type VisionaryMetaGenome = {
  generation: number;
  /** 幻想家在 5 大进化维度上的注意力权重（自动随历史胜率动态演化） */
  categoryWeights: Record<EvolutionProposalCategory, number>;
  /** 魔鬼考题难度等级 (1~5) */
  challengeDifficulty: number;
  totalProposals: number;
  appliedCount: number;
  rejectedCount: number;
  rollbackCount: number;
  winRate: number;
  /** 反模式与高胜率元认知记忆 */
  metaLessons: string[];
  /** 哥德尔元自审生成的真实元策略指令（直接注入下一轮发散与红队出题） */
  metaPromptDirectives?: string[];
  metaHistory: Array<{
    generation: number;
    at: string;
    summary: string;
    winRate: number;
    adjustedWeights: string;
  }>;
};

export type EvolutionProposal = {
  id: string;
  generation: number;
  category: EvolutionProposalCategory;
  title: string;
  hypothesis: string;
  rationale: string;
  targetEmployeeId?: string;
  targetEmployeeName?: string;
  riskLevel: "low" | "medium" | "high";
  /** 质检员质量裁判评分 (0-100) 与意见 */
  qualityScore: number;
  qualityVerdict: string;
  /** Token 精算师 ROI 评分 (0-100) 与预计月省 RMB */
  roiScore: number;
  roiVerdict: string;
  estimatedMonthlySaveRmb: number;
  /** 双裁判综合得分 (0-100) */
  compositeScore: number;
  status: "PENDING" | "APPLIED" | "REJECTED" | "AUTO_APPLIED";
  engineMode?: EvolutionEngineMode;
  judgeModel?: string;
  costRmb?: number;
  tokensUsed?: number;
  /** 具体可执行突变载荷 */
  payload: {
    skillPatch?: string;
    instructionsPatch?: string;
    acceptancePatch?: string;
    newLessonRule?: string;
    localSkill?: {
      name: string;
      scriptKind: "retouch_batch" | "video_edit_batch" | "silent_data_batch";
      triggerHint: string;
      params?: Record<string, unknown>;
    };
    newEmployee?: {
      name: string;
      kind: "image" | "video" | "writing" | "research" | "review" | "custom";
      instructions: string;
      skill: string;
      acceptance: string;
    };
    rfcSpec?: string;
    rfcNoteId?: string;
  };
  createdAt: string;
  appliedAt?: string;
};

export type ArenaCompetitorScore = {
  id: string;
  label: string;
  lineage: GeneLineageKind | "incumbent" | "crossover";
  strategyNote: string;
  promptSnippet: string;
  qualityScore: number;
  costSpeedScore: number;
  hardAuditScore: number;
  totalScore: number;
  tokensUsed?: number;
  latencyMs?: number;
  costRmb?: number;
  judgeNote?: string;
  sampleOutputPreview?: string;
};

export type ArenaMatchResult = {
  id: string;
  employeeId: string;
  employeeName: string;
  fromGeneration: number;
  toGeneration: number;
  challengeTitle: string;
  challengePrompt: string;
  competitors: ArenaCompetitorScore[];
  winnerId: string;
  winnerLabel: string;
  scoreGain: number;
  promoted: boolean;
  costRmb: number;
  engineMode?: EvolutionEngineMode;
  judgeModel?: string;
  rubrics?: string[];
  totalTokens?: number;
  summaryNote?: string;
  at: string;
};

export type EmployeeGeneSnapshot = {
  id: string;
  employeeId: string;
  employeeName: string;
  fromGeneration: number;
  toGeneration: number;
  source: "proposal" | "arena" | "auto_evolution";
  reason: string;
  beforeSkill: string;
  beforeInstructions: string;
  beforeAcceptance: string;
  afterSkill: string;
  afterInstructions: string;
  afterAcceptance: string;
  baselineFirstPassRate: number;
  baselineAvgCostRmb: number;
  monitoredRuns: number;
  degradedRuns: number;
  status: "ACTIVE" | "ROLLED_BACK" | "SUPERSEDED";
  rollbackReason?: string;
  createdAt: string;
  rolledBackAt?: string;
};

export type AmbitionGapMetric = {
  key: string;
  label: string;
  currentValue: string;
  targetValue: string;
  gapPercent: number;
  status: "on_track" | "gap" | "critical";
};

export type VisionaryLabState = {
  autonomyMode: AmbitionAutonomyMode;
  northStar: AmbitionNorthStar;
  metaGenome: VisionaryMetaGenome;
  budgetDayKey: string;
  spentTodayRmb: number;
  tokensToday?: number;
  lastEngineMode?: EvolutionEngineMode;
  lastCycleAt: string | null;
  gaps: AmbitionGapMetric[];
  proposals: EvolutionProposal[];
  arenaHistory: ArenaMatchResult[];
  snapshots: EmployeeGeneSnapshot[];
};
