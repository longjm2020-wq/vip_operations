import { randomUUID } from "node:crypto";
import { HttpException } from "@nestjs/common";
import { z } from "zod";
import {
  db,
  one,
  rows,
  type Row,
} from "../../../../../packages/database/src/index.js";
import {
  desktopFolderPickStateSchema,
  isValidLocalWindowsDir,
  type DesktopFolderPickState,
} from "../../../../../packages/contracts/src/desktop-local-script.js";
import {
  accessModeSatisfies,
  cliCommandById,
  cliExecuteRequestSchema,
  findCliCommandById,
  findCliCommandBySyntax,
  isPathWithinGrantRoot,
  normalizeWindowsGrantRoot,
  parseWorkCommand,
  resolveEffectiveEmployeeCliPolicy,
  workspaceGrantCreateSchema,
  type CliAuditOverview,
  type CliCallerType,
  type CliCommandSpec,
  type CliEmployeeKind,
  type CliExecutionStatus,
  type CliExecutionView,
  type WorkspaceGrantAccessMode,
  type WorkspaceGrantView,
} from "../../../../../packages/contracts/src/workspace-cli.js";
import type { EmployeeCliPolicy } from "../../../../../packages/contracts/src/assistant-employees.js";
import { fail, parse, type Context } from "../../core.js";
import { requireAssistant } from "./assistant-memory.js";
import {
  listEmployeeTasks,
  listEmployees,
  readEmployeeTask,
} from "./assistant-employees.js";
import { goalDeliveries, listGoals } from "./assistant-goals.js";
import {
  listKnowledge,
  readKnowledgeNote,
  searchEmployeeKnowledge,
} from "./assistant-knowledge.js";
import {
  findReadyLocalPythonDevice,
  queueLocalScriptJob,
  submitWorkspaceBatch,
} from "./desktop-local-script.js";
import { desktopState, queueDesktopTask } from "./desktop.js";
import type { DesktopExecutionMode } from "../../../../../packages/contracts/src/assistant-desktop.js";

const SECRET_KEY_PATTERN =
  /token|secret|password|authorization|cookie|apiKey|cipher/i;

function isMissingCliSchemaError(error: unknown): boolean {
  const code =
    typeof error === "object" && error !== null && "code" in error
      ? String((error as { code?: unknown }).code || "")
      : "";
  if (code === "42P01" || code === "42703") return true;
  const msg = error instanceof Error ? error.message : String(error || "");
  return /assistant_desktop_workspace_grants|assistant_cli_executions/i.test(msg);
}

/** 对审计参数执行脱敏与超长字符串截断。 */
export function sanitizeCliParams(raw: unknown): Record<string, unknown> {
  const visit = (val: unknown, depth: number): unknown => {
    if (depth > 4) return "[DEPTH_LIMIT]";
    if (val === null || val === undefined) return val;
    if (typeof val === "string") {
      return val.length > 500 ? val.slice(0, 500) + "…" : val;
    }
    if (typeof val === "number" || typeof val === "boolean") return val;
    if (Array.isArray(val)) {
      return val.slice(0, 20).map((item) => visit(item, depth + 1));
    }
    if (typeof val === "object") {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(val as Record<string, unknown>).slice(
        0,
        30,
      )) {
        out[k] = SECRET_KEY_PATTERN.test(k) ? "[REDACTED]" : visit(v, depth + 1);
      }
      return out;
    }
    return String(val).slice(0, 200);
  };
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  return visit(raw, 0) as Record<string, unknown>;
}

/** 限制审计结果摘要字节体积（默认 8KB），超限时保留顶层标量摘要并标注 truncated。 */
export function truncateCliSummary(
  raw: unknown,
  maxBytes = 8192,
): Record<string, unknown> {
  const safeBase =
    raw && typeof raw === "object" && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : Array.isArray(raw)
        ? { count: raw.length, type: "array" }
        : { value: raw };
  try {
    const serialized = JSON.stringify(safeBase);
    if (Buffer.byteLength(serialized, "utf8") <= maxBytes) {
      return safeBase;
    }
    const compact: Record<string, unknown> = { truncated: true };
    for (const [k, v] of Object.entries(safeBase)) {
      if (
        v === null ||
        typeof v === "boolean" ||
        typeof v === "number" ||
        (typeof v === "string" && v.length <= 240)
      ) {
        compact[k] = v;
      } else if (Array.isArray(v)) {
        compact[k + "Count"] = v.length;
      }
    }
    return compact;
  } catch {
    return { truncated: true };
  }
}

function workspaceGrantView(row: Row): WorkspaceGrantView {
  const revokedAt = row.revoked_at
    ? new Date(row.revoked_at).toISOString()
    : null;
  const expiresAt = row.expires_at
    ? new Date(row.expires_at).toISOString()
    : null;
  const active =
    !revokedAt && (!expiresAt || Date.parse(expiresAt) > Date.now());
  return {
    id: String(row.id),
    deviceId: String(row.device_id),
    ...(typeof row.device_name === "string"
      ? { deviceName: row.device_name }
      : {}),
    rootPath: String(row.root_path),
    label: String(row.label || ""),
    accessMode: row.access_mode as WorkspaceGrantAccessMode,
    allowedEmployeeIds: Array.isArray(row.allowed_employee_ids)
      ? row.allowed_employee_ids.map(String)
      : [],
    allowedCommands: Array.isArray(row.allowed_commands)
      ? row.allowed_commands.map(String)
      : [],
    expiresAt,
    revokedAt,
    active,
    createdAt: new Date(row.created_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString(),
  };
}

function cliExecutionView(row: Row): CliExecutionView {
  return {
    id: String(row.id),
    callerType: row.caller_type as CliCallerType,
    employeeId: row.employee_id ? String(row.employee_id) : null,
    teamRunId: row.team_run_id ? String(row.team_run_id) : null,
    stepId: String(row.step_id || ""),
    commandId: String(row.command_id || ""),
    rawCommand: String(row.raw_command || ""),
    sanitizedParams:
      row.sanitized_params && typeof row.sanitized_params === "object"
        ? (row.sanitized_params as Record<string, unknown>)
        : {},
    deviceId: row.device_id ? String(row.device_id) : null,
    workspaceGrantId: row.workspace_grant_id
      ? String(row.workspace_grant_id)
      : null,
    localScriptJobId: row.local_script_job_id
      ? String(row.local_script_job_id)
      : null,
    status: row.status as CliExecutionStatus,
    durationMs:
      row.duration_ms === null || row.duration_ms === undefined
        ? null
        : Number(row.duration_ms),
    resultSummary:
      row.result_summary && typeof row.result_summary === "object"
        ? (row.result_summary as Record<string, unknown>)
        : {},
    artifactFileId: row.artifact_file_id ? String(row.artifact_file_id) : null,
    errorCode: String(row.error_code || ""),
    errorNote: String(row.error_note || ""),
    createdAt: new Date(row.created_at).toISOString(),
    finishedAt: row.finished_at
      ? new Date(row.finished_at).toISOString()
      : null,
  };
}

function buildAuditStamp(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}_${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}`;
}

async function writeCliAuditRecord(record: {
  id: string;
  userId: string;
  callerType: CliCallerType;
  employeeId?: string | null;
  teamRunId?: string | null;
  stepId?: string;
  commandId: string;
  rawCommand: string;
  sanitizedParams: Record<string, unknown>;
  deviceId?: string | null;
  workspaceGrantId?: string | null;
  localScriptJobId?: string | null;
  status: CliExecutionStatus;
  durationMs?: number | null;
  resultSummary?: Record<string, unknown>;
  errorCode?: string;
  errorNote?: string;
  finished?: boolean;
}): Promise<void> {
  try {
    await db.$executeRawUnsafe(
      `INSERT INTO public.assistant_cli_executions(
         id, user_id, caller_type, employee_id, team_run_id, step_id,
         command_id, raw_command, sanitized_params, device_id,
         workspace_grant_id, local_script_job_id, status, duration_ms,
         result_summary, error_code, error_note, finished_at
       ) VALUES (
         $1::uuid, $2::bigint, $3, $4::uuid, $5::uuid, $6,
         $7, $8, $9::jsonb, $10::uuid,
         $11::uuid, $12::uuid, $13, $14::int,
         $15::jsonb, $16, $17, CASE WHEN $18::boolean THEN now() ELSE NULL END
       )`,
      record.id,
      record.userId,
      record.callerType,
      record.employeeId ?? null,
      record.teamRunId ?? null,
      record.stepId ?? "",
      record.commandId,
      record.rawCommand.slice(0, 400),
      JSON.stringify(record.sanitizedParams),
      record.deviceId ?? null,
      record.workspaceGrantId ?? null,
      record.localScriptJobId ?? null,
      record.status,
      record.durationMs ?? null,
      JSON.stringify(record.resultSummary ?? {}),
      (record.errorCode ?? "").slice(0, 80),
      (record.errorNote ?? "").slice(0, 500),
      record.finished ?? false,
    );
  } catch (error) {
    if (!isMissingCliSchemaError(error)) {
      console.warn("CLI execution audit write failed", error);
    }
  }
}

function extractErrorInfo(error: unknown): { code: string; note: string } {
  if (error instanceof HttpException) {
    const resp = error.getResponse();
    if (typeof resp === "object" && resp !== null && "error" in resp) {
      const inner = (resp as { error?: { code?: unknown; message?: unknown } })
        .error;
      return {
        code: String(inner?.code || `HTTP_${error.getStatus()}`),
        note: String(inner?.message || error.message || "执行失败"),
      };
    }
    return {
      code: `HTTP_${error.getStatus()}`,
      note: error.message || "执行失败",
    };
  }
  return {
    code: "CLI_EXECUTION_ERROR",
    note: error instanceof Error ? error.message : String(error || "执行失败"),
  };
}

/** 列出当前账号的工作区持久化目录授权。 */
export async function listWorkspaceGrants(
  c: Context,
  options?: { deviceId?: string; includeRevoked?: boolean },
): Promise<WorkspaceGrantView[]> {
  requireAssistant(c);
  if (options?.deviceId) parse(z.string().uuid(), options.deviceId);
  const found = await rows(
    db,
    `SELECT g.*, d.name AS device_name
     FROM public.assistant_desktop_workspace_grants g
     LEFT JOIN public.assistant_desktop_devices d ON d.id = g.device_id
     WHERE g.user_id = $1::bigint
       AND ($2::uuid IS NULL OR g.device_id = $2::uuid)
       AND ($3::boolean OR g.revoked_at IS NULL)
     ORDER BY (g.revoked_at IS NOT NULL) ASC, g.updated_at DESC`,
    c.actor.id,
    options?.deviceId ?? null,
    options?.includeRevoked === true,
  );
  return found.map(workspaceGrantView);
}

/** 仅允许通过桌面端原生弹窗选择结果创建或续签持久化目录授权（禁止手填路径）。 */
export async function createWorkspaceGrantFromPick(
  c: Context,
  body: unknown,
): Promise<WorkspaceGrantView> {
  requireAssistant(c);
  const input = parse(workspaceGrantCreateSchema, body);
  for (const cmdId of input.allowedCommands) {
    if (!cliCommandById.has(cmdId)) {
      fail("VALIDATION_ERROR", `未登记的命令 ID：${cmdId}`, 400);
    }
  }

  return db.$transaction(async (tx) => {
    const dev = await one(
      tx,
      `SELECT id, name, authorization_id, folder_pick_state
       FROM public.assistant_desktop_devices
       WHERE id = $1::uuid
         AND user_id = $2::bigint
         AND platform = 'windows'
         AND token_hash IS NOT NULL
         AND revoked_at IS NULL
         AND expires_at > now()
       FOR UPDATE`,
      input.deviceId,
      c.actor.id,
    );
    if (!dev) fail("NOT_FOUND", "电脑连接不存在或已失效", 404);
    if (!dev.authorization_id) {
      fail(
        "DEVICE_UNAUTHORIZED",
        "请先在该 Windows 桌面端开启本机操作授权后再添加目录授权",
        409,
      );
    }

    const parsedPick = desktopFolderPickStateSchema.safeParse(
      dev.folder_pick_state,
    );
    if (!parsedPick.success || parsedPick.data.requestId !== input.requestId) {
      fail("NOT_FOUND", "文件夹选择请求不存在或已被新请求覆盖", 404);
    }
    const picked = parsedPick.data;
    if (picked.status === "CONSUMED") {
      fail("DUPLICATE_PICK", "此目录选择已使用，请重新在桌面端选择目录", 409);
    }
    const age = Date.now() - Date.parse(picked.updatedAt ?? "");
    if (
      picked.status !== "DONE" ||
      !Number.isFinite(age) ||
      age > 300_000 ||
      !isValidLocalWindowsDir(picked.path)
    ) {
      fail("PICK_REQUIRED", "请在目标电脑上重新选择文件夹（5 分钟内有效）", 409);
    }

    const rootPath = picked.path.trim().replace(/^["']|["']$/g, "").replace(/\\+$/, "");
    const normalizedRoot = normalizeWindowsGrantRoot(rootPath);
    const expiresAt =
      input.expiresInDays === null
        ? null
        : new Date(Date.now() + input.expiresInDays * 86_400_000).toISOString();

    const existing = await one(
      tx,
      `SELECT id FROM public.assistant_desktop_workspace_grants
       WHERE user_id = $1::bigint
         AND device_id = $2::uuid
         AND normalized_root = $3
         AND revoked_at IS NULL
       LIMIT 1`,
      c.actor.id,
      input.deviceId,
      normalizedRoot,
    );

    const saved = existing
      ? await one(
          tx,
          `UPDATE public.assistant_desktop_workspace_grants
           SET root_path = $3,
               label = $4,
               access_mode = $5,
               allowed_employee_ids = $6::uuid[],
               allowed_commands = $7::text[],
               expires_at = $8::timestamptz,
               updated_at = now()
           WHERE id = $1::uuid AND user_id = $2::bigint
           RETURNING *`,
          existing.id,
          c.actor.id,
          rootPath,
          input.label,
          input.accessMode,
          input.allowedEmployeeIds,
          input.allowedCommands,
          expiresAt,
        )
      : await one(
          tx,
          `INSERT INTO public.assistant_desktop_workspace_grants(
             id, user_id, device_id, root_path, normalized_root, label,
             access_mode, allowed_employee_ids, allowed_commands, expires_at
           ) VALUES (
             $1::uuid, $2::bigint, $3::uuid, $4, $5, $6,
             $7, $8::uuid[], $9::text[], $10::timestamptz
           )
           RETURNING *`,
          randomUUID(),
          c.actor.id,
          input.deviceId,
          rootPath,
          normalizedRoot,
          input.label,
          input.accessMode,
          input.allowedEmployeeIds,
          input.allowedCommands,
          expiresAt,
        );

    const consumedState: DesktopFolderPickState = {
      ...picked,
      status: "CONSUMED",
      consumedJobId: String(saved!.id),
      updatedAt: new Date().toISOString(),
    };
    await one(
      tx,
      `UPDATE public.assistant_desktop_devices
       SET folder_pick_state = $3::jsonb
       WHERE id = $1::uuid AND user_id = $2::bigint
       RETURNING id`,
      input.deviceId,
      c.actor.id,
      JSON.stringify(consumedState),
    );

    return workspaceGrantView({ ...saved!, device_name: dev.name });
  });
}

/** 撤销某条工作区目录授权。 */
export async function revokeWorkspaceGrant(
  c: Context,
  grantId: string,
): Promise<{ revoked: true; id: string }> {
  requireAssistant(c);
  parse(z.string().uuid(), grantId);
  const updated = await one(
    db,
    `UPDATE public.assistant_desktop_workspace_grants
     SET revoked_at = now(), updated_at = now()
     WHERE id = $1::uuid AND user_id = $2::bigint AND revoked_at IS NULL
     RETURNING id`,
    grantId,
    c.actor.id,
  );
  if (!updated) fail("NOT_FOUND", "目录授权不存在或已撤销", 404);
  return { revoked: true, id: String(updated.id) };
}

/** 精确匹配覆盖目标目录的最具体有效授权（按 normalized_root 最长前缀优先）。 */
export async function matchWorkspaceGrantForDir(input: {
  userId: string;
  deviceId: string;
  targetDir: string;
  requiredMode: WorkspaceGrantAccessMode;
  commandId: string;
  employeeId?: string;
}): Promise<{
  grant: WorkspaceGrantView | null;
  reason?: "NO_GRANT" | "MODE_INSUFFICIENT" | "EMPLOYEE_NOT_ALLOWED" | "COMMAND_NOT_ALLOWED";
}> {
  if (!isValidLocalWindowsDir(input.targetDir)) {
    return { grant: null, reason: "NO_GRANT" };
  }
  const activeRows = await rows(
    db,
    `SELECT * FROM public.assistant_desktop_workspace_grants
     WHERE user_id = $1::bigint
       AND device_id = $2::uuid
       AND revoked_at IS NULL
       AND (expires_at IS NULL OR expires_at > now())
     ORDER BY length(normalized_root) DESC, updated_at DESC`,
    input.userId,
    input.deviceId,
  );

  const covering = activeRows.filter((row) =>
    isPathWithinGrantRoot(input.targetDir, String(row.normalized_root)),
  );
  if (!covering.length) {
    return { grant: null, reason: "NO_GRANT" };
  }

  let sawModeFail = false;
  let sawEmployeeFail = false;
  let sawCommandFail = false;
  for (const row of covering) {
    const view = workspaceGrantView(row);
    if (!accessModeSatisfies(view.accessMode, input.requiredMode)) {
      sawModeFail = true;
      continue;
    }
    if (
      view.allowedEmployeeIds.length > 0 &&
      (!input.employeeId || !view.allowedEmployeeIds.includes(input.employeeId))
    ) {
      sawEmployeeFail = true;
      continue;
    }
    if (
      view.allowedCommands.length > 0 &&
      !view.allowedCommands.includes(input.commandId)
    ) {
      sawCommandFail = true;
      continue;
    }
    return { grant: view };
  }
  if (sawEmployeeFail) return { grant: null, reason: "EMPLOYEE_NOT_ALLOWED" };
  if (sawCommandFail) return { grant: null, reason: "COMMAND_NOT_ALLOWED" };
  if (sawModeFail) return { grant: null, reason: "MODE_INSUFFICIENT" };
  return { grant: null, reason: "NO_GRANT" };
}

function resolveCommandSpec(input: {
  commandId?: string;
  rawCommand?: string;
  args: Record<string, unknown>;
}): { spec: CliCommandSpec; rawText: string; argText: string } {
  if (input.rawCommand) {
    const parsed = parseWorkCommand(input.rawCommand);
    const spec = findCliCommandBySyntax(parsed.command);
    if (!spec) {
      throw Error("未登记的命令，请从命令库选择");
    }
    return { spec, rawText: input.rawCommand.trim(), argText: parsed.arg };
  }
  const spec = findCliCommandById(input.commandId || "");
  if (!spec) {
    throw Error("未登记的命令，请从命令库选择");
  }
  const argText =
    typeof input.args.id === "string"
      ? input.args.id.trim()
      : typeof input.args.query === "string"
        ? input.args.query.trim()
        : typeof input.args.instruction === "string"
          ? input.args.instruction.trim()
          : typeof input.args.prefix === "string"
            ? input.args.prefix.trim()
            : "";
  const rawText = `xuti ${spec.cliSyntax}${argText ? " " + argText : ""}`;
  return { spec, rawText, argText };
}

/** 统一 CLI 命令执行网关（承接网页端、AI 员工及后续外部 CLI / MCP 调用）。 */
export async function executeWorkspaceCliCommand(
  c: Context,
  input: unknown,
  meta: {
    callerType: CliCallerType;
    employeeId?: string | null;
    teamRunId?: string | null;
    stepId?: string;
    employeeKind?: "image" | "video" | "writing" | "research" | "review" | "custom";
  } = { callerType: "web_cli" },
): Promise<{
  executionId: string;
  commandId: string;
  status: CliExecutionStatus;
  durationMs: number;
  data?: unknown;
  job?: unknown;
  workspaceGrantId?: string;
}> {
  requireAssistant(c);
  const body = parse(cliExecuteRequestSchema, input);
  const executionId = randomUUID();
  const startedAt = Date.now();
  const sanitizedBase = sanitizeCliParams({
    ...body.args,
    ...(body.deviceId ? { deviceId: body.deviceId } : {}),
    ...(body.inputDir ? { inputDir: body.inputDir } : {}),
  });

  let resolved: { spec: CliCommandSpec; rawText: string; argText: string };
  try {
    resolved = resolveCommandSpec(body);
  } catch (error) {
    const note = error instanceof Error ? error.message : "未登记的命令";
    await writeCliAuditRecord({
      id: executionId,
      userId: c.actor.id,
      callerType: meta.callerType,
      employeeId: meta.employeeId,
      teamRunId: meta.teamRunId,
      stepId: meta.stepId,
      commandId: body.commandId || "unknown",
      rawCommand: body.rawCommand || body.commandId || "",
      sanitizedParams: sanitizedBase,
      status: "DENIED",
      durationMs: Date.now() - startedAt,
      errorCode: "UNKNOWN_CLI_COMMAND",
      errorNote: note,
      finished: true,
    });
    fail("UNKNOWN_CLI_COMMAND", note, 400);
  }

  const { spec, rawText, argText } = resolved;

  if (spec.target === "cloud") {
    try {
      let data: unknown;
      switch (spec.id) {
        case "employee.list":
          data = await listEmployees(c);
          break;
        case "task.list":
          data = await listEmployeeTasks(c);
          break;
        case "task.show":
        case "task.watch":
          parse(z.string().uuid(), argText);
          data = await readEmployeeTask(c, argText);
          break;
        case "goal.list":
          data = await listGoals(c);
          break;
        case "goal.deliveries":
          parse(z.string().uuid(), argText);
          data = await goalDeliveries(c, argText);
          break;
        case "knowledge.search": {
          const query = parse(z.string().trim().min(1).max(200), argText);
          data =
            meta.callerType === "ai_employee" && meta.employeeId
              ? {
                  notes: await searchEmployeeKnowledge(
                    c.actor.id,
                    meta.employeeId,
                    query,
                    { limit: 8 },
                  ),
                }
              : await listKnowledge(c, query);
          break;
        }
        case "knowledge.show": {
          const noteId = parse(z.string().uuid(), argText);
          if (meta.callerType === "ai_employee" && meta.employeeId) {
            const granted = await one(
              db,
              `SELECT 1 FROM public.assistant_knowledge_grants
               WHERE user_id = $1::bigint AND employee_id = $2::uuid AND note_id = $3::uuid
               LIMIT 1`,
              c.actor.id,
              meta.employeeId,
              noteId,
            );
            if (!granted) {
              await writeCliAuditRecord({
                id: executionId,
                userId: c.actor.id,
                callerType: meta.callerType,
                employeeId: meta.employeeId,
                teamRunId: meta.teamRunId,
                stepId: meta.stepId,
                commandId: spec.id,
                rawCommand: rawText,
                sanitizedParams: sanitizedBase,
                status: "DENIED",
                durationMs: Date.now() - startedAt,
                errorCode: "FORBIDDEN",
                errorNote: "该员工未获授权读取指定知识库笔记",
                finished: true,
              });
              fail("FORBIDDEN", "该员工未获授权读取指定知识库笔记", 403);
            }
          }
          data = await readKnowledgeNote(c, noteId);
          break;
        }
        case "desktop.status": {
          const state = await desktopState(c);
          data = {
            preferredDedicatedDeviceId: state.preferredDedicatedDeviceId,
            devices: state.devices.map((d) => ({
              id: d.id,
              name: d.name,
              platform: d.platform,
              online: d.online,
              crossWindowAuthorized: d.crossWindowAuthorized,
              copilotCapable: Boolean(d.copilotCapable),
              somCapable: Boolean(d.somCapable),
              guideOverlayCapable: Boolean(d.guideOverlayCapable),
              localPythonReady: Boolean(d.localPythonEnv?.ready),
            })),
            recentTasks: state.tasks.slice(0, 5).map((t) => ({
              id: t.id,
              instruction: t.instruction,
              status: t.status,
              stage: t.stage,
              executionMode: t.executionMode ?? "drive",
              window: t.window,
              updatedAt: t.updatedAt,
            })),
          };
          break;
        }
        case "desktop.guide":
        case "desktop.run": {
          const instructionText = parse(
            z.string().trim().min(2).max(2000),
            argText || String(body.args.instruction ?? ""),
          );
          const requestedMode =
            spec.id === "desktop.guide"
              ? "guide"
              : parse(
                  z.enum(["dry_run", "guide", "background", "drive"]).default("dry_run"),
                  body.args.mode,
                );
          const state = await desktopState(c);
          const pickedDevice = body.deviceId
            ? state.devices.find((d) => d.id === body.deviceId)
            : state.devices.find(
                (d) =>
                  d.online &&
                  d.crossWindowAuthorized &&
                  d.platform !== "macos",
              );
          if (!pickedDevice) {
            fail(
              "DEVICE_OFFLINE",
              "没有找到在线且已授权的 Windows 电脑，请先打开小序桌面端并完成授权。",
              409,
            );
          }
          const created = await queueDesktopTask(c, {
            deviceId: pickedDevice.id,
            requestId: body.requestId ?? randomUUID(),
            instruction: instructionText,
            executionMode: requestedMode as DesktopExecutionMode,
          });
          data = {
            task: created,
            executionMode: requestedMode,
            deviceName: pickedDevice.name,
          };
          break;
        }
        default:
          fail("UNKNOWN_CLI_COMMAND", `未实现的命令：${spec.id}`, 400);
      }
      const durationMs = Math.max(0, Date.now() - startedAt);
      await writeCliAuditRecord({
        id: executionId,
        userId: c.actor.id,
        callerType: meta.callerType,
        employeeId: meta.employeeId,
        teamRunId: meta.teamRunId,
        stepId: meta.stepId,
        commandId: spec.id,
        rawCommand: rawText,
        sanitizedParams: sanitizedBase,
        status: "DONE",
        durationMs,
        resultSummary: truncateCliSummary(data),
        finished: true,
      });
      return {
        executionId,
        commandId: spec.id,
        status: "DONE",
        durationMs,
        data,
      };
    } catch (error) {
      // 避免重复写 DENIED 审计
      const info = extractErrorInfo(error);
      if (
        !(
          spec.id === "knowledge.show" &&
          meta.callerType === "ai_employee" &&
          info.code === "FORBIDDEN"
        )
      ) {
        await writeCliAuditRecord({
          id: executionId,
          userId: c.actor.id,
          callerType: meta.callerType,
          employeeId: meta.employeeId,
          teamRunId: meta.teamRunId,
          stepId: meta.stepId,
          commandId: spec.id,
          rawCommand: rawText,
          sanitizedParams: sanitizedBase,
          status: "FAILED",
          durationMs: Math.max(0, Date.now() - startedAt),
          errorCode: info.code,
          errorNote: info.note,
          finished: true,
        });
      }
      throw error;
    }
  }

  // 本机命令分支 1：网页端临时选框提交（复用原子核销与审计）
  if (body.requestId && meta.callerType === "web_cli") {
    if (!body.deviceId) {
      fail("VALIDATION_ERROR", "临时目录执行需指定目标 deviceId", 400);
    }
    const job = await submitWorkspaceBatch(c, {
      command: spec.cliSyntax,
      deviceId: body.deviceId,
      requestId: body.requestId,
      recursive: Boolean(body.args.recursive),
      prefix:
        typeof body.args.prefix === "string" ? body.args.prefix : argText,
      dedupe: Array.isArray(body.args.dedupe) ? body.args.dedupe : [],
      group: typeof body.args.group === "string" ? body.args.group : "",
      sum: Array.isArray(body.args.sum) ? body.args.sum : [],
      maxSummaryChars:
        typeof body.args.maxSummaryChars === "number"
          ? body.args.maxSummaryChars
          : 2000,
    });
    return {
      executionId,
      commandId: spec.id,
      status: "QUEUED",
      durationMs: Math.max(0, Date.now() - startedAt),
      job,
    };
  }

  // 本机命令分支 2：基于持久化工作区目录授权（Workspace Grant）执行
  const targetDir = (body.inputDir || "").trim();
  if (!targetDir || !isValidLocalWindowsDir(targetDir)) {
    const note = "请提供有效的本机工作目录，或在桌面端选择文件夹";
    await writeCliAuditRecord({
      id: executionId,
      userId: c.actor.id,
      callerType: meta.callerType,
      employeeId: meta.employeeId,
      teamRunId: meta.teamRunId,
      stepId: meta.stepId,
      commandId: spec.id,
      rawCommand: rawText,
      sanitizedParams: sanitizedBase,
      deviceId: body.deviceId ?? null,
      status: "DENIED",
      durationMs: Math.max(0, Date.now() - startedAt),
      errorCode: "INVALID_LOCAL_DIR",
      errorNote: note,
      finished: true,
    });
    fail("INVALID_LOCAL_DIR", note, 400);
  }

  const deviceId =
    body.deviceId ?? (await findReadyLocalPythonDevice(c.actor.id))?.id;
  if (!deviceId) {
    const note = "未检测到在线且已授权的 Windows 桌面助手";
    await writeCliAuditRecord({
      id: executionId,
      userId: c.actor.id,
      callerType: meta.callerType,
      employeeId: meta.employeeId,
      teamRunId: meta.teamRunId,
      stepId: meta.stepId,
      commandId: spec.id,
      rawCommand: rawText,
      sanitizedParams: sanitizedBase,
      status: "FAILED",
      durationMs: Math.max(0, Date.now() - startedAt),
      errorCode: "LOCAL_PYTHON_DEVICE_UNAVAILABLE",
      errorNote: note,
      finished: true,
    });
    fail("LOCAL_PYTHON_DEVICE_UNAVAILABLE", note, 409);
  }

  const requiredMode = spec.requiredAccessMode ?? "read_only";
  const matched = await matchWorkspaceGrantForDir({
    userId: c.actor.id,
    deviceId,
    targetDir,
    requiredMode,
    commandId: spec.id,
    employeeId: meta.employeeId ?? undefined,
  });
  if (!matched.grant) {
    const isApprovalNeeded = matched.reason === "NO_GRANT";
    const status: CliExecutionStatus = isApprovalNeeded
      ? "APPROVAL_REQUIRED"
      : "DENIED";
    const note =
      matched.reason === "MODE_INSUFFICIENT"
        ? `当前目录授权模式不足以执行 ${spec.title}`
        : matched.reason === "EMPLOYEE_NOT_ALLOWED"
          ? "当前员工不在该目录授权范围内"
          : matched.reason === "COMMAND_NOT_ALLOWED"
            ? "当前命令不在该目录授权范围内"
            : "该目录尚未加入持久化工作区授权，请先在 CLI 命令库通过桌面端添加授权";
    await writeCliAuditRecord({
      id: executionId,
      userId: c.actor.id,
      callerType: meta.callerType,
      employeeId: meta.employeeId,
      teamRunId: meta.teamRunId,
      stepId: meta.stepId,
      commandId: spec.id,
      rawCommand: rawText,
      sanitizedParams: sanitizedBase,
      deviceId,
      status,
      durationMs: Math.max(0, Date.now() - startedAt),
      errorCode: "WORKSPACE_GRANT_REQUIRED",
      errorNote: note,
      finished: true,
    });
    fail("WORKSPACE_GRANT_REQUIRED", note, 403);
  }

  const isVideoPolish = spec.localScriptKind === "video_edit_batch";
  const uniqueSubdir = isVideoPolish
    ? `小序视频精修_${buildAuditStamp()}_${randomUUID().slice(0, 8)}`
    : `小序静默处理_${buildAuditStamp()}_${randomUUID().slice(0, 8)}`;
  const rawPolish =
    body.args.polishOptions &&
    typeof body.args.polishOptions === "object" &&
    !Array.isArray(body.args.polishOptions)
      ? (body.args.polishOptions as Record<string, unknown>)
      : {};
  const job = await queueLocalScriptJob(c, {
    deviceId,
    teamRunId: meta.teamRunId ?? null,
    stepId: meta.stepId ?? "",
    employeeKind: meta.employeeKind ?? (isVideoPolish ? "video" : "custom"),
    scriptKind: spec.localScriptKind ?? "silent_data_batch",
    workspaceGrantRoot: matched.grant.rootPath,
    params: isVideoPolish
      ? {
          title: `CLI · ${spec.title}`,
          inputDir: targetDir,
          outputSubdir: uniqueSubdir,
          editMode: "polish",
          aspectRatio: "original",
          keepOriginalAudio: true,
          bgmStyle: "none",
          polishOptions: {
            trimSilence:
              typeof rawPolish.trimSilence === "boolean"
                ? rawPolish.trimSilence
                : true,
            loudnorm:
              typeof rawPolish.loudnorm === "boolean"
                ? rawPolish.loudnorm
                : true,
            bgmDucking:
              typeof rawPolish.bgmDucking === "boolean"
                ? rawPolish.bgmDucking
                : true,
            denoiseAudio:
              typeof rawPolish.denoiseAudio === "boolean"
                ? rawPolish.denoiseAudio
                : true,
            upscale: Boolean(rawPolish.upscale),
            interpolate60fps: Boolean(rawPolish.interpolate60fps),
            faceRestore: Boolean(rawPolish.faceRestore),
            sceneDetect:
              typeof rawPolish.sceneDetect === "boolean"
                ? rawPolish.sceneDetect
                : true,
            colorGrade:
              typeof rawPolish.colorGrade === "string"
                ? rawPolish.colorGrade
                : "cinema_oriental",
          },
        }
      : {
          operation: spec.silentOperation ?? "folder_inventory",
          title: `CLI · ${spec.title}`,
          inputDir: targetDir,
          outputSubdir: uniqueSubdir,
          recursive: Boolean(body.args.recursive),
          renamePrefix:
            typeof body.args.prefix === "string" ? body.args.prefix : argText,
          dedupeByColumns: Array.isArray(body.args.dedupe)
            ? body.args.dedupe
            : [],
          groupByColumn:
            typeof body.args.group === "string" ? body.args.group : "",
          sumColumns: Array.isArray(body.args.sum) ? body.args.sum : [],
          maxSummaryChars:
            typeof body.args.maxSummaryChars === "number"
              ? body.args.maxSummaryChars
              : 2000,
        },
  });

  await writeCliAuditRecord({
    id: executionId,
    userId: c.actor.id,
    callerType: meta.callerType,
    employeeId: meta.employeeId,
    teamRunId: meta.teamRunId,
    stepId: meta.stepId,
    commandId: spec.id,
    rawCommand: rawText,
    sanitizedParams: sanitizedBase,
    deviceId,
    workspaceGrantId: matched.grant.id,
    localScriptJobId: job.id,
    status: "QUEUED",
    finished: false,
  });

  return {
    executionId,
    commandId: spec.id,
    status: "QUEUED",
    durationMs: Math.max(0, Date.now() - startedAt),
    job,
    workspaceGrantId: matched.grant.id,
  };
}

/** 按当前账号查询 CLI 命令执行审计记录与聚合指标。 */
export async function listCliExecutions(
  c: Context,
  query?: {
    limit?: number;
    callerType?: string;
    commandId?: string;
    status?: string;
    teamRunId?: string;
  },
): Promise<CliAuditOverview> {
  requireAssistant(c);
  const limit = Math.max(1, Math.min(100, Math.trunc(query?.limit ?? 30)));
  if (query?.teamRunId) parse(z.string().uuid(), query.teamRunId);
  const [itemRows, statsRow] = await Promise.all([
    rows(
      db,
      `SELECT * FROM public.assistant_cli_executions
       WHERE user_id = $1::bigint
         AND ($2::text IS NULL OR caller_type = $2)
         AND ($3::text IS NULL OR command_id = $3)
         AND ($4::text IS NULL OR status = $4)
         AND ($5::uuid IS NULL OR team_run_id = $5::uuid)
       ORDER BY created_at DESC
       LIMIT $6::int`,
      c.actor.id,
      query?.callerType || null,
      query?.commandId || null,
      query?.status || null,
      query?.teamRunId || null,
      limit,
    ),
    one(
      db,
      `SELECT
         count(*)::int AS total,
         count(*) FILTER (WHERE status = 'DONE')::int AS done,
         count(*) FILTER (WHERE status = 'FAILED')::int AS failed,
         count(*) FILTER (WHERE status IN ('DENIED', 'APPROVAL_REQUIRED'))::int AS denied_or_approval,
         avg(duration_ms) FILTER (WHERE duration_ms IS NOT NULL) AS avg_duration_ms
       FROM public.assistant_cli_executions
       WHERE user_id = $1::bigint
         AND ($2::text IS NULL OR caller_type = $2)
         AND ($3::text IS NULL OR command_id = $3)
         AND ($4::text IS NULL OR status = $4)
         AND ($5::uuid IS NULL OR team_run_id = $5::uuid)`,
      c.actor.id,
      query?.callerType || null,
      query?.commandId || null,
      query?.status || null,
      query?.teamRunId || null,
    ),
  ]);

  return {
    total: Number(statsRow?.total ?? 0),
    done: Number(statsRow?.done ?? 0),
    failed: Number(statsRow?.failed ?? 0),
    deniedOrApproval: Number(statsRow?.denied_or_approval ?? 0),
    avgDurationMs:
      statsRow?.avg_duration_ms === null ||
      statsRow?.avg_duration_ms === undefined
        ? null
        : Math.round(Number(statsRow.avg_duration_ms)),
    items: itemRows.map(cliExecutionView),
  };
}

/** 构造面向 AI 员工的单一受控 Function Calling 工具定义，枚举严格限定在该员工允许的命令集合内。 */
export function buildEmployeeCliToolDefinition(
  allowedCommands: readonly string[],
) {
  const specs = allowedCommands
    .map((id) => findCliCommandById(id))
    .filter((s): s is CliCommandSpec => Boolean(s));
  const summaryLines = specs.map(
    (s) =>
      `- ${s.id}（${s.title}，${s.target === "cloud" ? "云端查询" : "本机目录"}）：${s.description}`,
  );
  return {
    type: "function",
    function: {
      name: "run_xuti_cli",
      description: [
        "执行工作台已登记的零 Token 受控 CLI 命令（云端查询或已授权 Windows 工作区目录批处理，原件保留写入独立子目录，全程审计）。",
        "当前岗位允许调用的命令：",
        ...summaryLines,
        "禁止猜测或编造未授权的本机目录路径；若缺少目录授权或命中审批命令，系统会暂停等待用户确认。",
      ].join("\n"),
      parameters: {
        type: "object",
        properties: {
          commandId: {
            type: "string",
            enum: specs.map((s) => s.id),
            description: "要执行的已登记 CLI 命令 ID",
          },
          id: {
            type: "string",
            description:
              "目标记录 UUID（task.show / goal.deliveries / knowledge.show 使用）",
          },
          query: {
            type: "string",
            description: "搜索关键词（knowledge.search 使用，最多 200 字）",
          },
          inputDir: {
            type: "string",
            description:
              "本机命令源目录绝对路径（必须位于已授权工作区目录内）",
          },
          deviceId: {
            type: "string",
            description: "可选：多台电脑在线时指定目标 Windows 设备 UUID",
          },
          recursive: {
            type: "boolean",
            description: "可选：本机命令是否递归扫描子目录",
          },
          prefix: {
            type: "string",
            description: "files.rename_copy 专用：副本文件名前缀",
          },
          dedupe: {
            type: "array",
            items: { type: "string" },
            description: "table.merge 专用：按指定列名联合去重",
          },
          group: {
            type: "string",
            description: "table.merge 专用：分组透视列名",
          },
          sum: {
            type: "array",
            items: { type: "string" },
            description: "table.merge 专用：需要统计汇总的数值列名",
          },
          maxSummaryChars: {
            type: "integer",
            description: "docs.extract 专用：返回摘要最大字数（默认 2000）",
          },
        },
        required: ["commandId"],
        additionalProperties: false,
      },
    },
  };
}

/** 查询当前员工在在线已授权 Windows 设备上可直接使用的持久化工作区目录授权。 */
export async function listEmployeeAccessibleWorkspaceGrants(
  userId: string,
  employeeId: string,
  allowedCommands: readonly string[],
): Promise<
  Array<{
    grantId: string;
    deviceId: string;
    deviceName: string;
    rootPath: string;
    label: string;
    accessMode: WorkspaceGrantAccessMode;
  }>
> {
  try {
    const found = await rows(
      db,
      `SELECT g.id, g.device_id, d.name AS device_name, g.root_path, g.label,
              g.access_mode, g.allowed_employee_ids, g.allowed_commands
       FROM public.assistant_desktop_workspace_grants g
       JOIN public.assistant_desktop_devices d ON d.id = g.device_id
       WHERE g.user_id = $1::bigint
         AND g.revoked_at IS NULL
         AND (g.expires_at IS NULL OR g.expires_at > now())
         AND d.platform = 'windows'
         AND d.token_hash IS NOT NULL
         AND d.revoked_at IS NULL
         AND d.expires_at > now()
         AND d.authorization_id IS NOT NULL
         AND coalesce(d.local_python_worker, false) = true
         AND d.last_seen_at > now() - interval '25 seconds'
       ORDER BY length(g.normalized_root) DESC, g.updated_at DESC`,
      userId,
    );
    const out: Array<{
      grantId: string;
      deviceId: string;
      deviceName: string;
      rootPath: string;
      label: string;
      accessMode: WorkspaceGrantAccessMode;
    }> = [];
    for (const row of found) {
      const empIds = Array.isArray(row.allowed_employee_ids)
        ? row.allowed_employee_ids.map(String)
        : [];
      if (empIds.length > 0 && (!employeeId || !empIds.includes(employeeId))) {
        continue;
      }
      const cmdIds = Array.isArray(row.allowed_commands)
        ? row.allowed_commands.map(String)
        : [];
      if (
        cmdIds.length > 0 &&
        allowedCommands.length > 0 &&
        !cmdIds.some((id) => allowedCommands.includes(id))
      ) {
        continue;
      }
      out.push({
        grantId: String(row.id),
        deviceId: String(row.device_id),
        deviceName: String(row.device_name || "Windows 电脑"),
        rootPath: String(row.root_path),
        label: String(row.label || ""),
        accessMode: row.access_mode as WorkspaceGrantAccessMode,
      });
    }
    return out;
  } catch (error) {
    if (isMissingCliSchemaError(error)) return [];
    throw error;
  }
}

/** 将超限落盘生成的 JSON 产物文件 ID 回填至审计记录。 */
export async function attachCliExecutionArtifact(
  executionId: string,
  artifactFileId: string,
): Promise<void> {
  try {
    await db.$executeRawUnsafe(
      `UPDATE public.assistant_cli_executions
       SET artifact_file_id = $2::uuid
       WHERE id = $1::uuid`,
      executionId,
      artifactFileId,
    );
  } catch (error) {
    if (!isMissingCliSchemaError(error)) {
      console.warn("CLI audit artifact attach skipped", error);
    }
  }
}

/** AI 员工调用 run_xuti_cli 的受控守卫入口（严格执行岗位白名单、配额熔断、审批门禁与审计留痕）。 */
export async function executeEmployeeCliTool(
  c: Context,
  params: {
    employeeId: string;
    employeeKind: CliEmployeeKind;
    cliPolicy?: EmployeeCliPolicy;
    teamRunId: string;
    stepId: string;
    commandId: string;
    args: Record<string, unknown>;
    inputDir?: string;
    deviceId?: string;
    callsSoFar: number;
    localJobsSoFar: number;
  },
) {
  requireAssistant(c);
  const commandId = String(params.commandId || "").trim();
  const sanitized = sanitizeCliParams({
    ...params.args,
    ...(params.inputDir ? { inputDir: params.inputDir } : {}),
    ...(params.deviceId ? { deviceId: params.deviceId } : {}),
  });
  const policy = resolveEffectiveEmployeeCliPolicy({
    kind: params.employeeKind,
    cliPolicy: params.cliPolicy,
  });

  if (!policy.enabled || !policy.allowedCommands.includes(commandId)) {
    const note = `当前员工岗位未授权调用命令：${commandId || "(空)"}`;
    await writeCliAuditRecord({
      id: randomUUID(),
      userId: c.actor.id,
      callerType: "ai_employee",
      employeeId: params.employeeId,
      teamRunId: params.teamRunId,
      stepId: params.stepId,
      commandId: commandId || "unknown",
      rawCommand: `xuti ${commandId || "unknown"}`,
      sanitizedParams: sanitized,
      deviceId: params.deviceId ?? null,
      status: "DENIED",
      durationMs: 0,
      errorCode: "EMPLOYEE_CLI_FORBIDDEN",
      errorNote: note,
      finished: true,
    });
    fail("EMPLOYEE_CLI_FORBIDDEN", note, 403);
  }

  const spec = findCliCommandById(commandId);
  if (!spec) {
    const note = `未登记的命令：${commandId}`;
    await writeCliAuditRecord({
      id: randomUUID(),
      userId: c.actor.id,
      callerType: "ai_employee",
      employeeId: params.employeeId,
      teamRunId: params.teamRunId,
      stepId: params.stepId,
      commandId,
      rawCommand: `xuti ${commandId}`,
      sanitizedParams: sanitized,
      status: "DENIED",
      durationMs: 0,
      errorCode: "UNKNOWN_CLI_COMMAND",
      errorNote: note,
      finished: true,
    });
    fail("UNKNOWN_CLI_COMMAND", note, 400);
  }

  if (params.callsSoFar >= policy.maxCallsPerRun) {
    const note = `本次任务 CLI 调用已达上限（${policy.maxCallsPerRun} 次）`;
    await writeCliAuditRecord({
      id: randomUUID(),
      userId: c.actor.id,
      callerType: "ai_employee",
      employeeId: params.employeeId,
      teamRunId: params.teamRunId,
      stepId: params.stepId,
      commandId: spec.id,
      rawCommand: `xuti ${spec.cliSyntax}`,
      sanitizedParams: sanitized,
      deviceId: params.deviceId ?? null,
      status: "DENIED",
      durationMs: 0,
      errorCode: "CLI_RUN_CALL_LIMIT",
      errorNote: note,
      finished: true,
    });
    fail("CLI_RUN_CALL_LIMIT", note, 429);
  }

  if (
    spec.target === "local_script" &&
    params.localJobsSoFar >= policy.maxLocalJobsPerRun
  ) {
    const note = `本次任务本机 CLI 批处理已达上限（${policy.maxLocalJobsPerRun} 次）`;
    await writeCliAuditRecord({
      id: randomUUID(),
      userId: c.actor.id,
      callerType: "ai_employee",
      employeeId: params.employeeId,
      teamRunId: params.teamRunId,
      stepId: params.stepId,
      commandId: spec.id,
      rawCommand: `xuti ${spec.cliSyntax}`,
      sanitizedParams: sanitized,
      deviceId: params.deviceId ?? null,
      status: "DENIED",
      durationMs: 0,
      errorCode: "CLI_RUN_LOCAL_LIMIT",
      errorNote: note,
      finished: true,
    });
    fail("CLI_RUN_LOCAL_LIMIT", note, 429);
  }

  if (
    policy.requireApprovalCommands.includes(spec.id) ||
    spec.riskLevel === "mutate"
  ) {
    const note = `员工请求执行受控命令「${spec.title}（${spec.id}）」，需要你在工作台核对并确认授权后再继续。`;
    await writeCliAuditRecord({
      id: randomUUID(),
      userId: c.actor.id,
      callerType: "ai_employee",
      employeeId: params.employeeId,
      teamRunId: params.teamRunId,
      stepId: params.stepId,
      commandId: spec.id,
      rawCommand: `xuti ${spec.cliSyntax}`,
      sanitizedParams: sanitized,
      deviceId: params.deviceId ?? null,
      status: "APPROVAL_REQUIRED",
      durationMs: 0,
      errorCode: "CLI_APPROVAL_REQUIRED",
      errorNote: note,
      finished: true,
    });
    fail("CLI_APPROVAL_REQUIRED", note, 403);
  }

  return executeWorkspaceCliCommand(
    c,
    {
      commandId: spec.id,
      args: params.args,
      ...(params.inputDir ? { inputDir: params.inputDir } : {}),
      ...(params.deviceId ? { deviceId: params.deviceId } : {}),
    },
    {
      callerType: "ai_employee",
      employeeId: params.employeeId,
      employeeKind: params.employeeKind,
      teamRunId: params.teamRunId,
      stepId: params.stepId,
    },
  );
}
