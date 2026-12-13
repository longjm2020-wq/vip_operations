import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  Injectable,
  CanActivate,
  ExecutionContext,
  Inject,
  SetMetadata,
  NestInterceptor,
  CallHandler,
} from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { Request, Response } from "express";
import { Observable, map } from "rxjs";
import { actorFor } from "./modules/auth/service.js";
import { Actor, Context, fail, requirePermission, parse, id } from "./core.js";
import { camel, db } from "../../../packages/database/src/index.js";
import { archiveSelectionPermissions, tableSelectionPermissions } from "../../../packages/contracts/src/table-permissions.js";
import { effectiveContentAccess, tableAccess } from "./modules/projects/library.js";
import { setCurrentAiUser } from "./ai-user-context.js";
export type AuthRequest = Request & { actor: Actor; originalActor?: Actor; requestId: string; selectionPermission?: string };
export const Public = () => SetMetadata("public", true);
export const Permission = (p: string) => SetMetadata("permission", p);
export function context(req: AuthRequest): Context {
  return {
    actor: req.actor,
    requestId: req.requestId,
    key: req.get("Idempotency-Key"),
  };
}
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(@Inject(Reflector) private reflector: Reflector) {}
  async canActivate(c: ExecutionContext) {
    const r = c.switchToHttp().getRequest<AuthRequest>();
    if (this.reflector.get("public", c.getHandler())) return true;
    r.actor = await actorFor(r.cookies?.session);
    setCurrentAiUser({
      userId: r.actor.id,
      username: r.actor.username,
      roleCodes: r.actor.roleCodes,
    });
    if (!["GET", "HEAD", "OPTIONS"].includes(r.method)) {
      if (
        r.get("X-CSRF-Token") !== r.actor.csrfToken ||
        r.get("Origin") !== process.env.APP_ORIGIN
      )
        fail("FORBIDDEN", "请求来源或安全令牌无效", 403);
    }
    const p = this.reflector.get<string>("permission", c.getHandler());
    if (p && ["selection.read", "selection.manage"].includes(p) && r.query.tableId !== undefined &&
      (r.path.startsWith("/api/v1/style-selections") || r.path.startsWith("/api/v1/selection-collections"))) {
      const tableId = parse(id, r.query.tableId);
      const table = await tableAccess(db,r.actor,tableId);
      const archive = table?.system_key === "PRODUCT_ARCHIVE";
      requirePermission(r.actor, archive ? (p === "selection.read" ? "product.read" : "product.update") : "project.read");
      const sharedLayoutWrite = r.method === "POST" && r.path.endsWith("/layout-preferences") && r.body?.sharedChanges && typeof r.body.sharedChanges === "object" && Object.keys(r.body.sharedChanges).length > 0;
      const protectionWrite = r.method === "POST" && r.path.endsWith("/protection");
      if ((p === "selection.manage" || sharedLayoutWrite) && !table.can_edit) fail("FORBIDDEN","仅获批准编辑的协作成员可以修改此表",403);
      if (protectionWrite && !table.can_manage) fail("FORBIDDEN","仅创建者和超级管理员可以管理保护规则",403);
      r.originalActor = r.actor;
      const mapped = (archive ? archiveSelectionPermissions : tableSelectionPermissions)(r.actor.permissions);
      r.actor = { ...r.actor, selectionWorkspaceScoped:true, permissions: [...mapped.filter(permission=>!["selection.manage","selection.protect"].includes(permission)),...(table.can_edit ? ["selection.manage"]:[]),...(table.can_manage ? ["selection.protect"]:[])] };
      r.selectionPermission = protectionWrite ? "selection.protect" : sharedLayoutWrite ? "selection.manage" : p;
    } else if (p && ["sop.manage", "project.create"].includes(p)) {
      const sopId = r.method === "PATCH" && r.path.match(/^\/api\/v1\/projects\/sops\/([1-9]\d*)\/?$/)?.[1];
      const projectId = r.method === "PATCH" && r.path.match(/^\/api\/v1\/projects\/([1-9]\d*)\/?$/)?.[1];
      const uploadProject = r.method === "POST" && /^\/api\/v1\/projects\/uploads\/?$/.test(r.path) && r.query.projectId !== undefined ? parse(id, r.query.projectId) : undefined;
      const resourceId = sopId || projectId || uploadProject;
      if (resourceId) {
        requirePermission(r.actor, "project.read");
        if (await effectiveContentAccess(db,r.actor,sopId ? "sop" : "project",resourceId) !== "EDIT") fail("FORBIDDEN","仅获批准编辑的协作成员可以修改此内容",403);
        r.actor = {...r.actor,permissions:[...new Set([...r.actor.permissions,p])]};
      } else requirePermission(r.actor,p);
    } else if (p) requirePermission(r.actor, p);
    return true;
  }
}
@Catch()
export class ErrorFilter implements ExceptionFilter {
  catch(e: any, host: ArgumentsHost) {
    const r = host.switchToHttp().getRequest<AuthRequest>(),
      res = host.switchToHttp().getResponse<Response>();
    let status = 500,
      body: any = {
        error: {
          code: "INTERNAL_ERROR",
          message: "操作未完成，请重试或联系管理员",
        },
      };
    if (e instanceof HttpException) {
      status = e.getStatus();
      body = e.getResponse();
    } else {
      const code =
        e.meta?.driverAdapterError?.cause?.originalCode ||
        e.meta?.code ||
        e.code;
      if (["23505", "P2002"].includes(code)) {
        const selectionNumber = JSON.stringify(e.meta || {}).includes("style_selection_number_unique");
        status = selectionNumber ? 400 : 409;
        body = {
          error: { code: selectionNumber ? "DUPLICATE_STYLE_NUMBER" : "DUPLICATE_CODE", message: selectionNumber ? "序缇款号已存在，不允许重复，请修改款号后保存" : "编码或业务记录已存在" },
        };
      } else if (["23503", "23514", "22001", "22P02"].includes(code)) {
        status = 400;
        body = {
          error: {
            code: "VALIDATION_ERROR",
            message: "关联记录或字段值不符合约束",
          },
        };
      } else
        console.error(
          JSON.stringify({
            requestId: r.requestId,
            errorType: e.constructor?.name,
            code: e.code,
          }),
        );
    }
    res.status(status).json({ ...body, requestId: r.requestId });
  }
}
@Injectable()
export class Envelope implements NestInterceptor {
  intercept(c: ExecutionContext, next: CallHandler): Observable<any> {
    const r = c.switchToHttp().getRequest<AuthRequest>();
    return next.handle().pipe(
      map((v) => ({
        ...(v && Array.isArray(v.data) && "total" in v
          ? camel(v)
          : { data: camel(v) }),
        requestId: r.requestId,
      })),
    );
  }
}
