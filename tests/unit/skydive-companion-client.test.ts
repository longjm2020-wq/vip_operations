import { afterEach, describe, expect, it, vi } from "vitest";
import {
  parseSkydiveCompanionEvent,
  probeSkydiveCompanion,
} from "../../apps/web/src/skydive-companion-client.js";

describe("skydive-companion-client 本机伴侣探测与事件解析", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("probeSkydiveCompanion：正常返回健康对象，非预期服务或网络异常静默返回 null", async () => {
    const okPayload = {
      ok: true,
      service: "skydive-companion",
      version: "0.2.0",
      mode: "circle_guide",
      safetyState: "armed",
      realtimeRunning: false,
      realtimeBackend: null,
      activeClients: 0,
    };

    const fetchMock = vi.fn().mockResolvedValueOnce({
      ok: true,
      json: async () => okPayload,
    });
    vi.stubGlobal("fetch", fetchMock);

    const detected = await probeSkydiveCompanion(1000);
    expect(detected).toEqual(okPayload);

    // 非 skydive-companion 服务应返回 null
    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ ok: true, service: "other-app", version: "1.0.0" }),
    });
    expect(await probeSkydiveCompanion(1000)).toBeNull();

    // 网络失败应静默返回 null 而不是抛异常
    fetchMock.mockRejectedValueOnce(new Error("ECONNREFUSED"));
    expect(await probeSkydiveCompanion(1000)).toBeNull();
  });

  it("parseSkydiveCompanionEvent：准确解析各类事件并容忍非法 JSON", () => {
    expect(parseSkydiveCompanionEvent("not-json")).toBeNull();
    expect(parseSkydiveCompanionEvent(JSON.stringify({ type: "unknown_x" }))).toBeNull();

    expect(
      parseSkydiveCompanionEvent(
        JSON.stringify({
          type: "status",
          data: {
            ok: true,
            service: "skydive-companion",
            version: "0.2.0",
            mode: "circle_guide",
            safetyState: "armed",
            realtimeRunning: true,
            realtimeBackend: "gemini_live",
            activeClients: 1,
          },
        }),
      ),
    ).toMatchObject({
      type: "status",
      data: { version: "0.2.0", realtimeRunning: true },
    });

    expect(
      parseSkydiveCompanionEvent(
        JSON.stringify({
          type: "realtime_state",
          running: true,
          backend: "gemini_live",
        }),
      ),
    ).toEqual({
      type: "realtime_state",
      running: true,
      backend: "gemini_live",
    });

    expect(
      parseSkydiveCompanionEvent(
        JSON.stringify({
          type: "transcript",
          source: "model",
          text: "正在帮你打开抖音",
        }),
      ),
    ).toEqual({
      type: "transcript",
      source: "model",
      text: "正在帮你打开抖音",
    });

    expect(
      parseSkydiveCompanionEvent(
        JSON.stringify({
          type: "handoff_required",
          reason: "请扫码登录",
          keyword: "热门歌曲",
        }),
      ),
    ).toEqual({
      type: "handoff_required",
      reason: "请扫码登录",
      keyword: "热门歌曲",
    });

    expect(
      parseSkydiveCompanionEvent(
        JSON.stringify({
          type: "task_done",
          keyword: "热门歌曲",
          rowCount: 50,
          filePath: "D:\\Desktop\\songs.xlsx",
        }),
      ),
    ).toEqual({
      type: "task_done",
      keyword: "热门歌曲",
      rowCount: 50,
      filePath: "D:\\Desktop\\songs.xlsx",
    });
  });
});
