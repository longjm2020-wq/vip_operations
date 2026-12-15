import { z } from "zod";
import { countFolders } from "./desktop-folder-creation.js";
import { parseAssistantSiteSearch, parseAssistantWebCommand } from "./assistant-web-command.js";
import { maskWorkNames } from "./work-intent.js";

/** 通用任务执行引擎支持的受控白名单工具原语（严禁执行任意命令或脚本） */
export const taskEngineTools = [
  "desktop.file_plan",
  "desktop.file_copy",
  "desktop.file_inventory",
  "browser.background",
  "desktop.music_play",
  "desktop.app_isolated",
  "desktop.app_assist",
  "assistant.synthesize",
] as const;
export type TaskEngineTool = (typeof taskEngineTools)[number];

/** 四级执行优先级通道 + 云端交付汇总通道 */
export const taskChannels = [
  "local_code",
  "background_browser",
  "isolated_desktop",
  "foreground_assist",
  "cloud_synthesis",
] as const;
export type TaskChannel = (typeof taskChannels)[number];

/** 通道优先级数值（数字越小优先级越高、对真人使用电脑的干扰越低） */
export const taskChannelPriority: Record<TaskChannel, number> = {
  local_code: 1,
  background_browser: 2,
  isolated_desktop: 3,
  foreground_assist: 4,
  cloud_synthesis: 5,
};

/** 通道中文展示标签 */
export const taskChannelLabel: Record<TaskChannel, string> = {
  local_code: "本机代码",
  background_browser: "后台浏览",
  isolated_desktop: "AI 独立桌面",
  foreground_assist: "当前桌面协助",
  cloud_synthesis: "交付汇总",
};

/** 工具与允许执行通道的强约束映射（独立桌面任务绝不允许静默降级至当前桌面） */
export const toolAllowedChannels: Record<TaskEngineTool, readonly TaskChannel[]> = {
  "desktop.file_plan": ["local_code"],
  "desktop.file_copy": ["local_code"],
  "desktop.file_inventory": ["local_code"],
  "browser.background": ["background_browser"],
  "desktop.music_play": ["isolated_desktop"],
  "desktop.app_isolated": ["isolated_desktop"],
  "desktop.app_assist": ["foreground_assist"],
  "assistant.synthesize": ["cloud_synthesis"],
};

export const stepRisks = ["read_only", "reversible_write", "interactive_app"] as const;
export type StepRisk = (typeof stepRisks)[number];

export const taskStepStatuses = [
  "PENDING",
  "READY",
  "RUNNING",
  "NEEDS_CONFIRM",
  "VERIFYING",
  "PASSED",
  "FAILED",
  "RETRYING",
  "SKIPPED",
  "CANCELED",
] as const;
export type TaskStepStatus = (typeof taskStepStatuses)[number];

export const taskRunStatuses = [
  "PLANNED",
  "RUNNING",
  "WAITING_CONFIRM",
  "VERIFYING",
  "COMPLETED",
  "PARTIAL",
  "FAILED",
  "CANCELED",
] as const;
export type TaskRunStatus = (typeof taskRunStatuses)[number];

export const taskPlanSources = ["local_rule", "skill_reuse", "ai_planner"] as const;
export type TaskPlanSource = (typeof taskPlanSources)[number];

export const verificationModes = [
  "receipt_match",
  "file_count_verified",
  "browser_content_read",
  "desktop_task_done",
  "summary_ready",
] as const;
export type VerificationMode = (typeof verificationModes)[number];

export const failureCategories = [
  "WEB_INCOMPLETE",
  "TRANSIENT_NETWORK",
  "ISOLATED_DESKTOP_UNAVAILABLE",
  "DEVICE_UNAVAILABLE",
  "TARGET_MISSING",
  "VERIFICATION_MISMATCH",
  "USER_CANCELED",
  "EXECUTION_ERROR",
] as const;
export type FailureCategory = (typeof failureCategories)[number];

/** 单步验收标准定义 */
export const verificationSpecSchema = z
  .object({
    mode: z.enum(verificationModes),
    description: z.string().trim().min(2).max(200),
    expectedCount: z.number().int().min(1).max(500).optional(),
    mustNotOverwrite: z.boolean().default(true),
    requireNonEmptyOutput: z.boolean().default(false),
  })
  .strict();
export type VerificationSpec = z.infer<typeof verificationSpecSchema>;

/** 自动验收结果 */
export const verificationResultSchema = z
  .object({
    passed: z.boolean(),
    checkedAt: z.string().datetime(),
    summary: z.string().max(300),
    details: z.array(z.string().max(200)).max(8).default([]),
  })
  .strict();
export type VerificationResult = z.infer<typeof verificationResultSchema>;

/** 强类型受控参数（仅允许明确字段，禁止任意 shell/脚本） */
export const taskStepParamsSchema = z
  .object({
    /** 交给本机或浏览器的结构化指令文案 */
    instruction: z.string().trim().max(600).optional(),
    /** 桌面文件夹/父目录名称（不允许路径分隔符） */
    folderName: z.string().trim().max(100).optional(),
    /** 批量创建种类 */
    fileKind: z.enum(["folder", "folders", "texts"]).optional(),
    /** 批量创建数量（1~100） */
    count: z.number().int().min(1).max(100).optional(),
    /** 目标 HTTPS 网址 */
    url: z.string().trim().max(2048).optional(),
    /** 网站中文名 */
    siteName: z.string().trim().max(80).optional(),
    /** 搜索关键词 */
    query: z.string().trim().max(200).optional(),
    /** 音乐播放器或软件名 */
    appName: z.string().trim().max(80).optional(),
    /** 歌曲名 */
    songTitle: z.string().trim().max(120).optional(),
    /** 汇总报告关注维度 */
    focus: z.string().trim().max(200).optional(),
  })
  .strict();
export type TaskStepParams = z.infer<typeof taskStepParamsSchema>;

/** 单步执行回执 */
export const taskStepReceiptSchema = z
  .object({
    summary: z.string().max(1500),
    verifiedCount: z.number().int().min(0).max(10000).optional(),
    outputText: z.string().max(6000).optional(),
    externalTaskId: z.string().max(120).optional(),
    deviceName: z.string().max(120).optional(),
    urlVisited: z.string().max(2048).optional(),
    durationMs: z.number().int().min(0).max(3600000).optional(),
    noOverwriteConfirmed: z.boolean().optional(),
  })
  .strict();
export type TaskStepReceipt = z.infer<typeof taskStepReceiptSchema>;

/** 步骤定义与实时运行态 */
export const taskStepSchema = z
  .object({
    stepId: z.string().regex(/^s[1-9]\d?$/u),
    title: z.string().trim().min(2).max(120),
    tool: z.enum(taskEngineTools),
    channel: z.enum(taskChannels),
    dependsOn: z.array(z.string().regex(/^s[1-9]\d?$/u)).max(7).default([]),
    risk: z.enum(stepRisks),
    optional: z.boolean().default(false),
    params: taskStepParamsSchema,
    verification: verificationSpecSchema,
    status: z.enum(taskStepStatuses).default("PENDING"),
    attempts: z.number().int().min(0).max(5).default(0),
    maxAttempts: z.number().int().min(1).max(3).default(2),
    startedAt: z.string().datetime().optional(),
    finishedAt: z.string().datetime().optional(),
    receipt: taskStepReceiptSchema.optional(),
    verificationResult: verificationResultSchema.optional(),
    errorCategory: z.enum(failureCategories).optional(),
    errorMessage: z.string().max(400).optional(),
    recoveryHint: z.string().max(300).optional(),
  })
  .strict();
export type TaskStep = z.infer<typeof taskStepSchema>;

/** 最终交付报告 */
export const taskDeliveryReportSchema = z
  .object({
    headline: z.string().max(200),
    summary: z.string().max(4000),
    completedCount: z.number().int().min(0),
    totalCount: z.number().int().min(0),
    skippedCount: z.number().int().min(0),
    failedCount: z.number().int().min(0),
    verifiedHighlights: z.array(z.string().max(300)).max(16),
    warnings: z.array(z.string().max(300)).max(16),
    skillSaved: z.boolean().default(false),
    skillName: z.string().max(120).optional(),
    generatedAt: z.string().datetime(),
  })
  .strict();
export type TaskDeliveryReport = z.infer<typeof taskDeliveryReportSchema>;

/** 客户端上报的环境与能力快照（决定路由可行性） */
export const taskEnvironmentSnapshotSchema = z
  .object({
    desktopClient: z.boolean().default(false),
    backgroundBrowser: z.boolean().default(false),
    autoChildDesktop: z.boolean().default(false),
    isolatedDesktopReady: z.boolean().default(false),
    localDeviceOnline: z.boolean().default(false),
    localDeviceAuthorized: z.boolean().default(false),
    localDeviceId: z.string().max(120).optional(),
    localDeviceName: z.string().max(120).optional(),
    isolatedDeviceId: z.string().max(120).optional(),
    isolatedDeviceName: z.string().max(120).optional(),
  })
  .strict();
export type TaskEnvironmentSnapshot = z.infer<typeof taskEnvironmentSnapshotSchema>;

/** 规划任务请求入参 */
export const taskPlanInputSchema = z
  .object({
    goal: z.string().trim().min(4).max(800),
    recentContext: z
      .array(
        z
          .object({
            role: z.enum(["user", "assistant"]),
            text: z.string().trim().min(1).max(300),
          })
          .strict(),
      )
      .max(6)
      .optional(),
    environment: taskEnvironmentSnapshotSchema.optional(),
  })
  .strict();
export type TaskPlanInput = z.infer<typeof taskPlanInputSchema>;

/** 确认启动请求入参（允许用户微调文件类步骤的名称或数量） */
export const taskConfirmInputSchema = z
  .object({
    version: z.number().int().min(1),
    stepOverrides: z
      .array(
        z
          .object({
            stepId: z.string().regex(/^s[1-9]\d?$/u),
            folderName: z.string().trim().max(100).optional(),
            count: z.number().int().min(1).max(100).optional(),
            skip: z.boolean().optional(),
          })
          .strict(),
      )
      .max(8)
      .optional(),
  })
  .strict();
export type TaskConfirmInput = z.infer<typeof taskConfirmInputSchema>;

/** 单步执行回报入参 */
export const taskStepReportInputSchema = z
  .object({
    outcome: z.enum(["started", "succeeded", "failed", "canceled"]),
    receipt: taskStepReceiptSchema.optional(),
    errorCategory: z.enum(failureCategories).optional(),
    errorMessage: z.string().trim().max(400).optional(),
  })
  .strict();
export type TaskStepReportInput = z.infer<typeof taskStepReportInputSchema>;

/** 失败步骤重规划动作入参 */
export const taskStepReplanInputSchema = z
  .object({
    action: z.enum(["retry", "skip", "replan"]),
    note: z.string().trim().max(300).optional(),
  })
  .strict();
export type TaskStepReplanInput = z.infer<typeof taskStepReplanInputSchema>;

/** 前端展示的完整任务视图 */
export const taskRunViewSchema = z
  .object({
    id: z.string().uuid(),
    goal: z.string(),
    title: z.string(),
    status: z.enum(taskRunStatuses),
    source: z.enum(taskPlanSources),
    skillId: z.string().uuid().nullable(),
    steps: z.array(taskStepSchema),
    waves: z.array(z.array(z.string())),
    readyStepIds: z.array(z.string()),
    deliveryReport: taskDeliveryReportSchema.nullable(),
    errorNote: z.string(),
    version: z.number().int().min(1),
    createdAt: z.string().datetime(),
    updatedAt: z.string().datetime(),
  })
  .strict();
export type TaskRunView = z.infer<typeof taskRunViewSchema>;

/** 已沉淀的可复用技能视图 */
export const taskSkillViewSchema = z
  .object({
    id: z.string().uuid(),
    signature: z.string(),
    name: z.string(),
    description: z.string(),
    keywords: z.array(z.string()),
    toolChain: z.array(z.enum(taskEngineTools)),
    successCount: z.number().int().min(1),
    lastUsedAt: z.string().datetime(),
    createdAt: z.string().datetime(),
  })
  .strict();
export type TaskSkillView = z.infer<typeof taskSkillViewSchema>;

/** 禁止触发通用任务引擎的高危或非任务语句拦截 */
const forbiddenCompoundPattern =
  /[\n\r]|密码|口令|密钥|验证码|银行卡|身份证|token|api.?key|登录|付款|下单|支付|购买|删除|覆盖|清空|卸载|安装|脚本|命令行|终端|powershell|cmd\b|注册表|关机|重启|服务器|每周|每天|每月|定时|总目标[：:]|AI员工/iu;

const questionOnlyPattern =
  /^(?:如何|怎么|为什么|请问|什么是|能否|可以吗|是不是|帮我解释|给我讲讲)|[?？]\s*$/u;

const multiStepConnectorPattern =
  /先.{2,}(?:再|然后|接着|并|并且|同时|顺便|最后)|(?:同时|顺便|并且|然后|接着|最后).{1,}(?:汇总|总结|整理|报告|打开|播放|搜索|查找|看看|新建|创建|生成|准备|放一首|听)|(?:新建|创建|弄|准备).{1,40}(?:文件夹|目录|文本).{0,20}[，,、并和再然后].{1,40}(?:搜|查|看看|看下|打开|播放|听|汇总|报告|清单)|(?:去|在|打开).{1,24}(?:百度|小红书|淘宝|京东|唯品会|知乎|微博|必应|谷歌|哔哩哔哩|抖音|github|网站|网页).{1,40}[，,、并和再然后].{1,40}(?:新建|创建|目录|文件夹|文本|播放|听|汇总|总结|报告)/iu;

/**
 * 判断一条智能模式下的自然语言指令是否属于「多步复合任务」，应交由通用任务执行引擎编排。
 * 注意：单步明确指令（如单独建文件夹、单独点歌、单独打开百度搜索）保留原有极速直通链路。
 */
export function isCompoundTaskRequest(input: string): boolean {
  const text = input.trim();
  if (text.length < 8 || text.length > 800) return false;
  if (forbiddenCompoundPattern.test(text)) return false;
  const { masked } = maskWorkNames(text);
  if (questionOnlyPattern.test(masked)) return false;
  return multiStepConnectorPattern.test(masked);
}

/** 校验文件名片段是否安全（防止路径穿越或非法字符） */
export function isSafeDesktopName(name: string): boolean {
  const trimmed = name.trim();
  if (!trimmed || trimmed.length > 100) return false;
  return !/[「」“”"'『』【】《》\\/:*?<>|\p{Cc}\p{Cf}]/u.test(trimmed);
}

/**
 * 校验任务 DAG 的完整性与安全约束：
 * 1. 步骤数量 1~8 步，stepId 唯一
 * 2. 所有工具必须使用被允许的执行通道（独立桌面不可降级到前台协助）
 * 3. 无悬空依赖、无环依赖（拓扑排序验证）
 * 4. 参数安全检查（禁止路径分隔符、HTTPS 域名校验、数量 1~100 校验）
 */
export function validateTaskGraph(
  steps: TaskStep[],
): { ok: true; waves: string[][] } | { ok: false; reason: string } {
  if (!steps.length || steps.length > 8) {
    return { ok: false, reason: "任务步骤数必须在 1 至 8 步之间。" };
  }
  const byId = new Map<string, TaskStep>();
  for (const step of steps) {
    if (byId.has(step.stepId)) {
      return { ok: false, reason: `存在重复的步骤标识 ${step.stepId}。` };
    }
    const allowed = toolAllowedChannels[step.tool];
    if (!allowed.includes(step.channel)) {
      return {
        ok: false,
        reason: `步骤「${step.title}」的执行通道与工具安全策略不匹配。`,
      };
    }
    if (step.params.folderName && !isSafeDesktopName(step.params.folderName)) {
      return {
        ok: false,
        reason: `步骤「${step.title}」的文件夹名称包含不允许的字符。`,
      };
    }
    if (step.params.url) {
      try {
        const parsed = new URL(step.params.url);
        if (parsed.protocol !== "https:" || parsed.username || parsed.password || parsed.port) {
          return { ok: false, reason: `步骤「${step.title}」仅允许公开 HTTPS 网址。` };
        }
      } catch {
        return { ok: false, reason: `步骤「${step.title}」包含无效网址。` };
      }
    }
    byId.set(step.stepId, step);
  }
  for (const step of steps) {
    for (const dep of step.dependsOn) {
      if (!byId.has(dep) || dep === step.stepId) {
        return { ok: false, reason: `步骤「${step.title}」存在无效的前置依赖 ${dep}。` };
      }
    }
  }
  const waves = computeExecutionWaves(steps);
  if (!waves) {
    return { ok: false, reason: "任务步骤存在循环依赖，无法调度执行。" };
  }
  return { ok: true, waves };
}

/**
 * 基于 Kahn 拓扑分层算法计算并行执行波次。
 * 同一波次内的步骤彼此无依赖，可在后台并行执行；如果存在环依赖则返回 null。
 */
export function computeExecutionWaves(steps: TaskStep[]): string[][] | null {
  const inDegree = new Map<string, number>();
  const children = new Map<string, string[]>();
  for (const s of steps) {
    inDegree.set(s.stepId, s.dependsOn.length);
    for (const dep of s.dependsOn) {
      const list = children.get(dep) ?? [];
      list.push(s.stepId);
      children.set(dep, list);
    }
  }
  const waves: string[][] = [];
  let visited = 0;
  let frontier = steps.filter((s) => (inDegree.get(s.stepId) ?? 0) === 0).map((s) => s.stepId);
  while (frontier.length > 0) {
    // 同波次按通道优先级排序（本机代码 > 后台浏览器 > 独立桌面 > 协助 > 汇总）
    const ordered = [...frontier].sort((a, b) => {
      const sa = steps.find((s) => s.stepId === a)!;
      const sb = steps.find((s) => s.stepId === b)!;
      return taskChannelPriority[sa.channel] - taskChannelPriority[sb.channel];
    });
    waves.push(ordered);
    visited += ordered.length;
    const next: string[] = [];
    for (const id of ordered) {
      for (const child of children.get(id) ?? []) {
        const deg = (inDegree.get(child) ?? 1) - 1;
        inDegree.set(child, deg);
        if (deg === 0) next.push(child);
      }
    }
    frontier = next;
  }
  return visited === steps.length ? waves : null;
}

/** 计算当前所有依赖已满足（PASSED 或 SKIPPED）且处于 PENDING/READY 的可执行步骤 */
export function computeReadySteps(steps: TaskStep[]): TaskStep[] {
  const map = new Map(steps.map((s) => [s.stepId, s]));
  return steps.filter((step) => {
    if (step.status !== "PENDING" && step.status !== "READY") return false;
    return step.dependsOn.every((depId) => {
      const dep = map.get(depId);
      return dep && (dep.status === "PASSED" || dep.status === "SKIPPED");
    });
  });
}

/** 根据当前所有步骤实时状态推导整单状态 */
export function deriveTaskRunStatus(
  steps: TaskStep[],
  confirmed: boolean,
): TaskRunStatus {
  if (steps.some((s) => s.status === "CANCELED")) return "CANCELED";
  if (!confirmed) return "WAITING_CONFIRM";
  if (steps.some((s) => s.status === "RUNNING" || s.status === "RETRYING")) return "RUNNING";
  if (steps.some((s) => s.status === "VERIFYING")) return "VERIFYING";
  if (steps.some((s) => s.status === "NEEDS_CONFIRM")) return "WAITING_CONFIRM";
  const allTerminal = steps.every((s) =>
    ["PASSED", "SKIPPED", "FAILED", "CANCELED"].includes(s.status),
  );
  if (allTerminal) {
    const passed = steps.filter((s) => s.status === "PASSED").length;
    const failed = steps.filter((s) => s.status === "FAILED").length;
    if (failed === 0 && passed > 0) return "COMPLETED";
    if (passed > 0 && failed > 0) return "PARTIAL";
    return "FAILED";
  }
  if (steps.some((s) => s.status === "FAILED")) {
    const ready = computeReadySteps(steps);
    return ready.length > 0 ? "RUNNING" : "PARTIAL";
  }
  return "RUNNING";
}

/**
 * 确定性自动结果验收器：按步骤声明的 VerificationSpec 核对真实执行回执，
 * 杜绝「发出动作即算成功」的假完成。
 */
export function verifyStepReceipt(
  step: TaskStep,
  receipt: TaskStepReceipt | undefined,
  nowIso = new Date().toISOString(),
): VerificationResult {
  if (!receipt) {
    return {
      passed: false,
      checkedAt: nowIso,
      summary: "未收到执行回执，无法确认结果。",
      details: ["请检查目标设备或页面状态后再决定是否重试。"],
    };
  }
  const spec = step.verification;
  const details: string[] = [];
  if (spec.mustNotOverwrite && receipt.noOverwriteConfirmed === false) {
    return {
      passed: false,
      checkedAt: nowIso,
      summary: "检测到潜在覆盖风险，未通过安全验收。",
      details: ["已停止后续依赖步骤，保留现场供核对。"],
    };
  }
  if (spec.mode === "file_count_verified") {
    const expected = spec.expectedCount ?? step.params.count ?? 1;
    const actual = receipt.verifiedCount;
    if (typeof actual !== "number" || actual < expected) {
      return {
        passed: false,
        checkedAt: nowIso,
        summary: `文件核验数量不足（预期 ${expected} 项，实际核验 ${actual ?? 0} 项）。`,
        details: [receipt.summary || "请核对桌面目标目录是否被占用或缺少权限。"],
      };
    }
    details.push(`本机已落盘核验 ${actual} 项（预期 ${expected} 项）`);
    if (receipt.durationMs !== undefined) details.push(`耗时 ${receipt.durationMs} 毫秒`);
    return {
      passed: true,
      checkedAt: nowIso,
      summary: `已通过文件核验（共 ${actual} 项，不覆盖已有文件）。`,
      details,
    };
  }
  if (spec.mode === "browser_content_read") {
    const content = (receipt.outputText || receipt.summary || "").trim();
    if (content.length < 8) {
      return {
        passed: false,
        checkedAt: nowIso,
        summary: "后台浏览未读取到有效网页内容。",
        details: ["网页可能尚未加载完整，可自动重读或人工核对页面。"],
      };
    }
    if (receipt.urlVisited) details.push(`已核对页面：${receipt.urlVisited}`);
    details.push(`读取有效内容 ${content.length} 字`);
    return {
      passed: true,
      checkedAt: nowIso,
      summary: "后台网页读取验收通过。",
      details,
    };
  }
  if (spec.mode === "desktop_task_done") {
    if (!receipt.summary.trim() && !receipt.externalTaskId) {
      return {
        passed: false,
        checkedAt: nowIso,
        summary: "独立桌面尚未返回明确的执行回执。",
        details: ["已停止重复派单，请核对独立桌面应用状态。"],
      };
    }
    if (receipt.deviceName) details.push(`执行设备：${receipt.deviceName}`);
    if (receipt.externalTaskId) details.push(`关联任务单号：${receipt.externalTaskId}`);
    return {
      passed: true,
      checkedAt: nowIso,
      summary: receipt.summary.trim() || "独立桌面任务已提交并核验。",
      details,
    };
  }
  if (spec.mode === "summary_ready") {
    const content = (receipt.outputText || receipt.summary || "").trim();
    if (content.length < 12) {
      return {
        passed: false,
        checkedAt: nowIso,
        summary: "交付汇总内容为空或不完整。",
        details: ["需基于前序核验结果重新生成交付报告。"],
      };
    }
    return {
      passed: true,
      checkedAt: nowIso,
      summary: "交付汇总报告已生成并核验。",
      details: [`报告长度 ${content.length} 字`],
    };
  }
  // receipt_match 默认模式
  if (spec.requireNonEmptyOutput && !(receipt.outputText || receipt.summary).trim()) {
    return {
      passed: false,
      checkedAt: nowIso,
      summary: "执行结果为空，未通过验收。",
      details: [],
    };
  }
  return {
    passed: true,
    checkedAt: nowIso,
    summary: receipt.summary.trim() || "步骤执行回执核验通过。",
    details,
  };
}

/** 失败诊断与自动恢复策略决策器 */
export function classifyFailureAndRecover(
  step: TaskStep,
  category: FailureCategory | undefined,
  errorMessage: string,
): {
  category: FailureCategory;
  shouldAutoRetry: boolean;
  nextStatus: TaskStepStatus;
  recoveryHint: string;
} {
  const msg = errorMessage || "执行过程中发生异常";
  const resolved: FailureCategory =
    category ??
    (/独立桌面|子会话|虚拟机|未连接.*AI/u.test(msg)
      ? "ISOLATED_DESKTOP_UNAVAILABLE"
      : /网页.*未加载|读取不到|内容不完整|空白/u.test(msg)
        ? "WEB_INCOMPLETE"
        : /超时|网络|连接中断|502|503|429/iu.test(msg)
          ? "TRANSIENT_NETWORK"
          : /取消|停止/u.test(msg)
            ? "USER_CANCELED"
            : /找不到|不存在|缺失/u.test(msg)
              ? "TARGET_MISSING"
              : "EXECUTION_ERROR");

  if (resolved === "USER_CANCELED") {
    return {
      category: resolved,
      shouldAutoRetry: false,
      nextStatus: "CANCELED",
      recoveryHint: "已按要求停止，已完成步骤的成果已保留。",
    };
  }
  // 铁律：独立桌面失败绝不自动切换至主桌面抢占键鼠
  if (resolved === "ISOLATED_DESKTOP_UNAVAILABLE") {
    return {
      category: resolved,
      shouldAutoRetry: false,
      nextStatus: "FAILED",
      recoveryHint:
        "独立桌面未就绪，已保留本步骤要求，未接管主桌面键鼠。请连接 AI 桌面后点击「重试该步」，或点击「跳过继续」完成其余后台步骤。",
    };
  }
  if (
    (resolved === "WEB_INCOMPLETE" || resolved === "TRANSIENT_NETWORK") &&
    step.attempts < step.maxAttempts
  ) {
    return {
      category: resolved,
      shouldAutoRetry: true,
      nextStatus: "RETRYING",
      recoveryHint:
        resolved === "WEB_INCOMPLETE"
          ? `网页内容尚不完整，正在自动重读（第 ${step.attempts + 1}/${step.maxAttempts} 次）。`
          : `遇到临时网络波动，正在自动重试（第 ${step.attempts + 1}/${step.maxAttempts} 次）。`,
    };
  }
  if (resolved === "VERIFICATION_MISMATCH") {
    return {
      category: resolved,
      shouldAutoRetry: false,
      nextStatus: "FAILED",
      recoveryHint: "结果核验未通过，已停止重复写入。请检查目标后选择「重试该步」或「跳过继续」。",
    };
  }
  return {
    category: resolved,
    shouldAutoRetry: false,
    nextStatus: "FAILED",
    recoveryHint: "请核对失败原因后点击「重试该步」或「跳过继续」。",
  };
}

/** 根据任务步骤链生成标准化技能签名，用于沉淀与同类复用 */
export function buildSkillSignature(steps: TaskStep[]): string {
  const core = steps
    .filter((s) => s.status !== "SKIPPED")
    .map((s) => `${s.tool}:${s.channel}:${s.params.fileKind || s.params.siteName || s.params.appName || "*"}`);
  return core.join("->").toLowerCase();
}

/** 从复合自然语言中提取中文关键词（用于技能库快速匹配） */
export function extractGoalKeywords(goal: string): string[] {
  const dict = [
    "桌面",
    "文件夹",
    "子目录",
    "空白文本",
    "文本",
    "清单",
    "复制",
    "百度",
    "小红书",
    "淘宝",
    "京东",
    "唯品会",
    "知乎",
    "微博",
    "汽水音乐",
    "网易云音乐",
    "QQ音乐",
    "音乐",
    "画图",
    "记事本",
    "计算器",
    "飞书",
    "汇总",
    "总结",
    "报告",
    "统计",
    "春装",
    "夏装",
    "秋装",
    "冬装",
    "流行",
    "趋势",
  ];
  return dict.filter((kw) => goal.includes(kw)).slice(0, 10);
}

/** 构造本机桌面文件创建规范指令（复用于 FilePlanRunner） */
export function buildDesktopFileInstruction(
  fileKind: "folder" | "folders" | "texts",
  folderName?: string,
  count?: number,
): string {
  const cleanName = (folderName || "").trim();
  const parent = cleanName ? `新建文件夹「${cleanName}」` : "";
  if (fileKind === "folder") return `在桌面${parent}`;
  const n = Math.min(100, Math.max(1, count || 1));
  const unit = fileKind === "texts" ? "个文本文件" : "个子文件夹";
  return `在桌面${parent}${cleanName ? "，在里面" : ""}新建${n}${unit}`;
}

/** 禁止误抓为桌面文件夹名称的常见量词/方位词/修饰词 */
const invalidFolderWords =
  /^(?:子|个|份|张|批|一批|多个|几个|一些|若干|空白|空|新|新建|桌面|里面|里边|其中|下边|文件夹|目录|子目录|子文件夹|文本|记事本|文档)$/u;

/**
 * 从中文自然语言子句中精准提取桌面父文件夹名称（同时兼容带引号与无引号写法），
 * 防止把「10个子目录」误提取为「子」。
 */
export function extractDesktopFolderName(masked: string, names: string[]): string {
  const pick = (candidate?: string): string => {
    const trimmed = (candidate || "").trim();
    if (!trimmed || invalidFolderWords.test(trimmed) || !isSafeDesktopName(trimmed)) {
      return "";
    }
    return trimmed;
  };

  if (names.length > 0) {
    const quoted = pick(names[0]);
    if (quoted) return quoted;
  }

  // 1. 「新建文件夹春装里面加10个子目录」/「建目录叫做春装，往里加…」
  const afterKeyword =
    /(?:父?文件夹|父?目录)\s*(?:叫做|叫作|叫|名为|是)?\s*([\p{L}\p{N}_-]{1,24}?)(?=(?:里面|里边|里|中|内|下边|下|往里|并在|并|和|加|建|创建|新建|生成|准备|[，,、。；;\s]|$))/u.exec(
      masked,
    )?.[1];
  const fromAfter = pick(afterKeyword);
  if (fromAfter) return fromAfter;

  // 2. 「建一个叫样衣库的文件夹」/「新建名为春装的目录」
  const beforeNamed =
    /(?:叫做|叫作|叫|名为)\s*([\p{L}\p{N}_-]{1,24}?)(?:的)?(?:父?文件夹|父?目录)/u.exec(
      masked,
    )?.[1];
  const fromNamed = pick(beforeNamed);
  if (fromNamed) return fromNamed;

  // 3. 「弄个春装目录」/「建一个春装文件夹」（严格排除「子」等量词修饰）
  const beforeDirect =
    /(?:新建|创建|建|弄|搞|准备)(?:一个|个)?\s*([\p{L}\p{N}_-]{1,24}?)(?:的)?(?:父?文件夹|父?目录)/u.exec(
      masked,
    )?.[1];
  return pick(beforeDirect);
}

/**
 * 本地规则快速拆解器（第 1 优先级，零模型消耗、毫秒级生成强类型 DAG）：
 * 将中文复合口语指令按分句切分，识别「桌面建目录/文本」「后台查网页」「独立桌面点歌/开软件」「导出文件清单」「最终汇总报告」等子动作，
 * 并自动编排无依赖并行波次与收尾汇总依赖。
 */
export function detectLocalCompoundPlan(
  goal: string,
): { title: string; steps: TaskStep[] } | null {
  if (!isCompoundTaskRequest(goal)) return null;
  const splitClauses = goal
    .trim()
    .split(/(?:[，,；;。]|(?:\s*(?:然后|接着|并且|同时|顺便|最后|再帮我|再去|并在|再在|再用|再打开|再放|再听|并把|并给|再给)\s*))/u)
    .map((s) => s.trim())
    .filter((s) => s.length >= 2);
  if (splitClauses.length < 2) return null;

  // 合并「在桌面弄个春装目录，往里加10个子目录」这类被逗号分开的同一父子目录创建动作
  const rawClauses: string[] = [];
  for (const item of splitClauses) {
    const prev = rawClauses.at(-1);
    if (
      prev &&
      /桌面/u.test(prev) &&
      /(?:文件夹|目录)/u.test(prev) &&
      /^(?:往里|里面|里边|在里面|在其中|并在里面|并在其下|给里面|里边|里面)?(?:加|建|新建|创建|生成|准备|放|弄)/u.test(
        item,
      ) &&
      /(?:子目录|子文件夹|记事本|空白文本|文本文件|txt)/iu.test(item)
    ) {
      rawClauses[rawClauses.length - 1] = `${prev}，${item}`;
    } else {
      rawClauses.push(item);
    }
  }
  if (rawClauses.length < 2) return null;

  const steps: TaskStep[] = [];
  let wantsSummary = false;
  let summaryFocus = "";

  const pushStep = (partial: Omit<TaskStep, "stepId" | "status" | "attempts">) => {
    if (steps.length >= 7) return;
    steps.push({
      ...partial,
      stepId: `s${steps.length + 1}`,
      status: "PENDING",
      attempts: 0,
    });
  };

  for (const clause of rawClauses) {
    const clean = clause.replace(/^(?:先|请帮我|帮我|请|替我|给我|麻烦|再|并|去)\s*/u, "").trim();
    if (!clean) continue;

    // 1. 识别收尾汇总/整理报告诉求
    if (
      /(?:汇总|总结|整理一份|生成.*报告|告诉我结果|给我一份.*(?:摘要|报告|总结|清单))/u.test(clean) &&
      !/(?:文件清单|目录清单|桌面.*(?:文件夹|目录|文本))/u.test(clean)
    ) {
      wantsSummary = true;
      summaryFocus = clean.slice(0, 120);
      continue;
    }

    // 2. 识别本机文件清单
    if (/(?:生成|导出|盘点).*(?:文件清单|目录清单)/u.test(clean)) {
      pushStep({
        title: "导出本机文件清单并校验",
        tool: "desktop.file_inventory",
        channel: "local_code",
        dependsOn: [],
        risk: "read_only",
        optional: false,
        params: { instruction: "生成本地文件清单" },
        verification: {
          mode: "receipt_match",
          description: "打开并确认本机文件清单导出工具已就绪",
          mustNotOverwrite: true,
          requireNonEmptyOutput: false,
        },
        maxAttempts: 1,
      });
      continue;
    }

    // 3. 识别桌面建文件夹 / 批量子目录 / 空白文本
    if (/桌面/u.test(clean) && /(?:文件夹|目录|记事本|空白文本|文本文件|txt)/iu.test(clean)) {
      const { masked, names } = maskWorkNames(clean);
      const isTexts = /记事本|空白文本|文本文件|txt/iu.test(masked);
      const countMatches = Array.from(
        masked.matchAll(
          /([0-9０-９]+|[一二两三四五六七八九十百]+)\s*(?:个|份|张)?\s*(?:空白的?)?(?:子?文件夹|子?目录|记事本|文本|txt)/giu,
        ),
        (m) => m[1],
      );
      const count = countFolders(countMatches.at(-1));
      const safeFolderName = extractDesktopFolderName(masked, names);
      const isMultiple =
        /子目录|子文件夹|里面|往里|一批|多个/u.test(masked) || (count !== undefined && count > 1);
      const fileKind: "folder" | "folders" | "texts" = isTexts
        ? "texts"
        : isMultiple
          ? "folders"
          : "folder";
      if ((fileKind !== "texts" && !safeFolderName) || (fileKind !== "folder" && !count)) {
        // 缺少明确目录名或数量时，交由 AI 规划器结合整句上下文补全
        return null;
      }
      const normalizedCount = fileKind === "folder" ? 1 : Math.min(100, Math.max(1, count || 1));
      const instruction = buildDesktopFileInstruction(fileKind, safeFolderName, normalizedCount);
      pushStep({
        title:
          fileKind === "texts"
            ? safeFolderName
              ? `桌面「${safeFolderName}」后台建 ${normalizedCount} 个空白文本`
              : `桌面后台创建 ${normalizedCount} 个空白文本`
            : fileKind === "folders"
              ? `桌面后台建「${safeFolderName}」及 ${normalizedCount} 个子目录`
              : `桌面后台建文件夹「${safeFolderName}」`,
        tool: "desktop.file_plan",
        channel: "local_code",
        dependsOn: [],
        risk: "reversible_write",
        optional: false,
        params: {
          instruction,
          ...(safeFolderName ? { folderName: safeFolderName } : {}),
          fileKind,
          count: normalizedCount,
        },
        verification: {
          mode: "file_count_verified",
          description: `本机落盘核验 ${normalizedCount} 项，不覆盖已有文件`,
          expectedCount: normalizedCount,
          mustNotOverwrite: true,
          requireNonEmptyOutput: false,
        },
        maxAttempts: 2,
      });
      continue;
    }

    // 4. 识别后台网站搜索与浏览（兼容分句去掉「再去/并在」后的裸站点搜索句式）
    const siteSearch =
      parseAssistantSiteSearch(clause) ??
      parseAssistantSiteSearch(clean) ??
      parseAssistantSiteSearch(`去${clean}`);
    const webCmd = siteSearch
      ? null
      : (parseAssistantWebCommand(clause) ??
        parseAssistantWebCommand(clean) ??
        parseAssistantWebCommand(`打开${clean}`));
    if (siteSearch || webCmd) {
      const targetUrl = siteSearch?.url ?? webCmd?.url;
      const siteName = siteSearch?.siteTitle ?? webCmd?.title ?? "目标网站";
      if (targetUrl) {
        pushStep({
          title: `后台浏览${siteName}并读取内容`,
          tool: "browser.background",
          channel: "background_browser",
          dependsOn: [],
          risk: "read_only",
          optional: false,
          params: {
            instruction: clean,
            url: targetUrl,
            siteName,
            ...(siteSearch?.query ? { query: siteSearch.query } : {}),
          },
          verification: {
            mode: "browser_content_read",
            description: `在后台浏览器读取${siteName}有效页面内容（不完整最多重读 2 次）`,
            mustNotOverwrite: true,
            requireNonEmptyOutput: true,
          },
          maxAttempts: 3,
        });
        continue;
      }
    }

    // 5. 识别独立桌面点歌
    const musicMatch =
      /(?:用|在|打开)?\s*(汽水音乐|网易云音乐|QQ音乐|酷狗音乐|酷我音乐).{0,12}(?:播放|放一首|听)\s*[《「“"]?([^《》「」“”"，,。]{1,60})[》」”"]?/iu.exec(
        clean,
      );
    if (musicMatch) {
      const appName = musicMatch[1];
      const songTitle = musicMatch[2].trim();
      pushStep({
        title: `AI 独立桌面用${appName}播放《${songTitle}》`,
        tool: "desktop.music_play",
        channel: "isolated_desktop",
        dependsOn: [],
        risk: "interactive_app",
        optional: true,
        params: {
          instruction: `打开${appName}，搜索并播放《${songTitle}》。仅在这个独立桌面操作。核对曲名和播放状态后再报告结果。`,
          appName,
          songTitle,
        },
        verification: {
          mode: "desktop_task_done",
          description: `确认独立桌面已受理${appName}点歌并核对播放状态`,
          mustNotOverwrite: true,
          requireNonEmptyOutput: false,
        },
        maxAttempts: 1,
      });
      continue;
    }

    // 6. 识别独立桌面软件操作
    const appMatch =
      /(?:打开|启动|用(?:电脑上的)?)\s*(记事本|计算器|画图|飞书|Excel|Word|WPS|剪映)(.*)$/iu.exec(clean);
    if (appMatch) {
      const appName = appMatch[1];
      pushStep({
        title: `AI 独立桌面操作${appName}`,
        tool: "desktop.app_isolated",
        channel: "isolated_desktop",
        dependsOn: [],
        risk: "interactive_app",
        optional: false,
        params: {
          instruction: clean,
          appName,
        },
        verification: {
          mode: "desktop_task_done",
          description: `确认独立桌面已执行${appName}任务，失败不接管主桌面`,
          mustNotOverwrite: true,
          requireNonEmptyOutput: false,
        },
        maxAttempts: 1,
      });
      continue;
    }
  }

  // 规则引擎至少识别出 2 个独立动作，或 1 个动作 + 明确汇总诉求才成立
  if (steps.length === 0 || (steps.length === 1 && !wantsSummary)) return null;

  if (wantsSummary || steps.length >= 2) {
    const depIds = steps.map((s) => s.stepId);
    steps.push({
      stepId: `s${steps.length + 1}`,
      title: "汇总各步核验成果并生成交付报告",
      tool: "assistant.synthesize",
      channel: "cloud_synthesis",
      dependsOn: depIds,
      risk: "read_only",
      optional: false,
      params: {
        focus: summaryFocus || "汇总全部已完成步骤的真实核验结果与异常提示",
      },
      verification: {
        mode: "summary_ready",
        description: "基于真实执行回执生成结构化交付报告",
        mustNotOverwrite: true,
        requireNonEmptyOutput: true,
      },
      status: "PENDING",
      attempts: 0,
      maxAttempts: 1,
    });
  }

  const title =
    goal.trim().length > 36 ? goal.trim().slice(0, 36) + "…" : goal.trim();
  return { title, steps };
}
