import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  Alert,
  App,
  Button,
  Input,
  Modal,
  Segmented,
  Select,
  Space,
  Tag,
  Tooltip,
} from "antd";
import {
  AudioOutlined,
  EnvironmentOutlined,
  LoadingOutlined,
  PauseOutlined,
  PlusOutlined,
  ReloadOutlined,
  SearchOutlined,
  SkinOutlined,
  SoundOutlined,
  TeamOutlined,
  ToolOutlined,
  UserOutlined,
} from "@ant-design/icons";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  BailianCommerceVoice,
  BailianCommerceVoiceCatalog,
} from "../../../packages/contracts/src/bailian-commerce-voice";
import type {
  CreativeAsset,
  DigitalHumanCharacter,
} from "../../../packages/contracts/src/commerce-talk-workflow";
import {
  employeeKindLabels,
  type Employee,
} from "../../../packages/contracts/src/assistant-employees";
import { assistantPublicText } from "../../../packages/contracts/src/ai-presentation";
import { csrf, queryClient } from "./api";
import { useEmployeeDirectory } from "./assistant-employees";
import { WorkspaceDualSidebar } from "./workspace-dual-rail";
import { useCan, useUser } from "./shared";
import { studioApi } from "./aigc/api";
import {
  CommerceBailianVoice,
  bailianVoiceModelLabel,
} from "./aigc/commerce-bailian-voice";
import { CharacterLibraryPanel } from "./aigc/talk-workflow/character-library";
import { CreativeAssetVaultPanel } from "./aigc/talk-workflow/creative-asset-vault";
import "./aigc/talk-workflow/talk-workflow.css";

export type CreativeHubSection =
  | "characters"
  | "voices"
  | "garments"
  | "props"
  | "scenes";

export const creativeHubSections: Array<{
  key: CreativeHubSection;
  label: string;
  shortLabel: string;
  createLabel: string;
  graphCategory: string;
  graphPrefix: string;
  tone: string;
  icon: ReactNode;
}> = [
  {
    key: "characters",
    label: "数字人形象库",
    shortLabel: "形象库",
    createLabel: "新建角色",
    graphCategory: "数字人形象",
    graphPrefix: "形象",
    tone: "indigo",
    icon: <UserOutlined />,
  },
  {
    key: "voices",
    label: "数字人音频库",
    shortLabel: "音频库",
    createLabel: "克隆音色 / 试听",
    graphCategory: "数字人音频",
    graphPrefix: "音色",
    tone: "cyan",
    icon: <AudioOutlined />,
  },
  {
    key: "garments",
    label: "品牌服饰库",
    shortLabel: "服饰库",
    createLabel: "新建服饰",
    graphCategory: "服饰库",
    graphPrefix: "服饰",
    tone: "amber",
    icon: <SkinOutlined />,
  },
  {
    key: "props",
    label: "品牌道具库",
    shortLabel: "道具库",
    createLabel: "新建道具",
    graphCategory: "道具库",
    graphPrefix: "道具",
    tone: "violet",
    icon: <ToolOutlined />,
  },
  {
    key: "scenes",
    label: "品牌场景库",
    shortLabel: "场景库",
    createLabel: "新建场景",
    graphCategory: "场景库",
    graphPrefix: "场景",
    tone: "emerald",
    icon: <EnvironmentOutlined />,
  },
];

const voiceStatusLabels: Record<BailianCommerceVoice["status"], string> = {
  ready: "可使用",
  pending: "创建中",
  failed: "创建失败",
  unknown: "待核对",
};

const defaultVoicePreviewText = "这件外套是日常通勤款，看看它的版型和袖口。";

/** 请求百炼音色试听音频（后端已按 voice_id + 文案摘要自动缓存，不重复计费）。 */
async function fetchVoicePreviewBlob(voiceId: string, text: string) {
  const response = await fetch(
    `/api/v1/aigc/commerce-video/voices/${encodeURIComponent(voiceId)}/preview`,
    {
      method: "POST",
      credentials: "same-origin",
      signal: AbortSignal.timeout(60_000),
      headers: { "Content-Type": "application/json", "X-CSRF-Token": csrf },
      body: JSON.stringify({ requestId: crypto.randomUUID(), text }),
    },
  );
  if (
    response.ok &&
    response.headers.get("content-type")?.includes("audio/mpeg")
  ) {
    return response.blob();
  }
  if (response.status === 401) queryClient.setQueryData(["me"], null);
  const failure = await response.json().catch(() => null);
  const detail = failure?.error;
  throw new Error(
    assistantPublicText(
      (typeof detail === "string" ? detail : detail?.message) ||
        (response.status === 401
          ? "登录状态已失效，请重新登录。"
          : "暂未能获取试听音频，请稍后重试。"),
    ),
  );
}

/**
 * 统一读取当前账号下的数字人形象库、克隆音频库及服饰/道具/场景持久化素材库。
 * 与 AIGC 创作工作台共享同一批 React Query Key，实现工作台与 AIGC 创作实时双向同步。
 */
export function useWorkspaceCreativeAssets(enabled: boolean) {
  const user = useUser();
  const canAigc = useCan("aigc.use");
  const canProduct = useCan("product.read");
  const ready = enabled && canAigc && canProduct;
  const account = String(user.id);

  const charactersQuery = useQuery<{ characters: DigitalHumanCharacter[] }>({
    queryKey: ["digital-human-characters", account],
    enabled: ready,
    staleTime: 15_000,
    queryFn: ({ signal }) =>
      studioApi("/commerce-video/characters", "GET", undefined, { signal }),
  });

  const voicesQuery = useQuery<{ voices: BailianCommerceVoice[] }>({
    queryKey: ["commerce-video", account, "bailian-voices"],
    enabled: ready,
    staleTime: 15_000,
    queryFn: ({ signal }) =>
      studioApi("/commerce-video/voices", "GET", undefined, { signal }),
  });

  const garmentsQuery = useQuery<{ assets: CreativeAsset[] }>({
    queryKey: ["creative-assets", account, "garment"],
    enabled: ready,
    staleTime: 15_000,
    queryFn: ({ signal }) =>
      studioApi(
        "/commerce-video/creative-assets?kind=garment",
        "GET",
        undefined,
        { signal },
      ),
  });

  const propsQuery = useQuery<{ assets: CreativeAsset[] }>({
    queryKey: ["creative-assets", account, "prop"],
    enabled: ready,
    staleTime: 15_000,
    queryFn: ({ signal }) =>
      studioApi("/commerce-video/creative-assets?kind=prop", "GET", undefined, {
        signal,
      }),
  });

  const scenesQuery = useQuery<{ assets: CreativeAsset[] }>({
    queryKey: ["creative-assets", account, "scene"],
    enabled: ready,
    staleTime: 15_000,
    queryFn: ({ signal }) =>
      studioApi(
        "/commerce-video/creative-assets?kind=scene",
        "GET",
        undefined,
        { signal },
      ),
  });

  return {
    account,
    ready,
    characters: charactersQuery.data?.characters || [],
    voices: voicesQuery.data?.voices || [],
    garments: garmentsQuery.data?.assets || [],
    props: propsQuery.data?.assets || [],
    scenes: scenesQuery.data?.assets || [],
    isFetching:
      charactersQuery.isFetching ||
      voicesQuery.isFetching ||
      garmentsQuery.isFetching ||
      propsQuery.isFetching ||
      scenesQuery.isFetching,
    refetchAll: () =>
      Promise.all([
        charactersQuery.refetch(),
        voicesQuery.refetch(),
        garmentsQuery.refetch(),
        propsQuery.refetch(),
        scenesQuery.refetch(),
      ]),
  };
}

/**
 * 数字人音频库（克隆音色管理与 AI 员工授权）：
 * - 列表展示每条专属克隆音色的模型、可用状态与 AI 员工授权范围
 * - 点击授权按钮可随时为任意 AI 员工开启或取消引用权限
 * - 支持一键展开百炼音频克隆与在线试听管理
 */
export function VoiceLibraryVaultPanel({
  account,
  enabled,
  variant = "sidebar",
  createSignal = 0,
  searchQuery = "",
  grantFilter = "all",
}: {
  account: string;
  enabled: boolean;
  variant?: "sidebar" | "stage";
  createSignal?: number;
  searchQuery?: string;
  grantFilter?: "all" | "granted" | "ungranted";
}) {
  const { message } = App.useApp();
  const client = useQueryClient();
  const [showCloneStudio, setShowCloneStudio] = useState(false);
  const [grantTarget, setGrantTarget] = useState<BailianCommerceVoice | null>(
    null,
  );
  const [playingVoiceId, setPlayingVoiceId] = useState<string | null>(null);
  const [loadingVoiceId, setLoadingVoiceId] = useState<string | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const previewUrlCacheRef = useRef<Map<string, string>>(new Map());
  const previewPlayTokenRef = useRef(0);

  const stopPreview = () => {
    previewPlayTokenRef.current += 1;
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current.currentTime = 0;
      audioRef.current = null;
    }
    setPlayingVoiceId(null);
    setLoadingVoiceId(null);
  };

  useEffect(() => {
    return () => {
      if (audioRef.current) {
        audioRef.current.pause();
        audioRef.current = null;
      }
      for (const url of previewUrlCacheRef.current.values()) {
        URL.revokeObjectURL(url);
      }
      previewUrlCacheRef.current.clear();
    };
  }, []);

  const handleTogglePreview = async (voice: BailianCommerceVoice) => {
    if (voice.status !== "ready" || voice.available === false) return;
    if (playingVoiceId === voice.id || loadingVoiceId === voice.id) {
      stopPreview();
      return;
    }
    stopPreview();
    const token = previewPlayTokenRef.current;
    try {
      let url = previewUrlCacheRef.current.get(voice.id);
      if (!url) {
        setLoadingVoiceId(voice.id);
        const blob = await fetchVoicePreviewBlob(
          voice.id,
          defaultVoicePreviewText,
        );
        if (previewPlayTokenRef.current !== token) return;
        url = URL.createObjectURL(blob);
        previewUrlCacheRef.current.set(voice.id, url);
        setLoadingVoiceId(null);
      }
      const audio = new Audio(url);
      audioRef.current = audio;
      audio.onended = () => {
        if (audioRef.current === audio) {
          audioRef.current = null;
          setPlayingVoiceId(null);
        }
      };
      audio.onerror = () => {
        if (audioRef.current === audio) {
          audioRef.current = null;
          setPlayingVoiceId(null);
          message.error("音频播放失败，请重试");
        }
      };
      setPlayingVoiceId(voice.id);
      await audio.play();
    } catch (err) {
      if (previewPlayTokenRef.current !== token) return;
      setLoadingVoiceId(null);
      setPlayingVoiceId(null);
      message.error(
        err instanceof Error ? err.message : "试听音色失败，请稍后重试",
      );
    }
  };

  useEffect(() => {
    if (createSignal > 0 && enabled) {
      setShowCloneStudio(true);
    }
  }, [createSignal, enabled]);

  const voicesQuery = useQuery<{ voices: BailianCommerceVoice[] }>({
    queryKey: ["commerce-video", account, "bailian-voices"],
    enabled,
    queryFn: ({ signal }) =>
      studioApi("/commerce-video/voices", "GET", undefined, { signal }),
  });

  const optionsQuery = useQuery<{ bailian?: BailianCommerceVoiceCatalog }>({
    queryKey: ["commerce-video", account, "options"],
    enabled: enabled && showCloneStudio,
    queryFn: ({ signal }) =>
      studioApi("/commerce-video/options", "GET", undefined, { signal }),
  });

  const employeeDir = useEmployeeDirectory(enabled, false);
  const activeEmployees = useMemo(
    () => (employeeDir.data?.employees || []).filter((emp) => !emp.archived),
    [employeeDir.data],
  );
  const employeeNameMap = useMemo(
    () => new Map(activeEmployees.map((emp) => [emp.id, emp.name])),
    [activeEmployees],
  );

  const allVoices = voicesQuery.data?.voices || [];
  const queryLower = searchQuery.trim().toLowerCase();
  const voices = allVoices.filter((voice) => {
    const grantedCount = (voice.employeeIds || []).filter((id) =>
      employeeNameMap.has(id),
    ).length;
    if (grantFilter === "granted" && grantedCount === 0) return false;
    if (grantFilter === "ungranted" && grantedCount > 0) return false;
    if (!queryLower) return true;
    return `${voice.name} ${voice.model} ${bailianVoiceModelLabel(voice.model) || ""} ${voice.note || ""}`
      .toLowerCase()
      .includes(queryLower);
  });

  const isStage = variant === "stage";
  const content = (
    <>
      {!isStage && (
        <div className="wf-section-card-head">
          <span>
            <AudioOutlined /> 数字人音频库（克隆音色 · 可授权 AI 员工）
          </span>
          <Button
            size="small"
            type={showCloneStudio ? "default" : "primary"}
            icon={showCloneStudio ? <SoundOutlined /> : <PlusOutlined />}
            disabled={!enabled}
            onClick={() => setShowCloneStudio((v) => !v)}
          >
            {showCloneStudio ? "收起克隆与试听" : "克隆新音色 / 试听"}
          </Button>
        </div>
      )}

      {voices.length ? (
        <div className={isStage ? "workspace-asset-grid" : "wf-vault-list"}>
          {voices.map((voice) => {
            const grantedIds = (voice.employeeIds || []).filter((id) =>
              employeeNameMap.has(id),
            );
            const grantedNames = grantedIds
              .map((id) => employeeNameMap.get(id))
              .filter(Boolean)
              .join("、");
            const canPlay =
              voice.status === "ready" && voice.available !== false;
            const isPlaying = playingVoiceId === voice.id;
            const isLoading = loadingVoiceId === voice.id;
            return (
              <div key={voice.id} className="wf-vault-card">
                <Tooltip
                  title={
                    !canPlay
                      ? voice.note || "当前音色暂不可试听"
                      : isLoading
                        ? "正在合成试听音频…"
                        : isPlaying
                          ? "正在试听，点击停止"
                          : "点击试听音色"
                  }
                >
                  <button
                    type="button"
                    className={`wf-vault-thumb wf-voice-thumb wf-voice-play-btn${canPlay ? " is-playable" : ""}${isPlaying ? " is-playing" : ""}${isLoading ? " is-loading" : ""}`}
                    aria-label={
                      isPlaying
                        ? `停止试听 ${voice.name}`
                        : `试听音色 ${voice.name}`
                    }
                    disabled={!canPlay}
                    onClick={() => void handleTogglePreview(voice)}
                  >
                    {isLoading ? (
                      <LoadingOutlined />
                    ) : isPlaying ? (
                      <PauseOutlined />
                    ) : (
                      <SoundOutlined />
                    )}
                  </button>
                </Tooltip>
                <div className="wf-vault-body">
                  <div className="wf-vault-top">
                    <strong className="wf-vault-name">{voice.name}</strong>
                    <Tag
                      style={{ margin: 0, fontSize: 10 }}
                      color={
                        voice.status === "ready"
                          ? "blue"
                          : voice.status === "failed"
                            ? "red"
                            : "default"
                      }
                    >
                      {voiceStatusLabels[voice.status] || voice.status}
                    </Tag>
                  </div>
                  <p className="wf-vault-desc">
                    模型：{bailianVoiceModelLabel(voice.model) || voice.model}
                    {voice.note ? ` · ${voice.note}` : ""}
                  </p>
                  <div className="wf-vault-footer">
                    <Tooltip
                      title={
                        grantedIds.length
                          ? `已授权 AI 员工（配音/视频/口播可引用）：${grantedNames}`
                          : "暂未授权任何 AI 员工，点击配置"
                      }
                    >
                      <button
                        type="button"
                        className={`wf-grant-pill${grantedIds.length ? " is-granted" : ""}`}
                        onClick={() => setGrantTarget(voice)}
                      >
                        <TeamOutlined />
                        <span>
                          {grantedIds.length
                            ? `${grantedIds.length} 位 AI 员工可引用`
                            : "授权 AI 员工引用"}
                        </span>
                      </button>
                    </Tooltip>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        <div className={isStage ? "workspace-asset-empty" : undefined}>
          <p className="wf-muted">
            {queryLower || grantFilter !== "all"
              ? "没有匹配的克隆音色"
              : "暂无专属克隆音色。点击右上角「克隆音色 / 试听」上传 10~20 秒清晰单人录音即可建立品牌专属音色，并随时授权给 AI 员工。"}
          </p>
        </div>
      )}

      {showCloneStudio && isStage && (
        <Modal
          open
          width={640}
          title="克隆新音色与在线试听"
          footer={null}
          onCancel={() => setShowCloneStudio(false)}
        >
          {optionsQuery.data?.bailian ? (
            <CommerceBailianVoice
              account={account}
              catalog={optionsQuery.data.bailian}
              disabled={false}
              onBusy={() => {}}
              onRecheck={() =>
                void client.invalidateQueries({
                  queryKey: ["commerce-video", account, "options"],
                })
              }
              onSelect={(v) => {
                message.success(
                  `音色「${v.name}」已就绪，可点击卡片授权给 AI 员工`,
                );
                void client.invalidateQueries({
                  queryKey: ["commerce-video", account, "bailian-voices"],
                });
              }}
              onRemoved={() => {
                void client.invalidateQueries({
                  queryKey: ["commerce-video", account, "bailian-voices"],
                });
              }}
            />
          ) : (
            <p className="wf-muted">正在加载百炼音色连接配置…</p>
          )}
        </Modal>
      )}

      {showCloneStudio && !isStage && (
        <div className="wf-voice-studio-wrap">
          {optionsQuery.data?.bailian ? (
            <CommerceBailianVoice
              account={account}
              catalog={optionsQuery.data.bailian}
              disabled={false}
              onBusy={() => {}}
              onRecheck={() =>
                void client.invalidateQueries({
                  queryKey: ["commerce-video", account, "options"],
                })
              }
              onSelect={(v) => {
                message.success(`音色「${v.name}」已就绪，可点击卡片授权给 AI 员工`);
                void client.invalidateQueries({
                  queryKey: ["commerce-video", account, "bailian-voices"],
                });
              }}
              onRemoved={() => {
                void client.invalidateQueries({
                  queryKey: ["commerce-video", account, "bailian-voices"],
                });
              }}
            />
          ) : (
            <p className="wf-muted">正在加载百炼音色连接配置…</p>
          )}
        </div>
      )}

      {grantTarget && (
        <VoiceGrantModal
          voice={grantTarget}
          employees={activeEmployees}
          onClose={() => setGrantTarget(null)}
          onSaved={() => {
            void client.invalidateQueries({
              queryKey: ["commerce-video", account, "bailian-voices"],
            });
            setGrantTarget(null);
          }}
        />
      )}
    </>
  );

  if (isStage) return content;
  return (
    <div className="wf-section-card" aria-label="数字人音频库">
      {content}
    </div>
  );
}

function VoiceGrantModal({
  voice,
  employees,
  onClose,
  onSaved,
}: {
  voice: BailianCommerceVoice;
  employees: readonly Employee[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const { message } = App.useApp();
  const [employeeIds, setEmployeeIds] = useState<string[]>(
    voice.employeeIds || [],
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const handleSave = async () => {
    setSaving(true);
    setError("");
    try {
      await studioApi(
        `/commerce-video/voices/${encodeURIComponent(voice.id)}/grants`,
        "PATCH",
        { employeeIds },
      );
      message.success(`已更新音色「${voice.name}」的 AI 员工引用权限`);
      onSaved();
    } catch (err) {
      setError((err as Error).message || "保存音色授权失败");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open
      width={500}
      title={`授权音色 · ${voice.name}`}
      onCancel={onClose}
      onOk={() => void handleSave()}
      okText="保存授权"
      confirmLoading={saving}
      cancelButtonProps={{ disabled: saving }}
      mask={{ closable: !saving }}
    >
      <div className="wf-char-modal-body">
        <div className="wf-grant-box">
          <div className="wf-grant-box-head">
            <span className="wf-char-modal-subtitle" style={{ marginBottom: 0 }}>
              <TeamOutlined /> 可引用此音色的 AI 员工
            </span>
            {employees.length > 0 && (
              <Space size={4}>
                <Button
                  size="small"
                  type="link"
                  style={{ padding: "0 4px", height: "auto", fontSize: 11 }}
                  disabled={saving}
                  onClick={() => {
                    const mediaIds = employees
                      .filter((emp) =>
                        ["video", "writing", "review"].includes(emp.kind),
                      )
                      .map((emp) => emp.id);
                    setEmployeeIds(
                      mediaIds.length ? mediaIds : employees.map((emp) => emp.id),
                    );
                  }}
                >
                  视频/口播常用
                </Button>
                <Button
                  size="small"
                  type="link"
                  style={{ padding: "0 4px", height: "auto", fontSize: 11 }}
                  disabled={saving}
                  onClick={() =>
                    setEmployeeIds(
                      employeeIds.length === employees.length
                        ? []
                        : employees.map((emp) => emp.id),
                    )
                  }
                >
                  {employeeIds.length === employees.length ? "清空" : "全选"}
                </Button>
              </Space>
            )}
          </div>
          <Select
            mode="multiple"
            allowClear
            style={{ width: "100%" }}
            aria-label="可引用此音色的 AI 员工"
            placeholder="选择可引用此克隆音色的 AI 员工"
            value={employeeIds}
            disabled={saving}
            optionFilterProp="label"
            options={employees.map((emp) => ({
              value: emp.id,
              label: `${emp.name} · ${employeeKindLabels[emp.kind] || emp.kind}`,
            }))}
            onChange={(vals) => setEmployeeIds(vals)}
          />
          <div className="wf-grant-hint">
            授权后，对应 AI 员工在规划口播、制作数字人视频或音频配音时会自动选用此专属音色。
          </div>
        </div>
        {error && <Alert type="error" showIcon title={error} />}
      </div>
    </Modal>
  );
}

/**
 * 工作台独立一级舞台「创作资产库」：
 * 与「AI 员工」「知识库」并列呈现于顶栏导航；左侧通过统一合并侧栏切换
 * 形象库 / 音频库 / 服饰库 / 道具库 / 场景库，右侧展示宽屏资产管理与 AI 员工授权。
 */
export function WorkspaceCreativeAssetsStage({
  section,
  onSectionChange,
  onClose,
  collapseTools,
}: {
  section: CreativeHubSection;
  onSectionChange: (next: CreativeHubSection) => void;
  onClose?: () => void;
  collapseTools?: ReactNode;
}) {
  const [search, setSearch] = useState("");
  const [grantFilter, setGrantFilter] = useState<
    "all" | "granted" | "ungranted"
  >("all");
  const [createSignals, setCreateSignals] = useState<
    Record<CreativeHubSection, number>
  >({
    characters: 0,
    voices: 0,
    garments: 0,
    props: 0,
    scenes: 0,
  });

  const {
    account,
    ready,
    characters,
    voices,
    garments,
    props,
    scenes,
    isFetching,
    refetchAll,
  } = useWorkspaceCreativeAssets(true);

  const counts: Record<CreativeHubSection, number> = {
    characters: characters.length,
    voices: voices.length,
    garments: garments.length,
    props: props.length,
    scenes: scenes.length,
  };
  const totalCount =
    counts.characters +
    counts.voices +
    counts.garments +
    counts.props +
    counts.scenes;
  const activeMeta =
    creativeHubSections.find((item) => item.key === section) ||
    creativeHubSections[0];

  const triggerCreate = () => {
    setCreateSignals((prev) => ({ ...prev, [section]: prev[section] + 1 }));
  };

  return (
    <section
      className="employee-panel employee-stage-split"
      aria-label="创作资产库"
    >
      <WorkspaceDualSidebar
        activeRail="assets"
        title="创作资产库"
        ariaLabel="创作资产库导航"
        closeLabel="返回待命屏"
        onClose={onClose}
        headerActions={
          <Button
            type="text"
            size="small"
            icon={<PlusOutlined />}
            aria-label={activeMeta.createLabel}
            title={activeMeta.createLabel}
            disabled={!ready}
            onClick={triggerCreate}
          />
        }
      >
        <div className="workspace-sublist-section">
          <div className="workspace-sublist-group-label">
            <span>素材与资产分类</span>
            {totalCount > 0 && <span>{totalCount}</span>}
          </div>
          {creativeHubSections.map((item) => {
            const count = counts[item.key];
            return (
              <button
                key={item.key}
                type="button"
                className={`workspace-sublist-row${section === item.key ? " is-active" : ""}`}
                onClick={() => onSectionChange(item.key)}
              >
                <span className="workspace-sublist-icon" data-tone={item.tone}>
                  {item.icon}
                </span>
                <span className="workspace-sublist-row-text">
                  {item.shortLabel}
                </span>
                {count > 0 && (
                  <span className="workspace-sublist-row-meta">{count}</span>
                )}
              </button>
            );
          })}
        </div>
      </WorkspaceDualSidebar>
      <div className="employee-stage-main">
        <div className="employee-panel-surface is-wide-surface is-knowledge-surface">
          <div className="employee-knowledge-stage">
            <section
              className="knowledge-library is-embedded-stage"
              aria-label="创作资产库工作台"
            >
              <header className="knowledge-toolbar">
                <div className="knowledge-toolbar-lead">
                  <Segmented
                    size="small"
                    aria-label="切换创作资产库"
                    value={section}
                    options={creativeHubSections.map((item) => ({
                      value: item.key,
                      label: item.shortLabel,
                      icon: item.icon,
                    }))}
                    onChange={(val) =>
                      onSectionChange(val as CreativeHubSection)
                    }
                  />
                  <Input
                    className="knowledge-search-input"
                    size="small"
                    aria-label="搜索资产名称、描述或标签"
                    maxLength={120}
                    allowClear
                    prefix={<SearchOutlined />}
                    placeholder="搜索名称、描述或标签"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                  />
                </div>
                <div className="knowledge-actions">
                  <Button
                    size="small"
                    type="text"
                    icon={<ReloadOutlined />}
                    aria-label="刷新创作资产库"
                    title="刷新创作资产库"
                    loading={isFetching}
                    onClick={() => void refetchAll()}
                  />
                  <Button
                    size="small"
                    type="primary"
                    icon={<PlusOutlined />}
                    disabled={!ready}
                    onClick={triggerCreate}
                  >
                    {activeMeta.createLabel}
                  </Button>
                  {collapseTools}
                </div>
              </header>
              <div className="knowledge-stage-scroll workspace-creative-hub-stage">
                {!ready ? (
                  <Alert
                    type="info"
                    showIcon
                    title="当前账号尚未开启 AIGC 创作与商品资料权限，请联系管理员开通后使用形象、音频、服饰、道具与场景库。"
                  />
                ) : (
                  <>
                    <div
                      className="knowledge-filter-bar"
                      aria-label="按资产类型与授权状态筛选"
                    >
                      <div className="knowledge-category-pills" role="tablist">
                        {creativeHubSections.map((item) => (
                          <button
                            key={item.key}
                            type="button"
                            role="tab"
                            aria-selected={section === item.key}
                            className={`knowledge-category-pill${section === item.key ? " is-active" : ""}`}
                            data-tone={item.tone}
                            onClick={() => onSectionChange(item.key)}
                          >
                            <span className="knowledge-tone-dot" aria-hidden />
                            <span>{item.shortLabel}</span>
                            <span className="knowledge-pill-count">
                              {counts[item.key]}
                            </span>
                          </button>
                        ))}
                      </div>
                      <div className="knowledge-tag-pills">
                        {(
                          [
                            { key: "all", label: "#全部状态" },
                            { key: "granted", label: "#已授权AI员工" },
                            { key: "ungranted", label: "#暂未授权" },
                          ] as const
                        ).map((opt) => (
                          <button
                            key={opt.key}
                            type="button"
                            className={`knowledge-tag-pill${grantFilter === opt.key ? " is-active" : ""}`}
                            onClick={() => setGrantFilter(opt.key)}
                          >
                            {opt.label}
                          </button>
                        ))}
                      </div>
                    </div>

                    {section === "characters" && (
                      <CharacterLibraryPanel
                        account={account}
                        enabled={ready}
                        boundIds={[]}
                        variant="stage"
                        createSignal={createSignals.characters}
                        searchQuery={search}
                        grantFilter={grantFilter}
                      />
                    )}
                    {section === "voices" && (
                      <VoiceLibraryVaultPanel
                        account={account}
                        enabled={ready}
                        variant="stage"
                        createSignal={createSignals.voices}
                        searchQuery={search}
                        grantFilter={grantFilter}
                      />
                    )}
                    {section === "garments" && (
                      <CreativeAssetVaultPanel
                        account={account}
                        enabled={ready}
                        kind="garment"
                        variant="stage"
                        createSignal={createSignals.garments}
                        searchQuery={search}
                        grantFilter={grantFilter}
                      />
                    )}
                    {section === "props" && (
                      <CreativeAssetVaultPanel
                        account={account}
                        enabled={ready}
                        kind="prop"
                        variant="stage"
                        createSignal={createSignals.props}
                        searchQuery={search}
                        grantFilter={grantFilter}
                      />
                    )}
                    {section === "scenes" && (
                      <CreativeAssetVaultPanel
                        account={account}
                        enabled={ready}
                        kind="scene"
                        variant="stage"
                        createSignal={createSignals.scenes}
                        searchQuery={search}
                        grantFilter={grantFilter}
                      />
                    )}
                  </>
                )}
              </div>
            </section>
          </div>
        </div>
      </div>
    </section>
  );
}
