/**
 * 全站跨模块业务互通工具集：
 * 将选款登记、竞品分析、商品档案 SKU、补货建议/采购/供应商、SOP 与协作表格、AIGC 创作资产库
 * 以及跨 5 大模块的一站式「款号 360° 穿透查询」统一接入小序工具链（严格受当前用户 RBAC 权限约束）。
 */
import { z } from "zod";
import { db, one, rows, type Row } from "../../../../../packages/database/src/index.js";
import type { AssistantEvidence } from "../../../../../packages/contracts/src/personal-assistant.js";
import { parse, requirePermission, type Context } from "../../core.js";
import { inventorySummary } from "../inventory/summary.js";
import type { AssistantToolSession } from "./assistant-tools.js";

type ToolDefinition = {
  type: "function";
  function: { name: string; description: string; parameters: Row };
};

const defTool = (
  name: string,
  description: string,
  properties: Row,
  required: string[],
): ToolDefinition => ({
  type: "function",
  function: {
    name,
    description,
    parameters: {
      type: "object",
      additionalProperties: false,
      properties,
      required,
    },
  },
});

const escapeLike = (raw: string) =>
  raw.trim().replace(/[\\%_]/g, "\\$&");

const fmtMoney = (v: unknown) => {
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() ? Number(v) : NaN;
  return Number.isFinite(n) ? `¥${n.toFixed(2)}` : "未填写";
};

const isMissingTable = (err: unknown) => {
  const e = err as { code?: string; message?: string } | undefined;
  return e?.code === "42P01" || /does not exist/i.test(String(e?.message || ""));
};

const SELECTION_STATUS_LABELS: Record<string, string> = {
  PENDING: "待选",
  SELECTED: "已选中",
  REVIEW: "待复核",
  REJECTED: "已淘汰",
};

const PO_STATUS_LABELS: Record<string, string> = {
  DRAFT: "草稿",
  PENDING_CONFIRMATION: "待确认",
  CONFIRMED: "已确认",
  IN_PRODUCTION: "生产中",
  SHIPPED: "已发货",
  PARTIALLY_RECEIVED: "部分到货",
  COMPLETED: "已完成",
  CANCELLED: "已取消",
};

const SUGGESTION_STATUS_LABELS: Record<string, string> = {
  PENDING: "待处理",
  ACCEPTED: "已采纳",
  MODIFIED: "已调整",
  IGNORED: "已忽略",
  CONVERTED: "已转采购",
};

/** 列出当前登录账号有权使用的全站跨模块互通工具定义。 */
export function siteInterconnectToolDefinitions(c: Context): ToolDefinition[] {
  const perms = c.actor.permissions;
  const hasSupplyPerm =
    perms.includes("purchase.read") ||
    perms.includes("supply.manage") ||
    perms.includes("supply.purchase") ||
    perms.includes("supply.reconcile");
  const hasAnyStyleDomain =
    perms.includes("product.read") ||
    perms.includes("inventory.read") ||
    perms.includes("analytics.read") ||
    perms.includes("selection.read") ||
    perms.includes("purchase.read");

  return [
    ...(perms.includes("selection.read")
      ? [
          defTool(
            "query_style_selections",
            "查询站内「选款登记」池中的款式资料、选款状态分布（待选/已选中/待复核/已淘汰）、预估成本与备注。可按款号/品名关键词或状态筛选。",
            {
              query: {
                type: "string",
                description: "款号、品名或备注关键词；查整体概况传空字符串",
              },
              status: {
                type: "string",
                enum: ["ALL", "PENDING", "SELECTED", "REVIEW", "REJECTED"],
                description: "按选款状态筛选，默认 ALL",
              },
            },
            ["query", "status"],
          ),
        ]
      : []),
    ...(perms.includes("analytics.read")
      ? [
          defTool(
            "query_competitors",
            "查询站内「竞品分析」监控的品牌清单、最新快照日期、价格带与热销 TOP 商品信息，用于对标竞品定价、品类与材质。",
            {
              brand: {
                type: "string",
                description: "指定竞品品牌名（如帕罗、米皇、笑涵阁等），查全部品牌汇总传空字符串",
              },
              keyword: {
                type: "string",
                description: "可选商品标题/材质关键词（如真丝、连衣裙、风衣），无则传空字符串",
              },
            },
            ["brand", "keyword"],
          ),
        ]
      : []),
    ...(perms.includes("product.read")
      ? [
          defTool(
            "query_products_archive",
            "查询站内「商品档案」主数据，包括款号、品名、品牌、类目、吊牌价、年份季节及颜色尺码 SKU 明细与成本价。",
            {
              query: {
                type: "string",
                description: "款号、品名、SKU 编码或条码关键词；查最近建档商品传空字符串",
              },
            },
            ["query"],
          ),
        ]
      : []),
    ...(hasSupplyPerm
      ? [
          defTool(
            "query_supply_and_purchases",
            "一站式查询供应链「补货建议」「采购订单与到货进度」「供应商档案与提报商品」真实数据。",
            {
              scope: {
                type: "string",
                enum: ["all", "suggestions", "purchases", "suppliers"],
                description: "查询范围：all（全部汇总）、suggestions（补货建议）、purchases（采购单）、suppliers（供应商）",
              },
              query: {
                type: "string",
                description: "可选款号、SKU、采购单号或供应商关键词，查全盘汇总传空字符串",
              },
            },
            ["scope", "query"],
          ),
        ]
      : []),
    ...(perms.includes("project.read")
      ? [
          defTool(
            "query_collaboration_hub",
            "查询站内「SOP 标准流程」步骤规范与「协作表格」目录，便于核对岗位流程或查找协作表。",
            {
              query: {
                type: "string",
                description: "SOP 名称、部门、步骤关键词或协作表名称，查全部列表传空字符串",
              },
            },
            ["query"],
          ),
        ]
      : []),
    ...(perms.includes("aigc.use")
      ? [
          defTool(
            "query_creative_assets",
            "查询当前账号在「AIGC 创作中心 / 创作资产库」中已维护的数字人角色、服饰/道具/场景参考图资产与已克隆音色清单。",
            {
              query: {
                type: "string",
                description: "角色名、服饰/场景/音色关键词，查全部资产库概况传空字符串",
              },
            },
            ["query"],
          ),
        ]
      : []),
    ...(hasAnyStyleDomain
      ? [
          defTool(
            "query_style_360",
            "全站跨模块一站式「款号/商品 360° 全景穿透查询」：一次调用并发聚合该款号在商品档案 SKU、聚水潭总仓库存、魔方罗盘近15天销量转化、选款登记池及补货/在途采购中的真实数据（严格按当前账号权限返回），用于全面复盘单款表现或补货决策。",
            {
              styleNo: {
                type: "string",
                description: "具体款号、货号或商品编码关键词（至少2个字符）",
              },
            },
            ["styleNo"],
          ),
        ]
      : []),
  ];
}

export const SITE_INTERCONNECT_TOOL_NAMES = new Set([
  "query_style_selections",
  "query_competitors",
  "query_products_archive",
  "query_supply_and_purchases",
  "query_collaboration_hub",
  "query_creative_assets",
  "query_style_360",
]);

/** 执行全站跨模块互通工具并返回结构化证据与明细。 */
export async function executeSiteInterconnectTool(
  c: Context,
  name: string,
  input: unknown,
  evidence: AssistantEvidence,
  session: AssistantToolSession,
): Promise<unknown> {
  if (name === "query_style_selections") {
    requirePermission(c.actor, "selection.read");
    const { query, status } = parse(
      z
        .object({
          query: z.string().trim().max(80).default(""),
          status: z
            .enum(["ALL", "PENDING", "SELECTED", "REVIEW", "REJECTED"])
            .default("ALL"),
        })
        .strict(),
      input,
    );
    const params: unknown[] = [];
    const where: string[] = [];
    if (status !== "ALL") {
      params.push(status);
      where.push(`s.selection_status=$${params.length}`);
    }
    if (query) {
      params.push(`%${escapeLike(query)}%`);
      const p = `$${params.length}`;
      where.push(
        `(s.style_no ILIKE ${p} ESCAPE '\\' OR s.name ILIKE ${p} ESCAPE '\\' OR coalesce(s.remark,'') ILIKE ${p} ESCAPE '\\')`,
      );
    }
    const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";
    const [counts, items] = await Promise.all([
      rows(
        db,
        `SELECT selection_status, count(*)::int AS cnt FROM style_selections s ${whereSql} GROUP BY selection_status`,
        ...params,
      ),
      rows(
        db,
        `SELECT s.id, s.style_no, s.name, s.selection_status, s.estimated_cost, s.planned_sample_at, s.remark, s.updated_at,
                c.name AS category_name, sup.name AS supplier_name
         FROM style_selections s
         LEFT JOIN categories c ON c.id=s.category_id
         LEFT JOIN suppliers sup ON sup.id=s.supplier_id
         ${whereSql}
         ORDER BY s.updated_at DESC, s.id DESC
         LIMIT 12`,
        ...params,
      ),
    ]);
    const total = counts.reduce((sum, r) => sum + Number(r.cnt || 0), 0);
    const dist = counts
      .map(
        (r) =>
          `${SELECTION_STATUS_LABELS[String(r.selection_status)] || r.selection_status} ${r.cnt} 款`,
      )
      .join("，");
    evidence.title = query ? `选款登记查询 · ${query}` : "选款登记池概况";
    evidence.href = "/style-selections";
    evidence.summary = total
      ? `共匹配 ${total} 款（${dist}），展示最近更新的前 ${items.length} 款。`
      : "未查到符合条件的选款登记记录。";
    evidence.rows = items.map((r) => ({
      label: `${r.style_no} · ${r.name}`,
      value: `${SELECTION_STATUS_LABELS[String(r.selection_status)] || r.selection_status} · 预估成本 ${fmtMoney(r.estimated_cost)}${r.category_name ? ` · ${r.category_name}` : ""}${r.supplier_name ? ` · ${r.supplier_name}` : ""}`,
    }));
    session.evidence.push(evidence);
    return {
      ...evidence,
      total,
      statusCounts: counts,
      items: items.map((r) => ({
        id: String(r.id),
        styleNo: r.style_no,
        name: r.name,
        status: SELECTION_STATUS_LABELS[String(r.selection_status)] || r.selection_status,
        estimatedCost: r.estimated_cost,
        category: r.category_name || null,
        supplier: r.supplier_name || null,
        plannedSampleAt: r.planned_sample_at || null,
        remark: r.remark || "",
      })),
    };
  }

  if (name === "query_competitors") {
    requirePermission(c.actor, "analytics.read");
    const { brand, keyword } = parse(
      z
        .object({
          brand: z.string().trim().max(40).default(""),
          keyword: z.string().trim().max(60).default(""),
        })
        .strict(),
      input,
    );
    const brandParams: unknown[] = [];
    const brandWhere = brand
      ? (brandParams.push(`%${escapeLike(brand)}%`),
        `WHERE b.name ILIKE $1 ESCAPE '\\'`)
      : "";
    const brands = await rows(
      db,
      `SELECT b.id, b.name, b.is_own, b.brand_sn
       FROM competitor_brands b
       ${brandWhere}
       ORDER BY b.is_own DESC, b.id ASC
       LIMIT 20`,
      ...brandParams,
    );
    const ids = brands.map((b) => b.id);
    const snaps = ids.length
      ? await rows(
          db,
          `SELECT DISTINCT ON (brand_id) brand_id, source, as_of_date, scope, products
           FROM competitor_snapshots
           WHERE brand_id = ANY($1::bigint[])
           ORDER BY brand_id, as_of_date DESC, id DESC`,
          ids,
        )
      : [];
    const snapMap = new Map(snaps.map((s) => [String(s.brand_id), s]));
    const kwLower = keyword.toLowerCase();
    const summaries = brands.map((b) => {
      const snap = snapMap.get(String(b.id));
      const allProducts = Array.isArray(snap?.products)
        ? (snap.products as Row[])
        : [];
      const matched = kwLower
        ? allProducts.filter((p) =>
            JSON.stringify(p).toLowerCase().includes(kwLower),
          )
        : allProducts;
      const prices = matched
        .map((p) => Number(p.price ?? p.salePrice ?? p.vipPrice ?? NaN))
        .filter((n) => Number.isFinite(n) && n > 0);
      const minPrice = prices.length ? Math.min(...prices) : null;
      const maxPrice = prices.length ? Math.max(...prices) : null;
      return {
        brand: String(b.name),
        isOwn: Boolean(b.is_own),
        asOfDate: snap?.as_of_date ? String(snap.as_of_date).slice(0, 10) : null,
        totalProducts: allProducts.length,
        matchedProducts: matched.length,
        priceRange:
          minPrice != null && maxPrice != null
            ? `¥${minPrice.toFixed(0)}~¥${maxPrice.toFixed(0)}`
            : "暂无价格数据",
        topSamples: matched.slice(0, 5).map((p) => ({
          title: String(p.title || p.name || p.productName || "").slice(0, 60),
          price: p.price ?? p.salePrice ?? p.vipPrice ?? null,
          material: p.material || p.fabric || null,
        })),
      };
    });
    evidence.title = brand
      ? `竞品分析 · ${brand}`
      : keyword
        ? `竞品分析 · 关键词「${keyword}」`
        : "竞品品牌监控概况";
    evidence.href = "/analytics/competitors";
    evidence.summary = summaries.length
      ? `已核对 ${summaries.length} 个监控品牌，共找到 ${snaps.length} 份最新竞品快照。`
      : "未找到匹配的监控品牌。";
    evidence.rows = summaries.slice(0, 10).map((s) => ({
      label: `${s.brand}${s.isOwn ? "（自有品牌）" : ""}`,
      value: s.asOfDate
        ? `快照 ${s.asOfDate} · ${s.matchedProducts}/${s.totalProducts} 款 · 价格带 ${s.priceRange}`
        : "暂无已采集快照",
    }));
    session.evidence.push(evidence);
    return { ...evidence, brands: summaries };
  }

  if (name === "query_products_archive") {
    requirePermission(c.actor, "product.read");
    const { query } = parse(
      z.object({ query: z.string().trim().max(80).default("") }).strict(),
      input,
    );
    const params: unknown[] = [];
    const whereSql = query
      ? (params.push(`%${escapeLike(query)}%`),
        `WHERE p.style_no ILIKE $1 ESCAPE '\\' OR p.name ILIKE $1 ESCAPE '\\' OR EXISTS (SELECT 1 FROM skus s WHERE s.product_id=p.id AND (s.sku_code ILIKE $1 ESCAPE '\\' OR coalesce(s.barcode,'') ILIKE $1 ESCAPE '\\'))`)
      : "";
    const products = await rows(
      db,
      `SELECT p.id, p.style_no, p.name, p.year, p.season, p.tag_price, p.status,
              b.name AS brand_name, c.name AS category_name, sup.name AS supplier_name,
              (SELECT count(*)::int FROM skus s WHERE s.product_id=p.id) AS sku_count
       FROM products p
       LEFT JOIN brands b ON b.id=p.brand_id
       LEFT JOIN categories c ON c.id=p.category_id
       LEFT JOIN suppliers sup ON sup.id=p.default_supplier_id
       ${whereSql}
       ORDER BY p.updated_at DESC, p.id DESC
       LIMIT 10`,
      ...params,
    );
    const productIds = products.map((p) => p.id);
    const skuList = productIds.length
      ? await rows(
          db,
          `SELECT product_id, sku_code, barcode, color_name, size_name, cost_price, status
           FROM skus
           WHERE product_id = ANY($1::bigint[])
           ORDER BY id ASC
           LIMIT 40`,
          productIds,
        )
      : [];
    const skusByProduct = new Map<string, Row[]>();
    for (const s of skuList) {
      const key = String(s.product_id);
      const list = skusByProduct.get(key) || [];
      list.push(s);
      skusByProduct.set(key, list);
    }
    evidence.title = query ? `商品档案 · ${query}` : "商品档案最近建档";
    evidence.href =
      products.length === 1 ? `/products/${products[0].id}` : "/products";
    evidence.summary = products.length
      ? `匹配 ${products.length} 个商品主档（含 ${skuList.length} 条展示 SKU 明细）。`
      : "商品档案中未查到匹配款式。";
    evidence.rows = products.map((p) => ({
      label: `${p.style_no} · ${p.name}`,
      value: `吊牌价 ${fmtMoney(p.tag_price)} · ${p.sku_count} 个 SKU${p.category_name ? ` · ${p.category_name}` : ""}${p.season ? ` · ${p.year || ""}${p.season}` : ""}`,
      href: `/products/${p.id}`,
    }));
    session.evidence.push(evidence);
    return {
      ...evidence,
      products: products.map((p) => ({
        id: String(p.id),
        styleNo: p.style_no,
        name: p.name,
        brand: p.brand_name || null,
        category: p.category_name || null,
        supplier: p.supplier_name || null,
        year: p.year,
        season: p.season,
        tagPrice: p.tag_price,
        status: p.status,
        skuCount: p.sku_count,
        skus: (skusByProduct.get(String(p.id)) || []).slice(0, 8).map((s) => ({
          skuCode: s.sku_code,
          barcode: s.barcode,
          color: s.color_name,
          size: s.size_name,
          costPrice: s.cost_price,
          status: s.status,
        })),
      })),
    };
  }

  if (name === "query_supply_and_purchases") {
    const perms = c.actor.permissions;
    const canPurchase = perms.includes("purchase.read");
    const canSupply =
      perms.includes("supply.manage") ||
      perms.includes("supply.purchase") ||
      perms.includes("supply.reconcile") ||
      perms.includes("supply.review");
    if (!canPurchase && !canSupply) {
      requirePermission(c.actor, "purchase.read");
    }
    const { scope, query } = parse(
      z
        .object({
          scope: z
            .enum(["all", "suggestions", "purchases", "suppliers"])
            .default("all"),
          query: z.string().trim().max(80).default(""),
        })
        .strict(),
      input,
    );
    const like = query ? `%${escapeLike(query)}%` : "";
    const out: Record<string, unknown> = {};
    const detailRows: Array<{ label: string; value: string }> = [];
    const summaryParts: string[] = [];

    if (canPurchase && (scope === "all" || scope === "suggestions")) {
      const sugParams: unknown[] = like ? [like] : [];
      const sugWhere = like
        ? `WHERE (s.sku_code ILIKE $1 ESCAPE '\\' OR p.style_no ILIKE $1 ESCAPE '\\' OR p.name ILIKE $1 ESCAPE '\\')`
        : "";
      const [cntRow, list] = await Promise.all([
        one(
          db,
          `SELECT count(*)::int AS total,
                  count(*) FILTER (WHERE ps.status='PENDING')::int AS pending,
                  coalesce(sum(ps.suggested_qty) FILTER (WHERE ps.status='PENDING'),0)::int AS pending_qty
           FROM purchase_suggestions ps
           JOIN skus s ON s.id=ps.sku_id
           JOIN products p ON p.id=s.product_id
           ${sugWhere}`,
          ...sugParams,
        ),
        rows(
          db,
          `SELECT ps.id, ps.status, ps.risk_level, ps.available_qty_snapshot, ps.in_transit_qty_snapshot,
                  ps.sales_7d_snapshot, ps.suggested_qty, s.sku_code, p.style_no, p.name AS product_name
           FROM purchase_suggestions ps
           JOIN skus s ON s.id=ps.sku_id
           JOIN products p ON p.id=s.product_id
           ${sugWhere}
           ORDER BY CASE WHEN ps.status='PENDING' THEN 0 ELSE 1 END, ps.suggested_qty DESC, ps.id DESC
           LIMIT 8`,
          ...sugParams,
        ),
      ]);
      summaryParts.push(
        `补货建议待处理 ${cntRow?.pending ?? 0} 条（建议补货 ${cntRow?.pending_qty ?? 0} 件）`,
      );
      out.suggestions = { summary: cntRow, items: list };
      for (const r of list.slice(0, 4)) {
        detailRows.push({
          label: `补货建议 · ${r.style_no} (${r.sku_code})`,
          value: `${SUGGESTION_STATUS_LABELS[String(r.status)] || r.status} · 建议 ${r.suggested_qty} 件 · 可用 ${r.available_qty_snapshot} / 在途 ${r.in_transit_qty_snapshot} / 7日销 ${r.sales_7d_snapshot}`,
        });
      }
    }

    if (canPurchase && (scope === "all" || scope === "purchases")) {
      const poParams: unknown[] = like ? [like] : [];
      const poWhere = like
        ? `WHERE (po.po_no ILIKE $1 ESCAPE '\\' OR sup.name ILIKE $1 ESCAPE '\\' OR EXISTS(SELECT 1 FROM purchase_order_items pi JOIN skus s ON s.id=pi.sku_id JOIN products p ON p.id=s.product_id WHERE pi.purchase_order_id=po.id AND (p.style_no ILIKE $1 ESCAPE '\\' OR s.sku_code ILIKE $1 ESCAPE '\\')))`
        : "";
      const [poStat, orders] = await Promise.all([
        one(
          db,
          `SELECT count(*)::int AS total,
                  count(*) FILTER (WHERE po.status NOT IN ('COMPLETED','CANCELLED'))::int AS active,
                  coalesce(sum(po.total_qty) FILTER (WHERE po.status NOT IN ('COMPLETED','CANCELLED')),0)::int AS active_qty
           FROM purchase_orders po
           JOIN suppliers sup ON sup.id=po.supplier_id
           ${poWhere}`,
          ...poParams,
        ),
        rows(
          db,
          `SELECT po.po_no, po.status, po.total_qty, po.total_amount, po.expected_delivery_at, sup.name AS supplier_name
           FROM purchase_orders po
           JOIN suppliers sup ON sup.id=po.supplier_id
           ${poWhere}
           ORDER BY po.updated_at DESC, po.id DESC
           LIMIT 8`,
          ...poParams,
        ),
      ]);
      summaryParts.push(
        `进行中采购单 ${poStat?.active ?? 0} 单（在途/在产 ${poStat?.active_qty ?? 0} 件）`,
      );
      out.purchases = { summary: poStat, items: orders };
      for (const o of orders.slice(0, 4)) {
        detailRows.push({
          label: `采购单 · ${o.po_no} (${o.supplier_name})`,
          value: `${PO_STATUS_LABELS[String(o.status)] || o.status} · ${o.total_qty} 件 · ${fmtMoney(o.total_amount)}`,
        });
      }
    }

    if (canSupply && (scope === "all" || scope === "suppliers")) {
      try {
        const supParams: unknown[] = like ? [like] : [];
        const supWhere = like
          ? `WHERE coalesce(effective->>'company', draft->>'company', '') ILIKE $1 ESCAPE '\\' OR coalesce(effective->>'shortName', draft->>'shortName', '') ILIKE $1 ESCAPE '\\'`
          : "";
        const accounts = await rows(
          db,
          `SELECT id, state, coalesce(effective->>'shortName', draft->>'shortName', effective->>'company', draft->>'company', '未命名供应商') AS name, updated_at
           FROM supply_accounts
           ${supWhere}
           ORDER BY updated_at DESC
           LIMIT 8`,
          ...supParams,
        );
        summaryParts.push(`协同供应商档案 ${accounts.length} 家（展示前 8）`);
        out.suppliers = accounts;
        for (const a of accounts.slice(0, 4)) {
          detailRows.push({
            label: `供应商 · ${a.name}`,
            value: `状态 ${a.state}`,
          });
        }
      } catch (err) {
        if (!isMissingTable(err)) throw err;
      }
    }

    evidence.title = query
      ? `供应链与采购查询 · ${query}`
      : "供应链与采购实时概况";
    evidence.href = "/operations";
    evidence.summary = summaryParts.length
      ? `${summaryParts.join("；")}。`
      : "暂无符合条件的供应链记录。";
    evidence.rows = detailRows;
    session.evidence.push(evidence);
    return { ...evidence, ...out };
  }

  if (name === "query_collaboration_hub") {
    requirePermission(c.actor, "project.read");
    const { query } = parse(
      z.object({ query: z.string().trim().max(80).default("") }).strict(),
      input,
    );
    const like = query ? `%${escapeLike(query)}%` : "";
    const [sops, tables] = await Promise.all([
      rows(
        db,
        like
          ? `SELECT id, name, department, description, steps, updated_at FROM project_sops WHERE name ILIKE $1 ESCAPE '\\' OR department ILIKE $1 ESCAPE '\\' OR description ILIKE $1 ESCAPE '\\' ORDER BY updated_at DESC LIMIT 8`
          : `SELECT id, name, department, description, steps, updated_at FROM project_sops ORDER BY updated_at DESC LIMIT 8`,
        ...(like ? [like] : []),
      ),
      rows(
        db,
        like
          ? `SELECT id, name, created_at FROM project_tables WHERE name ILIKE $1 ESCAPE '\\' ORDER BY id DESC LIMIT 8`
          : `SELECT id, name, created_at FROM project_tables ORDER BY id DESC LIMIT 8`,
        ...(like ? [like] : []),
      ),
    ]);
    evidence.title = query
      ? `SOP 与协作表格 · ${query}`
      : "团队 SOP 流程与协作表格";
    evidence.href = sops.length && !tables.length ? "/sops" : "/project-tables";
    evidence.summary = `命中 ${sops.length} 份 SOP 流程、${tables.length} 张协作表格。`;
    evidence.rows = [
      ...sops.slice(0, 5).map((s) => ({
        label: `SOP · ${s.name}（${s.department}）`,
        value: `${String(s.description || "").slice(0, 60) || "标准流程"}（共 ${Array.isArray(s.steps) ? s.steps.length : 0} 步）`,
        href: "/sops",
      })),
      ...tables.slice(0, 5).map((t) => ({
        label: `协作表格 · ${t.name}`,
        value: `编号 #${t.id}`,
        href: `/project-tables/${t.id}`,
      })),
    ];
    session.evidence.push(evidence);
    return {
      ...evidence,
      sops: sops.map((s) => ({
        id: String(s.id),
        name: s.name,
        department: s.department,
        description: s.description,
        steps: Array.isArray(s.steps)
          ? (s.steps as Row[]).map((st) => ({
              name: st.name,
              description: st.description,
            }))
          : [],
      })),
      tables: tables.map((t) => ({
        id: String(t.id),
        name: t.name,
        href: `/project-tables/${t.id}`,
      })),
    };
  }

  if (name === "query_creative_assets") {
    requirePermission(c.actor, "aigc.use");
    const { query } = parse(
      z.object({ query: z.string().trim().max(80).default("") }).strict(),
      input,
    );
    const like = query ? `%${escapeLike(query)}%` : "";
    let characters: Row[] = [];
    let assets: Row[] = [];
    let voices: Row[] = [];
    try {
      characters = await rows(
        db,
        like
          ? `SELECT id, name, persona, voice_name, updated_at FROM public.digital_human_characters WHERE user_id=$1::bigint AND (name ILIKE $2 ESCAPE '\\' OR coalesce(persona,'') ILIKE $2 ESCAPE '\\') ORDER BY updated_at DESC LIMIT 8`
          : `SELECT id, name, persona, voice_name, updated_at FROM public.digital_human_characters WHERE user_id=$1::bigint ORDER BY updated_at DESC LIMIT 8`,
        c.actor.id,
        ...(like ? [like] : []),
      );
    } catch (err) {
      if (!isMissingTable(err)) throw err;
    }
    try {
      assets = await rows(
        db,
        like
          ? `SELECT id, kind, name, description, tags, updated_at FROM public.aigc_creative_assets WHERE user_id=$1::bigint AND (name ILIKE $2 ESCAPE '\\' OR coalesce(description,'') ILIKE $2 ESCAPE '\\') ORDER BY updated_at DESC LIMIT 10`
          : `SELECT id, kind, name, description, tags, updated_at FROM public.aigc_creative_assets WHERE user_id=$1::bigint ORDER BY updated_at DESC LIMIT 10`,
        c.actor.id,
        ...(like ? [like] : []),
      );
    } catch (err) {
      if (!isMissingTable(err)) throw err;
    }
    try {
      voices = await rows(
        db,
        like
          ? `SELECT id, name, model, status, created_at FROM public.commerce_bailian_voices WHERE user_id=$1::bigint AND deleted_at IS NULL AND deleting_at IS NULL AND name ILIKE $2 ESCAPE '\\' ORDER BY created_at DESC LIMIT 8`
          : `SELECT id, name, model, status, created_at FROM public.commerce_bailian_voices WHERE user_id=$1::bigint AND deleted_at IS NULL AND deleting_at IS NULL ORDER BY created_at DESC LIMIT 8`,
        c.actor.id,
        ...(like ? [like] : []),
      );
    } catch (err) {
      if (!isMissingTable(err)) throw err;
    }

    const kindMap: Record<string, string> = {
      garment: "服饰库",
      prop: "道具库",
      scene: "场景库",
    };
    evidence.title = query
      ? `创作资产库 · ${query}`
      : "AIGC 创作资产库概况";
    evidence.href = "/aigc";
    evidence.summary = `已找到数字人角色 ${characters.length} 个、服饰/道具/场景素材 ${assets.length} 项、克隆音色 ${voices.length} 个。`;
    evidence.rows = [
      ...characters.slice(0, 4).map((ch) => ({
        label: `数字人 · ${ch.name}`,
        value: `${String(ch.persona || "角色档案").slice(0, 50)}${ch.voice_name ? ` · 音色 ${ch.voice_name}` : ""}`,
      })),
      ...assets.slice(0, 4).map((a) => ({
        label: `${kindMap[String(a.kind)] || "素材"} · ${a.name}`,
        value: String(a.description || "已入库参考素材").slice(0, 60),
      })),
      ...voices.slice(0, 4).map((v) => ({
        label: `克隆音色 · ${v.name}`,
        value: `状态 ${v.status}`,
      })),
    ];
    session.evidence.push(evidence);
    return {
      ...evidence,
      characters,
      assets,
      voices,
    };
  }

  if (name === "query_style_360") {
    const { styleNo } = parse(
      z.object({ styleNo: z.string().trim().min(2).max(80) }).strict(),
      input,
    );
    const perms = c.actor.permissions;
    const like = `%${escapeLike(styleNo)}%`;
    const sections: Record<string, unknown> = {};
    const detailRows: Array<{ label: string; value: string; href?: string }> = [];
    const summaryParts: string[] = [];

    const tasks: Array<Promise<void>> = [];

    if (perms.includes("product.read")) {
      tasks.push(
        (async () => {
          const list = await rows(
            db,
            `SELECT p.id, p.style_no, p.name, p.tag_price, p.year, p.season, p.status,
                    c.name AS category_name, b.name AS brand_name,
                    (SELECT count(*)::int FROM skus s WHERE s.product_id=p.id) AS sku_count
             FROM products p
             LEFT JOIN categories c ON c.id=p.category_id
             LEFT JOIN brands b ON b.id=p.brand_id
             WHERE p.style_no ILIKE $1 ESCAPE '\\' OR p.name ILIKE $1 ESCAPE '\\'
             ORDER BY p.updated_at DESC LIMIT 5`,
            like,
          );
          sections.productArchive = list;
          if (list.length) {
            const first = list[0];
            summaryParts.push(
              `商品档案命中 ${list.length} 款（${first.style_no}，吊牌价 ${fmtMoney(first.tag_price)}，${first.sku_count} 个 SKU）`,
            );
            detailRows.push({
              label: `商品档案 · ${first.style_no}`,
              value: `${first.name} · 吊牌价 ${fmtMoney(first.tag_price)} · ${first.sku_count} SKU`,
              href: `/products/${first.id}`,
            });
          } else {
            summaryParts.push("商品档案暂未建档");
          }
        })(),
      );
    }

    if (perms.includes("analytics.read")) {
      tasks.push(
        (async () => {
          const { dashboard } = await import("../analytics/service.js");
          const res = await dashboard(
            { dimension: "style", days: 15, q: styleNo, page: 1, pageSize: 5 },
            db,
            10,
          );
          sections.compass15d = res.empty ? null : res.summary;
          if (!res.empty && res.summary) {
            const s = res.summary as Row;
            const sales = typeof s.salesAmount === "number" ? `¥${s.salesAmount.toFixed(2)}` : "缺失";
            const qty = typeof s.salesQty === "number" ? `${Math.round(s.salesQty)} 件` : "缺失";
            const ret = typeof s.returnRate === "number" ? `${(s.returnRate * 100).toFixed(1)}%` : "缺失";
            summaryParts.push(`近15天罗盘销售 ${sales}（${qty}，退货率 ${ret}）`);
            detailRows.push({
              label: "魔方罗盘 · 近15天",
              value: `销售额 ${sales} · 销量 ${qty} · 退货率 ${ret}`,
              href: "/analytics/compass",
            });
          } else {
            summaryParts.push("近15天罗盘无销售数据");
          }
        })(),
      );
    }

    if (perms.includes("inventory.read")) {
      tasks.push(
        (async () => {
          const inv = await inventorySummary(
            {
              stockSource: "jushuitan",
              dimension: "sku",
              q: styleNo,
              page: 1,
              pageSize: 8,
              referencePeriod: "30d",
            },
            db,
            c.actor.id,
          );
          const totals = (inv.totals ?? {}) as Record<string, number | null | undefined>;
          sections.inventory = {
            totalRows: inv.total,
            totals,
            source: inv.stock_source_info,
          };
          if (inv.total > 0) {
            const stock = totals.warehouse_total_qty ?? totals.physical_qty ?? totals.available_qty ?? "未知";
            const inc = totals.incoming_qty ?? totals.in_transit_qty ?? "未知";
            summaryParts.push(`聚水潭库存命中 ${inv.total} 条（实际库存 ${stock}，进货在途 ${inc}）`);
            detailRows.push({
              label: "聚水潭库存",
              value: `匹配 ${inv.total} 条 SKU · 实际库存 ${stock} · 进货仓 ${inc}`,
              href: "/operations/vip/inventory",
            });
          } else {
            summaryParts.push("聚水潭库存暂无匹配记录");
          }
        })(),
      );
    }

    if (perms.includes("selection.read")) {
      tasks.push(
        (async () => {
          const sels = await rows(
            db,
            `SELECT style_no, name, selection_status, estimated_cost, remark
             FROM style_selections
             WHERE style_no ILIKE $1 ESCAPE '\\' OR name ILIKE $1 ESCAPE '\\'
             ORDER BY updated_at DESC LIMIT 5`,
            like,
          );
          sections.styleSelections = sels;
          if (sels.length) {
            const st = SELECTION_STATUS_LABELS[String(sels[0].selection_status)] || sels[0].selection_status;
            summaryParts.push(`选款登记 ${sels.length} 条（状态：${st}，预估成本 ${fmtMoney(sels[0].estimated_cost)}）`);
            detailRows.push({
              label: "选款登记",
              value: `${sels[0].style_no} · ${st} · 预估成本 ${fmtMoney(sels[0].estimated_cost)}`,
              href: "/style-selections",
            });
          }
        })(),
      );
    }

    if (perms.includes("purchase.read")) {
      tasks.push(
        (async () => {
          const [sugs, pos] = await Promise.all([
            rows(
              db,
              `SELECT ps.status, ps.suggested_qty, s.sku_code
               FROM purchase_suggestions ps
               JOIN skus s ON s.id=ps.sku_id
               JOIN products p ON p.id=s.product_id
               WHERE p.style_no ILIKE $1 ESCAPE '\\' OR s.sku_code ILIKE $1 ESCAPE '\\'
               ORDER BY ps.id DESC LIMIT 6`,
              like,
            ),
            rows(
              db,
              `SELECT po.po_no, po.status, sum(pi.ordered_qty)::int AS ordered_qty, sum(pi.received_qty)::int AS received_qty
               FROM purchase_order_items pi
               JOIN purchase_orders po ON po.id=pi.purchase_order_id
               JOIN skus s ON s.id=pi.sku_id
               JOIN products p ON p.id=s.product_id
               WHERE p.style_no ILIKE $1 ESCAPE '\\' OR s.sku_code ILIKE $1 ESCAPE '\\'
               GROUP BY po.po_no, po.status, po.updated_at
               ORDER BY po.updated_at DESC LIMIT 5`,
              like,
            ),
          ]);
          sections.procurement = { suggestions: sugs, purchaseOrders: pos };
          if (sugs.length || pos.length) {
            summaryParts.push(`补货建议 ${sugs.length} 条、关联采购单 ${pos.length} 单`);
            detailRows.push({
              label: "补货与采购",
              value: `补货建议 ${sugs.length} 条 · 采购单 ${pos.length} 单`,
              href: "/operations",
            });
          }
        })(),
      );
    }

    await Promise.all(tasks);

    evidence.title = `全站款号 360° 穿透 · ${styleNo}`;
    evidence.href = "/analytics/compass";
    evidence.summary = summaryParts.length
      ? `${summaryParts.join("；")}。`
      : `未在已授权的全站业务模块中找到「${styleNo}」的相关记录。`;
    evidence.rows = detailRows;
    session.evidence.push(evidence);
    return {
      ...evidence,
      styleNo,
      sections,
    };
  }

  return null;
}
