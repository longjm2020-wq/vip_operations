import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import sharp from "sharp";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  compileDetailPrompts,
  planDetailProject,
  saveDetailProject,
} from "../../packages/aigc-engine/vendor/cloud/detail-workspace.mjs";
import { isMainImageModule } from "../../packages/aigc-engine/vendor/shared/detail-main-images.mjs";
import { CloudStore } from "../../packages/aigc-engine/vendor/cloud/store.mjs";

const user = {
  id: "1",
  username: "color-plan-tester",
  displayName: "分色测试员",
  role: "operator",
};

describe("电商详情页按商品档案标准颜色分色出图与防串色锁图", () => {
  let tempDir = "";
  let store: CloudStore;
  let blackAsset = "";
  let redAsset = "";
  let modelAsset = "";

  beforeEach(async () => {
    tempDir = await mkdtemp(path.join(tmpdir(), "xuti-detail-color-plan-"));
    store = new CloudStore({
      dataDir: tempDir,
      kernel: { sha256: "test", revisions: [] },
    });
    await store.init();
    const makePng = (bg: string) =>
      sharp({ create: { width: 64, height: 64, channels: 3, background: bg } })
        .png()
        .toBuffer();

    blackAsset = (
      await store.putAsset({
        buffer: await makePng("#111111"),
        name: "black.png",
        kind: "product",
        mime: "image/png",
        ownerId: user.id,
      })
    ).path;
    redAsset = (
      await store.putAsset({
        buffer: await makePng("#991b1b"),
        name: "red.png",
        kind: "product",
        mime: "image/png",
        ownerId: user.id,
      })
    ).path;
    modelAsset = (
      await store.putAsset({
        buffer: await makePng("#d6c7b8"),
        name: "model.png",
        kind: "person",
        mime: "image/png",
        ownerId: user.id,
      })
    ).path;
  });

  afterEach(async () => {
    if (tempDir) {
      await rm(tempDir, { recursive: true, force: true }).catch(() => {});
      tempDir = "";
    }
  });

  it("按 4 色配额精准生成指定数量主图/详情图并严格绑定单色参考图", async () => {
    const project = await saveDetailProject(store, user, {
      name: "XFW60X32392L 多色策划",
      mode: "autonomous",
      outputTypes: ["detail_page", "main_image"],
      mainImageCount: 8,
      assets: {
        product: [blackAsset, redAsset],
        person: [modelAsset],
        brand: [],
        scene: [],
        templates: [],
      },
      product: {
        name: "测试羊绒开衫",
        category: "针织开衫",
        primaryColor: "黑色 / 红色",
        material: "100%山羊绒",
        sellingPoints: ["软糯亲肤"],
        truthFields: [],
      },
      editorialConfig: {
        includeParseSheet: false,
        colorPlan: [
          { color: "黑色", mainCount: 5, detailCount: 4, assetIds: [blackAsset] },
          { color: "红色", mainCount: 3, detailCount: 3, assetIds: [redAsset] },
          { color: "米白色", mainCount: 0, detailCount: 0 },
          { color: "浅灰色", mainCount: 0, detailCount: 0 },
        ],
      },
      modules: [],
    });

    const plan = planDetailProject(project);
    const mains = plan.modules.filter(isMainImageModule);
    const details = plan.modules.filter((m: any) => !isMainImageModule(m));

    expect(mains).toHaveLength(8);
    expect(details).toHaveLength(7);
    expect(mains.filter((m: any) => m.targetColor === "黑色")).toHaveLength(5);
    expect(mains.filter((m: any) => m.targetColor === "红色")).toHaveLength(3);
    expect(details.filter((m: any) => m.targetColor === "黑色")).toHaveLength(4);
    expect(details.filter((m: any) => m.targetColor === "红色")).toHaveLength(3);
    expect(
      plan.modules.some((m: any) => ["米白色", "浅灰色"].includes(m.targetColor)),
    ).toBe(false);

    // 校验各色参考图绑定互不串图
    for (const mod of plan.modules) {
      if (mod.targetColor === "黑色") {
        expect(mod.asset_bindings.product_asset_ids).toEqual([blackAsset]);
      } else if (mod.targetColor === "红色") {
        expect(mod.asset_bindings.product_asset_ids).toEqual([redAsset]);
      }
    }

    // 校验编译出的防串色正负向提示词
    const compiled = compileDetailPrompts({ ...project, modules: plan.modules });
    const blackUnit = compiled.units.find((u: any) => u.targetColor === "黑色");
    const redUnit = compiled.units.find((u: any) => u.targetColor === "红色");

    expect(blackUnit.positive_prompt).toContain("严格锁色");
    expect(blackUnit.positive_prompt).toContain("黑色");
    expect(blackUnit.negative_prompt).toContain("红色");
    expect(blackUnit.negative_prompt).toContain("米白色");
    expect(blackUnit.negative_prompt).toContain("浅灰色");
    expect(blackUnit.bound_assets).toContain(blackAsset);
    expect(blackUnit.bound_assets).not.toContain(redAsset);

    expect(redUnit.positive_prompt).toContain("严格锁色");
    expect(redUnit.positive_prompt).toContain("红色");
    expect(redUnit.negative_prompt).toContain("黑色");
    expect(redUnit.bound_assets).toContain(redAsset);
    expect(redUnit.bound_assets).not.toContain(blackAsset);
  });

  it("修改配额归零可移除对应颜色模块，清空 colorPlan 平滑回退通用单款模式", async () => {
    const project = await saveDetailProject(store, user, {
      name: "配额变更测试",
      mode: "autonomous",
      outputTypes: ["detail_page", "main_image"],
      mainImageCount: 5,
      assets: {
        product: [blackAsset, redAsset],
        person: [modelAsset],
        brand: [],
        scene: [],
        templates: [],
      },
      product: {
        name: "测试羊绒开衫",
        category: "针织开衫",
        primaryColor: "黑色",
        material: "山羊绒",
        sellingPoints: [],
        truthFields: [],
      },
      editorialConfig: {
        colorPlan: [
          { color: "黑色", mainCount: 2, detailCount: 2, assetIds: [blackAsset] },
          { color: "红色", mainCount: 0, detailCount: 0, assetIds: [redAsset] },
        ],
      },
      modules: [],
    });

    const filteredPlan = planDetailProject(project);
    expect(filteredPlan.modules).toHaveLength(4);
    expect(filteredPlan.modules.every((m: any) => m.targetColor === "黑色")).toBe(true);

    // 清空 colorPlan 后平滑回退至原有单款规划
    const fallbackProject = {
      ...project,
      modules: [],
      editorialConfig: { ...project.editorialConfig, colorPlan: [] },
    };
    const fallbackPlan = planDetailProject(fallbackProject);
    expect(fallbackPlan.modules.some((m: any) => m.targetColor)).toBe(false);
    expect(fallbackPlan.modules.length).toBeGreaterThan(4);
  });
});
