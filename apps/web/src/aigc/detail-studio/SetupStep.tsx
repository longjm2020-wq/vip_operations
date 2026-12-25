/**
 * 电商详情页高定工作室 · 第 1 步：极简选款填料（30 秒上手）
 * - 清晰标注 [图A] LOGO / [图B] 场景 / [图C] 固定模特 / [图D] 产品实拍
 * - 仅默认露出 4 个高频核心输入，实时反馈非遗/天然纤维触发徽章
 * - 右栏 9 大平台快选 + 输出规格 + 实时国标尺码推算与衣长落点预览
 */
import { memo, useMemo, useState } from "react";
import {
  Button,
  Checkbox,
  Collapse,
  Form,
  Input,
  InputNumber,
  Select,
  Space,
  Switch,
  Tag,
  Tooltip,
  Upload,
} from "antd";
import {
  BookOutlined,
  CloudUploadOutlined,
  DeleteOutlined,
  EnvironmentOutlined,
  ExperimentOutlined,
  FolderOpenOutlined,
  SearchOutlined,
  SkinOutlined,
  UploadOutlined,
  UserOutlined,
} from "@ant-design/icons";
import { AssetInput } from "../components";
import { useClipboardPasteUpload } from "../clipboard-upload";
import { assetThumbUrl, assetUrl, studioApi, type Item } from "../api";
import type { DetailLocalFolderSession } from "../../desktop-client";
import {
  computeHemlineDrop,
  evaluateCraftTriggers,
  inferSizeChart,
} from "../../../../../packages/aigc-engine/vendor/shared/detail-editorial-engine.mjs";
import {
  CATEGORY_OPTIONS,
  FLATLAY_SLOT_CONFIG,
  PLATFORM_OPTIONS,
  PRIMARY_PLATFORM_VALUES,
  STYLE_PRESETS,
  XUTI_DEMO_PATCH,
  normalizeFlatlay,
  type DefaultPresetSummary,
  type FlatlaySlot,
  type LibraryTab,
  type ProductCategoryId,
} from "./types";

export interface SetupStepProps {
  draft: Item;
  patch: (values: Item) => void;
  isModelRetouch: boolean;
  busy: string;
  imageModels: Item[];
  archiveQuery: string;
  setArchiveQuery: (v: string) => void;
  archiveResults: Item[];
  archiveLoading: boolean;
  searchArchive: () => Promise<void>;
  importProduct: (
    id: string,
    colorPlan?: Array<{ color: string; detailCount: number; mainCount: number }>,
  ) => Promise<void>;
  localStudioSupported: boolean;
  localFolder?: DetailLocalFolderSession;
  localThumbs: Record<string, string>;
  localBindings: {
    person: string[];
    product: string[];
    brand: string[];
    scene: string[];
    flatlay: Record<FlatlaySlot, string[]>;
  };
  totalLocalBoundCount: number;
  localItemById: Map<string, DetailLocalFolderSession["items"][number]>;
  pickLocalFolder: () => Promise<void>;
  disconnectLocalFolder: () => Promise<void>;
  removeLocalBinding: (bucket: "person" | "product" | "brand" | "scene", fileId: string) => void;
  cycleLocalFlatlaySlot: (slot: FlatlaySlot, fileId: string) => void;
  removeLocalFlatlayItem: (slot: FlatlaySlot, fileId: string) => void;
  activeFlatlaySlot: FlatlaySlot;
  setActiveFlatlaySlot: (slot: FlatlaySlot) => void;
  flatlayUploading: number;
  setFlatlayUploading: React.Dispatch<React.SetStateAction<number>>;
  appendFlatlayAsset: (slot: FlatlaySlot, assetId: string) => void;
  cycleFlatlaySlot: (slot: FlatlaySlot, assetId: string) => void;
  removeFlatlayAsset: (slot: FlatlaySlot, assetId: string) => void;
  openLibraryModal: (
    tab: LibraryTab,
    options?: {
      knowledgeTarget?: "brand" | "product" | "scene" | "person";
      creativeTarget?: "product" | "brand" | "scene";
      flatlaySlot?: FlatlaySlot;
    },
  ) => void;
  saveBrandGroup: () => Promise<void>;
  openSyncVault: (
    kind: "garment" | "prop" | "scene",
    assetId: string,
    defaultName: string,
    defaultDesc?: string,
  ) => void;
  removeLinkedKnowledge: (noteId: string, title: string) => void;
  defaultPreset?: DefaultPresetSummary | null;
  saveDefaultPreset: () => Promise<void>;
  applyDefaultPreset: () => Promise<void>;
  runVisionAutofill: () => Promise<void>;
  openBatchModal: () => void;
  runAction: (action: string, input?: Item, successText?: string) => Promise<unknown>;
  onError: (msg: string) => void;
  onSuccess: (msg: string) => void;
}

export const SetupStep = memo(function SetupStep(props: SetupStepProps) {
  const {
    draft,
    patch,
    isModelRetouch,
    busy,
    imageModels,
    archiveQuery,
    setArchiveQuery,
    archiveResults,
    archiveLoading,
    searchArchive,
    importProduct,
    localStudioSupported,
    localFolder,
    localThumbs,
    localBindings,
    totalLocalBoundCount,
    localItemById,
    pickLocalFolder,
    disconnectLocalFolder,
    removeLocalBinding,
    cycleLocalFlatlaySlot,
    removeLocalFlatlayItem,
    activeFlatlaySlot,
    setActiveFlatlaySlot,
    flatlayUploading,
    setFlatlayUploading,
    appendFlatlayAsset,
    cycleFlatlaySlot,
    removeFlatlayAsset,
    openLibraryModal,
    saveBrandGroup,
    openSyncVault,
    removeLinkedKnowledge,
    defaultPreset,
    saveDefaultPreset,
    applyDefaultPreset,
    runVisionAutofill,
    openBatchModal,
    runAction,
    onError,
    onSuccess,
  } = props;

  const editorial = draft.editorialConfig || {};
  const personFit = draft.personFit || {};
  const productCategory = (editorial.productCategory || "apparel") as ProductCategoryId;
  const activeCategoryMeta =
    CATEGORY_OPTIONS.find((c) => c.id === productCategory) || CATEGORY_OPTIONS[0];
  const isApparel = activeCategoryMeta.id === "apparel";

  // 实时计算非遗/天然纤维触发结果、衣长落点与国标尺码表（收敛依赖避免无关重算）
  const liveTriggers = useMemo(
    () => evaluateCraftTriggers(draft),
    [
      draft.product?.name,
      draft.product?.material,
      draft.product?.category,
      draft.product?.sellingPoints,
    ],
  );
  const liveHemline = useMemo(() => computeHemlineDrop(personFit), [personFit]);
  const liveSizeChart = useMemo(() => inferSizeChart(personFit), [personFit]);

  const includeParse = Boolean(editorial.includeParseSheet);
  const compactLuxury = Boolean(editorial.compactLuxury);
  const batchSize = Math.max(1, Math.min(20, Number(editorial.stageBatchSize) || 10));
  const savedColorPlan: Array<{
    color: string;
    detailCount: number;
    mainCount: number;
    assetIds?: string[];
  }> = Array.isArray(editorial.colorPlan) ? editorial.colorPlan : [];
  const activeSavedColorPlan = savedColorPlan.filter(
    (c) => (c.detailCount || 0) > 0 || (c.mainCount || 0) > 0,
  );
  const hasActiveColorPlan = activeSavedColorPlan.length > 0;
  const modelShotsEst = Number.isInteger(editorial.modelShotCount)
    ? editorial.modelShotCount
    : compactLuxury
      ? 4
      : 6;
  const detailEst = hasActiveColorPlan
    ? activeSavedColorPlan.reduce((sum, c) => sum + (Number(c.detailCount) || 0), 0)
    : draft.outputTypes?.includes("detail_page")
      ? modelShotsEst + (compactLuxury ? 5 + (liveTriggers.length > 0 ? 1 : 0) : 5 + (liveTriggers.length >= 2 ? 1 : 0))
      : 0;
  const mainEst = hasActiveColorPlan
    ? activeSavedColorPlan.reduce((sum, c) => sum + (Number(c.mainCount) || 0), 0)
    : draft.outputTypes?.includes("main_image")
      ? Number(draft.mainImageCount || 5)
      : 0;
  const totalEst =
    (includeParse && (!hasActiveColorPlan || activeSavedColorPlan.length === 1) ? 1 : 0) +
    detailEst +
    mainEst;
  const stagesEst = Math.max(1, Math.ceil(totalEst / batchSize));

  const [selectedArchiveId, setSelectedArchiveId] = useState<string>("");
  const [draftColorPlan, setDraftColorPlan] = useState<
    Array<{ color: string; detailCount: number; mainCount: number }>
  >([]);
  const selectedArchiveItem = useMemo(
    () => archiveResults.find((item) => item.id === selectedArchiveId),
    [archiveResults, selectedArchiveId],
  );

  const openColorPlanForItem = (item: Item) => {
    const stdColors: string[] = Array.isArray(item.standardColors)
      ? item.standardColors.filter((c: unknown) => typeof c === "string" && c.trim())
      : [];
    if (!stdColors.length) {
      setSelectedArchiveId("");
      setDraftColorPlan([]);
      void importProduct(item.id);
      return;
    }
    setSelectedArchiveId(item.id);
    setDraftColorPlan(
      stdColors.map((color, idx) => ({
        color,
        mainCount: idx === 0 ? 5 : 0,
        detailCount: idx === 0 ? 5 : 0,
      })),
    );
  };

  const updateSavedColorPlanEntry = (
    colorName: string,
    field: "mainCount" | "detailCount",
    value: number,
  ) => {
    const nextPlan = savedColorPlan.map((entry) =>
      entry.color === colorName
        ? { ...entry, [field]: Math.max(0, Math.min(20, Math.round(value || 0))) }
        : entry,
    );
    const active = nextPlan.filter((c) => c.mainCount > 0 || c.detailCount > 0);
    const totalMain = active.reduce((s, c) => s + c.mainCount, 0);
    const totalDetail = active.reduce((s, c) => s + c.detailCount, 0);
    const nextOutputTypes =
      active.length > 0
        ? [
            ...(totalDetail > 0 ? ["detail_page"] : []),
            ...(totalMain > 0 ? ["main_image"] : []),
          ]
        : draft.outputTypes;
    patch({
      editorialConfig: { ...editorial, colorPlan: nextPlan },
      ...(active.length > 0 ? { outputTypes: nextOutputTypes } : {}),
      ...(totalMain > 0 ? { mainImageCount: totalMain } : {}),
    });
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

  const applyDemo = () => {
    patch({
      ...XUTI_DEMO_PATCH,
      assets: draft.assets,
      flatlayAssets: draft.flatlayAssets,
    });
    onSuccess("已载入「序缇 · 香云纱连衣裙」高定示例参数，补充实拍图即可一键策划");
  };

  const patchFit = (fields: Item) =>
    patch({ personFit: { ...personFit, ...fields } });

  const patchEditorial = (fields: Item) =>
    patch({ editorialConfig: { ...editorial, ...fields } });

  const flatlay = normalizeFlatlay(draft.flatlayAssets);
  const flatlayItems = FLATLAY_SLOT_CONFIG.flatMap((slot) =>
    flatlay[slot.key].map((id) => ({
      id,
      slot: slot.key,
      slotLabel: slot.shortLabel,
    })),
  );
  const activeSlotMeta =
    FLATLAY_SLOT_CONFIG.find((s) => s.key === activeFlatlaySlot) || FLATLAY_SLOT_CONFIG[0];
  const [flatlayHovered, setFlatlayHovered] = useState(false);
  const [flatlayFocused, setFlatlayFocused] = useState(false);

  /** 统一上传平铺/挂拍图（拖拽、点击多选与 Ctrl+V 粘贴复用同一路径）。 */
  const uploadFlatlayFiles = async (incoming: File[], fromPaste = false) => {
    const targetSlot = activeFlatlaySlot;
    const valid = incoming.filter((file) => {
      if (file.size > 20 * 1024 * 1024) {
        onError("单个文件须小于 20 MB");
        return false;
      }
      return true;
    });
    if (!valid.length) return;
    setFlatlayUploading((n) => n + valid.length);
    let okCount = 0;
    try {
      for (const file of valid) {
        try {
          const form = new FormData();
          form.set("file", file);
          form.set("kind", "product");
          const uploaded = await studioApi("/assets", "POST", form);
          appendFlatlayAsset(targetSlot, uploaded.path);
          okCount += 1;
        } catch (e: unknown) {
          onError(e instanceof Error ? e.message : "上传失败");
        } finally {
          setFlatlayUploading((n) => Math.max(0, n - 1));
        }
      }
      if (fromPaste && okCount > 0) {
        onSuccess(`已粘贴上传 ${okCount} 张「${activeSlotMeta.shortLabel}」实拍图`);
      }
    } finally {
      // 计数已在逐张 finally 中递减
    }
  };

  useClipboardPasteUpload({
    accept: ".jpg,.jpeg,.png,.webp",
    disabled: isModelRetouch || Boolean(busy),
    isHovered: flatlayHovered,
    isFocused: flatlayFocused,
    priority: "fallback",
    onFiles: (files) => {
      void uploadFlatlayFiles(files, true);
    },
  });

  const brandIds: string[] = draft.assets?.brand || [];
  const sceneIds: string[] = draft.assets?.scene || [];
  const personIds: string[] = draft.assets?.person || [];
  const linkedCharacter = draft.linkedLibraries?.character;
  const explicitFaceAnchorId = String(editorial.faceAnchorAssetId || "");
  const lockedFaceAssetId: string | undefined =
    explicitFaceAnchorId || linkedCharacter?.faceAssetId || personIds[0];
  const canSaveBrandGroup =
    brandIds.length > 0 ||
    Boolean(draft.brand?.name || draft.brand?.tone || draft.brand?.intro || draft.brand?.story) ||
    Boolean(draft.assetDocuments?.brand?.length);

  return (
    <>
      {/* 合并类目切换与款号搜索为单一紧凑工具条（预设/批量/示例/本机目录已收拢至顶栏「更多」） */}
      <div className="dst-setup-subbar">
        <div className="dst-style-chips" role="radiogroup" aria-label="商品类目">
          {CATEGORY_OPTIONS.map((cat) => {
            const active = activeCategoryMeta.id === cat.id;
            return (
              <button
                key={cat.id}
                type="button"
                role="radio"
                aria-checked={active}
                className={`dst-style-chip${active ? " is-active" : ""}`}
                onClick={() => {
                  const st = STYLE_PRESETS.find((s) => s.id === cat.defaultStylePreset);
                  patchEditorial({
                    productCategory: cat.id,
                    ...(st ? { visualStylePreset: st.id, visualStyleKeywords: st.keywords } : {}),
                  });
                }}
              >
                {cat.label}
              </button>
            );
          })}
        </div>

        <div className="dst-setup-subbar-right">
          {defaultPreset && !draft.product?.name && (
            <Tooltip title={`保存于 ${new Date(defaultPreset.savedAt).toLocaleDateString()} · 含 ${defaultPreset.counts.brand} 品牌 / ${defaultPreset.counts.person} 模特 / ${defaultPreset.counts.scene} 场景`}>
              <Button
                size="small"
                type="dashed"
                loading={busy === "apply-preset"}
                onClick={() => void applyDefaultPreset()}
              >
                套用预设
              </Button>
            </Tooltip>
          )}
          <Space.Compact size="small">
            <Input
              value={archiveQuery}
              prefix={<SearchOutlined />}
              placeholder="搜索款号一键回填"
              allowClear
              style={{ width: 200 }}
              onChange={(e) => setArchiveQuery(e.target.value)}
              onPressEnter={() => void searchArchive()}
            />
            <Button
              loading={archiveLoading}
              icon={<SearchOutlined />}
              aria-label="搜索款号"
              onClick={() => void searchArchive()}
            />
          </Space.Compact>
        </div>
      </div>

      {archiveResults.length > 0 && (
        <div className="dst-archive-list">
          {archiveResults.map((item) => {
            const stdColors: string[] = Array.isArray(item.standardColors)
              ? item.standardColors
              : [];
            const isSelected = selectedArchiveId === item.id;
            return (
              <button
                key={item.id}
                type="button"
                className={`dst-archive-item${isSelected ? " is-selected" : ""}`}
                style={
                  isSelected
                    ? {
                        borderColor: "#38bdf8",
                        background: "rgba(56, 189, 248, 0.12)",
                      }
                    : undefined
                }
                disabled={Boolean(busy)}
                onClick={() => openColorPlanForItem(item)}
              >
                {item.images?.[0]?.url && <img src={item.images[0].url} alt={item.styleNo} loading="lazy" decoding="async" />}
                <div className="dst-archive-meta">
                  <strong>{item.styleNo}</strong>
                  <small>{item.name || item.material || "点击导入"}</small>
                  {stdColors.length > 0 && (
                    <div style={{ display: "flex", flexWrap: "wrap", gap: 3, marginTop: 3 }}>
                      {stdColors.slice(0, 6).map((c) => (
                        <Tag
                          key={c}
                          color="blue"
                          style={{ margin: 0, fontSize: 10.5, lineHeight: "15px", padding: "0 4px" }}
                        >
                          {c}
                        </Tag>
                      ))}
                      {stdColors.length > 6 && (
                        <Tag style={{ margin: 0, fontSize: 10.5, lineHeight: "15px", padding: "0 4px" }}>
                          +{stdColors.length - 6}
                        </Tag>
                      )}
                    </div>
                  )}
                </div>
              </button>
            );
          })}
        </div>
      )}

      {selectedArchiveItem && draftColorPlan.length > 0 && (
        <div
          style={{
            marginBottom: 14,
            padding: "12px 14px",
            borderRadius: 12,
            background: "rgba(15, 23, 42, 0.86)",
            border: "1px solid rgba(56, 189, 248, 0.38)",
            boxShadow: "0 10px 28px rgba(2, 6, 23, 0.42)",
          }}
        >
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              flexWrap: "wrap",
              gap: 8,
              marginBottom: 10,
            }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
              <strong style={{ color: "#f1f5f9", fontSize: 13.5 }}>
                按标准颜色分配出图数量
              </strong>
              <Tag color="blue" style={{ margin: 0 }}>
                {selectedArchiveItem.styleNo} · {draftColorPlan.length} 色
              </Tag>
              <span style={{ fontSize: 12, color: "#94a3b8" }}>
                （设 0 表示该颜色不生成）
              </span>
            </div>
            <Space size={6} wrap>
              <Button
                size="small"
                onClick={() =>
                  setDraftColorPlan((prev) =>
                    prev.map((c, idx) => ({
                      ...c,
                      mainCount: idx === 0 ? 5 : 0,
                      detailCount: idx === 0 ? 5 : 0,
                    })),
                  )
                }
              >
                仅首色(5主5详)
              </Button>
              <Button
                size="small"
                onClick={() =>
                  setDraftColorPlan((prev) =>
                    prev.map((c) => ({ ...c, mainCount: 3, detailCount: 3 })),
                  )
                }
              >
                全部 3主3详
              </Button>
              <Button
                size="small"
                onClick={() =>
                  setDraftColorPlan((prev) =>
                    prev.map((c) => ({ ...c, mainCount: 0, detailCount: 0 })),
                  )
                }
              >
                全部清零
              </Button>
              <Button
                size="small"
                type="text"
                style={{ color: "#94a3b8" }}
                onClick={() => {
                  setSelectedArchiveId("");
                  setDraftColorPlan([]);
                }}
              >
                取消
              </Button>
            </Space>
          </div>

          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fill, minmax(260px, 1fr))",
              gap: 8,
            }}
          >
            {draftColorPlan.map((entry, idx) => {
              const matchedImgs = (selectedArchiveItem.images || []).filter(
                (img: Item) => String(img.color || "").trim() === entry.color,
              );
              const enabled = entry.mainCount > 0 || entry.detailCount > 0;
              return (
                <div
                  key={entry.color}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 8,
                    padding: "8px 10px",
                    borderRadius: 9,
                    background: enabled
                      ? "rgba(30, 58, 138, 0.24)"
                      : "rgba(30, 41, 59, 0.55)",
                    border: enabled
                      ? "1px solid rgba(56, 189, 248, 0.42)"
                      : "1px solid rgba(148, 163, 184, 0.16)",
                  }}
                >
                  <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
                    {matchedImgs[0]?.url ? (
                      <img
                        src={matchedImgs[0].url}
                        alt={entry.color}
                        style={{
                          width: 34,
                          height: 34,
                          borderRadius: 6,
                          objectFit: "cover",
                          flexShrink: 0,
                        }}
                      />
                    ) : (
                      <div
                        style={{
                          width: 34,
                          height: 34,
                          borderRadius: 6,
                          background: "rgba(148, 163, 184, 0.14)",
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "center",
                          fontSize: 11,
                          color: "#94a3b8",
                          flexShrink: 0,
                        }}
                      >
                        图
                      </div>
                    )}
                    <div style={{ minWidth: 0 }}>
                      <div
                        style={{
                          fontSize: 12.5,
                          fontWeight: 600,
                          color: enabled ? "#e0f2fe" : "#94a3b8",
                          whiteSpace: "nowrap",
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                        }}
                      >
                        {entry.color}
                      </div>
                      <div style={{ fontSize: 11, color: "#64748b" }}>
                        {matchedImgs.length > 0
                          ? `${matchedImgs.length} 张实拍`
                          : "沿用通用图"}
                        {!enabled && " · 不生成"}
                      </div>
                    </div>
                  </div>
                  <div style={{ display: "flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
                    <label style={{ display: "inline-flex", flexDirection: "column", gap: 2, fontSize: 10.5, color: "#94a3b8" }}>
                      <span>主图</span>
                      <InputNumber
                        size="small"
                        min={0}
                        max={12}
                        style={{ width: 56 }}
                        value={entry.mainCount}
                        onChange={(v) =>
                          setDraftColorPlan((prev) =>
                            prev.map((item, i) =>
                              i === idx
                                ? { ...item, mainCount: Math.max(0, Math.min(12, Math.round(v ?? 0))) }
                                : item,
                            ),
                          )
                        }
                      />
                    </label>
                    <label style={{ display: "inline-flex", flexDirection: "column", gap: 2, fontSize: 10.5, color: "#94a3b8" }}>
                      <span>详情</span>
                      <InputNumber
                        size="small"
                        min={0}
                        max={15}
                        style={{ width: 56 }}
                        value={entry.detailCount}
                        onChange={(v) =>
                          setDraftColorPlan((prev) =>
                            prev.map((item, i) =>
                              i === idx
                                ? { ...item, detailCount: Math.max(0, Math.min(15, Math.round(v ?? 0))) }
                                : item,
                            ),
                          )
                        }
                      />
                    </label>
                  </div>
                </div>
              );
            })}
          </div>

          {(() => {
            const activeCount = draftColorPlan.filter(
              (c) => c.mainCount > 0 || c.detailCount > 0,
            ).length;
            const totalMain = draftColorPlan.reduce((s, c) => s + c.mainCount, 0);
            const totalDetail = draftColorPlan.reduce((s, c) => s + c.detailCount, 0);
            const totalAll = totalMain + totalDetail;
            return (
              <div
                style={{
                  marginTop: 10,
                  paddingTop: 10,
                  borderTop: "1px solid rgba(148, 163, 184, 0.16)",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  flexWrap: "wrap",
                  gap: 8,
                }}
              >
                <span style={{ fontSize: 12.5, color: "#cbd5e1" }}>
                  已选 <strong style={{ color: "#38bdf8" }}>{activeCount}</strong> 个颜色 · 主图{" "}
                  <strong>{totalMain}</strong> 张 · 详情图 <strong>{totalDetail}</strong> 张（合计{" "}
                  <strong style={{ color: "#38bdf8" }}>{totalAll}</strong> 张）
                </span>
                <Button
                  type="primary"
                  size="small"
                  loading={busy === `import-${selectedArchiveItem.id}`}
                  disabled={totalAll === 0 || Boolean(busy)}
                  onClick={() => {
                    const chosenPlan = draftColorPlan;
                    const pid = selectedArchiveItem.id;
                    setSelectedArchiveId("");
                    setDraftColorPlan([]);
                    void importProduct(pid, chosenPlan);
                  }}
                >
                  按此配色导入并规划
                </Button>
              </div>
            );
          })()}
        </div>
      )}

      {localFolder && (
        <div className="dst-local-bar is-connected">
          <div className="dst-local-bar-info">
            <span className="dst-local-badge">本机直连 · 0 上传</span>
            <strong>{localFolder.folderName}</strong>
            <span>已索引 {localFolder.total} 张原图（已关联 {totalLocalBoundCount} 张）</span>
          </div>
          <Space size={6}>
            <Button size="small" onClick={() => void pickLocalFolder()}>重选目录</Button>
            <Button size="small" onClick={() => void disconnectLocalFolder()}>断开</Button>
          </Space>
        </div>
      )}

      <div className="dst-setup-grid">
        {/* 左栏：素材映射 [图A]~[图D] + 4 个核心必填项 */}
        <section className="dst-card">
          <div className="dst-card-head">
            <h3>1. 素材与核心信息</h3>
            <div className="dst-mode-pills" role="radiogroup" aria-label="制作模式">
              <button
                type="button"
                role="radio"
                aria-checked={!isModelRetouch}
                className={`dst-pill-switch${!isModelRetouch ? " is-active" : ""}`}
                onClick={() => patch({ productionMode: "flatlay_ai" })}
              >
                AI 策划大片
              </button>
              <button
                type="button"
                role="radio"
                aria-checked={isModelRetouch}
                className={`dst-pill-switch${isModelRetouch ? " is-active" : ""}`}
                onClick={() => patch({ productionMode: "model_retouch" })}
              >
                真人实拍精修
              </button>
            </div>
          </div>

          {/* 主次分层：图D 产品实拍通栏为主，图C/图B/图A 紧凑三列置于下方 */}
          <div style={{ marginBottom: 14 }}>
            {!isModelRetouch ? (
              <div
                className={`aigc-asset-input dst-primary-dropzone${flatlayHovered || flatlayFocused ? " is-paste-ready" : ""}`}
                tabIndex={0}
                onMouseEnter={() => setFlatlayHovered(true)}
                onMouseLeave={() => setFlatlayHovered(false)}
                onFocus={() => setFlatlayFocused(true)}
                onBlur={(e) => {
                  if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                    setFlatlayFocused(false);
                  }
                }}
              >
                <div className="aigc-field-head">
                  <div className="aigc-field-label">
                    <span className="dst-ref-tag">图D</span> 产品实拍（主素材 · 支持一次多选拖入）
                  </div>
                  <Space size={4}>
                    <Tooltip title="调用多模态视觉模型自动识别主色/材质/品类/卖点并自动归类正背侧细节">
                      <Button
                        size="small"
                        type="primary"
                        ghost
                        icon={<ExperimentOutlined />}
                        loading={busy === "vision-autofill"}
                        disabled={flatlayItems.length === 0 && !(draft.assets?.product?.length)}
                        onClick={() => void runVisionAutofill()}
                      >
                        AI 识图填料
                      </Button>
                    </Tooltip>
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
                  </Space>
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
                        {activeCategoryMeta.slotLabels[slot.key] || slot.shortLabel}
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
                            <button
                              type="button"
                              className="dst-flatlay-slot-btn"
                              title={meta?.name || "点击切换视角"}
                              onClick={() => cycleLocalFlatlaySlot(slot.key, fid)}
                            >
                              {slot.shortLabel}
                            </button>
                            <button
                              type="button"
                              className="dst-flatlay-del"
                              aria-label="删除"
                              onClick={() => removeLocalFlatlayItem(slot.key, fid)}
                            >
                              <DeleteOutlined />
                            </button>
                          </div>
                        );
                      }),
                    )}
                    {flatlayItems.map((item) => (
                      <div key={`${item.slot}-${item.id}`} className="dst-flatlay-chip">
                        <a href={assetUrl(item.id)} target="_blank" rel="noreferrer">
                          <img src={assetThumbUrl(item.id)} alt={item.slotLabel} loading="lazy" decoding="async" />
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
                        <button
                          type="button"
                          className="dst-flatlay-del"
                          aria-label="删除"
                          onClick={() => removeFlatlayAsset(item.slot, item.id)}
                        >
                          <DeleteOutlined />
                        </button>
                      </div>
                    ))}
                  </div>
                )}

                <Upload.Dragger
                  multiple
                  accept=".jpg,.jpeg,.png,.webp"
                  showUploadList={false}
                  style={{ padding: "4px 0", background: "rgba(255,255,255,0.02)", borderColor: "var(--app-glass-border-strong)" }}
                  beforeUpload={(file) => {
                    void uploadFlatlayFiles([file], false);
                    return false;
                  }}
                >
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "center", gap: 8 }}>
                    <UploadOutlined style={{ fontSize: 14, color: "var(--app-accent)" }} />
                    <span style={{ fontSize: 12.5 }}>
                      {flatlayUploading > 0
                        ? `正在上传 ${flatlayUploading} 张…`
                        : `拖拽、点击或 Ctrl+V 粘贴上传「${activeSlotMeta.shortLabel}」实拍图（点击角标切视角）`}
                    </span>
                  </div>
                </Upload.Dragger>
              </div>
            ) : (
              <AssetInput
                label="图D · 产品细节补图（可选）"
                kind="product"
                headerExtra={
                  <Button
                    size="small"
                    type="text"
                    icon={<SkinOutlined />}
                    onClick={() => openLibraryModal("creative", { creativeTarget: "product" })}
                  >
                    服饰库
                  </Button>
                }
                metaStrip={renderLocalBucketStrip("product")}
                files={(draft.assets?.product || []).map((id: string) => ({
                  path: id,
                  name: "产品补图",
                  mime: "image/jpeg",
                }))}
                onChange={(files) =>
                  patch({
                    assets: { ...draft.assets, product: files.map((f) => f.path) },
                  })
                }
              />
            )}
          </div>

          <div className="dst-aux-assets-row" style={{ marginBottom: 18 }}>

            {/* [图C] 固定模特 */}
            <AssetInput
              label={isModelRetouch ? "图C · 真人模特实拍（核心）" : "图C · 固定模特（选角色开启试穿）"}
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
                        ? draft.person?.name || draft.linkedLibraries?.character?.name || "已绑定固定模特"
                        : isModelRetouch
                          ? "请上传真人实拍"
                          : "当前为无模特静物模式"}
                    </strong>
                    <span className="dst-lib-meta-text">
                      {personIds.length || localBindings.person.length
                        ? explicitFaceAnchorId
                          ? "已指定人脸锁死主锚点 · 1:1 锁骨相防漂移"
                          : linkedCharacter?.id
                            ? "已锁定角色库人脸 · 锁骨相 · 禁原图运动内搭"
                            : "默认首张锁骨相 · 禁原图运动内搭"
                        : "选角色后自动切换虚拟试穿"}
                    </span>
                  </div>
                  {personIds.length > 1 && (
                    <div className="dst-face-pick-strip" role="group" aria-label="切换主锁脸基准图">
                      <span>主锁脸基准：</span>
                      {personIds.slice(0, 6).map((id: string, idx: number) => {
                        const active = lockedFaceAssetId === id;
                        return (
                          <button
                            key={id}
                            type="button"
                            className={`dst-face-pick-chip${active ? " is-active" : ""}`}
                            onClick={() =>
                              patchEditorial({
                                faceAnchorAssetId: id,
                                faceAnchorCropAssetId: undefined,
                              })
                            }
                          >
                            {active ? `🔒 图C-${idx + 1}` : `图C-${idx + 1}`}
                          </button>
                        );
                      })}
                    </div>
                  )}
                  {renderLocalBucketStrip("person")}
                </>
              }
              files={personIds.map((id: string) => ({
                path: id,
                name:
                  lockedFaceAssetId && id === lockedFaceAssetId
                    ? "🔒 人脸锁死基准"
                    : linkedCharacter?.id
                      ? "固定模特视图"
                      : "固定模特",
                mime: "image/jpeg",
              }))}
              onChange={(files) =>
                patch({
                  assets: { ...draft.assets, person: files.map((f) => f.path) },
                })
              }
            />

            {/* [图B] 参考场景 */}
            <AssetInput
              label="图B · 参考场景（可选）"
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
                    <Tooltip title="沉淀至工作台品牌场景库">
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
                        <span className="dst-lib-meta-text">{draft.scene?.notes || "已锁定场景"}</span>
                      </div>
                    )}
                    {renderLocalBucketStrip("scene")}
                  </>
                ) : undefined
              }
              files={sceneIds.map((id: string) => ({
                path: id,
                name: "参考场景",
                mime: "image/jpeg",
              }))}
              onChange={(files) =>
                patch({
                  assets: { ...draft.assets, scene: files.map((f) => f.path) },
                })
              }
            />

            {/* [图A] 品牌 LOGO */}
            <AssetInput
              label="图A · 品牌 LOGO（可选）"
              kind="product"
              headerExtra={
                <>
                  <Button
                    size="small"
                    type="text"
                    icon={<BookOutlined />}
                    onClick={() => openLibraryModal("knowledge", { knowledgeTarget: "brand" })}
                  >
                    知识库
                  </Button>
                  {canSaveBrandGroup && (
                    <Button
                      size="small"
                      type="text"
                      loading={busy === "save-brand-group"}
                      onClick={() => void saveBrandGroup()}
                    >
                      存品牌组
                    </Button>
                  )}
                </>
              }
              metaStrip={
                draft.assetDocuments?.brand?.length > 0 || draft.brand?.name || localBindings.brand.length > 0 ? (
                  <>
                    {(draft.assetDocuments?.brand?.length > 0 || draft.brand?.name) && (
                      <div className="dst-lib-meta-strip">
                        <strong>{draft.brand?.name || "品牌资产"}</strong>
                        <span className="dst-lib-meta-text">禁重绘变形 · 仅调单色反差</span>
                      </div>
                    )}
                    {renderLocalBucketStrip("brand")}
                  </>
                ) : undefined
              }
              files={brandIds.map((id: string) => ({
                path: id,
                name: "品牌 LOGO",
                mime: "image/jpeg",
              }))}
              onChange={(files) =>
                patch({
                  assets: { ...draft.assets, brand: files.map((f) => f.path) },
                })
              }
            />
          </div>

          <Form layout="vertical">
            <div className="dst-form-row">
              <Form.Item label="商品名称" required>
                <Input
                  placeholder="如：【香云纱100桑蚕丝】新中式系带连衣裙"
                  value={draft.product?.name}
                  onChange={(e) => {
                    const name = e.target.value;
                    patch({
                      product: { ...draft.product, name },
                      ...(!draft.name || /^未命名/.test(draft.name)
                        ? { name: `${name} · 详情页`.slice(0, 100) }
                        : {}),
                    });
                  }}
                />
              </Form.Item>
              <Form.Item label="核心材质 / 成分">
                <Input
                  placeholder="如：100%桑蚕丝（饰品辅料除外）"
                  value={draft.product?.material}
                  onChange={(e) =>
                    patch({ product: { ...draft.product, material: e.target.value } })
                  }
                />
              </Form.Item>
            </div>

            {liveTriggers.length > 0 && (
              <div className="dst-trigger-strip" role="status">
                <span className="dst-trigger-label">已自动触发溯源模块：</span>
                {[...new Set(liveTriggers.map((t) => `${t.group}类·${t.term}`))].map((label) => (
                  <Tag key={label} color="gold">{label}</Tag>
                ))}
              </div>
            )}

            <Form.Item label="视觉美学风格">
              <div className="dst-style-chips">
                {STYLE_PRESETS.map((st) => {
                  const active = (editorial.visualStylePreset || "morandi_orient") === st.id;
                  return (
                    <button
                      key={st.id}
                      type="button"
                      className={`dst-style-chip${active ? " is-active" : ""}`}
                      onClick={() =>
                        patchEditorial({
                          visualStylePreset: st.id,
                          visualStyleKeywords: st.keywords,
                        })
                      }
                    >
                      {st.label}
                    </button>
                  );
                })}
              </div>
              <Input
                style={{ marginTop: 8 }}
                value={editorial.visualStyleKeywords ?? STYLE_PRESETS[0].keywords}
                placeholder="可自由补充风格关键词"
                onChange={(e) => patchEditorial({ visualStyleKeywords: e.target.value })}
              />
            </Form.Item>

            <Form.Item label="核心卖点（每行一条）">
              <Input.TextArea
                rows={3}
                placeholder="建议每条 8～14 字短句，例如：拉贡皮毛一体 · 细腻垂坠保暖"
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
              {(() => {
                const rawLines: string[] = Array.isArray(draft.product?.sellingPoints)
                  ? draft.product.sellingPoints
                  : [];
                const longItems = rawLines
                  .map((line, idx) => ({ idx: idx + 1, len: Array.from(String(line || "").trim()).length }))
                  .filter((item) => item.len > 16);
                if (!longItems.length) return null;
                const condenseLine = (line: string) => {
                  const trimmed = String(line || "").trim();
                  if (Array.from(trimmed).length <= 16) return trimmed;
                  const clauses = trimmed
                    .split(/[，,、；;。！!]+/)
                    .map((s) => s.trim())
                    .filter(Boolean);
                  const picked = clauses.length >= 2 ? `${clauses[0]} · ${clauses[1]}` : clauses[0] || trimmed;
                  return Array.from(picked).slice(0, 16).join("");
                };
                return (
                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 8,
                      marginTop: 6,
                      fontSize: 12,
                      color: "var(--app-text-warning, #f59e0b)",
                    }}
                  >
                    <span>
                      第 {longItems.map((i) => i.idx).join("、")} 条超过 16 字（建议 8～14 字，移动端单行更易扫读）
                    </span>
                    <Button
                      size="small"
                      type="link"
                      style={{ padding: 0, height: "auto", flexShrink: 0 }}
                      onClick={() => {
                        patch({
                          product: {
                            ...draft.product,
                            sellingPoints: rawLines.map(condenseLine),
                          },
                        });
                        onSuccess("已精炼为移动端短句，可继续手动微调");
                      }}
                    >
                      精炼为短句
                    </Button>
                  </div>
                );
              })()}
            </Form.Item>

            {(draft.linkedLibraries?.knowledgeNotes?.length > 0 || draft.brand?.name) && (
              <div className="dst-linked-bar">
                <span className="dst-linked-label">已引用：</span>
                {(draft.linkedLibraries?.knowledgeNotes || []).map((note: Item) => (
                  <Tag
                    key={note.id}
                    closable
                    onClose={() => removeLinkedKnowledge(note.id, note.title)}
                  >
                    知识库 · {note.title}
                  </Tag>
                ))}
                {draft.brand?.name && <Tag>品牌 · {draft.brand.name}</Tag>}
              </div>
            )}
          </Form>
        </section>

        {/* 右栏：9 大平台快选 + 输出规格 + 2 个清爽折叠面板 */}
        <section className="dst-card">
          <div className="dst-card-head">
            <h3>2. 目标平台与出图规格</h3>
            <Space size={8}>
              <Select<string>
                size="small"
                placeholder="更多平台"
                style={{ width: 132 }}
                value={PRIMARY_PLATFORM_VALUES.has(draft.platformPreset) ? undefined : draft.platformPreset}
                options={PLATFORM_OPTIONS.filter((o) => !PRIMARY_PLATFORM_VALUES.has(o.value)).map((o) => ({
                  value: o.value,
                  label: o.label,
                }))}
                onChange={(val) => {
                  const found = PLATFORM_OPTIONS.find((o) => o.value === val);
                  if (found) {
                    patch({
                      platformPreset: found.value,
                      outputRatios: { ...draft.outputRatios, ...found.ratios },
                      mainImageCount: found.mainImageCount,
                    });
                  }
                }}
              />
              <span className="dst-est-pill">预计 {totalEst} 张 · {stagesEst} 阶段</span>
            </Space>
          </div>

          <div className="dst-preset-grid" style={{ marginBottom: 10 }}>
            {PLATFORM_OPTIONS.filter((o) => PRIMARY_PLATFORM_VALUES.has(o.value)).map((opt) => (
              <button
                key={opt.value}
                type="button"
                className={`dst-choice-card dst-choice-compact${draft.platformPreset === opt.value ? " is-selected" : ""}`}
                onClick={() =>
                  patch({
                    platformPreset: opt.value,
                    outputRatios: { ...draft.outputRatios, ...opt.ratios },
                    mainImageCount: opt.mainImageCount,
                  })
                }
              >
                <strong>{opt.label}</strong>
                <span>{opt.desc}</span>
              </button>
            ))}
          </div>

          <div className="dst-card-head" style={{ marginTop: 12, marginBottom: 8 }}>
            <h3>出图方式</h3>
          </div>
          <div className="dst-preset-grid">
            <button
              type="button"
              className={`dst-choice-card${draft.renderMode === "direct" ? " is-selected" : ""}`}
              onClick={() => patch({ renderMode: "direct" })}
            >
              <strong>高定 AI 一体直出（推荐大片）</strong>
              <span>杂志海报融合感最强，直接输出成品级光影与排版</span>
            </button>
            <button
              type="button"
              className={`dst-choice-card${draft.renderMode === "layered" ? " is-selected" : ""}`}
              onClick={() => patch({ renderMode: "layered" })}
            >
              <strong>真透明分层（推荐改字 / 可导 PSD）</strong>
              <span>AI 生成纯净无字底图，LOGO / 标题 / 细线独立透明分层，零损背景</span>
            </button>
          </div>

          <div className="dst-output-spec-box">
            <div className="dst-spec-row">
              <Checkbox
                checked={includeParse}
                onChange={(e) => patchEditorial({ includeParseSheet: e.target.checked })}
              >
                <strong>先生成产品解析图</strong>
                <small style={{ marginLeft: 6, opacity: 0.7 }}>16:9 锁死细节与色彩</small>
              </Checkbox>
              <Tag color="blue">强烈推荐</Tag>
            </div>
            <div className="dst-spec-row">
              <Checkbox
                checked={compactLuxury}
                onChange={(e) =>
                  patchEditorial({
                    compactLuxury: e.target.checked,
                    ...(e.target.checked && (editorial.modelShotCount === undefined || editorial.modelShotCount === 6)
                      ? { modelShotCount: 4 }
                      : {}),
                  })
                }
              >
                <strong>大牌极简精编</strong>
                <small style={{ marginLeft: 6, opacity: 0.7 }}>8–9 屏去堆砌，展示屏纯无字、规格页合一</small>
              </Checkbox>
              <Tag color="gold">高级感</Tag>
            </div>
            <div className="dst-spec-row">
              <Checkbox.Group
                value={draft.outputTypes}
                onChange={(outputTypes) => {
                  if (outputTypes.length) patch({ outputTypes });
                }}
                options={[
                  { value: "detail_page", label: `详情页（${draft.outputRatios?.detail_page || "9:16"}）` },
                  { value: "main_image", label: `商品主图（${draft.outputRatios?.main_image || "1:1"}）` },
                ]}
              />
            </div>
            <div className="dst-form-row" style={{ marginTop: 8 }}>
              <label className="dst-inline-num">
                <span>主图张数</span>
                <InputNumber
                  min={1}
                  max={9}
                  size="small"
                  disabled={hasActiveColorPlan}
                  value={hasActiveColorPlan ? mainEst : (draft.mainImageCount || 5)}
                  onChange={(v) => patch({ mainImageCount: v || 5 })}
                />
              </label>
              <label className="dst-inline-num">
                <span>模特展示屏</span>
                <InputNumber
                  min={1}
                  max={10}
                  size="small"
                  disabled={hasActiveColorPlan}
                  value={editorial.modelShotCount ?? (compactLuxury ? 4 : 6)}
                  onChange={(v) => patchEditorial({ modelShotCount: v ?? 4 })}
                />
              </label>
            </div>
            {savedColorPlan.length > 0 && (
              <div
                style={{
                  marginTop: 10,
                  padding: "9px 10px",
                  borderRadius: 9,
                  background: "rgba(15, 23, 42, 0.55)",
                  border: "1px solid rgba(56, 189, 248, 0.25)",
                }}
              >
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    marginBottom: 6,
                  }}
                >
                  <strong style={{ fontSize: 12, color: "#e0f2fe" }}>
                    分色出图配额（{activeSavedColorPlan.length}/{savedColorPlan.length} 色）
                  </strong>
                  <Button
                    type="link"
                    size="small"
                    style={{ padding: 0, height: 18, fontSize: 11 }}
                    onClick={() => patchEditorial({ colorPlan: undefined })}
                  >
                    退出分色模式
                  </Button>
                </div>
                <div style={{ display: "flex", flexDirection: "column", gap: 5 }}>
                  {savedColorPlan.map((entry) => {
                    const enabled = (entry.mainCount || 0) > 0 || (entry.detailCount || 0) > 0;
                    return (
                      <div
                        key={entry.color}
                        style={{
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "space-between",
                          gap: 6,
                          fontSize: 12,
                          color: enabled ? "#e2e8f0" : "#64748b",
                        }}
                      >
                        <span
                          style={{
                            minWidth: 0,
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                            whiteSpace: "nowrap",
                            flex: 1,
                          }}
                        >
                          {entry.color}
                          {!enabled && "（不生成）"}
                        </span>
                        <Space size={4}>
                          <span style={{ fontSize: 11, color: "#94a3b8" }}>主</span>
                          <InputNumber
                            size="small"
                            min={0}
                            max={12}
                            style={{ width: 48 }}
                            value={entry.mainCount || 0}
                            onChange={(v) => updateSavedColorPlanEntry(entry.color, "mainCount", v ?? 0)}
                          />
                          <span style={{ fontSize: 11, color: "#94a3b8" }}>详</span>
                          <InputNumber
                            size="small"
                            min={0}
                            max={15}
                            style={{ width: 48 }}
                            value={entry.detailCount || 0}
                            onChange={(v) => updateSavedColorPlanEntry(entry.color, "detailCount", v ?? 0)}
                          />
                        </Space>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </div>

          <Collapse
            ghost
            style={{ marginTop: 12 }}
            items={[
              {
                key: "fit",
                label: isApparel
                  ? "身型衣长落点 & 国标尺码智能推算（服饰推荐）"
                  : `物理尺寸与核心规格参数表（${activeCategoryMeta.label}）`,
                children: !isApparel ? (
                  <Form layout="vertical" size="small">
                    <div className="dst-quick-tweaks" style={{ marginBottom: 10 }}>
                      {activeCategoryMeta.specFields.map((fieldName) => (
                        <button
                          key={fieldName}
                          type="button"
                          className="dst-tweak-chip"
                          onClick={() => {
                            const prev: Array<{ name: string; value: string }> = draft.product?.truthFields || [];
                            if (prev.some((f) => f.name === fieldName)) return;
                            patch({
                              product: {
                                ...draft.product,
                                truthFields: [...prev, { name: fieldName, value: "" }],
                              },
                            });
                          }}
                        >
                          + {fieldName}
                        </button>
                      ))}
                    </div>
                    {(draft.product?.truthFields || []).map((row: { name: string; value: string }, idx: number) => (
                      <div key={idx} className="dst-table-row">
                        <Input
                          value={row.name}
                          placeholder="参数名"
                          onChange={(e) => {
                            const next = [...(draft.product?.truthFields || [])];
                            next[idx] = { ...next[idx], name: e.target.value };
                            patch({ product: { ...draft.product, truthFields: next } });
                          }}
                        />
                        <Input
                          value={row.value}
                          placeholder="参数值（勿编造）"
                          onChange={(e) => {
                            const next = [...(draft.product?.truthFields || [])];
                            next[idx] = { ...next[idx], value: e.target.value };
                            patch({ product: { ...draft.product, truthFields: next } });
                          }}
                        />
                        <Button
                          type="text"
                          size="small"
                          icon={<DeleteOutlined />}
                          onClick={() =>
                            patch({
                              product: {
                                ...draft.product,
                                truthFields: (draft.product?.truthFields || []).filter((_: unknown, i: number) => i !== idx),
                              },
                            })
                          }
                        />
                      </div>
                    ))}
                    <Button
                      size="small"
                      onClick={() =>
                        patch({
                          product: {
                            ...draft.product,
                            truthFields: [...(draft.product?.truthFields || []), { name: "", value: "" }],
                          },
                        })
                      }
                    >
                      添加规格行
                    </Button>
                  </Form>
                ) : (
                  <Form layout="vertical" size="small">
                    <div className="dst-form-row">
                      <Form.Item label="模特身高 (cm)">
                        <InputNumber
                          style={{ width: "100%" }}
                          value={personFit.heightCm}
                          placeholder="如 168"
                          onChange={(v) => patchFit({ heightCm: v ?? undefined })}
                        />
                      </Form.Item>
                      <Form.Item label="高肩点至脚底 (cm)">
                        <InputNumber
                          style={{ width: "100%" }}
                          value={personFit.highShoulderToFloorCm}
                          placeholder="如 144"
                          onChange={(v) => patchFit({ highShoulderToFloorCm: v ?? undefined })}
                        />
                      </Form.Item>
                      <Form.Item label="试穿衣长 / 裙长 (cm)">
                        <InputNumber
                          style={{ width: "100%" }}
                          value={personFit.garmentLengthCm}
                          placeholder="如 117"
                          onChange={(v) => patchFit({ garmentLengthCm: v ?? undefined })}
                        />
                      </Form.Item>
                      <Form.Item label="模特体重 (kg)">
                        <InputNumber
                          style={{ width: "100%" }}
                          value={personFit.weightKg}
                          placeholder="如 51"
                          onChange={(v) => patchFit({ weightKg: v ?? undefined })}
                        />
                      </Form.Item>
                    </div>
                    {liveHemline && (
                      <div className="dst-hemline-preview">
                        落点精准计算：{liveHemline.description}
                      </div>
                    )}
                    <div className="dst-form-row" style={{ marginTop: 8 }}>
                      <Form.Item label="基准码">
                        <Select
                          value={personFit.baseSize || "M"}
                          onChange={(v) => patchFit({ baseSize: v })}
                          options={["XS", "S", "M", "L", "XL"].map((s) => ({ value: s, label: `${s} 码` }))}
                        />
                      </Form.Item>
                      <Form.Item label="目标尺码范围">
                        <Input
                          value={personFit.targetSizeRange || "S-XL"}
                          placeholder="如 L-3XL"
                          onChange={(e) => patchFit({ targetSizeRange: e.target.value })}
                        />
                      </Form.Item>
                      <Form.Item label="肩宽 (cm)">
                        <InputNumber
                          style={{ width: "100%" }}
                          value={personFit.shoulderWidthCm}
                          onChange={(v) => patchFit({ shoulderWidthCm: v ?? undefined })}
                        />
                      </Form.Item>
                      <Form.Item label="胸围 (cm)">
                        <InputNumber
                          style={{ width: "100%" }}
                          value={personFit.garmentBustCm}
                          onChange={(v) => patchFit({ garmentBustCm: v ?? undefined })}
                        />
                      </Form.Item>
                      <Form.Item label="腰围 (cm)">
                        <InputNumber
                          style={{ width: "100%" }}
                          value={personFit.garmentWaistCm}
                          onChange={(v) => patchFit({ garmentWaistCm: v ?? undefined })}
                        />
                      </Form.Item>
                      <Form.Item label="袖长 (cm)">
                        <InputNumber
                          style={{ width: "100%" }}
                          value={personFit.sleeveLengthCm}
                          onChange={(v) => patchFit({ sleeveLengthCm: v ?? undefined })}
                        />
                      </Form.Item>
                    </div>
                    <Form.Item label="推算标准">
                      <Select
                        value={personFit.sizeStandard || "GB/T 1335.2-2008"}
                        onChange={(v) => patchFit({ sizeStandard: v })}
                        options={[
                          { value: "GB/T 1335.2-2008", label: "GB/T 1335.2-2008（中国女装）" },
                          { value: "GB/T 1335.1-2008", label: "GB/T 1335.1-2008（中国男装）" },
                          { value: "INTL", label: "国际标准码（INTL）" },
                        ]}
                      />
                    </Form.Item>
                    {liveSizeChart && (
                      <div className="dst-size-preview-wrap">
                        <table className="dst-size-table">
                          <thead>
                            <tr>
                              {liveSizeChart.columns.map((c) => (
                                <th key={c}>{c}</th>
                              ))}
                            </tr>
                          </thead>
                          <tbody>
                            {liveSizeChart.rows.map((r) => (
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
                  </Form>
                ),
              },
              {
                key: "brand-adv",
                label: "品牌资产 & 高级模型设置",
                children: (
                  <Form layout="vertical" size="small">
                    <div className="dst-form-row">
                      <Form.Item label="项目名称">
                        <Input
                          value={draft.name}
                          onChange={(e) => patch({ name: e.target.value })}
                        />
                      </Form.Item>
                      <Form.Item label="品类 / 主色">
                        <Input
                          value={draft.product?.category}
                          placeholder="如：连衣裙"
                          onChange={(e) =>
                            patch({ product: { ...draft.product, category: e.target.value } })
                          }
                        />
                      </Form.Item>
                    </div>
                    <div className="dst-form-row">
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
                          placeholder="东方 / 极简 / 雅致"
                          onChange={(e) =>
                            patch({ brand: { ...draft.brand, tone: e.target.value } })
                          }
                        />
                      </Form.Item>
                    </div>
                    <Form.Item label="品牌广告语（Slogan）">
                      <Input
                        value={draft.brand?.slogan}
                        onChange={(e) =>
                          patch({ brand: { ...draft.brand, slogan: e.target.value } })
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
                    <div className="dst-form-row">
                      <Form.Item label="图像模型">
                        <Select
                          value={draft.imageModelId}
                          onChange={(imageModelId) => patch({ imageModelId })}
                          options={
                            Array.isArray(imageModels)
                              ? imageModels.map((m: Item, i: number) => ({
                                  value: m.id,
                                  label: `${m.label || m.name || m.model || m.id || `图像模型 ${i + 1}`}${m.configured ? "" : " · 未配置"}`,
                                }))
                              : []
                          }
                        />
                      </Form.Item>
                      <Form.Item label="溢出排版策略">
                        <Select
                          value={editorial.overflowMode || "expand"}
                          onChange={(v) => patchEditorial({ overflowMode: v })}
                          options={[
                            { value: "expand", label: "模式A · 弹性扩页保留白" },
                            { value: "lock", label: "模式B · 严格锁页精简字" },
                          ]}
                        />
                      </Form.Item>
                    </div>
                    <div className="dst-form-row" style={{ alignItems: "center" }}>
                      <Form.Item label="单阶段并发上限 M">
                        <InputNumber
                          min={1}
                          max={20}
                          style={{ width: "100%" }}
                          value={batchSize}
                          onChange={(v) => patchEditorial({ stageBatchSize: v || 10 })}
                        />
                      </Form.Item>
                      <Form.Item label="启用单图强指令前缀">
                        <Switch
                          checked={editorial.promptPrefixEnabled !== false}
                          onChange={(v) => patchEditorial({ promptPrefixEnabled: v })}
                        />
                      </Form.Item>
                    </div>
                    <Form.Item label="制作方式">
                      <Select
                        value={draft.mode}
                        onChange={(mode) => patch({ mode })}
                        options={[
                          { value: "autonomous", label: "自动策划" },
                          { value: "template_clone", label: "参考图片结构克隆" },
                        ]}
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
                  </Form>
                ),
              },
            ]}
          />
        </section>
      </div>
    </>
  );
});
