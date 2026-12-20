import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import {
  evaluateImageQa,
  evaluateVideoQa,
} from "../../apps/api/src/modules/aigc/media-qa.js";
import {
  inspectVideo,
  runMedia,
} from "../../apps/api/src/modules/workspace/agent-media.js";
import { renderCommerceVideo } from "../../apps/api/src/modules/workspace/commerce-video-render.js";

describe("自动 QA 质检门禁与数字人 A/B-roll 商业混剪模板", () => {
  it("evaluateImageQa 准确区分合格高清图、低清/偏色异常图与广告法极限词", async () => {
    // 构造一张高对比度纹理清晰的合格参考图（1000x1333）
    const svgPattern = `<svg xmlns="http://www.w3.org/2000/svg" width="1000" height="1333">
      <rect width="1000" height="1333" fill="#c79b72"/>
      ${Array.from({ length: 18 }, (_, i) => `<rect x="${40 + i * 50}" y="80" width="24" height="1160" fill="${i % 2 === 0 ? "#8a5c3a" : "#e8d6c3"}"/>`).join("")}
      <text x="500" y="680" text-anchor="middle" font-size="88" fill="#18181b">XUTI</text>
    </svg>`;
    const goodImg = await sharp(Buffer.from(svgPattern)).png().toBuffer();
    const goodReport = await evaluateImageQa(goodImg, {
      referenceBuffer: goodImg,
      minWidth: 720,
      expectedRatio: "3:4",
      textToCheck: "法式桑蚕丝衬衫，垂坠顺滑",
    });
    expect(goodReport.grade).toBe("pass");
    expect(goodReport.score).toBeGreaterThanOrEqual(85);

    const tinyImg = await sharp({
      create: { width: 320, height: 320, channels: 3, background: "#2563eb" },
    })
      .png()
      .toBuffer();
    const badReport = await evaluateImageQa(tinyImg, {
      referenceBuffer: goodImg,
      minWidth: 720,
      textToCheck: "全网第一 国家级工艺",
    });
    expect(badReport.grade).toBe("fail");
    expect(badReport.checks.find((c) => c.key === "resolution")?.status).toBe("fail");
    expect(badReport.checks.find((c) => c.key === "color_fidelity")?.status).not.toBe("pass");
    expect(badReport.checks.find((c) => c.key === "compliance_text")?.status).toBe("warn");
  });

  it("evaluateVideoQa 对有声视频判 pass，对无音轨视频给出告警", async () => {
    const dir = await mkdtemp(join(tmpdir(), "xuti-video-qa-test-"));
    try {
      const voicedPath = join(dir, "voiced.mp4");
      const silentPath = join(dir, "silent.mp4");
      await runMedia([
        "-y", "-f", "lavfi", "-i", "color=c=slategray:s=360x640:d=2",
        "-f", "lavfi", "-i", "sine=frequency=440:duration=2",
        "-c:v", "libx264", "-c:a", "aac", "-pix_fmt", "yuv420p", "-threads", "2",
        voicedPath,
      ]);
      await runMedia([
        "-y", "-f", "lavfi", "-i", "color=c=slategray:s=360x640:d=2",
        "-an", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-threads", "2",
        silentPath,
      ]);
      const voicedQa = await evaluateVideoQa(await readFile(voicedPath));
      const silentQa = await evaluateVideoQa(await readFile(silentPath));
      expect(voicedQa.checks.find((c) => c.key === "audio")?.status).toBe("pass");
      expect(silentQa.checks.find((c) => c.key === "audio")?.status).toBe("warn");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 45000);

  it("renderCommerceVideo 支持 dynamic_broll 与 editorial_split 1080P 输出", async () => {
    const dir = await mkdtemp(join(tmpdir(), "xuti-templates-test-"));
    try {
      const src = join(dir, "presenter.mp4");
      await runMedia([
        "-y", "-f", "lavfi", "-i", "color=c=teal:s=360x640:d=2",
        "-f", "lavfi", "-i", "sine=frequency=480:duration=2",
        "-c:v", "libx264", "-c:a", "aac", "-pix_fmt", "yuv420p", "-threads", "2",
        src,
      ]);
      const presenter = await readFile(src);
      const product = await sharp({
        create: { width: 480, height: 640, channels: 3, background: "#b45309" },
      })
        .png()
        .toBuffer();

      for (const template of ["dynamic_broll", "editorial_split"] as const) {
        const rendered = await renderCommerceVideo({
          presenter,
          productImages: [product],
          quality: "1080p",
          loudnorm: true,
          template,
          scenes: [
            { start: 0, end: 1, caption: "显瘦通勤主推款" },
            { start: 1, end: 2, caption: "领口细节很高级", productImageIndex: 0 },
          ],
        });
        expect(rendered.width).toBe(1080);
        expect(rendered.height).toBe(1920);
        expect(await inspectVideo(rendered.content)).toMatchObject({
          width: 1080,
          height: 1920,
          audio: true,
        });
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 60000);
});
