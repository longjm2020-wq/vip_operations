import { useEffect, useMemo, useState } from "react";
import {
  Alert,
  App,
  Button,
  Input,
  Select,
  Space,
  Switch,
  Table,
  Tag,
  Typography,
} from "antd";
import {
  CheckCircleOutlined,
  SafetyCertificateOutlined,
  ThunderboltOutlined,
} from "@ant-design/icons";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  aihubmixAllowedModels,
  isAiHubMixBaseUrl,
  isAiHubMixDecisionModel,
  smartCategoryLabels,
  type RelayStationModel,
  type RelayStationView,
  type SmartModelsOverview,
} from "../../../packages/contracts/src/smart-models";
import { api } from "./api";
import { QueryState } from "./shared";
import {
  ChannelHeader,
  ChannelPanel,
  ChannelSection,
  ChannelStatusPill,
} from "./ai-channel-shell";

const AIHUBMIX_DEFAULT_URL = "https://aihubmix.com/v1";
const AIHUBMIX_KEYS_URL = "https://console.aihubmix.com/token";

type DisplayModelRow = {
  model: string;
  name: string;
  category: RelayStationModel["category"];
  vision: boolean;
  tools: boolean;
  structured: boolean;
  verifiedAt?: string | null;
  lastLatencyMs?: number | null;
  synced: boolean;
};

/**
 * AiHubMix 独立算力渠道面板
 * 与 AgentAI、三宝影像工坊保持完全一致的头部、连接凭据条与模型目录布局。
 */
export function AiHubMixSettings({
  onApplied,
  onOpenSmart,
}: {
  onApplied?: () => void;
  onOpenSmart?: () => void;
}) {
  const client = useQueryClient();
  const q = useQuery({
    queryKey: ["smart-models"],
    queryFn: async () =>
      (await api("/ai-model-management/smart")).data as SmartModelsOverview,
  });

  const reload = async () => {
    await Promise.all([
      q.refetch(),
      client.invalidateQueries({ queryKey: ["ai-model-management"] }),
      client.invalidateQueries({ queryKey: ["assistant-picker-config"] }),
      client.invalidateQueries({ queryKey: ["assistant-capabilities"] }),
      client.invalidateQueries({ queryKey: ["employee-catalog"] }),
    ]);
    onApplied?.();
  };

  const station = useMemo(
    () => q.data?.stations.find((st) => isAiHubMixBaseUrl(st.baseUrl)),
    [q.data?.stations],
  );

  return (
    <>
      <QueryState error={q.error} reload={() => q.refetch()} />
      {q.data && (
        <AiHubMixConnection
          station={station}
          encryptionReady={q.data.encryptionReady}
          onOpenSmart={onOpenSmart}
          reload={reload}
        />
      )}
    </>
  );
}

function AiHubMixConnection({
  station,
  encryptionReady,
  onOpenSmart,
  reload,
}: {
  station?: RelayStationView;
  encryptionReady: boolean;
  onOpenSmart?: () => void;
  reload: () => Promise<void>;
}) {
  const { message, modal } = App.useApp();
  const [key, setKey] = useState("");
  const [enabled, setEnabled] = useState(station?.enabled ?? true);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState("");
  const [search, setSearch] = useState("");
  const [verifyFilter, setVerifyFilter] = useState<"all" | "verified" | "pending">(
    "all",
  );

  useEffect(() => {
    setEnabled(station?.enabled ?? true);
    setDirty(false);
  }, [station?.id, station?.version, station?.enabled]);

  const run = async (
    tag: string,
    op: () => Promise<unknown>,
    okMsg: string,
  ) => {
    setBusy(tag);
    try {
      await op();
      await reload();
      if (okMsg) message.success(okMsg);
    } catch (e) {
      message.error((e as Error).message);
      await reload();
    } finally {
      setBusy("");
    }
  };

  const save = (clearKey = false) => {
    if (!station && !clearKey && !key.trim()) {
      message.warning("请先填写 AiHubMix API Key");
      return;
    }
    return run(
      "save",
      async () => {
        const res = (
          await api("/ai-model-management/smart/stations", "POST", {
            ...(station ? { id: station.id, version: station.version } : {}),
            name: station?.name || "AiHubMix",
            baseUrl: station?.baseUrl || AIHUBMIX_DEFAULT_URL,
            protocol: "openai",
            enabled: clearKey ? false : enabled,
            ...(clearKey
              ? { clearKey: true, apiKey: "" }
              : key.trim()
                ? { apiKey: key.trim() }
                : {}),
          })
        ).data as RelayStationView;
        // 首次接入并保存有效密钥时，自动同步精选模型目录
        if (!station && !clearKey && res?.id) {
          await api(
            `/ai-model-management/smart/stations/${res.id}/sync`,
            "POST",
            {},
            undefined,
            { readTimeoutMs: 60000 },
          );
        }
        setKey("");
        setDirty(false);
      },
      clearKey
        ? "AiHubMix 密钥已清除并停用"
        : station
          ? "连接已保存"
          : `AiHubMix 已接入并同步 ${aihubmixAllowedModels.length} 款模型目录`,
    );
  };

  const syncCatalog = () => {
    if (!station) return;
    void run(
      "sync",
      () =>
        api(
          `/ai-model-management/smart/stations/${station.id}/sync`,
          "POST",
          {},
          undefined,
          { readTimeoutMs: 60000 },
        ),
      "AiHubMix 模型目录已同步",
    );
  };

  const probeAll = () => {
    if (!station) return;
    void run(
      "probe-all",
      async () => {
        const res = (
          await api(
            `/ai-model-management/smart/stations/${station.id}/probe-all`,
            "POST",
            {},
            undefined,
            { readTimeoutMs: 180000 },
          )
        ).data as { total: number; succeeded: number; failed: number };
        if (res.failed === 0) {
          message.success(
            `AiHubMix 批量测速完成：全部 ${res.succeeded}/${res.total} 款模型已验证通过`,
          );
        } else if (res.succeeded > 0) {
          message.warning(
            `AiHubMix 批量测速完成：${res.succeeded} 款通过，${res.failed} 款未通过`,
          );
        } else {
          message.error(
            `AiHubMix 批量测速均未通过（${res.failed} 款），请检查密钥或账户余额`,
          );
        }
      },
      "",
    );
  };

  const setPrimary = () => {
    if (!station) return;
    void run(
      "set-primary",
      async () => {
        const res = (
          await api(
            `/ai-model-management/smart/stations/${station.id}/set-primary`,
            "POST",
            {},
            undefined,
            { readTimeoutMs: 60000 },
          )
        ).data as { applied: Array<{ feature: string }> };
        message.success(
          `已将全站 ${res.applied.length} 项主力聊天推理功能切换为 AiHubMix 渠道`,
        );
      },
      "",
    );
  };

  const allModels: DisplayModelRow[] = useMemo(() => {
    if (station && station.models.length > 0) {
      return station.models.map((m) => ({
        model: m.model,
        name: m.name,
        category: m.category,
        vision: m.vision,
        tools: m.tools,
        structured: m.structured,
        verifiedAt: m.verifiedAt,
        lastLatencyMs: m.lastLatencyMs,
        synced: true,
      }));
    }
    return aihubmixAllowedModels.map((spec) => ({
      model: spec.model,
      name: spec.name,
      category: spec.category,
      vision: spec.vision,
      tools: spec.tools,
      structured: spec.structured,
      verifiedAt: null,
      lastLatencyMs: null,
      synced: false,
    }));
  }, [station]);

  const rows = useMemo(() => {
    const q = search.trim().toLowerCase();
    return allModels.filter((m) => {
      if (verifyFilter === "verified" && !m.verifiedAt) return false;
      if (verifyFilter === "pending" && m.verifiedAt) return false;
      if (!q) return true;
      return `${m.name} ${m.model}`.toLowerCase().includes(q);
    });
  }, [allModels, search, verifyFilter]);

  const verifiedCount = allModels.filter((m) => Boolean(m.verifiedAt)).length;
  const verifiedChatCount = allModels.filter(
    (m) => m.category === "chat" && Boolean(m.verifiedAt),
  ).length;
  const hasProbeableModel = Boolean(
    station &&
      station.models.some(
        (m) => m.category === "chat" || isAiHubMixDecisionModel(m.model),
      ),
  );
  const ready = Boolean(
    !dirty &&
      station &&
      station.enabled &&
      station.apiKeyConfigured &&
      encryptionReady,
  );

  const statusTone = station?.errorNote
    ? "error"
    : station?.enabled && station.catalogAt && !dirty
      ? "ok"
      : station?.enabled && station.apiKeyConfigured
        ? "info"
        : "idle";
  const statusText = station?.errorNote
    ? "连接异常"
    : station?.enabled && station.catalogAt && !dirty
      ? `已接通 · ${station.modelCount} 模型`
      : station?.enabled && station.apiKeyConfigured
        ? "待同步目录"
        : "未启用";

  return (
    <ChannelPanel>
      <ChannelHeader
        title="AiHubMix"
        status={<ChannelStatusPill tone={statusTone}>{statusText}</ChannelStatusPill>}
        subtitle={
          <>
            <code className="ai-ch-endpoint">
              {station?.baseUrl || AIHUBMIX_DEFAULT_URL}
            </code>
            <a
              className="ai-ch-ext-link"
              href={AIHUBMIX_KEYS_URL}
              target="_blank"
              rel="noopener noreferrer"
            >
              管理 API Key
            </a>
            {onOpenSmart && (
              <Button
                type="link"
                size="small"
                style={{ padding: 0, height: "auto", fontSize: 12 }}
                onClick={onOpenSmart}
              >
                其他中转站与智选路由
              </Button>
            )}
          </>
        }
        extra={
          <>
            <label className="ai-ch-switch-toggle">
              <span>启用</span>
              <Switch
                size="small"
                aria-label="启用 AiHubMix"
                checked={enabled}
                disabled={!!busy}
                onChange={(v) => {
                  setEnabled(v);
                  setDirty(true);
                }}
              />
            </label>
            <Button
              size="small"
              icon={<ThunderboltOutlined />}
              loading={busy === "probe-all"}
              disabled={!!busy || !ready || !hasProbeableModel}
              onClick={probeAll}
            >
              批量测速
            </Button>
            <Button
              size="small"
              icon={<SafetyCertificateOutlined />}
              loading={busy === "set-primary"}
              disabled={!!busy || !ready || verifiedChatCount === 0}
              onClick={setPrimary}
            >
              设为聊天主力
            </Button>
            <Button
              size="small"
              loading={busy === "sync"}
              disabled={!!busy || !ready}
              onClick={syncCatalog}
            >
              同步模型目录
            </Button>
          </>
        }
      />

      {!encryptionReady && (
        <Alert
          type="error"
          showIcon
          title="服务器加密配置未就绪（需配置 COMPASS_MAIL_KEY）"
        />
      )}
      {station?.errorNote && (
        <Alert type="error" showIcon title={station.errorNote} />
      )}

      <ChannelSection
        surface="subtle"
        title="连接凭据"
        description="精准同步 4 款前沿对话/推理模型与 1 款专用决策路由模型，密钥在服务器加密保存"
      >
        <div className="ai-ch-key-bar">
          <label
            htmlFor="aihubmix-api-key"
            className="ai-ch-field-label"
            style={{ whiteSpace: "nowrap" }}
          >
            API Key
          </label>
          <Input.Password
            id="aihubmix-api-key"
            className="ai-ch-key-input"
            autoComplete="new-password"
            value={key}
            disabled={!!busy}
            placeholder={
              station?.apiKeyConfigured
                ? "已加密保存，留空保留"
                : "粘贴 AiHubMix API Key"
            }
            onChange={(e) => {
              setKey(e.target.value);
              setDirty(true);
            }}
          />
          <Button
            type="primary"
            loading={busy === "save"}
            disabled={!!busy || !encryptionReady}
            onClick={() => void save()}
          >
            保存连接
          </Button>
          {station?.apiKeyConfigured && (
            <Button
              danger
              disabled={!!busy || dirty}
              onClick={() =>
                modal.confirm({
                  title: "清除 AiHubMix 密钥？",
                  content: "清除后将停用 AiHubMix 模型来源。",
                  onOk: () => save(true),
                })
              }
            >
              清除密钥
            </Button>
          )}
        </div>
        <div className="ai-ch-meta-line">
          {station?.catalogAt
            ? `已验证 ${verifiedCount}/${allModels.length} 款模型 · 最近同步：${new Date(station.catalogAt).toLocaleString("zh-CN")}`
            : `保存密钥后自动同步 ${aihubmixAllowedModels.length} 款精选模型，点击「批量测速」即可启用至全站对话、AI 员工与智能决策路由`}
        </div>
      </ChannelSection>

      <ChannelSection
        title={`可用模型 (${rows.length})`}
        description="对话模型测速通过后自动进入小序对话与 AI 员工路由；Gemini Decision 2 走专用 Decisions 端点负责毫秒级自动选型"
        extra={
          <Space wrap size={8}>
            <Input
              aria-label="搜索 AiHubMix 模型"
              allowClear
              size="small"
              placeholder="搜索模型名称或 ID"
              style={{ width: 200 }}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            <Select
              aria-label="筛选验证状态"
              size="small"
              value={verifyFilter}
              onChange={setVerifyFilter}
              style={{ width: 112 }}
              options={[
                { value: "all", label: "全部状态" },
                { value: "verified", label: "已验证" },
                { value: "pending", label: "待验证" },
              ]}
            />
          </Space>
        }
      >
        <div className="ai-ch-table-wrap">
          <Table<DisplayModelRow>
            size="small"
            rowKey="model"
            dataSource={rows}
            pagination={false}
            scroll={{ x: 640 }}
            columns={[
              {
                title: "模型",
                dataIndex: "name",
                render: (_, m) => (
                  <div>
                    <div className="ai-ch-model-name">{m.name}</div>
                    <div className="ai-ch-model-id">{m.model}</div>
                    <div className="ai-ch-tag-row">
                      {isAiHubMixDecisionModel(m.model) ? (
                        <>
                          <Tag color="blue">决策路由</Tag>
                          <Tag>0输出Token</Tag>
                        </>
                      ) : (
                        <Tag>{smartCategoryLabels[m.category]}</Tag>
                      )}
                      {m.vision && <Tag>识图</Tag>}
                      {m.tools && <Tag>工具</Tag>}
                      {m.structured && <Tag>结构化</Tag>}
                    </div>
                  </div>
                ),
              },
              {
                title: "验证状态",
                width: 180,
                render: (_, m) =>
                  !m.synced ? (
                    <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                      待同步目录
                    </Typography.Text>
                  ) : m.verifiedAt ? (
                    <Space orientation="vertical" size={2}>
                      <Tag
                        icon={<CheckCircleOutlined />}
                        color="green"
                        style={{ marginInlineEnd: 0 }}
                      >
                        已验证
                      </Tag>
                      {m.lastLatencyMs ? (
                        <Typography.Text
                          type="secondary"
                          style={{ fontSize: 11 }}
                        >
                          实测延迟 {(m.lastLatencyMs / 1000).toFixed(2)}s
                        </Typography.Text>
                      ) : null}
                    </Space>
                  ) : (
                    <Tag style={{ marginInlineEnd: 0 }}>待验证</Tag>
                  ),
              },
              {
                title: "操作",
                width: 120,
                align: "right",
                render: (_, m) =>
                  station &&
                  m.synced &&
                  (m.category === "chat" || isAiHubMixDecisionModel(m.model)) ? (
                    <Button
                      size="small"
                      loading={busy === `probe-${m.model}`}
                      disabled={!!busy || !ready}
                      onClick={() =>
                        void run(
                          `probe-${m.model}`,
                          () =>
                            api(
                              `/ai-model-management/smart/stations/${station.id}/probe`,
                              "POST",
                              { model: m.model },
                              undefined,
                              { readTimeoutMs: 50000 },
                            ),
                          `${m.name} 测速验证通过`,
                        )
                      }
                    >
                      {m.verifiedAt ? "重新测速" : "测速验证"}
                    </Button>
                  ) : (
                    <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                      —
                    </Typography.Text>
                  ),
              },
            ]}
          />
        </div>
      </ChannelSection>
    </ChannelPanel>
  );
}
