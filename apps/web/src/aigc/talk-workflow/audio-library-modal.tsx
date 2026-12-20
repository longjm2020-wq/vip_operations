import { useEffect, useRef, useState } from "react";
import {
  Alert,
  App,
  Button,
  Checkbox,
  Empty,
  Input,
  Modal,
  Select,
  Space,
  Spin,
  Tabs,
  Tag,
} from "antd";
import {
  AudioOutlined,
  CheckOutlined,
  PauseCircleOutlined,
  PlayCircleOutlined,
  ReloadOutlined,
  SoundOutlined,
  UploadOutlined,
} from "@ant-design/icons";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { studioApi, uploadFormWithProgress } from "../api";
import type {
  WorkflowAudioLibrary,
  WorkflowShotView,
  WorkflowView,
} from "./types";

const emotionPresetOptions: Array<{
  value:
    | "auto"
    | "hook_suspense"
    | "poetic_warm"
    | "confident_modern"
    | "viral_energetic"
    | "intimate_story"
    | "grand_cta"
    | "calm_pro";
  label: string;
  instruction?: string;
  rate?: number;
  pitch?: number;
}> = [
  { value: "auto", label: "随剧情自动起伏（AI 导演推荐）" },
  {
    value: "hook_suspense",
    label: "悬念破题（前3秒抓人）",
    instruction:
      "开场抓人语气，声音略微压低并富有悬念感，关键转折词前稍作气口停顿，尾音轻扬。",
    rate: 0.94,
    pitch: 0.98,
  },
  {
    value: "poetic_warm",
    label: "温润叙事（东方美学/故事）",
    instruction:
      "用温柔细腻、富有东方诗意与画面感的叙事语气朗读，呼吸自然轻柔，句间有舒缓起伏。",
    rate: 0.93,
    pitch: 0.99,
  },
  {
    value: "confident_modern",
    label: "明快笃定（卖点/剪裁解读）",
    instruction:
      "用明快利落、自信笃定的现代都市口吻表达，吐字清晰有质感，重音落在核心卖点上。",
    rate: 1.05,
    pitch: 1.02,
  },
  {
    value: "viral_energetic",
    label: "热情种草（抖音爆款推荐）",
    instruction:
      "用热情饱满、轻快有感染力的种草推荐语气，语调上扬明亮，像发现宝藏一样分享。",
    rate: 1.12,
    pitch: 1.05,
  },
  {
    value: "intimate_story",
    label: "松弛共情（生活日常场景）",
    instruction:
      "用松弛自在、亲切贴近生活的朋友聊天语气朗读，柔和带微微笑意。",
    rate: 0.98,
    pitch: 1.0,
  },
  {
    value: "grand_cta",
    label: "铿锵收尾（品牌定格/金句）",
    instruction:
      "品牌收尾定格语气，情绪饱满大气、咬字清晰铿锵有力，最后一句放慢沉稳收束。",
    rate: 0.9,
    pitch: 0.96,
  },
  {
    value: "calm_pro",
    label: "专业干货（测评/参数解析）",
    instruction:
      "用客观沉稳、专业克制的讲解口吻，节奏均匀清晰，关键词适度强调。",
    rate: 1.0,
    pitch: 0.99,
  },
];

const workflowBasePath = "/commerce-video/workflows";
const audioLibraryPath = "/commerce-video/audio-library";
const defaultPreviewText = "姐妹们看这件衣服的面料垂坠感，上身非常显瘦显气质。";

/**
 * 配音轨音频库选择弹窗：
 * - 数字人音频库（克隆音色一键合成并绑定）
 * - 系统精选播报音色（百炼内置音色一键合成）
 * - 已有音频素材（已分离的音轨、历史配音、本机上传音频）
 */
export function AudioLibraryModal({
  open,
  account,
  workflowId,
  shot,
  onClose,
  onUpdated,
}: {
  open: boolean;
  account: string;
  workflowId: string;
  shot: WorkflowShotView | null;
  onClose: () => void;
  onUpdated: (workflow: WorkflowView) => void;
}) {
  const { message } = App.useApp();
  const client = useQueryClient();
  const [activeTab, setActiveTab] = useState("voices");
  const [textDraft, setTextDraft] = useState("");
  const [applyAll, setApplyAll] = useState(false);
  const [muteVideoAudio, setMuteVideoAudio] = useState(true);
  const [emotionPreset, setEmotionPreset] =
    useState<(typeof emotionPresetOptions)[number]["value"]>("auto");
  const [customInstruction, setCustomInstruction] = useState("");
  const [busyKey, setBusyKey] = useState("");
  const [playingId, setPlayingId] = useState<string | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const previewUrlCacheRef = useRef<Map<string, string>>(new Map());

  useEffect(() => {
    if (open && shot) {
      setTextDraft(shot.caption || "");
      setMuteVideoAudio(shot.audioMuted ?? true);
      setApplyAll(false);
      setEmotionPreset("auto");
      setCustomInstruction("");
    }
    return () => {
      if (audioRef.current) {
        audioRef.current.pause();
        audioRef.current = null;
      }
      setPlayingId(null);
    };
  }, [open, shot]);

  useEffect(() => {
    const cache = previewUrlCacheRef.current;
    return () => {
      for (const url of cache.values()) {
        URL.revokeObjectURL(url);
      }
      cache.clear();
    };
  }, []);

  const libQuery = useQuery<WorkflowAudioLibrary>({
    queryKey: ["commerce-workflow", account, "audio-library"],
    enabled: open,
    queryFn: ({ signal }) =>
      studioApi(audioLibraryPath, "GET", undefined, { signal }),
  });

  const stopAudio = () => {
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current.currentTime = 0;
      audioRef.current = null;
    }
    setPlayingId(null);
  };

  const playDirectUrl = (id: string, url: string) => {
    if (playingId === id) {
      stopAudio();
      return;
    }
    stopAudio();
    const audio = new Audio(url);
    audioRef.current = audio;
    audio.onended = () => {
      if (audioRef.current === audio) {
        audioRef.current = null;
        setPlayingId(null);
      }
    };
    audio.onerror = () => {
      if (audioRef.current === audio) {
        audioRef.current = null;
        setPlayingId(null);
      }
      message.error("音频播放失败，请稍后重试");
    };
    setPlayingId(id);
    void audio.play().catch(() => {
      setPlayingId(null);
      message.error("浏览器阻止了自动播放，请重新点击试听");
    });
  };

  const previewClonedVoice = async (voiceId: string) => {
    const id = `voice:${voiceId}`;
    if (playingId === id) {
      stopAudio();
      return;
    }
    stopAudio();
    setBusyKey(`preview:${voiceId}`);
    try {
      const presetMeta = emotionPresetOptions.find((o) => o.value === emotionPreset);
      const customText = customInstruction.trim();
      const previewInstruction =
        customText || presetMeta?.instruction || undefined;
      const previewRate = presetMeta?.rate;
      const previewPitch = presetMeta?.pitch;
      const cacheKey = `${voiceId}|${emotionPreset}|${customText}`;
      let url = previewUrlCacheRef.current.get(cacheKey);
      if (!url) {
        const res = await fetch(
          `/api/v1/aigc/commerce-video/voices/${encodeURIComponent(voiceId)}/preview`,
          {
            method: "POST",
            credentials: "include",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              requestId: crypto.randomUUID(),
              text: (textDraft || shot?.caption || defaultPreviewText).slice(0, 120),
              ...(previewInstruction
                ? { instruction: previewInstruction.slice(0, 240) }
                : {}),
              ...(previewRate !== undefined ? { rate: previewRate } : {}),
              ...(previewPitch !== undefined ? { pitch: previewPitch } : {}),
            }),
          },
        );
        if (!res.ok) {
          throw new Error("试听生成失败，请确认音色已就绪");
        }
        const blob = await res.blob();
        url = URL.createObjectURL(blob);
        previewUrlCacheRef.current.set(cacheKey, url);
      }
      playDirectUrl(id, url);
    } catch (err) {
      message.error((err as Error).message || "试听失败");
    } finally {
      setBusyKey("");
    }
  };

  const bindClonedVoice = async (voiceId: string) => {
    if (!shot) return;
    const text = textDraft.trim();
    if (!text) {
      message.warning("请先填写配音文案");
      return;
    }
    setBusyKey(`bind-voice:${voiceId}`);
    try {
      const updated = (await studioApi(
        `${workflowBasePath}/${encodeURIComponent(workflowId)}/shots/${encodeURIComponent(shot.id)}/bind-audio`,
        "POST",
        {
          mode: "voice_tts",
          voiceId,
          text,
          applyAll,
          muteVideoAudio,
          emotionPreset,
          ...(customInstruction.trim()
            ? { customInstruction: customInstruction.trim() }
            : {}),
        },
        { readTimeoutMs: 120_000 },
      )) as WorkflowView;
      onUpdated(updated);
      void client.invalidateQueries({
        queryKey: ["commerce-workflow", account, "audio-library"],
      });
      message.success(
        applyAll
          ? "已按剧情情绪起伏为全部分镜生成并绑定声音"
          : `已为 ${shot.id} 生成并绑定带情绪起伏的声音`,
      );
      onClose();
    } catch (err) {
      message.error((err as Error).message || "合成并绑定音色失败");
    } finally {
      setBusyKey("");
    }
  };

  const bindSystemVoice = async (voice: string) => {
    if (!shot) return;
    const text = textDraft.trim();
    if (!text) {
      message.warning("请先填写配音文案");
      return;
    }
    setBusyKey(`bind-sys:${voice}`);
    try {
      const updated = (await studioApi(
        `${workflowBasePath}/${encodeURIComponent(workflowId)}/shots/${encodeURIComponent(shot.id)}/bind-audio`,
        "POST",
        {
          mode: "system_tts",
          voice,
          text,
          applyAll,
          muteVideoAudio,
          emotionPreset,
          ...(customInstruction.trim()
            ? { customInstruction: customInstruction.trim() }
            : {}),
        },
        { readTimeoutMs: 120_000 },
      )) as WorkflowView;
      onUpdated(updated);
      void client.invalidateQueries({
        queryKey: ["commerce-workflow", account, "audio-library"],
      });
      message.success(
        applyAll
          ? "已按剧情情绪起伏为全部分镜生成系统声音"
          : `已为 ${shot.id} 绑定带情绪起伏的系统声音`,
      );
      onClose();
    } catch (err) {
      message.error((err as Error).message || "系统音色合成失败");
    } finally {
      setBusyKey("");
    }
  };

  const bindExistingAsset = async (assetId: string, label: string) => {
    if (!shot) return;
    setBusyKey(`bind-asset:${assetId}`);
    try {
      const updated = (await studioApi(
        `${workflowBasePath}/${encodeURIComponent(workflowId)}/shots/${encodeURIComponent(shot.id)}/bind-audio`,
        "POST",
        {
          mode: "asset",
          assetId,
          label,
          muteVideoAudio,
        },
      )) as WorkflowView;
      onUpdated(updated);
      message.success(`已将「${label}」绑定到 ${shot.id} 配音轨`);
      onClose();
    } catch (err) {
      message.error((err as Error).message || "绑定音频素材失败");
    } finally {
      setBusyKey("");
    }
  };

  const handleUploadLocalAudio = async (file: File) => {
    if (!shot) return;
    setBusyKey("upload");
    try {
      const form = new FormData();
      form.set("slot", "audio");
      form.set("shotId", shot.id);
      form.set("name", file.name.slice(0, 80));
      form.set("file", file);
      const res = (await uploadFormWithProgress(
        `${workflowBasePath}/${encodeURIComponent(workflowId)}/assets`,
        form,
        { timeoutMs: 90_000 },
      )) as { workflow?: WorkflowView } | undefined;
      if (res?.workflow) {
        onUpdated(res.workflow);
      }
      void client.invalidateQueries({
        queryKey: ["commerce-workflow", account, "audio-library"],
      });
      message.success(`已上传并绑定音频「${file.name}」`);
      onClose();
    } catch (err) {
      message.error((err as Error).message || "上传音频失败");
    } finally {
      setBusyKey("");
    }
  };

  const library = libQuery.data;

  return (
    <Modal
      open={open}
      width={660}
      title={
        shot
          ? `从音频库选择声音（${shot.id} · ${shot.title || "未命名分镜"}）`
          : "从音频库选择声音"
      }
      onCancel={() => {
        stopAudio();
        onClose();
      }}
      footer={[
        <Button
          key="close"
          onClick={() => {
            stopAudio();
            onClose();
          }}
        >
          关闭
        </Button>,
      ]}
      destroyOnHidden
    >
      <div className="wf-audio-lib-top">
        <Input.TextArea
          rows={2}
          maxLength={500}
          value={textDraft}
          placeholder="填写本镜配音文案（默认沿用当前分镜台词，可按需微调）"
          onChange={(e) => setTextDraft(e.target.value)}
        />
        <div className="wf-audio-lib-emotion">
          <div className="wf-audio-lib-emotion-row">
            <span className="wf-muted" style={{ fontSize: 12, flex: "none" }}>
              情绪导演
            </span>
            <Select
              size="small"
              style={{ flex: 1, minWidth: 200 }}
              value={emotionPreset}
              options={emotionPresetOptions.map(({ value, label }) => ({
                value,
                label,
              }))}
              onChange={setEmotionPreset}
            />
          </div>
          <Input
            size="small"
            maxLength={180}
            value={customInstruction}
            placeholder="可选语气补充，例如：前句轻柔悬念、尾句铿锵上扬、关键卖点加重"
            onChange={(e) => setCustomInstruction(e.target.value)}
          />
        </div>
        <div className="wf-audio-lib-opts">
          <Checkbox
            checked={muteVideoAudio}
            onChange={(e) => setMuteVideoAudio(e.target.checked)}
          >
            静音画面原声（推荐，避免双声重叠）
          </Checkbox>
          <Checkbox
            checked={applyAll}
            onChange={(e) => setApplyAll(e.target.checked)}
          >
            一键应用到全部含台词分镜
          </Checkbox>
        </div>
      </div>

      {libQuery.isLoading ? (
        <div style={{ padding: 32, textAlign: "center" }}>
          <Spin description="正在读取音频库…" />
        </div>
      ) : libQuery.isError ? (
        <div style={{ padding: "20px 0" }}>
          <Alert
            type="error"
            showIcon
            title="读取音频库失败"
            description={
              (libQuery.error as Error | undefined)?.message ||
              "无法加载音色与音频素材，请稍后重试。"
            }
            action={
              <Button
                size="small"
                icon={<ReloadOutlined />}
                onClick={() => void libQuery.refetch()}
              >
                重新加载
              </Button>
            }
          />
        </div>
      ) : (
        <Tabs
          activeKey={activeTab}
          onChange={setActiveTab}
          items={[
            {
              key: "voices",
              label: `数字人音频库 (${library?.voices?.length || 0})`,
              children: (
                <div className="wf-audio-lib-list">
                  {!library?.bailianConfigured && (
                    <Alert
                      type="warning"
                      showIcon
                      title="尚未配置百炼音色连接，请前往系统设置配置后启用克隆音色合成；当前仍可在「已有音频素材」中上传或复用本地音频。"
                    />
                  )}
                  {(library?.voices || []).length === 0 ? (
                    <Empty
                      image={Empty.PRESENTED_IMAGE_SIMPLE}
                      description="数字人音频库暂无已就绪的克隆音色，可先在工作台「创作资产库 → 音频库」克隆，或直接切换「系统精选音色 / 已有音频素材」。"
                    />
                  ) : (
                    (library?.voices || []).map((voice) => {
                      const ready =
                        voice.available !== false &&
                        (!voice.status || voice.status === "ready");
                      const isPlaying = playingId === `voice:${voice.id}`;
                      return (
                        <div key={voice.id} className="wf-audio-lib-item">
                          <div className="wf-audio-lib-meta">
                            <strong>
                              <AudioOutlined /> {voice.name}
                            </strong>
                            <span className="wf-muted">
                              {voice.model || "克隆音色"}
                              {!ready ? "（未就绪）" : ""}
                            </span>
                          </div>
                          <Space size={6}>
                            <Button
                              size="small"
                              icon={
                                isPlaying ? (
                                  <PauseCircleOutlined />
                                ) : (
                                  <PlayCircleOutlined />
                                )
                              }
                              disabled={!ready || busyKey === `bind-voice:${voice.id}`}
                              loading={busyKey === `preview:${voice.id}`}
                              onClick={() => void previewClonedVoice(voice.id)}
                            >
                              {isPlaying ? "停止" : "试听"}
                            </Button>
                            <Button
                              size="small"
                              type="primary"
                              icon={<CheckOutlined />}
                              disabled={!ready || Boolean(busyKey && busyKey !== `bind-voice:${voice.id}`)}
                              loading={busyKey === `bind-voice:${voice.id}`}
                              onClick={() => void bindClonedVoice(voice.id)}
                            >
                              生成并绑定
                            </Button>
                          </Space>
                        </div>
                      );
                    })
                  )}
                </div>
              ),
            },
            {
              key: "system",
              label: `系统精选音色 (${library?.systemVoices?.length || 0})`,
              children: (
                <div className="wf-audio-lib-list">
                  {(library?.systemVoices || []).map((voice) => (
                    <div key={voice.id} className="wf-audio-lib-item">
                      <div className="wf-audio-lib-meta">
                        <strong>
                          <SoundOutlined /> {voice.label}
                        </strong>
                        <span className="wf-muted">{voice.description}</span>
                      </div>
                      <Button
                        size="small"
                        type="primary"
                        icon={<CheckOutlined />}
                        disabled={!voice.configured || Boolean(busyKey && busyKey !== `bind-sys:${voice.id}`)}
                        loading={busyKey === `bind-sys:${voice.id}`}
                        onClick={() => void bindSystemVoice(voice.id)}
                      >
                        生成并绑定
                      </Button>
                    </div>
                  ))}
                  {!library?.bailianConfigured && (
                    <Alert
                      type="info"
                      showIcon
                      title="配置百炼音色连接后即可一键合成系统播报音色。"
                    />
                  )}
                </div>
              ),
            },
            {
              key: "assets",
              label: `已有音频素材 (${library?.assets?.length || 0})`,
              children: (
                <div className="wf-audio-lib-list">
                  <div className="wf-audio-lib-upload-bar">
                    <label className="wf-file-btn wf-file-btn-sm">
                      <UploadOutlined />{" "}
                      {busyKey === "upload" ? "上传中…" : "上传本地音频（MP3/WAV/M4A）"}
                      <input
                        type="file"
                        accept="audio/mpeg,audio/wav,audio/mp4,audio/x-m4a,.mp3,.wav,.m4a"
                        disabled={Boolean(busyKey)}
                        onChange={(e) => {
                          const file = e.target.files?.[0];
                          e.target.value = "";
                          if (file) void handleUploadLocalAudio(file);
                        }}
                      />
                    </label>
                    <span className="wf-muted">
                      自动汇总已分离的音轨、历史配音与上传音频
                    </span>
                  </div>
                  {(library?.assets || []).length === 0 ? (
                    <Empty
                      image={Empty.PRESENTED_IMAGE_SIMPLE}
                      description="暂无历史音频素材，可在画面轨点击「分离音频」或点击上方按钮上传本地音频。"
                    />
                  ) : (
                    (library?.assets || []).map((asset) => {
                      const isPlaying = playingId === `asset:${asset.id}`;
                      return (
                        <div key={asset.id} className="wf-audio-lib-item">
                          <div className="wf-audio-lib-meta">
                            <strong>{asset.name}</strong>
                            <Space size={4}>
                              <Tag style={{ marginInlineEnd: 0 }}>
                                {asset.source.includes("detached-audio")
                                  ? "分离音轨"
                                  : asset.source.includes("voice-tts") ||
                                      asset.source.includes("system-tts")
                                    ? "合成配音"
                                    : "音频素材"}
                              </Tag>
                              {asset.createdAt && (
                                <span className="wf-muted">
                                  {new Date(asset.createdAt).toLocaleString()}
                                </span>
                              )}
                            </Space>
                          </div>
                          <Space size={6}>
                            {asset.url && (
                              <Button
                                size="small"
                                icon={
                                  isPlaying ? (
                                    <PauseCircleOutlined />
                                  ) : (
                                    <PlayCircleOutlined />
                                  )
                                }
                                onClick={() => playDirectUrl(`asset:${asset.id}`, asset.url!)}
                              >
                                {isPlaying ? "停止" : "试听"}
                              </Button>
                            )}
                            <Button
                              size="small"
                              type="primary"
                              icon={<CheckOutlined />}
                              loading={busyKey === `bind-asset:${asset.id}`}
                              disabled={Boolean(busyKey && busyKey !== `bind-asset:${asset.id}`)}
                              onClick={() => void bindExistingAsset(asset.id, asset.name)}
                            >
                              绑定到此镜
                            </Button>
                          </Space>
                        </div>
                      );
                    })
                  )}
                </div>
              ),
            },
          ]}
        />
      )}
    </Modal>
  );
}
