import { db, rows } from "../../../../../packages/database/src/index.js";
import {
  shanghaiDate,
  shiftCompassDate,
} from "../../../../../packages/contracts/src/compass-analytics.js";
import {
  operatingPlan,
  operatingAdvice,
  operatingMetrics,
} from "../../../../../packages/contracts/src/goal-operations.js";
import type {
  GoalConfig,
  GoalRound,
} from "../../../../../packages/contracts/src/assistant-goals.js";
import { fail, requirePermission, type Context } from "../../core.js";

// Send dated, aggregated measures only. Never forward dashboard detail rows,
// brand names, import metadata or any free-form text to the goal worker.
export function compassBrief(
  daily: Record<string, unknown>[],
  end: string,
  weekly: boolean,
) {
  const values = new Map(daily.map((row) => [row.date, row]));
  const metric = (key: string, offset: number, days: number) => {
    let amount = 0;
    for (let i = offset; i < offset + days; i++) {
      const raw = values.get(shiftCompassDate(end, -i))?.[key];
      const value =
        typeof raw === "string" && /^-?\d+(\.\d+)?$/.test(raw)
          ? Number(raw)
          : raw;
      if (typeof value !== "number" || !Number.isFinite(value)) return null;
      amount += value;
    }
    return Math.round(amount * 100) / 100;
  };
  if (metric("salesAmount", 0, 1) === null)
    fail(
      "GOAL_REPORT_MISSING",
      "昨日款号销售额缺失，请更新经营罗盘报表后重新派单。",
    );
  const range = (offset: number, days: number) => {
    const from = shiftCompassDate(end, 1 - offset - days);
    const to = shiftCompassDate(end, -offset);
    return [
      from === to ? to : from + " 至 " + to,
      ...["salesAmount", "netSalesAmount", "salesQty", "returnsQty"].map(
        (k) => metric(k, offset, days) ?? "缺失",
      ),
    ].join(" / ");
  };
  const days = weekly ? 7 : 1;
  const current = metric("salesAmount", 0, days),
    previous = metric("salesAmount", days, days);
  const action =
    current === null || previous === null
      ? "对比期数据有缺口，不推断涨跌，列出待补数据。"
      : current < previous
        ? "销售额较上期下降，优先排查下滑原因并提出低成本验证行动。"
        : current > previous
          ? "销售额较上期增加，结合净额与退货检验增长质量，不推断因果。"
          : "销售额持平，核对净额、销量及退货变化。";
  return [
    "已导入经营罗盘，款号维度整体汇总，北京时间。日期 / 销售额（元） / 净销售额（元） / 销售量 / 退货量。",
    range(0, 1),
    range(1, 1),
    ...(weekly ? [range(0, 7), range(7, 7)] : []),
    action,
  ].join("\n");
}

export async function operationInstructions(
  c: Context,
  config: GoalConfig,
  round: number,
) {
  const plan = operatingPlan(round, config.rounds);
  const recap = round % 7 === 0 || round === config.rounds;
  const history =
    round === 1
      ? []
      : ((await rows(
          db,
          `SELECT a.used::float8 AS used,a.held::float8 AS held,a.pending,a.allowance::float8 AS allowance,
     count(*) FILTER (WHERE t.status='ACCEPTED')::int AS accepted,
     count(*) FILTER (WHERE t.status='REJECTED')::int AS rejected
     FROM public.personal_assistant_goal_rounds a
     LEFT JOIN public.personal_assistant_team_artifacts t ON t.run_id=a.run_id AND t.user_id=a.user_id
     WHERE a.goal_id=$1::uuid AND a.user_id=$2::bigint AND a.round_no BETWEEN $3 AND $4
     GROUP BY a.run_id,a.round_no,a.used,a.held,a.pending,a.allowance`,
          config.id,
          c.actor.id,
          Math.max(1, round - 7),
          round - 1,
        )) as GoalRound[]);
  const metrics = operatingMetrics(history);
  let data =
    "仅依据已提供且有日期的资料。固定附件不是每日更新的数据，缺少本期数据时请请求补充，不得虚构增长。";
  if (config.operations === "compass") {
    requirePermission(c.actor, "analytics.read");
    const end = shiftCompassDate(shanghaiDate(), -1);
    const { operatingSales } = await import("../analytics/service.js");
    const report = await operatingSales(c, end, recap);
    if (!report.some((r) => r.date === end))
      fail(
        "GOAL_REPORT_STALE",
        "经营罗盘款号数据尚未更新至昨日。请更新报表后重新派单。",
      );
    data = compassBrief(report, end, recap);
  }
  return [
    "持续经营，第" +
      plan.week +
      "阶段（第" +
      plan.start +
      "至" +
      plan.end +
      "轮）。" +
      plan.focus +
      "。",
    data,
    history.length
      ? "此前" +
        history.length +
        "轮已验收" +
        metrics.accepted +
        "份，退回" +
        metrics.rejected +
        "次，工作模型已记约" +
        metrics.used.toFixed(4) +
        "元，待核算" +
        metrics.pending +
        "次。"
      : "",
    operatingAdvice(history),
    "根据真实证据与上一轮验收摘要调整本轮分工。分清已执行与待验证事项。不得修改业务数据、自动投放、采购或对外发送。",
    "将" +
      plan.report +
      "并入本轮最终成果，不另开任务。列明关键变化及来源、已完成事项、风险与待用户决定项、下一步及验收指标。" +
      (recap
        ? "复盘阶段表现和措施效果，注明证据缺口，不把相关性写成因果。"
        : ""),
  ]
    .filter(Boolean)
    .join("\n");
}
