import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Request, Response } from "express";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Actor } from "../../apps/api/src/core.js";
import {
  handleDetailCommerce,
  retouchCommercialPhoto,
} from "../../apps/api/src/modules/aigc/detail-commerce.js";
import {
  compileDetailPrompts,
  planDetailProject,
  saveDetailProject,
} from "../../packages/aigc-engine/vendor/cloud/detail-workspace.mjs";
import { CloudStore } from "../../packages/aigc-engine/vendor/cloud/store.mjs";
import type { Studio } from "../../packages/aigc-engine/index.mjs";

const actor: Actor = {
  id: "1",
  username: "mode-tester",
  displayName: "双模式测试员",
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

describe("电商详情页双制作模式（模式一：真人实拍精修 / 模式二：平铺纯 AI 策划）", () => {
  let tempDir = "";
  let store: CloudStore;
  let studio: Studio;
  let personPhoto1 = "";
  let personPhoto2 = "";
  let flatFront = "";
  let flatBack = "";
  let flatSide = "";
  let flatDetail = "";

  beforeAll(async () => {
    tempDir = await mkdtemp(path.join(tmpdir(), "xuti-detail-modes-"));
    store = new CloudStore({
      dataDir: tempDir,
      kernel: { sha256: "test", revisions: [] },
    });
    await store.init();
    studio = { store } as unknown as Studio;

    const makePng = (bg: string) =>
      sharp({ create: { width: 800, height: 1066, channels: 3, background: bg } })
        .png()
        .toBuffer();

    personPhoto1 = (
      await store.putAsset({
        buffer: await makePng("#a89f91"),
        name: "model-1.png",
        kind: "model",
        mime: "image/png",
        ownerId: actor.id,
      })
    ).path;
    personPhoto2 = (
      await store.putAsset({
        buffer: await makePng("#8e8579"),
        name: "model-2.png",
        kind: "model",
        mime: "image/png",
        ownerId: actor.id,
      })
    ).path;
    flatFront = (
      await store.putAsset({
        buffer: await makePng("#c9c2b8"),
        name: "front.png",
        kind: "product",
        mime: "image/png",
        ownerId: actor.id,
      })
    ).path;
    flatBack = (
      await store.putAsset({
        buffer: await makePng("#b6afa5"),
        name: "back.png",
        kind: "product",
        mime: "image/png",
        ownerId: actor.id,
      })
    ).path;
    flatSide = (
      await store.putAsset({
        buffer: await makePng("#a39c92"),
        name: "side.png",
        kind: "product",
        mime: "image/png",
        ownerId: actor.id,
      })
    ).path;
    flatDetail = (
      await store.putAsset({
        buffer: await makePng("#7d776e"),
        name: "detail.png",
        kind: "product",
        mime: "image/png",
        ownerId: actor.id,
      })
    ).path;
  });

  afterAll(async () => {
    if (tempDir) await rm(tempDir, { recursive: true, force: true });
  });

  it("retouchCommercialPhoto 输出合法 sRGB 高清 PNG", async () => {
    const raw = await sharp({
      create: { width: 600, height: 800, channels: 3, background: "#9c9489" },
    })
      .png()
      .toBuffer();
    const out = await retouchCommercialPhoto(raw);
    const meta = await sharp(out).metadata();
    expect(meta.format).toBe("png");
    expect(meta.width).toBe(600);
    expect(meta.height).toBe(800);
  });

  it("模式一（model_retouch）：仅传真人实拍图即可自动分配各屏、通过校验并 0 元精修直出排版", async () => {
    const saved = await saveDetailProject(store, user, {
      name: "真人实拍精修项目",
      mode: "autonomous",
      productionMode: "model_retouch",
      renderMode: "layered",
      platformPreset: "taobao",
      outputTypes: ["detail_page"],
      outputRatios: { detail_page: "3:4", main_image: "1:1" },
      assets: {
        product: [],
        person: [personPhoto1, personPhoto2],
        brand: [],
        scene: [],
        templates: [],
      },
      product: {
        name: "羊毛双面呢大衣",
        category: "外套",
        primaryColor: "燕麦色",
        material: "90% 绵羊毛",
        sellingPoints: ["垂坠利落"],
        truthFields: [],
      },
      brand: { name: "XUTI", tone: "克制优雅", intro: "", story: "" },
      person: { name: "", identityNotes: "", measurements: [] },
      scene: { name: "", preset: "极简棚拍", notes: "" },
      modules: [],
    });

    const plan = planDetailProject(saved);
    const hero = plan.modules.find((m: any) => m.id === "DP-01");
    const styling = plan.modules.find((m: any) => m.id === "DP-02");
    const modelA = plan.modules.find((m: any) => m.id === "DP-06A");
    expect(hero.asset_bindings.person_asset_ids).toEqual([personPhoto1]);
    expect(styling.enabled).toBe(true);
    expect(styling.asset_bindings.person_asset_ids).toEqual([personPhoto2]);
    expect(modelA.enabled).toBe(true);

    const projectWithModules = await saveDetailProject(
      store,
      user,
      { ...saved, modules: plan.modules },
      saved.id,
    );
    const compiled = compileDetailPrompts(projectWithModules);
    expect(compiled.valid).toBe(true);
    const heroUnit = compiled.units.find((u: any) => u.moduleId === "DP-01");
    expect(heroUnit.positive_prompt).toContain("模式一：真人模特身穿实拍精修任务");
    expect(heroUnit.negative_prompt).toContain("严禁更换模特脸型与身份");

    const composeRes = await invokeHandler(
      studio,
      "POST",
      `/detail-projects/${saved.id}/compose`,
      { moduleId: "DP-01", theme: "editorial_light", autoRetouch: true },
    );
    expect(composeRes.statusCode).toBe(200);
    const assetId = composeRes.payload.composed[0].assetId;
    const stored = await store.readAsset(assetId);
    const meta = await sharp(stored!.buffer).metadata();
    expect(meta.format).toBe("png");
    expect(meta.width).toBe(1200);
    expect(meta.height).toBe(1600);
  });

  it("模式二（flatlay_ai）：无真人模特生成静物框架并按视角精准绑定平铺图；接入虚拟角色后切换试穿 Prompt", async () => {
    const saved = await saveDetailProject(store, user, {
      name: "纯平铺 AI 策划项目",
      mode: "autonomous",
      productionMode: "flatlay_ai",
      renderMode: "layered",
      platformPreset: "taobao",
      outputTypes: ["detail_page"],
      outputRatios: { detail_page: "3:4", main_image: "1:1" },
      flatlayAssets: {
        front: [flatFront],
        back: [flatBack],
        side: [flatSide],
        detail: [flatDetail],
      },
      assets: {
        product: [],
        person: [],
        brand: [],
        scene: [],
        templates: [],
      },
      product: {
        name: "桑蚕丝衬衫",
        category: "衬衫",
        primaryColor: "本白",
        material: "100% 桑蚕丝",
        sellingPoints: ["轻盈顺滑"],
        truthFields: [],
      },
      brand: { name: "XUTI", tone: "极简画册", intro: "", story: "" },
      person: { name: "", identityNotes: "", measurements: [] },
      scene: { name: "", preset: "自然窗光", notes: "" },
      modules: [],
    });

    // cleanProject 自动将四槽位平铺图汇总至 assets.product
    expect(saved.assets.product).toEqual([
      flatFront,
      flatBack,
      flatSide,
      flatDetail,
    ]);

    const plan = planDetailProject(saved);
    const ids = plan.modules.map((m: any) => m.id);
    expect(ids).toContain("DP-04A");
    expect(ids).toContain("DP-04B");
    expect(ids).not.toContain("DP-06C");

    const detailMod = plan.modules.find((m: any) => m.id === "DP-04A");
    const backSideMod = plan.modules.find((m: any) => m.id === "DP-04B");
    expect(detailMod.asset_bindings.product_asset_ids[0]).toBe(flatDetail);
    expect(backSideMod.asset_bindings.product_asset_ids.slice(0, 2)).toEqual([
      flatBack,
      flatSide,
    ]);

    const stillLifeCompiled = compileDetailPrompts({
      ...saved,
      modules: plan.modules,
    });
    expect(stillLifeCompiled.valid).toBe(true);
    const stillHero = stillLifeCompiled.units.find(
      (u: any) => u.moduleId === "DP-01",
    );
    expect(stillHero.positive_prompt).toContain("模式二：多视角实拍平铺图纯 AI 策划大片");
    expect(stillHero.positive_prompt).toContain("无真人模特高级静物/立体陈列大片");
    expect(stillHero.negative_prompt).toContain("严禁在静物陈列画面中凭空出现真人模特");

    // 绑定工作台角色库虚拟模特后，切换为虚拟试穿指令
    const withVirtualModel = {
      ...saved,
      assets: { ...saved.assets, person: [personPhoto1] },
      person: { name: "林清", identityNotes: "知性模特", measurements: [] },
    };
    const modelPlan = planDetailProject(withVirtualModel);
    const virtualCompiled = compileDetailPrompts({
      ...withVirtualModel,
      modules: modelPlan.modules,
    });
    expect(virtualCompiled.valid).toBe(true);
    const virtualHero = virtualCompiled.units.find(
      (u: any) => u.moduleId === "DP-01",
    );
    expect(virtualHero.positive_prompt).toContain("虚拟试穿到已绑定数字人模特身上");
  });
});
