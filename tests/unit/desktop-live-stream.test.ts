import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Context } from "../../apps/api/src/core.js";
import {
  createDesktopLiveStreamSession,
  exchangeDesktopLiveWebRtcSdp,
  getDesktopLiveStreamStatus,
  revokeDesktopLiveStreamToken,
} from "../../apps/api/src/modules/workspace/desktop-live-stream.js";
import {
  claimDesktopLiveRelayTicket,
  registerDesktopLiveRelayTicket,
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
    expect(body.generation_config.thinking_level).toBe("low");
    expect(Array.isArray(body.generation_config.speech_config)).toBe(true);
    expect(body.generation_config.speech_config[0]).toEqual({
      voice: "Fola",
      language: "zh-CN",
    });
    expect(body.tools.map((t: { name: string }) => t.name)).toEqual([
      "highlight_screen_area",
      "propose_desktop_action",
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
});
