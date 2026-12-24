import { describe, expect, it } from "vitest";
import {
  ARCFACE_DST_112,
  INSWAPPER_DST_128,
  GFPGAN_DST_512,
  cosineSimilarity,
  cosineSimilarityToScore,
  decodeYuNetOutputs,
  estimateSimilarityTransform5Pts,
  extractInswapperEmap,
  float16ToFloat32,
  float32ToFloat16,
  invertAffine2x3,
  pasteBackWithColorMatch,
  warpAffineRgb,
  type Point2D,
} from "../../apps/api/src/modules/aigc/cloud-face-lock.js";

function encodeVarint(n: number): number[] {
  const out: number[] = [];
  let v = n >>> 0;
  while (true) {
    const b = v & 0x7f;
    v >>>= 7;
    if (v) out.push(b | 0x80);
    else {
      out.push(b);
      break;
    }
  }
  return out;
}

function encodeLenField(fieldNo: number, payload: Uint8Array): Uint8Array {
  const head = [...encodeVarint((fieldNo << 3) | 2), ...encodeVarint(payload.byteLength)];
  const out = new Uint8Array(head.length + payload.byteLength);
  out.set(head, 0);
  out.set(payload, head.length);
  return out;
}

function buildSyntheticInswapperOnnx(dataType: 1 | 10, fillFn: (idx: number) => number): Uint8Array {
  const count = 512 * 512;
  let rawBytes: Uint8Array;
  if (dataType === 1) {
    const f32 = new Float32Array(count);
    for (let i = 0; i < count; i++) f32[i] = fillFn(i);
    rawBytes = new Uint8Array(f32.buffer);
  } else {
    const u16 = new Uint16Array(count);
    for (let i = 0; i < count; i++) u16[i] = float32ToFloat16(fillFn(i));
    rawBytes = new Uint8Array(u16.buffer);
  }

  const header = [
    ...encodeVarint((1 << 3) | 0),
    ...encodeVarint(512),
    ...encodeVarint((1 << 3) | 0),
    ...encodeVarint(512),
    ...encodeVarint((2 << 3) | 0),
    ...encodeVarint(dataType),
  ];
  const rawField = encodeLenField(9, rawBytes);
  const tensor = new Uint8Array(header.length + rawField.byteLength);
  tensor.set(header, 0);
  tensor.set(rawField, header.length);
  const graph = encodeLenField(5, tensor);
  return encodeLenField(7, graph);
}

describe("cloud-face-lock pure algorithms", () => {
  it("converts IEEE 754 float16 and float32 accurately", () => {
    for (const val of [0, -0, 1, -1, 0.5, -0.25, 12.375, 0.0001]) {
      const roundtrip = float16ToFloat32(float32ToFloat16(val));
      expect(Math.abs(roundtrip - val)).toBeLessThan(0.01);
    }
    expect(Number.isNaN(float16ToFloat32(0x7e00))).toBe(true);
    expect(float16ToFloat32(0x7c00)).toBe(Infinity);
    expect(float16ToFloat32(0xfc00)).toBe(-Infinity);
  });

  it("extracts 512x512 emap matrix from fp32 and fp16 ONNX protobuf bytes", () => {
    const fill = (i: number) => ((i % 257) - 128) / 256;

    const onnxFp32 = buildSyntheticInswapperOnnx(1, fill);
    const emap32 = extractInswapperEmap(onnxFp32);
    expect(emap32.length).toBe(512 * 512);
    expect(Math.abs(emap32[0] - fill(0))).toBeLessThan(1e-6);
    expect(Math.abs(emap32[12345] - fill(12345))).toBeLessThan(1e-6);

    const onnxFp16 = buildSyntheticInswapperOnnx(10, fill);
    const emap16 = extractInswapperEmap(onnxFp16);
    expect(emap16.length).toBe(512 * 512);
    expect(Math.abs(emap16[0] - fill(0))).toBeLessThan(1e-2);
    expect(Math.abs(emap16[54321] - fill(54321))).toBeLessThan(1e-2);
  });

  it("estimates 5-point Umeyama similarity transform and inverts cleanly", () => {
    const angle = 0.31;
    const scale = 1.65;
    const tx = 140;
    const ty = 95;
    const ca = Math.cos(angle) * scale;
    const sa = Math.sin(angle) * scale;
    const dst: Point2D[] = ARCFACE_DST_112.map(([x, y]) => [
      ca * x - sa * y + tx,
      sa * x + ca * y + ty,
    ]);

    const m = estimateSimilarityTransform5Pts(ARCFACE_DST_112, dst);
    const inv = invertAffine2x3(m);
    for (let i = 0; i < ARCFACE_DST_112.length; i++) {
      const [sx, sy] = ARCFACE_DST_112[i];
      const px = m[0] * sx + m[1] * sy + m[2];
      const py = m[3] * sx + m[4] * sy + m[5];
      expect(Math.abs(px - dst[i][0])).toBeLessThan(1e-4);
      expect(Math.abs(py - dst[i][1])).toBeLessThan(1e-4);

      const rx = inv[0] * px + inv[1] * py + inv[2];
      const ry = inv[3] * px + inv[4] * py + inv[5];
      expect(Math.abs(rx - sx)).toBeLessThan(1e-4);
      expect(Math.abs(ry - sy)).toBeLessThan(1e-4);
    }

    expect(INSWAPPER_DST_128[0][0]).toBeCloseTo(ARCFACE_DST_112[0][0] + 8, 4);
    expect(GFPGAN_DST_512[0][0]).toBeCloseTo(INSWAPPER_DST_128[0][0] * 4, 4);
  });

  it("warps RGB images and blends face back without modifying outer corners", () => {
    const w = 160;
    const h = 200;
    const base = new Uint8Array(w * h * 3).fill(190);
    const face = new Uint8Array(128 * 128 * 3);
    for (let i = 0; i < 128 * 128; i++) {
      face[i * 3] = 150;
      face[i * 3 + 1] = 110;
      face[i * 3 + 2] = 90;
    }

    const forwardM: [number, number, number, number, number, number] = [1, 0, -16, 0, 1, -20];
    const warped = warpAffineRgb(base, w, h, 128, 128, forwardM);
    expect(warped.length).toBe(128 * 128 * 3);
    expect(warped[0]).toBe(190);

    const pasted = pasteBackWithColorMatch(base, w, h, face, 128, 128, forwardM);
    expect(pasted.length).toBe(base.length);
    // 左下角远在人脸椭圆外，必须保持原像素 100% 不变
    const cornerOff = ((h - 2) * w + 2) * 3;
    expect(pasted[cornerOff]).toBe(190);
    expect(pasted[cornerOff + 1]).toBe(190);
    expect(pasted[cornerOff + 2]).toBe(190);
  });

  it("decodes YuNet outputs and applies NMS", () => {
    const padW = 64;
    const padH = 64;
    const cols = padW / 32;
    const rows = padH / 32;
    const n = cols * rows;
    const cls = new Float32Array(n).fill(0.01);
    const obj = new Float32Array(n).fill(0.01);
    const bbox = new Float32Array(n * 4);
    const kps = new Float32Array(n * 10);

    // 在格子 (1, 0) 放入高置信度人脸，在 (1, 0) 相邻同重叠框忽略
    cls[1] = 0.9;
    obj[1] = 0.9;
    bbox[4] = 0.5;
    bbox[5] = 0.5;
    bbox[6] = Math.log(1.2);
    bbox[7] = Math.log(1.5);
    kps[10] = 0.2;
    kps[11] = 0.3;

    const faces = decodeYuNetOutputs(
      {
        cls_32: { data: cls, dims: [1, n, 1] },
        obj_32: { data: obj, dims: [1, n, 1] },
        bbox_32: { data: bbox, dims: [1, n, 4] },
        kps_32: { data: kps, dims: [1, n, 10] },
      },
      padW,
      padH,
      0.5,
      0.6,
      0.3,
    );

    expect(faces.length).toBe(1);
    expect(faces[0].score).toBeCloseTo(0.9, 4);
    expect(faces[0].width).toBeCloseTo(1.2 * 32 * 2, 2);
    expect(faces[0].landmarks[0][0]).toBeCloseTo((1 + 0.2) * 32 * 2, 2);
  });

  it("maps cosine similarity into pass / warn / fail thresholds", () => {
    const a = new Float32Array([1, 0, 0]);
    const b = new Float32Array([1, 0, 0]);
    expect(cosineSimilarity(a, b)).toBeCloseTo(1, 5);

    const pass = cosineSimilarityToScore(0.62);
    expect(pass.status).toBe("pass");
    expect(pass.score).toBeGreaterThanOrEqual(90);

    const warn = cosineSimilarityToScore(0.35);
    expect(warn.status).toBe("warn");
    expect(warn.score).toBeGreaterThanOrEqual(65);
    expect(warn.score).toBeLessThan(90);

    const fail = cosineSimilarityToScore(0.18);
    expect(fail.status).toBe("fail");
    expect(fail.score).toBeLessThan(65);
  });
});
