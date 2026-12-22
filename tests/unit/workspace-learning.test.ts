import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { readFile } from "node:fs/promises";
import type { Context } from "../../apps/api/src/core.js";
import type { Tx } from "../../packages/database/src/index.js";

const f = vi.hoisted(() => ({
  db: null as PGlite | null,
  sourceMode: "ok",
  call: vi.fn(),
}));
vi.mock("../../packages/database/src/index.js", async (original) => {
  const real =
    await original<typeof import("../../packages/database/src/index.js")>();
  const wrap = (c: Pick<PGlite, "query">) => ({
    $queryRawUnsafe: async (sql: string, ...p: unknown[]) =>
      (await c.query(sql, p)).rows,
    $executeRawUnsafe: async (sql: string, ...p: unknown[]) =>
      (await c.query(sql, p)).affectedRows || 0,
  });
  return {
    ...real,
    db: {
      $queryRawUnsafe: (sql: string, ...p: unknown[]) =>
        wrap(f.db!).$queryRawUnsafe(sql, ...p),
      $executeRawUnsafe: (sql: string, ...p: unknown[]) =>
        wrap(f.db!).$executeRawUnsafe(sql, ...p),
      $transaction: (fn: (tx: Tx) => Promise<unknown>) =>
        f.db!.transaction((tx) => fn(wrap(tx) as unknown as Tx)),
    },
  };
});
vi.mock("../../apps/api/src/modules/auth/service.js", () => ({
  activeActor: async (id: string) => actor(id).actor,
}));
vi.mock("../../apps/api/src/modules/workspace/agent-search.js", () => ({
  searchPublicWebSnippets: async () => [],
}));
vi.mock(
  "../../apps/api/src/modules/workspace/assistant-url-context.js",
  () => ({
    fetchUrlContext: async (url: string) => {
      if (f.sourceMode === "missing" && url.includes("w3.org"))
        throw Error("unavailable");
      return {
        url,
        title: "Test source",
        content: (
          "Design hierarchy supports clear visual structure. " +
          "Color contrast makes text legible to readers. "
        ).repeat(8),
      };
    },
  }),
);
vi.mock("../../apps/api/src/modules/workspace/agent-models.js", () => ({
  resolveAgentModel: async () => ({ provider: "subscription" }),
}));
vi.mock("../../apps/api/src/ai-quota-router.js", () => ({
  executeChatWithQuotaFallback: f.call,
}));

import {
  configureWorkspaceLearning,
  queueWorkspaceLearning,
  readWorkspaceLearning,
  controlWorkspaceLearningCard,
  runWorkspaceLearningPass,
  recallWorkspaceLearning,
  validateLearningCard,
  learningSourceHost,
} from "../../apps/api/src/modules/workspace/workspace-learning.js";

const actor = (id = "7"): Context => ({
  actor: {
    id,
    username: "test",
    displayName: "Test",
    permissions: ["analytics.read", "analytics.manage"],
  },
  requestId: "test",
});
const result = {
  title: "视觉信息层级与对比",
  insight: "通过视觉层级和对比帮助读者快速发现重要信息。",
  practice: "先设定重要信息的字体尺寸与颜色，然后检查文本对比度和阅读顺序。",
  caveat: "需兼顾具体使用环境与真实读者。",
  keywords: ["设计", "视觉", "对比"],
  evidence: [
    { sourceId: 1, quote: "Design hierarchy supports clear visual structure." },
    { sourceId: 2, quote: "Color contrast makes text legible to readers." },
  ],
};
beforeAll(async () => {
  f.db = new PGlite();
  await f.db.exec(
    "CREATE TABLE public.users(id bigint PRIMARY KEY); INSERT INTO public.users VALUES(7),(8);",
  );
  await f.db.exec(
    await readFile(
      "packages/database/migrations/168_workspace_learning.sql",
      "utf8",
    ),
  );
}, 30_000);
beforeEach(async () => {
  await f.db!.exec(
    "TRUNCATE public.assistant_learning_runs,public.assistant_learning_settings",
  );
  f.sourceMode = "ok";
  f.call.mockReset();
  f.call.mockImplementation(async (opts) => {
    const payload = {
      choices: [{ message: { content: JSON.stringify(result) } }],
    };
    expect(opts.feature).toBe("assistant_learning");
    if (!opts.validateResponse(payload)) throw Error("invalid");
    return { payload, candidate: { label: "Test model" } };
  });
});
afterAll(async () => {
  await f.db?.close();
});

it("queues once, learns from two independent sources, recalls only for the owner and relevant tasks, and supports revocation", async () => {
  expect((await readWorkspaceLearning(actor())).enabled).toBe(false);
  expect((await queueWorkspaceLearning(actor())).pending).toBe(true);
  await queueWorkspaceLearning(actor());
  await runWorkspaceLearningPass();
  await runWorkspaceLearningPass();
  expect(f.call).toHaveBeenCalledTimes(1);
  const state = await readWorkspaceLearning(actor());
  expect(state.runs[0]).toMatchObject({
    status: "LEARNED",
    active: true,
    domain: "aesthetics",
  });
  expect(state.coverage.aesthetics).toBe(1);
  const refs = await recallWorkspaceLearning("7", "优化海报视觉设计");
  expect(refs[0].title).toBe(result.title);
  expect(await recallWorkspaceLearning("8", "视觉设计")).toEqual([]);
  expect(await recallWorkspaceLearning("7", "你好")).toEqual([]);
  await controlWorkspaceLearningCard(actor(), state.runs[0].id, {
    active: false,
  });
  expect(await recallWorkspaceLearning("7", "视觉设计")).toEqual([]);
  await expect(
    controlWorkspaceLearningCard(actor("8"), state.runs[0].id, {
      active: true,
    }),
  ).rejects.toThrow();
});
it("does not call a model or archive knowledge when only one source is available", async () => {
  f.sourceMode = "missing";
  await configureWorkspaceLearning(actor(), {
    enabled: true,
    intervalHours: 6,
  });
  await runWorkspaceLearningPass();
  const state = await readWorkspaceLearning(actor());
  expect(state.runs[0]).toMatchObject({ status: "FAILED", active: false });
  expect(state.nextDomain).toBe("work");
  expect(f.call).not.toHaveBeenCalled();
  expect(state.nextRunAt).toBeTruthy();
  await configureWorkspaceLearning(actor(), {
    enabled: false,
    intervalHours: 6,
  });
  expect((await readWorkspaceLearning(actor())).nextRunAt).toBeNull();
});
it("rejects unsupported hosts, fabricated quotes and repeated publisher evidence", () => {
  const sources = [
    {
      id: 1,
      title: "First",
      url: "https://www.nngroup.com/article",
      content: result.evidence[0].quote,
      readAt: "2026-12-22",
    },
    {
      id: 2,
      title: "Second",
      url: "https://w3.org/article",
      content: result.evidence[1].quote,
      readAt: "2026-12-22",
    },
  ];
  expect(
    learningSourceHost("https://w3.org.evil.example", "aesthetics"),
  ).toBeUndefined();
  expect(
    learningSourceHost("https://w3.org:8443", "aesthetics"),
  ).toBeUndefined();
  expect(
    validateLearningCard(result, sources, "aesthetics")?.sources,
  ).toHaveLength(2);
  expect(
    validateLearningCard(
      {
        ...result,
        evidence: [
          result.evidence[0],
          { sourceId: 2, quote: "Made up claim about design." },
        ],
      },
      sources,
      "aesthetics",
    ),
  ).toBeUndefined();
  expect(
    validateLearningCard(
      result,
      [sources[0], { ...sources[1], url: "https://other.nngroup.com/article" }],
      "aesthetics",
    ),
  ).toBeUndefined();
});
