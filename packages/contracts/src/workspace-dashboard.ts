import { z } from "zod";
import type { AgentFile } from "./assistant-agent.js";
import type { EmployeeProfile } from "./assistant-employees.js";
import type { TeamDispatchInfo, TeamTokenLedger } from "./assistant-team.js";

/** 工作台首页指挥舱支持的卡片白名单。 */
export const workspaceDashboardCardIds = [
  "action_center",
  "live_production",
  "deliverables",
  "compass_pulse",
  "actuary_roi",
  "team_roster",
] as const;

export type WorkspaceDashboardCardId =
  (typeof workspaceDashboardCardIds)[number];

export const workspaceDashboardCardLabels: Record<
  WorkspaceDashboardCardId,
  string
> = {
  action_center: "行动中心与目标",
  live_production: "实时并行生产",
  deliverables: "最近已验收成果",
  compass_pulse: "经营罗盘对比",
  actuary_roi: "7日算力 ROI",
  team_roster: "AI 员工席位",
};

/** 首页视图模式：auto=有业务数据时默认进入指挥舱，dashboard=固定指挥舱，zen=极简星环。 */
export const workspaceDashboardViewModes = ["auto", "dashboard", "zen"] as const;
export type WorkspaceDashboardViewMode =
  (typeof workspaceDashboardViewModes)[number];

export const workspaceDashboardPrefSchema = z
  .object({
    viewMode: z.enum(workspaceDashboardViewModes).default("auto"),
    hiddenCards: z
      .array(z.enum(workspaceDashboardCardIds))
      .max(workspaceDashboardCardIds.length)
      .default([])
      .refine((ids) => new Set(ids).size === ids.length, "隐藏卡片不能重复"),
    cardOrder: z
      .array(z.enum(workspaceDashboardCardIds))
      .max(workspaceDashboardCardIds.length)
      .default([...workspaceDashboardCardIds])
      .refine((ids) => new Set(ids).size === ids.length, "卡片顺序不能重复"),
  })
  .strict();

export type WorkspaceDashboardPref = z.infer<
  typeof workspaceDashboardPrefSchema
>;

export const defaultWorkspaceDashboardPref: WorkspaceDashboardPref = {
  viewMode: "auto",
  hiddenCards: [],
  cardOrder: [...workspaceDashboardCardIds],
};

export type WorkspaceDashboardPendingItem = {
  id: string;
  kind: "task_input" | "task_attention" | "goal_review" | "goal_blocked";
  title: string;
  detail: string;
  targetId: string;
  origin?: "direct" | "dispatch";
  employeeId?: string;
  employeeName?: string;
  requestId?: string;
  updatedAt: string;
};

export type WorkspaceDashboardGoalItem = {
  id: string;
  title: string;
  status: string;
  mode: string;
  completed: number;
  rounds: number;
  budgetRmb: number;
  consumedRmb: number;
  nextDueAt: string;
  note: string;
  activeRunId?: string;
};

export type WorkspaceDashboardLiveTask = {
  id: string;
  goal: string;
  origin: "direct" | "dispatch";
  status: string;
  stage: string;
  paused: boolean;
  groupName?: string;
  employeeId?: string;
  inputRequestId?: string;
  stepCount: number;
  completedSteps: number;
  modelCalls: number;
  maxModelCalls: number;
  profiles: {
    id: string;
    name: string;
    kind: EmployeeProfile["kind"];
  }[];
  dispatchInfo?: Omit<TeamDispatchInfo, "facts">;
  tokenLedger?: Pick<
    TeamTokenLedger,
    "totalTokens" | "costRmb" | "exactCostCalls" | "cacheHitRate" | "estimatedSavedRmb"
  >;
  updatedAt: string;
};

export type WorkspaceDashboardDeliverable = {
  artifactId: string;
  taskId: string;
  taskGoal: string;
  origin: "direct" | "dispatch";
  groupName?: string;
  title: string;
  kind: string;
  excerpt: string;
  rating?: "accept" | "reject";
  canRate: boolean;
  file?: AgentFile;
  createdAt: string;
};

export type WorkspaceDashboardDailyPoint = {
  date: string;
  label: string;
  completedRuns: number;
  acceptedDeliveries: number;
  costRmb: number;
  avgCostPerDeliveryRmb: number | null;
  savedRmb: number;
  tokens: number;
  exactCostCalls: number;
};

export type WorkspaceDashboardActuarySummary = {
  days: number;
  totalRuns: number;
  totalTokens: number;
  costRmb: number;
  exactCostCalls: number;
  cacheHitRate: number;
  reworkCostRmb: number;
  reworkWasteRate: number;
  localSilentJobs: number;
  codeRefereeBlocked: number;
  reusedCount: number;
  estimatedSavedRmb: number;
};

export type WorkspaceDashboardCompassMetric = {
  date: string;
  salesAmount: number | null;
  netSalesAmount: number | null;
  salesQty: number | null;
  returnsQty: number | null;
};

export type WorkspaceDashboardCompass = {
  available: boolean;
  yesterday?: WorkspaceDashboardCompassMetric;
  dayBefore?: WorkspaceDashboardCompassMetric;
  salesDeltaPct?: number | null;
  netSalesDeltaPct?: number | null;
  recent7d?: {
    date: string;
    label: string;
    salesAmount: number;
    netSalesAmount: number;
  }[];
  notices: {
    id: string;
    key: string;
    name: string;
    message: string;
  }[];
};

export type WorkspaceDashboardEmployeeSpot = {
  id: string;
  name: string;
  kind: EmployeeProfile["kind"];
  color: EmployeeProfile["color"];
  generation: number;
  accepting: boolean;
  activeTasks: number;
  queuedTasks: number;
  firstPassRate: number;
};

export type WorkspaceDashboardKpi = {
  todayDoneRuns: number;
  activeTasks: number;
  parallelSteps: number;
  waitingSteps: number;
  peakParallelToday: number;
  pendingCount: number;
  reusedToday: number;
  recoveriesToday: number;
  codeChecksToday: number;
  modelChecksToday: number;
  busyEmployees: number;
  queuedEmployees: number;
  idleEmployees: number;
  totalEmployees: number;
};

export type WorkspaceDashboardPayload = {
  generatedAt: string;
  hasWorkspaceData: boolean;
  preferences: WorkspaceDashboardPref;
  preferencesVersion: number;
  kpi: WorkspaceDashboardKpi;
  slots?: { total: number; busy: number };
  pendingActions: WorkspaceDashboardPendingItem[];
  activeGoals: WorkspaceDashboardGoalItem[];
  liveTasks: WorkspaceDashboardLiveTask[];
  recentDeliverables: WorkspaceDashboardDeliverable[];
  dailyTrend: WorkspaceDashboardDailyPoint[];
  actuary7d: WorkspaceDashboardActuarySummary;
  employees: WorkspaceDashboardEmployeeSpot[];
  compass: WorkspaceDashboardCompass | null;
};
