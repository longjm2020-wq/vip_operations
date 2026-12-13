import { randomUUID } from "node:crypto";
import { z } from "zod";
import { camel, db, json, one, rows, type Row, type Tx } from "../../../../../packages/database/src/index.js";
import { selectionScope } from "../../../../../packages/database/src/selection-scope.js";
import { command, fail, id, parse, requirePermission, type Context } from "../../core.js";
import { isArchive } from "./archive.js";
import { lockDeletableSkus, purgeUnlinkedSkus } from "../inventory/sku-delete.js";
import * as protection from "./protection.js";
import { assertTextPatch } from "./text-limits.js";
import { selectionRowNumberColumn, selectionRowNumberSource } from "./row-number.js";

const deleteInput = z.object({ rows: z.array(z.object({ id, expectedUpdatedAt: z.iso.datetime() }).strict()).min(1).max(5000) }).strict();
const restoreInput = z.object({ deletions: z.array(z.object({ rowId: id, token: z.string().uuid() }).strict()).min(1).max(5000) }).strict();
const scope = () => selectionScope.getStore() || null;
const receiptReason = (token: string) => `selection-row-delete:${token}`;
type Deletion = { rowId: string; token: string };

function unique(values: string[]) {
  if (new Set(values).size !== values.length) fail("VALIDATION_ERROR", "同一操作不能重复包含一行", 400);
}
async function lock(tx: Tx, c: Context) {
  if (await isArchive(tx)) await rows(tx, "SELECT pg_advisory_xact_lock(91002)::text");
  const policy = await protection.writeLocks(tx, c);
  await rows(tx, "SELECT pg_advisory_xact_lock(hashtextextended($1,0))::text", `selection-row-history:${scope() || "default"}`);
  return policy;
}
function assertDeletable(c: Context, policy: protection.Policy, row: Row) {
  protection.assertFields(policy, c, row, protection.rowFields(row));
}
const pgCode = (error: unknown) => {
  const value = error as { code?: string; meta?: { code?: string; driverAdapterError?: { cause?: { originalCode?: string } } } };
  return value?.meta?.driverAdapterError?.cause?.originalCode || value?.meta?.code || value?.code;
};
async function historyAudits(
  tx: Tx,
  c: Context,
  action: "DELETE" | "RESTORE",
  entries: { id: string; before: Row | null; after: Row | null; reason: string }[],
  entityType: "style-selection" | "products" | "skus" | "inventory-sku-references" = "style-selection",
) {
  if (!entries.length) return;
  // Full row snapshots stay in immutable, server-side audit records. Responses
  // contain only receipts, IDs or freshly permission-projected rows.
  await rows(tx, `INSERT INTO public.audit_logs(actor_id,actor_label,action,entity_type,entity_id,request_id,before_data,after_data,reason,selection_table_id)
    SELECT $1::bigint,$2,$3,$4,entry.id::bigint,$5,entry.before,entry.after,entry.reason,$6::bigint
    FROM jsonb_to_recordset($7::jsonb) AS entry(id text,before jsonb,after jsonb,reason text)`,
  c.actor.id, c.actor.displayName, action, entityType, c.requestId, scope(), JSON.stringify(json(entries)));
}

type ArchiveProductDeletion = {
  products: { product: Row; token: string }[];
  skus: { sku: Row; token: string }[];
  references: { reference: Row; token: string }[];
};

/** 校验商品档案关联的主商品及名下 SKU 是否允许删除：有业务单据或库存流水时拦截，无单据空 SKU 一并准备清理。 */
async function lockDeletableArchiveProducts(tx: Tx, entries: { row: Row; token: string }[]): Promise<ArchiveProductDeletion> {
  const linked = entries.filter(item => item.row.product_id != null);
  if (!linked.length) return { products: [], skus: [], references: [] };
  const productIds = [...new Set(linked.map(item => String(item.row.product_id)))];
  const products = await rows(tx, "SELECT * FROM public.products WHERE id=ANY($1::bigint[]) ORDER BY id FOR UPDATE", productIds);
  const byId = new Map(products.map(item => [String(item.id), item]));
  const tokenByProduct = new Map(linked.map(item => [String(item.row.product_id), item.token]));
  const styleByProduct = new Map(linked.map(item => [String(item.row.product_id), String(item.row.xuti_style_no || item.row.product_id)]));
  const lockedSkus = await rows(tx, "SELECT * FROM public.skus WHERE product_id=ANY($1::bigint[]) ORDER BY id FOR UPDATE", productIds);
  const preparedSkus = await lockDeletableSkus(tx, lockedSkus, {
    code: "PRODUCT_IN_USE",
    labelFor: sku => styleByProduct.get(String(sku.product_id)) || String(sku.product_id),
    suffixHint: "如需停用请将状态改为停用或归档",
  });
  const tokenBySku = new Map(preparedSkus.skus.map(sku => [String(sku.id), tokenByProduct.get(String(sku.product_id))!]));
  return {
    products: linked.flatMap(item => {
      const product = byId.get(String(item.row.product_id));
      return product ? [{ product, token: item.token }] : [];
    }),
    skus: preparedSkus.skus.map(sku => ({ sku, token: tokenByProduct.get(String(sku.product_id))! })),
    references: preparedSkus.references.map(reference => ({ reference, token: tokenBySku.get(String(reference.sku_id))! })),
  };
}

/** 同步删除商品档案对应的空 SKU 与主商品记录，并写入删除审计快照以支持后续撤销恢复。 */
async function deleteArchiveProducts(tx: Tx, c: Context, targets: ArchiveProductDeletion) {
  if (!targets.products.length && !targets.skus.length) return;
  await purgeUnlinkedSkus(
    tx,
    {
      skus: targets.skus.map(item => item.sku),
      references: targets.references.map(item => item.reference),
    },
    "PRODUCT_IN_USE",
  );
  if (targets.products.length) {
    try {
      await rows(tx, "DELETE FROM public.products WHERE id=ANY($1::bigint[])", targets.products.map(item => String(item.product.id)));
    } catch (error) {
      if (pgCode(error) === "23503") {
        fail("PRODUCT_IN_USE", "所选商品仍被其他业务记录引用，不能删除；如需停用请将状态改为停用或归档。", 409);
      }
      throw error;
    }
  }
  await historyAudits(tx, c, "DELETE", targets.references.map(item => ({
    id: String(item.reference.id),
    before: item.reference,
    after: null,
    reason: receiptReason(item.token),
  })), "inventory-sku-references");
  await historyAudits(tx, c, "DELETE", targets.skus.map(item => ({
    id: String(item.sku.id),
    before: item.sku,
    after: null,
    reason: receiptReason(item.token),
  })), "skus");
  await historyAudits(tx, c, "DELETE", targets.products.map(item => ({
    id: String(item.product.id),
    before: item.product,
    after: null,
    reason: receiptReason(item.token),
  })), "products");
}

/** 按服务端删除审计凭据恢复商品档案对应的主商品及连带清理的空 SKU（恢复主商品期间屏蔽反向触发器）。 */
async function restoreArchiveProducts(tx: Tx, c: Context, deletions: Deletion[], snapshots: Row[]) {
  const targets = deletions.flatMap((receipt, index) => snapshots[index].product_id != null
    ? [{ productId: String(snapshots[index].product_id), reason: receiptReason(receipt.token) }]
    : []);
  if (!targets.length) return;
  unique(targets.map(item => item.productId));
  const reasons = targets.map(item => item.reason);
  const auditRows = await rows(tx, `SELECT a.entity_id::text AS product_id,a.reason,a.before_data FROM public.audit_logs a
    WHERE a.entity_type='products' AND a.action='DELETE' AND a.actor_id=$1::bigint
      AND a.selection_table_id IS NOT DISTINCT FROM $2::bigint AND a.entity_id=ANY($3::bigint[])
      AND a.reason=ANY($4::text[]) AND a.occurred_at>now()-interval '24 hours' AND a.before_data IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM public.audit_logs newer WHERE newer.entity_type='products' AND newer.entity_id=a.entity_id AND newer.id>a.id)`,
  c.actor.id, scope(), targets.map(item => item.productId), reasons);
  const byReceipt = new Map(auditRows.map(row => [`${row.product_id}:${row.reason}`, row.before_data as Row]));
  const productSnapshots = targets.map(target => {
    const snapshot = byReceipt.get(`${target.productId}:${target.reason}`);
    if (!snapshot || String(snapshot.id) !== target.productId) {
      fail("HISTORY_EXPIRED", "关联商品的删除记录已失效或不存在，请刷新后核对；本次未恢复任何行", 409);
    }
    return snapshot!;
  });
  const idConflicts = await rows(tx, "SELECT id FROM public.products WHERE id=ANY($1::bigint[]) FOR UPDATE", targets.map(item => item.productId));
  if (idConflicts.length) fail("EDIT_CONFLICT", "需要恢复的商品已存在，请刷新后核对；本次未恢复任何行", 409);
  const styleNos = productSnapshots.map(item => String(item.style_no || "").trim()).filter(Boolean);
  if (new Set(styleNos).size !== styleNos.length || styleNos.length && (await rows(tx, "SELECT id FROM public.products WHERE btrim(style_no)=ANY($1::text[]) LIMIT 1", styleNos)).length) {
    fail("EDIT_CONFLICT", "恢复后的商品款号会与现有商品重复；本次未恢复任何行", 409);
  }
  const skuAuditRows = await rows(tx, `SELECT a.before_data FROM public.audit_logs a
    WHERE a.entity_type='skus' AND a.action='DELETE' AND a.actor_id=$1::bigint
      AND a.selection_table_id IS NOT DISTINCT FROM $2::bigint AND a.reason=ANY($3::text[])
      AND a.occurred_at>now()-interval '24 hours' AND a.before_data IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM public.audit_logs newer WHERE newer.entity_type='skus' AND newer.entity_id=a.entity_id AND newer.id>a.id)
    ORDER BY a.entity_id`,
  c.actor.id, scope(), reasons);
  const skuSnapshots = skuAuditRows.map(item => item.before_data as Row);
  if (skuSnapshots.length) {
    const skuIds = skuSnapshots.map(item => String(item.id));
    const skuCodes = skuSnapshots.map(item => String(item.sku_code || "").trim()).filter(Boolean);
    if ((await rows(tx, "SELECT id FROM public.skus WHERE id=ANY($1::bigint[]) LIMIT 1", skuIds)).length ||
        skuCodes.length && (await rows(tx, "SELECT id FROM public.skus WHERE sku_code=ANY($1::text[]) LIMIT 1", skuCodes)).length) {
      fail("EDIT_CONFLICT", "恢复后的 SKU 编码会与现有库存记录重复；本次未恢复任何行", 409);
    }
  }
  const refAuditRows = await rows(tx, `SELECT a.before_data FROM public.audit_logs a
    WHERE a.entity_type='inventory-sku-references' AND a.action='DELETE' AND a.actor_id=$1::bigint
      AND a.selection_table_id IS NOT DISTINCT FROM $2::bigint AND a.reason=ANY($3::text[])
      AND a.occurred_at>now()-interval '24 hours' AND a.before_data IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM public.audit_logs newer WHERE newer.entity_type='inventory-sku-references' AND newer.entity_id=a.entity_id AND newer.id>a.id)
    ORDER BY a.entity_id`,
  c.actor.id, scope(), reasons);
  const refSnapshots = refAuditRows.map(item => item.before_data as Row);

  await rows(tx, "SELECT set_config('erp.archive_write','1',true)");
  let restoredProducts: Row[];
  try {
    restoredProducts = await rows(tx, `INSERT INTO public.products OVERRIDING SYSTEM VALUE
      SELECT restored.* FROM jsonb_array_elements($1::jsonb) AS snapshot,
      LATERAL jsonb_populate_record(NULL::public.products,snapshot || jsonb_build_object(
        'updated_at',clock_timestamp())) AS restored
      RETURNING *`, JSON.stringify(json(productSnapshots)));
  } catch (error) {
    if (pgCode(error) === "23503") {
      fail("EDIT_CONFLICT", "原商品关联的类目、品牌或供应商已不存在，无法恢复；本次未恢复任何行", 409);
    }
    if (pgCode(error) === "23505") {
      fail("EDIT_CONFLICT", "恢复后的商品款号会与现有商品重复；本次未恢复任何行", 409);
    }
    throw error;
  }
  await rows(tx, "SELECT set_config('erp.archive_write','0',true)");
  await historyAudits(tx, c, "RESTORE", restoredProducts.map(item => ({ id: String(item.id), before: null, after: item, reason: "selection-row-undo" })), "products");
  if (skuSnapshots.length) {
    const restoredSkus = await rows(tx, `INSERT INTO public.skus OVERRIDING SYSTEM VALUE
      SELECT restored.* FROM jsonb_array_elements($1::jsonb) AS snapshot,
      LATERAL jsonb_populate_record(NULL::public.skus,snapshot || jsonb_build_object(
        'updated_at',clock_timestamp())) AS restored
      RETURNING *`, JSON.stringify(json(skuSnapshots)));
    await historyAudits(tx, c, "RESTORE", restoredSkus.map(item => ({ id: String(item.id), before: null, after: item, reason: "selection-row-undo" })), "skus");
  }
  if (refSnapshots.length) {
    const restoredRefs = await rows(tx, `INSERT INTO public.inventory_sku_references OVERRIDING SYSTEM VALUE
      SELECT restored.* FROM jsonb_array_elements($1::jsonb) AS snapshot,
      LATERAL jsonb_populate_record(NULL::public.inventory_sku_references,snapshot || jsonb_build_object(
        'updated_at',clock_timestamp())) AS restored
      RETURNING *`, JSON.stringify(json(refSnapshots)));
    await historyAudits(tx, c, "RESTORE", restoredRefs.map(item => ({ id: String(item.id), before: null, after: item, reason: "selection-row-undo" })), "inventory-sku-references");
  }
}

/** The legacy single-row route shares the exact trusted deletion receipts. */
export async function deleteSingleRow(c: Context, value: string) {
  requirePermission(c.actor, "selection.manage");
  return command(c, "style-selections/delete/" + value, {}, async tx => {
    const policy = await lock(tx, c), archive = await isArchive(tx);
    const row = await one(tx, "SELECT * FROM style_selections WHERE id=$1::bigint FOR UPDATE", value);
    if (!row) fail("NOT_FOUND", "记录不存在", 404);
    assertDeletable(c, policy, row!);
    const token = randomUUID();
    const archiveProducts = archive ? await lockDeletableArchiveProducts(tx, [{ row: row!, token }]) : { products: [], skus: [], references: [] };
    await rows(tx, "DELETE FROM style_selections WHERE id=$1::bigint", value);
    await deleteArchiveProducts(tx, c, archiveProducts);
    await historyAudits(tx, c, "DELETE", [{ id: value, before: row!, after: null, reason: receiptReason(token) }]);
    return { id: value, token };
  });
}

/** One UI deletion is atomic, including all permission and version checks. */
export async function deleteHistoryRows(c: Context, input: unknown) {
  requirePermission(c.actor, "selection.manage");
  const body = parse(deleteInput, input);
  unique(body.rows.map(row => row.id));
  return command(c, "style-selections/history/delete-rows", body, async tx => {
    const policy = await lock(tx, c), archive = await isArchive(tx);
    const before = await rows(tx, "SELECT * FROM style_selections WHERE id=ANY($1::bigint[]) ORDER BY id FOR UPDATE", body.rows.map(row => row.id));
    const byId = new Map(before.map(row => [String(row.id), row]));
    for (const request of body.rows) {
      const row = byId.get(request.id);
      if (!row) fail("EDIT_CONFLICT", "选中行已被删除，请刷新后核对；本次未删除任何行", 409);
      if (new Date(row!.updated_at).toISOString() !== request.expectedUpdatedAt)
        fail("EDIT_CONFLICT", "选中行已被其他人修改，请刷新后核对；本次未删除任何行", 409);
      assertDeletable(c, policy, row!);
    }
    const deletions = body.rows.map(row => ({ rowId: row.id, token: randomUUID() }));
    const archiveProducts = archive
      ? await lockDeletableArchiveProducts(tx, deletions.map(receipt => ({ row: byId.get(receipt.rowId)!, token: receipt.token })))
      : { products: [], skus: [], references: [] };
    await rows(tx, "DELETE FROM style_selections WHERE id=ANY($1::bigint[])", body.rows.map(row => row.id));
    await deleteArchiveProducts(tx, c, archiveProducts);
    await historyAudits(tx, c, "DELETE", deletions.map(receipt => ({ id: receipt.rowId, before: byId.get(receipt.rowId)!, after: null, reason: receiptReason(receipt.token) })));
    return { deletions };
  }, { timeout: 120000 });
}

/** Restore only this actor's most recent deletion, never a browser snapshot. */
export async function restoreHistoryRows(c: Context, input: unknown) {
  requirePermission(c.actor, "selection.manage");
  const body = parse(restoreInput, input);
  unique(body.deletions.map(row => row.rowId));
  const result = await command(c, "style-selections/history/restore-rows", body, async tx => {
    const policy = await lock(tx, c), archive = await isArchive(tx);
    const receipts = await rows(tx, `SELECT a.entity_id::text AS row_id,a.reason,a.before_data FROM public.audit_logs a
      WHERE a.entity_type='style-selection' AND a.action='DELETE' AND a.actor_id=$1::bigint
        AND a.selection_table_id IS NOT DISTINCT FROM $2::bigint AND a.entity_id=ANY($3::bigint[])
        AND a.reason=ANY($4::text[]) AND a.occurred_at>now()-interval '24 hours' AND a.before_data IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM public.audit_logs newer WHERE newer.entity_type=a.entity_type AND newer.entity_id=a.entity_id
          AND newer.selection_table_id IS NOT DISTINCT FROM a.selection_table_id AND newer.id>a.id)`,
    c.actor.id, scope(), body.deletions.map(row => row.rowId), body.deletions.map(row => receiptReason(row.token)));
    const byReceipt = new Map(receipts.map(row => [`${row.row_id}:${row.reason}`, row.before_data as Row]));
    const snapshots = body.deletions.map(receipt => {
      const snapshot = byReceipt.get(`${receipt.rowId}:${receiptReason(receipt.token)}`);
      if (!snapshot || String(snapshot.id) !== receipt.rowId)
        fail("HISTORY_EXPIRED", "删除记录已失效或不属于当前用户与表格，请刷新后核对", 409);
      assertDeletable(c, policy, snapshot!);
      assertTextPatch(policy.textFields || [], camel(snapshot));
      return snapshot!;
    });
    const conflicts = await rows(tx, "SELECT id FROM style_selections WHERE id=ANY($1::bigint[]) FOR UPDATE", body.deletions.map(row => row.rowId));
    if (conflicts.length) fail("EDIT_CONFLICT", "需要恢复的行已存在，请刷新后核对；本次未恢复任何行", 409);
    const styleNos = snapshots.map(row => String(row.xuti_style_no || "").trim()).filter(Boolean);
    if (new Set(styleNos).size !== styleNos.length || styleNos.length && (await rows(tx, "SELECT id FROM style_selections WHERE btrim(xuti_style_no)=ANY($1::text[]) LIMIT 1", styleNos)).length)
      fail("EDIT_CONFLICT", "恢复后的序缇款号会与现有记录重复；本次未恢复任何行", 409);
    const claimants = snapshots.flatMap(row => row.claimed_by ? [String(row.claimed_by)] : []);
    if (new Set(claimants).size !== claimants.length || claimants.length && (await rows(tx, "SELECT id FROM style_selections WHERE claimed_by=ANY($1::bigint[]) LIMIT 1", claimants)).length)
      fail("ROW_CLAIMED", "原认领人已认领其他行，请先释放认领后重试；本次未恢复任何行", 409);
    if (archive) await restoreArchiveProducts(tx, c, body.deletions, snapshots);
    // Identity, creation time, original creator, image references, ownership and
    // migration metadata come exclusively from the immutable DELETE snapshot.
    // The modification stamp advances so old collaborator writes cannot replay.
    await rows(tx, "SELECT set_config('erp.selection_history_restore','1',true)");
    const restored = await rows(tx, `INSERT INTO style_selections OVERRIDING SYSTEM VALUE
      SELECT restored.* FROM jsonb_array_elements($1::jsonb) AS snapshot,
      LATERAL jsonb_populate_record(NULL::style_selections,snapshot || jsonb_build_object(
        'version',coalesce((snapshot->>'version')::integer,0)+1,'updated_by',$2::bigint,'updated_at',clock_timestamp())) AS restored
      RETURNING *`, JSON.stringify(json(snapshots)), c.actor.id);
    await historyAudits(tx, c, "RESTORE", restored.map(row => ({ id: String(row.id), before: null, after: row, reason: "selection-row-undo" })));
    return { ids: restored.map(row => String(row.id)) };
  }, { timeout: 120000 });
  // Never cache a projected response in idempotency records: field visibility
  // or table permissions may have changed when the same request is retried.
  return db.$transaction(async tx => {
    const policy = await protection.policy(tx);
    const restored = await rows(tx, `SELECT s.*,${selectionRowNumberColumn} ${selectionRowNumberSource} WHERE s.id=ANY($1::bigint[]) ORDER BY s.id`, result.ids);
    return { rows: restored.map(row => protection.project(policy, c.actor, row)) };
  }, { isolationLevel: "RepeatableRead" });
}

export type SelectionRowDeletionReceipt = Deletion;
