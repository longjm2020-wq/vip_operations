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
  SanbaoStatus,
  SanbaoVideoFamily,
  SanbaoVideoModel,
} from "../../../packages/contracts/src/sanbao";
import { api } from "./api";
import { QueryState } from "./shared";
import {
  ChannelHeader,
  ChannelPanel,
  ChannelSection,
  ChannelStatusPill,
} from "./ai-channel-shell";

const familyLabels: Record<SanbaoVideoFamily, string> = {
  "sd2.5": "SD 2.5",
  "sd2.0": "SD 2.0",
  "hailuo-h3": "Hailuo H3",
  "magi-2": "MAGI-2",
  "wan3.0": "WAN 3.0",
};

export function SanbaoSettings({ saved }: { saved: () => void }) {
  const client = useQueryClient();
  const q = useQuery({
    queryKey: ["sanbao-settings"],
    queryFn: async () =>
      (await api("/ai-model-management/sanbao")).data as SanbaoStatus,
  });

  return (
    <>
      <QueryState error={q.error} reload={() => q.refetch()} />
      {q.data && (
        <Connection
          key={q.data.version}
          value={q.data}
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
  saved,
}: {
  value: SanbaoStatus;
  saved: () => Promise<void>;
}) {
  const { message, modal } = App.useApp();
  const [key, setKey] = useState("");
  const [enabled, setEnabled] = useState(value.enabled);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState("");
  const [search, setSearch] = useState("");
  const [family, setFamily] = useState<"all" | SanbaoVideoFamily>("all");
  const [billing, setBilling] = useState<
    "all" | "per_generation" | "per_second"
  >("all");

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
        await api("/ai-model-management/sanbao", "POST", {
          version: value.version,
          enabled: clearKey ? false : enabled,
          apiKey: clearKey ? "" : key,
          clearKey,
        });
        setKey("");
        setDirty(false);
      },
      clearKey ? "三宝影像工坊连接已清除" : "连接已保存，请点击同步视频目录",
    );

  const ready =
    !dirty && value.enabled && value.apiKeyConfigured && value.encryptionReady;

  const rows = value.models.filter((m) => {
    if (family !== "all" && m.family !== family) return false;
    if (billing !== "all" && m.billing !== billing) return false;
    if (search.trim()) {
      const q = search.toLowerCase().trim();
      return `${m.name} ${m.model} ${m.description}`.toLowerCase().includes(q);
    }
    return true;
  });

  const formatPriceLines = (m: SanbaoVideoModel) => {
    const unit = m.billing === "per_second" ? "秒" : "次";
    const entries = Object.entries(m.priceByResolutionRmb);
    if (!entries.length) return "—";
    return entries.map(([res, price]) => `${res.toUpperCase()}: ¥${price}/${unit}`);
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
      ? `已接通 · ${value.models.length} 模型`
      : value.apiKeyConfigured && value.enabled
        ? "待同步目录"
        : "未启用";

  return (
    <ChannelPanel>
      <ChannelHeader
        title="三宝影像工坊"
        status={<ChannelStatusPill tone={statusTone}>{statusText}</ChannelStatusPill>}
        subtitle={
          <>
            <code className="ai-ch-endpoint">{value.endpoint}</code>
            <a
              className="ai-ch-ext-link"
              href={value.apiKeysUrl}
              target="_blank"
              rel="noopener noreferrer"
            >
              管理 API Key
            </a>
            <a
              className="ai-ch-ext-link"
              href={value.docsUrl}
              target="_blank"
              rel="noopener noreferrer"
            >
              OpenAPI 文档
            </a>
          </>
        }
        extra={
          <>
            <label className="ai-ch-switch-toggle">
              <span>启用</span>
              <Switch
                size="small"
                aria-label="启用三宝影像工坊"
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
              loading={busy === "sync"}
              disabled={!!busy || !ready}
              onClick={() =>
                run(
                  "sync",
                  () =>
                    api(
                      "/ai-model-management/sanbao/sync",
                      "POST",
                      {},
                      undefined,
                      { readTimeoutMs: 40000 },
                    ),
                  "三宝过真人视频目录已同步",
                )
              }
            >
              同步视频目录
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

      <ChannelSection
        surface="subtle"
        title="连接凭据"
        description="接入 SD2.0/2.5、Hailuo-H3、MAGI-2、WAN3.0 过真人视频（1 元 = 10 积分）"
      >
        <div className="ai-ch-key-bar">
          <label
            htmlFor="sanbao-api-key"
            className="ai-ch-field-label"
            style={{ whiteSpace: "nowrap" }}
          >
            API Key
          </label>
          <Input.Password
            id="sanbao-api-key"
            className="ai-ch-key-input"
            autoComplete="new-password"
            value={key}
            disabled={!!busy}
            placeholder={
              value.apiKeyConfigured
                ? "已加密保存，留空保留"
                : "粘贴 sk_sanbao_... API Key"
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
                  title: "清除三宝影像工坊 API Key？",
                  content: "清除后将停用三宝视频生成线路。",
                  onOk: () => save(true),
                })
              }
            >
              清除密钥
            </Button>
          )}
        </div>
        <div className="ai-ch-meta-line">
          {value.accountCredits != null
            ? `剩余积分：${value.accountCredits}（约 ¥${Number((value.accountCredits / 10).toFixed(2))}） · `
            : ""}
          {value.catalogAt
            ? `最近同步：${new Date(value.catalogAt).toLocaleString("zh-CN")}`
            : "尚未同步（下方展示精选规则参考列表）"}
        </div>
      </ChannelSection>

      <ChannelSection
        title={`过真人视频模型 (${rows.length})`}
        description="可在 AIGC 视频生成中直接选用"
        extra={
          <Space wrap size={8}>
            <Input
              aria-label="搜索三宝视频模型"
              allowClear
              size="small"
              placeholder="搜索模型名称或 ID"
              style={{ width: 185 }}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            <Select
              aria-label="三宝模型系列"
              size="small"
              value={family}
              onChange={setFamily}
              style={{ width: 118 }}
              options={[
                { value: "all", label: "全部系列" },
                { value: "sd2.5", label: "SD 2.5" },
                { value: "sd2.0", label: "SD 2.0" },
                { value: "hailuo-h3", label: "Hailuo H3" },
                { value: "magi-2", label: "MAGI-2" },
                { value: "wan3.0", label: "WAN 3.0" },
              ]}
            />
            <Select
              aria-label="三宝计费方式"
              size="small"
              value={billing}
              onChange={setBilling}
              style={{ width: 148 }}
              options={[
                { value: "all", label: "全部计费方式" },
                { value: "per_generation", label: "按次计费" },
                { value: "per_second", label: "按秒计费（<¥1/秒）" },
              ]}
            />
          </Space>
        }
      >
        <div className="ai-ch-table-wrap">
          <Table<SanbaoVideoModel>
            size="small"
            rowKey="model"
            dataSource={rows}
            pagination={{
              pageSize: 10,
              showSizeChanger: false,
              showTotal: (n) => `${n} 个视频模型`,
            }}
            scroll={{ x: 740 }}
            columns={[
              {
                title: "视频模型",
                width: 240,
                render: (_, m) => (
                  <div>
                    <div className="ai-ch-model-name">{m.name}</div>
                    <div className="ai-ch-model-id">{m.model}</div>
                    <div className="ai-ch-tag-row">
                      <Tag color="blue">{familyLabels[m.family]}</Tag>
                      <Tag color="green">过真人/人脸</Tag>
                      <Tag color={m.billing === "per_second" ? "cyan" : "purple"}>
                        {m.billing === "per_second" ? "按秒(<¥1)" : "按次"}
                      </Tag>
                    </div>
                  </div>
                ),
              },
              {
                title: "价格（1元=10积分）",
                width: 170,
                render: (_, m) => {
                  const lines = formatPriceLines(m);
                  if (typeof lines === "string") return lines;
                  return (
                    <Space orientation="vertical" size={0}>
                      {lines.map((line) => (
                        <Typography.Text key={line} style={{ fontSize: 12 }}>
                          {line}
                        </Typography.Text>
                      ))}
                    </Space>
                  );
                },
              },
              {
                title: "画质与规格",
                width: 205,
                render: (_, m) => {
                  const minD = Math.min(...m.durations);
                  const maxD = Math.max(...m.durations);
                  return (
                    <Space orientation="vertical" size={0}>
                      <Typography.Text style={{ fontSize: 12 }}>
                        画质：{m.resolutions.map((r) => r.toUpperCase()).join(" / ")}
                      </Typography.Text>
                      <Typography.Text type="secondary" style={{ fontSize: 11 }}>
                        时长：{minD === maxD ? `${minD} 秒` : `${minD}～${maxD} 秒`} · 最多 {m.maxImages} 图
                      </Typography.Text>
                      <Typography.Text type="secondary" style={{ fontSize: 11 }}>
                        比例：{m.ratios.join(" / ")}
                      </Typography.Text>
                    </Space>
                  );
                },
              },
              {
                title: "模型说明",
                dataIndex: "description",
                render: (desc: string) => (
                  <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                    {desc || "—"}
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
