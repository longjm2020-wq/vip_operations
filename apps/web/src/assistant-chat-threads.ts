import type { AssistantMessage } from "../../../packages/contracts/src/personal-assistant.js";

export type SavedChatThread = {
  id: string;
  title: string;
  updatedAt: string;
  messages: AssistantMessage[];
};

const MAX_SAVED_THREADS = 40;
const storageKey = (userId: string) => `xuti:assistant-threads:${userId}`;

/** 从消息列表中提取第一条用户消息的首行文本作为会话标题。 */
export function deriveThreadTitle(messages: AssistantMessage[]): string {
  const source: string =
    messages.find((item) => item.role === "user" && item.text.trim())?.text ??
    messages.find((item) => item.text.trim())?.text ??
    "";
  const singleLine = source
    .split(/\r?\n/)
    .map((line: string) => line.trim())
    .find(Boolean);
  if (!singleLine) return "新对话";
  const compact = singleLine.replace(/\s+/g, " ");
  return compact.length > 28 ? `${compact.slice(0, 28)}…` : compact;
}

/** 将当前活跃会话的最新消息同步进历史会话列表并按时间倒序保留上限（按首条消息 ID 自动去重）。 */
export function upsertActiveThread(
  threads: SavedChatThread[],
  activeId: string,
  messages: AssistantMessage[],
  nowIso?: string,
): SavedChatThread[] {
  if (!messages.length) return threads;
  const firstMsgId = messages[0]?.id;
  const matchedExisting = threads.find(
    (item) =>
      item.id === activeId ||
      (Boolean(firstMsgId) && item.messages[0]?.id === firstMsgId),
  );
  const resolvedId = matchedExisting?.id || activeId;
  const lastAt =
    messages.at(-1)?.createdAt || nowIso || new Date().toISOString();
  const entry: SavedChatThread = {
    id: resolvedId,
    title: deriveThreadTitle(messages),
    updatedAt: lastAt,
    messages,
  };
  const rest = threads.filter((item) => item.id !== resolvedId);
  return [entry, ...rest]
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .slice(0, MAX_SAVED_THREADS);
}

/** 点击「新聊天」时将当前非空会话固化归档并分配全新的活跃会话标识。 */
export function archiveAndStartNewThread(
  threads: SavedChatThread[],
  activeId: string,
  messages: AssistantMessage[],
  nextId?: string,
): { nextActiveId: string; threads: SavedChatThread[] } {
  const archived = messages.length
    ? upsertActiveThread(threads, activeId, messages)
    : threads;
  const generatedId =
    nextId ||
    (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `thread-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
  return {
    nextActiveId: generatedId,
    threads: archived,
  };
}

/** 从历史会话列表中删除指定会话。 */
export function removeSavedThread(
  threads: SavedChatThread[],
  id: string,
): SavedChatThread[] {
  return threads.filter((item) => item.id !== id);
}

/** 按关键词过滤会话标题或消息正文。 */
export function filterSavedThreads(
  threads: SavedChatThread[],
  query: string,
): SavedChatThread[] {
  const q = query.trim().toLowerCase();
  if (!q) return threads;
  return threads.filter(
    (thread) =>
      thread.title.toLowerCase().includes(q) ||
      thread.messages.some((msg) => msg.text.toLowerCase().includes(q)),
  );
}

/** 从浏览器本地存储安全读取当前账号的历史会话。 */
export function loadSavedThreads(userId: string): SavedChatThread[] {
  if (!userId || typeof localStorage === "undefined") return [];
  try {
    const raw = localStorage.getItem(storageKey(userId));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (item): item is SavedChatThread =>
          Boolean(item) &&
          typeof item.id === "string" &&
          typeof item.title === "string" &&
          typeof item.updatedAt === "string" &&
          Array.isArray(item.messages),
      )
      .slice(0, MAX_SAVED_THREADS);
  } catch {
    return [];
  }
}

/** 判断当前账号是否已显式清空全部本地历史会话（区分首次使用与已删空）。 */
export function hasExplicitlyClearedThreads(userId: string): boolean {
  if (!userId || typeof localStorage === "undefined") return false;
  try {
    const raw = localStorage.getItem(storageKey(userId));
    if (raw === null) return false;
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) && parsed.length === 0;
  } catch {
    return false;
  }
}

/** 当本地历史会话已被清空且未处于查看旧会话或发送中时，屏蔽服务端残留旧消息以展示初始引导页。 */
export function shouldSuppressResidualServerMessages(params: {
  savedThreads: SavedChatThread[];
  explicitlyCleared: boolean;
  viewingThreadId: string | null;
  busy: boolean;
}): boolean {
  return (
    params.explicitlyCleared &&
    params.savedThreads.length === 0 &&
    !params.viewingThreadId &&
    !params.busy
  );
}

/** 将历史会话列表安全持久化至浏览器本地存储。 */
export function saveThreadsToStorage(
  userId: string,
  threads: SavedChatThread[],
): void {
  if (!userId || typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(
      storageKey(userId),
      JSON.stringify(threads.slice(0, MAX_SAVED_THREADS)),
    );
  } catch {
    // 忽略浏览器存储配额满或隐私模式写入限制。
  }
}
