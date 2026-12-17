import { useEffect, useMemo, useRef, useState } from "react";
import {
  Button,
  Card,
  Empty,
  Input,
  Segmented,
  Select,
  Space,
  Spin,
  Tabs,
  Tag,
  Typography,
  theme,
} from "antd";
import { ReloadOutlined, SearchOutlined } from "@ant-design/icons";
import { useQuery } from "@tanstack/react-query";
import type {
  AiChannelUsageSummary,
  AiDailyDetailRow,
  AiDailyUsageOverviewResponse,
  AiModelUsageSummary,
} from "../../../packages/contracts/src/ai-daily-usage";
import { api } from "./api";
import { Table } from "./data-table";
import { QueryState, when } from "./shared";
import { formatAmountBuckets, formatCompactTokens } from "./user-ai-quota-panel";

const { Text } = Typography;

const CHART_PALETTE = [
  "#2563eb", // 天际蓝
  "#10b981", // 翡翠绿
  "#f97316", // 珊瑚橙
  "#8b5cf6", // 紫罗兰
  "#ec4899", // 玫瑰粉
  "#eab308", // 琥珀金
  "#06b6d4", // 青碧
];
const OTHER_COLOR = "#94a3b8";

type ComputeMetric = "tokens" | "cost";

interface SeriesMeta {
  key: string;
  label: string;
  color: string;
}

interface StackedDayDatum {
  day: string;
  total: number;
  subLabel?: string;
  values: Record<string, number>;
}

/** 根据最大值计算美观整洁的 Y 轴上限与 5 档刻度 */
function computeNiceTicks(maxValue: number, tickCount = 5): {
  max: number;
  ticks: number[];
} {
  if (!Number.isFinite(maxValue) || maxValue <= 0) {
    return { max: 4, ticks: [0, 1, 2, 3, 4] };
  }
  const roughStep = maxValue / (tickCount - 1);
  const magnitude = Math.pow(10, Math.floor(Math.log10(roughStep)));
  const normalized = roughStep / magnitude;
  let niceNormalized = 10;
  if (normalized <= 1) niceNormalized = 1;
  else if (normalized <= 2) niceNormalized = 2;
  else if (normalized <= 2.5) niceNormalized = 2.5;
  else if (normalized <= 5) niceNormalized = 5;
  const step = niceNormalized * magnitude;
  const max = Math.ceil(maxValue / step) * step;
  const ticks: number[] = [];
  for (let i = 0; i * step <= max + step * 0.001; i += 1) {
    ticks.push(Math.round(i * step * 1e6) / 1e6);
  }
  return { max: ticks[ticks.length - 1] || max, ticks };
}

function formatDayShort(day: string): string {
  const parts = day.split("-");
  if (parts.length === 3) return `${Number(parts[1])}/${Number(parts[2])}`;
  return day;
}

function formatMetricTick(value: number, kind: "tokens" | "cost" | "requests"): string {
  if (kind === "cost") {
    if (value === 0) return "¥0";
    if (value >= 1000) return `¥${(value / 1000).toFixed(1)}K`;
    if (value >= 10) return `¥${Math.round(value)}`;
    return `¥${Number(value.toFixed(2))}`;
  }
  if (kind === "requests") {
    if (value >= 1000) return `${(value / 1000).toFixed(1)}K`;
    return `${Math.round(value)}`;
  }
  return formatCompactTokens(value);
}

function formatMetricExact(value: number, kind: "tokens" | "cost" | "requests"): string {
  if (kind === "cost") {
    if (value <= 0) return "¥0";
    if (value < 0.01) return `¥${value.toFixed(4)}`;
    return `¥${value.toFixed(2)}`;
  }
  if (kind === "requests") {
    return `${Math.round(value).toLocaleString("zh-CN")} 次`;
  }
  return `${formatCompactTokens(value)} tok`;
}

/** 测量容器宽度的轻量 Hook，保证 SVG 文本 1:1 像素清晰不拉伸 */
function useContainerWidth(defaultWidth = 720) {
  const ref = useRef<HTMLDivElement | null>(null);
  const [width, setWidth] = useState(defaultWidth);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const update = () => {
      const next = Math.floor(el.getBoundingClientRect().width);
      if (next > 120) setWidth(next);
    };
    update();
    if (typeof ResizeObserver === "undefined") return;
    const obs = new ResizeObserver(update);
    obs.observe(el);
    return () => obs.disconnect();
  }, []);

  return { ref, width };
}

/** 构造单调平滑三次贝塞尔路径（不会越过 0 轴或产生波浪过冲） */
function buildSmoothPath(points: Array<{ x: number; y: number }>): string {
  if (!points.length) return "";
  if (points.length === 1) return `M ${points[0].x} ${points[0].y}`;
  const n = points.length;
  const slopes: number[] = new Array(n).fill(0);
  const dx: number[] = [];
  const m: number[] = [];
  for (let i = 0; i < n - 1; i += 1) {
    const d = points[i + 1].x - points[i].x || 1;
    dx.push(d);
    m.push((points[i + 1].y - points[i].y) / d);
  }
  slopes[0] = m[0];
  slopes[n - 1] = m[n - 2];
  for (let i = 1; i < n - 1; i += 1) {
    if (m[i - 1] * m[i] <= 0) {
      slopes[i] = 0;
    } else {
      slopes[i] = (m[i - 1] + m[i]) / 2;
    }
  }
  // Fritsch-Carlson 单调约束
  for (let i = 0; i < n - 1; i += 1) {
    if (m[i] === 0) {
      slopes[i] = 0;
      slopes[i + 1] = 0;
    } else {
      const a = slopes[i] / m[i];
      const b = slopes[i + 1] / m[i];
      const mag = Math.hypot(a, b);
      if (mag > 3) {
        const tau = 3 / mag;
        slopes[i] = tau * a * m[i];
        slopes[i + 1] = tau * b * m[i];
      }
    }
  }
  let path = `M ${points[0].x.toFixed(1)} ${points[0].y.toFixed(1)}`;
  for (let i = 0; i < n - 1; i += 1) {
    const h = dx[i];
    const cp1x = points[i].x + h / 3;
    const cp1y = points[i].y + (slopes[i] * h) / 3;
    const cp2x = points[i + 1].x - h / 3;
    const cp2y = points[i + 1].y - (slopes[i + 1] * h) / 3;
    path += ` C ${cp1x.toFixed(1)} ${cp1y.toFixed(1)}, ${cp2x.toFixed(1)} ${cp2y.toFixed(1)}, ${points[i + 1].x.toFixed(1)} ${points[i + 1].y.toFixed(1)}`;
  }
  return path;
}

/** 交互式每日堆叠柱状图（还原参考图顶部与右下交互体验） */
function StackedBarChart({
  data,
  series,
  kind,
  height = 250,
}: {
  data: StackedDayDatum[];
  series: SeriesMeta[];
  kind: "tokens" | "cost" | "requests";
  height?: number;
}) {
  const { token } = theme.useToken();
  const { ref, width } = useContainerWidth(720);
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const [focusedKey, setFocusedKey] = useState<string | null>(null);

  const visibleSeries = useMemo(
    () => (focusedKey ? series.filter((s) => s.key === focusedKey) : series),
    [series, focusedKey],
  );

  const maxVal = useMemo(() => {
    let best = 0;
    for (const d of data) {
      let sum = 0;
      for (const s of visibleSeries) sum += d.values[s.key] || 0;
      if (sum > best) best = sum;
    }
    return best;
  }, [data, visibleSeries]);

  const { max, ticks } = useMemo(() => computeNiceTicks(maxVal, 5), [maxVal]);

  const pad = { top: 14, right: 16, bottom: 28, left: 56 };
  const plotW = Math.max(120, width - pad.left - pad.right);
  const plotH = Math.max(100, height - pad.top - pad.bottom);
  const slotW = data.length > 0 ? plotW / data.length : plotW;
  const barW = Math.max(6, Math.min(34, slotW * 0.44));
  const labelStride =
    data.length <= 14 ? 1 : Math.ceil(data.length / Math.max(6, Math.floor(plotW / 62)));

  const hovered = hoverIdx !== null ? data[hoverIdx] : null;
  const hoveredRows = useMemo(() => {
    if (!hovered) return [];
    return visibleSeries
      .map((s) => ({
        ...s,
        value: hovered.values[s.key] || 0,
      }))
      .filter((item) => item.value > 0)
      .sort((a, b) => b.value - a.value);
  }, [hovered, visibleSeries]);
  const hoveredTotal = useMemo(
    () => hoveredRows.reduce((sum, item) => sum + item.value, 0),
    [hoveredRows],
  );

  const tooltipLeft =
    hoverIdx !== null
      ? (() => {
          const cx = pad.left + (hoverIdx + 0.5) * slotW;
          const cardW = 240;
          if (cx + 16 + cardW <= width) return cx + 14;
          return Math.max(8, cx - cardW - 14);
        })()
      : 0;

  return (
    <div>
      <div
        ref={ref}
        style={{ position: "relative", width: "100%", userSelect: "none" }}
        onMouseLeave={() => setHoverIdx(null)}
      >
        <svg width={width} height={height} style={{ display: "block", overflow: "visible" }}>
          {/* 水平网格与 Y 轴刻度 */}
          {ticks.map((tick) => {
            const y = pad.top + plotH - (tick / max) * plotH;
            return (
              <g key={tick}>
                <line
                  x1={pad.left}
                  x2={width - pad.right}
                  y1={y}
                  y2={y}
                  stroke={token.colorBorderSecondary}
                  strokeDasharray={tick === 0 ? undefined : "3 3"}
                  strokeWidth={1}
                />
                <text
                  x={pad.left - 8}
                  y={y + 4}
                  textAnchor="end"
                  fill={token.colorTextTertiary}
                  fontSize={11}
                  style={{ fontVariantNumeric: "tabular-nums" }}
                >
                  {formatMetricTick(tick, kind)}
                </text>
              </g>
            );
          })}

          {/* 每日列与堆叠柱体 */}
          {data.map((item, idx) => {
            const slotX = pad.left + idx * slotW;
            const barX = slotX + (slotW - barW) / 2;
            const isHovered = hoverIdx === idx;
            let cursorY = pad.top + plotH;

            return (
              <g
                key={item.day}
                onMouseEnter={() => setHoverIdx(idx)}
                style={{ cursor: "pointer" }}
              >
                {/* 透明交互热区 + 悬停柔和列高亮 */}
                <rect
                  x={slotX}
                  y={pad.top}
                  width={slotW}
                  height={plotH}
                  fill={isHovered ? token.colorFillQuaternary : "transparent"}
                  rx={4}
                />
                {visibleSeries.map((s) => {
                  const val = item.values[s.key] || 0;
                  if (val <= 0) return null;
                  const segH = Math.max(1.5, (val / max) * plotH);
                  const segY = cursorY - segH;
                  cursorY = segY;
                  return (
                    <rect
                      key={s.key}
                      x={barX}
                      y={segY}
                      width={barW}
                      height={segH}
                      fill={s.color}
                      rx={1.5}
                      opacity={hoverIdx === null || isHovered ? 0.94 : 0.65}
                    />
                  );
                })}
                {(idx % labelStride === 0 || idx === data.length - 1) && (
                  <text
                    x={slotX + slotW / 2}
                    y={height - 6}
                    textAnchor="middle"
                    fill={isHovered ? token.colorText : token.colorTextTertiary}
                    fontWeight={isHovered ? 600 : 400}
                    fontSize={11}
                    style={{ fontVariantNumeric: "tabular-nums" }}
                  >
                    {formatDayShort(item.day)}
                  </text>
                )}
              </g>
            );
          })}
        </svg>

        {/* 悬浮明细卡片 */}
        {hovered && (
          <div
            style={{
              position: "absolute",
              top: 10,
              left: tooltipLeft,
              width: 240,
              padding: "10px 12px",
              borderRadius: token.borderRadiusLG,
              background: "var(--app-glass-elevated)",
              backdropFilter: "var(--app-glass-blur-heavy)",
              WebkitBackdropFilter: "var(--app-glass-blur-heavy)",
              border: "1px solid var(--app-glass-border)",
              boxShadow: "var(--app-glass-shadow)",
              pointerEvents: "none",
              zIndex: 10,
            }}
          >
            <div
              style={{
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                marginBottom: 6,
                paddingBottom: 6,
                borderBottom: `1px solid ${token.colorBorderSecondary}`,
              }}
            >
              <Text type="secondary" style={{ fontSize: 12 }}>
                {hovered.day}
              </Text>
              <Text strong style={{ fontSize: 13, fontVariantNumeric: "tabular-nums" }}>
                {formatMetricExact(hoveredTotal, kind)}
              </Text>
            </div>
            {hovered.subLabel && (
              <div style={{ marginBottom: 6 }}>
                <Text type="secondary" style={{ fontSize: 11 }}>
                  {hovered.subLabel}
                </Text>
              </div>
            )}
            {hoveredRows.length === 0 ? (
              <Text type="secondary" style={{ fontSize: 12 }}>
                当日无消耗记录
              </Text>
            ) : (
              <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                {hoveredRows.map((row) => (
                  <div
                    key={row.key}
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "center",
                      gap: 8,
                      fontSize: 12,
                    }}
                  >
                    <span
                      style={{
                        display: "flex",
                        alignItems: "center",
                        gap: 6,
                        minWidth: 0,
                      }}
                    >
                      <span
                        style={{
                          width: 8,
                          height: 8,
                          borderRadius: "50%",
                          background: row.color,
                          flexShrink: 0,
                        }}
                      />
                      <span
                        style={{
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap",
                          color: token.colorText,
                        }}
                      >
                        {row.label}
                      </span>
                    </span>
                    <span
                      style={{
                        fontVariantNumeric: "tabular-nums",
                        fontWeight: 500,
                        flexShrink: 0,
                        color: token.colorText,
                      }}
                    >
                      {formatMetricExact(row.value, kind)}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      {/* 底部交互图例 */}
      {series.length > 0 && (
        <div
          style={{
            display: "flex",
            flexWrap: "wrap",
            gap: "6px 14px",
            marginTop: 10,
            paddingTop: 8,
            borderTop: `1px solid ${token.colorBorderSecondary}`,
          }}
        >
          {series.map((s) => {
            const active = !focusedKey || focusedKey === s.key;
            return (
              <button
                key={s.key}
                type="button"
                onClick={() => setFocusedKey(focusedKey === s.key ? null : s.key)}
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 6,
                  background: "transparent",
                  border: "none",
                  padding: 0,
                  cursor: "pointer",
                  opacity: active ? 1 : 0.35,
                  color: token.colorTextSecondary,
                  fontSize: 12,
                }}
              >
                <span
                  style={{
                    width: 8,
                    height: 8,
                    borderRadius: "50%",
                    background: s.color,
                    display: "inline-block",
                  }}
                />
                <span>{s.label}</span>
              </button>
            );
          })}
          {focusedKey && (
            <button
              type="button"
              onClick={() => setFocusedKey(null)}
              style={{
                background: "transparent",
                border: "none",
                padding: 0,
                cursor: "pointer",
                color: token.colorPrimary,
                fontSize: 12,
              }}
            >
              查看全部
            </button>
          )}
        </div>
      )}
    </div>
  );
}

/** 交互式平滑面积折线图（对应参考图左下「使用类型 / 渠道每日趋势」） */
function SmoothAreaChart({
  data,
  series,
  kind,
  height = 230,
}: {
  data: StackedDayDatum[];
  series: SeriesMeta[];
  kind: "tokens" | "cost";
  height?: number;
}) {
  const { token } = theme.useToken();
  const { ref, width } = useContainerWidth(460);
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const [focusedKey, setFocusedKey] = useState<string | null>(null);
  const gradPrefix = useRef(`ai-area-${Math.random().toString(36).slice(2, 8)}`).current;

  const visibleSeries = useMemo(
    () => (focusedKey ? series.filter((s) => s.key === focusedKey) : series),
    [series, focusedKey],
  );

  const maxVal = useMemo(() => {
    let best = 0;
    for (const d of data) {
      for (const s of visibleSeries) {
        const v = d.values[s.key] || 0;
        if (v > best) best = v;
      }
    }
    return best;
  }, [data, visibleSeries]);

  const { max, ticks } = useMemo(() => computeNiceTicks(maxVal, 5), [maxVal]);

  const pad = { top: 14, right: 16, bottom: 28, left: 56 };
  const plotW = Math.max(120, width - pad.left - pad.right);
  const plotH = Math.max(96, height - pad.top - pad.bottom);
  const stepX = data.length > 1 ? plotW / (data.length - 1) : plotW;
  const labelStride =
    data.length <= 10 ? 1 : Math.ceil(data.length / Math.max(5, Math.floor(plotW / 62)));

  const xOf = (idx: number) =>
    data.length === 1 ? pad.left + plotW / 2 : pad.left + idx * stepX;
  const yOf = (val: number) => pad.top + plotH - (val / max) * plotH;

  const hovered = hoverIdx !== null ? data[hoverIdx] : null;
  const hoveredRows = useMemo(() => {
    if (!hovered) return [];
    return visibleSeries
      .map((s) => ({ ...s, value: hovered.values[s.key] || 0 }))
      .filter((item) => item.value > 0)
      .sort((a, b) => b.value - a.value);
  }, [hovered, visibleSeries]);
  const hoveredTotal = useMemo(
    () => hoveredRows.reduce((sum, item) => sum + item.value, 0),
    [hoveredRows],
  );

  const tooltipLeft =
    hoverIdx !== null
      ? (() => {
          const cx = xOf(hoverIdx);
          const cardW = 210;
          if (cx + 14 + cardW <= width) return cx + 14;
          return Math.max(8, cx - cardW - 14);
        })()
      : 0;

  return (
    <div>
      <div
        ref={ref}
        style={{ position: "relative", width: "100%", userSelect: "none" }}
        onMouseLeave={() => setHoverIdx(null)}
      >
        <svg width={width} height={height} style={{ display: "block", overflow: "visible" }}>
          <defs>
            {visibleSeries.map((s) => (
              <linearGradient
                key={s.key}
                id={`${gradPrefix}-${s.key.replace(/[^a-zA-Z0-9_-]/g, "_")}`}
                x1="0"
                y1="0"
                x2="0"
                y2="1"
              >
                <stop offset="0%" stopColor={s.color} stopOpacity={0.28} />
                <stop offset="100%" stopColor={s.color} stopOpacity={0.02} />
              </linearGradient>
            ))}
          </defs>

          {ticks.map((tick) => {
            const y = yOf(tick);
            return (
              <g key={tick}>
                <line
                  x1={pad.left}
                  x2={width - pad.right}
                  y1={y}
                  y2={y}
                  stroke={token.colorBorderSecondary}
                  strokeDasharray={tick === 0 ? undefined : "3 3"}
                  strokeWidth={1}
                />
                <text
                  x={pad.left - 8}
                  y={y + 4}
                  textAnchor="end"
                  fill={token.colorTextTertiary}
                  fontSize={11}
                  style={{ fontVariantNumeric: "tabular-nums" }}
                >
                  {formatMetricTick(tick, kind)}
                </text>
              </g>
            );
          })}

          {visibleSeries.map((s) => {
            const pts = data.map((d, idx) => ({
              x: xOf(idx),
              y: yOf(d.values[s.key] || 0),
            }));
            const linePath = buildSmoothPath(pts);
            const baselineY = pad.top + plotH;
            const areaPath =
              pts.length > 1
                ? `${linePath} L ${pts[pts.length - 1].x.toFixed(1)} ${baselineY} L ${pts[0].x.toFixed(1)} ${baselineY} Z`
                : "";
            const gradId = `${gradPrefix}-${s.key.replace(/[^a-zA-Z0-9_-]/g, "_")}`;
            return (
              <g key={s.key}>
                {areaPath && <path d={areaPath} fill={`url(#${gradId})`} />}
                {linePath && (
                  <path
                    d={linePath}
                    fill="none"
                    stroke={s.color}
                    strokeWidth={2}
                    strokeLinecap="round"
                  />
                )}
              </g>
            );
          })}

          {/* 悬停垂直线与数据点 */}
          {hoverIdx !== null && data[hoverIdx] && (
            <g pointerEvents="none">
              <line
                x1={xOf(hoverIdx)}
                x2={xOf(hoverIdx)}
                y1={pad.top}
                y2={pad.top + plotH}
                stroke={token.colorBorder}
                strokeDasharray="3 3"
                strokeWidth={1}
              />
              {visibleSeries.map((s) => {
                const val = data[hoverIdx].values[s.key] || 0;
                if (val <= 0) return null;
                return (
                  <circle
                    key={s.key}
                    cx={xOf(hoverIdx)}
                    cy={yOf(val)}
                    r={4}
                    fill={s.color}
                    stroke={token.colorBgElevated}
                    strokeWidth={2}
                  />
                );
              })}
            </g>
          )}

          {/* X 轴标签与隐形悬停热区 */}
          {data.map((d, idx) => {
            const cx = xOf(idx);
            const hitW = data.length > 1 ? stepX : plotW;
            const hitX = Math.max(pad.left, cx - hitW / 2);
            return (
              <g key={d.day} onMouseEnter={() => setHoverIdx(idx)} style={{ cursor: "pointer" }}>
                <rect
                  x={hitX}
                  y={pad.top}
                  width={hitW}
                  height={plotH}
                  fill="transparent"
                />
                {(idx % labelStride === 0 || idx === data.length - 1) && (
                  <text
                    x={cx}
                    y={height - 6}
                    textAnchor="middle"
                    fill={hoverIdx === idx ? token.colorText : token.colorTextTertiary}
                    fontWeight={hoverIdx === idx ? 600 : 400}
                    fontSize={11}
                    style={{ fontVariantNumeric: "tabular-nums" }}
                  >
                    {formatDayShort(d.day)}
                  </text>
                )}
              </g>
            );
          })}
        </svg>

        {hovered && (
          <div
            style={{
              position: "absolute",
              top: 10,
              left: tooltipLeft,
              width: 210,
              padding: "9px 11px",
              borderRadius: token.borderRadiusLG,
              background: "var(--app-glass-elevated)",
              backdropFilter: "var(--app-glass-blur-heavy)",
              WebkitBackdropFilter: "var(--app-glass-blur-heavy)",
              border: "1px solid var(--app-glass-border)",
              boxShadow: "var(--app-glass-shadow)",
              pointerEvents: "none",
              zIndex: 10,
            }}
          >
            <div
              style={{
                display: "flex",
                justifyContent: "space-between",
                marginBottom: 6,
                paddingBottom: 5,
                borderBottom: `1px solid ${token.colorBorderSecondary}`,
              }}
            >
              <Text type="secondary" style={{ fontSize: 12 }}>
                {hovered.day}
              </Text>
              <Text strong style={{ fontSize: 12, fontVariantNumeric: "tabular-nums" }}>
                {formatMetricExact(hoveredTotal, kind)}
              </Text>
            </div>
            {hoveredRows.length === 0 ? (
              <Text type="secondary" style={{ fontSize: 12 }}>
                当日无消耗记录
              </Text>
            ) : (
              <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                {hoveredRows.map((row) => (
                  <div
                    key={row.key}
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "center",
                      gap: 8,
                      fontSize: 12,
                    }}
                  >
                    <span style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0 }}>
                      <span
                        style={{
                          width: 8,
                          height: 8,
                          borderRadius: "50%",
                          background: row.color,
                          flexShrink: 0,
                        }}
                      />
                      <span
                        style={{
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap",
                        }}
                      >
                        {row.label}
                      </span>
                    </span>
                    <span style={{ fontVariantNumeric: "tabular-nums", fontWeight: 500 }}>
                      {formatMetricExact(row.value, kind)}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      {series.length > 0 && (
        <div
          style={{
            display: "flex",
            flexWrap: "wrap",
            gap: "6px 14px",
            marginTop: 10,
            paddingTop: 8,
            borderTop: `1px solid ${token.colorBorderSecondary}`,
          }}
        >
          {series.map((s) => {
            const active = !focusedKey || focusedKey === s.key;
            return (
              <button
                key={s.key}
                type="button"
                onClick={() => setFocusedKey(focusedKey === s.key ? null : s.key)}
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 6,
                  background: "transparent",
                  border: "none",
                  padding: 0,
                  cursor: "pointer",
                  opacity: active ? 1 : 0.35,
                  color: token.colorTextSecondary,
                  fontSize: 12,
                }}
              >
                <span
                  style={{
                    width: 8,
                    height: 8,
                    borderRadius: "50%",
                    background: s.color,
                    display: "inline-block",
                  }}
                />
                <span>{s.label}</span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

/** 每日按渠道、模型型号、消耗算力与调用次数的多维监控看板 */
export function AiDailyUsageDashboard({
  endpoint = "/ai-model-management/daily-usage",
  defaultDays = 7,
}: {
  endpoint?: "/ai-model-management/daily-usage" | "/users/ai-daily-usage";
  defaultDays?: number;
}) {
  const [days, setDays] = useState<number>(defaultDays);
  const [metric, setMetric] = useState<ComputeMetric>("tokens");
  const [topDimension, setTopDimension] = useState<"model" | "channel">("model");
  const [trendDimension, setTrendDimension] = useState<"type" | "channel">("type");
  const [reqDimension, setReqDimension] = useState<"model" | "channel">("model");
  const [selectedChannel, setSelectedChannel] = useState<string>("");
  const [selectedModel, setSelectedModel] = useState<string>("");
  const [detailSearch, setDetailSearch] = useState("");

  const q = useQuery({
    queryKey: [endpoint, days, selectedChannel, selectedModel],
    queryFn: () => {
      const params = new URLSearchParams({ days: String(days) });
      if (selectedChannel) params.set("channel", selectedChannel);
      if (selectedModel) params.set("model", selectedModel);
      return api(`${endpoint}?${params.toString()}`);
    },
  });

  const data = q.data?.data as AiDailyUsageOverviewResponse | undefined;

  // 构建「顶部算力堆叠柱状图」的 Top 6 + 其他系列
  const topChart = useMemo(() => {
    if (!data) return { series: [] as SeriesMeta[], rows: [] as StackedDayDatum[] };
    const totals = new Map<string, { label: string; sum: number }>();
    for (const day of data.daily) {
      if (topDimension === "model") {
        for (const item of day.byModel) {
          const val = metric === "cost" ? item.costCny : item.totalTokens;
          const prev = totals.get(item.model) || { label: item.model, sum: 0 };
          prev.sum += val;
          totals.set(item.model, prev);
        }
      } else {
        for (const item of day.byChannel) {
          const val = metric === "cost" ? item.costCny : item.totalTokens;
          const prev = totals.get(item.channelKey) || {
            label: item.channelLabel,
            sum: 0,
          };
          prev.sum += val;
          totals.set(item.channelKey, prev);
        }
      }
    }
    const ranked = [...totals.entries()]
      .filter(([, v]) => v.sum > 0)
      .sort((a, b) => b[1].sum - a[1].sum);
    const topKeys = ranked.slice(0, 6);
    const hasOther = ranked.length > 6;
    const topSet = new Set(topKeys.map(([k]) => k));
    const series: SeriesMeta[] = topKeys.map(([k, v], i) => ({
      key: k,
      label: v.label,
      color: CHART_PALETTE[i % CHART_PALETTE.length],
    }));
    if (hasOther) series.push({ key: "__other__", label: "其他", color: OTHER_COLOR });

    const rows: StackedDayDatum[] = data.daily.map((day) => {
      const values: Record<string, number> = {};
      if (topDimension === "model") {
        for (const item of day.byModel) {
          const val = metric === "cost" ? item.costCny : item.totalTokens;
          const key = topSet.has(item.model) ? item.model : "__other__";
          values[key] = (values[key] || 0) + val;
        }
      } else {
        for (const item of day.byChannel) {
          const val = metric === "cost" ? item.costCny : item.totalTokens;
          const key = topSet.has(item.channelKey) ? item.channelKey : "__other__";
          values[key] = (values[key] || 0) + val;
        }
      }
      return {
        day: day.day,
        total: metric === "cost" ? day.costCny : day.totalTokens,
        subLabel: `当日调用 ${day.requests.toLocaleString("zh-CN")} 次（成功 ${day.succeeded} / 失败 ${day.failed}）`,
        values,
      };
    });
    return { series, rows };
  }, [data, topDimension, metric]);

  // 构建「左下趋势面积图」系列（按使用类型 / 按渠道）
  const trendChart = useMemo(() => {
    if (!data) return { series: [] as SeriesMeta[], rows: [] as StackedDayDatum[] };
    const totals = new Map<string, { label: string; sum: number }>();
    for (const day of data.daily) {
      if (trendDimension === "type") {
        for (const item of day.byType) {
          const val = metric === "cost" ? item.costCny : item.totalTokens;
          const prev = totals.get(item.type) || { label: item.label, sum: 0 };
          prev.sum += val;
          totals.set(item.type, prev);
        }
      } else {
        for (const item of day.byChannel) {
          const val = metric === "cost" ? item.costCny : item.totalTokens;
          const prev = totals.get(item.channelKey) || {
            label: item.channelLabel,
            sum: 0,
          };
          prev.sum += val;
          totals.set(item.channelKey, prev);
        }
      }
    }
    const ranked = [...totals.entries()]
      .filter(([, v]) => v.sum > 0)
      .sort((a, b) => b[1].sum - a[1].sum)
      .slice(0, 5);
    const series: SeriesMeta[] = ranked.map(([k, v], i) => ({
      key: k,
      label: v.label,
      color: CHART_PALETTE[(i + 1) % CHART_PALETTE.length],
    }));

    const rows: StackedDayDatum[] = data.daily.map((day) => {
      const values: Record<string, number> = {};
      if (trendDimension === "type") {
        for (const item of day.byType) {
          values[item.type] = metric === "cost" ? item.costCny : item.totalTokens;
        }
      } else {
        for (const item of day.byChannel) {
          values[item.channelKey] = metric === "cost" ? item.costCny : item.totalTokens;
        }
      }
      return {
        day: day.day,
        total: metric === "cost" ? day.costCny : day.totalTokens,
        values,
      };
    });
    return { series, rows };
  }, [data, trendDimension, metric]);

  // 构建「右下调用次数堆叠柱状图」系列
  const requestChart = useMemo(() => {
    if (!data) return { series: [] as SeriesMeta[], rows: [] as StackedDayDatum[] };
    const totals = new Map<string, { label: string; sum: number }>();
    for (const day of data.daily) {
      if (reqDimension === "model") {
        for (const item of day.byModel) {
          const prev = totals.get(item.model) || { label: item.model, sum: 0 };
          prev.sum += item.requests;
          totals.set(item.model, prev);
        }
      } else {
        for (const item of day.byChannel) {
          const prev = totals.get(item.channelKey) || {
            label: item.channelLabel,
            sum: 0,
          };
          prev.sum += item.requests;
          totals.set(item.channelKey, prev);
        }
      }
    }
    const ranked = [...totals.entries()]
      .filter(([, v]) => v.sum > 0)
      .sort((a, b) => b[1].sum - a[1].sum);
    const topKeys = ranked.slice(0, 6);
    const hasOther = ranked.length > 6;
    const topSet = new Set(topKeys.map(([k]) => k));
    const series: SeriesMeta[] = topKeys.map(([k, v], i) => ({
      key: k,
      label: v.label,
      color: CHART_PALETTE[i % CHART_PALETTE.length],
    }));
    if (hasOther) series.push({ key: "__other__", label: "其他", color: OTHER_COLOR });

    const rows: StackedDayDatum[] = data.daily.map((day) => {
      const values: Record<string, number> = {};
      if (reqDimension === "model") {
        for (const item of day.byModel) {
          const key = topSet.has(item.model) ? item.model : "__other__";
          values[key] = (values[key] || 0) + item.requests;
        }
      } else {
        for (const item of day.byChannel) {
          const key = topSet.has(item.channelKey) ? item.channelKey : "__other__";
          values[key] = (values[key] || 0) + item.requests;
        }
      }
      return {
        day: day.day,
        total: day.requests,
        subLabel: `成功 ${day.succeeded} 次 · 失败 ${day.failed} 次`,
        values,
      };
    });
    return { series, rows };
  }, [data, reqDimension]);

  // 构建「提示令牌缓存」每日堆叠柱状图（未缓存灰 + 已缓存翡翠绿，直观监测缓存命中率）
  const cacheChart = useMemo(() => {
    if (!data) return { series: [] as SeriesMeta[], rows: [] as StackedDayDatum[] };
    const series: SeriesMeta[] = [
      { key: "uncached", label: "未缓存 (Uncached)", color: "#94a3b8" },
      { key: "cached", label: "已缓存 (Cached)", color: "#10b981" },
    ];
    const rows: StackedDayDatum[] = data.daily.map((day) => {
      const cached = Math.min(day.inputTokens, Math.max(0, day.cachedTokens || 0));
      const uncached = Math.max(0, day.inputTokens - cached);
      const rateText =
        day.cacheHitRate !== null ? `缓存命中率 ${day.cacheHitRate}%` : "当日无输入 Token";
      return {
        day: day.day,
        total: day.inputTokens,
        subLabel: rateText,
        values: {
          uncached,
          cached,
        },
      };
    });
    return { series, rows };
  }, [data]);

  const filteredDetails = useMemo(() => {
    const list = data?.dailyDetails || [];
    const kw = detailSearch.trim().toLowerCase();
    if (!kw) return list;
    return list.filter(
      (r) =>
        r.day.toLowerCase().includes(kw) ||
        r.channelLabel.toLowerCase().includes(kw) ||
        r.model.toLowerCase().includes(kw),
    );
  }, [data, detailSearch]);

  const s = data?.summary;
  const successRate =
    s && s.requests > 0 ? `${((s.succeeded / s.requests) * 100).toFixed(1)}%` : "—";

  const kpiStyle: React.CSSProperties = {
    flex: "1 1 180px",
    minWidth: 170,
    padding: "12px 14px",
    borderRadius: 12,
    border: "1px solid var(--app-glass-border)",
    background: "var(--app-glass-surface)",
    backdropFilter: "var(--app-glass-blur)",
    WebkitBackdropFilter: "var(--app-glass-blur)",
    boxShadow: "var(--app-glass-shadow)",
  };

  return (
    <Space direction="vertical" size={16} style={{ width: "100%" }}>
      {/* 顶部筛选控制栏 + 核心 KPI 汇总 */}
      <Card
        size="small"
        title={
          <Space size={8} wrap>
            <span>每日算力监控汇总（按渠道 · 模型型号 · 算力 · 调用次数）</span>
            <Text type="secondary" style={{ fontSize: 12, fontWeight: 400 }}>
              按北京时间（UTC+8）逐日汇总
            </Text>
          </Space>
        }
        extra={
          <Space size={8} wrap>
            <Segmented
              size="small"
              value={metric}
              onChange={(v) => setMetric(v as ComputeMetric)}
              options={[
                { label: "消耗 Token", value: "tokens" },
                { label: "实付费用 (¥)", value: "cost" },
              ]}
            />
            <Segmented
              size="small"
              value={days}
              onChange={(v) => setDays(Number(v))}
              options={[
                { label: "近 7 天", value: 7 },
                { label: "近 14 天", value: 14 },
                { label: "近 30 天", value: 30 },
                { label: "近 90 天", value: 90 },
              ]}
            />
            <Select
              size="small"
              allowClear
              placeholder="全部渠道"
              value={selectedChannel || undefined}
              onChange={(v) => setSelectedChannel(v || "")}
              style={{ width: 140 }}
              options={(data?.availableChannels || []).map((c) => ({
                value: c.key,
                label: c.label,
              }))}
            />
            <Select
              size="small"
              allowClear
              showSearch
              placeholder="全部型号"
              value={selectedModel || undefined}
              onChange={(v) => setSelectedModel(v || "")}
              style={{ width: 170 }}
              options={(data?.availableModels || []).map((m) => ({
                value: m,
                label: m,
              }))}
            />
            <Button
              size="small"
              icon={<ReloadOutlined />}
              loading={q.isFetching}
              onClick={() => void q.refetch()}
            >
              刷新
            </Button>
          </Space>
        }
      >
        <QueryState error={q.error} reload={() => void q.refetch()} />
        <div style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
          <div style={kpiStyle}>
            <Text type="secondary" style={{ fontSize: 12 }}>
              近 {days} 天调用次数
            </Text>
            <div style={{ fontSize: 21, fontWeight: 600, marginTop: 4, fontVariantNumeric: "tabular-nums" }}>
              {(s?.requests ?? 0).toLocaleString("zh-CN")} 次
            </div>
            <Text type="secondary" style={{ fontSize: 12 }}>
              成功 {(s?.succeeded ?? 0).toLocaleString("zh-CN")} · 失败 {s?.failed ?? 0} · 成功率{" "}
              {successRate}
            </Text>
          </div>
          <div style={kpiStyle}>
            <Text type="secondary" style={{ fontSize: 12 }}>
              总消耗算力（Token）
            </Text>
            <div style={{ fontSize: 21, fontWeight: 600, marginTop: 4, fontVariantNumeric: "tabular-nums" }}>
              {formatCompactTokens(s?.totalTokens ?? 0)}
            </div>
            <Text type="secondary" style={{ fontSize: 12 }}>
              输入 {formatCompactTokens(s?.inputTokens ?? 0)} · 输出{" "}
              {formatCompactTokens(s?.outputTokens ?? 0)}
              {s && s.cacheHitRate !== null
                ? ` · 缓存命中 ${s.cacheHitRate}%`
                : ""}
            </Text>
          </div>
          <div style={kpiStyle}>
            <Text type="secondary" style={{ fontSize: 12 }}>
              费用汇总（实付+估算）
            </Text>
            <div style={{ fontSize: 21, fontWeight: 600, marginTop: 4, fontVariantNumeric: "tabular-nums" }}>
              {formatAmountBuckets(s?.amounts, s?.costCny)}
            </div>
            <Text type="secondary" style={{ fontSize: 12 }}>
              折算约 ¥{(s?.costCny ?? 0).toFixed(2)}
              {(s?.estimatedCostCny ?? 0) > 0
                ? `（含单价估算 ¥${(s?.estimatedCostCny ?? 0).toFixed(2)}）`
                : "（均为供应商回传费用）"}
            </Text>
          </div>
          <div style={kpiStyle}>
            <Text type="secondary" style={{ fontSize: 12 }}>
              活跃渠道与型号
            </Text>
            <div style={{ fontSize: 21, fontWeight: 600, marginTop: 4, fontVariantNumeric: "tabular-nums" }}>
              {s?.activeChannels ?? 0} 渠道 · {s?.activeModels ?? 0} 型号
            </div>
            <Text type="secondary" style={{ fontSize: 12 }}>
              有调用天数：{s?.activeDays ?? 0} / {days} 天
            </Text>
          </div>
        </div>
      </Card>

      <Spin spinning={q.isLoading && !data}>
        <Space direction="vertical" size={16} style={{ width: "100%" }}>
          {/* 顶部全宽主图：按型号 / 按渠道每日算力消耗堆叠柱状图 */}
          <Card
            size="small"
            title={
              topDimension === "model"
                ? `按模型型号每日消耗（${metric === "cost" ? "实付费用 ¥" : "Token"}）`
                : `按算力渠道每日消耗（${metric === "cost" ? "实付费用 ¥" : "Token"}）`
            }
            extra={
              <Segmented
                size="small"
                value={topDimension}
                onChange={(v) => setTopDimension(v as "model" | "channel")}
                options={[
                  { label: "按模型型号", value: "model" },
                  { label: "按渠道", value: "channel" },
                ]}
              />
            }
          >
            {data && topChart.series.length > 0 ? (
              <StackedBarChart
                data={topChart.rows}
                series={topChart.series}
                kind={metric}
                height={260}
              />
            ) : (
              <Empty
                image={Empty.PRESENTED_IMAGE_SIMPLE}
                description={
                  metric === "cost"
                    ? "所选周期内暂无供应商回传金额记录，可切换为「消耗 Token」查看完整算力消耗"
                    : "所选周期内暂无模型消耗数据"
                }
              />
            )}
          </Card>

          {/* 下方双栏图表：左（使用类型/渠道面积趋势） + 右（按型号/渠道每日调用次数） */}
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fit, minmax(380px, 1fr))",
              gap: 16,
            }}
          >
            <Card
              size="small"
              title={
                trendDimension === "type"
                  ? `使用类型每日趋势（${metric === "cost" ? "实付费用 ¥" : "Token"}）`
                  : `各渠道每日趋势（${metric === "cost" ? "实付费用 ¥" : "Token"}）`
              }
              extra={
                <Segmented
                  size="small"
                  value={trendDimension}
                  onChange={(v) => setTrendDimension(v as "type" | "channel")}
                  options={[
                    { label: "使用类型", value: "type" },
                    { label: "按渠道", value: "channel" },
                  ]}
                />
              }
            >
              {data && trendChart.series.length > 0 ? (
                <SmoothAreaChart
                  data={trendChart.rows}
                  series={trendChart.series}
                  kind={metric}
                  height={230}
                />
              ) : (
                <Empty
                  image={Empty.PRESENTED_IMAGE_SIMPLE}
                  description="所选周期内暂无趋势数据"
                />
              )}
            </Card>

            <Card
              size="small"
              title={
                reqDimension === "model"
                  ? "按模型型号划分的每日调用次数"
                  : "按算力渠道划分的每日调用次数"
              }
              extra={
                <Segmented
                  size="small"
                  value={reqDimension}
                  onChange={(v) => setReqDimension(v as "model" | "channel")}
                  options={[
                    { label: "按模型型号", value: "model" },
                    { label: "按渠道", value: "channel" },
                  ]}
                />
              }
            >
              {data && requestChart.series.length > 0 ? (
                <StackedBarChart
                  data={requestChart.rows}
                  series={requestChart.series}
                  kind="requests"
                  height={230}
                />
              ) : (
                <Empty
                  image={Empty.PRESENTED_IMAGE_SIMPLE}
                  description="所选周期内暂无调用记录"
                />
              )}
            </Card>
          </div>

          {/* 提示令牌缓存命中率每日堆叠柱状图（已缓存 vs 未缓存输入 Token） */}
          <Card
            size="small"
            title={
              <Space size={8} wrap>
                <span>提示令牌缓存（Prompt Cache 命中监控）</span>
                <Tag color={(s?.cacheHitRate ?? 0) >= 30 ? "green" : "default"}>
                  {s && s.cacheHitRate !== null
                    ? `综合命中率 ${s.cacheHitRate}%（已缓存 ${formatCompactTokens(s.cachedTokens)} / 输入 ${formatCompactTokens(s.inputTokens)}）`
                    : "待采集缓存回执"}
                </Tag>
              </Space>
            }
          >
            {data && (s?.inputTokens ?? 0) > 0 ? (
              <StackedBarChart
                data={cacheChart.rows}
                series={cacheChart.series}
                kind="tokens"
                height={220}
              />
            ) : (
              <Empty
                image={Empty.PRESENTED_IMAGE_SIMPLE}
                description="所选周期内暂无输入 Token 记录"
              />
            )}
          </Card>

          {/* 底部多维监控汇总表：按渠道 / 按模型型号 / 每日渠道×模型明细 */}
          <Card size="small">
            <Tabs
              defaultActiveKey="channel"
              items={[
                {
                  key: "channel",
                  label: `按渠道汇总 (${data?.channels.length ?? 0})`,
                  children: (
                    <Table<AiChannelUsageSummary>
                      rowKey="channelKey"
                      size="small"
                      pagination={false}
                      dataSource={data?.channels || []}
                      locale={{ emptyText: <Empty description="暂无渠道消耗数据" /> }}
                      columns={[
                        {
                          title: "算力渠道",
                          dataIndex: "channelLabel",
                          render: (label: string, r) => (
                            <div>
                              <Text strong>{label}</Text>
                              <div>
                                <Text type="secondary" style={{ fontSize: 11 }}>
                                  {r.channelKey} · {r.modelsCount} 个型号
                                </Text>
                              </div>
                            </div>
                          ),
                        },
                        {
                          title: "调用次数",
                          dataIndex: "requests",
                          sorter: (a, b) => a.requests - b.requests,
                          render: (v: number) => v.toLocaleString("zh-CN"),
                        },
                        {
                          title: "成功 / 失败",
                          render: (_, r) => {
                            const rate =
                              r.requests > 0
                                ? Math.round((r.succeeded / r.requests) * 1000) / 10
                                : 0;
                            return (
                              <span>
                                {r.succeeded} / {r.failed}{" "}
                                <Text type="secondary" style={{ fontSize: 12 }}>
                                  ({rate}%)
                                </Text>
                              </span>
                            );
                          },
                        },
                        {
                          title: "输入 / 输出 Token",
                          render: (_, r) =>
                            `${formatCompactTokens(r.inputTokens)} / ${formatCompactTokens(r.outputTokens)}`,
                        },
                        {
                          title: "总 Token",
                          dataIndex: "totalTokens",
                          sorter: (a, b) => a.totalTokens - b.totalTokens,
                          render: (v: number) => (
                            <Text strong>{formatCompactTokens(v)}</Text>
                          ),
                        },
                        {
                          title: "缓存命中率",
                          dataIndex: "cacheHitRate",
                          sorter: (a, b) => (a.cacheHitRate ?? -1) - (b.cacheHitRate ?? -1),
                          render: (rate: number | null, r) =>
                            rate === null ? (
                              <Text type="secondary">—</Text>
                            ) : (
                              <Tag color={rate >= 40 ? "green" : rate > 0 ? "blue" : "default"}>
                                {rate}% ({formatCompactTokens(r.cachedTokens)})
                              </Tag>
                            ),
                        },
                        {
                          title: "实付费用",
                          render: (_, r) => formatAmountBuckets(r.amounts, r.costCny),
                        },
                        {
                          title: "最近调用",
                          dataIndex: "lastCalledAt",
                          render: (v: string | null) => (v ? when(v) : "—"),
                        },
                      ]}
                    />
                  ),
                },
                {
                  key: "model",
                  label: `按模型型号汇总 (${data?.models.length ?? 0})`,
                  children: (
                    <Table<AiModelUsageSummary>
                      rowKey={(r) => `${r.model}|${r.channelKey}`}
                      size="small"
                      pagination={{ pageSize: 12 }}
                      dataSource={data?.models || []}
                      locale={{ emptyText: <Empty description="暂无模型消耗数据" /> }}
                      columns={[
                        {
                          title: "模型型号",
                          dataIndex: "model",
                          render: (m: string) => <Text strong>{m}</Text>,
                        },
                        {
                          title: "所属渠道",
                          dataIndex: "channelLabel",
                          render: (label: string) => <Tag>{label}</Tag>,
                        },
                        {
                          title: "调用次数",
                          dataIndex: "requests",
                          sorter: (a, b) => a.requests - b.requests,
                          render: (v: number) => v.toLocaleString("zh-CN"),
                        },
                        {
                          title: "成功 / 失败",
                          render: (_, r) => `${r.succeeded} / ${r.failed}`,
                        },
                        {
                          title: "总 Token",
                          dataIndex: "totalTokens",
                          sorter: (a, b) => a.totalTokens - b.totalTokens,
                          render: (v: number) => (
                            <Text strong>{formatCompactTokens(v)}</Text>
                          ),
                        },
                        {
                          title: "缓存命中率",
                          dataIndex: "cacheHitRate",
                          sorter: (a, b) => (a.cacheHitRate ?? -1) - (b.cacheHitRate ?? -1),
                          render: (rate: number | null, r) =>
                            rate === null ? (
                              <Text type="secondary">—</Text>
                            ) : (
                              <Tag color={rate >= 40 ? "green" : rate > 0 ? "blue" : "default"}>
                                {rate}% ({formatCompactTokens(r.cachedTokens)})
                              </Tag>
                            ),
                        },
                        {
                          title: "实付费用",
                          render: (_, r) => formatAmountBuckets(r.amounts, r.costCny),
                        },
                        {
                          title: "最近错误",
                          dataIndex: "lastError",
                          render: (v: string | null) =>
                            v ? <Tag color="error">{v}</Tag> : <Text type="secondary">—</Text>,
                        },
                        {
                          title: "最近调用",
                          dataIndex: "lastCalledAt",
                          render: (v: string | null) => (v ? when(v) : "—"),
                        },
                      ]}
                    />
                  ),
                },
                {
                  key: "daily",
                  label: `每日渠道 × 模型明细 (${filteredDetails.length})`,
                  children: (
                    <Space direction="vertical" size={10} style={{ width: "100%" }}>
                      <Input
                        allowClear
                        size="small"
                        prefix={<SearchOutlined />}
                        placeholder="搜索日期、渠道或模型型号..."
                        value={detailSearch}
                        onChange={(e) => setDetailSearch(e.target.value)}
                        style={{ maxWidth: 280 }}
                      />
                      <Table<AiDailyDetailRow>
                        rowKey="id"
                        size="small"
                        pagination={{ pageSize: 15 }}
                        dataSource={filteredDetails}
                        locale={{ emptyText: <Empty description="暂无每日明细记录" /> }}
                        columns={[
                          {
                            title: "日期（UTC+8）",
                            dataIndex: "day",
                            sorter: (a, b) => a.day.localeCompare(b.day),
                          },
                          {
                            title: "算力渠道",
                            dataIndex: "channelLabel",
                            render: (label: string) => <Tag>{label}</Tag>,
                          },
                          {
                            title: "模型型号",
                            dataIndex: "model",
                            render: (m: string) => <Text strong>{m}</Text>,
                          },
                          {
                            title: "调用次数",
                            dataIndex: "requests",
                            sorter: (a, b) => a.requests - b.requests,
                            render: (v: number) => v.toLocaleString("zh-CN"),
                          },
                          {
                            title: "成功 / 失败",
                            render: (_, r) => `${r.succeeded} / ${r.failed}`,
                          },
                          {
                            title: "输入 / 输出 Token",
                            render: (_, r) =>
                              `${formatCompactTokens(r.inputTokens)} / ${formatCompactTokens(r.outputTokens)}`,
                          },
                          {
                            title: "总 Token",
                            dataIndex: "totalTokens",
                            sorter: (a, b) => a.totalTokens - b.totalTokens,
                            render: (v: number) => (
                              <Text strong>{formatCompactTokens(v)}</Text>
                            ),
                          },
                          {
                            title: "实付费用",
                            render: (_, r) => formatAmountBuckets(r.amounts, r.costCny),
                          },
                        ]}
                      />
                    </Space>
                  ),
                },
              ]}
            />
          </Card>
        </Space>
      </Spin>
    </Space>
  );
}
