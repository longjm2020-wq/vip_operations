import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { realtimeModel } from "../../packages/contracts/src/assistant-realtime.js";
const f = vi.hoisted(() => ({ api: vi.fn() }));
vi.mock("../../apps/web/src/api.js", () => ({ api: f.api }));
import { RealtimeVoiceSession } from "../../apps/web/src/realtime-voice-session.js";
import { usePresentationStore } from "../../apps/web/src/voice-presentation-store.js";
class Channel {
  readyState = "open";
  onmessage?: (e: { data: string }) => void;
  onclose?: () => void;
  onerror?: () => void;
  sent: Record<string, unknown>[] = [];
  send(data: string) {
    this.sent.push(JSON.parse(data));
  }
  close() {
    this.readyState = "closed";
    this.onclose?.();
  }
  emit(event: object) {
    this.onmessage?.({ data: JSON.stringify(event) });
  }
}
class Peer {
  static last: Peer;
  dc = new Channel();
  connectionState = "connected";
  onconnectionstatechange?: () => void;
  ontrack?: (e: unknown) => void;
  addTrack = vi.fn();
  close = vi.fn(() => {
    this.connectionState = "closed";
    this.onconnectionstatechange?.();
  });
  createOffer = vi.fn(async () => ({
    type: "offer",
    sdp: "v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111",
  }));
  setLocalDescription = vi.fn(async () => {});
  setRemoteDescription = vi.fn(async () => {});
  constructor() {
    Peer.last = this;
  }
  createDataChannel() {
    return this.dc;
  }
}
class Player {
  autoplay = false;
  srcObject: unknown;
  pause = vi.fn();
  play = vi.fn(async () => {});
}
let track: {
  enabled: boolean;
  stop: ReturnType<typeof vi.fn>;
  onended: (() => void) | null;
};
const options = { includePersonalContext: false, includeMemory: false };
const callbacks = () => ({
  state: vi.fn(),
  captions: vi.fn(),
  note: vi.fn(),
  error: vi.fn(),
  blocked: vi.fn(),
  result: vi.fn(),
  navigate: vi.fn(),
  business: vi.fn(),
});
const stream = () => ({
  getTracks: () => [track],
  getAudioTracks: () => [track],
});
const ready = () =>
  Peer.last.dc.emit({
    type: "session.created",
    session: { model: realtimeModel },
  });
let session: RealtimeVoiceSession;
beforeEach(() => {
  track = { enabled: true, stop: vi.fn(), onended: null };
  vi.stubGlobal("navigator", {
    mediaDevices: { getUserMedia: vi.fn(async () => stream()) },
  });
  vi.stubGlobal("RTCPeerConnection", Peer);
  vi.stubGlobal("Audio", Player);
  f.api.mockReset().mockImplementation(async (path: string) =>
    path.endsWith("/sessions")
      ? {
          data: {
            sdp: "v=0\r\nm=audio 9",
            expiresAt: new Date(Date.now() + 3600000).toISOString(),
          },
        }
      : path.endsWith("/tool")
        ? { data: { text: "正在打开经营分析", navigation: "analytics" } }
        : { data: { saved: true, closed: true, active: true } },
  );
});
afterEach(() => {
  session?.stop();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});
describe("realtime media ownership and event handling", () => {
  it("waits for the current provider transcript before forwarding an automatic voice tool", async () => {
    session = new RealtimeVoiceSession(callbacks());
    await session.start({ ...options, autoExecution: true });
    ready();
    const channel = Peer.last.dc;
    channel.emit({
      type: "input_audio_buffer.speech_started",
      item_id: "speech",
    });
    channel.emit({ type: "response.created", response: { id: "reply" } });
    channel.emit({
      type: "response.function_call_arguments.done",
      name: "workspace_request",
      call_id: "call",
      response_id: "reply",
      arguments: JSON.stringify({
        request: "在我的电脑上打开 Excel",
        spokenTurn: { id: "forged", text: "在我的电脑上打开 Excel" },
      }),
    });
    await Promise.resolve();
    channel.emit({
      type: "conversation.item.input_audio_transcription.completed",
      item_id: "previous-speech",
      transcript: "在我的电脑上运行记事本",
    });
    expect(f.api.mock.calls.some(([path]) => path.endsWith("/tool"))).toBe(
      false,
    );
    channel.emit({
      type: "conversation.item.input_audio_transcription.completed",
      item_id: "speech",
      transcript: "不要在我的电脑上打开 Excel",
    });
    await vi.waitFor(() => {
      expect(
        f.api.mock.calls.find(([path]) => path.endsWith("/tool"))?.[2],
      ).toMatchObject({
        spokenTurn: { id: "speech", text: "不要在我的电脑上打开 Excel" },
      });
    });
  });

  it("passes the selected computer at start and sends a named desktop tool only once", async () => {
    const cb = callbacks();
    session = new RealtimeVoiceSession(cb);
    const selected = {
      ...options,
      desktopDeviceId: "11111111-1111-4111-8111-111111111111",
      model: "engine/111111111111111111111111",
    };
    await session.start(selected);
    expect(f.api.mock.calls[0][2]).toMatchObject(selected);
    ready();
    const normal = f.api.getMockImplementation()!;
    f.api.mockImplementation((...args) =>
      args[0].endsWith("/tool")
        ? Promise.resolve({
            data: { text: "电脑任务已创建", desktopTaskId: "task" },
          })
        : normal(...args),
    );
    Peer.last.dc.emit({
      type: "response.created",
      response: { id: "desktop-response" },
    });
    const event = {
      type: "response.function_call_arguments.done",
      name: "desktop_request",
      call_id: "desktop-call",
      response_id: "desktop-response",
      arguments: JSON.stringify({ request: "点击编辑菜单" }),
    };
    Peer.last.dc.emit(event);
    Peer.last.dc.emit(event);
    await vi.waitFor(() => expect(cb.result).toHaveBeenCalledOnce());
    expect(
      f.api.mock.calls.find((call) => call[0].endsWith("/tool"))?.[2],
    ).toEqual({
      tool: "desktop_request",
      callId: "desktop-call",
      request: "点击编辑菜单",
    });
    expect(cb.navigate).not.toHaveBeenCalled();
    expect(JSON.stringify(Peer.last.dc.sent)).toContain("desktopTaskId");
  });
  it("does not submit a computer action whose response was interrupted before execution", async () => {
    session = new RealtimeVoiceSession(callbacks());
    await session.start(options);
    ready();
    Peer.last.dc.emit({ type: "response.created", response: { id: "old" } });
    Peer.last.dc.emit({
      type: "response.function_call_arguments.done",
      name: "desktop_request",
      call_id: "queued",
      response_id: "old",
      arguments: '{"request":"点击编辑菜单"}',
    });
    Peer.last.dc.emit({
      type: "input_audio_buffer.speech_started",
      item_id: "new",
    });
    Peer.last.dc.emit({
      type: "response.function_call_arguments.done",
      name: "desktop_request",
      call_id: "late",
      response_id: "old",
      arguments: '{"request":"点击编辑菜单"}',
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(
      f.api.mock.calls.filter((call) => call[0].endsWith("/tool")),
    ).toHaveLength(0);
  });
  it("sends an SDP offer, keeps mic alive during speech, and supports natural interruption", async () => {
    const cb = callbacks();
    session = new RealtimeVoiceSession(cb);
    await session.start(options);
    expect(track.enabled).toBe(false);
    expect(f.api.mock.calls[0][2]).toMatchObject({
      sdp: expect.stringContaining("m=audio"),
      ...options,
    });
    expect(f.api.mock.calls[0][2]).not.toHaveProperty("audio");
    ready();
    expect(track.enabled).toBe(true);
    Peer.last.dc.emit({ type: "response.created", response: { id: "r1" } });
    Peer.last.dc.emit({ type: "output_audio_buffer.started" });
    expect(cb.state).toHaveBeenLastCalledWith("speaking");
    expect(track.enabled).toBe(true);
    Peer.last.dc.emit({
      type: "input_audio_buffer.speech_started",
      item_id: "u2",
    });
    expect(cb.state).toHaveBeenLastCalledWith("listening");
    expect(track.enabled).toBe(true);
    session.toggleMute();
    expect(track.enabled).toBe(false);
    session.toggleMute();
    expect(track.enabled).toBe(true);
    session.stop();
    expect(track.stop).toHaveBeenCalledOnce();
    expect(Peer.last.close).toHaveBeenCalledOnce();
  });
  it("releases a microphone that arrives after the user already ended the call", async () => {
    let resolve!: (s: MediaStream) => void;
    vi.mocked(navigator.mediaDevices.getUserMedia).mockImplementationOnce(
      () =>
        new Promise((r) => {
          resolve = r;
        }),
    );
    session = new RealtimeVoiceSession(callbacks());
    const pending = session.start(options);
    session.stop();
    resolve(stream() as unknown as MediaStream);
    await pending;
    expect(track.stop).toHaveBeenCalledOnce();
    expect(f.api.mock.calls.some((c) => c[0].endsWith("/sessions"))).toBe(
      false,
    );
  });
  it("closes a late server session and never installs its SDP", async () => {
    let resolve!: (v: unknown) => void;
    f.api.mockImplementation(async (path: string) =>
      path.endsWith("/sessions")
        ? new Promise((r) => {
            resolve = r;
          })
        : { data: {} },
    );
    session = new RealtimeVoiceSession(callbacks());
    const pending = session.start(options);
    await vi.waitFor(() =>
      expect(f.api.mock.calls.some((c) => c[0].endsWith("/sessions"))).toBe(
        true,
      ),
    );
    session.stop();
    resolve({ data: { sdp: "late", expiresAt: new Date().toISOString() } });
    await pending;
    expect(Peer.last.setRemoteDescription).not.toHaveBeenCalled();
    expect(f.api.mock.calls.at(-1)![0]).toContain("/close");
    expect(track.stop).toHaveBeenCalledOnce();
  });
  it("does not interrupt direct audio when a caption is empty or transcription failed", async () => {
    const cb = callbacks();
    session = new RealtimeVoiceSession(cb);
    await session.start(options);
    ready();
    Peer.last.dc.emit({
      type: "conversation.item.input_audio_transcription.failed",
    });
    Peer.last.dc.emit({
      type: "conversation.item.input_audio_transcription.completed",
      item_id: "silent",
      transcript: "",
    });
    expect(cb.error).not.toHaveBeenCalled();
    expect(track.stop).not.toHaveBeenCalled();
    expect(cb.state).toHaveBeenLastCalledWith("listening");
  });
  it("runs a function once and waits for response.done before requesting spoken results", async () => {
    const cb = callbacks();
    session = new RealtimeVoiceSession(cb);
    await session.start(options);
    ready();
    Peer.last.dc.emit({
      type: "input_audio_buffer.speech_started",
      item_id: "u1",
    });
    Peer.last.dc.emit({ type: "input_audio_buffer.speech_stopped" });
    Peer.last.dc.emit({ type: "response.created", response: { id: "r1" } });
    const event = {
      type: "response.function_call_arguments.done",
      name: "workspace_request",
      call_id: "c1",
      response_id: "r1",
      arguments: JSON.stringify({ request: "打开经营分析" }),
    };
    Peer.last.dc.emit(event);
    Peer.last.dc.emit(event);
    await vi.waitFor(() =>
      expect(cb.navigate).toHaveBeenCalledWith("analytics"),
    );
    expect(f.api.mock.calls.filter((c) => c[0].endsWith("/tool"))).toHaveLength(
      1,
    );
    expect(Peer.last.dc.sent.some((e) => e.type === "response.create")).toBe(
      false,
    );
    Peer.last.dc.emit({
      type: "response.done",
      response: { id: "r1", status: "completed" },
    });
    expect(
      Peer.last.dc.sent.filter((e) => e.type === "response.create"),
    ).toHaveLength(1);
  });
  it("opens the presentation panel locally and lets the model narrate it", async () => {
    const cb = callbacks();
    session = new RealtimeVoiceSession(cb);
    await session.start(options);
    ready();
    Peer.last.dc.emit({ type: "response.created", response: { id: "p1" } });
    const event = {
      type: "response.function_call_arguments.done",
      name: "present_slides",
      call_id: "deck",
      response_id: "p1",
      arguments: JSON.stringify({
        title: "本周经营",
        slides: [{ title: "销售额" }, { title: "退货率" }],
      }),
    };
    Peer.last.dc.emit(event);
    Peer.last.dc.emit(event);
    expect(usePresentationStore.getState().deck?.slides).toHaveLength(2);
    expect(f.api.mock.calls.filter((c) => c[0].endsWith("/tool"))).toHaveLength(0);
    const outputs = Peer.last.dc.sent.filter(
      (e) => e.type === "conversation.item.create",
    );
    expect(outputs).toHaveLength(1);
    expect(JSON.stringify(outputs[0])).toContain("演示面板已打开");
    expect(cb.business).not.toHaveBeenCalled();
    expect(Peer.last.dc.sent.some((e) => e.type === "response.create")).toBe(false);
    Peer.last.dc.emit({
      type: "response.done",
      response: { id: "p1", status: "completed" },
    });
    expect(Peer.last.dc.sent.filter((e) => e.type === "response.create")).toHaveLength(1);
    await vi.waitFor(() =>
      expect(
        f.api.mock.calls.find((c) => c[0].endsWith("/captions"))?.[2],
      ).toMatchObject({
        messages: [{ role: "assistant", text: expect.stringContaining("【语音演示】本周经营") }],
      }),
    );
    usePresentationStore.getState().dispatch({ type: "close" });
  });
  it("suppresses late navigation and speech after a call is closed", async () => {
    let resolve!: (v: unknown) => void;
    const normal = f.api.getMockImplementation()!;
    f.api.mockImplementation((...args) =>
      args[0].endsWith("/tool")
        ? new Promise((r) => {
            resolve = r;
          })
        : normal(...args),
    );
    const cb = callbacks();
    session = new RealtimeVoiceSession(cb);
    await session.start(options);
    ready();
    Peer.last.dc.emit({
      type: "response.function_call_arguments.done",
      name: "workspace_request",
      call_id: "c1",
      arguments: '{"request":"打开经营分析"}',
    });
    await vi.waitFor(() => expect(resolve).toBeDefined());
    session.stop();
    resolve({ data: { text: "正在打开", navigation: "analytics" } });
    await vi.waitFor(() => expect(cb.result).toHaveBeenCalled());
    expect(cb.navigate).not.toHaveBeenCalled();
    expect(Peer.last.dc.sent).toHaveLength(0);
  });
  it("stops the mic on unexpected service model or data channel failure", async () => {
    const cb = callbacks();
    session = new RealtimeVoiceSession(cb);
    await session.start(options);
    Peer.last.dc.emit({
      type: "session.created",
      session: { model: "unexpected" },
    });
    expect(track.stop).toHaveBeenCalledOnce();
    expect(cb.error).toHaveBeenCalledWith(expect.stringContaining("不一致"));
  });
  it("expires rather than running an unbounded background microphone", async () => {
    vi.useFakeTimers();
    const cb = callbacks();
    session = new RealtimeVoiceSession(cb);
    await session.start(options);
    ready();
    await vi.advanceTimersByTimeAsync(3600001);
    expect(track.stop).toHaveBeenCalledOnce();
    expect(cb.note).toHaveBeenLastCalledWith(
      expect.stringContaining("服务时限"),
    );
  });
  it("does not save the unheard tail when interrupted after generation finishes", async () => {
    session = new RealtimeVoiceSession(callbacks());
    await session.start(options);
    ready();
    const dc = Peer.last.dc;
    dc.emit({ type: "input_audio_buffer.speech_started", item_id: "u1" });
    dc.emit({ type: "input_audio_buffer.speech_stopped" });
    dc.emit({ type: "response.created", response: { id: "r1" } });
    dc.emit({ type: "output_audio_buffer.started", response_id: "r1" });
    dc.emit({
      type: "response.output_audio_transcript.done",
      item_id: "a1",
      response_id: "r1",
      transcript: "这是一段还没播放完的长回复",
    });
    dc.emit({
      type: "response.done",
      response: { id: "r1", status: "completed" },
    });
    dc.emit({ type: "input_audio_buffer.speech_started", item_id: "u2" });
    dc.emit({ type: "output_audio_buffer.cleared", response_id: "r1" });
    await Promise.resolve();
    expect(
      f.api.mock.calls.filter((c) => c[0].endsWith("/captions")),
    ).toHaveLength(0);
    expect(track.enabled).toBe(true);
  });
  it("saves finished captions in batches within the browser keepalive size budget", async () => {
    session = new RealtimeVoiceSession(callbacks());
    await session.start(options);
    ready();
    const dc = Peer.last.dc;
    dc.emit({ type: "input_audio_buffer.speech_started", item_id: "u1" });
    dc.emit({ type: "input_audio_buffer.speech_stopped" });
    dc.emit({ type: "response.created", response: { id: "r1" } });
    dc.emit({
      type: "conversation.item.input_audio_transcription.completed",
      item_id: "u1",
      transcript: "中".repeat(12000),
    });
    dc.emit({
      type: "response.output_audio_transcript.done",
      item_id: "a1",
      response_id: "r1",
      transcript: "文".repeat(12000),
    });
    dc.emit({
      type: "response.done",
      response: { id: "r1", status: "completed" },
    });
    await vi.waitFor(() =>
      expect(
        f.api.mock.calls.filter((c) => c[0].endsWith("/captions")),
      ).toHaveLength(2),
    );
    for (const call of f.api.mock.calls.filter((c) =>
      c[0].endsWith("/captions"),
    )) {
      expect(
        new TextEncoder().encode(JSON.stringify(call[2])).length,
      ).toBeLessThan(48000);
    }
  });
  it("tracks running deep plan tasks and announces completion when idle", async () => {
    vi.useFakeTimers();
    const cb = callbacks();
    let healthStatus: "RUNNING" | "DONE" = "RUNNING";
    f.api.mockImplementation(async (path: string, method?: string) => {
      if (path.endsWith("/sessions")) {
        return {
          data: {
            sdp: "v=0\r\nm=audio 9",
            expiresAt: new Date(Date.now() + 3600000).toISOString(),
          },
        };
      }
      if (path.endsWith("/tool")) {
        return {
          data: {
            text: "已交给后台深度推理引擎处理",
            deepTaskId: "oai-deep-1",
            deepTaskStatus: "RUNNING",
          },
        };
      }
      if (method === "GET") {
        return {
          data: {
            active: true,
            deepTasks: [
              {
                id: "oai-deep-1",
                status: healthStatus,
                stage: healthStatus === "DONE" ? "策划完成" : "推理中",
                ...(healthStatus === "DONE"
                  ? {
                      summary: "已输出双十二全渠道策略并保存对话记录。",
                      messageId: "msg-oai-1",
                    }
                  : {}),
              },
            ],
          },
        };
      }
      return { data: { saved: true, closed: true, active: true } };
    });

    session = new RealtimeVoiceSession(cb);
    await session.start(options);
    ready();
    const dc = Peer.last.dc;
    dc.emit({ type: "response.created", response: { id: "r1" } });
    dc.emit({
      type: "response.function_call_arguments.done",
      name: "workspace_request",
      call_id: "c1",
      response_id: "r1",
      arguments: JSON.stringify({ request: "策划双十二方案", mode: "deep_plan" }),
    });
    dc.emit({ type: "response.done", response: { id: "r1", status: "completed" } });
    await vi.advanceTimersByTimeAsync(0);
    // 清掉工具自身续答带来的 response.created/response.done
    dc.emit({ type: "response.created", response: { id: "r2" } });
    dc.emit({ type: "response.done", response: { id: "r2", status: "completed" } });

    healthStatus = "DONE";
    await vi.advanceTimersByTimeAsync(3000);

    expect(cb.result).toHaveBeenCalledWith(
      expect.objectContaining({
        deepTaskId: "oai-deep-1",
        deepTaskStatus: "DONE",
      }),
    );
    expect(
      dc.sent.some(
        (event) =>
          event.type === "conversation.item.create" &&
          JSON.stringify(event).includes("后台深度策划任务已完成"),
      ),
    ).toBe(true);
    expect(dc.sent.at(-1)).toEqual({
      type: "response.create",
      response: { tool_choice: "none" },
    });
  });
  it("executes page_observe locally when OpenAI webrtc enables pageControl and keeps tool calling available", async () => {
    const cb = callbacks();
    const preparePage = vi.fn();
    f.api.mockImplementation(async (path: string) => {
      if (path.endsWith("/sessions")) {
        return {
          data: {
            sdp: "v=0\r\nm=audio 9",
            expiresAt: new Date(Date.now() + 3600000).toISOString(),
            pageControl: true,
            pageTaskControl: true,
          },
        };
      }
      return { data: { saved: true, closed: true, active: true } };
    });
    vi.stubGlobal("location", {
      href: "https://xuti.test/analytics/compass",
      pathname: "/analytics/compass",
      search: "",
      hash: "",
    });
    vi.stubGlobal("document", {
      title: "经营分析",
      body: { nodeType: 1 },
      querySelector: () => null,
      querySelectorAll: () => [],
      createTreeWalker: () => ({ nextNode: () => false }),
      elementFromPoint: () => null,
    });

    session = new RealtimeVoiceSession({ ...cb, preparePage });
    await session.start(options);
    ready();
    const dc = Peer.last.dc;
    dc.emit({ type: "response.created", response: { id: "r-obs" } });
    dc.emit({
      type: "response.function_call_arguments.done",
      name: "page_observe",
      call_id: "c-obs",
      response_id: "r-obs",
      arguments: "{}",
    });
    dc.emit({
      type: "response.done",
      response: { id: "r-obs", status: "completed" },
    });

    await vi.waitFor(() =>
      expect(
        dc.sent.some(
          (event) =>
            event.type === "conversation.item.create" &&
            (event.item as { type?: string } | undefined)?.type ===
              "function_call_output",
        ),
      ).toBe(true),
    );
    expect(preparePage).toHaveBeenCalledOnce();
    expect(dc.sent.at(-1)).toEqual({ type: "response.create" });
  });
  it("blocks chart presentations before workspace_request and allows presenting after real data returns", async () => {
    usePresentationStore.getState().dispatch({ type: "close" });
    const cb = callbacks();
    session = new RealtimeVoiceSession(cb);
    await session.start(options);
    ready();
    const dc = Peer.last.dc;
    const chartArgs = JSON.stringify({
      title: "近15天销售情况汇报",
      slides: [
        {
          title: "整体销售概览",
          visual: {
            type: "chart",
            chart: "bar",
            labels: ["第1-5天", "第6-10天", "第11-15天"],
            series: [{ name: "销售额", values: [12000, 15000, 18000] }],
            unit: "元",
          },
        },
      ],
    });
    // 1. 未查真实数据前直接调用含图表的 present_slides 应被拦截，且放行后续工具调用
    dc.emit({ type: "response.created", response: { id: "r-fake" } });
    dc.emit({
      type: "response.function_call_arguments.done",
      name: "present_slides",
      call_id: "fake-chart",
      response_id: "r-fake",
      arguments: chartArgs,
    });
    expect(usePresentationStore.getState().deck?.title).not.toBe(
      "近15天销售情况汇报",
    );
    dc.emit({
      type: "response.done",
      response: { id: "r-fake", status: "completed" },
    });
    expect(dc.sent.at(-1)).toEqual({ type: "response.create" });
    expect(
      JSON.stringify(
        dc.sent.find(
          (event) =>
            event.type === "conversation.item.create" &&
            (event.item as { call_id?: string } | undefined)?.call_id ===
              "fake-chart",
        ),
      ),
    ).toContain("禁止编造图表数值");

    // 2. 模型调用 workspace_request 获取真实经营数据后，允许继续调用工具展示图表
    const normal = f.api.getMockImplementation()!;
    f.api.mockImplementation((...args) =>
      args[0].endsWith("/tool")
        ? Promise.resolve({
            data: {
              text: "近15天总销售额为 112340 元。",
              evidence: [
                {
                  title: "经营分析 · 近15天",
                  summary: "销售额 ¥112340.00",
                  dailyTrend: [
                    {
                      date: "2026-12-01",
                      salesAmount: 8200,
                      netSalesAmount: 7600,
                      salesQty: 42,
                      returnsQty: 3,
                    },
                    {
                      date: "2026-12-02",
                      salesAmount: 9450,
                      netSalesAmount: 8900,
                      salesQty: 51,
                      returnsQty: 2,
                    },
                  ],
                },
              ],
            },
          })
        : normal(...args),
    );
    dc.emit({ type: "response.created", response: { id: "r-query" } });
    dc.emit({
      type: "response.function_call_arguments.done",
      name: "workspace_request",
      call_id: "real-query",
      response_id: "r-query",
      arguments: JSON.stringify({ request: "汇报近15天销售情况" }),
    });
    dc.emit({
      type: "response.done",
      response: { id: "r-query", status: "completed" },
    });
    await vi.waitFor(() =>
      expect(
        dc.sent.some(
          (event) =>
            event.type === "conversation.item.create" &&
            (event.item as { call_id?: string } | undefined)?.call_id ===
              "real-query",
        ),
      ).toBe(true),
    );
    // 查询到同步真实数据后，必须允许模型继续调用 present_slides（而不是 tool_choice: none）
    expect(dc.sent.at(-1)).toEqual({ type: "response.create" });

    // 3. 现在调用含图表的 present_slides 应成功打开演示面板
    dc.emit({ type: "response.created", response: { id: "r-real-chart" } });
    dc.emit({
      type: "response.function_call_arguments.done",
      name: "present_slides",
      call_id: "real-chart",
      response_id: "r-real-chart",
      arguments: JSON.stringify({
        title: "近15天销售情况汇报",
        slides: [
          {
            title: "每日销售趋势",
            visual: {
              type: "chart",
              chart: "line",
              labels: ["12-01", "12-02"],
              series: [{ name: "销售额", values: [8200, 9450] }],
              unit: "元",
            },
          },
        ],
      }),
    });
    expect(usePresentationStore.getState().deck?.title).toBe(
      "近15天销售情况汇报",
    );
    usePresentationStore.getState().dispatch({ type: "close" });
  });
});
