/**
 * 0 Token 云端开源 ONNX 物理锁脸与 512 维人脸一致性自动质检引擎。
 *
 * 设计要点：
 * 1. 通过 @huggingface/transformers 解析同锁文件内已存在的 onnxruntime-node，零修改 package.json 与 pnpm-lock.yaml；
 * 2. 模型按需从公开镜像三源容灾懒下载至临时缓存目录，并发去重且 .part 原子落盘；
 * 3. 进程内互斥锁串行推理，空闲 5 分钟自动释放大模型会话以控制容器常驻内存；
 * 4. 全部几何变换、Protobuf emap 解析、YuNet 解码与肤色光影匹配均为纯 TypeScript 实现，便于单元测试验证。
 */
import { createWriteStream } from "node:fs";
import fs from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import sharp from "sharp";

export type Point2D = [number, number];
export type Affine2x3 = [number, number, number, number, number, number];

export interface DetectedFace {
  x: number;
  y: number;
  width: number;
  height: number;
  score: number;
  /** 顺序：右眼、左眼、鼻尖、右嘴角、左嘴角（图像视角：左到右） */
  landmarks: [Point2D, Point2D, Point2D, Point2D, Point2D];
}

export interface FaceIdentityScore {
  score: number;
  status: "pass" | "warn" | "fail";
  label: string;
}

export interface VerifyFaceIdentityResult {
  detected: boolean;
  skipped?: boolean;
  status: "pass" | "warn" | "fail";
  score: number;
  cosine: number | null;
  label: string;
  detail: string;
  durationMs: number;
}

export interface SwapFacePhysicalResult {
  buffer: Buffer;
  width: number;
  height: number;
  enhanced: boolean;
  provider: string;
  beforeCosine: number | null;
  afterCosine: number | null;
  beforeScore: number;
  afterScore: number;
  durationMs: number;
}

type OrtTensorLike = {
  data: Float32Array | Uint16Array | Float64Array | Int32Array;
  dims: readonly number[];
  type?: string;
};

type OrtSessionLike = {
  inputNames: readonly string[];
  outputNames: readonly string[];
  inputMetadata?: Record<string, { type?: string; dimensions?: readonly (number | string)[] }>;
  run: (feeds: Record<string, unknown>) => Promise<Record<string, OrtTensorLike>>;
  release?: () => Promise<void>;
};

type OrtModuleLike = {
  InferenceSession: {
    create: (modelPath: string, options?: Record<string, unknown>) => Promise<OrtSessionLike>;
  };
  Tensor: new (type: string, data: Float32Array | Uint16Array, dims: readonly number[]) => unknown;
};

interface ModelSpec {
  id: "yunet" | "arcface" | "inswapper" | "gfpgan";
  fileName: string;
  minBytes: number;
  urls: string[];
  optional?: boolean;
}

/** 标准 ArcFace 112x112 5 点对齐模板 */
export const ARCFACE_DST_112: readonly Point2D[] = [
  [38.2946, 51.6963],
  [73.5318, 51.5014],
  [56.0252, 71.7366],
  [41.5493, 92.3655],
  [70.7299, 92.2041],
];

/** 标准 inswapper 128x128 5 点对齐模板 */
export const INSWAPPER_DST_128: readonly Point2D[] = ARCFACE_DST_112.map(
  ([x, y]) => [x + 8.0, y] as Point2D,
);

/** 标准 GFPGAN 512x512 5 点对齐模板 */
export const GFPGAN_DST_512: readonly Point2D[] = INSWAPPER_DST_128.map(
  ([x, y]) => [x * 4.0, y * 4.0] as Point2D,
);

const MODEL_SPECS: Record<ModelSpec["id"], ModelSpec> = {
  yunet: {
    id: "yunet",
    fileName: "yunet-face.onnx",
    minBytes: 150 * 1024,
    urls: [
      "https://huggingface.co/opencv/face_detection_yunet/resolve/main/face_detection_yunet_2023mar.onnx",
      "https://hf-mirror.com/opencv/face_detection_yunet/resolve/main/face_detection_yunet_2023mar.onnx",
      "https://raw.githubusercontent.com/opencv/opencv_zoo/main/models/face_detection_yunet/face_detection_yunet_2023mar.onnx",
    ],
  },
  arcface: {
    id: "arcface",
    fileName: "arcface_w600k_r50.onnx",
    minBytes: 100 * 1024 * 1024,
    urls: [
      "https://huggingface.co/facefusion/models-3.0.0/resolve/main/arcface_w600k_r50.onnx",
      "https://hf-mirror.com/facefusion/models-3.0.0/resolve/main/arcface_w600k_r50.onnx",
      "https://github.com/facefusion/facefusion-assets/releases/download/models-3.0.0/arcface_w600k_r50.onnx",
    ],
  },
  inswapper: {
    id: "inswapper",
    fileName: "inswapper_128_fp16.onnx",
    minBytes: 200 * 1024 * 1024,
    urls: [
      "https://huggingface.co/facefusion/models-3.0.0/resolve/main/inswapper_128_fp16.onnx",
      "https://hf-mirror.com/facefusion/models-3.0.0/resolve/main/inswapper_128_fp16.onnx",
      "https://github.com/facefusion/facefusion-assets/releases/download/models-3.0.0/inswapper_128_fp16.onnx",
    ],
  },
  gfpgan: {
    id: "gfpgan",
    fileName: "gfpgan_1.4.onnx",
    minBytes: 250 * 1024 * 1024,
    optional: true,
    urls: [
      "https://huggingface.co/facefusion/models-3.0.0/resolve/main/gfpgan_1.4.onnx",
      "https://hf-mirror.com/facefusion/models-3.0.0/resolve/main/gfpgan_1.4.onnx",
      "https://github.com/facefusion/facefusion-assets/releases/download/models-3.0.0/gfpgan_1.4.onnx",
    ],
  },
};

const IDLE_RELEASE_MS = 5 * 60 * 1000;
const MODEL_DIR = process.env.XUTI_FACE_MODEL_DIR || path.join(os.tmpdir(), "xuti-face-models");

let cachedOrt: OrtModuleLike | null = null;
const inFlightDownloads = new Map<string, Promise<string>>();
const sessions = new Map<ModelSpec["id"], { session: OrtSessionLike; lastUsedAt: number }>();
let cachedEmap: Float32Array | null = null;
let idleTimer: ReturnType<typeof setTimeout> | null = null;
let exclusiveQueue: Promise<void> = Promise.resolve();

/** 进程内串行互斥锁，避免多请求并发推理导致 CPU 抖动或内存峰值 OOM。 */
function runExclusive<T>(task: () => Promise<T>): Promise<T> {
  const next = exclusiveQueue.then(task, task);
  exclusiveQueue = next.then(
    () => undefined,
    () => undefined,
  );
  return next;
}

/** 零改依赖加载与 @huggingface/transformers 同锁文件的 onnxruntime-node。 */
function loadOrt(): OrtModuleLike {
  if (cachedOrt) return cachedOrt;
  const req = createRequire(import.meta.resolve("@huggingface/transformers"));
  const mod = req("onnxruntime-node") as OrtModuleLike;
  if (!mod || typeof mod.InferenceSession?.create !== "function" || typeof mod.Tensor !== "function") {
    throw new Error("onnxruntime-node 加载异常：缺少 InferenceSession 或 Tensor 导出");
  }
  cachedOrt = mod;
  return mod;
}

function scheduleIdleRelease(): void {
  if (idleTimer) clearTimeout(idleTimer);
  idleTimer = setTimeout(() => {
    void releaseIdleSessions();
  }, IDLE_RELEASE_MS);
  if (typeof idleTimer.unref === "function") idleTimer.unref();
}

async function releaseIdleSessions(): Promise<void> {
  const now = Date.now();
  const heavyIds: ModelSpec["id"][] = ["inswapper", "gfpgan"];
  for (const id of heavyIds) {
    const entry = sessions.get(id);
    if (!entry) continue;
    if (now - entry.lastUsedAt >= IDLE_RELEASE_MS) {
      sessions.delete(id);
      if (id === "inswapper") cachedEmap = null;
      await entry.session.release?.().catch(() => undefined);
    }
  }
  if (sessions.has("inswapper") || sessions.has("gfpgan")) {
    scheduleIdleRelease();
  }
}

async function fileSizeIfValid(filePath: string, minBytes: number): Promise<number | null> {
  try {
    const stat = await fs.stat(filePath);
    if (stat.isFile() && stat.size >= minBytes) return stat.size;
    return null;
  } catch {
    return null;
  }
}

/** 按需下载 ONNX 模型（三源容灾 + 并发去重 + .part 原子替换）。 */
async function ensureModelFile(id: ModelSpec["id"]): Promise<string> {
  const spec = MODEL_SPECS[id];
  const targetPath = path.join(MODEL_DIR, spec.fileName);
  if ((await fileSizeIfValid(targetPath, spec.minBytes)) !== null) {
    return targetPath;
  }
  const existing = inFlightDownloads.get(id);
  if (existing) return existing;

  const task = (async () => {
    await fs.mkdir(MODEL_DIR, { recursive: true });
    let lastError: unknown = null;
    for (const url of spec.urls) {
      const partPath = `${targetPath}.part.${process.pid}.${Math.random().toString(16).slice(2, 10)}`;
      try {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 180_000);
        try {
          const resp = await fetch(url, {
            redirect: "follow",
            signal: controller.signal,
            headers: { "User-Agent": "XutiFaceLock/1.0" },
          });
          if (!resp.ok || !resp.body) {
            throw new Error(`HTTP ${resp.status} @ ${url}`);
          }
          const nodeStream = Readable.fromWeb(resp.body as import("node:stream/web").ReadableStream<Uint8Array>);
          await pipeline(nodeStream, createWriteStream(partPath));
        } finally {
          clearTimeout(timeout);
        }
        const size = await fileSizeIfValid(partPath, spec.minBytes);
        if (size === null) {
          throw new Error(`下载文件不完整 @ ${url}`);
        }
        await fs.rename(partPath, targetPath);
        return targetPath;
      } catch (err) {
        lastError = err;
        await fs.rm(partPath, { force: true }).catch(() => undefined);
      }
    }
    throw new Error(
      `无法下载模型 ${spec.fileName}：${lastError instanceof Error ? lastError.message : String(lastError)}`,
    );
  })();

  inFlightDownloads.set(id, task);
  try {
    return await task;
  } finally {
    inFlightDownloads.delete(id);
  }
}

async function getSession(id: ModelSpec["id"]): Promise<OrtSessionLike> {
  const cached = sessions.get(id);
  if (cached) {
    cached.lastUsedAt = Date.now();
    scheduleIdleRelease();
    return cached.session;
  }
  const ort = loadOrt();
  const modelPath = await ensureModelFile(id);
  const session = await ort.InferenceSession.create(modelPath, {
    executionProviders: ["cpu"],
    graphOptimizationLevel: "all",
  });
  sessions.set(id, { session, lastUsedAt: Date.now() });
  scheduleIdleRelease();
  return session;
}

/** IEEE 754 半精度 float16 转 float32。 */
export function float16ToFloat32(bits: number): number {
  const h = bits & 0xffff;
  const sign = (h >>> 15) & 0x1;
  const exp = (h >>> 10) & 0x1f;
  const frac = h & 0x3ff;
  if (exp === 0) {
    if (frac === 0) return sign ? -0 : 0;
    return (sign ? -1 : 1) * Math.pow(2, -14) * (frac / 1024);
  }
  if (exp === 0x1f) {
    if (frac === 0) return sign ? -Infinity : Infinity;
    return NaN;
  }
  return (sign ? -1 : 1) * Math.pow(2, exp - 15) * (1 + frac / 1024);
}

/** IEEE 754 单精度 float32 转 float16（round-to-nearest-even）。 */
export function float32ToFloat16(val: number): number {
  const f32 = new Float32Array(1);
  const u32 = new Uint32Array(f32.buffer);
  f32[0] = val;
  const x = u32[0];
  const sign = (x >>> 16) & 0x8000;
  let exp = ((x >>> 23) & 0xff) - 127 + 15;
  let mant = x & 0x007fffff;

  if (exp <= 0) {
    if (exp < -10) return sign;
    mant |= 0x00800000;
    const shift = 14 - exp;
    let halfMant = mant >>> shift;
    if ((mant >>> (shift - 1)) & 1) {
      halfMant += 1;
    }
    return sign | halfMant;
  }
  if (exp === 0xff - 127 + 15) {
    if (mant === 0) return sign | 0x7c00;
    return sign | 0x7c00 | (mant >>> 13) | 1;
  }
  if (exp > 30) {
    return sign | 0x7c00;
  }
  let halfMant = mant >>> 13;
  if (mant & 0x00001000) {
    halfMant += 1;
    if (halfMant === 0x0400) {
      halfMant = 0;
      exp += 1;
      if (exp > 30) return sign | 0x7c00;
    }
  }
  return sign | (exp << 10) | halfMant;
}

function readVarint(buf: Uint8Array, pos: number, end: number): [number, number] {
  let result = 0;
  let shift = 0;
  let p = pos;
  while (p < end) {
    const b = buf[p++];
    if (shift < 28) {
      result |= (b & 0x7f) << shift;
    } else {
      result += (b & 0x7f) * Math.pow(2, shift);
    }
    if ((b & 0x80) === 0) return [result >>> 0, p];
    shift += 7;
    if (shift > 63) break;
  }
  throw new Error("Protobuf varint 解析越界");
}

function skipField(buf: Uint8Array, pos: number, end: number, wireType: number): number {
  if (wireType === 0) {
    const [, next] = readVarint(buf, pos, end);
    return next;
  }
  if (wireType === 1) return pos + 8;
  if (wireType === 2) {
    const [len, next] = readVarint(buf, pos, end);
    return next + len;
  }
  if (wireType === 5) return pos + 4;
  throw new Error(`不支持的 Protobuf wire type: ${wireType}`);
}

interface ParsedTensor {
  dims: number[];
  dataType: number;
  floatData: number[];
  rawOffset: number;
  rawLength: number;
}

function parseTensorProto(buf: Uint8Array, start: number, end: number): ParsedTensor {
  const dims: number[] = [];
  let dataType = 0;
  const floatData: number[] = [];
  let rawOffset = 0;
  let rawLength = 0;
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);

  let pos = start;
  while (pos < end) {
    const [tag, afterTag] = readVarint(buf, pos, end);
    const fieldNo = tag >>> 3;
    const wireType = tag & 0x07;
    pos = afterTag;

    if (fieldNo === 1 && wireType === 0) {
      const [d, next] = readVarint(buf, pos, end);
      dims.push(d);
      pos = next;
    } else if (fieldNo === 1 && wireType === 2) {
      const [len, subStart] = readVarint(buf, pos, end);
      let p = subStart;
      const subEnd = Math.min(end, subStart + len);
      while (p < subEnd) {
        const [d, next] = readVarint(buf, p, subEnd);
        dims.push(d);
        p = next;
      }
      pos = subEnd;
    } else if (fieldNo === 2 && wireType === 0) {
      const [dt, next] = readVarint(buf, pos, end);
      dataType = dt;
      pos = next;
    } else if (fieldNo === 4 && wireType === 5) {
      floatData.push(view.getFloat32(pos, true));
      pos += 4;
    } else if (fieldNo === 4 && wireType === 2) {
      const [len, subStart] = readVarint(buf, pos, end);
      const subEnd = Math.min(end, subStart + len);
      for (let p = subStart; p + 4 <= subEnd; p += 4) {
        floatData.push(view.getFloat32(p, true));
      }
      pos = subEnd;
    } else if (fieldNo === 9 && wireType === 2) {
      const [len, subStart] = readVarint(buf, pos, end);
      rawOffset = subStart;
      rawLength = Math.min(len, end - subStart);
      pos = subStart + rawLength;
    } else {
      pos = skipField(buf, pos, end, wireType);
    }
  }
  return { dims, dataType, floatData, rawOffset, rawLength };
}

function decodeParsedTensorToFloat32(buf: Uint8Array, tensor: ParsedTensor): Float32Array {
  const expected = 512 * 512;
  if (tensor.rawLength > 0) {
    const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    if (tensor.dataType === 1) {
      const count = Math.floor(tensor.rawLength / 4);
      const out = new Float32Array(count);
      for (let i = 0; i < count; i++) {
        out[i] = view.getFloat32(tensor.rawOffset + i * 4, true);
      }
      return out;
    }
    if (tensor.dataType === 10) {
      const count = Math.floor(tensor.rawLength / 2);
      const out = new Float32Array(count);
      for (let i = 0; i < count; i++) {
        out[i] = float16ToFloat32(view.getUint16(tensor.rawOffset + i * 2, true));
      }
      return out;
    }
    throw new Error(`不支持的 emap TensorProto data_type: ${tensor.dataType}`);
  }
  if (tensor.floatData.length > 0) {
    if (tensor.dataType === 10 && tensor.floatData.length !== expected) {
      throw new Error("float16 emap 缺少 raw_data");
    }
    return Float32Array.from(tensor.floatData);
  }
  throw new Error("未在 emap TensorProto 中找到有效权重数据");
}

/**
 * 零依赖解析 ONNX ModelProto，提取 inswapper 的 512x512 emap 投影矩阵（支持 fp32 与 fp16）。
 */
export function extractInswapperEmap(onnxBytes: Uint8Array): Float32Array {
  const end = onnxBytes.byteLength;
  let pos = 0;
  let graphStart = -1;
  let graphEnd = -1;

  while (pos < end) {
    const [tag, afterTag] = readVarint(onnxBytes, pos, end);
    const fieldNo = tag >>> 3;
    const wireType = tag & 0x07;
    pos = afterTag;
    if (fieldNo === 7 && wireType === 2) {
      const [len, subStart] = readVarint(onnxBytes, pos, end);
      graphStart = subStart;
      graphEnd = Math.min(end, subStart + len);
      break;
    }
    pos = skipField(onnxBytes, pos, end, wireType);
  }

  if (graphStart < 0 || graphEnd <= graphStart) {
    throw new Error("ONNX 文件中未找到 GraphProto (field 7)");
  }

  let lastInitSlice: [number, number] | null = null;
  let matched512x512: ParsedTensor | null = null;
  pos = graphStart;
  while (pos < graphEnd) {
    const [tag, afterTag] = readVarint(onnxBytes, pos, graphEnd);
    const fieldNo = tag >>> 3;
    const wireType = tag & 0x07;
    pos = afterTag;
    if (fieldNo === 5 && wireType === 2) {
      const [len, subStart] = readVarint(onnxBytes, pos, graphEnd);
      const subEnd = Math.min(graphEnd, subStart + len);
      lastInitSlice = [subStart, subEnd];
      // 快速匹配 512x512 initializer（兼容权重不在末尾的变体）
      if (len >= 512 * 512 * 2 && len <= 512 * 512 * 4 + 4096) {
        const candidate = parseTensorProto(onnxBytes, subStart, subEnd);
        if (candidate.dims.length === 2 && candidate.dims[0] === 512 && candidate.dims[1] === 512) {
          matched512x512 = candidate;
        }
      }
      pos = subEnd;
    } else {
      pos = skipField(onnxBytes, pos, graphEnd, wireType);
    }
  }

  const chosen =
    matched512x512 ||
    (lastInitSlice ? parseTensorProto(onnxBytes, lastInitSlice[0], lastInitSlice[1]) : null);
  if (!chosen) {
    throw new Error("ONNX GraphProto 中未找到任何 initializer");
  }
  const emap = decodeParsedTensorToFloat32(onnxBytes, chosen);
  if (emap.length !== 512 * 512) {
    throw new Error(`emap 尺寸异常，期望 262144，实际 ${emap.length}`);
  }
  return emap;
}

async function getInswapperEmap(): Promise<Float32Array> {
  if (cachedEmap) return cachedEmap;
  const modelPath = await ensureModelFile("inswapper");
  const bytes = await fs.readFile(modelPath);
  cachedEmap = extractInswapperEmap(bytes);
  return cachedEmap;
}

/**
 * 标准 2D Umeyama 相似变换（旋转 + 等比缩放 + 平移，无镜像翻转）。
 * 返回 [a, b, tx, c, d, ty]，满足 x' = a*x + b*y + tx, y' = c*x + d*y + ty。
 */
export function estimateSimilarityTransform5Pts(
  src: readonly Point2D[],
  dst: readonly Point2D[],
): Affine2x3 {
  const n = src.length;
  if (n < 2 || n !== dst.length) {
    throw new Error("相似变换至少需要 2 组等长对应点");
  }
  let meanSx = 0;
  let meanSy = 0;
  let meanDx = 0;
  let meanDy = 0;
  for (let i = 0; i < n; i++) {
    meanSx += src[i][0];
    meanSy += src[i][1];
    meanDx += dst[i][0];
    meanDy += dst[i][1];
  }
  meanSx /= n;
  meanSy /= n;
  meanDx /= n;
  meanDy /= n;

  // 在 2D 无反射相似变换下，最优 (a, c) 闭式解等价于正交 Procrustes SVD
  let varSrc = 0;
  let numCos = 0;
  let numSin = 0;
  for (let i = 0; i < n; i++) {
    const sx = src[i][0] - meanSx;
    const sy = src[i][1] - meanSy;
    const dx = dst[i][0] - meanDx;
    const dy = dst[i][1] - meanDy;
    varSrc += sx * sx + sy * sy;
    numCos += sx * dx + sy * dy;
    numSin += sx * dy - sy * dx;
  }
  if (varSrc < 1e-8) {
    return [1, 0, meanDx - meanSx, 0, 1, meanDy - meanSy];
  }
  const a = numCos / varSrc;
  const c = numSin / varSrc;
  const b = -c;
  const d = a;
  const tx = meanDx - (a * meanSx + b * meanSy);
  const ty = meanDy - (c * meanSx + d * meanSy);
  return [a, b, tx, c, d, ty];
}

/** 计算 2x3 仿射矩阵逆矩阵。 */
export function invertAffine2x3(m: Affine2x3): Affine2x3 {
  const [a, b, tx, c, d, ty] = m;
  const det = a * d - b * c;
  if (Math.abs(det) < 1e-12) {
    throw new Error("仿射矩阵奇异，无法求逆");
  }
  const invDet = 1 / det;
  const ia = d * invDet;
  const ib = -b * invDet;
  const ic = -c * invDet;
  const id = a * invDet;
  const itx = -(ia * tx + ib * ty);
  const ity = -(ic * tx + id * ty);
  return [ia, ib, itx, ic, id, ity];
}

function sampleBilinearRgb(
  rgb: Uint8Array,
  w: number,
  h: number,
  x: number,
  y: number,
): [number, number, number] {
  const cx = x < 0 ? 0 : x > w - 1 ? w - 1 : x;
  const cy = y < 0 ? 0 : y > h - 1 ? h - 1 : y;
  const x0 = Math.floor(cx);
  const y0 = Math.floor(cy);
  const x1 = x0 < w - 1 ? x0 + 1 : x0;
  const y1 = y0 < h - 1 ? y0 + 1 : y0;
  const fx = cx - x0;
  const fy = cy - y0;
  const w00 = (1 - fx) * (1 - fy);
  const w10 = fx * (1 - fy);
  const w01 = (1 - fx) * fy;
  const w11 = fx * fy;

  const i00 = (y0 * w + x0) * 3;
  const i10 = (y0 * w + x1) * 3;
  const i01 = (y1 * w + x0) * 3;
  const i11 = (y1 * w + x1) * 3;

  return [
    rgb[i00] * w00 + rgb[i10] * w10 + rgb[i01] * w01 + rgb[i11] * w11,
    rgb[i00 + 1] * w00 + rgb[i10 + 1] * w10 + rgb[i01 + 1] * w01 + rgb[i11 + 1] * w11,
    rgb[i00 + 2] * w00 + rgb[i10 + 2] * w10 + rgb[i01 + 2] * w01 + rgb[i11 + 2] * w11,
  ];
}

/** 按前向仿射矩阵将原图 RGB 区域双线性重采样至目标宽高。 */
export function warpAffineRgb(
  srcRgb: Uint8Array,
  srcW: number,
  srcH: number,
  dstW: number,
  dstH: number,
  forwardM: Affine2x3,
): Uint8Array {
  const [ia, ib, itx, ic, id, ity] = invertAffine2x3(forwardM);
  const out = new Uint8Array(dstW * dstH * 3);
  for (let y = 0; y < dstH; y++) {
    const baseSrcX = ib * y + itx;
    const baseSrcY = id * y + ity;
    for (let x = 0; x < dstW; x++) {
      const sx = ia * x + baseSrcX;
      const sy = ic * x + baseSrcY;
      const [r, g, b] = sampleBilinearRgb(srcRgb, srcW, srcH, sx, sy);
      const off = (y * dstW + x) * 3;
      out[off] = Math.max(0, Math.min(255, Math.round(r)));
      out[off + 1] = Math.max(0, Math.min(255, Math.round(g)));
      out[off + 2] = Math.max(0, Math.min(255, Math.round(b)));
    }
  }
  return out;
}

/**
 * 构建贴合五官内缩的柔和椭圆羽化蒙版，避免将发际线、耳环与衣领硬切进换脸区域。
 */
function buildSoftFaceMask(w: number, h: number): Float32Array {
  const mask = new Float32Array(w * h);
  const cx = w * 0.5;
  const cy = h * 0.52;
  const rx = w * 0.40;
  const ry = h * 0.43;
  const inner = 0.62;
  for (let y = 0; y < h; y++) {
    const ny = (y - cy) / ry;
    const edgeY = Math.min(y / (h * 0.08), (h - 1 - y) / (h * 0.08));
    for (let x = 0; x < w; x++) {
      const nx = (x - cx) / rx;
      const dist = Math.sqrt(nx * nx + ny * ny);
      let a: number;
      if (dist <= inner) a = 1;
      else if (dist >= 1.0) a = 0;
      else {
        const t = (dist - inner) / (1.0 - inner);
        // smoothstep 平滑过渡
        a = 1 - t * t * (3 - 2 * t);
      }
      const edgeX = Math.min(x / (w * 0.08), (w - 1 - x) / (w * 0.08));
      const borderFade = Math.max(0, Math.min(1, Math.min(edgeX, edgeY)));
      mask[y * w + x] = a * borderFade;
    }
  }
  return mask;
}

/**
 * 将对齐空间换脸结果做肤色光影匹配后，按逆仿射变换羽化贴回原分辨率底图。
 */
export function pasteBackWithColorMatch(
  baseRgb: Uint8Array,
  baseW: number,
  baseH: number,
  faceRgb: Uint8Array,
  faceW: number,
  faceH: number,
  forwardM: Affine2x3,
): Uint8Array {
  const out = new Uint8Array(baseRgb);
  const invM = invertAffine2x3(forwardM);
  const [ia, ib, itx, ic, id, ity] = invM;
  const mask = buildSoftFaceMask(faceW, faceH);

  // 在核心肤色区计算原底图与换脸图的逐通道均值/标准差
  const targetCrop = warpAffineRgb(baseRgb, baseW, baseH, faceW, faceH, forwardM);
  const meanF = [0, 0, 0];
  const meanT = [0, 0, 0];
  let sumW = 0;
  for (let i = 0; i < faceW * faceH; i++) {
    const w = mask[i];
    if (w < 0.72) continue;
    const off = i * 3;
    meanF[0] += faceRgb[off] * w;
    meanF[1] += faceRgb[off + 1] * w;
    meanF[2] += faceRgb[off + 2] * w;
    meanT[0] += targetCrop[off] * w;
    meanT[1] += targetCrop[off + 1] * w;
    meanT[2] += targetCrop[off + 2] * w;
    sumW += w;
  }

  const adjusted = new Uint8Array(faceRgb.length);
  if (sumW > 1) {
    for (let c = 0; c < 3; c++) {
      meanF[c] /= sumW;
      meanT[c] /= sumW;
    }
    const varF = [0, 0, 0];
    const varT = [0, 0, 0];
    for (let i = 0; i < faceW * faceH; i++) {
      const w = mask[i];
      if (w < 0.72) continue;
      const off = i * 3;
      for (let c = 0; c < 3; c++) {
        const df = faceRgb[off + c] - meanF[c];
        const dt = targetCrop[off + c] - meanT[c];
        varF[c] += df * df * w;
        varT[c] += dt * dt * w;
      }
    }
    const gain = [1, 1, 1];
    for (let c = 0; c < 3; c++) {
      const sf = Math.sqrt(varF[c] / sumW);
      const st = Math.sqrt(varT[c] / sumW);
      if (sf > 2) {
        const rawGain = st / sf;
        // 温和限幅避免极端光影导致过曝或偏色
        gain[c] = 1 + (Math.max(0.75, Math.min(1.28, rawGain)) - 1) * 0.65;
      }
    }
    const meanShiftBlend = 0.72;
    for (let i = 0; i < faceW * faceH; i++) {
      const off = i * 3;
      for (let c = 0; c < 3; c++) {
        const centered = (faceRgb[off + c] - meanF[c]) * gain[c];
        const targetMean = meanF[c] + (meanT[c] - meanF[c]) * meanShiftBlend;
        adjusted[off + c] = Math.max(0, Math.min(255, Math.round(centered + targetMean)));
      }
    }
  } else {
    adjusted.set(faceRgb);
  }

  // 计算换脸框 4 角映射到原图后的包围盒
  const [fa, fb, ftx, fc, fd, fty] = forwardM;
  const corners: Point2D[] = [
    [0, 0],
    [faceW - 1, 0],
    [0, faceH - 1],
    [faceW - 1, faceH - 1],
  ];
  let minX = baseW - 1;
  let minY = baseH - 1;
  let maxX = 0;
  let maxY = 0;
  for (const [cx, cy] of corners) {
    const bx = ia * cx + ib * cy + itx;
    const by = ic * cx + id * cy + ity;
    if (bx < minX) minX = bx;
    if (by < minY) minY = by;
    if (bx > maxX) maxX = bx;
    if (by > maxY) maxY = by;
  }
  const x0 = Math.max(0, Math.floor(minX) - 2);
  const y0 = Math.max(0, Math.floor(minY) - 2);
  const x1 = Math.min(baseW - 1, Math.ceil(maxX) + 2);
  const y1 = Math.min(baseH - 1, Math.ceil(maxY) + 2);

  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const fx = fa * x + fb * y + ftx;
      const fy = fc * x + fd * y + fty;
      if (fx < 0 || fy < 0 || fx > faceW - 1 || fy > faceH - 1) continue;

      const mx0 = Math.floor(fx);
      const my0 = Math.floor(fy);
      const mx1 = Math.min(faceW - 1, mx0 + 1);
      const my1 = Math.min(faceH - 1, my0 + 1);
      const dx = fx - mx0;
      const dy = fy - my0;
      const alpha =
        mask[my0 * faceW + mx0] * (1 - dx) * (1 - dy) +
        mask[my0 * faceW + mx1] * dx * (1 - dy) +
        mask[my1 * faceW + mx0] * (1 - dx) * dy +
        mask[my1 * faceW + mx1] * dx * dy;
      if (alpha <= 0.002) continue;

      const [fr, fg, fbVal] = sampleBilinearRgb(adjusted, faceW, faceH, fx, fy);
      const off = (y * baseW + x) * 3;
      const invA = 1 - alpha;
      out[off] = Math.max(0, Math.min(255, Math.round(out[off] * invA + fr * alpha)));
      out[off + 1] = Math.max(0, Math.min(255, Math.round(out[off + 1] * invA + fg * alpha)));
      out[off + 2] = Math.max(0, Math.min(255, Math.round(out[off + 2] * invA + fbVal * alpha)));
    }
  }
  return out;
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function boxIou(a: DetectedFace, b: DetectedFace): number {
  const ax2 = a.x + a.width;
  const ay2 = a.y + a.height;
  const bx2 = b.x + b.width;
  const by2 = b.y + b.height;
  const ix1 = Math.max(a.x, b.x);
  const iy1 = Math.max(a.y, b.y);
  const ix2 = Math.min(ax2, bx2);
  const iy2 = Math.min(ay2, by2);
  const iw = Math.max(0, ix2 - ix1);
  const ih = Math.max(0, iy2 - iy1);
  const inter = iw * ih;
  const union = a.width * a.height + b.width * b.height - inter;
  return union > 0 ? inter / union : 0;
}

/**
 * 解码 OpenCV YuNet (face_detection_yunet_2023mar.onnx) 输出张量并执行 NMS。
 */
export function decodeYuNetOutputs(
  outputs: Record<string, { data: Float32Array; dims: readonly number[] }>,
  padW: number,
  padH: number,
  scale: number,
  scoreThreshold = 0.65,
  iouThreshold = 0.3,
): DetectedFace[] {
  const safeScale = scale > 1e-6 ? scale : 1;
  const candidates: DetectedFace[] = [];

  for (const stride of [8, 16, 32]) {
    const cls = outputs[`cls_${stride}`];
    const obj = outputs[`obj_${stride}`];
    const bbox = outputs[`bbox_${stride}`];
    const kps = outputs[`kps_${stride}`];
    if (!cls || !obj || !bbox || !kps) continue;

    const cols = Math.floor(padW / stride);
    const rows = Math.floor(padH / stride);
    const count = Math.min(cols * rows, cls.data.length, obj.data.length);

    for (let i = 0; i < count; i++) {
      const score = Math.sqrt(clamp01(cls.data[i]) * clamp01(obj.data[i]));
      if (score < scoreThreshold) continue;
      const r = Math.floor(i / cols);
      const c = i % cols;

      const bOff = i * 4;
      const cx = (c + bbox.data[bOff]) * stride;
      const cy = (r + bbox.data[bOff + 1]) * stride;
      const bw = Math.exp(Math.min(8, bbox.data[bOff + 2])) * stride;
      const bh = Math.exp(Math.min(8, bbox.data[bOff + 3])) * stride;

      const kOff = i * 10;
      const landmarks: [Point2D, Point2D, Point2D, Point2D, Point2D] = [
        [((c + kps.data[kOff]) * stride) / safeScale, ((r + kps.data[kOff + 1]) * stride) / safeScale],
        [((c + kps.data[kOff + 2]) * stride) / safeScale, ((r + kps.data[kOff + 3]) * stride) / safeScale],
        [((c + kps.data[kOff + 4]) * stride) / safeScale, ((r + kps.data[kOff + 5]) * stride) / safeScale],
        [((c + kps.data[kOff + 6]) * stride) / safeScale, ((r + kps.data[kOff + 7]) * stride) / safeScale],
        [((c + kps.data[kOff + 8]) * stride) / safeScale, ((r + kps.data[kOff + 9]) * stride) / safeScale],
      ];

      candidates.push({
        x: (cx - bw * 0.5) / safeScale,
        y: (cy - bh * 0.5) / safeScale,
        width: bw / safeScale,
        height: bh / safeScale,
        score,
        landmarks,
      });
    }
  }

  candidates.sort((a, b) => b.score - a.score);
  const kept: DetectedFace[] = [];
  for (const cand of candidates) {
    let suppressed = false;
    for (const prev of kept) {
      if (boxIou(cand, prev) > iouThreshold) {
        suppressed = true;
        break;
      }
    }
    if (!suppressed) kept.push(cand);
  }
  kept.sort((a, b) => b.width * b.height * b.score - a.width * a.height * a.score);
  return kept;
}

/** 计算两个 L2 归一化向量的余弦相似度。 */
export function cosineSimilarity(a: Float32Array, b: Float32Array): number {
  const n = Math.min(a.length, b.length);
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < n; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  const denom = Math.sqrt(na) * Math.sqrt(nb);
  if (denom < 1e-12) return 0;
  return Math.max(-1, Math.min(1, dot / denom));
}

function l2Normalize(vec: Float32Array): Float32Array {
  let sum = 0;
  for (let i = 0; i < vec.length; i++) sum += vec[i] * vec[i];
  const norm = Math.sqrt(sum);
  const out = new Float32Array(vec.length);
  if (norm < 1e-12) return out;
  for (let i = 0; i < vec.length; i++) out[i] = vec[i] / norm;
  return out;
}

/** 将 ArcFace 512 维余弦相似度映射为直观的 0-100 分与三档评级。 */
export function cosineSimilarityToScore(cosine: number): FaceIdentityScore {
  const c = Math.max(-1, Math.min(1, cosine));
  if (c >= 0.42) {
    const score = Math.min(100, Math.round(90 + ((c - 0.42) / 0.48) * 10));
    return { score, status: "pass", label: "高度一致" };
  }
  if (c >= 0.30) {
    const score = Math.round(65 + ((c - 0.30) / 0.12) * 24);
    return { score, status: "warn", label: "轻微漂移" };
  }
  const score = Math.max(0, Math.round((Math.max(0, c) / 0.30) * 64));
  return { score, status: "fail", label: "明显漂移" };
}

async function decodeImageToRgb(
  buffer: Buffer,
): Promise<{ rgb: Uint8Array; width: number; height: number }> {
  const { data, info } = await sharp(buffer, { limitInputPixels: 64_000_000 })
    .rotate()
    .removeAlpha()
    .toColorspace("srgb")
    .raw()
    .toBuffer({ resolveWithObject: true });
  return { rgb: new Uint8Array(data.buffer, data.byteOffset, data.byteLength), width: info.width, height: info.height };
}

async function detectPrimaryFaceInternal(
  rgb: Uint8Array,
  width: number,
  height: number,
): Promise<DetectedFace | null> {
  const ort = loadOrt();
  const session = await getSession("yunet");
  const inputName = session.inputNames[0];
  const metaDims = session.inputMetadata?.[inputName]?.dimensions;
  const fixedH = typeof metaDims?.[2] === "number" && metaDims[2] > 0 ? metaDims[2] : 0;
  const fixedW = typeof metaDims?.[3] === "number" && metaDims[3] > 0 ? metaDims[3] : 0;

  const maxSide = 640;
  let scale: number;
  let resizedW: number;
  let resizedH: number;
  let padW: number;
  let padH: number;

  if (fixedW > 0 && fixedH > 0) {
    scale = Math.min(fixedW / width, fixedH / height);
    resizedW = Math.max(1, Math.round(width * scale));
    resizedH = Math.max(1, Math.round(height * scale));
    padW = fixedW;
    padH = fixedH;
  } else {
    scale = Math.min(1, maxSide / Math.max(width, height));
    resizedW = Math.max(1, Math.round(width * scale));
    resizedH = Math.max(1, Math.round(height * scale));
    padW = Math.max(32, Math.ceil(resizedW / 32) * 32);
    padH = Math.max(32, Math.ceil(resizedH / 32) * 32);
  }

  const resized = await sharp(Buffer.from(rgb), { raw: { width, height, channels: 3 } })
    .resize(resizedW, resizedH, { fit: "fill" })
    .raw()
    .toBuffer();

  // YuNet 要求 NCHW BGR 0..255 float32
  const planeSize = padW * padH;
  const tensorData = new Float32Array(3 * planeSize);
  for (let y = 0; y < resizedH; y++) {
    for (let x = 0; x < resizedW; x++) {
      const srcOff = (y * resizedW + x) * 3;
      const dstIdx = y * padW + x;
      tensorData[dstIdx] = resized[srcOff + 2]; // B
      tensorData[planeSize + dstIdx] = resized[srcOff + 1]; // G
      tensorData[2 * planeSize + dstIdx] = resized[srcOff]; // R
    }
  }

  const inputTensor = new ort.Tensor("float32", tensorData, [1, 3, padH, padW]);
  const rawOutputs = await session.run({ [inputName]: inputTensor });
  const typedOutputs: Record<string, { data: Float32Array; dims: readonly number[] }> = {};
  for (const [k, v] of Object.entries(rawOutputs)) {
    typedOutputs[k] = {
      data: v.data instanceof Float32Array ? v.data : Float32Array.from(v.data as ArrayLike<number>),
      dims: v.dims,
    };
  }
  const faces = decodeYuNetOutputs(typedOutputs, padW, padH, scale, 0.62, 0.3);
  return faces[0] || null;
}

async function extractFaceEmbeddingInternal(
  rgb: Uint8Array,
  width: number,
  height: number,
  face: DetectedFace,
): Promise<Float32Array> {
  const ort = loadOrt();
  const session = await getSession("arcface");
  const inputName = session.inputNames[0];
  const m = estimateSimilarityTransform5Pts(face.landmarks, ARCFACE_DST_112);
  const aligned = warpAffineRgb(rgb, width, height, 112, 112, m);

  const plane = 112 * 112;
  const data = new Float32Array(3 * plane);
  for (let i = 0; i < plane; i++) {
    const off = i * 3;
    data[i] = (aligned[off] - 127.5) / 127.5;
    data[plane + i] = (aligned[off + 1] - 127.5) / 127.5;
    data[2 * plane + i] = (aligned[off + 2] - 127.5) / 127.5;
  }

  const inputTensor = new ort.Tensor("float32", data, [1, 3, 112, 112]);
  const out = await session.run({ [inputName]: inputTensor });
  const firstOut = out[session.outputNames[0]];
  const vec =
    firstOut.data instanceof Float32Array
      ? firstOut.data
      : Float32Array.from(firstOut.data as ArrayLike<number>);
  return l2Normalize(vec);
}

function projectEmbeddingWithEmap(srcNormEmb: Float32Array, emap: Float32Array): Float32Array {
  const latent = new Float32Array(512);
  for (let j = 0; j < 512; j++) {
    let acc = 0;
    for (let i = 0; i < 512; i++) {
      acc += srcNormEmb[i] * emap[i * 512 + j];
    }
    latent[j] = acc;
  }
  return l2Normalize(latent);
}

function makeTypedTensor(
  ort: OrtModuleLike,
  values: Float32Array,
  dims: readonly number[],
  metaType?: string,
): unknown {
  if (metaType === "float16") {
    const half = new Uint16Array(values.length);
    for (let i = 0; i < values.length; i++) half[i] = float32ToFloat16(values[i]);
    return new ort.Tensor("float16", half, dims);
  }
  return new ort.Tensor("float32", values, dims);
}

function readTensorAsFloat32(tensor: OrtTensorLike): Float32Array {
  if (tensor.type === "float16" || tensor.data instanceof Uint16Array) {
    const src = tensor.data as Uint16Array;
    const out = new Float32Array(src.length);
    for (let i = 0; i < src.length; i++) out[i] = float16ToFloat32(src[i]);
    return out;
  }
  if (tensor.data instanceof Float32Array) return tensor.data;
  return Float32Array.from(tensor.data as ArrayLike<number>);
}

async function runGfpganEnhancer(crop128Rgb: Uint8Array): Promise<Uint8Array | null> {
  try {
    const ort = loadOrt();
    const session = await getSession("gfpgan");
    const inputName = session.inputNames[0];
    const upscaled = await sharp(Buffer.from(crop128Rgb), {
      raw: { width: 128, height: 128, channels: 3 },
    })
      .resize(512, 512, { kernel: "lanczos3" })
      .raw()
      .toBuffer();

    const plane = 512 * 512;
    const data = new Float32Array(3 * plane);
    for (let i = 0; i < plane; i++) {
      const off = i * 3;
      data[i] = upscaled[off] / 127.5 - 1.0;
      data[plane + i] = upscaled[off + 1] / 127.5 - 1.0;
      data[2 * plane + i] = upscaled[off + 2] / 127.5 - 1.0;
    }
    const metaType = session.inputMetadata?.[inputName]?.type;
    const out = await session.run({ [inputName]: makeTypedTensor(ort, data, [1, 3, 512, 512], metaType) });
    const outArr = readTensorAsFloat32(out[session.outputNames[0]]);

    // GFPGAN 输出融合 0.78，保留真实皮肤纹理避免过度塑胶感
    const blend = 0.78;
    const invBlend = 1 - blend;
    const result = new Uint8Array(plane * 3);
    for (let i = 0; i < plane; i++) {
      const off = i * 3;
      const r = Math.max(0, Math.min(255, (outArr[i] + 1.0) * 127.5));
      const g = Math.max(0, Math.min(255, (outArr[plane + i] + 1.0) * 127.5));
      const b = Math.max(0, Math.min(255, (outArr[2 * plane + i] + 1.0) * 127.5));
      result[off] = Math.round(r * blend + upscaled[off] * invBlend);
      result[off + 1] = Math.round(g * blend + upscaled[off + 1] * invBlend);
      result[off + 2] = Math.round(b * blend + upscaled[off + 2] * invBlend);
    }
    return result;
  } catch {
    return null;
  }
}

/** 0 Token 512 维 ArcFace 人脸一致性检测（未检出人脸时自动跳过不误报）。 */
export function verifyFaceIdentity(
  sourceBuf: Buffer,
  targetBuf: Buffer,
): Promise<VerifyFaceIdentityResult> {
  return runExclusive(async () => {
    const start = Date.now();
    const [srcImg, tgtImg] = await Promise.all([decodeImageToRgb(sourceBuf), decodeImageToRgb(targetBuf)]);
    const srcFace = await detectPrimaryFaceInternal(srcImg.rgb, srcImg.width, srcImg.height);
    if (!srcFace) {
      return {
        detected: false,
        skipped: true,
        status: "pass",
        score: 100,
        cosine: null,
        label: "跳过校验",
        detail: "基准人脸图未检测到清晰正侧脸，已跳过人脸一致性校验",
        durationMs: Date.now() - start,
      };
    }
    const tgtFace = await detectPrimaryFaceInternal(tgtImg.rgb, tgtImg.width, tgtImg.height);
    if (!tgtFace) {
      return {
        detected: false,
        skipped: true,
        status: "pass",
        score: 100,
        cosine: null,
        label: "跳过校验",
        detail: "当前屏未检测到清晰人像正侧脸，已跳过人脸一致性校验",
        durationMs: Date.now() - start,
      };
    }
    const [srcEmb, tgtEmb] = await Promise.all([
      extractFaceEmbeddingInternal(srcImg.rgb, srcImg.width, srcImg.height, srcFace),
      extractFaceEmbeddingInternal(tgtImg.rgb, tgtImg.width, tgtImg.height, tgtFace),
    ]);
    const cos = cosineSimilarity(srcEmb, tgtEmb);
    const mapped = cosineSimilarityToScore(cos);
    const cosText = cos.toFixed(3);
    const detail =
      mapped.status === "pass"
        ? `人脸相似度 ${mapped.score} 分（余弦 ${cosText}，${mapped.label}）`
        : `人脸相似度仅 ${mapped.score} 分（余弦 ${cosText}，${mapped.label}），可点击「0 Token 物理锁脸」一键修正`;
    return {
      detected: true,
      status: mapped.status,
      score: mapped.score,
      cosine: cos,
      label: mapped.label,
      detail,
      durationMs: Date.now() - start,
    };
  });
}

/** 0 Token 物理级换脸与 GFPGAN 高清还原（绝不重绘衣服、发型与背景）。 */
export function swapFacePhysical(
  sourceBuf: Buffer,
  targetBuf: Buffer,
  options?: { enhance?: boolean },
): Promise<SwapFacePhysicalResult> {
  return runExclusive(async () => {
    const start = Date.now();
    const [srcImg, tgtImg] = await Promise.all([decodeImageToRgb(sourceBuf), decodeImageToRgb(targetBuf)]);
    const srcFace = await detectPrimaryFaceInternal(srcImg.rgb, srcImg.width, srcImg.height);
    if (!srcFace) {
      throw new Error("基准人脸图中未检测到清晰正侧脸，请更换更清晰的面部特写作为锚点");
    }
    const tgtFace = await detectPrimaryFaceInternal(tgtImg.rgb, tgtImg.width, tgtImg.height);
    if (!tgtFace) {
      throw new Error("当前分镜底图中未检测到清晰人脸，无需执行物理锁脸");
    }

    const srcEmb = await extractFaceEmbeddingInternal(srcImg.rgb, srcImg.width, srcImg.height, srcFace);
    const tgtBeforeEmb = await extractFaceEmbeddingInternal(tgtImg.rgb, tgtImg.width, tgtImg.height, tgtFace);
    const beforeCos = cosineSimilarity(srcEmb, tgtBeforeEmb);
    const beforeScore = cosineSimilarityToScore(beforeCos).score;

    const ort = loadOrt();
    const [swapSession, emap] = await Promise.all([getSession("inswapper"), getInswapperEmap()]);
    const latent = projectEmbeddingWithEmap(srcEmb, emap);

    const m128 = estimateSimilarityTransform5Pts(tgtFace.landmarks, INSWAPPER_DST_128);
    const crop128 = warpAffineRgb(tgtImg.rgb, tgtImg.width, tgtImg.height, 128, 128, m128);

    const plane128 = 128 * 128;
    const targetInputArr = new Float32Array(3 * plane128);
    for (let i = 0; i < plane128; i++) {
      const off = i * 3;
      targetInputArr[i] = crop128[off] / 255.0;
      targetInputArr[plane128 + i] = crop128[off + 1] / 255.0;
      targetInputArr[2 * plane128 + i] = crop128[off + 2] / 255.0;
    }

    const feeds: Record<string, unknown> = {};
    for (const name of swapSession.inputNames) {
      const meta = swapSession.inputMetadata?.[name];
      const lower = name.toLowerCase();
      if (lower.includes("source") || meta?.dimensions?.[1] === 512) {
        feeds[name] = makeTypedTensor(ort, latent, [1, 512], meta?.type);
      } else {
        feeds[name] = makeTypedTensor(ort, targetInputArr, [1, 3, 128, 128], meta?.type);
      }
    }

    const swapOut = await swapSession.run(feeds);
    const outArr = readTensorAsFloat32(swapOut[swapSession.outputNames[0]]);
    const swapped128 = new Uint8Array(plane128 * 3);
    for (let i = 0; i < plane128; i++) {
      const off = i * 3;
      swapped128[off] = Math.max(0, Math.min(255, Math.round(outArr[i] * 255)));
      swapped128[off + 1] = Math.max(0, Math.min(255, Math.round(outArr[plane128 + i] * 255)));
      swapped128[off + 2] = Math.max(0, Math.min(255, Math.round(outArr[2 * plane128 + i] * 255)));
    }

    let enhanced = false;
    let finalFaceRgb: Uint8Array = swapped128;
    let finalFaceW = 128;
    let finalFaceH = 128;
    let finalM: Affine2x3 = m128;

    if (options?.enhance !== false) {
      const gfpgan512 = await runGfpganEnhancer(swapped128);
      if (gfpgan512) {
        enhanced = true;
        finalFaceRgb = gfpgan512;
        finalFaceW = 512;
        finalFaceH = 512;
        finalM = estimateSimilarityTransform5Pts(tgtFace.landmarks, GFPGAN_DST_512);
      }
    }

    const pastedRgb = pasteBackWithColorMatch(
      tgtImg.rgb,
      tgtImg.width,
      tgtImg.height,
      finalFaceRgb,
      finalFaceW,
      finalFaceH,
      finalM,
    );

    let afterCos: number | null = null;
    let afterScore = beforeScore;
    try {
      const afterEmb = await extractFaceEmbeddingInternal(pastedRgb, tgtImg.width, tgtImg.height, tgtFace);
      afterCos = cosineSimilarity(srcEmb, afterEmb);
      afterScore = cosineSimilarityToScore(afterCos).score;
    } catch {
      afterCos = null;
    }

    const pngBuffer = await sharp(Buffer.from(pastedRgb), {
      raw: { width: tgtImg.width, height: tgtImg.height, channels: 3 },
    })
      .png({ compressionLevel: 6 })
      .toBuffer();

    return {
      buffer: pngBuffer,
      width: tgtImg.width,
      height: tgtImg.height,
      enhanced,
      provider: "Cloud CPU (ONNX)",
      beforeCosine: beforeCos,
      afterCosine: afterCos,
      beforeScore,
      afterScore,
      durationMs: Date.now() - start,
    };
  });
}

/**
 * 0 Token 自动头肩预裁切：使用轻量化 YuNet 检测主脸，当原图为全身/半身照（脸高占比 < 38%）时，
 * 按黄金头肩比例裁出高清特写并输出 JPEG q=95 4:4:4 供生图模型作 Image 1 锁脸锚点。
 */
export function cropHeadshotForFaceLock(
  imageBuffer: Buffer,
): Promise<{ buffer: Buffer; cropped: boolean }> {
  return runExclusive(async () => {
    try {
      const { rgb, width, height } = await decodeImageToRgb(imageBuffer);
      const face = await detectPrimaryFaceInternal(rgb, width, height);
      if (!face || face.height / height >= 0.38) {
        return { buffer: imageBuffer, cropped: false };
      }
      const rawLeft = Math.floor(face.x - face.width * 0.75);
      const rawTop = Math.floor(face.y - face.height * 0.65);
      const rawRight = Math.ceil(face.x + face.width * 1.75);
      const rawBottom = Math.ceil(face.y + face.height * 1.95);

      let left = Math.max(0, rawLeft);
      let top = Math.max(0, rawTop);
      let right = Math.min(width, rawRight);
      let bottom = Math.min(height, rawBottom);

      // 保证裁剪边长尽量不小于 384px（原图本身足够大时对称扩展）
      const minSide = Math.min(384, width, height);
      if (right - left < minSide) {
        const cx = (left + right) / 2;
        left = Math.max(0, Math.round(cx - minSide / 2));
        right = Math.min(width, left + minSide);
        left = Math.max(0, right - minSide);
      }
      if (bottom - top < minSide) {
        const cy = (top + bottom) / 2;
        top = Math.max(0, Math.round(cy - minSide / 2));
        bottom = Math.min(height, top + minSide);
        top = Math.max(0, bottom - minSide);
      }

      const cropW = right - left;
      const cropH = bottom - top;
      if (cropW < 128 || cropH < 128 || (cropW >= width * 0.92 && cropH >= height * 0.92)) {
        return { buffer: imageBuffer, cropped: false };
      }

      const croppedBuf = await sharp(imageBuffer, { limitInputPixels: 64_000_000 })
        .rotate()
        .extract({ left, top, width: cropW, height: cropH })
        .resize({ width: 1024, height: 1024, fit: "inside", withoutEnlargement: false })
        .jpeg({ quality: 95, chromaSubsampling: "4:4:4" })
        .toBuffer();
      return { buffer: croppedBuf, cropped: true };
    } catch {
      return { buffer: imageBuffer, cropped: false };
    }
  });
}

/**
 * 出图落盘前 0 Token 自动 512 维人脸一致性核验与漂移物理锁脸纠偏：
 * - 无人脸（如背面/纯静物）或相似度 pass（>= 90 分）时直接原样放行；
 * - 若出现轻微/明显漂移（warn/fail），自动调用物理级锁脸与 GFPGAN 高清还原，仅在分数提升时替换。
 */
export async function autoVerifyAndLockGeneratedFace(
  sourceFaceBuf: Buffer,
  generatedBuf: Buffer,
): Promise<{
  buffer: Buffer;
  repaired: boolean;
  beforeScore?: number;
  afterScore?: number;
  skipped?: boolean;
}> {
  try {
    const check = await verifyFaceIdentity(sourceFaceBuf, generatedBuf);
    if (!check.detected || check.status === "pass") {
      return {
        buffer: generatedBuf,
        repaired: false,
        beforeScore: check.score,
        skipped: !check.detected,
      };
    }
    const swapped = await swapFacePhysical(sourceFaceBuf, generatedBuf, { enhance: true });
    if (swapped.afterScore > swapped.beforeScore) {
      return {
        buffer: swapped.buffer,
        repaired: true,
        beforeScore: swapped.beforeScore,
        afterScore: swapped.afterScore,
      };
    }
    return {
      buffer: generatedBuf,
      repaired: false,
      beforeScore: check.score,
      afterScore: swapped.afterScore,
    };
  } catch {
    return { buffer: generatedBuf, repaired: false, skipped: true };
  }
}
