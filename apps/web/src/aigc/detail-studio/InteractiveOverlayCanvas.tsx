/**
 * 电商详情页 · 固定底图「原图直接点选编辑」画布
 * - 底图严格固定（禁止拖拽与误选）
 * - 原图识别出的元素（source === "detected"）未改动时渲染为无损透明热区，100% 保留原图像素
 * - 单击选中、拖拽移动、右侧手柄调宽、双击就地改字、删除（原位自动羽化擦除）
 * - 支持「框选局部改字」模式：在任意区域拖出矩形，通过离屏 canvas 采样四周背景中位色自动无痕擦除
 */
import { memo, useCallback, useEffect, useRef, useState } from "react";
import { CloseOutlined, UndoOutlined } from "@ant-design/icons";
import { assetUrl, type Item } from "../api";
import {
  DETAIL_OVERLAY_THEME_TOKENS,
  OVERLAY_FONT_STACKS,
  OVERLAY_ROLE_LABELS,
  fitElementBoxForText,
  isDetectedElementDirty,
  isElementEquivalentToOriginal,
  type DetailOverlayElement,
  type DetailOverlayOrigBox,
} from "../../../../../packages/aigc-engine/vendor/shared/detail-overlay-layout.mjs";

export interface InteractiveOverlayCanvasProps {
  module: Item;
  project?: Item;
  baseImageUrl: string;
  theme: string;
  editable: boolean;
  isSelectedModule: boolean;
  selectedElementId: string;
  marqueeMode?: boolean;
  onFinishMarquee?: () => void;
  onSelectModule: () => void;
  onSelectElement: (elementId: string) => void;
  onChangeElements: (next: DetailOverlayElement[]) => void;
  onCommitChange?: (next: DetailOverlayElement[]) => void;
}

const clamp = (val: number, min: number, max: number) =>
  Math.max(min, Math.min(max, Math.round(val * 100) / 100));

function median(vals: number[], fb: number): number {
  if (!vals.length) return fb;
  vals.sort((a, b) => a - b);
  return vals[Math.floor(vals.length / 2)];
}

/** 从底图 <img> 采样指定百分比框四周外缘像素中位数作为擦除背景色（跨域失败回退主题底色）。 */
export function sampleEraseBgFromImg(
  img: HTMLImageElement | null,
  box: DetailOverlayOrigBox,
  fallbackHex: string,
): { eraseBg: string; textColor: string } {
  const toHex = (n: number) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, "0");
  const contrastFor = (hex: string) => {
    const m = /^#([0-9a-fA-F]{6})$/.exec(hex);
    if (!m) return "#24211E";
    const luma =
      0.299 * parseInt(m[1].slice(0, 2), 16) +
      0.587 * parseInt(m[1].slice(2, 4), 16) +
      0.114 * parseInt(m[1].slice(4, 6), 16);
    return luma < 140 ? "#F8FAFC" : "#24211E";
  };
  if (!img || !img.naturalWidth || !img.naturalHeight) {
    return { eraseBg: fallbackHex, textColor: contrastFor(fallbackHex) };
  }
  try {
    const maxW = 600;
    const scale = Math.min(1, maxW / img.naturalWidth);
    const w = Math.max(16, Math.round(img.naturalWidth * scale));
    const h = Math.max(16, Math.round(img.naturalHeight * scale));
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d");
    if (!ctx) return { eraseBg: fallbackHex, textColor: contrastFor(fallbackHex) };
    ctx.drawImage(img, 0, 0, w, h);
    const x0 = Math.max(0, Math.min(w - 1, Math.round((box.x / 100) * w)));
    const y0 = Math.max(0, Math.min(h - 1, Math.round((box.y / 100) * h)));
    const x1 = Math.max(x0 + 1, Math.min(w, Math.round(((box.x + box.width) / 100) * w)));
    const y1 = Math.max(y0 + 1, Math.min(h, Math.round(((box.y + box.height) / 100) * h)));
    const pad = Math.max(3, Math.round(Math.min(w, h) * 0.012));
    const sx = Math.max(0, x0 - pad);
    const sy = Math.max(0, y0 - pad);
    const sw = Math.min(w - sx, x1 - x0 + pad * 2);
    const sh = Math.min(h - sy, y1 - y0 + pad * 2);
    const pixels = ctx.getImageData(sx, sy, sw, sh).data;
    const rs: number[] = [];
    const gs: number[] = [];
    const bs: number[] = [];
    for (let ly = 0; ly < sh; ly++) {
      for (let lx = 0; lx < sw; lx++) {
        const isEdge = lx < pad || lx >= sw - pad || ly < pad || ly >= sh - pad;
        if (!isEdge) continue;
        const idx = (ly * sw + lx) * 4;
        rs.push(pixels[idx]);
        gs.push(pixels[idx + 1]);
        bs.push(pixels[idx + 2]);
      }
    }
    if (!rs.length) return { eraseBg: fallbackHex, textColor: contrastFor(fallbackHex) };
    const hex = `#${toHex(median(rs, 244))}${toHex(median(gs, 241))}${toHex(median(bs, 236))}`.toUpperCase();
    return { eraseBg: hex, textColor: contrastFor(hex) };
  } catch {
    return { eraseBg: fallbackHex, textColor: contrastFor(fallbackHex) };
  }
}

export const InteractiveOverlayCanvas = memo(function InteractiveOverlayCanvas({
  module,
  baseImageUrl,
  theme,
  editable,
  isSelectedModule,
  selectedElementId,
  marqueeMode = false,
  onFinishMarquee,
  onSelectModule,
  onSelectElement,
  onChangeElements,
  onCommitChange,
}: InteractiveOverlayCanvasProps) {
  const stageRef = useRef<HTMLDivElement | null>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);
  const inlineEditorRef = useRef<HTMLTextAreaElement | null>(null);
  const [stageWidth, setStageWidth] = useState(392);
  const [editingId, setEditingId] = useState("");
  const [draftText, setDraftText] = useState("");
  const [showCenterGuide, setShowCenterGuide] = useState(false);
  const [marqueeRect, setMarqueeRect] = useState<DetailOverlayOrigBox | null>(null);
  // 拖拽/调宽期间使用组件内部瞬时状态实现 60fps 局部重绘，松手后再一次性提交父级
  const [liveElements, setLiveElements] = useState<DetailOverlayElement[] | null>(null);

  // 绝不凭空叠默认文字：仅渲染图中已识别或用户框选/保留的 elements
  const propElements: DetailOverlayElement[] = Array.isArray(module.overlay?.elements)
    ? module.overlay.elements
    : [];
  const elements = liveElements ?? propElements;
  const tokens =
    DETAIL_OVERLAY_THEME_TOKENS[theme] ||
    DETAIL_OVERLAY_THEME_TOKENS.morandi_orient;
  const scale = stageWidth / 1200;

  const measureStageWidth = useCallback(() => {
    const w = stageRef.current?.getBoundingClientRect().width;
    if (w && w > 40) setStageWidth(w);
  }, []);

  // 挂载即测一次画布宽度，选中屏再挂载 ResizeObserver，兼顾多屏精度与滚动性能
  useEffect(() => {
    measureStageWidth();
    if (!isSelectedModule) return;
    const node = stageRef.current;
    if (!node || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measureStageWidth);
    ro.observe(node);
    return () => ro.disconnect();
  }, [isSelectedModule, measureStageWidth]);

  // 行内编辑自适应高度，避免 textarea 内部滚动裁掉前半句文字
  useEffect(() => {
    if (!editingId) return;
    const ta = inlineEditorRef.current;
    if (!ta) return;
    ta.style.height = "auto";
    ta.style.height = `${ta.scrollHeight}px`;
  }, [editingId, draftText, stageWidth]);

  useEffect(() => {
    if (!isSelectedModule && editingId) setEditingId("");
  }, [isSelectedModule, editingId]);

  const applyAndCommit = (next: DetailOverlayElement[]) => {
    onChangeElements(next);
    onCommitChange?.(next);
  };

  const dragRef = useRef<{
    mode: "move" | "resize";
    elId: string;
    startX: number;
    startY: number;
    origX: number;
    origY: number;
    origW: number;
    rectW: number;
    rectH: number;
    moved: boolean;
    latest: DetailOverlayElement[];
  } | null>(null);

  const marqueeStartRef = useRef<{
    startX: number;
    startY: number;
    rectW: number;
    rectH: number;
    rectLeft: number;
    rectTop: number;
    current: DetailOverlayOrigBox | null;
  } | null>(null);

  const commitInlineEdit = (el: DetailOverlayElement) => {
    const nextText = draftText;
    setEditingId("");
    const fitted = fitElementBoxForText(el, nextText);
    const nextList = elements.map((item) => {
      if (item.id !== el.id) return item;
      const candidate: DetailOverlayElement = {
        ...item,
        text: nextText,
        x: fitted.x,
        width: fitted.width,
        ...(fitted.fontSize !== undefined ? { fontSize: fitted.fontSize } : {}),
      };
      if (isElementEquivalentToOriginal(candidate)) {
        return {
          ...candidate,
          x: item.origBox ? item.origBox.x : candidate.x,
          y: item.origBox ? item.origBox.y : candidate.y,
          width: item.origBox ? item.origBox.width : candidate.width,
          height: item.origBox ? item.origBox.height : candidate.height,
          modified: false,
        };
      }
      const textChanged = nextText !== String(item.origText ?? item.text ?? "");
      return {
        ...candidate,
        modified: item.source === "detected" ? Boolean(item.modified || textChanged) : item.modified,
      };
    });
    applyAndCommit(nextList);
  };

  const restoreElement = (el: DetailOverlayElement) => {
    const nextList = elements.map((item) =>
      item.id === el.id
        ? {
            ...item,
            text: item.origText ?? item.text,
            x: item.origBox ? item.origBox.x : item.x,
            y: item.origBox ? item.origBox.y : item.y,
            width: item.origBox ? item.origBox.width : item.width,
            height: item.origBox ? item.origBox.height : item.height,
            modified: false,
            deleted: false,
            visible: true,
          }
        : item,
    );
    applyAndCommit(nextList);
  };

  const removeOrEraseElement = (el: DetailOverlayElement) => {
    const nextList = el.origBox
      ? elements.map((item) =>
          item.id === el.id ? { ...item, deleted: true, visible: false } : item,
        )
      : elements.filter((item) => item.id !== el.id);
    applyAndCommit(nextList);
    onSelectElement("");
  };

  const startPointerDrag = (
    e: React.PointerEvent,
    el: DetailOverlayElement,
    mode: "move" | "resize",
  ) => {
    if (!editable || marqueeMode || editingId === el.id || e.button !== 0) return;
    e.stopPropagation();
    const rect = stageRef.current?.getBoundingClientRect();
    if (!rect || rect.width < 20 || rect.height < 20) return;
    onSelectModule();
    onSelectElement(el.id);
    dragRef.current = {
      mode,
      elId: el.id,
      startX: e.clientX,
      startY: e.clientY,
      origX: Number(el.x || 0),
      origY: Number(el.y || 0),
      origW: Number(el.width ?? (el.kind === "logo" ? 18 : el.kind === "badge" ? 28 : 60)),
      rectW: rect.width,
      rectH: rect.height,
      moved: false,
      latest: elements,
    };
    (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
  };

  const handlePointerMove = (e: React.PointerEvent) => {
    const drag = dragRef.current;
    if (!drag) return;
    e.stopPropagation();
    const dx = e.clientX - drag.startX;
    const dy = e.clientY - drag.startY;
    if (!drag.moved && Math.hypot(dx, dy) < 3) return;
    drag.moved = true;
    const dxPct = (dx / drag.rectW) * 100;
    const dyPct = (dy / drag.rectH) * 100;
    let snappedCenter = false;
    const next = drag.latest.map((item) => {
      if (item.id !== drag.elId) return item;
      if (drag.mode === "resize") {
        return {
          ...item,
          width: clamp(drag.origW + dxPct, 4, 96),
          modified: true,
        };
      }
      let nextX = clamp(drag.origX + dxPct, 0, 96);
      const nextY = clamp(drag.origY + dyPct, 0, 96);
      const elW = Number(item.width ?? 40);
      const center = nextX + elW / 2;
      if (Math.abs(center - 50) <= 1.2) {
        nextX = clamp(50 - elW / 2, 0, 96);
        snappedCenter = true;
      }
      return { ...item, x: nextX, y: nextY, modified: true };
    });
    drag.latest = next;
    setShowCenterGuide(snappedCenter);
    setLiveElements(next);
  };

  const handlePointerUp = (e: React.PointerEvent) => {
    const drag = dragRef.current;
    if (!drag) return;
    e.stopPropagation();
    (e.currentTarget as HTMLElement).releasePointerCapture?.(e.pointerId);
    dragRef.current = null;
    setShowCenterGuide(false);
    setLiveElements(null);
    if (drag.moved) {
      applyAndCommit(drag.latest);
    }
  };

  // 框选局部改字模式指针事件
  const handleStagePointerDown = (e: React.PointerEvent) => {
    if (!marqueeMode || !editable || e.button !== 0) return;
    e.stopPropagation();
    const rect = stageRef.current?.getBoundingClientRect();
    if (!rect || rect.width < 20 || rect.height < 20) return;
    onSelectModule();
    marqueeStartRef.current = {
      startX: e.clientX,
      startY: e.clientY,
      rectW: rect.width,
      rectH: rect.height,
      rectLeft: rect.left,
      rectTop: rect.top,
      current: null,
    };
    (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
  };

  const handleStagePointerMove = (e: React.PointerEvent) => {
    const m = marqueeStartRef.current;
    if (!m) return;
    e.stopPropagation();
    const x1 = clamp(((Math.min(m.startX, e.clientX) - m.rectLeft) / m.rectW) * 100, 0, 98);
    const y1 = clamp(((Math.min(m.startY, e.clientY) - m.rectTop) / m.rectH) * 100, 0, 98);
    const x2 = clamp(((Math.max(m.startX, e.clientX) - m.rectLeft) / m.rectW) * 100, 0, 100);
    const y2 = clamp(((Math.max(m.startY, e.clientY) - m.rectTop) / m.rectH) * 100, 0, 100);
    const box: DetailOverlayOrigBox = {
      x: x1,
      y: y1,
      width: Math.max(1, clamp(x2 - x1, 1, 100 - x1)),
      height: Math.max(1, clamp(y2 - y1, 1, 100 - y1)),
    };
    m.current = box;
    setMarqueeRect(box);
  };

  const handleStagePointerUp = (e: React.PointerEvent) => {
    const m = marqueeStartRef.current;
    if (!m) return;
    e.stopPropagation();
    (e.currentTarget as HTMLElement).releasePointerCapture?.(e.pointerId);
    marqueeStartRef.current = null;
    const box = m.current;
    setMarqueeRect(null);
    if (!box || box.width < 3 || box.height < 1.5) return;

    const { eraseBg, textColor } = sampleEraseBgFromImg(imgRef.current, box, tokens.canvasBg);
    const estHeightPx = ((box.height / 100) * (imgRef.current?.naturalHeight || 1600)) / 1.45;
    const fontSize = Math.round(Math.max(16, Math.min(96, estHeightPx * (1200 / (imgRef.current?.naturalWidth || 1200)))));
    const id = `box-${Date.now().toString(36).slice(-5)}`;
    const newEl: DetailOverlayElement = {
      id,
      kind: "text",
      role: "custom",
      source: "detected",
      label: "框选改字",
      text: "",
      origText: "",
      x: box.x,
      y: box.y,
      width: box.width,
      height: box.height,
      origBox: box,
      eraseBg,
      modified: true,
      deleted: false,
      fontSize,
      fontWeight: "500",
      color: textColor,
      align: "left",
      letterSpacing: 0,
      visible: true,
    };
    const next = [...elements, newEl];
    onChangeElements(next);
    onSelectElement(id);
    setDraftText("");
    setEditingId(id);
    onFinishMarquee?.();
  };

  const handleKeyDown = (e: React.KeyboardEvent, el: DetailOverlayElement) => {
    if (!editable || editingId === el.id) return;
    const step = e.shiftKey ? 2 : 0.5;
    if (["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(e.key)) {
      e.preventDefault();
      e.stopPropagation();
      const next = elements.map((item) => {
        if (item.id !== el.id) return item;
        if (e.key === "ArrowLeft") return { ...item, x: clamp(item.x - step, 0, 96), modified: true };
        if (e.key === "ArrowRight") return { ...item, x: clamp(item.x + step, 0, 96), modified: true };
        if (e.key === "ArrowUp") return { ...item, y: clamp(item.y - step, 0, 96), modified: true };
        return { ...item, y: clamp(item.y + step, 0, 96), modified: true };
      });
      applyAndCommit(next);
    } else if (e.key === "Delete" || e.key === "Backspace") {
      e.preventDefault();
      e.stopPropagation();
      removeOrEraseElement(el);
    }
  };

  return (
    <div
      ref={stageRef}
      className={`dst-overlay-stage${isSelectedModule ? " is-active-module" : ""}${marqueeMode && editable ? " is-marquee-mode" : ""}`}
      onPointerDown={handleStagePointerDown}
      onPointerMove={handleStagePointerMove}
      onPointerUp={handleStagePointerUp}
      onPointerCancel={handleStagePointerUp}
      onClick={(e) => {
        if (marqueeMode) return;
        e.stopPropagation();
        onSelectModule();
        onSelectElement("");
      }}
    >
      {/* 底图固定层：禁止拖拽与误选 */}
      <img
        ref={imgRef}
        src={baseImageUrl}
        alt={module.name || "详情屏底图"}
        className="dst-overlay-base-img"
        draggable={false}
        decoding="async"
        onLoad={measureStageWidth}
      />

      {showCenterGuide && <div className="dst-overlay-guide" aria-hidden="true" />}

      {/* 框选预览矩形 */}
      {marqueeRect && (
        <div
          className="dst-overlay-marquee"
          style={{
            left: `${marqueeRect.x}%`,
            top: `${marqueeRect.y}%`,
            width: `${marqueeRect.width}%`,
            height: `${marqueeRect.height}%`,
          }}
        />
      )}

      {editable && module.overlay?.enabled !== false && (
        <div className="dst-overlay-layer">
          {/* 第一层：原位羽化擦除补丁（仅对已改动/删除且未设为透明的 origBox 元素渲染，0ms 盖掉原图旧像素） */}
          {elements.map((el) => {
            if (!el?.origBox || !isDetectedElementDirty(el) || el.eraseBg === "transparent") return null;
            return (
              <div
                key={`erase-${el.id}`}
                className="dst-overlay-erase-patch"
                aria-hidden="true"
                style={{
                  left: `${Math.max(0, el.origBox.x - 0.5)}%`,
                  top: `${Math.max(0, el.origBox.y - 0.35)}%`,
                  width: `${Math.min(100, el.origBox.width + 1.0)}%`,
                  height: `${Math.min(100, el.origBox.height + 0.7)}%`,
                  background: el.eraseBg || tokens.canvasBg,
                  boxShadow: `0 0 3px 1.5px ${el.eraseBg || tokens.canvasBg}`,
                }}
              />
            );
          })}

          {/* 第二层：无损透明热区（未改动 detected）或已编辑新文字元素 */}
          {elements.map((el) => {
            if (!el || el.deleted === true || el.visible === false) return null;
            const isPristineDetected = el.source === "detected" && !el.modified;
            const selected = isSelectedModule && selectedElementId === el.id;
            const isEditing = selected && editingId === el.id;
            const letterPx = Number(el.letterSpacing || 0) * scale;
            const fontStack =
              el.fontFamily === "serif" ? OVERLAY_FONT_STACKS.serif : OVERLAY_FONT_STACKS.sans;
            const liveBox = isEditing ? fitElementBoxForText(el, draftText) : null;
            const rawFontSize = liveBox?.fontSize ?? Number(el.fontSize || 32);
            const fontPx = Math.max(8, Math.round(rawFontSize * scale * 100) / 100);
            const renderX = liveBox ? liveBox.x : el.x;
            const renderW =
              liveBox
                ? liveBox.width
                : el.width ?? (el.kind === "logo" ? 18 : el.kind === "badge" ? 28 : 60);
            const isSingleLineCentered =
              !isPristineDetected &&
              !isEditing &&
              el.kind === "text" &&
              Boolean(el.height) &&
              !String(el.text || "").includes("\n");
            const roleLabel =
              el.label || (el.role && OVERLAY_ROLE_LABELS[el.role]) || "元素";

            return (
              <div
                key={el.id}
                role="button"
                tabIndex={0}
                aria-label={`${roleLabel}，单击选中、双击改字、拖拽移动`}
                className={`dst-overlay-el${selected ? " is-selected" : ""}${isPristineDetected ? " is-pristine" : ""}${el.kind === "badge" ? " is-badge" : ""}`}
                style={{
                  left: `${renderX}%`,
                  top: `${el.y}%`,
                  width: `${renderW}%`,
                  ...(isPristineDetected && el.height ? { height: `${el.height}%` } : {}),
                  ...(isSingleLineCentered
                    ? {
                        minHeight: `${el.height}%`,
                        display: "flex",
                        alignItems: "center",
                      }
                    : {}),
                  fontFamily: fontStack,
                  textAlign: el.align || "left",
                }}
                onPointerDown={(e) => startPointerDrag(e, el, "move")}
                onPointerMove={handlePointerMove}
                onPointerUp={handlePointerUp}
                onPointerCancel={handlePointerUp}
                onClick={(e) => {
                  if (marqueeMode) return;
                  e.stopPropagation();
                  onSelectModule();
                  onSelectElement(el.id);
                }}
                onDoubleClick={(e) => {
                  if (marqueeMode || el.kind === "logo") return;
                  e.stopPropagation();
                  onSelectModule();
                  onSelectElement(el.id);
                  setDraftText(String(el.text || ""));
                  setEditingId(el.id);
                }}
                onKeyDown={(e) => handleKeyDown(e, el)}
              >
                {selected && !isEditing && (
                  <div className="dst-overlay-toolbar" onPointerDown={(e) => e.stopPropagation()}>
                    <span>{roleLabel}</span>
                    {el.source === "detected" && el.modified && (
                      <button
                        type="button"
                        title="还原原图"
                        onClick={(e) => {
                          e.stopPropagation();
                          restoreElement(el);
                        }}
                      >
                        <UndoOutlined />
                      </button>
                    )}
                    <button
                      type="button"
                      title={el.origBox ? "擦除删除" : "移除"}
                      onClick={(e) => {
                        e.stopPropagation();
                        removeOrEraseElement(el);
                      }}
                    >
                      <CloseOutlined />
                    </button>
                  </div>
                )}

                {isPristineDetected && !isEditing ? (
                  <span className="dst-overlay-pristine-hit" />
                ) : el.kind === "logo" && el.assetId ? (
                  <img
                    src={assetUrl(el.assetId)}
                    alt="品牌 LOGO"
                    className="dst-overlay-logo-img"
                    draggable={false}
                  />
                ) : isEditing ? (
                  <textarea
                    ref={inlineEditorRef}
                    autoFocus
                    className="dst-overlay-inline-editor"
                    value={draftText}
                    placeholder="输入新文字"
                    rows={Math.max(1, draftText.split("\n").length)}
                    style={{
                      fontFamily: fontStack,
                      fontSize: `${fontPx}px`,
                      fontWeight: el.fontWeight || "500",
                      color: el.color || (el.kind === "badge" ? tokens.accentText : tokens.textPrimary),
                      letterSpacing: `${letterPx}px`,
                      textAlign: el.align || "left",
                      background:
                        el.kind === "badge"
                          ? el.bgColor || tokens.accent
                          : el.eraseBg === "transparent"
                            ? "transparent"
                            : el.bgColor || el.eraseBg || "rgba(15, 23, 42, 0.45)",
                    }}
                    onClick={(e) => e.stopPropagation()}
                    onChange={(e) => setDraftText(e.target.value)}
                    onBlur={() => commitInlineEdit(el)}
                    onKeyDown={(e) => {
                      e.stopPropagation();
                      if (e.key === "Escape") {
                        setEditingId("");
                      } else if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
                        commitInlineEdit(el);
                      }
                    }}
                  />
                ) : el.kind === "badge" ? (
                  <span
                    className="dst-overlay-badge-pill"
                    style={{
                      fontSize: `${fontPx}px`,
                      fontWeight: el.fontWeight || "500",
                      color: el.color || tokens.accentText,
                      background: el.bgColor || tokens.accent,
                      letterSpacing: `${letterPx}px`,
                    }}
                  >
                    {el.text || "角标"}
                  </span>
                ) : (
                  <div
                    className="dst-overlay-text-box"
                    style={{
                      fontFamily: fontStack,
                      fontSize: `${fontPx}px`,
                      fontWeight: el.fontWeight || (el.role === "headline" ? "600" : "500"),
                      color: el.color || tokens.textPrimary,
                      background: el.bgColor || "transparent",
                      letterSpacing: `${letterPx}px`,
                      padding: el.bgColor ? `${Math.max(2, Math.round(10 * scale))}px` : undefined,
                      borderRadius: el.bgColor ? `${Math.max(3, Math.round(8 * scale))}px` : undefined,
                    }}
                  >
                    {el.text}
                  </div>
                )}

                {selected && !isEditing && (
                  <span
                    className="dst-overlay-resize-handle"
                    title="拖拽调整宽度"
                    onPointerDown={(e) => startPointerDrag(e, el, "resize")}
                    onPointerMove={handlePointerMove}
                    onPointerUp={handlePointerUp}
                  />
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
});
