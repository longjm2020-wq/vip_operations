import { randomUUID } from "node:crypto";
import { HttpException } from "@nestjs/common";
import { z } from "zod";
import {
  db,
  one,
  rows,
  type Row,
  type Tx,
} from "../../../../../packages/database/src/index.js";
import {
  goalCreateSchema,
  goalUpdateSchema,
  goalControlSchema,
  type AssistantGoal,
  type GoalConfig,
  type GoalDelivery,
} from "../../../../../packages/contracts/src/assistant-goals.js";
import type { AgentFile } from "../../../../../packages/contracts/src/assistant-agent.js";
import { canonical, hash, fail, parse, requirePermission, type Context } from "../../core.js";
import { runWithAiUser } from "../../ai-user-context.js";
import { operationInstructions } from "./goal-operations.js";
import { assistantPublicText } from "../../../../../packages/contracts/src/ai-presentation.js";
import { requireAssistant } from "./assistant-memory.js";
import { createEmployeeTask } from "./assistant-employees.js";
import { ownedAgentFiles } from "./agent-files.js";
import { cancelLockedTeamRun } from "./assistant-team.js";

const iso = (d: Date | string) => new Date(d).toISOString();
const isLive = (status: string) =>
  ["QUEUED", "PLANNING", "RUNNING", "REVIEWING"].includes(status);

export async function createGoal(c: Context, input: unknown) {
  requireAssistant(c);
  const body = parse(goalCreateSchema, input),
    fingerprint = hash(canonical(body));
  const previous = await one(
    db,
    "SELECT request_hash FROM public.personal_assistant_goals WHERE id=$1::uuid AND user_id=$2::bigint",
    body.id,
    c.actor.id,
  );
  if (previous?.request_hash === fingerprint) return { id: body.id };
  if (body.operations === "compass") requirePermission(c.actor,"analytics.read");
  if (body.attachmentIds.length) await ownedAgentFiles(c, body.attachmentIds);
  const saved = await one(
    db,
    `INSERT INTO public.personal_assistant_goals AS g(id,user_id,request_hash,config,next_due_at,deadline_at)
 VALUES($1::uuid,$2::bigint,$3,$4::jsonb,GREATEST(now(),$5::timestamptz),now()+$6::integer*interval '1 hour')
 ON CONFLICT (id) DO UPDATE SET request_hash=g.request_hash WHERE g.user_id=excluded.user_id AND g.request_hash=excluded.request_hash RETURNING id`,
    body.id,
    c.actor.id,
    fingerprint,
    JSON.stringify(body),
    body.startAt || null,
    body.hours || null,
  );
  if (!saved) fail("GOAL_CONFLICT", "目标标识已使用，请刷新重试");
  return { id: body.id };
}

// Compact owner-only inbox. Never send report contents to the conversation.
export async function operatingNotices(c:Context){
  requireAssistant(c);
  const records=await rows(db,`SELECT g.id,g.version,g.status,g.completed,left(g.config->>'goal',100) AS goal,
    r.status AS task_status
    FROM public.personal_assistant_goals g
    LEFT JOIN public.personal_assistant_team_runs r ON r.id=g.active_run_id AND r.user_id=g.user_id
    WHERE g.user_id=$1::bigint AND g.deleted_at IS NULL AND g.config->>'operations' IN ('materials','compass')
      AND (g.status IN ('BLOCKED','REVIEW','DONE') OR
        (g.status='ACTIVE' AND (r.status IN ('FAILED','NEEDS_USER') OR (g.active_run_id IS NULL AND g.completed>0))))
    ORDER BY (g.status IN ('REVIEW','BLOCKED') OR COALESCE(r.status IN ('FAILED','NEEDS_USER'),false)) DESC,
      g.updated_at DESC LIMIT 12`,c.actor.id);
  return records.map(row=>({
    id:row.id,
    key:[row.id,row.version,row.status,row.task_status].join("-"),
    name:assistantPublicText(row.goal).slice(0,36),
    message: row.status==="BLOCKED"?"派单暂停，请核对":
      row.status==="REVIEW"?"本轮成果待你确认":
      row.status==="DONE"?"期末成果已验收":
      row.task_status==="FAILED"?"执行失败，请核对":
      row.task_status==="NEEDS_USER"?"需要补充资料":
      "第"+row.completed+"轮"+(row.completed%7===0?"周报":"日报")+"成果已验收",
  }));
}

export async function listGoals(
  c: Context,
  options: { trashed?: boolean } = {},
): Promise<AssistantGoal[]> {
  requireAssistant(c);
  const trashed = Boolean(options.trashed);
  const goals = await rows(
    db,
    `SELECT g.*, COALESCE(history.rounds,'[]'::jsonb) AS history
 FROM public.personal_assistant_goals g LEFT JOIN LATERAL (
 SELECT jsonb_agg(jsonb_build_object('id',a.run_id,'number',a.round_no,'createdAt',a.created_at,
 'allowance',a.allowance,'used',a.used,'held',a.held,'pending',a.pending,
 'paused',t.paused,'status',r.status,'stage',r.stage,
 'accepted',delivery.accepted,'rejected',delivery.rejected,
 'deliveryMinutes',CASE WHEN r.status='DONE' AND delivery.last_at IS NOT NULL THEN greatest(0,ceil(extract(epoch from (delivery.last_at-a.created_at))/60)) END,
 'steps',jsonb_array_length(COALESCE(r.state->'steps','[]'::jsonb)),
 'passed',(SELECT count(*) FROM jsonb_array_elements(r.state->'steps') s WHERE s->>'status'='DONE')) ORDER BY a.round_no DESC, a.created_at DESC) AS rounds
 FROM public.personal_assistant_goal_rounds a
 JOIN public.personal_assistant_team_runs r ON r.id=a.run_id AND r.user_id=a.user_id
 JOIN public.personal_assistant_employee_tasks t ON t.run_id=a.run_id AND t.user_id=a.user_id
 LEFT JOIN LATERAL (
   SELECT count(*) FILTER (WHERE f.status='ACCEPTED') AS accepted,
    count(*) FILTER (WHERE f.status='REJECTED') AS rejected,
    max(f.created_at) FILTER (WHERE f.status='ACCEPTED') AS last_at
   FROM public.personal_assistant_team_artifacts f WHERE f.run_id=a.run_id AND f.user_id=a.user_id
 ) delivery ON true
 WHERE a.goal_id=g.id AND a.user_id=g.user_id) history ON true
 WHERE g.user_id=$1::bigint AND ${
   trashed ? "g.deleted_at IS NOT NULL" : "g.deleted_at IS NULL"
 } ORDER BY ${
   trashed
     ? "g.deleted_at DESC,g.created_at DESC"
     : "(g.status IN ('DONE','STOPPED')),g.created_at DESC"
 }`,
    c.actor.id,
  );
  const parsed = goals.map((g) => ({
    row: g,
    config: goalCreateSchema.parse(g.config),
  }));
  const fileIds = [
    ...new Set(parsed.flatMap((item) => item.config.attachmentIds)),
  ];
  const fileMap = new Map<string, AgentFile>();
  if (fileIds.length) {
    const fileRows = await rows(
      db,
      `SELECT id, name, mime, size, source, metadata, created_at
       FROM public.personal_assistant_files
       WHERE user_id=$1::bigint AND id=ANY($2::uuid[])`,
      c.actor.id,
      fileIds,
    );
    for (const r of fileRows) {
      fileMap.set(r.id, {
        id: r.id,
        name: r.name,
        mime: r.mime,
        size: Number(r.size),
        source: r.source === "generated" ? "generated" : "upload",
        createdAt: iso(r.created_at),
        note: r.metadata?.note || undefined,
        duration: r.metadata?.duration,
      });
    }
  }
  return parsed.map(({ row: g, config }) => ({
    ...config,
    version: g.version,
    completed: g.completed,
    status: g.status,
    nextDueAt: iso(g.next_due_at),
    deadlineAt: g.deadline_at ? iso(g.deadline_at) : undefined,
    ...(g.deleted_at ? { deletedAt: iso(g.deleted_at) } : {}),
    attachments: config.attachmentIds
      .map((id) => fileMap.get(id))
      .filter((item): item is AgentFile => Boolean(item)),
    note: g.note,
    activeId: g.active_run_id || undefined,
    history: g.history,
  }));
}

export async function updateGoal(c: Context, id: string, input: unknown) {
  requireAssistant(c);
  parse(z.string().uuid(), id);
  const body = parse(goalUpdateSchema, input);
  if (body.operations === "compass")
    requirePermission(c.actor, "analytics.read");
  if (body.attachmentIds.length) await ownedAgentFiles(c, body.attachmentIds);
  let restarted = false;
  await db.$transaction(async (tx) => {
    const g = await one(
      tx,
      "SELECT * FROM public.personal_assistant_goals WHERE id=$1::uuid AND user_id=$2::bigint FOR UPDATE",
      id,
      c.actor.id,
    );
    if (!g) fail("NOT_FOUND", "目标不存在", 404);
    if (g.deleted_at)
      fail("GOAL_STATE", "回收站中的目标请先恢复后再编辑");
    if (g.version !== body.version)
      fail("GOAL_CHANGED", "目标状态已变化，请刷新后再保存");
    const run = g.active_run_id
      ? await one(
          tx,
          "SELECT status FROM public.personal_assistant_team_runs WHERE id=$1::uuid AND user_id=$2::bigint FOR UPDATE",
          g.active_run_id,
          c.actor.id,
        )
      : null;
    const wasActive = Boolean(g.active_run_id && run && run.status !== "DONE");
    const willRestart = Boolean(body.restartActiveRound && wasActive);
    if (body.rounds < g.completed) {
      fail("GOAL_ROUNDS", `总轮数不能少于已完成的 ${g.completed} 轮`);
    }
    if (
      g.active_run_id &&
      !willRestart &&
      g.status !== "STOPPED" &&
      body.rounds < g.completed + 1
    ) {
      fail(
        "GOAL_ROUNDS",
        `当前正在进行第 ${g.completed + 1} 轮，总轮数至少需要 ${g.completed + 1} 轮（或勾选重新派单）`,
      );
    }
    const consumedRow = await one(
      tx,
      `SELECT COALESCE(sum(round(used*10000)+round(held*10000)),0)::bigint AS consumed
       FROM public.personal_assistant_goal_rounds
       WHERE goal_id=$1::uuid AND user_id=$2::bigint`,
      g.id,
      c.actor.id,
    );
    const consumedUnits = Number(consumedRow?.consumed || 0);
    if (body.budget * 10000 < consumedUnits) {
      fail(
        "GOAL_BUDGET",
        `总预算不能低于已产生金额（约 ¥${(consumedUnits / 10000).toFixed(2)}）`,
      );
    }
    const nextConfig = goalCreateSchema.parse({
      id: g.id,
      goal: body.goal,
      criteria: body.criteria,
      mode: body.mode,
      rounds: body.rounds,
      ...(body.hours ? { hours: body.hours } : {}),
      budget: body.budget,
      review: body.review,
      ...(body.operations ? { operations: body.operations } : {}),
      attachmentIds: body.attachmentIds,
      ...(body.startAt ? { startAt: body.startAt } : {}),
    });
    let nextActiveRunId: string | null = g.active_run_id || null;
    let nextStatus: AssistantGoal["status"] = g.status;
    let nextNote: string = g.note || "";
    if (willRestart) {
      if (run && isLive(run.status)) {
        await cancelLockedTeamRun(tx, c, g.active_run_id);
      }
      nextActiveRunId = null;
      nextNote = "";
      if (nextStatus !== "PAUSED" || body.resumeAfterSave) {
        nextStatus = "ACTIVE";
      }
      restarted = true;
    } else if (
      body.resumeAfterSave &&
      ["PAUSED", "BLOCKED", "STOPPED"].includes(nextStatus)
    ) {
      if (nextActiveRunId && run && isLive(run.status)) {
        await tx.$executeRawUnsafe(
          "UPDATE public.personal_assistant_employee_tasks SET paused=false WHERE run_id=$1::uuid AND user_id=$2::bigint",
          nextActiveRunId,
          c.actor.id,
        );
      }
      if (nextStatus === "STOPPED") {
        nextActiveRunId = null;
      }
      nextStatus = "ACTIVE";
      nextNote = "";
    } else if (nextStatus === "DONE" && nextConfig.rounds > g.completed) {
      nextActiveRunId = null;
      nextStatus = "ACTIVE";
      nextNote = "";
    }
    const resetDueToNow =
      willRestart ||
      (g.completed === 0 && !nextActiveRunId) ||
      (g.status === "DONE" && nextStatus === "ACTIVE") ||
      (g.status === "STOPPED" && nextStatus === "ACTIVE");
    const params: unknown[] = [
      g.id,
      JSON.stringify(nextConfig),
      nextActiveRunId,
      nextStatus,
      nextNote,
      c.actor.id,
    ];
    let nextDueExpr = resetDueToNow ? "now()" : "next_due_at";
    if (body.startAt) {
      params.push(body.startAt);
      nextDueExpr = `GREATEST(now(), $${params.length}::timestamptz)`;
    }
    let deadlineExpr = "NULL";
    if (nextConfig.mode === "urgent") {
      params.push(nextConfig.hours ?? null);
      deadlineExpr = `now() + $${params.length}::integer * interval '1 hour'`;
    }
    await tx.$executeRawUnsafe(
      `UPDATE public.personal_assistant_goals
       SET config=$2::jsonb,
           active_run_id=$3::uuid,
           status=$4,
           note=$5,
           next_due_at=${nextDueExpr},
           deadline_at=${deadlineExpr},
           version=version+1,
           updated_at=now()
       WHERE id=$1::uuid AND user_id=$6::bigint`,
      ...params,
    );
  });
  return { id, restarted };
}

// Only send an index for navigating across rounds. Files, citations and content
// still go through the owner-scoped task view for the selected round.
export async function goalDeliveries(c: Context, id: string): Promise<GoalDelivery[]> {
  requireAssistant(c);
  parse(z.string().uuid(), id);
  const records = await rows(db,
    `SELECT a.id, a.run_id, a.step_id, left(a.title,180) AS title, a.created_at
     FROM public.personal_assistant_goal_rounds r
     JOIN public.personal_assistant_team_artifacts a ON a.run_id=r.run_id AND a.user_id=r.user_id
     WHERE r.goal_id=$1::uuid AND r.user_id=$2::bigint AND a.status='ACCEPTED'
     ORDER BY a.created_at, a.id`, id, c.actor.id);
  return records.map((a) => ({
    id: a.id, runId: a.run_id, stepId: a.step_id,
    title: assistantPublicText(a.title), createdAt: iso(a.created_at),
  }));
}

// Anchor to the intended time, skipping missed slots instead of creating a burst of paid catch-up runs.
export function nextSlot(due: Date, mode: GoalConfig["mode"], now: Date) {
  const period = (mode === "weekly" ? 7 : 1) * 86400000;
  return new Date(
    due.getTime() +
      Math.max(1, Math.floor((now.getTime() - due.getTime()) / period) + 1) *
        period,
  );
}

async function advance(tx: Tx, g: Row) {
  const config = goalCreateSchema.parse(g.config);
  const final = g.completed + 1 >= config.rounds;
  await tx.$executeRawUnsafe(
    `UPDATE public.personal_assistant_goals SET active_run_id=NULL,completed=completed+1,status=$2,
 next_due_at=$3::timestamptz,note='',updated_at=now(),version=version+1 WHERE id=$1::uuid`,
    g.id,
    final ? "DONE" : g.status === "PAUSED" ? "PAUSED" : "ACTIVE",
    nextSlot(new Date(g.next_due_at), config.mode, new Date()),
  );
}
async function change(
  tx: Tx,
  g: Row,
  status: AssistantGoal["status"],
  note = "",
) {
  await tx.$executeRawUnsafe(
    "UPDATE public.personal_assistant_goals SET status=$2,note=$3,version=version+1,updated_at=now() WHERE id=$1::uuid",
    g.id,
    status,
    note,
  );
}

export async function controlGoal(c: Context, id: string, input: unknown) {
  requireAssistant(c);
  parse(z.string().uuid(), id);
  const { action, version, extra } = parse(goalControlSchema, input);
  await db.$transaction(async (tx) => {
    const g = await one(
      tx,
      "SELECT * FROM public.personal_assistant_goals WHERE id=$1::uuid AND user_id=$2::bigint FOR UPDATE",
      id,
      c.actor.id,
    );
    if (!g) fail("NOT_FOUND", "目标不存在", 404);
    if (g.version !== version)
      fail("GOAL_CHANGED", "目标状态已变化，请刷新后再操作");
    const run = g.active_run_id
      ? await one(
          tx,
          "SELECT status,input->'employeeContext' AS staff FROM public.personal_assistant_team_runs WHERE id=$1::uuid AND user_id=$2::bigint FOR UPDATE",
          g.active_run_id,
          c.actor.id,
        )
      : null;
    if (action === "trash") {
      if (g.deleted_at) fail("GOAL_CHANGED", "目标已在回收站中");
      if (run && isLive(run.status)) {
        await cancelLockedTeamRun(tx, c, g.active_run_id);
      }
      await tx.$executeRawUnsafe(
        `UPDATE public.personal_assistant_goals
         SET deleted_at=now(),
             status=CASE WHEN status='ACTIVE' THEN 'PAUSED' ELSE status END,
             version=version+1,
             updated_at=now()
         WHERE id=$1::uuid AND user_id=$2::bigint`,
        g.id,
        c.actor.id,
      );
      return;
    }
    if (action === "restore") {
      if (!g.deleted_at) fail("GOAL_CHANGED", "目标不在回收站中");
      await tx.$executeRawUnsafe(
        `UPDATE public.personal_assistant_goals
         SET deleted_at=NULL,
             version=version+1,
             updated_at=now()
         WHERE id=$1::uuid AND user_id=$2::bigint`,
        g.id,
        c.actor.id,
      );
      return;
    }
    if (action === "purge") {
      if (!g.deleted_at)
        fail("GOAL_STATE", "请先将目标移入回收站后再彻底删除");
      await tx.$executeRawUnsafe(
        "DELETE FROM public.personal_assistant_goals WHERE id=$1::uuid AND user_id=$2::bigint",
        g.id,
        c.actor.id,
      );
      return;
    }
    if (g.deleted_at)
      fail("GOAL_STATE", "回收站中的目标请先恢复后再操作");
    if (["DONE", "STOPPED"].includes(g.status))
      fail("GOAL_CHANGED", "目标状态已变化，请刷新后再操作");
    if (
      action === "increase" &&
      extra &&
      (run
        ? g.status === "ACTIVE" && ["NEEDS_USER", "FAILED"].includes(run.status)
        : g.status === "BLOCKED")
    ) {
      const total = g.config.budget + extra;
      if (total > 10000) fail("GOAL_BUDGET", "总预算不能超过 10000 元");
      if (run) {
        const ceiling = Math.max(
          ...run.staff.employees.map((e: Row) => e.profile.taskBudgetRmb || 8),
        );
        const raised = Math.min(ceiling, run.staff.goalBudgetRmb + extra);
        if (raised <= run.staff.goalBudgetRmb)
          fail(
            "GOAL_BUDGET",
            "已到本轮员工预算上限。如需提高，请先调整员工设置再新建目标。",
          );
        await tx.$executeRawUnsafe(
          "UPDATE public.personal_assistant_goal_rounds SET allowance=$2::numeric WHERE run_id=$1::uuid",
          g.active_run_id,
          raised,
        );
        await tx.$executeRawUnsafe(
          `UPDATE public.personal_assistant_team_runs SET input=jsonb_set(input,'{employeeContext,goalBudgetRmb}',to_jsonb($2::numeric)),
        state=CASE WHEN state ? 'tokenLedger' THEN jsonb_set(jsonb_set(state,'{tokenLedger,budgetLimitRmb}',to_jsonb($2::numeric)),'{tokenLedger,budgetExceeded}','false') ELSE state END WHERE id=$1::uuid`,
          g.active_run_id,
          raised,
        );
      }
      await tx.$executeRawUnsafe(
        "UPDATE public.personal_assistant_goals SET config=jsonb_set(config,'{budget}',to_jsonb($2::int)),version=version+1,updated_at=now() WHERE id=$1::uuid",
        g.id,
        total,
      );
      return;
    }
    if (action === "stop") {
      if (run && isLive(run.status))
        await cancelLockedTeamRun(tx, c, g.active_run_id);
      return change(tx, g, "STOPPED");
    }
    if (action === "approve" && g.status === "REVIEW" && run?.status === "DONE")
      return advance(tx, g);
    if (action === "retry" && g.status === "BLOCKED" && !run)
      return change(tx, g, "ACTIVE");
    if (
      (action === "pause" && g.status === "ACTIVE") ||
      (action === "resume" && ["ACTIVE", "PAUSED"].includes(g.status))
    ) {
      if (run && isLive(run.status))
        await tx.$executeRawUnsafe(
          "UPDATE public.personal_assistant_employee_tasks SET paused=$3 WHERE run_id=$1::uuid AND user_id=$2::bigint",
          g.active_run_id,
          c.actor.id,
          action === "pause",
        );
      return change(tx, g, action === "pause" ? "PAUSED" : "ACTIVE");
    }
    fail("GOAL_STATE", "当前状态无法执行此操作");
  });
  return { id };
}

async function reconcile() {
  await db.$transaction(async (tx) => {
    const finished = await rows(
      tx,
      `SELECT g.*,r.status AS result,r.state->'steps' AS steps,
 (SELECT array_agg(DISTINCT a.step_id) FROM public.personal_assistant_team_artifacts a WHERE a.run_id=r.id AND a.user_id=r.user_id AND a.status='ACCEPTED') AS accepted
 FROM public.personal_assistant_goals g JOIN public.personal_assistant_team_runs r ON r.id=g.active_run_id AND r.user_id=g.user_id
 WHERE g.deleted_at IS NULL AND g.status IN ('ACTIVE','PAUSED') AND r.status IN ('DONE','CANCELED') ORDER BY g.updated_at LIMIT 30 FOR UPDATE OF g,r SKIP LOCKED`,
    );
    for (const g of finished) {
      if (g.result === "CANCELED") {
        await change(tx, g, "STOPPED", "员工任务已停止");
        continue;
      }
      if (
        !g.steps?.length ||
        !g.steps.every(
          (s: Row) => s.status === "DONE" && g.accepted?.includes(s.id),
        )
      ) {
        await change(
          tx,
          g,
          "BLOCKED",
          "有子任务缺少通过验收的成果，请核对任务详情。",
        );
        continue;
      }
      if (g.config.review)
        await change(tx, g, "REVIEW", "全部子任务已通过质检，请确认本轮成果。");
      else await advance(tx, g);
    }
  });
}

export function goalInstruction(
  config: GoalConfig,
  round: number,
  deadline?: string,
) {
  const due = deadline
    ? new Date(deadline).toLocaleString("zh-CN", {
        timeZone: "Asia/Shanghai",
        hour12: false,
      })
    : "";
  return [
    config.goal,
    config.criteria
      ? "验收标准：" + config.criteria
      : "验收时逐项核对总目标、交付数量和实际内容，不得编造资料。",
    config.rounds > 1
      ? `这是${config.mode === "daily" ? "每日" : "每周"}持续目标的第 ${round}/${config.rounds} 轮。沿用已验收进展，按本期目标产出增量成果，避免重复劳动。`
      : "",
    due
      ? "加急，期望交付时间为北京时间 " + due + "。优先关键任务，保留质量检查。"
      : "",
    "交付文件优先使用独立单文件 HTML（调用 create_document 时优先设 format=\"html\"，采用零外链简洁直观的可视化排版、指标卡、表格或进度看板，便于在线直接预览与下载）；数据表、排期表与结构化报告优先用 sections（heading/text/rows）交由系统自动渲染为带搜索筛选与吸顶表头的精美交互 HTML，仅定制可视化看板才手写精炼 htmlContent，且单文件交付时同步填写 deliverySummary 一步完结；仅当用户明确指定 Excel/Word/PPT/CSV/Markdown 等特定格式时才按指定格式交付。",
    "请按可独立验收的成果拆分子任务，明确负责人和依赖。无依赖的工作并行执行，简单任务避免重复分工。缺少必要资料时请指出，禁止擅自对外发布。",
  ]
    .filter(Boolean)
    .join("\n");
}

async function dispatch(g: Row, c: Context) {
  requireAssistant(c);
  const config = goalCreateSchema.parse(g.config);
  const round = g.completed + 1;
  const allowance = Math.min(
    200,
    Math.floor(
      (config.budget * 10000 - Number(g.consumed)) /
        (config.rounds - g.completed),
    ) / 10000,
  );
  if (allowance < 0.5)
    fail("GOAL_BUDGET", "剩余工作模型预算不足，请核对历史用量。");
  const deadline = g.deadline_at ? iso(g.deadline_at) : undefined;
  const guidance = config.operations ? await operationInstructions(c,config,round) : "";
  await createEmployeeTask(
    c,
    {
      id: c.requestId,
      goal: [goalInstruction(config, round, deadline), guidance].filter(Boolean).join("\n"),
      attachmentIds: config.attachmentIds,
      groupName: `第${round}轮 · ${config.goal.replace(/\s+/g, " ").slice(0, 28)}`,
    },
    {
      goalDispatch: {
        id: g.id,
        version: g.version,
        round,
        allowance,
        urgent: config.mode === "urgent",
        compass: config.operations === "compass",
        deadline,
      },
    },
  );
}

export async function pollGoals(
  getContext: (userId: string, id: string) => Promise<Context>,
  signal: AbortSignal,
) {
  await reconcile();
  const due = await rows(
    db,
    `SELECT g.*,g.user_id::text AS owner,
 (SELECT COALESCE(sum(a.used+a.held)*10000,0)::text FROM public.personal_assistant_goal_rounds a WHERE a.goal_id=g.id) AS consumed
 FROM public.personal_assistant_goals g WHERE g.deleted_at IS NULL AND g.status='ACTIVE' AND g.active_run_id IS NULL AND g.next_due_at<=now()
 ORDER BY g.deadline_at ASC NULLS LAST,g.next_due_at LIMIT 10`,
  );
  for (const g of due) {
    if (signal.aborted) return;
    try {
      const c = await getContext(g.owner, randomUUID());
      if (!signal.aborted) {
        await runWithAiUser(
          {
            userId: c.actor.id,
            username: c.actor.username,
            roleCodes: c.actor.roleCodes,
          },
          () => dispatch(g, c),
        );
      }
    } catch (error) {
      const response =
        error instanceof HttpException ? (error.getResponse() as Row) : null;
      const message =
        response?.error?.message ||
        "暂时无法安排员工，请检查账号、素材与模型服务后重试。";
      await db.$executeRawUnsafe(
        `UPDATE public.personal_assistant_goals SET status='BLOCKED',note=$3,updated_at=now(),version=version+1
 WHERE id=$1::uuid AND version=$2 AND active_run_id IS NULL AND status='ACTIVE'`,
        g.id,
        g.version,
        String(message).slice(0, 280),
      );
    }
  }
}
