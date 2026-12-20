import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Request, Response } from "express";
import { PGlite } from "@electric-sql/pglite";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Actor } from "../../apps/api/src/core.js";

const fixture = vi.hoisted(() => ({ db: null as PGlite | null }));

vi.mock("../../packages/database/src/index.js", () => {
  type Query = Pick<PGlite, "query">;
  function adapter(query: Query) {
    return {
      $queryRawUnsafe: async (sql: string, ...values: unknown[]) =>
        (await query.query(sql, values)).rows,
      $executeRawUnsafe: async (sql: string, ...values: unknown[]) =>
        (await query.query(sql, values)).affectedRows,
    };
  }
  const rows = (
    connection: ReturnType<typeof adapter>,
    sql: string,
    ...values: unknown[]
  ) => connection.$queryRawUnsafe(sql, ...values);
  return {
    db: {
      $queryRawUnsafe: (sql: string, ...values: unknown[]) =>
        adapter(fixture.db!).$queryRawUnsafe(sql, ...values),
      $executeRawUnsafe: (sql: string, ...values: unknown[]) =>
        adapter(fixture.db!).$executeRawUnsafe(sql, ...values),
      $transaction: (
        fn: (tx: ReturnType<typeof adapter>) => Promise<unknown>,
      ) => fixture.db!.transaction((tx) => fn(adapter(tx))),
    },
    rows,
    one: async (
      tx: ReturnType<typeof adapter>,
      sql: string,
      ...values: unknown[]
    ) => (await rows(tx, sql, ...values))[0],
  };
});

vi.mock("../../apps/api/src/modules/aigc/commerce-products.js", () => ({
  findCommerceProducts: async () => [],
  commerceProduct: async (_actor: Actor, id: string) => ({
    id,
    tableId: "t1",
    styleNo: "XFW19X32221L",
    name: "牦牛绒极简针织衫",
    facts: {
      colors: "本青",
      material: "100%牦牛绒",
      sellingPoints: "软糯保暖；高密精纺",
    },
    images: [{ id: "img-1", color: "本青", source: "mock-source" }],
  }),
  commerceProductImage: async () => ({
    type: "image/png",
    content: await sharp({
      create: { width: 32, height: 32, channels: 3, background: "#4f6272" },
    })
      .png()
      .toBuffer(),
  }),
}));

import {
  extractDetailKnowledge,
  handleDetailCommerce,
} from "../../apps/api/src/modules/aigc/detail-commerce.js";
import {
  compileDetailPrompts,
  saveDetailProject,
} from "../../packages/aigc-engine/vendor/cloud/detail-workspace.mjs";
import { CloudStore } from "../../packages/aigc-engine/vendor/cloud/store.mjs";
import type { Studio } from "../../packages/aigc-engine/index.mjs";

const ownerActor: Actor = {
  id: "1",
  username: "owner",
  displayName: "测试主账号",
  permissions: ["product.read", "product.update", "aigc.use"],
  roleCodes: ["OPERATOR"],
};

const superAdminId = "9";

/** 构造模拟 Express Request / Response 并采集响应状态码与 JSON 数据 */
async function invokeHandler(
  studio: Studio,
  actor: Actor,
  method: string,
  suffix: string,
  options?: { query?: Record<string, string>; body?: unknown },
) {
  let statusCode = 200;
  let payload: unknown;
  const req = {
    method,
    query: options?.query || {},
  } as unknown as Request;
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
    async () => options?.body ?? {},
  );
  return { handled, statusCode, payload: payload as Record<string, any> };
}

describe("电商详情页与工作台创作资产库及知识库打通", () => {
  let tempDir = "";
  let store: CloudStore;
  let studio: Studio;
  let projectId = "";
  let characterId = "";
  let sceneId = "";
  let garmentId = "";
  let propId = "";
  let ownNoteId = "";
  let secretNoteId = "";

  beforeAll(async () => {
    fixture.db = new PGlite();
    await fixture.db.exec(`
      CREATE TABLE public.users (
        id bigint PRIMARY KEY,
        username text NOT NULL,
        display_name text NOT NULL DEFAULT '',
        status text NOT NULL DEFAULT 'ACTIVE'
      );
      CREATE TABLE public.personal_assistant_employees (
        id uuid PRIMARY KEY,
        user_id bigint REFERENCES public.users(id),
        archived boolean DEFAULT false,
        UNIQUE (id, user_id)
      );
      CREATE TABLE public.commerce_bailian_voices (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id bigint NOT NULL REFERENCES public.users(id)
      );
      INSERT INTO public.users (id, username, display_name, status) VALUES
        (1, 'owner', '测试主账号', 'ACTIVE'),
        (9, 'super', '超级管理员', 'ACTIVE');
    `);
    await fixture.db.exec(
      await readFile("packages/database/migrations/110_assistant_knowledge.sql", "utf8"),
    );
    await fixture.db.exec(
      await readFile("packages/database/migrations/112_assistant_knowledge_content_limit.sql", "utf8"),
    );
    await fixture.db.exec(
      await readFile("packages/database/migrations/141_assistant_knowledge_tags.sql", "utf8"),
    );
    await fixture.db.exec(
      await readFile("packages/database/migrations/146_assistant_knowledge_user_grants.sql", "utf8"),
    );
    await fixture.db.exec(
      await readFile("packages/database/migrations/135_digital_human_characters.sql", "utf8"),
    );
    await fixture.db.exec(
      await readFile("packages/database/migrations/142_aigc_creative_asset_grants.sql", "utf8"),
    );

    tempDir = await mkdtemp(path.join(tmpdir(), "xuti-detail-lib-"));
    store = new CloudStore({
      dataDir: tempDir,
      kernel: { sha256: "test", revisions: [] },
    });
    await store.init();
    studio = { store } as unknown as Studio;

    const samplePng = await sharp({
      create: { width: 24, height: 24, channels: 3, background: "#8e9aaf" },
    })
      .png()
      .toBuffer();

    const charFront = await store.putAsset({
      buffer: samplePng,
      name: "char-front.png",
      kind: "digital_human_front",
      mime: "image/png",
      ownerId: ownerActor.id,
      source: "upload",
    });
    const charFace = await store.putAsset({
      buffer: samplePng,
      name: "char-face.png",
      kind: "digital_human_face",
      mime: "image/png",
      ownerId: ownerActor.id,
      source: "upload",
    });
    const sceneImg = await store.putAsset({
      buffer: samplePng,
      name: "scene-studio.png",
      kind: "creative_asset_scene",
      mime: "image/png",
      ownerId: ownerActor.id,
      source: "upload",
    });
    const garmentImg = await store.putAsset({
      buffer: samplePng,
      name: "garment-knit.png",
      kind: "creative_asset_garment",
      mime: "image/png",
      ownerId: ownerActor.id,
      source: "upload",
    });
    const propImg = await store.putAsset({
      buffer: samplePng,
      name: "prop-bag.png",
      kind: "creative_asset_prop",
      mime: "image/png",
      ownerId: ownerActor.id,
      source: "upload",
    });

    characterId = randomUUID();
    sceneId = randomUUID();
    garmentId = randomUUID();
    propId = randomUUID();
    ownNoteId = randomUUID();
    secretNoteId = randomUUID();

    await fixture.db.query(
      `INSERT INTO public.digital_human_characters
         (id, user_id, name, persona, face_asset_id, front_asset_id, authorized, voice_name)
       VALUES ($1::uuid, 1, '林清', '知性松弛感都市女装模特', $2::uuid, $3::uuid, true, '清雅女声')`,
      [characterId, charFace.path, charFront.path],
    );

    await fixture.db.query(
      `INSERT INTO public.aigc_creative_assets
         (id, user_id, kind, name, description, tags, image_asset_id)
       VALUES
         ($1::uuid, 1, 'scene', '暖调侘寂棚拍', '柔光水泥墙与亚麻窗帘，适合秋冬针织', ARRAY['暖光','棚拍'], $4::uuid),
         ($2::uuid, 1, 'garment', '本青牦牛绒针织', '高领宽松版型', ARRAY['针织'], $5::uuid),
         ($3::uuid, 1, 'prop', '手工皮质托特包', '棕褐色复古配件', ARRAY['包袋'], $6::uuid)`,
      [sceneId, garmentId, propId, sceneImg.path, garmentImg.path, propImg.path],
    );

    await fixture.db.query(
      `INSERT INTO public.assistant_knowledge_notes
         (id, user_id, title, version, category, tags)
       VALUES ($1::uuid, 1, 'XUTI 品牌视觉与拍摄规范', 1, '品牌规范', ARRAY['品牌','视觉'])`,
      [ownNoteId],
    );
    await fixture.db.query(
      `INSERT INTO public.assistant_knowledge_revisions
         (user_id, note_id, version, title, content)
       VALUES (1, $1::uuid, 1, 'XUTI 品牌视觉与拍摄规范', $2)`,
      [
        ownNoteId,
        [
          "# XUTI 品牌规范",
          "品牌名称：XUTI 序缇",
          "品牌调性：克制极简、自然松弛",
          "品牌简介：专注东方天然纤维的通勤女装。",
          "## 品牌故事",
          "从青海高原甄选细支牦牛绒，保留原生态柔和肌理。",
          "## 核心卖点",
          "- 轻量保暖不扎肤",
          "- 立体落肩显瘦剪裁",
          "| 参数 | 数值 |",
          "| --- | --- |",
          "| 克重 | 260g/m2 |",
          "| 工艺 | 高密精纺 |",
        ].join("\n"),
      ],
    );

    // 超级管理员保密授权给账号 1 的笔记（严禁在详情页列表或导入中暴露正文）
    await fixture.db.query(
      `INSERT INTO public.assistant_knowledge_notes
         (id, user_id, title, version, category, tags)
       VALUES ($1::uuid, $2::bigint, '内部保密供应链定价', 1, '内部机密', ARRAY['机密'])`,
      [secretNoteId, superAdminId],
    );
    await fixture.db.query(
      `INSERT INTO public.assistant_knowledge_revisions
         (user_id, note_id, version, title, content)
       VALUES ($1::bigint, $2::uuid, 1, '内部保密供应链定价', '绝密出厂成本 88 元')`,
      [superAdminId, secretNoteId],
    );
    await fixture.db.query(
      `INSERT INTO public.assistant_knowledge_user_grants
         (owner_user_id, note_id, grantee_user_id, granted_by)
       VALUES ($1::bigint, $2::uuid, 1, $1::bigint)`,
      [superAdminId, secretNoteId],
    );

    const saved = await saveDetailProject(
      store,
      { id: ownerActor.id, username: "owner", displayName: "测试主账号", role: "operator" },
      {
        name: "未命名电商项目",
        mode: "autonomous",
        renderMode: "layered",
        platformPreset: "taobao",
        outputTypes: ["detail_page"],
        outputRatios: { detail_page: "3:4", main_image: "1:1" },
        assets: { product: [], person: [], brand: [], scene: [], templates: [] },
        product: { name: "", category: "", primaryColor: "", material: "", sellingPoints: [], truthFields: [] },
        brand: { name: "", intro: "", story: "", tone: "" },
        person: { name: "", identityNotes: "", measurements: [] },
        scene: { name: "", preset: "智能适配", notes: "" },
        modules: [
          {
            id: "DP-06A",
            name: "全景正面",
            type: "model",
            enabled: false,
            autoDisabled: true,
            content: { headline: "", subheadline: "", body: "" },
            asset_bindings: { brand_asset_ids: [], person_asset_ids: [], product_asset_ids: [], scene_asset_ids: [] },
          },
        ],
      },
    );
    projectId = saved.id;
  }, 30_000);

  afterAll(async () => {
    await fixture.db?.close();
    if (tempDir) await rm(tempDir, { recursive: true, force: true });
  });

  it("extractDetailKnowledge 正确提取品牌资料、卖点与实测参数表", () => {
    const parsed = extractDetailKnowledge(
      "品牌手册",
      [
        "品牌名称：XUTI 序缇",
        "品牌调性：温柔克制",
        "## 核心卖点",
        "- **天然亲肤** 不刺激",
        "- 可机洗抗起球",
        "## 实测参数",
        "| 面料成分 | 100% 牦牛绒 |",
        "| 产地 | 青海 |",
      ].join("\n"),
    );
    expect(parsed.brandName).toBe("XUTI 序缇");
    expect(parsed.brandTone).toBe("温柔克制");
    expect(parsed.sellingPoints).toEqual(["天然亲肤 不刺激", "可机洗抗起球"]);
    expect(parsed.truthFields).toEqual([
      { name: "面料成分", value: "100% 牦牛绒" },
      { name: "产地", value: "青海" },
    ]);
  });

  it("compileDetailPrompts 将知识库挂载的 assetDocuments 安全注入 prompt 并限制长度", () => {
    const longText = "高原天然纤维".repeat(300);
    const compiled = compileDetailPrompts({
      id: "p-doc",
      ownerId: "1",
      name: "测试",
      mode: "autonomous",
      renderMode: "layered",
      outputTypes: ["detail_page"],
      outputRatios: { detail_page: "3:4", main_image: "1:1" },
      assets: { product: ["a1", "a2"], person: [], brand: [], scene: [] },
      product: { name: "针织衫", sellingPoints: [] },
      assetDocuments: {
        brand: [{ name: "[知识库] 品牌规范", text: longText }],
        product: [],
        scene: [],
        person: [],
      },
      modules: [
        {
          id: "DP-01",
          name: "首屏开篇",
          type: "hero",
          enabled: true,
          content: { headline: "首屏" },
        },
      ],
    });
    const prompt = compiled.units[0].positive_prompt;
    expect(prompt).toContain("参考知识库与资料摘要");
    expect(prompt).toContain("[知识库] 品牌规范");
    expect(prompt.length).toBeLessThan(2000);
  });

  it("GET /detail-projects/libraries 聚合角色/场景/服饰/道具/本人知识库且隔离保密授权笔记", async () => {
    const res = await invokeHandler(
      studio,
      ownerActor,
      "GET",
      "/detail-projects/libraries",
    );
    expect(res.handled).toBe(true);
    expect(res.statusCode).toBe(200);
    expect(res.payload.characters).toHaveLength(1);
    expect(res.payload.characters[0].views).toHaveLength(2);
    expect(res.payload.scenes).toHaveLength(1);
    expect(res.payload.garments).toHaveLength(1);
    expect(res.payload.props).toHaveLength(1);
    expect(res.payload.knowledgeAvailable).toBe(true);
    expect(res.payload.knowledgeNotes.map((n: any) => n.id)).toEqual([ownNoteId]);
    expect(JSON.stringify(res.payload)).not.toContain("绝密出厂成本");
  });

  it("导入角色会独立拷贝视图资产、回填人设并自动解锁被禁用的模特模块", async () => {
    const res = await invokeHandler(
      studio,
      ownerActor,
      "POST",
      `/detail-projects/${projectId}/import-library`,
      {
        body: { source: "character", characterId, mode: "replace" },
      },
    );
    expect(res.statusCode).toBe(200);
    expect(res.payload.summary.importedImages).toBe(2);
    expect(res.payload.summary.unlockedModules).toBe(1);
    expect(res.payload.project.person.name).toBe("林清");
    expect(res.payload.project.person.identityNotes).toBe("知性松弛感都市女装模特");
    expect(res.payload.project.assets.person).toHaveLength(2);
    const mod = res.payload.project.modules.find((m: any) => m.id === "DP-06A");
    expect(mod.enabled).toBe(true);
    expect(mod.autoDisabled).toBe(false);
    // 确认独立拷贝而非引用原库 ID
    const originalAssetIds = new Set(
      (await fixture.db!.query(
        "SELECT face_asset_id, front_asset_id FROM public.digital_human_characters WHERE id=$1::uuid",
        [characterId],
      )).rows.flatMap((r: any) => [r.face_asset_id, r.front_asset_id]),
    );
    for (const id of res.payload.project.assets.person) {
      expect(originalAssetIds.has(id)).toBe(false);
    }
  });

  it("导入场景素材回填场景名与说明并独立拷贝图片", async () => {
    const res = await invokeHandler(
      studio,
      ownerActor,
      "POST",
      `/detail-projects/${projectId}/import-library`,
      {
        body: { source: "creative_asset", assetId: sceneId, targetKind: "scene" },
      },
    );
    expect(res.statusCode).toBe(200);
    expect(res.payload.summary.importedImages).toBe(1);
    expect(res.payload.project.scene.name).toBe("暖调侘寂棚拍");
    expect(res.payload.project.scene.notes).toContain("柔光水泥墙");
    expect(res.payload.project.scene.notes).toContain("暖光");
    expect(res.payload.project.assets.scene).toHaveLength(1);
  });

  it("导入本人知识库笔记可回填品牌/卖点/参数，且严格拒绝导入保密授权笔记", async () => {
    const okRes = await invokeHandler(
      studio,
      ownerActor,
      "POST",
      `/detail-projects/${projectId}/import-library`,
      {
        body: {
          source: "knowledge",
          noteId: ownNoteId,
          targetKind: "brand",
          applyExtracted: true,
        },
      },
    );
    expect(okRes.statusCode).toBe(200);
    expect(okRes.payload.project.brand.name).toBe("XUTI 序缇");
    expect(okRes.payload.project.brand.tone).toBe("克制极简、自然松弛");
    expect(okRes.payload.project.brand.story).toContain("青海高原");
    expect(okRes.payload.project.product.sellingPoints).toEqual([
      "轻量保暖不扎肤",
      "立体落肩显瘦剪裁",
    ]);
    expect(okRes.payload.project.product.truthFields).toEqual(
      expect.arrayContaining([
        { name: "克重", value: "260g/m2" },
        { name: "工艺", value: "高密精纺" },
      ]),
    );
    expect(okRes.payload.project.assetDocuments.brand).toHaveLength(1);
    expect(okRes.payload.project.linkedLibraries.knowledgeNotes[0].id).toBe(ownNoteId);

    // 越权尝试导入保密授权笔记应抛出 403 CONFIDENTIAL_SHARED_NOTE
    await expect(
      invokeHandler(
        studio,
        ownerActor,
        "POST",
        `/detail-projects/${projectId}/import-library`,
        {
          body: { source: "knowledge", noteId: secretNoteId, targetKind: "brand" },
        },
      ),
    ).rejects.toMatchObject({ status: 403 });
  });

  it("import-product 自动将默认项目名称更新为商品名称，sync-to-vault 可反向沉淀素材", async () => {
    const importRes = await invokeHandler(
      studio,
      ownerActor,
      "POST",
      `/detail-projects/${projectId}/import-product`,
      {
        body: { productId: "1001" },
      },
    );
    expect(importRes.statusCode).toBe(200);
    expect(importRes.payload.name).toBe("牦牛绒极简针织衫 · 详情页");
    const productAssetId = importRes.payload.assets.product[0];

    const syncRes = await invokeHandler(
      studio,
      ownerActor,
      "POST",
      `/detail-projects/${projectId}/sync-to-vault`,
      {
        body: {
          kind: "scene",
          assetId: productAssetId,
          name: "详情页沉淀暖调场景",
          description: "从详情页回存",
          tags: ["暖调", "针织"],
        },
      },
    );
    expect(syncRes.statusCode).toBe(201);
    expect(syncRes.payload.asset.name).toBe("详情页沉淀暖调场景");

    const libRes = await invokeHandler(
      studio,
      ownerActor,
      "GET",
      "/detail-projects/libraries",
      { query: { q: "详情页沉淀" } },
    );
    expect(libRes.payload.scenes).toHaveLength(1);
    expect(libRes.payload.scenes[0].name).toBe("详情页沉淀暖调场景");
  });
});
