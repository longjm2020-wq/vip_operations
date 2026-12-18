import { db, one } from "../../../../../packages/database/src/index.js";
import { appearanceSchema } from "../../../../../packages/contracts/src/appearance.js";
import { command, fail, parse, type Context } from "../../core.js";

/** 全站仅保留暗色主题：读取接口始终返回 dark，避免历史亮色偏好残留。 */
export async function readAppearance(ctx: Context) {
  const saved = await one(
    db,
    "SELECT mode,version FROM user_appearance_settings WHERE user_id=$1::bigint",
    ctx.actor.id,
  );
  return { mode: "dark" as const, version: saved?.version || 0 };
}

/** 兼容旧客户端主题保存请求：保留版本校验与幂等性，并统一归一化为暗色主题。 */
export function saveAppearance(ctx: Context, input: unknown) {
  const body = parse(appearanceSchema, input);
  return command(ctx, "workspace.appearance", body, async (tx) => {
    await tx.$executeRawUnsafe(
      "SELECT pg_advisory_xact_lock(hashtextextended($1,0))",
      "appearance:" + ctx.actor.id,
    );
    const old = await one(
      tx,
      "SELECT version FROM user_appearance_settings WHERE user_id=$1::bigint",
      ctx.actor.id,
    );
    if ((old?.version || 0) !== body.version)
      fail(
        "VERSION_CONFLICT",
        "主题已在其他设备更新，已重新读取，请再次选择",
        409,
      );
    return one(
      tx,
      "INSERT INTO user_appearance_settings(user_id,mode) VALUES($1::bigint,'dark') ON CONFLICT(user_id) DO UPDATE SET mode='dark',version=user_appearance_settings.version+1,updated_at=now() RETURNING mode,version",
      ctx.actor.id,
    );
  });
}
