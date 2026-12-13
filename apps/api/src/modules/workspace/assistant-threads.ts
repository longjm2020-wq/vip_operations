import { randomUUID } from "node:crypto";
import { z } from "zod";
import {
  db,
  one,
  rows,
  type Row,
  type Tx,
} from "../../../../../packages/database/src/index.js";
import type {
  AssistantMemoryEntry,
  AssistantMessage,
  AssistantThreadSummary,
} from "../../../../../packages/contracts/src/personal-assistant.js";
import type { KnowledgeHit } from "../../../../../packages/contracts/src/assistant-knowledge.js";
import { fail, parse, type Context } from "../../core.js";
import { searchUserKnowledge } from "./assistant-knowledge.js";
import {
  isSensitiveMemoryText,
  readAssistantMemory,
  requireAssistant,
  upsertAssistantMemoryEntries,
} from "./assistant-memory.js";
import { teamKnowledgeTerms } from "./team-knowledge.js";

/** 单条会话在云端最多保留的消息条数（支持长时间连续上下文对话）。 */
export const MAX_THREAD_MESSAGES = 120;
/** 每次模型推理直接注入的近期完整消息窗口条数。 */
export const MODEL_RECENT_WINDOW = 24;
const MAX_SUMMARY_CHARS = 3000;
const MAX_LISTED_THREADS = 60;

const threadIdSchema = z.string().uuid();
const fallbackMessageSchema = z.object({
  id: z.string().min(1).max(100),
  role: z.enum(["user", "assistant"]),
  text: z.string().max(16000),
  createdAt: z.string().min(1).max(64),
});
const activateThreadInputSchema = z
  .object({
    version: z.number().int().min(0).optional(),
    title: z.string().trim().max(80).optional(),
    fallbackMessages: z.array(fallbackMessageSchema).max(MAX_THREAD_MESSAGES).optional(),
  })
  .strict();

const newThreadInputSchema = z
  .object({
    version: z.number().int().min(0).optional(),
  })
  .strict();

/** 判断数据库是否已应用 149 多会话与摘要迁移（保障旧测试 schema 平滑兼容）。 */
export async function hasAssistantThreadsSchema(conn: Tx | typeof db = db): Promise<boolean> {
  const row = await one(
    conn,
    `SELECT to_regclass('public.personal_assistant_threads') IS NOT NULL
       AND EXISTS (
         SELECT 1 FROM information_schema.columns
         WHERE table_schema='public' AND table_name='personal_assistant_conversations' AND column_name='active_thread_id'
       ) AS ok`,
  );
  return row?.ok === true;
}

/** 从消息列表中提取简洁的会话标题。 */
export function deriveServerThreadTitle(messages: AssistantMessage[], fallback = "新对话"): string {
  const source =
    messages.find((item) => item.role === "user" && item.text.trim())?.text ??
    messages.find((item) => item.text.trim())?.text ??
    "";
  const firstLine = source
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find(Boolean);
  if (!firstLine) return fallback;
  const compact = firstLine.replace(/\s+/g, " ");
  return compact.length > 32 ? `${compact.slice(0, 32)}…` : compact;
}

function compactTurnSnippet(role: "user" | "assistant", text: string): string {
  const cleaned = text.replace(/\s+/g, " ").trim();
  if (!cleaned) return "";
  const limit = role === "user" ? 140 : 180;
  const body = cleaned.length > limit ? `${cleaned.slice(0, limit)}…` : cleaned;
  return `${role === "user" ? "用户" : "小序"}：${body}`;
}

/**
 * 为长对话维护滚动摘要：将滑出近期窗口的较早消息增量提炼进 summary，
 * 避免模型因窗口截断而遗忘开篇背景、目标约束和历史结论。
 */
export function updateRollingConversationSummary(
  existingSummary: string,
  alreadySummarizedCount: number,
  messages: AssistantMessage[],
  recentWindow = MODEL_RECENT_WINDOW,
): { summary: string; summarizedCount: number } {
  const overflowCount = Math.max(0, messages.length - recentWindow);
  if (overflowCount <= alreadySummarizedCount) {
    return {
      summary: existingSummary.trim(),
      summarizedCount: Math.max(0, alreadySummarizedCount),
    };
  }
  const newlyAged = messages.slice(alreadySummarizedCount, overflowCount);
  const additions = newlyAged
    .map((item) => compactTurnSnippet(item.role, item.text))
    .filter(Boolean);
  if (!additions.length) {
    return { summary: existingSummary.trim(), summarizedCount: overflowCount };
  }
  const merged = [existingSummary.trim(), ...additions].filter(Boolean).join("\n");
  const trimmed =
    merged.length > MAX_SUMMARY_CHARS
      ? `…（更早对话已精简）\n${merged.slice(-(MAX_SUMMARY_CHARS - 20))}`
      : merged;
  return { summary: trimmed, summarizedCount: overflowCount };
}

/** 为历史对话生成便于跨会话检索与展示的紧凑摘要。 */
export function buildThreadDigest(messages: AssistantMessage[], existingSummary = ""): string {
  if (existingSummary.trim()) return existingSummary.trim().slice(0, 1200);
  const snippets = messages
    .slice(0, 6)
    .map((item) => compactTurnSnippet(item.role, item.text))
    .filter(Boolean);
  return snippets.join("\n").slice(0, 1200);
}

/** 将当前活跃对话持久化同步到云端多会话档案表（事务内调用）。 */
export async function syncThreadRecord(
  tx: Tx,
  params: {
    userId: string;
    threadId: string;
    messages: AssistantMessage[];
    summary: string;
    summarizedCount: number;
    title?: string;
  },
): Promise<void> {
  if (!params.messages.length) return;
  if (!(await hasAssistantThreadsSchema(tx))) return;
  const trimmedMessages = params.messages.slice(-MAX_THREAD_MESSAGES);
  const title = params.title?.trim() || deriveServerThreadTitle(trimmedMessages);
  const effectiveSummary =
    params.summary.trim() || buildThreadDigest(trimmedMessages);
  await tx.$executeRawUnsafe(
    `INSERT INTO public.personal_assistant_threads(id,user_id,title,summary,summarized_count,messages,updated_at)
     VALUES($1::uuid,$2::bigint,$3,$4,$5,$6::jsonb,now())
     ON CONFLICT(user_id,id) DO UPDATE SET
       title=EXCLUDED.title,
       summary=EXCLUDED.summary,
       summarized_count=EXCLUDED.summarized_count,
       messages=EXCLUDED.messages,
       updated_at=now()`,
    params.threadId,
    params.userId,
    title,
    effectiveSummary,
    Math.max(0, params.summarizedCount),
    JSON.stringify(trimmedMessages),
  );
}

/** 从本轮对话中自动提炼用户明确表达的长期偏好、工作规则或固定业务背景。 */
export function extractDurableMemoriesFromTurn(
  userMessage: string,
): Array<{ title: string; content: string }> {
  const text = userMessage.trim();
  if (!text || text.length < 6 || text.length > 800) return [];
  if (isSensitiveMemoryText(text)) return [];
  const patterns: Array<{ regex: RegExp; title: string }> = [
    {
      regex: /(?:请记住|帮我记住|帮我记一下|记住一点|记住一下|存到记忆库|写入记忆库|长期记住)[：:，,\s]*(.+)/,
      title: "用户明确嘱托记忆",
    },
    {
      regex: /(?:以后都|之后都|今后都|默认按|统一按|回复风格(?:要|用|偏好)|我的习惯是|我偏好)[：:，,\s]*(.+)/,
      title: "长期工作与回复偏好",
    },
    {
      regex: /(?:我们公司|我们品牌|我们主营|我的角色是|我负责)[：:，,\s]*(.+)/,
      title: "业务与角色背景",
    },
  ];
  const results: Array<{ title: string; content: string }> = [];
  for (const { regex, title } of patterns) {
    const match = text.match(regex);
    if (!match) continue;
    const content = (match[0] || match[1] || "").trim().slice(0, 480);
    if (content.length >= 6 && !isSensitiveMemoryText(content)) {
      results.push({ title, content });
      break;
    }
  }
  return results;
}

/** 异步安全沉淀本轮产生的长期记忆（失败不影响主回复流程）。 */
export async function persistTurnDurableMemories(
  userId: string,
  userMessage: string,
): Promise<void> {
  const candidates = extractDurableMemoriesFromTurn(userMessage);
  if (!candidates.length) return;
  try {
    await upsertAssistantMemoryEntries(userId, candidates);
  } catch {
    // 记忆沉淀失败不阻塞正常对话返回。
  }
}

export type RecalledThreadMemory = {
  threadId: string;
  title: string;
  updatedAt: string;
  summary: string;
  matchedExcerpts: string[];
};

export type LongTermMemoryContext = {
  personalMemories: AssistantMemoryEntry[];
  knowledgeHits: KnowledgeHit[];
  relatedThreads: RecalledThreadMemory[];
};

/** 跨历史会话检索与当前问题相关的过往对话摘要与片段（排除当前活跃会话）。 */
export async function searchPastThreads(
  userId: string,
  query: string,
  options?: { excludeThreadId?: string | null; limit?: number },
): Promise<RecalledThreadMemory[]> {
  if (!(await hasAssistantThreadsSchema(db))) return [];
  const limit = Math.max(1, Math.min(6, Math.trunc(options?.limit ?? 4)));
  const candidates = await rows(
    db,
    `SELECT id::text AS id,title,summary,messages,updated_at
     FROM public.personal_assistant_threads
     WHERE user_id=$1::bigint AND ($2::uuid IS NULL OR id<>$2::uuid)
     ORDER BY updated_at DESC LIMIT 30`,
    userId,
    options?.excludeThreadId || null,
  );
  if (!candidates.length) return [];
  const terms = teamKnowledgeTerms(query);
  const scored = candidates.map((row: Row) => {
    const messages: AssistantMessage[] = Array.isArray(row.messages) ? row.messages : [];
    const title = String(row.title || "历史对话");
    const summary = String(row.summary || "").trim() || buildThreadDigest(messages);
    let score = 0;
    const matchedExcerpts: string[] = [];
    if (terms.length) {
      const lowerTitle = title.toLowerCase();
      const lowerSummary = summary.toLowerCase();
      for (const term of terms) {
        const weight = Math.min(term.length, 4);
        if (lowerTitle.includes(term)) score += weight * 5;
        if (lowerSummary.includes(term)) score += weight * 3;
      }
      for (const msg of messages) {
        const text = String(msg.text || "");
        const lowerText = text.toLowerCase();
        let msgScore = 0;
        for (const term of terms) {
          if (lowerText.includes(term)) msgScore += Math.min(term.length, 4) * 2;
        }
        if (msgScore > 0) {
          score += msgScore;
          if (matchedExcerpts.length < 2) {
            matchedExcerpts.push(compactTurnSnippet(msg.role, text));
          }
        }
      }
    }
    return {
      score,
      item: {
        threadId: String(row.id),
        title,
        updatedAt: new Date(row.updated_at).toISOString(),
        summary: summary.slice(0, 600),
        matchedExcerpts,
      } satisfies RecalledThreadMemory,
    };
  });

  const hits = scored
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score || b.item.updatedAt.localeCompare(a.item.updatedAt))
    .slice(0, limit)
    .map((entry) => entry.item);
  if (hits.length) return hits;

  // 未命中具体关键词时，仍提供最近 3 个历史对话的摘要索引，保障跨会话背景延续。
  return scored.slice(0, Math.min(3, limit)).map((entry) => entry.item);
}

/** 统一召回长久记忆库（个人记忆 + 个人/授权知识库 + 跨会话历史摘要）。 */
export async function recallLongTermMemory(
  c: Context,
  query: string,
  options?: { activeThreadId?: string | null; includePersonalMemory?: boolean },
): Promise<LongTermMemoryContext> {
  const [memory, knowledgeHits, relatedThreads] = await Promise.all([
    options?.includePersonalMemory !== false
      ? readAssistantMemory(c).catch(() => ({ entries: [], version: 0 }))
      : Promise.resolve({ entries: [], version: 0 }),
    searchUserKnowledge(c.actor.id, query, { limit: 5 }).catch(() => []),
    searchPastThreads(c.actor.id, query, {
      excludeThreadId: options?.activeThreadId,
      limit: 4,
    }).catch(() => []),
  ]);
  return {
    personalMemories: memory.entries,
    knowledgeHits,
    relatedThreads,
  };
}

/** 列出当前账号所有云端持久化历史对话。 */
export async function listAssistantThreads(c: Context): Promise<{
  activeThreadId: string | null;
  threads: AssistantThreadSummary[];
}> {
  requireAssistant(c);
  if (!(await hasAssistantThreadsSchema(db))) {
    return { activeThreadId: null, threads: [] };
  }
  const [conv, list] = await Promise.all([
    one(
      db,
      "SELECT active_thread_id::text AS active_thread_id,messages,summary,updated_at FROM public.personal_assistant_conversations WHERE user_id=$1::bigint",
      c.actor.id,
    ),
    rows(
      db,
      `SELECT id::text AS id,title,summary,jsonb_array_length(messages)::int AS message_count,updated_at
       FROM public.personal_assistant_threads
       WHERE user_id=$1::bigint
       ORDER BY updated_at DESC
       LIMIT $2::int`,
      c.actor.id,
      MAX_LISTED_THREADS,
    ),
  ]);
  const threads: AssistantThreadSummary[] = list.map((row: Row) => ({
    id: String(row.id),
    title: String(row.title || "新对话"),
    summary: String(row.summary || ""),
    messageCount: Number(row.message_count || 0),
    updatedAt: new Date(row.updated_at).toISOString(),
  }));
  // 兼容存量：若当前活跃会话有消息但尚未落入 threads 表，主动补齐展示。
  const activeMessages: AssistantMessage[] = Array.isArray(conv?.messages)
    ? conv.messages
    : [];
  const activeId: string | null = conv?.active_thread_id || null;
  if (
    activeMessages.length > 0 &&
    (!activeId || !threads.some((item) => item.id === activeId))
  ) {
    const ensuredId = activeId || randomUUID();
    await db.$transaction(async (tx) => {
      await syncThreadRecord(tx, {
        userId: c.actor.id,
        threadId: ensuredId,
        messages: activeMessages,
        summary: String(conv?.summary || ""),
        summarizedCount: 0,
      });
      await tx.$executeRawUnsafe(
        "UPDATE public.personal_assistant_conversations SET active_thread_id=$2::uuid WHERE user_id=$1::bigint AND active_thread_id IS NULL",
        c.actor.id,
        ensuredId,
      );
    });
    threads.unshift({
      id: ensuredId,
      title: deriveServerThreadTitle(activeMessages),
      summary: String(conv?.summary || buildThreadDigest(activeMessages)),
      messageCount: activeMessages.length,
      updatedAt: conv?.updated_at
        ? new Date(conv.updated_at).toISOString()
        : new Date().toISOString(),
    });
    return { activeThreadId: ensuredId, threads: threads.slice(0, MAX_LISTED_THREADS) };
  }
  return { activeThreadId: activeId, threads };
}

/** 归档当前非空会话并开启全新云端对话（不丢弃旧对话上下文）。 */
export async function startNewAssistantThread(
  c: Context,
  input: unknown,
  readConversation: (c: Context) => Promise<Row>,
) {
  requireAssistant(c);
  const body = parse(newThreadInputSchema, input ?? {});
  const nextThreadId = randomUUID();
  const supportsThreads = await hasAssistantThreadsSchema(db);
  await db.$transaction(async (tx) => {
    await tx.$executeRawUnsafe(
      "INSERT INTO public.personal_assistant_conversations(user_id) VALUES($1::bigint) ON CONFLICT DO NOTHING",
      c.actor.id,
    );
    const current = (await one(
      tx,
      "SELECT * FROM public.personal_assistant_conversations WHERE user_id=$1::bigint FOR UPDATE",
      c.actor.id,
    ))!;
    if (
      current.state === "PENDING" &&
      Date.now() - new Date(current.pending_since).getTime() <= 180000
    ) {
      fail("AI_BUSY", "助理正在回复，请稍候再新建对话", 409);
    }
    if (body.version !== undefined && current.version !== body.version) {
      fail("VERSION_CONFLICT", "对话已在其他页面更新，请刷新后重试", 409);
    }
    const existingMessages: AssistantMessage[] = Array.isArray(current.messages)
      ? current.messages
      : [];
    if (supportsThreads && existingMessages.length > 0) {
      const archiveId = current.active_thread_id || randomUUID();
      await syncThreadRecord(tx, {
        userId: c.actor.id,
        threadId: archiveId,
        messages: existingMessages,
        summary: String(current.summary || ""),
        summarizedCount: Number(current.summarized_count || 0),
      });
    }
    if (supportsThreads) {
      await tx.$executeRawUnsafe(
        `UPDATE public.personal_assistant_conversations
         SET messages='[]'::jsonb,summary='',summarized_count=0,active_thread_id=$2::uuid,
             state='IDLE',error_note='',request_id=NULL,request_hash=NULL,version=version+1,updated_at=now()
         WHERE user_id=$1::bigint`,
        c.actor.id,
        nextThreadId,
      );
    } else {
      await tx.$executeRawUnsafe(
        `UPDATE public.personal_assistant_conversations
         SET messages='[]'::jsonb,state='IDLE',error_note='',request_id=NULL,request_hash=NULL,version=version+1,updated_at=now()
         WHERE user_id=$1::bigint`,
        c.actor.id,
      );
    }
    await tx.$executeRawUnsafe(
      "UPDATE public.personal_assistant_actions SET status='CANCELED',note='已切换新对话',updated_at=now() WHERE user_id=$1::bigint AND status IN ('PROPOSED','FAILED')",
      c.actor.id,
    );
  });
  return readConversation(c);
}

/** 激活指定历史对话为服务端当前活跃对话，使后续发言 100% 延续该对话完整上下文。 */
export async function activateAssistantThread(
  c: Context,
  rawThreadId: string,
  input: unknown,
  readConversation: (c: Context) => Promise<Row>,
) {
  requireAssistant(c);
  const targetId = parse(threadIdSchema, rawThreadId);
  const body = parse(activateThreadInputSchema, input ?? {});
  if (!(await hasAssistantThreadsSchema(db))) {
    return readConversation(c);
  }
  await db.$transaction(async (tx) => {
    await tx.$executeRawUnsafe(
      "INSERT INTO public.personal_assistant_conversations(user_id) VALUES($1::bigint) ON CONFLICT DO NOTHING",
      c.actor.id,
    );
    const current = (await one(
      tx,
      "SELECT * FROM public.personal_assistant_conversations WHERE user_id=$1::bigint FOR UPDATE",
      c.actor.id,
    ))!;
    if (
      current.state === "PENDING" &&
      Date.now() - new Date(current.pending_since).getTime() <= 180000
    ) {
      fail("AI_BUSY", "助理正在回复，请稍候再切换对话", 409);
    }
    if (body.version !== undefined && current.version !== body.version) {
      fail("VERSION_CONFLICT", "对话已在其他页面更新，请刷新后重试", 409);
    }
    const currentMessages: AssistantMessage[] = Array.isArray(current.messages)
      ? current.messages
      : [];
    // 若当前活跃会话已有内容且不是目标会话，先归档保存，绝不丢失上下文。
    if (currentMessages.length > 0 && current.active_thread_id !== targetId) {
      await syncThreadRecord(tx, {
        userId: c.actor.id,
        threadId: current.active_thread_id || randomUUID(),
        messages: currentMessages,
        summary: String(current.summary || ""),
        summarizedCount: Number(current.summarized_count || 0),
      });
    }
    let target = await one(
      tx,
      "SELECT * FROM public.personal_assistant_threads WHERE user_id=$1::bigint AND id=$2::uuid FOR UPDATE",
      c.actor.id,
      targetId,
    );
    // 平滑迁移老浏览器 localStorage 里的历史对话至云端，确保旧会话也能无缝延续。
    if (!target && body.fallbackMessages?.length) {
      const migrated: AssistantMessage[] = body.fallbackMessages.map((msg) => ({
        id: msg.id,
        role: msg.role,
        text: msg.text,
        createdAt: msg.createdAt,
      }));
      const rolled = updateRollingConversationSummary("", 0, migrated);
      await syncThreadRecord(tx, {
        userId: c.actor.id,
        threadId: targetId,
        title: body.title,
        messages: migrated,
        summary: rolled.summary,
        summarizedCount: rolled.summarizedCount,
      });
      target = await one(
        tx,
        "SELECT * FROM public.personal_assistant_threads WHERE user_id=$1::bigint AND id=$2::uuid",
        c.actor.id,
        targetId,
      );
    }
    if (!target) {
      fail("NOT_FOUND", "历史对话不存在或已被删除", 404);
    }
    const restoredMessages: AssistantMessage[] = Array.isArray(target!.messages)
      ? (target!.messages as AssistantMessage[]).slice(-MAX_THREAD_MESSAGES)
      : [];
    await tx.$executeRawUnsafe(
      `UPDATE public.personal_assistant_conversations
       SET messages=$2::jsonb,summary=$3,summarized_count=$4,active_thread_id=$5::uuid,
           state='IDLE',error_note='',request_id=NULL,request_hash=NULL,version=version+1,updated_at=now()
       WHERE user_id=$1::bigint`,
      c.actor.id,
      JSON.stringify(restoredMessages),
      String(target!.summary || ""),
      Number(target!.summarized_count || 0),
      targetId,
    );
  });
  return readConversation(c);
}

/** 删除指定云端历史对话（若为当前活跃会话则同步清空活跃窗口）。 */
export async function deleteAssistantThread(
  c: Context,
  rawThreadId: string,
  readConversation: (c: Context) => Promise<Row>,
) {
  requireAssistant(c);
  const targetId = parse(threadIdSchema, rawThreadId);
  if (!(await hasAssistantThreadsSchema(db))) {
    return { deleted: true, conversation: await readConversation(c) };
  }
  await db.$transaction(async (tx) => {
    await tx.$executeRawUnsafe(
      "DELETE FROM public.personal_assistant_threads WHERE user_id=$1::bigint AND id=$2::uuid",
      c.actor.id,
      targetId,
    );
    const current = await one(
      tx,
      "SELECT active_thread_id,state,pending_since FROM public.personal_assistant_conversations WHERE user_id=$1::bigint FOR UPDATE",
      c.actor.id,
    );
    if (
      current?.active_thread_id === targetId &&
      !(
        current.state === "PENDING" &&
        Date.now() - new Date(current.pending_since).getTime() <= 180000
      )
    ) {
      await tx.$executeRawUnsafe(
        `UPDATE public.personal_assistant_conversations
         SET messages='[]'::jsonb,summary='',summarized_count=0,active_thread_id=NULL,
             state='IDLE',error_note='',request_id=NULL,request_hash=NULL,version=version+1,updated_at=now()
         WHERE user_id=$1::bigint`,
        c.actor.id,
      );
    }
  });
  return { deleted: true, conversation: await readConversation(c) };
}
