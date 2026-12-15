import { useEffect, useState } from "react";
import {
  Alert,
  App,
  Button,
  Checkbox,
  Input,
  InputNumber,
  Segmented,
  Select,
  Space,
  Spin,
  Switch,
} from "antd";
import { Link } from "react-router-dom";
import { studioApi, type Item } from "./api";
import { BailianVoiceConnection } from "./bailian-voice-connection";
import {
  ChannelActionBar,
  ChannelField,
  ChannelHeader,
  ChannelPanel,
  ChannelSection,
  ChannelStatusPill,
} from "../ai-channel-shell";
import "./settings.css";

const secretLabels: Record<string, string> = {
  RUNNINGHUB_API_KEY: "RunningHub 深度参考 Key",
  OPENTALKING_GATEWAY_KEY: "OpenTalking 网关 Key",
  FAL_LIP_SYNC_API_KEY: "fal API Key",
};

type ServiceSubView = "connections" | "digital";

export function ServiceSettings({
  onSaved,
  focusVoice: _focusVoice = false,
  mode = "all",
}: {
  onSaved: () => void;
  focusVoice?: boolean;
  mode?: "all" | "specialized";
}) {
  const { message } = App.useApp();
  const [subView, setSubView] = useState<ServiceSubView>("connections");
  const [config, setConfig] = useState<Item>();
  const [keys, setKeys] = useState<Item>({});
  const [busy, setBusy] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    void studioApi("/services")
      .then(setConfig)
      .catch((e) => setError(e.message));
  }, []);

  if (error) return <Alert type="error" showIcon title={error} />;
  if (!config) return <Spin />;

  const save = async () => {
    setBusy(true);
    try {
      setConfig(
        await studioApi("/services", "PUT", {
          revision: config.revision,
          bailianWorkspaceId: config.bailianWorkspaceId || "",
          opentalkingBaseUrl: config.opentalkingBaseUrl || "",
          cozyclayBaseUrl: config.cozyclayBaseUrl || "",
          runninghubWorkflowId: config.runninghubWorkflowId || "",
          secrets: keys,
        }),
      );
      setKeys({});
      setDirty(false);
      message.success("连接配置已加密保存");
      onSaved();
    } catch (e: any) {
      message.error(e.message);
    } finally {
      setBusy(false);
    }
  };

  const configuredCount = [
    Boolean(config.secrets?.FAL_LIP_SYNC_API_KEY),
    Boolean(config.secrets?.RUNNINGHUB_API_KEY),
    Boolean(config.secrets?.OPENTALKING_GATEWAY_KEY || config.opentalkingBaseUrl),
    Boolean(config.cozyclayBaseUrl),
  ].filter(Boolean).length;

  const secretPill = (key: string) => {
    if (keys[key]) {
      return <ChannelStatusPill tone="info">待保存</ChannelStatusPill>;
    }
    if (config.secrets?.[key]) {
      return <ChannelStatusPill tone="ok">已配置</ChannelStatusPill>;
    }
    return <ChannelStatusPill tone="idle">未配置</ChannelStatusPill>;
  };

  const secretInput = (key: string) => (
    <ChannelField label={secretLabels[key]}>
      <Input.Password
        aria-label={secretLabels[key]}
        autoComplete="new-password"
        value={keys[key] || ""}
        disabled={busy}
        onChange={(e) => {
          setDirty(true);
          setKeys({ ...keys, [key]: e.target.value });
        }}
        placeholder={
          config.secrets?.[key]
            ? "已保存，留空保留；填写可替换"
            : "填写 API Key（服务端加密保存）"
        }
      />
    </ChannelField>
  );

  const textInput = (key: string, label: string, placeholder: string) => (
    <ChannelField label={label}>
      <Input
        aria-label={label}
        value={config[key] || ""}
        disabled={busy}
        placeholder={placeholder}
        onChange={(e) => {
          setDirty(true);
          setConfig({ ...config, [key]: e.target.value });
        }}
      />
    </ChannelField>
  );

  const renderConnectionsContent = () => (
    <>
      {!config.encryptionReady && (
        <Alert type="warning" showIcon title="服务器凭据加密尚未就绪" />
      )}

      {mode === "all" && (
        <>
          <div className="ai-ch-meta-line">
            视频生成与默认模型请前往{" "}
            <Link to="/settings/ai">AI 模型管理（AgentAI / 三宝影像工坊）</Link>{" "}
            配置；已有密钥留空保留。
          </div>
          <BailianVoiceConnection
            config={config}
            disabled={busy}
            onSaved={(updated) => {
              setConfig(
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
              onSaved();
            }}
          />
        </>
      )}

      <div className="ai-ch-service-grid">
        {/* fal.ai */}
        <div className="ai-ch-service-card">
          <div className="ai-ch-service-card-head">
            <div className="ai-ch-service-card-title">
              <strong>fal.ai</strong>
              <span>原声对口型 · MiniMax H3 Max Lip Sync</span>
            </div>
            {secretPill("FAL_LIP_SYNC_API_KEY")}
          </div>
          {secretInput("FAL_LIP_SYNC_API_KEY")}
          <div className="ai-ch-meta-line">
            按实际生成由 fal 计费 ·{" "}
            <a
              className="ai-ch-ext-link"
              href="https://fal.ai/dashboard/keys"
              target="_blank"
              rel="noreferrer"
            >
              管理 fal 密钥
            </a>
          </div>
        </div>

        {/* RunningHub */}
        <div className="ai-ch-service-card">
          <div className="ai-ch-service-card-head">
            <div className="ai-ch-service-card-title">
              <strong>RunningHub</strong>
              <span>深度参考工作流</span>
            </div>
            {secretPill("RUNNINGHUB_API_KEY")}
          </div>
          {textInput("runninghubWorkflowId", "RunningHub 工作流 ID", "选填")}
          {secretInput("RUNNINGHUB_API_KEY")}
        </div>

        {/* OpenTalking */}
        <div className="ai-ch-service-card">
          <div className="ai-ch-service-card-head">
            <div className="ai-ch-service-card-title">
              <strong>OpenTalking 推理网关</strong>
              <span>数字人服务与形象驱动</span>
            </div>
            {secretPill("OPENTALKING_GATEWAY_KEY")}
          </div>
          {textInput(
            "opentalkingBaseUrl",
            "OpenTalking 推理服务地址",
            "https://你的推理服务",
          )}
          {secretInput("OPENTALKING_GATEWAY_KEY")}
          <div className="ai-ch-meta-line">
            保存后可切换至{" "}
            <Button
              type="link"
              size="small"
              style={{ padding: 0, height: "auto", fontSize: 12 }}
              onClick={() => setSubView("digital")}
            >
              数字人配置
            </Button>{" "}
            检测形象模板。
          </div>
        </div>

        {/* CozyClay */}
        <div className="ai-ch-service-card">
          <div className="ai-ch-service-card-head">
            <div className="ai-ch-service-card-title">
              <strong>CozyClay</strong>
              <span>AI 视频创作前 3D 机位与走位预演</span>
            </div>
            <ChannelStatusPill tone={config.cozyclayBaseUrl ? "ok" : "idle"}>
              {config.cozyclayBaseUrl ? "已配置" : "选配"}
            </ChannelStatusPill>
          </div>
          {textInput(
            "cozyclayBaseUrl",
            "CozyClay 独立部署 Web 地址",
            "https://cozyclay.example.com 或 http://localhost:5173",
          )}
          <div className="ai-ch-meta-line">
            配置后可在「服装口播 → 爆款复刻工作流」中内嵌打开三维预演。
          </div>
        </div>
      </div>

      <ChannelActionBar
        hint={
          <span aria-live="polite">
            {dirty ? "有未保存的修改" : "连接配置已同步 · 留空保留已保存密钥"}
          </span>
        }
      >
        <Button
          type="primary"
          loading={busy}
          disabled={!config.encryptionReady || !dirty}
          onClick={() => void save()}
        >
          保存服务配置
        </Button>
      </ChannelActionBar>
    </>
  );

  return (
    <ChannelPanel className="aigc-service-settings">
      {mode === "specialized" && (
        <ChannelHeader
          title="专项扩展渠道"
          status={
            <ChannelStatusPill tone={configuredCount > 0 ? "ok" : "idle"}>
              {configuredCount > 0 ? `已配置 ${configuredCount}/4 项` : "未配置"}
            </ChannelStatusPill>
          }
          subtitle="原声对口型（fal.ai）、深度参考（RunningHub）、数字人推理网关与 CozyClay 三维预演"
        />
      )}

      <div className="ai-ch-segmented-bar">
        <Segmented<ServiceSubView>
          value={subView}
          onChange={setSubView}
          options={[
            { value: "connections", label: "服务连接" },
            { value: "digital", label: "数字人配置" },
          ]}
        />
      </div>

      {subView === "connections" ? (
        renderConnectionsContent()
      ) : (
        <DigitalSettings />
      )}
    </ChannelPanel>
  );
}

function DigitalSettings() {
  const { message } = App.useApp();
  const [settings, setSettings] = useState<Item>();
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const load = () => studioApi("/admin/digital-human").then(setSettings);

  useEffect(() => {
    void load().catch((e) => setError(e.message));
  }, []);

  if (error) return <Alert type="error" showIcon title={error} />;
  if (!settings) return <Spin />;

  const run = async (action: string) => {
    setBusy(action);
    try {
      if (action === "check") {
        await studioApi("/admin/digital-human/preflight", "POST", {});
        message.success("已连接并读取真实模型");
      } else {
        const {
          baseUrl: _base,
          keyConfigured: _key,
          operations: _ops,
          availableTemplates: _templates,
          checkedAt: _checked,
          ...s
        } = settings;
        await studioApi("/admin/digital-human", "PUT", {
          ...s,
          publicEnabled: true,
          videoCredits: 0,
          sessionCredits: 0,
        });
        message.success("数字人配置已保存");
      }
      await load();
    } catch (e: any) {
      message.error(e.message);
    } finally {
      setBusy("");
    }
  };

  return (
    <ChannelSection
      surface="subtle"
      title="OpenTalking 数字人参数"
      description={
        settings.checkedAt
          ? `最近检测：${new Date(settings.checkedAt).toLocaleString("zh-CN")}`
          : "需先在「服务连接」保存 OpenTalking 地址与密钥，再检测可用形象模板"
      }
      extra={
        <Button
          size="small"
          loading={busy === "check"}
          disabled={Boolean(busy && busy !== "check")}
          onClick={() => void run("check")}
        >
          检测服务与真实模型
        </Button>
      }
    >
      <div className="ai-ch-form-grid">
        <ChannelField label="启用数字人">
          <div className="ai-ch-switch-row">
            <Switch
              checked={settings.enabled}
              disabled={Boolean(busy)}
              onChange={(enabled) => setSettings({ ...settings, enabled })}
            />
            <Space size={14}>
              <Checkbox
                checked={settings.textEnabled}
                disabled={Boolean(busy)}
                onChange={(e) =>
                  setSettings({ ...settings, textEnabled: e.target.checked })
                }
              >
                文字口播
              </Checkbox>
              <Checkbox
                checked={settings.realtimeEnabled}
                disabled={Boolean(busy)}
                onChange={(e) =>
                  setSettings({
                    ...settings,
                    realtimeEnabled: e.target.checked,
                  })
                }
              >
                实时互动
              </Checkbox>
            </Space>
          </div>
        </ChannelField>

        <ChannelField label="开放形象模板">
          <Select
            mode="multiple"
            placeholder="检测服务后选择开放模板"
            disabled={Boolean(busy)}
            value={(settings.templates || []).map((t: Item) => t.id)}
            onChange={(ids) =>
              setSettings({
                ...settings,
                templates: ids.map((id: string) => {
                  const t = settings.availableTemplates.find(
                    (x: Item) => x.id === id,
                  );
                  return {
                    id: t.id,
                    model: t.model,
                    label: t.label || t.name || t.id,
                  };
                }),
              })
            }
            options={(settings.availableTemplates || []).map((t: Item) => ({
              value: t.id,
              label: t.label || t.name || t.id,
            }))}
          />
        </ChannelField>

        {(
          [
            ["ttsProvider", "语音合成服务"],
            ["ttsModel", "语音合成模型"],
            ["sttProvider", "语音识别服务"],
          ] as const
        ).map(([key, label]) => (
          <ChannelField key={key} label={label}>
            <Input
              value={settings[key]}
              disabled={Boolean(busy)}
              onChange={(e) =>
                setSettings({ ...settings, [key]: e.target.value })
              }
            />
          </ChannelField>
        ))}

        <ChannelField label="实时互动时长（分钟）">
          <InputNumber
            style={{ width: "100%" }}
            min={1}
            max={30}
            disabled={Boolean(busy)}
            value={settings.sessionMinutes}
            onChange={(sessionMinutes) =>
              setSettings({ ...settings, sessionMinutes })
            }
          />
        </ChannelField>

        <ChannelField label="口播文字上限">
          <InputNumber
            style={{ width: "100%" }}
            min={10}
            max={3000}
            disabled={Boolean(busy)}
            value={settings.maxTextLength}
            onChange={(maxTextLength) =>
              setSettings({ ...settings, maxTextLength })
            }
          />
        </ChannelField>

        <ChannelField label="可用声音（每行：声音 ID=显示名称）" fullWidth>
          <Input.TextArea
            rows={3}
            disabled={Boolean(busy)}
            value={(settings.voices || [])
              .map((v: Item) => `${v.id}=${v.label}`)
              .join("\n")}
            onChange={(e) =>
              setSettings({
                ...settings,
                voices: e.target.value
                  .split("\n")
                  .filter(Boolean)
                  .map((line) => {
                    const [id, ...label] = line.split("=");
                    return { id, label: label.join("=") || id };
                  }),
              })
            }
          />
        </ChannelField>
      </div>

      <ChannelActionBar hint="检测只读取推理服务模型状态，不创建视频。">
        <Button
          type="primary"
          loading={busy === "save"}
          disabled={Boolean(busy && busy !== "save")}
          onClick={() => void run("save")}
        >
          保存数字人配置
        </Button>
      </ChannelActionBar>
    </ChannelSection>
  );
}
