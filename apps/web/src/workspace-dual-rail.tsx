import type { ReactNode } from "react";
import { CloseOutlined } from "@ant-design/icons";
import "./workspace-dual-rail.css";

export type WorkspaceRailKey = "chat" | "employees" | "knowledge";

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
  /** 返回待命屏回调与无障碍标签（保留既有测试契约）。 */
  onClose?: () => void;
  closeLabel?: string;
  /** 自定义左侧整体 aria-label。 */
  ariaLabel?: string;
  children: ReactNode;
};

/**
 * 工作台合并简化后的单一通栏二级列表栏：
 * 外层系统导航（60px 图标轨）作为第 1 列，本面板紧贴其右侧作为第 2 列，
 * 彻底消除双层图标轨与多重边框套娃。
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
  return (
    <aside
      className="workspace-dual-sidebar"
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
}
