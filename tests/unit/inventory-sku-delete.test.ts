import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { randomUUID } from "node:crypto";
import type { Context } from "../../apps/api/src/core.js";
import type { Row, Tx } from "../../packages/database/src/index.js";

const fixture = vi.hoisted(() => ({ database: null as PGlite | null }));
vi.mock("../../packages/database/src/index.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../packages/database/src/index.js")>();
  const wrap = (database: Pick<PGlite, "query">) => ({
    $queryRawUnsafe: async (sql: string, ...parameters: unknown[]) => (await database.query<Row>(sql, parameters)).rows,
  }) as unknown as Tx;
  const transaction = async (work: (tx: Tx) => Promise<unknown>) =>
    fixture.database!.transaction(async (tx) => work(wrap(tx)));
  return {
    ...original,
    db: {
      $queryRawUnsafe: (sql: string, ...parameters: unknown[]) => transaction((tx) => tx.$queryRawUnsafe(sql, ...parameters)),
      $transaction: transaction,
    },
  };
});

import { deleteInventorySkus } from "../../apps/api/src/modules/inventory/sku-delete.js";

const actor = (permissions = ["inventory.read", "product.update"]): Context => ({
  actor: { id: "7", username: "ops", displayName: "运营", permissions, roleCodes: [] },
  requestId: randomUUID(),
  key: randomUUID(),
});
const query = async (sql: string, values: unknown[] = []) => (await fixture.database!.query<Row>(sql, values)).rows;

beforeAll(async () => {
  fixture.database = new PGlite();
  await fixture.database.exec(`
    CREATE TABLE users(id bigint PRIMARY KEY,username text,display_name text);
    INSERT INTO users VALUES(7,'ops','运营');
    CREATE TABLE products(id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,style_no text NOT NULL UNIQUE,name text NOT NULL);
    CREATE TABLE skus(
      id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,product_id bigint NOT NULL REFERENCES products(id),
      sku_code text NOT NULL UNIQUE,color_name text NOT NULL DEFAULT '桔色',size_name text NOT NULL DEFAULT 'M'
    );
    CREATE TABLE inventory_sku_references(id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,sku_id bigint NOT NULL UNIQUE REFERENCES skus(id),article_no text NOT NULL DEFAULT '');
    CREATE TABLE inventory_balances(id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,sku_id bigint NOT NULL REFERENCES skus(id),physical_qty integer NOT NULL DEFAULT 0,reserved_qty integer NOT NULL DEFAULT 0,damaged_qty integer NOT NULL DEFAULT 0);
    CREATE TABLE inventory_transactions(id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,sku_id bigint NOT NULL REFERENCES skus(id));
    CREATE TABLE inventory_adjustments(id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,sku_id bigint NOT NULL REFERENCES skus(id));
    CREATE TABLE purchase_order_items(id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,sku_id bigint NOT NULL REFERENCES skus(id));
    CREATE TABLE receipt_items(id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,sku_id bigint NOT NULL REFERENCES skus(id));
    CREATE TABLE inventory_transfer_items(id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,sku_id bigint NOT NULL REFERENCES skus(id));
    CREATE TABLE inventory_shipment_items(id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,sku_id bigint NOT NULL REFERENCES skus(id));
    CREATE TABLE purchase_suggestions(id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,sku_id bigint NOT NULL REFERENCES skus(id));
    CREATE TABLE idempotency_records(id bigserial,actor_id bigint,operation text,idempotency_key text,request_hash text,response_status integer,response_body jsonb);
    CREATE TABLE audit_logs(id bigserial,actor_id bigint,actor_label text,action text,entity_type text,entity_id bigint,request_id text,before_data jsonb,after_data jsonb,reason text,selection_table_id bigint,occurred_at timestamptz DEFAULT now());
  `);
}, 30000);

beforeEach(async () => {
  await fixture.database!.exec("TRUNCATE purchase_suggestions,inventory_shipment_items,inventory_transfer_items,receipt_items,purchase_order_items,inventory_adjustments,inventory_transactions,inventory_balances,inventory_sku_references,skus,products,idempotency_records,audit_logs RESTART IDENTITY");
});

afterAll(async () => {
  await fixture.database?.close();
});

describe("inventory SKU deletion", () => {
  it("deletes unlinked SKUs along with references and zero-balance placeholders while preserving the product", async () => {
    const product = (await query("INSERT INTO products(style_no,name) VALUES('XFW28X32151L','羽绒服') RETURNING *"))[0];
    const m = (await query("INSERT INTO skus(product_id,sku_code,color_name,size_name) VALUES($1,'XFW28X32151L033003','桔色','M') RETURNING *", [product.id]))[0];
    const l = (await query("INSERT INTO skus(product_id,sku_code,color_name,size_name) VALUES($1,'XFW28X32151L033004','桔色','L') RETURNING *", [product.id]))[0];
    await query("INSERT INTO inventory_sku_references(sku_id,article_no) VALUES($1,'XFW28X32151L033'),($2,'XFW28X32151L033')", [m.id, l.id]);
    await query("INSERT INTO inventory_balances(sku_id,physical_qty,reserved_qty,damaged_qty) VALUES($1,0,0,0)", [m.id]);

    const result = await deleteInventorySkus(actor(), { skuIds: [String(m.id), String(l.id)] });
    expect(result).toEqual({ deletedCount: 2, deletedIds: [String(m.id), String(l.id)] });
    expect(await query("SELECT id FROM skus")).toHaveLength(0);
    expect(await query("SELECT id FROM inventory_sku_references")).toHaveLength(0);
    expect(await query("SELECT id FROM inventory_balances")).toHaveLength(0);
    expect(await query("SELECT id FROM products")).toHaveLength(1);
    expect(await query("SELECT entity_type,action FROM audit_logs ORDER BY id")).toEqual([
      { entity_type: "skus", action: "DELETE" },
      { entity_type: "skus", action: "DELETE" },
    ]);
  });

  it.each([
    ["inventory_transactions", "库存流水", "INSERT INTO inventory_transactions(sku_id) VALUES($1)"],
    ["inventory_balances", "非零库存余额", "INSERT INTO inventory_balances(sku_id,physical_qty) VALUES($1,5)"],
    ["inventory_adjustments", "库存调整单", "INSERT INTO inventory_adjustments(sku_id) VALUES($1)"],
    ["purchase_order_items", "采购单", "INSERT INTO purchase_order_items(sku_id) VALUES($1)"],
    ["receipt_items", "收货单", "INSERT INTO receipt_items(sku_id) VALUES($1)"],
    ["inventory_transfer_items", "移仓单", "INSERT INTO inventory_transfer_items(sku_id) VALUES($1)"],
    ["inventory_shipment_items", "发货单", "INSERT INTO inventory_shipment_items(sku_id) VALUES($1)"],
    ["purchase_suggestions", "补货建议", "INSERT INTO purchase_suggestions(sku_id) VALUES($1)"],
  ])("blocks atomic batch deletion when any SKU has %s (%s)", async (_table, expectedReason, insertSql) => {
    const product = (await query("INSERT INTO products(style_no,name) VALUES('S-BLOCK','受保护款') RETURNING *"))[0];
    const clean = (await query("INSERT INTO skus(product_id,sku_code) VALUES($1,'SKU-CLEAN') RETURNING *", [product.id]))[0];
    const busy = (await query("INSERT INTO skus(product_id,sku_code) VALUES($1,'SKU-BUSY') RETURNING *", [product.id]))[0];
    await query(insertSql, [busy.id]);

    await expect(deleteInventorySkus(actor(), { skuIds: [String(clean.id), String(busy.id)] })).rejects.toMatchObject({
      status: 409,
      response: { error: { code: "SKU_IN_USE", message: expect.stringContaining(expectedReason) } },
    });
    expect(await query("SELECT id FROM skus ORDER BY id")).toHaveLength(2);
    expect(await query("SELECT id FROM audit_logs")).toHaveLength(0);
  });

  it("enforces permissions, rejects duplicate IDs and reports missing SKUs", async () => {
    const product = (await query("INSERT INTO products(style_no,name) VALUES('S-PERM','权限款') RETURNING *"))[0];
    const sku = (await query("INSERT INTO skus(product_id,sku_code) VALUES($1,'SKU-PERM') RETURNING *", [product.id]))[0];
    await expect(deleteInventorySkus(actor(["inventory.read"]), { skuIds: [String(sku.id)] })).rejects.toMatchObject({ status: 403 });
    await expect(deleteInventorySkus(actor(), { skuIds: [String(sku.id), String(sku.id)] })).rejects.toMatchObject({ status: 400 });
    await expect(deleteInventorySkus(actor(), { skuIds: ["9999"] })).rejects.toMatchObject({ status: 409, response: { error: { code: "EDIT_CONFLICT" } } });
  });
});
