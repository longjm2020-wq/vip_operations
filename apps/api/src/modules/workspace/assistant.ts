import { folderAttachmentIntent, validateFolderAttachmentFiles, validateFolderAttachmentSelection } from "./desktop-attachment.js";
import {
  agentaiConnection,
  agentaiReady,
  readAgentAiConnection,
} from "./agentai-connection.js";
import {
  readRunwareConnection,
  runwareConnection,
  runwareReady,
} from "./runware-connection.js";
import { subscriptionOnline } from "../../subscription-inference.js";
import { hasAnyReadyChatChannel } from "../../ai-quota-router.js";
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
  assistantSendSchema,
  type AssistantMessage,
} from "../../../../../packages/contracts/src/personal-assistant.js";
import { type WorkspaceConfig } from "../../../../../packages/contracts/src/personal-workspace.js";
import { fail, hash, parse, type Context } from "../../core.js";
import { COMPASS_AI_MODEL } from "../analytics/ai.js";
import { assistantPublicText } from "../../../../../packages/contracts/src/ai-presentation.js";
import { desktopFileCopyIntent, mentionsDesktopFileCopy } from "../../../../../packages/contracts/src/desktop-file-copy.js";
import { desktopFolderCompoundRequest, desktopFolderCreationPlan, desktopFolderNotesIntent,
  folderBatchAttachmentGuidance, looksLikeDesktopFolderNotes } from "../../../../../packages/contracts/src/desktop-folder-creation.js";
import {
  assistantFollowupAnchor,
  classifyAssistantExecution,
  shouldSearchAssistantPublicWeb,
} from "../../../../../packages/contracts/src/assistant-execution.js";
import { agentFileView, ownedAgentFiles } from "./agent-files.js";
import { resolveChatModel } from "./agent-models.js";
import { searchAgentWeb } from "./agent-search.js";
import { encryptionReady } from "../analytics/secrets.js";

import { requireAssistant, readAssistantMemory } from "./assistant-memory.js";
import {
  hasAssistantThreadsSchema,
  MAX_THREAD_MESSAGES,
  persistTurnDurableMemories,
  recallLongTermMemory,
  syncThreadRecord,
  updateRollingConversationSummary,
} from "./assistant-threads.js";
import { askAssistantModel } from "./assistant-model.js";
import { assistantActionViews } from "./assistant-actions.js";
import { parseVoiceCommand } from "../../../../../packages/contracts/src/assistant-voice-commands.js";
import {
  assistantWebOpenText,
  extractBrowsingTargetUrl,
  parseAssistantWebsiteRequest,
} from "../../../../../packages/contracts/src/assistant-web-command.js";
import { runAssistantVoiceCommand } from "./assistant-voice-commands.js";
import { queueDesktopTask } from "./desktop.js";
import { folderSourceAnchor } from "./folder-notes.js";
import { queueBrowserTask } from "./assistant-browser.js";
import {
  clarifyFollowup,
  resolveAssistantFollowup,
  resolveAutomaticAssistantExecution,
  type AutomaticAssistantExecution,
} from "./assistant-execution.js";
import { resolveSemanticFollowup } from "./assistant-semantic-intent.js";
import { resolveAssistantWebsite } from "./assistant-website.js";
import { hydrateTeamMessages } from "./assistant-shared-context.js";
import {
  clearLiveAssistantProgress,
  sanitizeExecutionTrace,
  setLiveAssistantProgress,
} from "./assistant-trace.js";
import type { AssistantExecutionTrace } from "../../../../../packages/contracts/src/personal-assistant.js";
export { parseAssistantAnswer } from "./assistant-model.js";

async function settings() {
  return one(
    db,
    "SELECT enabled,api_key_encrypted,verified_at FROM public.compass_ai_settings WHERE id=1",
  );
}
const ready = (s?: Row) =>
  encryptionReady() && !!s?.enabled && !!s.api_key_encrypted && !!s.verified_at;
const expired = (r?: Row) =>
  r?.state === "PENDING" &&
  Date.now() - new Date(r.pending_since).getTime() > 195000;

/**
 * 回收因服务发版重启或进程异常终止而遗留在 PENDING 状态的对话记录，
 * 避免前端干等 3 分钟超时阈值才解锁输入框。
 */
export async function recoverInterruptedAssistantConversations(
  reason = "服务刚刚完成更新重启，本次回复已中断，请重新发送即可继续",
): Promise<number> {
  try {
    const recovered = await rows(
      db,
      `UPDATE public.personal_assistant_conversations
       SET state = 'FAILED',
           error_note = $1,
           version = version + 1,
           updated_at = now()
       WHERE state = 'PENDING'
       RETURNING user_id`,
      reason,
    );
    return recovered.length;
  } catch {
    return 0;
  }
}
function publicConversation(
  row: Row | undefined,
  s: Row | undefined,
  bailianReady = false,
) {
  return {
    ready: ready(s) || bailianReady,
    supportsDesktopConfirmation: true,
    availabilityMessage:
      ready(s) || bailianReady
        ? "个人助理已就绪"
        : "请管理员在 AI 模型管理中启用并验证模型连接",
    model: "小序",
    version: row?.version || 0,
    state: expired(row) ? "FAILED" : row?.state || "IDLE",
    error: expired(row)
      ? "上次请求超时，请重新发送；未自动重试"
      : assistantPublicText(row?.error_note || ""),
    ...(row?.active_thread_id ? { activeThreadId: String(row.active_thread_id) } : {}),
    ...(typeof row?.summary === "string" && row.summary ? { summary: row.summary } : {}),
    messages: (row?.messages || []).map((m: AssistantMessage) => ({
      ...m,
      responseModel: undefined,
      text: m.role === "assistant" ? assistantPublicText(m.text) : m.text,
      ...(m.trace ? { trace: sanitizeExecutionTrace(m.trace) } : {}),
    })),
  };
}
export async function readAssistant(c: Context) {
  requireAssistant(c);
  const [row, s, agentai, runware, anyReadyChat] = await Promise.all([
    one(
      db,
      "SELECT * FROM public.personal_assistant_conversations WHERE user_id=$1::bigint",
      c.actor.id,
    ),
    settings(),
    readAgentAiConnection(),
    readRunwareConnection(),
    hasAnyReadyChatChannel(),
  ]);
  const view = publicConversation(
    row,
    s,
    agentaiReady(agentai) || runwareReady(runware) || anyReadyChat,
  );
  view.messages = await hydrateTeamMessages(c.actor.id, view.messages);
  const actionIds = view.messages.flatMap(
    (item: AssistantMessage) => item.actions?.map((action) => action.id) || [],
  );
  const actions = await assistantActionViews(c, actionIds);
  view.messages = view.messages.map((item: AssistantMessage) => ({
    ...item,
    ...(item.actions
      ? {
          actions: item.actions.map(
            (action) =>
              actions.find((current) => current.id === action.id) || {
                ...action,
                status: "EXPIRED",
                canExecute: false,
                note: "操作已失效",
              },
          ),
        }
      : {}),
  }));
  return view;
}
export function assistantContext(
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
export async function sendAssistant(
  c: Context,
  input: unknown,
  voice?: {
    signal: AbortSignal;
    desktopRequest?: boolean;
    browserRequest?: boolean;
    sessionId?: string;
  },
) {
  requireAssistant(c);
  const body = parse(assistantSendSchema, input);
  const autoExecution = body.autoExecution === true;
  const folderAttachment = !body.explicitChat && (autoExecution || body.desktopDeviceId)
    ? folderAttachmentIntent(body.message, body.attachmentIds.length) : undefined;
  if (folderAttachment) validateFolderAttachmentSelection(folderAttachment, body.attachmentIds);
  if (
    body.browserExecution &&
    (body.attachmentIds.length ||
      body.webSearch ||
      (voice && !voice.browserRequest))
  )
    fail(
      "BROWSER_INPUT",
      "浏览器任务请直接描述操作；附件和资料查询请切换回网站内",
      400,
    );
  if (body.attachmentIds.length && !folderAttachment && !body.explicitChat &&
      (body.desktopDeviceId && !autoExecution || autoExecution && classifyAssistantExecution(body.message).kind === "desktop"))
    fail("FOLDER_ATTACHMENT_TARGET", folderBatchAttachmentGuidance.format, 400);
  if (
    !autoExecution &&
    body.desktopDeviceId &&
    (body.webSearch ||
      (voice && !voice.desktopRequest))
  )
    fail(
      "DESKTOP_INPUT",
      "电脑任务请直接描述操作；附件和联网查询请切换回网站内",
      400,
    );
  const hasAttachments = body.attachmentIds.length > 0;
  if (body.webSearch && (hasAttachments || voice))
    fail("SEARCH_INPUT", "公开网页查询请单独发送文字问题", 400);
  const searchRequested =
    !voice &&
    !hasAttachments &&
    shouldSearchAssistantPublicWeb(body.message, {
      explicitSearch: body.webSearch,
    });
  const fingerprint = hash(JSON.stringify(body));
  await db.$executeRawUnsafe(
    "INSERT INTO public.personal_assistant_conversations(user_id) VALUES($1::bigint) ON CONFLICT DO NOTHING",
    c.actor.id,
  );
  const existing = (await one(
    db,
    "SELECT * FROM public.personal_assistant_conversations WHERE user_id=$1::bigint",
    c.actor.id,
  ))!;
  if (existing.request_id === body.requestId) {
    if (existing.request_hash !== fingerprint)
      fail("REQUEST_CONFLICT", "请勿重复使用不同内容的请求标识", 409);
    return readAssistant(c);
  }
  if (existing.state === "PENDING" && !expired(existing))
    fail("AI_BUSY", "助理正在回复，请稍候", 409);
  if (existing.version !== body.version)
    fail("VERSION_CONFLICT", "对话已在其他页面更新，请刷新后继续", 409);
  // 已放开小序每小时消息发送条数限制，避免高频工作会话被中断；request_count 仍保留用于统计。
  const folderNotes = desktopFolderNotesIntent(body.message) || looksLikeDesktopFolderNotes(body.message);
  const last: AssistantMessage | undefined = existing.messages.at(-1);
  const previousVersion = existing.version - (expired(existing) ? 1 : 2);
  const sameFailedTurn = !voice && (existing.state === "FAILED" || expired(existing)) &&
    last?.role === "user" && !last.source && last.text === body.message &&
    (last.attemptId ?? last.id) === existing.request_id &&
    hash(JSON.stringify({ ...body, requestId: existing.request_id, version: previousVersion })) === existing.request_hash;
  const direct =
    autoExecution && (!hasAttachments || !!folderAttachment) && !folderNotes && !folderAttachment?.relative
      ? await resolveAutomaticAssistantExecution(
          c,
          body.message,
          body.desktopDeviceId,
          body.nativeDesktopDeviceId,
          { inferExternalTargets: !searchRequested },
          body.attachmentIds.length,
        )
      : undefined;
  const explicitSurface = autoExecution
    ? undefined
    : body.browserExecution
      ? "browser"
      : body.desktopDeviceId
        ? "desktop"
        : undefined;
  const allowFollowup =
    (autoExecution || explicitSurface) &&
    (!hasAttachments || folderAttachment?.relative) &&
    !body.webSearch &&
    !searchRequested &&
    (folderNotes || folderAttachment?.relative || (direct?.kind ?? classifyAssistantExecution(body.message).kind) === "site") &&
    !parseVoiceCommand(body.message) &&
    !parseAssistantWebsiteRequest(body.message);
  const followup = allowFollowup
    ? await resolveAssistantFollowup(
        c,
        body.message,
        !voice || voice.sessionId
          ? folderNotes || folderAttachment?.relative ? folderSourceAnchor(sameFailedTurn ? existing.messages.slice(0, -1) : existing.messages, voice?.sessionId)
            : assistantFollowupAnchor(existing.messages, voice?.sessionId)
          : undefined,
        body.desktopDeviceId,
        explicitSurface,
        sameFailedTurn ? last.id : body.requestId,
      )
    : undefined;
  let execution: AutomaticAssistantExecution | undefined =
    followup?.kind === "semantic" ? undefined : (followup ?? direct);
  if (!followup && explicitSurface)
    execution =
      explicitSurface === "browser"
        ? { kind: "browser" }
        : { kind: "desktop", deviceId: body.desktopDeviceId! };
  let siteExecution =
    followup?.kind !== "semantic" && (!execution || execution.kind === "site");
  const websiteRequest =
    !voice && !body.explicitChat && siteExecution && !hasAttachments
      ? parseAssistantWebsiteRequest(body.message)
      : undefined;
  const siteCommand =
    !body.explicitChat && siteExecution && !hasAttachments
      ? parseVoiceCommand(body.message)
      : undefined;
  const command =
    body.webSearch && siteCommand?.kind === "sync" ? undefined : siteCommand;
  const publicSearch =
    searchRequested && siteExecution && !websiteRequest && !siteCommand;
  if (
    body.webOpenResult &&
    (!websiteRequest ||
      (!websiteRequest.destination &&
        ["opened", "requested", "embedded"].includes(body.webOpenResult)))
  )
    fail(
      "WEB_COMMAND_INVALID",
      "打开网页的结果与当前指令不符，请重新发送",
      400,
    );
  // Desktop and browser tasks use their own execution paths in both input modes.
  const usesChat = !publicSearch && siteExecution;
  let s = usesChat || publicSearch ? await settings() : undefined;
  const attachments = await ownedAgentFiles(c, body.attachmentIds);
  if (folderAttachment) validateFolderAttachmentFiles(folderAttachment, attachments.map(f => ({name:f.name,mime:f.mime,size:f.size})));
  let subscriptionOnly = false;
  async function prepareChat() {
    const isSuperAdmin = Boolean(c.actor.roleCodes?.includes("SUPER_ADMIN"));
    if (body.model?.startsWith("agentai/")) {
      fail(
        "AGENTAI_CHAT_DISABLED",
        "AgentAI 聊天模型已移除，请在模型管理中改选个人订阅主通道或手动指定模型",
        409,
      );
    }
    if (body.model?.startsWith("bailian/")) {
      fail(
        "BAILIAN_CHAT_DISABLED",
        "阿里云百炼聊天模型已停用，请在模型管理中改选个人订阅主通道或手动指定模型",
        409,
      );
    }
    const selection = await resolveChatModel(
      body.model,
      {
        vision: attachments.some((file) => /^(image|video)\//.test(file.mime)),
      },
      { allowAiHubMix: isSuperAdmin },
    );
    if (selection.model.provider === "subscription") {
      if (!(await subscriptionOnline())) {
        fail(
          "AI_NOT_READY",
          "个人订阅主通道当前离线（未自动切换至 AiHubMix）。请打开小序桌面端并登录 Codex / Antigravity 账号，或由超级管理员手动指定模型",
          503,
        );
      }
      subscriptionOnly = true;
      return { model: undefined, notice: "" };
    }
    if (selection.model.provider === "runware") await runwareConnection();
    else if (selection.model.provider === "agentai") await agentaiConnection();
    else if (selection.model.provider === "relay") {
      /* 中转站凭据将在执行阶段校验 */
    } else if (!ready(s))
      fail("AI_NOT_READY", "请管理员先启用并验证模型连接", 503);
    return selection;
  }
  let chatSelection = usesChat ? await prepareChat() : null;
  const selected = chatSelection?.model;
  if (attachments.reduce((sum, f) => sum + f.size, 0) > 80 * 1024 * 1024)
    fail("FILE_LIMIT", "本次附件合计超过80MB，请分次处理", 400);
  if (
    selected &&
    !selected.vision &&
    attachments.some((f) => f.mime.startsWith("image/"))
  )
    fail("VISION_REQUIRED", "所选能力不支持看图，请选择标有“识图”的能力", 400);
  // A failed reservation already contains the user's native file instruction. A new
  // HTTP attempt may resume it only with the same destination, attachment and mode
  // settings. Keep the task key even if the old queue commit lost its response.
  const folderPlan = execution?.kind === "desktop" && (folderAttachment?.plan ?? desktopFolderCompoundRequest(body.message)?.plan ?? desktopFolderCreationPlan(body.message));
  const retryDesktop = !voice && execution?.kind === "desktop" && !execution.localBrowser &&
    (folderNotes || folderPlan || folderAttachment?.relative || mentionsDesktopFileCopy(body.message)) && sameFailedTurn;
  const turnId = retryDesktop ? last.id : body.requestId;
  const supportsThreads = await hasAssistantThreadsSchema(db);
  const activeThreadId: string =
    (supportsThreads && existing.active_thread_id
      ? String(existing.active_thread_id)
      : undefined) || randomUUID();
  const baseMessages: AssistantMessage[] = await hydrateTeamMessages(
    c.actor.id,
    retryDesktop
      ? existing.messages.slice(-(MAX_THREAD_MESSAGES - 1), -1)
      : existing.messages.slice(-(MAX_THREAD_MESSAGES - 2)),
  );
  const messages: AssistantMessage[] = [
    ...baseMessages,
    {
      id: turnId,
      ...(retryDesktop ? { attemptId: body.requestId } : {}),
      role: "user",
      text: body.message,
      ...(voice ? { source: "voice" as const } : {}),
      ...(voice?.sessionId ? { voiceSessionId: voice.sessionId } : {}),
      createdAt: retryDesktop ? last.createdAt : new Date().toISOString(),
      ...(attachments.length
        ? { attachments: attachments.map(agentFileView) }
        : {}),
    },
  ];
  const preRolling = updateRollingConversationSummary(
    String(existing.summary || ""),
    Number(existing.summarized_count || 0),
    messages,
  );
  const reserved = supportsThreads
    ? await one(
        db,
        "UPDATE public.personal_assistant_conversations SET messages=$3::jsonb,active_thread_id=$7::uuid,summary=$8,summarized_count=$9,state='PENDING',request_id=$4::uuid,request_hash=$5,pending_since=now(),error_note='',version=version+1,request_count=CASE WHEN $6 THEN request_count WHEN rate_window<now()-interval '1 hour' THEN 1 ELSE request_count+1 END,rate_window=CASE WHEN NOT $6 AND rate_window<now()-interval '1 hour' THEN now() ELSE rate_window END,updated_at=now() WHERE user_id=$1::bigint AND version=$2 RETURNING *",
        c.actor.id,
        body.version,
        JSON.stringify(messages),
        body.requestId,
        fingerprint,
        !!voice,
        activeThreadId,
        preRolling.summary,
        preRolling.summarizedCount,
      )
    : await one(
        db,
        "UPDATE public.personal_assistant_conversations SET messages=$3::jsonb,state='PENDING',request_id=$4::uuid,request_hash=$5,pending_since=now(),error_note='',version=version+1,request_count=CASE WHEN $6 THEN request_count WHEN rate_window<now()-interval '1 hour' THEN 1 ELSE request_count+1 END,rate_window=CASE WHEN NOT $6 AND rate_window<now()-interval '1 hour' THEN now() ELSE rate_window END,updated_at=now() WHERE user_id=$1::bigint AND version=$2 RETURNING *",
        c.actor.id,
        body.version,
        JSON.stringify(messages),
        body.requestId,
        fingerprint,
        !!voice,
      );
  if (!reserved)
    fail("VERSION_CONFLICT", "对话已在其他页面更新，请刷新后继续", 409);
  const turnStartedAtMs = Date.now();
  setLiveAssistantProgress(c.actor.id, {
    startedAtMs: turnStartedAtMs,
    focus: publicSearch
      ? "正在检索公开网页资料并核验引用来源"
      : "正在解析对话意图与上下文",
    steps: [
      {
        title: "解析对话意图与上下文",
        status: "in_progress",
      },
      {
        title: publicSearch
          ? "检索公开网页来源并整理回答"
          : execution && execution.kind !== "site"
            ? "派发执行任务并生成回执"
            : "分析问题并推理生成回复",
        status: "pending",
      },
    ],
  });
  try {
    if (followup?.kind === "semantic") {
      // Only the successful optimistic reservation may consume an intent call.
      const intent = await resolveSemanticFollowup(
        c,
        body.message,
        followup.surface,
      );
      if (intent === "chat") {
        siteExecution = true;
        s = await settings();
        chatSelection = await prepareChat();
      } else {
        execution =
          intent === "type" ||
          (intent === "page" && followup.surface !== "desktop")
            ? followup.target
            : clarifyFollowup;
      }
    }
    // A semantic follow-up can resolve to a device that the client did not predict.
    if (execution?.kind === "desktop" && body.confirmedDesktopId !== undefined &&
        body.confirmedDesktopId !== execution.deviceId) {
      execution = {kind:"clarify",message:"请在工作模式中选择「协助操作」，再确认要使用的电脑。本次没有操作设备。"};
    }
    const desktopExecution =
      execution?.kind === "desktop" ? execution : undefined;
    const website = websiteRequest
      ? websiteRequest.destination
        ? { destination: websiteRequest.destination, text: "" }
        : await resolveAssistantWebsite(s!, selected!, websiteRequest.name)
      : undefined;
    const webCommand = website?.destination;
    const today = new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Shanghai",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date());
    const stored =
      !publicSearch && body.includePersonalContext && siteExecution
        ? await one(
            db,
            "SELECT config FROM public.personal_workspaces WHERE user_id=$1::bigint",
            c.actor.id,
          )
        : undefined;
    const memoryQuery = [
      body.message,
      ...messages
        .filter((item) => item.role === "user")
        .slice(-3, -1)
        .map((item) => item.text.slice(0, 120)),
    ]
      .filter(Boolean)
      .join(" ");
    const longTermMemory =
      !publicSearch && body.includeMemory && siteExecution
        ? await recallLongTermMemory(c, memoryQuery, {
            activeThreadId,
            includePersonalMemory: true,
          })
        : null;
    const memory = longTermMemory
      ? { entries: longTermMemory.personalMemories }
      : !publicSearch && body.includeMemory && siteExecution
        ? await readAssistantMemory(c)
        : null;
    const executionModel = autoExecution ? undefined : body.model;
    const desktopTask = desktopExecution
      ? await queueDesktopTask(
          c,
          {
            deviceId: desktopExecution.deviceId,
            requestId: turnId,
            instruction: body.message,
            ...(folderAttachment ? { attachmentIds: body.attachmentIds } : {}),
            model: folderNotes || folderAttachment || folderPlan || desktopFileCopyIntent(body.message) || desktopFileCopyIntent(body.message, "macos")
              ? undefined
              : executionModel,
            localBrowser: desktopExecution?.localBrowser,
            ...(body.desktopExecutionMode
              ? { executionMode: body.desktopExecutionMode }
              : {}),
          },
          desktopExecution.folderSource ? { folderSource: desktopExecution.folderSource } : desktopExecution.previousTaskId
            ? { previousTaskId: desktopExecution.previousTaskId }
            : undefined,
        )
      : null;
    let browserTask: Awaited<ReturnType<typeof queueBrowserTask>> | null = null;
    let sideBrowserFallbackUrl: string | undefined;
    if (execution?.kind === "browser") {
      try {
        browserTask = await queueBrowserTask(
          c,
          {
            requestId: body.requestId,
            instruction: body.message,
            model: executionModel,
          },
          execution.previousGoal,
        );
      } catch (err) {
        const errCode =
          err instanceof HttpException
            ? (err.getResponse() as { error?: { code?: string } })?.error?.code
            : undefined;
        // 工作台自动调度下，若云端独立浏览器已停用/未就绪，绝不抛出 503 红框报错，
        // 而是平滑降级为右侧浏览器打开 + 左侧联网模型推理回复。
        if (!body.browserExecution && autoExecution && errCode === "BROWSER_UNAVAILABLE") {
          sideBrowserFallbackUrl = extractBrowsingTargetUrl(body.message) || "";
          siteExecution = true;
          if (!s) s = await settings();
          if (!chatSelection) chatSelection = await prepareChat();
        } else {
          throw err;
        }
      }
    }
    let directReply =
      execution?.kind === "clarify" ? execution.message : undefined;
    let citations: { title: string; url: string }[] = [];
    if (website)
      directReply = webCommand
        ? assistantWebOpenText(webCommand, body.webOpenResult)
        : website.text;
    else if (browserTask)
      directReply =
        "浏览器任务已提交，小序会在服务端独立浏览器中执行。下方任务卡显示实际进度，需要登录或确认时会停下来提醒你。";
    else if (desktopTask)
      directReply = desktopTask.localBrowser
        ? "本机浏览器任务已提交。请在所选电脑的小序桌面端打开目标网页。下方任务卡会显示实际进度和接手提示。"
        : "电脑任务已提交，等待所选电脑执行。实际进度、暂停原因及继续操作会显示在下方任务卡中。";
    else if (publicSearch) {
      if (body.message.length > 500)
        fail("SEARCH_INPUT", "请将公开网页查询缩短至 500 字以内后重试", 400);
      if (!(await hasAnyReadyChatChannel()) && !ready(s))
        fail(
          "SEARCH_NOT_READY",
          "公开网页搜索尚未就绪，请管理员在 AI 模型管理中检查并验证搜索连接",
          503,
        );
      const found = await searchAgentWeb(
        s!,
        COMPASS_AI_MODEL,
        JSON.stringify({ query: body.message }),
        AbortSignal.timeout(90000),
        undefined,
        true,
      );
      directReply = found.text;
      citations = found.citations;
    }
    const answer =
      directReply !== undefined
        ? {
            text: directReply,
            schedules: [],
            tools: [],
            evidence: [],
            actions: [],
            memorySuggestions: [],
            responseModel: undefined,
            jobIds: [],
            citations,
          }
        : command
          ? await runAssistantVoiceCommand(
              c,
              command,
              body.requestId,
              voice?.signal || new AbortController().signal,
            )
          : await askAssistantModel(
              c,
              s!,
              messages,
              body.includePersonalContext
                ? assistantContext(stored?.config, today)
                : null,
              today,
              memory?.entries || null,
              body.includePersonalContext,
              {
                subscriptionOnly,
                model: body.model,
                imageModel: body.imageModel,
                attachmentIds: body.attachmentIds,
                requestId: body.requestId,
                autoExecution,
                explicitChat: body.explicitChat,
                startedAtMs: turnStartedAtMs,
                ...(preRolling.summary ? { conversationSummary: preRolling.summary } : {}),
                ...(longTermMemory ? { longTermMemory } : {}),
                ...(sideBrowserFallbackUrl !== undefined
                  ? { sideBrowserFallbackUrl }
                  : {}),
                ...(body.screenContext ? { screenContext: body.screenContext } : {}),
              },
            );
    const totalDurationMs = Math.max(1, Date.now() - turnStartedAtMs);
    const builtTrace: AssistantExecutionTrace =
      "trace" in answer && answer.trace
        ? answer.trace
        : sanitizeExecutionTrace({
            summary: publicSearch
              ? `已完成公开网页检索与来源核验`
              : desktopTask
                ? "已核对电脑连接并提交桌面任务"
                : browserTask
                  ? "已核对运行环境并提交独立浏览器任务"
                  : website
                    ? "已解析目标网站并准备打开指令"
                    : command
                      ? "已识别快捷指令并执行站内操作"
                      : "已完成意图解析与回复",
            durationMs: totalDurationMs,
            steps: [
              {
                title: "解析指令意图与执行范围",
                status: "done",
              },
              {
                title: publicSearch
                  ? `检索公开网页来源（命中 ${citations.length} 条引用）`
                  : desktopTask
                    ? "派发任务至已连接电脑"
                    : browserTask
                      ? "创建服务端独立浏览器任务"
                      : website
                        ? "核验并匹配目标站点地址"
                        : command
                          ? "执行工作台快捷操作指令"
                          : "整理补充说明与回复",
                status: "done",
                durationMs: totalDurationMs,
              },
            ],
          });
    const reply: AssistantMessage = {
      id: randomUUID(),
      role: "assistant",
      text: answer.text,
      ...(voice ? { source: "voice" as const } : {}),
      ...(voice?.sessionId ? { voiceSessionId: voice.sessionId } : {}),
      schedules: answer.schedules,
      tools: answer.tools,
      evidence: answer.evidence,
      actions: answer.actions,
      memorySuggestions: answer.memorySuggestions,
      trace: builtTrace,
      responseModel:
        typeof answer.responseModel === "string"
          ? answer.responseModel
          : command || directReply !== undefined
            ? undefined
            : COMPASS_AI_MODEL,
      notice:
        command || directReply !== undefined
          ? undefined
          : ("notice" in answer && typeof answer.notice === "string"
              ? answer.notice
              : "") ||
            chatSelection?.notice ||
            undefined,
      ...("jobIds" in answer
        ? { jobIds: answer.jobIds, citations: answer.citations }
        : {}),
      navigation: command?.kind === "navigate" ? command.toolId : undefined,
      webNavigation:
        webCommand ||
        (sideBrowserFallbackUrl
          ? {
              url: sideBrowserFallbackUrl,
              title: new URL(sideBrowserFallbackUrl).hostname,
            }
          : undefined),
      desktopTaskId: desktopTask?.id,
      browserTaskId: browserTask?.id,
      createdAt: new Date().toISOString(),
    };
    const finalMessages = [...messages, reply].slice(-MAX_THREAD_MESSAGES);
    const finalRolling = updateRollingConversationSummary(
      preRolling.summary,
      preRolling.summarizedCount,
      finalMessages,
    );
    await db.$transaction(async (tx) => {
      const saved = supportsThreads
        ? await one(
            tx,
            "UPDATE public.personal_assistant_conversations SET messages=$3::jsonb,summary=$4,summarized_count=$5,active_thread_id=$6::uuid,state='IDLE',error_note='',version=version+1,updated_at=now() WHERE user_id=$1::bigint AND request_id=$2::uuid AND state='PENDING' RETURNING user_id",
            c.actor.id,
            body.requestId,
            JSON.stringify(finalMessages),
            finalRolling.summary,
            finalRolling.summarizedCount,
            activeThreadId,
          )
        : await one(
            tx,
            "UPDATE public.personal_assistant_conversations SET messages=$3::jsonb,state='IDLE',error_note='',version=version+1,updated_at=now() WHERE user_id=$1::bigint AND request_id=$2::uuid AND state='PENDING' RETURNING user_id",
            c.actor.id,
            body.requestId,
            JSON.stringify(finalMessages),
          );
      if (!saved) return;
      if (supportsThreads) {
        await syncThreadRecord(tx, {
          userId: c.actor.id,
          threadId: activeThreadId,
          messages: finalMessages,
          summary: finalRolling.summary,
          summarizedCount: finalRolling.summarizedCount,
        });
      }
      for (const action of answer.actions)
        await tx.$executeRawUnsafe(
          "INSERT INTO public.personal_assistant_actions(id,user_id,kind,note) VALUES($1::uuid,$2::bigint,$3,$4) ON CONFLICT(id) DO NOTHING",
          action.id,
          c.actor.id,
          action.kind,
          action.note,
        );
    });
    if (body.includeMemory && siteExecution && !publicSearch) {
      await persistTurnDurableMemories(c.actor.id, body.message);
    }
  } catch (e) {
    const reason =
      e instanceof HttpException
        ? (e.getResponse() as { error?: { message?: string } }).error
            ?.message || "AI 服务暂不可用"
        : "AI 请求超时或连接失败，请重新发送；未自动重试";
    await db.$executeRawUnsafe(
      "UPDATE public.personal_assistant_conversations SET state='FAILED',error_note=$3,version=version+1,updated_at=now() WHERE user_id=$1::bigint AND request_id=$2::uuid AND state='PENDING'",
      c.actor.id,
      body.requestId,
      reason,
    );
  } finally {
    clearLiveAssistantProgress(c.actor.id);
  }
  return readAssistant(c);
}
export async function clearAssistant(c: Context, input: unknown) {
  requireAssistant(c);
  const { version } = parse(
    z.object({ version: z.number().int().min(0) }).strict(),
    input,
  );
  const supportsThreads = await hasAssistantThreadsSchema(db);
  await db.$transaction(async (tx) => {
    const row = supportsThreads
      ? await one(
          tx,
          "UPDATE public.personal_assistant_conversations SET messages='[]'::jsonb,summary='',summarized_count=0,active_thread_id=NULL,state='IDLE',error_note='',request_id=NULL,request_hash=NULL,version=version+1,updated_at=now() WHERE user_id=$1::bigint AND version=$2 AND (state<>'PENDING' OR pending_since<now()-interval '3 minutes') RETURNING *",
          c.actor.id,
          version,
        )
      : await one(
          tx,
          "UPDATE public.personal_assistant_conversations SET messages='[]'::jsonb,state='IDLE',error_note='',request_id=NULL,request_hash=NULL,version=version+1,updated_at=now() WHERE user_id=$1::bigint AND version=$2 AND (state<>'PENDING' OR pending_since<now()-interval '3 minutes') RETURNING *",
          c.actor.id,
          version,
        );
    if (!row)
      fail("VERSION_CONFLICT", "对话已更新或助理仍在回复，请刷新后重试", 409);
    await tx.$executeRawUnsafe(
      "UPDATE public.personal_assistant_actions SET status='CANCELED',note='对话已清空',updated_at=now() WHERE user_id=$1::bigint AND status IN ('PROPOSED','FAILED')",
      c.actor.id,
    );
  });
  return readAssistant(c);
}
