import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";

const fixture = vi.hoisted(() => ({ database: null as PGlite | null }));

vi.mock("../../packages/database/src/index.js", async (original) => ({
  ...(await original<typeof import("../../packages/database/src/index.js")>()),
  db: {
    $queryRawUnsafe: async (sql: string, ...params: unknown[]) =>
      (await fixture.database!.query(sql, params)).rows,
    $executeRawUnsafe: async (sql: string, ...params: unknown[]) => {
      const result = await fixture.database!.query(sql, params);
      return result.affectedRows ?? 0;
    },
  },
}));

import { compassUpdateStatus } from "../../apps/api/src/modules/analytics/browser-update.js";
import { initialCompassUpdateProgress } from "../../packages/contracts/src/compass-update.js";

beforeAll(async () => {
  fixture.database = new PGlite();
  await fixture.database.exec(`
    CREATE TABLE compass_session (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      enabled BOOLEAN NOT NULL DEFAULT false,
      status TEXT NOT NULL DEFAULT 'DISCONNECTED',
      encrypted_state TEXT,
      state_version INTEGER NOT NULL DEFAULT 1,
      saved_at TIMESTAMPTZ,
      checked_at TIMESTAMPTZ,
      encryption_ready BOOLEAN NOT NULL DEFAULT false,
      worker_heartbeat_at TIMESTAMPTZ,
      updated_by BIGINT,
      note TEXT NOT NULL DEFAULT '',
      draft_encrypted_state TEXT,
      draft_actor_id BIGINT,
      draft_login_id UUID,
      draft_expires_at TIMESTAMPTZ
    );
    CREATE TABLE compass_logins (
      id UUID PRIMARY KEY,
      actor_id BIGINT NOT NULL,
      status TEXT NOT NULL,
      claim_token UUID,
      requested_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      expires_at TIMESTAMPTZ NOT NULL DEFAULT now() + interval '10 minutes',
      heartbeat_at TIMESTAMPTZ,
      completed_at TIMESTAMPTZ,
      frame_id UUID,
      frame_jpeg TEXT,
      note TEXT NOT NULL DEFAULT ''
    );
    CREATE TABLE compass_login_actions (
      id BIGSERIAL PRIMARY KEY,
      login_id UUID NOT NULL,
      payload JSONB NOT NULL,
      requested_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      completed_at TIMESTAMPTZ
    );
    CREATE TABLE compass_update_jobs (
      id BIGSERIAL PRIMARY KEY,
      requested_by BIGINT NOT NULL,
      target_start_date DATE NOT NULL,
      target_end_date DATE NOT NULL,
      trigger TEXT NOT NULL DEFAULT 'MANUAL',
      status TEXT NOT NULL DEFAULT 'QUEUED',
      claim_token UUID,
      requested_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      started_at TIMESTAMPTZ,
      heartbeat_at TIMESTAMPTZ,
      completed_at TIMESTAMPTZ,
      deadline_at TIMESTAMPTZ NOT NULL DEFAULT now() + interval '1 hour',
      completed_dimensions JSONB NOT NULL DEFAULT '[]',
      source_ids JSONB NOT NULL DEFAULT '{}',
      note TEXT NOT NULL DEFAULT '',
      progress JSONB NOT NULL DEFAULT '{}'
    );
  `);
});

beforeEach(async () => {
  await fixture.database!.exec(
    "TRUNCATE compass_session, compass_logins, compass_login_actions, compass_update_jobs",
  );
  await fixture.database!.exec(`
    INSERT INTO compass_session(id, enabled, status, encryption_ready, worker_heartbeat_at)
    VALUES (1, true, 'READY', true, now());
  `);
});

afterAll(async () => {
  await fixture.database?.close();
});

describe("罗盘更新状态按真实数值 id 排序回归验证", () => {
  it("当任务 id 从 9 增长到 10 以上时，compassUpdateStatus 仍返回最新任务而非按 id::text 字典序返回 id=9", async () => {
    const runningProgress = initialCompassUpdateProgress(["style"]);
    runningProgress.phase = "PROCESSING_REPORTS";
    runningProgress.activeDimension = "article";
    runningProgress.dimensions.article = {
      ...runningProgress.dimensions.article!,
      stage: "IMPORTING",
      parsedRows: 1200,
      totalRows: 1200,
      processedRows: 1000,
      batch: 1,
      totalBatches: 2,
      note: "货号已导入 1000 / 1200 行",
    };

    await fixture.database!.query(
      `INSERT INTO compass_update_jobs(
        id, requested_by, target_start_date, target_end_date, status,
        requested_at, started_at, heartbeat_at, completed_at, deadline_at,
        completed_dimensions, source_ids, note, progress
      ) VALUES
      (9, 1, '2026-10-29', '2026-11-27', 'COMPLETE',
       now() - interval '3 days', now() - interval '3 days', now() - interval '3 days', now() - interval '3 days', now() - interval '2 days',
       '["style","article","barcode"]'::jsonb, '{"style":"1","article":"2","barcode":"3"}'::jsonb, '历史完成任务', '{}'::jsonb),
      (10, 1, '2026-11-01', '2026-11-30', 'RUNNING',
       now() - interval '1 minute', now() - interval '50 seconds', now(), NULL, now() + interval '1 hour',
       '["style"]'::jsonb, '{"style":"11"}'::jsonb, '正在导入货号报表', $1::jsonb)`,
      [JSON.stringify(runningProgress)],
    );

    const view = await compassUpdateStatus();
    expect(view.job).not.toBeNull();
    expect(view.job?.id).toBe("10");
    expect(view.job?.status).toBe("RUNNING");
    expect(view.job?.progress?.activeDimension).toBe("article");
    expect(view.job?.progress?.dimensions.article?.processedRows).toBe(1000);
  });
});
