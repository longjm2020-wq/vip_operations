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
import { exchange } from "../../apps/api/src/subscription-inference.js";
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
  collectAllChatCandidates,
  executeChatWithQuotaFallback,
  hasAnyReadyChatChannel,
} from "../../apps/api/src/ai-quota-router.js";
import { encryptSecret } from "../../apps/api/src/modules/analytics/secrets.js";

describe("全站 AI 额度自动路由 (ai-quota-router)", () => {
  beforeAll(async () => {
    fixture.db = new PGlite();
    await fixture.db.exec(`
      CREATE TABLE users(id bigint PRIMARY KEY);
      CREATE TABLE compass_ai_settings (
        id int PRIMARY KEY,
        enabled boolean,
        api_key_encrypted text,
        verified_at timestamptz,
        updated_at timestamptz DEFAULT now()
      );
    `);
    await installAiManagementSchema(fixture.db);
  }, 30000);

  beforeEach(async () => {
    vi.stubEnv("COMPASS_MAIL_KEY", "a".repeat(64));
    clearProviderQuotaCooldown();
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
    await db.exec(
      await readFile(
        "packages/database/migrations/161_subscription_inference.sql",
        "utf8",
      ),
    );
    await db.exec("INSERT INTO users(id) VALUES(77) ON CONFLICT DO NOTHING");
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
});
