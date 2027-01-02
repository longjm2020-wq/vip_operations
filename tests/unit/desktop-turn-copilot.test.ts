import { it, expect, vi, afterEach, beforeEach } from "vitest";
import {
  parseTurn,
  findLocalGuide,
  isLiveQuota,
  TurnRecorder,
  turnWav,
} from "../../apps/web/src/desktop-turn-copilot.js";
import { livePoint } from "../../apps/web/src/desktop-live-stream-helpers.js";
import { TurnSession } from "../../apps/web/src/desktop-turn-session.js";
import { registerLocalSubscriptionLiveRegistry } from "../../apps/web/src/subscription-local-live.js";
import { SkydiveLiveSession } from "../../apps/web/src/skydive-live-session.js";
const mocks = vi.hoisted(() => ({
  api: vi.fn(),
  bridge: vi.fn(),
  capture: vi.fn(),
  guide: vi.fn(),
  hud: vi.fn(),
  canOfflineAsr: vi.fn(() => false),
  offlineAsrStatus: vi.fn(),
  offlineAsrTranscribe: vi.fn(),
}));
vi.mock("../../apps/web/src/api", () => ({ api: mocks.api }));
vi.mock("../../apps/web/src/desktop-client", () => ({
  canUseLiveStreamBridge: () => true,
  canUseLocalOfflineAsr: mocks.canOfflineAsr,
  captureLiveStreamFrame: mocks.capture,
  getLocalOfflineAsrStatus: mocks.offlineAsrStatus,
  hideSkydiveHud: mocks.hud,
  requestDesktopBridge: mocks.bridge,
  showLiveGuideHighlight: mocks.guide,
  syncSkydiveHudLiveState: mocks.hud,
  transcribeLocalOfflineAsr: mocks.offlineAsrTranscribe,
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
const rememberSocket = (instance: MockSocket) => {
  socket = instance;
};
class MockSocket {
  static OPEN = 1;
  readyState = 1;
  constructor() {
    rememberSocket(this);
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
  mocks.canOfflineAsr.mockReturnValue(false);
  mocks.offlineAsrStatus.mockResolvedValue({
    supported: true,
    engine: "sense-voice-small-int8",
    ready: true,
    modelCached: true,
  });
  mocks.offlineAsrTranscribe.mockResolvedValue({ text: "圈出保存" });
});
afterEach(() => vi.unstubAllGlobals());

it("识别配额错误，不把所有 1011 或登录异常归类为配额不足", () => {
  expect(
    isLiveQuota(
      "1011: You exceeded your current quota, please check your plan",
    ),
  ).toBe(true);
  expect(isLiveQuota("RESOURCE_EXHAUSTED")).toBe(true);
  expect(
    isLiveQuota("智能服务 Live 会话创建失败（HTTP 402），请检查 API Key 与模型配额。"),
  ).toBe(true);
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

function talk(session: TurnSession) {
  for (let i = 0; i < 18; i++) session.audio(pcm(), 0.23);
  for (let i = 0; i < 31; i++) session.audio(pcm(), 0);
}
it("识屏时持续语音中断旧请求，晚到的画框与回复均作废", async () => {
  let resolve!: (value: unknown) => void;
  const pending = new Promise((done) => {
    resolve = done;
  });
  mocks.api
    .mockReturnValueOnce(pending)
    .mockResolvedValueOnce({ data: { text: "任务进度" } });
  const cb = callbacks();
  const session = new TurnSession(cb);
  session.setReceipt("运行中，已确认 2 步");
  session.send("下一步怎么做");
  await vi.waitFor(() => expect(mocks.api).toHaveBeenCalledOnce());
  const signal = mocks.api.mock.calls[0][4].signal;
  for (let i = 0; i < 5; i++) session.audio(pcm(), 0.24);
  session.audio(pcm(), 0);
  expect(signal.aborted).toBe(false);
  talk(session);
  expect(signal.aborted).toBe(true);
  await vi.waitFor(() =>
    expect(cb.caption).toHaveBeenCalledWith("model", "运行中，已确认 2 步"),
  );
  resolve({
    data: { answer: "过时的答复", highlight: { x: 5, y: 8, label: "过时" } },
  });
  await pending;
  expect(cb.caption).not.toHaveBeenCalledWith("model", "过时的答复");
  expect(mocks.guide).not.toHaveBeenCalled();
  expect(mocks.capture).toHaveBeenCalledOnce();
  expect(cb.execute).not.toHaveBeenCalled();
  session.close();
});

it.each([true, false])(
  "朗读仅在已确认回声消除时可打断，重叠的操作口令不会执行 (%s)",
  async (echoCancellation) => {
    const synth = {
      getVoices: () => [{ localService: true, lang: "zh-CN" }],
      speak: vi.fn(),
      cancel: vi.fn(),
    };
    class Speech {
      constructor(public text: string) {}
    }
    Object.assign(window, {
      speechSynthesis: synth,
      SpeechSynthesisUtterance: Speech,
    });
    vi.stubGlobal("SpeechSynthesisUtterance", Speech);
    const cb = callbacks();
    const session = new TurnSession({ ...cb, echoCancellation });
    mocks.api
      .mockResolvedValueOnce({ data: { answer: "请核对这一步" } })
      .mockResolvedValueOnce({ data: { text: "小序执行打开记事本" } });
    session.send("怎么操作");
    await vi.waitFor(() => expect(synth.speak).toHaveBeenCalledOnce());
    talk(session);
    if (echoCancellation) {
      expect(synth.cancel).toHaveBeenCalledOnce();
      await vi.waitFor(() =>
        expect(cb.caption).toHaveBeenCalledWith(
          "model",
          expect.stringContaining("回声"),
        ),
      );
    } else {
      expect(synth.cancel).not.toHaveBeenCalled();
      expect(mocks.api).toHaveBeenCalledOnce();
    }
    expect(cb.execute).not.toHaveBeenCalled();
    session.close();
  },
);

it("桥接短暂繁忙后恢复，重新指点只读取同窗口新坐标，不复用旧位置", async () => {
  const cb = callbacks();
  const session = new TurnSession(cb);
  mocks.capture.mockResolvedValueOnce({ hasWindow: false, busy: true });
  session.send("圈出保存");
  await vi.waitFor(() => expect(mocks.guide).toHaveBeenCalledOnce());
  mocks.capture.mockResolvedValue({
    ...frame,
    ocrTokens: [{ ...frame.ocrTokens[0], x: 600 }],
  });
  session.send("再指一次");
  await vi.waitFor(() =>
    expect(mocks.guide.mock.calls[1]?.[0]).toMatchObject({ x: 640 }),
  );
  mocks.capture.mockResolvedValue({ ...frame, title: "不同文件" });
  session.send("再指一次");
  await vi.waitFor(() =>
    expect(cb.caption).toHaveBeenCalledWith(
      "model",
      expect.stringContaining("同窗口"),
    ),
  );
  expect(mocks.guide).toHaveBeenCalledTimes(2);
  expect(mocks.api).not.toHaveBeenCalled();
  session.close();
});
it("窗口画面更新后重新匹配视觉模型指定的唯一文字，不在旧坐标画框", async () => {
  const session = new TurnSession(callbacks());
  mocks.api.mockResolvedValueOnce({
    data: { answer: "这里", highlight: { x: 50, y: 50, label: "保存" } },
  });
  mocks.capture
    .mockResolvedValueOnce(frame)
    .mockResolvedValueOnce({ ...frame, jpegBase64: "bmV3" });
  session.send("哪个按钮可以保存");
  await vi.waitFor(() =>
    expect(mocks.guide.mock.calls[0]?.[0]).toMatchObject({ x: 140, y: 220 }),
  );
  session.close();
});

it("实况坐标不能缺轴、越界、传小数或用空值冒充零", () => {
  expect(livePoint({ x: "0", y: 1000 })).toEqual({ x: 0, y: 1000 });
  for (const bad of [
    {},
    { y: 50 },
    { x: null, y: 0 },
    { x: "", y: 500 },
    { x: 0.6, y: 0.9 },
    { x: -1, y: 700 },
    { x: 1300, y: 400 },
    { x: 0, y: NaN },
  ]) {
    expect(() => livePoint(bad)).toThrow("定位");
  }
});
it("仅把实际推送的画面编号交给本机，漏传坐标不点窗口中心", async () => {
  const onDirectAction = vi
    .fn()
    .mockResolvedValue({ kind: "click", executed: true, effectVerified: true });
  const s = new SkydiveLiveSession({
    onChange: vi.fn(),
    onProposeAction: vi.fn(),
    onDirectAction,
  });
  mocks.capture.mockResolvedValue({ ...frame, frameId: "local-frame" });
  try {
    await s.start({ route: "live", deviceId: "local" });
    socket.emit({ event_type: "xuti.relay_ready" });
    await vi.waitFor(() =>
      expect(
        socket.send.mock.calls.some(
          (c) => JSON.parse(c[0]).event_type === "input.video.append",
        ),
      ).toBe(true),
    );
    expect(JSON.stringify(socket.send.mock.calls)).not.toContain("local-frame");
    socket.emit({
      event_type: "function_call",
      call_id: "good",
      name: "click_screen_area",
      arguments: { x: 801, y: 221, targetText: "保存", frameId: "untrusted" },
    });
    await vi.waitFor(() =>
      expect(onDirectAction).toHaveBeenCalledWith(
        expect.objectContaining({ x: 801, y: 221, frameId: "local-frame" }),
      ),
    );
    socket.emit({
      event_type: "function_call",
      call_id: "bad",
      name: "click_screen_area",
      arguments: { y: 40 },
    });
    await vi.waitFor(
      () =>
        expect(
          socket.send.mock.calls.some(
            (c) =>
              JSON.parse(c[0]).call_id === "bad" && JSON.parse(c[0]).is_error,
          ),
        ).toBe(true),
      { timeout: 4000 },
    );
    expect(onDirectAction).toHaveBeenCalledTimes(1);
  } finally {
    s.stop();
  }
});
it("桌面端启用本机 SenseVoice 离线语音时直接本地转写并注入屏幕 OCR 词表，零阿里云/云端听写请求", async () => {
  mocks.canOfflineAsr.mockReturnValue(true);
  mocks.offlineAsrTranscribe.mockResolvedValueOnce({
    text: "圈出保存",
    engine: "sense-voice-small-int8",
  });
  const cb = callbacks();
  const session = new TurnSession(cb);
  talk(session);
  await vi.waitFor(() => expect(mocks.guide).toHaveBeenCalledOnce());
  expect(mocks.offlineAsrTranscribe).toHaveBeenCalledWith(
    expect.any(String),
    expect.arrayContaining(["保存"]),
    expect.any(AbortSignal),
  );
  // 全程未调用任何云端 /dictation 接口
  expect(mocks.api).not.toHaveBeenCalled();
  session.close();
});
it("桌面端看屏问答优先走本机已登录订阅账号零中转直连，自动跳过 0% 额度账号且不绕云端数据库租约", async () => {
  const prevDesktop = (window as unknown as { xutiDesktop?: unknown }).xutiDesktop;
  const prevChrome = (window as unknown as { chrome?: unknown }).chrome;
  (window as unknown as { chrome: unknown }).chrome = {
    webview: { postMessage: vi.fn(), addEventListener: vi.fn(), removeEventListener: vi.fn() },
  };
  (window as unknown as { xutiDesktop: unknown }).xutiDesktop = {
    subscriptionEngines: true,
    subscriptionModels: true,
    antigravityVision: true,
    employeeAgents: true,
  };
  const exhaustedProfile = "3d3e237f-6f0b-483e-a8e1-a05ac2c74b1b";
  const healthyProfile = "4acad77b-bf38-4d53-8a3a-1888b86a0a11";
  registerLocalSubscriptionLiveRegistry({
    owner: "1",
    initialized: true,
    mode: "auto",
    getSnapshot: () => ({
      runtimes: [
        { engine: "codex", version: "0.178.0", state: "就绪" },
        { engine: "antigravity", version: "1.6.0", state: "就绪" },
      ],
      accounts: [
        {
          profile: exhaustedProfile,
          engine: "codex",
          label: "exhausted-codex",
          status: "对话已验证",
          busy: false,
        },
        {
          profile: healthyProfile,
          engine: "codex",
          label: "healthy-codex",
          status: "对话已验证",
          busy: false,
        },
      ],
    }),
    getQuotasByProfile: () => ({
      [exhaustedProfile]: [{ group: "Codex", window: "5 小时", remaining: 0, reset: 1798904275 }],
      [healthyProfile]: [{ group: "Codex", window: "5 小时", remaining: 23, reset: 1798905352 }],
    }),
    getModelsByProfile: () => ({}),
    getCooldownsByKey: () => ({}),
    markCooldown: vi.fn(),
    refreshQuota: vi.fn(),
  });
  mocks.canOfflineAsr.mockReturnValue(true);
  mocks.offlineAsrTranscribe.mockResolvedValueOnce({
    text: "这个页面当前是什么内容？",
    engine: "sense-voice-small-int8",
  });
  mocks.bridge.mockResolvedValueOnce({
    success: true,
    text: '{"answer":"这是 Word 文档编辑窗口，顶部包含保存按钮。"}',
  });

  try {
    const cb = callbacks();
    const session = new TurnSession(cb);
    talk(session);
    await vi.waitFor(() =>
      expect(cb.caption).toHaveBeenCalledWith(
        "model",
        "这是 Word 文档编辑窗口，顶部包含保存按钮。",
      ),
    );
    expect(mocks.bridge).toHaveBeenCalledOnce();
    const [, sentPayload] = mocks.bridge.mock.calls[0] as [
      unknown,
      Record<string, string>,
    ];
    expect(sentPayload.action).toBe("engine-chat");
    expect(sentPayload.profile).toBe(healthyProfile);
    expect(sentPayload.images).toBe("YWJj");
    // 全程本机闭环：0 次云端 /dictation、0 次云端 /live-stream/ask
    expect(mocks.api).not.toHaveBeenCalled();
    session.close();
  } finally {
    registerLocalSubscriptionLiveRegistry(undefined);
    (window as unknown as { xutiDesktop?: unknown }).xutiDesktop = prevDesktop;
    (window as unknown as { chrome?: unknown }).chrome = prevChrome;
  }
});
it("实况副驾收到 search_web 工具调用时调用免扣费联网接口并回传 function_result", async () => {
  mocks.api.mockImplementation(async (path: string) => {
    if (path.endsWith("/live-stream/search")) {
      return {
        data: {
          query: "今日科技头条",
          searchedAt: "2027-01-02T13:20:00.000Z",
          items: [
            {
              title: "AI 桌面协同架构发布",
              url: "https://tech.example.org/post/1",
              snippet: "支持实时语音看屏与零扣费公开网页检索。",
              meta: "2027-01-02",
            },
          ],
        },
      };
    }
    return {
      data: {
        interactionId: "test",
        authToken: "token",
        relayWsPath: "/api/v1/my-workspace/assistant/desktop/live-stream/relay",
        relayTicket: "ticket",
      },
    };
  });

  const s = new SkydiveLiveSession({
    onChange: vi.fn(),
    onProposeAction: vi.fn(),
  });
  try {
    await s.start({ route: "live", deviceId: "local" });
    socket.emit({ event_type: "xuti.relay_ready" });
    socket.emit({
      event_type: "function_call",
      call_id: "web-1",
      name: "search_web",
      arguments: { query: "今日科技头条" },
    });
    await vi.waitFor(() =>
      expect(
        socket.send.mock.calls.some((c) => {
          const msg = JSON.parse(c[0]);
          return (
            msg.event_type === "function_result" &&
            msg.call_id === "web-1" &&
            msg.name === "search_web" &&
            msg.is_error === false &&
            msg.result?.count === 1
          );
        }),
      ).toBe(true),
    );
  } finally {
    s.stop();
  }
});
it("桌面端启用本机 SenseVoice 离线语音时直接本地转写并注入屏幕 OCR 词表，零阿里云/云端听写请求", async () => {
  mocks.canOfflineAsr.mockReturnValue(true);
  mocks.offlineAsrTranscribe.mockResolvedValueOnce({
    text: "圈出保存",
    engine: "sense-voice-small-int8",
  });
  const cb = callbacks();
  const session = new TurnSession(cb);
  talk(session);
  await vi.waitFor(() => expect(mocks.guide).toHaveBeenCalledOnce());
  expect(mocks.offlineAsrTranscribe).toHaveBeenCalledWith(
    expect.any(String),
    expect.arrayContaining(["保存"]),
    expect.any(AbortSignal),
  );
  // 全程未调用任何云端 /dictation 接口
  expect(mocks.api).not.toHaveBeenCalled();
  session.close();
});
it("桌面端看屏问答优先走本机已登录订阅账号零中转直连，自动跳过 0% 额度账号且不绕云端数据库租约", async () => {
  const prevDesktop = (window as unknown as { xutiDesktop?: unknown }).xutiDesktop;
  const prevChrome = (window as unknown as { chrome?: unknown }).chrome;
  (window as unknown as { chrome: unknown }).chrome = {
    webview: { postMessage: vi.fn(), addEventListener: vi.fn(), removeEventListener: vi.fn() },
  };
  (window as unknown as { xutiDesktop: unknown }).xutiDesktop = {
    subscriptionEngines: true,
    subscriptionModels: true,
    antigravityVision: true,
    employeeAgents: true,
  };
  const exhaustedProfile = "3d3e237f-6f0b-483e-a8e1-a05ac2c74b1b";
  const healthyProfile = "4acad77b-bf38-4d53-8a3a-1888b86a0a11";
  registerLocalSubscriptionLiveRegistry({
    owner: "1",
    initialized: true,
    mode: "auto",
    getSnapshot: () => ({
      runtimes: [
        { engine: "codex", version: "0.178.0", state: "就绪" },
        { engine: "antigravity", version: "1.6.0", state: "就绪" },
      ],
      accounts: [
        {
          profile: exhaustedProfile,
          engine: "codex",
          label: "exhausted-codex",
          status: "对话已验证",
          busy: false,
        },
        {
          profile: healthyProfile,
          engine: "codex",
          label: "healthy-codex",
          status: "对话已验证",
          busy: false,
        },
      ],
    }),
    getQuotasByProfile: () => ({
      [exhaustedProfile]: [{ group: "Codex", window: "5 小时", remaining: 0, reset: 1798904275 }],
      [healthyProfile]: [{ group: "Codex", window: "5 小时", remaining: 23, reset: 1798905352 }],
    }),
    getModelsByProfile: () => ({}),
    getCooldownsByKey: () => ({}),
    markCooldown: vi.fn(),
    refreshQuota: vi.fn(),
  });
  mocks.canOfflineAsr.mockReturnValue(true);
  mocks.offlineAsrTranscribe.mockResolvedValueOnce({
    text: "这个页面当前是什么内容？",
    engine: "sense-voice-small-int8",
  });
  mocks.bridge.mockResolvedValueOnce({
    success: true,
    text: '{"answer":"这是 Word 文档编辑窗口，顶部包含保存按钮。"}',
  });

  try {
    const cb = callbacks();
    const session = new TurnSession(cb);
    talk(session);
    await vi.waitFor(() =>
      expect(cb.caption).toHaveBeenCalledWith(
        "model",
        "这是 Word 文档编辑窗口，顶部包含保存按钮。",
      ),
    );
    expect(mocks.bridge).toHaveBeenCalledOnce();
    const [, sentPayload] = mocks.bridge.mock.calls[0] as [
      unknown,
      Record<string, string>,
    ];
    expect(sentPayload.action).toBe("engine-chat");
    expect(sentPayload.profile).toBe(healthyProfile);
    expect(sentPayload.images).toBe("YWJj");
    // 全程本机闭环：0 次云端 /dictation、0 次云端 /live-stream/ask
    expect(mocks.api).not.toHaveBeenCalled();
    session.close();
  } finally {
    registerLocalSubscriptionLiveRegistry(undefined);
    (window as unknown as { xutiDesktop?: unknown }).xutiDesktop = prevDesktop;
    (window as unknown as { chrome?: unknown }).chrome = prevChrome;
  }
});
