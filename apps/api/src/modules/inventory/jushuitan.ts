import { createHash, randomUUID } from "node:crypto";
import ExcelJS from "exceljs";
import { z } from "zod";
import {
  db,
  one,
  rows,
  type Row,
  type Tx,
} from "../../../../../packages/database/src/index.js";
import {
  audit,
  command,
  fail,
  parse,
  requirePermission,
  type Context,
} from "../../core.js";
import {
  jushuitanFrameRecoveringNote,
  jushuitanLoginActionSchema,
  jushuitanScope,
  jushuitanSettingsSchema,
} from "../../../../../packages/contracts/src/jushuitan-inventory.js";
import { encryptSecret, encryptionReady } from "../analytics/secrets.js";
import {
  JstExportError,
  jstStyleQueryGroups,
  mergeJstExports,
  parseJushuitanExport,
  type JstMatchedExport,
  type JstTarget,
} from "../../integrations/jushuitan/export-file.js";

export const jstLock = async (tx: Tx) => {
  await rows(tx, "SELECT pg_advisory_xact_lock(2026102951)::text");
};
export const jstSettings = (tx: Tx = db, lock = false) =>
  one(
    tx,
    `SELECT * FROM jushuitan_inventory_settings WHERE id=1${lock ? " FOR UPDATE" : ""}`,
  );
const activeLogin = "('QUEUED','RUNNING','WAITING','CHECKING')";
function requireManager(c: Context) {
  requirePermission(c.actor, "inventory.adjust");
  if (!c.actor.roleCodes?.includes("SUPER_ADMIN"))
    fail("FORBIDDEN", "仅超级管理员可以配置聚水潭库存同步", 403);
}
export async function jstWorkerActor(id: unknown, tx: Tx = db) {
  const actor = await one(
    tx,
    `SELECT u.id FROM users u WHERE u.id=$1::bigint AND u.status='ACTIVE' AND
    EXISTS(SELECT 1 FROM user_roles ur JOIN roles r ON r.id=ur.role_id WHERE ur.user_id=u.id AND r.code='SUPER_ADMIN')`,
    String(id),
  );
  if (!actor)
    throw new JstExportError("任务发起者已停用或不再拥有超级管理员权限");
}
export async function expireJstTasks(tx: Tx) {
  await tx.$executeRawUnsafe(`UPDATE jushuitan_browser_logins SET status='EXPIRED',frame_id=NULL,frame_jpeg=NULL,note='登录窗口已过期，请重新打开'
    WHERE status IN ${activeLogin} AND (expires_at<=now() OR (status='QUEUED' AND created_at<now()-interval '2 minutes') OR
      (status<>'QUEUED' AND heartbeat_at<now()-interval '1 minute'))`);
  await tx.$executeRawUnsafe(`DELETE FROM jushuitan_browser_actions a USING jushuitan_browser_logins l WHERE a.login_id=l.id
    AND (l.status NOT IN ${activeLogin} OR a.created_at<now()-interval '1 minute')`);
  await tx.$executeRawUnsafe(`UPDATE jushuitan_inventory_runs SET status='FAILED',finished_at=now(),error_note='同步超时或工作进程已中断，保留上次完整结果'
    WHERE status IN ('QUEUED','RUNNING') AND (created_at<now()-interval '30 minutes' OR (status='RUNNING' AND heartbeat_at<now()-interval '1 minute'))`);
  await tx.$executeRawUnsafe(
    `DELETE FROM jushuitan_browser_logins WHERE status NOT IN ${activeLogin} AND created_at<now()-interval '1 day'`,
  );
}
function publicSettings(s: Row) {
  return {
    mode: "BROWSER_EXPORT",
    configured: !!s.encrypted_session,
    encryption_ready: encryptionReady() && s.browser_encryption_ready,
    worker_online:
      !!s.worker_heartbeat_at &&
      Date.now() - new Date(s.worker_heartbeat_at).getTime() < 60000,
    version: s.version,
    enabled: s.enabled,
    interval_minutes: s.interval_minutes,
    warehouse_name: jushuitanScope.warehouse,
    company_name: jushuitanScope.company,
    session_status: s.session_status,
    session_saved_at: s.session_saved_at,
    session_checked_at: s.session_checked_at,
    active_run_id: s.active_run_id,
    error_note: s.error_note,
    next_sync_at: s.next_sync_at,
  };
}
export async function jushuitanStatus() {
  const s = (await jstSettings())!;
  return {
    ...publicSettings(s),
    runs: await rows(
      db,
      `SELECT id,source_kind,warehouse_name,trigger_type,status,stage,requested_count,received_count,processed_count,
    exported_count,unmatched_source_count,count_mismatch_note,missing_codes,error_note,created_at,started_at,finished_at,source_file_name,source_sha256
    FROM jushuitan_inventory_runs ORDER BY created_at DESC LIMIT 12`,
    ),
  };
}
export async function saveJushuitan(c: Context, input: unknown) {
  requireManager(c);
  const b = parse(jushuitanSettingsSchema, input);
  return command(c, "inventory.jushuitan-settings", b, async (tx) => {
    await jstLock(tx);
    const old = (await jstSettings(tx, true))!;
    if (old.version !== b.version)
      fail("VERSION_CONFLICT", "设置已更新，请刷新后保存");
    if (b.enabled && (!old.encrypted_session || old.session_status !== "READY"))
      fail("JST_NOT_READY", "请先在网站内登录聚水潭并核验保存会话", 422);
    await tx.$executeRawUnsafe(
      `UPDATE jushuitan_inventory_settings SET enabled=$1,interval_minutes=$2,next_sync_at=CASE WHEN $1 THEN now() ELSE NULL END,
      version=version+1,updated_by=$3::bigint,updated_at=now() WHERE id=1`,
      b.enabled,
      b.intervalMinutes,
      c.actor.id,
    );
    await audit(
      tx,
      c,
      "jushuitan.settings",
      "jushuitan_inventory_settings",
      "1",
      null,
      b,
    );
    return { saved: true };
  });
}
function online(s: Row) {
  if (
    !s.worker_heartbeat_at ||
    Date.now() - new Date(s.worker_heartbeat_at).getTime() > 60000
  )
    fail("JST_WORKER_OFFLINE", "库存同步工作进程离线，请稍后重试", 503);
  if (!encryptionReady() || !s.browser_encryption_ready)
    fail("JST_ENCRYPTION", "服务器会话加密尚未就绪", 503);
}
export async function openJushuitanLogin(c: Context) {
  requireManager(c);
  return command(c, "inventory.jushuitan-login", {}, async (tx) => {
    await jstLock(tx);
    await expireJstTasks(tx);
    const s = (await jstSettings(tx, true))!;
    online(s);
    const old = await one(
      tx,
      `SELECT id,actor_id FROM jushuitan_browser_logins WHERE status IN ${activeLogin}`,
    );
    if (old) {
      if (String(old.actor_id) !== c.actor.id)
        fail("JST_BUSY", "另一位管理员正在登录，请稍后重试", 409);
      return { id: old.id };
    }
    if (
      await one(
        tx,
        "SELECT id FROM jushuitan_inventory_runs WHERE status IN ('QUEUED','RUNNING')",
      )
    )
      fail("JST_BUSY", "库存正在同步，完成后再打开登录", 409);
    const id = randomUUID();
    await tx.$executeRawUnsafe(
      "INSERT INTO jushuitan_browser_logins(id,actor_id,settings_version) VALUES($1::uuid,$2::bigint,$3)",
      id,
      c.actor.id,
      s.version,
    );
    await audit(
      tx,
      c,
      "jushuitan.login-open",
      "jushuitan_inventory_settings",
      "1",
      null,
      { loginId: id },
    );
    return { id };
  });
}
async function ownedLogin(tx: Tx, c: Context, id: string) {
  requireManager(c);
  parse(z.uuid(), id);
  const login = await one(
    tx,
    "SELECT * FROM jushuitan_browser_logins WHERE id=$1::uuid FOR UPDATE",
    id,
  );
  if (!login || String(login.actor_id) !== c.actor.id)
    fail("FORBIDDEN", "仅发起登录的管理员可操作此窗口", 403);
  return login;
}
export async function jushuitanLoginView(c: Context, id: string) {
  return db.$transaction(async (tx) => {
    const l = await ownedLogin(tx, c, id);
    const valid =
      new Date(l.expires_at).getTime() > Date.now() &&
      ["RUNNING", "WAITING", "CHECKING"].includes(l.status);
    return {
      id: l.id,
      status: l.status,
      expires_at: l.expires_at,
      note: l.note,
      frame_id: valid ? l.frame_id : null,
      frame_input: valid ? l.frame_input : null,
      last_action_id:
        valid && l.last_action_id ? String(l.last_action_id) : null,
      last_action_error: valid ? l.last_action_error : null,
      frame:
        valid && l.frame_jpeg ? `data:image/jpeg;base64,${l.frame_jpeg}` : null,
    };
  });
}
export async function jushuitanLoginAction(
  c: Context,
  id: string,
  input: unknown,
) {
  requireManager(c);
  const b = parse(jushuitanLoginActionSchema, input);
  // Encrypt immediately: audit/idempotency records retain neither typed secrets nor their hashes.
  return db.$transaction(async (tx) => {
    await jstLock(tx);
    const l = await ownedLogin(tx, c, id);
    // These actions inspect/reload the current page, never stale screenshot coordinates.
    const recoveryAction =
      l.status === "RUNNING" &&
      l.note === jushuitanFrameRecoveringNote &&
      l.frame_id === null &&
      (b.type === "CHECK" || b.type === "REFRESH");
    if (
      (l.status !== "WAITING" && !recoveryAction) ||
      new Date(l.expires_at).getTime() <= Date.now()
    )
      fail("JST_LOGIN_STATE", "登录窗口尚未就绪或已关闭", 409);
    if (b.type === "TEXT" && b.targetId && b.targetId !== l.frame_input?.id)
      fail("JST_INPUT_CHANGED", "选中的输入框已改变，请重新点击后填写", 409);
    // A live input token remains valid while unrelated parts of the image change.
    if (
      "frameId" in b &&
      !(b.type === "TEXT" && b.targetId) &&
      b.frameId !== l.frame_id
    )
      fail("JST_STALE_FRAME", "画面已变化，请根据新画面重新操作", 409);
    if (
      await one(
        tx,
        "SELECT id FROM jushuitan_browser_actions WHERE login_id=$1::uuid",
        id,
      )
    )
      fail("JST_LOGIN_BUSY", "正在执行上一步，请稍候", 409);
    const queued = await one(
      tx,
      "INSERT INTO jushuitan_browser_actions(login_id,encrypted_payload) VALUES($1::uuid,$2) RETURNING id",
      id,
      encryptSecret(
        JSON.stringify({
          purpose: "jst-action-v1",
          loginId: id,
          actorId: c.actor.id,
          action: b,
        }),
      ),
    );
    await tx.$executeRawUnsafe(
      "UPDATE jushuitan_browser_logins SET frame_id=NULL,status='RUNNING',note='正在执行页面操作，请稍候' WHERE id=$1::uuid",
      id,
    );
    return { accepted: true, action_id: String(queued!.id) };
  });
}
export async function cancelJushuitanLogin(c: Context, id: string) {
  return command(c, "inventory.jushuitan-login-cancel", { id }, async (tx) => {
    await jstLock(tx);
    await ownedLogin(tx, c, id);
    await tx.$executeRawUnsafe(
      `UPDATE jushuitan_browser_logins SET status='CANCELLED',frame_id=NULL,frame_jpeg=NULL,note='已关闭登录窗口' WHERE id=$1::uuid AND status IN ${activeLogin}`,
      id,
    );
    await tx.$executeRawUnsafe(
      "DELETE FROM jushuitan_browser_actions WHERE login_id=$1::uuid",
      id,
    );
    return { cancelled: true };
  });
}
export async function disconnectJushuitan(c: Context) {
  requireManager(c);
  return command(c, "inventory.jushuitan-disconnect", {}, async (tx) => {
    await jstLock(tx);
    await tx.$executeRawUnsafe(`UPDATE jushuitan_inventory_settings SET encrypted_session=NULL,session_status='DISCONNECTED',session_saved_at=NULL,session_checked_at=NULL,
      session_actor_id=NULL,enabled=false,next_sync_at=NULL,version=version+1,error_note='登录会话已移除，上次库存仅供参考' WHERE id=1`);
    await tx.$executeRawUnsafe(
      `UPDATE jushuitan_browser_logins SET status='CANCELLED',frame_id=NULL,frame_jpeg=NULL WHERE status IN ${activeLogin}`,
    );
    await tx.$executeRawUnsafe("DELETE FROM jushuitan_browser_actions");
    await tx.$executeRawUnsafe(
      "UPDATE jushuitan_inventory_runs SET status='FAILED',finished_at=now(),error_note='登录会话已移除' WHERE status IN ('QUEUED','RUNNING')",
    );
    await audit(
      tx,
      c,
      "jushuitan.disconnect",
      "jushuitan_inventory_settings",
      "1",
      null,
      { disconnected: true },
    );
    return { disconnected: true };
  });
}
export async function enqueueJst(
  tx: Tx,
  s: Row,
  actorId: string,
  scheduled = false,
) {
  if (!s.encrypted_session || s.session_status !== "READY")
    fail("JST_NOT_READY", "请先登录聚水潭并核验保存会话", 422);
  const old = await one(
    tx,
    "SELECT id,status FROM jushuitan_inventory_runs WHERE status IN ('QUEUED','RUNNING')",
  );
  if (old) return old;
  if (
    await one(
      tx,
      `SELECT id FROM jushuitan_browser_logins WHERE status IN ${activeLogin}`,
    )
  )
    fail("JST_BUSY", "请先完成或关闭登录窗口", 409);
  const id = randomUUID();
  await tx.$executeRawUnsafe(
    `INSERT INTO jushuitan_inventory_runs(id,settings_version,warehouse_name,trigger_type,requested_by,source_kind,stage,status)
    VALUES($1::uuid,$2,$3,$4,$5::bigint,'BROWSER_EXPORT','等待同步','QUEUED')`,
    id,
    s.version,
    jushuitanScope.warehouse,
    scheduled ? "SCHEDULED" : "MANUAL",
    actorId,
  );
  await tx.$executeRawUnsafe(
    "UPDATE jushuitan_inventory_settings SET next_sync_at=now()+interval '1 minute'*interval_minutes,error_note='' WHERE id=1",
  );
  return { id, status: "QUEUED" };
}
export async function queueJushuitan(c: Context) {
  requireManager(c);
  return command(c, "inventory.jushuitan-sync", {}, async (tx) => {
    await jstLock(tx);
    await expireJstTasks(tx);
    const s = (await jstSettings(tx, true))!;
    online(s);
    const job = await enqueueJst(tx, s, c.actor.id);
    await audit(
      tx,
      c,
      "jushuitan.sync",
      "jushuitan_inventory_settings",
      "1",
      null,
      { runId: job.id },
    );
    return job;
  });
}
export async function jushuitanSource(tx: Tx) {
  return one(
    tx,
    `SELECT s.warehouse_name,s.active_run_id,s.error_note,s.enabled,s.interval_minutes,
    r.started_at,r.finished_at,r.requested_count,r.received_count,r.exported_count,r.source_kind,r.source_file_name
    FROM jushuitan_inventory_settings s LEFT JOIN jushuitan_inventory_runs r ON r.id=s.active_run_id AND r.status='COMPLETE' WHERE s.id=1`,
  );
}
export async function jushuitanMatches(query: Row) {
  const q = parse(
    z.object({
      skuCode: z.string().max(128).optional(),
      page: z.coerce.number().int().min(1).default(1),
    }),
    query,
  );
  const s = await jstSettings();
  if (!s?.active_run_id) return { data: [], total: 0 };
  const matches = await rows(
    db,
    `SELECT source_sku,target_code,mapped_code,color_size,quantities-'available_qty' AS quantities,count(*) OVER()::int AS total
    FROM jushuitan_inventory_sources WHERE run_id=$1::uuid AND ($2='' OR target_code=$2 OR source_sku=$2 OR mapped_code=$2)
    ORDER BY target_code,source_sku LIMIT 50 OFFSET $3`,
    s.active_run_id,
    q.skuCode ?? "",
    (q.page - 1) * 50,
  );
  return { data: matches, total: matches[0]?.total ?? 0 };
}
/** Publish only a complete, scope-verified original export, atomically. */
export async function publishJstExport(
  job: Row,
  token: string,
  report: JstMatchedExport,
  files: { bytes: Buffer; fileName: string }[],
  encryptedSession: string,
) {
  return db.$transaction(
    async (tx) => {
      await jstLock(tx);
      const s = (await jstSettings(tx, true))!;
      const run = await one(
        tx,
        "SELECT * FROM jushuitan_inventory_runs WHERE id=$1::uuid AND claim_token=$2::uuid AND status='RUNNING' FOR UPDATE",
        job.id,
        token,
      );
      if (!run || s.version !== job.settings_version || !s.encrypted_session)
        throw new JstExportError("会话或设置已改变，本次结果未发布");
      if (Date.now() - new Date(run.created_at).getTime() > 30 * 60000)
        throw new JstExportError("同步超过三十分钟，本次结果未发布");
      await jstWorkerActor(run.requested_by, tx);
      await jstWorkerActor(s.session_actor_id, tx);
      if (
        !report.records.length ||
        !files.length ||
        files.some((f) => f.bytes.length > 20971520)
      )
        throw new JstExportError(
          "没有匹配库存或导出文件不完整，本次结果未发布",
        );
      const current = await rows(
        tx,
        "SELECT sku_code,barcode FROM skus WHERE sku_code=ANY($1::text[]) ORDER BY sku_code",
        report.targets.map((t) => t.sku_code),
      );
      const stable = (records: Row[]) =>
        JSON.stringify(
          [...records]
            .sort((a, b) => a.sku_code.localeCompare(b.sku_code))
            .map((r) => [r.sku_code, r.barcode ?? null]),
        );
      if (stable(current) !== stable(report.targets))
        throw new JstExportError(
          "同步期间网站商品编码或条码已变化，请重新同步",
        );
      await tx.$executeRawUnsafe(
        `INSERT INTO jushuitan_inventory_snapshots(run_id,sku_code,physical_qty,reserved_qty,damaged_qty,in_transit_qty,transfer_transit_qty,incoming_qty,return_qty,virtual_qty,available_qty)
      SELECT $1::uuid,r.sku_code,r.physical_qty,r.reserved_qty,NULL,r.in_transit_qty,r.transfer_transit_qty,r.incoming_qty,r.return_qty,r.virtual_qty,NULL
      FROM jsonb_to_recordset($2::jsonb) r(sku_code text,physical_qty bigint,reserved_qty bigint,in_transit_qty bigint,transfer_transit_qty bigint,incoming_qty bigint,return_qty bigint,virtual_qty bigint)
      JOIN skus s ON s.sku_code=r.sku_code`,
        job.id,
        JSON.stringify(report.records),
      );
      const stats = (await one(
        tx,
        `SELECT $2::int AS total,(SELECT count(*)::int FROM jushuitan_inventory_snapshots WHERE run_id=$1::uuid) AS matched`,
        job.id,
        report.targets.length,
      ))!;
      if (!stats.matched)
        throw new JstExportError(
          "导出表格未匹配网站的完整商品编码，本次结果未发布",
        );
      const matchedCodes = new Set(report.records.map((r) => r.sku_code));
      const missing = report.targets
        .map((t) => t.sku_code)
        .filter((code) => !matchedCodes.has(code))
        .slice(0, 50);
      const safeName = `${files.length}份原始库存表`;
      const unmatchedSources = report.unmatchedSources ?? [];
      await tx.$executeRawUnsafe(
        `UPDATE jushuitan_inventory_runs SET status='COMPLETE',stage='已完成',finished_at=now(),requested_count=$3,received_count=$4,processed_count=$3,
      exported_count=$5,unmatched_source_count=$9,missing_codes=$6::jsonb,source_file_name=$7,source_sha256=$8 WHERE id=$1::uuid AND claim_token=$2::uuid`,
        job.id,
        token,
        stats.total,
        stats.matched,
        report.exportedCount,
        JSON.stringify(missing),
        safeName,
        createHash("sha256")
          .update(
            files
              .map((f) => createHash("sha256").update(f.bytes).digest("hex"))
              .join(":"),
          )
          .digest("hex"),
        unmatchedSources.length,
      );
      for (const [batch, file] of files.entries())
        await tx.$executeRawUnsafe(
          "INSERT INTO jushuitan_inventory_files(run_id,batch_no,file_name,sha256,original_bytes) VALUES($1::uuid,$2,$3,$4,decode($5,'base64'))",
          job.id,
          batch + 1,
          file.fileName.replace(/[\u0000-\u001f\\/]/g, "_").slice(0, 180),
          createHash("sha256").update(file.bytes).digest("hex"),
          file.bytes.toString("base64"),
        );
      await tx.$executeRawUnsafe(
        `INSERT INTO jushuitan_inventory_sources(run_id,source_sku,target_code,style_code,mapped_code,color_size,quantities)
      SELECT $1::uuid,r.sku_code,r.target_code,COALESCE(r.style_code,''),r.mapped_code,r.color_size,to_jsonb(r)-'sku_code'-'target_code'-'style_code'-'mapped_code'-'color_size'
      FROM jsonb_to_recordset($2::jsonb) r(sku_code text,target_code text,style_code text,mapped_code text,color_size text,physical_qty bigint,reserved_qty bigint,in_transit_qty bigint,transfer_transit_qty bigint,incoming_qty bigint,return_qty bigint,virtual_qty bigint)`,
        job.id,
        JSON.stringify(report.sources),
      );
      if (unmatchedSources.length > 0) {
        await tx.$executeRawUnsafe(
          `INSERT INTO jushuitan_inventory_unmatched_sources(run_id,source_sku,style_code,mapped_code,color_size,quantities)
        SELECT $1::uuid,r.sku_code,COALESCE(r.style_code,''),COALESCE(r.mapped_code,''),COALESCE(r.color_size,''),
          to_jsonb(r)-'sku_code'-'style_code'-'mapped_code'-'color_size'
        FROM jsonb_to_recordset($2::jsonb) r(sku_code text,style_code text,mapped_code text,color_size text,physical_qty bigint,reserved_qty bigint,in_transit_qty bigint,transfer_transit_qty bigint,incoming_qty bigint,return_qty bigint,virtual_qty bigint)
        ON CONFLICT (run_id, source_sku) DO NOTHING`,
          job.id,
          JSON.stringify(unmatchedSources),
        );
      }
      await tx.$executeRawUnsafe(
        `UPDATE jushuitan_inventory_settings SET active_run_id=$1::uuid,encrypted_session=$2,session_status='READY',session_checked_at=now(),error_note='' WHERE id=1`,
        job.id,
        encryptedSession,
      );
      for (const table of [
        "jushuitan_inventory_snapshots",
        "jushuitan_inventory_files",
        "jushuitan_inventory_sources",
        "jushuitan_inventory_unmatched_sources",
      ])
        await tx.$executeRawUnsafe(
          `DELETE FROM ${table} WHERE run_id NOT IN (SELECT id FROM jushuitan_inventory_runs WHERE status='COMPLETE' ORDER BY finished_at DESC LIMIT 5)`,
        );
      return {
        matched: stats.matched,
        total: stats.total,
        exported: report.exportedCount,
        unmatchedSiteCount: Math.max(0, stats.total - stats.matched),
        unmatchedSourceCount: unmatchedSources.length,
      };
    },
    { timeout: 60000 },
  );
}

/** 获取聚水潭本机 WebView2 导出所需的公司、仓库及按款号拆分后的查询分组。 */
export async function jushuitanLocalTargets(c: Context) {
  requireManager(c);
  const targets = (await rows(
    db,
    "SELECT s.sku_code,s.barcode,s.color_name,s.size_name,p.style_no FROM skus s JOIN products p ON p.id=s.product_id ORDER BY s.sku_code",
  )) as JstTarget[];
  const groups = jstStyleQueryGroups(targets);
  const styleGroups = groups
    ? groups.map((g) => g.codes)
    : [targets.map((t) => t.sku_code).slice(0, 200)];
  return {
    company: jushuitanScope.company,
    warehouse: jushuitanScope.warehouse,
    targetCount: targets.length,
    styleGroups,
  };
}

const localBatchMetaSchema = z.object({
  initialBatchLimit: z.number().int().min(1).max(10000).optional(),
  effectiveMaxBatchCount: z.number().int().min(1).max(10000).optional(),
  effectiveMaxBatchChars: z.number().int().min(1).max(200000).optional(),
  totalExecutedBatches: z.number().int().min(0).max(1000).optional(),
  exportedBatches: z.number().int().min(0).max(1000).optional(),
  emptyConfirmedBatches: z.number().int().min(0).max(1000).optional(),
  splitCount: z.number().int().min(0).max(1000).optional(),
  requestedStyleCount: z.number().int().min(0).max(200000).optional(),
});

const localPublishSchema = z.object({
  runId: z.string().uuid().optional(),
  triggerType: z.enum(["MANUAL", "SCHEDULED"]).default("MANUAL"),
  files: z
    .array(
      z.object({
        fileName: z.string().min(1).max(200),
        base64: z.string().min(16).max(30 * 1024 * 1024),
        expectedCount: z.number().int().min(1).max(100000).optional(),
      }),
    )
    .min(1)
    .max(100),
  batchMeta: localBatchMetaSchema.optional(),
});

/** 接收桌面端本机 WebView2 从聚水潭导出的原始 Excel 表格，校验合并后原子发布库存快照。 */
export async function publishLocalJushuitan(c: Context, input: unknown) {
  requireManager(c);
  const body = parse(localPublishSchema, input);
  const decodedFiles = body.files.map((item) => ({
    fileName: item.fileName,
    expectedCount: item.expectedCount,
    bytes: Buffer.from(item.base64, "base64"),
  }));
  if (decodedFiles.some((f) => f.bytes.length === 0 || f.bytes.length > 20 * 1024 * 1024)) {
    fail("INVALID_FILE", "导出表格为空或超过 20MB 限制，未发布库存", 400);
  }
  const totalDecodedBytes = decodedFiles.reduce(
    (sum, f) => sum + f.bytes.length,
    0,
  );
  if (totalDecodedBytes > 35 * 1024 * 1024) {
    fail("INVALID_FILE", "导出表格总大小超过 35MB 限制，未发布库存", 400);
  }
  const targets = (await rows(
    db,
    "SELECT s.sku_code,s.barcode,s.color_name,s.size_name,p.style_no FROM skus s JOIN products p ON p.id=s.product_id ORDER BY s.sku_code",
  )) as JstTarget[];
  if (!targets.length) {
    fail("NO_TARGETS", "网站尚无商品编码，无法匹配聚水潭库存", 400);
  }

  let report: JstMatchedExport;
  let countMismatchNote = "";
  try {
    // 页面显示条数与导出表格实际行数存在差异时不阻断发布：按实际合法表格先行匹配发布，并将差异留痕。
    const parsed = decodedFiles.map((f) =>
      parseJushuitanExport(f.bytes, f.expectedCount, {
        allowCountMismatch: true,
      }),
    );
    const mismatchParts: string[] = [];
    for (const [idx, item] of parsed.entries()) {
      if (item.countMismatch) {
        const prefix = parsed.length > 1 ? `第${idx + 1}批` : "";
        mismatchParts.push(
          `${prefix}页面显示${item.countMismatch.expected}条、表格实际${item.countMismatch.actual}条`,
        );
      }
    }
    if (mismatchParts.length > 0) {
      countMismatchNote = `${mismatchParts.join("；")}，已按实际表格完成匹配并发布库存`;
    }
    report = mergeJstExports(parsed, targets, { allowUnmatched: true });
  } catch (err) {
    const msg =
      err instanceof JstExportError
        ? err.message
        : "聚水潭导出表格解析失败，请确认导出的是杭州总仓商品库存表";
    fail("JST_EXPORT_INVALID", msg, 400);
  }
  if (!report.records.length) {
    fail("JST_NO_MATCH", "导出表格未匹配网站商品编码，本次结果未发布", 400);
  }
  const unmatchedSources = report.unmatchedSources ?? [];

  return db.$transaction(
    async (tx) => {
      await jstLock(tx);
      const s = (await jstSettings(tx, true))!;
      const existingRun = body.runId
        ? await one(
            tx,
            "SELECT id::text FROM jushuitan_inventory_runs WHERE id=$1::uuid AND status='RUNNING' FOR UPDATE",
            body.runId,
          )
        : null;
      const runId = existingRun ? String(existingRun.id) : randomUUID();
      const safeName = `${decodedFiles.length}份本机原始库存表`;
      const combinedSha = createHash("sha256")
        .update(
          decodedFiles
            .map((f) => createHash("sha256").update(f.bytes).digest("hex"))
            .join(":"),
        )
        .digest("hex");

      if (existingRun) {
        await tx.$executeRawUnsafe(
          `UPDATE jushuitan_inventory_runs SET stage='正在校验并入库',heartbeat_at=now() WHERE id=$1::uuid`,
          runId,
        );
      } else {
        await tx.$executeRawUnsafe(
          `INSERT INTO jushuitan_inventory_runs(id,settings_version,warehouse_name,trigger_type,requested_by,source_kind,stage,status,started_at)
          VALUES($1::uuid,$2,$3,$4,$5::bigint,'BROWSER_EXPORT','正在入库','RUNNING',now())`,
          runId,
          s.version,
          jushuitanScope.warehouse,
          body.triggerType,
          c.actor.id,
        );
      }

      await tx.$executeRawUnsafe(
        `INSERT INTO jushuitan_inventory_snapshots(run_id,sku_code,physical_qty,reserved_qty,damaged_qty,in_transit_qty,transfer_transit_qty,incoming_qty,return_qty,virtual_qty,available_qty)
        SELECT $1::uuid,r.sku_code,r.physical_qty,r.reserved_qty,NULL,r.in_transit_qty,r.transfer_transit_qty,r.incoming_qty,r.return_qty,r.virtual_qty,NULL
        FROM jsonb_to_recordset($2::jsonb) r(sku_code text,physical_qty bigint,reserved_qty bigint,in_transit_qty bigint,transfer_transit_qty bigint,incoming_qty bigint,return_qty bigint,virtual_qty bigint)
        JOIN skus s ON s.sku_code=r.sku_code`,
        runId,
        JSON.stringify(report.records),
      );

      const stats = (await one(
        tx,
        `SELECT $2::int AS total,(SELECT count(*)::int FROM jushuitan_inventory_snapshots WHERE run_id=$1::uuid) AS matched`,
        runId,
        targets.length,
      ))!;
      if (!stats.matched) {
        fail("JST_NO_MATCH", "导出表格未匹配网站商品编码，本次结果未发布", 400);
      }
      // 防严重残缺导出覆盖历史完整快照（抛出异常自动回滚整个事务，保护 active_run_id 不变）
      const baseline = await one(
        tx,
        `SELECT id::text AS id, requested_count, received_count, exported_count
         FROM jushuitan_inventory_runs
         WHERE status='COMPLETE' AND received_count > 0
         ORDER BY received_count DESC, finished_at DESC
         LIMIT 1`,
      );
      if (
        targets.length >= 200 &&
        baseline &&
        Number(baseline.received_count) >= 200
      ) {
        const minMatched = Math.floor(Number(baseline.received_count) * 0.25);
        const minExported = Math.floor(Number(baseline.exported_count) * 0.25);
        if (stats.matched < minMatched && report.exportedCount < minExported) {
          fail(
            "JST_EXPORT_INCOMPLETE",
            `本次导出数据明显不完整（仅导出 ${report.exportedCount} 条、匹配 ${stats.matched}/${stats.total} 个网站商品，远低于历史完整快照的 ${baseline.exported_count} 条 / ${baseline.received_count} 个），已拦截发布以保护现有库存；请升级至最新版 XUTI 桌面端（v1.24.2+）后重新同步。`,
            422,
          );
        }
      }
      const matchedCodes = new Set(report.records.map((r) => r.sku_code));
      const missing = targets
        .map((t) => t.sku_code)
        .filter((code) => !matchedCodes.has(code))
        .slice(0, 50);
      const unmatchedSiteCount = Math.max(0, stats.total - stats.matched);
      const finalStage = countMismatchNote
        ? "本机同步完成（已按实际表格匹配）"
        : "本机同步完成";

      await tx.$executeRawUnsafe(
        `UPDATE jushuitan_inventory_runs SET status='COMPLETE',stage=$8,finished_at=now(),requested_count=$2,received_count=$3,processed_count=$2,
        exported_count=$4,unmatched_source_count=$9,count_mismatch_note=$10,missing_codes=$5::jsonb,source_file_name=$6,source_sha256=$7 WHERE id=$1::uuid`,
        runId,
        stats.total,
        stats.matched,
        report.exportedCount,
        JSON.stringify(missing),
        safeName,
        combinedSha,
        finalStage,
        unmatchedSources.length,
        countMismatchNote,
      );

      for (const [batch, file] of decodedFiles.entries()) {
        await tx.$executeRawUnsafe(
          "INSERT INTO jushuitan_inventory_files(run_id,batch_no,file_name,sha256,original_bytes) VALUES($1::uuid,$2,$3,$4,decode($5,'base64'))",
          runId,
          batch + 1,
          file.fileName.replace(/[\u0000-\u001f\\/]/g, "_").slice(0, 180),
          createHash("sha256").update(file.bytes).digest("hex"),
          file.bytes.toString("base64"),
        );
      }

      await tx.$executeRawUnsafe(
        `INSERT INTO jushuitan_inventory_sources(run_id,source_sku,target_code,style_code,mapped_code,color_size,quantities)
        SELECT $1::uuid,r.sku_code,r.target_code,COALESCE(r.style_code,''),r.mapped_code,r.color_size,to_jsonb(r)-'sku_code'-'target_code'-'style_code'-'mapped_code'-'color_size'
        FROM jsonb_to_recordset($2::jsonb) r(sku_code text,target_code text,style_code text,mapped_code text,color_size text,physical_qty bigint,reserved_qty bigint,in_transit_qty bigint,transfer_transit_qty bigint,incoming_qty bigint,return_qty bigint,virtual_qty bigint)`,
        runId,
        JSON.stringify(report.sources),
      );

      if (unmatchedSources.length > 0) {
        await tx.$executeRawUnsafe(
          `INSERT INTO jushuitan_inventory_unmatched_sources(run_id,source_sku,style_code,mapped_code,color_size,quantities)
          SELECT $1::uuid,r.sku_code,COALESCE(r.style_code,''),COALESCE(r.mapped_code,''),COALESCE(r.color_size,''),
            to_jsonb(r)-'sku_code'-'style_code'-'mapped_code'-'color_size'
          FROM jsonb_to_recordset($2::jsonb) r(sku_code text,style_code text,mapped_code text,color_size text,physical_qty bigint,reserved_qty bigint,in_transit_qty bigint,transfer_transit_qty bigint,incoming_qty bigint,return_qty bigint,virtual_qty bigint)
          ON CONFLICT (run_id, source_sku) DO NOTHING`,
          runId,
          JSON.stringify(unmatchedSources),
        );
      }

      await tx.$executeRawUnsafe(
        `UPDATE jushuitan_inventory_settings SET active_run_id=$1::uuid,session_status='READY',session_checked_at=now(),error_note='' WHERE id=1`,
        runId,
      );

      for (const table of [
        "jushuitan_inventory_snapshots",
        "jushuitan_inventory_files",
        "jushuitan_inventory_sources",
        "jushuitan_inventory_unmatched_sources",
      ]) {
        await tx.$executeRawUnsafe(
          `DELETE FROM ${table} WHERE run_id NOT IN (SELECT id FROM jushuitan_inventory_runs WHERE status='COMPLETE' ORDER BY finished_at DESC LIMIT 5)`,
        );
      }

      await audit(
        tx,
        c,
        "jushuitan.local-publish",
        "jushuitan_inventory_runs",
        runId,
        null,
        {
          matched: stats.matched,
          total: stats.total,
          exported: report.exportedCount,
          unmatchedSiteCount,
          unmatchedSourceCount: unmatchedSources.length,
          countMismatchNote,
          batchMeta: body.batchMeta ?? null,
        },
      );

      return {
        runId,
        matched: stats.matched,
        total: stats.total,
        exported: report.exportedCount,
        unmatchedSiteCount,
        unmatchedSourceCount: unmatchedSources.length,
        countMismatchNote,
        batchMeta: body.batchMeta ?? null,
      };
    },
    { timeout: 60000 },
  );
}

const localRunStartSchema = z.object({
  triggerType: z.enum(["MANUAL", "SCHEDULED"]).default("MANUAL"),
  stage: z.string().trim().min(1).max(80).default("启动本机同步"),
});

/** 创建一条「同步中」本机聚水潭同步记录，方便同步记录表格实时展示进度。 */
export async function startLocalJushuitanRun(c: Context, input: unknown) {
  requireManager(c);
  const body = parse(localRunStartSchema, input ?? {});
  const countRow = await one(db, "SELECT count(*)::int AS total FROM skus");
  const requestedCount = Number(countRow?.total ?? 0);

  return db.$transaction(async (tx) => {
    await jstLock(tx);
    await expireJstTasks(tx);
    const s = (await jstSettings(tx, true))!;
    const runId = randomUUID();
    await tx.$executeRawUnsafe(
      `INSERT INTO jushuitan_inventory_runs(
        id,settings_version,warehouse_name,trigger_type,requested_by,source_kind,
        stage,status,requested_count,received_count,processed_count,exported_count,
        started_at,heartbeat_at
      ) VALUES(
        $1::uuid,$2,$3,$4,$5::bigint,'BROWSER_EXPORT',
        $6,'RUNNING',$7,0,0,0,
        now(),now()
      )`,
      runId,
      s.version,
      jushuitanScope.warehouse,
      body.triggerType,
      c.actor.id,
      body.stage,
      requestedCount,
    );
    return { runId, requestedCount };
  });
}

const localRunProgressSchema = z.object({
  runId: z.string().uuid(),
  stage: z.string().trim().min(1).max(80),
  exportedCount: z.number().int().min(0).max(500000).optional(),
});

/** 实时刷新进行中本机聚水潭同步记录的当前阶段与已捕获条数。 */
export async function updateLocalJushuitanProgress(c: Context, input: unknown) {
  requireManager(c);
  const body = parse(localRunProgressSchema, input);
  await db.$executeRawUnsafe(
    `UPDATE jushuitan_inventory_runs
     SET stage=$2,
         exported_count=GREATEST(exported_count, $3),
         heartbeat_at=now()
     WHERE id=$1::uuid AND status='RUNNING'`,
    body.runId,
    body.stage,
    body.exportedCount ?? 0,
  );
  return { ok: true };
}

const localFailureSchema = z.object({
  runId: z.string().uuid().optional(),
  triggerType: z.enum(["MANUAL", "SCHEDULED"]).default("MANUAL"),
  stage: z.string().trim().min(1).max(80).default("本机同步未完成"),
  reason: z.string().trim().min(1).max(500),
});

/** 记录桌面端本机聚水潭同步未完成事件，保留上次完整快照并在同步记录列表展示今日状态。 */
export async function recordLocalJushuitanFailure(
  c: Context,
  input: unknown,
) {
  requireManager(c);
  const body = parse(localFailureSchema, input);
  const countRow = await one(db, "SELECT count(*)::int AS total FROM skus");
  const requestedCount = Number(countRow?.total ?? 0);

  return db.$transaction(async (tx) => {
    await jstLock(tx);
    const s = (await jstSettings(tx, true))!;
    const existing = body.runId
      ? await one(
          tx,
          "SELECT id::text FROM jushuitan_inventory_runs WHERE id=$1::uuid AND status='RUNNING' FOR UPDATE",
          body.runId,
        )
      : null;
    const runId = existing ? String(existing.id) : randomUUID();
    if (existing) {
      await tx.$executeRawUnsafe(
        `UPDATE jushuitan_inventory_runs
         SET status='FAILED',stage=$2,error_note=$3,finished_at=now(),heartbeat_at=now()
         WHERE id=$1::uuid`,
        runId,
        body.stage,
        body.reason,
      );
    } else {
      await tx.$executeRawUnsafe(
        `INSERT INTO jushuitan_inventory_runs(
          id,settings_version,warehouse_name,trigger_type,requested_by,source_kind,
          stage,status,requested_count,received_count,processed_count,exported_count,
          error_note,started_at,finished_at
        ) VALUES(
          $1::uuid,$2,$3,$4,$5::bigint,'BROWSER_EXPORT',
          $6,'FAILED',$7,0,0,0,
          $8,now(),now()
        )`,
        runId,
        s.version,
        jushuitanScope.warehouse,
        body.triggerType,
        c.actor.id,
        body.stage,
        requestedCount,
        body.reason,
      );
    }
    await audit(
      tx,
      c,
      "jushuitan.local-failure",
      "jushuitan_inventory_runs",
      runId,
      null,
      {
        stage: body.stage,
        reason: body.reason,
        requestedCount,
      },
    );
    return { runId };
  });
}

function formatShanghaiTime(value: unknown): string {
  if (!value) return "";
  const date = new Date(String(value));
  if (Number.isNaN(date.getTime())) return String(value);
  return new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).format(date);
}

function styleWorkbookHeader(sheet: ExcelJS.Worksheet, headerFill = "FF1E3A5F") {
  sheet.views = [{ state: "frozen", ySplit: 1 }];
  const headerRow = sheet.getRow(1);
  headerRow.height = 26;
  headerRow.font = { bold: true, color: { argb: "FFFFFFFF" }, size: 11 };
  headerRow.alignment = { vertical: "middle", horizontal: "center", wrapText: true };
  headerRow.eachCell((cell) => {
    cell.fill = {
      type: "pattern",
      pattern: "solid",
      fgColor: { argb: headerFill },
    };
    cell.border = {
      bottom: { style: "thin", color: { argb: "FF334155" } },
    };
  });
}

function quantityCellValue(
  quantities: Record<string, unknown> | null | undefined,
  key: string,
): number | string {
  const val = quantities?.[key];
  if (val === null || val === undefined) return "暂无数据";
  const num = Number(val);
  return Number.isFinite(num) ? num : "暂无数据";
}

/**
 * 导出指定（或当前生效）聚水潭同步批次的完整未匹配明细工作簿（.xlsx）：
 * - Sheet 1「未匹配汇总」：同步批次概览、匹配率、条数差异留痕与排查指引；
 * - Sheet 2「网站未匹配商品」：所有网站内存在但聚水潭未匹配到库存的全量 SKU；
 * - Sheet 3「聚水潭未匹配库存」：聚水潭导出表中未匹配到任何网站编码/条码的全量原始库存行。
 */
export async function exportJushuitanUnmatchedWorkbook(runId?: string) {
  let targetRunId = runId?.trim() || "";
  if (targetRunId) {
    parse(z.uuid(), targetRunId);
  } else {
    const s = await jstSettings();
    targetRunId = s?.active_run_id ? String(s.active_run_id) : "";
  }
  if (!targetRunId) {
    fail("JST_NO_SNAPSHOT", "尚无已完成的聚水潭同步记录，无法导出未匹配表格", 404);
  }

  const run = await one(
    db,
    `SELECT id::text AS id, warehouse_name, trigger_type, status, stage,
            requested_count, received_count, exported_count,
            unmatched_source_count, count_mismatch_note,
            source_file_name, started_at, finished_at
     FROM jushuitan_inventory_runs
     WHERE id=$1::uuid`,
    targetRunId,
  );
  if (!run || run.status !== "COMPLETE") {
    fail("JST_RUN_NOT_COMPLETE", "仅支持导出已完成同步批次的未匹配明细表格", 404);
  }

  const siteUnmatched = await rows(
    db,
    `SELECT COALESCE(p.style_no, '') AS style_no,
            COALESCE(NULLIF(trim(ref.article_no), ''), '') AS article_no,
            COALESCE(p.name, '') AS product_name,
            s.sku_code,
            COALESCE(s.barcode, '') AS barcode,
            COALESCE(s.color_name, '') AS color_name,
            COALESCE(s.size_name, '') AS size_name,
            COALESCE(s.status, '') AS sku_status
     FROM skus s
     LEFT JOIN products p ON p.id = s.product_id
     LEFT JOIN inventory_sku_references ref ON ref.sku_id = s.id
     LEFT JOIN jushuitan_inventory_snapshots snap
       ON snap.run_id = $1::uuid AND snap.sku_code = s.sku_code
     WHERE snap.sku_code IS NULL
     ORDER BY COALESCE(p.style_no, ''), s.sku_code`,
    targetRunId,
  );

  const sourceUnmatched = await rows(
    db,
    `SELECT source_sku, style_code, mapped_code, color_size, quantities
     FROM jushuitan_inventory_unmatched_sources
     WHERE run_id = $1::uuid
     ORDER BY style_code, source_sku`,
    targetRunId,
  );

  const workbook = new ExcelJS.Workbook();
  workbook.creator = "XUTI 序缇经营管理系统";
  workbook.created = new Date();

  // Sheet 1：未匹配汇总
  const summarySheet = workbook.addWorksheet("未匹配汇总");
  summarySheet.columns = [
    { header: "核对项目", key: "label", width: 28 },
    { header: "数值 / 说明", key: "value", width: 64 },
  ];
  const requestedCount = Number(run.requested_count ?? 0);
  const matchedCount = Number(run.received_count ?? 0);
  const exportedCount = Number(run.exported_count ?? 0);
  const matchRate =
    requestedCount > 0
      ? `${((matchedCount / requestedCount) * 100).toFixed(2)}%`
      : "—";
  summarySheet.addRows([
    { label: "同步仓库", value: String(run.warehouse_name || jushuitanScope.warehouse) },
    { label: "完成时间", value: formatShanghaiTime(run.finished_at) || "—" },
    { label: "原始库存文件", value: String(run.source_file_name || "—") },
    { label: "网站商品编码总数", value: requestedCount },
    { label: "已成功匹配网站商品数", value: matchedCount },
    { label: "网站商品匹配率", value: matchRate },
    { label: "网站未匹配商品数（见 Sheet 2）", value: siteUnmatched.length },
    { label: "聚水潭去重导出总条数", value: exportedCount },
    { label: "聚水潭未匹配库存条数（见 Sheet 3）", value: sourceUnmatched.length },
    {
      label: "页面与表格条数核对备注",
      value: String(run.count_mismatch_note || "页面显示条数与导出表格行数一致"),
    },
    {
      label: "排查与补录说明",
      value:
        "系统按聚水潭「商品编码」或「其它属性5」与网站「商品编码 / 条码」精确匹配。若某商品未匹配，请在聚水潭补齐「其它属性5」或在网站核对条码后重新同步。",
    },
  ]);
  styleWorkbookHeader(summarySheet, "FF1E3A5F");
  summarySheet.eachRow((row, rowNumber) => {
    if (rowNumber === 1) return;
    row.height = 22;
    row.alignment = { vertical: "middle", wrapText: true };
  });

  // Sheet 2：网站未匹配商品（全量）
  const siteSheet = workbook.addWorksheet("网站未匹配商品");
  siteSheet.columns = [
    { header: "款式编码", key: "styleNo", width: 22, style: { numFmt: "@" } },
    { header: "货号", key: "articleNo", width: 22, style: { numFmt: "@" } },
    { header: "商品名称", key: "productName", width: 32 },
    { header: "网站商品编码", key: "skuCode", width: 26, style: { numFmt: "@" } },
    { header: "网站条码", key: "barcode", width: 24, style: { numFmt: "@" } },
    { header: "颜色", key: "colorName", width: 14 },
    { header: "尺码", key: "sizeName", width: 12 },
    { header: "SKU状态", key: "skuStatus", width: 12 },
    { header: "未匹配说明", key: "reason", width: 44 },
  ];
  for (const item of siteUnmatched) {
    const hasBarcode = Boolean(String(item.barcode || "").trim());
    siteSheet.addRow({
      styleNo: String(item.style_no ?? ""),
      articleNo: String(item.article_no ?? ""),
      productName: String(item.product_name ?? ""),
      skuCode: String(item.sku_code ?? ""),
      barcode: String(item.barcode ?? ""),
      colorName: String(item.color_name ?? ""),
      sizeName: String(item.size_name ?? ""),
      skuStatus: item.sku_status === "INACTIVE" ? "已停用" : "启用",
      reason: hasBarcode
        ? "聚水潭商品编码及其它属性5均未命中该商品编码或条码"
        : "聚水潭未匹配到该商品编码（网站条码为空，请核对聚水潭编码或其它属性5）",
    });
  }
  styleWorkbookHeader(siteSheet, "FF9A3412");
  if (siteUnmatched.length > 0) {
    siteSheet.autoFilter = { from: "A1", to: `I${siteSheet.rowCount}` };
  }

  // Sheet 3：聚水潭未匹配库存（全量）
  const sourceSheet = workbook.addWorksheet("聚水潭未匹配库存");
  sourceSheet.columns = [
    { header: "聚水潭商品编码", key: "sourceSku", width: 26, style: { numFmt: "@" } },
    { header: "聚水潭款式编码", key: "styleCode", width: 22, style: { numFmt: "@" } },
    { header: "其它属性5", key: "mappedCode", width: 24, style: { numFmt: "@" } },
    { header: "颜色及规格", key: "colorSize", width: 20 },
    { header: "实际库存数", key: "physicalQty", width: 14, style: { numFmt: "#,##0" } },
    { header: "订单占有数", key: "reservedQty", width: 14, style: { numFmt: "#,##0" } },
    { header: "销退仓库存", key: "returnQty", width: 14, style: { numFmt: "#,##0" } },
    { header: "进货仓库存", key: "incomingQty", width: 14, style: { numFmt: "#,##0" } },
    { header: "虚拟库存数", key: "virtualQty", width: 14, style: { numFmt: "#,##0" } },
    { header: "采购在途数", key: "inTransitQty", width: 14, style: { numFmt: "#,##0" } },
    { header: "调拨在途数", key: "transferTransitQty", width: 14, style: { numFmt: "#,##0" } },
    { header: "未匹配说明", key: "reason", width: 42 },
  ];
  for (const item of sourceUnmatched) {
    const q = (item.quantities ?? {}) as Record<string, unknown>;
    const hasMapped = Boolean(String(item.mapped_code || "").trim());
    sourceSheet.addRow({
      sourceSku: String(item.source_sku ?? ""),
      styleCode: String(item.style_code ?? ""),
      mappedCode: String(item.mapped_code ?? ""),
      colorSize: String(item.color_size ?? ""),
      physicalQty: quantityCellValue(q, "physical_qty"),
      reservedQty: quantityCellValue(q, "reserved_qty"),
      returnQty: quantityCellValue(q, "return_qty"),
      incomingQty: quantityCellValue(q, "incoming_qty"),
      virtualQty: quantityCellValue(q, "virtual_qty"),
      inTransitQty: quantityCellValue(q, "in_transit_qty"),
      transferTransitQty: quantityCellValue(q, "transfer_transit_qty"),
      reason: hasMapped
        ? "聚水潭商品编码及其它属性5均未匹配到网站商品编码或条码"
        : "聚水潭商品编码未匹配网站商品，且其它属性5为空",
    });
  }
  styleWorkbookHeader(sourceSheet, "FF1D4ED8");
  if (sourceUnmatched.length > 0) {
    sourceSheet.autoFilter = { from: "A1", to: `L${sourceSheet.rowCount}` };
  }

  const rawBuffer = await workbook.xlsx.writeBuffer();
  const dateTag = new Intl.DateTimeFormat("sv-SE", {
    timeZone: "Asia/Shanghai",
  }).format(run.finished_at ? new Date(String(run.finished_at)) : new Date());

  return {
    buffer: Buffer.from(rawBuffer as ArrayBuffer),
    fileName: `聚水潭未匹配库存明细_${dateTag}.xlsx`,
    siteUnmatchedCount: siteUnmatched.length,
    sourceUnmatchedCount: sourceUnmatched.length,
  };
}
