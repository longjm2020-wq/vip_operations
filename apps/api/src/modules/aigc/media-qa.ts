/**
 * 确定性商业媒体自动质检门禁引擎（Phase 2-A）：
 * - 图片 QA（纯 sharp，零外网毫秒级）：分辨率与画幅比例、清晰度/防糊片、过曝/死黑、
 *   主体中心区域 CIE Lab ΔE 色偏保真、广告法高危绝对化用语检测；
 * - 视频 QA（FFmpeg volumedetect + blackdetect）：音轨音量检测（拦静音/极低音）与异常长黑屏检测。
 */
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp, { type Metadata } from "sharp";
import { runMedia } from "../workspace/agent-media.js";

export type QaGrade = "pass" | "warn" | "fail";

export interface QaCheckItem {
  key: string;
  label: string;
  status: QaGrade;
  detail: string;
  metric?: string;
}

export interface MediaQaReport {
  score: number;
  grade: QaGrade;
  summary: string;
  checks: QaCheckItem[];
}

const ABSOLUTE_CLAIM_PATTERN =
  /最(?:好|高|低|强|优|佳|新)|第一|顶级|国家级|100%|零风险|绝对/g;

/** sRGB [0..255] 转 CIE Lab（D65 标准白点），用于近似评估商品主体色差 ΔE76 */
function rgbToLab(r: number, g: number, b: number): [number, number, number] {
  const linearize = (v: number) => {
    const s = v / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  const rl = linearize(r);
  const gl = linearize(g);
  const bl = linearize(b);
  const x = (rl * 0.4124564 + gl * 0.3575761 + bl * 0.1804375) / 0.95047;
  const y = rl * 0.2126729 + gl * 0.7151522 + bl * 0.072175;
  const z = (rl * 0.0193339 + gl * 0.119192 + bl * 0.9503041) / 1.08883;
  const f = (t: number) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  const fx = f(x);
  const fy = f(y);
  const fz = f(z);
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}

async function computeCenterMeanRgb(buffer: Buffer): Promise<[number, number, number]> {
  const meta = await sharp(buffer, { limitInputPixels: 64_000_000 }).metadata();
  const w = Math.max(1, meta.width || 1);
  const h = Math.max(1, meta.height || 1);
  const cw = Math.max(1, Math.round(w * 0.6));
  const ch = Math.max(1, Math.round(h * 0.6));
  const left = Math.max(0, Math.floor((w - cw) / 2));
  const top = Math.max(0, Math.floor((h - ch) / 2));
  const { data, info } = await sharp(buffer, { limitInputPixels: 64_000_000 })
    .rotate()
    .extract({ left, top, width: Math.min(cw, w - left), height: Math.min(ch, h - top) })
    .resize(64, 64, { fit: "fill" })
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  let r = 0;
  let g = 0;
  let b = 0;
  const pixels = Math.max(1, info.width * info.height);
  for (let i = 0; i < data.length; i += info.channels) {
    r += data[i];
    g += data[i + 1];
    b += data[i + 2];
  }
  return [r / pixels, g / pixels, b / pixels];
}

function summarizeReport(checks: QaCheckItem[], subject: string): MediaQaReport {
  let score = 100;
  let failCount = 0;
  let warnCount = 0;
  for (const item of checks) {
    if (item.status === "fail") {
      score -= 35;
      failCount++;
    } else if (item.status === "warn") {
      score -= 15;
      warnCount++;
    }
  }
  score = Math.max(0, score);
  const grade: QaGrade = failCount > 0 ? "fail" : warnCount > 0 ? "warn" : "pass";
  const summary =
    grade === "pass"
      ? `${subject}通过全部自动质检项`
      : grade === "warn"
        ? `${subject}发现 ${warnCount} 项待关注问题，建议核对微调`
        : `${subject}存在 ${failCount} 项未达标项，建议重绘或补充素材`;
  return { score, grade, summary, checks };
}

/** 评估商业图片质量（分辨率/比例、清晰度、曝光、色偏保真与广告法合规用语） */
export async function evaluateImageQa(
  buffer: Buffer,
  options: {
    referenceBuffer?: Buffer;
    minWidth?: number;
    expectedRatio?: string;
    textToCheck?: string;
  } = {},
): Promise<MediaQaReport> {
  const checks: QaCheckItem[] = [];
  const minWidth = options.minWidth ?? 720;
  let meta: Metadata;
  try {
    meta = await sharp(buffer, { limitInputPixels: 64_000_000 }).metadata();
  } catch {
    return summarizeReport(
      [
        {
          key: "decode",
          label: "图像解码",
          status: "fail",
          detail: "文件无法作为有效图片解码，请重新生成或上传",
        },
      ],
      "图片",
    );
  }
  const w = meta.width || 0;
  const h = meta.height || 0;
  let resStatus: QaGrade = "pass";
  let resDetail = `${w}×${h} 像素符合商业投放基准`;
  if (w < 480 || h < 360) {
    resStatus = "fail";
    resDetail = `分辨率过低（${w}×${h}），建议至少 ${minWidth}px 宽`;
  } else if (w < minWidth) {
    resStatus = "warn";
    resDetail = `宽度 ${w}px 低于推荐商业标准 ${minWidth}px`;
  }
  if (options.expectedRatio && w > 0 && h > 0) {
    const m = /^(\d+):(\d+)$/.exec(options.expectedRatio);
    if (m) {
      const target = Number(m[1]) / Math.max(1, Number(m[2]));
      const actual = w / h;
      const diffPct = Math.abs(actual - target) / target;
      if (diffPct > 0.08 && resStatus === "pass") {
        resStatus = "warn";
        resDetail = `实际画幅与目标 ${options.expectedRatio} 偏差 ${(diffPct * 100).toFixed(1)}%`;
      }
    }
  }
  checks.push({
    key: "resolution",
    label: "分辨率与画幅",
    status: resStatus,
    detail: resDetail,
    metric: `${w}×${h}`,
  });

  // 清晰度与曝光分析（缩至最长边 360px 灰度图计算一阶梯度方差）
  const { data: gray, info: gInfo } = await sharp(buffer, { limitInputPixels: 64_000_000 })
    .rotate()
    .resize(360, 360, { fit: "inside", withoutEnlargement: true })
    .grayscale()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const gw = gInfo.width;
  const gh = gInfo.height;
  let darkCount = 0;
  let brightCount = 0;
  let edgeCount = 0;
  let gradSum = 0;
  let gradSqSum = 0;
  let gradSamples = 0;

  for (let y = 0; y < gh; y++) {
    for (let x = 0; x < gw; x++) {
      const idx = y * gw + x;
      const val = gray[idx];
      if (val < 6) darkCount++;
      if (val > 250) brightCount++;
      if (x + 1 < gw && y + 1 < gh) {
        const dx = Math.abs(gray[idx + 1] - val);
        const dy = Math.abs(gray[idx + gw] - val);
        const gMag = (dx + dy) * 0.5;
        gradSum += gMag;
        gradSqSum += gMag * gMag;
        gradSamples++;
        if (gMag > 14) edgeCount++;
      }
    }
  }
  const meanGrad = gradSamples ? gradSum / gradSamples : 0;
  const gradVar = gradSamples ? Math.max(0, gradSqSum / gradSamples - meanGrad * meanGrad) : 0;
  const edgeRatio = gradSamples ? edgeCount / gradSamples : 0;
  const darkRatio = (darkCount / Math.max(1, gw * gh)) * 100;
  const brightRatio = (brightCount / Math.max(1, gw * gh)) * 100;

  // 若画面大片干净留白但有锐利边缘（如纯矢量数据卡），不误判糊片
  const looksCleanVector = edgeRatio > 0.015 && (brightRatio > 55 || darkRatio > 55);
  let sharpStatus: QaGrade = "pass";
  let sharpDetail = "画面边缘锐度正常";
  if (!looksCleanVector) {
    if (gradVar < 30 && edgeRatio < 0.03) {
      sharpStatus = "fail";
      sharpDetail = "画面细节极弱或严重模糊，建议重绘";
    } else if (gradVar < 85 && edgeRatio < 0.08) {
      sharpStatus = "warn";
      sharpDetail = "局部清晰度偏低，请放大检查面料与文字边缘";
    }
  }
  checks.push({
    key: "sharpness",
    label: "清晰度检查",
    status: sharpStatus,
    detail: sharpDetail,
    metric: gradVar.toFixed(1),
  });

  let expStatus: QaGrade = "pass";
  let expDetail = "整体明暗分布均衡";
  if (darkRatio > 88) {
    expStatus = "warn";
    expDetail = `死黑区域占比 ${darkRatio.toFixed(1)}%，画面可能过暗`;
  } else if (brightRatio > 96) {
    expStatus = "warn";
    expDetail = `高光纯白区域占比 ${brightRatio.toFixed(1)}%，请核对主体是否丢失`;
  }
  checks.push({
    key: "exposure",
    label: "曝光与反差",
    status: expStatus,
    detail: expDetail,
    metric: `暗${darkRatio.toFixed(0)}%/亮${brightRatio.toFixed(0)}%`,
  });

  if (options.referenceBuffer) {
    try {
      const [[rr, rg, rb], [or, og, ob]] = await Promise.all([
        computeCenterMeanRgb(options.referenceBuffer),
        computeCenterMeanRgb(buffer),
      ]);
      const [rl, ra, rbb] = rgbToLab(rr, rg, rb);
      const [ol, oa, obb] = rgbToLab(or, og, ob);
      const deltaE = Math.sqrt((rl - ol) ** 2 + (ra - oa) ** 2 + (rbb - obb) ** 2);
      const colorStatus: QaGrade =
        deltaE > 32 ? "fail" : deltaE > 18 ? "warn" : "pass";
      checks.push({
        key: "color_fidelity",
        label: "主体色差 ΔE",
        status: colorStatus,
        detail:
          colorStatus === "pass"
            ? "主体颜色与参考实拍一致"
            : colorStatus === "warn"
              ? `主体色差偏大（ΔE ${deltaE.toFixed(1)}），请核对是否轻微跑色`
              : `主体严重偏色（ΔE ${deltaE.toFixed(1)}），建议重绘防改款`,
        metric: `ΔE ${deltaE.toFixed(1)}`,
      });
    } catch {
      // 参考图不可解码时跳过色偏项，避免误阻断主报告
    }
  }

  if (options.textToCheck !== undefined && options.textToCheck.trim()) {
    const hits = [
      ...new Set(options.textToCheck.match(ABSOLUTE_CLAIM_PATTERN) || []),
    ];
    checks.push({
      key: "compliance_text",
      label: "合规用语检查",
      status: hits.length ? "warn" : "pass",
      detail: hits.length
        ? `检测到绝对化/高危极限词：${hits.join("、")}`
        : "未检出常见绝对化违禁词",
      metric: hits.length ? `${hits.length} 处` : "0 处",
    });
  }

  return summarizeReport(checks, "图片");
}

/** 评估商业视频成片质量（时长、静音/极低音量检测、长黑屏检测） */
export async function evaluateVideoQa(
  buffer: Buffer,
  options: { minDurationSec?: number } = {},
): Promise<MediaQaReport> {
  const dir = await mkdtemp(join(tmpdir(), "xuti-video-qa-"));
  const checks: QaCheckItem[] = [];
  try {
    const filePath = join(dir, "clip.mp4");
    await writeFile(filePath, buffer);
    const log = await runMedia(
      [
        "-i",
        filePath,
        "-vf",
        "blackdetect=d=0.4:pix_th=0.1",
        "-af",
        "volumedetect",
        "-f",
        "null",
        "-",
      ],
      undefined,
      60_000,
    );

    const durMatch = /Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(log);
    const durationSec = durMatch
      ? Number(durMatch[1]) * 3600 + Number(durMatch[2]) * 60 + Number(durMatch[3])
      : 0;
    const minDur = options.minDurationSec ?? 1;
    checks.push({
      key: "duration",
      label: "视频时长",
      status: durationSec >= minDur ? "pass" : "warn",
      detail:
        durationSec >= minDur
          ? `成片时长 ${durationSec.toFixed(1)} 秒`
          : `成片时长偏短（${durationSec.toFixed(1)} 秒）`,
      metric: `${durationSec.toFixed(1)}s`,
    });

    const meanMatch = /mean_volume:\s*(-?[\d.]+)\s*dB/.exec(log);
    const maxMatch = /max_volume:\s*(-?[\d.]+)\s*dB/.exec(log);
    if (!meanMatch) {
      checks.push({
        key: "audio",
        label: "音轨与响度",
        status: "warn",
        detail: "未检测到有效音轨，若为口播/带货成片请补配音或背景乐",
        metric: "无音轨",
      });
    } else {
      const meanDb = Number(meanMatch[1]);
      const maxDb = maxMatch ? Number(maxMatch[1]) : meanDb;
      const isSilent = !Number.isFinite(meanDb) || meanDb < -48 || maxDb < -35;
      checks.push({
        key: "audio",
        label: "音轨与响度",
        status: isSilent ? "warn" : "pass",
        detail: isSilent
          ? `音量过低或接近静音（均值 ${meanDb.toFixed(1)} dB）`
          : `音频响应正常（均值 ${meanDb.toFixed(1)} dB）`,
        metric: `${meanDb.toFixed(1)} dB`,
      });
    }

    const blackHits = log.match(/black_duration:[\d.]+/g) || [];
    checks.push({
      key: "black_frames",
      label: "黑屏片段检测",
      status: blackHits.length > 0 ? "warn" : "pass",
      detail:
        blackHits.length > 0
          ? `检测到 ${blackHits.length} 处超过 0.4 秒的黑屏片段`
          : "未检出异常黑屏片段",
      metric: `${blackHits.length} 处`,
    });

    return summarizeReport(checks, "视频");
  } catch {
    return summarizeReport(
      [
        {
          key: "decode",
          label: "视频解码",
          status: "fail",
          detail: "无法解析该视频文件或缺少有效视频流",
        },
      ],
      "视频",
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
