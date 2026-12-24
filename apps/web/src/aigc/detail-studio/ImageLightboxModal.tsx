/**
 * 电商详情页 · 全屏高清大图灯箱组件
 * 支持滚轮缩放（0.5x–4.0x）、拖拽平移、双击 1x/2x 切换、1:1 原尺寸、左右切屏、键盘导航与一键下载。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Button, Spin, Tooltip } from "antd";
import {
  CloseOutlined,
  DownloadOutlined,
  LeftOutlined,
  RightOutlined,
  ZoomInOutlined,
  ZoomOutOutlined,
} from "@ant-design/icons";
import { downloadFileViaBlob } from "./download-utils";

export interface LightboxImageItem {
  moduleId: string;
  title: string;
  imageUrl: string;
  previewUrl?: string;
  modeLabel?: string;
  downloadFileName?: string;
}

export interface ImageLightboxModalProps {
  items: LightboxImageItem[];
  activeModuleId: string | null;
  onChangeModuleId: (moduleId: string) => void;
  onClose: () => void;
  onError?: (msg: string) => void;
  onSuccess?: (msg: string) => void;
}

const MIN_SCALE = 0.5;
const MAX_SCALE = 4;

export function ImageLightboxModal({
  items,
  activeModuleId,
  onChangeModuleId,
  onClose,
  onError,
  onSuccess,
}: ImageLightboxModalProps) {
  const activeIndex = activeModuleId
    ? items.findIndex((item) => item.moduleId === activeModuleId)
    : -1;
  const current = activeIndex >= 0 ? items[activeIndex] : null;

  const [scale, setScale] = useState(1);
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const [dragging, setDragging] = useState(false);
  const [imgLoaded, setImgLoaded] = useState(false);
  const [imgError, setImgError] = useState(false);
  const [naturalSize, setNaturalSize] = useState<{ w: number; h: number } | null>(null);
  const [downloading, setDownloading] = useState(false);

  const dragStartRef = useRef<{ x: number; y: number; ox: number; oy: number } | null>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const imgRef = useRef<HTMLImageElement>(null);

  const resetView = useCallback(() => {
    setScale(1);
    setOffset({ x: 0, y: 0 });
  }, []);

  // 切换图片时重置缩放与加载状态
  useEffect(() => {
    resetView();
    setImgLoaded(false);
    setImgError(false);
    setNaturalSize(null);
  }, [current?.imageUrl, resetView]);

  const goPrev = useCallback(() => {
    if (items.length <= 1 || activeIndex < 0) return;
    const prevIdx = (activeIndex - 1 + items.length) % items.length;
    onChangeModuleId(items[prevIdx].moduleId);
  }, [activeIndex, items, onChangeModuleId]);

  const goNext = useCallback(() => {
    if (items.length <= 1 || activeIndex < 0) return;
    const nextIdx = (activeIndex + 1) % items.length;
    onChangeModuleId(items[nextIdx].moduleId);
  }, [activeIndex, items, onChangeModuleId]);

  // 键盘快捷键：Esc 关闭、左右箭头切屏、+/- 缩放、0 还原
  useEffect(() => {
    if (!current) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        goPrev();
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        goNext();
      } else if (e.key === "+" || e.key === "=") {
        e.preventDefault();
        setScale((s) => Math.min(MAX_SCALE, Math.round((s + 0.25) * 100) / 100));
      } else if (e.key === "-") {
        e.preventDefault();
        setScale((s) => {
          const next = Math.max(MIN_SCALE, Math.round((s - 0.25) * 100) / 100);
          if (next <= 1) setOffset({ x: 0, y: 0 });
          return next;
        });
      } else if (e.key === "0") {
        e.preventDefault();
        resetView();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [current, goNext, goPrev, onClose, resetView]);

  const handleWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    e.preventDefault();
    const delta = e.deltaY < 0 ? 0.2 : -0.2;
    setScale((prev) => {
      const next = Math.max(MIN_SCALE, Math.min(MAX_SCALE, Math.round((prev + delta) * 100) / 100));
      if (next <= 1) setOffset({ x: 0, y: 0 });
      return next;
    });
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLImageElement>) => {
    if (e.button !== 0 || scale <= 1) return;
    e.preventDefault();
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    setDragging(true);
    dragStartRef.current = { x: e.clientX, y: e.clientY, ox: offset.x, oy: offset.y };
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLImageElement>) => {
    if (!dragging || !dragStartRef.current) return;
    const dx = e.clientX - dragStartRef.current.x;
    const dy = e.clientY - dragStartRef.current.y;
    setOffset({ x: dragStartRef.current.ox + dx, y: dragStartRef.current.oy + dy });
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLImageElement>) => {
    if (!dragging) return;
    setDragging(false);
    dragStartRef.current = null;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // 指针可能已释放
    }
  };

  const handleActualSize = () => {
    const img = imgRef.current;
    const stage = stageRef.current;
    if (!img || !stage || !img.naturalWidth || !img.naturalHeight) {
      setScale(2);
      setOffset({ x: 0, y: 0 });
      return;
    }
    const fitW = Math.max(1, stage.clientWidth - 96);
    const fitH = Math.max(1, stage.clientHeight - 48);
    const fitScale = Math.min(fitW / img.naturalWidth, fitH / img.naturalHeight, 1);
    const target = Math.max(MIN_SCALE, Math.min(MAX_SCALE, Math.round((1 / fitScale) * 100) / 100));
    setScale(target);
    setOffset({ x: 0, y: 0 });
  };

  const handleDownload = async () => {
    if (!current || downloading) return;
    setDownloading(true);
    try {
      const fileName = await downloadFileViaBlob(
        current.imageUrl,
        current.downloadFileName || `${current.title || "detail"}.png`,
      );
      onSuccess?.(`已开始下载 ${fileName}`);
    } catch (e: unknown) {
      onError?.(e instanceof Error ? e.message : "下载原图失败");
    } finally {
      setDownloading(false);
    }
  };

  if (!current) return null;

  const displaySrc = imgError && current.previewUrl ? current.previewUrl : current.imageUrl;

  return createPortal(
    <div
      className="dst-lightbox-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={`放大查看：${current.title}`}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="dst-lightbox-toolbar" onClick={(e) => e.stopPropagation()}>
        <div className="dst-lightbox-meta">
          <strong>{current.title}</strong>
          {current.modeLabel && <span className="dst-lightbox-pill">{current.modeLabel}</span>}
          {items.length > 1 && (
            <span className="dst-lightbox-counter">
              {activeIndex + 1} / {items.length}
            </span>
          )}
          {naturalSize && (
            <span className="dst-lightbox-counter">
              {naturalSize.w} × {naturalSize.h}
            </span>
          )}
        </div>
        <div className="dst-lightbox-controls">
          <Tooltip title="缩小 (-)">
            <Button
              size="small"
              icon={<ZoomOutOutlined />}
              disabled={scale <= MIN_SCALE}
              onClick={() =>
                setScale((s) => {
                  const next = Math.max(MIN_SCALE, Math.round((s - 0.25) * 100) / 100);
                  if (next <= 1) setOffset({ x: 0, y: 0 });
                  return next;
                })
              }
            />
          </Tooltip>
          <span className="dst-lightbox-zoom-text">{Math.round(scale * 100)}%</span>
          <Tooltip title="放大 (+)">
            <Button
              size="small"
              icon={<ZoomInOutlined />}
              disabled={scale >= MAX_SCALE}
              onClick={() => setScale((s) => Math.min(MAX_SCALE, Math.round((s + 0.25) * 100) / 100))}
            />
          </Tooltip>
          <Button size="small" onClick={resetView}>
            适应
          </Button>
          <Button size="small" onClick={handleActualSize}>
            1:1
          </Button>
          <Button
            size="small"
            icon={<DownloadOutlined />}
            loading={downloading}
            onClick={() => void handleDownload()}
          >
            下载原图
          </Button>
          <Button
            size="small"
            type="text"
            className="dst-lightbox-close"
            icon={<CloseOutlined />}
            aria-label="关闭大图预览"
            onClick={onClose}
          />
        </div>
      </div>

      <div
        ref={stageRef}
        className="dst-lightbox-stage"
        onWheel={handleWheel}
        onClick={(e) => {
          if (e.target === e.currentTarget) onClose();
        }}
      >
        {items.length > 1 && (
          <button
            type="button"
            className="dst-lightbox-nav is-prev"
            aria-label="上一张"
            onClick={(e) => {
              e.stopPropagation();
              goPrev();
            }}
          >
            <LeftOutlined />
          </button>
        )}

        {!imgLoaded && (
          <div className="dst-lightbox-loading">
            <Spin size="large" />
          </div>
        )}

        <img
          ref={imgRef}
          src={displaySrc}
          alt={current.title}
          draggable={false}
          className={`dst-lightbox-img${scale > 1 ? (dragging ? " is-grabbing" : " is-grab") : ""}`}
          style={{
            transform: `translate3d(${offset.x}px, ${offset.y}px, 0) scale(${scale})`,
            opacity: imgLoaded ? 1 : 0,
          }}
          onLoad={(e) => {
            setImgLoaded(true);
            setNaturalSize({
              w: e.currentTarget.naturalWidth,
              h: e.currentTarget.naturalHeight,
            });
          }}
          onError={() => {
            if (!imgError && current.previewUrl && current.previewUrl !== current.imageUrl) {
              setImgError(true);
            } else {
              setImgLoaded(true);
            }
          }}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerUp}
          onDoubleClick={(e) => {
            e.stopPropagation();
            if (scale > 1.05) {
              resetView();
            } else {
              setScale(2);
              setOffset({ x: 0, y: 0 });
            }
          }}
        />

        {items.length > 1 && (
          <button
            type="button"
            className="dst-lightbox-nav is-next"
            aria-label="下一张"
            onClick={(e) => {
              e.stopPropagation();
              goNext();
            }}
          >
            <RightOutlined />
          </button>
        )}
      </div>

      <div className="dst-lightbox-hint" onClick={(e) => e.stopPropagation()}>
        滚轮缩放 · 双击切换 1x / 2x · 放大后可拖拽查看细节 · 键盘 ← / → 切屏 · Esc 关闭
      </div>
    </div>,
    document.body,
  );
}
