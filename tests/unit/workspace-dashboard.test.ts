import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import type { Tx } from "../../packages/database/src/index.js";
import type { Context } from "../../apps/api/src/core.js";
import { employeeTemplate } from "../../packages/contracts/src/assistant-employees.js";
import { workspaceConfigSchema } from "../../packages/contracts/src/personal-workspace.js";
import {
  shanghaiDate,
  shiftCompassDate,
} from "../../packages/contracts/src/compass-analytics.js";

const mockState = vi.hoisted(() => ({
  db: null as PGlite | null,
  operatingSales: vi.fn(),
}));

vi.mock("../../packages/database/src/index.js", async (original) => {
  const actual =
    await original<typeof import("../../packages/database/src/index.js")>();
  const wrap = (client: Pick<PGlite, "query">) => ({
    $queryRawUnsafe: async (sql: string, ...values: unknown[]) =>
      (await client.query(sql, values)).rows,
    $executeRawUnsafe: async (sql: string, ...values: unknown[]) =>
      (await client.query(sql, values)).affectedRows || 0,
  });
  return {
    ...actual,
    db: {
      $queryRawUnsafe: async (sql: string, ...values: unknown[]) =>
        (await mockState.db!.query(sql, values)).rows,
      $executeRawUnsafe: async (sql: string, ...values: unknown[]) =>
        (await mockState.db!.query(sql, values)).affectedRows || 0,
      $transaction: (fn: (tx: Tx) => Promise<unknown>) =>
        mockState.db!.transaction((tx) => fn(wrap(tx) as unknown as Tx)),
    },
  };
});

vi.mock("../../apps/api/src/modules/analytics/service.js", () => ({
  operatingSales: mockState.operatingSales,
}));

import {
  readWorkspaceDashboard,
  saveWorkspaceDashboardPref,
} from "../../apps/api/src/modules/workspace/dashboard.js";

const ownerCtx: Context = {
  actor: {
    id: "1",
    username: "owner",
    displayName: "店主",
    permissions: ["product.read", "product.update", "analytics.read"],
    roleCodes: ["USER"],
  },
  requestId: "dash-owner",
  key: "dash-owner-k1",
};

const noAnalyticsCtx: Context = {
  actor: {
    id: "2",
    username: "designer",
    displayName: "设计师",
    permissions: ["product.read", "product.update"],
    roleCodes: ["USER"],
  },
  requestId: "dash-other",
  key: "dash-other-k1",
};

describe("workspace-dashboard 聚合接口与偏好持久化", () => {
  beforeAll(async () => {
    mockState.db = new PGlite();
    await mockState.db.exec(`
      CREATE TABLE users(id bigint PRIMARY KEY, username text, display_name text, status text);
      INSERT INTO users VALUES(1,'owner','店主','ACTIVE'),(2,'designer','设计师','ACTIVE');
      CREATE TABLE idempotency_records (
        id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
        actor_id BIGINT NOT NULL REFERENCES users(id),
        operation VARCHAR(150) NOT NULL,
        idempotency_key VARCHAR(128) NOT NULL,
        request_hash VARCHAR(128) NOT NULL,
        response_status INTEGER NOT NULL,
        response_body JSONB NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        UNIQUE(actor_id, operation, idempotency_key)
      );
      CREATE TABLE audit_logs (
        id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
        actor_id BIGINT REFERENCES users(id),
        actor_label VARCHAR(100) NOT NULL,
        action VARCHAR(100) NOT NULL,
        entity_type VARCHAR(100) NOT NULL,
        entity_id BIGINT,
        request_id VARCHAR(100) NOT NULL,
        before_data JSONB,
        after_data JSONB,
        reason TEXT,
        occurred_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
      );
      CREATE TABLE personal_workspaces(
        user_id bigint PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        config jsonb NOT NULL,
        version integer NOT NULL DEFAULT 1,
        updated_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE TABLE personal_assistant_files(
        id uuid PRIMARY KEY, user_id bigint, name text, mime text, size int,
        source text, metadata jsonb, created_at timestamptz, content bytea, extracted_text text
      );
    `);
    await mockState.db.exec(
      await readFile("packages/database/migrations/090_assistant_team.sql", "utf8"),
    );
    await mockState.db.exec(
      await readFile("packages/database/migrations/101_assistant_employees.sql", "utf8"),
    );
    await mockState.db.exec(
      await readFile("packages/database/migrations/153_assistant_goals.sql", "utf8"),
    );
    await mockState.db.exec(
      await readFile("packages/database/migrations/170_assistant_goals_trash.sql", "utf8"),
    );
  });

  afterAll(async () => {
    await mockState.db?.close();
  });

  beforeEach(async () => {
    mockState.operatingSales.mockReset();
    await mockState.db!.exec(
      "TRUNCATE personal_workspaces, idempotency_records, audit_logs, personal_assistant_goal_rounds, personal_assistant_goals, personal_assistant_employee_tasks, personal_assistant_team_artifacts, personal_assistant_team_runs, personal_assistant_employees, personal_assistant_files CASCADE",
    );
  });

  it("workspaceConfigSchema 保持向下兼容且拦截非法 dashboard 偏好", () => {
    const legacy = workspaceConfigSchema.safeParse({
      shortcuts: ["analytics"],
      note: "旧配置",
      todos: [],
    });
    expect(legacy.success).toBe(true);

    const invalid = workspaceConfigSchema.safeParse({
      shortcuts: [],
      note: "",
      todos: [],
      dashboard: {
        viewMode: "dashboard",
        hiddenCards: ["not_exist"],
        cardOrder: ["action_center"],
      },
    });
    expect(invalid.success).toBe(false);
  });

  it("聚合活跃任务、待拍板、成果直出、7 日趋势与罗盘对比，并严格隔离账号", async () => {
    const empId = randomUUID();
    const runDoneId = randomUUID();
    const runNeedId = randomUUID();
    const fileId = randomUUID();
    const otherEmpId = randomUUID();
    const goalId = randomUUID();
    const empProfile = employeeTemplate("image");
    const yesterday = shiftCompassDate(shanghaiDate(), -1);
    const dayBefore = shiftCompassDate(yesterday, -1);

    await mockState.db!.query(
      "INSERT INTO personal_assistant_employees(id,user_id,profile) VALUES($1,1,$2::jsonb),($3,2,$2::jsonb)",
      [empId, JSON.stringify(empProfile), otherEmpId],
    );
    await mockState.db!.query(
      "INSERT INTO personal_assistant_files(id,user_id,name,mime,size,source,metadata,created_at,content,extracted_text) VALUES($1,1,'hero.png','image/png',2048,'generated','{}'::jsonb,now(),'\\x01','ok')",
      [fileId],
    );
    await mockState.db!.query(
      "INSERT INTO personal_assistant_team_runs(id,user_id,request_hash,input,state,status,stage) VALUES($1,1,'h1',$2::jsonb,$3::jsonb,'DONE','已完成')",
      [
        runDoneId,
        JSON.stringify({
          goal: "主图精修一批",
          employeeContext: {
            employees: [{ id: empId, version: 1, profile: empProfile }],
          },
        }),
        JSON.stringify({
          steps: [{ id: "s1", status: "DONE" }],
          dispatchInfo: {
            mode: "adaptive",
            plan: "reuse",
            capacity: 4,
            peak: 3,
            waiting: 0,
            active: 0,
            codeChecks: 2,
            modelChecks: 1,
            recoveries: 1,
            reused: 2,
          },
          tokenLedger: {
            totalTokens: 1200,
            inputTokens: 1000,
            cachedTokens: 600,
            costRmb: 0.24,
            exactCostCalls: 1,
            cacheHitRate: 60,
            reworkCostRmb: 0.04,
            localSilentJobs: 1,
            codeRefereeBlocked: 1,
            estimatedSavedRmb: 1.5,
          },
        }),
      ],
    );
    await mockState.db!.query(
      "INSERT INTO personal_assistant_employee_tasks(run_id,user_id,employee_id,employee_ids,origin,max_model_calls) VALUES($1,1,$2,$3::uuid[],'direct',40)",
      [runDoneId, empId, [empId]],
    );
    await mockState.db!.query(
      "INSERT INTO personal_assistant_team_artifacts(id,run_id,user_id,step_id,member_id,attempt,title,kind,content,file_ids,citations,status,review,tags) VALUES($1,$2,1,'s1',$3,1,'主图成品','image','已完成精修',$4::jsonb,'[]'::jsonb,'ACCEPTED','合格','[]'::jsonb)",
      [randomUUID(), runDoneId, `employee_${empId}`, JSON.stringify([fileId])],
    );

    // 另一条待补充资料任务
    await mockState.db!.query(
      "INSERT INTO personal_assistant_team_runs(id,user_id,request_hash,input,state,status,stage) VALUES($1,1,'h2',$2::jsonb,$3::jsonb,'NEEDS_USER','待补充原图')",
      [
        runNeedId,
        JSON.stringify({
          goal: "补充冬季新款原图",
          employeeContext: {
            employees: [{ id: empId, version: 1, profile: empProfile }],
          },
        }),
        JSON.stringify({
          phase: "awaiting_input",
          inputRequestId: randomUUID(),
          steps: [],
        }),
      ],
    );
    await mockState.db!.query(
      "INSERT INTO personal_assistant_employee_tasks(run_id,user_id,employee_id,employee_ids,origin,model_calls,max_model_calls) VALUES($1,1,$2,$3::uuid[],'direct',2,40)",
      [runNeedId, empId, [empId]],
    );

    // 待确认目标
    await mockState.db!.query(
      "INSERT INTO personal_assistant_goals(id,user_id,request_hash,config,status,completed,next_due_at) VALUES($1,1,'g1',$2::jsonb,'REVIEW',3,now())",
      [
        goalId,
        JSON.stringify({
          goal: "30天经营计划",
          mode: "daily",
          rounds: 30,
          budget: 20,
        }),
      ],
    );

    mockState.operatingSales.mockResolvedValue([
      {
        date: dayBefore,
        salesAmount: 10000,
        netSalesAmount: 8000,
        salesQty: 100,
        returnsQty: 10,
      },
      {
        date: yesterday,
        salesAmount: 12000,
        netSalesAmount: 9600,
        salesQty: 120,
        returnsQty: 8,
      },
    ]);

    const ownerDash = await readWorkspaceDashboard(ownerCtx);
    expect(ownerDash.hasWorkspaceData).toBe(true);
    expect(ownerDash.kpi.todayDoneRuns).toBe(1);
    expect(ownerDash.kpi.reusedToday).toBe(2);
    expect(ownerDash.kpi.recoveriesToday).toBe(1);
    expect(ownerDash.kpi.totalEmployees).toBe(1);
    expect(ownerDash.pendingActions.map((p) => p.kind)).toEqual(
      expect.arrayContaining(["goal_review", "task_input"]),
    );
    expect(ownerDash.recentDeliverables).toHaveLength(1);
    expect(ownerDash.recentDeliverables[0].canRate).toBe(true);
    expect(ownerDash.recentDeliverables[0].file?.id).toBe(fileId);
    expect(ownerDash.dailyTrend).toHaveLength(7);
    expect(ownerDash.dailyTrend[6].acceptedDeliveries).toBe(1);
    expect(ownerDash.dailyTrend[6].avgCostPerDeliveryRmb).toBe(0.24);
    expect(ownerDash.actuary7d.cacheHitRate).toBe(60);
    expect(ownerDash.actuary7d.estimatedSavedRmb).toBe(1.5);
    expect(ownerDash.compass?.available).toBe(true);
    expect(ownerDash.compass?.salesDeltaPct).toBe(20);

    // 另一账号（无 analytics.read）看不到账号 1 的任何数据，且 compass === null
    const otherDash = await readWorkspaceDashboard(noAnalyticsCtx);
    expect(otherDash.hasWorkspaceData).toBe(false);
    expect(otherDash.recentDeliverables).toHaveLength(0);
    expect(otherDash.pendingActions).toHaveLength(0);
    expect(otherDash.employees).toHaveLength(1);
    expect(otherDash.employees[0].id).toBe(otherEmpId);
    expect(otherDash.compass).toBeNull();
  });

  it("saveWorkspaceDashboardPref 保存偏好并完整保留原有私有备忘与待办", async () => {
    await mockState.db!.query(
      "INSERT INTO personal_workspaces(user_id,config,version) VALUES(1,$1::jsonb,2)",
      [
        JSON.stringify({
          shortcuts: ["analytics"],
          note: "保持原备忘",
          todos: [],
          schedule: [],
        }),
      ],
    );
    const saved = await saveWorkspaceDashboardPref(ownerCtx, {
      viewMode: "zen",
      hiddenCards: ["actuary_roi"],
      cardOrder: [
        "deliverables",
        "live_production",
        "action_center",
        "compass_pulse",
        "actuary_roi",
        "team_roster",
      ],
    });
    expect(saved.version).toBe(3);

    const row = (
      await mockState.db!.query(
        "SELECT config FROM personal_workspaces WHERE user_id=1",
      )
    ).rows[0] as { config: Record<string, unknown> };
    expect(row.config.note).toBe("保持原备忘");
    expect((row.config.dashboard as { viewMode: string }).viewMode).toBe("zen");
  });

  it("自动剥离任务标题中的【任务创作规格】机器拼接后缀", async () => {
    const empId = randomUUID();
    const runId = randomUUID();
    const empProfile = employeeTemplate("video");
    const pollutedGoal =
      "生成2条10秒的冬季外套视频 【任务创作规格】视频模型：AgentAI · MU Video | 模式：参考图生视频 | 画面比例：9:16";

    await mockState.db!.query(
      "INSERT INTO personal_assistant_employees(id,user_id,profile) VALUES($1,1,$2::jsonb)",
      [empId, JSON.stringify(empProfile)],
    );
    await mockState.db!.query(
      "INSERT INTO personal_assistant_team_runs(id,user_id,request_hash,input,state,status,stage) VALUES($1,1,'h-spec',$2::jsonb,$3::jsonb,'NEEDS_USER','待确认参数')",
      [
        runId,
        JSON.stringify({
          goal: pollutedGoal,
          employeeContext: {
            employees: [{ id: empId, version: 1, profile: empProfile }],
          },
        }),
        JSON.stringify({
          steps: [],
        }),
      ],
    );
    await mockState.db!.query(
      "INSERT INTO personal_assistant_employee_tasks(run_id,user_id,employee_id,employee_ids,origin,max_model_calls) VALUES($1,1,$2,$3::uuid[],'dispatch',40)",
      [runId, empId, [empId]],
    );

    const dash = await readWorkspaceDashboard(ownerCtx);
    expect(dash.pendingActions).toHaveLength(1);
    expect(dash.pendingActions[0].title).toBe("生成2条10秒的冬季外套视频");
    expect(dash.pendingActions[0].title).not.toContain("【任务创作规格】");
    expect(dash.liveTasks).toHaveLength(1);
    expect(dash.liveTasks[0].goal).toBe("生成2条10秒的冬季外套视频");
    expect(dash.liveTasks[0].goal).not.toContain("【任务创作规格】");
  });
});
