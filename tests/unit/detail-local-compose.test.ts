import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const scriptPath = path.resolve(
  "apps/desktop/scripts/detail_compose_local.py",
);

describe("本机离线详情页精修排版与切片脚本 detail_compose_local.py", () => {
  let tempRoot = "";
  let inputDir = "";
  let previewDir = "";
  let manifestPath = "";
  let sourceFrontPath = "";
  let sourceFrontBytes: Buffer;
  let sourceFrontMtime = 0;

  beforeAll(async () => {
    tempRoot = await mkdtemp(path.join(tmpdir(), "xuti-local-detail-"));
    inputDir = path.join(tempRoot, "photos");
    previewDir = path.join(tempRoot, "previews");
    manifestPath = path.join(tempRoot, "manifest.json");
    await sharp({
      create: { width: 1200, height: 1800, channels: 3, background: "#b8afa3" },
    })
      .jpeg({ quality: 92 })
      .toFile(path.join(tempRoot, "init.jpg"));
    await (await import("node:fs/promises")).mkdir(inputDir, { recursive: true });
    sourceFrontPath = path.join(inputDir, "模特_正面_01.jpg");
    sourceFrontBytes = await sharp({
      create: { width: 1200, height: 1800, channels: 3, background: "#b8afa3" },
    })
      .jpeg({ quality: 92 })
      .toBuffer();
    await writeFile(sourceFrontPath, sourceFrontBytes);
    sourceFrontMtime = (await stat(sourceFrontPath)).mtimeMs;

    await writeFile(
      path.join(inputDir, "细节_面料.png"),
      await sharp({
        create: { width: 1000, height: 1400, channels: 3, background: "#8e887f" },
      })
        .png()
        .toBuffer(),
    );
  });

  afterAll(async () => {
    if (tempRoot) await rm(tempRoot, { recursive: true, force: true });
  });

  it("零上传直接输出淘宝 750px 自动切片、主图 ≤480KB、layers.json、preview.html 与 420px 轻预览图，且原件未改动", async () => {
    const configPath = path.join(tempRoot, "config.json");
    await writeFile(
      configPath,
      JSON.stringify({
        inputDir,
        previewDir,
        manifestPath,
        platform: "taobao",
        theme: "editorial_light",
        autoRetouch: true,
        project: {
          id: "local-test-1",
          name: "牦牛绒极简针织衫",
          productionMode: "model_retouch",
          outputRatios: { detail_page: "3:4", main_image: "1:1" },
          brand: { name: "XUTI 序缇" },
          product: {
            name: "牦牛绒极简针织衫",
            category: "针织衫",
            primaryColor: "本青",
            material: "100% 牦牛绒",
            truthFields: [
              { name: "克重", value: "260g" },
              { name: "衣长", value: "66cm" },
            ],
          },
        },
        modules: [
          {
            id: "DP-01",
            name: "首屏开篇",
            type: "hero",
            enabled: true,
            localRelativePath: "模特_正面_01.jpg",
            content: {
              headline: "秋冬牦牛绒针织",
              subheadline: "本青 · 轻盈暖意",
              body: "细腻亲肤不易起球",
            },
            overlay: { enabled: true, badgeText: "新品首发", priceText: "¥499" },
          },
          {
            id: "DP-03A",
            name: "面料成分",
            type: "material",
            enabled: true,
            content: { headline: "面料档案" },
            overlay: { enabled: true, theme: "minimal_luxury" },
          },
          {
            id: "DP-04",
            name: "高清细节",
            type: "detail",
            enabled: true,
            localRelativePath: "细节_面料.png",
            content: { headline: "高密精纺纹理" },
            overlay: { enabled: true },
          },
          {
            id: "MAIN-01",
            name: "主图 1",
            type: "main",
            enabled: true,
            localRelativePath: "模特_正面_01.jpg",
            content: { headline: "主推款" },
            overlay: { enabled: true, badgeText: "热卖" },
          },
        ],
      }),
      "utf-8",
    );

    const run = spawnSync("python", ["-u", scriptPath, "--config", configPath], {
      encoding: "utf-8",
      timeout: 60_000,
    });
    expect(run.status).toBe(0);
    expect(run.stdout).toContain("PROGRESS 100");

    const manifest = JSON.parse(await readFile(manifestPath, "utf-8"));
    const outDir = manifest.localOutputDir as string;
    expect(manifest.fileCount).toBeGreaterThanOrEqual(6);
    expect(manifest.modules).toHaveLength(4);

    // 校验输出目录标记、layers.json、preview.html 与切片尺寸
    const rootFiles = await readdir(outDir);
    expect(rootFiles).toContain(".xuti_output");
    expect(rootFiles).toContain("layers.json");
    expect(rootFiles).toContain("preview.html");

    const mainBuf = await readFile(path.join(outDir, "main", "main_01.jpg"));
    expect(mainBuf.byteLength).toBeLessThanOrEqual(480 * 1024);
    const mainMeta = await sharp(mainBuf).metadata();
    expect(mainMeta.width).toBe(800);
    expect(mainMeta.height).toBe(800);

    const detailFiles = await readdir(path.join(outDir, "detail"));
    expect(detailFiles.length).toBeGreaterThanOrEqual(3);
    for (const file of detailFiles) {
      const meta = await sharp(
        await readFile(path.join(outDir, "detail", file)),
      ).metadata();
      expect(meta.width).toBeLessThanOrEqual(750);
      expect(meta.height).toBeLessThanOrEqual(1500);
    }

    // 校验轻量预览图
    const firstPreview = await sharp(
      await readFile(manifest.modules[0].previewPath),
    ).metadata();
    expect(firstPreview.width).toBe(420);

    // 校验原图字节与修改时间完全不变
    expect((await stat(sourceFrontPath)).mtimeMs).toBe(sourceFrontMtime);
    expect(await readFile(sourceFrontPath)).toEqual(sourceFrontBytes);
  }, 60_000);

  it("严格拒绝上级目录穿越路径（../escape.jpg）", async () => {
    const configPath = path.join(tempRoot, "escape-config.json");
    await writeFile(
      configPath,
      JSON.stringify({
        inputDir,
        previewDir: path.join(tempRoot, "esc-prev"),
        manifestPath: path.join(tempRoot, "esc-manifest.json"),
        platform: "taobao",
        theme: "editorial_light",
        project: { name: "越权测试" },
        modules: [
          {
            id: "DP-01",
            name: "越权屏",
            type: "hero",
            enabled: true,
            localRelativePath: "../init.jpg",
          },
        ],
      }),
      "utf-8",
    );
    const run = spawnSync("python", ["-u", scriptPath, "--config", configPath], {
      encoding: "utf-8",
      timeout: 30_000,
    });
    expect(run.status).not.toBe(0);
    expect(run.stderr).toContain("路径穿越");
  }, 30_000);
});
