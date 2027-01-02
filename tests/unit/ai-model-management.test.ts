import { bailianChatModel } from "../../packages/contracts/src/bailian-chat.js";
import { aiFeatures } from "../../packages/contracts/src/ai-management.js";
import {
  bailianChatReady,
  readBailianChat,
  readBailianChatCatalogModels,
  saveBailianChat,
  syncBailianChatModels,
  testBailianChat,
  bailianChatEndpoint,
  bailianChatBody,
} from "../../apps/api/src/modules/workspace/bailian-chat.js";
import { askAssistantModel } from "../../apps/api/src/modules/workspace/assistant-model.js";
import {
  agentModelCandidates,
  publicAgentCatalog,
  readOpenRouterModels,
  resolveAgentModel,
} from "../../apps/api/src/modules/workspace/agent-models.js";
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
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { installAiManagementSchema } from "../fixtures/ai-management-schema.js";
import type { Context } from "../../apps/api/src/core.js";
import type { Tx } from "../../packages/database/src/index.js";

const fixture = vi.hoisted(() => ({ db: null as PGlite | null }));
vi.mock("../../packages/database/src/index.js", async (original) => {
  const real =
    await original<typeof import("../../packages/database/src/index.js")>();
  const wrap = (db: Pick<PGlite, "query">) => ({
    $queryRawUnsafe: async (sql: string, ...params: unknown[]) =>
      sql.includes("pg_advisory_xact_lock")
        ? []
        : (await db.query(sql, params)).rows,
    $executeRawUnsafe: async (sql: string, ...params: unknown[]) =>
      (await db.query(sql, params)).affectedRows || 0,
  });
  return {
    ...real,
    db: {
      $queryRawUnsafe: (sql: string, ...params: unknown[]) =>
        wrap(fixture.db!).$queryRawUnsafe(sql, ...params),
      $executeRawUnsafe: (sql: string, ...params: unknown[]) =>
        wrap(fixture.db!).$executeRawUnsafe(sql, ...params),
      $transaction: (work: (tx: Tx) => Promise<unknown>) =>
        fixture.db!.transaction((tx) => work(wrap(tx) as unknown as Tx)),
    },
  };
});
vi.mock("../../apps/api/src/modules/analytics/secrets.js", () => ({
  encryptionReady: () => true,
  decryptSecret: (key: string) =>
    key === "media-keys"
      ? JSON.stringify({
          XAI_API_KEY: "fixture-xai",
          XYLP_IMAGE_TT25_KEY: "fixture-image",
          BAILIAN_VIDEO_API_KEY: "sk-voice-fixture",
        })
      : "fixture-secret",
  encryptSecret: () => "encrypted",
}));
import {
  aiModelManagement,
  readAssistantPickerManagement,
  saveAiFeatureModel,
  saveAiFeatureModelsBatch,
  saveAssistantPickerManagement,
} from "../../apps/api/src/ai-model-management.js";
import {
  aiFetch,
  providerUsage,
  recordAiReceipt,
} from "../../apps/api/src/ai-metering.js";
import { featureModelRef } from "../../apps/api/src/ai-model-routing.js";
import { connectedModelRefs } from "../../apps/api/src/ai-model-connections.js";
import {
  modelRef,
  resolveFeatureModel,
} from "../../apps/api/src/modules/workspace/agent-models.js";
import { searchAgentWeb } from "../../apps/api/src/modules/workspace/agent-search.js";
import { resolveTeamModel } from "../../apps/api/src/modules/workspace/team-models.js";
import { engineConfig } from "../../apps/api/src/modules/aigc/config.js";
import { teamServiceReady } from "../../apps/api/src/modules/workspace/assistant-team.js";
import { resolveSemanticFollowup } from "../../apps/api/src/modules/workspace/assistant-semantic-intent.js";

const admin = (): Context => ({
  actor: {
    id: "7",
    username: "admin",
    displayName: "Admin",
    permissions: [
      "analytics.read",
      "analytics.manage",
      "aigc.use",
      "aigc.manage",
    ],
    roleCodes: ["SUPER_ADMIN"],
  },
  requestId: randomUUID(),
  key: randomUUID(),
});
const errorCode = (code: string) => ({ response: { error: { code } } });
const query = async (sql: string) =>
  (await fixture.db!.query<Record<string, any>>(sql)).rows;
const json = (body: unknown) =>
  new Response(JSON.stringify(body), {
    headers: { "content-type": "application/json" },
  });
const runwareRef = (actual: string) => `runware/${actual}`;
const vision = "google:gemini@4-neon",
  plain = "deepseek:deepseek-v4.1-flash-1017",
  runwareDefault = "google:gemini@4-carbon";
const runwareCatalog = [
  {
    model: runwareDefault,
    name: "Gemini 4 Carbon",
    type: "chat",
    vision: true,
    tools: true,
    structured: true,
    available: true,
  },
  {
    model: vision,
    name: "Gemini 4 Neon",
    type: "chat",
    vision: true,
    tools: true,
    structured: true,
    available: true,
  },
  {
    model: plain,
    name: "DeepSeek V4.1 Flash 1017",
    type: "chat",
    vision: false,
    tools: true,
    structured: true,
    available: true,
  },
];
const catalogFetch = async (url: string | URL, init?: RequestInit) => {
  if (String(url).endsWith("/models"))
    return json({
      data: String(url).includes("images/")
        ? [
            {
              id: "openai/test-image",
              architecture: {
                output_modalities: ["image"],
                input_modalities: ["text", "image"],
              },
              supported_parameters: { aspect_ratio: { values: ["1:1"] } },
            },
          ]
        : [
            {
              id: vision,
              name: "Vision",
              created: 1,
              architecture: {
                output_modalities: ["text"],
                input_modalities: ["text", "image"],
              },
              supported_parameters: ["tools", "structured_outputs"],
            },
            {
              id: plain,
              name: "Plain",
              created: 2,
              architecture: {
                output_modalities: ["text"],
                input_modalities: ["text"],
              },
              supported_parameters: ["tools"],
            },
          ],
    });
  const body = JSON.parse(String(init?.body));
  return json({
    id: randomUUID(),
    model: body.model,
    choices: [
      {
        finish_reason: "stop",
        message: {
          content: "公开信息",
          annotations: [
            {
              type: "url_citation",
              url_citation: { url: "https://example.com", title: "公开来源" },
            },
          ],
        },
      },
    ],
    usage: {
      prompt_tokens: 12,
      completion_tokens: 3,
      total_tokens: 15,
      cost: 0.00000123,
      currency: "USD",
    },
  });
};
beforeAll(async () => {
  fixture.db = new PGlite();
  await fixture.db.exec(`
    CREATE TABLE users(id bigint PRIMARY KEY); INSERT INTO users VALUES(7);
    CREATE TABLE compass_ai_settings(id int PRIMARY KEY,enabled bool,api_key_encrypted text,verified_at timestamptz,updated_at timestamptz DEFAULT now());
    INSERT INTO compass_ai_settings(id,enabled,api_key_encrypted,verified_at) VALUES(1,true,'shared-key',now()-interval '1 day');
    CREATE TABLE assistant_voice_settings(id int PRIMARY KEY,enabled bool,model text,api_key_encrypted text,verified_at timestamptz,updated_at timestamptz DEFAULT now());
    INSERT INTO assistant_voice_settings(id,enabled,model) VALUES(1,false,'openai/gpt-audio');
    CREATE TABLE assistant_realtime_settings(id int PRIMARY KEY,enabled bool,provider text,api_key_encrypted text,verified_at timestamptz,qwen_api_key_encrypted text,qwen_verified_at timestamptz,qwen_workspace_id text,qwen_free_only_confirmed bool,doubao_api_key_encrypted text,doubao_verified_at timestamptz,updated_at timestamptz DEFAULT now());
    INSERT INTO assistant_realtime_settings(id,enabled,provider) VALUES(1,false,'openai');
    CREATE TABLE aigc_settings(id int PRIMARY KEY,config jsonb,secrets_encrypted text,revision int,updated_at timestamptz DEFAULT now()); INSERT INTO aigc_settings(id,config,secrets_encrypted,revision) VALUES(1,'{}','media-keys',1);
    CREATE TABLE aigc_state(id int PRIMARY KEY,document jsonb); INSERT INTO aigc_state VALUES(1,'{}');
    CREATE TABLE idempotency_records(id bigserial,actor_id bigint,operation text,idempotency_key text,request_hash text,response_status int,response_body jsonb);
    CREATE TABLE audit_logs(id bigserial,actor_id bigint,actor_label text,action text,entity_type text,entity_id bigint,request_id text,before_data jsonb,after_data jsonb,reason text);
  `);
  await installAiManagementSchema(fixture.db);
  await fixture.db.exec(
    await readFile(
      "packages/database/migrations/092_qwen_segmented_voice.sql",
      "utf8",
    ),
  );
  await fixture.db.exec(
    await readFile(
      "packages/database/migrations/139_bailian_segmented_speech.sql",
      "utf8",
    ),
  );
}, 30000);
beforeEach(async () => {
  await fixture.db!.exec(
    "UPDATE agentai_settings SET enabled=false,api_key_encrypted=NULL,verified_at=NULL,model_catalog='[]',catalog_at=NULL,version=0,updated_at=now(); TRUNCATE agentai_model_verifications",
  );
  await fixture.db!.exec(
    "UPDATE bailian_chat_settings SET enabled=false,workspace_id='',api_key_encrypted=NULL,verified_at=NULL,last_test_at=NULL,error_note='',version=0,updated_at=now(); UPDATE assistant_realtime_settings SET qwen_api_key_encrypted=NULL,qwen_workspace_id=''",
  );
  await fixture.db!.exec(
    "UPDATE assistant_voice_settings SET provider='openrouter',enabled=false,qwen_api_key_encrypted=NULL,qwen_verified_at=NULL,qwen_workspace_id=''",
  );
  await fixture.db!.exec(
    "TRUNCATE ai_feature_models,ai_model_usage,idempotency_records,audit_logs; UPDATE compass_ai_settings SET enabled=false,api_key_encrypted=NULL,verified_at=NULL,updated_at=now()",
  );
  await fixture.db!.query(
    "UPDATE runware_settings SET enabled=true,api_key_encrypted='runware-key',verified_at=now()-interval '1 day',catalog_at=now(),model_catalog=$1::jsonb,verified_models='{}'::jsonb,updated_at=now()-interval '1 day'",
    [JSON.stringify(runwareCatalog)],
  );
  vi.stubGlobal("fetch", vi.fn(catalogFetch));
});
afterEach(() => vi.unstubAllGlobals());
afterAll(async () => {
  await fixture.db?.close();
});

async function configureAgentAi(structured = false, tools = false) {
  const model = {
    model: "gpt-6.1-sol",
    name: "Fixture AgentAI",
    type: "chat",
    vision: false,
    available: true,
  };
  await fixture.db!.query(
    "UPDATE agentai_settings SET enabled=true,api_key_encrypted='agentai-key',verified_at=now(),version=1,updated_at=now()-interval '1 hour',catalog_at=now(),model_catalog=$1::jsonb",
    [JSON.stringify([model])],
  );
  await fixture.db!.query(
    "INSERT INTO agentai_model_verifications(model,settings_version,chat_verified_at,tools_verified_at,structured_verified_at) VALUES($1,1,now(),$2,$3)",
    [
      model.model,
      tools ? new Date().toISOString() : null,
      structured ? new Date().toISOString() : null,
    ],
  );
  await fixture.db!.query(
    "INSERT INTO ai_model_usage(id,feature_id,source,model,response_model,status,completed_at) VALUES($1,'assistant_chat','agentai.token6688.com',$2,$2,'success',now())",
    [randomUUID(), model.model],
  );
  return "agentai/" + model.model;
}

describe("AgentAI chat retirement", () => {
  it("excludes AgentAI chat models from all chat and employee options even if legacy DB rows exist", async () => {
    const id = await configureAgentAi(true, true);
    const view = await aiModelManagement(admin());
    for (const feature of [
      "assistant_chat",
      "assistant_employee",
      "assistant_browser",
      "assistant_desktop",
      "assistant_search",
      "assistant_intent",
      "assistant_website",
      "aigc_compile",
    ]) {
      expect(
        view.features
          .find((f) => f.id === feature)!
          .choices.some((c) => c.value === id),
      ).toBe(false);
      await expect(
        saveAiFeatureModel(admin(), { feature, model: id, revision: 0 }),
      ).rejects.toMatchObject(errorCode("AI_MODEL_UNAVAILABLE"));
    }
    expect((await agentModelCandidates()).models.some((m) => m.provider === "agentai")).toBe(false);
    await fixture.db!.exec("UPDATE runware_settings SET enabled=false");
    expect(await teamServiceReady()).toBe(false);
  });

  it("rejects explicit AgentAI chat calls without sending requests to AgentAI or OpenRouter", async () => {
    const id = await configureAgentAi(true, true);
    const network = vi.fn(catalogFetch);
    vi.stubGlobal("fetch", network);
    await expect(
      askAssistantModel(
        admin(),
        {},
        [
          {
            id: randomUUID(),
            role: "user",
            text: "你好",
            createdAt: new Date().toISOString(),
          },
        ],
        undefined,
        "2026-11-16",
        undefined,
        false,
        { model: id },
      ),
    ).rejects.toMatchObject(errorCode("AGENTAI_CHAT_DISABLED"));
    expect(
      network.mock.calls.filter(([url]) =>
        String(url).endsWith("/chat/completions"),
      ),
    ).toHaveLength(0);
  });
});

it("tracks H3 by task id without inventing tokens or currency and does not double count polling", async () => {
  const source = "ws-fixture12345678.cn-beijing.maas.aliyuncs.com";
  vi.stubGlobal("fetch", async () =>
    json({
      request_id: "submission",
      output: { task_id: "h3-task", task_status: "PENDING" },
    }),
  );
  await (
    await aiFetch(
      "aigc_video",
      `https://${source}/api/v1/services/aigc/video-generation/video-synthesis`,
      { method: "POST", body: JSON.stringify({ model: "MiniMax/MiniMax-H3" }) },
    )
  ).json();
  const receipt = {
    request_id: "poll-different-id",
    output: {
      task_id: "h3-task",
      task_status: "SUCCEEDED",
      video_url: "https://media.example.test/video.mp4",
    },
    usage: {
      input_seconds: 3,
      output_seconds: 4,
      image_count: 2,
      total_seconds: 7,
    },
  };
  await recordAiReceipt("aigc_video", source, "MiniMax/MiniMax-H3", receipt);
  await recordAiReceipt("aigc_video", source, "MiniMax/MiniMax-H3", receipt);
  const records = await query(
    "SELECT * FROM ai_model_usage WHERE feature_id='aigc_video'",
  );
  expect(records).toHaveLength(1);
  expect(records[0]).toMatchObject({
    provider_request_id: "h3-task",
    status: "success",
    amount: null,
    total_tokens: null,
    response_model: null,
  });
  expect(Number(records[0].input_video_seconds)).toBe(3);
  expect(Number(records[0].output_video_seconds)).toBe(4);
  expect(Number(records[0].billable_images)).toBe(2);
  vi.stubGlobal("fetch", vi.fn(catalogFetch));
  const video = (await aiModelManagement(admin())).features.find(
    (feature) => feature.id === "aigc_video",
  )!;
  expect(
    video.choices.some((choice) => choice.value === "bailian|minimax-h3"),
  ).toBe(false);
  expect(
    video.choices
      .filter((choice) => choice.value.startsWith("agentai|"))
      .every((choice) => !choice.available),
  ).toBe(true);
  expect(video.usage).toMatchObject({
    requests: 1,
    unknown: 0,
    inputVideoSeconds: 3,
    outputVideoSeconds: 4,
    billableImages: 2,
    totalTokens: null,
    amounts: [],
  });
});
it("keeps retired team and director receipts read-only and outside active model settings", async () => {
  await fixture.db!.exec(`
    INSERT INTO ai_model_usage(id,feature_id,source,model,response_model,status,total_tokens,amount,amount_unit,completed_at) VALUES
    (gen_random_uuid(),'deerflow_team','openrouter.ai','legacy/model','legacy/model','success',10,0.2,'USD',now()),
    (gen_random_uuid(),'mastra_team','openrouter.ai','mastra/model','mastra/model','success',25,0.3,'OpenRouter credits',now()),
    (gen_random_uuid(),'director_storyboard','openrouter.ai','text/model','text/model','success',50,0.4,'USD',now()),
    (gen_random_uuid(),'director_reference','openrouter.ai','vision/model','vision/model','success',35,0.15,'USD',now());
    INSERT INTO ai_model_usage(id,feature_id,source,status) VALUES(gen_random_uuid(),'mastra_team','openrouter.ai','failed');
  `);
  const { features, historicalUsage } = await aiModelManagement(admin());
  expect(
    features.find((f) => f.id === "assistant_employee")!.usage.requests,
  ).toBe(0);
  expect(
    historicalUsage.find((f) => f.id === "deerflow_team")!.usage,
  ).toMatchObject({
    requests: 1,
    totalTokens: 10,
    amounts: [{ unit: "USD", amount: 0.2 }],
  });
  const mastra = historicalUsage.find((f) => f.id === "mastra_team")!;
  expect(mastra.usage).toMatchObject({
    requests: 2,
    failed: 1,
    unknown: 1,
    totalTokens: 25,
    amounts: [{ unit: "OpenRouter credits", amount: 0.3 }],
  });
  expect(historicalUsage.find((f) => f.id === "director_storyboard")?.usage).toMatchObject({
    requests: 1,
    totalTokens: 50,
    amounts: [{ unit: "USD", amount: 0.4 }],
  });
  expect(historicalUsage.find((f) => f.id === "director_reference")?.usage).toMatchObject({
    requests: 1,
    totalTokens: 35,
    amounts: [{ unit: "USD", amount: 0.15 }],
  });
  for (const feature of [
    "assistant_team", "mastra_team", "deerflow_team",
    "director_storyboard", "director_reference", "director_transcription",
    "director_voice_clone", "director_talking_head",
  ]) {
    expect(features.some((f) => f.id === feature)).toBe(false);
    await expect(
      saveAiFeatureModel(admin(), {
        feature,
        model: modelRef(vision),
        revision: 0,
      }),
    ).rejects.toMatchObject(errorCode("VALIDATION_ERROR"));
  }
  await fixture.db!.exec(
    "UPDATE ai_model_usage SET started_at=now()-interval '40 days'",
  );
  const recent = await aiModelManagement(admin(), { days: 30 });
  expect(
    recent.historicalUsage.every((team) => team.usage.requests === 0),
  ).toBe(true);
  const all = await aiModelManagement(admin(), { days: 0 });
  expect(
    all.historicalUsage.find((team) => team.id === "mastra_team")?.usage
      .requests,
  ).toBe(2);
});

describe("connected models in the public chat menu", () => {
  const models = [
    { id: "engine/connected", actual: "google/connected" },
    { id: "engine/other", actual: "openai/other" },
  ];
  beforeEach(async () => {
    await query(
      "UPDATE compass_ai_settings SET enabled=true,api_key_encrypted='shared-key',verified_at=now()-interval '1 day',updated_at=now()-interval '1 day'",
    );
  });
  const receipt = async (
    model: string,
    status: string,
    minutes = 1,
    feature = "assistant_chat",
    source = "openrouter.ai",
  ) => {
    await fixture.db!.query(
      `INSERT INTO ai_model_usage(id,feature_id,source,model,response_model,status,started_at,completed_at)
       VALUES($1::uuid,$2,$3,$4,$4,$5,now()-($6::int*interval '1 minute'),now())`,
      [randomUUID(), feature, source, model, status, minutes],
    );
  };
  it("hides untested models and uses real receipts without sending verification requests", async () => {
    expect(await connectedModelRefs(models)).toEqual(new Set());
    await receipt(models[0].actual, "success");
    expect(await connectedModelRefs(models)).toEqual(new Set([models[0].id]));
    expect(fetch).not.toHaveBeenCalled();
  });
  it("hides a model after its latest failed or unverified response and restores it after success", async () => {
    await receipt(models[0].actual, "success", 5);
    await receipt(models[0].actual, "failed", 3);
    await receipt(models[1].actual, "responded", 1);
    expect(await connectedModelRefs(models)).toEqual(new Set());
    await receipt(models[0].actual, "success", 1);
    expect(await connectedModelRefs(models)).toEqual(new Set([models[0].id]));
  });
  it("rejects stale credentials and receipts from independent audio, AIGC or provider connections", async () => {
    await receipt(models[0].actual, "success", 1500);
    await receipt(models[0].actual, "success", 3, "browser_dictation");
    await receipt(models[0].actual, "success", 2, "aigc_compile");
    await receipt(
      models[0].actual,
      "success",
      1,
      "assistant_chat",
      "api.openai.com",
    );
    await receipt(models[1].actual, "started");
    expect(await connectedModelRefs(models)).toEqual(new Set());
    await receipt(models[0].actual, "success", 1, "compass_analysis");
    expect(await connectedModelRefs(models)).toEqual(new Set([models[0].id]));
    await query("UPDATE compass_ai_settings SET updated_at=now()");
    expect(await connectedModelRefs(models)).toEqual(new Set());
  });
  it.each(["enabled=false", "api_key_encrypted=NULL", "verified_at=NULL"])(
    "hides every model when the shared connection has %s",
    async (setting) => {
      await receipt(models[0].actual, "success");
      await query(`UPDATE compass_ai_settings SET ${setting}`);
      expect(await connectedModelRefs(models)).toEqual(new Set());
    },
  );
});

describe("AI model administration and real routing", () => {
  it("uses provider-reported Bailian enrollment counts and speech characters live in management", async () => {
    const workspace = "ws-voicefixture";
    const host = workspace + ".cn-beijing.maas.aliyuncs.com";
    const root = `https://${host}/api/v1/services/audio/tts/`;
    const model = "cosyvoice-v3.5-flash";
    await fixture.db!.query("UPDATE aigc_settings SET config=$1::jsonb,updated_at=now()-interval '1 minute' WHERE id=1", [
      JSON.stringify({ bailianWorkspaceId: workspace }),
    ]);
    const network = globalThis.fetch;
    globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
      if (String(url) === root + "customization")
        return json({
          request_id: "receipt-enroll",
          output: { voice_id: model + "-sample-123" },
          usage: { count: 1 },
        });
      if (String(url) === root + "SpeechSynthesizer")
        return json({
          request_id: "receipt-speech",
          output: { audio: { url: "http://dashscope-result-bj.oss-cn-beijing.aliyuncs.com/out.mp3?signature=value" }, finish_reason: "stop" },
          usage: { characters: 18 },
        });
      return network(url, init);
    }) as typeof fetch;
    try {
      const send = (feature: "commerce_bailian_voice_enrollment" | "commerce_bailian_speech", path: string, requested: string) =>
        aiFetch(feature, root + path, { method: "POST", body: JSON.stringify({ model: requested }) }).then((r) => r.json());
      await send("commerce_bailian_voice_enrollment", "customization", "voice-enrollment");
      await send("commerce_bailian_speech", "SpeechSynthesizer", model);
      const { features } = await aiModelManagement(admin());
      expect(features.find((f) => f.id === "commerce_bailian_voice_enrollment")).toMatchObject({
        status: "ready", mode: "aigc", usage: { voiceOperations: 1, amounts: [], unknown: 0 },
      });
      expect(features.find((f) => f.id === "commerce_bailian_speech")).toMatchObject({
        status: "ready", usage: { lastModel: model, inputCharacters: 18, voiceOperations: null, amounts: [] },
      });
      expect(JSON.stringify(features)).not.toMatch(/sk-voice-fixture|signature=value/);
    } finally {
      globalThis.fetch = network;
      await fixture.db!.query("UPDATE aigc_settings SET config='{}'::jsonb WHERE id=1");
    }
  });
  it("requires both super admin and analytics management before reading settings", async () => {
    for (const actor of [
      { ...admin().actor, roleCodes: [] },
      { ...admin().actor, permissions: [] },
    ]) {
      await expect(
        aiModelManagement({ ...admin(), actor }),
      ).rejects.toMatchObject(errorCode("FORBIDDEN"));
      await expect(
        saveAiFeatureModel({ ...admin(), actor }, {}),
      ).rejects.toMatchObject(errorCode("FORBIDDEN"));
    }
  });
  it("按需副驾明确听写与电脑识屏的路由边界", async () => {
    const { features } = await aiModelManagement(admin());
    expect(features.find((v) => v.id === "assistant_desktop")?.boundary).toContain("按需副驾");
    expect(features.find((v) => v.id === "assistant_desktop")?.boundary).toContain("物理鼠标落点");
    expect(features.find((v) => v.id === "assistant_desktop")?.boundary).toContain("拦截重复操作");
    expect(features.find((v) => v.id === "assistant_desktop")?.boundary).toContain("补图核验");
    expect(features.find((v) => v.id === "browser_dictation")?.boundary).toContain("语音插话");
    expect(features.find((v) => v.id === "browser_dictation")?.boundary).toContain("小序执行");
  });
  it("工作台目标沿用 AI 员工的实际用量和路由，保留两个直达入口", async () => {
    const rows = (await aiModelManagement(admin())).features.filter(
      (feature) => feature.id === "assistant_employee",
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      href: "/my-workspace?assistant=employees",
      goalHref: "/my-workspace?assistant=goals",
      boundary: expect.stringContaining("预留工作模型预算"),
    });
    expect(rows[0].boundary).toContain("无匹配时不附加");
    expect(rows[0].boundary).toContain("首张试修必须模型验收");
    expect(rows[0].boundary).toContain("逐张精修模板可免规划");
    expect(rows[0].boundary).toContain("区分金额回执与估算");
    expect(rows[0].boundary).toContain("支持逐笔核对");
    expect(rows[0].boundary).toContain("任务地图、交付时间轴和表格图表不调用模型");
    expect(rows[0].boundary).toContain("同站 GPT-6.2 Sol");
    expect(rows[0].boundary).toContain("员工岗位、订阅引擎偏好");
    expect(rows[0].status).toBe("local");
    expect(rows[0].usageNote).toContain("小序多引擎 · 个人订阅");
  });
  it("registers all actual capabilities, exposes safe API sources and distinguishes unknown from zero", async () => {
    const view = await aiModelManagement(admin());
    expect(view.features).toHaveLength(aiFeatures.length);
    expect(
      view.features.find((feature) => feature.id === "assistant_employee"),
    ).toMatchObject({
      href: "/my-workspace?assistant=employees",
      name: "工作台 AI 员工",
    });
    const browser = view.features.find(
      (feature) => feature.id === "assistant_browser",
    )!;
    expect(browser.href).toBe("/my-workspace?assistant=browser");
    expect(browser.choices.map((choice) => choice.value)).toContain(
      runwareRef(vision),
    );
    expect(browser.choices.map((choice) => choice.value)).not.toContain(
      runwareRef(plain),
    );
    expect(browser.boundary).toContain("已移除「云端独立浏览器」");
    expect(browser.boundary).toContain("本地浏览器");
    expect(
      view.features.filter((row) => row.group === "AI 员工"),
    ).toMatchObject([{ id: "assistant_employee", name: "工作台 AI 员工" }]);
    expect(view.features.find((f) => f.id === "compass_analysis")?.href).toBe(
      "/analytics/compass",
    );
    const title = view.features.find((f) => f.id === "product_titles")!;
    expect(title.choices.map((c) => c.value)).toContain(runwareRef(vision));
    expect(title.choices.map((c) => c.value)).not.toContain(runwareRef(plain));
    const chat = view.features.find((f) => f.id === "assistant_chat")!;
    expect(chat.choices.map((c) => c.value)).toContain(runwareRef(vision));
    expect(chat.choices.map((c) => c.value)).toContain(runwareRef(plain));
    expect(chat.boundary).toContain("多模态");
    expect(title.status).toBe("configured");
    expect(title.source).toBe("Runware · https://api.runware.ai/v1");
    expect(title.usage.totalTokens).toBeNull();
    expect(title.usage.amounts).toEqual([]);
    expect(JSON.stringify(view)).not.toMatch(
      /fixture-secret|fixture-xai|fixture-image|shared-key|runware-key|media-keys/,
    );
    const dictation = view.features.find((f) => f.id === "browser_dictation")!;
    expect(dictation.mode).toBe("select");
    expect(dictation.choices.map((c) => c.value)).toContain(runwareRef(vision));
    expect(dictation.choices.map((c) => c.value)).not.toContain(
      runwareRef(plain),
    );
    expect(dictation.status).toBe("configured");
    expect(view.features.find((f) => f.id === "agentai_speech")).toMatchObject({
      mode: "aigc",
      model: "qwen-audio-3.1-tts-plus / cosyvoice-v3.5-plus / cosyvoice-v3.5-flash",
    });
    expect(
      view.features.find((f) => f.id === "agentai_voice_clone"),
    ).toMatchObject({
      mode: "aigc",
      model:
        "voice-enrollment（qwen-audio-3.1-tts-plus / cosyvoice-v3.5-plus / cosyvoice-v3.5-flash）",
    });
    await expect(
      saveAiFeatureModel(admin(), {
        feature: "product_titles",
        model: runwareRef(plain),
        revision: 0,
      }),
    ).rejects.toMatchObject(errorCode("AI_MODEL_UNAVAILABLE"));
    await expect(
      saveAiFeatureModel(admin(), {
        feature: "assistant_browser",
        model: runwareRef(plain),
        revision: 0,
      }),
    ).rejects.toMatchObject(errorCode("AI_MODEL_UNAVAILABLE"));
  });
  it("reports Bailian ASR and TTS independently while preserving historical character usage", async () => {
    await fixture.db!.exec(
      `UPDATE assistant_voice_settings SET enabled=true,provider='bailian',model='qwen-audio-3.1-tts-plus'; UPDATE aigc_settings SET config='{"bailianWorkspaceId":"ws-voicefixture"}'::jsonb,updated_at=now()-interval '1 minute' WHERE id=1`,
    );
    await fixture.db!.query(
      "INSERT INTO ai_model_usage(id,feature_id,source,model,status,input_characters) VALUES($1::uuid,'voice_audio','ws-voicefixture.cn-beijing.maas.aliyuncs.com','qwen3-tts-flash','responded',8)",
      [randomUUID()],
    );
    await fixture.db!.query(
      "INSERT INTO ai_model_usage(id,feature_id,source,model,status,error_code,completed_at) VALUES($1::uuid,'product_titles','api.runware.ai','google:gemini@4-carbon','failed','AI_RESPONSE_INVALID',now()-interval '2 hours')",
      [randomUUID()],
    );
    const view = await aiModelManagement(admin());
    expect(
      view.features.find((f) => f.id === "browser_dictation"),
    ).toMatchObject({
      mode: "select",
      model: "qwen-audio-3.1-asr-flash / qwen3-asr-flash",
      status: "configured",
    });
    const voice = view.features.find((f) => f.id === "voice_audio")!;
    expect(voice.model).toBe(
      "qwen-audio-3.1-tts-plus（朗读） + qwen-audio-3.1-asr-flash / qwen3-asr-flash（转写）",
    );
    expect(voice.status).toBe("configured");
    expect(voice.source).toContain(
      "ws-voicefixture.cn-beijing.maas.aliyuncs.com",
    );
    expect(voice.usage).toMatchObject({
      inputCharacters: 8,
      unknown: 0,
      amounts: [],
    });
    expect(
      view.features.find((f) => f.id === "agentai_speech")?.status,
    ).not.toBe("disabled");
    expect(
      view.features.find((f) => f.id === "agentai_voice_clone")?.status,
    ).not.toBe("disabled");
    expect(
      view.features.find((f) => f.id === "product_titles")?.statusText,
    ).not.toContain("最近调用失败");
    expect(JSON.stringify(view)).not.toMatch(/sk-voice-fixture|qwen-key/);

    await fixture.db!.query(
      "INSERT INTO ai_model_usage(id,feature_id,source,model,status,completed_at) VALUES($1::uuid,'browser_dictation','ws-voicefixture.cn-beijing.maas.aliyuncs.com','qwen-audio-3.1-asr-flash','success',now()+interval '1 minute')",
      [randomUUID()],
    );
    const afterSuccess = await aiModelManagement(admin());
    expect(
      afterSuccess.features.find((f) => f.id === "browser_dictation"),
    ).toMatchObject({
      status: "ready",
      statusText: "最近语音识别成功",
    });
    await fixture.db!.exec(
      "UPDATE aigc_settings SET config='{}'::jsonb WHERE id=1",
    );
  });
  it("changes persisted defaults, enforces compare-and-save, and does not rewrite other functions", async () => {
    const c = admin();
    const input = {
      feature: "product_titles",
      model: runwareRef(vision),
      revision: 0,
    };
    const saved = await saveAiFeatureModel(c, input);
    expect((await resolveFeatureModel("product_titles")).actual).toBe(vision);
    expect(await featureModelRef("compass_analysis")).toBeUndefined();
    expect(await saveAiFeatureModel(c, input)).toEqual(saved);
    await expect(
      saveAiFeatureModel(admin(), { ...input, model: "" }),
    ).rejects.toMatchObject(errorCode("VERSION_CONFLICT"));
    await saveAiFeatureModel(admin(), {
      ...input,
      model: "",
      revision: saved.revision,
    });
    expect((await resolveFeatureModel("product_titles")).actual).toBe(
      runwareDefault,
    );
    expect(await query("SELECT * FROM audit_logs")).toHaveLength(2);
  });
  it("meters the configured intent model and accepts only classifications for the existing target", async () => {
    await saveAiFeatureModel(admin(), {
      feature: "assistant_intent",
      model: runwareRef(vision),
      revision: 0,
    });
    let classification = { intent: "type" };
    let returnedModel = vision;
    const network = vi.fn(async (url: string | URL, init?: RequestInit) => {
      if (!String(url).endsWith("/chat/completions"))
        return catalogFetch(url, init);
      const body = JSON.parse(String(init?.body));
      expect(body.model).toBe(vision);
      expect(body.response_format.type).toBe("json_schema");
      expect(body.tools).toBeUndefined();
      expect(JSON.parse(body.messages[1].content)).toEqual({
        previousTarget: "desktop",
        utterance: "再给它补上「文本」和数字",
      });
      return json({
        id: randomUUID(),
        model: returnedModel,
        choices: [
          {
            finish_reason: "stop",
            message: { content: JSON.stringify(classification) },
          },
        ],
        usage: { prompt_tokens: 14, completion_tokens: 3, total_tokens: 17 },
      });
    });
    vi.stubGlobal("fetch", network);
    const classify = () =>
      resolveSemanticFollowup(
        admin(),
        "再给它补上「内部订单」和9982",
        "desktop",
      );
    expect(await classify()).toBe("type");
    const recorded = await query(
      "SELECT model,total_tokens::text AS total,amount FROM ai_model_usage WHERE feature_id='assistant_intent'",
    );
    expect(recorded).toEqual([{ model: vision, total: "17", amount: null }]);
    classification = { intent: "page" };
    expect(await classify()).toBeUndefined();
    classification = {
      intent: "type",
      command: "untrusted",
    } as typeof classification;
    expect(await classify()).toBeUndefined();
    classification = { intent: "chat" };
    expect(await classify()).toBe("chat");
    returnedModel = "unexpected";
    expect(await classify()).toBeUndefined();
    await fixture.db!.exec("UPDATE runware_settings SET verified_at=NULL");
    network.mockClear();
    expect(await classify()).toBeUndefined();
    expect(network).not.toHaveBeenCalled();
  });
  it("uses the managed search model in the outgoing API body and keeps team defaults independent", async () => {
    const initial = (await aiModelManagement(admin())).features;
    expect(
      initial.find((feature) => feature.id === "assistant_search"),
    ).toMatchObject({
      model: runwareDefault,
      choices: expect.arrayContaining([
        expect.objectContaining({ value: "", label: "系统默认" }),
      ]),
    });
    expect(
      initial.find((feature) => feature.id === "assistant_website")?.model,
    ).toBe("跟随本次对话模型");
    await saveAiFeatureModel(admin(), {
      feature: "assistant_search",
      model: runwareRef(vision),
      revision: 0,
    });
    await searchAgentWeb(
      { api_key_encrypted: "key" },
      runwareDefault,
      '{"query":"公开产品信息"}',
      new AbortController().signal,
      () => false,
    );
    const recorded = await query(
      "SELECT model,total_tokens::text AS total,amount::text AS amount FROM ai_model_usage",
    );
    expect(recorded[0]).toMatchObject({
      model: vision,
      total: "15",
      amount: "0.00000123",
    });
    await saveAiFeatureModel(admin(), {
      feature: "assistant_employee",
      model: runwareRef(vision),
      revision: 0,
    });
    expect((await resolveTeamModel({})).actual).toBe(vision);
    const row = (await aiModelManagement(admin())).features.find(
      (f) => f.id === "assistant_search",
    )!;
    expect(row.status).toBe("ready");
    expect(row.usage.amounts).toEqual([
      { unit: "USD", amount: 0.00000123 },
    ]);
  });
  it("passes AIGC choices into the running engine configuration and rejects missing provider keys", async () => {
    await saveAiFeatureModel(admin(), {
      feature: "aigc_compile",
      model: `runware|${vision}`,
      revision: 0,
    });
    await expect(saveAiFeatureModel(admin(), {
      feature: "aigc_image", model: "tt-image-2.5-token", revision: 0,
    })).rejects.toMatchObject(errorCode("AI_MODEL_UNAVAILABLE"));
    const config = await engineConfig();
    expect(config.managedCompiler).toEqual({
      providerId: "runware",
      model: vision,
    });
    expect(config).not.toHaveProperty("keyframeImageModel");
    expect(config.videoSecrets).not.toHaveProperty("XYLP_IMAGE_TT25_KEY");
    await expect(
      saveAiFeatureModel(admin(), {
        feature: "aigc_compile",
        model: "xhai|gt-6-astra",
        revision: 2,
      }),
    ).rejects.toMatchObject(errorCode("AI_MODEL_UNAVAILABLE"));
  });
});

describe("provider receipts and metering", () => {
  it("passes SSE chunks unchanged and accounts only the final cumulative receipt", async () => {
    const raw =
      'data: {"id":"stream-1","model":"openai/gpt-6.1-sol","usage":{"prompt_tokens":10,"completion_tokens":1,"cost":0.1}}\n\ndata: {"id":"stream-1","usage":{"prompt_tokens":10,"completion_tokens":5,"total_tokens":15,"cost":0.15}}\n\ndata: [DONE]\n\n';
    vi.stubGlobal(
      "fetch",
      async () =>
        new Response(
          new ReadableStream({
            start(controller) {
              for (const piece of [
                raw.slice(0, 41),
                raw.slice(41, 172),
                raw.slice(172),
              ])
                controller.enqueue(new TextEncoder().encode(piece));
              controller.close();
            },
          }),
          { headers: { "content-type": "text/event-stream" } },
        ),
    );
    const response = await aiFetch(
      "assistant_chat",
      "https://openrouter.ai/api/v1/chat/completions",
      {
        method: "POST",
        body: JSON.stringify({
          model: "openai/gpt-6.1-sol",
          messages: [{ content: "private prompt" }],
        }),
      },
    );
    expect(await response.text()).toBe(raw);
    const saved = (await query("SELECT * FROM ai_model_usage"))[0];
    expect(Number(saved.total_tokens)).toBe(15);
    expect(Number(saved.amount)).toBe(0.15);
    expect(saved.status).toBe("success");
    expect(JSON.stringify(saved)).not.toContain("private prompt");
  });
  it("counts a duplicate provider receipt once and updates an asynchronous terminal bill", async () => {
    vi.stubGlobal("fetch", async () =>
      json({
        id: "same-receipt",
        model: "a",
        usage: { total_tokens: 3, cost: 0.02 },
      }),
    );
    for (let i = 0; i < 2; i++)
      await (
        await aiFetch(
          "assistant_chat",
          "https://openrouter.ai/api/v1/chat/completions",
          { body: '{"model":"a"}' },
        )
      ).json();
    expect(
      Number(
        (await query("SELECT sum(amount) AS amount FROM ai_model_usage"))[0]
          .amount,
      ),
    ).toBe(0.02);
    vi.stubGlobal("fetch", async () =>
      json({ task_id: "async-1", state: "pending" }),
    );
    await (
      await aiFetch("aigc_image", "https://media.test/generate", {
        body: '{"model":"image"}',
      })
    ).json();
    await recordAiReceipt("aigc_image", "media.test", "image", {
      task_id: "async-1",
      status: "completed",
      actual_cost_micro_usd: 14000,
    });
    await recordAiReceipt("aigc_image", "media.test", "image", {
      task_id: "async-1",
      status: "completed",
      actual_cost_micro_usd: 14000,
    });
    const rows = await query(
      "SELECT amount::text AS amount,amount_unit FROM ai_model_usage WHERE feature_id='aigc_image'",
    );
    expect(rows).toEqual([{ amount: "0.014", amount_unit: "USD" }]);
  });
  it("keeps unknown, zero, failed, and model mismatches distinct without storing raw errors", async () => {
    expect(
      providerUsage({ usage: { cost: 10 } }, "unknown.test").amount,
    ).toBeNull();
    expect(
      providerUsage({ usage: { total_tokens: 0, cost: 0 } }, "openrouter.ai"),
    ).toMatchObject({ total: 0, amount: 0 });
    vi.stubGlobal("fetch", async () =>
      json({ model: "different", usage: { total_tokens: 2 } }),
    );
    await (
      await aiFetch(
        "assistant_chat",
        "https://openrouter.ai/api/v1/chat/completions",
        { body: '{"model":"requested"}' },
      )
    ).json();
    expect((await query("SELECT status FROM ai_model_usage"))[0].status).toBe(
      "responded",
    );
    vi.stubGlobal(
      "fetch",
      async () => new Response("secret provider error", { status: 401 }),
    );
    await aiFetch(
      "assistant_chat",
      "https://openrouter.ai/api/v1/chat/completions",
    );
    const saved = (
      await query("SELECT * FROM ai_model_usage WHERE status='failed'")
    )[0];
    expect(saved.error_code).toBe("HTTP_401");
    expect(saved.total_tokens).toBeNull();
    expect(JSON.stringify(saved)).not.toContain("secret provider error");
  });
});

describe("Bailian DeepSeek chat (disabled)", () => {
  const workspace = "ws-fixture12345678";
  const modelId = modelRef("bailian/" + bailianChatModel);
  const source = workspace + ".cn-beijing.maas.aliyuncs.com";
  const configure = async (verified = false) => {
    await fixture.db!.query(
      "UPDATE bailian_chat_settings SET enabled=true,workspace_id=$1,api_key_encrypted='bailian-key',verified_at=CASE WHEN $2 THEN now() ELSE NULL END,updated_at=now()-interval '1 minute'",
      [workspace, verified],
    );
  };
  it("isolates credentials, fixes Beijing endpoint and strips OpenRouter-only request fields", () => {
    expect(bailianChatEndpoint(workspace)).toBe(
      "https://" + source + "/compatible-mode/v1/chat/completions",
    );
    expect(() => bailianChatEndpoint("ws-test.evil.test")).toThrow();
    expect(
      bailianChatBody({
        model: "wrong",
        stream: true,
        provider: {},
        plugins: [{}],
        reasoning: {},
        messages: [],
        response_format: { type: "json_schema" },
        tools: [],
      }),
    ).toEqual({
      model: bailianChatModel,
      stream: false,
      enable_thinking: false,
      messages: [],
      response_format: { type: "json_object" },
      tools: [],
    });
  });

  it("blocks saving, syncing, testing and routing Bailian chat even if legacy DB rows exist", async () => {
    await configure(true);
    const spy = vi.fn(catalogFetch);
    vi.stubGlobal("fetch", spy);

    await expect(
      readBailianChat({
        ...admin(),
        actor: { ...admin().actor, roleCodes: [] },
      }),
    ).rejects.toMatchObject(errorCode("FORBIDDEN"));

    expect(bailianChatReady({ enabled: true, workspace_id: workspace, api_key_encrypted: "k", verified_at: new Date() })).toBe(false);
    expect(await readBailianChatCatalogModels()).toEqual([]);
    expect(await readBailianChat(admin())).toMatchObject({
      enabled: false,
      verifiedAt: null,
      models: [],
    });

    await expect(
      saveBailianChat(admin(), {
        version: 0,
        enabled: true,
        workspaceId: workspace,
      }),
    ).rejects.toMatchObject(errorCode("BAILIAN_CHAT_DISABLED"));
    await expect(syncBailianChatModels(admin())).rejects.toMatchObject(
      errorCode("BAILIAN_CHAT_DISABLED"),
    );
    await expect(testBailianChat(admin())).rejects.toMatchObject(
      errorCode("BAILIAN_CHAT_DISABLED"),
    );

    const candidates = await agentModelCandidates();
    expect(candidates.models.some((m) => m.provider === "bailian")).toBe(false);
    expect((await publicAgentCatalog()).models.some((m) => m.id === modelId)).toBe(false);
    const managed = await aiModelManagement(admin());
    expect(
      managed.features.every((f) => !f.choices.some((c) => c.value === modelId)),
    ).toBe(true);

    await expect(
      resolveAgentModel("bailian/" + bailianChatModel),
    ).rejects.toMatchObject(errorCode("BAILIAN_CHAT_DISABLED"));

    await expect(
      askAssistantModel(
        admin(),
        {},
        [
          {
            id: randomUUID(),
            role: "user",
            text: "你好",
            createdAt: new Date().toISOString(),
          },
        ],
        undefined,
        "2026-11-08",
        undefined,
        false,
        { model: "bailian/" + bailianChatModel },
      ),
    ).rejects.toMatchObject(errorCode("BAILIAN_CHAT_DISABLED"));

    expect(
      spy.mock.calls.some(([url]) => String(url).includes("aliyuncs.com")),
    ).toBe(false);

    const orCatalog = await readOpenRouterModels({ forceRefresh: true });
    expect(orCatalog.chatModels.length).toBeGreaterThan(0);
    expect(
      orCatalog.chatModels.every((m) => !m.model.startsWith("bailian")),
    ).toBe(true);
    expect(orCatalog.imageModels.length).toBeGreaterThan(0);
  });

  it("saves unified default model in batch across multiple compatible features", async () => {
    const overview = await aiModelManagement(admin());
    const chat = overview.features.find((f) => f.id === "assistant_chat")!;
    const availableChoice = chat.choices.find(
      (c) => c.value === "" && c.available,
    );
    expect(availableChoice).toBeDefined();

    const batchRes = await saveAiFeatureModelsBatch(admin(), {
      features: [
        "assistant_chat",
        "compass_analysis",
        "assistant_intent",
        "product_ocr",
      ],
      model: "",
    });
    expect(batchRes.updated).toEqual(
      expect.arrayContaining([
        "assistant_chat",
        "compass_analysis",
        "assistant_intent",
      ]),
    );
    expect(batchRes.skipped).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ feature: "product_ocr" }),
      ]),
    );
  });

  it("restricts assistant chat picker list configuration to SUPER_ADMIN and applies custom order to publicAgentCatalog", async () => {
    const regularAdmin: Context = {
      ...admin(),
      actor: {
        ...admin().actor,
        roleCodes: ["ADMIN"],
      },
    };
    await expect(readAssistantPickerManagement(regularAdmin)).rejects.toMatchObject(
      errorCode("FORBIDDEN"),
    );
    await expect(
      saveAssistantPickerManagement(regularAdmin, {
        configured: true,
        allowedModels: ["runware/google:gemini@4-carbon"],
      }),
    ).rejects.toMatchObject(errorCode("FORBIDDEN"));

    const initial = await readAssistantPickerManagement(admin());
    expect(initial.configured).toBe(false);
    const connected = initial.options.filter((opt) => opt.available);
    expect(connected.length).toBeGreaterThanOrEqual(2);

    const chosen = [connected[1].id, connected[0].id];
    const saved = await saveAssistantPickerManagement(admin(), {
      configured: true,
      allowedModels: chosen,
      revision: initial.revision,
    });
    expect(saved.configured).toBe(true);
    expect(saved.allowedModels).toEqual(chosen);

    const customCatalog = await publicAgentCatalog();
    expect(customCatalog.pickerConfigured).toBe(true);
    expect(customCatalog.models.map((m) => m.id)).toEqual(chosen);

    const reset = await saveAssistantPickerManagement(admin(), {
      configured: false,
      allowedModels: [],
      revision: saved.revision,
    });
    expect(reset.configured).toBe(false);
    const defaultCatalog = await publicAgentCatalog();
    expect(defaultCatalog.pickerConfigured).toBeUndefined();
  });
});
