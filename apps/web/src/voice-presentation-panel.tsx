import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import type { CSSProperties, RefObject } from "react";
import { createPortal } from "react-dom";
import {
  CaretRightOutlined,
  CloseOutlined,
  LeftOutlined,
  MinusOutlined,
  PauseOutlined,
  RightOutlined,
} from "@ant-design/icons";
import {
  presentationMediaUrl,
  type PresentationChart,
  type PresentationSlide,
  type PresentationVisual,
} from "../../../packages/contracts/src/assistant-presentation";
import { usePresentationStore } from "./voice-presentation-store";
import {
  presentationAspect,
  presentationDensity,
  presentationMaxFit,
  presentationMinFit,
  presentationPanelWidth,
} from "./voice-presentation-size";
import "./voice-presentation.css";

const palette = [
  "var(--app-accent)",
  "#38bdf8",
  "#34d399",
  "#a78bfa",
  "#fbbf24",
  "#fb7185",
];
const format = (value: number) =>
  value.toLocaleString("zh-CN", { maximumFractionDigits: 2 });

/** 生成无过冲的温和三次贝塞尔平滑路径，保证曲线贴合真实极值。 */
function smoothLinePath(points: { x: number; y: number }[]) {
  if (!points.length) return "";
  if (points.length === 1) return `M ${points[0].x} ${points[0].y}`;
  let d = `M ${points[0].x.toFixed(1)} ${points[0].y.toFixed(1)}`;
  for (let i = 1; i < points.length; i++) {
    const p0 = points[i - 1],
      p1 = points[i];
    const dx = (p1.x - p0.x) * 0.42;
    d += ` C ${(p0.x + dx).toFixed(1)} ${p0.y.toFixed(1)}, ${(p1.x - dx).toFixed(1)} ${p1.y.toFixed(1)}, ${p1.x.toFixed(1)} ${p1.y.toFixed(1)}`;
  }
  return d;
}

/** 轻量高亮要点中的金额、百分比和带单位数字。 */
function renderBulletText(text: string) {
  const parts = text.split(
    /([¥￥$]?\d[\d,.]*(?:\s*(?:万元|亿元|万|亿|元|单|件|款|人|次|个|天|小时|%|％))|[¥￥$]\d[\d,.]*|\d[\d,.]+%)/g,
  );
  return parts.map((part, idx) =>
    idx % 2 === 1 && part ? (
      <em key={idx} className="voice-presentation-metric">
        {part}
      </em>
    ) : (
      part
    ),
  );
}

export function PresentationChartView({ chart }: { chart: PresentationChart }) {
  const rawUid = useId();
  const uid = rawUid.replace(/[^a-zA-Z0-9_-]/g, "");
  const width = 380,
    height = 200,
    padLeft = 46,
    padRight = 22,
    padTop = 26,
    padBottom = 26;
  if (chart.chart === "pie") {
    const values = chart.series[0]?.values ?? [];
    const total = values.reduce((sum, v) => sum + Math.max(0, v), 0) || 1;
    let angle = -Math.PI / 2;
    const r = 64,
      ir = 38,
      cx = 86,
      cy = height / 2;
    let maxIdx = 0;
    values.forEach((v, i) => {
      if (v > (values[maxIdx] ?? -Infinity)) maxIdx = i;
    });
    const topShare = Math.round(((values[maxIdx] ?? 0) / total) * 1000) / 10;
    const topLabel = chart.labels[maxIdx] ?? "";
    return (
      <svg
        className="voice-presentation-chart"
        viewBox={`0 0 ${width} ${height}`}
        role="img"
        aria-label={`饼图：${chart.labels.join("、")}`}
      >
        {values.map((value, i) => {
          const share = Math.max(0, value) / total;
          const start = angle;
          angle += share * Math.PI * 2;
          const large = share > 0.5 ? 1 : 0;
          if (share <= 0) return null;
          if (share >= 0.9999) {
            return (
              <circle
                key={i}
                cx={cx}
                cy={cy}
                r={(r + ir) / 2}
                fill="none"
                stroke={palette[i % palette.length]}
                strokeWidth={r - ir}
                className="voice-presentation-pie"
                style={{ animationDelay: `${i * 70}ms` }}
              />
            );
          }
          const ox1 = cx + r * Math.cos(start),
            oy1 = cy + r * Math.sin(start),
            ox2 = cx + r * Math.cos(angle),
            oy2 = cy + r * Math.sin(angle);
          const ix1 = cx + ir * Math.cos(angle),
            iy1 = cy + ir * Math.sin(angle),
            ix2 = cx + ir * Math.cos(start),
            iy2 = cy + ir * Math.sin(start);
          const d = `M ${ox1} ${oy1} A ${r} ${r} 0 ${large} 1 ${ox2} ${oy2} L ${ix1} ${iy1} A ${ir} ${ir} 0 ${large} 0 ${ix2} ${iy2} Z`;
          return (
            <path
              key={i}
              className="voice-presentation-pie"
              style={{ animationDelay: `${i * 70}ms` }}
              d={d}
              fill={palette[i % palette.length]}
              stroke="var(--app-surface)"
              strokeWidth={1.5}
              strokeLinejoin="round"
            >
              <title>{`${chart.labels[i] ?? ""}：${Math.round(share * 1000) / 10}%`}</title>
            </path>
          );
        })}
        <text
          x={cx}
          y={cy - 2}
          textAnchor="middle"
          className="voice-presentation-donut-value"
        >
          {topShare}%
        </text>
        <text
          x={cx}
          y={cy + 14}
          textAnchor="middle"
          className="voice-presentation-donut-label"
        >
          {topLabel.length > 6 ? topLabel.slice(0, 5) + "…" : topLabel}
        </text>
        {chart.labels.slice(0, 7).map((label, i) => {
          const pct = Math.round(((values[i] ?? 0) / total) * 1000) / 10;
          const rowY = 30 + i * 22;
          return (
            <g key={label + i} transform={`translate(174 ${rowY})`}>
              <circle cx="5" cy="5" r="4" fill={palette[i % palette.length]} />
              <text x="16" y="8.5" className="voice-presentation-chart-label">
                {label.length > 10 ? label.slice(0, 9) + "…" : label}
              </text>
              <text
                x={width - 174 - 8}
                y="8.5"
                textAnchor="end"
                className="voice-presentation-chart-value"
              >
                {pct}%
              </text>
            </g>
          );
        })}
      </svg>
    );
  }
  const all = chart.series.flatMap((s) => s.values);
  const max = Math.max(0, ...all),
    min = Math.min(0, ...all);
  const span = max - min || 1;
  const n = chart.labels.length;
  const plotW = width - padLeft - padRight;
  const plotH = height - padTop - padBottom;
  const x = (i: number) =>
    chart.chart === "bar"
      ? padLeft + (plotW * (i + 0.5)) / Math.max(1, n)
      : padLeft + plotW * (n <= 1 ? 0.5 : i / (n - 1));
  const y = (v: number) => height - padBottom - (plotH * (v - min)) / span;
  const group = plotW / Math.max(1, n);
  const barWidth = Math.min(28, Math.max(4, (group * 0.58) / chart.series.length));
  const every = Math.max(1, Math.ceil(n / 7));
  const showValues = chart.series.length === 1 && n <= 7;
  return (
    <svg
      className="voice-presentation-chart"
      viewBox={`0 0 ${width} ${height}`}
      role="img"
      aria-label={`${chart.chart === "bar" ? "柱状图" : "折线图"}：${chart.series.map((s) => s.name).join("、")}`}
    >
      <defs>
        {chart.series.map((_, si) => {
          const color = palette[si % palette.length];
          return (
            <linearGradient
              key={si}
              id={`vp-grad-${uid}-${si}`}
              x1="0"
              y1="0"
              x2="0"
              y2="1"
            >
              <stop
                offset="0%"
                stopColor={color}
                stopOpacity={chart.chart === "bar" ? 0.92 : 0.24}
              />
              <stop
                offset="100%"
                stopColor={color}
                stopOpacity={chart.chart === "bar" ? 0.45 : 0}
              />
            </linearGradient>
          );
        })}
      </defs>
      {[0, 0.5, 1].map((t) => {
        const gy = y(min + t * span);
        return (
          <g key={t}>
            <line
              x1={padLeft}
              x2={width - padRight}
              y1={gy}
              y2={gy}
              className={
                t === 0
                  ? "voice-presentation-grid is-base"
                  : "voice-presentation-grid"
              }
            />
            <text
              x={padLeft - 8}
              y={gy + 3.5}
              textAnchor="end"
              className="voice-presentation-chart-label"
            >
              {format(min + t * span)}
            </text>
          </g>
        );
      })}
      {chart.series.map((s, si) => {
        const color = palette[si % palette.length];
        if (chart.chart === "bar") {
          return s.values.map((v, i) => {
            const bx =
              x(i) - (barWidth * chart.series.length) / 2 + si * barWidth;
            const by = Math.min(y(v), y(0));
            const bh = Math.max(2, Math.abs(y(v) - y(0)));
            return (
              <g key={`${si}-${i}`}>
                <rect
                  className="voice-presentation-bar"
                  style={{ animationDelay: `${i * 40}ms` }}
                  x={bx}
                  y={by}
                  width={Math.max(2, barWidth - 2)}
                  height={bh}
                  rx={4}
                  fill={`url(#vp-grad-${uid}-${si})`}
                >
                  <title>{`${chart.labels[i]} ${s.name}：${format(v)}${chart.unit ?? ""}`}</title>
                </rect>
                {showValues && (
                  <text
                    x={bx + Math.max(2, barWidth - 2) / 2}
                    y={Math.max(padTop - 4, by - 6)}
                    textAnchor="middle"
                    className="voice-presentation-chart-value"
                  >
                    {format(v)}
                  </text>
                )}
              </g>
            );
          });
        }
        const pts = s.values.map((v, i) => ({ x: x(i), y: y(v) }));
        const lineD = smoothLinePath(pts);
        const baseY = y(min);
        const areaD =
          pts.length >= 2
            ? `${lineD} L ${pts[pts.length - 1].x.toFixed(1)} ${baseY.toFixed(1)} L ${pts[0].x.toFixed(1)} ${baseY.toFixed(1)} Z`
            : "";
        return (
          <g key={si}>
            {areaD && (
              <path
                d={areaD}
                fill={`url(#vp-grad-${uid}-${si})`}
                className="voice-presentation-area"
              />
            )}
            <path
              className="voice-presentation-line"
              fill="none"
              stroke={color}
              strokeWidth={2.4}
              strokeLinejoin="round"
              strokeLinecap="round"
              pathLength={1}
              d={lineD}
            />
            {pts.map((pt, i) => {
              const v = s.values[i];
              return (
                <g key={i}>
                  <circle
                    cx={pt.x}
                    cy={pt.y}
                    r={5.5}
                    fill={color}
                    opacity={0.18}
                  />
                  <circle
                    cx={pt.x}
                    cy={pt.y}
                    r={2.8}
                    fill={color}
                    stroke="var(--app-surface)"
                    strokeWidth={1.4}
                  >
                    <title>{`${chart.labels[i]} ${s.name}：${format(v)}${chart.unit ?? ""}`}</title>
                  </circle>
                  {showValues && (
                    <text
                      x={pt.x}
                      y={Math.max(padTop - 4, pt.y - 9)}
                      textAnchor="middle"
                      className="voice-presentation-chart-value"
                    >
                      {format(v)}
                    </text>
                  )}
                </g>
              );
            })}
          </g>
        );
      })}
      {chart.labels.map((label, i) =>
        i % every ? null : (
          <text
            key={label + i}
            x={x(i)}
            y={height - 7}
            textAnchor="middle"
            className="voice-presentation-chart-label"
          >
            {label}
          </text>
        ),
      )}
      {chart.series.length > 1 &&
        chart.series.map((s, si) => (
          <g key={s.name + si} transform={`translate(${padLeft + si * 82} 6)`}>
            <circle cx="5" cy="5" r="4" fill={palette[si % palette.length]} />
            <text x="13" y="8.5" className="voice-presentation-chart-label">
              {s.name}
            </text>
          </g>
        ))}
      {chart.unit && (
        <text
          x={width - padRight}
          y={13}
          textAnchor="end"
          className="voice-presentation-chart-label"
        >
          单位：{chart.unit}
        </text>
      )}
    </svg>
  );
}

const reducedMotion = () =>
  !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
const normalize = (v: string) => v.replace(/\s+/g, "").toLowerCase();
/** Find the most specific visible element on the page that shows the text. */
export function findSpotlightTarget(target: string): HTMLElement | null {
  const wanted = normalize(target);
  if (wanted.length < 2) return null;
  let best: HTMLElement | null = null,
    bestLength = Infinity;
  const visible = (el: HTMLElement) => {
    if (
      el.closest(
        ".voice-presentation, .voice-presentation-spotlight, [hidden], [aria-hidden='true']",
      )
    )
      return false;
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  };
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const parent = node.parentElement;
    if (!parent || !normalize(node.textContent || "").includes(wanted))
      continue;
    if (!visible(parent)) continue;
    const length = normalize(parent.textContent || "").length;
    if (length < bestLength) {
      best = parent;
      bestLength = length;
    }
  }
  if (best) {
    // Lift to a readable block (card, cell, button) when the match is a tiny span.
    const block = best.closest<HTMLElement>(
      "button, a, th, td, li, label, .ant-card, .ant-statistic, [class*='card'], [class*='metric'], h1, h2, h3, h4",
    );
    if (
      block &&
      visible(block) &&
      normalize(block.textContent || "").length < 160
    )
      return block;
    return best;
  }
  for (const el of document.body.querySelectorAll<HTMLElement>("body *")) {
    const text = normalize(el.textContent || "");
    if (text.length >= bestLength || !text.includes(wanted) || !visible(el))
      continue;
    best = el;
    bestLength = text.length;
  }
  return best;
}

function Spotlight({ target }: { target: string }) {
  const [rect, setRect] = useState<DOMRect | null>(null);
  useEffect(() => {
    const el = findSpotlightTarget(target);
    if (!el) {
      setRect(null);
      return;
    }
    el.scrollIntoView?.({
      block: "center",
      inline: "nearest",
      behavior: reducedMotion() ? "auto" : "smooth",
    });
    let frame = 0;
    const update = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() =>
        setRect(el.isConnected ? el.getBoundingClientRect() : null),
      );
    };
    update();
    const timer = setInterval(update, 500);
    window.addEventListener("scroll", update, true);
    window.addEventListener("resize", update);
    return () => {
      cancelAnimationFrame(frame);
      clearInterval(timer);
      window.removeEventListener("scroll", update, true);
      window.removeEventListener("resize", update);
    };
  }, [target]);
  if (!rect) return null;
  return createPortal(
    <div
      className="voice-presentation-spotlight"
      aria-hidden="true"
      style={{
        left: rect.left - 6,
        top: rect.top - 6,
        width: rect.width + 12,
        height: rect.height + 12,
      }}
    />,
    document.body,
  );
}

function Visual({ visual }: { visual: PresentationVisual }) {
  const [failed, setFailed] = useState(false);
  if (visual.type === "image" || visual.type === "video") {
    // Defence in depth: re-check the allow-list right before rendering.
    const url = presentationMediaUrl(
      visual.url,
      visual.type,
      window.location.origin,
    );
    if (!url || failed)
      return (
        <div className="voice-presentation-media-missing">
          {visual.alt || "素材暂时无法显示"}
        </div>
      );
    return visual.type === "image" ? (
      <figure className="voice-presentation-media">
        <img
          src={url}
          alt={visual.alt}
          referrerPolicy="no-referrer"
          onError={() => setFailed(true)}
        />
        {visual.alt && <figcaption>{visual.alt}</figcaption>}
      </figure>
    ) : (
      <figure className="voice-presentation-media">
        <video
          src={url}
          muted
          autoPlay={!reducedMotion()}
          loop
          playsInline
          controls={reducedMotion()}
          aria-label={visual.alt || "演示视频"}
          onError={() => setFailed(true)}
        />
        {visual.alt && <figcaption>{visual.alt}</figcaption>}
      </figure>
    );
  }
  if (visual.type === "chart") return <PresentationChartView chart={visual} />;
  if (visual.type === "highlight")
    return (
      <div className={`voice-presentation-highlight effect-${visual.effect}`}>
        <strong>{visual.text}</strong>
        {visual.caption && <span>{visual.caption}</span>}
      </div>
    );
  return (
    <div className="voice-presentation-spot-note">
      <span className="voice-presentation-spot-dot" />
      已在页面上标出「{visual.target}」
      {visual.caption ? `：${visual.caption}` : ""}
      <Spotlight target={visual.target} />
    </div>
  );
}

/** Shrink text until the slide fits its 21:9 frame; line-clamp only as a last resort. */
function useFitText(
  root: RefObject<HTMLDivElement | null>,
  slide: PresentationSlide,
) {
  useLayoutEffect(() => {
    const el = root.current;
    if (!el) return;
    const text = () =>
      el.querySelector<HTMLElement>(".voice-presentation-text");
    const overflowing = () => {
      const column = text();
      if (!column) return false;
      return [column, ...column.querySelectorAll<HTMLElement>("*")].some(
        (node) =>
          node.scrollHeight > node.clientHeight + 1 ||
          node.scrollWidth > node.clientWidth + 1,
      );
    };
    // Start large and step down, so sparse slides use the space and dense
    // slides shrink until every line is visible.
    const fit = () => {
      let scale = presentationMaxFit;
      el.dataset.clamped = "false";
      el.style.setProperty("--fit", String(scale));
      while (overflowing() && scale > presentationMinFit) {
        scale = Math.round((scale - 0.05) * 100) / 100;
        el.style.setProperty("--fit", String(scale));
      }
      if (overflowing()) el.dataset.clamped = "true";
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(el);
    return () => observer.disconnect();
  }, [root, slide]);
}

export function PresentationSlideView({ slide }: { slide: PresentationSlide }) {
  const root = useRef<HTMLDivElement>(null);
  useFitText(root, slide);
  return (
    <div
      ref={root}
      className={`voice-presentation-slide ${slide.visual ? "with-visual" : "text-only"}`}
      style={
        {
          "--density": presentationDensity(
            slide.bullets.length,
            slide.title.length,
          ),
        } as CSSProperties
      }
    >
      <div className="voice-presentation-text">
        <h3>{slide.title}</h3>
        {slide.bullets.length > 0 && (
          <ul>
            {slide.bullets.map((b, i) => (
              <li key={i} style={{ animationDelay: `${120 + i * 90}ms` }}>
                {renderBulletText(b)}
              </li>
            ))}
          </ul>
        )}
      </div>
      {slide.visual && (
        <div
          className={`voice-presentation-visual visual-${slide.visual.type}`}
        >
          <Visual visual={slide.visual} />
        </div>
      )}
    </div>
  );
}

const typing = (target: EventTarget | null) =>
  target instanceof HTMLElement &&
  (target.isContentEditable ||
    /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName));

/**
 * Translucent deck shown while 小序 narrates during a realtime call. It sits
 * centre-right, away from the sidebar mascot, and never blocks the page: only
 * the panel itself receives pointer events.
 */
export function VoicePresentationPanel({
  voiceActive,
  speaking,
  caption,
}: {
  voiceActive: boolean;
  speaking: boolean;
  caption?: { id: string; text: string };
}) {
  const state = usePresentationStore();
  const { deck, index, paused, minimized, ended, dispatch } = state;
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const [requestedWidth, setRequestedWidth] = useState<number>();
  const [viewport, setViewport] = useState(() => ({
    width: window.innerWidth,
    height: window.innerHeight,
  }));
  const resize = useRef<{ x: number; y: number; width: number } | null>(null);
  const drag = useRef<{ x: number; y: number; ox: number; oy: number } | null>(
    null,
  );
  const wasActive = useRef(voiceActive);
  const speakingRef = useRef(speaking);
  speakingRef.current = speaking;
  useEffect(() => {
    if (wasActive.current && !voiceActive) dispatch({ type: "call-ended" });
    wasActive.current = voiceActive;
  }, [voiceActive, dispatch]);
  useEffect(() => {
    if (caption)
      dispatch({ type: "transcript", id: caption.id, text: caption.text });
  }, [caption?.id, caption?.text, dispatch]);
  useEffect(() => {
    if (!deck || paused || ended) return;
    let last = performance.now();
    const timer = setInterval(() => {
      const now = performance.now();
      dispatch({ type: "tick", ms: now - last, speaking: speakingRef.current });
      last = now;
    }, 250);
    return () => clearInterval(timer);
  }, [deck, paused, ended, dispatch]);
  useEffect(() => setOffset({ x: 0, y: 0 }), [deck?.id]);
  useEffect(() => {
    const update = () =>
      setViewport({ width: window.innerWidth, height: window.innerHeight });
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, []);
  useEffect(() => {
    if (!deck) return;
    const key = (e: KeyboardEvent) => {
      if (typing(e.target) || e.altKey || e.ctrlKey || e.metaKey) return;
      if (e.key === "ArrowRight") dispatch({ type: "next" });
      else if (e.key === "ArrowLeft") dispatch({ type: "prev" });
      else if (e.key === "Escape") dispatch({ type: "close" });
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [deck, dispatch]);
  if (!deck) return null;
  const slide = deck.slides[index];
  const total = deck.slides.length;
  const progress = Math.min(1, state.elapsed / (slide.seconds * 1000));
  const width = presentationPanelWidth(viewport, requestedWidth);
  if (minimized)
    return createPortal(
      <button
        type="button"
        className="voice-presentation voice-presentation-pill"
        onClick={() => dispatch({ type: "minimize", minimized: false })}
        aria-label={`展开演示：${deck.title}，第${index + 1}页，共${total}页`}
      >
        <span className="voice-presentation-pill-dot" />
        演示 {index + 1}/{total}
      </button>,
      document.body,
    );
  return createPortal(
    <div
      className="voice-presentation"
      role="dialog"
      aria-modal="false"
      aria-label={`小序演示：${deck.title}`}
      tabIndex={-1}
      style={{
        width,
        transform: `translate(${offset.x}px, calc(-50% + ${offset.y}px))`,
      }}
    >
      <header
        className="voice-presentation-header"
        onPointerDown={(e) => {
          if ((e.target as HTMLElement).closest("button")) return;
          drag.current = {
            x: e.clientX,
            y: e.clientY,
            ox: offset.x,
            oy: offset.y,
          };
          (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
        }}
        onPointerMove={(e) => {
          const d = drag.current;
          if (!d) return;
          setOffset({ x: d.ox + e.clientX - d.x, y: d.oy + e.clientY - d.y });
        }}
        onPointerUp={() => {
          drag.current = null;
        }}
      >
        <span className="voice-presentation-title" title={deck.title}>
          <span
            className={`voice-presentation-live-dot${ended ? " is-ended" : ""}`}
            aria-hidden="true"
          />
          {deck.title}
          {ended && (
            <em className="voice-presentation-ended">
              · 通话已结束，可继续翻看或关闭
            </em>
          )}
        </span>
        <span className="voice-presentation-count" aria-live="polite">
          {index + 1}/{total}
        </span>
        <button
          type="button"
          aria-label="最小化演示"
          onClick={() => dispatch({ type: "minimize", minimized: true })}
        >
          <MinusOutlined />
        </button>
        <button
          type="button"
          aria-label="关闭演示"
          onClick={() => dispatch({ type: "close" })}
        >
          <CloseOutlined />
        </button>
      </header>
      <div className="voice-presentation-stage" key={`${deck.id}:${index}`}>
        <PresentationSlideView slide={slide} />
      </div>
      <footer className="voice-presentation-footer">
        <button
          type="button"
          aria-label="上一页"
          disabled={index === 0}
          onClick={() => dispatch({ type: "prev" })}
        >
          <LeftOutlined />
        </button>
        <div
          className="voice-presentation-dots"
          role="tablist"
          aria-label="演示页"
        >
          {deck.slides.map((s, i) => (
            <button
              key={i}
              type="button"
              role="tab"
              aria-selected={i === index}
              aria-label={`第${i + 1}页：${s.title}`}
              className={i === index ? "active" : i < index ? "seen" : ""}
              onClick={() => dispatch({ type: "goto", index: i })}
            >
              {i === index && !paused && !ended && (
                <i style={{ transform: `scaleX(${progress})` }} />
              )}
            </button>
          ))}
        </div>
        <button
          type="button"
          aria-label="下一页"
          disabled={index === total - 1}
          onClick={() => dispatch({ type: "next" })}
        >
          <RightOutlined />
        </button>
        <button
          type="button"
          className="voice-presentation-pause"
          aria-label={paused ? "继续自动翻页" : "暂停自动翻页"}
          aria-pressed={paused}
          disabled={ended}
          onClick={() => dispatch({ type: "pause" })}
        >
          {paused ? <CaretRightOutlined /> : <PauseOutlined />}
        </button>
      </footer>
      <div
        className="voice-presentation-resize"
        role="separator"
        aria-label="拖动调整演示面板大小（保持21:9）"
        onPointerDown={(e) => {
          resize.current = { x: e.clientX, y: e.clientY, width };
          (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
          e.preventDefault();
        }}
        onPointerMove={(e) => {
          const r = resize.current;
          if (!r) return;
          // The panel is anchored on the right: dragging left or down grows it.
          const byX = r.width - (e.clientX - r.x);
          const byY = r.width + (e.clientY - r.y) * presentationAspect;
          setRequestedWidth(
            presentationPanelWidth(
              viewport,
              Math.abs(byX - r.width) >= Math.abs(byY - r.width) ? byX : byY,
            ),
          );
        }}
        onPointerUp={() => {
          resize.current = null;
        }}
        onDoubleClick={() => setRequestedWidth(undefined)}
      />
    </div>,
    document.body,
  );
}
