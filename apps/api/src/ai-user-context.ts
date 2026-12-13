import { AsyncLocalStorage } from "node:async_hooks";

export interface AiUserContext {
  userId?: string;
  username?: string;
  roleCodes?: string[];
}

const storage = new AsyncLocalStorage<AiUserContext>();

/** 校验可安全写入 bigint 列的合法用户 ID */
export function normalizeAiUserId(value: unknown): string | undefined {
  if (value === null || value === undefined) return undefined;
  const text = String(value).trim();
  return /^[1-9]\d{0,18}$/.test(text) ? text : undefined;
}

/** 在异步作用域内绑定当前触发 AI 模型调用的用户身份 */
export function runWithAiUser<T>(ctx: AiUserContext, fn: () => T): T {
  const userId = normalizeAiUserId(ctx.userId);
  return storage.run(
    {
      ...(userId ? { userId } : {}),
      ...(ctx.username ? { username: ctx.username } : {}),
      ...(ctx.roleCodes ? { roleCodes: ctx.roleCodes } : {}),
    },
    fn,
  );
}

/** 更新当前异步上下文中的用户身份（用于 Express 请求中鉴权守卫补充 actor） */
export function setCurrentAiUser(ctx: AiUserContext) {
  const store = storage.getStore();
  if (!store) return;
  const userId = normalizeAiUserId(ctx.userId);
  store.userId = userId;
  store.username = ctx.username;
  store.roleCodes = ctx.roleCodes;
}

/** 读取当前异步调用链路绑定的用户身份 */
export function getCurrentAiUser(): AiUserContext | undefined {
  return storage.getStore();
}
