import { wavFromFrames } from "./voice-pcm.js";
import type { LiveStreamFrame } from "./desktop-client.js";

export type CopilotRoute = "auto" | "live" | "turn";

export function isLiveQuota(message: string) {
  const trimmed = message.trim();
  return (
    trimmed === "429" ||
    trimmed === "402" ||
    /exceeded (?:your )?(?:current )?quota|quota (?:exceeded|exhausted)|resource_exhausted|rate.limit exceeded|payment_required|prepayment credits are depleted|HTTP 429|HTTP 402|配额(?:已用完|不足|耗尽)|余额(?:已用完|不足|耗尽)/i.test(
      message,
    )
  );
}

// Only the user's own explicit execution prefix can route a turn to a task.
// Never treat OCR, model answers, or an ordinary question as a command.
export function parseTurn(text: string) {
  const line = text.trim();
  if (
    /^(?:小序[，, ]*)?(?:结束|退出|关闭)(?:实况|按需)?副驾[。！!]*$/u.test(line)
  )
    return { kind: "stop" } as const;
  const command = /^(?:小序[，,、\s]*执行[，,、：:\s]*|执行[：:])(.+)$/su.exec(
    line,
  );
  if (
    command &&
    command[1].trim().length >= 2 &&
    !/[?？]|(?:吗|呢)[。！!]*$/u.test(line)
  )
    return { kind: "task", instruction: command[1].trim() } as const;
  return { kind: "ask", question: line } as const;
}

export function findLocalGuide(question: string, frame: LiveStreamFrame) {
  const label =
    /^(?:帮我)?(?:指一下|指出|圈出|标出|找到|找一下)[“「\s]*(.{1,28}?)[”」\s。？！!?]*$/u.exec(
      question,
    )?.[1];
  if (!label) return;
  const normalize = (s: string) => s.replace(/\s/g, "").toLowerCase();
  const matches = frame.ocrTokens?.filter(
    (t) => normalize(t.text) === normalize(label),
  );
  if (matches?.length !== 1) return;
  const { x, y, w, h } = matches[0];
  if (
    ![x, y, w, h].every(Number.isFinite) ||
    x < 0 ||
    y < 0 ||
    w < 1 ||
    h < 1 ||
    x + w > 1001 ||
    y + h > 1001
  )
    return;
  return { x: Math.round(x + w / 2), y: Math.round(y + h / 2), w, h, label };
}

export function sameTarget(a: LiveStreamFrame, b: LiveStreamFrame) {
  return !!(
    a.hasWindow &&
    b.hasWindow &&
    a.app &&
    a.app === b.app &&
    a.title === b.title &&
    a.width === b.width &&
    a.height === b.height
  );
}

// Input is mono PCM16/16kHz, 20ms per frame. Preserve 240ms before the onset.
// A 620ms pause closes a turn. Discard oversized speech until silence to avoid
// executing a partial instruction or interpreting its tail as another command.
export class TurnRecorder {
  private frames: ArrayBuffer[] = [];
  private speech = 0;
  private quiet = 0;
  private started = false;
  private overflow = false;
  reset() {
    this.frames = [];
    this.speech = 0;
    this.quiet = 0;
    this.started = false;
    this.overflow = false;
  }
  push(
    frame: ArrayBuffer,
    level: number,
  ): ArrayBuffer[] | "overflow" | undefined {
    const loud = level >= 0.058;
    this.quiet = loud ? 0 : this.quiet + 1;
    if (this.overflow) {
      if (this.quiet >= 31) this.reset();
      return;
    }
    this.frames.push(frame);
    if (loud) this.speech++;
    if (!this.started) {
      if (!loud && this.quiet > 3) this.speech = 0;
      if (this.speech < 4) {
        if (this.frames.length > 12) this.frames.shift();
        return;
      }
      this.started = true;
    }
    if (this.frames.length > 1200) {
      this.reset();
      this.overflow = true;
      return "overflow";
    }
    if (this.quiet >= 31) {
      const out = this.speech >= 9 ? this.frames : undefined;
      this.reset();
      return out;
    }
  }
}

export function turnWav(frames: ArrayBuffer[]) {
  // Existing dictation requires a 24kHz mono WAV. Resample rather than
  // changing the header, which would speed speech up by 50%.
  const input = new Int16Array(frames.length * 320);
  frames.forEach((frame, i) => input.set(new Int16Array(frame), i * 320));
  const samples = new Float32Array(input.length * 1.5);
  for (let i = 0; i < samples.length; i++) {
    const at = (i * 2) / 3;
    const j = Math.floor(at);
    const f = at - j;
    samples[i] = (input[j] * (1 - f) + (input[j + 1] ?? input[j]) * f) / 32768;
  }
  return wavFromFrames([samples]);
}
