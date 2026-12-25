import { describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";

const mockRows = vi.fn();
const mockOne = vi.fn();
const mockExecute = vi.fn();
const mockTransaction = vi.fn(async (fn: (tx: unknown) => Promise<unknown>) =>
  fn({
    $executeRawUnsafe: mockExecute,
  }),
);

vi.mock("../../packages/database/src/index.js", () => ({
  db: {
    $queryRawUnsafe: (...args: unknown[]) => mockRows(...args),
    $executeRawUnsafe: (...args: unknown[]) => mockExecute(...args),
    $transaction: (fn: (tx: unknown) => Promise<unknown>) => mockTransaction(fn),
  },
  rows: (...args: unknown[]) => mockRows(...args),
  one: (...args: unknown[]) => mockOne(...args),
}));

import {
  findOnlineDelegatedRoutes,
  isSuperAdminActor,
  listSubscriptionAccountGrants,
  listSubscriptionGrantCandidates,
  readUserDelegatedSubscriptionStatus,
  saveProfileSubscriptionGrants,
} from "../../apps/api/src/subscription-grants.js";
import type { Context } from "../../apps/api/src/core.js";

function makeCtx(id: string, roleCodes: string[]): Context {
  return {
    actor: {
      id,
      username: `user_${id}`,
      displayName: `User ${id}`,
      roleCodes,
      permissions: ["assistant.use"],
      csrfToken: "csrf",
      sessionId: "sess",
    },
    requestId: "req-1",
    ip: "127.0.0.1",
    userAgent: "vitest",
  } as unknown as Context;
}

describe("subscription-grants 超级管理员订阅授权", () => {
  it("严格拦截非超级管理员访问管理接口", async () => {
    const userCtx = makeCtx("2", ["ADMIN", "OPERATOR"]);
    expect(isSuperAdminActor(userCtx.actor)).toBe(false);
    await expect(listSubscriptionGrantCandidates(userCtx)).rejects.toMatchObject({
      status: 403,
    });
    await expect(listSubscriptionAccountGrants(userCtx)).rejects.toMatchObject({
      status: 403,
    });
    await expect(
      saveProfileSubscriptionGrants(userCtx, {
        profileId: randomUUID(),
        engine: "codex",
        accountLabel: "测试号",
        granteeUserIds: ["3"],
      }),
    ).rejects.toMatchObject({ status: 403 });
  });

  it("禁止超级管理员将本人账号授权给自己", async () => {
    const adminCtx = makeCtx("1", ["SUPER_ADMIN"]);
    expect(isSuperAdminActor(adminCtx.actor)).toBe(true);
    await expect(
      saveProfileSubscriptionGrants(adminCtx, {
        profileId: randomUUID(),
        engine: "antigravity",
        accountLabel: "主号",
        granteeUserIds: ["1"],
      }),
    ).rejects.toMatchObject({ status: 400 });
  });

  it("readUserDelegatedSubscriptionStatus 严格脱敏，不泄露超管 ID、profile_id 或账号备注", async () => {
    mockRows.mockResolvedValueOnce([
      {
        engine: "antigravity",
        is_online: true,
        capabilities: { antigravityVision: true, antigravitySearch: true },
        granter_user_id: "1",
        profile_id: "should-never-leak",
        account_label: "secret-label",
      },
      {
        engine: "codex",
        is_online: false,
        capabilities: {},
        granter_user_id: "1",
        profile_id: "should-never-leak-2",
        account_label: "secret-label-2",
      },
    ]);
    const status = await readUserDelegatedSubscriptionStatus("8");
    expect(status).toEqual({
      grantedCount: 2,
      onlineCount: 1,
      online: true,
      engines: ["antigravity"],
      capabilities: { antigravityVision: true, antigravitySearch: true },
    });
    const raw = JSON.stringify(status);
    expect(raw).not.toContain("should-never-leak");
    expect(raw).not.toContain("secret-label");
    expect(raw).not.toContain("granter");
    expect(raw).not.toContain("profile");
  });

  it("findOnlineDelegatedRoutes 按宿主分组聚合白名单 profile 与能力", async () => {
    const p1 = randomUUID();
    const p2 = randomUUID();
    mockRows.mockResolvedValueOnce([
      {
        granter_user_id: "1",
        profile_id: p1,
        engine: "codex",
        capabilities: {},
      },
      {
        granter_user_id: "1",
        profile_id: p2,
        engine: "antigravity",
        capabilities: { antigravityVision: true, antigravitySearch: true },
      },
    ]);
    const routes = await findOnlineDelegatedRoutes("8");
    expect(routes).toEqual([
      {
        granterUserId: "1",
        allowedProfiles: [p1, p2],
        engines: ["codex", "antigravity"],
        capabilities: { antigravityVision: true, antigravitySearch: true },
      },
    ]);
  });
});
