import {
  Body,
  Controller,
  Get,
  HttpCode,
  Module,
  Param,
  Post,
  Query,
  Req,
  Res,
} from "@nestjs/common";
import type { Response } from "express";
import { ApiTags } from "@nestjs/swagger";
import { context, type AuthRequest } from "../../http.js";
import { fail } from "../../core.js";
import * as hub from "./service.js";

function assertAnyVipRead(r: AuthRequest) {
  const perms = r.actor.permissions;
  if (
    !perms.includes("inventory.read") &&
    !perms.includes("analytics.read") &&
    !perms.includes("product.read")
  ) {
    fail("FORBIDDEN", "需要库存、经营分析或商品查看权限", 403);
  }
}

function assertMonitoringManage(r: AuthRequest) {
  const perms = r.actor.permissions;
  if (
    !perms.includes("vip.settings") &&
    !perms.includes("inventory.adjust") &&
    !perms.includes("analytics.manage")
  ) {
    fail("FORBIDDEN", "需要唯品会接入或库存/分析管理权限", 403);
  }
}

@ApiTags("唯品会运营互通与监控补货")
@Controller("api/v1/vip-hub")
export class VipHubController {
  @Get("style-360")
  style360(@Req() r: AuthRequest, @Query("styleNo") styleNo = "") {
    assertAnyVipRead(r);
    return hub.getStyle360(context(r), styleNo);
  }

  @Post("style-metrics")
  @HttpCode(200)
  styleMetrics(@Req() r: AuthRequest, @Body() b: unknown) {
    assertAnyVipRead(r);
    return hub.getStyleBatchMetrics(context(r), b);
  }

  @Get("monitoring/overview")
  monitoringOverview(@Req() r: AuthRequest) {
    assertAnyVipRead(r);
    return hub.getMonitoringOverview(context(r));
  }

  @Post("monitoring/scan")
  @HttpCode(200)
  monitoringScan(@Req() r: AuthRequest) {
    assertAnyVipRead(r);
    return hub.runVipMonitoringScan({
      notifyWebhooks: false,
      userId: r.actor.id,
    });
  }

  @Post("monitoring/alerts/:id/action")
  @HttpCode(200)
  alertAction(
    @Req() r: AuthRequest,
    @Param("id") alertId: string,
    @Body() b: unknown,
  ) {
    assertAnyVipRead(r);
    return hub.handleMonitoringAlertAction(context(r), alertId, b);
  }

  @Get("monitoring/settings")
  monitoringSettings(@Req() r: AuthRequest) {
    assertAnyVipRead(r);
    return hub.getMonitoringSettings(context(r));
  }

  @Post("monitoring/settings")
  @HttpCode(200)
  saveMonitoringSettings(@Req() r: AuthRequest, @Body() b: unknown) {
    assertMonitoringManage(r);
    return hub.saveMonitoringSettings(context(r), b);
  }

  @Post("monitoring/test-webhook")
  @HttpCode(200)
  testWebhook(@Req() r: AuthRequest, @Body() b: unknown) {
    assertMonitoringManage(r);
    return hub.testMonitoringWebhook(context(r), b);
  }

  @Post("monitoring/send-digest")
  @HttpCode(200)
  sendDigest(@Req() r: AuthRequest) {
    assertMonitoringManage(r);
    return hub.sendDailyMonitoringDigest({ force: true, userId: r.actor.id });
  }

  @Get("replenishment/plan")
  replenishmentPlan(@Req() r: AuthRequest) {
    return hub.getSmartReplenishmentPlan(context(r));
  }

  @Post("replenishment/export")
  @HttpCode(200)
  async exportReplenishment(
    @Req() r: AuthRequest,
    @Body() b: unknown,
    @Res() res: Response,
  ) {
    const file = await hub.exportSmartReplenishmentWorkbook(context(r), b);
    const encodedName = encodeURIComponent(file.fileName);
    res.setHeader(
      "Content-Type",
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    );
    res.setHeader(
      "Content-Disposition",
      `attachment; filename="vip-replenishment.xlsx"; filename*=UTF-8''${encodedName}`,
    );
    res.setHeader("X-Export-Row-Count", String(file.rowCount));
    res.setHeader("Cache-Control", "no-store");
    res.send(file.buffer);
  }

  @Post("replenishment/orders")
  @HttpCode(200)
  createOrder(@Req() r: AuthRequest, @Body() b: unknown) {
    return hub.createReplenishmentOrder(context(r), b);
  }

  @Post("replenishment/orders/:id/status")
  @HttpCode(200)
  updateOrderStatus(
    @Req() r: AuthRequest,
    @Param("id") orderId: string,
    @Body() b: unknown,
  ) {
    return hub.updateReplenishmentOrderStatus(context(r), orderId, b);
  }
}

@Module({ controllers: [VipHubController] })
export class VipHubModule {}
