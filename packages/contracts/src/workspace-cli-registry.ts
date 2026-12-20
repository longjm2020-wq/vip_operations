import { z } from "zod";
import {
  isValidLocalWindowsDir,
  type LocalScriptKind,
  type SilentDataOperation,
} from "./desktop-local-script.js";

export const cliRiskLevels = ["read", "write_copy", "mutate"] as const;
export type CliRiskLevel = (typeof cliRiskLevels)[number];

export const cliTargets = ["cloud", "local_script"] as const;
export type CliTarget = (typeof cliTargets)[number];

export const workspaceGrantAccessModes = [
  "read_only",
  "copy_to_subdir",
  "read_write",
] as const;
export type WorkspaceGrantAccessMode = (typeof workspaceGrantAccessModes)[number];

export const cliCallerTypes = [
  "web_cli",
  "ai_employee",
  "external_cli",
] as const;
export type CliCallerType = (typeof cliCallerTypes)[number];

export const cliExecutionStatuses = [
  "QUEUED",
  "RUNNING",
  "DONE",
  "FAILED",
  "DENIED",
  "APPROVAL_REQUIRED",
  "CANCELED",
] as const;
export type CliExecutionStatus = (typeof cliExecutionStatuses)[number];

export const cliEmployeeKinds = [
  "image",
  "video",
  "review",
  "writing",
  "research",
  "custom",
] as const;
export type CliEmployeeKind = (typeof cliEmployeeKinds)[number];

export interface CliCommandSpec {
  id: string;
  cliSyntax: string;
  title: string;
  category: "员工" | "任务" | "目标" | "知识" | "本机";
  argHint: string;
  description: string;
  target: CliTarget;
  riskLevel: CliRiskLevel;
  requiredAccessMode?: WorkspaceGrantAccessMode;
  defaultEmployeeKinds: readonly CliEmployeeKind[];
  maxSummaryBytes: number;
  tokenCost: 0;
  localScriptKind?: LocalScriptKind;
  silentOperation?: SilentDataOperation;
}

/** 工作台 CLI 命令唯一事实源（驱动网页端命令库、执行网关、审计日志、后续 AI 员工 Tool Calling 与外部 CLI）。 */
export const cliCommandRegistry: readonly CliCommandSpec[] = [
  {
    id: "employee.list",
    cliSyntax: "employee list",
    title: "员工与接单状态",
    category: "员工",
    argHint: "",
    description: "查看当前账号下全部 AI 员工的接单状态、并发上限、执行数与排队数",
    target: "cloud",
    riskLevel: "read",
    defaultEmployeeKinds: ["research", "custom"],
    maxSummaryBytes: 4096,
    tokenCost: 0,
  },
  {
    id: "task.list",
    cliSyntax: "task list",
    title: "任务队列",
    category: "任务",
    argHint: "",
    description: "查看进行中与近期已结束的 AI 员工任务队列摘要",
    target: "cloud",
    riskLevel: "read",
    defaultEmployeeKinds: ["research", "custom"],
    maxSummaryBytes: 4096,
    tokenCost: 0,
  },
  {
    id: "task.show",
    cliSyntax: "task show",
    title: "任务详情和交付",
    category: "任务",
    argHint: "任务 ID",
    description: "查看指定任务 ID 的执行阶段、步骤与验收交付结果",
    target: "cloud",
    riskLevel: "read",
    defaultEmployeeKinds: ["image", "video", "review", "writing", "research", "custom"],
    maxSummaryBytes: 4096,
    tokenCost: 0,
  },
  {
    id: "task.watch",
    cliSyntax: "task watch",
    title: "跟踪任务进度",
    category: "任务",
    argHint: "任务 ID",
    description: "持续跟踪指定任务执行进度直至完成、失败、取消或待人工处理",
    target: "cloud",
    riskLevel: "read",
    defaultEmployeeKinds: [],
    maxSummaryBytes: 4096,
    tokenCost: 0,
  },
  {
    id: "goal.list",
    cliSyntax: "goal list",
    title: "目标列表",
    category: "目标",
    argHint: "",
    description: "查看当前账号下的周期/持续经营目标列表与轮次进度",
    target: "cloud",
    riskLevel: "read",
    defaultEmployeeKinds: ["research", "custom"],
    maxSummaryBytes: 4096,
    tokenCost: 0,
  },
  {
    id: "goal.deliveries",
    cliSyntax: "goal deliveries",
    title: "目标交付",
    category: "目标",
    argHint: "目标 ID",
    description: "查看指定目标各轮次已验收的交付成果索引",
    target: "cloud",
    riskLevel: "read",
    defaultEmployeeKinds: ["review", "writing", "research", "custom"],
    maxSummaryBytes: 4096,
    tokenCost: 0,
  },
  {
    id: "knowledge.search",
    cliSyntax: "knowledge search",
    title: "搜索知识库",
    category: "知识",
    argHint: "关键词",
    description: "按关键词检索知识库（AI 员工调用时严格受员工授权范围过滤）",
    target: "cloud",
    riskLevel: "read",
    defaultEmployeeKinds: ["image", "video", "review", "writing", "research", "custom"],
    maxSummaryBytes: 4096,
    tokenCost: 0,
  },
  {
    id: "knowledge.show",
    cliSyntax: "knowledge show",
    title: "阅读笔记",
    category: "知识",
    argHint: "笔记 ID",
    description: "读取指定笔记正文（AI 员工仅可读取明确授权给自身的笔记）",
    target: "cloud",
    riskLevel: "read",
    defaultEmployeeKinds: ["image", "video", "review", "writing", "research", "custom"],
    maxSummaryBytes: 4096,
    tokenCost: 0,
  },
  {
    id: "files.inventory",
    cliSyntax: "files inventory",
    title: "目录盘点与查重",
    category: "本机",
    argHint: "",
    description: "扫描本机目录文件数量、扩展名体积统计与重复文件校验",
    target: "local_script",
    riskLevel: "read",
    requiredAccessMode: "read_only",
    defaultEmployeeKinds: ["image", "video", "review", "research", "custom"],
    maxSummaryBytes: 4096,
    tokenCost: 0,
    localScriptKind: "silent_data_batch",
    silentOperation: "folder_inventory",
  },
  {
    id: "table.merge",
    cliSyntax: "table merge",
    title: "合并 CSV / Excel",
    category: "本机",
    argHint: "",
    description: "合并目录内表格、按列去重、分组汇总并对数值列求和（百分比列自动按均值统计）",
    target: "local_script",
    riskLevel: "write_copy",
    requiredAccessMode: "copy_to_subdir",
    defaultEmployeeKinds: ["research", "custom"],
    maxSummaryBytes: 4096,
    tokenCost: 0,
    localScriptKind: "silent_data_batch",
    silentOperation: "table_clean_merge",
  },
  {
    id: "files.rename_copy",
    cliSyntax: "files rename-copy",
    title: "复制并批量改名",
    category: "本机",
    argHint: "文件名前缀",
    description: "在独立子目录内生成带前缀的副本并输出回滚映射表，原件保持不变",
    target: "local_script",
    riskLevel: "write_copy",
    requiredAccessMode: "copy_to_subdir",
    defaultEmployeeKinds: ["image", "video", "custom"],
    maxSummaryBytes: 4096,
    tokenCost: 0,
    localScriptKind: "silent_data_batch",
    silentOperation: "batch_rename",
  },
  {
    id: "docs.extract",
    cliSyntax: "docs extract",
    title: "汇总文档正文",
    category: "本机",
    argHint: "",
    description: "提取 TXT/MD/CSV/JSON/DOCX/PDF 文本汇总至独立子目录并返回可配置预览摘要",
    target: "local_script",
    riskLevel: "read",
    requiredAccessMode: "read_only",
    defaultEmployeeKinds: ["writing", "research", "custom"],
    maxSummaryBytes: 4096,
    tokenCost: 0,
    localScriptKind: "silent_data_batch",
    silentOperation: "doc_extract_merge",
  },
  {
    id: "video.polish",
    cliSyntax: "video polish",
    title: "本机 GPU 视频精修与精剪",
    category: "本机",
    argHint: "",
    description:
      "调用本机显卡与 FFmpeg/Real-ESRGAN/RIFE/DeepFilterNet（按已安装工具自动启用）执行去气口、镜头切点检测、电影调色、超分补帧、-14 LUFS 母带与剪映草稿输出，原件保持不变",
    target: "local_script",
    riskLevel: "write_copy",
    requiredAccessMode: "copy_to_subdir",
    defaultEmployeeKinds: ["video", "custom"],
    maxSummaryBytes: 4096,
    tokenCost: 0,
    localScriptKind: "video_edit_batch",
  },
  {
    id: "desktop.status",
    cliSyntax: "desktop status",
    title: "桌面副驾状态与能力",
    category: "本机",
    argHint: "",
    description:
      "查看当前账号在线电脑、授权状态、SoM 精准定位/透明引导层能力及近期桌面任务摘要",
    target: "cloud",
    riskLevel: "read",
    defaultEmployeeKinds: [
      "image",
      "video",
      "review",
      "writing",
      "research",
      "custom",
    ],
    maxSummaryBytes: 4096,
    tokenCost: 0,
  },
  {
    id: "desktop.guide",
    cliSyntax: "desktop guide",
    title: "屏幕画圈引导教学",
    category: "本机",
    argHint: "引导目标",
    description:
      "在目标 Windows 电脑启动 Guide 透明穿透引导模式，仅画框标箭头提示操作步骤，零键鼠输入",
    target: "cloud",
    riskLevel: "read",
    defaultEmployeeKinds: ["image", "video", "writing", "research", "custom"],
    maxSummaryBytes: 4096,
    tokenCost: 0,
  },
  {
    id: "desktop.run",
    cliSyntax: "desktop run",
    title: "派发桌面副驾任务",
    category: "本机",
    argHint: "桌面指令",
    description:
      "向在线已授权 Windows 电脑派发桌面副驾任务（默认 dry_run 安全预演，可显式指定 guide / background / drive）",
    target: "cloud",
    riskLevel: "mutate",
    defaultEmployeeKinds: ["custom"],
    maxSummaryBytes: 4096,
    tokenCost: 0,
  },
] as const;

export const cliCommandById = new Map(
  cliCommandRegistry.map((spec) => [spec.id, spec]),
);
export const cliCommandBySyntax = new Map(
  cliCommandRegistry.map((spec) => [spec.cliSyntax, spec]),
);

export function findCliCommandById(id: string): CliCommandSpec | undefined {
  return cliCommandById.get(id.trim());
}

export function findCliCommandBySyntax(
  syntax: string,
): CliCommandSpec | undefined {
  return cliCommandBySyntax.get(syntax.trim().toLowerCase());
}

export const agentCallableCliCommands = cliCommandRegistry.filter(
  (spec) => spec.id !== "task.watch",
);
const agentCallableCommandIds = new Set(
  agentCallableCliCommands.map((spec) => spec.id),
);

/** 返回岗位默认最小权限对应的 CLI 命令 ID 列表。 */
export function defaultCliCommandsForEmployeeKind(kind: string): string[] {
  return agentCallableCliCommands
    .filter((spec) =>
      spec.defaultEmployeeKinds.includes(kind as CliEmployeeKind),
    )
    .map((spec) => spec.id);
}

/** 计算 AI 员工生效的 CLI 权限策略（未显式配置时按岗位默认最小权限收敛）。 */
export function resolveEffectiveEmployeeCliPolicy(input: {
  kind: string;
  cliPolicy?: {
    enabled?: boolean;
    allowedCommands?: readonly string[];
    requireApprovalCommands?: readonly string[];
    maxCallsPerRun?: number;
    maxLocalJobsPerRun?: number;
  };
}): {
  enabled: boolean;
  allowedCommands: string[];
  requireApprovalCommands: string[];
  maxCallsPerRun: number;
  maxLocalJobsPerRun: number;
} {
  const cfg = input.cliPolicy;
  if (cfg?.enabled === false) {
    return {
      enabled: false,
      allowedCommands: [],
      requireApprovalCommands: [],
      maxCallsPerRun: 0,
      maxLocalJobsPerRun: 0,
    };
  }
  const rawAllowed = cfg?.allowedCommands?.length
    ? cfg.allowedCommands
    : defaultCliCommandsForEmployeeKind(input.kind);
  const allowedCommands = [
    ...new Set(rawAllowed.filter((id) => agentCallableCommandIds.has(id))),
  ];
  const requireApprovalCommands = [
    ...new Set(
      (cfg?.requireApprovalCommands ?? []).filter((id) =>
        agentCallableCommandIds.has(id),
      ),
    ),
  ];
  const maxCallsPerRun = Math.max(
    1,
    Math.min(40, Math.trunc(cfg?.maxCallsPerRun ?? 12)),
  );
  const maxLocalJobsPerRun = Math.max(
    1,
    Math.min(10, Math.trunc(cfg?.maxLocalJobsPerRun ?? 4)),
  );
  return {
    enabled: true,
    allowedCommands,
    requireApprovalCommands,
    maxCallsPerRun,
    maxLocalJobsPerRun,
  };
}

/** 规范化 Windows 授权根目录（统一小写且以单个反斜杠结尾），杜绝兄弟前缀误匹配。 */
export function normalizeWindowsGrantRoot(raw: string): string {
  const cleaned = raw.trim().replace(/^["']|["']$/g, "").replace(/\\+$/, "");
  if (!isValidLocalWindowsDir(cleaned)) {
    throw Error("工作区目录路径无效，请选择本机实体磁盘内的普通文件夹");
  }
  return cleaned.toLowerCase() + "\\";
}

/** 校验目标目录是否严格位于已授权根目录内部（自身或其子目录）。 */
export function isPathWithinGrantRoot(
  targetDir: string,
  normalizedRoot: string,
): boolean {
  const cleanedTarget = targetDir
    .trim()
    .replace(/^["']|["']$/g, "")
    .replace(/\\+$/, "");
  if (!isValidLocalWindowsDir(cleanedTarget)) return false;
  const rootWithSlash = normalizedRoot.trim().toLowerCase().replace(/\\+$/, "") + "\\";
  if (rootWithSlash.length <= 3) return false;
  const targetWithSlash = cleanedTarget.toLowerCase() + "\\";
  return targetWithSlash === rootWithSlash || targetWithSlash.startsWith(rootWithSlash);
}

const accessModeRank: Record<WorkspaceGrantAccessMode, number> = {
  read_only: 1,
  copy_to_subdir: 2,
  read_write: 3,
};

export function accessModeSatisfies(
  granted: WorkspaceGrantAccessMode,
  required: WorkspaceGrantAccessMode,
): boolean {
  return accessModeRank[granted] >= accessModeRank[required];
}

export const workspaceGrantCreateSchema = z
  .object({
    deviceId: z.string().uuid(),
    requestId: z.string().uuid(),
    label: z.string().trim().max(80).default(""),
    accessMode: z.enum(workspaceGrantAccessModes).default("copy_to_subdir"),
    allowedEmployeeIds: z.array(z.string().uuid()).max(40).default([]),
    allowedCommands: z.array(z.string().trim().max(64)).max(40).default([]),
    expiresInDays: z
      .union([z.literal(7), z.literal(30), z.literal(90), z.null()])
      .default(30),
  })
  .strict();
export type WorkspaceGrantCreateInput = z.infer<
  typeof workspaceGrantCreateSchema
>;

export const cliExecuteRequestSchema = z
  .object({
    commandId: z.string().trim().min(1).max(64).optional(),
    rawCommand: z.string().trim().min(1).max(400).optional(),
    args: z.record(z.string(), z.unknown()).default({}),
    deviceId: z.string().uuid().optional(),
    requestId: z.string().uuid().optional(),
    inputDir: z.string().trim().max(260).optional(),
  })
  .strict()
  .refine(
    (v) => Boolean(v.commandId || v.rawCommand),
    "请提供 commandId 或 rawCommand",
  );
export type CliExecuteRequest = z.infer<typeof cliExecuteRequestSchema>;

export interface WorkspaceGrantView {
  id: string;
  deviceId: string;
  deviceName?: string;
  rootPath: string;
  label: string;
  accessMode: WorkspaceGrantAccessMode;
  allowedEmployeeIds: string[];
  allowedCommands: string[];
  expiresAt: string | null;
  revokedAt: string | null;
  active: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface CliExecutionView {
  id: string;
  callerType: CliCallerType;
  employeeId: string | null;
  teamRunId: string | null;
  stepId: string;
  commandId: string;
  rawCommand: string;
  sanitizedParams: Record<string, unknown>;
  deviceId: string | null;
  workspaceGrantId: string | null;
  localScriptJobId: string | null;
  status: CliExecutionStatus;
  durationMs: number | null;
  resultSummary: Record<string, unknown>;
  artifactFileId: string | null;
  errorCode: string;
  errorNote: string;
  createdAt: string;
  finishedAt: string | null;
}

export interface CliAuditOverview {
  total: number;
  done: number;
  failed: number;
  deniedOrApproval: number;
  avgDurationMs: number | null;
  items: CliExecutionView[];
}
