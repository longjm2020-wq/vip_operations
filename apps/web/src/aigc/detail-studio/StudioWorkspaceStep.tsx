/**
 * 电商详情页高定工作室 · 第 2 步：一体化「生图、排版、长图预览与导出」工作台
 * 合并原第 2 步（分镜生图 & 提示词）与原第 3 步（杂志排版与导出）：
 * - 顶部单行紧凑工具栏：进度胶囊 + 一键全托管/批量生成 + 资料检查/提示词工作包弹窗
 * - 左栏（分镜目录）：分组列表、拖拽排序、启用勾选、点击平滑跳转滚动到中栏长图对应屏
 * - 中栏（详情长图预览与直接编辑区）：屏间自定义间距与底色控制条 + 固定底图交互元素画布
 * - 右栏（双 Tab 检查器）：「排版与元素」（默认）与「生图与提示词」，支持替换图片 Ctrl+V 粘贴
 */
import { useEffect, useMemo, useRef, useState } from "react";
import {
  Alert,
  Button,
  Checkbox,
  Dropdown,
  Empty,
  Form,
  Input,
  InputNumber,
  Modal,
  Popconfirm,
  Popover,
  Segmented,
  Select,
  Slider,
  Space,
  Spin,
  Tabs,
  Tag,
  Tooltip,
  Upload,
} from "antd";
import {
  AlignCenterOutlined,
  AlignLeftOutlined,
  AlignRightOutlined,
  ArrowDownOutlined,
  ArrowUpOutlined,
  BgColorsOutlined,
  BorderOutlined,
  CopyOutlined,
  DeleteOutlined,
  DownloadOutlined,
  EllipsisOutlined,
  ExpandOutlined,
  EyeInvisibleOutlined,
  EyeOutlined,
  HolderOutlined,
  LockOutlined,
  PlusOutlined,
  ReloadOutlined,
  ScissorOutlined,
  SunOutlined,
  UndoOutlined,
  UploadOutlined,
  ZoomInOutlined,
} from "@ant-design/icons";
import { assetPreviewUrl, assetThumbUrl, assetUrl, stateText, type Item } from "../api";
import { useClipboardPasteUpload } from "../clipboard-upload";
import {
  DETAIL_OVERLAY_THEME_TOKENS,
  OVERLAY_ROLE_LABELS,
  fitElementBoxForText,
  isDetectedElementDirty,
  isElementEquivalentToOriginal,
  type DetailOverlayElement,
} from "../../../../../packages/aigc-engine/vendor/shared/detail-overlay-layout.mjs";
import { InteractiveOverlayCanvas } from "./InteractiveOverlayCanvas";
import { ImageLightboxModal, type LightboxImageItem } from "./ImageLightboxModal";
import { downloadFileViaBlob } from "./download-utils";
import {
  FLATLAY_SLOT_CONFIG,
  PURE_DATA_TYPES,
  QUICK_TWEAK_CHIPS,
  RUNNING_STATUSES,
  THEME_OPTIONS,
  activeRawAssetForModule,
  doneJobsForModule,
  latestJobForModule,
  type EditorialPackPayload,
  type QaSummaryPayload,
} from "./types";

export interface StudioWorkspaceStepProps {
  draft: Item;
  patch: (values: Item) => void;
  modules: Item[];
  enabledModules: Item[];
  outputs: Item[];
  selectedModule?: Item;
  setSelectedModuleId: (id: string) => void;
  patchModule: (id: string, updater: (m: Item) => Item) => void;
  commitModuleChange: (id: string, updater: (m: Item) => Item) => void;
  extractModuleElements: (moduleId: string, force?: boolean) => Promise<void>;
  extractingModuleIds: Record<string, boolean>;
  splitModuleLayers: (moduleId: string) => Promise<void>;
  splittingModuleId: string;
  preloadStats: { ready: number; total: number };
  autoSyncState: "idle" | "saving" | "saved";
  reorderModules: (sourceId: string, targetId: string) => void;
  previewMode: "composed" | "raw";
  setPreviewMode: (m: "composed" | "raw") => void;
  globalTheme: string;
  setGlobalTheme: (t: string) => void;
  isModelRetouch: boolean;
  autoRetouch: boolean;
  setAutoRetouch: (v: boolean) => void;
  imageModelConfigured: boolean;
  stats: {
    done: number;
    running: number;
    failed: number;
    dataCards: number;
    total: number;
    pct: number;
  };
  busy: string;
  compiled?: Item;
  setCompiled: (val: Item | undefined) => void;
  editorialPack?: EditorialPackPayload;
  loadEditorialPack: () => Promise<EditorialPackPayload | undefined>;
  qaResult?: QaSummaryPayload;
  qaOnlyIssues: boolean;
  anchorModalOpen: boolean;
  setAnchorModalOpen: (open: boolean) => void;
  localFolderConnected: boolean;
  localComposedPreviews: Record<string, string>;
  replaceModuleImage: (moduleId: string, file: File) => Promise<void>;
  lockFaceAnchor: (assetId: string | null) => Promise<void>;
  repairModuleFacePhysical: (moduleId: string) => Promise<boolean>;
  canLocalFaceLock: boolean;
  regenerateOtherModelModules: (excludeModuleId?: string) => Promise<void>;
  optimizeModuleContrast: (moduleId: string) => Promise<void>;
  downloadScopedPsd: (scope: "detail_merged" | "detail_zip" | "main_zip") => Promise<void>;
  runAction: (action: string, input?: Item, successText?: string) => Promise<unknown>;
  onSuccess: (msg: string) => void;
  onError: (msg: string) => void;
}

const GAP_COLOR_SWATCHES = [
  { label: "跟随主题", value: "" },
  { label: "纯白", value: "#FFFFFF" },
  { label: "宣纸", value: "#F4F1EC" },
  { label: "深空", value: "#111216" },
] as const;

const TEXT_COLOR_SWATCHES = ["#24211E", "#FFFFFF", "#8C5A3C", "#18181B", "#B45309", "#6C665F"];

function moduleScope(mod: Item): "detail" | "main" | "parse" {
  if (mod.type === "parse_sheet") return "parse";
  if (mod.id.startsWith("MAIN-") || mod.type === "main") return "main";
  return "detail";
}

function sanitizeDownloadSlug(raw: string, fallback: string) {
  return raw.replace(/[^\w\u4e00-\u9fff-]+/g, "_").slice(0, 32) || fallback;
}

export function StudioWorkspaceStep(props: StudioWorkspaceStepProps) {
  const {
    draft,
    patch,
    modules,
    enabledModules,
    outputs,
    selectedModule,
    setSelectedModuleId,
    patchModule,
    commitModuleChange,
    extractModuleElements,
    extractingModuleIds,
    splitModuleLayers,
    splittingModuleId,
    preloadStats,
    autoSyncState,
    reorderModules,
    previewMode,
    setPreviewMode,
    globalTheme,
    setGlobalTheme,
    isModelRetouch,
    autoRetouch,
    setAutoRetouch,
    imageModelConfigured,
    busy,
    compiled,
    setCompiled,
    editorialPack,
    loadEditorialPack,
    qaResult,
    qaOnlyIssues,
    anchorModalOpen,
    setAnchorModalOpen,
    localFolderConnected,
    localComposedPreviews,
    replaceModuleImage,
    lockFaceAnchor,
    repairModuleFacePhysical,
    canLocalFaceLock,
    regenerateOtherModelModules,
    optimizeModuleContrast,
    downloadScopedPsd,
    runAction,
    onSuccess,
    onError,
  } = props;

  const [viewScope, setViewScope] = useState<"detail" | "main" | "parse">("detail");
  const [inspectorTab, setInspectorTab] = useState<"layout" | "prompt">("layout");
  const [selectedElementId, setSelectedElementId] = useState("");
  const [marqueeMode, setMarqueeMode] = useState(false);
  const [liveGapPx, setLiveGapPx] = useState<number | null>(null);
  const [packBusy, setPackBusy] = useState(false);
  const [downloadingKind, setDownloadingKind] = useState<"psd" | "single" | null>(null);
  const [draggingId, setDraggingId] = useState("");
  const [dragOverId, setDragOverId] = useState("");
  const [replaceHover, setReplaceHover] = useState(false);
  const [replaceFocus, setReplaceFocus] = useState(false);
  const [lightboxModuleId, setLightboxModuleId] = useState<string | null>(null);

  const sliceRefs = useRef<Map<string, HTMLElement>>(new Map());
  const pendingScrollIdRef = useRef<string>("");

  const editorial = draft.editorialConfig || {};
  const screenGapPx = Math.max(
    0,
    Math.min(120, Math.round(liveGapPx !== null ? liveGapPx : Number(editorial.screenGapPx ?? 0))),
  );
  const screenGapColor = String(editorial.screenGapColor || "");
  const themeTokens =
    DETAIL_OVERLAY_THEME_TOKENS[globalTheme] || DETAIL_OVERLAY_THEME_TOKENS.morandi_orient;
  const resolvedGapColor = /^#[0-9a-fA-F]{6}$/.test(screenGapColor)
    ? screenGapColor
    : themeTokens.canvasBg;
  // 按 750px 电商详情标准宽等比缩放至 392px 预览框
  const previewGapPx =
    screenGapPx > 0 ? Math.max(2, Math.round((screenGapPx * 392) / 750)) : 0;

  const linkedChar = draft.linkedLibraries?.character;
  const faceAnchorId = String(editorial.faceAnchorAssetId || "");
  const faceAnchorCropId = String(editorial.faceAnchorCropAssetId || "");
  const lockedFaceAssetId: string | undefined =
    faceAnchorCropId || faceAnchorId || linkedChar?.faceAssetId || draft.assets?.person?.[0];
  const hasFaceCropAnchor = Boolean(faceAnchorCropId && faceAnchorId);
  const otherModelModuleCount = useMemo(
    () =>
      enabledModules.filter((m) => {
        if (m.id === selectedModule?.id) return false;
        if (["parse_sheet", "size", "material", "fitting", "detail", "story", "ending"].includes(m.type)) {
          return false;
        }
        const rawId = activeRawAssetForModule(m, outputs);
        if (faceAnchorId && rawId === faceAnchorId) return false;
        return true;
      }).length,
    [enabledModules, faceAnchorId, outputs, selectedModule?.id],
  );

  const parseSheetModule = useMemo(
    () => modules.find((m) => m.type === "parse_sheet"),
    [modules],
  );
  const parseSheetJob = parseSheetModule
    ? latestJobForModule(outputs, parseSheetModule.id)
    : undefined;
  const parseSheetDoneId =
    parseSheetJob?.status === "done" ? parseSheetJob.outputAssetId : undefined;
  const styleAnchorId = String(editorial.styleAnchorAssetId || "");

  const hasParse = enabledModules.some((m) => m.type === "parse_sheet");
  const hasMain = enabledModules.some((m) => moduleScope(m) === "main");

  const scopedModules = useMemo(() => {
    const filtered = enabledModules.filter((mod) => moduleScope(mod) === viewScope);
    if (!qaOnlyIssues || !qaResult) return filtered;
    return filtered.filter((mod) => {
      const report = qaResult.items[mod.id];
      return report ? report.grade !== "pass" : true;
    });
  }, [enabledModules, qaOnlyIssues, qaResult, viewScope]);

  const lightboxItems = useMemo<LightboxImageItem[]>(() => {
    const projectSlug = sanitizeDownloadSlug(
      String(draft.product?.name || draft.name || "detail"),
      "detail",
    );
    return scopedModules
      .map((mod) => {
        const rawId = activeRawAssetForModule(mod, outputs);
        const isParse = mod.type === "parse_sheet";
        const localUrl = previewMode === "composed" ? localComposedPreviews[mod.id] : undefined;
        const displayId =
          previewMode === "composed"
            ? mod.composedAssetId || rawId
            : rawId || mod.composedAssetId;
        const imageUrl = displayId ? assetUrl(displayId) : localUrl || "";
        if (!imageUrl) return null;
        const previewUrl = displayId ? assetPreviewUrl(displayId) : localUrl || undefined;
        const moduleSlug = sanitizeDownloadSlug(String(mod.name || mod.id || "module"), "module");
        return {
          moduleId: mod.id,
          title: mod.name || mod.id,
          imageUrl,
          previewUrl,
          modeLabel: isParse ? "解析图" : previewMode === "raw" ? "纯底图" : "成品图",
          downloadFileName: `${projectSlug}-${moduleSlug}.png`,
        } as LightboxImageItem;
      })
      .filter((item): item is LightboxImageItem => item !== null);
  }, [draft.name, draft.product?.name, localComposedPreviews, outputs, previewMode, scopedModules]);

  const groupedModules = useMemo(() => {
    const parse = modules.filter((m) => m.type === "parse_sheet");
    const main = modules.filter((m) => moduleScope(m) === "main");
    const detail = modules.filter((m) => moduleScope(m) === "detail");
    return [
      { key: "parse", label: "① 产品解析锚点图", items: parse },
      { key: "detail", label: "② 详情页分镜", items: detail },
      { key: "main", label: "③ 商品主图", items: main },
    ].filter((g) => g.items.length > 0);
  }, [modules]);

  // 切换分镜时自动退出框选模式，避免误框选
  useEffect(() => {
    setMarqueeMode(false);
  }, [selectedModule?.id]);

  // 切换分镜后若存在待滚动目标，在下一帧平滑定位到中栏长图对应屏
  useEffect(() => {
    const targetId = pendingScrollIdRef.current;
    if (!targetId) return;
    const raf = window.requestAnimationFrame(() => {
      const el = sliceRefs.current.get(targetId);
      if (el) {
        el.scrollIntoView({ behavior: "smooth", block: "center" });
        pendingScrollIdRef.current = "";
      }
    });
    return () => window.cancelAnimationFrame(raf);
  }, [viewScope, selectedModule?.id, scopedModules.length]);

  const jumpToModule = (mod: Item) => {
    setSelectedModuleId(mod.id);
    setSelectedElementId("");
    setMarqueeMode(false);
    const targetScope = moduleScope(mod);
    pendingScrollIdRef.current = mod.id;
    if (viewScope !== targetScope) {
      setViewScope(targetScope);
    } else {
      window.requestAnimationFrame(() => {
        const el = sliceRefs.current.get(mod.id);
        if (el) {
          el.scrollIntoView({ behavior: "smooth", block: "center" });
          pendingScrollIdRef.current = "";
        }
      });
    }
  };

  // 支持鼠标悬停或聚焦「替换本屏图片」区域时直接 Ctrl+V 粘贴图片替换
  useClipboardPasteUpload({
    accept: ".jpg,.jpeg,.png,.webp",
    disabled: !selectedModule || Boolean(busy),
    isHovered: replaceHover,
    isFocused: replaceFocus,
    priority: "normal",
    onFiles: (files) => {
      if (selectedModule && files[0]) {
        void replaceModuleImage(selectedModule.id, files[0]);
      }
    },
  });

  const selectedJob = selectedModule
    ? latestJobForModule(outputs, selectedModule.id)
    : undefined;
  const selectedRawAsset = activeRawAssetForModule(selectedModule, outputs);
  const selectedPreviewAsset =
    previewMode === "composed"
      ? selectedModule?.composedAssetId || selectedRawAsset
      : selectedRawAsset || selectedModule?.composedAssetId;
  const moduleHistory = useMemo(
    () => (selectedModule ? doneJobsForModule(outputs, selectedModule.id) : []),
    [outputs, selectedModule],
  );
  const isCurrentStyleAnchor = Boolean(
    selectedRawAsset && styleAnchorId === selectedRawAsset,
  );
  const isCurrentFaceAnchor = Boolean(
    selectedRawAsset && faceAnchorId === selectedRawAsset,
  );
  const selectedUnit = useMemo(() => {
    if (!selectedModule) return undefined;
    const fromPack = editorialPack?.stages
      .flatMap((s) => s.units)
      .find((u) => u.moduleId === selectedModule.id);
    if (fromPack) return fromPack;
    return (compiled?.units || []).find(
      (u: Item) => u.moduleId === selectedModule.id,
    );
  }, [compiled, editorialPack, selectedModule]);

  const selectedIsPureData = Boolean(
    selectedModule && PURE_DATA_TYPES.has(selectedModule.type),
  );
  const selectedHasVisualImage = Boolean(
    selectedModule &&
      selectedModule.type !== "parse_sheet" &&
      (selectedRawAsset || selectedModule.composedAssetId),
  );
  const selectedElements: DetailOverlayElement[] = useMemo(
    () =>
      selectedModule && Array.isArray(selectedModule.overlay?.elements)
        ? (selectedModule.overlay.elements as DetailOverlayElement[])
        : [],
    [selectedModule],
  );
  const activeElement = useMemo(
    () => selectedElements.find((el) => el.id === selectedElementId),
    [selectedElements, selectedElementId],
  );
  const hasDirtyElements = useMemo(
    () =>
      selectedElements.some(
        (el) => el.modified || el.deleted || el.visible === false || el.source !== "detected",
      ),
    [selectedElements],
  );
  const isExtractingCurrent = Boolean(
    selectedModule && extractingModuleIds[selectedModule.id],
  );
  const isSplittingCurrent = Boolean(
    selectedModule && splittingModuleId === selectedModule.id,
  );
  const isLayeredModule = Boolean(
    selectedModule &&
      (draft.renderMode === "layered" ||
        selectedModule.overlay?.cleanBaseAssetId ||
        selectedElements.some((el) => el.source === "layered")),
  );
  const brandAssetIdForLayer = draft.assets?.brand?.[0];
  const currentModuleAnalyzed = Boolean(
    selectedModule &&
      selectedRawAsset &&
      selectedModule.overlay?.elementsSourceAssetId === selectedRawAsset,
  );

  const updateElementsForModule = (
    modId: string,
    nextElements: DetailOverlayElement[],
    commit = false,
  ) => {
    const updater = (m: Item) => ({
      ...m,
      overlay: { ...m.overlay, enabled: true, elements: nextElements },
    });
    if (commit) commitModuleChange(modId, updater);
    else patchModule(modId, updater);
  };

  const updateActiveElement = (
    patchEl: Partial<DetailOverlayElement>,
    markModified = true,
  ) => {
    if (!selectedModule || !activeElement) return;
    const shouldRefit =
      patchEl.text !== undefined ||
      patchEl.fontSize !== undefined ||
      patchEl.align !== undefined;
    const next = selectedElements.map((el) => {
      if (el.id !== activeElement.id) return el;
      const merged: DetailOverlayElement = { ...el, ...patchEl };
      if (shouldRefit) {
        const fitted = fitElementBoxForText(merged, String(merged.text ?? ""));
        merged.x = fitted.x;
        merged.width = fitted.width;
        if (patchEl.text !== undefined && fitted.fontSize !== undefined) {
          merged.fontSize = fitted.fontSize;
        }
      }
      if (isElementEquivalentToOriginal(merged)) {
        return {
          ...merged,
          x: el.origBox ? el.origBox.x : merged.x,
          y: el.origBox ? el.origBox.y : merged.y,
          width: el.origBox ? el.origBox.width : merged.width,
          height: el.origBox ? el.origBox.height : merged.height,
          modified: false,
        };
      }
      return { ...merged, ...(markModified ? { modified: true } : {}) };
    });
    updateElementsForModule(selectedModule.id, next, true);
  };

  const restoreSingleElement = (elId: string) => {
    if (!selectedModule) return;
    const next = selectedElements.map((el) =>
      el.id === elId
        ? {
            ...el,
            text: el.origText ?? el.text,
            x: el.origBox ? el.origBox.x : el.x,
            y: el.origBox ? el.origBox.y : el.y,
            width: el.origBox ? el.origBox.width : el.width,
            height: el.origBox ? el.origBox.height : el.height,
            modified: false,
            deleted: false,
            visible: true,
          }
        : el,
    );
    updateElementsForModule(selectedModule.id, next, true);
  };

  const eraseOrRemoveElement = (el: DetailOverlayElement) => {
    if (!selectedModule) return;
    const next = el.origBox
      ? selectedElements.map((item) =>
          item.id === el.id ? { ...item, deleted: true, visible: false } : item,
        )
      : selectedElements.filter((item) => item.id !== el.id);
    updateElementsForModule(selectedModule.id, next, true);
    setSelectedElementId("");
  };

  /** 调整元素图层上下顺序（数组下标越大，画布渲染越靠前）。 */
  const moveElementLayer = (elId: string, delta: -1 | 1) => {
    if (!selectedModule) return;
    const idx = selectedElements.findIndex((item) => item.id === elId);
    const targetIdx = idx + delta;
    if (idx < 0 || targetIdx < 0 || targetIdx >= selectedElements.length) return;
    const next = [...selectedElements];
    const [moved] = next.splice(idx, 1);
    next.splice(targetIdx, 0, moved);
    updateElementsForModule(selectedModule.id, next, true);
  };

  const addTransparentLayer = (kind: "text" | "divider" | "logo") => {
    if (!selectedModule) return;
    const id = `layer-${Date.now().toString(36).slice(-5)}`;
    let nextEl: DetailOverlayElement;
    if (kind === "logo") {
      if (!brandAssetIdForLayer) return;
      nextEl = {
        id,
        kind: "logo",
        role: "logo",
        source: "layered",
        label: "品牌 LOGO",
        assetId: brandAssetIdForLayer,
        x: 6,
        y: 5,
        width: 18,
        fontSize: 22,
        fontWeight: "500",
        align: "left",
        letterSpacing: 0,
        modified: true,
        visible: true,
      };
    } else if (kind === "divider") {
      nextEl = {
        id,
        kind: "divider",
        role: "divider",
        source: "layered",
        label: "装饰细线",
        x: 42,
        y: 26,
        width: 16,
        height: 0.25,
        color: themeTokens.divider,
        align: "left",
        modified: true,
        visible: true,
      };
    } else {
      nextEl = {
        id,
        kind: "text",
        role: "custom",
        source: "layered",
        label: "新文字",
        text: "点击双击修改文字",
        x: 20,
        y: 20,
        width: 56,
        fontSize: 34,
        fontWeight: "500",
        fontFamily: globalTheme === "promo_bold" ? "sans" : "serif",
        color: themeTokens.textPrimary,
        align: "left",
        letterSpacing: 1,
        modified: true,
        visible: true,
      };
    }
    updateElementsForModule(selectedModule.id, [...selectedElements, nextEl], true);
    setSelectedElementId(id);
  };

  const resetAllElementsToOriginal = () => {
    if (!selectedModule) return;
    if (selectedModule.overlay?.cleanBaseAssetId) {
      commitModuleChange(selectedModule.id, (m) => ({
        ...m,
        overlay: {
          ...m.overlay,
          cleanBaseAssetId: "",
          elements: [],
          elementsSourceAssetId: "",
        },
      }));
      setSelectedElementId("");
      onSuccess("已解除拆层并恢复原始底图");
      return;
    }
    const next = selectedElements
      .filter((el) => el.source === "detected" && el.origBox)
      .map((el) => ({
        ...el,
        text: el.origText ?? el.text,
        x: el.origBox!.x,
        y: el.origBox!.y,
        width: el.origBox!.width,
        height: el.origBox!.height,
        modified: false,
        deleted: false,
        visible: true,
      }));
    updateElementsForModule(selectedModule.id, next, true);
    setSelectedElementId("");
    onSuccess("已恢复为原始底图");
  };

  const copyText = async (text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      onSuccess(`已复制${label}`);
    } catch {
      onError("复制失败，请手动选中复制");
    }
  };

  const downloadMarkdown = (pack: EditorialPackPayload) => {
    const blob = new Blob([pack.markdown], { type: "text/markdown;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    const slug = (draft.product?.name || draft.name || "detail")
      .replace(/[^\w\u4e00-\u9fff-]+/g, "_")
      .slice(0, 32);
    a.href = url;
    a.download = `${slug}-高定策划与独立提示词.md`;
    a.click();
    // 延迟释放 Blob URL，避免 WebView2 保存对话框打开期间对象提前失效
    window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
    onSuccess("已下载《高定策划与独立提示词.md》工作包");
  };

  const handleDownloadSinglePsd = async () => {
    if (!selectedModule || downloadingKind !== null) return;
    setDownloadingKind("psd");
    try {
      const projectSlug = sanitizeDownloadSlug(
        String(draft.product?.name || draft.name || "detail"),
        "detail",
      );
      const moduleSlug = sanitizeDownloadSlug(
        String(selectedModule.name || selectedModule.id || "module"),
        "module",
      );
      const url = `/api/v1/aigc/detail-projects/${encodeURIComponent(draft.id)}/export-psd?moduleId=${encodeURIComponent(selectedModule.id)}`;
      const fileName = await downloadFileViaBlob(url, `${projectSlug}-${moduleSlug}.psd`);
      onSuccess(`已开始下载 ${fileName}`);
    } catch (e: unknown) {
      onError(e instanceof Error ? e.message : "下载 PSD 失败");
    } finally {
      setDownloadingKind(null);
    }
  };

  const handleDownloadSingleImage = async () => {
    if (!selectedModule || !selectedPreviewAsset || downloadingKind !== null) return;
    setDownloadingKind("single");
    try {
      const projectSlug = sanitizeDownloadSlug(
        String(draft.product?.name || draft.name || "detail"),
        "detail",
      );
      const moduleSlug = sanitizeDownloadSlug(
        String(selectedModule.name || selectedModule.id || "module"),
        "module",
      );
      const fileName = await downloadFileViaBlob(
        assetUrl(selectedPreviewAsset, true),
        `${projectSlug}-${moduleSlug}.png`,
      );
      onSuccess(`已开始下载 ${fileName}`);
    } catch (e: unknown) {
      onError(e instanceof Error ? e.message : "下载单屏图片失败");
    } finally {
      setDownloadingKind(null);
    }
  };

  const handleCopyFullPack = async () => {
    setPackBusy(true);
    try {
      const pack = editorialPack || (await loadEditorialPack());
      if (pack?.markdown) await copyText(pack.markdown, "全套策划与分阶段提示词");
    } finally {
      setPackBusy(false);
    }
  };

  const handleDownloadPack = async () => {
    setPackBusy(true);
    try {
      const pack = editorialPack || (await loadEditorialPack());
      if (pack?.markdown) downloadMarkdown(pack);
    } finally {
      setPackBusy(false);
    }
  };

  const patchScreenGap = (nextGap?: number, nextColor?: string) => {
    const nextEditorial: Item = { ...editorial };
    if (nextGap !== undefined) {
      nextEditorial.screenGapPx = Math.max(0, Math.min(120, Math.round(nextGap)));
    }
    if (nextColor !== undefined) {
      nextEditorial.screenGapColor = nextColor;
    }
    patch({ editorialConfig: nextEditorial });
  };

  return (
    <>
      {compiled && (
        <Alert
          type={compiled.valid ? "success" : "warning"}
          showIcon
          closable
          onClose={() => setCompiled(undefined)}
          title={
            compiled.valid
              ? `检查通过，共 ${compiled.units.length} 个分镜就绪`
              : "以下资料需补充"
          }
          description={compiled.issues.map((i: Item) => (
            <div key={`${i.field}-${i.message}`}>{i.message}</div>
          ))}
        />
      )}

      {!modules.length ? (
        <div className="dst-canvas-stage">
          <Empty description="尚未策划模块，请返回「1 选款填料」点击「生成高定策划方案」" />
        </div>
      ) : (
        <div className="dst-studio-grid">
          {/* 左栏：分组分镜目录（点击平滑跳转定位中栏长图对应屏） */}
          <aside className="dst-card dst-studio-sidebar">
            <div className="dst-module-list">
              {groupedModules.map((group) => (
                <div key={group.key} className="dst-module-group">
                  <div className="dst-module-group-title">{group.label}</div>
                  {group.items.map((mod) => {
                    const job = latestJobForModule(outputs, mod.id);
                    const isPureData = PURE_DATA_TYPES.has(mod.type);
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
                    const thumbId =
                      mod.composedAssetId || activeRawAssetForModule(mod, outputs);
                    const isDraggable = mod.type !== "parse_sheet";
                    return (
                      <div
                        key={mod.id}
                        draggable={isDraggable}
                        onDragStart={() => {
                          if (isDraggable) setDraggingId(mod.id);
                        }}
                        onDragOver={(e) => {
                          if (!draggingId || !isDraggable || draggingId === mod.id) return;
                          e.preventDefault();
                          setDragOverId(mod.id);
                        }}
                        onDragLeave={() => {
                          if (dragOverId === mod.id) setDragOverId("");
                        }}
                        onDrop={(e) => {
                          e.preventDefault();
                          if (draggingId && isDraggable && draggingId !== mod.id) {
                            reorderModules(draggingId, mod.id);
                          }
                          setDraggingId("");
                          setDragOverId("");
                        }}
                        onDragEnd={() => {
                          setDraggingId("");
                          setDragOverId("");
                        }}
                        className={`dst-module-row${selectedModule?.id === mod.id ? " is-selected" : ""}${dragOverId === mod.id ? " is-drag-over" : ""}`}
                        onClick={() => jumpToModule(mod)}
                      >
                        {isDraggable && <HolderOutlined className="dst-drag-handle" />}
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
                        {thumbId && (
                          <img
                            className="dst-module-mini-thumb"
                            src={assetThumbUrl(thumbId)}
                            alt=""
                            loading="lazy"
                            decoding="async"
                          />
                        )}
                        <span className="dst-module-name" title={mod.name}>
                          {mod.name}
                        </span>
                        <Tooltip title={isPureData ? "0 Token 高清矢量刷新（锐利零错字）" : "重绘此屏"}>
                          <Button
                            type="text"
                            size="small"
                            icon={<ReloadOutlined />}
                            disabled={!isPureData && !imageModelConfigured}
                            onClick={(e) => {
                              e.stopPropagation();
                              void runAction(
                                "generate",
                                { moduleId: mod.id },
                                isPureData
                                  ? `已 0 Token 刷新高清矢量规格表：${mod.name}`
                                  : `已重新提交 ${mod.name}`,
                              );
                            }}
                          />
                        </Tooltip>
                      </div>
                    );
                  })}
                </div>
              ))}
            </div>
          </aside>

          {/* 中栏：详情长图预览与固定底图交互元素编辑区 */}
          <section className="dst-long-preview-stage">
            <div className="dst-long-preview-controls">
              <Space size={8} wrap>
                <Segmented
                  size="small"
                  value={viewScope}
                  onChange={(v) => setViewScope(v as "detail" | "main" | "parse")}
                  options={[
                    { value: "detail", label: "详情长图" },
                    ...(hasMain ? [{ value: "main", label: "商品主图" }] : []),
                    ...(hasParse ? [{ value: "parse", label: "解析图" }] : []),
                  ]}
                />
                <Segmented
                  size="small"
                  value={previewMode}
                  onChange={(v) => setPreviewMode(v as "composed" | "raw")}
                  options={[
                    { value: "composed", label: "编辑 / 成品" },
                    { value: "raw", label: "纯底图" },
                  ]}
                />
              </Space>

              {viewScope === "detail" && (
                <Popover
                  trigger="click"
                  placement="bottomRight"
                  content={
                    <div className="dst-gap-popover">
                      <div className="dst-gap-popover-row">
                        <span className="dst-gap-label">屏间间距</span>
                        <Slider
                          min={0}
                          max={80}
                          step={2}
                          value={Math.min(80, screenGapPx)}
                          onChange={(v) => setLiveGapPx(v)}
                          onChangeComplete={(v) => {
                            setLiveGapPx(null);
                            patchScreenGap(v);
                          }}
                          style={{ flex: 1, margin: "0 8px" }}
                        />
                        <InputNumber
                          size="small"
                          min={0}
                          max={120}
                          value={screenGapPx}
                          suffix="px"
                          style={{ width: 74 }}
                          onChange={(v) => {
                            setLiveGapPx(null);
                            patchScreenGap(Number(v ?? 0));
                          }}
                        />
                      </div>
                      <div className="dst-gap-popover-row">
                        <div className="dst-gap-presets">
                          {[0, 12, 24, 40].map((val) => (
                            <button
                              key={val}
                              type="button"
                              className={`dst-gap-chip${screenGapPx === val ? " is-active" : ""}`}
                              onClick={() => {
                                setLiveGapPx(null);
                                patchScreenGap(val);
                              }}
                            >
                              {val === 0 ? "无缝" : `${val}px`}
                            </button>
                          ))}
                        </div>
                        <div className="dst-gap-colors">
                          {GAP_COLOR_SWATCHES.map((sw) => {
                            const active = screenGapColor === sw.value;
                            return (
                              <Tooltip key={sw.label} title={sw.label}>
                                <button
                                  type="button"
                                  aria-label={`间距底色：${sw.label}`}
                                  className={`dst-gap-color-dot${active ? " is-active" : ""}`}
                                  style={{
                                    background: sw.value || themeTokens.canvasBg,
                                  }}
                                  onClick={() => patchScreenGap(undefined, sw.value)}
                                />
                              </Tooltip>
                            );
                          })}
                          <Tooltip title="自定义间距底色">
                            <input
                              type="color"
                              aria-label="自定义间距底色"
                              className="dst-gap-color-picker"
                              value={resolvedGapColor}
                              onChange={(e) =>
                                patchScreenGap(undefined, e.target.value.toUpperCase())
                              }
                            />
                          </Tooltip>
                        </div>
                      </div>
                    </div>
                  }
                >
                  <Button size="small" className="dst-gap-trigger">
                    <span
                      className="dst-gap-trigger-swatch"
                      style={{ background: resolvedGapColor }}
                    />
                    间距 {screenGapPx === 0 ? "无缝" : `${screenGapPx}px`}
                  </Button>
                </Popover>
              )}
            </div>

            <div
              className={`dst-long-preview-scroll${viewScope === "detail" ? " is-detail-scroll" : ""}`}
            >
              <div
                className={
                  viewScope === "main"
                    ? "dst-main-grid-stage"
                    : viewScope === "parse"
                      ? "dst-parse-preview-frame"
                      : "dst-long-preview-frame"
                }
                style={
                  viewScope === "detail"
                    ? {
                        gap: `${previewGapPx}px`,
                        background: resolvedGapColor,
                      }
                    : undefined
                }
              >
                {scopedModules.map((mod) => {
                  const rawId = activeRawAssetForModule(mod, outputs);
                  const isPureData = PURE_DATA_TYPES.has(mod.type);
                  const isParse = mod.type === "parse_sheet";
                  const isSel = selectedModule?.id === mod.id;
                  const localPreviewUrl =
                    previewMode === "composed" ? localComposedPreviews[mod.id] : undefined;
                  const displayId =
                    previewMode === "composed"
                      ? mod.composedAssetId || rawId
                      : rawId || mod.composedAssetId;
                  const canInteractive =
                    previewMode === "composed" &&
                    !isParse &&
                    Boolean(rawId || mod.composedAssetId);
                  const cleanBaseId = mod.overlay?.cleanBaseAssetId;
                  const baseUrlForCanvas = cleanBaseId
                    ? assetPreviewUrl(cleanBaseId)
                    : rawId
                      ? assetPreviewUrl(rawId)
                      : localPreviewUrl
                        ? localPreviewUrl
                        : mod.composedAssetId
                          ? assetPreviewUrl(mod.composedAssetId)
                          : "";
                  const hasModifiedElements =
                    Boolean(cleanBaseId) ||
                    (Array.isArray(mod.overlay?.elements) &&
                      mod.overlay.elements.some(
                        (el: DetailOverlayElement) =>
                          isDetectedElementDirty(el) || el.source !== "detected",
                      ));
                  const mountInteractiveCanvas =
                    canInteractive && Boolean(baseUrlForCanvas) && (isSel || hasModifiedElements);
                  const hasZoomableImage = Boolean(displayId || localPreviewUrl);
                  const modTheme = mod.overlay?.theme || globalTheme;

                  return (
                    <div
                      key={mod.id}
                      ref={(node) => {
                        if (node) sliceRefs.current.set(mod.id, node);
                        else sliceRefs.current.delete(mod.id);
                      }}
                      className={`dst-long-slice${isSel ? " is-selected" : ""}`}
                      onClick={(e) => {
                        setSelectedModuleId(mod.id);
                        // 解析图与纯底图模式下单击图片直接弹出高清放大灯箱
                        if (hasZoomableImage && (isParse || previewMode === "raw")) {
                          setSelectedElementId("");
                          setLightboxModuleId(mod.id);
                          return;
                        }
                        // 非选中屏已有预加载元素时，支持点击文字位置一步直选该元素
                        if (!isSel && Array.isArray(mod.overlay?.elements) && mod.overlay.elements.length) {
                          const rect = e.currentTarget.getBoundingClientRect();
                          if (rect.width > 20 && rect.height > 20) {
                            const clickX = ((e.clientX - rect.left) / rect.width) * 100;
                            const clickY = ((e.clientY - rect.top) / rect.height) * 100;
                            const pad = 1.5;
                            const hit = (mod.overlay.elements as DetailOverlayElement[]).find((el) => {
                              if (!el || el.deleted === true || el.visible === false) return false;
                              const ew = Number(el.width ?? (el.kind === "badge" ? 28 : 40));
                              const eh = Number(el.height ?? 5);
                              return (
                                clickX >= el.x - pad &&
                                clickX <= el.x + ew + pad &&
                                clickY >= el.y - pad &&
                                clickY <= el.y + eh + pad
                              );
                            });
                            setSelectedElementId(hit ? hit.id : "");
                            return;
                          }
                        }
                        setSelectedElementId("");
                      }}
                    >
                      <div className="dst-long-slice-tag">
                        <span>{mod.name}</span>
                        {hasZoomableImage && (
                          <button
                            type="button"
                            className="dst-slice-zoom-btn"
                            title="放大查看高清原图"
                            onClick={(e) => {
                              e.stopPropagation();
                              setSelectedModuleId(mod.id);
                              setLightboxModuleId(mod.id);
                            }}
                          >
                            <ZoomInOutlined /> 放大
                          </button>
                        )}
                      </div>

                      {mountInteractiveCanvas ? (
                        <InteractiveOverlayCanvas
                          module={mod}
                          baseImageUrl={baseUrlForCanvas}
                          theme={modTheme}
                          editable={!isParse}
                          isSelectedModule={isSel}
                          selectedElementId={selectedElementId}
                          marqueeMode={isSel && marqueeMode}
                          onFinishMarquee={() => setMarqueeMode(false)}
                          onSelectModule={() => setSelectedModuleId(mod.id)}
                          onSelectElement={(elId) => setSelectedElementId(elId)}
                          onChangeElements={(next) =>
                            updateElementsForModule(mod.id, next, false)
                          }
                          onCommitChange={(next) =>
                            updateElementsForModule(mod.id, next, true)
                          }
                          onDoubleClickBackground={() => setLightboxModuleId(mod.id)}
                        />
                      ) : canInteractive && baseUrlForCanvas ? (
                        <img
                          src={baseUrlForCanvas}
                          alt={mod.name}
                          loading="lazy"
                          decoding="async"
                          draggable={false}
                          onDoubleClick={(e) => {
                            e.stopPropagation();
                            setLightboxModuleId(mod.id);
                          }}
                        />
                      ) : localPreviewUrl ? (
                        <img
                          src={localPreviewUrl}
                          alt={mod.name}
                          className="dst-zoomable-img"
                          decoding="async"
                          onDoubleClick={(e) => {
                            e.stopPropagation();
                            setLightboxModuleId(mod.id);
                          }}
                        />
                      ) : displayId ? (
                        <img
                          src={assetPreviewUrl(displayId)}
                          alt={mod.name}
                          className="dst-zoomable-img"
                          loading="lazy"
                          decoding="async"
                          onDoubleClick={(e) => {
                            e.stopPropagation();
                            setLightboxModuleId(mod.id);
                          }}
                        />
                      ) : (
                        <div className="dst-phone-placeholder">
                          <div style={{ textAlign: "center" }}>
                            <div>{mod.name}</div>
                            <Space size={6} style={{ marginTop: 8 }}>
                              {!isPureData && imageModelConfigured && (
                                <Button
                                  size="small"
                                  type="primary"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    void runAction(
                                      "generate",
                                      { moduleId: mod.id },
                                      `已提交生成 ${mod.name}`,
                                    );
                                  }}
                                >
                                  生成此屏
                                </Button>
                              )}
                              {!isParse && !localFolderConnected && (
                                <Button
                                  size="small"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    void runAction(
                                      "compose",
                                      { moduleId: mod.id, theme: globalTheme },
                                      `已免费渲染 ${mod.name}`,
                                    );
                                  }}
                                >
                                  免费排版
                                </Button>
                              )}
                            </Space>
                          </div>
                        </div>
                      )}
                      {Boolean(faceAnchorId && rawId === faceAnchorId) && (
                        <span className="dst-face-anchor-badge" title="已锁定此屏模特人脸为全套基准">
                          <LockOutlined /> 人脸基准
                        </span>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          </section>

          {/* 右栏：极简双 Tab 检查器（「排版与元素」 / 「生图与提示词」） */}
          <aside className="dst-card dst-studio-inspector">
            <div className="dst-inspector-head">
              <div className="dst-inspector-title">
                <strong title={selectedModule?.name || "检查器"}>
                  {selectedModule?.name || "选择左侧分镜"}
                </strong>
                {autoSyncState === "saving" && (
                  <span className="dst-sync-pill is-saving">同步中…</span>
                )}
                {autoSyncState === "saved" && (
                  <span className="dst-sync-pill is-saved">已自动刷新</span>
                )}
                {selectedModule && qaResult?.items[selectedModule.id] && (
                  <span
                    className={`dst-qa-badge is-${qaResult.items[selectedModule.id].grade}`}
                  >
                    {qaResult.items[selectedModule.id].score}分
                  </span>
                )}
              </div>
              {selectedModule && (
                <Space size={4} wrap>
                  <Tooltip title={selectedIsPureData ? "0 Token 高清矢量刷新（锐利零错字）" : "重绘此屏"}>
                    <Button
                      size="small"
                      icon={<ReloadOutlined />}
                      disabled={!selectedIsPureData && !imageModelConfigured}
                      onClick={() =>
                        void runAction(
                          "generate",
                          { moduleId: selectedModule.id },
                          selectedIsPureData
                            ? `已 0 Token 刷新高清矢量规格表：${selectedModule.name}`
                            : `已提交重绘 ${selectedModule.name}`,
                        )
                      }
                    />
                  </Tooltip>
                  <span
                    tabIndex={0}
                    className={`dst-paste-inline-wrap${replaceHover || replaceFocus ? " is-paste-ready" : ""}`}
                    onMouseEnter={() => setReplaceHover(true)}
                    onMouseLeave={() => setReplaceHover(false)}
                    onFocus={() => setReplaceFocus(true)}
                    onBlur={() => setReplaceFocus(false)}
                    title="点击上传或悬停按 Ctrl+V 粘贴替换本屏图片"
                  >
                    <Upload
                      accept=".jpg,.jpeg,.png,.webp"
                      showUploadList={false}
                      beforeUpload={(file) => {
                        void replaceModuleImage(selectedModule.id, file);
                        return false;
                      }}
                    >
                      <Button
                        size="small"
                        icon={<UploadOutlined />}
                        loading={busy === "replace-img"}
                      >
                        换图
                      </Button>
                    </Upload>
                  </span>
                  {selectedPreviewAsset && !selectedIsPureData && (
                    <Dropdown
                      trigger={["click"]}
                      placement="bottomRight"
                      menu={{
                        items: [
                          { key: "single", label: "当前单屏 PSD（原生可编辑 T 文字层）" },
                          { type: "divider" },
                          { key: "detail_merged", label: "整套详情页 · 合并长图 PSD（按屏分组）" },
                          { key: "detail_zip", label: "整套详情页 · 分屏 PSD 包 (.zip)" },
                          { key: "main_zip", label: "整套商品主图 · 分图 PSD 包 (.zip)" },
                        ],
                        onClick: ({ key }) => {
                          if (key === "single") {
                            void handleDownloadSinglePsd();
                          } else {
                            void downloadScopedPsd(
                              key as "detail_merged" | "detail_zip" | "main_zip",
                            );
                          }
                        },
                      }}
                    >
                      <Button
                        size="small"
                        loading={downloadingKind === "psd" || busy === "export"}
                        disabled={downloadingKind !== null && downloadingKind !== "psd"}
                      >
                        PSD ▾
                      </Button>
                    </Dropdown>
                  )}
                  {selectedPreviewAsset && (
                    <Tooltip title="放大查看高清原图">
                      <Button
                        size="small"
                        icon={<ZoomInOutlined />}
                        onClick={() => setLightboxModuleId(selectedModule.id)}
                      />
                    </Tooltip>
                  )}
                  {selectedPreviewAsset && (
                    <Tooltip title="下载单屏">
                      <Button
                        size="small"
                        icon={<DownloadOutlined />}
                        loading={downloadingKind === "single"}
                        disabled={downloadingKind !== null && downloadingKind !== "single"}
                        onClick={() => void handleDownloadSingleImage()}
                      />
                    </Tooltip>
                  )}
                </Space>
              )}
            </div>

            {selectedModule && (
              <Tabs
                size="small"
                activeKey={inspectorTab}
                onChange={(k) => setInspectorTab(k as "layout" | "prompt")}
                items={[
                  {
                    key: "layout",
                    label: "排版与元素",
                    children: (
                      <div className="dst-inspector-body">
                        {qaResult?.items[selectedModule.id] &&
                          qaResult.items[selectedModule.id].grade !== "pass" && (
                            <div className="dst-qa-panel" style={{ marginBottom: 10 }}>
                              {qaResult.items[selectedModule.id].checks
                                .filter((c) => c.status !== "pass")
                                .map((c) => (
                                  <div key={c.key} className="dst-qa-item">
                                    <span>
                                      {c.label}：{c.detail}
                                    </span>
                                    {c.key === "face_identity" && lockedFaceAssetId && (
                                      <Button
                                        size="small"
                                        type="primary"
                                        icon={<LockOutlined />}
                                        loading={busy === "face-lock-repair"}
                                        style={{ marginLeft: 8 }}
                                        onClick={() =>
                                          void repairModuleFacePhysical(selectedModule.id)
                                        }
                                      >
                                        一键 0 Token 修脸
                                      </Button>
                                    )}
                                  </div>
                                ))}
                            </div>
                          )}

                        {isModelRetouch && (
                          <Checkbox
                            style={{ marginBottom: 10 }}
                            checked={autoRetouch}
                            onChange={(e) => setAutoRetouch(e.target.checked)}
                          >
                            实拍商业棚拍精修
                          </Checkbox>
                        )}

                        {selectedHasVisualImage ? (
                          <div className="dst-el-manager">
                            {/* 单行主操作栏：高频添加/框选外露，低频操作收纳进 ··· 菜单 */}
                            <div className="dst-el-action-bar">
                              <Button
                                size="small"
                                icon={<PlusOutlined />}
                                onClick={() => addTransparentLayer("text")}
                              >
                                文字
                              </Button>
                              <Button
                                size="small"
                                type={marqueeMode ? "primary" : "default"}
                                icon={<BorderOutlined />}
                                onClick={() => setMarqueeMode((v) => !v)}
                              >
                                {marqueeMode ? "框选中…" : "框选改字"}
                              </Button>
                              <Button
                                size="small"
                                icon={<PlusOutlined />}
                                onClick={() => addTransparentLayer("divider")}
                              >
                                细线
                              </Button>
                              {brandAssetIdForLayer && (
                                <Button
                                  size="small"
                                  icon={<PlusOutlined />}
                                  onClick={() => addTransparentLayer("logo")}
                                >
                                  LOGO
                                </Button>
                              )}
                              <Tooltip title="按底图与服装明暗自动调整文字高对比度，跨明暗交界区自动叠加柔雾衬底">
                                <Button
                                  size="small"
                                  icon={<BgColorsOutlined />}
                                  onClick={() => void optimizeModuleContrast(selectedModule.id)}
                                >
                                  高对比
                                </Button>
                              </Tooltip>
                              <Dropdown
                                trigger={["click"]}
                                placement="bottomRight"
                                menu={{
                                  items: [
                                    ...(!isLayeredModule && draft.renderMode !== "layered"
                                      ? [
                                          {
                                            key: "split",
                                            icon: <ScissorOutlined />,
                                            label: isSplittingCurrent ? "拆层中…" : "拆成透明图层",
                                            disabled: isSplittingCurrent,
                                          },
                                        ]
                                      : []),
                                    ...(!selectedModule.overlay?.cleanBaseAssetId
                                      ? [
                                          {
                                            key: "reextract",
                                            icon: <ReloadOutlined />,
                                            label: isExtractingCurrent ? "识别中…" : "重新识别图中元素",
                                            disabled: isExtractingCurrent,
                                          },
                                        ]
                                      : []),
                                    ...(hasDirtyElements || Boolean(selectedModule.overlay?.cleanBaseAssetId)
                                      ? [
                                          {
                                            key: "reset",
                                            icon: <UndoOutlined />,
                                            label: selectedModule.overlay?.cleanBaseAssetId
                                              ? "解除拆层并恢复原图"
                                              : "恢复原图",
                                            danger: true,
                                          },
                                        ]
                                      : []),
                                  ],
                                  onClick: ({ key }) => {
                                    if (key === "split") {
                                      void splitModuleLayers(selectedModule.id);
                                    } else if (key === "reextract") {
                                      void extractModuleElements(selectedModule.id, true);
                                    } else if (key === "reset") {
                                      resetAllElementsToOriginal();
                                    }
                                  },
                                }}
                              >
                                <Button
                                  size="small"
                                  icon={<EllipsisOutlined />}
                                  aria-label="更多元素操作"
                                  className="dst-el-more-btn"
                                />
                              </Dropdown>
                            </div>

                            {/* 紧凑状态行 */}
                            <div className="dst-el-toolbar-row">
                              {isSplittingCurrent ? (
                                <span className="dst-el-status-pill is-loading">
                                  <Spin size="small" />
                                  拆分图层中…
                                </span>
                              ) : isExtractingCurrent ? (
                                <span className="dst-el-status-pill is-loading">
                                  <Spin size="small" />
                                  解析中…
                                </span>
                              ) : isLayeredModule ? (
                                <span className="dst-el-status-pill is-layered">
                                  <span className="dst-el-status-dot" />
                                  真透明分层 · {selectedElements.filter((el) => el.deleted !== true).length} 层
                                </span>
                              ) : currentModuleAnalyzed && selectedElements.length > 0 ? (
                                <span className="dst-el-status-pill is-ready">
                                  <span className="dst-el-status-dot" />
                                  已识别 {selectedElements.length} 处 · 点击图上或下方列表编辑
                                </span>
                              ) : currentModuleAnalyzed ? (
                                <span className="dst-el-status-pill">
                                  已扫描 · 可点「框选改字」或「+ 文字」
                                </span>
                              ) : (
                                <Button
                                  size="small"
                                  onClick={() =>
                                    void extractModuleElements(selectedModule.id, true)
                                  }
                                >
                                  重试识别
                                </Button>
                              )}
                              {!isLayeredModule && preloadStats.total > 1 && preloadStats.ready < preloadStats.total && (
                                <span className="dst-el-preload-meta">
                                  预热 {preloadStats.ready}/{preloadStats.total}
                                </span>
                              )}
                            </div>

                            {/* 直出图未拆层时的轻量一键引导条 */}
                            {!isLayeredModule &&
                              draft.renderMode !== "layered" &&
                              currentModuleAnalyzed &&
                              selectedElements.length > 0 && (
                                <div className="dst-split-banner">
                                  <span>需要像 PS 一样任意拖移不损背景？</span>
                                  <Button
                                    size="small"
                                    type="link"
                                    loading={isSplittingCurrent}
                                    onClick={() => void splitModuleLayers(selectedModule.id)}
                                  >
                                    一键拆透明层
                                  </Button>
                                </div>
                              )}

                            {/* 纵向图层卡片列表（倒序展示，最上方对应画面最前景） */}
                            {selectedElements.length > 0 && (
                              <div className="dst-layer-list" role="list" aria-label="图层列表">
                                {selectedElements
                                  .map((el, rawIdx) => ({ el, rawIdx }))
                                  .reverse()
                                  .map(({ el, rawIdx }) => {
                                    const roleLabel =
                                      el.label ||
                                      (el.role && OVERLAY_ROLE_LABELS[el.role]) ||
                                      "元素";
                                    const previewText =
                                      el.kind === "logo"
                                        ? el.label || "品牌 LOGO"
                                        : el.kind === "divider"
                                          ? el.label || "装饰细线"
                                          : (el.text || "").trim().replace(/\s+/g, " ") || roleLabel;
                                    const typeGlyph =
                                      el.kind === "logo"
                                        ? "L"
                                        : el.kind === "divider"
                                          ? "—"
                                          : el.kind === "badge"
                                            ? "标"
                                            : "T";
                                    const active = el.id === selectedElementId;
                                    const deleted = el.deleted === true;
                                    const hidden = !deleted && el.visible === false;
                                    const modified = Boolean(el.modified) && !deleted;
                                    const canMoveUp = rawIdx < selectedElements.length - 1;
                                    const canMoveDown = rawIdx > 0;

                                    return (
                                      <div
                                        key={el.id}
                                        role="listitem"
                                        className={`dst-layer-row${active ? " is-active" : ""}${deleted ? " is-deleted" : ""}${hidden ? " is-hidden" : ""}`}
                                        onClick={() => {
                                          if (deleted) {
                                            restoreSingleElement(el.id);
                                            setSelectedElementId(el.id);
                                          } else {
                                            setSelectedElementId(active ? "" : el.id);
                                          }
                                        }}
                                      >
                                        <span className={`dst-layer-type is-${el.kind}`}>
                                          {typeGlyph}
                                        </span>
                                        <span
                                          className="dst-layer-preview"
                                          title={deleted ? "点击恢复此原图元素" : previewText}
                                        >
                                          {previewText}
                                          {modified && (
                                            <span
                                              className="dst-layer-mod-dot"
                                              aria-label="已修改"
                                              title="已修改"
                                            />
                                          )}
                                        </span>
                                        <span
                                          className="dst-layer-actions"
                                          onClick={(e) => e.stopPropagation()}
                                        >
                                          {deleted ? (
                                            <Button
                                              size="small"
                                              type="link"
                                              onClick={() => {
                                                restoreSingleElement(el.id);
                                                setSelectedElementId(el.id);
                                              }}
                                            >
                                              恢复
                                            </Button>
                                          ) : (
                                            <>
                                              <button
                                                type="button"
                                                className="dst-layer-icon-btn"
                                                title="上移一层（置于更前）"
                                                aria-label="上移一层"
                                                disabled={!canMoveUp}
                                                onClick={() => moveElementLayer(el.id, 1)}
                                              >
                                                <ArrowUpOutlined />
                                              </button>
                                              <button
                                                type="button"
                                                className="dst-layer-icon-btn"
                                                title="下移一层（置于更后）"
                                                aria-label="下移一层"
                                                disabled={!canMoveDown}
                                                onClick={() => moveElementLayer(el.id, -1)}
                                              >
                                                <ArrowDownOutlined />
                                              </button>
                                              <button
                                                type="button"
                                                className="dst-layer-icon-btn"
                                                title={hidden ? "显示此图层" : "隐藏此图层"}
                                                aria-label={hidden ? "显示此图层" : "隐藏此图层"}
                                                onClick={() => {
                                                  const next = selectedElements.map((item) =>
                                                    item.id === el.id
                                                      ? {
                                                          ...item,
                                                          visible: item.visible === false,
                                                          ...(item.source === "detected"
                                                            ? { modified: true }
                                                            : {}),
                                                        }
                                                      : item,
                                                  );
                                                  updateElementsForModule(
                                                    selectedModule.id,
                                                    next,
                                                    true,
                                                  );
                                                }}
                                              >
                                                {hidden ? (
                                                  <EyeInvisibleOutlined />
                                                ) : (
                                                  <EyeOutlined />
                                                )}
                                              </button>
                                              <button
                                                type="button"
                                                className="dst-layer-icon-btn is-danger"
                                                title={el.origBox ? "擦除删除" : "移除图层"}
                                                aria-label={el.origBox ? "擦除删除" : "移除图层"}
                                                onClick={() => eraseOrRemoveElement(el)}
                                              >
                                                <DeleteOutlined />
                                              </button>
                                            </>
                                          )}
                                        </span>
                                      </div>
                                    );
                                  })}
                              </div>
                            )}

                            {activeElement && activeElement.deleted !== true ? (
                              <div className="dst-el-props">
                                {activeElement.kind !== "logo" && activeElement.kind !== "divider" && (
                                  <Input.TextArea
                                    rows={2}
                                    autoSize={{ minRows: 2, maxRows: 5 }}
                                    placeholder="修改元素文字内容（即改即刷新）"
                                    value={activeElement.text || ""}
                                    onChange={(e) =>
                                      updateActiveElement({ text: e.target.value })
                                    }
                                  />
                                )}
                                {activeElement.kind !== "logo" && activeElement.kind !== "divider" && (
                                  <>
                                    <div className="dst-el-slider-row">
                                      <span className="dst-gap-label">字号</span>
                                      <Slider
                                        min={12}
                                        max={120}
                                        value={Math.max(12, Math.min(120, Math.round(activeElement.fontSize || 32)))}
                                        style={{ flex: 1, margin: "0 4px" }}
                                        onChange={(v) =>
                                          updateActiveElement({ fontSize: Number(v || 24) })
                                        }
                                      />
                                      <InputNumber
                                        size="small"
                                        min={12}
                                        max={140}
                                        value={Math.round(activeElement.fontSize || 32)}
                                        style={{ width: 64 }}
                                        onChange={(v) =>
                                          updateActiveElement({ fontSize: Number(v || 24) })
                                        }
                                      />
                                    </div>
                                    <div className="dst-el-props-row">
                                      <Space.Compact size="small">
                                        <Button
                                          type={activeElement.align === "left" ? "primary" : "default"}
                                          icon={<AlignLeftOutlined />}
                                          onClick={() => updateActiveElement({ align: "left" })}
                                        />
                                        <Button
                                          type={activeElement.align === "center" ? "primary" : "default"}
                                          icon={<AlignCenterOutlined />}
                                          onClick={() => updateActiveElement({ align: "center" })}
                                        />
                                        <Button
                                          type={activeElement.align === "right" ? "primary" : "default"}
                                          icon={<AlignRightOutlined />}
                                          onClick={() => updateActiveElement({ align: "right" })}
                                        />
                                      </Space.Compact>
                                      <Space.Compact size="small">
                                        <Button
                                          type={(activeElement.fontFamily || "sans") === "sans" ? "primary" : "default"}
                                          onClick={() => updateActiveElement({ fontFamily: "sans" })}
                                        >
                                          黑体
                                        </Button>
                                        <Button
                                          type={activeElement.fontFamily === "serif" ? "primary" : "default"}
                                          onClick={() => updateActiveElement({ fontFamily: "serif" })}
                                        >
                                          宋体
                                        </Button>
                                      </Space.Compact>
                                      <Button
                                        size="small"
                                        type={
                                          activeElement.fontWeight === "600" || activeElement.fontWeight === "700"
                                            ? "primary"
                                            : "default"
                                        }
                                        onClick={() =>
                                          updateActiveElement({
                                            fontWeight:
                                              activeElement.fontWeight === "600" || activeElement.fontWeight === "700"
                                                ? "500"
                                                : "600",
                                          })
                                        }
                                      >
                                        加粗
                                      </Button>
                                      {activeElement.source === "detected" && activeElement.modified && (
                                        <Button
                                          size="small"
                                          icon={<UndoOutlined />}
                                          onClick={() => restoreSingleElement(activeElement.id)}
                                        >
                                          还原
                                        </Button>
                                      )}
                                    </div>
                                  </>
                                )}
                                {activeElement.kind !== "logo" && (
                                  <div className="dst-el-props-row">
                                    <span className="dst-gap-label">字色</span>
                                    <div className="dst-gap-colors">
                                      {TEXT_COLOR_SWATCHES.map((hex) => (
                                        <button
                                          key={hex}
                                          type="button"
                                          className={`dst-gap-color-dot${activeElement.color === hex ? " is-active" : ""}`}
                                          style={{ background: hex }}
                                          onClick={() => updateActiveElement({ color: hex })}
                                        />
                                      ))}
                                      <input
                                        type="color"
                                        className="dst-gap-color-picker"
                                        value={
                                          /^#[0-9a-fA-F]{6}$/.test(activeElement.color || "")
                                            ? activeElement.color
                                            : themeTokens.textPrimary
                                        }
                                        onChange={(e) =>
                                          updateActiveElement({
                                            color: e.target.value.toUpperCase(),
                                          })
                                        }
                                      />
                                    </div>
                                    {activeElement.origBox && (
                                      <>
                                        <span className="dst-gap-label" style={{ marginLeft: 4 }}>
                                          底色
                                        </span>
                                        <Tooltip title="光影无痕修补（按四周光影插值无缝还原背景）">
                                          <button
                                            type="button"
                                            className={`dst-erase-auto-btn${!activeElement.eraseBg || activeElement.eraseBg === "auto" ? " is-active" : ""}`}
                                            onClick={() => updateActiveElement({ eraseBg: "auto" })}
                                          >
                                            无痕
                                          </button>
                                        </Tooltip>
                                        <Tooltip title="无底色（透明，不擦除原图）">
                                          <button
                                            type="button"
                                            className={`dst-erase-none-btn${activeElement.eraseBg === "transparent" ? " is-active" : ""}`}
                                            onClick={() => updateActiveElement({ eraseBg: "transparent" })}
                                          >
                                            <span className="dst-erase-none-dot" aria-hidden="true" />
                                            透明
                                          </button>
                                        </Tooltip>
                                        <input
                                          type="color"
                                          aria-label="擦除补丁底色"
                                          className={`dst-gap-color-picker${!activeElement.eraseBg || activeElement.eraseBg === "auto" || activeElement.eraseBg === "transparent" ? " is-transparent" : ""}`}
                                          value={
                                            /^#[0-9a-fA-F]{6}$/.test(activeElement.eraseBg || "")
                                              ? activeElement.eraseBg
                                              : themeTokens.canvasBg
                                          }
                                          onChange={(e) =>
                                            updateActiveElement({
                                              eraseBg: e.target.value.toUpperCase(),
                                            })
                                          }
                                        />
                                      </>
                                    )}
                                  </div>
                                )}
                              </div>
                            ) : (
                              !isExtractingCurrent && (
                                <p className="dst-el-hint">
                                  {marqueeMode
                                    ? "在左侧图片上拖动框选要修改或擦除的文字区域（按 Esc 退出）。"
                                    : "鼠标移到图上可看到可改区域，单击直接调字号、字体或拖拽，双击就地改字。"}
                                </p>
                              )
                            )}
                          </div>
                        ) : selectedIsPureData ? (
                          <div className="dst-el-manager">
                            <div className="dst-theme-dots-row" aria-label="数据卡配色">
                              <span className="dst-gap-label">配色</span>
                              <div className="dst-gap-colors">
                                {THEME_OPTIONS.map((t) => (
                                  <Tooltip key={t.value} title={t.label}>
                                    <button
                                      type="button"
                                      aria-label={t.label}
                                      className={`dst-gap-color-dot${globalTheme === t.value ? " is-active" : ""}`}
                                      style={{
                                        background: `linear-gradient(135deg, ${t.bg} 55%, ${t.fg} 55%)`,
                                      }}
                                      onClick={() => {
                                        setGlobalTheme(t.value);
                                        commitModuleChange(selectedModule.id, (m) => ({
                                          ...m,
                                          overlay: { ...m.overlay, enabled: true, theme: t.value },
                                        }));
                                      }}
                                    />
                                  </Tooltip>
                                ))}
                              </div>
                            </div>

                            <Button
                              block
                              type="primary"
                              size="small"
                              icon={<ReloadOutlined />}
                              loading={busy === "generate"}
                              style={{ marginBottom: 10 }}
                              onClick={() =>
                                void runAction(
                                  "generate",
                                  { moduleId: selectedModule.id },
                                  `已 0 Token 刷新高清矢量规格表：${selectedModule.name}`,
                                )
                              }
                            >
                              0 Token 高清矢量刷新
                            </Button>

                            <Form layout="vertical" size="small">
                              <Form.Item label="结构化参数表（改完自动刷新）" style={{ marginBottom: 4 }}>
                                {Array.isArray(selectedModule.overlay?.tableColumns) &&
                                  selectedModule.overlay.tableColumns.length >= 3 &&
                                  Array.isArray(selectedModule.overlay?.tableMatrix) && (
                                    <div className="dst-size-preview-wrap" style={{ marginBottom: 8 }}>
                                      <table className="dst-size-table">
                                        <thead>
                                          <tr>
                                            {selectedModule.overlay.tableColumns.map((col: string) => (
                                              <th key={col}>{col}</th>
                                            ))}
                                          </tr>
                                        </thead>
                                        <tbody>
                                          {selectedModule.overlay.tableMatrix.map(
                                            (row: string[], ri: number) => (
                                              <tr key={ri}>
                                                {row.map((cell, ci) => (
                                                  <td key={ci}>{cell}</td>
                                                ))}
                                              </tr>
                                            ),
                                          )}
                                        </tbody>
                                      </table>
                                    </div>
                                  )}
                                {(selectedModule.overlay?.tableRows || []).map(
                                  (row: { label: string; value: string }, idx: number) => (
                                    <div key={idx} className="dst-table-row">
                                      <Input
                                        value={row.label}
                                        placeholder="参数名"
                                        onChange={(e) =>
                                          commitModuleChange(selectedModule.id, (m) => {
                                            const rows = [...(m.overlay?.tableRows || [])];
                                            rows[idx] = { ...rows[idx], label: e.target.value };
                                            return {
                                              ...m,
                                              overlay: { ...m.overlay, tableRows: rows },
                                            };
                                          })
                                        }
                                      />
                                      <Input
                                        value={row.value}
                                        placeholder="参数值"
                                        onChange={(e) =>
                                          commitModuleChange(selectedModule.id, (m) => {
                                            const rows = [...(m.overlay?.tableRows || [])];
                                            rows[idx] = { ...rows[idx], value: e.target.value };
                                            return {
                                              ...m,
                                              overlay: { ...m.overlay, tableRows: rows },
                                            };
                                          })
                                        }
                                      />
                                      <Button
                                        type="text"
                                        size="small"
                                        icon={<DeleteOutlined />}
                                        onClick={() =>
                                          commitModuleChange(selectedModule.id, (m) => ({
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
                                    commitModuleChange(selectedModule.id, (m) => ({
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
                            </Form>
                          </div>
                        ) : selectedModule.type === "parse_sheet" && selectedRawAsset ? (
                          <div className="dst-el-empty-tip is-guide">
                            <span>
                              产品多视角解析锚点图已就绪，供全套分镜锁死服装结构与细节。
                            </span>
                            <Button
                              size="small"
                              type="primary"
                              icon={<ZoomInOutlined />}
                              style={{ marginTop: 8 }}
                              onClick={() => setLightboxModuleId(selectedModule.id)}
                            >
                              放大查看高清原图
                            </Button>
                          </div>
                        ) : (
                          <div className="dst-el-empty-tip is-guide">
                            <span>
                              当前分镜暂无成图，生成或点击顶部「换图」上传后即可直接在图上点选修改文字与元素。
                            </span>
                          </div>
                        )}
                      </div>
                    ),
                  },
                  {
                    key: "prompt",
                    label: "生图与提示词",
                    children: (
                      <div className="dst-inspector-body">
                        {selectedRawAsset && (
                          <Space wrap style={{ marginBottom: 10 }}>
                            {selectedModule.type !== "parse_sheet" && !selectedIsPureData && (
                              <>
                                <Tooltip title="将此屏模特人脸锁定为全套唯一基准（自动提取高清头肩特写并置顶到 Image 1）">
                                  <Button
                                    size="small"
                                    type={isCurrentFaceAnchor ? "primary" : "default"}
                                    icon={<LockOutlined />}
                                    loading={busy === "lock-face"}
                                    onClick={() =>
                                      void lockFaceAnchor(
                                        isCurrentFaceAnchor ? null : selectedRawAsset,
                                      )
                                    }
                                  >
                                    {isCurrentFaceAnchor ? "已锁人脸基准" : "锁定此人脸"}
                                  </Button>
                                </Tooltip>
                                {!isCurrentFaceAnchor && lockedFaceAssetId && (
                                  <Tooltip
                                    title={
                                      canLocalFaceLock
                                        ? "0 Token 开源 ONNX 物理级锁脸（优先本机 DirectML GPU 1～3 秒），绝不重绘衣服与场景，修复前版本保留在抽卡历史中"
                                        : "0 Token 开源 ONNX 物理级锁脸（云端 CPU 兜底，安装桌面端 v1.21.2+ 可启用本机 GPU 加速），绝不重绘衣服与场景"
                                    }
                                  >
                                    <Button
                                      size="small"
                                      icon={<LockOutlined />}
                                      loading={busy === "face-lock-repair"}
                                      onClick={() =>
                                        void repairModuleFacePhysical(selectedModule.id)
                                      }
                                    >
                                      0 Token 物理锁脸
                                    </Button>
                                  </Tooltip>
                                )}
                                <Button
                                  size="small"
                                  type={isCurrentStyleAnchor ? "primary" : "default"}
                                  icon={<SunOutlined />}
                                  onClick={() => {
                                    const nextAnchor = isCurrentStyleAnchor
                                      ? undefined
                                      : selectedRawAsset;
                                    window.dispatchEvent(
                                      new CustomEvent("xuti-detail-style-anchor", {
                                        detail: { assetId: nextAnchor },
                                      }),
                                    );
                                  }}
                                >
                                  {isCurrentStyleAnchor ? "已设光影基准" : "设为光影基准"}
                                </Button>
                              </>
                            )}
                            {faceAnchorId &&
                              otherModelModuleCount > 0 &&
                              selectedModule.type !== "parse_sheet" &&
                              !selectedIsPureData && (
                                <Popconfirm
                                  title={`按已锁定人脸重绘其余 ${otherModelModuleCount} 张出镜分镜？`}
                                  description="将提交云端生图队列并按供应商回执计量，不影响纯规格表与当前基准屏。"
                                  okText="确认重绘"
                                  cancelText="取消"
                                  onConfirm={() =>
                                    void regenerateOtherModelModules(selectedModule.id)
                                  }
                                >
                                  <Button
                                    size="small"
                                    icon={<ReloadOutlined />}
                                    disabled={!imageModelConfigured}
                                    loading={busy === "generate"}
                                  >
                                    重绘其他屏 ({otherModelModuleCount})
                                  </Button>
                                </Popconfirm>
                              )}
                            <Button
                              size="small"
                              icon={<ExpandOutlined />}
                              href={assetUrl(selectedRawAsset)}
                              target="_blank"
                              rel="noreferrer"
                            >
                              看原图
                            </Button>
                          </Space>
                        )}

                        {moduleHistory.length > 1 && (
                          <div className="dst-history-strip" style={{ marginBottom: 10 }}>
                            <span className="dst-history-label">抽卡版本：</span>
                            <div className="dst-history-items">
                              {moduleHistory.map((h) => {
                                const active = selectedRawAsset === h.outputAssetId;
                                return (
                                  <button
                                    key={h.id}
                                    type="button"
                                    className={`dst-history-thumb${active ? " is-active" : ""}`}
                                    onClick={() => {
                                      patchModule(selectedModule.id, (m) => ({
                                        ...m,
                                        selectedAssetId: h.outputAssetId,
                                      }));
                                      onSuccess(`已切换为 v${h.version}`);
                                    }}
                                  >
                                    <img
                                      src={assetPreviewUrl(h.outputAssetId)}
                                      alt={`v${h.version}`}
                                      decoding="async"
                                    />
                                    <span>
                                      v{h.version}
                                      {active ? " ✓" : ""}
                                    </span>
                                  </button>
                                );
                              })}
                            </div>
                          </div>
                        )}

                        {!selectedIsPureData && (() => {
                          const candidatePool: Array<{ id: string; tag: string }> =
                            isModelRetouch
                              ? (draft.assets?.person?.length
                                  ? draft.assets.person
                                  : draft.assets?.product || []
                                ).map((id: string, idx: number) => ({
                                  id,
                                  tag:
                                    lockedFaceAssetId && id === lockedFaceAssetId
                                      ? "🔒人脸"
                                      : `图C-${idx + 1}`,
                                }))
                              : FLATLAY_SLOT_CONFIG.flatMap((slot) =>
                                  (draft.flatlayAssets?.[slot.key] || []).map(
                                    (id: string) => ({
                                      id,
                                      tag: `图D·${slot.shortLabel}`,
                                    }),
                                  ),
                                );
                          const bindingKey = isModelRetouch
                            ? draft.assets?.person?.length
                              ? "person_asset_ids"
                              : "product_asset_ids"
                            : "product_asset_ids";
                          const currentBound: string[] =
                            selectedModule.asset_bindings?.[bindingKey] || [];
                          if (!candidatePool.length && !parseSheetDoneId && !lockedFaceAssetId) {
                            return null;
                          }
                          return (
                            <div className="dst-bind-strip" style={{ marginBottom: 10 }}>
                              <div className="dst-bind-strip-head">
                                <strong>本屏参考图（锚点自动置顶）</strong>
                                <span>已选 {currentBound.length}</span>
                              </div>
                              <div className="dst-bind-thumbs">
                                {lockedFaceAssetId &&
                                  selectedModule.type !== "parse_sheet" && (
                                    <div className="dst-bind-thumb is-selected is-locked-anchor">
                                      <img
                                        src={assetPreviewUrl(lockedFaceAssetId)}
                                        alt="人脸锁死锚点"
                                        decoding="async"
                                      />
                                      <span className="dst-bind-thumb-tag">
                                        {hasFaceCropAnchor ? "🔒锁脸特写" : "🔒锁脸"}
                                      </span>
                                    </div>
                                  )}
                                {parseSheetDoneId &&
                                  selectedModule.type !== "parse_sheet" && (
                                    <div className="dst-bind-thumb is-selected is-locked-anchor">
                                      <img
                                        src={assetPreviewUrl(parseSheetDoneId)}
                                        alt="产品解析图"
                                        decoding="async"
                                      />
                                      <span className="dst-bind-thumb-tag">解析锚点</span>
                                    </div>
                                  )}
                                {styleAnchorId &&
                                  selectedModule.type !== "parse_sheet" &&
                                  selectedRawAsset !== styleAnchorId &&
                                  styleAnchorId !== parseSheetDoneId && (
                                    <div className="dst-bind-thumb is-selected is-locked-anchor">
                                      <img
                                        src={assetPreviewUrl(styleAnchorId)}
                                        alt="光影基准"
                                        decoding="async"
                                      />
                                      <span className="dst-bind-thumb-tag">光影基准</span>
                                    </div>
                                  )}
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
                                      <img
                                        src={assetPreviewUrl(item.id)}
                                        alt={item.tag}
                                        decoding="async"
                                      />
                                      <span className="dst-bind-thumb-tag">{item.tag}</span>
                                    </button>
                                  );
                                })}
                              </div>
                            </div>
                          );
                        })()}

                        <div className="dst-shot-mini-bar">
                          <Select
                            size="small"
                            style={{ width: 92 }}
                            value={selectedModule.shot?.shot_size || "full"}
                            onChange={(v) =>
                              patchModule(selectedModule.id, (m) => ({
                                ...m,
                                shot: { ...m.shot, shot_size: v },
                              }))
                            }
                            options={[
                              { value: "full", label: "全景" },
                              { value: "medium", label: "中景" },
                              { value: "closeup", label: "特写" },
                              { value: "none", label: "平视" },
                            ]}
                          />
                          <Select
                            size="small"
                            style={{ width: 102 }}
                            value={selectedModule.shot?.angle || "front"}
                            onChange={(v) =>
                              patchModule(selectedModule.id, (m) => ({
                                ...m,
                                shot: { ...m.shot, angle: v },
                              }))
                            }
                            options={[
                              { value: "front", label: "正面" },
                              { value: "three_quarter", label: "微侧 3/4" },
                              { value: "side", label: "侧面" },
                              { value: "back", label: "背面" },
                              { value: "multi", label: "多视角" },
                              { value: "custom", label: "氛围角" },
                            ]}
                          />
                          <Button
                            size="small"
                            icon={<CopyOutlined />}
                            disabled={!selectedUnit}
                            onClick={() =>
                              selectedUnit &&
                              void copyText(
                                selectedUnit.copyable_prompt ||
                                  `${selectedUnit.positive_prompt}\n\n【负面提示词】${selectedUnit.negative_prompt}`,
                                `「${selectedModule.name}」提示词`,
                              )
                            }
                          >
                            复制
                          </Button>
                        </div>

                        <div className="dst-quick-tweaks">
                          {QUICK_TWEAK_CHIPS.map((chip) => (
                            <button
                              key={chip.label}
                              type="button"
                              className="dst-tweak-chip"
                              onClick={() =>
                                patchModule(selectedModule.id, (m) => {
                                  const prev = String(m.prompt_overrides?.positive || "").trim();
                                  if (prev.includes(chip.text)) return m;
                                  return {
                                    ...m,
                                    prompt_overrides: {
                                      ...m.prompt_overrides,
                                      positive: prev ? `${prev}；${chip.text}` : chip.text,
                                    },
                                  };
                                })
                              }
                            >
                              + {chip.label}
                            </button>
                          ))}
                        </div>

                        <Input.TextArea
                          rows={2}
                          placeholder="补充本屏个性化指令"
                          value={selectedModule.prompt_overrides?.positive || ""}
                          onChange={(e) =>
                            patchModule(selectedModule.id, (m) => ({
                              ...m,
                              prompt_overrides: {
                                ...m.prompt_overrides,
                                positive: e.target.value,
                              },
                            }))
                          }
                          style={{ marginBottom: 8 }}
                        />

                        {selectedUnit ? (
                          <pre className="dst-prompt-pre" style={{ maxHeight: 280 }}>
                            {selectedUnit.copyable_prompt ||
                              `${selectedUnit.positive_prompt}\n\n【负面提示词】${selectedUnit.negative_prompt}`}
                          </pre>
                        ) : (
                          <div className="dst-anchor-empty">
                            <span>
                              {selectedJob?.error
                                ? `未完成：${selectedJob.error}`
                                : selectedJob
                                  ? `状态：${stateText[selectedJob.status] || selectedJob.status}`
                                  : "点击生成当前屏完整 7 段式提示词。"}
                            </span>
                            <Button
                              size="small"
                              loading={busy === "editorial-pack"}
                              onClick={() => void loadEditorialPack()}
                            >
                              加载提示词
                            </Button>
                          </div>
                        )}
                      </div>
                    ),
                  },
                ]}
              />
            )}
          </aside>
        </div>
      )}

      {/* 高定策划锚点与全套 Markdown 提示词工作包弹窗 */}
      <Modal
        open={anchorModalOpen}
        width={760}
        title="高定策划锚点总览 & 分阶段独立提示词包"
        onCancel={() => setAnchorModalOpen(false)}
        footer={
          <Space>
            <Button
              icon={<CopyOutlined />}
              loading={packBusy}
              onClick={() => void handleCopyFullPack()}
            >
              复制全套提示词
            </Button>
            <Button
              type="primary"
              icon={<DownloadOutlined />}
              loading={packBusy}
              onClick={() => void handleDownloadPack()}
            >
              下载 .md 工作包
            </Button>
          </Space>
        }
      >
        {!editorialPack ? (
          <div className="dst-anchor-empty">
            <span>点击生成完整的《策划总览 + 分阶段独立提示词》工作包（0 费用）。</span>
            <Button
              size="small"
              type="primary"
              loading={busy === "editorial-pack"}
              onClick={() => void loadEditorialPack()}
            >
              立即生成策划锚点
            </Button>
          </div>
        ) : (
          <div className="dst-anchor-grid">
            <div>
              <h4>全局参考图锚点与防穿模</h4>
              <ul className="dst-anchor-list">
                {(editorialPack.anchors?.roleLegend || []).map((line, i) => (
                  <li key={i}>{line}</li>
                ))}
                {editorialPack.anchors?.stylingAnchor && (
                  <li>
                    <strong>穿搭防穿模：</strong>
                    {editorialPack.anchors.stylingAnchor}
                  </li>
                )}
                {editorialPack.hemlineDrop && (
                  <li>
                    <strong>衣长落点：</strong>
                    {editorialPack.hemlineDrop.description}
                  </li>
                )}
              </ul>
            </div>
            <div>
              <h4>尺码推算 & 溯源触发</h4>
              {editorialPack.sizeChart && (
                <div className="dst-size-preview-wrap" style={{ marginBottom: 8 }}>
                  <table className="dst-size-table">
                    <thead>
                      <tr>
                        {editorialPack.sizeChart.columns.map((c) => (
                          <th key={c}>{c}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {editorialPack.sizeChart.rows.map((r) => (
                        <tr key={r[0]}>
                          {r.map((cell, idx) => (
                            <td key={idx}>{cell}</td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              {editorialPack.triggers.length > 0 ? (
                <div className="dst-trigger-strip">
                  {editorialPack.triggers.map((t, i) => (
                    <Tag key={`${t.term}-${i}`} color="gold">
                      {t.group ? `${t.group}类·` : ""}
                      {t.term}
                    </Tag>
                  ))}
                </div>
              ) : (
                <p className="dst-muted">未命中特殊材质/非遗关键词。</p>
              )}
            </div>
          </div>
        )}
      </Modal>
      <ImageLightboxModal
        items={lightboxItems}
        activeModuleId={lightboxModuleId}
        onChangeModuleId={setLightboxModuleId}
        onClose={() => setLightboxModuleId(null)}
        onError={onError}
        onSuccess={onSuccess}
      />
    </>
  );
}
