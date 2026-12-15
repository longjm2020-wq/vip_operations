import { useState } from "react";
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
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  AgentAiModel,
  AgentAiStatus,
} from "../../../packages/contracts/src/agentai";
import type {
  SmartChannelOverride,
  SmartModelsOverview,
  SmartModelsSettingsState,
} from "../../../packages/contracts/src/smart-models";
import { api } from "./api";
import { QueryState } from "./shared";
import { AgentAiPrice, AgentAiPriceChannels } from "./agentai-pricing";
import {
  ChannelHeader,
  ChannelPanel,
  ChannelSection,
  ChannelStatusPill,
} from "./ai-channel-shell";

export function AgentAiSettings({
  saved,
  initialAudio = false,
  onOpenSmart,
}: {
  saved: () => void;
  initialAudio?: boolean;
  onOpenSmart?: () => void;
}) {
  const client = useQueryClient();
  const q = useQuery({
    queryKey: ["agentai-settings"],
    queryFn: async () =>
      (await api("/ai-model-management/agentai")).data as AgentAiStatus,
  });
  const smart = useQuery({
    queryKey: ["smart-models"],
    retry: false,
    queryFn: async () =>
      (await api("/ai-model-management/smart"))
        .data as SmartModelsOverview | undefined,
  });
  return (
    <>
      <QueryState error={q.error} reload={() => q.refetch()} />
      {q.data && (
        <Connection
          key={q.data.version}
          value={q.data}
          smartSettings={smart.data?.settings}
          onOpenSmart={onOpenSmart}
          onOverrideChannel={
            smart.data?.settings
              ? async (channelKey, action) => {
                  const s = smart.data!.settings;
                  const nextOverrides = [
                    ...s.channelOverrides.filter(
                      (o) => o.channelKey !== channelKey,
                    ),
                    ...(action ? [{ channelKey, action }] : []),
                  ];
                  await api("/ai-model-management/smart/policy", "POST", {
                    ...s,
                    channelOverrides: nextOverrides,
                  });
                  await client.invalidateQueries({
                    queryKey: ["smart-models"],
                  });
                }
              : undefined
          }
          initialAudio={initialAudio}
          saved={async () => {
            await q.refetch();
            await client.invalidateQueries({ queryKey: ["smart-models"] });
            saved();
          }}
        />
      )}
    </>
  );
}

function Connection({
  value,
  smartSettings,
  onOpenSmart,
  onOverrideChannel,
  saved,
  initialAudio,
}: {
  value: AgentAiStatus;
  smartSettings?: SmartModelsSettingsState;
  onOpenSmart?: () => void;
  onOverrideChannel?: (
    channelKey: string,
    action: SmartChannelOverride["action"] | null,
  ) => Promise<void>;
  saved: () => Promise<void>;
  initialAudio: boolean;
}) {
  const { message, modal } = App.useApp();
  const [key, setKey] = useState("");
  const [enabled, setEnabled] = useState(value.enabled);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState("");
  const [search, setSearch] = useState("");
  const [type, setType] = useState("all");

  const run = async (
    name: string,
    operation: () => Promise<unknown>,
    success: string,
  ) => {
    setBusy(name);
    try {
      await operation();
      await saved();
      message.success(success);
    } catch (e) {
      message.error((e as Error).message);
      await saved();
    } finally {
      setBusy("");
    }
  };

  const save = (clearKey = false) =>
    run(
      "save",
      async () => {
        await api("/ai-model-management/agentai", "POST", {
          version: value.version,
          enabled: clearKey ? false : enabled,
          apiKey: clearKey ? "" : key,
          clearKey,
        });
        setKey("");
        setDirty(false);
      },
      clearKey ? "AgentAI 连接已清除" : "连接已保存，请同步模型目录",
    );

  const ready =
    !dirty && value.enabled && value.apiKeyConfigured && value.encryptionReady;
  const rows = value.models.filter(
    (m) =>
      (type === "all" || m.type === type) &&
      `${m.name} ${m.model}`
        .toLowerCase()
        .includes(search.toLowerCase().trim()),
  );
  const typeName: Record<string, string> = {
    image: "图片",
    video: "视频",
  };

  const statusTone = value.errorNote
    ? "error"
    : value.verifiedAt && !dirty && value.enabled
      ? "ok"
      : value.apiKeyConfigured && value.enabled
        ? "info"
        : "idle";
  const statusText = value.errorNote
    ? "连接异常"
    : value.verifiedAt && !dirty && value.enabled
      ? "已接通"
      : value.apiKeyConfigured && value.enabled
        ? "待同步目录"
        : "未启用";

  return (
    <ChannelPanel>
      <ChannelHeader
        title="AgentAI"
        status={<ChannelStatusPill tone={statusTone}>{statusText}</ChannelStatusPill>}
        subtitle={
          <>
            <code className="ai-ch-endpoint">{value.endpoint}</code>
            <a
              className="ai-ch-ext-link"
              href="https://agentai.token6688.com/zh-CN/console/keys"
              target="_blank"
              rel="noopener noreferrer"
            >
              管理 API 密钥
            </a>
            {onOpenSmart && (
              <Button
                type="link"
                size="small"
                style={{ padding: 0, height: "auto", fontSize: 12 }}
                onClick={onOpenSmart}
              >
                智选策略与中转站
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
                aria-label="启用 AgentAI"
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
              loading={busy === "prices"}
              disabled={!!busy || !ready || !value.verifiedAt}
              onClick={() =>
                run(
                  "prices",
                  () =>
                    api(
                      "/ai-model-management/agentai/prices",
                      "POST",
                      {},
                      undefined,
                      { readTimeoutMs: 40000 },
                    ),
                  "账号价格已读取，有效期内使用缓存",
                )
              }
            >
              同步价格
            </Button>
            <Button
              size="small"
              loading={busy === "sync"}
              disabled={!!busy || !ready}
              onClick={() =>
                run(
                  "sync",
                  () =>
                    api(
                      "/ai-model-management/agentai/sync",
                      "POST",
                      {},
                      undefined,
                      { readTimeoutMs: 90000 },
                    ),
                  "模型目录已同步",
                )
              }
            >
              同步模型目录
            </Button>
          </>
        }
      />

      {!value.encryptionReady && (
        <Alert type="error" showIcon title="服务器加密配置未就绪" />
      )}
      {value.errorNote && (
        <Alert type="error" showIcon title={value.errorNote} />
      )}
      {value.pricesErrorNote && (
        <Alert type="warning" showIcon title={value.pricesErrorNote} />
      )}
      {initialAudio && (
        <Alert
          type="info"
          showIcon
          title="AgentAI 音频模型已停用（费用过高，不再接入）"
          description="如需语音合成或音色复刻，请前往「阿里云百炼」渠道配置。"
        />
      )}

      <ChannelSection
        surface="subtle"
        title="连接凭据"
        description="仅接入图片与视频模型，密钥在服务器加密保存"
      >
        <div className="ai-ch-key-bar">
          <label
            htmlFor="agentai-api-key"
            className="ai-ch-field-label"
            style={{ whiteSpace: "nowrap" }}
          >
            API Key
          </label>
          <Input.Password
            id="agentai-api-key"
            className="ai-ch-key-input"
            autoComplete="new-password"
            value={key}
            disabled={!!busy}
            placeholder={
              value.apiKeyConfigured
                ? "已加密保存，留空保留"
                : "粘贴 AgentAI API Key"
            }
            onChange={(e) => {
              setKey(e.target.value);
              setDirty(true);
            }}
          />
          <Button
            type="primary"
            loading={busy === "save"}
            disabled={!!busy || !value.encryptionReady}
            onClick={() => save()}
          >
            保存连接
          </Button>
          {value.apiKeyConfigured && (
            <Button
              danger
              disabled={!!busy || dirty}
              onClick={() =>
                modal.confirm({
                  title: "清除 AgentAI 密钥？",
                  content: "清除后将停用这个模型来源。",
                  onOk: () => save(true),
                })
              }
            >
              清除密钥
            </Button>
          )}
        </div>
        <div className="ai-ch-meta-line">
          价格同步：
          {value.pricesAt
            ? new Date(value.pricesAt).toLocaleString("zh-CN")
            : "尚未同步"}
          {" · "}按账号实付价展示并缓存，自动屏蔽低分渠道
        </div>
      </ChannelSection>

      <ChannelSection
        title={`可用模型 (${rows.length})`}
        description="按兼容能力在 AIGC 中选用，可展开查看子渠道实付价"
        extra={
          <Space wrap size={8}>
            <Input
              aria-label="搜索 AgentAI 模型"
              allowClear
              size="small"
              placeholder="搜索模型名称或 ID"
              style={{ width: 200 }}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            <Select
              aria-label="AgentAI 模型类型"
              size="small"
              value={type}
              onChange={setType}
              style={{ width: 112 }}
              options={[
                { value: "all", label: "全部类型" },
                ...Object.entries(typeName).map(([v, label]) => ({
                  value: v,
                  label,
                })),
              ]}
            />
          </Space>
        }
      >
        <div className="ai-ch-table-wrap">
          <Table<AgentAiModel>
            size="small"
            rowKey="id"
            dataSource={rows}
            pagination={{
              pageSize: 10,
              showSizeChanger: false,
              showTotal: (n) => `${n} 个模型`,
            }}
            scroll={{ x: 700 }}
            expandable={{
              rowExpandable: (m) => !!m.pricing?.channels.length,
              expandedRowRender: (m) => (
                <AgentAiPriceChannels
                  model={m}
                  smartSettings={smartSettings}
                  onOverrideChannel={
                    onOverrideChannel
                      ? (channelKey, action) =>
                          void onOverrideChannel(channelKey, action).then(
                            () => message.success("渠道偏好已更新"),
                            (e: Error) => message.error(e.message),
                          )
                      : undefined
                  }
                />
              ),
            }}
            columns={[
              {
                title: "模型",
                dataIndex: "name",
                render: (_, m) => (
                  <div>
                    <div className="ai-ch-model-name">{m.name}</div>
                    <div className="ai-ch-model-id">{m.model}</div>
                    <div className="ai-ch-tag-row">
                      <Tag>{typeName[m.type] || m.type}</Tag>
                      {m.vision && <Tag>支持图片输入</Tag>}
                      {!m.available && <Tag color="orange">暂不可用</Tag>}
                    </div>
                  </div>
                ),
              },
              {
                title: "账号价格",
                width: 245,
                render: (_, m) => (
                  <AgentAiPrice model={m} smartSettings={smartSettings} />
                ),
              },
              {
                title: "适用说明",
                width: 210,
                render: () => (
                  <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                    在 AIGC 中按兼容能力选择；以实际任务结果为准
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
