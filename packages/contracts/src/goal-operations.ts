import type { GoalRound } from "./assistant-goals.js";

export function operatingPlan(round: number, total: number) {
  const week = Math.ceil(round / 7);
  const start = (week - 1) * 7 + 1;
  const end = Math.min(week * 7, total);
  const final = round === total;
  const review = round % 7 === 0;
  const focus = final
    ? "对照起点验收，汇总有效行动、未解决风险与下期建议"
    : round === 1
      ? "核对数据来源和基线，拆出阶段目标与首周行动"
      : review
        ? "复盘本周变化，保留有效行动，调整下周优先级"
        : round === start
          ? "根据上周复盘，确定本周重点和验收指标"
          : "核对上一轮行动，分析偏差，推进今天最重要的改进";
  return {
    week,
    start,
    end,
    focus,
    report: final ? "期末总结" : review ? "经营周报" : "经营日报",
  };
}

// Count only archived artifacts, never drafts or merely completed steps.
// The price is an average allocation across all accepted outputs in the window.
export function operatingMetrics(history: GoalRound[]) {
  const sum = (get: (r: GoalRound) => number) =>
    history.reduce((total, row) => total + get(row), 0);
  const used = sum((r) => r.used);
  const held = sum((r) => r.held);
  const pending = sum((r) => r.pending);
  const accepted = sum((r) => r.accepted ?? 0);
  const rejected = sum((r) => r.rejected ?? 0);
  const timed = history.filter(
    (r) => r.status === "DONE" && r.deliveryMinutes != null,
  );
  return {
    used,
    held,
    pending,
    accepted,
    rejected,
    perDelivery: !pending && accepted ? used / accepted : null,
    minutes: timed.length
      ? timed.reduce((n, r) => n + r.deliveryMinutes!, 0) / timed.length
      : null,
  };
}

export function operatingAdvice(history: GoalRound[]) {
  if (!history.length) return "先确认数据日期、统计范围和可量化的经营目标。";
  const { pending, rejected, used, held } = operatingMetrics(history);
  const advice: string[] = [];
  if (rejected) advice.push("先核对上次未通过的原因，按验收标准自查后再提交。");
  if (pending) advice.push("部分费用待核算，保留预留金额，不重复提交。");
  const allowance = history.reduce((n, r) => n + r.allowance, 0);
  if (allowance > 0 && used + held >= allowance * 0.8)
    advice.push("已用及预留接近本期额度，优先复用已验收成果，保留质检。");
  return advice.join("") || "比较本期与上期证据，延续有效行动，调整无效行动。";
}
