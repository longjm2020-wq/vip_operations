import { useState } from "react";
import {
  Alert,
  App,
  Button,
  Checkbox,
  Input,
  Popconfirm,
  Select,
  Switch,
} from "antd";
import type { UseQueryResult } from "@tanstack/react-query";
import { api } from "./api";
import {
  realtimeVoices,
  doubaoRealtimeVoices,
  qwenRealtimeVoices,
  type RealtimeProvider,
  type RealtimeStatus,
} from "../../../packages/contracts/src/assistant-realtime";
import {
  ChannelActionBar,
  ChannelField,
  ChannelSection,
  ChannelStatusPill,
} from "./ai-channel-shell";

const names = { marin: "清朗", cedar: "沉稳", coral: "温柔", shimmer: "轻盈" };
const doubaoNames: Record<string, string> = {
  zh_female_vv_uranus_bigtts: "灵动",
  zh_female_xiaohe_uranus_bigtts: "温柔",
  zh_male_m191_uranus_bigtts: "沉稳",
  zh_male_taocheng_uranus_bigtts: "清朗",
};
const qwenNames: Record<string, string> = {
  Tina: "甜甜 · 温暖",
  Serena: "苏瑶 · 温柔",
  Mia: "舒然 · 自然",
  Ryan: "甜茶 · 活力",
};

function Settings({
  value,
  saved,
}: {
  value: RealtimeStatus;
  saved: () => Promise<unknown>;
}) {
  const { message } = App.useApp();
  const [enabled, setEnabled] = useState(value.enabled);
  const [voice, setVoice] = useState(value.voice);
  const [provider, setProvider] = useState<RealtimeProvider>(
    value.provider ?? "openai",
  );
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [workspaceId, setWorkspaceId] = useState(
    value.profiles?.qwen?.workspaceId ?? "",
  );
  const [freeOnly, setFreeOnly] = useState(
    value.profiles?.qwen?.freeQuotaOnlyConfirmed ?? false,
  );
  const profile =
    value.profiles?.[provider] ??
    (provider === (value.provider ?? "openai") ? value : undefined);
  const dirty =
    !!key ||
    enabled !== value.enabled ||
    voice !== value.voice ||
    (provider === "qwen" &&
      (workspaceId !== (value.profiles?.qwen?.workspaceId ?? "") ||
        freeOnly !==
          (value.profiles?.qwen?.freeQuotaOnlyConfirmed ?? false))) ||
    provider !== (value.provider ?? "openai");

  const changeProvider = (next: RealtimeProvider) => {
    setProvider(next);
    setKey("");
    setVoice(
      value.profiles?.[next]?.voice ??
        (next === "qwen"
          ? qwenRealtimeVoices[0]
          : next === "doubao"
            ? doubaoRealtimeVoices[0]
            : realtimeVoices[0]),
    );
    setWorkspaceId(value.profiles?.qwen?.workspaceId ?? "");
    setFreeOnly(value.profiles?.qwen?.freeQuotaOnlyConfirmed ?? false);
  };

  const save = async (clearKey = false) => {
    setBusy(true);
    try {
      await api("/my-workspace/assistant/realtime/settings", "POST", {
        version: value.version,
        enabled,
        provider,
        voice,
        clearKey,
        ...(provider === "qwen"
          ? { workspaceId, freeQuotaOnlyConfirmed: freeOnly }
          : {}),
        ...(key && !clearKey ? { apiKey: key } : {}),
      });
      setKey("");
      await saved();
      message.success("实时语音设置已保存");
    } catch (e) {
      message.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const verify = async () => {
    setBusy(true);
    try {
      const result = (
        await api("/my-workspace/assistant/realtime/verify", "POST", {})
      ).data as RealtimeStatus;
      await saved();
      if (result.verifiedAt)
        message.success("实时通道配置已验证，请开始通话测试声音");
      else message.error(result.error || "验证失败");
    } catch (e) {
      message.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const providerKeyHint =
    provider === "qwen"
      ? "使用百炼北京专用 API Key 与业务空间，各通道密钥独立加密保存。"
      : provider === "doubao"
        ? "使用火山引擎端到端实时语音全双工 API Key（非 AccessKey / SecretKey）。"
        : "需要 OpenAI 平台独立 API Key，不复用聚合密钥。";

  return (
    <ChannelSection
      surface="subtle"
      title="实时语音连接"
      description="持续聆听、自然回应，支持桌面端与浏览器开口打断"
      extra={
        <ChannelStatusPill
          tone={value.error ? "error" : value.ready ? "ok" : value.enabled ? "warn" : "idle"}
        >
          {value.ready ? "已就绪" : value.enabled ? "待验证" : "未启用"}
        </ChannelStatusPill>
      }
    >
      {!value.encryptionReady && (
        <Alert type="warning" showIcon title="服务器凭据加密尚未就绪" />
      )}

      <div className="ai-ch-form-grid">
        <ChannelField label="实时服务通道">
          <Select
            aria-label="实时服务通道"
            value={provider}
            disabled={busy}
            onChange={changeProvider}
            options={[
              { value: "qwen", label: "千问实时语音（北京）" },
              { value: "doubao", label: "豆包实时语音（火山引擎）" },
              { value: "openai", label: "OpenAI 实时语音" },
            ]}
          />
        </ChannelField>

        <ChannelField label="实时通话声音">
          <Select<string>
            aria-label="实时通话声音"
            value={voice}
            disabled={busy}
            onChange={setVoice}
            options={
              provider === "qwen"
                ? qwenRealtimeVoices.map((v) => ({
                    value: v,
                    label: qwenNames[v],
                  }))
                : provider === "doubao"
                  ? doubaoRealtimeVoices.map((v) => ({
                      value: v,
                      label: doubaoNames[v],
                    }))
                  : realtimeVoices.map((v) => ({ value: v, label: names[v] }))
            }
          />
        </ChannelField>

        <ChannelField label="优先使用实时通话">
          <div className="ai-ch-switch-row">
            <Switch
              aria-label="优先使用实时通话"
              checked={enabled}
              onChange={setEnabled}
              disabled={busy || (provider === "qwen" && !freeOnly)}
            />
            <span className="ai-ch-switch-desc">
              {enabled
                ? "点击小序优先启动实时通话（可随时开口打断）"
                : provider === "qwen" && !freeOnly
                  ? "勾选下方免费额度保护确认后可开启"
                  : "关闭时回退为分段语音"}
            </span>
          </div>
        </ChannelField>

        {provider === "qwen" && (
          <ChannelField label="北京地域业务空间 ID">
            <Input
              aria-label="北京地域业务空间 ID"
              value={workspaceId}
              disabled={busy}
              maxLength={63}
              placeholder="ws-… 或 llm-…（不填网址）"
              onChange={(e) => {
                setWorkspaceId(e.target.value.trim());
                setFreeOnly(false);
                setEnabled(false);
              }}
            />
          </ChannelField>
        )}

        <ChannelField
          label="实时服务密钥"
          fullWidth
          extra={
            <ChannelStatusPill tone={profile?.apiKeyConfigured ? "ok" : "idle"}>
              {profile?.apiKeyConfigured ? "已保存" : "未配置"}
            </ChannelStatusPill>
          }
          hint={
            profile?.apiKeyConfigured
              ? `留空保留原密钥 · ${providerKeyHint}`
              : providerKeyHint
          }
        >
          <Input.Password
            aria-label="实时服务密钥"
            autoComplete="new-password"
            value={key}
            disabled={busy}
            maxLength={512}
            onChange={(e) => {
              setKey(e.target.value);
              if (provider === "qwen") {
                setFreeOnly(false);
                setEnabled(false);
              }
            }}
            placeholder={
              profile?.apiKeyConfigured
                ? "已加密保存，留空保留"
                : provider === "qwen"
                  ? "输入百炼北京地域 API Key"
                  : provider === "doubao"
                    ? "输入火山引擎语音服务 API Key"
                    : "输入 OpenAI 平台 API Key"
            }
          />
        </ChannelField>
      </div>

      {provider === "qwen" && (
        <div className="ai-ch-notice-strip">
          <div>
            <Checkbox
              checked={freeOnly}
              disabled={busy}
              onChange={(e) => {
                setFreeOnly(e.target.checked);
                if (!e.target.checked) setEnabled(false);
              }}
            >
              我已在百炼控制台确认“免费额度用完即停”已生效
            </Checkbox>
            <span className="ai-ch-notice-sub">
              仅记录管理员确认，以百炼控制台计费设置为准；额度耗尽后结束通话，不自动切换通道。
            </span>
          </div>
        </div>
      )}

      <ChannelActionBar hint="更改密钥、声音、业务空间或费用确认后需重新验证；验证不录音。">
        {profile?.apiKeyConfigured && (
          <Popconfirm
            title="清除所选通道密钥并停用实时通话？"
            onConfirm={() => save(true)}
          >
            <Button danger disabled={busy}>
              清除实时密钥
            </Button>
          </Popconfirm>
        )}
        <Button
          disabled={
            busy ||
            dirty ||
            !profile?.apiKeyConfigured ||
            (provider === "qwen" && !freeOnly)
          }
          onClick={() => void verify()}
        >
          验证实时通道
        </Button>
        <Button
          type="primary"
          loading={busy}
          disabled={
            !value.encryptionReady ||
            (provider === "qwen" && (!workspaceId || (enabled && !freeOnly)))
          }
          onClick={() => void save()}
        >
          保存实时设置
        </Button>
      </ChannelActionBar>
    </ChannelSection>
  );
}

export function RealtimeVoiceSettings({
  query,
  embedded = false,
}: {
  query: UseQueryResult<RealtimeStatus, Error>;
  embedded?: boolean;
}) {
  const s = query.data;
  const statusTone = s?.error
    ? "error"
    : s?.ready
      ? "ok"
      : s?.enabled
        ? "warn"
        : "idle";
  const statusLabel = s?.ready
    ? "实时通话已就绪"
    : s?.enabled
      ? "实时通话尚未就绪"
      : "实时通话尚未启用";

  return (
    <section className="ai-ch-section realtime-settings">
      {!embedded && (
        <div className="ai-ch-section-head">
          <div className="ai-ch-section-titles">
            <h4 className="ai-ch-section-title">实时通话</h4>
            <span className="ai-ch-section-desc">
              持续聆听、自然回应，支持桌面端与浏览器开口打断
            </span>
          </div>
          {s && (
            <ChannelStatusPill tone={statusTone}>
              {statusLabel}
            </ChannelStatusPill>
          )}
        </div>
      )}
      {query.error && <Alert type="error" showIcon title={query.error.message} />}
      {s?.error && <Alert type="error" showIcon title={s.error} />}
      {s && s.enabled && !s.verifiedAt && !s.error && (
        <Alert
          type="info"
          showIcon
          title="保存专用密钥并验证实时通道后，即可点击小序开始通话"
        />
      )}
      {s?.canManage && (
        <Settings key={s.version} value={s} saved={() => query.refetch()} />
      )}
      {s && !s.canManage && !s.ready && (
        <span className="ai-ch-meta-line">请联系管理员配置实时通话。</span>
      )}
    </section>
  );
}
