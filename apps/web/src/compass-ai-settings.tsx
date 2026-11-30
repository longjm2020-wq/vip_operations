import { useEffect, useState } from "react";
import {
  Alert,
  App,
  Button,
  Card,
  Form,
  Input,
  Segmented,
  Space,
  Switch,
  Table,
  Tag,
  Typography,
} from "antd";
import { ReloadOutlined, SearchOutlined } from "@ant-design/icons";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "./api";
import { QueryState, Row, useUser } from "./shared";
import { AiModelManagementPage } from "./ai-model-management";

type OpenRouterCatalogData = {
  fetchedAt: string;
  chatModels: Array<{
    id: string;
    model: string;
    name: string;
    roleLabel: string;
    vision: boolean;
    pdf: boolean;
    structured: boolean;
    connected: boolean;
  }>;
  imageModels: Array<{
    id: string;
    model: string;
    name: string;
    reference: boolean;
    aspects: string[];
  }>;
};

type OpenRouterRow =
  | {
      key: string;
      kind: "chat";
      name: string;
      model: string;
      roleLabel: string;
      vision: boolean;
      pdf: boolean;
      structured: boolean;
      connected: boolean;
    }
  | {
      key: string;
      kind: "image";
      name: string;
      model: string;
      reference: boolean;
      aspects: string[];
    };

function SettingsForm() {
  const [form] = Form.useForm(),
    { message, modal } = App.useApp(),
    client = useQueryClient(),
    [busy, setBusy] = useState(false),
    [syncingCatalog, setSyncingCatalog] = useState(false),
    [catalogSearch, setCatalogSearch] = useState(""),
    [catalogType, setCatalogType] = useState<"all" | "chat" | "image">("all");
  const enabled = Form.useWatch("enabled", form);
  const q = useQuery({
    queryKey: ["compass-ai-settings"],
    queryFn: () => api("/analytics/compass/ai-settings"),
  });
  const catalogQuery = useQuery({
    queryKey: ["openrouter-models"],
    queryFn: async () =>
      (await api("/ai-model-management/openrouter/models"))
        .data as OpenRouterCatalogData,
  });
  const settings = q.data?.data;
  useEffect(() => {
    if (settings)
      form.setFieldsValue({ enabled: settings.enabled, apiKey: "" });
  }, [settings, form]);
  const refresh = async () => {
    await q.refetch();
    await client.invalidateQueries({ queryKey: ["compass-ai-report"] });
    await client.invalidateQueries({ queryKey: ["ai-model-management"] });
    await client.invalidateQueries({ queryKey: ["openrouter-models"] });
  };
  const syncOpenRouterCatalog = async () => {
    setSyncingCatalog(true);
    try {
      const res = (
        await api("/ai-model-management/openrouter/sync", "POST", {})
      ).data as OpenRouterCatalogData;
      client.setQueryData(["openrouter-models"], res);
      await client.invalidateQueries({ queryKey: ["ai-model-management"] });
      message.success(
        `已同步 OpenRouter 目录（${res.chatModels.length} 个聊天模型、${res.imageModels.length} 个图像模型）`,
      );
    } catch (e) {
      message.error((e as Error).message);
    } finally {
      setSyncingCatalog(false);
    }
  };
  const save = async (values: Row) => {
    setBusy(true);
    try {
      const saved = await api("/analytics/compass/ai-settings", "POST", {
        enabled: values.enabled,
        ...(values.apiKey?.trim() ? { apiKey: values.apiKey.trim() } : {}),
      });
      form.setFieldValue("apiKey", "");
      if (saved.data.enabled && saved.data.apiKeyConfigured) {
        const result = await api("/analytics/compass/ai-test", "POST", {});
        message.success(`连接已验证：${result.data.model}`);
      } else message.success("AI 设置已保存");
    } catch (e) {
      message.error((e as Error).message);
    } finally {
      form.setFieldValue("apiKey", "");
      await refresh();
      setBusy(false);
    }
  };
  const clear = () =>
    modal.confirm({
      title: "清除 OpenRouter API Key？",
      content:
        "将关闭依赖此共享连接的小序、团队、经营分析、商品资料及 AIGC 编译；日报继续提供报表汇总。独立语音和媒体凭据另行管理。",
      okText: "清除",
      cancelText: "取消",
      onOk: async () => {
        await api("/analytics/compass/ai-settings", "POST", {
          enabled: false,
          clearKey: true,
        });
        form.setFieldValue("apiKey", "");
        await refresh();
      },
    });

  const catalogData = catalogQuery.data;
  const rows: OpenRouterRow[] = [
    ...(catalogData?.chatModels || []).map((m) => ({
      key: `chat:${m.id}`,
      kind: "chat" as const,
      name: m.name,
      model: m.model,
      roleLabel: m.roleLabel,
      vision: m.vision,
      pdf: m.pdf,
      structured: m.structured,
      connected: m.connected,
    })),
    ...(catalogData?.imageModels || []).map((m) => ({
      key: `image:${m.id}`,
      kind: "image" as const,
      name: m.name,
      model: m.model,
      reference: m.reference,
      aspects: m.aspects,
    })),
  ].filter((row) => {
    if (catalogType !== "all" && row.kind !== catalogType) return false;
    const kw = catalogSearch.trim().toLowerCase();
    if (!kw) return true;
    return `${row.name} ${row.model}`.toLowerCase().includes(kw);
  });

  return (
    <Space direction="vertical" size="small" style={{ width: "100%" }}>
      <Card size="small" title="OpenRouter 共享连接" style={{ maxWidth: 640 }}>
        <div className="ai-connection-settings">
          <QueryState error={q.error} reload={() => q.refetch()} />
          <p className="ai-connection-hint">
            小序、团队、经营分析及商品资料等功能共用。
          </p>
          <Form
            form={form}
            layout="vertical"
            onFinish={save}
            initialValues={{ enabled: false }}
            disabled={busy || q.isFetching || !settings}
          >
            <Form.Item
              name="apiKey"
              label="API Key"
              extra={
                settings?.apiKeyConfigured
                  ? "密钥已加密保存，留空保留。"
                  : "密钥将加密保存，不会回显。"
              }
            >
              <Input.Password
                autoComplete="new-password"
                placeholder={
                  settings?.apiKeyConfigured
                    ? "已配置，留空保留"
                    : "输入 OpenRouter API Key"
                }
              />
            </Form.Item>
            <div className="ai-connection-state">
              <label htmlFor="enabled">启用连接</label>
              <Form.Item name="enabled" valuePropName="checked" noStyle>
                <Switch aria-label="启用连接" />
              </Form.Item>
              {settings && (
                <Tag color={settings.enabled && settings.verifiedAt ? "green" : "default"}>
                  {!settings.enabled
                    ? "已关闭"
                    : settings.verifiedAt
                      ? "连接已验证"
                      : "待验证"}
                </Tag>
              )}
            </div>
            {!settings?.encryptionReady && settings && (
              <Alert
                type="warning"
                title="服务器凭据加密密钥待配置，暂时不能保存 API Key"
              />
            )}
            {settings?.errorNote && (
              <Alert type="error" title={settings.errorNote} />
            )}
            <p className="ai-connection-hint">
              验证使用经营分析的当前模型，会产生少量用量。
            </p>
            <div className="ai-connection-actions">
              {settings?.apiKeyConfigured && (
                <Button type="text" danger onClick={clear}>
                  清除密钥
                </Button>
              )}
              <Button type="primary" htmlType="submit" loading={busy}>
                {enabled ? "保存并验证" : "保存"}
              </Button>
            </div>
          </Form>
        </div>
      </Card>

      <Card
        size="small"
        title="OpenRouter 可用模型列表"
        extra={
          <Button
            size="small"
            icon={<ReloadOutlined />}
            loading={syncingCatalog}
            onClick={() => void syncOpenRouterCatalog()}
          >
            同步目录
          </Button>
        }
      >
        <Space direction="vertical" size="small" style={{ width: "100%" }}>
          <Space wrap style={{ width: "100%", justifyContent: "space-between" }}>
            <Space wrap>
              <Input
                aria-label="搜索 OpenRouter 模型"
                allowClear
                prefix={<SearchOutlined />}
                placeholder="搜索模型名称或 ID"
                style={{ width: 240 }}
                value={catalogSearch}
                onChange={(e) => setCatalogSearch(e.target.value)}
              />
              <Segmented
                value={catalogType}
                onChange={(v) => setCatalogType(v as "all" | "chat" | "image")}
                options={[
                  {
                    value: "all",
                    label: `全部 (${(catalogData?.chatModels.length || 0) + (catalogData?.imageModels.length || 0)})`,
                  },
                  {
                    value: "chat",
                    label: `聊天多模态 (${catalogData?.chatModels.length || 0})`,
                  },
                  {
                    value: "image",
                    label: `图像创作 (${catalogData?.imageModels.length || 0})`,
                  },
                ]}
              />
            </Space>
            {catalogData?.fetchedAt && (
              <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                目录拉取：
                {new Date(catalogData.fetchedAt).toLocaleString("zh-CN")}
              </Typography.Text>
            )}
          </Space>
          <QueryState
            error={catalogQuery.error}
            reload={() => catalogQuery.refetch()}
          />
          <Table<OpenRouterRow>
            size="small"
            rowKey="key"
            loading={catalogQuery.isFetching}
            pagination={{ pageSize: 10, hideOnSinglePage: true }}
            dataSource={rows}
            columns={[
              {
                title: "模型",
                render: (_, r) => (
                  <Space direction="vertical" size={0}>
                    <strong>{r.name}</strong>
                    <Typography.Text
                      type="secondary"
                      code
                      style={{ fontSize: 11 }}
                    >
                      {r.model}
                    </Typography.Text>
                  </Space>
                ),
              },
              {
                title: "分类",
                width: 96,
                render: (_, r) => (
                  <Tag color={r.kind === "chat" ? "blue" : "purple"}>
                    {r.kind === "chat" ? "聊天多模态" : "图像创作"}
                  </Tag>
                ),
              },
              {
                title: "支持能力",
                render: (_, r) =>
                  r.kind === "chat" ? (
                    <Space size={4} wrap>
                      {r.vision && <Tag>识图</Tag>}
                      {r.pdf && <Tag>PDF</Tag>}
                      {r.structured && <Tag>结构化</Tag>}
                      {!r.vision && !r.pdf && !r.structured && <Tag>文字</Tag>}
                    </Space>
                  ) : (
                    <Space size={4} wrap>
                      {r.reference && <Tag>参考图</Tag>}
                      <Tag>{r.aspects.length} 种画幅</Tag>
                    </Space>
                  ),
              },
              {
                title: "接通状态",
                width: 120,
                render: (_, r) =>
                  r.kind === "chat" ? (
                    r.connected ? (
                      <Tag color="green">已接通</Tag>
                    ) : (
                      <Tag>待调用验证</Tag>
                    )
                  ) : settings?.enabled && settings?.verifiedAt ? (
                    <Tag color="blue">随共享连接可用</Tag>
                  ) : (
                    <Tag>待启用共享连接</Tag>
                  ),
              },
            ]}
          />
          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
            同步目录仅拉取 OpenRouter 最新公开模型列表，不消耗额度；具体功能默认模型请在左侧主表「正在使用的模型」下拉切换。
          </Typography.Text>
        </Space>
      </Card>
    </Space>
  );
}

export function CompassAISettingsPage() {
  const user = useUser();
  if (
    !user.roleCodes?.includes("SUPER_ADMIN") ||
    !user.permissions.includes("analytics.manage")
  )
    return <Alert type="warning" title="仅超级管理员可以配置 AI 模型" />;
  return <AiModelManagementPage connections={<SettingsForm />} />;
}
