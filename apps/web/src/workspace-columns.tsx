import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { Button, Dropdown } from "antd";
import { EllipsisOutlined } from "@ant-design/icons";
import {
  assistantToolGroup,
  useAssistantHub,
  workspaceMoreTools,
  type AssistantToolSection,
  type WorkspaceStage,
} from "./assistant-hub-context";
import "./workspace-columns.css";

const PRIMARY_STAGES: { key: WorkspaceStage; label: string }[] = [
  { key: "ambient", label: "待命" },
  { key: "chat", label: "对话" },
  { key: "employees", label: "AI 员工" },
  { key: "knowledge", label: "知识库" },
  { key: "browser", label: "浏览器" },
];

export function WorkspaceColumns({ children }: { children: ReactNode }) {
  const hub = useAssistantHub();
  const dock = hub.workbench;
  const container = useRef<HTMLDivElement>(null);
  const chatLayerRef = useRef<HTMLDivElement | null>(null);
  const toolsLayerRef = useRef<HTMLDivElement | null>(null);
  const [navHost, setNavHost] = useState<HTMLElement | null>(null);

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

  /** 在不销毁重建 Portal 宿主的前提下，为每次真实切屏重播景深/光幕进场动画。 */
  useLayoutEffect(() => {
    if (!dock || activeStage === "ambient") return;
    const target =
      activeStage === "chat" ? chatLayerRef.current : toolsLayerRef.current;
    if (!target) return;
    target.classList.remove("is-entering");
    void target.offsetWidth;
    target.classList.add("is-entering");
  }, [dock, activeStage, stageSeq]);

  /** 未聚焦输入控件且无弹窗时，按 Esc 柔和退回纯净待命屏。 */
  useEffect(() => {
    if (!dock || activeStage === "ambient") return;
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
      dock.setStage("ambient", { effect: "depth" });
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [dock, activeStage]);

  if (!dock) return children;

  const groupedActive =
    activeStage === "ambient" || activeStage === "chat"
      ? activeStage
      : assistantToolGroup(activeStage);
  const moreActive =
    groupedActive === "desktop" ||
    groupedActive === "tasks" ||
    groupedActive === "settings" ||
    groupedActive === "artifact";

  const moreMenu = {
    items: [
      { key: "desktop", label: "我的电脑" },
      ...workspaceMoreTools.filter((item) => item.key !== "knowledge"),
    ],
    selectedKeys: [groupedActive],
    onClick: ({ key }: { key: string }) =>
      dock.setStage(key as AssistantToolSection, { effect: "depth" }),
  };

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
            className={`workspace-stage-nav-item${selected ? " is-active" : ""}`}
            data-stage-tab={item.key}
            onClick={() => dock.setStage(item.key, { effect: "depth" })}
          >
            <span>{item.label}</span>
            {showPulse && (
              <i
                className="workspace-stage-nav-pulse"
                aria-label="有 AI 员工正在执行任务"
              />
            )}
          </button>
        );
      })}
      <Dropdown trigger={["click"]} menu={moreMenu}>
        <Button
          type="text"
          size="small"
          className={`workspace-stage-nav-more${moreActive ? " is-active" : ""}`}
          icon={<EllipsisOutlined />}
          aria-label="更多工作台场景"
          title="我的电脑 · 任务与文件 · 助理设置"
        />
      </Dropdown>
    </nav>
  );

  return (
    <div
      ref={container}
      className="workspace-columns workspace-stage"
      data-stage={activeStage}
      data-tools-open={dock.toolsOpen}
      data-chat-open={dock.chatOpen}
      data-transition-effect={stageEffect}
    >
      {navHost && createPortal(stageNav, navHost)}
      <div className="workspace-stage-ambient" aria-hidden="true" />
      <section className="workspace-center workspace-stage-shell" aria-label="工作台沉浸舞台">
        <div
          className="workspace-stage-backdrop-layer"
          data-dimmed={activeStage !== "ambient" ? "true" : undefined}
        >
          {children}
        </div>
        <div
          className="workspace-chat-host workspace-stage-layer"
          data-active={dock.chatOpen ? "true" : undefined}
          data-effect={stageEffect}
          ref={(node) => {
            chatLayerRef.current = node;
            dock.registerChat(node);
          }}
        />
        <div
          className="workspace-tools-host workspace-stage-layer"
          data-active={dock.toolsOpen ? "true" : undefined}
          data-effect={stageEffect}
          ref={(node) => {
            toolsLayerRef.current = node;
            dock.registerTools(node);
          }}
          hidden={!dock.toolsOpen}
        />
        {stageEffect === "ripple" && stageSeq > 0 && (
          <div
            key={`ripple-${stageSeq}`}
            className="workspace-stage-ripple"
            aria-hidden="true"
          />
        )}
        {hub.allowed && (
          <div
            className="workspace-stage-composer-dock"
            data-stage={activeStage}
          >
            {hub.compose()}
          </div>
        )}
      </section>
    </div>
  );
}
