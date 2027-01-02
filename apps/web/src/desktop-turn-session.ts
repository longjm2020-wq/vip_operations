import { api } from "./api.js";
import {
  canUseLocalOfflineAsr,
  captureLiveStreamFrame,
  getLocalOfflineAsrStatus,
  showLiveGuideHighlight,
  transcribeLocalOfflineAsr,
  type LiveStreamFrame,
} from "./desktop-client.js";
import {
  findLocalGuide,
  parseTurn,
  sameTarget,
  TurnRecorder,
  turnWav,
} from "./desktop-turn-copilot.js";
import { tryLocalSubscriptionLiveAsk } from "./subscription-local-live.js";
import type { DesktopLiveAskResult } from "../../../packages/contracts/src/assistant-desktop.js";

type Callbacks = {
  echoCancellation?: boolean;
  deviceId: string;
  phase: (p: "thinking" | "speaking" | "listening") => void;
  caption: (who: "user" | "model", text: string) => void;
  watching: (title: string) => void;
  execute: (instruction: string) => Promise<void | string>;
  stop: () => void;
};

// A busy native bridge is transient. Never retry an input, an upload or a model call.
async function readWindow(signal: AbortSignal) {
  for (const delay of [0, 120, 280]) {
    if (delay)
      await new Promise((resolve) => window.setTimeout(resolve, delay));
    signal.throwIfAborted();
    const frame = await captureLiveStreamFrame(1152, 96000, signal, true);
    if (!frame.busy) return frame;
  }
  throw Error("窗口仍在采集中，请稍后再问");
}

export class TurnSession {
  private recorder = new TurnRecorder();
  private request?: AbortController;
  private recognizing?: AbortController;
  private speaking?: SpeechSynthesisUtterance;
  private speechTimer?: number;
  private stopped = false;
  private pendingAction = false;
  private muted = false;
  private ignoreUntil = 0;
  private interruptedSpeech = "";
  private interruptionFrames: { frame: ArrayBuffer; level: number }[] = [];
  private receipt = "";
  private lastGuide?: { app: string; title: string; label: string; at: number };
  private lastScreenHints: string[] = [];
  private lastCommand = "";
  private lastCommandTime = 0;

  constructor(private cb: Callbacks) {}

  setReceipt(text: string) {
    this.receipt = text;
  }
  private resetInput() {
    this.interruptedSpeech = "";
    this.interruptionFrames = [];
    this.recorder.reset();
  }
  mute(value: boolean) {
    this.muted = value;
    if (value && this.speaking) {
      this.cancelAudio();
      this.cb.phase("listening");
    }
    if (value && this.recognizing && this.request === this.recognizing) {
      this.recognizing.abort();
      this.request = undefined;
      this.recognizing = undefined;
      if (!this.stopped) this.cb.phase("listening");
    }
    this.resetInput();
  }
  private cancelAudio() {
    if (this.speechTimer) window.clearTimeout(this.speechTimer);
    if (this.speaking) {
      this.speaking.onend = this.speaking.onerror = null;
      this.speaking = undefined;
      window.speechSynthesis?.cancel();
    }
  }
  close() {
    this.stopped = true;
    this.request?.abort();
    this.cancelAudio();
    this.resetInput();
  }
  audio(frame: ArrayBuffer, level: number) {
    if (
      this.stopped ||
      this.muted ||
      this.pendingAction ||
      this.recognizing ||
      Date.now() < this.ignoreUntil
    )
      return;
    if (this.speaking || this.request) {
      // A short click or an unverified speaker echo must not cut off a reply.
      if (this.speaking && !this.cb.echoCancellation) return;
      const threshold = this.speaking ? 0.15 : 0.085;
      this.interruptionFrames.push({ frame, level });
      if (this.interruptionFrames.length > 14) this.interruptionFrames.shift();
      if (
        this.interruptionFrames.filter((chunk) => chunk.level >= threshold)
          .length < 10
      )
        return;
      this.interruptedSpeech = this.speaking?.text ?? "";
      this.cancelAudio();
      this.request?.abort();
      this.request = undefined;
      this.recorder.reset();
      for (const chunk of this.interruptionFrames)
        this.recorder.push(chunk.frame, chunk.level);
      this.interruptionFrames = [];
      this.cb.phase("listening");
      return;
    }
    this.interruptionFrames = [];
    const samples = this.recorder.push(frame, level);
    if (!samples) return;
    if (samples === "overflow") {
      this.interruptedSpeech = "";
      this.cb.caption("model", "这段话超过 24 秒，未发送。请分段说。");
      return;
    }
    void this.turn(samples, this.interruptedSpeech);
  }
  send(text: string) {
    if (this.stopped || this.pendingAction || !text.trim()) return false;
    void this.turn(text.trim());
    return true;
  }
  private speak(answer: string) {
    if (
      this.muted ||
      !window.speechSynthesis ||
      !window.SpeechSynthesisUtterance
    )
      return;
    const synth = window.speechSynthesis;
    const voice = synth
      .getVoices()
      .find((v) => v.localService && /^zh/i.test(v.lang));
    if (!voice || synth.speaking || synth.pending) return;
    const utterance = new SpeechSynthesisUtterance(answer.slice(0, 180));
    utterance.voice = voice;
    utterance.lang = voice.lang;
    utterance.rate = 1.1;
    const finish = () => {
      if (this.speaking !== utterance) return;
      this.speaking = undefined;
      window.clearTimeout(this.speechTimer);
      this.interruptionFrames = [];
      this.ignoreUntil = Date.now() + 280;
      if (!this.stopped) this.cb.phase("listening");
    };
    utterance.onend = utterance.onerror = finish;
    this.speaking = utterance;
    this.cb.phase("speaking");
    this.speechTimer = window.setTimeout(() => {
      if (this.speaking === utterance) {
        finish();
        synth.cancel();
      }
    }, 50000);
    try {
      synth.speak(utterance);
    } catch {
      finish();
    }
  }
  private rememberScreenHints(frame: LiveStreamFrame) {
    if (!Array.isArray(frame.ocrTokens) || frame.ocrTokens.length === 0) return;
    const seen = new Set<string>();
    const hints: string[] = [];
    for (const tok of frame.ocrTokens) {
      const t = (tok.text || "").trim();
      if (t.length >= 2 && t.length <= 10 && !seen.has(t)) {
        seen.add(t);
        hints.push(t);
        if (hints.length >= 48) break;
      }
    }
    if (hints.length > 0) this.lastScreenHints = hints;
  }

  private async turn(input: string | ArrayBuffer[], overlapping = "") {
    this.request?.abort();
    this.cancelAudio();
    this.resetInput();
    const controller = (this.request = new AbortController());
    const signal = AbortSignal.any([
      controller.signal,
      AbortSignal.timeout(180000),
    ]);
    const active = () =>
      !this.stopped &&
      !controller.signal.aborted &&
      this.request === controller;
    this.cb.phase("thinking");
    try {
      let text: string;
      let preCapturedFrame: LiveStreamFrame | undefined;
      if (typeof input === "string") text = input;
      else if (canUseLocalOfflineAsr()) {
        this.recognizing = controller;
        const wavB64 = turnWav(input);
        const [asrStatus, quickFrame] = await Promise.all([
          getLocalOfflineAsrStatus(signal).catch(() => null),
          captureLiveStreamFrame(1152, 96000, signal, true).catch(() => null),
        ]);
        if (!active() || this.muted) return;
        if (quickFrame?.hasWindow) {
          preCapturedFrame = quickFrame;
          this.rememberScreenHints(quickFrame);
          this.cb.watching(
            [quickFrame.app, quickFrame.title].filter(Boolean).join(" · "),
          );
        }
        if (asrStatus && !asrStatus.modelCached) {
          this.cb.caption(
            "model",
            "首次准备本机离线高精度语音模型（SenseVoice），完成后永久免流量离线秒识…",
          );
        }
        const localRes = await transcribeLocalOfflineAsr(
          wavB64,
          this.lastScreenHints,
          signal,
        );
        if (!active() || this.muted) return;
        this.recognizing = undefined;
        text = String(localRes?.text || "").trim();
        if (!text) throw Error("没有听清，请重说或输入文字");
      } else {
        this.recognizing = controller;
        const id = crypto.randomUUID();
        const result = await api(
          "/my-workspace/assistant/dictation",
          "POST",
          { id, audio: turnWav(input) },
          id,
          { signal },
        );
        if (!active() || this.muted) return;
        this.recognizing = undefined;
        text = String(result.data?.text || "").trim();
        if (!text) throw Error("没有听清，请重说或输入文字");
      }
      signal.throwIfAborted();
      if (overlapping) {
        const clean = (s: string) => s.replace(/[\p{P}\s]/gu, "").toLowerCase();
        if (!clean(text) || clean(overlapping).includes(clean(text))) return;
        // An utterance overlapping playback may include text from the screen.
        if (parseTurn(text).kind === "task") {
          this.cb.caption(
            "model",
            "已停止朗读。为避免回声误操作，请再说一次执行指令。",
          );
          return;
        }
      }
      this.cb.caption("user", text);
      if (
        /^(?:停止朗读|别读了|别说了|先别说了|停一下朗读)[。！!]*$/u.test(text)
      ) {
        this.cb.caption("model", "已停止回答，电脑任务不受影响。");
        return;
      }
      const request = parseTurn(text);
      if (request.kind === "stop") {
        this.cb.stop();
        return;
      }
      if (
        /^(?:小序[，, ]*)?(?:任务进度|现在到哪一步了|任务完成了吗|进度怎么样了)[。？?！!]*$/u.test(
          text,
        )
      ) {
        const receipt = this.receipt || "本次副驾还没有收到电脑任务进度。";
        this.cb.caption("model", receipt);
        this.speak(receipt);
        return;
      }
      if (request.kind === "task") {
        if (request.instruction.length > 400)
          throw Error("指令过长，请分段说明");
        if (
          request.instruction === this.lastCommand &&
          Date.now() - this.lastCommandTime < 8000
        )
          throw Error("刚刚已尝试派发相同指令，请核对任务进度");
        this.lastCommand = request.instruction;
        this.lastCommandTime = Date.now();
        this.pendingAction = true;
        try {
          this.receipt = "";
          const reply =
            (await this.cb.execute(request.instruction)) ||
            "已提交电脑指令，等待执行回执。";
          if (active()) {
            if (!this.receipt) this.receipt = reply;
            this.cb.caption("model", reply);
            this.speak(reply);
          }
        } finally {
          this.pendingAction = false;
        }
        return;
      }
      if (text.length > 600) throw Error("看屏提问请控制在 600 字内");
      if (
        /(?:联网|上网|网上|从互联网)(?:搜索|查询|查一下|搜一下|找一下|看看)|(?:查一下|搜一下|看看|说说)(?:今天|今日|最新|最近).*(?:新闻|资讯|头条|天气|汇率|股价|热搜)/u.test(
          text,
        ) &&
        !/按钮|圈出|标出|点哪|窗口|屏幕/u.test(text)
      ) {
        const searchQuery = text
          .replace(/^(?:小序[，, ]*)?(?:请|帮我|麻烦)?(?:联网|上网|网上|从互联网)?(?:搜索|查询|查一下|搜一下|看看|说说)/u, "")
          .trim() || text;
        const webRes = await api(
          "/my-workspace/assistant/desktop/live-stream/search",
          "POST",
          { query: searchQuery.slice(0, 200) },
          undefined,
          { signal },
        );
        if (!active()) return;
        const items: Array<{ title: string; snippet: string }> = Array.isArray(
          webRes?.data?.items,
        )
          ? webRes.data.items
          : [];
        const reply =
          items.length > 0
            ? items
                .slice(0, 2)
                .map((it) =>
                  `${it.title}${it.snippet ? "：" + it.snippet.slice(0, 68) : ""}`,
                )
                .join("。")
            : `暂未查到关于「${searchQuery.slice(0, 24)}」的最新公开资讯。`;
        this.cb.caption("model", reply);
        this.speak(reply);
        return;
      }
      const frame = preCapturedFrame ?? (await readWindow(signal));
      if (!active()) return;
      this.rememberScreenHints(frame);
      if (
        !frame.hasWindow ||
        !frame.jpegBase64 ||
        !frame.width ||
        !frame.height
      ) {
        this.cb.watching("");
        throw Error(
          frame.busy
            ? "画面采集中，请稍后再问"
            : "未找到可查看的窗口，请切到目标软件再问",
        );
      }
      this.cb.watching([frame.app, frame.title].filter(Boolean).join(" · "));
      const again = /^(?:再指一次|再圈一次|再标一次|重新画框)[。！!]*$/u.test(
        text,
      );
      const last = this.lastGuide;
      if (
        last &&
        (Date.now() - last.at > 60000 ||
          last.app !== frame.app ||
          last.title !== frame.title)
      )
        this.lastGuide = undefined;
      if (again && !this.lastGuide)
        throw Error("没有可复用的同窗口标记，请说出要圈出的文字。");
      const target = again ? "圈出" + this.lastGuide!.label : text;
      const match = findLocalGuide(target, frame);
      if (again && !match)
        throw Error("当前画面中未找到唯一的原目标，未画框。");
      let answer: DesktopLiveAskResult;
      if (match) {
        answer = { answer: "找到「" + match.label + "」。", highlight: match };
      } else {
        const localAnswer = await tryLocalSubscriptionLiveAsk({
          question: text,
          application: (frame.app || "").slice(0, 80),
          window: (frame.title || "").slice(0, 200),
          imageBase64: frame.jpegBase64,
          signal,
        });
        if (localAnswer) {
          answer = localAnswer;
        } else {
          const result = await api(
            "/my-workspace/assistant/desktop/live-stream/ask",
            "POST",
            {
              deviceId: this.cb.deviceId,
              frame: {
                question: text,
                application: (frame.app || "").slice(0, 80),
                window: (frame.title || "").slice(0, 200),
                width: frame.width,
                height: frame.height,
                image: frame.jpegBase64,
              },
            },
            undefined,
            { signal },
          );
          answer = result.data;
        }
      }
      if (!active()) return;
      if (!answer?.answer) throw Error("识屏服务没有返回答复");
      let reply = answer.answer;
      if (answer.highlight) {
        // Check again before painting an overlay on a possibly different app.
        const now = await readWindow(signal).catch(() => null);
        if (!active()) return;
        this.lastGuide = undefined;
        const current = now && sameTarget(frame, now) ? now : undefined;
        const label = match?.label || answer.highlight.label;
        const local =
          current && label
            ? findLocalGuide("圈出" + label, current)
            : undefined;
        const guide =
          current && current.jpegBase64 === frame.jpegBase64 && !match
            ? answer.highlight
            : local;
        if (guide && current) {
          const result = await showLiveGuideHighlight(
            { ...guide, frameId: current.frameId },
            signal,
          );
          if (!active()) return;
          if (result.shown && current.app && current.title && local) {
            this.lastGuide = {
              app: current.app,
              title: current.title,
              label: local.label,
              at: Date.now(),
            };
          }
          if (!result.shown) reply += " 暂时无法画框。";
          else if (!match && current.jpegBase64 !== frame.jpegBase64)
            reply = "画面有变化，已重新定位「" + guide.label + "」。";
        } else {
          reply = "画面已变化或无法复核，未画框。请在目标窗口重新提问。";
        }
      }
      if (!active()) return;
      this.cb.caption("model", reply);
      this.speak(reply);
    } catch (error) {
      if (active())
        this.cb.caption(
          "model",
          signal.aborted
            ? "本轮超时，请重试。"
            : String((error as Error).message || "本轮未完成，请重试").slice(
                0,
                180,
              ),
        );
    } finally {
      if (this.recognizing === controller) this.recognizing = undefined;
      if (active()) {
        this.request = undefined;
        this.interruptionFrames = [];
        if (!this.speaking) this.cb.phase("listening");
      }
    }
  }
}
