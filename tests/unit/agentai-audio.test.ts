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
import { readFile } from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import type { Context } from "../../apps/api/src/core.js";
import type { Tx } from "../../packages/database/src/index.js";
import { installAiManagementSchema } from "../fixtures/ai-management-schema.js";
const fixture = vi.hoisted(() => ({
  db: null as PGlite | null,
  address: "1.1.1.1",
  downloads: 0,
  pinned: "",
  redirect: "",
  addresses: null as { address: string; family: number }[] | null,
  attempted: [] as string[],
  failures: [] as string[],
  hang: false,
  dnsHang: false,
  bodyHang: false,
  redirects: [] as string[],
  responseDelays: [] as number[],
}));
vi.mock("node:dns/promises", () => ({
  lookup: async () =>
    fixture.dnsHang
      ? new Promise<never>(() => {})
      : fixture.addresses || [{ address: fixture.address, family: 4 }],
}));
vi.mock("node:https", async () => {
  const { EventEmitter } = await import("node:events");
  const { Readable } = await import("node:stream");
  return {
    request: (
      _url: unknown,
      options: Record<string, any>,
      receive: (response: unknown) => void,
    ) => {
      fixture.downloads++;
      options.lookup(
        "audio.real-cdn.net",
        { all: true },
        (_error: unknown, result: { address: string }[]) => {
          fixture.pinned = result[0].address;
          fixture.attempted.push(result[0].address);
        },
      );
      expect(options.agent).toBe(false);
      expect(options.headers.authorization).toBeUndefined();
      const req = new EventEmitter() as any;
      req.destroy = (error: Error) => {
        req.emit("error", error);
      };
      req.end = () => {
        if (fixture.hang) return;
        if (fixture.failures.includes(fixture.pinned)) {
          req.emit(
            "error",
            Object.assign(Error("fixture transport failure"), {
              code: "ECONNREFUSED",
            }),
          );
          return;
        }
        const socket = new EventEmitter();
        req.emit("socket", socket);
        socket.emit("secureConnect");
        const nextRedirect = fixture.redirects.shift() || fixture.redirect;
        const receiveResponse = () => {
          const response = fixture.bodyHang
            ? (new Readable({ read() {} }) as any)
            : (Readable.from([Buffer.from("ID3returned audio")]) as any);
          response.statusCode = nextRedirect ? 302 : 200;
          response.headers = nextRedirect
            ? { location: nextRedirect }
            : { "content-type": "audio/mpeg" };
          receive(response);
        };
        const delay = fixture.responseDelays.shift() || 0;
        if (delay) setTimeout(receiveResponse, delay);
        else receiveResponse();
      };
      return req;
    },
  };
});
vi.mock("../../packages/database/src/index.js", async (original) => {
  const real =
    await original<typeof import("../../packages/database/src/index.js")>();
  const wrap = (database: Pick<PGlite, "query">) => ({
    $queryRawUnsafe: async (sql: string, ...args: unknown[]) =>
      sql.includes("pg_advisory_xact_lock")
        ? []
        : (await database.query(sql, args)).rows,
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
import { encryptSecret } from "../../apps/api/src/modules/analytics/secrets.js";
import {
  advanceCommerceSpeech,
  agentAiAudioResult,
  audioParams,
  commerceClonedVoices,
  createAgentAiSpeech,
  createAgentAiVoice,
  downloadAgentAiAudio,
  estimateAgentAiAudio,
  inspectVoiceSample,
  readAgentAiAudio,
  refreshAgentAiAudio,
  safeAudioUrl,
  syncAgentAiVoices,
} from "../../apps/api/src/modules/workspace/agentai-audio.js";
const key = "fixture-audio-key-not-real";
const admin = (id = "7"): Context => ({
  actor: {
    id,
    username: "admin",
    displayName: "Admin",
    permissions: ["analytics.manage"],
    roleCodes: ["SUPER_ADMIN"],
  },
  requestId: randomUUID(),
  key: randomUUID(),
});
const input = (model = "doubao-tts-2.0") => ({
  model,
  input: "语音制作测试",
  voice:
    model === "speech-2.8" ? "female-tianmei" : "zh_female_vv_uranus_bigtts",
});
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
const query = async (sql: string, args: unknown[] = []) =>
  (await fixture.db!.query<Record<string, any>>(sql, args)).rows;
let calls: { url: string; init: RequestInit }[];
let quoteResponse: Record<string, any>;
let submit: (url: string, init: RequestInit) => Promise<Response>;
let poll: Record<string, any>;
const taskId = "audio-task-123";
async function network(url: string | URL, init: RequestInit = {}) {
  const target = String(url);
  calls.push({ url: target, init });
  expect(init.redirect).toBe("error");
  expect(new Headers(init.headers).get("authorization")).toBe("Bearer " + key);
  expect(new Headers(init.headers).get("x-schedule-strategy")).toBe("balanced");
  if (target.endsWith("/v1/pricing-estimate")) return json(quoteResponse);
  if (target.includes("/v1/tasks/")) return json(poll);
  if (target.includes("/v1/audio/voices/"))
    return json({ id: "omfvc_own_voice", name: "我的音色", status: "ready" });
  return submit(target, init);
}
beforeAll(async () => {
  fixture.db = new PGlite();
  await fixture.db.exec(
    "CREATE TABLE users(id bigint PRIMARY KEY); INSERT INTO users VALUES(7),(8)",
  );
  // Load the production DDL: a text-only entity_id fixture masked UUID writes.
  const initial = await readFile(
    "packages/database/migrations/001_initial.sql",
    "utf8",
  );
  const auditDdl = initial.match(/CREATE TABLE audit_logs \([\s\S]*?\);/)?.[0];
  if (!auditDdl) throw Error("Production audit schema missing");
  await fixture.db.exec(auditDdl);
  await installAiManagementSchema(fixture.db);
  const migration = await readFile(
    "packages/database/migrations/107_agentai_audio.sql",
    "utf8",
  );
  await fixture.db.exec(migration);
  await fixture.db.exec(migration);
}, 30000);
beforeEach(async () => {
  vi.stubEnv("COMPASS_MAIL_KEY", "11".repeat(32));
  await fixture.db!.exec(
    "TRUNCATE agentai_audio_tasks,agentai_audio_quotes,agentai_audio_voices,ai_model_usage,audit_logs",
  );
  await fixture.db!.query(
    "UPDATE agentai_settings SET enabled=true,verified_at=now(),version=1,api_key_encrypted=$1,model_catalog=$2::jsonb,catalog_at=now()",
    [
      encryptSecret(key),
      JSON.stringify(
        ["speech-2.8", "doubao-tts-2.0"].map((model) => ({
          model,
          available: true,
          type: "audio",
        })),
      ),
    ],
  );
  calls = [];
  fixture.address = "1.1.1.1";
  fixture.downloads = 0;
  fixture.pinned = "";
  fixture.redirect = "";
  fixture.addresses = null;
  fixture.attempted = [];
  fixture.failures = [];
  fixture.hang = false;
  fixture.dnsHang = false;
  fixture.bodyHang = false;
  fixture.redirects = [];
  fixture.responseDelays = [];
  quoteResponse = {
    effective_total_rmb: 0.1,
    max_effective_total_rmb: 0.15,
    required_freeze_rmb: 0.15,
  };
  submit = async () =>
    json(
      { task_id: taskId, status: "processing", model: "doubao-tts-2.0" },
      202,
    );
  poll = {
    id: taskId,
    model: "doubao-tts-2.0",
    status: "processing",
    is_final: false,
  };
  vi.stubGlobal("fetch", vi.fn(network));
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});
afterAll(async () => {
  await fixture.db?.close();
});
const error = (code: string) => ({ response: { error: { code } } });
const insertCompletedTask = async (
  c: Context,
  outputUrl = "https://audio.real-cdn.net/result.mp3",
) => {
  const id = randomUUID();
  await fixture.db!.query(
    `INSERT INTO public.agentai_audio_tasks
    (id,actor_id,request_id,request_hash,settings_version,credential_encrypted,kind,model,name,status,characters,output_url)
    VALUES ($1::uuid,$2::bigint,$3::uuid,$4,1,$5,'speech','doubao-tts-2.0','豆包语音合成','completed',6,$6)`,
    [id, c.actor.id, randomUUID(), id, encryptSecret(key), outputUrl],
  );
  return { id };
};

it("disables AgentAI audio models without issuing external requests and returns empty commerce cloned voices", async () => {
  const c = admin();
  c.actor.permissions = ["aigc.use", "analytics.manage"];
  const fingerprint = createHash("sha256").update(key).digest("hex");
  await fixture.db!.query(
    `INSERT INTO public.agentai_audio_voices
    (id,actor_id,settings_version,name,status,credential_fingerprint)
    VALUES ('ready-voice',7,1,'口播主播','ready',$1)`,
    [fingerprint],
  );
  await fixture.db!.query(
    `INSERT INTO public.agentai_audio_tasks
    (id,actor_id,request_id,request_hash,settings_version,credential_encrypted,kind,model,name,status,characters,created_at)
    VALUES ($1::uuid,7,$2::uuid,'hash',1,$3,'speech','doubao-tts-2.0','历史任务','submitting',6,now()-interval '3 minutes')`,
    [randomUUID(), randomUUID(), encryptSecret(key)],
  );

  const state = await readAgentAiAudio(c);
  expect(state.ready).toBe(false);
  expect(state.voices).toEqual([]);
  expect(state.tasks[0].status).toBe("uncertain");
  expect(await commerceClonedVoices(c.actor)).toEqual([]);

  await expect(estimateAgentAiAudio(c, input())).rejects.toMatchObject(
    error("AGENTAI_AUDIO_DISABLED"),
  );
  await expect(
    createAgentAiSpeech(c, { quoteId: randomUUID(), requestId: randomUUID() }),
  ).rejects.toMatchObject(error("AGENTAI_AUDIO_DISABLED"));
  await expect(
    createAgentAiVoice(
      c,
      {
        requestId: randomUUID(),
        name: "我的声音",
        previewText: "你好",
        consentAgreed: "true",
        consentStatementVersion: "voice-v1",
      },
      { name: "sample.mp3", content: Buffer.from("ID3fixture") },
    ),
  ).rejects.toMatchObject(error("AGENTAI_AUDIO_DISABLED"));
  await expect(syncAgentAiVoices(c)).rejects.toMatchObject(
    error("AGENTAI_AUDIO_DISABLED"),
  );
  await expect(
    advanceCommerceSpeech(c, {
      requestId: randomUUID(),
      text: "测试",
      voiceId: "ready-voice",
    }),
  ).rejects.toMatchObject(error("AGENTAI_AUDIO_DISABLED"));
  expect(calls).toHaveLength(0);
});

it("rejects forged sample formats and unsafe output URLs before use", async () => {
  expect(() =>
    inspectVoiceSample("sample.wav", Buffer.from("ID3wrong file")),
  ).toThrow();
  expect(() =>
    inspectVoiceSample("sample.mp3", Buffer.alloc(20 * 1024 * 1024)),
  ).toThrow();
  for (const url of [
    "http://audio.cdn.net/x",
    "https://127.0.0.1/x",
    "https://[::1]/x",
    "https://x.local/x",
    "https://a:b@audio.cdn.net/x",
    "https://audio.cdn.net:8443/x",
  ])
    expect(safeAudioUrl(url)).toBeNull();
  expect(safeAudioUrl("https://audio.real-cdn.net/x.mp3")?.protocol).toBe(
    "https:",
  );
  expect(calls).toHaveLength(0);
});

it("uses the fixed 2.8 version and rejects an unsupported MMX format", () => {
  expect(
    audioParams({
      ...input("speech-2.8"),
      model: "speech-2.8",
      speed: "1",
      emotion: "auto",
      tier: "turbo",
      responseFormat: "mp3",
    }),
  ).toMatchObject({ version: "2.8", tier: "turbo" });
  expect(() =>
    audioParams({
      ...input("speech-2.8"),
      model: "speech-2.8",
      speed: "1",
      emotion: "auto",
      tier: "hd",
      responseFormat: "wav",
    }),
  ).toThrow();
});

it("pins public DNS addresses when proxying audio and rejects private DNS and redirects without exposing credentials", async () => {
  const c = admin(),
    task = await insertCompletedTask(c);
  fixture.address = "127.0.0.1";
  await expect(agentAiAudioResult(c, task.id)).rejects.toMatchObject(
    error("AGENTAI_AUDIO_DOWNLOAD_FAILED"),
  );
  expect(fixture.downloads).toBe(0);
  fixture.address = "1.1.1.1";
  const result = await agentAiAudioResult(c, task.id);
  expect(result.bytes.toString()).toBe("ID3returned audio");
  expect(result.mime).toBe("audio/mpeg");
  expect(fixture.pinned).toBe("1.1.1.1");
  fixture.redirect = "https://127.0.0.1/private";
  await expect(agentAiAudioResult(c, task.id)).rejects.toMatchObject(
    error("AGENTAI_AUDIO_DOWNLOAD_FAILED"),
  );
  expect(fixture.downloads).toBe(2);
});

it("prefers validated public IPv4 over an earlier IPv6 answer and retries only safe GET candidates", async () => {
  fixture.addresses = [
    { address: "2606:4700:4700::1111", family: 6 },
    { address: "1.1.1.1", family: 4 },
    { address: "8.8.8.8", family: 4 },
  ];
  fixture.failures = ["1.1.1.1"];
  expect(
    (
      await downloadAgentAiAudio("https://audio.real-cdn.net/output.mp3")
    ).toString(),
  ).toBe("ID3returned audio");
  expect(fixture.attempted).toEqual(["1.1.1.1", "8.8.8.8"]);
  expect(calls).toHaveLength(0);
});

it("rejects the whole DNS answer when any candidate is private before attempting a public fallback", async () => {
  fixture.addresses = [
    { address: "1.1.1.1", family: 4 },
    { address: "127.0.0.1", family: 4 },
  ];
  await expect(
    downloadAgentAiAudio("https://audio.real-cdn.net/output.mp3"),
  ).rejects.toMatchObject({ code: "AUDIO_DNS_PRIVATE", phase: "DNS" });
  expect(fixture.downloads).toBe(0);
});

it("bounds DNS and all connection candidates within one total deadline", async () => {
  vi.useFakeTimers();
  fixture.addresses = Array.from({ length: 8 }, (_, i) => ({
    address: `8.8.8.${i + 1}`,
    family: 4,
  }));
  fixture.hang = true;
  const result = downloadAgentAiAudio(
    "https://audio.real-cdn.net/output.mp3",
  ).catch((error) => error);
  await vi.advanceTimersByTimeAsync(25001);
  expect(await result).toMatchObject({ code: "AUDIO_DEADLINE" });
  expect(fixture.downloads).toBeLessThanOrEqual(5);
  expect(vi.getTimerCount()).toBe(0);
  fixture.hang = false;
  fixture.dnsHang = true;
  const dns = downloadAgentAiAudio(
    "https://audio.real-cdn.net/output.mp3",
  ).catch((error) => error);
  await vi.advanceTimersByTimeAsync(8001);
  expect(await dns).toMatchObject({ code: "AUDIO_DNS_TIMEOUT", phase: "DNS" });
  expect(vi.getTimerCount()).toBe(0);
});

it("keeps the total deadline while a connected response never finishes", async () => {
  vi.useFakeTimers();
  fixture.bodyHang = true;
  const result = downloadAgentAiAudio(
    "https://audio.real-cdn.net/output.mp3",
  ).catch((error) => error);
  await vi.advanceTimersByTimeAsync(25001);
  expect(await result).toMatchObject({
    code: "AUDIO_DEADLINE",
    phase: "DOWNLOAD",
  });
  expect(vi.getTimerCount()).toBe(0);
});

it("shares one total deadline across a delayed redirect and a hanging final response", async () => {
  vi.useFakeTimers();
  fixture.bodyHang = true;
  fixture.redirects = ["https://second.real-cdn.net/final.mp3"];
  fixture.responseDelays = [9000, 0];
  const result = downloadAgentAiAudio(
    "https://audio.real-cdn.net/output.mp3",
  ).catch((error) => error);
  await vi.advanceTimersByTimeAsync(25001);
  expect(await result).toMatchObject({
    code: "AUDIO_DEADLINE",
    phase: "DOWNLOAD",
  });
  expect(fixture.downloads).toBe(2);
  expect(vi.getTimerCount()).toBe(0);
});

it("logs only task identifier and safe error code/phase when an authorized result cannot be downloaded", async () => {
  const c = admin(),
    task = await insertCompletedTask(
      c,
      "https://audio.real-cdn.net/result.mp3?token=private-fixture-token",
    );
  const log = vi.spyOn(console, "warn").mockImplementation(() => {});
  fixture.address = "127.0.0.1";
  await expect(agentAiAudioResult(c, task.id)).rejects.toMatchObject(
    error("AGENTAI_AUDIO_DOWNLOAD_FAILED"),
  );
  expect(log).toHaveBeenCalledTimes(1);
  expect(JSON.parse(log.mock.calls[0][0])).toEqual({
    event: "agentai_audio_download_failed",
    taskId: task.id,
    code: "AUDIO_DNS_PRIVATE",
    phase: "DNS",
  });
  expect(JSON.stringify(log.mock.calls)).not.toMatch(
    /real-cdn|private-fixture-token|fixture-audio-key/,
  );
});
