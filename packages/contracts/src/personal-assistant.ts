import { z } from "zod";
import { agentModelId, type AgentFile } from "./assistant-agent.js";
import { screenContextSchema } from "./assistant-page.js";
import type { AssistantWebCommand } from "./assistant-web-command.js";
import {
  workspaceScheduleSchema,
  type WorkspaceActor,
  type WorkspaceSchedule,
} from "./personal-workspace.js";

export function canUsePersonalAssistant(actor: WorkspaceActor) {
  const p = actor.permissions;
  return (
    (p.includes("analytics.read") && p.includes("analytics.manage")) ||
    (p.includes("product.read") && p.includes("product.update")) ||
    (p.includes("selection.read") && p.includes("selection.manage"))
  );
}
export const assistantSendSchema = z
  .object({
    message: z.string().trim().min(1).max(4000),
    version: z.number().int().min(0),
    requestId: z.string().uuid(),
    includePersonalContext: z.boolean(),
    includeMemory: z.boolean().default(false),
    model: z.union([agentModelId,z.literal("auto")]).optional(),
    imageModel: agentModelId.optional(),
    attachmentIds: z.array(z.string().uuid()).max(6).default([]),
    webSearch: z.boolean().default(false),
    autoExecution: z.literal(true).optional(),
    explicitChat: z.literal(true).optional(),
    desktopDeviceId: z.string().uuid().optional(),
    desktopExecutionMode: z.enum(["dry_run", "guide", "background", "drive"]).optional(),
    nativeDesktopDeviceId: z.string().uuid().optional(),
    // Smart mode binds consent to one device. Absence keeps older clients compatible.
    confirmedDesktopId: z.union([z.string().uuid(),z.literal(false)]).optional(),
    browserExecution: z.literal(true).optional(),
    webOpenResult: z
      .enum(["opened", "requested", "blocked", "pending", "embedded"])
      .optional(),
    screenContext: screenContextSchema.optional(),
  })
  .strict()
  .refine((v) => !v.explicitChat || !(v.autoExecution || v.desktopDeviceId || v.browserExecution || v.webOpenResult), "普通对话不能同时指定操作目标")
  .refine((v) => !v.nativeDesktopDeviceId || (v.autoExecution && v.desktopDeviceId === v.nativeDesktopDeviceId), "本机快捷指令需明确选择当前设备")
  .refine(
    (v) => !(v.browserExecution && (v.desktopDeviceId || v.autoExecution)),
    "独立浏览器与电脑操作只能选择一处执行",
  );
const scheduleDraft = z
  .object({
    title: z.string(),
    date: z.string(),
    startTime: z.string(),
    endTime: z.string(),
    note: z.string(),
  })
  .strict()
  .refine(
    (event) =>
      workspaceScheduleSchema.safeParse({
        ...event,
        id: "00000000-0000-4000-8000-000000000000",
      }).success,
    "日程日期或时间无效",
  );
export const assistantAnswerSchema = z
  .object({
    text: z.string().trim().min(1).max(48000),
    schedules: z.array(scheduleDraft).max(8),
    tools: z.array(z.string().max(50)).max(6),
  })
  .strict();
export type AssistantTraceStepStatus =
  | "pending"
  | "in_progress"
  | "done"
  | "skipped";
export type AssistantTraceStepKind = "routine" | "key" | "tool";
export type AssistantTraceStep = {
  title: string;
  detail?: string;
  status: AssistantTraceStepStatus;
  durationMs?: number;
  kind?: AssistantTraceStepKind;
};
export type AssistantExecutionTrace = {
  summary: string;
  focus?: string;
  durationMs: number;
  reasoning?: string;
  steps: AssistantTraceStep[];
};
export type AssistantChromeScreenshot = {
  dataUrl: string;
  caption: string;
  url?: string;
};
export type AssistantChromeDiagnostics = {
  mode: "standalone" | "autoconnect";
  chromeVersion?: string;
  consoleErrors: number;
  consoleWarnings: number;
  failedRequests: number;
  totalRequests: number;
  performanceScore?: number;
  lcpMs?: number;
  loadMs?: number;
};
export type AssistantMessage = {
  id: string;
  /** Latest submission when a failed desktop copy resumes the original user turn. */
  attemptId?: string;
  role: "user" | "assistant";
  text: string;
  createdAt: string;
  schedules?: WorkspaceSchedule[];
  tools?: string[];
  responseModel?: string;
  notice?: string;
  attachments?: AgentFile[];
  jobIds?: string[];
  citations?: { title: string; url: string }[];
  navigation?: string;
  webNavigation?: AssistantWebCommand;
  chromeScreenshots?: AssistantChromeScreenshot[];
  chromeDiagnostics?: AssistantChromeDiagnostics;
  desktopTaskId?: string;
  browserTaskId?: string;
  teamRunId?: string;
  taskEngineRunId?: string;
  source?: "voice" | "team";
  voiceSessionId?: string;
  evidence?: AssistantEvidence[];
  actions?: AssistantAction[];
  memorySuggestions?: { title: string; content: string }[];
  trace?: AssistantExecutionTrace;
};
export const assistantMemoryEntrySchema = z
  .object({
    id: z.string().uuid(),
    title: z.string().trim().min(1).max(40),
    content: z.string().trim().min(1).max(500),
  })
  .strict();
export const assistantMemoryMaxEntries = 80;
export const assistantMemorySaveSchema = z
  .object({
    version: z.number().int().min(0),
    entries: z.array(assistantMemoryEntrySchema).max(assistantMemoryMaxEntries),
  })
  .strict()
  .refine(
    (value) =>
      new Set(value.entries.map((entry) => entry.id)).size ===
      value.entries.length,
    "记忆标识重复",
  );
export type AssistantMemoryEntry = z.infer<typeof assistantMemoryEntrySchema>;
export type AssistantMemory = {
  version: number;
  entries: AssistantMemoryEntry[];
};
export const assistantSyncKinds = ["jushuitan", "compass"] as const;
export type AssistantSyncKind = (typeof assistantSyncKinds)[number];
export const assistantActionLabels: Record<AssistantSyncKind, string> = {
  jushuitan: "同步聚水潭库存",
  compass: "更新罗盘报表",
};
export type AssistantAction = {
  id: string;
  kind: AssistantSyncKind;
  title: string;
  status:
    "PROPOSED" | "SUBMITTING" | "SUBMITTED" | "FAILED" | "EXPIRED" | "CANCELED";
  note: string;
  href: string;
  jobId?: string;
  canExecute?: boolean;
};
export type AssistantEvidenceDailyPoint = {
  date: string;
  salesAmount: number;
  netSalesAmount: number;
  salesQty: number;
  returnsQty: number;
};
export type AssistantEvidence = {
  id: string;
  title: string;
  summary: string;
  ok: boolean;
  at: string;
  href?: string;
  rows?: { label: string; value: string; href?: string }[];
  dailyTrend?: AssistantEvidenceDailyPoint[];
};
export function canRunAssistantSync(
  actor: WorkspaceActor,
  kind: AssistantSyncKind,
) {
  return kind === "compass"
    ? actor.permissions.includes("analytics.manage")
    : actor.permissions.includes("inventory.adjust") &&
        !!actor.roleCodes?.includes("SUPER_ADMIN");
}
export type AssistantThreadSummary = {
  id: string;
  title: string;
  summary: string;
  messageCount: number;
  updatedAt: string;
};
export type AssistantConversation = {
  ready: boolean;
  supportsDesktopConfirmation?: boolean;
  availabilityMessage: string;
  model: string;
  version: number;
  state: "IDLE" | "PENDING" | "FAILED";
  error: string;
  activeThreadId?: string;
  summary?: string;
  messages: AssistantMessage[];
};

export type WorkspaceHealthStatus = "healthy" | "degraded" | "offline";
export type WorkspaceHealthItem = {
  key: "subscription" | "voice" | "desktop" | "relay";
  label: string;
  status: WorkspaceHealthStatus;
  summary: string;
  actionLabel?: string;
  actionHref?: string;
};
export type WorkspaceHealthReport = {
  overall: WorkspaceHealthStatus;
  checkedAt: string;
  latestDesktopVersion?: string;
  items: WorkspaceHealthItem[];
};
