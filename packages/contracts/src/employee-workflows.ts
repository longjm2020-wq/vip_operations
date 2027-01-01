import { z } from "zod";
import { employeeReviewModes } from "./assistant-employees.js";

export const workflowDraft = z
  .object({
    name: z.string().trim().min(1).max(48),
    goal: z.string().trim().min(2).max(8000),
    employeeId: z.string().uuid().optional(),
    mode: z.enum(employeeReviewModes),
  })
  .strict();
export const workflowRef = z
  .object({ id: z.string().uuid(), revision: z.number().int().positive() })
  .strict();
export const workflowSave = workflowDraft.extend({
  ref: workflowRef.optional(),
});
export type WorkflowDraft = z.infer<typeof workflowDraft>;
export type SavedWorkflow = WorkflowDraft & {
  ref: z.infer<typeof workflowRef>;
};
export type WorkflowStats = {
  runs: number;
  qualified: number;
  firstPass: number;
  accepted: number;
  rejected: number;
  seconds: number;
  calls: number;
  reported: number;
  cny: number;
  usd: number;
  estimatedRmb: number;
  estimates: number;
  incomplete: number;
};
export type WorkflowLibrary = {
  saved: SavedWorkflow[];
  learned: (WorkflowDraft & {
    runId: string;
    steps: number;
    accepted: boolean;
  })[];
  comparisons: {
    name: string;
    employeeId: string;
    from: number;
    to: number;
    pairs: number;
    before: number;
    after: number;
    callDelta: number;
  }[];
  routes: { name: string; stats: WorkflowStats }[];
  versions: {
    employeeId: string;
    name: string;
    version: number;
    stats: WorkflowStats;
  }[];
};
