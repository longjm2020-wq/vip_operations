import { useEffect, useState } from "react";
import {
  Alert,
  App,
  Button,
  Form,
  Input,
  Segmented,
  Switch,
  Table,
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
  const chatModels = Array.isArray(catalogData?.chatModels)
    ? catalogData.chatModels
    : [];
  const imageModels = Array.isArray(catalogData?.imageModels)
    ? catalogData.imageModels
    : [];
  const rows: OpenRouterRow[] = [
    ...chatModels.map((m) => ({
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
    ...imageModels.map((m) => ({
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

  const statusText = !settings
    ? ""
    : !settings.enabled
      ? "已关闭"
      : settings.verifiedAt
        ? "连接已验证"
        : "待验证";
  const statusTone = !settings?.enabled
    ? "is-muted"
    : settings.verifiedAt
      ? "is-ok"
      : "is-info";

  return (
    <div className="ai-conn-stack">
      <section className="ai-conn-section" aria-label="OpenRouter 共享连接配置">
        <Form
          form={form}
          layout="vertical"
          onFinish={save}
          initialValues={{ enabled: false }}
          disabled={busy || q.isFetching || !settings}
        >
          <div className="ai-conn-head">
            <div className="ai-conn-title-group">
              <h3 className="ai-conn-title">OpenRouter 共享连接</h3>
              {settings && (
                <span className={`ai-conn-badge ${statusTone}`}>{statusText}</span>
              )}
            </div>
            <label className="ai-conn-switch">
              <span>启用连接</span>
              <Form.Item name="enabled" valuePropName="checked" noStyle>
                <Switch size="small" aria-label="启用连接" />
              </Form.Item>
            </label>
          </div>
          <p className="ai-conn-sub">
            小序、团队、经营分析及商品资料等功能共用此连接。
          </p>

          <QueryState error={q.error} reload={() => q.refetch()} />
          {!settings?.encryptionReady && settings && (
            <Alert
              className="ai-conn-alert"
              type="warning"
              showIcon
              title="服务器凭据加密密钥待配置，暂时不能保存 API Key"
            />
          )}
          {settings?.errorNote && (
            <Alert className="ai-conn-alert" type="error" showIcon title={settings.errorNote} />
          )}

          <div className="ai-conn-inline-row">
            <div className="ai-conn-field">
              <Form.Item name="apiKey" label="API Key">
                <Input.Password
                  autoComplete="new-password"
                  placeholder={
                    settings?.apiKeyConfigured
                      ? "已加密保存，留空保留"
                      : "输入 OpenRouter API Key"
                  }
                />
              </Form.Item>
            </div>
            <div className="ai-conn-inline-actions">
              {settings?.apiKeyConfigured && (
                <Button type="text" danger onClick={clear}>
                  清除密钥
                </Button>
              )}
              <Button type="primary" htmlType="submit" loading={busy}>
                {enabled ? "保存并验证" : "保存"}
              </Button>
            </div>
          </div>
        </Form>

        <div className="ai-conn-footer">
          <span className="ai-conn-footer-note">
            密钥加密保存不回显，留空保留 · 验证使用经营分析当前模型，会消耗少量用量。
          </span>
        </div>
      </section>

      <section className="ai-conn-section" aria-label="OpenRouter 可用模型列表">
        <div className="ai-conn-head">
          <div className="ai-conn-title-group">
            <h3 className="ai-conn-title">OpenRouter 可用模型</h3>
            <span className="ai-conn-count">
              {chatModels.length + imageModels.length}
            </span>
          </div>
          <div className="ai-conn-head-actions">
            {catalogData?.fetchedAt && (
              <span className="ai-conn-meta">
                同步于 {new Date(catalogData.fetchedAt).toLocaleString("zh-CN")}
              </span>
            )}
            <Button
              size="small"
              icon={<ReloadOutlined />}
              loading={syncingCatalog}
              onClick={() => void syncOpenRouterCatalog()}
            >
              同步目录
            </Button>
          </div>
        </div>

        <div className="ai-catalog-toolbar">
          <Input
            aria-label="搜索 OpenRouter 模型"
            allowClear
            prefix={<SearchOutlined />}
            placeholder="搜索模型名称或 ID"
            value={catalogSearch}
            onChange={(e) => setCatalogSearch(e.target.value)}
          />
          <Segmented
            size="small"
            value={catalogType}
            onChange={(v) => setCatalogType(v as "all" | "chat" | "image")}
            options={[
              {
                value: "all",
                label: `全部 (${chatModels.length + imageModels.length})`,
              },
              {
                value: "chat",
                label: `聊天多模态 (${chatModels.length})`,
              },
              {
                value: "image",
                label: `图像创作 (${imageModels.length})`,
              },
            ]}
          />
        </div>

        <QueryState
          error={catalogQuery.error}
          reload={() => catalogQuery.refetch()}
        />
        <Table<OpenRouterRow>
          className="ai-catalog-table"
          size="small"
          rowKey="key"
          loading={catalogQuery.isFetching}
          pagination={{ pageSize: 10, hideOnSinglePage: true }}
          dataSource={rows}
          columns={[
            {
              title: "模型",
              render: (_, r) => (
                <div className="ai-model-cell">
                  <span className="ai-model-name">{r.name}</span>
                  <span className="ai-model-id">{r.model}</span>
                </div>
              ),
            },
            {
              title: "分类",
              width: 104,
              render: (_, r) => (
                <span
                  className={`ai-kind-pill ${r.kind === "chat" ? "is-chat" : "is-image"}`}
                >
                  {r.kind === "chat" ? "聊天多模态" : "图像创作"}
                </span>
              ),
            },
            {
              title: "支持能力",
              render: (_, r) =>
                r.kind === "chat" ? (
                  <div className="ai-cap-list">
                    {r.vision && <span className="ai-cap-pill">识图</span>}
                    {r.pdf && <span className="ai-cap-pill">PDF</span>}
                    {r.structured && <span className="ai-cap-pill">结构化</span>}
                    {!r.vision && !r.pdf && !r.structured && (
                      <span className="ai-cap-pill">文字</span>
                    )}
                  </div>
                ) : (
                  <div className="ai-cap-list">
                    {r.reference && <span className="ai-cap-pill">参考图</span>}
                    <span className="ai-cap-pill">{r.aspects.length} 种画幅</span>
                  </div>
                ),
            },
            {
              title: "接通状态",
              width: 128,
              render: (_, r) =>
                r.kind === "chat" ? (
                  r.connected ? (
                    <span className="ai-status-dot is-ok">已接通</span>
                  ) : (
                    <span className="ai-status-dot">待调用验证</span>
                  )
                ) : settings?.enabled && settings?.verifiedAt ? (
                  <span className="ai-status-dot is-info">随共享连接可用</span>
                ) : (
                  <span className="ai-status-dot">待启用共享连接</span>
                ),
            },
          ]}
        />
        <div className="ai-catalog-note">
          同步目录不消耗额度；具体功能默认模型请在左侧主表「正在使用的模型」下拉切换。
        </div>
      </section>
    </div>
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
