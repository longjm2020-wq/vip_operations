import { readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Context } from "../../apps/api/src/core.js";
import type { Tx } from "../../packages/database/src/index.js";
import { installAiManagementSchema } from "../fixtures/ai-management-schema.js";

const fixture = vi.hoisted(() => ({ db: null as PGlite | null }));
vi.mock("../../packages/database/src/index.js", async (original) => {
  const real =
    await original<typeof import("../../packages/database/src/index.js")>();
  const wrap = (db: Pick<PGlite, "query">) => ({
    $queryRawUnsafe: async (sql: string, ...args: unknown[]) =>
      sql.includes("pg_advisory_xact_lock")
        ? []
        : (await db.query(sql, args)).rows,
    $executeRawUnsafe: async (sql: string, ...args: unknown[]) =>
      (await db.query(sql, args)).affectedRows || 0,
  });
  return {
    ...real,
    db: {
      $queryRawUnsafe: (sql: string, ...args: unknown[]) =>
        wrap(fixture.db!).$queryRawUnsafe(sql, ...args),
      $executeRawUnsafe: (sql: string, ...args: unknown[]) =>
        wrap(fixture.db!).$executeRawUnsafe(sql, ...args),
      $transaction: (fn: (tx: Tx) => Promise<unknown>) =>
        fixture.db!.transaction((tx) => fn(wrap(tx) as unknown as Tx)),
    },
  };
});

import {
  classifySanbaoVideoFamily,
  filterSanbaoVideoModel,
  sanbaoOrigin,
  supportsSanbaoRealFace,
} from "../../packages/contracts/src/sanbao.js";
import {
  normalizeSanbaoCatalog,
  readSanbao,
  readSanbaoRuntimeModels,
  sanbaoConnection,
  sanbaoReady,
  saveSanbao,
  syncSanbaoModels,
} from "../../apps/api/src/modules/workspace/sanbao-connection.js";
import { sanbaoCatalogSnapshot } from "../../apps/api/src/modules/workspace/sanbao-catalog.js";
import {
  pollVideo,
  selectVideoRoute,
  submitVideo,
  videoCatalog,
  videoRequestBody,
  // @ts-expect-error JavaScript video provider module
} from "../../packages/aigc-engine/vendor/cloud/video-providers.mjs";
import { aigcModelManagement } from "../../packages/aigc-engine/model-management.mjs";

const key = "sk_sanbao_fixture_key_not_real";
const admin = (): Context => ({
  actor: {
    id: "7",
    username: "admin",
    displayName: "Admin",
    permissions: ["analytics.manage"],
    roleCodes: ["SUPER_ADMIN"],
  },
  requestId: randomUUID(),
  key: randomUUID(),
});
const error = (code: string) => ({ response: { error: { code } } });
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

describe("三宝影像工坊 (sanbaobeauty.com) 接入与筛选规则", () => {
  beforeAll(async () => {
    fixture.db = new PGlite();
    await fixture.db.exec(`
      CREATE TABLE users(id bigint PRIMARY KEY);
      INSERT INTO users VALUES(7);
      CREATE TABLE idempotency_records(id bigserial,actor_id bigint,operation text,idempotency_key text,request_hash text,response_status int,response_body jsonb);
      CREATE TABLE audit_logs(id bigserial,actor_id bigint,actor_label text,action text,entity_type text,entity_id text,request_id text,before_data jsonb,after_data jsonb,reason text);
    `);
    await installAiManagementSchema(fixture.db);
  }, 30000);

  beforeEach(async () => {
    vi.stubEnv("COMPASS_MAIL_KEY", "22".repeat(32));
    await fixture.db!.exec(
      "TRUNCATE idempotency_records, audit_logs; UPDATE sanbao_settings SET enabled=false, api_key_encrypted=NULL, verified_at=NULL, catalog_at=NULL, model_catalog='[]', account_info='{}', error_note='', version=0, updated_at=now()",
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  afterAll(async () => {
    await fixture.db?.close();
  });

  it("enforces strict video family, real-face support, and <1 RMB/s per-second rules", () => {
    expect(classifySanbaoVideoFamily("sd2_5_official_real", "SD2.5-官转-过真人")).toBe("sd2.5");
    expect(classifySanbaoVideoFamily("sd2_9img_full", "SD2.0-9图满血")).toBe("sd2.0");
    expect(classifySanbaoVideoFamily("hailuo_h3_2k", "Hailuo-H3-2K")).toBe("hailuo-h3");
    expect(classifySanbaoVideoFamily("magi_2_1080p", "MAGI-2-1080P")).toBe("magi-2");
    expect(classifySanbaoVideoFamily("wan_30", "wan3.0-按秒")).toBe("wan3.0");
    expect(supportsSanbaoRealFace("SD2.0-9图满血", "支持9图，过真人")).toBe(true);
    expect(supportsSanbaoRealFace("Hailuo-H3-2K-线路2", "支持9图0视频3音频，2K。")).toBe(false);

    // 1. SD2.5 按秒计费，720p=14.4 积分 (¥1.44/s) 必须剔除，仅保留 480p=7.2 积分 (¥0.72/s)
    const sd25PerSec = filterSanbaoVideoModel({
      id: "sd2_5_official_real",
      name: "SD2.5-官转-过真人",
      type: "video",
      billing: "per_second",
      resolutions: ["480p", "720p"],
      durations: [4, 5, 10],
      ratios: ["16:9", "9:16"],
      max_images: 30,
      price_per_second_by_resolution_credits: { "480p": 7.2, "720p": 14.4 },
      description: "支持30图，能过真人",
    });
    expect(sd25PerSec?.resolutions).toEqual(["480p"]);
    expect(sd25PerSec?.priceByResolutionRmb).toEqual({ "480p": 0.72 });

    // 2. SD2.0 按秒计费全部高于或等于 1 元/秒时整体剔除
    expect(
      filterSanbaoVideoModel({
        id: "sd2_expensive",
        name: "SD2.0-贵价按秒",
        type: "video",
        billing: "per_second",
        resolutions: ["720p"],
        price_per_second_by_resolution_credits: { "720p": 10 },
        description: "过真人",
      }),
    ).toBeNull();

    // 3. SD2.5 按次计费、过真人，即使总价超过 1 元也可保留
    const sd25PerGen = filterSanbaoVideoModel({
      id: "sd2_5_once_720p_2",
      name: "SD2.5-按次-720P-2",
      type: "video",
      billing: "per_generation",
      resolutions: ["720p"],
      durations: [4, 15],
      ratios: ["16:9"],
      price_by_resolution_credits: { "720p": 85 },
      description: "原生过真人",
    });
    expect(sd25PerGen?.minPriceRmb).toBe(8.5);

    // 4. Hailuo-H3 未标注过真人被排除；标注过真人保留
    expect(
      filterSanbaoVideoModel({
        id: "hailuo_h3_2k_line2",
        name: "Hailuo-H3-2K-线路2",
        type: "video",
        billing: "per_generation",
        resolutions: ["2k"],
        price_by_resolution_credits: { "2k": 23 },
        description: "支持9图0视频3音频，2K。",
      }),
    ).toBeNull();

    // 5. 图片模型和其他未要求系列排除
    expect(
      filterSanbaoVideoModel({
        id: "gpt-image2",
        name: "gpt-image2",
        type: "image",
        billing: "per_generation",
        resolutions: ["1K"],
        price_by_resolution_credits: { "1K": 1 },
        description: "图片生成",
      }),
    ).toBeNull();
  });

  it("verifies built-in snapshot satisfies all screening rules", () => {
    expect(sanbaoCatalogSnapshot.length).toBeGreaterThanOrEqual(35);
    for (const m of sanbaoCatalogSnapshot) {
      expect(m.realFace).toBe(true);
      if ((m.family === "sd2.0" || m.family === "sd2.5") && m.billing === "per_second") {
        expect(m.resolutions.length).toBeGreaterThan(0);
        for (const r of m.resolutions) {
          expect(m.priceByResolutionRmb[r]).toBeLessThan(1);
        }
      }
    }
  });

  it("saves encrypted credentials, blocks leaks/conflicts, and syncs live catalog and credits", async () => {
    const saved = await saveSanbao(admin(), {
      version: 0,
      enabled: true,
      apiKey: key,
    });
    expect(saved).toMatchObject({
      version: 1,
      enabled: true,
      apiKeyConfigured: true,
      verifiedAt: null,
    });
    expect(JSON.stringify(saved)).not.toContain(key);
    await expect(
      saveSanbao(admin(), { version: 0, enabled: true }),
    ).rejects.toMatchObject(error("VERSION_CONFLICT"));

    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string | URL, init?: RequestInit) => {
        expect(new Headers(init?.headers).get("authorization")).toBe("Bearer " + key);
        const target = String(url);
        if (target === sanbaoOrigin + "/openapi/v1/models") {
          return json({
            data: [
              {
                id: "sd_25_miao",
                name: "SD 2.5-按秒-全参",
                type: "video",
                billing: "per_second",
                resolutions: ["480p", "720p"],
                durations: [4, 5, 10],
                ratios: ["16:9", "9:16"],
                max_images: 30,
                price_per_second_by_resolution_credits: { "480p": 2.8, "720p": 4 },
                description: "支持30图，过真人",
              },
              {
                id: "wan_30",
                name: "wan3.0-按秒",
                type: "video",
                billing: "per_second",
                resolutions: ["720p", "1080p"],
                durations: [5, 10],
                ratios: ["16:9", "9:16"],
                max_images: 10,
                price_per_second_by_resolution_credits: { "720p": 3, "1080p": 3.6 },
                description: "支持10图，过真人",
              },
              {
                id: "gpt-image2",
                name: "gpt-image2",
                type: "image",
                billing: "per_generation",
              },
            ],
          });
        }
        if (target === sanbaoOrigin + "/openapi/v1/me") {
          return json({ data: { credits: 1250 } });
        }
        throw Error("unexpected url " + target);
      }),
    );

    const synced = await syncSanbaoModels(admin());
    expect(synced.verifiedAt).toBeTruthy();
    expect(synced.accountCredits).toBe(1250);
    expect(synced.models.map((m) => m.model)).toEqual(["sd_25_miao", "wan_30"]);
    expect(sanbaoReady(await sanbaoConnection())).toBe(true);
    expect(readSanbaoRuntimeModels(await sanbaoConnection())).toHaveLength(2);
    expect((await readSanbao(admin())).accountCredits).toBe(1250);

    expect(
      normalizeSanbaoCatalog({ data: [{ id: "bad", type: "video", billing: "per_generation" }] }),
    ).toEqual([]);
    expect(await readFile("packages/database/migrations/138_sanbao_connection.sql", "utf8")).toContain(
      "CREATE TABLE IF NOT EXISTS public.sanbao_settings",
    );
  });

  it("uploads data-URL reference images, creates task, and polls Sanbao video receipts", async () => {
    const cfg = {
      videoSecrets: { SANBAO_API_KEY: key },
      sanbaoModels: sanbaoCatalogSnapshot.slice(0, 3),
      enabledVideoProviders: ["sanbao"],
      defaultVideoSelection: {
        providerId: "sanbao",
        modelId: sanbaoCatalogSnapshot[0].model,
      },
    };
    const cat = videoCatalog(cfg);
    expect(cat.map((p: any) => p.id)).toEqual(["sanbao"]);
    expect(cat[0].configured).toBe(true);
    expect(cat[0].models).toHaveLength(3);

    const route = selectVideoRoute(cfg, {
      providerId: "sanbao",
      modelId: sanbaoCatalogSnapshot[0].model,
      resolution: sanbaoCatalogSnapshot[0].resolutions[0],
    });
    const body = videoRequestBody(route, {
      prompt: "模特展示服装动态",
      duration: sanbaoCatalogSnapshot[0].durations[0],
      aspectRatio: sanbaoCatalogSnapshot[0].ratios[0],
      referenceImages: ["https://cdn.example.test/a.png", "https://cdn.example.test/b.png"],
    });
    expect(body).toMatchObject({
      model: sanbaoCatalogSnapshot[0].model,
      ratio: sanbaoCatalogSnapshot[0].ratios[0],
      concurrency: 1,
      reference: "all",
    });

    const managed = aigcModelManagement(cfg, undefined).find((r) => r.id === "aigc_video")!;
    expect(managed.choices.some((c) => c.value.startsWith("sanbao|"))).toBe(true);

    const receipts: Array<{
      feature: unknown;
      host: unknown;
      model: unknown;
      payload: unknown;
    }> = [];
    const pollCfg = {
      ...cfg,
      recordAiReceipt: async (
        feature: unknown,
        host: unknown,
        model: unknown,
        payload: unknown,
      ) => {
        receipts.push({ feature, host, model, payload });
      },
    };
    const spy = vi.fn(async (url: string | URL, init?: RequestInit) => {
      const target = String(url);
      if (target.startsWith(sanbaoOrigin + "/openapi/v1/uploads/raw")) {
        expect(new Headers(init?.headers).get("content-type")).toBe("image/png");
        return json({ file: { url: "https://sanbaobeauty.com/uploads/uploaded-1.png" } });
      }
      if (target === sanbaoOrigin + "/openapi/v1/videos") {
        const sent = JSON.parse(String(init?.body));
        expect(sent.images[0]).toBe("https://sanbaobeauty.com/uploads/uploaded-1.png");
        return json({ data: { id: "task_sanbao_001" } });
      }
      if (target === sanbaoOrigin + "/openapi/v1/videos/task_sanbao_001") {
        return json({
          data: {
            id: "task_sanbao_001",
            status: "succeeded",
            cost: 28,
            video_url: "https://cdn.sanbaobeauty.com/out.mp4",
          },
        });
      }
      throw Error("unexpected target " + target);
    });
    vi.stubGlobal("fetch", spy);

    const taskId = await submitVideo(pollCfg, route, {
      prompt: "展示细节",
      duration: sanbaoCatalogSnapshot[0].durations[0],
      aspectRatio: sanbaoCatalogSnapshot[0].ratios[0],
      referenceImages: [
        "data:image/png;base64," + Buffer.from([1, 2, 3, 4]).toString("base64"),
        "https://cdn.example.test/b.png",
      ],
    });
    expect(taskId).toBe("task_sanbao_001");

    const polled = await pollVideo(pollCfg, route, taskId);
    expect(polled).toEqual({
      pending: false,
      state: "success",
      url: "https://cdn.sanbaobeauty.com/out.mp4",
    });
    expect(receipts).toHaveLength(1);
    expect(receipts[0]).toMatchObject({
      feature: "aigc_video",
      host: "sanbaobeauty.com",
      model: sanbaoCatalogSnapshot[0].model,
      payload: {
        task_id: "task_sanbao_001",
        cost_rmb: 2.8,
        cost_currency: "CNY",
      },
    });
  });
});
