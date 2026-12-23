import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Request, Response } from "express";
import JSZip from "jszip";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Actor } from "../../apps/api/src/core.js";
import {
  buildDetailPlatformExportZip,
  composeDetailModuleImage,
  handleDetailCommerce,
  type DetailProjectLike,
} from "../../apps/api/src/modules/aigc/detail-commerce.js";
import {
  compileDetailPrompts,
  planDetailProject,
  saveDetailProject,
} from "../../packages/aigc-engine/vendor/cloud/detail-workspace.mjs";
import { CloudStore } from "../../packages/aigc-engine/vendor/cloud/store.mjs";
import {
  buildEditorialMarkdownPack,
  computeHemlineDrop,
  distillEditorialCopy,
  evaluateCraftTriggers,
  inferSizeChart,
} from "../../packages/aigc-engine/vendor/shared/detail-editorial-engine.mjs";
import type { Studio } from "../../packages/aigc-engine/index.mjs";

const actor: Actor = {
  id: "1",
  username: "editorial-tester",
  displayName: "高定工作流测试员",
  permissions: ["product.read", "product.update", "aigc.use"],
  roleCodes: ["OPERATOR"],
};

const user = {
  id: actor.id,
  username: actor.username,
  displayName: actor.displayName,
  role: "operator",
};

async function invokeHandler(
  studio: Studio,
  method: string,
  suffix: string,
  body?: unknown,
) {
  let statusCode = 200;
  let payload: unknown;
  const req = { method, query: {} } as unknown as Request;
  const res = {
    status(code: number) {
      statusCode = code;
      return res;
    },
    json(data: unknown) {
      payload = data;
      return res;
    },
    setHeader() {
      return res;
    },
    end() {
      return res;
    },
  } as unknown as Response;
  const handled = await handleDetailCommerce(
    studio,
    actor,
    suffix,
    req,
    res,
    async () => body ?? {},
  );
  return { handled, statusCode, payload: payload as Record<string, any> };
}

describe("电商详情页高定重构与 MD 视觉工作流引擎", () => {
  let tempDir = "";
  let store: CloudStore;
  let studio: Studio;
  let prodFront = "";
  let prodBack = "";
  let modelRef = "";
  let parseSheetRef = "";

  beforeAll(async () => {
    tempDir = await mkdtemp(path.join(tmpdir(), "xuti-detail-editorial-"));
    store = new CloudStore({
      dataDir: tempDir,
      kernel: { sha256: "test", revisions: [] },
    });
    await store.init();
    studio = { store } as unknown as Studio;

    const makePng = (bg: string, w = 800, h = 1066) =>
      sharp({ create: { width: w, height: h, channels: 3, background: bg } })
        .png()
        .toBuffer();

    prodFront = (
      await store.putAsset({
        buffer: await makePng("#b8b0a6"),
        name: "front.png",
        kind: "product",
        mime: "image/png",
        ownerId: actor.id,
      })
    ).path;
    prodBack = (
      await store.putAsset({
        buffer: await makePng("#a89f95"),
        name: "back.png",
        kind: "product",
        mime: "image/png",
        ownerId: actor.id,
      })
    ).path;
    modelRef = (
      await store.putAsset({
        buffer: await makePng("#9c938a"),
        name: "model.png",
        kind: "model",
        mime: "image/png",
        ownerId: actor.id,
      })
    ).path;
    parseSheetRef = (
      await store.putAsset({
        buffer: await makePng("#e6e1da", 1600, 900),
        name: "parse-sheet.png",
        kind: "output",
        mime: "image/png",
        ownerId: actor.id,
      })
    ).path;
  });

  afterAll(async () => {
    if (tempDir) await rm(tempDir, { recursive: true, force: true });
  });

  it("computeHemlineDrop 精确计算高肩点 144cm 与裙长 117cm 的真实落点", () => {
    const drop = computeHemlineDrop({
      heightCm: 168,
      highShoulderToFloorCm: 144,
      garmentLengthCm: 117,
    });
    expect(drop).not.toBeNull();
    expect(drop!.clearanceCm).toBe(27);
    expect(drop!.zone).toContain("小腿肚偏下");
    expect(drop!.description).toContain("离地约 27cm");

    // 缺失数据严禁编造
    expect(computeHemlineDrop({ heightCm: 168 })).toBeNull();
  });

  it("inferSizeChart 按 GB/T 1335.2-2008 从 M 码基准推算 L-3XL 完整尺码矩阵", () => {
    const chart = inferSizeChart({
      baseSize: "M",
      targetSizeRange: "L-3XL",
      sizeStandard: "GB/T 1335.2-2008",
      shoulderWidthCm: 40,
      garmentBustCm: 90,
      garmentWaistCm: 90,
      sleeveLengthCm: 23,
      garmentLengthCm: 116,
      weightKg: 48,
      autoInferSizeChart: true,
    });
    expect(chart).not.toBeNull();
    expect(chart!.columns).toEqual([
      "尺码",
      "肩宽",
      "胸围",
      "腰围",
      "袖长",
      "衣长/裙长",
      "参考体重(kg)",
    ]);
    expect(chart!.rows.map((r) => r[0])).toEqual(["L", "XL", "2XL", "3XL"]);
    // L 码较 M 码胸围 +4cm
    expect(chart!.rows[0][2]).toBe("94");
    expect(chart!.markdownTable).toContain("| 尺码 | 肩宽 | 胸围 |");

    // 实测项不足 2 项时绝不编造
    expect(inferSizeChart({ garmentBustCm: 90 })).toBeNull();
  });

  it("evaluateCraftTriggers 同时命中桑蚕丝与香云纱并在弹性扩页模式下拆分 DP-05A / DP-05B", () => {
    const project = {
      outputTypes: ["detail_page"],
      productionMode: "flatlay_ai",
      product: {
        name: "【香云纱100桑蚕丝】夏季非遗新中式系带连衣裙",
        material: "100%桑蚕丝（饰品辅料除外）",
        sellingPoints: ["顺德非遗香云纱"],
      },
      assets: { product: [prodFront, prodBack], person: [modelRef], brand: [], scene: [] },
      editorialConfig: {
        visualStylePreset: "morandi_orient",
        includeParseSheet: true,
        overflowMode: "expand",
        stageBatchSize: 10,
      },
    };
    const triggers = evaluateCraftTriggers(project);
    expect(triggers.some((t) => t.group === "A" && t.term === "桑蚕丝")).toBe(true);
    expect(triggers.some((t) => t.group === "B" && t.term === "香云纱")).toBe(true);

    const plan = planDetailProject(project);
    const ids = plan.modules.map((m: any) => m.id);
    expect(ids[0]).toBe("DP-00");
    expect(ids).toContain("DP-05A");
    expect(ids).toContain("DP-05B");
  });

  it("DP-00 解析图完成后自动置顶注入后续分镜参考图，并生成 7 段式高定提示词与工作包", async () => {
    const saved = await saveDetailProject(store, user, {
      name: "序缇 · 香云纱高定项目",
      mode: "autonomous",
      productionMode: "flatlay_ai",
      renderMode: "direct",
      platformPreset: "taobao",
      outputTypes: ["detail_page", "main_image"],
      outputRatios: { parse_sheet: "16:9", detail_page: "9:16", main_image: "1:1" },
      mainImageCount: 5,
      flatlayAssets: { front: [prodFront], back: [prodBack], side: [], detail: [] },
      assets: {
        product: [prodFront, prodBack],
        person: [modelRef],
        brand: [],
        scene: [],
        templates: [],
      },
      brand: {
        name: "序缇",
        tone: "东方 / 极简 / 雅致",
        slogan: "传承有序，简约不凡。",
        intro: "东方生活方式品牌",
        story: "掬水月在手，弄花香满衣。",
      },
      product: {
        name: "香云纱桑蚕丝连衣裙",
        category: "连衣裙",
        primaryColor: "莫兰迪藕灰",
        material: "100%桑蚕丝（饰品辅料除外）",
        sellingPoints: ["非遗香云纱", "手工钉珠"],
        truthFields: [],
      },
      person: { name: "清禾", identityNotes: "东方气质模特", measurements: [] },
      personFit: {
        heightCm: 168,
        highShoulderToFloorCm: 144,
        garmentLengthCm: 117,
        shoulderWidthCm: 41,
        garmentBustCm: 94,
        garmentWaistCm: 94,
        sleeveLengthCm: 24,
        weightKg: 51,
        baseSize: "L",
        targetSizeRange: "L-3XL",
        autoInferSizeChart: true,
        sizeStandard: "GB/T 1335.2-2008",
      },
      editorialConfig: {
        visualStylePreset: "morandi_orient",
        includeParseSheet: true,
        overflowMode: "expand",
        stageBatchSize: 10,
        promptPrefixEnabled: true,
      },
      scene: { name: "", preset: "智能适配", notes: "" },
      modules: [],
    });

    const plan = planDetailProject(saved);
    await store.mutate((data: Record<string, any>) => {
      data.detailProjects[saved.id].modules = plan.modules;
      data.detailProjects[saved.id].jobs = [
        {
          id: "job-parse-done",
          moduleId: "DP-00",
          status: "done",
          outputAssetId: parseSheetRef,
          completedAt: new Date().toISOString(),
        },
      ];
    });

    const res = await invokeHandler(
      studio,
      "POST",
      `/detail-projects/${saved.id}/editorial-pack`,
      {},
    );
    expect(res.statusCode).toBe(200);
    expect(res.payload.anchors.parseSheetAssetId).toBe(parseSheetRef);
    expect(res.payload.summary.stageCount).toBe(
      Math.ceil(res.payload.summary.total / 10),
    );
    expect(res.payload.markdown).toContain("第一部分：策划总览");
    expect(res.payload.markdown).toContain("第二部分：分阶段独立生图提示词");
    expect(res.payload.markdown).toContain("阶段 1（图 01 -");
    expect(res.payload.markdown).toContain("直接生图，请深度思考");

    const heroUnit = res.payload.stages
      .flatMap((s: any) => s.units)
      .find((u: any) => u.moduleId === "DP-01");
    expect(heroUnit.bound_assets[0]).toBe(modelRef);
    expect(heroUnit.bound_assets[1]).toBe(parseSheetRef);
    expect(heroUnit.positive_prompt).toContain("【图片编号与规格】");
    expect(heroUnit.positive_prompt).toContain("【全局一致性锚点】");
    expect(heroUnit.positive_prompt).toContain("RAW 级真实影像");
    expect(heroUnit.positive_prompt).toContain("离地约 27cm");
    expect(heroUnit.negative_prompt).toContain("禁止露出模特原图无关运动内搭");
  });

  it("morandi_orient 主题与多列国标尺码矩阵渲染输出合法 PNG，导出 ZIP 含 editorial-prompts.md", async () => {
    const project: DetailProjectLike = {
      id: "proj-morandi-1",
      ownerId: "1",
      name: "序缇香云纱",
      renderMode: "layered",
      platformPreset: "dewu",
      outputRatios: { parse_sheet: "16:9", detail_page: "3:4", main_image: "1:1" },
      brand: { name: "序缇", tone: "东方 / 极简" },
      product: {
        name: "香云纱连衣裙",
        material: "100%桑蚕丝",
      },
      personFit: {
        heightCm: 168,
        highShoulderToFloorCm: 144,
        garmentLengthCm: 117,
        shoulderWidthCm: 41,
        garmentBustCm: 94,
        garmentWaistCm: 94,
        baseSize: "L",
        targetSizeRange: "L-3XL",
        autoInferSizeChart: true,
        sizeStandard: "GB/T 1335.2-2008",
      },
      modules: [
        {
          id: "DP-03B",
          name: "尺码表",
          type: "size",
          enabled: true,
          content: { headline: "国标尺码参考" },
          overlay: { enabled: true, theme: "morandi_orient" },
        },
      ],
    };

    const rendered = await composeDetailModuleImage({
      module: project.modules[0],
      project,
      themeOverride: "morandi_orient",
    });
    const meta = await sharp(rendered.buffer).metadata();
    expect(meta.format).toBe("png");
    expect(meta.width).toBe(1200);
    expect(meta.height).toBe(1600);

    const zipOut = await buildDetailPlatformExportZip({
      project,
      platform: "dewu",
      assets: [{ module: project.modules[0], buffer: rendered.buffer }],
    });
    const zip = await JSZip.loadAsync(zipOut.buffer);
    expect(zip.file("editorial-prompts.md")).not.toBeNull();
    const md = await zip.file("editorial-prompts.md")!.async("string");
    expect(md).toContain("第一部分：策划总览");

    // 确认独立调用 compileDetailPrompts + buildEditorialMarkdownPack 一致
    const compiled = compileDetailPrompts({
      ...project,
      mode: "autonomous",
      outputTypes: ["detail_page"],
      assets: { product: ["a1", "a2"], person: [], brand: [], scene: [] },
    });
    expect(buildEditorialMarkdownPack(project, compiled)).toContain("得物");
  });

  it("客观面料成分 100%桑蚕丝 不误报绝对化用语警告，但全网第一/100%根治仍触发警告", () => {
    const base = {
      name: "合规校验测试",
      mode: "autonomous",
      productionMode: "flatlay_ai",
      renderMode: "direct",
      outputTypes: ["detail_page"],
      outputRatios: { parse_sheet: "16:9", detail_page: "9:16", main_image: "1:1" },
      assets: { product: ["a1", "a2"], person: [], brand: [], scene: [] },
      product: { name: "桑蚕丝连衣裙", material: "100%桑蚕丝" },
      brand: { name: "序缇" },
    };
    const okCompiled = compileDetailPrompts({
      ...base,
      modules: [
        {
          id: "DP-03A",
          name: "面料成分",
          type: "material",
          enabled: true,
          content: { headline: "面料：100%桑蚕丝（饰品辅料除外）" },
        },
      ],
    });
    expect(okCompiled.issues.filter((i: any) => i.level === "warning")).toHaveLength(0);

    const warnCompiled = compileDetailPrompts({
      ...base,
      modules: [
        {
          id: "DP-01",
          name: "首屏开篇",
          type: "hero",
          enabled: true,
          content: { headline: "全网第一，100%根治闷热" },
        },
      ],
    });
    expect(
      warnCompiled.issues.some((i: any) =>
        i.message.includes("绝对化用语"),
      ),
    ).toBe(true);
  });

  it("大牌极简精编：短标题去 SEO 词、合并规格页、尺码页不含人像指令、展示屏纯无字", () => {
    const distilled = distillEditorialCopy({
      product: {
        name: "【香云纱100桑蚕丝】夏季非遗新中式系带圆领钉珠装饰短袖连衣裙",
        category: "连衣裙",
        material: "100%桑蚕丝（饰品辅料除外）",
      },
      brand: { tone: "东方 / 极简 / 雅致" },
    });
    expect(Array.from(distilled.shortTitle).length).toBeLessThanOrEqual(10);
    expect(distilled.shortTitle).not.toContain("【");
    expect(distilled.shortTitle).not.toContain("夏季");

    const compactProject = {
      name: "极简高定测试",
      mode: "autonomous",
      productionMode: "flatlay_ai",
      renderMode: "direct",
      platformPreset: "taobao",
      outputTypes: ["detail_page"],
      outputRatios: { parse_sheet: "16:9", detail_page: "9:16", main_image: "1:1" },
      assets: { product: [prodFront, prodBack], person: [modelRef], brand: [], scene: [] },
      flatlayAssets: { front: [prodFront], back: [prodBack], side: [], detail: [] },
      brand: { name: "序缇", tone: "东方 / 极简", slogan: "传承有序，简约不凡。" },
      product: {
        name: "【香云纱100桑蚕丝】夏季非遗新中式系带圆领钉珠装饰短袖连衣裙",
        category: "连衣裙",
        material: "100%桑蚕丝（饰品辅料除外）",
      },
      personFit: {
        heightCm: 168,
        highShoulderToFloorCm: 144,
        garmentLengthCm: 117,
        shoulderWidthCm: 41,
        garmentBustCm: 94,
        garmentWaistCm: 94,
        autoInferSizeChart: true,
        baseSize: "L",
        targetSizeRange: "L-3XL",
      },
      editorialConfig: {
        visualStylePreset: "morandi_orient",
        includeParseSheet: false,
        compactLuxury: true,
        modelShotCount: 4,
      },
    };
    const plan = planDetailProject(compactProject);
    const ids = plan.modules.map((m: any) => m.id);
    // 合并了冗余的面料/试穿卡与拆分溯源卡
    expect(ids).not.toContain("DP-03A");
    expect(ids).not.toContain("DP-03C");
    expect(ids).not.toContain("DP-05A");
    expect(ids).not.toContain("DP-05B");
    expect(ids).toContain("DP-03B");
    expect(ids).toContain("DP-05");
    expect(ids.filter((id: string) => id.startsWith("DP-06"))).toHaveLength(4);

    const compiled = compileDetailPrompts({ ...compactProject, modules: plan.modules });
    const sizeUnit = compiled.units.find((u: any) => u.moduleId === "DP-03B");
    const shotA = compiled.units.find((u: any) => u.moduleId === "DP-06A");
    // 尺码页彻底隔离人像皮肤与穿搭防穿模噪声
    expect(sizeUnit.positive_prompt).toContain("极简三线表");
    expect(sizeUnit.positive_prompt).not.toContain("RAW 级真实影像");
    expect(sizeUnit.positive_prompt).not.toContain("珍珠项链戳穿衣领");
    expect(sizeUnit.negative_prompt).toContain("严禁在尺码表或规格参数页出现真人模特");
    // 模特展示屏默认 100% 纯摄影无文字
    expect(shotA.positive_prompt).toContain("100% 纯摄影无文字画面");
    expect(shotA.positive_prompt).toContain("建筑光影");
  });

  it("P0：光影双锚点自动注入、抽卡 selectedAssetId 持久化与个人默认预设隔离套用", async () => {
    const brandImg = (
      await store.putAsset({
        buffer: await sharp({ create: { width: 400, height: 400, channels: 3, background: "#f4f1ec" } }).png().toBuffer(),
        name: "logo.png",
        kind: "product",
        mime: "image/png",
        ownerId: actor.id,
      })
    ).path;
    const styleAnchorImg = (
      await store.putAsset({
        buffer: await sharp({ create: { width: 800, height: 1066, channels: 3, background: "#d2c8bc" } }).png().toBuffer(),
        name: "style-anchor.png",
        kind: "output",
        mime: "image/png",
        ownerId: actor.id,
      })
    ).path;

    const projA = await saveDetailProject(store, user, {
      name: "预设源项目",
      mode: "autonomous",
      productionMode: "flatlay_ai",
      renderMode: "direct",
      platformPreset: "xiaohongshu",
      outputTypes: ["detail_page"],
      outputRatios: { parse_sheet: "16:9", detail_page: "3:4", main_image: "3:4" },
      assets: { product: [prodFront, prodBack], person: [modelRef], brand: [brandImg], scene: [], templates: [] },
      flatlayAssets: { front: [prodFront], back: [prodBack], side: [], detail: [] },
      brand: { name: "序缇", tone: "东方 / 极简" },
      product: { name: "香云纱连衣裙", category: "连衣裙", material: "100%桑蚕丝" },
      person: { name: "清禾", identityNotes: "东方气质" },
      editorialConfig: {
        visualStylePreset: "morandi_orient",
        includeParseSheet: true,
        compactLuxury: true,
        styleAnchorAssetId: styleAnchorImg,
      },
      modules: [
        { id: "DP-01", name: "封面", type: "hero", enabled: true, selectedAssetId: prodBack },
        { id: "DP-03B", name: "尺码表", type: "size", enabled: true },
        { id: "DP-06A", name: "展示A", type: "model", enabled: true },
      ],
    });

    // 验证双锚点：光影基准图注入展示屏；direct 模式尺码页保留商品材质图但不带光影基准图和模特图
    const compiled = compileDetailPrompts(projA);
    const shotUnit = compiled.units.find((u: any) => u.moduleId === "DP-06A");
    const sizeUnit = compiled.units.find((u: any) => u.moduleId === "DP-03B");
    expect(shotUnit.bound_assets).toContain(styleAnchorImg);
    expect(shotUnit.positive_prompt).toContain("[光影与色调基准图]");
    expect(sizeUnit.bound_assets).not.toContain(styleAnchorImg);
    expect(sizeUnit.bound_assets).not.toContain(modelRef);
    expect(sizeUnit.bound_assets).toHaveLength(2);
    expect(projA.modules[0].selectedAssetId).toBe(prodBack);

    // 保存为当前账号默认预设
    const saveRes = await invokeHandler(studio, "PUT", "/detail-projects/default-preset", {
      projectId: projA.id,
    });
    expect(saveRes.statusCode).toBe(200);
    expect(saveRes.payload.preset.brand.name).toBe("序缇");
    expect(saveRes.payload.preset.editorialConfig.styleAnchorAssetId).toBeUndefined();

    // 查询默认预设
    const getRes = await invokeHandler(studio, "GET", "/detail-projects/default-preset");
    expect(getRes.statusCode).toBe(200);
    expect(getRes.payload.preset.counts.brand).toBe(1);

    // 新项目一键套用默认预设
    const projB = await saveDetailProject(store, user, {
      name: "新款式 B",
      mode: "autonomous",
      productionMode: "flatlay_ai",
      renderMode: "direct",
      platformPreset: "taobao",
      outputTypes: ["detail_page"],
      outputRatios: { parse_sheet: "16:9", detail_page: "9:16", main_image: "1:1" },
      assets: { product: [prodFront], person: [], brand: [], scene: [], templates: [] },
      brand: { name: "" },
      product: { name: "新款真丝衬衫" },
      modules: [],
    });
    const applyRes = await invokeHandler(
      studio,
      "POST",
      `/detail-projects/${projB.id}/apply-default-preset`,
      {},
    );
    expect(applyRes.statusCode).toBe(200);
    expect(applyRes.payload.project.brand.name).toBe("序缇");
    expect(applyRes.payload.project.platformPreset).toBe("xiaohongshu");
    expect(applyRes.payload.project.assets.brand.length).toBe(1);
    expect(applyRes.payload.project.assets.person.length).toBe(1);
  });

  it("P2 全品类通用：美妆与 3C 数码生成专属精简静物分镜与行业布光提示词（不含模特/尺码干扰）", () => {
    const beautyProj = {
      name: "纯净精华液",
      mode: "autonomous",
      productionMode: "flatlay_ai",
      renderMode: "direct",
      outputTypes: ["detail_page"],
      outputRatios: { parse_sheet: "16:9", detail_page: "3:4", main_image: "3:4" },
      assets: { product: [prodFront, prodBack], person: [], brand: [], scene: [] },
      product: { name: "修护精华液", category: "精华液", material: "透明玻璃瓶" },
      editorialConfig: {
        productCategory: "beauty",
        visualStylePreset: "urban_luxury",
        includeParseSheet: false,
      },
    };
    const beautyPlan = planDetailProject(beautyProj);
    const beautyIds = beautyPlan.modules.map((m: any) => m.id);
    expect(beautyIds).toContain("DP-04A");
    expect(beautyPlan.modules.find((m: any) => m.id === "DP-04A").name).toContain("质地");
    const beautyCompiled = compileDetailPrompts({ ...beautyProj, modules: beautyPlan.modules });
    const beautyHero = beautyCompiled.units.find((u: any) => u.moduleId === "DP-01");
    expect(beautyHero.positive_prompt).toContain("Aesop");
    expect(beautyHero.positive_prompt).not.toContain("珍珠项链戳穿衣领");

    const techProj = {
      ...beautyProj,
      name: "降噪耳机",
      product: { name: "极简降噪耳机", category: "耳机", material: "阳极氧化铝" },
      editorialConfig: { productCategory: "electronics", visualStylePreset: "studio_minimal" },
    };
    const techPlan = planDetailProject(techProj);
    const techCompiled = compileDetailPrompts({ ...techProj, modules: techPlan.modules });
    const techHero = techCompiled.units.find((u: any) => u.moduleId === "DP-01");
    expect(techHero.positive_prompt).toContain("包豪斯极简工业设计摄影");
    expect(techPlan.modules.find((m: any) => m.id === "DP-03B").name).toContain("技术规格");
  });
});
