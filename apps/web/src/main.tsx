import { clearSelectionWorkspaceCache, SelectionWorkspace } from "./selection-workspace";
import { FloatingPanels } from "./floating-panels";
import { DesktopUpdateNotice } from "./desktop-update-notice";
import { WorkspaceHealthBadge } from "./workspace-health-badge";
import { WorkspaceBackdrop, WorkspaceShellBackdrop } from "./workspace-shell-backdrop";
import { WORKSPACE_BACKDROP_THEMES } from "./workspace-backdrop-themes";
import { askXiaoxuFromPage } from "./assistant-bridge";
import {
  resolveVipWorkspaceRoute,
  useVipWorkspaceTabs,
  VipWorkspaceRootDropdown,
  VipWorkspaceTabBar,
} from "./vip-workspace-tabs";
import React, { useState } from "react";
import { lazyPage } from "./page-resource-loader";
const CompassAnalyticsPage = lazyPage(() => import("./compass-analytics").then(module => ({ default: module.CompassAnalyticsPage })));
const CompetitorAnalysisPage = lazyPage(() => import("./competitor-analysis").then(module => ({ default: module.CompetitorAnalysisPage })));
const OperationsWorkspacePage = lazyPage(() => import("./operations-workspace").then(module => ({ default: module.OperationsWorkspacePage })));
const PersonalWorkspacePage = lazyPage(() => import("./personal-workspace").then(module => ({ default: module.PersonalWorkspacePage })));
const AigcPage = lazyPage(() => import("./aigc").then(module => ({ default: module.AigcPage })));
const CompassAISettingsPage = lazyPage(() => import("./compass-ai-settings").then(module => ({ default: module.CompassAISettingsPage })));
const PublicSelectionCollection = lazyPage(() => import("./selection-collections").then(module => ({ default: module.PublicSelectionCollection })));
const PublicCompassReport = lazyPage(() => import("./public-compass-report").then(module => ({ default: module.PublicCompassReport })));
const PublicCompetitorAnalysis = lazyPage(() => import("./public-competitor-analysis").then(module => ({ default: module.PublicCompetitorAnalysis })));
const SelectionMobilePhotos = lazyPage(() => import("./selection-mobile-photos").then(module => ({ default: module.SelectionMobilePhotos })));
import { createRoot } from "react-dom/client";
import { QueryClientProvider, useQuery } from "@tanstack/react-query";
import {
  BrowserRouter,
  Link,
  Navigate,
  Route,
  Routes,
  useLocation,
  useNavigate,
  useSearchParams,
} from "react-router-dom";
import { create } from "zustand";
import {
  App,
  Alert,
  Button,
  Checkbox,
  Form,
  Grid,
  Input,
  Layout,
  Menu,
  Space,
  Spin,
} from "antd";

import {
  AppstoreOutlined,
  AuditOutlined,
  InboxOutlined,
  DatabaseOutlined,
  ApartmentOutlined,
  SettingOutlined,
  MenuFoldOutlined,
  MenuUnfoldOutlined,
  ArrowLeftOutlined,
  ArrowRightOutlined,
  UserOutlined,
  LockOutlined,
  HomeOutlined,
  MessageOutlined,
  ThunderboltOutlined,
} from "@ant-design/icons";
import { api, queryClient, setCsrf } from "./api";
import { UserContext, Row } from "./shared";
import { PageSearchContext } from "./page-search";
import { AccountMenu } from "./account-menu";
import { WorkspaceMenuIcon } from "./workspace-menu-icon";
import { ProjectNotifications } from "./project-notifications";
import { PageResourceBoundary } from "./page-resource-boundary";
const ColorSizeMappings = lazyPage(() => import("./color-size-mappings").then(module => ({ default: module.ColorSizeMappings })));
const ProductArchive = lazyPage(() => import("./product-archive").then(module => ({ default: module.ProductArchive })));
const ProductOperatingDecisionsPage = lazyPage(() => import("./product-operating-decisions-page").then(module => ({ default: module.ProductOperatingDecisionsPage })));
const InventoryDetailsPage = lazyPage(() => import("./operations").then(module => ({ default: module.InventoryDetailsPage })));
const ProductDetail = lazyPage(() => import("./operations").then(module => ({ default: module.ProductDetail })));
const AccessPage = lazyPage(() => import("./system").then(module => ({ default: module.AccessPage })));
const AuditPage = lazyPage(() => import("./system").then(module => ({ default: module.AuditPage })));
const VipPage = lazyPage(() => import("./vip").then(module => ({ default: module.VipPage })));
const ProjectTablesPage = lazyPage(()=>import("./project-tables").then(module=>({default:module.ProjectTablesPage})));
const ProjectTablePage = lazyPage(()=>import("./project-tables").then(module=>({default:module.ProjectTablePage})));
const StyleSelectionsPage = lazyPage(() => import("./style-selections").then(module => ({ default: module.StyleSelectionsPage })));
import { ManualPage } from "./manual";
import { PersonalAssistantProvider } from "./personal-assistant-provider";
import { AssistantWebsiteOpening } from "./assistant-website-opening";
import { WorkspaceCompanion } from "./workspace-companion";
import { CompassUpdateGlobalHost } from "./compass-update-global-host";
import { resetCompassUpdateForUser } from "./compass-update-store";
const SopPage = lazyPage(() => import("./projects").then(module => ({ default: module.SopPage })));
const ProjectsPage = lazyPage(() => import("./projects").then(module => ({ default: module.ProjectsPage })));
const ProjectDetailPage = lazyPage(() => import("./projects").then(module => ({ default: module.ProjectDetailPage })));
import "./style.css";
import "./workspace-shell.css";
import "./login.css";
import { AppearanceProvider } from "./appearance";
import { useGlobalDropdownOutsideDismiss } from "./dropdown-dismiss";
const coreFeatureSummary = "小序订阅优先与账号余量 · 原版 Chrome 眼睛与手 · 多引擎直聊与本机附件分析 · 流式多模态对话与代码解释器 · URL 上下文与文件检索 · CLI 命令库、AI 员工自主调用与执行审计 · 通用任务执行引擎与统一进度卡 · 作战室与 AI 员工并行协作、工作流库与智能验收 · 公开资料持续学习与核验 · 公司知识库 · 智选模型与用量 · 实时语音 · 网页搜索、实况与按需副驾、语音插话、重新定位与重复操作拦截、Computer Use 电脑操作 · AI 桌面独立操作 · 文档与图片 · 批量服装口播与音色复刻 · 经营分析与商品决策 · 聚水潭库存与每日监控强提醒 · 智能补货闭环 · 协作表格 · AIGC";
const useUi = create<{ collapsed: boolean; toggle: () => void }>((set) => ({
  collapsed: false,
  toggle: () => set((s) => ({ collapsed: !s.collapsed })),
}));
function BrandMark({ collapsed = false }: { collapsed?: boolean }) {
  return (
    <span
      className={
        collapsed ? "brand-wordmark brand-wordmark-collapsed" : "brand-wordmark"
      }
      role="img"
      aria-label="XUTI 衣序"
      title={coreFeatureSummary}
    />
  );
}
const LOGIN_BACKDROP_KEY = "xuti.login.lastBackdrop";

function Login() {
  const [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const [background] = useState(() => {
    let previous: string | null = null;
    try {
      previous = sessionStorage.getItem(LOGIN_BACKDROP_KEY);
    } catch {
      // 受限浏览器仍可随机展示四款背景。
    }
    const choices = WORKSPACE_BACKDROP_THEMES.filter(
      (item) => item.id !== previous,
    );
    return choices[Math.floor(Math.random() * choices.length)];
  });
  React.useEffect(() => {
    try {
      sessionStorage.setItem(LOGIN_BACKDROP_KEY, background.id);
    } catch {
      // 登录不依赖浏览器存储。
    }
  }, [background]);

  return (
    <main className="login">
      <WorkspaceBackdrop theme={background} />
      <header className="login-brand">
        <BrandMark />
      </header>
      <div className="login-content">
        <h1 className="login-slogan">
          让好产品，
          <br />
          <span>遇见新的可能。</span>
        </h1>
        <section className="login-box" aria-labelledby="login-title">
          <h2 id="login-title">欢迎回来</h2>
          <p className="login-description">使用管理员为您建立的账户登录。</p>
          {error && <Alert type="error" title={error} className="notice" />}
          <Form
            layout="vertical"
            requiredMark={false}
            initialValues={{ rememberMe: false }}
            onFinish={async (b) => {
              setBusy(true);
              setError("");
              try {
                const r = await api("/auth/login", "POST", b);
                setCsrf(r.data.csrfToken);
                queryClient.setQueryData(["me"], r.data);
              } catch (e) {
                setError((e as Error).message);
              } finally {
                setBusy(false);
              }
            }}
          >
            <Form.Item
              name="username"
              label="用户名"
              rules={[{ required: true, message: "请输入用户名" }]}
            >
              <Input
                prefix={<UserOutlined aria-hidden />}
                autoComplete="username"
                placeholder="请输入用户名"
                size="large"
              />
            </Form.Item>
            <Form.Item
              name="password"
              label="密码"
              rules={[{ required: true, message: "请输入密码" }]}
            >
              <Input.Password
                prefix={<LockOutlined aria-hidden />}
                autoComplete="current-password"
                placeholder="请输入密码"
                size="large"
              />
            </Form.Item>
            <Form.Item name="rememberMe" valuePropName="checked">
              <Checkbox>保持登录 30 天</Checkbox>
            </Form.Item>
            <Button
              type="primary"
              htmlType="submit"
              icon={<ArrowRightOutlined aria-hidden />}
              iconPlacement="end"
              block
              size="large"
              loading={busy}
            >
              进入工作台
            </Button>
          </Form>
        </section>
      </div>
      <footer className="login-note">
        <span>内部经营系统 · 商品与供应链管理</span>
        <span className="login-scene">
          <svg width="22" height="16" viewBox="0 0 22 16" fill="none" aria-hidden="true">
            <path d="M1 7v2m4-5v8m4-11v14m4-10v6m4-8v10m4-7v4" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
          </svg>
          {background.label}
        </span>
      </footer>
    </main>
  );
}
function ColorSizeMappingsPage() {
  const [params, setParams] = useSearchParams();
  const tab = params.get("tab") === "size" ? "size" : "color";
  return <ColorSizeMappings tab={tab} onTabChange={tab => setParams({ tab })} />;
}
function Workspace({ user }: { user: Row }) {
  const location = useLocation(),
    ui = useUi();
  const personalWorkspace = location.pathname === "/my-workspace";
  const screens = Grid.useBreakpoint();
  const mobileWorkspace = personalWorkspace && screens.md === false;
  const [workspaceNavOpen, setWorkspaceNavOpen] = useState(false);
  const [workspaceNavCollapsed, setWorkspaceNavCollapsed] = useState(() => {
    try {
      return localStorage.getItem(`xuti-workspace-nav-collapsed:${user.id}`) === "true";
    } catch {
      return false;
    }
  });
  React.useEffect(() => {
    try {
      setWorkspaceNavCollapsed(
        localStorage.getItem(`xuti-workspace-nav-collapsed:${user.id}`) === "true",
      );
    } catch {
      setWorkspaceNavCollapsed(false);
    }
  }, [user.id]);
  const navCollapsed = mobileWorkspace ? !workspaceNavOpen : personalWorkspace ? workspaceNavCollapsed : ui.collapsed;
  const toggleNavigation = () => {
    if (mobileWorkspace) { setWorkspaceNavOpen(!workspaceNavOpen); return; }
    if (!personalWorkspace) { ui.toggle(); return; }
    const next = !workspaceNavCollapsed;
    setWorkspaceNavCollapsed(next);
    try { localStorage.setItem(`xuti-workspace-nav-collapsed:${user.id}`, String(next)); } catch { /* The layout still changes for this page. */ }
  };
  React.useEffect(() => setWorkspaceNavOpen(false), [location.pathname]);
  const [searchHost, setSearchHost] = useState<HTMLDivElement | null>(null);
  React.useEffect(() => {
    const header = searchHost?.closest<HTMLElement>(".topbar");
    if (!header) return;
    const publishHeight = () => header.parentElement?.style.setProperty("--workspace-topbar-height", `${header.getBoundingClientRect().height}px`);
    const observer = new ResizeObserver(publishHeight);
    observer.observe(header); publishHeight();
    return () => observer.disconnect();
  }, [searchHost]);
  const originalItems = [
    { key: "/analytics/compass", label: "经营分析", icon: <DatabaseOutlined />, permission: "analytics.read" },
    { key: "/analytics/competitors", label: "竞品分析", icon: <DatabaseOutlined />, permission: "analytics.read" },
    { key: "/operations/vip/inventory", label: "库存明细", icon: <InboxOutlined />, permission: "inventory.read" },
    { key: "/operations/vip/operating-decisions", label: "经营决策", icon: <AuditOutlined />, permission: "product.read" },
    {
      key: "/products",
      label: "商品档案",
      icon: <AppstoreOutlined />,
      permission: "product.read",
    },
    {
      key: "/style-selections",
      label: "选款登记",
      icon: <DatabaseOutlined />,
      permission: "selection.read",
    },
    {
      key: "/project-management",
      label: "项目协作",
      icon: <ApartmentOutlined />,
      children: [
        { key: "/sops", label: "新建SOP", permission: undefined },
        { key: "/projects", label: "新建项目", permission: undefined },
        { key: "/project-tables", label: "新建表格", permission: undefined },
      ],
    },
    {
      key: "/settings",
      label: "系统设置",
      icon: <SettingOutlined />,
      children: [
        { key: "/users", label: "用户", permission: "user.read" },
        { key: "/roles", label: "角色权限", permission: "role.read" },
        { key: "/audit-logs", label: "操作日志", permission: "audit.read" },
        ...(user.roleCodes?.includes("SUPER_ADMIN") ? [{ key: "/settings/ai", label: "AI 模型管理", permission: "analytics.manage" }] : []),
      ],
    },
  ];
  originalItems.push({ key: "/operations/vip/integration", label: "唯品会接入", icon: <SettingOutlined />, permission: "vip.settings" });
  const settings = originalItems.find((i) => i.key === "/settings")!;
  const operationKeys = ["/analytics/compass", "/analytics/competitors", "/style-selections", "/products", "/operations/vip/inventory", "/operations/vip/operating-decisions", "/operations/vip/integration"];
  const items = [
    { key: "/aigc", label: "AIGC创作", icon: <ThunderboltOutlined />, permission: undefined, children: undefined },
    {
      key: "/operations",
      label: "运营中心",
      icon: <DatabaseOutlined />,
      permission: undefined,
      children: undefined,
    },
    originalItems.find((i) => i.key === "/project-management")!,
    settings,
  ];
  const visibleItems = items
    .filter((i) => !i.permission || user.permissions.includes(i.permission))
    .map((i) => ({
      ...i,
      children: i.children
        ?.filter(
          (c) => !c.permission || user.permissions.includes(c.permission),
        ),
    }))
    .filter((i) => !i.children || i.children.length > 0);
  const selected = operationKeys.some((key) => location.pathname.startsWith(key))
    ? "/operations"
    : items
        .flatMap((i) => i.children?.map((c) => c.key) || [i.key])
        .sort((a, b) => b.length - a.length)
        .find((k) => location.pathname.startsWith(k));
  const parent = items.find((i) =>
    i.children?.some((c) => c.key === selected),
  )?.key;
  const [openMenuKeys,setOpenMenuKeys]=useState<string[]>([]);
  React.useEffect(()=>{
    if (parent) setOpenMenuKeys(keys=>keys.includes(parent) ? keys : [...keys,parent]);
  },[parent]);
  const activeKey = parent || selected;
  const activeWorkspace = visibleItems.find((i) => i.key === activeKey);
  const tableDetail = location.pathname.startsWith("/project-tables/");
  const collaborationTable = location.pathname.startsWith("/style-selections") || location.pathname === "/products" || location.pathname === "/operations/vip/operating-decisions" || tableDetail;
  // 切换进入协作表格工作区时将窗口滚动位置归零，防止残留偏移导致顶栏或底部被裁切
  React.useEffect(() => {
    if (!collaborationTable) return;
    if (window.scrollX !== 0 || window.scrollY !== 0) {
      window.scrollTo(0, 0);
    }
  }, [collaborationTable, location.pathname]);
  const inventoryTable = location.pathname === "/operations/vip/inventory";
  const vipWorkspaceRoute = resolveVipWorkspaceRoute(location.pathname);
  const {
    tabs: vipTabs,
    activeTabKey: activeVipTabKey,
    closeTab: closeVipTab,
    togglePinTab: togglePinVipTab,
    closeOtherUnpinnedTabs: closeOtherUnpinnedVipTabs,
    reorderTabs: reorderVipTabs,
  } = useVipWorkspaceTabs(user?.id);
  const menu = visibleItems.map((item) => {
    const children = item.children?.map((child) => ({
      key: child.key,
      label: (
        <Link to={child.key} aria-current={selected === child.key ? "page" : undefined}>
          {child.label}
        </Link>
      ),
    }));
    return {
      key: item.key,
      icon: navCollapsed ? (
        <WorkspaceMenuIcon workspace={item.key} selected={item.key === activeKey} />
      ) : item.icon,
      popupClassName: item.children ? "workspace-menu-popup" : undefined,
      label: item.children ? item.label : (
        <Link
          to={item.key === activeKey ? location.pathname + location.search : item.key}
          aria-current={item.key === activeKey ? "page" : undefined}
          onClick={() => setWorkspaceNavOpen(false)}
        >
          {item.label}
        </Link>
      ),
      children: navCollapsed && children ? [{
        key: `${item.key}-heading`,
        type: "group" as const,
        label: <span className="workspace-menu-popup-heading">{item.label}</span>,
        children,
      }] : children,
    };
  });
  const navigate = useNavigate();
  const aigcParams = location.pathname === "/aigc" ? new URLSearchParams(location.search) : null;
  const aigcTalkVideo = aigcParams?.get("view") === "talk-video";
  const aigcProject = Boolean(aigcParams?.get("project"));
  const aigcSubpageLabel = aigcTalkVideo
    ? "AI智能成片"
    : aigcProject
      ? (aigcParams?.get("kind") === "detail"
          ? "电商详情页制作"
          : aigcParams?.get("kind") === "digital"
            ? "数字人"
            : "短视频制作")
      : undefined;
  const routeBack=tableDetail ? {href:"/project-tables",label:"返回表格列表"}
    : location.pathname.startsWith("/projects/") ? {href:"/projects",label:"返回项目列表"}
    : selected && location.pathname!==selected && activeWorkspace?.children?.some(child=>child.key===selected)
      ? {href:selected,label:`返回${activeWorkspace.children.find(child=>child.key===selected)!.label}`}
      : undefined;
  const handleLogout = async () => {
    resetCompassUpdateForUser(null);
    await api("/auth/logout", "POST", {});
    clearSelectionWorkspaceCache();
    queryClient.removeQueries({
      predicate: (q) => q.queryKey[0] !== "me",
    });
    setCsrf("");
    queryClient.setQueryData(["me"], null);
  };
  return (
    <PageSearchContext.Provider value={searchHost}><UserContext.Provider value={user}><PersonalAssistantProvider key={user.id}>
      <Layout className={`workspace${personalWorkspace ? " workspace-future" : ""}`}>
        <WorkspaceShellBackdrop />
        {mobileWorkspace && workspaceNavOpen && <button type="button" className="workspace-nav-scrim" aria-label="关闭工作区导航" onClick={() => setWorkspaceNavOpen(false)} />}
        <Layout.Sider width={224} collapsed={navCollapsed} collapsedWidth={mobileWorkspace ? 0 : 60} className="sidebar">
          <Link
            to="/my-workspace"
            className="brand"
            onClick={(event) => {
              if (
                event.button !== 0 ||
                event.metaKey ||
                event.ctrlKey ||
                event.shiftKey ||
                event.altKey
              ) {
                return;
              }
              setWorkspaceNavOpen(false);
              window.dispatchEvent(new CustomEvent("xuti:workspace-go-home"));
            }}
          >
            <BrandMark collapsed={navCollapsed} />
          </Link>
          {personalWorkspace && (
            <div className="sidebar-workspace-slot" />
          )}
          <Menu
            mode="inline"
            theme="dark"
            aria-label="工作区导航"
            selectedKeys={personalWorkspace ? ["/my-workspace"] : selected ? [selected] : []}
            openKeys={openMenuKeys}
            onOpenChange={setOpenMenuKeys}
            items={[
              {
                key: "/my-workspace",
                icon: <HomeOutlined />,
                label: <Link to="/my-workspace" aria-current={personalWorkspace ? "page" : undefined} onClick={() => setWorkspaceNavOpen(false)}>我的工作台</Link>,
              },
              ...menu,
            ]}
          />
        </Layout.Sider>
        <Layout>
          <Layout.Header className="topbar">
            <div className="topbar-main">
              <Button
                type="text"
                aria-label={navCollapsed ? "展开工作区导航" : "收起工作区导航"}
                onClick={toggleNavigation}
                icon={
                  navCollapsed ? <MenuUnfoldOutlined /> : <MenuFoldOutlined />
                }
              />
              <span className="workspace-title">
                {location.pathname === "/my-workspace" ? "我的工作台" : activeWorkspace?.label || "使用手册"}
              </span>
            </div>
            <nav
              className="workspace-subnav"
              aria-label={`${activeWorkspace?.label || "工作台"}功能导航`}
            >
              {aigcSubpageLabel ? (
                <div className="workspace-path">
                  <Button
                    type="text"
                    size="small"
                    className="workspace-back-button"
                    icon={<ArrowLeftOutlined />}
                    onClick={() => {
                      const event = new CustomEvent("xuti:aigc-navigate-home", { cancelable: true });
                      if (window.dispatchEvent(event)) {
                        navigate("/aigc");
                      }
                    }}
                  >
                    返回创作空间
                  </Button>
                  <span aria-hidden="true">/</span>
                  <span aria-current="page">{aigcSubpageLabel}</span>
                </div>
              ) : routeBack ? <div className="workspace-path"><Link to={routeBack.href} aria-label={routeBack.label}><ArrowLeftOutlined/> {routeBack.label}</Link></div> : vipWorkspaceRoute ? (
                <div className="workspace-path">
                  <VipWorkspaceRootDropdown activeTabKey={activeVipTabKey} />
                  <span aria-hidden="true">/</span>
                  <VipWorkspaceTabBar
                    tabs={vipTabs}
                    activeTabKey={activeVipTabKey}
                    onCloseTab={closeVipTab}
                    onTogglePinTab={togglePinVipTab}
                    onCloseOtherUnpinnedTabs={closeOtherUnpinnedVipTabs}
                    onReorderTabs={reorderVipTabs}
                  />
                </div>
              ) : null}
            </nav>
            <div ref={setSearchHost} className="topbar-search-host" role="search" aria-label="当前页面搜索"/>
            {personalWorkspace && (
              <div className="topbar-stage-nav-host" aria-label="工作台场景切换" />
            )}
            <DesktopUpdateNotice inHeader />
            <Space className="topbar-actions" size={10}>
              {!personalWorkspace && (
                <Button
                  type="text"
                  size="small"
                  icon={<MessageOutlined />}
                  className="topbar-ask-xiaoxu"
                  onClick={() => {
                    const p = location.pathname;
                    const prompt = p.startsWith("/analytics/compass")
                      ? "结合当前经营分析页面，帮我总结近 15 天核心销售趋势、高退货款与优化建议"
                      : p.startsWith("/analytics/competitors")
                        ? "结合当前竞品分析页面，对比我们与竞品品牌的价格带和热销商品亮点"
                        : p.startsWith("/style-selections")
                          ? "帮我汇总选款登记池的状态分布与近期重点款式"
                          : p.startsWith("/operations/vip/inventory")
                            ? "结合当前库存明细页面，帮我核对低库存风险与补货建议"
                            : p.startsWith("/operations/vip/operating-decisions")
                              ? "结合当前经营决策页面，帮我梳理待确认补货资格、高退货或建议停售的重点款式"
                              : p.startsWith("/products")
                              ? "帮我核查当前商品档案与 SKU 建档情况，或输入款号做 360° 全景诊断"
                              : p.startsWith("/operations")
                                ? "帮我汇总待处理补货建议、进行中采购单与供应商协同进度"
                                : p.startsWith("/aigc")
                                  ? "帮我检索当前 AIGC 创作资产库中的数字人、素材与克隆音色"
                                  : p.startsWith("/projects") ||
                                      p.startsWith("/sops") ||
                                      p.startsWith("/project-tables")
                                    ? "帮我梳理近期项目进展、相关 SOP 流程与协作表格"
                                    : "结合当前页面内容，帮我快速梳理重点数据与下一步行动建议";
                    askXiaoxuFromPage({ prompt, focus: true });
                  }}
                >
                  问小序
                </Button>
              )}
              {!personalWorkspace && <ProjectNotifications />}
              {personalWorkspace && <WorkspaceHealthBadge />}
              <AccountMenu
                user={user}
                avatarOnly={personalWorkspace}
                onLogout={handleLogout}
              />
            </Space>
          </Layout.Header>
          {/* Commit the route marker with its content, after lazy routes resolve. */}
          <PageResourceBoundary routeContent>
          <Layout.Content
            className={`content${collaborationTable ? " selection-workspace-content" : ""}${inventoryTable ? " compact-table-content" : ""}`}
            data-voice-page-root="true"
            data-voice-page-path={location.pathname + location.search + location.hash}
          >
            <Routes>
              <Route path="/my-workspace" element={<PersonalWorkspacePage key={user.id} />} />
              <Route path="/aigc" element={<AigcPage key={user.id} />} />
              <Route path="/settings/ai" element={<CompassAISettingsPage />} />
              <Route path="/help" element={<ManualPage />} />
              <Route path="/operations" element={<OperationsWorkspacePage />} />
              <Route path="/operations/vip/inventory" element={<InventoryDetailsPage />} />
              <Route path="/operations/vip/operating-decisions" element={<ProductOperatingDecisionsPage key={user.id} />} />
              <Route path="/products/:id" element={<ProductDetail />} />
              <Route path="/products" element={<ProductArchive key={user.id}/>} />
              <Route
                path="/color-size-mappings"
                element={<ColorSizeMappingsPage />}
              />
              <Route
                path="/color-mappings"
                element={
                  <Navigate to="/color-size-mappings?tab=color" replace />
                }
              />
              <Route
                path="/size-mappings"
                element={
                  <Navigate to="/color-size-mappings?tab=size" replace />
                }
              />
              <Route path="/analytics/compass" element={<CompassAnalyticsPage />} />
              <Route path="/analytics/competitors" element={<CompetitorAnalysisPage />} />
              <Route path="/style-selections" element={<StyleSelectionsPage />} />
              <Route path="/project-tables" element={<ProjectTablesPage/>}/>
              <Route path="/project-tables/:id" element={<ProjectTablePage/>}/>
              <Route path="/users" element={<AccessPage />} />
              <Route path="/roles" element={<AccessPage roles />} />
              <Route path="/audit-logs" element={<AuditPage />} />
              <Route path="/operations/vip/integration" element={<VipPage />} />
              <Route path="/vip" element={<Navigate to="/operations/vip/integration" replace />} />
              <Route path="/sops" element={<SopPage />} />
              <Route path="/projects" element={<ProjectsPage />} />
              <Route path="/projects/:id" element={<ProjectDetailPage />} />
              <Route
                path="*"
                element={
                  <Navigate
                    to={
                      "/my-workspace"
                    }
                    replace
                  />
                }
              />
            </Routes>
            {!collaborationTable && !personalWorkspace && <footer className="page-footer" title={coreFeatureSummary}>
              XUTI
            </footer>}
          </Layout.Content>
          </PageResourceBoundary>
        </Layout>
      </Layout>
      <WorkspaceCompanion />
      <CompassUpdateGlobalHost userId={String(user.id)} />
    </PersonalAssistantProvider></UserContext.Provider></PageSearchContext.Provider>
  );
}
function Root() {
  useGlobalDropdownOutsideDismiss();
  const location = useLocation();
  const publicCollection = location.pathname === "/collect/products";
  const publicReport = location.pathname.startsWith("/share/compass/");
  const publicCompetitors = location.pathname.startsWith("/share/competitors/");
  const me = useQuery({
    queryKey: ["me"],
    enabled: !publicCollection && !publicReport && !publicCompetitors,
    queryFn: async ({ signal }) => {
      try {
        const r = await api("/auth/me", "GET", undefined, undefined, { signal });
        setCsrf(r.data.csrfToken);
        return r.data;
      } catch (error) {
        if ((error as { status?: number }).status === 401) {
          setCsrf("");
          return null;
        }
        throw error;
      }
    },
    retry: false,
  });
  const renderContent = () => {
  if (publicCollection) return <PublicSelectionCollection />;
  if (publicReport) return <PublicCompassReport />;
  if (publicCompetitors) return <PublicCompetitorAnalysis />;
  if (me.isLoading)
    return (
      <div className="loading">
        <Spin size="large" />
      </div>
    );
  if (me.isError && !me.data)
    return (
      <div className="loading" data-testid="session-loading-error">
        <Alert
          type="warning"
          showIcon
          title="暂时无法加载账号信息"
          description={me.error.message}
          action={<Button loading={me.isFetching} onClick={() => void me.refetch()}>重试加载</Button>}
        />
      </div>
    );
  if (me.data && location.pathname === "/assistant/open-website") return <AssistantWebsiteOpening />;
  if (
    me.data?.roleCodes?.includes("SUPPLIER") &&
    location.pathname !== "/my-workspace" &&
    location.pathname !== "/help"
  )
    return <Navigate to="/my-workspace" replace />;
  if (me.data && location.pathname === "/mobile/style-photos") return <UserContext.Provider value={me.data}><SelectionWorkspace key={new URLSearchParams(location.search).get("tableId") || "default"} tableId={new URLSearchParams(location.search).get("tableId") || undefined} archive={new URLSearchParams(location.search).get("archive")==="1"}><SelectionMobilePhotos /></SelectionWorkspace></UserContext.Provider>;
  return me.data ? (
    <Workspace user={me.data} />
  ) : (
    <Login />
  );
  };
  const publicPage = publicCollection || publicReport || publicCompetitors;
  const accountId = !publicPage && me.data ? String(me.data.id) : null;
  const loginOrUnauthedPage = !publicPage && !me.isLoading && !me.data;
  return <AppearanceProvider key={accountId || "guest"} accountId={accountId}><App><FloatingPanels />{loginOrUnauthedPage && <DesktopUpdateNotice />}{renderContent()}</App></AppearanceProvider>;
}
createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <PageResourceBoundary><Root /></PageResourceBoundary>
      </BrowserRouter>
    </QueryClientProvider>
  </React.StrictMode>,
);
