export const learningDomains = {
  aesthetics: "审美与设计",
  work: "工作能力",
  operations: "运营与经营",
  data: "数据分析",
  trends: "流行趋势",
  programming: "编程与工程",
  writing: "写作与表达",
  thinking: "独立思考",
} as const;

export type LearningDomain = keyof typeof learningDomains;
export type LearningCard = {
  title: string;
  insight: string;
  practice: string;
  caveat: string;
  keywords: string[];
  sources: { title: string; url: string; readAt: string; quote: string }[];
};
export type LearningRun = {
  id: string;
  domain: LearningDomain;
  status: "RUNNING" | "LEARNED" | "FAILED";
  active: boolean;
  card: LearningCard | null;
  model: string | null;
  error: string | null;
  startedAt: string;
  finishedAt: string | null;
};
export type WorkspaceLearningState = {
  enabled: boolean;
  intervalHours: 6 | 12 | 24;
  pending: boolean;
  nextRunAt: string | null;
  nextDomain: LearningDomain;
  runs: LearningRun[];
  coverage: Partial<Record<LearningDomain, number>>;
};
