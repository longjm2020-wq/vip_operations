import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { PGlite } from "@electric-sql/pglite";
import type { Row, Tx } from "../../packages/database/src/index.js";
import { installAiManagementSchema } from "../fixtures/ai-management-schema.js";
import type { Context } from "../../apps/api/src/core.js";

const fixture = vi.hoisted(() => ({
  db: null as PGlite | null,
}));

vi.mock("../../packages/database/src/index.js", async (original) => {
  const real =
    await original<typeof import("../../packages/database/src/index.js")>();
  const wrap = (database: Pick<PGlite, "query">) => ({
    $queryRawUnsafe: async (sql: string, ...args: unknown[]) =>
      (await database.query<Row>(sql, args)).rows,
    $executeRawUnsafe: async (sql: string, ...args: unknown[]) =>
      (await database.query(sql, args)).affectedRows || 0,
  });
  return {
    ...real,
    db: {
      $queryRawUnsafe: (sql: string, ...args: unknown[]) =>
        wrap(fixture.db!).$queryRawUnsafe(sql, ...args),
      $executeRawUnsafe: (sql: string, ...args: unknown[]) =>
        wrap(fixture.db!).$executeRawUnsafe(sql, ...args),
      $transaction: (fn: (tx: Tx) => Promise<unknown>) =>
        fixture.db!.transaction((tx) => fn(wrap(tx) as unknown as Tx)),
    },
  };
});

import { aiFetch } from "../../apps/api/src/ai-metering.js";
import { runWithAiUser } from "../../apps/api/src/ai-user-context.js";
import {
  assertUserAiQuota,
  readUserAiUsageDetail,
  readUserAiUsageOverview,
  saveUserAiQuota,
} from "../../apps/api/src/ai-user-quota.js";

function actorContext(id: string, roleCodes: string[], key: string): Context {
  return {
    actor: {
      id,
      username: id === "1" ? "admin" : `user${id}`,
      displayName: id === "1" ? "超级管理员" : `员工${id}`,
      permissions: ["user.read", "user.manage"],
      roleCodes,
    },
    requestId: `req-${key}`,
    key,
  };
}

describe("用户账号 AI 算力监控汇总与使用上限 (user-ai-quota)", () => {
  beforeAll(async () => {
    fixture.db = new PGlite();
    await fixture.db.exec(`
      CREATE TABLE users (
        id bigint PRIMARY KEY,
        username text NOT NULL,
        display_name text NOT NULL,
        status text NOT NULL DEFAULT 'ACTIVE'
      );
      CREATE TABLE roles (
        id bigint PRIMARY KEY,
        code text NOT NULL,
        name text NOT NULL
      );
      CREATE TABLE user_roles (
        user_id bigint NOT NULL,
        role_id bigint NOT NULL
      );
      CREATE TABLE idempotency_records (
        actor_id bigint NOT NULL,
        operation text NOT NULL,
        idempotency_key text NOT NULL,
        request_hash text NOT NULL,
        response_status int NOT NULL,
        response_body jsonb NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE TABLE audit_logs (
        id bigserial PRIMARY KEY,
        actor_id bigint,
        actor_label text,
        action text,
        entity_type text,
        entity_id bigint,
        request_id text,
        before_data jsonb,
        after_data jsonb,
        reason text,
        occurred_at timestamptz NOT NULL DEFAULT now()
      );
      INSERT INTO users VALUES
        (1, 'admin', 'Loong龙', 'ACTIVE'),
        (2, 'ops_a', '商品运营A', 'ACTIVE'),
        (3, 'ops_b', '视觉设计B', 'ACTIVE');
      INSERT INTO roles VALUES
        (1, 'SUPER_ADMIN', '超级管理员'),
        (2, 'ADMIN', '管理员'),
        (3, 'OPERATOR', '商品运营');
      INSERT INTO user_roles VALUES (1, 1), (2, 2), (3, 3);
    `);
    await installAiManagementSchema(fixture.db);
  }, 30000);

  beforeEach(async () => {
    await fixture.db!.exec(`
      TRUNCATE ai_model_usage, user_ai_quotas, idempotency_records, audit_logs RESTART IDENTITY
    `);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  afterAll(async () => {
    await fixture.db?.close();
  });

  it("attributes aiFetch calls to current user via AsyncLocalStorage and aggregates overview/detail", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json(
          {
            id: `chatcmpl-${Math.random().toString(36).slice(2)}`,
            model: "gpt-6.2-sol",
            usage: {
              prompt_tokens: 1200,
              completion_tokens: 300,
              total_tokens: 1500,
              cost: 0.25,
              currency: "CNY",
            },
            choices: [{ finish_reason: "stop", message: { content: "ok" } }],
          },
          { status: 200 },
        ),
      ),
    );

    const res = await runWithAiUser({ userId: "2", username: "ops_a" }, () =>
      aiFetch("assistant_chat", "https://aihubmix.com/v1/chat/completions", {
        method: "POST",
        body: JSON.stringify({ model: "gpt-6.2-sol", messages: [] }),
      }),
    );
    await res.text(); // 触发 TransformStream flush 写入计量回执

    // 再写入一条未归属历史记录，验证未归属统计与用户统计清晰分离
    await fixture.db!.query(
      `INSERT INTO public.ai_model_usage (id, feature_id, source, model, status, total_tokens)
       VALUES ('00000000-0000-4000-8000-000000000001', 'assistant_employee', 'aihubmix.com', 'gpt-6.2-astra', 'success', 5000)`,
    );

    const overview = await readUserAiUsageOverview(30);
    expect(overview.summary.totalUsers).toBe(3);
    expect(overview.summary.activeAiUsers).toBe(1);
    expect(overview.summary.requests).toBe(1);
    expect(overview.summary.totalTokens).toBe(1500);
    expect(overview.summary.costCny).toBeCloseTo(0.25, 4);
    expect(overview.summary.unattributed.requests).toBe(1);
    expect(overview.summary.unattributed.totalTokens).toBe(5000);

    const opsA = overview.users.find((u) => u.userId === "2")!;
    expect(opsA.today.requests).toBe(1);
    expect(opsA.today.tokens).toBe(1500);
    expect(opsA.today.costCny).toBeCloseTo(0.25, 4);
    expect(opsA.window.lastModel).toBe("gpt-6.2-sol");

    const detail = await readUserAiUsageDetail("2", 30);
    expect(detail.byFeature).toHaveLength(1);
    expect(detail.byFeature[0].featureId).toBe("assistant_chat");
    expect(detail.byModel).toHaveLength(1);
    expect(detail.byModel[0].model).toBe("gpt-6.2-sol");
    expect(detail.recentCalls).toHaveLength(1);
  });

  it("blocks upstream model calls with HTTP 429 before fetch when daily request/token/cost quota is reached", async () => {
    const adminCtx = actorContext("1", ["SUPER_ADMIN"], "quota-key-1");
    await saveUserAiQuota(adminCtx, "3", {
      enabled: true,
      dailyRequestLimit: 1,
      monthlyRequestLimit: 10,
      dailyTokenLimit: 10000,
      monthlyTokenLimit: null,
      dailyCostCnyLimit: 5,
      monthlyCostCnyLimit: null,
      note: "测试日调用上限",
    });

    const fetchMock = vi.fn(async () =>
      Response.json(
        {
          id: "chatcmpl-quota-1",
          model: "gemini-4-argon",
          usage: {
            prompt_tokens: 400,
            completion_tokens: 100,
            total_tokens: 500,
          },
          choices: [{ finish_reason: "stop", message: { content: "ok" } }],
        },
        { status: 200 },
      ),
    );
    vi.stubGlobal("fetch", fetchMock);

    // 第 1 次调用放行
    const first = await runWithAiUser({ userId: "3" }, () =>
      aiFetch("assistant_chat", "https://aihubmix.com/v1/chat/completions", {
        method: "POST",
        body: JSON.stringify({ model: "gemini-4-argon", messages: [] }),
      }),
    );
    await first.text();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // 第 2 次调用在发起上游 fetch 之前被硬拦截（HTTP 429）
    await expect(
      runWithAiUser({ userId: "3" }, () =>
        aiFetch("assistant_chat", "https://aihubmix.com/v1/chat/completions", {
          method: "POST",
          body: JSON.stringify({ model: "gemini-4-argon", messages: [] }),
        }),
      ),
    ).rejects.toMatchObject({
      status: 429,
      response: {
        error: {
          code: "USER_AI_QUOTA_EXCEEDED",
          message: expect.stringContaining("今日调用次数已达上限"),
        },
      },
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const overview = await readUserAiUsageOverview(1);
    const opsB = overview.users.find((u) => u.userId === "3")!;
    expect(opsB.quotaStatus).toBe("exceeded");
    expect(overview.summary.exceededUsers).toBe(1);

    // 关闭拦截开关后重新放行
    await saveUserAiQuota(
      actorContext("1", ["SUPER_ADMIN"], "quota-key-2"),
      "3",
      {
        enabled: false,
        dailyRequestLimit: 1,
        monthlyRequestLimit: 10,
        dailyTokenLimit: 10000,
        monthlyTokenLimit: null,
        dailyCostCnyLimit: 5,
        monthlyCostCnyLimit: null,
        note: "临时关闭拦截",
      },
    );
    await expect(assertUserAiQuota("3")).resolves.toBeUndefined();
  });

  it("enforces token and cost limits and protects super admin quota from non-super admins", async () => {
    // 非超级管理员尝试修改超级管理员配额应被 403 拒绝
    await expect(
      saveUserAiQuota(actorContext("2", ["ADMIN"], "quota-forbid-1"), "1", {
        enabled: true,
        dailyRequestLimit: 0,
        monthlyRequestLimit: null,
        dailyTokenLimit: null,
        monthlyTokenLimit: null,
        dailyCostCnyLimit: null,
        monthlyCostCnyLimit: null,
        note: "越权修改",
      }),
    ).rejects.toMatchObject({ status: 403 });

    // 给用户 2 设 1 元日费用上限并记录一条 0.2 USD（折算 1.45 元 > 1 元）的使用记录
    await saveUserAiQuota(
      actorContext("1", ["SUPER_ADMIN"], "quota-cost-1"),
      "2",
      {
        enabled: true,
        dailyRequestLimit: null,
        monthlyRequestLimit: null,
        dailyTokenLimit: null,
        monthlyTokenLimit: null,
        dailyCostCnyLimit: 1,
        monthlyCostCnyLimit: null,
        note: "费用护栏测试",
      },
    );
    await fixture.db!.query(
      `INSERT INTO public.ai_model_usage (id, feature_id, source, model, status, total_tokens, amount, amount_unit, user_id)
       VALUES ('00000000-0000-4000-8000-000000000002', 'assistant_employee', 'aihubmix.com', 'gpt-6.2-sol', 'success', 2000, 0.2, 'USD', 2)`,
    );

    await expect(assertUserAiQuota("2")).rejects.toMatchObject({
      status: 429,
      response: {
        error: {
          code: "USER_AI_QUOTA_EXCEEDED",
          message: expect.stringContaining("今日费用已达上限"),
        },
      },
    });

    // 验证操作日志留痕
    const logs = await fixture.db!.query(
      "SELECT action, entity_type, entity_id FROM audit_logs WHERE action='USER_AI_QUOTA_WRITE'",
    );
    expect(logs.rows.length).toBeGreaterThanOrEqual(1);
  });

  it("estimates CNY cost from token usage for providers without billing receipts (e.g. AiHubMix VertexAI) and enforces cost quota", async () => {
    // 模拟 AiHubMix 返回 gemini-4-neon Token 但不回传 amount/cost（10,268 in / 1,480 out ≈ $0.0583 ≈ ¥0.4227）
    await fixture.db!.query(
      `INSERT INTO public.ai_model_usage (
         id, feature_id, source, model, response_model, status,
         input_tokens, output_tokens, total_tokens, amount, amount_unit, user_id
       ) VALUES
       ('00000000-0000-4000-8000-000000000011', 'assistant_employee', 'aihubmix.com', 'gemini-4-neon', 'gemini-4-neon', 'success', 10268, 1480, 11748, NULL, NULL, 2),
       ('00000000-0000-4000-8000-000000000012', 'assistant_employee', 'aihubmix.com', 'gemini-4-argon', 'gemini-4-argon', 'success', 2360, 1232, 3592, NULL, NULL, 2)`,
    );

    const overview = await readUserAiUsageOverview(1);
    const opsA = overview.users.find((u) => u.userId === "2")!;
    // gemini-4-neon: $0.058304 * 7.25 = ¥0.4227; gemini-4-argon: $0.037488 * 7.25 = ¥0.2718 -> 合计约 ¥0.6945
    expect(opsA.today.costCny).toBeGreaterThan(0.65);
    expect(opsA.today.costCny).toBeLessThan(0.75);
    expect(opsA.window.costCny).toBeCloseTo(opsA.today.costCny, 3);
    expect(overview.summary.estimatedCostCny).toBeCloseTo(opsA.today.costCny, 3);
    // 原始实付 amounts 仍保持空数组，不把估算冒充供应商实付回执
    expect(opsA.window.amounts).toEqual([]);

    const detail = await readUserAiUsageDetail("2", 1);
    expect(detail.recentCalls[0].amount).toBeNull();
    expect(detail.recentCalls[0].estimatedCostCny).toBeGreaterThan(0.2);

    // 设置 0.5 元日费用上限，未回传实付金额但估算已达 ~0.69 元，应被费用护栏拦截
    await saveUserAiQuota(
      actorContext("1", ["SUPER_ADMIN"], "quota-est-cost-1"),
      "2",
      {
        enabled: true,
        dailyRequestLimit: null,
        monthlyRequestLimit: null,
        dailyTokenLimit: null,
        monthlyTokenLimit: null,
        dailyCostCnyLimit: 0.5,
        monthlyCostCnyLimit: null,
        note: "AiHubMix 估算费用护栏",
      },
    );
    await expect(assertUserAiQuota("2")).rejects.toMatchObject({
      status: 429,
      response: {
        error: {
          code: "USER_AI_QUOTA_EXCEEDED",
          message: expect.stringContaining("今日费用已达上限"),
        },
      },
    });
  });
});
