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
});
