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
  applyAutoContrastToElements,
  fitElementBoxForText,
  isDetectedElementDirty,
  isElementEquivalentToOriginal,
  isLightHexOrRgba,
  type DetailOverlayElement,
  type DetailOverlayOrigBox,
  type RegionLumaStats,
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
  onDoubleClickBackground?: () => void;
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

/**
 * 从已加载的底图 <img> 中采样指定百分比区域的明暗统计（mean / p15 / p85，范围 0..255）。
 */
export function sampleElementRegionStatsFromImg(
  img: HTMLImageElement | null,
  box: DetailOverlayOrigBox,
): RegionLumaStats | null {
  if (!img || !img.naturalWidth || !img.naturalHeight) return null;
  try {
    const maxW = 480;
    const scale = Math.min(1, maxW / img.naturalWidth);
    const w = Math.max(16, Math.round(img.naturalWidth * scale));
    const h = Math.max(16, Math.round(img.naturalHeight * scale));
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    ctx.drawImage(img, 0, 0, w, h);
    const x0 = Math.max(0, Math.min(w - 1, Math.floor((box.x / 100) * w)));
    const y0 = Math.max(0, Math.min(h - 1, Math.floor((box.y / 100) * h)));
    const x1 = Math.max(x0 + 1, Math.min(w, Math.ceil(((box.x + box.width) / 100) * w)));
    const y1 = Math.max(y0 + 1, Math.min(h, Math.ceil(((box.y + box.height) / 100) * h)));
    const sw = Math.max(1, x1 - x0);
    const sh = Math.max(1, y1 - y0);
    const data = ctx.getImageData(x0, y0, sw, sh).data;
    const area = sw * sh;
    const step = Math.max(1, Math.floor(Math.sqrt(area / 600)));
    const lumas: number[] = [];
    let sum = 0;
    for (let ly = 0; ly < sh; ly += step) {
      for (let lx = 0; lx < sw; lx += step) {
        const idx = (ly * sw + lx) * 4;
        const luma = 0.2126 * data[idx] + 0.7152 * data[idx + 1] + 0.0722 * data[idx + 2];
        lumas.push(luma);
        sum += luma;
      }
    }
    if (!lumas.length) return null;
    lumas.sort((a, b) => a - b);
    return {
      meanLuma: Math.round((sum / lumas.length) * 10) / 10,
      p15Luma: Math.round(lumas[Math.floor((lumas.length - 1) * 0.15)] * 10) / 10,
      p85Luma: Math.round(lumas[Math.floor((lumas.length - 1) * 0.85)] * 10) / 10,
    };
  } catch {
    return null;
  }
}

/**
 * 异步加载指定图片地址，并对其上所有叠层元素执行 WCAG 高对比度自动配色适配。
 * 跨域或加载失败时安全返回原数组，绝不抛出错误阻断界面。
 */
export async function computeAutoContrastForUrl(
  imageUrl: string,
  elements: DetailOverlayElement[],
  themeKey: string,
  options?: { includePristineDetected?: boolean },
): Promise<{ elements: DetailOverlayElement[]; changed: number }> {
  if (!imageUrl || !Array.isArray(elements) || !elements.length) {
    return { elements, changed: 0 };
  }
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    const timer = window.setTimeout(() => resolve({ elements, changed: 0 }), 6000);
    img.onload = () => {
      window.clearTimeout(timer);
      try {
        const res = applyAutoContrastToElements(
          elements,
          (box) => sampleElementRegionStatsFromImg(img, box),
          themeKey,
          options,
        );
        resolve(res);
      } catch {
        resolve({ elements, changed: 0 });
      }
    };
    img.onerror = () => {
      window.clearTimeout(timer);
      resolve({ elements, changed: 0 });
    };
    img.src = imageUrl;
  });
}

/**
 * 计算补丁在画布上的一维平滑滤波（用于过滤采样带中的单像素细线/噪点并保留平滑光影梯度）。
 */
function smoothChannelCurve(values: number[], radius: number): number[] {
  const n = values.length;
  if (n <= 2 || radius <= 0) return values;
  const out = new Array<number>(n);
  for (let i = 0; i < n; i++) {
    let sum = 0;
    let count = 0;
    const lo = Math.max(0, i - radius);
    const hi = Math.min(n - 1, i + radius);
    for (let j = lo; j <= hi; j++) {
      sum += values[j];
      count++;
    }
    out[i] = count ? sum / count : values[i];
  }
  return out;
}

/**
 * 基于四边外环 RGB 中位数平滑曲线的双线性插值（Coons Patch + smoothstep 羽化）生成无痕修补 PNG。
 * 可无缝续接斜向窗影、渐层墙面与自然光影，避免纯色方块损坏背景；跨域失败返回 null。
 */
function buildSeamlessErasePatchUrl(
  img: HTMLImageElement | null,
  box: DetailOverlayOrigBox,
): { url: string; leftPct: number; topPct: number; widthPct: number; heightPct: number } | null {
  if (!img || !img.naturalWidth || !img.naturalHeight) return null;
  try {
    const maxW = 600;
    const scale = Math.min(1, maxW / img.naturalWidth);
    const w = Math.max(16, Math.round(img.naturalWidth * scale));
    const h = Math.max(16, Math.round(img.naturalHeight * scale));
    const srcCanvas = document.createElement("canvas");
    srcCanvas.width = w;
    srcCanvas.height = h;
    const sCtx = srcCanvas.getContext("2d");
    if (!sCtx) return null;
    sCtx.drawImage(img, 0, 0, w, h);
    const srcData = sCtx.getImageData(0, 0, w, h).data;

    const padX = Math.max(3, Math.round(0.005 * w));
    const padY = Math.max(2, Math.round(0.003 * h));
    const x0 = Math.max(0, Math.min(w - 2, Math.round((box.x / 100) * w) - padX));
    const y0 = Math.max(0, Math.min(h - 2, Math.round((box.y / 100) * h) - padY));
    const x1 = Math.max(x0 + 1, Math.min(w - 1, Math.round(((box.x + box.width) / 100) * w) + padX));
    const y1 = Math.max(y0 + 1, Math.min(h - 1, Math.round(((box.y + box.height) / 100) * h) + padY));
    const pw = x1 - x0 + 1;
    const ph = y1 - y0 + 1;
    if (pw < 2 || ph < 2) return null;

    const ring = Math.max(4, Math.min(10, Math.round(Math.min(w, h) * 0.012)));
    const readMedian = (cx0: number, cy0: number, cx1: number, cy1: number): [number, number, number] | null => {
      const rs: number[] = [];
      const gs: number[] = [];
      const bs: number[] = [];
      const sx0 = Math.max(0, cx0);
      const sy0 = Math.max(0, cy0);
      const sx1 = Math.min(w - 1, cx1);
      const sy1 = Math.min(h - 1, cy1);
      for (let py = sy0; py <= sy1; py++) {
        for (let px = sx0; px <= sx1; px++) {
          const idx = (py * w + px) * 4;
          rs.push(srcData[idx]);
          gs.push(srcData[idx + 1]);
          bs.push(srcData[idx + 2]);
        }
      }
      if (!rs.length) return null;
      return [median(rs, 240), median(gs, 238), median(bs, 234)];
    };

    const topRaw: Array<[number, number, number] | null> = new Array(pw).fill(null);
    const botRaw: Array<[number, number, number] | null> = new Array(pw).fill(null);
    const leftRaw: Array<[number, number, number] | null> = new Array(ph).fill(null);
    const rightRaw: Array<[number, number, number] | null> = new Array(ph).fill(null);

    for (let ix = 0; ix < pw; ix++) {
      const px = x0 + ix;
      topRaw[ix] = readMedian(px - 2, y0 - ring, px + 2, y0 - 2);
      botRaw[ix] = readMedian(px - 2, y1 + 1, px + 2, y1 + ring);
    }
    for (let iy = 0; iy < ph; iy++) {
      const py = y0 + iy;
      leftRaw[iy] = readMedian(x0 - ring, py - 2, x0 - 2, py + 2);
      rightRaw[iy] = readMedian(x1 + 1, py - 2, x1 + ring, py + 2);
    }

    const fallback: [number, number, number] = [244, 241, 236];
    const fillPairs = (
      primary: Array<[number, number, number] | null>,
      opposite: Array<[number, number, number] | null>,
    ): [number[], number[], number[]] => {
      const len = primary.length;
      const rArr = new Array<number>(len);
      const gArr = new Array<number>(len);
      const bArr = new Array<number>(len);
      for (let i = 0; i < len; i++) {
        const c = primary[i] || opposite[i] || fallback;
        rArr[i] = c[0];
        gArr[i] = c[1];
        bArr[i] = c[2];
      }
      const rad = Math.max(2, Math.round(len * 0.06));
      return [smoothChannelCurve(rArr, rad), smoothChannelCurve(gArr, rad), smoothChannelCurve(bArr, rad)];
    };

    const top = fillPairs(topRaw, botRaw);
    const bot = fillPairs(botRaw, topRaw);
    const left = fillPairs(leftRaw, rightRaw);
    const right = fillPairs(rightRaw, leftRaw);

    const cTL = [0, 1, 2].map((k) => (top[k][0] + left[k][0]) / 2);
    const cTR = [0, 1, 2].map((k) => (top[k][pw - 1] + right[k][0]) / 2);
    const cBL = [0, 1, 2].map((k) => (bot[k][0] + left[k][ph - 1]) / 2);
    const cBR = [0, 1, 2].map((k) => (bot[k][pw - 1] + right[k][ph - 1]) / 2);

    const outCanvas = document.createElement("canvas");
    outCanvas.width = pw;
    outCanvas.height = ph;
    const oCtx = outCanvas.getContext("2d");
    if (!oCtx) return null;
    const outImg = oCtx.createImageData(pw, ph);
    const out = outImg.data;
    const feather = Math.max(3, Math.min(8, Math.floor(Math.min(pw, ph) * 0.16)));

    for (let iy = 0; iy < ph; iy++) {
      const v = ph > 1 ? iy / (ph - 1) : 0;
      const invV = 1 - v;
      for (let ix = 0; ix < pw; ix++) {
        const u = pw > 1 ? ix / (pw - 1) : 0;
        const invU = 1 - u;
        const oIdx = (iy * pw + ix) * 4;
        for (let k = 0; k < 3; k++) {
          const val =
            invV * top[k][ix] +
            v * bot[k][ix] +
            invU * left[k][iy] +
            u * right[k][iy] -
            (invU * invV * cTL[k] + u * invV * cTR[k] + invU * v * cBL[k] + u * v * cBR[k]);
          out[oIdx + k] = Math.max(0, Math.min(255, Math.round(val)));
        }
        const d = Math.min(ix, pw - 1 - ix, iy, ph - 1 - iy);
        if (d < feather) {
          const t = (d + 1) / (feather + 1);
          out[oIdx + 3] = Math.round(255 * t * t * (3 - 2 * t));
        } else {
          out[oIdx + 3] = 255;
        }
      }
    }
    oCtx.putImageData(outImg, 0, 0);
    return {
      url: outCanvas.toDataURL("image/png"),
      leftPct: (x0 / w) * 100,
      topPct: (y0 / h) * 100,
      widthPct: (pw / w) * 100,
      heightPct: (ph / h) * 100,
    };
  } catch {
    return null;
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
  onDoubleClickBackground,
}: InteractiveOverlayCanvasProps) {
  const stageRef = useRef<HTMLDivElement | null>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);
  const inlineEditorRef = useRef<HTMLTextAreaElement | null>(null);
  const patchCacheRef = useRef<
    Map<string, { url: string; leftPct: number; topPct: number; widthPct: number; heightPct: number } | null>
  >(new Map());
  const [imgVersion, setImgVersion] = useState(0);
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

  // 框选模式下支持按 Esc 随时退出
  useEffect(() => {
    if (!marqueeMode || !editable) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        onFinishMarquee?.();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [marqueeMode, editable, onFinishMarquee]);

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
    mode: "move" | "resize" | "scale";
    elId: string;
    startX: number;
    startY: number;
    origX: number;
    origY: number;
    origW: number;
    origFontSize: number;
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

  const patchElementQuick = (
    el: DetailOverlayElement,
    patchEl: Partial<DetailOverlayElement>,
  ) => {
    const shouldRefit =
      patchEl.fontSize !== undefined || patchEl.align !== undefined;
    const nextList = elements.map((item) => {
      if (item.id !== el.id) return item;
      const merged: DetailOverlayElement = { ...item, ...patchEl };
      if (shouldRefit && item.kind !== "logo" && item.kind !== "divider") {
        const fitted = fitElementBoxForText(merged, String(merged.text ?? ""));
        merged.x = fitted.x;
        merged.width = fitted.width;
      }
      if (isElementEquivalentToOriginal(merged)) {
        return {
          ...merged,
          x: item.origBox ? item.origBox.x : merged.x,
          y: item.origBox ? item.origBox.y : merged.y,
          width: item.origBox ? item.origBox.width : merged.width,
          height: item.origBox ? item.origBox.height : merged.height,
          modified: false,
        };
      }
      return { ...merged, modified: true };
    });
    applyAndCommit(nextList);
  };

  const startPointerDrag = (
    e: React.PointerEvent,
    el: DetailOverlayElement,
    mode: "move" | "resize" | "scale",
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
      origFontSize: Number(el.fontSize || 32),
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
    const wasUnmodifiedMove = !drag.moved && drag.mode === "move";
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
      if (drag.mode === "scale") {
        if (item.kind === "logo" || item.kind === "divider") {
          return {
            ...item,
            width: clamp(drag.origW + dxPct, 4, 96),
            modified: true,
          };
        }
        const ratio = Math.max(0.45, Math.min(2.6, (drag.origW + dxPct) / Math.max(4, drag.origW)));
        return {
          ...item,
          width: clamp(drag.origW * ratio, 6, 96),
          fontSize: Math.round(Math.max(12, Math.min(140, drag.origFontSize * ratio))),
          modified: true,
        };
      }
      let nextX = clamp(drag.origX + dxPct, 0, 96);
      const nextY = clamp(drag.origY + dyPct, 0, 96);
      let elW = Number(item.width ?? 40);
      let nextFontSize = item.fontSize;
      // 首次拖动原图元素变脏时自动校准宽度，避免切换矢量文字瞬间尾字掉行
      if (wasUnmodifiedMove && item.source === "detected" && !item.modified && item.kind !== "logo") {
        const fitted = fitElementBoxForText({ ...item, x: nextX, y: nextY }, String(item.text || ""));
        if (fitted.width > elW) {
          elW = fitted.width;
          drag.origW = fitted.width;
          drag.origX = clamp(drag.origX + (fitted.x - nextX), 0, 96);
          nextX = fitted.x;
        }
        if (fitted.fontSize !== undefined) {
          nextFontSize = fitted.fontSize;
        }
      }
      const center = nextX + elW / 2;
      if (Math.abs(center - 50) <= 1.2) {
        nextX = clamp(50 - elW / 2, 0, 96);
        snappedCenter = true;
      }
      return {
        ...item,
        x: nextX,
        y: nextY,
        width: elW,
        ...(nextFontSize !== undefined ? { fontSize: nextFontSize } : {}),
        modified: true,
      };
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

    const { textColor } = sampleEraseBgFromImg(imgRef.current, box, tokens.canvasBg);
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
      eraseBg: "auto",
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
      onDoubleClick={(e) => {
        if (marqueeMode) return;
        const target = e.target as HTMLElement | null;
        if (
          target?.closest(".dst-overlay-layer") ||
          target?.closest("textarea") ||
          target?.closest("button") ||
          target?.closest(".dst-marquee-hint-bar")
        ) {
          return;
        }
        e.stopPropagation();
        onDoubleClickBackground?.();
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
        onLoad={() => {
          measureStageWidth();
          setImgVersion((v) => v + 1);
        }}
      />

      {showCenterGuide && <div className="dst-overlay-guide" aria-hidden="true" />}

      {/* 框选模式顶部提示条，支持一键退出或按 Esc 取消 */}
      {marqueeMode && editable && (
        <div
          className="dst-overlay-marquee-bar"
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => e.stopPropagation()}
        >
          <span>拖动框选要改字的区域</span>
          <button
            type="button"
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation();
              onFinishMarquee?.();
            }}
          >
            退出
          </button>
        </div>
      )}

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
          {/* 第一层：四边光影无痕修补补丁（auto）或自定义纯色羽化补丁（transparent 跳过） */}
          {elements.map((el) => {
            if (!el?.origBox || !isDetectedElementDirty(el) || el.eraseBg === "transparent") return null;
            const useSeamless = !el.eraseBg || el.eraseBg === "auto";
            if (useSeamless) {
              const cacheKey = `${baseImageUrl}|${imgVersion}|${el.origBox.x},${el.origBox.y},${el.origBox.width},${el.origBox.height}`;
              let patch = patchCacheRef.current.get(cacheKey);
              if (patch === undefined && imgRef.current?.complete && imgRef.current.naturalWidth > 0) {
                patch = buildSeamlessErasePatchUrl(imgRef.current, el.origBox);
                patchCacheRef.current.set(cacheKey, patch);
              }
              if (patch?.url) {
                return (
                  <img
                    key={`erase-${el.id}`}
                    src={patch.url}
                    alt=""
                    aria-hidden="true"
                    draggable={false}
                    className="dst-overlay-erase-patch is-seamless"
                    style={{
                      left: `${patch.leftPct}%`,
                      top: `${patch.topPct}%`,
                      width: `${patch.widthPct}%`,
                      height: `${patch.heightPct}%`,
                    }}
                  />
                );
              }
            }
            const solidFill = useSeamless ? tokens.canvasBg : el.eraseBg || tokens.canvasBg;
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
                  background: solidFill,
                  boxShadow: `0 0 3px 1.5px ${solidFill}`,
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
                  if (marqueeMode || el.kind === "logo" || el.kind === "divider") return;
                  e.stopPropagation();
                  onSelectModule();
                  onSelectElement(el.id);
                  setDraftText(String(el.text || ""));
                  setEditingId(el.id);
                }}
                onKeyDown={(e) => handleKeyDown(e, el)}
              >
                {selected && !isEditing && (
                  <div
                    className={`dst-overlay-toolbar${el.y < 7 ? " is-below" : ""}`}
                    onPointerDown={(e) => e.stopPropagation()}
                  >
                    {el.kind !== "logo" && el.kind !== "divider" ? (
                      <>
                        <button
                          type="button"
                          className="dst-overlay-tb-btn"
                          title="就地编辑文字（也可双击）"
                          onPointerDown={(e) => e.stopPropagation()}
                          onClick={(e) => {
                            e.stopPropagation();
                            setDraftText(String(el.text || ""));
                            setEditingId(el.id);
                          }}
                        >
                          编辑
                        </button>
                        <button
                          type="button"
                          className="dst-overlay-tb-btn"
                          title="缩小字号"
                          onPointerDown={(e) => e.stopPropagation()}
                          onClick={(e) => {
                            e.stopPropagation();
                            patchElementQuick(el, {
                              fontSize: Math.max(12, Math.round(Number(el.fontSize || 32)) - 2),
                            });
                          }}
                        >
                          A-
                        </button>
                        <button
                          type="button"
                          className="dst-overlay-tb-btn"
                          title="放大字号"
                          onPointerDown={(e) => e.stopPropagation()}
                          onClick={(e) => {
                            e.stopPropagation();
                            patchElementQuick(el, {
                              fontSize: Math.min(140, Math.round(Number(el.fontSize || 32)) + 2),
                            });
                          }}
                        >
                          A+
                        </button>
                        <button
                          type="button"
                          className={`dst-overlay-tb-btn${el.fontFamily === "serif" ? " is-active" : ""}`}
                          title="切换宋体/黑体"
                          onPointerDown={(e) => e.stopPropagation()}
                          onClick={(e) => {
                            e.stopPropagation();
                            patchElementQuick(el, {
                              fontFamily: el.fontFamily === "serif" ? "sans" : "serif",
                            });
                          }}
                        >
                          {el.fontFamily === "serif" ? "宋" : "黑"}
                        </button>
                        <button
                          type="button"
                          className={`dst-overlay-tb-btn${el.fontWeight === "600" || el.fontWeight === "700" ? " is-active" : ""}`}
                          title="切换加粗"
                          onPointerDown={(e) => e.stopPropagation()}
                          onClick={(e) => {
                            e.stopPropagation();
                            patchElementQuick(el, {
                              fontWeight:
                                el.fontWeight === "600" || el.fontWeight === "700" ? "500" : "600",
                            });
                          }}
                        >
                          B
                        </button>
                      </>
                    ) : (
                      <span>{roleLabel}</span>
                    )}
                    {el.source === "detected" && el.modified && (
                      <button
                        type="button"
                        className="dst-overlay-tb-btn"
                        title="还原原图"
                        onPointerDown={(e) => e.stopPropagation()}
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
                      className="dst-overlay-tb-btn"
                      title={el.origBox ? "擦除删除" : "移除"}
                      onPointerDown={(e) => e.stopPropagation()}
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
                ) : el.kind === "divider" ? (
                  <div
                    className="dst-overlay-divider-line"
                    style={{
                      height: `${Math.max(2, Math.round(2.5 * scale))}px`,
                      background: el.color || tokens.divider,
                    }}
                  />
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
                          : !el.eraseBg || el.eraseBg === "auto" || el.eraseBg === "transparent"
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
                      padding: el.bgColor
                        ? `${Math.max(2, Math.round(10 * scale))}px ${Math.max(4, Math.round(14 * scale))}px`
                        : undefined,
                      borderRadius: el.bgColor ? `${Math.max(4, Math.round(10 * scale))}px` : undefined,
                      backdropFilter: el.bgColor ? "blur(4px)" : undefined,
                      WebkitBackdropFilter: el.bgColor ? "blur(4px)" : undefined,
                      textShadow: el.bgColor
                        ? undefined
                        : isLightHexOrRgba(el.color || tokens.textPrimary)
                          ? "0 1px 3px rgba(16, 14, 12, 0.52), 0 0 1px rgba(16, 14, 12, 0.45)"
                          : "0 1px 2px rgba(255, 255, 255, 0.55), 0 0 1px rgba(255, 255, 255, 0.45)",
                    }}
                  >
                    {el.text}
                  </div>
                )}

                {selected && !isEditing && (
                  <>
                    <span
                      className="dst-overlay-resize-handle"
                      title="拖拽调整宽度"
                      onPointerDown={(e) => startPointerDrag(e, el, "resize")}
                      onPointerMove={handlePointerMove}
                      onPointerUp={handlePointerUp}
                    />
                    <span
                      className="dst-overlay-scale-handle"
                      title={
                        el.kind === "logo" || el.kind === "divider"
                          ? "拖拽缩放尺寸"
                          : "拖拽等比缩放字号与宽度"
                      }
                      onPointerDown={(e) => startPointerDrag(e, el, "scale")}
                      onPointerMove={handlePointerMove}
                      onPointerUp={handlePointerUp}
                    />
                  </>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
});
