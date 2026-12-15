import { AgentAiSettings } from "./agentai-settings";
import { AiHubMixSettings } from "./aihubmix-settings";
import { SanbaoSettings } from "./sanbao-settings";
import { SmartModelPanel } from "./smart-model-panel";
import { AssistantModelPickerConfigPanel } from "./assistant-model-picker-config";
import { AiDailyUsageDashboard } from "./ai-daily-usage-dashboard";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import {
  Alert,
  App,
  Button,
  Drawer,
  Empty,
  Input,
  Segmented,
  Select,
  Space,
  Spin,
  Switch,
  Table,
  Tabs,
  Tag,
  Tooltip,
} from "antd";
import {
  AudioOutlined,
  DownOutlined,
  EyeOutlined,
  InfoCircleOutlined,
  LinkOutlined,
  MessageOutlined,
  PictureOutlined,
  ReloadOutlined,
  RightOutlined,
  SearchOutlined,
  SettingOutlined,
  SyncOutlined,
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
import { BailianVoiceConnection } from "./aigc/bailian-voice-connection";
import { studioApi, type Item } from "./aigc/api";
import { RealtimeVoiceSettings } from "./realtime-voice-settings";
import { VoiceSettings } from "./assistant-realtime-panel";
import {
  ChannelHeader,
  ChannelPanel,
  ChannelStatusPill,
} from "./ai-channel-shell";
import "./ai-model-management.css";

const count = (n: number | null) =>
  n === null ? "—" : n.toLocaleString("zh-CN", { maximumFractionDigits: 0 });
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
  ready: "正常",
  configured: "已配置",
  unconfigured: "未配置",
  disabled: "已关闭",
  unavailable: "需重选",
  local: "本地",
};

/** 已停用、已迁移或纯本地免配置项：不在功能模型配置中显示（历史用量仍保留在「用量」页） */
const RETIRED_OR_LOCAL_IDS = new Set<AiFeatureId>([
  "assistant_browser",
  "product_ocr",
  "agentai_speech",
  "agentai_voice_clone",
]);

type MainTab = "models" | "connections" | "usage";
type ChannelKey =
  | "aihubmix"
  | "bailian"
  | "agentai"
  | "sanbao"
  | "specialized"
  | "smart";

function normalizeChannel(raw: string | null): ChannelKey {
  if (raw === "aihubmix") return "aihubmix";
  if (raw === "smart" || raw === "relay") return "smart";
  if (raw === "bailian" || raw === "voice") return "bailian";
  if (raw === "agentai") return "agentai";
  if (raw === "sanbao") return "sanbao";
  if (raw === "specialized" || raw === "aigc") return "specialized";
  return "aihubmix";
}

type UnifiedScenario = {
  key: string;
  title: string;
  desc: string;
  icon: ReactNode;
  primaryId: AiFeatureId;
  featureIds: AiFeatureId[];
  channel: ChannelKey;
  channelLabel: string;
  kind: "select" | "voice";
};

const UNIFIED_SCENARIOS: UnifiedScenario[] = [
  {
    key: "chat",
    title: "对话与分析",
    desc: "小序对话 · 经营分析 · AI 员工 · 检索",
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
    channel: "aihubmix",
    channelLabel: "AiHubMix",
    kind: "select",
  },
  {
    key: "vision",
    title: "识图与多模态",
    desc: "电脑识屏 · 商品标题与标准 · 视觉分镜 · 听写",
    icon: <EyeOutlined />,
    primaryId: "product_titles",
    featureIds: [
      "product_titles",
      "product_standards",
      "assistant_desktop",
      "aigc_compile",
      "browser_dictation",
    ],
    channel: "aihubmix",
    channelLabel: "AiHubMix",
    kind: "select",
  },
  {
    key: "image",
    title: "图像生成",
    desc: "小序图像创作 · AIGC 商品图与关键帧",
    icon: <PictureOutlined />,
    primaryId: "assistant_image",
    featureIds: ["assistant_image", "aigc_image"],
    channel: "agentai",
    channelLabel: "AgentAI",
    kind: "select",
  },
  {
    key: "video",
    title: "视频生成",
    desc: "AIGC 智能成片 · 服装口播视频",
    icon: <VideoCameraOutlined />,
    primaryId: "aigc_video",
    featureIds: ["aigc_video"],
    channel: "sanbao",
    channelLabel: "AgentAI / 三宝影像工坊",
    kind: "select",
  },
  {
    key: "voice",
    title: "语音与配音",
    desc: "小序实时通话 · 分段朗读 · 音色复刻配音",
    icon: <AudioOutlined />,
    primaryId: "voice_realtime",
    featureIds: [
      "voice_realtime",
      "voice_audio",
      "commerce_bailian_speech",
      "commerce_bailian_voice_enrollment",
    ],
    channel: "bailian",
    channelLabel: "阿里云百炼",
    kind: "voice",
  },
];

type DetailState = Pick<AiManagementRow, "name" | "usage" | "usageNote"> &
  Partial<
    Pick<
      AiManagementRow,
      "group" | "model" | "boundary" | "source" | "status" | "statusText" | "href" | "goalHref"
    >
  >;

type BailianSubView = "realtime" | "enrollment" | "tts";

/** 阿里云百炼统一渠道面板：以统一头部 + 分段切换整合实时语音通话、音色复刻与分段朗读 */
function BailianChannelHub({
  canAigc,
  saved,
}: {
  canAigc: boolean;
  saved: () => void;
}) {
  const user = useUser();
  const { message } = App.useApp();
  const [subView, setSubView] = useState<BailianSubView>("realtime");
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
  const [aigcConfig, setAigcConfig] = useState<Item>();
  const [aigcError, setAigcError] = useState("");
  useEffect(() => {
    if (!canAigc) return;
    void studioApi("/services")
      .then(setAigcConfig)
      .catch((e) => setAigcError((e as Error).message));
  }, [canAigc]);

  const rt = realtime.data;
  const statusTone = rt?.error
    ? "error"
    : rt?.ready
      ? "ok"
      : rt?.apiKeyConfigured || audio.data?.apiKeyConfigured
        ? "info"
        : "idle";
  const statusText = rt?.error
    ? "实时通话异常"
    : rt?.ready
      ? "实时通话已就绪"
      : rt?.apiKeyConfigured || audio.data?.apiKeyConfigured
        ? "已配置 · 待验证"
        : "未启用";

  const activeSubView: BailianSubView =
    subView === "enrollment" && !canAigc ? "realtime" : subView;

  return (
    <ChannelPanel>
      <ChannelHeader
        title="阿里云百炼"
        status={<ChannelStatusPill tone={statusTone}>{statusText}</ChannelStatusPill>}
        subtitle="北京业务空间 · 统一管理小序实时语音通话、服装口播音色复刻与分段朗读"
      />

      <div className="ai-ch-segmented-bar">
        <Segmented<BailianSubView>
          value={activeSubView}
          onChange={setSubView}
          options={[
            { value: "realtime", label: "实时语音通话" },
            ...(canAigc
              ? [{ value: "enrollment" as const, label: "音色复刻配音" }]
              : []),
            { value: "tts", label: "分段朗读与转写" },
          ]}
        />
      </div>

      {activeSubView === "realtime" && (
        <RealtimeVoiceSettings query={realtime} embedded />
      )}

      {activeSubView === "enrollment" && canAigc && (
        aigcError ? (
          <Alert type="error" showIcon title={aigcError} />
        ) : !aigcConfig ? (
          <Spin size="small" />
        ) : (
          <BailianVoiceConnection
            config={aigcConfig}
            disabled={false}
            onSaved={(updated) => {
              setAigcConfig(
                (current) =>
                  current && {
                    ...current,
                    revision: updated.revision,
                    bailianVoiceWorkspaceId: updated.bailianVoiceWorkspaceId,
                    bailianVoiceSource: updated.bailianVoiceSource,
                    secrets: {
                      ...current.secrets,
                      BAILIAN_VOICE_API_KEY:
                        updated.secrets?.BAILIAN_VOICE_API_KEY,
                    },
                  },
              );
              message.success("百炼音色连接已加密保存");
              saved();
            }}
          />
        )
      )}

      {activeSubView === "tts" && (
        <>
          <QueryState error={audio.error} reload={() => audio.refetch()} />
          {audio.isLoading && <Spin size="small" />}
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
      )}
    </ChannelPanel>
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
  const initialChannel: ChannelKey = audioEntry
    ? "agentai"
    : normalizeChannel(paramProvider);

  const [activeTab, setActiveTab] = useState<MainTab>(initialTab);
  const [activeChannel, setActiveChannel] =
    useState<ChannelKey>(initialChannel);
  const [days, setDays] = useState(30);
  const [search, setSearch] = useState("");
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [showZeroUsage, setShowZeroUsage] = useState(false);
  const [busy, setBusy] = useState<string>();
  const [detail, setDetail] = useState<DetailState>();

  useEffect(() => {
    if (audioEntry) {
      setActiveTab("connections");
      setActiveChannel("agentai");
      return;
    }
    if (
      paramTab === "models" ||
      paramTab === "connections" ||
      paramTab === "usage"
    ) {
      setActiveTab(paramTab);
    }
    if (paramProvider) {
      setActiveChannel(normalizeChannel(paramProvider));
    }
  }, [audioEntry, paramTab, paramProvider]);

  const navigateTab = (tab: MainTab, channel?: ChannelKey) => {
    setActiveTab(tab);
    if (channel) setActiveChannel(channel);
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        next.delete("agentai");
        if (tab === "models") {
          next.delete("tab");
          next.delete("provider");
        } else {
          next.set("tab", tab);
          if (tab === "connections" && (channel || activeChannel)) {
            next.set("provider", channel || activeChannel);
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
        client.invalidateQueries({ queryKey: ["assistant-picker-config"] }),
      ]);
      const sources = [
        ...(res.agentai.attempted
          ? [{ label: "AgentAI", ...res.agentai }]
          : []),
        ...(res.sanbao?.attempted
          ? [{ label: "三宝影像工坊", ...res.sanbao }]
          : []),
        ...res.stations.map((s) => ({
          label: s.name,
          ok: s.ok,
          modelCount: s.modelCount,
          error: s.error,
        })),
      ];
      if (!sources.length) {
        message.warning("请先在「算力渠道」中启用至少一个渠道");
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
        message.error(`目录同步失败：${failed.join("；")}`);
        return;
      }
      if (failed.length) {
        message.warning(
          `已同步 ${okSources}/${sources.length} 个渠道（${totalModels} 个模型），部分失败：${failed.join("；")}`,
        );
        return;
      }
      message.success(`已同步 ${okSources} 个渠道，共 ${totalModels} 个模型`);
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
    () => all.filter((row) => !RETIRED_OR_LOCAL_IDS.has(row.id)),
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
      message.success(`${row.name} 已更新`);
    } catch (e) {
      message.error((e as Error).message);
      await refresh();
    } finally {
      setBusy(undefined);
    }
  };

  const changeScenarioBatch = async (
    scenario: UnifiedScenario,
    model: string,
  ) => {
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
      message.success(
        res.skipped.length
          ? `「${scenario.title}」已更新 ${res.updated.length} 项（${res.skipped.length} 项保持原配置）`
          : `「${scenario.title}」已统一切换完成`,
      );
    } catch (e) {
      message.error((e as Error).message);
      await refresh();
    } finally {
      setBusy(undefined);
    }
  };

  const configureRowChannel = (row: AiManagementRow) => {
    if (
      row.mode === "voice" ||
      row.id === "commerce_bailian_speech" ||
      row.id === "commerce_bailian_voice_enrollment"
    ) {
      navigateTab("connections", "bailian");
    } else if (row.mode === "agentai" || row.id === "assistant_image" || row.id === "aigc_image") {
      navigateTab("connections", "agentai");
    } else if (row.id === "aigc_video") {
      navigateTab("connections", "sanbao");
    } else if (row.group === "AIGC") {
      navigateTab("connections", "specialized");
    } else {
      navigateTab("connections", "aihubmix");
    }
  };

  const unavailableCount = activeFeatures.filter(
    (r) => r.status === "unavailable",
  ).length;

  const filteredFeatures = useMemo(() => {
    const keyword = search.trim().toLowerCase();
    if (!keyword) return activeFeatures;
    return activeFeatures.filter((row) =>
      `${row.name} ${row.model} ${row.source} ${row.group}`
        .toLowerCase()
        .includes(keyword),
    );
  }, [activeFeatures, search]);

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
    return { requests, successRate, totalTokens, amounts };
  }, [all]);

  const usageRows = useMemo(() => {
    const list = showZeroUsage
      ? all
      : all.filter(
          (r) =>
            r.usage.requests > 0 ||
            (r.usage.totalTokens ?? 0) > 0 ||
            r.usage.amounts.length > 0,
        );
    return [...list].sort(
      (a, b) =>
        (b.usage.totalTokens ?? 0) - (a.usage.totalTokens ?? 0) ||
        b.usage.requests - a.usage.requests,
    );
  }, [all, showZeroUsage]);

  /** 纯粹按算力供应商/渠道归类，不混入业务功能名 */
  const channelNavItems: {
    key: ChannelKey;
    label: string;
    role: string;
    dot: "ok" | "warn" | "idle";
  }[] = useMemo(() => {
    const dotOfIds = (ids: AiFeatureId[]): "ok" | "warn" | "idle" => {
      const rows = ids
        .map((id) => rowById.get(id))
        .filter((r): r is AiManagementRow => Boolean(r));
      if (rows.some((r) => r.status === "unavailable")) return "warn";
      if (rows.some((r) => r.status === "ready" || r.status === "configured"))
        return "ok";
      return "idle";
    };
    return [
      {
        key: "aihubmix",
        label: "AiHubMix",
        role: "对话 · 识图 · 推理",
        dot: dotOfIds(["assistant_chat", "product_titles"]),
      },
      {
        key: "bailian",
        label: "阿里云百炼",
        role: "实时语音 · 配音",
        dot: dotOfIds([
          "voice_realtime",
          "voice_audio",
          "commerce_bailian_speech",
        ]),
      },
      {
        key: "agentai",
        label: "AgentAI",
        role: "图像 · 视频",
        dot: dotOfIds(["assistant_image", "aigc_image"]),
      },
      {
        key: "sanbao",
        label: "三宝影像工坊",
        role: "真人视频",
        dot: dotOfIds(["aigc_video"]),
      },
      {
        key: "specialized",
        label: "专项扩展渠道",
        role: "fal · 数字人",
        dot: dotOfIds(["aigc_lip_sync", "aigc_depth", "aigc_digitalhuman"]),
      },
      {
        key: "smart",
        label: "算力中转站与智选",
        role: "自建站 · 路由策略",
        dot: dotOfIds(["assistant_chat", "assistant_employee"]),
      },
    ];
  }, [rowById]);

  const renderScenarioRow = (scenario: UnifiedScenario) => {
    const rows = scenario.featureIds
      .map((id) => rowById.get(id))
      .filter((r): r is AiManagementRow => Boolean(r));
    const primary = rowById.get(scenario.primaryId) || rows[0];
    const hasUnavailable = rows.some((r) => r.status === "unavailable");
    const hasReady = rows.some((r) => r.status === "ready");
    const allUnconfigured =
      rows.length > 0 &&
      rows.every((r) => ["unconfigured", "disabled"].includes(r.status));
    const dotClass = hasUnavailable
      ? "is-error"
      : hasReady
        ? "is-ok"
        : allUnconfigured
          ? "is-idle"
          : "is-warn";

    if (scenario.kind === "voice") {
      const rt = rowById.get("voice_realtime");
      return (
        <div key={scenario.key} className="ai-clean-row">
          <div className="ai-clean-row-left">
            <span className="ai-clean-icon">{scenario.icon}</span>
            <div className="ai-clean-meta">
              <div className="ai-clean-title">
                <strong>{scenario.title}</strong>
                <span className={`ai-clean-dot ${dotClass}`} />
              </div>
              <span className="ai-clean-desc">{scenario.desc}</span>
            </div>
          </div>
          <div className="ai-clean-row-right">
            <span className="ai-clean-voice-val">
              {rt?.model || "未配置"}
            </span>
            <Button
              size="middle"
              onClick={() => navigateTab("connections", "bailian")}
            >
              配置百炼渠道
            </Button>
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
      !!busy || !selectableRows.length || (scenario.key === "video" && !canAigc);

    return (
      <div
        key={scenario.key}
        className={`ai-clean-row${hasUnavailable ? " is-alert" : ""}`}
      >
        <div className="ai-clean-row-left">
          <span className="ai-clean-icon">{scenario.icon}</span>
          <div className="ai-clean-meta">
            <div className="ai-clean-title">
              <strong>{scenario.title}</strong>
              <span
                className={`ai-clean-dot ${dotClass}`}
                title={
                  hasUnavailable
                    ? "部分配置已失效，请重新选择"
                    : hasReady
                      ? "已接通"
                      : allUnconfigured
                        ? "待配置渠道"
                        : "已配置"
                }
              />
            </div>
            <span className="ai-clean-desc">{scenario.desc}</span>
          </div>
        </div>
        <div className="ai-clean-row-right">
          <Select
            className="ai-clean-select"
            aria-label={`${scenario.title}默认模型`}
            value={isBrokenSelection ? undefined : unifiedSelection}
            placeholder={
              isBrokenSelection
                ? "原模型已失效，请重选"
                : distinctSelections.size > 1
                  ? "已按功能自定义（选择可统一）"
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
          <Tooltip title={`前往算力渠道：${scenario.channelLabel}`}>
            <Button
              type="text"
              className="ai-clean-link-btn"
              icon={<LinkOutlined />}
              aria-label={`配置${scenario.channelLabel}`}
              onClick={() => navigateTab("connections", scenario.channel)}
            />
          </Tooltip>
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
        <Select
          size="small"
          style={{ width: "100%", maxWidth: 300 }}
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
                    label: `${row.model}（已失效）`,
                    disabled: true,
                  },
                ]
              : []),
            ...row.choices.map((choice) => ({
              value: choice.value,
              label: choice.label + (choice.available ? "" : " · 未配置密钥"),
              disabled: !choice.available,
            })),
          ]}
        />
      );
    }
    return (
      <Space size={8}>
        <span className="ai-clean-muted">{row.model}</span>
        <Button
          size="small"
          type="link"
          style={{ padding: 0 }}
          onClick={() => configureRowChannel(row)}
          disabled={row.mode === "aigc" && !canAigc}
        >
          配置渠道
        </Button>
      </Space>
    );
  };

  return (
    <div className="ai-management">
      <Header
        title="AI 模型管理"
        subtitle="功能模型配置、算力渠道与用量"
        extra={
          <Space size={8}>
            <Button
              icon={<SyncOutlined spin={busy === "__sync_all__"} />}
              loading={busy === "__sync_all__"}
              disabled={!!busy}
              onClick={() => void syncAllModels()}
            >
              同步目录
            </Button>
            <Tooltip title="刷新">
              <Button
                icon={<ReloadOutlined />}
                aria-label="刷新模型管理"
                loading={q.isFetching}
                onClick={() => q.refetch()}
              />
            </Tooltip>
          </Space>
        }
      />
      <QueryState error={q.error} reload={() => q.refetch()} />

      <Tabs
        className="ai-mgmt-main-tabs"
        activeKey={activeTab}
        onChange={(key) => navigateTab(key as MainTab)}
        items={[
          {
            key: "models",
            label: "功能模型配置",
            children: (
              <div className="ai-clean-workspace">
                <div className="ai-clean-main">
                  {unavailableCount > 0 && (
                    <Alert
                      type="error"
                      showIcon
                      title={`${unavailableCount} 项功能的模型配置已失效，在下方重新选择即可一键修复`}
                    />
                  )}

                  <div className="ai-clean-panel">
                    {UNIFIED_SCENARIOS.map(renderScenarioRow)}
                  </div>

                  <AssistantModelPickerConfigPanel />

                  <div className="ai-clean-advanced">
                    <button
                      type="button"
                      className="ai-clean-advanced-toggle"
                      onClick={() => setAdvancedOpen((v) => !v)}
                      aria-expanded={advancedOpen}
                    >
                      {advancedOpen ? <DownOutlined /> : <RightOutlined />}
                      <span>按功能单独微调</span>
                      <span className="ai-clean-advanced-count">
                        {activeFeatures.length} 项
                      </span>
                    </button>

                    {advancedOpen && (
                      <div className="ai-clean-advanced-body">
                        <div className="ai-clean-advanced-bar">
                          <Input
                            allowClear
                            size="small"
                            prefix={<SearchOutlined />}
                            placeholder="筛选功能或模型"
                            aria-label="搜索 AI 功能"
                            value={search}
                            onChange={(e) => setSearch(e.target.value)}
                            style={{ width: 220 }}
                          />
                        </div>
                        <Table<AiManagementRow>
                          className="ai-clean-table"
                          rowKey="id"
                          loading={q.isLoading}
                          dataSource={filteredFeatures}
                          pagination={false}
                          size="small"
                          locale={{
                            emptyText: <Empty description="无匹配项" />,
                          }}
                          columns={[
                            {
                              title: "功能",
                              dataIndex: "name",
                              width: 220,
                              render: (_, row) => (
                                <span className="ai-clean-feat-name">
                                  {row.name}
                                </span>
                              ),
                            },
                            {
                              title: "模型",
                              render: (_, row) => renderFeatureRowModel(row),
                            },
                            {
                              title: "状态",
                              width: 96,
                              render: (_, row) => (
                                <Tooltip title={row.statusText}>
                                  <Tag color={statusColor[row.status]}>
                                    {statusShortLabel[row.status]}
                                  </Tag>
                                </Tooltip>
                              ),
                            },
                            {
                              title: "",
                              width: 48,
                              align: "right",
                              render: (_, row) => (
                                <Button
                                  size="small"
                                  type="text"
                                  icon={<InfoCircleOutlined />}
                                  aria-label={`查看${row.name}详情`}
                                  onClick={() => setDetail(row)}
                                />
                              ),
                            },
                          ]}
                        />
                      </div>
                    )}
                  </div>
                </div>

                <aside className="ai-clean-aside">
                  <div className="ai-clean-side-card">
                    <div className="ai-clean-side-head">
                      <strong>算力渠道</strong>
                      <button
                        type="button"
                        className="ai-clean-side-more"
                        onClick={() => navigateTab("connections", "aihubmix")}
                      >
                        管理 <RightOutlined />
                      </button>
                    </div>
                    <div className="ai-clean-channel-list">
                      {channelNavItems.map((item) => (
                        <button
                          key={item.key}
                          type="button"
                          className="ai-clean-channel-row"
                          onClick={() => navigateTab("connections", item.key)}
                        >
                          <span className="ai-clean-channel-name">
                            <span
                              className={`ai-clean-dot ${
                                item.dot === "ok"
                                  ? "is-ok"
                                  : item.dot === "warn"
                                    ? "is-error"
                                    : "is-idle"
                              }`}
                            />
                            {item.label}
                          </span>
                          <span className="ai-clean-channel-state">
                            {item.role}
                          </span>
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="ai-clean-side-card">
                    <div className="ai-clean-side-head">
                      <strong>近 {days || "全部"} 天用量</strong>
                      <button
                        type="button"
                        className="ai-clean-side-more"
                        onClick={() => navigateTab("usage")}
                      >
                        明细 <RightOutlined />
                      </button>
                    </div>
                    <div className="ai-clean-side-metrics">
                      <div>
                        <span>总调用</span>
                        <strong>{count(usageSummary.requests)}</strong>
                      </div>
                      <div>
                        <span>成功率</span>
                        <strong>{usageSummary.successRate}</strong>
                      </div>
                      <div>
                        <span>Token</span>
                        <strong>{count(usageSummary.totalTokens)}</strong>
                      </div>
                    </div>
                    {usageSummary.amounts.length > 0 && (
                      <div className="ai-clean-side-amount">
                        <span>已回传计费</span>
                        <strong>
                          {usageSummary.amounts
                            .map((a) => `${money(a.amount)} ${a.unit}`)
                            .join(" · ")}
                        </strong>
                      </div>
                    )}
                    {usageRows.length > 0 && (
                      <div className="ai-clean-top-usage">
                        <span className="ai-clean-top-label">主要消耗</span>
                        {usageRows.slice(0, 4).map((row) => (
                          <button
                            key={row.id}
                            type="button"
                            className="ai-clean-top-row"
                            onClick={() => setDetail(row)}
                          >
                            <span>{row.name}</span>
                            <code>
                              {row.usage.totalTokens
                                ? `${count(row.usage.totalTokens)} tok`
                                : `${count(row.usage.requests)} 次`}
                            </code>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                </aside>
              </div>
            ),
          },
          {
            key: "connections",
            label: "算力渠道",
            children: (
              <div className="ai-mgmt-connections-layout">
                <nav
                  className="ai-mgmt-provider-nav"
                  aria-label="算力渠道列表"
                >
                  {channelNavItems.map((item) => (
                    <button
                      key={item.key}
                      type="button"
                      className={`ai-mgmt-provider-item${activeChannel === item.key ? " is-active" : ""}`}
                      onClick={() => navigateTab("connections", item.key)}
                    >
                      <span className="ai-mgmt-provider-meta">
                        <span className="ai-mgmt-provider-name">
                          {item.label}
                        </span>
                        <span className="ai-mgmt-provider-role">
                          {item.role}
                        </span>
                      </span>
                      <span
                        className={`ai-clean-dot ${
                          item.dot === "ok"
                            ? "is-ok"
                            : item.dot === "warn"
                              ? "is-error"
                              : "is-idle"
                        }`}
                      />
                    </button>
                  ))}
                </nav>
                <div className="ai-mgmt-provider-body">
                  {activeChannel === "aihubmix" ? (
                    <AiHubMixSettings
                      onOpenSmart={() => navigateTab("connections", "smart")}
                      onApplied={() => {
                        void refresh();
                        void client.invalidateQueries({
                          queryKey: ["assistant-picker-config"],
                        });
                        void client.invalidateQueries({
                          queryKey: ["assistant-capabilities"],
                        });
                      }}
                    />
                  ) : activeChannel === "smart" ? (
                    <SmartModelPanel
                      onApplied={() => {
                        void refresh();
                        void client.invalidateQueries({
                          queryKey: ["assistant-picker-config"],
                        });
                        void client.invalidateQueries({
                          queryKey: ["assistant-capabilities"],
                        });
                      }}
                    />
                  ) : activeChannel === "bailian" ? (
                    <BailianChannelHub
                      canAigc={canAigc}
                      saved={() => {
                        void refresh();
                      }}
                    />
                  ) : activeChannel === "agentai" ? (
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
                  ) : activeChannel === "sanbao" ? (
                    <SanbaoSettings
                      saved={() => {
                        void refresh();
                        void client.invalidateQueries({
                          queryKey: ["aigc-settings"],
                        });
                      }}
                    />
                  ) : canAigc ? (
                    <ServiceSettings
                      mode="specialized"
                      onSaved={() => {
                        void refresh();
                      }}
                    />
                  ) : (
                    <Alert
                      type="warning"
                      title="需要 AIGC 使用与管理权限方可配置专项扩展渠道"
                    />
                  )}
                </div>
              </div>
            ),
          },
          {
            key: "usage",
            label: "用量",
            children: (
              <div className="ai-clean-container">
                <div style={{ marginBottom: 20 }}>
                  <AiDailyUsageDashboard
                    endpoint="/ai-model-management/daily-usage"
                    defaultDays={7}
                  />
                </div>
                <div className="ai-clean-usage-head">
                  <div className="ai-clean-stats">
                    <div>
                      <span>调用</span>
                      <strong>{count(usageSummary.requests)}</strong>
                    </div>
                    <div>
                      <span>成功率</span>
                      <strong>{usageSummary.successRate}</strong>
                    </div>
                    <div>
                      <span>Token</span>
                      <strong>{count(usageSummary.totalTokens)}</strong>
                    </div>
                    <div>
                      <span>计费</span>
                      <strong>
                        {usageSummary.amounts.length
                          ? usageSummary.amounts
                              .map((a) => `${money(a.amount)} ${a.unit}`)
                              .join(" · ")
                          : "—"}
                      </strong>
                    </div>
                  </div>
                  <Space size={12}>
                    <label className="ai-clean-switch-label">
                      <Switch
                        size="small"
                        checked={showZeroUsage}
                        onChange={setShowZeroUsage}
                      />
                      <span>含无调用项</span>
                    </label>
                    <Select
                      aria-label="用量统计周期"
                      size="small"
                      value={days}
                      onChange={setDays}
                      style={{ width: 112 }}
                      options={[
                        { value: 1, label: "近 24 小时" },
                        { value: 7, label: "近 7 天" },
                        { value: 30, label: "近 30 天" },
                        { value: 90, label: "近 90 天" },
                        { value: 0, label: "全部" },
                      ]}
                    />
                  </Space>
                </div>

                <div className="ai-clean-panel">
                  <Table<AiManagementRow>
                    className="ai-clean-table"
                    rowKey="id"
                    size="small"
                    pagination={false}
                    dataSource={usageRows}
                    locale={{
                      emptyText: <Empty description="所选周期内暂无调用记录" />,
                    }}
                    columns={[
                      {
                        title: "功能",
                        dataIndex: "name",
                        width: 210,
                      },
                      {
                        title: "请求 / 成功",
                        width: 120,
                        render: (_, row) =>
                          `${count(row.usage.requests)} / ${count(row.usage.succeeded)}`,
                      },
                      {
                        title: "Token",
                        width: 120,
                        render: (_, row) => count(row.usage.totalTokens),
                      },
                      {
                        title: "计费",
                        render: (_, row) =>
                          row.usage.amounts.length
                            ? row.usage.amounts
                                .map((a) => `${money(a.amount)} ${a.unit}`)
                                .join(" · ")
                            : "—",
                      },
                      {
                        title: "",
                        width: 48,
                        align: "right",
                        render: (_, row) => (
                          <Button
                            size="small"
                            type="text"
                            icon={<InfoCircleOutlined />}
                            aria-label={`查看${row.name}用量明细`}
                            onClick={() => setDetail(row)}
                          />
                        ),
                      },
                    ]}
                  />
                </div>
              </div>
            ),
          },
        ]}
      />

      <Drawer
        title={detail?.name}
        open={!!detail}
        width={480}
        destroyOnHidden
        onClose={() => setDetail(undefined)}
      >
        {detail && (
          <div className="ai-management-detail">
            <dl className="ai-management-detail-meta">
              {detail.model && (
                <>
                  <dt>当前模型</dt>
                  <dd>
                    <code>{detail.model}</code>
                  </dd>
                </>
              )}
              {detail.source && (
                <>
                  <dt>算力渠道</dt>
                  <dd>{detail.source}</dd>
                </>
              )}
              {detail.statusText && (
                <>
                  <dt>状态</dt>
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
                  <dt>说明</dt>
                  <dd>{detail.boundary}</dd>
                </>
              )}
            </dl>
            <dl>
              <dt>请求 / 成功 / 失败</dt>
              <dd>
                {count(detail.usage.requests)} / {count(detail.usage.succeeded)}{" "}
                / {count(detail.usage.failed)}
              </dd>
              <dt>Token（输入 / 输出 / 合计）</dt>
              <dd>
                {count(detail.usage.inputTokens)} /{" "}
                {count(detail.usage.outputTokens)} /{" "}
                {count(detail.usage.totalTokens)}
              </dd>
              <dt>积分 / 金额</dt>
              <dd>
                {detail.usage.amounts.length
                  ? detail.usage.amounts
                      .map((a) => `${money(a.amount)} ${a.unit}`)
                      .join(" · ")
                  : "—"}
              </dd>
              <dt>最近成功</dt>
              <dd>{time(detail.usage.lastSuccessAt)}</dd>
              {detail.usage.lastError && (
                <>
                  <dt>最近错误</dt>
                  <dd>
                    <code>{detail.usage.lastError}</code>
                  </dd>
                </>
              )}
            </dl>
            {detail.href && (
              <div style={{ marginTop: 18 }}>
                <Link to={detail.href}>
                  <Button size="small" icon={<SettingOutlined />}>
                    打开功能页
                  </Button>
                </Link>
                {detail.goalHref && (
                  <Link to={detail.goalHref} style={{ marginLeft: 8 }}>
                    <Button size="small">打开目标工作台</Button>
                  </Link>
                )}
              </div>
            )}
          </div>
        )}
      </Drawer>
    </div>
  );
}
