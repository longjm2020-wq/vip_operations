import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Request, Response } from "express";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import type { Actor } from "../../apps/api/src/core.js";
import {
  computeHeadshotCropRect,
  handleDetailCommerce,
} from "../../apps/api/src/modules/aigc/detail-commerce.js";
import {
  buildCharacterFaceLockDirective,
  pickCharacterViewAssetIds,
} from "../../apps/api/src/modules/aigc/digital-human-characters.js";
import { buildSingleFrameStoryboardPrompt } from "../../apps/api/src/modules/aigc/commerce-talk-workflow.js";
import { applyCharacterFaceLockToMediaInputs } from "../../apps/api/src/modules/workspace/agent-jobs.js";
import {
  compileDetailPrompts,
  queueDetailImages,
} from "../../packages/aigc-engine/vendor/cloud/detail-workspace.mjs";
import { CloudStore } from "../../packages/aigc-engine/vendor/cloud/store.mjs";
import type { Studio } from "../../packages/aigc-engine/index.mjs";
import type {
  DigitalHumanCharacter,
  WorkflowCharacterAngle,
} from "../../packages/contracts/src/commerce-talk-workflow.js";

describe("全项目角色库人脸锁定（唯一事实源）", () => {
  const character: DigitalHumanCharacter = {
    id: "11111111-1111-4111-8111-111111111111",
    name: "序缇模特",
    persona: "东方知性极简气质",
    faceAssetId: "face-uuid",
    frontAssetId: "front-uuid",
    backAssetId: "back-uuid",
    sideAssetId: "side-uuid",
    voiceId: "",
    voiceName: "",
    voiceProvider: "",
    voiceModel: "",
    authorized: true,
    employeeIds: [],
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };

  it("pickCharacterViewAssetIds 在全部 7 种视角下始终把 faceAssetId 排在第 0 位", () => {
    const angles: WorkflowCharacterAngle[] = [
      "auto",
      "front_closeup",
      "front_medium",
      "side_profile",
      "back_turn",
      "walking_full",
      "over_shoulder",
    ];
    for (const angle of angles) {
      const picked = pickCharacterViewAssetIds(character, angle);
      expect(picked[0]).toBe("face-uuid");
    }
    expect(pickCharacterViewAssetIds(character, "back_turn")[1]).toBe("back-uuid");
    expect(pickCharacterViewAssetIds(character, "side_profile")[1]).toBe("side-uuid");
  });

  it("buildCharacterFaceLockDirective 输出显式中英双语锁脸硬约束", () => {
    const text = buildCharacterFaceLockDirective({
      name: "序缇模特",
      persona: "清冷高级感",
      faceRefLabel: "<IMAGE_1>",
      extraRefLabels: ["<IMAGE_2>"],
    });
    expect(text).toContain("STRICT IDENTITY & FACE LOCK");
    expect(text).toContain("<IMAGE_1>");
    expect(text).toContain("序缇模特");
    expect(text).toContain("zero face-swap");
  });

  it("compileDetailPrompts 将角色库 faceAssetId 强制置顶在 bound_assets[0] 并输出精确映射，且不污染规格表", () => {
    const project = {
      id: "p-lock",
      name: "香云纱连衣裙 · 详情页",
      mode: "autonomous",
      productionMode: "flatlay_ai",
      renderMode: "direct",
      outputTypes: ["detail_page"],
      outputRatios: { parse_sheet: "16:9", detail_page: "9:16", main_image: "1:1" },
      product: { name: "香云纱连衣裙", category: "连衣裙", material: "100%桑蚕丝" },
      brand: { name: "序缇" },
      person: { name: "序缇模特", identityNotes: "知性东方骨相" },
      linkedLibraries: {
        character: {
          id: character.id,
          name: "序缇模特",
          faceAssetId: "asset-face",
          viewAssetIds: ["asset-face", "asset-front"],
          lockedFace: true,
        },
      },
      assets: {
        person: ["asset-front", "asset-face"],
        product: ["prod-1", "prod-2", "prod-3"],
        scene: ["scene-1"],
        brand: [],
      },
      editorialConfig: { productCategory: "apparel", visualStylePreset: "morandi_orient" },
      modules: [
        { id: "DP-01", name: "封面开篇", type: "hero", enabled: true },
        { id: "DP-06A", name: "全景展示", type: "model", enabled: true },
        { id: "DP-03B", name: "尺码表", type: "size", enabled: true },
      ],
    };

    const compiled = compileDetailPrompts(project);
    const hero = compiled.units.find((u: any) => u.moduleId === "DP-01");
    const model = compiled.units.find((u: any) => u.moduleId === "DP-06A");
    const size = compiled.units.find((u: any) => u.moduleId === "DP-03B");

    expect(hero.bound_assets[0]).toBe("asset-face");
    expect(hero.positive_prompt).toContain("STRICT IDENTITY & FACE LOCK");
    expect(hero.positive_prompt).toContain("<IMAGE_1>：【最高优先级 · 角色库人脸锁死主锚点】");
    expect(hero.negative_prompt).toContain("严禁换脸");

    expect(model.bound_assets[0]).toBe("asset-face");
    expect(size.bound_assets).not.toContain("asset-face");
    expect(size.positive_prompt).not.toContain("STRICT IDENTITY & FACE LOCK");
  });

  it("buildSingleFrameStoryboardPrompt 在引用角色视图时注入 <IMAGE_1> 锁脸指令", () => {
    const prompt = buildSingleFrameStoryboardPrompt({
      shot: {
        id: "s1",
        order: 1,
        title: "开场亮相",
        type: "talking_head",
        caption: "欢迎来到直播间",
        camera: "中景",
        action: "自然微笑",
        props: "",
        scene: "极简展厅",
        characterNames: ["序缇模特"],
        characterId: character.id,
        characterAngle: "side_profile",
        durationSec: 5,
        storyboardPrompt: "",
        status: "pending",
      },
      assetsConfig: { aspectRatio: "9:16" },
      shotChar: { name: "序缇模特", persona: "知性东方骨相", hasFaceAnchor: true },
      hasRefs: true,
      charRefCount: 2,
    });
    expect(prompt).toContain("STRICT IDENTITY & FACE LOCK");
    expect(prompt).toContain("<IMAGE_1>");
    expect(prompt).toContain("<IMAGE_2>");
  });

  it("applyCharacterFaceLockToMediaInputs 自动将 face 视图排到首位并追加锁脸指令", () => {
    const files = [
      { id: "prod-1", name: "dress.png", metadata: { kind: "product" } },
      {
        id: "char-front",
        name: "front.png",
        metadata: { kind: "character", characterName: "序缇模特", characterViewSlot: "front" },
      },
      {
        id: "char-face",
        name: "face.png",
        metadata: { kind: "character", characterName: "序缇模特", characterViewSlot: "face" },
      },
    ];
    const res = applyCharacterFaceLockToMediaInputs(files, "身穿香云纱连衣裙站在庭院");
    expect(res.locked).toBe(true);
    expect(res.files.map((f) => f.id)).toEqual(["char-face", "char-front", "prod-1"]);
    expect(res.prompt).toContain("STRICT IDENTITY & FACE LOCK");
    expect(res.prompt).toContain("<IMAGE_1>");
  });

  it("显式指定人脸特写锚点时优先置顶 Image 1、去除妆容篡改词并收敛多余商品实拍图", () => {
    const compiled = compileDetailPrompts({
      id: "p-explicit-face",
      name: "皮毛外套 · 详情页",
      mode: "autonomous",
      productionMode: "flatlay_ai",
      renderMode: "direct",
      outputTypes: ["detail_page"],
      outputRatios: { parse_sheet: "16:9", detail_page: "3:4", main_image: "1:1" },
      product: { name: "短款皮毛外套", category: "外套", material: "羊皮毛一体" },
      brand: { name: "序缇" },
      person: { name: "序缇模特" },
      assets: {
        person: ["old-person"],
        product: ["prod-1", "prod-2", "prod-3", "prod-4", "prod-5"],
        scene: [],
        brand: [],
      },
      editorialConfig: {
        productCategory: "apparel",
        visualStylePreset: "morandi_orient",
        faceAnchorAssetId: "shot-c-raw",
        faceAnchorCropAssetId: "shot-c-crop",
        styleAnchorAssetId: "shot-style",
      },
      jobs: [
        { id: "j0", moduleId: "DP-00", status: "done", outputAssetId: "parse-1", completedAt: "2026-12-24T00:00:00Z" },
      ],
      modules: [
        { id: "DP-01", name: "封面开篇", type: "hero", enabled: true },
        { id: "DP-06A", name: "柔光微侧", type: "model", enabled: true },
      ],
    });

    const hero = compiled.units.find((u: any) => u.moduleId === "DP-01");
    const shot = compiled.units.find((u: any) => u.moduleId === "DP-06A");
    expect(shot.bound_assets[0]).toBe("shot-c-crop");
    expect(shot.face_lock_asset_id).toBe("shot-c-crop");
    expect(shot.positive_prompt).toContain("Image 1（第1张参考图 / <IMAGE_1>）");
    expect(shot.positive_prompt).toContain("double-eyelid fold");
    expect(hero.positive_prompt).toContain("文字配色高对比与移动端大字阶铁律");
    // 不含会覆盖参考图五官妆容的强制词
    expect(shot.positive_prompt).not.toContain("野生自然眉");
    expect(shot.positive_prompt).not.toContain("裸粉唇色");
    expect(shot.positive_prompt).not.toContain("淡雀斑");
    // 有 DP-00 解析图时自动收敛多余商品实拍图（最多 2 张），防止商品图他人脸稀释
    const prodCount = shot.bound_assets.filter((id: string) => id.startsWith("prod-")).length;
    expect(prodCount).toBeLessThanOrEqual(2);
    // 封面开篇 DP-01 更激进精简：锁脸特写置顶 Image 1，有解析图时商品实拍最多保留 1 张
    expect(hero.bound_assets[0]).toBe("shot-c-crop");
    expect(hero.face_lock_asset_id).toBe("shot-c-crop");
    const heroProdCount = hero.bound_assets.filter((id: string) => id.startsWith("prod-")).length;
    expect(heroProdCount).toBeLessThanOrEqual(1);
    expect(hero.positive_prompt).toContain("中全身至 3/4 舒展封面构图");
    expect(compiled.editorial?.anchors?.faceAnchorAssetId).toBe("shot-c-raw");
    expect(compiled.editorial?.anchors?.faceAnchorCropAssetId).toBe("shot-c-crop");
  });

  it("computeHeadshotCropRect 按黄金头肩比例外扩并在已是特写或非法坐标时返回 null", () => {
    const rect = computeHeadshotCropRect(1200, 1600, {
      ymin: 100,
      xmin: 400,
      ymax: 260,
      xmax: 560,
    });
    expect(rect).not.toBeNull();
    expect(rect!.left).toBeLessThan(480);
    expect(rect!.top).toBeLessThan(160);
    expect(rect!.width).toBeGreaterThan(200);
    expect(rect!.height).toBeGreaterThan(300);

    // 人脸已占 ≥48% 高度时无需裁切
    expect(computeHeadshotCropRect(1000, 1000, { ymin: 150, xmin: 250, ymax: 700, xmax: 750 })).toBeNull();
    // 非法坐标安全返回 null
    expect(computeHeadshotCropRect(1000, 1000, { ymin: 500, xmin: 500, ymax: 400, xmax: 600 })).toBeNull();
    expect(computeHeadshotCropRect(1000, 1000, null)).toBeNull();
  });

  it("lock-face-anchor 接口支持锁定/取消锁定、跨账号 404 防护与 default-preset 跨款隔离", async () => {
    const tempDir = await mkdtemp(path.join(tmpdir(), "xuti-face-lock-"));
    try {
      const store = new CloudStore({ dataDir: tempDir, kernel: { sha256: "test", revisions: [] } });
      await store.init();
      const studio = { store } as unknown as Studio;
      const actor: Actor = {
        id: "u1",
        username: "tester",
        displayName: "测试员",
        permissions: ["product.read", "aigc.use"],
        roleCodes: ["OPERATOR"],
      };
      const makePng = (bg: string) =>
        sharp({ create: { width: 600, height: 800, channels: 3, background: bg } }).png().toBuffer();
      const ownImg = (
        await store.putAsset({ buffer: await makePng("#d5ccc2"), name: "shot.png", kind: "output", mime: "image/png", ownerId: "u1" })
      ).path;
      const otherImg = (
        await store.putAsset({ buffer: await makePng("#222222"), name: "other.png", kind: "output", mime: "image/png", ownerId: "u2" })
      ).path;

      const projectId = "proj-lock-api";
      await store.mutate((data: any) => {
        data.detailProjects ||= {};
        data.detailProjects[projectId] = {
          id: projectId,
          ownerId: "u1",
          name: "锁脸接口项目",
          mode: "autonomous",
          productionMode: "flatlay_ai",
          renderMode: "direct",
          outputTypes: ["detail_page"],
          outputRatios: { parse_sheet: "16:9", detail_page: "3:4", main_image: "1:1" },
          product: { name: "外套" },
          brand: { name: "序缇" },
          assets: { product: [ownImg], person: [ownImg], brand: [], scene: [], templates: [] },
          editorialConfig: { productCategory: "apparel", visualStylePreset: "morandi_orient" },
          modules: [{ id: "DP-06A", name: "展示A", type: "model", enabled: true }],
          jobs: [],
          versions: [],
          version: 1,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        };
      });

      const call = async (method: string, suffix: string, body?: unknown) => {
        let statusCode = 200;
        let payload: any;
        const req = { method, query: {} } as unknown as Request;
        const res = {
          status(code: number) {
            statusCode = code;
            return res;
          },
          json(d: unknown) {
            payload = d;
            return res;
          },
        } as unknown as Response;
        await handleDetailCommerce(studio, actor, suffix, req, res, async () => body ?? {});
        return { statusCode, payload };
      };

      // 跨账号图片被拒绝（NestJS HttpException 404）
      let crossErr: any;
      try {
        await call("POST", `/detail-projects/${projectId}/lock-face-anchor`, {
          assetId: otherImg,
          extractFaceCrop: false,
        });
      } catch (err) {
        crossErr = err;
      }
      expect(crossErr).toBeDefined();
      expect(crossErr.getStatus?.() ?? crossErr.status).toBe(404);

      // 锁定成功
      const locked = await call("POST", `/detail-projects/${projectId}/lock-face-anchor`, {
        assetId: ownImg,
        extractFaceCrop: false,
      });
      expect(locked.statusCode).toBe(200);
      expect(locked.payload.faceAnchorAssetId).toBe(ownImg);
      expect(locked.payload.project.editorialConfig.faceAnchorAssetId).toBe(ownImg);

      // default-preset 必须剔除具体款的 faceAnchorAssetId / faceAnchorCropAssetId
      const savedPreset = await call("PUT", "/detail-projects/default-preset", { projectId });
      expect(savedPreset.statusCode).toBe(200);
      expect(savedPreset.payload.preset.editorialConfig.faceAnchorAssetId).toBeUndefined();
      expect(savedPreset.payload.preset.editorialConfig.faceAnchorCropAssetId).toBeUndefined();

      // 取消锁定成功
      const unlocked = await call("POST", `/detail-projects/${projectId}/lock-face-anchor`, {
        assetId: null,
      });
      expect(unlocked.statusCode).toBe(200);
      expect(unlocked.payload.project.editorialConfig.faceAnchorAssetId).toBeUndefined();
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it("queueDetailImages 支持 moduleIds 精准定向重绘指定出镜屏", async () => {
    const tempDir = await mkdtemp(path.join(tmpdir(), "xuti-queue-ids-"));
    try {
      const store = new CloudStore({ dataDir: tempDir, kernel: { sha256: "test", revisions: [] } });
      await store.init();
      const user = { id: "u1", username: "t", displayName: "t", role: "operator" };
      const prod1 = (
        await store.putAsset({
          buffer: await sharp({ create: { width: 400, height: 400, channels: 3, background: "#aaa" } }).png().toBuffer(),
          name: "p1.png",
          kind: "product",
          mime: "image/png",
          ownerId: "u1",
        })
      ).path;
      const face1 = (
        await store.putAsset({
          buffer: await sharp({ create: { width: 400, height: 400, channels: 3, background: "#ccc" } }).png().toBuffer(),
          name: "f1.png",
          kind: "model",
          mime: "image/png",
          ownerId: "u1",
        })
      ).path;
      const projectId = "proj-q-ids";
      await store.mutate((data: any) => {
        data.detailProjects ||= {};
        data.detailProjects[projectId] = {
          id: projectId,
          ownerId: "u1",
          name: "定向重绘测试",
          mode: "autonomous",
          productionMode: "flatlay_ai",
          renderMode: "direct",
          outputTypes: ["detail_page"],
          outputRatios: { parse_sheet: "16:9", detail_page: "3:4", main_image: "1:1" },
          product: { name: "外套" },
          brand: { name: "序缇" },
          assets: { product: [prod1], person: [face1], brand: [], scene: [], templates: [] },
          editorialConfig: { faceAnchorAssetId: face1 },
          modules: [
            { id: "DP-01", name: "封面", type: "hero", enabled: true },
            { id: "DP-06A", name: "展示A", type: "model", enabled: true },
            { id: "DP-06B", name: "展示B", type: "model", enabled: true },
          ],
          jobs: [],
          versions: [],
          version: 1,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        };
      });
      const config = {
        videoSecrets: { AGENTAI_API_KEY: "test-key" },
        agentaiModels: [
          {
            id: "gpt-image-2.6-sunburst",
            model: "gpt-image-2.6-sunburst",
            publicId: "gt-image-2.6-sunburst",
            type: "image",
            available: true,
            paramSchema: {
              mode: { enum: ["multi-reference"] },
              images: { max_items: 16 },
              aspect_ratio: { enum: ["3:4", "1:1", "16:9"] },
            },
          },
        ],
      };
      const jobs = await queueDetailImages(store, config, user, projectId, undefined, undefined, {
        moduleIds: ["DP-06B"],
      });
      expect(jobs.map((j: any) => j.moduleId)).toEqual(["DP-06B"]);
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });
});
