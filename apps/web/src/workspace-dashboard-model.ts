import {
  defaultWorkspaceDashboardPref,
  workspaceDashboardCardIds,
  type WorkspaceDashboardCardId,
  type WorkspaceDashboardDailyPoint,
  type WorkspaceDashboardPendingItem,
  type WorkspaceDashboardPref,
} from "../../../packages/contracts/src/workspace-dashboard.js";

/** 按偏好与账号是否已有数据，解析首页实际呈现模式（指挥舱或极简星环）。 */
export function resolveDashboardViewMode(
  pref: Partial<WorkspaceDashboardPref> | undefined,
  hasWorkspaceData: boolean,
): "dashboard" | "zen" {
  const mode = pref?.viewMode ?? "auto";
  if (mode === "dashboard") return "dashboard";
  if (mode === "zen") return "zen";
  return hasWorkspaceData ? "dashboard" : "zen";
}

/** 返回去重、补齐默认项并保序的全量卡片 ID 列表（供自定义显隐/排序面板使用）。 */
export function orderedAllDashboardCards(
  pref?: Partial<WorkspaceDashboardPref>,
): WorkspaceDashboardCardId[] {
  const validSet = new Set<string>(workspaceDashboardCardIds);
  const seen = new Set<WorkspaceDashboardCardId>();
  const out: WorkspaceDashboardCardId[] = [];
  for (const id of pref?.cardOrder ?? defaultWorkspaceDashboardPref.cardOrder) {
    if (validSet.has(id) && !seen.has(id)) {
      seen.add(id);
      out.push(id);
    }
  }
  for (const id of workspaceDashboardCardIds) {
    if (!seen.has(id)) {
      seen.add(id);
      out.push(id);
    }
  }
  return out;
}

/** 返回当前可见的卡片 ID 列表（已剔除 hiddenCards，保持用户排序）。 */
export function normalizeDashboardCards(
  pref?: Partial<WorkspaceDashboardPref>,
): WorkspaceDashboardCardId[] {
  const hidden = new Set<WorkspaceDashboardCardId>(pref?.hiddenCards ?? []);
  return orderedAllDashboardCards(pref).filter((id) => !hidden.has(id));
}

export type TrendBarRect = {
  date: string;
  label: string;
  x: number;
  y: number;
  width: number;
  height: number;
  deliveries: number;
  costRmb: number;
  avgCost: number | null;
  savedRmb: number;
  completedRuns: number;
  dotX: number;
  dotY: number | null;
};

export type TrendSparkGeometry = {
  bars: TrendBarRect[];
  linePath: string;
  hasDeliveries: boolean;
  hasCostLine: boolean;
  maxDeliveries: number;
  maxAvgCost: number;
};

/** 计算近 7 日双指标（合格交付数柱形 + 单次合格交付均价折线）SVG 几何数据，绝不产生 NaN。 */
export function buildTrendSparkGeometry(
  points: WorkspaceDashboardDailyPoint[],
  width = 240,
  height = 84,
): TrendSparkGeometry {
  const safeW = Math.max(40, width);
  const safeH = Math.max(30, height);
  if (!points.length) {
    return {
      bars: [],
      linePath: "",
      hasDeliveries: false,
      hasCostLine: false,
      maxDeliveries: 0,
      maxAvgCost: 0,
    };
  }
  const padX = 8;
  const padTop = 10;
  const padBottom = 18;
  const plotW = Math.max(10, safeW - padX * 2);
  const plotH = Math.max(10, safeH - padTop - padBottom);
  const step = plotW / points.length;
  const barW = Math.max(6, Math.min(20, step * 0.56));

  const maxDeliveries = Math.max(
    0,
    ...points.map((p) => Math.max(0, Number(p.acceptedDeliveries || 0))),
  );
  const validCosts = points
    .map((p) => p.avgCostPerDeliveryRmb)
    .filter((v): v is number => typeof v === "number" && Number.isFinite(v) && v > 0);
  const maxAvgCost = validCosts.length ? Math.max(...validCosts) : 0;

  const bars: TrendBarRect[] = [];
  const lineCoords: string[] = [];

  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    const deliveries = Math.max(0, Number(p.acceptedDeliveries || 0));
    const ratio = maxDeliveries > 0 ? deliveries / maxDeliveries : 0;
    const h = deliveries > 0 ? Math.max(3, ratio * plotH) : 0;
    const cx = padX + step * i + step / 2;
    const x = cx - barW / 2;
    const y = padTop + plotH - h;

    let dotY: number | null = null;
    if (
      typeof p.avgCostPerDeliveryRmb === "number" &&
      Number.isFinite(p.avgCostPerDeliveryRmb) &&
      p.avgCostPerDeliveryRmb > 0 &&
      maxAvgCost > 0
    ) {
      const costRatio = p.avgCostPerDeliveryRmb / maxAvgCost;
      dotY = Math.round((padTop + plotH - costRatio * (plotH * 0.85)) * 10) / 10;
      lineCoords.push(
        `${lineCoords.length === 0 ? "M" : "L"}${Math.round(cx * 10) / 10},${dotY}`,
      );
    }

    bars.push({
      date: p.date,
      label: p.label,
      x: Math.round(x * 10) / 10,
      y: Math.round(y * 10) / 10,
      width: Math.round(barW * 10) / 10,
      height: Math.round(h * 10) / 10,
      deliveries,
      costRmb: p.costRmb,
      avgCost: p.avgCostPerDeliveryRmb,
      savedRmb: p.savedRmb,
      completedRuns: p.completedRuns,
      dotX: Math.round(cx * 10) / 10,
      dotY,
    });
  }

  return {
    bars,
    linePath: lineCoords.length >= 2 ? lineCoords.join(" ") : "",
    hasDeliveries: maxDeliveries > 0,
    hasCostLine: lineCoords.length >= 2,
    maxDeliveries,
    maxAvgCost,
  };
}

/** 计算经营罗盘近 7 日销售额折线 SVG 路径与填充面积路径。 */
export function buildCompassSparkPath(
  points: { date: string; salesAmount: number }[],
  width = 220,
  height = 52,
): { linePath: string; areaPath: string; lastX: number; lastY: number; hasData: boolean } {
  const safeW = Math.max(40, width);
  const safeH = Math.max(20, height);
  if (points.length < 2) {
    return { linePath: "", areaPath: "", lastX: 0, lastY: 0, hasData: false };
  }
  const values = points.map((p) =>
    Number.isFinite(p.salesAmount) ? Math.max(0, p.salesAmount) : 0,
  );
  const maxVal = Math.max(...values);
  const minVal = Math.min(...values);
  if (maxVal <= 0) {
    return { linePath: "", areaPath: "", lastX: 0, lastY: 0, hasData: false };
  }
  const padX = 4;
  const padY = 6;
  const plotW = safeW - padX * 2;
  const plotH = safeH - padY * 2;
  const span = Math.max(1e-6, maxVal - minVal);
  const coords = values.map((v, i) => {
    const x = padX + (i / (values.length - 1)) * plotW;
    const norm = maxVal === minVal ? 0.5 : (v - minVal) / span;
    const y = padY + plotH - norm * plotH;
    return { x: Math.round(x * 10) / 10, y: Math.round(y * 10) / 10 };
  });
  const linePath = coords
    .map((pt, i) => `${i === 0 ? "M" : "L"}${pt.x},${pt.y}`)
    .join(" ");
  const last = coords[coords.length - 1];
  const baseY = padY + plotH;
  const areaPath = `${linePath} L${last.x},${baseY} L${coords[0].x},${baseY} Z`;
  return { linePath, areaPath, lastX: last.x, lastY: last.y, hasData: true };
}

/** 格式化紧凑人民币金额。 */
export function formatCompactRmb(value: number | null | undefined): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "—";
  if (value >= 10000) return `¥${(value / 10000).toFixed(2)}万`;
  if (value >= 100) return `¥${value.toFixed(0)}`;
  if (value >= 10) return `¥${value.toFixed(1)}`;
  return `¥${value.toFixed(2)}`;
}

/** 格式化百分比涨跌幅。 */
export function formatDeltaPercent(pct: number | null | undefined): string {
  if (typeof pct !== "number" || !Number.isFinite(pct)) return "待对比";
  const sign = pct > 0 ? "+" : "";
  return `${sign}${pct.toFixed(1)}%`;
}

/** 格式化紧凑相对时间。 */
export function formatRelativeTimeShort(iso: string): string {
  const ts = new Date(iso).getTime();
  if (!Number.isFinite(ts)) return "";
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return "刚刚";
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}分钟前`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}小时前`;
  return `${Math.floor(diffSec / 86400)}天前`;
}

/** 按当前时段返回问候语。 */
export function buildGreetingByHour(hour = new Date().getHours()): string {
  if (hour < 6) return "夜深了";
  if (hour < 11) return "早上好";
  if (hour < 14) return "中午好";
  if (hour < 18) return "下午好";
  return "晚上好";
}

/** 剔除任务标题中「【任务创作规格】」及其后的机器拼接参数，为空时回退原文。 */
export function stripTaskSpecSuffix(text: string): string {
  const raw = String(text || "");
  const stripped = raw
    .replace(/\s*【任务创作规格】[\s\S]*$/u, "")
    .replace(/\s+/g, " ")
    .trim();
  return stripped || raw.replace(/\s+/g, " ").trim();
}

const TASK_INPUT_FRESH_MS = 48 * 3600 * 1000;
const TASK_ATTENTION_FRESH_MS = 24 * 3600 * 1000;

/** 过滤陈年废弃的待核对/待补充任务，保留目标待确认/阻塞与近期任务待办。 */
export function selectFreshPendingActions(
  items: WorkspaceDashboardPendingItem[],
  nowMs = Date.now(),
): WorkspaceDashboardPendingItem[] {
  const timeOf = (iso: string) => {
    const ts = new Date(iso).getTime();
    return Number.isFinite(ts) ? ts : NaN;
  };
  const isGoal = (item: WorkspaceDashboardPendingItem) =>
    item.kind === "goal_review" || item.kind === "goal_blocked";

  const kept = items.filter((item) => {
    if (isGoal(item)) return true;
    const ts = timeOf(item.updatedAt);
    if (!Number.isFinite(ts)) return false;
    const ageMs = nowMs - ts;
    if (item.kind === "task_input") return ageMs <= TASK_INPUT_FRESH_MS;
    if (item.kind === "task_attention") return ageMs <= TASK_ATTENTION_FRESH_MS;
    return false;
  });

  return kept.sort((a, b) => {
    const ga = isGoal(a) ? 0 : 1;
    const gb = isGoal(b) ? 0 : 1;
    if (ga !== gb) return ga - gb;
    const ta = timeOf(a.updatedAt);
    const tb = timeOf(b.updatedAt);
    if (Number.isFinite(ta) && Number.isFinite(tb)) return tb - ta;
    if (Number.isFinite(tb)) return 1;
    if (Number.isFinite(ta)) return -1;
    return 0;
  });
}

/** 生成首页居中纯净问候标题，空闲态保持克制、运行态轻声告知进度。 */
export function buildWorkspaceHeroHeadline(
  displayName: string,
  activeTasks: number,
  hour?: number,
): string {
  const greeting = buildGreetingByHour(hour);
  const name = displayName.trim() || "主人";
  if (activeTasks > 0) {
    return `${greeting}，${name}，${activeTasks} 项任务正在后台推进`;
  }
  return `${greeting}，${name}，XUTI 智能工作台已就绪`;
}
