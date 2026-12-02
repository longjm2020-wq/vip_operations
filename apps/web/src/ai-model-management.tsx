import { AgentAiSettings } from "./agentai-settings";
import { RunwareSettings } from "./runware-settings";
import { SanbaoSettings } from "./sanbao-settings";
import { SmartModelPanel } from "./smart-model-panel";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  Alert,
  App,
  Button,
  Card,
  Drawer,
  Empty,
  Input,
  Select,
  Table,
  Tabs,
  Tag,
  Tooltip,
} from "antd";
import {
  ArrowRightOutlined,
  EllipsisOutlined,
  ReloadOutlined,
  SearchOutlined,
  ThunderboltOutlined,
} from "@ant-design/icons";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useSearchParams } from "react-router-dom";
import type {
  AiManagement,
  AiManagementRow,
} from "../../../packages/contracts/src/ai-management";
import type { AssistantVoiceStatus } from "../../../packages/contracts/src/assistant-voice";
import type { RealtimeStatus } from "../../../packages/contracts/src/assistant-realtime";
import { api } from "./api";
import { Header, QueryState, useUser } from "./shared";
import { ServiceSettings } from "./aigc/settings";
import { RealtimeVoiceSettings } from "./realtime-voice-settings";
import { VoiceSettings } from "./assistant-realtime-panel";
import "./ai-model-management.css";

const count = (n: number | null) =>
  n === null ? "未知" : n.toLocaleString("zh-CN", { maximumFractionDigits: 0 });
const money = (n: number) =>
  n.toLocaleString("zh-CN", { maximumSignificantDigits: 10 });
const time = (date: string | null) =>
  date ? new Date(date).toLocaleString("zh-CN", { hour12: false }) : "暂无记录";
const color = {
  ready: "green",
  configured: "gold",
  unconfigured: "default",
  disabled: "default",
  unavailable: "red",
  local: "blue",
};

type DetailState = Pick<AiManagementRow, "name" | "usage" | "usageNote"> &
  Partial<
    Pick<
      AiManagementRow,
      "group" | "model" | "boundary" | "source" | "status" | "statusText"
    >
  > & { focusField?: string };

function OverflowText({
  text,
  label,
  featureName,
  lines = 2,
  code = false,
  tagColor,
  className = "",
  alwaysShowMore = false,
  onOpenDetail,
}: {
  text: string;
  label: string;
  featureName: string;
  lines?: 1 | 2;
  code?: boolean;
  tagColor?: string;
  className?: string;
  alwaysShowMore?: boolean;
  onOpenDetail: () => void;
}) {
  const textRef = useRef<HTMLElement>(null);
  const [overflowed, setOverflowed] = useState(false);

  useLayoutEffect(() => {
    const el = textRef.current;
    if (!el) {
      setOverflowed(false);
      return;
    }
    const check = () => {
      const next =
        el.scrollHeight > el.clientHeight + 1 ||
        el.scrollWidth > el.clientWidth + 1;
      setOverflowed(next);
    };
    check();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(check);
    ro.observe(el);
    if (el.parentElement) ro.observe(el.parentElement);
    return () => ro.disconnect();
  }, [text, lines, code, tagColor]);

  const showMore = overflowed || alwaysShowMore;
  const singleLine = lines === 1 || code || Boolean(tagColor);
  const clampClass = `${singleLine ? "ai-management-clamp-1" : "ai-management-clamp-2"}${showMore ? " is-clickable" : ""}`;

  return (
    <div
      className={`ai-management-overflow${singleLine ? " is-single" : ""}${className ? ` ${className}` : ""}`}
    >
      {tagColor ? (
        <div
          className={`ai-management-status-wrap${showMore ? " is-clickable" : ""}`}
          onClick={showMore ? onOpenDetail : undefined}
        >
          <Tag color={tagColor} className="ai-management-status-tag">
            <span
              ref={textRef as React.RefObject<HTMLSpanElement>}
              className="ai-management-status-tag-text"
            >
              {text}
            </span>
          </Tag>
        </div>
      ) : code ? (
        <code
          ref={textRef as React.RefObject<HTMLElement>}
          className={clampClass}
          onClick={showMore ? onOpenDetail : undefined}
        >
          {text}
        </code>
      ) : (
        <div
          ref={textRef as React.RefObject<HTMLDivElement>}
          className={clampClass}
          onClick={showMore ? onOpenDetail : undefined}
        >
          {text}
        </div>
      )}
      {showMore && (
        <Tooltip title="点击查看详情">
          <button
            type="button"
            className="ai-management-more-btn"
            aria-label={`查看${featureName}的${label}详情`}
            onClick={(event) => {
              event.stopPropagation();
              onOpenDetail();
            }}
          >
            <EllipsisOutlined />
          </button>
        </Tooltip>
      )}
    </div>
  );
}

function VoiceConnections({
  kind,
  saved,
}: {
  kind: string;
  saved: () => void;
}) {
  const user = useUser();
  const realtime = useQuery({
    queryKey: ["assistant-realtime", user.id],
    enabled: true,
    queryFn: async () =>
      (await api("/my-workspace/assistant/realtime")).data as RealtimeStatus,
  });
  const audio = useQuery({
    queryKey: ["assistant-voice", user.id],
    enabled: kind === "voice_audio" || kind === "browser_dictation",
    queryFn: async () =>
      (await api("/my-workspace/assistant/voice")).data as AssistantVoiceStatus,
  });
  return kind === "voice_realtime" ? (
    <RealtimeVoiceSettings query={realtime} />
  ) : (
    <>
      <QueryState error={audio.error} reload={() => audio.refetch()} />
      {audio.data && (
        <VoiceSettings
          realtime={realtime.data}
          key={audio.data.version}
          value={audio.data}
          saved={async () => {
            await audio.refetch();
            saved();
          }}
        />
      )}
    </>
  );
}

export function AiModelManagementPage({
  connections: _connections,
}: {
  connections?: ReactNode;
}) {
  const user = useUser();
  const client = useQueryClient();
  const { message } = App.useApp();
  const [params] = useSearchParams();
  const audioEntry = params.get("agentai") === "audio";
  const [days, setDays] = useState(30),
    [search, setSearch] = useState(""),
    [group, setGroup] = useState("全部功能");
  const [busy, setBusy] = useState<string>(),
    [drawer, setDrawer] = useState<string>(),
    [detail, setDetail] = useState<DetailState>(),
    openDetail = (row: AiManagementRow, focusField?: string) =>
      setDetail({ ...row, focusField });
  const hubTabs = ["smart", "agentai", "sanbao", "runware"] as const;
  const isHubDrawer =
    !!drawer && (hubTabs as readonly string[]).includes(drawer);
  useEffect(() => {
    if (audioEntry) setDrawer("agentai");
  }, [audioEntry]);
  const q = useQuery({
    queryKey: ["ai-model-management", days],
    queryFn: async () =>
      (await api(`/ai-model-management?days=${days}`)).data as AiManagement,
  });
  const refresh = () =>
    client.invalidateQueries({ queryKey: ["ai-model-management"] });
  const syncAllModels = async () => {
    setBusy("__sync_all__");
    try {
      const res = (
        await api(
          "/ai-model-management/smart/sync-all",
          "POST",
          {},
          undefined,
          { readTimeoutMs: 90000 },
        )
      ).data as {
        openrouter?: {
          attempted: boolean;
          ok: boolean;
          modelCount: number;
          error: string | null;
        };
        bailianChat?: {
          attempted: boolean;
          ok: boolean;
          modelCount: number;
          error: string | null;
        };
        agentai: {
          attempted: boolean;
          ok: boolean;
          modelCount: number;
          error: string | null;
        };
        runware?: {
          attempted: boolean;
          ok: boolean;
          modelCount: number;
          error: string | null;
        };
        sanbao?: {
          attempted: boolean;
          ok: boolean;
          modelCount: number;
          error: string | null;
        };
        stations: Array<{
          id: string;
          name: string;
          ok: boolean;
          modelCount: number;
          error: string | null;
        }>;
      };
      await Promise.all([
        refresh(),
        client.invalidateQueries({ queryKey: ["smart-models"] }),
        client.invalidateQueries({ queryKey: ["agentai-settings"] }),
        client.invalidateQueries({ queryKey: ["sanbao-settings"] }),
        client.invalidateQueries({ queryKey: ["runware-settings"] }),
        client.invalidateQueries({ queryKey: ["openrouter-models"] }),
        client.invalidateQueries({ queryKey: ["assistant-capabilities"] }),
        client.invalidateQueries({ queryKey: ["employee-catalog"] }),
      ]);
      const sources = [
        ...(res.openrouter?.attempted
          ? [{ label: "OpenRouter", ...res.openrouter }]
          : []),
        ...(res.agentai.attempted
          ? [{ label: "AgentAI", ...res.agentai }]
          : []),
        ...(res.sanbao?.attempted
          ? [{ label: "三宝影像工坊", ...res.sanbao }]
          : []),
        ...(res.runware?.attempted
          ? [{ label: "Runware", ...res.runware }]
          : []),
        ...res.stations.map((s) => ({
          label: s.name,
          ok: s.ok,
          modelCount: s.modelCount,
          error: s.error,
        })),
      ];
      if (!sources.length) {
        message.warning("尚未启用任何模型连接或中转站，请先接入或启用");
        return;
      }
      const okSources = sources.filter((s) => s.ok).length;
      const failed = sources
        .filter((s) => !s.ok)
        .map((s) => `${s.label}（${s.error || "同步失败"}）`);
      const totalModels = sources.reduce(
        (sum, s) => sum + (s.ok ? s.modelCount : 0),
        0,
      );
      if (failed.length && !okSources) {
        message.error(`模型目录同步失败：${failed.join("；")}`);
        return;
      }
      if (failed.length) {
        message.warning(
          `已同步 ${okSources}/${sources.length} 个来源（共 ${totalModels} 个模型），部分失败：${failed.join("；")}`,
        );
        return;
      }
      message.success(
        `已一键更新全部 ${okSources} 个已启用来源的目录（共 ${totalModels} 个模型）`,
      );
    } catch (e) {
      message.error((e as Error).message);
    } finally {
      setBusy(undefined);
    }
  };
  const data = q.data;
  const all = data?.features || [];
  const items = all.filter(
    (row) =>
      (group === "全部功能" || row.group === group) &&
      `${row.name} ${row.model} ${row.source}`
        .toLowerCase()
        .includes(search.trim().toLowerCase()),
  );
  const change = async (row: AiManagementRow, model: string) => {
    if (model === row.selection) return;
    setBusy(row.id);
    try {
      await api("/ai-model-management", "POST", {
        feature: row.id,
        model,
        revision: row.revision,
      });
      await Promise.all([
        refresh(),
        client.invalidateQueries({ queryKey: ["assistant-capabilities"] }),
        client.invalidateQueries({ queryKey: ["compass-ai-settings"] }),
      ]);
      message.success(
        `${row.name}的默认模型已更新${row.group === "AIGC" ? "，约 10 秒内生效" : ""}`,
      );
    } catch (e) {
      message.error((e as Error).message);
      await refresh();
    } finally {
      setBusy(undefined);
    }
  };
  const configure = (row: AiManagementRow) =>
    setDrawer(
      row.mode === "voice"
        ? row.id
        : row.mode === "agentai"
          ? "agentai"
          : "aigc",
    );
  const canAigc =
    user.permissions.includes("aigc.manage") &&
    user.permissions.includes("aigc.use");
  return (
    <div className="ai-management">
      <Header
        title="AI 模型管理"
        subtitle="按功能管理模型、连接和实际消耗"
        extra={
          <>
            <Button
              type="primary"
              icon={<ThunderboltOutlined />}
              onClick={() => setDrawer("smart")}
            >
              智选与连接配置
            </Button>
            <Button
              icon={<ReloadOutlined />}
              loading={busy === "__sync_all__"}
              disabled={!!busy}
              onClick={() => void syncAllModels()}
            >
              一键更新全部模型
            </Button>
            <Button
              icon={<ReloadOutlined />}
              aria-label="刷新模型管理"
              loading={q.isFetching}
              onClick={() => q.refetch()}
            >
              刷新
            </Button>
          </>
        }
      />
      <QueryState error={q.error} reload={() => q.refetch()} />
      <div className="ai-management-overview">
        <div>
          <strong>{all.length}</strong>
          <span>已登记功能</span>
        </div>
        <div>
          <strong>{all.filter((r) => r.status === "ready").length}</strong>
          <span>已验证或调用成功</span>
        </div>
        <div>
          <strong>
            {
              all.filter((r) =>
                ["unconfigured", "disabled", "unavailable"].includes(r.status),
              ).length
            }
          </strong>
          <span>待配置或已关闭</span>
        </div>
      </div>
      <Card className="ai-management-card">
        <div className="ai-management-toolbar">
          <Input
            allowClear
            prefix={<SearchOutlined />}
            placeholder="搜索功能、模型或 API 来源"
            aria-label="搜索 AI 功能"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <Select
            aria-label="功能分类"
            value={group}
            onChange={setGroup}
            options={["全部功能", ...new Set(all.map((row) => row.group))].map(
              (value) => ({ value, label: value }),
            )}
          />
          <Select
            aria-label="用量统计周期"
            value={days}
            onChange={setDays}
            options={[
              { value: 1, label: "近 24 小时" },
              { value: 7, label: "近 7 天" },
              { value: 30, label: "近 30 天" },
              { value: 90, label: "近 90 天" },
              { value: 0, label: "全部已记录" },
            ]}
          />
        </div>
        <Table<AiManagementRow>
          className="ai-management-main-table"
          rowKey="id"
          loading={q.isLoading}
          dataSource={items}
          pagination={false}
          scroll={{ x: 1360 }}
          size="middle"
          locale={{ emptyText: <Empty description="没有匹配的 AI 功能" /> }}
          columns={[
            {
              title: "功能",
              dataIndex: "name",
              width: 170,
              fixed: "left",
              render: (_, row) => (
                <div className="ai-management-feature">
                  <OverflowText
                    text={row.name}
                    label="功能名称"
                    featureName={row.name}
                    lines={1}
                    className="ai-management-feature-name"
                    onOpenDetail={() => openDetail(row, "功能名称")}
                  />
                  <span>{row.group}</span>
                </div>
              ),
            },
            {
              title: "功能入口",
              width: 95,
              render: (_, row) => (
                <Link to={row.href} aria-label={`打开${row.name}`}>
                  直达 <ArrowRightOutlined />
                </Link>
              ),
            },
            {
              title: "正在使用的模型",
              width: 270,
              render: (_, row) => (
                <div className="ai-management-model">
                  <OverflowText
                    text={row.model}
                    label="正在使用的模型"
                    featureName={row.name}
                    lines={1}
                    code
                    onOpenDetail={() => openDetail(row, "正在使用的模型")}
                  />
                  {row.mode === "select" ? (
                    <Select
                      aria-label={`${row.name}的默认模型`}
                      value={row.selection}
                      loading={busy === row.id}
                      disabled={!!busy || (row.group === "AIGC" && !canAigc)}
                      showSearch
                      optionFilterProp="label"
                      onChange={(model) => void change(row, model)}
                      options={[
                        ...(!row.choices.some(
                          (choice) => choice.value === row.selection,
                        )
                          ? [
                              {
                                value: row.selection,
                                label: `${row.model}（当前配置）`,
                                disabled: true,
                              },
                            ]
                          : []),
                        ...row.choices.map((choice) => ({
                          value: choice.value,
                          label:
                            choice.label +
                            (choice.available ? "" : " · 未配置密钥"),
                          disabled: !choice.available,
                        })),
                      ]}
                    />
                  ) : row.mode !== "fixed" ? (
                    <Button
                      size="small"
                      onClick={() => configure(row)}
                      disabled={row.mode === "aigc" && !canAigc}
                    >
                      切换 / 配置
                    </Button>
                  ) : (
                    <span className="secondary">由本地或浏览器提供</span>
                  )}
                </div>
              ),
            },
            {
              title: "模型能力边界",
              width: 245,
              render: (_, row) => (
                <OverflowText
                  text={row.boundary}
                  label="模型能力边界"
                  featureName={row.name}
                  lines={2}
                  className="ai-management-boundary"
                  onOpenDetail={() => openDetail(row, "模型能力边界")}
                />
              ),
            },
            {
              title: "API 来源",
              width: 205,
              render: (_, row) => (
                <div className="ai-management-source">
                  <OverflowText
                    text={row.source}
                    label="API 来源"
                    featureName={row.name}
                    lines={
                      row.group === "AIGC" && canAigc
                        ? 1
                        : 2
                    }
                    onOpenDetail={() => openDetail(row, "API 来源")}
                  />
                  {row.group === "AIGC" && canAigc && (
                    <Button
                      size="small"
                      type="link"
                      onClick={() => setDrawer("aigc")}
                    >
                      连接配置
                    </Button>
                  )}
                </div>
              ),
            },
            {
              title: "接通状态",
              width: 165,
              render: (_, row) => (
                <div className="ai-management-status-cell">
                  <OverflowText
                    text={row.statusText}
                    label="接通状态"
                    featureName={row.name}
                    lines={1}
                    tagColor={color[row.status]}
                    onOpenDetail={() => openDetail(row, "接通状态")}
                  />
                  {row.usage.lastSuccessAt && (
                    <span className="ai-management-small">
                      {time(row.usage.lastSuccessAt)}
                    </span>
                  )}
                </div>
              ),
            },
            {
              title: "Token / 积分 / 金额",
              width: 210,
              render: (_, row) => {
                const extras = [
                  row.usage.inputVideoSeconds != null ||
                  row.usage.outputVideoSeconds != null
                    ? `视频秒数 ${count(row.usage.inputVideoSeconds ?? null)}/${count(row.usage.outputVideoSeconds ?? null)}`
                    : "",
                  row.usage.billableImages != null
                    ? `参考图 ${count(row.usage.billableImages)} 张`
                    : "",
                  row.usage.inputCharacters != null
                    ? `输入字符 ${count(row.usage.inputCharacters)}`
                    : "",
                  row.usage.voiceOperations != null
                    ? `创建音色 ${count(row.usage.voiceOperations)}`
                    : "",
                ].filter(Boolean);
                const primarySummary =
                  row.id === "product_ocr"
                    ? "本站模型 API 费用：0"
                    : row.mode === "fixed"
                      ? "未知 · 浏览器未提供账单"
                      : [`Token：${count(row.usage.totalTokens)}`, ...extras].join(
                          " · ",
                        );
                const amountText = row.usage.amounts.length
                  ? row.usage.amounts
                      .map((a) => `${money(a.amount)} ${a.unit}`)
                      .join("；")
                  : "积分 / 金额：未知";
                const requestText = row.usage.requests
                  ? `${count(row.usage.requests)} 次请求 · ${count(row.usage.unknown)} 次无用量回执`
                  : "暂无调用记录";
                return (
                  <div className="ai-management-usage">
                    <OverflowText
                      text={primarySummary}
                      label="用量汇总"
                      featureName={row.name}
                      lines={1}
                      onOpenDetail={() => openDetail(row, "Token / 积分 / 金额")}
                    />
                    {row.id !== "product_ocr" && row.mode !== "fixed" && (
                      <OverflowText
                        text={`${amountText} · ${requestText}`}
                        label="积分 / 金额与请求次数"
                        featureName={row.name}
                        lines={1}
                        className="secondary"
                        onOpenDetail={() =>
                          openDetail(row, "Token / 积分 / 金额")
                        }
                      />
                    )}
                    <Button
                      type="link"
                      size="small"
                      className="ai-management-detail-btn"
                      onClick={() => openDetail(row, "Token / 积分 / 金额")}
                    >
                      查看明细说明
                    </Button>
                  </div>
                );
              },
            },
          ]}
        />
      </Card>
      <div className="ai-management-footer">
        {!!data?.historicalUsage?.length && (
          <details className="ai-management-history">
            <summary>历史功能用量</summary>
            <Table
              rowKey="id"
              size="small"
              pagination={false}
              scroll={{ x: 580 }}
              dataSource={data.historicalUsage}
              columns={[
                { title: "历史功能", dataIndex: "name" },
                {
                  title: "请求次数",
                  render: (_, row) => count(row.usage.requests),
                },
                {
                  title: "总 Token",
                  render: (_, row) => count(row.usage.totalTokens),
                },
                {
                  title: "积分 / 金额",
                  render: (_, row) =>
                    row.usage.amounts
                      .map((a) => `${money(a.amount)} ${a.unit}`)
                      .join("、") || "未知",
                },
                {
                  title: "明细",
                  render: (_, row) => (
                    <Button
                      type="link"
                      size="small"
                      onClick={() =>
                        setDetail({
                          ...row,
                          usageNote:
                            "按所选统计周期展示此历史功能的供应商回执。",
                        })
                      }
                    >
                      查看明细说明
                    </Button>
                  ),
                },
              ]}
            />
          </details>
        )}
        <p className="ai-management-note">
          {data?.catalogNotice || "读取真实模型配置与已记录用量…"}
        </p>
        {data?.recordingSince && (
          <p className="ai-management-note">
            统一计量自 {time(data.recordingSince)}{" "}
            开始；仅补录已有供应商回执的经营分析历史。不同币种、供应商积分分别统计，不折算为估算账单。
          </p>
        )}
      </div>
      <Drawer
        title={
          drawer === "smart"
            ? "智选模型与算力中转站"
            : drawer === "aigc"
              ? "AIGC 模型与工作流连接"
              : drawer === "agentai"
                ? "AgentAI 模型连接"
                : drawer === "sanbao"
                  ? "三宝影像工坊视频连接"
                  : drawer === "runware"
                    ? "Runware 连接"
                    : "语音模型配置"
        }
        open={!!drawer}
        width={isHubDrawer ? 1040 : 680}
        destroyOnHidden
        onClose={() => {
          setDrawer(undefined);
          void refresh();
        }}
      >
        {isHubDrawer && (
          <Tabs
            activeKey={drawer}
            onChange={(key) => setDrawer(key)}
            style={{ marginTop: -8, marginBottom: 12 }}
            items={[
              { key: "smart", label: "⚡ 智选模型与中转站" },
              { key: "agentai", label: "AgentAI 连接" },
              { key: "sanbao", label: "三宝影像工坊" },
              { key: "runware", label: "Runware 连接" },
            ]}
          />
        )}
        {drawer === "smart" ? (
          <SmartModelPanel
            onApplied={() => {
              void refresh();
            }}
          />
        ) : drawer === "agentai" ? (
          <AgentAiSettings
            initialAudio={audioEntry}
            onOpenSmart={() => setDrawer("smart")}
            saved={() => {
              void refresh();
              void client.invalidateQueries({
                queryKey: ["assistant-capabilities"],
              });
              void client.invalidateQueries({
                queryKey: ["assistant-employees"],
              });
            }}
          />
        ) : drawer === "sanbao" ? (
          <SanbaoSettings
            saved={() => {
              void refresh();
              void client.invalidateQueries({
                queryKey: ["aigc-settings"],
              });
            }}
          />
        ) : drawer === "runware" ? (
          <RunwareSettings
            saved={() => {
              void refresh();
              void client.invalidateQueries({
                queryKey: ["assistant-capabilities"],
              });
              void client.invalidateQueries({
                queryKey: ["assistant-employees"],
              });
            }}
          />
        ) : drawer === "aigc" ? (
          canAigc ? (
            <ServiceSettings
              onSaved={() => {
                void refresh();
              }}
            />
          ) : (
            <Alert type="warning" title="需要 AIGC 使用与管理权限" />
          )
        ) : drawer ? (
          <VoiceConnections
            kind={drawer}
            saved={() => {
              void refresh();
            }}
          />
        ) : null}
      </Drawer>
      <Drawer
        title={detail?.name}
        open={!!detail}
        width={540}
        destroyOnHidden
        onClose={() => setDetail(undefined)}
      >
        {detail && (
          <div className="ai-management-detail">
            {detail.focusField && (
              <div className="ai-management-detail-focus">
                <strong>{detail.focusField}（完整内容）</strong>
                <p>
                  {detail.focusField === "功能名称"
                    ? detail.name
                    : detail.focusField === "正在使用的模型"
                      ? detail.model
                      : detail.focusField === "模型能力边界"
                        ? detail.boundary
                        : detail.focusField === "API 来源"
                          ? detail.source
                          : detail.focusField === "接通状态"
                            ? detail.statusText
                            : detail.usageNote}
                </p>
              </div>
            )}
            {(detail.group ||
              detail.model ||
              detail.boundary ||
              detail.source ||
              detail.statusText) && (
              <dl className="ai-management-detail-meta">
                {detail.group && (
                  <>
                    <dt>所属分类</dt>
                    <dd>{detail.group}</dd>
                  </>
                )}
                {detail.model && (
                  <>
                    <dt>正在使用的模型</dt>
                    <dd>
                      <code>{detail.model}</code>
                    </dd>
                  </>
                )}
                {detail.boundary && (
                  <>
                    <dt>模型能力边界</dt>
                    <dd>{detail.boundary}</dd>
                  </>
                )}
                {detail.source && (
                  <>
                    <dt>API 来源</dt>
                    <dd>{detail.source}</dd>
                  </>
                )}
                {detail.statusText && (
                  <>
                    <dt>接通状态</dt>
                    <dd>
                      <Tag
                        color={detail.status ? color[detail.status] : "default"}
                      >
                        {detail.statusText}
                      </Tag>
                    </dd>
                  </>
                )}
              </dl>
            )}
            <p>{detail.usageNote}</p>
            <dl>
              <dt>统计范围</dt>
              <dd>{days ? `近 ${days} 天` : "全部已记录"}</dd>
              <dt>输入 / 输出 / 总 Token</dt>
              <dd>
                {count(detail.usage.inputTokens)} /{" "}
                {count(detail.usage.outputTokens)} /{" "}
                {count(detail.usage.totalTokens)}
              </dd>
              <dt>已返回的消耗</dt>
              {(detail.usage.inputVideoSeconds != null ||
                detail.usage.outputVideoSeconds != null) && (
                <dd>
                  供应商视频用量：输入{" "}
                  {count(detail.usage.inputVideoSeconds ?? null)} 秒 / 输出{" "}
                  {count(detail.usage.outputVideoSeconds ?? null)}{" "}
                  秒；计费参考图 {count(detail.usage.billableImages ?? null)} 张
                </dd>
              )}
              {detail.usage.inputCharacters != null && (
                <dd>语音合成输入字符：{count(detail.usage.inputCharacters)}</dd>
              )}
              {detail.usage.voiceOperations != null && (
                <dd>供应商回执创建音色：{count(detail.usage.voiceOperations)}</dd>
              )}
              <dd>
                {detail.usage.amounts.length
                  ? detail.usage.amounts.map((a) => (
                      <div key={a.unit}>
                        {money(a.amount)} {a.unit}
                      </div>
                    ))
                  : "未知：供应商未返回或尚无记录"}
              </dd>
              <dt>请求数 / 已确认型号成功 / 失败</dt>
              <dd>
                {count(detail.usage.requests)} / {count(detail.usage.succeeded)}{" "}
                / {count(detail.usage.failed)}
              </dd>
              <dt>统计范围内首条记录</dt>
              <dd>{time(detail.usage.firstRecordedAt)}</dd>
              <dt>最近实际请求型号</dt>
              <dd>{detail.usage.lastModel || "暂无记录"}</dd>
              <dt>最近失败代码</dt>
              <dd>{detail.usage.lastError || "暂无"}</dd>
            </dl>
            <Alert
              type="info"
              title="未知不等于免费"
              description="未返回用量、浏览器直连音频和历史缺失数据不会被填成零。已显示数字也可能只覆盖部分请求；供应商最终账单为准。"
            />
          </div>
        )}
      </Drawer>
    </div>
  );
}
