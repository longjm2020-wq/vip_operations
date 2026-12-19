import { randomUUID } from "node:crypto";
import { z } from "zod";
import {
  db,
  one,
  rows,
  type Row,
  type Tx,
} from "../../../../../packages/database/src/index.js";
import {
  buildDesktopFileInstruction,
  buildSkillSignature,
  classifyFailureAndRecover,
  computeExecutionWaves,
  computeReadySteps,
  deriveTaskRunStatus,
  detectLocalCompoundPlan,
  extractGoalKeywords,
  isSafeDesktopName,
  taskChannels,
  taskConfirmInputSchema,
  taskEngineTools,
  taskPlanInputSchema,
  taskStepReplanInputSchema,
  taskStepReportInputSchema,
  taskStepSchema,
  toolAllowedChannels,
  validateTaskGraph,
  verificationModes,
  verifyStepReceipt,
  type TaskDeliveryReport,
  type TaskEnvironmentSnapshot,
  type TaskPlanSource,
  type TaskRunView,
  type TaskSkillView,
  type TaskStep,
} from "../../../../../packages/contracts/src/task-engine.js";
import { canonical, fail, hash, parse, type Context } from "../../core.js";
import {
  extractMessageText,
  isCompleteFinishReason,
  isRefusalFinishReason,
} from "../../ai-chat-response.js";
import {
  executeChatWithQuotaFallback,
  hasAnyReadyChatChannel,
  matchesRoutedModel,
} from "../../ai-quota-router.js";
import { parseJsonContent } from "../../ai-quota-cooldown.js";
import { resolveFeatureModel } from "./agent-models.js";
import { requireAssistant } from "./assistant-memory.js";

const iso = (d: Date | string) => new Date(d).toISOString();

function isMissingTaskEngineSchema(error: unknown): boolean {
  const code =
    typeof error === "object" && error !== null && "code" in error
      ? String((error as { code?: unknown }).code || "")
      : "";
  if (code === "42P01" || code === "42703") return true;
  const msg = error instanceof Error ? error.message : String(error || "");
  return /personal_assistant_task_runs|personal_assistant_task_skills/i.test(msg);
}

/** 将数据库行转换为标准前端任务视图 */
export function toTaskRunView(row: Row): TaskRunView {
  const steps = z.array(taskStepSchema).parse(row.plan?.steps ?? []);
  const waves = computeExecutionWaves(steps) ?? [steps.map((s) => s.stepId)];
  const readyStepIds = row.confirmed
    ? computeReadySteps(steps).map((s) => s.stepId)
    : [];
  return {
    id: String(row.id),
    goal: String(row.goal),
    title: String(row.title),
    status: row.status as TaskRunView["status"],
    source: row.source as TaskPlanSource,
    skillId: row.skill_id ? String(row.skill_id) : null,
    steps,
    waves,
    readyStepIds,
    deliveryReport: (row.delivery_report as TaskDeliveryReport | null) ?? null,
    errorNote: String(row.error_note || ""),
    version: Number(row.version || 1),
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
  };
}

/** 将数据库行转换为技能视图 */
export function toTaskSkillView(row: Row): TaskSkillView {
  return {
    id: String(row.id),
    signature: String(row.signature),
    name: String(row.name),
    description: String(row.description || ""),
    keywords: Array.isArray(row.keywords) ? row.keywords.map(String) : [],
    toolChain: Array.isArray(row.tool_chain)
      ? (row.tool_chain.map(String) as TaskSkillView["toolChain"])
      : [],
    successCount: Number(row.success_count || 1),
    lastUsedAt: iso(row.last_used_at),
    createdAt: iso(row.created_at),
  };
}

/**
 * 基于真实已核验的步骤回执合成整单交付报告（纯确定性聚合，绝不编造未核验数据）。
 */
export function buildDeliveryReport(
  goal: string,
  steps: TaskStep[],
  skillMeta?: { saved: boolean; name?: string },
): TaskDeliveryReport {
  const passed = steps.filter((s) => s.status === "PASSED");
  const skipped = steps.filter((s) => s.status === "SKIPPED");
  const failed = steps.filter((s) => s.status === "FAILED");
  const verifiedHighlights: string[] = [];
  const warnings: string[] = [];

  for (const s of steps) {
    if (s.status === "PASSED") {
      const checkText = s.verificationResult?.summary || s.receipt?.summary || "已核验通过";
      verifiedHighlights.push(`${s.title}：${checkText}`);
    } else if (s.status === "SKIPPED") {
      warnings.push(`已跳过「${s.title}」${s.errorMessage ? `（${s.errorMessage}）` : ""}`);
    } else if (s.status === "FAILED") {
      warnings.push(
        `未完成「${s.title}」：${s.errorMessage || "执行失败"}${s.recoveryHint ? ` · ${s.recoveryHint}` : ""}`,
      );
    }
  }

  const headline =
    failed.length === 0 && skipped.length === 0
      ? `已完成全部 ${passed.length} 个步骤并通过自动核验`
      : failed.length === 0
        ? `已完成 ${passed.length} 步（跳过 ${skipped.length} 步）`
        : `部分完成：${passed.length} 步通过，${failed.length} 步待处理`;

  const lines = [
    `目标：${goal}`,
    ...verifiedHighlights.map((item, idx) => `${idx + 1}. [已核验] ${item}`),
    ...warnings.map((w) => `注意：${w}`),
  ];

  return {
    headline,
    summary: lines.join("\n").slice(0, 4000),
    completedCount: passed.length,
    totalCount: steps.length,
    skippedCount: skipped.length,
    failedCount: failed.length,
    verifiedHighlights: verifiedHighlights.slice(0, 16),
    warnings: warnings.slice(0, 16),
    skillSaved: Boolean(skillMeta?.saved),
    ...(skillMeta?.name ? { skillName: skillMeta.name } : {}),
    generatedAt: new Date().toISOString(),
  };
}

/** 结合客户端上报的设备快照检查可执行性，绝不把独立桌面步骤静默降级至主桌面 */
function annotateEnvironmentHints(
  steps: TaskStep[],
  env?: TaskEnvironmentSnapshot,
): TaskStep[] {
  if (!env) return steps;
  return steps.map((step) => {
    if (step.channel === "local_code" && (!env.localDeviceOnline || !env.localDeviceAuthorized)) {
      return {
        ...step,
        recoveryHint: "执行前请确认本机小序桌面端已连接并允许后台操作。",
      };
    }
    if (step.channel === "background_browser" && !env.backgroundBrowser) {
      return {
        ...step,
        recoveryHint: "后台浏览需要桌面端独立浏览或 Chrome/Edge 小序扩展 1.1+。",
      };
    }
    if (
      step.channel === "isolated_desktop" &&
      !env.autoChildDesktop &&
      !env.isolatedDesktopReady
    ) {
      return {
        ...step,
        recoveryHint:
          "需要可用的 AI 独立桌面；若未连接，该步将保留要求并暂停，不会接管当前主桌面。",
      };
    }
    return step;
  });
}

/** 检索用户已沉淀且与当前目标关键词高度匹配的可复用技能 */
async function findMatchingSkill(
  userId: string,
  goal: string,
): Promise<{ skillId: string; name: string; steps: TaskStep[] } | null> {
  const goalKeywords = extractGoalKeywords(goal);
  if (goalKeywords.length < 2) return null;
  try {
    const candidates = await rows(
      db,
      `SELECT id, name, keywords, template_steps, success_count
       FROM public.personal_assistant_task_skills
       WHERE user_id = $1::bigint
       ORDER BY success_count DESC, last_used_at DESC
       LIMIT 16`,
      userId,
    );
    let best: { row: Row; score: number } | null = null;
    for (const row of candidates) {
      const kws = Array.isArray(row.keywords) ? row.keywords.map(String) : [];
      if (!kws.length) continue;
      const overlap = kws.filter((k) => goalKeywords.includes(k)).length;
      const ratio = overlap / Math.max(kws.length, goalKeywords.length);
      if (overlap >= 2 && ratio >= 0.65 && (!best || ratio > best.score)) {
        best = { row, score: ratio };
      }
    }
    if (!best) return null;
    const rawSteps = z.array(taskStepSchema).safeParse(best.row.template_steps);
    if (!rawSteps.success) return null;
    const resetSteps: TaskStep[] = rawSteps.data.map((s) => ({
      ...s,
      status: "PENDING",
      attempts: 0,
      startedAt: undefined,
      finishedAt: undefined,
      receipt: undefined,
      verificationResult: undefined,
      errorCategory: undefined,
      errorMessage: undefined,
    }));
    const valid = validateTaskGraph(resetSteps);
    if (!valid.ok) return null;
    return {
      skillId: String(best.row.id),
      name: String(best.row.name),
      steps: resetSteps,
    };
  } catch (error) {
    if (isMissingTaskEngineSchema(error)) return null;
    throw error;
  }
}

/** AI 规划输出的结构化 Schema */
const aiPlanSchema = z
  .object({
    title: z.string().trim().min(2).max(80),
    steps: z
      .array(
        z
          .object({
            stepId: z.string().regex(/^s[1-9]\d?$/u),
            title: z.string().trim().min(2).max(100),
            tool: z.enum(taskEngineTools),
            dependsOn: z.array(z.string().regex(/^s[1-9]\d?$/u)).max(6),
            optional: z.boolean(),
            instruction: z.string().trim().max(400),
            folderName: z.string().trim().max(100),
            fileKind: z.enum(["", "folder", "folders", "texts"]),
            count: z.number().int().min(0).max(100),
            url: z.string().trim().max(1000),
            siteName: z.string().trim().max(60),
            query: z.string().trim().max(150),
            appName: z.string().trim().max(60),
            songTitle: z.string().trim().max(100),
            verificationMode: z.enum(verificationModes),
            verificationDescription: z.string().trim().min(2).max(180),
          })
          .strict(),
      )
      .min(1)
      .max(8),
  })
  .strict();

/** 调用中央登记的 assistant_task_planner 模型将复杂自然语言拆解为受控 DAG */
async function aiDecomposeGoal(
  goal: string,
  recentContext?: { role: "user" | "assistant"; text: string }[],
): Promise<{ title: string; steps: TaskStep[] } | null> {
  const model = await resolveFeatureModel("assistant_task_planner").catch(
    () => undefined,
  );
  if (
    !model ||
    (!model.explicitManualSelection && !(await hasAnyReadyChatChannel()))
  ) {
    return null;
  }
  const decode = (payload: Row): { title: string; steps: TaskStep[] } | undefined => {
    const first = payload.choices?.[0];
    const answer = extractMessageText(first?.message);
    if (
      !answer ||
      answer.length > 6000 ||
      first?.message?.refusal ||
      isRefusalFinishReason(first?.finish_reason) ||
      !isCompleteFinishReason(first?.finish_reason, !!answer.trim())
    ) {
      return undefined;
    }
    const parsed = aiPlanSchema.safeParse(parseJsonContent(answer));
    if (!parsed.success) return undefined;

    const steps: TaskStep[] = [];
    for (const item of parsed.data.steps) {
      const channel = toolAllowedChannels[item.tool][0];
      // 防护：文件名称若来自模型，必须安全且不能含路径分隔符
      const folderName =
        item.folderName && isSafeDesktopName(item.folderName)
          ? item.folderName
          : undefined;
      const fileKind = item.fileKind || undefined;
      const count = item.count > 0 ? item.count : undefined;
      const instruction =
        item.tool === "desktop.file_plan" && fileKind
          ? buildDesktopFileInstruction(fileKind, folderName, count)
          : item.instruction || item.title;

      const risk =
        item.tool === "browser.background" ||
        item.tool === "desktop.file_inventory" ||
        item.tool === "assistant.synthesize"
          ? "read_only"
          : item.tool === "desktop.file_plan" || item.tool === "desktop.file_copy"
            ? "reversible_write"
            : "interactive_app";

      steps.push({
        stepId: item.stepId,
        title: item.title,
        tool: item.tool,
        channel,
        dependsOn: item.dependsOn,
        risk,
        optional: item.optional,
        params: {
          instruction,
          ...(folderName ? { folderName } : {}),
          ...(fileKind ? { fileKind } : {}),
          ...(count ? { count } : {}),
          ...(item.url && /^https:\/\//i.test(item.url) ? { url: item.url } : {}),
          ...(item.siteName ? { siteName: item.siteName } : {}),
          ...(item.query ? { query: item.query } : {}),
          ...(item.appName ? { appName: item.appName } : {}),
          ...(item.songTitle ? { songTitle: item.songTitle } : {}),
          ...(item.tool === "assistant.synthesize"
            ? { focus: item.instruction || "汇总已核验结果" }
            : {}),
        },
        verification: {
          mode: item.verificationMode,
          description: item.verificationDescription,
          ...(item.tool === "desktop.file_plan" && count
            ? { expectedCount: count }
            : {}),
          mustNotOverwrite: true,
          requireNonEmptyOutput:
            item.tool === "browser.background" || item.tool === "assistant.synthesize",
        },
        status: "PENDING",
        attempts: 0,
        maxAttempts: item.tool === "browser.background" ? 3 : 2,
      });
    }
    const valid = validateTaskGraph(steps);
    if (!valid.ok) return undefined;
    return { title: parsed.data.title, steps };
  };

  try {
    const routed = await executeChatWithQuotaFallback({
      feature: "assistant_task_planner",
      preferredModel: model,
      needsStructured: true,
      preferCostEffective: true,
      reasoningEffort: "low",
      maxTokens: 1400,
      timeoutMs: 12000,
      totalBudgetMs: 15000,
      maxAttempts: 2,
      tier: "standard",
      allowExplicitAiHubMix: Boolean(model.explicitManualSelection),
      messages: [
        {
          role: "system",
          content: [
            "你是小序通用任务规划引擎。你只把用户的复合工作目标拆解为受控白名单工具步骤图（DAG），绝不执行操作，绝不生成命令行或系统脚本。",
            "执行优先级：1) desktop.file_plan / desktop.file_copy / desktop.file_inventory（本机代码，不占键鼠）；2) browser.background（后台浏览器）；3) desktop.music_play / desktop.app_isolated（AI 独立桌面）；4) desktop.app_assist（仅当用户明确要求操作当前前台窗口时才可选用）；5) assistant.synthesize（汇总前序真实回执生成交付报告）。",
            "无依赖步骤的 dependsOn 留空数组以便后台并行；若需要总结或报告，最后加一步 assistant.synthesize 并依赖前序步骤。",
            "严禁编造本地盘符路径、密码、登录、删除或覆盖操作。所有缺省字符串字段填空串，缺省数字填 0。",
          ].join("\n"),
        },
        {
          role: "user",
          content: JSON.stringify({
            goal,
            recentContext: recentContext?.slice(-4) ?? [],
          }),
        },
      ],
      responseFormat: {
        type: "json_schema",
        json_schema: {
          name: "universal_task_plan",
          strict: true,
          schema: {
            type: "object",
            additionalProperties: false,
            required: ["title", "steps"],
            properties: {
              title: { type: "string" },
              steps: {
                type: "array",
                items: {
                  type: "object",
                  additionalProperties: false,
                  required: [
                    "stepId",
                    "title",
                    "tool",
                    "dependsOn",
                    "optional",
                    "instruction",
                    "folderName",
                    "fileKind",
                    "count",
                    "url",
                    "siteName",
                    "query",
                    "appName",
                    "songTitle",
                    "verificationMode",
                    "verificationDescription",
                  ],
                  properties: {
                    stepId: { type: "string" },
                    title: { type: "string" },
                    tool: { type: "string", enum: [...taskEngineTools] },
                    dependsOn: { type: "array", items: { type: "string" } },
                    optional: { type: "boolean" },
                    instruction: { type: "string" },
                    folderName: { type: "string" },
                    fileKind: {
                      type: "string",
                      enum: ["", "folder", "folders", "texts"],
                    },
                    count: { type: "integer" },
                    url: { type: "string" },
                    siteName: { type: "string" },
                    query: { type: "string" },
                    appName: { type: "string" },
                    songTitle: { type: "string" },
                    verificationMode: {
                      type: "string",
                      enum: [...verificationModes],
                    },
                    verificationDescription: { type: "string" },
                  },
                },
              },
            },
          },
        },
      },
      validateResponse: (payload, candidate) =>
        matchesRoutedModel(candidate, payload.model) && !!decode(payload),
    });
    if (!matchesRoutedModel(routed.candidate, routed.payload.model)) return null;
    return decode(routed.payload) ?? null;
  } catch {
    return null;
  }
}

/** 沉淀经真实验收通过的多步任务为可复用技能 */
async function upsertVerifiedSkill(
  tx: Tx,
  userId: string,
  goal: string,
  title: string,
  steps: TaskStep[],
): Promise<{ saved: boolean; name?: string }> {
  const passedSteps = steps.filter((s) => s.status === "PASSED");
  if (passedSteps.length < 2) return { saved: false };
  const signature = buildSkillSignature(passedSteps);
  if (!signature) return { saved: false };
  const keywords = extractGoalKeywords(goal);
  const toolChain = passedSteps.map((s) => s.tool);
  // 脱敏并清除运行态字段，仅保留可复用的模板骨架
  const templateSteps = passedSteps.map((s) => ({
    ...s,
    status: "PENDING",
    attempts: 0,
    startedAt: undefined,
    finishedAt: undefined,
    receipt: undefined,
    verificationResult: undefined,
    errorCategory: undefined,
    errorMessage: undefined,
    recoveryHint: undefined,
  }));
  const skillName = title.slice(0, 60);
  await tx.$executeRawUnsafe(
    `INSERT INTO public.personal_assistant_task_skills
      (id, user_id, signature, name, description, keywords, tool_chain, template_steps, success_count, last_used_at, created_at, updated_at)
     VALUES ($1::uuid, $2::bigint, $3, $4, $5, $6::text[], $7::text[], $8::jsonb, 1, now(), now(), now())
     ON CONFLICT (user_id, signature)
     DO UPDATE SET
       success_count = public.personal_assistant_task_skills.success_count + 1,
       keywords = CASE WHEN array_length(excluded.keywords, 1) >= COALESCE(array_length(public.personal_assistant_task_skills.keywords, 1), 0)
                       THEN excluded.keywords ELSE public.personal_assistant_task_skills.keywords END,
       template_steps = excluded.template_steps,
       last_used_at = now(),
       updated_at = now()`,
    randomUUID(),
    userId,
    signature,
    skillName,
    `包含 ${passedSteps.length} 步的已验证自动化流程（${toolChain.join(" → ")}）`,
    keywords,
    toolChain,
    JSON.stringify(templateSteps),
  );
  return { saved: true, name: skillName };
}

/** 规划并创建一条通用任务执行记录 */
export async function planUniversalTask(
  c: Context,
  input: unknown,
): Promise<TaskRunView> {
  requireAssistant(c);
  const body = parse(taskPlanInputSchema, input);
  let source: TaskPlanSource = "local_rule";
  let skillId: string | null = null;
  let planned = detectLocalCompoundPlan(body.goal);

  if (!planned) {
    const matched = await findMatchingSkill(c.actor.id, body.goal);
    if (matched) {
      source = "skill_reuse";
      skillId = matched.skillId;
      planned = { title: matched.name, steps: matched.steps };
    }
  }
  if (!planned) {
    const decomposed = await aiDecomposeGoal(body.goal, body.recentContext);
    if (decomposed) {
      source = "ai_planner";
      planned = decomposed;
    }
  }
  if (!planned) {
    fail(
      "TASK_PLAN_UNAVAILABLE",
      "暂时无法把这句话可靠拆解为受控操作步骤。请写明具体要处理的桌面目录、网页或应用目标。",
      422,
    );
  }

  const annotatedSteps = annotateEnvironmentHints(planned.steps, body.environment);
  const validation = validateTaskGraph(annotatedSteps);
  if (!validation.ok) {
    fail("INVALID_TASK_GRAPH", validation.reason, 400);
  }

  const id = randomUUID();
  const requestHash = hash(canonical({ goal: body.goal, steps: annotatedSteps.map((s) => s.tool) }));
  try {
    const saved = await one(
      db,
      `INSERT INTO public.personal_assistant_task_runs
        (id, user_id, request_hash, goal, title, status, source, skill_id, confirmed, plan, context_snapshot)
       VALUES ($1::uuid, $2::bigint, $3, $4, $5, 'WAITING_CONFIRM', $6, $7::uuid, false, $8::jsonb, $9::jsonb)
       RETURNING *`,
      id,
      c.actor.id,
      requestHash,
      body.goal,
      planned.title,
      source,
      skillId,
      JSON.stringify({ steps: annotatedSteps }),
      JSON.stringify(body.environment ?? {}),
    );
    return toTaskRunView(saved!);
  } catch (error) {
    if (isMissingTaskEngineSchema(error)) {
      fail("TASK_ENGINE_MIGRATING", "通用任务执行引擎数据库表正在初始化，请稍后刷新重试。", 503);
    }
    throw error;
  }
}

/** 列出当前用户的最近通用任务执行记录 */
export async function listTaskRuns(c: Context): Promise<TaskRunView[]> {
  requireAssistant(c);
  try {
    const records = await rows(
      db,
      `SELECT * FROM public.personal_assistant_task_runs
       WHERE user_id = $1::bigint
       ORDER BY created_at DESC
       LIMIT 20`,
      c.actor.id,
    );
    return records.map(toTaskRunView);
  } catch (error) {
    if (isMissingTaskEngineSchema(error)) return [];
    throw error;
  }
}

/** 获取单条通用任务执行记录详情 */
export async function getTaskRun(c: Context, id: string): Promise<TaskRunView> {
  requireAssistant(c);
  parse(z.string().uuid(), id);
  const record = await one(
    db,
    `SELECT * FROM public.personal_assistant_task_runs WHERE id = $1::uuid AND user_id = $2::bigint`,
    id,
    c.actor.id,
  );
  if (!record) fail("NOT_FOUND", "未找到对应的任务记录。", 404);
  return toTaskRunView(record);
}

/** 用户确认执行计划（支持启动前调整目录名/数量或跳过某些步骤） */
export async function confirmTaskRun(
  c: Context,
  id: string,
  input: unknown,
): Promise<TaskRunView> {
  requireAssistant(c);
  parse(z.string().uuid(), id);
  const body = parse(taskConfirmInputSchema, input);

  return db.$transaction(async (tx) => {
    const row = await one(
      tx,
      `SELECT * FROM public.personal_assistant_task_runs
       WHERE id = $1::uuid AND user_id = $2::bigint
       FOR UPDATE`,
      id,
      c.actor.id,
    );
    if (!row) fail("NOT_FOUND", "未找到对应的任务记录。", 404);
    if (Number(row.version) !== body.version) {
      fail("VERSION_CONFLICT", "任务状态已更新，请刷新后重试。", 409);
    }
    if (row.status === "CANCELED" || row.status === "COMPLETED") {
      return toTaskRunView(row);
    }

    const steps = z.array(taskStepSchema).parse(row.plan?.steps ?? []);
    const overrides = new Map((body.stepOverrides ?? []).map((o) => [o.stepId, o]));
    const updatedSteps: TaskStep[] = steps.map((step) => {
      const ov = overrides.get(step.stepId);
      if (!ov) return step;
      if (ov.skip) {
        return {
          ...step,
          status: "SKIPPED",
          errorMessage: "用户启动前选择跳过",
        };
      }
      if (step.tool === "desktop.file_plan") {
        const nextName =
          ov.folderName !== undefined && isSafeDesktopName(ov.folderName)
            ? ov.folderName.trim()
            : step.params.folderName;
        const nextCount = ov.count ?? step.params.count ?? 1;
        const fileKind = step.params.fileKind ?? (nextCount > 1 ? "folders" : "folder");
        const nextTitle =
          fileKind === "texts"
            ? nextName
              ? `桌面「${nextName}」后台建 ${nextCount} 个空白文本`
              : `桌面后台创建 ${nextCount} 个空白文本`
            : fileKind === "folders"
              ? `桌面后台建「${nextName || "未命名"}」及 ${nextCount} 个子目录`
              : `桌面后台建文件夹「${nextName || "未命名"}」`;
        return {
          ...step,
          title: nextTitle,
          params: {
            ...step.params,
            ...(nextName ? { folderName: nextName } : {}),
            count: nextCount,
            instruction: buildDesktopFileInstruction(fileKind, nextName, nextCount),
          },
          verification: {
            ...step.verification,
            expectedCount: nextCount,
            description: `本机落盘核验 ${nextCount} 项，不覆盖已有文件`,
          },
        };
      }
      return step;
    });

    // 将首波无依赖且未跳过的步骤标记为 READY
    const readySet = new Set(computeReadySteps(updatedSteps).map((s) => s.stepId));
    const scheduledSteps: TaskStep[] = updatedSteps.map((s) =>
      readySet.has(s.stepId) ? { ...s, status: "READY" } : s,
    );
    const nextStatus = deriveTaskRunStatus(scheduledSteps, true);

    const saved = await one(
      tx,
      `UPDATE public.personal_assistant_task_runs
       SET confirmed = true, status = $3, plan = $4::jsonb, version = version + 1, updated_at = now()
       WHERE id = $1::uuid AND user_id = $2::bigint
       RETURNING *`,
      id,
      c.actor.id,
      nextStatus,
      JSON.stringify({ steps: scheduledSteps }),
    );
    return toTaskRunView(saved!);
  });
}

/** 回报单步执行结果，驱动自动验收、失败恢复与整单交付/技能沉淀 */
export async function reportTaskStep(
  c: Context,
  id: string,
  stepId: string,
  input: unknown,
): Promise<TaskRunView> {
  requireAssistant(c);
  parse(z.string().uuid(), id);
  parse(z.string().regex(/^s[1-9]\d?$/u), stepId);
  const body = parse(taskStepReportInputSchema, input);

  return db.$transaction(async (tx) => {
    const row = await one(
      tx,
      `SELECT * FROM public.personal_assistant_task_runs
       WHERE id = $1::uuid AND user_id = $2::bigint
       FOR UPDATE`,
      id,
      c.actor.id,
    );
    if (!row) fail("NOT_FOUND", "未找到对应的任务记录。", 404);
    if (!row.confirmed) fail("NOT_CONFIRMED", "请先确认任务计划后再开始执行。", 409);

    const steps = z.array(taskStepSchema).parse(row.plan?.steps ?? []);
    const targetIdx = steps.findIndex((s) => s.stepId === stepId);
    if (targetIdx < 0) fail("STEP_NOT_FOUND", "未找到对应的任务步骤。", 404);

    const now = new Date().toISOString();
    const step = steps[targetIdx];
    let nextStep: TaskStep = { ...step };

    if (body.outcome === "started") {
      nextStep = {
        ...step,
        status: "RUNNING",
        attempts: Math.min(5, step.attempts + 1),
        startedAt: step.startedAt ?? now,
        errorCategory: undefined,
        errorMessage: undefined,
      };
    } else if (body.outcome === "canceled") {
      nextStep = {
        ...step,
        status: "CANCELED",
        finishedAt: now,
        errorCategory: "USER_CANCELED",
        errorMessage: body.errorMessage || "任务已取消",
      };
    } else if (body.outcome === "succeeded") {
      const verificationResult = verifyStepReceipt(step, body.receipt, now);
      if (verificationResult.passed) {
        nextStep = {
          ...step,
          status: "PASSED",
          finishedAt: now,
          receipt: body.receipt,
          verificationResult,
          errorCategory: undefined,
          errorMessage: undefined,
          recoveryHint: undefined,
        };
      } else {
        const recovery = classifyFailureAndRecover(
          step,
          "VERIFICATION_MISMATCH",
          verificationResult.summary,
        );
        nextStep = {
          ...step,
          status: recovery.nextStatus,
          finishedAt: now,
          receipt: body.receipt,
          verificationResult,
          errorCategory: recovery.category,
          errorMessage: verificationResult.summary,
          recoveryHint: recovery.recoveryHint,
        };
      }
    } else {
      const recovery = classifyFailureAndRecover(
        step,
        body.errorCategory,
        body.errorMessage || "步骤执行失败",
      );
      nextStep = {
        ...step,
        status: recovery.nextStatus,
        finishedAt: recovery.shouldAutoRetry ? undefined : now,
        errorCategory: recovery.category,
        errorMessage: body.errorMessage || "步骤执行失败",
        recoveryHint: recovery.recoveryHint,
      };
    }

    const updatedSteps = steps.map((s, idx) => (idx === targetIdx ? nextStep : s));
    // 推进依赖已满足的下游步骤进入 READY
    const readySet = new Set(computeReadySteps(updatedSteps).map((s) => s.stepId));
    const progressedSteps: TaskStep[] = updatedSteps.map((s) =>
      s.status === "PENDING" && readySet.has(s.stepId) ? { ...s, status: "READY" } : s,
    );

    const nextStatus = deriveTaskRunStatus(progressedSteps, true);
    let deliveryReport: TaskDeliveryReport | null =
      (row.delivery_report as TaskDeliveryReport | null) ?? null;

    if (nextStatus === "COMPLETED" || nextStatus === "PARTIAL") {
      let skillMeta: { saved: boolean; name?: string } = { saved: false };
      if (nextStatus === "COMPLETED") {
        skillMeta = await upsertVerifiedSkill(
          tx,
          c.actor.id,
          String(row.goal),
          String(row.title),
          progressedSteps,
        );
      }
      deliveryReport = buildDeliveryReport(String(row.goal), progressedSteps, skillMeta);
    }

    const saved = await one(
      tx,
      `UPDATE public.personal_assistant_task_runs
       SET status = $3,
           plan = $4::jsonb,
           delivery_report = $5::jsonb,
           version = version + 1,
           updated_at = now()
       WHERE id = $1::uuid AND user_id = $2::bigint
       RETURNING *`,
      id,
      c.actor.id,
      nextStatus,
      JSON.stringify({ steps: progressedSteps }),
      deliveryReport ? JSON.stringify(deliveryReport) : null,
    );
    return toTaskRunView(saved!);
  });
}

/** 执行 assistant.synthesize 汇总步骤：严格基于上游已核验步骤回执生成交付报告 */
export async function synthesizeTaskStep(
  c: Context,
  id: string,
  stepId: string,
): Promise<TaskRunView> {
  requireAssistant(c);
  parse(z.string().uuid(), id);
  parse(z.string().regex(/^s[1-9]\d?$/u), stepId);

  const current = await getTaskRun(c, id);
  const step = current.steps.find((s) => s.stepId === stepId);
  if (!step || step.tool !== "assistant.synthesize") {
    fail("INVALID_SYNTHESIS_STEP", "该步骤不是交付汇总步骤。", 400);
  }
  const upstream = current.steps.filter((s) => step.dependsOn.includes(s.stepId));
  const report = buildDeliveryReport(current.goal, upstream);

  return reportTaskStep(c, id, stepId, {
    outcome: "succeeded",
    receipt: {
      summary: report.headline,
      outputText: report.summary,
      noOverwriteConfirmed: true,
    },
  });
}

/** 对失败步骤执行重规划/重试/跳过恢复动作 */
export async function replanTaskStep(
  c: Context,
  id: string,
  stepId: string,
  input: unknown,
): Promise<TaskRunView> {
  requireAssistant(c);
  parse(z.string().uuid(), id);
  parse(z.string().regex(/^s[1-9]\d?$/u), stepId);
  const body = parse(taskStepReplanInputSchema, input);

  return db.$transaction(async (tx) => {
    const row = await one(
      tx,
      `SELECT * FROM public.personal_assistant_task_runs
       WHERE id = $1::uuid AND user_id = $2::bigint
       FOR UPDATE`,
      id,
      c.actor.id,
    );
    if (!row) fail("NOT_FOUND", "未找到对应的任务记录。", 404);
    const steps = z.array(taskStepSchema).parse(row.plan?.steps ?? []);
    const targetIdx = steps.findIndex((s) => s.stepId === stepId);
    if (targetIdx < 0) fail("STEP_NOT_FOUND", "未找到对应的任务步骤。", 404);

    const step = steps[targetIdx];
    let nextStep: TaskStep = { ...step };

    if (body.action === "skip") {
      nextStep = {
        ...step,
        status: "SKIPPED",
        finishedAt: new Date().toISOString(),
        errorMessage: body.note || "已跳过该步骤并继续后续流程",
      };
    } else if (body.action === "retry") {
      nextStep = {
        ...step,
        status: "READY",
        attempts: 0,
        errorCategory: undefined,
        errorMessage: undefined,
        recoveryHint: body.note || "已重置该步准备重试。",
      };
    } else {
      // replan：根据失败类型给出合规调整，绝不把 isolated_desktop 自动降级为 foreground_assist
      const safeHint =
        step.channel === "isolated_desktop"
          ? "已保留原始应用要求并重新排入队列。连接 AI 独立桌面后即可执行（绝不擅自接管当前主桌面）。"
          : step.channel === "background_browser"
            ? "已重置后台浏览读取次数上限，将重新读取页面完整内容。"
            : "已保留原目标并开启补齐核验模式（不覆盖已有文件）。";
      nextStep = {
        ...step,
        status: "READY",
        attempts: 0,
        maxAttempts: Math.min(3, step.maxAttempts + 1),
        errorCategory: undefined,
        errorMessage: undefined,
        recoveryHint: body.note || safeHint,
      };
    }

    const updatedSteps = steps.map((s, idx) => (idx === targetIdx ? nextStep : s));
    const readySet = new Set(computeReadySteps(updatedSteps).map((s) => s.stepId));
    const progressedSteps: TaskStep[] = updatedSteps.map((s) =>
      s.status === "PENDING" && readySet.has(s.stepId) ? { ...s, status: "READY" } : s,
    );
    const nextStatus = deriveTaskRunStatus(progressedSteps, Boolean(row.confirmed));
    const deliveryReport =
      nextStatus === "COMPLETED" || nextStatus === "PARTIAL"
        ? buildDeliveryReport(String(row.goal), progressedSteps)
        : (row.delivery_report as TaskDeliveryReport | null) ?? null;

    const saved = await one(
      tx,
      `UPDATE public.personal_assistant_task_runs
       SET status = $3, plan = $4::jsonb, delivery_report = $5::jsonb, version = version + 1, updated_at = now()
       WHERE id = $1::uuid AND user_id = $2::bigint
       RETURNING *`,
      id,
      c.actor.id,
      nextStatus,
      JSON.stringify({ steps: progressedSteps }),
      deliveryReport ? JSON.stringify(deliveryReport) : null,
    );
    return toTaskRunView(saved!);
  });
}

/** 取消尚未结束的任务（已完成步骤的成果与回执保持不变） */
export async function cancelTaskRun(c: Context, id: string): Promise<TaskRunView> {
  requireAssistant(c);
  parse(z.string().uuid(), id);
  return db.$transaction(async (tx) => {
    const row = await one(
      tx,
      `SELECT * FROM public.personal_assistant_task_runs
       WHERE id = $1::uuid AND user_id = $2::bigint
       FOR UPDATE`,
      id,
      c.actor.id,
    );
    if (!row) fail("NOT_FOUND", "未找到对应的任务记录。", 404);
    const steps = z.array(taskStepSchema).parse(row.plan?.steps ?? []);
    const now = new Date().toISOString();
    const updatedSteps: TaskStep[] = steps.map((s) =>
      ["PASSED", "SKIPPED", "FAILED", "CANCELED"].includes(s.status)
        ? s
        : {
            ...s,
            status: "CANCELED",
            finishedAt: now,
            errorCategory: "USER_CANCELED",
            errorMessage: "用户已取消任务，已完成成果已保留",
          },
    );
    const report = buildDeliveryReport(String(row.goal), updatedSteps);
    const saved = await one(
      tx,
      `UPDATE public.personal_assistant_task_runs
       SET status = 'CANCELED', plan = $3::jsonb, delivery_report = $4::jsonb, version = version + 1, updated_at = now()
       WHERE id = $1::uuid AND user_id = $2::bigint
       RETURNING *`,
      id,
      c.actor.id,
      JSON.stringify({ steps: updatedSteps }),
      JSON.stringify(report),
    );
    return toTaskRunView(saved!);
  });
}

/** 列出当前用户沉淀的可复用技能 */
export async function listTaskSkills(c: Context): Promise<TaskSkillView[]> {
  requireAssistant(c);
  try {
    const records = await rows(
      db,
      `SELECT * FROM public.personal_assistant_task_skills
       WHERE user_id = $1::bigint
       ORDER BY success_count DESC, last_used_at DESC
       LIMIT 30`,
      c.actor.id,
    );
    return records.map(toTaskSkillView);
  } catch (error) {
    if (isMissingTaskEngineSchema(error)) return [];
    throw error;
  }
}

/** 删除一条已沉淀的可复用技能 */
export async function deleteTaskSkill(
  c: Context,
  id: string,
): Promise<{ deleted: boolean }> {
  requireAssistant(c);
  parse(z.string().uuid(), id);
  const removed = await one(
    db,
    `DELETE FROM public.personal_assistant_task_skills
     WHERE id = $1::uuid AND user_id = $2::bigint
     RETURNING id`,
    id,
    c.actor.id,
  );
  return { deleted: Boolean(removed) };
}

export { taskChannels };
