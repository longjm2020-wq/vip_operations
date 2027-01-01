import {
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  Alert,
  App,
  Button,
  Input,
  Modal,
  Select,
  Space,
  Tag,
  type InputRef,
} from "antd";
import {
  ArrowLeftOutlined,
  ArrowRightOutlined,
  ArrowUpOutlined,
  CloseOutlined,
  DesktopOutlined,
  ExpandOutlined,
  ExportOutlined,
  CompressOutlined,
  GlobalOutlined,
  PauseOutlined,
  PlayCircleOutlined,
  PlusOutlined,
  ReloadOutlined,
  SearchOutlined,
  StopOutlined,
} from "@ant-design/icons";
import {
  browserStatusLabels,
  type BrowserState,
  type BrowserTask,
} from "../../../packages/contracts/src/assistant-browser";
import {
  makeExtensionFrameName,
  type BrowserExtensionInfo,
} from "../../../packages/contracts/src/browser-extension";
import { assistantWebsiteUrl } from "../../../packages/contracts/src/assistant-web-command";
import { api } from "./api";
import {
  EMBEDDED_BROWSER_OPEN_EVENT,
  consumePendingEmbeddedBrowserUrl,
  openAssistantWebsite,
  publishEmbeddedBrowserState,
} from "./assistant-open-website";
import {
  BROWSER_SEARCH_ENGINES,
  controlExtensionFrame,
  getExtensionInstallOption,
  openExtensionBrowserTab,
  resolveBrowserInputUrl,
  subscribeExtensionEvents,
  useBrowserEmbedPreference,
  useBrowserExtension,
  type BrowserSearchEngine,
} from "./browser-extension-client";
import {
  canEmbedChromelessBrowser,
  canEmbedLocalBrowser,
  canOpenLocalBrowser,
  hideEmbeddedBrowser,
  navigateEmbeddedBrowser,
  openLocalBrowser,
  syncEmbeddedBrowser,
} from "./desktop-client";
import "./assistant-browser.css";

export const isActiveBrowserTask = (task: BrowserTask) =>
  ["QUEUED", "RUNNING", "PAUSED", "NEEDS_USER"].includes(task.status);

export function AssistantBrowserTaskCard({
  task,
  refresh,
  inspect,
  compact = false,
  inline = false,
}: {
  task: BrowserTask;
  refresh: () => Promise<unknown>;
  inspect?: () => void;
  compact?: boolean;
  inline?: boolean;
}) {
  const { message } = App.useApp();
  const [pending, setPending] = useState("");
  const [error, setError] = useState("");
  const operation = useRef(false);
  const control = async (action: "pause" | "resume" | "stop") => {
    if (operation.current) return;
    operation.current = true;
    setPending(action);
    setError("");
    try {
      await api(
        `/my-workspace/assistant/browser/tasks/${task.id}/control`,
        "POST",
        { action },
      );
      await refresh();
    } catch (cause) {
      if (inline) void message.error((cause as Error).message);
      else setError((cause as Error).message);
    } finally {
      operation.current = false;
      setPending("");
    }
  };
  if (task.mode === "BROWSE" && isActiveBrowserTask(task))
    return (
      <section
        className="assistant-browser-task assistant-browser-task-compact"
        data-browser-task-id={task.id}
      >
        <strong>{task.title || "浏览网页"}</strong>
        <p>
          {task.navigationState === "STARTING"
            ? "正在打开网页"
            : task.navigationState === "ERROR"
              ? task.stage
              : "可直接浏览或让小序操作"}
        </p>
        {inspect && (
          <Button size="small" onClick={inspect}>
            查看网页
          </Button>
        )}
      </section>
    );
  if (inline)
    return (
      <section
        className="assistant-browser-status"
        aria-label={`浏览器任务：${task.instruction}`}
        data-browser-task-id={task.id}
      >
        <div className="assistant-browser-status-text" role="status">
          <span>{browserStatusLabels[task.status]}</span>
          <span title={task.stage}>{task.stage}</span>
          <small>{task.step} 步</small>
        </div>
        {isActiveBrowserTask(task) && (
          <Space size={4}>
            {task.status === "RUNNING" && (
              <Button
                size="small"
                type="text"
                icon={<PauseOutlined />}
                aria-label="暂停浏览器任务"
                disabled={!!pending}
                loading={pending === "pause"}
                onClick={() => void control("pause")}
              >
                暂停
              </Button>
            )}
            {["PAUSED", "NEEDS_USER"].includes(task.status) && (
              <Button
                size="small"
                type="text"
                icon={<PlayCircleOutlined />}
                aria-label="继续浏览器任务"
                disabled={!!pending}
                loading={pending === "resume"}
                onClick={() => void control("resume")}
              >
                继续
              </Button>
            )}
            <Button
              size="small"
              type="text"
              icon={<StopOutlined />}
              aria-label="停止浏览器任务"
              disabled={!!pending}
              loading={pending === "stop"}
              onClick={() => void control("stop")}
            >
              停止
            </Button>
          </Space>
        )}
        {error && <Alert type="error" showIcon title={error} />}
      </section>
    );
  return (
    <section
      className={`assistant-browser-task${compact ? " assistant-browser-task-compact" : ""}`}
      aria-label={`浏览器任务：${task.instruction}`}
      data-browser-task-id={task.id}
    >
      <div className="assistant-browser-task-heading">
        <Tag
          color={
            task.status === "RUNNING"
              ? "processing"
              : ["PAUSED", "NEEDS_USER"].includes(task.status)
                ? "warning"
                : task.status === "DONE"
                  ? "success"
                  : undefined
          }
        >
          {browserStatusLabels[task.status]}
        </Tag>
        <strong>{task.instruction}</strong>
      </div>
      <p role="status">{task.stage}</p>
      <div className="assistant-browser-task-meta">
        小序独立浏览器 · 已执行 {task.step} 步 ·{" "}
        <time dateTime={task.updatedAt}>
          更新于 {new Date(task.updatedAt).toLocaleTimeString("zh-CN")}
        </time>
      </div>
      {task.title && <p className="assistant-browser-location">{task.title}</p>}
      {task.url && <p className="assistant-browser-location">{task.url}</p>}
      <Space wrap>
        {inspect && (
          <Button size="small" onClick={inspect}>
            {task.status === "DONE"
              ? "查看最终画面"
              : isActiveBrowserTask(task)
                ? "查看画面与接管"
                : "查看任务详情"}
          </Button>
        )}
        {isActiveBrowserTask(task) && (
          <>
            {task.status === "RUNNING" && (
              <Button
                size="small"
                disabled={!!pending}
                loading={pending === "pause"}
                onClick={() => void control("pause")}
              >
                暂停浏览器任务
              </Button>
            )}
            {["PAUSED", "NEEDS_USER"].includes(task.status) && (
              <Button
                size="small"
                type="primary"
                disabled={!!pending}
                loading={pending === "resume"}
                onClick={() => void control("resume")}
              >
                继续浏览器任务
              </Button>
            )}
            <Button
              size="small"
              disabled={!!pending}
              loading={pending === "stop"}
              onClick={() => void control("stop")}
            >
              停止浏览器任务
            </Button>
          </>
        )}
      </Space>
      {error && <Alert type="error" showIcon title={error} />}
    </section>
  );
}

function BrowserTabBar({
  tab,
  actions,
  newAddress,
  newAddressTitle,
  disabled,
}: {
  tab: ReactNode;
  actions: ReactNode;
  newAddress: () => void;
  newAddressTitle: string;
  disabled?: boolean;
}) {
  return (
    <div className="assistant-browser-tabbar">
      {tab}
      <Button
        type="text"
        size="small"
        icon={<PlusOutlined />}
        aria-label="打开新网址"
        title={newAddressTitle}
        disabled={disabled}
        onClick={newAddress}
      />
      <div className="assistant-browser-window-actions">{actions}</div>
    </div>
  );
}

function BrowserHistoryButtons({
  back,
  forward,
  reload,
  refreshLabel = "刷新网页",
  refreshing,
  title,
}: {
  back?: () => void;
  forward?: () => void;
  reload?: () => void;
  refreshLabel?: string;
  refreshing?: boolean;
  title?: string;
}) {
  return (
    <>
      <Button
        type="text"
        size="small"
        icon={<ArrowLeftOutlined />}
        aria-label="后退"
        title={title}
        disabled={!back}
        onClick={back}
      />
      <Button
        type="text"
        size="small"
        icon={<ArrowRightOutlined />}
        aria-label="前进"
        title={title}
        disabled={!forward}
        onClick={forward}
      />
      <Button
        type="text"
        size="small"
        icon={<ReloadOutlined />}
        aria-label={refreshLabel}
        title={title}
        loading={refreshing}
        disabled={!reload}
        onClick={reload}
      />
    </>
  );
}

function LocalBrowserAddress({
  native,
  choose,
  disabled,
  actions,
  embedEnabled = true,
}: {
  native: boolean;
  choose?: () => void;
  disabled: boolean;
  actions: ReactNode;
  embedEnabled?: boolean;
}) {
  const installOption = getExtensionInstallOption();
  const [address, setAddress] = useState("");
  const [searchEngine, setSearchEngine] = useState<BrowserSearchEngine>("google");
  const [extensionModalOpen, setExtensionModalOpen] = useState(false);
  const [opening, setOpening] = useState(false);
  const [opened, setOpened] = useState<"opened" | "requested" | "embedded">();
  const [error, setError] = useState("");
  const [blockedUrl, setBlockedUrl] = useState<string>();
  const addressInput = useRef<InputRef>(null);
  const launchInProgress = useRef(false);
  const resetFeedback = () => {
    setOpened(undefined);
    setError("");
    setBlockedUrl(undefined);
  };
  const clearAddress = () => {
    setAddress("");
    resetFeedback();
  };
  const launch = async (value?: string) => {
    if (launchInProgress.current) return;
    resetFeedback();
    if (!native) {
      const resolved = resolveBrowserInputUrl(value || "", searchEngine);
      const url = resolved?.url || assistantWebsiteUrl(value?.trim() || "");
      if (!url) {
        setError("请输入搜索关键词，或不含账号和密码的 HTTPS 网址");
        return;
      }
      // Open before yielding so Enter/click still counts as a user gesture.
      const result = openAssistantWebsite(url);
      if (result === "blocked") {
        setError("浏览器拦截了新标签页");
        setBlockedUrl(url);
      } else if (result !== "pending") setOpened(result);
      return;
    }
    launchInProgress.current = true;
    setOpening(true);
    try {
      await openLocalBrowser(value);
      setOpened("opened");
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      launchInProgress.current = false;
      setOpening(false);
    }
  };

  let status = native
    ? "网页在单独的桌面窗口显示（更新新版客户端可开启原生内嵌）"
    : "网页在本机浏览器的新标签页显示";
  if (opening) status = "正在打开本地窗口";
  else if (opened === "requested")
    status = "已向客户端发出打开请求，请查看新网页窗口";
  else if (opened === "embedded")
    status = "已在右侧内嵌浏览器打开";
  else if (opened)
    status = native
      ? "已打开本地浏览器窗口"
      : "已在本机浏览器打开新标签页";
  return (
    <section className="assistant-browser-takeover" aria-label="本地浏览器地址">
      <BrowserTabBar
        tab={
          <div className="assistant-browser-tab assistant-browser-tab-active">
            <span className="assistant-browser-local-tab-label">
              <PlusOutlined aria-hidden />
              新标签页
            </span>
            <Button
              type="text"
              size="small"
              icon={<CloseOutlined />}
              aria-label="清空本地地址"
              title="清空本地地址"
              disabled={opening || !(address || opened || error)}
              onClick={clearAddress}
            />
          </div>
        }
        actions={actions}
        disabled={opening}
        newAddressTitle="输入新的本地网址"
        newAddress={() => {
          clearAddress();
          addressInput.current?.focus();
        }}
      />
      <div className="assistant-browser-surface">
        <div className="assistant-browser-local-placeholder assistant-browser-newtab-stage">
          <div className="assistant-browser-codex-newtab">
            <form
              className="assistant-browser-newtab-search"
              onSubmit={(event) => {
                event.preventDefault();
                if (address.trim()) void launch(address);
              }}
            >
              <SearchOutlined className="assistant-browser-search-lead" aria-hidden />
              <Input
                ref={addressInput}
                variant="borderless"
                aria-label="网页地址"
                placeholder="搜索网页或输入 URL"
                value={address}
                maxLength={2048}
                disabled={opening}
                onChange={(event) => {
                  setAddress(event.target.value);
                  resetFeedback();
                }}
              />
              <Select<BrowserSearchEngine>
                aria-label="选择搜索引擎"
                className="assistant-browser-engine-select"
                variant="borderless"
                size="small"
                value={searchEngine}
                onChange={setSearchEngine}
                popupMatchSelectWidth={false}
                options={[
                  { value: "google", label: BROWSER_SEARCH_ENGINES.google.label },
                  { value: "baidu", label: BROWSER_SEARCH_ENGINES.baidu.label },
                ]}
              />
              <Button
                type="text"
                size="small"
                htmlType="submit"
                className={`assistant-browser-newtab-search-btn${address.trim() ? " is-ready" : ""}`}
                icon={<ArrowUpOutlined />}
                aria-label="打开网址"
                disabled={opening || !address.trim()}
              />
            </form>
            {(error || opened) && (
              <div className="assistant-browser-newtab-feedback">
                {error ? (
                  <>
                    <span role="alert">{error}</span>
                    {blockedUrl && (
                      <a href={blockedUrl} target="_blank" rel="noopener noreferrer">
                        在新标签页打开
                      </a>
                    )}
                  </>
                ) : (
                  <span role="status">{status}</span>
                )}
              </div>
            )}
            <div className="assistant-browser-open-section">
              <div className="assistant-browser-open-head">
                <span>打开</span>
              </div>
              <div className="assistant-browser-open-grid">
                {native ? (
                  <>
                    <button
                      type="button"
                      className="assistant-browser-open-tile"
                      disabled={opening}
                      onClick={() => void launch()}
                    >
                      <GlobalOutlined />
                      <span>本地窗口</span>
                    </button>
                    {choose && (
                      <button
                        type="button"
                        className="assistant-browser-open-tile"
                        disabled={disabled || opening}
                        onClick={choose}
                      >
                        <DesktopOutlined />
                        <span>操作网页</span>
                      </button>
                    )}
                  </>
                ) : (
                  <>
                    <button
                      type="button"
                      className="assistant-browser-open-tile"
                      onClick={() => setExtensionModalOpen(true)}
                    >
                      <GlobalOutlined />
                      <span>内嵌助手</span>
                    </button>
                    <a
                      className="assistant-browser-open-tile"
                      href="/downloads/xuti-setup.exe" download
                    >
                      <DesktopOutlined />
                      <span>桌面端</span>
                    </a>
                  </>
                )}
              </div>
            </div>
          </div>
        </div>
        <Modal
          open={extensionModalOpen}
          title="在工作台右侧直接内嵌浏览外部网站"
          footer={null}
          onCancel={() => setExtensionModalOpen(false)}
          width={520}
        >
          <div className="assistant-browser-local-card">
            {!embedEnabled ? (
              <p>
                已在「助理设置 → 对话设置」中关闭框架内嵌，当前改为新标签页打开；如需恢复框架内多标签浏览，请前往设置重新勾选「在工作台右栏内嵌浏览外部网页」。
              </p>
            ) : installOption.isStore ? (
              <p>
                从官方扩展商店一键添加「XUTI 小序浏览器助手」后刷新页面，即可在当前浏览器右侧边栏直接高速内嵌浏览网页，并支持后续网页自动化；也可使用小序桌面端。
              </p>
            ) : (
              <>
                <p>
                  安装 XUTI 浏览器扩展即可在当前 Chrome / Edge 右侧直接高速内嵌浏览网页，并为后续网页自动化提供本地桥接；也可使用小序 Windows 桌面端原生内嵌。
                </p>
                <ol className="assistant-browser-extension-steps">
                  <li>下载并解压扩展压缩包到固定目录</li>
                  <li>打开 chrome://extensions 或 edge://extensions</li>
                  <li>开启右上角「开发者模式」开关</li>
                  <li>点击「加载已解压的扩展程序」选择目录并刷新页面</li>
                </ol>
              </>
            )}
            <div className="assistant-browser-local-card-actions">
              <Button
                type="primary"
                size="small"
                href={installOption.href}
                {...(installOption.isStore
                  ? { target: "_blank", rel: "noopener noreferrer" }
                  : {})}
              >
                {installOption.label}
              </Button>
              <Button size="small" href="/downloads/xuti-setup.exe" download>
                下载小序桌面端
              </Button>
            </div>
            {installOption.isStore && (
              <span className="assistant-browser-ext-footnote">
                如网络不便访问应用商店，也可{" "}
                <a href="/downloads/xuti-browser-extension.zip">
                  下载离线扩展包
                </a>
              </span>
            )}
          </div>
        </Modal>
      </div>
    </section>
  );
}

type ExtensionTab = {
  key: string;
  title: string;
  src?: string;
  url: string;
  draft: string;
};

let extensionTabSeq = 1;
function createExtensionTab(url?: string, title = "新标签页"): ExtensionTab {
  const safeUrl = url ? assistantWebsiteUrl(url) : undefined;
  return {
    key: `ext-${extensionTabSeq++}`,
    title: safeUrl ? title : "新标签页",
    src: safeUrl,
    url: safeUrl || "",
    draft: safeUrl || "",
  };
}

function ExtensionEmbeddedBrowser({
  extensionInfo,
  actions,
}: {
  extensionInfo: BrowserExtensionInfo;
  actions: ReactNode;
}) {
  const [tabs, setTabs] = useState<ExtensionTab[]>(() => {
    const initialUrl = consumePendingEmbeddedBrowserUrl();
    if (initialUrl) {
      return [createExtensionTab(initialUrl, new URL(initialUrl).hostname)];
    }
    return [createExtensionTab()];
  });
  const [activeKey, setActiveKey] = useState<string>(() => "");
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState("");
  const [searchEngine, setSearchEngine] =
    useState<BrowserSearchEngine>("google");
  const [searchQuery, setSearchQuery] = useState("");
  const addressInput = useRef<InputRef>(null);
  const newTabSearchInput = useRef<InputRef>(null);

  const resolvedActiveKey =
    tabs.find((t) => t.key === activeKey)?.key ?? tabs[0].key;
  const activeTab = tabs.find((t) => t.key === resolvedActiveKey) ?? tabs[0];

  // 监听左侧小序对话发来的「打开网页」事件：面板已展开时直接导航或新建标签页，无需弹窗
  useEffect(() => {
    const onOpenEmbeddedUrl = (event: Event) => {
      const rawUrl = (event as CustomEvent<{ url?: string }>).detail?.url;
      const safeUrl = rawUrl ? assistantWebsiteUrl(rawUrl) : undefined;
      if (!safeUrl) return;
      consumePendingEmbeddedBrowserUrl();
      setError("");
      const hostname = new URL(safeUrl).hostname;
      setTabs((prev) => {
        const current =
          prev.find((tab) => tab.key === resolvedActiveKey) ?? prev[0];
        if (current && (!current.src || current.url === safeUrl)) {
          return prev.map((tab) =>
            tab.key === current.key
              ? {
                  ...tab,
                  src: safeUrl,
                  url: safeUrl,
                  draft: safeUrl,
                  title: tab.url === safeUrl ? tab.title : hostname,
                }
              : tab,
          );
        }
        if (prev.length >= 8 && current) {
          return prev.map((tab) =>
            tab.key === current.key
              ? {
                  ...tab,
                  src: safeUrl,
                  url: safeUrl,
                  draft: safeUrl,
                  title: hostname,
                }
              : tab,
          );
        }
        const created = createExtensionTab(safeUrl, hostname);
        setActiveKey(created.key);
        return [...prev, created];
      });
    };
    window.addEventListener(EMBEDDED_BROWSER_OPEN_EVENT, onOpenEmbeddedUrl);
    return () =>
      window.removeEventListener(EMBEDDED_BROWSER_OPEN_EVENT, onOpenEmbeddedUrl);
  }, [resolvedActiveKey]);

  // 实时同步当前激活标签页状态（frameKey / URL / 真实标题）给左侧小序对话与自动化控制
  useEffect(() => {
    publishEmbeddedBrowserState({
      source: "extension",
      open: true,
      frameKey: activeTab.key,
      url: activeTab.url || activeTab.src || "",
      title: activeTab.title || "",
      updatedAt: Date.now(),
    });
  }, [activeTab.key, activeTab.src, activeTab.title, activeTab.url]);

  useEffect(() => {
    return () => publishEmbeddedBrowserState(undefined);
  }, []);

  useEffect(() => {
    return subscribeExtensionEvents({
      onFrameState: (state) => {
        setTabs((prev) =>
          prev.map((tab) => {
            if (tab.key !== state.frameKey) return tab;
            const nextUrl = state.url || tab.url;
            const nextTitle = state.title || tab.title;
            return {
              ...tab,
              url: nextUrl,
              title: nextTitle,
              draft:
                editing && tab.key === resolvedActiveKey ? tab.draft : nextUrl,
            };
          }),
        );
      },
      onOpenTab: ({ url }) => {
        setTabs((prev) => {
          if (prev.length >= 8) {
            return prev.map((tab) =>
              tab.key === resolvedActiveKey
                ? {
                    ...tab,
                    src: url,
                    url,
                    draft: url,
                    title: new URL(url).hostname,
                  }
                : tab,
            );
          }
          const created = createExtensionTab(url, new URL(url).hostname);
          setActiveKey(created.key);
          return [...prev, created];
        });
      },
    });
  }, [editing, resolvedActiveKey]);

  const navigateCurrent = (rawInput: string) => {
    setError("");
    const resolved = resolveBrowserInputUrl(rawInput, searchEngine);
    if (!resolved) {
      setError("请输入搜索关键词，或不含账号和密码的 HTTPS 网址");
      return;
    }
    setTabs((prev) =>
      prev.map((tab) =>
        tab.key === activeTab.key
          ? {
              ...tab,
              src: resolved.url,
              url: resolved.url,
              draft: resolved.url,
              title: resolved.title,
            }
          : tab,
      ),
    );
    setSearchQuery("");
    addressInput.current?.blur();
    newTabSearchInput.current?.blur();
  };

  const addNewTab = (url?: string) => {
    setError("");
    if (tabs.length >= 8) {
      if (url) navigateCurrent(url);
      else {
        addressInput.current?.focus();
      }
      return;
    }
    const created = createExtensionTab(
      url,
      url ? new URL(assistantWebsiteUrl(url) || url).hostname : "新标签页",
    );
    setTabs((prev) => [...prev, created]);
    setActiveKey(created.key);
    if (!url) {
      setSearchQuery("");
      window.setTimeout(() => newTabSearchInput.current?.focus(), 0);
    }
  };

  const closeTab = (targetKey: string) => {
    setTabs((prev) => {
      if (prev.length === 1) {
        const fresh = createExtensionTab();
        setActiveKey(fresh.key);
        return [fresh];
      }
      const index = prev.findIndex((t) => t.key === targetKey);
      const next = prev.filter((t) => t.key !== targetKey);
      if (targetKey === resolvedActiveKey) {
        const fallback = next[Math.max(0, index - 1)] || next[0];
        if (fallback) setActiveKey(fallback.key);
      }
      return next;
    });
  };

  const control = (command: "back" | "forward" | "reload") => {
    if (!activeTab.src) return;
    void controlExtensionFrame(activeTab.key, command).catch((cause) =>
      setError((cause as Error).message),
    );
  };

  return (
    <section
      className="assistant-browser-takeover"
      aria-label="扩展内嵌本地浏览器"
      data-extension-version={extensionInfo.version}
    >
      <div className="assistant-browser-tabbar assistant-browser-ext-tabbar">
        <div className="assistant-browser-ext-tabs" role="tablist">
          {tabs.map((tab) => {
            const active = tab.key === activeTab.key;
            return (
              <div
                key={tab.key}
                role="tab"
                aria-selected={active}
                className={`assistant-browser-tab${active ? " assistant-browser-tab-active" : ""}`}
              >
                <Button
                  type="text"
                  size="small"
                  icon={<GlobalOutlined />}
                  className="assistant-browser-tab-label"
                  title={tab.title}
                  onClick={() => {
                    setActiveKey(tab.key);
                    setError("");
                  }}
                >
                  {tab.title}
                </Button>
                <Button
                  type="text"
                  size="small"
                  icon={<CloseOutlined />}
                  aria-label={`关闭 ${tab.title}`}
                  onClick={() => closeTab(tab.key)}
                />
              </div>
            );
          })}
          <Button
            type="text"
            size="small"
            icon={<PlusOutlined />}
            aria-label="打开新标签页"
            title="打开新标签页"
            onClick={() => addNewTab()}
          />
        </div>
        <div className="assistant-browser-window-actions">{actions}</div>
      </div>

      <div className="assistant-browser-surface">
        {activeTab.src && (
          <form
            className="assistant-browser-navigation"
            onSubmit={(event) => {
              event.preventDefault();
              if (activeTab.draft.trim()) navigateCurrent(activeTab.draft);
            }}
          >
            <BrowserHistoryButtons
              back={activeTab.src ? () => control("back") : undefined}
              forward={activeTab.src ? () => control("forward") : undefined}
              reload={activeTab.src ? () => control("reload") : undefined}
            />
            <div className="assistant-browser-address">
              <GlobalOutlined aria-hidden />
              <Input
                ref={addressInput}
                variant="borderless"
                aria-label="网页地址"
                placeholder="搜索或输入 HTTPS 网址，按回车在工作台内嵌打开"
                value={activeTab.draft}
                maxLength={2048}
                onFocus={() => setEditing(true)}
                onBlur={() => setEditing(false)}
                onChange={(event) => {
                  const value = event.target.value;
                  setError("");
                  setTabs((prev) =>
                    prev.map((tab) =>
                      tab.key === activeTab.key
                        ? { ...tab, draft: value }
                        : tab,
                    ),
                  );
                }}
              />
              <Button
                type="text"
                size="small"
                htmlType="submit"
                icon={<ArrowUpOutlined />}
                aria-label="在框架内打开"
                disabled={!activeTab.draft.trim()}
              />
            </div>
            <Button
              type="text"
              size="small"
              icon={<ExportOutlined />}
              aria-label="在新标签页打开当前网页"
              title="在新标签页打开（用于极少数不支持内嵌的登录页）"
              onClick={() =>
                void openExtensionBrowserTab(activeTab.url || activeTab.src!)
              }
            />
          </form>
        )}

        {error && (
          <div className="assistant-browser-local">
            <span role="alert">{error}</span>
          </div>
        )}

        <div className="assistant-browser-ext-viewport">
          {tabs.map((tab) =>
            tab.src ? (
              <iframe
                key={tab.key}
                name={makeExtensionFrameName(tab.key)}
                src={tab.src}
                title={tab.title}
                className={`assistant-browser-ext-frame${tab.key === activeTab.key ? "" : " assistant-browser-ext-frame-hidden"}`}
                referrerPolicy="no-referrer-when-downgrade"
                allow="clipboard-read; clipboard-write"
              />
            ) : null,
          )}
          {!activeTab.src && (
            <div className="assistant-browser-local-placeholder assistant-browser-newtab-stage">
              <div className="assistant-browser-codex-newtab">
                <form
                  className="assistant-browser-newtab-search"
                  onSubmit={(event) => {
                    event.preventDefault();
                    if (searchQuery.trim()) navigateCurrent(searchQuery);
                  }}
                >
                  <SearchOutlined
                    className="assistant-browser-search-lead"
                    aria-hidden
                  />
                  <Input
                    ref={newTabSearchInput}
                    variant="borderless"
                    aria-label="搜索网页或输入网址"
                    placeholder="搜索网页或输入 URL"
                    value={searchQuery}
                    maxLength={2048}
                    onChange={(event) => {
                      setSearchQuery(event.target.value);
                      if (error) setError("");
                    }}
                  />
                  <Select<BrowserSearchEngine>
                    aria-label="选择搜索引擎"
                    className="assistant-browser-engine-select"
                    variant="borderless"
                    size="small"
                    value={searchEngine}
                    onChange={setSearchEngine}
                    popupMatchSelectWidth={false}
                    options={[
                      {
                        value: "google",
                        label: BROWSER_SEARCH_ENGINES.google.label,
                      },
                      {
                        value: "baidu",
                        label: BROWSER_SEARCH_ENGINES.baidu.label,
                      },
                    ]}
                  />
                  <Button
                    type="text"
                    size="small"
                    htmlType="submit"
                    className={`assistant-browser-newtab-search-btn${searchQuery.trim() ? " is-ready" : ""}`}
                    icon={<ArrowUpOutlined />}
                    aria-label="开始搜索"
                    disabled={!searchQuery.trim()}
                  />
                </form>
                <div className="assistant-browser-open-section">
                  <div className="assistant-browser-open-head">
                    <span>打开</span>
                  </div>
                  <div className="assistant-browser-open-grid">
                    <button
                      type="button"
                      className="assistant-browser-open-tile"
                      onClick={() => navigateCurrent("https://www.baidu.com")}
                    >
                      <GlobalOutlined />
                      <span>百度搜索</span>
                    </button>
                    <button
                      type="button"
                      className="assistant-browser-open-tile"
                      onClick={() => navigateCurrent("https://www.google.com")}
                    >
                      <SearchOutlined />
                      <span>Google</span>
                    </button>
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}

/**
 * 小序桌面端原生内嵌浏览器（与网页端扩展内嵌视觉 100% 统一）：
 * - 空白新标签页完全由前端透明磨砂层渲染，直接透出工作台星空/神经织网背景；
 * - 打开外部 HTTPS 网页后，由桌面端原生 60fps WebView2 精准承载内容视口（v1.15.12+ 启用无框多标签纯视口模式，保持统一磨砂顶栏与地址栏）。
 */
function DesktopEmbeddedBrowser({ actions }: { actions: ReactNode }) {
  const chromeless = canEmbedChromelessBrowser();
  const [tabs, setTabs] = useState<ExtensionTab[]>(() => {
    const initialUrl = consumePendingEmbeddedBrowserUrl();
    if (initialUrl) {
      return [createExtensionTab(initialUrl, new URL(initialUrl).hostname)];
    }
    return [createExtensionTab()];
  });
  const [activeKey, setActiveKey] = useState<string>(() => "");
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState("");
  const [searchEngine, setSearchEngine] =
    useState<BrowserSearchEngine>("google");
  const [searchQuery, setSearchQuery] = useState("");
  const addressInput = useRef<InputRef>(null);
  const newTabSearchInput = useRef<InputRef>(null);
  const takeoverRef = useRef<HTMLElement>(null);
  const viewportRef = useRef<HTMLDivElement>(null);
  const syncedUrlByTabRef = useRef<Map<string, string>>(new Map());

  const resolvedActiveKey =
    tabs.find((t) => t.key === activeKey)?.key ?? tabs[0].key;
  const activeTab = tabs.find((t) => t.key === resolvedActiveKey) ?? tabs[0];

  // 监听左侧小序对话发来的「打开网页」事件：面板已展开时直接导航或新建标签页
  useEffect(() => {
    const onOpenEmbeddedUrl = (event: Event) => {
      const rawUrl = (event as CustomEvent<{ url?: string }>).detail?.url;
      const safeUrl = rawUrl ? assistantWebsiteUrl(rawUrl) : undefined;
      if (!safeUrl) return;
      consumePendingEmbeddedBrowserUrl();
      setError("");
      const hostname = new URL(safeUrl).hostname;
      setTabs((prev) => {
        const current =
          prev.find((tab) => tab.key === resolvedActiveKey) ?? prev[0];
        if (current && (!current.src || current.url === safeUrl)) {
          return prev.map((tab) =>
            tab.key === current.key
              ? {
                  ...tab,
                  src: safeUrl,
                  url: safeUrl,
                  draft: safeUrl,
                  title: tab.url === safeUrl ? tab.title : hostname,
                }
              : tab,
          );
        }
        if (prev.length >= 8 && current) {
          return prev.map((tab) =>
            tab.key === current.key
              ? {
                  ...tab,
                  src: safeUrl,
                  url: safeUrl,
                  draft: safeUrl,
                  title: hostname,
                }
              : tab,
          );
        }
        const created = createExtensionTab(safeUrl, hostname);
        setActiveKey(created.key);
        return [...prev, created];
      });
    };
    window.addEventListener(EMBEDDED_BROWSER_OPEN_EVENT, onOpenEmbeddedUrl);
    return () =>
      window.removeEventListener(EMBEDDED_BROWSER_OPEN_EVENT, onOpenEmbeddedUrl);
  }, [resolvedActiveKey]);

  // 监听桌面端回传的真实网页标题、地址与新窗口请求，实时同步到磨砂顶栏
  useEffect(() => {
    const onDesktopState = (event: Event) => {
      const detail = (
        event as CustomEvent<{
          source?: string;
          tabKey?: string;
          url?: string;
          title?: string;
        }>
      ).detail;
      if (!detail || detail.source !== "desktop") return;
      const targetKey = detail.tabKey || resolvedActiveKey;
      const nextUrl = detail.url?.trim() || "";
      const nextTitle = detail.title?.trim() || "";
      if (!nextUrl) return;
      syncedUrlByTabRef.current.set(targetKey, nextUrl);
      setTabs((prev) =>
        prev.map((tab) => {
          if (tab.key !== targetKey) return tab;
          return {
            ...tab,
            url: nextUrl,
            title: nextTitle || tab.title,
            draft:
              editing && tab.key === resolvedActiveKey ? tab.draft : nextUrl,
          };
        }),
      );
    };
    const onDesktopNewTab = (event: Event) => {
      const rawUrl = (event as CustomEvent<{ url?: string }>).detail?.url;
      const safeUrl = rawUrl ? assistantWebsiteUrl(rawUrl) : undefined;
      if (!safeUrl) return;
      const hostname = new URL(safeUrl).hostname;
      setTabs((prev) => {
        if (prev.length >= 8) {
          return prev.map((tab) =>
            tab.key === resolvedActiveKey
              ? { ...tab, src: safeUrl, url: safeUrl, draft: safeUrl, title: hostname }
              : tab,
          );
        }
        const created = createExtensionTab(safeUrl, hostname);
        setActiveKey(created.key);
        return [...prev, created];
      });
    };
    window.addEventListener("xuti-embedded-browser-state", onDesktopState);
    window.addEventListener("xuti-embedded-new-tab", onDesktopNewTab);
    return () => {
      window.removeEventListener("xuti-embedded-browser-state", onDesktopState);
      window.removeEventListener("xuti-embedded-new-tab", onDesktopNewTab);
    };
  }, [editing, resolvedActiveKey]);

  // 空白新标签页隐藏原生 WebView2 以透出星空背景；已打开网页时精确同步视口矩形与目标 URL
  useEffect(() => {
    if (!activeTab.src) {
      void hideEmbeddedBrowser().catch(() => {});
      return;
    }
    const targetElement = chromeless ? viewportRef.current : takeoverRef.current;
    if (!targetElement) return;
    let rafId = 0;
    const publish = () => {
      const rect = targetElement.getBoundingClientRect();
      const dpr = typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1;
      if (rect.width < 100 || rect.height < 100) return;
      const needsNavigate =
        syncedUrlByTabRef.current.get(activeTab.key) !== activeTab.src;
      if (needsNavigate) {
        syncedUrlByTabRef.current.set(activeTab.key, activeTab.src!);
      }
      void syncEmbeddedBrowser({
        visible: true,
        x: rect.left * dpr,
        y: rect.top * dpr,
        width: rect.width * dpr,
        height: rect.height * dpr,
        ...(chromeless ? { chromeless: true, tabKey: activeTab.key } : {}),
        ...(needsNavigate ? { url: activeTab.src } : {}),
      }).catch(() => {});
    };
    const schedule = () => {
      cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(publish);
    };
    schedule();
    const observer = new ResizeObserver(schedule);
    observer.observe(targetElement);
    window.addEventListener("resize", schedule);
    window.addEventListener("scroll", schedule, true);
    return () => {
      cancelAnimationFrame(rafId);
      observer.disconnect();
      window.removeEventListener("resize", schedule);
      window.removeEventListener("scroll", schedule, true);
    };
  }, [activeTab.key, activeTab.src, chromeless]);

  // 面板卸载或收起时彻底隐藏原生 WebView2
  useEffect(() => {
    return () => {
      void hideEmbeddedBrowser().catch(() => {});
    };
  }, []);

  const navigateCurrent = (rawInput: string) => {
    setError("");
    const resolved = resolveBrowserInputUrl(rawInput, searchEngine);
    if (!resolved) {
      setError("请输入搜索关键词，或不含账号和密码的 HTTPS 网址");
      return;
    }
    syncedUrlByTabRef.current.delete(activeTab.key);
    setTabs((prev) =>
      prev.map((tab) =>
        tab.key === activeTab.key
          ? {
              ...tab,
              src: resolved.url,
              url: resolved.url,
              draft: resolved.url,
              title: resolved.title,
            }
          : tab,
      ),
    );
    setSearchQuery("");
    addressInput.current?.blur();
    newTabSearchInput.current?.blur();
  };

  const addNewTab = (url?: string) => {
    setError("");
    if (tabs.length >= 8) {
      if (url) navigateCurrent(url);
      else addressInput.current?.focus();
      return;
    }
    const created = createExtensionTab(
      url,
      url ? new URL(assistantWebsiteUrl(url) || url).hostname : "新标签页",
    );
    setTabs((prev) => [...prev, created]);
    setActiveKey(created.key);
    if (!url) {
      setSearchQuery("");
      window.setTimeout(() => newTabSearchInput.current?.focus(), 0);
    }
  };

  const closeTab = (targetKey: string) => {
    const closing = tabs.find((t) => t.key === targetKey);
    syncedUrlByTabRef.current.delete(targetKey);
    if (chromeless && closing?.src) {
      void navigateEmbeddedBrowser({
        command: "close-tab",
        tabKey: targetKey,
      }).catch(() => {});
    }
    setTabs((prev) => {
      if (prev.length === 1) {
        const fresh = createExtensionTab();
        setActiveKey(fresh.key);
        return [fresh];
      }
      const index = prev.findIndex((t) => t.key === targetKey);
      const next = prev.filter((t) => t.key !== targetKey);
      if (targetKey === resolvedActiveKey) {
        const fallback = next[Math.max(0, index - 1)] || next[0];
        if (fallback) setActiveKey(fallback.key);
      }
      return next;
    });
  };

  const control = (command: "back" | "forward" | "reload" | "popout") => {
    if (!activeTab.src) return;
    void navigateEmbeddedBrowser({
      command,
      ...(chromeless ? { tabKey: activeTab.key } : {}),
    }).catch((cause) => setError((cause as Error).message));
  };

  return (
    <section
      ref={takeoverRef}
      className="assistant-browser-takeover"
      aria-label="本地原生内嵌浏览器"
    >
      <div className="assistant-browser-tabbar assistant-browser-ext-tabbar">
        <div className="assistant-browser-ext-tabs" role="tablist">
          {tabs.map((tab) => {
            const active = tab.key === activeTab.key;
            return (
              <div
                key={tab.key}
                role="tab"
                aria-selected={active}
                className={`assistant-browser-tab${active ? " assistant-browser-tab-active" : ""}`}
              >
                <Button
                  type="text"
                  size="small"
                  icon={<GlobalOutlined />}
                  className="assistant-browser-tab-label"
                  title={tab.title}
                  onClick={() => {
                    setActiveKey(tab.key);
                    setError("");
                  }}
                >
                  {tab.title}
                </Button>
                <Button
                  type="text"
                  size="small"
                  icon={<CloseOutlined />}
                  aria-label={`关闭 ${tab.title}`}
                  onClick={() => closeTab(tab.key)}
                />
              </div>
            );
          })}
          <Button
            type="text"
            size="small"
            icon={<PlusOutlined />}
            aria-label="打开新标签页"
            title="打开新标签页"
            onClick={() => addNewTab()}
          />
        </div>
        <div className="assistant-browser-window-actions">{actions}</div>
      </div>

      <div className="assistant-browser-surface">
        {activeTab.src && (
          <form
            className="assistant-browser-navigation"
            onSubmit={(event) => {
              event.preventDefault();
              if (activeTab.draft.trim()) navigateCurrent(activeTab.draft);
            }}
          >
            <BrowserHistoryButtons
              back={() => control("back")}
              forward={() => control("forward")}
              reload={() => control("reload")}
            />
            <div className="assistant-browser-address">
              <GlobalOutlined aria-hidden />
              <Input
                ref={addressInput}
                variant="borderless"
                aria-label="网页地址"
                placeholder="搜索或输入 HTTPS 网址，按回车在工作台内嵌打开"
                value={activeTab.draft}
                maxLength={2048}
                onFocus={() => setEditing(true)}
                onBlur={() => setEditing(false)}
                onChange={(event) => {
                  const value = event.target.value;
                  setError("");
                  setTabs((prev) =>
                    prev.map((tab) =>
                      tab.key === activeTab.key
                        ? { ...tab, draft: value }
                        : tab,
                    ),
                  );
                }}
              />
              <Button
                type="text"
                size="small"
                htmlType="submit"
                icon={<ArrowUpOutlined />}
                aria-label="在框架内打开"
                disabled={!activeTab.draft.trim()}
              />
            </div>
            <Button
              type="text"
              size="small"
              icon={<ExportOutlined />}
              aria-label="弹出独立窗口"
              title="在独立桌面浏览器窗口打开"
              onClick={() => control("popout")}
            />
          </form>
        )}

        {error && (
          <div className="assistant-browser-local">
            <span role="alert">{error}</span>
          </div>
        )}

        <div
          ref={viewportRef}
          className="assistant-browser-ext-viewport"
          aria-label={activeTab.src ? "原生内嵌浏览器视口" : undefined}
        >
          {!activeTab.src && (
            <div className="assistant-browser-local-placeholder assistant-browser-newtab-stage">
              <div className="assistant-browser-codex-newtab">
                <form
                  className="assistant-browser-newtab-search"
                  onSubmit={(event) => {
                    event.preventDefault();
                    if (searchQuery.trim()) navigateCurrent(searchQuery);
                  }}
                >
                  <SearchOutlined
                    className="assistant-browser-search-lead"
                    aria-hidden
                  />
                  <Input
                    ref={newTabSearchInput}
                    variant="borderless"
                    aria-label="搜索网页或输入网址"
                    placeholder="搜索网页或输入 URL"
                    value={searchQuery}
                    maxLength={2048}
                    onChange={(event) => {
                      setSearchQuery(event.target.value);
                      if (error) setError("");
                    }}
                  />
                  <Select<BrowserSearchEngine>
                    aria-label="选择搜索引擎"
                    className="assistant-browser-engine-select"
                    variant="borderless"
                    size="small"
                    value={searchEngine}
                    onChange={setSearchEngine}
                    popupMatchSelectWidth={false}
                    options={[
                      {
                        value: "google",
                        label: BROWSER_SEARCH_ENGINES.google.label,
                      },
                      {
                        value: "baidu",
                        label: BROWSER_SEARCH_ENGINES.baidu.label,
                      },
                    ]}
                  />
                  <Button
                    type="text"
                    size="small"
                    htmlType="submit"
                    className={`assistant-browser-newtab-search-btn${searchQuery.trim() ? " is-ready" : ""}`}
                    icon={<ArrowUpOutlined />}
                    aria-label="开始搜索"
                    disabled={!searchQuery.trim()}
                  />
                </form>
                <div className="assistant-browser-open-section">
                  <div className="assistant-browser-open-head">
                    <span>打开</span>
                  </div>
                  <div className="assistant-browser-open-grid">
                    <button
                      type="button"
                      className="assistant-browser-open-tile"
                      onClick={() => navigateCurrent("https://www.baidu.com")}
                    >
                      <GlobalOutlined />
                      <span>百度搜索</span>
                    </button>
                    <button
                      type="button"
                      className="assistant-browser-open-tile"
                      onClick={() => navigateCurrent("https://www.google.com")}
                    >
                      <SearchOutlined />
                      <span>Google</span>
                    </button>
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}


/** 纯直角外括号全屏图标（无对角斜线，避免与关闭 × 混淆）。 */
function BrowserFullscreenIcon() {
  return (
    <svg
      viewBox="0 0 16 16"
      width="14"
      height="14"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M5.5 2.5H3.2A.7.7 0 0 0 2.5 3.2v2.3M10.5 2.5h2.3a.7.7 0 0 1 .7.7v2.3M13.5 10.5v2.3a.7.7 0 0 1-.7.7h-2.3M5.5 13.5H3.2a.7.7 0 0 1-.7-.7v-2.3" />
    </svg>
  );
}

/** 纯直角内折退出全屏图标（与关闭 × 明显区分）。 */
function BrowserFullscreenExitIcon() {
  return (
    <svg
      viewBox="0 0 16 16"
      width="14"
      height="14"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M2.5 5.5h2.3a.7.7 0 0 0 .7-.7V2.5M13.5 5.5h-2.3a.7.7 0 0 1-.7-.7V2.5M10.5 13.5v-2.3a.7.7 0 0 1 .7-.7h2.3M5.5 13.5v-2.3a.7.7 0 0 0-.7-.7H2.5" />
    </svg>
  );
}

export function AssistantBrowserPanel({
  open,
  owner,
  disabled,
  returnToChat,
  expanded,
  toggleExpanded,
  onSubmitting,
  chooseLocal,
  embedded = false,
}: {
  open: boolean;
  owner: string;
  data?: BrowserState;
  error?: string;
  refresh: () => Promise<unknown>;
  choose: () => void;
  chooseLocal?: () => void;
  disabled: boolean;
  selection: { id?: string; cloud?: true };
  selectTask: (id?: string) => void;
  returnToChat: () => void;
  expanded: boolean;
  toggleExpanded: () => void;
  onStarted: (task: BrowserTask) => void;
  onSubmitting: (value: boolean) => void;
  embedded?: boolean;
}) {
  const panelRef = useRef<HTMLDivElement>(null);
  const [fullscreen, setFullscreen] = useState(false);
  const [pageFullscreen, setPageFullscreen] = useState(false);
  const nativeLocal = canOpenLocalBrowser();
  const [browserEmbedEnabled] = useBrowserEmbedPreference(owner);
  const extension = useBrowserExtension(!nativeLocal && open && browserEmbedEnabled);
  const mounted = useRef(true);
  const embeddedActionRef = useRef<{
    toggleFullscreen: () => Promise<void>;
    close: () => void;
  }>({
    toggleFullscreen: async () => {},
    close: () => {},
  });
  useEffect(() => {
    const changed = () =>
      setFullscreen(document.fullscreenElement === panelRef.current);
    document.addEventListener("fullscreenchange", changed);
    return () => document.removeEventListener("fullscreenchange", changed);
  }, []);
  useEffect(() => {
    if (!pageFullscreen && !fullscreen) return;
    const escape = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        setPageFullscreen(false);
        if (document.fullscreenElement === panelRef.current)
          void document.exitFullscreen();
      }
    };
    window.addEventListener("keydown", escape, true);
    return () => window.removeEventListener("keydown", escape, true);
  }, [pageFullscreen, fullscreen]);
  const leaveFullscreen = async () => {
    setPageFullscreen(false);
    if (document.fullscreenElement === panelRef.current)
      await document.exitFullscreen();
  };
  const toggleFullscreen = async () => {
    if (fullscreen || pageFullscreen) {
      await leaveFullscreen();
      return;
    }
    try {
      if (!panelRef.current?.requestFullscreen) throw new Error("unsupported");
      await panelRef.current.requestFullscreen();
    } catch {
      if (mounted.current) setPageFullscreen(true);
    }
  };
  embeddedActionRef.current = {
    toggleFullscreen,
    close: () => {
      void leaveFullscreen().finally(returnToChat);
    },
  };
  useEffect(() => {
    const onEmbeddedAction = (event: Event) => {
      const detail = (event as CustomEvent<string>).detail;
      if (detail === "toggle-fullscreen") {
        void embeddedActionRef.current.toggleFullscreen();
      } else if (detail === "close") {
        embeddedActionRef.current.close();
      }
    };
    window.addEventListener("xuti-embedded-action", onEmbeddedAction);
    return () =>
      window.removeEventListener("xuti-embedded-action", onEmbeddedAction);
  }, []);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      onSubmitting(false);
    };
  }, [onSubmitting]);
  const closePanel = (
    <Button
      type="text"
      size="small"
      className="stage-close-btn"
      icon={<CloseOutlined />}
      aria-label={embedded ? "关闭浏览器面板" : "返回对话"}
      title="收起浏览器侧边栏"
      onClick={() => {
        void leaveFullscreen().finally(returnToChat);
      }}
    />
  );
  const full = fullscreen || pageFullscreen;
  const windowActions = (
    <>
      {!embedded && !full && (
        <Button
          type="text"
          size="small"
          icon={expanded ? <CompressOutlined /> : <ExpandOutlined />}
          aria-label={expanded ? "恢复分栏" : "展开浏览器"}
          title={expanded ? "恢复分栏" : "展开浏览器"}
          onClick={toggleExpanded}
        />
      )}
      <Button
        type="text"
        size="small"
        icon={full ? <BrowserFullscreenExitIcon /> : <BrowserFullscreenIcon />}
        aria-label={full ? "退出全屏" : "全屏查看"}
        title={full ? "退出全屏（Esc）" : "全屏查看本地浏览器"}
        onClick={() => void toggleFullscreen()}
      />
      {closePanel}
    </>
  );
  return (
    <div
      ref={panelRef}
      className={`assistant-browser-panel${pageFullscreen ? " assistant-browser-page-fullscreen" : ""}`}
      data-browser-fullscreen={full}
    >
      <div className="assistant-browser-content">
        {open &&
          (canEmbedLocalBrowser() ? (
            <DesktopEmbeddedBrowser actions={windowActions} />
          ) : !nativeLocal &&
            browserEmbedEnabled &&
            extension.ready &&
            extension.info ? (
            <ExtensionEmbeddedBrowser
              extensionInfo={extension.info}
              actions={windowActions}
            />
          ) : (
            <LocalBrowserAddress
              native={nativeLocal}
              choose={chooseLocal}
              disabled={disabled}
              actions={windowActions}
              embedEnabled={browserEmbedEnabled}
            />
          ))}
      </div>
    </div>
  );
}
