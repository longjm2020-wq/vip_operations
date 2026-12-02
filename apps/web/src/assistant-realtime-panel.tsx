import { useState } from "react";
import {
  Alert,
  App,
  Button,
  Checkbox,
  Collapse,
  Popconfirm,
  Space,
  Spin,
  Tag,
} from "antd";
import {
  AudioOutlined,
  CustomerServiceOutlined,
  ReloadOutlined,
} from "@ant-design/icons";
import type { UseQueryResult } from "@tanstack/react-query";
import { api } from "./api";
import type { AssistantVoiceStatus } from "../../../packages/contracts/src/assistant-voice";

import "./assistant-realtime.css";
import { RealtimeVoiceSettings } from "./realtime-voice-settings";
import type { RealtimeStatus } from "../../../packages/contracts/src/assistant-realtime";

const endpoint = "/my-workspace/assistant/voice";

export function VoiceSettings({
  value,
  saved,
}: {
  value: AssistantVoiceStatus;
  saved: () => Promise<unknown>;
  realtime?: RealtimeStatus;
}) {
  const { message } = App.useApp();
  const [busy, setBusy] = useState(false);
  const hasLegacyKey = Boolean(
    value.apiKeyConfigured || value.profiles?.openrouter?.apiKeyConfigured,
  );
  const clearLegacy = async () => {
    setBusy(true);
    try {
      await api(endpoint + "/settings", "POST", {
        version: value.version,
        enabled: false,
        model: value.model,
        voice: value.voice,
        provider: "openrouter",
        clearKey: true,
      });
      await saved();
      message.success("已停用并清除原分段语音密钥");
    } catch (e) {
      message.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Space orientation="vertical" className="realtime-settings" size="middle">
      <Alert
        type="info"
        showIcon
        title="原有分段语音与听写渠道已移除停用"
        description="原 OpenRouter 与百炼分段语音（qwen3.8-omni-flash / qwen3-tts-flash）已停止接入。请直接在上方配置并启用「小序实时语音通话」（阿里云百炼 qwen3.8-omni-flash-realtime），历史分段语音用量仍可在 AI 模型管理中查看。"
      />
      {hasLegacyKey && (
        <Popconfirm
          title="清除原分段语音遗留密钥并关闭开关？"
          onConfirm={() => void clearLegacy()}
        >
          <Button danger loading={busy}>
            清除原分段语音遗留密钥
          </Button>
        </Popconfirm>
      )}
    </Space>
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
  const s = status.data;
  const native = realtime.data?.enabled;
  const ready = native ? realtime.data?.ready : s?.ready;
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
      <RealtimeVoiceSettings query={realtime} />
      {s?.canManage && (
        <Collapse
          items={[
            {
              key: "legacy",
              label: "原有分段语音与朗读设置",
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
