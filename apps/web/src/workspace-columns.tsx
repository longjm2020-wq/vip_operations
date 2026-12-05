import {
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import { Button, Dropdown } from "antd";
import {
  DesktopOutlined,
  EllipsisOutlined,
  GlobalOutlined,
  LeftOutlined,
  TeamOutlined,
} from "@ant-design/icons";
import {
  assistantToolGroup,
  useAssistantHub,
  workspaceMoreTools,
  type AssistantToolSection,
} from "./assistant-hub-context";
import { useUser } from "./shared";
import "./workspace-columns.css";

export function WorkspaceColumns({ children }: { children: ReactNode }) {
  const hub = useAssistantHub();
  const user = useUser();
  const dock = hub.workbench;
  const container = useRef<HTMLDivElement>(null);
  const dragging = useRef(false);
  const [resizing, setResizing] = useState(false);
  useLayoutEffect(() => {
    const center = container.current?.querySelector(".workspace-center");
    if (!center) return;
    const resize = new ResizeObserver(() =>
      window.dispatchEvent(new Event("xuti-workspace-layout")),
    );
    resize.observe(center);
    return () => resize.disconnect();
  }, [!!dock]);
  const toolsOpen = Boolean(dock?.toolsOpen);
  const activeTool = dock?.tool;
  const rightUsesTopbar =
    toolsOpen && (activeTool === "browser" || activeTool === "employees");
  const [width, setWidth] = useState(() => {
    try {
      const value = Number(
        localStorage.getItem(`xuti-workspace-right-width:${user.id}`),
      );
      return value >= 26 && value <= 64 ? value : 42;
    } catch {
      return 42;
    }
  });
  /** 宽屏展开右侧工具栏时拼合为统一大圆角画布；仅当右栏（浏览器/AI 员工）占用顶部 48px 通栏时收缩顶栏使头像停靠在中栏右端，否则顶栏保持全宽使头像靠最右侧。 */
  useLayoutEffect(() => {
    const el = container.current;
    const layout = el?.closest<HTMLElement>(".workspace-future > .ant-layout");
    if (!layout) return;

    const clearTopbarDock = () => {
      delete layout.dataset.workspaceRightDocked;
      delete layout.dataset.workspaceRightHeader;
      layout.style.removeProperty("--workspace-topbar-right-inset");
    };

    const syncTopbarDock = () => {
      const wide = typeof window !== "undefined" && window.innerWidth > 1050;
      const rightEl = el?.querySelector<HTMLElement>(".workspace-right");
      const resizerEl = el?.querySelector<HTMLElement>(
        ".workspace-column-resizer",
      );
      if (!toolsOpen || !wide || !rightEl || !resizerEl) {
        clearTopbarDock();
        return;
      }
      layout.dataset.workspaceRightDocked = "true";
      if (!rightUsesTopbar) {
        delete layout.dataset.workspaceRightHeader;
        layout.style.removeProperty("--workspace-topbar-right-inset");
        return;
      }
      const layoutRect = layout.getBoundingClientRect();
      const resizerRect = resizerEl.getBoundingClientRect();
      const inset = Math.max(
        0,
        Math.round(layoutRect.right - resizerRect.left),
      );
      if (inset <= 0) {
        delete layout.dataset.workspaceRightHeader;
        layout.style.removeProperty("--workspace-topbar-right-inset");
        return;
      }
      layout.dataset.workspaceRightHeader = "true";
      layout.style.setProperty("--workspace-topbar-right-inset", `${inset}px`);
    };

    syncTopbarDock();
    const observer = new ResizeObserver(syncTopbarDock);
    if (el) observer.observe(el);
    const rightEl = el?.querySelector<HTMLElement>(".workspace-right");
    if (rightEl) observer.observe(rightEl);
    window.addEventListener("resize", syncTopbarDock);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", syncTopbarDock);
      clearTopbarDock();
    };
  }, [toolsOpen, rightUsesTopbar, width]);
  const resize = (value: number) => {
    const total = container.current?.clientWidth || 1200;
    const min = Math.min(42, Math.max(26, (320 / total) * 100));
    const max = Math.max(min, Math.min(64, ((total - 380) / total) * 100));
    const next = Math.max(min, Math.min(max, value));
    setWidth(next);
    try {
      localStorage.setItem(
        `xuti-workspace-right-width:${user.id}`,
        String(next),
      );
    } catch {
      /* Retain the in-page width. */
    }
  };
  if (!dock) return children;
  const moreMenu = {
    items: workspaceMoreTools,
    selectedKeys: [assistantToolGroup(dock.tool)],
    onClick: ({ key }: { key: string }) =>
      dock.selectTool(key as AssistantToolSection),
  };
  return (
    <div
      ref={container}
      className="workspace-columns"
      data-tools-open={dock.toolsOpen}
      data-chat-open={dock.chatOpen}
      style={{ "--workspace-right-width": `${width}%` } as CSSProperties}
    >
      <section className="workspace-center" aria-label="工作台中栏">
        {children}
        <div className="workspace-chat-host" ref={dock.registerChat} />
        <nav className="workspace-tools-rail" aria-label="工作台工具入口">
          {!dock.toolsOpen && (
            <Button
              type="text"
              icon={<LeftOutlined />}
              aria-label="展开右侧工具栏"
              title="展开右侧工具栏"
              onClick={() => dock.setToolsOpen(true)}
            />
          )}
          <Button
            type="text"
            icon={<TeamOutlined />}
            aria-label="展开 AI 员工"
            title="AI 员工"
            aria-pressed={dock.toolsOpen && dock.tool === "employees"}
            onClick={() => dock.openEmployee()}
          />
          <Button
            type="text"
            icon={<GlobalOutlined />}
            aria-label="展开本地浏览器"
            title="本地浏览器"
            aria-pressed={dock.toolsOpen && dock.tool === "browser"}
            onClick={() => dock.selectTool("browser")}
          />
          <Button
            type="text"
            icon={<DesktopOutlined />}
            aria-label="展开我的电脑"
            title="我的电脑"
            aria-pressed={dock.toolsOpen && dock.tool === "desktop"}
            onClick={() => dock.selectTool("desktop")}
          />
          <Dropdown trigger={["click"]} menu={moreMenu}>
            <Button
              type="text"
              icon={<EllipsisOutlined />}
              aria-label="更多工作台工具"
              title="更多工具"
            />
          </Dropdown>
        </nav>
      </section>
      <div
        className="workspace-column-resizer"
        data-dragging={resizing ? "true" : undefined}
        role="separator"
        aria-label="调整中栏与右栏宽度"
        aria-orientation="vertical"
        aria-valuenow={Math.round(width)}
        aria-valuemin={26}
        aria-valuemax={64}
        tabIndex={dock.toolsOpen ? 0 : -1}
        onPointerDown={(event) => {
          if (event.button !== 0) return;
          dragging.current = true;
          setResizing(true);
          event.currentTarget.setPointerCapture(event.pointerId);
          event.preventDefault();
        }}
        onPointerMove={(event) => {
          if (!dragging.current || !container.current) return;
          const rect = container.current.getBoundingClientRect();
          resize(((rect.right - event.clientX) / rect.width) * 100);
        }}
        onPointerUp={(event) => {
          dragging.current = false;
          setResizing(false);
          if (event.currentTarget.hasPointerCapture(event.pointerId))
            event.currentTarget.releasePointerCapture(event.pointerId);
        }}
        onPointerCancel={() => {
          dragging.current = false;
          setResizing(false);
        }}
        onLostPointerCapture={() => {
          dragging.current = false;
          setResizing(false);
        }}
        onKeyDown={(event) => {
          if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key))
            return;
          event.preventDefault();
          resize(
            event.key === "Home"
              ? 26
              : event.key === "End"
                ? 64
                : width + (event.key === "ArrowLeft" ? 2 : -2),
          );
        }}
      />
      <aside className="workspace-right" aria-label="右侧工具栏">
        <div
          ref={dock.registerTools}
          className="workspace-tools-host"
          hidden={!dock.toolsOpen}
        />
      </aside>
    </div>
  );
}
