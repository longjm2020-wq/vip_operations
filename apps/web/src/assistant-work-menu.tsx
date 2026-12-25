import {
  AppstoreOutlined,
  CheckOutlined,
  DesktopOutlined,
  DownOutlined,
  PauseCircleOutlined,
  SettingOutlined,
  ThunderboltOutlined,
} from "@ant-design/icons";
import { Button, Dropdown, Modal, Switch } from "antd";
import type { WorkMode } from "./assistant-work-mode";
import type { WorkSetupAction } from "./independent-work";

export type WorkSettingsView =
  "settings" | { reason: string; next: WorkSetupAction };
import "./assistant-work-menu.css";

const modes = [
  {
    key: "smart",
    title: "智能模式",
    hint: "自动分工，优先在后台处理，用到键鼠前先问你",
    icon: <ThunderboltOutlined />,
  },
  {
    key: "independent",
    title: "独立工作",
    hint: "只在后台处理，你可以继续用电脑",
    icon: <AppstoreOutlined />,
  },
  {
    key: "assist",
    title: "协助操作",
    hint: "Computer Use · 操作本机软件和文件",
    icon: <DesktopOutlined />,
  },
] as const;

export function AssistantWorkMenu({
  mode,
  preview,
  enabled,
  disabled,
  choose,
  openDesktop,
  settings,
  resume,
}: {
  mode: WorkMode;
  preview?: string;
  enabled: boolean;
  disabled: boolean;
  choose: (mode: WorkMode) => void;
  openDesktop: () => void;
  settings: () => void;
  resume: () => void;
}) {
  const active = modes.find((m) => m.key === mode)!;
  const title = enabled ? (mode === "smart" && preview) || active.title : "操作已暂停";
  return (
    <Dropdown
      trigger={["click"]}
      placement="topLeft"
      disabled={disabled}
      classNames={{ root: "work-mode-menu" }}
      menu={{
        selectable: true,
        selectedKeys: enabled ? [mode] : [],
        onClick: ({ key }) => {
          if (key === "settings") settings();
          else if (key === "desktop") openDesktop();
          else if (key === "resume") resume();
          else choose(key as WorkMode);
        },
        items: [
          ...(!enabled
            ? [
                {
                  key: "resume",
                  icon: <ThunderboltOutlined />,
                  label: "恢复自动操作",
                },
                { type: "divider" as const },
              ]
            : []),
          ...modes.map((m) => ({
            key: m.key,
            disabled: !enabled,
            label: (
              <span className="work-mode-option">
                <span className="work-mode-icon">{m.icon}</span>
                <span>
                  <b>{m.title}</b>
                  <small>{m.hint}</small>
                </span>
                {enabled && m.key === mode && (
                  <CheckOutlined className="work-mode-check" />
                )}
              </span>
            ),
          })),
          { type: "divider" },
          {
            key: "desktop",
            label: (
              <span className="work-settings-link">
                <DesktopOutlined />
                我的电脑
              </span>
            ),
          },
          {
            key: "settings",
            label: (
              <span className="work-settings-link">
                <SettingOutlined />
                高级设置
              </span>
            ),
          },
        ],
      }}
    >
      <Button
        type="text"
        size="small"
        className={"work-mode-trigger mode-" + (enabled ? mode : "paused")}
        aria-label={"AI 工作模式，" + title}
        aria-haspopup="menu"
        title={enabled ? active.hint : "自动操作已暂停，点击恢复或更改设置"}
        disabled={disabled}
        onMouseDown={(e) => e.preventDefault()}
        icon={enabled ? active.icon : <PauseCircleOutlined />}
      >
        {title}
        <DownOutlined aria-hidden />
      </Button>
    </Dropdown>
  );
}

export function WorkSettings({
  view,
  close,
  enabled,
  toggle,
  device,
  ready,
  desktop,
  manage,
  connect,
  setup,
  employee,
}: {
  view: WorkSettingsView | null;
  close: () => void;
  enabled: boolean;
  toggle: () => void;
  device?: string;
  ready: boolean;
  desktop: boolean;
  manage: () => void;
  connect?: () => void;
  setup: () => void;
  employee: () => void;
}) {
  const run = (action: () => void) => () => {
    close();
    action();
  };
  if (view && view !== "settings") {
    const actions = {
      resume: { label: "恢复自动操作", start: toggle },
      connect: {
        label: connect ? "连接本机" : "管理电脑",
        start: connect || manage,
      },
      manage: { label: "管理电脑", start: manage },
      setup: {
        label: desktop ? "准备独立电脑" : "查看桌面端",
        start: desktop ? setup : manage,
      },
    };
    const action = actions[view.next];
    return (
      <Modal
        title={view.next === "resume" ? "自动操作已暂停" : "准备工作环境"}
        zIndex={2200}
        open
        centered
        width={408}
        onCancel={close}
        cancelText="稍后再说"
        okText={action.label}
        onOk={run(action.start)}
      >
        <div className="work-setup-message">
          <p role="status">{view.reason}</p>
          <small>指令已保留，准备好后再发送。</small>
        </div>
      </Modal>
    );
  }
  return (
    <Modal
      title="工作模式设置"
      zIndex={2200}
      open={view === "settings"}
      width={452}
      onCancel={close}
      footer={null}
      destroyOnHidden
      centered
    >
      <div className="work-settings">
        <div className="work-setting">
          <div>
            <b>允许自动操作</b>
            <small>关闭后仍可提问和听写，已发出的任务请在任务卡停止。</small>
          </div>
          <Switch
            aria-label="允许自动操作"
            checked={enabled}
            onChange={toggle}
          />
        </div>
        <div className="work-setting">
          <div>
            <b>我的电脑</b>
            <small>
              {ready ? "已连接 · " + device : "首次使用需要在电脑上确认授权。"}
            </small>
          </div>
          <Button onClick={run(!ready && connect ? connect : manage)}>
            {!ready && connect ? "连接本机" : "管理电脑"}
          </Button>
        </div>
        <div className="work-setting">
          <div>
            <b>独立工作空间</b>
            <small>
              {desktop
                ? "直接说出任务，小序会按需连接。需要授权时会提醒你。"
                : "使用桌面端可在后台浏览网页，也可以设置独立电脑。"}
            </small>
          </div>
          <Button onClick={run(desktop ? setup : manage)}>
            {desktop ? "查看与配置" : "查看桌面端"}
          </Button>
        </div>
        <div className="work-setting">
          <div>
            <b>指定 AI 员工</b>
            <small>也可以在输入框键入 @ 选择员工或执行群。</small>
          </div>
          <Button onClick={run(employee)}>选择员工</Button>
        </div>
      </div>
    </Modal>
  );
}
