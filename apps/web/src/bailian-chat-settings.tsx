import { useState } from "react";
import {
  Alert,
  App,
  Button,
  Card,
  Checkbox,
  Input,
  Space,
  Switch,
  Table,
  Tag,
  Typography,
} from "antd";
import { ReloadOutlined, SearchOutlined } from "@ant-design/icons";
import { useQuery } from "@tanstack/react-query";
import type {
  BailianChatCatalogModel,
  BailianChatStatus,
} from "../../../packages/contracts/src/bailian-chat";
import { api } from "./api";
import { QueryState } from "./shared";

export function BailianChatSettings({ saved }: { saved: () => void }) {
  const q = useQuery({
    queryKey: ["bailian-chat-settings"],
    queryFn: async () =>
      (await api("/ai-model-management/bailian-chat"))
        .data as BailianChatStatus,
  });
  return (
    <>
      <QueryState error={q.error} reload={() => q.refetch()} />
      {q.data && (
        <Connection
          key={q.data.version + ":" + q.data.verifiedAt}
          value={q.data}
          saved={async () => {
            await q.refetch();
            saved();
          }}
        />
      )}
    </>
  );
}
function Connection({
  value,
  saved,
}: {
  value: BailianChatStatus;
  saved: () => Promise<void>;
}) {
  const { message, modal } = App.useApp();
  const [workspace, setWorkspace] = useState(value.workspaceId),
    [key, setKey] = useState(""),
    [enabled, setEnabled] = useState(value.enabled),
    [reuse, setReuse] = useState(false),
    [dirty, setDirty] = useState(false),
    [busy, setBusy] = useState(false),
    [testingModel, setTestingModel] = useState<string>(),
    [search, setSearch] = useState("");
  const save = async (clearKey = false) => {
    setBusy(true);
    try {
      await api("/ai-model-management/bailian-chat", "POST", {
        version: value.version,
        enabled: clearKey ? false : enabled,
        workspaceId: workspace,
        apiKey: reuse || clearKey ? "" : key,
        useSavedQwenConnection: !clearKey && reuse,
        clearKey,
      });
      await saved();
      message.success("百炼聊天连接已保存，请验证或同步模型目录");
    } catch (e) {
      message.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const syncCatalog = async () => {
    setBusy(true);
    try {
      const synced = (
        await api("/ai-model-management/bailian-chat/sync", "POST", {})
      ).data as BailianChatStatus;
      await saved();
      message.success(`已同步百炼可用聊天模型（${synced.models.length} 个）`);
    } catch (e) {
      message.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const verify = async (targetModel?: string) => {
    setBusy(true);
    setTestingModel(targetModel || value.model);
    try {
      await api(
        "/ai-model-management/bailian-chat/test",
        "POST",
        targetModel ? { model: targetModel } : {},
      );
      await saved();
      message.success(
        targetModel
          ? `${targetModel} 对话、工具调用和 JSON 回复已验证`
          : "DeepSeek 识图、工具调用和 JSON 回复已验证",
      );
    } catch (e) {
      message.error((e as Error).message);
      await saved();
    } finally {
      setTestingModel(undefined);
      setBusy(false);
    }
  };
  const readyForRequests =
    !dirty &&
    value.enabled &&
    value.apiKeyConfigured &&
    value.encryptionReady;
  const visibleModels = (value.models || []).filter((m) => {
    const kw = search.trim().toLowerCase();
    if (!kw) return true;
    return `${m.name} ${m.model}`.toLowerCase().includes(kw);
  });
  return (
    <Space direction="vertical" size="small" style={{ width: "100%" }}>
      <Card
        size="small"
        style={{ maxWidth: 640 }}
        title="百炼北京聊天连接（默认 DeepSeek V4.1 Flash）"
        extra={
          <label style={{ fontSize: 13 }}>
            启用百炼聊天{" "}
            <Switch
              size="small"
              aria-label="启用百炼聊天"
              checked={enabled}
              disabled={busy}
              onChange={(v) => {
                setEnabled(v);
                setDirty(true);
              }}
            />
          </label>
        }
      >
        <Space direction="vertical" size="small" style={{ width: "100%" }}>
          <Typography.Text type="secondary">
            支持同步北京业务空间下的聊天模型，已验证型号自动进入小序聊天菜单与模型管理。公开搜索与网站识别仍使用
            OpenRouter 搜索服务。
          </Typography.Text>
          <Alert
            type={value.verifiedAt && !dirty ? "success" : "info"}
            showIcon
            message={
              value.verifiedAt && !dirty
                ? "聊天连接已验证"
                : "保存后需验证，接通前不显示在聊天菜单"
            }
            description={
              value.errorNote ||
              "验证发送测试内容与工具调用 / JSON 回复，会产生少量 API 用量。"
            }
          />
          {!value.encryptionReady && (
            <Alert type="error" message="服务器加密配置未就绪" />
          )}
          <label htmlFor="bailian-chat-workspace">百炼北京业务空间 ID</label>
          <Input
            id="bailian-chat-workspace"
            value={workspace}
            placeholder="ws-..."
            disabled={busy || reuse}
            onChange={(e) => {
              setWorkspace(e.target.value);
              setDirty(true);
            }}
          />
          <label htmlFor="bailian-chat-key">百炼 API Key</label>
          <Input.Password
            id="bailian-chat-key"
            value={key}
            autoComplete="new-password"
            disabled={busy || reuse}
            placeholder={value.apiKeyConfigured ? "已保存，留空保留" : "sk-..."}
            onChange={(e) => {
              setKey(e.target.value);
              setDirty(true);
            }}
          />
          {value.reuseAvailable && (
            <Checkbox
              checked={reuse}
              disabled={busy}
              onChange={(e) => {
                setReuse(e.target.checked);
                setDirty(true);
                if (e.target.checked) {
                  setWorkspace(value.reuseWorkspaceId);
                  setKey("");
                }
              }}
            >
              使用已保存的百炼语音连接
            </Checkbox>
          )}
          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
            密钥由服务器加密保存，不回显。复用时仅复制连接，需在百炼业务空间授权对应聊天模型；不修改语音配置。
          </Typography.Text>
          <Space wrap>
            <Button
              type="primary"
              loading={busy && !testingModel}
              disabled={
                !value.encryptionReady || !/^ws-[a-z0-9]{8,64}$/.test(workspace)
              }
              onClick={() => save()}
            >
              保存聊天连接
            </Button>
            <Button
              loading={testingModel === value.model}
              disabled={!readyForRequests || (busy && testingModel !== value.model)}
              onClick={() => void verify()}
            >
              验证 DeepSeek 连接
            </Button>
            <Button
              icon={<ReloadOutlined />}
              loading={busy && !testingModel}
              disabled={!readyForRequests}
              onClick={() => void syncCatalog()}
            >
              同步模型目录
            </Button>
            {value.apiKeyConfigured && (
              <Button
                danger
                disabled={busy || dirty}
                onClick={() =>
                  modal.confirm({
                    title: "清除百炼聊天密钥？",
                    content: "将停用此聊天连接，语音和其他服务保持原配置。",
                    onOk: () => save(true),
                  })
                }
              >
                清除密钥
              </Button>
            )}
          </Space>
        </Space>
      </Card>

      <Card
        size="small"
        title={`百炼北京可用聊天模型列表（${visibleModels.length}）`}
        extra={
          value.catalogAt ? (
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              目录同步：{new Date(value.catalogAt).toLocaleString("zh-CN")}
            </Typography.Text>
          ) : (
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              尚未同步，当前显示默认模型
            </Typography.Text>
          )
        }
      >
        <Space direction="vertical" size="small" style={{ width: "100%" }}>
          <Input
            aria-label="搜索百炼模型"
            allowClear
            prefix={<SearchOutlined />}
            placeholder="搜索模型名称或 ID"
            style={{ width: 240 }}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <Table<BailianChatCatalogModel>
            size="small"
            rowKey="model"
            pagination={{ pageSize: 10, hideOnSinglePage: true }}
            dataSource={visibleModels}
            columns={[
              {
                title: "模型",
                render: (_, m) => (
                  <Space direction="vertical" size={0}>
                    <strong>{m.name}</strong>
                    <Typography.Text
                      type="secondary"
                      code
                      style={{ fontSize: 11 }}
                    >
                      {m.model}
                    </Typography.Text>
                  </Space>
                ),
              },
              {
                title: "支持能力",
                render: (_, m) => (
                  <Space size={4} wrap>
                    <Tag>{m.vision ? "识图" : "纯文本"}</Tag>
                    <Tag>工具与 JSON</Tag>
                  </Space>
                ),
              },
              {
                title: "验证状态",
                width: 120,
                render: (_, m) =>
                  m.verifiedAt ? (
                    <Tag color="green">已验证</Tag>
                  ) : (
                    <Tag>待验证</Tag>
                  ),
              },
              {
                title: "操作",
                width: 130,
                render: (_, m) => (
                  <Button
                    size="small"
                    loading={testingModel === m.model}
                    disabled={!readyForRequests || (busy && testingModel !== m.model)}
                    onClick={() => void verify(m.model)}
                  >
                    验证此模型
                  </Button>
                ),
              },
            ]}
          />
        </Space>
      </Card>
    </Space>
  );
}
