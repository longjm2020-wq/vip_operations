import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Context } from "../../apps/api/src/core.js";
import { assistantSendSchema } from "../../packages/contracts/src/personal-assistant.js";
import { realtimeToolSchema } from "../../packages/contracts/src/assistant-realtime.js";
import { screenContextSchema } from "../../packages/contracts/src/assistant-page.js";
import { captureScreenContext } from "../../apps/web/src/realtime-page-controller.js";

const f = vi.hoisted(() => ({
  dashboard: vi.fn(),
}));

vi.mock("../../packages/database/src/index.js", () => ({
  db: {},
  rows: vi.fn(),
  snake: (v: string) => v,
}));

vi.mock("../../apps/api/src/modules/analytics/service.js", () => ({
  dashboard: f.dashboard,
}));

import {
  assistantToolDefinitions,
  executeAssistantTool,
  type AssistantToolSession,
} from "../../apps/api/src/modules/workspace/assistant-tools.js";

const ctx = (permissions: string[]): Context => ({
  actor: {
    id: "7",
    username: "tester",
    displayName: "测试",
    permissions,
    roleCodes: ["SUPER_ADMIN"],
  },
  requestId: randomUUID(),
});

const newSession = (): AssistantToolSession => ({
  evidence: [],
  actions: [],
  memorySuggestions: [],
});

beforeEach(() => {
  f.dashboard.mockReset();
});

describe("screenContext contract and capture safety", () => {
  it("validates screenContext in both chat send and realtime tool schemas", () => {
    const valid = {
      path: "/analytics/compass?days=15",
      pageName: "经营分析",
      title: "经营分析 - XUTI",
      headings: ["经营分析", "每日销售趋势"],
      text: "销售额 ¥85,909.85\n净销售额 ¥44,293.80",
    };
    expect(screenContextSchema.safeParse(valid).success).toBe(true);
    expect(
      assistantSendSchema.safeParse({
        message: "帮我根据当前屏幕数据做PPT",
        version: 1,
        requestId: randomUUID(),
        includePersonalContext: false,
        screenContext: valid,
      }).success,
    ).toBe(true);
    expect(
      realtimeToolSchema.safeParse({
        callId: "c1",
        request: "看看屏幕里的销售数据",
        screenContext: valid,
      }).success,
    ).toBe(true);
    expect(
      screenContextSchema.safeParse({ ...valid, extra: "bad" }).success,
    ).toBe(false);
    expect(
      captureScreenContext(),
    ).toBeUndefined();
  });
});

describe("query_compass_analytics assistant tool", () => {
  it("exposes the tool only when analytics.read is granted and rejects unauthorized execution", async () => {
    const noPermTools = assistantToolDefinitions(ctx(["inventory.read"])).map(
      (t) => t.function.name,
    );
    expect(noPermTools).not.toContain("query_compass_analytics");
    expect(noPermTools).toContain("query_inventory");

    const session = newSession();
    const denied = (await executeAssistantTool(
      ctx(["inventory.read"]),
      "query_compass_analytics",
      JSON.stringify({ days: 15, dimension: "style", q: "" }),
      session,
      false,
    )) as { ok: boolean; summary: string };
    expect(denied.ok).toBe(false);
    expect(denied.summary).toContain("无权");

    const withPermTools = assistantToolDefinitions(ctx(["analytics.read"])).map(
      (t) => t.function.name,
    );
    expect(withPermTools).toContain("query_compass_analytics");
  });

  it("returns summary metrics, daily trend, and top 10 items from analytics dashboard", async () => {
    f.dashboard.mockResolvedValue({
      empty: false,
      dimension: "style",
      startDate: "2026-11-15",
      endDate: "2026-11-29",
      days: 15,
      complete: true,
      stale: false,
      summary: {
        salesAmount: 85909.85,
        netSalesAmount: 44293.8,
        salesQty: 420,
        returnsQty: 35,
        returnRate: 0.0833,
        exposure: 383816,
        detailViews: 28109,
        clickRate: 0.0732,
        conversionRate: 0.0042,
        customers: 117,
        onSaleStock: 512,
        saleableStock: 498,
        covered_days: 15,
        entities: 410,
      },
      daily: [
        {
          date: "2026-11-28",
          salesAmount: 8100,
          netSalesAmount: 4300,
          salesQty: 40,
          returnsQty: 2,
          detailViews: 2100,
          customers: 11,
        },
        {
          date: "2026-11-29",
          salesAmount: 9200,
          netSalesAmount: 4900,
          salesQty: 46,
          returnsQty: 3,
          detailViews: 2400,
          customers: 14,
        },
      ],
      top: [
        {
          code: "XFW60X31778L",
          style_no: "XFW60X31778L",
          article_no: "A01",
          salesAmount: 12500,
          netSalesAmount: 8200,
          salesQty: 60,
          returnRate: 0.05,
          conversionRate: 0.012,
          saleableStock: 42,
        },
      ],
      metricNotes: ["三个报表独立统计，不合并相加。"],
    });

    const session = newSession();
    const res = (await executeAssistantTool(
      ctx(["analytics.read"]),
      "query_compass_analytics",
      JSON.stringify({ days: 15, dimension: "style", q: "" }),
      session,
      false,
    )) as {
      ok: boolean;
      summary: string;
      rows: unknown[];
      dailyTrend: unknown[];
      topItems: unknown[];
    };

    expect(f.dashboard).toHaveBeenCalledWith(
      { dimension: "style", days: 15, q: "", page: 1, pageSize: 10 },
      expect.anything(),
      10,
    );
    expect(res.ok).toBe(true);
    expect(res.summary).toContain("¥85909.85");
    expect(res.summary).toContain("¥44293.80");
    expect(res.rows).toHaveLength(1);
    expect(res.dailyTrend).toHaveLength(2);
    expect(res.topItems).toHaveLength(1);
    expect(session.evidence).toHaveLength(1);
  });

  it("handles empty analytics gracefully without crashing", async () => {
    f.dashboard.mockResolvedValue({
      empty: true,
      dimension: "style",
      items: [],
      daily: [],
      top: [],
      total: 0,
    });
    const session = newSession();
    const res = (await executeAssistantTool(
      ctx(["analytics.read"]),
      "query_compass_analytics",
      JSON.stringify({ days: 7, dimension: "style", q: "" }),
      session,
      false,
    )) as { ok: boolean; summary: string };
    expect(res.ok).toBe(true);
    expect(res.summary).toContain("暂未导入");
  });
});
