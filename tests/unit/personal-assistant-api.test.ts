import { installAiManagementSchema } from "../fixtures/ai-management-schema.js";
import {
  afterAll,
  afterEach,
  assert,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { readFile } from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import type { Context } from "../../apps/api/src/core.js";
import { resolveAutomaticAssistantExecution } from "../../apps/api/src/modules/workspace/assistant-execution.js";
import { downloadFolderAttachment } from "../../apps/api/src/modules/workspace/desktop-attachment.js";
import type { AssistantMessage } from "../../packages/contracts/src/personal-assistant.js";
import { Readable } from "node:stream";
import type { Request, Response } from "express";
import {
  saveAgentFile,
  ownedAgentFiles,
  uploadAgentFile,
  downloadAgentFile,
  deleteAgentFile,
  attachmentContext,
} from "../../apps/api/src/modules/workspace/agent-files.js";
import {
  queueAgentJob,
  listAgentJobs,
  runAgentJob,
} from "../../apps/api/src/modules/workspace/agent-jobs.js";
import { assistantPublicText } from "../../packages/contracts/src/ai-presentation.js";
import { recoverAssistantSend } from "../../apps/web/src/assistant-send-recovery.js";
import { pollAssistantJobs, startAssistantJobs } from "../../apps/worker/src/assistant-jobs.js";
import * as teamVideo from "../../apps/api/src/modules/workspace/team-video.js";
import sharp from "sharp";
import type { Row, Tx } from "../../packages/database/src/index.js";
import type { AuthRequest } from "../../apps/api/src/http.js";

const fixture = vi.hoisted(() => ({
  database: null as PGlite | null,
  encrypted: true,
  inventory: vi.fn(),
  queueInventory: vi.fn(),
  queueCompass: vi.fn(),
  activity: vi.fn(),
}));
vi.mock("../../apps/api/src/modules/inventory/summary.js", () => ({
  inventorySummary: fixture.inventory,
}));
vi.mock("../../apps/api/src/modules/inventory/jushuitan.js", () => ({
  queueJushuitan: fixture.queueInventory,
}));
vi.mock("../../apps/api/src/modules/analytics/browser-update.js", () => ({
  requestCompassUpdate: fixture.queueCompass,
}));
vi.mock("../../apps/api/src/modules/workspace/activity.js", () => ({
  assistantActivity: fixture.activity,
}));
vi.mock("../../packages/database/src/index.js", async (original) => {
  const exports =
    await original<typeof import("../../packages/database/src/index.js")>();
  const wrap = (connection: Pick<PGlite, "query">) => ({
    $queryRawUnsafe: async (sql: string, ...parameters: unknown[]) =>
      (await connection.query(sql, parameters)).rows,
    $executeRawUnsafe: async (sql: string, ...parameters: unknown[]) =>
      (await connection.query(sql, parameters)).affectedRows || 0,
  });
  return {
    ...exports,
    db: {
      $queryRawUnsafe: async (sql: string, ...parameters: unknown[]) =>
        (await fixture.database!.query(sql, parameters)).rows,
      $executeRawUnsafe: async (sql: string, ...parameters: unknown[]) =>
        (await fixture.database!.query(sql, parameters)).affectedRows || 0,
      $transaction: (work: (tx: Tx) => Promise<unknown>) =>
        fixture.database!.transaction((transaction) =>
          work(wrap(transaction) as unknown as Tx),
        ),
    },
  };
});
vi.mock("../../apps/api/src/modules/analytics/ai.js", () => ({
  COMPASS_AI_MODEL: "openai/gpt-6.1-sol",
  COMPASS_AI_ENDPOINT: "https://openrouter.ai/api/v1/chat/completions",
}));
vi.mock("../../apps/api/src/modules/analytics/secrets.js", () => ({
  encryptionReady: () => fixture.encrypted,
  decryptSecret: () => "test-only-secret",
}));
import {
  assistantContext,
  clearAssistant,
  parseAssistantAnswer,
  readAssistant,
  sendAssistant,
} from "../../apps/api/src/modules/workspace/assistant.js";
import { PersonalWorkspaceController } from "../../apps/api/src/modules/workspace/controller.js";
import { publicAgentCatalog } from "../../apps/api/src/modules/workspace/agent-models.js";
import { workspaceSaveSchema } from "../../packages/contracts/src/personal-workspace.js";
import { parseVoiceCommand } from "../../packages/contracts/src/assistant-voice-commands.js";
import {
  startRealtime,
  runRealtimeTool,
} from "../../apps/api/src/modules/workspace/assistant-realtime.js";
import {
  desktopControl,
  controlFolderCreation,
  pollDesktop,
  queueDesktopTask,
  planDesktop,
  permitDesktop,
  acknowledgeDesktop,
} from "../../apps/api/src/modules/workspace/desktop.js";
import {
  readAssistantMemory,
  saveAssistantMemory,
} from "../../apps/api/src/modules/workspace/assistant-memory.js";
import { executeAssistantAction } from "../../apps/api/src/modules/workspace/assistant-actions.js";
import {
  executeAssistantTool,
  type AssistantToolSession,
} from "../../apps/api/src/modules/workspace/assistant-tools.js";

const actor = (id = "7"): Context => ({
  actor: {
    id,
    username: "test",
    displayName: "Test",
    permissions: ["analytics.manage", "analytics.read"],
    roleCodes: [],
  },
  requestId: "test",
  key: randomUUID(),
});
const input = (version = 0) => ({
  message: "安排明天的选款会",
  version,
  requestId: randomUUID(),
  includePersonalContext: false,
});
const event = {
  id: "11111111-1111-4111-8111-111111111111",
  title: "评审",
  date: "2026-11-01",
  startTime: "15:00",
  endTime: "16:00",
  note: "",
};
const reply = {
  text: "已整理为草稿，请确认。",
  schedules: [
    {
      title: event.title,
      date: event.date,
      startTime: event.startTime,
      endTime: event.endTime,
      note: "",
    },
  ],
  tools: ["analytics"],
};
const provider = (content: unknown = reply, model = "google:gemini@4-carbon") =>
  new Response(
    JSON.stringify({
      id: "fixture",
      model,
      choices: [
        {
          finish_reason: "stop",
          message: { content: JSON.stringify(content) },
        },
      ],
    }),
    { status: 200 },
  );
let calls: Row[];
beforeAll(async () => {
  fixture.database = new PGlite();
  await fixture.database.exec(
    "CREATE TABLE users(id bigint PRIMARY KEY); INSERT INTO users VALUES(7),(8); CREATE TABLE compass_ai_settings(id int PRIMARY KEY,enabled boolean,api_key_encrypted text,verified_at timestamptz,updated_at timestamptz NOT NULL DEFAULT now()); INSERT INTO compass_ai_settings(id,enabled,api_key_encrypted,verified_at) VALUES(1,true,'test-only',now()); CREATE TABLE idempotency_records(id bigserial PRIMARY KEY,actor_id bigint,operation text,idempotency_key text,request_hash text,response_status int,response_body jsonb,created_at timestamptz DEFAULT now(),updated_at timestamptz DEFAULT now());",
  );
  await installAiManagementSchema(fixture.database);
  for (const name of [
    "036_personal_workspaces.sql",
    "069_personal_assistant.sql",
    "079_assistant_tools_memory.sql",
    "083_assistant_agent.sql",
    "084_assistant_desktop.sql",
    "085_assistant_realtime.sql",
    "086_doubao_realtime.sql",
    "087_qwen_realtime.sql",
    "088_desktop_authorization.sql",
    "089_realtime_desktop.sql",
    "098_desktop_device_purpose.sql",
    "099_assistant_browser.sql",
    "103_browser_browsing_sessions.sql",
    "108_realtime_automatic_execution.sql",
    "109_assistant_local_browser.sql",
    "114_desktop_execution_readiness.sql",
    "115_desktop_window_continuations.sql",
    "116_browser_goal_continuation.sql",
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
    "152_desktop_entries.sql",
    "111_realtime_native_app_commands.sql",
  ])
    await fixture.database.exec(
      await readFile(`packages/database/migrations/${name}`, "utf8"),
    );
  await fixture.database.exec(`
    ALTER TABLE users ADD COLUMN username text DEFAULT 'test', ADD COLUMN display_name text DEFAULT 'Test', ADD COLUMN status text DEFAULT 'ACTIVE';
    CREATE TABLE permissions(id bigint,code text);
    CREATE TABLE roles(id bigint,code text);
    CREATE TABLE user_roles(user_id bigint,role_id bigint);
    CREATE TABLE role_permissions(role_id bigint,permission_id bigint);
    INSERT INTO permissions VALUES(1,'analytics.read'),(2,'analytics.manage');
    INSERT INTO roles VALUES(1,'SUPER_ADMIN'); INSERT INTO user_roles VALUES(7,1);
    CREATE TABLE projects(id bigint PRIMARY KEY,name text,status text,owner_id bigint,visibility text,deleted_at timestamptz,document jsonb,updated_at timestamptz DEFAULT now());
    CREATE TABLE project_members(project_id bigint,user_id bigint);
    CREATE TABLE project_library_acl(kind text,resource_id bigint,user_id bigint,access text);
  `);
});
beforeEach(async () => {
  fixture.encrypted = true;
  calls = [];
  await fixture.database!.exec(
    "TRUNCATE personal_assistant_browser_requests,personal_assistant_browser_goals,personal_assistant_browser_actions,personal_assistant_browser_tasks,personal_assistant_browser_profiles; UPDATE personal_assistant_browser_runtime SET ready=false,heartbeat_at=NULL",
  );
  await fixture.database!.exec(
    "TRUNCATE assistant_realtime_tools,assistant_realtime_sessions,assistant_desktop_tasks,assistant_desktop_devices,personal_assistant_jobs,personal_assistant_files,personal_assistant_conversations,personal_workspaces,idempotency_records,personal_assistant_actions,personal_assistant_memories,projects,project_members,project_library_acl; UPDATE compass_ai_settings SET enabled=false,verified_at=NULL; UPDATE runware_settings SET enabled=true,api_key_encrypted='test-only',verified_at=now(),updated_at=now(),catalog_at=now(),model_catalog='[]'::jsonb,verified_models='{}'::jsonb WHERE id=1; UPDATE users SET status='ACTIVE'",
  );
  fixture.inventory.mockReset();
  fixture.queueInventory.mockReset();
  fixture.queueCompass.mockReset();
  fixture.activity.mockReset();
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url, init) => {
      calls.push(JSON.parse(init.body));
      return provider();
    }),
  );
});

const toolReply = (name: string, argumentsValue: object) =>
  new Response(
    JSON.stringify({
      id: "tool-fixture",
      model: "google:gemini@4-carbon",
      choices: [
        {
          finish_reason: "tool_calls",
          message: {
            content: null,
            tool_calls: [
              {
                type: "function",
                id: randomUUID(),
                function: { name, arguments: JSON.stringify(argumentsValue) },
              },
            ],
          },
        },
      ],
    }),
  );
const toolSession = (): AssistantToolSession => ({
  evidence: [],
  actions: [],
  memorySuggestions: [],
});
describe("multimodal agent ownership and jobs", () => {
  it.each(["denied", "different", "same"])(
    "binds work mode confirmation to the resolved computer (%s)",
    async (choice) => {
      const deviceId = randomUUID();
      await fixture.database!.query(
        "INSERT INTO assistant_desktop_devices(id,user_id,name,session_hash,token_hash,last_seen_at,engine_seen_at,authorization_id,file_copy_shortcuts) VALUES($1,7,'复制设备','s','t',now(),now(),$2,true)",
        [deviceId, randomUUID()],
      );
      const sent = await sendAssistant(actor(), {
        ...input(),
        message: "把「D:/样品/说明.txt」复制到「D:/归档」",
        desktopDeviceId: deviceId,
        autoExecution: true,
        confirmedDesktopId: choice === "denied" ? false : choice === "same" ? deviceId : randomUUID(),
      });
      const rows = (await fixture.database!.query("SELECT device_id FROM assistant_desktop_tasks")).rows;
      if (choice === "same") {
        expect(rows).toEqual([{ device_id: deviceId }]);
        expect(sent.messages.at(-1)?.desktopTaskId).toBeTruthy();
      } else {
        expect(rows).toEqual([]);
        expect(sent.messages.at(-1)?.text).toContain("本次没有操作设备");
      }
    },
  );
  it("keeps an unsubmitted desktop copy in one user turn across failures and recovers its original task", async () => {
    const deviceId = randomUUID();
    await fixture.database!.query(
      "INSERT INTO assistant_desktop_devices(id,user_id,name,session_hash,token_hash,last_seen_at,engine_seen_at,authorization_id,file_copy_shortcuts) VALUES($1,7,'复制设备','s','t',now(),now(),$2,false)",
      [deviceId, randomUUID()],
    );
    const copy = { ...input(), message: "把「D:/样品/说明.txt」复制到「D:/归档」", desktopDeviceId: deviceId };
    const failed = await sendAssistant(actor(), copy);
    expect(failed.state).toBe("FAILED");
    expect(failed.messages).toMatchObject([{ id: copy.requestId, role: "user" }]);
    const retry = { ...copy, version: failed.version, requestId: randomUUID() };
    const failedAgain = await sendAssistant(actor(), retry);
    expect(failedAgain.messages).toMatchObject([{ id: copy.requestId, attemptId: retry.requestId, role: "user" }]);
    expect((await sendAssistant(actor(), retry)).version).toBe(failedAgain.version);
    await fixture.database!.query("UPDATE assistant_desktop_devices SET file_copy_shortcuts=true WHERE id=$1", [deviceId]);
    const sent = await sendAssistant(actor(), { ...copy, version: failedAgain.version, requestId: randomUUID() });
    const taskId = sent.messages.at(-1)?.desktopTaskId;
    expect(taskId).toEqual(expect.any(String));
    expect(sent.messages.map((m: AssistantMessage) => m.role)).toEqual(["user", "assistant"]);
    // Simulate a process loss after the queue committed, before the reply was persisted.
    await fixture.database!.query(
      "UPDATE personal_assistant_conversations SET state='PENDING',version=version-1,pending_since=now()-interval '5 minutes',messages=messages - 1 WHERE user_id=7",
    );
    const stale = await readAssistant(actor());
    expect(stale.state).toBe("FAILED");
    const newAttempt = randomUUID();
    const recovered = await sendAssistant(actor(), { ...copy, version: stale.version, requestId: newAttempt });
    expect(recovered.messages.at(-1)?.desktopTaskId).toBe(taskId);
    expect((await fixture.database!.query("SELECT id,request_id FROM assistant_desktop_tasks")).rows)
      .toEqual([{ id: taskId, request_id: copy.requestId }]);
    expect((await readAssistant(actor())).messages.map((m: AssistantMessage) => m.role)).toEqual(["user", "assistant"]);
    const response = await recoverAssistantSend({
      requestId: newAttempt, submittedAt: Date.now(), read: () => readAssistant(actor()), isCurrent: () => true,
    });
    expect(response?.reply?.desktopTaskId).toBe(taskId);
    await fixture.database!.query("UPDATE assistant_desktop_tasks SET status='DONE' WHERE id=$1", [taskId]);
    const next = await sendAssistant(actor(), { ...copy, version: recovered.version, requestId: randomUUID() });
    expect(next.messages.map((m: AssistantMessage) => m.role)).toEqual(["user", "assistant", "user", "assistant"]);
    expect(next.messages.at(-1)?.desktopTaskId).not.toBe(taskId);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("preserves separate failed copy turns when the user changes the target device or instruction", async () => {
    const copy = { ...input(), message: "把「D:/样品/说明.txt」复制到「D:/归档」", desktopDeviceId: randomUUID() };
    const first = await sendAssistant(actor(), copy);
    const second = await sendAssistant(actor(), { ...copy, desktopDeviceId: randomUUID(), version: first.version, requestId: randomUUID() });
    expect(second.messages).toHaveLength(2);
    const third = await sendAssistant(actor(), { ...copy, message: copy.message + "，保留原文件", version: second.version, requestId: randomUUID() });
    expect(third.messages).toHaveLength(3);
  });

  async function retainedNotepad() {
    const device = randomUUID(),
      grant = randomUUID(),
      window = randomUUID();
    await fixture.database!.query(
      "INSERT INTO assistant_desktop_devices(id,user_id,name,session_hash,token_hash,last_seen_at,engine_seen_at,native_actions,window_continuations,authorization_id) VALUES($1,7,'测试电脑','session','token',now(),now(),true,true,$2)",
      [device, grant],
    );
    const first = await sendAssistant(actor(), {
      ...input(),
      message: "在我的电脑上切换到已打开的记事本窗口",
      desktopDeviceId: device,
      autoExecution: true,
    });
    const previousId = first.messages.at(-1)?.desktopTaskId;
    await fixture.database!.query(
      "UPDATE assistant_desktop_tasks SET status='DONE',step=1,window_id=$2,window_name='记事本',application='notepad' WHERE id=$1",
      [previousId, window],
    );
    await fixture.database!.query(
      "UPDATE assistant_desktop_devices SET retained_task_id=$2 WHERE id=$1",
      [device, previousId],
    );
    return { device, window, first, previousId };
  }
  it("classifies a natural imperative once, then binds the unrevised instruction to the confirmed target", async () => {
    const { first, device, previousId } = await retainedNotepad();
    vi.mocked(fetch).mockResolvedValueOnce(provider({ intent: "type" }));
    const command = {
      ...input(first.version),
      message: "在那儿敲上「秋冬新品」",
      desktopDeviceId: device,
      autoExecution: true,
    };
    const result = await sendAssistant(actor(), command);
    const reply = result.messages.at(-1);
    expect(reply?.desktopTaskId).toEqual(expect.any(String));
    expect(
      (await sendAssistant(actor(), command)).messages.at(-1)?.desktopTaskId,
    ).toBe(reply?.desktopTaskId);
    expect(fetch).toHaveBeenCalledOnce();
    const submitted = (
      await fixture.database!.query(
        "SELECT previous_task_id,instruction,native_action FROM assistant_desktop_tasks WHERE id=$1",
        [reply?.desktopTaskId],
      )
    ).rows[0];
    expect(submitted).toEqual({
      previous_task_id: previousId,
      instruction: command.message,
      native_action: null,
    });
  });
  it("automatically binds literal text only to the preceding retained window, and replays once", async () => {
    const { first, device, window, previousId } = await retainedNotepad();
    const command = {
      ...input(first.version),
      message: "输入9999999",
      desktopDeviceId: device,
      autoExecution: true,
    };
    const result = await sendAssistant(actor(), command);
    expect(result.state).toBe("IDLE");
    expect(result.messages.at(-1)?.desktopTaskId).toEqual(expect.any(String));
    expect(
      (await sendAssistant(actor(), command)).messages.at(-1)?.desktopTaskId,
    ).toBe(result.messages.at(-1)?.desktopTaskId);
    expect(
      (
        await fixture.database!.query(
          "SELECT window_id,previous_task_id,native_action,instruction FROM assistant_desktop_tasks WHERE previous_task_id IS NOT NULL",
        )
      ).rows,
    ).toEqual([
      {
        window_id: window,
        previous_task_id: previousId,
        native_action: "type_notepad",
        instruction: command.message,
      },
    ]);
    // A second turn before the selected target actually finishes cannot take over another window.
    const pending = await sendAssistant(actor(), {
      ...input(result.version),
      message: "再输入888",
      autoExecution: true,
      desktopDeviceId: device,
    });
    expect(pending.messages.at(-1)).toMatchObject({
      text: expect.stringContaining("窗口"),
    });
    expect(pending.messages.at(-1)?.desktopTaskId).toBeUndefined();
    expect(fetch).not.toHaveBeenCalled();
  });
  it("asks for a target on an unbound action and honors explicit chat on a normally actionable request", async () => {
    const unbound = await sendAssistant(actor(), {
      ...input(),
      message: "帮我输一下999",
      autoExecution: true,
    });
    expect(unbound.messages.at(-1)?.text).toContain("哪个窗口");
    expect(fetch).not.toHaveBeenCalled();
    const ordinary = await sendAssistant(actor(), {
      ...input(unbound.version),
      message: "打开百度",
      explicitChat: true,
    });
    expect(ordinary.state).toBe("IDLE");
    const reply = ordinary.messages.at(-1);
    expect(reply?.webNavigation).toBeUndefined();
    expect(reply?.desktopTaskId).toBeUndefined();
    expect(reply?.browserTaskId).toBeUndefined();
    expect(fetch).toHaveBeenCalledOnce();
    await expect(
      sendAssistant(actor(), {
        ...input(ordinary.version),
        message: "输入1234",
        explicitChat: true,
        desktopDeviceId: randomUUID(),
      }),
    ).rejects.toThrow();
  });
  it("queues browser instructions once without opening the user's browser or starting desktop work", async () => {
    await fixture.database!.exec(
      "UPDATE personal_assistant_browser_runtime SET ready=true,heartbeat_at=now()",
    );
    const body = {
      ...input(),
      message: "打开百度并搜索服装趋势",
      browserExecution: true,
    };
    const result = await sendAssistant(actor(), body);
    expect(result.state).toBe("IDLE");
    expect(result.messages.at(-1)).toMatchObject({
      browserTaskId: expect.any(String),
    });
    expect(result.messages.at(-1).desktopTaskId).toBeUndefined();
    expect(result.messages.at(-1).webNavigation).toBeUndefined();
    expect(result.messages.at(-1).text).toContain("服务端独立浏览器");
    expect(await sendAssistant(actor(), body)).toMatchObject({
      messages: result.messages,
    });
    expect(
      (
        await fixture.database!.query(
          "SELECT user_id,instruction,status FROM personal_assistant_browser_tasks",
        )
      ).rows,
    ).toEqual([{ user_id: 7, instruction: body.message, status: "QUEUED" }]);
    expect(
      (await fixture.database!.query("SELECT * FROM assistant_desktop_tasks"))
        .rows,
    ).toEqual([]);
    expect(fetch).not.toHaveBeenCalled();
  });
  it("dispatches an automatic external web task to the browser's own model and replays the same request", async () => {
    await fixture.database!.exec(
      "UPDATE personal_assistant_browser_runtime SET ready=true,heartbeat_at=now()",
    );
    const request = {
      ...input(),
      message: "在小序独立浏览器中操作当前网页：搜索服装趋势",
      autoExecution: true,
      desktopDeviceId: randomUUID(),
      model: "chat-only/unavailable",
    };
    const result = await sendAssistant(actor(), request);
    expect(result.state).toBe("IDLE");
    expect(result.messages.at(-1)).toMatchObject({
      browserTaskId: expect.any(String),
    });
    expect(result.messages.at(-1)?.desktopTaskId).toBeUndefined();
    expect(result.messages.at(-1)?.webNavigation).toBeUndefined();
    await fixture.database!.exec(
      "UPDATE personal_assistant_browser_runtime SET ready=false",
    );
    expect((await sendAssistant(actor(), request)).messages).toEqual(
      result.messages,
    );
    expect(fetch).not.toHaveBeenCalled();
  });
  it("keeps browser failures visible and never falls back to site or desktop execution", async () => {
    const result = await sendAssistant(actor(), {
      ...input(),
      message: "打开百度",
      browserExecution: true,
    });
    expect(result.state).toBe("FAILED");
    expect(
      (
        await fixture.database!.query(
          "SELECT * FROM personal_assistant_browser_tasks",
        )
      ).rows,
    ).toEqual([]);
    expect(
      (await fixture.database!.query("SELECT * FROM assistant_desktop_tasks"))
        .rows,
    ).toEqual([]);
    expect(fetch).not.toHaveBeenCalled();
    for (const extra of [
      { desktopDeviceId: randomUUID() },
      { webSearch: true },
      { attachmentIds: [randomUUID()] },
    ]) {
      await expect(
        sendAssistant(actor(), {
          ...input(),
          browserExecution: true,
          ...extra,
        }),
      ).rejects.toThrow();
    }
    await expect(
      sendAssistant(
        actor(),
        { ...input(), browserExecution: true },
        { signal: new AbortController().signal },
      ),
    ).rejects.toThrow();
  });
  it.each(["notes.txt", "样衣核对 1126🧵.txt"])("preserves multipart filename %s and isolates the owner's content", async (name) => {
    const boundary = "xuti-test-boundary";
    const req = Readable.from([
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${name}"\r\nContent-Type: text/plain\r\n\r\nprivate notes\r\n--${boundary}--\r\n`,
      ),
    ]);
    Object.assign(req, {
      headers: { "content-type": `multipart/form-data; boundary=${boundary}` },
      is: () => true,
    });
    const file = await uploadAgentFile(actor(), req as unknown as Request);
    expect(file.name).toBe(name);
    expect((await attachmentContext(actor(), [file.id], true))[1].text).toBe(
      "private notes",
    );
    await expect(
      ownedAgentFiles(actor("8"), [file.id], true),
    ).rejects.toThrow();
    await expect(deleteAgentFile(actor("8"), file.id)).rejects.toThrow();
  });
  it("uploads HTML files for attachment context and serves downloads with sandbox CSP and attachment disposition", async () => {
    const boundary = "xuti-html-boundary";
    const html = "<!doctype html><html><body><h1>上新资料</h1><script>alert(1)</script></body></html>";
    const req = Readable.from([
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="上新参考.html"\r\nContent-Type: text/html\r\n\r\n${html}\r\n--${boundary}--\r\n`,
      ),
    ]);
    Object.assign(req, {
      headers: { "content-type": `multipart/form-data; boundary=${boundary}` },
      is: () => true,
    });
    const file = await uploadAgentFile(actor(), req as unknown as Request);
    expect(file.name).toBe("上新参考.html");
    expect(file.mime).toBe("text/html");
    expect((await attachmentContext(actor(), [file.id], true))[1].text).toBe(html);

    const headers: Record<string, string> = {};
    let sent: Buffer | undefined;
    const res = {
      set(k: string | Record<string, string>, v?: string) {
        if (typeof k === "string") headers[k] = v ?? "";
        else Object.assign(headers, k);
        return res;
      },
      end(body?: Buffer) {
        sent = body;
      },
    };
    await downloadAgentFile(
      actor(),
      file.id,
      { headers: {} } as unknown as Request,
      res as unknown as Response,
    );
    expect(headers["Content-Type"]).toBe("text/html");
    expect(headers["Content-Disposition"]).toContain("attachment;");
    expect(headers["Content-Security-Policy"]).toBe("default-src 'none'; sandbox");
    expect(headers["X-Content-Type-Options"]).toBe("nosniff");
    expect(sent?.toString("utf8")).toBe(html);
  });
  it.each(["周报", "周报.docx"])(
    "deduplicates creation tasks and produces a private Word artifact without repeating the extension: %s",
    async (title) => {
      const requestId = randomUUID(),
        callId = randomUUID();
      const body = {
        title,
        format: "docx",
        sections: [{ heading: "进度", text: "完成商品资料整理", rows: [] }],
      };
      const first = await queueAgentJob(
        actor(),
        "create_document",
        JSON.stringify(body),
        requestId,
        callId,
        [],
      );
      const duplicate = await queueAgentJob(
        actor(),
        "create_document",
        JSON.stringify(body),
        requestId,
        callId,
        [],
      );
      expect(first.id).toBe(duplicate.id);
      expect(await listAgentJobs(actor("8"))).toEqual([]);
      await fixture.database!.query(
        "UPDATE personal_assistant_jobs SET status='RUNNING',lease_id=$1 WHERE id=$2",
        [randomUUID(), first.id],
      );
      const job = (
        await fixture.database!.query("SELECT * FROM personal_assistant_jobs")
      ).rows[0];
      const outputs = await runAgentJob(
        actor(),
        job as Row,
        async () => {},
        AbortSignal.timeout(10000),
      );
      const file = (await ownedAgentFiles(actor(), outputs, true))[0];
      expect(file.name).toBe("周报.docx");
      expect(Buffer.from(file.content).subarray(0, 2).toString()).toBe("PK");
      expect(file.extracted_text).toContain("完成商品资料整理");
      expect(calls).toHaveLength(0);
    },
  );
  it("only lets the model use explicitly attached files, and keeps a task even if final prose fails", async () => {
    const file = await saveAgentFile(
      actor(),
      "private.txt",
      "text/plain",
      Buffer.from("私有内容"),
      "upload",
      "私有内容",
    );
    await expect(
      queueAgentJob(
        actor(),
        "edit_video",
        JSON.stringify({
          title: "clip",
          clips: [{ fileId: file.id, start: 0, end: 1 }],
          aspectRatio: "original",
          mute: false,
        }),
        randomUUID(),
        "call",
        [],
      ),
    ).rejects.toThrow();
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce(
          toolReply("create_document", {
            title: "工作记录",
            format: "txt",
            sections: [{ heading: "", text: "工作完成", rows: [] }],
          }),
        )
        .mockResolvedValueOnce(
          provider({ text: "", schedules: [], tools: [] }),
        ),
    );
    const response = await sendAssistant(actor(), input());
    expect(response.state).toBe("FAILED");
    expect(await listAgentJobs(actor())).toHaveLength(1);
  });
  it("hides historic provider identities while preserving private execution metadata", async () => {
    expect(
      assistantPublicText(
        "GPT 语音 · openai/gpt-6.1-sol · DeepSeek · OpenRouter",
      ),
    ).not.toMatch(/gpt|deepseek|openrouter|openai/i);
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        provider({
          text: "使用 GPT 语音，可通过 OpenRouter 回复。",
          schedules: [],
          tools: [],
        }),
      ),
    );
    const response = await sendAssistant(actor(), input());
    expect(JSON.stringify(response)).not.toMatch(/gpt|openrouter|openai/i);
  });
  it("worker claims a queued task, persists a real artifact, and does not retry interrupted work", async () => {
    const input = {
      title: "工作器验收",
      format: "txt",
      sections: [{ heading: "测试", text: "结果来自后台任务", rows: [] }],
    };
    const queued = await queueAgentJob(
      actor(),
      "create_document",
      JSON.stringify(input),
      randomUUID(),
      "worker-test",
      [],
    );
    await pollAssistantJobs(AbortSignal.timeout(10000));
    const [job] = await listAgentJobs(actor());
    expect(job).toMatchObject({ id: queued.id, status: "DONE", progress: 100 });
    expect(job.files).toHaveLength(1);
    await fixture.database!.exec(
      "UPDATE personal_assistant_jobs SET status='RUNNING',heartbeat_at=now()-interval '5 minutes'",
    );
    await pollAssistantJobs(AbortSignal.timeout(10000));
    expect((await listAgentJobs(actor()))[0].status).toBe("FAILED");
    expect(
      (await fixture.database!.query("SELECT id FROM personal_assistant_files"))
        .rows,
    ).toHaveLength(1);
  });
  it("keeps the document lane available while one video is running and another waits", async () => {
    const videos = [randomUUID(), randomUUID()];
    for (const [index, id] of videos.entries())
      await fixture.database!.query(
        "INSERT INTO personal_assistant_jobs(id,user_id,request_id,call_id,kind,title,input,created_at) VALUES($1,7,$2,$3,'video','测试视频',$4::jsonb,now()-($5::text || ' minutes')::interval)",
        [id, randomUUID(), randomUUID(), JSON.stringify({ generation: true, title: "测试视频" }), 2 - index],
      );
    const document = await queueAgentJob(actor(), "create_document", JSON.stringify({
      title: "可并行的文档", format: "txt", sections: [{ heading: "测试", text: "文档处理独立执行", rows: [] }],
    }), randomUUID(), "parallel-document", []);
    const generate = vi.spyOn(teamVideo, "generateTeamVideo").mockImplementation(async (_c, _job, _progress, signal) => {
      signal.throwIfAborted();
      return new Promise<Buffer>((_resolve, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));
    });
    const stop = startAssistantJobs();
    try {
      await vi.waitFor(async () => {
        const jobs = await listAgentJobs(actor());
        expect(jobs.find(job => job.id === document.id)).toMatchObject({ status: "DONE" });
        expect(jobs.find(job => job.id === videos[0])).toMatchObject({ status: "RUNNING" });
        expect(jobs.find(job => job.id === videos[1])).toMatchObject({ status: "QUEUED" });
        expect(generate).toHaveBeenCalledTimes(1);
      }, { timeout: 2_500 });
    } finally {
      await stop();
      generate.mockRestore();
    }
  });
  it("rechecks the job owner before executing and never treats failed image requests as success", async () => {
    await queueAgentJob(
      actor(),
      "create_document",
      JSON.stringify({
        title: "已停用",
        format: "txt",
        sections: [{ heading: "", text: "不能生成", rows: [] }],
      }),
      randomUUID(),
      "owner-test",
      [],
    );
    await fixture.database!.exec(
      "UPDATE users SET status='DISABLED' WHERE id=7",
    );
    await pollAssistantJobs(AbortSignal.timeout(10000));
    expect((await listAgentJobs(actor()))[0]).toMatchObject({
      status: "FAILED",
      files: [],
    });
    await fixture.database!.exec(
      "UPDATE agentai_settings SET enabled=true,api_key_encrypted='agentai-key',verified_at=now(),catalog_at=now(),updated_at=now() WHERE id=1",
    );
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response("", { status: 402 })),
    );
    const imageJob = {
      id: randomUUID(),
      lease_id: randomUUID(),
      kind: "image",
      input: {
        model: "gpt-image-2.6-sunburst",
        title: "生成图",
        prompt: "蓝色格子",
        referenceIds: [],
        aspectRatio: "1:1",
      },
    };
    await expect(
      runAgentJob(
        actor(),
        imageJob,
        async () => {},
        AbortSignal.timeout(10000),
      ),
    ).rejects.toThrow("HTTP 402");
    await fixture.database!.query(
      "INSERT INTO personal_assistant_jobs(id,user_id,request_id,call_id,kind,title,input,status,lease_id) VALUES($1,7,$2,'image-result','image','生成图',$3::jsonb,'RUNNING',$4)",
      [
        imageJob.id,
        randomUUID(),
        JSON.stringify(imageJob.input),
        imageJob.lease_id,
      ],
    );
    const png = await sharp({
      create: { width: 16, height: 16, channels: 3, background: "#435EE5" },
    })
      .png()
      .toBuffer();
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string | URL) => {
        const u = String(url);
        if (u.includes("/model-runtime/invoke")) {
          return new Response(JSON.stringify({ task_id: "img-task-1" }), {
            status: 200,
          });
        }
        if (u.includes("/v1/tasks/img-task-1")) {
          return new Response(
            JSON.stringify({
              is_final: true,
              status: "completed",
              output_url: "https://cdn.agentai.test/out.png",
            }),
            { status: 200 },
          );
        }
        return new Response(new Uint8Array(png), { status: 200 });
      }),
    );
    const [id] = await runAgentJob(
      actor(),
      imageJob,
      async () => {},
      AbortSignal.timeout(10000),
    );
    const [image] = await ownedAgentFiles(actor(), [id], true);
    expect(image.mime).toBe("image/png");
    expect(image.content).toEqual(new Uint8Array(png));
    await fixture.database!.exec(
      "UPDATE agentai_settings SET enabled=false,api_key_encrypted=NULL,verified_at=NULL WHERE id=1",
    );
  });
});
describe("assistant business tools and private memory", () => {
  async function computerCall() {
    const deviceId = randomUUID();
    await fixture.database!.query(
      "INSERT INTO assistant_desktop_devices(id,user_id,name,session_hash,token_hash,last_seen_at) VALUES($1,7,'语音电脑','session','token',now())",
      [deviceId],
    );
    await fixture.database!.exec(
      "UPDATE assistant_realtime_settings SET provider='qwen',enabled=true,qwen_api_key_encrypted='test',qwen_verified_at=now(),qwen_workspace_id='workspace-1',qwen_free_only_confirmed=true",
    );
    vi.mocked(fetch).mockResolvedValueOnce(
      new Response("v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n", {
        status: 201,
      }),
    );
    const session = await startRealtime(actor(), {
      id: randomUUID(),
      sdp: "v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=sendrecv\r\n",
      desktopDeviceId: deviceId,
      includePersonalContext: true,
      includeMemory: true,
    });
    expect(session.transport).toBe("webrtc");
    // The remaining assertions concern business/desktop calls, after SDP setup.
    vi.mocked(fetch).mockClear();
    return { deviceId, sessionId: session.id };
  }
  it("takes a realtime computer instruction through the real queue, screenshot plan, click acknowledgement and completion", async () => {
    const { deviceId, sessionId } = await computerCall();
    const request = {
      tool: "desktop_request",
      callId: "click_edit",
      request: "点击记事本的编辑菜单",
    };
    const result = await runRealtimeTool(actor(), sessionId, request);
    expect(result.desktopTaskId).toBeTruthy();
    expect(result.text).toContain("电脑任务已提交，等待所选电脑执行");
    expect(await runRealtimeTool(actor(), sessionId, request)).toEqual(result);
    const tasks = (
      await fixture.database!.query<Row>(
        "SELECT * FROM assistant_desktop_tasks",
      )
    ).rows;
    expect(tasks).toHaveLength(1);
    expect(tasks[0]).toMatchObject({
      device_id: deviceId,
      instruction: request.request,
      status: "WAITING",
    });
    expect(fetch).not.toHaveBeenCalled();
    const taskId = result.desktopTaskId!;
    const observation = {
      requestId: randomUUID(),
      image: (
        await sharp({
          create: { width: 400, height: 400, channels: 3, background: "white" },
        })
          .png()
          .toBuffer()
      ).toString("base64"),
      width: 400,
      height: 400,
      window: "笔记",
      application: "notepad",
      controls: "MenuItem: 编辑",
    };
    expect(
      (await planDesktop(actor(), deviceId, taskId, observation)).command,
    ).toBeNull();
    await desktopControl(
      actor(),
      taskId,
      { action: "allow", window: "笔记", application: "notepad" },
      deviceId,
    );
    vi.mocked(fetch).mockResolvedValueOnce(
      provider({
        kind: "click",
        x: 250,
        y: 100,
        button: "left",
        description: "点击编辑菜单",
      }),
    );
    const plan = await planDesktop(actor(), deviceId, taskId, observation);
    expect(plan.command?.action).toMatchObject({
      kind: "click",
      x: 250,
      y: 100,
    });
    const sent = JSON.parse(vi.mocked(fetch).mock.calls[0][1]!.body as string);
    expect(JSON.parse(sent.messages[1].content[0].text)).toMatchObject({
      instruction: request.request,
      controls: observation.controls,
    });
    expect(sent.messages[1].content[1].image_url.url).toMatch(
      /^data:image\/jpeg;base64,/,
    );
    expect(JSON.stringify(sent)).not.toMatch(/personalContext|memories|评审/);
    expect(
      (
        await permitDesktop(actor(), deviceId, taskId, {
          commandId: plan.command!.id,
        })
      ).allowed,
    ).toBe(true);
    const clicked = await acknowledgeDesktop(actor(), deviceId, taskId, {
      commandId: plan.command!.id,
      outcome: "ok",
      note: "点击已执行",
    });
    expect(clicked.status).toBe("RUNNING");
    expect(clicked.step).toBe(1);
    vi.mocked(fetch).mockResolvedValueOnce(
      provider({ kind: "done", description: "已看到编辑菜单展开" }),
    );
    const completed = await planDesktop(actor(), deviceId, taskId, {
      ...observation,
      requestId: randomUUID(),
      controls: "Menu: 编辑（已展开）",
    });
    expect(completed.task.status).toBe("DONE");
    expect(completed.command).toBeNull();
  });
  it("rechecks device revocation before queuing a realtime computer task", async () => {
    const { deviceId, sessionId } = await computerCall();
    await fixture.database!.query(
      "UPDATE assistant_desktop_devices SET revoked_at=now() WHERE id=$1",
      [deviceId],
    );
    const result = await runRealtimeTool(actor(), sessionId, {
      tool: "desktop_request",
      callId: "revoked",
      request: "点击编辑菜单",
    });
    expect(result.desktopTaskId).toBeUndefined();
    expect(
      (await fixture.database!.query("SELECT id FROM assistant_desktop_tasks"))
        .rows,
    ).toHaveLength(0);
    expect(fetch).not.toHaveBeenCalled();
  });
  it.each([
    "返回到我的工作台",
    "回到工作台",
    "打开我的工作台",
    "小序，请帮我返回工作台",
  ])(
    "navigates home for %s without a model or computer task",
    async (message) => {
      const response = await sendAssistant(
        actor(),
        { ...input(), message },
        { signal: new AbortController().signal },
      );
      expect(response.messages.at(-1)).toMatchObject({
        navigation: "workspace",
        text: "正在为你打开我的工作台。",
      });
      expect(fetch).not.toHaveBeenCalled();
      for (const text of [
        "不要返回工作台",
        "如何返回工作台",
        "能返回工作台吗",
        "返回工作台并更新罗盘数据",
        "返回工作台？",
      ])
        expect(parseVoiceCommand(text)).toBeUndefined();
    },
  );
  it("routes a selected computer task to a consent-gated queue without calling the model or attaching private context", async () => {
    const deviceId = randomUUID();
    await fixture.database!.query(
      "INSERT INTO assistant_desktop_devices(id,user_id,name,session_hash,token_hash,last_seen_at) VALUES($1,7,'测试电脑','session','token',now())",
      [deviceId],
    );
    const request = {
      ...input(),
      message: "整理已打开的记事本内容",
      desktopDeviceId: deviceId,
      includePersonalContext: true,
      includeMemory: true,
    };
    const answer = await sendAssistant(actor(), request);
    const reply = answer.messages.at(-1)!;
    expect(reply.desktopTaskId).toBeTruthy();
    expect(reply.navigation).toBeUndefined();
    expect(reply.responseModel).toBeUndefined();
    expect(fetch).not.toHaveBeenCalled();
    const tasks = (
      await fixture.database!.query<Row>(
        "SELECT * FROM assistant_desktop_tasks",
      )
    ).rows;
    expect(tasks).toHaveLength(1);
    expect(tasks[0].status).toBe("WAITING");
    expect(tasks[0].instruction).toBe(request.message);
    expect(tasks[0].history).toEqual([]);
    await sendAssistant(actor(), request);
    expect(
      (await fixture.database!.query("SELECT id FROM assistant_desktop_tasks"))
        .rows,
    ).toHaveLength(1);
    await expect(
      sendAssistant(actor(), {
        ...input(answer.version),
        desktopDeviceId: deviceId,
        webSearch: true,
      }),
    ).rejects.toThrow();
  });
  it.each([true, false])("routes numbered desktop directories to the Windows batch receiver (automatic %s)", async automatic => {
    const deviceId = randomUUID();
    const authorization = randomUUID();
    await fixture.database!.exec("UPDATE runware_settings SET enabled=false, verified_at=NULL");
    await fixture.database!.query(
      `INSERT INTO assistant_desktop_devices(id,user_id,name,session_hash,token_hash,last_seen_at,engine_seen_at,native_actions,authorization_id,folder_creation)
       VALUES($1,7,'样品室','s','t',now(),now(),true,$2,true)`, [deviceId, authorization],
    );
    const message = '在我的电脑桌面新建文件夹"测试自动化999"，并在文件内新建10个文件夹，命名规则按"XUTI-01......XUTI-n"';
    const body = { ...input(), message, model: "unavailable/model", desktopDeviceId: deviceId, ...(automatic ? { autoExecution: true } : {}) };
    const reply = await sendAssistant(actor(), body);
    const taskId = reply.messages.at(-1)?.desktopTaskId;
    expect(taskId).toEqual(expect.any(String));
    expect((await fixture.database!.query(
      "SELECT id,device_id,authorization_id,native_action,model_ref FROM assistant_desktop_tasks",
    )).rows).toEqual([{ id: taskId, device_id: deviceId, authorization_id: authorization, native_action: "create_desktop_folders", model_ref: null }]);
    expect(fetch).not.toHaveBeenCalled();
  });
  const noteInstruction = "在每个子文件夹内新建一个记事本，命名按文件夹名命名";
  const attachmentInstruction = '把这张图复制到桌面 “测试自动化9999” 下的100个子文件夹（XUTI-01 至 XUTI-100），每个文件夹一份，保留图片原名，不要新建文件夹。';
  const attachmentCapabilities = { nativeActions:true, folderCreation:true, folderAttachment:true };
  async function attachmentDevice() {
    const deviceId = randomUUID(), authorizationId = randomUUID();
    await fixture.database!.query(`INSERT INTO assistant_desktop_devices
      (id,user_id,name,session_hash,token_hash,last_seen_at,engine_seen_at,native_actions,authorization_id,folder_creation,folder_attachment)
      VALUES($1,7,'样品室','s','t',now(),now(),true,$2,true,true)`, [deviceId,authorizationId]);
    return {deviceId,authorizationId};
  }
  it.each([true,false])("delivers only the selected real attachment on the active paired attempt (automatic %s)", async automatic => {
    const { deviceId, authorizationId } = await attachmentDevice(), c = actor();
    const bytes = await sharp({create:{width:4,height:3,channels:3,background:"blue"}}).png().toBuffer();
    const file = await saveAgentFile(c, "样衣核对图.png", "image/png", bytes, automatic ? "upload" : "generated");
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    const request = { ...input(), message:attachmentInstruction, desktopDeviceId:deviceId, attachmentIds:[file.id],
      ...(automatic ? { autoExecution:true } : {}) };
    const reply = await sendAssistant(c, request);
    const taskId = reply.messages.at(-1)?.desktopTaskId;
    assert.isString(taskId);
    expect(reply.messages.at(-2)?.attachments).toMatchObject([{id:file.id,name:file.name}]);
    expect((await sendAssistant(c,request)).messages.at(-1)?.desktopTaskId).toBe(taskId);
    const poll = async () => (await pollDesktop(c,deviceId,false,attachmentCapabilities)).task!;
    expect((await pollDesktop(c,deviceId,false,{nativeActions:true,folderCreation:true})).task).toBeNull();
    const delivery = await poll();
    expect(delivery).toMatchObject({nativeAction:"copy_folder_attachment",folderSteps:["copy_attachment","verify"],
      folderAttachment:{name:file.name,bytes:bytes.length,sha256},folderCreation:{parentName:"测试自动化9999"}});
    expect(delivery.folderCreation?.folderNames).toHaveLength(100);
    const first = { authorizationId, attemptId: delivery.folderCreationAttemptId };
    await expect(downloadFolderAttachment(c, deviceId, taskId, first)).rejects.toThrow();
    await controlFolderCreation(c,deviceId,taskId,{action:"start",...first});
    expect(await downloadFolderAttachment(c,deviceId,taskId,first)).toEqual(bytes);
    await expect(downloadFolderAttachment(actor("8"),deviceId,taskId,first)).rejects.toThrow();
    await expect(downloadFolderAttachment(c,randomUUID(),taskId,first)).rejects.toThrow();
    await expect(downloadFolderAttachment(c,deviceId,taskId,{...first,authorizationId:randomUUID()})).rejects.toThrow();
    await expect(deleteAgentFile(c,file.id)).rejects.toThrow();
    await desktopControl(c,taskId,{action:"pause"});
    await expect(downloadFolderAttachment(c,deviceId,taskId,first)).rejects.toThrow();
    await expect(deleteAgentFile(c,file.id)).rejects.toThrow();
    await desktopControl(c,taskId,{action:"resume"});
    const next = { authorizationId, attemptId:(await poll()).folderCreationAttemptId };
    await controlFolderCreation(c,deviceId,taskId,{action:"start",...next});
    await expect(downloadFolderAttachment(c,deviceId,taskId,first)).rejects.toThrow();
    expect(await downloadFolderAttachment(c,deviceId,taskId,next)).toEqual(bytes);
    const complete = {action:"complete",...next,verifiedCount:100,sha256};
    await expect(controlFolderCreation(c,deviceId,taskId,{...complete,sha256:"0".repeat(64)})).rejects.toThrow();
    await expect(controlFolderCreation(c,deviceId,taskId,{...complete,verifiedCount:99})).rejects.toThrow();
    const done = await controlFolderCreation(c,deviceId,taskId,complete);
    expect(done).toMatchObject({status:"DONE",confirmedSteps:1,recentSteps:[{action:"copy_attachment",result:"ok"}]});
    await expect(downloadFolderAttachment(c,deviceId,taskId,next)).rejects.toThrow();
    expect(await controlFolderCreation(c,deviceId,taskId,complete)).toEqual(done);
    expect(await deleteAgentFile(c,file.id)).toEqual({deleted:true});
    expect(fetch).not.toHaveBeenCalled();
  });
  const compoundImages = '在我的电脑桌面新建父文件夹“测试自动化666”，并在文件内新建100个子文件夹，命名规则按“XUTI-01……XUTI-n”，然后把这些图片复制进每一个子文件夹';
  const existingAttachments = '把这些附件复制到桌面“样品”下的子文件夹（春款、夏款、秋款），每个文件夹一份';
  const manifestCapabilities = {...attachmentCapabilities, folderAttachments:true};
  it.each([true, false])("binds the whole selected manifest, enforces the device claim and proves each original digest (automatic %s)", async automatic => {
    const c = actor(), {deviceId, authorizationId} = await attachmentDevice();
    await pollDesktop(c, deviceId, false, manifestCapabilities);
    const files = await Promise.all(["5.jpeg", automatic ? "4.jpeg" : "布料.txt"].map(async (name, index) => {
      const content = Buffer.from("sample-" + index);
      const file = await saveAgentFile(c, name, name.endsWith("jpeg") ? "image/jpeg" : "text/plain", content, "upload");
      return {...file, content, sha256:createHash("sha256").update(content).digest("hex")};
    }));
    const folderCount = automatic ? 100 : 3;
    const request = {...input(), message:automatic ? compoundImages : existingAttachments, desktopDeviceId:deviceId,
      attachmentIds:files.map(file => file.id), ...(automatic ? {autoExecution:true} : {})};
    const reply = await sendAssistant(c, request);
    const id = reply.messages.at(-1)?.desktopTaskId;
    assert.isString(id);
    expect(reply.messages.at(-2)?.attachments?.map((file:{id:string}) => file.id)).toEqual(request.attachmentIds);
    expect((await sendAssistant(c, request)).messages.at(-1)?.desktopTaskId).toBe(id);
    const queue = (ids:string[]) => queueDesktopTask(c,{deviceId,requestId:request.requestId,instruction:request.message,attachmentIds:ids});
    await expect(queue([...request.attachmentIds].reverse())).rejects.toMatchObject({response:{error:{message:expect.stringContaining("任务标识")}}});
    const view = await queue(request.attachmentIds);
    expect(view.folderCreation?.folderNames).toHaveLength(folderCount);
    expect(view.folderAttachments?.map(file => file.id)).toEqual(request.attachmentIds);
    expect((await pollDesktop(c,deviceId,false,attachmentCapabilities)).task).toBeNull();
    const poll = async () => (await pollDesktop(c,deviceId,false,manifestCapabilities)).task!;
    const delivery = await poll();
    expect(delivery.nativeAction).toBe("create_folders_with_attachments");
    expect(delivery.folderSteps).toEqual(["ensure_directories","copy_attachments","verify"]);
    const first = {authorizationId, attemptId:delivery.folderCreationAttemptId};
    await expect(downloadFolderAttachment(c, deviceId,id,{...first,fileId:files[0].id})).rejects.toThrow();
    await controlFolderCreation(c,deviceId,id,{action:"start",...first});
    for (const file of files) {
      expect(await downloadFolderAttachment(c,deviceId,id,{...first,fileId:file.id})).toEqual(file.content);
      await expect(deleteAgentFile(c,file.id)).rejects.toMatchObject({response:{error:{message:expect.stringContaining("仍被任务使用")}}});
    }
    for (const query of [first, {...first, fileId:randomUUID()}, {...first, authorizationId:randomUUID(),fileId:files[1].id}])
      await expect(downloadFolderAttachment(c,deviceId,id,query)).rejects.toThrow();
    await expect(downloadFolderAttachment(actor("8"),deviceId,id,{...first,fileId:files[1].id})).rejects.toThrow();
    await desktopControl(c,id,{action:"pause"});
    await expect(deleteAgentFile(c,files[1].id)).rejects.toMatchObject({response:{error:{message:expect.stringContaining("仍被任务使用")}}});
    await expect(downloadFolderAttachment(c,deviceId,id,{...first,fileId:files[0].id})).rejects.toThrow();
    await desktopControl(c,id,{action:"resume"});
    const next = {authorizationId, attemptId:(await poll()).folderCreationAttemptId};
    await controlFolderCreation(c,deviceId,id,{action:"start",...next});
    await expect(downloadFolderAttachment(c,deviceId,id,{...first,fileId:files[0].id})).rejects.toThrow();
    const hashes = files.map(file => file.sha256);
    const complete = {action:"complete",...next,verifiedCount:folderCount,sha256s:hashes};
    for (const invalid of [{...complete,sha256s:undefined}, {...complete,sha256s:hashes.slice(1)}, {...complete,sha256s:[...hashes].reverse()},
      {...complete,sha256:hashes[0]}, {...complete,verifiedCount:1}])
      await expect(controlFolderCreation(c,deviceId,id,invalid)).rejects.toThrow();
    const done = await controlFolderCreation(c,deviceId,id,complete);
    expect(done).toMatchObject({status:"DONE",confirmedSteps:1,recentSteps:[{action:"copy_attachments",result:"ok"}]});
    expect(await controlFolderCreation(c,deviceId,id,complete)).toEqual(done);
    await expect(downloadFolderAttachment(c,deviceId,id,{...next,fileId:files[1].id})).rejects.toThrow();
    if (automatic) {
      const followup = await sendAssistant(c, {...input(reply.version),message:"把这些附件复制到刚才建好的每个子目录",
        autoExecution:true,desktopDeviceId:deviceId,attachmentIds:[files[1].id]});
      const followId = followup.messages.at(-1)?.desktopTaskId;
      assert.isString(followId);
      const row = (await fixture.database!.query("SELECT native_action,folder_source_task_id,folder_creation FROM assistant_desktop_tasks WHERE id=$1", [followId])).rows[0];
      expect(row).toMatchObject({native_action:"create_folders_with_attachments",folder_source_task_id:id,folder_creation:delivery.folderCreation});
      // Older servers issued relative targets as copy-only. Resume keeps the same verified source and folders.
      await fixture.database!.query(`UPDATE assistant_desktop_tasks SET native_action='copy_folder_attachments',
        folder_steps='["copy_attachments","verify"]'::jsonb WHERE id=$1`, [followId]);
      const legacy = (await poll()).folderCreationAttemptId;
      await controlFolderCreation(c,deviceId,followId,{action:"start",authorizationId,attemptId:legacy});
      await desktopControl(c,followId,{action:"handoff",startupFailure:true,attemptId:legacy,
        note:"无法核对目录 测试自动化666（Windows 3）。"},deviceId);
      const repaired = await desktopControl(c,followId,{action:"resume"});
      expect(repaired).toMatchObject({id:followId,nativeAction:"create_folders_with_attachments",
        folderAttachments:[{id:files[1].id}],folderCreation:delivery.folderCreation});
      expect((await fixture.database!.query("SELECT folder_source_task_id FROM assistant_desktop_tasks WHERE id=$1", [followId])).rows)
        .toEqual([{folder_source_task_id:id}]);
      await desktopControl(c,followId,{action:"stop"});
    }
    for (const file of files) expect(await deleteAgentFile(c,file.id)).toEqual({deleted:true});
    expect(fetch).not.toHaveBeenCalled();
  });
  it.each([1,2])("repairs a legacy copy-only card with %i bound files only after an explicit missing-directory handoff and resume", async count => {
    const c = actor(), {deviceId, authorizationId} = await attachmentDevice();
    await pollDesktop(c, deviceId, false, manifestCapabilities);
    const files = await Promise.all(Array.from({length:count}, (_,i) =>
      saveAgentFile(c, "附件"+i+".txt","text/plain",Buffer.from("test"+i),"upload")));
    const request = {deviceId,requestId:randomUUID(),attachmentIds:files.map(f => f.id), instruction:existingAttachments};
    const strict = request.instruction + "，不要新建文件夹。";
    const original = await queueDesktopTask(c,{...request,instruction:strict});
    const copyAction = count === 1 ? "copy_folder_attachment" : "copy_folder_attachments";
    expect(original.nativeAction).toBe(copyAction);
    // Pre-126 tasks used copy-only even without a restriction. Preserve their original payload and immutable file bindings.
    await fixture.database!.query("UPDATE assistant_desktop_tasks SET instruction=$2 WHERE id=$1",[original.id,request.instruction]);
    expect((await queueDesktopTask(c,request)).id).toBe(original.id);
    const poll = () => pollDesktop(c,deviceId,false,manifestCapabilities);
    const attemptId = (await poll()).task!.folderCreationAttemptId;
    const claim = {authorizationId, attemptId};
    await controlFolderCreation(c, deviceId, original.id, {action:"start", ...claim});
    const missing = "无法核对目录 春款（Windows 2）。";
    const handoff = await desktopControl(c,original.id,{action:"handoff",startupFailure:true,attemptId,note:missing},deviceId);
    expect(handoff).toMatchObject({status:"NEEDS_USER",nativeAction:copyAction,stage:missing});
    await expect(downloadFolderAttachment(c,deviceId,original.id,count === 1 ? claim : {...claim,fileId:files[0].id})).rejects.toThrow();
    await expect(deleteAgentFile(c,files[0].id)).rejects.toThrow();
    await fixture.database!.query("UPDATE assistant_desktop_devices SET authorization_id=$2 WHERE id=$1", [deviceId,randomUUID()]);
    await expect(desktopControl(c,original.id,{action:"resume"})).rejects.toThrow();
    await fixture.database!.query("UPDATE assistant_desktop_devices SET authorization_id=$2 WHERE id=$1", [deviceId,authorizationId]);
    const restored = await desktopControl(c, original.id,{action:"resume"});
    expect(restored).toMatchObject({id:original.id,status:"WAITING",nativeAction:"create_folders_with_attachments",
      folderCreation:original.folderCreation,folderSteps:["ensure_directories","copy_attachments","verify"]});
    expect(restored.folderAttachments?.map(f => f.id)).toEqual(request.attachmentIds);
    expect(await queueDesktopTask(c,request)).toMatchObject({id:original.id,nativeAction:restored.nativeAction});
    await expect(controlFolderCreation(c,deviceId,original.id,{action:"start",...claim})).rejects.toThrow();
    expect((await pollDesktop(c,deviceId,false,attachmentCapabilities)).task).toBeNull();
    const current = (await poll()).task!;
    expect(current.folderCreationAttemptId).not.toBe(attemptId);
    const next = {authorizationId,attemptId:current.folderCreationAttemptId};
    await controlFolderCreation(c,deviceId,current.id,{action:"start",...next});
    for (const [i,f] of files.entries())
      expect(await downloadFolderAttachment(c,deviceId,current.id,{...next,fileId:f.id})).toEqual(Buffer.from("test"+i));
    await expect(controlFolderCreation(c,deviceId,current.id,{action:"complete",...claim,verifiedCount:3,
      sha256s:current.folderAttachments!.map(f => f.sha256)})).rejects.toThrow();
    const done = await controlFolderCreation(c,deviceId,current.id,{action:"complete",...next,verifiedCount:3,
      sha256s:current.folderAttachments!.map(f => f.sha256)});
    expect(done.stage).toContain(String(3*count)+" 份副本");
  });
  it.each([
    [true,"无法核对目录 春款（Windows 2）。"],
    [false,"无法核对目录 别的目录（Windows 2）。"],
    [false,"无法核对目录 春款（Windows 5）。"],
    [false,"有同名文件的内容与附件不同，请核对已有文件。"],
  ] as const)("preserves the original copy scope on resume when restricted=%s, reason=%s", async (restricted,reason) => {
    const c = actor(), {deviceId,authorizationId} = await attachmentDevice();
    await pollDesktop(c,deviceId,false,manifestCapabilities);
    const file = await saveAgentFile(c,"样品.txt","text/plain",Buffer.from("unchanged"),"upload");
    const strict = existingAttachments+"，不要新建文件夹";
    const original = await queueDesktopTask(c,{deviceId,requestId:randomUUID(),attachmentIds:[file.id],instruction:strict});
    if (!restricted) await fixture.database!.query("UPDATE assistant_desktop_tasks SET instruction=$2 WHERE id=$1",[original.id,existingAttachments]);
    const attemptId=(await pollDesktop(c,deviceId,false,manifestCapabilities)).task!.folderCreationAttemptId;
    await controlFolderCreation(c,deviceId,original.id,{action:"start",authorizationId,attemptId});
    await desktopControl(c,original.id,{action:"handoff",startupFailure:true,attemptId,note:reason},deviceId);
    expect(await desktopControl(c,original.id,{action:"resume"})).toMatchObject({
      status:"WAITING",nativeAction:"copy_folder_attachment",folderAttachment:original.folderAttachment,folderSteps:["copy_attachment","verify"]});
  });
  it("explains wrong selection, invalid scopes, duplicate Windows names and older receivers before dispatch", async () => {
    const c = actor(), {deviceId} = await attachmentDevice();
    const text = async (name:string, owner=c) => saveAgentFile(owner,name,"text/plain",Buffer.from("note"),"upload");
    const files = await Promise.all([text("Sample.txt"),text("sample.TXT"),text("foreign.txt",actor("8"))]);
    const send = (message:string, ids:string[]) => sendAssistant(c,{...input(),autoExecution:true,desktopDeviceId:deviceId,message,attachmentIds:ids});
    await expect(send(existingAttachments,[files[0].id])).rejects.toMatchObject({response:{error:{message:expect.stringContaining("更新")}}});
    await pollDesktop(c,deviceId,false,manifestCapabilities);
    await expect(send(compoundImages,[files[0].id])).rejects.toMatchObject({response:{error:{message:expect.stringContaining("图片")}}});
    await expect(send(existingAttachments.replace("这些附件","这两份附件"),[files[0].id])).rejects.toMatchObject({response:{error:{message:expect.stringMatching(/2 份文件.*1 份/)}}});
    await expect(send(existingAttachments,[files[0].id,files[1].id])).rejects.toMatchObject({response:{error:{message:expect.stringMatching(/sample.TXT.*同名/i)}}});
    await expect(send(existingAttachments,[files[0].id,files[0].id])).rejects.toMatchObject({response:{error:{message:expect.stringContaining("重复")}}});
    await expect(send(existingAttachments,[files[0].id,files[2].id])).rejects.toMatchObject({response:{error:{message:expect.stringContaining("当前账号")}}});
    await expect(send("把这些附件复制到刚才建好的每个子目录，缺少的跳过",[files[0].id]))
      .rejects.toMatchObject({response:{error:{code:"INVALID_FOLDER_ATTACHMENT",message:expect.stringContaining("跳过")}}});
    await expect(send(compoundImages+"，再打开图片",[files[0].id])).rejects.toMatchObject({response:{error:{message:expect.stringContaining("子文件夹")}}});
    expect((await fixture.database!.query("SELECT * FROM assistant_desktop_tasks")).rows).toHaveLength(0);
    expect((await readAssistant(c)).version).toBe(0);
    expect(fetch).not.toHaveBeenCalled();
  });
  it("refuses missing, foreign or ambiguous files and malformed targets without queuing foreground work", async () => {
    const { deviceId } = await attachmentDevice(), c = actor();
    const own = await saveAgentFile(c,"样品.txt","text/plain",Buffer.from("ok"),"upload");
    const other = await saveAgentFile(actor("8"),"样品.txt","text/plain",Buffer.from("other"),"upload");
    const queue = (message:string, ids:string[]) => queueDesktopTask(c,{deviceId,requestId:randomUUID(),instruction:message,attachmentIds:ids});
    await expect(queue(attachmentInstruction,[])).rejects.toThrow();
    await expect(queue(attachmentInstruction,[own.id,other.id])).rejects.toThrow();
    await expect(queue(attachmentInstruction,[own.id])).rejects.toThrow();
    const textRequest = attachmentInstruction.replace("这张图","这个附件").replace("图片原名","附件原名");
    await expect(queue(textRequest,[other.id])).rejects.toThrow();
    await expect(queue(textRequest.replace("XUTI-100","XUTI-99"),[own.id])).rejects.toThrow();
    expect((await fixture.database!.query("SELECT id FROM assistant_desktop_tasks")).rows).toHaveLength(0);
    const task = await queue(textRequest,[own.id]);
    await desktopControl(c,task.id,{action:"stop"});
    expect(await deleteAgentFile(c,own.id)).toEqual({deleted:true});
    expect(fetch).not.toHaveBeenCalled();
  });
  it("keeps an image analysis request with automatic routing in ordinary chat", async () => {
    const bytes = await sharp({create:{width:4,height:3,channels:3,background:"green"}}).png().toBuffer();
    const file = await saveAgentFile(actor(),"样衣.png","image/png",bytes,"upload");
    const reply = await sendAssistant(actor(),{...input(),autoExecution:true,message:"请分析这张图的主要颜色",attachmentIds:[file.id]});
    expect(reply.state).toBe("IDLE");
    expect(reply.messages.at(-2)?.attachments).toMatchObject([{id:file.id}]);
    expect(reply.messages.at(-1)?.desktopTaskId).toBeUndefined();
    expect((await fixture.database!.query("SELECT id FROM assistant_desktop_tasks")).rows).toHaveLength(0);
    expect(fetch).toHaveBeenCalled();
  });
  it.each([true,false])("routes an explicit parent-folder, child-folder and txt instruction as one native job (automatic %s)", async automatic => {
    const deviceId = randomUUID(), authorization = randomUUID();
    await fixture.database!.exec("UPDATE runware_settings SET enabled=false,verified_at=NULL");
    await fixture.database!.query(`INSERT INTO assistant_desktop_devices
      (id,user_id,name,session_hash,token_hash,last_seen_at,engine_seen_at,native_actions,authorization_id,folder_creation,folder_notes,folder_batch_notes)
      VALUES($1,7,'样品室','s','t',now(),now(),true,$2,true,true,true)`, [deviceId,authorization]);
    const message = '在我的电脑桌面新建父文件夹"测试自动化666"，并在文件内新建100个子文件夹，命名规则按"XUTI-01......XUTI-n"，然后在每个子文件夹内新建一个记事本，命名按子文件夹名命名';
    const request = {...input(), desktopDeviceId:deviceId, message, model:"unavailable/model", ...(automatic ? {autoExecution:true}:{})};
    const reply = await sendAssistant(actor(),request);
    const taskId = reply.messages.at(-1)!.desktopTaskId;
    expect(taskId).toEqual(expect.any(String));
    expect((await sendAssistant(actor(),request)).messages.at(-1)!.desktopTaskId).toBe(taskId);
    expect((await fixture.database!.query("SELECT id,native_action,model_ref,folder_source_task_id,folder_steps FROM assistant_desktop_tasks")).rows)
      .toEqual([{id:taskId,native_action:"create_folders_with_notes",model_ref:null,folder_source_task_id:null,
        folder_steps:["ensure_directories","ensure_same_name_text","verify"]}]);
    expect(fetch).not.toHaveBeenCalled();
  });
  it("routes a desktop entry plan without any chat or vision credentials", async () => {
    const deviceId = randomUUID();
    await fixture.database!.exec(
      "UPDATE runware_settings SET enabled=false,verified_at=NULL",
    );
    await fixture.database!.query(
      `INSERT INTO assistant_desktop_devices
      (id,user_id,name,session_hash,token_hash,last_seen_at,engine_seen_at,native_actions,authorization_id,folder_creation,desktop_entries)
      VALUES($1,7,'样品室','s','t',now(),now(),true,$2,true,true)`,
      [deviceId, randomUUID()],
    );
    const req = {
      ...input(),
      desktopDeviceId: deviceId,
      confirmedDesktopId: deviceId,
      autoExecution: true,
      message:
        "在电脑桌面新建一个叫操作电脑测试文件夹，在目录下新建10个记事本文件",
    };
    const reply = await sendAssistant(actor(), req);
    expect(reply.messages.at(-1)?.desktopTaskId).toEqual(expect.any(String));
    expect(
      (
        await fixture.database!.query(
          "SELECT native_action,model_ref FROM assistant_desktop_tasks",
        )
      ).rows,
    ).toEqual([{ native_action: "create_desktop_entries", model_ref: null }]);
    expect(fetch).not.toHaveBeenCalled();
  });
  const batchCapabilities = { nativeActions: true, folderCreation: true, folderNotes: true };
  async function verifiedBatchConversation() {
    const deviceId = randomUUID(), grant = randomUUID();
    await fixture.database!.query(`INSERT INTO assistant_desktop_devices
      (id,user_id,name,session_hash,token_hash,last_seen_at,engine_seen_at,native_actions,authorization_id,folder_creation,folder_notes)
      VALUES($1,7,'样品室','s','t',now(),now(),true,$2,true,true)`, [deviceId, grant]);
    const folder = await sendAssistant(actor(), { ...input(), desktopDeviceId: deviceId, autoExecution: true,
      message: '在我的电脑桌面新建文件夹"测试自动化999"，并在文件内新建100个文件夹，命名规则按"XUTI-01......XUTI-n"' });
    const folderId = folder.messages.at(-1)!.desktopTaskId!;
    const poll = async () => (await pollDesktop(actor(), deviceId, false, batchCapabilities)).task!;
    const finish = async (id: string) => {
      const delivery = await poll();
      expect(delivery.id).toBe(id);
      const claim = { authorizationId: grant, attemptId: delivery.folderCreationAttemptId };
      await controlFolderCreation(actor(), deviceId, id, { ...claim, action: "start" });
      return controlFolderCreation(actor(), deviceId, id, { ...claim, action: "complete", verifiedCount: 100 });
    };
    await finish(folderId);
    return { deviceId, grant, folder, folderId, poll, finish };
  }
  it.each([true,false])("binds notes to the preceding verified folder receipt (automatic %s)", async automatic => {
    const { deviceId, folder, folderId, finish } = await verifiedBatchConversation();
    const send = { ...input(folder.version), message: noteInstruction,
      ...(automatic ? { autoExecution: true } : { desktopDeviceId: deviceId }) };
    const noteId = (await sendAssistant(actor(), send)).messages.at(-1)!.desktopTaskId!;
    expect(noteId).toEqual(expect.any(String));
    expect((await sendAssistant(actor(), send)).messages.at(-1)!.desktopTaskId).toBe(noteId);
    const recorded = (await fixture.database!.query(
      "SELECT folder_source_task_id,model_ref,native_action,folder_creation->'folderNames' AS names FROM assistant_desktop_tasks WHERE id=$1", [noteId])).rows[0];
    expect(recorded).toMatchObject({ folder_source_task_id: folderId, model_ref: null, native_action: "create_folder_notes" });
    expect((recorded as Row).names).toHaveLength(100);
    expect((await pollDesktop(actor(), deviceId, false, { nativeActions: true, folderCreation: true })).task).toBeNull();
    expect(await finish(noteId)).toMatchObject({ status: "DONE", recentSteps: [{ action: "create_notes", result: "ok" }] });
    expect(fetch).not.toHaveBeenCalled();
  });
  it.each(["grant","unverified","unrelated","wrong-device"] as const)("refuses relative file operations after %s drift", async reason => {
    const { deviceId, folder, folderId } = await verifiedBatchConversation();
    if (reason === "grant")
      await fixture.database!.query("UPDATE assistant_desktop_devices SET authorization_id=$2 WHERE id=$1", [deviceId, randomUUID()]);
    if (reason === "unverified") await fixture.database!.query("UPDATE assistant_desktop_tasks SET history='[]' WHERE id=$1", [folderId]);
    if (reason === "unrelated") await fixture.database!.query(`INSERT INTO assistant_desktop_tasks(id,device_id,user_id,request_id,instruction,status)
        VALUES($1,$2,7,$3,'unrelated','CANCELED')`, [randomUUID(), deviceId, randomUUID()]);
    const reply = await sendAssistant(actor(), { ...input(folder.version), message: noteInstruction, autoExecution: true,
      desktopDeviceId: reason === "wrong-device" ? randomUUID() : deviceId });
    expect(reply.messages.at(-1)?.desktopTaskId).toBeUndefined();
    await expect(queueDesktopTask(actor(), { deviceId, instruction: noteInstruction, requestId: randomUUID() })).rejects.toThrow();
    expect(fetch).not.toHaveBeenCalled();
  });
  it.each(["resume","resubmit"] as const)("recovers the screenshot's old visual follow-up on explicit %s", async recovery => {
    const { deviceId, folder, folderId, grant, finish } = await verifiedBatchConversation();
    const id = randomUUID(), requestId = randomUUID(), timestamp = new Date().toISOString();
    const messages = [...folder.messages, {id:requestId,role:"user",text:noteInstruction,createdAt:timestamp},
      {id:randomUUID(),role:"assistant",text:"任务已提交",desktopTaskId:id,createdAt:timestamp}];
    await fixture.database!.query("UPDATE personal_assistant_conversations SET messages=$1 WHERE user_id=7", [JSON.stringify(messages)]);
    await fixture.database!.query(`INSERT INTO assistant_desktop_tasks
      (id,user_id,device_id,request_id,instruction,status,step,history,authorization_id,window_id,window_name,application)
      VALUES($1,7,$2,$3,$4,'PAUSED',1,'[{"step":1,"action":"click","result":"ok","confirmedTotal":1}]',$5,$6,'资源管理器','explorer')`,
      [id, deviceId, requestId, noteInstruction, grant, randomUUID()]);
    let target = id;
    if (recovery === "resume") {
      expect(await desktopControl(actor(), id, {action:"resume"})).toMatchObject({id, status:"WAITING",nativeAction:"create_folder_notes"});
    } else {
      await desktopControl(actor(), id, {action:"stop"});
      target = (await sendAssistant(actor(), {...input(folder.version), message:noteInstruction, autoExecution:true})).messages.at(-1)!.desktopTaskId!;
      expect(target).not.toBe(id);
    }
    const done = await finish(target);
    expect(done.step).toBe(recovery === "resume" ? 2 : 1);
    expect(done.recentSteps?.at(-1)).toMatchObject({ action:"create_notes", result:"ok" });
    expect((await fixture.database!.query("SELECT folder_source_task_id FROM assistant_desktop_tasks WHERE id=$1", [target])).rows[0])
      .toEqual({folder_source_task_id:folderId});
    expect(fetch).not.toHaveBeenCalled();
  });
  it.each([true, false])("submits create-desktop-folder and copy-contents together (automatic %s)", async automatic => {
    const deviceId = randomUUID();
    await fixture.database!.exec("UPDATE runware_settings SET enabled=false, verified_at=NULL");
    await fixture.database!.query(
      `INSERT INTO assistant_desktop_devices(id,user_id,name,session_hash,token_hash,last_seen_at,engine_seen_at,native_actions,authorization_id,file_copy_shortcuts,desktop_folder_copy)
       VALUES($1,7,'样品室','s','t',now(),now(),true,$2,true,true)`, [deviceId, randomUUID()],
    );
    const message = automatic
      ? String.raw`在我的电脑新建文件夹"自动化112601"，并将路径D:\Desktop\AI0520下的内容复制进来`
      : String.raw`在我的电脑桌面新建文件夹"自动化112601"，并将路径D:\Desktop\AI0520下的内容复制进来`;
    const body = { ...input(), message, desktopDeviceId: deviceId, ...(automatic ? { autoExecution: true } : {}) };
    const reply = await sendAssistant(actor(), body);
    const taskId = reply.messages.at(-1)?.desktopTaskId;
    expect(taskId).toEqual(expect.any(String));
    expect((await sendAssistant(actor(), body)).messages.at(-1)?.desktopTaskId).toBe(taskId);
    expect((await fixture.database!.query(
      "SELECT id,device_id,creates_desktop_folder,file_copy_flow,model_ref FROM assistant_desktop_tasks",
    )).rows).toEqual([{id: taskId, device_id: deviceId, creates_desktop_folder: true, file_copy_flow: true, model_ref: null}]);
    expect(fetch).not.toHaveBeenCalled();
  });
  it("clarifies unsupported compound copies before a visual or chat model can receive them", async () => {
    const device = randomUUID();
    await fixture.database!.query(
      `INSERT INTO assistant_desktop_devices(id,user_id,name,platform,session_hash,token_hash,last_seen_at,engine_seen_at,native_actions,file_copy_shortcuts)
       VALUES($1,7,'样品室','macos','s','t',now(),now(),false,true)`, [device],
    );
    const message = String.raw`在我的电脑桌面新建文件夹"样品"，并将路径D:\Desktop\AI0520下的内容复制进来`;
    const resolve = (text: string) => resolveAutomaticAssistantExecution(actor(), text, device);
    await expect(resolve(message)).rejects.toMatchObject({ response: {error: {code: "DEVICE_PLATFORM_MISMATCH"}} });
    await fixture.database!.query("UPDATE assistant_desktop_devices SET platform='windows' WHERE id=$1", [device]);
    await expect(resolve(message)).rejects.toMatchObject({ response: {error: {code: "DESKTOP_FOLDER_COPY_UPDATE"}} });
    await expect(resolve(message + "，再清空源目录")).rejects.toMatchObject({ response: {error: {code: "INVALID_COMPOUND_COPY"}} });
    expect(fetch).not.toHaveBeenCalled();
  });
  it("dispatches a background chat copy without a model and refuses a background GUI or ambiguous file request", async () => {
    const deviceId = randomUUID();
    await fixture.database!.query(
      `INSERT INTO assistant_desktop_devices(id,user_id,name,session_hash,token_hash,last_seen_at,engine_seen_at,native_actions,authorization_id,file_copy_shortcuts,background_file_copy)
       VALUES($1,7,'样品室','s','t',now(),now(),true,$2,true,true)`,
      [deviceId, randomUUID()],
    );
    for (const text of [
      "在我的电脑上后台点击记事本",
      String.raw`在后台复制 D:\样品\说明.txt`,
    ]) {
      await expect(
        resolveAutomaticAssistantExecution(actor(), text, deviceId),
      ).rejects.toMatchObject({
        response: { error: { code: "BACKGROUND_COPY_UNAVAILABLE" } },
      });
    }
    const message = String.raw`后台在电脑「样品室」上把「D:\样品\说明.txt」复制到「D:\归档」`;
    const body = { ...input(), message, autoExecution: true };
    const reply = await sendAssistant(actor(), body);
    expect(reply.messages.at(-1)?.desktopTaskId).toEqual(expect.any(String));
    expect(
      (
        await fixture.database!.query(
          "SELECT device_id,model_ref,background_copy FROM assistant_desktop_tasks",
        )
      ).rows,
    ).toEqual([
      { device_id: deviceId, model_ref: null, background_copy: true },
    ]);
    expect(fetch).not.toHaveBeenCalled();
  });
  it.each([["windows", true], ["macos", true], ["macos", false]] as const)("routes a chat file copy to the named %s with AI disabled (automatic %s)", async (platform, automatic) => {
    const deviceId = randomUUID();
    await fixture.database!.exec("UPDATE runware_settings SET enabled=false, verified_at=NULL");
    await fixture.database!.query(
      `INSERT INTO assistant_desktop_devices(id,user_id,name,platform,session_hash,token_hash,last_seen_at,engine_seen_at,native_actions,authorization_id,file_copy_shortcuts)
       VALUES($1,7,'样品室',$2,'s','t',now(),now(),false,$3,true)`,
      [deviceId, platform, randomUUID()],
    );
    const message = platform === "macos"
      ? "在电脑「样品室」上使用 ⌘C、⌘V 把「~/Documents/样品/说明.txt」复制到「~/Documents/归档」"
      : String.raw`在电脑「样品室」上使用 Ctrl+C、Ctrl+V 把「D:\样品\说明.txt」复制到「D:\归档」`;
    const body = { ...input(), message, ...(automatic ? { autoExecution: true } : { desktopDeviceId: deviceId }), model: "chat-only/unavailable" };
    const reply = await sendAssistant(actor(), body);
    const taskId = reply.messages.at(-1)?.desktopTaskId;
    expect(taskId).toEqual(expect.any(String));
    expect((await sendAssistant(actor(), body)).messages.at(-1)?.desktopTaskId).toBe(taskId);
    const rows = (await fixture.database!.query(
      "SELECT id,device_id,native_action,file_copy_flow,model_ref FROM assistant_desktop_tasks",
    )).rows;
    expect(rows).toEqual([{ id: taskId, device_id: deviceId, native_action: platform === "macos" ? "copy_finder_files" : null,
      file_copy_flow: platform === "windows", model_ref: null }]);
    expect(fetch).not.toHaveBeenCalled();
  });
  it.each([true, false])("dispatches a simple Notepad switch without a chat or vision connection (automatic routing: %s)", async (autoExecution) => {
    const deviceId = randomUUID();
    await fixture.database!.exec("UPDATE runware_settings SET enabled=false, verified_at=NULL");
    await fixture.database!.query(
      `INSERT INTO assistant_desktop_devices(id,user_id,name,session_hash,token_hash,last_seen_at,engine_seen_at,native_actions,authorization_id)
       VALUES($1,7,'测试电脑','session','token',now(),now(),true,$2)`,
      [deviceId, randomUUID()],
    );
    const request = {
      ...input(),
      ...(autoExecution ? { autoExecution: true } : {}),
      desktopDeviceId: deviceId,
      message: "在我的电脑上切换到已打开的记事本窗口",
    };
    const answer = await sendAssistant(actor(), request);
    expect(answer.messages.at(-1)?.desktopTaskId).toEqual(expect.any(String));
    expect((await fixture.database!.query(
      "SELECT device_id,status,native_action,model_ref FROM assistant_desktop_tasks",
    )).rows).toEqual([{ device_id: deviceId, status: "WAITING", native_action: "focus_notepad", model_ref: null }]);
    expect(fetch).not.toHaveBeenCalled();
  });
  it("queues the native app instruction exactly once on the selected, live and authorized local device", async () => {
    const selected = randomUUID(),
      other = randomUUID();
    await fixture.database!.query(
      `INSERT INTO assistant_desktop_devices(id,user_id,name,session_hash,token_hash,last_seen_at,authorization_id,engine_seen_at,native_actions)
       VALUES($1,7,'本机电脑','session','own-token',now(),$3,now(),false),
             ($2,7,'办公室电脑','session','other-token',now(),$4,now(),false)`,
      [selected, other, randomUUID(), randomUUID()],
    );
    const message = "打开微信，给好友阿龙发句问候";
    const request = {
      ...input(),
      autoExecution: true,
      desktopDeviceId: selected,
      nativeDesktopDeviceId: selected,
      message,
    };
    const first = await sendAssistant(actor(), request);
    const replay = await sendAssistant(actor(), request);
    expect(first.messages.at(-1)?.desktopTaskId).toBeTruthy();
    expect(replay.messages.at(-1)?.desktopTaskId).toBe(
      first.messages.at(-1)?.desktopTaskId,
    );
    expect(
      (
        await fixture.database!.query(
          "SELECT device_id,instruction,status FROM assistant_desktop_tasks",
        )
      ).rows,
    ).toEqual([
      { device_id: selected, instruction: message, status: "WAITING" },
    ]);
    expect(fetch).not.toHaveBeenCalled();
    const resolve = (text: string, preference?: string, local?: string) =>
      resolveAutomaticAssistantExecution(actor(), text, preference, local);
    for (const [preference, local] of [
      [selected, undefined],
      [undefined, selected],
      [other, selected],
      [selected, other],
    ]) {
      expect((await resolve(message, preference, local)).kind).not.toBe(
        "desktop",
      );
    }
    expect(
      await resolve(
        "在办公室电脑上打开微信，给好友阿龙发句问候",
        selected,
        selected,
      ),
    ).toMatchObject({ kind: "desktop", deviceId: other });
    for (const chat of [
      "怎么打开微信给好友阿龙发句问候？",
      "帮我写一句给微信好友阿龙的问候",
    ]) {
      expect(await resolve(chat, selected, selected)).toEqual({ kind: "site" });
    }
    await fixture.database!.query(
      "UPDATE assistant_desktop_devices SET engine_seen_at=now()-interval '2 minutes' WHERE id=$1",
      [selected],
    );
    for (const text of [message, "在我的电脑上切换到已打开的记事本窗口"]) {
      expect(await resolve(text, selected, selected)).toMatchObject({
        kind: "clarify",
        message: expect.stringContaining("暂未接收任务"),
      });
    }
    expect(
      await resolve("在办公室电脑上打开记事本", selected, selected),
    ).toMatchObject({ kind: "desktop", deviceId: other });
    await fixture.database!.query(
      "UPDATE assistant_desktop_devices SET last_seen_at=now()-interval '2 minutes' WHERE id=$1",
      [selected],
    );
    expect((await resolve(message, selected, selected)).kind).not.toBe(
      "desktop",
    );
    await fixture.database!.query(
      "UPDATE assistant_desktop_devices SET last_seen_at=now(),authorization_id=NULL WHERE id=$1",
      [selected],
    );
    expect((await resolve(message, selected, selected)).kind).not.toBe(
      "desktop",
    );
    await fixture.database!.query(
      "UPDATE assistant_desktop_devices SET authorization_id=$2,revoked_at=now() WHERE id=$1",
      [selected, randomUUID()],
    );
    expect((await resolve(message, selected, selected)).kind).not.toBe(
      "desktop",
    );
  });
  it("treats the computer preference as a hint for clear desktop requests only", async () => {
    const deviceId = randomUUID();
    await fixture.database!.query(
      "INSERT INTO assistant_desktop_devices(id,user_id,name,session_hash,token_hash,last_seen_at) VALUES($1,7,'测试电脑','session','token',now())",
      [deviceId],
    );
    const routing = { autoExecution: true, desktopDeviceId: deviceId };
    const website = await sendAssistant(actor(), {
      ...input(),
      ...routing,
      message: "打开百度",
      webOpenResult: "opened",
    });
    expect(website.messages.at(-1)?.webNavigation).toEqual({
      title: "百度",
      url: "https://www.baidu.com/",
    });
    const task = await sendAssistant(actor(), {
      ...input(website.version),
      ...routing,
      message: "在我的电脑上打开 Excel",
      includePersonalContext: true,
      includeMemory: true,
    });
    expect(task.messages.at(-1)?.desktopTaskId).toEqual(expect.any(String));
    expect(
      (
        await fixture.database!.query(
          "SELECT device_id, status FROM assistant_desktop_tasks",
        )
      ).rows,
    ).toEqual([{ device_id: deviceId, status: "WAITING" }]);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("asks to connect a computer and never sends an explicit desktop task to the chat model", async () => {
    const result = await sendAssistant(actor(), {
      ...input(),
      message: "在我的电脑上打开 Excel",
      autoExecution: true,
    });
    expect(result.state).toBe("IDLE");
    expect(result.messages.at(-1)?.text).toMatch(/连接.*电脑|连接.*小序/);
    expect(result.messages.at(-1)?.desktopTaskId).toBeUndefined();
    expect(fetch).not.toHaveBeenCalled();
  });
  it("keeps automatic local browser work within a browser-only desktop task", async () => {
    const deviceId = randomUUID();
    await fixture.database!.query(
      "INSERT INTO assistant_desktop_devices(id,user_id,name,session_hash,token_hash,last_seen_at,local_browser_seen_at) VALUES($1,7,'测试电脑','session','token',now(),now())",
      [deviceId],
    );
    const result = await sendAssistant(actor(), {
      ...input(),
      message: "在本地浏览器中点击详情",
      autoExecution: true,
      desktopDeviceId: deviceId,
    });
    expect(result.state).toBe("IDLE");
    expect(result.messages.at(-1)).toMatchObject({
      desktopTaskId: expect.any(String),
      text: expect.stringContaining("本机浏览器任务已提交"),
    });
    expect(result.messages.at(-1)?.browserTaskId).toBeUndefined();
    expect(
      (
        await fixture.database!.query(
          "SELECT browser_only FROM assistant_desktop_tasks",
        )
      ).rows,
    ).toEqual([{ browser_only: true }]);
    expect(fetch).not.toHaveBeenCalled();
  });
  it("runs explicit voice and text navigation without a model call; questions and negations do not execute", async () => {
    const result = await sendAssistant(
      actor(),
      { ...input(), message: "打开经营分析" },
      { signal: new AbortController().signal },
    );
    expect(result.messages.at(-1)).toMatchObject({
      navigation: "analytics",
      text: "正在为你打开经营分析。",
    });
    expect(fetch).not.toHaveBeenCalled();
    const next = await sendAssistant(actor(), {
      ...input(result.version),
      message: "打开经营分析",
    });
    expect(next.messages.at(-1).navigation).toBe("analytics");
    expect(fetch).not.toHaveBeenCalled();
    for (const text of [
      "不要更新罗盘数据",
      "能更新罗盘数据吗",
      "如果更新罗盘数据会怎样",
      "打开经营分析并更新罗盘数据",
      "更新罗盘数据？",
    ])
      expect(parseVoiceCommand(text)).toBeUndefined();
  });
  it("records website navigation without model calls and keeps browser failures accurate", async () => {
    const request = {
      ...input(),
      message: "打开百度",
      webOpenResult: "opened",
      webSearch: true,
    };
    const result = await sendAssistant(actor(), request);
    expect(result.messages.at(-1)).toMatchObject({
      webNavigation: { url: "https://www.baidu.com/", title: "百度" },
      text: "已在新标签页打开百度，当前对话保留。",
    });
    expect(result.messages.at(-1).responseModel).toBeUndefined();
    const duplicate = await sendAssistant(actor(), request);
    expect(duplicate.messages).toEqual(result.messages);
    const blocked = await sendAssistant(actor(), {
      ...input(result.version),
      message: "打开百度",
      webOpenResult: "blocked",
    });
    expect(blocked.messages.at(-1).text).toContain("浏览器阻止了新窗口");
    const fallback = await sendAssistant(actor(), {
      ...input(blocked.version),
      message: "打开 https://example.com/docs",
    });
    expect(fallback.messages.at(-1).text).toContain("点击下方");
    expect(fallback.messages.at(-1).webNavigation.url).toBe(
      "https://example.com/docs",
    );
    expect(fetch).not.toHaveBeenCalled();
    expect((await readAssistant(actor())).messages.at(-1)).toEqual(
      fallback.messages.at(-1),
    );
  });
  it("searches public questions once with citations, independent of the chat model and private context", async () => {
    const c = actor();
    const initial = await sendAssistant(c, {
      ...input(),
      message: "fixture-only private history",
    });
    const citations = [
      { title: "公开项目", url: "https://github.com/example/public" },
    ];
    const providerRequestId = randomUUID();
    const search = vi.fn(async (_url: string | URL, _init?: RequestInit) =>
      Response.json({
        id: providerRequestId,
        model: "google:gemini@4-carbon",
        choices: [
          {
            finish_reason: "stop",
            message: {
              content: "找到一项公开项目。",
              annotations: citations.map((item) => ({
                type: "url_citation",
                url_citation: item,
              })),
            },
          },
        ],
        usage: { prompt_tokens: 11, completion_tokens: 4, total_tokens: 15 },
      }),
    );
    vi.stubGlobal("fetch", search);
    const body = {
      ...input(initial.version),
      message: "搜索 GitHub 开源项目",
      autoExecution: true,
      model: "unavailable/chat-model",
      includePersonalContext: true,
      includeMemory: true,
    };
    const result = await sendAssistant(c, body);
    expect(result.state).toBe("IDLE");
    expect(result.messages.at(-1)).toMatchObject({
      role: "assistant",
      text: "找到一项公开项目。",
      citations,
    });
    expect(result.messages.at(-1)?.browserTaskId).toBeUndefined();
    expect((await sendAssistant(c, body)).messages).toEqual(result.messages);
    expect(search).toHaveBeenCalledTimes(1);
    const [url, init] = search.mock.calls[0]!;
    expect(String(url)).toBe("https://api.runware.ai/v1/chat/completions");
    const request = JSON.parse(String(init?.body));
    expect(request).toMatchObject({
      model: "google:gemini@4-carbon",
      tools: [
        {
          type: "openrouter:web_search",
          parameters: { engine: "exa", max_uses: 1 },
        },
      ],
    });
    expect(request.messages).toEqual([
      { role: "system", content: expect.any(String) },
      { role: "user", content: body.message },
    ]);
    await vi.waitFor(async () => {
      const { rows } = await fixture.database!.query(
        "SELECT feature_id,model,total_tokens::text AS total FROM ai_model_usage WHERE provider_request_id=$1",
        [providerRequestId],
      );
      expect(rows).toEqual([
        {
          feature_id: "assistant_search",
          model: "google:gemini@4-carbon",
          total: "15",
        },
      ]);
    });
  });
  it("reports missing public sources and unverified search connections without a chat fallback", async () => {
    const c = actor();
    const hiddenResult = vi.fn(async () =>
      Response.json({
        id: randomUUID(),
        model: "google:gemini@4-carbon",
        choices: [{ message: { content: "未核实的回答", annotations: [] } }],
      }),
    );
    vi.stubGlobal("fetch", hiddenResult);
    const body = { ...input(), message: "查一下今天北京的天气" };
    const noSources = await sendAssistant(c, body);
    expect(noSources.state).toBe("FAILED");
    expect(noSources.error).toContain("未返回可核验来源");
    expect(noSources.messages.at(-1)?.role).toBe("user");
    expect(hiddenResult).toHaveBeenCalledTimes(1);

    await fixture.database!.exec(
      "UPDATE runware_settings SET verified_at=NULL",
    );
    const unavailable = await sendAssistant(c, {
      ...input(noSources.version),
      message: "请给我一些公开天气资料",
      webSearch: true,
    });
    expect(unavailable.state).toBe("FAILED");
    expect(unavailable.error).toContain("检查并验证搜索连接");
    expect(unavailable.messages.at(-1)?.role).toBe("user");
    expect(hiddenResult).toHaveBeenCalledTimes(1);
  });
  it("keeps attachment and continuous voice requests on the ordinary chat flow", async () => {
    const c = actor();
    const file = await saveAgentFile(
      c,
      "private.txt",
      "text/plain",
      Buffer.from("fixture attachment"),
      "upload",
      "fixture attachment",
    );
    const message = "查一下今天北京的天气";
    const attachment = await sendAssistant(c, {
      ...input(),
      message,
      attachmentIds: [file.id],
    });
    const voice = await sendAssistant(
      c,
      { ...input(attachment.version), message },
      { signal: new AbortController().signal },
    );
    expect(attachment.state).toBe("IDLE");
    expect(voice.state).toBe("IDLE");
    expect(calls).toHaveLength(2);
    expect(
      calls.every((call) =>
        call.tools.every((tool: Row) => tool.type !== "openrouter:web_search"),
      ),
    ).toBe(true);
  });
  it("resolves an unfamiliar website name once and persists its navigation for the waiting window", async () => {
    const fetch = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            id: "lookup",
            model: "google:gemini@4-carbon",
            choices: [
              {
                finish_reason: "stop",
                message: {
                  content: JSON.stringify({
                    status: "resolved",
                    url: "https://docs.example.com/",
                  }),
                  annotations: [
                    {
                      type: "url_citation",
                      url_citation: {
                        url: "https://docs.example.com/about",
                        title: "官网",
                      },
                    },
                  ],
                },
              },
            ],
          }),
        ),
    );
    vi.stubGlobal("fetch", fetch);
    const body = {
      ...input(),
      message: "打开示例文库",
      webOpenResult: "pending",
      webSearch: false,
    };
    const result = await sendAssistant(actor(), body);
    expect(result.state).toBe("IDLE");
    expect(result.messages.at(-1)).toMatchObject({
      text: "已找到示例文库，正在刚才的新窗口中打开。",
      webNavigation: { title: "示例文库", url: "https://docs.example.com/" },
    });
    expect((await readAssistant(actor("8"))).messages).toHaveLength(0);
    expect((await sendAssistant(actor(), body)).messages).toEqual(
      result.messages,
    );
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it("rejects opening reports for other commands, remote devices, attachments or continuous voice", async () => {
    for (const extra of [
      { message: "安排明天会议" },
      { message: "打开示例文库" },
      { desktopDeviceId: randomUUID() },
      { attachmentIds: [randomUUID()] },
    ]) {
      await expect(
        sendAssistant(actor(), {
          ...input(),
          message: "打开百度",
          webOpenResult: "opened",
          ...extra,
        }),
      ).rejects.toMatchObject({
        response: { error: { code: "WEB_COMMAND_INVALID" } },
      });
    }
    await expect(
      sendAssistant(
        actor(),
        {
          ...input(),
          message: "打开百度",
          webOpenResult: "opened",
        },
        { signal: new AbortController().signal },
      ),
    ).rejects.toMatchObject({
      response: { error: { code: "WEB_COMMAND_INVALID" } },
    });
    expect(fetch).not.toHaveBeenCalled();
  });
  it("submits an authorized spoken sync once and records its actual result", async () => {
    fixture.queueCompass.mockResolvedValue({
      job: { id: "91", status: "QUEUED" },
    });
    const b = { ...input(), message: "小序，请帮我更新罗盘数据。" };
    const options = { signal: new AbortController().signal };
    const result = await sendAssistant(actor(), b, options);
    expect(result.messages.at(-1).text).toContain("已提交后台任务");
    expect(result.messages.at(-1).actions[0]).toMatchObject({
      status: "SUBMITTED",
      jobId: "91",
    });
    expect(fixture.queueCompass).toHaveBeenCalledTimes(1);
    await sendAssistant(actor(), b, options);
    expect(fixture.queueCompass).toHaveBeenCalledTimes(1);
    expect(fetch).not.toHaveBeenCalled();
  });
  it("does not bypass sync permissions and does not turn service failure into success", async () => {
    const c = actor();
    c.actor.permissions = ["product.read", "product.update"];
    const denied = await sendAssistant(
      c,
      { ...input(), message: "更新罗盘数据" },
      { signal: new AbortController().signal },
    );
    expect(denied.state).toBe("FAILED");
    expect(fixture.queueCompass).not.toHaveBeenCalled();
    fixture.queueCompass.mockRejectedValue(new Error("worker unavailable"));
    const failed = await sendAssistant(
      actor(),
      { ...input(denied.version), message: "更新罗盘数据" },
      { signal: new AbortController().signal },
    );
    expect(failed.messages.at(-1).actions[0].status).toBe("FAILED");
    expect(failed.messages.at(-1).text).toContain("暂不可用");
  });
  it("does not charge voice against the text quota or block it after 20 messages", async () => {
    const c = actor();
    const first = await sendAssistant(c, input());
    await fixture.database!.exec(
      "UPDATE personal_assistant_conversations SET request_count=20",
    );
    const voice = await sendAssistant(
      c,
      { ...input(first.version), message: "你好" },
      { signal: new AbortController().signal },
    );
    expect(voice.state).toBe("IDLE");
    expect(
      (
        await fixture.database!.query<{ request_count: number }>(
          "SELECT request_count FROM personal_assistant_conversations",
        )
      ).rows[0].request_count,
    ).toBe(20);
    // 已解除每小时 20 条消息限制，第 21 条消息应可正常发送
    const nextTurn = await sendAssistant(c, input(voice.version));
    expect(nextTurn.state).toBe("IDLE");
  });
  it("saves memory only for its owner, detects edits from another tab and sends memory only by opt-in", async () => {
    const mine = {
      id: randomUUID(),
      title: "工作偏好",
      content: "prefer-a-short-checklist",
    };
    const theirs = {
      id: randomUUID(),
      title: "私有偏好",
      content: "another-user-memory",
    };
    const body = { version: 0, entries: [mine] },
      c = actor();
    await saveAssistantMemory(c, body);
    expect((await saveAssistantMemory(c, body)).version).toBe(1);
    await saveAssistantMemory(actor("8"), { version: 0, entries: [theirs] });
    await expect(saveAssistantMemory(actor(), body)).rejects.toMatchObject({
      response: { error: { code: "VERSION_CONFLICT" } },
    });
    expect((await readAssistantMemory(actor())).entries).toEqual([mine]);
    await sendAssistant(actor(), input());
    expect(JSON.stringify(calls)).not.toContain(mine.content);
    const current = await readAssistant(actor());
    await sendAssistant(actor(), {
      ...input(current.version),
      includeMemory: true,
    });
    expect(JSON.stringify(calls[1])).toContain(mine.content);
    expect(JSON.stringify(calls)).not.toContain(theirs.content);
    await saveAssistantMemory(actor(), {
      version: 1,
      entries: [{ ...mine, content: "edited" }],
    });
    await saveAssistantMemory(actor(), { version: 2, entries: [] });
    expect((await readAssistantMemory(actor())).entries).toEqual([]);
    expect((await readAssistantMemory(actor("8"))).entries).toEqual([theirs]);
    const denied = actor();
    denied.actor.permissions = ["analytics.read"];
    await expect(readAssistantMemory(denied)).rejects.toThrow();
    await expect(
      saveAssistantMemory(actor(), { version: 3, entries: [mine, mine] }),
    ).rejects.toThrow();
  });
  it("queries the authorized JST snapshot with full string identifiers and attaches server evidence", async () => {
    const c = actor();
    c.actor.permissions.push("inventory.read");
    const barcode = "000123456789012345678901234";
    fixture.inventory.mockResolvedValue({
      stock_source_info: {
        warehouse_name: "杭州总仓",
        finished_at: "2026-11-01T08:00:00Z",
      },
      total: 1,
      calculation_fields: [{ key: "calculated12", name: "在仓可用库存" }],
      totals: { physical_qty: 15, return_qty: null, calculated_12: 14.5 },
      data: [
        {
          barcode,
          style_no: "XFA16X31196L",
          color_name: "粉色",
          size_name: "L",
          physical_qty: 15,
          return_qty: null,
          calculated_12: 14.5,
        },
      ],
    });
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockImplementationOnce(async (_url, init) => {
          calls.push(JSON.parse(init.body));
          return toolReply("query_inventory", { query: "XFA16X31196L" });
        })
        .mockImplementationOnce(async (_url, init) => {
          calls.push(JSON.parse(init.body));
          return provider({
            text: "实际库存15件，销退仓数据不完整。",
            schedules: [],
            tools: [],
          });
        }),
    );
    const result = await sendAssistant(c, {
      ...input(),
      message: "查一下XFA16X31196L库存",
    });
    expect(result.state).toBe("IDLE");
    expect(fixture.inventory.mock.calls[0][0]).toMatchObject({
      stockSource: "jushuitan",
      q: "XFA16X31196L",
      pageSize: 12,
    });
    expect(fixture.inventory.mock.calls[0][2]).toBe("7");
    const evidence = result.messages.at(-1).evidence[0];
    expect(evidence.summary).toContain("2026-11-01T08:00:00.000Z");
    expect(evidence.rows[0].label).toContain(barcode);
    expect(evidence.rows[0].value).toContain("销退仓 数据不完整");
    expect(evidence.rows[0].value).toContain("在仓可用库存 14.5");
    expect(evidence.summary).toContain("在仓可用库存 14.5");
    expect(
      calls[1].messages.find((m: Row) => m.role === "tool").content,
    ).toContain(barcode);
    for (const call of calls) {
      // Runware 请求体不转发 OpenRouter 专属字段及未兼容的可选参数。
      expect(call).not.toHaveProperty("parallel_tool_calls");
      expect(call).not.toHaveProperty("provider");
    }
    expect(fixture.queueInventory).not.toHaveBeenCalled();
  });
  it("rejects unauthorized and wildcard queries even when a model requests them", async () => {
    const session = toolSession();
    await executeAssistantTool(
      actor(),
      "query_inventory",
      '{"query":"S15"}',
      session,
      false,
    );
    const c = actor();
    c.actor.permissions.push("inventory.read");
    await executeAssistantTool(
      c,
      "query_inventory",
      '{"query":"%"}',
      session,
      false,
    );
    await executeAssistantTool(
      c,
      "arbitrary_sql",
      '{"query":"SELECT *"}',
      session,
      false,
    );
    expect(fixture.inventory).not.toHaveBeenCalled();
    expect(session.evidence.every((item) => !item.ok)).toBe(true);
  });
  it("retains all source inventory metrics when calculated fields exceed the display limit", async () => {
    const c = actor();
    c.actor.permissions.push("inventory.read");
    fixture.inventory.mockResolvedValue({
      total: 1,
      calculation_fields: Array.from({ length: 10 }, (_, i) => ({
        key: `calculated${i + 1}`,
        name: `计算字段${i + 1}`,
      })),
      totals: { physical_qty: 8, transfer_transit_qty: 9 },
      data: [{ style_no: "S15", physical_qty: 8, transfer_transit_qty: 9 }],
    });
    const session = toolSession();
    await executeAssistantTool(
      c,
      "query_inventory",
      '{"query":"S15"}',
      session,
      false,
    );
    expect(session.evidence[0].summary).toContain("其余6个请在库存明细查看");
    expect(session.evidence[0].rows?.[0].value).toContain("实际库存 8");
    expect(session.evidence[0].rows?.[0].value).toContain("调拨在途 9");
  });
  it("honors project ACLs and never includes opted-out schedules in tool results", async () => {
    await fixture.database!
      .exec(`INSERT INTO projects(id,name,status,owner_id,visibility,document) VALUES
      (1,'我的项目','ACTIVE',7,'PRIVATE','{"tasks":[{"status":"DONE"},{"status":"ACTIVE"}]}'),
      (2,'协作项目','ACTIVE',8,'PRIVATE','{"tasks":[]}'),(3,'拒绝项目','ACTIVE',8,'PUBLIC','{"tasks":[]}'),
      (4,'私有项目','ACTIVE',8,'PRIVATE','{"tasks":[]}'),(5,'草稿项目','DRAFT',8,'PRIVATE','{"tasks":[]}'),
      (6,'公共项目','ACTIVE',8,'PUBLIC','{"tasks":[]}');
      INSERT INTO project_members VALUES(2,7),(3,7),(5,7);
      INSERT INTO project_library_acl VALUES('project',3,7,'DENY');`);
    const c = actor();
    c.actor.permissions.push("project.read");
    const session = toolSession();
    await executeAssistantTool(
      c,
      "query_projects",
      '{"query":""}',
      session,
      false,
    );
    expect(session.evidence[0].rows?.map((row) => row.label).sort()).toEqual([
      "协作项目",
      "我的项目",
    ]);
    expect(
      session.evidence[0].rows?.find((row) => row.label === "我的项目")?.value,
    ).toContain("已验收 1 / 2");
    await executeAssistantTool(
      c,
      "query_projects",
      '{"query":"项目"}',
      session,
      false,
    );
    expect(session.evidence[1].rows?.map((row) => row.label).sort()).toEqual([
      "公共项目",
      "协作项目",
      "我的项目",
    ]);
    fixture.activity.mockResolvedValue({
      items: [
        {
          kind: "schedule",
          title: "private-day",
          detail: "10:00",
          href: "/my-workspace",
        },
        {
          kind: "task",
          title: "report",
          detail: "执行中",
          href: "/analytics/compass",
        },
      ],
    });
    await executeAssistantTool(c, "query_activity", "{}", session, false);
    expect(JSON.stringify(session.evidence.at(-1))).not.toContain(
      "private-day",
    );
    await executeAssistantTool(c, "query_activity", "{}", session, true);
    expect(JSON.stringify(session.evidence.at(-1))).toContain("private-day");
  });
  it("only queues a proposed action after its owner clicks, checks current permissions and replays without duplication", async () => {
    fixture.queueCompass.mockResolvedValue({
      job: { id: "9007199254740993000", status: "QUEUED" },
    });
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce(toolReply("prepare_sync", { kind: "compass" }))
        .mockResolvedValueOnce(
          provider({ text: "请点击操作卡片。", schedules: [], tools: [] }),
        ),
    );
    const result = await sendAssistant(actor(), {
      ...input(),
      message: "准备一个更新罗盘报表的操作卡片",
    });
    const action = result.messages.at(-1).actions[0];
    expect(action.status).toBe("PROPOSED");
    expect(fixture.queueCompass).not.toHaveBeenCalled();
    await expect(
      executeAssistantAction(actor("8"), { id: action.id }),
    ).rejects.toMatchObject({ response: { error: { code: "NOT_FOUND" } } });
    const denied = actor();
    denied.actor.permissions = ["product.read", "product.update"];
    expect(
      (await readAssistant(denied)).messages.at(-1).actions[0].canExecute,
    ).toBe(false);
    await expect(
      executeAssistantAction(denied, { id: action.id }),
    ).rejects.toThrow();
    const submitted = await executeAssistantAction(actor(), { id: action.id });
    expect(submitted).toMatchObject({
      status: "SUBMITTED",
      jobId: "9007199254740993000",
    });
    expect(submitted.note).not.toContain("已完成");
    await executeAssistantAction(actor(), { id: action.id });
    expect(fixture.queueCompass).toHaveBeenCalledTimes(1);
    expect(fixture.queueCompass.mock.calls[0][0].key).toBe(
      `assistant:${action.id}`,
    );
  });
  it("enforces JST administrator permission, retries with a stable key, and expires or cancels unused actions", async () => {
    const id = randomUUID();
    await fixture.database!.query(
      "INSERT INTO personal_assistant_actions(id,user_id,kind) VALUES($1,7,'jushuitan')",
      [id],
    );
    const c = actor();
    c.actor.permissions.push("inventory.adjust");
    await expect(executeAssistantAction(c, { id })).rejects.toThrow();
    c.actor.roleCodes = ["SUPER_ADMIN"];
    fixture.queueInventory
      .mockRejectedValueOnce(new Error("private connection information"))
      .mockResolvedValue({ id: "run", status: "QUEUED" });
    expect(await executeAssistantAction(c, { id })).toMatchObject({
      status: "FAILED",
      note: "服务暂不可用，请稍后重试",
    });
    expect(await executeAssistantAction(c, { id })).toMatchObject({
      status: "SUBMITTED",
    });
    expect(
      fixture.queueInventory.mock.calls.map((call) => call[0].key),
    ).toEqual([`assistant:${id}`, `assistant:${id}`]);
    const stale = randomUUID();
    await fixture.database!.query(
      "INSERT INTO personal_assistant_actions(id,user_id,kind,created_at) VALUES($1,7,'compass',now()-interval '2 days')",
      [stale],
    );
    await expect(
      executeAssistantAction(actor(), { id: stale }),
    ).rejects.toMatchObject({
      response: { error: { code: "ACTION_EXPIRED" } },
    });
    const proposed = randomUUID();
    await fixture.database!.query(
      "INSERT INTO personal_assistant_actions(id,user_id,kind) VALUES($1,7,'compass')",
      [proposed],
    );
    const result = await sendAssistant(actor(), input());
    await clearAssistant(actor(), { version: result.version });
    expect(
      (
        await fixture.database!.query<Row>(
          "SELECT status FROM personal_assistant_actions WHERE id=$1",
          [proposed],
        )
      ).rows[0].status,
    ).toBe("CANCELED");
    expect(
      (
        await fixture.database!.query<Row>(
          "SELECT status FROM personal_assistant_actions WHERE id=$1",
          [id],
        )
      ).rows[0].status,
    ).toBe("SUBMITTED");
  });
  it("does not save model-proposed memory or persist actions from an invalid final response, and bounds tool loops", async () => {
    const session = toolSession();
    await executeAssistantTool(
      actor(),
      "propose_memory",
      '{"title":"偏好","content":"简洁回复"}',
      session,
      false,
    );
    expect(session.memorySuggestions).toHaveLength(1);
    expect((await readAssistantMemory(actor())).entries).toEqual([]);
    const fetcher = vi
      .fn()
      .mockImplementation(async () =>
        toolReply("prepare_sync", { kind: "compass" }),
      );
    vi.stubGlobal("fetch", fetcher);
    const result = await sendAssistant(actor(), input());
    expect(result.state).toBe("FAILED");
    expect(fetcher).toHaveBeenCalledTimes(4);
    expect(
      (
        await fixture.database!.query(
          "SELECT * FROM personal_assistant_actions",
        )
      ).rows,
    ).toHaveLength(0);
    expect(fixture.queueCompass).not.toHaveBeenCalled();
  });
});
afterEach(() => vi.unstubAllGlobals());
afterAll(async () => fixture.database?.close());

describe("AgentAI personal assistant chat retirement", () => {
  const model = "claude-opus-5-5";
  const modelRef = "agentai/" + model;

  beforeEach(async () => {
    await fixture.database!.query(
      `UPDATE agentai_settings SET enabled=true,api_key_encrypted='test-only',
      verified_at=now(),version=1,catalog_at=now(),model_catalog=$1::jsonb,
      updated_at=now()-interval '1 second'`,
      [
        JSON.stringify([
          { model, type: "chat", name: "CL Opus 5.5", available: true },
        ]),
      ],
    );
    await fixture.database!.query(
      `INSERT INTO agentai_model_verifications
      (model,settings_version,chat_verified_at,tools_verified_at,structured_verified_at)
      VALUES($1,1,now(),now(),now())`,
      [model],
    );
  });

  afterEach(async () => {
    await fixture.database!.exec(
      `UPDATE agentai_settings SET enabled=false,api_key_encrypted=NULL,
      verified_at=NULL,model_catalog='[]'; TRUNCATE agentai_model_verifications`,
    );
  });

  it("rejects removed AgentAI chat model selections without issuing provider calls or queuing jobs", async () => {
    const fetcher = vi.fn();
    vi.stubGlobal("fetch", fetcher);

    await expect(
      sendAssistant(actor(), {
        ...input(),
        model: modelRef,
        message: "你好",
      }),
    ).rejects.toMatchObject({
      response: { error: { code: "AGENTAI_CHAT_DISABLED" } },
    });
    expect(await listAgentJobs(actor())).toEqual([]);
    expect(fetcher).not.toHaveBeenCalled();
  });
});

describe("private personal assistant", () => {
  it("routes a Runware model selection to the exact model id and rejects a different returned model", async () => {
    const flashId = "deepseek:v4.1@flash-1017";
    let returnedModel = flashId;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init?: RequestInit) => {
        calls.push(JSON.parse(String(init?.body)));
        return provider(reply, returnedModel);
      }),
    );
    const catalog = await publicAgentCatalog();
    const quick = catalog.models.find((m) => m.id === `runware/${flashId}`)!;
    expect(quick).toBeTruthy();
    expect(quick.vision).toBe(false);
    expect(quick.id).not.toBe(catalog.defaultModel);

    const accepted = await sendAssistant(actor(), {
      ...input(),
      model: quick.id,
    });
    expect(accepted.state).toBe("IDLE");
    expect(accepted.messages.at(-1)?.text).toBe(reply.text);
    expect(calls).toMatchObject([
      {
        model: flashId,
        stream: false,
      },
    ]);

    returnedModel = "deepseek:v4.1@wrong-version";
    const rejected = await sendAssistant(actor(), {
      ...input(accepted.version),
      model: quick.id,
    });
    expect(rejected.state).toBe("FAILED");
    expect(rejected.error).toContain("模型标识不符");
    expect(calls).toHaveLength(2);
  });
  it("recovers an expired request without pretending it completed or retrying on read", async () => {
    await sendAssistant(actor(), input());
    await fixture.database!.exec(
      "UPDATE personal_assistant_conversations SET state='PENDING',pending_since=now()-interval '4 minutes'",
    );
    const expired = await readAssistant(actor());
    expect(expired.state).toBe("FAILED");
    expect(expired.error).toContain("超时");
    expect(calls).toHaveLength(1);
    const resumed = await sendAssistant(actor(), input(expired.version));
    expect(resumed.state).toBe("IDLE");
    expect(calls).toHaveLength(2);
  });
  it("does not call the provider on read, does not expose credentials, and enforces permissions", async () => {
    const state = await readAssistant(actor());
    expect(state.ready).toBe(true);
    expect(calls).toHaveLength(0);
    expect(JSON.stringify(state)).not.toContain("test-only");
    const denied = actor();
    denied.actor.permissions = ["analytics.read"];
    await expect(readAssistant(denied)).rejects.toMatchObject({
      response: { error: { code: "FORBIDDEN" } },
    });
    await expect(sendAssistant(denied, input())).rejects.toThrow();
    fixture.encrypted = false;
    expect((await readAssistant(actor())).ready).toBe(false);
    await expect(sendAssistant(actor(), input())).rejects.toMatchObject({
      response: { error: { code: "AI_NOT_READY" } },
    });
    expect(calls).toHaveLength(0);
  });
  it("persists a private conversation and replays the same request without another model call", async () => {
    const body = input();
    const result = await sendAssistant(actor(), body);
    expect(result.messages).toHaveLength(2);
    expect(result.state).toBe("IDLE");
    expect(result.messages[1].responseModel).toBeUndefined();
    const stored = await fixture.database!.query(
      "SELECT messages FROM personal_assistant_conversations WHERE user_id=7",
    );
    expect(
      ((stored.rows[0] as Row).messages as AssistantMessage[])[1].responseModel,
    ).toBe("google:gemini@4-carbon");
    expect((await sendAssistant(actor(), body)).messages).toEqual(
      result.messages,
    );
    expect(calls).toHaveLength(1);
    expect((await readAssistant(actor("8"))).messages).toEqual([]);
    await expect(
      sendAssistant(actor(), { ...body, message: "different" }),
    ).rejects.toMatchObject({
      response: { error: { code: "REQUEST_CONFLICT" } },
    });
    await expect(sendAssistant(actor(), input())).rejects.toMatchObject({
      response: { error: { code: "VERSION_CONFLICT" } },
    });
  });
  it("only sends opted-in, bounded personal context, never the private memo or another user's data", async () => {
    const today = new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Shanghai",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date());
    const config = {
      shortcuts: [],
      note: "never-send-this-memo",
      todos: [
        { id: randomUUID(), title: "my-task", done: false, dueDate: today },
      ],
      schedule: [{ ...event, date: today, title: "my-event" }],
    };
    await fixture.database!.query(
      "INSERT INTO personal_workspaces(user_id,config) VALUES(7,$1),(8,$2)",
      [
        JSON.stringify(config),
        JSON.stringify({
          ...config,
          note: "other-secret",
          todos: [{ title: "other-task" }],
        }),
      ],
    );
    await sendAssistant(actor(), input());
    expect(JSON.stringify(calls[0])).not.toContain("my-event");
    const current = await readAssistant(actor());
    await sendAssistant(actor(), {
      ...input(current.version),
      includePersonalContext: true,
    });
    const sent = JSON.stringify(calls[1]);
    expect(sent).toContain("my-event");
    expect(sent).toContain("my-task");
    expect(sent).not.toContain("never-send-this-memo");
    expect(sent).not.toContain("other-task");
    expect(
      assistantContext(
        { ...config, todos: Array.from({ length: 80 }, () => config.todos[0]) },
        today,
      ).todos,
    ).toHaveLength(50);
  });
  it("never writes proposed schedules, rejects unknown tools, invalid dates and a different response model", async () => {
    await sendAssistant(actor(), input());
    expect(
      (await fixture.database!.query("SELECT * FROM personal_workspaces")).rows,
    ).toHaveLength(0);
    expect(() =>
      parseAssistantAnswer({ ...reply, tools: ["users"] }, ["analytics"]),
    ).toThrow();
    expect(() =>
      parseAssistantAnswer(
        {
          ...reply,
          schedules: [{ ...reply.schedules[0], date: "2026-02-30" }],
        },
        ["analytics"],
      ),
    ).toThrow();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => provider(reply, "different-model")),
    );
    const current = await readAssistant(actor());
    const result = await sendAssistant(actor(), input(current.version));
    expect(result.state).toBe("FAILED");
    expect(result.error).toContain("模型标识不符");
    expect(
      result.messages.filter((item: Row) => item.role === "assistant"),
    ).toHaveLength(1);
  });
  it.each([
    [402, "余额或额度不足"],
    [404, "没有满足请求条件的服务端点"],
    [503, "暂无可用服务端点"],
  ])(
    "preserves provider failure %s without retry or leaking response data",
    async (status, message) => {
      const fetcher = vi.fn(
        async () => new Response("sensitive-provider-detail", { status }),
      );
      vi.stubGlobal("fetch", fetcher);
      const result = await sendAssistant(actor(), input());
      expect(result.state).toBe("FAILED");
      expect(result.error).toContain(message);
      expect(result.error).toContain(`HTTP ${status}`);
      expect(JSON.stringify(result)).not.toContain("sensitive-provider-detail");
      await readAssistant(actor());
      expect(fetcher).toHaveBeenCalledTimes(1);
    },
  );
  it("prevents parallel requests and clearing an in-flight conversation", async () => {
    let release!: () => void;
    const blocked = new Promise<void>((resolve) => {
      release = resolve;
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        await blocked;
        return provider();
      }),
    );
    const pending = sendAssistant(actor(), input());
    await vi.waitFor(async () =>
      expect((await readAssistant(actor())).state).toBe("PENDING"),
    );
    const current = await readAssistant(actor());
    await expect(
      sendAssistant(actor(), input(current.version)),
    ).rejects.toMatchObject({ response: { error: { code: "AI_BUSY" } } });
    await expect(
      clearAssistant(actor(), { version: current.version }),
    ).rejects.toThrow();
    release();
    await pending;
  });
  it("isolates clear to the current owner and allows continuing conversation without hourly message cap", async () => {
    await sendAssistant(actor(), input());
    await sendAssistant(actor("8"), input());
    await fixture.database!.exec(
      "UPDATE personal_assistant_conversations SET request_count=20 WHERE user_id=7",
    );
    const current = await readAssistant(actor());
    const cleared = await clearAssistant(actor(), { version: current.version });
    expect(cleared.messages).toEqual([]);
    expect((await readAssistant(actor("8"))).messages).toHaveLength(2);
    const resumed = await sendAssistant(actor(), input(cleared.version));
    expect(resumed.state).toBe("IDLE");
  });
  it("rejects invalid schedule times and duplicates; legacy workspace clients retain saved schedules", async () => {
    const config = {
      shortcuts: [],
      note: "private",
      todos: [],
      schedule: [event],
    };
    expect(
      workspaceSaveSchema.safeParse({ ...config, version: 0 }).success,
    ).toBe(true);
    expect(
      workspaceSaveSchema.safeParse({
        ...config,
        version: 0,
        schedule: [event, event],
      }).success,
    ).toBe(false);
    expect(
      workspaceSaveSchema.safeParse({
        ...config,
        version: 0,
        schedule: [{ ...event, endTime: "14:00" }],
      }).success,
    ).toBe(false);
    await fixture.database!.query(
      "INSERT INTO personal_workspaces(user_id,config) VALUES(7,$1)",
      [JSON.stringify(config)],
    );
    const controller = new PersonalWorkspaceController();
    const request = {
      actor: actor().actor,
      requestId: "workspace-test",
      get: () => randomUUID(),
    } as unknown as AuthRequest;
    await controller.save(request, {
      version: 1,
      shortcuts: [],
      note: "updated",
      todos: [],
    });
    const row = (
      await fixture.database!.query<Row>(
        "SELECT config FROM personal_workspaces WHERE user_id=7",
      )
    ).rows[0];
    expect(row.config.schedule).toEqual([event]);
    expect(row.config.note).toBe("updated");
    await expect(
      controller.save(request, { ...config, version: 1 }),
    ).rejects.toMatchObject({
      response: { error: { code: "VERSION_CONFLICT" } },
    });
  });
  it("accepts Runware alias models, missing id, array content, plain text fallback, and length recovery while still rejecting mismatched models", async () => {
    await fixture.database!.query(
      `UPDATE runware_settings
       SET model_catalog=$1::jsonb
       WHERE id=1`,
      [
        JSON.stringify([
          {
            model: "google-gemini-4-argon",
            name: "Gemini 4 Argon",
            type: "chat",
            vision: true,
            tools: true,
            structured: true,
            available: true,
          },
        ]),
      ],
    );

    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              model: "google:gemini@4-argon",
              choices: [
                {
                  finish_reason: "STOP",
                  message: {
                    content: [
                      { type: "thinking", text: "hidden thought" },
                      {
                        type: "text",
                        text: "分镜1：产品展示\n分镜2：人物上身试穿演绎",
                      },
                    ],
                  },
                },
              ],
            }),
            { status: 200 },
          ),
      ),
    );

    const aliasResult = await sendAssistant(actor(), {
      ...input(),
      model: "runware/google-gemini-4-argon",
    });
    expect(aliasResult.state).toBe("IDLE");
    expect(aliasResult.messages.at(-1)?.text).toContain("分镜1：产品展示");

    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              model: "google/gemini-4-argon",
              choices: [
                {
                  finish_reason: "length",
                  message: {
                    content: '{"text":"开场3秒钩子画面：高亮展现领口工艺',
                  },
                },
              ],
            }),
            { status: 200 },
          ),
      ),
    );

    const truncatedResult = await sendAssistant(actor(), {
      ...input(aliasResult.version),
      model: "runware/google-gemini-4-argon",
    });
    expect(truncatedResult.state).toBe("IDLE");
    expect(truncatedResult.messages.at(-1)?.text).toContain("开场3秒钩子画面");
    expect(truncatedResult.messages.at(-1)?.text).toContain("输出上限");

    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              id: "bad-id",
              model: "different-model",
              choices: [
                {
                  finish_reason: "stop",
                  message: {
                    content: JSON.stringify({
                      text: "spoofed",
                      schedules: [],
                      tools: [],
                    }),
                  },
                },
              ],
            }),
            { status: 200 },
          ),
      ),
    );

    const mismatched = await sendAssistant(actor(), {
      ...input(truncatedResult.version),
      model: "runware/google-gemini-4-argon",
    });
    expect(mismatched.state).toBe("FAILED");
    expect(mismatched.error).toContain("模型标识不符");
  });
});
