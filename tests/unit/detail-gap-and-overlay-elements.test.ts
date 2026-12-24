import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import JSZip from "jszip";
import sharp from "sharp";
import {
  buildDetailPlatformExportZip,
  buildScopedPsdZip,
  composeDetailModuleImage,
  renderMergedDetailPsd,
  renderModuleLayerPackage,
  sampleRegionLumaStatsFromRaw,
  type DetailProjectLike,
} from "../../apps/api/src/modules/aigc/detail-commerce.js";
import {
  decodePackBits,
  encodeLayeredPsd,
  encodePackBits,
} from "../../apps/api/src/modules/aigc/psd-writer.js";
import { saveDetailProject } from "../../packages/aigc-engine/vendor/cloud/detail-workspace.mjs";
import {
  OVERLAY_ELEMENTS_SCHEMA_VERSION,
  OVERLAY_FONT_STACKS,
  applyAutoContrastToElements,
  buildDefaultOverlayElements,
  computeSeamlessErasePatch,
  estimateDetectedFontSize,
  fitElementBoxForText,
  isDetectedElementDirty,
  isElementEquivalentToOriginal,
  isLightHexOrRgba,
  refineDetectedOrigBoxPct,
  relativeLuminance,
  resolveModuleOverlayElements,
  resolveReadableTextStyle,
  wcagContrastRatio,
} from "../../packages/aigc-engine/vendor/shared/detail-overlay-layout.mjs";
import { extractDownloadFileName } from "../../apps/web/src/aigc/detail-studio/download-utils.js";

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
      expect.arrayContaining(["brand", "badge", "headline", "divider", "subheadline", "price"]),
    );
    expect(defaults.every((e) => e.source === "layered")).toBe(true);
    const stylingDefaults = buildDefaultOverlayElements(
      { ...mod, id: "DP-02", type: "styling" },
      project,
      "morandi_orient",
    );
    expect(stylingDefaults.map((e) => e.role)).toEqual(
      expect.arrayContaining(["eyebrow", "headline", "divider", "subheadline"]),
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

  it("estimateDetectedFontSize 对单行长文案按宽度约束收敛字号，避免虚高折行", () => {
    const size = estimateDetectedFontSize({
      text: "微距见真章，细品皮毛原生质感",
      widthPct: 56,
      heightPct: 6,
      imageWidth: 1200,
      imageHeight: 1600,
    });
    expect(size).toBeGreaterThanOrEqual(38);
    expect(size).toBeLessThanOrEqual(48);

    const tallerBoxSize = estimateDetectedFontSize({
      text: "微距见真章，细品皮毛原生质感",
      widthPct: 56,
      heightPct: 12,
      imageWidth: 1200,
      imageHeight: 1600,
    });
    // 即使模型返回的框高翻倍，单行字号仍应受字符宽度约束保持稳定
    expect(tallerBoxSize).toBeLessThanOrEqual(48);
  });

  it("fitElementBoxForText 锁定右对齐/居中/左对齐锚点且不修改 origBox，并支持等效原图判别", () => {
    const origBox = { x: 40, y: 12, width: 50, height: 3.5 };
    const rightEl = {
      id: "det-r",
      kind: "text" as const,
      source: "detected" as const,
      text: "微距见真章，细品皮毛原生质感",
      origText: "微距见真章，细品皮毛原生质感",
      x: 40,
      y: 12,
      width: 50,
      height: 3.5,
      origBox: { ...origBox },
      fontSize: 44,
      align: "right" as const,
      letterSpacing: 0,
    };
    const rightFitted = fitElementBoxForText(rightEl, "微距见真章，细品皮毛原生质感与高定手工缝制");
    // 右边界严格保持 90% 不漂移，向左扩宽
    expect(Math.abs(rightFitted.x + rightFitted.width - 90)).toBeLessThan(0.05);
    expect(rightFitted.x).toBeLessThan(40);
    expect(rightFitted.width).toBeGreaterThan(50);
    expect(rightEl.origBox).toEqual(origBox);

    const centerEl = { ...rightEl, x: 25, width: 50, align: "center" as const };
    const centerFitted = fitElementBoxForText(centerEl, "微距见真章，细品皮毛原生质感与高定手工缝制");
    expect(Math.abs(centerFitted.x + centerFitted.width / 2 - 50)).toBeLessThan(0.05);
    expect(centerFitted.width).toBeGreaterThan(50);

    const leftEl = { ...rightEl, x: 8, width: 50, align: "left" as const };
    const leftFitted = fitElementBoxForText(leftEl, "微距见真章，细品皮毛原生质感与高定手工缝制");
    expect(leftFitted.x).toBe(8);
    expect(leftFitted.width).toBeGreaterThan(50);

    expect(isElementEquivalentToOriginal(rightEl)).toBe(true);
    expect(isElementEquivalentToOriginal({ ...rightEl, text: "已修改文案" })).toBe(false);
    expect(isElementEquivalentToOriginal({ ...rightEl, x: 41 })).toBe(false);
  });

  it("saveDetailProject 对 fontFamily 执行白名单清洗", async () => {
    const storeData: any = { assets: {}, detailProjects: {} };
    const store = {
      data: storeData,
      mutate: async (fn: (d: any) => any) => fn(storeData),
    };
    const user = { id: "u1", role: "operator" };
    const saved = await saveDetailProject(store, user, {
      name: "字体白名单测试",
      mode: "autonomous",
      outputTypes: ["detail_page"],
      assets: { brand: [], person: [], product: [], scene: [], templates: [] },
      modules: [
        {
          id: "DP-04",
          name: "细节",
          type: "detail",
          enabled: true,
          overlay: {
            enabled: true,
            theme: "morandi_orient",
            elements: [
              { id: "e-serif", kind: "text", text: "宋体", x: 10, y: 10, width: 40, fontFamily: "serif" },
              { id: "e-sans", kind: "text", text: "黑体", x: 10, y: 20, width: 40, fontFamily: "sans" },
              { id: "e-bad", kind: "text", text: "非法", x: 10, y: 30, width: 40, fontFamily: "comic" },
            ],
          },
        },
      ],
    });
    const els = saved.modules[0].overlay.elements;
    expect(els[0].fontFamily).toBe("serif");
    expect(els[1].fontFamily).toBe("sans");
    expect(els[2].fontFamily).toBeUndefined();
  });

  it("composeDetailModuleImage 支持 serif 字体与右对齐单行长文案合成", async () => {
    const base = await makeSolidPng(1200, 1600, "#DFDBD4");
    const project: DetailProjectLike = {
      id: "p-serif",
      ownerId: "u1",
      name: "宋体右对齐合成测试",
      renderMode: "direct",
      outputRatios: { detail_page: "3:4" },
      modules: [],
    };
    const rendered = await composeDetailModuleImage({
      project,
      baseImage: base,
      module: {
        id: "DP-04",
        name: "工艺细节",
        type: "detail",
        overlay: {
          enabled: true,
          theme: "morandi_orient",
          elements: [
            {
              id: "det-1",
              kind: "text",
              source: "detected",
              text: "微距见真章，细品皮毛原生质感与高定细节",
              origText: "微距见真章，细品皮毛原生质感",
              x: 16,
              y: 10,
              width: 74,
              height: 4,
              origBox: { x: 38, y: 10, width: 52, height: 4 },
              eraseBg: "#DFDBD4",
              modified: true,
              fontSize: 40,
              fontWeight: "400",
              fontFamily: "serif",
              color: "#24211E",
              align: "right",
              visible: true,
            },
          ],
        },
      },
    });
    expect(rendered.width).toBe(1200);
    expect(rendered.height).toBe(1600);
    expect(rendered.buffer.byteLength).toBeGreaterThan(1000);
  });

  it("detail-studio.css 中元素层 z-index 必须严格高于擦除补丁层（防取消选中后文字被遮挡）", () => {
    const css = readFileSync("apps/web/src/aigc/detail-studio.css", "utf8");
    const elRule = /\.dst-overlay-el\s*\{[^}]*\}/.exec(css)?.[0] || "";
    const patchRule = /\.dst-overlay-erase-patch\s*\{[^}]*\}/.exec(css)?.[0] || "";
    const elZ = Number(/z-index:\s*(\d+)/.exec(elRule)?.[1] ?? NaN);
    const patchZ = Number(/z-index:\s*(\d+)/.exec(patchRule)?.[1] ?? NaN);
    expect(Number.isFinite(elZ)).toBe(true);
    expect(Number.isFinite(patchZ)).toBe(true);
    expect(elZ).toBeGreaterThan(patchZ);
  });

  it("fitElementBoxForText 对超边界短标题温和微缩且硬锁 ≥ 26px，超长文案优先折行不缩字", () => {
    const shortTitleEl = {
      id: "det-edge-short",
      kind: "text" as const,
      source: "detected" as const,
      text: "拉贡皮毛一体秋冬高定款",
      origText: "拉贡皮毛一体秋冬高定款",
      x: 40,
      y: 35,
      width: 54,
      height: 4,
      fontSize: 64,
      align: "left" as const,
      letterSpacing: 0,
    };
    const fittedShort = fitElementBoxForText(shortTitleEl, shortTitleEl.text);
    expect(fittedShort.x + fittedShort.width).toBeLessThanOrEqual(98.01);
    expect(fittedShort.fontSize).toBeDefined();
    expect(fittedShort.fontSize!).toBeLessThan(64);
    expect(fittedShort.fontSize!).toBeGreaterThanOrEqual(26);

    const longEdgeEl = {
      ...shortTitleEl,
      id: "det-edge-long",
      text: "拉贡皮毛一体 × 绵羊皮革拼接 · 序缇冬日新作",
      origText: "拉贡皮毛一体 × 绵羊皮革拼接 · 序缇冬日新作",
      x: 4,
      width: 90,
    };
    const fittedLong = fitElementBoxForText(longEdgeEl, longEdgeEl.text);
    expect(fittedLong.x + fittedLong.width).toBeLessThanOrEqual(98.01);
    expect(fittedLong.fontSize).toBeUndefined();
  });

  it("已引入思源宋体 Web 字体、单行紧贴框高字号不缩水且保留 elementsVersion", async () => {
    const html = readFileSync("apps/web/index.html", "utf8");
    expect(html).toContain("Noto+Serif+SC");
    expect(OVERLAY_FONT_STACKS.serif).toContain("Noto Serif SC");
    expect(OVERLAY_FONT_STACKS.serif).toContain("Noto Serif CJK SC");

    const singleLineSize = estimateDetectedFontSize({
      text: "商品规格与真实面料信息",
      widthPct: 66,
      heightPct: 3.6,
      imageWidth: 1200,
      imageHeight: 1600,
    });
    expect(singleLineSize).toBeGreaterThanOrEqual(48);
    expect(singleLineSize).toBeLessThanOrEqual(56);

    const storeData: any = { assets: {}, detailProjects: {} };
    const store = {
      data: storeData,
      mutate: async (fn: (d: any) => any) => fn(storeData),
    };
    const saved = await saveDetailProject(store, { id: "u1", role: "operator" }, {
      name: "版本号保留测试",
      mode: "autonomous",
      outputTypes: ["detail_page"],
      assets: { brand: [], person: [], product: [], scene: [], templates: [] },
      modules: [
        {
          id: "DP-03A",
          name: "规格",
          type: "material",
          enabled: true,
          overlay: {
            enabled: true,
            theme: "morandi_orient",
            elementsSourceAssetId: "raw-1",
            elementsVersion: OVERLAY_ELEMENTS_SCHEMA_VERSION,
            elements: [],
          },
        },
      ],
    });
    expect(saved.modules[0].overlay.elementsVersion).toBe(OVERLAY_ELEMENTS_SCHEMA_VERSION);
    expect(OVERLAY_ELEMENTS_SCHEMA_VERSION).toBe(3);
  });

  it("saveDetailProject 保留 eraseBg=transparent 且 composeDetailModuleImage 跳过擦除补丁", async () => {
    const storeData: any = { assets: {}, detailProjects: {} };
    const store = {
      data: storeData,
      mutate: async (fn: (d: any) => any) => fn(storeData),
    };
    const saved = await saveDetailProject(store, { id: "u1", role: "operator" }, {
      name: "透明擦除底色测试",
      mode: "autonomous",
      outputTypes: ["detail_page"],
      assets: { brand: [], person: [], product: [], scene: [], templates: [] },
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
              {
                id: "det-tr",
                kind: "text",
                source: "detected",
                text: "透明底色文字",
                origText: "旧文字",
                x: 10,
                y: 10,
                width: 40,
                height: 6,
                origBox: { x: 10, y: 10, width: 40, height: 6 },
                eraseBg: "transparent",
                modified: true,
                deleted: false,
              },
            ],
          },
        },
      ],
    });
    expect(saved.modules[0].overlay.elements[0].eraseBg).toBe("transparent");

    const base = await makeSolidPng(1200, 1600, "#224466");
    const rendered = await composeDetailModuleImage({
      project: {
        id: "p-tr",
        ownerId: "u1",
        name: "透明底色合成测试",
        renderMode: "direct",
        outputRatios: { detail_page: "3:4" },
        modules: [],
      },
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
              id: "det-tr-del",
              kind: "text",
              source: "detected",
              text: "已修改但透明不擦除",
              origText: "原字",
              x: 10,
              y: 10,
              width: 40,
              height: 6,
              origBox: { x: 10, y: 10, width: 40, height: 6 },
              eraseBg: "transparent",
              deleted: true,
              visible: false,
            },
          ],
        },
      },
    });
    const pixel = await sharp(rendered.buffer)
      .extract({ left: 240, top: 200, width: 1, height: 1 })
      .raw()
      .toBuffer();
    expect(pixel[0]).toBe(0x22);
    expect(pixel[1]).toBe(0x44);
    expect(pixel[2]).toBe(0x66);
  });

  it("eraseBg=auto 执行四边光影双线性插值无痕修补，且多行标题字号不致尾字掉行", async () => {
    const storeData: any = { assets: {}, detailProjects: {} };
    const store = {
      data: storeData,
      mutate: async (fn: (d: any) => any) => fn(storeData),
    };
    const saved = await saveDetailProject(store, { id: "u1", role: "operator" }, {
      name: "无痕光影测试",
      mode: "autonomous",
      outputTypes: ["detail_page"],
      assets: { brand: [], person: [], product: [], scene: [], templates: [] },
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
              {
                id: "det-auto",
                kind: "text",
                source: "detected",
                text: "标题",
                x: 20,
                y: 20,
                width: 40,
                height: 8,
                origBox: { x: 20, y: 20, width: 40, height: 8 },
                eraseBg: "auto",
                modified: true,
              },
            ],
          },
        },
      ],
    });
    expect(saved.modules[0].overlay.elements[0].eraseBg).toBe("auto");

    // 构造水平光影渐变底图（左侧 #707070 → 右侧 #E0E0E0）
    const w = 600;
    const h = 800;
    const raw = Buffer.alloc(w * h * 3);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const val = Math.round(0x70 + ((0xe0 - 0x70) * x) / (w - 1));
        const idx = (y * w + x) * 3;
        raw[idx] = val;
        raw[idx + 1] = val;
        raw[idx + 2] = val;
      }
    }
    const gradBase = await sharp(raw, { raw: { width: w, height: h, channels: 3 } }).png().toBuffer();
    const rendered = await composeDetailModuleImage({
      project: {
        id: "p-coons",
        ownerId: "u1",
        name: "Coons无痕修补测试",
        renderMode: "direct",
        outputRatios: { detail_page: "3:4" },
        modules: [],
      },
      baseImage: gradBase,
      module: {
        id: "DP-01",
        name: "首屏",
        type: "hero",
        overlay: {
          enabled: true,
          theme: "morandi_orient",
          elements: [
            {
              id: "det-grad",
              kind: "text",
              source: "detected",
              text: "移除",
              x: 20,
              y: 20,
              width: 50,
              height: 10,
              origBox: { x: 20, y: 20, width: 50, height: 10 },
              eraseBg: "auto",
              deleted: true,
              visible: false,
            },
          ],
        },
      },
    });
    const outRaw = await sharp(rendered.buffer).removeAlpha().extract({ left: 0, top: 400, width: 1200, height: 1 }).raw().toBuffer();
    const lVal = outRaw[260 * 3];
    const mVal = outRaw[540 * 3];
    const rVal = outRaw[820 * 3];
    const expAt = (x: number) => 0x70 + ((0xe0 - 0x70) * x) / 1199;
    expect(lVal).toBeLessThan(mVal);
    expect(mVal).toBeLessThan(rVal);
    expect(Math.abs(lVal - expAt(260))).toBeLessThan(10);
    expect(Math.abs(mVal - expAt(540))).toBeLessThan(10);
    expect(Math.abs(rVal - expAt(820))).toBeLessThan(10);

    // 验证多行标题字号不会超出宽度导致最后一个字孤单掉行
    const boxWidthPct = 42;
    const multiSize = estimateDetectedFontSize({
      text: "暮色葡萄紫，\n织就冬日东方暖意",
      widthPct: boxWidthPct,
      heightPct: 10,
      imageWidth: 1200,
      imageHeight: 1600,
    });
    const boxPxW = (boxWidthPct / 100) * 1200;
    expect(8 * multiSize).toBeLessThanOrEqual(boxPxW);
  });

  it("PackBits RLE 编码解码往返无损（全零透明行/混合像素行/超长连续行）", () => {
    const cases = [
      new Uint8Array(64).fill(0),
      new Uint8Array(300).fill(255),
      Uint8Array.from({ length: 129 }, (_, i) => (i < 5 ? 7 : i % 251)),
      Uint8Array.from([1, 2, 2, 3, 4, 4, 4, 4, 4, 5, 6]),
    ];
    for (const row of cases) {
      const encoded = encodePackBits(row);
      const decoded = decodePackBits(encoded, row.length);
      expect(Buffer.from(decoded).equals(Buffer.from(row))).toBe(true);
    }
  });

  it("encodeLayeredPsd 输出合规 PSD v1 二进制结构与 UTF-16BE 中文图层名", () => {
    const w = 16;
    const h = 12;
    const bg = Buffer.alloc(w * h * 4, 0xff);
    const fg = Buffer.alloc(w * h * 4, 0);
    // 中心放置不透明色块
    for (let y = 3; y < 9; y++) {
      for (let x = 4; x < 12; x++) {
        const idx = (y * w + x) * 4;
        fg[idx] = 0x8c;
        fg[idx + 1] = 0x5a;
        fg[idx + 2] = 0x3c;
        fg[idx + 3] = 0xff;
      }
    }
    const psd = encodeLayeredPsd({
      width: w,
      height: h,
      compositeRgba: bg,
      layers: [
        { name: "00_纯净底图", rgba: bg, width: w, height: h, visible: true },
        { name: "01_主标题", rgba: fg, width: w, height: h, visible: true },
      ],
    });
    expect(psd.toString("ascii", 0, 4)).toBe("8BPS");
    expect(psd.readUInt16BE(4)).toBe(1);
    expect(psd.readUInt16BE(12)).toBe(4);
    expect(psd.readUInt32BE(14)).toBe(h);
    expect(psd.readUInt32BE(18)).toBe(w);
    expect(psd.readUInt16BE(22)).toBe(8);
    expect(psd.readUInt16BE(24)).toBe(3);

    // 动态跳过 Color Mode Data 与 Image Resources（含 72 DPI 资源块）再校验 Layer Info 偶对齐与图层数量为 2
    const colorModeLen = psd.readUInt32BE(26);
    const resOffset = 30 + colorModeLen;
    const resLen = psd.readUInt32BE(resOffset);
    const layerMaskOffset = resOffset + 4 + resLen;
    const layerMaskLen = psd.readUInt32BE(layerMaskOffset);
    expect(layerMaskOffset + 4 + layerMaskLen).toBeLessThan(psd.length);
    const layerInfoLen = psd.readUInt32BE(layerMaskOffset + 4);
    expect(layerInfoLen % 2).toBe(0);
    expect(psd.readInt16BE(layerMaskOffset + 8)).toBe(2);

    // 校验包含 UTF-16BE 中文图层名 "01_主标题" 与 luni 标识
    const targetUtf16 = Buffer.alloc("01_主标题".length * 2);
    for (let i = 0; i < "01_主标题".length; i++) {
      targetUtf16.writeUInt16BE("01_主标题".charCodeAt(i), i * 2);
    }
    expect(psd.includes(Buffer.from("luni", "ascii"))).toBe(true);
    expect(psd.includes(targetUtf16)).toBe(true);
  });

  it("saveDetailProject 放行 divider/layered/cleanBaseAssetId 并拦截越权底图引用", async () => {
    const storeData: any = {
      assets: {
        "clean-own": { ownerId: "u1", mime: "image/png" },
        "clean-other": { ownerId: "u2", mime: "image/png" },
      },
      detailProjects: {},
    };
    const store = {
      data: storeData,
      mutate: async (fn: (d: any) => any) => fn(storeData),
    };
    const saved = await saveDetailProject(store, { id: "u1", role: "operator" }, {
      name: "真透明分层白名单测试",
      mode: "autonomous",
      outputTypes: ["detail_page"],
      assets: { brand: [], person: [], product: [], scene: [], templates: [] },
      modules: [
        {
          id: "DP-01",
          name: "首屏",
          type: "hero",
          enabled: true,
          overlay: {
            enabled: true,
            theme: "morandi_orient",
            cleanBaseAssetId: "clean-own",
            elements: [
              { id: "d1", kind: "divider", role: "divider", source: "layered", x: 80, y: 24, width: 14, height: 0.25, color: "#8C5A3C" },
            ],
          },
        },
        {
          id: "DP-02",
          name: "次屏",
          type: "styling",
          enabled: true,
          overlay: {
            enabled: true,
            theme: "morandi_orient",
            cleanBaseAssetId: "clean-other",
            elements: [],
          },
        },
      ],
    });
    expect(saved.modules[0].overlay.cleanBaseAssetId).toBe("clean-own");
    expect(saved.modules[0].overlay.elements[0]).toMatchObject({
      kind: "divider",
      role: "divider",
      source: "layered",
      height: 0.25,
    });
    expect(saved.modules[1].overlay.cleanBaseAssetId).toBeUndefined();
  });

  it("renderModuleLayerPackage 输出纯净底图、独立透明 PNG 元素层及包含分层目录与 PSD 的 original ZIP", async () => {
    const base = await makeSolidPng(1200, 1600, "#E5E0D8");
    const project: DetailProjectLike = {
      id: "p-layered",
      ownerId: "u1",
      name: "透明分层导出测试",
      renderMode: "layered",
      outputRatios: { detail_page: "3:4" },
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
              {
                id: "hl",
                kind: "text",
                role: "headline",
                source: "layered",
                label: "主标题",
                text: "暮色葡萄紫",
                x: 42,
                y: 12,
                width: 52,
                fontSize: 48,
                fontFamily: "serif",
                color: "#24211E",
                align: "right",
                visible: true,
              },
              {
                id: "dv",
                kind: "divider",
                role: "divider",
                source: "layered",
                label: "装饰细线",
                x: 80,
                y: 25,
                width: 14,
                height: 0.25,
                color: "#8C5A3C",
                visible: true,
              },
            ],
          },
        },
      ],
    };

    const pkg = await renderModuleLayerPackage({
      module: project.modules[0],
      project,
      baseImage: base,
    });
    expect(pkg.elementLayers.length).toBe(2);
    // 独立透明层空白角落像素 alpha 必须为 0（真透明）
    const cornerAlpha = pkg.elementLayers[1].rgba[3];
    expect(cornerAlpha).toBe(0);
    // 装饰细线所在像素必须非透明
    const linePixelIdx = (Math.round(0.25 * 1600) * 1200 + Math.round(0.85 * 1200)) * 4;
    expect(pkg.elementLayers[1].rgba[linePixelIdx + 3]).toBeGreaterThan(200);
    expect(pkg.psdBuffer.toString("ascii", 0, 4)).toBe("8BPS");

    const zipRes = await buildDetailPlatformExportZip({
      project,
      platform: "original",
      assets: [{ module: project.modules[0], buffer: pkg.compositePng, rawBaseBuffer: base }],
    });
    const zip = await JSZip.loadAsync(zipRes.buffer);
    const names = Object.keys(zip.files);
    expect(names).toContain("detail/01_DP-01.png");
    expect(names).toContain("layers/01_DP-01/00_base.png");
    expect(names.some((n) => n.startsWith("layers/01_DP-01/01_"))).toBe(true);
    expect(names.some((n) => n.startsWith("layers/01_DP-01/02_"))).toBe(true);
    expect(names).toContain("psd/01_DP-01.psd");
  });

  it("detail-studio.css 包含角柄等比缩放、悬停显形与纵向图层卡片样式规则", () => {
    const css = readFileSync("apps/web/src/aigc/detail-studio.css", "utf8");
    expect(css).toContain(".dst-overlay-scale-handle");
    expect(css).toContain(".dst-layer-row");
    expect(css).toContain(".dst-overlay-stage:hover .dst-overlay-el.is-pristine");
  });

  it("extractDownloadFileName 正确解析 UTF-8 中文文件名、普通文件名与兜底名", () => {
    expect(
      extractDownloadFileName(
        `attachment; filename*=UTF-8''${encodeURIComponent("秋冬外套-产品多视角解析图.psd")}`,
        "fallback.psd",
      ),
    ).toBe("秋冬外套-产品多视角解析图.psd");
    expect(
      extractDownloadFileName('attachment; filename="hero-screen.png"', "fallback.png"),
    ).toBe("hero-screen.png");
    expect(extractDownloadFileName("attachment; filename*=UTF-8''%E0%A4%A", "fallback.psd")).toBe(
      "%E0%A4%A",
    );
    expect(extractDownloadFileName(null, "fallback.psd")).toBe("fallback.psd");
  });

  it("StudioWorkspaceStep 的 PSD 与单屏下载按钮改用 downloadFileViaBlob 而非裸 href 导航", () => {
    const tsx = readFileSync(
      "apps/web/src/aigc/detail-studio/StudioWorkspaceStep.tsx",
      "utf8",
    );
    expect(tsx).toContain("downloadFileViaBlob");
    expect(tsx).toContain("handleDownloadSinglePsd");
    expect(tsx).toContain("handleDownloadSingleImage");
    expect(tsx).not.toMatch(/href=\{\s*`\/api\/v1\/aigc\/detail-projects\//);
    expect(tsx).not.toMatch(/href=\{assetUrl\(selectedPreviewAsset,\s*true\)\}/);
  });

  it("renderModuleLayerPackage 对 parse_sheet 保留 16:9 横版画幅并输出有效 PSD", async () => {
    const base = await makeSolidPng(1600, 900, "#DCD7CF");
    const project: DetailProjectLike = {
      id: "p-parse",
      ownerId: "u1",
      name: "解析图横版导出",
      renderMode: "layered",
      outputRatios: { parse_sheet: "16:9", detail_page: "3:4" },
      modules: [
        {
          id: "PARSE-01",
          name: "产品多视角解析图",
          type: "parse_sheet",
          enabled: true,
          overlay: { enabled: true, theme: "morandi_orient", elements: [] },
        },
      ],
    };

    const pkg = await renderModuleLayerPackage({
      module: project.modules[0],
      project,
      baseImage: base,
    });
    expect(pkg.width).toBeGreaterThan(pkg.height);
    expect(Math.abs(pkg.width / pkg.height - 16 / 9)).toBeLessThan(0.05);
    expect(pkg.psdBuffer.toString("ascii", 0, 4)).toBe("8BPS");
  });

  it("WCAG 2.1 高对比度算法正确处理深底、浅底与跨明暗交界区（自动加柔雾衬底）", () => {
    expect(wcagContrastRatio(relativeLuminance(0, 0, 0), relativeLuminance(255, 255, 255))).toBeCloseTo(21, 0);
    expect(isLightHexOrRgba("#FAF8F4")).toBe(true);
    expect(isLightHexOrRgba("#181614")).toBe(false);

    // 均匀深色裙摆底 → 纯净浅字 + 透明底
    const darkStyled = resolveReadableTextStyle(
      { meanLuma: 38, p15Luma: 22, p85Luma: 55 },
      { themeKey: "morandi_orient", kind: "text", role: "headline" },
    );
    expect(isLightHexOrRgba(darkStyled.color)).toBe(true);
    expect(darkStyled.bgColor).toBeUndefined();

    // 均匀浅色墙面底 → 深炭墨黑字 + 透明底
    const lightStyled = resolveReadableTextStyle(
      { meanLuma: 225, p15Luma: 205, p85Luma: 242 },
      { themeKey: "morandi_orient", kind: "text", role: "headline" },
    );
    expect(isLightHexOrRgba(lightStyled.color)).toBe(false);
    expect(lightStyled.bgColor).toBeUndefined();

    // 跨浅墙与深色裙摆高反差交界区 → 高对比字色 + 克制柔雾衬底
    const splitDark = resolveReadableTextStyle(
      { meanLuma: 112, p15Luma: 28, p85Luma: 215 },
      { themeKey: "morandi_orient", kind: "text", role: "headline" },
    );
    expect(splitDark.color).toBe("#FFFFFF");
    expect(splitDark.bgColor).toContain("rgba(20,18,16");

    const splitLight = resolveReadableTextStyle(
      { meanLuma: 185, p15Luma: 35, p85Luma: 228 },
      { themeKey: "morandi_orient", kind: "text", role: "headline" },
    );
    expect(isLightHexOrRgba(splitLight.color)).toBe(false);
    expect(splitLight.bgColor).toContain("rgba(248,245,240");

    // 批量应用跳过 LOGO 和未改动检测热区
    const out = applyAutoContrastToElements(
      [
        { id: "h", kind: "text", role: "headline", source: "layered", text: "轻盈漫步", x: 6, y: 60, width: 80, color: "#1E1B18" },
        { id: "l", kind: "logo", role: "logo", assetId: "logo-1", x: 5, y: 4, width: 18 },
        { id: "d", kind: "text", role: "body", source: "detected", text: "原字", x: 6, y: 70, width: 50, color: "#1E1B18" },
      ],
      () => ({ meanLuma: 40, p15Luma: 25, p85Luma: 58 }),
      "morandi_orient",
    );
    expect(out.changed).toBe(1);
    expect(isLightHexOrRgba(out.elements[0].color)).toBe(true);
    expect(out.elements[2].color).toBe("#1E1B18");
  });

  it("sampleRegionLumaStatsFromRaw 准确计算左亮右暗交界区像素亮度分布", async () => {
    const raw = await sharp({
      create: { width: 100, height: 100, channels: 3, background: "#ECE8E1" },
    })
      .composite([
        {
          input: await sharp({
            create: { width: 50, height: 100, channels: 3, background: "#1E1B18" },
          })
            .png()
            .toBuffer(),
          left: 50,
          top: 0,
        },
      ])
      .removeAlpha()
      .raw()
      .toBuffer();

    const leftStats = sampleRegionLumaStatsFromRaw(raw, 100, 100, 3, { x: 2, y: 10, width: 40, height: 40 });
    const rightStats = sampleRegionLumaStatsFromRaw(raw, 100, 100, 3, { x: 55, y: 10, width: 40, height: 40 });
    const splitStats = sampleRegionLumaStatsFromRaw(raw, 100, 100, 3, { x: 20, y: 10, width: 60, height: 40 });

    expect(leftStats!.meanLuma).toBeGreaterThan(200);
    expect(rightStats!.meanLuma).toBeLessThan(60);
    expect(splitStats!.p85Luma - splitStats!.p15Luma).toBeGreaterThan(150);
  });

  it("buildDefaultOverlayElements 满足移动端高可读字阶并在长文案下按真实行数顺移无重叠", () => {
    const project = {
      brand: { name: "XUTI 序缇" },
      product: { name: "拉贡皮毛一体外套" },
      assets: { brand: [] },
    };
    const heroEls = buildDefaultOverlayElements(
      {
        id: "DP-01",
        type: "hero",
        content: {
          headline: "拉贡皮毛一体温润东方韵味大衣",
          subheadline: "绵羊皮拼接 · 低饱和葡萄紫显白",
          body: "天然厚实毛绒细腻垂坠保暖",
        },
        overlay: { badgeText: "秋冬高定", priceText: "¥2,980" },
      },
      project,
      "morandi_orient",
    );
    const byRole = (els: typeof heroEls, role: string) => els.find((e) => e.role === role);
    expect(byRole(heroEls, "headline")!.fontSize).toBeGreaterThanOrEqual(60);
    expect(byRole(heroEls, "subheadline")!.fontSize).toBeGreaterThanOrEqual(34);
    expect(byRole(heroEls, "body")!.fontSize).toBeGreaterThanOrEqual(30);
    expect(byRole(heroEls, "badge")!.fontSize).toBeGreaterThanOrEqual(28);
    expect(byRole(heroEls, "price")!.y).toBeGreaterThan(byRole(heroEls, "body")!.y);
    expect(byRole(heroEls, "body")!.y).toBeGreaterThan(byRole(heroEls, "subheadline")!.y);
    expect(byRole(heroEls, "subheadline")!.y).toBeGreaterThan(byRole(heroEls, "divider")!.y);
    expect(byRole(heroEls, "divider")!.y).toBeGreaterThan(byRole(heroEls, "headline")!.y);

    const stdEls = buildDefaultOverlayElements(
      {
        id: "DP-06A",
        type: "model",
        content: {
          headline: "柔光微侧邂逅温润东方韵味",
          subheadline: "侧身回眸视角展现肩背线条",
          body: "柔和侧光突出立体剪裁与皮毛细腻光泽",
        },
        overlay: { badgeText: "实拍精修" },
      },
      project,
      "morandi_orient",
    );
    expect(byRole(stdEls, "headline")!.fontSize).toBeGreaterThanOrEqual(60);
    expect(byRole(stdEls, "subheadline")!.fontSize).toBeGreaterThanOrEqual(34);
    expect(byRole(stdEls, "body")!.fontSize).toBeGreaterThanOrEqual(30);
    expect(byRole(stdEls, "badge")!.fontSize).toBeGreaterThanOrEqual(28);
    expect(byRole(stdEls, "body")!.y).toBeGreaterThan(byRole(stdEls, "subheadline")!.y);
    expect(byRole(stdEls, "subheadline")!.y).toBeGreaterThan(byRole(stdEls, "divider")!.y);
    expect(byRole(stdEls, "divider")!.y).toBeGreaterThan(byRole(stdEls, "headline")!.y);
    expect(byRole(stdEls, "headline")!.y).toBeGreaterThan(byRole(stdEls, "badge")!.y);
  });

  it("fitElementBoxForText 硬锁移动端最小字号 ≥ 26px，长文案优先折行不缩成米粒字", () => {
    const shortTitle = {
      id: "t-short",
      kind: "text" as const,
      role: "headline" as const,
      text: "秋冬高定外套",
      x: 50,
      y: 20,
      width: 44,
      fontSize: 30,
      align: "right" as const,
    };
    const fittedShort = fitElementBoxForText(shortTitle, "秋冬高定拉贡皮毛一体外套新品");
    expect(fittedShort.fontSize === undefined || fittedShort.fontSize >= 26).toBe(true);

    const longBody = {
      id: "t-long",
      kind: "text" as const,
      role: "body" as const,
      text: "短句",
      x: 6,
      y: 60,
      width: 60,
      fontSize: 32,
      align: "left" as const,
    };
    const fittedLong = fitElementBoxForText(
      longBody,
      "拉贡皮毛一体羊毛皮，毛绒细腻厚实，兼具自然垂坠与保暖体验",
    );
    expect(fittedLong.fontSize).toBeUndefined();
  });

  it("PSD 编码器写入 72 DPI 资源块、原生 TySh 可编辑文字层与 lsct 图层组标记", () => {
    const w = 100;
    const h = 80;
    const rgba = Buffer.alloc(w * h * 4, 255);
    const psd = encodeLayeredPsd({
      width: w,
      height: h,
      compositeRgba: rgba,
      layers: [
        { name: "00_底图", rgba, width: w, height: h },
        { name: "</Layer group>", folderType: "end", width: 0, height: 0 },
        {
          name: "01_标题",
          rgba,
          width: w,
          height: h,
          textLayer: {
            text: "暮色葡萄紫\n秋冬高定",
            boxLeft: 10,
            boxTop: 12,
            boxWidth: 70,
            boxHeight: 40,
            fontSize: 18,
            lineHeight: 24,
            letterSpacing: 1,
            fontFamily: "serif",
            fontWeight: "600",
            align: "left",
            colorRgb: [255, 250, 244],
          },
        },
        { name: "01_封面开篇", folderType: "open", width: 0, height: 0 },
      ],
    });
    expect(psd.subarray(0, 4).toString("ascii")).toBe("8BPS");
    // Image Resources 块应含 0x03ED 72 DPI
    const resLen = psd.readUInt32BE(30);
    expect(resLen).toBeGreaterThan(0);
    expect(psd.subarray(34, 38).toString("ascii")).toBe("8BIM");
    expect(psd.readUInt16BE(38)).toBe(0x03ed);
    // 图层记录中应包含原生 TySh 文字层标记与 lsct 文件夹组标记
    expect(psd.includes(Buffer.from("8BIMTySh", "ascii"))).toBe(true);
    expect(psd.includes(Buffer.from("8BIMlsct", "ascii"))).toBe(true);
    expect(psd.includes(Buffer.from("EngineData", "ascii"))).toBe(true);
    // "暮色葡萄紫\n秋冬高定" (10 字符) + EngineData 必填结尾 '\r' = 11 UTF-16 code units
    expect(psd.includes(Buffer.from("/RunLengthArray [ 11 ]", "ascii"))).toBe(true);
    // 点文字锁定版式：简体中文 /Script 2 + Point Text (/ShapeType 0 & /PointBase [ 0.0 0.0 ]) + 完整样式同步写入样式表
    expect(psd.includes(Buffer.from("/Script 2", "ascii"))).toBe(true);
    expect(psd.includes(Buffer.from("/ShapeType 0", "ascii"))).toBe(true);
    expect(psd.includes(Buffer.from("/PointBase [ 0.0 0.0 ]", "ascii"))).toBe(true);
    expect(psd.includes(Buffer.from("BoxBounds", "ascii"))).toBe(false);
    expect(psd.includes(Buffer.from("/NoBreak false", "ascii"))).toBe(true);
  });

  it("renderModuleLayerPackage 自动将角标与衬底文字拆出底框层 + 原生 T 文字层", async () => {
    const base = await makeSolidPng(1200, 1600, "#E6E1DA");
    const project: DetailProjectLike = {
      id: "p-psd-native",
      ownerId: "u1",
      name: "原生文字层测试",
      renderMode: "layered",
      outputRatios: { detail_page: "3:4" },
      modules: [],
    };
    const pkg = await renderModuleLayerPackage({
      project,
      baseImage: base,
      module: {
        id: "DP-01",
        name: "封面开篇",
        type: "hero",
        overlay: {
          enabled: true,
          theme: "morandi_orient",
          elements: [
            { id: "b1", kind: "badge", role: "badge", source: "layered", label: "角标", text: "秋冬新作", x: 10, y: 60, width: 28, fontSize: 30, visible: true },
            { id: "h1", kind: "text", role: "headline", source: "layered", label: "主标题", text: "暮色葡萄紫", x: 10, y: 68, width: 70, fontSize: 64, fontFamily: "serif", color: "#FFFFFF", bgColor: "rgba(30,27,24,0.65)", visible: true },
          ],
        },
      },
    });
    expect(pkg.psdSubLayers.some((l) => l.name.endsWith("_底框"))).toBe(true);
    expect(pkg.psdSubLayers.some((l) => l.name.endsWith("_衬底"))).toBe(true);
    expect(pkg.psdSubLayers.filter((l) => Boolean(l.textLayer)).length).toBe(2);
    expect(pkg.psdBuffer.includes(Buffer.from("8BIMTySh", "ascii"))).toBe(true);
  });

  it("renderMergedDetailPsd 与 buildScopedPsdZip 正确输出整套详情页合并长图 PSD 和分屏 ZIP", async () => {
    const baseA = await makeSolidPng(750, 1000, "#D9D2C8");
    const baseB = await makeSolidPng(750, 1000, "#C7BFB4");
    const project: DetailProjectLike = {
      id: "p-merged",
      ownerId: "u1",
      name: "整套合并测试",
      renderMode: "layered",
      outputRatios: { detail_page: "3:4" },
      modules: [],
    };
    const items = [
      {
        module: {
          id: "DP-01",
          name: "封面开篇",
          type: "hero",
          overlay: {
            enabled: true,
            theme: "morandi_orient" as const,
            elements: [
              { id: "h1", kind: "text" as const, role: "headline" as const, source: "layered" as const, label: "主标题", text: "封面", x: 8, y: 70, width: 60, fontSize: 62, visible: true },
            ],
          },
        },
        baseImage: baseA,
      },
      {
        module: {
          id: "DP-02",
          name: "穿搭展示",
          type: "model",
          overlay: {
            enabled: true,
            theme: "morandi_orient" as const,
            elements: [
              { id: "h2", kind: "text" as const, role: "headline" as const, source: "layered" as const, label: "主标题", text: "廓形", x: 8, y: 70, width: 60, fontSize: 62, visible: true },
            ],
          },
        },
        baseImage: baseB,
      },
    ];
    const merged = await renderMergedDetailPsd({
      project,
      items,
      screenGapPx: 12,
      screenGapColor: "#FFFFFF",
    });
    expect(merged.screenCount).toBe(2);
    expect(merged.height).toBeGreaterThan(merged.width * 2);
    expect(merged.height).toBeLessThanOrEqual(29000);
    expect(merged.buffer.includes(Buffer.from("8BIMlsct", "ascii"))).toBe(true);
    expect(merged.buffer.includes(Buffer.from("8BIMTySh", "ascii"))).toBe(true);
    // 合并长图 PSD 内每个分镜文字层同样采用点文字锁定版式，且第二屏 Transform 基线 Y 偏移 > 1000px
    expect(merged.buffer.includes(Buffer.from("/PointBase [ 0.0 0.0 ]", "ascii"))).toBe(true);
    expect(merged.buffer.includes(Buffer.from("/Script 2", "ascii"))).toBe(true);
    const tyShPositions: number[] = [];
    let searchFrom = 0;
    while (true) {
      const idx = merged.buffer.indexOf(Buffer.from("8BIMTySh", "ascii"), searchFrom);
      if (idx < 0) break;
      tyShPositions.push(idx);
      searchFrom = idx + 8;
    }
    expect(tyShPositions.length).toBe(2);
    // TySh payload 偏移: 8(8BIMTySh) + 4(len) + 2(version) + 32(xx,xy,yx,yy) + 8(tx) = +54 为 ty(DoubleBE)
    // resolveCanvasSize("3:4", false) 为 1200×1600，第一屏 70% + 62px = 1182px，第二屏含间距偏移
    const screenH = Math.round(merged.width * (4 / 3));
    const expectedGap = Math.round((12 * merged.width) / 750);
    const baselineYs = tyShPositions.map((pos) => merged.buffer.readDoubleBE(pos + 54)).sort((a, b) => a - b);
    expect(baselineYs[0]).toBe(Math.round(screenH * 0.7) + 62);
    expect(baselineYs[1]).toBe(screenH + expectedGap + Math.round(screenH * 0.7) + 62);

    const zipRes = await buildScopedPsdZip({ project, scopeLabel: "整套详情页", items });
    expect(zipRes.fileCount).toBe(2);
    const loadedZip = await JSZip.loadAsync(zipRes.buffer);
    const names = Object.keys(loadedZip.files);
    expect(names.some((n) => n.endsWith("封面开篇.psd"))).toBe(true);
    expect(names.some((n) => n.endsWith("穿搭展示.psd"))).toBe(true);
  });

  it("computeSeamlessErasePatch 与 refineDetectedOrigBoxPct 自动吞并被截断字头且不擦伤表格横线与邻列标签", () => {
    // 模拟用户截图场景：900×200 米白纸底（#EDE8DE）
    const w = 900;
    const h = 200;
    const bg: [number, number, number] = [0xed, 0xe8, 0xde];
    const lineColor: [number, number, number] = [0xb0, 0xab, 0xa2];
    const inkColor: [number, number, number] = [0x2a, 0x26, 0x22];
    const raw = Buffer.alloc(w * h * 4);
    const setPx = (x: number, y: number, c: [number, number, number]) => {
      if (x < 0 || x >= w || y < 0 || y >= h) return;
      const idx = (y * w + x) * 4;
      raw[idx] = c[0];
      raw[idx + 1] = c[1];
      raw[idx + 2] = c[2];
      raw[idx + 3] = 255;
    };
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) setPx(x, y, bg);
    }
    // 上下 2px 灰色表格分割横线（y=40..41 与 y=158..159）
    for (let x = 40; x <= 860; x++) {
      setPx(x, 40, lineColor);
      setPx(x, 41, lineColor);
      setPx(x, 158, lineColor);
      setPx(x, 159, lineColor);
    }
    // 左侧标签「面料成分：」区域（x=60..190, y=80..112）
    for (let y = 80; y <= 112; y += 6) {
      for (let x = 60; x <= 190; x++) setPx(x, y, inkColor);
    }
    // 右侧文字块真实区间（x=280..620, y=72..126），其中 y=72..83 为被 VLM 漏框的上半截字头
    for (let x = 285; x <= 610; x += 18) {
      for (let y = 72; y <= 126; y++) {
        for (let dx = 0; dx < 8; dx++) setPx(x + dx, y, inkColor);
      }
    }

    // VLM 错误返回偏下截断上半截的 origBox（y=84..126 漏掉了 y=72..83 的 12px 字头）
    const truncatedBox = {
      x: (280 / w) * 100,
      y: (84 / h) * 100,
      width: (340 / w) * 100,
      height: (42 / h) * 100,
    };

    const refined = refineDetectedOrigBoxPct(raw, w, h, 4, truncatedBox);
    const refinedTopPx = (refined.y / 100) * h;
    // 必须自动向上修正包裹完整字头（<= 72px），且不吞上方 y=41 横线
    expect(refinedTopPx).toBeLessThanOrEqual(72);
    expect(refinedTopPx).toBeGreaterThan(41);

    const patch = computeSeamlessErasePatch(raw, w, h, 4, truncatedBox);
    expect(patch).not.toBeNull();
    // 补丁必须完整覆盖被截断字头顶部 y=72
    expect(patch!.top).toBeLessThanOrEqual(72);
    // 绝不擦伤上方 y=40..41 的表格横线与左侧 x=60..190 标签
    expect(patch!.top).toBeGreaterThan(41);
    expect(patch!.left).toBeGreaterThan(190);
    // 补丁绝不越过下方 y=158 的表格横线
    expect(patch!.top + patch!.height - 1).toBeLessThan(158);

    // 验证被截断字头所在像素（y=75, x=288）被 100% 不透明覆盖且底色无泛灰残影
    const localY = 75 - patch!.top;
    const localX = 288 - patch!.left;
    const pIdx = (localY * patch!.width + localX) * 4;
    expect(patch!.rgba[pIdx + 3]).toBe(255);
    expect(Math.abs(patch!.rgba[pIdx] - bg[0])).toBeLessThan(6);
    expect(Math.abs(patch!.rgba[pIdx + 1] - bg[1])).toBeLessThan(6);
    expect(Math.abs(patch!.rgba[pIdx + 2] - bg[2])).toBeLessThan(6);
  });
});
