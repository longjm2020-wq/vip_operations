import { AgentAiSettings } from "./agentai-settings";
import { RunwareSettings } from "./runware-settings";
import { SanbaoSettings } from "./sanbao-settings";
import { SmartModelPanel } from "./smart-model-panel";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import {
  Alert,
  App,
  Badge,
  Button,
  Card,
  Collapse,
  Drawer,
  Empty,
  Input,
  Segmented,
  Select,
  Space,
  Table,
  Tabs,
  Tag,
  Tooltip,
} from "antd";
import {
  ApiOutlined,
  ArrowRightOutlined,
  AudioOutlined,
  BarChartOutlined,
  EyeOutlined,
  InfoCircleOutlined,
  MessageOutlined,
  PictureOutlined,
  ReloadOutlined,
  SearchOutlined,
  SettingOutlined,
  SlidersOutlined,
  ThunderboltOutlined,
  VideoCameraOutlined,
} from "@ant-design/icons";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useSearchParams } from "react-router-dom";
import type {
  AiFeatureId,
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

const statusColor: Record<AiManagementRow["status"], string> = {
  ready: "green",
  configured: "gold",
  unconfigured: "default",
  disabled: "default",
  unavailable: "red",
  local: "blue",
};

const statusShortLabel: Record<AiManagementRow["status"], string> = {
  ready: "已接通",
  configured: "已配置",
  unconfigured: "未配置",
  disabled: "已关闭",
  unavailable: "需重选",
  local: "本地运行",
};

/** 历史已停用、纯本地免配置或已合并重复占位的功能项，默认收进底部折叠区，不干扰主配置视图 */
const ARCHIVED_OR_LOCAL_IDS = new Set<AiFeatureId>([
  "assistant_browser",
  "product_ocr",
  "agentai_speech",
  "agentai_voice_clone",
]);

type MainTab = "models" | "connections" | "usage";
type ProviderKey = "runware" | "smart" | "agentai" | "sanbao" | "voice" | "aigc";

type UnifiedScenario = {
  key: string;
  title: string;
  desc: string;
  icon: ReactNode;
  primaryId: AiFeatureId;
  featureIds: AiFeatureId[];
  provider: ProviderKey;
  providerLabel: string;
  kind: "select" | "voice";
};

const UNIFIED_SCENARIOS: UnifiedScenario[] = [
  {
    key: "chat",
    title: "对话与分析",
    desc: "小序互动对话、经营分析、AI 员工、网页检索与意图识别",
    icon: <MessageOutlined />,
    primaryId: "assistant_chat",
    featureIds: [
      "assistant_chat",
      "compass_analysis",
      "assistant_employee",
      "assistant_search",
      "assistant_intent",
      "assistant_website",
    ],
    provider: "runware",
    providerLabel: "Runware / 中转站",
    kind: "select",
  },
  {
    key: "vision",
    title: "识图与多模态",
    desc: "电脑识屏、商品标题与标准适配、AIGC 视觉分镜、语音听写",
    icon: <EyeOutlined />,
    primaryId: "product_titles",
    featureIds: [
      "product_titles",
      "product_standards",
      "assistant_desktop",
      "aigc_compile",
      "browser_dictation",
    ],
    provider: "runware",
    providerLabel: "Runware / 中转站",
    kind: "select",
  },
  {
    key: "image",
    title: "图像生成",
    desc: "小序图像创作与 AIGC 商品图、视频关键帧",
    icon: <PictureOutlined />,
    primaryId: "assistant_image",
    featureIds: ["assistant_image", "aigc_image"],
    provider: "agentai",
    providerLabel: "AgentAI 连接",
    kind: "select",
  },
  {
    key: "video",
    title: "视频生成",
    desc: "AIGC 智能成片与服装口播视频生成",
    icon: <VideoCameraOutlined />,
    primaryId: "aigc_video",
    featureIds: ["aigc_video"],
    provider: "sanbao",
    providerLabel: "AgentAI / 三宝连接",
    kind: "select",
  },
  {
    key: "voice",
    title: "语音通话与配音",
    desc: "小序实时语音通话、分段朗读与百炼音色复刻配音",
    icon: <AudioOutlined />,
    primaryId: "voice_realtime",
    featureIds: [
      "voice_realtime",
      "voice_audio",
      "commerce_bailian_speech",
      "commerce_bailian_voice_enrollment",
    ],
    provider: "voice",
    providerLabel: "语音与配音连接",
    kind: "voice",
  },
];

type DetailState = Pick<AiManagementRow, "name" | "usage" | "usageNote"> &
  Partial<
    Pick<
      AiManagementRow,
      "group" | "model" | "boundary" | "source" | "status" | "statusText" | "href"
    >
  >;

function VoiceConnectionsHub({ saved }: { saved: () => void }) {
  const user = useUser();
  const realtime = useQuery({
    queryKey: ["assistant-realtime", user.id],
    enabled: true,
    queryFn: async () =>
      (await api("/my-workspace/assistant/realtime")).data as RealtimeStatus,
  });
  const audio = useQuery({
    queryKey: ["assistant-voice", user.id],
    enabled: true,
    queryFn: async () =>
      (await api("/my-workspace/assistant/voice")).data as AssistantVoiceStatus,
  });
  return (
    <div className="ai-mgmt-voice-hub">
      <div className="ai-mgmt-subblock">
        <h4>实时语音通话（小序语音对话）</h4>
        <RealtimeVoiceSettings query={realtime} />
      </div>
      <div className="ai-mgmt-subblock">
        <h4>分段朗读与音频转写（百炼 + Runware）</h4>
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
      </div>
    </div>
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
  const [params, setParams] = useSearchParams();
  const audioEntry = params.get("agentai") === "audio";
  const paramTab = params.get("tab");
  const paramProvider = params.get("provider");

  const initialTab: MainTab = audioEntry
    ? "connections"
    : paramTab === "connections" || paramTab === "usage"
      ? paramTab
      : "models";
  const validProviders: ProviderKey[] = [
    "runware",
    "smart",
    "agentai",
    "sanbao",
    "voice",
    "aigc",
  ];
  const initialProvider: ProviderKey = audioEntry
    ? "agentai"
    : paramProvider && (validProviders as string[]).includes(paramProvider)
      ? (paramProvider as ProviderKey)
      : "runware";

  const [activeTab, setActiveTab] = useState<MainTab>(initialTab);
  const [activeProvider, setActiveProvider] =
    useState<ProviderKey>(initialProvider);
  const [days, setDays] = useState(30);
  const [search, setSearch] = useState("");
  const [group, setGroup] = useState("全部");
  const [busy, setBusy] = useState<string>();
  const [detail, setDetail] = useState<DetailState>();

  useEffect(() => {
    if (audioEntry) {
      setActiveTab("connections");
      setActiveProvider("agentai");
      return;
    }
    if (paramTab === "models" || paramTab === "connections" || paramTab === "usage") {
      setActiveTab(paramTab);
    }
    if (paramProvider && (validProviders as string[]).includes(paramProvider)) {
      setActiveProvider(paramProvider as ProviderKey);
    }
  }, [audioEntry, paramTab, paramProvider]);

  const navigateTab = (tab: MainTab, provider?: ProviderKey) => {
    setActiveTab(tab);
    if (provider) setActiveProvider(provider);
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        next.delete("agentai");
        if (tab === "models") {
          next.delete("tab");
          next.delete("provider");
        } else {
          next.set("tab", tab);
          if (tab === "connections" && (provider || activeProvider)) {
            next.set("provider", provider || activeProvider);
          } else {
            next.delete("provider");
          }
        }
        return next;
      },
      { replace: true },
    );
  };

  const q = useQuery({
    queryKey: ["ai-model-management", days],
    queryFn: async () =>
      (await api(`/ai-model-management?days=${days}`)).data as AiManagement,
  });

  const refresh = async () => {
    await Promise.all([
      client.invalidateQueries({ queryKey: ["ai-model-management"] }),
      client.invalidateQueries({ queryKey: ["assistant-capabilities"] }),
      client.invalidateQueries({ queryKey: ["compass-ai-settings"] }),
      client.invalidateQueries({ queryKey: ["employee-catalog"] }),
    ]);
  };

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
      ]);
      const sources = [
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
        message.warning("尚未启用任何模型连接或中转站，请先在「API 连接与智选」中接入");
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
        `已更新全部 ${okSources} 个已启用来源的目录（共 ${totalModels} 个模型）`,
      );
    } catch (e) {
      message.error((e as Error).message);
    } finally {
      setBusy(undefined);
    }
  };

  const data = q.data;
  const all = data?.features || [];
  const rowById = useMemo(
    () => new Map(all.map((row) => [row.id, row])),
    [all],
  );
  const activeFeatures = useMemo(
    () => all.filter((row) => !ARCHIVED_OR_LOCAL_IDS.has(row.id)),
    [all],
  );
  const archivedFeatures = useMemo(
    () => all.filter((row) => ARCHIVED_OR_LOCAL_IDS.has(row.id)),
    [all],
  );

  const canAigc =
    user.permissions.includes("aigc.manage") &&
    user.permissions.includes("aigc.use");

  const changeSingle = async (row: AiManagementRow, model: string) => {
    if (model === row.selection) return;
    setBusy(row.id);
    try {
      await api("/ai-model-management", "POST", {
        feature: row.id,
        model,
        revision: row.revision,
      });
      await refresh();
      message.success(
        `${row.name} 已更新${row.group === "AIGC" ? "（约 10 秒内生效）" : ""}`,
      );
    } catch (e) {
      message.error((e as Error).message);
      await refresh();
    } finally {
      setBusy(undefined);
    }
  };

  const changeScenarioBatch = async (scenario: UnifiedScenario, model: string) => {
    const selectableIds = scenario.featureIds.filter((id) => {
      const row = rowById.get(id);
      return row && row.mode === "select" && (row.group !== "AIGC" || canAigc);
    });
    if (!selectableIds.length) return;
    setBusy(`scenario:${scenario.key}`);
    try {
      const res = (
        await api("/ai-model-management/batch", "POST", {
          features: selectableIds,
          model,
        })
      ).data as {
        updated: string[];
        skipped: { feature: string; reason: string }[];
      };
      await refresh();
      if (res.skipped.length) {
        message.success(
          `「${scenario.title}」已统一更新 ${res.updated.length} 项功能（${res.skipped.length} 项因能力限制保持原配置）`,
        );
      } else {
        message.success(
          `「${scenario.title}」全部 ${res.updated.length} 项功能已统一切换完成`,
        );
      }
    } catch (e) {
      message.error((e as Error).message);
      await refresh();
    } finally {
      setBusy(undefined);
    }
  };

  const configureRow = (row: AiManagementRow) => {
    if (row.mode === "voice") {
      navigateTab("connections", "voice");
    } else if (row.mode === "agentai") {
      navigateTab("connections", "agentai");
    } else if (row.group === "AIGC") {
      navigateTab("connections", "aigc");
    } else {
      navigateTab("connections", "runware");
    }
  };

  const readyCount = activeFeatures.filter(
    (r) => r.status === "ready" || r.status === "configured",
  ).length;
  const issueFeatures = activeFeatures.filter((r) =>
    ["unavailable", "unconfigured", "disabled"].includes(r.status),
  );
  const unavailableFeatures = activeFeatures.filter(
    (r) => r.status === "unavailable",
  );

  const filteredFeatures = useMemo(() => {
    const keyword = search.trim().toLowerCase();
    return activeFeatures.filter(
      (row) =>
        (group === "全部" || row.group === group) &&
        (!keyword ||
          `${row.name} ${row.model} ${row.source} ${row.group}`
            .toLowerCase()
            .includes(keyword)),
    );
  }, [activeFeatures, group, search]);

  // 用量汇总统计
  const usageSummary = useMemo(() => {
    let requests = 0;
    let succeeded = 0;
    let totalTokens = 0;
    const unitMap = new Map<string, number>();
    for (const row of all) {
      requests += row.usage.requests;
      succeeded += row.usage.succeeded;
      if (row.usage.totalTokens) totalTokens += row.usage.totalTokens;
      for (const a of row.usage.amounts) {
        unitMap.set(a.unit, (unitMap.get(a.unit) ?? 0) + a.amount);
      }
    }
    const amounts = [...unitMap.entries()].map(([unit, amount]) => ({
      unit,
      amount,
    }));
    const successRate =
      requests > 0 ? `${((succeeded / requests) * 100).toFixed(1)}%` : "—";
    return { requests, succeeded, successRate, totalTokens, amounts };
  }, [all]);

  const usageRows = useMemo(
    () =>
      [...all].sort(
        (a, b) =>
          (b.usage.totalTokens ?? 0) - (a.usage.totalTokens ?? 0) ||
          b.usage.requests - a.usage.requests,
      ),
    [all],
  );

  const providerNavItems: {
    key: ProviderKey;
    label: string;
    desc: string;
    status: "ok" | "warn" | "idle";
  }[] = useMemo(() => {
    const chatRow = rowById.get("assistant_chat");
    const imgRow = rowById.get("assistant_image");
    const videoRow = rowById.get("aigc_video");
    const voiceRow = rowById.get("voice_realtime");
    const bailianSpeech = rowById.get("commerce_bailian_speech");
    const statusOf = (row?: AiManagementRow): "ok" | "warn" | "idle" =>
      !row
        ? "idle"
        : row.status === "ready" || row.status === "configured"
          ? "ok"
          : row.status === "unavailable"
            ? "warn"
            : "idle";
    return [
      {
        key: "runware",
        label: "Runware 连接",
        desc: "对话、分析、识图主力线路",
        status: statusOf(chatRow),
      },
      {
        key: "smart",
        label: "算力中转站与智选",
        desc: "自定义中转站与多模型测速优选",
        status: "idle",
      },
      {
        key: "agentai",
        label: "AgentAI 连接",
        desc: "图像生成与视频生成目录",
        status: statusOf(imgRow),
      },
      {
        key: "sanbao",
        label: "三宝影像工坊",
        desc: "真人视频生成线路",
        status: statusOf(videoRow),
      },
      {
        key: "voice",
        label: "小序语音连接",
        desc: "实时通话与分段朗读",
        status: statusOf(voiceRow),
      },
      {
        key: "aigc",
        label: "AIGC 扩展服务",
        desc: "百炼复刻配音、对口型、数字人",
        status: statusOf(bailianSpeech),
      },
    ];
  }, [rowById]);

  const renderUnifiedCard = (scenario: UnifiedScenario) => {
    const rows = scenario.featureIds
      .map((id) => rowById.get(id))
      .filter((r): r is AiManagementRow => Boolean(r));
    const primary = rowById.get(scenario.primaryId) || rows[0];
    const hasUnavailable = rows.some((r) => r.status === "unavailable");
    const hasReady = rows.some((r) => r.status === "ready");
    const allUnconfigured =
      rows.length > 0 &&
      rows.every((r) => ["unconfigured", "disabled"].includes(r.status));
    const badgeStatus: "error" | "success" | "warning" | "default" =
      hasUnavailable
        ? "error"
        : hasReady
          ? "success"
          : allUnconfigured
            ? "default"
            : "warning";
    const badgeText = hasUnavailable
      ? "存在失效配置"
      : hasReady
        ? "已接通"
        : allUnconfigured
          ? "待配置连接"
          : "已配置";

    if (scenario.kind === "voice") {
      const rt = rowById.get("voice_realtime");
      const tts = rowById.get("commerce_bailian_speech");
      return (
        <div key={scenario.key} className="ai-mgmt-scenario-card">
          <div className="ai-mgmt-scenario-head">
            <span className="ai-mgmt-scenario-icon">{scenario.icon}</span>
            <div className="ai-mgmt-scenario-title">
              <strong>{scenario.title}</strong>
              <span>{scenario.desc}</span>
            </div>
            <Badge status={badgeStatus} text={badgeText} />
          </div>
          <div className="ai-mgmt-voice-summary">
            <div>
              <span className="ai-mgmt-kv-label">实时通话</span>
              <code>{rt?.model || "未配置"}</code>
            </div>
            <div>
              <span className="ai-mgmt-kv-label">口播配音</span>
              <code>{tts?.model || "未配置"}</code>
            </div>
          </div>
          <div className="ai-mgmt-scenario-foot">
            <Button
              size="small"
              type="link"
              onClick={() => navigateTab("connections", "voice")}
            >
              配置实时通话与朗读 <ArrowRightOutlined />
            </Button>
            {canAigc && (
              <Button
                size="small"
                type="link"
                onClick={() => navigateTab("connections", "aigc")}
              >
                百炼配音连接
              </Button>
            )}
          </div>
        </div>
      );
    }

    const selectableRows = rows.filter(
      (r) => r.mode === "select" && (r.group !== "AIGC" || canAigc),
    );
    const choices = primary?.choices || [];
    const distinctSelections = new Set(
      selectableRows.map((r) => r.selection || ""),
    );
    const unifiedSelection =
      distinctSelections.size === 1 ? selectableRows[0]?.selection : undefined;
    const isBrokenSelection =
      unifiedSelection !== undefined &&
      unifiedSelection !== "" &&
      !choices.some((c) => c.value === unifiedSelection);
    const selectDisabled =
      !!busy ||
      !selectableRows.length ||
      (scenario.key === "video" && !canAigc);

    return (
      <div
        key={scenario.key}
        className={`ai-mgmt-scenario-card${hasUnavailable ? " is-alert" : ""}`}
      >
        <div className="ai-mgmt-scenario-head">
          <span className="ai-mgmt-scenario-icon">{scenario.icon}</span>
          <div className="ai-mgmt-scenario-title">
            <strong>{scenario.title}</strong>
            <span>{scenario.desc}</span>
          </div>
          <Badge status={badgeStatus} text={badgeText} />
        </div>
        <div className="ai-mgmt-scenario-control">
          <Select
            style={{ width: "100%" }}
            aria-label={`${scenario.title}默认模型`}
            value={isBrokenSelection ? undefined : unifiedSelection}
            placeholder={
              isBrokenSelection
                ? "原模型已失效，请重新选择统一模型"
                : distinctSelections.size > 1
                  ? `已按功能自定义（${selectableRows.length} 项，选择可一键统一）`
                  : "选择默认模型"
            }
            loading={busy === `scenario:${scenario.key}`}
            disabled={selectDisabled}
            showSearch
            optionFilterProp="label"
            onChange={(model) => void changeScenarioBatch(scenario, model)}
            options={choices.map((choice) => ({
              value: choice.value,
              label:
                choice.label + (choice.available ? "" : " · 未配置密钥"),
              disabled: !choice.available,
            }))}
          />
          {primary?.model && (
            <div className="ai-mgmt-scenario-current">
              当前生效：<code>{primary.model}</code>
            </div>
          )}
        </div>
        <div className="ai-mgmt-scenario-foot">
          <span className="ai-mgmt-scenario-count">
            同步覆盖 {rows.length} 项功能
          </span>
          <Button
            size="small"
            type="link"
            onClick={() => navigateTab("connections", scenario.provider)}
          >
            {scenario.providerLabel} <ArrowRightOutlined />
          </Button>
        </div>
      </div>
    );
  };

  const renderFeatureRowModel = (row: AiManagementRow) => {
    if (row.mode === "select") {
      const missingChoice = !row.choices.some(
        (choice) => choice.value === row.selection,
      );
      return (
        <div className="ai-mgmt-inline-model">
          <Select
            size="middle"
            style={{ width: "100%" }}
            aria-label={`${row.name}的默认模型`}
            value={row.selection}
            loading={busy === row.id}
            disabled={!!busy || (row.group === "AIGC" && !canAigc)}
            showSearch
            optionFilterProp="label"
            onChange={(model) => void changeSingle(row, model)}
            options={[
              ...(missingChoice
                ? [
                    {
                      value: row.selection,
                      label: `${row.model}（当前配置已失效）`,
                      disabled: true,
                    },
                  ]
                : []),
              ...row.choices.map((choice) => ({
                value: choice.value,
                label:
                  choice.label + (choice.available ? "" : " · 未配置密钥"),
                disabled: !choice.available,
              })),
            ]}
          />
        </div>
      );
    }
    if (row.mode === "fixed") {
      return <span className="secondary">本地 / 浏览器内置，无需 API</span>;
    }
    return (
      <div className="ai-mgmt-inline-action">
        <code>{row.model}</code>
        <Button
          size="small"
          onClick={() => configureRow(row)}
          disabled={row.mode === "aigc" && !canAigc}
        >
          去配置连接
        </Button>
      </div>
    );
  };

  return (
    <div className="ai-management">
      <Header
        title="AI 模型管理"
        subtitle="全站模型分配、API 连接与用量统一配置中心"
        extra={
          <Space size={8} wrap>
            <Button
              type="primary"
              icon={<ThunderboltOutlined />}
              onClick={() => navigateTab("connections", "smart")}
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
          </Space>
        }
      />
      <QueryState error={q.error} reload={() => q.refetch()} />

      <Tabs
        className="ai-mgmt-main-tabs"
        activeKey={activeTab}
        onChange={(key) => navigateTab(key as MainTab)}
        tabBarExtraContent={
          <div className="ai-mgmt-top-pills">
            <Tag color="green">正常 {readyCount}</Tag>
            {issueFeatures.length > 0 && (
              <Tag color={unavailableFeatures.length > 0 ? "red" : "gold"}>
                待处理 {issueFeatures.length}
              </Tag>
            )}
          </div>
        }
        items={[
          {
            key: "models",
            label: (
              <span>
                <SlidersOutlined /> 模型分配
              </span>
            ),
            children: (
              <div className="ai-mgmt-section-stack">
                {unavailableFeatures.length > 0 && (
                  <Alert
                    type="error"
                    showIcon
                    title={`发现 ${unavailableFeatures.length} 项功能的模型配置已失效（原渠道已下线）`}
                    description="在下方「全站统一默认模型」中重新选择一次模型，即可一键覆盖并修复对应场景的全部功能。"
                  />
                )}

                <section className="ai-mgmt-block">
                  <div className="ai-mgmt-block-header">
                    <div>
                      <h3>全站统一默认模型</h3>
                      <p>
                        按能力场景一键配置，修改后自动同步到该场景下的所有关联功能，无需逐条重复设置
                      </p>
                    </div>
                  </div>
                  <div className="ai-mgmt-scenario-grid">
                    {UNIFIED_SCENARIOS.map(renderUnifiedCard)}
                  </div>
                </section>

                <section className="ai-mgmt-block">
                  <Card className="ai-management-card">
                    <div className="ai-mgmt-table-header">
                      <div>
                        <h3>按功能微调（高级）</h3>
                        <p>
                          仅在某个具体功能需要独立指定不同模型时调整；日常使用上方统一配置即可
                        </p>
                      </div>
                      <div className="ai-mgmt-table-filters">
                        <Input
                          allowClear
                          prefix={<SearchOutlined />}
                          placeholder="搜索功能或模型"
                          aria-label="搜索 AI 功能"
                          value={search}
                          onChange={(e) => setSearch(e.target.value)}
                          style={{ width: 220 }}
                        />
                        <Segmented
                          value={group}
                          onChange={(val) => setGroup(String(val))}
                          options={[
                            "全部",
                            ...new Set(activeFeatures.map((r) => r.group)),
                          ]}
                        />
                      </div>
                    </div>
                    <Table<AiManagementRow>
                      className="ai-mgmt-clean-table"
                      rowKey="id"
                      loading={q.isLoading}
                      dataSource={filteredFeatures}
                      pagination={false}
                      size="middle"
                      locale={{
                        emptyText: <Empty description="没有匹配的 AI 功能" />,
                      }}
                      columns={[
                        {
                          title: "功能",
                          dataIndex: "name",
                          width: 240,
                          render: (_, row) => (
                            <div className="ai-mgmt-feat-cell">
                              <div className="ai-mgmt-feat-top">
                                <strong>{row.name}</strong>
                                <Tooltip title={`前往${row.name}`}>
                                  <Link
                                    to={row.href}
                                    aria-label={`打开${row.name}`}
                                    className="ai-mgmt-feat-link"
                                  >
                                    <ArrowRightOutlined />
                                  </Link>
                                </Tooltip>
                              </div>
                              <span className="ai-mgmt-feat-sub">
                                {row.group} · {row.source.split(" · ")[0]}
                              </span>
                            </div>
                          ),
                        },
                        {
                          title: "正在使用的模型",
                          width: 340,
                          render: (_, row) => renderFeatureRowModel(row),
                        },
                        {
                          title: "状态",
                          width: 150,
                          render: (_, row) => (
                            <div className="ai-mgmt-status-cell">
                              <Tooltip title={row.statusText}>
                                <Tag color={statusColor[row.status]}>
                                  {statusShortLabel[row.status]}
                                </Tag>
                              </Tooltip>
                              {row.usage.lastSuccessAt && (
                                <span className="ai-mgmt-tiny-time">
                                  {time(row.usage.lastSuccessAt)}
                                </span>
                              )}
                            </div>
                          ),
                        },
                        {
                          title: "说明与用量",
                          width: 130,
                          align: "right",
                          render: (_, row) => (
                            <Button
                              size="small"
                              type="text"
                              icon={<InfoCircleOutlined />}
                              onClick={() => setDetail(row)}
                            >
                              详情
                            </Button>
                          ),
                        },
                      ]}
                    />
                  </Card>
                </section>

                {archivedFeatures.length > 0 && (
                  <Collapse
                    ghost
                    className="ai-mgmt-archived-collapse"
                    items={[
                      {
                        key: "archived",
                        label: `已停用、已合并或本地免配置项（${archivedFeatures.length} 项）`,
                        children: (
                          <Table<AiManagementRow>
                            rowKey="id"
                            size="small"
                            pagination={false}
                            dataSource={archivedFeatures}
                            columns={[
                              { title: "功能", dataIndex: "name", width: 220 },
                              { title: "当前状态", dataIndex: "statusText" },
                              {
                                title: "详情",
                                width: 90,
                                render: (_, row) => (
                                  <Button
                                    type="link"
                                    size="small"
                                    onClick={() => setDetail(row)}
                                  >
                                    查看
                                  </Button>
                                ),
                              },
                            ]}
                          />
                        ),
                      },
                    ]}
                  />
                )}
              </div>
            ),
          },
          {
            key: "connections",
            label: (
              <span>
                <ApiOutlined /> API 连接与智选
              </span>
            ),
            children: (
              <div className="ai-mgmt-connections-layout">
                <aside className="ai-mgmt-provider-nav" aria-label="API 服务商列表">
                  {providerNavItems.map((item) => (
                    <button
                      key={item.key}
                      type="button"
                      className={`ai-mgmt-provider-item${activeProvider === item.key ? " is-active" : ""}`}
                      onClick={() => navigateTab("connections", item.key)}
                    >
                      <div className="ai-mgmt-provider-item-top">
                        <strong>{item.label}</strong>
                        <Badge
                          status={
                            item.status === "ok"
                              ? "success"
                              : item.status === "warn"
                                ? "error"
                                : "default"
                          }
                        />
                      </div>
                      <span>{item.desc}</span>
                    </button>
                  ))}
                </aside>
                <Card className="ai-mgmt-provider-body">
                  {activeProvider === "runware" ? (
                    <RunwareSettings
                      saved={() => {
                        void refresh();
                        void client.invalidateQueries({
                          queryKey: ["assistant-employees"],
                        });
                      }}
                    />
                  ) : activeProvider === "smart" ? (
                    <SmartModelPanel
                      onApplied={() => {
                        void refresh();
                      }}
                    />
                  ) : activeProvider === "agentai" ? (
                    <AgentAiSettings
                      initialAudio={audioEntry}
                      onOpenSmart={() => navigateTab("connections", "smart")}
                      saved={() => {
                        void refresh();
                        void client.invalidateQueries({
                          queryKey: ["assistant-employees"],
                        });
                      }}
                    />
                  ) : activeProvider === "sanbao" ? (
                    <SanbaoSettings
                      saved={() => {
                        void refresh();
                        void client.invalidateQueries({
                          queryKey: ["aigc-settings"],
                        });
                      }}
                    />
                  ) : activeProvider === "voice" ? (
                    <VoiceConnectionsHub
                      saved={() => {
                        void refresh();
                      }}
                    />
                  ) : canAigc ? (
                    <ServiceSettings
                      onSaved={() => {
                        void refresh();
                      }}
                    />
                  ) : (
                    <Alert
                      type="warning"
                      title="需要 AIGC 使用与管理权限方可配置 AIGC 扩展服务"
                    />
                  )}
                </Card>
              </div>
            ),
          },
          {
            key: "usage",
            label: (
              <span>
                <BarChartOutlined /> 用量与账单
              </span>
            ),
            children: (
              <div className="ai-mgmt-section-stack">
                <div className="ai-mgmt-usage-bar">
                  <div className="ai-mgmt-usage-kpis">
                    <div className="ai-mgmt-kpi">
                      <span>调用总次数</span>
                      <strong>{count(usageSummary.requests)}</strong>
                    </div>
                    <div className="ai-mgmt-kpi">
                      <span>成功率</span>
                      <strong>{usageSummary.successRate}</strong>
                    </div>
                    <div className="ai-mgmt-kpi">
                      <span>累计 Token</span>
                      <strong>{count(usageSummary.totalTokens)}</strong>
                    </div>
                    <div className="ai-mgmt-kpi">
                      <span>已回传计费汇总</span>
                      <strong>
                        {usageSummary.amounts.length
                          ? usageSummary.amounts
                              .map((a) => `${money(a.amount)} ${a.unit}`)
                              .join(" · ")
                          : "暂无"}
                      </strong>
                    </div>
                  </div>
                  <Select
                    aria-label="用量统计周期"
                    value={days}
                    onChange={setDays}
                    style={{ width: 140 }}
                    options={[
                      { value: 1, label: "近 24 小时" },
                      { value: 7, label: "近 7 天" },
                      { value: 30, label: "近 30 天" },
                      { value: 90, label: "近 90 天" },
                      { value: 0, label: "全部已记录" },
                    ]}
                  />
                </div>

                <Card className="ai-management-card">
                  <Table<AiManagementRow>
                    rowKey="id"
                    size="middle"
                    pagination={false}
                    dataSource={usageRows}
                    columns={[
                      {
                        title: "功能",
                        dataIndex: "name",
                        width: 210,
                        render: (_, row) => (
                          <div className="ai-mgmt-feat-cell">
                            <strong>{row.name}</strong>
                            <span className="ai-mgmt-feat-sub">{row.group}</span>
                          </div>
                        ),
                      },
                      {
                        title: "请求次数",
                        width: 120,
                        render: (_, row) =>
                          row.usage.requests
                            ? `${count(row.usage.requests)}（成功 ${count(row.usage.succeeded)}）`
                            : "0",
                      },
                      {
                        title: "总 Token",
                        width: 130,
                        render: (_, row) => count(row.usage.totalTokens),
                      },
                      {
                        title: "积分 / 金额",
                        render: (_, row) =>
                          row.usage.amounts.length
                            ? row.usage.amounts
                                .map((a) => `${money(a.amount)} ${a.unit}`)
                                .join("；")
                            : row.id === "product_ocr"
                              ? "0（本地）"
                              : "未知",
                      },
                      {
                        title: "最近成功时间",
                        width: 170,
                        render: (_, row) => time(row.usage.lastSuccessAt),
                      },
                      {
                        title: "明细",
                        width: 90,
                        render: (_, row) => (
                          <Button
                            type="link"
                            size="small"
                            onClick={() => setDetail(row)}
                          >
                            查看
                          </Button>
                        ),
                      },
                    ]}
                  />
                </Card>

                {!!data?.historicalUsage?.length && (
                  <Collapse
                    ghost
                    items={[
                      {
                        key: "history",
                        label: `历史功能用量（${data.historicalUsage.length} 项）`,
                        children: (
                          <Table
                            rowKey="id"
                            size="small"
                            pagination={false}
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
                                    查看
                                  </Button>
                                ),
                              },
                            ]}
                          />
                        ),
                      },
                    ]}
                  />
                )}

                {data?.recordingSince && (
                  <p className="ai-management-note">
                    统一计量自 {time(data.recordingSince)}{" "}
                    开始；不同币种与供应商积分分别统计，不折算为估算账单。
                  </p>
                )}
              </div>
            ),
          },
        ]}
      />

      <Drawer
        title={detail?.name}
        open={!!detail}
        width={520}
        destroyOnHidden
        onClose={() => setDetail(undefined)}
      >
        {detail && (
          <div className="ai-management-detail">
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
                        color={
                          detail.status ? statusColor[detail.status] : "default"
                        }
                      >
                        {detail.statusText}
                      </Tag>
                    </dd>
                  </>
                )}
                {detail.boundary && (
                  <>
                    <dt>能力说明与边界</dt>
                    <dd>{detail.boundary}</dd>
                  </>
                )}
              </dl>
            )}
            <dl>
              <dt>请求与成功次数</dt>
              <dd>
                总计 {count(detail.usage.requests)} 次，成功{" "}
                {count(detail.usage.succeeded)} 次，失败{" "}
                {count(detail.usage.failed)} 次
              </dd>
              <dt>Token 消耗</dt>
              <dd>
                输入 {count(detail.usage.inputTokens)} · 输出{" "}
                {count(detail.usage.outputTokens)} · 合计{" "}
                {count(detail.usage.totalTokens)}
              </dd>
              {detail.usage.inputCharacters != null && (
                <>
                  <dt>配音输入字符数</dt>
                  <dd>{count(detail.usage.inputCharacters)} 字符</dd>
                </>
              )}
              {(detail.usage.inputVideoSeconds != null ||
                detail.usage.outputVideoSeconds != null) && (
                <>
                  <dt>视频生成秒数</dt>
                  <dd>
                    参考输入 {count(detail.usage.inputVideoSeconds ?? null)} 秒 ·
                    成片输出 {count(detail.usage.outputVideoSeconds ?? null)} 秒
                  </dd>
                </>
              )}
              <dt>积分 / 金额</dt>
              <dd>
                {detail.usage.amounts.length
                  ? detail.usage.amounts
                      .map((a) => `${money(a.amount)} ${a.unit}`)
                      .join("；")
                  : "未知"}
              </dd>
              <dt>最近成功调用</dt>
              <dd>
                {time(detail.usage.lastSuccessAt)}
                {detail.usage.lastModel ? `（${detail.usage.lastModel}）` : ""}
              </dd>
              {detail.usage.lastError && (
                <>
                  <dt>最近失败码</dt>
                  <dd>
                    <code>{detail.usage.lastError}</code>
                  </dd>
                </>
              )}
              <dt>计量说明</dt>
              <dd>{detail.usageNote}</dd>
            </dl>
            {detail.href && (
              <div style={{ marginTop: 20 }}>
                <Link to={detail.href}>
                  <Button icon={<SettingOutlined />}>前往该功能页面</Button>
                </Link>
              </div>
            )}
          </div>
        )}
      </Drawer>
    </div>
  );
}
