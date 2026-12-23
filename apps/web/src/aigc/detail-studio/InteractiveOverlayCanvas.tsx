/**
 * 电商详情页 · 固定底图可视化矢量元素编辑画布
 * - 底图严格固定（不可拖拽/不可误选）
 * - 支持单击选中元素、Pointer 拖拽自由移动位置（含中线自动吸附参考线）
 * - 支持双击文本/角标直接就地修改内容，拖动右侧手柄等比调宽
 * - 支持选中后键盘方向键微调（Shift 加速）与 Delete 删除/隐藏
 */
import { useEffect, useRef, useState } from "react";
import { CloseOutlined, EyeInvisibleOutlined } from "@ant-design/icons";
import { assetUrl, type Item } from "../api";
import {
  DETAIL_OVERLAY_THEME_TOKENS,
  OVERLAY_ROLE_LABELS,
  resolveModuleOverlayElements,
  type DetailOverlayElement,
} from "../../../../../packages/aigc-engine/vendor/shared/detail-overlay-layout.mjs";

export interface InteractiveOverlayCanvasProps {
  module: Item;
  project: Item;
  baseImageUrl: string;
  theme: string;
  editable: boolean;
  isSelectedModule: boolean;
  selectedElementId: string;
  onSelectModule: () => void;
  onSelectElement: (elementId: string) => void;
  onChangeElements: (next: DetailOverlayElement[]) => void;
  onSyncRoleText?: (role: string | undefined, value: string) => void;
}

const clamp = (val: number, min: number, max: number) =>
  Math.max(min, Math.min(max, Math.round(val * 100) / 100));

export function InteractiveOverlayCanvas({
  module,
  project,
  baseImageUrl,
  theme,
  editable,
  isSelectedModule,
  selectedElementId,
  onSelectModule,
  onSelectElement,
  onChangeElements,
  onSyncRoleText,
}: InteractiveOverlayCanvasProps) {
  const stageRef = useRef<HTMLDivElement | null>(null);
  const [stageWidth, setStageWidth] = useState(392);
  const [editingId, setEditingId] = useState("");
  const [draftText, setDraftText] = useState("");
  const [showCenterGuide, setShowCenterGuide] = useState(false);

  const elements: DetailOverlayElement[] = resolveModuleOverlayElements(
    module,
    project,
    theme,
  );
  const tokens =
    DETAIL_OVERLAY_THEME_TOKENS[theme] ||
    DETAIL_OVERLAY_THEME_TOKENS.morandi_orient;
  const scale = stageWidth / 1200;

  // 实时跟踪画布渲染像素宽度，确保预览字号与服务端 1200px 导出 1:1 对齐
  useEffect(() => {
    const node = stageRef.current;
    if (!node) return;
    const update = () => {
      const w = node.getBoundingClientRect().width;
      if (w > 40) setStageWidth(w);
    };
    update();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(update);
    ro.observe(node);
    return () => ro.disconnect();
  }, []);

  // 失焦或切换到其他屏时退出文字内联编辑态
  useEffect(() => {
    if (!isSelectedModule && editingId) setEditingId("");
  }, [isSelectedModule, editingId]);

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
    latest: DetailOverlayElement[];
  } | null>(null);

  const commitInlineEdit = (el: DetailOverlayElement) => {
    const nextText = draftText;
    setEditingId("");
    const nextList = elements.map((item) =>
      item.id === el.id ? { ...item, text: nextText } : item,
    );
    onChangeElements(nextList);
    onSyncRoleText?.(el.role, nextText);
  };

  const startPointerDrag = (
    e: React.PointerEvent,
    el: DetailOverlayElement,
    mode: "move" | "resize",
  ) => {
    if (!editable || editingId === el.id) return;
    if (e.button !== 0) return;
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
      origW: Number(el.width ?? (el.kind === "logo" ? 18 : el.kind === "badge" ? 28 : 80)),
      rectW: rect.width,
      rectH: rect.height,
      latest: elements,
    };
    (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
  };

  const handlePointerMove = (e: React.PointerEvent) => {
    const drag = dragRef.current;
    if (!drag) return;
    e.stopPropagation();
    const dxPct = ((e.clientX - drag.startX) / drag.rectW) * 100;
    const dyPct = ((e.clientY - drag.startY) / drag.rectH) * 100;
    let snappedCenter = false;
    const next = drag.latest.map((item) => {
      if (item.id !== drag.elId) return item;
      if (drag.mode === "resize") {
        return { ...item, width: clamp(drag.origW + dxPct, 8, 96) };
      }
      let nextX = clamp(drag.origX + dxPct, 0, 96);
      const nextY = clamp(drag.origY + dyPct, 0, 96);
      const elW = Number(item.width ?? 40);
      const center = nextX + elW / 2;
      if (Math.abs(center - 50) <= 1.2) {
        nextX = clamp(50 - elW / 2, 0, 96);
        snappedCenter = true;
      }
      return { ...item, x: nextX, y: nextY };
    });
    drag.latest = next;
    setShowCenterGuide(snappedCenter);
    onChangeElements(next);
  };

  const handlePointerUp = (e: React.PointerEvent) => {
    const drag = dragRef.current;
    if (!drag) return;
    e.stopPropagation();
    (e.currentTarget as HTMLElement).releasePointerCapture?.(e.pointerId);
    dragRef.current = null;
    setShowCenterGuide(false);
  };

  const handleKeyDown = (e: React.KeyboardEvent, el: DetailOverlayElement) => {
    if (!editable || editingId === el.id) return;
    const step = e.shiftKey ? 2 : 0.5;
    if (["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(e.key)) {
      e.preventDefault();
      e.stopPropagation();
      const next = elements.map((item) => {
        if (item.id !== el.id) return item;
        if (e.key === "ArrowLeft") return { ...item, x: clamp(item.x - step, 0, 96) };
        if (e.key === "ArrowRight") return { ...item, x: clamp(item.x + step, 0, 96) };
        if (e.key === "ArrowUp") return { ...item, y: clamp(item.y - step, 0, 96) };
        return { ...item, y: clamp(item.y + step, 0, 96) };
      });
      onChangeElements(next);
    } else if (e.key === "Delete" || e.key === "Backspace") {
      e.preventDefault();
      e.stopPropagation();
      onChangeElements(elements.filter((item) => item.id !== el.id));
      onSelectElement("");
    }
  };

  return (
    <div
      ref={stageRef}
      className={`dst-overlay-stage${isSelectedModule ? " is-active-module" : ""}`}
      onClick={(e) => {
        e.stopPropagation();
        onSelectModule();
        onSelectElement("");
      }}
    >
      {/* 底图固定层：禁止拖拽与误选 */}
      <img
        src={baseImageUrl}
        alt={module.name || "详情屏底图"}
        className="dst-overlay-base-img"
        draggable={false}
        decoding="async"
      />

      {showCenterGuide && <div className="dst-overlay-guide" aria-hidden="true" />}

      {editable && module.overlay?.enabled !== false && (
        <div className="dst-overlay-layer">
          {elements.map((el) => {
            if (!el || el.visible === false) return null;
            const selected = isSelectedModule && selectedElementId === el.id;
            const isEditing = selected && editingId === el.id;
            const fontPx = Math.max(9, Math.round(Number(el.fontSize || 32) * scale));
            const letterPx = Number(el.letterSpacing || 0) * scale;
            const roleLabel =
              (el.role && OVERLAY_ROLE_LABELS[el.role]) || "元素";

            return (
              <div
                key={el.id}
                role="button"
                tabIndex={0}
                aria-label={`${roleLabel}，可拖拽移动`}
                className={`dst-overlay-el${selected ? " is-selected" : ""}${el.kind === "badge" ? " is-badge" : ""}`}
                style={{
                  left: `${el.x}%`,
                  top: `${el.y}%`,
                  width: `${el.width ?? (el.kind === "logo" ? 18 : el.kind === "badge" ? 28 : 80)}%`,
                  textAlign: el.align || "left",
                }}
                onPointerDown={(e) => startPointerDrag(e, el, "move")}
                onPointerMove={handlePointerMove}
                onPointerUp={handlePointerUp}
                onPointerCancel={handlePointerUp}
                onClick={(e) => {
                  e.stopPropagation();
                  onSelectModule();
                  onSelectElement(el.id);
                }}
                onDoubleClick={(e) => {
                  if (el.kind === "logo") return;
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
                    <button
                      type="button"
                      title="隐藏"
                      onClick={(e) => {
                        e.stopPropagation();
                        onChangeElements(
                          elements.map((item) =>
                            item.id === el.id ? { ...item, visible: false } : item,
                          ),
                        );
                        onSelectElement("");
                      }}
                    >
                      <EyeInvisibleOutlined />
                    </button>
                    <button
                      type="button"
                      title="删除"
                      onClick={(e) => {
                        e.stopPropagation();
                        onChangeElements(elements.filter((item) => item.id !== el.id));
                        onSelectElement("");
                      }}
                    >
                      <CloseOutlined />
                    </button>
                  </div>
                )}

                {el.kind === "logo" && el.assetId ? (
                  <img
                    src={assetUrl(el.assetId)}
                    alt="品牌 LOGO"
                    className="dst-overlay-logo-img"
                    draggable={false}
                  />
                ) : isEditing ? (
                  <textarea
                    autoFocus
                    className="dst-overlay-inline-editor"
                    value={draftText}
                    rows={Math.max(1, draftText.split("\n").length)}
                    style={{
                      fontSize: `${fontPx}px`,
                      fontWeight: el.fontWeight || "500",
                      color: el.color || (el.kind === "badge" ? tokens.accentText : tokens.textPrimary),
                      letterSpacing: `${letterPx}px`,
                      textAlign: el.align || "left",
                      background:
                        el.kind === "badge"
                          ? el.bgColor || tokens.accent
                          : el.bgColor || "rgba(15, 23, 42, 0.45)",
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
}
