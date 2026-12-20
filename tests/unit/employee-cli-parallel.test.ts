import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from "vitest";
import { installAiManagementSchema } from "../fixtures/ai-management-schema.js";
import { hash, type Context } from "../../apps/api/src/core.js";
import type { Tx } from "../../packages/database/src/index.js";

const f = vi.hoisted(() => ({
  db: null as PGlite | null,
  route: vi.fn(),
  queue: vi.fn(),
  fetch: vi.fn(),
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
        (await f.db!.query(sql, p)).rows,
      $executeRawUnsafe: async (sql: string, ...p: unknown[]) =>
        sql.includes("pg_advisory_xact_lock")
          ? 0
          : (await f.db!.query(sql, p)).affectedRows || 0,
      $transaction: (fn: (tx: Tx) => Promise<unknown>) =>
        f.db!.transaction((tx) => fn(wrap(tx) as unknown as Tx)),
    },
  };
});

vi.mock("../../apps/api/src/modules/auth/service.js", () => ({
  actorForSessionHash: async (h: string) => {
    if (h !== hash("owner-session")) throw Error("会话已失效");
    return owner("1").actor;
  },
}));

vi.mock("../../apps/api/src/modules/analytics/secrets.js", () => ({
  encryptionReady: () => true,
  decryptSecret: () => "test-only",
}));

vi.mock("../../apps/api/src/modules/analytics/ai.js", () => ({
  COMPASS_AI_MODEL: "openai/gpt-6.1-sol",
  COMPASS_AI_ENDPOINT: "https://example.invalid/completion",
}));

vi.mock("../../apps/api/src/modules/workspace/team-models.js", () => ({
  resolveTeamModel: f.route,
  fallbackTeamModel: async () => undefined,
  resolveTeamImageModel: async () => ({ id: "engine/image" }),
}));

vi.mock("../../apps/api/src/modules/workspace/team-video.js", () => ({
  publicTeamVideoCatalog: async () => [],
  videoGenerationTool: {
    type: "function",
    function: { name: "generate_video" },
  },
}));

vi.mock(
  "../../apps/api/src/modules/workspace/agent-jobs.js",
  async (original) => ({
    ...(await original<
      typeof import("../../apps/api/src/modules/workspace/agent-jobs.js")
    >()),
    queueAgentJob: f.queue,
  }),
);

import {
  createDesktopPair,
  pairDesktop,
  pollDesktop,
  setDesktopAuthorization,
} from "../../apps/api/src/modules/workspace/desktop.js";
import {
  completeLocalScriptJob,
  pollLocalScriptForDevice,
  readLocalScriptJob,
  sweepStalledLocalScriptJobs,
} from "../../apps/api/src/modules/workspace/desktop-local-script.js";
import {
  createWorkspaceGrantFromPick,
  executeEmployeeCliTool,
  listCliExecutions,
} from "../../apps/api/src/modules/workspace/cli-gateway.js";
import {
  employeeMemberId,
  employeeTemplate,
  type EmployeeProfile,
} from "../../packages/contracts/src/assistant-employees.js";
import { defaultTeamSettings } from "../../packages/contracts/src/assistant-team.js";
import { runTeamExecution } from "../../apps/api/src/modules/workspace/team-executor.js";

const owner = (id = "1"): Context => ({
  actor: {
    id,
    username: "owner-" + id,
    displayName: "测试账号",
    permissions: ["analytics.read", "analytics.manage", "product.read"],
    roleCodes: [],
  },
  requestId: randomUUID(),
});

const model = {
  id: "engine/fixed",
  name: "Test",
  actual: "gpt-6.1-sol",
  vision: true,
  pdf: true,
  structured: true,
  parameters: ["tools", "response_format"],
  tier: "strong",
  selectionReason: "固定测试模型",
};

const jsonResp = (data: unknown) =>
  Response.json({
    id: "resp-" + randomUUID().slice(0, 8),
    created: 1,
    model: "gpt-6.1-sol",
    choices: [
      {
        index: 0,
        finish_reason: "stop",
        message: { role: "assistant", content: JSON.stringify(data) },
      },
    ],
  });

const toolCallResp = (id: string, name: string, args: unknown) =>
  Response.json({
    id: "exec-" + randomUUID().slice(0, 8),
    model: "gpt-6.1-sol",
    choices: [
      {
        finish_reason: "tool_calls",
        message: {
          role: "assistant",
          content: null,
          tool_calls: [
            {
              id,
              type: "function",
              function: {
                name,
                arguments: JSON.stringify(args),
              },
            },
          ],
        },
      },
    ],
  });

async function registerDeviceWithGrant(rootPath = "D:\\work") {
  const pair = await createDesktopPair(owner("1"), "owner-session");
  const paired = await pairDesktop({
    code: pair.code,
    name: "并行测试主力机",
    platform: "windows",
  });
  await setDesktopAuthorization(owner("1"), paired.deviceId, true);
  await pollDesktop(owner("1"), paired.deviceId, true, {
    nativeActions: true,
    windowContinuations: true,
    localPythonWorker: true,
    localFolderPicker: true,
    localPythonEnv: {
      ready: true,
      status: "ready",
      pythonVersion: "3.12.8",
      ffmpegReady: true,
      multiChannelReady: true,
      desktopVersion: "1.19.2",
    },
  });
  const reqId = randomUUID();
  await f.db!.query(
    `UPDATE public.assistant_desktop_devices SET folder_pick_state = $2::jsonb WHERE id = $1::uuid`,
    [
      paired.deviceId,
      JSON.stringify({
        requestId: reqId,
        status: "DONE",
        path: rootPath,
        error: "",
        updatedAt: new Date().toISOString(),
      }),
    ],
  );
  const grant = await createWorkspaceGrantFromPick(owner("1"), {
    deviceId: paired.deviceId,
    requestId: reqId,
    label: "并行工作根目录",
    accessMode: "copy_to_subdir",
    allowedEmployeeIds: [],
    allowedCommands: [],
    expiresInDays: 30,
  });
  return { deviceId: paired.deviceId, grant };
}

async function seedEmployeeRun(
  empId: string,
  profile: EmployeeProfile,
  goal: string,
) {
  const runId = randomUUID();
  const lease = randomUUID();
  const memberId = employeeMemberId(empId);
  const baseSettings = defaultTeamSettings();
  const settings = {
    ...baseSettings,
    allowWeb: false,
    members: baseSettings.members.map((m) =>
      m.id === "writing"
        ? {
            ...m,
            id: memberId,
            name: profile.name,
            role:
              profile.kind === "image"
                ? ("designer" as const)
                : profile.kind === "research"
                  ? ("researcher" as const)
                  : ("custom" as const),
            instructions: profile.instructions,
            skill: profile.skill,
            modelMode: "fixed" as const,
            modelId: "engine/fixed",
            enabled: true,
          }
        : m,
    ),
  };
  await f.db!.query(
    `INSERT INTO public.personal_assistant_employees(id, user_id, version, profile, archived)
     VALUES ($1::uuid, 1, 1, $2::jsonb, false)`,
    [empId, JSON.stringify(profile)],
  );
  const input = {
    id: runId,
    goal,
    engine: "native" as const,
    attachmentIds: [],
    useKnowledge: false,
    model: "engine/fixed",
    settings,
    settingsVersion: 1,
    employeeContext: {
      origin: "direct" as const,
      employeeId: empId,
      employees: [{ id: empId, version: 1, profile }],
      maxModelCalls: 40,
    },
  };
  await f.db!.query(
    `INSERT INTO public.personal_assistant_team_runs(id, user_id, request_hash, input, state, status, stage, lease_id, heartbeat_at)
     VALUES ($1::uuid, 1, $2, $3::jsonb, '{}'::jsonb, 'PLANNING', '准备执行', $4::uuid, now())`,
    [runId, "hash-" + runId, JSON.stringify(input), lease],
  );
  await f.db!.query(
    `INSERT INTO public.personal_assistant_employee_tasks(run_id, user_id, employee_id, employee_ids, origin, max_model_calls)
     VALUES ($1::uuid, 1, $2::uuid, $3::uuid[], 'direct', 40)`,
    [runId, empId, [empId]],
  );
  return { runId, lease, memberId, input };
}

describe("M3: 多员工并行 CLI 调度与父任务取消级联终止", () => {
  beforeAll(async () => {
    f.db = new PGlite();
    await f.db.exec(`
      CREATE TABLE users(id bigint PRIMARY KEY, username text, display_name text, status text);
      INSERT INTO users VALUES(1, 'owner1', 'Owner 1', 'ACTIVE'), (2, 'owner2', 'Owner 2', 'ACTIVE');
      CREATE TABLE permissions(id bigint PRIMARY KEY, code text);
      INSERT INTO permissions VALUES(1, 'product.read'), (2, 'product.update');
      CREATE TABLE roles(id bigint PRIMARY KEY, code text);
      INSERT INTO roles VALUES(1, 'USER');
      CREATE TABLE user_roles(user_id bigint, role_id bigint);
      INSERT INTO user_roles VALUES(1, 1);
      CREATE TABLE role_permissions(role_id bigint, permission_id bigint);
      INSERT INTO role_permissions VALUES(1, 1), (1, 2);
      CREATE TABLE compass_ai_settings(id int PRIMARY KEY, enabled boolean, api_key_encrypted text, verified_at timestamptz);
      INSERT INTO compass_ai_settings VALUES(1, true, 'fixture', now());
    `);
    await installAiManagementSchema(f.db);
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
      "118_desktop_folder_copy.sql",
      "119_desktop_file_copy_verification.sql",
      "120_desktop_wecom.sql",
      "121_desktop_folder_creation.sql",
      "122_desktop_folder_notes.sql",
      "123_desktop_folder_batch_notes.sql",
      "124_desktop_folder_attachment.sql",
      "125_desktop_folder_attachments.sql",
      "126_desktop_attachment_directory_repair.sql",
      "140_desktop_local_script_jobs.sql",
      "141_assistant_knowledge_tags.sql",
      "143_desktop_folder_picker.sql",
      "144_desktop_silent_data_scripts.sql",
      "146_assistant_knowledge_user_grants.sql",
      "152_desktop_entries.sql",
      "163_cli_agent_grants_and_audit.sql",
    ]) {
      await f.db.exec(
        await readFile(`packages/database/migrations/${m}`, "utf8"),
      );
    }
  }, 30000);

  beforeEach(async () => {
    await f.db!.exec(
      "TRUNCATE assistant_cli_executions, assistant_desktop_workspace_grants, assistant_desktop_script_jobs, assistant_knowledge_grants, assistant_knowledge_sections, assistant_knowledge_revisions, assistant_knowledge_notes, personal_assistant_employees, personal_assistant_team_artifacts, personal_assistant_team_runs, personal_assistant_files, assistant_desktop_tasks, assistant_desktop_devices CASCADE",
    );
    f.route.mockReset().mockResolvedValue(model);
    f.queue.mockReset();
    f.fetch.mockReset();
    vi.stubGlobal("fetch", f.fetch);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  afterAll(async () => {
    await f.db?.close();
  });

  test("用例 1：3 名 AI 员工同机多通道并行执行 CLI 零冲突且输出子目录唯一", async () => {
    const { deviceId, grant } = await registerDeviceWithGrant("D:\\work");

    const retoucherId = randomUUID();
    const analystId = randomUUID();
    const assetMgrId = randomUUID();

    const retoucherRun = await seedEmployeeRun(
      retoucherId,
      {
        ...employeeTemplate("image"),
        name: "并行修图师",
        workModel: { mode: "fixed", modelIds: ["engine/fixed"] },
      },
      "PAR_TASK_PHOTOS 批量复制重命名 D:\\work\\photos",
    );
    const analystRun = await seedEmployeeRun(
      analystId,
      {
        ...employeeTemplate("research"),
        name: "并行数据分析师",
        workModel: { mode: "fixed", modelIds: ["engine/fixed"] },
      },
      "PAR_TASK_SALES 合并去重 D:\\work\\sales 销售表",
    );
    const assetRun = await seedEmployeeRun(
      assetMgrId,
      {
        ...employeeTemplate("custom"),
        name: "并行资产管理员",
        workModel: { mode: "fixed", modelIds: ["engine/fixed"] },
      },
      "PAR_TASK_ASSETS 盘点查重 D:\\work\\assets 目录",
    );

    const tasksByTag = [
      {
        tag: "PAR_TASK_PHOTOS",
        empId: retoucherId,
        run: retoucherRun,
        stepId: "step-photos",
        commandId: "files.rename_copy",
        toolArgs: {
          commandId: "files.rename_copy",
          inputDir: "D:\\work\\photos",
          prefix: "春装_",
        },
        doneText: "已完成 photos 目录副本重命名。",
      },
      {
        tag: "PAR_TASK_SALES",
        empId: analystId,
        run: analystRun,
        stepId: "step-sales",
        commandId: "table.merge",
        toolArgs: {
          commandId: "table.merge",
          inputDir: "D:\\work\\sales",
          dedupe: ["款号"],
        },
        doneText: "已完成 sales 目录表格合并去重。",
      },
      {
        tag: "PAR_TASK_ASSETS",
        empId: assetMgrId,
        run: assetRun,
        stepId: "step-assets",
        commandId: "files.inventory",
        toolArgs: {
          commandId: "files.inventory",
          inputDir: "D:\\work\\assets",
        },
        doneText: "已完成 assets 目录盘点查重。",
      },
    ];

    // 确定性路由 mock fetch，彻底避免并行交错导致的顺序错位
    f.fetch.mockImplementation(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body || "{}")) as {
        messages?: Array<{ role: string; content: unknown }>;
        tools?: Array<{ function?: { name?: string } }>;
      };
      const msgs = body.messages ?? [];
      const blob = JSON.stringify(msgs);
      const spec = tasksByTag.find((t) => blob.includes(t.tag));
      if (!spec) {
        return jsonResp({ accepted: true, review: "默认验收通过。" });
      }
      const hasTools = Array.isArray(body.tools) && body.tools.length > 0;
      if (hasTools) {
        const hasToolResult = msgs.some((m) => m.role === "tool");
        if (hasToolResult) {
          return jsonResp({ status: "completed", content: spec.doneText });
        }
        return toolCallResp(
          `call-${spec.stepId}`,
          "run_xuti_cli",
          spec.toolArgs,
        );
      }
      if (blob.includes("allowAutoRecruit")) {
        return jsonResp({
          summary: `执行 ${spec.commandId}`,
          steps: [
            {
              id: spec.stepId,
              title: `执行 ${spec.commandId}`,
              memberId: spec.run.memberId,
              instruction: `对本机目录执行 ${spec.commandId}`,
              dependencies: [],
              difficulty: "standard",
              deliverable: "text",
              acceptance: ["完成本机 CLI 处理"],
            },
          ],
        });
      }
      return jsonResp({ accepted: true, review: `${spec.stepId} 验收通过。` });
    });

    // 桌面模拟器：先把 3 条并行任务全部领取（证明 4 通道并发池同时放行），验证后再统一完成
    let stopSim = false;
    let maxConcurrentClaimed = 0;
    const claimedJobs: Array<{
      id: string;
      attemptId: string;
      workspaceGrantRoot?: string;
      params: Record<string, unknown>;
    }> = [];
    const outputSubdirs: string[] = [];
    const grantRoots: string[] = [];

    const simulator = (async () => {
      let released = false;
      while (!stopSim) {
        const polled = await f.db!.transaction((tx) =>
          pollLocalScriptForDevice(
            {
              $queryRawUnsafe: async (sql: string, ...p: unknown[]) =>
                (await tx.query(sql, p)).rows,
              $executeRawUnsafe: async (sql: string, ...p: unknown[]) =>
                (await tx.query(sql, p)).affectedRows || 0,
            } as unknown as Tx,
            "1",
            deviceId,
            { localPythonEnv: { ready: true, multiChannelReady: true } },
          ),
        );
        if (polled.scriptJob) {
          claimedJobs.push(polled.scriptJob);
          outputSubdirs.push(String(polled.scriptJob.params.outputSubdir || ""));
          grantRoots.push(polled.scriptJob.workspaceGrantRoot || "");
          if (claimedJobs.length > maxConcurrentClaimed) {
            maxConcurrentClaimed = claimedJobs.length;
          }
          if (!released && claimedJobs.length === 3) {
            released = true;
            for (const sj of claimedJobs) {
              const inputDir = String(sj.params.inputDir || "D:\\work");
              const subdir = String(sj.params.outputSubdir || "out");
              await completeLocalScriptJob(owner("1"), deviceId, sj.id, {
                attemptId: sj.attemptId,
                ok: true,
                localOutputDir: `${inputDir}\\${subdir}`,
                summary: { processedCount: 5 },
              });
            }
          }
        }
        await new Promise((r) => setTimeout(r, 25));
      }
    })();

    try {
      const results = await Promise.all(
        tasksByTag.map((t) =>
          runTeamExecution(
            owner("1"),
            { id: t.run.runId, user_id: "1", input: t.run.input },
            t.run.lease,
            new AbortController().signal,
          ),
        ),
      );
      expect(results.map((r) => r.status)).toEqual(["DONE", "DONE", "DONE"]);
      expect(maxConcurrentClaimed).toBe(3);
      expect(outputSubdirs).toHaveLength(3);
      expect(new Set(outputSubdirs).size).toBe(3);
      expect(
        outputSubdirs.every((s) => s.startsWith("小序静默处理_")),
      ).toBe(true);
      expect(grantRoots).toEqual(["D:\\work", "D:\\work", "D:\\work"]);
    } finally {
      stopSim = true;
      await simulator;
    }

    const audit = await listCliExecutions(owner("1"), { limit: 20 });
    expect(audit.total).toBe(3);
    expect(audit.done).toBe(3);
    for (const t of tasksByTag) {
      const rec = audit.items.find((i) => i.teamRunId === t.run.runId);
      expect(rec).toBeTruthy();
      expect(rec?.callerType).toBe("ai_employee");
      expect(rec?.employeeId).toBe(t.empId);
      expect(rec?.commandId).toBe(t.commandId);
      expect(rec?.status).toBe("DONE");
      expect(rec?.workspaceGrantId).toBe(grant.id);
      expect(rec?.localScriptJobId).toBeTruthy();
      expect(rec?.durationMs ?? -1).toBeGreaterThanOrEqual(0);
    }
  }, 25000);

  test("用例 2：父 Run 中途取消后 sweepStalledLocalScriptJobs 级联终止子脚本并同步审计", async () => {
    const { deviceId } = await registerDeviceWithGrant("D:\\work");
    const empId = randomUUID();
    const { runId } = await seedEmployeeRun(
      empId,
      {
        ...employeeTemplate("custom"),
        name: "取消测试资产员",
        workModel: { mode: "fixed", modelIds: ["engine/fixed"] },
      },
      "盘点待取消任务",
    );

    const queued = await executeEmployeeCliTool(owner("1"), {
      employeeId: empId,
      employeeKind: "custom",
      teamRunId: runId,
      stepId: "s-cancel",
      commandId: "files.inventory",
      args: {},
      inputDir: "D:\\work\\cancel-dir",
      deviceId,
      callsSoFar: 0,
      localJobsSoFar: 0,
    });
    expect(queued.status).toBe("QUEUED");
    const jobId = String((queued.job as { id: string }).id);

    // 模拟父任务在中途被用户取消
    await f.db!.query(
      `UPDATE public.personal_assistant_team_runs SET status = 'CANCELED', stage = '用户已停止' WHERE id = $1::uuid`,
      [runId],
    );

    await sweepStalledLocalScriptJobs();

    const jobAfter = await readLocalScriptJob("1", jobId, {
      reconcileStalled: false,
    });
    expect(jobAfter?.status).toBe("CANCELED");

    const audit = await listCliExecutions(owner("1"), { teamRunId: runId });
    expect(audit.items).toHaveLength(1);
    expect(audit.items[0].status).toBe("CANCELED");
    expect(audit.items[0].finishedAt).toBeTruthy();
    expect(audit.items[0].durationMs ?? -1).toBeGreaterThanOrEqual(0);
  });
});
