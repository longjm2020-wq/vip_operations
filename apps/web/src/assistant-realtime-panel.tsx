import { useState } from "react";
import {
  Alert,
  App,
  Button,
  Checkbox,
  Collapse,
  Popconfirm,
  Select,
  Space,
  Spin,
  Switch,
  Tag,
} from "antd";
import {
  AudioOutlined,
  CustomerServiceOutlined,
  ReloadOutlined,
  SettingOutlined,
} from "@ant-design/icons";
import { Link } from "react-router-dom";
import type { UseQueryResult } from "@tanstack/react-query";
import { api } from "./api";
import { useUser } from "./shared";
import {
  bailianSpeechModel,
  bailianSystemSpeechVoices,
  type AssistantVoiceStatus,
} from "../../../packages/contracts/src/assistant-voice";
import { pcmBuffer } from "./voice-pcm";

import "./assistant-realtime.css";
import { RealtimeVoiceSettings } from "./realtime-voice-settings";
import type { RealtimeStatus } from "../../../packages/contracts/src/assistant-realtime";
import {
  ChannelActionBar,
  ChannelField,
  ChannelSection,
  ChannelStatusPill,
} from "./ai-channel-shell";

const endpoint = "/my-workspace/assistant/voice";

const BAILIAN_VOICE_LABELS: Record<
  (typeof bailianSystemSpeechVoices)[number],
  string
> = {
  longanhuan: "longanhuan（活力女声）",
  longanyang: "longanyang（阳光男声）",
  longhuhu_v3: "longhuhu_v3（童声）",
  longpaopao_v3: "longpaopao_v3（故事播报）",
};

export function VoiceSettings({
  value,
  saved,
}: {
  value: AssistantVoiceStatus;
  saved: () => Promise<unknown>;
  realtime?: RealtimeStatus;
}) {
  const { message } = App.useApp();
  const [busy, setBusy] = useState<"save" | "verify" | "clear" | "">("");
  const [enabled, setEnabled] = useState(
    value.provider === "bailian" ? value.enabled : true,
  );
  const [voice, setVoice] = useState<string>(
    (bailianSystemSpeechVoices as readonly string[]).includes(value.voice)
      ? value.voice
      : bailianSystemSpeechVoices[0],
  );
  const hasLegacyOpenRouterKey = Boolean(
    value.profiles?.openrouter?.apiKeyConfigured,
  );

  const playPcmBase64 = (base64?: string | null) => {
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
      /* 仅试听样例，失败不阻断保存状态提示 */
    }
  };

  const saveBailianSpeech = async () => {
    setBusy("save");
    try {
      await api(endpoint + "/settings", "POST", {
        version: value.version,
        enabled,
        provider: "bailian",
        model: bailianSpeechModel,
        voice,
      });
      await saved();
      message.success("已切换至百炼北京 qwen-audio-3.1-tts-plus 朗读并保存");
    } catch (e) {
      message.error((e as Error).message);
    } finally {
      setBusy("");
    }
  };

  const verifySpeech = async () => {
    setBusy("verify");
    try {
      const res = (await api(endpoint + "/verify", "POST", {})).data as
        | (AssistantVoiceStatus & { sample?: string | null })
        | undefined;
      await saved();
      if (res?.verifiedAt && !res.error) {
        playPcmBase64(res.sample);
        message.success("百炼 qwen-audio-3.1-tts-plus 朗读验证通过");
      } else {
        message.error(res?.error || "朗读测试未通过，请检查百炼北京密钥");
      }
    } catch (e) {
      message.error((e as Error).message);
    } finally {
      setBusy("");
    }
  };

  const clearLegacy = async () => {
    setBusy("clear");
    try {
      await api(endpoint + "/settings", "POST", {
        version: value.version,
        enabled: false,
        model: "openai/gpt-audio",
        voice: "coral",
        provider: "openrouter",
        clearKey: true,
      });
      await saved();
      message.success("已停用并清除原 OpenRouter 分段语音遗留密钥");
    } catch (e) {
      message.error((e as Error).message);
    } finally {
      setBusy("");
    }
  };

  return (
    <ChannelSection
      surface="subtle"
      title="分段朗读与音频转写"
      description={`固定使用百炼北京 ${bailianSpeechModel} 朗读 · 分段转写使用多模态中转模型`}
      extra={
        <ChannelStatusPill
          tone={value.apiKeyConfigured ? "ok" : "warn"}
        >
          {value.apiKeyConfigured
            ? `已复用空间${value.workspaceId ? ` ${value.workspaceId}` : ""}`
            : "需先配置百炼密钥"}
        </ChannelStatusPill>
      }
    >
      {!value.apiKeyConfigured && (
        <Alert
          type="info"
          showIcon
          title="请先在「实时语音通话」或「音色复刻配音」填写百炼北京密钥，此处自动复用。"
        />
      )}

      <div className="ai-ch-form-grid">
        <ChannelField label="启用分段朗读">
          <div className="ai-ch-switch-row">
            <Switch
              aria-label="启用分段朗读"
              checked={enabled}
              disabled={Boolean(busy)}
              onChange={setEnabled}
            />
            <span className="ai-ch-switch-desc">
              {enabled ? "开启分段朗读回复" : "已关闭分段朗读"}
            </span>
          </div>
        </ChannelField>

        <ChannelField label="系统音色">
          <Select
            aria-label="分段朗读系统音色"
            value={voice}
            disabled={Boolean(busy)}
            onChange={setVoice}
            options={bailianSystemSpeechVoices.map((v) => ({
              value: v,
              label: BAILIAN_VOICE_LABELS[v],
            }))}
          />
        </ChannelField>
      </div>

      <ChannelActionBar hint="测试朗读会通过百炼接口合成一句短音频试听。">
        {hasLegacyOpenRouterKey && (
          <Popconfirm
            title="清除原 OpenRouter 分段语音遗留密钥？"
            onConfirm={() => void clearLegacy()}
          >
            <Button
              danger
              loading={busy === "clear"}
              disabled={Boolean(busy && busy !== "clear")}
            >
              清除原 OpenRouter 遗留密钥
            </Button>
          </Popconfirm>
        )}
        <Button
          loading={busy === "verify"}
          disabled={Boolean(busy && busy !== "verify")}
          onClick={() => void verifySpeech()}
        >
          测试朗读
        </Button>
        <Button
          type="primary"
          loading={busy === "save"}
          disabled={Boolean(busy && busy !== "save")}
          onClick={() => void saveBailianSpeech()}
        >
          保存配置
        </Button>
      </ChannelActionBar>
    </ChannelSection>
  );
}

export function AssistantVoiceSettingsPanel({
  executionLabel,
  status,
  realtime,
  context,
  setContext,
  memory,
  setMemory,
  startVoice,
}: {
  executionLabel: string;
  status: UseQueryResult<AssistantVoiceStatus, Error>;
  realtime: UseQueryResult<RealtimeStatus, Error>;
  context: boolean;
  setContext: (value: boolean) => void;
  memory: boolean;
  setMemory: (value: boolean) => void;
  startVoice: () => void;
}) {
  const user = useUser();
  const s = status.data;
  const native = realtime.data?.enabled;
  const ready = native ? realtime.data?.ready : s?.ready;
  const canOpenUnifiedAiSettings = Boolean(
    user.roleCodes?.includes("SUPER_ADMIN") &&
      user.permissions.includes("analytics.manage"),
  );
  return (
    <div className="realtime-panel">
      <div className="realtime-heading">
        <span>
          <CustomerServiceOutlined /> 小序的声音
        </span>
        <Button
          type="text"
          aria-label="刷新语音配置"
          icon={<ReloadOutlined />}
          loading={status.isFetching}
          onClick={() => {
            void status.refetch();
            void realtime.refetch();
          }}
        />
      </div>
      <p className="realtime-footnote">
        直接点击页面上的小序就能开始语音对话，她会用动作和简短字幕回应。声音由
        AI 生成。
      </p>
      {status.isLoading && <Spin />}
      {status.error && <Alert type="error" title={status.error.message} />}
      {s && !s.ready && !native && (
        <Alert
          type="info"
          title="智能语音尚未就绪"
          description={
            s.error ||
            (!s.assistantReady
              ? "请先启用并验证工作台助理模型。"
              : s.canManage
                ? "保存下方语音设置并验证后即可使用。"
                : "请联系管理员配置并启用语音服务。")
          }
        />
      )}
      <Space wrap>
        <Tag>{native ? "小序实时通话" : "小序智能语音"}</Tag>
        <Tag>执行位置：{executionLabel}</Tag>
        <Button
          type="primary"
          icon={<AudioOutlined />}
          disabled={!ready || realtime.isLoading || !!realtime.error}
          onClick={startVoice}
        >
          与小序语音对话
        </Button>
      </Space>
      <div className="realtime-context">
        <Checkbox
          checked={context}
          onChange={(e) => setContext(e.target.checked)}
        >
          查询时附带已保存日程与待办
        </Checkbox>
        <Checkbox
          checked={memory}
          onChange={(e) => setMemory(e.target.checked)}
        >
          使用个人记忆
        </Checkbox>
      </div>
      {canOpenUnifiedAiSettings ? (
        <Alert
          type="info"
          showIcon
          title="语音通道与 API 密钥已统一至「AI 模型管理」"
          description={
            <Space direction="vertical" size={8} style={{ width: "100%" }}>
              <span>
                全站所有 AI 模型、实时通话与分段朗读连接均在「系统设置 → AI
                模型管理」统一配置，不再分散维护。
              </span>
              <Link to="/settings/ai?tab=connections&provider=bailian">
                <Button size="small" type="primary" icon={<SettingOutlined />}>
                  前往 AI 模型管理配置语音渠道
                </Button>
              </Link>
            </Space>
          }
        />
      ) : (
        <>
          <RealtimeVoiceSettings query={realtime} />
          {s?.canManage && (
            <Collapse
              items={[
                {
                  key: "legacy",
                  label: "分段朗读与音频转写设置（百炼 + Runware）",
                  children: (
                    <VoiceSettings
                      key={s.version}
                      value={s}
                      realtime={realtime.data}
                      saved={() => status.refetch()}
                    />
                  ),
                },
              ]}
            />
          )}
        </>
      )}
      <p className="realtime-footnote">
        {native
          ? "实时传输声音并持续交谈，不限制语音条数；单次通话最长一小时，到期可重新开始。启用后不会在出错时自动降为分段语音。"
          : "原有分段语音每段最长25秒，轮流说话，每次最多10分钟。"}
        网站不保存录音，完成的文字对话保存在本人互动对话。隐藏页面或点击结束会关闭麦克风；打开页面和更新任务沿用现有权限，日程与记忆卡片仍需核对。
        {native &&
          "实时通话可向所选电脑下达识屏点击、输入和滚动任务；先在对话输入区选择执行电脑。通话开始后固定电脑和识图能力，更换需重新开始。电脑执行仍遵守本机授权，结束通话不撤销已提交任务。"}
      </p>
    </div>
  );
}
