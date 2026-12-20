import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from "vitest";
import type { Context } from "../../apps/api/src/core.js";
import type { Tx } from "../../packages/database/src/index.js";

const state = vi.hoisted(() => ({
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
        (await state.db!.query(sql, p)).rows,
      $executeRawUnsafe: async (sql: string, ...p: unknown[]) =>
        sql.includes("pg_advisory_xact_lock")
          ? 0
          : (await state.db!.query(sql, p)).affectedRows || 0,
      $transaction: (fn: (tx: Tx) => Promise<unknown>) =>
        state.db!.transaction((tx) => fn(wrap(tx) as unknown as Tx)),
    },
  };
});

import {
  batchRequest,
  parseWorkCommand,
  watchComplete,
  workCommandKey,
  workCommands,
} from "../../packages/contracts/src/workspace-cli.js";
import {
  completeDesktopFolderPick,
  listLocalScriptJobs,
  queueLocalScriptJob,
  readLocalScriptJob,
  submitWorkspaceBatch,
  sweepStalledLocalScriptJobs,
} from "../../apps/api/src/modules/workspace/desktop-local-script.js";

const ctx = (
  id = "1",
  permissions = ["product.read", "product.update"],
): Context => ({
  actor: {
    id,
    username: "user-" + id,
    displayName: "测试用户",
    permissions,
    roleCodes: [],
  },
  requestId: randomUUID(),
});

async function seedDevice(
  deviceId: string,
  userId = "1",
  opts: {
    authorized?: boolean;
    lastSeenAgoSec?: number;
    pickRequestId?: string;
    pickStatus?: string;
    pickPath?: string;
    pickAgeMs?: number;
    localPythonWorker?: boolean;
  } = {},
) {
  const authorized = opts.authorized ?? true;
  const lastSeenAgoSec = opts.lastSeenAgoSec ?? 0;
  const localPythonWorker = opts.localPythonWorker ?? true;
  const pickState = opts.pickRequestId
    ? {
        requestId: opts.pickRequestId,
        status: opts.pickStatus ?? "DONE",
        path: opts.pickPath ?? "D:\\测试工作目录",
        error: "",
        requestedAt: new Date(
          Date.now() - (opts.pickAgeMs ?? 0) - 2000,
        ).toISOString(),
        updatedAt: new Date(Date.now() - (opts.pickAgeMs ?? 0)).toISOString(),
      }
    : {};

  await state.db!.query(
    `INSERT INTO public.assistant_desktop_devices(
       id, user_id, name, session_hash, platform, token_hash, last_seen_at, expires_at,
       authorization_id, local_python_worker, local_folder_picker, folder_pick_state
     ) VALUES (
       $1::uuid, $2::bigint, '测试电脑', 'sess-' || $1::text, 'windows', 'hash-' || $1::text,
       now() - ($3::int * interval '1 second'), now() + interval '30 days',
       $4::uuid, $5::boolean, true, $6::jsonb
     )`,
    [
      deviceId,
      userId,
      lastSeenAgoSec,
      authorized ? randomUUID() : null,
      localPythonWorker,
      JSON.stringify(pickState),
    ],
  );
}

describe("CLI 命令库契约与解析", () => {
  test("已登记 16 条命令、前缀解析与 workCommandKey", () => {
    const sampleId = randomUUID();
    expect(workCommands).toHaveLength(16);
    for (const [key, , kind, hint] of workCommands) {
      const cmd = parseWorkCommand("xuti " + key + (hint ? " " + sampleId : ""));
      expect(Boolean(cmd.path)).toBe(kind !== "本机" || Boolean(cmd.cloudDirect));
      expect(workCommandKey("xuti " + key + (hint ? " " + sampleId : ""))).toBe(
        key,
      );
      if (kind === "本机" && !cmd.cloudDirect) {
        const parsed = batchRequest.safeParse({
          command: key,
          deviceId: randomUUID(),
          requestId: sampleId,
          prefix: cmd.arg,
        });
        expect(parsed.success).toBe(true);
        if (parsed.success) expect(parsed.data.maxSummaryChars).toBe(2000);
      }
    }
    expect(workCommandKey("xuti files rename-copy 新品_")).toBe(
      "files rename-copy",
    );
    expect(workCommandKey("xuti files rename-copy 2027春装_")).toBe(
      "files rename-copy",
    );
    expect(workCommandKey("xuti shell run")).toBeNull();
    expect(parseWorkCommand('knowledge search "a b&c"').path).toBe(
      "knowledge?q=a%20b%26c",
    );
    for (const line of [
      "shell run",
      "task show ../x",
      "goal deliveries",
      "task list | more",
      "employee list\ntask list",
    ]) {
      expect(() => parseWorkCommand(line)).toThrow();
    }
    expect(watchComplete("RUNNING")).toBe(false);
    for (const status of ["NEEDS_USER", "FAILED", "DONE", "CANCELED"]) {
      expect(watchComplete(status)).toBe(true);
    }
  });

  test("拒绝原始路径、非法前缀与越界摘要长度", () => {
    const base = {
      command: "files inventory",
      deviceId: randomUUID(),
      requestId: randomUUID(),
    };
    for (const extra of [
      { inputDir: "D:\\输入" },
      { prefix: "../" },
      { command: "files rename-copy" },
      { command: "shell run" },
      { maxSummaryChars: 100 },
      { maxSummaryChars: 50000 },
    ]) {
      expect(batchRequest.safeParse({ ...base, ...extra }).success).toBe(false);
    }
  });
});

describe("CLI 本机任务原子核销、隔离查询与 Worker 回收（PGlite）", () => {
  beforeAll(async () => {
    state.db = new PGlite();
    await state.db.exec(`
      CREATE TABLE users(id bigint PRIMARY KEY, username text, display_name text, status text);
      INSERT INTO users VALUES (1, 'owner1', 'Owner 1', 'ACTIVE'), (2, 'owner2', 'Owner 2', 'ACTIVE');
    `);
    for (const m of [
      "083_assistant_agent.sql",
      "084_assistant_desktop.sql",
      "088_desktop_authorization.sql",
      "090_assistant_team.sql",
      "109_assistant_local_browser.sql",
      "114_desktop_execution_readiness.sql",
      "115_desktop_window_continuations.sql",
      "117_desktop_file_shortcuts.sql",
      "140_desktop_local_script_jobs.sql",
      "143_desktop_folder_picker.sql",
      "144_desktop_silent_data_scripts.sql",
    ]) {
      await state.db.exec(
        await readFile(`packages/database/migrations/${m}`, "utf8"),
      );
    }
  }, 30000);

  beforeEach(async () => {
    await state.db!.exec(
      "TRUNCATE assistant_desktop_script_jobs, personal_assistant_team_runs, assistant_desktop_devices CASCADE",
    );
  });

  afterAll(async () => {
    await state.db?.close();
  });

  test("权限校验、5分钟过期、设备授权与离线状态拦截", async () => {
    const deviceId = randomUUID();
    const requestId = randomUUID();
    await seedDevice(deviceId, "1", { pickRequestId: requestId, pickAgeMs: 0 });
    await expect(
      submitWorkspaceBatch(ctx("1", []), {
        command: "files inventory",
        deviceId,
        requestId,
      }),
    ).rejects.toMatchObject({ response: { error: { code: "FORBIDDEN" } } });

    const expiredDev = randomUUID();
    const expiredReq = randomUUID();
    await seedDevice(expiredDev, "1", {
      pickRequestId: expiredReq,
      pickAgeMs: 301_000,
    });
    await expect(
      submitWorkspaceBatch(ctx("1"), {
        command: "files inventory",
        deviceId: expiredDev,
        requestId: expiredReq,
      }),
    ).rejects.toMatchObject({ response: { error: { code: "PICK_REQUIRED" } } });

    const unauthDev = randomUUID();
    const unauthReq = randomUUID();
    await seedDevice(unauthDev, "1", {
      authorized: false,
      pickRequestId: unauthReq,
    });
    await expect(
      submitWorkspaceBatch(ctx("1"), {
        command: "files inventory",
        deviceId: unauthDev,
        requestId: unauthReq,
      }),
    ).rejects.toMatchObject({
      response: { error: { code: "LOCAL_PYTHON_DEVICE_UNAVAILABLE" } },
    });

    const offlineDev = randomUUID();
    const offlineReq = randomUUID();
    await seedDevice(offlineDev, "1", {
      lastSeenAgoSec: 40,
      pickRequestId: offlineReq,
    });
    await expect(
      submitWorkspaceBatch(ctx("1"), {
        command: "files inventory",
        deviceId: offlineDev,
        requestId: offlineReq,
      }),
    ).rejects.toMatchObject({
      response: { error: { code: "LOCAL_PYTHON_DEVICE_UNAVAILABLE" } },
    });
  });

  test("原子核销 folder_pick_state，删除任务后仍拒绝重放，并发双提交仅一次成功", async () => {
    const deviceId = randomUUID();
    const requestId = randomUUID();
    await seedDevice(deviceId, "1", { pickRequestId: requestId });

    const results = await Promise.allSettled([
      submitWorkspaceBatch(ctx("1"), {
        command: "docs extract",
        deviceId,
        requestId,
        maxSummaryChars: 4000,
      }),
      submitWorkspaceBatch(ctx("1"), {
        command: "docs extract",
        deviceId,
        requestId,
        maxSummaryChars: 4000,
      }),
    ]);

    const fulfilled = results.filter((r) => r.status === "fulfilled");
    const rejected = results.filter((r) => r.status === "rejected");
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(
      (rejected[0] as PromiseRejectedResult).reason,
    ).toMatchObject({ response: { error: { code: "DUPLICATE_JOB" } } });

    const devRow = (
      await state.db!.query(
        "SELECT folder_pick_state FROM public.assistant_desktop_devices WHERE id = $1::uuid",
        [deviceId],
      )
    ).rows[0] as { folder_pick_state: { status: string; consumedJobId: string } };
    expect(devRow.folder_pick_state.status).toBe("CONSUMED");
    expect(devRow.folder_pick_state.consumedJobId).toBe(requestId);

    // 桌面端不得覆盖已核销记录
    const reportRes = await completeDesktopFolderPick(ctx("1"), deviceId, {
      requestId,
      path: "D:\\另一目录",
    });
    expect(reportRes.ok).toBe(false);

    // 即使删除了任务行，仍因 CONSUMED 状态拒绝 5 分钟内重放
    await state.db!.query(
      "DELETE FROM public.assistant_desktop_script_jobs WHERE id = $1::uuid",
      [requestId],
    );
    await expect(
      submitWorkspaceBatch(ctx("1"), {
        command: "docs extract",
        deviceId,
        requestId,
      }),
    ).rejects.toMatchObject({ response: { error: { code: "DUPLICATE_JOB" } } });
  });

  test("按 scriptKind 独立查询 CLI 任务，不被 12 条修图任务挤出", async () => {
    const deviceId = randomUUID();
    await seedDevice(deviceId, "1");
    const cliJob = await queueLocalScriptJob(ctx("1"), {
      deviceId,
      employeeKind: "custom",
      scriptKind: "silent_data_batch",
      params: {
        title: "CLI · 目录盘点",
        inputDir: "D:\\工作目录",
        operation: "folder_inventory",
      },
    });
    for (let i = 0; i < 12; i++) {
      await queueLocalScriptJob(ctx("1"), {
        deviceId,
        employeeKind: "image",
        scriptKind: "retouch_batch",
        params: {
          title: `修图 ${i + 1}`,
          inputDir: "D:\\修图目录",
          outputs: ["original"],
        },
      });
    }
    const defaultTop10 = await listLocalScriptJobs("1", 10);
    expect(defaultTop10.some((j) => j.id === cliJob.id)).toBe(false);
    const cliOnly = await listLocalScriptJobs("1", 20, "silent_data_batch");
    expect(cliOnly).toHaveLength(1);
    expect(cliOnly[0].id).toBe(cliJob.id);
  });

  test("readLocalScriptJob({ reconcileStalled: false }) 纯只读，Worker sweep 负责级联取消与离线收敛", async () => {
    const deviceId = randomUUID();
    await seedDevice(deviceId, "1", { lastSeenAgoSec: 120 });

    const orphanedId = randomUUID();
    await state.db!.query(
      `INSERT INTO public.assistant_desktop_script_jobs(
         id, user_id, device_id, employee_kind, script_kind, title, params, status, created_at, updated_at
       ) VALUES (
         $1::uuid, 1, $2::uuid, 'custom', 'silent_data_batch', '离线排队任务', '{}'::jsonb, 'QUEUED',
         now() - interval '2 minutes', now() - interval '2 minutes'
       )`,
      [orphanedId, deviceId],
    );

    const runId = randomUUID();
    await state.db!.query(
      `INSERT INTO public.personal_assistant_team_runs(
         id, user_id, request_hash, input, state, status, stage
       ) VALUES (
         $1::uuid, 1, 'hash-run', '{}'::jsonb, '{}'::jsonb, 'CANCELED', '已取消'
       )`,
      [runId],
    );
    const childId = randomUUID();
    await state.db!.query(
      `INSERT INTO public.assistant_desktop_script_jobs(
         id, user_id, device_id, team_run_id, employee_kind, script_kind, title, params, status, created_at, updated_at
       ) VALUES (
         $1::uuid, 1, $2::uuid, $3::uuid, 'custom', 'silent_data_batch', '子脚本任务', '{}'::jsonb, 'RUNNING',
         now(), now()
       )`,
      [childId, deviceId, runId],
    );

    // 纯只读检查：不得触发 UPDATE
    const readonlyView = await readLocalScriptJob("1", orphanedId, {
      reconcileStalled: false,
    });
    expect(readonlyView?.status).toBe("QUEUED");

    // 执行 Worker 巡检
    await sweepStalledLocalScriptJobs();

    const afterOrphan = await readLocalScriptJob("1", orphanedId, {
      reconcileStalled: false,
    });
    expect(afterOrphan?.status).toBe("FAILED");
    const afterChild = await readLocalScriptJob("1", childId, {
      reconcileStalled: false,
    });
    expect(afterChild?.status).toBe("CANCELED");
  });
});
