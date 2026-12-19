import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import type { Context } from "../../apps/api/src/core.js";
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
      (await c.query(sql, p)).affectedRows || 0,
  });
  return {
    ...real,
    db: {
      $queryRawUnsafe: async (sql: string, ...p: unknown[]) =>
        (await fixture.db!.query(sql, p)).rows,
      $executeRawUnsafe: async (sql: string, ...p: unknown[]) =>
        (await fixture.db!.query(sql, p)).affectedRows || 0,
      $transaction: (f: (tx: Tx) => Promise<unknown>) =>
        fixture.db!.transaction((tx) => f(wrap(tx) as unknown as Tx)),
    },
  };
});

import { deleteEmployeeTask } from "../../apps/api/src/modules/workspace/assistant-employees.js";

const actor = (id = "1"): Context => ({
  requestId: randomUUID(),
  actor: {
    id,
    username: `user-${id}`,
    displayName: `用户 ${id}`,
    roleCodes: ["SUPER_ADMIN"],
    permissions: ["analytics.read", "analytics.manage"],
  },
}) as Context;

describe("deleteEmployeeTask 持久化删除执行群", () => {
  beforeAll(async () => {
    fixture.db = new PGlite();
    await fixture.db.exec(`
      CREATE TABLE public.personal_assistant_team_runs (
        id uuid PRIMARY KEY,
        user_id bigint NOT NULL,
        status text NOT NULL DEFAULT 'DONE',
        stage text NOT NULL DEFAULT '',
        lease_id uuid,
        heartbeat_at timestamptz,
        updated_at timestamptz NOT NULL DEFAULT now(),
        UNIQUE (id, user_id)
      );
      CREATE TABLE public.personal_assistant_employee_tasks (
        run_id uuid NOT NULL,
        user_id bigint NOT NULL,
        PRIMARY KEY (run_id, user_id),
        FOREIGN KEY (run_id, user_id)
          REFERENCES public.personal_assistant_team_runs(id, user_id) ON DELETE CASCADE
      );
      CREATE TABLE public.personal_assistant_team_artifacts (
        id uuid PRIMARY KEY,
        run_id uuid NOT NULL,
        user_id bigint NOT NULL,
        FOREIGN KEY (run_id, user_id)
          REFERENCES public.personal_assistant_team_runs(id, user_id) ON DELETE CASCADE
      );
      CREATE TABLE public.personal_assistant_goals (
        id uuid PRIMARY KEY,
        user_id bigint NOT NULL,
        active_run_id uuid,
        FOREIGN KEY (active_run_id, user_id)
          REFERENCES public.personal_assistant_team_runs(id, user_id) ON DELETE CASCADE
      );
      CREATE TABLE public.personal_assistant_goal_rounds (
        id uuid PRIMARY KEY,
        user_id bigint NOT NULL,
        run_id uuid NOT NULL,
        FOREIGN KEY (run_id, user_id)
          REFERENCES public.personal_assistant_team_runs(id, user_id) ON DELETE CASCADE
      );
    `);
  });

  afterAll(async () => {
    await fixture.db?.close();
  });

  beforeEach(async () => {
    await fixture.db!.exec(`
      TRUNCATE public.personal_assistant_goal_rounds,
               public.personal_assistant_goals,
               public.personal_assistant_team_artifacts,
               public.personal_assistant_employee_tasks,
               public.personal_assistant_team_runs;
    `);
  });

  it("普通执行群真删除并级联清理 employee_tasks 与 team_artifacts", async () => {
    const runId = randomUUID();
    await fixture.db!.query(
      "INSERT INTO public.personal_assistant_team_runs(id, user_id, status) VALUES ($1::uuid, 1, 'DONE')",
      [runId],
    );
    await fixture.db!.query(
      "INSERT INTO public.personal_assistant_employee_tasks(run_id, user_id) VALUES ($1::uuid, 1)",
      [runId],
    );
    await fixture.db!.query(
      "INSERT INTO public.personal_assistant_team_artifacts(id, run_id, user_id) VALUES ($1::uuid, $2::uuid, 1)",
      [randomUUID(), runId],
    );

    const res = await deleteEmployeeTask(actor("1"), runId);
    expect(res).toEqual({ deleted: true, id: runId });

    const runs = await fixture.db!.query<Row>(
      "SELECT id FROM public.personal_assistant_team_runs WHERE id=$1::uuid",
      [runId],
    );
    const tasks = await fixture.db!.query<Row>(
      "SELECT run_id FROM public.personal_assistant_employee_tasks WHERE run_id=$1::uuid",
      [runId],
    );
    const artifacts = await fixture.db!.query<Row>(
      "SELECT id FROM public.personal_assistant_team_artifacts WHERE run_id=$1::uuid",
      [runId],
    );
    expect(runs.rows).toHaveLength(0);
    expect(tasks.rows).toHaveLength(0);
    expect(artifacts.rows).toHaveLength(0);
  });

  it("被目标引用的执行群仅删除执行群记录并取消运行，保留目标不级联误删", async () => {
    const runId = randomUUID();
    const goalId = randomUUID();
    await fixture.db!.query(
      "INSERT INTO public.personal_assistant_team_runs(id, user_id, status, stage) VALUES ($1::uuid, 1, 'RUNNING', '执行中')",
      [runId],
    );
    await fixture.db!.query(
      "INSERT INTO public.personal_assistant_employee_tasks(run_id, user_id) VALUES ($1::uuid, 1)",
      [runId],
    );
    await fixture.db!.query(
      "INSERT INTO public.personal_assistant_goals(id, user_id, active_run_id) VALUES ($1::uuid, 1, $2::uuid)",
      [goalId, runId],
    );

    const res = await deleteEmployeeTask(actor("1"), runId);
    expect(res).toEqual({ deleted: true, id: runId });

    const goal = await fixture.db!.query<Row>(
      "SELECT id FROM public.personal_assistant_goals WHERE id=$1::uuid",
      [goalId],
    );
    const run = await fixture.db!.query<Row>(
      "SELECT status, stage FROM public.personal_assistant_team_runs WHERE id=$1::uuid",
      [runId],
    );
    const task = await fixture.db!.query<Row>(
      "SELECT run_id FROM public.personal_assistant_employee_tasks WHERE run_id=$1::uuid",
      [runId],
    );
    expect(goal.rows).toHaveLength(1);
    expect(run.rows[0]?.status).toBe("CANCELED");
    expect(run.rows[0]?.stage).toBe("执行群已删除");
    expect(task.rows).toHaveLength(0);
  });

  it("非本人或不存在的执行群返回 NOT_FOUND", async () => {
    const runId = randomUUID();
    await fixture.db!.query(
      "INSERT INTO public.personal_assistant_team_runs(id, user_id, status) VALUES ($1::uuid, 1, 'DONE')",
      [runId],
    );
    await fixture.db!.query(
      "INSERT INTO public.personal_assistant_employee_tasks(run_id, user_id) VALUES ($1::uuid, 1)",
      [runId],
    );

    await expect(deleteEmployeeTask(actor("2"), runId)).rejects.toMatchObject({
      status: 404,
      response: { error: { code: "NOT_FOUND" } },
    });
    await expect(
      deleteEmployeeTask(actor("1"), randomUUID()),
    ).rejects.toMatchObject({
      status: 404,
      response: { error: { code: "NOT_FOUND" } },
    });
  });
});
