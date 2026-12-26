/**
 * 小序缺岗自动新建 AI 员工全链路单元测试：
 * 1. 下达短剧任务自动发现缺少「编剧」「导演」并新建入列，自动关联匹配知识库笔记与共享创作资产，二次派单幂等复用；
 * 2. 单员工空间下达跨职能复合短剧任务时自动扩编补岗升级拉群，常规单人任务保持 direct 模式不误建；
 * 3. PLANNING 阶段大模型通过 newEmployees 动态招募长尾专业岗位（含中文 tempId 容错）并在群聊发布 employees_recruited 通知。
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
import type { Row, Tx } from "../../packages/database/src/index.js";
import { type Context } from "../../apps/api/src/core.js";
import {
  employeeMemberId,
  employeeProfileSchema,
  employeeTemplate,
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
  "../../apps/api/src/ai-quota-router.js",
  async (original) => ({
    ...(await original<
      typeof import("../../apps/api/src/ai-quota-router.js")
    >()),
    hasAnyReadyChatChannel: async () => true,
  }),
);

import {
  continueEmployeeTask,
  createEmployeeTask,
  listEmployees,
  readEmployeeTask,
} from "../../apps/api/src/modules/workspace/assistant-employees.js";
import {
  executeAssistantTool,
  type AssistantToolSession,
} from "../../apps/api/src/modules/workspace/assistant-tools.js";
import { runTeamExecution } from "../../apps/api/src/modules/workspace/team-executor.js";
import { saveKnowledge } from "../../apps/api/src/modules/workspace/assistant-knowledge.js";

const ctx: Context = {
  actor: {
    id: "1",
    username: "boss",
    displayName: "测试总监",
    permissions: ["product.read", "product.update"],
    roleCodes: ["USER"],
  },
  requestId: "auto-recruit-test",
  key: "auto-recruit-test",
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

beforeAll(async () => {
  f.db = new PGlite();
  await f.db.exec(`
    CREATE TABLE users(id bigint PRIMARY KEY,username text,display_name text,status text);
    INSERT INTO users VALUES(1,'boss','测试总监','ACTIVE');
    CREATE TABLE permissions(id bigint PRIMARY KEY,code text);
    INSERT INTO permissions VALUES(1,'product.read'),(2,'product.update');
    CREATE TABLE roles(id bigint PRIMARY KEY,code text);
    INSERT INTO roles VALUES(1,'USER');
    CREATE TABLE user_roles(user_id bigint,role_id bigint);
    INSERT INTO user_roles VALUES(1,1);
    CREATE TABLE role_permissions(role_id bigint,permission_id bigint);
    INSERT INTO role_permissions VALUES(1,1),(1,2);
    CREATE TABLE compass_ai_settings(id int,enabled bool,verified_at timestamptz,api_key_encrypted text);
    INSERT INTO compass_ai_settings VALUES(1,true,now(),'test');
    CREATE TABLE personal_assistant_files(id uuid PRIMARY KEY,user_id bigint,name text,mime text,size int,source text,metadata jsonb,created_at timestamptz,content bytea,extracted_text text);
    CREATE TABLE personal_assistant_jobs(id uuid PRIMARY KEY,user_id bigint,request_id uuid,status text,output_ids jsonb,error_note text,stage text,updated_at timestamptz,title text,kind text,model text,created_at timestamptz DEFAULT now());
    CREATE TABLE digital_human_characters(id uuid PRIMARY KEY,user_id bigint NOT NULL,name text NOT NULL,persona text DEFAULT '',voice_name text DEFAULT '',face_asset_id uuid,front_asset_id uuid,back_asset_id uuid,side_asset_id uuid);
    CREATE TABLE commerce_bailian_voices(id uuid PRIMARY KEY,user_id bigint NOT NULL,name text NOT NULL DEFAULT '',model text NOT NULL DEFAULT '',status text NOT NULL DEFAULT 'OK',deleted_at timestamptz,deleting_at timestamptz);
  `);
  await installAiManagementSchema(f.db);
  for (const mig of [
    "090_assistant_team.sql",
    "101_assistant_employees.sql",
    "110_assistant_knowledge.sql",
    "141_assistant_knowledge_tags.sql",
    "142_aigc_creative_asset_grants.sql",
  ]) {
    await f.db.exec(
      await readFile(`packages/database/migrations/${mig}`, "utf8"),
    );
  }
});

afterAll(async () => {
  await f.db?.close();
});

beforeEach(async () => {
  await f.db!.exec(
    "TRUNCATE personal_assistant_employee_tasks,personal_assistant_employees,personal_assistant_team_artifacts,personal_assistant_team_runs,personal_assistant_jobs,personal_assistant_files,assistant_knowledge_notes,aigc_creative_assets,digital_human_characters,ai_model_usage CASCADE",
  );
  f.route.mockReset().mockResolvedValue(model);
  f.queue.mockReset();
  f.fetch.mockReset();
  f.videoCatalog = [];
  vi.stubGlobal("fetch", f.fetch);
});

afterEach(() => vi.unstubAllGlobals());

describe("小序缺岗自动新建相关职能 AI 员工", () => {
  it("下达现代打工人穿越明朝短剧时，自动发现缺少编剧、导演并新建，自动关联对口知识库与共享创作资产且二次派单不重复新建", async () => {
    const retoucher = await seedEmployee("image", "修图师");
    await seedEmployee("writing", "文案师");
    await seedEmployee("video", "视频师");
    await seedEmployee("review", "质检员");

    // 预置公司知识库：1 篇短剧编剧技能、1 篇电影级导演分镜技能
    const scriptNote = await saveKnowledge(ctx, {
      id: randomUUID(),
      version: 0,
      title: "全品类短剧商业编剧、六大戏剧引擎与剧本医生技能_v1",
      content: "# 短剧编剧核心SOP\n前3秒冲突钩子与状态账本。",
      employeeIds: [],
    });
    const directorNote = await saveKnowledge(ctx, {
      id: randomUUID(),
      version: 0,
      title: "电影级商业视频导演、分镜与跨镜头一致性技能_v1",
      content: "# 导演视听分镜规范\n锁定角色与服饰跨镜头一致性锚点。",
      employeeIds: [],
    });

    // 预置 1 个已向修图师开放共享的服饰资产 + 1 个未向任何员工开放的私有道具资产
    const sharedGarmentId = randomUUID();
    const privatePropId = randomUUID();
    await f.db!.query(
      `INSERT INTO aigc_creative_assets(id, user_id, kind, name, description)
       VALUES ($1, 1, 'garment', '明朝飞鱼服', '锦衣卫正红飞鱼服'),
              ($2, 1, 'prop', '未公开私密玉佩', '暂未开放')`,
      [sharedGarmentId, privatePropId],
    );
    await f.db!.query(
      "INSERT INTO aigc_creative_asset_grants(user_id, asset_id, employee_id) VALUES (1, $1, $2)",
      [sharedGarmentId, retoucher.id],
    );

    const session: AssistantToolSession = {
      evidence: [],
      actions: [],
      memorySuggestions: [],
    };
    const res = (await executeAssistantTool(
      ctx,
      "create_employee_task_group",
      JSON.stringify({
        goal: "编写制作一部现代打工人穿越明朝的短剧",
        groupName: "",
        preferredEmployeeNames: [],
      }),
      session,
      true,
      [],
    )) as {
      ok: boolean;
      taskId: string;
      members: string[];
      recruitedEmployees?: string[];
    };

    expect(res.ok).toBe(true);
    expect(res.recruitedEmployees).toEqual(
      expect.arrayContaining(["编剧", "导演"]),
    );
    expect(res.members).toEqual(
      expect.arrayContaining(["编剧", "导演", "修图师", "视频师", "质检员"]),
    );
    expect(session.evidence.at(-1)?.summary).toContain("已自动新建 AI 员工");
    expect(session.evidence.at(-1)?.summary).toContain("编剧");
    expect(session.evidence.at(-1)?.summary).toContain("导演");

    // 校验花名册已真实持久化新增编剧与导演
    const directory = await listEmployees(ctx);
    const writerEmp = directory.employees.find((e) => e.name === "编剧");
    const directorEmp = directory.employees.find((e) => e.name === "导演");
    expect(writerEmp).toBeDefined();
    expect(directorEmp).toBeDefined();
    expect(writerEmp?.kind).toBe("writing");
    expect(directorEmp?.kind).toBe("writing");

    // 校验自动关联了对口公司知识库笔记
    const writerNotes = await f.db!.query<{ note_id: string }>(
      "SELECT note_id FROM assistant_knowledge_grants WHERE user_id=1 AND employee_id=$1",
      [writerEmp!.id],
    );
    expect(writerNotes.rows.map((r) => r.note_id)).toContain(scriptNote.id);

    const directorNotes = await f.db!.query<{ note_id: string }>(
      "SELECT note_id FROM assistant_knowledge_grants WHERE user_id=1 AND employee_id=$1",
      [directorEmp!.id],
    );
    expect(directorNotes.rows.map((r) => r.note_id)).toContain(directorNote.id);

    // 校验自动继承了已向团队共享的明朝飞鱼服，且绝不越权授权未开放的私有道具
    const directorAssets = await f.db!.query<{ asset_id: string }>(
      "SELECT asset_id FROM aigc_creative_asset_grants WHERE user_id=1 AND employee_id=$1",
      [directorEmp!.id],
    );
    expect(directorAssets.rows.map((r) => r.asset_id)).toContain(sharedGarmentId);
    expect(directorAssets.rows.map((r) => r.asset_id)).not.toContain(privatePropId);

    // 再次下达第二部短剧：直接复用已有的编剧与导演，不再重复新建同名员工
    const countBeforeSecond = (await listEmployees(ctx)).employees.length;
    const secondTask = await createEmployeeTask(ctx, {
      id: randomUUID(),
      goal: "再编写制作一部现代程序员穿越唐朝的短剧",
      employeeIds: [],
      attachmentIds: [],
    });
    const countAfterSecond = (await listEmployees(ctx)).employees.length;
    expect(countAfterSecond).toBe(countBeforeSecond);
    expect(secondTask.recruitedEmployees).toBeUndefined();
    expect(secondTask.profiles.map((p) => p.profile.name)).toEqual(
      expect.arrayContaining(["编剧", "导演"]),
    );
  });

  it("在单个员工空间下达跨职能短剧任务时自动扩编新建缺失岗位并升级拉群，常规单人任务保持 direct 模式", async () => {
    const retoucher = await seedEmployee("image", "修图师");

    // 1) 常规单人修图任务：保持 direct 单人执行，不额外建人
    const simpleTask = await createEmployeeTask(ctx, {
      id: randomUUID(),
      employeeId: retoucher.id,
      goal: "把这件明制马面裙商品图抠成纯白底主图",
      attachmentIds: [],
    });
    expect(simpleTask.origin).toBe("direct");
    expect(simpleTask.profiles).toHaveLength(1);
    expect((await listEmployees(ctx)).employees).toHaveLength(1);

    // 2) 在修图师空间直接下达穿越短剧制作：自动扩编新建编剧、导演、视频师、质检员并升级为 dispatch 执行群
    const dramaTask = await createEmployeeTask(ctx, {
      id: randomUUID(),
      employeeId: retoucher.id,
      goal: "编写制作一部现代打工人穿越明朝的短剧",
      attachmentIds: [],
    });
    expect(dramaTask.origin).toBe("dispatch");
    expect(dramaTask.employeeId).toBe(retoucher.id);
    expect(dramaTask.profiles.map((p) => p.profile.name)).toEqual(
      expect.arrayContaining(["修图师", "编剧", "导演", "视频师", "质检员"]),
    );
    expect(dramaTask.recruitedEmployees?.map((r) => r.name)).toEqual(
      expect.arrayContaining(["编剧", "导演", "视频师", "质检员"]),
    );
  });

  it("PLANNING 阶段支持大模型通过 newEmployees 动态招募长尾专业岗位（含中文 tempId 容错）并在群聊输出入列通知", async () => {
    const writer = await seedEmployee("writing", "文案师");
    const reviewer = await seedEmployee("review", "质检员");

    const createdTask = await createEmployeeTask(ctx, {
      id: randomUUID(),
      goal: "策划一场明代非遗点茶文化快闪展陈方案",
      employeeIds: [],
      attachmentIds: [],
    });

    const lease = randomUUID();
    await f.db!.query(
      "UPDATE personal_assistant_team_runs SET status='PLANNING', lease_id=$2::uuid WHERE id=$1::uuid",
      [createdTask.id, lease],
    );
    const runRow = (
      await f.db!.query<Row>(
        "SELECT * FROM personal_assistant_team_runs WHERE id=$1::uuid",
        [createdTask.id],
      )
    ).rows[0];

    let callSeq = 0;
    f.fetch.mockImplementation(async () => {
      callSeq += 1;
      if (callSeq === 1) {
        // 规划师发现缺少「非遗策展师」，返回中文 tempId 验证自动归一化容错
        return jsonResponse({
          summary: "由新招募的非遗策展师与文案师配合完成展陈方案",
          newEmployees: [
            {
              tempId: "非遗策展专家",
              name: "非遗策展师",
              kind: "custom",
              instructions: "负责明代茶文化考据、空间动线设计与互动展陈策划",
              skill: "## 步骤\n1. 考据器物礼仪\n2. 设计展区动线",
              acceptance: "包含完整展区动线与器物清单，无占位符",
            },
          ],
          steps: [
            {
              id: "curate_plan",
              title: "撰写明代点茶快闪空间动线与展陈方案",
              memberId: "非遗策展专家",
              instruction: "输出完整展陈动线方案正文",
              dependencies: [],
              difficulty: "standard",
              deliverable: "text",
              acceptance: ["包含入口区、点茶体验区与器物陈列说明"],
            },
            {
              id: "promo_copy",
              title: "撰写展览宣发导览文案",
              memberId: employeeMemberId(writer.id),
              instruction: "结合展陈方案撰写宣发文案",
              dependencies: ["curate_plan"],
              difficulty: "simple",
              deliverable: "text",
              acceptance: ["包含展览亮点与导览词"],
            },
          ],
        });
      }
      if (callSeq === 2 || callSeq === 4) {
        return jsonResponse({
          status: "completed",
          content:
            callSeq === 2
              ? "完整展陈方案：一、明代茶寮入口区；二、七汤点茶与散茶对比体验区；三、建盏与青花茶器陈列。"
              : "完整宣发导览文案：一盏穿越六百年的明风茶事，邀你亲手体验古法茶席。",
        });
      }
      return jsonResponse({
        accepted: true,
        review: "内容详实准确，满足全部实质验收标准，予以通过。",
      });
    });

    await runTeamExecution(ctx, runRow, lease, new AbortController().signal);

    const finished = await readEmployeeTask(ctx, createdTask.id);
    expect(finished.status).toBe("DONE");
    expect(finished.recruitedEmployees?.map((r) => r.name)).toContain(
      "非遗策展师",
    );
    expect(finished.profiles.map((p) => p.profile.name)).toEqual(
      expect.arrayContaining(["非遗策展师", "文案师", "质检员"]),
    );
    expect(finished.groupMessages?.[0]?.kind).toBe("employees_recruited");
    expect(finished.groupMessages?.[0]?.text).toContain("非遗策展师");

    const allEmps = await listEmployees(ctx);
    expect(allEmps.employees.some((e) => e.name === "非遗策展师")).toBe(true);
    expect(reviewer.id).toBeTruthy();
  });

  it("步骤超时中断时记录 step_interrupted 明确提示无需额外资料，并支持 continueEmployeeTask 保留已通过成果一键断点续跑", async () => {
    const task = await createEmployeeTask(ctx, {
      id: randomUUID(),
      goal: "编写制作一部现代打工人穿越明朝的短剧",
      employeeIds: [],
      attachmentIds: [],
    });

    const writerSnap = task.profiles.find((p) => p.profile.name === "编剧")!;
    const directorSnap = task.profiles.find((p) => p.profile.name === "导演")!;

    const lease1 = randomUUID();
    await f.db!.query(
      "UPDATE personal_assistant_team_runs SET status='PLANNING', lease_id=$2::uuid WHERE id=$1::uuid",
      [task.id, lease1],
    );
    const runRow1 = (
      await f.db!.query<Row>(
        "SELECT * FROM personal_assistant_team_runs WHERE id=$1::uuid",
        [task.id],
      )
    ).rows[0];

    let phase1Call = 0;
    f.fetch.mockImplementation(async () => {
      phase1Call += 1;
      if (phase1Call === 1) {
        return jsonResponse({
          summary: "先由编剧写剧本，再由导演拆解分镜",
          newEmployees: [],
          steps: [
            {
              id: "step_1",
              title: "创作穿越明朝短剧剧本",
              memberId: employeeMemberId(writerSnap.id),
              instruction: "编写完整短剧第1集剧本",
              dependencies: [],
              difficulty: "standard",
              deliverable: "text",
              acceptance: ["包含人物与第1集台词"],
            },
            {
              id: "step_2",
              title: "制定导演视听规范与分镜脚本",
              memberId: employeeMemberId(directorSnap.id),
              instruction: "基于剧本拆解分镜",
              dependencies: ["step_1"],
              difficulty: "complex",
              deliverable: "text",
              acceptance: ["包含镜号与运镜"],
            },
          ],
        });
      }
      if (phase1Call === 2) {
        return jsonResponse({
          status: "completed",
          content: "第1集完整剧本：现代产品经理林远睁眼醒在洪武年间应天府街头。",
        });
      }
      if (phase1Call === 3) {
        return jsonResponse({
          accepted: true,
          review: "剧本冲突清晰，验收通过。",
        });
      }
      // 第 4、5 次调用（含 1 次自动超时降级重试）均模拟 TimeoutError
      const timeoutErr = new Error("The operation was aborted due to timeout");
      timeoutErr.name = "TimeoutError";
      throw timeoutErr;
    });

    await runTeamExecution(ctx, runRow1, lease1, new AbortController().signal);

    const interrupted = await readEmployeeTask(ctx, task.id);
    expect(interrupted.status).toBe("NEEDS_USER");
    expect(interrupted.inputRequestId).toBeUndefined();
    expect(interrupted.steps[0].status).toBe("DONE");
    expect(interrupted.steps[1].status).toBe("NEEDS_USER");
    // 验证触发了 1 次免费超时自愈重试（总请求 1 规划 + 1 编剧 + 1 验收 + 2 导演超时 = 5 次）
    expect(phase1Call).toBe(5);
    const lastMsg = interrupted.groupMessages?.at(-1);
    expect(lastMsg?.kind).toBe("step_interrupted");
    expect(lastMsg?.text).toContain("无需补充额外资料");
    expect(lastMsg?.text).toContain("继续推进");

    // 调用 continueEmployeeTask 一键断点续跑（不填任何资料，完整保留 step_1 已验收成果）
    const continued = await continueEmployeeTask(ctx, task.id, {});
    expect(continued.status).toBe("QUEUED");
    expect(continued.steps[0].status).toBe("DONE");
    expect(continued.steps[1].status).toBe("PENDING");

    const lease2 = randomUUID();
    await f.db!.query(
      "UPDATE personal_assistant_team_runs SET status='RUNNING', lease_id=$2::uuid WHERE id=$1::uuid",
      [task.id, lease2],
    );
    const runRow2 = (
      await f.db!.query<Row>(
        "SELECT * FROM personal_assistant_team_runs WHERE id=$1::uuid",
        [task.id],
      )
    ).rows[0];

    let phase2Call = 0;
    f.fetch.mockReset().mockImplementation(async () => {
      phase2Call += 1;
      if (phase2Call === 1) {
        return jsonResponse({
          status: "completed",
          content: "完整导演分镜总表：镜1 特写 2s 睁眼苏醒；镜2 全景 3s 应天府街市。",
        });
      }
      return jsonResponse({
        accepted: true,
        review: "导演分镜表要素完整，验收通过。",
      });
    });

    const workerCtx = {
      ...ctx,
      actor: { ...ctx.actor, permissions: [] as string[] },
    };
    await runTeamExecution(
      workerCtx,
      runRow2,
      lease2,
      new AbortController().signal,
    );

    const doneTask = await readEmployeeTask(ctx, task.id);
    expect(doneTask.status).toBe("DONE");
    expect(phase2Call).toBe(2); // 仅跑了导演执行 + 导演验收，第 1 步编剧未重复重跑！
    expect(doneTask.artifacts.filter((a) => a.status === "ACCEPTED")).toHaveLength(2);
  });

  it("下达服装穿搭与小红书任务时自动招募时尚搭配师，关联技能与知识库且二次派单幂等复用", async () => {
    await seedEmployee("image", "修图师");
    await seedEmployee("review", "质检员");

    const stylingNote = await saveKnowledge(ctx, {
      id: randomUUID(),
      version: 0,
      title: "XUTI 服装视觉审美与色彩规范",
      content: "## 色彩规范\n主售款保持原色，避免过度滤镜污染与空泛形容词。",
      employeeIds: [],
    });

    const firstTask = await createEmployeeTask(ctx, {
      id: randomUUID(),
      employeeIds: [],
      goal: "为新款米白醋酸盘扣衬衫做服装搭配与小红书 OOTD 种草方案，含 7 槽位生图提示词",
      attachmentIds: [],
    });
    expect(
      firstTask.recruitedEmployees?.some((e) => e.name === "时尚搭配师"),
    ).toBe(true);

    const dir = await listEmployees(ctx);
    const stylists = dir.employees.filter((e) => e.name === "时尚搭配师");
    expect(stylists).toHaveLength(1);
    const stylist = stylists[0];
    const expectedSkill = (
      await readFile("docs/employee-skills/xuti-fashion-stylist/SKILL.md", "utf8")
    ).trim();
    expect(stylist.skill).toBe(expectedSkill);

    const grantRows = await f.db!.query<{ note_id: string }>(
      "SELECT note_id FROM assistant_knowledge_grants WHERE user_id=1 AND employee_id=$1::uuid",
      [stylist.id],
    );
    expect(grantRows.rows.map((r) => r.note_id)).toContain(stylingNote.id);

    // 二次派单应直接复用已建好的时尚搭配师，不重复新建
    await createEmployeeTask(ctx, {
      id: randomUUID(),
      employeeIds: [],
      goal: "再给这件衬衫做一套 12 季色彩差旅胶囊穿搭方案",
      attachmentIds: [],
    });
    const dirAfter = await listEmployees(ctx);
    expect(
      dirAfter.employees.filter((e) => e.name === "时尚搭配师"),
    ).toHaveLength(1);
  });

  it("172 迁移幂等补建时尚搭配师、写入专业规范知识库手册及章节并自动授权", async () => {
    await seedEmployee("image", "修图师");
    const sql = await readFile(
      "packages/database/migrations/172_fashion_stylist_employee_and_knowledge.sql",
      "utf8",
    );

    // 连续执行两次以验证幂等性
    await f.db!.exec(sql);
    await f.db!.exec(sql);

    const empRows = await f.db!.query<{ id: string; profile: unknown }>(
      "SELECT id, profile FROM personal_assistant_employees WHERE user_id=1 AND NOT archived AND profile->>'name'='时尚搭配师'",
    );
    expect(empRows.rows).toHaveLength(1);
    const parsedProfile = employeeProfileSchema.parse(empRows.rows[0].profile);
    expect(parsedProfile.name).toBe("时尚搭配师");
    expect(parsedProfile.skill).toContain("xuti-fashion-stylist");
    expect(parsedProfile.skill.length).toBeLessThanOrEqual(4000);

    const noteRows = await f.db!.query<{ id: string; category: string }>(
      "SELECT id, category FROM assistant_knowledge_notes WHERE user_id=1 AND title='时尚搭配师专业规范与服装本体色彩手册'",
    );
    expect(noteRows.rows).toHaveLength(1);
    expect(noteRows.rows[0].category).toBe("视觉与品牌");

    const sectionRows = await f.db!.query<{ ordinal: number }>(
      "SELECT ordinal FROM assistant_knowledge_sections WHERE user_id=1 AND note_id=$1::uuid ORDER BY ordinal",
      [noteRows.rows[0].id],
    );
    expect(sectionRows.rows).toHaveLength(5);

    const grantRows = await f.db!.query<{ note_id: string }>(
      "SELECT note_id FROM assistant_knowledge_grants WHERE user_id=1 AND note_id=$1::uuid AND employee_id=$2::uuid",
      [noteRows.rows[0].id, empRows.rows[0].id],
    );
    expect(grantRows.rows).toHaveLength(1);
  });
});
