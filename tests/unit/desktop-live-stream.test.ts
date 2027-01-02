import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Context } from "../../apps/api/src/core.js";
import {
  createDesktopLiveStreamSession,
  DEFAULT_LIVE_SYSTEM_INSTRUCTION,
  exchangeDesktopLiveWebRtcSdp,
  getDesktopLiveStreamStatus,
  LIVE_SAFE_KEYS,
  revokeDesktopLiveStreamToken,
  searchDesktopLiveWeb,
} from "../../apps/api/src/modules/workspace/desktop-live-stream.js";
import {
  desktopLiveAskSchema,
  desktopPureLaunchAppIntent,
} from "../../packages/contracts/src/assistant-desktop.js";
import {
  buildBidiSetupMessage,
  claimDesktopLiveRelayTicket,
  createBidiTranslatorState,
  decodeWsPayloadToUtf8,
  registerDesktopLiveRelayTicket,
  translateBidiServerMessage,
  translateClientEventToBidi,
  validateLiveRelayClientEvent,
} from "../../apps/api/src/modules/workspace/desktop-live-stream-relay.js";
import {
  buildLiveRelayWsUrl,
  buildSilentPcm16kBase64,
  buildWsConnectEvent,
  computeLiveFrameFingerprint,
  extractLiveAudioBase64,
  extractServerLiveEvents,
  shouldPushLiveVideoFrame,
  unwrapLiveStreamEnvelope,
} from "../../apps/web/src/desktop-live-stream-helpers.js";

const mockActorContext = {
  requestId: "req-live-test-1",
  actor: {
    id: "1",
    username: "tester",
    roleCodes: ["admin"],
    permissions: ["analytics.read", "analytics.manage"],
  },
} as unknown as Context;

describe("Gemini Live v1beta desktop live stream", () => {
  const originalGeminiKey = process.env.GEMINI_API_KEY;
  const originalGoogleKey = process.env.GOOGLE_API_KEY;
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    delete process.env.GEMINI_API_KEY;
    delete process.env.GOOGLE_API_KEY;
  });

  afterEach(() => {
    if (originalGeminiKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = originalGeminiKey;
    if (originalGoogleKey === undefined) delete process.env.GOOGLE_API_KEY;
    else process.env.GOOGLE_API_KEY = originalGoogleKey;
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it("未配置官方 Gemini API Key 时状态返回 configured=false 且创建会话返回 503", async () => {
    const status = await getDesktopLiveStreamStatus(mockActorContext);
    expect(status.configured).toBe(false);
    expect(status.apiVersion).toBe("v1beta");
    expect(status.defaultModel).toBe("gemini-live-1");

    await expect(
      createDesktopLiveStreamSession(mockActorContext, {
        model: "gemini-live-1",
      }),
    ).rejects.toMatchObject({ status: 503 });
  });

  it("创建 gemini-live-1 会话严格固定 v1beta、store=false、lowercase thinking_level 和数组 speech_config 且不泄露主密钥", async () => {
    process.env.GEMINI_API_KEY = "AIzaSy-secret-master-key-do-not-leak";
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    globalThis.fetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), init });
      if (String(url).endsWith("/v1beta/interactions")) {
        return new Response(JSON.stringify({ id: "inter_live_001" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response(
        JSON.stringify({ auth_token: "auth_tokens/ephemeral_abc_123" }),
        {
          status: 200,
          headers: { "Content-Type": "application/json" },
        },
      );
    }) as typeof fetch;

    const session = await createDesktopLiveStreamSession(mockActorContext, {
      model: "gemini-live-1",
      voice: "Fola",
      language: "zh-CN",
    });

    expect(session.apiVersion).toBe("v1beta");
    expect(session.interactionId).toBe("inter_live_001");
    expect(session.authToken).toBe("auth_tokens/ephemeral_abc_123");
    expect(session.wsUrl).toContain("wss://generativelanguage.googleapis.com/v1beta/interactions/live");
    expect(session.relayWsPath).toBe(
      "/api/v1/my-workspace/assistant/desktop/live-stream/sessions/inter_live_001/socket",
    );
    expect(session.relayTicket).toMatch(/^[\w-]{43}$/);
    expect(JSON.stringify(session)).not.toContain("AIzaSy-secret-master-key-do-not-leak");

    expect(calls).toHaveLength(2);
    expect(calls[0].url).toBe("https://generativelanguage.googleapis.com/v1beta/interactions");
    const body = JSON.parse(String(calls[0].init?.body));
    expect(body.store).toBe(false);
    expect(body.model).toBe("gemini-live-1");
    expect(body).not.toHaveProperty("audio_config");
    expect(String(body.system_instruction)).toContain("propose_desktop_action");
    expect(body.generation_config.thinking_level).toBe("low");
    expect(Array.isArray(body.generation_config.speech_config)).toBe(true);
    expect(body.generation_config.speech_config[0]).toEqual({
      voice: "Fola",
      language: "zh-CN",
    });
    expect(body.tools.map((t: { name: string }) => t.name)).toEqual([
      "highlight_screen_area",
      "launch_desktop_app",
      "click_screen_area",
      "type_into_screen",
      "press_shortcut_key",
      "scroll_screen",
      "propose_desktop_action",
      "search_web",
    ]);
    expect(calls[1].url).toBe(
      "https://generativelanguage.googleapis.com/v1beta/interactions/inter_live_001/auth_tokens",
    );
  });

  it("gemini-live-duplex-1 强制使用 medium thinking_level 而非 minimal", async () => {
    process.env.GEMINI_API_KEY = "AIzaSy-duplex-key";
    let capturedBody: Record<string, unknown> | undefined;
    globalThis.fetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      if (String(url).endsWith("/v1beta/interactions")) {
        capturedBody = JSON.parse(String(init?.body));
        return new Response(JSON.stringify({ id: "inter_dup_001" }), { status: 200 });
      }
      return new Response(JSON.stringify({ auth_token: "auth_tokens/dup_tok_1" }), {
        status: 200,
      });
    }) as typeof fetch;

    await createDesktopLiveStreamSession(mockActorContext, {
      model: "gemini-live-duplex-1",
    });
    const genCfg = capturedBody?.generation_config as { thinking_level: string };
    expect(capturedBody).not.toHaveProperty("audio_config");
    expect(genCfg.thinking_level).toBe("medium");
    expect(genCfg.thinking_level).not.toBe("minimal");
  });

  it("WebRTC SDP 交换拒绝路径注入并正常透传临时 auth_token，吊销端点调用 DELETE", async () => {
    await expect(
      exchangeDesktopLiveWebRtcSdp(mockActorContext, {
        interactionId: "../evil",
        authToken: "auth_tokens/tok_123456",
        offerSdp: "v=0\r\no=- 1 1 IN IP4 127.0.0.1\r\n",
      }),
    ).rejects.toMatchObject({ status: 400 });

    globalThis.fetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      if (String(url).includes(":webrtc")) {
        expect(init?.headers).toMatchObject({ "x-goog-api-key": "auth_tokens/tok_123456" });
        return new Response(JSON.stringify({ answer_sdp: "v=0\r\ns=answer\r\n" }), {
          status: 200,
        });
      }
      expect(init?.method).toBe("DELETE");
      return new Response("", { status: 200 });
    }) as typeof fetch;

    const sdp = await exchangeDesktopLiveWebRtcSdp(mockActorContext, {
      interactionId: "inter_rtc_001",
      authToken: "auth_tokens/tok_123456",
      offerSdp: "v=0\r\no=- 1 1 IN IP4 127.0.0.1\r\n",
    });
    expect(sdp.answerSdp).toContain("s=answer");

    process.env.GEMINI_API_KEY = "AIzaSy-revoke-key";
    const revoked = await revokeDesktopLiveStreamToken(mockActorContext, {
      interactionId: "inter_rtc_001",
      authToken: "auth_tokens/tok_123456",
    });
    expect(revoked).toEqual({ revoked: true });
  });

  it("前端辅助函数正确解包 Envelope data 包装并兼容裸对象与异常输入", () => {
    const wrapped = {
      data: {
        configured: true,
        source: "env",
        defaultModel: "gemini-live-1",
        supportedModels: ["gemini-live-1", "gemini-live-duplex-1"],
        apiVersion: "v1beta",
        hint: "ready",
      },
      requestId: "req-1",
    };
    expect(
      unwrapLiveStreamEnvelope<{ configured: boolean; source: string }>(wrapped),
    ).toMatchObject({ configured: true, source: "env" });

    const bare = { configured: false, apiVersion: "v1beta" };
    expect(unwrapLiveStreamEnvelope<{ configured: boolean }>(bare)).toEqual(bare);

    expect(unwrapLiveStreamEnvelope(null)).toBeNull();
    expect(unwrapLiveStreamEnvelope("invalid")).toBeNull();
    expect(unwrapLiveStreamEnvelope([])).toBeNull();
    expect(unwrapLiveStreamEnvelope({ data: null })).toBeNull();
    expect(unwrapLiveStreamEnvelope({ data: [] })).toBeNull();
  });

  it("buildWsConnectEvent 生成官方 interaction.connect 握手帧", () => {
    expect(buildWsConnectEvent("inter_live_123")).toEqual({
      event_type: "interaction.connect",
      id: "inter_live_123",
    });
  });

  it("extractServerLiveEvents 同时支持单事件、批帧与损坏 JSON 容错", () => {
    expect(
      extractServerLiveEvents(
        JSON.stringify({ event_type: "output.transcript.delta", text: "你好" }),
      ),
    ).toEqual([{ event_type: "output.transcript.delta", text: "你好" }]);

    expect(
      extractServerLiveEvents(
        JSON.stringify({
          events: [
            { event_type: "interaction.connected" },
            null,
            "skip",
            { event_type: "output.interrupted" },
          ],
        }),
      ),
    ).toEqual([
      { event_type: "interaction.connected" },
      { event_type: "output.interrupted" },
    ]);

    expect(extractServerLiveEvents("{broken json")).toEqual([]);
    expect(extractServerLiveEvents("[]")).toEqual([]);
  });

  it("buildSilentPcm16kBase64(200) 生成 6400 字节全零 PCM 的合法 Base64", () => {
    const b64 = buildSilentPcm16kBase64(200);
    const decoded = Buffer.from(b64, "base64");
    expect(decoded.length).toBe(6400);
    expect(decoded.every((byte) => byte === 0)).toBe(true);
  });

  it("上游返回 401/403 时抛出含鉴权失败提示的 502 错误且不泄露主密钥", async () => {
    process.env.GEMINI_API_KEY = "AIzaSy-invalid-secret-key-999";
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    globalThis.fetch = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            error: {
              status: "PERMISSION_DENIED",
              message: "API key AIzaSy-invalid-secret-key-999 rejected",
            },
          }),
          { status: 403, headers: { "Content-Type": "application/json" } },
        ),
    ) as typeof fetch;

    await expect(
      createDesktopLiveStreamSession(mockActorContext, {
        model: "gemini-live-1",
      }),
    ).rejects.toSatisfy((err: unknown) => {
      const e = err as { status?: number; response?: { error?: { message?: string } }; message?: string };
      const msg = e.response?.error?.message || e.message || "";
      return (
        e.status === 502 &&
        msg.includes("鉴权失败") &&
        !JSON.stringify(e).includes("AIzaSy-invalid-secret-key-999")
      );
    });

    expect(warnSpy).toHaveBeenCalledTimes(1);
    const logLine = String(warnSpy.mock.calls[0]?.[0] ?? "");
    expect(logLine).not.toContain("AIzaSy-invalid-secret-key-999");
    expect(logLine).toContain("PERMISSION_DENIED");
    expect(logLine).toContain("[REDACTED_KEY]");
  });

  it("上游返回 400 时提示请求参数不被接受并脱敏新版 AQ. 密钥", async () => {
    const fakeNewKey = "AQ.Ab8RN6FakeSecretKeyForUnitTest1234567890";
    process.env.GEMINI_API_KEY = fakeNewKey;
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    globalThis.fetch = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            error: {
              status: "invalid_request",
              message: `Unknown parameter 'audio_config' for key ${fakeNewKey}`,
            },
          }),
          { status: 400, headers: { "Content-Type": "application/json" } },
        ),
    ) as typeof fetch;

    await expect(
      createDesktopLiveStreamSession(mockActorContext, {
        model: "gemini-live-1",
      }),
    ).rejects.toSatisfy((err: unknown) => {
      const e = err as { status?: number; response?: { error?: { message?: string } }; message?: string };
      const msg = e.response?.error?.message || e.message || "";
      return (
        e.status === 502 &&
        msg.includes("请求参数不被接受（HTTP 400）") &&
        !JSON.stringify(e).includes(fakeNewKey)
      );
    });

    expect(warnSpy).toHaveBeenCalledTimes(1);
    const logLine = String(warnSpy.mock.calls[0]?.[0] ?? "");
    expect(logLine).not.toContain(fakeNewKey);
    expect(logLine).toContain("invalid_request");
    expect(logLine).toContain("[REDACTED_KEY]");
  });

  it("免代理中继票据严格单次有效且校验用户与 interactionId 归属", () => {
    const ticket = registerDesktopLiveRelayTicket({
      interactionId: "inter_relay_01",
      userId: "42",
      authToken: "auth_tokens/ephemeral_xyz",
      model: "gemini-live-1",
    });
    expect(ticket).toMatch(/^[\w-]{43}$/);
    expect(claimDesktopLiveRelayTicket("inter_relay_01", "99", ticket)).toBeNull();
    expect(claimDesktopLiveRelayTicket("inter_other", "42", ticket)).toBeNull();
    expect(claimDesktopLiveRelayTicket("inter_relay_01", "42", "bad")).toBeNull();
    const claimed = claimDesktopLiveRelayTicket("inter_relay_01", "42", ticket);
    expect(claimed).toMatchObject({
      interactionId: "inter_relay_01",
      userId: "42",
      authToken: "auth_tokens/ephemeral_xyz",
      model: "gemini-live-1",
    });
    // 第二次认领必须失败（单次票据）
    expect(claimDesktopLiveRelayTicket("inter_relay_01", "42", ticket)).toBeNull();
  });

  it("validateLiveRelayClientEvent 严格执行上行事件白名单校验", () => {
    expect(
      validateLiveRelayClientEvent({
        event_type: "input.audio.append",
        data: Buffer.alloc(640).toString("base64"),
      }),
    ).toEqual({
      event_type: "input.audio.append",
      data: Buffer.alloc(640).toString("base64"),
    });
    expect(
      validateLiveRelayClientEvent({
        event_type: "input.video.append",
        data: "abc123",
        mime_type: "image/jpeg",
      }),
    ).toEqual({
      event_type: "input.video.append",
      data: "abc123",
      mime_type: "image/jpeg",
    });
    expect(
      validateLiveRelayClientEvent({
        event_type: "input",
        content: [{ type: "text", text: "你好" }],
        mode: "immediate",
      }),
    ).toEqual({
      event_type: "input",
      content: [{ type: "text", text: "你好" }],
      mode: "immediate",
    });
    expect(
      validateLiveRelayClientEvent({
        event_type: "function_result",
        call_id: "call_1",
        name: "highlight_screen_area",
        is_error: false,
        result: { ok: true },
      }),
    ).toMatchObject({ event_type: "function_result", call_id: "call_1" });
    expect(
      validateLiveRelayClientEvent({ event_type: "interaction.complete" }),
    ).toEqual({ event_type: "interaction.complete" });

    // 非法负载必须拒绝
    expect(
      validateLiveRelayClientEvent({
        event_type: "input.audio.append",
        data: "x".repeat(70000),
      }),
    ).toBeNull();
    expect(
      validateLiveRelayClientEvent({
        event_type: "input.video.append",
        data: "abc",
        mime_type: "image/png",
      }),
    ).toBeNull();
    expect(
      validateLiveRelayClientEvent({
        event_type: "input",
        content: [{ type: "text", text: "hi" }],
        mode: "invalid",
      }),
    ).toBeNull();
    expect(
      validateLiveRelayClientEvent({ event_type: "interaction.update" }),
    ).toBeNull();
  });

  it("前端中继 URL、智能帧差与 24kHz 音频提取辅助函数正确工作", () => {
    expect(
      buildLiveRelayWsUrl(
        "/api/v1/my-workspace/assistant/desktop/live-stream/sessions/inter_1/socket",
        "https://vip-web-production.up.railway.app/my-workspace",
      ),
    ).toBe(
      "wss://vip-web-production.up.railway.app/api/v1/my-workspace/assistant/desktop/live-stream/sessions/inter_1/socket",
    );
    expect(
      buildLiveRelayWsUrl(
        "/api/v1/test/socket",
        "http://localhost:5173/my-workspace",
      ),
    ).toBe("ws://localhost:5173/api/v1/test/socket");

    const fpA = computeLiveFrameFingerprint({
      app: "excel",
      title: "新品表",
      width: 960,
      height: 540,
      jpegBase64: "AAAA".repeat(100),
    });
    const fpB = computeLiveFrameFingerprint({
      app: "excel",
      title: "新品表",
      width: 960,
      height: 540,
      jpegBase64: "BBBB".repeat(100),
    });
    expect(fpA).not.toBe(fpB);
    // 首帧必推
    expect(
      shouldPushLiveVideoFrame({
        fingerprint: fpA,
        lastFingerprint: "",
        nowMs: 1000,
        lastPushedAtMs: 0,
      }),
    ).toBe(true);
    // 静止画面在 4000ms 内跳过
    expect(
      shouldPushLiveVideoFrame({
        fingerprint: fpA,
        lastFingerprint: fpA,
        nowMs: 2500,
        lastPushedAtMs: 1000,
      }),
    ).toBe(false);
    // 静止画面到达心跳间隔推送
    expect(
      shouldPushLiveVideoFrame({
        fingerprint: fpA,
        lastFingerprint: fpA,
        nowMs: 5000,
        lastPushedAtMs: 1000,
      }),
    ).toBe(true);
    // 画面变化且超过 900ms 立即推送
    expect(
      shouldPushLiveVideoFrame({
        fingerprint: fpB,
        lastFingerprint: fpA,
        nowMs: 1950,
        lastPushedAtMs: 1000,
      }),
    ).toBe(true);

    // 音频提取：过滤 <=4 字节全零前导静音碎片
    const zeroTiny = Buffer.from([0, 0, 0, 0]).toString("base64");
    const validPcm = Buffer.from([1, 2, 3, 4, 5, 6]).toString("base64");
    expect(
      extractLiveAudioBase64({ event_type: "output.audio.append", data: zeroTiny }),
    ).toBeNull();
    expect(
      extractLiveAudioBase64({ event_type: "output.audio.append", data: validPcm }),
    ).toBe(validPcm);
    expect(
      extractLiveAudioBase64({
        event_type: "step.delta",
        delta: { type: "audio", data: validPcm },
      }),
    ).toBe(validPcm);
    expect(
      extractLiveAudioBase64({
        event_type: "step.delta",
        delta: { type: "text", text: "ignored" },
      }),
    ).toBeNull();
  });

  it("buildBidiSetupMessage 构造符合官方 v1beta schema 的首包且 thinkingLevel 为全大写 MINIMAL", () => {
    const msg = buildBidiSetupMessage({
      model: "gemini-live-1",
      voice: "Fola",
      systemInstruction: "测试指令",
    }) as {
      setup: {
        model: string;
        generationConfig: {
          responseModalities: string[];
          speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: string } } };
          thinkingConfig: { thinkingLevel: string };
        };
        realtimeInputConfig: {
          automaticActivityDetection: {
            startOfSpeechSensitivity: string;
            endOfSpeechSensitivity: string;
            prefixPaddingMs: number;
            silenceDurationMs: number;
          };
        };
        systemInstruction: { parts: Array<{ text: string }> };
        inputAudioTranscription: Record<string, unknown>;
        outputAudioTranscription: Record<string, unknown>;
        contextWindowCompression: { slidingWindow: Record<string, unknown> };
        tools: Array<{
          functionDeclarations: Array<{
            name: string;
            parameters: { type: string; properties: Record<string, { type: string }> };
          }>;
        }>;
      };
    };

    expect(msg.setup.model).toBe("models/gemini-live-1");
    expect(msg.setup.generationConfig.responseModalities).toEqual(["AUDIO"]);
    expect(
      msg.setup.generationConfig.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName,
    ).toBe("Fola");
    expect(msg.setup.generationConfig.thinkingConfig.thinkingLevel).toBe("MINIMAL");
    expect(msg.setup.realtimeInputConfig.automaticActivityDetection).toEqual({
      startOfSpeechSensitivity: "START_SENSITIVITY_HIGH",
      endOfSpeechSensitivity: "END_SENSITIVITY_HIGH",
      prefixPaddingMs: 100,
      silenceDurationMs: 400,
    });
    expect(msg.setup.systemInstruction.parts[0]?.text).toBe("测试指令");
    expect(msg.setup.inputAudioTranscription).toEqual({});
    expect(msg.setup.outputAudioTranscription).toEqual({});
    expect(msg.setup.contextWindowCompression).toEqual({ slidingWindow: {} });
    const decls = msg.setup.tools[0]?.functionDeclarations ?? [];
    expect(decls.map((d) => d.name)).toEqual([
      "highlight_screen_area",
      "launch_desktop_app",
      "click_screen_area",
      "type_into_screen",
      "press_shortcut_key",
      "scroll_screen",
      "propose_desktop_action",
      "search_web",
    ]);
    expect(decls[0]?.parameters.type).toBe("OBJECT");
    expect(decls[0]?.parameters.properties.x?.type).toBe("INTEGER");
    expect(decls[1]?.parameters.properties.app?.type).toBe("STRING");
    expect(decls[2]?.parameters.properties.x?.type).toBe("INTEGER");
    expect(decls[2]?.parameters.properties.y?.type).toBe("INTEGER");
    expect(decls[2]?.parameters.properties.targetText?.type).toBe("STRING");
    expect(decls[3]?.parameters.properties.pressEnter?.type).toBe("BOOLEAN");
    expect(decls[3]?.parameters.properties.targetText?.type).toBe("STRING");
    expect(decls[4]?.parameters.properties.key?.type).toBe("STRING");
    expect(
      (decls[4]?.parameters.properties.key as unknown as { enum?: string[] })?.enum,
    ).toEqual([...LIVE_SAFE_KEYS]);
    expect(decls[5]?.parameters.properties.amount?.type).toBe("INTEGER");
    expect(decls[6]?.parameters.properties.instruction?.type).toBe("STRING");
  });

  it("decodeWsPayloadToUtf8 正确解码 Buffer、Buffer[]、ArrayBuffer 与 string", () => {
    const json = JSON.stringify({ setupComplete: {} });
    expect(decodeWsPayloadToUtf8(json)).toBe(json);
    expect(decodeWsPayloadToUtf8(Buffer.from(json, "utf8"))).toBe(json);
    const full = Buffer.from(json, "utf8");
    const mid = Math.floor(full.length / 2);
    expect(decodeWsPayloadToUtf8([full.subarray(0, mid), full.subarray(mid)])).toBe(json);
    const ab = full.buffer.slice(full.byteOffset, full.byteOffset + full.byteLength);
    expect(decodeWsPayloadToUtf8(ab)).toBe(json);
  });

  it("translateClientEventToBidi 正确翻译音频、视频、文字与工具回执", () => {
    expect(
      translateClientEventToBidi({
        event_type: "input.audio.append",
        data: "PCM_B64",
      }),
    ).toEqual({
      realtimeInput: {
        audio: { data: "PCM_B64", mimeType: "audio/pcm;rate=16000" },
      },
    });
    expect(
      translateClientEventToBidi({
        event_type: "input.video.append",
        data: "JPG_B64",
        mime_type: "image/jpeg",
      }),
    ).toEqual({
      realtimeInput: {
        video: { data: "JPG_B64", mimeType: "image/jpeg" },
      },
    });
    expect(
      translateClientEventToBidi({
        event_type: "input",
        content: [{ type: "text", text: "帮我打开记事本" }],
        mode: "immediate",
      }),
    ).toEqual({
      realtimeInput: { text: "帮我打开记事本" },
    });
    expect(
      translateClientEventToBidi({
        event_type: "function_result",
        call_id: "fc_1",
        name: "propose_desktop_action",
        is_error: false,
        result: { ok: true },
      }),
    ).toEqual({
      toolResponse: {
        functionResponses: [
          {
            id: "fc_1",
            name: "propose_desktop_action",
            response: { ok: true },
          },
        ],
      },
    });
    expect(
      translateClientEventToBidi({
        event_type: "function_result",
        call_id: "fc_2",
        name: "propose_desktop_action",
        is_error: true,
        result: { error: "未授权" },
      }),
    ).toEqual({
      toolResponse: {
        functionResponses: [
          {
            id: "fc_2",
            name: "propose_desktop_action",
            response: { error: "未授权" },
          },
        ],
      },
    });
    expect(
      translateClientEventToBidi({
        event_type: "function_result",
        call_id: "fc_3",
        name: "click_screen_area",
        is_error: true,
        result: {
          ok: false,
          effectVerified: false,
          likelyMissed: true,
          hitControl: "Pane",
          error: "画面无变化",
        },
      }),
    ).toEqual({
      toolResponse: {
        functionResponses: [
          {
            id: "fc_3",
            name: "click_screen_area",
            response: {
              ok: false,
              effectVerified: false,
              likelyMissed: true,
              hitControl: "Pane",
              error: "画面无变化",
            },
          },
        ],
      },
    });
    expect(
      translateClientEventToBidi({ event_type: "interaction.complete" }),
    ).toBeNull();
  });

  it("translateBidiServerMessage 正确翻译握手、音频、字幕、打断、工具调用、goAway 与脱敏错误", () => {
    const state = createBidiTranslatorState();

    const setup = translateBidiServerMessage(JSON.stringify({ setupComplete: {} }), state);
    expect(setup.setupComplete).toBe(true);
    expect(setup.events).toEqual([{ event_type: "interaction.connected" }]);

    const interim = translateBidiServerMessage(
      JSON.stringify({
        serverContent: { interimInputTranscription: { text: "帮我" } },
      }),
      state,
    );
    expect(interim.events).toEqual([
      {
        event_type: "output.transcript.delta",
        transcript_id: "u-1",
        source: "user",
        text: "帮我",
        replace: true,
      },
    ]);

    const finalIn = translateBidiServerMessage(
      JSON.stringify({
        serverContent: { inputTranscription: { text: "帮我打开记事本" } },
      }),
      state,
    );
    expect(finalIn.events).toEqual([
      {
        event_type: "output.transcript.delta",
        transcript_id: "u-1",
        source: "user",
        text: "帮我打开记事本",
      },
    ]);

    const modelOut = translateBidiServerMessage(
      JSON.stringify({
        serverContent: {
          modelTurn: {
            parts: [
              { inlineData: { mimeType: "audio/pcm;rate=24000", data: "AUDIO24K" } },
              { inlineData: { mimeType: "image/png", data: "SKIP_IMAGE" } },
            ],
          },
          outputTranscription: { text: "好的" },
          turnComplete: true,
        },
      }),
      state,
    );
    expect(modelOut.events).toEqual([
      { event_type: "output.audio.append", data: "AUDIO24K" },
      {
        event_type: "output.transcript.delta",
        transcript_id: "m-1",
        source: "model",
        text: "好的",
      },
      { event_type: "interaction.status_update", status: "idle" },
    ]);

    const interrupted = translateBidiServerMessage(
      JSON.stringify({ serverContent: { interrupted: true } }),
      state,
    );
    expect(interrupted.events).toEqual([{ event_type: "output.interrupted" }]);

    const tool = translateBidiServerMessage(
      JSON.stringify({
        toolCall: {
          functionCalls: [
            {
              id: "call_99",
              name: "propose_desktop_action",
              args: { instruction: "打开记事本" },
            },
          ],
        },
      }),
      state,
    );
    expect(tool.events).toEqual([
      {
        event_type: "function_call",
        call_id: "call_99",
        name: "propose_desktop_action",
        arguments: { instruction: "打开记事本" },
      },
    ]);

    const goAway = translateBidiServerMessage(
      JSON.stringify({ goAway: { timeLeft: "50s" } }),
      state,
    );
    expect(goAway.events).toEqual([
      { event_type: "interaction.requires_reconnection" },
    ]);

    const err = translateBidiServerMessage(
      JSON.stringify({
        error: {
          status: "INVALID_ARGUMENT",
          message: "bad key AIzaSy-secret-token-12345",
        },
      }),
      state,
    );
    expect(err.events).toEqual([
      {
        event_type: "error",
        error: {
          code: "INVALID_ARGUMENT",
          message: "bad key [REDACTED_KEY]",
        },
      },
    ]);
  });

  it("desktopPureLaunchAppIntent 精准匹配纯打开常用应用指令并拒绝复合与敏感指令", () => {
    expect(desktopPureLaunchAppIntent("打开记事本")).toBe("notepad");
    expect(desktopPureLaunchAppIntent("帮我打开记事本应用")).toBe("notepad");
    expect(desktopPureLaunchAppIntent("小序，打开微信")).toBe("wechat");
    expect(desktopPureLaunchAppIntent("在我的电脑上打开计算器吧。")).toBe("calc");
    expect(desktopPureLaunchAppIntent("打开汽水音乐")).toBe("qishui");
    expect(desktopPureLaunchAppIntent("打开剪映")).toBe("jianying");
    expect(desktopPureLaunchAppIntent("切换到谷歌浏览器")).toBe("chrome");
    // 复合指令与非白名单/敏感指令必须返回 undefined
    expect(desktopPureLaunchAppIntent("打开汽水音乐，播放童话")).toBeUndefined();
    expect(desktopPureLaunchAppIntent("打开记事本输入hello")).toBeUndefined();
    expect(desktopPureLaunchAppIntent("打开微信给张三发消息")).toBeUndefined();
    expect(desktopPureLaunchAppIntent("打开powershell")).toBeUndefined();
    expect(desktopPureLaunchAppIntent("打开终端")).toBeUndefined();
    expect(desktopPureLaunchAppIntent("打开记事本然后关闭")).toBeUndefined();
  });

  it("desktopLiveAskSchema 允许复杂窗口最长 12000 字符的 controls", () => {
    const parsed = desktopLiveAskSchema.parse({
      question: "右上角按钮在哪",
      image: "AAAA",
      width: 640,
      height: 360,
      window: "工作台",
      application: "chrome",
      controls: "c".repeat(11500),
    });
    expect(parsed.controls?.length).toBe(11500);
  });

  it("DEFAULT_LIVE_SYSTEM_INSTRUCTION 强制包含反虚假汇报与聊天软件禁止自动回车规则", () => {
    expect(DEFAULT_LIVE_SYSTEM_INSTRUCTION).toContain("严禁虚假汇报");
    expect(DEFAULT_LIVE_SYSTEM_INSTRUCTION).toContain("executed: true");
    expect(DEFAULT_LIVE_SYSTEM_INSTRUCTION).toContain("effectVerified: true");
    expect(DEFAULT_LIVE_SYSTEM_INSTRUCTION).toContain("targetText");
    expect(DEFAULT_LIVE_SYSTEM_INSTRUCTION).toContain("坐标参考刻度网格");
    expect(DEFAULT_LIVE_SYSTEM_INSTRUCTION).toContain("红色十字准星");
    expect(DEFAULT_LIVE_SYSTEM_INSTRUCTION).toContain("queued: true");
    expect(DEFAULT_LIVE_SYSTEM_INSTRUCTION).toContain("guideOnly: true");
    expect(DEFAULT_LIVE_SYSTEM_INSTRUCTION).toContain("enterBlockedForChat: true");
    expect(DEFAULT_LIVE_SYSTEM_INSTRUCTION).toContain("禁止替用户按回车发送消息");
    expect(DEFAULT_LIVE_SYSTEM_INSTRUCTION).toContain("click_screen_area");
    expect(DEFAULT_LIVE_SYSTEM_INSTRUCTION).toContain("type_into_screen");
    expect(DEFAULT_LIVE_SYSTEM_INSTRUCTION).toContain("press_shortcut_key");
    expect(DEFAULT_LIVE_SYSTEM_INSTRUCTION).toContain("scroll_screen");
    expect(DEFAULT_LIVE_SYSTEM_INSTRUCTION).toContain("propose_desktop_action");
    expect(DEFAULT_LIVE_SYSTEM_INSTRUCTION).toContain("search_web");
  });

  it("searchDesktopLiveWeb 解析公开 RSS 摘要返回免扣费实时检索结果", async () => {
    const sampleRss = `<?xml version="1.0" encoding="utf-8"?>
      <rss version="2.0"><channel>
        <item>
          <title>2027 服装供应链智能制造峰会最新动态</title>
          <link>https://news.example.com/apparel-2027</link>
          <description>聚焦柔性快反与 AI 企划协同。</description>
          <pubDate>Sat, 02 Jan 2027 12:00:00 GMT</pubDate>
        </item>
      </channel></rss>`;
    globalThis.fetch = vi.fn(async (url: string | URL | Request) => {
      const u = String(url);
      if (u.includes("format=rss")) {
        return new Response(sampleRss, { status: 200 });
      }
      return new Response("<html></html>", { status: 200 });
    }) as typeof fetch;

    const res = await searchDesktopLiveWeb(mockActorContext, {
      query: "最新服装行业资讯",
    });
    expect(res.query).toBe("最新服装行业资讯");
    expect(res.items.length).toBe(1);
    expect(res.items[0]).toMatchObject({
      title: "2027 服装供应链智能制造峰会最新动态",
      url: "https://news.example.com/apparel-2027",
      snippet: "聚焦柔性快反与 AI 企划协同。",
    });
  });
});
