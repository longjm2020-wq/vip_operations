import { db, one } from "../../../../../packages/database/src/index.js";
import { canonical, hash, type Context } from "../../core.js";
import { teamPlanSchema, type TeamStep } from "../../../../../packages/contracts/src/assistant-team.js";
import type { TeamExecutionInput } from "./team-executor.js";
import { exclusiveWork } from "./team-dispatch.js";
import { agentFileView, ownedAgentFiles } from "./agent-files.js";

// Scope reusable plans to an exact, self-contained brief. Never import an old
// employee, credential, authorization, output text or execution state.
export function planKey(input: TeamExecutionInput) {
  const ctx = input.employeeContext;
  if (!ctx || ctx.goalId || input.hasConversationContext || input.useKnowledge || ctx.creativeSpec ||
      input.attachmentIds.length || exclusiveWork.test(input.goal) ||
      /最新|新数据|上次|本次重新|重新规划|不复用|今天|本周|明天|昨天|https?:|联网|实时|当前|最近|检索|搜索|调研|外部|重做/u.test(input.goal)) return;
  return hash(canonical({ format: 2, goal: input.goal, ctx, settings: input.settings, model: input.model ?? null }));
}

export function reusablePlan(steps: TeamStep[], summary: string) {
  if (!steps.length || steps.some((s) => s.deliverable !== "text" || s.status !== "DONE" ||
      s.attempts !== 1 || s.jobIds.length || exclusiveWork.test(s.instruction))) return;
  const parsed = teamPlanSchema.safeParse({ summary, steps: steps.map(
    ({ id, title, memberId, instruction, dependencies, difficulty, deliverable, acceptance }) =>
      ({ id, title, memberId, instruction, dependencies, difficulty, deliverable, acceptance })) });
  return parsed.success ? parsed.data : undefined;
}

export async function findPlan(user: string, key: string) {
  // A failure, correction, or rejection of the previous approach suspends reuse.
  const row = await one(db,
    "SELECT id,status,state->'approvedPlan' AS plan,state->>'rating' AS rating FROM public.personal_assistant_team_runs WHERE user_id=$1::bigint AND state->>'planKey'=$2 AND created_at>now()-interval '30 days' AND status IN ('DONE','FAILED','NEEDS_USER') ORDER BY created_at DESC,id DESC LIMIT 1",
    user,key);
  if (!row || row.status !== "DONE" || row.rating === "reject" || !row.plan) return;
  const result = teamPlanSchema.safeParse(row.plan);
  if (result.success) return { id: row.id as string, plan: result.data };
}

export type ImageReceipt = { key: string; fileId: string; stepId: string };
export function imageKey(input: TeamExecutionInput, digest: string) {
  const ctx = input.employeeContext!;
  return hash(canonical({ format: 1, digest, profile: ctx.employees[0],
    spec: ctx.creativeSpec ?? null, model: input.model ?? null }));
}
export async function findImage(c: Context, key: string) {
  const row = await one(db, "SELECT r.state->>'rating' AS rating,item->>'fileId' AS file_id FROM public.personal_assistant_team_runs r CROSS JOIN LATERAL jsonb_array_elements(r.state->'imageReceipts') AS item JOIN public.personal_assistant_team_artifacts a ON a.run_id=r.id AND a.user_id=r.user_id AND a.step_id=item->>'stepId' AND a.status='ACCEPTED' WHERE r.user_id=$1::bigint AND r.status='DONE' AND r.created_at>now()-interval '30 days' AND item->>'key'=$2 AND a.file_ids ? (item->>'fileId') AND jsonb_array_length(a.citations)=0 ORDER BY r.created_at DESC,r.id DESC LIMIT 1", c.actor.id,key);
  if (!row?.file_id || row.rating === "reject") return;
  const [file] = await ownedAgentFiles(c,[row.file_id]);
  if (file.mime.startsWith("image/") && file.source === "generated") return agentFileView(file);
}
