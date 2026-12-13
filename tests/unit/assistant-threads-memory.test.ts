import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { installAiManagementSchema } from "../fixtures/ai-management-schema.js";
import type { Context } from "../../apps/api/src/core.js";
import type { Tx } from "../../packages/database/src/index.js";
import {
  assistantMemoryMaxEntries,
  type AssistantMessage,
} from "../../packages/contracts/src/personal-assistant.js";

const fixture = vi.hoisted(() => ({
  database: null as PGlite | null,
}));

vi.mock("../../packages/database/src/index.js", async (original) => {
  const exports =
    await original<typeof import("../../packages/database/src/index.js")>();
  const wrap = (connection: Pick<PGlite, "query">) => ({
    $queryRawUnsafe: async (sql: string, ...parameters: unknown[]) =>
      (await connection.query(sql, parameters)).rows,
    $executeRawUnsafe: async (sql: string, ...parameters: unknown[]) =>
      (await connection.query(sql, parameters)).affectedRows || 0,
  });
  return {
    ...exports,
    db: {
      $queryRawUnsafe: async (sql: string, ...parameters: unknown[]) =>
        (await fixture.database!.query(sql, parameters)).rows,
      $executeRawUnsafe: async (sql: string, ...parameters: unknown[]) =>
        (await fixture.database!.query(sql, parameters)).affectedRows || 0,
      $transaction: (work: (tx: Tx) => Promise<unknown>) =>
        fixture.database!.transaction((transaction) =>
          work(wrap(transaction) as unknown as Tx),
        ),
    },
  };
});

import { readAssistant } from "../../apps/api/src/modules/workspace/assistant.js";
import {
  isSensitiveMemoryText,
  readAssistantMemory,
  upsertAssistantMemoryEntries,
} from "../../apps/api/src/modules/workspace/assistant-memory.js";
import {
  activateAssistantThread,
  deleteAssistantThread,
  extractDurableMemoriesFromTurn,
  listAssistantThreads,
  MODEL_RECENT_WINDOW,
  recallLongTermMemory,
  startNewAssistantThread,
  syncThreadRecord,
  updateRollingConversationSummary,
} from "../../apps/api/src/modules/workspace/assistant-threads.js";
import {
  executeAssistantTool,
  type AssistantToolSession,
} from "../../apps/api/src/modules/workspace/assistant-tools.js";

const USER_ID = "1001";

function makeContext(userId = USER_ID): Context {
  return {
    actor: {
      id: userId,
      username: "loong",
      displayName: "测试运营",
      permissions: ["analytics.manage", "analytics.read"],
      roleCodes: ["OPERATOR"],
    },
    requestId: randomUUID(),
    ip: "127.0.0.1",
  } as unknown as Context;
}

function makeMessage(
  role: "user" | "assistant",
  text: string,
  offsetSec = 0,
): AssistantMessage {
  return {
    id: randomUUID(),
    role,
    text,
    createdAt: new Date(Date.UTC(2026, 11, 13, 8, 0, offsetSec)).toISOString(),
  };
}

describe("小序多会话上下文延续与长久记忆库", () => {
  beforeAll(async () => {
    const database = new PGlite();
    fixture.database = database;
    await database.exec(`
      CREATE TABLE public.users (
        id BIGINT PRIMARY KEY,
        username TEXT NOT NULL
      );
      INSERT INTO public.users(id, username) VALUES (1001, 'loong'), (1002, 'admin');

      CREATE TABLE public.compass_ai_settings (
        id INT PRIMARY KEY,
        enabled BOOLEAN NOT NULL DEFAULT false,
        api_key_encrypted TEXT,
        verified_at TIMESTAMPTZ,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
      );
      INSERT INTO public.compass_ai_settings(id, enabled) VALUES (1, false);

      CREATE TABLE public.personal_assistant_conversations (
        user_id BIGINT PRIMARY KEY REFERENCES public.users(id) ON DELETE CASCADE,
        messages JSONB NOT NULL DEFAULT '[]'::jsonb,
        state TEXT NOT NULL DEFAULT 'IDLE',
        error_note TEXT NOT NULL DEFAULT '',
        request_id UUID,
        request_hash TEXT,
        pending_since TIMESTAMPTZ,
        version INTEGER NOT NULL DEFAULT 1,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
      );

      CREATE TABLE public.personal_assistant_actions (
        id UUID PRIMARY KEY,
        user_id BIGINT NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
        status TEXT NOT NULL DEFAULT 'PROPOSED',
        note TEXT NOT NULL DEFAULT '',
        updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
      );

      CREATE TABLE public.personal_assistant_memories (
        user_id BIGINT PRIMARY KEY REFERENCES public.users(id) ON DELETE CASCADE,
        entries JSONB NOT NULL DEFAULT '[]'::jsonb,
        version INTEGER NOT NULL DEFAULT 1,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
      );

      CREATE TABLE public.assistant_knowledge_notes (
        id UUID NOT NULL,
        user_id BIGINT NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
        title TEXT NOT NULL,
        version INTEGER NOT NULL DEFAULT 1,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        PRIMARY KEY (user_id, id)
      );

      CREATE TABLE public.assistant_knowledge_sections (
        user_id BIGINT NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
        note_id UUID NOT NULL,
        ordinal INTEGER NOT NULL DEFAULT 0,
        heading TEXT NOT NULL DEFAULT '',
        excerpt TEXT NOT NULL,
        PRIMARY KEY (user_id, note_id, ordinal)
      );

      CREATE TABLE public.assistant_knowledge_user_grants (
        owner_user_id BIGINT NOT NULL,
        note_id UUID NOT NULL,
        grantee_user_id BIGINT NOT NULL,
        PRIMARY KEY (owner_user_id, note_id, grantee_user_id)
      );
    `);

    await installAiManagementSchema(database);

    const migration149 = await readFile(
      new URL(
        "../../packages/database/migrations/149_assistant_threads_and_long_term_memory.sql",
        import.meta.url,
      ),
      "utf8",
    );
    await database.exec(migration149);
  });

  afterAll(async () => {
    await fixture.database?.close();
    fixture.database = null;
  });

  beforeEach(async () => {
    await fixture.database!.exec(`
      TRUNCATE public.personal_assistant_threads,
               public.personal_assistant_conversations,
               public.personal_assistant_actions,
               public.personal_assistant_memories,
               public.assistant_knowledge_sections,
               public.assistant_knowledge_user_grants,
               public.assistant_knowledge_notes;
    `);
  });

  it("长对话超过近期窗口时自动增量生成滚动摘要且控制上限", () => {
    const shortList = Array.from({ length: MODEL_RECENT_WINDOW }, (_, idx) =>
      makeMessage(idx % 2 === 0 ? "user" : "assistant", `短消息-${idx}`, idx),
    );
    const unchanged = updateRollingConversationSummary("", 0, shortList);
    expect(unchanged.summary).toBe("");
    expect(unchanged.summarizedCount).toBe(0);

    const longList = Array.from({ length: MODEL_RECENT_WINDOW + 6 }, (_, idx) =>
      makeMessage(
        idx % 2 === 0 ? "user" : "assistant",
        `讨论唯品会冬季羽绒服折扣与款号 XFW-${idx}`,
        idx,
      ),
    );
    const firstRoll = updateRollingConversationSummary("", 0, longList);
    expect(firstRoll.summarizedCount).toBe(6);
    expect(firstRoll.summary).toContain("XFW-0");
    expect(firstRoll.summary).toContain("XFW-5");
    expect(firstRoll.summary).not.toContain(`XFW-${MODEL_RECENT_WINDOW + 5}`);

    const longerList = [
      ...longList,
      ...Array.from({ length: 6 }, (_, idx) =>
        makeMessage("user", `新增补充讨论-批次B-${idx}`, 100 + idx),
      ),
    ];
    const secondRoll = updateRollingConversationSummary(
      firstRoll.summary,
      firstRoll.summarizedCount,
      longerList,
    );
    expect(secondRoll.summarizedCount).toBe(12);
    expect(secondRoll.summary).toContain("XFW-11");
    expect(secondRoll.summary.length).toBeLessThanOrEqual(3000);
  });

  it("自动提炼用户明确长期偏好并拦截敏感凭证，支持去重与 80 条上限", async () => {
    const extracted = extractDurableMemoriesFromTurn(
      "请记住我每周五下午3点要复盘唯品会库存周转。以后回复尽量先给结论再列要点。",
    );
    expect(extracted.length).toBeGreaterThanOrEqual(1);
    expect(extracted.some((item) => item.content.includes("每周五下午3点"))).toBe(
      true,
    );

    const sensitive = extractDurableMemoriesFromTurn(
      "记住我的 API Key 是 sk-test-1234567890abcdef1234567890，密码是 Admin@2026",
    );
    expect(sensitive).toHaveLength(0);
    expect(isSensitiveMemoryText("token=abcdef123456")).toBe(true);

    const ctx = makeContext();
    const saved = await upsertAssistantMemoryEntries(USER_ID, [
      {
        title: "回复风格偏好",
        content: "以后回复优先给出结论，再列 3 条以内要点",
      },
      {
        title: "危险凭证",
        content: "密码：SuperSecret123456",
      },
    ]);
    expect(saved.saved).toHaveLength(1);
    expect(saved.skippedSensitive).toBe(1);
    expect(saved.saved[0]?.title).toBe("回复风格偏好");

    // 重复标题应覆盖而非新增
    const updated = await upsertAssistantMemoryEntries(USER_ID, [
      {
        title: "回复风格偏好",
        content: "以后回复先给结论，再用表格汇总数据",
      },
    ]);
    expect(updated.saved).toHaveLength(1);
    const afterUpdate = await readAssistantMemory(ctx);
    expect(afterUpdate.entries).toHaveLength(1);
    expect(afterUpdate.entries[0]?.content).toContain("表格汇总");

    // 批量写入超过上限时自动裁切至 assistantMemoryMaxEntries (80)
    const bulk = Array.from({ length: assistantMemoryMaxEntries + 10 }, (_, i) => ({
      title: `长期规则-${i}`,
      content: `唯品会运营规则说明编号 ${i}`,
    }));
    await upsertAssistantMemoryEntries(USER_ID, bulk);
    const afterBulk = await readAssistantMemory(ctx);
    expect(afterBulk.entries.length).toBe(assistantMemoryMaxEntries);
  });

  it("支持云端多会话归档、无缝激活延续上下文、旧本地对话迁移与同步删除", async () => {
    const ctx = makeContext();
    const threadA = randomUUID();
    const messagesA = [
      makeMessage("user", "帮我整理冬季羽绒服选款优先级", 1),
      makeMessage("assistant", "已按利润率与主推色梳理完 3 档优先级。", 2),
    ];

    // 模拟当前活跃会话处于会话 A
    await fixture.database!.query(
      `INSERT INTO public.personal_assistant_conversations
       (user_id, messages, summary, summarized_count, active_thread_id, version)
       VALUES ($1::bigint, $2::jsonb, $3, 0, $4::uuid, 1)`,
      [USER_ID, JSON.stringify(messagesA), "已确定冬季羽绒服 3 档优先级", threadA],
    );
    await syncThreadRecord(
      {
        $queryRawUnsafe: async (sql: string, ...p: unknown[]) =>
          (await fixture.database!.query(sql, p)).rows,
        $executeRawUnsafe: async (sql: string, ...p: unknown[]) =>
          (await fixture.database!.query(sql, p)).affectedRows || 0,
      } as unknown as Tx,
      {
        userId: USER_ID,
        threadId: threadA,
        messages: messagesA,
        summary: "已确定冬季羽绒服 3 档优先级",
        summarizedCount: 0,
      },
    );

    // 1. 点击「新聊天」：旧会话 A 归档保存，活跃会话清空并换新 threadId
    const newConv = await startNewAssistantThread(ctx, { version: 1 }, readAssistant);
    expect(newConv.messages).toHaveLength(0);
    expect(newConv.activeThreadId).toBeTruthy();
    expect(newConv.activeThreadId).not.toBe(threadA);
    const threadB = String(newConv.activeThreadId);

    // 模拟在新会话 B 聊了一轮
    const messagesB = [
      makeMessage("user", "帮我看一下聚水潭杭州总仓库存", 10),
      makeMessage("assistant", "杭州总仓目前在仓可用库存充足。", 11),
    ];
    await fixture.database!.query(
      `UPDATE public.personal_assistant_conversations
       SET messages=$2::jsonb, version=version+1
       WHERE user_id=$1::bigint`,
      [USER_ID, JSON.stringify(messagesB)],
    );

    // 2. 切回历史会话 A：会话 B 自动归档，活跃窗口恢复会话 A 的完整消息与摘要
    const reactivatedA = await activateAssistantThread(
      ctx,
      threadA,
      {},
      readAssistant,
    );
    expect(reactivatedA.activeThreadId).toBe(threadA);
    expect(reactivatedA.messages).toHaveLength(2);
    expect(reactivatedA.messages[0]?.text).toContain("冬季羽绒服选款优先级");
    expect(reactivatedA.summary).toBe("已确定冬季羽绒服 3 档优先级");

    const listed = await listAssistantThreads(ctx);
    expect(listed.activeThreadId).toBe(threadA);
    expect(listed.threads.map((item) => item.id)).toContain(threadA);
    expect(listed.threads.map((item) => item.id)).toContain(threadB);

    // 3. 平滑迁移老浏览器本地存储的旧会话到云端
    const legacyId = randomUUID();
    const migrated = await activateAssistantThread(
      ctx,
      legacyId,
      {
        title: "老版本本地对话",
        fallbackMessages: [
          makeMessage("user", "这是旧版本保存在浏览器里的历史问题", 20),
          makeMessage("assistant", "已记录旧版本答复。", 21),
        ],
      },
      readAssistant,
    );
    expect(migrated.activeThreadId).toBe(legacyId);
    expect(migrated.messages).toHaveLength(2);

    // 4. 删除当前活跃会话，云端列表移除且活跃窗口同步置空
    const afterDelete = await deleteAssistantThread(ctx, legacyId, readAssistant);
    expect(afterDelete.conversation.messages).toHaveLength(0);
    const listedAfterDelete = await listAssistantThreads(ctx);
    expect(listedAfterDelete.threads.map((item) => item.id)).not.toContain(
      legacyId,
    );
  });

  it("长久记忆库统一召回个人记忆、个人/授权知识库与过往历史对话摘要", async () => {
    const ctx = makeContext();
    // 1. 写入个人记忆
    await upsertAssistantMemoryEntries(USER_ID, [
      {
        title: "大促折扣底线",
        content: "唯品会羽绒服大促折扣不低于吊牌价 3.5 折",
      },
    ]);

    // 2. 写入个人知识库 + 管理员授权知识库
    const ownNoteId = randomUUID();
    const sharedNoteId = randomUUID();
    await fixture.database!.query(
      `INSERT INTO public.assistant_knowledge_notes(id, user_id, title, version)
       VALUES ($1::uuid, 1001, '唯品会羽绒服定价手册', 1),
              ($2::uuid, 1002, '公司仓储发货规范', 1)`,
      [ownNoteId, sharedNoteId],
    );
    await fixture.database!.query(
      `INSERT INTO public.assistant_knowledge_sections(user_id, note_id, ordinal, heading, excerpt)
       VALUES (1001, $1::uuid, 0, '折扣策略', '核心羽绒服爆款参加唯品会大促时需先核算毛利并锁死 3.5 折底线。'),
              (1002, $2::uuid, 0, '大促发货', '唯品会大促期间羽绒服优先从杭州总仓直发，48 小时内揽收。')`,
      [ownNoteId, sharedNoteId],
    );
    await fixture.database!.query(
      `INSERT INTO public.assistant_knowledge_user_grants(owner_user_id, note_id, grantee_user_id)
       VALUES (1002, $1::uuid, 1001)`,
      [sharedNoteId],
    );

    // 3. 写入两条历史对话（一条当前活跃应排除，一条历史会话应命中）
    const activeId = randomUUID();
    const pastId = randomUUID();
    await fixture.database!.query(
      `INSERT INTO public.personal_assistant_threads(id, user_id, title, summary, messages)
       VALUES ($1::uuid, 1001, '当前对话', '当前羽绒服讨论', '[]'::jsonb),
              ($2::uuid, 1001, '上周羽绒服折扣复盘', '上周已确认羽绒服大促折扣策略与杭州总仓备货节奏', '[]'::jsonb)`,
      [activeId, pastId],
    );

    const recalled = await recallLongTermMemory(
      ctx,
      "唯品会 羽绒服 大促折扣 杭州总仓",
      { activeThreadId: activeId, includePersonalMemory: true },
    );
    const mem = await readAssistantMemory(ctx);
    expect(mem.entries).toHaveLength(1);
    expect(recalled.personalMemories).toHaveLength(1);
    expect(recalled.knowledgeHits.length).toBeGreaterThanOrEqual(2);
    expect(
      recalled.knowledgeHits.some((hit) => hit.title === "唯品会羽绒服定价手册"),
    ).toBe(true);
    expect(
      recalled.knowledgeHits.some((hit) => hit.title === "公司仓储发货规范"),
    ).toBe(true);
    expect(
      recalled.relatedThreads.some((item) => item.threadId === pastId),
    ).toBe(true);
    expect(
      recalled.relatedThreads.some((item) => item.threadId === activeId),
    ).toBe(false);
  });

  it("小序工具 save_long_term_memory 与 search_long_term_memory 支持主动写入与跨源检索", async () => {
    const ctx = makeContext();
    const session: AssistantToolSession = {
      evidence: [],
      actions: [],
      memorySuggestions: [],
      citations: [],
    };

    const saved = (await executeAssistantTool(
      ctx,
      "save_long_term_memory",
      JSON.stringify({
        title: "周报格式约定",
        content: "每次输出运营周报先给核心 GMV 与库存周转，再列下周行动项",
      }),
      session,
      false,
    )) as { ok: boolean };
    expect(saved.ok).toBe(true);

    const blocked = (await executeAssistantTool(
      ctx,
      "save_long_term_memory",
      JSON.stringify({
        title: "登录口令",
        content: "后台密码是 TestPass#2026",
      }),
      session,
      false,
    )) as { ok: boolean };
    expect(blocked.ok).toBe(false);

    const searched = (await executeAssistantTool(
      ctx,
      "search_long_term_memory",
      JSON.stringify({ query: "周报格式 GMV" }),
      session,
      false,
    )) as {
      ok: boolean;
      personalMemories: Array<{ title: string; content: string }>;
    };
    expect(searched.ok).toBe(true);
    expect(
      searched.personalMemories.some((item) => item.title === "周报格式约定"),
    ).toBe(true);
    expect(session.evidence.length).toBeGreaterThanOrEqual(2);
  });
});
