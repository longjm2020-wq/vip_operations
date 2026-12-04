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
  CompressOutlined,
  DoubleRightOutlined,
  FullscreenOutlined,
  FullscreenExitOutlined,
  PauseOutlined,
  PlayCircleOutlined,
  PlusOutlined,
  ReloadOutlined,
  StopOutlined,
} from "@ant-design/icons";
import {
  browserStatusLabels,
  type BrowserState,
  type BrowserTask,
} from "../../../packages/contracts/src/assistant-browser";
import { assistantWebsiteUrl } from "../../../packages/contracts/src/assistant-web-command";
import { api } from "./api";
import { openAssistantWebsite } from "./assistant-open-website";
import {
  canEmbedLocalBrowser,
  canOpenLocalBrowser,
  hideEmbeddedBrowser,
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
}: {
  native: boolean;
  choose?: () => void;
  disabled: boolean;
  actions: ReactNode;
}) {
  const embeddedNative = canEmbedLocalBrowser();
  const [address, setAddress] = useState("");
  const [opening, setOpening] = useState(false);
  const [opened, setOpened] = useState<"opened" | "requested">();
  const [error, setError] = useState("");
  const [blockedUrl, setBlockedUrl] = useState<string>();
  const addressInput = useRef<InputRef>(null);
  const hostRef = useRef<HTMLDivElement>(null);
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
  useEffect(() => {
    if (!embeddedNative) return;
    const element = hostRef.current;
    if (!element) return;
    let rafId = 0;
    const publish = () => {
      const rect = element.getBoundingClientRect();
      const dpr = typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1;
      if (rect.width >= 100 && rect.height >= 100) {
        void syncEmbeddedBrowser({
          visible: true,
          x: rect.left * dpr,
          y: rect.top * dpr,
          width: rect.width * dpr,
          height: rect.height * dpr,
        }).catch(() => {});
      }
    };
    const schedule = () => {
      cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(publish);
    };
    schedule();
    const observer = new ResizeObserver(schedule);
    observer.observe(element);
    window.addEventListener("resize", schedule);
    window.addEventListener("scroll", schedule, true);
    return () => {
      cancelAnimationFrame(rafId);
      observer.disconnect();
      window.removeEventListener("resize", schedule);
      window.removeEventListener("scroll", schedule, true);
      void hideEmbeddedBrowser().catch(() => {});
    };
  }, [embeddedNative]);
  const launch = async (value?: string) => {
    if (launchInProgress.current) return;
    resetFeedback();
    if (!native) {
      const url = assistantWebsiteUrl(value?.trim() || "");
      if (!url) {
        setError("请输入不含账号和密码的 HTTPS 网址");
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

  // 小序桌面端下直接使用原生 WebView2 自带标签栏、地址栏与弹出窗口，顶部仅保留极简窗口控制栏。
  if (embeddedNative) {
    return (
      <section className="assistant-browser-takeover" aria-label="本地原生内嵌浏览器">
        <div className="assistant-browser-embedded-bar">
          <div className="assistant-browser-embedded-title">
            <DesktopOutlined aria-hidden />
            <span>本地浏览器</span>
          </div>
          <div className="assistant-browser-window-actions">{actions}</div>
        </div>
        <div
          className="assistant-browser-embedded-host"
          ref={hostRef}
          aria-label="原生内嵌浏览器视口"
        />
      </section>
    );
  }

  let status = native
    ? "网页在单独的桌面窗口显示（更新新版客户端可开启原生内嵌）"
    : "网页在本机浏览器的新标签页显示";
  if (opening) status = "正在打开本地窗口";
  else if (opened === "requested")
    status = "已向客户端发出打开请求，请查看新网页窗口";
  else if (opened)
    status = native
      ? "已打开本地浏览器窗口"
      : "已在本机浏览器打开新标签页";
  return (
    <section className="assistant-browser-takeover" aria-label="本地浏览器地址">
      <BrowserTabBar
        tab={
          <div className="assistant-browser-tab">
            <span className="assistant-browser-local-tab-label">
              <DesktopOutlined aria-hidden />
              本地浏览器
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
      <form
        className="assistant-browser-navigation"
        onSubmit={(event) => {
          event.preventDefault();
          if (address.trim()) void launch(address);
        }}
      >
        <BrowserHistoryButtons title={native ? "请在本地窗口操作" : "请在本地浏览器标签页操作"} />
        <div className="assistant-browser-address">
          <DesktopOutlined aria-hidden />
          <Input
            ref={addressInput}
            variant="borderless"
            aria-label="网页地址"
            placeholder="输入 HTTPS 网址，按回车在本机打开"
            value={address}
            maxLength={2048}
            disabled={opening}
            onChange={(event) => {
              setAddress(event.target.value);
              resetFeedback();
            }}
          />
          <Button
            type="text"
            size="small"
            htmlType="submit"
            icon={<ArrowUpOutlined />}
            aria-label="打开网址"
            disabled={opening || !address.trim()}
          />
        </div>
      </form>
      <div className="assistant-browser-local">
        {native && (
          <Button size="small" loading={opening} onClick={() => void launch()}>
            打开本地窗口
          </Button>
        )}
        {native && choose && (
          <Button size="small" disabled={disabled || opening} onClick={choose}>
            让小序操作本地网页
          </Button>
        )}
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
      {!native && (
        <div className="assistant-browser-local-placeholder">
          <div className="assistant-browser-local-card">
            <h4>如何在工作台内直接内嵌外部网站？</h4>
            <p>
              普通网页受浏览器安全策略限制，无法直接用 iframe 内嵌外部站点。可在上方输入网址通过本机新标签页打开，或使用小序桌面端开启原生 60fps 内嵌本地浏览器（已停用卡慢的云端独立浏览器）。
            </p>
            <div className="assistant-browser-local-card-actions">
              <Button type="primary" size="small" href="/downloads/xuti-desktop.zip">
                下载小序桌面端（原生内嵌浏览）
              </Button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}


export function AssistantBrowserPanel({
  open,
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
  const mounted = useRef(true);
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
      icon={<DoubleRightOutlined />}
      aria-label={embedded ? "关闭浏览器面板" : "返回对话"}
      title="收起浏览器面板"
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
        icon={full ? <FullscreenExitOutlined /> : <FullscreenOutlined />}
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
        {open && (
          <LocalBrowserAddress
            native={nativeLocal}
            choose={chooseLocal}
            disabled={disabled}
            actions={windowActions}
          />
        )}
      </div>
    </div>
  );
}
