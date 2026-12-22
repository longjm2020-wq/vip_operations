import { useAssistantHub } from "../../assistant-hub-context";
import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import {
  Alert,
  App,
  Button,
  Checkbox,
  Dropdown,
  Input,
  InputNumber,
  Modal,
  Segmented,
  Select,
  Space,
  Spin,
  Switch,
  Tag,
  Tooltip,
  type MenuProps,
} from "antd";
import {
  AudioMutedOutlined,
  ArrowLeftOutlined,
  ArrowRightOutlined,
  AudioOutlined,
  ControlOutlined,
  DeleteOutlined,
  DownOutlined,
  DownloadOutlined,
  ExpandOutlined,
  FileTextOutlined,
  FolderOpenOutlined,
  LinkOutlined,
  LoadingOutlined,
  MenuOutlined,
  PauseCircleOutlined,
  PictureOutlined,
  PlayCircleOutlined,
  PlusOutlined,
  ReloadOutlined,
  RobotOutlined,
  SaveOutlined,
  ScissorOutlined,
  SoundOutlined,
  StepBackwardOutlined,
  StepForwardOutlined,
  TeamOutlined,
  ThunderboltOutlined,
  UploadOutlined,
  VideoCameraOutlined,
  ZoomInOutlined,
  ZoomOutOutlined,
} from "@ant-design/icons";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useSearchParams } from "react-router-dom";
import {
  applySourceVideoMetaToAssetsConfig,
  normalizeWorkflowDurationSec,
  splitShotCaptionIntoCues,
  type AiEditWorkflowInput,
  type SmartCreateMode,
  type WorkflowCharacterAngle,
  type WorkflowEffect,
  type WorkflowFilter,
  type WorkflowMotion,
  type WorkflowPolishColorGrade,
  type WorkflowPolishConfig,
  type WorkflowPolishPreset,
  type WorkflowRunMode,
  type WorkflowShot,
  type WorkflowShotPostEdit,
  type WorkflowSubtitleCue,
  type WorkflowSubtitleStyle,
  type WorkflowTransition,
} from "../../../../../packages/contracts/src/commerce-talk-workflow";
import {
  putDirectFileWithProgress,
  studioApi,
  uploadFormWithProgress,
} from "../api";
import { AudioLibraryModal } from "./audio-library-modal";
import { AigcKnowledgeBar, AigcKnowledgeHitTags } from "../knowledge-bridge";
import type { AigcKnowledgeHitSummary } from "../../../../../packages/contracts/src/aigc-knowledge";
import { CastConfigPanel, type CastSubTab } from "./cast-config-panel";
import { CozyClayPrevisPanel } from "./cozyclay-panel";
import {
  SmartImportPanel,
  type SmartAttachment,
  type SmartChatMessage,
  type SmartIntentPreview,
  type SmartUploadProgress,
} from "./smart-import-panel";
import {
  characterAngleLabels,
  defaultShotPostEdit,
  effectLabels,
  filterLabels,
  isWorkflowActive,
  motionLabels,
  previewCssFilterMap,
  shotTypeLabels,
  stageLabels,
  subtitleStyleLabels,
  transitionLabels,
  type WorkflowCatalog,
  type WorkflowShotView,
  type WorkflowView,
} from "./types";
import "./talk-workflow.css";

const basePath = "/commerce-video/workflows";
const productsPath = "/commerce-video/products";

type ProductItem = {
  id: string;
  styleNo: string;
  name: string;
  images: Array<{ id: string; url: string; color?: string }>;
};

type LibraryTab =
  | "import"
  | "deconstruct"
  | "cast"
  | "shots"
  | "ai_edit"
  | "previs";
type InspectorTab = "draft" | "shot";
type PreviewSource = "auto" | "final" | "shot_clip" | "greybox" | "storyboard" | "reference";

/** 将默认模型原始 ID 映射为可读名称，无匹配时剥离 relay UUID / provider 前缀。 */
function formatDefaultModelName(
  modelId: string | undefined,
  items?: Array<{ id: string; label?: string }>,
): string {
  if (!modelId) return "系统默认";
  const matched = items?.find((item) => item.id === modelId);
  if (matched?.label) return matched.label;
  const parts = modelId.split("|");
  return parts.length > 1 ? parts.slice(1).join(" · ") : modelId;
}

const LAYOUT_STORAGE_KEY = "xuti.wf.layout.v1";
const DEFAULT_LEFT_WIDTH = 400;
const DEFAULT_RIGHT_WIDTH = 330;
const DEFAULT_TIMELINE_HEIGHT = 216;

function clampNumber(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, Math.round(val)));
}

/** 通过浏览器原生 <video> 快速读取本地参考视频的物理宽高与时长 */
async function probeLocalVideoFile(file: File): Promise<{
  width?: number;
  height?: number;
  durationSec?: number;
}> {
  if (typeof document === "undefined" || typeof URL.createObjectURL !== "function") {
    return {};
  }
  let objectUrl = "";
  try {
    objectUrl = URL.createObjectURL(file);
  } catch {
    return {};
  }
  return await new Promise((resolve) => {
    const video = document.createElement("video");
    video.preload = "metadata";
    video.muted = true;
    let settled = false;
    const finish = (result: { width?: number; height?: number; durationSec?: number }) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      video.removeAttribute("src");
      try {
        video.load();
      } catch {
        // 忽略清理阶段异常
      }
      URL.revokeObjectURL(objectUrl);
      resolve(result);
    };
    const timer = window.setTimeout(() => finish({}), 3000);
    video.onloadedmetadata = () => {
      const width =
        Number.isFinite(video.videoWidth) && video.videoWidth > 0
          ? Math.round(video.videoWidth)
          : undefined;
      const height =
        Number.isFinite(video.videoHeight) && video.videoHeight > 0
          ? Math.round(video.videoHeight)
          : undefined;
      const durationSec =
        Number.isFinite(video.duration) && video.duration > 0 && video.duration <= 3600
          ? Number(video.duration.toFixed(2))
          : undefined;
      finish({ width, height, durationSec });
    };
    video.onerror = () => finish({});
    video.src = objectUrl;
  });
}

function loadSavedLayout(): {
  leftWidth: number;
  rightWidth: number;
  timelineHeight: number;
} {
  try {
    const raw = window.localStorage.getItem(LAYOUT_STORAGE_KEY);
    if (!raw) {
      return {
        leftWidth: DEFAULT_LEFT_WIDTH,
        rightWidth: DEFAULT_RIGHT_WIDTH,
        timelineHeight: DEFAULT_TIMELINE_HEIGHT,
      };
    }
    const parsed = JSON.parse(raw) as Partial<{
      leftWidth: number;
      rightWidth: number;
      timelineHeight: number;
    }>;
    return {
      leftWidth: clampNumber(
        Number(parsed.leftWidth) || DEFAULT_LEFT_WIDTH,
        280,
        680,
      ),
      rightWidth: clampNumber(
        Number(parsed.rightWidth) || DEFAULT_RIGHT_WIDTH,
        260,
        560,
      ),
      timelineHeight: clampNumber(
        Number(parsed.timelineHeight) || DEFAULT_TIMELINE_HEIGHT,
        140,
        460,
      ),
    };
  } catch {
    return {
      leftWidth: DEFAULT_LEFT_WIDTH,
      rightWidth: DEFAULT_RIGHT_WIDTH,
      timelineHeight: DEFAULT_TIMELINE_HEIGHT,
    };
  }
}

/** 将秒数格式化为时间码（MM:SS） */
function formatTimecode(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

export function CommerceTalkWorkflow({
  account,
  canUseCommerce = true,
}: {
  account: string;
  canUseCommerce?: boolean;
}) {
  const { message, modal } = App.useApp();
  const client = useQueryClient();
  const [params, setParams] = useSearchParams();
  const workflowId = params.get("workflow") || undefined;
  const paramTabRaw = params.get("tab");
  const validLibraryTabs: readonly LibraryTab[] = [
    "import",
    "deconstruct",
    "cast",
    "shots",
    "ai_edit",
    "previs",
  ];
  const paramTab: LibraryTab | null =
    paramTabRaw && (validLibraryTabs as readonly string[]).includes(paramTabRaw)
      ? (paramTabRaw as LibraryTab)
      : null;
  const syncedTabForWorkflowRef = useRef<string | null>(null);

  const [creating, setCreating] = useState(false);
  const [analyzingIntent, setAnalyzingIntent] = useState(false);
  const [uploadProgress, setUploadProgress] =
    useState<SmartUploadProgress | null>(null);
  const [localRefPreview, setLocalRefPreview] = useState<{
    workflowId: string;
    url: string;
  } | null>(null);
  const [smartMessages, setSmartMessages] = useState<SmartChatMessage[]>([]);
  const [intentPreview, setIntentPreview] = useState<SmartIntentPreview | null>(
    null,
  );
  const { directorModel } = useAssistantHub();
  const [saving, setSaving] = useState(false);
  const [advancing, setAdvancing] = useState(false);
  const [aiEditing, setAiEditing] = useState(false);
  const [aiEditPrompt, setAiEditPrompt] = useState("");
  const [aiEditPreset, setAiEditPreset] =
    useState<AiEditWorkflowInput["preset"]>("douyin_viral");
  const [aiEditKbHits, setAiEditKbHits] = useState<AigcKnowledgeHitSummary[]>([]);
  const [importKnowledge, setImportKnowledge] = useState<{
    knowledgeEnabled: boolean;
    knowledgeNoteIds: string[];
  }>({ knowledgeEnabled: true, knowledgeNoteIds: [] });
  const [polishing, setPolishing] = useState(false);
  const [polishDraft, setPolishDraft] = useState<WorkflowPolishConfig>({
    enabled: true,
    preset: "commercial_luxury",
    trimSilence: true,
    audioMastering: true,
    visualPolish: true,
    colorGrade: "cinema_oriental",
    smoothFps: 30,
    preferLocalGpu: false,
  });
  const [productSearch, setProductSearch] = useState("");

  // 工作台 UI 状态
  const [libTab, setLibTab] = useState<LibraryTab>("import");
  const [castSubTab, setCastSubTab] = useState<CastSubTab>("overview");
  const [modelModalOpen, setModelModalOpen] = useState(false);
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>("draft");
  const [previewSource, setPreviewSource] = useState<PreviewSource>("auto");
  const [selectedShotId, setSelectedShotId] = useState<string | null>(null);
  const [pxPerSec, setPxPerSec] = useState<number>(40);
  const [isPlaying, setIsPlaying] = useState(false);
  const [playerTimeSec, setPlayerTimeSec] = useState(0);
  const [audioModalShotId, setAudioModalShotId] = useState<string | null>(null);
  const [detachingShotId, setDetachingShotId] = useState<string | null>(null);
  const [shotsViewMode, setShotsViewMode] = useState<"grid" | "script">("grid");
  const [studioViewMode, setStudioViewMode] = useState<"simple" | "pro">(() => {
    try {
      return window.localStorage.getItem("xuti.talkWorkflow.viewMode") === "pro"
        ? "pro"
        : "simple";
    } catch {
      return "simple";
    }
  });
  const updateStudioViewMode = (mode: "simple" | "pro") => {
    setStudioViewMode(mode);
    try {
      window.localStorage.setItem("xuti.talkWorkflow.viewMode", mode);
    } catch {
      /* 忽略隐私模式下 localStorage 写入失败 */
    }
  };
  const [scriptSheetOpen, setScriptSheetOpen] = useState(false);
  const [scriptSheetShotId, setScriptSheetShotId] = useState<string | null>(null);
  const [subtitleDragPos, setSubtitleDragPos] = useState<{
    x: number;
    y: number;
    snappedX: boolean;
  } | null>(null);
  const [mediaRect, setMediaRect] = useState<{
    left: number;
    top: number;
    width: number;
    height: number;
  } | null>(null);

  // 可拖动面板尺寸（左面板宽 / 右检查器宽 / 底部时间轴高）
  const [layout, setLayout] = useState(loadSavedLayout);
  const [resizingAxis, setResizingAxis] = useState<"left" | "right" | "timeline" | null>(
    null,
  );
  const studioRef = useRef<HTMLDivElement | null>(null);
  const upperRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    try {
      window.localStorage.setItem(LAYOUT_STORAGE_KEY, JSON.stringify(layout));
    } catch {
      // 忽略无痕模式或存储配额异常
    }
  }, [layout]);

  useEffect(() => {
    return () => {
      if (localRefPreview?.url) URL.revokeObjectURL(localRefPreview.url);
    };
  }, [localRefPreview]);

  /** 启动面板边界拖动（支持左右宽与上下高实时调整） */
  const startResize = (
    axis: "left" | "right" | "timeline",
    event: React.PointerEvent<HTMLDivElement>,
  ) => {
    event.preventDefault();
    const startX = event.clientX;
    const startY = event.clientY;
    const startLayout = layout;
    const upperRect = upperRef.current?.getBoundingClientRect();
    const studioRect = studioRef.current?.getBoundingClientRect();
    const minCenterWidth = 320;
    const minUpperHeight = 240;

    setResizingAxis(axis);

    const onMove = (e: PointerEvent) => {
      if (axis === "left") {
        const deltaX = e.clientX - startX;
        const maxLeft = upperRect
          ? Math.max(300, upperRect.width - startLayout.rightWidth - minCenterWidth - 16)
          : 680;
        const nextLeft = clampNumber(
          startLayout.leftWidth + deltaX,
          280,
          Math.min(680, maxLeft),
        );
        setLayout((prev) => ({ ...prev, leftWidth: nextLeft }));
      } else if (axis === "right") {
        const deltaX = e.clientX - startX;
        const maxRight = upperRect
          ? Math.max(260, upperRect.width - startLayout.leftWidth - minCenterWidth - 16)
          : 560;
        const nextRight = clampNumber(
          startLayout.rightWidth - deltaX,
          260,
          Math.min(560, maxRight),
        );
        setLayout((prev) => ({ ...prev, rightWidth: nextRight }));
      } else {
        const deltaY = e.clientY - startY;
        const maxTimeline = studioRect
          ? Math.max(180, studioRect.height - minUpperHeight - 72)
          : 460;
        const nextTimeline = clampNumber(
          startLayout.timelineHeight - deltaY,
          140,
          Math.min(460, maxTimeline),
        );
        setLayout((prev) => ({ ...prev, timelineHeight: nextTimeline }));
      }
    };

    const onUp = () => {
      setResizingAxis(null);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  };

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);
  const playerFrameRef = useRef<HTMLDivElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const audioPreviewRef = useRef<HTMLAudioElement | null>(null);
  const shotAudioRef = useRef<HTMLAudioElement | null>(null);

  // 本地可编辑草稿状态（支持人工介入修改）
  const [draft, setDraft] = useState<WorkflowView | null>(null);
  const [dirty, setDirty] = useState(false);

  const catalogQuery = useQuery<WorkflowCatalog>({
    queryKey: ["commerce-workflow", account, "catalog"],
    enabled: canUseCommerce,
    queryFn: ({ signal }) =>
      studioApi(`${basePath}/catalog`, "GET", undefined, { signal }),
  });

  const listQuery = useQuery<{ workflows: WorkflowView[] }>({
    queryKey: ["commerce-workflow", account, "list"],
    enabled: canUseCommerce,
    queryFn: ({ signal }) =>
      studioApi(basePath, "GET", undefined, { signal }),
  });

  const detailQuery = useQuery<WorkflowView>({
    queryKey: ["commerce-workflow", account, "detail", workflowId],
    queryFn: ({ signal }) =>
      studioApi(
        `${basePath}/${encodeURIComponent(workflowId!)}`,
        "GET",
        undefined,
        { signal },
      ),
    enabled: canUseCommerce && Boolean(workflowId),
    refetchInterval: (q) =>
      isWorkflowActive(q.state.data?.stage) ||
      q.state.data?.cozyclayState?.depthJob?.status === "running"
        ? 3500
        : false,
  });

  const productsQuery = useQuery<{ products: ProductItem[] }>({
    queryKey: ["commerce-workflow", account, "products", productSearch],
    queryFn: ({ signal }) =>
      studioApi(
        `${productsPath}?${new URLSearchParams({ q: productSearch })}`,
        "GET",
        undefined,
        { signal },
      ),
    enabled: productSearch.trim().length > 0,
  });

  // 同步远端最新数据到本地草稿（未脏时覆盖）
  useEffect(() => {
    if (detailQuery.data && !dirty) {
      setDraft(detailQuery.data);
    }
  }, [detailQuery.data, dirty]);

  // 首次打开带分镜或指定 tab 参数的工作流时，自动切换至对应面板并选中首镜
  useEffect(() => {
    if (!workflowId) {
      syncedTabForWorkflowRef.current = null;
      return;
    }
    const loaded = detailQuery.data;
    if (!loaded || syncedTabForWorkflowRef.current === loaded.id) return;
    syncedTabForWorkflowRef.current = loaded.id;
    if (paramTab) {
      setLibTab(paramTab);
    } else if (loaded.shots.length > 0) {
      setLibTab("shots");
    }
    if (loaded.shots.length > 0 && !selectedShotId) {
      setSelectedShotId(loaded.shots[0].id);
      setInspectorTab("shot");
    }
  }, [detailQuery.data, paramTab, selectedShotId, workflowId]);

  // 当分镜列表变化时，确保选中分镜 ID 仍然有效
  useEffect(() => {
    if (!draft?.shots.length) {
      setSelectedShotId(null);
      return;
    }
    if (selectedShotId && !draft.shots.some((s) => s.id === selectedShotId)) {
      setSelectedShotId(draft.shots[0].id);
    }
  }, [draft?.shots, selectedShotId]);

  // 监听来自 Chrome/Edge 浏览器插件的一键拆解复刻消息
  useEffect(() => {
    const handler = async (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return;
      const msg = event.data as
        | {
            type?: string;
            payload?: {
              sourcePlatform?: "douyin" | "xhs" | "url";
              sourceUrl?: string;
              title?: string;
              author?: string;
              coverUrl?: string;
              fallbackVideoUrl?: string;
              description?: string;
              runMode?: WorkflowRunMode;
            };
          }
        | undefined;
      if (msg?.type !== "XUTI_EXT_IMPORT_WORKFLOW" || !msg.payload?.sourceUrl)
        return;
      try {
        const created: WorkflowView = await studioApi(basePath, "POST", {
          title: msg.payload.title?.slice(0, 80) || "爆款一键复刻口播",
          runMode: msg.payload.runMode || "assisted",
          sourcePlatform: msg.payload.sourcePlatform || "url",
          sourceUrl: msg.payload.sourceUrl,
          sourceMeta: {
            title: msg.payload.title,
            author: msg.payload.author,
            coverUrl: msg.payload.coverUrl,
            fallbackVideoUrl: msg.payload.fallbackVideoUrl,
            description: msg.payload.description,
            fromExtension: true,
          },
          modelConfig: catalogQuery.data?.defaults,
          autoStart: true,
        });
        setDraft(created);
        setDirty(false);
        setLibTab("deconstruct");
        setParams((prev) => {
          const next = new URLSearchParams(prev);
          next.set("mode", "workflow");
          next.set("workflow", created.id);
          next.delete("extImport");
          return next;
        });
        void client.invalidateQueries({
          queryKey: ["commerce-workflow", account, "list"],
        });
        message.success("已接收插件推送的爆款视频，正在自动导入并逆向拆解");
      } catch (err) {
        message.error((err as Error).message || "接收浏览器插件任务失败");
      }
    };
    window.addEventListener("message", handler);
    if (params.get("extImport") === "1") {
      window.postMessage({ type: "XUTI_EXT_READY" }, window.location.origin);
    }
    return () => window.removeEventListener("message", handler);
  }, [account, catalogQuery.data, client, message, params, setParams]);

  const catalog = catalogQuery.data;
  const active = isWorkflowActive(draft?.stage);

  const openWorkflow = (wf: WorkflowView) => {
    setDirty(false);
    setDraft(wf);
    setSelectedShotId(wf.shots[0]?.id ?? null);
    setInspectorTab(wf.shots.length ? "shot" : "draft");
    setPreviewSource("auto");
    client.setQueryData(
      ["commerce-workflow", account, "detail", wf.id],
      wf,
    );
    setParams((prev) => {
      const next = new URLSearchParams(prev);
      next.set("mode", "workflow");
      next.set("workflow", wf.id);
      return next;
    });
  };

  const createBlankWorkflow = async () => {
    setCreating(true);
    try {
      const created: WorkflowView = await studioApi(basePath, "POST", {
        runMode: "assisted",
        sourcePlatform: "manual",
        modelConfig: catalog?.defaults,
        autoStart: false,
      });
      openWorkflow(created);
      setLibTab("cast");
      setCastSubTab("overview");
      void client.invalidateQueries({
        queryKey: ["commerce-workflow", account, "list"],
      });
      message.success("已创建空白智能成片工作流");
    } catch (err) {
      message.error((err as Error).message || "创建工作流失败");
    } finally {
      setCreating(false);
    }
  };

  /**
   * 统一文件上传：
   * 1. 优先请求预签名直传 S3（跳过 API 双跳中转）；
   * 2. 若对象存储不可用或浏览器因 CORS 直传失败，自动无感降级到带进度条的流式上传。
   */
  const uploadWorkflowFile = async (
    targetWorkflowId: string,
    payload: {
      slot:
        | "referenceVideo"
        | "character"
        | "prop"
        | "scene"
        | "garment"
        | "storyboard"
        | "shotRefVideo"
        | "shotRefAudio";
      file: File;
      name?: string;
      shotId?: string;
    },
  ): Promise<{ workflow?: WorkflowView } | undefined> => {
    const label = payload.name || payload.file.name.replace(/\.[^.]+$/, "");
    const mime = payload.file.type || "application/octet-stream";

    let videoMeta: { width?: number; height?: number; durationSec?: number } = {};
    if (payload.slot === "referenceVideo") {
      try {
        const blobUrl = URL.createObjectURL(payload.file);
        setLocalRefPreview({ workflowId: targetWorkflowId, url: blobUrl });
      } catch {
        // 忽略旧环境不支持 createObjectURL
      }
      videoMeta = await probeLocalVideoFile(payload.file);
    }

    try {
      let presigned:
        | { direct: boolean; assetId?: string; uploadUrl?: string; contentType?: string }
        | undefined;
      try {
        presigned = await studioApi(
          `${basePath}/${encodeURIComponent(targetWorkflowId)}/assets/presign`,
          "POST",
          {
            slot: payload.slot,
            filename: payload.file.name,
            mime,
            size: payload.file.size,
          },
        );
      } catch {
        presigned = undefined;
      }

      if (presigned?.direct && presigned.uploadUrl && presigned.assetId) {
        try {
          setUploadProgress({
            label: payload.file.name,
            percent: 0,
            loaded: 0,
            total: payload.file.size,
            mode: "direct",
          });
          await putDirectFileWithProgress(
            presigned.uploadUrl,
            payload.file,
            presigned.contentType || mime,
            {
              onProgress: (info) =>
                setUploadProgress({
                  label: payload.file.name,
                  percent: info.percent,
                  loaded: info.loaded,
                  total: info.total,
                  mode: "direct",
                }),
            },
          );
          return await studioApi(
            `${basePath}/${encodeURIComponent(targetWorkflowId)}/assets/complete`,
            "POST",
            {
              assetId: presigned.assetId,
              slot: payload.slot,
              filename: payload.file.name,
              mime,
              size: payload.file.size,
              name: label,
              ...(payload.shotId ? { shotId: payload.shotId } : {}),
              ...(videoMeta.width ? { videoWidth: videoMeta.width } : {}),
              ...(videoMeta.height ? { videoHeight: videoMeta.height } : {}),
              ...(videoMeta.durationSec
                ? { videoDurationSec: videoMeta.durationSec }
                : {}),
            },
          );
        } catch (err) {
          if (!(err as { directFailed?: boolean })?.directFailed) {
            throw err;
          }
          // CORS 或直连受限时自动降级为服务端流式上传
        }
      }

      const form = new FormData();
      form.set("slot", payload.slot);
      form.set("name", label);
      if (payload.shotId) form.set("shotId", payload.shotId);
      if (videoMeta.width) form.set("videoWidth", String(videoMeta.width));
      if (videoMeta.height) form.set("videoHeight", String(videoMeta.height));
      if (videoMeta.durationSec) form.set("videoDurationSec", String(videoMeta.durationSec));
      form.set("file", payload.file);
      setUploadProgress({
        label: payload.file.name,
        percent: 0,
        loaded: 0,
        total: payload.file.size,
        mode: "proxy",
      });
      return await uploadFormWithProgress(
        `${basePath}/${encodeURIComponent(targetWorkflowId)}/assets`,
        form,
        {
          onProgress: (info) =>
            setUploadProgress({
              label: payload.file.name,
              percent: info.percent,
              loaded: info.loaded,
              total: info.total,
              mode: "proxy",
            }),
        },
      );
    } finally {
      setUploadProgress(null);
    }
  };

  /** AI 对话识别/完善创作意图；若发送本地参考视频则直接建项/复用工作流、上传视频并触发逆向拆解 */
  const analyzeSmartImport = async (payload: {
    mode: SmartCreateMode;
    prompt: string;
    attachments: SmartAttachment[];
  }): Promise<boolean> => {
    const videoAtt = payload.attachments.find((a) => a.kind === "video");
    if (videoAtt) {
      setAnalyzingIntent(true);
      try {
        let targetWf: WorkflowView;
        if (draft) {
          if (payload.prompt) {
            targetWf = await studioApi(
              `${basePath}/${encodeURIComponent(draft.id)}`,
              "PATCH",
              {
                assetsConfig: {
                  creativeBrief: payload.prompt,
                },
              },
            );
          } else {
            targetWf = draft;
          }
        } else {
          const fallbackTitle =
            payload.prompt.slice(0, 24) ||
            videoAtt.file.name.replace(/\.[^.]+$/, "").slice(0, 24) ||
            "参考视频复刻拆解";
          const localMeta = await probeLocalVideoFile(videoAtt.file);
          const initialAssetsConfig = applySourceVideoMetaToAssetsConfig(
            { creativeBrief: payload.prompt },
            localMeta,
          );
          targetWf = await studioApi(basePath, "POST", {
            title: fallbackTitle,
            runMode: "assisted",
            sourcePlatform: "upload",
            assetsConfig: initialAssetsConfig,
            modelConfig: catalog?.defaults,
            autoStart: false,
          });
        }

        // 先上传参考视频与附带图片，再立即推进至后台关键帧逆向拆解
        const uploadedVideo = await uploadWorkflowFile(targetWf.id, {
          slot: "referenceVideo",
          file: videoAtt.file,
        });
        if (uploadedVideo?.workflow) targetWf = uploadedVideo.workflow;

        for (const att of payload.attachments) {
          if (att.id === videoAtt.id || att.kind === "script") continue;
          try {
            const res = await uploadWorkflowFile(targetWf.id, {
              slot: "garment",
              file: att.file,
            });
            if (res?.workflow) targetWf = res.workflow;
          } catch {
            // 非核心图片附件失败不阻断参考视频拆解
          }
        }

        const deconstructingWf: WorkflowView = await studioApi(
          `${basePath}/${encodeURIComponent(targetWf.id)}/advance`,
          "POST",
          { action: "deconstruct" },
        );
        openWorkflow(deconstructingWf);
        setLibTab("deconstruct");
        setPreviewSource("reference");
        setSmartMessages([]);
        setIntentPreview(null);
        void client.invalidateQueries({
          queryKey: ["commerce-workflow", account, "list"],
        });
        message.success("已上传参考视频，正在进行多模态逆向拆解…");
        return true;
      } catch (err) {
        message.error((err as Error).message || "上传参考视频或启动拆解失败");
        return false;
      } finally {
        setAnalyzingIntent(false);
      }
    }

    const scriptAtt = payload.attachments.find((a) => a.kind === "script");
    const nextUserMsg =
      payload.prompt ||
      (scriptAtt ? `已上传剧本：${scriptAtt.file.name}` : "") ||
      (payload.attachments.length
        ? `已上传 ${payload.attachments.length} 个参考附件`
        : "");
    const nextHistory: SmartChatMessage[] = nextUserMsg
      ? [...smartMessages, { role: "user", content: nextUserMsg }]
      : smartMessages;
    setSmartMessages(nextHistory);
    setAnalyzingIntent(true);
    try {
      const res: { intent: SmartIntentPreview } = await studioApi(
        `${basePath}/smart-create`,
        "POST",
        {
          mode: payload.mode,
          prompt: payload.prompt,
          messages: nextHistory,
          scriptFileName: scriptAtt?.file.name,
          scriptContent: scriptAtt?.textContent,
          attachmentNames: payload.attachments.map((a) => a.file.name),
          orchestratorModel: directorModel.value,
          knowledgeEnabled: importKnowledge.knowledgeEnabled,
          knowledgeNoteIds: importKnowledge.knowledgeNoteIds,
          previewOnly: true,
        },
      );
      setIntentPreview(res.intent);
      setSmartMessages((prev) => [
        ...prev,
        { role: "assistant", content: res.intent.assistantReply },
      ]);
      return true;
    } catch (err) {
      message.error((err as Error).message || "AI 意图识别失败");
      return false;
    } finally {
      setAnalyzingIntent(false);
    }
  };

  /** 由 AI 识别创作意图并一键创建项目，同时自动归类上传附带的附件 */
  const smartCreateWorkflow = async (payload: {
    mode: SmartCreateMode;
    prompt: string;
    attachments: SmartAttachment[];
  }) => {
    const scriptAtt = payload.attachments.find((a) => a.kind === "script");
    const hasVideo = payload.attachments.some((a) => a.kind === "video");
    setCreating(true);
    try {
      const res: { workflow: WorkflowView; intent: SmartIntentPreview } =
        await studioApi(`${basePath}/smart-create`, "POST", {
          mode: payload.mode,
          prompt: payload.prompt,
          messages: smartMessages,
          scriptFileName: scriptAtt?.file.name,
          scriptContent: scriptAtt?.textContent,
          attachmentNames: payload.attachments.map((a) => a.file.name),
          orchestratorModel: directorModel.value,
          modelConfig: catalog?.defaults,
          knowledgeEnabled: importKnowledge.knowledgeEnabled,
          knowledgeNoteIds: importKnowledge.knowledgeNoteIds,
          previewOnly: false,
        });
      let latest = res.workflow;

      // 自动上传用户附带的视频/图片附件到新创建的工作流对应槽位
      let uploadedVideo = false;
      for (const att of payload.attachments) {
        if (att.kind === "script") continue;
        try {
          const uploaded = await uploadWorkflowFile(latest.id, {
            slot: att.kind === "video" ? "referenceVideo" : "garment",
            file: att.file,
          });
          if (uploaded?.workflow) latest = uploaded.workflow;
          if (att.kind === "video") uploadedVideo = true;
        } catch {
          // 单个附件失败不阻断已建成的项目
        }
      }

      if (hasVideo && uploadedVideo) {
        try {
          latest = await studioApi(
            `${basePath}/${encodeURIComponent(latest.id)}/advance`,
            "POST",
            { action: "deconstruct" },
          );
        } catch {
          // 拆解启动失败时仍打开已创建的项目并保留手动触发能力
        }
      }

      openWorkflow(latest);
      setSmartMessages([]);
      setIntentPreview(null);
      if (hasVideo || res.intent.detectedIntent === "viral_link") {
        setLibTab("deconstruct");
        if (hasVideo) setPreviewSource("reference");
      } else if (res.intent.detectedIntent === "script") {
        setLibTab("shots");
      } else {
        setLibTab("cast");
        setCastSubTab("overview");
      }
      void client.invalidateQueries({
        queryKey: ["commerce-workflow", account, "list"],
      });
      message.success(
        hasVideo && uploadedVideo
          ? "已创建项目并上传参考视频，正在进行多模态逆向拆解…"
          : res.intent.modelUsed === ""
            ? "未收到有效模型回复，已按规则创建项目，请核对方案"
            : res.intent.intentSummary || "已根据 AI 意图创建项目",
      );
    } catch (err) {
      message.error((err as Error).message || "AI 智能创建项目失败");
    } finally {
      setCreating(false);
    }
  };

  const saveDraft = async (override?: Partial<WorkflowView>) => {
    if (!draft) return;
    const target = override ? { ...draft, ...override } : draft;
    setSaving(true);
    try {
      const updated: WorkflowView = await studioApi(
        `${basePath}/${encodeURIComponent(target.id)}`,
        "PATCH",
        {
          title: target.title,
          runMode: target.runMode,
          deconstructData: target.deconstructData,
          assetsConfig: {
            presenterId: target.assetsConfig.presenterId,
            characterLibraryIds: target.assetsConfig.characterLibraryIds || [],
            productId: target.assetsConfig.productId,
            productStyleNo: target.assetsConfig.productStyleNo,
            productImageIds: target.assetsConfig.productImageIds,
            characters: target.assetsConfig.characters.map(
              ({ url: _u, ...rest }) => rest,
            ),
            props: target.assetsConfig.props.map(({ url: _u, ...rest }) => rest),
            scenes: target.assetsConfig.scenes.map(
              ({ url: _u, ...rest }) => rest,
            ),
            garments: (target.assetsConfig.garments || []).map(
              ({ url: _u, ...rest }) => rest,
            ),
            sceneKeywords: target.assetsConfig.sceneKeywords || [],
            propKeywords: target.assetsConfig.propKeywords || [],
            garmentKeywords: target.assetsConfig.garmentKeywords || [],
            sceneMode: target.assetsConfig.sceneMode,
            creativeBrief: target.assetsConfig.creativeBrief,
            aspectRatio: target.assetsConfig.aspectRatio,
            targetDurationSec: target.assetsConfig.targetDurationSec,
            ...(target.assetsConfig.renderQuality
              ? { renderQuality: target.assetsConfig.renderQuality }
              : {}),
            ...(target.assetsConfig.aspectRatioCustom !== undefined
              ? { aspectRatioCustom: target.assetsConfig.aspectRatioCustom }
              : {}),
            ...(target.assetsConfig.targetDurationCustom !== undefined
              ? { targetDurationCustom: target.assetsConfig.targetDurationCustom }
              : {}),
            ...(target.assetsConfig.sourceVideoMeta
              ? { sourceVideoMeta: target.assetsConfig.sourceVideoMeta }
              : {}),
            pauseBeforePrevis: target.assetsConfig.pauseBeforePrevis,
          },
          modelConfig: target.modelConfig,
          shots: target.shots.map(
            ({
              storyboardUrl: _a,
              greyboxUrl: _b,
              firstFrameUrl: _c,
              lastFrameUrl: _d,
              audioUrl: _e,
              clipUrl: _f,
              ...rest
            }) => rest,
          ),
          maxSpeechCny: target.maxSpeechCny ?? null,
        },
      );
      setDraft(updated);
      setDirty(false);
      client.setQueryData(
        ["commerce-workflow", account, "detail", updated.id],
        updated,
      );
      message.success("已保存当前修改");
      return updated;
    } catch (err) {
      message.error((err as Error).message || "保存失败");
      return undefined;
    } finally {
      setSaving(false);
    }
  };

  const advance = async (
    action:
      | "deconstruct"
      | "script"
      | "storyboard"
      | "skip_previs"
      | "produce"
      | "render"
      | "auto_finish",
    options?: { allowStaticPreview?: boolean },
  ) => {
    if (!draft) return;
    if (
      action === "render" &&
      !options?.allowStaticPreview &&
      draft.shots.length > 0 &&
      !draft.shots.some((s) => Boolean(s.clipAssetId))
    ) {
      modal.confirm({
        title: `当前 ${draft.shots.length} 个分镜尚未生成动态分镜视频`,
        content:
          "目前仅有静态分镜图，直接合成将生成静态幻灯片预览。建议先调用视频模型生成动态分镜视频。",
        okText: "去生成分镜视频",
        cancelText: "仍用静态分镜图合成预览",
        onOk: () => {
          void advance("produce");
        },
        onCancel: () => {
          void advance("render", { allowStaticPreview: true });
        },
      });
      return;
    }
    setAdvancing(true);
    try {
      if (dirty) {
        const saved = await saveDraft();
        if (!saved) return;
      }
      const updated: WorkflowView = await studioApi(
        `${basePath}/${encodeURIComponent(draft.id)}/advance`,
        "POST",
        { action },
      );
      setDraft(updated);
      setDirty(false);
      client.setQueryData(
        ["commerce-workflow", account, "detail", updated.id],
        updated,
      );
      void client.invalidateQueries({
        queryKey: ["commerce-workflow", account, "list"],
      });
    } catch (err) {
      message.error((err as Error).message || "推进工作流失败");
    } finally {
      setAdvancing(false);
    }
  };

  const uploadAsset = async (
    slot:
      | "referenceVideo"
      | "character"
      | "prop"
      | "scene"
      | "garment"
      | "storyboard"
      | "shotRefVideo"
      | "shotRefAudio",
    file: File,
    shotId?: string,
  ) => {
    if (!draft) return;
    try {
      const res = await uploadWorkflowFile(draft.id, { slot, file, shotId });
      if (res?.workflow) setDraft(res.workflow);
      setDirty(false);
      message.success("素材上传成功");
    } catch (err) {
      message.error((err as Error).message || "上传失败");
    }
  };

  const regenerateShot = async (
    shotId: string,
    target: "storyboard" | "clip",
    videoModelOverride?: string,
  ) => {
    if (!draft) return;
    try {
      if (dirty) await saveDraft();
      const updated: WorkflowView = await studioApi(
        `${basePath}/${encodeURIComponent(draft.id)}/shots/${encodeURIComponent(shotId)}/regenerate`,
        "POST",
        { target, ...(videoModelOverride ? { videoModelOverride } : {}) },
      );
      setDraft(updated);
      setDirty(false);
      message.success(
        target === "storyboard" ? "已重新提交分镜图生成" : "已重新提交该分镜生成",
      );
    } catch (err) {
      message.error((err as Error).message || "重新生成失败");
    }
  };

  const patchDraft = (updater: (cur: WorkflowView) => WorkflowView) => {
    setDraft((cur) => (cur ? updater(cur) : cur));
    setDirty(true);
  };

  const patchShot = (
    shotId: string,
    updater: (shot: WorkflowShotView) => WorkflowShotView,
  ) => {
    patchDraft((cur) => ({
      ...cur,
      shots: cur.shots.map((s) => (s.id === shotId ? updater(s) : s)),
    }));
  };

  const patchShotPostEdit = (
    shotId: string,
    patch: Partial<WorkflowShotPostEdit>,
  ) => {
    patchShot(shotId, (s) => ({
      ...s,
      postEdit: {
        ...defaultShotPostEdit,
        ...(s.postEdit || {}),
        ...patch,
      },
    }));
  };

  /** 获取分镜有效的按时间顺序排列的字幕分句（优先自定义，否则按标点与字数均匀切分） */
  const getShotSubtitleCues = (shot?: WorkflowShotView | null): WorkflowSubtitleCue[] => {
    if (!shot) return [];
    if (shot.subtitleCues?.length) return shot.subtitleCues;
    return splitShotCaptionIntoCues(
      shot.caption || "",
      Math.max(1, Number(shot.durationSec) || 5),
      shot.postEdit?.subtitleMaxChars ?? 12,
    );
  };

  /** 分离画面轨视频原声到配音轨并静音画面原声 */
  const detachShotAudio = async (shotId: string) => {
    if (!draft) return;
    setDetachingShotId(shotId);
    try {
      if (dirty) {
        const saved = await saveDraft();
        if (!saved) return;
      }
      const updated = (await studioApi(
        `${basePath}/${encodeURIComponent(draft.id)}/shots/${encodeURIComponent(shotId)}/detach-audio`,
        "POST",
        {},
        { readTimeoutMs: 90_000 },
      )) as WorkflowView;
      setDraft(updated);
      setDirty(false);
      void client.invalidateQueries({
        queryKey: ["commerce-workflow", account, "audio-library"],
      });
      message.success(`已将 ${shotId} 画面音频分离至配音轨并静音原声`);
    } catch (err) {
      message.error((err as Error).message || "分离音频失败");
    } finally {
      setDetachingShotId(null);
    }
  };

  /** 清空指定分镜配音轨绑定 */
  const clearShotAudio = async (shotId: string) => {
    if (!draft) return;
    try {
      const updated = (await studioApi(
        `${basePath}/${encodeURIComponent(draft.id)}/shots/${encodeURIComponent(shotId)}/bind-audio`,
        "POST",
        { mode: "clear" },
      )) as WorkflowView;
      setDraft(updated);
      setDirty(false);
      message.success(`已清除 ${shotId} 配音轨音频`);
    } catch (err) {
      message.error((err as Error).message || "清除配音失败");
    }
  };

  /** 将当前分镜的字幕摆放坐标一键应用到全部分镜 */
  const applySubtitlePosToAll = (x: number, y: number) => {
    patchDraft((cur) => ({
      ...cur,
      shots: cur.shots.map((s) => ({
        ...s,
        postEdit: {
          ...defaultShotPostEdit,
          ...(s.postEdit || {}),
          subtitlePosX: x,
          subtitlePosY: y,
        },
      })),
    }));
    message.success("已将当前字幕位置同步至全部分镜（点击保存生效）");
  };

  /** 测量 object-fit: contain 下的真实可视画面矩形，确保字幕拖拽坐标与成片像素 1:1 对齐 */
  const measureMediaContentRect = () => {
    const frame = playerFrameRef.current;
    const mediaEl = videoRef.current || imgRef.current;
    if (!frame || !mediaEl) {
      setMediaRect(null);
      return;
    }
    const frameRect = frame.getBoundingClientRect();
    const elRect = mediaEl.getBoundingClientRect();
    if (!elRect.width || !elRect.height) return;
    const naturalW =
      mediaEl instanceof HTMLVideoElement
        ? mediaEl.videoWidth
        : mediaEl.naturalWidth;
    const naturalH =
      mediaEl instanceof HTMLVideoElement
        ? mediaEl.videoHeight
        : mediaEl.naturalHeight;
    if (!naturalW || !naturalH) {
      setMediaRect({
        left: elRect.left - frameRect.left,
        top: elRect.top - frameRect.top,
        width: elRect.width,
        height: elRect.height,
      });
      return;
    }
    const boxRatio = elRect.width / elRect.height;
    const contentRatio = naturalW / naturalH;
    let drawW = elRect.width;
    let drawH = elRect.height;
    let offsetX = 0;
    let offsetY = 0;
    if (contentRatio > boxRatio) {
      drawH = elRect.width / contentRatio;
      offsetY = (elRect.height - drawH) / 2;
    } else {
      drawW = elRect.height * contentRatio;
      offsetX = (elRect.width - drawW) / 2;
    }
    setMediaRect({
      left: elRect.left - frameRect.left + offsetX,
      top: elRect.top - frameRect.top + offsetY,
      width: drawW,
      height: drawH,
    });
  };

  const runAiAutoEdit = async (presetOverride?: AiEditWorkflowInput["preset"]) => {
    if (!draft) return;
    if (!draft.shots.length) {
      message.warning("请先生成分镜脚本或点击时间轴「+ 新增分镜」后再执行 AI 智能剪辑");
      return;
    }
    const chosenPreset = presetOverride || aiEditPreset;
    setAiEditPreset(chosenPreset);
    setAiEditing(true);
    try {
      if (dirty) {
        const saved = await saveDraft();
        if (!saved) return;
      }
      const res: {
        workflow: WorkflowView;
        summary: string;
        engine: string;
        knowledgeHits?: AigcKnowledgeHitSummary[];
      } =
        await studioApi(
          `${basePath}/${encodeURIComponent(draft.id)}/ai-edit`,
          "POST",
          {
            preset: chosenPreset,
            instruction: aiEditPrompt.trim(),
            knowledgeEnabled: draft.assetsConfig.knowledgeEnabled !== false,
            knowledgeNoteIds: draft.assetsConfig.knowledgeNoteIds || [],
          },
        );
      setDraft(res.workflow);
      setDirty(false);
      if (Array.isArray(res.knowledgeHits)) {
        setAiEditKbHits(res.knowledgeHits);
      }
      client.setQueryData(
        ["commerce-workflow", account, "detail", res.workflow.id],
        res.workflow,
      );
      message.success(res.summary || "AI 代码自动化智能剪辑编排已完成");
    } catch (err) {
      message.error((err as Error).message || "AI 智能剪辑编排失败");
    } finally {
      setAiEditing(false);
    }
  };

  /** 一键应用商业视频精修 / 精剪预设（去气口、调色去噪锐化、-14 LUFS 音频母带与闪避） */
  const applyCommercialPolish = async (
    presetOverride?: WorkflowPolishPreset,
    applyAiPostEdit = false,
  ) => {
    if (!draft) return;
    const preset = presetOverride || polishDraft.preset;
    setPolishing(true);
    try {
      if (dirty) {
        const saved = await saveDraft();
        if (!saved) return;
      }
      const res: {
        workflow: WorkflowView;
        polishConfig: WorkflowPolishConfig;
        summary: string;
        localGpuAvailable?: boolean;
        localDeviceName?: string | null;
      } = await studioApi(
        `${basePath}/${encodeURIComponent(draft.id)}/polish`,
        "POST",
        {
          ...polishDraft,
          enabled: true,
          preset,
          applyAiPostEdit,
        },
      );
      setDraft(res.workflow);
      setPolishDraft(res.polishConfig);
      setDirty(false);
      client.setQueryData(
        ["commerce-workflow", account, "detail", res.workflow.id],
        res.workflow,
      );
      message.success(
        `${res.summary}${res.localGpuAvailable && res.localDeviceName ? `（本机 GPU 助手「${res.localDeviceName}」在线）` : ""}`,
      );
    } catch (err) {
      message.error((err as Error).message || "应用商业视频精修失败");
    } finally {
      setPolishing(false);
    }
  };

  const addShot = () => {
    if (!draft) return;
    const nextIdx = draft.shots.length + 1;
    const id = `S${String(nextIdx).padStart(2, "0")}`;
    const newShot: WorkflowShotView = {
      id,
      order: nextIdx,
      title: `新增分镜 ${nextIdx}`,
      type: "broll_video",
      caption: "",
      camera: "中景竖屏",
      action: "",
      props: "",
      scene: "",
      characterNames: ["主播"],
      durationSec: 5,
      storyboardPrompt: "",
      status: "pending",
    };
    patchDraft((cur) => ({ ...cur, shots: [...cur.shots, newShot] }));
    setSelectedShotId(id);
    setInspectorTab("shot");
  };

  const moveShot = (shotId: string, delta: -1 | 1) => {
    patchDraft((cur) => {
      const idx = cur.shots.findIndex((s) => s.id === shotId);
      const nextIdx = idx + delta;
      if (idx < 0 || nextIdx < 0 || nextIdx >= cur.shots.length) return cur;
      const copy = [...cur.shots];
      const [item] = copy.splice(idx, 1);
      copy.splice(nextIdx, 0, item);
      return {
        ...cur,
        shots: copy.map((s, i) => ({ ...s, order: i + 1 })),
      };
    });
  };

  const deleteShot = (shotId: string) => {
    if (!draft || draft.shots.length <= 1) return;
    const idx = draft.shots.findIndex((s) => s.id === shotId);
    const remaining = draft.shots.filter((s) => s.id !== shotId);
    patchDraft((cur) => ({
      ...cur,
      shots: remaining.map((s, i) => ({ ...s, order: i + 1 })),
    }));
    const fallback = remaining[Math.max(0, idx - 1)]?.id ?? null;
    setSelectedShotId(fallback);
  };

  const selectShot = (shotId: string) => {
    setSelectedShotId(shotId);
    setInspectorTab("shot");
    setPreviewSource("auto");
  };

  const selectedProduct = useMemo(() => {
    if (!draft?.assetsConfig.productId) return undefined;
    return productsQuery.data?.products.find(
      (p) => p.id === draft.assetsConfig.productId,
    );
  }, [draft?.assetsConfig.productId, productsQuery.data]);

  const shots = draft?.shots || [];
  const selectedShotIndex = shots.findIndex((s) => s.id === selectedShotId);
  const selectedShot = selectedShotIndex >= 0 ? shots[selectedShotIndex] : undefined;

  const totalDurationSec = useMemo(
    () => shots.reduce((sum, s) => sum + (Number(s.durationSec) || 5), 0),
    [shots],
  );

  const selectedShotOffsetSec = useMemo(() => {
    if (selectedShotIndex < 0) return 0;
    return shots
      .slice(0, selectedShotIndex)
      .reduce((sum, s) => sum + (Number(s.durationSec) || 5), 0);
  }, [shots, selectedShotIndex]);

  // 预计算每个分镜的时间区间标签，便于图文脚本一一对应查看
  const shotTimeRanges = useMemo(() => {
    const map = new Map<string, { startSec: number; endSec: number; label: string }>();
    let cursor = 0;
    for (const shot of shots) {
      const dur = Math.max(1, Number(shot.durationSec) || 5);
      const startSec = cursor;
      const endSec = cursor + dur;
      map.set(shot.id, {
        startSec,
        endSec,
        label: `${formatTimecode(startSec)}–${formatTimecode(endSec)}`,
      });
      cursor = endSec;
    }
    return map;
  }, [shots]);

  const openScriptSheet = (shotId?: string) => {
    if (shotId) {
      selectShot(shotId);
      setScriptSheetShotId(shotId);
    } else {
      setScriptSheetShotId(selectedShotId || shots[0]?.id || null);
    }
    setScriptSheetOpen(true);
  };

  useEffect(() => {
    if (!scriptSheetOpen || !scriptSheetShotId) return;
    const timer = window.setTimeout(() => {
      const el = document.getElementById(`wf-script-sheet-row-${scriptSheetShotId}`);
      el?.scrollIntoView({ behavior: "smooth", block: "center" });
    }, 80);
    return () => window.clearTimeout(timer);
  }, [scriptSheetOpen, scriptSheetShotId]);

  const copyAllStoryboardScripts = async () => {
    if (!shots.length) return;
    const text = shots
      .map((s) => {
        const range = shotTimeRanges.get(s.id)?.label || "";
        const visual = s.action || s.storyboardPrompt || "（暂无画面描述）";
        const voiceover = s.caption || "（无旁白/纯画面）";
        const meta = [s.camera, s.scene].filter(Boolean).join(" · ");
        return [
          `• ${range} | ${s.id} ${s.title || ""} (${s.durationSec}s)`,
          `画面：${visual}`,
          `旁白：${voiceover}`,
          meta ? `机位/场景：${meta}` : "",
        ]
          .filter(Boolean)
          .join("\n");
      })
      .join("\n\n");
    try {
      await navigator.clipboard.writeText(text);
      message.success("已复制全部分镜图文对照脚本");
    } catch {
      message.error("剪贴板复制失败，请手动选中复制");
    }
  };

  // 计算中央播放器当前要展示的媒体内容
  const previewMedia = useMemo(() => {
    if (!draft) return { kind: "empty" as const, label: "播放器 - 等待导入", isShotPreview: false };

    const resolvedRefVideoUrl =
      localRefPreview && localRefPreview.workflowId === draft.id
        ? localRefPreview.url
        : draft.referenceVideoUrl;

    if (previewSource === "final") {
      return draft.videoUrl
        ? { kind: "video" as const, src: draft.videoUrl, label: "最终成片", isShotPreview: false }
        : { kind: "empty" as const, label: "最终成片（尚未合成）", isShotPreview: false };
    }
    if (previewSource === "reference") {
      return resolvedRefVideoUrl
        ? { kind: "video" as const, src: resolvedRefVideoUrl, label: "爆款参考原片", isShotPreview: false }
        : { kind: "empty" as const, label: "爆款参考原片（未上传）", isShotPreview: false };
    }
    if (previewSource === "shot_clip") {
      return selectedShot?.clipUrl
        ? {
            kind: "video" as const,
            src: selectedShot.clipUrl,
            label: `${selectedShot.id} · ${selectedShot.title}（成片）`,
            subtitle: selectedShot.caption,
            isShotPreview: true,
          }
        : { kind: "empty" as const, label: "当前分镜视频（尚未生成）", isShotPreview: true };
    }
    if (previewSource === "greybox") {
      return selectedShot?.greyboxUrl
        ? {
            kind: "video" as const,
            src: selectedShot.greyboxUrl,
            label: `${selectedShot.id} · ${selectedShot.title}（深度灰模）`,
            subtitle: selectedShot.caption,
            isShotPreview: true,
          }
        : { kind: "empty" as const, label: "当前分镜灰模视频（尚未生成）", isShotPreview: true };
    }
    if (previewSource === "storyboard") {
      return selectedShot?.storyboardUrl
        ? {
            kind: "image" as const,
            src: selectedShot.storyboardUrl,
            label: `${selectedShot.id} · ${selectedShot.title}（分镜图）`,
            subtitle: selectedShot.caption,
            isShotPreview: true,
          }
        : { kind: "empty" as const, label: "当前分镜图（尚未生成）", isShotPreview: true };
    }

    // auto 智能优先级：选中分镜 > 最终成片 > 参考原片
    if (selectedShot) {
      if (selectedShot.clipUrl) {
        return {
          kind: "video" as const,
          src: selectedShot.clipUrl,
          label: `${selectedShot.id} · ${selectedShot.title}（分镜成片）`,
          subtitle: selectedShot.caption,
          isShotPreview: true,
        };
      }
      if (selectedShot.greyboxUrl) {
        return {
          kind: "video" as const,
          src: selectedShot.greyboxUrl,
          label: `${selectedShot.id} · ${selectedShot.title}（CozyClay 预演）`,
          subtitle: selectedShot.caption,
          isShotPreview: true,
        };
      }
      if (selectedShot.storyboardUrl) {
        return {
          kind: "image" as const,
          src: selectedShot.storyboardUrl,
          label: `${selectedShot.id} · ${selectedShot.title}（分镜图）`,
          subtitle: selectedShot.caption,
          isShotPreview: true,
        };
      }
    }
    if (draft.videoUrl) {
      return { kind: "video" as const, src: draft.videoUrl, label: "最终成片", isShotPreview: false };
    }
    if (resolvedRefVideoUrl) {
      return { kind: "video" as const, src: resolvedRefVideoUrl, label: "爆款参考原片", isShotPreview: false };
    }
    return { kind: "empty" as const, label: `时间线 · ${draft.title}`, isShotPreview: false };
  }, [draft, localRefPreview, previewSource, selectedShot]);

  // 仅保留正式接入且已配置的模型（彻底排除未配置、百炼视频与未经接入的 xAI/外部模型）
  const configuredScriptModels = useMemo(
    () => (catalog?.scriptModels || []).filter((m) => m.configured),
    [catalog?.scriptModels],
  );
  const configuredImageModels = useMemo(
    () => (catalog?.imageModels || []).filter((m) => m.configured),
    [catalog?.imageModels],
  );
  const configuredVoiceModels = useMemo(
    () => (catalog?.voiceModels || []).filter((m) => m.configured),
    [catalog?.voiceModels],
  );
  const configuredLipSyncModels = useMemo(
    () => (catalog?.lipSyncModels || []).filter((m) => m.configured),
    [catalog?.lipSyncModels],
  );
  const configuredVideoModels = useMemo(
    () =>
      (catalog?.videoModels || []).filter(
        (m) =>
          m.configured &&
          m.providerId !== "bailian" &&
          m.providerId !== "xai" &&
          !m.id.startsWith("bailian|"),
      ),
    [catalog?.videoModels],
  );
  const safeVideoModelValue = (rawId?: string) => {
    if (rawId && configuredVideoModels.some((m) => m.id === rawId)) return rawId;
    if (
      catalog?.defaults.videoModel &&
      configuredVideoModels.some((m) => m.id === catalog.defaults.videoModel)
    ) {
      return catalog.defaults.videoModel;
    }
    return configuredVideoModels[0]?.id;
  };

  // 当前选中分镜的分句时间片与按帧命中的单条短句
  const activeShotCues = useMemo(() => {
    if (!selectedShot) return [] as WorkflowSubtitleCue[];
    if (selectedShot.subtitleCues?.length) return selectedShot.subtitleCues;
    return splitShotCaptionIntoCues(
      selectedShot.caption || "",
      Math.max(1, Number(selectedShot.durationSec) || 5),
      selectedShot.postEdit?.subtitleMaxChars ?? 12,
    );
  }, [selectedShot]);

  const activeSubtitleCue = useMemo(() => {
    if (!activeShotCues.length) return null;
    const hit = activeShotCues.find(
      (cue) => playerTimeSec >= cue.startSec - 0.02 && playerTimeSec < cue.endSec,
    );
    if (hit) return hit;
    if (playerTimeSec >= activeShotCues[activeShotCues.length - 1].endSec) {
      return activeShotCues[activeShotCues.length - 1];
    }
    return activeShotCues[0];
  }, [activeShotCues, playerTimeSec]);

  // 切换分镜时重置播放时间并停止播放
  useEffect(() => {
    setPlayerTimeSec(0);
    setIsPlaying(false);
    setSubtitleDragPos(null);
    if (shotAudioRef.current) {
      shotAudioRef.current.pause();
      shotAudioRef.current.currentTime = 0;
    }
  }, [selectedShotId]);

  // 播放期间按画面帧（rAF）实时同步字幕分句；静态分镜图模式支持模拟走时预览分句
  useEffect(() => {
    if (!isPlaying) return;
    let rafId = 0;
    let lastTs = performance.now();
    const maxDur = Math.max(1, Number(selectedShot?.durationSec) || 5);
    const loop = (now: number) => {
      const videoEl = videoRef.current;
      if (videoEl && previewMedia.kind === "video") {
        setPlayerTimeSec(videoEl.currentTime);
        rafId = requestAnimationFrame(loop);
        return;
      }
      if (previewMedia.kind === "image") {
        const dt = (now - lastTs) / 1000;
        lastTs = now;
        setPlayerTimeSec((prev) => {
          const next = prev + dt;
          if (next >= maxDur) {
            setIsPlaying(false);
            return maxDur;
          }
          return next;
        });
        rafId = requestAnimationFrame(loop);
      }
    };
    rafId = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(rafId);
  }, [isPlaying, previewMedia.kind, selectedShot?.durationSec]);

  // 窗口/面板尺寸变动时重新测量真实可视媒体矩形
  useEffect(() => {
    const id = requestAnimationFrame(measureMediaContentRect);
    const onResize = () => measureMediaContentRect();
    window.addEventListener("resize", onResize);
    return () => {
      cancelAnimationFrame(id);
      window.removeEventListener("resize", onResize);
    };
  }, [previewMedia.src, previewMedia.kind, layout.leftWidth, layout.rightWidth, layout.timelineHeight]);

  // 跳转至指定分镜内的秒数（供点击字幕分句联动跳转）
  const seekShotTime = (shotId: string, sec: number) => {
    const isSame = shotId === selectedShotId;
    if (!isSame) selectShot(shotId);
    const clamped = Math.max(0, sec);
    setPlayerTimeSec(clamped);
    const applySeek = () => {
      if (videoRef.current && previewMedia.kind === "video") {
        videoRef.current.currentTime = clamped;
      }
      if (shotAudioRef.current && selectedShot?.audioUrl) {
        shotAudioRef.current.currentTime = clamped;
      }
    };
    if (isSame) applySeek();
    else setTimeout(applySeek, 60);
  };

  // 开始自由拖拽字幕摆放位置（磁吸居中 + 百分比实时反馈）
  const startDragSubtitle = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!selectedShot || active) return;
    event.preventDefault();
    event.stopPropagation();
    measureMediaContentRect();
    const frame = playerFrameRef.current;
    const rect =
      mediaRect && mediaRect.width > 10 && mediaRect.height > 10
        ? {
            left: (frame?.getBoundingClientRect().left || 0) + mediaRect.left,
            top: (frame?.getBoundingClientRect().top || 0) + mediaRect.top,
            width: mediaRect.width,
            height: mediaRect.height,
          }
        : frame?.getBoundingClientRect();
    if (!rect || rect.width < 10 || rect.height < 10) return;

    let latestX = activePostEdit.subtitlePosX ?? 0.5;
    let latestY = activePostEdit.subtitlePosY ?? 0.78;
    const updateFromPoint = (clientX: number, clientY: number) => {
      let x = (clientX - rect.left) / rect.width;
      let y = (clientY - rect.top) / rect.height;
      x = clampNumber(x, 0.05, 0.95);
      y = clampNumber(y, 0.08, 0.94);
      const snappedX = Math.abs(x - 0.5) < 0.02;
      if (snappedX) x = 0.5;
      latestX = Number(x.toFixed(3));
      latestY = Number(y.toFixed(3));
      setSubtitleDragPos({ x: latestX, y: latestY, snappedX });
    };
    updateFromPoint(event.clientX, event.clientY);

    const onMove = (moveEvent: PointerEvent) => {
      updateFromPoint(moveEvent.clientX, moveEvent.clientY);
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      setSubtitleDragPos(null);
      patchShotPostEdit(selectedShot.id, {
        subtitlePosX: latestX,
        subtitlePosY: latestY,
      });
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  };

  const togglePlayback = () => {
    if (previewMedia.kind === "image") {
      if (isPlaying) {
        setIsPlaying(false);
      } else {
        const maxDur = Math.max(1, Number(selectedShot?.durationSec) || 5);
        if (playerTimeSec >= maxDur - 0.05) setPlayerTimeSec(0);
        setIsPlaying(true);
      }
      return;
    }
    const el = videoRef.current;
    if (!el) return;
    if (el.paused) {
      void el.play();
    } else {
      el.pause();
    }
  };

  const requestFullscreen = () => {
    const target = videoRef.current || stageRef.current;
    if (target && typeof target.requestFullscreen === "function") {
      void target.requestFullscreen();
    }
  };

  // 时间标尺刻度（每 5 秒一个刻度，最少覆盖 30 秒）
  const rulerSeconds = Math.max(30, totalDurationSec + 10);
  const ticks = useMemo(() => {
    const arr: number[] = [];
    for (let s = 0; s <= rulerSeconds; s += 5) arr.push(s);
    return arr;
  }, [rulerSeconds]);

  const libraryTabs: Array<{ key: LibraryTab; label: string; icon: React.ReactNode }> = [
    { key: "import", label: "导入", icon: <LinkOutlined /> },
    { key: "deconstruct", label: "拆解", icon: <FileTextOutlined /> },
    { key: "cast", label: "参演", icon: <TeamOutlined /> },
    { key: "shots", label: "分镜", icon: <PictureOutlined /> },
    { key: "ai_edit", label: "剪辑", icon: <ScissorOutlined /> },
    { key: "previs", label: "预演", icon: <VideoCameraOutlined /> },
  ];

  // 左上角工作台下拉菜单（收拢模型设置与最近工作流切换）
  const studioMenuItems: MenuProps["items"] = [
    {
      key: "model-settings",
      icon: <ControlOutlined />,
      label: "模型设置",
      onClick: () => setModelModalOpen(true),
    },
    { type: "divider" },
    {
      key: "recent-workflows",
      icon: <FolderOpenOutlined />,
      label: "切换最近工作流",
      children: (listQuery.data?.workflows || []).length
        ? (listQuery.data?.workflows || []).map((w) => ({
            key: `wf-${w.id}`,
            label: `${w.id === draft?.id ? "✓ " : ""}${w.title} · ${stageLabels[w.stage]}`,
            onClick: () => openWorkflow(w),
          }))
        : [
            {
              key: "recent-empty",
              disabled: true,
              label: "暂无最近工作流",
            },
          ],
    },
  ];

  const toggleKeywordInConfig = (
    field: "sceneKeywords" | "propKeywords" | "garmentKeywords",
    keyword: string,
  ) => {
    patchDraft((cur) => {
      const prev = cur.assetsConfig[field] || [];
      const exists = prev.includes(keyword);
      const next = exists
        ? prev.filter((k) => k !== keyword)
        : [...prev, keyword].slice(0, field === "sceneKeywords" ? 12 : 16);
      return {
        ...cur,
        assetsConfig: {
          ...cur.assetsConfig,
          [field]: next,
        },
      };
    });
  };

  const applyRecommendedKeywords = (
    field: "propKeywords" | "garmentKeywords",
    keywords: string[],
  ) => {
    patchDraft((cur) => {
      const prev = cur.assetsConfig[field] || [];
      const merged = [...new Set([...prev, ...keywords])].slice(0, 16);
      return {
        ...cur,
        assetsConfig: {
          ...cur.assetsConfig,
          [field]: merged,
        },
      };
    });
    message.success("已按剧情一键选用智能推荐项");
  };

  const activePostEdit: WorkflowShotPostEdit = {
    ...defaultShotPostEdit,
    ...(draft?.assetsConfig.postEditDefaults || {}),
    ...(selectedShot?.postEdit || {}),
  };
  const previewCssFilter = previewCssFilterMap[activePostEdit.filter] || "none";

  return (
    <div
      ref={studioRef}
      className={`wf-studio${resizingAxis === "timeline" ? " is-resizing-row" : resizingAxis ? " is-resizing-col" : ""}`}
      style={
        {
          "--wf-left-width": `${layout.leftWidth}px`,
          "--wf-right-width": `${layout.rightWidth}px`,
          "--wf-timeline-height": `${layout.timelineHeight}px`,
        } as React.CSSProperties
      }
      aria-label="爆款复刻集成工作台"
    >
      {/* 1. 顶部工作台栏（对应剪映顶栏：左上菜单 / 标题与模式 / 保存与导出） */}
      <div className="wf-studio-bar">
        <div className="wf-studio-bar-left">
          <Dropdown menu={{ items: studioMenuItems }} trigger={["click"]}>
            <Button
              size="small"
              icon={<MenuOutlined />}
              aria-label="工作台菜单"
            >
              菜单 <DownOutlined style={{ fontSize: 10 }} />
            </Button>
          </Dropdown>
        </div>

        <div className="wf-studio-bar-center">
          {draft ? (
            <>
              <Input
                size="small"
                className="wf-studio-title-input"
                aria-label="工作流名称"
                value={draft.title}
                disabled={active}
                onChange={(e) =>
                  patchDraft((cur) => ({ ...cur, title: e.target.value }))
                }
              />
              <Tag
                style={{ margin: 0 }}
                color={
                  active
                    ? "processing"
                    : draft.stage === "completed"
                      ? "success"
                      : draft.stage === "failed"
                        ? "error"
                        : "blue"
                }
              >
                {stageLabels[draft.stage]}
              </Tag>
              {uploadProgress && (
                <Tag color="processing" style={{ margin: 0 }}>
                  {uploadProgress.mode === "direct" ? "直传" : "上传"}{" "}
                  {uploadProgress.percent}%
                </Tag>
              )}
              <Segmented<WorkflowRunMode>
                size="small"
                value={draft.runMode}
                disabled={active}
                options={[
                  { value: "assisted", label: "人工介入" },
                  { value: "auto", label: "全自动" },
                ]}
                onChange={(runMode) =>
                  patchDraft((cur) => ({ ...cur, runMode }))
                }
              />
            </>
          ) : (
            <span className="wf-muted">未打开工作流</span>
          )}
        </div>

        <div className="wf-studio-bar-right">
          {draft && dirty && (
            <Button
              size="small"
              icon={<SaveOutlined />}
              loading={saving}
              onClick={() => void saveDraft()}
            >
              保存修改
            </Button>
          )}
          {draft && (
            <Segmented<"simple" | "pro">
              size="small"
              aria-label="界面复杂度模式"
              value={studioViewMode}
              options={[
                { value: "simple", label: "极简一键" },
                { value: "pro", label: "专业精调" },
              ]}
              onChange={(val) => updateStudioViewMode(val)}
            />
          )}
          {draft && (
            <Segmented
              size="small"
              aria-label="导出清晰度"
              value={draft.assetsConfig.renderQuality || "1080p"}
              options={[
                { value: "1080p", label: "1080P 高清" },
                { value: "720p", label: "720P 极速" },
              ]}
              onChange={(val) =>
                patchDraft((cur) => ({
                  ...cur,
                  assetsConfig: {
                    ...cur.assetsConfig,
                    renderQuality: val as "1080p" | "720p",
                  },
                }))
              }
            />
          )}
          {draft && (
            <Button
              size="small"
              icon={<RobotOutlined />}
              loading={advancing}
              disabled={active || draft.stage === "completed"}
              onClick={() => void advance("auto_finish")}
            >
              全自动跑完
            </Button>
          )}
          {draft?.downloadUrl ? (
            <Button
              size="small"
              type="primary"
              icon={<DownloadOutlined />}
              href={draft.downloadUrl}
            >
              导出 MP4
            </Button>
          ) : (
            <Button
              size="small"
              type="primary"
              icon={<ThunderboltOutlined />}
              loading={advancing}
              disabled={!draft || active}
              onClick={() => void advance("render")}
            >
              合成导出
            </Button>
          )}
        </div>
      </div>

      {draft?.message && (
        <Alert
          className="wf-studio-alert"
          type={draft.stage === "failed" ? "error" : "info"}
          showIcon
          title={draft.message}
        />
      )}

      {/* 2. 上半部三栏主体（左：素材与能力 / 中：播放器 / 右：参数检查器） */}
      <div className="wf-studio-upper" ref={upperRef}>
        {/* 左上面板：素材与能力区 */}
        <aside className="wf-pane wf-pane-library" aria-label="素材与能力面板">
          <div className="wf-lib-tabs" role="tablist" aria-label="工作台功能分类">
            {libraryTabs.map((t) => (
              <button
                key={t.key}
                type="button"
                role="tab"
                aria-selected={libTab === t.key}
                className={`wf-lib-tab${libTab === t.key ? " is-active" : ""}`}
                onClick={() => setLibTab(t.key)}
              >
                {t.icon}
                <span>{t.label}</span>
              </button>
            ))}
          </div>

          {libTab === "import" ? (
            <SmartImportPanel
              modelPicker={directorModel.picker(creating || analyzingIntent)}
              knowledgeBar={
                <AigcKnowledgeBar
                  domain="talk_video"
                  compact
                  enabled={
                    draft
                      ? draft.assetsConfig.knowledgeEnabled !== false
                      : importKnowledge.knowledgeEnabled
                  }
                  noteIds={
                    draft
                      ? draft.assetsConfig.knowledgeNoteIds || []
                      : importKnowledge.knowledgeNoteIds
                  }
                  hits={draft?.assetsConfig.knowledgeLastHits}
                  onChange={(next) => {
                    setImportKnowledge(next);
                    if (draft) {
                      patchDraft((cur) => ({
                        ...cur,
                        assetsConfig: {
                          ...cur.assetsConfig,
                          knowledgeEnabled: next.knowledgeEnabled,
                          knowledgeNoteIds: next.knowledgeNoteIds,
                        },
                      }));
                    }
                  }}
                />
              }
              creating={creating}
              analyzing={analyzingIntent}
              uploadProgress={uploadProgress}
              chatMessages={smartMessages}
              intentPreview={intentPreview}
              onAnalyzeChat={(p) => analyzeSmartImport(p)}
              onSmartCreate={(p) => void smartCreateWorkflow(p)}
              onCreateBlank={() => void createBlankWorkflow()}
              onClearChat={() => {
                setSmartMessages([]);
                setIntentPreview(null);
              }}
            />
          ) : libTab === "cast" ? (
            <CastConfigPanel
              account={account}
              canUseCommerce={canUseCommerce}
              subTab={castSubTab}
              onSubTabChange={setCastSubTab}
              draft={draft}
              characters={catalog?.characters || []}
              productOptions={productsQuery.data?.products || []}
              selectedProduct={selectedProduct}
              disabled={active}
              saving={saving}
              advancing={advancing}
              onToggleCharacter={(characterId, checked) =>
                patchDraft((cur) => {
                  const prevIds = cur.assetsConfig.characterLibraryIds || [];
                  const nextIds = checked
                    ? [...new Set([...prevIds, characterId])]
                    : prevIds.filter((id) => id !== characterId);
                  return {
                    ...cur,
                    assetsConfig: {
                      ...cur.assetsConfig,
                      characterLibraryIds: nextIds,
                    },
                  };
                })
              }
              onProductSearch={setProductSearch}
              onSelectProduct={(productId) => {
                const prod = productsQuery.data?.products.find(
                  (p) => p.id === productId,
                );
                patchDraft((cur) => ({
                  ...cur,
                  assetsConfig: {
                    ...cur.assetsConfig,
                    productId,
                    productStyleNo: prod?.styleNo,
                    productImageIds:
                      prod?.images.slice(0, 4).map((i) => i.id) || [],
                  },
                }));
              }}
              onUploadAsset={(slot, file) => void uploadAsset(slot, file)}
              onToggleKeyword={toggleKeywordInConfig}
              onApplyRecommended={applyRecommendedKeywords}
              onSaveOnly={() => void saveDraft()}
              onSaveAndScript={() => void advance("script")}
            />
          ) : (
            <div className="wf-pane-scroll">
              {/* 标签 2：爆款逆向拆解结果 */}
            {libTab === "deconstruct" && (
              !draft ? (
                <Alert
                  type="info"
                  showIcon
                  title="请先导入爆款链接或新建工作流"
                />
              ) : !draft.deconstructData &&
                (draft.stage === "deconstructing" || draft.stage === "importing") ? (
                <div className="wf-section-card">
                  <div className="wf-section-card-head">
                    <span>
                      {draft.stage === "importing"
                        ? "正在拉取参考视频…"
                        : "正在拆解参考视频…"}
                    </span>
                    <Spin size="small" />
                  </div>
                </div>
              ) : !draft.deconstructData ? (
                <div className="wf-section-card">
                  <div className="wf-section-card-head">
                    <span>尚未生成逆向拆解</span>
                  </div>
                  <Button
                    type="primary"
                    size="small"
                    loading={advancing}
                    disabled={active}
                    onClick={() => void advance("deconstruct")}
                  >
                    执行逆向拆解
                  </Button>
                </div>
              ) : (
                <>
                  <div className="wf-section-card">
                    <div className="wf-section-card-head">
                      <span>前 3 秒留人钩子</span>
                      <Button
                        size="small"
                        type="link"
                        loading={advancing}
                        disabled={active}
                        onClick={() => void advance("deconstruct")}
                      >
                        重新拆解
                      </Button>
                    </div>
                    <Input.TextArea
                      rows={2}
                      value={draft.deconstructData.hook}
                      disabled={active}
                      onChange={(e) =>
                        patchDraft((cur) => ({
                          ...cur,
                          deconstructData: {
                            ...cur.deconstructData!,
                            hook: e.target.value,
                          },
                        }))
                      }
                    />
                  </div>
                  <div className="wf-section-card">
                    <div className="wf-section-card-head">
                      <span>整体结构总结</span>
                    </div>
                    <Input.TextArea
                      rows={3}
                      value={draft.deconstructData.summary}
                      disabled={active}
                      onChange={(e) =>
                        patchDraft((cur) => ({
                          ...cur,
                          deconstructData: {
                            ...cur.deconstructData!,
                            summary: e.target.value,
                          },
                        }))
                      }
                    />
                  </div>
                  <div className="wf-section-card">
                    <div className="wf-section-card-head">
                      <span>节奏与转场分析</span>
                    </div>
                    <Input.TextArea
                      rows={2}
                      value={draft.deconstructData.pacing}
                      disabled={active}
                      onChange={(e) =>
                        patchDraft((cur) => ({
                          ...cur,
                          deconstructData: {
                            ...cur.deconstructData!,
                            pacing: e.target.value,
                          },
                        }))
                      }
                    />
                  </div>
                  <div className="wf-section-card">
                    <div className="wf-section-card-head">
                      <span>核心卖点拆解（逗号分隔）</span>
                    </div>
                    <Input
                      size="small"
                      value={draft.deconstructData.sellingPoints.join("，")}
                      disabled={active}
                      onChange={(e) =>
                        patchDraft((cur) => ({
                          ...cur,
                          deconstructData: {
                            ...cur.deconstructData!,
                            sellingPoints: e.target.value
                              .split(/[，,]/)
                              .map((s) => s.trim())
                              .filter(Boolean),
                          },
                        }))
                      }
                    />
                  </div>
                  <Button
                    type="primary"
                    size="small"
                    loading={advancing}
                    disabled={active}
                    onClick={() => void advance("script")}
                  >
                    根据拆解重构分镜脚本
                  </Button>
                </>
              )
            )}

            {/* 标签 4：分镜图与分镜视频一体化主控区 */}
            {libTab === "shots" && (
              !draft ? (
                <Alert
                  type="info"
                  showIcon
                  title="请先导入爆款链接或新建工作流"
                />
              ) : (
                <>
                  {shots.length > 0 && (() => {
                    const activeVideoModelId = safeVideoModelValue(
                      draft.modelConfig.videoModel,
                    );
                    const activeVideoModel = configuredVideoModels.find(
                      (m) => m.id === activeVideoModelId,
                    );
                    const readyImgCount = shots.filter(
                      (s) => Boolean(s.firstFrameAssetId || s.storyboardAssetId),
                    ).length;
                    const missingImgCount = shots.filter(
                      (s) =>
                        s.type !== "product_insert" &&
                        !s.firstFrameAssetId &&
                        !s.storyboardAssetId,
                    ).length;
                    const readyClipCount = shots.filter((s) => Boolean(s.clipAssetId)).length;
                    const missingClipCount = shots.filter(
                      (s) => s.type !== "product_insert" && !s.clipAssetId,
                    ).length;
                    const minImgs = activeVideoModel?.materialSpec?.minImages ?? 0;
                    const readyHint =
                      readyImgCount >= shots.length
                        ? `分镜图 ${readyImgCount}/${shots.length} 已就绪 · 可直接按所选模型生成视频`
                        : minImgs === 0
                          ? `分镜图 ${readyImgCount}/${shots.length} · 当前模型支持文生视频，也可先生成首帧图`
                          : `分镜图 ${readyImgCount}/${shots.length} · 建议先生成首帧图后渲染动态视频`;
                    return (
                      <div className="wf-shots-console">
                        <Space wrap size={6}>
                          <Tooltip
                            title={
                              missingImgCount === 0
                                ? "全部分镜图已就绪，如需调整单镜请在右侧点「重绘分镜图」"
                                : undefined
                            }
                          >
                            <Button
                              size="small"
                              loading={advancing}
                              disabled={active || missingImgCount === 0}
                              onClick={() => void advance("storyboard")}
                            >
                              {missingImgCount === 0
                                ? "分镜图已全就绪"
                                : readyImgCount > 0
                                  ? `补齐剩余 ${missingImgCount} 张分镜图`
                                  : "批量生成分镜图"}
                            </Button>
                          </Tooltip>
                          <Tooltip
                            title={
                              missingClipCount === 0
                                ? "全部分镜已出片，单镜不满意请在右侧改参数或传参考后点「仅重生成此镜」"
                                : undefined
                            }
                          >
                            <Button
                              size="small"
                              type="primary"
                              icon={<ThunderboltOutlined />}
                              loading={advancing}
                              disabled={active || missingClipCount === 0}
                              onClick={() => void advance("produce")}
                            >
                              {missingClipCount === 0
                                ? "分镜视频已全就绪"
                                : readyClipCount > 0
                                  ? `继续生成剩余 ${missingClipCount} 镜视频`
                                  : "批量生成分镜视频"}
                            </Button>
                          </Tooltip>
                        </Space>
                        <div className="wf-shots-model-bar">
                          <span className="wf-shots-model-label">生视频模型</span>
                          <Select
                            size="small"
                            style={{ flex: 1, minWidth: 160 }}
                            showSearch
                            optionFilterProp="label"
                            value={activeVideoModelId}
                            placeholder="暂无已配置模型"
                            disabled={active || configuredVideoModels.length === 0}
                            options={configuredVideoModels.map((m) => ({
                              value: m.id,
                              label: `${m.label}${m.priceHint ? ` · ${m.priceHint}` : ""}`,
                            }))}
                            onChange={(videoModel) =>
                              patchDraft((cur) => ({
                                ...cur,
                                modelConfig: { ...cur.modelConfig, videoModel },
                              }))
                            }
                          />
                        </div>
                        {activeVideoModel?.materialSpec?.requirementSummary && (
                          <div className="wf-shots-model-hint">
                            {activeVideoModel.materialSpec.requirementSummary}
                          </div>
                        )}
                        {readyClipCount > 0 && (
                          <div className="wf-shots-model-hint" style={{ opacity: 0.85 }}>
                            切换模型不会重算已出片镜头，仅对未生成或单镜「仅重生成此镜」生效
                          </div>
                        )}
                        <div className="wf-shots-ready-hint">
                          <span>{readyHint}</span>
                          {readyClipCount > 0 && (
                            <Tag color="success" style={{ marginInlineEnd: 0 }}>
                              已出片 {readyClipCount}/{shots.length}
                            </Tag>
                          )}
                        </div>
                      </div>
                    );
                  })()}
                  {(draft.stage === "storyboarding" ||
                    draft.stage === "producing" ||
                    Boolean(draft.message)) && (
                    <Alert
                      type={draft.stage === "failed" ? "error" : "info"}
                      showIcon
                      title={
                        draft.message ||
                        (draft.stage === "storyboarding"
                          ? "正在并发生成单幅分镜图…"
                          : "正在调用视频模型生成分镜视频…")
                      }
                    />
                  )}
                  {shots.length > 0 && (
                    <div className="wf-shots-view-bar">
                      <Segmented<"grid" | "script">
                        size="small"
                        value={shotsViewMode}
                        options={[
                          { value: "grid", label: "网格" },
                          { value: "script", label: "脚本对照" },
                        ]}
                        onChange={setShotsViewMode}
                      />
                      <Button
                        size="small"
                        icon={<FileTextOutlined />}
                        onClick={() => openScriptSheet()}
                      >
                        图文分镜表
                      </Button>
                    </div>
                  )}
                  {shots.length ? (
                    shotsViewMode === "grid" ? (
                      <div className="wf-shot-grid">
                        {shots.map((shot) => {
                          const timeLabel = shotTimeRanges.get(shot.id)?.label || "";
                          const scriptSnippet = shot.caption
                            ? `旁白：${shot.caption}`
                            : shot.action
                              ? `画面：${shot.action}`
                              : shot.storyboardPrompt
                                ? `画面：${shot.storyboardPrompt}`
                                : "暂无脚本描述";
                          return (
                            <div
                              key={shot.id}
                              role="button"
                              tabIndex={0}
                              className={`wf-shot-tile${shot.id === selectedShotId ? " is-selected" : ""}`}
                              onClick={() => selectShot(shot.id)}
                              onKeyDown={(e) => {
                                if (e.key === "Enter" || e.key === " ") {
                                  e.preventDefault();
                                  selectShot(shot.id);
                                }
                              }}
                            >
                              <div className="wf-shot-tile-thumb">
                                {shot.clipUrl ? (
                                  <video
                                    src={shot.clipUrl}
                                    muted
                                    playsInline
                                    preload="metadata"
                                  />
                                ) : shot.storyboardUrl ? (
                                  <img src={shot.storyboardUrl} alt={shot.title} />
                                ) : shot.status === "producing" ? (
                                  <span className="wf-shot-producing-hint">
                                    <LoadingOutlined />
                                    <br />
                                    生成中…
                                  </span>
                                ) : (
                                  <span>{shot.id}<br />暂无图</span>
                                )}
                                {shot.clipUrl ? (
                                  <span
                                    className="wf-shot-badge is-video"
                                    title="已出片镜头已锁定，切换生视频模型不会重算此镜"
                                  >
                                    视频 · 已锁定
                                  </span>
                                ) : shot.storyboardUrl ? (
                                  <span className="wf-shot-badge">首帧</span>
                                ) : null}
                              </div>
                              <div className="wf-shot-tile-meta">
                                <span>{shot.id}</span>
                                <span className="wf-shot-tile-meta-right">
                                  <span>{shot.durationSec}s</span>
                                  <button
                                    type="button"
                                    className="wf-shot-tile-script-btn"
                                    title="查看本镜对应文字脚本"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      openScriptSheet(shot.id);
                                    }}
                                  >
                                    脚本
                                  </button>
                                </span>
                              </div>
                              <div className="wf-shot-tile-title">{shot.title}</div>
                              {timeLabel && (
                                <div className="wf-shot-tile-time">{timeLabel}</div>
                              )}
                              <div
                                className="wf-shot-tile-script"
                                title={`画面：${shot.action || shot.storyboardPrompt || "暂无"}\n旁白：${shot.caption || "（无旁白）"}`}
                              >
                                {scriptSnippet}
                              </div>
                              {shot.error && (
                                <div className="wf-shot-error-text" title={shot.error}>
                                  {shot.error}
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    ) : (
                      <div className="wf-shot-script-list">
                        {shots.map((shot) => {
                          const timeLabel = shotTimeRanges.get(shot.id)?.label || "";
                          const metaText = [shot.camera, shot.scene].filter(Boolean).join(" · ");
                          return (
                            <div
                              key={shot.id}
                              role="button"
                              tabIndex={0}
                              className={`wf-shot-script-row${shot.id === selectedShotId ? " is-selected" : ""}`}
                              onClick={() => selectShot(shot.id)}
                              onKeyDown={(e) => {
                                if (e.key === "Enter" || e.key === " ") {
                                  e.preventDefault();
                                  selectShot(shot.id);
                                }
                              }}
                            >
                              <div className="wf-shot-script-thumb">
                                {shot.clipUrl ? (
                                  <video
                                    src={shot.clipUrl}
                                    muted
                                    playsInline
                                    preload="metadata"
                                  />
                                ) : shot.storyboardUrl ? (
                                  <img src={shot.storyboardUrl} alt={shot.title} />
                                ) : (
                                  <span>{shot.id}<br />暂无图</span>
                                )}
                                {shot.clipUrl ? (
                                  <span
                                    className="wf-shot-badge is-video"
                                    title="已出片镜头已锁定，切换生视频模型不会重算此镜"
                                  >
                                    视频 · 已锁定
                                  </span>
                                ) : shot.storyboardUrl ? (
                                  <span className="wf-shot-badge">首帧</span>
                                ) : null}
                              </div>
                              <div className="wf-shot-script-body">
                                <div className="wf-shot-script-head">
                                  <span className="wf-shot-script-id">
                                    <strong>{shot.id}</strong>
                                    {timeLabel && <span className="wf-muted">{timeLabel}</span>}
                                    <span className="wf-muted">{shot.durationSec}s</span>
                                  </span>
                                  <button
                                    type="button"
                                    className="wf-shot-tile-script-btn"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      openScriptSheet(shot.id);
                                    }}
                                  >
                                    放大对照
                                  </button>
                                </div>
                                <div className="wf-shot-script-title">{shot.title || "未命名分镜"}</div>
                                <div className="wf-shot-script-line">
                                  <span className="wf-script-label">画面：</span>
                                  <span>{shot.action || shot.storyboardPrompt || "暂无画面描述"}</span>
                                </div>
                                <div className="wf-shot-script-line">
                                  <span className="wf-script-label is-voice">旁白：</span>
                                  <span>{shot.caption || "（无旁白 / 纯画面）"}</span>
                                </div>
                                {metaText && (
                                  <div className="wf-shot-script-meta">{metaText}</div>
                                )}
                                {shot.error && (
                                  <div className="wf-shot-error-text" title={shot.error}>
                                    {shot.error}
                                  </div>
                                )}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )
                  ) : (
                    <p className="wf-muted">暂无分镜</p>
                  )}
                </>
              )
            )}

            {/* 标签 5：AI 代码自动化智能剪辑与 AE 后期脚本 */}
            {libTab === "ai_edit" && (
              !draft ? (
                <Alert
                  type="info"
                  showIcon
                  title="请先在「导入」页新建或打开工作流后再使用 AI 智能剪辑"
                />
              ) : (
                <>
                  <div className="wf-section-card">
                    <div className="wf-section-card-head">
                      <span>AI 智能剪辑</span>
                    </div>
                    <div className="wf-ai-edit-presets">
                      {(
                        [
                          ["douyin_viral", "抖音爆款快切"],
                          ["editorial_cool", "杂志高级冷调"],
                          ["vintage_fashion", "复古胶片穿搭"],
                          ["clean_talk", "极简干货口播"],
                        ] as const
                      ).map(([key, label]) => (
                        <Button
                          key={key}
                          size="small"
                          type={aiEditPreset === key ? "primary" : "default"}
                          disabled={active || aiEditing}
                          onClick={() => setAiEditPreset(key)}
                        >
                          {label}
                        </Button>
                      ))}
                    </div>
                    <Input.TextArea
                      rows={3}
                      aria-label="AI 剪辑指令"
                      placeholder="输入剪辑风格或节奏要求..."
                      value={aiEditPrompt}
                      disabled={active || aiEditing}
                      onChange={(e) => setAiEditPrompt(e.target.value)}
                    />
                    <Button
                      type="primary"
                      icon={<ScissorOutlined />}
                      loading={aiEditing}
                      disabled={active || !shots.length}
                      onClick={() => void runAiAutoEdit()}
                    >
                      AI 自动编排后期
                    </Button>
                    <AigcKnowledgeBar
                      domain="talk_video"
                      compact
                      enabled={draft.assetsConfig.knowledgeEnabled !== false}
                      noteIds={draft.assetsConfig.knowledgeNoteIds || []}
                      hits={
                        aiEditKbHits.length
                          ? aiEditKbHits
                          : draft.assetsConfig.knowledgeLastHits
                      }
                      onChange={(next) =>
                        patchDraft((cur) => ({
                          ...cur,
                          assetsConfig: {
                            ...cur.assetsConfig,
                            knowledgeEnabled: next.knowledgeEnabled,
                            knowledgeNoteIds: next.knowledgeNoteIds,
                          },
                        }))
                      }
                    />
                    {aiEditKbHits.length > 0 && (
                      <AigcKnowledgeHitTags hits={aiEditKbHits} />
                    )}
                  </div>

                  <div className="wf-section-card">
                    <div className="wf-section-card-head">
                      <span>视频精修 / 精剪师</span>
                      <Tag
                        color={draft.assetsConfig.polishConfig?.enabled ? "success" : "default"}
                        style={{ marginInlineEnd: 0 }}
                      >
                        {draft.assetsConfig.polishConfig?.enabled ? "已开启" : "待启用"}
                      </Tag>
                    </div>
                    <div className="wf-ai-edit-presets">
                      {(
                        [
                          ["commercial_luxury", "高定品牌精修", "cinema_oriental", 30],
                          ["douyin_fast", "抖音快节奏卡点", "douyin_vivid", 60],
                          ["standard", "标准精修", "keep", 30],
                        ] as const
                      ).map(([key, label, grade, fps]) => (
                        <Button
                          key={key}
                          size="small"
                          type={polishDraft.preset === key ? "primary" : "default"}
                          disabled={active || polishing}
                          onClick={() =>
                            setPolishDraft((prev) => ({
                              ...prev,
                              preset: key,
                              colorGrade: grade,
                              smoothFps: fps,
                              trimSilence: key !== "standard",
                              visualPolish: key !== "standard",
                              audioMastering: true,
                            }))
                          }
                        >
                          {label}
                        </Button>
                      ))}
                    </div>
                    <div className="wf-polish-toggles">
                      <label className="wf-polish-toggle-item">
                        <span>智能去气口（收紧死静音）</span>
                        <Switch
                          size="small"
                          checked={polishDraft.trimSilence}
                          disabled={active || polishing}
                          onChange={(trimSilence) =>
                            setPolishDraft((prev) => ({ ...prev, trimSilence }))
                          }
                        />
                      </label>
                      <label className="wf-polish-toggle-item">
                        <span>人声母带 & BGM 闪避（-14 LUFS）</span>
                        <Switch
                          size="small"
                          checked={polishDraft.audioMastering}
                          disabled={active || polishing}
                          onChange={(audioMastering) =>
                            setPolishDraft((prev) => ({ ...prev, audioMastering }))
                          }
                        />
                      </label>
                      <label className="wf-polish-toggle-item">
                        <span>画质去噪锐化精修</span>
                        <Switch
                          size="small"
                          checked={polishDraft.visualPolish}
                          disabled={active || polishing}
                          onChange={(visualPolish) =>
                            setPolishDraft((prev) => ({ ...prev, visualPolish }))
                          }
                        />
                      </label>
                      <label className="wf-polish-toggle-item">
                        <span>60fps 丝滑高帧率</span>
                        <Switch
                          size="small"
                          checked={polishDraft.smoothFps === 60}
                          disabled={active || polishing}
                          onChange={(v) =>
                            setPolishDraft((prev) => ({ ...prev, smoothFps: v ? 60 : 30 }))
                          }
                        />
                      </label>
                    </div>
                    <Select<WorkflowPolishColorGrade>
                      size="small"
                      value={polishDraft.colorGrade}
                      disabled={active || polishing}
                      options={[
                        { value: "cinema_oriental", label: "调色：东方电影质感" },
                        { value: "luxury_clean", label: "调色：高定通透洁净" },
                        { value: "douyin_vivid", label: "调色：抖音鲜明吸睛" },
                        { value: "film_kodak", label: "调色：复古柯达胶片" },
                        { value: "keep", label: "调色：保留原片色调" },
                      ]}
                      onChange={(colorGrade) =>
                        setPolishDraft((prev) => ({ ...prev, colorGrade }))
                      }
                    />
                    <Space orientation="vertical" size={6} style={{ width: "100%" }}>
                      <Button
                        type="primary"
                        size="small"
                        block
                        icon={<ThunderboltOutlined />}
                        loading={polishing}
                        disabled={active || !shots.length}
                        onClick={() => void applyCommercialPolish(undefined, true)}
                      >
                        应用商业精修（导出成片自动生效）
                      </Button>
                      <Button
                        size="small"
                        block
                        icon={<ControlOutlined />}
                        href="/my-workspace?assistant=cli"
                      >
                        本机 GPU 旗舰精修（xuti video polish）
                      </Button>
                    </Space>
                    <span className="wf-muted" style={{ fontSize: 11, lineHeight: 1.45 }}>
                      本机 GPU 端自动探测 Real-ESRGAN 超分 / RIFE 补帧 / DeepFilterNet 降噪 / 切点检测，原件只读保护
                    </span>
                  </div>

                  <div className="wf-section-card">
                    <div className="wf-section-card-head">
                      <span>专业剪辑工程导出</span>
                    </div>
                    <Space orientation="vertical" size={8} style={{ width: "100%" }}>
                      <Button
                        size="small"
                        block
                        type="primary"
                        icon={<DownloadOutlined />}
                        disabled={!shots.length}
                        href={`/api/v1/aigc${basePath}/${encodeURIComponent(draft.id)}/jianying-draft?download=1`}
                      >
                        导出剪映草稿 (.zip)
                      </Button>
                      <Button
                        size="small"
                        block
                        icon={<DownloadOutlined />}
                        disabled={!shots.length}
                        href={`/api/v1/aigc${basePath}/${encodeURIComponent(draft.id)}/ae-script?download=1`}
                      >
                        导出 AE 自动化脚本 (.jsx)
                      </Button>
                      <span className="wf-muted" style={{ fontSize: 12 }}>
                        含视频主轨、独立情绪配音轨（附真实 MP3）、短句字幕轨、花字轨与 OTIO 时间线清单
                      </span>
                    </Space>
                  </div>

                  {shots.length > 0 && (
                    <details className="wf-section-card">
                      <summary style={{ cursor: "pointer", fontSize: 12, fontWeight: 600 }}>
                        查看当前后期剪辑代码蓝图（JSON）
                      </summary>
                      <pre className="wf-code-preview">
                        {JSON.stringify(
                          shots.map((s) => ({
                            id: s.id,
                            durationSec: s.durationSec,
                            postEdit: s.postEdit || defaultShotPostEdit,
                          })),
                          null,
                          2,
                        )}
                      </pre>
                    </details>
                  )}
                </>
              )
            )}

            {/* 标签 6：CozyClay 三维预演 */}
            {libTab === "previs" && (
              !draft ? (
                <Alert
                  type="info"
                  showIcon
                  title="请先创建或打开工作流后再进入 CozyClay 三维预演"
                />
              ) : (
                <CozyClayPrevisPanel
                  workflow={draft}
                  cozyclayBaseUrl={catalog?.cozyclayBaseUrl || ""}
                  depthConfigured={catalog?.depthConfigured ?? true}
                  runninghubDepthConfigured={catalog?.runninghubDepthConfigured}
                  depthEngine={catalog?.depthEngine}
                  disabled={active || advancing}
                  onUpdated={(updated) => {
                    setDraft(updated);
                    setDirty(false);
                  }}
                  onPreviewGreybox={(sid) => {
                    selectShot(sid);
                    setPreviewSource("greybox");
                  }}
                  onSkip={() => void advance("skip_previs")}
                  onStartProduce={() => void advance("produce")}
                />
              )
            )}
            </div>
          )}
        </aside>

        {/* 左-中垂直拖动手柄 */}
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label="调整左侧面板宽度"
          title="拖动调整左侧面板宽度，双击恢复默认"
          className={`wf-resizer-v${resizingAxis === "left" ? " is-active" : ""}`}
          onPointerDown={(e) => startResize("left", e)}
          onDoubleClick={() =>
            setLayout((prev) => ({ ...prev, leftWidth: DEFAULT_LEFT_WIDTH }))
          }
        />

        {/* 中上面板：播放器与实时预览舞台 */}
        <section className="wf-pane wf-pane-player" aria-label="播放器预览区">
          <div className="wf-pane-head">
            <span className="wf-pane-head-title">
              <PlayCircleOutlined />
              {previewMedia.label}
            </span>
            {draft && (
              <Segmented<PreviewSource>
                size="small"
                value={previewSource}
                options={[
                  { value: "auto", label: "智能" },
                  { value: "final", label: "成片" },
                  { value: "shot_clip", label: "分镜" },
                  { value: "greybox", label: "灰模" },
                  { value: "storyboard", label: "分镜图" },
                  { value: "reference", label: "原片" },
                ]}
                onChange={setPreviewSource}
              />
            )}
          </div>

          <div className="wf-player-stage" ref={stageRef}>
            {previewMedia.kind === "video" || previewMedia.kind === "image" ? (() => {
              const displayPosX = subtitleDragPos?.x ?? activePostEdit.subtitlePosX ?? 0.5;
              const displayPosY = subtitleDragPos?.y ?? activePostEdit.subtitlePosY ?? 0.78;
              const subtitleText = previewMedia.subtitle
                ? activeSubtitleCue?.text || ""
                : "";
              return (
                <div className="wf-player-frame" ref={playerFrameRef}>
                  {previewMedia.kind === "video" ? (
                    <video
                      ref={videoRef}
                      key={previewMedia.src}
                      className="wf-player-media"
                      style={{ filter: previewCssFilter }}
                      src={previewMedia.src}
                      muted={Boolean(previewMedia.isShotPreview && selectedShot?.audioMuted)}
                      controls
                      playsInline
                      preload="auto"
                      onLoadedMetadata={measureMediaContentRect}
                      onTimeUpdate={(e) => setPlayerTimeSec(e.currentTarget.currentTime)}
                      onSeeked={(e) => {
                        const t = e.currentTarget.currentTime;
                        setPlayerTimeSec(t);
                        if (shotAudioRef.current && previewMedia.isShotPreview && selectedShot?.audioUrl) {
                          shotAudioRef.current.currentTime = t;
                        }
                      }}
                      onPlay={() => {
                        setIsPlaying(true);
                        if (shotAudioRef.current && previewMedia.isShotPreview && selectedShot?.audioUrl) {
                          shotAudioRef.current.currentTime = videoRef.current?.currentTime || 0;
                          void shotAudioRef.current.play().catch(() => {});
                        }
                      }}
                      onPause={() => {
                        setIsPlaying(false);
                        shotAudioRef.current?.pause();
                      }}
                      onEnded={() => {
                        setIsPlaying(false);
                        if (shotAudioRef.current) {
                          shotAudioRef.current.pause();
                          shotAudioRef.current.currentTime = 0;
                        }
                      }}
                    />
                  ) : (
                    <img
                      ref={imgRef}
                      className="wf-player-media"
                      style={{ filter: previewCssFilter }}
                      src={previewMedia.src}
                      alt={previewMedia.label}
                      onLoad={measureMediaContentRect}
                    />
                  )}
                  {previewMedia.isShotPreview && selectedShot?.audioUrl && (
                    <audio
                      ref={shotAudioRef}
                      src={selectedShot.audioUrl}
                      preload="auto"
                      style={{ display: "none" }}
                    />
                  )}
                  <div
                    className="wf-player-overlay-layer"
                    style={
                      mediaRect
                        ? {
                            left: mediaRect.left,
                            top: mediaRect.top,
                            width: mediaRect.width,
                            height: mediaRect.height,
                          }
                        : { inset: 0 }
                    }
                  >
                    {subtitleDragPos?.snappedX && (
                      <div className="wf-player-center-guide" aria-hidden="true" />
                    )}
                    {activePostEdit.titleOverlay && (
                      <div className="wf-player-title-overlay">
                        {activePostEdit.titleOverlay}
                      </div>
                    )}
                    {subtitleText && (
                      <div
                        className={`wf-player-subtitle is-${activePostEdit.subtitleStyle}${subtitleDragPos ? " is-dragging" : ""}`}
                        style={{
                          left: `${displayPosX * 100}%`,
                          top: `${displayPosY * 100}%`,
                          bottom: "auto",
                          transform: "translate(-50%, -50%)",
                        }}
                        title="按住可自由拖动摆放字幕位置"
                        onPointerDown={startDragSubtitle}
                      >
                        {subtitleText}
                        {subtitleDragPos && (
                          <span className="wf-player-subtitle-coord">
                            X {Math.round(displayPosX * 100)}% · Y {Math.round(displayPosY * 100)}%
                          </span>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              );
            })() : (
              <div className="wf-player-empty">
                <VideoCameraOutlined />
                <div>
                  <strong>{draft ? "暂无预览素材" : "爆款复刻集成工作台"}</strong>
                </div>
                {draft && !shots.length && (
                  <Button
                    size="small"
                    type="primary"
                    loading={advancing}
                    disabled={active}
                    onClick={() => void advance(draft.referenceVideoUrl ? "deconstruct" : "script")}
                  >
                    {draft.referenceVideoUrl ? "立即执行逆向拆解" : "立即生成分镜脚本"}
                  </Button>
                )}
              </div>
            )}
          </div>

          <div className="wf-player-controls">
            <span className="wf-timecode">
              {formatTimecode(selectedShotOffsetSec)} /{" "}
              {formatTimecode(totalDurationSec || draft?.assetsConfig.targetDurationSec || 0)}
            </span>
            <Space size={4}>
              <Tooltip title="上一分镜">
                <Button
                  size="small"
                  type="text"
                  icon={<StepBackwardOutlined />}
                  disabled={!shots.length || selectedShotIndex <= 0}
                  onClick={() => {
                    if (selectedShotIndex > 0) selectShot(shots[selectedShotIndex - 1].id);
                  }}
                />
              </Tooltip>
              <Button
                size="small"
                type="text"
                icon={isPlaying ? <PauseCircleOutlined /> : <PlayCircleOutlined />}
                disabled={previewMedia.kind === "empty"}
                onClick={togglePlayback}
              />
              <Tooltip title="下一分镜">
                <Button
                  size="small"
                  type="text"
                  icon={<StepForwardOutlined />}
                  disabled={!shots.length || selectedShotIndex < 0 || selectedShotIndex >= shots.length - 1}
                  onClick={() => {
                    if (selectedShotIndex >= 0 && selectedShotIndex < shots.length - 1) {
                      selectShot(shots[selectedShotIndex + 1].id);
                    }
                  }}
                />
              </Tooltip>
            </Space>
            <Space size={6}>
              <Tag style={{ margin: 0 }}>{draft?.assetsConfig.aspectRatio || "9:16"}</Tag>
              <Tooltip title="全屏预览">
                <Button
                  size="small"
                  type="text"
                  icon={<ExpandOutlined />}
                  disabled={previewMedia.kind === "empty"}
                  onClick={requestFullscreen}
                />
              </Tooltip>
            </Space>
          </div>
        </section>

        {/* 中-右垂直拖动手柄 */}
        {(studioViewMode === "pro" || inspectorTab === "shot") && (
        <>
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label="调整右侧参数面板宽度"
          title="拖动调整右侧参数面板宽度，双击恢复默认"
          className={`wf-resizer-v${resizingAxis === "right" ? " is-active" : ""}`}
          onPointerDown={(e) => startResize("right", e)}
          onDoubleClick={() =>
            setLayout((prev) => ({ ...prev, rightWidth: DEFAULT_RIGHT_WIDTH }))
          }
        />

        {/* 右上面板：草稿参数 / 分镜参数检查器 */}
        <aside className="wf-pane wf-pane-inspector" aria-label="参数检查器">
          <div className="wf-pane-head">
            <span>{inspectorTab === "shot" && selectedShot ? `分镜参数 · ${selectedShot.id}` : "草稿参数"}</span>
            {draft && (
              <Segmented<InspectorTab>
                size="small"
                value={inspectorTab}
                options={[
                  { value: "draft", label: "草稿" },
                  { value: "shot", label: "分镜", disabled: !selectedShot },
                ]}
                onChange={setInspectorTab}
              />
            )}
          </div>

          <div className="wf-pane-scroll">
            {!draft ? (
              <>
                <div className="wf-prop-row">
                  <span className="wf-prop-label">工作台状态</span>
                  <span className="wf-prop-value">待新建 / 待导入</span>
                </div>
                <div className="wf-prop-row">
                  <span className="wf-prop-label">默认运行模式</span>
                  <span className="wf-prop-value">人工介入</span>
                </div>
                <div className="wf-prop-row">
                  <span className="wf-prop-label">默认画幅比例</span>
                  <span className="wf-prop-value">跟随视频源（默认 9:16）</span>
                </div>
                <div className="wf-prop-row">
                  <span className="wf-prop-label">拆解 / 脚本模型</span>
                  <span
                    className="wf-prop-value"
                    title={catalog?.defaults?.scriptModel}
                  >
                    {formatDefaultModelName(
                      catalog?.defaults?.scriptModel,
                      catalog?.scriptModels,
                    )}
                  </span>
                </div>
                <div className="wf-prop-row">
                  <span className="wf-prop-label">分镜图模型</span>
                  <span
                    className="wf-prop-value"
                    title={catalog?.defaults?.storyboardImageModel}
                  >
                    {formatDefaultModelName(
                      catalog?.defaults?.storyboardImageModel,
                      catalog?.imageModels,
                    )}
                  </span>
                </div>
                <div className="wf-prop-row">
                  <span className="wf-prop-label">默认视频模型</span>
                  <span
                    className="wf-prop-value"
                    title={catalog?.defaults?.videoModel}
                  >
                    {formatDefaultModelName(
                      catalog?.defaults?.videoModel,
                      catalog?.videoModels,
                    )}
                  </span>
                </div>
              </>
            ) : inspectorTab === "shot" && selectedShot ? (
              <>
                <div className="wf-prop-row">
                  <span className="wf-prop-label">分镜状态</span>
                  <Tag
                    style={{ margin: 0, width: "fit-content" }}
                    color={
                      selectedShot.status === "completed"
                        ? "success"
                        : selectedShot.status === "failed"
                          ? "error"
                          : selectedShot.status === "producing"
                            ? "processing"
                            : "default"
                    }
                  >
                    {selectedShot.status}
                  </Tag>
                </div>
                <div className="wf-prop-row">
                  <span className="wf-prop-label">分镜标题</span>
                  <Input
                    size="small"
                    value={selectedShot.title}
                    disabled={active}
                    onChange={(e) =>
                      patchShot(selectedShot.id, (s) => ({ ...s, title: e.target.value }))
                    }
                  />
                </div>
                <div className="wf-prop-row">
                  <span className="wf-prop-label">镜头类型</span>
                  <Select<WorkflowShot["type"]>
                    size="small"
                    value={selectedShot.type}
                    disabled={active}
                    options={Object.entries(shotTypeLabels).map(([value, label]) => ({
                      value,
                      label,
                    }))}
                    onChange={(type) =>
                      patchShot(selectedShot.id, (s) => ({ ...s, type }))
                    }
                  />
                </div>
                <div className="wf-prop-row">
                  <span className="wf-prop-label">出镜数字人</span>
                  <Select
                    size="small"
                    allowClear
                    placeholder="从角色库选择出镜数字人"
                    value={selectedShot.characterId}
                    disabled={active}
                    options={(catalog?.characters || []).map((c) => ({
                      value: c.id,
                      label: `${c.name}${c.voiceName ? ` · ${c.voiceName}` : ""}`,
                    }))}
                    onChange={(characterId) => {
                      const picked = (catalog?.characters || []).find(
                        (c) => c.id === characterId,
                      );
                      patchShot(selectedShot.id, (s) => ({
                        ...s,
                        characterId: characterId || undefined,
                        characterNames: picked ? [picked.name] : s.characterNames,
                      }));
                    }}
                  />
                </div>
                <div className="wf-prop-row">
                  <span className="wf-prop-label">出镜视角</span>
                  <Select<WorkflowCharacterAngle>
                    size="small"
                    value={selectedShot.characterAngle || "auto"}
                    disabled={active}
                    options={Object.entries(characterAngleLabels).map(
                      ([value, label]) => ({ value, label }),
                    )}
                    onChange={(characterAngle) =>
                      patchShot(selectedShot.id, (s) => ({ ...s, characterAngle }))
                    }
                  />
                </div>
                <div className="wf-prop-row">
                  <span className="wf-prop-label">分镜时长</span>
                  <InputNumber
                    size="small"
                    style={{ width: "100%" }}
                    min={2}
                    max={20}
                    suffix="秒"
                    value={selectedShot.durationSec}
                    disabled={active}
                    onChange={(v) =>
                      patchShot(selectedShot.id, (s) => ({
                        ...s,
                        durationSec: Number(v) || 5,
                      }))
                    }
                  />
                </div>
                <div className="wf-prop-row wf-prop-row-top">
                  <span className="wf-prop-label">口播台词</span>
                  <Input.TextArea
                    rows={3}
                    value={selectedShot.caption}
                    disabled={active}
                    onChange={(e) =>
                      patchShot(selectedShot.id, (s) => ({ ...s, caption: e.target.value }))
                    }
                  />
                </div>
                <div className="wf-prop-row">
                  <span className="wf-prop-label">机位景别</span>
                  <Input
                    size="small"
                    value={selectedShot.camera}
                    disabled={active}
                    onChange={(e) =>
                      patchShot(selectedShot.id, (s) => ({ ...s, camera: e.target.value }))
                    }
                  />
                </div>
                <div className="wf-prop-row wf-prop-row-top">
                  <span className="wf-prop-label">动作 / 道具</span>
                  <Input.TextArea
                    rows={2}
                    value={selectedShot.action}
                    disabled={active}
                    onChange={(e) =>
                      patchShot(selectedShot.id, (s) => ({ ...s, action: e.target.value }))
                    }
                  />
                </div>
                {selectedShot.type !== "product_insert" && (() => {
                  const shotVideoModelId = safeVideoModelValue(
                    selectedShot.videoModelOverride || draft.modelConfig.videoModel,
                  );
                  const shotVideoModel = configuredVideoModels.find(
                    (m) => m.id === shotVideoModelId,
                  );
                  const supportsRefVideo = Boolean(
                    shotVideoModel?.materialSpec?.supportsReferenceVideo,
                  );
                  const supportsRefAudio = Boolean(
                    shotVideoModel?.materialSpec?.supportsReferenceAudio,
                  );
                  return (
                    <>
                      <div className="wf-prop-row">
                        <span className="wf-prop-label">单镜视频模型</span>
                        <Select
                          size="small"
                          allowClear
                          placeholder="沿用默认视频模型"
                          value={shotVideoModelId}
                          disabled={active || configuredVideoModels.length === 0}
                          options={configuredVideoModels.map((m) => ({
                            value: m.id,
                            label: m.label,
                          }))}
                          onChange={(val) =>
                            patchShot(selectedShot.id, (s) => ({
                              ...s,
                              videoModelOverride: val || undefined,
                            }))
                          }
                        />
                      </div>
                      {(supportsRefVideo || supportsRefAudio) && (
                        <div className="wf-prop-row wf-prop-row-top">
                          <span className="wf-prop-label">音视频参考</span>
                          <div className="wf-ref-media-box">
                            {supportsRefVideo && (
                              <div className="wf-ref-media-row">
                                {selectedShot.referenceVideoAssetId ? (
                                  <div className="wf-ref-media-status">
                                    <span className="wf-muted">
                                      参考视频：{selectedShot.referenceVideoLabel || "已上传"}
                                    </span>
                                    <Button
                                      size="small"
                                      type="link"
                                      danger
                                      style={{ padding: 0, height: "auto", fontSize: 11 }}
                                      disabled={active}
                                      onClick={() =>
                                        patchShot(selectedShot.id, (s) => ({
                                          ...s,
                                          referenceVideoAssetId: undefined,
                                          referenceVideoLabel: undefined,
                                        }))
                                      }
                                    >
                                      清除
                                    </Button>
                                  </div>
                                ) : selectedShot.greyboxAssetId ? (
                                  <Checkbox
                                    checked={selectedShot.useGreyboxAsVideoRef !== false}
                                    disabled={active}
                                    onChange={(e) =>
                                      patchShot(selectedShot.id, (s) => ({
                                        ...s,
                                        useGreyboxAsVideoRef: e.target.checked,
                                      }))
                                    }
                                  >
                                    带入深度灰模作动作参考
                                  </Checkbox>
                                ) : (
                                  <span className="wf-muted">
                                    参考视频：可选，用于运镜/动作复刻
                                  </span>
                                )}
                                <label className="wf-file-btn wf-file-btn-sm">
                                  <UploadOutlined /> 上传参考视频
                                  <input
                                    type="file"
                                    accept="video/mp4,video/quicktime,.mp4,.mov"
                                    disabled={active}
                                    onChange={(e) => {
                                      const f = e.target.files?.[0];
                                      e.target.value = "";
                                      if (f) void uploadAsset("shotRefVideo", f, selectedShot.id);
                                    }}
                                  />
                                </label>
                              </div>
                            )}
                            {supportsRefAudio && (
                              <div className="wf-ref-media-row">
                                {selectedShot.audioAssetId ? (
                                  <Checkbox
                                    checked={Boolean(selectedShot.useAudioAsVideoRef)}
                                    disabled={active}
                                    onChange={(e) =>
                                      patchShot(selectedShot.id, (s) => ({
                                        ...s,
                                        useAudioAsVideoRef: e.target.checked,
                                      }))
                                    }
                                  >
                                    同步参考配音轨（{selectedShot.audioLabel || "已绑定音频"}）
                                  </Checkbox>
                                ) : (
                                  <span className="wf-muted">
                                    参考音频：可选，用于口型/节奏/音色参考
                                  </span>
                                )}
                                <Space wrap size={4}>
                                  <Button
                                    size="small"
                                    icon={<AudioOutlined />}
                                    disabled={active}
                                    onClick={() => setAudioModalShotId(selectedShot.id)}
                                  >
                                    {selectedShot.audioAssetId ? "音频库" : "从音频库选"}
                                  </Button>
                                  <label className="wf-file-btn wf-file-btn-sm">
                                    <UploadOutlined /> 上传参考音频
                                    <input
                                      type="file"
                                      accept="audio/mpeg,audio/wav,.mp3,.wav"
                                      disabled={active}
                                      onChange={(e) => {
                                        const f = e.target.files?.[0];
                                        e.target.value = "";
                                        if (f) void uploadAsset("shotRefAudio", f, selectedShot.id);
                                      }}
                                    />
                                  </label>
                                </Space>
                              </div>
                            )}
                            <span className="wf-ref-media-tip">
                              无需手写 @视频1/@音频1，点「仅重生成此镜」自动传给模型
                            </span>
                          </div>
                        </div>
                      )}
                    </>
                  );
                })()}
                <div className="wf-prop-row">
                  <span className="wf-prop-label">镜头转场</span>
                  <Select<WorkflowTransition>
                    size="small"
                    value={selectedShot.postEdit?.transition || "none"}
                    disabled={active || selectedShotIndex === 0}
                    options={Object.entries(transitionLabels).map(([value, label]) => ({
                      value,
                      label,
                    }))}
                    onChange={(transition) =>
                      patchShotPostEdit(selectedShot.id, { transition })
                    }
                  />
                </div>
                <div className="wf-prop-row">
                  <span className="wf-prop-label">色彩滤镜</span>
                  <Select<WorkflowFilter>
                    size="small"
                    value={selectedShot.postEdit?.filter || "none"}
                    disabled={active}
                    options={Object.entries(filterLabels).map(([value, label]) => ({
                      value,
                      label,
                    }))}
                    onChange={(filter) =>
                      patchShotPostEdit(selectedShot.id, { filter })
                    }
                  />
                </div>
                <div className="wf-prop-row">
                  <span className="wf-prop-label">画面特效</span>
                  <Select<WorkflowEffect>
                    size="small"
                    value={selectedShot.postEdit?.effect || "none"}
                    disabled={active}
                    options={Object.entries(effectLabels).map(([value, label]) => ({
                      value,
                      label,
                    }))}
                    onChange={(effect) =>
                      patchShotPostEdit(selectedShot.id, { effect })
                    }
                  />
                </div>
                <div className="wf-prop-row">
                  <span className="wf-prop-label">运镜动画</span>
                  <Select<WorkflowMotion>
                    size="small"
                    value={selectedShot.postEdit?.motion || "none"}
                    disabled={active}
                    options={Object.entries(motionLabels).map(([value, label]) => ({
                      value,
                      label,
                    }))}
                    onChange={(motion) =>
                      patchShotPostEdit(selectedShot.id, { motion })
                    }
                  />
                </div>
                <div className="wf-prop-row">
                  <span className="wf-prop-label">动态字幕</span>
                  <Select<WorkflowSubtitleStyle>
                    size="small"
                    value={selectedShot.postEdit?.subtitleStyle || "classic"}
                    disabled={active}
                    options={Object.entries(subtitleStyleLabels).map(([value, label]) => ({
                      value,
                      label,
                    }))}
                    onChange={(subtitleStyle) =>
                      patchShotPostEdit(selectedShot.id, { subtitleStyle })
                    }
                  />
                </div>
                <div className="wf-prop-row">
                  <span className="wf-prop-label">每句字数</span>
                  <Select<number>
                    size="small"
                    value={selectedShot.postEdit?.subtitleMaxChars ?? 12}
                    disabled={active}
                    options={[
                      { value: 8, label: "8 字/句（超短快节奏）" },
                      { value: 10, label: "10 字/句（短句推荐）" },
                      { value: 12, label: "12 字/句（默认均衡）" },
                      { value: 14, label: "14 字/句（标准字幕）" },
                      { value: 16, label: "16 字/句（较长句子）" },
                    ]}
                    onChange={(subtitleMaxChars) =>
                      patchShotPostEdit(selectedShot.id, { subtitleMaxChars })
                    }
                  />
                </div>
                <div className="wf-prop-row wf-prop-row-top">
                  <span className="wf-prop-label">字幕位置</span>
                  <Space direction="vertical" size={4} style={{ width: "100%" }}>
                    <span className="wf-muted" style={{ fontSize: 11 }}>
                      X {Math.round((selectedShot.postEdit?.subtitlePosX ?? 0.5) * 100)}% · Y{" "}
                      {Math.round((selectedShot.postEdit?.subtitlePosY ?? 0.78) * 100)}%（可在画面中直接拖拽）
                    </span>
                    <Space wrap size={4}>
                      <Button
                        size="small"
                        disabled={active}
                        onClick={() =>
                          applySubtitlePosToAll(
                            selectedShot.postEdit?.subtitlePosX ?? 0.5,
                            selectedShot.postEdit?.subtitlePosY ?? 0.78,
                          )
                        }
                      >
                        应用全镜
                      </Button>
                      <Button
                        size="small"
                        disabled={active}
                        onClick={() =>
                          patchShotPostEdit(selectedShot.id, {
                            subtitlePosX: 0.5,
                            subtitlePosY: 0.78,
                          })
                        }
                      >
                        恢复默认
                      </Button>
                    </Space>
                  </Space>
                </div>
                <div className="wf-prop-row wf-prop-row-top">
                  <span className="wf-prop-label">配音与原声</span>
                  <Space direction="vertical" size={4} style={{ width: "100%" }}>
                    <span
                      className="wf-muted"
                      style={{ fontSize: 11 }}
                      title={selectedShot.audioInstruction || undefined}
                    >
                      {selectedShot.audioLabel ||
                        (selectedShot.audioUrl ? "已绑定配音" : "尚未绑定独立配音")}
                      {selectedShot.audioEmotionLabel
                        ? ` · ${selectedShot.audioEmotionLabel}${selectedShot.audioRate ? ` ${selectedShot.audioRate}x` : ""}`
                        : ""}
                      {selectedShot.audioMuted ? " · 原声已静音" : ""}
                    </span>
                    <Space wrap size={4}>
                      <Button
                        size="small"
                        icon={<ScissorOutlined />}
                        loading={detachingShotId === selectedShot.id}
                        disabled={
                          active ||
                          (!selectedShot.clipUrl && !draft.referenceVideoUrl)
                        }
                        onClick={() => void detachShotAudio(selectedShot.id)}
                      >
                        分离音频
                      </Button>
                      <Button
                        size="small"
                        icon={<AudioOutlined />}
                        disabled={active}
                        onClick={() => setAudioModalShotId(selectedShot.id)}
                      >
                        音频库
                      </Button>
                      <Button
                        size="small"
                        icon={
                          selectedShot.audioMuted ? (
                            <AudioMutedOutlined />
                          ) : (
                            <SoundOutlined />
                          )
                        }
                        disabled={active}
                        onClick={() =>
                          patchShot(selectedShot.id, (s) => ({
                            ...s,
                            audioMuted: !s.audioMuted,
                          }))
                        }
                      >
                        {selectedShot.audioMuted ? "开启原声" : "静音原声"}
                      </Button>
                      {selectedShot.audioUrl && (
                        <Button
                          size="small"
                          danger
                          disabled={active}
                          onClick={() => void clearShotAudio(selectedShot.id)}
                        >
                          清除配音
                        </Button>
                      )}
                    </Space>
                  </Space>
                </div>
                <div className="wf-prop-row">
                  <span className="wf-prop-label">顶部花字</span>
                  <Input
                    size="small"
                    maxLength={24}
                    placeholder="可选，如：显瘦神裤"
                    value={selectedShot.postEdit?.titleOverlay || ""}
                    disabled={active}
                    onChange={(e) =>
                      patchShotPostEdit(selectedShot.id, {
                        titleOverlay: e.target.value,
                      })
                    }
                  />
                </div>
                {selectedShot.error && (
                  <Alert type="warning" showIcon title={selectedShot.error} />
                )}
                <Space wrap style={{ marginTop: 4 }}>
                  <Button
                    size="small"
                    icon={<ReloadOutlined />}
                    disabled={active}
                    onClick={() => {
                      if (selectedShot.storyboardUrl) {
                        modal.confirm({
                          title: `确认重绘 ${selectedShot.id} 分镜图？`,
                          content: "将仅重新绘制当前分镜的分镜图，不影响其他分镜。",
                          okText: "确认重绘",
                          cancelText: "取消",
                          onOk: () => void regenerateShot(selectedShot.id, "storyboard"),
                        });
                      } else {
                        void regenerateShot(selectedShot.id, "storyboard");
                      }
                    }}
                  >
                    重绘分镜图
                  </Button>
                  <label className="wf-file-btn wf-file-btn-sm">
                    <UploadOutlined /> 替换图
                    <input
                      type="file"
                      accept="image/*"
                      disabled={active}
                      onChange={(e) => {
                        const f = e.target.files?.[0];
                        e.target.value = "";
                        if (f) void uploadAsset("storyboard", f, selectedShot.id);
                      }}
                    />
                  </label>
                  <Button
                    size="small"
                    type="primary"
                    icon={<VideoCameraOutlined />}
                    disabled={active}
                    onClick={() => {
                      const targetModelId = safeVideoModelValue(
                        selectedShot.videoModelOverride || draft.modelConfig.videoModel,
                      );
                      const targetModelLabel =
                        configuredVideoModels.find((m) => m.id === targetModelId)?.label ||
                        targetModelId ||
                        "默认模型";
                      if (selectedShot.clipUrl) {
                        modal.confirm({
                          title: `仅重生成 ${selectedShot.id} 视频？`,
                          content: `将使用「${targetModelLabel}」仅重新生成当前分镜，其他已完成分镜不会重算、不会重复计费。`,
                          okText: "确认重生成此镜",
                          cancelText: "取消",
                          onOk: () => void regenerateShot(selectedShot.id, "clip"),
                        });
                      } else {
                        void regenerateShot(selectedShot.id, "clip");
                      }
                    }}
                  >
                    仅重生成此镜
                  </Button>
                </Space>
              </>
            ) : (
              <>
                <div className="wf-prop-row">
                  <span className="wf-prop-label">草稿名称</span>
                  <span className="wf-prop-value">{draft.title}</span>
                </div>
                <div className="wf-prop-row">
                  <span className="wf-prop-label">当前阶段</span>
                  <span className="wf-prop-value">{stageLabels[draft.stage]}</span>
                </div>
                <div className="wf-prop-row">
                  <span className="wf-prop-label">画幅比例</span>
                  <div style={{ display: "flex", flexDirection: "column", gap: 4, minWidth: 0 }}>
                    <Select
                      size="small"
                      aria-label="画幅比例"
                      style={{ width: "100%" }}
                      value={draft.assetsConfig.aspectRatio || "9:16"}
                      disabled={active}
                      options={[
                        { value: "9:16", label: "9:16 竖屏" },
                        { value: "16:9", label: "16:9 横屏" },
                        { value: "3:4", label: "3:4 竖版" },
                        { value: "4:3", label: "4:3 横版" },
                        { value: "1:1", label: "1:1 方形" },
                      ]}
                      onChange={(aspectRatio) =>
                        patchDraft((cur) => ({
                          ...cur,
                          assetsConfig: {
                            ...cur.assetsConfig,
                            aspectRatio,
                            aspectRatioCustom: true,
                          },
                        }))
                      }
                    />
                    {draft.assetsConfig.sourceVideoMeta?.aspectRatio && (
                      <div
                        className="wf-muted"
                        style={{
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "space-between",
                          gap: 6,
                        }}
                      >
                        <span>
                          {draft.assetsConfig.aspectRatioCustom &&
                          draft.assetsConfig.aspectRatio !==
                            draft.assetsConfig.sourceVideoMeta.aspectRatio
                            ? "已自定义"
                            : `源视频 · ${draft.assetsConfig.sourceVideoMeta.aspectRatio}${
                                draft.assetsConfig.sourceVideoMeta.width &&
                                draft.assetsConfig.sourceVideoMeta.height
                                  ? ` (${draft.assetsConfig.sourceVideoMeta.width}×${draft.assetsConfig.sourceVideoMeta.height})`
                                  : ""
                              }`}
                        </span>
                        {draft.assetsConfig.aspectRatioCustom &&
                          draft.assetsConfig.aspectRatio !==
                            draft.assetsConfig.sourceVideoMeta.aspectRatio && (
                            <Button
                              type="link"
                              size="small"
                              style={{ padding: 0, height: "auto", fontSize: 12 }}
                              disabled={active}
                              onClick={() =>
                                patchDraft((cur) => ({
                                  ...cur,
                                  assetsConfig: {
                                    ...cur.assetsConfig,
                                    aspectRatio:
                                      cur.assetsConfig.sourceVideoMeta!.aspectRatio!,
                                    aspectRatioCustom: false,
                                  },
                                }))
                              }
                            >
                              恢复 ({draft.assetsConfig.sourceVideoMeta.aspectRatio})
                            </Button>
                          )}
                      </div>
                    )}
                  </div>
                </div>
                <div className="wf-prop-row">
                  <span className="wf-prop-label">目标时长</span>
                  <div style={{ display: "flex", flexDirection: "column", gap: 4, minWidth: 0 }}>
                    <InputNumber
                      size="small"
                      aria-label="目标时长"
                      style={{ width: "100%" }}
                      min={3}
                      max={300}
                      suffix="秒"
                      value={draft.assetsConfig.targetDurationSec}
                      disabled={active}
                      onChange={(v) =>
                        patchDraft((cur) => ({
                          ...cur,
                          assetsConfig: {
                            ...cur.assetsConfig,
                            targetDurationSec: Number(v) || 20,
                            targetDurationCustom: true,
                          },
                        }))
                      }
                    />
                    {(() => {
                      const sourceDur = normalizeWorkflowDurationSec(
                        draft.assetsConfig.sourceVideoMeta?.durationSec,
                      );
                      if (!sourceDur) return null;
                      const isCustomDiff =
                        Boolean(draft.assetsConfig.targetDurationCustom) &&
                        draft.assetsConfig.targetDurationSec !== sourceDur;
                      return (
                        <div
                          className="wf-muted"
                          style={{
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "space-between",
                            gap: 6,
                          }}
                        >
                          <span>
                            {isCustomDiff ? "已自定义" : `源视频 · ${sourceDur}s`}
                          </span>
                          {isCustomDiff && (
                            <Button
                              type="link"
                              size="small"
                              style={{ padding: 0, height: "auto", fontSize: 12 }}
                              disabled={active}
                              onClick={() =>
                                patchDraft((cur) => ({
                                  ...cur,
                                  assetsConfig: {
                                    ...cur.assetsConfig,
                                    targetDurationSec: sourceDur,
                                    targetDurationCustom: false,
                                  },
                                }))
                              }
                            >
                              恢复 ({sourceDur}s)
                            </Button>
                          )}
                        </div>
                      );
                    })()}
                  </div>
                </div>
                <div className="wf-prop-row">
                  <span className="wf-prop-label">配音预算上限</span>
                  <InputNumber
                    size="small"
                    style={{ width: "100%" }}
                    min={0.1}
                    max={50}
                    step={0.5}
                    suffix="元"
                    value={draft.maxSpeechCny ?? 5}
                    disabled={active}
                    onChange={(v) =>
                      patchDraft((cur) => ({
                        ...cur,
                        maxSpeechCny: v == null ? undefined : Number(v),
                      }))
                    }
                  />
                </div>
                <div className="wf-prop-row">
                  <span className="wf-prop-label">预演前暂停</span>
                  <Switch
                    size="small"
                    aria-label="预演前暂停"
                    checked={draft.assetsConfig.pauseBeforePrevis}
                    disabled={active}
                    onChange={(pauseBeforePrevis) =>
                      patchDraft((cur) => ({
                        ...cur,
                        assetsConfig: { ...cur.assetsConfig, pauseBeforePrevis },
                      }))
                    }
                  />
                </div>
                <div className="wf-prop-row wf-prop-row-top">
                  <span className="wf-prop-label">拍摄需求说明</span>
                  <Input.TextArea
                    rows={4}
                    placeholder="输入拍摄与风格需求..."
                    value={draft.assetsConfig.creativeBrief}
                    disabled={active}
                    onChange={(e) =>
                      patchDraft((cur) => ({
                        ...cur,
                        assetsConfig: {
                          ...cur.assetsConfig,
                          creativeBrief: e.target.value,
                        },
                      }))
                    }
                  />
                </div>
              </>
            )}
          </div>

          {draft && (
            <div className="wf-inspector-footer">
              <span className="wf-muted">
                {dirty ? "存在未保存修改" : `版本 r${draft.revision}`}
              </span>
              <Button
                size="small"
                type={dirty ? "primary" : "default"}
                icon={<SaveOutlined />}
                loading={saving}
                disabled={!dirty}
                onClick={() => void saveDraft()}
              >
                保存参数
              </Button>
            </div>
          )}
        </aside>
        </>
        )}
      </div>

      {/* 上-下水平拖动手柄 */}
      <div
        role="separator"
        aria-orientation="horizontal"
        aria-label="调整底部时间轴高度"
        title="拖动调整底部时间轴高度，双击恢复默认"
        className={`wf-resizer-h${resizingAxis === "timeline" ? " is-active" : ""}`}
        onPointerDown={(e) => startResize("timeline", e)}
        onDoubleClick={() =>
          setLayout((prev) => ({
            ...prev,
            timelineHeight: DEFAULT_TIMELINE_HEIGHT,
          }))
        }
      />

      {/* 3. 底部通栏：多轨分镜时间轴 */}
      <section className="wf-timeline" aria-label="多轨分镜时间轴">
        <div className="wf-tl-toolbar">
          <div className="wf-tl-tools">
            <Tooltip title="新增分镜">
              <Button
                size="small"
                type="text"
                icon={<PlusOutlined />}
                disabled={!draft || active}
                onClick={addShot}
              >
                新增分镜
              </Button>
            </Tooltip>
            <Tooltip title="前移分镜">
              <Button
                size="small"
                type="text"
                icon={<ArrowLeftOutlined />}
                disabled={!draft || active || selectedShotIndex <= 0}
                onClick={() => selectedShot && moveShot(selectedShot.id, -1)}
              />
            </Tooltip>
            <Tooltip title="后移分镜">
              <Button
                size="small"
                type="text"
                icon={<ArrowRightOutlined />}
                disabled={
                  !draft ||
                  active ||
                  selectedShotIndex < 0 ||
                  selectedShotIndex >= shots.length - 1
                }
                onClick={() => selectedShot && moveShot(selectedShot.id, 1)}
              />
            </Tooltip>
            <Tooltip title="删除选中分镜">
              <Button
                size="small"
                type="text"
                danger
                icon={<DeleteOutlined />}
                disabled={!draft || active || !selectedShot || shots.length <= 1}
                onClick={() => selectedShot && deleteShot(selectedShot.id)}
              />
            </Tooltip>
          </div>

          {/* 流水线快捷推进按钮：拆解 -> 参演配置 -> 脚本 -> 分镜图 -> 预演 -> 生成分镜 -> 合成成片 */}
          <div className="wf-tl-pipeline">
            <Button
              size="small"
              type="text"
              className="wf-tl-step-btn"
              disabled={!draft || active}
              loading={advancing}
              onClick={() => void advance("deconstruct")}
            >
              ① 拆解
            </Button>
            <Button
              size="small"
              type="text"
              className="wf-tl-step-btn"
              disabled={!draft}
              onClick={() => {
                setLibTab("cast");
                setCastSubTab("overview");
              }}
            >
              ② 参演配置
            </Button>
            <Button
              size="small"
              type="text"
              className="wf-tl-step-btn"
              disabled={!draft || active}
              loading={advancing}
              onClick={() => void advance("script")}
            >
              ③ 脚本
            </Button>
            <Button
              size="small"
              type="text"
              className="wf-tl-step-btn"
              disabled={!draft || active || !shots.length}
              loading={advancing}
              onClick={() => void advance("storyboard")}
            >
              ④ 分镜图
            </Button>
            <Button
              size="small"
              type="text"
              className="wf-tl-step-btn"
              disabled={!draft}
              onClick={() => setLibTab("previs")}
            >
              ⑤ 预演
            </Button>
            <Button
              size="small"
              type="text"
              className="wf-tl-step-btn"
              disabled={!draft || active || !shots.length}
              loading={advancing}
              onClick={() => void advance("produce")}
            >
              ⑥ 生成分镜
            </Button>
            <Button
              size="small"
              type="primary"
              className="wf-tl-step-btn"
              disabled={!draft || active || !shots.length}
              loading={advancing}
              onClick={() => void advance("render")}
            >
              ⑦ 合成成片
            </Button>
          </div>

          <div className="wf-tl-zoom">
            <span className="wf-timecode">{shots.length} 镜 · {totalDurationSec}s</span>
            <div className="wf-zoom-control">
              <button
                type="button"
                className="wf-zoom-btn"
                aria-label="缩小时间轴"
                title="缩小时间轴"
                disabled={pxPerSec <= 24}
                onClick={() => setPxPerSec((v) => Math.max(24, v - 8))}
              >
                <ZoomOutOutlined />
              </button>
              <input
                type="range"
                className="wf-zoom-slider"
                aria-label="时间轴缩放"
                min={24}
                max={72}
                value={pxPerSec}
                style={
                  {
                    "--wf-zoom-pct": `${Math.round(((pxPerSec - 24) / (72 - 24)) * 100)}%`,
                  } as CSSProperties
                }
                onChange={(e) => setPxPerSec(Number(e.target.value))}
              />
              <button
                type="button"
                className="wf-zoom-btn"
                aria-label="放大时间轴"
                title="放大时间轴"
                disabled={pxPerSec >= 72}
                onClick={() => setPxPerSec((v) => Math.min(72, v + 8))}
              >
                <ZoomInOutlined />
              </button>
            </div>
          </div>
        </div>

        <div className="wf-tl-body">
          <div className="wf-tl-headers">
            <div className="wf-tl-header-ruler">时间轴</div>
            <div className="wf-tl-track-label wf-tl-track-label-video">
              <VideoCameraOutlined /> 画面轨
            </div>
            <div className="wf-tl-track-label wf-tl-track-label-audio">
              <span className="wf-tl-label-line">
                <AudioOutlined /> 配音轨
              </span>
              {selectedShot && (
                <button
                  type="button"
                  className="wf-tl-label-btn"
                  title="从音频库选择声音"
                  disabled={active}
                  onClick={() => setAudioModalShotId(selectedShot.id)}
                >
                  音频库
                </button>
              )}
            </div>
            <div className="wf-tl-track-label wf-tl-track-label-caption">
              <FileTextOutlined /> 字幕轨
            </div>
          </div>

          {!shots.length ? (
            <div className="wf-tl-empty">
              <div className="wf-tl-empty-box">
                <VideoCameraOutlined />
                <span>
                  {draft
                    ? "暂无分镜，点击上方「+ 新增分镜」或「③ 脚本」开始"
                    : "在左上角导入参考视频或新建工作流"}
                </span>
              </div>
            </div>
          ) : (
            <div className="wf-tl-lanes">
              <div
                className="wf-tl-ruler"
                style={{ width: rulerSeconds * pxPerSec + 40 }}
              >
                {ticks.map((sec) => (
                  <span
                    key={sec}
                    className="wf-tl-tick"
                    style={{ left: sec * pxPerSec + 8 }}
                  >
                    {formatTimecode(sec)}
                  </span>
                ))}
              </div>

              {/* 轨道 1：画面 / 分镜轨（支持分离音频到配音轨 & 原声静音） */}
              <div
                className="wf-tl-lane wf-tl-lane-video"
                style={{ minWidth: rulerSeconds * pxPerSec + 40 }}
              >
                {shots.map((shot) => {
                  const width = Math.max(96, (Number(shot.durationSec) || 5) * pxPerSec);
                  const canDetach = Boolean(shot.clipUrl || draft?.referenceVideoUrl);
                  return (
                    <div
                      key={shot.id}
                      role="button"
                      tabIndex={0}
                      className={`wf-tl-clip${shot.id === selectedShotId ? " is-selected" : ""}`}
                      style={{ width }}
                      onClick={() => selectShot(shot.id)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          selectShot(shot.id);
                        }
                      }}
                    >
                      {shot.storyboardUrl ? (
                        <img
                          className="wf-tl-clip-thumb"
                          src={shot.storyboardUrl}
                          alt={shot.title}
                        />
                      ) : null}
                      <div className="wf-tl-clip-info">
                        <div className="wf-tl-clip-head">
                          <span>{shot.id}</span>
                          <span className="wf-tl-clip-actions">
                            <span>{shot.durationSec}s</span>
                            {canDetach && (
                              <Tooltip title="分离画面音频至配音轨并静音原声">
                                <button
                                  type="button"
                                  className="wf-tl-mini-btn"
                                  disabled={active || detachingShotId === shot.id}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    void detachShotAudio(shot.id);
                                  }}
                                >
                                  {detachingShotId === shot.id ? (
                                    <LoadingOutlined />
                                  ) : (
                                    <ScissorOutlined />
                                  )}
                                </button>
                              </Tooltip>
                            )}
                            <Tooltip title={shot.audioMuted ? "点击开启原声" : "点击静音原声"}>
                              <button
                                type="button"
                                className={`wf-tl-mini-btn${shot.audioMuted ? " is-muted" : ""}`}
                                disabled={active}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  patchShot(shot.id, (s) => ({
                                    ...s,
                                    audioMuted: !s.audioMuted,
                                  }));
                                }}
                              >
                                {shot.audioMuted ? (
                                  <AudioMutedOutlined />
                                ) : (
                                  <SoundOutlined />
                                )}
                              </button>
                            </Tooltip>
                          </span>
                        </div>
                        <span className="wf-tl-clip-sub">{shot.title}</span>
                        <div className="wf-tl-clip-badges">
                          {shot.audioSource === "detached" && (
                            <span className="wf-tl-clip-badge is-accent">已分离音频</span>
                          )}
                          {shot.audioMuted && shot.audioSource !== "detached" && (
                            <span className="wf-tl-clip-badge">原声静音</span>
                          )}
                          {shot.characterAngle && shot.characterAngle !== "auto" && (
                            <span className="wf-tl-clip-badge">
                              {characterAngleLabels[shot.characterAngle]}
                            </span>
                          )}
                          {shot.postEdit?.transition && shot.postEdit.transition !== "none" && (
                            <span className="wf-tl-clip-badge">
                              {transitionLabels[shot.postEdit.transition]}
                            </span>
                          )}
                          {shot.postEdit?.filter && shot.postEdit.filter !== "none" && (
                            <span className="wf-tl-clip-badge">
                              {filterLabels[shot.postEdit.filter]}
                            </span>
                          )}
                          {shot.postEdit?.effect && shot.postEdit.effect !== "none" && (
                            <span className="wf-tl-clip-badge">
                              {effectLabels[shot.postEdit.effect]}
                            </span>
                          )}
                          {shot.postEdit?.motion && shot.postEdit.motion !== "none" && (
                            <span className="wf-tl-clip-badge">
                              {motionLabels[shot.postEdit.motion]}
                            </span>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* 轨道 2：口播 / 配音轨（支持从音频库选择声音、试听、清除） */}
              <div
                className="wf-tl-lane wf-tl-lane-audio"
                style={{ minWidth: rulerSeconds * pxPerSec + 40 }}
              >
                {shots.map((shot) => {
                  const width = Math.max(96, (Number(shot.durationSec) || 5) * pxPerSec);
                  return (
                    <div
                      key={shot.id}
                      role="button"
                      tabIndex={0}
                      className={`wf-tl-audio-clip${shot.audioUrl ? "" : " is-empty"}`}
                      style={{ width }}
                      onClick={() => {
                        selectShot(shot.id);
                        if (shot.audioUrl && audioPreviewRef.current) {
                          audioPreviewRef.current.src = shot.audioUrl;
                          void audioPreviewRef.current.play();
                        } else {
                          setAudioModalShotId(shot.id);
                        }
                      }}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          selectShot(shot.id);
                          setAudioModalShotId(shot.id);
                        }
                      }}
                    >
                      <AudioOutlined />
                      <span
                        className="wf-tl-audio-text"
                        title={
                          shot.audioInstruction
                            ? `情绪导演：${shot.audioEmotionLabel || ""} · ${shot.audioInstruction}`
                            : undefined
                        }
                      >
                        {shot.audioUrl
                          ? `${shot.audioLabel || `${shot.id} 已配音`}${shot.audioEmotionLabel ? ` · ${shot.audioEmotionLabel}` : ""}`
                          : `${shot.id} 待配音 · 选声音`}
                      </span>
                      <span className="wf-tl-clip-actions">
                        <Tooltip title="从音频库选择声音">
                          <button
                            type="button"
                            className="wf-tl-mini-btn"
                            disabled={active}
                            onClick={(e) => {
                              e.stopPropagation();
                              selectShot(shot.id);
                              setAudioModalShotId(shot.id);
                            }}
                          >
                            换音
                          </button>
                        </Tooltip>
                        {shot.audioUrl && (
                          <Tooltip title="清除此镜配音">
                            <button
                              type="button"
                              className="wf-tl-mini-btn"
                              disabled={active}
                              onClick={(e) => {
                                e.stopPropagation();
                                void clearShotAudio(shot.id);
                              }}
                            >
                              <DeleteOutlined />
                            </button>
                          </Tooltip>
                        )}
                      </span>
                    </div>
                  );
                })}
              </div>

              {/* 轨道 3：字幕 / 台词轨（按时间顺序智能分句，点击分句精准定位到帧） */}
              <div
                className="wf-tl-lane wf-tl-lane-caption"
                style={{ minWidth: rulerSeconds * pxPerSec + 40 }}
              >
                {shots.map((shot) => {
                  const shotDur = Math.max(1, Number(shot.durationSec) || 5);
                  const width = Math.max(96, shotDur * pxPerSec);
                  const cues = getShotSubtitleCues(shot);
                  return (
                    <div
                      key={shot.id}
                      className="wf-tl-caption-group"
                      style={{ width }}
                    >
                      {cues.length === 0 ? (
                        <button
                          type="button"
                          className="wf-tl-caption-clip is-empty"
                          style={{ flex: 1 }}
                          onClick={() => selectShot(shot.id)}
                        >
                          （无台词）
                        </button>
                      ) : (
                        cues.map((cue) => {
                          const cueRatio = Math.max(
                            0.12,
                            (cue.endSec - cue.startSec) / shotDur,
                          );
                          const isActiveCue =
                            shot.id === selectedShotId &&
                            activeSubtitleCue?.id === cue.id;
                          return (
                            <button
                              key={cue.id}
                              type="button"
                              className={`wf-tl-caption-clip${isActiveCue ? " is-active" : ""}`}
                              style={{ flex: `${cueRatio} 1 0` }}
                              title={`${cue.startSec.toFixed(1)}s–${cue.endSec.toFixed(1)}s · ${cue.text}`}
                              onClick={() => seekShotTime(shot.id, cue.startSec + 0.02)}
                            >
                              {cue.text}
                            </button>
                          );
                        })
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
        <audio ref={audioPreviewRef} style={{ display: "none" }} />
      </section>

      {/* 执行模型设置弹窗（由左上角「菜单 → 模型设置」打开） */}
      <Modal
        open={modelModalOpen}
        width={560}
        title="执行模型设置"
        onCancel={() => setModelModalOpen(false)}
        footer={
          <Space>
            <Button onClick={() => setModelModalOpen(false)}>关闭</Button>
            {draft && (
              <Button
                type="primary"
                icon={<SaveOutlined />}
                loading={saving}
                disabled={active || !dirty}
                onClick={() => {
                  void saveDraft().then((saved) => {
                    if (saved) setModelModalOpen(false);
                  });
                }}
              >
                保存模型配置
              </Button>
            )}
          </Space>
        }
      >
        {!draft ? (
          <Alert
            type="info"
            showIcon
            title="请先新建或打开一个工作流，再针对该工作流调整各环节执行模型。"
          />
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            <div className="wf-section-card">
              <div className="wf-section-card-head"><span>爆款逆向拆解模型</span></div>
              <Select
                size="small"
                style={{ width: "100%" }}
                placeholder="暂无已配置模型"
                value={
                  configuredScriptModels.some((m) => m.id === draft.modelConfig.deconstructModel)
                    ? draft.modelConfig.deconstructModel
                    : configuredScriptModels.some((m) => m.id === catalog?.defaults.deconstructModel)
                      ? catalog?.defaults.deconstructModel
                      : configuredScriptModels[0]?.id
                }
                disabled={active || configuredScriptModels.length === 0}
                options={configuredScriptModels.map((m) => ({
                  value: m.id,
                  label: m.label,
                }))}
                onChange={(deconstructModel) =>
                  patchDraft((cur) => ({
                    ...cur,
                    modelConfig: { ...cur.modelConfig, deconstructModel },
                  }))
                }
              />
            </div>
            <div className="wf-section-card">
              <div className="wf-section-card-head"><span>分镜脚本重构模型</span></div>
              <Select
                size="small"
                style={{ width: "100%" }}
                placeholder="暂无已配置模型"
                value={
                  configuredScriptModels.some((m) => m.id === draft.modelConfig.scriptModel)
                    ? draft.modelConfig.scriptModel
                    : configuredScriptModels.some((m) => m.id === catalog?.defaults.scriptModel)
                      ? catalog?.defaults.scriptModel
                      : configuredScriptModels[0]?.id
                }
                disabled={active || configuredScriptModels.length === 0}
                options={configuredScriptModels.map((m) => ({
                  value: m.id,
                  label: m.label,
                }))}
                onChange={(scriptModel) =>
                  patchDraft((cur) => ({
                    ...cur,
                    modelConfig: { ...cur.modelConfig, scriptModel },
                  }))
                }
              />
            </div>
            <div className="wf-section-card">
              <div className="wf-section-card-head"><span>分镜图生成模型</span></div>
              <Select
                size="small"
                style={{ width: "100%" }}
                placeholder="暂无已配置模型"
                value={
                  configuredImageModels.some((m) => m.id === draft.modelConfig.storyboardImageModel)
                    ? draft.modelConfig.storyboardImageModel
                    : configuredImageModels.some((m) => m.id === catalog?.defaults.storyboardImageModel)
                      ? catalog?.defaults.storyboardImageModel
                      : configuredImageModels[0]?.id
                }
                disabled={active || configuredImageModels.length === 0}
                options={configuredImageModels.map((m) => ({
                  value: m.id,
                  label: m.label,
                }))}
                onChange={(storyboardImageModel) =>
                  patchDraft((cur) => ({
                    ...cur,
                    modelConfig: { ...cur.modelConfig, storyboardImageModel },
                  }))
                }
              />
            </div>
            <div className="wf-section-card">
              <div className="wf-section-card-head"><span>克隆音频模型</span></div>
              <Select
                size="small"
                style={{ width: "100%" }}
                placeholder="暂无已配置模型"
                value={
                  configuredVoiceModels.some((m) => m.id === draft.modelConfig.voiceModel)
                    ? draft.modelConfig.voiceModel
                    : configuredVoiceModels.some((m) => m.id === catalog?.defaults.voiceModel)
                      ? catalog?.defaults.voiceModel
                      : configuredVoiceModels[0]?.id
                }
                disabled={active || configuredVoiceModels.length === 0}
                options={configuredVoiceModels.map((m) => ({
                  value: m.id,
                  label: `${m.label}（${m.cnyPer10k}元/万字）`,
                }))}
                onChange={(voiceModel) =>
                  patchDraft((cur) => ({
                    ...cur,
                    modelConfig: { ...cur.modelConfig, voiceModel },
                  }))
                }
              />
            </div>
            <div className="wf-section-card">
              <div className="wf-section-card-head"><span>数字人对口型模型</span></div>
              <Select
                size="small"
                style={{ width: "100%" }}
                placeholder="暂无已配置模型"
                value={
                  configuredLipSyncModels.some((m) => m.id === draft.modelConfig.lipSyncModel)
                    ? draft.modelConfig.lipSyncModel
                    : configuredLipSyncModels.some((m) => m.id === catalog?.defaults.lipSyncModel)
                      ? catalog?.defaults.lipSyncModel
                      : configuredLipSyncModels[0]?.id
                }
                disabled={active || configuredLipSyncModels.length === 0}
                options={configuredLipSyncModels.map((m) => ({
                  value: m.id,
                  label: m.label,
                }))}
                onChange={(lipSyncModel) =>
                  patchDraft((cur) => ({
                    ...cur,
                    modelConfig: { ...cur.modelConfig, lipSyncModel },
                  }))
                }
              />
            </div>
            <div className="wf-section-card">
              <div className="wf-section-card-head"><span>默认视频生成模型</span></div>
              <Select
                size="small"
                style={{ width: "100%" }}
                placeholder="暂无已配置模型"
                value={safeVideoModelValue(draft.modelConfig.videoModel)}
                disabled={active || configuredVideoModels.length === 0}
                options={configuredVideoModels.map((m) => ({
                  value: m.id,
                  label: m.label,
                }))}
                onChange={(videoModel) =>
                  patchDraft((cur) => ({
                    ...cur,
                    modelConfig: { ...cur.modelConfig, videoModel },
                  }))
                }
              />
            </div>
          </div>
        )}
      </Modal>

      {draft && (
        <AudioLibraryModal
          open={Boolean(audioModalShotId)}
          account={account}
          workflowId={draft.id}
          shot={shots.find((s) => s.id === audioModalShotId) || null}
          onClose={() => setAudioModalShotId(null)}
          onUpdated={(updated) => {
            setDraft(updated);
            setDirty(false);
          }}
        />
      )}

      {/* 图文分镜脚本对照表弹窗（左图右文 1:1 严格绑定与直接编辑） */}
      <Modal
        open={scriptSheetOpen}
        width={960}
        style={{ top: 24 }}
        title={`图文分镜脚本对照表（${shots.length} 镜 · ${formatTimecode(totalDurationSec)}）`}
        onCancel={() => setScriptSheetOpen(false)}
        footer={
          <Space>
            <Button
              disabled={!shots.length}
              onClick={() => void copyAllStoryboardScripts()}
            >
              复制全部文字脚本
            </Button>
            {draft && dirty && (
              <Button
                type="primary"
                icon={<SaveOutlined />}
                loading={saving}
                onClick={() => void saveDraft()}
              >
                保存修改
              </Button>
            )}
            <Button onClick={() => setScriptSheetOpen(false)}>关闭</Button>
          </Space>
        }
      >
        <div className="wf-script-sheet-list">
          {shots.map((shot) => {
            const timeLabel = shotTimeRanges.get(shot.id)?.label || "";
            const isHighlighted = scriptSheetShotId === shot.id;
            return (
              <div
                key={shot.id}
                id={`wf-script-sheet-row-${shot.id}`}
                className={`wf-script-sheet-row${isHighlighted ? " is-active" : ""}`}
                onClick={() => setScriptSheetShotId(shot.id)}
              >
                <div className="wf-script-sheet-media">
                  <div className="wf-script-sheet-preview">
                    {shot.clipUrl ? (
                      <video
                        src={shot.clipUrl}
                        poster={shot.storyboardUrl}
                        controls
                        playsInline
                        preload="metadata"
                      />
                    ) : shot.storyboardUrl ? (
                      <img src={shot.storyboardUrl} alt={shot.title} />
                    ) : (
                      <div className="wf-script-sheet-empty">
                        {shot.id}
                        <br />
                        暂无分镜图
                      </div>
                    )}
                  </div>
                  <div className="wf-script-sheet-media-meta">
                    <strong>{shot.id}</strong>
                    <span>{timeLabel}</span>
                    <span>{shot.durationSec}s</span>
                  </div>
                </div>
                <div className="wf-script-sheet-fields">
                  <div className="wf-script-sheet-field-row">
                    <span className="wf-script-sheet-label">镜头标题</span>
                    <Input
                      size="small"
                      value={shot.title}
                      disabled={active}
                      onChange={(e) =>
                        patchShot(shot.id, (s) => ({ ...s, title: e.target.value }))
                      }
                    />
                  </div>
                  <div className="wf-script-sheet-field-row is-top">
                    <span className="wf-script-sheet-label">画面脚本</span>
                    <Input.TextArea
                      rows={3}
                      value={shot.action}
                      placeholder="填写本镜画面内容与人物动作"
                      disabled={active}
                      onChange={(e) =>
                        patchShot(shot.id, (s) => ({ ...s, action: e.target.value }))
                      }
                    />
                  </div>
                  <div className="wf-script-sheet-field-row is-top">
                    <span className="wf-script-sheet-label">旁白 / 台词</span>
                    <Input.TextArea
                      rows={2}
                      value={shot.caption}
                      placeholder="填写本镜对应旁白或口播文案（纯画面可留空）"
                      disabled={active}
                      onChange={(e) =>
                        patchShot(shot.id, (s) => ({ ...s, caption: e.target.value }))
                      }
                    />
                  </div>
                  <div className="wf-script-sheet-field-grid">
                    <div className="wf-script-sheet-field-row">
                      <span className="wf-script-sheet-label">机位景别</span>
                      <Input
                        size="small"
                        value={shot.camera}
                        disabled={active}
                        onChange={(e) =>
                          patchShot(shot.id, (s) => ({ ...s, camera: e.target.value }))
                        }
                      />
                    </div>
                    <div className="wf-script-sheet-field-row">
                      <span className="wf-script-sheet-label">场景</span>
                      <Input
                        size="small"
                        value={shot.scene}
                        disabled={active}
                        onChange={(e) =>
                          patchShot(shot.id, (s) => ({ ...s, scene: e.target.value }))
                        }
                      />
                    </div>
                  </div>
                  {shot.storyboardPrompt && (
                    <div className="wf-script-sheet-prompt" title={shot.storyboardPrompt}>
                      <span className="wf-muted">生图提示词：</span>
                      {shot.storyboardPrompt}
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </Modal>
    </div>
  );
}
