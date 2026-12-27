import {
  Body,
  Delete,
  Controller,
  Get,
  Post,
  Patch,
  Param,
  Query,
  Req,
  Res,
  HttpCode,
  Module,
} from "@nestjs/common";
import { ApiTags, ApiOperation } from "@nestjs/swagger";
import { Response } from "express";
import { db, rows, one, type Row } from "../../../packages/database/src/index.js";
import { context, AuthRequest, Permission, Public } from "./http.js";
import {
  parse,
  id,
  requirePermission,
  entity,
  command,
  fail,
  audit,
} from "./core.js";
import * as auth from "./modules/auth/service.js";
import { saveAvatar, avatarUrl } from "./modules/auth/avatar.js";
import {
  readUserAiUsageDetail,
  readUserAiUsageOverview,
  saveUserAiQuota,
} from "./ai-user-quota.js";
import { readAiDailyUsageOverview } from "./ai-daily-usage.js";
import * as master from "./modules/master/service.js";
import {
  productFields,
  writeProductField,
} from "./modules/master/product-fields.js";
import * as inventory from "./modules/inventory/service.js";
import { inventorySummary } from "./modules/inventory/summary.js";
import { saveInventoryImage, deleteInventoryImage, importInventoryImages, importInventoryImagesByArticle, readInventoryImage } from "./modules/inventory/images.js";
import { deleteInventorySkus } from "./modules/inventory/sku-delete.js";
import { inventoryTrend } from "./modules/inventory/trend.js";
import {
  jushuitanStatus,
  saveJushuitan,
  queueJushuitan,
  openJushuitanLogin,
  jushuitanLoginView,
  jushuitanLoginAction,
  cancelJushuitanLogin,
  disconnectJushuitan,
  jushuitanMatches,
  exportJushuitanUnmatchedWorkbook,
  jushuitanLocalTargets,
  publishLocalJushuitan,
  startLocalJushuitanRun,
  updateLocalJushuitanProgress,
  recordLocalJushuitanFailure,
} from "./modules/inventory/jushuitan.js";
import {
  previewJushuitanVirtualStock,
  exportJushuitanVirtualStockWorkbook,
} from "./modules/inventory/virtual-stock-export.js";
import { replenishmentPolicy, saveReplenishmentPolicy } from "./modules/inventory/replenishment-policy.js";
import { inventoryCalculationPolicy, saveInventoryCalculation } from "./modules/inventory/calculation-policy.js";
import { listInventoryCalculationFields, saveInventoryCalculationField, deleteInventoryCalculationField, setInventoryCalculationFieldView } from "./modules/inventory/calculation-fields.js";
import { InventoryFulfilmentController } from "./modules/inventory/controller.js";
import * as purchase from "./modules/purchases/service.js";
import * as suggestion from "./modules/suggestions/service.js";
import { list as auditLogs } from "./modules/audit/service.js";
import { vipStatus } from "./integrations/vip/index.js";
import { compassProbeRequestSchema } from "./integrations/vip/compass.js";
import { platformCatalog } from "./integrations/vip/catalog.js";
import { importVipControl, listVipControl } from "./integrations/vip/control.js";
import { listingRequestSchema } from "./integrations/vip/listing.js";
const paramId = (v: string) => parse(id, v);
@ApiTags("登录与权限")
@Controller("api/v1")
class AuthController {
  @Public() @Get("health") health() {
    return { status: "ok", vip: "disabled" };
  }
  @Public() @Post("auth/login") @HttpCode(200) async login(
    @Body() b: unknown,
    @Req() r: AuthRequest,
    @Res({ passthrough: true }) res: Response,
  ) {
    const result = await auth.login(b, r.ip || "local");
    res.cookie("session", result.token, {
      httpOnly: true,
      secure: new URL(process.env.APP_ORIGIN!).protocol === "https:",
      sameSite: "lax",
      path: "/",
      maxAge: result.maxAge,
    });
    return result.actor;
  }
  @Get("auth/me") me(@Req() r: AuthRequest) {
    return r.actor;
  }
  @Post("auth/avatar") @HttpCode(200) avatar(
    @Req() r: AuthRequest,
    @Body() b: unknown,
  ) {
    return saveAvatar(context(r), b);
  }
  @Get("auth/avatar") async avatarImage(
    @Req() r: AuthRequest,
    @Res() res: Response,
  ) {
    res.setHeader("Cache-Control", "private, no-store");
    res.redirect(await avatarUrl(context(r)));
  }
  @Post("auth/logout") @HttpCode(204) async logout(
    @Req() r: AuthRequest,
    @Res({ passthrough: true }) res: Response,
  ) {
    await auth.logout(r.cookies.session);
    res.clearCookie("session", { path: "/" });
  }
  @Permission("user.read") @Get("users") users() {
    return auth.users();
  }
  @Permission("user.read")
  @Get("users/ai-usage")
  usersAiUsage(@Query() q: Row, @Res({ passthrough: true }) res: Response) {
    res.setHeader("Cache-Control", "private, no-store");
    return readUserAiUsageOverview(q.days);
  }
  @Permission("user.read")
  @Get("users/ai-daily-usage")
  usersAiDailyUsage(@Query() q: Row, @Res({ passthrough: true }) res: Response) {
    res.setHeader("Cache-Control", "private, no-store");
    return readAiDailyUsageOverview({
      days: q.days,
      channel: q.channel,
      model: q.model,
    });
  }
  @Permission("user.read")
  @Get("users/:id/ai-usage")
  userAiUsageDetail(
    @Param("id") v: string,
    @Query() q: Row,
    @Res({ passthrough: true }) res: Response,
  ) {
    res.setHeader("Cache-Control", "private, no-store");
    return readUserAiUsageDetail(paramId(v), q.days);
  }
  @Permission("user.manage")
  @Patch("users/:id/ai-quota")
  saveUserAiQuota(
    @Req() r: AuthRequest,
    @Param("id") v: string,
    @Body() b: unknown,
  ) {
    return saveUserAiQuota(context(r), paramId(v), b);
  }
  @Permission("user.manage") @Post("users") create(
    @Req() r: AuthRequest,
    @Body() b: unknown,
  ) {
    return auth.userWrite(context(r), b);
  }
  @Permission("user.manage") @Patch("users/:id") edit(
    @Req() r: AuthRequest,
    @Param("id") v: string,
    @Body() b: unknown,
  ) {
    return auth.userWrite(context(r), b, paramId(v));
  }
  @Permission("user.manage")
  @Post("users/:id/reset-password")
  @HttpCode(200)
  reset(@Req() r: AuthRequest, @Param("id") v: string, @Body() b: unknown) {
    return auth.resetPassword(context(r), paramId(v), b);
  }
  @Permission("role.read") @Get("roles") roles() {
    return auth.roles();
  }
  @Permission("role.manage") @Post("roles") role(
    @Req() r: AuthRequest,
    @Body() b: unknown,
  ) {
    return auth.roleWrite(context(r), b);
  }
  @Permission("role.manage") @Patch("roles/:id") roleEdit(
    @Req() r: AuthRequest,
    @Param("id") v: string,
    @Body() b: unknown,
  ) {
    return auth.roleWrite(context(r), b, paramId(v));
  }
  @Permission("role.manage") @Delete("roles/:id") roleDelete(
    @Req() r: AuthRequest,
    @Param("id") v: string,
  ) {
    return auth.roleDelete(context(r), paramId(v));
  }
  @Permission("role.read") @Get("permissions") permissions() {
    return rows(db, "SELECT code,name FROM permissions ORDER BY code");
  }
}
@ApiTags("库存")
@Controller("api/v1/inventory")
class InventoryController {
  @Permission("inventory.read") @Get("jushuitan") jushuitan() {
    return jushuitanStatus();
  }
  @Permission("inventory.read") @Get("jushuitan/matches") jushuitanMatches(
    @Query() q: Row,
  ) {
    return jushuitanMatches(q);
  }
  @Permission("inventory.read")
  @Get("jushuitan/unmatched-export")
  async jushuitanUnmatchedExport(
    @Query("runId") runId: string | undefined,
    @Res() res: Response,
  ) {
    const file = await exportJushuitanUnmatchedWorkbook(runId);
    const encodedName = encodeURIComponent(file.fileName);
    res.setHeader(
      "Content-Type",
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    );
    res.setHeader(
      "Content-Disposition",
      `attachment; filename="jushuitan-unmatched.xlsx"; filename*=UTF-8''${encodedName}`,
    );
    res.setHeader("X-Site-Unmatched-Count", String(file.siteUnmatchedCount));
    res.setHeader("X-Source-Unmatched-Count", String(file.sourceUnmatchedCount));
    res.setHeader("Cache-Control", "no-store");
    res.send(file.buffer);
  }
  @Permission("inventory.read")
  @Post("jushuitan/virtual-stock/preview")
  @HttpCode(200)
  jushuitanVirtualStockPreview(@Req() r: AuthRequest, @Body() b: unknown) {
    return previewJushuitanVirtualStock(r.actor, b);
  }
  @Permission("inventory.read")
  @Post("jushuitan/virtual-stock/export")
  async jushuitanVirtualStockExport(
    @Req() r: AuthRequest,
    @Body() b: unknown,
    @Res() res: Response,
  ) {
    const file = await exportJushuitanVirtualStockWorkbook(r.actor, b);
    const encodedName = encodeURIComponent(file.fileName);
    res.setHeader(
      "Content-Type",
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    );
    res.setHeader(
      "Content-Disposition",
      `attachment; filename="jushuitan-virtual-stock.xlsx"; filename*=UTF-8''${encodedName}`,
    );
    res.setHeader("X-Total-Count", String(file.totalCount));
    res.setHeader("X-Boosted-Count", String(file.boostedCount));
    res.setHeader("X-Warning-Count", String(file.warningCount));
    res.setHeader("Cache-Control", "no-store");
    res.status(200).send(file.buffer);
  }
  @Permission("inventory.adjust") @Post("jushuitan/settings") jushuitanSave(
    @Req() r: AuthRequest,
    @Body() b: unknown,
  ) {
    return saveJushuitan(context(r), b);
  }
  @Permission("inventory.adjust") @Post("jushuitan/login") jushuitanLogin(
    @Req() r: AuthRequest,
  ) {
    return openJushuitanLogin(context(r));
  }
  @Permission("inventory.adjust")
  @Get("jushuitan/login/:id")
  jushuitanLoginView(@Req() r: AuthRequest, @Param("id") id: string, @Res({ passthrough: true }) res: Response) {
    res.setHeader("Cache-Control", "no-store");
    return jushuitanLoginView(context(r), id);
  }
  @Permission("inventory.adjust")
  @Post("jushuitan/login/:id/action")
  jushuitanLoginAction(
    @Req() r: AuthRequest,
    @Param("id") id: string,
    @Body() b: unknown,
  ) {
    return jushuitanLoginAction(context(r), id, b);
  }
  @Permission("inventory.adjust")
  @Post("jushuitan/login/:id/cancel")
  jushuitanLoginCancel(@Req() r: AuthRequest, @Param("id") id: string) {
    return cancelJushuitanLogin(context(r), id);
  }
  @Permission("inventory.adjust")
  @Post("jushuitan/disconnect")
  jushuitanDisconnect(@Req() r: AuthRequest) {
    return disconnectJushuitan(context(r));
  }
  @Permission("inventory.adjust") @Post("jushuitan/sync") jushuitanSync(
    @Req() r: AuthRequest,
  ) {
    return queueJushuitan(context(r));
  }
  @Permission("inventory.adjust") @Get("jushuitan/local-targets") jushuitanLocalTargets(
    @Req() r: AuthRequest,
  ) {
    return jushuitanLocalTargets(context(r));
  }
  @Permission("inventory.adjust") @Post("jushuitan/local-run/start") jushuitanLocalRunStart(
    @Req() r: AuthRequest,
    @Body() b: unknown,
  ) {
    return startLocalJushuitanRun(context(r), b);
  }
  @Permission("inventory.adjust") @Post("jushuitan/local-run/progress") jushuitanLocalRunProgress(
    @Req() r: AuthRequest,
    @Body() b: unknown,
  ) {
    return updateLocalJushuitanProgress(context(r), b);
  }
  @Permission("inventory.adjust") @Post("jushuitan/local-publish") jushuitanLocalPublish(
    @Req() r: AuthRequest,
    @Body() b: unknown,
  ) {
    return publishLocalJushuitan(context(r), b);
  }
  @Permission("inventory.adjust") @Post("jushuitan/local-failure") jushuitanLocalFailure(
    @Req() r: AuthRequest,
    @Body() b: unknown,
  ) {
    return recordLocalJushuitanFailure(context(r), b);
  }
  @Permission("inventory.read") @Get() list(@Query() q: any) {
    return inventory.balances(q);
  }
  @Permission("inventory.read") @Get("images/:imageId") async image(@Param("imageId") v: string, @Res() res: Response) {
    const file = await readInventoryImage(v);
    // Identifiers change on every replacement, so the bytes are immutable.
    res.setHeader("Content-Type", file.content_type);
    res.setHeader("Cache-Control", "private, max-age=86400, immutable");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.send(Buffer.from(file.content));
  }
  @Permission("inventory.adjust") @Post("images") saveImage(@Req() r: AuthRequest, @Body() b: unknown) {
    return saveInventoryImage(context(r), b);
  }
  @Permission("inventory.adjust") @Post("images/delete") deleteImage(@Req() r: AuthRequest, @Body() b: unknown) {
    return deleteInventoryImage(context(r), b);
  }
  @Permission("inventory.adjust") @Post("images/batch") importImages(@Req() r: AuthRequest, @Body() b: unknown) {
    return importInventoryImages(context(r), b);
  }
  @Permission("inventory.adjust") @Post("images/batch-by-article") importImagesByArticle(@Req() r: AuthRequest, @Body() b: unknown) {
    return importInventoryImagesByArticle(context(r), b);
  }
  @Permission("product.update") @Post("skus/delete") deleteSkus(@Req() r: AuthRequest, @Body() b: unknown) {
    return deleteInventorySkus(context(r), b);
  }
  @Permission("inventory.read") @Get("summary") summary(@Req() r: AuthRequest, @Query() q: any) {
    return inventorySummary(q, db, r.actor.id, r.actor.permissions);
  }
  @Permission("inventory.read") @Post("summary") searchSummary(@Req() r: AuthRequest, @Body() q: Record<string, unknown>) {
    if (!q || typeof q !== "object" || Array.isArray(q)) fail("VALIDATION_ERROR", "请提供有效的库存查询条件", 400);
    return inventorySummary(q, db, r.actor.id, r.actor.permissions);
  }
  @Permission("inventory.read") @Get("trend") trend(@Req() r: AuthRequest, @Query() q: unknown) {
    return inventoryTrend(r.actor, q);
  }
  @Permission("inventory.read") @Get("replenishment-policy") policy(@Req() r: AuthRequest) {
    return replenishmentPolicy(r.actor.id);
  }
  @Permission("inventory.read") @Get("calculation-policy") calculation(@Req() r: AuthRequest) {
    return inventoryCalculationPolicy(r.actor.id);
  }
  @Permission("inventory.read") @Post("calculation-policy") saveCalculation(@Req() r: AuthRequest, @Body() b: unknown) {
    return saveInventoryCalculation(context(r), b);
  }
  @Permission("inventory.read") @Get("calculation-fields") calculationFields(@Req() r: AuthRequest) {
    return listInventoryCalculationFields(r.actor);
  }
  @Permission("inventory.read") @Post("calculation-fields") saveCalculationField(@Req() r: AuthRequest, @Body() b: unknown) {
    return saveInventoryCalculationField(context(r), b);
  }
  @Permission("inventory.read") @Post("calculation-fields/delete") deleteCalculationField(@Req() r: AuthRequest, @Body() b: unknown) {
    return deleteInventoryCalculationField(context(r), b);
  }
  @Permission("inventory.read") @Post("calculation-fields/view") calculationFieldView(@Req() r: AuthRequest, @Body() b: unknown) {
    return setInventoryCalculationFieldView(context(r), b);
  }
  @Permission("inventory.read") @Post("replenishment-policy") savePolicy(@Req() r: AuthRequest, @Body() b: unknown) {
    return saveReplenishmentPolicy(context(r), b);
  }
  @Permission("inventory.read") @Get("transactions") transactions(
    @Query() q: any,
  ) {
    return inventory.transactions(q);
  }
  @Permission("inventory.adjust")
  @Post("adjustments")
  @ApiOperation({ summary: "事务库存调整，要求Idempotency-Key" })
  adjust(@Req() r: AuthRequest, @Body() b: unknown) {
    return inventory.adjust(context(r), b);
  }
  @Permission("inventory.read") @Get("adjustments/:id") adjustment(
    @Param("id") v: string,
  ) {
    return entity(db, "inventory_adjustments", paramId(v));
  }
  @Permission("inventory.read") @Get(":id/transactions") history(
    @Param("id") v: string,
    @Query() q: any,
  ) {
    return inventory.transactions({ ...q, skuId: paramId(v) });
  }
  @Permission("inventory.read") @Get(":id") async detail(
    @Param("id") v: string,
    @Query() q: any,
  ) {
    await entity(db, "skus", paramId(v));
    return {
      balances: (await inventory.balances({ ...q, skuId: v, pageSize: 100 }))
        .data,
      totals: await inventory.snapshot(db, v),
    };
  }
}
@ApiTags("采购单")
@Controller("api/v1/purchase-orders")
class PurchaseController {
  @Permission("purchase.read") @Get() list(@Query() q: any) {
    return purchase.list("purchase_orders", q);
  }
  @Permission("purchase.read") @Get(":id") detail(@Param("id") v: string) {
    return purchase.detail("purchase_orders", paramId(v));
  }
  @Permission("purchase.create") @Post() create(
    @Req() r: AuthRequest,
    @Body() b: unknown,
  ) {
    return purchase.createPo(context(r), b);
  }
  @Permission("purchase.update") @Patch(":id") edit(
    @Req() r: AuthRequest,
    @Param("id") v: string,
    @Body() b: unknown,
  ) {
    return purchase.editPo(context(r), paramId(v), b);
  }
  @Permission("purchase.submit") @Post(":id/submit") @HttpCode(200) submit(
    @Req() r: AuthRequest,
    @Param("id") v: string,
    @Body() b: unknown,
  ) {
    return purchase.poCommand(context(r), paramId(v), "submit", b);
  }
  @Permission("purchase.confirm") @Post(":id/confirm") @HttpCode(200) confirm(
    @Req() r: AuthRequest,
    @Param("id") v: string,
    @Body() b: unknown,
  ) {
    return purchase.poCommand(context(r), paramId(v), "confirm", b);
  }
  @Permission("purchase.cancel") @Post(":id/cancel") @HttpCode(200) cancel(
    @Req() r: AuthRequest,
    @Param("id") v: string,
    @Body() b: unknown,
  ) {
    return purchase.poCommand(context(r), paramId(v), "cancel", b);
  }
}
@ApiTags("到货入库")
@Controller("api/v1/receipts")
class ReceiptController {
  @Permission("receipt.read") @Get() list(@Query() q: any) {
    return purchase.list("receipts", q);
  }
  @Permission("receipt.read") @Get(":id") detail(@Param("id") v: string) {
    return purchase.detail("receipts", paramId(v));
  }
  @Permission("receipt.create") @Post() create(
    @Req() r: AuthRequest,
    @Body() b: unknown,
  ) {
    return purchase.createReceipt(context(r), b);
  }
  @Permission("receipt.update") @Patch(":id") edit(
    @Req() r: AuthRequest,
    @Param("id") v: string,
    @Body() b: unknown,
  ) {
    return purchase.editReceipt(context(r), paramId(v), b);
  }
  @Permission("receipt.update")
  @Post(":id/mark-received")
  @HttpCode(200)
  received(@Req() r: AuthRequest, @Param("id") v: string, @Body() b: unknown) {
    return purchase.receiptCommand(context(r), paramId(v), "mark-received", b);
  }
  @Permission("receipt.post") @Post(":id/post") @HttpCode(200) post(
    @Req() r: AuthRequest,
    @Param("id") v: string,
    @Body() b: unknown,
  ) {
    return purchase.receiptCommand(context(r), paramId(v), "post", b);
  }
  @Permission("receipt.update") @Post(":id/cancel") @HttpCode(200) cancel(
    @Req() r: AuthRequest,
    @Param("id") v: string,
    @Body() b: unknown,
  ) {
    return purchase.receiptCommand(context(r), paramId(v), "cancel", b);
  }
}
@ApiTags("采购建议")
@Controller("api/v1/purchase-suggestions")
class SuggestionController {
  @Permission("purchase.read") @Get() list(@Query() q: any) {
    return suggestion.suggestions(q);
  }
  @Permission("purchase.read") @Get(":id") detail(@Param("id") v: string) {
    return entity(db, "purchase_suggestions", paramId(v));
  }
  @Permission("purchase.suggest") @Post("generate") @HttpCode(200) generate(
    @Req() r: AuthRequest,
    @Body() b: unknown,
  ) {
    return suggestion.generate(context(r), b);
  }
  @Permission("purchase.suggest") @Post(":id/accept") @HttpCode(200) accept(
    @Req() r: AuthRequest,
    @Param("id") v: string,
    @Body() b: unknown,
  ) {
    return suggestion.processSuggestion(context(r), paramId(v), "accept", b);
  }
  @Permission("purchase.suggest") @Post(":id/ignore") @HttpCode(200) ignore(
    @Req() r: AuthRequest,
    @Param("id") v: string,
    @Body() b: unknown,
  ) {
    return suggestion.processSuggestion(context(r), paramId(v), "ignore", b);
  }
}
@ApiTags("审计与接入")
@Controller("api/v1")
class SystemController {
  @Permission("vip.settings") @Get("integrations/vip/control") control(
    @Query() q: any,
  ) {
    return listVipControl(q);
  }
  @Permission("vip.settings") @Post("integrations/vip/control/import") @HttpCode(200) importControl(
    @Req() r: AuthRequest, @Body() b: unknown,
  ) {
    return importVipControl(context(r), b);
  }
  @Permission("vip.settings") @Get("integrations/vip/catalog") async catalog(
    @Query() q: any,
  ) {
    return platformCatalog(q);
  }
  @Permission("vip.settings") @Post("integrations/vip/sync") async sync(
    @Req() r: AuthRequest,
  ) {
    return command(context(r), "vip.catalog.request", {}, async (tx) => {
      const requested = await rows(
        tx,
        "UPDATE vop_connections SET requested_at=now() RETURNING namespace",
      );
      if (!requested.length) fail("NOT_CONFIGURED", "同步服务尚未配置", 409);
      await rows(
        tx,
        "UPDATE vop_detail_jobs SET next_run_at=now() RETURNING namespace",
      );
      await rows(
        tx,
        "UPDATE vop_detail_tasks SET next_run_at=now() RETURNING namespace",
      );
      await rows(tx, `UPDATE vop_listing_jobs SET status='READY',next_run_at=now(),
        run_id=gen_random_uuid(),run_started_at=NULL,run_finished_at=NULL,run_total=0,run_completed=0,run_failed=0
        WHERE status NOT IN ('READY','RUNNING','CONTINUING') RETURNING namespace`);
      await rows(tx, "UPDATE vop_listing_states SET next_run_at=now() RETURNING namespace");
      await audit(tx, context(r), "VIP_SYNC_REQUEST", "vip", null, null, {
        capability: "SCHEDULE_CATALOG",
      });
      return { requested: true };
    });
  }
  @Permission("vip.settings") @Get("integrations/vip/status") vip() {
    return vipStatus();
  }
  @Permission("vip.settings") @Post("integrations/vip/listing/sync") async listingSync(
    @Req() r: AuthRequest, @Body() b: unknown,
  ) {
    const input = parse(listingRequestSchema, b);
    return command(context(r), "vip.listing.request", input, async (tx) => {
      const connection = await one(tx, "SELECT namespace FROM vop_connections WHERE namespace=$1 FOR UPDATE", input.namespace);
      if (!connection) fail("NOT_CONFIGURED", "商品状态采集连接尚未配置", 409);
      const job = await one(tx, "SELECT status,requested_at,run_id FROM vop_listing_jobs WHERE namespace=$1 FOR UPDATE", input.namespace);
      if (job && ["READY","RUNNING","CONTINUING"].includes(job.status)) return { requested: true, runId: job.run_id, alreadyRunning: true };
      if (job?.requested_at && Date.now()-new Date(job.requested_at).getTime()<60000)
        fail("LISTING_REQUEST_RATE_LIMIT", "请等待一分钟再更新商品状态", 429);
      const scheduled = await one(tx, `INSERT INTO vop_listing_jobs(namespace,requested_at,run_id) VALUES($1,now(),gen_random_uuid())
        ON CONFLICT(namespace) DO UPDATE SET status='READY',next_run_at=now(),requested_at=now(),last_error=NULL,
        run_id=EXCLUDED.run_id,run_started_at=NULL,run_finished_at=NULL,run_total=0,run_completed=0,run_failed=0,full_run=false,updated_at=now()
        RETURNING run_id`, input.namespace);
      await rows(tx, "UPDATE vop_listing_states SET next_run_at=now() WHERE namespace=$1 RETURNING barcode_key", input.namespace);
      await audit(tx, context(r), "VIP_LISTING_SYNC_REQUEST", "vip", null, null, { namespace: input.namespace, capability: "BARCODE_LISTING" });
      return { requested: true, runId: scheduled!.run_id };
    });
  }
  @Permission("vip.settings") @Post("integrations/vip/compass/probe") async compassProbe(
    @Req() r: AuthRequest,
    @Body() b: unknown,
  ) {
    const input = parse(compassProbeRequestSchema, b);
    return command(context(r), "vip.compass.probe", input, async (tx) => {
      const job = await one(tx,
        "SELECT ready_for_probe,status,last_probe_at FROM vop_compass_probes WHERE namespace=$1 FOR UPDATE",
        input.namespace,
      );
      if (!job?.ready_for_probe)
        fail("COMPASS_NOT_CONFIGURED", "请先由商务开通罗盘取数，并在 Worker 配置账号、公钥对应的私钥、API code 和查询参数", 409);
      if (["RUNNING", "PENDING"].includes(job.status)) return { requested: true };
      if (job.last_probe_at && Date.now() - new Date(job.last_probe_at).getTime() < 60000)
        fail("COMPASS_PROBE_RATE_LIMIT", "验证后请等待一分钟再重试", 429);
      await rows(tx,
        "UPDATE vop_compass_probes SET requested_at=now(),status='PENDING',updated_at=now() WHERE namespace=$1 RETURNING namespace",
        input.namespace,
      );
      await audit(tx, context(r), "VIP_COMPASS_PROBE_REQUEST", "vip", null, null, {
        namespace: input.namespace, pageLimit: 1, writesAnalytics: false,
      });
      return { requested: true };
    });
  }
  @Permission("audit.read") @Get("audit-logs") async audit(@Req() request:AuthRequest,@Query() q: any) {
    return auditLogs(context(request),q);
  }
}
@ApiTags("商品与基础资料")
@Controller("api/v1")
class MasterController {
  @Permission("product.read") @Get("product-fields") productFields() {
    return productFields();
  }
  @Permission("product.update") @Post("product-fields") addProductField(
    @Req() r: AuthRequest,
    @Body() b: unknown,
  ) {
    return writeProductField(context(r), b);
  }
  @Permission("product.update")
  @Patch("product-fields/:field")
  editProductField(
    @Req() r: AuthRequest,
    @Param("field") field: string,
    @Body() b: unknown,
  ) {
    return writeProductField(context(r), b, field);
  }
  @Permission("product.update")
  @Post("categories/initialize")
  initializeCategories(@Req() r: AuthRequest) {
    return master.initializeWomenCategories(context(r));
  }
  @Delete(":resource/:id") remove(
    @Req() r: AuthRequest,
    @Param("resource") name: master.Resource,
    @Param("id") v: string,
  ) {
    requirePermission(r.actor, "product.update");
    return master.mappingDelete(context(r), name, paramId(v));
  }
  @Permission("product.read") @Get("products/:id/skus") skus(
    @Param("id") v: string,
    @Query() q: any,
  ) {
    return master.masterList("skus", { ...q, productId: paramId(v) });
  }
  @Permission("product.create") @Post("products/:id/skus") skuCreate(
    @Req() r: AuthRequest,
    @Param("id") v: string,
    @Body() b: any,
  ) {
    return master.masterWrite(context(r), "skus", {
      ...b,
      productId: paramId(v),
    });
  }
  @Get(":resource") list(
    @Req() r: AuthRequest,
    @Param("resource") name: master.Resource,
    @Query() q: any,
  ) {
    const resource = master.getResource(name);
    requirePermission(r.actor, resource.permission + ".read");
    return master.masterList(name, q);
  }
  @Get(":resource/:id") detail(
    @Req() r: AuthRequest,
    @Param("resource") name: master.Resource,
    @Param("id") v: string,
  ) {
    const resource = master.getResource(name);
    requirePermission(r.actor, resource.permission + ".read");
    return entity(db, resource.table, paramId(v));
  }
  @Post(":resource") create(
    @Req() r: AuthRequest,
    @Param("resource") name: master.Resource,
    @Body() b: unknown,
  ) {
    const resource = master.getResource(name);
    requirePermission(
      r.actor,
      resource.permission === "product"
        ? ["brands", "categories", "color-mappings", "size-mappings"].includes(
            name,
          )
          ? "product.update"
          : "product.create"
        : resource.permission + ".manage",
    );
    return master.masterWrite(context(r), name, b);
  }
  @Patch(":resource/:id") edit(
    @Req() r: AuthRequest,
    @Param("resource") name: master.Resource,
    @Param("id") v: string,
    @Body() b: unknown,
  ) {
    const resource = master.getResource(name);
    requirePermission(
      r.actor,
      resource.permission === "product"
        ? "product.update"
        : resource.permission + ".manage",
    );
    return master.masterWrite(context(r), name, b, paramId(v));
  }
}
@Module({ controllers: [AuthController] })
export class AuthModule {}
@Module({ controllers: [InventoryFulfilmentController, InventoryController] })
export class InventoryModule {}
@Module({
  controllers: [PurchaseController, ReceiptController, SuggestionController],
})
export class PurchaseModule {}
@Module({ controllers: [SystemController] })
export class SystemModule {}
@Module({ controllers: [MasterController] })
export class MasterModule {}
