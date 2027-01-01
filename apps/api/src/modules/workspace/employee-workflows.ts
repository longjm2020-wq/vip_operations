import { randomUUID } from "node:crypto";
import {
  db,
  one,
  rows,
  type Row,
} from "../../../../../packages/database/src/index.js";
import {
  workflowDraft,
  workflowRef,
  workflowSave,
  type WorkflowLibrary,
  type WorkflowStats,
} from "../../../../../packages/contracts/src/employee-workflows.js";
import { fail, parse, type Context } from "../../core.js";
import { requireAssistant } from "./assistant-memory.js";

export async function saveWorkflow(c: Context, raw: unknown) {
  requireAssistant(c);
  const { ref, employeeId, name, goal, mode } = parse(workflowSave, raw);
  const user = c.actor.id;
  return db.$transaction(async (tx) => {
    if (
      employeeId &&
      !(await one(
        tx,
        `SELECT id FROM public.personal_assistant_employees
      WHERE id=$1::uuid AND user_id=$2::bigint AND NOT archived`,
        employeeId,
        user,
      ))
    )
      fail("NOT_FOUND", "请选择本人在职员工", 404);
    const values = [
      user,
      ref?.id ?? randomUUID(),
      name,
      goal,
      employeeId ?? null,
      mode,
    ];
    if (!ref) {
      await one(
        tx,
        "SELECT id FROM public.users WHERE id=$1::bigint FOR UPDATE",
        user,
      );
      const count = await one(
        tx,
        "SELECT count(*)::int AS n FROM public.personal_assistant_employee_workflows WHERE user_id=$1::bigint",
        user,
      );
      if (count!.n >= 60) fail("LIMIT", "最多保存 60 个个人流程", 409);
    }
    const row = ref
      ? await one(
          tx,
          `UPDATE public.personal_assistant_employee_workflows
      SET name=$3,goal=$4,employee_id=$5::uuid,review_mode=$6,revision=revision+1,updated_at=now()
      WHERE user_id=$1::bigint AND id=$2::uuid AND revision=$7 RETURNING id,revision`,
          ...values,
          ref.revision,
        )
      : await one(
          tx,
          `INSERT INTO public.personal_assistant_employee_workflows(user_id,id,name,goal,employee_id,review_mode)
        VALUES($1::bigint,$2::uuid,$3,$4,$5::uuid,$6) RETURNING id,revision`,
          ...values,
        );
    if (!row) fail("CONFLICT", "工作流已被修改或移除，请重新打开工作流库", 409);
    return row;
  });
}

export async function removeWorkflow(c: Context, raw: unknown) {
  requireAssistant(c);
  const { id, revision } = parse(workflowRef, raw);
  const row = await one(
    db,
    `DELETE FROM public.personal_assistant_employee_workflows
    WHERE user_id=$1::bigint AND id=$2::uuid AND revision=$3 RETURNING id`,
    c.actor.id,
    id,
    revision,
  );
  if (!row) fail("CONFLICT", "工作流已被修改或移除，请重新打开工作流库", 409);
  return row;
}

function emptyStats(): WorkflowStats {
  return {
    runs: 0,
    qualified: 0,
    firstPass: 0,
    accepted: 0,
    rejected: 0,
    seconds: 0,
    calls: 0,
    reported: 0,
    cny: 0,
    usd: 0,
    estimatedRmb: 0,
    estimates: 0,
    incomplete: 0,
  };
}

// Include failed and rejected work in cost. A partial receipt must never become
// a per-delivery figure, even when the other jobs in the cohort are fully metered.
export function addOutcome(stats: WorkflowStats, row: Row) {
  stats.runs++;
  if (row.status === "DONE" && row.rating !== "reject") {
    stats.qualified++;
    if (row.first_pass) stats.firstPass++;
    if (row.rating === "accept") stats.accepted++;
    stats.seconds += Math.max(0, Number(row.seconds) || 0);
  }
  if (row.rating === "reject") stats.rejected++;
  const calls = Math.max(row.model_calls || 0, row.calls || 0);
  const receipts = row.receipts;
  stats.calls += calls;
  stats.reported += receipts?.calls || 0;
  stats.cny += receipts?.cny || 0;
  stats.usd += receipts?.usd || 0;
  stats.estimatedRmb += receipts?.estimatedRmb || 0;
  stats.estimates += receipts?.estimates || 0;
  if (
    !calls ||
    receipts?.calls !== calls ||
    row.exact !== calls ||
    receipts?.estimates ||
    !Number.isFinite(receipts?.cny) ||
    !Number.isFinite(receipts?.usd)
  )
    stats.incomplete++;
}

// Use only matching self-contained briefs with the same reviewer policy.
// Take the latest execution per version and brief so a frequently repeated
// prompt cannot dominate the comparison. Never return historical prompt keys.
export function compareVersions(
  history: Row[],
): WorkflowLibrary["comparisons"] {
  const staff = new Map<string, Map<number, Map<string, Row>>>();
  for (const row of history) {
    if (
      !row.benchmark ||
      !row.employee_id ||
      !row.version ||
      row.status === "NEEDS_USER"
    )
      continue;
    const versions =
      staff.get(row.employee_id) ?? new Map<number, Map<string, Row>>();
    const briefs = versions.get(Number(row.version)) ?? new Map<string, Row>();
    if (!briefs.has(row.benchmark)) briefs.set(row.benchmark, row);
    versions.set(Number(row.version), briefs);
    staff.set(row.employee_id, versions);
  }
  const comparisons: WorkflowLibrary["comparisons"] = [];
  const pass = (r: Row) =>
    Number(
      r.status === "DONE" && r.rating !== "reject" && r.first_pass === true,
    );
  for (const [employeeId, versions] of staff) {
    const [to, from] = [...versions.keys()].sort((a, b) => b - a);
    if (!from) continue;
    let before = 0,
      after = 0,
      callDelta = 0,
      pairs = 0,
      name = "";
    for (const [key, next] of versions.get(to)!) {
      const prev = versions.get(from)!.get(key);
      if (!prev) continue;
      name = next.employee;
      pairs++;
      before += pass(prev);
      after += pass(next);
      callDelta += next.model_calls - prev.model_calls;
    }
    if (pairs)
      comparisons.push({
        employeeId,
        name,
        from,
        to,
        before,
        after,
        pairs,
        callDelta,
      });
  }
  return comparisons;
}

export async function readWorkflows(c: Context): Promise<WorkflowLibrary> {
  requireAssistant(c);
  const user = c.actor.id;
  const saved = await rows(
    db,
    `SELECT id,revision,name,goal,employee_id,review_mode
    FROM public.personal_assistant_employee_workflows WHERE user_id=$1::bigint ORDER BY updated_at DESC`,
    user,
  );
  const history = await rows(
    db,
    `SELECT r.id,r.status,t.model_calls,t.employee_id,t.origin,
      r.state->>'rating' AS rating, r.state->>'planKey' AS key,
      r.state#>>'{dispatchInfo,plan}' AS route,r.state#>>'{dispatchInfo,mode}' AS mode,
      r.input#>>'{employeeContext,employees,0,profile,name}' AS employee,
      r.input#>>'{employeeContext,employees,0,version}' AS version,
      CASE WHEN t.origin='direct' AND (r.state ? 'planKey' OR r.state#>>'{dispatchInfo,plan}'='direct')
            AND r.input->'attachmentIds'='[]'::jsonb AND coalesce(r.input->>'conversationContext','')=''
            AND NOT (r.input->'employeeContext' ? 'creativeSpec') AND NOT (r.input->'employeeContext' ? 'goalId')
            AND r.input->>'goal' !~ '最新|今天|昨天|明天|近期|本周|上周|上次|联网|实时|检索|调研|搜索'
        THEN jsonb_build_array(r.input->>'goal',r.state#>>'{dispatchInfo,mode}',r.input->'model')::text
        END AS benchmark,
      CASE WHEN r.state ? 'approvedPlan' THEN r.input->>'goal' END AS goal,
      jsonb_array_length(r.state#>'{approvedPlan,steps}') AS steps,
      jsonb_array_length(r.state->'steps')>0 AND NOT EXISTS (
        SELECT 1 FROM jsonb_array_elements(r.state->'steps') s
        WHERE s->>'attempts' IS DISTINCT FROM '1' OR s->>'status' IS DISTINCT FROM 'DONE') AS first_pass,
      (r.state#>>'{tokenLedger,calls}')::int AS calls,
      (r.state#>>'{tokenLedger,exactCostCalls}')::int AS exact,
      r.state#>'{tokenLedger,receipts}' AS receipts,
      extract(epoch FROM r.updated_at-r.created_at)::float8 AS seconds
    FROM public.personal_assistant_team_runs r JOIN public.personal_assistant_employee_tasks t
      ON t.run_id=r.id AND t.user_id=r.user_id
    WHERE r.user_id=$1::bigint AND r.created_at>now()-interval '30 days'
      AND r.status IN ('DONE','FAILED','NEEDS_USER') AND r.state ? 'dispatchInfo'
    ORDER BY r.created_at DESC,r.id DESC LIMIT 300`,
    user,
  );
  const learned: WorkflowLibrary["learned"] = [];
  const routes = new Map<string, WorkflowStats>();
  const versions = new Map<string, WorkflowLibrary["versions"][number]>();
  const seen = new Set<string>();
  for (const row of history) {
    if (row.key && !seen.has(row.key)) {
      seen.add(row.key);
      if (
        row.steps &&
        row.status === "DONE" &&
        row.rating !== "reject" &&
        learned.length < 30
      ) {
        const draft = workflowDraft.safeParse({
          name: row.goal?.slice(0, 36),
          goal: row.goal,
          mode: row.mode,
          employeeId: row.origin === "direct" ? row.employee_id : undefined,
        });
        if (draft.success)
          learned.push({
            ...draft.data,
            runId: row.id,
            steps: row.steps,
            accepted: row.rating === "accept",
          });
      }
    }
    if (row.status === "NEEDS_USER") continue;
    const route =
      row.route === "direct"
        ? "免规划直达"
        : row.route === "reuse"
          ? "复用工作流"
          : "模型规划";
    const stats = routes.get(route) ?? emptyStats();
    addOutcome(stats, row);
    routes.set(route, stats);
    if (row.origin === "direct" && row.employee_id && row.version) {
      const key = row.employee_id + "/" + row.version;
      const version = versions.get(key) ?? {
        employeeId: row.employee_id,
        name: row.employee,
        version: Number(row.version),
        stats: emptyStats(),
      };
      addOutcome(version.stats, row);
      versions.set(key, version);
    }
  }
  return {
    saved: saved.map((r) => ({
      ref: { id: r.id, revision: r.revision },
      name: r.name,
      goal: r.goal,
      employeeId: r.employee_id ?? undefined,
      mode: r.review_mode,
    })),
    comparisons: compareVersions(history),
    learned,
    routes: [...routes].map(([name, stats]) => ({ name, stats })),
    versions: [...versions.values()].sort(
      (a, b) =>
        a.employeeId.localeCompare(b.employeeId) || b.version - a.version,
    ),
  };
}
