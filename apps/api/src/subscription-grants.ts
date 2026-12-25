import { randomUUID } from "node:crypto";
import { z } from "zod";
import {
  db,
  one,
  rows,
  type Row,
} from "../../../packages/database/src/index.js";
import { audit, fail, parse, type Context } from "./core.js";
import { normalizeAiUserId } from "./ai-user-context.js";

const uuidSchema = z.string().uuid();
const userIdSchema = z.string().regex(/^[1-9]\d{0,18}$/);
const engineSchema = z.enum(["codex", "antigravity"]);

export const saveProfileGrantsSchema = z
  .object({
    profileId: uuidSchema,
    engine: engineSchema,
    accountLabel: z.string().trim().min(1).max(64),
    granteeUserIds: z.array(userIdSchema).max(50),
    note: z.string().trim().max(200).optional(),
  })
  .strict();

export const profileSyncSchema = z
  .discriminatedUnion("op", [
    z
      .object({
        op: z.literal("rename"),
        profileId: uuidSchema,
        accountLabel: z.string().trim().min(1).max(64),
      })
      .strict(),
    z
      .object({
        op: z.literal("revoke"),
        profileId: uuidSchema,
      })
      .strict(),
  ]);

export interface DelegatedCapabilities {
  antigravityVision?: boolean;
  antigravitySearch?: boolean;
}

export interface OnlineDelegatedRoute {
  granterUserId: string;
  allowedProfiles: string[];
  engines: ("codex" | "antigravity")[];
  capabilities: DelegatedCapabilities;
}

export interface DelegatedSubscriptionStatus {
  grantedCount: number;
  onlineCount: number;
  online: boolean;
  engines: ("codex" | "antigravity")[];
  capabilities: DelegatedCapabilities;
}

export function isSuperAdminActor(actor?: { roleCodes?: string[] }): boolean {
  return Boolean(actor?.roleCodes?.includes("SUPER_ADMIN"));
}

function assertSuperAdmin(ctx: Context): string {
  if (!isSuperAdminActor(ctx.actor)) {
    fail("FORBIDDEN", "仅超级管理员可管理订阅账号授权", 403);
  }
  return String(ctx.actor.id);
}

/** 识别数据库表或列尚未迁移的错误码，保证灰度/旧库启动时平滑降级。 */
export function isMissingGrantSchemaError(error: unknown): boolean {
  const err = error as {
    code?: string;
    meta?: {
      code?: string;
      driverAdapterError?: { cause?: { originalCode?: string } };
    };
  };
  const code =
    err?.meta?.driverAdapterError?.cause?.originalCode ||
    err?.meta?.code ||
    err?.code;
  return code === "42P01" || code === "42703";
}

function normalizeCapabilities(raw: unknown): DelegatedCapabilities {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const obj = raw as Record<string, unknown>;
  return {
    ...(obj.antigravityVision === true ? { antigravityVision: true } : {}),
    ...(obj.antigravitySearch === true ? { antigravitySearch: true } : {}),
  };
}

function normalizeEngineList(values: Iterable<unknown>): ("codex" | "antigravity")[] {
  const set = new Set<"codex" | "antigravity">();
  for (const v of values) {
    if (v === "codex" || v === "antigravity") set.add(v);
  }
  return [...set];
}

/** 查询可被超级管理员授权订阅账号的活跃用户列表（排除当前超管本人）。 */
export async function listSubscriptionGrantCandidates(ctx: Context) {
  const granterId = assertSuperAdmin(ctx);
  const result = await rows(
    db,
    `SELECT u.id::text AS id, u.username, u.display_name, u.status,
            COALESCE((
              SELECT json_agg(r.name ORDER BY CASE r.code WHEN 'SUPER_ADMIN' THEN 0 WHEN 'ADMIN' THEN 1 ELSE 2 END, r.name)
              FROM public.user_roles ur JOIN public.roles r ON r.id = ur.role_id
              WHERE ur.user_id = u.id
            ), '[]') AS role_names
     FROM public.users u
     WHERE u.status = 'ACTIVE' AND u.id <> $1::bigint
     ORDER BY u.id ASC`,
    granterId,
  );
  return result.map((r) => ({
    userId: String(r.id),
    username: String(r.username),
    displayName: String(r.display_name),
    roleNames: Array.isArray(r.role_names) ? r.role_names.map(String) : [],
  }));
}

/** 查询当前超级管理员名下的未撤销订阅账号授权记录及对应在线状态。 */
export async function listSubscriptionAccountGrants(
  ctx: Context,
  rawProfileId?: string,
) {
  const granterId = assertSuperAdmin(ctx);
  const profileId = rawProfileId
    ? parse(uuidSchema, rawProfileId)
    : undefined;
  let list: Row[] = [];
  let leaseRow: Row | undefined;
  try {
    [list, leaseRow] = await Promise.all([
      rows(
        db,
        `SELECT g.id::text AS id,
                g.profile_id::text AS profile_id,
                g.engine,
                g.account_label,
                g.grantee_user_id::text AS grantee_user_id,
                g.note,
                g.created_at,
                g.updated_at,
                u.username,
                u.display_name,
                u.status AS user_status
         FROM public.subscription_account_grants g
         JOIN public.users u ON u.id = g.grantee_user_id
         WHERE g.granter_user_id = $1::bigint
           AND g.revoked_at IS NULL
           ${profileId ? "AND g.profile_id = $2::uuid" : ""}
         ORDER BY g.profile_id, g.created_at ASC`,
        ...(profileId ? [granterId, profileId] : [granterId]),
      ),
      one(
        db,
        `SELECT online_until > now() AS online,
                agent_slots,
                ready_profiles::text[] AS ready_profiles,
                capabilities
         FROM public.subscription_inference
         WHERE owner_id = $1::bigint`,
        granterId,
      ),
    ]);
  } catch (error) {
    if (isMissingGrantSchemaError(error)) {
      return {
        hostOnline: false,
        agentSlots: 0,
        grants: [],
      };
    }
    throw error;
  }
  const hostOnline = Boolean(leaseRow?.online && Number(leaseRow?.agent_slots ?? 0) > 0);
  const readyProfiles = Array.isArray(leaseRow?.ready_profiles)
    ? leaseRow.ready_profiles.map(String)
    : [];
  const readySet = new Set(readyProfiles);
  return {
    hostOnline,
    agentSlots: Number(leaseRow?.agent_slots ?? 0),
    grants: list.map((r) => {
      const pid = String(r.profile_id);
      const profileOnline =
        hostOnline && (readySet.size === 0 || readySet.has(pid));
      return {
        id: String(r.id),
        profileId: pid,
        engine: String(r.engine) as "codex" | "antigravity",
        accountLabel: String(r.account_label || ""),
        granteeUserId: String(r.grantee_user_id),
        granteeUsername: String(r.username),
        granteeDisplayName: String(r.display_name),
        granteeStatus: String(r.user_status),
        note: String(r.note || ""),
        online: profileOnline,
        createdAt: new Date(String(r.created_at)).toISOString(),
        updatedAt: new Date(String(r.updated_at)).toISOString(),
      };
    }),
  };
}

/** 批量保存超级管理员某个本机订阅账号的授权用户清单。 */
export async function saveProfileSubscriptionGrants(
  ctx: Context,
  input: unknown,
) {
  const granterId = assertSuperAdmin(ctx);
  const data = parse(saveProfileGrantsSchema, input);
  const dedupedIds = [...new Set(data.granteeUserIds)];
  if (dedupedIds.includes(granterId)) {
    fail("INVALID_INPUT", "不能将本人订阅账号重复授权给自己", 400);
  }
  if (dedupedIds.length > 0) {
    const validUsers = await rows(
      db,
      `SELECT id::text AS id FROM public.users
       WHERE id = ANY($1::bigint[]) AND status = 'ACTIVE'`,
      dedupedIds,
    );
    const validSet = new Set(validUsers.map((u) => String(u.id)));
    const invalid = dedupedIds.filter((id) => !validSet.has(id));
    if (invalid.length > 0) {
      fail("INVALID_INPUT", "所选用户包含不存在或已停用的账号，请刷新后重试", 400);
    }
  }
  const note = data.note ?? "";
  await db.$transaction(async (tx) => {
    if (dedupedIds.length === 0) {
      await tx.$executeRawUnsafe(
        `UPDATE public.subscription_account_grants
         SET revoked_at = now(), updated_at = now()
         WHERE granter_user_id = $1::bigint AND profile_id = $2::uuid AND revoked_at IS NULL`,
        granterId,
        data.profileId,
      );
    } else {
      await tx.$executeRawUnsafe(
        `UPDATE public.subscription_account_grants
         SET revoked_at = now(), updated_at = now()
         WHERE granter_user_id = $1::bigint AND profile_id = $2::uuid
           AND revoked_at IS NULL
           AND NOT (grantee_user_id = ANY($3::bigint[]))`,
        granterId,
        data.profileId,
        dedupedIds,
      );
    }
    for (const granteeId of dedupedIds) {
      await tx.$executeRawUnsafe(
        `INSERT INTO public.subscription_account_grants
           (id, granter_user_id, profile_id, engine, account_label, grantee_user_id, note, created_by, revoked_at, created_at, updated_at)
         VALUES ($1::uuid, $2::bigint, $3::uuid, $4, $5, $6::bigint, $7, $2::bigint, NULL, now(), now())
         ON CONFLICT (granter_user_id, profile_id, grantee_user_id)
         DO UPDATE SET engine = excluded.engine,
                       account_label = excluded.account_label,
                       note = excluded.note,
                       created_by = excluded.created_by,
                       revoked_at = NULL,
                       updated_at = now()`,
        randomUUID(),
        granterId,
        data.profileId,
        data.engine,
        data.accountLabel,
        granteeId,
        note,
      );
    }
    await audit(
      tx,
      ctx,
      "subscription_account_grant.save",
      "subscription_account_grants",
      data.profileId,
      undefined,
      {
        engine: data.engine,
        accountLabel: data.accountLabel,
        granteeCount: dedupedIds.length,
        granteeUserIds: dedupedIds,
      },
    );
  });
  return listSubscriptionAccountGrants(ctx, data.profileId);
}

/** 撤销单条订阅账号授权记录。 */
export async function revokeSubscriptionAccountGrant(
  ctx: Context,
  rawGrantId: string,
) {
  const granterId = assertSuperAdmin(ctx);
  const grantId = parse(uuidSchema, rawGrantId);
  const updated = await db.$transaction(async (tx) => {
    const row = await one(
      tx,
      `UPDATE public.subscription_account_grants
       SET revoked_at = now(), updated_at = now()
       WHERE id = $1::uuid AND granter_user_id = $2::bigint AND revoked_at IS NULL
       RETURNING id::text AS id, profile_id::text AS profile_id, grantee_user_id::text AS grantee_user_id`,
      grantId,
      granterId,
    );
    if (!row) return undefined;
    await audit(
      tx,
      ctx,
      "subscription_account_grant.revoke",
      "subscription_account_grants",
      grantId,
      undefined,
      {
        profileId: String(row.profile_id),
        granteeUserId: String(row.grantee_user_id),
      },
    );
    return row;
  });
  if (!updated) fail("NOT_FOUND", "授权记录不存在或已撤销", 404);
  return { revoked: true, id: grantId };
}

/** 超管在本机改名、退出或移除订阅账号时同步更新或清理对应授权记录。 */
export async function syncProfileSubscriptionGrants(
  ctx: Context,
  input: unknown,
) {
  const data = parse(profileSyncSchema, input);
  if (data.op === "rename") {
    return syncProfileGrantLabel(ctx, data.profileId, data.accountLabel);
  }
  return revokeProfileSubscriptionGrants(ctx, data.profileId);
}

/** 同步更新指定本机订阅账号的展示备注（仅对超管管理视图可见）。 */
export async function syncProfileGrantLabel(
  ctx: Context,
  profileId: string,
  accountLabel: string,
) {
  const granterId = assertSuperAdmin(ctx);
  const count = await db.$executeRawUnsafe(
    `UPDATE public.subscription_account_grants
     SET account_label = $3, updated_at = now()
     WHERE granter_user_id = $1::bigint AND profile_id = $2::uuid AND revoked_at IS NULL`,
    granterId,
    profileId,
    accountLabel,
  );
  return { updated: count };
}

/** 超管退出或移除本机订阅账号时撤销其全部活跃对外授权。 */
export async function revokeProfileSubscriptionGrants(
  ctx: Context,
  profileId: string,
) {
  const granterId = assertSuperAdmin(ctx);
  const count = await db.$transaction(async (tx) => {
    const affected = await tx.$executeRawUnsafe(
      `UPDATE public.subscription_account_grants
       SET revoked_at = now(), updated_at = now()
       WHERE granter_user_id = $1::bigint AND profile_id = $2::uuid AND revoked_at IS NULL`,
      granterId,
      profileId,
    );
    if (affected > 0) {
      await audit(
        tx,
        ctx,
        "subscription_account_grant.revoke_profile",
        "subscription_account_grants",
        profileId,
        undefined,
        { revokedCount: affected },
      );
    }
    return affected;
  });
  return { revoked: count };
}

/** 查找指定普通用户当前在线且可委派执行的超级管理员宿主与白名单 profile。 */
export async function findOnlineDelegatedRoutes(
  callerUserId: string,
): Promise<OnlineDelegatedRoute[]> {
  const normalized = normalizeAiUserId(callerUserId);
  if (!normalized) return [];
  let list: Row[] = [];
  try {
    list = await rows(
      db,
      `SELECT g.granter_user_id::text AS granter_user_id,
              g.profile_id::text AS profile_id,
              g.engine,
              i.capabilities
       FROM public.subscription_account_grants g
       JOIN public.subscription_inference i ON i.owner_id = g.granter_user_id
       WHERE g.grantee_user_id = $1::bigint
         AND g.revoked_at IS NULL
         AND i.online_until > now()
         AND i.agent_slots > 0
         AND (cardinality(i.ready_profiles) = 0 OR g.profile_id = ANY(i.ready_profiles))
       ORDER BY i.online_until DESC, g.updated_at DESC`,
      normalized,
    );
  } catch (error) {
    if (isMissingGrantSchemaError(error)) return [];
    throw error;
  }
  const byHost = new Map<
    string,
    {
      profiles: Set<string>;
      engines: Set<"codex" | "antigravity">;
      capabilities: DelegatedCapabilities;
    }
  >();
  for (const r of list) {
    const hostId = String(r.granter_user_id);
    const pid = String(r.profile_id);
    const caps = normalizeCapabilities(r.capabilities);
    let bucket = byHost.get(hostId);
    if (!bucket) {
      bucket = {
        profiles: new Set(),
        engines: new Set(),
        capabilities: {},
      };
      byHost.set(hostId, bucket);
    }
    bucket.profiles.add(pid);
    if (r.engine === "codex" || r.engine === "antigravity") {
      bucket.engines.add(r.engine);
    }
    if (caps.antigravityVision) bucket.capabilities.antigravityVision = true;
    if (caps.antigravitySearch) bucket.capabilities.antigravitySearch = true;
  }
  return [...byHost.entries()].map(([granterUserId, bucket]) => ({
    granterUserId,
    allowedProfiles: [...bucket.profiles],
    engines: [...bucket.engines],
    capabilities: bucket.capabilities,
  }));
}

/**
 * 读取指定用户作为被授权方的脱敏状态。
 * 严格隐私边界：绝不返回 granter_user_id、profile_id 或 account_label。
 */
export async function readUserDelegatedSubscriptionStatus(
  userId: string,
): Promise<DelegatedSubscriptionStatus> {
  const normalized = normalizeAiUserId(userId);
  if (!normalized) {
    return {
      grantedCount: 0,
      onlineCount: 0,
      online: false,
      engines: [],
      capabilities: {},
    };
  }
  let list: Row[] = [];
  try {
    list = await rows(
      db,
      `SELECT g.engine,
              (i.owner_id IS NOT NULL
                AND i.online_until > now()
                AND i.agent_slots > 0
                AND (cardinality(i.ready_profiles) = 0 OR g.profile_id = ANY(i.ready_profiles))
              ) AS is_online,
              i.capabilities
       FROM public.subscription_account_grants g
       LEFT JOIN public.subscription_inference i ON i.owner_id = g.granter_user_id
       WHERE g.grantee_user_id = $1::bigint
         AND g.revoked_at IS NULL`,
      normalized,
    );
  } catch (error) {
    if (isMissingGrantSchemaError(error)) {
      return {
        grantedCount: 0,
        onlineCount: 0,
        online: false,
        engines: [],
        capabilities: {},
      };
    }
    throw error;
  }
  const onlineEngines = new Set<"codex" | "antigravity">();
  const allEngines = new Set<"codex" | "antigravity">();
  const capabilities: DelegatedCapabilities = {};
  let onlineCount = 0;
  for (const r of list) {
    if (r.engine === "codex" || r.engine === "antigravity") {
      allEngines.add(r.engine);
    }
    if (r.is_online) {
      onlineCount += 1;
      if (r.engine === "codex" || r.engine === "antigravity") {
        onlineEngines.add(r.engine);
      }
      const caps = normalizeCapabilities(r.capabilities);
      if (caps.antigravityVision) capabilities.antigravityVision = true;
      if (caps.antigravitySearch) capabilities.antigravitySearch = true;
    }
  }
  return {
    grantedCount: list.length,
    onlineCount,
    online: onlineCount > 0,
    engines: normalizeEngineList(onlineCount > 0 ? onlineEngines : allEngines),
    capabilities,
  };
}
