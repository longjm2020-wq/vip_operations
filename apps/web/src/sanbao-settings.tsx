import { useState } from "react";
import {
  Alert,
  App,
  Button,
  Card,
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
  const [billing, setBilling] = useState<"all" | "per_generation" | "per_second">("all");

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

  return (
    <Space direction="vertical" size="small" style={{ width: "100%" }}>
      {!value.encryptionReady && (
        <Alert type="error" showIcon message="服务器加密配置未就绪" />
      )}
      <Card
        size="small"
        title={
          <Space wrap size={8}>
            <span>三宝影像工坊视频连接</span>
            <Typography.Text code style={{ fontSize: 12 }}>
              {value.endpoint}
            </Typography.Text>
            <Typography.Link
              href={value.apiKeysUrl}
              target="_blank"
              rel="noopener noreferrer"
              style={{ fontSize: 12, fontWeight: 400 }}
            >
              前往三宝管理 API Key
            </Typography.Link>
            <Typography.Link
              href={value.docsUrl}
              target="_blank"
              rel="noopener noreferrer"
              style={{ fontSize: 12, fontWeight: 400 }}
            >
              查看 OpenAPI 文档
            </Typography.Link>
          </Space>
        }
        extra={
          <label style={{ fontSize: 13 }}>
            启用三宝影像工坊{" "}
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
        }
      >
        <Space direction="vertical" size="small" style={{ width: "100%" }}>
          <Alert
            showIcon
            type={value.verifiedAt && !dirty ? "success" : "info"}
            message={
              value.verifiedAt && !dirty
                ? `已接通三宝影像工坊（当前已筛选 ${value.models.length} 个过真人视频模型）`
                : "填写三宝 API Key 并保存后，点击同步模型目录"
            }
            description={
              value.errorNote ||
              "严格按规则接入：SD2.0 / SD2.5 按次计费（过真人）、SD2.0 / SD2.5 按秒计费且每秒低于 1 元（过真人）、以及 Hailuo-H3 / MAGI-2 / WAN3.0（过真人）视频模型；官方积分按 1 元 = 10 积分换算。"
            }
          />
          <Space wrap style={{ width: "100%", alignItems: "center" }}>
            <label htmlFor="sanbao-api-key">API Key</label>
            <Input.Password
              id="sanbao-api-key"
              autoComplete="new-password"
              value={key}
              disabled={!!busy}
              style={{ width: 260 }}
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
            <Button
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
          </Space>
          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
            {value.accountCredits != null
              ? `账号当前剩余积分：${value.accountCredits}（约 ¥${Number((value.accountCredits / 10).toFixed(2))}） · `
              : ""}
            {value.catalogAt
              ? `最近同步：${new Date(value.catalogAt).toLocaleString("zh-CN")}`
              : "尚未同步（下方展示精选规则参考列表）"}
          </Typography.Text>
        </Space>
      </Card>

      <Space
        wrap
        style={{ width: "100%", justifyContent: "space-between", marginTop: 4 }}
      >
        <Space wrap>
          <Input
            aria-label="搜索三宝视频模型"
            allowClear
            placeholder="搜索模型名称或 ID"
            style={{ width: 210 }}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <Select
            aria-label="三宝模型系列"
            value={family}
            onChange={setFamily}
            style={{ width: 130 }}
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
            value={billing}
            onChange={setBilling}
            style={{ width: 170 }}
            options={[
              { value: "all", label: "全部计费方式" },
              { value: "per_generation", label: "按次计费" },
              { value: "per_second", label: "按秒计费（<¥1/秒）" },
            ]}
          />
        </Space>
        <Typography.Text type="secondary" style={{ fontSize: 12 }}>
          共 {rows.length} 个符合条件模型；可在 AIGC 视频生成中直接选用
        </Typography.Text>
      </Space>

      <Table<SanbaoVideoModel>
        size="small"
        rowKey="model"
        dataSource={rows}
        pagination={{
          pageSize: 10,
          showSizeChanger: false,
          showTotal: (n) => `${n} 个视频模型`,
        }}
        scroll={{ x: 760 }}
        columns={[
          {
            title: "视频模型",
            width: 240,
            render: (_, m) => (
              <>
                <div style={{ fontWeight: 500 }}>{m.name}</div>
                <Typography.Text type="secondary" style={{ fontSize: 11 }}>
                  {m.model}
                </Typography.Text>
                <div style={{ marginTop: 2 }}>
                  <Tag color="blue">{familyLabels[m.family]}</Tag>
                  <Tag color="green">过真人/人脸</Tag>
                  <Tag color={m.billing === "per_second" ? "cyan" : "purple"}>
                    {m.billing === "per_second" ? "按秒(<¥1)" : "按次"}
                  </Tag>
                </div>
              </>
            ),
          },
          {
            title: "价格（1元=10积分）",
            width: 175,
            render: (_, m) => {
              const lines = formatPriceLines(m);
              if (typeof lines === "string") return lines;
              return (
                <Space direction="vertical" size={0}>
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
            width: 210,
            render: (_, m) => {
              const minD = Math.min(...m.durations);
              const maxD = Math.max(...m.durations);
              return (
                <Space direction="vertical" size={0}>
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
    </Space>
  );
}
