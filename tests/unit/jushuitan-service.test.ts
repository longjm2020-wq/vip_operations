import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import type { Tx } from "../../packages/database/src/index.js";
import type { Context } from "../../apps/api/src/core.js";
import * as XLSX from "xlsx";
import ExcelJS from "exceljs";
const fixture = vi.hoisted(() => ({ db: null as PGlite | null }));
vi.mock("../../packages/database/src/index.js", async (original) => {
  const exports =
    await original<typeof import("../../packages/database/src/index.js")>();
  const wrap = (connection: Pick<PGlite, "query">) => ({
    $queryRawUnsafe: async (sql: string, ...args: unknown[]) =>
      (await connection.query(sql, args)).rows,
    $executeRawUnsafe: async (sql: string, ...args: unknown[]) =>
      (await connection.query(sql, args)).affectedRows || 0,
  });
  return {
    ...exports,
    db: {
      $queryRawUnsafe: async (sql: string, ...args: unknown[]) =>
        (await fixture.db!.query(sql, args)).rows,
      $executeRawUnsafe: async (sql: string, ...args: unknown[]) =>
        (await fixture.db!.query(sql, args)).affectedRows || 0,
      $transaction: (fn: (tx: Tx) => Promise<unknown>) =>
        fixture.db!.transaction((tx) => fn(wrap(tx) as unknown as Tx)),
    },
  };
});
import {
  jushuitanStatus,
  saveJushuitan,
  queueJushuitan,
  publishJstExport,
  openJushuitanLogin,
  jushuitanLoginAction,
  jushuitanLoginView,
  disconnectJushuitan,
  expireJstTasks,
  jushuitanMatches,
  publishLocalJushuitan,
  exportJushuitanUnmatchedWorkbook,
} from "../../apps/api/src/modules/inventory/jushuitan.js";
import { db } from "../../packages/database/src/index.js";
import { jushuitanFrameRecoveringNote } from "../../packages/contracts/src/jushuitan-inventory.js";
import {
  parseJushuitanExport,
  mergeJstExports,
  type JstTarget,
} from "../../apps/api/src/integrations/jushuitan/export-file.js";
const context = (id = "7"): Context => ({
  actor: {
    id,
    username: "test",
    displayName: "test",
    permissions: ["inventory.adjust"],
    roleCodes: ["SUPER_ADMIN"],
  },
  requestId: randomUUID(),
  key: randomUUID(),
});
const query = async (sql: string, ...args: unknown[]) =>
  (await fixture.db!.query(sql, args)).rows as Record<string, any>[];
const target: JstTarget = {
  sku_code: "0000123",
  barcode: null,
  color_name: "粉色",
  size_name: "L",
};
const targets = [target, { ...target, sku_code: "MISSING" }];
function report(unknown = false) {
  const b = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(
    b,
    XLSX.utils.aoa_to_sheet([
      [
        "商品编码",
        "其它属性5",
        "颜色及规格",
        "实际库存数",
        "订单占有数",
        "销退仓库存",
        "进货仓库存",
        "采购在途数",
        "调拨在途数",
        "可用数",
        "虚拟库存数",
      ],
      [
        "0000123",
        "",
        "粉色;L",
        ...(unknown ? Array(8).fill(null) : [5, 0, 0, 0, 0, 0, 5, 12]),
      ],
      ["alias-粉色-L", "0000123", "粉色;L", 10, 0, 0, 0, 25, 0, 10, 0],
    ]),
    "库存",
  );
  const bytes = XLSX.write(b, { type: "buffer", bookType: "xlsx" }) as Buffer;
  return {
    matched: mergeJstExports([parseJushuitanExport(bytes, 2)], targets),
    files: [{ bytes, fileName: "库存.xlsx" }],
  };
}
beforeAll(async () => {
  vi.stubEnv("COMPASS_MAIL_KEY", "12".repeat(32));
  fixture.db = new PGlite();
  await fixture.db
    .exec(`CREATE TABLE users(id bigint PRIMARY KEY,status text DEFAULT 'ACTIVE');INSERT INTO users(id) VALUES(7),(8);
    CREATE TABLE roles(id bigint PRIMARY KEY,code text);INSERT INTO roles VALUES(1,'SUPER_ADMIN');CREATE TABLE user_roles(user_id bigint,role_id bigint);INSERT INTO user_roles VALUES(7,1),(8,1);
    CREATE TABLE products(id bigint PRIMARY KEY,style_no text UNIQUE,name text);INSERT INTO products VALUES(1,'XFA16X31196L','测试连衣裙');
    CREATE TABLE skus(id bigint PRIMARY KEY,product_id bigint DEFAULT 1,sku_code text UNIQUE,barcode text,color_name text,size_name text,status text DEFAULT 'ACTIVE');INSERT INTO skus(id,product_id,sku_code,barcode,color_name,size_name) VALUES(1,1,'0000123',NULL,'粉色','L'),(2,1,'MISSING',NULL,'米白色','M');
    CREATE TABLE inventory_sku_references(sku_id bigint UNIQUE,article_no text DEFAULT '');INSERT INTO inventory_sku_references VALUES(1,'XFA16X31196L029'),(2,'XFA16X31196L034');
    CREATE TABLE idempotency_records(actor_id bigint,operation text,idempotency_key text,request_hash text,response_status int,response_body jsonb);
    CREATE TABLE audit_logs(actor_id bigint,actor_label text,action text,entity_type text,entity_id bigint,request_id text,before_data jsonb,after_data jsonb,reason text);`);
  for (const f of [
    "072_jushuitan_inventory.sql",
    "073_jushuitan_browser_inventory.sql",
    "074_jushuitan_login_input.sql",
    "076_jushuitan_unknown_quantities.sql",
    "160_jushuitan_unmatched_sources.sql",
    "175_jushuitan_sources_style_code.sql",
  ])
    await fixture.db.exec(
      await readFile("packages/database/migrations/" + f, "utf8"),
    );
}, 30000);
beforeEach(async () => {
  await fixture.db!
    .exec(`DELETE FROM jushuitan_inventory_settings;TRUNCATE jushuitan_inventory_runs,jushuitan_browser_logins CASCADE;
    INSERT INTO jushuitan_inventory_settings(id,worker_heartbeat_at,browser_encryption_ready) VALUES(1,now(),true);
    TRUNCATE idempotency_records,audit_logs;UPDATE users SET status='ACTIVE';UPDATE skus SET color_name='粉色',barcode=NULL;`);
});
afterAll(async () => {
  await fixture.db?.close();
  vi.unstubAllEnvs();
});
async function ready() {
  await query(
    "UPDATE jushuitan_inventory_settings SET encrypted_session='encrypted-fixture',session_status='READY',session_actor_id=7,session_saved_at=now() WHERE id=1",
  );
}
async function claim() {
  const queued = await queueJushuitan(context()),
    token = randomUUID();
  await query(
    "UPDATE jushuitan_inventory_runs SET status='RUNNING',claim_token=$2::uuid,heartbeat_at=now(),started_at=now() WHERE id=$1::uuid",
    queued.id,
    token,
  );
  return {
    job: (
      await query(
        "SELECT * FROM jushuitan_inventory_runs WHERE id=$1::uuid",
        queued.id,
      )
    )[0],
    token,
  };
}
async function publish(job: Record<string, any>, token: string) {
  const r = report();
  return publishJstExport(
    job,
    token,
    r.matched,
    r.files,
    "fresh-encrypted-fixture",
  );
}
it("requires verified browser login, worker and administrator scope; rejects legacy API fields", async () => {
  await expect(queueJushuitan(context())).rejects.toMatchObject({
    status: 422,
  });
  const c = context();
  c.actor.roleCodes = [];
  await expect(openJushuitanLogin(c)).rejects.toMatchObject({ status: 403 });
  await expect(
    saveJushuitan(context(), {
      version: 1,
      enabled: false,
      intervalMinutes: 15,
      appKey: "no",
    }),
  ).rejects.toMatchObject({ status: 400 });
  await query(
    "UPDATE jushuitan_inventory_settings SET worker_heartbeat_at=now()-interval '2 minutes'",
  );
  await expect(openJushuitanLogin(context())).rejects.toMatchObject({
    status: 503,
  });
});
it("encrypts transient login input and isolates the login owner and frame token", async () => {
  const l = await openJushuitanLogin(context()),
    frame = randomUUID();
  await query(
    "UPDATE jushuitan_browser_logins SET status='WAITING',heartbeat_at=now(),frame_id=$2::uuid,frame_jpeg='image' WHERE id=$1::uuid",
    l.id,
    frame,
  );
  await expect(jushuitanLoginView(context("8"), l.id)).rejects.toMatchObject({
    status: 403,
  });
  await expect(
    jushuitanLoginAction(context(), l.id, {
      type: "TEXT",
      frameId: randomUUID(),
      value: "private-password",
    }),
  ).rejects.toMatchObject({ status: 409 });
  await jushuitanLoginAction(context(), l.id, {
    type: "TEXT",
    frameId: frame,
    value: "private-password",
  });
  expect(
    JSON.stringify(await query("SELECT * FROM jushuitan_browser_actions")),
  ).not.toContain("private-password");
  expect(
    JSON.stringify([
      await query("SELECT * FROM idempotency_records"),
      await query("SELECT * FROM audit_logs"),
      await jushuitanStatus(),
    ]),
  ).not.toMatch(/private-password|encrypted-fixture|frame_jpeg/);
  await query(
    "UPDATE jushuitan_browser_logins SET expires_at=now()-interval '1 minute'",
  );
  await expireJstTasks(db);
  expect(await query("SELECT * FROM jushuitan_browser_actions")).toHaveLength(
    0,
  );
  expect((await jushuitanLoginView(context(), l.id)).frame).toBeNull();
});
it.each(["CHECK", "REFRESH"])(
  "accepts %s during frame recovery without allowing stale input or concurrent actions",
  async (type) => {
    const l = await openJushuitanLogin(context());
    await query(
      "UPDATE jushuitan_browser_logins SET status='RUNNING',heartbeat_at=now(),frame_id=NULL,note=$2 WHERE id=$1::uuid",
      l.id,
      jushuitanFrameRecoveringNote,
    );
    await expect(
      jushuitanLoginAction(context("8"), l.id, { type }),
    ).rejects.toMatchObject({ status: 403 });
    for (const input of [
      { type: "CLICK", frameId: randomUUID(), point: { x: 0.5, y: 0.5 } },
      { type: "TEXT", frameId: randomUUID(), value: "private-input" },
      { type: "KEY", frameId: randomUUID(), key: "Enter" },
    ])
      await expect(
        jushuitanLoginAction(context(), l.id, input),
      ).rejects.toMatchObject({ status: 409 });
    expect(await jushuitanLoginAction(context(), l.id, { type })).toMatchObject(
      { accepted: true },
    );
    // Worker removes a queued action before executing it. Its RUNNING state must
    // still block a second submission until it publishes a new outcome.
    await query("DELETE FROM jushuitan_browser_actions");
    await expect(
      jushuitanLoginAction(context(), l.id, { type }),
    ).rejects.toMatchObject({ status: 409 });
    await query(
      "UPDATE jushuitan_browser_logins SET note=$2,expires_at=now()-interval '1 minute' WHERE id=$1::uuid",
      l.id,
      jushuitanFrameRecoveringNote,
    );
    await expect(
      jushuitanLoginAction(context(), l.id, { type }),
    ).rejects.toMatchObject({ status: 409 });
  },
);
it("coalesces syncs and publishes all mapped sources and original bytes atomically", async () => {
  await ready();
  await query(
    "UPDATE jushuitan_inventory_settings SET error_note='previous failure'",
  );
  const first = await queueJushuitan(context()),
    second = await queueJushuitan(context());
  expect(first.id).toBe(second.id);
  expect((await jushuitanStatus()).error_note).toBe("");
  const { job, token } = await claim();
  await publish(job, token);
  const s = await jushuitanStatus();
  expect(s.active_run_id).toBe(job.id);
  expect(s.runs[0]).toMatchObject({
    status: "COMPLETE",
    exported_count: 2,
    received_count: 1,
    requested_count: 2,
    missing_codes: ["MISSING"],
  });
  const snapshot = (
    await query("SELECT * FROM jushuitan_inventory_snapshots")
  )[0];
  expect(Number(snapshot.physical_qty)).toBe(15);
  expect(snapshot.available_qty).toBeNull();
  expect(Number(snapshot.virtual_qty)).toBe(12);
  const matches = (await jushuitanMatches({ skuCode: "0000123" })).data;
  expect(matches).toHaveLength(2);
  expect(matches[0].quantities).not.toHaveProperty("available_qty");
  expect(matches[0].quantities.virtual_qty).toBe(12);
  const stored = (
    await query(
      "SELECT encode(original_bytes,'base64') AS bytes FROM jushuitan_inventory_files",
    )
  )[0];
  expect(Buffer.from(stored.bytes, "base64").subarray(0, 2).toString()).toBe(
    "PK",
  );
});
it("publishes unknown export quantities without changing them into zero or partial sums", async () => {
  await ready();
  const { job, token } = await claim(),
    r = report(true);
  await publishJstExport(job, token, r.matched, r.files, "encrypted-fixture");
  const snapshot = (
    await query(
      "SELECT physical_qty,available_qty FROM jushuitan_inventory_snapshots",
    )
  )[0];
  expect(snapshot).toEqual({ physical_qty: null, available_qty: null });
  const source = (
    await query(
      "SELECT quantities FROM jushuitan_inventory_sources WHERE source_sku='0000123'",
    )
  )[0];
  expect(source.quantities.physical_qty).toBeNull();
  expect((await jushuitanStatus()).runs[0].status).toBe("COMPLETE");
});
it("binds typing to the selected input even when unrelated screenshot content changes", async () => {
  const l = await openJushuitanLogin(context()),
    frame = randomUUID(),
    targetId = randomUUID();
  const selected = {
    id: targetId,
    label: "密码",
    filled: false,
    rect: { x: 0.5, y: 0.3, width: 0.2, height: 0.05 },
  };
  await query(
    "UPDATE jushuitan_browser_logins SET status='WAITING',heartbeat_at=now(),frame_id=$2::uuid,frame_input=$3::jsonb WHERE id=$1::uuid",
    l.id,
    frame,
    JSON.stringify(selected),
  );
  expect((await jushuitanLoginView(context(), l.id)).frame_input).toEqual(
    selected,
  );
  await expect(
    jushuitanLoginAction(context(), l.id, {
      type: "TEXT",
      frameId: frame,
      targetId: randomUUID(),
      value: "private-input",
    }),
  ).rejects.toMatchObject({ status: 409 });
  const result = await jushuitanLoginAction(context(), l.id, {
    type: "TEXT",
    frameId: randomUUID(),
    targetId,
    value: "private-input",
  });
  expect(result.action_id).toMatch(/^\d+$/);
  expect(
    JSON.stringify(await jushuitanLoginView(context(), l.id)),
  ).not.toContain("private-input");
  await query(
    "UPDATE jushuitan_browser_logins SET status='EXPIRED' WHERE id=$1::uuid",
    l.id,
  );
  expect((await jushuitanLoginView(context(), l.id)).frame_input).toBeNull();
});
it("never lets a stale claim or changed configuration overwrite the last complete snapshot", async () => {
  await ready();
  const first = await claim();
  await publish(first.job, first.token);
  const second = await claim();
  await expect(publish(second.job, randomUUID())).rejects.toThrow("已改变");
  await saveJushuitan(context(), {
    version: 1,
    enabled: false,
    intervalMinutes: 30,
  });
  await expect(publish(second.job, second.token)).rejects.toThrow("已改变");
  expect((await jushuitanStatus()).active_run_id).toBe(first.job.id);
  expect(
    await query(
      "SELECT * FROM jushuitan_inventory_snapshots WHERE run_id=$1::uuid",
      second.job.id,
    ),
  ).toHaveLength(0);
});
it("allows renamed color descriptions when product identifiers are unchanged", async () => {
  await ready();
  const { job, token } = await claim();
  await query("UPDATE skus SET color_name='浅粉色' WHERE id=1");
  await publish(job, token);
  expect((await jushuitanStatus()).active_run_id).toBe(job.id);
  expect(
    (await query("SELECT physical_qty FROM jushuitan_inventory_snapshots"))[0]
      .physical_qty,
  ).toBe(15);
});
it("rejects changed product identifiers and revoked actors before publishing", async () => {
  await ready();
  const { job, token } = await claim();
  await query("UPDATE skus SET barcode='NEW-CODE' WHERE id=1");
  await expect(publish(job, token)).rejects.toThrow("网站商品");
  await fixture.db!.exec(
    "UPDATE skus SET barcode=NULL;UPDATE users SET status='DISABLED' WHERE id=7",
  );
  await expect(publish(job, token)).rejects.toThrow("发起者");
  expect(
    await query("SELECT * FROM jushuitan_inventory_snapshots"),
  ).toHaveLength(0);
});
it("disconnect cancels queued/running work and removes saved authentication while preserving the snapshot", async () => {
  await ready();
  const a = await claim();
  await publish(a.job, a.token);
  await queueJushuitan(context());
  await disconnectJushuitan(context());
  const s = await jushuitanStatus();
  expect(s.configured).toBe(false);
  expect(s.enabled).toBe(false);
  expect(s.active_run_id).toBe(a.job.id);
  expect(
    await query(
      "SELECT id FROM jushuitan_inventory_runs WHERE status IN ('QUEUED','RUNNING')",
    ),
  ).toHaveLength(0);
});

it("本机同步在显示条数与表格实际行数不一致时优先匹配发布，并支持导出完整未匹配 Excel 表格", async () => {
  const b = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(
    b,
    XLSX.utils.aoa_to_sheet([
      [
        "款式编码",
        "商品编码",
        "其它属性5",
        "颜色及规格",
        "实际库存数",
        "订单占有数",
        "销退仓库存",
        "进货仓库存",
        "虚拟库存数",
        "采购在途数",
        "调拨在途数",
      ],
      ["XFA16X31196L", "0000123", "", "粉色;L", 18, 2, 1, 0, 7, 5, 0],
      ["XFA16X31196L", "JST-UNMATCHED-01", "BAR-NO-HIT", "黑色;XL", 9, 0, 0, 0, 3, 3, 1],
    ]),
    "库存",
  );
  const bytes = XLSX.write(b, { type: "buffer", bookType: "xlsx" }) as Buffer;

  // 页面上报 expectedCount=1，但实际表格含 2 行（1 条匹配网站 0000123，1 条未匹配 JST-UNMATCHED-01）
  const published = await publishLocalJushuitan(context(), {
    triggerType: "MANUAL",
    files: [
      {
        fileName: "库存第1批.xlsx",
        base64: bytes.toString("base64"),
        expectedCount: 1,
      },
    ],
  });
  expect(published).toMatchObject({
    matched: 1,
    total: 2,
    exported: 2,
    unmatchedSiteCount: 1,
    unmatchedSourceCount: 1,
  });
  expect(published.countMismatchNote).toContain("页面显示1条、表格实际2条");

  const status = await jushuitanStatus();
  expect(status.active_run_id).toBe(published.runId);
  expect(status.runs[0]).toMatchObject({
    status: "COMPLETE",
    received_count: 1,
    requested_count: 2,
    exported_count: 2,
    unmatched_source_count: 1,
  });

  // 验证已匹配商品已即时发布库存
  const snaps = await query(
    "SELECT sku_code, physical_qty, virtual_qty FROM jushuitan_inventory_snapshots WHERE run_id=$1::uuid",
    published.runId,
  );
  expect(snaps).toEqual([{ sku_code: "0000123", physical_qty: 18, virtual_qty: 7 }]);

  // 验证可导出含 3 个 Sheet 的完整未匹配 Excel 工作簿
  const exported = await exportJushuitanUnmatchedWorkbook(published.runId);
  expect(exported.siteUnmatchedCount).toBe(1);
  expect(exported.sourceUnmatchedCount).toBe(1);
  expect(exported.fileName).toMatch(/^聚水潭未匹配库存明细_\d{4}-\d{2}-\d{2}\.xlsx$/);

  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(exported.buffer as unknown as ArrayBuffer);
  expect(wb.worksheets.map((ws) => ws.name)).toEqual([
    "未匹配汇总",
    "网站未匹配商品",
    "聚水潭未匹配库存",
  ]);
  const siteWs = wb.getWorksheet("网站未匹配商品")!;
  expect(siteWs.rowCount).toBe(2);
  expect(String(siteWs.getRow(2).getCell(4).value)).toBe("MISSING");
  const sourceWs = wb.getWorksheet("聚水潭未匹配库存")!;
  expect(sourceWs.rowCount).toBe(2);
  expect(String(sourceWs.getRow(2).getCell(1).value)).toBe("JST-UNMATCHED-01");
  expect(Number(sourceWs.getRow(2).getCell(5).value)).toBe(9);
  expect(String(sourceWs.getRow(1).getCell(9).value)).toBe("虚拟库存数");
  expect(Number(sourceWs.getRow(2).getCell(9).value)).toBe(3);
});

function buildBatchXlsx(rowsData: unknown[][]) {
  const b = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(
    b,
    XLSX.utils.aoa_to_sheet([
      [
        "款式编码",
        "商品编码",
        "其它属性5",
        "颜色及规格",
        "实际库存数",
        "订单占有数",
        "销退仓库存",
        "进货仓库存",
        "采购在途数",
        "调拨在途数",
      ],
      ...rowsData,
    ]),
    "库存",
  );
  return XLSX.write(b, { type: "buffer", bookType: "xlsx" }) as Buffer;
}

it("支持超过 12 份分批导出 Excel 同时上传合并发布并记录 batchMeta", async () => {
  const files = Array.from({ length: 16 }, (_, idx) => {
    const skuCode = idx === 0 ? "0000123" : `EXTRA-SKU-${idx + 1}`;
    const bytes = buildBatchXlsx([
      ["XFA16X31196L", skuCode, "", "粉色;L", idx + 1, 0, 0, 0, 0, 0],
    ]);
    return {
      fileName: `库存第${idx + 1}批.xlsx`,
      base64: bytes.toString("base64"),
      expectedCount: 1,
    };
  });
  const batchMeta = {
    initialBatchLimit: 300,
    effectiveMaxBatchCount: 150,
    effectiveMaxBatchChars: 2400,
    totalExecutedBatches: 18,
    exportedBatches: 16,
    emptyConfirmedBatches: 2,
    splitCount: 1,
    requestedStyleCount: 1547,
  };

  const published = await publishLocalJushuitan(context(), {
    triggerType: "MANUAL",
    files,
    batchMeta,
  });
  expect(published).toMatchObject({
    matched: 1,
    total: 2,
    exported: 16,
    unmatchedSiteCount: 1,
    unmatchedSourceCount: 15,
    batchMeta,
  });
  const auditRows = await query(
    "SELECT after_data FROM audit_logs WHERE action='jushuitan.local-publish' ORDER BY row_number() OVER () DESC LIMIT 1",
  );
  expect(auditRows[0]?.after_data?.batchMeta).toEqual(batchMeta);
});

it("存在历史健康完整快照时拦截严重残缺导出覆盖，并在恢复完整导出后正常发布", async () => {
  // 临时扩充至 240 个 SKU 验证防覆盖护栏，结束时务必还原夹具
  const extraCount = 238;
  try {
    for (let i = 1; i <= extraCount; i++) {
      await query(
        "INSERT INTO skus(id,product_id,sku_code,barcode,color_name,size_name) VALUES($1,1,$2,NULL,'黑色','M')",
        100 + i,
        `GUARD-SKU-${String(i).padStart(4, "0")}`,
      );
    }

    const fullRows = Array.from({ length: 200 }, (_, i) => [
      "XFA16X31196L",
      `GUARD-SKU-${String(i + 1).padStart(4, "0")}`,
      "",
      "黑色;M",
      10,
      0,
      0,
      0,
      0,
      0,
    ]);
    // 追加 20 条聚水潭未匹配行，形成 220 条导出 / 200 个匹配的历史健康基准
    for (let i = 1; i <= 20; i++) {
      fullRows.push([
        "XFA16X31196L",
        `JST-UNMATCHED-GUARD-${i}`,
        "",
        "黑色;XL",
        3,
        0,
        0,
        0,
        0,
        0,
      ]);
    }
    const fullBytes = buildBatchXlsx(fullRows);
    const baseline = await publishLocalJushuitan(context(), {
      triggerType: "MANUAL",
      files: [
        {
          fileName: "完整基准.xlsx",
          base64: fullBytes.toString("base64"),
          expectedCount: 220,
        },
      ],
    });
    expect(baseline.matched).toBe(200);
    expect(baseline.exported).toBe(220);

    // 模拟聚水潭大批量静默空查导致的严重残缺导出（仅 10 条导出 / 10 个匹配，低于历史 25%）
    const tinyRows = Array.from({ length: 10 }, (_, i) => [
      "XFA16X31196L",
      `GUARD-SKU-${String(i + 1).padStart(4, "0")}`,
      "",
      "黑色;M",
      1,
      0,
      0,
      0,
      0,
      0,
    ]);
    const tinyBytes = buildBatchXlsx(tinyRows);
    await expect(
      publishLocalJushuitan(context(), {
        triggerType: "MANUAL",
        files: [
          {
            fileName: "残缺导出.xlsx",
            base64: tinyBytes.toString("base64"),
            expectedCount: 10,
          },
        ],
      }),
    ).rejects.toMatchObject({
      status: 422,
      response: { error: { code: "JST_EXPORT_INCOMPLETE" } },
    });

    // 验证事务已回滚，active_run_id 仍指向健康基准快照且库存未被覆盖
    const afterReject = await jushuitanStatus();
    expect(afterReject.active_run_id).toBe(baseline.runId);
    const snapCount = await query(
      "SELECT count(*)::int AS c FROM jushuitan_inventory_snapshots WHERE run_id=$1::uuid",
      baseline.runId,
    );
    expect(snapCount[0].c).toBe(200);

    // 随后恢复正常完整导出（180 个匹配 >= 50），应正常放行发布
    const recoveredRows = Array.from({ length: 180 }, (_, i) => [
      "XFA16X31196L",
      `GUARD-SKU-${String(i + 1).padStart(4, "0")}`,
      "",
      "黑色;M",
      12,
      0,
      0,
      0,
      0,
      0,
    ]);
    const recoveredBytes = buildBatchXlsx(recoveredRows);
    const recovered = await publishLocalJushuitan(context(), {
      triggerType: "MANUAL",
      files: [
        {
          fileName: "恢复导出.xlsx",
          base64: recoveredBytes.toString("base64"),
          expectedCount: 180,
        },
      ],
    });
    expect(recovered.matched).toBe(180);
    expect((await jushuitanStatus()).active_run_id).toBe(recovered.runId);
  } finally {
    await query("DELETE FROM skus WHERE id >= 101");
  }
});
