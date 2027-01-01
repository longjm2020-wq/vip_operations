import { describe, expect, it } from "vitest";
import {
  boardColumnOf,
  filterEmployeeBoardTasks,
  formatDispatchModeLabel,
  formatEmployeeCharges,
  formatPlanSourceLabel,
  groupTasksByBoardColumn,
  summarizeBoardDispatch,
  summarizeEmployeeBoard,
  taskProgressPercent,
} from "../../apps/web/src/assistant-employee-board-model.js";
import type { EmployeeTask } from "../../packages/contracts/src/assistant-employees.js";

function makeTask(overrides: Partial<EmployeeTask> = {}): EmployeeTask {
  return {
    id: "task-1",
    goal: "整理今日经营复盘",
    status: "RUNNING",
    stage: "正在汇总明细",
    plan: "",
    steps: [],
    artifacts: [],
    summary: "",
    error: "",
    createdAt: "2026-11-29T10:00:00.000Z",
    updatedAt: "2026-11-29T10:05:00.000Z",
    members: [],
    origin: "dispatch",
    employeeIds: ["emp-1"],
    paused: false,
    modelCalls: 2,
    maxModelCalls: 40,
    attachments: [],
    profiles: [
      { id: "emp-1", version: 1, profile: { name: "修图师", kind: "image" } },
    ],
    ...overrides,
  };
}

describe("assistant-employee-board-model", () => {
  it("classifies tasks across 4 Kanban lanes and summarizes KPIs accurately", () => {
    const tasks = [
      makeTask({ id: "t-q", status: "QUEUED" }),
      makeTask({ id: "t-p", status: "PLANNING" }),
      makeTask({ id: "t-r", status: "RUNNING", origin: "direct", employeeId: "emp-2", employeeIds: ["emp-2"] }),
      makeTask({ id: "t-n", status: "RUNNING", inputRequestId: "req-1" }),
      makeTask({ id: "t-d", status: "DONE", stepCount: 3, completedSteps: 3 }),
      makeTask({ id: "t-f", status: "FAILED" }),
    ];

    expect(boardColumnOf(tasks[0])).toBe("queued");
    expect(boardColumnOf(tasks[1])).toBe("queued");
    expect(boardColumnOf(tasks[2])).toBe("running");
    expect(boardColumnOf(tasks[3])).toBe("needs_user");
    expect(boardColumnOf(tasks[4])).toBe("done");
    expect(boardColumnOf(tasks[5])).toBe("done");

    expect(summarizeEmployeeBoard(tasks)).toEqual({
      total: 6,
      running: 2,
      queued: 1,
      needsUser: 1,
      done: 1,
      failed: 1,
    });

    const lanes = groupTasksByBoardColumn(tasks);
    expect(lanes.map((l) => l.key)).toEqual([
      "queued",
      "running",
      "needs_user",
      "done",
    ]);
    expect(lanes[0].items).toHaveLength(2);
    expect(lanes[3].items).toHaveLength(2);
  });

  it("filters by origin, employee, status bucket, and search keyword", () => {
    const t1 = makeTask({
      id: "1",
      goal: "主图精修与白底处理",
      origin: "dispatch",
      employeeIds: ["emp-1"],
    });
    const t2 = makeTask({
      id: "2",
      goal: "拍摄爆款短视频分镜",
      origin: "direct",
      employeeId: "emp-2",
      employeeIds: ["emp-2"],
      profiles: [
        { id: "emp-2", version: 1, profile: { name: "视频师", kind: "video" } },
      ],
      status: "DONE",
    });

    expect(
      filterEmployeeBoardTasks([t1, t2], {
        search: "",
        origin: "direct",
      }).map((t) => t.id),
    ).toEqual(["2"]);

    expect(
      filterEmployeeBoardTasks([t1, t2], {
        search: "短视频",
        origin: "all",
        employeeId: "emp-2",
        statusBucket: "done",
      }).map((t) => t.id),
    ).toEqual(["2"]);

    expect(
      filterEmployeeBoardTasks([t1, t2], {
        search: "修图师",
        origin: "all",
      }).map((t) => t.id),
    ).toEqual(["1"]);
  });

  it("computes progress percentages from steps or status fallbacks", () => {
    expect(taskProgressPercent(makeTask({ status: "DONE" }))).toBe(100);
    expect(
      taskProgressPercent(
        makeTask({ status: "RUNNING", stepCount: 4, completedSteps: 2 }),
      ),
    ).toBe(50);
    expect(taskProgressPercent(makeTask({ status: "QUEUED" }))).toBe(8);
  });

  it("summarizes dispatch metrics, latest slot telemetry, cost receipts and labels", () => {
    expect(formatDispatchModeLabel("adaptive")).toBe("智能验收");
    expect(formatDispatchModeLabel("final_only")).toBe("仅终审");
    expect(formatDispatchModeLabel("fast")).toBe("快速直出");
    expect(formatDispatchModeLabel("strict")).toBe("严格验收");
    expect(formatPlanSourceLabel("direct")).toBe("免规划直达");
    expect(formatPlanSourceLabel("reuse")).toBe("复用工作流");
    expect(formatPlanSourceLabel("model")).toBe("模型规划");

    const ledgerBase = {
      calls: 2,
      inputTokens: 800,
      outputTokens: 200,
      reasoningTokens: 0,
      cachedTokens: 0,
      totalTokens: 1000,
      costRmb: 0.125,
      exactCostCalls: 0,
      cacheHitRate: 0,
      reworkTokens: 0,
      reworkCostRmb: 0,
      estimatedSavedRmb: 0,
      localSilentJobs: 0,
      codeRefereeBlocked: 0,
      cascadeEscalations: 0,
      contextFoldedChars: 0,
      budgetLimitRmb: 12,
      budgetWarned: false,
      budgetExceeded: false,
      recommendedRoute: "cloud_tiered" as const,
      routeReason: "",
      byPurpose: {
        plan: { calls: 0, inputTokens: 0, outputTokens: 0, reasoningTokens: 0, cachedTokens: 0, totalTokens: 0, costRmb: 0, exactCostCalls: 0 },
        knowledge: { calls: 0, inputTokens: 0, outputTokens: 0, reasoningTokens: 0, cachedTokens: 0, totalTokens: 0, costRmb: 0, exactCostCalls: 0 },
        execute: { calls: 0, inputTokens: 0, outputTokens: 0, reasoningTokens: 0, cachedTokens: 0, totalTokens: 0, costRmb: 0, exactCostCalls: 0 },
        review: { calls: 0, inputTokens: 0, outputTokens: 0, reasoningTokens: 0, cachedTokens: 0, totalTokens: 0, costRmb: 0, exactCostCalls: 0 },
        rework: { calls: 0, inputTokens: 0, outputTokens: 0, reasoningTokens: 0, cachedTokens: 0, totalTokens: 0, costRmb: 0, exactCostCalls: 0 },
      },
      byModel: [],
      byEmployee: [],
    };

    const summary = summarizeBoardDispatch([
      makeTask({
        id: "old-live",
        status: "RUNNING",
        updatedAt: "2027-01-01T10:00:00.000Z",
        dispatchInfo: {
          mode: "adaptive",
          plan: "model",
          slots: 2,
          busy: 1,
          capacity: 2,
          peak: 2,
          waiting: 1,
          active: 2,
          codeChecks: 1,
          modelChecks: 1,
          recoveries: 1,
          reused: 0,
        },
        tokenLedger: ledgerBase,
      }),
      makeTask({
        id: "latest-done",
        status: "DONE",
        updatedAt: "2027-01-01T12:00:00.000Z",
        dispatchInfo: {
          mode: "final_only",
          plan: "reuse",
          slots: 4,
          busy: 3,
          capacity: 4,
          peak: 3,
          waiting: 2,
          active: 1,
          codeChecks: 3,
          modelChecks: 1,
          recoveries: 0,
          reused: 2,
        },
        tokenLedger: {
          ...ledgerBase,
          totalTokens: 500,
          costRmb: 0.05,
          exactCostCalls: 1,
        },
      }),
    ]);

    expect(formatEmployeeCharges([{modelCalls:3,tokenLedger:{...ledgerBase,receipts:{
      usd:0.2,cny:0.5,calls:2,estimatedRmb:0.05,estimates:1
    }} as EmployeeTask["tokenLedger"]}])).toBe("¥0.5000 · $0.2000 · 估 ¥0.0500 · 1 次无金额回执");
    expect(formatEmployeeCharges([{modelCalls:1}])).toBe("1 次无金额回执");
    expect(summary).toEqual({
      activeSteps: 2,
      waitingSteps: 1,
      peakParallel: 3,
      slots: 4,
      busy: 3,
      reusedTotal: 2,
      codeChecksTotal: 4,
      modelChecksTotal: 2,
      recoveriesTotal: 1,
      tokensTotal: 1500,
      costRmbTotal: 0.175,
      exactCostCalls: 1,
      trackedTasks: 2,
    });
  });
});
