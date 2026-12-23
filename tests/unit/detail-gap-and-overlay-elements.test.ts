import { describe, expect, it } from "vitest";
import JSZip from "jszip";
import sharp from "sharp";
import {
  buildDetailPlatformExportZip,
  composeDetailModuleImage,
  type DetailProjectLike,
} from "../../apps/api/src/modules/aigc/detail-commerce.js";
import { saveDetailProject } from "../../packages/aigc-engine/vendor/cloud/detail-workspace.mjs";
import {
  buildDefaultOverlayElements,
  isDetectedElementDirty,
  resolveModuleOverlayElements,
} from "../../packages/aigc-engine/vendor/shared/detail-overlay-layout.mjs";

async function makeSolidPng(width: number, height: number, color: string) {
  return sharp({
    create: { width, height, channels: 3, background: color },
  })
    .png()
    .toBuffer();
}

describe("详情页屏间自定义间距与可视化元素编辑", () => {
  it("saveDetailProject 对 screenGapPx/screenGapColor 与 overlay.elements 执行严格白名单校验", async () => {
    const storeData: any = {
      assets: {
        "logo-own": { ownerId: "u1", mime: "image/png" },
        "logo-other": { ownerId: "u2", mime: "image/png" },
      },
      detailProjects: {},
    };
    const store = {
      data: storeData,
      mutate: async (fn: (d: any) => any) => fn(storeData),
    };
    const user = { id: "u1", role: "operator" };

    const saved = await saveDetailProject(store, user, {
      name: "间距与元素测试",
      mode: "autonomous",
      outputTypes: ["detail_page"],
      assets: { brand: ["logo-own"], person: [], product: [], scene: [], templates: [] },
      editorialConfig: {
        screenGapPx: 999,
        screenGapColor: "#f4f1ec",
      },
      modules: [
        {
          id: "DP-01",
          name: "首屏",
          type: "hero",
          enabled: true,
          overlay: {
            enabled: true,
            theme: "morandi_orient",
            elements: [
              { id: "t1", kind: "text", role: "headline", text: "高定连衣裙", x: 10, y: 20, width: 60, fontSize: 48 },
              { id: "l-ok", kind: "logo", role: "logo", assetId: "logo-own", x: 5, y: 4, width: 18 },
              { id: "l-bad", kind: "logo", role: "logo", assetId: "logo-other", x: 5, y: 4, width: 18 },
            ],
          },
        },
      ],
    });

    expect(saved.editorialConfig.screenGapPx).toBe(120);
    expect(saved.editorialConfig.screenGapColor).toBe("#F4F1EC");
    expect(saved.modules[0].overlay.elements.map((e: any) => e.id)).toEqual(["t1", "l-ok"]);
  });

  it("buildDefaultOverlayElements 与 resolveModuleOverlayElements 按角色生成百分比坐标", () => {
    const project = {
      brand: { name: "XUTI 序缇" },
      product: { name: "香云纱连衣裙" },
      assets: { brand: [] },
    };
    const mod = {
      id: "DP-01",
      name: "首屏",
      type: "hero",
      content: { headline: "香云纱", subheadline: "桑蚕丝" },
      overlay: { badgeText: "非遗", priceText: "¥1,280" },
    };
    const defaults = buildDefaultOverlayElements(mod, project, "morandi_orient");
    expect(defaults.map((e) => e.role)).toEqual(
      expect.arrayContaining(["brand", "eyebrow", "badge", "headline", "subheadline", "price"]),
    );
    const custom = [{ id: "only", kind: "text" as const, text: "自定义", x: 30, y: 40 }];
    expect(
      resolveModuleOverlayElements({ ...mod, overlay: { elements: custom } }, project),
    ).toEqual(custom);
  });

  it("composeDetailModuleImage 支持自定义 elements 与图A LOGO 1:1 合成", async () => {
    const base = await makeSolidPng(1200, 1600, "#E5E0D8");
    const logo = await makeSolidPng(200, 80, "#8C5A3C");
    const project: DetailProjectLike = {
      id: "p-el",
      ownerId: "u1",
      name: "元素合成测试",
      outputRatios: { detail_page: "3:4" },
      modules: [],
    };
    const rendered = await composeDetailModuleImage({
      project,
      baseImage: base,
      module: {
        id: "DP-01",
        name: "首屏",
        type: "hero",
        overlay: {
          enabled: true,
          theme: "morandi_orient",
          elements: [
            { id: "logo", kind: "logo", role: "logo", assetId: "logo-1", x: 6, y: 4, width: 18, visible: true },
            { id: "badge", kind: "badge", role: "badge", text: "非遗香云纱", x: 6, y: 70, width: 28, fontSize: 22, visible: true },
            { id: "title", kind: "text", role: "headline", text: "新中式真丝", x: 6, y: 78, width: 80, fontSize: 52, color: "#24211E", visible: true },
          ],
        },
      },
      readAssetBuffer: async (id) => (id === "logo-1" ? logo : undefined),
    });
    expect(rendered.width).toBe(1200);
    expect(rendered.height).toBe(1600);
    expect(rendered.buffer.byteLength).toBeGreaterThan(1000);
  });

  it("buildDetailPlatformExportZip 仅在非末屏详情图底部扩展自定义间距并写入 layers.json", async () => {
    const sliceA = await makeSolidPng(750, 1000, "#112233");
    const sliceB = await makeSolidPng(750, 1000, "#445566");
    const project: DetailProjectLike = {
      id: "p-gap",
      ownerId: "u1",
      name: "间距导出测试",
      editorialConfig: { screenGapPx: 30, screenGapColor: "#FFFFFF" },
      modules: [
        { id: "DP-01", name: "首屏", type: "hero", enabled: true },
        { id: "DP-07", name: "末屏", type: "ending", enabled: true },
      ],
    };

    const zipRes = await buildDetailPlatformExportZip({
      project,
      platform: "taobao",
      assets: [
        { module: project.modules[0], buffer: sliceA },
        { module: project.modules[1], buffer: sliceB },
      ],
    });
    const zip = await JSZip.loadAsync(zipRes.buffer);
    const img1 = await zip.file("detail/detail_01.jpg")!.async("nodebuffer");
    const img2 = await zip.file("detail/detail_02.jpg")!.async("nodebuffer");
    const meta1 = await sharp(img1).metadata();
    const meta2 = await sharp(img2).metadata();
    expect(meta1.height).toBe(1030);
    expect(meta2.height).toBe(1000);

    const layers = JSON.parse(await zip.file("layers.json")!.async("string"));
    expect(layers.screenGapPx).toBe(30);
    expect(layers.screenGapColor).toBe("#FFFFFF");
  });

  it("saveDetailProject 清洗并保留原图识别元素（source/origBox/eraseBg/modified/deleted/elementsSourceAssetId）", async () => {
    const storeData: any = { assets: {}, detailProjects: {} };
    const store = {
      data: storeData,
      mutate: async (fn: (d: any) => any) => fn(storeData),
    };
    const user = { id: "u1", role: "operator" };
    const saved = await saveDetailProject(store, user, {
      name: "原图识别元素测试",
      mode: "autonomous",
      outputTypes: ["detail_page"],
      assets: { brand: [], person: [], product: [], scene: [], templates: [] },
      modules: [
        {
          id: "DP-03A",
          name: "面料成分",
          type: "material",
          enabled: true,
          overlay: {
            enabled: true,
            theme: "morandi_orient",
            elementsSourceAssetId: "asset-raw-1",
            elements: [
              {
                id: "det-1",
                kind: "text",
                role: "custom",
                source: "detected",
                label: "主标题",
                text: "新面料说明",
                origText: "旧面料说明",
                x: 12,
                y: 22,
                width: 48,
                height: 6,
                origBox: { x: 10, y: 20, width: 46, height: 6 },
                eraseBg: "#F4F1EC",
                modified: true,
                deleted: false,
                fontSize: 32,
                color: "#24211E",
              },
              {
                id: "det-2",
                kind: "text",
                role: "custom",
                source: "detected",
                text: "已删除文字",
                x: 10,
                y: 50,
                width: 30,
                height: 5,
                origBox: { x: 10, y: 50, width: 30, height: 5 },
                eraseBg: "#FFFFFF",
                deleted: true,
                visible: false,
              },
            ],
          },
        },
      ],
    });

    const ov = saved.modules[0].overlay;
    expect(ov.elementsSourceAssetId).toBe("asset-raw-1");
    expect(ov.elements[0]).toMatchObject({
      id: "det-1",
      source: "detected",
      label: "主标题",
      origText: "旧面料说明",
      origBox: { x: 10, y: 20, width: 46, height: 6 },
      eraseBg: "#F4F1EC",
      modified: true,
    });
    expect(ov.elements[1]).toMatchObject({
      id: "det-2",
      deleted: true,
      visible: false,
      eraseBg: "#FFFFFF",
    });
    expect(isDetectedElementDirty({ id: "a", kind: "text", source: "detected", x: 0, y: 0 })).toBe(false);
    expect(isDetectedElementDirty(ov.elements[0])).toBe(true);
    expect(isDetectedElementDirty(ov.elements[1])).toBe(true);
  });

  it("composeDetailModuleImage 对未改动 detected 保留原图像素，对改动/删除执行原位擦除", async () => {
    const base = await makeSolidPng(1200, 1600, "#E5E0D8");
    const project: DetailProjectLike = {
      id: "p-det",
      ownerId: "u1",
      name: "原位擦除合成测试",
      renderMode: "direct",
      outputRatios: { detail_page: "3:4" },
      modules: [],
    };
    const untouched = await composeDetailModuleImage({
      project,
      baseImage: base,
      module: {
        id: "DP-01",
        name: "首屏",
        type: "hero",
        overlay: {
          enabled: true,
          theme: "morandi_orient",
          elements: [
            {
              id: "det-keep",
              kind: "text",
              source: "detected",
              text: "未改动原字",
              origText: "未改动原字",
              x: 10,
              y: 10,
              width: 40,
              height: 6,
              origBox: { x: 10, y: 10, width: 40, height: 6 },
              eraseBg: "#000000",
              modified: false,
              deleted: false,
            },
          ],
        },
      },
    });
    // 未改动元素不得触发 eraseBg(#000000) 补丁，中心区域应保持原底色 #E5E0D8
    const keepPixel = await sharp(untouched.buffer)
      .extract({ left: 200, top: 180, width: 1, height: 1 })
      .raw()
      .toBuffer();
    expect(keepPixel[0]).toBe(0xe5);
    expect(keepPixel[1]).toBe(0xe0);
    expect(keepPixel[2]).toBe(0xd8);

    const erased = await composeDetailModuleImage({
      project,
      baseImage: base,
      module: {
        id: "DP-01",
        name: "首屏",
        type: "hero",
        overlay: {
          enabled: true,
          theme: "morandi_orient",
          elements: [
            {
              id: "det-del",
              kind: "text",
              source: "detected",
              text: "要擦除的原字",
              x: 10,
              y: 10,
              width: 40,
              height: 6,
              origBox: { x: 10, y: 10, width: 40, height: 6 },
              eraseBg: "#112233",
              deleted: true,
              visible: false,
            },
          ],
        },
      },
    });
    const erasePixel = await sharp(erased.buffer)
      .extract({ left: 240, top: 200, width: 1, height: 1 })
      .raw()
      .toBuffer();
    expect(Math.abs(erasePixel[0] - 0x11)).toBeLessThan(8);
    expect(Math.abs(erasePixel[1] - 0x22)).toBeLessThan(8);
    expect(Math.abs(erasePixel[2] - 0x33)).toBeLessThan(8);
  });
});
