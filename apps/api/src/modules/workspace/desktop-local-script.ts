import {
  batchCommands,
  batchRequest,
  findCliCommandBySyntax,
  workCommands,
} from "../../../../../packages/contracts/src/workspace-cli.js";
import { randomUUID } from "node:crypto";
import { basename } from "node:path";
import { z } from "zod";
import {
  db,
  one,
  rows,
  type Row,
  type Tx,
} from "../../../../../packages/database/src/index.js";
import {
  desktopFolderPickReportSchema,
  desktopFolderPickStateSchema,
  isValidLocalWindowsDir,
  localPythonEnvSchema,
  localRetouchParamsSchema,
  localScriptCompleteSchema,
  localScriptPreviewUploadSchema,
  localScriptProgressSchema,
  localSilentDataParamsSchema,
  localVideoEditParamsSchema,
  type DesktopFolderPickState,
  type DesktopPolledScriptJob,
  type LocalPythonEnvState,
  type LocalScriptJobView,
  type LocalScriptKind,
} from "../../../../../packages/contracts/src/desktop-local-script.js";
import { fail, parse, type Context } from "../../core.js";
import { requireAssistant } from "./assistant-memory.js";
import { openAgentImage, ownedAgentFiles, saveAgentFile } from "./agent-files.js";

function isMissingSchemaError(error: unknown): boolean {
  const code =
    typeof error === "object" && error !== null && "code" in error
      ? String((error as { code?: unknown }).code || "")
      : "";
  if (code === "42P01" || code === "42703") return true;
  const msg = error instanceof Error ? error.message : String(error || "");
  return /does not exist|assistant_desktop_script_jobs|assistant_cli_executions|assistant_desktop_workspace_grants|workspace_grant_root|local_python_worker|setup_python_requested_at|local_folder_picker|folder_pick_state/i.test(
    msg,
  );
}

export function localScriptJobView(row: Row): LocalScriptJobView {
  return {
    id: String(row.id),
    deviceId: String(row.device_id),
    teamRunId: row.team_run_id ? String(row.team_run_id) : null,
    employeeKind: row.employee_kind as LocalScriptJobView["employeeKind"],
    scriptKind: row.script_kind as LocalScriptKind,
    title: String(row.title || ""),
    status: row.status as LocalScriptJobView["status"],
    stage: String(row.stage || ""),
    progress: Number(row.progress || 0),
    localOutputDir: String(row.local_output_dir || ""),
    resultSummary:
      row.result_summary && typeof row.result_summary === "object"
        ? (row.result_summary as Record<string, unknown>)
        : {},
    previewFileIds: Array.isArray(row.preview_file_ids)
      ? row.preview_file_ids.map(String)
      : [],
    errorNote: String(row.error_note || ""),
    createdAt: new Date(row.created_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString(),
  };
}

export type ReadyLocalPythonDevice = {
  id: string;
  name: string;
  localPythonEnv: LocalPythonEnvState;
  localFolderPicker?: boolean;
};

/** 从任务指令文本中提取用户提供的本机 Windows 文件夹绝对路径（忽略引号包裹） */
export function extractLocalWindowsDirFromGoal(goal: string): string | null {
  if (typeof goal !== "string" || !goal.trim()) return null;
  const quotedMatch = goal.match(/["'「『]([A-Za-z]:\\[^"'」』\r\n]+)["'」』]/u);
  const candidateRaw = quotedMatch
    ? quotedMatch[1]
    : goal.match(/([A-Za-z]:\\[^\s"'，。；,;）)\r\n]+)/u)?.[1];
  if (!candidateRaw) return null;
  const cleaned = candidateRaw.trim().replace(/\\+$/, "");
  return isValidLocalWindowsDir(cleaned) ? cleaned : null;
}

/** 当任务包含本机路径但未找到就绪桌面助手时，精准诊断原因（离线 / 未授权 / 旧版本）并生成明确操作指引 */
export async function diagnoseLocalPythonDeviceGap(
  userId: string,
  detectedDir: string,
): Promise<{
  code: "OFFLINE" | "NEEDS_AUTH" | "NEEDS_UPDATE";
  message: string;
}> {
  try {
    const onlineWin = await one(
      db,
      `SELECT id, name, authorization_id, coalesce(local_python_worker, false) AS local_python_worker
       FROM public.assistant_desktop_devices
       WHERE user_id = $1::bigint
         AND platform = 'windows'
         AND token_hash IS NOT NULL
         AND revoked_at IS NULL
         AND expires_at > now()
         AND last_seen_at > now() - interval '25 seconds'
       ORDER BY assistant_default DESC, last_seen_at DESC
       LIMIT 1`,
      userId,
    );
    if (onlineWin) {
      const devName = String(onlineWin.name || "Windows 电脑");
      if (!onlineWin.local_python_worker) {
        return {
          code: "NEEDS_UPDATE",
          message: `已识别到本机文件夹路径「${detectedDir}」，但当前在线的小序桌面端（${devName}）版本较旧，尚未支持本机 Python 多核极速修图/剪辑。请在工作台「我的电脑」面板下载更新最新版小序桌面端（v1.5.2+）并重新打开，随后点击下方「在中栏补充资料」回复「继续」即可直接在本机零上传处理。`,
        };
      }
      if (!onlineWin.authorization_id) {
        return {
          code: "NEEDS_AUTH",
          message: `已识别到本机文件夹路径「${detectedDir}」，且检测到你的小序桌面端（${devName}）已在线，但尚未开启本机执行授权。请在小序桌面端（或工作台右上角「我的电脑」）点击一次允许本机操作授权，完成后点击下方「在中栏补充资料」回复「继续」，即可直接在本机零上传极速处理（无需上传图片附件）。`,
        };
      }
    }
  } catch (error) {
    if (!isMissingSchemaError(error)) throw error;
  }

  return {
    code: "OFFLINE",
    message: `已识别到本机文件夹路径「${detectedDir}」，但当前未检测到在线的「小序 Windows 桌面端」。本系统支持原片零上传、直接在本机多核/显卡加速修图与剪辑：请先打开电脑上的「小序桌面端」并登录连接本机（如尚未安装，可在工作台「我的电脑」下载最新版小序桌面端 xuti-desktop.zip 并开启授权），连接成功后直接点击下方「在中栏补充资料」回复「已连接，继续」即可立即在本机执行（若当前不便运行桌面端，也可直接上传原图附件走云端处理）。`,
  };
}

/** 查找当前账号在线、已记住授权且具备本机 Python 执行能力的 Windows 桌面设备 */
export async function findReadyLocalPythonDevice(
  userId: string,
): Promise<ReadyLocalPythonDevice | null> {
  try {
    const row = await one(
      db,
      `SELECT id, name, local_python_env
       FROM public.assistant_desktop_devices
       WHERE user_id = $1::bigint
         AND platform = 'windows'
         AND token_hash IS NOT NULL
         AND revoked_at IS NULL
         AND expires_at > now()
         AND authorization_id IS NOT NULL
         AND local_python_worker = true
         AND last_seen_at > now() - interval '25 seconds'
       ORDER BY assistant_default DESC, last_seen_at DESC
       LIMIT 1`,
      userId,
    );
    if (!row) return null;
    const parsedEnv = localPythonEnvSchema.safeParse(row.local_python_env);
    return {
      id: String(row.id),
      name: String(row.name || "Windows 电脑"),
      localPythonEnv: parsedEnv.success ? parsedEnv.data : { ready: false },
    };
  } catch (error) {
    if (isMissingSchemaError(error)) return null;
    throw error;
  }
}

/** 网页端触发已连接桌面端立即自动配置本机 Python/OpenCV/FFmpeg 运行环境 */
export async function requestDesktopPythonSetup(
  c: Context,
  deviceId: string,
): Promise<{ requested: boolean }> {
  requireAssistant(c);
  parse(z.string().uuid(), deviceId);
  const updated = await one(
    db,
    `UPDATE public.assistant_desktop_devices
     SET setup_python_requested_at = now()
     WHERE id = $1::uuid
       AND user_id = $2::bigint
       AND platform = 'windows'
       AND token_hash IS NOT NULL
       AND revoked_at IS NULL
       AND expires_at > now()
       AND local_python_worker = true
       AND last_seen_at > now() - interval '25 seconds'
     RETURNING id`,
    deviceId,
    c.actor.id,
  );
  if (!updated) {
    fail(
      "DEVICE_OFFLINE",
      "该电脑当前未连接最新版 Windows 桌面助手，请启动桌面端后重试",
      409,
    );
  }
  return { requested: true };
}

/** 网页端请求已连接 Windows 桌面端在桌面上置顶弹出原生文件夹选择对话框 */
export async function requestDesktopFolderPick(
  c: Context,
  deviceId: string,
): Promise<{ requestId: string }> {
  requireAssistant(c);
  parse(z.string().uuid(), deviceId);
  const row = await one(
    db,
    `SELECT id, coalesce(local_folder_picker, false) AS local_folder_picker
     FROM public.assistant_desktop_devices
     WHERE id = $1::uuid
       AND user_id = $2::bigint
       AND platform = 'windows'
       AND token_hash IS NOT NULL
       AND revoked_at IS NULL
       AND expires_at > now()
       AND last_seen_at > now() - interval '25 seconds'`,
    deviceId,
    c.actor.id,
  );
  if (!row) {
    fail(
      "DEVICE_OFFLINE",
      "该电脑当前未连接在线的 Windows 桌面助手，请启动小序桌面端后重试",
      409,
    );
  }
  if (!row.local_folder_picker) {
    fail(
      "DESKTOP_PICKER_UPDATE_REQUIRED",
      "当前桌面端版本较旧，请更新至最新版小序桌面端（1.5.2+）以一键弹出本机文件夹选择器",
      409,
    );
  }
  const requestId = randomUUID();
  const nowIso = new Date().toISOString();
  const nextState: DesktopFolderPickState = {
    requestId,
    status: "PENDING",
    path: "",
    error: "",
    requestedAt: nowIso,
    updatedAt: nowIso,
  };
  await one(
    db,
    `UPDATE public.assistant_desktop_devices
     SET folder_pick_state = $3::jsonb
     WHERE id = $1::uuid AND user_id = $2::bigint
     RETURNING id`,
    deviceId,
    c.actor.id,
    JSON.stringify(nextState),
  );
  return { requestId };
}

/** 网页端轮询查询某次本机文件夹选择结果 */
export async function readDesktopFolderPick(
  c: Context,
  deviceId: string,
  requestId: string,
): Promise<DesktopFolderPickState> {
  requireAssistant(c);
  parse(z.string().uuid(), deviceId);
  parse(z.string().uuid(), requestId);
  const row = await one(
    db,
    `SELECT folder_pick_state
     FROM public.assistant_desktop_devices
     WHERE id = $1::uuid
       AND user_id = $2::bigint
       AND token_hash IS NOT NULL
       AND revoked_at IS NULL
       AND expires_at > now()`,
    deviceId,
    c.actor.id,
  );
  if (!row) fail("NOT_FOUND", "电脑连接不存在或已失效", 404);
  const parsed = desktopFolderPickStateSchema.safeParse(row.folder_pick_state);
  if (!parsed.success || parsed.data.requestId !== requestId) {
    fail("NOT_FOUND", "文件夹选择请求不存在或已被新请求覆盖", 404);
  }
  const state = parsed.data;
  if (
    (state.status === "PENDING" || state.status === "OPENING") &&
    state.requestedAt &&
    Date.now() - new Date(state.requestedAt).getTime() > 120_000
  ) {
    return {
      ...state,
      status: "FAILED",
      error: "本机选择文件夹已超时，请确认桌面弹窗未被遮挡后重试",
    };
  }
  return state;
}

/** 桌面客户端回传用户在 Windows 原生对话框中选择的本机文件夹路径 */
export async function completeDesktopFolderPick(
  c: Context,
  deviceId: string,
  input: unknown,
): Promise<{ ok: boolean }> {
  parse(z.string().uuid(), deviceId);
  const body = parse(desktopFolderPickReportSchema, input);
  const row = await one(
    db,
    `SELECT folder_pick_state
     FROM public.assistant_desktop_devices
     WHERE id = $1::uuid
       AND user_id = $2::bigint
       AND token_hash IS NOT NULL
       AND revoked_at IS NULL
       AND expires_at > now()`,
    deviceId,
    c.actor.id,
  );
  if (!row) fail("NOT_FOUND", "电脑连接不存在或已失效", 404);
  const parsed = desktopFolderPickStateSchema.safeParse(row.folder_pick_state);
  if (!parsed.success || parsed.data.requestId !== body.requestId) {
    return { ok: false };
  }
  if (parsed.data.status === "CONSUMED") {
    return { ok: false };
  }

  const nowIso = new Date().toISOString();
  let nextState: DesktopFolderPickState;
  if (body.canceled) {
    nextState = {
      ...parsed.data,
      status: "CANCELED",
      path: "",
      error: "",
      updatedAt: nowIso,
    };
  } else if (body.error) {
    nextState = {
      ...parsed.data,
      status: "FAILED",
      path: "",
      error: body.error,
      updatedAt: nowIso,
    };
  } else {
    const cleaned = body.path.trim().replace(/^["']|["']$/g, "").replace(/\\+$/, "");
    if (!isValidLocalWindowsDir(cleaned)) {
      nextState = {
        ...parsed.data,
        status: "FAILED",
        path: "",
        error:
          "请选择本机固定或移动磁盘内的普通文件夹（不支持系统敏感目录、磁盘根目录或网络共享盘）",
        updatedAt: nowIso,
      };
    } else {
      nextState = {
        ...parsed.data,
        status: "DONE",
        path: cleaned,
        error: "",
        updatedAt: nowIso,
      };
    }
  }

  await one(
    db,
    `UPDATE public.assistant_desktop_devices
     SET folder_pick_state = $3::jsonb
     WHERE id = $1::uuid AND user_id = $2::bigint
     RETURNING id`,
    deviceId,
    c.actor.id,
    JSON.stringify(nextState),
  );
  return { ok: true };
}

/** 将一条受控本机 Python 脚本任务（修图、剪辑或通用静默数据/文件批处理）入队到用户在线的 Windows 桌面助手 */
export async function queueLocalScriptJob(
  c: Context,
  input: {
    deviceId?: string;
    teamRunId?: string | null;
    folderRequestId?: string;
    workspaceGrantRoot?: string;
    stepId?: string;
    employeeKind:
      | "image"
      | "video"
      | "writing"
      | "research"
      | "review"
      | "custom";
    scriptKind: LocalScriptKind;
    params: unknown;
  },
): Promise<LocalScriptJobView> {
  requireAssistant(c);
  const validatedParams =
    input.scriptKind === "retouch_batch"
      ? parse(localRetouchParamsSchema, input.params)
      : input.scriptKind === "video_edit_batch"
        ? parse(localVideoEditParamsSchema, input.params)
        : parse(localSilentDataParamsSchema, input.params);

  let device: ReadyLocalPythonDevice | null = null;
  if (input.deviceId) {
    parse(z.string().uuid(), input.deviceId);
    const row = await one(
      db,
      `SELECT id, name, local_python_env
       FROM public.assistant_desktop_devices
       WHERE id = $1::uuid
         AND user_id = $2::bigint
         AND platform = 'windows'
         AND token_hash IS NOT NULL
         AND revoked_at IS NULL
         AND expires_at > now()
         AND authorization_id IS NOT NULL
         AND local_python_worker = true
         AND last_seen_at > now() - interval '25 seconds'`,
      input.deviceId,
      c.actor.id,
    );
    if (row) {
      const parsedEnv = localPythonEnvSchema.safeParse(row.local_python_env);
      device = {
        id: String(row.id),
        name: String(row.name || "Windows 电脑"),
        localPythonEnv: parsedEnv.success ? parsedEnv.data : { ready: false },
      };
    }
  } else {
    device = await findReadyLocalPythonDevice(c.actor.id);
  }

  if (!device) {
    fail(
      "LOCAL_PYTHON_DEVICE_UNAVAILABLE",
      "未检测到在线且已授权的最新版小序 Windows 桌面端，无法执行本机 Python 脚本",
      409,
    );
  }

  const jobId = input.folderRequestId ?? randomUUID();
  const attemptId = randomUUID();
  const grantRoot = (input.workspaceGrantRoot ?? "").trim();
  let row: Row | undefined;
  try {
    row = await one(
      db,
      `INSERT INTO public.assistant_desktop_script_jobs(
        id, user_id, device_id, team_run_id, step_id, employee_kind,
        script_kind, title, params, status, stage, progress, attempt_id, workspace_grant_root
      ) VALUES (
        $1::uuid, $2::bigint, $3::uuid, $4::uuid, $5, $6,
        $7, $8, $9::jsonb, 'QUEUED', '已发送至本机桌面助手，等待启动', 0, $10::uuid, $11
      )
      ON CONFLICT (id) DO NOTHING
      RETURNING *`,
      jobId,
      c.actor.id,
      device.id,
      input.teamRunId || null,
      input.stepId || "",
      input.employeeKind,
      input.scriptKind,
      validatedParams.title,
      JSON.stringify(validatedParams),
      attemptId,
      grantRoot,
    );
  } catch (error) {
    // 兼容尚未执行 163 迁移的旧库或旧单测 fixture
    if (grantRoot || !isMissingSchemaError(error)) throw error;
    row = await one(
      db,
      `INSERT INTO public.assistant_desktop_script_jobs(
        id, user_id, device_id, team_run_id, step_id, employee_kind,
        script_kind, title, params, status, stage, progress, attempt_id
      ) VALUES (
        $1::uuid, $2::bigint, $3::uuid, $4::uuid, $5, $6,
        $7, $8, $9::jsonb, 'QUEUED', '已发送至本机桌面助手，等待启动', 0, $10::uuid
      )
      ON CONFLICT (id) DO NOTHING
      RETURNING *`,
      jobId,
      c.actor.id,
      device.id,
      input.teamRunId || null,
      input.stepId || "",
      input.employeeKind,
      input.scriptKind,
      validatedParams.title,
      JSON.stringify(validatedParams),
      attemptId,
    );
  }
  if (!row && input.folderRequestId) fail("DUPLICATE_JOB","此目录选择已提交，请查看最近执行记录",409);
  if (!row) fail("INTERNAL_ERROR", "创建本机脚本任务失败", 500);
  return localScriptJobView(row);
}

/** 在桌面端常规 poll 事务内同步本机 Python 环境状态并领取下一条排队脚本作业 */
export async function pollLocalScriptForDevice(
  tx: Tx,
  userId: string,
  deviceId: string,
  options: { localPythonEnv?: LocalPythonEnvState; localFolderPicker?: boolean },
): Promise<{
  setupPythonRequested?: true;
  pickFolderRequestId?: string;
  scriptJob: DesktopPolledScriptJob | null;
}> {
  try {
    const envJson = options.localPythonEnv
      ? JSON.stringify(options.localPythonEnv)
      : null;
    const deviceState = await one(
      tx,
      `WITH current_dev AS (
         SELECT authorization_id,
           folder_pick_state,
           (setup_python_requested_at IS NOT NULL AND setup_python_requested_at > now() - interval '2 minutes') AS setup_requested
         FROM public.assistant_desktop_devices
         WHERE id = $1::uuid AND user_id = $2::bigint
       )
       UPDATE public.assistant_desktop_devices d
       SET local_python_worker = true,
           local_python_env = COALESCE($3::jsonb, d.local_python_env),
           local_folder_picker = COALESCE($4::boolean, d.local_folder_picker),
           setup_python_requested_at = NULL
       FROM current_dev c
       WHERE d.id = $1::uuid AND d.user_id = $2::bigint
       RETURNING c.authorization_id, c.setup_requested, c.folder_pick_state`,
      deviceId,
      userId,
      envJson,
      options.localFolderPicker === true ? true : null,
    );

    if (!deviceState) {
      return { scriptJob: null };
    }

    let pickFlag: { pickFolderRequestId?: string } = {};
    if (options.localFolderPicker) {
      const parsedPick = desktopFolderPickStateSchema.safeParse(
        deviceState.folder_pick_state,
      );
      if (
        parsedPick.success &&
        parsedPick.data.status === "PENDING" &&
        parsedPick.data.requestId &&
        (!parsedPick.data.requestedAt ||
          Date.now() - new Date(parsedPick.data.requestedAt).getTime() < 90_000)
      ) {
        const openingState: DesktopFolderPickState = {
          ...parsedPick.data,
          status: "OPENING",
          updatedAt: new Date().toISOString(),
        };
        await one(
          tx,
          `UPDATE public.assistant_desktop_devices
           SET folder_pick_state = $3::jsonb
           WHERE id = $1::uuid AND user_id = $2::bigint
           RETURNING id`,
          deviceId,
          userId,
          JSON.stringify(openingState),
        );
        pickFlag = { pickFolderRequestId: parsedPick.data.requestId };
      }
    }

    // 超时未更新或桌面端断线的僵尸运行态自动释放，避免阻塞队列
    await tx.$executeRawUnsafe(
      `UPDATE public.assistant_desktop_script_jobs
       SET status = 'FAILED',
           stage = '本机执行超时或桌面端曾断开连接',
           error_note = '超过 10 分钟未收到本机脚本进度上报，已自动结束旧任务',
           finished_at = now(),
           updated_at = now()
       WHERE device_id = $1::uuid
         AND user_id = $2::bigint
         AND status IN ('PREPARING_ENV', 'RUNNING', 'UPLOADING_PREVIEWS')
         AND updated_at < now() - interval '10 minutes'`,
      deviceId,
      userId,
    );

    const setupFlag = {
      ...(deviceState.setup_requested ? ({ setupPythonRequested: true } as const) : {}),
      ...pickFlag,
    };

    if (!deviceState.authorization_id) {
      return { ...setupFlag, scriptJob: null };
    }

    // 终极版三通道物理隔离并发调度池：
    // v1.9.0+ 桌面端支持 multiChannelReady，轻 I/O 数据脚本(4并发)、图像精修(2并发)、视频渲染(1并发)互相隔离不阻塞；
    // 旧版桌面端自动回退单路兼容。
    const multiChannel = options.localPythonEnv?.multiChannelReady === true;
    const activeRows = await rows(
      tx,
      `SELECT script_kind FROM public.assistant_desktop_script_jobs
       WHERE device_id = $1::uuid
         AND user_id = $2::bigint
         AND status IN ('PREPARING_ENV', 'RUNNING', 'UPLOADING_PREVIEWS')`,
      deviceId,
      userId,
    );

    if (!multiChannel) {
      if (activeRows.length > 0) {
        return { ...setupFlag, scriptJob: null };
      }
    }

    const activeCountByKind = {
      silent_data_batch: activeRows.filter((r) => r.script_kind === "silent_data_batch").length,
      retouch_batch: activeRows.filter((r) => r.script_kind === "retouch_batch").length,
      video_edit_batch: activeRows.filter((r) => r.script_kind === "video_edit_batch").length,
    };
    const eligibleKinds: LocalScriptKind[] = [];
    if (multiChannel) {
      if (activeCountByKind.silent_data_batch < 4) eligibleKinds.push("silent_data_batch");
      if (activeCountByKind.retouch_batch < 2) eligibleKinds.push("retouch_batch");
      if (activeCountByKind.video_edit_batch < 1) eligibleKinds.push("video_edit_batch");
    } else {
      eligibleKinds.push("retouch_batch", "video_edit_batch", "silent_data_batch");
    }
    if (!eligibleKinds.length) {
      return { ...setupFlag, scriptJob: null };
    }

    const queued = await one(
      tx,
      `SELECT * FROM public.assistant_desktop_script_jobs
       WHERE device_id = $1::uuid
         AND user_id = $2::bigint
         AND status = 'QUEUED'
         AND script_kind = ANY($3::text[])
       ORDER BY
         CASE WHEN script_kind = 'silent_data_batch' THEN 0 ELSE 1 END ASC,
         created_at ASC
       LIMIT 1
       FOR UPDATE SKIP LOCKED`,
      deviceId,
      userId,
      eligibleKinds,
    );
    if (!queued) {
      return { ...setupFlag, scriptJob: null };
    }

    const claimed = await one(
      tx,
      `UPDATE public.assistant_desktop_script_jobs
       SET status = 'PREPARING_ENV',
           stage = '本机桌面助手已领取，正在核对运行环境',
           started_at = COALESCE(started_at, now()),
           updated_at = now()
       WHERE id = $1::uuid
         AND status = 'QUEUED'
       RETURNING *`,
      queued.id,
    );

    if (!claimed) {
      return { ...setupFlag, scriptJob: null };
    }

    const grantRoot =
      typeof claimed.workspace_grant_root === "string" &&
      claimed.workspace_grant_root.trim()
        ? claimed.workspace_grant_root.trim()
        : undefined;
    return {
      ...setupFlag,
      scriptJob: {
        id: String(claimed.id),
        attemptId: String(claimed.attempt_id),
        scriptKind: claimed.script_kind as LocalScriptKind,
        title: String(claimed.title),
        params:
          claimed.params && typeof claimed.params === "object"
            ? (claimed.params as Record<string, unknown>)
            : {},
        ...(grantRoot ? { workspaceGrantRoot: grantRoot } : {}),
      },
    };
  } catch (error) {
    if (isMissingSchemaError(error)) return { scriptJob: null };
    throw error;
  }
}

/** 桌面端上报本机 Python 脚本执行或配环境进度；若网页端已停止任务则返回 canceled: true */
export async function reportLocalScriptProgress(
  c: Context,
  deviceId: string,
  jobId: string,
  input: unknown,
): Promise<{ ok: boolean; canceled?: true }> {
  requireAssistant(c);
  parse(z.string().uuid(), jobId);
  const body = parse(localScriptProgressSchema, input);

  const row = await one(
    db,
    `SELECT status, attempt_id FROM public.assistant_desktop_script_jobs
     WHERE id = $1::uuid AND device_id = $2::uuid AND user_id = $3::bigint`,
    jobId,
    deviceId,
    c.actor.id,
  );
  if (!row) fail("NOT_FOUND", "本机脚本任务不存在", 404);
  if (String(row.attempt_id) !== body.attemptId) {
    fail("TASK_CONFLICT", "任务执行批次已变更", 409);
  }
  if (row.status === "CANCELED") {
    return { ok: false, canceled: true };
  }
  if (row.status === "DONE" || row.status === "FAILED") {
    return { ok: false };
  }

  await one(
    db,
    `WITH touch_dev AS (
       UPDATE public.assistant_desktop_devices
       SET last_seen_at = now()
       WHERE id = $5::uuid AND user_id = $6::bigint
     )
     UPDATE public.assistant_desktop_script_jobs
     SET status = $2,
         stage = $3,
         progress = $4::int,
         started_at = COALESCE(started_at, now()),
         updated_at = now()
     WHERE id = $1::uuid
       AND status IN ('QUEUED', 'PREPARING_ENV', 'RUNNING', 'UPLOADING_PREVIEWS')
     RETURNING id`,
    jobId,
    body.status,
    body.stage,
    body.progress,
    deviceId,
    c.actor.id,
  );
  return { ok: true };
}

/** 桌面端将本机跑完的成品压缩预览图回传网页展示与 AI 验收，原图保留在用户本机目录 */
export async function uploadLocalScriptPreview(
  c: Context,
  deviceId: string,
  jobId: string,
  input: unknown,
) {
  requireAssistant(c);
  parse(z.string().uuid(), jobId);
  const body = parse(localScriptPreviewUploadSchema, input);

  const job = await one(
    db,
    `SELECT status, attempt_id, title, preview_file_ids, params
     FROM public.assistant_desktop_script_jobs
     WHERE id = $1::uuid AND device_id = $2::uuid AND user_id = $3::bigint`,
    jobId,
    deviceId,
    c.actor.id,
  );
  if (!job) fail("NOT_FOUND", "本机脚本任务不存在", 404);
  if (String(job.attempt_id) !== body.attemptId) {
    fail("TASK_CONFLICT", "任务执行批次已变更", 409);
  }
  if (job.status === "CANCELED") {
    return { skipped: true, canceled: true as const };
  }
  if (!["QUEUED", "PREPARING_ENV", "RUNNING", "UPLOADING_PREVIEWS"].includes(job.status)) {
    fail("INVALID_STATE", "任务已结束，不可再上传预览图", 409);
  }

  const jobParams =
    job.params && typeof job.params === "object"
      ? (job.params as Record<string, unknown>)
      : {};
  const isAiSourcePrep = jobParams.aiStage === "prepare_sources";
  const maxUploads = isAiSourcePrep ? 24 : 12;

  const existingIds = Array.isArray(job.preview_file_ids)
    ? job.preview_file_ids
    : [];
  if (existingIds.length >= maxUploads) {
    fail("PREVIEW_LIMIT", `单次本机任务最多回传 ${maxUploads} 张图片`, 400);
  }

  const rawBuffer = Buffer.from(body.base64, "base64");
  if (!rawBuffer.length || rawBuffer.length > 4 * 1024 * 1024) {
    fail("PREVIEW_SIZE", "压缩预览图大小无效或超过 4MB", 400);
  }

  let jpegBuffer: Buffer;
  try {
    const maxDim = isAiSourcePrep ? 1600 : 1280;
    const quality = isAiSourcePrep ? 90 : 82;
    jpegBuffer = await openAgentImage(rawBuffer)
      .rotate()
      .resize({
        width: maxDim,
        height: maxDim,
        fit: "inside",
        withoutEnlargement: true,
      })
      .jpeg({ quality, mozjpeg: true })
      .toBuffer();
  } catch {
    fail("INVALID_IMAGE", "上传的预览图不是有效的图片内容", 400);
  }

  const rawBaseName = basename(body.fileName.replace(/\\/g, "/"))
    .replace(/\.[^.]+$/, "")
    .slice(0, 120);
  const safeName = `${rawBaseName || "预览图"}.jpg`;
  const noteText = [
    "本机 Python 脚本处理完成的压缩预览图（高清原图保存在本机输出文件夹）",
    body.originalName ? `对应文件：${body.originalName}` : "",
    body.width && body.height ? `原图尺寸：${body.width}x${body.height}` : "",
  ]
    .filter(Boolean)
    .join("；");

  const savedFile = await saveAgentFile(
    c,
    safeName,
    "image/jpeg",
    jpegBuffer,
    "generated",
    noteText,
    {
      note: noteText,
      localScriptJobId: jobId,
      localPreview: true,
      originalName: body.originalName || body.fileName,
      originalWidth: body.width,
      originalHeight: body.height,
      originalBytes: body.originalBytes,
    },
  );

  await one(
    db,
    `WITH touch_dev AS (
       UPDATE public.assistant_desktop_devices
       SET last_seen_at = now()
       WHERE id = $4::uuid AND user_id = $3::bigint
     )
     UPDATE public.assistant_desktop_script_jobs
     SET status = 'UPLOADING_PREVIEWS',
         preview_file_ids = preview_file_ids || $2::jsonb,
         updated_at = now()
     WHERE id = $1::uuid
       AND user_id = $3::bigint
       AND status IN ('QUEUED', 'PREPARING_ENV', 'RUNNING', 'UPLOADING_PREVIEWS')
     RETURNING id`,
    jobId,
    JSON.stringify([savedFile.id]),
    c.actor.id,
    deviceId,
  );

  return { file: savedFile };
}

/** 桌面端上报本机 Python 脚本最终完成结果（含本地输出文件夹路径与统计摘要） */
export async function downloadLocalScriptJobAsset(
  c: Context,
  deviceId: string,
  jobId: string,
  fileId: string,
): Promise<{ buffer: Buffer; mime: string; name: string }> {
  requireAssistant(c);
  parse(z.string().uuid(), jobId);
  parse(z.string().uuid(), fileId);

  const job = await one(
    db,
    `SELECT status, params
     FROM public.assistant_desktop_script_jobs
     WHERE id = $1::uuid AND device_id = $2::uuid AND user_id = $3::bigint`,
    jobId,
    deviceId,
    c.actor.id,
  );
  if (!job) fail("NOT_FOUND", "本机脚本任务不存在", 404);
  if (!["QUEUED", "PREPARING_ENV", "RUNNING"].includes(String(job.status || ""))) {
    fail("INVALID_STATE", "任务已结束，不可拉取任务资产", 409);
  }
  const jobParams =
    job.params && typeof job.params === "object"
      ? (job.params as Record<string, unknown>)
      : {};
  const assets = Array.isArray(jobParams.aiRefinedAssets)
    ? (jobParams.aiRefinedAssets as Array<{ fileId?: unknown }>)
    : [];
  if (!assets.some((a) => String(a?.fileId || "") === fileId)) {
    fail("FORBIDDEN", "请求的文件不在当前本机任务白名单内", 403);
  }
  const files = await ownedAgentFiles(c, [fileId], true);
  if (!files.length || !files[0].content) {
    fail("NOT_FOUND", "云端精修成品文件不存在", 404);
  }
  return {
    buffer: Buffer.from(files[0].content),
    mime: String(files[0].mime || "image/jpeg"),
    name: String(files[0].name || "refined.jpg"),
  };
}

export async function completeLocalScriptJob(
  c: Context,
  deviceId: string,
  jobId: string,
  input: unknown,
): Promise<{ ok: boolean; job: LocalScriptJobView }> {
  requireAssistant(c);
  parse(z.string().uuid(), jobId);
  const body = parse(localScriptCompleteSchema, input);

  const existing = await one(
    db,
    `SELECT * FROM public.assistant_desktop_script_jobs
     WHERE id = $1::uuid AND device_id = $2::uuid AND user_id = $3::bigint`,
    jobId,
    deviceId,
    c.actor.id,
  );
  if (!existing) fail("NOT_FOUND", "本机脚本任务不存在", 404);
  if (String(existing.attempt_id) !== body.attemptId) {
    fail("TASK_CONFLICT", "任务执行批次已变更", 409);
  }
  if (existing.status === "CANCELED") {
    return { ok: false, job: localScriptJobView(existing) };
  }

  const nextStatus = body.ok ? "DONE" : "FAILED";
  const nextStage = body.ok
    ? `本机已完成处理，成品保存于 ${body.localOutputDir || "输出文件夹"}`
    : body.errorNote || "本机 Python 脚本执行失败";

  const updated = await one(
    db,
    `UPDATE public.assistant_desktop_script_jobs
     SET status = $2,
         stage = $3,
         progress = CASE WHEN $2 = 'DONE' THEN 100 ELSE progress END,
         local_output_dir = COALESCE(NULLIF($4, ''), local_output_dir),
         result_summary = $5::jsonb,
         error_note = $6,
         finished_at = now(),
         updated_at = now()
     WHERE id = $1::uuid
       AND user_id = $7::bigint
       AND status IN ('QUEUED', 'PREPARING_ENV', 'RUNNING', 'UPLOADING_PREVIEWS')
     RETURNING *`,
    jobId,
    nextStatus,
    nextStage,
    body.localOutputDir,
    JSON.stringify(body.summary || {}),
    body.ok ? "" : body.errorNote || "本机脚本执行失败",
    c.actor.id,
  );

  const finalRow = updated || existing;
  if (updated) {
    await syncCliExecutionFromScriptJob(finalRow).catch(() => {});
  }
  return { ok: true, job: localScriptJobView(finalRow) };
}

/** 将本机脚本作业终态同步至统一 CLI 执行审计表（若表尚未迁移则静默跳过）。 */
async function syncCliExecutionFromScriptJob(jobRow: Row): Promise<void> {
  try {
    const status = String(jobRow.status || "");
    if (!["DONE", "FAILED", "CANCELED"].includes(status)) return;
    const summaryJson = JSON.stringify(
      jobRow.result_summary && typeof jobRow.result_summary === "object"
        ? jobRow.result_summary
        : {},
    );
    await db.$executeRawUnsafe(
      `UPDATE public.assistant_cli_executions
       SET status = $2,
           finished_at = COALESCE(finished_at, $3::timestamptz, now()),
           duration_ms = COALESCE(
             duration_ms,
             GREATEST(0, floor(extract(epoch from (COALESCE($3::timestamptz, now()) - created_at)) * 1000))::int
           ),
           result_summary = $4::jsonb,
           error_note = CASE WHEN $2 = 'DONE' THEN '' ELSE $5 END
       WHERE local_script_job_id = $1::uuid
         AND status IN ('QUEUED', 'RUNNING')`,
      jobRow.id,
      status,
      jobRow.finished_at ?? null,
      summaryJson,
      String(jobRow.error_note || jobRow.stage || ""),
    );
  } catch (error) {
    if (isMissingSchemaError(error)) return;
    throw error;
  }
}

/** 批量将已收敛为终态的脚本作业同步至审计表。 */
async function syncPendingTerminalCliExecutions(): Promise<void> {
  try {
    await db.$executeRawUnsafe(
      `UPDATE public.assistant_cli_executions e
       SET status = j.status,
           finished_at = COALESCE(e.finished_at, j.finished_at, now()),
           duration_ms = COALESCE(
             e.duration_ms,
             GREATEST(0, floor(extract(epoch from (COALESCE(j.finished_at, now()) - e.created_at)) * 1000))::int
           ),
           result_summary = CASE
             WHEN j.result_summary IS NOT NULL AND j.result_summary <> '{}'::jsonb THEN j.result_summary
             ELSE e.result_summary
           END,
           error_note = CASE
             WHEN j.status = 'DONE' THEN ''
             ELSE COALESCE(NULLIF(j.error_note, ''), j.stage)
           END
       FROM public.assistant_desktop_script_jobs j
       WHERE e.local_script_job_id = j.id
         AND e.status IN ('QUEUED', 'RUNNING')
         AND j.status IN ('DONE', 'FAILED', 'CANCELED')`,
    );
  } catch (error) {
    if (isMissingSchemaError(error)) return;
    throw error;
  }
}

export async function readLocalScriptJob(
  userId: string,
  jobId: string,
  options?: { reconcileStalled?: boolean },
): Promise<LocalScriptJobView | null> {
  try {
    const reconcileStalled = options?.reconcileStalled !== false;
    const row = await one(
      db,
      `SELECT j.*,
         COALESCE(d.last_seen_at > now() - interval '50 seconds', false) AS device_alive,
         (j.updated_at < now() - interval '50 seconds') AS job_stalled,
         (j.status = 'QUEUED' AND j.created_at < now() - interval '30 seconds' AND NOT COALESCE(d.last_seen_at > now() - interval '25 seconds', false)) AS queue_orphaned
       FROM public.assistant_desktop_script_jobs j
       LEFT JOIN public.assistant_desktop_devices d ON d.id = j.device_id
       WHERE j.id = $1::uuid AND j.user_id = $2::bigint`,
      jobId,
      userId,
    );
    if (!row) return null;

    if (
      reconcileStalled &&
      ["QUEUED", "PREPARING_ENV", "RUNNING", "UPLOADING_PREVIEWS"].includes(
        String(row.status),
      ) &&
      (row.queue_orphaned || (!row.device_alive && row.job_stalled))
    ) {
      const failedRow = await one(
        db,
        `UPDATE public.assistant_desktop_script_jobs
         SET status = 'FAILED',
             stage = '本机桌面助手连接已中断或未响应',
             error_note = '本机桌面助手连接已断开或未响应，请打开最新版小序桌面端（v1.5.3+）连接本机后点击「继续推进」恢复极速执行',
             finished_at = now(),
             updated_at = now()
         WHERE id = $1::uuid
           AND user_id = $2::bigint
           AND status IN ('QUEUED', 'PREPARING_ENV', 'RUNNING', 'UPLOADING_PREVIEWS')
         RETURNING *`,
        jobId,
        userId,
      );
      if (failedRow) return localScriptJobView(failedRow);
    }

    return localScriptJobView(row);
  } catch (error) {
    if (isMissingSchemaError(error)) return null;
    throw error;
  }
}

export async function listLocalScriptJobs(
  userId: string,
  limit = 10,
  scriptKind?: LocalScriptKind,
): Promise<LocalScriptJobView[]> {
  try {
    const found = await rows(
      db,
      `SELECT * FROM public.assistant_desktop_script_jobs
       WHERE user_id = $1::bigint
         AND ($3::text IS NULL OR script_kind = $3)
       ORDER BY created_at DESC
       LIMIT $2::int`,
      userId,
      Math.max(1, Math.min(30, limit)),
      scriptKind ?? null,
    );
    return found.map(localScriptJobView);
  } catch (error) {
    if (isMissingSchemaError(error)) return [];
    throw error;
  }
}

/** Worker 定时巡检：级联取消已停止父任务的脚本作业，并收敛设备离线或超时的僵尸任务。 */
export async function sweepStalledLocalScriptJobs(): Promise<void> {
  try {
    await db.$executeRawUnsafe(
      `UPDATE public.assistant_desktop_script_jobs j
       SET status = 'CANCELED',
           stage = '上级任务已停止，已取消本机执行',
           finished_at = now(),
           updated_at = now()
       WHERE j.team_run_id IS NOT NULL
         AND j.status IN ('QUEUED', 'PREPARING_ENV', 'RUNNING', 'UPLOADING_PREVIEWS')
         AND EXISTS (
           SELECT 1 FROM public.personal_assistant_team_runs r
           WHERE r.id = j.team_run_id AND r.user_id = j.user_id
             AND r.status IN ('CANCELED', 'NEEDS_USER', 'FAILED')
         )`,
    );
    await db.$executeRawUnsafe(
      `UPDATE public.assistant_desktop_script_jobs j
       SET status = 'FAILED',
           stage = CASE
             WHEN j.updated_at < now() - interval '10 minutes' THEN '本机执行超时或桌面端曾断开连接'
             ELSE '本机桌面助手连接已中断或未响应'
           END,
           error_note = CASE
             WHEN j.updated_at < now() - interval '10 minutes' THEN '超过 10 分钟未收到本机脚本进度上报，已自动结束旧任务'
             ELSE '本机桌面助手连接已断开或未响应，请打开最新版小序桌面端连接本机后重试'
           END,
           finished_at = now(),
           updated_at = now()
       WHERE j.status IN ('QUEUED', 'PREPARING_ENV', 'RUNNING', 'UPLOADING_PREVIEWS')
         AND (
           j.updated_at < now() - interval '10 minutes'
           OR (
             j.status = 'QUEUED'
             AND j.created_at < now() - interval '30 seconds'
             AND NOT EXISTS (
               SELECT 1 FROM public.assistant_desktop_devices d
               WHERE d.id = j.device_id AND d.last_seen_at > now() - interval '25 seconds'
             )
           )
           OR (
             j.updated_at < now() - interval '50 seconds'
             AND NOT EXISTS (
               SELECT 1 FROM public.assistant_desktop_devices d
               WHERE d.id = j.device_id AND d.last_seen_at > now() - interval '50 seconds'
             )
           )
         )`,
    );
    await syncPendingTerminalCliExecutions();
  } catch (error) {
    if (isMissingSchemaError(error)) return;
    throw error;
  }
}

export async function cancelLocalScriptJobsForRun(
  userId: string,
  teamRunId: string,
): Promise<void> {
  try {
    await db.$executeRawUnsafe(
      `UPDATE public.assistant_desktop_script_jobs
       SET status = 'CANCELED',
           stage = '上级任务已停止，已取消本机执行',
           finished_at = now(),
           updated_at = now()
       WHERE user_id = $1::bigint
         AND team_run_id = $2::uuid
         AND status IN ('QUEUED', 'PREPARING_ENV', 'RUNNING', 'UPLOADING_PREVIEWS')`,
      userId,
      teamRunId,
    );
  } catch (error) {
    if (isMissingSchemaError(error)) return;
    throw error;
  }
}

// 仅桌面端原生弹窗选择的路径允许入队；同一事务内原子加锁校验并核销 folder_pick_state，确保一次选择仅创建一次任务。
export async function submitWorkspaceBatch(c: Context, body: unknown) {
  requireAssistant(c);
  const input = parse(batchRequest, body);
  const { deviceId, requestId, command } = input;
  const title = "CLI · " + workCommands.find(([key]) => key === command)![1];

  const job = await db.$transaction(async (tx) => {
    const dev = await one(
      tx,
      `SELECT id, name, authorization_id,
         coalesce(local_python_worker, false) AS local_python_worker,
         local_python_env,
         folder_pick_state,
         coalesce(last_seen_at > now() - interval '25 seconds', false) AS online
       FROM public.assistant_desktop_devices
       WHERE id = $1::uuid
         AND user_id = $2::bigint
         AND platform = 'windows'
         AND token_hash IS NOT NULL
         AND revoked_at IS NULL
         AND expires_at > now()
       FOR UPDATE`,
      deviceId,
      c.actor.id,
    );
    if (!dev) fail("NOT_FOUND", "电脑连接不存在或已失效", 404);

    const parsedPick = desktopFolderPickStateSchema.safeParse(
      dev.folder_pick_state,
    );
    if (!parsedPick.success || parsedPick.data.requestId !== requestId) {
      fail("NOT_FOUND", "文件夹选择请求不存在或已被新请求覆盖", 404);
    }
    const picked = parsedPick.data;
    if (picked.status === "CONSUMED") {
      fail("DUPLICATE_JOB", "此目录选择已提交，请查看最近执行记录", 409);
    }
    const age = Date.now() - Date.parse(picked.updatedAt ?? "");
    if (
      picked.status !== "DONE" ||
      !Number.isFinite(age) ||
      age > 300_000 ||
      !isValidLocalWindowsDir(picked.path)
    ) {
      fail("PICK_REQUIRED", "请在目标电脑上重新选择文件夹", 409);
    }

    if (!dev.authorization_id || !dev.local_python_worker || !dev.online) {
      fail(
        "LOCAL_PYTHON_DEVICE_UNAVAILABLE",
        "未检测到在线且已授权的最新版小序 Windows 桌面端，无法执行本机 Python 脚本",
        409,
      );
    }

    const isVideoPolish = command === "video polish";
    const validatedParams = isVideoPolish
      ? parse(localVideoEditParamsSchema, {
          title,
          inputDir: picked.path,
          outputSubdir: "小序视频精修_" + randomUUID().slice(0, 8),
          editMode: "polish",
          aspectRatio: "original",
          keepOriginalAudio: true,
          bgmStyle: "none",
          polishOptions: {
            trimSilence: true,
            loudnorm: true,
            bgmDucking: true,
            denoiseAudio: true,
            upscale: false,
            interpolate60fps: false,
            faceRestore: false,
            sceneDetect: true,
            colorGrade: "cinema_oriental",
          },
        })
      : parse(localSilentDataParamsSchema, {
          operation: batchCommands[command],
          title,
          inputDir: picked.path,
          outputSubdir: "小序静默处理_" + randomUUID(),
          recursive: input.recursive,
          renamePrefix: input.prefix,
          dedupeByColumns: input.dedupe,
          groupByColumn: input.group,
          sumColumns: input.sum,
          maxSummaryChars: input.maxSummaryChars,
        });

    const attemptId = randomUUID();
    const inserted = await one(
      tx,
      `INSERT INTO public.assistant_desktop_script_jobs(
        id, user_id, device_id, team_run_id, step_id, employee_kind,
        script_kind, title, params, status, stage, progress, attempt_id
      ) VALUES (
        $1::uuid, $2::bigint, $3::uuid, $4::uuid, $5, $6,
        $7, $8, $9::jsonb, 'QUEUED', '已发送至本机桌面助手，等待启动', 0, $10::uuid
      )
      ON CONFLICT (id) DO NOTHING
      RETURNING *`,
      requestId,
      c.actor.id,
      deviceId,
      null,
      "",
      isVideoPolish ? "video" : "custom",
      isVideoPolish ? "video_edit_batch" : "silent_data_batch",
      validatedParams.title,
      JSON.stringify(validatedParams),
      attemptId,
    );
    if (!inserted) {
      fail("DUPLICATE_JOB", "此目录选择已提交，请查看最近执行记录", 409);
    }

    const consumedState: DesktopFolderPickState = {
      ...picked,
      status: "CONSUMED",
      consumedJobId: String(inserted.id),
      updatedAt: new Date().toISOString(),
    };
    await one(
      tx,
      `UPDATE public.assistant_desktop_devices
       SET folder_pick_state = $3::jsonb
       WHERE id = $1::uuid AND user_id = $2::bigint
       RETURNING id`,
      deviceId,
      c.actor.id,
      JSON.stringify(consumedState),
    );
    return localScriptJobView(inserted);
  });

  // 事务提交后写入执行审计（避免旧库缺少 163 迁移时污染核心入队事务）。
  const commandSpec = findCliCommandBySyntax(command);
  await db
    .$executeRawUnsafe(
      `INSERT INTO public.assistant_cli_executions(
         id, user_id, caller_type, command_id, raw_command, sanitized_params,
         device_id, local_script_job_id, status
       ) VALUES (
         $1::uuid, $2::bigint, 'web_cli', $3, $4, $5::jsonb,
         $6::uuid, $7::uuid, 'QUEUED'
       )`,
      randomUUID(),
      c.actor.id,
      commandSpec?.id ?? command,
      "xuti " + command,
      JSON.stringify({
        recursive: input.recursive,
        prefix: input.prefix,
        dedupe: input.dedupe,
        group: input.group,
        sum: input.sum,
        maxSummaryChars: input.maxSummaryChars,
      }),
      deviceId,
      job.id,
    )
    .catch((error) => {
      if (!isMissingSchemaError(error)) {
        console.warn("CLI audit write skipped", error);
      }
    });

  return job;
}
