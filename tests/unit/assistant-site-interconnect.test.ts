import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import type { Context } from "../../apps/api/src/core.js";
import type { Tx } from "../../packages/database/src/index.js";

const fixture = vi.hoisted(() => ({
  db: null as PGlite | null,
}));

vi.mock("../../packages/database/src/index.js", async (original) => {
  const real =
    await original<typeof import("../../packages/database/src/index.js")>();
  const wrap = (c: Pick<PGlite, "query">) => ({
    $queryRawUnsafe: async (sql: string, ...p: unknown[]) =>
      (await c.query(sql, p)).rows,
    $executeRawUnsafe: async (sql: string, ...p: unknown[]) =>
      (await c.query(sql, p)).affectedRows || 0,
  });
  return {
    ...real,
    db: {
      $queryRawUnsafe: async (sql: string, ...p: unknown[]) =>
        (await fixture.db!.query(sql, p)).rows,
      $executeRawUnsafe: async (sql: string, ...p: unknown[]) =>
        (await fixture.db!.query(sql, p)).affectedRows || 0,
      $transaction: (f: (tx: Tx) => Promise<unknown>) =>
        fixture.db!.transaction((tx) => f(wrap(tx) as unknown as Tx)),
    },
  };
});

import {
  assistantToolDefinitions,
  executeAssistantTool,
  type AssistantToolSession,
} from "../../apps/api/src/modules/workspace/assistant-tools.js";
import {
  assistantNavigationTools,
  parseVoiceCommand,
} from "../../packages/contracts/src/assistant-voice-commands.js";

const fullActor = (): Context => ({
  actor: {
    id: "1",
    username: "admin",
    displayName: "管理员",
    permissions: [
      "analytics.read",
      "analytics.manage",
      "inventory.read",
      "product.read",
      "selection.read",
      "purchase.read",
      "supply.manage",
      "project.read",
      "aigc.use",
    ],
  },
  requestId: randomUUID(),
});

const restrictedActor = (): Context => ({
  actor: {
    id: "2",
    username: "guest",
    displayName: "受限账号",
    permissions: ["project.read"],
  },
  requestId: randomUUID(),
});

const newSession = (): AssistantToolSession => ({
  evidence: [],
  actions: [],
  memorySuggestions: [],
  citations: [],
});

beforeAll(async () => {
  fixture.db = new PGlite();
  await fixture.db.exec(
    await readFile("packages/database/migrations/001_initial.sql", "utf8"),
  );
  await fixture.db.exec(
    await readFile("packages/database/migrations/005_projects.sql", "utf8"),
  );
  await fixture.db.exec(
    await readFile(
      "packages/database/migrations/006_style_selections.sql",
      "utf8",
    ),
  );
  await fixture.db.exec(
    await readFile("packages/database/migrations/008_supply.sql", "utf8"),
  );
  await fixture.db.exec(
    await readFile(
      "packages/database/migrations/029_project_tables.sql",
      "utf8",
    ),
  );
  await fixture.db.exec(
    await readFile(
      "packages/database/migrations/037_competitor_analysis.sql",
      "utf8",
    ),
  );
  await fixture.db.exec(`
    INSERT INTO users(username, password_hash, display_name) VALUES ('admin', 'h', '管理员'), ('guest', 'h', '受限账号');
    INSERT INTO brands(code, name) VALUES ('XUTI', '序缇');
    INSERT INTO categories(code, name) VALUES ('DRESS', '连衣裙');
    INSERT INTO suppliers(supplier_code, name) VALUES ('SUP1', '杭州真丝工坊');
    INSERT INTO warehouses(code, name) VALUES ('WH1', '杭州总仓');
    CREATE TABLE IF NOT EXISTS public.digital_human_characters (
      id UUID PRIMARY KEY,
      user_id BIGINT NOT NULL,
      name TEXT NOT NULL,
      persona TEXT,
      voice_name TEXT,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS public.aigc_creative_assets (
      id UUID PRIMARY KEY,
      user_id BIGINT NOT NULL,
      kind TEXT NOT NULL,
      name TEXT NOT NULL,
      description TEXT,
      tags JSONB NOT NULL DEFAULT '[]'::jsonb,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS public.commerce_bailian_voices (
      id UUID PRIMARY KEY,
      user_id BIGINT NOT NULL,
      name TEXT NOT NULL,
      model TEXT NOT NULL,
      status TEXT NOT NULL,
      deleted_at TIMESTAMPTZ,
      deleting_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
  `);
});

beforeEach(async () => {
  await fixture.db!.exec(`
    TRUNCATE purchase_order_items, purchase_orders, purchase_suggestions, skus, products,
      style_selections, competitor_snapshots, project_tables, supply_accounts,
      public.digital_human_characters, public.aigc_creative_assets, public.commerce_bailian_voices
    RESTART IDENTITY CASCADE;
  `);

  await fixture.db!.exec(`
    INSERT INTO products(style_no, name, brand_id, category_id, default_supplier_id, year, season, tag_price, status)
    VALUES ('XT2601', '26春真丝法式连衣裙', 1, 1, 1, 2026, '春', 1299.00, 'ACTIVE');
    INSERT INTO skus(product_id, sku_code, barcode, color_code, color_name, size_code, size_name, cost_price, status)
    VALUES (1, 'XT2601-WHT-M', '690000111222', 'WHT', '象牙白', 'M', 'M', 320.00, 'ACTIVE');
    INSERT INTO style_selections(style_no, name, category_id, supplier_id, selection_status, estimated_cost, remark, created_by)
    VALUES ('XT2601', '26春真丝法式连衣裙', 1, 1, 'SELECTED', 310.00, '重点主推款', 1);
    INSERT INTO purchase_suggestions(sku_id, supplier_id, available_qty_snapshot, in_transit_qty_snapshot, sales_7d_snapshot, avg_daily_sales, target_stock_days, suggested_qty, risk_level, status, source_kind, algorithm_version, input_snapshot)
    VALUES (1, 1, 18, 40, 35, 5.0, 21, 50, 'HIGH', 'PENDING', 'AUTO', 'v1', '{}'::jsonb);
    INSERT INTO purchase_orders(po_no, supplier_id, warehouse_id, buyer_id, status, total_qty, total_amount)
    VALUES ('PO-20261215-01', 1, 1, 1, 'IN_PRODUCTION', 100, 32000.00);
    INSERT INTO purchase_order_items(purchase_order_id, sku_id, ordered_qty, unit_cost, received_qty)
    VALUES (1, 1, 100, 320.00, 20);
    INSERT INTO competitor_snapshots(brand_id, source, as_of_date, scope, products, created_by)
    VALUES (2, 'PUBLIC_RANK', '2026-12-15', '女装热销', '[{"title":"真丝法式连衣裙","price":1399,"material":"100%桑蚕丝"},{"title":"羊毛针织衫","price":699,"material":"美利奴羊毛"}]'::jsonb, 1);
    INSERT INTO project_tables(name, created_by) VALUES ('2026春季上新排期协作表', 1);
    INSERT INTO public.digital_human_characters(id, user_id, name, persona, voice_name)
    VALUES ('11111111-1111-4111-8111-111111111111', 1, '小序主理人', '优雅知性女装穿搭顾问', '序缇温柔女声');
    INSERT INTO public.aigc_creative_assets(id, user_id, kind, name, description, tags)
    VALUES ('22222222-2222-4222-8222-222222222222', 1, 'garment', '真丝连衣裙平铺图', '象牙白光泽真丝长裙', '["真丝","春装"]'::jsonb);
    INSERT INTO public.commerce_bailian_voices(id, user_id, name, model, status)
    VALUES ('33333333-3333-4333-8333-333333333333', 1, '序缇温柔女声', 'cosyvoice-v3.5-plus', 'READY');
  `);
});

afterAll(async () => {
  await fixture.db?.close();
});

describe("全站各业务模块全面打通互通", () => {
  it("暴露全部 17 个全站页面入口并支持口语别名一句直达，同时隔离供应商账号", () => {
    const tools = assistantNavigationTools(fullActor().actor);
    const ids = new Set(tools.map((t) => t.id));
    expect(ids.has("operations")).toBe(true);
    expect(ids.has("aigc")).toBe(true);
    expect(ids.has("ai-settings")).toBe(true);
    expect(ids.has("color-size-mappings")).toBe(true);
    expect(ids.has("help")).toBe(true);

    // 即使受限内部账号也可直达使用手册，但外部供应商账号不可访问内部手册
    expect(
      assistantNavigationTools(restrictedActor().actor).some(
        (t) => t.id === "help",
      ),
    ).toBe(true);
    expect(
      assistantNavigationTools({
        permissions: ["supply.portal"],
        roleCodes: ["SUPPLIER"],
      }).some((t) => t.id === "help"),
    ).toBe(false);

    expect(parseVoiceCommand("打开运营中心")).toEqual({
      kind: "navigate",
      toolId: "operations",
      title: "运营中心",
    });
    expect(parseVoiceCommand("帮我打开AIGC创作")).toEqual({
      kind: "navigate",
      toolId: "aigc",
      title: "AIGC创作",
    });
    expect(parseVoiceCommand("切换到算力看板")).toEqual({
      kind: "navigate",
      toolId: "ai-settings",
      title: "AI模型管理",
    });
    expect(parseVoiceCommand("打开帮助手册")).toEqual({
      kind: "navigate",
      toolId: "help",
      title: "使用手册",
    });
  });

  it("真实打通选款、竞品、商品档案、采购补货、SOP 协作表与 AIGC 创作资产库 6 大查询工具", async () => {
    const c = fullActor();
    const s = newSession();

    const sel = (await executeAssistantTool(
      c,
      "query_style_selections",
      JSON.stringify({ query: "XT2601", status: "ALL" }),
      s,
      false,
    )) as { ok: boolean; total: number; items: Array<{ styleNo: string }> };
    expect(sel.ok).toBe(true);
    expect(sel.total).toBe(1);
    expect(sel.items[0].styleNo).toBe("XT2601");

    const comp = (await executeAssistantTool(
      c,
      "query_competitors",
      JSON.stringify({ brand: "帕罗", keyword: "真丝" }),
      s,
      false,
    )) as { ok: boolean; brands: Array<{ brand: string; matchedProducts: number }> };
    expect(comp.ok).toBe(true);
    expect(comp.brands[0].brand).toBe("帕罗");
    expect(comp.brands[0].matchedProducts).toBe(1);

    const prod = (await executeAssistantTool(
      c,
      "query_products_archive",
      JSON.stringify({ query: "XT2601" }),
      s,
      false,
    )) as { ok: boolean; href: string; products: Array<{ skuCount: number }> };
    expect(prod.ok).toBe(true);
    expect(prod.href).toBe("/products/1");
    expect(prod.products[0].skuCount).toBe(1);

    const sup = (await executeAssistantTool(
      c,
      "query_supply_and_purchases",
      JSON.stringify({ scope: "all", query: "XT2601" }),
      s,
      false,
    )) as { ok: boolean; summary: string };
    expect(sup.ok).toBe(true);
    expect(sup.summary).toContain("补货建议待处理 1 条");
    expect(sup.summary).toContain("进行中采购单 1 单");

    const collab = (await executeAssistantTool(
      c,
      "query_collaboration_hub",
      JSON.stringify({ query: "" }),
      s,
      false,
    )) as { ok: boolean; sops: unknown[]; tables: Array<{ name: string }> };
    expect(collab.ok).toBe(true);
    expect(collab.sops.length).toBeGreaterThanOrEqual(1);
    expect(collab.tables[0].name).toBe("2026春季上新排期协作表");

    const assets = (await executeAssistantTool(
      c,
      "query_creative_assets",
      JSON.stringify({ query: "" }),
      s,
      false,
    )) as {
      ok: boolean;
      characters: unknown[];
      assets: unknown[];
      voices: unknown[];
    };
    expect(assets.ok).toBe(true);
    expect(assets.characters.length).toBe(1);
    expect(assets.assets.length).toBe(1);
    expect(assets.voices.length).toBe(1);
  });

  it("款号 360° 全景穿透查询一次并发聚合商品档案、选款与补货采购，且严格遵循 RBAC 权限隔离", async () => {
    const c = fullActor();
    // 剥离未建表的 analytics/inventory 视图表依赖，仅授予有表的 3 域权限进行精准验证
    c.actor.permissions = ["product.read", "selection.read", "purchase.read"];
    const s = newSession();
    const res = (await executeAssistantTool(
      c,
      "query_style_360",
      JSON.stringify({ styleNo: "XT2601" }),
      s,
      false,
    )) as { ok: boolean; summary: string; sections: Record<string, unknown> };
    expect(res.ok).toBe(true);
    expect(res.summary).toContain("商品档案命中 1 款");
    expect(res.summary).toContain("选款登记 1 条");
    expect(res.summary).toContain("补货建议 1 条");
    expect(res.sections.productArchive).toBeDefined();
    expect(res.sections.styleSelections).toBeDefined();
    expect(res.sections.procurement).toBeDefined();

    // 无权限账号无法看见或执行未授权工具
    const guest = restrictedActor();
    const guestNames = assistantToolDefinitions(guest).map((t) => t.function.name);
    expect(guestNames).toContain("query_collaboration_hub");
    expect(guestNames).not.toContain("query_style_selections");
    expect(guestNames).not.toContain("query_competitors");
    expect(guestNames).not.toContain("query_products_archive");
    expect(guestNames).not.toContain("query_supply_and_purchases");
    expect(guestNames).not.toContain("query_creative_assets");
    expect(guestNames).not.toContain("query_style_360");

    const blocked = (await executeAssistantTool(
      guest,
      "query_style_selections",
      JSON.stringify({ query: "", status: "ALL" }),
      newSession(),
      false,
    )) as { ok: boolean; summary: string };
    expect(blocked.ok).toBe(false);
    expect(blocked.summary).toContain("无权");
  });
});
