import { describe, expect, test } from "vitest";
import type { AssistantMessage } from "../../packages/contracts/src/personal-assistant.js";
import {
  archiveAndStartNewThread,
  deriveThreadTitle,
  filterSavedThreads,
  removeSavedThread,
  shouldSuppressResidualServerMessages,
  upsertActiveThread,
  type SavedChatThread,
} from "../../apps/web/src/assistant-chat-threads.js";

function msg(
  id: string,
  role: "user" | "assistant",
  text: string,
  createdAt = "2026-12-05T10:00:00.000Z",
): AssistantMessage {
  return { id, role, text, createdAt };
}

describe("多轮聊天会话历史归档逻辑", () => {
  test("从首条用户消息首行提取干净标题并截断超长内容", () => {
    expect(deriveThreadTitle([])).toBe("新对话");
    expect(
      deriveThreadTitle([
        msg("1", "assistant", "欢迎使用"),
        msg("2", "user", "\n  同步 GitHub 最新代码  \n附带详细日志"),
      ]),
    ).toBe("同步 GitHub 最新代码");
    expect(
      deriveThreadTitle([
        msg(
          "3",
          "user",
          "这是一段超过二十八个字符长度的超长用户提问用于检验标题自动截断省略效果",
        ),
      ]),
    ).toBe("这是一段超过二十八个字符长度的超长用户提问用于检验标题自…");
  });

  test("upsertActiveThread 保持最新时间倒序且限制最多 40 条", () => {
    let threads: SavedChatThread[] = [];
    for (let i = 1; i <= 45; i++) {
      const iso = `2026-12-05T10:${String(i).padStart(2, "0")}:00.000Z`;
      threads = upsertActiveThread(threads, `t-${i}`, [
        msg(`m-${i}`, "user", `会话 ${i}`, iso),
      ]);
    }
    expect(threads).toHaveLength(40);
    expect(threads[0].id).toBe("t-45");
    expect(threads.at(-1)?.id).toBe("t-6");
  });

  test("archiveAndStartNewThread 归档当前非空对话并分配新 ID", () => {
    const { nextActiveId, threads } = archiveAndStartNewThread(
      [],
      "t-old",
      [msg("m1", "user", "查看分享链接内容", "2026-12-05T12:00:00.000Z")],
      "t-new",
    );
    expect(nextActiveId).toBe("t-new");
    expect(threads).toHaveLength(1);
    expect(threads[0].id).toBe("t-old");
    expect(threads[0].title).toBe("查看分享链接内容");
  });

  test("支持关键词过滤与单条删除", () => {
    const list: SavedChatThread[] = [
      {
        id: "a",
        title: "同步 GitHub 最新代码",
        updatedAt: "2026-12-05T12:00:00.000Z",
        messages: [msg("1", "user", "同步 GitHub 最新代码")],
      },
      {
        id: "b",
        title: "修复外接显示器无信号",
        updatedAt: "2026-12-05T11:00:00.000Z",
        messages: [msg("2", "user", "修复外接显示器无信号")],
      },
    ];
    expect(filterSavedThreads(list, "github").map((t) => t.id)).toEqual(["a"]);
    expect(removeSavedThread(list, "a").map((t) => t.id)).toEqual(["b"]);
  });

  test("刷新后首条消息一致时原地更新不产生重复会话，且清空后屏蔽残留旧消息", () => {
    const first = msg("m-same", "user", "算不算？", "2026-12-06T00:00:00.000Z");
    const reply = msg("m-reply", "assistant", "算了，那就不弄了。", "2026-12-06T00:00:05.000Z");
    const initial = upsertActiveThread([], "old-tab-id", [first]);
    const refreshed = upsertActiveThread(initial, "new-tab-id", [first, reply]);
    expect(refreshed).toHaveLength(1);
    expect(refreshed[0].id).toBe("old-tab-id");
    expect(refreshed[0].messages).toHaveLength(2);

    expect(
      shouldSuppressResidualServerMessages({
        savedThreads: [],
        explicitlyCleared: true,
        viewingThreadId: null,
        busy: false,
      }),
    ).toBe(true);
    expect(
      shouldSuppressResidualServerMessages({
        savedThreads: [],
        explicitlyCleared: true,
        viewingThreadId: null,
        busy: true,
      }),
    ).toBe(false);
  });
});
