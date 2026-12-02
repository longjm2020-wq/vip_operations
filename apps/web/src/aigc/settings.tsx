import { useEffect, useState } from "react";
import {
  Alert,
  App,
  Button,
  Checkbox,
  Collapse,
  Tag,
  Form,
  Input,
  InputNumber,
  Select,
  Space,
  Spin,
  Switch,
  Tabs,
} from "antd";
import { Link } from "react-router-dom";
import { studioApi, type Item } from "./api";
import { BailianVoiceConnection } from "./bailian-voice-connection";
import "./settings.css";
const secretLabels: Record<string, string> = {
  XAI_API_KEY: "xAI 官方视频 Key",
  RUNNINGHUB_API_KEY: "RunningHub 深度参考 Key",
  OPENTALKING_GATEWAY_KEY: "OpenTalking 网关 Key",
  FAL_LIP_SYNC_API_KEY: "fal API Key",
};
export function ServiceSettings({
  onSaved,
  focusVoice = false,
}: {
  onSaved: () => void;
  focusVoice?: boolean;
}) {
  const { message } = App.useApp();
  const [tab, setTab] = useState("connections");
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
  if (error) return <Alert type="error" title={error} />;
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
  const secretField = (key: string) => (
    <Form.Item
      key={key}
      label={
        <span className="aigc-connection-field-label">
          {secretLabels[key]}
          <Tag
            color={
              keys[key]
                ? "processing"
                : config.secrets?.[key]
                  ? "success"
                  : "default"
            }
          >
            {keys[key] ? "待保存" : config.secrets?.[key] ? "已配置" : "未配置"}
          </Tag>
        </span>
      }
    >
      <Input.Password
        aria-label={secretLabels[key]}
        autoComplete="new-password"
        value={keys[key] || ""}
        onChange={(e) => {
          setDirty(true);
          setKeys({ ...keys, [key]: e.target.value });
        }}
        placeholder={
          config.secrets?.[key]
            ? "留空保留已保存密钥；填写可替换"
            : "填写 API Key，加密保存在服务器"
        }
      />
    </Form.Item>
  );
  const field = (key: string, label: string, placeholder: string) => (
    <Form.Item key={key} label={label}>
      <Input
        aria-label={label}
        value={config[key] || ""}
        placeholder={placeholder}
        onChange={(e) => {
          setDirty(true);
          setConfig({ ...config, [key]: e.target.value });
        }}
      />
    </Form.Item>
  );
  const label = (title: string, description: string) => (
    <div className="aigc-connection-label">
      <strong>{title}</strong>
      <span>{description}</span>
    </div>
  );
  const keyStatus = (names: string[]) => {
    const count = names.filter((key) => config.secrets?.[key]).length;
    return (
      <Tag
        color={
          names.some((key) => keys[key])
            ? "processing"
            : count
              ? "blue"
              : "default"
        }
      >
        {names.some((key) => keys[key])
          ? "待保存"
          : count
            ? `${count} 项已配置`
            : "待配置"}
      </Tag>
    );
  };
  return (
    <div className="aigc-service-settings">
      <Tabs
        activeKey={tab}
        onChange={setTab}
        items={[
          {
            key: "connections",
            label: "模型连接",
            children: (
              <Form layout="vertical" className="aigc-connections-form">
                <div className="aigc-connections-intro">
                  <p>
                    按用途管理连接。阿里云百炼 / 百炼北京在本模块仅接入服装口播复刻配音
                    （qwen-audio-3.1-tts-plus / cosyvoice-v3.5-plus / cosyvoice-v3.5-flash）。
                  </p>
                  <span>
                    视频生成与默认模型请前往{" "}
                    <Link to="/settings/ai">AI 模型管理（AgentAI / 三宝影像工坊）</Link>{" "}
                    配置；已有密钥留空保留。
                  </span>
                </div>
                <Collapse
                  className="aigc-connections-groups"
                  defaultActiveKey={focusVoice ? ["bailian-voice"] : ["bailian-voice"]}
                  items={[
                    {
                      key: "bailian-voice",
                      label: label("百炼音色连接", "服装口播 · 音色复刻与配音"),
                      extra: (
                        <Tag
                          color={
                            config.bailianVoiceSource === "voice"
                              ? "blue"
                              : "default"
                          }
                        >
                          {config.bailianVoiceSource === "voice"
                            ? "专用连接"
                            : "待核验"}
                        </Tag>
                      ),
                      children: (
                        <BailianVoiceConnection
                          config={config}
                          disabled={busy}
                          onSaved={(updated) => {
                            setConfig(
                              (current) =>
                                current && {
                                  ...current,
                                  revision: updated.revision,
                                  bailianVoiceWorkspaceId:
                                    updated.bailianVoiceWorkspaceId,
                                  bailianVoiceSource:
                                    updated.bailianVoiceSource,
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
                      ),
                    },
                    {
                      key: "images",
                      label: label("图片生成", "AgentAI"),
                      children: (
                        <p className="aigc-connection-note">
                          在 <Link to="/settings/ai">AI 模型管理</Link> 保存 AgentAI 连接并同步模型目录。
                        </p>
                      ),
                    },
                    {
                      key: "depth",
                      label: label("深度参考", "RunningHub 工作流"),
                      extra: keyStatus(["RUNNINGHUB_API_KEY"]),
                      children: (
                        <>
                          {field("runninghubWorkflowId", "RunningHub 工作流 ID", "选填")}
                          {secretField("RUNNINGHUB_API_KEY")}
                        </>
                      ),
                    },
                    {
                      key: "cozyclay",
                      label: label("CozyClay 三维预演", "AI 视频创作前 3D 机位与走位预演"),
                      extra: (
                        <Tag color={config.cozyclayBaseUrl ? "blue" : "default"}>
                          {config.cozyclayBaseUrl ? "已配置" : "选配"}
                        </Tag>
                      ),
                      children: (
                        <>
                          {field(
                            "cozyclayBaseUrl",
                            "CozyClay 独立部署 Web 地址",
                            "例如 https://cozyclay.example.com 或 http://localhost:5173",
                          )}
                          <p className="aigc-connection-note">
                            配置后可在「服装口播 → 爆款复刻工作流」中内嵌打开 CozyClay 进行三维预演与工程联动（支持 HTTPS 或本机 localhost）。
                          </p>
                        </>
                      ),
                    },
                    {
                      key: "scripts",
                      label: label("脚本与视觉分析", "Runware"),
                      children: (
                        <p className="aigc-connection-note">在 <Link to="/settings/ai">AI 模型管理</Link> 配置 Runware 或算力中转站及默认模型。</p>
                      ),
                    },
                    {
                      key: "lip-sync",
                      label: label("原声对口型", "MiniMax H3 Max Lip Sync"),
                      extra: keyStatus(["FAL_LIP_SYNC_API_KEY"]),
                      children: (
                        <>
                          <p className="aigc-connection-note">
                            使用 fal 云端服务生成 768P
                            口播。保存后可在口播页提交照片和录音。仅实际生成按
                            fal 计费。{" "}
                            <a
                              href="https://fal.ai/dashboard/keys"
                              target="_blank"
                              rel="noreferrer"
                            >
                              管理 fal 密钥
                            </a>
                          </p>
                          {secretField("FAL_LIP_SYNC_API_KEY")}
                        </>
                      ),
                    },
                    {
                      key: "digital",
                      label: label("数字人服务", "OpenTalking 推理网关"),
                      extra: keyStatus(["OPENTALKING_GATEWAY_KEY"]),
                      children: (
                        <>
                          {field(
                            "opentalkingBaseUrl",
                            "OpenTalking 推理服务地址",
                            "https://你的推理服务",
                          )}
                          {secretField("OPENTALKING_GATEWAY_KEY")}
                          <p className="aigc-connection-note">
                            保存连接后，到「数字人配置」检测模型并设置形象、声音及互动参数。
                          </p>
                          <Button onClick={() => setTab("digital")}>
                            前往数字人配置
                          </Button>
                        </>
                      ),
                    },
                    {
                      key: "legacy",
                      label: label("历史 xAI 视频", "用于已提交的 xAI 任务"),
                      extra: keyStatus(["XAI_API_KEY"]),
                      children: secretField("XAI_API_KEY"),
                    },
                  ]}
                />
                {!config.encryptionReady && (
                  <Alert type="warning" title="服务器凭据加密尚未就绪" />
                )}
                <div className="aigc-connections-savebar">
                  <span aria-live="polite">
                    {dirty ? "有未保存的修改" : "连接配置已同步"}
                  </span>
                  <Button
                    type="primary"
                    loading={busy}
                    disabled={!config.encryptionReady || !dirty}
                    onClick={save}
                  >
                    保存服务配置
                  </Button>
                </div>
              </Form>
            ),
          },
          {
            key: "digital",
            label: "数字人配置",
            children: <DigitalSettings />,
          },
        ]}
      />
    </div>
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
  if (error) return <Alert type="error" title={error} />;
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
    <Form layout="vertical">
      <Alert
        type="info"
        title="先保存模型连接，再检测可用形象模板"
        description="需要部署独立的 OpenTalking 推理服务。检测只读取模型状态，不创建视频。"
      />
      <Space style={{ margin: "16px 0" }}>
        <Button loading={busy === "check"} onClick={() => run("check")}>
          检测服务与真实模型
        </Button>
        <span>
          {settings.checkedAt
            ? `最近检测：${new Date(settings.checkedAt).toLocaleString()}`
            : "尚未检测"}
        </span>
      </Space>
      <Form.Item label="开放形象模板">
        <Select
          mode="multiple"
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
      </Form.Item>
      <Form.Item label="启用数字人">
        <Switch
          checked={settings.enabled}
          onChange={(enabled) => setSettings({ ...settings, enabled })}
        />
      </Form.Item>
      <Space>
        <Checkbox
          checked={settings.textEnabled}
          onChange={(e) =>
            setSettings({ ...settings, textEnabled: e.target.checked })
          }
        >
          启用文字口播
        </Checkbox>
        <Checkbox
          checked={settings.realtimeEnabled}
          onChange={(e) =>
            setSettings({ ...settings, realtimeEnabled: e.target.checked })
          }
        >
          启用实时互动
        </Checkbox>
      </Space>
      <div className="aigc-form-grid">
        {[
          ["ttsProvider", "语音合成服务"],
          ["ttsModel", "语音合成模型"],
          ["sttProvider", "语音识别服务"],
        ].map(([key, label]) => (
          <Form.Item key={key} label={label}>
            <Input
              value={settings[key]}
              onChange={(e) =>
                setSettings({ ...settings, [key]: e.target.value })
              }
            />
          </Form.Item>
        ))}
        <Form.Item label="实时互动时长（分钟）">
          <InputNumber
            min={1}
            max={30}
            value={settings.sessionMinutes}
            onChange={(sessionMinutes) =>
              setSettings({ ...settings, sessionMinutes })
            }
          />
        </Form.Item>
        <Form.Item label="口播文字上限">
          <InputNumber
            min={10}
            max={3000}
            value={settings.maxTextLength}
            onChange={(maxTextLength) =>
              setSettings({ ...settings, maxTextLength })
            }
          />
        </Form.Item>
      </div>
      <Form.Item label="可用声音（每行：声音 ID=显示名称）">
        <Input.TextArea
          rows={3}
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
      </Form.Item>
      <Button
        type="primary"
        loading={busy === "save"}
        onClick={() => run("save")}
      >
        保存数字人配置
      </Button>
    </Form>
  );
}
