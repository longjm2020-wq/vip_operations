import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import sharp from "sharp";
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
import { installAiManagementSchema } from "../fixtures/ai-management-schema.js";
import { hash, type Context } from "../../apps/api/src/core.js";
import type { Row, Tx } from "../../packages/database/src/index.js";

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
  isValidLocalWindowsDir,
  localRetouchParamsSchema,
  localVideoEditParamsSchema,
} from "../../packages/contracts/src/desktop-local-script.js";
import {
  createDesktopPair,
  desktopState,
  pairDesktop,
  pollDesktop,
  setDesktopAuthorization,
} from "../../apps/api/src/modules/workspace/desktop.js";
import {
  cancelLocalScriptJobsForRun,
  completeDesktopFolderPick,
  completeLocalScriptJob,
  diagnoseLocalPythonDeviceGap,
  downloadLocalScriptJobAsset,
  extractLocalWindowsDirFromGoal,
  findReadyLocalPythonDevice,
  queueLocalScriptJob,
  readDesktopFolderPick,
  reportLocalScriptProgress,
  requestDesktopFolderPick,
  requestDesktopPythonSetup,
  uploadLocalScriptPreview,
} from "../../apps/api/src/modules/workspace/desktop-local-script.js";
import {
  employeeMemberId,
  employeeTemplate,
} from "../../packages/contracts/src/assistant-employees.js";
import { defaultTeamSettings } from "../../packages/contracts/src/assistant-team.js";
import {
  normalizeLocalScriptToolArgs,
  runTeamExecution,
} from "../../apps/api/src/modules/workspace/team-executor.js";
import { readTeamRun } from "../../apps/api/src/modules/workspace/assistant-team.js";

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

async function registerReadyWindowsDevice(userId = "1", name = "我的主力电脑") {
  const pair = await createDesktopPair(owner(userId), "owner-session");
  const paired = await pairDesktop({
    code: pair.code,
    name,
    platform: "windows",
  });
  await setDesktopAuthorization(owner(userId), paired.deviceId, true);
  await pollDesktop(owner(userId), paired.deviceId, true, {
    nativeActions: true,
    windowContinuations: true,
    localPythonWorker: true,
    localPythonEnv: {
      ready: true,
      status: "ready",
      pythonVersion: "3.12.8",
      ffmpegReady: true,
      packages: ["numpy", "opencv-python-headless", "Pillow", "imageio-ffmpeg"],
      stage: "本机 Python 修图/剪辑环境已就绪",
    },
  });
  return paired.deviceId;
}

describe("本机 Python 修图与剪辑受控执行闭环", () => {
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
      "152_desktop_entries.sql",
      "140_desktop_local_script_jobs.sql",
      "141_assistant_knowledge_tags.sql",
      "143_desktop_folder_picker.sql",
      "166_desktop_copilot_modes.sql",
    ]) {
      await f.db.exec(
        await readFile(`packages/database/migrations/${m}`, "utf8"),
      );
    }
  }, 30000);

  beforeEach(async () => {
    await f.db!.exec(
      "TRUNCATE assistant_desktop_script_jobs, personal_assistant_team_artifacts, personal_assistant_team_runs, personal_assistant_files, assistant_desktop_tasks, assistant_desktop_devices CASCADE",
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

  it("严格校验本机目录白名单并拦截敏感系统路径与越权路径", () => {
    expect(isValidLocalWindowsDir("D:\\Desktop\\修图测试")).toBe(true);
    expect(isValidLocalWindowsDir("E:\\素材\\2026冬装\\")).toBe(true);
    expect(isValidLocalWindowsDir("C:\\Windows\\System32")).toBe(false);
    expect(isValidLocalWindowsDir("C:\\Program Files\\App")).toBe(false);
    expect(isValidLocalWindowsDir("\\\\192.168.1.2\\share\\img")).toBe(false);
    expect(isValidLocalWindowsDir("D:\\Desktop\\..\\Windows")).toBe(false);
    expect(isValidLocalWindowsDir("D:\\")).toBe(false);

    const parsedRetouch = localRetouchParamsSchema.parse({
      title: "冬装精修",
      inputDir: "\"D:\\Desktop\\修图测试\\\"",
    });
    expect(parsedRetouch.inputDir).toBe("D:\\Desktop\\修图测试");
    expect(parsedRetouch.outputs).toEqual(["original", "1:1"]);

    expect(() =>
      localVideoEditParamsSchema.parse({
        title: "视频剪辑",
        inputDir: "C:\\Windows",
      }),
    ).toThrow();
  });

  it("支持环境配置触发、排队领取、进度上报、压缩预览入库与跨账号隔离", async () => {
    const deviceId = await registerReadyWindowsDevice("1", "修图主机");
    const ready = await findReadyLocalPythonDevice("1");
    expect(ready?.id).toBe(deviceId);
    expect(ready?.localPythonEnv.ready).toBe(true);

    // 1. 网页端触发一键自动配置 Python 环境
    await requestDesktopPythonSetup(owner("1"), deviceId);
    const setupPoll = await pollDesktop(owner("1"), deviceId, true, {
      localPythonWorker: true,
      localPythonEnv: { ready: false, status: "uninitialized" },
    });
    expect((setupPoll as Row).setupPythonRequested).toBe(true);

    // 第二次轮询应自动消费标记
    const secondPoll = await pollDesktop(owner("1"), deviceId, true, {
      localPythonWorker: true,
    });
    expect((secondPoll as Row).setupPythonRequested).toBeUndefined();

    // 2. 修图任务入队并由桌面端领取
    const job = await queueLocalScriptJob(owner("1"), {
      employeeKind: "image",
      scriptKind: "retouch_batch",
      params: {
        title: "雨晴冬装精修",
        inputDir: "D:\\Desktop\\修图测试",
        outputs: ["original", "1:1"],
      },
    });
    expect(job.status).toBe("QUEUED");

    const jobPoll = (await pollDesktop(owner("1"), deviceId, true, {
      localPythonWorker: true,
    })) as Row;
    expect(jobPoll.scriptJob).toMatchObject({
      id: job.id,
      scriptKind: "retouch_batch",
      title: "雨晴冬装精修",
    });

    const attemptId = jobPoll.scriptJob.attemptId as string;

    // 3. 跨账号绝不可越权上报进度
    await expect(
      reportLocalScriptProgress(owner("2"), deviceId, job.id, {
        attemptId,
        status: "RUNNING",
        stage: "越权尝试",
        progress: 50,
      }),
    ).rejects.toThrow();

    expect(
      await reportLocalScriptProgress(owner("1"), deviceId, job.id, {
        attemptId,
        status: "RUNNING",
        stage: "正在精修第 1/5 张：雨晴0066.JPG",
        progress: 30,
      }),
    ).toEqual({ ok: true });

    // 4. 上传合法的预览图并在服务端压成 JPEG 入库
    const samplePng = await sharp({
      create: {
        width: 1800,
        height: 1800,
        channels: 3,
        background: { r: 210, g: 195, b: 185 },
      },
    })
      .png()
      .toBuffer();

    const previewRes = await uploadLocalScriptPreview(owner("1"), deviceId, job.id, {
      attemptId,
      fileName: "preview_01.png",
      mime: "image/png",
      base64: samplePng.toString("base64"),
      originalName: "雨晴0066_1x1.jpg",
      width: 4000,
      height: 6000,
      originalBytes: 17_000_000,
    });
    expect(previewRes.file?.mime).toBe("image/jpeg");
    expect(previewRes.file?.name).toBe("preview_01.jpg");

    // 5. 完成上报并核验 desktopState 返回完整作业视图
    const done = await completeLocalScriptJob(owner("1"), deviceId, job.id, {
      attemptId,
      ok: true,
      localOutputDir: "D:\\Desktop\\修图测试\\小序精修_20261203",
      summary: { sourceCount: 5, outputCount: 10 },
    });
    expect(done.job.status).toBe("DONE");
    expect(done.job.previewFileIds).toEqual([previewRes.file!.id]);
    expect(done.job.localOutputDir).toBe(
      "D:\\Desktop\\修图测试\\小序精修_20261203",
    );

    const state = await desktopState(owner("1"));
    expect(state.devices[0].localPythonWorker).toBe(true);
    expect(state.scriptJobs?.[0]?.id).toBe(job.id);
  });

  it("支持上级任务取消时级联停止本机脚本队列并返回 canceled 信号", async () => {
    const deviceId = await registerReadyWindowsDevice("1", "取消测试机");
    const runId = randomUUID();
    const job = await queueLocalScriptJob(owner("1"), {
      teamRunId: runId,
      employeeKind: "video",
      scriptKind: "video_edit_batch",
      params: {
        title: "短视频批量剪辑",
        inputDir: "D:\\Desktop\\视频素材",
        aspectRatio: "9:16",
      },
    });
    const polled = (await pollDesktop(owner("1"), deviceId, true, {
      localPythonWorker: true,
    })) as Row;
    await cancelLocalScriptJobsForRun("1", runId);
    const prog = await reportLocalScriptProgress(owner("1"), deviceId, job.id, {
      attemptId: polled.scriptJob.attemptId,
      status: "RUNNING",
      stage: "准备继续",
      progress: 40,
    });
    expect(prog).toEqual({ ok: false, canceled: true });
  });

  it("打通修图师与剪辑师在检测到本机助手在线时调用本地 Python 脚本并回传预览交付", async () => {
    const deviceId = await registerReadyWindowsDevice("1", "工作站电脑");

    // 场景 1：修图师本机批量修图
    const runId = randomUUID(),
      lease = randomUUID(),
      retoucherId = randomUUID();
    const retoucherProfile = {
      ...employeeTemplate("image"),
      name: "修图师",
      workModel: { mode: "fixed" as const, modelIds: ["engine/fixed"] },
    };
    const memberId = employeeMemberId(retoucherId);
    const baseSettings = defaultTeamSettings();
    const settings = {
      ...baseSettings,
      allowWeb: false,
      members: baseSettings.members.map((m) =>
        m.id === "writing"
          ? {
              ...m,
              id: memberId,
              name: "修图师",
              role: "designer" as const,
              modelMode: "fixed" as const,
              modelId: "engine/fixed",
            }
          : m,
      ),
    };
    const input = {
      id: runId,
      engine: "native" as const,
      goal: "用本地 Python 修这组图：D:\\Desktop\\修图测试",
      attachmentIds: [],
      useKnowledge: false,
      model: "engine/fixed",
      settings,
      employeeContext: {
        origin: "direct" as const,
        employeeId: retoucherId,
        employees: [{ id: retoucherId, version: 1, profile: retoucherProfile }],
        maxModelCalls: 40,
      },
      settingsVersion: 1,
    };
    await f.db!.query(
      "INSERT INTO personal_assistant_team_runs(id,user_id,request_hash,input,status,lease_id,heartbeat_at) VALUES($1,1,'hash',$2::jsonb,'PLANNING',$3,now())",
      [runId, JSON.stringify(input), lease],
    );
    await f.db!.query(
      "INSERT INTO personal_assistant_employees(id,user_id,profile) VALUES($1,1,$2::jsonb)",
      [retoucherId, JSON.stringify(retoucherProfile)],
    );
    await f.db!.query(
      "INSERT INTO personal_assistant_employee_tasks(run_id,user_id,employee_id,employee_ids,origin,max_model_calls) VALUES($1,1,$2,$3::uuid[],'direct',40)",
      [runId, retoucherId, [retoucherId]],
    );

    const previewImg = await sharp({
      create: {
        width: 400,
        height: 400,
        channels: 3,
        background: { r: 245, g: 245, b: 245 },
      },
    })
      .jpeg()
      .toBuffer();

    // 模拟本机桌面端在后台领取并完成脚本作业
    let simulatorStop = false;
    const simulator = (async () => {
      while (!simulatorStop) {
        const polled = (await pollDesktop(owner("1"), deviceId, true, {
          localPythonWorker: true,
        })) as Row;
        if (polled.scriptJob) {
          const sj = polled.scriptJob as Row;
          await uploadLocalScriptPreview(owner("1"), deviceId, sj.id, {
            attemptId: sj.attemptId,
            fileName: "preview_retouch_01.jpg",
            mime: "image/jpeg",
            base64: previewImg.toString("base64"),
            originalName: "雨晴0066_1x1.jpg",
          });
          await completeLocalScriptJob(owner("1"), deviceId, sj.id, {
            attemptId: sj.attemptId,
            ok: true,
            localOutputDir: "D:\\Desktop\\修图测试\\小序精修_20261203",
            summary: { sourceCount: 5, outputCount: 10 },
          });
          return;
        }
        await new Promise((r) => setTimeout(r, 40));
      }
    })();

    f.fetch
      .mockResolvedValueOnce(
        jsonResp({
          summary: "本机执行 Python 修图",
          steps: [
            {
              id: "retouch-local",
              title: "本机批量修图",
              memberId,
              instruction: "对 D:\\Desktop\\修图测试 执行本地 Python 精修",
              dependencies: [],
              difficulty: "standard",
              deliverable: "image",
              acceptance: ["本机生成高清成品并回传压缩预览图"],
            },
          ],
        }),
      )
      .mockResolvedValueOnce(
        Response.json({
          id: "exec-local-tool",
          model: "gpt-6.1-sol",
          choices: [
            {
              finish_reason: "tool_calls",
              message: {
                role: "assistant",
                content: null,
                tool_calls: [
                  {
                    id: "local-py-1",
                    type: "function",
                    function: {
                      name: "run_local_retouch_python",
                      arguments: JSON.stringify({
                        title: "本机批量精修",
                        inputDir: "D:\\Desktop\\修图测试",
                        outputSubdir: "",
                        outputs: ["original", "1:1"],
                        targetSize: 1600,
                        exposure: 0.04,
                        gamma: 1.0,
                        contrast: 1.06,
                        saturation: 1.04,
                        warmth: 0,
                        wrinkleSmooth: 0.35,
                        sharpen: 0.25,
                        backgroundMode: "keep",
                        maxPreviewCount: 8,
                        note: "影棚保真调色+去褶",
                      }),
                    },
                  },
                ],
              },
            },
          ],
        }),
      )
      .mockResolvedValueOnce(
        jsonResp({
          status: "completed",
          content:
            "已在本机完成 5 张原图批量精修，高清成品保存在 D:\\Desktop\\修图测试\\小序精修_20261203，并已回传压缩预览图。",
        }),
      )
      .mockResolvedValueOnce(
        jsonResp({
          accepted: true,
          review: "本机出图预览清晰、构图合理，通过验收。",
        }),
      );

    try {
      const result = await runTeamExecution(
        owner("1"),
        { id: runId, user_id: "1", input },
        lease,
        new AbortController().signal,
      );
      expect(result.status).toBe("DONE");
      expect(f.queue).not.toHaveBeenCalled();
      expect(result.artifacts[0].fileIds).toHaveLength(1);
      expect(result.artifacts[0].content).toContain("小序精修_20261203");
      const savedRun = await readTeamRun(owner("1"), runId, "employee");
      expect(savedRun.artifacts[0].files[0].mime).toBe("image/jpeg");
    } finally {
      simulatorStop = true;
      await simulator;
    }

    // 场景 2：视频师/剪辑师调用 run_local_video_python 并通过关键帧压缩预览完成交付验收
    const vRunId = randomUUID(),
      vLease = randomUUID(),
      editorId = randomUUID();
    const editorProfile = {
      ...employeeTemplate("video"),
      name: "剪辑师",
      workModel: { mode: "fixed" as const, modelIds: ["engine/fixed"] },
    };
    const vMemberId = employeeMemberId(editorId);
    const vSettings = {
      ...baseSettings,
      allowWeb: false,
      members: baseSettings.members.map((m) =>
        m.id === "writing"
          ? {
              ...m,
              id: vMemberId,
              name: "剪辑师",
              role: "video" as const,
              modelMode: "fixed" as const,
              modelId: "engine/fixed",
            }
          : m,
      ),
    };
    const vInput = {
      id: vRunId,
      engine: "native" as const,
      goal: "本机 Python 剪辑 D:\\Desktop\\拍摄素材 成 9:16",
      attachmentIds: [],
      useKnowledge: false,
      model: "engine/fixed",
      settings: vSettings,
      employeeContext: {
        origin: "direct" as const,
        employeeId: editorId,
        employees: [{ id: editorId, version: 1, profile: editorProfile }],
        maxModelCalls: 40,
      },
      settingsVersion: 1,
    };
    await f.db!.query(
      "INSERT INTO personal_assistant_team_runs(id,user_id,request_hash,input,status,lease_id,heartbeat_at) VALUES($1,1,'hash',$2::jsonb,'PLANNING',$3,now())",
      [vRunId, JSON.stringify(vInput), vLease],
    );
    await f.db!.query(
      "INSERT INTO personal_assistant_employees(id,user_id,profile) VALUES($1,1,$2::jsonb)",
      [editorId, JSON.stringify(editorProfile)],
    );
    await f.db!.query(
      "INSERT INTO personal_assistant_employee_tasks(run_id,user_id,employee_id,employee_ids,origin,max_model_calls) VALUES($1,1,$2,$3::uuid[],'direct',40)",
      [vRunId, editorId, [editorId]],
    );

    let vStop = false;
    const vSim = (async () => {
      while (!vStop) {
        const polled = (await pollDesktop(owner("1"), deviceId, true, {
          localPythonWorker: true,
        })) as Row;
        if (polled.scriptJob) {
          const sj = polled.scriptJob as Row;
          await uploadLocalScriptPreview(owner("1"), deviceId, sj.id, {
            attemptId: sj.attemptId,
            fileName: "video_preview_01.jpg",
            mime: "image/jpeg",
            base64: previewImg.toString("base64"),
            originalName: "合成成片.mp4",
          });
          await completeLocalScriptJob(owner("1"), deviceId, sj.id, {
            attemptId: sj.attemptId,
            ok: true,
            localOutputDir: "D:\\Desktop\\拍摄素材\\小序剪辑_20261203",
            summary: { sourceCount: 3, outputCount: 1 },
          });
          return;
        }
        await new Promise((r) => setTimeout(r, 40));
      }
    })();

    f.fetch
      .mockResolvedValueOnce(
        jsonResp({
          summary: "本机执行 Python 视频剪辑",
          steps: [
            {
              id: "video-local",
              title: "本机批量剪辑",
              memberId: vMemberId,
              instruction: "剪辑 D:\\Desktop\\拍摄素材 为 9:16 竖屏",
              dependencies: [],
              difficulty: "standard",
              deliverable: "video",
              acceptance: ["本机生成高清 MP4 并回传关键帧预览图"],
            },
          ],
        }),
      )
      .mockResolvedValueOnce(
        Response.json({
          id: "exec-local-video",
          model: "gpt-6.1-sol",
          choices: [
            {
              finish_reason: "tool_calls",
              message: {
                role: "assistant",
                content: null,
                tool_calls: [
                  {
                    id: "local-py-v1",
                    type: "function",
                    function: {
                      name: "run_local_video_python",
                      arguments: JSON.stringify({
                        title: "9比16批量竖屏剪辑",
                        inputDir: "D:\\Desktop\\拍摄素材",
                        outputSubdir: "",
                        aspectRatio: "9:16",
                        fitMode: "crop",
                        clips: [],
                        mergeClips: true,
                        brightness: 0,
                        contrast: 1.04,
                        saturation: 1.05,
                        mute: false,
                        fadeSec: 0,
                        maxDurationSec: 60,
                        maxPreviewCount: 4,
                        note: "9:16 竖屏成片合并",
                      }),
                    },
                  },
                ],
              },
            },
          ],
        }),
      )
      .mockResolvedValueOnce(
        jsonResp({
          status: "completed",
          content:
            "已在本机剪辑并合并完成 9:16 成片，保存在 D:\\Desktop\\拍摄素材\\小序剪辑_20261203。",
        }),
      )
      .mockResolvedValueOnce(
        jsonResp({
          accepted: true,
          review: "关键帧预览画幅准确，验收通过。",
        }),
      );

    try {
      const vResult = await runTeamExecution(
        owner("1"),
        { id: vRunId, user_id: "1", input: vInput },
        vLease,
        new AbortController().signal,
      );
      expect(vResult.state.steps[0]?.error).toBeUndefined();
      expect(vResult.status).toBe("DONE");
      expect(vResult.artifacts[0].fileIds).toHaveLength(1);
      expect(vResult.artifacts[0].content).toContain("小序剪辑_20261203");
    } finally {
      vStop = true;
      await vSim;
    }
  });

  it("支持网页远程唤醒桌面原生文件夹选择器、拦截敏感路径并上报 CPU/GPU 加速环境", async () => {
    const legacyDeviceId = await registerReadyWindowsDevice("1", "旧版电脑");
    await expect(
      requestDesktopFolderPick(owner("1"), legacyDeviceId),
    ).rejects.toMatchObject({
      status: 409,
      response: {
        error: {
          code: "DESKTOP_PICKER_UPDATE_REQUIRED",
        },
      },
    });

    // 升级至 1.5.2+ 的客户端在 poll 中上报 localFolderPicker 与 cpuCores / hwEncoder
    await pollDesktop(owner("1"), legacyDeviceId, true, {
      nativeActions: true,
      windowContinuations: true,
      localPythonWorker: true,
      localFolderPicker: true,
      localPythonEnv: {
        ready: true,
        status: "ready",
        pythonVersion: "3.12.8",
        ffmpegReady: true,
        cpuCores: 12,
        hwEncoder: "h264_nvenc",
        packages: ["numpy", "opencv-python-headless", "Pillow", "imageio-ffmpeg"],
        stage: "本机 Python 修图/剪辑环境已就绪",
      },
    });

    const stateSnapshot = await desktopState(owner("1"));
    const devView = stateSnapshot.devices.find((d) => d.id === legacyDeviceId);
    expect(devView?.localFolderPicker).toBe(true);
    expect(devView?.localPythonEnv?.cpuCores).toBe(12);
    expect(devView?.localPythonEnv?.hwEncoder).toBe("h264_nvenc");

    // 1) 正常选择合法本机目录
    const req1 = await requestDesktopFolderPick(owner("1"), legacyDeviceId);
    const pending1 = await readDesktopFolderPick(
      owner("1"),
      legacyDeviceId,
      req1.requestId,
    );
    expect(pending1.status).toBe("PENDING");

    const polled1 = (await pollDesktop(owner("1"), legacyDeviceId, true, {
      nativeActions: true,
      windowContinuations: true,
      localPythonWorker: true,
      localFolderPicker: true,
    })) as Record<string, unknown>;
    expect(polled1.pickFolderRequestId).toBe(req1.requestId);

    const opening1 = await readDesktopFolderPick(
      owner("1"),
      legacyDeviceId,
      req1.requestId,
    );
    expect(opening1.status).toBe("OPENING");

    await completeDesktopFolderPick(owner("1"), legacyDeviceId, {
      requestId: req1.requestId,
      canceled: false,
      path: "D:\\Desktop\\秋冬新品原片\\",
      error: "",
    });
    const done1 = await readDesktopFolderPick(
      owner("1"),
      legacyDeviceId,
      req1.requestId,
    );
    expect(done1.status).toBe("DONE");
    expect(done1.path).toBe("D:\\Desktop\\秋冬新品原片");

    // 2) 选择敏感系统目录被后端二次拦截
    const req2 = await requestDesktopFolderPick(owner("1"), legacyDeviceId);
    await completeDesktopFolderPick(owner("1"), legacyDeviceId, {
      requestId: req2.requestId,
      canceled: false,
      path: "C:\\Windows\\System32",
      error: "",
    });
    const failed2 = await readDesktopFolderPick(
      owner("1"),
      legacyDeviceId,
      req2.requestId,
    );
    expect(failed2.status).toBe("FAILED");
    expect(failed2.path).toBe("");

    // 3) 控体积参数 maxFileKb 契约校验
    const parsedParams = localRetouchParamsSchema.parse({
      title: "唯品会主图控体积精修",
      inputDir: "D:\\Desktop\\秋冬新品原片",
      maxFileKb: 480,
    });
    expect(parsedParams.maxFileKb).toBe(480);

    // 4) 带引号的本机文件夹路径提取与离线/未授权精准诊断（防大模型误导用户上传原图）
    const extracted = extractLocalWindowsDirFromGoal(
      '修这组图，按 3:4 比例输出，本机图片文件夹路径："D:\\Desktop\\新建文件夹"',
    );
    expect(extracted).toBe("D:\\Desktop\\新建文件夹");

    // 账号 2 无在线桌面端 -> 精准返回 OFFLINE 连接小序桌面端指引
    const offlineGap = await diagnoseLocalPythonDeviceGap(
      "2",
      "D:\\Desktop\\新建文件夹",
    );
    expect(offlineGap.code).toBe("OFFLINE");
    expect(offlineGap.message).toContain("小序 Windows 桌面端");
    expect(offlineGap.message).toContain("D:\\Desktop\\新建文件夹");

    // 账号 1 撤销跨窗口授权但仍在线 -> 精准返回 NEEDS_AUTH 授权指引
    await setDesktopAuthorization(owner("1"), legacyDeviceId, false);
    const unauthGap = await diagnoseLocalPythonDeviceGap(
      "1",
      "D:\\Desktop\\新建文件夹",
    );
    expect(unauthGap.code).toBe("NEEDS_AUTH");
    expect(unauthGap.message).toContain("尚未开启本机执行授权");
  });

  it("支持宽容归一化工具参数并在本机目录修图步骤屏蔽云端 generate_image 干扰", async () => {
    const normalized = normalizeLocalScriptToolArgs(
      "retouch_batch",
      {
        title: "3比4电商精修",
        outputs: "3:4",
        targetSize: "1200",
        exposure: "0.04",
        unknownField: "ignored",
      },
      "D:\\Desktop\\新建文件夹",
    );
    expect(normalized).toEqual({
      title: "3比4电商精修",
      inputDir: "D:\\Desktop\\新建文件夹",
      outputs: ["3:4"],
      targetSize: 1200,
      exposure: 0.04,
    });
    expect(() => localRetouchParamsSchema.parse(normalized)).not.toThrow();

    const deviceId = await registerReadyWindowsDevice("1", "主修图机");
    const runId = randomUUID(),
      lease = randomUUID(),
      designerId = randomUUID();
    const designerProfile = {
      ...employeeTemplate("image"),
      name: "修图师",
      workModel: { mode: "fixed" as const, modelIds: ["engine/fixed"] },
    };
    const memberId = employeeMemberId(designerId);
    const baseSettings = defaultTeamSettings();
    const settings = {
      ...baseSettings,
      allowWeb: false,
      members: baseSettings.members.map((m) =>
        m.id === "writing"
          ? {
              ...m,
              id: memberId,
              name: "修图师",
              role: "designer" as const,
              modelMode: "fixed" as const,
              modelId: "engine/fixed",
            }
          : m,
      ),
    };
    const input = {
      id: runId,
      engine: "native" as const,
      goal: '按知识库修图规范精修本机目录 "D:\\Desktop\\新建文件夹"，按 3:4 输出',
      attachmentIds: [],
      useKnowledge: false,
      model: "engine/fixed",
      settings,
      employeeContext: {
        origin: "direct" as const,
        employeeId: designerId,
        employees: [{ id: designerId, version: 1, profile: designerProfile }],
        maxModelCalls: 40,
      },
      settingsVersion: 1,
    };
    await f.db!.query(
      "INSERT INTO personal_assistant_team_runs(id,user_id,request_hash,input,status,lease_id,heartbeat_at) VALUES($1,1,'hash2',$2::jsonb,'PLANNING',$3,now())",
      [runId, JSON.stringify(input), lease],
    );
    await f.db!.query(
      "INSERT INTO personal_assistant_employees(id,user_id,profile) VALUES($1,1,$2::jsonb)",
      [designerId, JSON.stringify(designerProfile)],
    );
    await f.db!.query(
      "INSERT INTO personal_assistant_employee_tasks(run_id,user_id,employee_id,employee_ids,origin,max_model_calls) VALUES($1,1,$2,$3::uuid[],'direct',40)",
      [runId, designerId, [designerId]],
    );

    const previewImg = await sharp({
      create: {
        width: 900,
        height: 1200,
        channels: 3,
        background: { r: 210, g: 208, b: 205 },
      },
    })
      .jpeg()
      .toBuffer();

    let stopSim = false;
    const sim = (async () => {
      while (!stopSim) {
        const polled = (await pollDesktop(owner("1"), deviceId, true, {
          localPythonWorker: true,
        })) as Row;
        if (polled.scriptJob) {
          const sj = polled.scriptJob as Row;
          await uploadLocalScriptPreview(owner("1"), deviceId, sj.id, {
            attemptId: sj.attemptId,
            fileName: "preview_01_0126.jpg",
            mime: "image/jpeg",
            base64: previewImg.toString("base64"),
            originalName: "0126_3x4.jpg",
          });
          await completeLocalScriptJob(owner("1"), deviceId, sj.id, {
            attemptId: sj.attemptId,
            ok: true,
            localOutputDir: "D:\\Desktop\\新建文件夹\\小序精修_3比4",
            summary: { sourceCount: 20, outputCount: 20 },
          });
          return;
        }
        await new Promise((r) => setTimeout(r, 40));
      }
    })();

    let executeToolsObserved: string[] = [];
    f.fetch
      .mockImplementationOnce(async () =>
        jsonResp({
          summary: "本机执行 3:4 批量精修",
          steps: [
            {
              id: "retouch-3x4",
              title: "本机3比4精修",
              memberId,
              instruction: "对 D:\\Desktop\\新建文件夹 执行 3:4 精修",
              dependencies: [],
              difficulty: "standard",
              deliverable: "image",
              acceptance: ["本机生成 3:4 成品并回传预览图"],
            },
          ],
        }),
      )
      .mockImplementationOnce(async (_url, init) => {
        const body = JSON.parse(String((init as RequestInit)?.body || "{}")) as {
          tools?: Array<{ function?: { name?: string } }>;
        };
        executeToolsObserved = (body.tools || []).map((t) =>
          String(t.function?.name || ""),
        );
        return Response.json({
          id: "exec-local-retouch-min",
          model: "gpt-6.1-sol",
          choices: [
            {
              finish_reason: "tool_calls",
              message: {
                role: "assistant",
                content: null,
                tool_calls: [
                  {
                    id: "local-py-min",
                    type: "function",
                    function: {
                      name: "run_local_retouch_python",
                      // 故意省略部分可选参数并传入冗余字段，验证归一化逻辑
                      arguments: JSON.stringify({
                        title: "新建文件夹 3:4 精修",
                        outputs: ["3:4"],
                        extraUnused: true,
                      }),
                    },
                  },
                ],
              },
            },
          ],
        });
      })
      .mockImplementationOnce(async () =>
        jsonResp({
          status: "completed",
          content:
            "已完成 D:\\Desktop\\新建文件夹 的 20 张图片 3:4 精修，成品保存在 D:\\Desktop\\新建文件夹\\小序精修_3比4。",
        }),
      )
      .mockImplementationOnce(async () =>
        jsonResp({
          accepted: true,
          review: "抽样预览图 3:4 构图准确、面料清晰，验收通过。",
        }),
      );

    try {
      const result = await runTeamExecution(
        owner("1"),
        { id: runId, user_id: "1", input },
        lease,
        new AbortController().signal,
      );
      expect(result.status).toBe("DONE");
      expect(executeToolsObserved).toContain("run_local_retouch_python");
      expect(executeToolsObserved).not.toContain("generate_image");
      expect(result.artifacts[0].content).toContain("小序精修_3比4");
    } finally {
      stopSim = true;
      await sim;
    }
  });

  it("支持参考拆解修图参数归一化与参考图元数据 Schema 校验", () => {
    const normalized = normalizeLocalScriptToolArgs(
      "retouch_batch",
      {
        title: "参考拆解批量精修",
        outputs: ["3:4", "1:1", "white_bg"],
        backgroundMode: "clean_light",
        referenceMode: "reference_guided",
        referenceImage: "  \"精修_雨晴0066.JPG.png\"  ",
      },
      "D:\\Users\\Administrator\\Desktop\\修图测试",
    );
    expect(normalized).toEqual({
      title: "参考拆解批量精修",
      inputDir: "D:\\Users\\Administrator\\Desktop\\修图测试",
      outputs: ["3:4", "1:1", "white_bg"],
      backgroundMode: "clean_light",
      referenceMode: "reference_guided",
      referenceImage: "精修_雨晴0066.JPG.png",
    });
    const parsed = localRetouchParamsSchema.parse({
      ...normalized,
      referenceImageBase64: "AAAA",
      referenceImageName: "标杆样张.png",
    });
    expect(parsed.referenceMode).toBe("reference_guided");
    expect(parsed.referenceImage).toBe("精修_雨晴0066.JPG.png");
    expect(parsed.referenceImageName).toBe("标杆样张.png");

    // 非法 referenceMode 自动回退 auto
    const fallbackNorm = normalizeLocalScriptToolArgs(
      "retouch_batch",
      {
        title: "默认参考拆解",
        outputs: ["3:4"],
        referenceMode: "invalid_mode",
        engine: "invalid_engine",
      },
      "D:\\Desktop\\修图测试",
    );
    expect(fallbackNorm.referenceMode).toBe("auto");
    expect(fallbackNorm.engine).toBe("local");

    // 双引擎 ai_cloud 参数归一化
    const aiCloudNorm = normalizeLocalScriptToolArgs(
      "retouch_batch",
      {
        title: "AI深度商业精修",
        outputs: ["3:4", "1:1"],
        engine: "ai_cloud",
        aiPromptHint: "收顺耳后碎发并平整羽绒服大褶皱",
        maxAiImages: "15",
      },
      "D:\\Desktop\\修图测试",
    );
    expect(aiCloudNorm).toEqual({
      title: "AI深度商业精修",
      inputDir: "D:\\Desktop\\修图测试",
      outputs: ["3:4", "1:1"],
      engine: "ai_cloud",
      aiPromptHint: "收顺耳后碎发并平整羽绒服大褶皱",
      maxAiImages: 15,
    });
    expect(() => localRetouchParamsSchema.parse(aiCloudNorm)).not.toThrow();

    // 智能混合模式 hybrid + 渠道预设 + 零跳色 + 对比图归一化
    const hybridNorm = normalizeLocalScriptToolArgs(
      "retouch_batch",
      {
        title: "混合模式旗舰精修",
        outputs: ["3:4", "1:1", "white_bg"],
        engine: "hybrid",
        hybridHeroCount: "3",
        channelPreset: "vipshop",
        seriesLock: true,
        includeBeforeAfter: true,
      },
      "D:\\Desktop\\修图测试",
    );
    expect(hybridNorm).toEqual({
      title: "混合模式旗舰精修",
      inputDir: "D:\\Desktop\\修图测试",
      outputs: ["3:4", "1:1", "white_bg"],
      engine: "hybrid",
      hybridHeroCount: 3,
      channelPreset: "vipshop",
      seriesLock: true,
      includeBeforeAfter: true,
    });
    expect(() => localRetouchParamsSchema.parse(hybridNorm)).not.toThrow();
  });

  it("桌面端流式下载 AI 精修成品接口严格校白名单防越权", async () => {
    const deviceId = await registerReadyWindowsDevice("1", "双引擎修图机");
    const pngBuf = await sharp({
      create: { width: 64, height: 64, channels: 3, background: { r: 165, g: 162, b: 168 } },
    })
      .jpeg({ quality: 90 })
      .toBuffer();

    const prepJob = await queueLocalScriptJob(owner("1"), {
      deviceId,
      employeeKind: "image",
      scriptKind: "retouch_batch",
      params: {
        title: "采集原片",
        inputDir: "D:\\Desktop\\修图测试",
        outputs: ["3:4"],
        engine: "ai_cloud",
        aiStage: "prepare_sources",
      },
    });
    const polledPrep = (await pollDesktop(owner("1"), deviceId, true, {
      localPythonWorker: true,
    })) as Row;
    const attemptId = String((polledPrep.scriptJob as Row).attemptId);
    const uploaded = await uploadLocalScriptPreview(owner("1"), deviceId, prepJob.id, {
      attemptId,
      fileName: "aisrc_01_0066.jpg",
      mime: "image/jpeg",
      base64: pngBuf.toString("base64"),
      originalName: "__AI_SRC__:雨晴0066.JPG",
    });
    const allowedFileId = (uploaded as { fileId?: string; file?: { id?: string } }).fileId || (uploaded as { file?: { id?: string } }).file?.id;
    expect(allowedFileId).toBeTruthy();

    await completeLocalScriptJob(owner("1"), deviceId, prepJob.id, {
      attemptId,
      ok: true,
      localOutputDir: "D:\\Desktop\\修图测试",
      summary: { aiStage: "prepare_sources" },
    });

    const finalJob = await queueLocalScriptJob(owner("1"), {
      deviceId,
      employeeKind: "image",
      scriptKind: "retouch_batch",
      params: {
        title: "AI精修回写本机",
        inputDir: "D:\\Desktop\\修图测试",
        outputs: ["3:4"],
        engine: "ai_cloud",
        aiStage: "finalize_ai_outputs",
        aiRefinedAssets: [{ sourceName: "雨晴0066.JPG", fileId: allowedFileId! }],
      },
    });

    const asset = await downloadLocalScriptJobAsset(
      owner("1"),
      deviceId,
      finalJob.id,
      allowedFileId!,
    );
    expect(asset.buffer.length).toBeGreaterThan(100);
    expect(asset.mime).toBe("image/jpeg");

    // 非白名单 fileId 必须拒绝 403
    let rejectedErr: unknown;
    try {
      await downloadLocalScriptJobAsset(owner("1"), deviceId, finalJob.id, randomUUID());
    } catch (e) {
      rejectedErr = e;
    }
    expect(rejectedErr).toBeTruthy();
    expect((rejectedErr as { getStatus?: () => number }).getStatus?.()).toBe(403);
    expect(JSON.stringify((rejectedErr as { getResponse?: () => unknown }).getResponse?.())).toContain("白名单");
  });

  it("严格校验方案驱动视频剪辑参数并支持宽容归一化与越界钳位", () => {
    // 1. 拦截分镜中的非法穿越路径
    expect(() =>
      localVideoEditParamsSchema.parse({
        title: "越权分镜测试",
        inputDir: "D:\\Desktop\\手机视频",
        editMode: "plan_driven",
        editPlan: {
          videos: [
            {
              shots: [
                { fileName: "..\\secret.mp4", startSec: 0, durationSec: 2.5 },
              ],
            },
          ],
        },
      }),
    ).toThrow();

    // 2. 归一化清洗新增 5 大剪辑能力参数与越界钳位
    const normPlan = normalizeLocalScriptToolArgs(
      "video_edit_batch",
      {
        title: "秋冬大衣方案驱动剪辑",
        editMode: "plan_driven",
        hdrMode: "fast",
        beatSync: "true",
        colorPreset: "teal_orange",
        filterIntensity: 1.8, // 应钳位至 1.0
        effect: "focus_in",
        subtitleStyle: "hormozi_pop",
        adjust: {
          exposure: 0.9, // 应钳位至 0.4
          temperature: 0.35,
          highlights: -0.25,
          shadows: 0.2,
          sharpen: 0.4,
          extraNoiseKey: "ignored",
        },
        subtitles: [
          { startSec: 0.2, endSec: 2.8, text: "秋冬高定大衣实拍", style: "hormozi_pop", position: "bottom" },
          { startSec: 3.0, endSec: 2.0, text: "非法时间倒置字幕" }, // 应过滤
        ],
        editPlan: {
          concept: "6镜头快节奏开场拉焦+BGM踩点切换",
          bpm: 120,
          beatSync: true,
          globalFilter: "fashion_editorial",
          videos: [
            {
              outputName: "大片01.mp4",
              titleText: "高定显瘦大衣",
              bgmStyle: "fashion_house",
              shots: [
                {
                  fileName: "IMG_0554.MOV",
                  startSec: 2.0,
                  durationSec: 2.5,
                  speed: 1.05,
                  motion: "pop_in",
                  effect: "focus_in",
                  transition: "fadewhite",
                  transitionSec: 0.32,
                  subtitle: "版型超挺括",
                  titleOverlay: "必入经典款",
                  unusedField: 123,
                },
              ],
            },
          ],
        },
      },
      "D:\\Desktop\\手机视频",
    );

    expect(normPlan.filterIntensity).toBe(1);
    expect((normPlan.adjust as Record<string, number>).exposure).toBe(0.4);
    expect((normPlan.adjust as Record<string, unknown>).extraNoiseKey).toBeUndefined();
    expect(normPlan.subtitles as unknown[]).toHaveLength(1);
    const parsed = localVideoEditParamsSchema.parse(normPlan);
    expect(parsed.editMode).toBe("plan_driven");
    expect(parsed.editPlan?.videos[0]?.shots[0]?.effect).toBe("focus_in");
    expect(parsed.editPlan?.videos[0]?.shots[0]?.titleOverlay).toBe("必入经典款");
  });

  it("支持视频师先 probe_only 侦察素材再 plan_driven 方案驱动剪辑两阶段交付", async () => {
    const deviceId = await registerReadyWindowsDevice("1", "剪辑工作站");
    const runId = randomUUID();
    const lease = randomUUID();
    const editorId = randomUUID();
    const editorProfile = {
      ...employeeTemplate("video"),
      name: "视频师",
      workModel: { mode: "fixed" as const, modelIds: ["engine/fixed"] },
    };
    const vMemberId = employeeMemberId(editorId);
    const baseSettings = defaultTeamSettings();
    const settings = {
      ...baseSettings,
      allowWeb: false,
      members: baseSettings.members.map((m) =>
        m.id === "writing"
          ? {
              ...m,
              id: vMemberId,
              name: "视频师",
              role: "video" as const,
              modelMode: "fixed" as const,
              modelId: "engine/fixed",
            }
          : m,
      ),
    };
    const input = {
      id: runId,
      engine: "native" as const,
      goal: "先出剪辑方案，再按方案剪辑 D:\\Desktop\\手机视频",
      attachmentIds: [],
      useKnowledge: false,
      model: "engine/fixed",
      settings,
      employeeContext: {
        origin: "direct" as const,
        employeeId: editorId,
        employees: [{ id: editorId, version: 1, profile: editorProfile }],
        maxModelCalls: 40,
      },
      settingsVersion: 1,
    };
    await f.db!.query(
      "INSERT INTO personal_assistant_team_runs(id,user_id,request_hash,input,status,lease_id,heartbeat_at) VALUES($1,1,'hash',$2::jsonb,'PLANNING',$3,now())",
      [runId, JSON.stringify(input), lease],
    );
    await f.db!.query(
      "INSERT INTO personal_assistant_employees(id,user_id,profile) VALUES($1,1,$2::jsonb)",
      [editorId, JSON.stringify(editorProfile)],
    );
    await f.db!.query(
      "INSERT INTO personal_assistant_employee_tasks(run_id,user_id,employee_id,employee_ids,origin,max_model_calls) VALUES($1,1,$2,$3::uuid[],'direct',40)",
      [runId, editorId, [editorId]],
    );

    const previewImg = await sharp({
      create: { width: 320, height: 320, channels: 3, background: { r: 220, g: 210, b: 205 } },
    })
      .jpeg()
      .toBuffer();

    const observedModes: string[] = [];
    let stopSim = false;
    const sim = (async () => {
      while (!stopSim) {
        const polled = (await pollDesktop(owner("1"), deviceId, true, {
          localPythonWorker: true,
        })) as Row;
        if (polled.scriptJob) {
          const sj = polled.scriptJob as Row;
          const p = (sj.params || {}) as Record<string, unknown>;
          const mode = String(p.editMode || "montage");
          observedModes.push(mode);
          if (mode === "probe_only") {
            await uploadLocalScriptPreview(owner("1"), deviceId, sj.id, {
              attemptId: sj.attemptId,
              fileName: "media_overview.jpg",
              mime: "image/jpeg",
              base64: previewImg.toString("base64"),
              originalName: "素材总览.jpg",
            });
            await completeLocalScriptJob(owner("1"), deviceId, sj.id, {
              attemptId: sj.attemptId,
              ok: true,
              localOutputDir: "D:\\Desktop\\手机视频",
              summary: {
                editMode: "probe_only",
                sourceCount: 2,
                outputCount: 0,
                videoEncoder: "h264_nvenc",
                hardwareAccelerated: true,
                mediaInventory: [
                  { fileName: "IMG_0554.MOV", durationSec: 16.6, width: 2160, height: 3840, isHdr: true },
                  { fileName: "IMG_0553.MOV", durationSec: 22.0, width: 2160, height: 3840, isHdr: true },
                ],
              },
            });
          } else {
            await uploadLocalScriptPreview(owner("1"), deviceId, sj.id, {
              attemptId: sj.attemptId,
              fileName: "video_preview_01.jpg",
              mime: "image/jpeg",
              base64: previewImg.toString("base64"),
              originalName: "时尚大片_01.mp4",
            });
            await completeLocalScriptJob(owner("1"), deviceId, sj.id, {
              attemptId: sj.attemptId,
              ok: true,
              localOutputDir: "D:\\Desktop\\手机视频\\小序剪辑_方案驱动",
              summary: {
                editMode: "plan_driven",
                sourceCount: 2,
                outputCount: 1,
                videoEncoder: "h264_nvenc",
                hardwareAccelerated: true,
                editPlanSummary: "2镜头卡点成片",
              },
            });
          }
        }
        await new Promise((r) => setTimeout(r, 35));
      }
    })();

    f.fetch
      .mockResolvedValueOnce(
        jsonResp({
          summary: "先侦察素材并制定方案，再驱动本机剪辑",
          steps: [
            {
              id: "video-plan-driven",
              title: "方案驱动剪辑",
              memberId: vMemberId,
              instruction: "先探测 D:\\Desktop\\手机视频 素材再按方案剪辑",
              dependencies: [],
              difficulty: "standard",
              deliverable: "video",
              acceptance: ["输出剪辑方案并完成高清成片渲染"],
            },
          ],
        }),
      )
      .mockResolvedValueOnce(
        Response.json({
          id: "round-0-probe",
          model: "gpt-6.1-sol",
          choices: [
            {
              finish_reason: "tool_calls",
              message: {
                role: "assistant",
                content: null,
                tool_calls: [
                  {
                    id: "call-probe",
                    type: "function",
                    function: {
                      name: "run_local_video_python",
                      arguments: JSON.stringify({
                        title: "侦察手机视频目录",
                        inputDir: "D:\\Desktop\\手机视频",
                        editMode: "probe_only",
                      }),
                    },
                  },
                ],
              },
            },
          ],
        }),
      )
      .mockResolvedValueOnce(
        Response.json({
          id: "round-1-plan",
          model: "gpt-6.1-sol",
          choices: [
            {
              finish_reason: "tool_calls",
              message: {
                role: "assistant",
                content: null,
                tool_calls: [
                  {
                    id: "call-plan",
                    type: "function",
                    function: {
                      name: "run_local_video_python",
                      arguments: JSON.stringify({
                        title: "执行方案驱动剪辑",
                        inputDir: "D:\\Desktop\\手机视频",
                        editMode: "plan_driven",
                        editPlan: {
                          concept: "高级冷暖杂志风+动态花字",
                          bpm: 120,
                          beatSync: true,
                          globalFilter: "fashion_editorial",
                          videos: [
                            {
                              outputName: "时尚大片_01.mp4",
                              titleText: "2026 秋冬新品",
                              bgmStyle: "fashion_house",
                              shots: [
                                {
                                  fileName: "IMG_0554.MOV",
                                  startSec: 2.0,
                                  durationSec: 2.5,
                                  motion: "pop_in",
                                  effect: "focus_in",
                                  subtitle: "开场拉焦特写",
                                },
                                {
                                  fileName: "IMG_0553.MOV",
                                  startSec: 1.5,
                                  durationSec: 2.5,
                                  motion: "zoom_in",
                                  effect: "sharpen_pop",
                                  transition: "fadewhite",
                                  transitionSec: 0.32,
                                  subtitle: "全身走秀展示",
                                },
                              ],
                            },
                          ],
                        },
                      }),
                    },
                  },
                ],
              },
            },
          ],
        }),
      )
      .mockResolvedValueOnce(
        jsonResp({
          status: "completed",
          content: "已完成素材侦察与方案驱动剪辑，输出目录 D:\\Desktop\\手机视频\\小序剪辑_方案驱动，硬件编码器 h264_nvenc。",
        }),
      )
      .mockResolvedValueOnce(
        jsonResp({
          accepted: true,
          review: "先侦察再按方案驱动剪辑完成，验收通过。",
        }),
      );

    try {
      const res = await runTeamExecution(
        owner("1"),
        { id: runId, user_id: "1", input },
        lease,
        new AbortController().signal,
      );
      expect(res.status).toBe("DONE");
      expect(observedModes).toEqual(["probe_only", "plan_driven"]);
      expect(res.artifacts[0].content).toContain("h264_nvenc");
    } finally {
      stopSim = true;
      await sim;
    }
  });

  it("用户未提供本机路径时不暴露本机修图工具也不注入示例路径，防止模型编造 D:\\Desktop\\修图测试", async () => {
    const deviceId = await registerReadyWindowsDevice("1", "在线桌面机");
    const runId = randomUUID();
    const lease = randomUUID();
    const retoucherId = randomUUID();
    const retoucherProfile = {
      ...employeeTemplate("image"),
      name: "修图师",
      workModel: { mode: "fixed" as const, modelIds: ["engine/fixed"] },
    };
    const memberId = employeeMemberId(retoucherId);
    const baseSettings = defaultTeamSettings();
    const settings = {
      ...baseSettings,
      allowWeb: false,
      members: baseSettings.members.map((m) =>
        m.id === "writing"
          ? {
              ...m,
              id: memberId,
              name: "修图师",
              role: "designer" as const,
              modelMode: "fixed" as const,
              modelId: "engine/fixed",
            }
          : m,
      ),
    };
    const input = {
      id: runId,
      engine: "native" as const,
      goal: "按知识库规范精修商品主图，输出 9:16、2K 高清成品",
      attachmentIds: [],
      useKnowledge: false,
      model: "engine/fixed",
      settings,
      employeeContext: {
        origin: "direct" as const,
        employeeId: retoucherId,
        employees: [{ id: retoucherId, version: 1, profile: retoucherProfile }],
        maxModelCalls: 40,
      },
      settingsVersion: 1,
    };
    await f.db!.query(
      "INSERT INTO personal_assistant_team_runs(id,user_id,request_hash,input,status,lease_id,heartbeat_at) VALUES($1,1,'hash-nolocal',$2::jsonb,'PLANNING',$3,now())",
      [runId, JSON.stringify(input), lease],
    );
    await f.db!.query(
      "INSERT INTO personal_assistant_employees(id,user_id,profile) VALUES($1,1,$2::jsonb)",
      [retoucherId, JSON.stringify(retoucherProfile)],
    );
    await f.db!.query(
      "INSERT INTO personal_assistant_employee_tasks(run_id,user_id,employee_id,employee_ids,origin,max_model_calls) VALUES($1,1,$2,$3::uuid[],'direct',40)",
      [runId, retoucherId, [retoucherId]],
    );

    f.fetch
      .mockResolvedValueOnce(
        jsonResp({
          summary: "需要用户提供待修原图或选择本机文件夹",
          steps: [
            {
              id: "need-source",
              title: "确认待修原图来源",
              memberId,
              instruction: "请确认待修原图附件或本机文件夹路径",
              dependencies: [],
              difficulty: "standard",
              deliverable: "text",
              acceptance: ["明确告知用户提供原图"],
            },
          ],
        }),
      )
      .mockResolvedValueOnce(
        jsonResp({
          status: "needs_user",
          content: "请先上传需要精修的原图附件，或点击下方「本机文件夹」选择电脑目录。",
        }),
      );

    await runTeamExecution(
      owner("1"),
      { id: runId, user_id: "1", input },
      lease,
      new AbortController().signal,
    );

    const requestBodies = f.fetch.mock.calls.map((call) =>
      String(call[1]?.body || ""),
    );
    expect(requestBodies.length).toBeGreaterThanOrEqual(2);
    for (const body of requestBodies) {
      expect(body).not.toContain("D:\\\\Desktop\\\\修图测试");
      expect(body).not.toContain("localDesktopPython");
      const parsed = JSON.parse(body) as {
        tools?: Array<{ function?: { name?: string } }>;
      };
      const toolNames = (parsed.tools || []).map((t) => t.function?.name || "");
      expect(toolNames).not.toContain("run_local_retouch_python");
      expect(toolNames).not.toContain("run_local_video_python");
      expect(toolNames).not.toContain("run_local_silent_python");
    }
    // 确认未向在线桌面端派发任何幻觉路径脚本作业
    const polled = (await pollDesktop(owner("1"), deviceId, true, {
      localPythonWorker: true,
    })) as Row;
    expect(polled.scriptJob).toBeNull();
  });
});
