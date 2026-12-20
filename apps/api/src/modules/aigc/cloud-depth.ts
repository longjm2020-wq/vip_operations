import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { cpus, tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { runMedia } from "../workspace/agent-media.js";

/** 云端免密钥深度推理实际使用的引擎标识 */
export type CloudDepthEngineUsed = "depth_anything_v2" | "heuristic_fallback";

export interface EstimateDepthOptions {
  /** 允许在缓存缺失时从 HuggingFace / 镜像下载模型权重 */
  allowRemoteModel?: boolean;
  /** 目标输出宽度（可选，未传则跟随输入原图宽度，保证偶数） */
  targetWidth?: number;
  /** 目标输出高度（可选，未传则跟随输入原图高度，保证偶数） */
  targetHeight?: number;
  /** 单次远端模型加载超时时间（毫秒），默认 45000 */
  remoteTimeoutMs?: number;
}

export interface EstimateDepthResult {
  depthPngBuffer: Buffer;
  engineUsed: CloudDepthEngineUsed;
  width: number;
  height: number;
}

export interface RenderGreyboxFromImageOptions extends EstimateDepthOptions {
  durationSec?: number;
  aspectRatio?: string;
  cameraHint?: string;
}

export interface RenderGreyboxFromImageResult {
  outMp4Path: string;
  engineUsed: CloudDepthEngineUsed;
  depthPngBuffer: Buffer;
}

export interface RenderGreyboxFromVideoOptions extends EstimateDepthOptions {
  durationSec?: number;
  maxWidth?: number;
  maxHeight?: number;
  /** EMA 时序平滑系数，越大越贴近当前帧，默认 0.65 */
  emaAlpha?: number;
}

export interface RenderGreyboxFromVideoResult {
  outMp4Path: string;
  engineUsed: CloudDepthEngineUsed;
  frameCount: number;
}

interface DepthFieldResult {
  values: Float32Array;
  width: number;
  height: number;
  engineUsed: CloudDepthEngineUsed;
}

type DepthPipelineFn = (input: unknown) => Promise<{
  depth?: { data: Uint8Array | Uint8ClampedArray | Float32Array; width: number; height: number; channels?: number };
  predicted_depth?: { data: Float32Array | Float64Array | Int32Array | Uint8Array; dims: number[] };
}>;

const DEPTH_MODEL_ID = "onnx-community/depth-anything-v2-small";
const REMOTE_HOSTS = ["https://huggingface.co/", "https://hf-mirror.com/"] as const;
const MAX_INFER_SIDE = 518;
const MAX_VIDEO_FRAMES = 18;
const DEFAULT_REMOTE_TIMEOUT_MS = 45_000;

let cachedPipeline: DepthPipelineFn | null = null;
let cachedLoadPromise: Promise<DepthPipelineFn | null> | null = null;
let lastLoadFailedAt = 0;
const LOAD_RETRY_COOLDOWN_MS = 5 * 60_000;

// 进程内轻量串行锁，避免多路并发前向推理争抢 ONNX 会话内存
let inferenceTail: Promise<unknown> = Promise.resolve();

function runExclusive<T>(task: () => Promise<T>): Promise<T> {
  const next = inferenceTail.then(task, task);
  inferenceTail = next.catch(() => undefined);
  return next;
}

function toEven(value: number, min = 16): number {
  const rounded = Math.round(value);
  const clamped = Math.max(min, rounded);
  return clamped % 2 === 0 ? clamped : clamped - 1;
}

function depthTargetSizeByAspect(aspectRatio?: string): { width: number; height: number } {
  switch (aspectRatio) {
    case "16:9":
      return { width: 960, height: 544 };
    case "4:3":
      return { width: 768, height: 576 };
    case "3:4":
      return { width: 576, height: 768 };
    case "1:1":
      return { width: 720, height: 720 };
    default:
      return { width: 544, height: 960 };
  }
}

function fitEvenDimensions(
  width: number,
  height: number,
  maxSide: number,
): { width: number; height: number } {
  const w = Math.max(16, width || 544);
  const h = Math.max(16, height || 960);
  const scale = Math.min(1, maxSide / Math.max(w, h));
  return {
    width: toEven(w * scale),
    height: toEven(h * scale),
  };
}

function remoteModelAllowed(opts?: { allowRemoteModel?: boolean }): boolean {
  if (opts?.allowRemoteModel === false) return false;
  if (process.env.XUTI_DEPTH_DISABLE_REMOTE === "1") return false;
  return true;
}

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  return new Promise<T>((resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`${label}超时（>${Math.round(ms / 1000)}s）`)), ms);
    promise.then(
      (val) => {
        if (timer) clearTimeout(timer);
        resolve(val);
      },
      (err) => {
        if (timer) clearTimeout(timer);
        reject(err);
      },
    );
  });
}

/** 懒加载 Depth Anything V2 Small (q8 ONNX) 单例，支持 HuggingFace 官方与镜像站双源自动容灾 */
async function loadDepthPipeline(opts?: {
  allowRemoteModel?: boolean;
  remoteTimeoutMs?: number;
}): Promise<DepthPipelineFn | null> {
  if (cachedPipeline) return cachedPipeline;
  const allowRemote = remoteModelAllowed(opts);
  if (!allowRemote) return null;
  if (Date.now() - lastLoadFailedAt < LOAD_RETRY_COOLDOWN_MS) return null;
  if (cachedLoadPromise) return cachedLoadPromise;

  const timeoutMs = Math.max(5_000, opts?.remoteTimeoutMs ?? DEFAULT_REMOTE_TIMEOUT_MS);
  const threads = Math.max(1, Math.min(4, cpus().length || 2));

  cachedLoadPromise = (async () => {
    try {
      // 动态 import 确保不会拖慢服务冷启动，也不会被打入前端 Vite 产物
      const transformers = (await import("@huggingface/transformers")) as Record<string, any>;
      const env = transformers.env as Record<string, any> | undefined;
      const createPipeline = transformers.pipeline as (
        task: string,
        model: string,
        options?: Record<string, unknown>,
      ) => Promise<DepthPipelineFn>;

      if (env) {
        env.cacheDir = process.env.XUTI_DEPTH_CACHE_DIR || join(tmpdir(), "xuti-depth-cache");
        env.allowLocalModels = true;
        env.allowRemoteModels = true;
        if (env.backends?.onnx?.wasm) {
          env.backends.onnx.wasm.numThreads = threads;
        }
      }

      for (const host of REMOTE_HOSTS) {
        try {
          if (env) env.remoteHost = host;
          const estimator = await withTimeout(
            createPipeline("depth-estimation", DEPTH_MODEL_ID, {
              dtype: "q8",
              session_options: { intraOpNumThreads: threads },
            }),
            timeoutMs,
            `加载深度模型(${host})`,
          );
          cachedPipeline = estimator;
          return estimator;
        } catch (err) {
          console.warn(
            `[cloud-depth] 从 ${host} 加载 Depth Anything V2 失败，尝试备源或降级:`,
            err instanceof Error ? err.message : String(err),
          );
        }
      }
      lastLoadFailedAt = Date.now();
      return null;
    } catch (err) {
      lastLoadFailedAt = Date.now();
      console.warn(
        "[cloud-depth] 初始化 @huggingface/transformers 失败，启用启发式深度估计兜底:",
        err instanceof Error ? err.message : String(err),
      );
      return null;
    } finally {
      cachedLoadPromise = null;
    }
  })();

  return cachedLoadPromise;
}

/** 使用 2%～98% 分位数线性拉伸浮点数组到 [0, 1]，增强灰模层次对比度 */
function normalizeQuantileField(src: Float32Array): Float32Array {
  const n = src.length;
  if (!n) return new Float32Array(0);
  const sampleStep = Math.max(1, Math.floor(n / 4096));
  const samples: number[] = [];
  for (let i = 0; i < n; i += sampleStep) {
    const v = src[i];
    if (Number.isFinite(v)) samples.push(v);
  }
  if (!samples.length) return new Float32Array(n);
  samples.sort((a, b) => a - b);
  const pLow = samples[Math.floor((samples.length - 1) * 0.02)] ?? 0;
  const pHigh = samples[Math.floor((samples.length - 1) * 0.98)] ?? pLow + 1;
  const span = pHigh - pLow;
  const out = new Float32Array(n);
  if (span <= 1e-6) {
    out.fill(0.5);
    return out;
  }
  for (let i = 0; i < n; i++) {
    const norm = (src[i] - pLow) / span;
    out[i] = norm < 0 ? 0 : norm > 1 ? 1 : norm;
  }
  return out;
}

/** 将归一化 [0, 1] 深度场缩放并编码为 8-bit 单通道灰度 PNG */
async function depthFieldToPng(
  field: Float32Array,
  srcWidth: number,
  srcHeight: number,
  outWidth: number,
  outHeight: number,
): Promise<Buffer> {
  const gray = Buffer.allocUnsafe(srcWidth * srcHeight);
  for (let i = 0; i < gray.length; i++) {
    const v = field[i];
    gray[i] = v <= 0 ? 0 : v >= 1 ? 255 : Math.round(v * 255);
  }
  const pipeline = sharp(gray, {
    raw: { width: srcWidth, height: srcHeight, channels: 1 },
  });
  if (srcWidth !== outWidth || srcHeight !== outHeight) {
    pipeline.resize(outWidth, outHeight, { fit: "fill", kernel: "lanczos3" });
  }
  return pipeline.toColorspace("b-w").png().toBuffer();
}

/**
 * 启发式多特征深度估计器（远端 ONNX 模型不可用或离线测试时的优雅兜底）：
 * 融合高斯模糊差分（前景细节突显）、中心前景高斯先验与纵向地面透视梯度。
 */
async function estimateHeuristicDepthField(
  rgbBuffer: Buffer,
  width: number,
  height: number,
): Promise<DepthFieldResult> {
  const baseSharp = sharp(rgbBuffer, {
    raw: { width, height, channels: 3 },
  }).grayscale();

  const [lumaRaw, blurFineRaw, blurCoarseRaw] = await Promise.all([
    baseSharp.clone().raw().toBuffer(),
    baseSharp.clone().blur(2).raw().toBuffer(),
    baseSharp.clone().blur(9).raw().toBuffer(),
  ]);

  const total = width * height;
  const raw = new Float32Array(total);
  const cx = (width - 1) / 2;
  const cy = (height - 1) / 2;
  const rx = Math.max(1, width * 0.42);
  const ry = Math.max(1, height * 0.48);

  for (let y = 0; y < height; y++) {
    const verticalPersp = height > 1 ? y / (height - 1) : 0.5;
    const dyNorm = (y - cy) / ry;
    const dySq = dyNorm * dyNorm;
    for (let x = 0; x < width; x++) {
      const idx = y * width + x;
      const dxNorm = (x - cx) / rx;
      // 中心主体前景先验：越靠近画面中部越偏亮（近景）
      const centerPrior = Math.exp(-0.5 * (dxNorm * dxNorm + dySq * 0.85));
      // 多尺度高斯模糊差分提取纹理与边缘显著度（前景通常锐利，背景相对平滑）
      const dog =
        Math.abs((lumaRaw[idx] ?? 0) - (blurFineRaw[idx] ?? 0)) * 0.6 +
        Math.abs((blurFineRaw[idx] ?? 0) - (blurCoarseRaw[idx] ?? 0)) * 0.4;
      const edgeCue = Math.min(1, dog / 48);
      // 轻微亮度结构补偿避免全黑区域丢失立体层次
      const lumaCue = (blurCoarseRaw[idx] ?? 0) / 255;
      raw[idx] =
        0.44 * centerPrior +
        0.26 * verticalPersp +
        0.2 * edgeCue +
        0.1 * lumaCue;
    }
  }

  const normalized = normalizeQuantileField(raw);
  // 轻量平滑消除高频噪点，形成连贯柔和的灰模过渡
  const tmpBuf = Buffer.allocUnsafe(total);
  for (let i = 0; i < total; i++) {
    tmpBuf[i] = Math.round(normalized[i] * 255);
  }
  const smoothed = await sharp(tmpBuf, {
    raw: { width, height, channels: 1 },
  })
    .blur(1.1)
    .raw()
    .toBuffer();

  const values = new Float32Array(total);
  for (let i = 0; i < total; i++) {
    values[i] = (smoothed[i] ?? 0) / 255;
  }

  return {
    values,
    width,
    height,
    engineUsed: "heuristic_fallback",
  };
}

/** 对单张图片缓冲区输出归一化浮点深度场（优先 Depth Anything V2，失败自动降级兜底） */
async function estimateImageDepthField(
  imageBuffer: Buffer,
  opts?: EstimateDepthOptions,
): Promise<{
  field: DepthFieldResult;
  outWidth: number;
  outHeight: number;
}> {
  const meta = await sharp(imageBuffer).metadata();
  const origW = Math.max(16, meta.width || 544);
  const origH = Math.max(16, meta.height || 960);
  const outWidth = toEven(opts?.targetWidth || origW);
  const outHeight = toEven(opts?.targetHeight || origH);

  const inferSize = fitEvenDimensions(origW, origH, MAX_INFER_SIDE);
  const { data: rgbBuffer, info } = await sharp(imageBuffer)
    .rotate()
    .flatten({ background: { r: 0, g: 0, b: 0 } })
    .removeAlpha()
    .toColorspace("srgb")
    .resize(inferSize.width, inferSize.height, { fit: "fill" })
    .raw()
    .toBuffer({ resolveWithObject: true });

  const estimator = await loadDepthPipeline(opts);
  if (estimator) {
    try {
      const transformers = (await import("@huggingface/transformers")) as Record<string, any>;
      const RawImage = transformers.RawImage as new (
        data: Uint8ClampedArray,
        width: number,
        height: number,
        channels: number,
      ) => unknown;
      const rawImg = new RawImage(
        new Uint8ClampedArray(rgbBuffer.buffer, rgbBuffer.byteOffset, rgbBuffer.byteLength),
        info.width,
        info.height,
        3,
      );

      const output = await runExclusive(() => estimator(rawImg));
      if (output?.predicted_depth?.data && output.predicted_depth.dims?.length >= 2) {
        const dims = output.predicted_depth.dims;
        const dh = dims[dims.length - 2];
        const dw = dims[dims.length - 1];
        const rawFloat = Float32Array.from(output.predicted_depth.data as ArrayLike<number>);
        return {
          field: {
            values: normalizeQuantileField(rawFloat),
            width: dw,
            height: dh,
            engineUsed: "depth_anything_v2",
          },
          outWidth,
          outHeight,
        };
      }
      if (output?.depth?.data && output.depth.width && output.depth.height) {
        const { width: dw, height: dh, data, channels = 1 } = output.depth;
        const rawFloat = new Float32Array(dw * dh);
        for (let i = 0; i < dw * dh; i++) {
          rawFloat[i] = Number(data[i * channels] ?? 0);
        }
        return {
          field: {
            values: normalizeQuantileField(rawFloat),
            width: dw,
            height: dh,
            engineUsed: "depth_anything_v2",
          },
          outWidth,
          outHeight,
        };
      }
    } catch (err) {
      console.warn(
        "[cloud-depth] Depth Anything V2 前向推理异常，降级使用启发式深度估计:",
        err instanceof Error ? err.message : String(err),
      );
    }
  }

  const fallbackField = await estimateHeuristicDepthField(
    rgbBuffer,
    info.width,
    info.height,
  );
  return {
    field: fallbackField,
    outWidth,
    outHeight,
  };
}

/** 估计单幅图片深度图并输出 8-bit 灰度 PNG Buffer */
export async function estimateImageDepthMap(
  imageBuffer: Buffer,
  opts: EstimateDepthOptions = {},
): Promise<EstimateDepthResult> {
  const { field, outWidth, outHeight } = await estimateImageDepthField(imageBuffer, opts);
  const depthPngBuffer = await depthFieldToPng(
    field.values,
    field.width,
    field.height,
    outWidth,
    outHeight,
  );
  return {
    depthPngBuffer,
    engineUsed: field.engineUsed,
    width: outWidth,
    height: outHeight,
  };
}

/** 将单幅分镜图直接推理为 24fps H.264 深度灰模预演 MP4（免 RunningHub 密钥） */
export async function renderDepthGreyboxFromImage(
  imageBuffer: Buffer,
  outMp4Path: string,
  opts: RenderGreyboxFromImageOptions = {},
): Promise<RenderGreyboxFromImageResult> {
  const { width, height } = depthTargetSizeByAspect(opts.aspectRatio);
  const durSec = Math.max(3, Math.min(8, Math.round(opts.durationSec || 5)));
  const fps = 24;
  const totalFrames = durSec * fps;
  const hint = String(opts.cameraHint || "");
  const isPullOut = /拉远|缓拉|后拉|pull\s*out/i.test(hint);
  const isPan = /横移|跟拍|平移|pan/i.test(hint);
  const zExpr = isPullOut
    ? "if(eq(on,0),1.14,max(1.0,zoom-0.0012))"
    : "min(zoom+0.0012,1.14)";
  const xExpr = isPan
    ? `max(0,min(iw-iw/zoom,(iw-iw/zoom)*on/${totalFrames}))`
    : "iw/2-(iw/zoom/2)";
  const yExpr = "ih/2-(ih/zoom/2)";

  const { depthPngBuffer, engineUsed } = await estimateImageDepthMap(imageBuffer, {
    allowRemoteModel: opts.allowRemoteModel,
    remoteTimeoutMs: opts.remoteTimeoutMs,
    targetWidth: width,
    targetHeight: height,
  });

  const tempDir = await mkdtemp(join(tmpdir(), "xuti-cloud-depth-img-"));
  try {
    const imgPath = join(tempDir, "depth.png");
    await sharp(depthPngBuffer)
      .resize({
        width: width * 2,
        height: height * 2,
        fit: "cover",
        position: "centre",
      })
      .toColorspace("b-w")
      .png()
      .toFile(imgPath);

    const vf = `zoompan=z='${zExpr}':x='${xExpr}':y='${yExpr}':d=${totalFrames}:s=${width}x${height}:fps=${fps},format=yuv420p`;
    await runMedia(
      [
        "-y",
        "-loop",
        "1",
        "-i",
        imgPath,
        "-vf",
        vf,
        "-frames:v",
        String(totalFrames),
        "-c:v",
        "libx264",
        "-pix_fmt",
        "yuv420p",
        "-crf",
        "23",
        "-movflags",
        "+faststart",
        "-an",
        outMp4Path,
      ],
      undefined,
      90_000,
    );

    return {
      outMp4Path,
      engineUsed,
      depthPngBuffer,
    };
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
}

/** 解析 FFmpeg 探测日志中的视频时长与宽高 */
function parseBasicVideoInfo(log: string): {
  durationSec?: number;
  width?: number;
  height?: number;
} {
  let durationSec: number | undefined;
  const durMatch = log.match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/);
  if (durMatch) {
    const parsed =
      Number(durMatch[1]) * 3600 + Number(durMatch[2]) * 60 + Number(durMatch[3]);
    if (Number.isFinite(parsed) && parsed > 0) durationSec = parsed;
  }
  let width: number | undefined;
  let height: number | undefined;
  const videoLine = log
    .split(/\r?\n/)
    .find((line) => /Stream\s+#/i.test(line) && /Video:/i.test(line));
  if (videoLine) {
    const sizeMatch = videoLine.match(/,\s*([1-9]\d{1,4})x([1-9]\d{1,4})(?=[\s,\[]|$)/);
    if (sizeMatch) {
      width = Number(sizeMatch[1]);
      height = Number(sizeMatch[2]);
    }
  }
  return { durationSec, width, height };
}

/**
 * 从现有视频低帧率抽帧并逐帧执行深度估计 + EMA 时序平滑（alpha=0.65），
 * 再由 FFmpeg 重新编码为 24fps H.264 灰模预演 MP4。
 */
export async function renderDepthGreyboxFromVideo(
  sourceVideoPath: string,
  outMp4Path: string,
  opts: RenderGreyboxFromVideoOptions = {},
): Promise<RenderGreyboxFromVideoResult> {
  const alpha = Math.max(0.1, Math.min(1, opts.emaAlpha ?? 0.65));
  let probeLog = "";
  try {
    probeLog = await runMedia(
      ["-hide_banner", "-i", sourceVideoPath, "-t", "0.1", "-f", "null", "-"],
      undefined,
      20_000,
    );
  } catch (err) {
    probeLog = err instanceof Error ? err.message : "";
  }
  const info = parseBasicVideoInfo(probeLog);
  const durSec = Math.max(
    1,
    Math.min(12, opts.durationSec || info.durationSec || 5),
  );
  const maxSide = Math.max(256, Math.min(960, Math.max(opts.maxWidth || 768, opts.maxHeight || 768)));
  const outSize = fitEvenDimensions(info.width || 544, info.height || 960, maxSide);
  const extractFps = Math.max(2, Math.min(4, Math.floor(MAX_VIDEO_FRAMES / durSec)));

  const tempDir = await mkdtemp(join(tmpdir(), "xuti-cloud-depth-vid-"));
  const srcFramesDir = join(tempDir, "src");
  const depthFramesDir = join(tempDir, "depth");
  try {
    await Promise.all([
      mkdir(srcFramesDir, { recursive: true }),
      mkdir(depthFramesDir, { recursive: true }),
    ]);

    await runMedia(
      [
        "-y",
        "-i",
        sourceVideoPath,
        "-t",
        String(durSec),
        "-map",
        "0:v:0",
        "-an",
        "-vf",
        `fps=${extractFps},scale=${outSize.width}:${outSize.height}:force_original_aspect_ratio=decrease:force_divisible_by=2`,
        "-frames:v",
        String(MAX_VIDEO_FRAMES),
        join(srcFramesDir, "frame-%03d.png"),
      ],
      undefined,
      90_000,
    );

    const frameFiles = (await readdir(srcFramesDir))
      .filter((f) => /^frame-\d+\.png$/i.test(f))
      .sort();
    if (!frameFiles.length) {
      throw new Error("无法从源视频抽取有效画面帧");
    }

    const firstFrameMeta = await sharp(join(srcFramesDir, frameFiles[0])).metadata();
    const frameOutSize = {
      width: toEven(firstFrameMeta.width || outSize.width),
      height: toEven(firstFrameMeta.height || outSize.height),
    };

    let emaValues: Float32Array | null = null;
    let emaWidth = 0;
    let emaHeight = 0;
    let engineUsed: CloudDepthEngineUsed = "heuristic_fallback";

    for (let i = 0; i < frameFiles.length; i++) {
      const frameBuf = await readFile(join(srcFramesDir, frameFiles[i]));
      const { field } = await estimateImageDepthField(frameBuf, {
        allowRemoteModel: opts.allowRemoteModel,
        remoteTimeoutMs: opts.remoteTimeoutMs,
        targetWidth: frameOutSize.width,
        targetHeight: frameOutSize.height,
      });
      if (i === 0) {
        engineUsed = field.engineUsed;
      } else if (field.engineUsed === "depth_anything_v2") {
        engineUsed = "depth_anything_v2";
      }

      let smoothed = field.values;
      if (
        emaValues &&
        emaWidth === field.width &&
        emaHeight === field.height &&
        emaValues.length === field.values.length
      ) {
        const blended = new Float32Array(field.values.length);
        const invAlpha = 1 - alpha;
        for (let p = 0; p < field.values.length; p++) {
          blended[p] = alpha * field.values[p] + invAlpha * emaValues[p];
        }
        smoothed = blended;
      }
      emaValues = smoothed;
      emaWidth = field.width;
      emaHeight = field.height;

      const png = await depthFieldToPng(
        smoothed,
        field.width,
        field.height,
        frameOutSize.width,
        frameOutSize.height,
      );
      await writeFile(join(depthFramesDir, `depth-${String(i + 1).padStart(3, "0")}.png`), png);
    }

    const inputFps = Math.max(0.5, Number((frameFiles.length / durSec).toFixed(3)));
    await runMedia(
      [
        "-y",
        "-framerate",
        String(inputFps),
        "-i",
        join(depthFramesDir, "depth-%03d.png"),
        "-vf",
        `scale=${frameOutSize.width}:${frameOutSize.height}:force_divisible_by=2,fps=24,format=yuv420p`,
        "-c:v",
        "libx264",
        "-pix_fmt",
        "yuv420p",
        "-crf",
        "23",
        "-movflags",
        "+faststart",
        "-an",
        outMp4Path,
      ],
      undefined,
      90_000,
    );

    return {
      outMp4Path,
      engineUsed,
      frameCount: frameFiles.length,
    };
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
}
