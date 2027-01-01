import { useEffect, useMemo, useState } from "react";
import {
  Alert,
  App,
  Button,
  Input,
  Modal,
  Progress,
  Segmented,
  Select,
  Space,
  Spin,
  Switch,
  Tag,
} from "antd";
import {
  ArrowRightOutlined,
  DesktopOutlined,
  FileTextOutlined,
  GlobalOutlined,
  PlusOutlined,
  SafetyCertificateOutlined,
  ThunderboltOutlined,
} from "@ant-design/icons";
import {
  defaultPluginSettings,
  PRESET_COMPUTER_USE_APPS,
  resolvePluginSkill,
  type AssistantPluginCenterState,
  type AssistantPluginSettings,
  type PluginHookEvent,
  type PreferredBrowserSurface,
} from "../../../packages/contracts/src/assistant-plugins";
import {
  detectBrowserFamily,
  getBrowserExtensionChannels,
  type BrowserExtensionFamily,
} from "./browser-extension-client";
import type { BrowserExtensionInfo } from "../../../packages/contracts/src/browser-extension";
import {
  canUseChromeDevTools,
  getChromeDevToolsStatus,
  resetChromeDevToolsSession,
  retryChromeDevToolsSetup,
  setChromeDevToolsMode,
  type ChromeDevToolsMode,
  type ChromeDevToolsStatus,
} from "./desktop-client";
import "./assistant-plugins-panel.css";

const HOOK_EVENT_LABELS: Record<PluginHookEvent, string> = {
  before_task: "任务前",
  before_action: "操作前",
  after_action: "操作后",
  on_auth_wall: "登录墙",
  on_complete: "完成时",
};

const BROWSER_GLYPHS: Record<BrowserExtensionFamily, string> = {
  chrome: "Cr",
  edge: "Ed",
  brave: "Br",
  opera: "Op",
  vivaldi: "Vi",
};

const SURFACE_OPTIONS: Array<{
  value: PreferredBrowserSurface;
  label: string;
}> = [
  { value: "auto", label: "自动选择（优先应用内嵌 / 当前扩展）" },
  { value: "in_app", label: "应用内右侧浏览器" },
  { value: "chrome", label: "Google Chrome" },
  { value: "edge", label: "Microsoft Edge" },
  { value: "brave", label: "Brave" },
  { value: "opera", label: "Opera" },
  { value: "vivaldi", label: "Vivaldi" },
];

export function AssistantPluginsPanel({
  data,
  loading,
  saving,
  error,
  nativeDesktop,
  extensionStatus,
  browserEmbedEnabled,
  setBrowserEmbedEnabled,
  onSave,
  onTryPrompt,
  onOpenDesktopPanel,
  onOpenCli,
}: {
  data?: AssistantPluginCenterState;
  loading: boolean;
  saving: boolean;
  error: Error | null;
  nativeDesktop: boolean;
  extensionStatus: {
    ready: boolean;
    info?: BrowserExtensionInfo;
  };
  browserEmbedEnabled: boolean;
  setBrowserEmbedEnabled: (enabled: boolean) => void;
  onSave: (next: AssistantPluginSettings) => Promise<void>;
  onTryPrompt: (prompt: string) => void;
  onOpenDesktopPanel: () => void;
  onOpenCli: () => void;
}) {
  const { message } = App.useApp();
  const [activePlugin, setActivePlugin] = useState<"computer_use" | "browser">(
    "browser",
  );
  const [newAppInput, setNewAppInput] = useState("");
  const [skillModalPlugin, setSkillModalPlugin] = useState<
    "computer_use" | "browser" | null
  >(null);
  const chromeBridgeSupported = canUseChromeDevTools();
  const [chromeStatus, setChromeStatus] = useState<ChromeDevToolsStatus | null>(
    null,
  );
  const [chromeBusy, setChromeBusy] = useState(false);

  useEffect(() => {
    if (activePlugin !== "browser" || !chromeBridgeSupported) return;
    let alive = true;
    let timer: number | undefined;
    const load = async () => {
      try {
        const next = await getChromeDevToolsStatus();
        if (!alive) return;
        setChromeStatus(next);
        if (next.state === "preparing" || next.state === "idle") {
          timer = window.setTimeout(() => void load(), 2000);
        }
      } catch {
        /* 状态读取失败时保留界面可用 */
      }
    };
    void load();
    return () => {
      alive = false;
      if (timer) window.clearTimeout(timer);
    };
  }, [activePlugin, chromeBridgeSupported]);

  const handleChromeModeChange = async (nextMode: ChromeDevToolsMode) => {
    setChromeBusy(true);
    try {
      const updated = await setChromeDevToolsMode(nextMode);
      setChromeStatus(updated);
      message.success(
        nextMode === "autoconnect"
          ? "已切换为直连日常 Chrome 模式（复用登录态）"
          : "已切换为独立干净 Chrome 模式（新手推荐）",
      );
    } catch (cause) {
      message.error(
        cause instanceof Error ? cause.message : "切换 Chrome 连接模式失败",
      );
    } finally {
      setChromeBusy(false);
    }
  };

  const handleChromeRetry = async () => {
    setChromeBusy(true);
    try {
      const updated = await retryChromeDevToolsSetup();
      setChromeStatus(updated);
      message.info("已开始自动配置原版 Chrome 引擎，请稍候…");
    } catch (cause) {
      message.error(cause instanceof Error ? cause.message : "重试配置失败");
    } finally {
      setChromeBusy(false);
    }
  };

  const handleChromeReset = async () => {
    setChromeBusy(true);
    try {
      const updated = await resetChromeDevToolsSession();
      setChromeStatus(updated);
      message.success("已重置原版 Chrome 连接");
    } catch (cause) {
      message.error(cause instanceof Error ? cause.message : "重置连接失败");
    } finally {
      setChromeBusy(false);
    }
  };

  const detectedFamily = useMemo<BrowserExtensionFamily>(() => {
    const reported = extensionStatus.info?.browserFamily;
    if (reported) return reported;
    return detectBrowserFamily();
  }, [extensionStatus.info?.browserFamily]);

  const browserChannels = useMemo(() => getBrowserExtensionChannels(), []);

  if (loading && !data) {
    return (
      <div className="assistant-plugins" style={{ padding: 24, alignItems: "center" }}>
        <Spin />
      </div>
    );
  }

  if (error && !data) {
    return (
      <div className="assistant-plugins">
        <Alert type="error" showIcon title={error.message} />
      </div>
    );
  }

  if (!data) return null;

  const settings = data.settings ?? defaultPluginSettings();
  const allowedApps = Array.isArray(settings.allowedApps)
    ? settings.allowedApps
    : [];
  const allHooks = Array.isArray(settings.hooks) ? settings.hooks : [];
  const computerUseRuntime = data.computerUseRuntime ?? {
    onlineDeviceCount: 0,
    authorizedDeviceCount: 0,
    devices: [],
  };
  const activeSkill = resolvePluginSkill(data.skills, activePlugin);
  const pluginHooks = allHooks.filter(
    (hook) => hook.plugin === activePlugin,
  );

  const persist = async (patch: Partial<AssistantPluginSettings>) => {
    try {
      await onSave({
        ...settings,
        allowedApps,
        hooks: allHooks,
        ...patch,
      });
    } catch (cause) {
      message.error(
        cause instanceof Error ? cause.message : "保存插件配置失败，请重试",
      );
    }
  };

  const addAllowedApp = (appName: string) => {
    const trimmed = appName.trim();
    if (!trimmed) return;
    if (
      allowedApps.some(
        (existing) => existing.toLowerCase() === trimmed.toLowerCase(),
      )
    ) {
      setNewAppInput("");
      return;
    }
    if (allowedApps.length >= 40) {
      message.warning("最多配置 40 个允许访问的应用");
      return;
    }
    setNewAppInput("");
    void persist({ allowedApps: [...allowedApps, trimmed] });
  };

  const removeAllowedApp = (appName: string) => {
    void persist({
      allowedApps: allowedApps.filter((item) => item !== appName),
    });
  };

  const toggleHook = (hookId: string, enabled: boolean) => {
    void persist({
      hooks: allHooks.map((hook) =>
        hook.id === hookId ? { ...hook, enabled } : hook,
      ),
    });
  };

  const modalSkill = skillModalPlugin
    ? resolvePluginSkill(data.skills, skillModalPlugin)
    : null;

  return (
    <div className="assistant-plugins">
      <div className="assistant-plugins-switcher" role="tablist" aria-label="系统插件列表">
        <button
          type="button"
          role="tab"
          aria-selected={activePlugin === "computer_use"}
          className={`assistant-plugin-tab${activePlugin === "computer_use" ? " is-active" : ""}`}
          onClick={() => setActivePlugin("computer_use")}
        >
          <span className="assistant-plugin-tab-icon" aria-hidden>
            <DesktopOutlined />
          </span>
          <span className="assistant-plugin-tab-meta">
            <strong>Computer Use</strong>
            <span>
              {settings.computerUseEnabled
                ? computerUseRuntime.onlineDeviceCount > 0
                  ? `已在线 ${computerUseRuntime.onlineDeviceCount} 台电脑`
                  : "已启用 · 等待连接电脑"
                : "已停用"}
            </span>
          </span>
          <Tag color={settings.computerUseEnabled ? "success" : "default"}>
            {settings.computerUseEnabled ? "启用" : "关闭"}
          </Tag>
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={activePlugin === "browser"}
          className={`assistant-plugin-tab${activePlugin === "browser" ? " is-active" : ""}`}
          onClick={() => setActivePlugin("browser")}
        >
          <span className="assistant-plugin-tab-icon" aria-hidden>
            <GlobalOutlined />
          </span>
          <span className="assistant-plugin-tab-meta">
            <strong>Browser</strong>
            <span>
              {settings.browserEnabled
                ? nativeDesktop
                  ? "桌面端原生内嵌浏览器就绪"
                  : extensionStatus.ready
                    ? `已连接 ${detectedFamily.toUpperCase()} 扩展 v${extensionStatus.info?.version || ""}`
                    : "已启用 · 推荐安装扩展"
                : "已停用"}
            </span>
          </span>
          <Tag color={settings.browserEnabled ? "success" : "default"}>
            {settings.browserEnabled ? "启用" : "关闭"}
          </Tag>
        </button>
      </div>

      <Button block onClick={onOpenCli}>打开 CLI 命令库 · 查询与本机批处理</Button>
      <section className="assistant-plugin-hero">
        <div className="assistant-plugin-hero-head">
          <div className="assistant-plugin-hero-title">
            <span className="assistant-plugin-hero-icon" aria-hidden>
              {activePlugin === "computer_use" ? (
                <DesktopOutlined />
              ) : (
                <GlobalOutlined />
              )}
            </span>
            <div>
              <h3>{activeSkill.title}</h3>
              <p>
                由 XUTI 小序提供 · {activeSkill.subtitle}
              </p>
            </div>
          </div>
          <Space size={8} wrap>
            <Switch
              checked={
                activePlugin === "computer_use"
                  ? settings.computerUseEnabled
                  : settings.browserEnabled
              }
              loading={saving}
              checkedChildren="启用"
              unCheckedChildren="停用"
              onChange={(checked) =>
                void persist(
                  activePlugin === "computer_use"
                    ? { computerUseEnabled: checked }
                    : { browserEnabled: checked },
                )
              }
            />
            <Button
              size="small"
              type="primary"
              icon={<ThunderboltOutlined />}
              onClick={() => onTryPrompt(activeSkill.quickPrompts[0])}
            >
              立即试用
            </Button>
          </Space>
        </div>

        <p className="assistant-plugin-hero-desc">{activeSkill.summary}</p>

        <div className="assistant-plugin-prompts">
          {activeSkill.quickPrompts.map((prompt) => (
            <button
              key={prompt}
              type="button"
              className="assistant-plugin-prompt-item"
              onClick={() => onTryPrompt(prompt)}
            >
              <span>
                <span className="assistant-plugin-prompt-badge">
                  {activeSkill.title}
                </span>
                {prompt}
              </span>
              <ArrowRightOutlined aria-hidden />
            </button>
          ))}
        </div>
      </section>

      {activePlugin === "computer_use" ? (
        <section className="assistant-plugin-section">
          <div className="assistant-plugin-section-head">
            <h4>设置与允许访问的应用</h4>
            <Button size="small" onClick={onOpenDesktopPanel}>
              管理我的电脑
            </Button>
          </div>
          <p className="assistant-plugin-section-note">
            你始终掌握控制权：选择允许小序访问的 Windows 应用（留空时沿用本机逐窗口确认模式）；一旦添加白名单，列表外的应用窗口将被安全钩子自动拦截。
          </p>

          <Space.Compact style={{ width: "100%" }}>
            <Input
              size="small"
              value={newAppInput}
              placeholder="输入应用名或进程名（如 Visual Studio、notepad.exe）"
              onChange={(e) => setNewAppInput(e.target.value)}
              onPressEnter={() => addAllowedApp(newAppInput)}
            />
            <Button
              size="small"
              icon={<PlusOutlined />}
              disabled={!newAppInput.trim() || saving}
              onClick={() => addAllowedApp(newAppInput)}
            >
              添加授权
            </Button>
          </Space.Compact>

          {allowedApps.length > 0 ? (
            <div className="assistant-plugin-apps-tags">
              {allowedApps.map((appName) => (
                <Tag
                  key={appName}
                  closable={!saving}
                  color="blue"
                  onClose={(e) => {
                    e.preventDefault();
                    removeAllowedApp(appName);
                  }}
                >
                  {appName}
                </Tag>
              ))}
            </div>
          ) : (
            <p className="assistant-plugin-section-note">
              当前未限制特定应用白名单（将按本机已配对客户端的逐窗口授权机制执行）。点选下方常用应用可快速建立白名单：
            </p>
          )}

          <div className="assistant-plugin-apps-presets">
            {PRESET_COMPUTER_USE_APPS.filter(
              (preset) =>
                !allowedApps.some(
                  (a) =>
                    a.toLowerCase() === preset.label.toLowerCase() ||
                    a.toLowerCase() === preset.processHint.toLowerCase(),
                ),
            ).map((preset) => (
              <Button
                key={preset.id}
                size="small"
                type="dashed"
                disabled={saving}
                onClick={() => addAllowedApp(preset.label)}
              >
                + {preset.label}
              </Button>
            ))}
          </div>

          <div className="assistant-plugin-setting-row">
            <div className="assistant-plugin-setting-copy">
              <strong>敏感操作强制人工确认</strong>
              <span>
                检测到密码输入、支付转账、删除卸载或外发确认前自动暂停交由你亲自处理
              </span>
            </div>
            <Switch
              size="small"
              checked={settings.confirmSensitiveActions}
              loading={saving}
              onChange={(checked) =>
                void persist({ confirmSensitiveActions: checked })
              }
            />
          </div>

          <div className="assistant-plugin-setting-row">
            <div className="assistant-plugin-setting-copy">
              <strong>支持被遮挡窗口捕获（UIA + SendInput + DWM）</strong>
              <span>
                在窗口未被最小化时优先通过 Windows DWM 窗口表面捕获与 UI Automation 读取控件状态
              </span>
            </div>
            <Switch
              size="small"
              checked={settings.allowOccludedCapture}
              loading={saving}
              onChange={(checked) =>
                void persist({ allowOccludedCapture: checked })
              }
            />
          </div>
        </section>
      ) : (
        <section className="assistant-plugin-section">
          <div className="assistant-plugin-section-head">
            <h4>原版 Chrome 眼睛与手（换电脑全自动免配置）</h4>
            {chromeBridgeSupported && chromeStatus ? (
              chromeStatus.ready && chromeStatus.chromeInstalled ? (
                <Tag color="success">已自动就绪 · 免手工配置</Tag>
              ) : chromeStatus.state === "preparing" ? (
                <Tag color="processing">自动配置中 {chromeStatus.progress}%</Tag>
              ) : !chromeStatus.chromeInstalled ? (
                <Tag color="warning">待安装 Google Chrome</Tag>
              ) : (
                <Tag color="error">需要重试配置</Tag>
              )
            ) : (
              <Tag color="default">需桌面端 v1.22.9+</Tag>
            )}
          </div>
          {chromeBridgeSupported ? (
            <div className="assistant-plugin-chrome-card">
              <p className="assistant-plugin-section-note">
                换任何一台新 Windows 电脑打开小序都会在后台自动下载并校验便携运行时与官方 chrome-devtools-mcp（无需装 Node.js 或改环境变量）。直接在聊天里说“打开 qq.com 并截图、检查控制台和性能概况”即可。
              </p>
              {chromeStatus?.state === "preparing" && (
                <div className="assistant-plugin-chrome-progress">
                  <Progress
                    percent={chromeStatus.progress || 10}
                    size="small"
                    status="active"
                  />
                  <span>{chromeStatus.stage}</span>
                </div>
              )}
              {chromeStatus?.state === "error" && (
                <Alert
                  type="warning"
                  showIcon
                  title={chromeStatus.error || "原版 Chrome 引擎自动配置未完成"}
                  action={
                    <Button
                      size="small"
                      type="primary"
                      loading={chromeBusy}
                      onClick={() => void handleChromeRetry()}
                    >
                      重试配置
                    </Button>
                  }
                />
              )}
              {chromeStatus && !chromeStatus.chromeInstalled && (
                <Alert
                  type="info"
                  showIcon
                  title="未检测到原版 Google Chrome"
                  description="安装 Google Chrome 后即可零配置开启截图、控制台与性能体检。"
                  action={
                    <Button
                      size="small"
                      type="primary"
                      href="https://www.google.com/chrome/"
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      前往下载
                    </Button>
                  }
                />
              )}
              {chromeStatus && (
                <div className="assistant-plugin-chrome-meta">
                  <span>
                    本机 Chrome：
                    <strong>
                      {chromeStatus.chromeInstalled
                        ? chromeStatus.chromeVersion || "已安装"
                        : "未安装"}
                    </strong>
                  </span>
                  <span>
                    MCP 引擎：<strong>v{chromeStatus.mcpVersion}</strong>
                  </span>
                </div>
              )}
              <div className="assistant-plugin-setting-row">
                <div className="assistant-plugin-setting-copy">
                  <strong>Chrome 连接模式</strong>
                  <span>新手推荐「独立干净」开箱即用；需要复用已登录账号时选「直连日常」。</span>
                </div>
                <Space size={8} wrap>
                  <Segmented<ChromeDevToolsMode>
                    size="small"
                    disabled={chromeBusy}
                    value={chromeStatus?.mode || "standalone"}
                    options={[
                      { label: "独立干净（推荐）", value: "standalone" },
                      {
                        label: "直连日常 Chrome",
                        value: "autoconnect",
                        disabled: Boolean(
                          chromeStatus && !chromeStatus.supportsAutoConnect,
                        ),
                      },
                    ]}
                    onChange={(val) => void handleChromeModeChange(val)}
                  />
                  <Button
                    size="small"
                    disabled={chromeBusy}
                    onClick={() => void handleChromeReset()}
                  >
                    重置连接
                  </Button>
                </Space>
              </div>
              {chromeStatus?.mode === "autoconnect" && (
                <Alert
                  type="info"
                  showIcon
                  title="直连日常 Chrome 只需一次设置"
                  description="在日常 Chrome 地址栏打开 chrome://inspect/#remote-debugging 并开启远程调试；首次让小序操作网页时，在 Chrome 顶部弹窗点一次「允许」即可。"
                />
              )}
            </div>
          ) : (
            <Alert
              type="info"
              showIcon
              title="更新小序 Windows 桌面端至 v1.22.9+ 即可免配置使用"
              description="新版桌面端换电脑自动准备便携运行时，直接操控原版 Chrome 进行真实截图、控制台排错与性能体检；普通网页端仍可通过下方浏览器扩展使用右栏浏览。"
              action={
                <Button
                  size="small"
                  type="primary"
                  href="/downloads/xuti-setup.exe"
                  download="xuti-setup.exe"
                >
                  下载新版桌面端
                </Button>
              }
            />
          )}

          <div className="assistant-plugin-section-head">
            <h4>设置与浏览器扩展连接</h4>
            {!nativeDesktop && (
              <a
                href="/downloads/xuti-browser-extension.zip"
                download="xuti-browser-extension.zip"
              >
                下载离线扩展包
              </a>
            )}
          </div>
          <p className="assistant-plugin-section-note">
            在常用浏览器中安装 XUTI 小序浏览器助手扩展，即可在右侧应用内嵌面板与本地开发页（含 localhost）之间无缝连接；严格遵循只读发现，绝不读取浏览器密码或 Cookie。
          </p>

          <div className="assistant-plugin-browser-list">
            {browserChannels.map((channel) => {
              const isCurrent = !nativeDesktop && detectedFamily === channel.family;
              const isConnected = isCurrent && extensionStatus.ready;
              return (
                <div
                  key={channel.family}
                  className="assistant-plugin-browser-row"
                >
                  <div className="assistant-plugin-browser-info">
                    <span className="assistant-plugin-browser-glyph" aria-hidden>
                      {BROWSER_GLYPHS[channel.family]}
                    </span>
                    <div className="assistant-plugin-setting-copy">
                      <strong>
                        {channel.name}{" "}
                        {isConnected ? (
                          <Tag color="success" style={{ marginLeft: 4 }}>
                            已连接 v{extensionStatus.info?.version || "1.1.0"}
                          </Tag>
                        ) : isCurrent ? (
                          <Tag color="processing" style={{ marginLeft: 4 }}>
                            当前浏览器
                          </Tag>
                        ) : null}
                      </strong>
                      <span>{channel.description}</span>
                    </div>
                  </div>
                  <Button
                    size="small"
                    type={isConnected ? "default" : "primary"}
                    href={channel.installUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    {isConnected ? "详情" : "打开"}
                  </Button>
                </div>
              );
            })}
          </div>

          <div className="assistant-plugin-setting-row">
            <div className="assistant-plugin-setting-copy">
              <strong>默认浏览器执行表面</strong>
              <span>未显式点名浏览器时优先使用的目标表面</span>
            </div>
            <Select<PreferredBrowserSurface>
              size="small"
              style={{ width: 220 }}
              value={settings.preferredBrowserSurface}
              disabled={saving}
              options={SURFACE_OPTIONS}
              onChange={(value) =>
                void persist({ preferredBrowserSurface: value })
              }
            />
          </div>

          {!nativeDesktop && (
            <div className="assistant-plugin-setting-row">
              <div className="assistant-plugin-setting-copy">
                <strong>工作台右栏内嵌浏览</strong>
                <span>开启后网页与 localhost 测试直接在右侧并排面板展开</span>
              </div>
              <Switch
                size="small"
                checked={browserEmbedEnabled}
                onChange={(checked) => setBrowserEmbedEnabled(checked)}
              />
            </div>
          )}

          <div className="assistant-plugin-setting-row">
            <div className="assistant-plugin-setting-copy">
              <strong>URL 与语义查询优先使用 API / 工具</strong>
              <span>
                仅发链接要求总结或查询业务数据时优先用抓取与业务工具，不滥用浏览器自动化
              </span>
            </div>
            <Switch
              size="small"
              checked={settings.preferApiOverBrowser}
              loading={saving}
              onChange={(checked) =>
                void persist({ preferApiOverBrowser: checked })
              }
            />
          </div>

          <div className="assistant-plugin-setting-row">
            <div className="assistant-plugin-setting-copy">
              <strong>严格遵守显式指定的浏览器</strong>
              <span>
                点名 Chrome / Edge 等特定浏览器而未连接扩展时明确提示安装，绝不静默替换
              </span>
            </div>
            <Switch
              size="small"
              checked={settings.strictExplicitBrowser}
              loading={saving}
              onChange={(checked) =>
                void persist({ strictExplicitBrowser: checked })
              }
            />
          </div>
        </section>
      )}

      <section className="assistant-plugin-section">
        <div className="assistant-plugin-section-head">
          <h4>技能 1</h4>
        </div>
        <button
          type="button"
          className="assistant-plugin-skill-card"
          onClick={() => setSkillModalPlugin(activePlugin)}
        >
          <div className="assistant-plugin-browser-info">
            <span className="assistant-plugin-tab-icon" aria-hidden>
              <FileTextOutlined />
            </span>
            <div className="assistant-plugin-setting-copy">
              <strong>{activeSkill.title} Skill</strong>
              <span>{activeSkill.subtitle} · 点击查看运行与安全确认规范</span>
            </div>
          </div>
          <ArrowRightOutlined aria-hidden />
        </button>
      </section>

      <section className="assistant-plugin-section">
        <div className="assistant-plugin-section-head">
          <h4>钩子 · 在任务生命周期内运行确定性规则</h4>
          <SafetyCertificateOutlined aria-hidden />
        </div>
        {pluginHooks.map((hook) => (
          <div key={hook.id} className="assistant-plugin-hook-row">
            <div className="assistant-plugin-setting-copy">
              <strong>
                {hook.name}{" "}
                <Tag style={{ marginLeft: 4 }}>
                  {HOOK_EVENT_LABELS[hook.event]}
                </Tag>
              </strong>
              <span>{hook.description}</span>
            </div>
            <Switch
              size="small"
              checked={hook.enabled}
              loading={saving}
              onChange={(checked) => toggleHook(hook.id, checked)}
            />
          </div>
        ))}
      </section>

      <section className="assistant-plugin-section">
        <div className="assistant-plugin-section-head">
          <h4>信息</h4>
        </div>
        <div className="assistant-plugin-meta-grid">
          <span className="assistant-plugin-meta-label">功能</span>
          <span className="assistant-plugin-meta-value">
            {activeSkill.capabilities}
          </span>
          <span className="assistant-plugin-meta-label">提供方</span>
          <span className="assistant-plugin-meta-value">XUTI 小序工作台</span>
          <span className="assistant-plugin-meta-label">类别</span>
          <span className="assistant-plugin-meta-value">
            {activeSkill.category}
          </span>
          <span className="assistant-plugin-meta-label">版本</span>
          <span className="assistant-plugin-meta-value">
            {activeSkill.version}
          </span>
        </div>
      </section>

      <Modal
        open={Boolean(modalSkill)}
        title={modalSkill ? `${modalSkill.title} Skill` : ""}
        onCancel={() => setSkillModalPlugin(null)}
        width={640}
        footer={
          modalSkill ? (
            <Space>
              <Button onClick={() => setSkillModalPlugin(null)}>关闭</Button>
              <Button
                type="primary"
                onClick={() => {
                  const firstPrompt = modalSkill.quickPrompts[0];
                  setSkillModalPlugin(null);
                  onTryPrompt(firstPrompt);
                }}
              >
                立即试用
              </Button>
            </Space>
          ) : null
        }
      >
        {modalSkill && (
          <div className="assistant-plugin-skill-modal-body">
            <p style={{ margin: 0, lineHeight: 1.65 }}>{modalSkill.summary}</p>
            {modalSkill.sections.map((section) => (
              <div key={section.heading}>
                <h4>{section.heading}</h4>
                <ul>
                  {section.bullets.map((bullet) => (
                    <li key={bullet}>{bullet}</li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        )}
      </Modal>
    </div>
  );
}
