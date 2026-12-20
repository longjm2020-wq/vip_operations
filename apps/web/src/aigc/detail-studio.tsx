/**
 * 极简三步「电商详情页工作室」：
 * 1. 选款填料（直连商品档案一键导入 + 平台预设 + 图文分层开关）
 * 2. 编排与底图（并发底图生成进度 + 单模块状态点与独立重绘）
 * 3. 排版与导出（手机长图沉浸预演 + 0 元秒改商业样式与文字 + 平台切片 ZIP 下载）
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Alert,
  App,
  Button,
  Checkbox,
  Collapse,
  Dropdown,
  Empty,
  Form,
  Input,
  Modal,
  Progress,
  Segmented,
  Select,
  Space,
  Spin,
  Tag,
  Tooltip,
  Upload,
} from "antd";
import {
  ArrowRightOutlined,
  BookOutlined,
  CloudUploadOutlined,
  DeleteOutlined,
  DownloadOutlined,
  EnvironmentOutlined,
  FolderOpenOutlined,
  PlusOutlined,
  ReloadOutlined,
  SaveOutlined,
  SearchOutlined,
  SkinOutlined,
  ToolOutlined,
  UploadOutlined,
  UserOutlined,
} from "@ant-design/icons";
import { queryClient } from "../api";
import {
  canUseLocalDetailStudio,
  clearDetailLocalSessions,
  loadDetailLocalThumb,
  openDetailLocalFolder,
  openDetailLocalOutput,
  prepareDetailLocalAiFile,
  runDetailLocalCompose,
  type DetailLocalComposeResult,
  type DetailLocalFolderSession,
} from "../desktop-client";
import { AssetInput } from "./components";
import { assetUrl, studioApi, stateText, type Item } from "./api";
import "./detail-studio.css";

export interface DetailStudioProps {
  initial: Item;
  catalog: Item;
  status: Item;
  tasks: Item[];
  refresh: () => void;
  onDirty: (value: boolean) => void;
}

type StudioStep = "setup" | "generate" | "compose";
type ProductionMode = "model_retouch" | "flatlay_ai";
type FlatlaySlot = "front" | "back" | "side" | "detail";
type LibraryTab = "characters" | "scenes" | "knowledge" | "creative" | "groups";

const FLATLAY_SLOT_CONFIG: ReadonlyArray<{
  key: FlatlaySlot;
  label: string;
  shortLabel: string;
}> = [
  { key: "front", label: "正面平铺 / 挂拍", shortLabel: "正面" },
  { key: "back", label: "背面平铺 / 挂拍", shortLabel: "背面" },
  { key: "side", label: "侧面 / 廓形平铺", shortLabel: "侧面" },
  { key: "detail", label: "高清细节特写", shortLabel: "细节" },
];

const EMPTY_FLATLAY = { front: [] as string[], back: [] as string[], side: [] as string[], detail: [] as string[] };

interface LibraryCharacterItem {
  id: string;
  name: string;
  persona: string;
  authorized: boolean;
  voiceName: string;
  views: Array<{ slot: string; label: string; assetId: string; url: string }>;
}

interface LibraryCreativeItem {
  id: string;
  kind: "garment" | "prop" | "scene";
  name: string;
  description: string;
  tags: string[];
  hasImage: boolean;
  previewUrl?: string;
}

interface LibraryKnowledgeItem {
  id: string;
  title: string;
  category: string;
  tags: string[];
  version: number;
  updatedAt: string;
  excerpt: string;
}

interface LibraryGroupItem {
  id: string;
  kind: string;
  name: string;
  origin: "detail" | "personal";
  revision: string;
  updatedAt: string;
  imageCount: number;
  coverUrl?: string;
  documentCount: number;
  summary: string;
}

interface DetailLibrariesPayload {
  characters: LibraryCharacterItem[];
  scenes: LibraryCreativeItem[];
  garments: LibraryCreativeItem[];
  props: LibraryCreativeItem[];
  knowledgeAvailable: boolean;
  knowledgeNotes: LibraryKnowledgeItem[];
  assetGroups: LibraryGroupItem[];
}

const GROUP_KIND_LABELS: Record<string, string> = {
  brand: "品牌",
  person: "人物",
  product: "商品",
  scene: "场景",
};

const PLATFORM_OPTIONS = [
  {
    value: "taobao",
    label: "淘宝 / 天猫",
    desc: "详情 750px 自动切片 · 主图 800",
    ratios: { detail_page: "3:4", main_image: "1:1" },
  },
  {
    value: "vipshop",
    label: "唯品会",
    desc: "详情 790px · 主图 3:4",
    ratios: { detail_page: "3:4", main_image: "3:4" },
  },
  {
    value: "douyin",
    label: "抖音电商",
    desc: "详情 1080px · 主图 1080",
    ratios: { detail_page: "9:16", main_image: "1:1" },
  },
  {
    value: "xiaohongshu",
    label: "小红书",
    desc: "3:4 高清图文组 1242px",
    ratios: { detail_page: "3:4", main_image: "3:4" },
  },
] as const;

const THEME_OPTIONS = [
  { value: "editorial_light", label: "杂志轻奢白", bg: "#F7F5F2", fg: "#18181B" },
  { value: "editorial_dark", label: "秀场深空暗", bg: "#111216", fg: "#F4F4F5" },
  { value: "minimal_luxury", label: "极简画册", bg: "#FBF9F6", fg: "#7C5F42" },
  { value: "promo_bold", label: "转化大促", bg: "#FFFFFF", fg: "#B45309" },
] as const;

const PURE_DATA_TYPES = new Set(["material", "size", "fitting"]);
const RUNNING_STATUSES = new Set(["pending", "inflight", "submitted"]);

function latestJobForModule(jobs: Item[], moduleId: string): Item | undefined {
  return jobs
    .filter((j) => j.moduleId === moduleId)
    .sort((a, b) =>
      String(b.completedAt || b.createdAt || "").localeCompare(
        String(a.completedAt || a.createdAt || ""),
      ),
    )[0];
}

export function DetailStudio({
  initial,
  catalog,
  status,
  refresh,
  onDirty,
}: DetailStudioProps) {
  const { message } = App.useApp();
  const [draft, setDraft] = useState<Item>(() => ({
    ...initial,
    renderMode: initial.renderMode || "layered",
    productionMode: (initial.productionMode as ProductionMode) || "flatlay_ai",
    flatlayAssets: initial.flatlayAssets || { ...EMPTY_FLATLAY },
    platformPreset: initial.platformPreset || "taobao",
  }));
  const [step, setStep] = useState<StudioStep>(() =>
    initial.modules?.some((m: Item) => m.composedAssetId)
      ? "compose"
      : initial.modules?.length
        ? "generate"
        : "setup",
  );
  const [outputs, setOutputs] = useState<Item[]>(initial.jobs || []);
  const [selectedModuleId, setSelectedModuleId] = useState<string>(
    initial.modules?.[0]?.id || "",
  );
  const [previewMode, setPreviewMode] = useState<"composed" | "raw">("composed");
  const [globalTheme, setGlobalTheme] = useState<string>("editorial_light");
  const [autoRetouch, setAutoRetouch] = useState(true);
  const [busy, setBusy] = useState("");
  const [compiled, setCompiled] = useState<Item>();
  const [archiveQuery, setArchiveQuery] = useState("");
  const [archiveResults, setArchiveResults] = useState<Item[]>([]);
  const [archiveLoading, setArchiveLoading] = useState(false);
  const [qaResult, setQaResult] = useState<{
    summary: { total: number; pass: number; warn: number; fail: number; avgScore: number };
    items: Record<string, { score: number; grade: "pass" | "warn" | "fail"; summary: string; checks: Array<{ key: string; label: string; status: "pass" | "warn" | "fail"; detail: string; metric?: string }> }>;
  }>();
  const [qaOnlyIssues, setQaOnlyIssues] = useState(false);

  // 工作台创作资产库 & 知识库选择器状态
  const [libraryOpen, setLibraryOpen] = useState(false);
  const [libraryTab, setLibraryTab] = useState<LibraryTab>("characters");
  const [libraryQuery, setLibraryQuery] = useState("");
  const [libraryLoading, setLibraryLoading] = useState(false);
  const [libraryImportingId, setLibraryImportingId] = useState("");
  const [libraries, setLibraries] = useState<DetailLibrariesPayload>({
    characters: [],
    scenes: [],
    garments: [],
    props: [],
    knowledgeAvailable: true,
    knowledgeNotes: [],
    assetGroups: [],
  });
  const [characterImportMode, setCharacterImportMode] = useState<"replace" | "append">("replace");
  const [knowledgeTargetKind, setKnowledgeTargetKind] = useState<"brand" | "product" | "scene" | "person">("brand");
  const [knowledgeApplyExtracted, setKnowledgeApplyExtracted] = useState(true);
  const [creativeTargetKind, setCreativeTargetKind] = useState<"product" | "brand" | "scene">("product");
  const [creativeFlatlaySlot, setCreativeFlatlaySlot] = useState<FlatlaySlot | undefined>(undefined);
  const [activeFlatlaySlot, setActiveFlatlaySlot] = useState<FlatlaySlot>("front");
  const [flatlayUploading, setFlatlayUploading] = useState(0);

  // Windows 小序桌面端本机素材文件夹直连（0 上传选图、纯本机精修排版切片、AI 生图按需轻传）
  const localStudioSupported = canUseLocalDetailStudio();
  const [localFolder, setLocalFolder] = useState<DetailLocalFolderSession>();
  const [localThumbs, setLocalThumbs] = useState<Record<string, string>>({});
  const [localToCloudMap, setLocalToCloudMap] = useState<Record<string, string>>({});
  const [localBindings, setLocalBindings] = useState<{
    person: string[];
    product: string[];
    brand: string[];
    scene: string[];
    flatlay: Record<FlatlaySlot, string[]>;
  }>({
    person: [],
    product: [],
    brand: [],
    scene: [],
    flatlay: { front: [], back: [], side: [], detail: [] },
  });
  const [localComposeProgress, setLocalComposeProgress] = useState<{
    percent: number;
    stage: string;
  }>();
  const [localComposeResult, setLocalComposeResult] =
    useState<DetailLocalComposeResult>();
  const [localComposedPreviews, setLocalComposedPreviews] = useState<
    Record<string, string>
  >({});
  const thumbUrlsRef = useRef<string[]>([]);
  const previewUrlsRef = useRef<string[]>([]);

  useEffect(() => {
    return () => {
      for (const u of thumbUrlsRef.current) URL.revokeObjectURL(u);
      for (const u of previewUrlsRef.current) URL.revokeObjectURL(u);
      void clearDetailLocalSessions().catch(() => {});
    };
  }, []);

  // 反向沉淀至工作台创作资产库弹窗状态
  const [syncVaultOpen, setSyncVaultOpen] = useState(false);
  const [syncVaultKind, setSyncVaultKind] = useState<"garment" | "prop" | "scene">("scene");
  const [syncVaultAssetId, setSyncVaultAssetId] = useState("");
  const [syncVaultName, setSyncVaultName] = useState("");
  const [syncVaultDesc, setSyncVaultDesc] = useState("");
  const [syncVaultTags, setSyncVaultTags] = useState("");
  const [syncVaultBusy, setSyncVaultBusy] = useState(false);

  const loadLibraries = useCallback(
    async (query = "") => {
      setLibraryLoading(true);
      try {
        const res = (await studioApi(
          `/detail-projects/libraries?q=${encodeURIComponent(query.trim())}`,
        )) as DetailLibrariesPayload;
        setLibraries({
          characters: res.characters || [],
          scenes: res.scenes || [],
          garments: res.garments || [],
          props: res.props || [],
          knowledgeAvailable: res.knowledgeAvailable !== false,
          knowledgeNotes: res.knowledgeNotes || [],
          assetGroups: res.assetGroups || [],
        });
      } catch (e: unknown) {
        message.error(e instanceof Error ? e.message : "读取创作资产库与知识库失败");
      } finally {
        setLibraryLoading(false);
      }
    },
    [message],
  );

  useEffect(() => {
    if (!libraryOpen) return;
    const timer = window.setTimeout(() => {
      void loadLibraries(libraryQuery);
    }, 220);
    return () => window.clearTimeout(timer);
  }, [libraryOpen, libraryQuery, loadLibraries]);

  const openLibraryModal = (
    tab: LibraryTab,
    options?: {
      knowledgeTarget?: "brand" | "product" | "scene" | "person";
      creativeTarget?: "product" | "brand" | "scene";
      flatlaySlot?: FlatlaySlot;
    },
  ) => {
    setLibraryTab(tab);
    if (options?.knowledgeTarget) setKnowledgeTargetKind(options.knowledgeTarget);
    if (options?.creativeTarget) setCreativeTargetKind(options.creativeTarget);
    setCreativeFlatlaySlot(options?.flatlaySlot);
    setLibraryOpen(true);
  };

  const productionMode: ProductionMode =
    draft.productionMode === "model_retouch" ? "model_retouch" : "flatlay_ai";
  const isModelRetouch = productionMode === "model_retouch";

  const localItemById = useMemo(() => {
    const map = new Map<string, DetailLocalFolderSession["items"][number]>();
    for (const item of localFolder?.items || []) map.set(item.id, item);
    return map;
  }, [localFolder]);

  const totalLocalBoundCount = useMemo(
    () =>
      localBindings.person.length +
      localBindings.product.length +
      localBindings.brand.length +
      localBindings.scene.length +
      localBindings.flatlay.front.length +
      localBindings.flatlay.back.length +
      localBindings.flatlay.side.length +
      localBindings.flatlay.detail.length,
    [localBindings],
  );

  const pickLocalFolder = async () => {
    setBusy("local-open");
    try {
      const session = await openDetailLocalFolder();
      if (!session) return;
      for (const u of thumbUrlsRef.current) URL.revokeObjectURL(u);
      thumbUrlsRef.current = [];
      setLocalThumbs({});
      setLocalToCloudMap({});
      setLocalFolder(session);

      // 按文件名智能归类至对应槽位，零上传即可直接预览与本机排版
      const person: string[] = [];
      const product: string[] = [];
      const brand: string[] = [];
      const scene: string[] = [];
      const flatlay: Record<FlatlaySlot, string[]> = {
        front: [],
        back: [],
        side: [],
        detail: [],
      };
      for (const item of session.items) {
        if (item.suggestedRole === "model") person.push(item.id);
        else if (item.suggestedRole === "brand") brand.push(item.id);
        else if (item.suggestedRole === "scene") scene.push(item.id);
        else if (item.suggestedRole === "back") flatlay.back.push(item.id);
        else if (item.suggestedRole === "side") flatlay.side.push(item.id);
        else if (item.suggestedRole === "detail") flatlay.detail.push(item.id);
        else {
          if (isModelRetouch) product.push(item.id);
          else flatlay.front.push(item.id);
        }
      }
      // 模式一下若文件名没有显式含“模特”，默认把正面未分类图视为真人实拍主图
      if (isModelRetouch && !person.length && product.length) {
        person.push(...product.splice(0, 15));
      }
      setLocalBindings({ person, product, brand, scene, flatlay });
      patch({ localFolderHint: { folderName: session.folderName } });
      message.success(
        `已直连本机文件夹「${session.folderName}」（共 ${session.total} 张，0 上传）`,
      );

      // 异步懒加载前 40 张本机轻量缩略图
      const previewItems = session.items.slice(0, 40);
      void (async () => {
        for (const item of previewItems) {
          try {
            const url = await loadDetailLocalThumb(session.sessionId, item.id);
            thumbUrlsRef.current.push(url);
            setLocalThumbs((prev) => ({ ...prev, [item.id]: url }));
          } catch {
            // 单张缩略图失败不影响整批使用
          }
        }
      })();
    } catch (e: unknown) {
      message.error(e instanceof Error ? e.message : "读取本机文件夹失败");
    } finally {
      setBusy("");
    }
  };

  const disconnectLocalFolder = async () => {
    for (const u of thumbUrlsRef.current) URL.revokeObjectURL(u);
    thumbUrlsRef.current = [];
    for (const u of previewUrlsRef.current) URL.revokeObjectURL(u);
    previewUrlsRef.current = [];
    setLocalThumbs({});
    setLocalComposedPreviews({});
    setLocalComposeResult(undefined);
    setLocalComposeProgress(undefined);
    setLocalToCloudMap({});
    setLocalFolder(undefined);
    setLocalBindings({
      person: [],
      product: [],
      brand: [],
      scene: [],
      flatlay: { front: [], back: [], side: [], detail: [] },
    });
    await clearDetailLocalSessions().catch(() => {});
  };

  const removeLocalBinding = (
    bucket: "person" | "product" | "brand" | "scene",
    fileId: string,
  ) => {
    setLocalBindings((prev) => ({
      ...prev,
      [bucket]: prev[bucket].filter((id) => id !== fileId),
    }));
  };

  const cycleLocalFlatlaySlot = (currentSlot: FlatlaySlot, fileId: string) => {
    const order: FlatlaySlot[] = ["front", "back", "side", "detail"];
    const nextSlot = order[(order.indexOf(currentSlot) + 1) % order.length];
    setLocalBindings((prev) => ({
      ...prev,
      flatlay: {
        ...prev.flatlay,
        [currentSlot]: prev.flatlay[currentSlot].filter((id) => id !== fileId),
        [nextSlot]: prev.flatlay[nextSlot].includes(fileId)
          ? prev.flatlay[nextSlot]
          : [...prev.flatlay[nextSlot], fileId],
      },
    }));
  };

  const renderLocalBucketStrip = (bucket: "person" | "product" | "brand" | "scene") => {
    const ids = localBindings[bucket] || [];
    if (!ids.length) return null;
    return (
      <div className="dst-local-thumbs">
        {ids.map((fid) => {
          const meta = localItemById.get(fid);
          const thumbUrl = localThumbs[fid];
          return (
            <div key={fid} className="dst-local-thumb-chip" title={meta?.relativePath || fid}>
              {thumbUrl ? (
                <img src={thumbUrl} alt={meta?.name || "本机图片"} />
              ) : (
                <div className="dst-local-thumb-placeholder">
                  <FolderOpenOutlined />
                </div>
              )}
              <span className="dst-local-badge">本机</span>
              <Button
                type="text"
                size="small"
                aria-label={`移除本机图片 ${meta?.name || ""}`}
                icon={<DeleteOutlined />}
                onClick={() => removeLocalBinding(bucket, fid)}
              />
            </div>
          );
        })}
      </div>
    );
  };

  const removeLocalFlatlayItem = (slot: FlatlaySlot, fileId: string) => {
    setLocalBindings((prev) => ({
      ...prev,
      flatlay: {
        ...prev.flatlay,
        [slot]: prev.flatlay[slot].filter((id) => id !== fileId),
      },
    }));
  };

  const buildLocalDefaultModules = (): Item[] => {
    const pName = draft.product?.name || draft.name || "新品详情";
    const sub = [draft.product?.category, draft.product?.primaryColor]
      .filter(Boolean)
      .join(" · ");
    const makeMod = (id: string, name: string, type: string, headline = "", subheadline = "", body = ""): Item => ({
      id,
      name,
      type,
      enabled: true,
      content: { headline, subheadline, body },
      overlay: { enabled: true, theme: globalTheme },
    });
    if (isModelRetouch) {
      return [
        makeMod("DP-01", "首屏开篇", "hero", pName, sub),
        makeMod("DP-02", "穿搭展示", "styling", `${pName} · 穿搭展示`),
        makeMod("DP-03A", "面料成分", "material", draft.product?.material ? `面料：${draft.product.material}` : "面料成分档案"),
        makeMod("DP-03B", "尺码表", "size", "实测尺码参考"),
        makeMod("DP-04", "细节精修", "detail", "工艺与版型细节"),
        makeMod("DP-06A", "全景展示", "model", "上身版型效果"),
        makeMod("DP-07", "品牌收尾", "ending", draft.brand?.name || pName, "", draft.brand?.story || draft.brand?.intro || ""),
      ];
    }
    return [
      makeMod("DP-01", "首屏主视觉", "hero", pName, sub),
      makeMod("DP-02", "立体廓形展示", "styling", `${pName} · 立体廓形`),
      makeMod("DP-03A", "面料成分", "material", draft.product?.material ? `面料：${draft.product.material}` : "面料成分档案"),
      makeMod("DP-03B", "实测尺码表", "size", "实测尺码参考"),
      makeMod("DP-04A", "高清工艺细节", "detail", "面料与走线特写"),
      makeMod("DP-04B", "背面与侧面剪裁", "detail", "立体版型解析"),
      makeMod("DP-07", "品牌收尾", "ending", draft.brand?.name || pName, "", draft.brand?.story || draft.brand?.intro || ""),
    ];
  };

  /** 纯本机离线执行精修、矢量排版、数据卡与平台自动切片导出（0 上传、0 下载 ZIP） */
  const runLocalComposeNow = async (platformOverride?: string) => {
    if (!localFolder) {
      message.warning("请先点击「选择本机文件夹（0 上传）」关联本地素材");
      return;
    }
    const targetModules = (
      enabledModules.length ? enabledModules : buildLocalDefaultModules()
    );
    const modelPool = localBindings.person.length
      ? localBindings.person
      : [
          ...localBindings.product,
          ...localBindings.flatlay.front,
          ...localBindings.flatlay.side,
          ...localBindings.flatlay.back,
          ...localBindings.flatlay.detail,
        ];
    const flatlayAll = [
      ...localBindings.flatlay.front,
      ...localBindings.flatlay.side,
      ...localBindings.flatlay.back,
      ...localBindings.flatlay.detail,
      ...localBindings.product,
    ];
    let poolIdx = 0;
    const payloadModules = targetModules.map((mod) => {
      let localFileId: string | undefined;
      if (!PURE_DATA_TYPES.has(mod.type)) {
        if (isModelRetouch) {
          localFileId = modelPool.length
            ? modelPool[poolIdx++ % modelPool.length]
            : undefined;
        } else {
          if (mod.id === "DP-04B" || mod.id === "DP-06C" || mod.shot?.angle === "back") {
            localFileId =
              localBindings.flatlay.back[0] ||
              localBindings.flatlay.side[0] ||
              flatlayAll[0];
          } else if (mod.id === "DP-04A" || mod.id === "DP-04" || mod.type === "detail") {
            localFileId = localBindings.flatlay.detail[0] || flatlayAll[0];
          } else if (mod.id === "DP-06E" || mod.shot?.angle === "side") {
            localFileId = localBindings.flatlay.side[0] || flatlayAll[0];
          } else {
            localFileId = flatlayAll.length
              ? flatlayAll[poolIdx++ % flatlayAll.length]
              : undefined;
          }
        }
      }
      return {
        id: mod.id,
        name: mod.name,
        type: mod.type,
        enabled: true,
        content: mod.content || {},
        overlay: {
          ...mod.overlay,
          enabled: mod.overlay?.enabled !== false,
          theme: mod.overlay?.theme || globalTheme,
        },
        ...(localFileId ? { localFileId } : {}),
      };
    });

    if (!draft.modules?.length) {
      patch({ modules: targetModules });
      if (targetModules[0]?.id) setSelectedModuleId(targetModules[0].id);
    }

    setBusy("local-compose");
    setLocalComposeProgress({ percent: 5, stage: "正在启动本机精修排版引擎…" });
    try {
      const targetPlatform = platformOverride || draft.platformPreset || "taobao";
      const { result, previewObjectUrls } = await runDetailLocalCompose(
        {
          sessionId: localFolder.sessionId,
          platform: targetPlatform,
          theme: globalTheme,
          autoRetouch: isModelRetouch ? autoRetouch : true,
          project: {
            id: draft.id,
            name: draft.name,
            renderMode: draft.renderMode || "layered",
            productionMode,
            platformPreset: targetPlatform,
            outputRatios: draft.outputRatios,
            brand: draft.brand,
            product: draft.product,
          },
          modules: payloadModules,
        },
        (info) => setLocalComposeProgress(info),
      );
      for (const u of previewUrlsRef.current) URL.revokeObjectURL(u);
      previewUrlsRef.current = Object.values(previewObjectUrls);
      setLocalComposedPreviews(previewObjectUrls);
      setLocalComposeResult(result);
      setPreviewMode("composed");
      setStep("compose");
      message.success(
        `本机精修排版与切片已完成（${result.fileCount} 个文件，耗时 ${result.durationSec}s，0 上传）`,
      );
    } catch (e: unknown) {
      message.error(e instanceof Error ? e.message : "本机精修排版失败");
    } finally {
      setBusy("");
      setLocalComposeProgress(undefined);
    }
  };

  /** 仅在点击云端 AI 生图时按需将本机图片缩放轻传（≤1600px JPEG，带幂等缓存避免重复上传） */
  const ensureLocalAssetsSyncedForCloud = async (): Promise<Item> => {
    if (!localFolder || totalLocalBoundCount === 0) return draft;
    const allIds = [
      ...new Set([
        ...localBindings.person,
        ...localBindings.product,
        ...localBindings.brand,
        ...localBindings.scene,
        ...localBindings.flatlay.front,
        ...localBindings.flatlay.back,
        ...localBindings.flatlay.side,
        ...localBindings.flatlay.detail,
      ]),
    ];
    const missing = allIds.filter((id) => !localToCloudMap[id]);
    if (!missing.length) return draft;

    const nextMap = { ...localToCloudMap };
    message.loading({
      key: "local-ai-sync",
      content: `正在按需轻传 ${missing.length} 张参考图供 AI 模型使用…`,
      duration: 0,
    });
    try {
      for (let i = 0; i < missing.length; i++) {
        const fid = missing[i];
        const file = await prepareDetailLocalAiFile(localFolder.sessionId, fid, 1600);
        const form = new FormData();
        form.set("file", file);
        form.set("kind", "product");
        const uploaded = await studioApi("/assets", "POST", form);
        nextMap[fid] = uploaded.path;
      }
      setLocalToCloudMap(nextMap);
      const mapIds = (ids: string[]) => ids.map((id) => nextMap[id]).filter(Boolean);
      const nextFlatlay = {
        front: [...new Set([...(draft.flatlayAssets?.front || []), ...mapIds(localBindings.flatlay.front)])].slice(0, 15),
        back: [...new Set([...(draft.flatlayAssets?.back || []), ...mapIds(localBindings.flatlay.back)])].slice(0, 15),
        side: [...new Set([...(draft.flatlayAssets?.side || []), ...mapIds(localBindings.flatlay.side)])].slice(0, 15),
        detail: [...new Set([...(draft.flatlayAssets?.detail || []), ...mapIds(localBindings.flatlay.detail)])].slice(0, 15),
      };
      const nextDraft: Item = {
        ...draft,
        flatlayAssets: nextFlatlay,
        assets: {
          ...draft.assets,
          person: [...new Set([...(draft.assets?.person || []), ...mapIds(localBindings.person)])].slice(0, 30),
          product: [
            ...new Set([
              ...nextFlatlay.front,
              ...nextFlatlay.back,
              ...nextFlatlay.side,
              ...nextFlatlay.detail,
              ...(draft.assets?.product || []),
              ...mapIds(localBindings.product),
            ]),
          ].slice(0, 30),
          brand: [...new Set([...(draft.assets?.brand || []), ...mapIds(localBindings.brand)])].slice(0, 30),
          scene: [...new Set([...(draft.assets?.scene || []), ...mapIds(localBindings.scene)])].slice(0, 30),
        },
      };
      const saved = await save(nextDraft);
      message.success({
        key: "local-ai-sync",
        content: `已轻传 ${missing.length} 张参考图并提交 AI 任务`,
      });
      return saved;
    } catch (e: unknown) {
      message.destroy("local-ai-sync");
      throw e;
    }
  };

  const mergeFlatlayProductIds = (nextFlatlay: Record<FlatlaySlot, string[]>) =>
    [
      ...new Set([
        ...nextFlatlay.front,
        ...nextFlatlay.back,
        ...nextFlatlay.side,
        ...nextFlatlay.detail,
      ]),
    ].slice(0, 30);

  const normalizeFlatlay = (raw?: Item): Record<FlatlaySlot, string[]> => ({
    front: Array.isArray(raw?.front) ? raw.front : [],
    back: Array.isArray(raw?.back) ? raw.back : [],
    side: Array.isArray(raw?.side) ? raw.side : [],
    detail: Array.isArray(raw?.detail) ? raw.detail : [],
  });

  /** 追加单张多视角平铺图（函数式更新避免多选并发上传竞态丢图） */
  const appendFlatlayAsset = (slot: FlatlaySlot, assetId: string) => {
    setDraft((prev: Item) => {
      const current = normalizeFlatlay(prev.flatlayAssets);
      const nextSlot = current[slot].includes(assetId)
        ? current[slot]
        : [...current[slot], assetId].slice(0, 15);
      const nextFlatlay = { ...current, [slot]: nextSlot };
      return {
        ...prev,
        flatlayAssets: nextFlatlay,
        assets: { ...prev.assets, product: mergeFlatlayProductIds(nextFlatlay) },
      };
    });
    onDirty(true);
  };

  /** 点击已上传图片的视角标签，在 正面 → 背面 → 侧面 → 细节 之间循环切换 */
  const cycleFlatlaySlot = (currentSlot: FlatlaySlot, assetId: string) => {
    const order: FlatlaySlot[] = ["front", "back", "side", "detail"];
    const nextSlot = order[(order.indexOf(currentSlot) + 1) % order.length];
    setDraft((prev: Item) => {
      const current = normalizeFlatlay(prev.flatlayAssets);
      const nextFlatlay: Record<FlatlaySlot, string[]> = {
        ...current,
        [currentSlot]: current[currentSlot].filter((id) => id !== assetId),
        [nextSlot]: current[nextSlot].includes(assetId)
          ? current[nextSlot]
          : [...current[nextSlot], assetId].slice(0, 15),
      };
      return {
        ...prev,
        flatlayAssets: nextFlatlay,
        assets: { ...prev.assets, product: mergeFlatlayProductIds(nextFlatlay) },
      };
    });
    onDirty(true);
  };

  /** 从指定视角槽位移除平铺图并同步汇总 product 列表 */
  const removeFlatlayAsset = (slot: FlatlaySlot, assetId: string) => {
    setDraft((prev: Item) => {
      const current = normalizeFlatlay(prev.flatlayAssets);
      const nextFlatlay = {
        ...current,
        [slot]: current[slot].filter((id) => id !== assetId),
      };
      return {
        ...prev,
        flatlayAssets: nextFlatlay,
        assets: { ...prev.assets, product: mergeFlatlayProductIds(nextFlatlay) },
      };
    });
    onDirty(true);
  };

  const goQuickRetouchCompose = async () => {
    setBusy("compose");
    try {
      await save();
      const res = await studioApi(`/detail-projects/${draft.id}/compose`, "POST", {
        theme: globalTheme,
        autoRetouch: true,
      });
      if (res?.project) {
        setDraft(res.project);
        setOutputs(res.project.jobs || []);
      }
      setPreviewMode("composed");
      setStep("compose");
      onDirty(false);
      message.success("已完成全套实拍棚拍精修与矢量排版，可微调文字与导出");
      refresh();
    } catch (e: unknown) {
      message.error(e instanceof Error ? e.message : "快速精修排版失败");
    } finally {
      setBusy("");
    }
  };

  const patch = (values: Item) => {
    setDraft((prev: Item) => ({ ...prev, ...values }));
    onDirty(true);
  };

  useEffect(() => {
    let alive = true;
    const timer = setInterval(() => {
      if (document.hidden) return;
      void studioApi(`/detail-projects/${initial.id}`)
        .then((p) => {
          if (alive) setOutputs(p.jobs || []);
        })
        .catch(() => {});
    }, 5000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [initial.id]);

  const modules: Item[] = useMemo(() => draft.modules || [], [draft.modules]);
  const enabledModules = useMemo(
    () => modules.filter((m) => m.enabled !== false),
    [modules],
  );
  const selectedModule =
    modules.find((m) => m.id === selectedModuleId) ||
    enabledModules[0] ||
    modules[0];

  useEffect(() => {
    if (!selectedModuleId && modules[0]?.id) {
      setSelectedModuleId(modules[0].id);
    }
  }, [modules, selectedModuleId]);

  const imageModels: Item[] = catalog.image?.models || catalog.image || [];
  const imageModel = Array.isArray(imageModels)
    ? imageModels.find((m) => m.id === draft.imageModelId)
    : undefined;

  const stats = useMemo(() => {
    let done = 0;
    let running = 0;
    let failed = 0;
    let dataCards = 0;
    for (const mod of enabledModules) {
      const job = latestJobForModule(outputs, mod.id);
      if (draft.renderMode === "layered" && PURE_DATA_TYPES.has(mod.type) && !job) {
        dataCards++;
        done++;
      } else if (job?.status === "done" && job.outputAssetId) {
        done++;
      } else if (job && RUNNING_STATUSES.has(job.status)) {
        running++;
      } else if (job && ["failed", "uncertain"].includes(job.status)) {
        failed++;
      }
    }
    const total = enabledModules.length;
    const pct = total ? Math.round((done / total) * 100) : 0;
    return { done, running, failed, dataCards, total, pct };
  }, [draft.renderMode, enabledModules, outputs]);

  const save = async (nextDraft = draft) => {
    const value = await studioApi(
      `/detail-projects/${nextDraft.id}`,
      "PATCH",
      nextDraft,
    );
    setDraft(value);
    setOutputs(value.jobs || []);
    onDirty(false);
    refresh();
    return value;
  };

  const runAction = async (
    action: string,
    input: Item = {},
    successText?: string,
  ) => {
    setBusy(action);
    try {
      let current = draft;
      if (action === "generate" && localFolder && totalLocalBoundCount > 0) {
        current = await ensureLocalAssetsSyncedForCloud();
      } else {
        current = await save();
      }
      const result = await studioApi(
        `/detail-projects/${current.id}/${action}`,
        "POST",
        input,
      );
      if (action === "compile") {
        setCompiled(result);
      } else if (action === "compose") {
        setDraft(result.project);
        setOutputs(result.project.jobs || []);
        setPreviewMode("composed");
      } else if (
        ["plan", "restore", "analyze-template", "versions"].includes(action)
      ) {
        const updated = await studioApi(`/detail-projects/${draft.id}`);
        setDraft(updated);
      } else if (action === "generate") {
        const updated = await studioApi(`/detail-projects/${draft.id}`);
        setOutputs(updated.jobs || []);
      }
      if (successText) message.success(successText);
      refresh();
      return result;
    } catch (e: unknown) {
      message.error(e instanceof Error ? e.message : "操作未完成");
      return undefined;
    } finally {
      setBusy("");
    }
  };

  const searchArchive = async () => {
    setArchiveLoading(true);
    try {
      const list = await studioApi(
        `/detail-projects/archive-products?q=${encodeURIComponent(archiveQuery.trim())}`,
      );
      setArchiveResults(Array.isArray(list) ? list : []);
      if (!list?.length) message.info("未找到匹配的档案款号");
    } catch (e: unknown) {
      message.error(e instanceof Error ? e.message : "查询商品档案失败");
    } finally {
      setArchiveLoading(false);
    }
  };

  const importProduct = async (productId: string) => {
    setBusy(`import-${productId}`);
    try {
      await save();
      const updated = await studioApi(
        `/detail-projects/${draft.id}/import-product`,
        "POST",
        { productId },
      );
      setDraft(updated);
      setOutputs(updated.jobs || []);
      setArchiveResults([]);
      onDirty(false);
      message.success("已导入商品资料、实拍图与自动模块规划");
      refresh();
    } catch (e: unknown) {
      message.error(e instanceof Error ? e.message : "导入款号失败");
    } finally {
      setBusy("");
    }
  };

  const importFromLibrary = async (
    payload: Item,
    importingKey: string,
    buildSuccess: (summary: Item) => string,
  ) => {
    setLibraryImportingId(importingKey);
    try {
      await save();
      const res = await studioApi(
        `/detail-projects/${draft.id}/import-library`,
        "POST",
        payload,
      );
      if (res?.project) {
        setDraft(res.project);
        setOutputs(res.project.jobs || []);
        onDirty(false);
      }
      message.success(buildSuccess(res?.summary || {}));
      refresh();
    } catch (e: unknown) {
      message.error(e instanceof Error ? e.message : "导入失败");
    } finally {
      setLibraryImportingId("");
    }
  };

  const saveBrandGroup = async () => {
    setBusy("save-brand-group");
    try {
      const saved = await save();
      await studioApi("/detail-asset-library", "POST", {
        projectId: saved.id,
        kind: "brand",
      });
      message.success("已存为品牌资产组，后续新建详情页可一键套用");
      if (libraryOpen) void loadLibraries(libraryQuery);
    } catch (e: unknown) {
      message.error(e instanceof Error ? e.message : "保存品牌资产组失败");
    } finally {
      setBusy("");
    }
  };

  const openSyncVault = (
    kind: "garment" | "prop" | "scene",
    assetId: string,
    defaultName: string,
    defaultDesc = "",
  ) => {
    setSyncVaultKind(kind);
    setSyncVaultAssetId(assetId);
    setSyncVaultName(defaultName);
    setSyncVaultDesc(defaultDesc);
    setSyncVaultTags("");
    setSyncVaultOpen(true);
  };

  const submitSyncToVault = async () => {
    const cleanName = syncVaultName.trim();
    if (!cleanName) {
      message.warning("请填写保存到创作资产库的名称");
      return;
    }
    setSyncVaultBusy(true);
    try {
      await save();
      const tags = syncVaultTags
        .split(/[,，、\s]+/)
        .map((s) => s.trim())
        .filter(Boolean)
        .slice(0, 12);
      await studioApi(`/detail-projects/${draft.id}/sync-to-vault`, "POST", {
        kind: syncVaultKind,
        assetId: syncVaultAssetId,
        name: cleanName,
        description: syncVaultDesc.trim(),
        tags,
      });
      await queryClient.invalidateQueries({ queryKey: ["creative-assets"] });
      message.success(
        `已存入工作台「${syncVaultKind === "scene" ? "品牌场景库" : syncVaultKind === "prop" ? "品牌道具库" : "品牌服饰库"}」`,
      );
      setSyncVaultOpen(false);
    } catch (e: unknown) {
      message.error(e instanceof Error ? e.message : "同步至创作资产库失败");
    } finally {
      setSyncVaultBusy(false);
    }
  };

  const removeLinkedKnowledge = (noteId: string, title: string) => {
    const docName = `[知识库] ${title}`;
    const prevNotes: Item[] = draft.linkedLibraries?.knowledgeNotes || [];
    const nextNotes = prevNotes.filter((n) => n.id !== noteId);
    const nextDocs = Object.fromEntries(
      ["brand", "product", "scene", "person"].map((k) => [
        k,
        ((draft.assetDocuments?.[k] || []) as Item[]).filter(
          (d) => d.name !== docName,
        ),
      ]),
    );
    patch({
      assetDocuments: nextDocs,
      linkedLibraries: {
        ...draft.linkedLibraries,
        knowledgeNotes: nextNotes,
      },
    });
  };

  const patchModule = (moduleId: string, updater: (m: Item) => Item) => {
    patch({
      modules: modules.map((m) => (m.id === moduleId ? updater(m) : m)),
    });
  };

  const goPlanAndGenerate = async () => {
    setBusy("plan-go");
    try {
      await save();
      const planned = await studioApi(`/detail-projects/${draft.id}/plan`, "POST", {});
      setDraft(planned);
      if (planned.modules?.[0]?.id && !selectedModuleId) {
        setSelectedModuleId(planned.modules[0].id);
      }
      setStep("generate");
      message.success("已完成模块策划，可一键并发生成底图");
      refresh();
    } catch (e: unknown) {
      message.error(e instanceof Error ? e.message : "策划失败");
    } finally {
      setBusy("");
    }
  };

  const runQa = async () => {
    setBusy("qa");
    try {
      await save();
      const res = await studioApi(`/detail-projects/${draft.id}/qa`, "POST", {});
      setQaResult(res);
      if (res?.summary?.fail > 0 || res?.summary?.warn > 0) {
        message.warning(
          `质检完成：均分 ${res.summary.avgScore}，发现 ${(res.summary.warn || 0) + (res.summary.fail || 0)} 屏待处理`,
        );
      } else {
        message.success(`质检完成：全部 ${res.summary.total} 屏通过（均分 ${res.summary.avgScore}）`);
      }
    } catch (e: unknown) {
      message.error(e instanceof Error ? e.message : "自动质检失败");
    } finally {
      setBusy("");
    }
  };

  const exportZip = (platform: string) => {
    window.open(
      `/api/v1/aigc/detail-projects/${encodeURIComponent(draft.id)}/export-zip?platform=${encodeURIComponent(platform)}`,
      "_blank",
      "noopener,noreferrer",
    );
  };

  const selectedJob = selectedModule
    ? latestJobForModule(outputs, selectedModule.id)
    : undefined;
  const selectedRawAsset =
    selectedJob?.status === "done" ? selectedJob.outputAssetId : undefined;
  const selectedPreviewAsset =
    previewMode === "composed"
      ? selectedModule?.composedAssetId || selectedRawAsset
      : selectedRawAsset || selectedModule?.composedAssetId;

  const primaryAction =
    step === "setup" ? (
      <Space size={8}>
        {localFolder && totalLocalBoundCount > 0 && (
          <Button
            loading={busy === "local-compose"}
            onClick={() => void runLocalComposeNow()}
          >
            本机精修排版（0 上传）
          </Button>
        )}
        <Button
          type="primary"
          icon={<ArrowRightOutlined />}
          loading={busy === "plan-go"}
          onClick={() => void goPlanAndGenerate()}
        >
          策划并进入下一步
        </Button>
      </Space>
    ) : step === "generate" ? (
      <Space size={8}>
        <Button
          size="small"
          loading={busy === "qa"}
          disabled={!enabledModules.length}
          onClick={() => void runQa()}
        >
          自动质检
        </Button>
        {localFolder && totalLocalBoundCount > 0 && (
          <Button
            loading={busy === "local-compose"}
            onClick={() => void runLocalComposeNow()}
          >
            本机精修排版（0 上传）
          </Button>
        )}
        {isModelRetouch && (
          <Button
            loading={busy === "compose"}
            disabled={!enabledModules.length}
            onClick={() => void goQuickRetouchCompose()}
          >
            直接棚拍精修排版 →
          </Button>
        )}
        <Button
          type="primary"
          loading={busy === "generate"}
          disabled={!imageModel?.configured || !enabledModules.length}
          onClick={() =>
            void runAction(
              "generate",
              {},
              isModelRetouch
                ? "已并发提交真人实拍商业精修队列"
                : "已并发提交底图生成队列（最多 4 路并行）",
            )
          }
        >
          {isModelRetouch ? "AI 商业精修底图" : "一键生成底图"}
        </Button>
        <Button
          icon={<ArrowRightOutlined />}
          onClick={() => setStep("compose")}
        >
          去排版导出
        </Button>
      </Space>
    ) : (
      <Space size={8}>
        <Button
          loading={busy === "qa"}
          disabled={!enabledModules.length}
          onClick={() => void runQa()}
        >
          自动质检
        </Button>
        {localFolder && (
          <Dropdown
            menu={{
              items: [
                { key: "taobao", label: "本机导出 · 淘宝 / 天猫（750px 切片）" },
                { key: "vipshop", label: "本机导出 · 唯品会（790px）" },
                { key: "douyin", label: "本机导出 · 抖音电商（1080px）" },
                { key: "xiaohongshu", label: "本机导出 · 小红书（3:4）" },
                { key: "original", label: "本机导出 · 原图 PNG 图层" },
              ],
              onClick: ({ key }) => void runLocalComposeNow(key),
            }}
          >
            <Button
              type="primary"
              loading={busy === "local-compose"}
              icon={<FolderOpenOutlined />}
            >
              本机刷新排版导出（0 上传）
            </Button>
          </Dropdown>
        )}
        <Button
          loading={busy === "compose"}
          onClick={() =>
            void runAction(
              "compose",
              { theme: globalTheme, autoRetouch: isModelRetouch ? autoRetouch : false },
              "已免费刷新全部模块排版",
            )
          }
        >
          刷新排版（免费）
        </Button>
        <Dropdown
          menu={{
            items: [
              { key: "taobao", label: "淘宝 / 天猫（750px 自动切片）" },
              { key: "vipshop", label: "唯品会（790px + 主图 3:4）" },
              { key: "douyin", label: "抖音电商（1080px 高清）" },
              { key: "xiaohongshu", label: "小红书（3:4 图组）" },
              { key: "original", label: "原图 + 可编辑图层包" },
            ],
            onClick: ({ key }) => exportZip(key),
          }}
        >
          <Button type="primary" icon={<DownloadOutlined />}>
            导出平台切片包
          </Button>
        </Dropdown>
      </Space>
    );

  return (
    <div className="dst-root">
      <div className="dst-topbar">
        <div className="dst-steps" role="tablist" aria-label="详情页制作步骤">
          {(
            [
              ["setup", "1", "选款填料"],
              ["generate", "2", "编排与底图"],
              ["compose", "3", "排版与导出"],
            ] as const
          ).map(([key, idx, label]) => (
            <button
              key={key}
              type="button"
              role="tab"
              aria-selected={step === key}
              className={`dst-step-btn${step === key ? " is-active" : ""}`}
              onClick={() => setStep(key)}
            >
              <span className="dst-step-index">{idx}</span>
              <span>{label}</span>
            </button>
          ))}
        </div>

        <div className="dst-topbar-actions">
          <Select<number>
            size="small"
            placeholder="历史版本"
            style={{ width: 148 }}
            value={undefined}
            options={(draft.versions || []).map((v: Item) => ({
              value: v.version,
              label: `版本 ${v.version} · ${v.reason || "快照"}`,
            }))}
            onChange={(version) => {
              if (version !== undefined) {
                void runAction("restore", { version }, "已恢复历史版本");
              }
            }}
          />
          <Button
            size="small"
            icon={<SaveOutlined />}
            loading={busy === "save"}
            onClick={async () => {
              setBusy("save");
              try {
                await save();
                message.success("项目已保存");
              } catch (e: unknown) {
                message.error(e instanceof Error ? e.message : "保存失败");
              } finally {
                setBusy("");
              }
            }}
          >
            保存
          </Button>
          {primaryAction}
        </div>
      </div>

      {!status.image && (
        <Alert
          type="info"
          showIcon
          title="图像模型尚未配置，仍可先导入商品档案、编排模块并免费预览矢量数据卡排版。"
        />
      )}

      {localComposeProgress && (
        <div className="dst-local-result-bar" role="status">
          <div style={{ flex: 1, minWidth: 200 }}>
            <strong>{localComposeProgress.stage || "正在本机处理…"}</strong>
            <Progress percent={localComposeProgress.percent} size="small" style={{ margin: "4px 0 0" }} />
          </div>
        </div>
      )}

      {localComposeResult && !localComposeProgress && (
        <div className="dst-local-result-bar" role="status">
          <div className="dst-local-bar-info">
            <span className="dst-local-badge">本机成品</span>
            <strong>{localComposeResult.localOutputDir}</strong>
            <span>
              共 {localComposeResult.fileCount} 个文件 · 耗时 {localComposeResult.durationSec}s · {localComposeResult.platformLabel}
            </span>
          </div>
          <Space size={8}>
            <Button
              size="small"
              icon={<FolderOpenOutlined />}
              onClick={() =>
                void openDetailLocalOutput(localComposeResult.localOutputDir, false).catch((e: unknown) =>
                  message.error(e instanceof Error ? e.message : "打开目录失败"),
                )
              }
            >
              打开成品文件夹
            </Button>
            <Button
              size="small"
              type="primary"
              onClick={() =>
                void openDetailLocalOutput(localComposeResult.localOutputDir, true).catch((e: unknown) =>
                  message.error(e instanceof Error ? e.message : "打开预览失败"),
                )
              }
            >
              浏览器预演
            </Button>
          </Space>
        </div>
      )}

      {step === "setup" && (
        <>
          <div className="dst-mode-banner" role="radiogroup" aria-label="详情页制作模式">
            <button
              type="button"
              role="radio"
              aria-checked={isModelRetouch}
              className={`dst-mode-card${isModelRetouch ? " is-selected" : ""}`}
              onClick={() => patch({ productionMode: "model_retouch" })}
            >
              <div className="dst-mode-card-head">
                <strong>模式一 · 真人模特实拍精修排版</strong>
                <span className="dst-mode-badge">{isModelRetouch ? "当前模式" : "可选"}</span>
              </div>
              <p>
                已有真人模特身穿实拍图。AI 执行商业光影与背景精修并严格保留五官与版型，支持一键 0 元棚拍精修直出排版。
              </p>
            </button>
            <button
              type="button"
              role="radio"
              aria-checked={!isModelRetouch}
              className={`dst-mode-card${!isModelRetouch ? " is-selected" : ""}`}
              onClick={() => patch({ productionMode: "flatlay_ai" })}
            >
              <div className="dst-mode-card-head">
                <strong>模式二 · 平铺多视角纯 AI 策划设计</strong>
                <span className="dst-mode-badge">{!isModelRetouch ? "当前模式" : "可选"}</span>
              </div>
              <p>
                无真人模特，仅提供正面 / 背面 / 侧面平铺图与高清细节。纯 AI 策划静物陈列大片，也可按需选用角色库虚拟试穿。
              </p>
            </button>
          </div>

          <div className="dst-setup-grid">
          <section className="dst-card">
            <div className="dst-card-head">
              <h3>商品档案直连与基础资料</h3>
              <span>{draft.productArchive?.styleNo ? `已关联款号 ${draft.productArchive.styleNo}` : "支持搜索款号一键回填"}</span>
            </div>

            <div className="dst-archive-bar">
              <Input
                value={archiveQuery}
                prefix={<SearchOutlined />}
                placeholder="输入款号或品名从商品档案导入"
                allowClear
                onChange={(e) => setArchiveQuery(e.target.value)}
                onPressEnter={() => void searchArchive()}
              />
              <Button loading={archiveLoading} onClick={() => void searchArchive()}>
                搜索款号
              </Button>
            </div>

            {archiveResults.length > 0 && (
              <div className="dst-archive-list">
                {archiveResults.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    className="dst-archive-item"
                    disabled={Boolean(busy)}
                    onClick={() => void importProduct(item.id)}
                  >
                    {item.images?.[0]?.url && (
                      <img src={item.images[0].url} alt={item.styleNo} />
                    )}
                    <div className="dst-archive-meta">
                      <strong>{item.styleNo}</strong>
                      <small>{item.name || item.material || "点击一键导入"}</small>
                    </div>
                  </button>
                ))}
              </div>
            )}

            <Form layout="vertical">
              <Form.Item label="项目名称" htmlFor="aigc-project-name">
                <Input
                  id="aigc-project-name"
                  value={draft.name}
                  maxLength={100}
                  onChange={(e) => patch({ name: e.target.value })}
                />
              </Form.Item>
              <div className="dst-form-row">
                <Form.Item label="商品名称">
                  <Input
                    value={draft.product?.name}
                    onChange={(e) =>
                      patch({ product: { ...draft.product, name: e.target.value } })
                    }
                  />
                </Form.Item>
                <Form.Item label="品类">
                  <Input
                    value={draft.product?.category}
                    onChange={(e) =>
                      patch({
                        product: { ...draft.product, category: e.target.value },
                      })
                    }
                  />
                </Form.Item>
                <Form.Item label="主色">
                  <Input
                    value={draft.product?.primaryColor}
                    onChange={(e) =>
                      patch({
                        product: { ...draft.product, primaryColor: e.target.value },
                      })
                    }
                  />
                </Form.Item>
                <Form.Item label="面料成分">
                  <Input
                    value={draft.product?.material}
                    onChange={(e) =>
                      patch({
                        product: { ...draft.product, material: e.target.value },
                      })
                    }
                  />
                </Form.Item>
              </div>
              {(draft.linkedLibraries?.knowledgeNotes?.length > 0 ||
                draft.brand?.name ||
                draft.brand?.tone) && (
                <div className="dst-linked-bar">
                  <span className="dst-linked-label">已引用资料：</span>
                  {(draft.linkedLibraries?.knowledgeNotes || []).map((note: Item) => (
                    <Tag
                      key={note.id}
                      closable
                      onClose={() => removeLinkedKnowledge(note.id, note.title)}
                    >
                      知识库 · {note.title}
                    </Tag>
                  ))}
                  {draft.brand?.name && (
                    <Tag>品牌 · {draft.brand.name}</Tag>
                  )}
                  {draft.brand?.tone && (
                    <Tag>调性 · {draft.brand.tone}</Tag>
                  )}
                  <Button
                    type="link"
                    size="small"
                    style={{ paddingInline: 4 }}
                    onClick={() => openLibraryModal("knowledge", { knowledgeTarget: "brand" })}
                  >
                    + 引入知识库
                  </Button>
                </div>
              )}

              <Form.Item label="已确认卖点（每行一条）">
                <Input.TextArea
                  rows={3}
                  value={(draft.product?.sellingPoints || []).join("\n")}
                  onChange={(e) =>
                    patch({
                      product: {
                        ...draft.product,
                        sellingPoints: e.target.value.split("\n"),
                      },
                    })
                  }
                />
              </Form.Item>
            </Form>

            <div className={`dst-local-bar${localFolder ? " is-connected" : ""}`}>
              {localStudioSupported ? (
                localFolder ? (
                  <>
                    <div className="dst-local-bar-info">
                      <span className="dst-local-badge">本机直连 · 0 上传</span>
                      <strong>{localFolder.folderName}</strong>
                      <span>
                        已索引 {localFolder.total} 张原图（已关联 {totalLocalBoundCount} 张）
                        {localFolder.truncated ? " · 已达 200 张上限" : ""}
                      </span>
                    </div>
                    <Space size={6} wrap>
                      <Button
                        size="small"
                        loading={busy === "local-open"}
                        onClick={() => void pickLocalFolder()}
                      >
                        重选目录
                      </Button>
                      <Button
                        size="small"
                        onClick={() => void disconnectLocalFolder()}
                      >
                        断开
                      </Button>
                    </Space>
                  </>
                ) : (
                  <>
                    <div className="dst-local-bar-info">
                      <strong>本机素材免上传直连</strong>
                      <span>直接读取电脑原片路径，不上传云端即可精修排版切片；AI 生图时自动缩放轻传</span>
                    </div>
                    <Button
                      size="small"
                      icon={<FolderOpenOutlined />}
                      loading={busy === "local-open"}
                      onClick={() => void pickLocalFolder()}
                    >
                      选择本机文件夹（0 上传）
                    </Button>
                  </>
                )
              ) : (
                <>
                  <div className="dst-local-bar-info">
                    <span>使用小序 Windows 桌面端（v1.19.4+）可直接关联本机文件夹 0 上传精修排版与切片导出</span>
                  </div>
                  <a href="/downloads/xuti-setup.exe" style={{ fontSize: 12 }}>
                    下载桌面端
                  </a>
                </>
              )}
            </div>

            {isModelRetouch ? (
              <>
                <div className="dst-mode-hint">
                  模式一支持「AI 商业精修换景」与「免 AI 棚拍暗房精修直出」两种出图方式，策划时会将实拍图自动分配到各屏。
                </div>
                <div className="aigc-upload-grid">
                  {(
                    [
                      ["person", "真人模特实拍图（核心）", "model"],
                      ["product", "商品补图 / 细节参考（可选）", "product"],
                      ["brand", "品牌素材", "product"],
                      ["scene", "场景素材（可选 · 换景参考）", "scene"],
                    ] as const
                  ).map(([key, label, kind]) => {
                    const currentIds: string[] = draft.assets?.[key] || [];
                    const canSaveBrandGroup =
                      key === "brand" &&
                      (currentIds.length > 0 ||
                        Boolean(draft.brand?.name || draft.brand?.tone || draft.brand?.intro || draft.brand?.story) ||
                        Boolean(draft.assetDocuments?.brand?.length));
                    const headerExtra =
                      key === "product" ? (
                        <Button
                          size="small"
                          type="text"
                          icon={<SkinOutlined />}
                          onClick={() => openLibraryModal("creative", { creativeTarget: "product" })}
                        >
                          服饰库
                        </Button>
                      ) : key === "person" ? (
                        <Button
                          size="small"
                          type="text"
                          icon={<UserOutlined />}
                          onClick={() => openLibraryModal("characters")}
                        >
                          角色库
                        </Button>
                      ) : key === "brand" ? (
                        <>
                          <Button
                            size="small"
                            type="text"
                            icon={<BookOutlined />}
                            onClick={() =>
                              openLibraryModal("knowledge", { knowledgeTarget: "brand" })
                            }
                          >
                            知识库 / 品牌库
                          </Button>
                          {canSaveBrandGroup && (
                            <Button
                              size="small"
                              type="text"
                              loading={busy === "save-brand-group"}
                              onClick={() => void saveBrandGroup()}
                            >
                              存为品牌组
                            </Button>
                          )}
                        </>
                      ) : (
                        <>
                          <Button
                            size="small"
                            type="text"
                            icon={<EnvironmentOutlined />}
                            onClick={() => openLibraryModal("scenes", { creativeTarget: "scene" })}
                          >
                            场景库
                          </Button>
                          {currentIds.length > 0 && (
                            <Tooltip title="把当前场景图沉淀到工作台「品牌场景库」以便全站复用">
                              <Button
                                size="small"
                                type="text"
                                icon={<CloudUploadOutlined />}
                                onClick={() =>
                                  openSyncVault(
                                    "scene",
                                    currentIds[0],
                                    draft.scene?.name || `${draft.product?.name || "商品"}场景`,
                                    draft.scene?.notes || "",
                                  )
                                }
                              >
                                存入场景库
                              </Button>
                            </Tooltip>
                          )}
                        </>
                      );

                    const localKeyIds = localBindings[key] || [];
                    const localStrip =
                      localKeyIds.length > 0 ? (
                        <div className="dst-local-thumbs">
                          {localKeyIds.map((fid) => {
                            const meta = localItemById.get(fid);
                            const thumbUrl = localThumbs[fid];
                            return (
                              <div key={fid} className="dst-local-thumb-chip" title={meta?.relativePath || fid}>
                                {thumbUrl ? (
                                  <img src={thumbUrl} alt={meta?.name || "本机图片"} />
                                ) : (
                                  <div className="dst-local-thumb-placeholder">
                                    <FolderOpenOutlined />
                                  </div>
                                )}
                                <span className="dst-local-badge">本机</span>
                                <Button
                                  type="text"
                                  size="small"
                                  aria-label={`移除本机图片 ${meta?.name || ""}`}
                                  icon={<DeleteOutlined />}
                                  onClick={() => removeLocalBinding(key, fid)}
                                />
                              </div>
                            );
                          })}
                        </div>
                      ) : undefined;
                    const metaStrip =
                      key === "person" && (draft.person?.name || draft.linkedLibraries?.character?.name) ? (
                        <>
                          <div className="dst-lib-meta-strip">
                            <strong>{draft.person?.name || draft.linkedLibraries?.character?.name}</strong>
                            <span className="dst-lib-meta-text">
                              {draft.person?.identityNotes || "已关联角色资料"}
                            </span>
                          </div>
                          {localStrip}
                        </>
                      ) : key === "scene" && (draft.scene?.name || draft.scene?.notes) ? (
                        <>
                          <div className="dst-lib-meta-strip">
                            <strong>{draft.scene?.name || draft.scene?.preset || "已选场景"}</strong>
                            <span className="dst-lib-meta-text">
                              {draft.scene?.notes || "已关联场景说明"}
                            </span>
                          </div>
                          {localStrip}
                        </>
                      ) : key === "brand" && (draft.assetDocuments?.brand?.length > 0 || draft.brand?.name) ? (
                        <>
                          <div className="dst-lib-meta-strip">
                            <strong>{draft.brand?.name || "品牌资料"}</strong>
                            <span className="dst-lib-meta-text">
                              {draft.assetDocuments?.brand?.length
                                ? `已挂载 ${draft.assetDocuments.brand.length} 份参考文档`
                                : draft.brand?.tone || draft.brand?.intro || "已设置品牌资料"}
                            </span>
                          </div>
                          {localStrip}
                        </>
                      ) : localStrip;

                    return (
                      <AssetInput
                        key={key}
                        label={label}
                        kind={kind}
                        headerExtra={headerExtra}
                        metaStrip={metaStrip}
                        files={currentIds.map((id: string) => ({
                          path: id,
                          name: label,
                          mime: "image/jpeg",
                        }))}
                        onChange={(files) =>
                          patch({
                            assets: {
                              ...draft.assets,
                              [key]: files.map((f) => f.path),
                            },
                          })
                        }
                      />
                    );
                  })}
                </div>
              </>
            ) : (
              <div className="aigc-upload-grid">
                {(() => {
                  const flatlay = normalizeFlatlay(draft.flatlayAssets);
                  const flatlayItems = FLATLAY_SLOT_CONFIG.flatMap((slot) =>
                    flatlay[slot.key].map((id) => ({
                      id,
                      slot: slot.key,
                      slotLabel: slot.shortLabel,
                    })),
                  );
                  const activeSlotMeta =
                    FLATLAY_SLOT_CONFIG.find((s) => s.key === activeFlatlaySlot) ||
                    FLATLAY_SLOT_CONFIG[0];
                  const brandIds: string[] = draft.assets?.brand || [];
                  const sceneIds: string[] = draft.assets?.scene || [];
                  const personIds: string[] = draft.assets?.person || [];
                  const canSaveBrandGroup =
                    brandIds.length > 0 ||
                    Boolean(draft.brand?.name || draft.brand?.tone || draft.brand?.intro || draft.brand?.story) ||
                    Boolean(draft.assetDocuments?.brand?.length);
                  return (
                    <>
                      <div className="aigc-asset-input">
                        <div className="aigc-field-head">
                          <div className="aigc-field-label">产品平铺与细节图</div>
                          <div className="aigc-field-head-actions">
                            <Button
                              size="small"
                              type="text"
                              icon={<SkinOutlined />}
                              onClick={() =>
                                openLibraryModal("creative", {
                                  creativeTarget: "product",
                                  flatlaySlot: activeFlatlaySlot,
                                })
                              }
                            >
                              服饰库
                            </Button>
                          </div>
                        </div>

                        <div className="dst-flatlay-pills" role="tablist" aria-label="默认上传视角">
                          {FLATLAY_SLOT_CONFIG.map((slot) => {
                            const count =
                              flatlay[slot.key].length + localBindings.flatlay[slot.key].length;
                            const active = activeFlatlaySlot === slot.key;
                            return (
                              <button
                                key={slot.key}
                                type="button"
                                role="tab"
                                aria-selected={active}
                                className={`dst-flatlay-pill${active ? " is-active" : ""}`}
                                onClick={() => setActiveFlatlaySlot(slot.key)}
                              >
                                {slot.shortLabel}
                                {count > 0 ? ` ${count}` : ""}
                              </button>
                            );
                          })}
                        </div>

                        {(flatlayItems.length > 0 ||
                          FLATLAY_SLOT_CONFIG.some((s) => localBindings.flatlay[s.key].length > 0)) && (
                          <div className="dst-flatlay-items">
                            {FLATLAY_SLOT_CONFIG.flatMap((slot) =>
                              localBindings.flatlay[slot.key].map((fid) => {
                                const meta = localItemById.get(fid);
                                const thumbUrl = localThumbs[fid];
                                return (
                                  <div key={`local-${slot.key}-${fid}`} className="dst-flatlay-chip">
                                    {thumbUrl ? (
                                      <img src={thumbUrl} alt={slot.shortLabel} />
                                    ) : (
                                      <div className="dst-local-thumb-placeholder">
                                        <FolderOpenOutlined />
                                      </div>
                                    )}
                                    <span className="dst-local-badge">本机</span>
                                    <Tooltip title="点击切换视角（正面 / 背面 / 侧面 / 细节）">
                                      <button
                                        type="button"
                                        className="dst-flatlay-slot-btn"
                                        onClick={() => cycleLocalFlatlaySlot(slot.key, fid)}
                                      >
                                        {slot.shortLabel} · {meta?.name || "原片"}
                                      </button>
                                    </Tooltip>
                                    <Button
                                      type="text"
                                      size="small"
                                      aria-label={`移除本机${slot.shortLabel}图`}
                                      icon={<DeleteOutlined />}
                                      onClick={() => removeLocalFlatlayItem(slot.key, fid)}
                                    />
                                  </div>
                                );
                              }),
                            )}
                            {flatlayItems.map((item) => (
                              <div key={`${item.slot}-${item.id}`} className="dst-flatlay-chip">
                                <a
                                  href={assetUrl(item.id)}
                                  target="_blank"
                                  rel="noreferrer"
                                  title="查看原图"
                                >
                                  <img
                                    src={`${assetUrl(item.id)}?preview=1`}
                                    alt={item.slotLabel}
                                  />
                                </a>
                                <Tooltip title="点击切换视角（正面 / 背面 / 侧面 / 细节）">
                                  <button
                                    type="button"
                                    className="dst-flatlay-slot-btn"
                                    onClick={() => cycleFlatlaySlot(item.slot, item.id)}
                                  >
                                    {item.slotLabel}
                                  </button>
                                </Tooltip>
                                <Button
                                  type="text"
                                  size="small"
                                  aria-label={`移除${item.slotLabel}图`}
                                  icon={<DeleteOutlined />}
                                  onClick={() => removeFlatlayAsset(item.slot, item.id)}
                                />
                              </div>
                            ))}
                          </div>
                        )}

                        <Upload
                          multiple
                          accept=".jpg,.jpeg,.png,.webp"
                          showUploadList={false}
                          beforeUpload={async (file) => {
                            if (file.size > 20 * 1024 * 1024) {
                              message.error("单个文件须小于 20 MB");
                              return false;
                            }
                            const targetSlot = activeFlatlaySlot;
                            setFlatlayUploading((n) => n + 1);
                            try {
                              const form = new FormData();
                              form.set("file", file);
                              form.set("kind", "product");
                              const uploaded = await studioApi("/assets", "POST", form);
                              appendFlatlayAsset(targetSlot, uploaded.path);
                            } catch (e: unknown) {
                              message.error(e instanceof Error ? e.message : "上传失败");
                            } finally {
                              setFlatlayUploading((n) => Math.max(0, n - 1));
                            }
                            return false;
                          }}
                        >
                          <Button
                            icon={<UploadOutlined />}
                            loading={flatlayUploading > 0}
                          >
                            上传素材（支持多选）
                          </Button>
                        </Upload>
                        <small>
                          当前归入「{activeSlotMeta.shortLabel}」· 点击图片标签可换视角 · 单个 ≤ 20 MB
                        </small>
                      </div>

                      <AssetInput
                        label="AI 虚拟模特（可选）"
                        kind="model"
                        headerExtra={
                          <Button
                            size="small"
                            type="text"
                            icon={<UserOutlined />}
                            onClick={() => openLibraryModal("characters")}
                          >
                            角色库
                          </Button>
                        }
                        metaStrip={
                          <>
                            <div className="dst-lib-meta-strip">
                              <strong>
                                {personIds.length || localBindings.person.length
                                  ? draft.person?.name || draft.linkedLibraries?.character?.name || "已选虚拟模特"
                                  : "静物模式"}
                              </strong>
                              <span className="dst-lib-meta-text">
                                {personIds.length || localBindings.person.length
                                  ? "已开启 AI 虚拟试穿"
                                  : "不选生成静物大片，选角色自动虚拟试穿"}
                              </span>
                            </div>
                            {renderLocalBucketStrip("person")}
                          </>
                        }
                        files={personIds.map((id: string) => ({
                          path: id,
                          name: "虚拟模特",
                          mime: "image/jpeg",
                        }))}
                        onChange={(files) =>
                          patch({
                            assets: {
                              ...draft.assets,
                              person: files.map((f) => f.path),
                            },
                          })
                        }
                      />

                      <AssetInput
                        label="品牌素材"
                        kind="product"
                        headerExtra={
                          <>
                            <Button
                              size="small"
                              type="text"
                              icon={<BookOutlined />}
                              onClick={() =>
                                openLibraryModal("knowledge", { knowledgeTarget: "brand" })
                              }
                            >
                              知识库 / 品牌库
                            </Button>
                            {canSaveBrandGroup && (
                              <Button
                                size="small"
                                type="text"
                                loading={busy === "save-brand-group"}
                                onClick={() => void saveBrandGroup()}
                              >
                                存为品牌组
                              </Button>
                            )}
                          </>
                        }
                        metaStrip={
                          draft.assetDocuments?.brand?.length > 0 || draft.brand?.name || localBindings.brand.length > 0 ? (
                            <>
                              {(draft.assetDocuments?.brand?.length > 0 || draft.brand?.name) && (
                                <div className="dst-lib-meta-strip">
                                  <strong>{draft.brand?.name || "品牌资料"}</strong>
                                  <span className="dst-lib-meta-text">
                                    {draft.assetDocuments?.brand?.length
                                      ? `已挂载 ${draft.assetDocuments.brand.length} 份参考文档`
                                      : draft.brand?.tone || draft.brand?.intro || "已设置品牌资料"}
                                  </span>
                                </div>
                              )}
                              {renderLocalBucketStrip("brand")}
                            </>
                          ) : undefined
                        }
                        files={brandIds.map((id: string) => ({
                          path: id,
                          name: "品牌素材",
                          mime: "image/jpeg",
                        }))}
                        onChange={(files) =>
                          patch({
                            assets: {
                              ...draft.assets,
                              brand: files.map((f) => f.path),
                            },
                          })
                        }
                      />

                      <AssetInput
                        label="场景素材"
                        kind="scene"
                        headerExtra={
                          <>
                            <Button
                              size="small"
                              type="text"
                              icon={<EnvironmentOutlined />}
                              onClick={() => openLibraryModal("scenes", { creativeTarget: "scene" })}
                            >
                              场景库
                            </Button>
                            {sceneIds.length > 0 && (
                              <Tooltip title="把当前场景图沉淀到工作台「品牌场景库」以便全站复用">
                                <Button
                                  size="small"
                                  type="text"
                                  icon={<CloudUploadOutlined />}
                                  onClick={() =>
                                    openSyncVault(
                                      "scene",
                                      sceneIds[0],
                                      draft.scene?.name || `${draft.product?.name || "商品"}场景`,
                                      draft.scene?.notes || "",
                                    )
                                  }
                                >
                                  存入场景库
                                </Button>
                              </Tooltip>
                            )}
                          </>
                        }
                        metaStrip={
                          draft.scene?.name || draft.scene?.notes || localBindings.scene.length > 0 ? (
                            <>
                              {(draft.scene?.name || draft.scene?.notes) && (
                                <div className="dst-lib-meta-strip">
                                  <strong>{draft.scene?.name || draft.scene?.preset || "已选场景"}</strong>
                                  <span className="dst-lib-meta-text">
                                    {draft.scene?.notes || "已关联场景说明"}
                                  </span>
                                </div>
                              )}
                              {renderLocalBucketStrip("scene")}
                            </>
                          ) : undefined
                        }
                        files={sceneIds.map((id: string) => ({
                          path: id,
                          name: "场景素材",
                          mime: "image/jpeg",
                        }))}
                        onChange={(files) =>
                          patch({
                            assets: {
                              ...draft.assets,
                              scene: files.map((f) => f.path),
                            },
                          })
                        }
                      />
                    </>
                  );
                })()}
              </div>
            )}
          </section>

          <section className="dst-card">
            <div className="dst-card-head">
              <h3>目标平台与出图模式</h3>
              <span>自动匹配规范画幅</span>
            </div>

            <div className="dst-preset-grid">
              {PLATFORM_OPTIONS.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  className={`dst-choice-card${draft.platformPreset === opt.value ? " is-selected" : ""}`}
                  onClick={() =>
                    patch({
                      platformPreset: opt.value,
                      outputRatios: { ...draft.outputRatios, ...opt.ratios },
                    })
                  }
                >
                  <strong>{opt.label}</strong>
                  <span>{opt.desc}</span>
                </button>
              ))}
            </div>

            <div className="dst-card-head" style={{ marginTop: 8 }}>
              <h3>图文渲染方式</h3>
            </div>
            <div className="dst-preset-grid">
              <button
                type="button"
                className={`dst-choice-card${draft.renderMode === "layered" ? " is-selected" : ""}`}
                onClick={() => patch({ renderMode: "layered" })}
              >
                <strong>智能图文分层（推荐）</strong>
                <span>AI 只画干净底图，文字与尺码表代码叠加，零错字可秒改</span>
              </button>
              <button
                type="button"
                className={`dst-choice-card${draft.renderMode === "direct" ? " is-selected" : ""}`}
                onClick={() => patch({ renderMode: "direct" })}
              >
                <strong>AI 一体直出</strong>
                <span>由图像模型直接绘制图文，适合概念海报试稿</span>
              </button>
            </div>

            <Form layout="vertical">
              <Form.Item label="制作类型">
                <Checkbox.Group
                  value={draft.outputTypes}
                  onChange={(outputTypes) => {
                    if (outputTypes.length) patch({ outputTypes });
                  }}
                  options={[
                    { value: "detail_page", label: "详情页" },
                    { value: "main_image", label: "商品主图" },
                  ]}
                />
              </Form.Item>
            </Form>

            <Collapse
              ghost
              items={[
                {
                  key: "advanced",
                  label: "高级选项（模型 / 框架 / 克隆参考结构 / 品牌资料）",
                  children: (
                    <Form layout="vertical">
                      <Form.Item label="制作方式">
                        <Select
                          value={draft.mode}
                          onChange={(mode) => patch({ mode })}
                          options={[
                            { value: "autonomous", label: "自动策划" },
                            { value: "template_clone", label: "参考图片结构" },
                          ]}
                        />
                      </Form.Item>
                      <Form.Item label="内容框架">
                        <Select
                          value={draft.frameworkId}
                          onChange={(frameworkId) => patch({ frameworkId })}
                          options={(catalog.frameworks || []).map((f: Item) => ({
                            value: f.id,
                            label: f.name,
                          }))}
                        />
                      </Form.Item>
                      <Form.Item label="图像模型">
                        <Select
                          value={draft.imageModelId}
                          onChange={(imageModelId) => patch({ imageModelId })}
                          options={
                            Array.isArray(imageModels)
                              ? imageModels.map((m: Item, i: number) => ({
                                  value: m.id,
                                  label: `图像创作 ${i + 1}${m.configured ? "" : " · 未配置"}`,
                                }))
                              : []
                          }
                        />
                      </Form.Item>
                      <Form.Item label="品牌名称">
                        <Input
                          value={draft.brand?.name}
                          onChange={(e) =>
                            patch({ brand: { ...draft.brand, name: e.target.value } })
                          }
                        />
                      </Form.Item>
                      <Form.Item label="品牌调性">
                        <Input
                          value={draft.brand?.tone}
                          onChange={(e) =>
                            patch({ brand: { ...draft.brand, tone: e.target.value } })
                          }
                        />
                      </Form.Item>
                      <Form.Item label="品牌简介">
                        <Input.TextArea
                          rows={2}
                          value={draft.brand?.intro}
                          onChange={(e) =>
                            patch({ brand: { ...draft.brand, intro: e.target.value } })
                          }
                        />
                      </Form.Item>
                      <Form.Item label="品牌故事">
                        <Input.TextArea
                          rows={2}
                          value={draft.brand?.story}
                          onChange={(e) =>
                            patch({ brand: { ...draft.brand, story: e.target.value } })
                          }
                        />
                      </Form.Item>
                      <Form.Item label="人物名称">
                        <Input
                          value={draft.person?.name}
                          onChange={(e) =>
                            patch({ person: { ...draft.person, name: e.target.value } })
                          }
                        />
                      </Form.Item>
                      <Form.Item label="人物设定">
                        <Input.TextArea
                          rows={2}
                          value={draft.person?.identityNotes}
                          onChange={(e) =>
                            patch({
                              person: { ...draft.person, identityNotes: e.target.value },
                            })
                          }
                        />
                      </Form.Item>
                      <Form.Item label="场景名称">
                        <Input
                          value={draft.scene?.name}
                          onChange={(e) =>
                            patch({
                              scene: {
                                ...draft.scene,
                                name: e.target.value,
                                preset: e.target.value || draft.scene?.preset || "智能适配",
                              },
                            })
                          }
                        />
                      </Form.Item>
                      <Form.Item label="场景说明">
                        <Input.TextArea
                          rows={2}
                          value={draft.scene?.notes}
                          onChange={(e) =>
                            patch({ scene: { ...draft.scene, notes: e.target.value } })
                          }
                        />
                      </Form.Item>
                      {draft.mode === "template_clone" && (
                        <>
                          <AssetInput
                            label="参考详情页长图"
                            kind="product"
                            single
                            files={(draft.assets?.templates || []).map((id: string) => ({
                              path: id,
                              name: "结构参考",
                              mime: "image/jpeg",
                            }))}
                            onChange={(files) =>
                              patch({
                                assets: {
                                  ...draft.assets,
                                  templates: files.map((f) => f.path),
                                },
                              })
                            }
                          />
                          <Button
                            style={{ marginTop: 8 }}
                            disabled={!draft.assets?.templates?.length}
                            loading={busy === "analyze-template"}
                            onClick={() =>
                              void runAction(
                                "analyze-template",
                                { assetId: draft.assets.templates[0] },
                                "参考结构分析完成",
                              )
                            }
                          >
                            分析参考结构
                          </Button>
                        </>
                      )}
                      <Form.Item label="实测数据（每行：名称=数值）" style={{ marginTop: 12 }}>
                        <Input.TextArea
                          rows={3}
                          value={(draft.product?.truthFields || [])
                            .map((f: Item) => `${f.name}=${f.value}`)
                            .join("\n")}
                          onChange={(e) =>
                            patch({
                              product: {
                                ...draft.product,
                                truthFields: e.target.value
                                  .split("\n")
                                  .filter(Boolean)
                                  .map((line) => {
                                    const [name, ...value] = line.split("=");
                                    return { name, value: value.join("=") };
                                  }),
                              },
                            })
                          }
                        />
                      </Form.Item>
                    </Form>
                  ),
                },
              ]}
            />
          </section>
        </div>
        </>
      )}

      {step !== "setup" && qaResult && (
        <div className="dst-qa-bar" role="status" aria-label="自动质检结果">
          <div className="dst-qa-metrics">
            <strong>质检均分 {qaResult.summary.avgScore}</strong>
            <span>通过 {qaResult.summary.pass}</span>
            <span>待关注 {qaResult.summary.warn}</span>
            <span>未达标 {qaResult.summary.fail}</span>
          </div>
          <Space size={8}>
            <Checkbox
              checked={qaOnlyIssues}
              onChange={(e) => setQaOnlyIssues(e.target.checked)}
            >
              仅看异常屏
            </Checkbox>
          </Space>
        </div>
      )}

      {step === "generate" && (
        <>
          <div className="dst-generate-summary">
            <div className="dst-generate-meta">
              <Tag>{isModelRetouch ? "模式一：真人实拍精修" : "模式二：平铺纯 AI 策划"}</Tag>
              <strong>{stats.done} / {stats.total} 屏就绪</strong>
              <span>生成中 {stats.running}</span>
              {stats.failed > 0 && <span style={{ color: "#ef4444" }}>失败 {stats.failed}</span>}
              {stats.dataCards > 0 && <span>含 {stats.dataCards} 屏免 AI 矢量数据卡</span>}
            </div>
            <div style={{ display: "flex", alignItems: "center", gap: 12, minWidth: 240 }}>
              <Progress percent={stats.pct} size="small" style={{ flex: 1, margin: 0 }} />
              <Button
                size="small"
                loading={busy === "compile"}
                onClick={() => void runAction("compile")}
              >
                资料检查
              </Button>
            </div>
          </div>

          {compiled && (
            <Alert
              type={compiled.valid ? "success" : "warning"}
              showIcon
              closable
              onClose={() => setCompiled(undefined)}
              title={
                compiled.valid
                  ? `检查通过，共 ${compiled.units.length} 个模块就绪`
                  : "以下资料需补充"
              }
              description={compiled.issues.map((i: Item) => (
                <div key={`${i.field}-${i.message}`}>{i.message}</div>
              ))}
            />
          )}

          {!modules.length ? (
            <div className="dst-canvas-stage">
              <Empty description="尚未策划模块，请返回第一步点击「策划并进入下一步」" />
            </div>
          ) : (
            <div className="dst-workspace-grid">
              <div className="dst-card" style={{ padding: 12 }}>
                <div className="dst-module-list">
                  {modules.map((mod) => {
                    const job = latestJobForModule(outputs, mod.id);
                    const isPureData =
                      draft.renderMode === "layered" && PURE_DATA_TYPES.has(mod.type);
                    const dotClass =
                      job?.status === "done"
                        ? "is-done"
                        : job && RUNNING_STATUSES.has(job.status)
                          ? "is-running"
                          : job && ["failed", "uncertain"].includes(job.status)
                            ? "is-failed"
                            : isPureData
                              ? "is-data"
                              : "";
                    return (
                      <div
                        key={mod.id}
                        className={`dst-module-row${selectedModule?.id === mod.id ? " is-selected" : ""}`}
                        onClick={() => setSelectedModuleId(mod.id)}
                      >
                        <Checkbox
                          checked={mod.enabled !== false}
                          onClick={(e) => e.stopPropagation()}
                          onChange={(e) =>
                            patchModule(mod.id, (m) => ({
                              ...m,
                              enabled: e.target.checked,
                            }))
                          }
                        />
                        <span className={`dst-dot ${dotClass}`} />
                        <span className="dst-module-name">{mod.name}</span>
                        <Tooltip title={isPureData ? "矢量数据卡免费渲染" : "单独重绘此屏"}>
                          <Button
                            type="text"
                            size="small"
                            icon={<ReloadOutlined />}
                            disabled={!imageModel?.configured || isPureData}
                            onClick={(e) => {
                              e.stopPropagation();
                              void runAction(
                                "generate",
                                { moduleId: mod.id },
                                `已重新提交 ${mod.name}`,
                              );
                            }}
                          />
                        </Tooltip>
                      </div>
                    );
                  })}
                </div>
              </div>

              <div className="dst-canvas-stage">
                {selectedRawAsset ? (
                  <img
                    src={assetUrl(selectedRawAsset)}
                    alt={selectedModule?.name || "底图预览"}
                  />
                ) : (
                  <Empty
                    description={
                      selectedJob?.error
                        ? `未完成：${selectedJob.error}`
                        : draft.renderMode === "layered" &&
                            selectedModule &&
                            PURE_DATA_TYPES.has(selectedModule.type)
                          ? "此模块为数据表格卡，将在「排版与导出」中由代码免费精确渲染"
                          : selectedJob
                            ? `当前状态：${stateText[selectedJob.status] || selectedJob.status}`
                            : "点击顶部「一键生成底图」并发生成全套无字商业底图"
                    }
                  />
                )}
                {selectedModule && !PURE_DATA_TYPES.has(selectedModule.type) && (() => {
                  const candidatePool: Array<{ id: string; tag: string }> = isModelRetouch
                    ? (draft.assets?.person?.length
                        ? draft.assets.person
                        : draft.assets?.product || []
                      ).map((id: string, idx: number) => ({ id, tag: `实拍${idx + 1}` }))
                    : FLATLAY_SLOT_CONFIG.flatMap((slot) =>
                        (draft.flatlayAssets?.[slot.key] || []).map((id: string) => ({
                          id,
                          tag: slot.shortLabel,
                        })),
                      );
                  const bindingKey = isModelRetouch
                    ? draft.assets?.person?.length
                      ? "person_asset_ids"
                      : "product_asset_ids"
                    : "product_asset_ids";
                  const currentBound: string[] =
                    selectedModule.asset_bindings?.[bindingKey] || [];
                  if (!candidatePool.length) return null;
                  return (
                    <div className="dst-bind-strip">
                      <div className="dst-bind-strip-head">
                        <strong>
                          {isModelRetouch
                            ? "本屏选用真人实拍图"
                            : "本屏绑定平铺视角图（点击增减）"}
                        </strong>
                        <span>已选 {currentBound.length} 张</span>
                      </div>
                      <div className="dst-bind-thumbs">
                        {candidatePool.map((item) => {
                          const selected = currentBound.includes(item.id);
                          return (
                            <button
                              key={`${item.tag}-${item.id}`}
                              type="button"
                              className={`dst-bind-thumb${selected ? " is-selected" : ""}`}
                              onClick={() =>
                                patchModule(selectedModule.id, (m) => {
                                  const prevIds: string[] =
                                    m.asset_bindings?.[bindingKey] || [];
                                  const nextIds = isModelRetouch
                                    ? [item.id]
                                    : selected
                                      ? prevIds.filter((x) => x !== item.id)
                                      : [...prevIds, item.id];
                                  return {
                                    ...m,
                                    asset_bindings: {
                                      ...m.asset_bindings,
                                      [bindingKey]: nextIds,
                                    },
                                  };
                                })
                              }
                            >
                              <img src={`${assetUrl(item.id)}?preview=1`} alt={item.tag} />
                              <span className="dst-bind-thumb-tag">{item.tag}</span>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  );
                })()}
                {selectedModule && (
                  <Space wrap>
                    <Button
                      onClick={() =>
                        void runAction(
                          "compose",
                          {
                            moduleId: selectedModule.id,
                            theme: globalTheme,
                            autoRetouch: isModelRetouch ? autoRetouch : false,
                          },
                          "已生成当前屏排版预览",
                        )
                      }
                    >
                      快速排版预览（免费）
                    </Button>
                    <Button
                      disabled={!imageModel?.configured}
                      onClick={() =>
                        void runAction(
                          "generate",
                          { moduleId: selectedModule.id },
                          `已提交重绘 ${selectedModule.name}`,
                        )
                      }
                    >
                      {isModelRetouch ? "AI 精修当前屏" : "重绘当前底图"}
                    </Button>
                  </Space>
                )}
              </div>
            </div>
          )}
        </>
      )}

      {step === "compose" && (
        <div className="dst-compose-grid">
          <section className="dst-phone-stage">
            <div className="dst-phone-toolbar">
              <span style={{ fontSize: 13, fontWeight: 500 }}>
                手机端长图预演（{enabledModules.length} 屏）
              </span>
              <Segmented
                size="small"
                value={previewMode}
                onChange={(v) => setPreviewMode(v as "composed" | "raw")}
                options={[
                  { value: "composed", label: "合成成品" },
                  { value: "raw", label: "原始底图" },
                ]}
              />
            </div>
            <div className="dst-phone-frame">
              {enabledModules
                .filter((mod) => {
                  if (!qaOnlyIssues || !qaResult) return true;
                  const report = qaResult.items[mod.id];
                  return report ? report.grade !== "pass" : true;
                })
                .map((mod) => {
                const job = latestJobForModule(outputs, mod.id);
                const rawId = job?.status === "done" ? job.outputAssetId : undefined;
                const localPreviewUrl =
                  previewMode === "composed" ? localComposedPreviews[mod.id] : undefined;
                const displayId =
                  previewMode === "composed"
                    ? mod.composedAssetId || rawId
                    : rawId || mod.composedAssetId;
                return (
                  <button
                    key={mod.id}
                    type="button"
                    className={`dst-phone-slice${selectedModule?.id === mod.id ? " is-selected" : ""}`}
                    onClick={() => setSelectedModuleId(mod.id)}
                  >
                    {localPreviewUrl ? (
                      <img src={localPreviewUrl} alt={mod.name} />
                    ) : displayId ? (
                      <img src={assetUrl(displayId)} alt={mod.name} />
                    ) : (
                      <div className="dst-phone-placeholder">
                        {mod.name} · {localFolder ? "点击顶部「本机刷新排版导出」生成" : "点击右侧「刷新排版（免费）」生成"}
                      </div>
                    )}
                  </button>
                );
              })}
            </div>
          </section>

          <section className="dst-card">
            <div className="dst-card-head">
              <h3>{selectedModule?.name || "模块排版台"}</h3>
              <span>改字与换肤零费用秒级出图</span>
            </div>

            {selectedModule && qaResult?.items[selectedModule.id] && (() => {
              const report = qaResult.items[selectedModule.id];
              return (
                <div className="dst-qa-panel">
                  <div className="dst-qa-item">
                    <strong>本屏质检：{report.score} 分</strong>
                    <span className={`dst-qa-badge is-${report.grade}`}>
                      {report.grade === "pass" ? "通过" : report.grade === "warn" ? "待关注" : "未达标"}
                    </span>
                  </div>
                  {report.checks
                    .filter((c) => c.status !== "pass")
                    .map((c) => (
                      <div key={c.key} className="dst-qa-item">
                        <span>{c.label}：{c.detail}</span>
                        {c.metric && <span>{c.metric}</span>}
                      </div>
                    ))}
                  {report.grade !== "pass" && (
                    <Space size={8} style={{ marginTop: 8 }}>
                      <Button
                        size="small"
                        disabled={!imageModel?.configured}
                        onClick={() =>
                          void runAction(
                            "generate",
                            { moduleId: selectedModule.id },
                            `已提交重绘 ${selectedModule.name}`,
                          )
                        }
                      >
                        重绘此屏底图
                      </Button>
                    </Space>
                  )}
                </div>
              );
            })()}

            {isModelRetouch && (
              <div style={{ marginBottom: 12 }}>
                <Checkbox
                  checked={autoRetouch}
                  onChange={(e) => setAutoRetouch(e.target.checked)}
                >
                  开启实拍商业棚拍精修（曝光 / 白平衡 / 织物微锐化）
                </Checkbox>
              </div>
            )}

            <div className="dst-theme-grid">
              {THEME_OPTIONS.map((t) => (
                <button
                  key={t.value}
                  type="button"
                  className={`dst-theme-swatch${globalTheme === t.value ? " is-selected" : ""}`}
                  onClick={() => {
                    setGlobalTheme(t.value);
                    if (selectedModule) {
                      patchModule(selectedModule.id, (m) => ({
                        ...m,
                        overlay: { ...m.overlay, enabled: true, theme: t.value },
                      }));
                    }
                  }}
                >
                  <span
                    className="dst-swatch-dot"
                    style={{
                      background: `linear-gradient(135deg, ${t.bg} 55%, ${t.fg} 55%)`,
                    }}
                  />
                  <span>{t.label}</span>
                </button>
              ))}
            </div>

            {selectedModule && (
              <Form layout="vertical">
                <Form.Item label="标题">
                  <Input
                    value={selectedModule.content?.headline || ""}
                    onChange={(e) =>
                      patchModule(selectedModule.id, (m) => ({
                        ...m,
                        content: { ...m.content, headline: e.target.value },
                      }))
                    }
                  />
                </Form.Item>
                <Form.Item label="副标题">
                  <Input
                    value={selectedModule.content?.subheadline || ""}
                    onChange={(e) =>
                      patchModule(selectedModule.id, (m) => ({
                        ...m,
                        content: { ...m.content, subheadline: e.target.value },
                      }))
                    }
                  />
                </Form.Item>
                <div className="dst-form-row">
                  <Form.Item label="角标短语（可选）">
                    <Input
                      value={selectedModule.overlay?.badgeText || ""}
                      placeholder="如 新品首发"
                      onChange={(e) =>
                        patchModule(selectedModule.id, (m) => ({
                          ...m,
                          overlay: { ...m.overlay, badgeText: e.target.value },
                        }))
                      }
                    />
                  </Form.Item>
                  <Form.Item label="价格文字（可选）">
                    <Input
                      value={selectedModule.overlay?.priceText || ""}
                      placeholder="如 ¥399"
                      onChange={(e) =>
                        patchModule(selectedModule.id, (m) => ({
                          ...m,
                          overlay: { ...m.overlay, priceText: e.target.value },
                        }))
                      }
                    />
                  </Form.Item>
                </div>
                <Form.Item label="正文补充">
                  <Input.TextArea
                    rows={2}
                    value={selectedModule.content?.body || ""}
                    onChange={(e) =>
                      patchModule(selectedModule.id, (m) => ({
                        ...m,
                        content: { ...m.content, body: e.target.value },
                      }))
                    }
                  />
                </Form.Item>

                {PURE_DATA_TYPES.has(selectedModule.type) && (
                  <Form.Item label="结构化参数表格（零错字矢量排版）">
                    {(selectedModule.overlay?.tableRows || []).map(
                      (row: { label: string; value: string }, idx: number) => (
                        <div key={idx} className="dst-table-row">
                          <Input
                            value={row.label}
                            placeholder="参数名"
                            onChange={(e) =>
                              patchModule(selectedModule.id, (m) => {
                                const rows = [...(m.overlay?.tableRows || [])];
                                rows[idx] = { ...rows[idx], label: e.target.value };
                                return { ...m, overlay: { ...m.overlay, tableRows: rows } };
                              })
                            }
                          />
                          <Input
                            value={row.value}
                            placeholder="参数值"
                            onChange={(e) =>
                              patchModule(selectedModule.id, (m) => {
                                const rows = [...(m.overlay?.tableRows || [])];
                                rows[idx] = { ...rows[idx], value: e.target.value };
                                return { ...m, overlay: { ...m.overlay, tableRows: rows } };
                              })
                            }
                          />
                          <Button
                            type="text"
                            size="small"
                            icon={<DeleteOutlined />}
                            onClick={() =>
                              patchModule(selectedModule.id, (m) => ({
                                ...m,
                                overlay: {
                                  ...m.overlay,
                                  tableRows: (m.overlay?.tableRows || []).filter(
                                    (_: unknown, i: number) => i !== idx,
                                  ),
                                },
                              }))
                            }
                          />
                        </div>
                      ),
                    )}
                    <Button
                      size="small"
                      icon={<PlusOutlined />}
                      onClick={() =>
                        patchModule(selectedModule.id, (m) => ({
                          ...m,
                          overlay: {
                            ...m.overlay,
                            tableRows: [
                              ...(m.overlay?.tableRows || []),
                              { label: "", value: "" },
                            ],
                          },
                        }))
                      }
                    >
                      添加一行
                    </Button>
                  </Form.Item>
                )}

                <Space wrap style={{ marginTop: 8 }}>
                  <Button
                    type="primary"
                    loading={busy === "compose"}
                    onClick={() =>
                      void runAction(
                        "compose",
                        {
                          moduleId: selectedModule.id,
                          theme: globalTheme,
                          autoRetouch: isModelRetouch ? autoRetouch : false,
                        },
                        "当前屏已刷新",
                      )
                    }
                  >
                    仅刷新此屏（免费）
                  </Button>
                  <Button
                    onClick={() =>
                      void runAction("versions", { reason: "排版快照" }, "已保存版本快照")
                    }
                  >
                    存为版本
                  </Button>
                  {selectedPreviewAsset && (
                    <Button
                      icon={<DownloadOutlined />}
                      href={assetUrl(selectedPreviewAsset, true)}
                    >
                      下载单屏
                    </Button>
                  )}
                </Space>
              </Form>
            )}
          </section>
        </div>
      )}

      <Modal
        open={libraryOpen}
        width={760}
        title="从工作台创作资产库与知识库导入"
        onCancel={() => setLibraryOpen(false)}
        footer={
          <Space wrap style={{ width: "100%", justifyContent: "space-between" }}>
            <Space size={12}>
              <a
                href="/my-workspace?assistant=assets"
                target="_blank"
                rel="noreferrer"
                style={{ fontSize: 12 }}
              >
                管理创作资产库 ↗
              </a>
              <a
                href="/my-workspace?assistant=knowledge"
                target="_blank"
                rel="noreferrer"
                style={{ fontSize: 12 }}
              >
                管理知识库 ↗
              </a>
            </Space>
            <Button onClick={() => setLibraryOpen(false)}>关闭</Button>
          </Space>
        }
      >
        <Segmented
          block
          value={libraryTab}
          onChange={(val) => setLibraryTab(val as LibraryTab)}
          options={[
            {
              value: "characters",
              label: `形象库 (${libraries.characters.length})`,
              icon: <UserOutlined />,
            },
            {
              value: "scenes",
              label: `场景库 (${libraries.scenes.length})`,
              icon: <EnvironmentOutlined />,
            },
            {
              value: "knowledge",
              label: `知识库 (${libraries.knowledgeNotes.length})`,
              icon: <BookOutlined />,
            },
            {
              value: "creative",
              label: `服饰与道具 (${libraries.garments.length + libraries.props.length})`,
              icon: <ToolOutlined />,
            },
            {
              value: "groups",
              label: `资产组 (${libraries.assetGroups.length})`,
              icon: <FolderOpenOutlined />,
            },
          ]}
        />

        <div className="dst-lib-toolbar">
          <Input
            allowClear
            prefix={<SearchOutlined />}
            placeholder="搜索角色、场景、服饰道具、知识库标题或正文"
            value={libraryQuery}
            onChange={(e) => setLibraryQuery(e.target.value)}
          />
          <Button
            icon={<ReloadOutlined />}
            loading={libraryLoading}
            onClick={() => void loadLibraries(libraryQuery)}
          >
            刷新
          </Button>
        </div>

        {libraryTab === "characters" && (
          <div className="dst-lib-options">
            <span>导入方式：</span>
            <Segmented
              size="small"
              value={characterImportMode}
              onChange={(val) => setCharacterImportMode(val as "replace" | "append")}
              options={[
                { value: "replace", label: "替换人物原图" },
                { value: "append", label: "追加到现有图" },
              ]}
            />
          </div>
        )}

        {libraryTab === "knowledge" && (
          <div className="dst-lib-options">
            <Space size={8} wrap>
              <span>导入用途：</span>
              <Select<string>
                size="small"
                style={{ width: 148 }}
                value={knowledgeTargetKind}
                onChange={(v) =>
                  setKnowledgeTargetKind(v as "brand" | "product" | "scene" | "person")
                }
                options={[
                  { value: "brand", label: "品牌资料与卖点" },
                  { value: "product", label: "商品资料与卖点" },
                  { value: "scene", label: "场景氛围说明" },
                  { value: "person", label: "人物设定补充" },
                ]}
              />
            </Space>
            <Checkbox
              checked={knowledgeApplyExtracted}
              onChange={(e) => setKnowledgeApplyExtracted(e.target.checked)}
            >
              自动提取并回填表单字段
            </Checkbox>
          </div>
        )}

        {libraryTab === "creative" && (
          <div className="dst-lib-options">
            <Space size={8} wrap>
              <span>导入位置：</span>
              <Segmented
                size="small"
                value={creativeTargetKind}
                onChange={(val) => {
                  const next = val as "product" | "brand" | "scene";
                  setCreativeTargetKind(next);
                  if (next !== "product") setCreativeFlatlaySlot(undefined);
                }}
                options={[
                  { value: "product", label: "商品原图" },
                  { value: "brand", label: "品牌素材" },
                  { value: "scene", label: "场景素材" },
                ]}
              />
            </Space>
            {creativeTargetKind === "product" && !isModelRetouch && (
              <Space size={6} wrap>
                <span>平铺视角：</span>
                <Select<string>
                  size="small"
                  allowClear
                  placeholder="通用商品图"
                  style={{ width: 132 }}
                  value={creativeFlatlaySlot}
                  onChange={(val) => setCreativeFlatlaySlot(val as FlatlaySlot | undefined)}
                  options={FLATLAY_SLOT_CONFIG.map((slot) => ({
                    value: slot.key,
                    label: slot.shortLabel,
                  }))}
                />
              </Space>
            )}
          </div>
        )}

        <Spin spinning={libraryLoading}>
          {libraryTab === "characters" && (
            <div className="dst-lib-grid">
              {libraries.characters.length ? (
                libraries.characters.map((ch) => (
                  <div key={ch.id} className="dst-lib-card">
                    <div className="dst-lib-card-main">
                      {ch.views[0]?.url ? (
                        <img src={ch.views[0].url} alt={ch.name} className="dst-lib-thumb" />
                      ) : (
                        <div className="dst-lib-thumb-placeholder">
                          <UserOutlined />
                        </div>
                      )}
                      <div className="dst-lib-card-info">
                        <strong>{ch.name}</strong>
                        <small>
                          {ch.views.length}/4 视角
                          {ch.voiceName ? ` · 音色 ${ch.voiceName}` : ""}
                        </small>
                        <p>{ch.persona || "暂无人设描述"}</p>
                      </div>
                    </div>
                    {ch.views.length > 0 && (
                      <div className="dst-lib-views">
                        {ch.views.map((v) => (
                          <Tooltip key={v.assetId} title={v.label}>
                            <img src={v.url} alt={v.label} />
                          </Tooltip>
                        ))}
                      </div>
                    )}
                    <div className="dst-lib-card-foot">
                      <span className="dst-lib-tags">
                        {ch.authorized ? <Tag>已授权出镜</Tag> : null}
                      </span>
                      <Button
                        size="small"
                        type="primary"
                        loading={libraryImportingId === `char:${ch.id}`}
                        disabled={Boolean(libraryImportingId)}
                        onClick={() =>
                          void importFromLibrary(
                            {
                              source: "character",
                              characterId: ch.id,
                              mode: characterImportMode,
                            },
                            `char:${ch.id}`,
                            (s) =>
                              s.notice
                                ? String(s.notice)
                                : `已导入角色「${ch.name}」（${s.importedImages || 0} 张视图${s.unlockedModules ? `，已解锁 ${s.unlockedModules} 个模特模块` : ""}）`,
                          )
                        }
                      >
                        一键导入
                      </Button>
                    </div>
                  </div>
                ))
              ) : (
                <div className="dst-lib-empty">
                  <Empty description="形象库暂无角色，可前往工作台「创作资产库」新建" />
                </div>
              )}
            </div>
          )}

          {libraryTab === "scenes" && (
            <div className="dst-lib-grid">
              {libraries.scenes.length ? (
                libraries.scenes.map((scene) => (
                  <div key={scene.id} className="dst-lib-card">
                    <div className="dst-lib-card-main">
                      {scene.previewUrl ? (
                        <img
                          src={scene.previewUrl}
                          alt={scene.name}
                          className="dst-lib-thumb"
                        />
                      ) : (
                        <div className="dst-lib-thumb-placeholder">
                          <EnvironmentOutlined />
                        </div>
                      )}
                      <div className="dst-lib-card-info">
                        <strong>{scene.name}</strong>
                        <p>{scene.description || "无场景描述"}</p>
                      </div>
                    </div>
                    <div className="dst-lib-card-foot">
                      <div className="dst-lib-tags">
                        {scene.tags.slice(0, 3).map((tag) => (
                          <Tag key={tag}>{tag}</Tag>
                        ))}
                      </div>
                      <Button
                        size="small"
                        type="primary"
                        loading={libraryImportingId === `scene:${scene.id}`}
                        disabled={Boolean(libraryImportingId)}
                        onClick={() =>
                          void importFromLibrary(
                            {
                              source: "creative_asset",
                              assetId: scene.id,
                              targetKind: "scene",
                              mode: "replace",
                            },
                            `scene:${scene.id}`,
                            (s) =>
                              `已导入场景「${scene.name}」${s.importedImages ? "及参考图" : "说明"}`,
                          )
                        }
                      >
                        选为场景
                      </Button>
                    </div>
                  </div>
                ))
              ) : (
                <div className="dst-lib-empty">
                  <Empty description="场景库暂无素材，可先在工作台「创作资产库 → 场景库」添加" />
                </div>
              )}
            </div>
          )}

          {libraryTab === "knowledge" && (
            <div className="dst-lib-list">
              {!libraries.knowledgeAvailable ? (
                <Alert
                  type="info"
                  showIcon
                  title="当前账号尚未开通工作台知识库权限，仍可正常使用形象库、场景库与资产组。"
                />
              ) : libraries.knowledgeNotes.length ? (
                libraries.knowledgeNotes.map((note) => (
                  <div key={note.id} className="dst-lib-note-row">
                    <div className="dst-lib-note-copy">
                      <div className="dst-lib-note-head">
                        <strong>{note.title}</strong>
                        <Tag>{note.category}</Tag>
                        {note.tags.slice(0, 2).map((tag) => (
                          <Tag key={tag}>{tag}</Tag>
                        ))}
                      </div>
                      <p>{note.excerpt || "（无正文摘要）"}</p>
                    </div>
                    <Button
                      size="small"
                      type="primary"
                      loading={libraryImportingId === `note:${note.id}`}
                      disabled={Boolean(libraryImportingId)}
                      onClick={() =>
                        void importFromLibrary(
                          {
                            source: "knowledge",
                            noteId: note.id,
                            targetKind: knowledgeTargetKind,
                            applyExtracted: knowledgeApplyExtracted,
                          },
                          `note:${note.id}`,
                          (s) => {
                            const parts: string[] = [];
                            if (Array.isArray(s.appliedFields) && s.appliedFields.length) {
                              parts.push(`已回填${s.appliedFields.join("、")}`);
                            }
                            if (s.addedSellingPoints) {
                              parts.push(`新增 ${s.addedSellingPoints} 条卖点`);
                            }
                            if (s.addedTruthFields) {
                              parts.push(`新增 ${s.addedTruthFields} 项参数`);
                            }
                            return parts.length
                              ? `已引入《${note.title}》（${parts.join("，")}）`
                              : `已将《${note.title}》挂载为参考文档`;
                          },
                        )
                      }
                    >
                      引入
                    </Button>
                  </div>
                ))
              ) : (
                <div className="dst-lib-empty">
                  <Empty description="未找到本人可导入的知识库笔记（保密授权笔记受隔离保护不可导入）" />
                </div>
              )}
            </div>
          )}

          {libraryTab === "creative" && (
            <div className="dst-lib-grid">
              {[...libraries.garments, ...libraries.props].length ? (
                [...libraries.garments, ...libraries.props].map((item) => (
                  <div key={item.id} className="dst-lib-card">
                    <div className="dst-lib-card-main">
                      {item.previewUrl ? (
                        <img
                          src={item.previewUrl}
                          alt={item.name}
                          className="dst-lib-thumb"
                        />
                      ) : (
                        <div className="dst-lib-thumb-placeholder">
                          {item.kind === "garment" ? <SkinOutlined /> : <ToolOutlined />}
                        </div>
                      )}
                      <div className="dst-lib-card-info">
                        <strong>{item.name}</strong>
                        <small>{item.kind === "garment" ? "服饰库" : "道具库"}</small>
                        <p>{item.description || "无描述"}</p>
                      </div>
                    </div>
                    <div className="dst-lib-card-foot">
                      <div className="dst-lib-tags">
                        {item.tags.slice(0, 3).map((tag) => (
                          <Tag key={tag}>{tag}</Tag>
                        ))}
                      </div>
                      <Button
                        size="small"
                        type="primary"
                        loading={libraryImportingId === `creative:${item.id}`}
                        disabled={Boolean(libraryImportingId)}
                        onClick={() =>
                          void importFromLibrary(
                            {
                              source: "creative_asset",
                              assetId: item.id,
                              targetKind: creativeTargetKind,
                              mode: "append",
                              ...(creativeTargetKind === "product" && creativeFlatlaySlot
                                ? { flatlaySlot: creativeFlatlaySlot }
                                : {}),
                            },
                            `creative:${item.id}`,
                            () =>
                              `已将「${item.name}」导入${creativeTargetKind === "brand" ? "品牌素材" : creativeTargetKind === "scene" ? "场景素材" : "商品原图"}`,
                          )
                        }
                      >
                        导入
                      </Button>
                    </div>
                  </div>
                ))
              ) : (
                <div className="dst-lib-empty">
                  <Empty description="服饰库与道具库暂无素材" />
                </div>
              )}
            </div>
          )}

          {libraryTab === "groups" && (
            <div className="dst-lib-grid">
              {libraries.assetGroups.length ? (
                libraries.assetGroups.map((group) => (
                  <div key={group.id} className="dst-lib-card">
                    <div className="dst-lib-card-main">
                      {group.coverUrl ? (
                        <img
                          src={group.coverUrl}
                          alt={group.name}
                          className="dst-lib-thumb"
                        />
                      ) : (
                        <div className="dst-lib-thumb-placeholder">
                          <FolderOpenOutlined />
                        </div>
                      )}
                      <div className="dst-lib-card-info">
                        <strong>{group.name}</strong>
                        <small>
                          {GROUP_KIND_LABELS[group.kind] || group.kind}资产组 · {group.imageCount} 图
                          {group.documentCount ? ` · ${group.documentCount} 文档` : ""}
                        </small>
                        <p>{group.summary || "长期复用的详情页资产组"}</p>
                      </div>
                    </div>
                    <div className="dst-lib-card-foot">
                      <Tag>{group.origin === "personal" ? "个人库" : "详情页组"}</Tag>
                      <Button
                        size="small"
                        type="primary"
                        loading={libraryImportingId === `group:${group.id}`}
                        disabled={Boolean(libraryImportingId)}
                        onClick={() =>
                          void importFromLibrary(
                            { source: "detail_group", groupId: group.id },
                            `group:${group.id}`,
                            () => `已套用资产组「${group.name}」`,
                          )
                        }
                      >
                        一键套用
                      </Button>
                    </div>
                  </div>
                ))
              ) : (
                <div className="dst-lib-empty">
                  <Empty description="暂无长期资产组，可在品牌素材区点击「存为品牌组」沉淀" />
                </div>
              )}
            </div>
          )}
        </Spin>
      </Modal>

      <Modal
        open={syncVaultOpen}
        title="沉淀到工作台创作资产库"
        onCancel={() => setSyncVaultOpen(false)}
        confirmLoading={syncVaultBusy}
        okText="保存至工作台"
        onOk={() => void submitSyncToVault()}
      >
        <Form layout="vertical">
          <Form.Item label="目标分类">
            <Select<string>
              value={syncVaultKind}
              onChange={(v) => setSyncVaultKind(v as "garment" | "prop" | "scene")}
              options={[
                { value: "scene", label: "品牌场景库" },
                { value: "garment", label: "品牌服饰库" },
                { value: "prop", label: "品牌道具库" },
              ]}
            />
          </Form.Item>
          <Form.Item label="资产名称" required>
            <Input
              maxLength={60}
              value={syncVaultName}
              onChange={(e) => setSyncVaultName(e.target.value)}
            />
          </Form.Item>
          <Form.Item label="资产描述">
            <Input.TextArea
              rows={3}
              maxLength={800}
              value={syncVaultDesc}
              onChange={(e) => setSyncVaultDesc(e.target.value)}
            />
          </Form.Item>
          <Form.Item label="标签（逗号或空格分隔）">
            <Input
              placeholder="例如：极简棚拍, 暖光, 羊绒"
              value={syncVaultTags}
              onChange={(e) => setSyncVaultTags(e.target.value)}
            />
          </Form.Item>
        </Form>
      </Modal>
    </div>
  );
}
