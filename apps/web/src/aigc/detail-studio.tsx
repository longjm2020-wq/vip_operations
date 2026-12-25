/**
 * 极简三步「电商详情页高定工作室」（重构容器）：
 * 1. 选款填料（[图A]~[图D] 清晰映射 + 9 大平台快选 + 实时非遗/国标尺码推算）
 * 2. 分镜生图 & 提示词（解析图先行锁死细节 + 高定 7 段式 Prompt 工作台 + Markdown 工作包导出）
 * 3. 杂志排版与导出（长图/主图/解析图三视图预演 + 新中式莫兰迪换肤 + 全平台切片 ZIP）
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Alert,
  App,
  Button,
  Checkbox,
  Dropdown,
  Input,
  Modal,
  Popover,
  Progress,
  Space,
  Tooltip,
  type MenuProps,
} from "antd";
import {
  ArrowRightOutlined,
  BookOutlined,
  CheckCircleFilled,
  CopyOutlined,
  DownloadOutlined,
  EllipsisOutlined,
  ExperimentOutlined,
  FolderOpenOutlined,
  LockOutlined,
  ReloadOutlined,
  SaveOutlined,
  SettingOutlined,
  SunOutlined,
  ThunderboltOutlined,
} from "@ant-design/icons";
import { queryClient } from "../api";
import {
  canUseLocalDetailStudio,
  canUseLocalFaceLock,
  clearDetailLocalSessions,
  loadDetailLocalThumb,
  openDetailLocalFolder,
  openDetailLocalOutput,
  prepareDetailLocalAiFile,
  runDetailLocalCompose,
  runDetailLocalFaceSwap,
  type DetailLocalComposeResult,
  type DetailLocalFolderSession,
} from "../desktop-client";
import { studioApi, assetPreviewUrl, type Item } from "./api";
import { AigcKnowledgeBar } from "./knowledge-bridge";
import type { AigcKnowledgeHitSummary } from "../../../../packages/contracts/src/aigc-knowledge";
import {
  OVERLAY_ELEMENTS_SCHEMA_VERSION,
  buildDefaultOverlayElements,
  isDetectedElementDirty,
  type DetailOverlayElement,
} from "../../../../packages/aigc-engine/vendor/shared/detail-overlay-layout.mjs";
import { SetupStep } from "./detail-studio/SetupStep";
import { StudioWorkspaceStep } from "./detail-studio/StudioWorkspaceStep";
import {
  startBackgroundExportTask,
  useExportDownloads,
} from "./detail-studio/export-download-manager";
import { computeAutoContrastForUrl } from "./detail-studio/InteractiveOverlayCanvas";
import { LibraryModals } from "./detail-studio/LibraryModals";
import {
  EMPTY_FLATLAY,
  PURE_DATA_TYPES,
  RUNNING_STATUSES,
  XUTI_DEMO_PATCH,
  activeRawAssetForModule,
  latestJobForModule,
  normalizeFlatlay,
  type DefaultPresetSummary,
  type DetailLibrariesPayload,
  type EditorialPackPayload,
  type FlatlaySlot,
  type LibraryTab,
  type ProductionMode,
  type QaSummaryPayload,
  type StudioStep,
} from "./detail-studio/types";
import "./detail-studio.css";

const EXPORT_PLATFORM_LABELS: Record<string, string> = {
  taobao: "天猫 / 淘宝切片包",
  jd: "京东切片包",
  vipshop: "唯品会切片包",
  douyin: "抖音电商切片包",
  xiaohongshu: "小红书图组包",
  pdd: "拼多多切片包",
  wechat: "微信小店切片包",
  dewu: "得物切片包",
  overseas: "Amazon / Shopify 切片包",
  original: "透明分层 PNG + PSD 图层包",
};

export interface DetailStudioProps {
  initial: Item;
  catalog: Item;
  status: Item;
  tasks: Item[];
  refresh: () => void;
  onDirty: (value: boolean) => void;
  onRefreshAll?: () => void;
  onOpenSettings?: () => void;
  settingsLabel?: string;
}

export function DetailStudio({
  initial,
  catalog,
  status,
  refresh,
  onDirty,
  onRefreshAll,
  onOpenSettings,
  settingsLabel,
}: DetailStudioProps) {
  const { message } = App.useApp();
  const [draft, setDraft] = useState<Item>(() => ({
    ...initial,
    renderMode: initial.renderMode || "layered",
    productionMode: (initial.productionMode as ProductionMode) || "flatlay_ai",
    flatlayAssets: initial.flatlayAssets || { ...EMPTY_FLATLAY },
    platformPreset: initial.platformPreset || "taobao",
    editorialConfig: initial.editorialConfig || {
      visualStylePreset: "morandi_orient",
      includeParseSheet: true,
      compactLuxury: true,
      modelShotCount: 4,
      stageBatchSize: 10,
      overflowMode: "expand",
      promptPrefixEnabled: true,
      copyLanguage: "简体中文",
    },
    personFit: initial.personFit || {
      autoInferSizeChart: true,
      sizeStandard: "GB/T 1335.2-2008",
      targetSizeRange: "S-XL",
    },
  }));
  const [step, setStep] = useState<StudioStep>(() =>
    initial.modules?.length ? "studio" : "setup",
  );
  const [outputs, setOutputs] = useState<Item[]>(initial.jobs || []);
  const [selectedModuleId, setSelectedModuleId] = useState<string>(
    initial.modules?.[0]?.id || "",
  );
  const [previewMode, setPreviewMode] = useState<"composed" | "raw">("composed");
  const [globalTheme, setGlobalTheme] = useState<string>("morandi_orient");
  const [autoRetouch, setAutoRetouch] = useState(true);
  const [busy, setBusy] = useState("");
  const [compiled, setCompiled] = useState<Item>();
  const [editorialPack, setEditorialPack] = useState<EditorialPackPayload>();
  const [defaultPreset, setDefaultPreset] = useState<DefaultPresetSummary | null>(null);
  const [batchModalOpen, setBatchModalOpen] = useState(false);
  const [batchQuery, setBatchQuery] = useState("");
  const [batchCandidates, setBatchCandidates] = useState<Item[]>([]);
  const [batchSelectedIds, setBatchSelectedIds] = useState<string[]>([]);
  const [batchCreated, setBatchCreated] = useState<Array<{ id: string; name: string; styleNo: string; moduleCount: number }>>([]);
  const [batchLoading, setBatchLoading] = useState(false);
  const [archiveQuery, setArchiveQuery] = useState("");
  const [archiveResults, setArchiveResults] = useState<Item[]>([]);
  const [archiveLoading, setArchiveLoading] = useState(false);
  const [qaResult, setQaResult] = useState<QaSummaryPayload>();
  const [faceLockProgress, setFaceLockProgress] = useState<{
    moduleId: string;
    percent: number;
    stage: string;
  } | null>(null);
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

  // Windows 小序桌面端本机素材文件夹直连
  const localStudioSupported = canUseLocalDetailStudio();
  const localFaceLockSupported = canUseLocalFaceLock();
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

  // 知识库 AI 一键策划状态（电商详情页制作）
  const [kbConfig, setKbConfig] = useState<{
    knowledgeEnabled: boolean;
    knowledgeNoteIds: string[];
  }>(() => ({
    knowledgeEnabled: initial.knowledgeConfig?.enabled !== false,
    knowledgeNoteIds: Array.isArray(initial.knowledgeConfig?.noteIds)
      ? initial.knowledgeConfig.noteIds
      : [],
  }));
  const [kbHits, setKbHits] = useState<AigcKnowledgeHitSummary[]>(() =>
    Array.isArray(initial.knowledgeConfig?.lastHits)
      ? initial.knowledgeConfig.lastHits
      : [],
  );
  const [kbEnhancing, setKbEnhancing] = useState(false);

  // 原图识别元素 & 即改即刷新静默同步状态
  const [anchorModalOpen, setAnchorModalOpen] = useState(false);
  const [extractingModuleIds, setExtractingModuleIds] = useState<Record<string, boolean>>({});
  const [splittingModuleId, setSplittingModuleId] = useState("");
  const [autoSyncState, setAutoSyncState] = useState<"idle" | "saving" | "saved">("idle");
  const rootRef = useRef<HTMLDivElement | null>(null);
  const latestDraftRef = useRef<Item>(draft);
  latestDraftRef.current = draft;
  const outputsRef = useRef<Item[]>(outputs);
  outputsRef.current = outputs;
  const autoSyncTimerRef = useRef<number | undefined>(undefined);
  const savedResetTimerRef = useRef<number | undefined>(undefined);
  const syncSeqRef = useRef(0);
  const autoExtractedRef = useRef<Set<string>>(new Set());
  const autoContrastedRef = useRef<Set<string>>(new Set());
  const inFlightExtractKeysRef = useRef<Set<string>>(new Set());
  const extractFailCountRef = useRef<Map<string, number>>(new Map());
  const preloadEpochRef = useRef(0);

  useEffect(() => {
    return () => {
      if (autoSyncTimerRef.current !== undefined) {
        window.clearTimeout(autoSyncTimerRef.current);
      }
      if (savedResetTimerRef.current !== undefined) {
        window.clearTimeout(savedResetTimerRef.current);
      }
    };
  }, []);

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

  const patch = (values: Item) => {
    setDraft((prev: Item) => ({ ...prev, ...values }));
    onDirty(true);
  };

  const patchModule = (moduleId: string, updater: (m: Item) => Item) => {
    setDraft((prev: Item) => {
      const next = {
        ...prev,
        modules: (prev.modules || []).map((m: Item) =>
          m.id === moduleId ? updater(m) : m,
        ),
      };
      latestDraftRef.current = next;
      return next;
    });
    onDirty(true);
  };

  /** 即改即刷新：防抖静默保存项目并单屏刷新合成图，绝不覆盖用户在请求期间的新编辑。 */
  const scheduleAutoSync = useCallback(
    (moduleId: string) => {
      if (autoSyncTimerRef.current !== undefined) {
        window.clearTimeout(autoSyncTimerRef.current);
      }
      setAutoSyncState("saving");
      const seq = ++syncSeqRef.current;
      autoSyncTimerRef.current = window.setTimeout(() => {
        autoSyncTimerRef.current = undefined;
        const snapshot = latestDraftRef.current;
        void (async () => {
          try {
            await studioApi(`/detail-projects/${snapshot.id}`, "PATCH", snapshot);
            if (seq !== syncSeqRef.current) return;
            const mod = (snapshot.modules || []).find((m: Item) => m.id === moduleId);
            if (mod && mod.type !== "parse_sheet") {
              const res = await studioApi(`/detail-projects/${snapshot.id}/compose`, "POST", {
                moduleId,
                theme: globalTheme,
                autoRetouch: isModelRetouch ? autoRetouch : false,
              });
              const updatedAssetId = res?.composed?.[0]?.assetId;
              if (updatedAssetId && seq === syncSeqRef.current) {
                setDraft((prev: Item) => ({
                  ...prev,
                  modules: (prev.modules || []).map((m: Item) =>
                    m.id === moduleId ? { ...m, composedAssetId: updatedAssetId } : m,
                  ),
                }));
              }
            }
            if (seq === syncSeqRef.current) {
              onDirty(false);
              setAutoSyncState("saved");
              if (savedResetTimerRef.current !== undefined) {
                window.clearTimeout(savedResetTimerRef.current);
              }
              savedResetTimerRef.current = window.setTimeout(() => {
                savedResetTimerRef.current = undefined;
                setAutoSyncState((cur) => (cur === "saved" ? "idle" : cur));
              }, 2500);
            }
          } catch (e: unknown) {
            if (seq === syncSeqRef.current) {
              setAutoSyncState("idle");
              message.error(e instanceof Error ? e.message : "自动保存刷新失败");
            }
          }
        })();
      }, 650);
    },
    [autoRetouch, globalTheme, isModelRetouch, message, onDirty],
  );

  const commitModuleChange = useCallback(
    (moduleId: string, updater: (m: Item) => Item) => {
      patchModule(moduleId, updater);
      scheduleAutoSync(moduleId);
    },
    [scheduleAutoSync],
  );

  /** 调用后端视觉模型识别当前屏底图中真实已有的文字/标签元素（支持静默预加载并发去重、旧缓存升级与防覆盖）。 */
  const extractModuleElements = useCallback(
    async (moduleId: string, force = false, silent = false) => {
      const targetProjId = latestDraftRef.current.id;
      if (!targetProjId) return;
      const currentMod = (latestDraftRef.current.modules || []).find(
        (m: Item) => m.id === moduleId,
      );
      const rawId = currentMod
        ? activeRawAssetForModule(currentMod, outputsRef.current) || ""
        : "";
      const cacheKey = rawId ? `${moduleId}:${rawId}` : "";
      if (!force && cacheKey && inFlightExtractKeysRef.current.has(cacheKey)) {
        return;
      }
      if (force && silent && cacheKey && inFlightExtractKeysRef.current.has(cacheKey)) {
        return;
      }
      if (cacheKey) inFlightExtractKeysRef.current.add(cacheKey);
      setExtractingModuleIds((prev) => ({ ...prev, [moduleId]: true }));
      try {
        const res = await studioApi(`/detail-projects/${targetProjId}/extract-elements`, "POST", {
          moduleId,
          force,
        });
        if (cacheKey) extractFailCountRef.current.delete(cacheKey);
        if (res && Array.isArray(res.elements)) {
          setDraft((prev: Item) => {
            if (prev.id !== targetProjId) return prev;
            return {
              ...prev,
              modules: (prev.modules || []).map((m: Item) => {
                if (m.id !== moduleId) return m;
                // 静默预加载/旧缓存升级期间若用户已编辑过同源元素或切换了底图，则保留用户最新状态
                if (!force || silent) {
                  const latestRaw = activeRawAssetForModule(m, outputsRef.current) || "";
                  if (res.sourceAssetId && latestRaw && latestRaw !== res.sourceAssetId) {
                    return m;
                  }
                  if (
                    m.overlay?.elementsSourceAssetId === res.sourceAssetId &&
                    Array.isArray(m.overlay?.elements) &&
                    m.overlay.elements.some((el: DetailOverlayElement) => isDetectedElementDirty(el))
                  ) {
                    return m;
                  }
                }
                return {
                  ...m,
                  overlay: {
                    ...m.overlay,
                    enabled: true,
                    elements: res.elements,
                    ...(res.sourceAssetId ? { elementsSourceAssetId: res.sourceAssetId } : {}),
                    elementsVersion: res.elementsVersion ?? OVERLAY_ELEMENTS_SCHEMA_VERSION,
                  },
                };
              }),
            };
          });
          if (force && !silent) {
            message.success(
              res.elements.length
                ? `已识别图中 ${res.elements.length} 处文字元素，点击即可编辑`
                : "未识别到独立文字区域，可使用「框选局部改字」",
            );
          }
        }
      } catch (e: unknown) {
        if ((!force || silent) && cacheKey) {
          const nextFails = (extractFailCountRef.current.get(cacheKey) || 0) + 1;
          extractFailCountRef.current.set(cacheKey, nextFails);
          // 偶发失败允许自动重试一次
          if (nextFails < 2) autoExtractedRef.current.delete(silent ? `upgrade:${cacheKey}` : cacheKey);
        }
        if (force && !silent) {
          message.error(e instanceof Error ? e.message : "识别图中元素失败");
        }
      } finally {
        if (cacheKey) inFlightExtractKeysRef.current.delete(cacheKey);
        setExtractingModuleIds((prev) => {
          if (!prev[moduleId]) return prev;
          const next = { ...prev };
          delete next[moduleId];
          return next;
        });
      }
    },
    [message],
  );

  /** 方案 B：将一体直出成图一键拆分为「纯净无字底图 + 独立透明前景图层」（LOGO 自动优先替换为图A 透明底）。 */
  const splitModuleLayers = useCallback(
    async (moduleId: string) => {
      const targetProjId = latestDraftRef.current.id;
      if (!targetProjId) return;
      setSplittingModuleId(moduleId);
      try {
        const res = await studioApi(`/detail-projects/${targetProjId}/split-layers`, "POST", {
          moduleId,
          replaceLogoWithBrandAsset: true,
        });
        if (res?.project) {
          setDraft(res.project);
          latestDraftRef.current = res.project;
        } else if (res && Array.isArray(res.elements)) {
          setDraft((prev: Item) => ({
            ...prev,
            modules: (prev.modules || []).map((m: Item) =>
              m.id === moduleId
                ? {
                    ...m,
                    composedAssetId: res.composedAssetId || m.composedAssetId,
                    overlay: {
                      ...m.overlay,
                      enabled: true,
                      elements: res.elements,
                      ...(res.cleanBaseAssetId ? { cleanBaseAssetId: res.cleanBaseAssetId } : {}),
                      elementsVersion: OVERLAY_ELEMENTS_SCHEMA_VERSION,
                    },
                  }
                : m,
            ),
          }));
        }
        onDirty(false);
        message.success("已拆分为独立透明图层，底图与文字已完全分离");
      } catch (e: unknown) {
        message.error(e instanceof Error ? e.message : "拆分透明图层失败");
      } finally {
        setSplittingModuleId((cur) => (cur === moduleId ? "" : cur));
      }
    },
    [message, onDirty],
  );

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
        else if (isModelRetouch) product.push(item.id);
        else flatlay.front.push(item.id);
      }
      if (isModelRetouch && !person.length && product.length) {
        person.push(...product.splice(0, 15));
      }
      setLocalBindings({ person, product, brand, scene, flatlay });
      patch({ localFolderHint: { folderName: session.folderName } });
      message.success(
        `已直连本机文件夹「${session.folderName}」（共 ${session.total} 张，0 上传）`,
      );
      void (async () => {
        for (const item of session.items.slice(0, 40)) {
          try {
            const url = await loadDetailLocalThumb(session.sessionId, item.id);
            thumbUrlsRef.current.push(url);
            setLocalThumbs((prev) => ({ ...prev, [item.id]: url }));
          } catch {
            // 忽略单张缩略图加载异常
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

  const removeLocalFlatlayItem = (slot: FlatlaySlot, fileId: string) => {
    setLocalBindings((prev) => ({
      ...prev,
      flatlay: {
        ...prev.flatlay,
        [slot]: prev.flatlay[slot].filter((id) => id !== fileId),
      },
    }));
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
      for (const fid of missing) {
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

  useEffect(() => {
    let alive = true;
    void studioApi("/detail-projects/default-preset")
      .then((res) => {
        if (alive) setDefaultPreset(res?.preset || null);
      })
      .catch(() => {});
    const onStyleAnchor = (event: Event) => {
      const assetId = (event as CustomEvent<{ assetId?: string }>).detail?.assetId;
      setDraft((prev: Item) => ({
        ...prev,
        editorialConfig: {
          ...(prev.editorialConfig || {}),
          ...(assetId ? { styleAnchorAssetId: assetId } : { styleAnchorAssetId: undefined }),
        },
      }));
      onDirty(true);
      message.success(assetId ? "已设为全套光影与色调基准，其他屏将自动对齐" : "已取消光影基准锁定");
    };
    window.addEventListener("xuti-detail-style-anchor", onStyleAnchor);
    return () => {
      alive = false;
      window.removeEventListener("xuti-detail-style-anchor", onStyleAnchor);
    };
  }, [message, onDirty]);

  const saveDefaultPreset = async () => {
    setBusy("save-preset");
    try {
      const saved = await save();
      const res = await studioApi("/detail-projects/default-preset", "PUT", {
        projectId: saved.id,
      });
      setDefaultPreset(res?.preset || null);
      message.success("已存为你的默认品牌预设，下次新建项目可一键套用");
    } catch (e: unknown) {
      message.error(e instanceof Error ? e.message : "保存默认预设失败");
    } finally {
      setBusy("");
    }
  };

  const applyDefaultPreset = async () => {
    setBusy("apply-preset");
    try {
      const saved = await save();
      const res = await studioApi(`/detail-projects/${saved.id}/apply-default-preset`, "POST", {});
      if (res?.project) {
        setDraft(res.project);
        setOutputs(res.project.jobs || []);
        onDirty(false);
        message.success("已一键套用默认品牌、模特、场景与美学预设");
        refresh();
      }
    } catch (e: unknown) {
      message.error(e instanceof Error ? e.message : "套用默认预设失败");
    } finally {
      setBusy("");
    }
  };

  /** P1：调用站内统一多模态视觉模型一键识图填料并自动归类正背侧细节 */
  const runVisionAutofill = async () => {
    setBusy("vision-autofill");
    try {
      const saved = await save();
      const res = await studioApi(`/detail-projects/${saved.id}/vision-autofill`, "POST", {
        overwrite: false,
      });
      if (res?.project) {
        setDraft(res.project);
        setOutputs(res.project.jobs || []);
        onDirty(false);
      }
      message.success(
        `AI 识图填料完成（${res?.recognized?.shortTitle || "已补全信息"} · ${res?.modelUsed || "视觉模型"}）`,
      );
      refresh();
    } catch (e: unknown) {
      message.error(e instanceof Error ? e.message : "AI 识图填料失败");
    } finally {
      setBusy("");
    }
  };

  /** P1：左栏分镜拖拽重排 */
  const reorderModules = (sourceId: string, targetId: string) => {
    const list = [...(draft.modules || [])];
    const fromIdx = list.findIndex((m: Item) => m.id === sourceId);
    const toIdx = list.findIndex((m: Item) => m.id === targetId);
    if (fromIdx < 0 || toIdx < 0 || fromIdx === toIdx) return;
    const [moved] = list.splice(fromIdx, 1);
    list.splice(toIdx, 0, moved);
    patch({ modules: list });
  };

  /** P1：单屏上传本地精修图替换当前屏，无缝参与后续平台切片打包导出 */
  const replaceModuleImage = async (moduleId: string, file: File) => {
    if (file.size > 20 * 1024 * 1024) {
      message.error("单个文件须小于 20 MB");
      return;
    }
    setBusy("replace-img");
    try {
      const form = new FormData();
      form.set("file", file);
      form.set("kind", "product");
      const uploaded = await studioApi("/assets", "POST", form);
      const nextDraft: Item = {
        ...draft,
        modules: (draft.modules || []).map((m: Item) =>
          m.id === moduleId
            ? { ...m, selectedAssetId: uploaded.path, composedAssetId: uploaded.path }
            : m,
        ),
      };
      await save(nextDraft);
      message.success("已替换本屏图片，可直接导出全平台切片包");
    } catch (e: unknown) {
      message.error(e instanceof Error ? e.message : "替换图片失败");
    } finally {
      setBusy("");
    }
  };

  /** P1：多款批量搜索与一键建项 */
  const searchBatchArchive = async () => {
    setBatchLoading(true);
    try {
      const list = await studioApi(
        `/detail-projects/archive-products?q=${encodeURIComponent(batchQuery.trim())}`,
      );
      setBatchCandidates(Array.isArray(list) ? list : []);
    } catch (e: unknown) {
      message.error(e instanceof Error ? e.message : "查询商品档案失败");
    } finally {
      setBatchLoading(false);
    }
  };

  const submitBatchCreate = async () => {
    if (!batchSelectedIds.length) {
      message.warning("请至少勾选 1 个款号");
      return;
    }
    setBatchLoading(true);
    try {
      const saved = await save();
      const res = await studioApi("/detail-projects/batch-create", "POST", {
        productIds: batchSelectedIds,
        templateProjectId: saved.id,
      });
      setBatchCreated(Array.isArray(res?.created) ? res.created : []);
      setBatchSelectedIds([]);
      message.success(`已沿用当前配置批量创建 ${res?.created?.length || 0} 个详情页项目`);
      refresh();
    } catch (e: unknown) {
      message.error(e instanceof Error ? e.message : "批量建项失败");
    } finally {
      setBatchLoading(false);
    }
  };

  const modules: Item[] = useMemo(() => draft.modules || [], [draft.modules]);
  const enabledModules = useMemo(
    () => modules.filter((m) => m.enabled !== false),
    [modules],
  );
  const selectedModule =
    modules.find((m) => m.id === selectedModuleId) ||
    enabledModules[0] ||
    modules[0];

  const linkedChar = draft.linkedLibraries?.character;
  const parseSheetModule = useMemo(
    () => modules.find((m) => m.type === "parse_sheet"),
    [modules],
  );
  const parseSheetJob = parseSheetModule
    ? latestJobForModule(outputs, parseSheetModule.id)
    : undefined;
  const parseSheetDoneId =
    parseSheetJob?.status === "done" ? parseSheetJob.outputAssetId : undefined;
  const styleAnchorId = String(draft.editorialConfig?.styleAnchorAssetId || "");
  const faceAnchorId = String(draft.editorialConfig?.faceAnchorAssetId || "");
  const faceAnchorCropId = String(draft.editorialConfig?.faceAnchorCropAssetId || "");
  const hasAnyFaceLock = Boolean(faceAnchorId || linkedChar?.id || draft.assets?.person?.length);

  /** 锁定/取消锁定指定分镜的人脸作为全套唯一基准（服务端自动尝试裁出高清头肩特写） */
  const lockFaceAnchor = useCallback(
    async (assetId: string | null) => {
      setBusy("lock-face");
      try {
        const saved = await save();
        const res = await studioApi(`/detail-projects/${saved.id}/lock-face-anchor`, "POST", {
          assetId,
          extractFaceCrop: Boolean(assetId),
        });
        if (res?.project) {
          setDraft(res.project);
          setOutputs(res.project.jobs || []);
          onDirty(false);
        }
        message.success(
          res?.notice || (assetId ? "已锁定此模特人脸为全套基准" : "已取消人脸锁死基准"),
        );
        refresh();
      } catch (e: unknown) {
        message.error(e instanceof Error ? e.message : "设置人脸锁死基准失败");
      } finally {
        setBusy("");
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [draft, message, onDirty, refresh],
  );

  /** 按当前锁定的基准人脸一键定向重绘其余出镜模特屏 */
  const regenerateOtherModelModules = useCallback(
    async (excludeModuleId?: string) => {
      const targetIds = enabledModules
        .filter((m) => {
          if (m.id === excludeModuleId) return false;
          if (["parse_sheet", "size", "material", "fitting", "detail", "story", "ending"].includes(m.type)) {
            return false;
          }
          const rawId = activeRawAssetForModule(m, outputs);
          if (faceAnchorId && rawId === faceAnchorId) return false;
          return true;
        })
        .map((m) => m.id);
      if (!targetIds.length) {
        message.info("没有需要重绘的其他出镜分镜");
        return;
      }
      await runAction(
        "generate",
        { moduleIds: targetIds },
        `已按锁定人脸提交重绘 ${targetIds.length} 张出镜分镜`,
      );
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [enabledModules, faceAnchorId, message, outputs],
  );

  /** 将 Blob 转为纯 base64 字符串（供桌面端回传修脸成品落盘）。 */
  const blobToBase64 = (blob: Blob): Promise<string> =>
    new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(new Error("读取本机修脸图片失败"));
      reader.onload = () => {
        const res = String(reader.result || "");
        const idx = res.indexOf(",");
        resolve(idx >= 0 ? res.slice(idx + 1) : res);
      };
      reader.readAsDataURL(blob);
    });

  /** 0 Token 物理级锁脸：桌面端优先走本机 DirectML GPU（1~3 秒），网页端或异常时自动回退云端 CPU。 */
  const repairModuleFacePhysical = useCallback(
    async (moduleId: string, opts?: { silentBatch?: boolean }): Promise<boolean> => {
      const curDraft = latestDraftRef.current;
      const mod = (curDraft.modules || []).find((m: Item) => m.id === moduleId);
      if (!mod) return false;
      const editorialCfg = curDraft.editorialConfig || {};
      const sourceAssetId = String(
        editorialCfg.faceAnchorCropAssetId ||
          editorialCfg.faceAnchorAssetId ||
          curDraft.linkedLibraries?.character?.faceAssetId ||
          curDraft.assets?.person?.[0] ||
          "",
      );
      if (!sourceAssetId) {
        if (!opts?.silentBatch) {
          message.warning("请先在满意的分镜点击「锁定此人脸」或上传固定模特图作为锚点");
        }
        return false;
      }
      const targetAssetId = activeRawAssetForModule(mod, outputs);
      if (!targetAssetId) {
        if (!opts?.silentBatch) {
          message.info("当前分镜尚无底图，请先生成或上传底图");
        }
        return false;
      }

      setBusy("face-lock-repair");
      setFaceLockProgress({
        moduleId,
        percent: 5,
        stage: localFaceLockSupported
          ? `正在启动本机 GPU 物理锁脸：${mod.name}…`
          : `正在执行云端 0 Token 物理锁脸：${mod.name}…`,
      });
      try {
        const saved = await save();
        let appliedProject: Item | undefined;
        let beforeScore = 0;
        let afterScore = 0;
        let providerLabel = "云端 CPU";

        if (localFaceLockSupported) {
          try {
            const localRes = await runDetailLocalFaceSwap(
              { sourceAssetId, targetAssetId, enhance: true },
              (info) => setFaceLockProgress({ moduleId, ...info }),
            );
            setFaceLockProgress({
              moduleId,
              percent: 98,
              stage: "正在同步修脸成品并保留历史版本…",
            });
            const imageBase64 = await blobToBase64(localRes.blob);
            const applied = await studioApi(
              `/detail-projects/${saved.id}/apply-face-lock`,
              "POST",
              {
                moduleId,
                imageBase64,
                beforeScore: localRes.beforeScore,
                afterScore: localRes.afterScore,
                beforeCosine: localRes.beforeCosine,
                afterCosine: localRes.afterCosine,
                provider: localRes.provider,
                durationMs: localRes.durationMs,
                enhanced: localRes.enhanced,
              },
            );
            appliedProject = applied?.project;
            beforeScore = localRes.beforeScore;
            afterScore = localRes.afterScore;
            providerLabel = localRes.provider || "DirectML GPU";
          } catch (localErr) {
            if (!opts?.silentBatch) {
              message.info(
                `本机 GPU 暂不可用（${localErr instanceof Error ? localErr.message : "未知原因"}），已自动回退云端 0 Token CPU`,
              );
            }
          }
        }

        if (!appliedProject) {
          setFaceLockProgress({
            moduleId,
            percent: 45,
            stage: `云端 0 Token ONNX 正在精修「${mod.name}」五官…`,
          });
          const cloudRes = await studioApi(
            `/detail-projects/${saved.id}/face-lock-repair`,
            "POST",
            { moduleId, sourceAssetId, enhance: true },
          );
          appliedProject = cloudRes?.project;
          const item = cloudRes?.repaired?.[0];
          beforeScore = Number(item?.beforeScore ?? 0);
          afterScore = Number(item?.afterScore ?? 0);
          providerLabel = item?.provider || "Cloud CPU (ONNX)";
        }

        if (appliedProject) {
          setDraft(appliedProject);
          setOutputs(appliedProject.jobs || []);
          onDirty(false);
        }
        setQaResult((prev) => {
          if (!prev || !prev.items[moduleId]) return prev;
          const curItem = prev.items[moduleId];
          const nextChecks = [
            ...curItem.checks.filter((c) => c.key !== "face_identity"),
            {
              key: "face_identity",
              label: "人脸一致性 (0 Token)",
              status: (afterScore >= 90 ? "pass" : afterScore >= 65 ? "warn" : "fail") as
                | "pass"
                | "warn"
                | "fail",
              detail: `已通过物理锁脸修正：${beforeScore} → ${afterScore} 分（${providerLabel}）`,
            },
          ];
          const nextGrade =
            nextChecks.some((c) => c.status === "fail")
              ? "fail"
              : nextChecks.some((c) => c.status === "warn")
                ? "warn"
                : "pass";
          const nextItems = {
            ...prev.items,
            [moduleId]: {
              ...curItem,
              grade: nextGrade as "pass" | "warn" | "fail",
              score: Math.max(curItem.score, afterScore),
              checks: nextChecks,
            },
          };
          const values = Object.values(nextItems);
          return {
            summary: {
              total: values.length,
              pass: values.filter((v) => v.grade === "pass").length,
              warn: values.filter((v) => v.grade === "warn").length,
              fail: values.filter((v) => v.grade === "fail").length,
              avgScore: values.length
                ? Math.round(values.reduce((acc, v) => acc + v.score, 0) / values.length)
                : 0,
            },
            items: nextItems,
          };
        });
        if (!opts?.silentBatch) {
          message.success(
            `0 Token 物理锁脸完成（${providerLabel}）：相似度 ${beforeScore} → ${afterScore} 分，旧版已保留在抽卡历史中`,
          );
        }
        refresh();
        return true;
      } catch (e: unknown) {
        if (!opts?.silentBatch) {
          message.error(e instanceof Error ? e.message : "0 Token 物理锁脸失败");
        }
        return false;
      } finally {
        setFaceLockProgress(null);
        setBusy("");
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [localFaceLockSupported, message, onDirty, outputs, refresh],
  );

  /** 一键批量修复自动质检检出的全部人脸漂移屏 */
  const driftedFaceIds = useMemo(() => {
    if (!qaResult?.items) return [];
    return Object.entries(qaResult.items)
      .filter(([, report]) =>
        report.checks?.some(
          (c) => c.key === "face_identity" && (c.status === "warn" || c.status === "fail"),
        ),
      )
      .map(([moduleId]) => moduleId);
  }, [qaResult]);

  const repairDriftedFacesBatch = useCallback(async () => {
    if (!driftedFaceIds.length) return;
    let okCount = 0;
    for (const mid of driftedFaceIds) {
      const ok = await repairModuleFacePhysical(mid, { silentBatch: true });
      if (ok) okCount++;
    }
    if (okCount > 0) {
      message.success(`已完成 ${okCount}/${driftedFaceIds.length} 屏的 0 Token 物理锁脸修复`);
    } else {
      message.warning("未能完成漂移人脸修复，请确认基准人脸与分镜底图中包含清晰正侧脸");
    }
  }, [driftedFaceIds, message, repairModuleFacePhysical]);

  /** 按底图与服装明暗自动一键重算指定屏文字的高对比度配色（跨明暗交界区自动叠加柔雾衬底） */
  const optimizeModuleContrast = useCallback(
    async (moduleId: string) => {
      const mod = (latestDraftRef.current.modules || []).find((m: Item) => m.id === moduleId);
      if (!mod) return;
      const rawId = mod.overlay?.cleanBaseAssetId || activeRawAssetForModule(mod, outputs);
      if (!rawId) {
        message.info("请先生成或上传该屏底图再适配高对比配色");
        return;
      }
      const curElements: DetailOverlayElement[] = Array.isArray(mod.overlay?.elements)
        ? mod.overlay.elements
        : [];
      if (!curElements.length) {
        message.info("当前屏暂无可调整的文字或细线元素");
        return;
      }
      const modTheme = mod.overlay?.theme || globalTheme;
      const res = await computeAutoContrastForUrl(
        assetPreviewUrl(rawId),
        curElements,
        modTheme,
      );
      if (!res.changed) {
        message.success("当前文字与底图对比度已良好，无需调整");
        return;
      }
      commitModuleChange(moduleId, (m) => ({
        ...m,
        overlay: {
          ...m.overlay,
          enabled: true,
          elements: res.elements,
        },
      }));
      message.success(`已自动优化 ${res.changed} 处元素为高对比配色`);
    },
    [commitModuleChange, globalTheme, message, outputs],
  );

  useEffect(() => {
    if (!selectedModuleId && modules[0]?.id) {
      setSelectedModuleId(modules[0].id);
    }
  }, [modules, selectedModuleId]);

  // 切入第 2 步工作台时将外层滚动偏移归零，确保大面板严丝合缝吸顶固定
  useEffect(() => {
    if (step !== "studio") return;
    window.scrollTo(0, 0);
    const contentEl = rootRef.current?.closest(".content");
    if (contentEl && contentEl.scrollTop !== 0) {
      contentEl.scrollTop = 0;
    }
  }, [step]);

  const hasActiveJobs = useMemo(
    () =>
      Boolean(draft.autoPilotPending) ||
      outputs.some((j) => RUNNING_STATUSES.has(j.status)),
    [draft.autoPilotPending, outputs],
  );

  const jobsSignatureRef = useRef("");
  jobsSignatureRef.current = outputs
    .map((j) => `${j.id}:${j.status}:${j.outputAssetId || ""}`)
    .join("|");

  // 仅当存在运行中生图任务或全托管流程时才开启 5 秒轮询，避免空闲状态周期性卡顿
  useEffect(() => {
    if (!hasActiveJobs) return;
    let alive = true;
    const timer = setInterval(() => {
      if (document.hidden) return;
      void studioApi(`/detail-projects/${initial.id}`)
        .then((p) => {
          if (!alive) return;
          const nextJobs: Item[] = p.jobs || [];
          const nextSig = nextJobs
            .map((j) => `${j.id}:${j.status}:${j.outputAssetId || ""}`)
            .join("|");
          if (nextSig !== jobsSignatureRef.current) {
            setOutputs(nextJobs);
          }
          setDraft((prev: Item) => {
            const nextRetry = Array.isArray(p.autoPilotRetryModules)
              ? p.autoPilotRetryModules
              : [];
            const prevRetry = Array.isArray(prev.autoPilotRetryModules)
              ? prev.autoPilotRetryModules
              : [];
            if (
              prev.autoPilotPending === p.autoPilotPending &&
              prev.autoPilotStage === p.autoPilotStage &&
              prev.autoPilotError === p.autoPilotError &&
              prevRetry.join(",") === nextRetry.join(",")
            ) {
              return prev;
            }
            return {
              ...prev,
              autoPilotPending: p.autoPilotPending,
              autoPilotStage: p.autoPilotStage,
              autoPilotRetryModules: nextRetry,
              autoPilotError: p.autoPilotError,
            };
          });
        })
        .catch(() => {});
    }, 5000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [hasActiveJobs, initial.id]);

  // 统计当前工作台有图视觉屏的预加载就绪进度
  const preloadStats = useMemo(() => {
    let total = 0;
    let ready = 0;
    for (const mod of enabledModules) {
      if (mod.type === "parse_sheet") continue;
      const rawId = activeRawAssetForModule(mod, outputs);
      if (!rawId) continue;
      total++;
      if (mod.overlay?.elementsSourceAssetId === rawId) ready++;
    }
    return { ready, total };
  }, [enabledModules, outputs]);

  // 原生分层模式（layered）0ms 自动注入高定透明图层；一体直出模式（direct）走 2 并发后台视觉识别预加载
  useEffect(() => {
    if (step !== "studio") return;
    if (draft.renderMode === "layered") {
      const updates = new Map<string, { rawId: string; elements: DetailOverlayElement[] }>();
      for (const mod of enabledModules) {
        if (mod.type === "parse_sheet" || PURE_DATA_TYPES.has(mod.type)) continue;
        const rawId = activeRawAssetForModule(mod, outputs);
        if (!rawId) continue;
        if (Array.isArray(mod.overlay?.elements) && mod.overlay.elements.length > 0) continue;
        const initElements = buildDefaultOverlayElements(mod, latestDraftRef.current, globalTheme);
        if (initElements.length > 0) {
          updates.set(mod.id, { rawId, elements: initElements });
        }
      }
      if (updates.size > 0) {
        setDraft((prev: Item) => ({
          ...prev,
          modules: (prev.modules || []).map((m: Item) => {
            const hit = updates.get(m.id);
            if (!hit) return m;
            if (Array.isArray(m.overlay?.elements) && m.overlay.elements.length > 0) return m;
            return {
              ...m,
              overlay: {
                ...m.overlay,
                enabled: true,
                elements: hit.elements,
                elementsSourceAssetId: hit.rawId,
                elementsVersion: OVERLAY_ELEMENTS_SCHEMA_VERSION,
              },
            };
          }),
        }));
        // 首次自动注入分层文字后，异步采样底图真实明暗自动切换高对比度字色与柔雾衬底
        for (const [modId, hit] of updates.entries()) {
          const contrastKey = `${modId}:${hit.rawId}`;
          if (autoContrastedRef.current.has(contrastKey)) continue;
          autoContrastedRef.current.add(contrastKey);
          void computeAutoContrastForUrl(
            assetPreviewUrl(hit.rawId),
            hit.elements,
            globalTheme,
          ).then((res) => {
            if (!res.changed) return;
            setDraft((prev: Item) => ({
              ...prev,
              modules: (prev.modules || []).map((m: Item) => {
                if (m.id !== modId) return m;
                const curEls: DetailOverlayElement[] = Array.isArray(m.overlay?.elements)
                  ? m.overlay.elements
                  : [];
                if (!curEls.length || curEls.some((el) => el.modified)) return m;
                return {
                  ...m,
                  overlay: {
                    ...m.overlay,
                    elements: res.elements,
                  },
                };
              }),
            }));
          });
        }
      }
      return;
    }

    const epoch = ++preloadEpochRef.current;
    const selectedIdx = Math.max(
      0,
      enabledModules.findIndex((m) => m.id === selectedModule?.id),
    );
    const pending: Array<{ id: string; cacheKey: string; distance: number; upgradeLegacy: boolean }> = [];
    enabledModules.forEach((mod, idx) => {
      if (mod.type === "parse_sheet") return;
      if (mod.overlay?.cleanBaseAssetId) return;
      const rawId = activeRawAssetForModule(mod, outputs);
      if (!rawId) return;
      const baseKey = `${mod.id}:${rawId}`;
      const existingElements: DetailOverlayElement[] = Array.isArray(mod.overlay?.elements)
        ? mod.overlay.elements
        : [];
      const isLegacyCache =
        mod.overlay?.elementsSourceAssetId === rawId &&
        !existingElements.some((el) => isDetectedElementDirty(el)) &&
        Number(mod.overlay?.elementsVersion || 0) < OVERLAY_ELEMENTS_SCHEMA_VERSION;
      if (mod.overlay?.elementsSourceAssetId === rawId && !isLegacyCache) return;
      const cacheKey = isLegacyCache ? `upgrade:${baseKey}` : baseKey;
      if (autoExtractedRef.current.has(cacheKey)) return;
      if (inFlightExtractKeysRef.current.has(baseKey)) return;
      if ((extractFailCountRef.current.get(baseKey) || 0) >= 2) return;
      const distance = mod.id === selectedModule?.id ? 0 : Math.abs(idx - selectedIdx);
      pending.push({ id: mod.id, cacheKey, distance, upgradeLegacy: isLegacyCache });
    });
    if (!pending.length) return;
    pending.sort((a, b) => a.distance - b.distance);

    let cursor = 0;
    const workerCount = Math.min(2, pending.length);
    const runWorker = async () => {
      while (preloadEpochRef.current === epoch && cursor < pending.length) {
        const task = pending[cursor++];
        if (!task) break;
        if (autoExtractedRef.current.has(task.cacheKey)) continue;
        autoExtractedRef.current.add(task.cacheKey);
        await extractModuleElements(task.id, task.upgradeLegacy, task.upgradeLegacy);
      }
    };
    for (let i = 0; i < workerCount; i++) {
      void runWorker();
    }
    return () => {
      if (preloadEpochRef.current === epoch) {
        preloadEpochRef.current++;
      }
    };
  }, [step, draft.id, draft.renderMode, globalTheme, enabledModules, outputs, selectedModule?.id, extractModuleElements]);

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
        setDraft((prev: Item) => ({
          ...prev,
          autoPilotPending: updated.autoPilotPending,
          autoPilotStage: updated.autoPilotStage,
          autoPilotRetryModules: Array.isArray(updated.autoPilotRetryModules)
            ? updated.autoPilotRetryModules
            : [],
          autoPilotError: updated.autoPilotError,
        }));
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

  const loadEditorialPack = async (): Promise<EditorialPackPayload | undefined> => {
    setBusy("editorial-pack");
    try {
      const saved = await save();
      const pack = (await studioApi(
        `/detail-projects/${saved.id}/editorial-pack`,
        "POST",
        {},
      )) as EditorialPackPayload;
      setEditorialPack(pack);
      return pack;
    } catch (e: unknown) {
      message.error(e instanceof Error ? e.message : "生成高定策划工作包失败");
      return undefined;
    } finally {
      setBusy("");
    }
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
    return [
      makeMod("DP-01", "首屏主视觉", "hero", pName, sub),
      makeMod("DP-02", "立体廓形展示", "styling", `${pName} · 立体廓形`),
      makeMod("DP-03A", "面料成分", "material", draft.product?.material ? `面料：${draft.product.material}` : "面料成分档案"),
      makeMod("DP-03B", "实测尺码表", "size", "实测尺码参考"),
      makeMod("DP-04A", "高清工艺细节", "detail", "面料与走线特写"),
      makeMod("DP-07", "品牌收尾", "ending", draft.brand?.name || pName, "", draft.brand?.story || draft.brand?.intro || ""),
    ];
  };

  const runLocalComposeNow = async (platformOverride?: string) => {
    if (!localFolder) {
      message.warning("请先选择本机素材文件夹（0 上传）");
      return;
    }
    const targetModules = (
      enabledModules.length ? enabledModules : buildLocalDefaultModules()
    ).filter((m) => m.type !== "parse_sheet");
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
        localFileId = isModelRetouch
          ? modelPool.length
            ? modelPool[poolIdx++ % modelPool.length]
            : undefined
          : flatlayAll.length
            ? flatlayAll[poolIdx++ % flatlayAll.length]
            : undefined;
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
            editorialConfig: draft.editorialConfig,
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
      setStep("studio");
      message.success(
        `本机精修排版与切片已完成（${result.fileCount} 个文件，耗时 ${result.durationSec}s）`,
      );
    } catch (e: unknown) {
      message.error(e instanceof Error ? e.message : "本机精修排版失败");
    } finally {
      setBusy("");
      setLocalComposeProgress(undefined);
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

  const importProduct = async (
    productId: string,
    colorPlan?: Array<{ color: string; detailCount: number; mainCount: number }>,
  ) => {
    setBusy(`import-${productId}`);
    try {
      await save();
      const updated = await studioApi(
        `/detail-projects/${draft.id}/import-product`,
        "POST",
        colorPlan ? { productId, colorPlan } : { productId },
      );
      setDraft(updated);
      setOutputs(updated.jobs || []);
      setArchiveResults([]);
      onDirty(false);
      message.success(
        colorPlan
          ? "已按标准颜色配色导入实拍图并精准规划主图与详情图分镜"
          : "已导入商品资料、实拍图与自动模块规划",
      );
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
      message.success("已存入工作台创作资产库");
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
      linkedLibraries: { ...draft.linkedLibraries, knowledgeNotes: nextNotes },
    });
  };

  const runKnowledgeEnhance = async () => {
    setKbEnhancing(true);
    try {
      const res = (await studioApi(
        `/detail-projects/${encodeURIComponent(draft.id)}/knowledge-enhance`,
        "POST",
        {
          knowledgeEnabled: kbConfig.knowledgeEnabled,
          knowledgeNoteIds: kbConfig.knowledgeNoteIds,
          focusInstruction: "",
          applyToProject: true,
        },
      )) as {
        project: Item;
        knowledgeHits?: AigcKnowledgeHitSummary[];
        summary?: string;
        recommendedTheme?: string;
      };
      if (res.project) {
        setDraft(res.project);
        onDirty(false);
      }
      if (Array.isArray(res.knowledgeHits)) {
        setKbHits(res.knowledgeHits);
      }
      message.success(res.summary || "已结合知识库完成详情页策划增强");
      refresh();
    } catch (e: unknown) {
      message.error(e instanceof Error ? e.message : "知识库策划增强失败");
    } finally {
      setKbEnhancing(false);
    }
  };

  const goPlanAndGenerate = async () => {
    setBusy("plan-go");
    try {
      const saved = await save();
      const planned = await studioApi(`/detail-projects/${saved.id}/plan`, "POST", {});
      setDraft(planned);
      if (planned.modules?.[0]?.id) setSelectedModuleId(planned.modules[0].id);
      const pack = (await studioApi(
        `/detail-projects/${planned.id}/editorial-pack`,
        "POST",
        {},
      ).catch(() => undefined)) as EditorialPackPayload | undefined;
      if (pack) setEditorialPack(pack);
      setStep("studio");
      message.success("已生成高定策划方案与分阶段独立提示词");
      refresh();
    } catch (e: unknown) {
      message.error(e instanceof Error ? e.message : "策划失败");
    } finally {
      setBusy("");
    }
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
      setStep("studio");
      onDirty(false);
      message.success("已完成全套棚拍精修与杂志矢量排版");
      refresh();
    } catch (e: unknown) {
      message.error(e instanceof Error ? e.message : "快速精修排版失败");
    } finally {
      setBusy("");
    }
  };

  const runQa = async () => {
    setBusy("qa");
    try {
      await save();
      const res = (await studioApi(
        `/detail-projects/${draft.id}/qa`,
        "POST",
        {},
      )) as QaSummaryPayload;
      setQaResult(res);
      if (res?.summary?.fail > 0 || res?.summary?.warn > 0) {
        message.warning(
          `质检完成：均分 ${res.summary.avgScore}，发现 ${(res.summary.warn || 0) + (res.summary.fail || 0)} 屏待处理`,
        );
      } else {
        message.success(`质检完成：全部 ${res.summary.total} 屏通过`);
      }
    } catch (e: unknown) {
      message.error(e instanceof Error ? e.message : "自动质检失败");
    } finally {
      setBusy("");
    }
  };

  const exportDownloads = useExportDownloads();

  const downloadScopedPsd = (scope: "detail_merged" | "detail_zip" | "main_zip") => {
    const scopeTitle =
      scope === "detail_merged"
        ? "整套详情页 · 合并长图 PSD"
        : scope === "main_zip"
          ? "整套商品主图 · 分图 PSD 包"
          : "整套详情页 · 分屏 PSD 包";
    const fallbackName =
      scope === "detail_merged"
        ? "整套详情页-合并长图.psd"
        : scope === "main_zip"
          ? "整套主图-PSD包.zip"
          : "整套详情页-PSD包.zip";
    const res = startBackgroundExportTask({
      dedupeKey: `psd:${draft.id}:${scope}`,
      title: scopeTitle,
      projectName: draft.name || "详情页项目",
      fallbackName,
      prepare: async () => {
        const saved = await save();
        const gap = Math.max(0, Math.min(120, Math.round(Number(saved.editorialConfig?.screenGapPx ?? 0))));
        const gapColor = String(saved.editorialConfig?.screenGapColor || "").trim();
        const params = new URLSearchParams({ scope });
        if (scope === "detail_merged") {
          if (gap > 0) params.set("gap", String(gap));
          if (/^#[0-9a-fA-F]{6}$/.test(gapColor)) params.set("gapColor", gapColor);
        }
        return `/api/v1/aigc/detail-projects/${encodeURIComponent(saved.id)}/export-psd?${params.toString()}`;
      },
      onDone: (fileName) => message.success(`导出完成：${fileName}，已弹出保存面板`),
      onError: (msg) => message.error(msg || "导出 PSD 失败"),
    });
    if (res.duplicate) {
      message.info("该 PSD 正在后台导出下载中，可在右下角查看进度");
    } else {
      message.info("已加入后台下载队列，可在右下角查看进度或收起静默下载");
    }
  };

  const exportZip = (platform: string) => {
    const label = EXPORT_PLATFORM_LABELS[platform] || `${platform} 切片包`;
    const safeProjectName = (draft.name || "detail").replace(/[\\/:*?"<>|]+/g, "_");
    const res = startBackgroundExportTask({
      dedupeKey: `zip:${draft.id}:${platform}`,
      title: label,
      projectName: draft.name || "详情页项目",
      fallbackName: `${safeProjectName}-${platform}.zip`,
      prepare: async () => {
        const saved = await save();
        const hasCustomElements = (saved.modules || []).some(
          (m: Item) => m.enabled !== false && m.type !== "parse_sheet" && Array.isArray(m.overlay?.elements),
        );
        if (hasCustomElements) {
          const composedRes = await studioApi(`/detail-projects/${saved.id}/compose`, "POST", {
            theme: globalTheme,
            autoRetouch: isModelRetouch ? autoRetouch : false,
          });
          if (composedRes?.project) {
            setDraft(composedRes.project);
            setOutputs(composedRes.project.jobs || []);
          }
        }
        const gap = Math.max(0, Math.min(120, Math.round(Number(saved.editorialConfig?.screenGapPx ?? 0))));
        const gapColor = String(saved.editorialConfig?.screenGapColor || "").trim();
        const params = new URLSearchParams({ platform });
        if (gap > 0) params.set("gap", String(gap));
        if (/^#[0-9a-fA-F]{6}$/.test(gapColor)) params.set("gapColor", gapColor);
        return `/api/v1/aigc/detail-projects/${encodeURIComponent(saved.id)}/export-zip?${params.toString()}`;
      },
      onDone: (fileName) => message.success(`导出完成：${fileName}，已弹出保存面板`),
      onError: (msg) => message.error(msg || "导出切片包失败"),
    });
    if (res.duplicate) {
      message.info("该平台切片包正在后台导出下载中，可在右下角查看进度");
    } else {
      message.info("已加入后台下载队列，可在右下角查看进度或收起静默下载");
    }
  };

  const moreMenuItems: MenuProps["items"] = [
    {
      key: "save",
      icon: <SaveOutlined />,
      label: "保存项目",
      onClick: () => {
        setBusy("save");
        void save()
          .then(() => message.success("项目已保存"))
          .catch((e: unknown) => message.error(e instanceof Error ? e.message : "保存失败"))
          .finally(() => setBusy(""));
      },
    },
    ...(step === "studio"
      ? [
          {
            key: "version-save",
            label: "存为版本快照",
            onClick: () => void runAction("versions", { reason: "排版快照" }, "已保存版本快照"),
          },
        ]
      : []),
    {
      key: "versions",
      label: "恢复历史版本",
      disabled: !(draft.versions || []).length,
      children: (draft.versions || []).map((v: Item) => ({
        key: `restore-${v.version}`,
        label: `版本 ${v.version} · ${v.reason || "快照"}`,
        onClick: () => void runAction("restore", { version: v.version }, "已恢复历史版本"),
      })),
    },
    { type: "divider" },
    ...(step === "setup"
      ? [
          ...(defaultPreset
            ? [
                {
                  key: "apply-preset",
                  label: "套用我的默认预设",
                  onClick: () => void applyDefaultPreset(),
                },
              ]
            : []),
          {
            key: "save-preset",
            label: "存为默认预设",
            onClick: () => void saveDefaultPreset(),
          },
          {
            key: "batch-create",
            label: "批量建多款",
            onClick: () => {
              setBatchCreated([]);
              setBatchModalOpen(true);
              if (!batchCandidates.length) void searchBatchArchive();
            },
          },
          {
            key: "load-demo",
            icon: <ExperimentOutlined />,
            label: "载入序缇香云纱示例",
            onClick: () => {
              patch({
                ...XUTI_DEMO_PATCH,
                assets: draft.assets,
                flatlayAssets: draft.flatlayAssets,
              });
              message.success("已载入「序缇 · 香云纱连衣裙」高定示例参数，补充实拍图即可一键策划");
            },
          },
          ...(localStudioSupported
            ? [
                {
                  key: "local-folder",
                  icon: <FolderOpenOutlined />,
                  label: localFolder
                    ? `切换本机目录（${localFolder.folderName}）`
                    : "本机文件夹（0 上传）",
                  onClick: () => void pickLocalFolder(),
                },
              ]
            : []),
        ]
      : [
          {
            key: "qa",
            label: "自动质检",
            disabled: !enabledModules.length,
            onClick: () => void runQa(),
          },
          {
            key: "compile",
            label: "资料检查",
            onClick: () => void runAction("compile"),
          },
          {
            key: "anchor-pack",
            icon: <CopyOutlined />,
            label: "锚点与提示词包",
            onClick: () => setAnchorModalOpen(true),
          },
          ...(editorialPack && editorialPack.summary.stageCount > 1
            ? [
                {
                  key: "stage-gen",
                  label: "按阶段提交生图",
                  children: editorialPack.stages.map((s) => ({
                    key: `stage-${s.stage}`,
                    label: `阶段 ${s.stage}（${s.count}张）`,
                    onClick: () =>
                      void runAction("generate", { stage: s.stage }, `已提交阶段 ${s.stage} 生成队列`),
                  })),
                },
              ]
            : []),
          ...(isModelRetouch
            ? [
                {
                  key: "retouch-compose",
                  label: "棚拍精修排版",
                  disabled: !enabledModules.length,
                  onClick: () => void goQuickRetouchCompose(),
                },
              ]
            : []),
          ...(localFolder
            ? [
                {
                  key: "local-export",
                  icon: <FolderOpenOutlined />,
                  label: "本机导出（0 上传）",
                  children: [
                    { key: "local-taobao", label: "天猫 / 淘宝（750px 切片）", onClick: () => void runLocalComposeNow("taobao") },
                    { key: "local-jd", label: "京东（750px）", onClick: () => void runLocalComposeNow("jd") },
                    { key: "local-vipshop", label: "唯品会（790px）", onClick: () => void runLocalComposeNow("vipshop") },
                    { key: "local-douyin", label: "抖音电商（1080px）", onClick: () => void runLocalComposeNow("douyin") },
                    { key: "local-xiaohongshu", label: "小红书（3:4）", onClick: () => void runLocalComposeNow("xiaohongshu") },
                    { key: "local-original", label: "原图 PNG 图层", onClick: () => void runLocalComposeNow("original") },
                  ],
                },
              ]
            : []),
        ]),
    ...(onRefreshAll || onOpenSettings ? [{ type: "divider" as const }] : []),
    ...(onRefreshAll
      ? [
          {
            key: "refresh-all",
            icon: <ReloadOutlined />,
            label: "刷新项目",
            onClick: onRefreshAll,
          },
        ]
      : []),
    ...(onOpenSettings
      ? [
          {
            key: "settings",
            icon: <SettingOutlined />,
            label: settingsLabel || "AI 模型与连接",
            onClick: onOpenSettings,
          },
        ]
      : []),
  ];

  const autoPilotRunning =
    Boolean(draft.autoPilotPending) &&
    (outputs.some((j) => RUNNING_STATUSES.has(j.status)) ||
      (Array.isArray(draft.autoPilotRetryModules) &&
        draft.autoPilotRetryModules.length > 0));
  const autoPilotBusyLabel =
    draft.autoPilotStage === "retry" ? "尾盘重试中" : "全托管生图中";
  const autoPilotSuccessTip =
    "已启动全托管并发流水线：4 路并行生图，遇失败自动跳过并在其余屏完成后重试";

  const primaryAction =
    step === "setup" ? (
      <Space size={6}>
        {localFolder && totalLocalBoundCount > 0 && (
          <Button
            size="small"
            loading={busy === "local-compose"}
            onClick={() => void runLocalComposeNow()}
          >
            本机精修
          </Button>
        )}
        <Button
          size="small"
          type="primary"
          icon={<ArrowRightOutlined />}
          loading={busy === "plan-go"}
          onClick={() => void goPlanAndGenerate()}
        >
          生成策划并进入工作台
        </Button>
        <Dropdown menu={{ items: moreMenuItems }} trigger={["click"]} placement="bottomRight">
          <Button size="small" icon={<EllipsisOutlined />} aria-label="更多操作" />
        </Dropdown>
      </Space>
    ) : (
      <Space size={6}>
        {parseSheetModule && !parseSheetDoneId ? (
          <Button
            size="small"
            icon={<ThunderboltOutlined />}
            disabled={!imageModel?.configured || autoPilotRunning}
            loading={busy === "generate" || autoPilotRunning}
            onClick={() =>
              void runAction("generate", { autoPilot: true }, autoPilotSuccessTip)
            }
          >
            {autoPilotRunning ? autoPilotBusyLabel : "全托管生图"}
          </Button>
        ) : (
          <Button
            size="small"
            disabled={!imageModel?.configured || autoPilotRunning}
            loading={busy === "generate" || autoPilotRunning}
            onClick={() =>
              void runAction("generate", { autoPilot: true }, autoPilotSuccessTip)
            }
          >
            {autoPilotRunning
              ? autoPilotBusyLabel
              : parseSheetDoneId
                ? "补绘其余"
                : "批量生图"}
          </Button>
        )}
        <Dropdown
          menu={{
            items: [
              { key: "taobao", label: "天猫 / 淘宝（750px 切片 + MD 工作包）" },
              { key: "jd", label: "京东（750px 切片 + MD）" },
              { key: "vipshop", label: "唯品会（790px + 主图 3:4）" },
              { key: "douyin", label: "抖音电商（1080px 高清）" },
              { key: "xiaohongshu", label: "小红书（3:4 图组）" },
              { key: "pdd", label: "拼多多（750px）" },
              { key: "wechat", label: "微信小店 / 视频号（1080px）" },
              { key: "dewu", label: "得物（1080px + 1:1）" },
              { key: "overseas", label: "Amazon / Shopify（1464px + 4:5）" },
              { key: "original", label: "透明分层 PNG + PSD 图层包" },
              { type: "divider" },
              {
                type: "group",
                label: "Photoshop 原生可编辑 PSD（T 文字层）",
                children: [
                  { key: "psd:detail_merged", label: "整套详情页 · 合并长图 PSD（按屏分组）" },
                  { key: "psd:detail_zip", label: "整套详情页 · 分屏 PSD 包 (.zip)" },
                  { key: "psd:main_zip", label: "整套商品主图 · 分图 PSD 包 (.zip)" },
                ],
              },
            ],
            onClick: ({ key }) => {
              if (key.startsWith("psd:")) {
                void downloadScopedPsd(key.slice(4) as "detail_merged" | "detail_zip" | "main_zip");
              } else {
                void exportZip(key);
              }
            },
          }}
        >
          <Button
            size="small"
            type="primary"
            icon={<DownloadOutlined />}
          >
            {exportDownloads.activeCount > 0
              ? `导出切片包 (${exportDownloads.activeCount})`
              : "导出切片包"}
          </Button>
        </Dropdown>
        <Dropdown menu={{ items: moreMenuItems }} trigger={["click"]} placement="bottomRight">
          <Button size="small" icon={<EllipsisOutlined />} aria-label="更多操作" />
        </Dropdown>
      </Space>
    );

  return (
    <div
      ref={rootRef}
      className={`dst-root${step === "studio" ? " is-studio-locked" : ""}`}
    >
      <div className="dst-topbar">
        <div className="dst-steps" role="tablist" aria-label="详情页制作步骤">
          {(
            [
              ["setup", "1", "选款填料"],
              ["studio", "2", "生图排版与导出"],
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

          {step === "studio" && (
            <div className="dst-inline-status" aria-label="项目就绪状态">
              <span className="dst-inline-stat">
                {stats.done}/{stats.total}
              </span>
              {stats.running > 0 && (
                <span className="dst-inline-pill is-running">生成中 {stats.running}</span>
              )}
              {stats.failed > 0 && (
                <span className="dst-inline-pill is-failed">失败 {stats.failed}</span>
              )}
              {hasAnyFaceLock && (
                <Tooltip
                  title={
                    faceAnchorId
                      ? faceAnchorCropId
                        ? "已锁定指定人脸基准（含高清头肩特写锚点）"
                        : "已锁定指定模特人脸基准"
                      : linkedChar?.id
                        ? `已锁角色库人脸：${linkedChar.name}`
                        : "已锁图C首张人脸作为主锚点"
                  }
                >
                  <span className="dst-status-icon is-lock">
                    <LockOutlined />
                  </span>
                </Tooltip>
              )}
              {parseSheetDoneId && (
                <Tooltip title="产品解析图已锁死">
                  <span className="dst-status-icon is-ok">
                    <CheckCircleFilled />
                  </span>
                </Tooltip>
              )}
              {styleAnchorId && (
                <Tooltip title="光影基准已锁">
                  <span className="dst-status-icon is-gold">
                    <SunOutlined />
                  </span>
                </Tooltip>
              )}
            </div>
          )}
        </div>

        <div className="dst-topbar-actions">
          <Popover
            trigger="click"
            placement="bottomRight"
            content={
              <div className="dst-kb-popover-body">
                <AigcKnowledgeBar
                  domain="detail"
                  enabled={kbConfig.knowledgeEnabled}
                  noteIds={kbConfig.knowledgeNoteIds}
                  hits={kbHits}
                  onChange={(next) => {
                    setKbConfig(next);
                    patch({
                      knowledgeConfig: {
                        ...(draft.knowledgeConfig || {}),
                        enabled: next.knowledgeEnabled,
                        noteIds: next.knowledgeNoteIds,
                      },
                    });
                  }}
                  extra={
                    <Button
                      size="small"
                      type="primary"
                      icon={<BookOutlined />}
                      loading={kbEnhancing}
                      onClick={() => void runKnowledgeEnhance()}
                    >
                      {step === "setup" ? "AI 结合知识库策划" : "重新应用知识库策划"}
                    </Button>
                  }
                />
              </div>
            }
          >
            <Button size="small" icon={<BookOutlined />}>
              知识库
              {kbConfig.knowledgeEnabled ? (
                <span className="dst-kb-trigger-dot" title="知识库增强已开启">
                  {kbConfig.knowledgeNoteIds.length > 0
                    ? kbConfig.knowledgeNoteIds.length
                    : ""}
                </span>
              ) : null}
            </Button>
          </Popover>
          {primaryAction}
        </div>
      </div>

      {!status.image && (
        <Alert
          type="info"
          showIcon
          title="图像模型尚未配置，仍可免费生成完整《高定策划与独立提示词.md》工作包、尺码表推算与矢量数据卡排版。"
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
            <span>共 {localComposeResult.fileCount} 个文件 · {localComposeResult.platformLabel}</span>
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
              打开文件夹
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
        <SetupStep
          draft={draft}
          patch={patch}
          isModelRetouch={isModelRetouch}
          busy={busy}
          imageModels={Array.isArray(imageModels) ? imageModels : []}
          archiveQuery={archiveQuery}
          setArchiveQuery={setArchiveQuery}
          archiveResults={archiveResults}
          archiveLoading={archiveLoading}
          searchArchive={searchArchive}
          importProduct={importProduct}
          localStudioSupported={localStudioSupported}
          localFolder={localFolder}
          localThumbs={localThumbs}
          localBindings={localBindings}
          totalLocalBoundCount={totalLocalBoundCount}
          localItemById={localItemById}
          pickLocalFolder={pickLocalFolder}
          disconnectLocalFolder={disconnectLocalFolder}
          removeLocalBinding={removeLocalBinding}
          cycleLocalFlatlaySlot={cycleLocalFlatlaySlot}
          removeLocalFlatlayItem={removeLocalFlatlayItem}
          activeFlatlaySlot={activeFlatlaySlot}
          setActiveFlatlaySlot={setActiveFlatlaySlot}
          flatlayUploading={flatlayUploading}
          setFlatlayUploading={setFlatlayUploading}
          appendFlatlayAsset={appendFlatlayAsset}
          cycleFlatlaySlot={cycleFlatlaySlot}
          removeFlatlayAsset={removeFlatlayAsset}
          openLibraryModal={openLibraryModal}
          saveBrandGroup={saveBrandGroup}
          openSyncVault={openSyncVault}
          removeLinkedKnowledge={removeLinkedKnowledge}
          defaultPreset={defaultPreset}
          saveDefaultPreset={saveDefaultPreset}
          applyDefaultPreset={applyDefaultPreset}
          runVisionAutofill={runVisionAutofill}
          openBatchModal={() => {
            setBatchCreated([]);
            setBatchModalOpen(true);
            if (!batchCandidates.length) void searchBatchArchive();
          }}
          runAction={runAction}
          onError={(msg) => message.error(msg)}
          onSuccess={(msg) => message.success(msg)}
        />
      )}

      {faceLockProgress && (
        <div className="dst-local-result-bar" role="status">
          <div style={{ flex: 1, minWidth: 200 }}>
            <strong>{faceLockProgress.stage || "正在执行 0 Token 物理锁脸…"}</strong>
            <Progress percent={faceLockProgress.percent} size="small" style={{ margin: "4px 0 0" }} />
          </div>
        </div>
      )}

      {step !== "setup" && qaResult && (
        <div className="dst-qa-bar" role="status" aria-label="自动质检结果">
          <div className="dst-qa-metrics">
            <strong>质检均分 {qaResult.summary.avgScore}</strong>
            <span>通过 {qaResult.summary.pass}</span>
            <span>待关注 {qaResult.summary.warn}</span>
            <span>未达标 {qaResult.summary.fail}</span>
          </div>
          <Space size={10}>
            {driftedFaceIds.length > 0 && hasAnyFaceLock && (
              <Button
                size="small"
                type="primary"
                icon={<LockOutlined />}
                loading={busy === "face-lock-repair"}
                onClick={() => void repairDriftedFacesBatch()}
              >
                一键 0 Token 修复漂移人脸 ({driftedFaceIds.length})
              </Button>
            )}
            <Checkbox
              checked={qaOnlyIssues}
              onChange={(e) => setQaOnlyIssues(e.target.checked)}
            >
              仅看异常屏
            </Checkbox>
          </Space>
        </div>
      )}

      {step === "studio" && (
        <StudioWorkspaceStep
          draft={draft}
          patch={patch}
          modules={modules}
          enabledModules={enabledModules}
          outputs={outputs}
          selectedModule={selectedModule}
          setSelectedModuleId={setSelectedModuleId}
          patchModule={patchModule}
          commitModuleChange={commitModuleChange}
          extractModuleElements={extractModuleElements}
          extractingModuleIds={extractingModuleIds}
          splitModuleLayers={splitModuleLayers}
          splittingModuleId={splittingModuleId}
          preloadStats={preloadStats}
          autoSyncState={autoSyncState}
          reorderModules={reorderModules}
          previewMode={previewMode}
          setPreviewMode={setPreviewMode}
          globalTheme={globalTheme}
          setGlobalTheme={setGlobalTheme}
          isModelRetouch={isModelRetouch}
          autoRetouch={autoRetouch}
          setAutoRetouch={setAutoRetouch}
          imageModelConfigured={Boolean(imageModel?.configured)}
          stats={stats}
          busy={busy}
          compiled={compiled}
          setCompiled={setCompiled}
          editorialPack={editorialPack}
          loadEditorialPack={loadEditorialPack}
          qaResult={qaResult}
          qaOnlyIssues={qaOnlyIssues}
          anchorModalOpen={anchorModalOpen}
          setAnchorModalOpen={setAnchorModalOpen}
          localFolderConnected={Boolean(localFolder)}
          localComposedPreviews={localComposedPreviews}
          replaceModuleImage={replaceModuleImage}
          lockFaceAnchor={lockFaceAnchor}
          repairModuleFacePhysical={repairModuleFacePhysical}
          canLocalFaceLock={localFaceLockSupported}
          regenerateOtherModelModules={regenerateOtherModelModules}
          optimizeModuleContrast={optimizeModuleContrast}
          downloadScopedPsd={async (scope) => {
            downloadScopedPsd(scope);
          }}
          runAction={runAction}
          onSuccess={(msg) => message.success(msg)}
          onError={(msg) => message.error(msg)}
        />
      )}

      {(libraryOpen || syncVaultOpen) && (
        <LibraryModals
        libraryOpen={libraryOpen}
        setLibraryOpen={setLibraryOpen}
        libraryTab={libraryTab}
        setLibraryTab={setLibraryTab}
        libraryQuery={libraryQuery}
        setLibraryQuery={setLibraryQuery}
        libraryLoading={libraryLoading}
        libraryImportingId={libraryImportingId}
        libraries={libraries}
        loadLibraries={loadLibraries}
        characterImportMode={characterImportMode}
        setCharacterImportMode={setCharacterImportMode}
        knowledgeTargetKind={knowledgeTargetKind}
        setKnowledgeTargetKind={setKnowledgeTargetKind}
        knowledgeApplyExtracted={knowledgeApplyExtracted}
        setKnowledgeApplyExtracted={setKnowledgeApplyExtracted}
        creativeTargetKind={creativeTargetKind}
        setCreativeTargetKind={setCreativeTargetKind}
        creativeFlatlaySlot={creativeFlatlaySlot}
        setCreativeFlatlaySlot={setCreativeFlatlaySlot}
        isModelRetouch={isModelRetouch}
        importFromLibrary={importFromLibrary}
        syncVaultOpen={syncVaultOpen}
        setSyncVaultOpen={setSyncVaultOpen}
        syncVaultKind={syncVaultKind}
        setSyncVaultKind={setSyncVaultKind}
        syncVaultName={syncVaultName}
        setSyncVaultName={setSyncVaultName}
        syncVaultDesc={syncVaultDesc}
        setSyncVaultDesc={setSyncVaultDesc}
        syncVaultTags={syncVaultTags}
        setSyncVaultTags={setSyncVaultTags}
        syncVaultBusy={syncVaultBusy}
        submitSyncToVault={submitSyncToVault}
      />
      )}

      <Modal
        open={batchModalOpen}
        width={680}
        title="多款批量建项（沿用当前品牌 / 模特 / 类目 / 高定风格）"
        onCancel={() => setBatchModalOpen(false)}
        okText={`批量创建${batchSelectedIds.length ? `（${batchSelectedIds.length} 款）` : ""}`}
        confirmLoading={batchLoading}
        onOk={() => void submitBatchCreate()}
      >
        <div className="dst-archive-bar">
          <Input
            value={batchQuery}
            placeholder="搜索档案款号或品名（一次最多选 10 款）"
            allowClear
            onChange={(e) => setBatchQuery(e.target.value)}
            onPressEnter={() => void searchBatchArchive()}
          />
          <Button loading={batchLoading} onClick={() => void searchBatchArchive()}>
            查询
          </Button>
        </div>

        {batchCreated.length > 0 && (
          <Alert
            type="success"
            showIcon
            style={{ marginBottom: 12 }}
            title={`已批量创建 ${batchCreated.length} 个项目，点击即可直达打开`}
            description={
              <Space wrap size={8}>
                {batchCreated.map((item) => (
                  <a
                    key={item.id}
                    href={`/aigc?kind=detail&project=${encodeURIComponent(item.id)}`}
                    target="_blank"
                    rel="noreferrer"
                  >
                    {item.styleNo} · {item.moduleCount}屏 ↗
                  </a>
                ))}
              </Space>
            }
          />
        )}

        <div className="dst-archive-list" style={{ maxHeight: 340, overflow: "auto" }}>
          {batchCandidates.map((item) => {
            const checked = batchSelectedIds.includes(item.id);
            return (
              <div
                key={item.id}
                className="dst-archive-item"
                style={{ borderColor: checked ? "var(--app-accent)" : undefined }}
                onClick={() => {
                  setBatchSelectedIds((prev) =>
                    prev.includes(item.id)
                      ? prev.filter((id) => id !== item.id)
                      : prev.length < 10
                        ? [...prev, item.id]
                        : prev,
                  );
                }}
              >
                <Checkbox checked={checked} />
                {item.images?.[0]?.url && <img src={item.images[0].url} alt={item.styleNo} />}
                <div className="dst-archive-meta">
                  <strong>{item.styleNo}</strong>
                  <small>{item.name || item.material || "档案款"}</small>
                </div>
              </div>
            );
          })}
        </div>
      </Modal>
    </div>
  );
}
