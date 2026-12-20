import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import {
  inspectVideo,
  runMedia,
} from "../../apps/api/src/modules/workspace/agent-media.js";
import { renderCommerceVideo } from "../../apps/api/src/modules/workspace/commerce-video-render.js";
import {
  buildJianyingDraftFiles,
  makeStyledSubtitles,
  splitCaptionChunks,
} from "../../apps/api/src/modules/workspace/workflow-post-edit.js";

describe("短视频 1080P 商业渲染与剪映草稿导出", () => {
  it("splitCaptionChunks 按标点与 14 字上限切分且时间轴单调连续", () => {
    const text =
      "姐妹们看这件法式真丝衬衫，上身超级显瘦垂坠感拉满，今天下单还享首发礼遇！";
    const chunks = splitCaptionChunks(text, 2, 10, 14);
    expect(chunks.length).toBeGreaterThanOrEqual(3);
    expect(chunks[0].start).toBe(2);
    expect(chunks.at(-1)!.end).toBe(10);
    for (let i = 0; i < chunks.length; i++) {
      expect(Array.from(chunks[i].text).length).toBeLessThanOrEqual(14);
      expect(chunks[i].end).toBeGreaterThan(chunks[i].start);
      if (i > 0) expect(chunks[i].start).toBeGreaterThanOrEqual(chunks[i - 1].end - 0.002);
    }

    const ass1080 = makeStyledSubtitles(
      [{ start: 0, end: 8, caption: text, subtitleStyle: "hormozi_pop" }],
      8,
      1080,
      1920,
    );
    expect(ass1080).toContain("PlayResX: 1080");
    expect(ass1080).toContain("PlayResY: 1920");
    expect(ass1080.match(/^Dialogue:/gm)?.length).toBeGreaterThanOrEqual(3);
  });

  it("buildJianyingDraftFiles 生成合法微秒时间轴草稿 JSON", () => {
    const draft = buildJianyingDraftFiles({
      id: "12345678-1234-1234-1234-123456789012",
      title: "春装爆款口播",
      aspectRatio: "9:16",
      shots: [
        {
          id: "shot-1",
          order: 1,
          type: "talking_head",
          title: "开场钩子",
          caption: "这件桑蚕丝衬衫真的太显白了，通勤约会都能穿！",
          durationSec: 5,
          camera: "近景",
          action: "微笑展示领口",
          props: "",
          scene: "浅灰棚拍",
          characterNames: [],
          storyboardPrompt: "",
          status: "ready",
          postEdit: {
            transition: "none",
            transitionDurationSec: 0.4,
            filter: "warm_fashion",
            effect: "none",
            motion: "zoom_in",
            subtitleStyle: "hormozi_pop",
            titleOverlay: "显瘦真丝",
          },
        },
      ],
    });
    const content = JSON.parse(draft.draftContentJson);
    const meta = JSON.parse(draft.draftMetaInfoJson);
    expect(content.canvas_config).toEqual({ width: 1080, height: 1920, ratio: "9:16" });
    expect(content.tracks.some((t: any) => t.id === "track-video-main")).toBe(true);
    expect(content.tracks.some((t: any) => t.id === "track-subtitle-main")).toBe(true);
    expect(content.tracks.some((t: any) => t.id === "track-title-badge")).toBe(true);
    expect(meta.draft_resolution).toBe("1080x1920");
    expect(draft.durationUs).toBe(5_000_000);
  });

  it("renderCommerceVideo 传 quality=1080p 与 loudnorm 时输出 1080x1920 带音轨 MP4", async () => {
    const dir = await mkdtemp(join(tmpdir(), "xuti-commerce-1080p-"));
    try {
      const sourcePath = join(dir, "source.mp4");
      await runMedia([
        "-y",
        "-f",
        "lavfi",
        "-i",
        "color=c=navy:s=360x640:d=2",
        "-f",
        "lavfi",
        "-i",
        "sine=frequency=440:duration=2",
        "-c:v",
        "libx264",
        "-c:a",
        "aac",
        "-pix_fmt",
        "yuv420p",
        "-threads",
        "2",
        sourcePath,
      ]);
      const presenter = await readFile(sourcePath);
      const product = await sharp({
        create: { width: 480, height: 640, channels: 3, background: "#d97706" },
      })
        .png()
        .toBuffer();
      const result = await renderCommerceVideo({
        presenter,
        productImages: [product],
        quality: "1080p",
        loudnorm: true,
        scenes: [
          { start: 0, end: 1, caption: "1080P 高清商业口播成片" },
          { start: 1, end: 2, caption: "细节清晰耐看", productImageIndex: 0 },
        ],
      });
      expect(result.width).toBe(1080);
      expect(result.height).toBe(1920);
      expect(await inspectVideo(result.content)).toMatchObject({
        width: 1080,
        height: 1920,
        audio: true,
      });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 60000);
});
