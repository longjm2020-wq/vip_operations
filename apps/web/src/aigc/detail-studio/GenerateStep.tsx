/**
 * 电商详情页高定工作室 · 第 2 步：分镜生图 & 高定提示词工作台
 * - 顶部可折叠「高定策划锚点总览卡」，支持一键复制/下载全套《策划总览 + 分阶段独立提示词.md》
 * - 两步出图引导条：① 先生成产品解析图 (16:9) 锁死细节 → ② 批量生成其余全部页面
 * - 三栏分镜工作台：左分组列表 · 中高清预览与参考图映射 · 右单屏 7 段式独立提示词检查器
 */
import { useEffect, useMemo, useRef, useState } from "react";
import {
  Alert,
  Button,
  Checkbox,
  Collapse,
  Empty,
  Input,
  Progress,
  Segmented,
  Select,
  Space,
  Spin,
  Tag,
  Tooltip,
} from "antd";
import {
  CheckCircleFilled,
  CopyOutlined,
  DownloadOutlined,
  ExpandOutlined,
  HolderOutlined,
  LockOutlined,
  ReloadOutlined,
  SunOutlined,
  ThunderboltOutlined,
} from "@ant-design/icons";
import { assetPreviewUrl, assetUrl, stateText, type Item } from "../api";
import {
  FLATLAY_SLOT_CONFIG,
  PURE_DATA_TYPES,
  QUICK_TWEAK_CHIPS,
  RUNNING_STATUSES,
  activeRawAssetForModule,
  doneJobsForModule,
  latestJobForModule,
  type EditorialPackPayload,
} from "./types";

export interface GenerateStepProps {
  draft: Item;
  modules: Item[];
  outputs: Item[];
  selectedModule?: Item;
  setSelectedModuleId: (id: string) => void;
  patchModule: (id: string, updater: (m: Item) => Item) => void;
  reorderModules: (sourceId: string, targetId: string) => void;
  isModelRetouch: boolean;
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
  runAction: (action: string, input?: Item, successText?: string) => Promise<unknown>;
  onSuccess: (msg: string) => void;
  onError: (msg: string) => void;
}

export function GenerateStep(props: GenerateStepProps) {
  const {
    draft,
    modules,
    outputs,
    selectedModule,
    setSelectedModuleId,
    patchModule,
    reorderModules,
    isModelRetouch,
    imageModelConfigured,
    stats,
    busy,
    compiled,
    setCompiled,
    editorialPack,
    loadEditorialPack,
    runAction,
    onSuccess,
    onError,
  } = props;

  const [packBusy, setPackBusy] = useState(false);
  const [loadedAssetId, setLoadedAssetId] = useState<string>("");
  const [viewLayout, setViewLayout] = useState<"focus" | "overview">("focus");
  const [draggingId, setDraggingId] = useState<string>("");
  const [dragOverId, setDragOverId] = useState<string>("");
  const preloadedIdsRef = useRef<Set<string>>(new Set());

  const parseSheetModule = useMemo(
    () => modules.find((m) => m.type === "parse_sheet"),
    [modules],
  );
  const parseSheetJob = parseSheetModule
    ? latestJobForModule(outputs, parseSheetModule.id)
    : undefined;
  const parseSheetDoneId =
    parseSheetJob?.status === "done" ? parseSheetJob.outputAssetId : undefined;

  const selectedJob = selectedModule
    ? latestJobForModule(outputs, selectedModule.id)
    : undefined;
  const selectedRawAsset = activeRawAssetForModule(selectedModule, outputs);
  const moduleHistory = useMemo(
    () => (selectedModule ? doneJobsForModule(outputs, selectedModule.id) : []),
    [outputs, selectedModule],
  );
  const styleAnchorId = String(draft.editorialConfig?.styleAnchorAssetId || "");
  const isCurrentStyleAnchor = Boolean(selectedRawAsset && styleAnchorId === selectedRawAsset);

  const isPreviewLoading = Boolean(selectedRawAsset && loadedAssetId !== selectedRawAsset);

  // 智能后台预加载：优先预热当前选中屏前后 3 屏，其余已完成分镜按并发上限 3 静默预热缓存
  useEffect(() => {
    const orderedIds: string[] = [];
    const curIdx = selectedModule
      ? modules.findIndex((m) => m.id === selectedModule.id)
      : -1;
    const doneByModule = modules.map((m) => {
      const job = latestJobForModule(outputs, m.id);
      return job?.status === "done" && job.outputAssetId
        ? String(job.outputAssetId)
        : "";
    });
    const pushIfNew = (id: string) => {
      if (id && !orderedIds.includes(id) && !preloadedIdsRef.current.has(id)) {
        orderedIds.push(id);
      }
    };
    if (curIdx >= 0) {
      for (let offset = 1; offset <= 3; offset++) {
        if (curIdx + offset < doneByModule.length) pushIfNew(doneByModule[curIdx + offset]);
        if (curIdx - offset >= 0) pushIfNew(doneByModule[curIdx - offset]);
      }
    }
    for (const id of doneByModule) pushIfNew(id);
    if (!orderedIds.length) return;

    let cancelled = false;
    let cursor = 0;
    const concurrency = 3;
    const pump = () => {
      if (cancelled) return;
      const id = orderedIds[cursor++];
      if (!id) return;
      preloadedIdsRef.current.add(id);
      const img = new Image();
      img.decoding = "async";
      img.onload = () => pump();
      img.onerror = () => pump();
      img.src = assetPreviewUrl(id);
    };
    for (let i = 0; i < Math.min(concurrency, orderedIds.length); i++) {
      pump();
    }
    return () => {
      cancelled = true;
    };
  }, [modules, outputs, selectedModule?.id]);

  // 在前端实时匹配当前屏在 compiled / editorialPack 中的独立提示词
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

  const groupedModules = useMemo(() => {
    const parse = modules.filter((m) => m.type === "parse_sheet");
    const main = modules.filter(
      (m) => m.type !== "parse_sheet" && (m.id.startsWith("MAIN-") || m.type === "main"),
    );
    const detail = modules.filter(
      (m) => m.type !== "parse_sheet" && !(m.id.startsWith("MAIN-") || m.type === "main"),
    );
    return [
      { key: "parse", label: "① 产品解析锚点图", items: parse },
      { key: "detail", label: "② 详情页分镜", items: detail },
      { key: "main", label: "③ 商品主图", items: main },
    ].filter((g) => g.items.length > 0);
  }, [modules]);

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

  const anchorSummary = editorialPack || compiled;

  return (
    <>
      {/* 顶部两步出图引导条（支持一键全托管自动衔接：解析图 → 全套分镜） */}
      {parseSheetModule && (
        <div className={`dst-parse-guide${parseSheetDoneId ? " is-locked" : ""}`}>
          <div className="dst-parse-guide-left">
            {draft.autoPilotPending ? (
              <>
                <Spin size="small" />
                <div>
                  <strong>全托管生成进行中：解析图完成后将自动衔接其余分镜…</strong>
                  <span>你可以放心切去处理其他工作，回来直接查看全套成品。</span>
                </div>
              </>
            ) : parseSheetDoneId ? (
              <>
                <CheckCircleFilled style={{ color: "#22c55e", fontSize: 18 }} />
                <div>
                  <strong>产品解析图已锁死 · {styleAnchorId ? "已启用双锚点（结构 + 光影）" : "自动锚定全套详情页与主图"}</strong>
                  <span>已作为最高优先级参考图注入后续屏；选中最满意的一屏可点击「设为全套光影基准」进一步锁色调。</span>
                </div>
              </>
            ) : (
              <>
                <LockOutlined style={{ color: "var(--app-accent)", fontSize: 18 }} />
                <div>
                  <strong>推荐：点击「一键全托管生成」自动先锁解析图再出全套</strong>
                  <span>系统自动先跑 16:9 解析图剥离杂物并锁死细节，完成后自动无缝衔接并发生成其余分镜。</span>
                </div>
              </>
            )}
          </div>
          <Space size={8} wrap>
            {!parseSheetDoneId && (
              <Button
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
                一键全托管生成
              </Button>
            )}
            <Button
              type={parseSheetDoneId ? "default" : "text"}
              disabled={!imageModelConfigured}
              loading={busy === "generate"}
              onClick={() =>
                void runAction(
                  "generate",
                  { moduleId: parseSheetModule.id },
                  "已提交产品解析图生成任务",
                )
              }
            >
              {parseSheetDoneId ? "重绘解析图" : "仅生成解析图"}
            </Button>
            <Button
              type={parseSheetDoneId ? "primary" : "default"}
              disabled={!imageModelConfigured}
              loading={busy === "generate"}
              onClick={() =>
                void runAction(
                  "generate",
                  {},
                  "已并发提交全套分镜生图队列",
                )
              }
            >
              {parseSheetDoneId ? "批量生成其余全部" : "跳过并全部生成"}
            </Button>
          </Space>
        </div>
      )}

      {/* 可折叠高定策划锚点总览卡 */}
      <Collapse
        ghost
        className="dst-anchor-collapse"
        items={[
          {
            key: "anchors",
            label: (
              <div className="dst-anchor-head">
                <strong>高定策划锚点总览</strong>
                <span>
                  {anchorSummary?.triggers?.length
                    ? `已触发 ${anchorSummary.triggers.length} 项材质/非遗溯源`
                    : "展开查看锁定清单、穿搭防穿模、尺码表与一键导出 MD"}
                </span>
              </div>
            ),
            extra: (
              <Space size={6} onClick={(e) => e.stopPropagation()}>
                <Button
                  size="small"
                  icon={<CopyOutlined />}
                  loading={packBusy}
                  onClick={() => void handleCopyFullPack()}
                >
                  复制全套提示词
                </Button>
                <Button
                  size="small"
                  icon={<DownloadOutlined />}
                  loading={packBusy}
                  onClick={() => void handleDownloadPack()}
                >
                  下载 .md 工作包
                </Button>
              </Space>
            ),
            children: (
              <div className="dst-anchor-body">
                {!editorialPack ? (
                  <div className="dst-anchor-empty">
                    <span>点击刷新即可生成完整的《策划总览 + 分阶段独立提示词》工作包（0 费用）。</span>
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
                          <li><strong>穿搭防穿模：</strong>{editorialPack.anchors.stylingAnchor}</li>
                        )}
                        {editorialPack.hemlineDrop && (
                          <li><strong>衣长落点：</strong>{editorialPack.hemlineDrop.description}</li>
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
              </div>
            ),
          },
        ]}
      />

      <div className="dst-generate-summary">
        <div className="dst-generate-meta">
          <Tag>{isModelRetouch ? "真人实拍精修" : "AI 策划大片"}</Tag>
          <strong>{stats.done} / {stats.total} 屏就绪</strong>
          <span>生成中 {stats.running}</span>
          {stats.failed > 0 && <span style={{ color: "#ef4444" }}>失败 {stats.failed}</span>}
          {stats.dataCards > 0 && <span>含 {stats.dataCards} 屏免 AI 数据卡</span>}
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 260, flexWrap: "wrap" }}>
          <Segmented
            size="small"
            value={viewLayout}
            onChange={(v) => setViewLayout(v as "focus" | "overview")}
            options={[
              { value: "focus", label: "单屏精调" },
              { value: "overview", label: "长图鸟瞰" },
            ]}
          />
          <Progress percent={stats.pct} size="small" style={{ flex: 1, minWidth: 80, margin: 0 }} />
          <Button
            size="small"
            loading={busy === "compile"}
            onClick={() => void runAction("compile")}
          >
            资料检查
          </Button>
          {editorialPack && editorialPack.summary.stageCount > 1 && (
            <Select<number>
              size="small"
              placeholder="按阶段提交"
              style={{ width: 120 }}
              value={undefined}
              options={editorialPack.stages.map((s) => ({
                value: s.stage,
                label: `阶段 ${s.stage}（${s.count}张）`,
              }))}
              onChange={(stage) => {
                if (stage) {
                  void runAction("generate", { stage }, `已提交阶段 ${stage} 生成队列`);
                }
              }}
            />
          )}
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
              ? `检查通过，共 ${compiled.units.length} 个分镜就绪（分 ${compiled.stageCount || 1} 阶段）`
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
      ) : viewLayout === "overview" ? (
        <div className="dst-overview-grid">
          {modules.map((mod) => {
            const aid = activeRawAssetForModule(mod, outputs);
            const isAnchor = Boolean(aid && aid === styleAnchorId);
            const isPureData = draft.renderMode === "layered" && PURE_DATA_TYPES.has(mod.type);
            return (
              <div
                key={mod.id}
                className={`dst-overview-card${mod.enabled === false ? " is-disabled" : ""}${isAnchor ? " is-anchor" : ""}`}
                onClick={() => {
                  setSelectedModuleId(mod.id);
                  setViewLayout("focus");
                }}
              >
                <div className="dst-overview-thumb">
                  {aid ? (
                    <img src={assetPreviewUrl(aid)} alt={mod.name} loading="lazy" decoding="async" />
                  ) : (
                    <div className="dst-overview-empty">
                      {isPureData ? "矢量规格卡（免费渲染）" : "待生成"}
                    </div>
                  )}
                  {isAnchor && <span className="dst-overview-badge">光影基准</span>}
                </div>
                <div className="dst-overview-meta">
                  <strong title={mod.name}>{mod.name}</strong>
                  <Space size={4} onClick={(e) => e.stopPropagation()}>
                    {aid && mod.type !== "parse_sheet" && !PURE_DATA_TYPES.has(mod.type) && (
                      <Tooltip title="设为全套光影基准">
                        <Button
                          size="small"
                          type={isAnchor ? "primary" : "text"}
                          icon={<SunOutlined />}
                          onClick={() =>
                            window.dispatchEvent(
                              new CustomEvent("xuti-detail-style-anchor", {
                                detail: { assetId: isAnchor ? undefined : aid },
                              }),
                            )
                          }
                        />
                      </Tooltip>
                    )}
                    <Tooltip title="重绘此屏">
                      <Button
                        size="small"
                        type="text"
                        icon={<ReloadOutlined />}
                        disabled={!imageModelConfigured || isPureData}
                        onClick={() =>
                          void runAction("generate", { moduleId: mod.id }, `已重新提交 ${mod.name}`)
                        }
                      />
                    </Tooltip>
                  </Space>
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        <div className="dst-workspace-grid-3">
          {/* 左栏：支持拖拽排序的分组分镜列表 */}
          <div className="dst-card" style={{ padding: 10 }}>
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
                        onClick={() => setSelectedModuleId(mod.id)}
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
                        {job?.status === "done" && job.outputAssetId && (
                          <img
                            className="dst-module-mini-thumb"
                            src={assetPreviewUrl(job.outputAssetId)}
                            alt=""
                            loading="lazy"
                            decoding="async"
                          />
                        )}
                        <span className="dst-module-name">{mod.name}</span>
                        <Tooltip title={isPureData ? "矢量数据卡免费渲染" : "单独重绘此屏"}>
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
          </div>

          {/* 中栏：高清预览与本屏参考图角标条 */}
          <div className="dst-canvas-stage">
            {selectedRawAsset ? (
              <div className="dst-stage-img-wrap">
                <img
                  key={selectedRawAsset}
                  src={assetPreviewUrl(selectedRawAsset)}
                  alt={selectedModule?.name || "底图预览"}
                  decoding="async"
                  onLoad={() => setLoadedAssetId(selectedRawAsset)}
                  onError={() => setLoadedAssetId(selectedRawAsset)}
                />
                {isPreviewLoading && (
                  <div className="dst-stage-loading" role="status" aria-live="polite">
                    <Spin size="small" />
                    <span>正在加载预览…</span>
                  </div>
                )}
              </div>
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
                        : selectedModule?.type === "parse_sheet"
                          ? "点击上方「① 先生成解析图」提取三视图与工艺细节锚点"
                          : "点击顶部「一键生成」并发生成全套高定分镜"
                }
              />
            )}

            {selectedModule && !PURE_DATA_TYPES.has(selectedModule.type) && (() => {
              const candidatePool: Array<{ id: string; tag: string }> = isModelRetouch
                ? (draft.assets?.person?.length
                    ? draft.assets.person
                    : draft.assets?.product || []
                  ).map((id: string, idx: number) => ({ id, tag: `图C-${idx + 1}` }))
                : FLATLAY_SLOT_CONFIG.flatMap((slot) =>
                    (draft.flatlayAssets?.[slot.key] || []).map((id: string) => ({
                      id,
                      tag: `图D·${slot.shortLabel}`,
                    })),
                  );
              const bindingKey = isModelRetouch
                ? draft.assets?.person?.length
                  ? "person_asset_ids"
                  : "product_asset_ids"
                : "product_asset_ids";
              const currentBound: string[] =
                selectedModule.asset_bindings?.[bindingKey] || [];
              if (!candidatePool.length && !parseSheetDoneId) return null;
              return (
                <div className="dst-bind-strip">
                  <div className="dst-bind-strip-head">
                    <strong>
                      本屏参考图绑定
                      {parseSheetDoneId && selectedModule.type !== "parse_sheet"
                        ? "（已自动置顶 [产品解析图]）"
                        : ""}
                    </strong>
                    <span>已选 {currentBound.length} 张</span>
                  </div>
                  <div className="dst-bind-thumbs">
                    {parseSheetDoneId && selectedModule.type !== "parse_sheet" && (
                      <div className="dst-bind-thumb is-selected is-locked-anchor">
                        <img src={assetPreviewUrl(parseSheetDoneId)} alt="产品解析图" decoding="async" />
                        <span className="dst-bind-thumb-tag">解析锚点</span>
                      </div>
                    )}
                    {styleAnchorId &&
                      selectedModule.type !== "parse_sheet" &&
                      selectedRawAsset !== styleAnchorId &&
                      styleAnchorId !== parseSheetDoneId && (
                        <div className="dst-bind-thumb is-selected is-locked-anchor">
                          <img src={assetPreviewUrl(styleAnchorId)} alt="光影基准" decoding="async" />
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
                          <img src={assetPreviewUrl(item.id)} alt={item.tag} decoding="async" />
                          <span className="dst-bind-thumb-tag">{item.tag}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              );
            })()}

            {/* 单屏多版本抽卡历史对比条 */}
            {selectedModule && moduleHistory.length > 1 && (
              <div className="dst-history-strip">
                <span className="dst-history-label">版本抽卡（点击切换采用）：</span>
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
                          onSuccess(`已切换「${selectedModule.name}」为版本 v${h.version}`);
                        }}
                      >
                        <img src={assetPreviewUrl(h.outputAssetId)} alt={`v${h.version}`} decoding="async" />
                        <span>v{h.version}{active ? " ✓" : ""}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {selectedModule && (
              <Space wrap>
                {selectedRawAsset && (
                  <>
                    {selectedModule.type !== "parse_sheet" &&
                      !PURE_DATA_TYPES.has(selectedModule.type) && (
                        <Tooltip title="其余分镜自动沿用此屏的色温、影调与光影氛围">
                          <Button
                            type={isCurrentStyleAnchor ? "primary" : "default"}
                            icon={<SunOutlined />}
                            onClick={() => {
                              const nextAnchor = isCurrentStyleAnchor ? undefined : selectedRawAsset;
                              patchModule(selectedModule.id, (m) => m);
                              // 触发顶层更新 editorialConfig.styleAnchorAssetId
                              window.dispatchEvent(
                                new CustomEvent("xuti-detail-style-anchor", {
                                  detail: { assetId: nextAnchor },
                                }),
                              );
                            }}
                          >
                            {isCurrentStyleAnchor ? "已设为光影基准" : "设为光影基准"}
                          </Button>
                        </Tooltip>
                      )}
                    <Button
                      icon={<ExpandOutlined />}
                      href={assetUrl(selectedRawAsset)}
                      target="_blank"
                      rel="noreferrer"
                    >
                      查看高清原图
                    </Button>
                    <Button
                      icon={<DownloadOutlined />}
                      href={assetUrl(selectedRawAsset, true)}
                    >
                      下载原图
                    </Button>
                  </>
                )}
                {selectedModule.type !== "parse_sheet" && (
                  <Button
                    onClick={() =>
                      void runAction(
                        "compose",
                        {
                          moduleId: selectedModule.id,
                          theme: draft.editorialConfig?.visualStylePreset === "morandi_orient" ? "morandi_orient" : "editorial_light",
                          autoRetouch: isModelRetouch,
                        },
                        "已生成当前屏排版预览",
                      )
                    }
                  >
                    免费排版预览
                  </Button>
                )}
                <Button
                  type="primary"
                  disabled={!imageModelConfigured}
                  onClick={() =>
                    void runAction(
                      "generate",
                      { moduleId: selectedModule.id },
                      `已提交重绘 ${selectedModule.name}`,
                    )
                  }
                >
                  {selectedModule.type === "parse_sheet"
                    ? "生成 / 重绘解析图"
                    : isModelRetouch
                      ? "AI 精修当前屏"
                      : "生成 / 重绘当前屏"}
                </Button>
              </Space>
            )}
          </div>

          {/* 右栏：单屏 7 段式高定提示词检查器 */}
          <div className="dst-card dst-prompt-inspector">
            <div className="dst-card-head">
              <h3>{selectedModule?.name || "独立提示词"}</h3>
              <Button
                size="small"
                icon={<CopyOutlined />}
                disabled={!selectedUnit}
                onClick={() =>
                  selectedUnit &&
                  void copyText(
                    selectedUnit.copyable_prompt ||
                      `${selectedUnit.positive_prompt}\n\n【负面提示词】${selectedUnit.negative_prompt}`,
                    `「${selectedModule?.name}」提示词`,
                  )
                }
              >
                复制
              </Button>
            </div>

            {selectedModule && (
              <div className="dst-shot-mini-bar">
                <Select
                  size="small"
                  style={{ width: 96 }}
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
                  style={{ width: 108 }}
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
              </div>
            )}

            {selectedModule && (
              <div className="dst-quick-tweaks" role="group" aria-label="快捷微调">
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
            )}

            {selectedModule && (
              <Input.TextArea
                rows={2}
                placeholder="补充本屏个性化指令（或直接点上方微调胶囊）"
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
                style={{ marginBottom: 10 }}
              />
            )}

            {selectedUnit ? (
              <pre className="dst-prompt-pre">
                {selectedUnit.copyable_prompt ||
                  `${selectedUnit.positive_prompt}\n\n【负面提示词】${selectedUnit.negative_prompt}`}
              </pre>
            ) : (
              <div className="dst-anchor-empty">
                <span>点击刷新加载本屏完整 7 段式高定提示词。</span>
                <Button
                  size="small"
                  loading={busy === "editorial-pack"}
                  onClick={() => void loadEditorialPack()}
                >
                  生成提示词预览
                </Button>
              </div>
            )}
          </div>
        </div>
      )}
    </>
  );
}
