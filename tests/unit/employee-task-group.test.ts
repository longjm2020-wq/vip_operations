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
import { readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import type { Tx } from "../../packages/database/src/index.js";
import type { Context } from "../../apps/api/src/core.js";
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
  decryptSecret: () => "test-only-credential",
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
  publicTeamVideoCatalog: async () => [],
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
import { workbenchDraftTarget } from "../../apps/web/src/assistant-draft-target.js";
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

  it("主输入框切换为 AI 员工执行群模式时能正确路由至执行群发令通道", () => {
    const route = workbenchDraftTarget("帮我精修这批冬装主图", {
      target: { mode: "employees" },
      messages: [],
      native: false,
      attachments: false,
    });
    expect(route).toEqual({
      kind: "employees",
      label: "AI 员工执行群",
    });
  });
});
