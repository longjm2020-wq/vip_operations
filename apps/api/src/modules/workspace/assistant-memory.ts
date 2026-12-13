import { randomUUID } from "node:crypto";
import { db, one } from "../../../../../packages/database/src/index.js";
import {
  assistantMemoryEntrySchema,
  assistantMemoryMaxEntries,
  assistantMemorySaveSchema,
  canUsePersonalAssistant,
  type AssistantMemory,
  type AssistantMemoryEntry,
} from "../../../../../packages/contracts/src/personal-assistant.js";
import { command, fail, parse, type Context } from "../../core.js";

/** 过滤密码、密钥、令牌等敏感凭证，严禁写入个人长久记忆库。 */
const sensitiveMemoryPattern =
  /(?:密码|口令|密钥|私钥|令牌|cookie|secret|api[_\s-]?key|access[_\s-]?token|\btoken\s*[:=]\s*\S{6,}|bearer\s+[a-z0-9._-]{12,}|sk-[a-z0-9]{16,}|ghp_[a-z0-9]{20,})/i;

export function isSensitiveMemoryText(text: string): boolean {
  return sensitiveMemoryPattern.test(text);
}

export function requireAssistant(c: Context) {
  if (!canUsePersonalAssistant(c.actor))
    fail("FORBIDDEN", "当前账号没有 AI 助理使用权限", 403);
}
export async function readAssistantMemory(
  c: Context,
): Promise<AssistantMemory> {
  requireAssistant(c);
  const row = await one(
    db,
    "SELECT entries,version FROM public.personal_assistant_memories WHERE user_id=$1::bigint",
    c.actor.id,
  );
  return { entries: row?.entries || [], version: row?.version || 0 };
}
export async function saveAssistantMemory(c: Context, input: unknown) {
  requireAssistant(c);
  const body = parse(assistantMemorySaveSchema, input);
  // Personal content never enters shared audit logs. Ownership is always session-derived.
  return command(c, "assistant.memory.save", body, async (tx) => {
    await tx.$executeRawUnsafe(
      "SELECT pg_advisory_xact_lock(hashtextextended($1,0))",
      `assistant-memory:${c.actor.id}`,
    );
    const old = await one(
      tx,
      "SELECT version FROM public.personal_assistant_memories WHERE user_id=$1::bigint FOR UPDATE",
      c.actor.id,
    );
    if ((old?.version || 0) !== body.version)
      fail("VERSION_CONFLICT", "记忆已在其他页面更新，请刷新后重新编辑", 409);
    await tx.$executeRawUnsafe(
      `INSERT INTO public.personal_assistant_memories(user_id,entries,version) VALUES($1::bigint,$2::jsonb,1)
      ON CONFLICT(user_id) DO UPDATE SET entries=EXCLUDED.entries,version=personal_assistant_memories.version+1,updated_at=now()`,
      c.actor.id,
      JSON.stringify(body.entries),
    );
    return { version: body.version + 1, entries: body.entries };
  });
}

/** 安全合并写入单条或多条长久记忆（自动过滤敏感凭证、按标题/内容去重并遵守条目上限）。 */
export async function upsertAssistantMemoryEntries(
  userId: string,
  incoming: Array<{ title: string; content: string }>,
): Promise<{ saved: AssistantMemoryEntry[]; skippedSensitive: number }> {
  const sanitized: Array<{ title: string; content: string }> = [];
  let skippedSensitive = 0;
  for (const item of incoming) {
    const title = item.title.trim().slice(0, 40);
    const content = item.content.trim().slice(0, 500);
    if (!title || !content) continue;
    if (isSensitiveMemoryText(`${title} ${content}`)) {
      skippedSensitive++;
      continue;
    }
    sanitized.push({ title, content });
  }
  if (!sanitized.length) return { saved: [], skippedSensitive };
  const hasTable = await one(
    db,
    "SELECT to_regclass('public.personal_assistant_memories') IS NOT NULL AS ok",
  );
  if (hasTable?.ok !== true) return { saved: [], skippedSensitive };

  return db.$transaction(async (tx) => {
    await tx.$executeRawUnsafe(
      "SELECT pg_advisory_xact_lock(hashtextextended($1,0))",
      `assistant-memory:${userId}`,
    );
    const row = await one(
      tx,
      "SELECT entries FROM public.personal_assistant_memories WHERE user_id=$1::bigint FOR UPDATE",
      userId,
    );
    const existing: AssistantMemoryEntry[] = Array.isArray(row?.entries)
      ? (row.entries as AssistantMemoryEntry[])
      : [];
    const next = [...existing];
    const saved: AssistantMemoryEntry[] = [];
    let changed = false;
    for (const item of sanitized) {
      const normalizedContent = item.content.replace(/\s+/g, " ").toLowerCase();
      const duplicateByContent = next.find(
        (entry) =>
          entry.content.replace(/\s+/g, " ").toLowerCase() === normalizedContent,
      );
      if (duplicateByContent) continue;
      const sameTitleIndex = next.findIndex(
        (entry) => entry.title.trim().toLowerCase() === item.title.toLowerCase(),
      );
      if (sameTitleIndex >= 0) {
        const updated = parse(assistantMemoryEntrySchema, {
          id: next[sameTitleIndex].id,
          title: item.title,
          content: item.content,
        });
        next[sameTitleIndex] = updated;
        saved.push(updated);
        changed = true;
      } else {
        const created = parse(assistantMemoryEntrySchema, {
          id: randomUUID(),
          title: item.title,
          content: item.content,
        });
        next.push(created);
        saved.push(created);
        changed = true;
      }
    }
    if (!changed) return { saved: [], skippedSensitive };
    const trimmed = next.slice(-assistantMemoryMaxEntries);
    await tx.$executeRawUnsafe(
      `INSERT INTO public.personal_assistant_memories(user_id,entries,version) VALUES($1::bigint,$2::jsonb,1)
      ON CONFLICT(user_id) DO UPDATE SET entries=EXCLUDED.entries,version=personal_assistant_memories.version+1,updated_at=now()`,
      userId,
      JSON.stringify(trimmed),
    );
    return { saved, skippedSensitive };
  });
}
