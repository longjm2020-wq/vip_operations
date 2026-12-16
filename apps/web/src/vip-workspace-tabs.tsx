import {
  AppstoreOutlined,
  ArrowLeftOutlined,
  AuditOutlined,
  BarChartOutlined,
  CloseCircleOutlined,
  CloseOutlined,
  DatabaseOutlined,
  FundProjectionScreenOutlined,
  InboxOutlined,
  LockOutlined,
  PushpinFilled,
  PushpinOutlined,
} from "@ant-design/icons";
import { Dropdown, type MenuProps } from "antd";
import { type ReactNode, useEffect, useMemo, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { useCan } from "./shared";
import { DISMISS_ALL_DROPDOWNS_EVENT } from "./dropdown-dismiss";

export interface VipWorkspaceTab {
  key: string;
  label: string;
  href: string;
  /** 是否已通过右键菜单固定（跨刷新与跨会话持久保存在本地）。 */
  pinned?: boolean;
}

const VIP_WORKSPACE_ROUTES: ReadonlyArray<{
  prefix: string;
  label: string;
  permission: string;
  icon?: ReactNode;
  showInDropdown?: boolean;
}> = [
  {
    prefix: "/analytics/compass",
    label: "经营分析",
    permission: "analytics.read",
    icon: <BarChartOutlined />,
  },
  {
    prefix: "/style-selections",
    label: "选款登记",
    permission: "selection.read",
    icon: <DatabaseOutlined />,
  },
  {
    prefix: "/products",
    label: "商品档案",
    permission: "product.read",
    icon: <AppstoreOutlined />,
  },
  {
    prefix: "/analytics/competitors",
    label: "竞品分析",
    permission: "analytics.read",
    icon: <FundProjectionScreenOutlined />,
  },
  {
    prefix: "/operations/vip/inventory",
    label: "库存明细",
    permission: "inventory.read",
    icon: <InboxOutlined />,
  },
  {
    prefix: "/operations/vip/operating-decisions",
    label: "经营决策",
    permission: "product.read",
    icon: <AuditOutlined />,
  },
  {
    prefix: "/operations/vip/integration",
    label: "唯品会接入",
    permission: "vip.settings",
    // 唯品会接入保留工作区页签识别，但不放入「唯品会工作区」快捷下拉面板。
    showInDropdown: false,
  },
];

/** Resolve a pathname to its canonical VIP workspace tab metadata. */
export function resolveVipWorkspaceRoute(pathname: string) {
  const matched = VIP_WORKSPACE_ROUTES.find((route) =>
    pathname.startsWith(route.prefix)
  );
  return matched
    ? { key: matched.prefix, label: matched.label, defaultHref: matched.prefix }
    : null;
}

function getStorageKey(userId?: number | string) {
  return `vip_workspace_tabs:${userId ?? "anon"}`;
}

function getPinnedStorageKey(userId?: number | string) {
  return `vip_workspace_pinned_tabs:${userId ?? "anon"}`;
}

function parseTabList(raw: string | null): VipWorkspaceTab[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const seen = new Set<string>();
    const result: VipWorkspaceTab[] = [];
    for (const item of parsed) {
      if (
        !item ||
        typeof item.key !== "string" ||
        typeof item.href !== "string" ||
        seen.has(item.key)
      ) {
        continue;
      }
      const route = resolveVipWorkspaceRoute(item.key);
      if (!route) continue;
      seen.add(item.key);
      result.push({
        key: route.key,
        label: route.label,
        href: item.href,
        pinned: Boolean(item.pinned),
      });
    }
    return result;
  } catch {
    return [];
  }
}

function loadStoredTabs(storageKey: string): VipWorkspaceTab[] {
  try {
    return parseTabList(window.sessionStorage.getItem(storageKey));
  } catch {
    return [];
  }
}

function loadPinnedTabs(pinnedKey: string): VipWorkspaceTab[] {
  try {
    return parseTabList(window.localStorage.getItem(pinnedKey)).map((tab) => ({
      ...tab,
      pinned: true,
    }));
  } catch {
    return [];
  }
}

function saveStoredTabs(storageKey: string, tabs: VipWorkspaceTab[]) {
  try {
    window.sessionStorage.setItem(storageKey, JSON.stringify(tabs));
  } catch {
    // 受限环境下忽略存储异常
  }
}

function savePinnedTabs(pinnedKey: string, tabs: VipWorkspaceTab[]) {
  try {
    const pinnedOnly = tabs
      .filter((tab) => tab.pinned)
      .map(({ key, label, href }) => ({ key, label, href, pinned: true }));
    if (pinnedOnly.length) {
      window.localStorage.setItem(pinnedKey, JSON.stringify(pinnedOnly));
    } else {
      window.localStorage.removeItem(pinnedKey);
    }
  } catch {
    // 受限环境下忽略存储异常
  }
}

/**
 * 合并持久固定页签与当前会话页签：
 * 固定页签始终排在最左侧且跨会话保留，会话中更新的查询参数 href 会实时回写。
 */
function mergeWorkspaceTabs(
  pinnedTabs: VipWorkspaceTab[],
  sessionTabs: VipWorkspaceTab[],
): VipWorkspaceTab[] {
  const sessionMap = new Map(sessionTabs.map((tab) => [tab.key, tab]));
  const pinnedKeys = new Set<string>();
  const pinnedList: VipWorkspaceTab[] = [];
  for (const pinned of pinnedTabs) {
    if (pinnedKeys.has(pinned.key)) continue;
    pinnedKeys.add(pinned.key);
    const live = sessionMap.get(pinned.key);
    pinnedList.push({
      key: pinned.key,
      label: pinned.label,
      href: live?.href || pinned.href,
      pinned: true,
    });
  }
  const regularList: VipWorkspaceTab[] = [];
  for (const tab of sessionTabs) {
    if (pinnedKeys.has(tab.key)) continue;
    regularList.push({
      key: tab.key,
      label: tab.label,
      href: tab.href,
      pinned: false,
    });
  }
  return [...pinnedList, ...regularList];
}

/** 管理唯品会工作区已打开入口页签（普通页签按会话保存，固定页签持久保存在本地）。 */
export function useVipWorkspaceTabs(userId?: number | string) {
  const location = useLocation();
  const navigate = useNavigate();
  const storageKey = getStorageKey(userId);
  const pinnedKey = getPinnedStorageKey(userId);

  const [tabs, setTabs] = useState<VipWorkspaceTab[]>(() =>
    mergeWorkspaceTabs(loadPinnedTabs(pinnedKey), loadStoredTabs(storageKey)),
  );

  const activeRoute = useMemo(
    () => resolveVipWorkspaceRoute(location.pathname),
    [location.pathname],
  );

  useEffect(() => {
    setTabs(
      mergeWorkspaceTabs(loadPinnedTabs(pinnedKey), loadStoredTabs(storageKey)),
    );
  }, [storageKey, pinnedKey]);

  // 同账号跨标签页调整固定页签时实时同步
  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key !== pinnedKey) return;
      setTabs((prev) => mergeWorkspaceTabs(loadPinnedTabs(pinnedKey), prev));
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [pinnedKey]);

  useEffect(() => {
    if (!activeRoute) return;
    const currentHref = `${location.pathname}${location.search}${location.hash}`;
    setTabs((prev) => {
      const idx = prev.findIndex((tab) => tab.key === activeRoute.key);
      if (idx === -1) {
        const next: VipWorkspaceTab[] = [
          ...prev,
          {
            key: activeRoute.key,
            label: activeRoute.label,
            href: currentHref,
            pinned: false,
          },
        ];
        saveStoredTabs(storageKey, next);
        return next;
      }
      if (
        prev[idx].href === currentHref &&
        prev[idx].label === activeRoute.label
      ) {
        return prev;
      }
      const next = prev.map((tab, i) =>
        i === idx
          ? {
              ...tab,
              key: activeRoute.key,
              label: activeRoute.label,
              href: currentHref,
            }
          : tab,
      );
      saveStoredTabs(storageKey, next);
      if (prev[idx].pinned) {
        savePinnedTabs(pinnedKey, next);
      }
      return next;
    });
  }, [
    activeRoute,
    location.hash,
    location.pathname,
    location.search,
    pinnedKey,
    storageKey,
  ]);

  const closeTab = (key: string) => {
    const idx = tabs.findIndex((tab) => tab.key === key);
    if (idx === -1) return;
    // 已固定的入口页签需先释放再关闭，防止日常切换误关
    if (tabs[idx].pinned) return;
    const remaining = tabs.filter((tab) => tab.key !== key);
    setTabs(remaining);
    saveStoredTabs(storageKey, remaining);

    if (activeRoute?.key === key) {
      const nextTab = remaining[Math.min(idx, remaining.length - 1)];
      navigate(nextTab ? nextTab.href : "/operations?platform=vip");
    }
  };

  const togglePinTab = (key: string) => {
    setTabs((prev) => {
      const target = prev.find((tab) => tab.key === key);
      if (!target) return prev;
      const nextPinned = !target.pinned;
      const others = prev.filter((tab) => tab.key !== key);
      const pinnedGroup = others.filter((tab) => tab.pinned);
      const regularGroup = others.filter((tab) => !tab.pinned);
      const updated: VipWorkspaceTab = { ...target, pinned: nextPinned };
      const next = nextPinned
        ? [...pinnedGroup, updated, ...regularGroup]
        : [...pinnedGroup, updated, ...regularGroup];
      saveStoredTabs(storageKey, next);
      savePinnedTabs(pinnedKey, next);
      return next;
    });
  };

  const closeOtherUnpinnedTabs = (keepKey: string) => {
    const keepTab = tabs.find((tab) => tab.key === keepKey);
    if (!keepTab) return;
    const remaining = tabs.filter(
      (tab) => tab.pinned || tab.key === keepKey,
    );
    setTabs(remaining);
    saveStoredTabs(storageKey, remaining);

    if (
      activeRoute &&
      !remaining.some((tab) => tab.key === activeRoute.key)
    ) {
      navigate(keepTab.href);
    }
  };

  const reorderTabs = (fromKey: string, toKey: string) => {
    if (fromKey === toKey) return;
    setTabs((prev) => {
      const fromIdx = prev.findIndex((tab) => tab.key === fromKey);
      const toIdx = prev.findIndex((tab) => tab.key === toKey);
      if (fromIdx === -1 || toIdx === -1 || fromIdx === toIdx) return prev;
      // 固定区与普通区各自独立调序，保持「固定在左、普通在右」的稳定秩序
      if (Boolean(prev[fromIdx].pinned) !== Boolean(prev[toIdx].pinned)) {
        return prev;
      }
      const next = [...prev];
      const [moved] = next.splice(fromIdx, 1);
      next.splice(toIdx, 0, moved);
      saveStoredTabs(storageKey, next);
      if (moved.pinned) {
        savePinnedTabs(pinnedKey, next);
      }
      return next;
    });
  };

  return {
    tabs,
    activeTabKey: activeRoute?.key,
    closeTab,
    togglePinTab,
    closeOtherUnpinnedTabs,
    reorderTabs,
  };
}

/** Render the 唯品会工作区 link with a hover dropdown of permitted sub-module entries. */
export function VipWorkspaceRootDropdown({
  activeTabKey,
}: {
  activeTabKey?: string;
}) {
  const [open, setOpen] = useState(false);
  const analytics = useCan("analytics.read");
  const selection = useCan("selection.read");
  const products = useCan("product.read");
  const inventory = useCan("inventory.read");

  useEffect(() => {
    if (!open) return;
    const dismiss = () => setOpen(false);
    window.addEventListener(DISMISS_ALL_DROPDOWNS_EVENT, dismiss);
    return () =>
      window.removeEventListener(DISMISS_ALL_DROPDOWNS_EVENT, dismiss);
  }, [open]);

  const permissions: Record<string, boolean> = {
    "analytics.read": analytics,
    "selection.read": selection,
    "product.read": products,
    "inventory.read": inventory,
  };

  const menuItems: MenuProps["items"] = VIP_WORKSPACE_ROUTES.filter(
    (route) => route.showInDropdown !== false
  ).map((route) => {
    const permitted = permissions[route.permission];
    return {
      key: route.prefix,
      icon: route.icon,
      label: (
        <Link to={route.prefix}>
          {route.label}
          {!permitted && (
            <LockOutlined
              aria-label="需申请权限"
              style={{ marginLeft: 6, fontSize: 12, opacity: 0.7 }}
            />
          )}
        </Link>
      ),
    };
  });

  const rootLink = (
    <Link to="/operations?platform=vip" className="vip-workspace-root-link">
      <ArrowLeftOutlined /> 唯品会工作区
    </Link>
  );

  if (!menuItems.length) return rootLink;

  return (
    <Dropdown
      open={open}
      onOpenChange={setOpen}
      menu={{
        items: menuItems,
        selectedKeys: activeTabKey ? [activeTabKey] : [],
        onClick: () => setOpen(false),
      }}
      trigger={["hover"]}
      placement="bottomLeft"
      overlayClassName="vip-workspace-root-dropdown"
    >
      {rootLink}
    </Dropdown>
  );
}

interface VipWorkspaceTabBarProps {
  tabs: VipWorkspaceTab[];
  activeTabKey?: string;
  onCloseTab: (key: string) => void;
  onTogglePinTab?: (key: string) => void;
  onCloseOtherUnpinnedTabs?: (key: string) => void;
  onReorderTabs: (fromKey: string, toKey: string) => void;
}

/** 渲染唯品会工作区入口页签栏：支持切换、拖拽调序、关闭以及右键「固定 / 释放」。 */
export function VipWorkspaceTabBar({
  tabs,
  activeTabKey,
  onCloseTab,
  onTogglePinTab,
  onCloseOtherUnpinnedTabs,
  onReorderTabs,
}: VipWorkspaceTabBarProps) {
  const [draggingKey, setDraggingKey] = useState<string | null>(null);
  const [dragOverKey, setDragOverKey] = useState<string | null>(null);
  const [contextMenuKey, setContextMenuKey] = useState<string | null>(null);

  useEffect(() => {
    if (!contextMenuKey) return;
    const dismiss = () => setContextMenuKey(null);
    window.addEventListener(DISMISS_ALL_DROPDOWNS_EVENT, dismiss);
    return () =>
      window.removeEventListener(DISMISS_ALL_DROPDOWNS_EVENT, dismiss);
  }, [contextMenuKey]);

  if (!tabs.length) return null;

  const hasPinnedTabs = tabs.some((tab) => tab.pinned);
  const hasRegularTabs = tabs.some((tab) => !tab.pinned);

  return (
    <div
      className="vip-workspace-tabs"
      role="tablist"
      aria-label="唯品会工作区已打开页面"
    >
      {tabs.map((tab, index) => {
        const isActive = tab.key === activeTabKey;
        const isPinned = Boolean(tab.pinned);
        const isDragging = tab.key === draggingKey;
        const isDragOver = tab.key === dragOverKey && draggingKey !== tab.key;
        const isLastPinned =
          hasPinnedTabs &&
          hasRegularTabs &&
          isPinned &&
          !tabs[index + 1]?.pinned;
        const hasOtherUnpinned = tabs.some(
          (item) => !item.pinned && item.key !== tab.key,
        );

        const menuItems: MenuProps["items"] = [
          {
            key: isPinned ? "unpin" : "pin",
            icon: isPinned ? <PushpinFilled /> : <PushpinOutlined />,
            label: isPinned ? "释放" : "固定",
            onClick: () => {
              setContextMenuKey(null);
              onTogglePinTab?.(tab.key);
            },
          },
          ...(!isPinned
            ? [
                { type: "divider" as const },
                {
                  key: "close",
                  icon: <CloseOutlined />,
                  label: "关闭",
                  onClick: () => {
                    setContextMenuKey(null);
                    onCloseTab(tab.key);
                  },
                },
              ]
            : []),
          ...(hasOtherUnpinned && onCloseOtherUnpinnedTabs
            ? [
                ...(isPinned ? [{ type: "divider" as const }] : []),
                {
                  key: "close-others",
                  icon: <CloseCircleOutlined />,
                  label: "关闭其他未固定",
                  onClick: () => {
                    setContextMenuKey(null);
                    onCloseOtherUnpinnedTabs(tab.key);
                  },
                },
              ]
            : []),
        ];

        return (
          <Dropdown
            key={tab.key}
            trigger={["contextMenu"]}
            open={contextMenuKey === tab.key}
            onOpenChange={(nextOpen) =>
              setContextMenuKey(nextOpen ? tab.key : null)
            }
            rootClassName="vip-workspace-tab-context-menu xuti-context-menu"
            menu={{ items: menuItems }}
          >
            <div
              draggable
              data-tab-key={tab.key}
              data-pinned={isPinned ? "true" : "false"}
              title={isPinned ? "已固定，右键可释放" : "右键可固定"}
              onDragStart={(e) => {
                setContextMenuKey(null);
                e.dataTransfer.effectAllowed = "move";
                e.dataTransfer.setData("text/plain", tab.key);
                setDraggingKey(tab.key);
              }}
              onDragOver={(e) => {
                e.preventDefault();
                e.dataTransfer.dropEffect = "move";
                if (dragOverKey !== tab.key) setDragOverKey(tab.key);
              }}
              onDrop={(e) => {
                e.preventDefault();
                const fromKey =
                  draggingKey || e.dataTransfer.getData("text/plain");
                if (fromKey && fromKey !== tab.key) {
                  onReorderTabs(fromKey, tab.key);
                }
                setDraggingKey(null);
                setDragOverKey(null);
              }}
              onDragEnd={() => {
                setDraggingKey(null);
                setDragOverKey(null);
              }}
              className={`vip-workspace-tab${isActive ? " is-active" : ""}${
                isPinned ? " is-pinned" : ""
              }${isLastPinned ? " is-last-pinned" : ""}${
                isDragging ? " is-dragging" : ""
              }${isDragOver ? " is-drag-over" : ""}`}
            >
              {isPinned && (
                <PushpinFilled
                  className="vip-workspace-tab-pin"
                  aria-label="已固定"
                />
              )}
              <Link
                to={tab.href}
                draggable={false}
                role="tab"
                aria-selected={isActive}
                aria-current={isActive ? "page" : undefined}
                className="vip-workspace-tab-link"
              >
                {tab.label}
              </Link>
              {!isPinned && (
                <button
                  type="button"
                  className="vip-workspace-tab-close"
                  aria-label={`关闭${tab.label}`}
                  onClick={() => onCloseTab(tab.key)}
                >
                  <CloseOutlined aria-hidden="true" />
                </button>
              )}
            </div>
          </Dropdown>
        );
      })}
    </div>
  );
}
