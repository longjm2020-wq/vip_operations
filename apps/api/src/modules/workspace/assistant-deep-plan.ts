import { randomUUID } from "node:crypto";
import {
  db,
  one,
  type Row,
} from "../../../../../packages/database/src/index.js";
import type {
  RealtimeDeepTaskState,
  RealtimeToolResult,
  RealtimeWorkspaceMode,
} from "../../../../../packages/contracts/src/assistant-realtime.js";
import type { ScreenContext } from "../../../../../packages/contracts/src/assistant-page.js";
import type { AssistantMessage } from "../../../../../packages/contracts/src/personal-assistant.js";
import type { WorkspaceConfig } from "../../../../../packages/contracts/src/personal-workspace.js";
import { parseVoiceCommand } from "../../../../../packages/contracts/src/assistant-voice-commands.js";
import { assistantPublicText } from "../../../../../packages/contracts/src/ai-presentation.js";
import { COMPASS_AI_MODEL } from "../analytics/ai.js";
import type { Context } from "../../core.js";

type DeepTaskRecord = RealtimeDeepTaskState & {
  sessionId: string;
  userId: string;
  callId: string;
  request: string;
  createdAt: number;
  updatedAt: number;
};

type DeepTaskListener = (task: RealtimeDeepTaskState) => void;

const MAX_ACTIVE_TASKS_PER_SESSION = 3;
const TASK_TTL_MS = 2 * 60 * 60 * 1000;

const deepTasks = new Map<string, DeepTaskRecord>();
const sessionListeners = new Map<string, Set<DeepTaskListener>>();

const NEGATION_OR_INQUIRY_RE =
  /^(?:不要|不用|别|先别|取消|停止|暂停)|(?:能不?能|可不可以|是否支持|支不支持|会不会|怎么做|怎么写|有什么功能).{0,24}(?:策划|方案|分析|生成|撰写|做|写|PPT|Word|Excel)/i;

const DEEP_STRATEGY_RE =
  /(深度策划|策划方案|活动策划|营销策划|运营方案|推广方案|清仓方案|行动计划|执行方案|策略拆解|深度推理|深度分析|经营归因|复盘报告|竞品分析|商业计划|SOP)/i;

const DEEP_DELIVERABLE_RE =
  /(?:生成|写一份|出一份|做一份|整理一份|制作|输出|交付).{0,16}(?:方案|报告|文档|策划书|PPT|Word|Excel|表格|总结|复盘|计划)/i;

function pruneExpiredTasks(now = Date.now()) {
  for (const [id, task] of deepTasks) {
    if (task.status !== "RUNNING" && now - task.updatedAt > TASK_TTL_MS) {
      deepTasks.delete(id);
    }
  }
}

function toPublicState(record: DeepTaskRecord): RealtimeDeepTaskState {
  return {
    id: record.id,
    status: record.status,
    stage: record.stage,
    ...(record.summary !== undefined ? { summary: record.summary } : {}),
    ...(record.messageId !== undefined ? { messageId: record.messageId } : {}),
    ...(record.jobIds !== undefined ? { jobIds: record.jobIds } : {}),
    ...(record.error !== undefined ? { error: record.error } : {}),
  };
}

function notifySessionListeners(record: DeepTaskRecord) {
  const listeners = sessionListeners.get(record.sessionId);
  if (!listeners?.size) return;
  const state = toPublicState(record);
  for (const listener of listeners) {
    try {
      listener(state);
    } catch {
      // 单个监听回调异常不能影响其余会话状态的通知。
    }
  }
}

function sanitizeSafeError(error: unknown): string {
  if (error instanceof Error && error.message.trim()) {
    // 若抛出的是业务可读提示，经脱敏截断后返回；底层异常仅返回通用安全提示。
    const text = assistantPublicText(error.message.trim());
    if (
      /[\u4e00-\u9fa5]/.test(text) &&
      !/fetch|network|sql|postgres|timeout|ECONN/i.test(text)
    ) {
      return text.slice(0, 180);
    }
  }
  return "深度策划未能完成，请在完整对话中查看或重新发起";
}

function buildPersonalContextSnapshot(
  config: WorkspaceConfig | undefined,
  today: string,
) {
  const until = new Date(`${today}T00:00:00Z`);
  until.setUTCDate(until.getUTCDate() + 60);
  return {
    todos: (config?.todos || [])
      .filter((todo) => !todo.done)
      .slice(0, 50)
      .map(({ title, dueDate }) => ({ title, dueDate })),
    schedule: (config?.schedule || [])
      .filter(
        (event) =>
          event.date >= today && event.date <= until.toISOString().slice(0, 10),
      )
      .sort(
        (a, b) =>
          a.date.localeCompare(b.date) ||
          a.startTime.localeCompare(b.startTime),
      )
      .slice(0, 50)
      .map(({ title, date, startTime, endTime, note }) => ({
        title,
        date,
        startTime,
        endTime,
        note: note.slice(0, 300),
      })),
  };
}

/**
 * 判断用户请求是否属于需要调用强推理大脑的深度策划或交付类任务。
 * 自动排除短寒暄、否定句、能力咨询与站内导航/同步快捷指令。
 */
export function isDeepPlanningRequest(raw: string): boolean {
  const text = raw.trim();
  if (text.length < 6) return false;
  if (parseVoiceCommand(text)) return false;
  if (NEGATION_OR_INQUIRY_RE.test(text)) return false;
  return DEEP_STRATEGY_RE.test(text) || DEEP_DELIVERABLE_RE.test(text);
}

/**
 * 结合模型工具入参 `mode` 与规则分类器决定是否进入异步深度策划通道。
 */
export function shouldUseDeepPlan(
  request: string,
  mode?: RealtimeWorkspaceMode,
): boolean {
  const text = request.trim();
  if (!text || parseVoiceCommand(text)) return false;
  if (NEGATION_OR_INQUIRY_RE.test(text)) return false;
  if (mode === "deep_plan") return true;
  if (mode === "standard") return false;
  return isDeepPlanningRequest(text);
}

/**
 * 将长篇结构化策划正文提炼为适合实时语音口头汇报的简短摘要。
 */
export function buildSpokenDeepPlanSummary(
  fullText: string,
  jobCount = 0,
): string {
  const cleaned = assistantPublicText(fullText)
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/^\s{0,3}#{1,6}\s+/gm, "")
    .replace(/^\s*[-*•]\s+/gm, "")
    .replace(/\*\*(.*?)\*\*/g, "$1")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/\r?\n+/g, "。")
    .replace(/[。；;]{2,}/g, "。")
    .replace(/\s+/g, " ")
    .trim();

  let summary = cleaned;
  if (summary.length > 220) {
    const slice = summary.slice(0, 220);
    const lastStop = Math.max(
      slice.lastIndexOf("。"),
      slice.lastIndexOf("；"),
      slice.lastIndexOf("！"),
      slice.lastIndexOf("，"),
    );
    summary = (lastStop >= 80 ? slice.slice(0, lastStop) : slice).trim();
  }
  if (!summary) summary = "本次深度策划分析已完成";
  if (!/[。！？]$/.test(summary)) summary += "。";

  const tail =
    jobCount > 0
      ? "同时已为你排队生成交付文档，可在文件与任务中下载。"
      : "完整方案已保存到对话记录中。";
  return `${summary}${tail}`;
}

/**
 * 订阅指定实时通话会话中的后台深度策划任务状态变更。
 */
export function subscribeRealtimeDeepTask(
  sessionId: string,
  listener: DeepTaskListener,
): () => void {
  let set = sessionListeners.get(sessionId);
  if (!set) {
    set = new Set();
    sessionListeners.set(sessionId, set);
  }
  set.add(listener);
  return () => {
    const current = sessionListeners.get(sessionId);
    if (!current) return;
    current.delete(listener);
    if (!current.size) sessionListeners.delete(sessionId);
  };
}

/**
 * 查询当前账号与当前实时语音会话关联的深度策划任务状态。
 */
export function listSessionDeepTasks(
  userId: string,
  sessionId: string,
): RealtimeDeepTaskState[] {
  pruneExpiredTasks();
  const list: RealtimeDeepTaskState[] = [];
  for (const record of deepTasks.values()) {
    if (record.userId === userId && record.sessionId === sessionId) {
      list.push(toPublicState(record));
    }
  }
  return list;
}

/** 仅供单元测试清理内存中的会话深度任务状态。 */
export function clearRealtimeDeepTasksForTest() {
  deepTasks.clear();
  sessionListeners.clear();
}

async function appendConversationMessages(
  userId: string,
  pair: AssistantMessage[],
  actions: NonNullable<AssistantMessage["actions"]>,
) {
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      const committed = await db.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(
          "INSERT INTO public.personal_assistant_conversations(user_id) VALUES($1::bigint) ON CONFLICT DO NOTHING",
          userId,
        );
        const row = await one(
          tx,
          "SELECT messages,state FROM public.personal_assistant_conversations WHERE user_id=$1::bigint FOR UPDATE",
          userId,
        );
        if (!row || row.state === "PENDING") return false;
        const history = Array.isArray(row.messages)
          ? (row.messages as AssistantMessage[])
          : [];
        const existingIds = new Set(history.map((item) => item.id));
        const fresh = pair.filter((item) => !existingIds.has(item.id));
        if (fresh.length) {
          await tx.$executeRawUnsafe(
            "UPDATE public.personal_assistant_conversations SET messages=$2::jsonb,version=version+1,updated_at=now() WHERE user_id=$1::bigint",
            userId,
            JSON.stringify([...history, ...fresh].slice(-40)),
          );
        }
        for (const action of actions) {
          await tx.$executeRawUnsafe(
            "INSERT INTO public.personal_assistant_actions(id,user_id,kind,note) VALUES($1::uuid,$2::bigint,$3,$4) ON CONFLICT(id) DO NOTHING",
            action.id,
            userId,
            action.kind,
            action.note,
          );
        }
        return true;
      });
      if (committed) return true;
    } catch {
      // 忽略瞬时锁冲突并在短退避后重试，避免丢失强推理产出结果。
    }
    await new Promise((resolve) => setTimeout(resolve, 400 * (attempt + 1)));
  }
  return false;
}

async function executeDeepPlanInBackground(
  c: Context,
  record: DeepTaskRecord,
  params: {
    requestId: string;
    includePersonalContext: boolean;
    includeMemory: boolean;
    screenContext?: ScreenContext;
  },
) {
  try {
    const [{ askAssistantModel }, { hydrateTeamMessages }] = await Promise.all([
      import("./assistant-model.js"),
      import("./assistant-shared-context.js"),
    ]);

    const today = new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Shanghai",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date());

    const [convRow, settingsRow, workspaceRow, memoryRow] = await Promise.all([
      one(
        db,
        "SELECT messages FROM public.personal_assistant_conversations WHERE user_id=$1::bigint",
        c.actor.id,
      ),
      one(
        db,
        "SELECT enabled,api_key_encrypted,verified_at FROM public.compass_ai_settings WHERE id=1",
      ).catch(() => undefined),
      params.includePersonalContext
        ? one(
            db,
            "SELECT config FROM public.personal_workspaces WHERE user_id=$1::bigint",
            c.actor.id,
          )
        : Promise.resolve(undefined),
      params.includeMemory
        ? one(
            db,
            "SELECT entries FROM public.personal_assistant_memories WHERE user_id=$1::bigint",
            c.actor.id,
          )
        : Promise.resolve(undefined),
    ]);

    const rawHistory = Array.isArray(convRow?.messages)
      ? (convRow!.messages as AssistantMessage[])
      : [];
    const hydratedHistory = await hydrateTeamMessages(
      c.actor.id,
      rawHistory.slice(-14),
    );
    const userMessage: AssistantMessage = {
      id: params.requestId,
      role: "user",
      text: record.request,
      source: "voice",
      voiceSessionId: record.sessionId,
      createdAt: new Date().toISOString(),
    };

    const personalContext = params.includePersonalContext
      ? buildPersonalContextSnapshot(workspaceRow?.config, today)
      : null;
    const memories = params.includeMemory ? memoryRow?.entries || [] : null;

    const answer = await askAssistantModel(
      c,
      (settingsRow || {}) as Row,
      [...hydratedHistory, userMessage],
      personalContext,
      today,
      memories,
      params.includePersonalContext,
      {
        requestId: params.requestId,
        deepReasoning: true,
        ...(params.screenContext ? { screenContext: params.screenContext } : {}),
      },
    );

    const jobIds = "jobIds" in answer ? answer.jobIds : [];
    const replyMessage: AssistantMessage = {
      id: randomUUID(),
      role: "assistant",
      text: assistantPublicText(answer.text),
      source: "voice",
      voiceSessionId: record.sessionId,
      schedules: answer.schedules,
      tools: answer.tools,
      evidence: answer.evidence,
      actions: answer.actions,
      memorySuggestions: answer.memorySuggestions,
      responseModel:
        typeof answer.responseModel === "string"
          ? answer.responseModel
          : COMPASS_AI_MODEL,
      notice:
        ("notice" in answer && typeof answer.notice === "string"
          ? answer.notice
          : "") || undefined,
      ...("jobIds" in answer
        ? { jobIds: answer.jobIds, citations: answer.citations }
        : {}),
      createdAt: new Date().toISOString(),
    };

    await appendConversationMessages(
      c.actor.id,
      [userMessage, replyMessage],
      answer.actions || [],
    );

    const summary = buildSpokenDeepPlanSummary(replyMessage.text, jobIds.length);
    record.status = "DONE";
    record.stage = "策划完成";
    record.summary = summary;
    record.messageId = replyMessage.id;
    record.jobIds = jobIds;
    record.updatedAt = Date.now();

    const finalResult: RealtimeToolResult = {
      text: summary,
      messageId: replyMessage.id,
      deepTaskId: record.id,
      deepTaskStatus: "DONE",
    };
    await db
      .$executeRawUnsafe(
        "UPDATE public.assistant_realtime_tools SET state='DONE',result=$3::jsonb WHERE session_id=$1::uuid AND call_id=$2",
        record.sessionId,
        record.callId,
        JSON.stringify(finalResult),
      )
      .catch(() => {});

    notifySessionListeners(record);
  } catch (error) {
    const safeError = sanitizeSafeError(error);
    record.status = "FAILED";
    record.stage = "策划失败";
    record.error = safeError;
    record.updatedAt = Date.now();

    const failedResult: RealtimeToolResult = {
      text: safeError,
      deepTaskId: record.id,
      deepTaskStatus: "FAILED",
    };
    await db
      .$executeRawUnsafe(
        "UPDATE public.assistant_realtime_tools SET state='FAILED',result=$3::jsonb WHERE session_id=$1::uuid AND call_id=$2",
        record.sessionId,
        record.callId,
        JSON.stringify(failedResult),
      )
      .catch(() => {});

    notifySessionListeners(record);
  }
}

/**
 * 立即受理实时语音的深度策划任务并返回简短口头安抚，
 * 真正的强推理分析与文档交付在后台异步执行并通过通知/轮询回插语音播报。
 */
export function startRealtimeDeepPlan(
  c: Context,
  params: {
    sessionId: string;
    callId: string;
    request: string;
    requestId: string;
    includePersonalContext: boolean;
    includeMemory: boolean;
    screenContext?: ScreenContext;
  },
): RealtimeToolResult {
  pruneExpiredTasks();
  let runningCount = 0;
  for (const item of deepTasks.values()) {
    if (
      item.sessionId === params.sessionId &&
      item.userId === c.actor.id &&
      item.status === "RUNNING"
    ) {
      runningCount++;
    }
  }
  if (runningCount >= MAX_ACTIVE_TASKS_PER_SESSION) {
    return {
      text: "当前已有多个深度策划任务正在后台处理中，请稍候片刻再下达新的策划任务。",
    };
  }

  const now = Date.now();
  const taskId = randomUUID();
  const record: DeepTaskRecord = {
    id: taskId,
    sessionId: params.sessionId,
    userId: c.actor.id,
    callId: params.callId,
    request: params.request,
    status: "RUNNING",
    stage: "后台深度推理策划中",
    createdAt: now,
    updatedAt: now,
  };
  deepTasks.set(taskId, record);

  void executeDeepPlanInBackground(c, record, {
    requestId: params.requestId,
    includePersonalContext: params.includePersonalContext,
    includeMemory: params.includeMemory,
    ...(params.screenContext ? { screenContext: params.screenContext } : {}),
  });

  return {
    text: "好的，我已经把这个深度策划与交付任务交给后台更强的深度推理引擎处理。你可以先继续和我聊天或补充想法，方案准备好后我会主动向你语音汇报，完整内容和文档也会保存在对话和文件中。",
    deepTaskId: taskId,
    deepTaskStatus: "RUNNING",
  };
}
