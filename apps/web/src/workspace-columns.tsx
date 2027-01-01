import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import {
  assistantToolGroup,
  useAssistantHub,
  type WorkspaceStage,
} from "./assistant-hub-context";
import { getOrganicCloudMaskCssValue } from "./workspace-cloud-mask";
import "./workspace-columns.css";

type StagePresence = "closed" | "entering" | "open" | "leaving";
const TRANSITION_MS = 480;
const DEFAULT_BROWSER_RATIO = 46;
const MIN_BROWSER_PX = 320;
const MAX_BROWSER_RATIO = 64;

const PRIMARY_STAGES: { key: WorkspaceStage; label: string }[] = [
  { key: "ambient", label: "待命" },
  { key: "chat", label: "对话" },
  { key: "goals", label: "目标" },
  { key: "employees", label: "AI 员工" },
  { key: "knowledge", label: "知识库" },
  { key: "assets", label: "创作资产库" },
];

/** 管理前景沉浸层的四态存在生命周期，确保切入从屏幕深处破雾冒出、切出沉回屏幕消失。 */
function useLayerPresence(
  active: boolean,
  replayKey: string | number,
): StagePresence {
  const [presence, setPresence] = useState<StagePresence>(
    active ? "open" : "closed",
  );
  const prevActive = useRef(active);
  const prevReplay = useRef(replayKey);

  useEffect(() => {
    const wasActive = prevActive.current;
    const replayChanged = prevReplay.current !== replayKey;
    prevActive.current = active;
    prevReplay.current = replayKey;

    if (active) {
      if (!wasActive || replayChanged) {
        setPresence("entering");
        const timer = window.setTimeout(
          () => setPresence("open"),
          TRANSITION_MS,
        );
        return () => window.clearTimeout(timer);
      }
      return;
    }

    if (wasActive) {
      setPresence("leaving");
      const timer = window.setTimeout(
        () => setPresence("closed"),
        TRANSITION_MS,
      );
      return () => window.clearTimeout(timer);
    }
    setPresence("closed");
  }, [active, replayKey]);

  return presence;
}

export function WorkspaceColumns({ children }: { children: ReactNode }) {
  const hub = useAssistantHub();
  const dock = hub.workbench;
  const container = useRef<HTMLDivElement>(null);
  const chatLayerRef = useRef<HTMLDivElement | null>(null);
  const toolsLayerRef = useRef<HTMLDivElement | null>(null);
  const leavingEchoRef = useRef<HTMLDivElement | null>(null);
  const leavingEchoTimer = useRef<number>(0);
  const [navHost, setNavHost] = useState<HTMLElement | null>(null);
  const [browserRatio, setBrowserRatio] = useState(DEFAULT_BROWSER_RATIO);
  const [resizingBrowser, setResizingBrowser] = useState(false);
  const cloudMaskCss = useMemo(() => getOrganicCloudMaskCssValue(), []);

  useLayoutEffect(() => {
    const center = container.current?.querySelector(".workspace-center");
    if (!center) return;
    const resize = new ResizeObserver(() =>
      window.dispatchEvent(new Event("xuti-workspace-layout")),
    );
    resize.observe(center);
    return () => resize.disconnect();
  }, [!!dock]);

  /** 将顶部居中极简场景切换条挂载至顶栏中央插槽（含首帧兜底重试）。 */
  useLayoutEffect(() => {
    if (!dock) {
      setNavHost(null);
      return;
    }
    const host = document.querySelector<HTMLElement>(".topbar-stage-nav-host");
    if (host) {
      setNavHost(host);
      return;
    }
    const raf = window.requestAnimationFrame(() => {
      setNavHost(document.querySelector<HTMLElement>(".topbar-stage-nav-host"));
    });
    return () => window.cancelAnimationFrame(raf);
  }, [!!dock]);

  const activeStage: WorkspaceStage = dock?.activeStage ?? "ambient";
  const stageEffect = dock?.stageTransitionEffect ?? "depth";
  const stageSeq = dock?.stageTransitionSeq ?? 0;
  const browserOpen = Boolean(dock?.browserSidebarOpen);

  const chatPresence = useLayerPresence(
    Boolean(dock?.chatOpen),
    dock?.chatOpen ? stageSeq : 0,
  );
  const toolsPresence = useLayerPresence(
    Boolean(dock?.toolsOpen),
    dock?.toolsOpen ? `${dock.tool}-${stageSeq}` : "idle",
  );
  const browserPresence = useLayerPresence(browserOpen, browserOpen ? 1 : 0);

  /** 在连续切换不同工具屏时强制重播三维云雾浮现动画。 */
  useLayoutEffect(() => {
    if (!dock || toolsPresence !== "entering") return;
    const el = toolsLayerRef.current;
    if (!el) return;
    el.classList.remove("is-replaying");
    void el.offsetWidth;
    el.classList.add("is-replaying");
  }, [dock, toolsPresence, stageSeq]);

  /**
   * 当从一个工具屏直接切换至另一个不同工具屏（如 AI 员工 ↔ 我的电脑/助理设置）时，
   * 在 React 卸载旧内容前克隆一份只读 DOM 残影，令旧画面同样完整播放沉回屏幕深处消失的动效。
   */
  useEffect(() => {
    if (!dock) return;
    const onBeforeChange = (event: Event) => {
      const detail = (
        event as CustomEvent<{ from: WorkspaceStage; to: WorkspaceStage }>
      ).detail;
      if (!detail) return;
      const fromIsTool = detail.from !== "ambient" && detail.from !== "chat";
      const toIsTool = detail.to !== "ambient" && detail.to !== "chat";
      if (!fromIsTool || !toIsTool || detail.from === detail.to) return;
      const source = toolsLayerRef.current;
      const echoHost = leavingEchoRef.current;
      if (!source || !echoHost || !source.firstElementChild) return;

      const clone = source.firstElementChild.cloneNode(true) as HTMLElement;
      clone.setAttribute("aria-hidden", "true");
      clone.querySelectorAll("[id]").forEach((node) => node.removeAttribute("id"));
      echoHost.replaceChildren(clone);
      echoHost.classList.remove("is-leaving");
      void echoHost.offsetWidth;
      echoHost.classList.add("is-leaving");
      window.clearTimeout(leavingEchoTimer.current);
      leavingEchoTimer.current = window.setTimeout(() => {
        echoHost.classList.remove("is-leaving");
        echoHost.replaceChildren();
      }, TRANSITION_MS);
    };
    window.addEventListener("xuti-stage-before-change", onBeforeChange);
    return () => {
      window.removeEventListener("xuti-stage-before-change", onBeforeChange);
      window.clearTimeout(leavingEchoTimer.current);
    };
  }, [dock]);

  /** 浏览器侧边栏开合或尺寸变更后通知全局（同步原生 WebView2 定位）。 */
  useEffect(() => {
    if (!dock) return;
    const raf = window.requestAnimationFrame(() =>
      window.dispatchEvent(new Event("xuti-workspace-layout")),
    );
    const timer = window.setTimeout(
      () => window.dispatchEvent(new Event("xuti-workspace-layout")),
      340,
    );
    return () => {
      window.cancelAnimationFrame(raf);
      window.clearTimeout(timer);
    };
  }, [dock, browserOpen, browserRatio]);

  /** 未聚焦输入控件且无弹窗时，按 Esc 柔和退回待命欢迎页（已在待命页则收起浏览器侧边栏）。 */
  useEffect(() => {
    if (!dock || (activeStage === "ambient" && !browserOpen)) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      const activeEl = document.activeElement as HTMLElement | null;
      if (
        activeEl &&
        (activeEl.tagName === "INPUT" ||
          activeEl.tagName === "TEXTAREA" ||
          activeEl.isContentEditable)
      ) {
        return;
      }
      if (
        document.querySelector(
          ".ant-modal-wrap:not([style*='display: none']), .ant-drawer-open, .ant-dropdown:not(.ant-dropdown-hidden), .ant-select-dropdown:not(.ant-select-dropdown-hidden)",
        )
      ) {
        return;
      }
      if (activeStage !== "ambient") {
        dock.setStage("ambient", { effect: "depth" });
      } else if (browserOpen) {
        dock.setBrowserSidebarOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [dock, activeStage, browserOpen]);

  /** 拖拽屏内 1px 极细分割线，平滑调整右侧浏览器侧边栏宽度。 */
  const startResizeBrowser = (event: ReactPointerEvent<HTMLDivElement>) => {
    const stageEl = container.current;
    if (!stageEl) return;
    event.preventDefault();
    const rect = stageEl.getBoundingClientRect();
    setResizingBrowser(true);

    const onMove = (moveEvent: PointerEvent) => {
      if (rect.width <= 0) return;
      const nextPx = rect.right - moveEvent.clientX;
      const clampedPx = Math.max(
        MIN_BROWSER_PX,
        Math.min(rect.width * (MAX_BROWSER_RATIO / 100), nextPx),
      );
      setBrowserRatio(Number(((clampedPx / rect.width) * 100).toFixed(2)));
    };
    const onUp = () => {
      setResizingBrowser(false);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  };

  if (!dock) return children;

  const groupedActive =
    activeStage === "ambient" ||
    activeStage === "chat" ||
    activeStage === "knowledge" ||
    activeStage === "assets"
      ? activeStage
      : assistantToolGroup(activeStage);

  const stageNav = (
    <nav
      className="workspace-stage-nav"
      aria-label="工作台沉浸场景切换"
      role="tablist"
    >
      {PRIMARY_STAGES.map((item) => {
        const selected = groupedActive === item.key;
        const showPulse = item.key === "employees" && dock.hasRunningEmployees;
        return (
          <button
            key={item.key}
            type="button"
            role="tab"
            aria-selected={selected}
            aria-label={item.key === "ambient" ? "欢迎页" : undefined}
            title={item.key === "ambient" ? "欢迎页" : undefined}
            className={`workspace-stage-nav-item${selected ? " is-active" : ""}`}
            data-stage-tab={item.key}
            onClick={() => dock.setStage(item.key, { effect: "depth" })}
          >
            {item.key === "ambient" ? (
              <svg
                className="workspace-stage-nav-icon"
                viewBox="0 0 18 18"
                width="15"
                height="15"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <rect x="2.5" y="2.5" width="5" height="5" rx="1.2" />
                <rect x="10.5" y="2.5" width="5" height="5" rx="1.2" />
                <rect x="2.5" y="10.5" width="5" height="5" rx="1.2" />
                <rect x="10.5" y="10.5" width="5" height="5" rx="1.2" />
              </svg>
            ) : (
              <span>{item.label}</span>
            )}
            {showPulse && (
              <i
                className="workspace-stage-nav-pulse"
                aria-label="有 AI 员工正在执行任务"
              />
            )}
          </button>
        );
      })}
    </nav>
  );

  const stageStyle = {
    ...(cloudMaskCss ? { "--stage-cloud-mask": cloudMaskCss } : {}),
    "--browser-sidebar-width": `${browserRatio}%`,
  } as CSSProperties;

  const composerHidden = activeStage !== "ambient";

  return (
    <div
      ref={container}
      className={`workspace-columns workspace-stage${resizingBrowser ? " is-resizing-browser" : ""}`}
      style={stageStyle}
      data-stage={activeStage}
      data-tools-open={dock.toolsOpen}
      data-chat-open={dock.chatOpen}
      data-browser-open={browserOpen}
      data-transition-effect={stageEffect}
    >
      {navHost && createPortal(stageNav, navHost)}
      <div className="workspace-stage-ambient" aria-hidden="true" />
      <section
        className="workspace-center workspace-stage-shell"
        aria-label="工作台沉浸舞台"
      >
        <div
          className="workspace-stage-backdrop-layer"
          data-dimmed={
            activeStage !== "ambient" && activeStage !== "chat"
              ? "true"
              : undefined
          }
          data-hide-voice={activeStage !== "ambient" ? "true" : undefined}
        >
          {children}
        </div>
        <div
          ref={leavingEchoRef}
          className="workspace-stage-layer workspace-stage-leaving-echo"
          aria-hidden="true"
        />
        <div
          className="workspace-chat-host workspace-stage-layer"
          data-presence={chatPresence}
          data-active={dock.chatOpen ? "true" : undefined}
          data-effect={stageEffect}
          inert={!dock.chatOpen}
          ref={(node) => {
            chatLayerRef.current = node;
            dock.registerChat(node);
          }}
        />
        <div
          className="workspace-tools-host workspace-stage-layer"
          data-presence={toolsPresence}
          data-active={dock.toolsOpen ? "true" : undefined}
          data-effect={stageEffect}
          inert={!dock.toolsOpen}
          ref={(node) => {
            toolsLayerRef.current = node;
            dock.registerTools(node);
          }}
        />
        {hub.allowed && (
          <div
            className="workspace-stage-composer-dock"
            data-stage={activeStage}
            data-composer-hidden={composerHidden ? "true" : undefined}
          >
            {hub.compose("floating")}
          </div>
        )}
      </section>
      {!browserOpen && (dock.showBrowserEdgeToggle || dock.hasRunningBrowser) && (
        <button
          type="button"
          className="workspace-browser-edge-toggle"
          aria-label="展开右侧浏览器"
          title="展开右侧浏览器面板"
          onClick={() => dock.setBrowserSidebarOpen(true)}
        >
          <svg
            className="workspace-browser-edge-icon"
            viewBox="0 0 18 18"
            fill="none"
            aria-hidden="true"
          >
            <rect
              x="1.75"
              y="2.75"
              width="14.5"
              height="12.5"
              rx="2.75"
              stroke="currentColor"
              strokeWidth="1.35"
            />
            <rect
              x="11.2"
              y="3.35"
              width="4.4"
              height="11.3"
              rx="1.6"
              fill="currentColor"
              fillOpacity="0.16"
            />
            <line
              x1="11.2"
              y1="3.1"
              x2="11.2"
              y2="14.9"
              stroke="currentColor"
              strokeWidth="1.25"
            />
            <path
              className="workspace-browser-edge-chevron"
              d="M7.9 6.65L5.45 9l2.45 2.35"
              stroke="currentColor"
              strokeWidth="1.4"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
          {dock.hasRunningBrowser && (
            <i
              className="workspace-browser-edge-pulse"
              aria-label="浏览器任务正在运行"
            />
          )}
        </button>
      )}
      {browserPresence !== "closed" && (
        <div
          className="workspace-browser-resizer"
          role="separator"
          aria-orientation="vertical"
          aria-label="调整浏览器侧边栏宽度"
          onPointerDown={startResizeBrowser}
        />
      )}
      <aside
        className="workspace-browser-sidebar"
        aria-label="本地浏览器侧边栏"
        data-presence={browserPresence}
        inert={!browserOpen}
        ref={dock.registerBrowserSidebar}
      />
    </div>
  );
}
