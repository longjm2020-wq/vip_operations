import { describe, expect, it } from "vitest";
import {
  buildCompassSparkPath,
  buildGreetingByHour,
  buildTrendSparkGeometry,
  formatCompactRmb,
  formatDeltaPercent,
  normalizeDashboardCards,
  orderedAllDashboardCards,
  resolveDashboardViewMode,
} from "../../apps/web/src/workspace-dashboard-model.js";
import type { WorkspaceDashboardDailyPoint } from "../../packages/contracts/src/workspace-dashboard.js";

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
});
