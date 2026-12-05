import {
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import {
  ApartmentOutlined,
  ArrowRightOutlined,
  AudioOutlined,
  CameraOutlined,
  CloseOutlined,
  LineChartOutlined,
  PictureOutlined,
  RadarChartOutlined,
  TeamOutlined,
  VideoCameraOutlined,
} from "@ant-design/icons";
import { Button } from "antd";
import { useNavigate } from "react-router-dom";
import { AssistantHubContext } from "./assistant-hub-context";
import {
  WELCOME_FEATURE_POOL,
  buildDecodeFrame,
  pickWelcomeShowcase,
  type PlacedWelcomeFeature,
  type WelcomeFeatureAction,
} from "./workspace-welcome-features";
import "./workspace-welcome-cards.css";

const FEATURE_ICONS: Record<string, ReactNode> = {
  "ai-smart-edit": <VideoCameraOutlined />,
  "ai-retouch": <CameraOutlined />,
  "ai-image-gen": <PictureOutlined />,
  "audio-clone": <AudioOutlined />,
  "ai-team-swarm": <TeamOutlined />,
  "knowledge-sphere": <ApartmentOutlined />,
  "ai-analytics": <LineChartOutlined />,
  "competitor-decode": <RadarChartOutlined />,
};

const MAGNET_RADIUS = 152;
const MAGNET_MAX_SHIFT = 14;
const BTN_MAGNET_MAX_SHIFT = 5;

function prefersReducedMotion() {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

/** 标题机器码快速滚动 → 逐字打字机翻译为可读文字 + 待输入光标闪烁。 */
function MachineDecodeTitle({
  text,
  delayMs = 0,
  scrambleDurationMs = 420,
  charIntervalMs = 92,
  seed = 7,
  className = "",
}: {
  text: string;
  delayMs?: number;
  scrambleDurationMs?: number;
  charIntervalMs?: number;
  seed?: number;
  className?: string;
}) {
  const reduced = prefersReducedMotion();
  const [frame, setFrame] = useState(() =>
    reduced
      ? { decodedText: text, scrambleText: "", done: true }
      : { decodedText: "", scrambleText: "", done: false },
  );

  useEffect(() => {
    if (reduced) {
      setFrame({ decodedText: text, scrambleText: "", done: true });
      return;
    }
    let rafId = 0;
    let lastPaint = 0;
    const startAt = performance.now() + delayMs;

    const tick = (now: number) => {
      const elapsed = now - startAt;
      if (elapsed < 0) {
        rafId = requestAnimationFrame(tick);
        return;
      }
      if (now - lastPaint >= 34 || lastPaint === 0) {
        lastPaint = now;
        const next = buildDecodeFrame(text, elapsed, {
          scrambleDurationMs,
          charIntervalMs,
          seed,
        });
        setFrame((prev) =>
          prev.decodedText === next.decodedText &&
          prev.scrambleText === next.scrambleText &&
          prev.done === next.done
            ? prev
            : next,
        );
        if (next.done) return;
      }
      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [text, delayMs, scrambleDurationMs, charIntervalMs, seed, reduced]);

  return (
    <span className={`welcome-decode-title ${className}`.trim()} aria-label={text}>
      <span className="welcome-decode-readable">{frame.decodedText}</span>
      {frame.scrambleText && (
        <span className="welcome-decode-code" aria-hidden="true">
          {frame.scrambleText}
        </span>
      )}
      <span
        className={`welcome-decode-cursor${frame.done ? " is-idle" : " is-active"}`}
        aria-hidden="true"
      />
    </span>
  );
}

/** 带轻量鼠标磁吸吸附的交互按钮。 */
function MagneticButton({
  className = "",
  onClick,
  type = "default",
  children,
}: {
  className?: string;
  onClick: () => void;
  type?: "primary" | "default";
  children: ReactNode;
}) {
  const wrapRef = useRef<HTMLSpanElement>(null);
  return (
    <span
      ref={wrapRef}
      className={`welcome-magnetic-wrap ${className}`.trim()}
      onPointerMove={(event) => {
        if (event.pointerType === "touch" || prefersReducedMotion()) return;
        const el = wrapRef.current;
        if (!el) return;
        const rect = el.getBoundingClientRect();
        const dx = (event.clientX - (rect.left + rect.width / 2)) / (rect.width / 2);
        const dy = (event.clientY - (rect.top + rect.height / 2)) / (rect.height / 2);
        const tx = Math.max(-BTN_MAGNET_MAX_SHIFT, Math.min(BTN_MAGNET_MAX_SHIFT, dx * BTN_MAGNET_MAX_SHIFT));
        const ty = Math.max(-BTN_MAGNET_MAX_SHIFT, Math.min(BTN_MAGNET_MAX_SHIFT, dy * BTN_MAGNET_MAX_SHIFT));
        el.style.setProperty("--btn-mag-x", `${tx.toFixed(1)}px`);
        el.style.setProperty("--btn-mag-y", `${ty.toFixed(1)}px`);
      }}
      onPointerLeave={() => {
        const el = wrapRef.current;
        if (!el) return;
        el.style.setProperty("--btn-mag-x", "0px");
        el.style.setProperty("--btn-mag-y", "0px");
      }}
    >
      <Button type={type} onClick={onClick}>
        {children}
      </Button>
    </span>
  );
}

type ExpandedCardState = {
  item: PlacedWelcomeFeature;
  originRect: DOMRect;
  closing: boolean;
};

/** 待命欢迎页：随机漂浮 AI 能力星场、鼠标磁吸吸附与原位 FLIP 展开/收回详情面板。 */
export function WorkspaceWelcomeCards({ hidden = false }: { hidden?: boolean }) {
  const navigate = useNavigate();
  const hub = useContext(AssistantHubContext);
  const stageRef = useRef<HTMLDivElement>(null);
  const cardRefs = useRef<Map<string, HTMLButtonElement>>(new Map());
  const detailRef = useRef<HTMLElement>(null);
  const closeTimerRef = useRef<number | undefined>(undefined);
  const magnetRafRef = useRef<number>(0);
  const pointerRef = useRef<{ x: number; y: number } | null>(null);

  // 每次进入待命欢迎页随机抽取 6 项代表性 AI 功能。
  const items = useMemo(
    () => pickWelcomeShowcase(WELCOME_FEATURE_POOL, 6),
    [],
  );

  const [expanded, setExpanded] = useState<ExpandedCardState | null>(null);

  const resetAllMagnets = useCallback(() => {
    for (const el of cardRefs.current.values()) {
      el.style.setProperty("--mag-x", "0px");
      el.style.setProperty("--mag-y", "0px");
      el.removeAttribute("data-magnet");
    }
  }, []);

  // 鼠标靠近小卡片时实时计算磁力吸附位移（通过 CSS 变量直写，零 React 重渲染）。
  const updateMagnets = useCallback(() => {
    magnetRafRef.current = 0;
    const pointer = pointerRef.current;
    if (!pointer || expanded || hidden || prefersReducedMotion()) {
      resetAllMagnets();
      return;
    }
    for (const el of cardRefs.current.values()) {
      const rect = el.getBoundingClientRect();
      if (!rect.width || !rect.height) continue;
      const cx = rect.left + rect.width / 2;
      const cy = rect.top + rect.height / 2;
      const dx = pointer.x - cx;
      const dy = pointer.y - cy;
      const dist = Math.hypot(dx, dy);
      if (dist < MAGNET_RADIUS) {
        const strength = Math.pow(1 - dist / MAGNET_RADIUS, 1.35);
        const tx = Math.max(
          -MAGNET_MAX_SHIFT,
          Math.min(MAGNET_MAX_SHIFT, dx * strength * 0.28),
        );
        const ty = Math.max(
          -MAGNET_MAX_SHIFT,
          Math.min(MAGNET_MAX_SHIFT, dy * strength * 0.28),
        );
        el.style.setProperty("--mag-x", `${tx.toFixed(1)}px`);
        el.style.setProperty("--mag-y", `${ty.toFixed(1)}px`);
        el.setAttribute("data-magnet", "true");
      } else if (el.hasAttribute("data-magnet")) {
        el.style.setProperty("--mag-x", "0px");
        el.style.setProperty("--mag-y", "0px");
        el.removeAttribute("data-magnet");
      }
    }
  }, [expanded, hidden, resetAllMagnets]);

  // 在待命舞台开启时监听全局指针位置，确保鼠标靠近小卡片周围 152px 感应场即触发主动磁吸。
  useEffect(() => {
    if (expanded || hidden || prefersReducedMotion()) {
      pointerRef.current = null;
      if (magnetRafRef.current) {
        window.cancelAnimationFrame(magnetRafRef.current);
        magnetRafRef.current = 0;
      }
      resetAllMagnets();
      return;
    }
    const onPointerMove = (event: PointerEvent) => {
      if (event.pointerType === "touch") return;
      pointerRef.current = { x: event.clientX, y: event.clientY };
      if (!magnetRafRef.current) {
        magnetRafRef.current = window.requestAnimationFrame(updateMagnets);
      }
    };
    const onPointerLeave = () => {
      pointerRef.current = null;
      if (magnetRafRef.current) {
        window.cancelAnimationFrame(magnetRafRef.current);
        magnetRafRef.current = 0;
      }
      resetAllMagnets();
    };
    window.addEventListener("pointermove", onPointerMove, { passive: true });
    window.addEventListener("blur", onPointerLeave);
    document.addEventListener("mouseleave", onPointerLeave);
    return () => {
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("blur", onPointerLeave);
      document.removeEventListener("mouseleave", onPointerLeave);
      if (magnetRafRef.current) {
        window.cancelAnimationFrame(magnetRafRef.current);
        magnetRafRef.current = 0;
      }
    };
  }, [expanded, hidden, updateMagnets, resetAllMagnets]);

  useEffect(() => {
    if (hidden) {
      setExpanded(null);
      resetAllMagnets();
    }
  }, [hidden, resetAllMagnets]);

  useEffect(() => {
    return () => {
      if (magnetRafRef.current) window.cancelAnimationFrame(magnetRafRef.current);
      if (closeTimerRef.current) window.clearTimeout(closeTimerRef.current);
    };
  }, []);

  /** 计算详情卡片相对原位小卡片的 FLIP 逆变换。 */
  const computeFlipTransform = useCallback(
    (cardEl: HTMLElement, originRect: DOMRect) => {
      const targetRect = cardEl.getBoundingClientRect();
      if (!targetRect.width || !targetRect.height) return null;
      const dx =
        originRect.left +
        originRect.width / 2 -
        (targetRect.left + targetRect.width / 2);
      const dy =
        originRect.top +
        originRect.height / 2 -
        (targetRect.top + targetRect.height / 2);
      const sx = Math.max(0.24, Math.min(1, originRect.width / targetRect.width));
      const sy = Math.max(0.2, Math.min(1, originRect.height / targetRect.height));
      return `translate3d(${dx.toFixed(1)}px, ${dy.toFixed(1)}px, 0) scale(${sx.toFixed(3)}, ${sy.toFixed(3)})`;
    },
    [],
  );

  // 展开瞬间执行原位 FLIP 放大过渡。
  useLayoutEffect(() => {
    if (!expanded || expanded.closing) return;
    const cardEl = detailRef.current;
    if (!cardEl || prefersReducedMotion()) return;
    const initialTransform = computeFlipTransform(cardEl, expanded.originRect);
    if (!initialTransform) return;

    cardEl.style.transition = "none";
    cardEl.style.transform = initialTransform;
    cardEl.style.opacity = "0.75";
    void cardEl.offsetWidth;

    const raf = window.requestAnimationFrame(() => {
      cardEl.style.transition =
        "transform 340ms cubic-bezier(0.22, 1, 0.36, 1), opacity 240ms ease";
      cardEl.style.transform = "translate3d(0, 0, 0) scale(1)";
      cardEl.style.opacity = "1";
    });
    return () => window.cancelAnimationFrame(raf);
  }, [expanded, computeFlipTransform]);

  /** 点击关闭按钮或面板外空白区域时，沿原路径平滑原位收回。 */
  const closeExpanded = useCallback(() => {
    if (!expanded || expanded.closing) return;
    const cardEl = detailRef.current;
    const originNode = cardRefs.current.get(expanded.item.feature.id);
    const liveOriginRect = originNode?.getBoundingClientRect() || expanded.originRect;

    if (!cardEl || prefersReducedMotion()) {
      setExpanded(null);
      return;
    }

    const backTransform = computeFlipTransform(cardEl, liveOriginRect);
    setExpanded((prev) => (prev ? { ...prev, closing: true } : null));
    if (backTransform) {
      cardEl.style.transition =
        "transform 250ms cubic-bezier(0.4, 0, 0.2, 1), opacity 210ms ease";
      cardEl.style.transform = backTransform;
      cardEl.style.opacity = "0";
    }
    window.clearTimeout(closeTimerRef.current);
    closeTimerRef.current = window.setTimeout(() => {
      setExpanded(null);
    }, 250);
  }, [expanded, computeFlipTransform]);

  // 展开状态下按 Esc 原位收回详情卡（拦截传播避免影响外层场景）。
  useEffect(() => {
    if (!expanded) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        closeExpanded();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [expanded, closeExpanded]);

  const openCard = (item: PlacedWelcomeFeature) => {
    const node = cardRefs.current.get(item.feature.id);
    if (!node) return;
    resetAllMagnets();
    window.clearTimeout(closeTimerRef.current);
    setExpanded({
      item,
      originRect: node.getBoundingClientRect(),
      closing: false,
    });
  };

  const runFeatureAction = (action: WelcomeFeatureAction) => {
    setExpanded(null);
    if (action.kind === "route") {
      navigate(action.to);
      return;
    }
    if (action.kind === "stage") {
      hub?.workbench?.setStage(action.stage, { effect: "depth" });
      return;
    }
    hub?.workbench?.stageEmployeeInput?.({
      mode: "auto",
      text: action.prompt,
      focus: true,
    });
  };

  if (hidden) return null;

  return (
    <div
      ref={stageRef}
      className={`welcome-cards-stage${expanded ? " has-expanded" : ""}`}
      aria-label="站点 AI 代表性功能引导"
    >
      {items.map((item, idx) => {
        const isOriginExpanded = expanded?.item.feature.id === item.feature.id;
        const { feature, slot } = item;
        const slotStyle = {
          left: `${slot.xPct}%`,
          top: `${slot.yPct}%`,
          "--float-dur": `${slot.floatDurationSec}s`,
          "--float-delay": `${slot.floatDelaySec}s`,
          "--float-x": `${slot.floatAmpX}px`,
          "--float-y": `${slot.floatAmpY}px`,
        } as CSSProperties;

        return (
          <div
            key={feature.id}
            className={`welcome-card-anchor${isOriginExpanded ? " is-origin-hidden" : ""}`}
            style={slotStyle}
            data-world-ui
          >
            <div className="welcome-card-float">
              <button
                ref={(el) => {
                  if (el) cardRefs.current.set(feature.id, el);
                  else cardRefs.current.delete(feature.id);
                }}
                type="button"
                className="welcome-card-chip"
                data-world-ui
                aria-haspopup="dialog"
                aria-expanded={isOriginExpanded}
                onClick={(event) => {
                  event.stopPropagation();
                  openCard(item);
                }}
              >
                <span className="welcome-card-icon" aria-hidden="true">
                  {FEATURE_ICONS[feature.id] || <PictureOutlined />}
                </span>
                <span className="welcome-card-body">
                  <span className="welcome-card-title">
                    <MachineDecodeTitle
                      text={feature.title}
                      delayMs={slot.decodeDelayMs}
                      seed={idx + 3}
                    />
                  </span>
                  <span className="welcome-card-tagline">{feature.tagline}</span>
                </span>
              </button>
            </div>
          </div>
        );
      })}

      {expanded && (
        <div
          className={`welcome-detail-backdrop${expanded.closing ? " is-closing" : ""}`}
          role="presentation"
          data-world-ui
          onClick={(event) => {
            if (event.target === event.currentTarget) {
              closeExpanded();
            }
          }}
        >
          <article
            ref={detailRef}
            className="welcome-detail-card"
            role="dialog"
            aria-modal="true"
            aria-label={expanded.item.feature.title}
            data-world-ui
            onClick={(event) => event.stopPropagation()}
          >
            <header className="welcome-detail-head">
              <div className="welcome-detail-title-group">
                <span className="welcome-detail-icon" aria-hidden="true">
                  {FEATURE_ICONS[expanded.item.feature.id] || <PictureOutlined />}
                </span>
                <div className="welcome-detail-headings">
                  <span className="welcome-detail-category">
                    {expanded.item.feature.category}
                  </span>
                  <h3>
                    <MachineDecodeTitle
                      key={expanded.item.feature.id}
                      text={expanded.item.feature.title}
                      delayMs={40}
                      scrambleDurationMs={260}
                      charIntervalMs={64}
                      seed={17}
                    />
                  </h3>
                </div>
              </div>
              <Button
                type="text"
                size="small"
                icon={<CloseOutlined />}
                aria-label="关闭详情"
                onClick={closeExpanded}
              />
            </header>

            <p className="welcome-detail-summary">
              {expanded.item.feature.summary}
            </p>

            <ul className="welcome-detail-highlights">
              {expanded.item.feature.highlights.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>

            <div className="welcome-detail-example">
              <span className="welcome-detail-example-label">示例指令</span>
              <p>{expanded.item.feature.promptExample}</p>
            </div>

            <footer className="welcome-detail-actions">
              {expanded.item.feature.secondaryAction && (
                <MagneticButton
                  onClick={() =>
                    runFeatureAction(expanded.item.feature.secondaryAction!)
                  }
                >
                  {expanded.item.feature.secondaryAction.label}
                </MagneticButton>
              )}
              <MagneticButton
                type="primary"
                onClick={() =>
                  runFeatureAction(expanded.item.feature.primaryAction)
                }
              >
                {expanded.item.feature.primaryAction.label}
                <ArrowRightOutlined />
              </MagneticButton>
            </footer>
          </article>
        </div>
      )}
    </div>
  );
}
