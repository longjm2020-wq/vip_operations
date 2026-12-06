import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import type { Context } from "../../apps/api/src/core.js";

const fixture = vi.hoisted(() => ({
  db: null as PGlite | null,
  savedBuffers: new Map<string, { name: string; mime: string; size: number }>(),
}));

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

vi.mock("../../apps/api/src/modules/workspace/agent-files.js", () => ({
  saveAgentFile: async (
    c: Context,
    name: string,
    mime: string,
    buffer: Buffer,
    _kind: string,
    _prompt: string,
    metadata: Record<string, unknown>,
  ) => {
    const id = randomUUID();
    await fixture.db!.query(
      `INSERT INTO public.personal_assistant_files(id, user_id, name, mime, metadata)
       VALUES ($1::uuid, $2::bigint, $3, $4, $5::jsonb)`,
      [id, c.actor.id, name, mime, JSON.stringify(metadata)],
    );
    fixture.savedBuffers.set(id, { name, mime, size: buffer.length });
    return { id, name, mime };
  },
}));

import {
  listTeamGrantedCreativeOverview,
  mergeCreativeAssetBundles,
  resolveEmployeeCreativeAssets,
  resolveExplicitCreativeAssets,
} from "../../apps/api/src/modules/workspace/assistant-creative-assets.js";

const ctx = (id: string): Context => ({
  actor: {
    id,
    username: "owner",
    displayName: "Owner",
    permissions: ["aigc.use", "product.read"],
  },
  requestId: randomUUID(),
});

const ownerA = ctx("1");
const ownerB = ctx("2");
const empVideo = randomUUID();
const empDesign = randomUUID();
const empForeign = randomUUID();

beforeAll(async () => {
  fixture.db = new PGlite();
  await fixture.db.exec(`
    CREATE TABLE public.users(id bigint PRIMARY KEY);
    CREATE TABLE public.personal_assistant_employees(
      id uuid PRIMARY KEY,
      user_id bigint REFERENCES public.users(id),
      archived boolean NOT NULL DEFAULT false,
      UNIQUE (id, user_id)
    );
    CREATE TABLE public.aigc_blobs(
      id text PRIMARY KEY,
      object_key text,
      content bytea
    );
    CREATE TABLE public.personal_assistant_files(
      id uuid PRIMARY KEY,
      user_id bigint NOT NULL,
      name text NOT NULL,
      mime text NOT NULL,
      metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
      created_at timestamptz NOT NULL DEFAULT now()
    );
    INSERT INTO public.users(id) VALUES (1), (2);
  `);
  await fixture.db.exec(
    await readFile(
      "packages/database/migrations/129_commerce_bailian_voices.sql",
      "utf8",
    ),
  );
  await fixture.db.exec(
    await readFile(
      "packages/database/migrations/135_digital_human_characters.sql",
      "utf8",
    ),
  );
  await fixture.db.exec(
    await readFile(
      "packages/database/migrations/142_aigc_creative_asset_grants.sql",
      "utf8",
    ),
  );
  await fixture.db.query(
    "INSERT INTO public.personal_assistant_employees(id, user_id) VALUES ($1, 1), ($2, 1), ($3, 2)",
    [empVideo, empDesign, empForeign],
  );
}, 30000);

beforeEach(async () => {
  fixture.savedBuffers.clear();
  await fixture.db!.exec(`
    TRUNCATE public.digital_human_characters,
             public.aigc_creative_assets,
             public.commerce_bailian_voices,
             public.aigc_blobs,
             public.personal_assistant_files CASCADE;
    UPDATE public.personal_assistant_employees SET archived = false;
  `);
});

afterAll(async () => {
  await fixture.db?.close();
});

it("resolves granted characters, cloned voices and creative assets with idempotent image bridging", async () => {
  const faceBlobId = randomUUID();
  const frontBlobId = randomUUID();
  const garmentBlobId = randomUUID();
  const pngBytes = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3, 4]);

  await fixture.db!.query(
    `INSERT INTO public.aigc_blobs(id, content) VALUES ($1, $4), ($2, $4), ($3, $4)`,
    [faceBlobId, frontBlobId, garmentBlobId, pngBytes],
  );

  const charId = randomUUID();
  await fixture.db!.query(
    `INSERT INTO public.digital_human_characters
     (id, user_id, name, persona, face_asset_id, front_asset_id, voice_name, authorized)
     VALUES ($1::uuid, 1, '序缇模特', '身高172cm，新中式御姐', $2::uuid, $3::uuid, '范范的声音1', true)`,
    [charId, faceBlobId, frontBlobId],
  );
  await fixture.db!.query(
    `INSERT INTO public.digital_human_character_grants(user_id, character_id, employee_id)
     VALUES (1, $1::uuid, $2::uuid)`,
    [charId, empVideo],
  );

  const voiceId = randomUUID();
  await fixture.db!.query(
    `INSERT INTO public.commerce_bailian_voices
     (id, user_id, request_id, request_hash, workspace_id, provider_prefix, model, name, status, consent_version)
     VALUES ($1::uuid, 1, $2::uuid, 'hash-1', 'ws-1', 'abc1234567', 'cosyvoice-v3.5-plus', '范范的声音1', 'ready', 'bailian-voice-v1')`,
    [voiceId, randomUUID()],
  );
  await fixture.db!.query(
    `INSERT INTO public.commerce_bailian_voice_grants(user_id, voice_id, employee_id)
     VALUES (1, $1::uuid, $2::uuid)`,
    [voiceId, empVideo],
  );

  const garmentId = randomUUID();
  const sceneId = randomUUID();
  await fixture.db!.query(
    `INSERT INTO public.aigc_creative_assets
     (id, user_id, kind, name, description, tags, image_asset_id)
     VALUES
       ($1::uuid, 1, 'garment', '序缇黑金提花立领外套', '重工提花短外套，暗金暗纹', ARRAY['新中式','提花'], $3::uuid),
       ($2::uuid, 1, 'scene', '法式灰泥影棚背景', '柔光漫反射灰泥质感背景', ARRAY['棚拍'], NULL)`,
    [garmentId, sceneId, garmentBlobId],
  );
  await fixture.db!.query(
    `INSERT INTO public.aigc_creative_asset_grants(user_id, asset_id, employee_id)
     VALUES (1, $1::uuid, $3::uuid), (1, $2::uuid, $3::uuid)`,
    [garmentId, sceneId, empVideo],
  );

  // 第一次检索：桥接 3 张参考图（面部、正面、外套）并带上克隆音色
  const firstRun = await resolveEmployeeCreativeAssets(
    ownerA,
    empVideo,
    "用序缇模特穿提花外套在棚拍里录一段口播",
  );
  expect(firstRun.characters).toHaveLength(1);
  expect(firstRun.characters[0].name).toBe("序缇模特");
  expect(firstRun.characters[0].views.face).toBeTruthy();
  expect(firstRun.characters[0].views.front).toBeTruthy();
  expect(firstRun.voices).toEqual([
    {
      id: voiceId,
      name: "范范的声音1",
      model: "cosyvoice-v3.5-plus",
      status: "ready",
    },
  ]);
  expect(firstRun.assets).toHaveLength(2);
  expect(firstRun.assets[0].name).toBe("序缇黑金提花立领外套");
  expect(firstRun.assets[0].fileId).toBeTruthy();
  expect(firstRun.referenceFileIds).toHaveLength(3);
  expect(fixture.savedBuffers.size).toBe(3);

  // 第二次检索：完全幂等复用已有 personal_assistant_files 的 fileId，不重复写入
  const secondRun = await resolveEmployeeCreativeAssets(
    ownerA,
    empVideo,
    "再次生成序缇模特提花外套海报",
  );
  expect(secondRun.referenceFileIds).toEqual(firstRun.referenceFileIds);
  expect(fixture.savedBuffers.size).toBe(3);

  // 未被授权的同账号员工与跨账号员工均看不到任何资产
  const ungranted = await resolveEmployeeCreativeAssets(
    ownerA,
    empDesign,
    "序缇模特",
  );
  expect(ungranted.characters).toHaveLength(0);
  expect(ungranted.voices).toHaveLength(0);
  expect(ungranted.assets).toHaveLength(0);

  const foreign = await resolveEmployeeCreativeAssets(
    ownerB,
    empForeign,
    "序缇模特",
  );
  expect(foreign.characters).toHaveLength(0);
  expect(foreign.voices).toHaveLength(0);
  expect(foreign.assets).toHaveLength(0);

  // 规划摘要正确汇总角色视图数、音色与素材
  const overview = await listTeamGrantedCreativeOverview("1", [
    empVideo,
    empDesign,
  ]);
  expect(overview.characters).toEqual([
    {
      name: "序缇模特",
      persona: "身高172cm，新中式御姐",
      voiceName: "范范的声音1",
      viewCount: 2,
    },
  ]);
  expect(overview.voices).toEqual([
    {
      name: "范范的声音1",
      model: "cosyvoice-v3.5-plus",
      status: "ready",
    },
  ]);
  expect(overview.assets).toHaveLength(2);

  // 员工归档后自动撤销所有访问权限
  await fixture.db!.query(
    "UPDATE public.personal_assistant_employees SET archived = true WHERE id = $1::uuid",
    [empVideo],
  );
  const afterArchive = await resolveEmployeeCreativeAssets(
    ownerA,
    empVideo,
    "序缇模特",
  );
  expect(afterArchive.characters).toHaveLength(0);
  expect(afterArchive.voices).toHaveLength(0);
  expect(afterArchive.assets).toHaveLength(0);

  // 用户发送前显式从创作资产库点选素材时，即便未事先授权也能按账号安全读取并幂等桥接参考图
  const explicit = await resolveExplicitCreativeAssets(ownerA, {
    characterIds: [charId],
    voiceIds: [voiceId],
    assetIds: [garmentId],
  });
  expect(explicit.characters).toHaveLength(1);
  expect(explicit.voices).toHaveLength(1);
  expect(explicit.assets).toHaveLength(1);
  expect(explicit.referenceFileIds).toEqual(firstRun.referenceFileIds);

  // 跨账号无法通过点选 ID 越权读取
  const crossAccountExplicit = await resolveExplicitCreativeAssets(ownerB, {
    characterIds: [charId],
    voiceIds: [voiceId],
    assetIds: [garmentId],
  });
  expect(crossAccountExplicit.characters).toHaveLength(0);
  expect(crossAccountExplicit.voices).toHaveLength(0);
  expect(crossAccountExplicit.assets).toHaveLength(0);

  // 合并点选资产与授权资产时自动去重且保留点选置顶顺序
  const merged = mergeCreativeAssetBundles(explicit, firstRun);
  expect(merged.characters).toHaveLength(1);
  expect(merged.voices).toHaveLength(1);
  expect(merged.assets).toHaveLength(2);
  expect(merged.assets[0].id).toBe(garmentId);
});
