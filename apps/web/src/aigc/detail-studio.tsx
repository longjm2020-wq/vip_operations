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
  Select,
  Space,
  Tooltip,
} from "antd";
import {
  ArrowRightOutlined,
  BookOutlined,
  DownloadOutlined,
  FolderOpenOutlined,
  ReloadOutlined,
  SaveOutlined,
  SettingOutlined,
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
import { studioApi, type Item } from "./api";
import { AigcKnowledgeBar } from "./knowledge-bridge";
import type { AigcKnowledgeHitSummary } from "../../../../packages/contracts/src/aigc-knowledge";
import { SetupStep } from "./detail-studio/SetupStep";
import { StudioWorkspaceStep } from "./detail-studio/StudioWorkspaceStep";
import { LibraryModals } from "./detail-studio/LibraryModals";
import {
  EMPTY_FLATLAY,
  PURE_DATA_TYPES,
  RUNNING_STATUSES,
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
  const [extractingModuleId, setExtractingModuleId] = useState("");
  const [autoSyncState, setAutoSyncState] = useState<"idle" | "saving" | "saved">("idle");
  const latestDraftRef = useRef<Item>(draft);
  latestDraftRef.current = draft;
  const autoSyncTimerRef = useRef<number | undefined>(undefined);
  const syncSeqRef = useRef(0);
  const autoExtractedRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    return () => {
      if (autoSyncTimerRef.current !== undefined) {
        window.clearTimeout(autoSyncTimerRef.current);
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

  /** 调用后端视觉模型识别当前屏底图中真实已有的文字/标签元素。 */
  const extractModuleElements = useCallback(
    async (moduleId: string, force = false) => {
      const targetProjId = latestDraftRef.current.id;
      if (!targetProjId) return;
      setExtractingModuleId(moduleId);
      try {
        const res = await studioApi(`/detail-projects/${targetProjId}/extract-elements`, "POST", {
          moduleId,
          force,
        });
        if (res && Array.isArray(res.elements)) {
          setDraft((prev: Item) => ({
            ...prev,
            modules: (prev.modules || []).map((m: Item) =>
              m.id === moduleId
                ? {
                    ...m,
                    overlay: {
                      ...m.overlay,
                      enabled: true,
                      elements: res.elements,
                      ...(res.sourceAssetId ? { elementsSourceAssetId: res.sourceAssetId } : {}),
                    },
                  }
                : m,
            ),
          }));
          if (force) {
            message.success(
              res.elements.length
                ? `已识别图中 ${res.elements.length} 处文字元素，点击即可编辑`
                : "未识别到独立文字区域，可使用「框选局部改字」",
            );
          }
        }
      } catch (e: unknown) {
        if (force) {
          message.error(e instanceof Error ? e.message : "识别图中元素失败");
        }
      } finally {
        setExtractingModuleId((cur) => (cur === moduleId ? "" : cur));
      }
    },
    [message],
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

  useEffect(() => {
    let alive = true;
    const timer = setInterval(() => {
      if (document.hidden) return;
      void studioApi(`/detail-projects/${initial.id}`)
        .then((p) => {
          if (alive) {
            setOutputs(p.jobs || []);
            setDraft((prev: Item) =>
              prev.autoPilotPending !== p.autoPilotPending
                ? { ...prev, autoPilotPending: p.autoPilotPending }
                : prev,
            );
          }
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

  // 选中已生成图片且尚未识别该底图元素时，自动静默触发一次元素识别
  useEffect(() => {
    if (step !== "studio" || !selectedModule || selectedModule.type === "parse_sheet") return;
    const rawId = activeRawAssetForModule(selectedModule, outputs);
    if (!rawId) return;
    if (selectedModule.overlay?.elementsSourceAssetId === rawId) return;
    const cacheKey = `${selectedModule.id}:${rawId}`;
    if (autoExtractedRef.current.has(cacheKey)) return;
    autoExtractedRef.current.add(cacheKey);
    void extractModuleElements(selectedModule.id, false);
  }, [step, selectedModule, outputs, extractModuleElements]);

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

  const exportZip = async (platform: string) => {
    setBusy("export");
    try {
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
      window.open(
        `/api/v1/aigc/detail-projects/${encodeURIComponent(saved.id)}/export-zip?${params.toString()}`,
        "_blank",
        "noopener,noreferrer",
      );
    } catch (e: unknown) {
      message.error(e instanceof Error ? e.message : "导出准备失败");
    } finally {
      setBusy("");
    }
  };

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
          生成策划并进入工作台
        </Button>
      </Space>
    ) : (
      <Space size={6} wrap>
        <Button
          size="small"
          loading={busy === "qa"}
          disabled={!enabledModules.length}
          onClick={() => void runQa()}
        >
          自动质检
        </Button>
        {isModelRetouch && (
          <Button
            size="small"
            loading={busy === "compose"}
            disabled={!enabledModules.length}
            onClick={() => void goQuickRetouchCompose()}
          >
            棚拍精修排版
          </Button>
        )}
        {localFolder && (
          <Dropdown
            menu={{
              items: [
                { key: "taobao", label: "本机导出 · 天猫 / 淘宝（750px 切片）" },
                { key: "jd", label: "本机导出 · 京东（750px）" },
                { key: "vipshop", label: "本机导出 · 唯品会（790px）" },
                { key: "douyin", label: "本机导出 · 抖音电商（1080px）" },
                { key: "xiaohongshu", label: "本机导出 · 小红书（3:4）" },
                { key: "original", label: "本机导出 · 原图 PNG 图层" },
              ],
              onClick: ({ key }) => void runLocalComposeNow(key),
            }}
          >
            <Button
              size="small"
              loading={busy === "local-compose"}
              icon={<FolderOpenOutlined />}
            >
              本机导出
            </Button>
          </Dropdown>
        )}
        <Button
          size="small"
          onClick={() =>
            void runAction("versions", { reason: "排版快照" }, "已保存版本快照")
          }
        >
          存为版本
        </Button>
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
              { key: "original", label: "原图 + 图层包 + 提示词 MD" },
            ],
            onClick: ({ key }) => void exportZip(key),
          }}
        >
          <Button
            size="small"
            type="primary"
            icon={<DownloadOutlined />}
            loading={busy === "export"}
          >
            导出全平台切片包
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
        </div>

        <div className="dst-topbar-actions">
          {step === "studio" && (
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
                        重新应用知识库策划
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
          )}
          <Select<number>
            size="small"
            placeholder="历史版本"
            style={{ width: 132 }}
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
          {onRefreshAll && (
            <Tooltip title="刷新">
              <Button
                size="small"
                type="text"
                icon={<ReloadOutlined />}
                aria-label="刷新"
                onClick={onRefreshAll}
              />
            </Tooltip>
          )}
          {onOpenSettings && (
            <Tooltip title={settingsLabel || "AI 模型与连接"}>
              <Button
                size="small"
                type="text"
                icon={<SettingOutlined />}
                aria-label={settingsLabel || "AI 模型与连接"}
                onClick={onOpenSettings}
              />
            </Tooltip>
          )}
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
        <>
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
                AI 结合知识库策划
              </Button>
            }
          />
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
          <Checkbox
            checked={qaOnlyIssues}
            onChange={(e) => setQaOnlyIssues(e.target.checked)}
          >
            仅看异常屏
          </Checkbox>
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
          extractingModuleId={extractingModuleId}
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
          localFolderConnected={Boolean(localFolder)}
          localComposedPreviews={localComposedPreviews}
          replaceModuleImage={replaceModuleImage}
          runAction={runAction}
          onSuccess={(msg) => message.success(msg)}
          onError={(msg) => message.error(msg)}
        />
      )}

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
