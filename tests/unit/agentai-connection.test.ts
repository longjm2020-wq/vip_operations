import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  it,
  vi,
} from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { randomUUID } from "node:crypto";
import type { Context } from "../../apps/api/src/core.js";
import type { Tx } from "../../packages/database/src/index.js";
import { installAiManagementSchema } from "../fixtures/ai-management-schema.js";
const fixture = vi.hoisted(() => ({ db: null as PGlite | null }));
vi.mock("../../packages/database/src/index.js", async (original) => {
  const real =
    await original<typeof import("../../packages/database/src/index.js")>();
  const wrap = (db: Pick<PGlite, "query">) => ({
    $queryRawUnsafe: async (sql: string, ...args: unknown[]) =>
      sql.includes("pg_advisory_xact_lock")
        ? []
        : (await db.query(sql, args)).rows,
    $executeRawUnsafe: async (sql: string, ...args: unknown[]) =>
      (await db.query(sql, args)).affectedRows || 0,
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
  agentaiBaseUrl,
  agentaiEndpoint,
  agentaiReady,
  agentaiConnection,
  readAgentAi,
  saveAgentAi,
  syncAgentAiModels,
  testAgentAiModel,
  postAgentAiChat,
  agentaiChatBody,
  normalizeAgentAiCatalog,
  normalizeAgentAiPrices,
  refreshAgentAiPrices,
} from "../../apps/api/src/modules/workspace/agentai-connection.js";
import { connectedModelRefs } from "../../apps/api/src/ai-model-connections.js";
import {
  agentaiAllowedModels,
  canonicalAgentAiModel,
} from "../../packages/contracts/src/agentai-policy.js";
import {
  publicAgentCatalog,
  resolveAgentModel,
  resolveChatModel,
} from "../../apps/api/src/modules/workspace/agent-models.js";
const key = "fixture-agentai-key-not-a-real-key";
const admin = (): Context => ({
  actor: {
    id: "7",
    username: "admin",
    displayName: "Admin",
    permissions: ["analytics.manage"],
    roleCodes: ["SUPER_ADMIN"],
  },
  requestId: randomUUID(),
  key: randomUUID(),
});
const error = (code: string) => ({ response: { error: { code } } });
const query = async (sql: string) =>
  (await fixture.db!.query<Record<string, any>>(sql)).rows;
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
const logical = {
  models: [
    {
      id: "gpt-6.1-sol",
      public_id: "gt-6.1-sol",
      display_name: "Disabled Chat Model",
      category: "chat",
      available: true,
      capabilities: ["text"],
    },
    {
      id: "gpt-image-2.6-flare",
      category: "image",
      available: true,
      capabilities: ["image"],
      param_schema: {
        images: {
          type: "upload",
          max_items: 2,
          min_edge_px: 256,
          available_when: { mode: ["reference"] },
        },
      },
    },
    {
      id: "wan-3-0",
      public_id: "wan-3-0",
      display_name_zh: "Wan 3.0",
      category: "video",
      available: true,
      capabilities: ["video"],
      param_schema: {
        mode: { enum: ["reference", "first-frame"] },
      },
    },
    {
      id: "kling-v4",
      public_id: "kling-v4",
      display_name_zh: "可灵 4.0",
      category: "video",
      available: true,
      capabilities: ["video"],
      param_schema: {
        mode: { enum: ["reference"] },
      },
    },
    {
      id: "retired-model",
      category: "video",
      available: true,
      deprecated: true,
      capabilities: ["video"],
    },
  ],
};
let posted: Record<string, any>[];
async function network(url: string | URL, init?: RequestInit) {
  const target = String(url);
  if (target.startsWith("https://openrouter.ai/api/v1/"))
    return json({ data: [] });
  expect(init?.redirect).toBe("error");
  if (target === agentaiBaseUrl + "/models") {
    expect(new Headers(init?.headers).get("authorization")).toBe(
      "Bearer " + key,
    );
    return json({
      data: logical.models.map((m) => ({ id: m.id, public_id: m.public_id })),
    });
  }
  if (target === agentaiBaseUrl + "/logical-models") {
    expect(new Headers(init?.headers).has("authorization")).toBe(false);
    return json(logical);
  }
  if (target === agentaiBaseUrl + "/skills/pricing?status=active")
    return json({
      generated_at: "2026-11-18T12:00:00Z",
      models: [
        {
          name: "wan-3-0",
          channel_groups: [
            {
              is_active: true,
              billing_unit: "per_second",
              billing_method: "按秒",
              user_price_rmb: 2.5,
              billed_seconds: 5,
              stats_source: "estimate",
              success_rate_24h: 95,
              avg_response_seconds: 0,
            },
          ],
        },
      ],
    });
  posted.push({ target, body: init?.body });
  return json({ ok: true });
}
async function ready() {
  await saveAgentAi(admin(), { version: 0, enabled: true, apiKey: key });
  return syncAgentAiModels(admin());
}
beforeAll(async () => {
  fixture.db = new PGlite();
  await fixture.db
    .exec(`CREATE TABLE users(id bigint PRIMARY KEY); INSERT INTO users VALUES(7);
    CREATE TABLE compass_ai_settings(id int PRIMARY KEY,enabled bool,api_key_encrypted text,verified_at timestamptz,updated_at timestamptz DEFAULT now());
    INSERT INTO compass_ai_settings VALUES(1,true,'unrelated-credential',now(),now());
    CREATE TABLE idempotency_records(id bigserial,actor_id bigint,operation text,idempotency_key text,request_hash text,response_status int,response_body jsonb);
    CREATE TABLE audit_logs(id bigserial,actor_id bigint,actor_label text,action text,entity_type text,entity_id text,request_id text,before_data jsonb,after_data jsonb,reason text);`);
  await installAiManagementSchema(fixture.db);
}, 30000);
beforeEach(async () => {
  vi.stubEnv("COMPASS_MAIL_KEY", "11".repeat(32));
  posted = [];
  vi.stubGlobal("fetch", vi.fn(network));
  await fixture.db!.exec(
    "TRUNCATE agentai_model_verifications,ai_model_usage,idempotency_records,audit_logs; UPDATE agentai_settings SET enabled=false,api_key_encrypted=NULL,verified_at=NULL,version=0,error_note='',catalog_at=NULL,model_catalog='[]',last_test_at=NULL,model_prices='[]',prices_at=NULL,prices_etag=NULL,prices_generated_at=NULL,prices_error_note='',prices_refresh_started_at=NULL,updated_at=now()",
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});
afterAll(async () => {
  await fixture.db?.close();
});

it("saves a separate encrypted credential with version checks, never marks a save verified or returns credentials", async () => {
  const c = admin();
  const saved = await saveAgentAi(c, {
    version: 0,
    enabled: true,
    apiKey: key,
  });
  expect(saved).toMatchObject({
    version: 1,
    enabled: true,
    apiKeyConfigured: true,
    verifiedAt: null,
  });
  expect(saved.models.some((m) => m.type === "chat" || m.type === "audio")).toBe(
    false,
  );
  expect(saved.models.some((m) => m.type === "video")).toBe(true);
  expect(JSON.stringify(saved)).not.toContain(key);
  const [stored] = await query(
    "SELECT api_key_encrypted FROM agentai_settings",
  );
  expect(stored.api_key_encrypted).not.toBe(key);
  expect(JSON.stringify(await query("SELECT * FROM audit_logs"))).not.toContain(
    key,
  );
  expect(
    (await query("SELECT api_key_encrypted FROM compass_ai_settings"))[0]
      .api_key_encrypted,
  ).toBe("unrelated-credential");
  expect(
    await saveAgentAi(c, { version: 0, enabled: true, apiKey: key }),
  ).toEqual(saved);
  await expect(
    saveAgentAi(admin(), { version: 0, enabled: true }),
  ).rejects.toMatchObject(error("VERSION_CONFLICT"));
  await expect(
    readAgentAi({ ...admin(), actor: { ...admin().actor, roleCodes: [] } }),
  ).rejects.toMatchObject(error("FORBIDDEN"));
  expect(posted).toEqual([]);
});
it("authenticated catalog sync filters out chat/audio and preserves exact public media constraints", async () => {
  const saved = await ready();
  expect(saved.verifiedAt).toBeTruthy();
  expect(saved.models.map((m) => m.model)).toEqual([
    "gpt-image-2.6-flare",
    "wan-3-0",
    "kling-v4",
  ]);
  expect(
    saved.models.every(
      (m) => !m.chatVerifiedAt && !m.toolsVerifiedAt && !m.structuredVerifiedAt,
    ),
  ).toBe(true);
  expect(
    saved.models.find((m) => m.model === "gpt-image-2.6-flare")?.paramSchema,
  ).toMatchObject({
    images: { min_edge_px: 256, available_when: { mode: ["reference"] } },
  });
  expect(await query("SELECT * FROM ai_model_usage")).toEqual([]);
  expect(agentaiReady(await agentaiConnection())).toBe(true);
  await expect(resolveChatModel("agentai/gpt-6.1-sol")).rejects.toMatchObject(
    error("AGENTAI_MODEL_UNAVAILABLE"),
  );
  await expect(resolveChatModel("agentai/missing-model")).rejects.toMatchObject(
    error("AGENTAI_MODEL_UNAVAILABLE"),
  );
  expect(posted).toEqual([]);
});
it("rejects AgentAI chat testing and chat completion calls without hitting provider", async () => {
  await ready();
  const s = await agentaiConnection();
  const signal = new AbortController().signal;
  await expect(
    testAgentAiModel(admin(), { model: "gpt-6.1-sol", capability: "chat" }),
  ).rejects.toMatchObject(error("AGENTAI_CHAT_DISABLED"));
  await expect(
    postAgentAiChat(
      s,
      { model: "gpt-6.1-sol", messages: [{ role: "user", content: "hello" }] },
      signal,
    ),
  ).rejects.toMatchObject(error("AGENTAI_CHAT_DISABLED"));
  await expect(
    resolveAgentModel("agentai/gpt-6.1-sol", "compass_analysis"),
  ).rejects.toMatchObject(error("MODEL_UNAVAILABLE"));
  const catalog = await publicAgentCatalog();
  expect(catalog.models.some((m) => m.id.startsWith("agentai/"))).toBe(false);
  expect([...(await connectedModelRefs([{ id: "agentai/gpt-6.1-sol", actual: "gpt-6.1-sol", provider: "agentai" }]))]).toEqual([]);
  expect(posted).toEqual([]);
});
it("strips provider-specific fields in agentaiChatBody helper and invalidates verification on key change", async () => {
  await ready();
  const body = {
    model: "gpt-6.1-sol",
    messages: [{ role: "user", content: "hello" }],
    provider: { secret: "never" },
    plugins: ["web"],
    reasoning: { effort: "high" },
    strategy: "expensive",
    stream: true,
  };
  expect(agentaiChatBody(body)).toEqual({
    model: "gpt-6.1-sol",
    messages: body.messages,
    stream: false,
    strategy: "balanced",
  });
  await saveAgentAi(admin(), {
    version: 1,
    enabled: true,
    apiKey: "fixture-new-agentai-key-not-real",
  });
  const state = await readAgentAi(admin());
  expect(state.verifiedAt).toBeNull();
  expect(state.models.every((m) => !m.chatVerifiedAt)).toBe(true);
});
it("imports catalog names without guessing capabilities or accepting URL-like identifiers", () => {
  expect(
    normalizeAgentAiCatalog({
      models: [
        ...logical.models,
        { id: "https://evil.test", category: "video", available: true },
      ],
    }).map((m) => m.model),
  ).toEqual(["gpt-image-2.6-flare", "wan-3-0", "kling-v4"]);
});

it("supports curated 23 media models and dynamic image/video catalogs while blocking chat and audio", async () => {
  expect(agentaiAllowedModels).toHaveLength(23);
  expect(new Set(agentaiAllowedModels.map((m) => m.model)).size).toBe(23);
  expect(agentaiAllowedModels.every((m) => m.type === "image" || m.type === "video")).toBe(true);
  expect(canonicalAgentAiModel("agentai/mu-video")).toBe("muse-video");
  expect(canonicalAgentAiModel("agentai/gk-imagine-1.5")).toBe("grok-imagine-1.5");
  expect(canonicalAgentAiModel("agentai/vo-4-omni")).toBe("veo-4-omni");
  expect(canonicalAgentAiModel("agentai/gm-nb-2.1-image")).toBe(
    "gemini-nano-banana-2.1-image",
  );
  expect(canonicalAgentAiModel("agentai/brand-new-model-2026")).toBe(
    "brand-new-model-2026",
  );
  expect(canonicalAgentAiModel("https://evil.test/model")).toBeUndefined();
  const initial = await readAgentAi(admin());
  expect(initial.models).toHaveLength(23);
  expect(initial.models.some((m) => m.type === "audio" || m.type === "chat")).toBe(
    false,
  );

  const normalized = normalizeAgentAiCatalog(
    {
      models: [
        ...logical.models,
        {
          id: "brand-new-chat-v2",
          public_id: "brand-new-chat-v2",
          display_name_zh: "全新推理 V2",
          category: "chat",
          available: true,
          capabilities: ["vision"],
        },
        {
          id: "brand-new-image-v2",
          category: "image",
          available: true,
          param_schema: { mode: { enum: ["multi-reference"] } },
        },
        {
          id: "brand-new-video-v2",
          category: "video",
          available: true,
          param_schema: { mode: { enum: ["reference"] } },
        },
        {
          id: "brand-new-audio-unsupported",
          category: "audio",
          available: true,
        },
        {
          id: "deprecated-video",
          category: "video",
          available: true,
          deprecated: true,
        },
        {
          id: "unauthorized-video",
          category: "video",
          available: true,
        },
      ],
    },
    new Set([
      "gpt-6.1-sol",
      "gpt-image-2.6-flare",
      "wan-3-0",
      "kling-v4",
      "brand-new-chat-v2",
      "brand-new-image-v2",
      "brand-new-video-v2",
      "brand-new-audio-unsupported",
      "deprecated-video",
    ]),
  );
  expect(normalized.map((m) => m.model)).toEqual([
    "gpt-image-2.6-flare",
    "wan-3-0",
    "kling-v4",
    "brand-new-image-v2",
    "brand-new-video-v2",
  ]);

  await ready();
  await fixture.db!.query(
    "UPDATE agentai_settings SET model_catalog=model_catalog || $1::jsonb",
    [
      JSON.stringify([
        {
          model: "brand-new-chat-v2",
          publicId: "brand-new-chat-v2",
          name: "全新推理 V2",
          type: "chat",
          available: true,
          vision: true,
        },
        {
          model: "brand-new-video-v2",
          publicId: "brand-new-video-v2",
          name: "全新视频 V2",
          type: "video",
          available: true,
        },
        {
          model: "wan-3-0",
          name: "Wrong modality",
          type: "audio",
          available: true,
        },
      ]),
    ],
  );
  expect((await readAgentAi(admin())).models.map((m) => m.model)).toEqual([
    "gpt-image-2.6-flare",
    "wan-3-0",
    "kling-v4",
    "brand-new-video-v2",
  ]);
  expect(posted).toHaveLength(0);
});

it("keeps conditional schema choices and mode/quality limits intact", () => {
  const schema = {
    size: {
      type: "enum",
      enum: ["1K", "2K"],
      options: [{ value: "2K", available_when: { aspect_ratio: ["1:1"] } }],
    },
    quality: {
      type: "multi_enum",
      enum_values_by_quality: { flash: ["720p"] },
      exclusive_options: ["fast", "full"],
    },
  };
  const normalized = normalizeAgentAiCatalog({
    models: [
      {
        id: "gt-image-2.6-sunburst",
        category: "image",
        available: true,
        param_schema: schema,
        capabilities: [],
      },
    ],
  });
  expect(normalized[0]).toMatchObject({
    model: "gpt-image-2.6-sunburst",
    paramSchema: schema,
  });
});

it("parses account prices by channel billing instead of modality and labels unmeasured statistics honestly", () => {
  const models = normalizeAgentAiPrices({
    generated_at: "2026-11-18T12:00:00Z",
    models: [
      {
        name: "gt-image-2.6-sunburst",
        channel_groups: [
          {
            is_active: true,
            billing_unit: "token",
            billing_method: "按token",
            user_price_rmb: 0.02,
            user_price_per_million_input_rmb: 2,
            user_price_per_million_output_rmb: 10,
            stats_source: "estimate",
            success_rate_24h: 95,
            avg_response_seconds: 0,
          },
          {
            is_active: true,
            billing_unit: "per_call",
            user_price_rmb: 0,
            stats_source: "live",
            success_rate_24h: 97,
            avg_response_seconds: 12,
          },
          { is_active: false, billing_unit: "per_call", user_price_rmb: 0.001 },
        ],
      },
      {
        name: "speech-2.8",
        channel_groups: [
          {
            is_active: true,
            billing_unit: "token",
            user_price_per_million_output_rmb: 500,
            stats_source: "live",
            success_rate_24h: 200,
            avg_response_seconds: -1,
          },
        ],
      },
      {
        name: "seedance-2-5-promo",
        channel_groups: [
          {
            is_active: true,
            billing_unit: "per_second",
            user_price_rmb: 10,
            billed_seconds: 20,
          },
        ],
      },
      { name: "not-selected", channel_groups: [] },
    ],
  });
  expect(models).toHaveLength(3);
  expect(models[0].pricing.channels).toHaveLength(2);
  expect(models[0].pricing.channels[0]).toMatchObject({
    billingUnit: "token",
    inputPerMillionRmb: 2,
    outputPerMillionRmb: 10,
    defaultTotalRmb: 0.02,
    statsSource: "estimate",
    successRate24h: null,
    avgResponseSeconds: null,
  });
  expect(models[0].pricing.channels[1]).toMatchObject({
    defaultTotalRmb: 0,
    statsSource: "live",
    successRate24h: 97,
    avgResponseSeconds: 12,
  });
  expect(models[1].pricing.channels[0]).toMatchObject({
    billingUnit: "token",
    inputPerMillionRmb: null,
    successRate24h: null,
    avgResponseSeconds: null,
  });
  expect(models[2].pricing.channels[0]).toMatchObject({
    defaultTotalRmb: 10,
    billedSeconds: 20,
  });
});

it("uses the private five-minute price cache and ETag without generating content", async () => {
  const saved = await ready();
  const wan = saved.models.find((m) => m.model === "wan-3-0");
  expect(wan?.pricing?.channels[0]).toMatchObject({
    defaultTotalRmb: 2.5,
    billedSeconds: 5,
    statsSource: "estimate",
    successRate24h: null,
  });
  const fetcher = vi.mocked(fetch);
  const calls = fetcher.mock.calls.length;
  await refreshAgentAiPrices(admin());
  expect(fetcher.mock.calls).toHaveLength(calls);
  await fixture.db!.exec(
    `UPDATE agentai_settings SET prices_at=now()-interval '6 minutes',prices_refresh_started_at=now()-interval '6 minutes',prices_etag='"private-version"'`,
  );
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url, init) => {
      expect(new Headers(init?.headers).get("if-none-match")).toBe(
        '"private-version"',
      );
      expect(new Headers(init?.headers).get("authorization")).toBe(
        "Bearer " + key,
      );
      return new Response(null, { status: 304 });
    }),
  );
  const refreshed = await refreshAgentAiPrices(admin());
  expect(refreshed.models.find((m) => m.model === "wan-3-0")?.pricing).toEqual(
    wan?.pricing,
  );
  expect(refreshed.pricesErrorNote).toBe("");
  expect(posted).toHaveLength(0);
});

it("a failed price refresh preserves directory, and a late response cannot attach prices to a new key", async () => {
  await ready();
  const stale = async () =>
    fixture.db!.exec(
      "UPDATE agentai_settings SET prices_at=now()-interval '6 minutes',prices_refresh_started_at=now()-interval '6 minutes'",
    );
  await stale();
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => json({ error: { message: key } }, 503)),
  );
  await expect(refreshAgentAiPrices(admin())).rejects.toMatchObject(
    error("AGENTAI_REQUEST_FAILED"),
  );
  const state = await readAgentAi(admin());
  expect(state.verifiedAt).toBeTruthy();
  expect(state.pricesErrorNote).toBeTruthy();
  expect(JSON.stringify(state)).not.toContain(key);
  await stale();
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => {
      await saveAgentAi(admin(), {
        version: 1,
        enabled: true,
        apiKey: "fixture-replacement-key-no-real-secret",
      });
      return json({
        models: [
          {
            name: "wan-3-0",
            channel_groups: [{ is_active: true, user_price_rmb: 1 }],
          },
        ],
      });
    }),
  );
  await expect(refreshAgentAiPrices(admin())).rejects.toMatchObject(
    error("VERSION_CONFLICT"),
  );
  const replaced = await readAgentAi(admin());
  expect(replaced.pricesAt).toBeNull();
  expect(replaced.models.every((m) => !m.pricing)).toBe(true);
  expect(replaced.verifiedAt).toBeNull();
});
