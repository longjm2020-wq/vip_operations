import {
  db,
  one,
  type Tx,
} from "../../../../../packages/database/src/index.js";
import { fail } from "../../core.js";
import { estimateModelCostRmb } from "./token-actuary.js";

export type GoalDispatch = {
  id: string;
  version: number;
  round: number;
  allowance: number;
  urgent: boolean;
  compass?: boolean;
  deadline?: string;
};

// The link, the new employee task and auto-recruitment must commit or roll back together.
export async function attachGoalRound(
  tx: Tx,
  owner: string,
  runId: string,
  goal: GoalDispatch,
  allowance: number,
) {
  const locked = await one(
    tx,
    `UPDATE public.personal_assistant_goals SET active_run_id=$1::uuid,version=version+1,updated_at=now()
 WHERE id=$2::uuid AND user_id=$3::bigint AND version=$4 AND completed=$5 AND deleted_at IS NULL AND status='ACTIVE' AND active_run_id IS NULL AND next_due_at<=now() RETURNING id`,
    runId,
    goal.id,
    owner,
    goal.version,
    goal.round - 1,
  );
  if (!locked) fail("GOAL_CHANGED", "目标已更新，请重新查看");
  await tx.$executeRawUnsafe(
    `INSERT INTO public.personal_assistant_goal_rounds(goal_id,user_id,run_id,round_no,allowance)
 VALUES($1::uuid,$2::bigint,$3::uuid,$4,$5::numeric)`,
    goal.id,
    owner,
    runId,
    goal.round,
    allowance,
  );
}

export async function assertGoalResumable(
  tx: Tx,
  owner: string,
  runId: string,
  goalId?: string,
) {
  if (!goalId) return;
  const live = await one(
    tx,
    `SELECT g.id FROM public.personal_assistant_goals g JOIN public.personal_assistant_goal_rounds a ON a.run_id=g.active_run_id
 WHERE g.id=$1::uuid AND g.user_id=$2::bigint AND g.deleted_at IS NULL AND g.status='ACTIVE' AND g.active_run_id=$3::uuid AND a.used+a.held<a.allowance`,
    goalId,
    owner,
    runId,
  );
  if (!live)
    fail(
      "GOAL_INACTIVE",
      "请在「目标」核对状态和预算，已停止或预算不足的目标无法继续",
    );
}

// A hold survives timeouts, worker restarts and missing usage. It is never displayed as a charge.
export async function reserveGoalModel(
  runId: string,
  owner: string,
  lease: string,
  model: string,
  body: { max_tokens: number },
  minOutputTokens?: number,
  reserveSlot?: (tx: Tx) => Promise<void>,
) {
  // Media is tokenized separately. Avoid treating every byte of a base64 reference as prompt text.
  let media = 0;
  const prompt = JSON.stringify(body, (_key, value) => {
    if (
      typeof value === "string" &&
      value.startsWith("data:") &&
      value.slice(0, 120).includes(";base64,")
    ) {
      media++;
      return "";
    }
    return value;
  });
  const input = Math.ceil(prompt.length / 2) + media * 2048;
  const quote = (output: number) => Math.max(0.01,
    estimateModelCostRmb(model, input, output, 0, input));
  // Serialize adjacent holds on the round row. A denied budget must never spend
  // the employee's call quota, and a denied call slot must not leave a phantom hold.
  const reservation = await db.$transaction(async (tx) => {
    const row = await one(tx,
      `SELECT (a.allowance-a.used-a.held)::text AS remaining
       FROM public.personal_assistant_goal_rounds a
       JOIN public.personal_assistant_goals g ON g.id=a.goal_id AND g.active_run_id=a.run_id
       JOIN public.personal_assistant_team_runs r ON r.id=a.run_id
       WHERE a.run_id=$1::uuid AND a.user_id=$2::bigint AND r.lease_id=$3::uuid
         AND g.status IN ('ACTIVE','PAUSED')
       FOR UPDATE OF a`, runId, owner, lease);
    if (!row) return null;
    const available = Number(row.remaining);
    let output = body.max_tokens;
    if (quote(output) > available) {
      if (!minOutputTokens || minOutputTokens >= output || quote(minOutputTokens) > available)
        return null;
      let low = minOutputTokens;
      while (low < output) {
        const mid = Math.ceil((low + output) / 2);
        if (quote(mid) <= available) low = mid;
        else output = mid - 1;
      }
    }
    const estimate = quote(output);
    const held = await one(tx,
      `UPDATE public.personal_assistant_goal_rounds a SET held=held+$4::numeric,pending=pending+1
       FROM public.personal_assistant_goals g,public.personal_assistant_team_runs r
       WHERE a.run_id=$1::uuid AND a.user_id=$2::bigint AND a.goal_id=g.id AND g.active_run_id=a.run_id AND g.status IN ('ACTIVE','PAUSED')
       AND r.id=a.run_id AND r.lease_id=$3::uuid AND a.used+a.held+$4::numeric<=a.allowance RETURNING a.run_id`,
      runId, owner, lease, estimate);
    if (!held) return null;
    await reserveSlot?.(tx);
    return { output, estimate };
  });
  if (!reservation) return null;
  const { output, estimate } = reservation;
  body.max_tokens = output;
  return async (cost: number) => {
    await db.$executeRawUnsafe(
      `UPDATE public.personal_assistant_goal_rounds SET held=held-$3::numeric,pending=pending-1,used=used+$4::numeric WHERE run_id=$1::uuid AND user_id=$2::bigint`,
      runId,
      owner,
      estimate,
      cost,
    );
  };
}
