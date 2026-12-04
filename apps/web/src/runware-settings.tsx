import { useState } from "react";
import {
  Alert,
  App,
  Button,
  Input,
  Segmented,
  Switch,
  Table,
  Tag,
} from "antd";
import {
  ExportOutlined,
  ReloadOutlined,
  SearchOutlined,
} from "@ant-design/icons";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  runwareAllowedModels,
  type RunwareAllowedPlatform,
  type RunwareCatalogModel,
  type RunwareStatus,
} from "../../../packages/contracts/src/runware";
import { api } from "./api";
import { QueryState } from "./shared";

const PLATFORM_LABELS: Record<RunwareAllowedPlatform, string> = {
  gemini: "Google",
  anthropic: "Anthropic",
  openai: "OpenAI",
  deepseek: "DeepSeek",
};

export function RunwareSettings({ saved }: { saved: () => void }) {
  const client = useQueryClient();
  const q = useQuery({
    queryKey: ["runware-settings"],
    queryFn: async () =>
      (await api("/ai-model-management/runware")).data as RunwareStatus,
  });

  const refetchAll = async () => {
    await Promise.all([
      q.refetch(),
      client.invalidateQueries({ queryKey: ["ai-model-management"] }),
      client.invalidateQueries({ queryKey: ["smart-models"] }),
      client.invalidateQueries({ queryKey: ["assistant-capabilities"] }),
      client.invalidateQueries({ queryKey: ["employee-catalog"] }),
    ]);
    saved();
  };

  return (
    <>
      <QueryState error={q.error} reload={() => q.refetch()} />
      {q.data && (
        <Connection
          key={`${q.data.version}:${q.data.verifiedAt || ""}`}
          value={q.data}
          saved={refetchAll}
        />
      )}
    </>
  );
}

function Connection({
  value,
  saved,
}: {
  value: RunwareStatus;
  saved: () => Promise<void>;
}) {
  const { message, modal } = App.useApp();
  const [key, setKey] = useState("");
  const [enabled, setEnabled] = useState(value.enabled);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [testingModel, setTestingModel] = useState<string>();
  const [search, setSearch] = useState("");
  const [platformFilter, setPlatformFilter] = useState<
    "all" | RunwareAllowedPlatform
  >("all");
  const [statusFilter, setStatusFilter] = useState<
    "all" | "verified" | "pending"
  >("all");

  const save = async (clearKey = false) => {
    setBusy(true);
    try {
      await api("/ai-model-management/runware", "POST", {
        version: value.version,
        enabled: clearKey ? false : enabled,
        apiKey: clearKey ? "" : key.trim(),
        clearKey,
      });
      await saved();
      message.success(
        clearKey
          ? "已清除 Runware API Key"
          : "Runware 连接已保存，请同步模型目录",
      );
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
        await api("/ai-model-management/runware/sync", "POST", {}, undefined, {
          readTimeoutMs: 60000,
        })
      ).data as RunwareStatus;
      await saved();
      message.success(
        `已同步 Runware 限定目录（命中 ${synced.models.length}/${runwareAllowedModels.length} 个指定模型）`,
      );
    } catch (e) {
      message.error((e as Error).message);
      await saved();
    } finally {
      setBusy(false);
    }
  };

  const verifyModel = async (model: string) => {
    setBusy(true);
    setTestingModel(model);
    try {
      await api("/ai-model-management/runware/test", "POST", { model });
      await saved();
      message.success(`${model} 已通过 Runware 连通与权限验证`);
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
      if (platformFilter !== "all" && m.platform !== platformFilter)
        return false;
      if (statusFilter === "verified" && !m.verifiedAt) return false;
      if (statusFilter === "pending" && m.verifiedAt) return false;
      const kw = search.trim().toLowerCase();
      if (!kw) return true;
      return `${m.name} ${m.model} ${m.platform || ""}`
        .toLowerCase()
        .includes(kw);
    })
    .sort((a, b) => Number(!!b.verifiedAt) - Number(!!a.verifiedAt));

  const badgeTone = !value.enabled
    ? "is-muted"
    : value.verifiedAt && !dirty
      ? "is-ok"
      : "is-info";
  const badgeText = !value.enabled
    ? "已关闭"
    : value.verifiedAt && !dirty
      ? "连接已验证"
      : "待同步验证";

  return (
    <div className="ai-conn-stack">
      <section className="ai-conn-section" aria-label="Runware 供应商连接配置">
        <div className="ai-conn-head">
          <div className="ai-conn-title-group">
            <h3 className="ai-conn-title">Runware 连接</h3>
            <span className={`ai-conn-badge ${badgeTone}`}>{badgeText}</span>
          </div>
          <div className="ai-conn-head-actions">
            <a
              href={value.apiKeysUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="ai-conn-meta"
            >
              获取 Runware API Key <ExportOutlined />
            </a>
            <label className="ai-conn-switch">
              <span>启用 Runware</span>
              <Switch
                size="small"
                aria-label="启用 Runware"
                checked={enabled}
                disabled={busy}
                onChange={(v) => {
                  setEnabled(v);
                  setDirty(true);
                }}
              />
            </label>
          </div>
        </div>

        <p className="ai-conn-sub">
          Runware 渠道（{value.endpoint}）严格限定只接入以下{" "}
          {runwareAllowedModels.length} 个指定聊天/编程模型：Google（Gemini 4
          Carbon / Argon / Neon / Hydrogen）、Anthropic（Claude Fable 5.2 / Opus
          5.5 / Sonnet 5.5）、OpenAI（GPT-6.2 Astra / Sol）、DeepSeek（
          DeepSeek-V4.1-Flash-1017 / DeepSeek-V4-Pro），其余模型不接入。
        </p>

        {!value.encryptionReady && (
          <Alert
            className="ai-conn-alert"
            type="error"
            showIcon
            title="服务器加密配置未就绪（缺少 COMPASS_MAIL_KEY）"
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

        <div className="ai-conn-inline-row">
          <div className="ai-conn-field">
            <label htmlFor="runware-api-key">Runware API Key</label>
            <Input.Password
              id="runware-api-key"
              value={key}
              autoComplete="new-password"
              disabled={busy}
              placeholder={
                value.apiKeyConfigured
                  ? "已加密保存，留空保留"
                  : "粘贴在 runware.ai/api-keys 创建的 API Key"
              }
              onChange={(e) => {
                setKey(e.target.value);
                setDirty(true);
              }}
            />
          </div>
          <div className="ai-conn-inline-actions">
            {value.apiKeyConfigured && (
              <Button
                type="text"
                danger
                disabled={busy || dirty}
                onClick={() =>
                  modal.confirm({
                    title: "清除 Runware API Key？",
                    content: "将关闭 Runware 模型接入并清理已保存密钥。",
                    onOk: () => save(true),
                  })
                }
              >
                清除密钥
              </Button>
            )}
            <Button
              type="primary"
              loading={busy && !testingModel}
              disabled={!value.encryptionReady || (busy && !!testingModel)}
              onClick={() => void save(false)}
            >
              保存连接
            </Button>
          </div>
        </div>

        <div className="ai-conn-footer">
          <span className="ai-conn-footer-note">
            密钥使用 AES-256-GCM 加密保存在服务器，不向前端回显；保存后点击下方「同步目录」仅拉取上述{" "}
            {runwareAllowedModels.length} 个指定模型。
          </span>
        </div>
      </section>

      <section className="ai-conn-section" aria-label="Runware 限定模型目录">
        <div className="ai-conn-head">
          <div className="ai-conn-title-group">
            <h3 className="ai-conn-title">Runware 指定接入模型</h3>
            <span className="ai-conn-count">
              {allModels.length} / {runwareAllowedModels.length}
            </span>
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
              同步目录
            </Button>
          </div>
        </div>

        <div className="ai-catalog-toolbar">
          <Input
            aria-label="搜索 Runware 模型"
            allowClear
            prefix={<SearchOutlined />}
            placeholder="搜索模型名称或 ID（如 carbon / fable / 6.2 / deepseek）"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <Segmented
            size="small"
            value={platformFilter}
            onChange={(v) =>
              setPlatformFilter(v as "all" | RunwareAllowedPlatform)
            }
            options={[
              { value: "all", label: `全部 (${allModels.length})` },
              {
                value: "gemini",
                label: `Google (${allModels.filter((m) => m.platform === "gemini").length})`,
              },
              {
                value: "anthropic",
                label: `Anthropic (${allModels.filter((m) => m.platform === "anthropic").length})`,
              },
              {
                value: "openai",
                label: `OpenAI (${allModels.filter((m) => m.platform === "openai").length})`,
              },
              {
                value: "deepseek",
                label: `DeepSeek (${allModels.filter((m) => m.platform === "deepseek").length})`,
              },
            ]}
          />
          <Segmented
            size="small"
            value={statusFilter}
            onChange={(v) =>
              setStatusFilter(v as "all" | "verified" | "pending")
            }
            options={[
              { value: "all", label: "全部状态" },
              { value: "verified", label: `已验证 (${verifiedCount})` },
              { value: "pending", label: `待验证 (${pendingCount})` },
            ]}
          />
        </div>

        <Table<RunwareCatalogModel>
          className="ai-catalog-table"
          size="small"
          rowKey="model"
          pagination={false}
          dataSource={visibleModels}
          columns={[
            {
              title: "模型 / Runware ID",
              render: (_, m) => (
                <div className="ai-model-cell">
                  <span className="ai-model-name">{m.name}</span>
                  <span className="ai-model-id">{m.model}</span>
                </div>
              ),
            },
            {
              title: "所属平台",
              width: 112,
              render: (_, m) =>
                m.platform &&
                m.platform in PLATFORM_LABELS ? (
                  <Tag>{PLATFORM_LABELS[m.platform as RunwareAllowedPlatform]}</Tag>
                ) : (
                  <Tag>聊天/编程</Tag>
                ),
            },
            {
              title: "支持能力",
              render: (_, m) => (
                <div className="ai-cap-list">
                  {m.isCodingStrong && (
                    <span className="ai-cap-pill">强推理/编程</span>
                  )}
                  {m.vision && <span className="ai-cap-pill">识图</span>}
                  {m.tools && <span className="ai-cap-pill">工具</span>}
                  {m.structured && <span className="ai-cap-pill">结构化</span>}
                </div>
              ),
            },
            {
              title: "状态",
              width: 116,
              render: (_, m) =>
                m.verifiedAt ? (
                  <span className="ai-status-dot is-ok">
                    已验证
                    {m.lastLatencyMs ? ` · ${m.lastLatencyMs}ms` : ""}
                  </span>
                ) : m.badges?.includes("预置接入") ? (
                  <span className="ai-status-dot">预置待验证</span>
                ) : (
                  <span className="ai-status-dot">随目录可用</span>
                ),
            },
            {
              title: "操作",
              width: 112,
              align: "right",
              render: (_, m) => (
                <Button
                  size="small"
                  loading={testingModel === m.model}
                  disabled={!readyForRequests || (busy && testingModel !== m.model)}
                  onClick={() => void verifyModel(m.model)}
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
