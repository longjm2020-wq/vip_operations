import type { ReactNode } from "react";
import { Dropdown } from "antd";
import {
  DesktopOutlined,
  EllipsisOutlined,
  LogoutOutlined,
} from "@ant-design/icons";
import {
  useAssistantHub,
  workspaceMoreTools,
  type AssistantToolSection,
} from "./assistant-hub-context";
import "./workspace-dual-rail.css";

export type WorkspaceRailKey = "chat" | "employees" | "knowledge";

type WorkspaceDualSidebarProps = {
  /** 当前点亮的一级图标轨模块。 */
  activeRail: WorkspaceRailKey;
  /** 二级列表顶部标题。 */
  title: string;
  /** 二级列表顶栏右侧操作区（如搜索、新建按钮）。 */
  headerActions?: ReactNode;
  /** 二级列表顶部与滚动区之间的附加区域（如内联搜索框）。 */
  subheader?: ReactNode;
  /** 可选自定义更多菜单节点（例如对话屏携带「清空对话」的完整菜单）。 */
  extraMenu?: ReactNode;
  /** 点击一级图标「AI 员工」时的自定义回调（同屏内切回员工列表）。 */
  onSelectEmployees?: () => void;
  /** 点击一级图标「公司知识库」时的自定义回调（同屏内切入知识库）。 */
  onSelectKnowledge?: () => void;
  /** 返回待命屏回调与无障碍标签（保留既有测试契约）。 */
  onClose?: () => void;
  closeLabel?: string;
  /** 自定义左侧整体 aria-label。 */
  ariaLabel?: string;
  children: ReactNode;
};

/**
 * 工作台统一双列左侧面板（参考微信 PC 双列结构 + 深空星曜视觉）：
 * 第 1 列为 52px 极窄一级图标轨，第 2 列为 224px 通栏二级列表。
 */
export function WorkspaceDualSidebar({
  activeRail,
  title,
  headerActions,
  subheader,
  extraMenu,
  onSelectEmployees,
  onSelectKnowledge,
  onClose,
  closeLabel = "返回待命屏",
  ariaLabel,
  children,
}: WorkspaceDualSidebarProps) {
  const hub = useAssistantHub();
  const dock = hub.workbench;
  const browserOpen = Boolean(dock?.browserSidebarOpen);

  const handleRailClick = (target: WorkspaceRailKey) => {
    if (!dock) return;
    if (target === "chat") {
      dock.setStage("chat", { effect: "depth" });
      return;
    }
    if (target === "employees") {
      if (onSelectEmployees) {
        onSelectEmployees();
      } else {
        dock.openEmployee(undefined);
        dock.setStage("employees", { effect: "depth" });
      }
      return;
    }
    if (onSelectKnowledge) {
      onSelectKnowledge();
    } else {
      dock.openKnowledge();
    }
  };

  const defaultMoreMenu = (
    <Dropdown
      trigger={["click"]}
      placement="topRight"
      menu={{
        items: [
          {
            key: "desktop",
            icon: <DesktopOutlined />,
            label: "我的电脑",
          },
          ...workspaceMoreTools
            .filter((item) => item.key !== "knowledge")
            .map((item) => ({ key: item.key, label: item.label })),
        ],
        onClick: ({ key }) =>
          dock?.setStage(key as AssistantToolSection, { effect: "depth" }),
      }}
    >
      <button
        type="button"
        className="workspace-icon-rail-btn"
        aria-label="更多工作台工具"
        title="我的电脑 · 任务与文件 · 助理设置"
      >
        <EllipsisOutlined />
      </button>
    </Dropdown>
  );

  return (
    <aside
      className="workspace-dual-sidebar"
      data-rail={activeRail}
      aria-label={ariaLabel || `${title}导航面板`}
    >
      <nav className="workspace-icon-rail" aria-label="工作台一级功能导航">
        <div className="workspace-icon-rail-top">
          <button
            type="button"
            className={`workspace-icon-rail-btn${activeRail === "chat" ? " is-active" : ""}`}
            data-rail-item="chat"
            aria-label="小序对话"
            aria-current={activeRail === "chat" ? "page" : undefined}
            title="对话"
            onClick={() => handleRailClick("chat")}
          >
            <svg viewBox="0 0 20 20" fill="none" aria-hidden="true">
              <path
                d="M10 3.25c-4 0-7.25 2.74-7.25 6.13 0 1.88 1 3.56 2.58 4.68l-.75 2.69 2.91-1.38c.79.23 1.63.36 2.51.36 4 0 7.25-2.74 7.25-6.13S14 3.25 10 3.25Z"
                stroke="currentColor"
                strokeWidth="1.45"
                strokeLinejoin="round"
              />
              <circle cx="7.3" cy="9.4" r="0.9" fill="currentColor" />
              <circle cx="10" cy="9.4" r="0.9" fill="currentColor" />
              <circle cx="12.7" cy="9.4" r="0.9" fill="currentColor" />
            </svg>
          </button>

          <button
            type="button"
            className={`workspace-icon-rail-btn${activeRail === "employees" ? " is-active" : ""}`}
            data-rail-item="employees"
            aria-label="AI 员工"
            aria-current={activeRail === "employees" ? "page" : undefined}
            title="AI 员工与执行群"
            onClick={() => handleRailClick("employees")}
          >
            <svg viewBox="0 0 20 20" fill="none" aria-hidden="true">
              <circle
                cx="7.75"
                cy="6.75"
                r="2.6"
                stroke="currentColor"
                strokeWidth="1.45"
              />
              <path
                d="M3.2 15.6c.42-2.45 2.3-4 4.55-4s4.13 1.55 4.55 4"
                stroke="currentColor"
                strokeWidth="1.45"
                strokeLinecap="round"
              />
              <circle
                cx="13.9"
                cy="7.5"
                r="1.95"
                stroke="currentColor"
                strokeWidth="1.35"
              />
              <path
                d="M13.6 11.7c1.6.16 2.9 1.38 3.25 3.35"
                stroke="currentColor"
                strokeWidth="1.35"
                strokeLinecap="round"
              />
            </svg>
            {dock?.hasRunningEmployees && (
              <i
                className="workspace-icon-rail-dot"
                aria-label="有 AI 员工正在运行"
              />
            )}
          </button>

          <button
            type="button"
            className={`workspace-icon-rail-btn${activeRail === "knowledge" ? " is-active" : ""}`}
            data-rail-item="knowledge"
            aria-label="公司知识库"
            aria-current={activeRail === "knowledge" ? "page" : undefined}
            title="公司知识库"
            onClick={() => handleRailClick("knowledge")}
          >
            <svg viewBox="0 0 20 20" fill="none" aria-hidden="true">
              <circle
                cx="10"
                cy="10"
                r="6.6"
                stroke="currentColor"
                strokeWidth="1.4"
              />
              <ellipse
                cx="10"
                cy="10"
                rx="3.1"
                ry="6.6"
                stroke="currentColor"
                strokeWidth="1.25"
              />
              <line
                x1="3.6"
                y1="10"
                x2="16.4"
                y2="10"
                stroke="currentColor"
                strokeWidth="1.25"
              />
            </svg>
          </button>
        </div>

        <div className="workspace-icon-rail-bottom">
          {dock && (
            <button
              type="button"
              className={`workspace-icon-rail-btn${browserOpen ? " is-active" : ""}`}
              data-rail-item="browser"
              aria-label={browserOpen ? "收起右侧浏览器" : "展开右侧浏览器"}
              aria-pressed={browserOpen}
              title={browserOpen ? "收起右侧浏览器" : "展开右侧浏览器"}
              onClick={() => dock.toggleBrowserSidebar()}
            >
              <svg viewBox="0 0 20 20" fill="none" aria-hidden="true">
                <rect
                  x="2.5"
                  y="3.5"
                  width="15"
                  height="13"
                  rx="2.4"
                  stroke="currentColor"
                  strokeWidth="1.4"
                />
                <line
                  x1="12.2"
                  y1="3.8"
                  x2="12.2"
                  y2="16.2"
                  stroke="currentColor"
                  strokeWidth="1.3"
                />
              </svg>
              {dock.hasRunningBrowser && !browserOpen && (
                <i
                  className="workspace-icon-rail-dot"
                  aria-label="浏览器任务运行中"
                />
              )}
            </button>
          )}
          <div className="workspace-icon-rail-more">
            {extraMenu || defaultMoreMenu}
          </div>
          {onClose && (
            <button
              type="button"
              className="workspace-icon-rail-btn ant-drawer-close"
              aria-label={closeLabel}
              title="返回待命屏（Esc）"
              onClick={onClose}
            >
              <LogoutOutlined rotate={180} />
            </button>
          )}
        </div>
      </nav>

      <div className="workspace-sublist">
        <div className="workspace-sublist-head">
          <span className="workspace-sublist-title">{title}</span>
          {headerActions && (
            <div className="workspace-sublist-actions">{headerActions}</div>
          )}
        </div>
        {subheader && (
          <div className="workspace-sublist-subheader">{subheader}</div>
        )}
        <div className="workspace-sublist-scroll">{children}</div>
      </div>
    </aside>
  );
}
