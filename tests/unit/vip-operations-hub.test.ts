import { describe, expect, it } from "vitest";
import {
  buildSmartReplenishmentStyles,
  defaultMonitoringConfig,
  evaluateDailyMonitoringAlerts,
  formatMonitoringWebhookPayload,
  replenishmentOrderCreateSchema,
  type ActiveReplenishmentOrderLite,
  type SmartReplenishmentSkuInput,
  type StyleDailySalesSnapshot,
  type StyleDecisionLite,
} from "../../packages/contracts/src/vip-operations-hub.js";

function makeSku(
  overrides: Partial<SmartReplenishmentSkuInput> = {},
): SmartReplenishmentSkuInput {
  return {
    skuId: "101",
    skuCode: "XFA32102-BLK-M",
    barcode: "BC-101",
    styleNo: "XFA32102",
    colorName: "黑色",
    sizeName: "M",
    mainImageUrl: null,
    availableQty: 12,
    inTransitQty: 0,
    dailySales: 2,
    periodSalesQty: 60,
    coverageDays: 6,
    replenishmentQty: 60,
    replenishmentStatus: "URGENT",
    barcodeListingState: "LISTED",
    ...overrides,
  };
}

describe("vip-operations-hub 智能补货门控与断码估算引擎", () => {
  it("允许补货款正确汇总建议量、识别热销断码估算并校核 MOQ", () => {
    const decisions = new Map<string, StyleDecisionLite>([
      [
        "XFA32102",
        {
          phase: "常测",
          replenishment: "允许补货",
          sales: "继续销售",
          tags: [],
        },
      ],
    ]);
    const plans = buildSmartReplenishmentStyles({
      skus: [
        makeSku({
          skuId: "101",
          sizeName: "M",
          availableQty: 10,
          dailySales: 2,
          coverageDays: 5,
          replenishmentQty: 50,
          replenishmentStatus: "URGENT",
        }),
        // 断码：库存为 0、算法因缺货未算出补货量，但同款有动销
        makeSku({
          skuId: "102",
          skuCode: "XFA32102-BLK-L",
          barcode: "BC-102",
          sizeName: "L",
          availableQty: 0,
          dailySales: 0,
          periodSalesQty: 0,
          coverageDays: 0,
          replenishmentQty: 0,
          replenishmentStatus: "MISSING",
        }),
      ],
      decisionsByStyle: decisions,
      activeOrdersByStyle: new Map(),
      horizonDays: 25,
      minOrderQty: 120,
      packSize: 10,
      today: "2026-12-16",
    });

    expect(plans).toHaveLength(1);
    const plan = plans[0];
    expect(plan.gate).toBe("ALLOWED");
    expect(plan.urgentSkuCount).toBe(1);
    expect(plan.brokenSizeCount).toBe(1);
    const brokenSku = plan.skus.find((s) => s.skuId === "102")!;
    expect(brokenSku.brokenSizeEstimated).toBe(true);
    // avgActiveSkuDaily = 2，0.6 * 2 * 25 = 30，按 10 件装箱取整 = 30
    expect(brokenSku.netSuggestedQty).toBe(30);
    expect(brokenSku.estimateNote).toContain("断码估算");
    // 50 + 30 = 80 < MOQ 120
    expect(plan.netSuggestedQty).toBe(80);
    expect(plan.moqMet).toBe(false);
    expect(plan.moqShortfall).toBe(40);
  });

  it("已确认补货在途单自动抵扣净建议量并在覆盖缺口后转入 ORDERED", () => {
    const decisions = new Map<string, StyleDecisionLite>([
      [
        "XFA32102",
        {
          phase: "常测",
          replenishment: "允许补货",
          sales: "继续销售",
          tags: [],
        },
      ],
    ]);
    const orders = new Map<string, ActiveReplenishmentOrderLite[]>([
      [
        "XFA32102",
        [
          {
            id: "1",
            styleNo: "XFA32102",
            actionType: "ORDERED",
            status: "ACTIVE",
            totalQty: 80,
            skuItems: [
              {
                skuId: "101",
                skuCode: "XFA32102-BLK-M",
                barcode: "BC-101",
                colorName: "黑色",
                sizeName: "M",
                suggestedQty: 60,
                orderedQty: 80,
                brokenSizeEstimated: false,
              },
            ],
            expectedArrivalDate: "2027-01-05",
            deferUntil: null,
            note: "已发车间加急",
            createdByName: "采购甲",
            createdAt: "2026-12-16T01:00:00Z",
          },
        ],
      ],
    ]);
    const plans = buildSmartReplenishmentStyles({
      skus: [makeSku({ skuId: "101", replenishmentQty: 60 })],
      decisionsByStyle: decisions,
      activeOrdersByStyle: orders,
      horizonDays: 25,
      minOrderQty: 50,
      packSize: 10,
      today: "2026-12-16",
    });

    expect(plans[0].gate).toBe("ORDERED");
    expect(plans[0].confirmedOrderedQty).toBe(80);
    expect(plans[0].netSuggestedQty).toBe(0);
    expect(plans[0].moqMet).toBe(true);
  });

  it("经营决策不允许补货、压仓库存、停售、暂缓与待确认均按优先级门控", () => {
    const decisions = new Map<string, StyleDecisionLite>([
      [
        "ST-BLOCKED",
        {
          phase: "常测",
          replenishment: "不允许补货",
          sales: "继续销售",
          tags: [],
        },
      ],
      [
        "ST-BACKLOG",
        {
          phase: "常测",
          replenishment: "允许补货",
          sales: "继续销售",
          tags: ["压仓库存"],
          backlog: true,
        },
      ],
      [
        "ST-PENDING",
        {
          phase: "常测",
          replenishment: "待确认",
          sales: "继续销售",
          tags: [],
        },
      ],
      [
        "ST-DEFER",
        {
          phase: "常测",
          replenishment: "允许补货",
          sales: "继续销售",
          tags: [],
        },
      ],
    ]);
    const orders = new Map<string, ActiveReplenishmentOrderLite[]>([
      [
        "ST-DEFER",
        [
          {
            id: "2",
            styleNo: "ST-DEFER",
            actionType: "DEFERRED",
            status: "ACTIVE",
            totalQty: 0,
            skuItems: [],
            expectedArrivalDate: null,
            deferUntil: "2026-12-23",
            note: "等面料核价",
            createdByName: "采购乙",
            createdAt: "2026-12-16T01:00:00Z",
          },
        ],
      ],
    ]);
    const plans = buildSmartReplenishmentStyles({
      skus: [
        makeSku({ skuId: "1", styleNo: "ST-BLOCKED" }),
        makeSku({ skuId: "2", styleNo: "ST-BACKLOG" }),
        makeSku({ skuId: "3", styleNo: "ST-PENDING" }),
        makeSku({ skuId: "4", styleNo: "ST-DEFER" }),
      ],
      decisionsByStyle: decisions,
      activeOrdersByStyle: orders,
      horizonDays: 25,
      minOrderQty: 50,
      packSize: 1,
      today: "2026-12-16",
    });

    const gateByStyle = Object.fromEntries(plans.map((p) => [p.styleNo, p.gate]));
    expect(gateByStyle["ST-BLOCKED"]).toBe("BLOCKED");
    expect(gateByStyle["ST-BACKLOG"]).toBe("BLOCKED");
    expect(gateByStyle["ST-PENDING"]).toBe("PENDING_DECISION");
    expect(gateByStyle["ST-DEFER"]).toBe("DEFERRED");
  });

  it("整款在仓总库存按同色同码先合并计算，不同色码的负库存不跨色码抵扣正库存", () => {
    const decisions = new Map<string, StyleDecisionLite>([
      [
        "ST-MIXED",
        { phase: "常测", replenishment: "允许补货", sales: "继续销售", tags: [] },
      ],
      [
        "ST-SAME-CS",
        { phase: "常测", replenishment: "允许补货", sales: "继续销售", tags: [] },
      ],
    ]);
    const plans = buildSmartReplenishmentStyles({
      skus: [
        // 复现真实色码分布：深灰色/XL=-1, 白色/M=1, 深灰色/L=2, 其余 0 -> 在仓总库存应为 3，另欠货 1
        makeSku({ skuId: "1", styleNo: "ST-MIXED", colorName: "深灰色", sizeName: "XL", availableQty: -1, dailySales: 0, periodSalesQty: 0, coverageDays: null, replenishmentQty: 1, replenishmentStatus: "URGENT" }),
        makeSku({ skuId: "2", styleNo: "ST-MIXED", colorName: "白色", sizeName: "L", availableQty: 0, dailySales: 0, periodSalesQty: 0, coverageDays: null, replenishmentQty: 0, replenishmentStatus: "OK" }),
        makeSku({ skuId: "3", styleNo: "ST-MIXED", colorName: "白色", sizeName: "M", availableQty: 1, dailySales: 0, periodSalesQty: 0, coverageDays: null, replenishmentQty: 0, replenishmentStatus: "OVERSTOCK" }),
        makeSku({ skuId: "4", styleNo: "ST-MIXED", colorName: "白色", sizeName: "S", availableQty: 0, dailySales: 0, periodSalesQty: 0, coverageDays: null, replenishmentQty: 0, replenishmentStatus: "OK" }),
        makeSku({ skuId: "5", styleNo: "ST-MIXED", colorName: "白色", sizeName: "XL", availableQty: 0, dailySales: 0, periodSalesQty: 0, coverageDays: null, replenishmentQty: 0, replenishmentStatus: "OK" }),
        makeSku({ skuId: "6", styleNo: "ST-MIXED", colorName: "深灰色", sizeName: "L", availableQty: 2, dailySales: 0, periodSalesQty: 0, coverageDays: null, replenishmentQty: 0, replenishmentStatus: "OVERSTOCK" }),
        makeSku({ skuId: "7", styleNo: "ST-MIXED", colorName: "深灰色", sizeName: "M", availableQty: 0, dailySales: 0, periodSalesQty: 0, coverageDays: null, replenishmentQty: 0, replenishmentStatus: "OK" }),
        // 同色同码多条 SKU（如新旧条码）：深灰色/XL 分别 -1 和 +2 -> 合并净库存 +1，加上 白色/M +2 = 3，且不误报断码
        makeSku({ skuId: "11", styleNo: "ST-SAME-CS", colorName: "深灰色", sizeName: "xl", availableQty: -1, dailySales: 1, periodSalesQty: 30, coverageDays: 0, replenishmentQty: 10, replenishmentStatus: "URGENT" }),
        makeSku({ skuId: "12", styleNo: "ST-SAME-CS", colorName: "深灰色", sizeName: "XL", availableQty: 2, dailySales: 1, periodSalesQty: 30, coverageDays: 2, replenishmentQty: 10, replenishmentStatus: "URGENT" }),
        makeSku({ skuId: "13", styleNo: "ST-SAME-CS", colorName: "白色", sizeName: "M", availableQty: 2, dailySales: 1, periodSalesQty: 30, coverageDays: 2, replenishmentQty: 10, replenishmentStatus: "URGENT" }),
      ],
      decisionsByStyle: decisions,
      activeOrdersByStyle: new Map(),
      horizonDays: 25,
      minOrderQty: 10,
      packSize: 1,
      today: "2026-12-16",
    });

    const mixed = plans.find((p) => p.styleNo === "ST-MIXED")!;
    expect(mixed.totalAvailableQty).toBe(3);
    expect(mixed.negativeStockQty).toBe(1);

    const sameCs = plans.find((p) => p.styleNo === "ST-SAME-CS")!;
    expect(sameCs.totalAvailableQty).toBe(3);
    expect(sameCs.negativeStockQty).toBe(0);
    expect(sameCs.brokenSizeCount).toBe(0);
  });
});

describe("vip-operations-hub 每日监控预警引擎与 Webhook 报文", () => {
  it("准确分级输出 P0/P1/P2 七类预警，并对已安排在途与停售款做噪声抑制", () => {
    const decisions = new Map<string, StyleDecisionLite>([
      [
        "ST-P0-URGENT",
        { phase: "常测", replenishment: "允许补货", sales: "继续销售", tags: [] },
      ],
      [
        "ST-P0-PENDING",
        { phase: "常测", replenishment: "待确认", sales: "继续销售", tags: [] },
      ],
      [
        "ST-ORDERED",
        { phase: "常测", replenishment: "允许补货", sales: "继续销售", tags: [] },
      ],
      [
        "ST-OVERSTOCK",
        { phase: "常测", replenishment: "允许补货", sales: "继续销售", tags: [] },
      ],
      [
        "ST-STOPPED",
        { phase: "常测", replenishment: "不允许补货", sales: "已确认停售", tags: [] },
      ],
    ]);
    const orders = new Map<string, ActiveReplenishmentOrderLite[]>([
      [
        "ST-ORDERED",
        [
          {
            id: "9",
            styleNo: "ST-ORDERED",
            actionType: "ORDERED",
            status: "ACTIVE",
            totalQty: 120,
            skuItems: [],
            expectedArrivalDate: "2027-01-01",
            deferUntil: null,
            note: "已补齐",
            createdByName: "管理员",
            createdAt: "2026-12-16T00:00:00Z",
          },
        ],
      ],
    ]);
    const plans = buildSmartReplenishmentStyles({
      skus: [
        makeSku({
          skuId: "1",
          styleNo: "ST-P0-URGENT",
          availableQty: 10,
          dailySales: 3,
          coverageDays: 3,
          replenishmentQty: 90,
          replenishmentStatus: "URGENT",
        }),
        makeSku({
          skuId: "2",
          styleNo: "ST-P0-URGENT",
          sizeName: "L",
          availableQty: 0,
          dailySales: 0,
          periodSalesQty: 0,
          coverageDays: 0,
          replenishmentQty: 0,
          replenishmentStatus: "MISSING",
        }),
        makeSku({
          skuId: "3",
          styleNo: "ST-P0-PENDING",
          availableQty: 8,
          dailySales: 2,
          coverageDays: 4,
          replenishmentQty: 60,
          replenishmentStatus: "URGENT",
        }),
        makeSku({
          skuId: "4",
          styleNo: "ST-ORDERED",
          availableQty: 6,
          dailySales: 2,
          coverageDays: 3,
          replenishmentQty: 60,
          replenishmentStatus: "URGENT",
        }),
        makeSku({
          skuId: "5",
          styleNo: "ST-OVERSTOCK",
          availableQty: 260,
          dailySales: 1,
          coverageDays: 140,
          replenishmentQty: 0,
          replenishmentStatus: "OVERSTOCK",
        }),
        makeSku({
          skuId: "6",
          styleNo: "ST-STOPPED",
          availableQty: 300,
          dailySales: 0.5,
          coverageDays: 180,
          replenishmentQty: 0,
          replenishmentStatus: "OVERSTOCK",
        }),
      ],
      decisionsByStyle: decisions,
      activeOrdersByStyle: orders,
      horizonDays: 25,
      minOrderQty: 50,
      packSize: 10,
      today: "2026-12-16",
    });

    const salesByStyle = new Map<string, StyleDailySalesSnapshot>([
      [
        "ST-P0-URGENT",
        {
          styleNo: "ST-P0-URGENT",
          latestDate: "2026-12-15",
          yesterdaySales: 18,
          last3DaysAvg: 12,
          last7DaysAvg: 6,
          prev7DaysAvg: 5,
          consecutiveZeroSalesInStockDays: 0,
          periodReturnRate: 0.86,
          periodSalesQty: 40,
        },
      ],
      [
        "ST-OVERSTOCK",
        {
          styleNo: "ST-OVERSTOCK",
          latestDate: "2026-12-15",
          yesterdaySales: 0,
          last3DaysAvg: 0.5,
          last7DaysAvg: 1,
          prev7DaysAvg: 4,
          consecutiveZeroSalesInStockDays: 4,
          periodReturnRate: 0.35,
          periodSalesQty: 30,
        },
      ],
      [
        "ST-STOPPED",
        {
          styleNo: "ST-STOPPED",
          latestDate: "2026-12-15",
          yesterdaySales: 0,
          last3DaysAvg: 0,
          last7DaysAvg: 1,
          prev7DaysAvg: 5,
          consecutiveZeroSalesInStockDays: 5,
          periodReturnRate: 0.92,
          periodSalesQty: 20,
        },
      ],
    ]);

    const alerts = evaluateDailyMonitoringAlerts({
      plans,
      salesByStyle,
      config: defaultMonitoringConfig,
    });
    const keys = alerts.map((a) => a.alertKey);

    expect(keys).toContain("STOCKOUT_URGENT:ST-P0-URGENT");
    expect(keys).toContain("SALES_SPIKE:ST-P0-URGENT");
    expect(keys).toContain("DECISION_BLOCKED:ST-P0-PENDING");
    expect(keys).toContain("BROKEN_SIZE:ST-P0-URGENT");
    expect(keys).toContain("SALES_DROP:ST-OVERSTOCK");
    expect(keys).toContain("HIGH_RETURN:ST-P0-URGENT");
    expect(keys).toContain("OVERSTOCK:ST-OVERSTOCK");

    // 已下单在途款不再报断货/断码告警
    expect(keys).not.toContain("STOCKOUT_URGENT:ST-ORDERED");
    expect(keys).not.toContain("BROKEN_SIZE:ST-ORDERED");
    // 已确认停售款不报滞销、骤降和高退货
    expect(keys.some((k) => k.endsWith(":ST-STOPPED"))).toBe(false);
    // 严重度按 P0 -> P1 -> P2 排序
    expect(alerts[0].severity).toBe("P0");
  });

  it("企微、钉钉、飞书与自定义 Webhook 报文格式正确", () => {
    const sample = {
      mode: "p0_instant" as const,
      appOrigin: "https://vip-web-production.up.railway.app/",
      reportDate: "2026-12-15",
      yesterdaySalesTotal: 320,
      last7DaysAvgTotal: 250,
      p0Count: 2,
      p1Count: 1,
      p2Count: 0,
      actionableStyleCount: 3,
      actionableTotalQty: 420,
      pendingDecisionCount: 1,
      topAlerts: [
        {
          severity: "P0" as const,
          styleNo: "XFA32102",
          title: "XFA32102 紧急断货待补",
          summary: "最短可售 4 天",
        },
      ],
    };

    const wecom = formatMonitoringWebhookPayload("wecom", sample) as any;
    expect(wecom.msgtype).toBe("markdown");
    expect(wecom.markdown.content).toContain("XFA32102");
    expect(wecom.markdown.content).toContain(
      "https://vip-web-production.up.railway.app/operations/vip/inventory",
    );

    const dingtalk = formatMonitoringWebhookPayload("dingtalk", sample) as any;
    expect(dingtalk.msgtype).toBe("markdown");
    expect(dingtalk.markdown.title).toContain("P0");

    const feishu = formatMonitoringWebhookPayload("feishu", sample) as any;
    expect(feishu.msg_type).toBe("interactive");
    expect(feishu.card.header.template).toBe("red");

    const custom = formatMonitoringWebhookPayload("custom", sample) as any;
    expect(custom.event).toBe("vip_monitoring.p0_instant");
    expect(custom.links.decisions).toContain("/operations/vip/operating-decisions");
  });

  it("补货确认单输入校验：下单数量须>0，暂缓须填原因", () => {
    expect(
      replenishmentOrderCreateSchema.safeParse({
        styleNo: "XFA32102",
        actionType: "ORDERED",
        totalQty: 0,
      }).success,
    ).toBe(false);
    expect(
      replenishmentOrderCreateSchema.safeParse({
        styleNo: "XFA32102",
        actionType: "DEFERRED",
        note: "   ",
      }).success,
    ).toBe(false);
    expect(
      replenishmentOrderCreateSchema.safeParse({
        styleNo: "XFA32102",
        actionType: "ORDERED",
        totalQty: 120,
        expectedArrivalDate: "2027-01-05",
      }).success,
    ).toBe(true);
  });
});
