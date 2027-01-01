/**
 * AI 员工任务执行群核心单元测试：
 * 1. 两级漏斗第一级 `selectDispatchEmployeesForGoal` 的 0 Token 预筛与质检自动配人；
 * 2. 两级漏斗第二级 `runTeamExecution` 规划定编收缩 `employee_ids` 与完整真实群聊事件流；
 * 3. `supplementEmployeeTask` 在群内追加 `user_reply` 并重启任务；
 * 4. `create_employee_task_group` 主对话工具自动建群、生成直达链接与权限校验。
 */
import { installAiManagementSchema } from "../fixtures/ai-management-schema.js";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { runWithAiUser } from "../../apps/api/src/ai-user-context.js";
import { exchange } from "../../apps/api/src/subscription-inference.js";
import { readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import sharp from "sharp";
import type { Tx } from "../../packages/database/src/index.js";
import { type Context } from "../../apps/api/src/core.js";
import { safeAgentError } from "../../apps/api/src/modules/workspace/agent-jobs.js";
import {
  employeeMemberId,
  employeeTemplate,
  maxEmployeesPerTask,
  type EmployeeProfile,
} from "../../packages/contracts/src/assistant-employees.js";
type EmployeeKind = EmployeeProfile["kind"];

const f = vi.hoisted(() => ({
  db: null as PGlite | null,
  route: vi.fn(),
  queue: vi.fn(),
  fetch: vi.fn(),
  videoCatalog: [] as unknown[],
}));

vi.mock("../../packages/database/src/index.js", async (original) => {
  const actual =
    await original<typeof import("../../packages/database/src/index.js")>();
  const wrap = (db: Pick<PGlite, "query">) => ({
    $queryRawUnsafe: async (sql: string, ...values: unknown[]) =>
      (await db.query(sql, values)).rows,
    $executeRawUnsafe: async (sql: string, ...values: unknown[]) =>
      (await db.query(sql, values)).affectedRows || 0,
  });
  return {
    ...actual,
    db: {
      $queryRawUnsafe: async (sql: string, ...values: unknown[]) =>
        (await f.db!.query(sql, values)).rows,
      $executeRawUnsafe: async (sql: string, ...values: unknown[]) =>
        (await f.db!.query(sql, values)).affectedRows || 0,
      $transaction: (fn: (tx: Tx) => Promise<unknown>) =>
        f.db!.transaction((tx) => fn(wrap(tx) as unknown as Tx)),
    },
  };
});

vi.mock("../../apps/api/src/modules/analytics/secrets.js", () => ({
  encryptionReady: () => true,
  encryptSecret: (body: string) => "fixture:" + body,
  decryptSecret: (body: string) => body.startsWith("fixture:") ? body.slice(8) : "test-only-credential",
}));

vi.mock(
  "../../apps/api/src/modules/workspace/team-models.js",
  async (original) => ({
    ...(await original<
      typeof import("../../apps/api/src/modules/workspace/team-models.js")
    >()),
    resolveTeamModel: f.route,
    fallbackTeamModel: async () => undefined,
    resolveTeamImageModel: async () => ({ id: "engine/image" }),
  }),
);

vi.mock("../../apps/api/src/modules/workspace/team-video.js", () => ({
  publicTeamVideoCatalog: async () => f.videoCatalog,
  videoGenerationTool: {
    type: "function",
    function: { name: "generate_video" },
  },
}));

vi.mock(
  "../../apps/api/src/modules/workspace/agent-jobs.js",
  async (original) => ({
    ...(await original<
      typeof import("../../apps/api/src/modules/workspace/agent-jobs.js")
    >()),
    queueAgentJob: f.queue,
  }),
);

vi.mock(
  "../../apps/api/src/modules/workspace/agent-media.js",
  async (original) => ({
    ...(await original<
      typeof import("../../apps/api/src/modules/workspace/agent-media.js")
    >()),
    videoFrames: async () => [],
  }),
);

vi.mock(
  "../../apps/api/src/ai-quota-router.js",
  async (original) => ({
    ...(await original<
      typeof import("../../apps/api/src/ai-quota-router.js")
    >()),
    hasAnyReadyChatChannel: async () => true,
  }),
);

import { runTeamExecution } from "../../apps/api/src/modules/workspace/team-executor.js";
import { readTeamRun } from "../../apps/api/src/modules/workspace/assistant-team.js";
import {
  employeeTeamSettings,
  listEmployeeTasks,
  selectDispatchEmployeesForGoal,
  supplementEmployeeTask,
} from "../../apps/api/src/modules/workspace/assistant-employees.js";
import {
  assistantToolDefinitions,
  executeAssistantTool,
  type AssistantToolSession,
} from "../../apps/api/src/modules/workspace/assistant-tools.js";
import {
  extractActiveAtMention,
  filterMentionCandidates,
  matchLeadingEmployeeMention,
  workbenchDraftTarget,
} from "../../apps/web/src/assistant-draft-target.js";
import { claimAssistantRun } from "../../apps/api/src/modules/workspace/employee-runtime.js";

const authorizedCtx: Context = {
  actor: {
    id: "1",
    username: "test",
    displayName: "测试主管",
    permissions: ["product.read", "product.update"],
    roleCodes: ["USER"],
  },
  requestId: "task-group-test",
  key: "task-group-test",
};

const unauthorizedCtx: Context = {
  actor: {
    id: "2",
    username: "guest",
    displayName: "无权限用户",
    permissions: [],
    roleCodes: ["USER"],
  },
  requestId: "task-group-unauth",
  key: "task-group-unauth",
};

const model = {
  id: "engine/fixed",
  name: "Test",
  actual: "gpt-6.1-sol",
  vision: true,
  pdf: true,
  structured: true,
  parameters: ["tools", "response_format"],
  tier: "strong",
  selectionReason: "固定测试模型",
};

beforeAll(async () => {
  f.db = new PGlite();
  await f.db
    .exec(`CREATE TABLE users(id bigint PRIMARY KEY,username text,display_name text,status text);
    INSERT INTO users VALUES(1,'test','测试主管','ACTIVE'),(2,'guest','无权限用户','ACTIVE');
    CREATE TABLE permissions(id bigint PRIMARY KEY,code text);INSERT INTO permissions VALUES(1,'product.read'),(2,'product.update');
    CREATE TABLE roles(id bigint PRIMARY KEY,code text);INSERT INTO roles VALUES(1,'USER');
    CREATE TABLE user_roles(user_id bigint,role_id bigint);INSERT INTO user_roles VALUES(1,1),(2,1);
    CREATE TABLE role_permissions(role_id bigint,permission_id bigint);INSERT INTO role_permissions VALUES(1,1),(1,2);
    CREATE TABLE compass_ai_settings(id int,enabled bool,verified_at timestamptz,api_key_encrypted text);INSERT INTO compass_ai_settings VALUES(1,true,now(),'test');
    CREATE TABLE personal_assistant_files(id uuid PRIMARY KEY,user_id bigint,name text,mime text,size int,source text,metadata jsonb,created_at timestamptz,content bytea,extracted_text text);
    CREATE TABLE personal_assistant_jobs(id uuid PRIMARY KEY,user_id bigint,request_id uuid,status text,output_ids jsonb,error_note text,stage text,updated_at timestamptz,title text,kind text,model text,created_at timestamptz DEFAULT now());`);
  await installAiManagementSchema(f.db);
  for (const migration of ["161_subscription_inference", "162_employee_agents", "169_subscription_account_grants"]) {
    await f.db.exec(await readFile("packages/database/migrations/" + migration + ".sql", "utf8"));
  }
  await f.db.exec(
    await readFile(
      "packages/database/migrations/090_assistant_team.sql",
      "utf8",
    ),
  );
  await f.db.exec(
    await readFile(
      "packages/database/migrations/101_assistant_employees.sql",
      "utf8",
    ),
  );
  await f.db.exec(
    await readFile(
      "packages/database/migrations/110_assistant_knowledge.sql",
      "utf8",
    ),
  );
  await f.db.exec(
    await readFile(
      "packages/database/migrations/141_assistant_knowledge_tags.sql",
      "utf8",
    ),
  );
});

afterAll(async () => {
  await f.db?.close();
});

beforeEach(async () => {
  await f.db!.exec(
    "TRUNCATE personal_assistant_employee_tasks,personal_assistant_employees,personal_assistant_team_artifacts,personal_assistant_team_runs,personal_assistant_jobs,personal_assistant_files,ai_model_usage CASCADE",
  );
  f.route.mockReset().mockResolvedValue(model);
  await f.db!.exec(
    "UPDATE compass_ai_settings SET enabled=true; UPDATE agentai_settings SET enabled=false,api_key_encrypted=NULL,verified_at=NULL; TRUNCATE agentai_model_verifications",
  );
  f.queue.mockReset();
  f.fetch.mockReset();
  f.videoCatalog = [];
  vi.stubGlobal("fetch", f.fetch);
});

afterEach(() => vi.unstubAllGlobals());

const jsonResponse = (data: unknown) =>
  Response.json({
    id: "fixture-response",
    created: 1,
    model: "gpt-6.1-sol",
    choices: [
      {
        index: 0,
        finish_reason: "stop",
        message: { role: "assistant", content: JSON.stringify(data) },
      },
    ],
  });

async function seedEmployee(kind: EmployeeKind, name?: string) {
  const id = randomUUID();
  const profile = {
    ...employeeTemplate(kind),
    ...(name ? { name } : {}),
    allowDispatch: true,
    accepting: true,
  };
  await f.db!.query(
    "INSERT INTO personal_assistant_employees(id,user_id,profile) VALUES($1,1,$2::jsonb)",
    [id, JSON.stringify(profile)],
  );
  return { id, version: 1, profile };
}

describe("AI 员工任务执行群核心逻辑", () => {
  it("订阅派单可同时领到两个独立岗位的工作，逆序交付后由质检员分别验收", async () => {
    await f.db!.exec("UPDATE compass_ai_settings SET enabled=false");
    const writer = await seedEmployee("writing", "文案师");
    const editor = await seedEmployee("writing", "编剧");
    writer.profile.preferredEngine = "antigravity";
    editor.profile.preferredEngine = "codex";
    const reviewer = await seedEmployee("review", "质检员");
    const employeeContext = {
      origin: "dispatch" as const,
      employees: [writer, editor, reviewer],
      maxModelCalls: 40,
    };
    const id = randomUUID(),
      lease = randomUUID(),
      client = randomUUID();
    const input = {
      id,
      engine: "native",
      goal: "分别写卖点和短视频剧本",
      useKnowledge: false,
      attachmentIds: [],
      employeeContext,
      settingsVersion: 1,
      settings: employeeTeamSettings(employeeContext),
    };
    expect(input.settings.concurrency).toBe(4);
    await f.db!.query(
      "INSERT INTO personal_assistant_team_runs(id,user_id,request_hash,input,status,lease_id,heartbeat_at) VALUES($1,1,'agents',$2::jsonb,'PLANNING',$3,now())",
      [id, JSON.stringify(input), lease],
    );
    await f.db!.query(
      "INSERT INTO personal_assistant_employee_tasks(run_id,user_id,employee_ids,origin,max_model_calls) VALUES($1,1,$2::uuid[],'dispatch',40)",
      [id, employeeContext.employees.map((e) => e.id)],
    );
    f.route.mockResolvedValue({
      ...model,
      provider: "subscription",
      id: "subscription/auto",
      actual: "subscription-auto",
    });
    const auth = { client, owner: "1" };
    await exchange("1", {
      ...auth,
      op: "start",
      agentSlots: 4,
      engine: "codex",
    });
    const controller = new AbortController();
    const run = runWithAiUser({ userId: "1" }, () =>
      runTeamExecution(
        authorizedCtx,
        { id, user_id: "1", input },
        lease,
        controller.signal,
      ),
    );
    const receive = () =>
      vi.waitFor(
        async () => {
          const result = await exchange("1", { ...auth, op: "poll" });
          if (!("agents" in result) || !result.agents?.task)
            throw Error("awaiting employee");
          return result.agents.task as {
            id: string;
            agent: {
              phase: string;
              employeeId: string;
              preferredEngine?: "codex" | "antigravity";
            };
          };
        },
        { timeout: 3000 },
      );
    const finish = async (
      task: Awaited<ReturnType<typeof receive>>,
      output: unknown,
    ) => {
      expect(
        await exchange("1", {
          ...auth,
          op: "finish",
          agent: true,
          id: task.id,
          answer: JSON.stringify(output),
          engine: task.agent.preferredEngine || "codex",
        }),
      ).toEqual({ accepted: true });
    };
    try {
      const plan = await receive();
      expect(plan.agent.phase).toBe("plan");
      await finish(plan, {
        summary: "卖点和剧本独立撰写",
        steps: [writer, editor].map((e, i) => ({
          id: i ? "script" : "copy",
          title: i ? "编写宣传剧本" : "撰写商品卖点",
          memberId: employeeMemberId(e.id),
          instruction: i ? "提供宣传短片剧本" : "提供新品卖点介绍",
          dependencies: [],
          difficulty: "simple",
          deliverable: "text",
          acceptance: ["表达清晰准确"],
        })),
      });
      const jobs = [await receive(), await receive()];
      expect(jobs.map((j) => j.agent)).toEqual(
        expect.arrayContaining(
          [writer, editor].map((e) =>
            expect.objectContaining({
              phase: "execute",
              employeeId: e.id,
              preferredEngine: e.profile.preferredEngine,
            }),
          ),
        ),
      );
      for (const job of jobs.reverse())
        await finish(job, {
          status: "completed",
          content:
            job.agent.employeeId === writer.id
              ? "卖点为宽松剪裁。"
              : "镜头从衣袖移到领口。",
        });
      for (let i = 0; i < 2; i++) {
        const job = await receive();
        expect(job.agent).toMatchObject({
          phase: "review",
          employeeId: reviewer.id,
        });
        await finish(job, { accepted: true, review: "符合要求，验收通过。" });
      }
      expect((await run).status).toBe("DONE");
      expect(f.fetch).not.toHaveBeenCalled();
      const view = await readTeamRun(authorizedCtx, id, "employee");
      expect(
        view.artifacts.filter((a) => a.status === "ACCEPTED"),
      ).toHaveLength(2);
    } finally {
      controller.abort();
      await run.catch(() => {});
      await exchange("1", { ...auth, op: "stop" });
    }
  }, 15000);

  it("两级漏斗第一级：<=4 人全保留，>4 人时零 Token 预筛优先命中相关岗位、点名与质检员", () => {
    const mkRow = (
      id: string,
      kind: EmployeeKind,
      name: string,
      priority = 5,
    ) => ({
      id,
      profile: {
        ...employeeTemplate(kind),
        name,
        priority,
        allowDispatch: true,
        accepting: true,
      },
    });

    const smallTeam = [
      mkRow("e1", "image", "修图师"),
      mkRow("e2", "review", "质检员"),
      mkRow("e3", "writing", "文案师"),
    ];
    expect(
      selectDispatchEmployeesForGoal(
        smallTeam,
        "修图",
        ["image/jpeg"],
        new Map(),
      ).map((r) => r.id),
    ).toEqual(["e1", "e2", "e3"]);

    const largeTeam = [
      mkRow("e1", "custom", "资产管理员", 9),
      mkRow("e2", "research", "情报员", 9),
      mkRow("e3", "writing", "文案师", 9),
      mkRow("e4", "custom", "数据分析师", 9),
      mkRow("e5", "video", "剪辑师", 5),
      mkRow("e6", "image", "修图师", 3),
      mkRow("e7", "review", "质检员", 5),
      mkRow("e8", "custom", "阿花专员", 1),
    ];
    const loads = new Map([
      ["e7", { active_tasks: 0, queued_tasks: 0 }],
      ["e6", { active_tasks: 0, queued_tasks: 0 }],
    ]);

    const selected = selectDispatchEmployeesForGoal(
      largeTeam,
      "帮我精修这批商品主图，并叫上阿花专员核对款号",
      ["image/png"],
      loads,
    );
    const selectedIds = selected.map((r) => r.id);

    expect(selected.length).toBeLessThanOrEqual(maxEmployeesPerTask);
    // 必包含在职质检员、修图师及被显式点名的阿花专员
    expect(selectedIds).toContain("e7");
    expect(selectedIds).toContain("e6");
    expect(selectedIds).toContain("e8");
  });

  it("两级漏斗第二级 + 真实群聊流：规划定编收缩未参战挂名员工，并记录派工/交付/驳回/通过/收尾全事件", async () => {
    const writer = await seedEmployee("writing", "文案师");
    const retoucher = await seedEmployee("image", "修图师");
    const reviewer = await seedEmployee("review", "质检员");

    const runId = randomUUID();
    const lease = randomUUID();
    const goal = "撰写新品详情页卖点文案并质检验收";
    const employeeContext = {
      origin: "dispatch" as const,
      employees: [writer, retoucher, reviewer],
      maxModelCalls: 40,
    };
    const input = {
      id: runId,
      engine: "native" as const,
      goal,
      groupName: "新品详情页文案群",
      attachmentIds: [],
      useKnowledge: false,
      model: "engine/fixed",
      settings: employeeTeamSettings(employeeContext),
      employeeContext,
      settingsVersion: 1,
    };

    await f.db!.query(
      "INSERT INTO personal_assistant_team_runs(id,user_id,request_hash,input,status,lease_id,heartbeat_at) VALUES($1,1,'hash-group',$2::jsonb,'PLANNING',$3,now())",
      [runId, JSON.stringify(input), lease],
    );
    await f.db!.query(
      "INSERT INTO personal_assistant_employee_tasks(run_id,user_id,employee_ids,origin,max_model_calls) VALUES($1,1,$2::uuid[],'dispatch',40)",
      [runId, [writer.id, retoucher.id, reviewer.id]],
    );

    // 1) plan 只派给文案师，未给修图师派工
    f.fetch
      .mockResolvedValueOnce(
        jsonResponse({
          summary: "由文案师主笔撰写卖点，质检员把关验收。",
          steps: [
            {
              id: "copy",
              title: "撰写详情页核心卖点",
              memberId: employeeMemberId(writer.id),
              instruction: "输出核心卖点与面料说明",
              dependencies: [],
              difficulty: "simple",
              deliverable: "text",
              acceptance: ["卖点清晰准确"],
            },
          ],
        }),
      )
      // 2) 第1轮执行交付
      .mockResolvedValueOnce(
        jsonResponse({ status: "completed", content: "第一版：真丝质感轻盈。" }),
      )
      // 3) 第1轮质检驳回返工
      .mockResolvedValueOnce(
        jsonResponse({ accepted: false, review: "请补充克重与洗护说明。" }),
      )
      // 4) 第2轮返工交付
      .mockResolvedValueOnce(
        jsonResponse({
          status: "completed",
          content: "第二版：19姆米桑蚕丝，冷水轻柔手洗。",
        }),
      )
      // 5) 第2轮质检通过
      .mockResolvedValueOnce(
        jsonResponse({ accepted: true, review: "克重与洗护说明完整，验收通过。" }),
      );

    const done = await runTeamExecution(
      authorizedCtx,
      { id: runId, user_id: "1", input },
      lease,
      new AbortController().signal,
    );
    expect(done.status).toBe("DONE");

    // 校验数据库中的 employee_ids 已同步定编收缩（剔除挂名修图师）
    const taskRow = (
      await f.db!.query(
        "SELECT employee_ids::text[] AS ids FROM personal_assistant_employee_tasks WHERE run_id=$1::uuid",
        [runId],
      )
    ).rows[0] as { ids: string[] };
    expect(taskRow.ids).toEqual([writer.id, reviewer.id]);
    expect(taskRow.ids).not.toContain(retoucher.id);

    // 校验 readTeamRun 群聊消息事件序列与字段
    const view = await readTeamRun(authorizedCtx, runId, "employee");
    expect(view.groupName).toBe("新品详情页文案群");
    expect(view.activeEmployeeIds).toEqual([writer.id, reviewer.id]);
    expect(view.groupMessages?.map((m) => m.kind)).toEqual([
      "group_created",
      "step_assigned",
      "step_delivered",
      "review_rejected",
      "step_assigned",
      "step_delivered",
      "review_passed",
      "group_completed",
    ]);

    // 校验 listEmployeeTasks 摘要同步带有群名、定编名单与最新群消息
    const listed = await listEmployeeTasks(authorizedCtx);
    expect(listed[0]).toMatchObject({
      id: runId,
      groupName: "新品详情页文案群",
      activeEmployeeIds: [writer.id, reviewer.id],
      latestGroupMessage: { kind: "group_completed" },
    });
  });

  it("群内补充资料会追加 user_reply 群消息并让任务重新进入 QUEUED", async () => {
    const writer = await seedEmployee("writing", "文案师");
    const runId = randomUUID();
    const lease = randomUUID();
    const employeeContext = {
      origin: "dispatch" as const,
      employees: [writer],
      maxModelCalls: 40,
    };
    const input = {
      id: runId,
      engine: "native" as const,
      goal: "补全详情页面料说明",
      groupName: "面料核对群",
      attachmentIds: [],
      useKnowledge: false,
      model: "engine/fixed",
      settings: employeeTeamSettings(employeeContext),
      employeeContext,
      settingsVersion: 1,
    };

    await f.db!.query(
      "INSERT INTO personal_assistant_team_runs(id,user_id,request_hash,input,status,lease_id,heartbeat_at) VALUES($1,1,'hash-supp',$2::jsonb,'PLANNING',$3,now())",
      [runId, JSON.stringify(input), lease],
    );
    await f.db!.query(
      "INSERT INTO personal_assistant_employee_tasks(run_id,user_id,employee_ids,origin,max_model_calls) VALUES($1,1,$2::uuid[],'dispatch',40)",
      [runId, [writer.id]],
    );

    f.fetch.mockResolvedValueOnce(
      jsonResponse({ summary: "请告知商品面料成分。", steps: [] }),
    );
    await runTeamExecution(
      authorizedCtx,
      { id: runId, user_id: "1", input },
      lease,
      new AbortController().signal,
    );

    const beforeReply = await readTeamRun(authorizedCtx, runId, "employee");
    expect(beforeReply.status).toBe("NEEDS_USER");
    expect(beforeReply.groupMessages?.map((m) => m.kind)).toContain(
      "needs_input",
    );

    const waitingSummary = (await listEmployeeTasks(authorizedCtx))[0];
    await supplementEmployeeTask(authorizedCtx, runId, {
      requestId: waitingSummary.inputRequestId!,
      text: "100% 精梳长绒棉",
      attachmentIds: [],
    });

    const afterReply = await readTeamRun(authorizedCtx, runId, "employee");
    expect(afterReply.status).toBe("QUEUED");
    expect(afterReply.groupMessages?.at(-1)).toMatchObject({
      kind: "user_reply",
      text: "100% 精梳长绒棉",
    });
    expect(await claimAssistantRun(randomUUID())).toBeTruthy();
  });

  it("create_employee_task_group 工具支持主对话自动建群、推送直达卡片并拦截无权限请求", async () => {
    await seedEmployee("image", "修图师");
    await seedEmployee("review", "质检员");

    expect(
      assistantToolDefinitions(authorizedCtx).some(
        (t) => t.function.name === "create_employee_task_group",
      ),
    ).toBe(true);
    expect(
      assistantToolDefinitions(unauthorizedCtx).some(
        (t) => t.function.name === "create_employee_task_group",
      ),
    ).toBe(false);

    const session: AssistantToolSession = {
      evidence: [],
      actions: [],
      memorySuggestions: [],
    };

    // 1) 无权限调用被拦截且不落库
    const denied = (await executeAssistantTool(
      unauthorizedCtx,
      "create_employee_task_group",
      JSON.stringify({
        goal: "精修这批商品主图",
        groupName: "主图精修群",
        preferredEmployeeNames: [],
      }),
      session,
      true,
      [],
    )) as { ok: boolean; summary: string };
    expect(denied.ok).toBe(false);
    expect(denied.summary).toContain("无权访问");

    // 2) 具备权限的用户调用自动建群并推入直达卡片
    const okResult = (await executeAssistantTool(
      authorizedCtx,
      "create_employee_task_group",
      JSON.stringify({
        goal: "精修新品马甲主图并独立质检验收",
        groupName: "马甲主图交付群",
        preferredEmployeeNames: ["修图师"],
      }),
      session,
      true,
      [],
    )) as {
      ok: boolean;
      taskId: string;
      groupName: string;
      members: string[];
      href: string;
    };

    expect(okResult.ok).toBe(true);
    expect(okResult.groupName).toBe("马甲主图交付群");
    expect(okResult.members).toContain("修图师");
    expect(okResult.members).toContain("质检员");
    expect(okResult.href).toBe(
      `/my-workspace?assistant=employees&group=${okResult.taskId}`,
    );

    const card = session.evidence.at(-1)!;
    expect(card.ok).toBe(true);
    expect(card.title).toContain("马甲主图交付群");
    expect(card.href).toBe(okResult.href);
  });

  it("纯思考耗尽输出额度（finish_reason=length 且无正文/工具）时免费扩容额度重试 1 次且总配额不多扣", async () => {
    const writer = await seedEmployee("writing", "文案师");
    const reviewer = await seedEmployee("review", "质检员");
    const runId = randomUUID();
    const lease = randomUUID();
    const employeeContext = {
      origin: "dispatch" as const,
      employees: [writer, reviewer],
      maxModelCalls: 40,
    };
    const input = {
      id: runId,
      engine: "native" as const,
      goal: "给序缇做一张2027年新春海报规划方案",
      groupName: "新春海报筹备群",
      attachmentIds: [],
      useKnowledge: false,
      model: "engine/fixed",
      settings: employeeTeamSettings(employeeContext),
      employeeContext,
      settingsVersion: 1,
    };

    await f.db!.query(
      "INSERT INTO personal_assistant_team_runs(id,user_id,request_hash,input,status,lease_id,heartbeat_at) VALUES($1,1,'hash-len-retry',$2::jsonb,'PLANNING',$3,now())",
      [runId, JSON.stringify(input), lease],
    );
    await f.db!.query(
      "INSERT INTO personal_assistant_employee_tasks(run_id,user_id,employee_ids,origin,max_model_calls) VALUES($1,1,$2::uuid[],'dispatch',40)",
      [runId, [writer.id, reviewer.id]],
    );

    // 第 1 次 plan：模拟纯思考耗尽输出额度（无正文、无工具调用、finish_reason=length）
    f.fetch
      .mockResolvedValueOnce(
        Response.json({
          id: "fixture-truncated-plan",
          created: 1,
          model: "gpt-6.1-sol",
          choices: [
            {
              index: 0,
              finish_reason: "length",
              message: { role: "assistant", content: "" },
            },
          ],
          usage: {
            completion_tokens: 8192,
            completion_tokens_details: { reasoning_tokens: 8192 },
          },
        }),
      )
      // 第 2 次 plan（自动扩容到 16384 并重试）：返回完整规划
      .mockResolvedValueOnce(
        jsonResponse({
          summary: "按品牌新春主视觉输出完整文案与构图脚本。",
          steps: [
            {
              id: "poster-brief",
              title: "撰写海报主题与版式脚本",
              memberId: employeeMemberId(writer.id),
              instruction: "输出2027新春海报文案和主视觉规范",
              dependencies: [],
              difficulty: "simple",
              deliverable: "text",
              acceptance: ["主标语醒目且符合序缇风格"],
            },
          ],
        }),
      )
      // 执行交付
      .mockResolvedValueOnce(
        jsonResponse({
          status: "completed",
          content: "2027序缇新春海报脚本：红金暖调、羊绒质感、新春焕新主题。",
        }),
      )
      // 质检通过
      .mockResolvedValueOnce(
        jsonResponse({ accepted: true, review: "主视觉文案与风格完整通过。" }),
      );

    const done = await runTeamExecution(
      authorizedCtx,
      { id: runId, user_id: "1", input },
      lease,
      new AbortController().signal,
    );
    expect(done.status).toBe("DONE");

    const maxTokensHistory = f.fetch.mock.calls.map((call) => {
      const init = call[1] as { body?: string };
      return JSON.parse(String(init?.body || "{}")).max_tokens;
    });
    expect(maxTokensHistory).toEqual([8192, 16384, 12288, 4096]);

    // 扩容重试免费，不额外扣除模型调用配额：plan(1) + execute(1) + review(1) = 3
    const task = (await listEmployeeTasks(authorizedCtx)).find(
      (t) => t.id === runId,
    );
    expect(task?.modelCalls).toBe(3);
  });

  it("主输入框切换为 AI 员工执行群或单人 @员工 / 补充资料模式时能正确路由", () => {
    const groupRoute = workbenchDraftTarget("帮我精修这批冬装主图", {
      target: { mode: "employees" },
      messages: [],
      native: false,
      attachments: false,
    });
    expect(groupRoute).toEqual({
      kind: "employees",
      label: "AI 员工执行群",
    });

    const singleRoute = workbenchDraftTarget("帮我剪一条 15 秒短视频", {
      target: {
        mode: "employee",
        employeeId: "emp-video",
        employeeName: "视频师",
      },
      messages: [],
      native: false,
      attachments: false,
    });
    expect(singleRoute).toEqual({
      kind: "employees",
      label: "@视频师",
    });

    const supplementRoute = workbenchDraftTarget("已补充新素材", {
      target: {
        mode: "employee",
        employeeId: "emp-video",
        employeeName: "视频师",
        replyTo: { taskId: "t1", requestId: "r1", title: "生成宣传片" },
      },
      messages: [],
      native: false,
      attachments: true,
    });
    expect(supplementRoute).toEqual({
      kind: "employees",
      label: "@视频师 · 补充",
    });

    const employees = [
      { id: "e1", name: "修图师", kind: "image" },
      { id: "e2", name: "视频师", kind: "video" },
      { id: "e3", name: "文案师", kind: "copy" },
    ];

    expect(extractActiveAtMention("@")).toEqual({ query: "", start: 0, end: 1 });
    expect(extractActiveAtMention("@修")).toEqual({ query: "修", start: 0, end: 2 });
    expect(extractActiveAtMention("帮我联系 test@example.com")).toBeUndefined();

    expect(filterMentionCandidates("修", employees).map((c) => c.label)).toEqual([
      "修图师",
    ]);
    expect(filterMentionCandidates("", employees).map((c) => c.label)).toEqual([
      "AI 员工执行群",
      "修图师",
      "视频师",
      "文案师",
    ]);

    expect(matchLeadingEmployeeMention("@修图师", employees)).toEqual({
      mode: "employee",
      employeeId: "e1",
      employeeName: "修图师",
      remainder: "",
    });
    expect(
      matchLeadingEmployeeMention("@修图师 帮我把背景换白", employees),
    ).toEqual({
      mode: "employee",
      employeeId: "e1",
      employeeName: "修图师",
      remainder: "帮我把背景换白",
    });
    expect(
      workbenchDraftTarget("@修图师", {
        messages: [],
        native: false,
        attachments: false,
        employees,
      }),
    ).toEqual({
      kind: "employees",
      label: "@修图师",
    });
  });

  it("safeAgentError 透传多供应商业务错误并严格脱敏密钥，屏蔽 SQL/堆栈内部错误", () => {
    const scrubbed = safeAgentError(
      new Error("百炼参考图须为 256～5760 像素，key=sk-secret-123 Bearer tok-456"),
    );
    expect(scrubbed).not.toContain("sk-secret-123");
    expect(scrubbed).not.toContain("tok-456");
    expect(scrubbed).toContain("百炼参考图须为 256～5760 像素");
    expect(scrubbed).toContain("[密钥已隐藏]");
    expect(scrubbed).toContain("Bearer [已隐藏]");
    expect(
      safeAgentError(new Error("三宝影像工坊账号积分不足，请充值后重试")),
    ).toBe("三宝影像工坊账号积分不足，请充值后重试");
    expect(
      safeAgentError(new Error("AgentAI 提示词为空或超过当前模型限制")),
    ).toBe("AgentAI 提示词为空或超过当前模型限制");
    expect(
      safeAgentError(new Error("MiniMax-H3 不支持 15 秒；支持 4、5、10 秒")),
    ).toBe("MiniMax-H3 不支持 15 秒；支持 4、5、10 秒");
    expect(
      safeAgentError(new Error("SELECT * FROM users WHERE id=1 failed at foo.ts:10")),
    ).toBe("任务处理失败，请检查素材与参数后重新发起；未自动重试");
  });

  it("后台视频任务 FAILED 时透传真实 error_note 到群聊；入队前 400 参数预检错误会交还视频师自动修正重试", async () => {
    await f.db!.exec(
      "INSERT INTO permissions VALUES(3,'aigc.use') ON CONFLICT DO NOTHING; INSERT INTO role_permissions VALUES(1,3) ON CONFLICT DO NOTHING;",
    );
    const videographer = await seedEmployee("video", "视频师");
    const reviewer = await seedEmployee("review", "质检员");

    f.videoCatalog = [
      {
        id: "engine/video-bailian-minimax-h3",
        name: "阿里云百炼 · MiniMax-H3",
        model: "MiniMax/MiniMax-H3",
        durations: [4, 5, 10],
        aspects: ["9:16"],
        minImages: 1,
        maxImages: 3,
        resolution: "768P",
        maxPromptChars: 7000,
      },
    ];

    const refImageId = randomUUID();
    const validJpg = await sharp({
      create: {
        width: 320,
        height: 480,
        channels: 3,
        background: { r: 210, g: 90, b: 60 },
      },
    })
      .jpeg()
      .toBuffer();
    await f.db!.query(
      "INSERT INTO personal_assistant_files VALUES($1,1,'ref.jpg','image/jpeg',$2,'uploaded','{}',now(),$3,'')",
      [refImageId, validJpg.length, validJpg],
    );

    // 场景 A：入队前 400 预检（如不支持 15 秒）交还视频师 LLM 自动改为 10 秒后提交成功
    const runIdA = randomUUID();
    const leaseA = randomUUID();
    const employeeContext = {
      origin: "dispatch" as const,
      employees: [videographer, reviewer],
      maxModelCalls: 40,
    };
    const inputA = {
      id: runIdA,
      engine: "native" as const,
      goal: "制作竖屏宣传视频",
      groupName: "视频自纠群",
      attachmentIds: [refImageId],
      useKnowledge: false,
      model: "engine/fixed",
      settings: employeeTeamSettings(employeeContext),
      employeeContext,
      settingsVersion: 1,
    };
    await f.db!.query(
      "INSERT INTO personal_assistant_team_runs(id,user_id,request_hash,input,status,lease_id,heartbeat_at) VALUES($1,1,'hash-vid-retry',$2::jsonb,'PLANNING',$3,now())",
      [runIdA, JSON.stringify(inputA), leaseA],
    );
    await f.db!.query(
      "INSERT INTO personal_assistant_employee_tasks(run_id,user_id,employee_ids,origin,max_model_calls) VALUES($1,1,$2::uuid[],'dispatch',40)",
      [runIdA, [videographer.id, reviewer.id]],
    );

    const outVideoId = randomUUID();
    const jobIdA = randomUUID();
    f.queue.mockImplementationOnce(async () => {
      await f.db!.query(
        "INSERT INTO personal_assistant_files VALUES($1,1,'成片.mp4','video/mp4',256,'generated','{\"duration\":10}'::jsonb,now(),$2,'')",
        [outVideoId, Buffer.from("mp4-bytes")],
      );
      await f.db!.query(
        "INSERT INTO personal_assistant_jobs(id,user_id,request_id,status,output_ids) VALUES($1,1,$2,'DONE',$3::jsonb)",
        [jobIdA, runIdA, JSON.stringify([outVideoId])],
      );
      return { id: jobIdA, status: "QUEUED" };
    });

    const videoToolCall = (callId: string, duration: number) =>
      Response.json({
        id: `tool-${callId}`,
        created: 1,
        model: "gpt-6.1-sol",
        choices: [
          {
            index: 0,
            finish_reason: "tool_calls",
            message: {
              role: "assistant",
              content: null,
              tool_calls: [
                {
                  id: callId,
                  type: "function",
                  function: {
                    name: "generate_video",
                    arguments: JSON.stringify({
                      title: "竖屏宣传视频",
                      prompt: "庭院模特展示成片",
                      referenceIds: [refImageId],
                      duration,
                      aspectRatio: "9:16",
                    }),
                  },
                },
              ],
            },
          },
        ],
      });

    f.fetch
      // 1) 规划
      .mockResolvedValueOnce(
        jsonResponse({
          summary: "制作竖屏视频并质检验收。",
          steps: [
            {
              id: "make-video",
              title: "生成竖屏宣传视频",
              memberId: employeeMemberId(videographer.id),
              instruction: "使用参考图制作 9:16 视频",
              dependencies: [],
              difficulty: "simple",
              deliverable: "video",
              acceptance: ["交付可播放的视频文件"],
            },
          ],
        }),
      )
      // 2) 第1次视频师调用 15 秒 -> 命中本地目录不匹配并返回工具自纠提示，不消耗队列/计费
      .mockResolvedValueOnce(videoToolCall("call-bad-15s", 15))
      // 3) 视频师收到提示后改用 10 秒再次调用 generate_video -> 成功入队交付
      .mockResolvedValueOnce(videoToolCall("call-ok-10s", 10))
      // 4) 视频师收尾总结
      .mockResolvedValueOnce(
        jsonResponse({ status: "completed", content: "已改用 10 秒完成视频生成。" }),
      )
      // 5) 质检员验收通过
      .mockResolvedValueOnce(
        jsonResponse({ accepted: true, review: "成片画幅和内容符合要求。" }),
      );

    const doneA = await runTeamExecution(
      { ...authorizedCtx, actor: { ...authorizedCtx.actor, permissions: ["product.read", "product.update", "aigc.use"] } },
      { id: runIdA, user_id: "1", input: inputA },
      leaseA,
      new AbortController().signal,
    );
    expect(doneA.state.steps[0].status).toBe("DONE");
    expect(doneA.status).toBe("DONE");
    expect(f.queue).toHaveBeenCalledTimes(1);
    // 验证视频师工具消息收到了自纠提示
    const thirdCallBody = JSON.stringify(f.fetch.mock.calls[2]);
    expect(thirdCallBody).toContain("4/5/10秒");

    // 场景 B：若后台文件任务入队后在 Worker 中失败（FAILED），waitJob 必须把 error_note 透传出来
    const runIdB = randomUUID();
    const leaseB = randomUUID();
    const inputB = { ...inputA, id: runIdB, goal: "测试真实失败提示透传" };
    await f.db!.query(
      "INSERT INTO personal_assistant_team_runs(id,user_id,request_hash,input,status,lease_id,heartbeat_at) VALUES($1,1,'hash-vid-fail',$2::jsonb,'PLANNING',$3,now())",
      [runIdB, JSON.stringify(inputB), leaseB],
    );
    await f.db!.query(
      "INSERT INTO personal_assistant_employee_tasks(run_id,user_id,employee_ids,origin,max_model_calls) VALUES($1,1,$2::uuid[],'dispatch',40)",
      [runIdB, [videographer.id, reviewer.id]],
    );
    const jobIdB = randomUUID();
    f.queue.mockImplementationOnce(async () => {
      await f.db!.query(
        "INSERT INTO personal_assistant_jobs(id,user_id,request_id,status,output_ids,error_note) VALUES($1,1,$2,'FAILED','[]'::jsonb,'三宝影像工坊账号积分不足，请充值后重试')",
        [jobIdB, runIdB],
      );
      return { id: jobIdB, status: "QUEUED" };
    });
    f.fetch
      .mockResolvedValueOnce(
        jsonResponse({
          summary: "制作视频",
          steps: [
            {
              id: "make-video-b",
              title: "生成视频",
              memberId: employeeMemberId(videographer.id),
              instruction: "生成10秒视频",
              dependencies: [],
              difficulty: "simple",
              deliverable: "video",
              acceptance: ["成功交付"],
            },
          ],
        }),
      )
      .mockResolvedValueOnce(videoToolCall("call-fail-b", 10));

    const waitingB = await runTeamExecution(
      { ...authorizedCtx, actor: { ...authorizedCtx.actor, permissions: ["product.read", "product.update", "aigc.use"] } },
      { id: runIdB, user_id: "1", input: inputB },
      leaseB,
      new AbortController().signal,
    );
    expect(waitingB.status).toBe("NEEDS_USER");
    const viewB = await readTeamRun(authorizedCtx, runIdB, "employee");
    expect(viewB.groupMessages?.at(-1)?.text).toContain(
      "三宝影像工坊账号积分不足，请充值后重试",
    );
  });

  it("宣传片与策划需求附加截图时不错杀视频师与文案师，且支持自定义岗词干与保底标准四岗", async () => {
    const mkRow = (
      id: string,
      kind: EmployeeKind,
      name: string,
      instructions?: string,
      priority = 5,
    ) => ({
      id,
      profile: {
        ...employeeTemplate(kind),
        name,
        ...(instructions ? { instructions } : {}),
        priority,
        allowDispatch: true,
        accepting: true,
      },
    });

    const fullTeam = [
      mkRow("img", "image", "修图师"),
      mkRow("vid", "video", "视频师"),
      mkRow("wrt", "writing", "文案师"),
      mkRow("res", "research", "研究员"),
      mkRow("rev", "review", "质检员"),
      mkRow("ast", "custom", "资产管理员", "负责管理品牌资产档案与台账目录"),
      mkRow("org", "custom", "整理师", "负责整理归档各类散落素材文件"),
      mkRow("pub", "custom", "发布师", "负责多渠道上架排期与发布操作"),
      mkRow("drw", "custom", "制图师", "负责生成产品尺寸示意图与规格图", 8),
      mkRow("dat", "custom", "数据分析师", "负责汇总每日成交与转化报表", 8),
    ];

    // 1) 宣传片 + 30秒 + 策划 + 截图：精准包含质检员、视频师、文案师、修图师，排除无关的研究员与 custom 岗
    const promoIds = selectDispatchEmployeesForGoal(
      fullTeam,
      "给刚才AI员工拉群执行任务的过程策划制作一条30秒的产品功能宣传片",
      ["image/png"],
      new Map(),
    ).map((r) => r.id);
    expect(promoIds).toEqual(expect.arrayContaining(["rev", "vid", "wrt", "img"]));
    expect(promoIds).not.toContain("res");
    expect(promoIds).not.toContain("ast");
    expect(promoIds).not.toContain("org");
    expect(promoIds).not.toContain("pub");
    expect(promoIds).not.toContain("drw");
    expect(promoIds).not.toContain("dat");

    // 2) 极端口语化且无显式关键词的需求 + 图片附件：四核心职能仍全部保底留给规划模型定编
    const vagueIds = selectDispatchEmployeesForGoal(
      fullTeam,
      "把刚才的新功能包装一下对外亮相",
      ["image/png"],
      new Map(),
    ).map((r) => r.id);
    expect(vagueIds).toEqual(expect.arrayContaining(["rev", "img", "vid", "wrt", "res"]));

    // 3) 自定义岗词干命中："整理"、"发布" 命中 "整理师"、"发布师"
    const customIds = selectDispatchEmployeesForGoal(
      fullTeam,
      "帮我整理并发布这些素材",
      [],
      new Map(),
    ).map((r) => r.id);
    expect(customIds).toEqual(expect.arrayContaining(["rev", "org", "pub"]));

    // 4) 主对话 create_employee_task_group 传入单个 preferredEmployeeNames 时，不把跨岗位需求锁死成单人
    await seedEmployee("image", "修图师");
    await seedEmployee("video", "视频师");
    await seedEmployee("writing", "文案师");
    await seedEmployee("research", "研究员");
    await seedEmployee("review", "质检员");
    await seedEmployee("custom", "资产管理员");

    const session: AssistantToolSession = {
      evidence: [],
      actions: [],
      memorySuggestions: [],
    };
    const res = (await executeAssistantTool(
      authorizedCtx,
      "create_employee_task_group",
      JSON.stringify({
        goal: "给刚才AI员工拉群执行任务的过程策划制作一条30秒的产品功能宣传片",
        groupName: "功能宣传片群",
        preferredEmployeeNames: ["修图师"],
      }),
      session,
      true,
      [],
    )) as { ok: boolean; members: string[] };

    expect(res.ok).toBe(true);
    expect(res.members).toEqual(
      expect.arrayContaining(["修图师", "视频师", "文案师", "质检员"]),
    );
  });

  it("纯修图任务精准选人：fast 仅选修图师，strict 仅选质检员与修图师，绝不误拉导演、剪辑师与创意总监", () => {
    const mkRow = (
      id: string,
      kind: EmployeeKind,
      name: string,
      instructions: string,
    ) => ({
      id,
      profile: {
        ...employeeTemplate(kind),
        name,
        instructions,
        priority: 5,
        allowDispatch: true,
        accepting: true,
      },
    });
    const studioTeam = [
      mkRow("img", "image", "修图师", "负责商品图片批量精修、调色与细节保真"),
      mkRow("rev", "review", "质检员", "负责独立验收交付结果"),
      mkRow("vid", "video", "视频师", "负责服装视频制作与剪辑"),
      mkRow("wrt", "writing", "文案师", "负责商品标题与卖点文案撰写"),
      mkRow("res", "research", "研究员", "负责市场与竞品调研分析"),
      mkRow(
        "dir",
        "custom",
        "商业视觉创意总监",
        "负责电商视觉风格策划、品牌调性规范、拍摄画面设计与效果优化",
      ),
      mkRow("edt", "custom", "剪辑师", "负责本机目录视频素材批量剪辑制作与预览输出"),
      mkRow("mov", "custom", "导演", "负责短视频剧情分镜创作、拍摄指导与服装画面验收"),
      mkRow("ast", "custom", "资产管理员", "负责管理品牌资产档案与本机目录台账"),
    ];
    const retouchGoal =
      "按知识库修图规范批量精修本机文件夹 D:\\Users\\Administrator\\Desktop\\修图测试 中的商品图片，保留面料细节与高清成品";

    const fastPicked = selectDispatchEmployeesForGoal(
      studioTeam,
      retouchGoal,
      [],
      new Map(),
      { reviewMode: "fast" },
    ).map((r) => r.id);
    expect(fastPicked).toEqual(["img"]);

    const strictPicked = selectDispatchEmployeesForGoal(
      studioTeam,
      retouchGoal,
      [],
      new Map(),
      { reviewMode: "strict" },
    ).map((r) => r.id);
    expect(strictPicked).toEqual(["rev", "img"]);
  });
});
