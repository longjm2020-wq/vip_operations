import { z } from "zod";
import type { AgentFile } from "./assistant-agent.js";
import type { TeamRunStatus } from "./assistant-team.js";

export const goalCreateSchema = z
  .object({
    id: z.string().uuid(),
    goal: z.string().trim().min(2).max(3000),
    criteria: z.string().trim().max(1000).default(""),
    mode: z.enum(["once", "urgent", "daily", "weekly"]),
    rounds: z.number().int().min(1).max(365).default(1),
    hours: z.number().int().min(1).max(168).optional(),
    budget: z.number().int().min(1).max(10000),
    review: z.boolean().default(false),
    operations: z.enum(["materials", "compass"]).optional(),
    attachmentIds: z.array(z.string().uuid()).max(6).default([]),
    startAt: z.string().datetime().optional(),
  })
  .strict()
  .refine(
    (v) =>
      v.mode === "daily" || v.mode === "weekly"
        ? v.rounds >= 2 && !v.hours
        : v.rounds === 1 &&
          (v.mode === "urgent" ? !!v.hours && !v.startAt : !v.hours),
    "请核对周期、次数和加急时间",
  )
  .refine((v) => !v.operations || v.mode === "daily", "持续经营需要每天推进")
  .refine((v) => v.budget >= v.rounds * 0.5, "每轮至少预留 0.5 元预算");
export type GoalConfig = z.infer<typeof goalCreateSchema>;
export const goalUpdateSchema = z
  .object({
    version: z.number().int().positive(),
    goal: z.string().trim().min(2).max(3000),
    criteria: z.string().trim().max(1000).default(""),
    mode: z.enum(["once", "urgent", "daily", "weekly"]),
    rounds: z.number().int().min(1).max(365).default(1),
    hours: z.number().int().min(1).max(168).optional(),
    budget: z.number().int().min(1).max(10000),
    review: z.boolean().default(false),
    operations: z.enum(["materials", "compass"]).optional(),
    attachmentIds: z.array(z.string().uuid()).max(6).default([]),
    startAt: z.string().datetime().optional(),
    restartActiveRound: z.boolean().default(false),
    resumeAfterSave: z.boolean().default(false),
  })
  .strict()
  .refine(
    (v) =>
      v.mode === "daily" || v.mode === "weekly"
        ? v.rounds >= 2 && !v.hours
        : v.rounds === 1 &&
          (v.mode === "urgent" ? !!v.hours && !v.startAt : !v.hours),
    "请核对周期、次数和加急时间",
  )
  .refine((v) => !v.operations || v.mode === "daily", "持续经营需要每天推进")
  .refine((v) => v.budget >= v.rounds * 0.5, "每轮至少预留 0.5 元预算");
export type GoalUpdateInput = z.infer<typeof goalUpdateSchema>;
export const goalControlSchema = z
  .object({
    action: z.enum([
      "pause",
      "resume",
      "stop",
      "approve",
      "retry",
      "increase",
      "trash",
      "restore",
      "purge",
    ]),
    extra: z.number().int().min(1).max(10000).optional(),
    version: z.number().int().positive(),
  })
  .strict();
export type GoalAction = z.infer<typeof goalControlSchema>["action"];
export type GoalRound = {
  id: string;
  number: number;
  status: TeamRunStatus;
  stage: string;
  paused: boolean;
  allowance: number;
  used: number;
  held: number;
  pending: number;
  steps: number;
  passed: number;
  accepted?: number;
  rejected?: number;
  deliveryMinutes?: number | null;
  createdAt: string;
};
export type AssistantGoal = GoalConfig & {
  status: "ACTIVE" | "PAUSED" | "BLOCKED" | "REVIEW" | "DONE" | "STOPPED";
  nextDueAt: string;
  deadlineAt?: string;
  completed: number;
  version: number;
  activeId?: string;
  deletedAt?: string;
  attachments?: AgentFile[];
  note: string;
  history: GoalRound[];
};

export type GoalDelivery = {
  id: string;
  runId: string;
  stepId: string;
  title: string;
  createdAt: string;
};
