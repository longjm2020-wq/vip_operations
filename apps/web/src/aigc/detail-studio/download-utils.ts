/**
 * 详情页工作室安全文件下载工具：
 * 使用同源 fetch + 流式读取 + Blob + <a download> 触发下载，避免在 Windows WebView2 桌面端
 * 中通过异步 window.open 或顶层导航直链下载附件时丢失用户手势或触发断连遮罩。
 */

const BLOB_REVOKE_DELAY_MS = 60_000;
const PROGRESS_THROTTLE_MS = 120;

export type DownloadProgressInfo = {
  phase: "waiting" | "downloading" | "saving";
  loadedBytes: number;
  totalBytes: number;
  percent: number | null;
  fileName?: string;
};

export type DownloadBlobOptions = {
  signal?: AbortSignal;
  onProgress?: (info: DownloadProgressInfo) => void;
  /** 为 true 时不自动销毁 blobUrl，由调用方在合适时机调用 URL.revokeObjectURL 释放内存。 */
  keepBlobUrl?: boolean;
};

export type DownloadBlobResult = {
  fileName: string;
  sizeBytes: number;
  blobUrl?: string;
};

/**
 * 将字节数格式化为人类可读的 B / KB / MB / GB 字符串。
 */
export function formatDownloadBytes(bytes: number): string {
  const safe = Number.isFinite(bytes) && bytes > 0 ? bytes : 0;
  if (safe < 1024) return `${Math.round(safe)} B`;
  if (safe < 1024 * 1024) return `${(safe / 1024).toFixed(1)} KB`;
  if (safe < 1024 * 1024 * 1024) return `${(safe / (1024 * 1024)).toFixed(1)} MB`;
  return `${(safe / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

/**
 * 清理下载文件名中的路径分隔符与控制字符，避免非法字符导致保存失败。
 */
function sanitizeFileName(raw: string, fallback: string): string {
  const cleaned = raw
    .replace(/[\r\n\t\0-\x1f\x7f]/g, "")
    .replace(/[\\/:*?"<>|]+/g, "_")
    .trim();
  return cleaned || fallback;
}

/**
 * 从响应头 `Content-Disposition` 中提取下载文件名：
 * 1. 优先解析 RFC 5987 `filename*=UTF-8''...`（支持中文 URL 解码）；
 * 2. 其次解析普通 `filename="..."` 或 `filename=...`；
 * 3. 若缺失或解析失败则安全回退至 `fallbackName`。
 */
export function extractDownloadFileName(
  contentDisposition: string | null,
  fallbackName: string,
): string {
  if (!contentDisposition) return fallbackName;

  const utf8Match = /filename\*\s*=\s*(?:UTF-8''|utf-8'')([^;\r\n]+)/i.exec(
    contentDisposition,
  );
  if (utf8Match?.[1]) {
    const rawValue = utf8Match[1].trim().replace(/^["']|["']$/g, "");
    try {
      return sanitizeFileName(decodeURIComponent(rawValue), fallbackName);
    } catch {
      return sanitizeFileName(rawValue, fallbackName);
    }
  }

  const plainMatch = /filename\s*=\s*(?:"([^"]*)"|([^;\r\n]+))/i.exec(
    contentDisposition,
  );
  const plainValue = (plainMatch?.[1] ?? plainMatch?.[2] ?? "").trim();
  if (plainValue) {
    return sanitizeFileName(plainValue, fallbackName);
  }

  return fallbackName;
}

/**
 * 从错误响应体中提取可读中文错误提示。
 */
async function readErrorMessage(res: Response): Promise<string> {
  const fallback = `下载失败（HTTP ${res.status}）`;
  try {
    const text = (await res.text()).trim();
    if (!text) return fallback;
    try {
      const parsed = JSON.parse(text) as {
        error?: string | { message?: string };
        message?: string;
      };
      if (typeof parsed?.error === "object" && parsed.error?.message) {
        return String(parsed.error.message);
      }
      if (typeof parsed?.error === "string" && parsed.error.trim()) {
        return parsed.error.trim();
      }
      if (typeof parsed?.message === "string" && parsed.message.trim()) {
        return parsed.message.trim();
      }
    } catch {
      // 非 JSON 响应体时直接截取纯文本提示
      return text.length > 160 ? fallback : text;
    }
    return fallback;
  } catch {
    return fallback;
  }
}

/**
 * 使用隐藏 <a download> 触发浏览器或小序桌面端系统「另存为」面板。
 */
export function triggerBlobAnchorDownload(
  blobUrl: string,
  fileName: string,
): void {
  const anchor = document.createElement("a");
  anchor.href = blobUrl;
  anchor.download = fileName;
  anchor.style.display = "none";
  document.body.appendChild(anchor);
  try {
    anchor.click();
  } finally {
    anchor.remove();
  }
}

/**
 * 通过同源 fetch 流式读取文件字节、实时上报下载进度，并使用 Blob URL 触发保存对话框。
 */
export async function downloadFileViaBlobWithProgress(
  url: string,
  fallbackName: string,
  options?: DownloadBlobOptions,
): Promise<DownloadBlobResult> {
  const onProgress = options?.onProgress;
  onProgress?.({
    phase: "waiting",
    loadedBytes: 0,
    totalBytes: 0,
    percent: null,
  });

  const res = await fetch(url, {
    credentials: "same-origin",
    signal: options?.signal,
  });
  if (!res.ok) {
    throw new Error(await readErrorMessage(res));
  }

  const fileName = extractDownloadFileName(
    res.headers.get("content-disposition"),
    fallbackName,
  );
  const rawLength = Number(res.headers.get("content-length") || 0);
  const totalBytes = Number.isFinite(rawLength) && rawLength > 0 ? rawLength : 0;
  const contentType = res.headers.get("content-type") || "application/octet-stream";

  let blob: Blob;
  if (res.body && typeof res.body.getReader === "function") {
    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let loadedBytes = 0;
    let lastEmitAt = 0;
    try {
      while (true) {
        if (options?.signal?.aborted) {
          throw new DOMException("下载已取消", "AbortError");
        }
        const { done, value } = await reader.read();
        if (done) break;
        if (value && value.byteLength > 0) {
          chunks.push(value);
          loadedBytes += value.byteLength;
          const now = Date.now();
          if (now - lastEmitAt >= PROGRESS_THROTTLE_MS || loadedBytes >= totalBytes) {
            lastEmitAt = now;
            onProgress?.({
              phase: "downloading",
              loadedBytes,
              totalBytes,
              percent:
                totalBytes > 0
                  ? Math.min(99, Math.round((loadedBytes / totalBytes) * 100))
                  : null,
              fileName,
            });
          }
        }
      }
    } finally {
      reader.releaseLock();
    }
    blob = new Blob(chunks as BlobPart[], { type: contentType });
  } else {
    blob = await res.blob();
  }

  const finalTotal = totalBytes || blob.size;
  onProgress?.({
    phase: "saving",
    loadedBytes: blob.size,
    totalBytes: finalTotal,
    percent: 100,
    fileName,
  });

  const blobUrl = URL.createObjectURL(blob);
  triggerBlobAnchorDownload(blobUrl, fileName);

  if (options?.keepBlobUrl) {
    return {
      fileName,
      sizeBytes: blob.size,
      blobUrl,
    };
  }

  // 保留足够时间窗口供桌面端保存对话框完成读取
  window.setTimeout(() => URL.revokeObjectURL(blobUrl), BLOB_REVOKE_DELAY_MS);
  return {
    fileName,
    sizeBytes: blob.size,
  };
}

/**
 * 通过同源 fetch 读取文件字节并使用 Blob URL 触发浏览器或桌面端另存为下载。
 * 延迟释放 Blob URL，避免 WebView2 弹出系统保存对话框期间提前失效导致保存失败。
 */
export async function downloadFileViaBlob(
  url: string,
  fallbackName: string,
): Promise<string> {
  const result = await downloadFileViaBlobWithProgress(url, fallbackName);
  return result.fileName;
}
