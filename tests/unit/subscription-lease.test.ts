import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  executeRawUnsafe: vi.fn(async (..._args: unknown[]) => 1),
  one: vi.fn(async (_tx: unknown, _sql: string, ..._params: unknown[]) => undefined as Record<string, unknown> | undefined),
  encryptionReady: vi.fn(() => true),
}));

vi.mock("../../packages/database/src/index.js", () => ({
  db: {
    $executeRawUnsafe: mocks.executeRawUnsafe,
    $transaction: async <T>(fn: (tx: unknown) => Promise<T>) => fn({}),
  },
  one: mocks.one,
}));

vi.mock("../../apps/api/src/modules/analytics/secrets.js", () => ({
  encryptSecret: (v: string) => v,
  decryptSecret: (v: string) => v,
  encryptionReady: mocks.encryptionReady,
}));

import {
  SUBSCRIPTION_LEASE_SECONDS,
  exchange,
} from "../../apps/api/src/subscription-inference.js";

describe("订阅在线租约 TTL 与过期/接管判定", () => {
  beforeEach(() => {
    mocks.executeRawUnsafe.mockClear();
    mocks.one.mockReset();
    mocks.encryptionReady.mockReturnValue(true);
  });

  it("start 与 poll 使用 75 秒租约 SQL", async () => {
    const client = randomUUID();
    expect(SUBSCRIPTION_LEASE_SECONDS).toBe(75);

    const startRes = await exchange("10", {
      op: "start",
      owner: "10",
      client,
      engine: "codex",
    });
    expect(startRes).toEqual({ active: true });
    const startSql = String(mocks.executeRawUnsafe.mock.calls[1]?.[0] || "");
    expect(startSql).toContain("interval '75 seconds'");

    mocks.one.mockResolvedValueOnce({
      job_id: null,
      request_cipher: null,
      valid: false,
      agent_slots: 0,
    });
    const pollRes = await exchange("10", {
      op: "poll",
      owner: "10",
      client,
    });
    expect(pollRes.active).toBe(true);
    const pollSql = String(mocks.one.mock.calls[0]?.[1] || "");
    expect(pollSql).toContain("interval '75 seconds'");
  });

  it("poll 未命中且无其他在线窗口时返回 reason=expired", async () => {
    mocks.one
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce(undefined);
    const res = await exchange("10", {
      op: "poll",
      owner: "10",
      client: randomUUID(),
    });
    expect(res).toEqual({ active: false, reason: "expired" });
  });

  it("poll 未命中但存在其他在线窗口时返回 reason=replaced", async () => {
    mocks.one
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce({ "?column?": 1 });
    const res = await exchange("10", {
      op: "poll",
      owner: "10",
      client: randomUUID(),
    });
    expect(res).toEqual({ active: false, reason: "replaced" });
  });
});
