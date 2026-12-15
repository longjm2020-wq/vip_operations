import { useEffect, useMemo, useState } from "react";
import {
  Alert,
  App,
  Button,
  Checkbox,
  Collapse,
  Input,
  Select,
  Space,
  Spin,
  Switch,
  Table,
  Tag,
  Typography,
} from "antd";
import {
  CheckCircleOutlined,
  SafetyCertificateOutlined,
  SoundOutlined,
} from "@ant-design/icons";
import { useQuery } from "@tanstack/react-query";
import {
  qwenRealtimeModel,
  qwenRealtimeVoices,
  type RealtimeStatus,
} from "../../../packages/contracts/src/assistant-realtime";
import {
  bailianSpeechModel,
  bailianSystemSpeechVoices,
  type AssistantVoiceStatus,
} from "../../../packages/contracts/src/assistant-voice";
import {
  bailianCommerceVoiceModels,
  type BailianCommerceVoiceModel,
} from "../../../packages/contracts/src/bailian-commerce-voice";
import { api } from "./api";
import { QueryState, useUser } from "./shared";
import { studioApi, type Item } from "./aigc/api";
import { BailianVoiceConnection } from "./aigc/bailian-voice-connection";
import { RealtimeVoiceSettings } from "./realtime-voice-settings";
import { pcmBuffer } from "./voice-pcm";
import {
  ChannelHeader,
  ChannelPanel,
  ChannelSection,
  ChannelStatusPill,
} from "./ai-channel-shell";

const BAILIAN_ENDPOINT = "https://dashscope.aliyuncs.com（北京地域）";
const BAILIAN_KEYS_URL =
  "https://bailian.console.aliyun.com/?tab=model#/api-key";
const workspaceFormat = /^(?:ws|llm)-[a-zA-Z0-9_-]+$/;

const qwenVoiceLabels: Record<string, string> = {
  Tina: "甜甜 · 温暖",
  Serena: "苏瑶 · 温柔",
  Mia: "舒然 · 自然",
  Ryan: "甜茶 · 活力",
};

const bailianTtsVoiceLabels: Record<
  (typeof bailianSystemSpeechVoices)[number],
  string
> = {
  longanhuan: "longanhuan（活力女声）",
  longanyang: "longanyang（阳光男声）",
  longhuhu_v3: "longhuhu_v3（童声）",
  longpaopao_v3: "longpaopao_v3（故事播报）",
};

type ProbeModelResult = {
  id: BailianCommerceVoiceModel;
  status: "authorized" | "denied" | "unknown";
  note?: string;
};

type VoiceProbe = {
  checkedAt: string;
  source: "configured" | "saved";
  enrollment: {
    status: "reachable" | "unauthorized" | "unavailable";
    note?: string;
  };
  models: ProbeModelResult[];
};

type BailianModelRow = {
  id: string;
  name: string;
  kind: "realtime" | "tts" | "clone";
  roleTag: string;
  priceLabel?: string;
  description: string;
};

const BAILIAN_MODELS: BailianModelRow[] = [
  {
    id: qwenRealtimeModel,
    name: "Qwen 3.8 Omni Flash Realtime",
    kind: "realtime",
    roleTag: "实时语音",
    description: "小序实时语音通话，支持桌面端与浏览器持续聆听、开口打断",
  },
  ...bailianCommerceVoiceModels.map((m) => ({
    id: m.id,
    name: m.label,
    kind: (m.id === bailianSpeechModel ? "tts" : "clone") as "tts" | "clone",
    roleTag: m.id === bailianSpeechModel ? "朗读 · 配音" : "音色复刻",
    priceLabel: `¥${m.cnyPer10k}/万字`,
    description:
      m.id === bailianSpeechModel
        ? "小序分段朗读内置音色与服装口播复刻配音"
        : "服装口播音色克隆与复刻配音",
  })),
];

function playPcmBase64(base64?: string | null) {
  if (!base64 || typeof AudioContext === "undefined") return;
  try {
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    const ctx = new AudioContext();
    const source = ctx.createBufferSource();
    source.buffer = pcmBuffer(ctx, bytes);
    source.connect(ctx.destination);
    source.onended = () => {
      void ctx.close().catch(() => {});
    };
    source.start();
  } catch {
    /* 试听样例失败不阻断状态反馈 */
  }
}

/**
 * 阿里云百炼统一标准渠道面板
 * 与 AiHubMix、AgentAI、三宝影像工坊保持完全一致的头部、连接凭据条与可用模型目录布局。
 */
export function BailianSettings({
  canAigc,
  saved,
}: {
  canAigc: boolean;
  saved: () => void;
}) {
  const user = useUser();
  const { message, modal } = App.useApp();

  const realtime = useQuery({
    queryKey: ["assistant-realtime", user.id],
    queryFn: async () =>
      (await api("/my-workspace/assistant/realtime")).data as RealtimeStatus,
  });
  const audio = useQuery({
    queryKey: ["assistant-voice", user.id],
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
  const qwenProfile = rt?.profiles?.qwen;
  const isQwenActive = !rt?.provider || rt.provider === "qwen";

  const [enabled, setEnabled] = useState(false);
  const [workspaceId, setWorkspaceId] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [freeOnly, setFreeOnly] = useState(false);
  const [rtVoice, setRtVoice] = useState<string>(qwenRealtimeVoices[0]);
  const [dirty, setDirty] = useState(false);

  const [ttsEnabled, setTtsEnabled] = useState(true);
  const [ttsVoice, setTtsVoice] = useState<string>(bailianSystemSpeechVoices[0]);

  const [busy, setBusy] = useState("");
  const [probe, setProbe] = useState<VoiceProbe>();
  const [probeError, setProbeError] = useState("");
  const [search, setSearch] = useState("");
  const [kindFilter, setKindFilter] = useState<"all" | "realtime" | "voice">(
    "all",
  );

  useEffect(() => {
    if (!rt) return;
    setEnabled(rt.provider === "qwen" ? rt.enabled : false);
    setWorkspaceId(
      rt.profiles?.qwen?.workspaceId || aigcConfig?.bailianVoiceWorkspaceId || "",
    );
    setFreeOnly(rt.profiles?.qwen?.freeQuotaOnlyConfirmed ?? false);
    setRtVoice(
      (qwenRealtimeVoices as readonly string[]).includes(
        rt.profiles?.qwen?.voice || rt.voice,
      )
        ? rt.profiles?.qwen?.voice || rt.voice
        : qwenRealtimeVoices[0],
    );
    setDirty(false);
  }, [rt, aigcConfig?.bailianVoiceWorkspaceId]);

  useEffect(() => {
    if (!audio.data) return;
    setTtsEnabled(
      audio.data.provider === "bailian" ? audio.data.enabled : true,
    );
    setTtsVoice(
      (bailianSystemSpeechVoices as readonly string[]).includes(
        audio.data.voice,
      )
        ? audio.data.voice
        : bailianSystemSpeechVoices[0],
    );
  }, [audio.data]);

  const reloadAll = async () => {
    await Promise.all([
      realtime.refetch(),
      audio.refetch(),
      canAigc
        ? studioApi("/services")
            .then(setAigcConfig)
            .catch(() => {})
        : Promise.resolve(),
    ]);
    saved();
  };

  const qwenKeyConfigured = Boolean(
    qwenProfile?.apiKeyConfigured ||
      (isQwenActive && rt?.apiKeyConfigured) ||
      aigcConfig?.secrets?.BAILIAN_VOICE_API_KEY,
  );
  const aigcVoiceReady = Boolean(
    aigcConfig?.bailianVoiceSource === "voice"
      ? aigcConfig?.bailianVoiceWorkspaceId &&
          aigcConfig?.secrets?.BAILIAN_VOICE_API_KEY
      : aigcConfig?.bailianWorkspaceId &&
          aigcConfig?.secrets?.BAILIAN_VIDEO_API_KEY,
  );
  const hasLegacyOpenRouterKey = Boolean(
    audio.data?.profiles?.openrouter?.apiKeyConfigured,
  );

  const saveConnection = async (clearKey = false) => {
    if (!rt) return;
    const trimmedWorkspace = workspaceId.trim();
    if (!clearKey && !trimmedWorkspace) {
      message.warning("请填写阿里云百炼北京地域业务空间 ID");
      return;
    }
    if (!clearKey && enabled && !freeOnly) {
      message.warning("开启实时通话前，请先勾选“免费额度用完即停”确认");
      return;
    }
    setBusy("save");
    setProbeError("");
    try {
      await api("/my-workspace/assistant/realtime/settings", "POST", {
        version: rt.version,
        enabled: clearKey ? false : enabled,
        provider: "qwen",
        voice: rtVoice,
        workspaceId: trimmedWorkspace || qwenProfile?.workspaceId || "ws-clear",
        freeQuotaOnlyConfirmed: clearKey ? false : freeOnly,
        clearKey,
        ...(apiKey.trim() && !clearKey ? { apiKey: apiKey.trim() } : {}),
      });
      // 若拥有 AIGC 管理权限且非清除操作，同时把百炼北京连接同步复用至音色复刻配置
      if (
        canAigc &&
        !clearKey &&
        aigcConfig &&
        workspaceFormat.test(trimmedWorkspace) &&
        (apiKey.trim() || qwenProfile?.apiKeyConfigured || isQwenActive)
      ) {
        try {
          const updated = await studioApi(
            "/services/bailian-voice-connection",
            "PUT",
            {
              revision: aigcConfig.revision,
              bailianVoiceWorkspaceId: trimmedWorkspace,
              ...(apiKey.trim()
                ? { apiKey: apiKey.trim() }
                : { useSavedQwenVoiceConnection: true }),
            },
          );
          setAigcConfig((current) =>
            current
              ? {
                  ...current,
                  revision: updated.revision,
                  bailianVoiceWorkspaceId: updated.bailianVoiceWorkspaceId,
                  bailianVoiceSource: updated.bailianVoiceSource,
                  secrets: {
                    ...current.secrets,
                    BAILIAN_VOICE_API_KEY:
                      updated.secrets?.BAILIAN_VOICE_API_KEY,
                  },
                }
              : current,
          );
        } catch {
          /* 音色复用若版本冲突可在下方独立音色连接中微调，不阻断主保存 */
        }
      }
      setApiKey("");
      setDirty(false);
      await reloadAll();
      message.success(
        clearKey
          ? "阿里云百炼密钥已清除并停用"
          : "阿里云百炼连接已加密保存（实时语音与配音同步生效）",
      );
    } catch (e) {
      message.error((e as Error).message);
    } finally {
      setBusy("");
    }
  };

  const verifyRealtime = async () => {
    setBusy("verify-rt");
    try {
      const result = (
        await api("/my-workspace/assistant/realtime/verify", "POST", {})
      ).data as RealtimeStatus;
      await reloadAll();
      if (result.verifiedAt) {
        message.success("百炼实时语音通道已验证通过");
      } else {
        message.error(result.error || "实时通道验证失败");
      }
    } catch (e) {
      message.error((e as Error).message);
    } finally {
      setBusy("");
    }
  };

  const checkVoicePermissions = async () => {
    if (!canAigc) return;
    setBusy("probe-voice");
    setProbeError("");
    try {
      const source = aigcVoiceReady ? "configured" : "saved";
      const data = (await studioApi("/services/bailian-voice-check", "POST", {
        source,
      })) as VoiceProbe;
      setProbe(data);
      if (data.enrollment.status === "reachable") {
        message.success("百炼音色复刻与配音权限核验完成");
      } else {
        message.warning(data.enrollment.note || "音色接口未获完整授权");
      }
    } catch (e) {
      const msg = (e as Error).message;
      setProbeError(msg);
      message.error(msg);
    } finally {
      setBusy("");
    }
  };

  const saveRealtimeVoiceQuick = async (nextVoice: string) => {
    setRtVoice(nextVoice);
    if (!rt || !workspaceId.trim()) {
      setDirty(true);
      return;
    }
    setBusy("save-rt-voice");
    try {
      await api("/my-workspace/assistant/realtime/settings", "POST", {
        version: rt.version,
        enabled,
        provider: "qwen",
        voice: nextVoice,
        workspaceId: workspaceId.trim(),
        freeQuotaOnlyConfirmed: freeOnly,
        clearKey: false,
      });
      await reloadAll();
      message.success("实时通话声音已更新（建议重新验证实时通道）");
    } catch (e) {
      message.error((e as Error).message);
    } finally {
      setBusy("");
    }
  };

  const saveTtsQuick = async (nextEnabled: boolean, nextVoice: string) => {
    if (!audio.data) return;
    setTtsEnabled(nextEnabled);
    setTtsVoice(nextVoice);
    setBusy("save-tts");
    try {
      await api("/my-workspace/assistant/voice/settings", "POST", {
        version: audio.data.version,
        enabled: nextEnabled,
        provider: "bailian",
        model: bailianSpeechModel,
        voice: nextVoice,
      });
      await reloadAll();
      message.success("分段朗读配置已保存");
    } catch (e) {
      message.error((e as Error).message);
    } finally {
      setBusy("");
    }
  };

  const verifyTts = async () => {
    setBusy("verify-tts");
    try {
      const res = (
        await api("/my-workspace/assistant/voice/verify", "POST", {})
      ).data as (AssistantVoiceStatus & { sample?: string | null }) | undefined;
      await reloadAll();
      if (res?.verifiedAt && !res.error) {
        playPcmBase64(res.sample);
        message.success("百炼分段朗读验证通过");
      } else {
        message.error(res?.error || "朗读测试未通过，请检查百炼北京密钥");
      }
    } catch (e) {
      message.error((e as Error).message);
    } finally {
      setBusy("");
    }
  };

  const clearLegacyOpenRouter = async () => {
    if (!audio.data) return;
    setBusy("clear-legacy");
    try {
      await api("/my-workspace/assistant/voice/settings", "POST", {
        version: audio.data.version,
        enabled: false,
        model: "openai/gpt-audio",
        voice: "coral",
        provider: "openrouter",
        clearKey: true,
      });
      await reloadAll();
      message.success("已清除原 OpenRouter 分段语音遗留密钥");
    } catch (e) {
      message.error((e as Error).message);
    } finally {
      setBusy("");
    }
  };

  const rows = useMemo(() => {
    const q = search.trim().toLowerCase();
    return BAILIAN_MODELS.filter((m) => {
      if (kindFilter === "realtime" && m.kind !== "realtime") return false;
      if (kindFilter === "voice" && m.kind === "realtime") return false;
      if (!q) return true;
      return `${m.name} ${m.id} ${m.description}`.toLowerCase().includes(q);
    });
  }, [search, kindFilter]);

  const probeModelMap = useMemo(
    () => new Map((probe?.models || []).map((m) => [m.id, m])),
    [probe],
  );

  if (realtime.isLoading && !rt) return <Spin />;

  const statusTone = rt?.error
    ? "error"
    : rt?.ready
      ? "ok"
      : qwenKeyConfigured
        ? "info"
        : "idle";
  const statusText = rt?.error
    ? "连接异常"
    : rt?.ready
      ? `已接通 · ${BAILIAN_MODELS.length} 模型`
      : qwenKeyConfigured
        ? "已配置 · 待验证"
        : "未启用";

  const canVerifyRealtime = Boolean(
    !busy && !dirty && qwenKeyConfigured && freeOnly && isQwenActive,
  );

  return (
    <ChannelPanel>
      <ChannelHeader
        title="阿里云百炼"
        status={<ChannelStatusPill tone={statusTone}>{statusText}</ChannelStatusPill>}
        subtitle={
          <>
            <code className="ai-ch-endpoint">{BAILIAN_ENDPOINT}</code>
            <a
              className="ai-ch-ext-link"
              href={BAILIAN_KEYS_URL}
              target="_blank"
              rel="noopener noreferrer"
            >
              管理 API Key
            </a>
          </>
        }
        extra={
          <>
            <label className="ai-ch-switch-toggle">
              <span>启用实时通话</span>
              <Switch
                size="small"
                aria-label="优先使用实时通话"
                checked={enabled}
                disabled={!!busy || !freeOnly}
                onChange={(v) => {
                  setEnabled(v);
                  setDirty(true);
                }}
              />
            </label>
            <Button
              size="small"
              icon={<SafetyCertificateOutlined />}
              loading={busy === "verify-rt"}
              disabled={!canVerifyRealtime}
              onClick={() => void verifyRealtime()}
            >
              验证实时通道
            </Button>
            {canAigc && (
              <Button
                size="small"
                loading={busy === "probe-voice"}
                disabled={!!busy || (!aigcVoiceReady && !qwenKeyConfigured)}
                onClick={() => void checkVoicePermissions()}
              >
                核验音色权限
              </Button>
            )}
          </>
        }
      />

      <QueryState error={realtime.error} reload={() => realtime.refetch()} />
      <QueryState error={audio.error} reload={() => audio.refetch()} />
      {rt && !rt.encryptionReady && (
        <Alert type="error" showIcon title="服务器凭据加密尚未就绪" />
      )}
      {rt?.error && <Alert type="error" showIcon title={rt.error} />}
      {aigcError && <Alert type="warning" showIcon title={aigcError} />}
      {probeError && <Alert type="error" showIcon title={probeError} />}
      {probe && (
        <Alert
          type={probe.enrollment.status === "reachable" ? "success" : "warning"}
          showIcon
          title={
            probe.enrollment.status === "reachable"
              ? "百炼北京音色查询接口可访问（模型权限已同步至下表）"
              : probe.enrollment.note || "音色接口暂未确认完整授权"
          }
        />
      )}

      <ChannelSection
        surface="subtle"
        title="连接凭据"
        description="保存北京地域业务空间与专用 API Key，实时通话、分段朗读与音色复刻统一复用"
      >
        <div className="ai-ch-key-bar">
          <label
            htmlFor="bailian-workspace-id"
            className="ai-ch-field-label"
            style={{ whiteSpace: "nowrap" }}
          >
            业务空间 ID
          </label>
          <Input
            id="bailian-workspace-id"
            aria-label="北京地域业务空间 ID"
            style={{ width: 196 }}
            maxLength={63}
            value={workspaceId}
            disabled={!!busy}
            placeholder="ws-… 或 llm-…"
            onChange={(e) => {
              setWorkspaceId(e.target.value.trim());
              setFreeOnly(false);
              setEnabled(false);
              setDirty(true);
            }}
          />
          <label
            htmlFor="bailian-api-key"
            className="ai-ch-field-label"
            style={{ whiteSpace: "nowrap" }}
          >
            API Key
          </label>
          <Input.Password
            id="bailian-api-key"
            className="ai-ch-key-input"
            aria-label="实时服务密钥"
            autoComplete="new-password"
            maxLength={512}
            value={apiKey}
            disabled={!!busy}
            placeholder={
              qwenKeyConfigured
                ? "已加密保存，留空保留"
                : "粘贴百炼北京地域 API Key"
            }
            onChange={(e) => {
              setApiKey(e.target.value);
              setFreeOnly(false);
              setEnabled(false);
              setDirty(true);
            }}
          />
          <Button
            type="primary"
            loading={busy === "save"}
            disabled={!!busy || (rt ? !rt.encryptionReady : false)}
            onClick={() => void saveConnection(false)}
          >
            保存连接
          </Button>
          {qwenKeyConfigured && (
            <Button
              danger
              disabled={!!busy || dirty}
              onClick={() =>
                modal.confirm({
                  title: "清除阿里云百炼密钥？",
                  content: "清除后将停用百炼实时通话连接。",
                  onOk: () => saveConnection(true),
                })
              }
            >
              清除密钥
            </Button>
          )}
        </div>

        <div className="ai-ch-notice-strip is-plain">
          <Checkbox
            checked={freeOnly}
            disabled={!!busy}
            onChange={(e) => {
              setFreeOnly(e.target.checked);
              if (!e.target.checked) setEnabled(false);
              setDirty(true);
            }}
          >
            我已在百炼控制台确认“免费额度用完即停”已生效
          </Checkbox>
          <span className="ai-ch-meta-line">
            仅记录管理员确认，以控制台计费为准；额度耗尽后结束通话，不自动切换通道
            {hasLegacyOpenRouterKey && (
              <>
                {" · "}
                <Button
                  type="link"
                  danger
                  size="small"
                  style={{ padding: 0, height: "auto", fontSize: 12 }}
                  loading={busy === "clear-legacy"}
                  onClick={() => void clearLegacyOpenRouter()}
                >
                  清除 OpenRouter 遗留密钥
                </Button>
              </>
            )}
          </span>
        </div>
      </ChannelSection>

      <ChannelSection
        title={`可用模型 (${rows.length})`}
        description="阿里云百炼在全系统内仅接入以下 4 款语音模型，支持直接调整音色与验证"
        extra={
          <Space wrap size={8}>
            <Input
              aria-label="搜索阿里云百炼模型"
              allowClear
              size="small"
              placeholder="搜索模型名称或 ID"
              style={{ width: 190 }}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            <Select
              aria-label="筛选百炼模型类型"
              size="small"
              value={kindFilter}
              onChange={setKindFilter}
              style={{ width: 120 }}
              options={[
                { value: "all", label: "全部类型" },
                { value: "realtime", label: "实时通话" },
                { value: "voice", label: "朗读与复刻" },
              ]}
            />
          </Space>
        }
      >
        <div className="ai-ch-table-wrap">
          <Table<BailianModelRow>
            size="small"
            rowKey="id"
            dataSource={rows}
            pagination={false}
            scroll={{ x: 740 }}
            columns={[
              {
                title: "模型",
                width: 265,
                render: (_, m) => (
                  <div>
                    <div className="ai-ch-model-name">{m.name}</div>
                    <div className="ai-ch-model-id">{m.id}</div>
                    <div className="ai-ch-tag-row">
                      <Tag color={m.kind === "realtime" ? "blue" : "cyan"}>
                        {m.roleTag}
                      </Tag>
                      {m.priceLabel && <Tag>{m.priceLabel}</Tag>}
                    </div>
                  </div>
                ),
              },
              {
                title: "声音与用途",
                render: (_, m) => {
                  if (m.kind === "realtime") {
                    return (
                      <Space wrap size={8}>
                        <Select
                          size="small"
                          aria-label="实时通话声音"
                          style={{ width: 150 }}
                          value={rtVoice}
                          disabled={!!busy}
                          onChange={(v) => void saveRealtimeVoiceQuick(v)}
                          options={qwenRealtimeVoices.map((v) => ({
                            value: v,
                            label: qwenVoiceLabels[v],
                          }))}
                        />
                        <Typography.Text
                          type="secondary"
                          style={{ fontSize: 12 }}
                        >
                          小序实时语音对话
                        </Typography.Text>
                      </Space>
                    );
                  }
                  if (m.kind === "tts") {
                    return (
                      <Space wrap size={8}>
                        <Switch
                          size="small"
                          aria-label="启用分段朗读"
                          checked={ttsEnabled}
                          disabled={!!busy || !audio.data}
                          onChange={(v) => void saveTtsQuick(v, ttsVoice)}
                        />
                        <Select
                          size="small"
                          aria-label="分段朗读系统音色"
                          style={{ width: 195 }}
                          value={ttsVoice}
                          disabled={!!busy || !audio.data}
                          onChange={(v) => void saveTtsQuick(ttsEnabled, v)}
                          options={bailianSystemSpeechVoices.map((v) => ({
                            value: v,
                            label: bailianTtsVoiceLabels[v],
                          }))}
                        />
                      </Space>
                    );
                  }
                  return (
                    <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                      {m.description}
                    </Typography.Text>
                  );
                },
              },
              {
                title: "状态",
                width: 130,
                render: (_, m) => {
                  if (m.kind === "realtime") {
                    return rt?.ready ? (
                      <Tag
                        icon={<CheckCircleOutlined />}
                        color="green"
                        style={{ marginInlineEnd: 0 }}
                      >
                        已就绪
                      </Tag>
                    ) : rt?.enabled ? (
                      <Tag color="gold" style={{ marginInlineEnd: 0 }}>
                        待验证
                      </Tag>
                    ) : (
                      <Tag style={{ marginInlineEnd: 0 }}>未启用</Tag>
                    );
                  }
                  const checked = probeModelMap.get(
                    m.id as BailianCommerceVoiceModel,
                  );
                  if (checked) {
                    return (
                      <Tag
                        color={
                          checked.status === "authorized"
                            ? "green"
                            : checked.status === "denied"
                              ? "red"
                              : "gold"
                        }
                        style={{ marginInlineEnd: 0 }}
                      >
                        {checked.status === "authorized"
                          ? "权限已核对"
                          : checked.status === "denied"
                            ? "未授权"
                            : "待核对"}
                      </Tag>
                    );
                  }
                  if (m.kind === "tts") {
                    return audio.data?.apiKeyConfigured ? (
                      <Tag color="green" style={{ marginInlineEnd: 0 }}>
                        已配置
                      </Tag>
                    ) : (
                      <Tag style={{ marginInlineEnd: 0 }}>未配置</Tag>
                    );
                  }
                  return aigcVoiceReady ? (
                    <Tag color="green" style={{ marginInlineEnd: 0 }}>
                      {aigcConfig?.bailianVoiceSource === "voice"
                        ? "专用连接"
                        : "已配置"}
                    </Tag>
                  ) : (
                    <Tag style={{ marginInlineEnd: 0 }}>未配置</Tag>
                  );
                },
              },
              {
                title: "操作",
                width: 120,
                align: "right",
                render: (_, m) => {
                  if (m.kind === "realtime") {
                    return (
                      <Button
                        size="small"
                        loading={busy === "verify-rt"}
                        disabled={!canVerifyRealtime}
                        onClick={() => void verifyRealtime()}
                      >
                        验证通道
                      </Button>
                    );
                  }
                  if (m.kind === "tts") {
                    return (
                      <Button
                        size="small"
                        icon={<SoundOutlined />}
                        loading={busy === "verify-tts"}
                        disabled={!!busy || !audio.data?.apiKeyConfigured}
                        onClick={() => void verifyTts()}
                      >
                        测试朗读
                      </Button>
                    );
                  }
                  return canAigc ? (
                    <Button
                      size="small"
                      loading={busy === "probe-voice"}
                      disabled={!!busy || (!aigcVoiceReady && !qwenKeyConfigured)}
                      onClick={() => void checkVoicePermissions()}
                    >
                      核验权限
                    </Button>
                  ) : (
                    <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                      —
                    </Typography.Text>
                  );
                },
              },
            ]}
          />
        </div>
      </ChannelSection>

      <Collapse
        size="small"
        items={[
          {
            key: "advanced",
            label: "高级选项：独立服装口播音色空间 / 豆包与 OpenAI 实时语音备选通道",
            children: (
              <Space
                orientation="vertical"
                size="middle"
                style={{ width: "100%" }}
              >
                {canAigc && aigcConfig && (
                  <BailianVoiceConnection
                    config={aigcConfig}
                    disabled={false}
                    onSaved={(updated) => {
                      setAigcConfig(
                        (current) =>
                          current && {
                            ...current,
                            revision: updated.revision,
                            bailianVoiceWorkspaceId:
                              updated.bailianVoiceWorkspaceId,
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
                )}
                <RealtimeVoiceSettings query={realtime} />
              </Space>
            ),
          },
        ]}
      />
    </ChannelPanel>
  );
}
