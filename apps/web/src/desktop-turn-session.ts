import { api } from "./api.js";
import {
  captureLiveStreamFrame,
  showLiveGuideHighlight,
} from "./desktop-client.js";
import {
  findLocalGuide,
  parseTurn,
  sameTarget,
  TurnRecorder,
  turnWav,
} from "./desktop-turn-copilot.js";
import type { DesktopLiveAskResult } from "../../../packages/contracts/src/assistant-desktop.js";

type Callbacks = {
  deviceId: string;
  phase: (p: "thinking" | "speaking" | "listening") => void;
  caption: (who: "user" | "model", text: string) => void;
  watching: (title: string) => void;
  execute: (instruction: string) => Promise<void | string>;
  stop: () => void;
};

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
  private lastCommand = "";
  private lastCommandTime = 0;

  constructor(private cb: Callbacks) {}

  mute(value: boolean) {
    this.muted = value;
    if (value && this.recognizing && this.request === this.recognizing) {
      this.recognizing.abort();
      this.request = undefined;
      this.recognizing = undefined;
      if (!this.stopped) this.cb.phase("listening");
    }
    this.recorder.reset();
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
    this.recorder.reset();
  }
  audio(frame: ArrayBuffer, level: number) {
    if (
      this.stopped ||
      this.muted ||
      this.request ||
      this.speaking ||
      Date.now() < this.ignoreUntil
    )
      return;
    const samples = this.recorder.push(frame, level);
    if (!samples) return;
    if (samples === "overflow") {
      this.cb.caption("model", "这段话超过 24 秒，未发送。请分段说。");
      return;
    }
    void this.turn(samples);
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
  private async turn(input: string | ArrayBuffer[]) {
    this.request?.abort();
    this.cancelAudio();
    this.recorder.reset();
    const controller = (this.request = new AbortController());
    const signal = AbortSignal.any([
      controller.signal,
      AbortSignal.timeout(75000),
    ]);
    const active = () =>
      !this.stopped &&
      !controller.signal.aborted &&
      this.request === controller;
    this.cb.phase("thinking");
    try {
      let text: string;
      if (typeof input === "string") text = input;
      else {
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
      this.cb.caption("user", text);
      const request = parseTurn(text);
      if (request.kind === "stop") {
        this.cb.stop();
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
          const reply =
            (await this.cb.execute(request.instruction)) ||
            "已提交电脑指令，等待执行回执。";
          if (active()) {
            this.cb.caption("model", reply);
            this.speak(reply);
          }
        } finally {
          this.pendingAction = false;
        }
        return;
      }
      if (text.length > 600) throw Error("看屏提问请控制在 600 字内");
      const frame = await captureLiveStreamFrame(1152, 96000, signal, true);
      if (!active()) return;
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
      const match = findLocalGuide(text, frame);
      let answer: DesktopLiveAskResult;
      if (match) {
        answer = { answer: "找到「" + match.label + "」。", highlight: match };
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
      if (!active()) return;
      if (!answer?.answer) throw Error("识屏服务没有返回答复");
      let reply = answer.answer;
      if (answer.highlight) {
        // Check again before painting an overlay on a possibly different app.
        const now = await captureLiveStreamFrame(
          1152,
          96000,
          signal,
          true,
        ).catch(() => null);
        if (!active()) return;
        const guide =
          now && sameTarget(frame, now)
            ? match
              ? findLocalGuide(text, now)
              : now.jpegBase64 === frame.jpegBase64
                ? answer.highlight
                : undefined
            : undefined;
        if (guide) await showLiveGuideHighlight(guide, signal);
        else reply += " 画面已变化或无法复核，未画框。";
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
        if (!this.speaking) this.cb.phase("listening");
      }
    }
  }
}
