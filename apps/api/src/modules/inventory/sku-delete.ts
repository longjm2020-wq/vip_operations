import { z } from "zod";
import { json, rows, type Row, type Tx } from "../../../../../packages/database/src/index.js";
import { command, fail, id, parse, requirePermission, type Context } from "../../core.js";

const deleteSkusInput = z.object({
  skuIds: z.array(id).min(1).max(500),
}).strict();

const pgCode = (error: unknown) => {
  const value = error as { code?: string; meta?: { code?: string; driverAdapterError?: { cause?: { originalCode?: string } } } };
  return value?.meta?.driverAdapterError?.cause?.originalCode || value?.meta?.code || value?.code;
};

export type SkuDeletionBlocker = {
  skuId: string;
  reasons: string[];
};

export type PreparedSkuDeletion = {
  skus: Row[];
  references: Row[];
};

/** 校验指定 SKU 是否关联任何不可删除的业务单据或库存账目（库存流水、非零余额、调整、采购、收货、移仓、发货、补货建议）。 */
export async function findSkuDeletionBlockers(tx: Tx, skuIds: string[]): Promise<Map<string, string[]>> {
  if (!skuIds.length) return new Map();
  const blockers = await rows(
    tx,
    `SELECT DISTINCT sku_id::text AS sku_id, reason FROM (
      SELECT sku_id, '库存流水' AS reason FROM public.inventory_transactions WHERE sku_id=ANY($1::bigint[])
      UNION ALL
      SELECT sku_id, '非零库存余额' AS reason FROM public.inventory_balances WHERE sku_id=ANY($1::bigint[]) AND (physical_qty<>0 OR reserved_qty<>0 OR damaged_qty<>0)
      UNION ALL
      SELECT sku_id, '库存调整单' AS reason FROM public.inventory_adjustments WHERE sku_id=ANY($1::bigint[])
      UNION ALL
      SELECT sku_id, '采购单' AS reason FROM public.purchase_order_items WHERE sku_id=ANY($1::bigint[])
      UNION ALL
      SELECT sku_id, '收货单' AS reason FROM public.receipt_items WHERE sku_id=ANY($1::bigint[])
      UNION ALL
      SELECT sku_id, '移仓单' AS reason FROM public.inventory_transfer_items WHERE sku_id=ANY($1::bigint[])
      UNION ALL
      SELECT sku_id, '发货单' AS reason FROM public.inventory_shipment_items WHERE sku_id=ANY($1::bigint[])
      UNION ALL
      SELECT sku_id, '补货建议' AS reason FROM public.purchase_suggestions WHERE sku_id=ANY($1::bigint[])
    ) used`,
    skuIds,
  );
  const bySku = new Map<string, string[]>();
  for (const item of blockers) {
    const key = String(item.sku_id);
    const list = bySku.get(key) || [];
    list.push(String(item.reason));
    bySku.set(key, list);
  }
  return bySku;
}

/** 锁定并校验待删除 SKU（可由库存明细单独删 SKU 或商品档案联动删商品调用）。 */
export async function lockDeletableSkus(
  tx: Tx,
  skus: Row[],
  options: { code: "SKU_IN_USE" | "PRODUCT_IN_USE"; labelFor: (sku: Row) => string; suffixHint?: string },
): Promise<PreparedSkuDeletion> {
  if (!skus.length) return { skus: [], references: [] };
  const skuIds = skus.map((item) => String(item.id));
  const blockers = await findSkuDeletionBlockers(tx, skuIds);
  if (blockers.size) {
    const blockedSkus = skus.filter((item) => blockers.has(String(item.id)));
    const labels = [...new Set(blockedSkus.map(options.labelFor))].slice(0, 3);
    const reasons = [...new Set(blockedSkus.flatMap((item) => blockers.get(String(item.id)) || []))];
    const more = blockedSkus.length > labels.length ? ` 等` : "";
    const hint = options.suffixHint ? `；${options.suffixHint}` : "";
    fail(
      options.code,
      `${options.code === "PRODUCT_IN_USE" ? "商品" : "商品编码"}「${labels.join("、")}」${more}已关联${reasons.join("、")}，不能删除${hint}。`,
      409,
    );
  }
  const references = await rows(
    tx,
    "SELECT * FROM public.inventory_sku_references WHERE sku_id=ANY($1::bigint[]) ORDER BY id FOR UPDATE",
    skuIds,
  );
  return { skus, references };
}

/** 在已通过业务单据校验后，原子清理空 SKU 及其参考信息与全零余额占位记录。 */
export async function purgeUnlinkedSkus(
  tx: Tx,
  prepared: PreparedSkuDeletion,
  errorCode: "SKU_IN_USE" | "PRODUCT_IN_USE",
) {
  if (!prepared.skus.length) return;
  const skuIds = prepared.skus.map((item) => String(item.id));
  try {
    await rows(tx, "DELETE FROM public.inventory_sku_references WHERE sku_id=ANY($1::bigint[])", skuIds);
    await rows(
      tx,
      "DELETE FROM public.inventory_balances WHERE sku_id=ANY($1::bigint[]) AND physical_qty=0 AND reserved_qty=0 AND damaged_qty=0",
      skuIds,
    );
    await rows(tx, "DELETE FROM public.skus WHERE id=ANY($1::bigint[])", skuIds);
  } catch (error) {
    if (pgCode(error) === "23503") {
      fail(
        errorCode,
        errorCode === "PRODUCT_IN_USE"
          ? "所选商品仍被其他业务记录引用，不能删除；如需停用请将状态改为停用或归档。"
          : "所选 SKU 仍被其他业务记录引用，不能删除。",
        409,
      );
    }
    throw error;
  }
}

/** 库存明细批量删除未关联业务单据与库存流水的 SKU（不删除商品档案主记录）。 */
export async function deleteInventorySkus(c: Context, input: unknown) {
  requirePermission(c.actor, "product.update");
  const body = parse(deleteSkusInput, input);
  const uniqueIds = [...new Set(body.skuIds)];
  if (uniqueIds.length !== body.skuIds.length) {
    fail("VALIDATION_ERROR", "同一操作不能重复包含相同的 SKU", 400);
  }
  return command(c, "inventory/skus/delete", body, async (tx) => {
    await rows(tx, "SELECT pg_advisory_xact_lock(91002)::text");
    const locked = await rows(
      tx,
      "SELECT s.*, p.style_no FROM public.skus s JOIN public.products p ON p.id=s.product_id WHERE s.id=ANY($1::bigint[]) ORDER BY s.id FOR UPDATE OF s",
      uniqueIds,
    );
    if (locked.length !== uniqueIds.length) {
      fail("EDIT_CONFLICT", "部分选中的 SKU 已被删除或不存在，请刷新后核对；本次未删除任何记录", 409);
    }
    const prepared = await lockDeletableSkus(tx, locked, {
      code: "SKU_IN_USE",
      labelFor: (sku) => String(sku.sku_code || sku.id),
    });
    await purgeUnlinkedSkus(tx, prepared, "SKU_IN_USE");
    const refBySku = new Map(prepared.references.map((item) => [String(item.sku_id), item]));
    const auditEntries = prepared.skus.map((sku) => ({
      id: String(sku.id),
      before: { ...sku, reference: refBySku.get(String(sku.id)) ?? null },
      after: null,
      reason: "库存明细删除 SKU",
    }));
    await rows(
      tx,
      `INSERT INTO public.audit_logs(actor_id,actor_label,action,entity_type,entity_id,request_id,before_data,after_data,reason)
       SELECT $1::bigint,$2,'DELETE','skus',entry.id::bigint,$3,entry.before,entry.after,entry.reason
       FROM jsonb_to_recordset($4::jsonb) AS entry(id text,before jsonb,after jsonb,reason text)`,
      c.actor.id,
      c.actor.displayName,
      c.requestId,
      JSON.stringify(json(auditEntries)),
    );
    return {
      deletedCount: prepared.skus.length,
      deletedIds: prepared.skus.map((item) => String(item.id)),
    };
  });
}
