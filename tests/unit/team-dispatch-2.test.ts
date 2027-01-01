import { describe, expect, it, vi, beforeAll, afterAll, beforeEach } from "vitest";
import { compareVersions, readWorkflows, saveWorkflow, removeWorkflow } from "../../apps/api/src/modules/workspace/employee-workflows.js";
import { PGlite } from "@electric-sql/pglite";
import { readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import sharp from "sharp";
import type { Tx } from "../../packages/database/src/index.js";
import type { Context } from "../../apps/api/src/core.js";
import {
  employeeBatchPrefix,
  employeeInspectionGoal,
  employeeMemberId,
  employeeReuseRetouchGoal,
  employeeSampleRetouchGoal,
  employeeTemplate,
  type EmployeeReviewMode,
} from "../../packages/contracts/src/assistant-employees.js";
import {
  defaultTeamSettings,
  type TeamArtifact,
  type TeamPlanStep,
} from "../../packages/contracts/src/assistant-team.js";
import type { AgentFile } from "../../packages/contracts/src/assistant-agent.js";

const pgState = vi.hoisted(() => ({
  db: null as PGlite | null,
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
        (await pgState.db!.query(sql, values)).rows,
      $executeRawUnsafe: async (sql: string, ...values: unknown[]) =>
        (await pgState.db!.query(sql, values)).affectedRows || 0,
      $transaction: (fn: (tx: Tx) => Promise<unknown>) =>
        pgState.db!.transaction((tx) => fn(wrap(tx) as unknown as Tx)),
    },
  };
});

import {
  capacityFor,
  chooseReview,
  exclusiveWork,
  knowledgeExcerpt,
} from "../../apps/api/src/modules/workspace/team-dispatch.js";
import {
  inspectPixels,
  inspectWarnings,
} from "../../apps/api/src/modules/workspace/team-assets.js";
import {
  findImage,
  findPlan,
  imageKey,
  planKey,
  reusablePlan,
} from "../../apps/api/src/modules/workspace/team-reuse.js";
import {
  TeamNeedsUser,
  executeTeamRun,
  type TeamExecutionDependencies,
  type TeamExecutionInput,
  type TeamModelRequest,
  type TeamModelResult,
} from "../../apps/api/src/modules/workspace/team-executor.js";
import { rateEmployeeDelivery } from "../../apps/api/src/modules/workspace/assistant-employees.js";

function makeStep(
  id: string,
  memberId: string,
  overrides: Partial<TeamPlanStep> = {},
): TeamPlanStep {
  return {
    id,
    title: id,
    memberId,
    instruction: "输出完整可交付结果",
    dependencies: [],
    difficulty: "standard",
    deliverable: "text",
    acceptance: ["内容完整准确"],
    ...overrides,
  };
}

function makeImageFile(id = randomUUID(), name = "out.png"): AgentFile {
  return {
    id,
    name,
    mime: "image/png",
    size: 2048,
    source: "generated",
    createdAt: new Date().toISOString(),
  };
}

function makeRunFixture(options: {
  kind?: "writing" | "image" | "research" | "custom";
  goal?: string;
  reviewMode?: EmployeeReviewMode;
  attachmentIds?: string[];
  steps?: TeamPlanStep[];
  maxSteps?: number;
  maxRevisions?: number;
  concurrency?: number;
  taskBudgetRmb?: number;
}) {
  const empId = randomUUID();
  const memberId = employeeMemberId(empId);
  const profile = {
    ...employeeTemplate(options.kind ?? "writing"),
    maxSteps: options.maxSteps ?? 6,
    maxRevisions: options.maxRevisions ?? 1,
    concurrency: options.concurrency ?? 1,
    taskBudgetRmb: options.taskBudgetRmb ?? 12,
  };
  const baseSettings = defaultTeamSettings();
  const roleMap = {
    writing: "writer",
    image: "designer",
    research: "researcher",
    custom: "custom",
  } as const;
  const settings = {
    ...baseSettings,
    concurrency: 4,
    members: [
      ...baseSettings.members.filter((m) =>
        ["orchestrator", "coordinator", "librarian"].includes(m.role),
      ),
      {
        id: memberId,
        name: profile.name,
        role: roleMap[options.kind ?? "writing"],
        instructions: profile.instructions,
        skill: profile.skill,
        enabled: true,
        modelMode: "auto" as const,
      },
    ],
  };
  const plannedSteps =
    options.steps?.map((s) => ({ ...s, memberId: s.memberId || memberId })) ?? [
      makeStep("s1", memberId),
    ];
  const input: TeamExecutionInput = {
    id: randomUUID(),
    goal: options.goal ?? "完成测试任务",
    attachmentIds: options.attachmentIds ?? [],
    useKnowledge: false,
    settings,
    settingsVersion: 1,
    employeeContext: {
      origin: "direct",
      employeeId: empId,
      employees: [{ id: empId, version: 1, profile }],
      maxModelCalls: 60,
      reviewMode: options.reviewMode ?? "adaptive",
      carryHistory: false,
    },
  };
  const calls: TeamModelRequest[] = [];
  const artifacts: TeamArtifact[] = [];
  let handler:
    | ((req: TeamModelRequest) => Promise<Partial<TeamModelResult> | undefined>)
    | undefined;
  const deps: TeamExecutionDependencies = {
    check: vi.fn(async () => {}),
    save: vi.fn(async () => {}),
    knowledge: vi.fn(async () => []),
    artifact: vi.fn(async (a) => {
      const idx = artifacts.findIndex((item) => item.id === a.id);
      if (idx < 0) artifacts.push(structuredClone(a));
      else artifacts[idx] = structuredClone(a);
    }),
    call: vi.fn(async (req) => {
      calls.push(req);
      const override = await handler?.(req);
      if (override) {
        return {
          data: { status: "completed", content: "默认完整交付正文内容。" },
          model: "test/model",
          modelId: "test/model",
          routeReason: "测试路由",
          files: [],
          citations: [],
          ...override,
        };
      }
      let data: unknown = { status: "completed", content: "默认完整交付正文内容。" };
      if (req.purpose === "plan") {
        data = { summary: "测试规划", steps: plannedSteps };
      } else if (req.purpose === "review") {
        const parsed = JSON.parse(req.prompt);
        if (Array.isArray(parsed.deliveries)) {
          data = {
            review: "逐项核验完毕",
            items: parsed.deliveries.map((d: { id: string }) => ({
              id: d.id,
              accepted: true,
              review: `${d.id} 合格`,
            })),
          };
        } else {
          data = { accepted: true, review: "单项核验合格" };
        }
      }
      return {
        data,
        model: "test/model",
        modelId: "test/model",
        routeReason: "测试路由",
        files: [],
        citations: [],
      };
    }),
  };
  return {
    empId,
    memberId,
    input,
    deps,
    calls,
    artifacts,
    handle(fn: NonNullable<typeof handler>) {
      handler = fn;
    },
    run() {
      return executeTeamRun(input, deps, new AbortController().signal);
    },
  };
}

async function makePng(
  width: number,
  height: number,
  left: { r: number; g: number; b: number },
  right = left,
) {
  const half = Math.max(1, Math.floor(width / 2));
  const raw = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const c = x < half ? left : right;
      const offset = (y * width + x) * 3;
      raw[offset] = c.r;
      raw[offset + 1] = c.g;
      raw[offset + 2] = c.b;
    }
  }
  return sharp(raw, { raw: { width, height, channels: 3 } }).png().toBuffer();
}

describe("team-dispatch 2.0 调度、验收、素材体检与恢复", () => {
  it("capacityFor 在槽位全满时不超发新步，空闲时允许并行，预算收紧时限制为 1", () => {
    expect(capacityFor({ slots: 2, busy: 2, files: 0 }, 4, 3, 0)).toBe(1);
    expect(capacityFor({ slots: 2, busy: 2, files: 0 }, 4, 3, 1)).toBe(1);
    expect(capacityFor({ slots: 2, busy: 2, files: 0 }, 4, 3, 2)).toBe(2);
    expect(capacityFor({ slots: 4, busy: 1, files: 0 }, 4, 4, 0)).toBe(3);
    expect(capacityFor({ slots: 4, busy: 1, files: 0 }, 4, 4, 1)).toBe(4);
    expect(capacityFor({ slots: 4, busy: 0, files: 0 }, 1, 4, 0)).toBe(1);
    expect(capacityFor(undefined, 4, 2, 0)).toBe(2);
    expect(capacityFor(undefined, 4, 2, 2)).toBe(4);
  });

  it("final_only 合并终审：中间步免模型审，多叶子合并 1 次终审；局部驳回仅返工该项；漏项拒绝放行", async () => {
    const f = makeRunFixture({
      reviewMode: "final_only",
      steps: [
        makeStep("base", ""),
        makeStep("leaf_a", "", { dependencies: ["base"] }),
        makeStep("leaf_b", "", { dependencies: ["base"] }),
      ],
    });
    let firstBatch = true;
    f.handle(async (req) => {
      if (req.purpose === "review") {
        const parsed = JSON.parse(req.prompt);
        if (Array.isArray(parsed.deliveries) && firstBatch) {
          firstBatch = false;
          return {
            data: {
              review: "leaf_b 需补充结论",
              items: [
                { id: "leaf_a", accepted: true, review: "a 合格" },
                { id: "leaf_b", accepted: false, review: "b 缺细节" },
              ],
            },
          };
        }
        return { data: { accepted: true, review: "返工通过" } };
      }
      return undefined;
    });
    const res = await f.run();
    expect(res.status).toBe("DONE");
    expect(res.state.dispatchInfo?.codeChecks).toBe(4);
    expect(res.state.dispatchInfo?.modelChecks).toBe(2);
    expect(
      f.calls.filter((r) => r.purpose === "execute" && r.step?.id === "leaf_a"),
    ).toHaveLength(1);
    expect(
      f.calls.filter((r) => r.purpose === "execute" && r.step?.id === "leaf_b"),
    ).toHaveLength(2);
    expect(
      res.state.steps.find((s) => s.id === "base")?.auditReason,
    ).toBe("中间步骤");
    expect(
      res.state.steps.find((s) => s.id === "leaf_a")?.auditReason,
    ).toBe("最终交付");

    // 终审结果漏项时必须拒绝放行，避免假通过
    const missing = makeRunFixture({
      reviewMode: "final_only",
      maxRevisions: 0,
      steps: [makeStep("l1", ""), makeStep("l2", "")],
    });
    missing.handle(async (req) => {
      if (req.purpose === "review") {
        return {
          data: {
            review: "只审了一个",
            items: [{ id: "l1", accepted: true, review: "漏掉 l2" }],
          },
        };
      }
      return undefined;
    });
    const blocked = await missing.run();
    expect(blocked.status).toBe("NEEDS_USER");
    expect(blocked.artifacts.filter((a) => a.status === "ACCEPTED")).toHaveLength(
      0,
    );
  });

  it("adaptive 智能验收：按组试修、每组第 3 张抽检、像素异常强制复审并写入 auditReason", async () => {
    const ids = [1, 2, 3, 4].map(() => randomUUID());
    const f = makeRunFixture({
      kind: "image",
      goal: employeeSampleRetouchGoal,
      reviewMode: "adaptive",
      attachmentIds: ids,
      maxSteps: 6,
    });
    f.deps.groups = vi.fn(async () => ["g1", "g1", "g1", "g2"]);
    f.deps.auditImage = vi.fn(async (_file, sourceId) =>
      sourceId === ids[1] ? "整体色彩变化大，请对照服装主体" : undefined,
    );
    f.handle(async (req) => {
      if (req.purpose === "execute") {
        return {
          data: { status: "completed", content: "已完成单张精修输出" },
          files: [makeImageFile()],
        };
      }
      return undefined;
    });
    const res = await f.run();
    expect(res.status).toBe("DONE");
    expect(res.state.dispatchInfo?.plan).toBe("direct");
    // 4 张均触发模型验收：#1 分组试修(g1), #2 像素异常, #3 同组抽检(index=2), #4 分组试修(g2)
    expect(res.state.dispatchInfo?.modelChecks).toBe(4);
    expect(res.state.steps[0].auditReason).toBe("首件验收");
    expect(res.state.steps[1].auditReason).toBe("整体色彩变化大，请对照服装主体");
    expect(res.state.steps[2].auditReason).toBe("同组抽检");
    expect(res.state.steps[3].auditReason).toBe("首件验收");

    const interleaved = makeRunFixture({
      kind: "image", goal: employeeSampleRetouchGoal, reviewMode: "adaptive",
      attachmentIds:ids, maxSteps:6,
    });
    interleaved.deps.groups = async () => ["a","b","a","a"];
    interleaved.handle(async req => req.purpose==="execute" ?
      {data:{status:"completed",content:"已完成单张精修输出"},files:[makeImageFile()]} : undefined);
    const mixed = await interleaved.run();
    expect(mixed.state.steps.map(step=>step.auditReason)).toEqual([
      "首件验收","首件验收","样图已通过","同组抽检",
    ]);

    // 高风险关键词在 adaptive 下始终要求模型复审
    expect(
      chooseReview({
        mode: "adaptive",
        step: {
          ...makeStep("s", "m", { difficulty: "simple" }),
          status: "REVIEWING",
          attempts: 1,
          jobIds: [],
          artifactIds: [],
        },
        goal: "整理本月利润与退款金额",
        leaf: false,
        sample: false,
      }).model,
    ).toBe(true);
  });

  it("同一员工间接依赖的步骤保留正常工具权限",async()=>{
    const chain=makeRunFixture({kind:"writing",goal:"整理销售情况及分析",reviewMode:"fast",
      steps:[makeStep("a",""),makeStep("b","",{dependencies:["a"]}),makeStep("c","",{dependencies:["b"]})]});
    expect((await chain.run()).status).toBe("DONE");
    expect(chain.calls.filter(r=>r.purpose==="execute").map(r=>r.isolated)).toEqual([false,false,false]);
  });

  it("逐项执行免规划同岗隔离并行；包含互斥动作词时保持严格串行", async () => {
    const batchGoal = `${employeeBatchPrefix}\n提炼核心卖点\n款式A\n款式B\n款式C`;
    const f = makeRunFixture({
      kind: "writing",
      goal: batchGoal,
      reviewMode: "fast",
      maxSteps: 6,
      concurrency: 1,
    });
    let activeNow = 0;
    let maxParallel = 0;
    const seenGoals: string[] = [];
    f.handle(async (req) => {
      if (req.purpose === "execute") {
        activeNow += 1;
        maxParallel = Math.max(maxParallel, activeNow);
        seenGoals.push(JSON.parse(req.prompt).goal);
        await new Promise((r) => setTimeout(r, 20));
        activeNow -= 1;
      }
      return undefined;
    });
    const res = await f.run();
    expect(res.status).toBe("DONE");
    expect(f.calls.some((r) => r.purpose === "plan")).toBe(false);
    expect(res.state.dispatchInfo?.plan).toBe("direct");
    expect(maxParallel).toBeGreaterThanOrEqual(2);
    expect(res.state.dispatchInfo?.peak).toBeGreaterThanOrEqual(2);
    expect(seenGoals.every((g) => !g.includes(employeeBatchPrefix))).toBe(true);
    expect(seenGoals.some((g) => g.includes("款式A") && !g.includes("款式B"))).toBe(
      true,
    );

    // 互斥动作词必须串行
    expect(exclusiveWork.test("保存到 D:\\output 目录")).toBe(true);
    const serial = makeRunFixture({
      kind: "writing",
      goal: "整理数据并保存到本机目录",
      reviewMode: "fast",
      steps: [makeStep("a", ""), makeStep("b", "")],
    });
    let serialActive = 0;
    let serialPeak = 0;
    serial.handle(async (req) => {
      if (req.purpose === "execute") {
        serialActive += 1;
        serialPeak = Math.max(serialPeak, serialActive);
        await new Promise((r) => setTimeout(r, 15));
        serialActive -= 1;
      }
      return undefined;
    });
    const serialRes = await serial.run();
    expect(serialRes.status).toBe("DONE");
    expect(serialPeak).toBe(1);
    expect(serialRes.state.dispatchInfo?.peak).toBe(1);
  });

  it("资源繁忙(slots=2, busy=2)、预算达 80% 与文件队列拥堵(files>=20)时收敛并发", async () => {
    const busy = makeRunFixture({
      kind: "writing",
      goal: "并行撰写三份独立内部文案",
      reviewMode: "fast",
      steps: [makeStep("t1", ""), makeStep("t2", ""), makeStep("t3", "")],
    });
    busy.deps.resources = vi.fn(async () => ({ slots: 2, busy: 2, files: 0 }));
    let busyActive = 0;
    let busyPeak = 0;
    busy.handle(async (req) => {
      if (req.purpose === "execute") {
        busyActive += 1;
        busyPeak = Math.max(busyPeak, busyActive);
        await new Promise((r) => setTimeout(r, 15));
        busyActive -= 1;
      }
      return undefined;
    });
    const busyRes = await busy.run();
    expect(busyRes.status).toBe("DONE");
    expect(busyPeak).toBe(1);
    expect(busyRes.state.dispatchInfo?.slots).toBe(2);
    expect(busyRes.state.dispatchInfo?.busy).toBe(2);

    // 预算消耗达 80% 时自动降为单路串行
    const lowBudget = makeRunFixture({
      kind: "writing",
      goal: "撰写三份文案",
      reviewMode: "fast",
      taskBudgetRmb: 1,
      steps: [makeStep("b1", ""), makeStep("b2", ""), makeStep("b3", "")],
    });
    lowBudget.deps.resources = vi.fn(async () => ({
      slots: 4,
      busy: 0,
      files: 0,
    }));
    let lbActive = 0;
    let lbPeak = 0;
    lowBudget.handle(async (req) => {
      if (req.purpose === "plan") {
        req.onUsage?.({
          model: "test/model",
          inputTokens: 100,
          outputTokens: 100,
          reasoningTokens: 0,
          cachedTokens: 0,
          totalTokens: 200,
          costRmb: 0.85,
          exactCost: true,
        });
      }
      if (req.purpose === "execute") {
        lbActive += 1;
        lbPeak = Math.max(lbPeak, lbActive);
        await new Promise((r) => setTimeout(r, 15));
        lbActive -= 1;
      }
      return undefined;
    });
    const lbRes = await lowBudget.run();
    expect(lbRes.status).toBe("DONE");
    expect(lbPeak).toBe(1);

    // 文件队列拥堵时限制非文本步骤并行
    const fileBusy = makeRunFixture({
      kind: "image",
      goal: "处理两张图",
      reviewMode: "fast",
      steps: [
        makeStep("img1", "", { deliverable: "image" }),
        makeStep("img2", "", { deliverable: "image" }),
      ],
    });
    fileBusy.deps.resources = vi.fn(async () => ({
      slots: 4,
      busy: 0,
      files: 20,
    }));
    let fbActive = 0;
    let fbPeak = 0;
    fileBusy.handle(async (req) => {
      if (req.purpose === "execute") {
        fbActive += 1;
        fbPeak = Math.max(fbPeak, fbActive);
        await new Promise((r) => setTimeout(r, 15));
        fbActive -= 1;
        return {
          data: { status: "completed", content: "生成完成" },
          files: [makeImageFile()],
        };
      }
      return undefined;
    });
    const fbRes = await fileBusy.run();
    expect(fbRes.status).toBe("DONE");
    expect(fbPeak).toBe(1);
  });

  it("素材体检：inspectPixels/inspectWarnings 准确识别纯色、小图、重复图和色彩偏移，且 0 模型调用交付", async () => {
    const normal = await inspectPixels(
      await makePng(600, 600, { r: 220, g: 40, b: 40 }, { r: 40, g: 80, b: 220 }),
    );
    const white = await inspectPixels(
      await makePng(600, 600, { r: 255, g: 255, b: 255 }),
    );
    const tiny = await inspectPixels(
      await makePng(200, 200, { r: 30, g: 30, b: 30 }, { r: 220, g: 220, b: 220 }),
    );
    const shifted = await inspectPixels(
      await makePng(600, 600, { r: 20, g: 220, b: 40 }),
    );

    expect(inspectWarnings(normal)).toEqual([]);
    expect(inspectWarnings(white)).toEqual(
      expect.arrayContaining(["疑似纯色或空白", "整体亮度极端"]),
    );
    expect(inspectWarnings(tiny)).toContain("短边小于512像素");
    expect(inspectWarnings(normal, normal)).toContain("输出与原图完全相同");
    expect(inspectWarnings(shifted, normal)).toContain(
      "整体色彩变化大，请对照服装主体",
    );

    const f = makeRunFixture({
      kind: "image",
      goal: employeeInspectionGoal,
      reviewMode: "adaptive",
      attachmentIds: [randomUUID()],
    });
    f.deps.inspect = vi.fn(async () => "图片检查报告：600×600 · 未见明显异常");
    const res = await f.run();
    expect(res.status).toBe("DONE");
    expect(f.calls).toHaveLength(0);
    expect(res.summary).toContain("未见明显异常");
  });

  it("工作流复用、精修复用与回执恢复（不重复提交生成工具）", async () => {
    // 1. 工作流复用
    const reusePlan = makeRunFixture({
      kind: "writing",
      goal: "整理品牌标准介绍",
      reviewMode: "fast",
    });
    const key = planKey(reusePlan.input);
    expect(key).toBeTruthy();
    const cachedSteps = [makeStep("cached_step", reusePlan.memberId)];
    const validPlan = reusablePlan(
      cachedSteps.map((s) => ({
        ...s,
        status: "DONE" as const,
        attempts: 1,
        jobIds: [],
        artifactIds: [],
      })),
      "复用的已验证计划",
    );
    expect(validPlan).toBeTruthy();
    reusePlan.deps.previousPlan = vi.fn(async () => ({
      id: "wf-123",
      plan: validPlan!,
    }));
    const reusedRes = await reusePlan.run();
    expect(reusedRes.status).toBe("DONE");
    expect(reusedRes.state.dispatchInfo?.plan).toBe("reuse");
    expect(reusedRes.state.dispatchInfo?.workflowId).toBe("wf-123");
    expect(reusePlan.calls.some((r) => r.purpose === "plan")).toBe(false);

    // 2. 精修复用（adaptive 下仍触发复核）
    const imgs = [randomUUID(), randomUUID()];
    const retouch = makeRunFixture({
      kind: "image",
      goal: employeeReuseRetouchGoal,
      reviewMode: "adaptive",
      attachmentIds: imgs,
      maxSteps: 4,
    });
    retouch.deps.imageFingerprint = vi.fn(async (id) => `sha-${id}`);
    retouch.deps.previousImage = vi.fn(async () => makeImageFile());
    const retouchRes = await retouch.run();
    expect(retouchRes.status).toBe("DONE");
    expect(retouchRes.state.dispatchInfo?.reused).toBe(2);
    expect(retouchRes.state.steps[1].auditReason).toBe("复用成品复核");
    expect(retouch.calls.some((r) => r.purpose === "execute")).toBe(false);

    // 3. 回执恢复（单步执行抛出超时但已拿到当次作业 ID，恢复后进入复审且不重提）
    const recover = makeRunFixture({
      kind: "image",
      goal: employeeSampleRetouchGoal,
      reviewMode: "fast",
      attachmentIds: [randomUUID(), randomUUID()],
      maxSteps: 4,
    });
    recover.deps.completedJob = vi.fn(async () => [makeImageFile()]);
    let firstAttempt = true;
    recover.handle(async (req) => {
      if (req.purpose === "execute" && req.step?.id === "retouch_1" && firstAttempt) {
        firstAttempt = false;
        await req.onJob?.("job-once");
        throw new TeamNeedsUser("模型响应超时");
      }
      if (req.purpose === "execute") {
        return {
          data: { status: "completed", content: "精修完成" },
          files: [makeImageFile()],
        };
      }
      return undefined;
    });
    const recRes = await recover.run();
    expect(recRes.status).toBe("DONE");
    expect(recRes.state.dispatchInfo?.recoveries).toBe(1);
    expect(recRes.state.steps[0].auditReason).toBe("恢复后复核");
    expect(recover.deps.completedJob).toHaveBeenCalledWith("job-once");
  });

  it("knowledgeExcerpt 按需摘录并在全文/合同请求时保留全文", () => {
    const longText = [
      "第一章 品牌概述：这里是无关的通用介绍段落。".repeat(60),
      "第三章 羽绒服面料规范：90% 白鹅绒，禁止过饱和修图。",
      "第五章 发货备注：这里是其他无关说明段落。".repeat(60),
    ].join("\n");
    const artifact: TeamArtifact = {
      id: randomUUID(),
      runId: randomUUID(),
      stepId: "s1",
      memberId: "m1",
      attempt: 1,
      title: "规范",
      kind: "text",
      content: longText,
      fileIds: [],
      files: [],
      citations: [],
      status: "ACCEPTED",
      review: "",
      tags: [],
      createdAt: new Date().toISOString(),
    };
    const excerpt = knowledgeExcerpt(artifact, "羽绒服面料规范与修图");
    expect(excerpt).toContain("白鹅绒");
    expect(excerpt.length).toBeLessThan(longText.length);
    const full = knowledgeExcerpt(artifact, "请逐字对照全文合同");
    expect(full).toBe(longText.slice(0, 6000));
  });
});

describe("team-reuse 数据库复用与交付反馈停用（PGlite）", () => {
  const ownerCtx: Context = {
    actor: {
      id: "1",
      username: "owner",
      displayName: "店主",
      permissions: ["product.read", "product.update"],
      roleCodes: ["USER"],
    },
    requestId: "r1",
    key: "k1",
  };
  const otherCtx: Context = {
    actor: {
      id: "2",
      username: "other",
      displayName: "他人",
      permissions: ["product.read", "product.update"],
      roleCodes: ["USER"],
    },
    requestId: "r2",
    key: "k2",
  };

  beforeAll(async () => {
    pgState.db = new PGlite();
    await pgState.db.exec(`
      CREATE TABLE users(id bigint PRIMARY KEY, username text, display_name text, status text);
      INSERT INTO users VALUES(1,'owner','店主','ACTIVE'),(2,'other','他人','ACTIVE');
      CREATE TABLE personal_assistant_files(id uuid PRIMARY KEY, user_id bigint, name text, mime text, size int, source text, metadata jsonb, created_at timestamptz, content bytea, extracted_text text);
    `);
    await pgState.db.exec(
      await readFile("packages/database/migrations/090_assistant_team.sql", "utf8"),
    );
    await pgState.db.exec(
      await readFile("packages/database/migrations/101_assistant_employees.sql", "utf8"),
    );
    await pgState.db.exec(await readFile("packages/database/migrations/176_employee_workflows.sql", "utf8"));
  });

  afterAll(async () => {
    await pgState.db?.close();
  });

  beforeEach(async () => {
    await pgState.db!.exec(
      "TRUNCATE personal_assistant_employee_tasks, personal_assistant_team_artifacts, personal_assistant_team_runs, personal_assistant_employees, personal_assistant_files CASCADE",
    );
  });

  it("新旧版本对比只计算同员工同题的最新一次，排除未结束任务",()=>{
    const row={employee_id:"1",employee:"文案",benchmark:"x",status:"DONE",first_pass:true,version:3,model_calls:2};
    expect(compareVersions([row,{...row,rating:"reject"},{...row,employee_id:"2",version:2},
      {...row,version:2,rating:"reject",model_calls:4},{...row,version:2,benchmark:"y"},
      {...row,version:4,status:"NEEDS_USER"}])).toEqual([
        {employeeId:"1",name:"文案",from:2,to:3,pairs:1,before:0,after:1,callDelta:-2}
      ]);
  });

  it("个人工作流隔离、并发修改与删除保护", async () => {
    const draft = { name:"周报",goal:"按款号汇总周报",mode:"adaptive" };
    const ref = await saveWorkflow(ownerCtx,draft);
    expect((await readWorkflows(ownerCtx)).saved).toEqual([{...draft,ref}]);
    expect((await readWorkflows(otherCtx)).saved).toEqual([]);
    await expect(saveWorkflow(otherCtx,{...draft,ref})).rejects.toMatchObject({status:409});
    await expect(removeWorkflow(otherCtx,ref)).rejects.toMatchObject({status:409});
    await expect(saveWorkflow(otherCtx,{...draft,employeeId:randomUUID()})).rejects.toMatchObject({status:404});
    const next = await saveWorkflow(ownerCtx,{...draft,name:"周报 II",ref});
    expect(next.revision).toBe(2);
    await expect(removeWorkflow(ownerCtx,ref)).rejects.toMatchObject({status:409});
    await removeWorkflow(ownerCtx,next);
    expect((await readWorkflows(ownerCtx)).saved).toEqual([]);
  });

  it("费用按币种区分、缺回执不报单价、首次通过排除返工和退回", async () => {
    for (const [i,rating] of ["accept","reject",null].entries()) {
      const id = randomUUID();
      await pgState.db!.query("INSERT INTO personal_assistant_team_runs(id,user_id,request_hash,input,state,status) VALUES($1,1,'h','{}'::jsonb,$2::jsonb,'DONE')",
        [id,JSON.stringify({rating,dispatchInfo:{plan:"reuse"},steps:[{status:"DONE",attempts:i===2?2:1}],
          tokenLedger:{calls:1,exactCostCalls:1,receipts:{calls:1,cny:1,usd:0.1}}})]);
      await pgState.db!.query("INSERT INTO personal_assistant_employee_tasks(run_id,user_id,employee_ids,origin,max_model_calls,model_calls) VALUES($1,1,$2::uuid[],'dispatch',40,$3)",
        [id,[randomUUID()],i===1 ? 2 : 1]);
    }
    expect((await readWorkflows(ownerCtx)).routes[0].stats).toMatchObject({
      qualified:2,firstPass:1,accepted:1,rejected:1,runs:3,calls:4,reported:3,incomplete:1,cny:3});
    expect((await readWorkflows(otherCtx)).routes).toEqual([]);
  });

  it("accept 后可继续复用工作流与精修成品；reject 立即中止复用；跨用户评分返回 404", async () => {
    const runId = randomUUID();
    const empId = randomUUID();
    const fileId = randomUUID();
    const profile = employeeTemplate("image");
    const fx = makeRunFixture({ kind: "image", goal: "整理品牌标准介绍" });
    const pKey = planKey(fx.input)!;
    const iKey = imageKey(fx.input, "sha-orig-1");
    const approved = reusablePlan(
      [
        {
          ...makeStep("s1", employeeMemberId(empId)),
          status: "DONE",
          attempts: 1,
          jobIds: [],
          artifactIds: [],
        },
      ],
      "已验证计划",
    )!;

    await pgState.db!.query(
      "INSERT INTO personal_assistant_employees(id,user_id,profile) VALUES($1,1,$2::jsonb)",
      [empId, JSON.stringify(profile)],
    );
    await pgState.db!.query(
      "INSERT INTO personal_assistant_files(id,user_id,name,mime,size,source,metadata,created_at,content,extracted_text) VALUES($1,1,'done.png','image/png',100,'generated','{}'::jsonb,now(),'\\x01','ok')",
      [fileId],
    );
    await pgState.db!.query(
      "INSERT INTO personal_assistant_team_runs(id,user_id,request_hash,input,state,status) VALUES($1,1,'h','{}'::jsonb,$2::jsonb,'DONE')",
      [
        runId,
        JSON.stringify({
          planKey: pKey,
          approvedPlan: approved,
          imageReceipts: [{ key: iKey, fileId, stepId: "retouch_1" }],
          dispatchInfo: {
            mode: "adaptive",
            plan: "model",
            capacity: 2,
            peak: 2,
            waiting: 0,
            active: 0,
            codeChecks: 1,
            modelChecks: 1,
            recoveries: 0,
            reused: 0,
          },
        }),
      ],
    );
    await pgState.db!.query(
      "INSERT INTO personal_assistant_employee_tasks(run_id,user_id,employee_id,employee_ids,origin,max_model_calls) VALUES($1,1,$2,$3::uuid[],'direct',40)",
      [runId, empId, [empId]],
    );
    await pgState.db!.query(
      "INSERT INTO personal_assistant_team_artifacts(id,run_id,user_id,step_id,member_id,attempt,title,kind,content,file_ids,citations,status,review,tags) VALUES($1,$2,1,'retouch_1',$3,1,'首张试修','image','完成',$4::jsonb,'[]'::jsonb,'ACCEPTED','通过','[]'::jsonb)",
      [randomUUID(), runId, employeeMemberId(empId), JSON.stringify([fileId])],
    );

    await pgState.db!.query("UPDATE personal_assistant_team_runs SET input=$2::jsonb WHERE id=$1",
      [runId,JSON.stringify({goal:"整理品牌标准介绍",employeeContext:{employees:[{profile,version:3}]}})]);
    // 跨用户拒绝评分
    await expect(
      rateEmployeeDelivery(otherCtx, runId, { rating: "reject" }),
    ).rejects.toMatchObject({ status: 404 });

    // 采纳后仍可复用
    await expect(
      rateEmployeeDelivery(ownerCtx, runId, { rating: "accept" }),
    ).resolves.toEqual({ id: runId, rating: "accept" });
    expect((await findPlan("1", pKey))?.id).toBe(runId);
    expect((await findImage(ownerCtx, iKey))?.id).toBe(fileId);

    const library = await readWorkflows(ownerCtx);
    expect(library.learned[0]).toMatchObject({runId,accepted:true,employeeId:empId});
    expect(library.versions[0]).toMatchObject({employeeId:empId,version:3});
    // 旧成果存在时，不能越过最新拒绝回退到上一份。
    const older = randomUUID();
    await pgState.db!.query("INSERT INTO personal_assistant_team_runs(id,user_id,request_hash,input,state,status,created_at) SELECT $2,user_id,request_hash,input,state,status,now()-interval '1 day' FROM personal_assistant_team_runs WHERE id=$1",[runId,older]);
    await pgState.db!.query("INSERT INTO personal_assistant_team_artifacts(id,run_id,user_id,step_id,member_id,attempt,title,kind,content,file_ids,citations,status,review,tags) SELECT $3,$2,user_id,step_id,member_id,attempt,title,kind,content,file_ids,citations,status,review,tags FROM personal_assistant_team_artifacts WHERE run_id=$1",[runId,older,randomUUID()]);
    // 退回（reject）后立即停止复用
    await expect(
      rateEmployeeDelivery(ownerCtx, runId, { rating: "reject" }),
    ).resolves.toEqual({ id: runId, rating: "reject" });
    expect(await findPlan("1", pKey)).toBeUndefined();
    expect(await findImage(ownerCtx, iKey)).toBeUndefined();
    expect((await readWorkflows(ownerCtx)).learned).toEqual([]);
  });
});
