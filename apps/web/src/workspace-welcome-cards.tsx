import {
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  ApartmentOutlined,
  ArrowRightOutlined,
  AudioOutlined,
  CameraOutlined,
  CloseOutlined,
  CompassOutlined,
  FileTextOutlined,
  GlobalOutlined,
  LineChartOutlined,
  PictureOutlined,
  RadarChartOutlined,
  SoundOutlined,
  TeamOutlined,
  VideoCameraOutlined,
} from "@ant-design/icons";
import { Button } from "antd";
import { useNavigate } from "react-router-dom";
import { AssistantHubContext } from "./assistant-hub-context";
import { useUser } from "./shared";
import {
  WELCOME_FEATURE_POOL,
  buildWelcomeHeadlines,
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
  "ai-browser-pilot": <GlobalOutlined />,
  "ai-style-select": <CompassOutlined />,
  "ai-talk-script": <FileTextOutlined />,
  "ai-voice-live": <SoundOutlined />,
};

const BTN_MAGNET_MAX_SHIFT = 4;

/** 静谧清晰的标题呈现（去除高频乱码噪点与游标闪烁，保持视觉简洁安静）。 */
function MachineDecodeTitle({
  text,
  className = "",
}: {
  text: string;
  delayMs?: number;
  scrambleDurationMs?: number;
  charIntervalMs?: number;
  seed?: number;
  replayKey?: number;
  className?: string;
}) {
  return (
    <span className={`welcome-decode-title ${className}`.trim()}>
      <span className="welcome-decode-readable">{text}</span>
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
        if (event.pointerType === "touch") return;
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

/** 待命欢迎页：静谧居中标题、整齐 3×2 净透玻璃能力入口矩阵与原位 FLIP 详情面板。 */
export function WorkspaceWelcomeCards({ hidden = false }: { hidden?: boolean }) {
  const navigate = useNavigate();
  const user = useUser();
  const hub = useContext(AssistantHubContext);
  const stageRef = useRef<HTMLDivElement>(null);
  const cardRefs = useRef<Map<string, HTMLButtonElement>>(new Map());
  const detailRef = useRef<HTMLElement>(null);
  const closeTimerRef = useRef<number | undefined>(undefined);
  const batchSwapTimerRef = useRef<number | undefined>(undefined);

  const headlines = buildWelcomeHeadlines(user?.displayName || user?.username);
  const [headlineIndex, setHeadlineIndex] = useState(0);

  // 每次进入待命欢迎页随机抽取 6 项代表性 AI 功能，并在空闲时缓慢安静轮换。
  const [batchSeq, setBatchSeq] = useState(0);
  const [batchLeaving, setBatchLeaving] = useState(false);
  const [items, setItems] = useState<PlacedWelcomeFeature[]>(() =>
    pickWelcomeShowcase(WELCOME_FEATURE_POOL, 6),
  );
  const itemsRef = useRef(items);
  itemsRef.current = items;

  const [expanded, setExpanded] = useState<ExpandedCardState | null>(null);

  // 顶部欢迎语安静轮播，无乱码闪烁。
  useEffect(() => {
    if (hidden || expanded) return;
    const timer = window.setInterval(() => {
      setHeadlineIndex((prev) => (prev + 1) % headlines.length);
    }, 8500);
    return () => window.clearInterval(timer);
  }, [hidden, expanded, headlines.length]);

  // 空闲轮换能力卡片展示（轻柔淡出/淡入，无飞行扰动）。
  useEffect(() => {
    if (hidden || expanded) return;
    const interval = window.setInterval(() => {
      setBatchLeaving(true);
      window.clearTimeout(batchSwapTimerRef.current);
      batchSwapTimerRef.current = window.setTimeout(() => {
        const prevIds = itemsRef.current.map((entry) => entry.feature.id);
        setItems(pickWelcomeShowcase(WELCOME_FEATURE_POOL, 6, Math.random, prevIds));
        setBatchSeq((seq) => seq + 1);
        setBatchLeaving(false);
      }, 320);
    }, 18000);
    return () => {
      window.clearInterval(interval);
      window.clearTimeout(batchSwapTimerRef.current);
      setBatchLeaving(false);
    };
  }, [hidden, expanded]);

  useEffect(() => {
    if (hidden) {
      setExpanded(null);
    }
  }, [hidden]);

  useEffect(() => {
    return () => {
      if (closeTimerRef.current) window.clearTimeout(closeTimerRef.current);
      if (batchSwapTimerRef.current)
        window.clearTimeout(batchSwapTimerRef.current);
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
    if (!cardEl) return;
    const initialTransform = computeFlipTransform(cardEl, expanded.originRect);
    if (!initialTransform) return;

    cardEl.style.transition = "none";
    cardEl.style.transform = initialTransform;
    cardEl.style.opacity = "0.75";
    void cardEl.offsetWidth;

    const raf = window.requestAnimationFrame(() => {
      cardEl.style.transition =
        "transform 360ms cubic-bezier(0.22, 1, 0.36, 1), opacity 240ms ease";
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

    if (!cardEl) {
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
      data-layout="grid"
      aria-label="站点 AI 代表性功能引导"
    >
      <div className="welcome-hero-banner" aria-live="polite">
        <h2 className="welcome-hero-headline">
          <MachineDecodeTitle
            key={headlineIndex}
            text={headlines[headlineIndex] || headlines[0]}
          />
        </h2>
      </div>
      <div className="welcome-cards-grid">
        {items.map((item) => {
          const isOriginExpanded = expanded?.item.feature.id === item.feature.id;
          const { feature } = item;

          return (
            <div
              key={`${batchSeq}-${feature.id}`}
              className={`welcome-card-anchor${isOriginExpanded ? " is-origin-hidden" : ""}${batchLeaving ? " is-batch-leaving" : " is-batch-entering"}`}
              data-world-ui
            >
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
                    <MachineDecodeTitle text={feature.title} />
                  </span>
                  <span className="welcome-card-tagline">{feature.tagline}</span>
                </span>
              </button>
            </div>
          );
        })}
      </div>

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
