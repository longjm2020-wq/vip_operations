import { useLayoutEffect, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { CloseOutlined } from "@ant-design/icons";
import { useAssistantHub } from "./assistant-hub-context";
import "./workspace-dual-rail.css";

export type WorkspaceRailKey = "chat" | "employees" | "knowledge" | "assets";

type WorkspaceDualSidebarProps = {
  /** 当前主题色模块（对话 / AI 员工 / 公司知识库）。 */
  activeRail: WorkspaceRailKey;
  /** 二级列表顶部标题。 */
  title: string;
  /** 二级列表顶栏右侧操作区（如搜索、新建按钮）。 */
  headerActions?: ReactNode;
  /** 二级列表顶部与滚动区之间的附加区域（如内联搜索框）。 */
  subheader?: ReactNode;
  /** 可选更多菜单节点（例如对话屏的「更多」下拉菜单）。 */
  extraMenu?: ReactNode;
  /** 兼容保留的旧回调属性（顶栏已统一承担一级境域切换）。 */
  onSelectEmployees?: () => void;
  onSelectKnowledge?: () => void;
  /** 返回待命欢迎页回调与无障碍标签（保留既有测试契约）。 */
  onClose?: () => void;
  closeLabel?: string;
  /** 自定义左侧整体 aria-label。 */
  ariaLabel?: string;
  children: ReactNode;
};

/**
 * 工作台合并侧边栏：
 * 直接通过 Portal 融合挂载至最外层系统侧栏 `.sidebar-workspace-slot`，
 * 使整个界面左侧始终仅保留唯一一根统一侧边栏，彻底消除双栏并排与多层套框。
 */
export function WorkspaceDualSidebar({
  activeRail,
  title,
  headerActions,
  subheader,
  extraMenu,
  onClose,
  closeLabel = "返回待命屏",
  ariaLabel,
  children,
}: WorkspaceDualSidebarProps) {
  const hub = useAssistantHub();
  const activeStage = hub.workbench?.activeStage;
  const isCurrentRail = activeStage === activeRail;
  const [slotHost, setSlotHost] = useState<HTMLElement | null>(null);

  useLayoutEffect(() => {
    const findHost = () =>
      document.querySelector<HTMLElement>(".sidebar-workspace-slot");
    const host = findHost();
    if (host) {
      setSlotHost(host);
      return;
    }
    const raf = window.requestAnimationFrame(() => setSlotHost(findHost()));
    return () => window.cancelAnimationFrame(raf);
  }, []);

  if (!isCurrentRail) return null;

  const panel = (
    <aside
      className={`workspace-dual-sidebar${slotHost ? " is-merged-in-sider" : ""}`}
      data-rail={activeRail}
      aria-label={ariaLabel || `${title}导航面板`}
    >
      <div className="workspace-sublist">
        <div className="workspace-sublist-head">
          <span className="workspace-sublist-title">{title}</span>
          <div className="workspace-sublist-actions">
            {headerActions}
            {extraMenu}
            {onClose && (
              <button
                type="button"
                className="workspace-sublist-close ant-drawer-close"
                aria-label={closeLabel}
                title="返回待命屏（Esc）"
                onClick={onClose}
              >
                <CloseOutlined />
              </button>
            )}
          </div>
        </div>
        {subheader && (
          <div className="workspace-sublist-subheader">{subheader}</div>
        )}
        <div className="workspace-sublist-scroll">{children}</div>
      </div>
    </aside>
  );

  return slotHost ? createPortal(panel, slotHost) : panel;
}
