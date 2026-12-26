import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import type { Row, Tx } from "../../packages/database/src/index.js";

const fixture = vi.hoisted(() => ({
  db: null as PGlite | null,
}));

vi.mock("../../packages/database/src/index.js", async (original) => {
  const real =
    await original<typeof import("../../packages/database/src/index.js")>();
  const wrap = (database: Pick<PGlite, "query">) => ({
    $queryRawUnsafe: async (sql: string, ...args: unknown[]) =>
      (await database.query<Row>(sql, args)).rows,
    $executeRawUnsafe: async (sql: string, ...args: unknown[]) =>
      (await database.query(sql, args)).affectedRows || 0,
  });
  return {
    ...real,
    db: {
      $queryRawUnsafe: (sql: string, ...args: unknown[]) =>
        wrap(fixture.db!).$queryRawUnsafe(sql, ...args),
      $executeRawUnsafe: (sql: string, ...args: unknown[]) =>
        wrap(fixture.db!).$executeRawUnsafe(sql, ...args),
      $transaction: (fn: (tx: Tx) => Promise<unknown>) =>
        fixture.db!.transaction((tx) => fn(wrap(tx) as unknown as Tx)),
    },
  };
});

import {
  exchange,
  exchangeSchema,
  prepareSubscriptionTask,
  trySubscription,
  trySubscriptionWithDiagnostics,
} from "../../apps/api/src/subscription-inference.js";
import {
  AGENT_EXECUTION_TIMEOUT_SECONDS,
  AGENT_QUEUE_WAIT_SECONDS,
  AGENT_TOTAL_WAIT_MS,
} from "../../apps/api/src/subscription-agent-queue.js";
import { runWithAiUser } from "../../apps/api/src/ai-user-context.js";
import {
  compactCompletedToolHistoryArgs,
  formatSubscriptionTeamFailureMessage,
  resolveTeamSubscriptionEffort,
} from "../../apps/api/src/modules/workspace/team-executor.js";
import { createAgentDocument } from "../../apps/api/src/modules/workspace/agent-documents.js";

describe("订阅岗位队列超时与精准诊断", () => {
  beforeAll(async () => {
    fixture.db = new PGlite();
    await fixture.db.exec(`
      CREATE TABLE users(id bigint PRIMARY KEY);
      INSERT INTO users VALUES(77);
    `);
    for (const file of [
      "161_subscription_inference",
      "162_employee_agents",
      "169_subscription_account_grants",
    ]) {
      await fixture.db.exec(
        await readFile(`packages/database/migrations/${file}.sql`, "utf8"),
      );
    }
  }, 30000);

  beforeEach(async () => {
    vi.stubEnv("COMPASS_MAIL_KEY", "a".repeat(64));
    await fixture.db!.exec(
      "DELETE FROM subscription_agent_jobs; DELETE FROM subscription_inference;",
    );
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await fixture.db?.close();
  });

  it("常量配置正确且领取后 deadline 延长至约 420 秒", async () => {
    expect(AGENT_QUEUE_WAIT_SECONDS).toBe(95);
    expect(AGENT_EXECUTION_TIMEOUT_SECONDS).toBe(420);
    expect(AGENT_TOTAL_WAIT_MS).toBeGreaterThanOrEqual(520_000);

    const owner = "77";
    const client = randomUUID();
    await exchange(
      owner,
      exchangeSchema.parse({
        owner,
        client,
        op: "start",
        engine: "codex",
        agentSlots: 2,
      }),
    );

    const pending = runWithAiUser({ userId: owner }, () =>
      trySubscriptionWithDiagnostics(
        "assistant_employee",
        { messages: [{ role: "user", content: "拆解 52 周目标" }] },
        undefined,
        420000,
        { agent: { name: "研究员", phase: "execute", title: "拆解全年周度业绩目标" } },
      ),
    );

    await vi.waitFor(async () => {
      const queued = (
        await fixture.db!.query<Row>(
          "SELECT job_id FROM subscription_agent_jobs",
        )
      ).rows;
      expect(queued).toHaveLength(1);
    });

    const polled = await exchange(
      owner,
      exchangeSchema.parse({ owner, client, op: "poll" }),
    );
    expect("agents" in polled && polled.agents?.task?.id).toBeTruthy();
    const taskId = ("agents" in polled && polled.agents?.task?.id) as string;

    const remaining = (
      await fixture.db!.query<Row>(
        "SELECT EXTRACT(EPOCH FROM (deadline - now()))::double precision AS sec FROM subscription_agent_jobs WHERE job_id=$1::uuid",
        [taskId],
      )
    ).rows[0]!;
    expect(Number(remaining.sec)).toBeGreaterThan(390);
    expect(Number(remaining.sec)).toBeLessThanOrEqual(425);

    await exchange(
      owner,
      exchangeSchema.parse({
        owner,
        client,
        op: "finish",
        id: taskId,
        agent: true,
        engine: "codex",
        answer: "已完成",
      }),
    );

    const result = await pending;
    expect(result.outcome).toBe("ok");
  });

  it("桌面端在线但 deadline 过期时返回 timeout（trySubscription 仍返回 undefined）", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const owner = "77";
    const client = randomUUID();
    await exchange(
      owner,
      exchangeSchema.parse({
        owner,
        client,
        op: "start",
        engine: "codex",
        agentSlots: 2,
      }),
    );

    const diagPromise = runWithAiUser({ userId: owner }, () =>
      trySubscriptionWithDiagnostics(
        "assistant_employee",
        { messages: [{ role: "user", content: "超长周度表" }] },
        undefined,
        420000,
        { agent: { name: "研究员", phase: "execute" } },
      ),
    );

    await vi.waitFor(async () => {
      const queued = (
        await fixture.db!.query<Row>(
          "SELECT job_id FROM subscription_agent_jobs",
        )
      ).rows;
      expect(queued).toHaveLength(1);
    });

    await fixture.db!.query(
      "UPDATE subscription_agent_jobs SET deadline = now() - interval '1 second'",
    );

    const diagResult = await diagPromise;
    expect(diagResult.outcome).toBe("timeout");
    expect(warnSpy).toHaveBeenCalledWith(
      "subscription_inference_rejected",
      expect.objectContaining({
        feature: "assistant_employee",
        outcome: "timeout",
      }),
    );

    // 兼容旧调用方 trySubscription 返回 undefined
    const legacyPromise = runWithAiUser({ userId: owner }, () =>
      trySubscription(
        "assistant_employee",
        { messages: [{ role: "user", content: "超长周度表-兼容" }] },
        undefined,
        420000,
        { agent: { name: "研究员", phase: "execute" } },
      ),
    );
    await vi.waitFor(async () => {
      const queued = (
        await fixture.db!.query<Row>(
          "SELECT job_id FROM subscription_agent_jobs",
        )
      ).rows;
      expect(queued).toHaveLength(1);
    });
    await fixture.db!.query(
      "UPDATE subscription_agent_jobs SET deadline = now() - interval '1 second'",
    );
    expect(await legacyPromise).toBeUndefined();
  });

  it("桌面端离线、登出或切换接管窗口时返回 offline", async () => {
    const owner = "77";
    // 完全离线
    const offlineResult = await runWithAiUser({ userId: owner }, () =>
      trySubscriptionWithDiagnostics(
        "assistant_employee",
        { messages: [{ role: "user", content: "离线测试" }] },
        undefined,
        420000,
        { agent: { name: "研究员", phase: "execute" } },
      ),
    );
    expect(offlineResult.outcome).toBe("offline");

    // 切换接管窗口后返回 offline
    const clientA = randomUUID();
    await exchange(
      owner,
      exchangeSchema.parse({
        owner,
        client: clientA,
        op: "start",
        engine: "codex",
        agentSlots: 2,
      }),
    );
    const pending = runWithAiUser({ userId: owner }, () =>
      trySubscriptionWithDiagnostics(
        "assistant_employee",
        { messages: [{ role: "user", content: "切换窗口测试" }] },
        undefined,
        420000,
        { agent: { name: "研究员", phase: "execute" } },
      ),
    );
    await vi.waitFor(async () => {
      const queued = (
        await fixture.db!.query<Row>(
          "SELECT job_id FROM subscription_agent_jobs",
        )
      ).rows;
      expect(queued).toHaveLength(1);
    });
    await exchange(
      owner,
      exchangeSchema.parse({
        owner,
        client: randomUUID(),
        op: "start",
        engine: "antigravity",
        agentSlots: 2,
      }),
    );
    expect((await pending).outcome).toBe("offline");
  });

  it("岗位任务支持 >72000 且 <=96000 字符，普通对话保持 48000 上限", async () => {
    const longAgentContent = "数".repeat(80000);
    const agentTask = await prepareSubscriptionTask(
      "assistant_employee",
      { messages: [{ role: "user", content: longAgentContent }] },
      { agent: { name: "研究员", phase: "execute" } },
    );
    expect(agentTask).toBeTruthy();
    expect(agentTask!.material.length).toBeGreaterThan(72000);
    expect(agentTask!.material.length).toBeLessThanOrEqual(96000);

    const tooLongAgentTask = await prepareSubscriptionTask(
      "assistant_employee",
      { messages: [{ role: "user", content: "超".repeat(96500) }] },
      { agent: { name: "研究员", phase: "execute" } },
    );
    expect(tooLongAgentTask).toBeUndefined();

    const longChatTask = await prepareSubscriptionTask("assistant_chat", {
      messages: [{ role: "user", content: "x".repeat(48000) }],
    });
    expect(longChatTask).toBeUndefined();
  });

  it("formatSubscriptionTeamFailureMessage 精准区分全部失败原因", () => {
    const cases: Array<{
      input: Parameters<typeof formatSubscriptionTeamFailureMessage>[0];
      expectText: string;
    }> = [
      {
        input: { restrictedReason: "confidential" },
        expectText: "跨账号保密规范",
      },
      {
        input: { restrictedReason: "pdf" },
        expectText: "原始 PDF",
      },
      {
        input: { restrictedReason: "profile_model" },
        expectText: "固定指定专用工作模型",
      },
      {
        input: {
          attempt: {
            outcome: "decode_failed",
            engine: "codex",
            model: "gpt-6.3",
            answerLength: 120,
          },
        },
        expectText: "Codex · gpt-6.3",
      },
      {
        input: {
          validationFailed: true,
          attempt: {
            outcome: "empty",
            engine: "antigravity",
            answerLength: 100,
          },
        },
        expectText: "格式未通过本步骤结构校验",
      },
      {
        input: {
          attempt: { outcome: "timeout", answerLength: 0 },
        },
        expectText: "超过 420 秒",
      },
      {
        input: {
          attempt: { outcome: "payload_rejected", answerLength: 0 },
        },
        expectText: "单次传输上限",
      },
      {
        input: {
          attempt: { outcome: "empty", answerLength: 0 },
        },
        expectText: "返回空结果",
      },
      {
        input: {
          attempt: { outcome: "offline", answerLength: 0 },
        },
        expectText: "当前离线或未连接到活跃桌面端",
      },
    ];

    for (const c of cases) {
      const msg = formatSubscriptionTeamFailureMessage(c.input);
      expect(msg).toContain(c.expectText);
      expect(msg).toContain("未自动切换至 AiHubMix");
    }
  });

  it("resolveTeamSubscriptionEffort 按阶段与返工动态分配思考深度并透传至订阅载荷", async () => {
    expect(
      resolveTeamSubscriptionEffort({ purpose: "knowledge", difficulty: "complex" }),
    ).toBe("low");
    expect(
      resolveTeamSubscriptionEffort({ purpose: "execute", difficulty: "simple" }),
    ).toBe("low");
    expect(
      resolveTeamSubscriptionEffort({ purpose: "plan", difficulty: "complex" }),
    ).toBe("medium");
    expect(
      resolveTeamSubscriptionEffort({
        purpose: "execute",
        difficulty: "complex",
        deliverable: "document",
        attempt: 1,
      }),
    ).toBe("medium");
    expect(
      resolveTeamSubscriptionEffort({
        purpose: "review",
        difficulty: "complex",
        attempt: 1,
      }),
    ).toBe("medium");
    expect(
      resolveTeamSubscriptionEffort({
        purpose: "execute",
        difficulty: "complex",
        deliverable: "document",
        attempt: 2,
      }),
    ).toBe("high");
    expect(
      resolveTeamSubscriptionEffort({
        purpose: "execute",
        difficulty: "complex",
        deliverable: "research",
        attempt: 1,
      }),
    ).toBe("high");
    expect(
      resolveTeamSubscriptionEffort({
        purpose: "review",
        difficulty: "complex",
        attempt: 2,
      }),
    ).toBe("high");

    const task = await prepareSubscriptionTask(
      "assistant_employee",
      { messages: [{ role: "user", content: "生成周度计划" }] },
      { tier: "complex", effort: "medium" },
    );
    expect(task?.tier).toBe("complex");
    expect(task?.effort).toBe("medium");
  });

  it("compactCompletedToolHistoryArgs 仅压缩已落盘的超大 create_document 参数", () => {
    const huge = JSON.stringify({
      title: "52周排期表",
      format: "html",
      sections: [{ heading: "排期", text: "a".repeat(2500), rows: [] }],
    });
    const compacted = compactCompletedToolHistoryArgs("create_document", huge, [
      { id: "file-1" },
    ]);
    expect(compacted.length).toBeLessThan(200);
    expect(JSON.parse(compacted)).toMatchObject({
      title: "52周排期表",
      format: "html",
      sectionsCount: 1,
      omittedLargeContent: true,
      savedFileIds: ["file-1"],
    });

    const small = JSON.stringify({ title: "短表", format: "html", sections: [] });
    expect(
      compactCompletedToolHistoryArgs("create_document", small, [{ id: "file-2" }]),
    ).toBe(small);
    expect(
      compactCompletedToolHistoryArgs("search_web", huge, [{ id: "file-3" }]),
    ).toBe(huge);
  });

  it("createAgentDocument 内置 sections HTML 渲染具备搜索筛选与吸顶表头", async () => {
    const doc = await createAgentDocument({
      title: "2027年周度执行计划",
      format: "html",
      sections: [
        {
          heading: "周度排期",
          text: "按 W01-W52 推进",
          rows: [
            ["周次", "目标"],
            ["W01", "启动复盘"],
          ],
        },
      ],
    });
    const html = doc.content.toString("utf8");
    expect(doc.mime).toBe("text/html");
    expect(html).toContain('id="table-filter"');
    expect(html).toContain("position: sticky");
    expect(html).toContain("周度排期");
  });
});
