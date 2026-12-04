import { useEffect, useRef, useState, type CSSProperties, type MouseEventHandler } from "react";
import { invalidSelectionImage } from "./selection-image-links";

export interface SelectionSafeImageProps {
  src?: string;
  alt: string;
  fallback?: string;
  width?: number | string;
  height?: number | string;
  loading?: "lazy" | "eager";
  decoding?: "async" | "sync" | "auto";
  draggable?: boolean;
  className?: string;
  style?: CSSProperties;
  onError?: () => void;
  onLoadSuccess?: () => void;
  onMouseDown?: MouseEventHandler<HTMLImageElement>;
  onMouseMove?: MouseEventHandler<HTMLImageElement>;
  onMouseLeave?: MouseEventHandler<HTMLImageElement>;
  onClick?: MouseEventHandler<HTMLImageElement>;
  onDoubleClick?: MouseEventHandler<HTMLImageElement>;
}

/**
 * 原生无 Referer 安全图片组件：
 * 绕过 Ant Design / @rc-component/image 底层未带 referrerPolicy="no-referrer" 的
 * 预探测请求（防止防盗链外链图床返回 403 被误判为「无效图片」），并保留 .ant-image 结构与样式兼容。
 */
export function SelectionSafeImage({
  src,
  alt,
  fallback = invalidSelectionImage,
  width,
  height,
  loading = "lazy",
  decoding,
  draggable,
  className,
  style,
  onError,
  onLoadSuccess,
  onMouseDown,
  onMouseMove,
  onMouseLeave,
  onClick,
  onDoubleClick,
}: SelectionSafeImageProps) {
  const normalizedSrc = src?.trim() || "";
  const [failed, setFailed] = useState(!normalizedSrc);
  const [retryCount, setRetryCount] = useState(0);
  const retryTimer = useRef<number | null>(null);

  useEffect(() => {
    if (retryTimer.current !== null) {
      window.clearTimeout(retryTimer.current);
      retryTimer.current = null;
    }
    setFailed(!normalizedSrc);
    setRetryCount(0);
    return () => {
      if (retryTimer.current !== null) {
        window.clearTimeout(retryTimer.current);
        retryTimer.current = null;
      }
    };
  }, [normalizedSrc]);

  const handleLoad = () => {
    if (!failed && normalizedSrc) {
      onLoadSuccess?.();
    }
  };

  const handleError = () => {
    if (failed) return;
    if (normalizedSrc && !normalizedSrc.startsWith("data:") && retryCount < 1) {
      retryTimer.current = window.setTimeout(() => {
        retryTimer.current = null;
        setRetryCount((current) => current + 1);
      }, 600);
      return;
    }
    setFailed(true);
    onError?.();
  };

  const activeSrc = failed || !normalizedSrc ? fallback : normalizedSrc;

  return (
    <div
      className={`ant-image${failed ? " ant-image-error" : ""}${className ? ` ${className}` : ""}`}
      style={{ width, height }}
    >
      <img
        key={`${normalizedSrc || "empty"}:${retryCount}`}
        className="ant-image-img"
        src={activeSrc}
        alt={alt}
        referrerPolicy="no-referrer"
        loading={loading}
        decoding={decoding}
        draggable={draggable}
        style={{ width, height, ...style }}
        onLoad={handleLoad}
        onError={handleError}
        onMouseDown={onMouseDown}
        onMouseMove={onMouseMove}
        onMouseLeave={onMouseLeave}
        onClick={onClick}
        onDoubleClick={onDoubleClick}
      />
    </div>
  );
}
