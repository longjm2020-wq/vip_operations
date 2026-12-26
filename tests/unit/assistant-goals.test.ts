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
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import type { Context } from "../../apps/api/src/core.js";
import type { Tx } from "../../packages/database/src/index.js";

const fixture = vi.hoisted(() => ({ database: null as PGlite | null }));
vi.mock("../../packages/database/src/index.js", async (original) => {
  const exports =
    await original<typeof import("../../packages/database/src/index.js")>();
  const wrap = (connection: Pick<PGlite, "query">) => ({
    $queryRawUnsafe: async (sql: string, ...parameters: unknown[]) =>
      (await connection.query(sql, parameters)).rows,
    $executeRawUnsafe: async (sql: string, ...parameters: unknown[]) =>
      (await connection.query(sql, parameters)).affectedRows || 0,
  });
  return {
    ...exports,
    db: {
      $queryRawUnsafe: async (sql: string, ...parameters: unknown[]) =>
        (await fixture.database!.query(sql, parameters)).rows,
      $executeRawUnsafe: async (sql: string, ...parameters: unknown[]) =>
        (await fixture.database!.query(sql, parameters)).affectedRows || 0,
      $transaction: (work: (tx: Tx) => Promise<unknown>) =>
        fixture.database!.transaction((tx) => work(wrap(tx) as unknown as Tx)),
    },
  };
});

const actor = (id = "7"): Context => ({
  actor: {
    id,
    username: "test",
    displayName: "Test",
    permissions: ["analytics.read", "analytics.manage"],
  },
  requestId: randomUUID(),
});
vi.mock("../../apps/api/src/ai-quota-router.js", async (original) => ({
  ...(await original<typeof import("../../apps/api/src/ai-quota-router.js")>()),
  hasAnyReadyChatChannel: async () => true,
}));
import {
  controlGoal,
  goalInstruction,
  createGoal,
  updateGoal,
  goalDeliveries,
  operatingNotices,
  listGoals,
  nextSlot,
  pollGoals,
} from "../../apps/api/src/modules/workspace/assistant-goals.js";
import { reserveGoalModel } from "../../apps/api/src/modules/workspace/goal-budget.js";
import { shouldReserveGoalModelBudget } from "../../apps/api/src/modules/workspace/team-executor.js";
import { claimAssistantRuns } from "../../apps/api/src/modules/workspace/employee-runtime.js";
import { continueEmployeeTask } from "../../apps/api/src/modules/workspace/assistant-employees.js";
import { goalCreateSchema } from "../../packages/contracts/src/assistant-goals.js";

import {shanghaiDate,shiftCompassDate} from "../../packages/contracts/src/compass-analytics.js";
const owner = actor();
const context = async (id: string, requestId: string) => ({
  ...actor(id),
  requestId,
});
const tick = () => pollGoals(context, new AbortController().signal);
const sample = () => ({
  id: randomUUID(),
  goal: "为新品准备三款上架文案",
  criteria: "每款含标题和说明",
  mode: "daily",
  rounds: 2,
  budget: 6,
});
const read = async () => (await listGoals(owner))[0];
beforeAll(async () => {
  const pg = (fixture.database = new PGlite());
  await pg.exec(`CREATE TABLE users(id bigint PRIMARY KEY);
 INSERT INTO users VALUES(7),(8);
 CREATE TABLE compass_imports(id int PRIMARY KEY,dimension text,status text,start_date date,end_date date,completed_at timestamptz,created_at timestamptz,normalization_version int);
 CREATE TABLE compass_records(import_id int,business_date date,payload jsonb);
 CREATE TABLE personal_assistant_jobs(id uuid,request_id uuid,user_id bigint,title text,kind text,model text,status text,stage text,error_note text,updated_at timestamptz,created_at timestamptz);
 CREATE TABLE personal_assistant_files(id uuid,user_id bigint,name text,mime text,size bigint,source text,metadata jsonb,created_at timestamptz);`);
  for (const name of [
    "090_assistant_team",
    "101_assistant_employees",
    "153_assistant_goals",
    "170_assistant_goals_trash",
    "173_assistant_goals_restart_round",
  ])
    await pg.exec(
      await readFile("packages/database/migrations/" + name + ".sql", "utf8"),
    );
}, 30000);
afterAll(async () => fixture.database?.close());
beforeEach(async () => {
  await fixture.database!.exec(
    "TRUNCATE personal_assistant_goals,personal_assistant_team_runs,personal_assistant_employees CASCADE",
  );
});
async function finish(id: string, accept = true) {
  const pg = fixture.database!;
  await pg.query(
    `UPDATE personal_assistant_team_runs SET state='{"steps":[{"id":"first","status":"DONE"}]}',summary='已完成首轮文案',status='DONE' WHERE id=$1`,
    [id],
  );
  if (accept)
    await pg.query(
      `INSERT INTO personal_assistant_team_artifacts(id,user_id,run_id,step_id,member_id,attempt,title,kind,status) VALUES($1,7,$2,'first','writer',1,'文案','text','ACCEPTED')`,
      [randomUUID(), id],
    );
}
describe("工作台目标", () => {
  it("requires explicit permission and fresh indicators on each operating round", async()=>{
    const goal={...sample(), operations:"compass",goal:"每天复盘店铺经营"};
    const limited = actor();
    limited.actor.permissions=["product.read","product.update"];
    await expect(createGoal(limited,goal)).rejects.toThrow();
    await createGoal(owner,goal);
    const end=shiftCompassDate(shanghaiDate(),-1);
    await tick();
    const blocked=await read();
    expect(blocked.status).toBe("BLOCKED");
    expect(blocked.note).toContain("昨日");
    expect(blocked.history).toHaveLength(0);
    expect(await operatingNotices(actor("8"))).toEqual([]);
    expect((await operatingNotices(owner))[0].message).toContain("暂停");
    await controlGoal(owner,goal.id,{action:"retry",version:blocked.version});
    const pg=fixture.database!;
    await pg.query("INSERT INTO compass_imports VALUES(1,'style','COMPLETE',$1,$1,now(),now(),1),(2,'style','COMPLETE',$1,$1,now(),now(),2),(3,'article','COMPLETE',$1,$1,now(),now(),1)",[end]);
    await pg.query(`INSERT INTO compass_records VALUES
      (1,$1,'{"metrics":{"salesAmount":333}}'),
      (2,$1,'{"metrics":{"salesAmount":225.50},"secret":"PRIVATE"}'),
      (3,$1,'{"metrics":{"salesAmount":555}}')`,[end]);
    await tick();
    const [run] = await claimAssistantRuns([randomUUID()]);
    expect(run.input.goal).toContain("225.5");
    expect(run.input.goal).not.toContain("PRIVATE");
    expect(run.input.employeeContext.goalCompass).toBe(true);
    await finish(run.id);
    await tick();
    expect((await operatingNotices(owner))[0].message).toContain("日报");
    expect((await read()).history[0]).toMatchObject({accepted:1,rejected:0});
    await fixture.database!.exec("UPDATE personal_assistant_goals SET next_due_at=now()-interval '2 days'");
    await pollGoals(async()=>limited,new AbortController().signal);
    expect((await read()).history).toHaveLength(1);
    expect((await read()).status).toBe("BLOCKED");
  });
  it("keeps operations on supplied material by default and corrects the next round after rejections",async()=>{
    await fixture.database!.exec("TRUNCATE compass_imports,compass_records");
    await createGoal(owner,{...sample(),operations:"materials"});
    await tick();
    const [run]=await claimAssistantRuns([randomUUID()]);
    expect(run.input.goal).toContain("首周行动");
    await finish(run.id);
    await fixture.database!.query(
      "INSERT INTO personal_assistant_team_artifacts(id,user_id,run_id,step_id,member_id,attempt,title,kind,status) VALUES($1,7,$2,'first','writer',2,'旧稿','text','REJECTED')",
      [randomUUID(), run.id]);
    await tick();
    await fixture.database!.exec("UPDATE personal_assistant_goals SET next_due_at=now()-interval '2 days'");
    await tick();
    const [next]=await claimAssistantRuns([randomUUID()]);
    expect(next.input.goal).toContain("期末总结");
    expect(next.input.goal).toContain("退回1次");
    expect(next.input.goal).toContain("按验收标准自查");
    expect(next.input.goal).toContain("固定附件");
  });
  it("personal subscription skips goal RMB budget reservation while fallback cloud paths keep it", () => {
    expect(
      shouldReserveGoalModelBudget({
        isGoal: false,
        useSubscriptionModel: false,
        hasConfidentialNotes: false,
        hasPdf: false,
        hasProfileModel: false,
      }),
    ).toBe(false);
    expect(
      shouldReserveGoalModelBudget({
        isGoal: true,
        useSubscriptionModel: true,
        hasConfidentialNotes: false,
        hasPdf: false,
        hasProfileModel: false,
      }),
    ).toBe(false);
    expect(
      shouldReserveGoalModelBudget({
        isGoal: true,
        useSubscriptionModel: false,
        hasConfidentialNotes: false,
        hasPdf: false,
        hasProfileModel: false,
      }),
    ).toBe(true);
    expect(
      shouldReserveGoalModelBudget({
        isGoal: true,
        useSubscriptionModel: true,
        hasConfidentialNotes: true,
        hasPdf: false,
        hasProfileModel: false,
      }),
    ).toBe(true);
    expect(
      shouldReserveGoalModelBudget({
        isGoal: true,
        useSubscriptionModel: true,
        hasConfidentialNotes: false,
        hasPdf: true,
        hasProfileModel: false,
      }),
    ).toBe(true);
    expect(
      shouldReserveGoalModelBudget({
        isGoal: true,
        useSubscriptionModel: true,
        hasConfidentialNotes: false,
        hasPdf: false,
        hasProfileModel: true,
      }),
    ).toBe(true);
  });
  it("reserves employee calls and money together or neither", async () => {
    await createGoal(owner, sample());
    await tick();
    const lease = randomUUID();
    const [run] = await claimAssistantRuns([lease]);
    const slot = vi.fn(async () => { throw new Error("no slots"); });
    expect(await reserveGoalModel(run.id, "7", lease, "gpt-6.2-astra",
      {max_tokens: 20000}, undefined, slot)).toBeNull();
    expect(slot).not.toHaveBeenCalled();
    await expect(reserveGoalModel(run.id, "7", lease, "gpt-6.2-astra",
      {max_tokens: 1024}, undefined, slot)).rejects.toThrow("no slots");
    expect(slot).toHaveBeenCalledOnce();
    expect((await read()).history[0]).toMatchObject({held:0, used:0, pending:0});
  });
  it("validates mode, budget and missed daily/weekly slots", () => {
    expect(
      goalCreateSchema.safeParse({ ...sample(), mode: "urgent" }).success,
    ).toBe(false);
    expect(
      goalCreateSchema.safeParse({ ...sample(), rounds: 20 }).success,
    ).toBe(false);
    const day = new Date("2026-03-19T03:00:00Z"),
      now = new Date("2026-03-28T08:00:00Z");
    expect(nextSlot(day, "daily", now).toISOString()).toBe(
      "2026-03-29T03:00:00.000Z",
    );
    expect(nextSlot(day, "weekly", now).toISOString()).toBe(
      "2026-04-02T03:00:00.000Z",
    );
  });
  it("deduplicates, enforces ownership, reserves concurrent calls, requires sign-off and carries over accepted results", async () => {
    const goal = { ...sample(), review: true };
    await createGoal(owner, goal);
    await createGoal(owner, goal);
    await expect(createGoal(owner, { ...goal, budget: 9 })).rejects.toThrow();
    expect(await listGoals(actor("8"))).toEqual([]);
    await expect(
      controlGoal(actor("8"), goal.id, { action: "stop", version: 1 }),
    ).rejects.toThrow();
    await Promise.all([tick(), tick()]);
    const first = await read();
    expect(first.note).toBe("");
    expect(first.history).toHaveLength(1);
    expect(first.history[0].allowance).toBe(3);
    const lease = randomUUID();
    const [run] = await claimAssistantRuns([lease]);
    expect(run.input.goal).toContain(goal.criteria);
    expect(run.input.employeeContext.goalId).toBe(goal.id);
    const hold = () =>
      reserveGoalModel(run.id, "7", lease, "mock", { max_tokens: 65000 });
    const [a, b] = await Promise.all([hold(), hold()]);
    expect(a).toBeTypeOf("function");
    expect(b).toBeNull();
    expect((await read()).history[0].pending).toBe(1);
    await a!(0.8);
    expect((await read()).history[0]).toMatchObject({
      pending: 0,
      held: 0,
      used: 0.8,
    });
    const body = { max_tokens: 12288 };
    const settle = await reserveGoalModel(run.id, "7", lease, "gpt-6.2-astra", body, 2048);
    expect(settle).toBeTypeOf("function");
    expect(body.max_tokens).toBeLessThan(12288);
    expect(body.max_tokens).toBeGreaterThanOrEqual(2048);
    expect((await read()).history[0].held).toBeLessThanOrEqual(2.2);
    await settle!(0);
    await finish(run.id);
    await tick();
    await tick();
    const reviewed = await read();
    expect(reviewed.status).toBe("REVIEW");
    expect(reviewed.completed).toBe(0);
    await controlGoal(owner, goal.id, {
      action: "approve",
      version: reviewed.version,
    });
    await expect(
      controlGoal(owner, goal.id, {
        action: "approve",
        version: reviewed.version,
      }),
    ).rejects.toThrow();
    await tick();
    expect((await read()).history).toHaveLength(1);
    await fixture.database!.exec(
      "UPDATE personal_assistant_goals SET next_due_at=now()-interval '3 days'",
    );
    await tick();
    const second = await read();
    expect(second.history[0].allowance).toBe(5.2);
    const [follow] = await claimAssistantRuns([randomUUID()]);
    expect(follow.input.conversationContext).toContain("已完成首轮文案");
    await finish(follow.id);
    await fixture.database!.query(
      "INSERT INTO personal_assistant_team_artifacts(id,user_id,run_id,step_id,member_id,attempt,title,kind,status) VALUES($1,7,$2,'other','writer',1,'草稿','text','DRAFT')",
      [randomUUID(), follow.id],
    );
    const timeline = await goalDeliveries(owner, goal.id);
    expect(timeline.map((item) => item.runId)).toEqual([run.id, follow.id]);
    expect(timeline[0]).not.toHaveProperty("content");
    expect(await goalDeliveries(actor("8"), goal.id)).toEqual([]);
    expect(await goalDeliveries(owner, randomUUID())).toEqual([]);
    await tick();
    await controlGoal(owner, goal.id, {
      action: "approve",
      version: (await read()).version,
    });
    expect(await read()).toMatchObject({ completed: 2, status: "DONE" });
  });
  it("allows explicit budget increases at a checkpoint without submitting another call", async () => {
    const goal = sample();
    await createGoal(owner, goal);
    await tick();
    const first = await read();
    await expect(
      controlGoal(owner, goal.id, {
        action: "increase",
        extra: 2,
        version: first.version,
      }),
    ).rejects.toThrow();
    await fixture.database!.exec(
      `UPDATE personal_assistant_team_runs SET status='NEEDS_USER',state='{"tokenLedger":{"budgetExceeded":true,"budgetLimitRmb":3}}'`,
    );
    await controlGoal(owner, goal.id, {
      action: "increase",
      extra: 2,
      version: first.version,
    });
    expect(await read()).toMatchObject({
      budget: 8,
      history: [{ allowance: 5, status: "NEEDS_USER" }],
    });
    await expect(
      controlGoal(owner, goal.id, {
        action: "increase",
        extra: 2,
        version: first.version,
      }),
    ).rejects.toThrow();
    const result = await fixture.database!.query(
      "SELECT input#>>'{employeeContext,goalBudgetRmb}' AS budget,state#>>'{tokenLedger,budgetLimitRmb}' AS ledger FROM personal_assistant_team_runs",
    );
    expect(result.rows[0]).toMatchObject({ budget: "5", ledger: "5" });
    await tick();
    expect((await read()).history).toHaveLength(1);
  });
  it("pauses before and after dispatch, prioritizes urgent work, and stops the live order", async () => {
    const normal = sample();
    await createGoal(owner, normal);
    await controlGoal(owner, normal.id, { action: "pause", version: 1 });
    await tick();
    expect((await read()).history).toHaveLength(0);
    await controlGoal(owner, normal.id, { action: "resume", version: 2 });
    await tick();
    const urgent = { ...sample(), mode: "urgent", hours: 2, rounds: 1 };
    await createGoal(owner, urgent);
    await tick();
    const [run] = await claimAssistantRuns([randomUUID()]);
    expect(run.input.employeeContext.goalId).toBe(urgent.id);
    expect(run.input.employeeContext.goalDeadline).toBeTruthy();
    await controlGoal(owner, urgent.id, { action: "pause", version: 2 });
    expect((await read()).history[0].paused).toBe(true);
    await controlGoal(owner, urgent.id, { action: "resume", version: 3 });
    await controlGoal(owner, urgent.id, { action: "stop", version: 4 });
    await expect(continueEmployeeTask(owner, run.id, {})).rejects.toThrow();
    expect(
      (await listGoals(owner)).find((g) => g.id === urgent.id)?.history[0]
        .status,
    ).toBe("CANCELED");
  });
  it("does not progress without accepted artifacts or after permissions are revoked", async () => {
    const goal = sample();
    await createGoal(owner, goal);
    await pollGoals(
      async () => ({ ...owner, actor: { ...owner.actor, permissions: [] } }),
      new AbortController().signal,
    );
    expect(await read()).toMatchObject({ status: "BLOCKED", history: [] });
    await controlGoal(owner, goal.id, { action: "retry", version: 2 });
    await tick();
    await finish((await read()).activeId!, false);
    await tick();
    expect(await read()).toMatchObject({ status: "BLOCKED", completed: 0 });
  });
  it("支持删除到回收站、回收站恢复与彻底删除，且回收站目标停止调度", async () => {
    const g1 = sample();
    await createGoal(owner, g1);
    await tick();
    const activeRunId = (await read()).activeId!;
    const [run] = await claimAssistantRuns([randomUUID()]);
    expect(run.id).toBe(activeRunId);

    // 未进入回收站禁止直接彻底删除
    await expect(
      controlGoal(owner, g1.id, { action: "purge", version: 2 }),
    ).rejects.toMatchObject({
      response: {
        error: {
          code: "GOAL_STATE",
          message: expect.stringContaining("回收站"),
        },
      },
    });

    // 移入回收站：自动取消运行中的执行群并置 PAUSED，默认列表隐藏、回收站可见
    await controlGoal(owner, g1.id, { action: "trash", version: 2 });
    expect(await listGoals(owner)).toHaveLength(0);
    const trashed = await listGoals(owner, { trashed: true });
    expect(trashed).toHaveLength(1);
    expect(trashed[0].id).toBe(g1.id);
    expect(trashed[0].status).toBe("PAUSED");
    expect(trashed[0].deletedAt).toBeTruthy();
    expect(trashed[0].history[0].status).toBe("CANCELED");

    // 回收站目标禁止常规控制与后台派单
    await expect(
      controlGoal(owner, g1.id, { action: "resume", version: 3 }),
    ).rejects.toMatchObject({
      response: {
        error: {
          code: "GOAL_STATE",
          message: expect.stringContaining("回收站"),
        },
      },
    });
    await tick();
    expect((await listGoals(owner, { trashed: true }))[0].history).toHaveLength(1);

    // 从回收站恢复后回到默认列表并保留历史
    await controlGoal(owner, g1.id, { action: "restore", version: 3 });
    expect(await listGoals(owner, { trashed: true })).toHaveLength(0);
    const restored = await listGoals(owner);
    expect(restored).toHaveLength(1);
    expect(restored[0].id).toBe(g1.id);
    expect(restored[0].deletedAt).toBeUndefined();
    expect(restored[0].history).toHaveLength(1);

    // 再次移入回收站并彻底删除
    await controlGoal(owner, g1.id, { action: "trash", version: 4 });
    await controlGoal(owner, g1.id, { action: "purge", version: 5 });
    expect(await listGoals(owner)).toHaveLength(0);
    expect(await listGoals(owner, { trashed: true })).toHaveLength(0);
  });

  it("goalInstruction 默认要求交付文件优先使用独立单文件 HTML", () => {
    const prompt = goalInstruction(
      {
        id: randomUUID(),
        goal: "输出全年周度实施计划与看板",
        criteria: "",
        mode: "once",
        rounds: 1,
        budget: 10,
        review: false,
        attachmentIds: [],
      },
      1,
    );
    expect(prompt).toContain("HTML");
    expect(prompt).toContain('format="html"');
    expect(prompt).toContain("明确指定");
  });

  it("支持随时调整编辑目标、回显附件、乐观锁、重启当前轮次与状态恢复", async () => {
    const pg = fixture.database!;
    const fileId = randomUUID();
    await pg.query(
      `INSERT INTO personal_assistant_files(id,user_id,name,mime,size,source,metadata,created_at)
       VALUES($1::uuid,7,'策划参考.html','text/html',2048,'upload','{}'::jsonb,now())`,
      [fileId],
    );

    const g1 = { ...sample(), rounds: 2, budget: 6 };
    await createGoal(owner, g1);
    const created = await read();
    expect(created.version).toBe(1);
    expect(created.attachments).toEqual([]);

    // 1. 编辑内容、验收标准、模式、轮数与附件，并验证附件回显与版本递增
    const updatedRes = await updateGoal(owner, g1.id, {
      version: created.version,
      goal: "每周更新女装主推卖点与复盘表",
      criteria: "输出独立 HTML 看板并附关键指标",
      mode: "weekly",
      rounds: 4,
      budget: 8,
      review: true,
      attachmentIds: [fileId],
      restartActiveRound: false,
      resumeAfterSave: false,
    });
    expect(updatedRes.restarted).toBe(false);
    const afterUpdate = await read();
    expect(afterUpdate.version).toBe(2);
    expect(afterUpdate.goal).toBe("每周更新女装主推卖点与复盘表");
    expect(afterUpdate.criteria).toBe("输出独立 HTML 看板并附关键指标");
    expect(afterUpdate.mode).toBe("weekly");
    expect(afterUpdate.rounds).toBe(4);
    expect(afterUpdate.review).toBe(true);
    expect(afterUpdate.attachments).toHaveLength(1);
    expect(afterUpdate.attachments![0]).toMatchObject({
      id: fileId,
      name: "策划参考.html",
      size: 2048,
      source: "upload",
    });

    // 旧版本乐观锁拒绝
    await expect(
      updateGoal(owner, g1.id, {
        version: created.version,
        goal: "过期修改",
        criteria: "",
        mode: "weekly",
        rounds: 4,
        budget: 8,
        review: false,
        attachmentIds: [],
      }),
    ).rejects.toMatchObject({
      response: { error: { code: "GOAL_CHANGED" } },
    });

    // 2. 派发首轮后勾选 restartActiveRound 取消旧轮次并按新目标重派
    await tick();
    const firstRunId = (await read()).activeId!;
    const [firstRun] = await claimAssistantRuns([randomUUID()]);
    expect(firstRun.id).toBe(firstRunId);
    const vWithRun = (await read()).version;

    const restartRes = await updateGoal(owner, g1.id, {
      version: vWithRun,
      goal: "临时改为输出冲锋衣卖点清单",
      criteria: "标注面料参数",
      mode: "weekly",
      rounds: 4,
      budget: 8,
      review: false,
      attachmentIds: [fileId],
      restartActiveRound: true,
      resumeAfterSave: false,
    });
    expect(restartRes.restarted).toBe(true);
    const afterRestart = await read();
    expect(afterRestart.activeId).toBeUndefined();
    expect(afterRestart.history[0].status).toBe("CANCELED");

    await tick();
    const secondRunId = (await read()).activeId!;
    expect(secondRunId).toBeTruthy();
    expect(secondRunId).not.toBe(firstRunId);
    const [secondRun] = await claimAssistantRuns([randomUUID()]);
    expect(secondRun.id).toBe(secondRunId);
    expect(secondRun.input.goal).toContain("临时改为输出冲锋衣卖点清单");

    // 3. 模拟已完成 2 轮（DONE），校验轮数下限与追加轮数后自动恢复 ACTIVE
    await pg.query(
      `UPDATE personal_assistant_goals SET completed=2, status='DONE', active_run_id=NULL WHERE id=$1::uuid`,
      [g1.id],
    );
    const doneGoal = await read();
    await expect(
      updateGoal(owner, g1.id, {
        version: doneGoal.version,
        goal: "试图缩小轮数",
        criteria: "",
        mode: "once",
        rounds: 1,
        budget: 8,
        review: false,
        attachmentIds: [],
      }),
    ).rejects.toMatchObject({
      response: { error: { code: "GOAL_ROUNDS" } },
    });

    await updateGoal(owner, g1.id, {
      version: doneGoal.version,
      goal: "追加两轮继续推进",
      criteria: "",
      mode: "weekly",
      rounds: 4,
      budget: 8,
      review: false,
      attachmentIds: [],
    });
    const resumedFromDone = await read();
    expect(resumedFromDone.status).toBe("ACTIVE");
    await tick();
    expect((await read()).activeId).toBeTruthy();

    // 4. STOPPED 状态勾选 resumeAfterSave 可恢复 ACTIVE
    const activeVersion = (await read()).version;
    await controlGoal(owner, g1.id, { action: "stop", version: activeVersion });
    const stoppedGoal = await read();
    expect(stoppedGoal.status).toBe("STOPPED");

    await updateGoal(owner, g1.id, {
      version: stoppedGoal.version,
      goal: "恢复推进的新版目标",
      criteria: "",
      mode: "weekly",
      rounds: 5,
      budget: 10,
      review: false,
      attachmentIds: [],
      resumeAfterSave: true,
    });
    const resumedFromStopped = await read();
    expect(resumedFromStopped.status).toBe("ACTIVE");
    expect(resumedFromStopped.activeId).toBeUndefined();
  });
});
