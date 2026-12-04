import { useState } from "react";
import {
  Alert,
  App,
  Button,
  Checkbox,
  Input,
  Segmented,
  Switch,
  Table,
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
    [search, setSearch] = useState(""),
    [statusFilter, setStatusFilter] = useState<"all" | "verified" | "pending">(
      "all",
    );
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
  const allModels = value.models || [];
  const verifiedCount = allModels.filter((m) => !!m.verifiedAt).length;
  const pendingCount = allModels.length - verifiedCount;
  const visibleModels = allModels
    .filter((m) => {
      if (statusFilter === "verified" && !m.verifiedAt) return false;
      if (statusFilter === "pending" && m.verifiedAt) return false;
      const kw = search.trim().toLowerCase();
      if (!kw) return true;
      return `${m.name} ${m.model}`.toLowerCase().includes(kw);
    })
    .sort((a, b) => Number(!!b.verifiedAt) - Number(!!a.verifiedAt));
  const verified = !!value.verifiedAt && !dirty;

  return (
    <div className="ai-conn-stack">
      <section className="ai-conn-section" aria-label="百炼北京聊天连接配置">
        <div className="ai-conn-head">
          <div className="ai-conn-title-group">
            <h3 className="ai-conn-title">百炼北京聊天连接</h3>
            <span className={`ai-conn-badge ${verified ? "is-ok" : "is-info"}`}>
              {verified ? "聊天连接已验证" : "待验证"}
            </span>
          </div>
          <label className="ai-conn-switch">
            <span>启用百炼聊天</span>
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
        </div>
        <p className="ai-conn-sub">
          默认 DeepSeek V4.1 Flash，已验证型号自动进入小序聊天菜单与模型管理，并与
          Runware 等可用渠道协同自动路由。
        </p>

        {!value.encryptionReady && (
          <Alert
            className="ai-conn-alert"
            type="error"
            showIcon
            title="服务器加密配置未就绪"
          />
        )}
        {value.errorNote && (
          <Alert
            className="ai-conn-alert"
            type="error"
            showIcon
            title={value.errorNote}
          />
        )}

        <div className="ai-conn-grid">
          <div className="ai-conn-field">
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
          </div>
          <div className="ai-conn-field">
            <label htmlFor="bailian-chat-key">百炼 API Key</label>
            <Input.Password
              id="bailian-chat-key"
              value={key}
              autoComplete="new-password"
              disabled={busy || reuse}
              placeholder={value.apiKeyConfigured ? "已加密保存，留空保留" : "sk-..."}
              onChange={(e) => {
                setKey(e.target.value);
                setDirty(true);
              }}
            />
          </div>
        </div>

        <div className="ai-conn-footer">
          <div className="ai-conn-footer-left">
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
            <span className="ai-conn-footer-note">
              密钥加密保存不回显，复用不改语音配置 · 验证会产生少量 API 用量。
            </span>
          </div>
          <div className="ai-conn-footer-actions">
            {value.apiKeyConfigured && (
              <Button
                type="text"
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
            <Button
              loading={testingModel === value.model}
              disabled={!readyForRequests || (busy && testingModel !== value.model)}
              onClick={() => void verify()}
            >
              验证 DeepSeek 连接
            </Button>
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
          </div>
        </div>
      </section>

      <section className="ai-conn-section" aria-label="百炼北京可用聊天模型列表">
        <div className="ai-conn-head">
          <div className="ai-conn-title-group">
            <h3 className="ai-conn-title">百炼北京可用聊天模型</h3>
            <span className="ai-conn-count">{allModels.length}</span>
          </div>
          <div className="ai-conn-head-actions">
            <span className="ai-conn-meta">
              {value.catalogAt
                ? `同步于 ${new Date(value.catalogAt).toLocaleString("zh-CN")}`
                : "尚未同步目录"}
            </span>
            <Button
              size="small"
              icon={<ReloadOutlined />}
              loading={busy && !testingModel}
              disabled={!readyForRequests}
              onClick={() => void syncCatalog()}
            >
              同步模型目录
            </Button>
          </div>
        </div>

        <div className="ai-catalog-toolbar">
          <Input
            aria-label="搜索百炼模型"
            allowClear
            prefix={<SearchOutlined />}
            placeholder="搜索模型名称或 ID"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <Segmented
            size="small"
            value={statusFilter}
            onChange={(v) =>
              setStatusFilter(v as "all" | "verified" | "pending")
            }
            options={[
              { value: "all", label: `全部 (${allModels.length})` },
              { value: "verified", label: `已验证 (${verifiedCount})` },
              { value: "pending", label: `待验证 (${pendingCount})` },
            ]}
          />
        </div>

        <Table<BailianChatCatalogModel>
          className="ai-catalog-table"
          size="small"
          rowKey="model"
          pagination={{ pageSize: 10, hideOnSinglePage: true }}
          dataSource={visibleModels}
          columns={[
            {
              title: "模型",
              render: (_, m) => (
                <div className="ai-model-cell">
                  <span className="ai-model-name">{m.name}</span>
                  <span className="ai-model-id">{m.model}</span>
                </div>
              ),
            },
            {
              title: "支持能力",
              render: (_, m) => (
                <div className="ai-cap-list">
                  <span className="ai-cap-pill">
                    {m.vision ? "识图" : "纯文本"}
                  </span>
                  <span className="ai-cap-pill">工具与 JSON</span>
                </div>
              ),
            },
            {
              title: "验证状态",
              width: 112,
              render: (_, m) =>
                m.verifiedAt ? (
                  <span className="ai-status-dot is-ok">已验证</span>
                ) : (
                  <span className="ai-status-dot">待验证</span>
                ),
            },
            {
              title: "操作",
              width: 116,
              align: "right",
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
      </section>
    </div>
  );
}
