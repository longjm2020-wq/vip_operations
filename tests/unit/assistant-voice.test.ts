import { installAiManagementSchema } from "../fixtures/ai-management-schema.js";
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
import { readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import type { Context } from "../../apps/api/src/core.js";
import type { Tx } from "../../packages/database/src/index.js";
import type { VoiceEvent } from "../../packages/contracts/src/assistant-voice.js";
import { wavFromFrames } from "../../apps/web/src/voice-pcm.js";
const fixture = vi.hoisted(() => ({
  database: null as PGlite | null,
  send: vi.fn(),
  read: vi.fn(),
  encrypted: true,
  subscriptionOnline: false,
}));
vi.mock("node:dns/promises", () => ({
  lookup: vi.fn(async () => [{ address: "93.184.216.34", family: 4 }]),
}));
vi.mock(
  "../../apps/api/src/subscription-inference.js",
  async (original) => {
    const actual =
      await original<
        typeof import("../../apps/api/src/subscription-inference.js")
      >();
    return {
      ...actual,
      subscriptionOnline: async () => fixture.subscriptionOnline,
    };
  },
);
vi.mock("../../packages/database/src/index.js", async (original) => {
  const exports =
    await original<typeof import("../../packages/database/src/index.js")>();
  const wrap = (connection: Pick<PGlite, "query">) => ({
    $queryRawUnsafe: async (sql: string, ...p: unknown[]) =>
      (await connection.query(sql, p)).rows,
    $executeRawUnsafe: async (sql: string, ...p: unknown[]) =>
      (await connection.query(sql, p)).affectedRows || 0,
  });
  return {
    ...exports,
    db: {
      $queryRawUnsafe: async (sql: string, ...p: unknown[]) =>
        (await fixture.database!.query(sql, p)).rows,
      $executeRawUnsafe: async (sql: string, ...p: unknown[]) =>
        (await fixture.database!.query(sql, p)).affectedRows || 0,
      $transaction: (work: (tx: Tx) => Promise<unknown>) =>
        fixture.database!.transaction((tx) => work(wrap(tx) as unknown as Tx)),
    },
  };
});
vi.mock("../../apps/api/src/modules/workspace/assistant.js", () => ({
  readAssistant: fixture.read,
  sendAssistant: fixture.send,
}));
vi.mock("../../apps/api/src/modules/analytics/secrets.js", () => ({
  encryptionReady: () => fixture.encrypted,
  encryptSecret: (v: string) => "encrypted:" + v,
  decryptSecret: (v?: string) =>
    typeof v === "string" && (v.startsWith("encrypted:sk-") || v.startsWith("encrypted:{"))
      ? v.slice("encrypted:".length)
      : "test-secret-never-return",
}));
import {
  readVoiceStatus,
  saveVoiceSettings,
  verifyVoiceSettings,
  runVoiceTurn,
  runVoiceSpeech,
  voiceErrorEvent,
  validateVoiceWav,
  streamVoiceSpeech,
  voiceSafeError,
  readDictationStatus,
  runVoiceDictation,
} from "../../apps/api/src/modules/workspace/assistant-voice.js";
const actor = (admin = false, id = "7"): Context => ({
  actor: {
    id,
    username: "test",
    displayName: "Test",
    permissions: ["analytics.read", "analytics.manage"],
    roleCodes: admin ? ["SUPER_ADMIN"] : [],
  },
  requestId: randomUUID(),
});
const audio = () =>
  wavFromFrames([
    Float32Array.from({ length: 12000 }, (_, i) => Math.sin(i / 10) * 0.1),
  ]);
const input = () => ({
  id: randomUUID(),
  audio: audio(),
  includePersonalContext: false,
  includeMemory: false,
});
const config = {
  model: "openai/gpt-audio",
  voice: "coral",
  api_key_encrypted: "encrypted",
};
const qwenConfig = {
  provider: "qwen",
  model: "qwen3.8-omni-flash",
  voice: "Serena",
  api_key_encrypted: "qwen-encrypted",
  qwen_workspace_id: "ws-test",
};
const _qwenSpeech = (finish = true) =>
  new Response(
    new ReadableStream({
      start(controller) {
        const pcm = Buffer.from(audio(), "base64")
          .subarray(44)
          .toString("base64");
        const parts = [
          { request_id: "qwen-tts-test", output: { audio: { data: pcm } } },
          ...(finish
            ? [
                {
                  request_id: "qwen-tts-test",
                  output: { finish_reason: "stop", audio: { data: "" } },
                  usage: { characters: 8, input_tokens: 0, output_tokens: 0 },
                },
              ]
            : []),
        ];
        const bytes = new TextEncoder().encode(
          parts.map((p) => `data: ${JSON.stringify(p)}\n\n`).join(""),
        );
        for (let i = 0; i < bytes.length; i += 137)
          controller.enqueue(bytes.slice(i, i + 137));
        controller.close();
      },
    }),
    { headers: { "content-type": "text/event-stream" } },
  );
const speech = (model = "openai/gpt-audio") =>
  new Response(
    new ReadableStream({
      start(controller) {
        const body = `data: ${JSON.stringify({ model, choices: [{ delta: { audio: { data: "AAABAAIA", transcript: "你好" } } }] })}\n\ndata: [DONE]\n\n`;
        const bytes = new TextEncoder().encode(body);
        for (let i = 0; i < bytes.length; i += 13)
          controller.enqueue(bytes.slice(i, i + 13));
        controller.close();
      },
    }),
  );
beforeAll(async () => {
  fixture.database = new PGlite();
  await fixture.database.exec(
    "CREATE TABLE users(id bigint PRIMARY KEY); INSERT INTO users VALUES(7),(8)",
  );
  await installAiManagementSchema(fixture.database);
  await fixture.database.exec(
    await readFile(
      "packages/database/migrations/082_assistant_voice.sql",
      "utf8",
    ),
  );
  await fixture.database.exec(
    await readFile(
      "packages/database/migrations/092_qwen_segmented_voice.sql",
      "utf8",
    ),
  );
  await fixture.database.exec(
    await readFile(
      "packages/database/migrations/139_bailian_segmented_speech.sql",
      "utf8",
    ),
  );
  await fixture.database.exec(
    "CREATE TABLE assistant_realtime_settings(id int PRIMARY KEY,qwen_api_key_encrypted text,qwen_workspace_id text,updated_at timestamptz DEFAULT now()); INSERT INTO assistant_realtime_settings(id,qwen_api_key_encrypted,qwen_workspace_id) VALUES(1,'existing-qwen-key','ws-test')",
  );
});
beforeEach(async () => {
  fixture.encrypted = true;
  fixture.subscriptionOnline = false;
  fixture.read.mockReset();
  fixture.send.mockReset();
  fixture.read.mockResolvedValue({
    ready: true,
    state: "IDLE",
    version: 4,
    messages: [],
  });
  fixture.send.mockResolvedValue({
    ready: true,
    state: "IDLE",
    version: 6,
    messages: [
      {
        id: "reply-id",
        role: "assistant",
        text: "库存为5件，来源为已同步快照。",
      },
    ],
  });
  await fixture.database!.exec(
    "TRUNCATE assistant_voice_requests; UPDATE assistant_voice_settings SET provider='openrouter',qwen_api_key_encrypted=NULL,qwen_verified_at=NULL,qwen_error_note='',qwen_workspace_id='',qwen_voice='Serena',enabled=true,model='openai/gpt-audio',voice='coral',api_key_encrypted='encrypted',verified_at=now(),version=0,error_note='' WHERE id=1",
  );
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url, init) =>
      JSON.parse(init.body).stream
        ? speech()
        : new Response(
            JSON.stringify({
              model: "openai/gpt-audio",
              choices: [
                {
                  finish_reason: "stop",
                  message: { content: "查询 XFA16X31196L029004 库存" },
                },
              ],
            }),
          ),
    ),
  );
});
afterEach(() => vi.unstubAllGlobals());
afterAll(async () => {
  await fixture.database?.close();
});
describe("OpenRouter GPT voice", () => {
  it("transcribes an unsent draft with the configured audio model, separate usage, and no business calls", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          id: randomUUID(),
          model: "openai/gpt-audio",
          choices: [
            {
              finish_reason: "stop",
              message: { content: "查询 XFA16X31196L029004 库存" },
            },
          ],
          usage: {
            prompt_tokens: 20,
            completion_tokens: 8,
            total_tokens: 28,
            cost: 0.002,
          },
        }),
      ),
    );
    expect(await readDictationStatus(actor())).toEqual({
      ready: true,
      maxSeconds: 25,
      message: "听写已就绪",
    });
    const body = { id: randomUUID(), audio: audio() };
    const result = await runVoiceDictation(
      actor(),
      body,
      new AbortController().signal,
    );
    expect(result.text).toBe("查询 XFA16X31196L029004 库存");
    expect(fixture.read).not.toHaveBeenCalled();
    expect(fixture.send).not.toHaveBeenCalled();
    const sent = JSON.parse(String(vi.mocked(fetch).mock.calls[0][1]?.body));
    expect(sent).toMatchObject({
      model: "openai/gpt-audio",
      modalities: ["text"],
      stream: false,
    });
    expect(sent.messages[1].content[0]).toMatchObject({
      type: "input_audio",
      input_audio: { format: "wav", data: body.audio },
    });
    const usage = await fixture.database!.query<Record<string, unknown>>(
      "SELECT feature_id,model,total_tokens,amount FROM ai_model_usage WHERE feature_id='browser_dictation'",
    );
    expect(
      usage.rows.map((row) => ({
        ...row,
        total_tokens: Number(row.total_tokens),
        amount: Number(row.amount),
      })),
    ).toMatchObject([
      {
        feature_id: "browser_dictation",
        model: "openai/gpt-audio",
        total_tokens: 28,
        amount: 0.002,
      },
    ]);
    await expect(
      runVoiceDictation(actor(), body, new AbortController().signal),
    ).rejects.toBeDefined();
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it("refuses unconfigured, unauthorized or silent dictation before an API charge", async () => {
    const unprivileged = actor();
    unprivileged.actor.permissions = [];
    await expect(readDictationStatus(unprivileged)).rejects.toBeDefined();
    await expect(
      runVoiceDictation(
        actor(),
        { id: randomUUID(), audio: wavFromFrames([new Float32Array(12000)]) },
        new AbortController().signal,
      ),
    ).rejects.toBeDefined();
    await fixture.database!.exec(
      "UPDATE assistant_voice_settings SET enabled=false WHERE id=1",
    );
    expect((await readDictationStatus(actor())).ready).toBe(false);
    await expect(
      runVoiceDictation(
        actor(),
        { id: randomUUID(), audio: audio() },
        new AbortController().signal,
      ),
    ).rejects.toBeDefined();
    expect(fetch).not.toHaveBeenCalled();
    expect(fixture.send).not.toHaveBeenCalled();
  });
  it("does not return late dictation after cancellation and releases the request reservation", async () => {
    const abort = new AbortController();
    vi.mocked(fetch).mockImplementationOnce(async () => {
      abort.abort();
      return new Response(
        JSON.stringify({
          model: "openai/gpt-audio",
          choices: [{ message: { content: "迟到的文字" } }],
        }),
      );
    });
    const id = randomUUID();
    await expect(
      runVoiceDictation(actor(), { id, audio: audio() }, abort.signal),
    ).rejects.toBeDefined();
    const saved = await fixture.database!.query(
      "SELECT state FROM assistant_voice_requests WHERE id=$1",
      [id],
    );
    expect(saved.rows).toEqual([{ state: "FAILED" }]);
    expect(fixture.send).not.toHaveBeenCalled();
  });
  it("redacts credentials and limits configuration to administrators", async () => {
    const value = await readVoiceStatus(actor());
    expect(value.ready).toBe(true);
    expect(JSON.stringify(value)).not.toContain("encrypted");
    await expect(
      saveVoiceSettings(actor(), {
        version: 0,
        enabled: true,
        model: "openai/gpt-audio",
        voice: "coral",
      }),
    ).rejects.toBeDefined();
    const updated = await saveVoiceSettings(actor(true), {
      version: 0,
      enabled: true,
      model: "openai/gpt-audio",
      voice: "coral",
      apiKey: "sk-or-test-new-secret-12345",
    });
    expect(updated.verifiedAt).toBeNull();
    expect(updated.ready).toBe(false);
    expect(JSON.stringify(updated)).not.toContain("sk-or");
    await expect(
      saveVoiceSettings(actor(true), {
        version: 0,
        enabled: false,
        model: "openai/gpt-audio",
        voice: "coral",
      }),
    ).rejects.toBeDefined();
  });
  it("refuses silent, malformed and oversized WAV before charging any request", async () => {
    expect(() => validateVoiceWav(audio())).not.toThrow();
    expect(() =>
      validateVoiceWav(wavFromFrames([new Float32Array(12000)])),
    ).toThrow();
    expect(() =>
      validateVoiceWav(Buffer.from("not audio").toString("base64")),
    ).toThrow();
    const b = Buffer.from(audio(), "base64");
    b.writeUInt32LE(48000, 24);
    await expect(
      runVoiceTurn(
        actor(),
        { ...input(), audio: b.toString("base64") },
        new AbortController().signal,
        () => {},
      ),
    ).rejects.toBeDefined();
    expect(fetch).not.toHaveBeenCalled();
  });
  it("handles split SSE and checks the actual model before relaying PCM", async () => {
    const events: VoiceEvent[] = [];
    await streamVoiceSpeech(config, "你好", new AbortController().signal, (e) =>
      events.push(e),
    );
    expect(events.map((e) => e.type)).toEqual(["model", "audio", "spoken"]);
    vi.mocked(fetch).mockResolvedValueOnce(speech("different/model"));
    await expect(
      streamVoiceSpeech(config, "你好", new AbortController().signal, () => {
        throw Error("must not emit");
      }),
    ).rejects.toBeDefined();
    vi.mocked(fetch).mockResolvedValueOnce(
      new Response('data: {"model":"openai/gpt-audio","choices":[]}\n\n'),
    );
    await expect(
      streamVoiceSpeech(config, "你好", new AbortController().signal, () => {}),
    ).rejects.toBeDefined();
  });
  it("reuses the authenticated assistant, preserves long identifiers and explicit opt-ins", async () => {
    const events: VoiceEvent[] = [],
      b = input();
    await runVoiceTurn(actor(), b, new AbortController().signal, (e) =>
      events.push(e),
    );
    expect(fixture.send).toHaveBeenCalledWith(
      expect.objectContaining({ actor: expect.objectContaining({ id: "7" }) }),
      expect.objectContaining({
        message: "查询 XFA16X31196L029004 库存",
        version: 4,
        includePersonalContext: false,
        includeMemory: false,
      }),
      { signal: expect.any(AbortSignal) },
    );
    expect(events.map((e) => e.type)).toEqual([
      "stage",
      "transcript",
      "stage",
      "reply",
      "stage",
      "model",
      "audio",
      "spoken",
      "done",
    ]);
    const stored = (
      await fixture.database!.query<{ state: string }>(
        "SELECT * FROM assistant_voice_requests",
      )
    ).rows[0];
    expect(stored.state).toBe("DONE");
    expect(JSON.stringify(stored)).not.toContain(b.audio);
    await expect(
      runVoiceTurn(actor(), b, new AbortController().signal, () => {}),
    ).rejects.toBeDefined();
    expect(fixture.send).toHaveBeenCalledTimes(1);
  });
  it.each([
    ["在我的电脑上打开 Excel", false],
    ["打开微信，给阿龙发送「最近好吗？」", true],
  ] as const)(
    "routes segmented workbench voice from its server transcript: %s",
    async (transcript, native) => {
      const desktopDeviceId = randomUUID();
      const routing = {
        autoExecution: true,
        desktopDeviceId,
        ...(native ? { nativeDesktopDeviceId: desktopDeviceId } : {}),
      };
      const desktopTaskId = randomUUID();
      vi.mocked(fetch).mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            model: config.model,
            choices: [{ message: { content: transcript } }],
          }),
        ),
      );
      fixture.send.mockResolvedValueOnce({
        state: "IDLE",
        messages: [
          {
            id: randomUUID(),
            text: "电脑任务已提交",
            role: "assistant",
            desktopTaskId,
          },
        ],
      });
      const events: VoiceEvent[] = [];
      await runVoiceTurn(
        actor(),
        { ...input(), ...routing },
        new AbortController().signal,
        (event) => events.push(event),
      );
      expect(fixture.send.mock.calls[0][1]).toMatchObject({
        ...routing,
        message: transcript,
      });
      expect(events.find((event) => event.type === "reply")).toMatchObject({
        desktopTaskId,
      });
    },
  );
  it("stops after canceled recognition and never executes business work", async () => {
    const controller = new AbortController();
    vi.mocked(fetch).mockImplementationOnce(async () => {
      controller.abort();
      return new Response(
        JSON.stringify({
          model: "openai/gpt-audio",
          choices: [{ message: { content: "同步库存" } }],
        }),
      );
    });
    await expect(
      runVoiceTurn(actor(), input(), controller.signal, () => {}),
    ).rejects.toBeDefined();
    expect(fixture.send).not.toHaveBeenCalled();
    expect(
      (
        await fixture.database!.query<{ state: string }>(
          "SELECT state FROM assistant_voice_requests",
        )
      ).rows[0].state,
    ).toBe("FAILED");
  });
  it("enforces concurrency but allows voice beyond 20 requests", async () => {
    await fixture.database!.query(
      "INSERT INTO assistant_voice_requests(id,user_id) VALUES($1,7)",
      [randomUUID()],
    );
    await expect(
      runVoiceTurn(actor(), input(), new AbortController().signal, () => {}),
    ).rejects.toBeDefined();
    expect(fetch).not.toHaveBeenCalled();
    await fixture.database!.exec("TRUNCATE assistant_voice_requests");
    for (let i = 0; i < 20; i++)
      await fixture.database!.query(
        "INSERT INTO assistant_voice_requests(id,user_id,state) VALUES($1,7,'DONE')",
        [randomUUID()],
      );
    await runVoiceTurn(
      actor(),
      input(),
      new AbortController().signal,
      () => {},
    );
    expect(fetch).toHaveBeenCalledTimes(2);
  });
  it("returns to listening only for unusable recognition, without asking the assistant", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          model: config.model,
          choices: [{ message: { content: "[无语音]" } }],
        }),
      ),
    );
    let failure: unknown;
    try {
      await runVoiceTurn(
        actor(),
        input(),
        new AbortController().signal,
        () => {},
      );
    } catch (e) {
      failure = e;
    }
    expect(voiceErrorEvent(failure)).toEqual({ type: "retry-listening" });
    expect(fixture.send).not.toHaveBeenCalled();
    expect(voiceErrorEvent(new Error("network"))).toMatchObject({
      type: "error",
    });
    await runVoiceTurn(
      actor(),
      input(),
      new AbortController().signal,
      () => {},
    );
    expect(fixture.send).toHaveBeenCalledTimes(1);
  });
  it("reads only the owner's saved reply, uses the configured voice and never reruns business work", async () => {
    const messageId = randomUUID(),
      b = { id: randomUUID(), messageId };
    fixture.read.mockImplementation(async (c: Context) => ({
      ready: true,
      state: "IDLE",
      version: 0,
      messages:
        c.actor.id === "7"
          ? [{ id: messageId, role: "assistant", text: "已提交后台任务。" }]
          : [],
    }));
    await expect(
      runVoiceSpeech(
        actor(false, "8"),
        b,
        new AbortController().signal,
        () => {},
      ),
    ).rejects.toBeDefined();
    await expect(
      runVoiceSpeech(
        actor(),
        { ...b, text: "伪造正文" },
        new AbortController().signal,
        () => {},
      ),
    ).rejects.toBeDefined();
    expect(fetch).not.toHaveBeenCalled();
    await fixture.database!.exec(
      "UPDATE assistant_voice_settings SET voice='shimmer' WHERE id=1",
    );
    await runVoiceSpeech(actor(), b, new AbortController().signal, () => {});
    const body = JSON.parse(vi.mocked(fetch).mock.calls[0][1]!.body as string);
    expect(body.audio.voice).toBe("shimmer");
    expect(body.messages[1].content).toMatch(/^请原样朗读/);
    expect(JSON.parse(body.messages[1].content.split("\n")[1])).toEqual({
      text: "已提交后台任务。",
    });
    expect(fixture.send).not.toHaveBeenCalled();
    await expect(
      runVoiceSpeech(actor(), b, new AbortController().signal, () => {}),
    ).rejects.toBeDefined();
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it("verifies actual generated audio and retains safe failure status without provider secrets", async () => {
    const success = await verifyVoiceSettings(actor(true));
    expect(success.verifiedAt).toBeTruthy();
    expect(success.sample).toBe("AAABAAIA");
    vi.mocked(fetch).mockResolvedValueOnce(
      new Response("test-secret-never-return", { status: 402 }),
    );
    const failed = await verifyVoiceSettings(actor(true));
    expect(failed.verifiedAt).toBeNull();
    expect(failed.error).toContain("额度");
    expect(JSON.stringify(failed)).not.toContain("test-secret");
    expect(voiceSafeError(Error("secret"))).not.toContain("secret");
  });
});

describe("Qwen segmented speech and dictation (disabled)", () => {
  it("blocks saving qwen as segmented voice provider without touching existing profiles", async () => {
    await expect(
      saveVoiceSettings(actor(true), {
        version: 0,
        enabled: true,
        provider: "qwen",
        model: "qwen3.8-omni-flash",
        voice: "Serena",
        useRealtimeCredentials: true,
      }),
    ).rejects.toMatchObject({
      status: 409,
    });
    expect(fetch).not.toHaveBeenCalled();

    const row = (
      await fixture.database!.query("SELECT * FROM assistant_voice_settings")
    ).rows[0] as Record<string, unknown>;
    expect(row.provider).toBe("openrouter");
    expect(row.api_key_encrypted).toBe("encrypted");
  });

  it("marks legacy qwen segmented voice rows not ready and rejects dictation, verification, and speech calls", async () => {
    await fixture.database!.exec(
      "UPDATE assistant_voice_settings SET provider='qwen',qwen_api_key_encrypted='existing-qwen-key',qwen_workspace_id='ws-test',qwen_verified_at=now(),enabled=true",
    );

    const status = await readVoiceStatus(actor(true));
    expect(status).toMatchObject({
      provider: "qwen",
      enabled: false,
      verifiedAt: null,
      ready: false,
    });
    expect(status.error).toContain("已停用");

    expect(await readDictationStatus(actor())).toMatchObject({
      ready: false,
      maxSeconds: 25,
    });

    await expect(verifyVoiceSettings(actor(true))).rejects.toMatchObject({
      status: 409,
    });
    await expect(
      runVoiceDictation(
        actor(),
        { id: randomUUID(), audio: audio() },
        new AbortController().signal,
      ),
    ).rejects.toMatchObject({
      status: 409,
    });
    await expect(
      runVoiceSpeech(
        actor(),
        { id: randomUUID(), messageId: randomUUID() },
        new AbortController().signal,
        () => {},
      ),
    ).rejects.toMatchObject({
      status: 409,
    });
    await expect(
      streamVoiceSpeech(
        qwenConfig,
        "你好",
        new AbortController().signal,
        () => {},
      ),
    ).rejects.toMatchObject({
      status: 409,
    });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("supports Bailian qwen-audio-3.1-tts-plus speech configuration and independent Bailian ASR dictation", async () => {
    await fixture.database!.exec(
      "UPDATE assistant_realtime_settings SET qwen_api_key_encrypted='encrypted:sk-bailian-test-key-123456',qwen_workspace_id='ws-voicefixture' WHERE id=1",
    );
    const saved = await saveVoiceSettings(actor(true), {
      version: 0,
      enabled: true,
      provider: "bailian",
      model: "qwen-audio-3.1-tts-plus",
      voice: "longanhuan",
      useRealtimeCredentials: true,
    });
    expect(saved).toMatchObject({
      provider: "bailian",
      enabled: true,
      model: "qwen-audio-3.1-tts-plus",
      voice: "longanhuan",
      ready: true,
    });

    const dictationState = await readDictationStatus(actor());
    expect(dictationState.ready).toBe(true);
    expect(dictationState.message).toContain("阿里云百炼");

    vi.mocked(fetch).mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          request_id: "bailian-dictation-1",
          output: { sentence: { text: "帮我查一下今天的销量" } },
        }),
        { status: 200 },
      ),
    );
    const transcribed = await runVoiceDictation(
      actor(),
      { id: randomUUID(), audio: audio() },
      new AbortController().signal,
    );
    expect(transcribed).toEqual({ text: "帮我查一下今天的销量" });

    await fixture.database!.exec(
      "UPDATE assistant_realtime_settings SET qwen_api_key_encrypted='existing-qwen-key',qwen_workspace_id='ws-test' WHERE id=1",
    );
  });
});

describe("Bailian ASR dictation, explicit browser_dictation binding, and migration 167", () => {
  beforeEach(async () => {
    await fixture.database!.exec(
      "DELETE FROM ai_feature_models; DELETE FROM ai_relay_stations; UPDATE assistant_realtime_settings SET qwen_api_key_encrypted='existing-qwen-key',qwen_workspace_id='ws-test' WHERE id=1;",
    );
  });
  afterEach(async () => {
    await fixture.database!.exec(
      "DELETE FROM ai_feature_models; DELETE FROM ai_relay_stations; UPDATE assistant_realtime_settings SET qwen_api_key_encrypted='existing-qwen-key',qwen_workspace_id='ws-test' WHERE id=1;",
    );
  });

  it("reports ready: false when only subscription primary channel is online without audio provider", async () => {
    await fixture.database!.exec(
      "UPDATE assistant_voice_settings SET provider='bailian',enabled=false,api_key_encrypted=NULL,verified_at=NULL WHERE id=1",
    );
    fixture.subscriptionOnline = true;
    const status = await readDictationStatus(actor());
    expect(status.ready).toBe(false);
    expect(status.message).toContain("AI 模型管理");
  });

  it("uses Bailian 3.1 ASR for dictation with the documented Beijing workspace endpoint", async () => {
    await fixture.database!.exec(
      "UPDATE assistant_voice_settings SET provider='bailian',enabled=true,api_key_encrypted=NULL,verified_at=NULL WHERE id=1; UPDATE assistant_realtime_settings SET qwen_api_key_encrypted='encrypted:sk-bailian-asr-test-12345',qwen_workspace_id='ws-asrfixture' WHERE id=1",
    );
    const status = await readDictationStatus(actor());
    expect(status).toEqual({
      ready: true,
      maxSeconds: 25,
      message: "听写已配置（阿里云百炼语音识别，权限以实际调用为准）",
    });

    vi.mocked(fetch).mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          request_id: "asr-req-1",
          output: {
            sentence: { text: "请用桌面副驾预演模式演示打开记事本" },
          },
        }),
        { status: 200 },
      ),
    );
    const result = await runVoiceDictation(
      actor(),
      { id: randomUUID(), audio: audio() },
      new AbortController().signal,
    );
    expect(result).toEqual({ text: "请用桌面副驾预演模式演示打开记事本" });
    const [url, init] = vi.mocked(fetch).mock.calls[0];
    expect(String(url)).toBe(
      "https://ws-asrfixture.cn-beijing.maas.aliyuncs.com/api/v1/services/aigc/multimodal-generation/generation",
    );
    expect((init?.headers as Record<string, string>)["X-DashScope-SSE"]).toBe(
      "disable",
    );
    expect((init?.headers as Record<string, string>).Authorization).toBe(
      "Bearer sk-bailian-asr-test-12345",
    );
    const payload = JSON.parse(String(init?.body));
    expect(payload.model).toBe("qwen-audio-3.1-asr-flash");
    expect(payload.parameters).toEqual({ format: "wav", sample_rate: "24000" });
    expect(
      payload.input?.messages?.[0]?.content?.[0]?.input_audio?.data,
    ).toMatch(/^data:audio\/wav;base64,/);
  });

  it("retries an explicitly denied ASR model on the authorized legacy model; never sends chat", async () => {
    await fixture.database!.exec(
      "UPDATE assistant_voice_settings SET provider='bailian',enabled=true,api_key_encrypted=NULL,verified_at=NULL WHERE id=1; UPDATE assistant_realtime_settings SET qwen_api_key_encrypted='encrypted:sk-bailian-asr-test-12345',qwen_workspace_id='ws-asrfixture' WHERE id=1",
    );
    vi.mocked(fetch)
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            code: "AccessDenied",
            message: "Access denied by API-Key restrictions.",
          }),
          { status: 403 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            output: {
              choices: [
                {
                  finish_reason: "stop",
                  message: { content: [{ text: "测试听写" }] },
                },
              ],
            },
            usage: { input_tokens: 10, output_tokens: 3, total_tokens: 13 },
          }),
          { status: 200 },
        ),
      );
    const result = await runVoiceDictation(
      actor(),
      { id: randomUUID(), audio: audio() },
      new AbortController().signal,
    );
    expect(result).toEqual({ text: "测试听写" });
    expect(
      vi
        .mocked(fetch)
        .mock.calls.map(([, init]) => JSON.parse(String(init?.body)).model),
    ).toEqual(["qwen-audio-3.1-asr-flash", "qwen3-asr-flash"]);
    expect(fixture.send).not.toHaveBeenCalled();
  });

  it("tries the distinct saved realtime key when the dedicated TTS key lacks ASR grants", async () => {
    await fixture.database!.exec(
      "UPDATE assistant_voice_settings SET provider='bailian',enabled=true,api_key_encrypted=NULL,verified_at=NULL WHERE id=1; UPDATE assistant_realtime_settings SET qwen_api_key_encrypted='encrypted:sk-saved-asr-test-1234',qwen_workspace_id='ws-savedfixture' WHERE id=1",
    );
    await fixture.database!.exec(
      "CREATE TABLE aigc_settings(id int PRIMARY KEY,config jsonb,secrets_encrypted text,revision int,updated_at timestamptz DEFAULT now())",
    );
    try {
      await fixture.database!.query(
        "INSERT INTO aigc_settings VALUES(1,$1::jsonb,$2,1,now())",
        [
          JSON.stringify({ bailianVoiceWorkspaceId: "ws-voicefixture" }),
          "encrypted:" +
            JSON.stringify({
              BAILIAN_VOICE_API_KEY: "sk-voice-only-demo-1234",
            }),
        ],
      );
      const denied = () =>
        new Response(JSON.stringify({ code: "AccessDenied" }), { status: 403 });
      vi.mocked(fetch)
        .mockResolvedValueOnce(denied())
        .mockResolvedValueOnce(denied())
        .mockResolvedValueOnce(
          new Response(
            JSON.stringify({
              output: { sentence: { text: "备用语音连接成功" } },
              usage: { input_tokens: 6, output_tokens: 4, total_tokens: 10 },
            }),
            { status: 200 },
          ),
        );
      await expect(
        runVoiceDictation(
          actor(),
          { id: randomUUID(), audio: audio() },
          new AbortController().signal,
        ),
      ).resolves.toEqual({ text: "备用语音连接成功" });
      expect(
        vi
          .mocked(fetch)
          .mock.calls.map(([url]) => new URL(String(url)).hostname),
      ).toEqual([
        "ws-voicefixture.cn-beijing.maas.aliyuncs.com",
        "ws-voicefixture.cn-beijing.maas.aliyuncs.com",
        "ws-savedfixture.cn-beijing.maas.aliyuncs.com",
      ]);
      expect(fetch).toHaveBeenCalledTimes(3);
    } finally {
      await fixture.database!.exec("DROP TABLE aigc_settings");
    }
  });
  it("reports actionable ASR permission failure and deduplicates the same saved credential", async () => {
    await fixture.database!.exec(
      "UPDATE assistant_voice_settings SET provider='bailian',enabled=true,api_key_encrypted=NULL,verified_at=NULL WHERE id=1; UPDATE assistant_realtime_settings SET qwen_api_key_encrypted='encrypted:sk-bailian-asr-test-12345',qwen_workspace_id='ws-asrfixture' WHERE id=1",
    );
    await fixture.database!.query(
      "INSERT INTO ai_relay_stations(id,name,base_url,protocol,enabled,api_key_encrypted,models_snapshot,probe_stats) VALUES($1::uuid,'AiHubMix','https://aihubmix.com/v1','openai',true,'encrypted:sk-hub-test','[]'::jsonb,'{}'::jsonb)",
      [randomUUID()],
    );
    vi.mocked(fetch).mockImplementation(
      async () =>
        new Response(
          JSON.stringify({
            code: "AccessDenied",
            message: "Access denied by API-Key restrictions.",
          }),
          { status: 403 },
        ),
    );
    await expect(
      runVoiceDictation(
        actor(),
        { id: randomUUID(), audio: audio() },
        new AbortController().signal,
      ),
    ).rejects.toMatchObject({
      response: {
        error: {
          code: "VOICE_ASR_PERMISSION",
          message: expect.stringContaining("API Key"),
        },
      },
    });
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(fixture.send).not.toHaveBeenCalled();
  });

  it("does not replay an ambiguous ASR network failure or rate-limit failure", async () => {
    await fixture.database!.exec(
      "UPDATE assistant_voice_settings SET provider='bailian',enabled=true,api_key_encrypted=NULL,verified_at=NULL WHERE id=1; UPDATE assistant_realtime_settings SET qwen_api_key_encrypted='encrypted:sk-bailian-asr-test-12345',qwen_workspace_id='ws-asrfixture' WHERE id=1",
    );
    vi.mocked(fetch).mockResolvedValueOnce(new Response("{}", { status: 429 }));
    await expect(
      runVoiceDictation(
        actor(),
        { id: randomUUID(), audio: audio() },
        new AbortController().signal,
      ),
    ).rejects.toMatchObject({
      response: { error: { code: "VOICE_PROVIDER" } },
    });
    expect(fetch).toHaveBeenCalledTimes(1);
    vi.mocked(fetch).mockRejectedValueOnce(new TypeError("network"));
    await expect(
      runVoiceDictation(
        actor(),
        { id: randomUUID(), audio: audio() },
        new AbortController().signal,
      ),
    ).rejects.toThrow("network");
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("allows explicit browser_dictation binding to an AiHubMix allowlisted model", async () => {
    const stationId = randomUUID();
    await fixture.database!.exec(
      "UPDATE assistant_voice_settings SET provider='bailian',enabled=false,api_key_encrypted=NULL,verified_at=NULL WHERE id=1",
    );
    await fixture.database!.query(
      `INSERT INTO ai_relay_stations(id,name,base_url,protocol,enabled,api_key_encrypted,models_snapshot,probe_stats)
       VALUES($1::uuid,'AiHubMix','https://aihubmix.com/v1','openai',true,'encrypted:sk-hub-test',
              $2::jsonb,$3::jsonb)`,
      [
        stationId,
        JSON.stringify([
          {
            model: "gemini-4-neon",
            name: "Gemini 4 Neon",
            category: "chat",
            available: true,
            vision: true,
            tools: true,
            structured: true,
          },
        ]),
        JSON.stringify({
          "gemini-4-neon": { verifiedAt: "2026-12-21T10:00:00Z" },
        }),
      ],
    );
    await fixture.database!.query(
      "INSERT INTO ai_feature_models(feature_id,model_ref,revision) VALUES('browser_dictation',$1,1)",
      [`relay/${stationId}/gemini-4-neon`],
    );

    const status = await readDictationStatus(actor());
    expect(status.ready).toBe(true);

    vi.mocked(fetch).mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          id: "hub-dictation-1",
          model: "gemini-4-neon",
          choices: [
            {
              finish_reason: "stop",
              message: { content: "帮我打开记事本" },
            },
          ],
        }),
        { status: 200 },
      ),
    );
    const result = await runVoiceDictation(
      actor(),
      { id: randomUUID(), audio: audio() },
      new AbortController().signal,
    );
    expect(result).toEqual({ text: "帮我打开记事本" });
    const [url, init] = vi.mocked(fetch).mock.calls[0];
    expect(String(url)).toContain("https://aihubmix.com/v1/");
    expect(JSON.parse(String(init?.body)).model).toBe("gemini-4-neon");
  });

  it("applies migration 167 idempotently without overriding manual or Bailian configs", async () => {
    const migrationSql = await readFile(
      "packages/database/migrations/167_browser_dictation_binding.sql",
      "utf8",
    );
    const testDb = new PGlite();
    try {
      await testDb.exec(
        "CREATE TABLE users(id bigint PRIMARY KEY); INSERT INTO users VALUES(7);",
      );
      await installAiManagementSchema(testDb);
      await testDb.exec(
        "CREATE TABLE aigc_settings(id int PRIMARY KEY, config jsonb NOT NULL DEFAULT '{}'::jsonb, secrets_encrypted text);",
      );
      await testDb.exec(
        "CREATE TABLE assistant_realtime_settings(id int PRIMARY KEY, qwen_api_key_encrypted text, qwen_workspace_id text);",
      );

      const stationId = randomUUID();
      await testDb.query(
        `INSERT INTO ai_relay_stations(id,name,base_url,protocol,enabled,api_key_encrypted,models_snapshot,probe_stats)
         VALUES($1::uuid,'Relay','https://relay.example.com/v1','openai',true,'enc:key',$2::jsonb,'{}'::jsonb)`,
        [
          stationId,
          JSON.stringify([
            { model: "gpt-4o-mini", category: "chat", available: true, vision: true },
            { model: "gemini-2.5-flash", category: "chat", available: true, vision: true },
            { model: "gemini-4-argon", category: "chat", available: true, vision: true },
          ]),
        ],
      );

      // 首次执行自动选中优先级最高的 gemini-4-argon
      await testDb.exec(migrationSql);
      const first = (
        await testDb.query<{ model_ref: string; revision: number }>(
          "SELECT model_ref, revision FROM ai_feature_models WHERE feature_id='browser_dictation'",
        )
      ).rows[0];
      expect(first).toEqual({
        model_ref: `relay/${stationId}/gemini-4-argon`,
        revision: 1,
      });

      // 重复执行保持幂等，不增加 revision
      await testDb.exec(migrationSql);
      const second = (
        await testDb.query<{ model_ref: string; revision: number }>(
          "SELECT model_ref, revision FROM ai_feature_models WHERE feature_id='browser_dictation'",
        )
      ).rows[0];
      expect(second).toEqual(first);

      // 已配置管理员手动绑定时绝不覆盖
      await testDb.exec(
        "UPDATE ai_feature_models SET model_ref='relay/custom/manual-model', revision=5 WHERE feature_id='browser_dictation'",
      );
      await testDb.exec(migrationSql);
      const manual = (
        await testDb.query<{ model_ref: string; revision: number }>(
          "SELECT model_ref, revision FROM ai_feature_models WHERE feature_id='browser_dictation'",
        )
      ).rows[0];
      expect(manual).toEqual({
        model_ref: "relay/custom/manual-model",
        revision: 5,
      });

      // 存在百炼北京凭据且未绑定时不写入
      await testDb.exec("DELETE FROM ai_feature_models");
      await testDb.exec(
        `INSERT INTO aigc_settings(id, config, secrets_encrypted)
         VALUES(1, '{"bailianVoiceWorkspaceId":"ws-bailian1234"}'::jsonb, 'enc:secret')`,
      );
      await testDb.exec(migrationSql);
      const withBailian = (
        await testDb.query(
          "SELECT model_ref FROM ai_feature_models WHERE feature_id='browser_dictation'",
        )
      ).rows;
      expect(withBailian).toHaveLength(0);

      // AiHubMix 站跳过非白名单模型并选中白名单里的 gemini-4-neon
      await testDb.exec("DELETE FROM aigc_settings; DELETE FROM ai_relay_stations;");
      const hubId = randomUUID();
      await testDb.query(
        `INSERT INTO ai_relay_stations(id,name,base_url,protocol,enabled,api_key_encrypted,models_snapshot,probe_stats)
         VALUES($1::uuid,'AiHubMix','https://aihubmix.com/v1','openai',true,'enc:key',$2::jsonb,'{}'::jsonb)`,
        [
          hubId,
          JSON.stringify([
            { model: "gemini-2.5-flash", category: "chat", available: true, vision: true },
            { model: "gemini-4-neon", category: "chat", available: true, vision: true },
          ]),
        ],
      );
      await testDb.exec(migrationSql);
      const hubRow = (
        await testDb.query<{ model_ref: string }>(
          "SELECT model_ref FROM ai_feature_models WHERE feature_id='browser_dictation'",
        )
      ).rows[0];
      expect(hubRow).toEqual({
        model_ref: `relay/${hubId}/gemini-4-neon`,
      });
    } finally {
      await testDb.close();
    }
  });
});
