import { Button, Dropdown } from "antd";
import {
  ApiOutlined,
  DownOutlined,
  ReloadOutlined,
  SettingOutlined,
  ThunderboltOutlined,
} from "@ant-design/icons";
import type { AgentCatalog } from "../../../packages/contracts/src/assistant-agent";

import {
  AUTO_CHAT_MODEL_ID,
  resolveAssistantModelPickerState,
} from "../../../packages/contracts/src/assistant-model-picker";
import {
  classifyModelCostBucket,
  MODEL_COST_BUCKET_LABELS,
} from "../../../packages/contracts/src/task-model-routing";

export {
  AUTO_CHAT_MODEL_ID,
  visibleAssistantModels,
  resolveAssistantModelPickerState,
} from "../../../packages/contracts/src/assistant-model-picker";

export type AssistantEnginesEntry = {
  available: boolean;
  activeAccount?: { engine: "codex" | "antigravity"; label: string };
  state?: string;
  prefSummary?: string;
  onOpen: () => void;
};

/** 合并后的对话模型与桌面多引擎选择器，保持底部工具栏单一、克制的微透入口。 */
export function AssistantModelPicker({
  catalog,
  value,
  onChange,
  disabled,
  loading,
  failed,
  refresh,
  canConfigure,
  onConfigure,
  engines,
  showModels = true,
}: {
  catalog?: AgentCatalog;
  value?: string;
  onChange: (value: string) => void;
  disabled: boolean;
  loading: boolean;
  failed: boolean;
  refresh: () => void;
  /** 仅超级管理员可见：打开对话可选模型列表配置弹窗 */
  canConfigure?: boolean;
  onConfigure?: () => void;
  /** 可选：合并展示的桌面多引擎订阅优先入口 */
  engines?: AssistantEnginesEntry;
  /** 是否包含云端模型下拉；为 false 时仅保留多引擎直达按钮 */
  showModels?: boolean;
}) {
  const { models, selectedId, title, isAutoRouting } =
    resolveAssistantModelPickerState({
      catalog,
      value,
    });
  const engineName = engines?.activeAccount
    ? engines.activeAccount.engine === "codex"
      ? "Codex"
      : "Antigravity"
    : "";
  const engineStatus = engines?.activeAccount
    ? engines.state === "已连接"
      ? "订阅优先"
      : engines.state || "订阅优先"
    : "";
  const usingSubscriptionPriority =
    Boolean(engines?.activeAccount) && isAutoRouting && showModels;
  const triggerLabel = !showModels
    ? engines?.activeAccount
      ? `${engineName} · ${engineStatus}`
      : "多引擎"
    : usingSubscriptionPriority
      ? `${engineName} · ${engineStatus}`
      : title;
  const activePrefText = engines?.activeAccount
    ? engines.prefSummary
      ? `${engines.activeAccount.label} · ${engines.prefSummary}`
      : engines.activeAccount.label
    : "";
  const triggerTitle = !showModels
    ? engines?.activeAccount
      ? `${activePrefText} · ${engines.state || "已连接"}，点击管理订阅优先`
      : "选择或管理订阅账号"
    : usingSubscriptionPriority && engines?.activeAccount
      ? `${activePrefText} · ${engines.state || "已连接"}（优先走桌面订阅，异常自动切云端）`
      : isAutoRouting
        ? "智能性价比：简单任务自动走极速低价档，复杂任务自动升档旗舰"
        : title;

  if (!showModels) {
    if (!engines?.available) return null;
    return (
      <Button
        type="text"
        size="small"
        className="assistant-model-picker"
        aria-label={triggerLabel}
        title={triggerTitle}
        disabled={disabled}
        onMouseDown={(event) => event.preventDefault()}
        onClick={engines.onOpen}
      >
        {engines.activeAccount ? <ThunderboltOutlined /> : <ApiOutlined />}
        <span>{triggerLabel}</span>
      </Button>
    );
  }

  return (
    <Dropdown
      trigger={["click"]}
      disabled={disabled}
      placement="topRight"
      classNames={{ root: "assistant-model-dropdown" }}
      menu={{
        style: { maxHeight: "min(560px, 70vh)", overflowY: "auto" },
        selectable: true,
        selectedKeys: selectedId ? [selectedId] : [],
        items: [
          ...(models.length
            ? [
                {
                  key: AUTO_CHAT_MODEL_ID,
                  label: (
                    <div className="assistant-model-option">
                      <span className="assistant-model-option-head">
                        <span>
                          <ThunderboltOutlined style={{ marginRight: 6 }} />
                          智能性价比（推荐）
                        </span>
                      </span>
                      <small>
                        {engines?.activeAccount
                          ? `优先走 ${engineName}（${activePrefText}），异常自动切云端`
                          : "按任务难易自动路由 · 省 70%~88% 算力"}
                      </small>
                    </div>
                  ),
                },
                { type: "divider" as const },
              ]
            : []),
          ...models.map((model) => {
            const bucketLabel =
              MODEL_COST_BUCKET_LABELS[classifyModelCostBucket(model.id)];
            return {
              key: model.id,
              label: (
                <div className="assistant-model-option">
                  <span>{model.displayName || model.name}</span>
                  <small>
                    {bucketLabel}
                    {model.vision ? " · 多模态" : " · 仅文字"}
                  </small>
                </div>
              ),
            };
          }),
          ...(!models.length
            ? [
                {
                  key: "notice",
                  disabled: true,
                  label: loading
                    ? "正在读取模型…"
                    : failed
                      ? "模型列表加载失败"
                      : "暂无已接通模型",
                },
              ]
            : []),
          ...(engines?.available
            ? [
                { type: "divider" as const },
                {
                  key: "engines",
                  icon: <ApiOutlined />,
                  label: (
                    <div className="assistant-model-option">
                      <span className="assistant-model-option-head">
                        <span>多引擎 · 订阅账号</span>
                        <span className="assistant-model-option-meta">
                          {engines.activeAccount
                            ? `${engineName} · ${isAutoRouting ? engineStatus : "已锁定云端模型"}`
                            : "未开启"}
                        </span>
                      </span>
                      <small>管理 Codex / Antigravity 账号并设为小序首选</small>
                    </div>
                  ),
                },
              ]
            : []),
          { type: "divider" as const },
          {
            key: "refresh",
            label: "刷新模型列表",
            icon: <ReloadOutlined />,
            disabled: loading,
          },
          ...(canConfigure && onConfigure
            ? [
                {
                  key: "configure",
                  label: "配置模型列表",
                  icon: <SettingOutlined />,
                },
              ]
            : []),
        ],
        onClick: ({ key }) => {
          if (key === "refresh") {
            refresh();
          } else if (key === "configure") {
            onConfigure?.();
          } else if (key === "engines") {
            engines?.onOpen();
          } else {
            onChange(key);
          }
        },
      }}
    >
      <Button
        type="text"
        size="small"
        className="assistant-model-picker"
        aria-label="选择对话模型"
        title={triggerTitle}
        disabled={disabled}
        loading={loading}
        onMouseDown={(event) => event.preventDefault()}
      >
        {(isAutoRouting || usingSubscriptionPriority) && (
          <ThunderboltOutlined />
        )}
        <span>{triggerLabel}</span>
        <DownOutlined />
      </Button>
    </Dropdown>
  );
}
