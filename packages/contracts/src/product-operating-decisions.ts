import { z } from "zod";
import { shiftCompassDate } from "./compass-analytics.js";

export const operatingRuleVersion = "2026-11-17.2";
export const supplyReasonLabels = {
  stock: "供应商有现货",
  fast: "生产周期不超过20天",
  moq: "不满足起订量",
  discontinued: "停产",
  slow: "生产周期超过20天",
  season: "换季倒计时不超过30天",
} as const;
export const clearanceReasonLabels = {
  none: "无停售反馈",
  quality: "品质退供",
  bulk: "大货退供",
  completed: "清仓完结",
} as const;
export const operatingFeedbackSchema = z
  .object({
    supply: z.enum(["pending", "allow", "deny"]).default("pending"),
    supplyReasons: z
      .array(z.enum(["stock", "fast", "moq", "discontinued", "slow", "season"]))
      .max(6)
      .default([]),
    supplyNote: z.string().trim().max(1000).default(""),
    clearance: z.enum(["none", "quality", "bulk", "completed"]).default("none"),
    clearanceNote: z.string().trim().max(1000).default(""),
    backlog: z.boolean().default(false),
    salesConfirmation: z.enum(["auto", "keep", "stop"]).default("auto"),
    confirmationReason: z.string().trim().max(1000).default(""),
  })
  .strict()
  .superRefine((v, ctx) => {
    const allowReasons = new Set(["stock", "fast"]);
    if (v.supply !== "pending" && !v.supplyReasons.length)
      ctx.addIssue({
        code: "custom",
        path: ["supplyReasons"],
        message: "请填写生产采购端判断原因",
      });
    if (
      v.supplyReasons.some(
        (r) =>
          v.supply === "pending" ||
          (v.supply === "allow") !== allowReasons.has(r),
      )
    )
      ctx.addIssue({
        code: "custom",
        path: ["supplyReasons"],
        message: "原因与补货资格不一致",
      });
    if (v.salesConfirmation !== "auto" && !v.confirmationReason)
      ctx.addIssue({
        code: "custom",
        path: ["confirmationReason"],
        message: "人工确认销售状态须填写原因",
      });
    if (v.clearance !== "none" && v.salesConfirmation === "keep")
      ctx.addIssue({
        code: "custom",
        path: ["salesConfirmation"],
        message: "继续销售前请先撤销退供清仓端的停售反馈",
      });
  });
export type OperatingFeedback = z.infer<typeof operatingFeedbackSchema>;
export const emptyOperatingFeedback = (): OperatingFeedback =>
  operatingFeedbackSchema.parse({});
export type OperatingMetric =
  "salesQty" | "returnsQty" | "exposure" | "detailViews" | "cartUsers";
type OperatingStockMetric = "onSaleStock" | "saleableStock";
export type OperatingDay = {
  date: string;
  entityKey: string;
  saleAge: number | null;
  firstListedAt: string | null;
  metrics: Record<OperatingMetric, number | null> &
    Partial<Record<OperatingStockMetric, number | null>>;
};
export type OperatingSource = {
  id: string;
  startDate: string;
  endDate: string;
  importedAt: string | null;
};
type ZeroSalesAvailability = {
  availableDays: number;
  zeroSaleableDays: number;
  zeroOnSaleDays: number;
  unknownDays: number;
};
export type OperatingEvidence = {
  source: OperatingSource | null;
  issue: string | null;
  age: number | null;
  firstListedAt: string | null;
  startDate: string | null;
  endDate: string | null;
  coveredDays: number;
  expectedDays: number;
  salesQty: number | null;
  returnsQty: number | null;
  exposure: number | null;
  detailViews: number | null;
  clickRate: number | null;
  cartRate: number | null;
  returnRate: number | null;
  zeroSalesAvailability?: ZeroSalesAvailability | null;
};
export type OperatingDecision = {
  phase: "待确认" | "首测" | "回测" | "观察期" | "常测";
  replenishment: "允许补货" | "不允许补货" | "待确认";
  sales: "继续销售" | "建议停售" | "已确认停售" | "待确认";
  tags: string[];
  reasons: string[];
  evidence: OperatingEvidence;
  ruleVersion: string;
};
const difference = (a: string, b: string) =>
  Math.round((Date.parse(a) - Date.parse(b)) / 86400000);
const ratio = (a: number | null, b: number | null) =>
  a == null || b == null || b <= 0 ? null : Number((a / b).toPrecision(14));

function summarizeZeroSalesAvailability(
  days: OperatingDay[],
): ZeroSalesAvailability {
  const counts = {
    availableDays: 0,
    zeroSaleableDays: 0,
    zeroOnSaleDays: 0,
    unknownDays: 0,
  };
  const known = (value: number | null | undefined): value is number =>
    value != null && Number.isFinite(value) && value >= 0;
  for (const {
    metrics: { onSaleStock, saleableStock },
  } of days) {
    if (onSaleStock === 0) counts.zeroOnSaleDays++;
    if (saleableStock === 0) counts.zeroSaleableDays++;
    if (!known(onSaleStock) || !known(saleableStock)) counts.unknownDays++;
    else if (onSaleStock > 0 && saleableStock > 0) counts.availableDays++;
  }
  return counts;
}

/** Deterministic, auditable rules. Missing observations never become zero sales. */
export function evaluateOperatingDecision(
  feedback: OperatingFeedback,
  days: OperatingDay[],
  source: OperatingSource | null,
  today: string,
  unavailableReason?: string,
): OperatingDecision {
  const evidence: OperatingEvidence = {
    source,
    issue: unavailableReason || null,
    age: null,
    firstListedAt: null,
    startDate: null,
    endDate: null,
    coveredDays: 0,
    expectedDays: 0,
    salesQty: null,
    returnsQty: null,
    exposure: null,
    detailViews: null,
    clickRate: null,
    cartRate: null,
    returnRate: null,
    zeroSalesAvailability: null,
  };
  const result: OperatingDecision = {
    phase: "待确认",
    replenishment: "待确认",
    sales: "待确认",
    tags: [],
    reasons: [],
    evidence,
    ruleVersion: operatingRuleVersion,
  };
  let salesPermission: "allow" | "deny" | "pending" = "pending";
  const issue = (text: string) => {
    evidence.issue ||= text;
  };
  if (!source) issue("尚无完整的款号罗盘报表");
  else {
    if (difference(today, source.endDate) > 3)
      issue("报表已超过3天，请先更新经营分析数据");
    if (source.endDate >= today) issue("报表截止日应早于今天");
    const latest = days.filter((d) => d.date === source.endDate);
    if (!latest.length)
      issue("报表截止日未匹配到该款，不能用历史记录代替当前状态");
    if (new Set(days.map((d) => d.entityKey)).size > 1)
      issue("同一款号存在多个平台记录，需核对映射");
    const last = latest[0];
    const age =
      last?.saleAge ??
      (last?.firstListedAt
        ? difference(source.endDate, last.firstListedAt.slice(0, 10)) + 1
        : null);
    if (age == null || age < 1 || !Number.isInteger(age)) issue("缺少有效售龄");
    else {
      evidence.age = age;
      // The report's age determines the testing windows, not archive creation time.
      const first = shiftCompassDate(source.endDate, 1 - age);
      evidence.firstListedAt = last?.firstListedAt?.slice(0, 10) || first;
      result.phase =
        age <= 10 ? "首测" : age <= 20 ? "回测" : age <= 30 ? "观察期" : "常测";
      const start =
        age <= 10
          ? first
          : age <= 20
            ? shiftCompassDate(first, 10)
            : age <= 30
              ? shiftCompassDate(first, 20)
              : shiftCompassDate(source.endDate, -29);
      evidence.startDate = start;
      evidence.endDate = source.endDate;
      evidence.expectedDays = difference(source.endDate, start) + 1;
      const window = days.filter(
        (d) => d.date >= start && d.date <= source.endDate,
      );
      evidence.coveredDays = new Set(window.map((d) => d.date)).size;
      if (
        source.startDate > start ||
        evidence.coveredDays !== evidence.expectedDays
      )
        issue("观察窗口数据覆盖不足，缺失日期不补零");
      if (window.length !== evidence.coveredDays)
        issue("同一日期存在重复记录，需核对映射");
      const sum = (key: OperatingMetric) =>
        window.length &&
        window.every(
          (d) =>
            d.metrics[key] != null &&
            Number.isFinite(d.metrics[key]) &&
            d.metrics[key]! >= 0,
        )
          ? window.reduce((total, d) => total + d.metrics[key]!, 0)
          : null;
      evidence.salesQty = sum("salesQty");
      evidence.returnsQty = sum("returnsQty");
      evidence.exposure = sum("exposure");
      evidence.detailViews = sum("detailViews");
      evidence.clickRate = ratio(evidence.detailViews, evidence.exposure);
      evidence.cartRate = ratio(sum("cartUsers"), evidence.detailViews);
      evidence.returnRate = ratio(evidence.returnsQty, evidence.salesQty);
      if (evidence.salesQty == null) issue("观察窗口缺少有效销量");
      if (!evidence.issue) {
        result.sales = "继续销售";
        const sold = evidence.salesQty! > 0;
        const zeroSales = sold ? null : summarizeZeroSalesAvailability(window);
        evidence.zeroSalesAvailability = zeroSales;
        const judgeZeroSales = (
          availability: ZeroSalesAvailability,
          reason: string,
          qualifyingTags: string[],
        ) => {
          if (availability.availableDays === evidence.expectedDays) {
            result.tags.push(...qualifyingTags);
            result.reasons.push(
              `${reason}，罗盘每日快照均显示在售库存和可售库存大于零`,
            );
            salesPermission = "deny";
            result.sales = "建议停售";
          } else {
            result.tags.push("零销量待核实");
            result.reasons.push(`${reason}，请核实观察期是否缺货或未上线`);
            result.sales = "待确认";
          }
        };
        if (sold) {
          salesPermission = "allow";
          result.reasons.push("观察窗口已有销售");
        }
        if (age <= 10) {
          if (evidence.detailViews == null || evidence.cartRate == null) {
            result.tags.push("待观察");
            result.reasons.push("商详或加购样本不足，暂不判首测失败");
          } else if (evidence.detailViews >= 100 && evidence.cartRate >= 0.08) {
            result.tags.push("潜力款", "营销促转化", "待回测");
          } else if (
            age === 10 &&
            evidence.exposure != null &&
            evidence.exposure >= 2000 &&
            evidence.detailViews < 100 &&
            evidence.cartRate < 0.08
          ) {
            if (zeroSales) {
              judgeZeroSales(
                zeroSales,
                "首测满10天且曝光达标，商详和加购均未达标、无销量",
                ["非潜力款", "首测失败"],
              );
            } else {
              result.tags.push("非潜力款");
              result.reasons.push("商详和加购未达标，但已有销量，继续观察");
            }
          } else {
            result.tags.push("待观察");
            result.reasons.push("观察期未满、流量不足或指标仅部分达标");
          }
        } else if (age <= 20) {
          if (zeroSales && age === 20) {
            judgeZeroSales(zeroSales, "第11—20天数据完整且无销量", [
              "回测失败",
            ]);
          } else if (zeroSales) {
            result.tags.push("待观察");
            result.reasons.push("回测尚未满10天");
          }
        } else if (age <= 30) {
          result.tags.push("待观察");
          result.reasons.push("第21—30天为观察期，不自动判停售");
        } else if (age > 30) {
          if (zeroSales) {
            judgeZeroSales(zeroSales, "近30天销量为零", ["在售无销量"]);
          } else if (evidence.returnRate == null) {
            salesPermission = "pending";
            result.tags.push("待补退货数据");
          } else if (evidence.returnRate > 0.8) {
            result.tags.push("高退货率");
            salesPermission = "pending";
            result.sales = "建议停售";
            result.reasons.push(
              "近30天期间退货率超过80%，需人工复核；不等于订单批次退货率",
            );
          }
        }
      }
    }
  }
  if (evidence.issue) {
    result.tags.push("数据待完善");
    result.reasons.push(evidence.issue);
  }
  if (feedback.backlog) result.tags.push("压仓库存");
  // Explicit quality/clearance feedback remains effective even on backlog stock.
  if (feedback.clearance !== "none" || feedback.salesConfirmation === "stop") {
    result.sales = "已确认停售";
    result.replenishment = "不允许补货";
    result.reasons.unshift(
      feedback.clearance !== "none"
        ? "退供清仓端确认停售：" + clearanceReasonLabels[feedback.clearance]
        : "人工确认停售：" + feedback.confirmationReason,
    );
  } else {
    if (feedback.salesConfirmation === "keep") {
      result.sales = "继续销售";
      result.reasons.unshift(
        "人工确认继续销售：" + feedback.confirmationReason,
      );
    } else if (feedback.backlog) {
      result.sales = "继续销售";
      result.reasons.unshift("人工标记压仓库存，继续上线消化");
    }
    const permission =
      feedback.supply === "pending" ? salesPermission : feedback.supply;
    if (permission === "allow") result.replenishment = "允许补货";
    if (permission === "deny") result.replenishment = "不允许补货";
    if (feedback.supply !== "pending") {
      const reasons = feedback.supplyReasons.map(
        (reason) => supplyReasonLabels[reason],
      );
      result.reasons.unshift(
        `生产采购端确认${result.replenishment}：${reasons.join("、")}`,
      );
    } else if (permission !== "pending") {
      result.reasons.push(`按销售数据判断${result.replenishment}`);
    } else if (!evidence.issue) {
      result.reasons.push("销售数据暂无法判断补货资格");
    }
  }
  return result;
}

export type OperatingDecisionItem = {
  rowId: string;
  styleNo: string;
  version: number;
  rowVersion: number;
  canEdit: boolean;
  feedback: OperatingFeedback;
  decision: OperatingDecision;
  updatedAt: string | null;
  updatedBy: string | null;
  needsReconfirmation: boolean;
};
export type OperatingDecisionHistory = {
  id: string;
  styleNo: string;
  createdAt: string;
  actorLabel: string;
  feedback: OperatingFeedback;
  decision: OperatingDecision | null;
};

export type OperatingMetricVerdict = "pass" | "fail" | "pending";
export const operatingMetricVerdictLabels: Record<
  OperatingMetricVerdict,
  string
> = {
  pass: "达标",
  fail: "不达标",
  pending: "等待反馈",
};
export type OperatingEvidenceMetricKey =
  | "coverage"
  | "salesQty"
  | "exposure"
  | "detailViews"
  | "clickRate"
  | "cartRate"
  | "returnsQty"
  | "returnRate";
export type OperatingEvidenceMetricEvaluation = {
  key: OperatingEvidenceMetricKey;
  /** 当前测试阶段该指标是否参与系统自动数据判断 */
  participates: boolean;
  verdict: OperatingMetricVerdict | null;
  thresholdText: string | null;
  note: string | null;
};

/**
 * 与 evaluateOperatingDecision 严格同源的指标级达标评估：
 * 仅对当前测试阶段真正参与自动判断的指标输出「达标 / 不达标 / 等待反馈」状态，
 * 辅助参考指标标记 participates: false，避免误标。
 */
export function evaluateOperatingEvidenceMetrics(
  decision: OperatingDecision,
): Record<OperatingEvidenceMetricKey, OperatingEvidenceMetricEvaluation> {
  const { phase, evidence, tags } = decision;
  const allStockAvailable =
    evidence.expectedDays > 0 &&
    evidence.zeroSalesAvailability?.availableDays === evidence.expectedDays;
  const zeroSalesUnverified = tags.includes("零销量待核实");
  const isFirstPhase = phase === "首测";
  const isRetestPhase = phase === "回测";
  const isObservePhase = phase === "观察期";
  const isRegularPhase = phase === "常测";
  const hasSales = evidence.salesQty != null && evidence.salesQty > 0;
  const exposureReady = evidence.exposure != null && evidence.exposure >= 2000;
  const firstPhaseFull = evidence.age === 10 && exposureReady;

  // 1. 记录覆盖（全阶段参与）
  let coverageVerdict: OperatingMetricVerdict = "pending";
  let coverageNote = "暂无有效观察窗口或缺少完整款号报表";
  if (evidence.source && evidence.expectedDays > 0) {
    if (evidence.coveredDays < evidence.expectedDays) {
      coverageVerdict = "fail";
      coverageNote = "观察窗口数据覆盖不足，缺失日期不补零";
    } else if (evidence.issue && evidence.issue.includes("重复记录")) {
      coverageVerdict = "fail";
      coverageNote = evidence.issue;
    } else {
      coverageVerdict = "pass";
      coverageNote = "观察窗口每日记录完整";
    }
  }

  // 2. 销售量（全阶段参与）
  let salesVerdict: OperatingMetricVerdict = "pending";
  let salesNote = "观察窗口缺少有效销量";
  if (evidence.salesQty != null) {
    if (evidence.salesQty > 0) {
      salesVerdict = "pass";
      salesNote = "观察窗口已有销售，形成销售端允许补货依据";
    } else if (isFirstPhase) {
      if (
        firstPhaseFull &&
        evidence.detailViews != null &&
        evidence.detailViews < 100 &&
        evidence.cartRate != null &&
        evidence.cartRate < 0.08 &&
        allStockAvailable &&
        !zeroSalesUnverified
      ) {
        salesVerdict = "fail";
        salesNote = "首测满10天且全期在售有货无销量";
      } else {
        salesVerdict = "pending";
        salesNote = zeroSalesUnverified
          ? "零销量待核实：请确认观察期是否缺货或未上线"
          : "首测继续观察中";
      }
    } else if (isRetestPhase) {
      if (evidence.age === 20 && allStockAvailable && !zeroSalesUnverified) {
        salesVerdict = "fail";
        salesNote = "第11—20天全期在售有货无销量，回测失败";
      } else {
        salesVerdict = "pending";
        salesNote =
          evidence.age === 20
            ? "零销量待核实：请核实观察期库存或上下架"
            : "回测尚未满10天，继续观察";
      }
    } else if (isObservePhase) {
      salesVerdict = "pending";
      salesNote = "第21—30天为观察期，暂不自动判停售";
    } else if (isRegularPhase) {
      if (allStockAvailable && !zeroSalesUnverified) {
        salesVerdict = "fail";
        salesNote = "近30天全期在售有货但无销量";
      } else {
        salesVerdict = "pending";
        salesNote = "零销量待核实：观察期存在缺货或库存记录缺失";
      }
    } else {
      salesVerdict = "pending";
      salesNote = "等待完整报表与售龄数据";
    }
  }

  // 3. 曝光UV（仅首测参与）
  const exposureEval: OperatingEvidenceMetricEvaluation = isFirstPhase
    ? {
        key: "exposure",
        participates: true,
        thresholdText: "≥ 2,000",
        verdict:
          evidence.exposure == null
            ? "pending"
            : evidence.exposure >= 2000
              ? "pass"
              : "pending",
        note:
          evidence.exposure == null
            ? "缺少曝光样本"
            : evidence.exposure >= 2000
              ? "达到首测有效流量判断门槛"
              : "曝光未满2,000，流量不足继续观察",
      }
    : {
        key: "exposure",
        participates: false,
        verdict: null,
        thresholdText: null,
        note: null,
      };

  // 4. 商详UV（仅首测参与）
  const detailViewsEval: OperatingEvidenceMetricEvaluation = isFirstPhase
    ? {
        key: "detailViews",
        participates: true,
        thresholdText: "≥ 100",
        verdict:
          evidence.detailViews == null
            ? "pending"
            : evidence.detailViews >= 100
              ? "pass"
              : firstPhaseFull
                ? "fail"
                : "pending",
        note:
          evidence.detailViews == null
            ? "商详样本不足，暂不判首测失败"
            : evidence.detailViews >= 100
              ? "达到首测商详潜力门槛"
              : firstPhaseFull
                ? "首测满10天且曝光达标，商详UV低于100"
                : "商详UV暂低于100，未满10天或曝光不足继续观察",
      }
    : {
        key: "detailViews",
        participates: false,
        verdict: null,
        thresholdText: null,
        note: null,
      };

  // 5. 加购率（仅首测参与）
  const cartRateEval: OperatingEvidenceMetricEvaluation = isFirstPhase
    ? {
        key: "cartRate",
        participates: true,
        thresholdText: "≥ 8%",
        verdict:
          evidence.cartRate == null
            ? "pending"
            : evidence.cartRate >= 0.08
              ? "pass"
              : firstPhaseFull
                ? "fail"
                : "pending",
        note:
          evidence.cartRate == null
            ? "加购样本不足，暂不判首测失败"
            : evidence.cartRate >= 0.08
              ? "达到首测加购率潜力门槛"
              : firstPhaseFull
                ? "首测满10天且曝光达标，加购率低于8%"
                : "加购率暂低于8%，未满10天或曝光不足继续观察",
      }
    : {
        key: "cartRate",
        participates: false,
        verdict: null,
        thresholdText: null,
        note: null,
      };

  // 6. 期间退货率（仅常测且有销量时参与）
  const returnRateParticipates = isRegularPhase && hasSales;
  const returnRateEval: OperatingEvidenceMetricEvaluation =
    returnRateParticipates
      ? {
          key: "returnRate",
          participates: true,
          thresholdText: "≤ 80%",
          verdict:
            evidence.returnRate == null
              ? "pending"
              : evidence.returnRate > 0.8
                ? "fail"
                : "pass",
          note:
            evidence.returnRate == null
              ? "待补退货数据，销售端补货资格暂待确认"
              : evidence.returnRate > 0.8
                ? "近30天期间退货率超过80%，需人工复核停售"
                : "近30天期间退货率未超过80%红线",
        }
      : {
          key: "returnRate",
          participates: false,
          verdict: null,
          thresholdText: null,
          note: null,
        };

  return {
    coverage: {
      key: "coverage",
      participates: true,
      verdict: coverageVerdict,
      thresholdText: "窗口全覆盖",
      note: coverageNote,
    },
    salesQty: {
      key: "salesQty",
      participates: true,
      verdict: salesVerdict,
      thresholdText: "销量 > 0",
      note: salesNote,
    },
    exposure: exposureEval,
    detailViews: detailViewsEval,
    clickRate: {
      key: "clickRate",
      participates: false,
      verdict: null,
      thresholdText: isFirstPhase ? "参考 ≥5%" : null,
      note: null,
    },
    cartRate: cartRateEval,
    returnsQty: {
      key: "returnsQty",
      participates: false,
      verdict: null,
      thresholdText: null,
      note: null,
    },
    returnRate: returnRateEval,
  };
}
