/// <reference types="vite/client" />
export type Material = {
  name: string;
  kind: string;
  text: string;
  images: string[];
};
export const accepts =
  ".txt,.md,.csv,.json,.srt,.vtt,.pdf,.docx,.png,.jpg,.jpeg,.webp";
export function excerpts(files: Material[], question: string) {
  const docs = files.filter((f) => f.text);
  if (!docs.length) return "";
  const terms = new Set(
    question
      .toLowerCase()
      .match(/[a-z0-9_]{2,}|[\u3400-\u9fff]{2}/g)
      ?.slice(0, 50),
  );
  return docs
    .map((file) => {
      const limit = Math.floor(46000 / docs.length);
      let text = file.text;
      if (text.length > limit) {
        const parts = (text.match(/[\s\S]{1,900}/g) || []).map((value, i) => {
          const lower = value.toLowerCase();
          const score = Array.from(terms).filter((t) =>
            lower.includes(t),
          ).length;
          return { value, i, score };
        });
        text =
          "（按问题在长文中检索，仅提供部分片段）\n" +
          parts
            .sort((a, b) => b.score - a.score)
            .slice(0, Math.floor(limit / 940))
            .sort((a, b) => a.i - b.i)
            .map((p) => "片段 " + (p.i + 1) + "\n" + p.value)
            .join("\n");
      }
      return "【" + file.name + " · " + file.kind + "】\n" + text;
    })
    .join("\n")
    .slice(0, 48000);
}
function snapshot(source: CanvasImageSource, w: number, h: number) {
  if (!w || !h) throw Error("画面解码失败");
  const canvas = document.createElement("canvas");
  const scale = Math.min(1, 1440 / Math.max(w, h));
  canvas.width = Math.max(1, Math.round(w * scale));
  canvas.height = Math.max(1, Math.round(h * scale));
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL("image/jpeg", 0.84).split(",")[1];
}
async function frames(file: File) {
  const v = document.createElement("video");
  v.muted = true;
  v.preload = "auto";
  const url = URL.createObjectURL(file);
  const wait = (event: string) =>
    new Promise<void>((resolve, reject) => {
      const fail = () => finish(false),
        ok = () => finish(true);
      const timer = window.setTimeout(fail, 12000);
      function finish(success: boolean) {
        clearTimeout(timer);
        v.removeEventListener(event, ok);
        v.removeEventListener("error", fail);
        if (success) resolve();
        else
          reject(Error("视频无法解码，请换用 MP4 或 WebM，或直接附上截图。"));
      }
      v.addEventListener(event, ok);
      v.addEventListener("error", fail);
    });
  try {
    const ready = wait("loadeddata");
    v.src = url;
    await ready;
    if (!Number.isFinite(v.duration) || v.duration <= 0)
      throw Error("无法读取视频时长");
    const images: string[] = [];
    for (const t of [0.12, 0.5, 0.88]) {
      const next = wait("seeked");
      v.currentTime = v.duration * t;
      await next;
      images.push(snapshot(v, v.videoWidth, v.videoHeight));
    }
    return images;
  } finally {
    v.removeAttribute("src");
    v.load();
    URL.revokeObjectURL(url);
  }
}
async function pdfText(file: File) {
  const pdf = await import("pdfjs-dist");
  pdf.GlobalWorkerOptions.workerSrc = (
    await import("pdfjs-dist/build/pdf.worker.min.mjs?url")
  ).default;
  const job = pdf.getDocument({
    data: await file.arrayBuffer(),
    useSystemFonts: true,
  });
  try {
    const doc = await job.promise;
    if (doc.numPages > 100) throw Error("请拆分为 100 页以内的 PDF");
    let text = "";
    for (let index = 1; index <= doc.numPages; index++) {
      const page = await doc.getPage(index);
      const body = (await page.getTextContent()).items
        .map((x) => ("str" in x ? x.str : ""))
        .join(" ")
        .trim();
      if (body) text += "[第 " + index + " 页] " + body + "\n";
      page.cleanup();
      if (text.length > 500000) throw Error("文档过长，请拆分后再添加");
    }
    return text;
  } finally {
    await job.destroy();
  }
}
async function wordText(file: File) {
  const zip = await (
    await import("jszip")
  ).default.loadAsync(await file.arrayBuffer());
  const xml = zip.file("word/document.xml");
  if (!xml) throw Error("无法读取 Word 正文");
  const content = await new Promise<string>((resolve, reject) => {
    const stream = (xml as typeof xml & { internalStream(type:"string"):import("jszip").JSZipStreamHelper<string> }).internalStream("string");
    let value = "";
    stream
      .on("data", (chunk) => {
        value += chunk;
        if (value.length > 8000000) {
          stream.pause();
          reject(Error("Word 解压后过大，请拆分后再添加"));
        }
      })
      .on("error", reject)
      .on("end", () => resolve(value))
      .resume();
  });
  if (/<!DOCTYPE/i.test(content)) throw Error("不支持此文件格式");
  const doc = new DOMParser().parseFromString(content, "application/xml");
  return Array.from(
    doc.getElementsByTagNameNS("*", "p"),
    (p) => p.textContent,
  ).join("\n");
}
export async function readMaterial(
  file: File,
  codex: boolean,
  signal: AbortSignal,
): Promise<Material> {
  const name = file.name.slice(0, 120);
  const ext = file.name.split(".").pop()?.toLowerCase() || "";
  const video = codex && ["mp4", "webm", "mov"].includes(ext);
  if (!file.size || file.size > (video ? 150 : 15) * 1024 * 1024)
    throw Error("文件为空或过大，视频上限 150 MB，其他文件 15 MB。");
  const result: Material = { name, kind: "正文", text: "", images: [] };
  if (video) {
    result.kind = "3 帧 · 不含音轨";
    result.images = await frames(file);
  } else if (["jpg", "jpeg", "webp", "png"].includes(ext)) {
    if (codex) {
      const bitmap = await createImageBitmap(file);
      try {
        result.images = [snapshot(bitmap, bitmap.width, bitmap.height)];
        result.kind = "图片";
      } finally {
        bitmap.close();
      }
    } else {
      const url = URL.createObjectURL(file);
      try {
        const { recognizeSelectionImageText } =
          await import("./selection-image-text.js");
        result.text = await recognizeSelectionImageText(
          url,
          { rotation: 0, flipX: false, flipY: false },
          signal,
          () => {},
        );
        result.kind = "OCR 文字";
      } finally {
        URL.revokeObjectURL(url);
      }
    }
  } else if (ext === "pdf") {
    result.text = await pdfText(file);
    result.kind = "PDF 文字";
  } else if (ext === "docx") {
    result.text = await wordText(file);
    result.kind = "Word 正文";
  } else if (["txt", "md", "csv", "json", "vtt", "srt"].includes(ext))
    result.text = await file.text();
  else throw Error("暂不支持这种附件，音视频可添加 SRT 或 VTT 字幕。");
  result.text = result.text.replaceAll("\0", "").trim();
  if (result.text.length > 500000)
    throw Error("正文超过 50 万字，请拆分后再添加");
  if (!result.images.length && !result.text)
    throw Error("没有读到文字。扫描件请转为图片后添加。");
  return result;
}
