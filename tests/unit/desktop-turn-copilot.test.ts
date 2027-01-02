import { it, expect, vi, afterEach, beforeEach } from "vitest";
import {
  parseTurn,
  findLocalGuide,
  isLiveQuota,
  TurnRecorder,
  turnWav,
} from "../../apps/web/src/desktop-turn-copilot.js";
import { TurnSession } from "../../apps/web/src/desktop-turn-session.js";
import { SkydiveLiveSession } from "../../apps/web/src/skydive-live-session.js";
const mocks = vi.hoisted(() => ({
  api: vi.fn(),
  capture: vi.fn(),
  guide: vi.fn(),
  hud: vi.fn(),
}));
vi.mock("../../apps/web/src/api", () => ({ api: mocks.api }));
vi.mock("../../apps/web/src/desktop-client", () => ({
  canUseLiveStreamBridge: () => true,
  captureLiveStreamFrame: mocks.capture,
  showLiveGuideHighlight: mocks.guide,
  syncSkydiveHudLiveState: mocks.hud,
}));
const frame = {
  hasWindow: true,
  app: "Word",
  title: "A",
  width: 900,
  height: 700,
  jpegBase64: "YWJj",
  ocrTokens: [{ id: 1, text: "保存", x: 100, y: 200, w: 80, h: 40 }],
};
const pcm = () => new ArrayBuffer(640);
const callbacks = () => ({
  deviceId: "local",
  phase: vi.fn(),
  caption: vi.fn(),
  watching: vi.fn(),
  execute: vi.fn(),
  stop: vi.fn(),
});
let socket: MockSocket;
class MockSocket {
  static OPEN = 1;
  readyState = 1;
  constructor() {
    socket = this;
  }
  send = vi.fn();
  close = vi.fn();
  onmessage?: (ev: { data: string }) => void;
  emit(event: object) {
    this.onmessage?.({ data: JSON.stringify(event) });
  }
}
beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal("window", {
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    location: { href: "https://example.org/my-workspace" },
  });
  vi.stubGlobal(
    "AudioContext",
    class {
      resume = async () => {};
      close = async () => {};
    },
  );
  vi.stubGlobal("navigator", {});
  vi.stubGlobal("WebSocket", MockSocket);
  mocks.api.mockResolvedValue({
    data: {
      interactionId: "test",
      authToken: "token",
      relayWsPath: "/api/v1/my-workspace/assistant/desktop/live-stream/relay",
      relayTicket: "ticket",
    },
  });
  mocks.capture.mockResolvedValue(frame);
  mocks.guide.mockResolvedValue({ shown: true });
  mocks.hud.mockResolvedValue({});
});
afterEach(() => vi.unstubAllGlobals());

it("识别配额错误，不把所有 1011 或登录异常归类为配额不足", () => {
  expect(
    isLiveQuota(
      "1011: You exceeded your current quota, please check your plan",
    ),
  ).toBe(true);
  expect(isLiveQuota("RESOURCE_EXHAUSTED")).toBe(true);
  expect(isLiveQuota("1011: backend unavailable")).toBe(false);
  expect(isLiveQuota("HTTP 403，请检查 API 配额或权限")).toBe(false);
});
it("仅明确的用户口令派发任务", () => {
  expect(parseTurn("小序，执行：打开记事本")).toEqual({
    kind: "task",
    instruction: "打开记事本",
  });
  expect(parseTurn("执行：打开记事本")).toMatchObject({ kind: "task" });
  expect(parseTurn("小序执行删除文件吗？")).toMatchObject({ kind: "ask" });
  expect(parseTurn("这个按钮能执行吗")).toMatchObject({ kind: "ask" });
  expect(parseTurn("结束副驾。").kind).toBe("stop");
});
it("按组识别语音起止、静音不发请求，WAV 保持真实时长", () => {
  const r = new TurnRecorder();
  for (let i = 0; i < 200; i++) expect(r.push(pcm(), 0)).toBeUndefined();
  for (let i = 0; i < 10; i++) r.push(pcm(), 0.15);
  for (let i = 0; i < 30; i++) expect(r.push(pcm(), 0)).toBeUndefined();
  const samples = r.push(pcm(), 0) as ArrayBuffer[];
  const wav = Buffer.from(turnWav(samples), "base64");
  expect(wav.readUInt32LE(24)).toBe(24000);
  expect(wav.length).toBe(44 + samples.length * 480 * 2);
  for (let i = 0; i < 1200; i++) r.push(pcm(), 0.2);
  expect(r.push(pcm(), 0.2)).toBe("overflow");
  for (let i = 0; i < 50; i++) expect(r.push(pcm(), 0)).toBeUndefined();
});
it("本机唯一 OCR 命中转换为中心点，重复标签不盲指", async () => {
  expect(findLocalGuide("圈出保存", frame)).toMatchObject({ x: 140, y: 220 });
  expect(
    findLocalGuide("圈出保存", {
      ...frame,
      ocrTokens: [...frame.ocrTokens, ...frame.ocrTokens],
    }),
  ).toBeUndefined();
  const cb = callbacks();
  const session = new TurnSession(cb);
  session.send("圈出保存");
  await vi.waitFor(() => expect(mocks.guide).toHaveBeenCalledOnce());
  expect(mocks.api).not.toHaveBeenCalled();
  expect(cb.execute).not.toHaveBeenCalled();
  session.close();
});
it("窗口改变后不画旧框，回答里出现操作口令也不会被执行", async () => {
  mocks.capture
    .mockResolvedValueOnce(frame)
    .mockResolvedValueOnce({ ...frame, title: "B" });
  mocks.api.mockResolvedValue({
    data: {
      answer: "小序执行打开计算器",
      highlight: { x: 1, y: 1, label: "目标" },
    },
  });
  const cb = callbacks();
  const session = new TurnSession(cb);
  session.send("下一步点哪？");
  await vi.waitFor(() =>
    expect(cb.caption).toHaveBeenCalledWith(
      "model",
      expect.stringContaining("未画框"),
    ),
  );
  expect(mocks.guide).not.toHaveBeenCalled();
  expect(cb.execute).not.toHaveBeenCalled();
  expect(mocks.api.mock.calls[0][2].frame).not.toHaveProperty("ocrTokens");
  session.close();
});
it("等待听写结果时停止、静音后恢复或文字插话，会使过期操作口令失效", async () => {
  for (const action of ["stop", "mute", "text"]) {
    type Dictation = { data: { text: string } };
    let resolve!: (value: Dictation) => void;
    const promise = new Promise<Dictation>((done) => {
      resolve = done;
    });
    mocks.api.mockReturnValueOnce(promise);
    const cb = callbacks();
    const session = new TurnSession(cb);
    for (let i = 0; i < 16; i++) session.audio(pcm(), 0.2);
    for (let i = 0; i < 31; i++) session.audio(pcm(), 0);
    expect(mocks.api.mock.calls.at(-1)?.[0]).toContain("dictation");
    if (action === "stop") session.close();
    else if (action === "mute") {
      session.mute(true);
      session.mute(false);
    } else session.send("圈出保存");
    resolve({ data: { text: "小序执行打开记事本" } });
    await promise;
    expect(cb.execute).not.toHaveBeenCalled();
    session.close();
  }
});
it("智能接续在 1011 配额错误时吊销中继，保留文字看屏与任务，连续口令只派发一次", async () => {
  const act = vi.fn().mockResolvedValue(undefined);
  const session = new SkydiveLiveSession({
    onChange: vi.fn(),
    onProposeAction: act,
  });
  await session.start({ route: "auto", deviceId: "local" });
  socket.emit({
    event_type: "error",
    error: {
      message:
        "Gemini Live 实况连接握手失败（代码 1011：You exceeded your current quota）",
    },
  });
  expect(session.getSnapshot()).toMatchObject({
    active: true,
    channel: "turn",
    micAvailable: false,
    phase: "listening",
  });
  expect(socket.close).toHaveBeenCalledOnce();
  expect(
    mocks.api.mock.calls.filter(([url]) => url.endsWith("/revoke")),
  ).toHaveLength(1);
  session.sendText("执行：为我整理文件");
  await vi.waitFor(() => expect(act).toHaveBeenCalledOnce());
  session.sendText("执行：为我整理文件");
  expect(act).toHaveBeenCalledOnce();
  session.stop();
  expect(session.sendText("执行：打开文件")).toBe(false);
});
it("显式按需模式不建 Gemini 会话，白名单应用走本机直启核验", async () => {
  const launch = vi.fn().mockResolvedValue({
    label: "记事本",
    verifiedWindow: true,
    executed: true,
  });
  const act = vi.fn();
  const s = new SkydiveLiveSession({
    onChange: vi.fn(),
    onProposeAction: act,
    onLaunchApp: launch,
  });
  await s.start({ route: "turn", deviceId: "local" });
  expect(mocks.api).not.toHaveBeenCalled();
  s.sendText("执行：打开记事本");
  await vi.waitFor(() => expect(launch).toHaveBeenCalledOnce());
  expect(act).not.toHaveBeenCalled();
  s.stop();
});
it("真实连接错误不偷偷改路由，重复工具回调只执行一次", async () => {
  const act = vi.fn().mockResolvedValue(undefined);
  const s = new SkydiveLiveSession({ onChange: vi.fn(), onProposeAction: act });
  await s.start({ route: "auto", deviceId: "local" });
  socket.emit({ event_type: "xuti.relay_ready" });
  const event = {
    event_type: "function_call",
    call_id: "a",
    name: "propose_desktop_action",
    arguments: { instruction: "整理桌面图标" },
  };
  socket.emit(event);
  socket.emit(event);
  await vi.waitFor(() => expect(act).toHaveBeenCalledOnce());
  socket.emit({
    event_type: "error",
    error: { message: "1011: unauthorized" },
  });
  expect(s.getSnapshot()).toMatchObject({ active: false, phase: "error" });
  s.stop();
});
