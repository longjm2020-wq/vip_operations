import { describe, expect, it } from "vitest";
import {
  goalMapLayout,
  deliverySequence,
} from "../../apps/web/src/goal-map.js";
import { chartNumber, goalSheet } from "../../apps/web/src/goal-chart.js";

describe("目标作战室", () => {
  it("根据真实依赖分层，保留并行、合并和空状态", () => {
    const map = goalMapLayout([
      { id: "end", dependencies: ["b", "a"] },
      { id: "a", dependencies: [] },
      { id: "b", dependencies: [] },
    ]);
    expect(map.nodes[0].x).toBeGreaterThan(map.nodes[2].x);
    expect(map.nodes[1].x).toBe(map.nodes[2].x);
    expect(map.nodes[1].y).not.toBe(map.nodes[2].y);
    expect(
      map.edges.filter((e) => e.target === "end").map((e) => e.source),
    ).toEqual(["b", "a"]);
    expect(goalMapLayout([]).nodes).toEqual([]);
    expect(
      goalMapLayout([
        { id: "a", dependencies: ["b"] },
        { id: "b", dependencies: ["a"] },
      ]).nodes,
    ).toHaveLength(2);
  });
  it("按成果时间排序，切换时以当前轮次已验收列表为准", () => {
    const old = {
      id: "a",
      runId: "first",
      stepId: "x",
      title: "第 1 轮",
      createdAt: "2026-12-14T10:00:00Z",
    };
    const late = {
      ...old,
      id: "b",
      runId: "latest",
      createdAt: "2026-12-15T12:00:00Z",
    };
    const early = { ...late, id: "c", createdAt: "2026-12-15T09:00:00Z" };
    expect(
      deliverySequence([late, old, late], "latest", [late, early]),
    ).toEqual([old, early, late]);
    expect(deliverySequence([late, old], "latest", [])).toEqual([old]);
    expect(deliverySequence([late, old], "latest")).toEqual([old, late]);
  });
  it("识别工作簿说明行、自然周和金额，排除合计、编号及混用单位", () => {
    const view = goalSheet("周表", [
      ["执行说明"],
      ["编号", "自然周", "库存", "GMV（元）", "进度"],
      ["1", "W1", "0", "2,500", "75%"],
      ["2", "W2", "10", "-12", "0.5"],
      ["合计", "", "10", "2,488", ""],
    ])!;
    expect(view.label).toBe(1);
    expect(view.metrics).toEqual([3, 2]);
    expect(view.rows).toHaveLength(2);
    expect(
      ["—", "0", "", "-13", "5%", "￥2,500", "=1+2", "12天", "1,2"].map(
        chartNumber,
      ),
    ).toEqual([null, 0, null, -13, 5, 2500, null, null, null]);
    expect(
      goalSheet("纯文字", [
        ["时间", "动作"],
        ["周一", "上新"],
      ])?.metrics,
    ).toEqual([]);
    expect(goalSheet("空表", [])).toBeNull();
  });
});
