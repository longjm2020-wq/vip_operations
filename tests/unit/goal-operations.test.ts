import { expect, test } from "vitest";
import {
  operatingMetrics,
  operatingPlan,
  operatingAdvice,
} from "../../packages/contracts/src/goal-operations.js";
import {
  goalCreateSchema,
  type GoalRound,
} from "../../packages/contracts/src/assistant-goals.js";
import { compassBrief } from "../../apps/api/src/modules/workspace/goal-operations.js";
import { goalDraft } from "../../apps/web/src/assistant-goal-draft.js";
import { randomUUID } from "node:crypto";
test("30 daily cycles with a weekly report remain one user-confirmed schedule", () => {
  const goal =
    "未来30天，把我们女装店铺的经营效率和销售表现提升起来，每天自动分析经营数据，寻找增长机会，制定并推进改善措施，每周向我汇报成果，控制好算力成本。";
  expect(goalDraft(goal)).toMatchObject({
    mode: "daily",
    rounds: "30",
    operations: true,
    budget: undefined,
  });
  const input = {
    goal,
    id: randomUUID(),
    mode: "daily",
    rounds: 30,
    operations: "materials",
    budget: 15,
  };
  expect(goalCreateSchema.safeParse(input).success).toBe(true);
  expect(goalCreateSchema.safeParse({ ...input, mode: "weekly" }).success).toBe(
    false,
  );
  expect(goalCreateSchema.safeParse({ ...input, budget: 14 }).success).toBe(
    false,
  );
  expect(operatingPlan(7, 30).report).toBe("经营周报");
  expect(operatingPlan(8, 30).week).toBe(2);
  expect(operatingPlan(30, 30)).toMatchObject({
    report: "期末总结",
    start: 29,
    end: 30,
  });
});
test("pending usage stays separate and unit costs use accepted deliverables", () => {
  const first = {
    used: 2,
    held: 0,
    allowance: 2,
    pending: 0,
    accepted: 2,
    rejected: 1,
    deliveryMinutes: 8,
    status: "DONE",
  } as GoalRound;
  expect(operatingMetrics([first])).toMatchObject({
    minutes: 8,
    perDelivery: 1,
  });
  expect(operatingAdvice([first])).toContain("接近");
  expect(
    operatingMetrics([first, { ...first, pending: 1, held: 0.2 }]).perDelivery,
  ).toBeNull();
  expect(operatingMetrics([]).perDelivery).toBeNull();
});
test("compares complete periods and labels gaps without interpreting them as zero", () => {
  const data = Array.from({ length: 14 }, (_, i) => ({
    date: "2026-12-" + String(i + 1).padStart(2, "0"),
    salesAmount: 14 - i,
    returnsQty: 0,
    name: "private",
  }));
  const brief = compassBrief(data, "2026-12-14", true);
  expect(brief).toContain("下降");
  expect(brief).toContain(" / 28 / 缺失");
  expect(brief).not.toContain("private");
  expect(compassBrief(data.slice(1), "2026-12-14", true)).toContain("缺口");
  expect(() => compassBrief([], "2026-12-14", false)).toThrow();
});
