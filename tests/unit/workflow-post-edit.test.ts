import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import sharp from "sharp";
import {
  characterAnglePromptHint,
  pickCharacterViewAssetIds,
} from "../../apps/api/src/modules/aigc/digital-human-characters.js";
import { runMedia } from "../../apps/api/src/modules/workspace/agent-media.js";
import { renderWorkflowVideo } from "../../apps/api/src/modules/workspace/commerce-video-render.js";
import {
  buildAfterEffectsScript,
  buildColorFilterExpr,
  buildEffectFilterExpr,
  buildHeuristicPostEditPlan,
  buildMotionFilterExpr,
  makeStyledSubtitles,
} from "../../apps/api/src/modules/workspace/workflow-post-edit.js";
import {
  splitShotCaptionIntoCues,
  type WorkflowShot,
} from "../../packages/contracts/src/commerce-talk-workflow.js";

const sampleShots: WorkflowShot[] = [
  {
    id: "S01",
    order: 1,
    title: "开场显瘦钩子",
    type: "talking_head",
    caption: "这条通勤神裤穿上去直接显瘦十斤",
    camera: "近景竖屏",
    action: "主播正面展示腰线",
    props: "",
    scene: "",
    characterNames: ["主播"],
    characterAngle: "front_medium",
    durationSec: 3,
    storyboardPrompt: "",
    status: "pending",
  },
  {
    id: "S02",
    order: 2,
    title: "面料细节特写",
    type: "product_insert",
    caption: "垂感西装面料，久坐不起皱",
    camera: "特写推镜",
    action: "展示面料垂坠感",
    props: "",
    scene: "",
    characterNames: [],
    characterAngle: "side_profile",
    durationSec: 3,
    storyboardPrompt: "",
    status: "pending",
  },
];

describe("AI 代码自动化智能剪辑与 AE 后期引擎", () => {
  it("能够为全部分镜自动编排转场、滤镜、特效、运镜动画与动态字幕，并生成标准 AE .jsx 脚本", () => {
    const plan = buildHeuristicPostEditPlan(sampleShots, {
      preset: "douyin_viral",
      instruction: "前3秒强白闪，暖调穿搭滤镜，左滑转场",
    });
    expect(plan.shotEdits.S01.transition).toBe("none");
    expect(plan.shotEdits.S01.effect).toBe("flash_in");
    expect(plan.shotEdits.S01.motion).toBe("pop_in");
    expect(plan.shotEdits.S01.subtitleStyle).toBe("hormozi_pop");
    expect(plan.shotEdits.S01.titleOverlay).toBe("开场显瘦钩子");
    expect(plan.shotEdits.S02.transition).not.toBe("none");
    expect(plan.shotEdits.S02.filter).toBe("warm_fashion");

    expect(buildColorFilterExpr("warm_fashion")).toContain("colorbalance");
    expect(buildEffectFilterExpr("flash_in")).toContain("fade=t=in");
    expect(buildMotionFilterExpr("zoom_in", "image", 720, 1280, 3)).toContain("zoompan");

    const ass = makeStyledSubtitles(
      [
        {
          start: 0,
          end: 3,
          caption: sampleShots[0].caption,
          subtitleStyle: "hormozi_pop",
          titleOverlay: "显瘦神裤",
        },
        {
          start: 2.6,
          end: 5.6,
          caption: sampleShots[1].caption,
          subtitleStyle: "karaoke_glow",
        },
      ],
      5.6,
    );
    expect(ass).toContain("Style: HormoziPop");
    expect(ass).toContain("Style: KaraokeGlow");
    expect(ass).toContain("Style: TitleBadge");
    expect(ass).toContain("\\kf");
    expect(ass).toContain("显瘦神裤");

    const jsx = buildAfterEffectsScript({
      id: "wf-test-1",
      title: "通勤神裤复刻",
      aspectRatio: "9:16",
      shots: sampleShots.map((s) => ({ ...s, postEdit: plan.shotEdits[s.id] })),
    });
    expect(jsx).toContain("app.beginUndoGroup");
    expect(jsx).toContain("comp.layers.addComp".replace("layers.addComp", "layers.addText"));
    expect(jsx).toContain("通勤神裤复刻_AE");
    expect(jsx).toContain("ADBE Scale");
  });

  it("真实调用 FFmpeg 渲染带滤镜、特效、运镜、xfade 转场与动态字幕花字的成片 MP4", async () => {
    const img1 = await sharp({
      create: { width: 360, height: 640, channels: 3, background: "#3b4d6b" },
    })
      .png()
      .toBuffer();
    const img2 = await sharp({
      create: { width: 360, height: 640, channels: 3, background: "#6b4d3b" },
    })
      .png()
      .toBuffer();

    const result = await renderWorkflowVideo([
      {
        kind: "image",
        content: img1,
        caption: "第一镜：开场白闪加推进动画",
        durationSec: 2,
        postEdit: {
          transition: "none",
          transitionDurationSec: 0.4,
          filter: "warm_fashion",
          effect: "flash_in",
          motion: "zoom_in",
          subtitleStyle: "hormozi_pop",
          titleOverlay: "显瘦神裤",
        },
      },
      {
        kind: "image",
        content: img2,
        caption: "第二镜：左滑转场加卡拉OK字幕",
        durationSec: 2,
        postEdit: {
          transition: "slideleft",
          transitionDurationSec: 0.4,
          filter: "cool_editorial",
          effect: "vignette",
          motion: "pan_left",
          subtitleStyle: "karaoke_glow",
          titleOverlay: "",
        },
      },
    ]);

    expect(result.content.length).toBeGreaterThan(8_000);
    expect(result.content.toString("ascii", 4, 8)).toBe("ftyp");
    expect(result.duration).toBeGreaterThan(3.0);
    expect(result.duration).toBeLessThan(4.3);
  }, 60_000);

  it("按分镜出镜视角智能挑选数字人面部与正/背/侧三视图组合", () => {
    const char = {
      id: "11111111-1111-4111-8111-111111111111",
      name: "主理人小雅",
      persona: "165cm 通勤御姐风",
      faceAssetId: "face-id",
      frontAssetId: "front-id",
      backAssetId: "back-id",
      sideAssetId: "side-id",
      voiceId: "bailian:voice-1",
      voiceName: "温柔主播音",
      voiceProvider: "bailian",
      voiceModel: "cosyvoice-v3.5-flash",
      authorized: true,
      employeeIds: [],
      createdAt: "2026-11-28T00:00:00.000Z",
      updatedAt: "2026-11-28T00:00:00.000Z",
    };
    expect(pickCharacterViewAssetIds(char, "back_turn")[0]).toBe("back-id");
    expect(pickCharacterViewAssetIds(char, "side_profile")[0]).toBe("side-id");
    expect(pickCharacterViewAssetIds(char, "front_closeup")[0]).toBe("face-id");
    expect(pickCharacterViewAssetIds(char, "walking_full")[0]).toBe("front-id");
    expect(characterAnglePromptHint("back_turn")).toContain("背面");
    expect(characterAnglePromptHint("side_profile")).toContain("侧面");
  });

  it("splitShotCaptionIntoCues 按标点与字数均匀分句，时间轴单调连续且无孤字", () => {
    const cues = splitShotCaptionIntoCues(
      "诗意，不该只是博物馆里的标本。在江南的烟雨与丝线之间，我们寻回被时光遗忘的东方风雅！",
      9,
      12,
    );
    expect(cues.length).toBeGreaterThanOrEqual(4);
    expect(cues[0].startSec).toBe(0);
    expect(cues.at(-1)!.endSec).toBe(9);
    for (let i = 0; i < cues.length; i++) {
      expect(Array.from(cues[i].text).length).toBeGreaterThanOrEqual(2);
      expect(Array.from(cues[i].text).length).toBeLessThanOrEqual(12);
      expect(cues[i].endSec).toBeGreaterThan(cues[i].startSec);
      if (i > 0) expect(cues[i].startSec).toBeCloseTo(cues[i - 1].endSec, 2);
    }
  });

  it("makeStyledSubtitles 支持自定义拖拽坐标 \\an5\\pos 与自定义分句时间片", () => {
    const ass = makeStyledSubtitles(
      [
        {
          start: 1,
          end: 6,
          caption: "将被覆盖",
          subtitleStyle: "hormozi_pop",
          subtitlePosX: 0.35,
          subtitlePosY: 0.25,
          subtitleCues: [
            { id: "c1", text: "第一短句", startSec: 0, endSec: 2 },
            { id: "c2", text: "第二短句", startSec: 2, endSec: 4.5 },
          ],
        },
      ],
      6,
      1000,
      2000,
    );
    expect(ass).toContain("\\an5\\pos(350,500)");
    expect(ass).toContain("第一短句");
    expect(ass).toContain("第二短句");
    expect(ass).not.toContain("将被覆盖");
  });

  it("renderWorkflowVideo 支持原声静音与独立配音轨替换合成", async () => {
    const dir = await mkdtemp(join(tmpdir(), "xuti-render-audio-"));
    try {
      const videoPath = join(dir, "clip.mp4");
      const audioPath = join(dir, "vo.mp3");
      await runMedia([
        "-y",
        "-f",
        "lavfi",
        "-i",
        "color=c=slategray:s=360x640:d=2",
        "-f",
        "lavfi",
        "-i",
        "sine=frequency=330:duration=2",
        "-c:v",
        "libx264",
        "-c:a",
        "aac",
        "-pix_fmt",
        "yuv420p",
        videoPath,
      ]);
      await runMedia([
        "-y",
        "-f",
        "lavfi",
        "-i",
        "sine=frequency=660:duration=2",
        "-c:a",
        "libmp3lame",
        "-b:a",
        "96k",
        audioPath,
      ]);
      const [videoBuf, audioBuf] = await Promise.all([
        readFile(videoPath),
        readFile(audioPath),
      ]);
      const imgBuf = await sharp({
        create: { width: 360, height: 640, channels: 3, background: "#2e3b4e" },
      })
        .png()
        .toBuffer();

      const result = await renderWorkflowVideo(
        [
          {
            kind: "video",
            content: videoBuf,
            caption: "原声静音并替换为配音轨",
            durationSec: 2,
            audioContent: audioBuf,
            audioMuted: true,
          },
          {
            kind: "image",
            content: imgBuf,
            caption: "静态图片分镜带独立配音",
            durationSec: 2,
            audioContent: audioBuf,
          },
          {
            kind: "video",
            content: videoBuf,
            caption: "纯静音画面分镜",
            durationSec: 2,
            audioMuted: true,
          },
        ],
        undefined,
        { aspectRatio: "9:16", quality: "720p" },
      );
      expect(result.content.byteLength).toBeGreaterThan(8_000);
      expect(result.content.toString("ascii", 4, 8)).toBe("ftyp");
      expect(result.duration).toBeGreaterThan(5.2);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 60_000);
});
