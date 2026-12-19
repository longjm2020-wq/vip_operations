import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { hash, type Context } from "../../apps/api/src/core.js";
import type { Row, Tx } from "../../packages/database/src/index.js";

const fixture = vi.hoisted(() => ({
  db: null as PGlite | null,
}));

vi.mock("../../packages/database/src/index.js", async (original) => {
  const real =
    await original<typeof import("../../packages/database/src/index.js")>();
  const wrap = (c: Pick<PGlite, "query">) => ({
    $queryRawUnsafe: async (sql: string, ...p: unknown[]) =>
      (await c.query(sql, p)).rows,
    $executeRawUnsafe: async (sql: string, ...p: unknown[]) =>
      sql.includes("pg_advisory_xact_lock")
        ? 0
        : (await c.query(sql, p)).affectedRows || 0,
  });
  return {
    ...real,
    db: {
      $queryRawUnsafe: async (sql: string, ...p: unknown[]) =>
        (await fixture.db!.query(sql, p)).rows,
      $executeRawUnsafe: async (sql: string, ...p: unknown[]) =>
        sql.includes("pg_advisory_xact_lock")
          ? 0
          : (await fixture.db!.query(sql, p)).affectedRows || 0,
      $transaction: (f: (tx: Tx) => Promise<unknown>) =>
        fixture.db!.transaction((tx) => f(wrap(tx) as unknown as Tx)),
    },
  };
});

vi.mock("../../apps/api/src/modules/auth/service.js", () => ({
  actorForSessionHash: async (h: string) => {
    if (h !== hash("owner-session")) throw Error("会话已失效");
    return ownerContext().actor;
  },
}));

vi.mock("../../apps/api/src/modules/analytics/secrets.js", () => ({
  encryptionReady: () => true,
  decryptSecret: () => "test-only",
}));

import {
  createDesktopPair,
  pairDesktop,
  partitionDesktopDeviceRows,
  revokeDesktop,
} from "../../apps/api/src/modules/workspace/desktop.js";

function ownerContext(): Context {
  return {
    requestId: randomUUID(),
    actor: {
      id: "1",
      username: "owner",
      displayName: "测试管理员",
      roleCodes: ["SUPER_ADMIN"],
      permissions: ["analytics.read", "analytics.manage"],
    },
  } as Context;
}

async function seedDevice(params: {
  id?: string;
  name: string;
  platform?: "windows" | "macos";
  purpose?: "personal" | "dedicated";
  assistantDefault?: boolean;
  authorizationId?: string | null;
  lastSeenOffsetSeconds?: number;
}) {
  const id = params.id ?? randomUUID();
  const offset = params.lastSeenOffsetSeconds ?? 3600;
  await fixture.db!.query(
    `INSERT INTO assistant_desktop_devices(
       id, user_id, session_hash, token_hash, name, platform, purpose,
       assistant_default, authorization_id, last_seen_at, expires_at
     ) VALUES (
       $1::uuid, 1, $2, $3, $4, $5, $6,
       $7, $8::uuid, now() - ($9::int * interval '1 second'), now() + interval '7 days'
     )`,
    [
      id,
      hash("owner-session"),
      hash(`token-${id}`),
      params.name,
      params.platform ?? "windows",
      params.purpose ?? "personal",
      params.assistantDefault ?? false,
      params.authorizationId ?? null,
      offset,
    ],
  );
  return id;
}

describe("桌面端设备上限与同名离线冗余回收", () => {
  beforeAll(async () => {
    fixture.db = new PGlite();
    await fixture.db.exec(`
      CREATE TABLE assistant_desktop_devices (
        id uuid PRIMARY KEY,
        user_id bigint NOT NULL,
        session_hash text NOT NULL,
        pair_hash text,
        pair_expires_at timestamptz,
        token_hash text,
        name text,
        platform text NOT NULL DEFAULT 'windows',
        purpose text NOT NULL DEFAULT 'personal',
        assistant_default boolean NOT NULL DEFAULT false,
        authorization_id uuid,
        last_seen_at timestamptz,
        expires_at timestamptz NOT NULL DEFAULT (now() + interval '30 days'),
        revoked_at timestamptz,
        created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE TABLE assistant_desktop_tasks (
        id uuid PRIMARY KEY,
        device_id uuid NOT NULL REFERENCES assistant_desktop_devices(id),
        user_id bigint NOT NULL,
        status text NOT NULL,
        stage text,
        pending jsonb,
        planning_id uuid,
        file_copy_phase text,
        updated_at timestamptz NOT NULL DEFAULT now()
      );
    `);
  });

  afterAll(async () => {
    await fixture.db?.close();
  });

  beforeEach(async () => {
    await fixture.db!.exec(
      "TRUNCATE assistant_desktop_tasks, assistant_desktop_devices;",
    );
  });

  it("partitionDesktopDeviceRows 正确折叠同名离线记录并识别冗余 ID", () => {
    const now = Date.now();
    const isOnline = (row: Row) =>
      !!row.last_seen_at &&
      now - new Date(String(row.last_seen_at)).getTime() < 20000;
    const rows: Row[] = [
      {
        id: "d-old",
        name: "WIN-20210729NJX",
        platform: "windows",
        purpose: "personal",
        assistant_default: false,
        last_seen_at: new Date(now - 600_000).toISOString(),
      },
      {
        id: "d-default",
        name: "win-20210729njx",
        platform: "windows",
        purpose: "personal",
        assistant_default: true,
        last_seen_at: new Date(now - 900_000).toISOString(),
      },
      {
        id: "d-online",
        name: "序缇运营部-小龙",
        platform: "windows",
        purpose: "personal",
        assistant_default: false,
        last_seen_at: new Date(now - 2_000).toISOString(),
      },
      {
        id: "d-stale-offline",
        name: "序缇运营部-小龙",
        platform: "windows",
        purpose: "personal",
        assistant_default: true,
        last_seen_at: new Date(now - 1_200_000).toISOString(),
      },
    ];

    const result = partitionDesktopDeviceRows(rows, isOnline);
    expect(result.visible.map((r) => r.id)).toEqual(["d-default", "d-online"]);
    expect(result.staleDuplicateIds.sort()).toEqual(["d-old", "d-stale-offline"]);
  });

  it("partitionDesktopDeviceRows 保留全部 5 台不同电脑且无冗余 ID", () => {
    const rows: Row[] = Array.from({ length: 5 }, (_, i) => ({
      id: `pc-${i + 1}`,
      name: `PC-${i + 1}`,
      platform: "windows",
      purpose: "personal",
      assistant_default: false,
      last_seen_at: new Date(Date.now() - 600_000).toISOString(),
    }));

    const result = partitionDesktopDeviceRows(rows, () => false);
    expect(result.visible).toHaveLength(5);
    expect(result.staleDuplicateIds).toEqual([]);
  });

  it("createDesktopPair 在 6 行仅含 3 台不同电脑时自动回收冗余并允许生成配对码", async () => {
    await seedDevice({ name: "WIN-20210729NJX", assistantDefault: true, lastSeenOffsetSeconds: 1800 });
    await seedDevice({ name: "WIN-20210729NJX", assistantDefault: false, lastSeenOffsetSeconds: 3600 });
    await seedDevice({ name: "WIN-20210729NJX", assistantDefault: false, lastSeenOffsetSeconds: 7200 });
    await seedDevice({ name: "AI子会话 · WIN-20210729NJX", lastSeenOffsetSeconds: 1800 });
    await seedDevice({ name: "AI子会话 · WIN-20210729NJX", lastSeenOffsetSeconds: 3600 });
    await seedDevice({ name: "序缇运营部-小龙", lastSeenOffsetSeconds: 1800 });

    const pair = await createDesktopPair(ownerContext(), "owner-session");
    expect(pair.code).toMatch(/^[a-f0-9]{32}$/);

    const activeRes = await fixture.db!.query<Row>(
      "SELECT name, assistant_default FROM assistant_desktop_devices WHERE revoked_at IS NULL AND token_hash IS NOT NULL",
    );
    expect(activeRes.rows).toHaveLength(3);
    expect(
      activeRes.rows.find((r) => r.name === "WIN-20210729NJX")?.assistant_default,
    ).toBe(true);
  });

  it("createDesktopPair 在真实存在 5 台不同电脑时仍拦截 DEVICE_LIMIT", async () => {
    for (let i = 1; i <= 5; i++) {
      await seedDevice({ name: `OFFICE-PC-${i}`, lastSeenOffsetSeconds: 600 });
    }
    await expect(
      createDesktopPair(ownerContext(), "owner-session"),
    ).rejects.toMatchObject({
      response: { error: { code: "DEVICE_LIMIT" } },
    });
  });

  it("pairDesktop 重配离线常用电脑时撤销旧记录并继承常用电脑与专用用途", async () => {
    const oldDefaultId = await seedDevice({
      name: "WIN-20210729NJX",
      purpose: "dedicated",
      assistantDefault: true,
      lastSeenOffsetSeconds: 3600,
    });
    const oldExtraId = await seedDevice({
      name: "WIN-20210729NJX",
      purpose: "personal",
      assistantDefault: false,
      lastSeenOffsetSeconds: 7200,
    });

    const pair = await createDesktopPair(ownerContext(), "owner-session");
    const paired = await pairDesktop({
      code: pair.code,
      name: "WIN-20210729NJX",
      platform: "windows",
    });

    const rowsRes = await fixture.db!.query<Row>(
      "SELECT id, revoked_at, purpose, assistant_default FROM assistant_desktop_devices ORDER BY created_at",
    );
    const old1 = rowsRes.rows.find((r) => r.id === oldDefaultId);
    const old2 = rowsRes.rows.find((r) => r.id === oldExtraId);
    const current = rowsRes.rows.find((r) => r.id === paired.deviceId);
    expect(old1?.revoked_at).not.toBeNull();
    expect(old2?.revoked_at).not.toBeNull();
    expect(current?.revoked_at).toBeNull();
    expect(current?.purpose).toBe("dedicated");
    expect(current?.assistant_default).toBe(true);
  });

  it("revokeDesktop 断开设备时连带撤销同名离线旧常用电脑记录", async () => {
    const keepTargetId = await seedDevice({
      name: "WIN-20210729NJX",
      assistantDefault: false,
      lastSeenOffsetSeconds: 100,
    });
    const oldDefaultId = await seedDevice({
      name: "WIN-20210729NJX",
      assistantDefault: true,
      lastSeenOffsetSeconds: 3600,
    });

    await revokeDesktop(ownerContext(), keepTargetId);

    const rowsRes = await fixture.db!.query<Row>(
      "SELECT id, revoked_at FROM assistant_desktop_devices",
    );
    expect(rowsRes.rows.find((r) => r.id === keepTargetId)?.revoked_at).not.toBeNull();
    expect(rowsRes.rows.find((r) => r.id === oldDefaultId)?.revoked_at).not.toBeNull();
  });
});
