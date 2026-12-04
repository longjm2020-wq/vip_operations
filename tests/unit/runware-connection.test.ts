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
import { PGlite } from "@electric-sql/pglite";
import type { Context } from "../../apps/api/src/core.js";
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
      sql.includes("pg_advisory_xact_lock")
        ? []
        : (await database.query<Row>(sql, args)).rows,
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

import { clearProviderQuotaCooldown } from "../../apps/api/src/ai-quota-cooldown.js";
import { executeChatWithQuotaFallback } from "../../apps/api/src/ai-quota-router.js";
import { encryptSecret } from "../../apps/api/src/modules/analytics/secrets.js";
import { runwareAllowedModels } from "../../packages/contracts/src/runware.js";
import {
  postRunwareChat,
  readRunware,
  runwareChatBody,
  runwareModelCandidates,
  saveRunware,
  syncRunwareModels,
  testRunwareModel,
  usesMaxCompletionTokens,
} from "../../apps/api/src/modules/workspace/runware-connection.js";
import {
  readSmartModelsOverview,
  syncAllModelCatalogs,
} from "../../apps/api/src/modules/workspace/smart-models.js";

const admin = (): Context => ({
  actor: {
    id: "7",
    username: "admin",
    displayName: "Admin",
    permissions: ["analytics.manage", "aigc.use", "aigc.manage"],
    roleCodes: ["SUPER_ADMIN"],
  },
  requestId: "runware-test-req",
  key: "runware-test-key",
});

describe("Runware 渠道 11 模型白名单接入 (runware-connection)", () => {
  beforeAll(async () => {
    fixture.db = new PGlite();
    await fixture.db.exec(`
      CREATE TABLE users(id bigint PRIMARY KEY);
      INSERT INTO users VALUES(7);
      CREATE TABLE audit_logs(
        id bigserial PRIMARY KEY,
        actor_id bigint,
        actor_label text,
        action text,
        entity_type text,
        entity_id text,
        request_id text,
        before_data jsonb,
        after_data jsonb,
        reason text
      );
      CREATE TABLE idempotency_records(
        id bigserial PRIMARY KEY,
        actor_id bigint,
        operation text,
        idempotency_key text,
        request_hash text,
        response_status int,
        response_body jsonb
      );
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
      TRUNCATE compass_ai_settings, ai_model_usage, audit_logs, idempotency_records RESTART IDENTITY;
      UPDATE runware_settings
      SET enabled=false, api_key_encrypted=NULL, verified_at=NULL, last_test_at=NULL,
          error_note='', version=0, model_catalog='[]'::jsonb, catalog_at=NULL, verified_models='{}'::jsonb;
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

  it("encrypts key, filters strictly to the 11 allowlisted chat models, and validates them", async () => {
    const initial = await readRunware(admin());
    expect(initial.enabled).toBe(false);
    expect(initial.apiKeyConfigured).toBe(false);
    expect(initial.apiKeysUrl).toBe("https://runware.ai/api-keys");

    const saved = await saveRunware(admin(), {
      version: 0,
      enabled: true,
      apiKey: "rw_live_test_secret_key_123456",
    });
    expect(saved.enabled).toBe(true);
    expect(saved.apiKeyConfigured).toBe(true);
    expect(JSON.stringify(saved)).not.toContain("rw_live_test_secret_key");

    const nowSec = Math.floor(Date.now() / 1000);
    const allUpstreamModels = [
      // 非白名单噪声模型：应被全部过滤丢弃
      { id: "openai/gpt-3.5-turbo", name: "GPT 3.5 Turbo", created: nowSec - 86400 * 400 },
      { id: "openai/gpt-6.1-sol", name: "GPT 6.1 Sol", created: nowSec - 86400 * 2 },
      { id: "google/gemini-3-pro", name: "Gemini 3 Pro", created: nowSec - 86400 * 5 },
      { id: "bfl:flux@3-image-klein", name: "FLUX.2 Klein", category: "image" },
      { id: "qwen/qwen3-max", name: "Qwen3 Max", created: nowSec - 86400 * 1 },
      // 指定的 11 个白名单模型（含多种 ID 写法）
      { id: "google:gemini@4-carbon", name: "Gemini 4 Carbon", created: nowSec - 86400 * 2 },
      { id: "google:gemini@4-argon", name: "Gemini 4 Argon", created: nowSec - 86400 * 3 },
      { id: "google:gemini@4-neon", name: "Gemini 4 Neon", created: nowSec - 86400 * 4 },
      { id: "google:gemini@4-hydrogen", name: "Gemini 4 Hydrogen", created: nowSec - 86400 * 5 },
      { id: "anthropic:claude@fable-5.2", name: "Claude Fable 5.2", created: nowSec - 86400 * 6 },
      { id: "anthropic:claude@opus-5.5", name: "Claude Opus 5.5", created: nowSec - 86400 * 7 },
      { id: "anthropic:claude@sonnet-5.5", name: "Claude Sonnet 5.5", created: nowSec - 86400 * 8 },
      { id: "openai:gpt@6.2-astra", name: "GPT-6.2 Astra", created: nowSec - 86400 * 3 },
      { id: "openai:gpt@6.2-sol", name: "GPT-6.2 Sol", created: nowSec - 86400 * 4 },
      { id: "deepseek:v4.1@flash-1017", name: "DeepSeek V4.1 Flash 1017", created: nowSec - 86400 * 10 },
      { id: "DeepSeek-V4-Pro", name: "DeepSeek V4 Pro", created: nowSec - 86400 * 12 },
    ];

    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        if (url === "https://api.runware.ai/v1/models") {
          return Response.json({ data: allUpstreamModels });
        }
        if (url === "https://api.runware.ai/v1/chat/completions") {
          const body = JSON.parse(String(init?.body || "{}"));
          const prompt = String(body.messages?.[0]?.content || "");
          const token = prompt.split(": ").pop() || "";
          return Response.json({
            id: "rw-chat-test",
            model: body.model,
            choices: [
              {
                finish_reason: "stop",
                message: { content: token },
              },
            ],
          });
        }
        return new Response("Not Found", { status: 404 });
      }),
    );

    const synced = await syncRunwareModels(admin());
    expect(synced.models).toHaveLength(runwareAllowedModels.length);
    expect(synced.models.map((m) => m.specKey)).toEqual(
      runwareAllowedModels.map((s) => s.key),
    );
    const modelIds = synced.models.map((m) => m.model);
    expect(modelIds).not.toContain("openai/gpt-3.5-turbo");
    expect(modelIds).not.toContain("openai/gpt-6.1-sol");
    expect(modelIds).not.toContain("bfl:flux@3-image-klein");
    expect(modelIds).not.toContain("qwen/qwen3-max");

    // 校验非白名单模型不可测试
    await expect(
      testRunwareModel(admin(), { model: "openai/gpt-6.1-sol" }),
    ).rejects.toThrow();

    const tested = await testRunwareModel(admin(), {
      model: "openai:gpt@6.2-sol",
    });
    expect(
      tested.models.find((m) => m.model === "openai:gpt@6.2-sol")?.verifiedAt,
    ).toBeTruthy();

    const pool = await runwareModelCandidates();
    expect(pool).toHaveLength(11);
    expect(pool.some((m) => m.id === "runware/openai:gpt@6.2-sol")).toBe(true);

    const overview = await readSmartModelsOverview(admin());
    expect(
      overview.models.filter((m) => m.stationKind === "runware"),
    ).toHaveLength(11);

    const syncAll = await syncAllModelCatalogs(admin());
    expect(syncAll.runware.attempted).toBe(true);
    expect(syncAll.runware.ok).toBe(true);
    expect(syncAll.runware.modelCount).toBe(11);
  });

  it("automatically routes exhausted Relay (402) requests only to allowlisted Runware chat models", async () => {
    await fixture.db!.query(
      `INSERT INTO ai_relay_stations (id,name,base_url,enabled,api_key_encrypted,models_snapshot,probe_stats)
       VALUES ('11111111-1111-4111-8111-111111111111','主中转站','https://relay-exhausted.example.test/v1',true,$1,$2::jsonb,$3::jsonb)`,
      [
        encryptSecret("relay-exhausted-key"),
        JSON.stringify([
          {
            model: "relay-vision-pro",
            name: "Relay Vision",
            category: "chat",
            available: true,
            vision: true,
            structured: true,
            tools: true,
          },
        ]),
        JSON.stringify({
          "relay-vision-pro": { verifiedAt: new Date().toISOString() },
        }),
      ],
    );
    await fixture.db!.query(
      `UPDATE runware_settings
       SET enabled=true,
           api_key_encrypted=$1,
           verified_at=now(),
           catalog_at=now(),
           model_catalog=$2::jsonb`,
      [
        encryptSecret("runware-key-fallback"),
        JSON.stringify([
          // 非白名单历史脏数据：路由层应自动忽略
          {
            model: "qwen/qwen3-max",
            name: "Ignored Qwen",
            type: "chat",
            vision: true,
            tools: true,
            structured: true,
            available: true,
          },
          {
            model: "anthropic:claude@opus-5.5",
            name: "Claude Opus 5.5",
            type: "chat",
            vision: true,
            tools: true,
            structured: true,
            available: true,
          },
        ]),
      ],
    );

    const hitUrls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        hitUrls.push(url);
        if (url.includes("relay-exhausted.example.test")) {
          return new Response(
            JSON.stringify({ error: { message: "Insufficient credits" } }),
            { status: 402 },
          );
        }
        const body = JSON.parse(String(init?.body || "{}"));
        return Response.json({
          id: "rw-fallback-1",
          model: body.model,
          choices: [
            {
              finish_reason: "stop",
              message: { content: JSON.stringify({ ok: true }) },
            },
          ],
        });
      }),
    );

    const result = await executeChatWithQuotaFallback({
      feature: "product_titles",
      needsVision: true,
      needsStructured: true,
      maxTokens: 1000,
      messages: [{ role: "user", content: "生成编程与标题分析" }],
      preferredModel: {
        id: "relay/11111111-1111-4111-8111-111111111111/relay-vision-pro",
        actual: "relay-vision-pro",
        provider: "relay",
        stationId: "11111111-1111-4111-8111-111111111111",
        stationName: "主中转站",
        name: "Relay Vision",
        displayName: "Relay Vision",
        vision: true,
        pdf: false,
        structured: true,
        parameters: ["tools", "structured_outputs"],
        chatOnly: false,
      },
    });
    expect(result.candidate.provider).toBe("runware");
    expect(result.candidate.modelId).toBe("anthropic:claude@opus-5.5");
    expect(hitUrls[0]).toContain("relay-exhausted.example.test");
    expect(hitUrls[1]).toBe("https://api.runware.ai/v1/chat/completions");
  });

  it("auto-fills missing Gemini 4 Neon in dash style and falls back to AIR alias on 404 verify", async () => {
    await saveRunware(admin(), {
      version: 0,
      enabled: true,
      apiKey: "rw_live_neon_fill_secret_123456",
    });

    const partialUpstreamModels = [
      { id: "google-gemini-4-carbon", name: "Gemini 4 Carbon" },
      { id: "google-gemini-4-argon", name: "Gemini 4 Argon" },
      { id: "google-gemini-4-hydrogen", name: "Gemini 4 Hydrogen" },
      { id: "anthropic-claude-fable-5-2", name: "Claude Fable 5.2" },
      { id: "anthropic-claude-opus-5-5", name: "Claude Opus 5.5" },
      { id: "anthropic-claude-sonnet-5-5", name: "Claude Sonnet 5.5" },
      { id: "openai-gpt-6-2-astra", name: "GPT-6.2 Astra" },
      { id: "openai-gpt-6-2-sol", name: "GPT-6.2 Sol" },
      { id: "deepseek-v4-1-flash-1017", name: "DeepSeek V4.1 Flash 1017" },
      { id: "deepseek-v4-pro", name: "DeepSeek V4 Pro" },
    ];

    const verifyModels: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        if (url === "https://api.runware.ai/v1/models") {
          return Response.json({ data: partialUpstreamModels });
        }
        if (url === "https://api.runware.ai/v1/chat/completions") {
          const body = JSON.parse(String(init?.body || "{}"));
          verifyModels.push(String(body.model));
          if (body.model === "google-gemini-4-neon") {
            return new Response("Not Found", { status: 404 });
          }
          const prompt = String(body.messages?.[0]?.content || "");
          const token = prompt.split(": ").pop() || "";
          return Response.json({
            model: body.model,
            choices: [
              {
                finish_reason: "STOP",
                message: { content: [{ type: "text", text: token }] },
              },
            ],
          });
        }
        return new Response("Not Found", { status: 404 });
      }),
    );

    const synced = await syncRunwareModels(admin());
    expect(synced.models).toHaveLength(11);
    const googleModels = synced.models.filter((m) => m.platform === "gemini");
    expect(googleModels).toHaveLength(4);
    const neon = googleModels.find((m) => m.specKey === "gemini-4-neon");
    expect(neon?.model).toBe("google-gemini-4-neon");
    expect(neon?.badges).toContain("预置接入");

    const tested = await testRunwareModel(admin(), {
      model: "google-gemini-4-neon",
    });
    expect(verifyModels).toEqual([
      "google-gemini-4-neon",
      "google:gemini@4-neon",
    ]);
    const verifiedNeon = tested.models.find(
      (m) => m.specKey === "gemini-4-neon",
    );
    expect(verifiedNeon?.model).toBe("google:gemini@4-neon");
    expect(verifiedNeon?.verifiedAt).toBeTruthy();
    expect(verifiedNeon?.badges).not.toContain("预置接入");
  });

  it("uses max_completion_tokens for OpenAI GPT-5/GPT-6/o-series models and retries 400 max_tokens errors", async () => {
    expect(usesMaxCompletionTokens("openai-gpt-6-2-astra")).toBe(true);
    expect(usesMaxCompletionTokens("openai:gpt@6.2-astra")).toBe(true);
    expect(usesMaxCompletionTokens("openai:gpt@6.2-sol")).toBe(true);
    expect(usesMaxCompletionTokens("openai/gpt-5")).toBe(true);
    expect(usesMaxCompletionTokens("o3-mini")).toBe(true);
    expect(usesMaxCompletionTokens("google:gemini@4-argon")).toBe(false);
    expect(usesMaxCompletionTokens("anthropic:claude@sonnet-5.5")).toBe(false);
    expect(usesMaxCompletionTokens("deepseek:v4.1@flash-1017")).toBe(false);
    expect(usesMaxCompletionTokens("openai/gpt-4o")).toBe(false);

    const astraBody = runwareChatBody({
      model: "openai-gpt-6-2-astra",
      max_tokens: 2500,
      messages: [{ role: "user", content: "hi" }],
    });
    expect(astraBody.max_completion_tokens).toBe(2500);
    expect("max_tokens" in astraBody).toBe(false);

    const geminiBody = runwareChatBody({
      model: "google:gemini@4-argon",
      max_tokens: 2500,
      messages: [{ role: "user", content: "hi" }],
    });
    expect(geminiBody.max_tokens).toBe(2500);
    expect("max_completion_tokens" in geminiBody).toBe(false);

    await fixture.db!.query(
      `UPDATE runware_settings
       SET enabled=true,
           api_key_encrypted=$1,
           verified_at=now(),
           catalog_at=now(),
           model_catalog=$2::jsonb`,
      [
        encryptSecret("runware-key-max-completion"),
        JSON.stringify([
          {
            model: "google:gemini@4-argon",
            name: "Gemini 4 Argon",
            type: "chat",
            vision: true,
            tools: true,
            structured: true,
            available: true,
          },
        ]),
      ],
    );

    const row = (
      await fixture.db!.query<Row>("SELECT * FROM runware_settings WHERE id=1")
    ).rows[0];
    const sentPayloads: Row[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body || "{}"));
        sentPayloads.push(body);
        if ("max_tokens" in body) {
          return Response.json(
            {
              error: {
                message:
                  "Unsupported parameter: 'max_tokens' is not supported with this model. Use 'max_completion_tokens' instead.",
              },
            },
            { status: 400 },
          );
        }
        return Response.json({
          id: "rw-retry-ok",
          model: body.model,
          choices: [
            { finish_reason: "stop", message: { content: "ok" } },
          ],
        });
      }),
    );

    const res = await postRunwareChat(
      row,
      {
        model: "google:gemini@4-argon",
        max_tokens: 1800,
        messages: [{ role: "user", content: "hello" }],
      },
      new AbortController().signal,
      "assistant_employee",
    );
    expect(res.ok).toBe(true);
    expect(sentPayloads).toHaveLength(2);
    expect(sentPayloads[0].max_tokens).toBe(1800);
    expect(sentPayloads[1].max_completion_tokens).toBe(1800);
    expect("max_tokens" in sentPayloads[1]).toBe(false);
  });
});
