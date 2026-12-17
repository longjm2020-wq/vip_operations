import { expect, test, type Page } from "@playwright/test";
import ExcelJS from "exceljs";
import {
  emptyOperatingFeedback,
  evaluateOperatingDecision,
} from "../../packages/contracts/src/product-operating-decisions.js";
import { shiftCompassDate } from "../../packages/contracts/src/compass-analytics.js";

const sampleBlackSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="80" height="100" viewBox="0 0 80 100"><rect width="80" height="100" fill="#e8edf5"/><path d="M24 22 L32 16 L48 16 L56 22 L66 34 L58 44 L52 38 L52 84 L28 84 L28 38 L22 44 L14 34 Z" fill="#1e293b"/></svg>`;
const samplePinkSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="80" height="100" viewBox="0 0 80 100"><rect width="80" height="100" fill="#fdf2f8"/><path d="M24 22 L32 16 L48 16 L56 22 L66 34 L58 44 L52 38 L52 84 L28 84 L28 38 L22 44 L14 34 Z" fill="#ec4899"/></svg>`;
const sampleBlackImg = "/api/v1/inventory/images/11111111-1111-4111-8111-111111111111";
const samplePinkImg = "/api/v1/inventory/images/22222222-2222-4222-8222-222222222222";

async function setupHubFixture(
  page: Page,
  options?: { themeMode?: "light" | "dark" },
) {
  const themeMode = options?.themeMode ?? "light";
  const requests = {
    summaryGates: [] as string[],
    alertActions: [] as { id: string; body: Record<string, unknown> }[],
    ordersCreated: [] as Record<string, unknown>[],
    settingsSaved: [] as Record<string, unknown>[],
    webhookTests: [] as Record<string, unknown>[],
    decisionSaved: [] as Record<string, unknown>[],
  };

  let alerts = [
    {
      id: "1001",
      alertKey: "STOCKOUT_URGENT:XFA32102",
      severity: "P0",
      alertType: "STOCKOUT_URGENT",
      styleNo: "XFA32102",
      title: "XFA32102 紧急断货待补（建议净补 180 件）",
      summary: "允许补货 · 1 个色码紧急，最短可售 4 天，在仓 18 件",
      metrics: { netSuggestedQty: 180 },
      status: "OPEN",
      snoozedUntil: null,
      actionNote: "",
      resolvedReason: "",
      firstTriggeredAt: "2026-12-16T01:00:00Z",
      lastTriggeredAt: "2026-12-16T02:00:00Z",
      handledByName: null,
      handledAt: null,
    },
    {
      id: "1002",
      alertKey: "DECISION_BLOCKED:XFW45201",
      severity: "P0",
      alertType: "DECISION_BLOCKED",
      styleNo: "XFW45201",
      title: "XFW45201 缺货但补货资格「待确认」（缺口 90 件）",
      summary: "1 个色码紧急、最短可售 6 天，请采购端尽快确认是否允许补货",
      metrics: { netSuggestedQty: 90 },
      status: "OPEN",
      snoozedUntil: null,
      actionNote: "",
      resolvedReason: "",
      firstTriggeredAt: "2026-12-16T01:00:00Z",
      lastTriggeredAt: "2026-12-16T02:00:00Z",
      handledByName: null,
      handledAt: null,
    },
    {
      id: "1003",
      alertKey: "BROKEN_SIZE:XFA32102",
      severity: "P1",
      alertType: "BROKEN_SIZE",
      styleNo: "XFA32102",
      title: "XFA32102 热销断码（1 个色码售罄）",
      summary: "整款日销 6.2 件，黑色 L 码库存为 0",
      metrics: { brokenSizeCount: 1 },
      status: "OPEN",
      snoozedUntil: null,
      actionNote: "",
      resolvedReason: "",
      firstTriggeredAt: "2026-12-16T01:00:00Z",
      lastTriggeredAt: "2026-12-16T02:00:00Z",
      handledByName: null,
      handledAt: null,
    },
  ];

  const orderedStyles = new Set<string>();
  let settingsVersion = 1;
  let webhookChannels: Record<string, unknown>[] = [];
  let decisionFeedback = {
    ...emptyOperatingFeedback(),
    supply: "allow" as const,
    supplyReasons: ["stock" as const],
  };

  const source = {
    id: "1",
    startDate: "2026-11-16",
    endDate: "2026-12-15",
    importedAt: "2026-12-16T00:00:00Z",
  };
  const decisionDays = Array.from({ length: 30 }, (_, i) => ({
    date: shiftCompassDate(source.startDate, i),
    entityKey: "XFA32102",
    saleAge: 60,
    firstListedAt: null,
    metrics: {
      salesQty: 6,
      returnsQty: 2,
      onSaleStock: 18,
      saleableStock: 18,
      exposure: 1200,
      detailViews: 150,
      cartUsers: 18,
    },
  }));

  const buildPlans = () => {
    const isOrdered = orderedStyles.has("XFA32102");
    return [
      {
        styleNo: "XFA32102",
        supplierStyleCode: "SUP-32102",
        mainImageUrl: sampleBlackImg,
        gate: isOrdered ? "ORDERED" : "ALLOWED",
        gateReason: isOrdered
          ? "已确认补货 180 件在途，已覆盖当前缺口"
          : "允许补货 · 1 个色码紧急断货",
        decision: {
          rowId: "1",
          phase: "常测",
          replenishment: "允许补货",
          sales: "继续销售",
          tags: [],
        },
        totalAvailableQty: 18,
        minCoverageDays: 4,
        dailySalesTotal: 6.2,
        urgentSkuCount: 1,
        reorderSkuCount: 0,
        brokenSizeCount: 1,
        rawSuggestedQty: 180,
        confirmedOrderedQty: isOrdered ? 180 : 0,
        netSuggestedQty: isOrdered ? 0 : 180,
        moqMet: isOrdered ? true : false,
        moqShortfall: isOrdered ? 0 : 20,
        activeOrder: isOrdered
          ? {
              id: "ord-1",
              styleNo: "XFA32102",
              actionType: "ORDERED",
              status: "ACTIVE",
              totalQty: 180,
              skuItems: [],
              expectedArrivalDate: "2027-01-05",
              deferUntil: null,
              note: "加急首单",
              createdByName: "运营总监",
              createdAt: "2026-12-16T03:00:00Z",
            }
          : null,
        // 故意按非升序返回，验证前端展示严格按商品编码升序排列（001003 -> 001004 -> 029005）
        skus: [
          {
            skuId: "101",
            skuCode: "XFA32102029005",
            barcode: "XFA32102029005",
            articleNo: "XFA32102029",
            supplierStyleCode: "SUP-32102",
            styleNo: "XFA32102",
            colorName: "粉色",
            sizeName: "XL",
            mainImageUrl: samplePinkImg,
            availableQty: 18,
            inTransitQty: 0,
            dailySales: 4.5,
            periodSalesQty: 135,
            coverageDays: 4,
            replenishmentQty: 120,
            replenishmentStatus: "URGENT",
            barcodeListingState: "LISTED",
            confirmedOrderedQty: isOrdered ? 120 : 0,
            brokenSizeEstimated: false,
            netSuggestedQty: isOrdered ? 0 : 120,
            estimateNote: null,
          },
          {
            skuId: "102",
            skuCode: "XFA32102001004",
            barcode: "XFA32102001004",
            articleNo: "XFA32102001",
            supplierStyleCode: "SUP-32102",
            styleNo: "XFA32102",
            colorName: "黑色",
            sizeName: "L",
            mainImageUrl: sampleBlackImg,
            availableQty: 0,
            inTransitQty: 0,
            dailySales: 0,
            periodSalesQty: 0,
            coverageDays: 0,
            replenishmentQty: 0,
            replenishmentStatus: "MISSING",
            barcodeListingState: "LISTED",
            confirmedOrderedQty: isOrdered ? 60 : 0,
            brokenSizeEstimated: true,
            netSuggestedQty: isOrdered ? 0 : 60,
            estimateNote: "断码估算：同款在售均日销 4.50 件，按 60% 尺码配比推算",
          },
          {
            skuId: "103",
            skuCode: "XFA32102001003",
            barcode: "XFA32102001003",
            articleNo: "XFA32102001",
            supplierStyleCode: "SUP-32102",
            styleNo: "XFA32102",
            colorName: "黑色",
            sizeName: "M",
            mainImageUrl: sampleBlackImg,
            availableQty: 5,
            inTransitQty: 0,
            dailySales: 0.2,
            periodSalesQty: 6,
            coverageDays: 25,
            replenishmentQty: 0,
            replenishmentStatus: "OK",
            barcodeListingState: "LISTED",
            confirmedOrderedQty: 0,
            brokenSizeEstimated: false,
            netSuggestedQty: 0,
            estimateNote: null,
          },
        ],
      },
      {
        styleNo: "XFW45201",
        mainImageUrl: null,
        gate: "PENDING_DECISION",
        gateReason: "库存已触发补货需求（建议 90 件），但经营决策补货资格仍为「待确认」",
        decision: {
          rowId: "2",
          phase: "首测",
          replenishment: "待确认",
          sales: "继续销售",
          tags: ["潜力款"],
        },
        totalAvailableQty: 12,
        minCoverageDays: 6,
        dailySalesTotal: 2,
        urgentSkuCount: 1,
        reorderSkuCount: 0,
        brokenSizeCount: 0,
        rawSuggestedQty: 90,
        confirmedOrderedQty: 0,
        netSuggestedQty: 90,
        moqMet: true,
        moqShortfall: 0,
        activeOrder: null,
        skus: [
          {
            skuId: "201",
            skuCode: "XFW45201-WHT-M",
            barcode: "BC-201",
            styleNo: "XFW45201",
            colorName: "白色",
            sizeName: "M",
            availableQty: 12,
            inTransitQty: 0,
            dailySales: 2,
            periodSalesQty: 60,
            coverageDays: 6,
            replenishmentQty: 90,
            replenishmentStatus: "URGENT",
            barcodeListingState: "LISTED",
            confirmedOrderedQty: 0,
            brokenSizeEstimated: false,
            netSuggestedQty: 90,
            estimateNote: null,
          },
        ],
      },
    ];
  };

  await page.route("**/api/v1/**", async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const path = url.pathname;

    if (path.includes("/inventory/images/")) {
      return route.fulfill({
        contentType: "image/svg+xml",
        body: path.includes("22222222") ? samplePinkSvg : sampleBlackSvg,
      });
    }

    if (path.endsWith("/auth/me")) {
      return route.fulfill({
        json: {
          data: {
            id: "hub-tester",
            username: "hub",
            displayName: "运营总监",
            csrfToken: "csrf-hub",
            roleCodes: ["SUPER_ADMIN"],
            permissions: [
              "inventory.read",
              "inventory.adjust",
              "analytics.read",
              "analytics.manage",
              "product.read",
              "product.update",
              "selection.read",
              "vip.settings",
              "project.read",
            ],
          },
        },
      });
    }

    if (path.endsWith("/my-workspace/appearance")) {
      return route.fulfill({
        json: {
          data: {
            mode: themeMode,
            background: themeMode === "dark" ? "waves" : "none",
            version: 1,
          },
        },
      });
    }

    if (path.endsWith("/projects/notifications")) {
      return route.fulfill({ json: { data: [] } });
    }
    if (path.endsWith("/assistant/capabilities")) {
      return route.fulfill({
        json: {
          data: {
            defaultModel: "test",
            models: [{ id: "test", name: "测试模型" }],
            imageModels: [],
          },
        },
      });
    }
    if (path.endsWith("/assistant")) {
      return route.fulfill({
        json: {
          data: {
            ready: false,
            version: 0,
            messages: [],
            state: "IDLE",
            error: "",
          },
        },
      });
    }
    if (path.endsWith("/assistant/desktop")) {
      return route.fulfill({ json: { data: { devices: [], tasks: [] } } });
    }
    if (path.endsWith("/assistant/browser")) {
      return route.fulfill({
        json: { data: { sessions: [], tasks: [], ready: false } },
      });
    }
    if (path.endsWith("/activity")) {
      return route.fulfill({
        json: { data: { items: [], serverTime: new Date().toISOString() } },
      });
    }

    if (path.endsWith("/vip-hub/monitoring/overview")) {
      const plans = buildPlans();
      const openAlerts = alerts.filter((a) => a.status === "OPEN");
      const activeAlerts = alerts.filter(
        (a) => a.status === "OPEN" || a.status === "ACKNOWLEDGED",
      );
      const actionable = plans.filter(
        (p) => p.gate === "ALLOWED" && p.netSuggestedQty > 0,
      );
      return route.fulfill({
        json: {
          data: {
            enabled: true,
            lastScanAt: "2026-12-16T02:00:00Z",
            lastDigestDate: "2026-12-16",
            reportDate: "2026-12-15",
            stockUpdatedAt: "2026-12-16T01:30:00Z",
            canManageSettings: true,
            kpis: {
              yesterdaySalesTotal: 326,
              last7DaysAvgTotal: 250,
              p0OpenCount: openAlerts.filter((a) => a.severity === "P0").length,
              p1OpenCount: openAlerts.filter((a) => a.severity === "P1").length,
              p2OpenCount: openAlerts.filter((a) => a.severity === "P2").length,
              openTotal: openAlerts.length,
              activeTotal: activeAlerts.length,
              actionableStyleCount: actionable.length,
              actionableTotalQty: actionable.reduce(
                (sum, p) => sum + p.netSuggestedQty,
                0,
              ),
              pendingDecisionCount: plans.filter(
                (p) => p.gate === "PENDING_DECISION",
              ).length,
              orderedInTransitCount: plans.filter((p) => p.gate === "ORDERED")
                .length,
            },
            alerts,
          },
        },
      });
    }

    if (path.endsWith("/vip-hub/monitoring/scan")) {
      return route.fulfill({
        json: {
          data: {
            p0Count: alerts.filter((a) => a.severity === "P0" && a.status === "OPEN")
              .length,
            actionableStyleCount: orderedStyles.has("XFA32102") ? 0 : 1,
            actionableTotalQty: orderedStyles.has("XFA32102") ? 0 : 180,
          },
        },
      });
    }

    const actionMatch = path.match(/\/vip-hub\/monitoring\/alerts\/([^/]+)\/action$/);
    if (actionMatch) {
      const id = actionMatch[1];
      const body = req.postDataJSON();
      requests.alertActions.push({ id, body });
      alerts = alerts.map((a) =>
        a.id === id
          ? {
              ...a,
              status:
                body.action === "resolve"
                  ? "RESOLVED"
                  : body.action === "snooze"
                    ? "SNOOZED"
                    : body.action === "acknowledge"
                      ? "ACKNOWLEDGED"
                      : "OPEN",
            }
          : a,
      );
      return route.fulfill({ json: { data: alerts.find((a) => a.id === id) } });
    }

    if (path.endsWith("/vip-hub/monitoring/settings")) {
      if (req.method() === "POST") {
        const body = req.postDataJSON();
        requests.settingsSaved.push(body);
        settingsVersion += 1;
        webhookChannels = body.webhookChannels || [];
      }
      return route.fulfill({
        json: {
          data: {
            enabled: true,
            version: settingsVersion,
            encryptionReady: true,
            canEdit: true,
            lastScanAt: "2026-12-16T02:00:00Z",
            lastDigestDate: "2026-12-16",
            config: {
              spikeMultiplier: 2,
              spikeMinSales: 5,
              spikeMaxCoverageDays: 15,
              urgentCoverageDays: 15,
              dropRatio: 0.45,
              dropMinBaseline: 2,
              zeroSalesDays: 3,
              returnRateThreshold: 0.8,
              overstockDays: 90,
              dailyDigestHour: 9,
              dailyDigestMinute: 30,
              p0CooldownHours: 12,
            },
            webhookChannels,
          },
        },
      });
    }

    if (path.endsWith("/vip-hub/monitoring/test-webhook")) {
      const body = req.postDataJSON();
      requests.webhookTests.push(body);
      return route.fulfill({ json: { data: { ok: true } } });
    }

    if (path.endsWith("/vip-hub/replenishment/plan")) {
      const plans = buildPlans();
      return route.fulfill({
        json: {
          data: {
            reportEndDate: "2026-12-15",
            stockUpdatedAt: "2026-12-16T01:30:00Z",
            canManage: true,
            policy: {
              purchaseLeadDays: 20,
              reviewDays: 5,
              safetyDays: 5,
              minOrderQty: 200,
              packSize: 10,
            },
            counts: {
              actionable: plans.filter(
                (p) => p.gate === "ALLOWED" && p.netSuggestedQty > 0,
              ).length,
              actionableQty: plans
                .filter((p) => p.gate === "ALLOWED" && p.netSuggestedQty > 0)
                .reduce((s, p) => s + p.netSuggestedQty, 0),
              pendingDecision: plans.filter((p) => p.gate === "PENDING_DECISION")
                .length,
              ordered: plans.filter((p) => p.gate === "ORDERED").length,
              deferred: 0,
              blocked: 0,
              brokenSizeStyles: 1,
            },
            plans,
          },
        },
      });
    }

    if (path.endsWith("/vip-hub/replenishment/orders")) {
      const body = req.postDataJSON();
      requests.ordersCreated.push(body);
      if (body.actionType === "ORDERED") {
        orderedStyles.add(String(body.styleNo).toUpperCase());
        alerts = alerts.map((a) =>
          a.styleNo === body.styleNo &&
          (a.alertType === "STOCKOUT_URGENT" || a.alertType === "BROKEN_SIZE")
            ? { ...a, status: "RESOLVED" }
            : a,
        );
      }
      return route.fulfill({ json: { data: { id: "ord-1", ...body } } });
    }

    if (path.endsWith("/vip-hub/style-360")) {
      const styleNo = url.searchParams.get("styleNo") || "XFA32102";
      const plan =
        buildPlans().find((p) => p.styleNo === styleNo) || buildPlans()[0];
      return route.fulfill({
        json: {
          data: {
            styleNo,
            mainImageUrl: plan.mainImageUrl ?? sampleBlackImg,
            permissions: {
              inventory: true,
              analytics: true,
              product: true,
              canEditDecision: true,
              canManageReplenishment: true,
            },
            archiveTableId: "3",
            compass: {
              latestDate: "2026-12-15",
              snapshot: {
                styleNo,
                latestDate: "2026-12-15",
                yesterdaySales: 14,
                last3DaysAvg: 10.5,
                last7DaysAvg: 6.2,
                prev7DaysAvg: 5.5,
                consecutiveZeroSalesInStockDays: 0,
                periodReturnRate: 0.34,
                periodSalesQty: 186,
              },
              series: Array.from({ length: 14 }, (_, idx) => ({
                date: shiftCompassDate("2026-12-02", idx),
                salesQty: 5 + (idx % 5) * 2,
                returnsQty: 2,
                saleableStock: Math.max(4, 48 - idx * 3),
              })),
            },
            decision: {
              rowId: "1",
              rowVersion: 0,
              version: 0,
              phase: "常测",
              replenishment:
                decisionFeedback.supply === "allow"
                  ? "允许补货"
                  : decisionFeedback.supply === "deny"
                    ? "不允许补货"
                    : "待确认",
              sales: "继续销售",
              tags: decisionFeedback.backlog ? ["压仓库存"] : [],
              reasons: ["生产采购端已确认：供应商有现货"],
              feedback: decisionFeedback,
              updatedAt: "2026-12-16T01:00:00Z",
              updatedBy: "运营总监",
              needsReconfirmation: false,
            },
            inventory: {
              stockSource: "jushuitan",
              stockUpdatedAt: "2026-12-16T01:30:00Z",
              reportEndDate: "2026-12-15",
              policy: { purchaseLeadDays: 20 },
              plan,
              orders: plan.activeOrder ? [plan.activeOrder] : [],
            },
            alerts: alerts.filter(
              (a) => a.styleNo === styleNo && a.status !== "RESOLVED",
            ),
          },
        },
      });
    }

    if (path.endsWith("/vip-hub/style-metrics")) {
      const plans = buildPlans();
      const items: Record<string, unknown> = {};
      for (const p of plans) {
        const active = alerts.filter(
          (a) => a.styleNo === p.styleNo && a.status === "OPEN",
        );
        items[p.styleNo] = {
          styleNo: p.styleNo,
          totalAvailableQty: p.totalAvailableQty,
          minCoverageDays: p.minCoverageDays,
          dailySalesTotal: p.dailySalesTotal,
          urgentSkuCount: p.urgentSkuCount,
          brokenSizeCount: p.brokenSizeCount,
          netSuggestedQty: p.netSuggestedQty,
          confirmedOrderedQty: p.confirmedOrderedQty,
          gate: p.gate,
          decision: p.decision,
          topAlert: active[0]
            ? {
                severity: active[0].severity,
                alertType: active[0].alertType,
                title: active[0].title,
              }
            : null,
          alertCount: active.length,
        };
      }
      return route.fulfill({ json: { data: { items } } });
    }

    if (path.endsWith("/inventory/summary")) {
      const gate = url.searchParams.get("decisionGate") || "all";
      requests.summaryGates.push(gate);
      return route.fulfill({
        json: {
          data: [
            {
              id: "sku:101",
              skuId: "101",
              styleNo: "XFA32102",
              articleNo: "ART-101",
              skuCode: "XFA32102-BLK-M",
              barcode: "BC-101",
              mainImageUrl: sampleBlackImg,
              colorName: "黑色",
              sizeName: "M",
              physicalQty: 18,
              inTransitQty: 0,
              transferTransitQty: 0,
              incomingQty: 0,
              reservedQty: 0,
              returnQty: 0,
              barcodeListingState: "LISTED",
              styleListingState: "LISTED",
              operatingDecision: {
                rowId: "1",
                phase: "常测",
                replenishment: "允许补货",
                sales: "继续销售",
                tags: [],
                backlog: false,
              },
              activeReplenishment: orderedStyles.has("XFA32102")
                ? {
                    id: "ord-1",
                    actionType: "ORDERED",
                    totalQty: 180,
                    expectedArrivalDate: "2027-01-05",
                  }
                : null,
            },
            {
              id: "sku:102",
              skuId: "102",
              styleNo: "XFA32102",
              articleNo: "ART-101",
              skuCode: "XFA32102-PNK-XL",
              barcode: "BC-102",
              mainImageUrl: samplePinkImg,
              colorName: "粉色",
              sizeName: "XL",
              physicalQty: 26,
              inTransitQty: 12,
              transferTransitQty: 4,
              incomingQty: 0,
              reservedQty: 2,
              returnQty: 1,
              barcodeListingState: "UNLISTED",
              styleListingState: "PARTIAL",
              operatingDecision: {
                rowId: "1",
                phase: "常测",
                replenishment: "允许补货",
                sales: "继续销售",
                tags: [],
                backlog: false,
              },
              activeReplenishment: null,
            },
          ],
          total: 2,
          totals: { physicalQty: 44, inTransitQty: 12, transferTransitQty: 4 },
          stockSourceInfo: {
            warehouseName: "序缇杭州总仓",
            finishedAt: "2026-12-16T01:30:00Z",
            receivedCount: 2,
            requestedCount: 2,
          },
          calculationFields: [],
          listingCounts: {
            barcode: { total: 6675, other: 0, LISTED: 591, UNLISTED: 5952, UNPUBLISHED: 132 },
            style: { total: 1323, other: 0, LISTED: 76, UNLISTED: 1110, PARTIAL: 113, UNPUBLISHED: 24 },
          },
        },
      });
    }

    if (path.endsWith("/integrations/vip/status")) {
      return route.fulfill({ json: { data: { listing: { jobs: [] } } } });
    }

    if (path.endsWith("/product-archive-table")) {
      return route.fulfill({
        json: {
          data: {
            id: "3",
            initialLayout: "selection",
            fields: [{ key: "xutiStyleNo", label: "序缇款号", width: 160, type: "text" }],
            references: {},
            canEdit: true,
            canManage: true,
          },
        },
      });
    }
    if (path.endsWith("/layout-preferences")) {
      return route.fulfill({
        json: {
          data: {
            preferences: {
              columns: [{ key: "xutiStyleNo", label: "序缇款号", width: 160, type: "text" }],
            },
          },
        },
      });
    }
    if (path.endsWith("/sync")) {
      return route.fulfill({
        json: {
          data: {
            revision: "1",
            index: [{ id: "1", token: "1" }],
            data: [
              {
                id: "1",
                xutiStyleNo: "XFA32102",
                version: 0,
                images: [],
                labelImages: [],
                extraFields: {},
                defaultCellAccess: "edit",
                hiddenCells: [],
                cellAccess: {},
                sortOrder: 1,
                createdAt: "2026-11-01T00:00:00Z",
                updatedAt: "2026-12-16T00:00:00Z",
              },
            ],
          },
        },
      });
    }
    if (path.endsWith("/operating-decisions/query")) {
      return route.fulfill({
        json: {
          data: {
            items: [
              {
                rowId: "1",
                rowVersion: 0,
                styleNo: "XFA32102",
                version: 0,
                canEdit: true,
                feedback: decisionFeedback,
                decision: evaluateOperatingDecision(
                  decisionFeedback,
                  decisionDays,
                  source,
                  "2026-12-16",
                ),
                updatedAt: "2026-12-16T01:00:00Z",
                updatedBy: "运营总监",
                needsReconfirmation: false,
              },
            ],
          },
        },
      });
    }
    if (path.endsWith("/style-selections/1/operating-decision") && req.method() === "POST") {
      const body = req.postDataJSON();
      requests.decisionSaved.push(body);
      decisionFeedback = body.feedback;
      return route.fulfill({ json: { data: { ok: true } } });
    }
    if (path.endsWith("/analytics/compass")) {
      return route.fulfill({
        json: {
          data: {
            startDate: "2026-12-09",
            endDate: "2026-12-15",
            days: 7,
            complete: true,
            stale: false,
            source: { id: "s1", startDate: "2026-11-16", endDate: "2026-12-15" },
            sources: [],
            summary: {
              entities: 1,
              coveredDays: 7,
              salesAmount: 29800,
              netSalesAmount: 19600,
              salesQty: 186,
              netSalesQty: 122,
              returnsQty: 64,
              returnsAmount: 10200,
              returnRate: 0.34,
              saleableStock: 18,
            },
            daily: [],
            top: [],
            total: 1,
            items: [
              {
                code: "XFA32102",
                styleNo: "XFA32102",
                salesAmount: 29800,
                netSalesAmount: 19600,
                salesQty: 186,
                returnsQty: 64,
                returnRate: 0.34,
                returnsAmount: 10200,
                saleableStock: 18,
                lastDate: "2026-12-15",
              },
            ],
          },
        },
      });
    }

    return route.fulfill({ json: { data: [], total: 0 } });
  });

  return { requests };
}

test("库存明细强提醒横幅、预警中心、360°全景快捷拍板与决策门控筛选闭环", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1536, height: 900 });
  const { requests } = await setupHubFixture(page);
  await page.goto("/operations/vip/inventory");

  // 1. 强提醒横幅展示昨日销量环比、P0 红警且存在 P0 时不可收起
  const banner = page.getByRole("region", { name: "每日销量与库存监控提醒" });
  await expect(banner).toBeVisible();
  await expect(banner).toContainText("昨日销量 326 件");
  await expect(banner).toContainText("P0 紧急 2");
  await expect(banner).toContainText(/可立即补货\s*1\s*款\s*（180\s*件）/);
  await expect(banner.getByRole("button", { name: "暂时收起监控提醒条" })).toHaveCount(0);

  // 2. 库存明细出现经营决策互通列，且工具栏仍维持单行紧凑高度
  await expect(page.getByRole("columnheader", { name: "经营决策" })).toBeVisible();
  await expect(page.locator(".inventory-summary-table")).toContainText("允许补货");
  expect(
    await page
      .locator(".inventory-toolbar")
      .evaluate((el) => el.getBoundingClientRect().height),
  ).toBeLessThanOrEqual(44);

  // 3. 点击门控胶囊「可立即补货」透传 decisionGate=actionable
  await page.getByRole("button", { name: "可立即补货", exact: true }).click();
  await expect.poll(() => requests.summaryGates).toContain("actionable");

  // 4. 从横幅打开「消息与经营预警中心」抽屉，点击款号直达 360° 全景抽屉
  await banner.getByRole("button", { name: /预警中心/ }).click();
  const alertDrawer = page.locator(".ant-drawer:visible").filter({
    hasText: "消息与经营预警中心",
  });
  await expect(alertDrawer).toBeVisible();
  await expect(alertDrawer).toContainText("XFA32102 紧急断货待补");

  await page.screenshot({
    path: test.info().outputPath("vip-hub-alerts-center.png"),
  });

  // 标记一条预警已处理
  await alertDrawer
    .locator(".vip-alert-card")
    .filter({ hasText: "XFW45201" })
    .getByRole("button", { name: "已处理" })
    .click();
  await expect
    .poll(() => requests.alertActions.some((a) => a.id === "1002" && a.body.action === "resolve"))
    .toBe(true);

  // 打开同款 360° 全景抽屉并快捷拍板保存经营决策
  await alertDrawer
    .locator(".vip-alert-card")
    .filter({ hasText: "XFA32102 紧急断货待补" })
    .getByRole("button", { name: "全景" })
    .click();
  const styleDrawer = page.locator(".ant-drawer:visible").filter({
    hasText: "同款 360° 全景",
  });
  await expect(styleDrawer).toBeVisible();
  await expect(styleDrawer).toContainText("近 14 天趋势");
  await expect(styleDrawer).toContainText("断码");
  // 验证 360° 全景抽屉头部款号与分色码 SKU 均支持悬浮复制且按商品编码升序排列
  await expect(
    styleDrawer.getByRole("button", { name: "复制款号 XFA32102", exact: true }).first(),
  ).toBeVisible();
  const drawerSkuOrder = await styleDrawer
    .locator(".ant-table-tbody tr[data-row-key]")
    .evaluateAll((rows) =>
      rows.map((row) =>
        (row.querySelector("td:nth-child(3)")?.textContent || "").trim(),
      ),
    );
  expect(drawerSkuOrder[0]).toContain("XFA32102001003");
  expect(drawerSkuOrder[1]).toContain("XFA32102001004");
  expect(drawerSkuOrder[2]).toContain("XFA32102029005");
  await expect(
    styleDrawer.getByRole("button", { name: "复制商品编码 XFA32102001003", exact: true }),
  ).toBeVisible();
  await expect(styleDrawer.getByRole("link", { name: "经营决策" })).toHaveAttribute(
    "href",
    "/operations/vip/operating-decisions?styleNo=XFA32102",
  );

  // 验证 360° 全景抽屉头部主图可点击放大，按 Esc 只关闭大图保留抽屉
  const heroThumbBtn = styleDrawer.getByRole("button", {
    name: "放大图片 XFA32102",
    exact: true,
  });
  await expect(heroThumbBtn).toBeVisible();
  await heroThumbBtn.click();
  await expect(page.locator(".compass-image-preview")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator(".compass-image-preview")).toHaveCount(0);
  await expect(styleDrawer).toBeVisible();
  await page.mouse.move(10, 10);

  // 验证 360° 趋势图悬停坐标与蓝柱像素级精准对齐（0 错位、浮窗不遮挡当前柱子）
  const targetCol = styleDrawer.locator('.vip-style360-chart-col[data-chart-date="2026-12-06"]');
  await expect(targetCol).toBeVisible();
  const barBox = await targetCol.boundingBox();
  expect(barBox).toBeTruthy();
  const barCenterX = barBox!.x + barBox!.width / 2;
  const barCenterY = barBox!.y + barBox!.height / 2;
  await page.mouse.move(barCenterX, barCenterY);
  const chartTooltip = styleDrawer.locator(".vip-style360-chart-tooltip");
  await expect(chartTooltip).toBeVisible();
  await expect(chartTooltip).toContainText("2026-12-06");
  const guideBox = await styleDrawer.locator(".vip-style360-chart-guide").boundingBox();
  const tipBox = await chartTooltip.boundingBox();
  expect(guideBox).toBeTruthy();
  expect(tipBox).toBeTruthy();
  expect(Math.abs(guideBox!.x + guideBox!.width / 2 - barCenterX)).toBeLessThanOrEqual(2);
  expect(tipBox!.x >= barCenterX + 8 || tipBox!.x + tipBox!.width <= barCenterX - 8).toBe(true);

  await page.screenshot({
    path: test.info().outputPath("vip-hub-style-360.png"),
  });

  await styleDrawer.getByRole("button", { name: "快捷修改补货资格" }).click();
  await styleDrawer.getByRole("checkbox", { name: /标记压仓库存/ }).check();
  await styleDrawer.getByRole("button", { name: "保存并同步补货资格" }).click();
  await expect.poll(() => requests.decisionSaved.length).toBe(1);
});

test("智能补货闭环工作台确认下单消警与企微 Webhook 监控配置", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1536, height: 900 });
  const { requests } = await setupHubFixture(page);
  await page.goto("/operations/vip/inventory");

  const banner = page.getByRole("region", { name: "每日销量与库存监控提醒" });
  await banner.getByRole("button", { name: /智能补货/ }).click();
  const drawer = page.locator(".ant-drawer:visible").filter({
    hasText: "智能补货闭环工作台",
  });
  await expect(drawer).toBeVisible();
  await expect(drawer).toContainText("XFA32102");
  await expect(drawer).toContainText("差MOQ 20");

  // 展开分色码明细矩阵验证断码估算标识、商品编码严格升序与悬浮复制按钮
  await drawer.locator(".ant-table-row-expand-icon").first().click();
  await expect(drawer).toContainText("断码估算");
  const expandedCodes = await drawer
    .locator(".ant-table-expanded-row .ant-table-tbody tr[data-row-key]")
    .evaluateAll((rows) =>
      rows.map((row) =>
        (row.querySelector("td:nth-child(4)")?.textContent || "").trim(),
      ),
    );
  expect(expandedCodes[0]).toContain("XFA32102001003");
  expect(expandedCodes[1]).toContain("XFA32102001004");
  expect(expandedCodes[2]).toContain("XFA32102029005");
  await expect(
    drawer.getByRole("button", { name: "复制款号 XFA32102", exact: true }).first(),
  ).toBeVisible();
  await expect(
    drawer.getByRole("button", { name: "复制商品编码 XFA32102001003", exact: true }),
  ).toBeVisible();
  // 验证展开分色码明细表的列表预览图可点击放大，按 Esc 只关闭大图保留抽屉
  const skuThumbBtn = drawer
    .locator(".ant-table-expanded-row")
    .getByRole("button", { name: /放大图片 XFA32102001003/ });
  await expect(skuThumbBtn).toBeVisible();
  await skuThumbBtn.click();
  await expect(page.locator(".compass-image-preview")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator(".compass-image-preview")).toHaveCount(0);
  await expect(drawer).toBeVisible();
  await page.mouse.move(10, 10);
  await page.waitForTimeout(250);

  await page.screenshot({
    path: test.info().outputPath("vip-hub-smart-replenishment.png"),
  });

  // 校验「导出采购补货单」生成最新 20 列模板，且同款条码升序、含货号与供应商款式编码
  const downloadPromise = page.waitForEvent("download");
  await drawer.getByRole("button", { name: /导出采购补货单/ }).click();
  const download = await downloadPromise;
  const savedPath = await download.path();
  expect(savedPath).toBeTruthy();
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(savedPath!);
  const dataSheet = wb.getWorksheet("数据")!;
  expect(dataSheet).toBeTruthy();
  const headers = (dataSheet.getRow(1).values as unknown[]).slice(1);
  expect(headers).toEqual([
    "图片",
    "款号",
    "货号",
    "条码",
    "供应商款式编码",
    "颜色",
    "尺码",
    "日销参考",
    "在仓库存",
    "可售天数",
    "已确认在途",
    "净建议补货数",
    "款级总建议",
    "补货门控",
    "补货资格",
    "销售状态",
    "补货状态",
    "是否断码估算",
    "MOQ校验",
    "说明",
  ]);
  // 两条需要补货的 SKU 按条码升序：XFA32102001004 -> XFA32102029005
  expect(dataSheet.getRow(2).getCell(3).value).toBe("XFA32102001");
  expect(dataSheet.getRow(2).getCell(4).value).toBe("XFA32102001004");
  expect(dataSheet.getRow(2).getCell(5).value).toBe("SUP-32102");
  expect(dataSheet.getRow(3).getCell(3).value).toBe("XFA32102029");
  expect(dataSheet.getRow(3).getCell(4).value).toBe("XFA32102029005");
  expect(dataSheet.getRow(3).getCell(8).value).toBe(4.5);

  // 确认下单补货，提交并自动转入已安排在途
  await drawer.getByRole("button", { name: "确认补货" }).first().click();
  const modal = page.getByRole("dialog", { name: /确认分色码补货/ });
  await expect(modal).toBeVisible();
  await modal.getByRole("button", { name: /确认下单/ }).click();
  await expect.poll(() => requests.ordersCreated.length).toBe(1);
  expect(requests.ordersCreated[0].styleNo).toBe("XFA32102");

  // 切到「已安排在途」页签可看到 XFA32102
  await drawer.getByRole("tab", { name: /已安排在途/ }).click();
  await expect(drawer).toContainText("XFA32102");

  // 打开监控与 Webhook 强提醒设置弹窗，新增企业微信通道测试并保存
  await drawer.getByRole("button", { name: /监控与推送设置/ }).click();
  const settingsModal = page.getByRole("dialog", {
    name: /每日销量与库存监控/,
  });
  await expect(settingsModal).toBeVisible();
  await settingsModal.getByRole("button", { name: /新增推送通道/ }).click();
  await settingsModal
    .getByPlaceholder(/https:\/\//)
    .fill("https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=demo-test");
  await settingsModal.getByRole("button", { name: "测试", exact: true }).click();
  await expect.poll(() => requests.webhookTests.length).toBe(1);
  await settingsModal.getByRole("button", { name: "保存配置" }).click();
  await expect.poll(() => requests.settingsSaved.length).toBe(1);
});

test("经营决策、经营分析与唯品会工作区首页三方互通渲染正常", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1536, height: 900 });
  await setupHubFixture(page);

  // 1. 经营决策支持 ?styleNo= 直达并展示库存与补货列，款号列支持悬浮复制且不误开抽屉
  await page.goto("/operations/vip/operating-decisions?styleNo=XFA32102");
  await expect(
    page.getByRole("region", { name: "每日销量与库存监控提醒" }),
  ).toBeVisible();
  await expect(page.getByRole("columnheader", { name: "库存与补货" })).toBeVisible();
  await expect(page.locator(".product-decision-grid")).toContainText("在仓 18");
  await expect(page.locator(".product-decision-grid")).toContainText("净补 180");
  await expect(
    page
      .locator(".product-decision-grid")
      .getByRole("button", { name: "复制款号 XFA32102", exact: true }),
  ).toBeVisible();

  // 2. 经营分析展示监控横幅与「库存与决策」互通列
  await page.goto("/analytics/compass");
  await expect(
    page.getByRole("region", { name: "每日销量与库存监控提醒" }),
  ).toBeVisible();
  await expect(page.getByRole("columnheader", { name: "库存与决策" })).toBeVisible();
  await expect(page.locator(".compass-detail-table")).toContainText("总仓 18");

  // 3. 唯品会工作区首页展示每日监控横幅
  await page.goto("/operations?platform=vip");
  await expect(
    page.getByRole("region", { name: "每日销量与库存监控提醒" }),
  ).toBeVisible();
  await page.screenshot({
    path: test.info().outputPath("vip-hub-workspace-home.png"),
  });
});

test("暗色模式库存明细横向滚动时固定列保持 100% 实色不透底且界面布局紧凑协调", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1536, height: 900 });
  // 预设固定列「图片 / 款号 / 颜色 / 尺码」（与复选框列共 5 个左固定列）复现横向滚动场景
  await page.addInitScript(() => {
    window.localStorage.setItem(
      "inventory-fixed-columns-v1:hub-tester:sku",
      JSON.stringify(["mainImageUrl", "styleNo", "colorName", "sizeName"]),
    );
  });
  await setupHubFixture(page, { themeMode: "dark" });
  await page.goto("/operations/vip/inventory");

  const tableRoot = page.locator(".inventory-summary-table");
  await expect(tableRoot).toContainText("XFA32102");
  await expect(page.locator(".inventory-status-meter")).toHaveCount(2);
  await expect(page.locator(".inventory-footer-bar")).toContainText("序缇杭州总仓");
  // 验证顶部两张状态卡片保持单行齐平、无多余折行
  const cardHeights = await page
    .locator(".inventory-status-card")
    .evaluateAll((els) => els.map((el) => Math.round(el.getBoundingClientRect().height)));
  expect(cardHeights[0]).toBeLessThanOrEqual(54);
  expect(cardHeights[1]).toBeLessThanOrEqual(54);
  expect(cardHeights[0]).toBe(cardHeights[1]);

  // 横向向右滚动表格，让右侧普通列滑到左侧固定列下方
  const scroller = tableRoot.locator(".ant-table-body").first();
  await expect(scroller).toBeVisible();
  await scroller.evaluate((el) => {
    el.scrollLeft = 420;
  });
  await page.waitForTimeout(150);

  // 断言所有表头、总计行、数据行固定列背景色均为 100% 不透明实色，且表头固定列层级压过普通表头
  const opacityReport = await tableRoot.evaluate((root) => {
    const isOpaque = (color: string) => {
      const rgba = color.match(/^rgba\(\s*[\d.]+\s*,\s*[\d.]+\s*,\s*[\d.]+\s*,\s*([\d.]+)\s*\)$/);
      if (rgba) return Number(rgba[1]) >= 0.999;
      return /^rgb\(/.test(color);
    };
    const fixedCells = Array.from(
      root.querySelectorAll<HTMLElement>(
        ".ant-table-cell-fix, .ant-table-cell-fix-left, .ant-table-cell-fix-start",
      ),
    );
    const nonOpaque = fixedCells
      .map((el) => ({
        tag: el.tagName,
        cls: el.className,
        bg: getComputedStyle(el).backgroundColor,
        z: getComputedStyle(el).zIndex,
      }))
      .filter((item) => !isOpaque(item.bg));

    const headerFixed = Array.from(
      root.querySelectorAll<HTMLElement>(
        ".ant-table-thead th.ant-table-cell-fix, .ant-table-thead th.ant-table-cell-fix-start",
      ),
    );
    const headerNormal = Array.from(
      root.querySelectorAll<HTMLElement>(
        ".ant-table-thead th:not(.ant-table-cell-fix):not(.ant-table-cell-fix-start)",
      ),
    );
    const minFixedZ = Math.min(
      ...headerFixed.map((el) => Number(getComputedStyle(el).zIndex) || 0),
    );
    const maxNormalZ = Math.max(
      ...headerNormal.map((el) => Number(getComputedStyle(el).zIndex) || 0),
    );
    return {
      fixedCount: fixedCells.length,
      nonOpaque,
      minFixedZ,
      maxNormalZ,
    };
  });

  expect(opacityReport.fixedCount).toBeGreaterThan(0);
  expect(opacityReport.nonOpaque).toEqual([]);
  expect(opacityReport.minFixedZ).toBeGreaterThan(opacityReport.maxNormalZ);

  await page.screenshot({
    path: test.info().outputPath("vip-hub-inventory-dark-scrolled.png"),
  });
});
