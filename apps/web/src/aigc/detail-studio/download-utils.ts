/**
 * 详情页工作室安全文件下载工具：
 * 使用同源 fetch + Blob + <a download> 触发下载，避免在 Windows WebView2 桌面端
 * 中通过顶层导航直链下载附件时触发 NavigationCompleted 中止错误与全屏断连遮罩。
 */

const BLOB_REVOKE_DELAY_MS = 60_000;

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
 * 通过同源 fetch 读取文件字节并使用 Blob URL 触发浏览器或桌面端另存为下载。
 * 延迟释放 Blob URL，避免 WebView2 弹出系统保存对话框期间提前失效导致保存失败。
 */
export async function downloadFileViaBlob(
  url: string,
  fallbackName: string,
): Promise<string> {
  const res = await fetch(url, { credentials: "same-origin" });
  if (!res.ok) {
    throw new Error(await readErrorMessage(res));
  }

  const blob = await res.blob();
  const fileName = extractDownloadFileName(
    res.headers.get("content-disposition"),
    fallbackName,
  );
  const blobUrl = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = blobUrl;
  anchor.download = fileName;
  anchor.style.display = "none";
  document.body.appendChild(anchor);
  try {
    anchor.click();
  } finally {
    anchor.remove();
    // 保留足够时间窗口供桌面端保存对话框完成读取
    window.setTimeout(() => URL.revokeObjectURL(blobUrl), BLOB_REVOKE_DELAY_MS);
  }
  return fileName;
}
