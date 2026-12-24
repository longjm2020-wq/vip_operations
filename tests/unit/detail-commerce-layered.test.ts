import JSZip from "jszip";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import {
  buildDetailPlatformExportZip,
  composeDetailModuleImage,
  escapeXml,
  renderModuleLayerPackage,
  renderVectorDataCardBuffer,
  wrapCjkText,
  type DetailProjectLike,
} from "../../apps/api/src/modules/aigc/detail-commerce.js";
import { compileDetailPrompts, queueDetailImages } from "../../packages/aigc-engine/vendor/cloud/detail-workspace.mjs";

const sampleProject: DetailProjectLike = {
  id: "proj-test-1",
  ownerId: "1",
  name: "2027春装真丝衬衫",
  renderMode: "layered",
  platformPreset: "taobao",
  outputRatios: { detail_page: "3:4", main_image: "1:1" },
  brand: { name: "XUTI 衣序", tone: "克制高级" },
  product: {
    name: "法式桑蚕丝衬衫",
    category: "衬衫",
    primaryColor: "象牙白",
    material: "100% 桑蚕丝",
    sellingPoints: ["垂坠顺滑", "显瘦廓形"],
    truthFields: [
      { name: "款号", value: "XT-2027-001" },
      { name: "衣长", value: "68cm" },
      { name: "胸围", value: "104cm" },
    ],
  },
  assets: { product: ["a1", "a2"], person: [], brand: [], scene: [] },
  modules: [
    {
      id: "DP-01",
      name: "首屏开篇",
      type: "hero",
      enabled: true,
      content: {
        headline: "法式桑蚕丝 <精选> & \"轻奢\"",
        subheadline: "象牙白 · 春夏通勤主推",
        body: "悬垂挺括，不易透肤",
      },
      overlay: {
        enabled: true,
        theme: "editorial_light",
        badgeText: "新品首发",
        priceText: "¥399",
      },
    },
    {
      id: "DP-03A",
      name: "面料成分",
      type: "material",
      enabled: true,
      content: { headline: "面料成分档案" },
      overlay: {
        enabled: true,
        theme: "minimal_luxury",
        tableRows: [
          { label: "面料成分", value: "100% 桑蚕丝" },
          { label: "克重", value: "19 姆米" },
        ],
      },
    },
  ],
};

describe("电商详情页图文分层与平台切片导出", () => {
  it("layered 模式下 Prompt 不要求模型画字，并标记纯数据表格模块", () => {
    const compiled = compileDetailPrompts({
      ...sampleProject,
      mode: "autonomous",
      outputTypes: ["detail_page"],
      imageModelId: "agentai-gt-image-2.6-sunburst",
    });
    expect(compiled.valid).toBe(true);
    const heroUnit = compiled.units.find((u: any) => u.moduleId === "DP-01");
    expect(heroUnit.positive_prompt).toContain("严禁在画面中绘制任何中文");
    expect(heroUnit.positive_prompt).not.toContain("法式桑蚕丝 <精选>");
    const matUnit = compiled.units.find((u: any) => u.moduleId === "DP-03A");
    expect(matUnit.pureDataModule).toBe(true);
  });

  it("escapeXml 与 wrapCjkText 正确转义特殊字符并按视觉宽度折行", () => {
    expect(escapeXml(`<a>&"'`)).toBe("&lt;a&gt;&amp;&quot;&apos;");
    const lines = wrapCjkText("这是一段用于测试详情页标题自动折行的较长中文文案", 10, 4);
    expect(lines.length).toBeGreaterThanOrEqual(2);
    expect(lines.join("")).toContain("测试详情页");
  });

  it("4 套视觉主题叠加与纯矢量数据卡均可输出合法高清 PNG", async () => {
    const baseImg = await sharp({
      create: { width: 900, height: 1200, channels: 3, background: "#c8beb2" },
    })
      .png()
      .toBuffer();

    for (const theme of [
      "editorial_light",
      "editorial_dark",
      "minimal_luxury",
      "promo_bold",
    ] as const) {
      const rendered = await composeDetailModuleImage({
        module: sampleProject.modules[0],
        project: sampleProject,
        baseImage: baseImg,
        themeOverride: theme,
      });
      const meta = await sharp(rendered.buffer).metadata();
      expect(meta.format).toBe("png");
      expect(meta.width).toBe(1200);
      expect(meta.height).toBe(1600);
    }

    const card = await composeDetailModuleImage({
      module: sampleProject.modules[1],
      project: sampleProject,
    });
    const cardMeta = await sharp(card.buffer).metadata();
    expect(cardMeta.format).toBe("png");
    expect(cardMeta.width).toBe(1200);
    expect(cardMeta.height).toBe(1600);
  });

  it("淘宝规范导出包自动将长图缩放至 750px 并切片，同时附带 layers.json 与 preview.html", async () => {
    const tallPng = await sharp({
      create: { width: 1200, height: 3200, channels: 3, background: "#e2ddd6" },
    })
      .png()
      .toBuffer();
    const exported = await buildDetailPlatformExportZip({
      project: sampleProject,
      platform: "taobao",
      assets: [{ module: sampleProject.modules[0], buffer: tallPng }],
    });
    const zip = await JSZip.loadAsync(exported.buffer);
    const files = Object.keys(zip.files);
    expect(files).toContain("layers.json");
    expect(files).toContain("preview.html");
    const sliceNames = files.filter((f) => f.startsWith("detail/detail_01_"));
    expect(sliceNames.length).toBeGreaterThanOrEqual(2);
    const firstSlice = await zip.file(sliceNames[0])!.async("nodebuffer");
    const meta = await sharp(firstSlice).metadata();
    expect(meta.width).toBeLessThanOrEqual(750);
  });

  it("renderVectorDataCardBuffer 与 PSD 拆层支持 1200×1600 高定三线表、底部实拍拼贴与原生可编辑 T 文字层", async () => {
    const productPhoto = await sharp({
      create: { width: 800, height: 600, channels: 3, background: "#433C46" },
    })
      .png()
      .toBuffer();
    const project: DetailProjectLike = {
      id: "proj-vec-size",
      ownerId: "u1",
      name: "葡萄紫皮毛一体规格测试",
      renderMode: "direct",
      outputRatios: { detail_page: "3:4" },
      product: {
        name: "拉贡皮毛一体外套",
        material: "面料：羊毛皮（拉贡皮毛一体）；配料：绵羊皮革（饰品辅料除外）",
      },
      personFit: {
        heightCm: 165,
        weightKg: 48,
        garmentLengthCm: 56,
        garmentBustCm: 94,
        baseSize: "M",
        targetSizeRange: "S-XL",
        autoInferSizeChart: true,
        sizeStandard: "GB/T 1335.2-2008",
      },
      assets: { product: ["prod-1"], person: [], brand: [], scene: [] },
      modules: [
        {
          id: "DP-03B",
          name: "尺码与面料规格",
          type: "size",
          enabled: true,
          content: { headline: "规格与成分表" },
          overlay: { enabled: true, theme: "morandi_orient" },
        },
      ],
    };

    const card = await renderVectorDataCardBuffer({
      module: project.modules[0],
      project,
      readAssetBuffer: async (id) => (id === "prod-1" ? productPhoto : undefined),
    });
    expect(card.width).toBe(1200);
    expect(card.height).toBe(1600);
    const meta = await sharp(card.buffer).metadata();
    expect(meta.format).toBe("png");
    expect(meta.width).toBe(1200);

    const pkg = await renderModuleLayerPackage({
      module: project.modules[0],
      project,
      readAssetBuffer: async (id) => (id === "prod-1" ? productPhoto : undefined),
    });
    expect(pkg.psdSubLayers.filter((l) => Boolean(l.textLayer)).length).toBeGreaterThan(10);
    expect(pkg.psdBuffer.includes(Buffer.from("8BIMTySh", "ascii"))).toBe(true);
    expect(pkg.psdBuffer.includes(Buffer.from("/ShapeType 0", "ascii"))).toBe(true);
    expect(pkg.psdBuffer.includes(Buffer.from("/Script 2", "ascii"))).toBe(true);
  });

  it("queueDetailImages 在 direct 模式下对 size 模块走 0 Token 矢量直出并直接标记 done", async () => {
    const assets: Record<string, any> = {
      "prod-1": { ownerId: "u1", mime: "image/png" },
    };
    const storeData: any = {
      appState: { works: [] },
      assets,
      jobs: {},
      detailJobs: {},
      detailProjects: {
        "p-vec": {
          id: "p-vec",
          ownerId: "u1",
          name: "矢量直出测试",
          mode: "autonomous",
          renderMode: "direct",
          outputTypes: ["detail_page"],
          outputRatios: { detail_page: "3:4" },
          assets: { product: ["prod-1"], person: [], brand: [], scene: [] },
          product: { name: "外套", material: "羊毛皮（拉贡皮毛一体）" },
          personFit: {
            heightCm: 165,
            weightKg: 48,
            garmentLengthCm: 56,
            garmentBustCm: 94,
            baseSize: "M",
            targetSizeRange: "S-XL",
            autoInferSizeChart: true,
          },
          modules: [
            {
              id: "DP-03B",
              name: "尺码与面料规格",
              type: "size",
              enabled: true,
              content: { headline: "规格与成分表" },
              overlay: {
                enabled: true,
                theme: "morandi_orient",
                elements: [{ id: "old-ocr", kind: "text", source: "detected", text: "旧残影" }],
                elementsSourceAssetId: "old-ai-asset",
              },
            },
          ],
          jobs: [],
        },
      },
    };
    const store = {
      data: storeData,
      mutate: async (fn: (d: any) => any) => fn(storeData),
      readAsset: async () => ({
        buffer: await sharp({
          create: { width: 600, height: 600, channels: 3, background: "#433C46" },
        })
          .png()
          .toBuffer(),
      }),
      putAsset: async ({ name }: { name: string }) => {
        const path = `vec/${name}`;
        assets[path] = { ownerId: "u1", mime: "image/png" };
        return { path };
      },
    };

    const jobs = await queueDetailImages(
      store,
      {},
      { id: "u1", role: "operator" },
      "p-vec",
      "DP-03B",
      undefined,
      {},
      { renderVectorDataCard: renderVectorDataCardBuffer },
    );

    expect(jobs).toHaveLength(1);
    expect(jobs[0].status).toBe("done");
    expect(jobs[0].cost).toBe(0);
    expect(jobs[0].imageModelId).toBe("vector-data-card-0token");
    const updatedMod = storeData.detailProjects["p-vec"].modules[0];
    expect(updatedMod.selectedAssetId).toBe(jobs[0].outputAssetId);
    expect(updatedMod.composedAssetId).toBe(jobs[0].outputAssetId);
    expect(updatedMod.overlay.elements).toBeUndefined();
    expect(updatedMod.overlay.elementsSourceAssetId).toBeUndefined();
  });
});
