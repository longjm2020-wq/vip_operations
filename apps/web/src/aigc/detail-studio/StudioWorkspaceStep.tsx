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
  Empty,
  Form,
  Input,
  InputNumber,
  Modal,
  Progress,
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
  CheckCircleFilled,
  CopyOutlined,
  DeleteOutlined,
  DownloadOutlined,
  ExpandOutlined,
  EyeInvisibleOutlined,
  EyeOutlined,
  HolderOutlined,
  LockOutlined,
  PictureOutlined,
  PlusOutlined,
  ReloadOutlined,
  SunOutlined,
  ThunderboltOutlined,
  UndoOutlined,
  UploadOutlined,
} from "@ant-design/icons";
import { assetPreviewUrl, assetUrl, stateText, type Item } from "../api";
import { useClipboardPasteUpload } from "../clipboard-upload";
import {
  DETAIL_OVERLAY_THEME_TOKENS,
  OVERLAY_ROLE_LABELS,
  buildDefaultOverlayElements,
  resolveModuleOverlayElements,
  type DetailOverlayElement,
  type DetailOverlayElementRole,
} from "../../../../../packages/aigc-engine/vendor/shared/detail-overlay-layout.mjs";
import { InteractiveOverlayCanvas } from "./InteractiveOverlayCanvas";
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
  localFolderConnected: boolean;
  localComposedPreviews: Record<string, string>;
  replaceModuleImage: (moduleId: string, file: File) => Promise<void>;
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
    reorderModules,
    previewMode,
    setPreviewMode,
    globalTheme,
    setGlobalTheme,
    isModelRetouch,
    autoRetouch,
    setAutoRetouch,
    imageModelConfigured,
    stats,
    busy,
    compiled,
    setCompiled,
    editorialPack,
    loadEditorialPack,
    qaResult,
    qaOnlyIssues,
    localFolderConnected,
    localComposedPreviews,
    replaceModuleImage,
    runAction,
    onSuccess,
    onError,
  } = props;

  const [viewScope, setViewScope] = useState<"detail" | "main" | "parse">("detail");
  const [inspectorTab, setInspectorTab] = useState<"layout" | "prompt">("layout");
  const [selectedElementId, setSelectedElementId] = useState("");
  const [anchorModalOpen, setAnchorModalOpen] = useState(false);
  const [packBusy, setPackBusy] = useState(false);
  const [draggingId, setDraggingId] = useState("");
  const [dragOverId, setDragOverId] = useState("");
  const [replaceHover, setReplaceHover] = useState(false);
  const [replaceFocus, setReplaceFocus] = useState(false);

  const sliceRefs = useRef<Map<string, HTMLElement>>(new Map());
  const pendingScrollIdRef = useRef<string>("");

  const editorial = draft.editorialConfig || {};
  const screenGapPx = Math.max(0, Math.min(120, Math.round(Number(editorial.screenGapPx ?? 0))));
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
  const lockedFaceAssetId: string | undefined =
    linkedChar?.faceAssetId || (linkedChar?.id ? draft.assets?.person?.[0] : undefined);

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
  const selectedElements: DetailOverlayElement[] = useMemo(
    () =>
      selectedModule && !selectedIsPureData && selectedModule.type !== "parse_sheet"
        ? resolveModuleOverlayElements(selectedModule, draft, selectedModule.overlay?.theme || globalTheme)
        : [],
    [selectedModule, selectedIsPureData, draft, globalTheme],
  );
  const activeElement = useMemo(
    () => selectedElements.find((el) => el.id === selectedElementId),
    [selectedElements, selectedElementId],
  );

  const updateElementsForModule = (modId: string, nextElements: DetailOverlayElement[]) => {
    patchModule(modId, (m) => ({
      ...m,
      overlay: { ...m.overlay, enabled: true, elements: nextElements },
    }));
  };

  const updateActiveElement = (patchEl: Partial<DetailOverlayElement>) => {
    if (!selectedModule || !activeElement) return;
    const next = selectedElements.map((el) =>
      el.id === activeElement.id ? { ...el, ...patchEl } : el,
    );
    updateElementsForModule(selectedModule.id, next);
  };

  // 画布元素与右侧表单文案双向实时同步
  const syncRoleTextToForm = (modId: string, role: string | undefined, value: string) => {
    if (!role) return;
    patchModule(modId, (m) => {
      if (role === "headline") return { ...m, content: { ...m.content, headline: value } };
      if (role === "subheadline") return { ...m, content: { ...m.content, subheadline: value } };
      if (role === "body") return { ...m, content: { ...m.content, body: value } };
      if (role === "badge") return { ...m, overlay: { ...m.overlay, badgeText: value } };
      if (role === "price") return { ...m, overlay: { ...m.overlay, priceText: value } };
      return m;
    });
  };

  const syncFormFieldToElements = (
    role: DetailOverlayElementRole,
    value: string,
    formUpdater: (m: Item) => Item,
  ) => {
    if (!selectedModule) return;
    patchModule(selectedModule.id, (m) => {
      const updated = formUpdater(m);
      if (!Array.isArray(m.overlay?.elements)) return updated;
      const list = [...m.overlay.elements] as DetailOverlayElement[];
      const idx = list.findIndex((el) => el.role === role);
      if (idx >= 0) {
        list[idx] = { ...list[idx], text: value, visible: value.trim().length > 0 };
      } else if (value.trim()) {
        const fallback = buildDefaultOverlayElements(updated, draft, updated.overlay?.theme || globalTheme);
        const generated = fallback.find((el) => el.role === role);
        if (generated) list.push(generated);
      }
      return { ...updated, overlay: { ...updated.overlay, elements: list } };
    });
  };

  const addCustomTextElement = () => {
    if (!selectedModule) return;
    const id = `txt-${Date.now().toString(36).slice(-5)}`;
    const newEl: DetailOverlayElement = {
      id,
      kind: "text",
      role: "custom",
      text: "双击修改文字",
      x: 12,
      y: 44,
      width: 60,
      fontSize: 32,
      fontWeight: "500",
      color: themeTokens.textPrimary,
      align: "left",
      letterSpacing: 1,
      visible: true,
    };
    updateElementsForModule(selectedModule.id, [...selectedElements, newEl]);
    setSelectedElementId(id);
  };

  const addBrandLogoElement = () => {
    if (!selectedModule) return;
    const brandAssetId = draft.assets?.brand?.[0];
    if (!brandAssetId) {
      onError("请先在第 1 步「图A · 品牌 LOGO」上传 LOGO 原图");
      return;
    }
    const id = `logo-${Date.now().toString(36).slice(-5)}`;
    const newEl: DetailOverlayElement = {
      id,
      kind: "logo",
      role: "logo",
      assetId: brandAssetId,
      x: 6,
      y: 4,
      width: 18,
      align: "left",
      visible: true,
    };
    updateElementsForModule(selectedModule.id, [...selectedElements, newEl]);
    setSelectedElementId(id);
  };

  const resetOverlayLayout = () => {
    if (!selectedModule) return;
    const defaults = buildDefaultOverlayElements(
      { ...selectedModule, overlay: { ...selectedModule.overlay, elements: undefined } },
      draft,
      selectedModule.overlay?.theme || globalTheme,
    );
    updateElementsForModule(selectedModule.id, defaults);
    setSelectedElementId("");
    onSuccess("已恢复当前屏默认元素位置");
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
    URL.revokeObjectURL(url);
    onSuccess("已下载《高定策划与独立提示词.md》工作包");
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
      {/* 顶部单行紧凑工具栏：进度 + 核心生图 + 策划锚点弹窗 */}
      <div className="dst-studio-toolbar">
        <div className="dst-studio-toolbar-left">
          <strong className="dst-studio-stat">
            {stats.done} / {stats.total} 就绪
          </strong>
          <Progress
            percent={stats.pct}
            size="small"
            showInfo={false}
            style={{ width: 92, margin: 0 }}
          />
          {linkedChar?.id && (
            <Tag color="blue" icon={<LockOutlined />} style={{ margin: 0 }}>
              已锁角色人脸：{linkedChar.name}
            </Tag>
          )}
          {parseSheetDoneId && (
            <Tag color="success" icon={<CheckCircleFilled />} style={{ margin: 0 }}>
              解析图已锁死
            </Tag>
          )}
          {styleAnchorId && (
            <Tag color="gold" icon={<SunOutlined />} style={{ margin: 0 }}>
              光影基准已锁
            </Tag>
          )}
          {stats.running > 0 && <Tag color="processing" style={{ margin: 0 }}>生成中 {stats.running}</Tag>}
          {stats.failed > 0 && <Tag color="error" style={{ margin: 0 }}>失败 {stats.failed}</Tag>}
        </div>

        <Space size={6} wrap>
          <Button
            size="small"
            loading={busy === "compile"}
            onClick={() => void runAction("compile")}
          >
            资料检查
          </Button>
          <Button
            size="small"
            icon={<CopyOutlined />}
            onClick={() => setAnchorModalOpen(true)}
          >
            锚点与提示词包
          </Button>
          {editorialPack && editorialPack.summary.stageCount > 1 && (
            <Select<number>
              size="small"
              placeholder="按阶段提交"
              style={{ width: 112 }}
              value={undefined}
              options={editorialPack.stages.map((s) => ({
                value: s.stage,
                label: `阶段 ${s.stage} (${s.count}张)`,
              }))}
              onChange={(stage) => {
                if (stage) {
                  void runAction("generate", { stage }, `已提交阶段 ${stage} 生成队列`);
                }
              }}
            />
          )}
          {parseSheetModule && !parseSheetDoneId && (
            <Button
              size="small"
              type="primary"
              icon={<ThunderboltOutlined />}
              disabled={!imageModelConfigured || Boolean(draft.autoPilotPending)}
              loading={busy === "generate"}
              onClick={() =>
                void runAction(
                  "generate",
                  { autoPilot: true },
                  "已启动全托管流水线：先生成解析图，完成后自动续接其余全部屏",
                )
              }
            >
              一键全托管生图
            </Button>
          )}
          <Button
            size="small"
            type={parseSheetDoneId || !parseSheetModule ? "primary" : "default"}
            disabled={!imageModelConfigured}
            loading={busy === "generate"}
            onClick={() =>
              void runAction("generate", {}, "已并发提交全套分镜生图队列")
            }
          >
            {parseSheetDoneId ? "批量生成其余" : "批量生图"}
          </Button>
        </Space>
      </div>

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
                            src={assetPreviewUrl(thumbId)}
                            alt=""
                            loading="lazy"
                            decoding="async"
                          />
                        )}
                        <span className="dst-module-name" title={mod.name}>
                          {mod.name}
                        </span>
                        <Tooltip title={isPureData ? "矢量数据卡免费渲染" : "重绘此屏"}>
                          <Button
                            type="text"
                            size="small"
                            icon={<ReloadOutlined />}
                            disabled={!imageModelConfigured || isPureData}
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
                <div className="dst-gap-bar" aria-label="屏间间距设置">
                  <span className="dst-gap-label">屏间间距</span>
                  <Slider
                    min={0}
                    max={80}
                    step={2}
                    value={Math.min(80, screenGapPx)}
                    onChange={(v) => patchScreenGap(v)}
                    style={{ width: 84, margin: "0 4px" }}
                  />
                  <InputNumber
                    size="small"
                    min={0}
                    max={120}
                    value={screenGapPx}
                    suffix="px"
                    style={{ width: 72 }}
                    onChange={(v) => patchScreenGap(Number(v ?? 0))}
                  />
                  <div className="dst-gap-presets">
                    {[0, 12, 24, 40].map((val) => (
                      <button
                        key={val}
                        type="button"
                        className={`dst-gap-chip${screenGapPx === val ? " is-active" : ""}`}
                        onClick={() => patchScreenGap(val)}
                      >
                        {val === 0 ? "无缝" : val}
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
                    !isPureData &&
                    !isParse &&
                    Boolean(rawId || mod.composedAssetId);
                  const baseUrlForCanvas = localPreviewUrl
                    ? localPreviewUrl
                    : rawId
                      ? assetPreviewUrl(rawId)
                      : mod.composedAssetId
                        ? assetPreviewUrl(mod.composedAssetId)
                        : "";
                  const modTheme = mod.overlay?.theme || globalTheme;

                  return (
                    <div
                      key={mod.id}
                      ref={(node) => {
                        if (node) sliceRefs.current.set(mod.id, node);
                        else sliceRefs.current.delete(mod.id);
                      }}
                      className={`dst-long-slice${isSel ? " is-selected" : ""}`}
                      onClick={() => {
                        setSelectedModuleId(mod.id);
                        setSelectedElementId("");
                      }}
                    >
                      <div className="dst-long-slice-tag">
                        <span>{mod.name}</span>
                      </div>

                      {canInteractive && baseUrlForCanvas ? (
                        <InteractiveOverlayCanvas
                          module={mod}
                          project={draft}
                          baseImageUrl={baseUrlForCanvas}
                          theme={modTheme}
                          editable={!isPureData && !isParse}
                          isSelectedModule={isSel}
                          selectedElementId={selectedElementId}
                          onSelectModule={() => setSelectedModuleId(mod.id)}
                          onSelectElement={(elId) => setSelectedElementId(elId)}
                          onChangeElements={(next) =>
                            updateElementsForModule(mod.id, next)
                          }
                          onSyncRoleText={(role, val) =>
                            syncRoleTextToForm(mod.id, role, val)
                          }
                        />
                      ) : localPreviewUrl ? (
                        <img src={localPreviewUrl} alt={mod.name} decoding="async" />
                      ) : displayId ? (
                        <img
                          src={assetPreviewUrl(displayId)}
                          alt={mod.name}
                          loading="lazy"
                          decoding="async"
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
                  <Tooltip title={selectedIsPureData ? "数据卡免费渲染" : "重绘此屏"}>
                    <Button
                      size="small"
                      icon={<ReloadOutlined />}
                      disabled={!imageModelConfigured || selectedIsPureData}
                      onClick={() =>
                        void runAction(
                          "generate",
                          { moduleId: selectedModule.id },
                          `已提交重绘 ${selectedModule.name}`,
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
                  {selectedPreviewAsset && (
                    <Tooltip title="下载单屏">
                      <Button
                        size="small"
                        icon={<DownloadOutlined />}
                        href={assetUrl(selectedPreviewAsset, true)}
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

                        <div className="dst-theme-grid dst-theme-grid-compact">
                          {THEME_OPTIONS.map((t) => (
                            <button
                              key={t.value}
                              type="button"
                              className={`dst-theme-swatch${globalTheme === t.value ? " is-selected" : ""}`}
                              onClick={() => {
                                setGlobalTheme(t.value);
                                patchModule(selectedModule.id, (m) => ({
                                  ...m,
                                  overlay: { ...m.overlay, enabled: true, theme: t.value },
                                }));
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

                        {!selectedIsPureData && selectedModule.type !== "parse_sheet" && (
                          <div className="dst-el-manager">
                            <div className="dst-el-manager-head">
                              <span>画布元素（双击改字 · 拖拽移位）</span>
                              <Space size={2}>
                                <Tooltip title="添加自由文字">
                                  <Button
                                    size="small"
                                    type="text"
                                    icon={<PlusOutlined />}
                                    onClick={addCustomTextElement}
                                  >
                                    文字
                                  </Button>
                                </Tooltip>
                                <Tooltip title="添加品牌 LOGO">
                                  <Button
                                    size="small"
                                    type="text"
                                    icon={<PictureOutlined />}
                                    onClick={addBrandLogoElement}
                                  >
                                    LOGO
                                  </Button>
                                </Tooltip>
                                <Tooltip title="恢复默认位置">
                                  <Button
                                    size="small"
                                    type="text"
                                    icon={<UndoOutlined />}
                                    onClick={resetOverlayLayout}
                                  />
                                </Tooltip>
                              </Space>
                            </div>
                            <div className="dst-el-chips">
                              {selectedElements.map((el) => {
                                const label =
                                  (el.role && OVERLAY_ROLE_LABELS[el.role]) || "元素";
                                const active = el.id === selectedElementId;
                                const hidden = el.visible === false;
                                return (
                                  <button
                                    key={el.id}
                                    type="button"
                                    className={`dst-el-chip${active ? " is-active" : ""}${hidden ? " is-hidden" : ""}`}
                                    onClick={() => setSelectedElementId(active ? "" : el.id)}
                                  >
                                    {label}
                                  </button>
                                );
                              })}
                            </div>

                            {activeElement && (
                              <div className="dst-el-props">
                                {activeElement.kind !== "logo" && (
                                  <Input.TextArea
                                    rows={2}
                                    placeholder="元素文案"
                                    value={activeElement.text || ""}
                                    onChange={(e) => {
                                      const val = e.target.value;
                                      updateActiveElement({ text: val });
                                      syncRoleTextToForm(
                                        selectedModule.id,
                                        activeElement.role,
                                        val,
                                      );
                                    }}
                                  />
                                )}
                                <div className="dst-el-props-row">
                                  {activeElement.kind !== "logo" && (
                                    <InputNumber
                                      size="small"
                                      min={12}
                                      max={140}
                                      value={Math.round(activeElement.fontSize || 32)}
                                      prefix="字"
                                      style={{ width: 82 }}
                                      onChange={(v) =>
                                        updateActiveElement({ fontSize: Number(v || 24) })
                                      }
                                    />
                                  )}
                                  <InputNumber
                                    size="small"
                                    min={0}
                                    max={96}
                                    value={Math.round(activeElement.x)}
                                    prefix="X"
                                    style={{ width: 70 }}
                                    onChange={(v) =>
                                      updateActiveElement({ x: Number(v ?? 0) })
                                    }
                                  />
                                  <InputNumber
                                    size="small"
                                    min={0}
                                    max={96}
                                    value={Math.round(activeElement.y)}
                                    prefix="Y"
                                    style={{ width: 70 }}
                                    onChange={(v) =>
                                      updateActiveElement({ y: Number(v ?? 0) })
                                    }
                                  />
                                  <InputNumber
                                    size="small"
                                    min={8}
                                    max={96}
                                    value={Math.round(activeElement.width ?? 40)}
                                    prefix="宽"
                                    style={{ width: 74 }}
                                    onChange={(v) =>
                                      updateActiveElement({ width: Number(v ?? 40) })
                                    }
                                  />
                                </div>
                                {activeElement.kind !== "logo" && (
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
                                  </div>
                                )}
                                <Space size={6}>
                                  <Button
                                    size="small"
                                    icon={
                                      activeElement.visible === false ? (
                                        <EyeOutlined />
                                      ) : (
                                        <EyeInvisibleOutlined />
                                      )
                                    }
                                    onClick={() =>
                                      updateActiveElement({
                                        visible: activeElement.visible === false,
                                      })
                                    }
                                  >
                                    {activeElement.visible === false ? "显示" : "隐藏"}
                                  </Button>
                                  <Button
                                    size="small"
                                    danger
                                    icon={<DeleteOutlined />}
                                    onClick={() => {
                                      updateElementsForModule(
                                        selectedModule.id,
                                        selectedElements.filter(
                                          (el) => el.id !== activeElement.id,
                                        ),
                                      );
                                      setSelectedElementId("");
                                    }}
                                  >
                                    移除
                                  </Button>
                                </Space>
                              </div>
                            )}
                          </div>
                        )}

                        <Form layout="vertical" size="small">
                          <Form.Item label="标题" style={{ marginBottom: 8 }}>
                            <Input
                              value={selectedModule.content?.headline || ""}
                              onChange={(e) =>
                                syncFormFieldToElements("headline", e.target.value, (m) => ({
                                  ...m,
                                  content: { ...m.content, headline: e.target.value },
                                }))
                              }
                            />
                          </Form.Item>
                          <Form.Item label="副标题" style={{ marginBottom: 8 }}>
                            <Input
                              value={selectedModule.content?.subheadline || ""}
                              onChange={(e) =>
                                syncFormFieldToElements("subheadline", e.target.value, (m) => ({
                                  ...m,
                                  content: { ...m.content, subheadline: e.target.value },
                                }))
                              }
                            />
                          </Form.Item>
                          <div className="dst-form-row">
                            <Form.Item label="角标短语" style={{ marginBottom: 8 }}>
                              <Input
                                value={selectedModule.overlay?.badgeText || ""}
                                placeholder="非遗香云纱"
                                onChange={(e) =>
                                  syncFormFieldToElements("badge", e.target.value, (m) => ({
                                    ...m,
                                    overlay: { ...m.overlay, badgeText: e.target.value },
                                  }))
                                }
                              />
                            </Form.Item>
                            <Form.Item label="价格文字" style={{ marginBottom: 8 }}>
                              <Input
                                value={selectedModule.overlay?.priceText || ""}
                                placeholder="¥1,280"
                                onChange={(e) =>
                                  syncFormFieldToElements("price", e.target.value, (m) => ({
                                    ...m,
                                    overlay: { ...m.overlay, priceText: e.target.value },
                                  }))
                                }
                              />
                            </Form.Item>
                          </div>
                          <Form.Item label="正文补充" style={{ marginBottom: 8 }}>
                            <Input.TextArea
                              rows={2}
                              value={selectedModule.content?.body || ""}
                              onChange={(e) =>
                                syncFormFieldToElements("body", e.target.value, (m) => ({
                                  ...m,
                                  content: { ...m.content, body: e.target.value },
                                }))
                              }
                            />
                          </Form.Item>

                          {selectedIsPureData && (
                            <Form.Item label="结构化参数表（零错字矢量渲染）" style={{ marginBottom: 8 }}>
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
                                        patchModule(selectedModule.id, (m) => {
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
                                        patchModule(selectedModule.id, (m) => {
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
                        </Form>

                        <Space wrap style={{ marginTop: 6 }}>
                          <Button
                            size="small"
                            type="primary"
                            loading={busy === "compose"}
                            disabled={selectedModule.type === "parse_sheet"}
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
                            刷新此屏（免费）
                          </Button>
                          <Button
                            size="small"
                            onClick={() =>
                              void runAction(
                                "versions",
                                { reason: "排版快照" },
                                "已保存版本快照",
                              )
                            }
                          >
                            存为版本
                          </Button>
                        </Space>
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
                                      <span className="dst-bind-thumb-tag">🔒锁脸</span>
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
    </>
  );
}
