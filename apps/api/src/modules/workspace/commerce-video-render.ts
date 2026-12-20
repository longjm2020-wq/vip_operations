import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { cpus, tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import type {
  WorkflowPolishConfig,
  WorkflowShotPostEdit,
  WorkflowSubtitleCue,
} from "../../../../../packages/contracts/src/commerce-talk-workflow.js";
import { runMedia } from "./agent-media.js";
import {
  buildColorFilterExpr,
  buildEffectFilterExpr,
  buildMotionFilterExpr,
  buildPolishAudioFilterChain,
  buildPolishVisualFilterExpr,
  makeStyledSubtitles,
  splitCaptionChunks,
  type StyledSubtitleScene,
} from "./workflow-post-edit.js";

const width = 720;
const height = 1280;
const maxDuration = 60;
const durationTolerance = 0.3;
const maxVideoBytes = 100 * 1024 * 1024;
const maxImageBytes = 20 * 1024 * 1024;
const renderThreads = String(Math.max(2, Math.min(4, cpus().length || 2)));

export type CommerceVideoScene = {
  start: number;
  end: number;
  caption: string;
  productImageIndex?: number;
};

export type CommerceVideoTemplate =
  | "classic_pip"
  | "dynamic_broll"
  | "editorial_split";

type CommerceVideoInput = {
  presenter: Buffer;
  productImages: readonly Buffer[];
  scenes: readonly CommerceVideoScene[];
  /** 输出画质档位：默认 720p 兼容旧调用，商业投流推荐传 1080p */
  quality?: "720p" | "1080p";
  /** 是否开启人声响度标准化（-14 LUFS） */
  loudnorm?: boolean;
  /** 商业带货混剪版式模板：默认 classic_pip 兼容旧测试，新口播推荐使用 dynamic_broll */
  template?: CommerceVideoTemplate;
};

function validatePresenter(content: Buffer) {
  if (
    content.length < 12 ||
    content.length > maxVideoBytes ||
    content.toString("ascii", 4, 8) !== "ftyp"
  ) {
    throw Error("数字人素材须为 100 MiB 以内、包含口播音轨的 MP4");
  }
}

const movieInput = [
  "-protocol_whitelist",
  "file,pipe",
  "-format_whitelist",
  "mov",
  "-max_pixels",
  String(4096 * 2160),
  "-threads",
  "1",
  "-f",
  "mov",
  "-i",
];

async function inspectPresenterFile(path: string, signal?: AbortSignal) {
  let log: string;
  try {
    log = await runMedia(
      [
        ...movieInput,
        path,
        "-map",
        "0:V:0",
        "-map",
        "0:a:0",
        "-t",
        "0.2",
        "-f",
        "null",
        "-",
      ],
      signal,
      30000,
    );
  } catch (error) {
    signal?.throwIfAborted();
    throw Error("数字人服务返回的视频无法播放，或缺少口播音轨", {
      cause: error,
    });
  }
  const time = log.match(/Duration: (\d+):(\d+):(\d+(?:\.\d+)?)/);
  const duration = time
    ? Number(time[1]) * 3600 + Number(time[2]) * 60 + Number(time[3])
    : 0;
  if (duration < 0.5 || duration > maxDuration + durationTolerance) {
    throw Error("数字人口播时长须介于 0.5 和 60 秒之间");
  }
  return { duration };
}

export async function inspectCommercePresenter(
  content: Buffer,
  signal?: AbortSignal,
) {
  validatePresenter(content);
  const dir = await mkdtemp(join(tmpdir(), "xuti-presenter-"));
  try {
    const path = join(dir, "presenter.mp4");
    await writeFile(path, content, { signal });
    return await inspectPresenterFile(path, signal);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function validateScenes(
  scenes: readonly CommerceVideoScene[],
  duration: number,
  imageCount: number,
) {
  if (!scenes.length || scenes.length > 12 || imageCount > 12) {
    throw Error("带货视频支持 1 至 12 个分镜及最多 12 张商品图");
  }
  let previousEnd = 0;
  for (const scene of scenes) {
    if (
      !Number.isFinite(scene.start) ||
      !Number.isFinite(scene.end) ||
      scene.start < previousEnd ||
      scene.start >= duration ||
      scene.end <= scene.start ||
      scene.end > duration + durationTolerance ||
      [...scene.caption].length > 64
    ) {
      throw Error("分镜时间必须按顺序排列且在口播时长内，每条字幕最多 64 字");
    }
    if (
      scene.productImageIndex !== undefined &&
      (!Number.isInteger(scene.productImageIndex) ||
        scene.productImageIndex < 0 ||
        scene.productImageIndex >= imageCount)
    ) {
      throw Error("分镜引用的商品图片不存在");
    }
    previousEnd = scene.end;
  }
}

function subtitleTime(seconds: number) {
  const units = Math.round(seconds * 100);
  return `${Math.floor(units / 360000)}:${String(Math.floor(units / 6000) % 60).padStart(2, "0")}:${((units / 100) % 60).toFixed(2).padStart(5, "0")}`;
}

function makeSubtitles(
  scenes: readonly CommerceVideoScene[],
  duration: number,
  renderWidth = width,
  renderHeight = height,
  template: CommerceVideoTemplate = "classic_pip",
) {
  const font =
    process.platform === "win32" ? "Microsoft YaHei" : "Noto Sans CJK SC";
  const scale = renderWidth / width;
  const sc = (n: number) => Math.round(n * scale);
  const events = scenes.flatMap((scene) => {
    const chunks = splitCaptionChunks(scene.caption, scene.start, Math.min(scene.end, duration), 14);
    const out = chunks.map(
      (chunk) =>
        `Dialogue: 0,${subtitleTime(chunk.start)},${subtitleTime(chunk.end)},Caption,,0,0,0,,${chunk.text}`,
    );
    // 动感 B-roll 模板在商品切镜前 2.5 秒弹出精炼顶部卖点条
    if (template === "dynamic_broll" && scene.productImageIndex !== undefined && chunks[0]) {
      const badgeEnd = Math.min(scene.end, scene.start + 2.5, duration);
      const badgeText = chunks[0].text.slice(0, 12);
      if (badgeEnd > scene.start + 0.2 && badgeText) {
        out.push(
          `Dialogue: 1,${subtitleTime(scene.start)},${subtitleTime(badgeEnd)},TitleBadge,,0,0,0,,{\\an8\\pos(${Math.round(renderWidth / 2)},${Math.round(renderHeight * 0.08)})\\fad(120,180)}${badgeText}`,
        );
      }
    }
    return out;
  });
  if (!events.length) return "";
  return [
    "[Script Info]",
    "ScriptType: v4.00+",
    `PlayResX: ${renderWidth}`,
    `PlayResY: ${renderHeight}`,
    "WrapStyle: 0",
    "",
    "[V4+ Styles]",
    "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding",
    `Style: Caption,${font},${sc(37)},&H00FFFFFF,&H00FFFFFF,&H00161616,&H80161616,-1,0,0,0,100,100,0,0,1,${sc(3)},1,2,${sc(46)},${sc(46)},${sc(105)},1`,
    `Style: TitleBadge,${font},${sc(34)},&H0038EBFF,&H00FFFFFF,&H00141418,&HA8141418,-1,0,0,0,100,100,1,0,3,${sc(8)},0,8,${sc(36)},${sc(36)},${sc(60)},1`,
    "",
    "[Events]",
    "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
    ...events,
    "",
  ].join("\n");
}

async function prepareProductImage(
  content: Buffer,
  path: string,
  targetWidth = width,
  targetHeight = height,
) {
  if (!content.length || content.length > maxImageBytes) {
    throw Error("商品图须为 20 MiB 以内的图片");
  }
  const supportedImage =
    content.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff])) ||
    content
      .subarray(0, 8)
      .equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) ||
    (content.toString("ascii", 0, 4) === "RIFF" &&
      content.toString("ascii", 8, 12) === "WEBP");
  if (!supportedImage) throw Error("商品图须为 JPG、PNG 或 WebP 图片");
  try {
    const image = sharp(content, { limitInputPixels: 16000000 });
    const { format, pages } = await image.metadata();
    if (
      !format ||
      !["jpeg", "png", "webp"].includes(format) ||
      (pages ?? 1) > 1
    ) {
      throw Error("unsupported product image");
    }
    const pipeline = image.autoOrient().toColourspace("srgb");
    if (targetWidth * 16 === targetHeight * 9) {
      const scale = targetWidth / width;
      const boxW = Math.round(680 * scale);
      const boxH = Math.round(912 * scale);
      const padTop = Math.round(174 * scale);
      const padSide = Math.round(20 * scale);
      const padBottom = Math.max(0, targetHeight - boxH - padTop);
      await pipeline
        .resize(boxW, boxH, { fit: "contain", background: "#16181c" })
        .flatten({ background: "#16181c" })
        .extend({
          top: padTop,
          bottom: padBottom,
          left: padSide,
          right: Math.max(0, targetWidth - boxW - padSide),
          background: "#16181c",
        })
        .png()
        .toFile(path);
    } else {
      await pipeline
        .resize(targetWidth, targetHeight, { fit: "contain", background: "#16181c" })
        .flatten({ background: "#16181c" })
        .png()
        .toFile(path);
    }
  } catch (error) {
    throw Error("商品图无法读取，请选择有效的 JPG、PNG 或 WebP 图片", {
      cause: error,
    });
  }
}

function enableDuring(scenes: readonly CommerceVideoScene[]) {
  return scenes
    .map(
      ({ start, end }) => `gte(t,${start.toFixed(3)})*lt(t,${end.toFixed(3)})`,
    )
    .join("+");
}

export async function renderCommerceVideo(
  input: CommerceVideoInput,
  signal?: AbortSignal,
) {
  validatePresenter(input.presenter);
  const template: CommerceVideoTemplate = input.template || "classic_pip";
  const renderWidth = input.quality === "1080p" ? 1080 : width;
  const renderHeight = input.quality === "1080p" ? 1920 : height;
  const scale = renderWidth / width;
  const sc = (n: number) => Math.round(n * scale);
  const dir = await mkdtemp(join(tmpdir(), "xuti-commerce-"));
  try {
    const presenterPath = join(dir, "presenter.mp4");
    await writeFile(presenterPath, input.presenter, { signal });
    const { duration } = await inspectPresenterFile(presenterPath, signal);
    validateScenes(input.scenes, duration, input.productImages.length);

    const productScenes = input.scenes.filter(
      (scene) => scene.productImageIndex !== undefined,
    );
    const sources = [
      ...new Set(productScenes.map((scene) => scene.productImageIndex!)),
    ];
    const args = [
      "-y",
      "-filter_complex_threads",
      renderThreads,
      ...movieInput,
      presenterPath,
    ];
    const isSplit = template === "editorial_split";
    const splitTopH = Math.round(renderHeight * 0.56);
    const splitBotH = renderHeight - splitTopH;
    const filters = [
      `[0:V:0]setpts=PTS-STARTPTS,scale=${renderWidth}:${renderHeight}:force_original_aspect_ratio=decrease:force_divisible_by=2,pad=${renderWidth}:${renderHeight}:(ow-iw)/2:(oh-ih)/2:color=0x16181c,setsar=1,fps=30${sources.length ? ",split=2[base0][inset-source]" : "[base0]"}`,
    ];
    for (const [index, source] of sources.entries()) {
      signal?.throwIfAborted();
      const imagePath = join(dir, `product-${index}.png`);
      const targetW = renderWidth;
      const targetH = isSplit ? splitTopH : renderHeight;
      await prepareProductImage(
        input.productImages[source],
        imagePath,
        targetW,
        targetH,
      );
      args.push(
        "-protocol_whitelist",
        "file,pipe",
        "-threads",
        "1",
        ...(template === "dynamic_broll" ? ["-loop", "1", "-t", String(duration)] : []),
        "-f",
        "image2",
        "-i",
        imagePath,
      );
      const scenes = productScenes.filter(
        (scene) => scene.productImageIndex === source,
      );
      if (template === "dynamic_broll") {
        // 温和推近运镜（最多放大 8%），消除静态商品图僵硬感
        const zoomExpr = `scale=w='trunc(${renderWidth}*(1+0.08*min(t/${Math.max(1, duration).toFixed(2)},1))/2)*2':h='trunc(${renderHeight}*(1+0.08*min(t/${Math.max(1, duration).toFixed(2)},1))/2)*2':eval=frame,crop=${renderWidth}:${renderHeight}`;
        filters.push(`[${index + 1}:v]fps=30,${zoomExpr}[broll${index}]`);
        filters.push(
          `[base${index}][broll${index}]overlay=0:0:enable='${enableDuring(scenes)}'[base${index + 1}]`,
        );
      } else {
        filters.push(
          `[base${index}][${index + 1}:v]overlay=0:0:enable='${enableDuring(scenes)}'[base${index + 1}]`,
        );
      }
    }

    let picture = `[base${sources.length}]`;
    if (sources.length) {
      if (isSplit) {
        // 细节讲解双分屏：上半 56% 商品细节，下半 44% 主播口播同屏不遮挡
        filters.push(
          `[inset-source]scale=${renderWidth}:${splitBotH}:force_original_aspect_ratio=increase,crop=${renderWidth}:${splitBotH}[inset]`,
        );
        filters.push(
          `${picture}[inset]overlay=0:${splitTopH}:enable='${enableDuring(productScenes)}'[picture]`,
        );
      } else {
        filters.push(
          `[inset-source]scale=${sc(144)}:${sc(256)},pad=${sc(148)}:${sc(260)}:${sc(2)}:${sc(2)}:color=0x262932[inset]`,
        );
        filters.push(
          `${picture}[inset]overlay=${sc(544)}:${sc(38)}:enable='${enableDuring(productScenes)}'[picture]`,
        );
      }
      picture = "[picture]";
    }
    const captions = makeSubtitles(
      input.scenes,
      duration,
      renderWidth,
      renderHeight,
      template,
    );
    if (captions) {
      await writeFile(join(dir, "captions.ass"), captions, { signal });
      filters.push(`${picture}ass=captions.ass[captioned]`);
      picture = "[captioned]";
    }
    const audioFilter = input.loudnorm
      ? "aresample=48000:async=1:first_pts=0,loudnorm=I=-14:TP=-1.5:LRA=11"
      : "aresample=48000:async=1:first_pts=0";

    const outputPath = join(dir, "result.mp4");
    await runMedia(
      [
        ...args,
        "-filter_complex",
        filters.join(";"),
        "-map",
        picture,
        "-map",
        "0:a:0",
        "-af",
        audioFilter,
        "-c:a",
        "aac",
        "-b:a",
        "128k",
        "-c:v",
        "libx264",
        "-pix_fmt",
        "yuv420p",
        "-crf",
        "22",
        "-preset",
        "veryfast",
        "-threads",
        renderThreads,
        "-map_metadata",
        "-1",
        "-map_chapters",
        "-1",
        "-movflags",
        "+faststart",
        "-t",
        String(duration),
        "-fs",
        String(maxVideoBytes),
        outputPath,
      ],
      signal,
      120000,
      dir,
    );
    const fileSize = (await stat(outputPath)).size;
    const result = await inspectPresenterFile(outputPath, signal);
    if (
      !fileSize ||
      fileSize >= maxVideoBytes ||
      result.duration + durationTolerance < duration
    ) {
      throw Error("导出未完整完成，请缩短视频后重试");
    }
    return {
      content: await readFile(outputPath, { signal }),
      duration: result.duration,
      width: renderWidth,
      height: renderHeight,
    };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export type WorkflowRenderSegment = {
  kind: "video" | "image";
  content: Buffer;
  caption: string;
  durationSec: number;
  postEdit?: WorkflowShotPostEdit;
  /** 可选独立配音轨音频数据（MP3/WAV/M4A） */
  audioContent?: Buffer;
  /** 是否静音原画面音轨（例如画面已分离音频） */
  audioMuted?: boolean;
  /** 可选分句字幕时间片 */
  subtitleCues?: WorkflowSubtitleCue[];
};

/** 按工作流目标画幅比例与画质档位解析成片输出分辨率（均为偶数像素） */
export function resolveWorkflowRenderDimensions(
  aspectRatio?: string,
  quality: "720p" | "1080p" = "1080p",
): {
  width: number;
  height: number;
} {
  if (quality === "1080p") {
    if (aspectRatio === "16:9") return { width: 1920, height: 1080 };
    if (aspectRatio === "3:4") return { width: 1080, height: 1440 };
    if (aspectRatio === "4:3") return { width: 1440, height: 1080 };
    if (aspectRatio === "1:1") return { width: 1080, height: 1080 };
    return { width: 1080, height: 1920 };
  }
  if (aspectRatio === "16:9") return { width: 1280, height: 720 };
  if (aspectRatio === "3:4") return { width: 720, height: 960 };
  if (aspectRatio === "4:3") return { width: 960, height: 720 };
  if (aspectRatio === "1:1") return { width: 720, height: 720 };
  return { width, height };
}

/**
 * 将服装口播工作流的多类型分镜（对口型视频、三维预演视频、B-roll 视频、商品/分镜静态图）
 * 统一缩放为目标画幅比例 30fps，应用每镜滤镜、特效、关键帧运镜动画与镜头转场（xfade），
 * 并烧录 AE 级动态中文字幕与顶部卖点花字，合成最终成片 MP4。
 */
export async function renderWorkflowVideo(
  segments: readonly WorkflowRenderSegment[],
  signal?: AbortSignal,
  options?: {
    aspectRatio?: string;
    quality?: "720p" | "1080p";
    loudnorm?: boolean;
    polish?: WorkflowPolishConfig;
  },
) {
  if (!segments.length || segments.length > 24) {
    throw Error("成片合成支持 1 至 24 个分镜片段");
  }
  const { width: renderWidth, height: renderHeight } =
    resolveWorkflowRenderDimensions(options?.aspectRatio, options?.quality || "1080p");
  const polish = options?.polish?.enabled ? options.polish : undefined;
  const targetFps = polish?.smoothFps === 60 ? 60 : 30;
  const polishVisualExpr = buildPolishVisualFilterExpr(polish);
  const polishAudioExpr = buildPolishAudioFilterChain(polish);
  const wfAudioFilter = polishAudioExpr
    ? `aresample=48000:async=1:first_pts=0,${polishAudioExpr}`
    : options?.loudnorm
      ? "aresample=48000:async=1:first_pts=0,loudnorm=I=-14:TP=-1.5:LRA=11"
      : "aresample=48000:async=1:first_pts=0";
  const dir = await mkdtemp(join(tmpdir(), "xuti-workflow-render-"));
  try {
    const normalizedSegments: Array<{
      path: string;
      duration: number;
      caption: string;
      postEdit?: WorkflowShotPostEdit;
      subtitleCues?: WorkflowSubtitleCue[];
    }> = [];

    for (const [index, segment] of segments.entries()) {
      signal?.throwIfAborted();
      const segOut = join(dir, `seg-${index}.mp4`);
      const pe = segment.postEdit;
      const colorExpr = buildColorFilterExpr(pe?.filter);
      const effectExpr = buildEffectFilterExpr(pe?.effect);
      let externalAudioPath: string | undefined;
      if (segment.audioContent && segment.audioContent.length > 0) {
        const audioExt =
          segment.audioContent.subarray(0, 4).toString("ascii") === "RIFF"
            ? ".wav"
            : segment.audioContent.length >= 8 &&
                segment.audioContent.subarray(4, 8).toString("ascii") === "ftyp"
              ? ".m4a"
              : ".mp3";
        externalAudioPath = join(dir, `audio-${index}${audioExt}`);
        await writeFile(externalAudioPath, segment.audioContent, { signal });
      }

      if (segment.kind === "video") {
        validatePresenter(segment.content);
        const rawPath = join(dir, `raw-${index}.mp4`);
        await writeFile(rawPath, segment.content, { signal });
        let segDuration = Math.max(1, Math.min(30, segment.durationSec || 5));
        let hasAudio = true;
        try {
          const info = await inspectPresenterFile(rawPath, signal);
          segDuration = info.duration;
        } catch {
          hasAudio = false;
        }
        const motionExpr = buildMotionFilterExpr(
          pe?.motion,
          "video",
          renderWidth,
          renderHeight,
          segDuration,
        );
        const vfChain = [
          `scale=${renderWidth}:${renderHeight}:force_original_aspect_ratio=decrease:force_divisible_by=2,pad=${renderWidth}:${renderHeight}:(ow-iw)/2:(oh-ih)/2:color=0x16181c,setsar=1,fps=${targetFps}`,
          motionExpr,
          colorExpr,
          effectExpr,
          polishVisualExpr,
        ]
          .filter(Boolean)
          .join(",");

        let args: string[];
        if (externalAudioPath) {
          const durStr = segDuration.toFixed(3);
          const masterSuffix = polishAudioExpr
            ? `,${polishAudioExpr}`
            : options?.loudnorm
              ? ",loudnorm=I=-14:TP=-1.5:LRA=11"
              : "";
          // 画面原声未静音且启用商业母带时，采用 sidechaincompress 实现人声进、背景原声自动闪避
          const audioGraph =
            segment.audioMuted || !hasAudio
              ? `[1:a]aresample=48000:async=1:first_pts=0,apad=whole_dur=${durStr},atrim=0:${durStr},asetpts=PTS-STARTPTS${masterSuffix}[aout]`
              : polish?.audioMastering
                ? `[1:a:0]aresample=48000,apad=whole_dur=${durStr},atrim=0:${durStr},asetpts=PTS-STARTPTS,asplit=2[vo_sc][vo_mix];[0:a:0]aresample=48000,volume=0.35,atrim=0:${durStr},asetpts=PTS-STARTPTS[orig];[orig][vo_sc]sidechaincompress=threshold=0.04:ratio=6:attack=25:release=280[orig_ducked];[orig_ducked][vo_mix]amix=inputs=2:duration=first:dropout_transition=2,aresample=48000:async=1:first_pts=0${masterSuffix}[aout]`
                : `[0:a:0]aresample=48000,volume=0.20,atrim=0:${durStr},asetpts=PTS-STARTPTS[orig];[1:a:0]aresample=48000,apad=whole_dur=${durStr},atrim=0:${durStr},asetpts=PTS-STARTPTS[vo];[orig][vo]amix=inputs=2:duration=first:dropout_transition=2,aresample=48000:async=1:first_pts=0${masterSuffix}[aout]`;
          args = [
            "-y",
            ...movieInput,
            rawPath,
            "-protocol_whitelist",
            "file,pipe",
            "-i",
            externalAudioPath,
            "-filter_complex",
            `[0:V:0]${vfChain}[vout];${audioGraph}`,
            "-map",
            "[vout]",
            "-map",
            "[aout]",
            "-t",
            durStr,
            "-ar",
            "48000",
            "-ac",
            "2",
            "-c:v",
            "libx264",
            "-pix_fmt",
            "yuv420p",
            "-crf",
            "22",
            "-preset",
            "veryfast",
            "-c:a",
            "aac",
            "-b:a",
            "128k",
            "-threads",
            renderThreads,
            segOut,
          ];
        } else if (hasAudio && !segment.audioMuted) {
          args = [
            "-y",
            ...movieInput,
            rawPath,
            "-vf",
            vfChain,
            "-af",
            wfAudioFilter,
            "-ar",
            "48000",
            "-ac",
            "2",
            "-c:v",
            "libx264",
            "-pix_fmt",
            "yuv420p",
            "-crf",
            "22",
            "-preset",
            "veryfast",
            "-c:a",
            "aac",
            "-b:a",
            "128k",
            "-threads",
            renderThreads,
            segOut,
          ];
        } else {
          args = [
            "-y",
            ...movieInput,
            rawPath,
            "-f",
            "lavfi",
            "-i",
            "anullsrc=channel_layout=stereo:sample_rate=48000",
            "-map",
            "0:V:0",
            "-map",
            "1:a:0",
            "-shortest",
            "-vf",
            vfChain,
            "-c:v",
            "libx264",
            "-pix_fmt",
            "yuv420p",
            "-crf",
            "22",
            "-preset",
            "veryfast",
            "-c:a",
            "aac",
            "-b:a",
            "128k",
            "-threads",
            "2",
            segOut,
          ];
        }
        await runMedia(args, signal, 90000, dir);
        const verified = await inspectPresenterFile(segOut, signal);
        normalizedSegments.push({
          path: segOut,
          duration: verified.duration,
          caption: segment.caption.slice(0, 180),
          postEdit: pe,
          subtitleCues: segment.subtitleCues,
        });
      } else {
        const imgPath = join(dir, `img-${index}.png`);
        await prepareProductImage(segment.content, imgPath, renderWidth, renderHeight);
        const segDuration = Math.max(2, Math.min(15, segment.durationSec || 4));
        const motionExpr = buildMotionFilterExpr(
          pe?.motion,
          "image",
          renderWidth,
          renderHeight,
          segDuration,
        );
        const vfChain = [
          motionExpr || `scale=${renderWidth}:${renderHeight},setsar=1,fps=${targetFps}`,
          `fps=${targetFps}`,
          "setsar=1",
          colorExpr,
          effectExpr,
          polishVisualExpr,
        ]
          .filter(Boolean)
          .join(",");

        const durStr = segDuration.toFixed(3);
        const imgArgs = externalAudioPath
          ? [
              "-y",
              "-loop",
              "1",
              "-t",
              durStr,
              "-protocol_whitelist",
              "file,pipe",
              "-f",
              "image2",
              "-i",
              imgPath,
              "-protocol_whitelist",
              "file,pipe",
              "-i",
              externalAudioPath,
              "-map",
              "0:v:0",
              "-map",
              "1:a:0",
              "-vf",
              vfChain,
              "-af",
              `${wfAudioFilter},apad=whole_dur=${durStr},atrim=0:${durStr},asetpts=PTS-STARTPTS`,
              "-ar",
              "48000",
              "-ac",
              "2",
              "-t",
              durStr,
              "-c:v",
              "libx264",
              "-pix_fmt",
              "yuv420p",
              "-crf",
              "22",
              "-preset",
              "veryfast",
              "-c:a",
              "aac",
              "-b:a",
              "128k",
              "-threads",
              "2",
              segOut,
            ]
          : [
              "-y",
              "-loop",
              "1",
              "-t",
              String(segDuration),
              "-protocol_whitelist",
              "file,pipe",
              "-f",
              "image2",
              "-i",
              imgPath,
              "-f",
              "lavfi",
              "-t",
              String(segDuration),
              "-i",
              "anullsrc=channel_layout=stereo:sample_rate=48000",
              "-vf",
              vfChain,
              "-c:v",
              "libx264",
              "-pix_fmt",
              "yuv420p",
              "-crf",
              "22",
              "-preset",
              "veryfast",
              "-c:a",
              "aac",
              "-b:a",
              "128k",
              "-shortest",
              "-threads",
              "2",
              segOut,
            ];
        await runMedia(imgArgs, signal, 90000, dir);
        const verified = await inspectPresenterFile(segOut, signal);
        normalizedSegments.push({
          path: segOut,
          duration: verified.duration,
          caption: segment.caption.slice(0, 180),
          postEdit: pe,
          subtitleCues: segment.subtitleCues,
        });
      }
    }

    // 计算时间轴与转场重叠，并构建字幕时间表
    const hasTransitions =
      normalizedSegments.length > 1 &&
      normalizedSegments.some(
        (seg, idx) => idx > 0 && seg.postEdit?.transition && seg.postEdit.transition !== "none",
      );

    const subtitleScenes: StyledSubtitleScene[] = [];
    let timelineCursor = 0;
    const transitionPlan: Array<{ transition: string; duration: number; offset: number }> = [];

    for (const [idx, seg] of normalizedSegments.entries()) {
      const requestedTrans = seg.postEdit?.transition || "none";
      const requestedDur = seg.postEdit?.transitionDurationSec || 0.4;
      const prevDur = idx > 0 ? normalizedSegments[idx - 1].duration : 0;
      const effectiveDur =
        idx > 0 && requestedTrans !== "none"
          ? Math.min(requestedDur, prevDur * 0.4, seg.duration * 0.4)
          : 0;
      const start = Math.max(0, timelineCursor - effectiveDur);
      if (idx > 0 && hasTransitions) {
        transitionPlan.push({
          transition: requestedTrans === "none" ? "fade" : requestedTrans,
          duration: Math.max(0.05, effectiveDur || 0.05),
          offset: Math.max(0, start),
        });
      }
      subtitleScenes.push({
        start,
        end: start + seg.duration,
        caption: seg.caption,
        subtitleStyle: seg.postEdit?.subtitleStyle,
        titleOverlay: seg.postEdit?.titleOverlay,
        subtitlePosX: seg.postEdit?.subtitlePosX,
        subtitlePosY: seg.postEdit?.subtitlePosY,
        subtitleMaxChars: seg.postEdit?.subtitleMaxChars,
        subtitleCues: seg.subtitleCues,
      });
      timelineCursor = start + seg.duration;
    }

    const mergedPath = join(dir, "merged.mp4");
    if (hasTransitions) {
      const mergeArgs: string[] = ["-y", "-filter_complex_threads", renderThreads];
      for (const seg of normalizedSegments) {
        mergeArgs.push(...movieInput, seg.path);
      }
      const filterParts: string[] = [];
      for (let i = 0; i < normalizedSegments.length; i++) {
        filterParts.push(`[${i}:v]settb=AVTB,fps=${targetFps}[v${i}]`);
        filterParts.push(`[${i}:a]aresample=48000[a${i}]`);
      }
      let currentV = "v0";
      let currentA = "a0";
      for (let i = 1; i < normalizedSegments.length; i++) {
        const step = transitionPlan[i - 1];
        const nextV = `xv${i}`;
        const nextA = `xa${i}`;
        filterParts.push(
          `[${currentV}][v${i}]xfade=transition=${step.transition}:duration=${step.duration.toFixed(3)}:offset=${step.offset.toFixed(3)}[${nextV}]`,
        );
        filterParts.push(
          `[${currentA}][a${i}]acrossfade=d=${step.duration.toFixed(3)}:c1=tri:c2=tri[${nextA}]`,
        );
        currentV = nextV;
        currentA = nextA;
      }
      mergeArgs.push(
        "-filter_complex",
        filterParts.join(";"),
        "-map",
        `[${currentV}]`,
        "-map",
        `[${currentA}]`,
        "-c:v",
        "libx264",
        "-pix_fmt",
        "yuv420p",
        "-crf",
        "22",
        "-preset",
        "veryfast",
        "-c:a",
        "aac",
        "-b:a",
        "128k",
        "-threads",
        renderThreads,
        mergedPath,
      );
      await runMedia(mergeArgs, signal, 120000, dir);
    } else {
      const concatListPath = join(dir, "concat.txt");
      await writeFile(
        concatListPath,
        normalizedSegments
          .map((s) => `file '${s.path.replaceAll("'", "'\\''")}'`)
          .join("\n"),
        { signal },
      );
      await runMedia(
        [
          "-y",
          "-f",
          "concat",
          "-safe",
          "0",
          "-i",
          concatListPath,
          "-c",
          "copy",
          mergedPath,
        ],
        signal,
        90000,
        dir,
      );
    }

    const outputPath = join(dir, "final.mp4");
    const captions = makeStyledSubtitles(
      subtitleScenes,
      timelineCursor,
      renderWidth,
      renderHeight,
    );
    if (captions) {
      await writeFile(join(dir, "captions.ass"), captions, { signal });
      await runMedia(
        [
          "-y",
          ...movieInput,
          mergedPath,
          "-vf",
          "ass=captions.ass",
          "-c:v",
          "libx264",
          "-pix_fmt",
          "yuv420p",
          "-crf",
          "22",
          "-preset",
          "veryfast",
          "-c:a",
          "copy",
          "-movflags",
          "+faststart",
          "-threads",
          renderThreads,
          "-fs",
          String(maxVideoBytes),
          outputPath,
        ],
        signal,
        120000,
        dir,
      );
    } else {
      await runMedia(
        [
          "-y",
          ...movieInput,
          mergedPath,
          "-c",
          "copy",
          "-movflags",
          "+faststart",
          outputPath,
        ],
        signal,
        60000,
        dir,
      );
    }

    const finalInfo = await inspectPresenterFile(outputPath, signal);
    return {
      content: await readFile(outputPath, { signal }),
      duration: finalInfo.duration,
      width: renderWidth,
      height: renderHeight,
    };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
