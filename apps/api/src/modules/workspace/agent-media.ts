import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { videoJobSchema } from "../../../../../packages/contracts/src/assistant-agent.js";
import type { z } from "zod";

const require = createRequire(import.meta.url);
const ffmpeg: string = require("ffmpeg-static");
export function runMedia(
  args: string[],
  signal?: AbortSignal,
  timeout = 180000,
  cwd?: string,
): Promise<string> {
  return new Promise((resolve, reject) => {
    // Never a shell, URL, filter or executable supplied by the model.
    const process = spawn(
      ffmpeg,
      ["-nostdin", "-hide_banner", "-loglevel", "info", ...args],
      { windowsHide: true, stdio: ["ignore", "ignore", "pipe"], signal, cwd },
    );
    let log = "",
      timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      process.kill("SIGKILL");
    }, timeout);
    process.stderr.on("data", (chunk) => {
      log = (log + chunk.toString()).slice(-24000);
    });
    process.on("error", () => {
      clearTimeout(timer);
      reject(Error("媒体处理无法启动或已取消"));
    });
    process.on("close", (code) => {
      clearTimeout(timer);
      if (code === 0) resolve(log);
      else
        reject(
          Error(
            timedOut
              ? "媒体处理超时，请缩短素材后重试"
              : "媒体无法解码或参数不适用，请检查视频格式与裁切时间",
          ),
        );
    });
  });
}
export async function inspectAudio(content: Buffer, ext: string) {
  const format = ({ ".wav": "wav", ".mp3": "mp3", ".m4a": "mov" } as Record<string, string>)[ext];
  if (!format) throw Error("音频格式不支持");
  const dir = await mkdtemp(join(tmpdir(), "xuti-audio-"));
  try {
    const path = join(dir, "audio" + ext);
    await writeFile(path, content);
    const log = await runMedia(["-protocol_whitelist", "file,pipe", "-f", format, "-i", path, "-map", "0:a:0", "-t", "0.1", "-f", "null", "-"], undefined, 30000);
    const parts = log.match(/Duration: (\d+):(\d+):(\d+(?:\.\d+)?)/);
    const duration = parts && Number(parts[1]) * 3600 + Number(parts[2]) * 60 + Number(parts[3]);
    if (!duration || duration > 1800 || /Stream .*Video:(?![^\n]*\(attached pic\))/.test(log)) throw Error("请选择可解码且不超过30分钟的纯音频");
    return { duration, audio: true };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export async function audioToCompactMp3(
  content: Buffer,
  ext: string,
  signal?: AbortSignal,
): Promise<Buffer> {
  const safeExt = ext === ".wav" || ext === ".mp3" || ext === ".m4a" ? ext : ".mp3";
  const dir = await mkdtemp(join(tmpdir(), "xuti-audio-mp3-"));
  try {
    const input = join(dir, "input" + safeExt);
    const output = join(dir, "output.mp3");
    await writeFile(input, content);
    await runMedia(
      [
        "-y",
        "-protocol_whitelist",
        "file,pipe",
        "-i",
        input,
        "-vn",
        "-ac",
        "1",
        "-ar",
        "16000",
        "-b:a",
        "64k",
        output,
      ],
      signal,
      45000,
    );
    return await readFile(output);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export async function mp3ToPcm24k(
  content: Buffer,
  signal?: AbortSignal,
): Promise<Buffer> {
  const dir = await mkdtemp(join(tmpdir(), "xuti-tts-pcm-"));
  try {
    const input = join(dir, "speech.mp3");
    const output = join(dir, "speech.pcm");
    await writeFile(input, content);
    await runMedia(
      [
        "-y",
        "-protocol_whitelist",
        "file,pipe",
        "-f",
        "mp3",
        "-i",
        input,
        "-f",
        "s16le",
        "-acodec",
        "pcm_s16le",
        "-ac",
        "1",
        "-ar",
        "24000",
        output,
      ],
      signal,
      30000,
    );
    return await readFile(output);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export async function inspectVideo(content: Buffer) {
  const dir = await mkdtemp(join(tmpdir(), "xuti-inspect-"));
  try {
    const input = join(dir, "source.mp4");
    await writeFile(input, content);
    const log = await runMedia(
      [
        "-protocol_whitelist",
        "file,pipe",
        "-i",
        input,
        "-t",
        "0.1",
        "-f",
        "null",
        "-",
      ],
      undefined,
      30000,
    );
    const match = log.match(/Duration: (\d+):(\d+):(\d+(?:\.\d+)?)/);
    const duration = match
      ? Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3])
      : 0;
    if (!duration || duration > 1800)
      throw Error("请选择30分钟以内、时长可读取的视频");
    const dimensions = log.match(/Stream .*Video:.*?\b(\d{2,5})x(\d{2,5})\b/);
    return {
      duration,
      audio: /Stream .*Audio:/.test(log),
      width: Number(dimensions?.[1]) || 1280,
      height: Number(dimensions?.[2]) || 720,
    };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
export async function videoFrames(
  content: Buffer,
  duration: number,
  count = 6,
) {
  const dir = await mkdtemp(join(tmpdir(), "xuti-frames-"));
  try {
    const input = join(dir, "source.mp4");
    await writeFile(input, content);
    await runMedia(
      [
        "-protocol_whitelist",
        "file,pipe",
        "-i",
        input,
        "-vf",
        `fps=1/${Math.max(duration / count, 0.1)},scale=640:640:force_original_aspect_ratio=decrease`,
        "-frames:v",
        String(count),
        "-threads",
        "1",
        join(dir, "frame-%02d.jpg"),
      ],
      undefined,
      60000,
    );
    const frames = (await readdir(dir))
      .filter((p) => p.endsWith(".jpg"))
      .sort();
    if (!frames.length) throw Error("视频未能提取画面");
    return Promise.all(
      frames.map(
        async (f) =>
          "data:image/jpeg;base64," +
          (await readFile(join(dir, f))).toString("base64"),
      ),
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
export async function editVideo(
  input: z.infer<typeof videoJobSchema>,
  files: Map<string, { content: Buffer; duration: number; audio: boolean }>,
  progress: (value: number, stage: string) => Promise<void>,
  signal: AbortSignal,
) {
  const dir = await mkdtemp(join(tmpdir(), "xuti-edit-"));
  try {
    const first = files.get(input.clips[0].fileId)!;
    let dimensions =
      input.aspectRatio === "9:16"
        ? [720, 1280]
        : input.aspectRatio === "1:1"
          ? [960, 960]
          : [1280, 720];
    if (input.aspectRatio === "original") {
      const m = await inspectVideo(first.content);
      const w = m.width || 1280,
        h = m.height || 720,
        scale = Math.min(1, 1280 / Math.max(w, h));
      dimensions = [
        Math.max(2, Math.round((w * scale) / 2) * 2),
        Math.max(2, Math.round((h * scale) / 2) * 2),
      ];
    }
    const [w, h] = dimensions;
    for (let i = 0; i < input.clips.length; i++) {
      const clip = input.clips[i],
        file = files.get(clip.fileId)!;
      if (!file || clip.end > file.duration + 0.1)
        throw Error("裁切时间超出素材时长");
      await progress(
        10 + Math.round((i / input.clips.length) * 70),
        `剪辑片段 ${i + 1}/${input.clips.length}`,
      );
      const source = join(dir, `source-${i}.mp4`),
        output = join(dir, `clip-${i}.mp4`);
      await writeFile(source, file.content);
      const duration = (clip.end - clip.start) / clip.speed;
      const args = [
        "-y",
        "-protocol_whitelist",
        "file,pipe",
        "-ss",
        String(clip.start),
        "-t",
        String(clip.end - clip.start),
        "-i",
        source,
      ];
      if (!input.mute && !file.audio)
        args.push(
          "-f",
          "lavfi",
          "-i",
          "anullsrc=channel_layout=stereo:sample_rate=48000",
        );
      args.push(
        "-map",
        "0:v:0",
        "-vf",
        `setpts=(PTS-STARTPTS)/${clip.speed},scale=${w}:${h}:force_original_aspect_ratio=decrease,pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=30`,
        "-c:v",
        "libx264",
        "-preset",
        "veryfast",
        "-crf",
        "23",
        "-pix_fmt",
        "yuv420p",
        "-threads",
        "2",
      );
      if (input.mute) args.push("-an");
      else
        args.push(
          "-map",
          file.audio ? "0:a:0" : "1:a:0",
          "-af",
          `atempo=${clip.speed},aresample=48000,apad`,
          "-c:a",
          "aac",
          "-ac",
          "2",
          "-b:a",
          "128k",
        );
      args.push("-t", String(duration), "-movflags", "+faststart", output);
      await runMedia(args, signal);
    }
    await progress(85, "合成成片");
    await writeFile(
      join(dir, "clips.txt"),
      input.clips.map((_, i) => `file 'clip-${i}.mp4'`).join("\n"),
    );
    const output = join(dir, "result.mp4");
    await runMedia(
      [
        "-y",
        "-f",
        "concat",
        "-safe",
        "1",
        "-i",
        join(dir, "clips.txt"),
        "-c",
        "copy",
        "-movflags",
        "+faststart",
        "-fs",
        "100000000",
        output,
      ],
      signal,
    );
    const result = await readFile(output);
    if (result.length >= 99000000)
      throw Error("成片超过100MB，请缩短片段后重试");
    return result;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/**
 * 优先对超大视频执行无损流重封装（剥离冗余元数据与无效轨道）；
 * 若无损封装后仍超过目标体积，则按目标码率进行高保真 H.264 压缩以落入限制以内。
 */
export async function compressVideoUpload(
  content: Buffer,
  ext: string,
  targetBytes: number,
): Promise<{
  content: Buffer;
  ext: ".mp4" | ".webm";
  mode: "lossless" | "high-fidelity";
}> {
  const safeExt = ext === ".webm" ? ".webm" : ext === ".mov" ? ".mov" : ".mp4";
  const info = await inspectVideo(content);
  const dir = await mkdtemp(join(tmpdir(), "xuti-compress-"));
  try {
    const input = join(dir, `source${safeExt}`);
    await writeFile(input, content);

    // 第一阶段：严格无损流拷贝 + 清除冗余元数据
    const remuxExt: ".mp4" | ".webm" = safeExt === ".webm" ? ".webm" : ".mp4";
    const remuxedPath = join(dir, `remuxed${remuxExt}`);
    try {
      const remuxArgs = [
        "-y",
        "-protocol_whitelist",
        "file,pipe",
        "-i",
        input,
        "-map",
        "0:v:0",
        "-map",
        "0:a?",
        "-c",
        "copy",
        "-map_metadata",
        "-1",
      ];
      if (remuxExt === ".mp4") remuxArgs.push("-movflags", "+faststart");
      remuxArgs.push(remuxedPath);
      await runMedia(remuxArgs, undefined, 60000);
      const remuxed = await readFile(remuxedPath);
      if (remuxed.length > 0 && remuxed.length <= targetBytes) {
        return { content: remuxed, ext: remuxExt, mode: "lossless" };
      }
    } catch {
      // 部分封装或轨道无法直接 stream copy，回退至高保真重编码
    }

    // 第二阶段：保持原分辨率与帧率，按目标体积计算高保真码率上限进行 H.264 压缩
    const totalKbps = Math.floor(
      ((targetBytes * 0.94) * 8) / Math.max(info.duration, 1) / 1000,
    );
    const audioKbps = info.audio
      ? Math.min(128, Math.max(48, Math.floor(totalKbps * 0.12)))
      : 0;
    const videoKbps = Math.max(150, totalKbps - audioKbps);
    const encodedPath = join(dir, "encoded.mp4");

    const attempts = [
      {
        args: [
          "-c:v",
          "libx264",
          "-preset",
          "medium",
          "-crf",
          "18",
          "-maxrate",
          `${videoKbps}k`,
          "-bufsize",
          `${videoKbps * 2}k`,
        ],
      },
      {
        args: [
          "-c:v",
          "libx264",
          "-preset",
          "medium",
          "-b:v",
          `${Math.max(120, Math.floor(videoKbps * 0.78))}k`,
          "-maxrate",
          `${Math.max(150, Math.floor(videoKbps * 0.85))}k`,
          "-bufsize",
          `${Math.max(300, Math.floor(videoKbps * 1.5))}k`,
        ],
      },
    ];

    for (const attempt of attempts) {
      const encodeArgs = [
        "-y",
        "-protocol_whitelist",
        "file,pipe",
        "-i",
        input,
        "-map",
        "0:v:0",
        "-map",
        "0:a?",
        ...attempt.args,
        "-pix_fmt",
        "yuv420p",
        "-map_metadata",
        "-1",
        "-movflags",
        "+faststart",
      ];
      if (info.audio && audioKbps > 0) {
        encodeArgs.push("-c:a", "aac", "-b:a", `${audioKbps}k`);
      } else {
        encodeArgs.push("-an");
      }
      encodeArgs.push(encodedPath);
      await runMedia(encodeArgs, undefined, 240000);
      const encoded = await readFile(encodedPath);
      if (encoded.length > 0 && encoded.length <= targetBytes) {
        return { content: encoded, ext: ".mp4", mode: "high-fidelity" };
      }
    }
    throw Error("视频压缩后仍超过限制，请缩短时长或降低分辨率后重试");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/**
 * 将多段语音合成的 MP3 二进制缓冲区无缝拼接为单一标准 MP3 文件。
 * 统一重采样为 24kHz 单声道 64kbps，避免段间元数据错乱或时长跳变。
 */
export async function concatMp3Buffers(
  segments: Buffer[],
  signal?: AbortSignal,
): Promise<Buffer> {
  if (!segments.length) throw Error("音频合成结果为空");
  if (segments.length === 1) return segments[0];
  const dir = await mkdtemp(join(tmpdir(), "xuti-mp3-concat-"));
  try {
    const entries: string[] = [];
    for (let i = 0; i < segments.length; i++) {
      const segName = `seg-${i}.mp3`;
      await writeFile(join(dir, segName), segments[i]);
      entries.push(`file '${segName}'`);
    }
    const listPath = join(dir, "list.txt");
    const output = join(dir, "merged.mp3");
    await writeFile(listPath, entries.join("\n"));
    await runMedia(
      [
        "-y",
        "-protocol_whitelist",
        "file,pipe",
        "-f",
        "concat",
        "-safe",
        "1",
        "-i",
        listPath,
        "-vn",
        "-ac",
        "1",
        "-ar",
        "24000",
        "-b:a",
        "64k",
        output,
      ],
      signal,
      90000,
    );
    return await readFile(output);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/**
 * 从用户上传的参考视频中按均匀时间点抽取 1~4 张高清 JPEG 关键帧，
 * 供全模态视频生成任务作为画面风格与构图参考。
 */
export async function extractVideoReferenceFrames(
  content: Buffer,
  count = 2,
  signal?: AbortSignal,
): Promise<Buffer[]> {
  const safeCount = Math.max(1, Math.min(4, Math.floor(count)));
  const info = await inspectVideo(content);
  const dir = await mkdtemp(join(tmpdir(), "xuti-vref-"));
  try {
    const input = join(dir, "source.mp4");
    await writeFile(input, content);
    const ratios =
      safeCount === 1
        ? [0.2]
        : safeCount === 2
          ? [0.15, 0.65]
          : safeCount === 3
            ? [0.12, 0.48, 0.82]
            : [0.1, 0.35, 0.62, 0.85];
    const frames: Buffer[] = [];
    for (let i = 0; i < ratios.length; i++) {
      signal?.throwIfAborted();
      const ts = Math.max(
        0,
        Math.min(Math.max(0, info.duration - 0.08), info.duration * ratios[i]),
      );
      const out = join(dir, `ref-${i}.jpg`);
      await runMedia(
        [
          "-y",
          "-protocol_whitelist",
          "file,pipe",
          "-ss",
          ts.toFixed(2),
          "-i",
          input,
          "-frames:v",
          "1",
          "-vf",
          "scale=min(1280\\,iw):min(1280\\,ih):force_original_aspect_ratio=decrease",
          "-q:v",
          "2",
          out,
        ],
        signal,
        45000,
      );
      frames.push(await readFile(out));
    }
    if (!frames.length) throw Error("参考视频未能提取关键帧");
    return frames;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/**
 * 将音频文件（MP3 / WAV / M4A）无损视频流合轨至 MP4 成片。
 * 严格保持原视频时长（音频偏短自动补静音，偏长则在视频结束处精准截断）。
 */
export async function muxVideoWithAudio(
  videoContent: Buffer,
  audioContent: Buffer,
  audioExt: string,
  mode: "replace" | "mix" = "replace",
  signal?: AbortSignal,
): Promise<Buffer> {
  const safeExt =
    audioExt === ".wav" || audioExt === ".mp3" || audioExt === ".m4a"
      ? audioExt
      : ".mp3";
  const videoInfo = await inspectVideo(videoContent);
  const dir = await mkdtemp(join(tmpdir(), "xuti-mux-"));
  try {
    const videoPath = join(dir, "video.mp4");
    const audioPath = join(dir, `audio${safeExt}`);
    const outputPath = join(dir, "muxed.mp4");
    await writeFile(videoPath, videoContent);
    await writeFile(audioPath, audioContent);
    const durationSec = Math.max(0.2, videoInfo.duration).toFixed(3);
    const args =
      mode === "mix" && videoInfo.audio
        ? [
            "-y",
            "-protocol_whitelist",
            "file,pipe",
            "-i",
            videoPath,
            "-i",
            audioPath,
            "-filter_complex",
            "[0:a:0]aresample=48000,volume=0.35[va];[1:a:0]aresample=48000,apad,volume=1.0[na];[va][na]amix=inputs=2:duration=first:dropout_transition=2[aout]",
            "-map",
            "0:v:0",
            "-map",
            "[aout]",
            "-c:v",
            "copy",
            "-c:a",
            "aac",
            "-ac",
            "2",
            "-ar",
            "48000",
            "-b:a",
            "128k",
            "-t",
            durationSec,
            "-movflags",
            "+faststart",
            "-fs",
            "100000000",
            outputPath,
          ]
        : [
            "-y",
            "-protocol_whitelist",
            "file,pipe",
            "-i",
            videoPath,
            "-i",
            audioPath,
            "-map",
            "0:v:0",
            "-map",
            "1:a:0",
            "-c:v",
            "copy",
            "-af",
            "aresample=48000,apad",
            "-c:a",
            "aac",
            "-ac",
            "2",
            "-ar",
            "48000",
            "-b:a",
            "128k",
            "-t",
            durationSec,
            "-movflags",
            "+faststart",
            "-fs",
            "100000000",
            outputPath,
          ];
    await runMedia(args, signal, 120000);
    const result = await readFile(outputPath);
    if (!result.length || result.length >= 99000000) {
      throw Error("合轨成片超过 100MB 限制或输出为空");
    }
    return result;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
