import { z } from "zod";
import {
  audit,
  command,
  Context,
  fail,
  id,
  parse,
  requirePermission,
} from "../../core.js";
import {
  db,
  json,
  one,
  rows,
  Tx,
} from "../../../../../packages/database/src/index.js";
import {
  compassDimensions,
  compassMetrics,
  compassSortFields,
  compassRatios,
  compassRecordSchema,
  shiftCompassDate,
  shanghaiDate,
  parseCompassSearch,
} from "../../../../../packages/contracts/src/compass-analytics.js";

/** 后台 Worker 单批直传导入的最大记录数，外部 HTTP 分片接口仍保持 1000 上限 */
export const compassWorkerChunkLimit = 5000;

const dimensionSchema = z.enum(compassDimensions);
export const beginSchema = z
  .object({
    dimension: dimensionSchema,
    fileName: z.string().trim().min(1).max(255),
    fileHash: z.string().regex(/^[a-f0-9]{64}$/),
    startDate: z.iso.date(),
    endDate: z.iso.date(),
    expectedRows: z.number().int().min(1).max(200000),
    normalizationVersion: z.union([z.literal(1),z.literal(2),z.literal(3)]).default(1),
  })
  .strict();
export async function beginImport(c: Context, input: unknown) {
  requirePermission(c.actor, "analytics.manage");
  const b = parse(beginSchema, input);
  if (
    b.endDate > shiftCompassDate(shanghaiDate(), -1) ||
    b.startDate > b.endDate ||
    shiftCompassDate(b.startDate, 89) < b.endDate
  )
    fail("INVALID_PERIOD", "统计区间应在昨日以前，且不超过 90 天", 400);
  return command(c, "compass.begin", b, async (tx) => {
    await rows(
      tx,
      "SELECT pg_advisory_xact_lock(hashtextextended($1,0))::text",
      "compass:" + b.dimension + b.fileHash,
    );
    const old = await one(
      tx,
      "SELECT *, (SELECT count(*)::int FROM compass_records WHERE import_id=i.id) AS received_rows FROM compass_imports i WHERE dimension=$1 AND file_hash=$2 AND normalization_version=$3",
      b.dimension,
      b.fileHash,
      b.normalizationVersion,
    );
    if (old) {
      if (
        old.expected_rows !== b.expectedRows ||
        old.start_date.toISOString().slice(0, 10) !== b.startDate ||
        old.end_date.toISOString().slice(0, 10) !== b.endDate
      )
        fail("IMPORT_CONFLICT", "同一文件的导入信息不一致", 400);
      return old;
    }
    return one(
      tx,
      "INSERT INTO compass_imports(dimension,file_name,file_hash,start_date,end_date,expected_rows,imported_by,normalization_version) VALUES($1,$2,$3,$4::date,$5::date,$6,$7::bigint,$8) RETURNING *,0 AS received_rows",
      b.dimension,
      b.fileName,
      b.fileHash,
      b.startDate,
      b.endDate,
      b.expectedRows,
      c.actor.id,
      b.normalizationVersion,
    );
  });
}
export const chunkSchema = z
  .object({ records: z.array(compassRecordSchema).min(1).max(1000) })
  .strict();

export type AppendImportOptions = {
  trusted?: boolean;
  knownReceivedRows?: number;
};

type ImportBatchRecord = z.infer<typeof compassRecordSchema>;

/** 在已加锁事务内校验批次记录并通过单条 CTE 完成冲突检测与幂等写入 */
async function writeImportBatch(
  tx: Tx,
  importId: string,
  records: readonly ImportBatchRecord[],
  options?: AppendImportOptions,
) {
  const task = await one(
    tx,
    "SELECT * FROM compass_imports WHERE id=$1::bigint FOR UPDATE",
    importId,
  );
  if (!task) fail("NOT_FOUND", "导入任务不存在", 404);
  if (task.status !== "STAGING")
    return { receivedRows: task.expected_rows, complete: true };
  const start = task.start_date.toISOString().slice(0, 10),
    end = task.end_date.toISOString().slice(0, 10);
  const keys = new Set<string>();
  for (const row of records) {
    const expectedKey = JSON.stringify(
      task.dimension === "style"
        ? [row.spuId, row.styleNo]
        : task.dimension === "article"
          ? [row.productId, row.articleNo]
          : [row.productId, row.sizeId, row.barcode],
    );
    if (
      row.date < start ||
      row.date > end ||
      expectedKey !== row.entityKey ||
      !row.spuId ||
      !(task.dimension === "style"
        ? row.styleNo
        : task.dimension === "article"
          ? row.articleNo && row.productId
          : row.barcode && row.sizeId && row.productId)
    )
      fail("INVALID_RECORD", "数据行的日期、维度或平台 ID 不正确", 400);
    const key = row.date + row.entityKey;
    if (keys.has(key)) fail("DUPLICATE_ROW", "数据批次存在重复平台记录", 400);
    keys.add(key);
  }
  const encoded = JSON.stringify(records);
  const batchResult = await one(
    tx,
    `WITH incoming AS (
      SELECT (p->>'date')::date AS business_date, p->>'entityKey' AS entity_key,
             p->>'styleNo' AS style_no, p->>'articleNo' AS article_no,
             p->>'barcode' AS barcode, p AS payload
      FROM jsonb_array_elements($2::jsonb) p
    ),
    conflict AS (
      SELECT 1 FROM incoming i
      JOIN compass_records r
        ON r.import_id=$1::bigint AND r.business_date=i.business_date AND r.entity_key=i.entity_key
      WHERE r.payload<>i.payload
      LIMIT 1
    ),
    ins AS (
      INSERT INTO compass_records(import_id,business_date,entity_key,style_no,article_no,barcode,payload)
      SELECT $1::bigint, business_date, entity_key, style_no, article_no, barcode, payload
      FROM incoming
      WHERE NOT EXISTS (SELECT 1 FROM conflict)
      ON CONFLICT DO NOTHING
      RETURNING 1
    )
    SELECT EXISTS(SELECT 1 FROM conflict) AS has_conflict,
           (SELECT count(*)::int FROM ins) AS inserted_rows`,
    importId,
    encoded,
  );
  if (batchResult?.has_conflict)
    fail("IMPORT_CONFLICT", "已上传行内容不一致，请重新选择原始文件", 400);
  if (
    options?.knownReceivedRows !== undefined &&
    Number.isInteger(options.knownReceivedRows) &&
    options.knownReceivedRows >= 0
  ) {
    const candidateRows =
      options.knownReceivedRows + Number(batchResult?.inserted_rows ?? 0);
    if (candidateRows <= task.expected_rows) {
      return { received_rows: candidateRows };
    }
  }
  const count = await one(
    tx,
    "SELECT count(*)::int AS received_rows FROM compass_records WHERE import_id=$1::bigint",
    importId,
  );
  if (count!.received_rows > task.expected_rows)
    fail("ROW_LIMIT", "上传行数超过申报行数", 400);
  return count;
}

export async function appendImport(
  c: Context,
  value: string,
  input: unknown,
  options?: AppendImportOptions,
) {
  requirePermission(c.actor, "analytics.manage");
  const importId = parse(id, value);
  if (options?.trusted) {
    const records = (input as { records?: ImportBatchRecord[] } | null)?.records;
    if (
      !Array.isArray(records) ||
      records.length < 1 ||
      records.length > compassWorkerChunkLimit
    )
      fail("VALIDATION_ERROR", "请检查输入字段", 400);
    return db.$transaction(
      (tx) => writeImportBatch(tx, importId, records, options),
      { timeout: 30000, maxWait: 15000 },
    );
  }
  const b = parse(chunkSchema, input);
  return command(
    c,
    "compass.chunk:" + importId,
    b,
    (tx) => writeImportBatch(tx, importId, b.records, options),
    { timeout: 30000, maxWait: 15000 },
  );
}
export async function finishImport(c: Context, value: string) {
  requirePermission(c.actor, "analytics.manage");
  const importId = parse(id, value);
  return command(c, "compass.finish:" + importId, {}, async (tx) => {
    const task = await one(
      tx,
      "SELECT * FROM compass_imports WHERE id=$1::bigint FOR UPDATE",
      importId,
    );
    if (!task) fail("NOT_FOUND", "导入任务不存在", 404);
    if (task.status === "COMPLETE") return task;
    const stats = await one(
      tx,
      "SELECT count(*)::int AS n,count(DISTINCT business_date)::int AS days,min(business_date) AS start,max(business_date) AS end FROM compass_records WHERE import_id=$1::bigint",
      importId,
    );
    const span =
      Math.round(
        (task.end_date.getTime() - task.start_date.getTime()) / 86400000,
      ) + 1;
    if (
      stats!.n !== task.expected_rows ||
      stats!.days !== span ||
      stats!.start?.getTime() !== task.start_date.getTime() ||
      stats!.end?.getTime() !== task.end_date.getTime()
    )
      fail(
        "INCOMPLETE_IMPORT",
        "上传尚未完成或统计日期不完整，请重试原始文件",
        400,
      );
    await rows(
      tx,
      "SELECT pg_advisory_xact_lock(hashtextextended($1,0))::text",
      "compass-active:" + task.dimension,
    );
    const active = await one(
      tx,
      "SELECT i.* FROM compass_active_imports a JOIN compass_imports i ON i.id=a.import_id WHERE a.dimension=$1",
      task.dimension,
    );
    const higherNormalization = await one(tx,
      `SELECT 1 FROM compass_imports WHERE dimension=$1 AND file_hash=$2 AND status='COMPLETE' AND normalization_version>$3
       UNION ALL SELECT 1 FROM compass_barcode_history_files WHERE $1='barcode' AND file_hash=$2 AND normalization_version>$3 LIMIT 1`,
      task.dimension, task.file_hash, task.normalization_version);
    if (higherNormalization)
      fail("OLD_NORMALIZATION", "此报表已补充新字段，请刷新页面后重新导入", 400);
    if (active && active.file_hash === task.file_hash && active.normalization_version > task.normalization_version)
      fail("OLD_NORMALIZATION", "此报表已补充新字段，请刷新页面后重新导入", 400);
    const result = await one(
      tx,
      "UPDATE compass_imports SET status='COMPLETE',completed_at=now() WHERE id=$1::bigint RETURNING *",
      importId,
    );
    // 保留所有已完整导入的历史报表，较早区间的历史补导仅补充历史数据，不回退当前最新活跃来源。
    const useForPanel =
      !active ||
      task.end_date > active.end_date ||
      (task.end_date >= active.end_date && task.start_date <= active.start_date);
    if (useForPanel) {
      await tx.$executeRawUnsafe(
        "INSERT INTO compass_active_imports(dimension,import_id) VALUES($1,$2::bigint) ON CONFLICT(dimension) DO UPDATE SET import_id=excluded.import_id",
        task.dimension,
        importId,
      );
    }
    await audit(tx, c, "COMPASS_IMPORT", "compass_import", importId, null, {
      dimension: task.dimension,
      fileName: task.file_name,
      rows: stats!.n,
      start: task.start_date,
      end: task.end_date,
    });
    return result;
  }, { timeout: 60000, maxWait: 15000 });
}
export async function compassSources(tx: Tx = db) {
  return rows(
    tx,
    `SELECT i.id,i.dimension,i.file_name,i.start_date::text,i.end_date::text,i.expected_rows,i.completed_at,
      coalesce((SELECT min(h.start_date)::text FROM compass_imports h WHERE h.dimension=i.dimension AND h.status='COMPLETE'),i.start_date::text) AS history_start_date,
      coalesce((SELECT max(h.end_date)::text FROM compass_imports h WHERE h.dimension=i.dimension AND h.status='COMPLETE'),i.end_date::text) AS history_end_date
     FROM compass_active_imports a JOIN compass_imports i ON i.id=a.import_id ORDER BY i.dimension`,
  );
}
const querySchema = z.object({
  dimension: dimensionSchema.default("style"),
  days: z.coerce
    .number()
    .pipe(
      z.union([
        z.literal(1),
        z.literal(3),
        z.literal(7),
        z.literal(15),
        z.literal(30),
      ]),
    )
    .default(7),
  endDate: z.iso.date().optional(),
  startDate: z.iso.date().optional(),
  q: z.string().trim().max(5000).default(""),
  styleNo: z.string().trim().max(150).default(""),
  articleNo: z.string().max(150).default(""),
  page: z.coerce.number().int().min(1).max(10000).default(1),
  pageSize: z.coerce.number().int().min(1).max(1000).default(20),
  sort: z.enum(compassSortFields).default("salesAmount"),
  miniMetric: z.enum(["salesAmount", "salesQty", "detailViews", "returnsQty", "saleableStock", "cartUsers"]).optional(),
});
const ratioSortInputs: Record<string, [string, string]> = {
  returnRate: ["returnsQty", "salesQty"],
  rejectionRate: ["rejectedQty", "salesQty"],
  conversionRate: ["customers", "detailViews"],
  clickRate: ["detailViews", "exposure"],
  averagePrice: ["salesAmount", "salesQty"],
  favoriteRate: ["favorites", "detailViews"],
  cartRate: ["cartUsers", "detailViews"],
  exchangeRate: ["exchangesQty", "salesQty"],
  rejectedReturnRate: ["rejectedReturnQty", "salesQty"],
};
const metricSQL = (prefix: string) =>
  Object.keys(compassMetrics)
    .filter((k) => !k.endsWith("Stock"))
    .map(
      (k) => `sum((${prefix}payload->'metrics'->>'${k}')::numeric) AS "${k}"`,
    )
    .join(",");
/** 按日期从该维度全部已完成的历史导入中选出每日最新有效来源，避免重叠日期重复累计。 */
const daySourceCte = `day_source AS MATERIALIZED (
  SELECT DISTINCT ON (d::date) d::date AS business_date, i.id AS import_id
  FROM compass_imports i
  CROSS JOIN LATERAL generate_series(
    GREATEST(i.start_date, $2::date)::timestamp,
    LEAST(i.end_date, $3::date)::timestamp,
    interval '1 day'
  ) AS d
  WHERE i.dimension=$1 AND i.status='COMPLETE' AND i.start_date<=$3::date AND i.end_date>=$2::date
  ORDER BY d::date, i.end_date DESC, COALESCE(i.completed_at, i.created_at) DESC, i.normalization_version DESC, i.id DESC
)`;

/** Daily goal input uses only four aggregate measures and the dashboard's exact import precedence. */
export async function operatingSales(c: Context, end: string, recap: boolean) {
  requirePermission(c.actor, "analytics.read");
  return rows(db, `WITH ${daySourceCte}
    SELECT r.business_date::text AS date,
      sum((r.payload->'metrics'->>'salesAmount')::numeric)::float8 AS "salesAmount",
      sum((r.payload->'metrics'->>'netSalesAmount')::numeric)::float8 AS "netSalesAmount",
      sum((r.payload->'metrics'->>'salesQty')::numeric)::float8 AS "salesQty",
      sum((r.payload->'metrics'->>'returnsQty')::numeric)::float8 AS "returnsQty"
    FROM day_source ds JOIN compass_records r
      ON r.import_id=ds.import_id AND r.business_date=ds.business_date
    GROUP BY r.business_date ORDER BY r.business_date`,
    "style", shiftCompassDate(end, recap ? -13 : -1), end);
}

export async function dashboard(
  input: unknown,
  tx: Tx = db,
  topLimit: 10 | 20 = 20,
) {
  const b = parse(querySchema, input),
    sources = await compassSources(tx),
    source = sources.find((s) => s.dimension === b.dimension);
  if (!source)
    return {
      sources,
      dimension: b.dimension,
      empty: true,
      items: [],
      daily: [],
      top: [],
      total: 0,
    };
  const endDate = b.endDate || source.end_date,
    startDate = b.startDate || shiftCompassDate(endDate, 1 - b.days),
    periodDays =
      Math.round((Date.parse(endDate) - Date.parse(startDate)) / 86400000) + 1;
  if (periodDays < 1 || periodDays > 366)
    fail("INVALID_PERIOD", "统计日期须按先后顺序选择，且最多支持 366 天", 400);
  if (endDate > shiftCompassDate(shanghaiDate(), -1))
    fail("INVALID_PERIOD", "截止日期不能晚于昨日", 400);
  const column = {
    style: "style_no",
    article: "article_no",
    barcode: "barcode",
  }[b.dimension];
  let search: ReturnType<typeof parseCompassSearch>;
  try { search = parseCompassSearch(b.q); } catch (e) { fail("INVALID_SEARCH", (e as Error).message, 400); }
  const params = [b.dimension, startDate, endDate, search.text, b.styleNo, b.articleNo, search.batch ? search.codes : null];
  const recordFilter = `($4='' OR ($7::text[] IS NULL AND position(lower($4) in lower(r.style_no||' '||r.article_no||' '||r.barcode||' '||coalesce(r.payload->>'category','')||' '||coalesce(r.payload->>'size','')))>0) OR ($7::text[] IS NOT NULL AND (lower(r.style_no)=ANY($7::text[]) OR lower(r.article_no)=ANY($7::text[]) OR lower(r.barcode)=ANY($7::text[])))) AND ($5='' OR lower(trim(r.style_no))=lower($5)) AND ($6='' OR r.article_no=$6)`;
  const filteredCte = `WITH ${daySourceCte}, filtered AS (SELECT r.* FROM day_source ds JOIN compass_records r ON r.import_id=ds.import_id AND r.business_date=ds.business_date WHERE ${recordFilter})`;
  const cte = `${filteredCte}, grouped AS (SELECT ${column} AS code,
    min(style_no) AS style_no,min(article_no) AS article_no,min(barcode) AS barcode,
    (array_agg(payload->>'image' ORDER BY business_date DESC) FILTER(WHERE payload->>'image'<>''))[1] AS image,
    (array_agg((payload->>'saleAge')::numeric ORDER BY business_date DESC,entity_key) FILTER(WHERE payload->>'saleAge' IS NOT NULL))[1] AS "saleAge",
    min(nullif(payload->>'firstListedAt','')) AS "firstListedAt",
    sum((payload->'metrics'->>'returnsQty')::numeric)+sum((payload->'metrics'->>'rejectedQty')::numeric) AS "rejectedReturnQty",
    string_agg(DISTINCT nullif(payload->>'size',''),'、') AS sizes, ${metricSQL("")},
    sum((payload->'metrics'->>'onSaleStock')::numeric) FILTER(WHERE business_date=$3::date) AS "onSaleStock",
    sum((payload->'metrics'->>'saleableStock')::numeric) FILTER(WHERE business_date=$3::date) AS "saleableStock",
    max(business_date)::text AS last_date FROM filtered GROUP BY ${column})`;
  const coverageRow = await one(
    tx,
    `WITH ${daySourceCte} SELECT count(*)::int AS days FROM day_source`,
    b.dimension,
    startDate,
    endDate,
  );
  const summary = await one(
    tx,
    `${filteredCte} SELECT ${metricSQL("")},sum((payload->'metrics'->>'onSaleStock')::numeric) FILTER(WHERE business_date=$3::date) AS "onSaleStock",sum((payload->'metrics'->>'saleableStock')::numeric) FILTER(WHERE business_date=$3::date) AS "saleableStock",count(DISTINCT ${column})::int AS entities,count(DISTINCT business_date)::int AS covered_days FROM filtered`,
    ...params,
  );
  const daily = await rows(
    tx,
    `${filteredCte} SELECT business_date::text AS date,${metricSQL("")} FROM filtered GROUP BY business_date ORDER BY business_date`,
    ...params,
  );
  const total = await one(
    tx,
    `${cte} SELECT count(*)::int AS n FROM grouped`,
    ...params,
  );
  const items = await rows(
    tx,
    `${cte} SELECT * FROM grouped ORDER BY ${
      b.sort === "code"
        ? "upper(code) ASC,code ASC"
        : `${
            ratioSortInputs[b.sort]
              ? `CASE WHEN "${ratioSortInputs[b.sort][1]}">0 THEN "${ratioSortInputs[b.sort][0]}"/"${ratioSortInputs[b.sort][1]}" END`
              : `"${b.sort}"`
          } DESC NULLS LAST,code`
    } OFFSET $8 LIMIT $9`,
    ...params,
    (b.page - 1) * b.pageSize,
    b.pageSize,
  );
  const top = await rows(
    tx,
    `${cte} SELECT * FROM grouped ORDER BY "salesAmount" DESC NULLS LAST,code LIMIT $8`,
    ...params,
    topLimit,
  );
  const format = (row: any) => ({ ...json(row), ...compassRatios(row) });
  const miniRows = b.miniMetric && items.length ? await rows(tx,
    `${filteredCte} SELECT ${column} AS code,business_date::text AS date,sum((payload->'metrics'->>'${b.miniMetric}')::numeric) AS value FROM filtered WHERE ${column}=ANY($8::text[]) GROUP BY ${column},business_date ORDER BY business_date`,
    ...params, items.map(item => item.code)) : [];
  const miniature = new Map<string, any[]>();
  for (const row of miniRows) {
    const points = miniature.get(row.code) || [];
    points.push({date:row.date,value:row.value});
    miniature.set(row.code,points);
  }
  const complete = Number(coverageRow?.days || 0) === periodDays;
  return {
    sources,
    dimension: b.dimension,
    empty: false,
    startDate,
    endDate,
    days: periodDays,
    complete,
    stale: source.end_date < shiftCompassDate(shanghaiDate(), -1),
    summary: format(summary),
    daily: daily.map(format),
    items: items.map(item => ({...format(item), ...(b.miniMetric ? {trend:json(miniature.get(item.code) || [])} : {})})),
    miniMetric: b.miniMetric,
    top: top.map(format),
    total: total!.n,
    source,
    metricNotes: [
      "三个报表独立统计，不合并相加。",
      "库存为截止日快照，不累计每日库存。",
      "客户数与 UV 为每日累计，跨日未去重。",
      "退货率按期间退货件数 / 销售量重算，可能超过 100%，不代表同一订单批次。",
    ],
  };
}

const entityTrendSchema = querySchema.pick({dimension:true,days:true,startDate:true,endDate:true,styleNo:true,articleNo:true,q:true}).extend({
  code: z.string().trim().min(1).max(150),
  sourceId: id.optional(),
});
export async function entityTrend(input: unknown, tx: Tx = db) {
  const b = parse(entityTrendSchema, input), sources = await compassSources(tx), source = sources.find(s => s.dimension === b.dimension);
  if (!source) fail("NOT_FOUND", "该维度尚未导入报表", 404);
  if (b.sourceId && String(source.id) !== b.sourceId) fail("SOURCE_CHANGED", "报表已更新，请刷新经营分析后再查看趋势", 409);
  const endDate = b.endDate || source.end_date, startDate = b.startDate || shiftCompassDate(endDate,1-b.days);
  const days = Math.round((Date.parse(endDate)-Date.parse(startDate))/86400000)+1;
  if (days < 1 || days > 366 || endDate > shiftCompassDate(shanghaiDate(),-1)) fail("INVALID_PERIOD", "统计日期须在昨日以前且不超过366天",400);
  const column = {style:"style_no",article:"article_no",barcode:"barcode"}[b.dimension];
  let search: ReturnType<typeof parseCompassSearch>;
  try { search = parseCompassSearch(b.q); } catch (e) { fail("INVALID_SEARCH", (e as Error).message,400); }
  const daily = await rows(tx,`WITH ${daySourceCte}
    SELECT r.business_date::text AS date,${metricSQL("r.")},
    sum((r.payload->'metrics'->>'onSaleStock')::numeric) AS "onSaleStock",sum((r.payload->'metrics'->>'saleableStock')::numeric) AS "saleableStock",
    (array_agg((r.payload->>'saleAge')::numeric ORDER BY r.entity_key) FILTER(WHERE r.payload->>'saleAge' IS NOT NULL))[1] AS "saleAge",
    sum((r.payload->'metrics'->>'returnsQty')::numeric)+sum((r.payload->'metrics'->>'rejectedQty')::numeric) AS "rejectedReturnQty"
    FROM day_source ds
    JOIN compass_records r ON r.import_id=ds.import_id AND r.business_date=ds.business_date
    WHERE r.${column}=$4 AND ($5='' OR lower(trim(r.style_no))=lower($5)) AND ($6='' OR r.article_no=$6)
    AND ($7='' OR ($8::text[] IS NULL AND position(lower($7) in lower(r.style_no||' '||r.article_no||' '||r.barcode||' '||coalesce(r.payload->>'category','')||' '||coalesce(r.payload->>'size','')))>0) OR ($8::text[] IS NOT NULL AND (lower(r.style_no)=ANY($8::text[]) OR lower(r.article_no)=ANY($8::text[]) OR lower(r.barcode)=ANY($8::text[]))))
    GROUP BY r.business_date ORDER BY r.business_date`,b.dimension,startDate,endDate,b.code,b.styleNo,b.articleNo,search.text,search.batch ? search.codes : null);
  return {dimension:b.dimension,code:b.code,startDate,endDate,sourceId:String(source.id),daily:daily.map(row=>({...json(row),...compassRatios(row)}))};
}
