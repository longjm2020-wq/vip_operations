const IMAGE_LIMIT = 500 * 1024;
const DOCUMENT_LIMIT = 50 * 1024 * 1024;

/** 根据 MIME 或文件名后缀归一化支持的图片类型（兼容微信/安卓空 MIME 与 image/jpg） */
function resolveImageMime(file: File): string | null {
  const rawType = String(file.type || "").trim().toLowerCase();
  if (rawType === "image/jpg") return "image/jpeg";
  if (rawType === "image/jpeg" || rawType === "image/png" || rawType === "image/webp")
    return rawType;
  if (rawType.startsWith("image/")) return rawType;
  const name = String(file.name || "").toLowerCase();
  if (/\.(?:jpe?g)$/i.test(name)) return "image/jpeg";
  if (/\.png$/i.test(name)) return "image/png";
  if (/\.webp$/i.test(name)) return "image/webp";
  return null;
}

/** 解码图片：优先 createImageBitmap，低内存手机失败时自动降级为 Image 对象 */
async function decodeImageSource(
  file: File,
): Promise<{ width: number; height: number; draw: (ctx: CanvasRenderingContext2D, width: number, height: number) => void; close: () => void }> {
  if (typeof createImageBitmap === "function") {
    try {
      const bitmap = await createImageBitmap(file);
      return {
        width: bitmap.width,
        height: bitmap.height,
        draw: (ctx, width, height) => ctx.drawImage(bitmap, 0, 0, width, height),
        close: () => bitmap.close(),
      };
    } catch {
      // 部分移动端浏览器对超大原图使用 createImageBitmap 会失败，回退至 HTMLImageElement
    }
  }
  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const element = new Image();
      element.onload = () => resolve(element);
      element.onerror = () => reject(new Error("无法读取该图片，请重新拍照或选择 JPG/PNG/WebP 图片"));
      element.src = objectUrl;
    });
    return {
      width: img.naturalWidth || img.width,
      height: img.naturalHeight || img.height,
      draw: (ctx, width, height) => ctx.drawImage(img, 0, 0, width, height),
      close: () => URL.revokeObjectURL(objectUrl),
    };
  } catch (error) {
    URL.revokeObjectURL(objectUrl);
    throw error;
  }
}

function encodeCanvas(
  canvas: HTMLCanvasElement,
  mime: "image/webp" | "image/jpeg",
  quality: number,
): Promise<Blob | null> {
  return new Promise<Blob | null>((resolve) =>
    canvas.toBlob(resolve, mime, quality),
  );
}

function replaceExtension(name: string, mime: string) {
  const ext = mime === "image/webp" ? ".webp" : mime === "image/png" ? ".png" : ".jpg";
  return name.includes(".") ? name.replace(/\.[^.]+$/, ext) : name + ext;
}

export async function prepareUpload(file: File): Promise<File> {
  if (!file.size) throw new Error("文件不能为空");
  const detectedImageMime = resolveImageMime(file);
  if (detectedImageMime) {
    if (!["image/jpeg", "image/png", "image/webp"].includes(detectedImageMime))
      throw new Error("请选择 JPG、PNG 或 WebP 图片");
    if (file.size < IMAGE_LIMIT) {
      // 若浏览器未返回规范 MIME，重新封装 File 以便 DataURL 前缀符合后端校验
      return file.type === detectedImageMime
        ? file
        : new File([file], replaceExtension(file.name || "photo", detectedImageMime), {
            type: detectedImageMime,
          });
    }
    const source = await decodeImageSource(file);
    try {
      const canvas = document.createElement("canvas");
      let scale = Math.min(1, 2400 / Math.max(source.width, source.height));
      let preferredMime: "image/webp" | "image/jpeg" = "image/webp";
      for (let attempt = 0; attempt < 16; attempt++) {
        canvas.width = Math.max(1, Math.round(source.width * scale));
        canvas.height = Math.max(1, Math.round(source.height * scale));
        const ctx = canvas.getContext("2d");
        if (!ctx) throw new Error("浏览器不支持图片压缩");
        // JPEG 不支持透明通道，先填充白底避免透明图发黑
        if (preferredMime === "image/jpeg") {
          ctx.fillStyle = "#ffffff";
          ctx.fillRect(0, 0, canvas.width, canvas.height);
        } else {
          ctx.clearRect(0, 0, canvas.width, canvas.height);
        }
        source.draw(ctx, canvas.width, canvas.height);
        const quality = Math.max(0.55, 0.88 - attempt * 0.03);
        let blob = await encodeCanvas(canvas, preferredMime, quality);
        // iOS Safari/微信不支持 WebP 编码时会静默回退为无损 PNG，立即切换为 JPEG 编码
        if (preferredMime === "image/webp" && (!blob || blob.type !== "image/webp")) {
          preferredMime = "image/jpeg";
          ctx.fillStyle = "#ffffff";
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          source.draw(ctx, canvas.width, canvas.height);
          blob = await encodeCanvas(canvas, "image/jpeg", quality);
        }
        if (
          blob &&
          ["image/webp", "image/jpeg", "image/png"].includes(blob.type) &&
          blob.size < IMAGE_LIMIT
        )
          return new File([blob], replaceExtension(file.name || "photo", blob.type), {
            type: blob.type,
          });
        scale *= 0.78;
      }
      throw new Error("图片无法压缩至500 KB以下，请缩小尺寸后重试");
    } finally {
      source.close();
    }
  }
  if (file.size < DOCUMENT_LIMIT) return file;
  if (typeof CompressionStream === "undefined")
    throw new Error(
      "当前浏览器不支持文档压缩，请使用新版浏览器或先压缩至50 MB以下",
    );
  const reader = file
    .stream()
    .pipeThrough(new CompressionStream("gzip"))
    .getReader();
  const chunks: BlobPart[] = [];
  let size = 0;
  try {
    while (true) {
      const result = await reader.read();
      if (result.done) break;
      size += result.value.byteLength;
      if (size >= DOCUMENT_LIMIT) {
        await reader.cancel();
        throw new Error("文档压缩后仍超过50 MB，请拆分或优化文档后上传");
      }
      chunks.push(new Uint8Array(result.value));
    }
  } finally {
    reader.releaseLock();
  }
  return new File(chunks, file.name + ".gz", { type: "application/gzip" });
}

export function readUpload(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error("读取文件失败，请重试"));
    reader.readAsDataURL(file);
  });
}
