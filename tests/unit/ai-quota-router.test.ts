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
import { exchange, exchangeSchema, trySubscription } from "../../apps/api/src/subscription-inference.js";
import { runWithAiUser } from "../../apps/api/src/ai-user-context.js";
import { PGlite } from "@electric-sql/pglite";
import type { Row, Tx } from "../../packages/database/src/index.js";
import { installAiManagementSchema } from "../fixtures/ai-management-schema.js";

const fixture = vi.hoisted(() => ({
  db: null as PGlite | null,
}));

vi.mock("node:dns/promises", () => ({
  lookup: async () => [{ address: "1.1.1.1", family: 4 }],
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
  clearProviderQuotaCooldown,
  isProviderCoolingDown,
  markProviderQuotaExhausted,
} from "../../apps/api/src/ai-quota-cooldown.js";
import {
  clearFastDirectVisionCache,
  collectAllChatCandidates,
  executeChatWithQuotaFallback,
  hasAnyReadyChatChannel,
  hasReadyFastDirectVisionChannel,
} from "../../apps/api/src/ai-quota-router.js";
import { encryptSecret } from "../../apps/api/src/modules/analytics/secrets.js";

describe("全站 AI 额度自动路由 (ai-quota-router)", () => {
  beforeAll(async () => {
    fixture.db = new PGlite();
    await fixture.db.exec(`
      CREATE TABLE users(id bigint PRIMARY KEY);
      INSERT INTO users VALUES(77);
      CREATE TABLE compass_ai_settings (
        id int PRIMARY KEY,
        enabled boolean,
        api_key_encrypted text,
        verified_at timestamptz,
        updated_at timestamptz DEFAULT now()
      );
    `);
    for (const file of [
      "161_subscription_inference",
      "162_employee_agents",
      "169_subscription_account_grants",
    ]) {
      await fixture.db.exec(await readFile(`packages/database/migrations/${file}.sql`, "utf8"));
    }
    await installAiManagementSchema(fixture.db);
  }, 30000);

  beforeEach(async () => {
    vi.stubEnv("COMPASS_MAIL_KEY", "a".repeat(64));
    clearProviderQuotaCooldown();
    clearFastDirectVisionCache();
    await fixture.db!.exec(`
      TRUNCATE compass_ai_settings, runware_settings, agentai_settings, agentai_model_verifications,
               bailian_chat_settings, ai_relay_stations RESTART IDENTITY
    `);
  });

  afterEach(() => {
    clearProviderQuotaCooldown();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  afterAll(async () => {
    await fixture.db?.close();
  });

  it("prefers a claimed subscription and falls back once on invalid output", async () => {
    const db = fixture.db!;
    await db.query(
      `INSERT INTO ai_relay_stations (id,name,base_url,enabled,api_key_encrypted,models_snapshot,probe_stats)
       VALUES ('11111111-1111-4111-8111-111111111111','测试','https://relay.example.test/v1',true,$1,$2::jsonb,$3::jsonb)`,
      [
        encryptSecret("relay-key"),
        JSON.stringify([
          {
            model: "relay-pro",
            category: "chat",
            available: true,
            structured: true,
            tools: true,
            vision: true,
          },
        ]),
        JSON.stringify({
          "relay-pro": { verifiedAt: new Date().toISOString() },
        }),
      ],
    );
    const remote = vi.fn(async () =>
      Response.json({
        model: "relay-pro",
        choices: [
          { finish_reason: "stop", message: { content: '{"ok":true}' } },
        ],
      }),
    );
    vi.stubGlobal("fetch", remote);
    const owner = "77",
      client = randomUUID();
    const poll = { op: "poll" as const, client, owner };
    await exchange(owner, { ...poll, op: "start", engine: "codex" });
    const request = () =>
      runWithAiUser({ userId: owner }, () =>
        executeChatWithQuotaFallback({
          feature: "assistant_task_planner",
          maxTokens: 500,
          timeoutMs: 4000,
          messages: [{ role: "user", content: "private text" }],
          responseFormat: { type: "json_object" },
          validateResponse: (p) =>
            JSON.parse(p.choices[0].message.content).ok === true,
        }),
      );
    for (const ok of [true, false]) {
      const pending = request();
      await vi.waitFor(async () => {
        const row = (
          await db.query<Row>(
            "SELECT request_cipher FROM subscription_inference",
          )
        ).rows[0];
        expect(row.request_cipher).toBeTruthy();
        expect(row.request_cipher).not.toContain("private text");
      });
      expect(
        (await exchange(owner, { ...poll, client: randomUUID() })).active,
      ).toBe(false);
      const resultPoll = await exchange(owner, poll);
      if (!("task" in resultPoll)) throw Error("desktop never received the task");
      const task = resultPoll.task;
      expect(task.material).toContain("private text");
      expect(await exchange(owner, poll)).not.toHaveProperty("task");
      const reply = {
        ...poll,
        op: "finish" as const,
        engine: "codex" as const,
        id: task.id,
        answer: JSON.stringify({ ok }),
      };
      expect((await exchange(owner, reply)).accepted).toBe(true);
      expect((await exchange(owner, reply)).accepted).toBe(false);
      const result = await pending;
      expect(result.candidate.provider).toBe(ok ? "subscription" : "relay");
      expect(remote).toHaveBeenCalledTimes(ok ? 0 : 1);
      expect(
        (
          await db.query<Row>(
            "SELECT job_id,answer_cipher FROM subscription_inference",
          )
        ).rows[0],
      ).toEqual({ job_id: null, answer_cipher: null });
    }
    await exchange(owner, { ...poll, op: "stop" });
  });

  it("isolates employee mailboxes, enforces capacity and delivers out-of-order results once", async () => {
    const owner = "77",
      client = randomUUID();
    const poll = { owner, client, op: "poll" as const };
    const start = {
      ...poll,
      op: "start" as const,
      engine: "codex" as const,
      agentSlots: 4,
    };
    expect(exchangeSchema.safeParse({ ...start, agentSlots: 5 }).success).toBe(
      false,
    );
    await exchange(owner, start);
    const orders = ["文案师", "分析师", "导演", "质检员", "研究员"];
    const controllers = orders.map(() => new AbortController());
    const pending = orders.map((name, i) =>
      runWithAiUser({ userId: owner }, () =>
        trySubscription(
          "assistant_employee",
          {
            messages: [
              { role: "system", content: "仅执行指派" },
              { role: "user", content: "私人资料 " + name },
            ],
            apiKey: "do-not-forward",
          },
          controllers[i].signal,
          95000,
          {
            agent: {
              name,
              phase: "execute",
              employeeId: String(i),
              preferredEngine: "antigravity",
            },
          },
        ),
      ),
    );
    await vi.waitFor(async () => {
      const rows = (
        await fixture.db!.query<Row>("SELECT * FROM subscription_agent_jobs")
      ).rows;
      expect(rows).toHaveLength(5);
      expect(JSON.stringify(rows)).not.toContain("私人资料");
    });
    const receive = async () => {
      const data = await exchange(owner, poll);
      if (!("agents" in data) || !data.agents)
        throw Error("missing agent pool");
      return data.agents;
    };
    const tasks = (await Promise.all(orders.map(receive))).flatMap((r) =>
      r.task ? [r.task] : [],
    );
    expect(new Set(tasks.map((t) => t.id)).size).toBe(4);
    expect(await receive()).toMatchObject({
      waiting: 1,
      current: expect.arrayContaining(tasks.map((t) => t.id)),
    });
    for (const task of tasks) {
      expect(task.agent.preferredEngine).toBe("antigravity");
      expect(task.material).toContain("私人资料 " + task.agent.name);
      expect(task.material).not.toContain("do-not-forward");
      expect(task.prompt).toContain("独立岗位 Agent");
    }
    const finish = (task: any) => ({
      ...poll,
      op: "finish" as const,
      id: task.id,
      answer: "交付 " + task.agent.name,
      engine: "antigravity" as const,
      agent: true as const,
    });
    expect(
      await exchange(owner, { ...finish(tasks[3]), client: randomUUID() }),
    ).toEqual({ accepted: false });
    expect(
      await exchange(owner, { ...finish(tasks[3]), agent: undefined }),
    ).toEqual({ accepted: false });
    expect(await exchange(owner, finish(tasks[3]))).toEqual({ accepted: true });
    expect(await exchange(owner, finish(tasks[3]))).toEqual({
      accepted: false,
    });
    const last = (await receive()).task;
    expect(last).toBeTruthy();
    for (const task of [last, ...tasks.slice(0, 3).reverse()]) {
      expect(await exchange(owner, finish(task))).toEqual({ accepted: true });
    }
    expect(
      (await Promise.all(pending)).map((r) => r?.choices[0]?.message.content),
    ).toEqual(orders.map((name) => "交付 " + name));
    expect(
      (await fixture.db!.query("SELECT * FROM subscription_agent_jobs")).rows,
    ).toHaveLength(0);
    await exchange(owner, { ...poll, op: "stop" });
  }, 15000);

  it("cancels just one agent and rejects late replies after a desktop switch", async () => {
    const owner = "77",
      client = randomUUID();
    const poll = { owner, client, op: "poll" as const };
    const start = {
      ...poll,
      op: "start" as const,
      engine: "codex" as const,
      agentSlots: 2,
    };
    await exchange(owner, start);
    const controller = new AbortController();
    const run = (name: string, signal?: AbortSignal) =>
      runWithAiUser({ userId: owner }, () =>
        trySubscription(
          "assistant_employee",
          { messages: [{ role: "user", content: name }] },
          signal,
          95000,
          { agent: { name, phase: "review" } },
        ),
      );
    const first = run("A", controller.signal);
    const second = run("B");
    const acquire = () =>
      vi.waitFor(async () => {
        const data = await exchange(owner, poll);
        if (!("agents" in data) || !data.agents?.task)
          throw Error("awaiting employee");
        return data.agents.task as { id: string; agent: { name: string } };
      });
    const tasks = [await acquire(), await acquire()];
    const a = tasks.find((t) => t.agent.name === "A")!,
      b = tasks.find((t) => t.agent.name === "B")!;
    controller.abort();
    await expect(first).rejects.toThrow();
    expect(await exchange(owner, poll)).toMatchObject({
      agents: { current: [b.id] },
    });
    const finish = {
      ...poll,
      op: "finish" as const,
      agent: true as const,
      engine: "codex" as const,
      answer: "late",
    };
    expect(await exchange(owner, { ...finish, id: a.id })).toEqual({
      accepted: false,
    });
    const replacement = { ...start, client: randomUUID() };
    await exchange(owner, replacement);
    expect(await exchange(owner, poll)).toEqual({ active: false });
    expect(await exchange(owner, { ...finish, id: b.id })).toEqual({
      accepted: false,
    });
    expect(await second).toBeUndefined();
    await exchange(owner, { ...poll, op: "stop", client: replacement.client });
  });

  it("expires stalled work without replay and clears the queue on logout", async () => {
    const owner = "77",
      client = randomUUID();
    const key = { owner, client };
    await exchange(owner, {
      ...key,
      op: "start",
      engine: "codex",
      agentSlots: 1,
    });
    const send = () =>
      runWithAiUser({ userId: owner }, () =>
        trySubscription(
          "assistant_employee",
          { messages: [{ role: "user", content: "检查清单" }] },
          undefined,
          95000,
          { agent: { name: "质检员", phase: "review" } },
        ),
      );
    const pending = [send(), send()];
    await vi.waitFor(async () => {
      expect(
        (await fixture.db!.query("SELECT job_id FROM subscription_agent_jobs"))
          .rows,
      ).toHaveLength(2);
    });
    const data = await exchange(owner, { ...key, op: "poll" });
    if (!("agents" in data) || !data.agents?.task)
      throw Error("missing first task");
    const id = data.agents.task.id;
    expect(data.agents.waiting).toBe(1);
    await fixture.db!.query(
      "UPDATE subscription_agent_jobs SET deadline=now()-interval '1 second' WHERE job_id=$1",
      [id],
    );
    expect(
      await exchange(owner, {
        ...key,
        op: "finish",
        id,
        agent: true,
        answer: "late",
        engine: "codex",
      }),
    ).toEqual({ accepted: false });
    const next = await exchange(owner, { ...key, op: "poll" });
    expect(next).toMatchObject({
      agents: { waiting: 0, task: { id: expect.not.stringMatching(id) } },
    });
    await exchange(owner, { ...key, op: "stop" });
    expect(
      (await fixture.db!.query("SELECT * FROM subscription_agent_jobs")).rows,
    ).toHaveLength(0);
    expect(await Promise.all(pending)).toEqual([undefined, undefined]);
  });

  it("excludes AgentAI chat and audio models from chat candidates", async () => {
    expect(await hasAnyReadyChatChannel()).toBe(false);
    await fixture.db!.query(
      `INSERT INTO agentai_settings (id,enabled,api_key_encrypted,verified_at,catalog_at,model_catalog,version)
       VALUES (1,true,$1,now(),now(),$2::jsonb,1)`,
      [
        encryptSecret("agentai-test-key"),
        JSON.stringify([
          { model: "gpt-6.1-sol", name: "GPT 6.1 Sol", type: "chat", available: true, vision: true },
          { model: "speech-2.8", name: "海螺音频", type: "audio", available: true },
          { model: "doubao-tts-2.0", name: "豆包音频", type: "audio", available: true },
          { model: "wan-3-0", name: "Wan 3.0", type: "video", available: true },
        ]),
      ],
    );
    expect(await hasAnyReadyChatChannel()).toBe(false);
    const candidates = await collectAllChatCandidates();
    expect(candidates.some((c) => c.provider === "agentai")).toBe(false);
    expect(candidates.some((c) => /speech-2\.8|doubao-tts-2\.0|wan-3-0/.test(c.modelId))).toBe(false);
  });

  it("routes from exhausted Runware (402) to Relay, caches cooldown, and restores after settings update", async () => {
    await fixture.db!.query(
      `INSERT INTO runware_settings (id,enabled,api_key_encrypted,verified_at,catalog_at,model_catalog)
       VALUES (1,true,$1,now(),now(),$2::jsonb)`,
      [
        encryptSecret("runware-key"),
        JSON.stringify([
          {
            model: "google:gemini@4-carbon",
            name: "Gemini 4 Carbon",
            type: "chat",
            vision: true,
            tools: true,
            structured: true,
            available: true,
          },
        ]),
      ],
    );
    await fixture.db!.query(
      `INSERT INTO ai_relay_stations (id,name,base_url,enabled,api_key_encrypted,models_snapshot,probe_stats)
       VALUES ('11111111-1111-4111-8111-111111111111','主中转站','https://relay.example.test/v1',true,$1,$2::jsonb,$3::jsonb)`,
      [
        encryptSecret("relay-key"),
        JSON.stringify([
          { model: "relay-vision-pro", name: "Relay Vision", category: "chat", available: true, vision: true, structured: true, tools: true },
        ]),
        JSON.stringify({ "relay-vision-pro": { verifiedAt: new Date().toISOString() } }),
      ],
    );

    const calledUrls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        calledUrls.push(url);
        const body = JSON.parse(String(init?.body || "{}"));
        if (url.includes("api.runware.ai")) {
          return new Response(JSON.stringify({ error: { message: "Insufficient credits" } }), {
            status: 402,
          });
        }
        return new Response(
          JSON.stringify({
            id: "resp-relay-1",
            model: body.model,
            choices: [{ finish_reason: "stop", message: { content: JSON.stringify({ ok: true }) } }],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }),
    );

    const first = await executeChatWithQuotaFallback({
      feature: "product_titles",
      needsVision: true,
      needsStructured: true,
      maxTokens: 1000,
      messages: [{ role: "user", content: "生成标题" }],
    });
    expect(first.candidate.provider).toBe("relay");
    expect(first.candidate.modelId).toBe("relay-vision-pro");
    expect(first.switchedFrom?.reason).toContain("额度");
    expect(isProviderCoolingDown("runware")).toBe(true);
    expect(calledUrls[0]).toContain("api.runware.ai");
    expect(calledUrls[1]).toContain("relay.example.test");

    // 冷却期内，下一次请求直接优先命中可用的 Relay 渠道，不再优先请求已耗尽的 Runware
    calledUrls.length = 0;
    const second = await executeChatWithQuotaFallback({
      feature: "product_titles",
      needsVision: true,
      needsStructured: true,
      maxTokens: 1000,
      messages: [{ role: "user", content: "再次生成" }],
    });
    expect(second.candidate.provider).toBe("relay");
    expect(calledUrls).toEqual(["https://relay.example.test/v1/chat/completions"]);

    // 当 Runware 配置更新（updated_at 晚于冷却时间），冷却自动解除
    expect(
      isProviderCoolingDown("runware", new Date(Date.now() + 5000)),
    ).toBe(false);
    expect(isProviderCoolingDown("runware")).toBe(false);
  });

  it("handles HTTP 200 embedded insufficient_funds error from Relay, skips remaining models of that channel and ignores disabled Bailian chat", async () => {
    await fixture.db!.query(
      `INSERT INTO ai_relay_stations (id,name,base_url,enabled,api_key_encrypted,models_snapshot,probe_stats)
       VALUES ('22222222-2222-4222-8222-222222222222','备用中转站','https://relay-empty.example.test/v1',true,$1,$2::jsonb,$3::jsonb),
              ('33333333-3333-4333-8333-333333333333','高可用中转站','https://relay-ok.example.test/v1',true,$4,$5::jsonb,$6::jsonb)`,
      [
        encryptSecret("relay-empty-key"),
        JSON.stringify([
          { model: "gpt-6.1-sol", name: "Sol", category: "chat", available: true, vision: false, structured: true },
          { model: "gpt-6-astra", name: "Astra", category: "chat", available: true, vision: false, structured: true },
        ]),
        JSON.stringify({
          "gpt-6.1-sol": { verifiedAt: new Date().toISOString() },
          "gpt-6-astra": { verifiedAt: new Date().toISOString() },
        }),
        encryptSecret("relay-ok-key"),
        JSON.stringify([
          { model: "gpt-6.2-sol", name: "Sol 6.2", category: "chat", available: true, vision: false, structured: true },
        ]),
        JSON.stringify({
          "gpt-6.2-sol": { verifiedAt: new Date().toISOString() },
        }),
      ],
    );
    await fixture.db!.query(
      `INSERT INTO bailian_chat_settings (id,enabled,workspace_id,api_key_encrypted,verified_at)
       VALUES (1,true,'ws-beijing123',$1,now())`,
      [encryptSecret("bailian-key")],
    );

    const triedModels: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body || "{}"));
        triedModels.push(`${url}#${body.model}`);
        if (url.includes("relay-empty.example.test")) {
          return new Response(
            JSON.stringify({
              error: { code: "insufficient_funds", message: "No funds" },
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        return new Response(
          JSON.stringify({
            id: "resp-relay-ok",
            model: body.model,
            choices: [{ finish_reason: "stop", message: { content: "{\"ok\":true}" } }],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }),
    );

    markProviderQuotaExhausted("runware", "已耗尽");
    const result = await executeChatWithQuotaFallback({
      feature: "compass_analysis",
      needsStructured: true,
      maxTokens: 1000,
      messages: [{ role: "user", content: "经营分析" }],
    });
    expect(result.candidate.provider).toBe("relay");
    expect(result.candidate.endpoint).toContain("relay-ok.example.test");
    // 同为 relay-empty 渠道的第二个模型应当被整渠道跳过，且已停用的百炼聊天绝不参与路由
    expect(triedModels.filter((x) => x.includes("relay-empty.example.test"))).toHaveLength(1);
    expect(triedModels.some((x) => x.includes("aliyuncs.com"))).toBe(false);
  });

  it("passes reasoningEffort to Runware, keeps response_format on first 400 retry, then strips response_format on second 400", async () => {
    await fixture.db!.query(
      `INSERT INTO runware_settings (id,enabled,api_key_encrypted,verified_at,catalog_at,model_catalog)
       VALUES (1,true,$1,now(),now(),$2::jsonb)`,
      [
        encryptSecret("runware-key"),
        JSON.stringify([
          {
            model: "google-gemini-4-carbon",
            name: "Gemini 4 Carbon",
            type: "chat",
            vision: true,
            tools: true,
            structured: true,
            available: true,
          },
        ]),
      ],
    );

    const requestBodies: Row[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body || "{}"));
        requestBodies.push(body);
        if (requestBodies.length === 1) {
          return new Response(
            JSON.stringify({ error: { message: "Unsupported reasoning_effort" } }),
            { status: 400, headers: { "Content-Type": "application/json" } },
          );
        }
        if (requestBodies.length === 2) {
          return new Response(
            JSON.stringify({ error: { message: "Unsupported response_format" } }),
            { status: 400, headers: { "Content-Type": "application/json" } },
          );
        }
        return new Response(
          JSON.stringify({
            id: "resp-rw-ok",
            model: body.model,
            choices: [{ finish_reason: "stop", message: { content: "{\"ok\":true}" } }],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }),
    );

    const res = await executeChatWithQuotaFallback({
      feature: "product_titles",
      needsVision: true,
      needsStructured: true,
      reasoningEffort: "none",
      responseFormat: {
        type: "json_schema",
        json_schema: { name: "test_schema", strict: true, schema: { type: "object" } },
      },
      maxTokens: 1000,
      messages: [{ role: "user", content: "生成标题" }],
    });

    expect(res.candidate.modelId).toBe("google-gemini-4-carbon");
    expect(requestBodies).toHaveLength(3);
    expect(requestBodies[0].reasoning_effort).toBe("none");
    expect(requestBodies[0].response_format).toBeTruthy();
    expect(requestBodies[1].reasoning_effort).toBeUndefined();
    expect(requestBodies[1].response_format).toBeTruthy();
    expect(requestBodies[2].reasoning_effort).toBeUndefined();
    expect(requestBodies[2].response_format).toBeUndefined();
  });

  it("stops fallback attempts when remaining totalBudgetMs drops below threshold", async () => {
    await fixture.db!.query(
      `INSERT INTO ai_relay_stations (id,name,base_url,enabled,api_key_encrypted,models_snapshot,probe_stats)
       VALUES ('44444444-4444-4444-8444-444444444444','中转站A','https://relay-a.example.test/v1',true,$1,$2::jsonb,$3::jsonb),
              ('55555555-5555-4555-8555-555555555555','中转站B','https://relay-b.example.test/v1',true,$4,$5::jsonb,$6::jsonb)`,
      [
        encryptSecret("key-a"),
        JSON.stringify([
          { model: "model-a", name: "Model A", category: "chat", available: true, vision: true, structured: true },
        ]),
        JSON.stringify({ "model-a": { verifiedAt: new Date().toISOString() } }),
        encryptSecret("key-b"),
        JSON.stringify([
          { model: "model-b", name: "Model B", category: "chat", available: true, vision: true, structured: true },
        ]),
        JSON.stringify({ "model-b": { verifiedAt: new Date().toISOString() } }),
      ],
    );

    const calledUrls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        calledUrls.push(url);
        return new Response("gateway error", { status: 502 });
      }),
    );

    try {
      await executeChatWithQuotaFallback({
        feature: "product_titles",
        needsVision: true,
        needsStructured: true,
        totalBudgetMs: 1000,
        maxTokens: 1000,
        messages: [{ role: "user", content: "测试总预算" }],
      });
      expect.unreachable("should reject when totalBudgetMs exhausted");
    } catch (error) {
      const err = error as { status?: number; getResponse?: () => unknown; response?: unknown };
      expect(err.status).toBe(502);
      expect(JSON.stringify(err.getResponse?.() ?? err.response)).toContain("已达到时间上限");
    }
    expect(calledUrls).toHaveLength(1);
  });

  it("ranks unverified preset Runware models after live catalog models", async () => {
    await fixture.db!.query(
      `INSERT INTO runware_settings (id,enabled,api_key_encrypted,verified_at,catalog_at,model_catalog,verified_models)
       VALUES (1,true,$1,now(),now(),$2::jsonb,$3::jsonb)`,
      [
        encryptSecret("runware-key"),
        JSON.stringify([
          {
            model: "google:gemini@4-neon",
            name: "Gemini 4 Neon",
            type: "chat",
            vision: true,
            tools: true,
            structured: true,
            available: true,
            badges: ["强推理/编程", "近1个月活跃", "预置接入"],
          },
          {
            model: "google:gemini@4-argon",
            name: "Gemini 4 Argon",
            type: "chat",
            vision: true,
            tools: true,
            structured: true,
            available: true,
            badges: ["强推理/编程", "近1个月活跃"],
          },
        ]),
        JSON.stringify({}),
      ],
    );

    const candidates = await collectAllChatCandidates({
      needsVision: true,
      needsStructured: true,
    });
    expect(candidates.map((c) => c.modelId)).toEqual([
      "google:gemini@4-argon",
      "google:gemini@4-neon",
    ]);
  });

  it("falls back to another model on the same relay station when a single model returns HTTP 403 quota error", async () => {
    await fixture.db!.query(
      `INSERT INTO ai_relay_stations (id,name,base_url,enabled,api_key_encrypted,models_snapshot,probe_stats)
       VALUES ('44444444-4444-4444-8444-444444444444','AiHubMix','https://aihubmix.com/v1',true,$1,$2::jsonb,$3::jsonb)`,
      [
        encryptSecret("aihubmix-key"),
        JSON.stringify([
          { model: "gpt-6.3-astra", name: "GPT-6.3 Astra", category: "chat", available: true, vision: true, structured: true, tools: true },
          { model: "gpt-6.2-sol", name: "GPT-6.2 Sol", category: "chat", available: true, vision: true, structured: true, tools: true },
          { model: "gpt-6.2-astra", name: "GPT-6.2 Astra", category: "chat", available: true, vision: true, structured: true, tools: true },
          { model: "gemini-decision-2", name: "Gemini Decision 2", category: "other", available: true, vision: true, structured: true, tools: false },
        ]),
        JSON.stringify({
          "gpt-6.3-astra": { verifiedAt: new Date().toISOString() },
          "gpt-6.2-sol": { verifiedAt: new Date().toISOString() },
          "gpt-6.2-astra": { verifiedAt: new Date().toISOString() },
        }),
      ],
    );

    const triedModels: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body || "{}"));
        triedModels.push(String(body.model));
        if (body.model === "gpt-6.3-astra") {
          return new Response(
            JSON.stringify({ error: { message: "Model quota restricted for this key" } }),
            { status: 403, headers: { "Content-Type": "application/json" } },
          );
        }
        return new Response(
          JSON.stringify({
            id: "resp-sol-ok",
            model: body.model,
            choices: [{ finish_reason: "stop", message: { content: "{\"ok\":true}" } }],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }),
    );

    const result = await executeChatWithQuotaFallback({
      feature: "compass_analysis",
      needsStructured: true,
      maxTokens: 1000,
      messages: [{ role: "user", content: "短剧剧本规划" }],
    });
    expect(result.candidate.modelId).toBe("gpt-6.2-sol");
    expect(triedModels).toEqual(["gpt-6.3-astra", "gpt-6.2-sol"]);
    expect(triedModels).not.toContain("gpt-6.2-astra");
    expect(triedModels).not.toContain("gemini-decision-2");
    expect(
      isProviderCoolingDown("relay:44444444-4444-4444-8444-444444444444"),
    ).toBe(false);
  });

  it("prioritizes verified non-AiHubMix fast direct vision channel, falls back to subscription, and never auto-routes AiHubMix", async () => {
    const db = fixture.db!;
    const owner = "77";
    const client = randomUUID();
    const poll = { op: "poll" as const, client, owner };
    await exchange(owner, { ...poll, op: "start", engine: "codex" });

    // 1. 仅存在 AiHubMix Flash 时绝不判定为快车道，且不调用 AiHubMix fetch
    await db.query(
      `INSERT INTO ai_relay_stations (id,name,base_url,enabled,api_key_encrypted,models_snapshot,probe_stats)
       VALUES ('55555555-5555-4555-8555-555555555555','AiHubMix','https://aihubmix.com/v1',true,$1,$2::jsonb,$3::jsonb)`,
      [
        encryptSecret("hub-key"),
        JSON.stringify([
          { model: "gemini-2.5-flash", category: "chat", available: true, vision: true, structured: true },
        ]),
        JSON.stringify({ "gemini-2.5-flash": { verifiedAt: new Date().toISOString() } }),
      ],
    );
    expect(await hasReadyFastDirectVisionChannel()).toBe(false);

    // 2. 启用非 AiHubMix 已验证极速视觉中转后，优先直连快车道返回
    clearFastDirectVisionCache();
    await db.query(
      `INSERT INTO ai_relay_stations (id,name,base_url,enabled,api_key_encrypted,models_snapshot,probe_stats)
       VALUES ('66666666-6666-4666-8666-666666666666','FastRelay','https://fast.example.test/v1',true,$1,$2::jsonb,$3::jsonb)`,
      [
        encryptSecret("fast-key"),
        JSON.stringify([
          { model: "gemini-2.5-flash", category: "chat", available: true, vision: true, structured: true },
        ]),
        JSON.stringify({ "gemini-2.5-flash": { verifiedAt: new Date().toISOString() } }),
      ],
    );
    expect(await hasReadyFastDirectVisionChannel()).toBe(true);
    const fastFetch = vi.fn(async (url: string) => {
      expect(String(url)).toContain("fast.example.test");
      return Response.json({
        model: "gemini-2.5-flash",
        choices: [{ finish_reason: "stop", message: { content: '{"kind":"wait","description":"ok"}' } }],
      });
    });
    vi.stubGlobal("fetch", fastFetch);

    const fastRes = await runWithAiUser({ userId: owner }, () =>
      executeChatWithQuotaFallback({
        feature: "assistant_desktop",
        needsVision: true,
        preferFastDirectVision: true,
        maxTokens: 200,
        timeoutMs: 4000,
        messages: [{ role: "user", content: "看屏" }],
      }),
    );
    expect(fastRes.candidate.provider).toBe("relay");
    expect(fastRes.candidate.modelId).toBe("gemini-2.5-flash");
    expect(fastFetch).toHaveBeenCalledTimes(1);

    // 3. 快车道失败时无缝回退个人订阅主通道
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("upstream error", { status: 503 })),
    );
    const fallbackPromise = runWithAiUser({ userId: owner }, () =>
      executeChatWithQuotaFallback({
        feature: "assistant_desktop",
        needsVision: true,
        preferFastDirectVision: true,
        maxTokens: 200,
        timeoutMs: 4000,
        messages: [{ role: "user", content: "看屏回退" }],
      }),
    );
    let claimedTaskId = "";
    await vi.waitFor(async () => {
      const polled = await exchange(owner, poll);
      if ("task" in polled && polled.task) claimedTaskId = polled.task.id;
      expect(claimedTaskId).not.toBe("");
    });
    await exchange(owner, {
      ...poll,
      op: "finish",
      engine: "codex",
      id: claimedTaskId,
      answer: '{"kind":"wait","description":"from-sub"}',
    });
    const fallbackRes = await fallbackPromise;
    expect(fallbackRes.candidate.provider).toBe("subscription");
    await exchange(owner, { ...poll, op: "stop" });
  });
});
