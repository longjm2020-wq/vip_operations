import {
  db,
  one,
  rows,
  type Row,
} from "../../../../../packages/database/src/index.js";
import {
  defaultWorkspaceDashboardPref,
  workspaceDashboardPrefSchema,
  type WorkspaceDashboardActuarySummary,
  type WorkspaceDashboardCompass,
  type WorkspaceDashboardDailyPoint,
  type WorkspaceDashboardDeliverable,
  type WorkspaceDashboardEmployeeSpot,
  type WorkspaceDashboardGoalItem,
  type WorkspaceDashboardKpi,
  type WorkspaceDashboardLiveTask,
  type WorkspaceDashboardPayload,
  type WorkspaceDashboardPendingItem,
  type WorkspaceDashboardPref,
} from "../../../../../packages/contracts/src/workspace-dashboard.js";
import {
  employeeProfileSchema,
  type EmployeeProfile,
} from "../../../../../packages/contracts/src/assistant-employees.js";
import {
  shanghaiDate,
  shiftCompassDate,
} from "../../../../../packages/contracts/src/compass-analytics.js";
import { workspaceDefaults } from "../../../../../packages/contracts/src/personal-workspace.js";
import { assistantPublicText } from "../../../../../packages/contracts/src/ai-presentation.js";
import { command, parse, type Context } from "../../core.js";
import { requireAssistant } from "./assistant-memory.js";
import { agentFileView } from "./agent-files.js";
import {
  buildGrowthStatsView,
  loadEmployeeGrowthStats,
} from "./employee-cultivation.js";
import { operatingNotices } from "./assistant-goals.js";

const ACTIVE_SQL = "('QUEUED','PLANNING','RUNNING','REVIEWING')";
const round4 = (n: number) => Math.round(Math.max(0, n) * 10000) / 10000;
const round2 = (n: number) => Math.round(Math.max(0, n) * 100) / 100;

const dateFmt = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Shanghai",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

function toShanghaiDateKey(input: string | Date): string {
  const d = input instanceof Date ? input : new Date(input);
  if (!Number.isFinite(d.getTime())) return shanghaiDate();
  return dateFmt.format(d);
}

function shortDateLabel(dateKey: string): string {
  return dateKey.slice(5).replace("-", "/");
}

function toFiniteNumber(raw: unknown): number | null {
  const val =
    typeof raw === "string" && /^-?\d+(?:\.\d+)?$/.test(raw.trim())
      ? Number(raw)
      : raw;
  return typeof val === "number" && Number.isFinite(val) ? val : null;
}

function deltaPct(curr: number | null, prev: number | null): number | null {
  if (curr === null || prev === null || prev <= 0) return null;
  return Math.round(((curr - prev) / prev) * 1000) / 10;
}

function extractDispatchSummary(raw: unknown): WorkspaceDashboardLiveTask["dispatchInfo"] {
  if (!raw || typeof raw !== "object") return undefined;
  const d = raw as Record<string, unknown>;
  const mode =
    d.mode === "adaptive" ||
    d.mode === "fast" ||
    d.mode === "final_only" ||
    d.mode === "strict"
      ? d.mode
      : undefined;
  if (!mode) return undefined;
  const plan =
    d.plan === "direct" || d.plan === "reuse" || d.plan === "model"
      ? d.plan
      : "model";
  const rating =
    d.rating === "accept" || d.rating === "reject" ? d.rating : undefined;
  return {
    mode,
    ...(rating ? { rating } : {}),
    plan,
    ...(typeof d.slots === "number" ? { slots: d.slots } : {}),
    ...(typeof d.busy === "number" ? { busy: d.busy } : {}),
    capacity: Math.max(1, Number(d.capacity || 1)),
    peak: Math.max(0, Number(d.peak || 0)),
    waiting: Math.max(0, Number(d.waiting || 0)),
    active: Math.max(0, Number(d.active || 0)),
    codeChecks: Math.max(0, Number(d.codeChecks || 0)),
    modelChecks: Math.max(0, Number(d.modelChecks || 0)),
    recoveries: Math.max(0, Number(d.recoveries || 0)),
    reused: Math.max(0, Number(d.reused || 0)),
    ...(typeof d.workflowId === "string" ? { workflowId: d.workflowId } : {}),
  };
}

function extractLedgerSummary(raw: unknown): WorkspaceDashboardLiveTask["tokenLedger"] {
  if (!raw || typeof raw !== "object") return undefined;
  const l = raw as Record<string, unknown>;
  return {
    totalTokens: Math.max(0, Number(l.totalTokens || 0)),
    costRmb: round4(Number(l.costRmb || 0)),
    exactCostCalls: Math.max(0, Number(l.exactCostCalls || 0)),
    cacheHitRate: Math.max(0, Math.min(100, Number(l.cacheHitRate || 0))),
    estimatedSavedRmb: round4(Number(l.estimatedSavedRmb || 0)),
  };
}

function safeExcerpt(text: unknown, maxLen = 140): string {
  const cleaned = assistantPublicText(String(text || ""))
    .replace(/\s+/g, " ")
    .trim();
  if (cleaned.length <= maxLen) return cleaned;
  return cleaned.slice(0, maxLen) + "…";
}

/** 清洗任务标题中的机器拼接规格后缀并折叠空白后按长度截断。 */
function cleanTaskTitle(text: unknown, maxLen = 40): string {
  const raw = assistantPublicText(String(text || ""));
  const stripped = raw
    .replace(/\s*【任务创作规格】[\s\S]*$/u, "")
    .replace(/\s+/g, " ")
    .trim();
  const base = stripped || raw.replace(/\s+/g, " ").trim();
  if (base.length <= maxLen) return base;
  return base.slice(0, maxLen) + "…";
}

function buildInputRequestId(row: Row): string | undefined {
  if (
    row.status === "NEEDS_USER" &&
    row.phase === "awaiting_input" &&
    typeof row.input_request_id === "string" &&
    row.input_request_id &&
    Number(row.model_calls || 0) < Number(row.max_model_calls || 0)
  ) {
    return row.input_request_id;
  }
  return undefined;
}

function parsePreferences(raw: unknown): WorkspaceDashboardPref {
  const parsed = workspaceDashboardPrefSchema.safeParse(raw);
  return parsed.success
    ? parsed.data
    : {
        ...defaultWorkspaceDashboardPref,
        cardOrder: [...defaultWorkspaceDashboardPref.cardOrder],
        hiddenCards: [],
      };
}

/** 聚合工作台首页指挥舱（V1 + V2）所需的全部只读实时数据，严守 user_id 隔离且绝不造假数据。 */
export async function readWorkspaceDashboard(
  c: Context,
): Promise<WorkspaceDashboardPayload> {
  requireAssistant(c);
  const userId = c.actor.id;
  const today = shanghaiDate();
  const yesterday = shiftCompassDate(today, -1);
  const trendDates = Array.from({ length: 7 }, (_, i) =>
    shiftCompassDate(today, i - 6),
  );
  const trendDateSet = new Set(trendDates);

  const tables = (await one(
    db,
    `SELECT
       to_regclass('public.personal_assistant_goals') IS NOT NULL AS has_goals,
       to_regclass('public.personal_assistant_goal_rounds') IS NOT NULL AS has_goal_rounds,
       to_regclass('public.subscription_inference') IS NOT NULL AS has_subscriptions,
       to_regclass('public.subscription_agent_jobs') IS NOT NULL AS has_subscription_jobs,
       to_regclass('public.personal_workspaces') IS NOT NULL AS has_workspaces,
       to_regclass('public.personal_assistant_employees') IS NOT NULL AS has_employees,
       to_regclass('public.personal_assistant_employee_tasks') IS NOT NULL AS has_tasks,
       to_regclass('public.personal_assistant_team_runs') IS NOT NULL AS has_runs,
       to_regclass('public.personal_assistant_team_artifacts') IS NOT NULL AS has_artifacts,
       to_regclass('public.personal_assistant_files') IS NOT NULL AS has_files`,
  )) || {};

  const [
    wsRow,
    empRows,
    countsRows,
    growthMap,
    taskRows,
    artifactRows,
    goalRows,
    notices,
    slotRow,
    compass,
  ] = await Promise.all([
    tables.has_workspaces
      ? one(
          db,
          "SELECT config, version FROM public.personal_workspaces WHERE user_id=$1::bigint",
          userId,
        ).catch(() => undefined)
      : Promise.resolve(undefined),
    tables.has_employees
      ? rows(
          db,
          "SELECT id, profile FROM public.personal_assistant_employees WHERE user_id=$1::bigint AND NOT archived ORDER BY created_at, id",
          userId,
        )
      : Promise.resolve([]),
    tables.has_tasks && tables.has_runs
      ? rows(
          db,
          `SELECT member.id,
             count(*) FILTER (WHERE r.status<>'QUEUED')::int AS active_tasks,
             count(*) FILTER (WHERE r.status='QUEUED')::int AS queued_tasks
           FROM public.personal_assistant_employee_tasks t
           JOIN public.personal_assistant_team_runs r ON r.id=t.run_id AND r.user_id=t.user_id
           CROSS JOIN LATERAL unnest(t.employee_ids) AS member(id)
           WHERE t.user_id=$1::bigint AND r.status IN ${ACTIVE_SQL}
           GROUP BY member.id`,
          userId,
        )
      : Promise.resolve([]),
    tables.has_artifacts
      ? loadEmployeeGrowthStats(db, userId)
      : Promise.resolve(new Map()),
    tables.has_tasks && tables.has_runs
      ? rows(
          db,
          `SELECT r.id, r.status, r.stage, r.created_at, r.updated_at,
             r.input->>'goal' AS goal,
             r.state->>'phase' AS phase,
             r.state->>'inputRequestId' AS input_request_id,
             r.state->>'groupName' AS group_name,
             (r.state->'dispatchInfo') - 'facts'::text AS dispatch_info,
             r.state->'tokenLedger' AS token_ledger,
             step_counts.total AS step_count,
             step_counts.completed AS completed_steps,
             t.origin, t.employee_id, t.paused, t.model_calls, t.max_model_calls,
             (SELECT jsonb_agg(jsonb_build_object(
                 'id', snapshot->'id',
                 'name', snapshot->'profile'->'name',
                 'kind', snapshot->'profile'->'kind'
               ) ORDER BY pos)
              FROM jsonb_array_elements(COALESCE(r.input->'employeeContext'->'employees','[]'::jsonb))
                WITH ORDINALITY AS employees(snapshot, pos)
             ) AS profiles
           FROM public.personal_assistant_employee_tasks t
           JOIN public.personal_assistant_team_runs r ON r.id=t.run_id AND r.user_id=t.user_id
           CROSS JOIN LATERAL (
             SELECT count(*)::int AS total,
                    count(*) FILTER (WHERE step->>'status'='DONE')::int AS completed
             FROM jsonb_array_elements(COALESCE(r.state->'steps','[]'::jsonb)) AS steps(step)
           ) AS step_counts
           WHERE t.user_id=$1::bigint
             AND (r.status IN ${ACTIVE_SQL} OR r.status='NEEDS_USER' OR r.created_at >= now() - interval '14 days')
           ORDER BY (CASE WHEN r.status IN ${ACTIVE_SQL} THEN 0 WHEN r.status='NEEDS_USER' THEN 1 ELSE 2 END),
                    r.updated_at DESC
           LIMIT 180`,
          userId,
        )
      : Promise.resolve([]),
    tables.has_artifacts && tables.has_runs && tables.has_tasks
      ? rows(
          db,
          `SELECT a.id AS artifact_id, a.run_id, a.title, a.kind, a.content,
             a.file_ids, a.created_at,
             r.status AS run_status,
             r.input->>'goal' AS task_goal,
             r.state->>'groupName' AS group_name,
             r.state->>'rating' AS rating,
             (r.state ? 'dispatchInfo') AS has_dispatch_info,
             t.origin
           FROM public.personal_assistant_team_artifacts a
           JOIN public.personal_assistant_team_runs r ON r.id=a.run_id AND r.user_id=a.user_id
           JOIN public.personal_assistant_employee_tasks t ON t.run_id=r.id AND t.user_id=a.user_id
           WHERE a.user_id=$1::bigint AND a.status='ACCEPTED'
           ORDER BY (CASE WHEN jsonb_array_length(COALESCE(a.file_ids,'[]'::jsonb)) > 0 THEN 0 ELSE 1 END),
                    a.created_at DESC
           LIMIT 18`,
          userId,
        )
      : Promise.resolve([]),
    tables.has_goals
      ? rows(
          db,
          tables.has_goal_rounds
            ? `SELECT g.id, g.status, g.completed, g.next_due_at, g.note, g.active_run_id,
                 g.config->>'goal' AS goal, g.config->>'mode' AS mode,
                 (g.config->>'rounds')::int AS rounds,
                 (g.config->>'budget')::float8 AS budget,
                 g.updated_at,
                 COALESCE((SELECT sum(a.used + a.held)::float8
                           FROM public.personal_assistant_goal_rounds a
                           WHERE a.goal_id=g.id AND a.user_id=g.user_id), 0) AS consumed_rmb
               FROM public.personal_assistant_goals g
               WHERE g.user_id=$1::bigint AND g.deleted_at IS NULL
                 AND g.status IN ('ACTIVE','REVIEW','BLOCKED','PAUSED')
               ORDER BY (CASE WHEN g.status IN ('REVIEW','BLOCKED') THEN 0 WHEN g.status='ACTIVE' THEN 1 ELSE 2 END),
                        g.updated_at DESC
               LIMIT 6`
            : `SELECT g.id, g.status, g.completed, g.next_due_at, g.note, g.active_run_id,
                 g.config->>'goal' AS goal, g.config->>'mode' AS mode,
                 (g.config->>'rounds')::int AS rounds,
                 (g.config->>'budget')::float8 AS budget,
                 g.updated_at, 0::float8 AS consumed_rmb
               FROM public.personal_assistant_goals g
               WHERE g.user_id=$1::bigint AND g.deleted_at IS NULL
                 AND g.status IN ('ACTIVE','REVIEW','BLOCKED','PAUSED')
               ORDER BY (CASE WHEN g.status IN ('REVIEW','BLOCKED') THEN 0 WHEN g.status='ACTIVE' THEN 1 ELSE 2 END),
                        g.updated_at DESC
               LIMIT 6`,
          userId,
        ).catch(() => [])
      : Promise.resolve([]),
    tables.has_goals && tables.has_runs
      ? operatingNotices(c).catch(() => [])
      : Promise.resolve([]),
    tables.has_subscriptions && tables.has_subscription_jobs
      ? one(
          db,
          `SELECT s.agent_slots AS slots,
             (SELECT count(*)::int FROM public.subscription_agent_jobs j
              WHERE j.owner_id=s.owner_id AND j.client_id=s.client_id
                AND j.deadline>now() AND j.answer_cipher IS NULL) AS busy
           FROM public.subscription_inference s
           WHERE s.owner_id=$1::bigint AND s.online_until>now()
           ORDER BY s.online_until DESC LIMIT 1`,
          userId,
        ).catch(() => undefined)
      : Promise.resolve(undefined),
    (async (): Promise<WorkspaceDashboardCompass | null> => {
      if (!c.actor.permissions.includes("analytics.read")) return null;
      try {
        const { operatingSales } = await import("../analytics/service.js");
        const report = (await operatingSales(c, yesterday, true)) as Row[];
        if (!Array.isArray(report) || !report.length) {
          return { available: false, notices: [] };
        }
        const byDate = new Map(report.map((r) => [String(r.date), r]));
        const readMetric = (dateKey: string) => {
          const row = byDate.get(dateKey);
          return {
            date: dateKey,
            salesAmount: toFiniteNumber(row?.salesAmount),
            netSalesAmount: toFiniteNumber(row?.netSalesAmount),
            salesQty: toFiniteNumber(row?.salesQty),
            returnsQty: toFiniteNumber(row?.returnsQty),
          };
        };
        const yMetric = readMetric(yesterday);
        const dayBeforeKey = shiftCompassDate(yesterday, -1);
        const dbMetric = readMetric(dayBeforeKey);
        const recent7d = Array.from({ length: 7 }, (_, i) => {
          const d = shiftCompassDate(yesterday, i - 6);
          const m = readMetric(d);
          return {
            date: d,
            label: shortDateLabel(d),
            salesAmount: m.salesAmount ?? 0,
            netSalesAmount: m.netSalesAmount ?? 0,
          };
        });
        return {
          available: yMetric.salesAmount !== null,
          yesterday: yMetric,
          dayBefore: dbMetric,
          salesDeltaPct: deltaPct(yMetric.salesAmount, dbMetric.salesAmount),
          netSalesDeltaPct: deltaPct(
            yMetric.netSalesAmount,
            dbMetric.netSalesAmount,
          ),
          recent7d,
          notices: [],
        };
      } catch {
        return { available: false, notices: [] };
      }
    })(),
  ]);

  if (compass) {
    compass.notices = notices.slice(0, 3);
  }

  // 1. 员工席位与负载
  const countMap = new Map(countsRows.map((r) => [String(r.id), r]));
  let busyEmployees = 0;
  let queuedEmployees = 0;
  const employees: WorkspaceDashboardEmployeeSpot[] = empRows.map((row) => {
    const parsed = employeeProfileSchema.parse(row.profile);
    const load = countMap.get(String(row.id));
    const activeTasks = Number(load?.active_tasks || 0);
    const queuedTasks = Number(load?.queued_tasks || 0);
    if (activeTasks > 0) busyEmployees += 1;
    else if (queuedTasks > 0) queuedEmployees += 1;
    const growth = buildGrowthStatsView(
      String(row.id),
      parsed.lessons?.length || 0,
      growthMap,
    );
    return {
      id: String(row.id),
      name: parsed.name,
      kind: parsed.kind,
      color: parsed.color,
      generation: parsed.generation ?? 1,
      accepting: Boolean(parsed.accepting),
      activeTasks,
      queuedTasks,
      firstPassRate: growth.firstPassRate,
    };
  });

  // 2. 活跃任务、7 日趋势与 KPI 统计
  const trendMap = new Map<string, WorkspaceDashboardDailyPoint>(
    trendDates.map((date) => [
      date,
      {
        date,
        label: shortDateLabel(date),
        completedRuns: 0,
        acceptedDeliveries: 0,
        costRmb: 0,
        avgCostPerDeliveryRmb: null,
        savedRmb: 0,
        tokens: 0,
        exactCostCalls: 0,
      },
    ]),
  );

  // 独立查询近 7 日已验收交付数（按产物真实生成日期，避免仅按 run 完成时间漏算）
  if (tables.has_artifacts) {
    const acceptedRows = await rows(
      db,
      `SELECT created_at FROM public.personal_assistant_team_artifacts
       WHERE user_id=$1::bigint AND status='ACCEPTED'
         AND created_at >= now() - interval '9 days'`,
      userId,
    ).catch(() => []);
    for (const r of acceptedRows) {
      const key = toShanghaiDateKey(r.created_at);
      const bucket = trendMap.get(key);
      if (bucket) bucket.acceptedDeliveries += 1;
    }
  }

  let todayDoneRuns = 0;
  let activeTasks = 0;
  let parallelSteps = 0;
  let waitingSteps = 0;
  let peakParallelToday = 0;
  let reusedToday = 0;
  let recoveriesToday = 0;
  let codeChecksToday = 0;
  let modelChecksToday = 0;

  let actuaryRuns = 0;
  let actuaryTokens = 0;
  let actuaryInputTokens = 0;
  let actuaryCachedTokens = 0;
  let actuaryCost = 0;
  let actuaryExactCalls = 0;
  let actuaryReworkCost = 0;
  let actuaryLocalSilent = 0;
  let actuaryCodeBlocked = 0;
  let actuaryReused = 0;
  let actuarySaved = 0;

  const pendingActions: WorkspaceDashboardPendingItem[] = [];
  const liveCandidates: WorkspaceDashboardLiveTask[] = [];

  for (const r of taskRows) {
    const status = String(r.status || "");
    const isLive = ["QUEUED", "PLANNING", "RUNNING", "REVIEWING"].includes(status);
    const updatedKey = toShanghaiDateKey(r.updated_at);
    const dispatchInfo = extractDispatchSummary(r.dispatch_info);
    const tokenLedger = extractLedgerSummary(r.token_ledger);
    const rawLedger =
      r.token_ledger && typeof r.token_ledger === "object"
        ? (r.token_ledger as Record<string, unknown>)
        : undefined;
    const inputRequestId = buildInputRequestId(r);

    if (isLive) {
      activeTasks += 1;
      parallelSteps += dispatchInfo?.active ?? 0;
      waitingSteps += dispatchInfo?.waiting ?? 0;
    }

    if (updatedKey === today) {
      if (status === "DONE") todayDoneRuns += 1;
      if (dispatchInfo) {
        peakParallelToday = Math.max(peakParallelToday, dispatchInfo.peak);
        reusedToday += dispatchInfo.reused;
        recoveriesToday += dispatchInfo.recoveries;
        codeChecksToday += dispatchInfo.codeChecks;
        modelChecksToday += dispatchInfo.modelChecks;
      }
    }

    if (trendDateSet.has(updatedKey)) {
      const point = trendMap.get(updatedKey)!;
      if (status === "DONE") point.completedRuns += 1;
      if (tokenLedger) {
        point.costRmb = round4(point.costRmb + tokenLedger.costRmb);
        point.savedRmb = round4(point.savedRmb + tokenLedger.estimatedSavedRmb);
        point.tokens += tokenLedger.totalTokens;
        point.exactCostCalls += tokenLedger.exactCostCalls;
      }
      actuaryRuns += 1;
      actuaryReused += dispatchInfo?.reused ?? 0;
      if (rawLedger) {
        actuaryTokens += Math.max(0, Number(rawLedger.totalTokens || 0));
        actuaryInputTokens += Math.max(0, Number(rawLedger.inputTokens || 0));
        actuaryCachedTokens += Math.max(0, Number(rawLedger.cachedTokens || 0));
        actuaryCost = round4(actuaryCost + Math.max(0, Number(rawLedger.costRmb || 0)));
        actuaryExactCalls += Math.max(0, Number(rawLedger.exactCostCalls || 0));
        actuaryReworkCost = round4(
          actuaryReworkCost + Math.max(0, Number(rawLedger.reworkCostRmb || 0)),
        );
        actuaryLocalSilent += Math.max(0, Number(rawLedger.localSilentJobs || 0));
        actuaryCodeBlocked += Math.max(
          0,
          Number(rawLedger.codeRefereeBlocked || 0),
        );
        actuarySaved = round4(
          actuarySaved + Math.max(0, Number(rawLedger.estimatedSavedRmb || 0)),
        );
      }
    }

    const profiles: WorkspaceDashboardLiveTask["profiles"] = Array.isArray(
      r.profiles,
    )
      ? r.profiles.map((p: Row) => ({
          id: String(p.id),
          name: String(p.name || "AI 员工"),
          kind: (p.kind || "custom") as EmployeeProfile["kind"],
        }))
      : [];

    if (status === "NEEDS_USER" && pendingActions.length < 8) {
      pendingActions.push({
        id: `task-${r.id}`,
        kind: inputRequestId ? "task_input" : "task_attention",
        title: cleanTaskTitle(r.group_name || r.goal, 40),
        detail: safeExcerpt(r.stage || "需要你补充资料或核对结果", 68),
        targetId: String(r.id),
        origin: r.origin === "direct" ? "direct" : "dispatch",
        ...(r.employee_id ? { employeeId: String(r.employee_id) } : {}),
        ...(profiles[0]?.name ? { employeeName: profiles[0].name } : {}),
        ...(inputRequestId ? { requestId: inputRequestId } : {}),
        updatedAt: new Date(r.updated_at).toISOString(),
      });
    }

    if (liveCandidates.length < 6) {
      liveCandidates.push({
        id: String(r.id),
        goal: cleanTaskTitle(r.goal, 80),
        origin: r.origin === "direct" ? "direct" : "dispatch",
        status,
        stage: safeExcerpt(r.stage || status, 60),
        paused: Boolean(r.paused),
        ...(r.group_name
          ? { groupName: cleanTaskTitle(r.group_name, 60) }
          : {}),
        ...(r.employee_id ? { employeeId: String(r.employee_id) } : {}),
        ...(inputRequestId ? { inputRequestId } : {}),
        stepCount: Number(r.step_count || 0),
        completedSteps: Number(r.completed_steps || 0),
        modelCalls: Number(r.model_calls || 0),
        maxModelCalls: Number(r.max_model_calls || 0),
        profiles,
        ...(dispatchInfo ? { dispatchInfo } : {}),
        ...(tokenLedger ? { tokenLedger } : {}),
        updatedAt: new Date(r.updated_at).toISOString(),
      });
    }
  }

  // 3. 长期目标与待确认目标加入行动中心
  const activeGoals: WorkspaceDashboardGoalItem[] = goalRows.map((g) => {
    const status = String(g.status || "ACTIVE");
    if ((status === "REVIEW" || status === "BLOCKED") && pendingActions.length < 8) {
      pendingActions.unshift({
        id: `goal-${g.id}`,
        kind: status === "REVIEW" ? "goal_review" : "goal_blocked",
        title: safeExcerpt(g.goal, 40),
        detail:
          status === "REVIEW"
            ? "本轮成果已验收，等待你确认继续下一轮"
            : safeExcerpt(g.note || "派单已暂停，请检查预算或数据", 68),
        targetId: String(g.id),
        updatedAt: new Date(g.updated_at).toISOString(),
      });
    }
    return {
      id: String(g.id),
      title: safeExcerpt(g.goal, 42),
      status,
      mode: String(g.mode || "once"),
      completed: Number(g.completed || 0),
      rounds: Math.max(1, Number(g.rounds || 1)),
      budgetRmb: round2(Number(g.budget || 0)),
      consumedRmb: round2(Number(g.consumed_rmb || 0)),
      nextDueAt: new Date(g.next_due_at).toISOString(),
      note: safeExcerpt(g.note || "", 60),
      ...(g.active_run_id ? { activeRunId: String(g.active_run_id) } : {}),
    };
  });

  // 4. 最近已验收成果（批量查所属文件元数据）
  const artifactFileIds = [
    ...new Set(
      artifactRows.flatMap((a) =>
        Array.isArray(a.file_ids) ? a.file_ids.map(String) : [],
      ),
    ),
  ].slice(0, 30);
  const fileMap = new Map<string, ReturnType<typeof agentFileView>>();
  if (tables.has_files && artifactFileIds.length > 0) {
    const foundFiles = await rows(
      db,
      `SELECT id, name, mime, size, source, metadata, created_at
       FROM public.personal_assistant_files
       WHERE user_id=$1::bigint AND id=ANY($2::uuid[])`,
      userId,
      artifactFileIds,
    );
    for (const f of foundFiles) {
      fileMap.set(String(f.id), agentFileView(f));
    }
  }
  const seenDeliverableKeys = new Set<string>();
  const recentDeliverables: WorkspaceDashboardDeliverable[] = [];
  for (const a of artifactRows) {
    if (recentDeliverables.length >= 8) break;
    const ids = Array.isArray(a.file_ids) ? a.file_ids.map(String) : [];
    const firstFile = ids.map((id) => fileMap.get(id)).find(Boolean);
    const dedupeKey = firstFile ? `file:${firstFile.id}` : `art:${a.artifact_id}`;
    if (seenDeliverableKeys.has(dedupeKey)) continue;
    seenDeliverableKeys.add(dedupeKey);
    const rating =
      a.rating === "accept" || a.rating === "reject" ? a.rating : undefined;
    recentDeliverables.push({
      artifactId: String(a.artifact_id),
      taskId: String(a.run_id),
      taskGoal: cleanTaskTitle(a.task_goal, 48),
      origin: a.origin === "direct" ? "direct" : "dispatch",
      ...(a.group_name
        ? { groupName: cleanTaskTitle(a.group_name, 48) }
        : {}),
      title: safeExcerpt(a.title, 36),
      kind: String(a.kind || "text"),
      excerpt: safeExcerpt(a.content, 90),
      ...(rating ? { rating } : {}),
      canRate: Boolean(a.run_status === "DONE" && a.has_dispatch_info),
      ...(firstFile ? { file: firstFile } : {}),
      createdAt: new Date(a.created_at).toISOString(),
    });
  }

  const dailyTrend = trendDates.map((date) => {
    const point = trendMap.get(date)!;
    const denom = point.acceptedDeliveries || point.completedRuns;
    return {
      ...point,
      avgCostPerDeliveryRmb:
        denom > 0 && point.costRmb > 0 ? round4(point.costRmb / denom) : null,
    };
  });

  const actuary7d: WorkspaceDashboardActuarySummary = {
    days: 7,
    totalRuns: actuaryRuns,
    totalTokens: actuaryTokens,
    costRmb: actuaryCost,
    exactCostCalls: actuaryExactCalls,
    cacheHitRate:
      actuaryInputTokens > 0
        ? Math.min(100, Math.round((actuaryCachedTokens / actuaryInputTokens) * 100))
        : 0,
    reworkCostRmb: actuaryReworkCost,
    reworkWasteRate:
      actuaryCost > 0
        ? Math.min(100, Math.round((actuaryReworkCost / actuaryCost) * 100))
        : 0,
    localSilentJobs: actuaryLocalSilent,
    codeRefereeBlocked: actuaryCodeBlocked,
    reusedCount: actuaryReused,
    estimatedSavedRmb: actuarySaved,
  };

  const kpi: WorkspaceDashboardKpi = {
    todayDoneRuns,
    activeTasks,
    parallelSteps,
    waitingSteps,
    peakParallelToday,
    pendingCount: pendingActions.length,
    reusedToday,
    recoveriesToday,
    codeChecksToday,
    modelChecksToday,
    busyEmployees,
    queuedEmployees,
    idleEmployees: Math.max(0, employees.length - busyEmployees - queuedEmployees),
    totalEmployees: employees.length,
  };

  const preferences = parsePreferences(wsRow?.config?.dashboard);
  const hasWorkspaceData =
    taskRows.length > 0 || activeGoals.length > 0 || recentDeliverables.length > 0;

  return {
    generatedAt: new Date().toISOString(),
    hasWorkspaceData,
    preferences,
    preferencesVersion: Number(wsRow?.version || 0),
    kpi,
    ...(slotRow && Number.isInteger(Number(slotRow.slots))
      ? {
          slots: {
            total: Math.max(1, Number(slotRow.slots)),
            busy: Math.max(0, Number(slotRow.busy || 0)),
          },
        }
      : {}),
    pendingActions: pendingActions.slice(0, 8),
    activeGoals,
    liveTasks: liveCandidates,
    recentDeliverables,
    dailyTrend,
    actuary7d,
    employees,
    compass,
  };
}

/** 保存当前账号的首页指挥舱偏好，仅更新 config.dashboard 并保持其他字段完整。 */
export async function saveWorkspaceDashboardPref(c: Context, input: unknown) {
  requireAssistant(c);
  const dashboard = parse(workspaceDashboardPrefSchema, input);
  return command(c, "workspace.dashboard.save", dashboard, async (tx) => {
    await tx.$executeRawUnsafe(
      "SELECT pg_advisory_xact_lock(hashtextextended($1,0))",
      "personal-workspace:" + c.actor.id,
    );
    const old = await one(
      tx,
      "SELECT config, version FROM public.personal_workspaces WHERE user_id=$1::bigint",
      c.actor.id,
    );
    const defaults = workspaceDefaults(c.actor);
    const baseConfig =
      old?.config && typeof old.config === "object"
        ? old.config
        : {
            shortcuts: defaults.tools,
            note: "",
            todos: [],
            schedule: [],
          };
    const nextConfig = { ...baseConfig, dashboard };
    const saved = await one(
      tx,
      `INSERT INTO public.personal_workspaces(user_id, config)
       VALUES($1::bigint, $2::jsonb)
       ON CONFLICT(user_id) DO UPDATE
         SET config = EXCLUDED.config,
             version = personal_workspaces.version + 1,
             updated_at = now()
       RETURNING version, updated_at`,
      c.actor.id,
      JSON.stringify(nextConfig),
    );
    return {
      dashboard,
      version: Number(saved?.version || 1),
      updatedAt: saved?.updated_at,
    };
  });
}
