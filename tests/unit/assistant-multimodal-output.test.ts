import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import {
  audioJobSchema,
  videoGenerationSchema,
  videoJobSchema,
} from "../../packages/contracts/src/assistant-agent.js";
import {
  agentToolDefinitions,
  splitSpeechText,
} from "../../apps/api/src/modules/workspace/agent-jobs.js";
import {
  concatMp3Buffers,
  extractVideoReferenceFrames,
  inspectAudio,
  inspectVideo,
  muxVideoWithAudio,
  runMedia,
} from "../../apps/api/src/modules/workspace/agent-media.js";

async function buildSampleMedia() {
  const dir = await mkdtemp(join(tmpdir(), "xuti-multimodal-test-"));
  try {
    const silentMp4Path = join(dir, "silent.mp4");
    const voicedMp4Path = join(dir, "voiced.mp4");
    const mp3APath = join(dir, "part-a.mp3");
    const mp3BPath = join(dir, "part-b.mp3");

    await runMedia([
      "-y",
      "-f",
      "lavfi",
      "-i",
      "testsrc=duration=2:size=640x360:rate=24",
      "-c:v",
      "libx264",
      "-pix_fmt",
      "yuv420p",
      "-movflags",
      "+faststart",
      silentMp4Path,
    ]);
    await runMedia([
      "-y",
      "-f",
      "lavfi",
      "-i",
      "testsrc=duration=2:size=640x360:rate=24",
      "-f",
      "lavfi",
      "-i",
      "sine=frequency=440:duration=2",
      "-c:v",
      "libx264",
      "-pix_fmt",
      "yuv420p",
      "-c:a",
      "aac",
      "-movflags",
      "+faststart",
      voicedMp4Path,
    ]);
    await runMedia([
      "-y",
      "-f",
      "lavfi",
      "-i",
      "sine=frequency=520:duration=1",
      "-ac",
      "1",
      "-ar",
      "24000",
      "-b:a",
      "64k",
      mp3APath,
    ]);
    await runMedia([
      "-y",
      "-f",
      "lavfi",
      "-i",
      "sine=frequency=660:duration=1",
      "-ac",
      "1",
      "-ar",
      "24000",
      "-b:a",
      "64k",
      mp3BPath,
    ]);
    return {
      silentMp4: await readFile(silentMp4Path),
      voicedMp4: await readFile(voicedMp4Path),
      mp3A: await readFile(mp3APath),
      mp3B: await readFile(mp3BPath),
    };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

describe("小序多模态输出能力（图像 / 全模态视频 / 音频输出）", () => {
  it("主对话创作工具列表同时覆盖文档、图像、全模态视频、视频剪辑与音频输出", () => {
    const names = agentToolDefinitions.map((tool) => tool.function.name);
    expect(names).toEqual(
      expect.arrayContaining([
        "create_document",
        "generate_image",
        "generate_video",
        "edit_video",
        "generate_audio",
      ]),
    );
  });

  it("音频输出与全模态视频契约严格校验多模态参数并兼容纯文本生视频", () => {
    const sampleUuid = "126c22ac-edac-4a99-8770-a4974fbe00f7";
    const audioUuid = "226c22ac-edac-4a99-8770-a4974fbe00f8";

    expect(
      audioJobSchema.safeParse({
        title: "春装新品早报配音",
        text: "各位同事早上好，今日春装新品核心推荐三款风衣与真丝衬衫。",
        voice: "longanhuan",
      }).success,
    ).toBe(true);
    expect(
      audioJobSchema.safeParse({
        title: "空文本失败",
        text: "   ",
      }).success,
    ).toBe(false);
    expect(
      audioJobSchema.safeParse({
        title: "非法音色失败",
        text: "测试内容",
        voice: "unknown-voice",
      }).success,
    ).toBe(false);

    // 纯文本生视频（无参考图）+ 音频配音合轨
    const textToVideo = videoGenerationSchema.safeParse({
      title: "春装街拍短片",
      prompt: "模特身穿米色长风衣漫步在春日梧桐街道，柔和自然光",
      duration: 5,
      aspectRatio: "9:16",
      audioFileId: audioUuid,
      audioMixMode: "replace",
    });
    expect(textToVideo.success).toBe(true);
    if (textToVideo.success) {
      expect(textToVideo.data.referenceIds).toEqual([]);
      expect(textToVideo.data.audioFileId).toBe(audioUuid);
    }

    // 参考视频 + 参考图 + 音频混合
    const omniVideo = videoGenerationSchema.safeParse({
      title: "参考视频风格延展",
      prompt: "延续参考视频运镜节奏并突出面料垂坠质感",
      referenceIds: [sampleUuid],
      videoReferenceId: sampleUuid,
      audioFileId: audioUuid,
      audioMixMode: "mix",
      duration: 10,
      aspectRatio: "16:9",
    });
    expect(omniVideo.success).toBe(true);

    // 超过 30 秒依然被拒绝
    expect(
      videoGenerationSchema.safeParse({
        title: "超长拒绝",
        prompt: "测试",
        duration: 31,
        aspectRatio: "16:9",
      }).success,
    ).toBe(false);

    // 视频剪辑支持可选配音音轨
    expect(
      videoJobSchema.safeParse({
        title: "剪辑并配音",
        clips: [{ fileId: sampleUuid, start: 0, end: 5, speed: 1 }],
        aspectRatio: "9:16",
        mute: false,
        audioFileId: audioUuid,
        audioMixMode: "replace",
      }).success,
    ).toBe(true);
  });

  it("长篇语音稿按段落与标点无损切分且严格受限单段字符数", () => {
    const short = splitSpeechText("这是一段简短语音播报。", 200);
    expect(short).toEqual(["这是一段简短语音播报。"]);

    const longText = [
      "第一段聚焦春装新品上新节奏，风衣与针织开衫成为主推核心单品。",
      "第二段分析近七日销售转化表现，加购率同比提升明显，建议加大短视频展示力度！",
      "第三段汇总备货与仓配安排，核心尺码已补齐安全库存，随时响应大促流量。",
    ].join("\n");
    const parts = splitSpeechText(longText, 60);
    expect(parts.length).toBeGreaterThanOrEqual(3);
    expect(parts.every((p) => p.length > 0 && p.length <= 60)).toBe(true);
    expect(parts.join("").replace(/\s+/g, "")).toBe(
      longText.replace(/\s+/g, ""),
    );

    const noPunctuation = "衣".repeat(175);
    const forced = splitSpeechText(noPunctuation, 60);
    expect(forced).toEqual(["衣".repeat(60), "衣".repeat(60), "衣".repeat(55)]);
  });

  it(
    "真实 ffmpeg 媒体管线可完成多段 MP3 拼接、参考视频抽帧及音视频无损合轨",
    async () => {
      const { silentMp4, voicedMp4, mp3A, mp3B } = await buildSampleMedia();

      // 1) 多段 MP3 拼接
      const mergedMp3 = await concatMp3Buffers([mp3A, mp3B]);
      const mergedAudioInfo = await inspectAudio(mergedMp3, ".mp3");
      expect(mergedAudioInfo.audio).toBe(true);
      expect(mergedAudioInfo.duration).toBeGreaterThan(1.7);
      expect(mergedAudioInfo.duration).toBeLessThan(2.5);

      // 2) 从参考视频抽取 2 张高清 JPEG 关键帧
      const frames = await extractVideoReferenceFrames(silentMp4, 2);
      expect(frames).toHaveLength(2);
      for (const frame of frames) {
        const meta = await sharp(frame).metadata();
        expect(meta.format).toBe("jpeg");
        expect(meta.width).toBe(640);
        expect(meta.height).toBe(360);
      }

      // 3) 无声视频 + 1 秒 MP3 配音（replace 模式）：成片必须有音轨且完整保留原 2 秒视频时长
      const replacedMp4 = await muxVideoWithAudio(
        silentMp4,
        mp3A,
        ".mp3",
        "replace",
      );
      const replacedInfo = await inspectVideo(replacedMp4);
      expect(replacedInfo.audio).toBe(true);
      expect(replacedInfo.duration).toBeGreaterThan(1.8);
      expect(replacedInfo.duration).toBeLessThan(2.3);

      // 4) 有声视频 + 1 秒 MP3 配音（mix 模式）：保留原声并叠加配音，保持原 2 秒视频时长
      const mixedMp4 = await muxVideoWithAudio(
        voicedMp4,
        mp3B,
        ".mp3",
        "mix",
      );
      const mixedInfo = await inspectVideo(mixedMp4);
      expect(mixedInfo.audio).toBe(true);
      expect(mixedInfo.duration).toBeGreaterThan(1.8);
      expect(mixedInfo.duration).toBeLessThan(2.3);
    },
    30000,
  );
});
