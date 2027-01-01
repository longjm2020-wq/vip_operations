import { describe, expect, it } from "vitest";
import {
  buildCompassSparkPath,
  buildGreetingByHour,
  buildTrendSparkGeometry,
  buildWorkspaceHeroHeadline,
  formatCompactRmb,
  formatDeltaPercent,
  normalizeDashboardCards,
  orderedAllDashboardCards,
  resolveDashboardViewMode,
  selectFreshPendingActions,
  stripTaskSpecSuffix,
} from "../../apps/web/src/workspace-dashboard-model.js";
import type {
  WorkspaceDashboardDailyPoint,
  WorkspaceDashboardPendingItem,
} from "../../packages/contracts/src/workspace-dashboard.js";

describe("workspace-dashboard-model 纯逻辑", () => {
  it("按 viewMode 和是否有业务数据解析实际呈现模式", () => {
    expect(resolveDashboardViewMode(undefined, false)).toBe("zen");
    expect(resolveDashboardViewMode(undefined, true)).toBe("dashboard");
    expect(resolveDashboardViewMode({ viewMode: "auto" }, false)).toBe("zen");
    expect(resolveDashboardViewMode({ viewMode: "auto" }, true)).toBe("dashboard");
    expect(resolveDashboardViewMode({ viewMode: "dashboard" }, false)).toBe("dashboard");
    expect(resolveDashboardViewMode({ viewMode: "zen" }, true)).toBe("zen");
  });

  it("自定义卡片顺序与显隐去重并补齐缺失项", () => {
    const order = orderedAllDashboardCards({
      cardOrder: ["deliverables", "action_center"],
    });
    expect(order.slice(0, 2)).toEqual(["deliverables", "action_center"]);
    expect(order).toHaveLength(6);

    const visible = normalizeDashboardCards({
      cardOrder: ["deliverables", "action_center", "team_roster"],
      hiddenCards: ["action_center"],
    });
    expect(visible[0]).toBe("deliverables");
    expect(visible).not.toContain("action_center");
  });

  it("7 日双指标趋势几何与罗盘折线在空数据/全零/正常数据下均不出现 NaN", () => {
    expect(buildTrendSparkGeometry([])).toEqual({
      bars: [],
      linePath: "",
      hasDeliveries: false,
      hasCostLine: false,
      maxDeliveries: 0,
      maxAvgCost: 0,
    });

    const zeros: WorkspaceDashboardDailyPoint[] = Array.from(
      { length: 7 },
      (_, i) => ({
        date: `2027-01-0${i + 1}`,
        label: `01/0${i + 1}`,
        completedRuns: 0,
        acceptedDeliveries: 0,
        costRmb: 0,
        avgCostPerDeliveryRmb: null,
        savedRmb: 0,
        tokens: 0,
        exactCostCalls: 0,
      }),
    );
    const zeroGeo = buildTrendSparkGeometry(zeros, 240, 80);
    expect(zeroGeo.hasDeliveries).toBe(false);
    expect(zeroGeo.linePath).toBe("");

    const filled = zeros.map((p, i) => ({
      ...p,
      acceptedDeliveries: i + 1,
      costRmb: (i + 1) * 0.2,
      avgCostPerDeliveryRmb: 0.2 + (i % 2) * 0.1,
    }));
    const geo = buildTrendSparkGeometry(filled, 240, 80);
    expect(geo.hasDeliveries).toBe(true);
    expect(geo.hasCostLine).toBe(true);
    expect(geo.linePath).not.toContain("NaN");
    expect(geo.bars.every((b) => Number.isFinite(b.x) && Number.isFinite(b.y))).toBe(true);

    const compassEmpty = buildCompassSparkPath([]);
    expect(compassEmpty.hasData).toBe(false);
    const compassGeo = buildCompassSparkPath([
      { date: "2026-12-30", salesAmount: 1000 },
      { date: "2026-12-31", salesAmount: 1450 },
    ]);
    expect(compassGeo.hasData).toBe(true);
    expect(compassGeo.linePath).not.toContain("NaN");
    expect(compassGeo.areaPath).not.toContain("NaN");
  });

  it("格式化金额、涨跌幅与问候语", () => {
    expect(formatCompactRmb(12560)).toBe("¥1.26万");
    expect(formatCompactRmb(325)).toBe("¥325");
    expect(formatCompactRmb(12.34)).toBe("¥12.3");
    expect(formatCompactRmb(1.23)).toBe("¥1.23");
    expect(formatCompactRmb(null)).toBe("—");
    expect(formatDeltaPercent(12.34)).toBe("+12.3%");
    expect(formatDeltaPercent(-4.5)).toBe("-4.5%");
    expect(formatDeltaPercent(null)).toBe("待对比");
    expect(buildGreetingByHour(9)).toBe("早上好");
    expect(buildGreetingByHour(13)).toBe("中午好");
    expect(buildGreetingByHour(16)).toBe("下午好");
    expect(buildGreetingByHour(21)).toBe("晚上好");
  });

  it("剥离机器规格后缀并生成纯净居中问候标题", () => {
    expect(
      stripTaskSpecSuffix(
        "生成2条10秒视频 【任务创作规格】视频模型：AgentAI · MU Video | 模式：参考图",
      ),
    ).toBe("生成2条10秒视频");
    expect(stripTaskSpecSuffix("  【任务创作规格】纯规格文本  ")).toBe(
      "【任务创作规格】纯规格文本",
    );
    expect(stripTaskSpecSuffix("普通标题")).toBe("普通标题");

    expect(buildWorkspaceHeroHeadline("Loong龙", 0, 21)).toBe(
      "晚上好，Loong龙，XUTI 智能工作台已就绪",
    );
    expect(buildWorkspaceHeroHeadline("  ", 3, 9)).toBe(
      "早上好，主人，3 项任务正在后台推进",
    );
  });

  it("按时间窗过滤陈年任务待办并按目标优先与更新时间倒序排列", () => {
    const now = Date.parse("2027-01-01T12:00:00.000Z");
    const isoAgo = (hours: number) =>
      new Date(now - hours * 3600 * 1000).toISOString();

    const items: WorkspaceDashboardPendingItem[] = [
      {
        id: "t-old-attn",
        kind: "task_attention",
        title: "30小时前待核对",
        detail: "",
        targetId: "1",
        updatedAt: isoAgo(30),
      },
      {
        id: "t-fresh-attn",
        kind: "task_attention",
        title: "5小时前待核对",
        detail: "",
        targetId: "2",
        updatedAt: isoAgo(5),
      },
      {
        id: "t-old-input",
        kind: "task_input",
        title: "50小时前待补充",
        detail: "",
        targetId: "3",
        updatedAt: isoAgo(50),
      },
      {
        id: "t-fresh-input",
        kind: "task_input",
        title: "12小时前待补充",
        detail: "",
        targetId: "4",
        updatedAt: isoAgo(12),
      },
      {
        id: "g-old-block",
        kind: "goal_blocked",
        title: "旧阻塞目标",
        detail: "",
        targetId: "g1",
        updatedAt: isoAgo(240),
      },
      {
        id: "g-new-review",
        kind: "goal_review",
        title: "新待确认目标",
        detail: "",
        targetId: "g2",
        updatedAt: isoAgo(2),
      },
      {
        id: "t-invalid",
        kind: "task_input",
        title: "时间异常任务",
        detail: "",
        targetId: "5",
        updatedAt: "not-a-date",
      },
    ];

    expect(selectFreshPendingActions(items, now).map((i) => i.id)).toEqual([
      "g-new-review",
      "g-old-block",
      "t-fresh-attn",
      "t-fresh-input",
    ]);
  });
});
