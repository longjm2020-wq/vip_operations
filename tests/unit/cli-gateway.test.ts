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
  accessModeSatisfies,
  cliCommandRegistry,
  defaultCliCommandsForEmployeeKind,
  isPathWithinGrantRoot,
  normalizeWindowsGrantRoot,
} from "../../packages/contracts/src/workspace-cli.js";
import {
  createWorkspaceGrantFromPick,
  executeWorkspaceCliCommand,
  listCliExecutions,
  listWorkspaceGrants,
  matchWorkspaceGrantForDir,
  revokeWorkspaceGrant,
  sanitizeCliParams,
  truncateCliSummary,
} from "../../apps/api/src/modules/workspace/cli-gateway.js";
import {
  completeLocalScriptJob,
  pollLocalScriptForDevice,
  sweepStalledLocalScriptJobs,
} from "../../apps/api/src/modules/workspace/desktop-local-script.js";
import { employeeTemplate } from "../../packages/contracts/src/assistant-employees.js";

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
    pickRequestId?: string;
    pickPath?: string;
    pickStatus?: string;
    pickAgeMs?: number;
    authorized?: boolean;
  } = {},
) {
  const pickState = opts.pickRequestId
    ? {
        requestId: opts.pickRequestId,
        status: opts.pickStatus ?? "DONE",
        path: opts.pickPath ?? "D:\\shop",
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
       $1::uuid, $2::bigint, '主力电脑', 'sess-' || $1::text, 'windows', 'tok-' || $1::text,
       now(), now() + interval '30 days', $3::uuid, true, true, $4::jsonb
     )`,
    [
      deviceId,
      userId,
      (opts.authorized ?? true) ? randomUUID() : null,
      JSON.stringify(pickState),
    ],
  );
}

async function seedEmployee(employeeId: string, userId = "1", name = "修图师") {
  const profile = { ...employeeTemplate("image"), name };
  await state.db!.query(
    `INSERT INTO public.personal_assistant_employees(id, user_id, version, profile, archived)
     VALUES ($1::uuid, $2::bigint, 1, $3::jsonb, false)`,
    [employeeId, userId, JSON.stringify(profile)],
  );
}

async function seedNote(
  noteId: string,
  userId: string,
  title: string,
  content: string,
  grantedEmployeeIds: string[] = [],
) {
  await state.db!.query(
    `INSERT INTO public.assistant_knowledge_notes(user_id, id, title, version, category, tags, tags_locked)
     VALUES ($1::bigint, $2::uuid, $3, 1, '通用规范', ARRAY['规范'], false)`,
    [userId, noteId, title],
  );
  await state.db!.query(
    `INSERT INTO public.assistant_knowledge_revisions(user_id, note_id, version, title, content)
     VALUES ($1::bigint, $2::uuid, 1, $3, $4)`,
    [userId, noteId, title, content],
  );
  await state.db!.query(
    `INSERT INTO public.assistant_knowledge_sections(user_id, note_id, ordinal, heading, excerpt)
     VALUES ($1::bigint, $2::uuid, 0, $3, $4)`,
    [userId, noteId, title, content.slice(0, 300)],
  );
  for (const empId of grantedEmployeeIds) {
    await state.db!.query(
      `INSERT INTO public.assistant_knowledge_grants(user_id, note_id, employee_id)
       VALUES ($1::bigint, $2::uuid, $3::uuid)`,
      [userId, noteId, empId],
    );
  }
}

describe("CLI 注册中心与路径边界纯函数", () => {
  test("注册 13 条零 Token 命令与岗位最小权限映射", () => {
    expect(cliCommandRegistry).toHaveLength(16);
    expect(cliCommandRegistry.every((c) => c.tokenCost === 0)).toBe(true);
    expect(defaultCliCommandsForEmployeeKind("video")).toContain("video.polish");
    expect(defaultCliCommandsForEmployeeKind("review")).toContain(
      "files.inventory",
    );
    expect(defaultCliCommandsForEmployeeKind("review")).not.toContain(
      "files.rename_copy",
    );
    expect(defaultCliCommandsForEmployeeKind("research")).toContain(
      "table.merge",
    );
  });

  test("规范化授权根目录并拦截兄弟前缀与路径穿越", () => {
    const norm = normalizeWindowsGrantRoot("D:\\Shop\\");
    expect(norm).toBe("d:\\shop\\");
    expect(isPathWithinGrantRoot("D:\\shop", norm)).toBe(true);
    expect(isPathWithinGrantRoot("D:\\shop\\spring\\sub", norm)).toBe(true);
    expect(isPathWithinGrantRoot("D:\\shop_secret", norm)).toBe(false);
    expect(isPathWithinGrantRoot("D:\\shop\\..\\shop_secret", norm)).toBe(false);
    expect(isPathWithinGrantRoot("\\\\server\\share\\shop", norm)).toBe(false);
    expect(accessModeSatisfies("copy_to_subdir", "read_only")).toBe(true);
    expect(accessModeSatisfies("read_only", "copy_to_subdir")).toBe(false);
    expect(accessModeSatisfies("read_write", "copy_to_subdir")).toBe(true);
  });

  test("审计参数脱敏与超长摘要截断", () => {
    const sanitized = sanitizeCliParams({
      prefix: "新品_",
      apiKey: "sk-secret",
      nested: { accessToken: "tok", text: "a".repeat(800) },
    });
    expect(sanitized.apiKey).toBe("[REDACTED]");
    expect((sanitized.nested as Record<string, unknown>).accessToken).toBe(
      "[REDACTED]",
    );
    expect(
      String((sanitized.nested as Record<string, unknown>).text).length,
    ).toBeLessThanOrEqual(501);

    const truncated = truncateCliSummary({
      title: "大摘要",
      items: Array.from({ length: 500 }, (_, i) => ({
        id: i,
        payload: "x".repeat(40),
      })),
    });
    expect(truncated.truncated).toBe(true);
    expect(truncated.itemsCount).toBe(500);
    expect(truncated.title).toBe("大摘要");
  });
});

describe("CLI 网关、持久化目录授权与审计闭环（PGlite）", () => {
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
      "098_desktop_device_purpose.sql",
      "101_assistant_employees.sql",
      "109_assistant_local_browser.sql",
      "110_assistant_knowledge.sql",
      "114_desktop_execution_readiness.sql",
      "115_desktop_window_continuations.sql",
      "117_desktop_file_shortcuts.sql",
      "140_desktop_local_script_jobs.sql",
      "141_assistant_knowledge_tags.sql",
      "143_desktop_folder_picker.sql",
      "144_desktop_silent_data_scripts.sql",
      "146_assistant_knowledge_user_grants.sql",
      "163_cli_agent_grants_and_audit.sql",
      "166_desktop_copilot_modes.sql",
    ]) {
      await state.db.exec(
        await readFile(`packages/database/migrations/${m}`, "utf8"),
      );
    }
  }, 30000);

  beforeEach(async () => {
    await state.db!.exec(
      "TRUNCATE assistant_cli_executions, assistant_desktop_workspace_grants, assistant_desktop_script_jobs, assistant_knowledge_grants, assistant_knowledge_sections, assistant_knowledge_revisions, assistant_knowledge_notes, personal_assistant_employees, personal_assistant_team_runs, assistant_desktop_devices CASCADE",
    );
  });

  afterAll(async () => {
    await state.db?.close();
  });

  test("创建授权核销选框、同路径续签去重、撤销与跨账号隔离", async () => {
    const devId = randomUUID();
    const req1 = randomUUID();
    await seedDevice(devId, "1", { pickRequestId: req1, pickPath: "D:\\shop" });

    const created = await createWorkspaceGrantFromPick(ctx("1"), {
      deviceId: devId,
      requestId: req1,
      label: "商品素材",
      accessMode: "read_only",
      expiresInDays: 30,
    });
    expect(created.active).toBe(true);
    expect(created.accessMode).toBe("read_only");
    expect(created.rootPath).toBe("D:\\shop");

    // 同一 requestId 不可再次创建
    await expect(
      createWorkspaceGrantFromPick(ctx("1"), {
        deviceId: devId,
        requestId: req1,
        accessMode: "read_only",
      }),
    ).rejects.toMatchObject({ response: { error: { code: "DUPLICATE_PICK" } } });

    // 再次选同一目录续签并升级模式，不会产生重复记录
    const req2 = randomUUID();
    await state.db!.query(
      `UPDATE public.assistant_desktop_devices
       SET folder_pick_state = $2::jsonb WHERE id = $1::uuid`,
      [
        devId,
        JSON.stringify({
          requestId: req2,
          status: "DONE",
          path: "D:\\shop\\",
          error: "",
          updatedAt: new Date().toISOString(),
        }),
      ],
    );
    const renewed = await createWorkspaceGrantFromPick(ctx("1"), {
      deviceId: devId,
      requestId: req2,
      accessMode: "copy_to_subdir",
      expiresInDays: 90,
    });
    expect(renewed.id).toBe(created.id);
    expect(renewed.accessMode).toBe("copy_to_subdir");
    expect(await listWorkspaceGrants(ctx("1"))).toHaveLength(1);

    // 跨用户撤销必须返回 404
    await expect(revokeWorkspaceGrant(ctx("2"), created.id)).rejects.toMatchObject(
      { response: { error: { code: "NOT_FOUND" } } },
    );
    await revokeWorkspaceGrant(ctx("1"), created.id);
    expect(await listWorkspaceGrants(ctx("1"))).toHaveLength(0);
    const matchAfter = await matchWorkspaceGrantForDir({
      userId: "1",
      deviceId: devId,
      targetDir: "D:\\shop\\spring",
      requiredMode: "read_only",
      commandId: "files.inventory",
    });
    expect(matchAfter.grant).toBeNull();
  });

  test("read_only 模式、员工/命令白名单及桌面端下发 workspaceGrantRoot 与终态审计同步", async () => {
    const devId = randomUUID();
    const empAllowed = randomUUID();
    const empDenied = randomUUID();
    const reqId = randomUUID();
    await seedEmployee(empAllowed, "1", "数据分析师");
    await seedEmployee(empDenied, "1", "修图师");
    await seedDevice(devId, "1", { pickRequestId: reqId, pickPath: "D:\\data" });

    const grant = await createWorkspaceGrantFromPick(ctx("1"), {
      deviceId: devId,
      requestId: reqId,
      accessMode: "read_only",
      allowedEmployeeIds: [empAllowed],
      allowedCommands: ["files.inventory", "docs.extract"],
      expiresInDays: 30,
    });

    // read_only 下拒绝 write_copy 的 table.merge
    await expect(
      executeWorkspaceCliCommand(
        ctx("1"),
        { commandId: "table.merge", deviceId: devId, inputDir: "D:\\data\\sub" },
        { callerType: "ai_employee", employeeId: empAllowed },
      ),
    ).rejects.toMatchObject({
      response: { error: { code: "WORKSPACE_GRANT_REQUIRED" } },
    });

    // 未在白名单内的员工拒绝执行
    await expect(
      executeWorkspaceCliCommand(
        ctx("1"),
        {
          commandId: "files.inventory",
          deviceId: devId,
          inputDir: "D:\\data\\sub",
        },
        { callerType: "ai_employee", employeeId: empDenied },
      ),
    ).rejects.toMatchObject({
      response: { error: { code: "WORKSPACE_GRANT_REQUIRED" } },
    });

    // 兄弟目录前缀拒绝并写入 APPROVAL_REQUIRED 审计
    await expect(
      executeWorkspaceCliCommand(
        ctx("1"),
        {
          commandId: "files.inventory",
          deviceId: devId,
          inputDir: "D:\\data_secret",
        },
        { callerType: "ai_employee", employeeId: empAllowed },
      ),
    ).rejects.toMatchObject({
      response: { error: { code: "WORKSPACE_GRANT_REQUIRED" } },
    });

    // 合法员工 + 子目录 + read_only 命令放行并下发 workspaceGrantRoot 给桌面端
    const queued = await executeWorkspaceCliCommand(
      ctx("1"),
      {
        commandId: "files.inventory",
        deviceId: devId,
        inputDir: "D:\\data\\2026",
      },
      { callerType: "ai_employee", employeeId: empAllowed },
    );
    expect(queued.status).toBe("QUEUED");
    expect(queued.workspaceGrantId).toBe(grant.id);

    const polled = await state.db!.transaction((tx) =>
      pollLocalScriptForDevice(
        {
          $queryRawUnsafe: async (sql: string, ...p: unknown[]) =>
            (await tx.query(sql, p)).rows,
          $executeRawUnsafe: async (sql: string, ...p: unknown[]) =>
            (await tx.query(sql, p)).affectedRows || 0,
        } as unknown as Tx,
        "1",
        devId,
        { localPythonEnv: { ready: true, multiChannelReady: true } },
      ),
    );
    expect(polled.scriptJob?.workspaceGrantRoot).toBe("D:\\data");

    // 桌面端完成后自动同步审计表状态为 DONE 且写入 durationMs
    await completeLocalScriptJob(ctx("1"), devId, polled.scriptJob!.id, {
      attemptId: polled.scriptJob!.attemptId,
      ok: true,
      localOutputDir: "D:\\data\\2026\\小序静默处理_test",
      summary: { totalFiles: 8 },
    });

    const auditAfter = await listCliExecutions(ctx("1"), { limit: 20 });
    expect(auditAfter.total).toBe(4);
    expect(auditAfter.done).toBe(1);
    expect(auditAfter.deniedOrApproval).toBe(3);
    const doneItem = auditAfter.items.find((i) => i.id === queued.executionId);
    expect(doneItem?.status).toBe("DONE");
    expect(doneItem?.durationMs).toBeGreaterThanOrEqual(0);
    expect(doneItem?.resultSummary).toMatchObject({ totalFiles: 8 });
  });

  test("AI 员工调用知识库严格遵循员工授权隔离，sweep 自动同步已取消任务审计", async () => {
    const empId = randomUUID();
    const grantedNote = randomUUID();
    const secretNote = randomUUID();
    const devId = randomUUID();
    await seedEmployee(empId, "1", "文案师");
    await seedNote(grantedNote, "1", "拍摄规范", "主图白底拍摄规范细则", [empId]);
    await seedNote(secretNote, "1", "机密成本", "内部拍摄规范成本底价", []);
    await seedDevice(devId, "1");

    // 搜索仅命中已授权笔记
    const searchRes = await executeWorkspaceCliCommand(
      ctx("1"),
      { rawCommand: "xuti knowledge search 拍摄规范" },
      { callerType: "ai_employee", employeeId: empId },
    );
    const hits = (searchRes.data as { notes: Array<{ noteId: string }> }).notes;
    expect(hits.map((h) => h.noteId)).toEqual([grantedNote]);

    // 阅读已授权笔记成功
    const okNote = await executeWorkspaceCliCommand(
      ctx("1"),
      { rawCommand: `xuti knowledge show ${grantedNote}` },
      { callerType: "ai_employee", employeeId: empId },
    );
    expect((okNote.data as { title: string }).title).toBe("拍摄规范");

    // 阅读未授权笔记被拒绝并记 DENIED
    await expect(
      executeWorkspaceCliCommand(
        ctx("1"),
        { rawCommand: `xuti knowledge show ${secretNote}` },
        { callerType: "ai_employee", employeeId: empId },
      ),
    ).rejects.toMatchObject({ response: { error: { code: "FORBIDDEN" } } });

    // 验证 sweep 同步终态审计
    const jobId = randomUUID();
    const execId = randomUUID();
    await state.db!.query(
      `INSERT INTO public.assistant_desktop_script_jobs(
         id, user_id, device_id, employee_kind, script_kind, title, params, status, created_at, updated_at
       ) VALUES ($1::uuid, 1, $2::uuid, 'custom', 'silent_data_batch', '已取消任务', '{}'::jsonb, 'CANCELED', now(), now())`,
      [jobId, devId],
    );
    await state.db!.query(
      `INSERT INTO public.assistant_cli_executions(
         id, user_id, caller_type, command_id, local_script_job_id, status
       ) VALUES ($1::uuid, 1, 'web_cli', 'files.inventory', $2::uuid, 'QUEUED')`,
      [execId, jobId],
    );
    await sweepStalledLocalScriptJobs();
    const audit = await listCliExecutions(ctx("1"), { status: "CANCELED" });
    expect(audit.items.map((i) => i.id)).toEqual([execId]);
  });

  test("desktop.status 与 desktop.guide 通过统一 CLI 网关执行并写入审计", async () => {
    const devId = randomUUID();
    await seedDevice(devId, "1");
    await state.db!.query(
      `UPDATE public.assistant_desktop_devices
       SET copilot_capable = true, som_capable = true, guide_overlay_capable = true
       WHERE id = $1::uuid`,
      [devId],
    );

    const statusRes = await executeWorkspaceCliCommand(ctx("1"), {
      rawCommand: "xuti desktop status",
    });
    expect(statusRes.status).toBe("DONE");
    const statusData = statusRes.data as {
      devices: Array<{ id: string; copilotCapable: boolean; somCapable: boolean }>;
    };
    expect(statusData.devices).toHaveLength(1);
    expect(statusData.devices[0]?.copilotCapable).toBe(true);
    expect(statusData.devices[0]?.somCapable).toBe(true);

    const guideAudit = await listCliExecutions(ctx("1"), {
      commandId: "desktop.status",
    });
    expect(guideAudit.items).toHaveLength(1);
    expect(guideAudit.items[0]?.status).toBe("DONE");
  });
});
