import { Button, Dropdown } from "antd";
import {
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
}) {
  const { models, selectedId, title, isAutoRouting } =
    resolveAssistantModelPickerState({
      catalog,
      value,
    });
  return (
    <Dropdown
      trigger={["click"]}
      disabled={disabled}
      placement="topRight"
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
                      <span>
                        <ThunderboltOutlined style={{ marginRight: 5 }} />
                        智能性价比（推荐）
                      </span>
                      <small>按任务难易自动分级路由 · 省 70%~88% 算力</small>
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
        title={
          isAutoRouting
            ? "智能性价比：简单任务自动走极速低价档，复杂任务自动升档旗舰"
            : title
        }
        disabled={disabled}
        loading={loading}
      >
        {isAutoRouting && <ThunderboltOutlined />}
        <span>{title}</span>
        <DownOutlined />
      </Button>
    </Dropdown>
  );
}
