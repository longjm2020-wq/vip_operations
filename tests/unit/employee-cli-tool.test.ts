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

async function registerDeviceWithGrant(
  rootPath = "D:\\data",
  accessMode: "read_only" | "copy_to_subdir" = "copy_to_subdir",
) {
  const pair = await createDesktopPair(owner("1"), "owner-session");
  const paired = await pairDesktop({
    code: pair.code,
    name: "测试主力机",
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
    label: "业务目录",
    accessMode,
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

describe("M2: AI 员工 run_xuti_cli 自主调用、权限矩阵、审批挂起与产物回传", () => {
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

  test("场景 1：数据分析师自主调用 knowledge.search + 已授权 table.merge 全闭环与精算记账", async () => {
    const { deviceId, grant } = await registerDeviceWithGrant(
      "D:\\data",
      "copy_to_subdir",
    );
    const empId = randomUUID();
    const profile: EmployeeProfile = {
      ...employeeTemplate("research"),
      name: "数据分析师",
      workModel: { mode: "fixed", modelIds: ["engine/fixed"] },
    };
    const { runId, lease, memberId, input } = await seedEmployeeRun(
      empId,
      profile,
      "查阅销售表规范后合并本机销售表",
    );

    const noteId = randomUUID();
    await f.db!.query(
      `INSERT INTO public.assistant_knowledge_notes(user_id, id, title, version, category, tags, tags_locked)
       VALUES (1, $1::uuid, '销售表规范', 1, '通用规范', ARRAY['规范'], false)`,
      [noteId],
    );
    await f.db!.query(
      `INSERT INTO public.assistant_knowledge_revisions(user_id, note_id, version, title, content)
       VALUES (1, $1::uuid, 1, '销售表规范', '按款号去重并汇总销售额')`,
      [noteId],
    );
    await f.db!.query(
      `INSERT INTO public.assistant_knowledge_sections(user_id, note_id, ordinal, heading, excerpt)
       VALUES (1, $1::uuid, 0, '销售表规范', '按款号去重并汇总销售额')`,
      [noteId],
    );
    await f.db!.query(
      `INSERT INTO public.assistant_knowledge_grants(user_id, note_id, employee_id)
       VALUES (1, $1::uuid, $2::uuid)`,
      [noteId, empId],
    );

    let stopSim = false;
    let polledGrantRoot = "";
    const simulator = (async () => {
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
          polledGrantRoot = polled.scriptJob.workspaceGrantRoot || "";
          await completeLocalScriptJob(owner("1"), deviceId, polled.scriptJob.id, {
            attemptId: polled.scriptJob.attemptId,
            ok: true,
            localOutputDir: "D:\\data\\sales\\小序静默处理_ok",
            summary: { processedCount: 4, rowsProcessed: 120 },
          });
        }
        await new Promise((r) => setTimeout(r, 40));
      }
    })();

    f.fetch
      .mockResolvedValueOnce(
        jsonResp({
          summary: "查规范并合并表格",
          steps: [
            {
              id: "cli-merge-step",
              title: "查规范并合并表格",
              memberId,
              instruction: "使用 CLI 查阅规范并合并 D:\\data\\sales 目录表格",
              dependencies: [],
              difficulty: "standard",
              deliverable: "text",
              acceptance: ["完成表格合并并输出汇总"],
            },
          ],
        }),
      )
      .mockResolvedValueOnce(
        toolCallResp("c1", "run_xuti_cli", {
          commandId: "knowledge.search",
          query: "销售表规范",
        }),
      )
      .mockResolvedValueOnce(
        toolCallResp("c2", "run_xuti_cli", {
          commandId: "table.merge",
          inputDir: "D:\\data\\sales",
          dedupe: ["款号"],
        }),
      )
      .mockResolvedValueOnce(
        jsonResp({
          status: "completed",
          content: "已按规范合并 D:\\data\\sales 内 4 份表格共 120 行。",
        }),
      )
      .mockResolvedValueOnce(
        jsonResp({ accepted: true, review: "已完成并符合验收。" }),
      );

    try {
      const res = await runTeamExecution(
        owner("1"),
        { id: runId, user_id: "1", input },
        lease,
        new AbortController().signal,
      );
      expect(res.status).toBe("DONE");
      expect(polledGrantRoot).toBe("D:\\data");
      expect(res.state.tokenLedger?.localSilentJobs ?? 0).toBeGreaterThanOrEqual(1);
    } finally {
      stopSim = true;
      await simulator;
    }

    const audit = await listCliExecutions(owner("1"), { teamRunId: runId });
    expect(audit.total).toBe(2);
    expect(audit.done).toBe(2);
    expect(audit.items.every((i) => i.callerType === "ai_employee")).toBe(true);
    expect(audit.items.every((i) => i.employeeId === empId)).toBe(true);
    const localAudit = audit.items.find((i) => i.commandId === "table.merge");
    expect(localAudit?.workspaceGrantId).toBe(grant.id);
    expect(localAudit?.localScriptJobId).toBeTruthy();
  });

  test("场景 2 & 5：岗位越权拦截与单 Run 调用配额限制", async () => {
    const empId = randomUUID();
    const runId = randomUUID();
    // 修图师默认禁止 table.merge
    await expect(
      executeEmployeeCliTool(owner("1"), {
        employeeId: empId,
        employeeKind: "image",
        teamRunId: runId,
        stepId: "s1",
        commandId: "table.merge",
        args: {},
        inputDir: "D:\\data",
        callsSoFar: 0,
        localJobsSoFar: 0,
      }),
    ).rejects.toMatchObject({
      response: { error: { code: "EMPLOYEE_CLI_FORBIDDEN" } },
    });

    // 配额 maxCallsPerRun = 1，第 2 次调用被拦
    await expect(
      executeEmployeeCliTool(owner("1"), {
        employeeId: empId,
        employeeKind: "research",
        cliPolicy: {
          enabled: true,
          allowedCommands: ["employee.list"],
          requireApprovalCommands: [],
          maxCallsPerRun: 1,
          maxLocalJobsPerRun: 4,
        },
        teamRunId: runId,
        stepId: "s1",
        commandId: "employee.list",
        args: {},
        callsSoFar: 1,
        localJobsSoFar: 0,
      }),
    ).rejects.toMatchObject({
      response: { error: { code: "CLI_RUN_CALL_LIMIT" } },
    });

    const audit = await listCliExecutions(owner("1"), { teamRunId: runId });
    expect(audit.total).toBe(2);
    expect(audit.items.every((i) => i.status === "DENIED")).toBe(true);
  });

  test("场景 3：未授权目录与需审批命令均记 APPROVAL_REQUIRED 并挂起 Run 为 NEEDS_USER", async () => {
    await registerDeviceWithGrant("D:\\allowed_only", "copy_to_subdir");
    const empId = randomUUID();
    const profile: EmployeeProfile = {
      ...employeeTemplate("research"),
      name: "分析师审批测试",
      workModel: { mode: "fixed", modelIds: ["engine/fixed"] },
      cliPolicy: {
        enabled: true,
        allowedCommands: ["files.inventory", "employee.list"],
        requireApprovalCommands: ["employee.list"],
        maxCallsPerRun: 10,
        maxLocalJobsPerRun: 2,
      },
    };
    const { runId, lease, memberId, input } = await seedEmployeeRun(
      empId,
      profile,
      "盘点未授权目录",
    );

    f.fetch
      .mockResolvedValueOnce(
        jsonResp({
          summary: "盘点目录",
          steps: [
            {
              id: "step-ungranted",
              title: "盘点目录",
              memberId,
              instruction: "盘点 D:\\not_granted",
              dependencies: [],
              difficulty: "standard",
              deliverable: "text",
              acceptance: ["返回结果"],
            },
          ],
        }),
      )
      .mockResolvedValueOnce(
        toolCallResp("c-ungranted", "run_xuti_cli", {
          commandId: "files.inventory",
          inputDir: "D:\\not_granted",
        }),
      );

    const res = await runTeamExecution(
      owner("1"),
      { id: runId, user_id: "1", input },
      lease,
      new AbortController().signal,
    );
    expect(res.status).toBe("NEEDS_USER");

    const audit1 = await listCliExecutions(owner("1"), { teamRunId: runId });
    expect(audit1.items[0]?.status).toBe("APPROVAL_REQUIRED");

    // 命中 requireApprovalCommands
    const r2 = await seedEmployeeRun(
      randomUUID(),
      profile,
      "查看员工清单（需审批）",
    );
    f.fetch
      .mockResolvedValueOnce(
        jsonResp({
          summary: "查员工",
          steps: [
            {
              id: "step-approval",
              title: "查员工",
              memberId: r2.memberId,
              instruction: "调用 employee.list",
              dependencies: [],
              difficulty: "standard",
              deliverable: "text",
              acceptance: ["返回结果"],
            },
          ],
        }),
      )
      .mockResolvedValueOnce(
        toolCallResp("c-approve", "run_xuti_cli", {
          commandId: "employee.list",
        }),
      );
    const res2 = await runTeamExecution(
      owner("1"),
      { id: r2.runId, user_id: "1", input: r2.input },
      r2.lease,
      new AbortController().signal,
    );
    expect(res2.status).toBe("NEEDS_USER");
    const audit2 = await listCliExecutions(owner("1"), { teamRunId: r2.runId });
    expect(audit2.items[0]?.status).toBe("APPROVAL_REQUIRED");
  });

  test("场景 4：超 4KB 云端查询结果自动落盘为 AgentFile 并回填 artifact_file_id", async () => {
    // 写入 4 名员工且携带较长职责说明，使 employee.list 序列化超过 4096 字节
    for (let i = 0; i < 4; i++) {
      const p: EmployeeProfile = {
        ...employeeTemplate("custom"),
        name: `超长员工_${i}`,
        instructions: "说明文字".repeat(450),
      };
      await f.db!.query(
        `INSERT INTO public.personal_assistant_employees(id, user_id, version, profile, archived)
         VALUES ($1::uuid, 1, 1, $2::jsonb, false)`,
        [randomUUID(), JSON.stringify(p)],
      );
    }

    const empId = randomUUID();
    const profile: EmployeeProfile = {
      ...employeeTemplate("research"),
      name: "大摘要测试员",
      workModel: { mode: "fixed", modelIds: ["engine/fixed"] },
    };
    const { runId, lease, memberId, input } = await seedEmployeeRun(
      empId,
      profile,
      "拉取全量员工列表",
    );

    f.fetch
      .mockResolvedValueOnce(
        jsonResp({
          summary: "查员工",
          steps: [
            {
              id: "step-large",
              title: "查员工",
              memberId,
              instruction: "调用 employee.list 获取全员信息",
              dependencies: [],
              difficulty: "standard",
              deliverable: "text",
              acceptance: ["完成汇总"],
            },
          ],
        }),
      )
      .mockResolvedValueOnce(
        toolCallResp("c-big", "run_xuti_cli", { commandId: "employee.list" }),
      )
      .mockResolvedValueOnce(
        jsonResp({ status: "completed", content: "已保存大结果产物并汇总完毕。" }),
      )
      .mockResolvedValueOnce(
        jsonResp({ accepted: true, review: "产物完整通过。" }),
      );

    const res = await runTeamExecution(
      owner("1"),
      { id: runId, user_id: "1", input },
      lease,
      new AbortController().signal,
    );
    expect(res.status).toBe("DONE");

    const audit = await listCliExecutions(owner("1"), { teamRunId: runId });
    expect(audit.items).toHaveLength(1);
    expect(audit.items[0].artifactFileId).toBeTruthy();

    // 验证第二次传给 LLM 的 tool message 含 truncated: true 且携带 artifactFileId
    const sentBody = JSON.parse(String(f.fetch.mock.calls[2][1]?.body || "{}"));
    const toolMsg = (sentBody.messages as Array<{ role: string; content: string }>).find(
      (m) => m.role === "tool",
    );
    expect(toolMsg).toBeTruthy();
    const parsedTool = JSON.parse(toolMsg!.content);
    expect(parsedTool.truncated).toBe(true);
    expect(parsedTool.artifactFileId).toBe(audit.items[0].artifactFileId);
  });
});
