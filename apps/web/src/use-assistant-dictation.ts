import { useCallback, useEffect, useRef, useState } from "react";
import type { AssistantDictationStatus } from "../../../packages/contracts/src/assistant-voice";
import { api } from "./api";
import {
  canUseLocalOfflineAsr,
  transcribeLocalOfflineAsr,
} from "./desktop-client";
import { wavFromFrames } from "./voice-pcm";

type Phase = "idle" | "connecting" | "recording" | "transcribing";
type SpeechRecognitionLike = {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  maxAlternatives: number;
  onresult: ((event: { results: ArrayLike<ArrayLike<{ transcript?: string }>> }) => void) | null;
  onerror: ((event: { error?: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
};
type SpeechRecognitionCtor = new () => SpeechRecognitionLike;
type Recording = {
  phase: Phase;
  engine: "cloud" | "browser";
  request: AbortController;
  context?: AudioContext;
  stream?: MediaStream;
  source?: MediaStreamAudioSourceNode;
  recorder?: AudioWorkletNode;
  recognition?: SpeechRecognitionLike;
  timer?: ReturnType<typeof setTimeout>;
  frames: Float32Array[];
  samples: number;
  heard: boolean;
  silence: number;
  existing: string;
  maxLength: number;
};

/** 读取浏览器内置语音识别构造函数（作为云端听写不可用时的零费用本地兜底）。 */
function getBrowserSpeechRecognitionCtor(): SpeechRecognitionCtor | undefined {
  const win = window as Window & {
    SpeechRecognition?: SpeechRecognitionCtor;
    webkitSpeechRecognition?: SpeechRecognitionCtor;
  };
  return win.SpeechRecognition || win.webkitSpeechRecognition;
}

function release(recording: Recording) {
  if (recording.timer) clearTimeout(recording.timer);
  if (recording.recognition) {
    const rec = recording.recognition;
    recording.recognition = undefined;
    rec.onresult = null;
    rec.onerror = null;
    rec.onend = null;
    try {
      rec.abort();
    } catch {
      /* 忽略已结束实例的 abort 异常 */
    }
  }
  if (recording.recorder) {
    recording.recorder.port.onmessage = null;
    recording.recorder.disconnect();
  }
  recording.source?.disconnect();
  recording.stream?.getTracks().forEach((track) => {
    track.onended = null;
    track.stop();
  });
  if (recording.context && recording.context.state !== "closed")
    void recording.context.close().catch(() => {});
}

/** 为 Promise 增加超时与 AbortSignal 中断保护，避免无用户手势场景下永久挂起。 */
async function raceWithTimeout<T>(
  work: Promise<T>,
  timeoutMs: number,
  signal: AbortSignal,
  onTimeout: () => Error,
  onLateResolve?: (value: T) => void,
): Promise<T> {
  if (signal.aborted) {
    throw signal.reason instanceof Error
      ? signal.reason
      : new DOMException("Aborted", "AbortError");
  }
  let settled = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  const guard = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(onTimeout());
    }, timeoutMs);
    onAbort = () => {
      if (settled) return;
      settled = true;
      reject(
        signal.reason instanceof Error
          ? signal.reason
          : new DOMException("Aborted", "AbortError"),
      );
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
  const tracked = work.then(
    (value) => {
      if (settled) {
        onLateResolve?.(value);
        throw new DOMException("Aborted", "AbortError");
      }
      settled = true;
      return value;
    },
    (error) => {
      settled = true;
      throw error;
    },
  );
  try {
    return await Promise.race([tracked, guard]);
  } finally {
    if (timer) clearTimeout(timer);
    if (onAbort) signal.removeEventListener("abort", onAbort);
  }
}

/** A deliberate click records one segment; the result remains an unsent draft. */
export function useAssistantDictation(onText: (text: string) => void) {
  const [phase, setPhase] = useState<Phase>("idle");
  const [engine, setEngine] = useState<"cloud" | "browser">("cloud");
  const [error, setError] = useState("");
  const active = useRef<Recording | null>(null);
  const preferBrowserFallback = useRef(false);
  const callback = useRef(onText);
  callback.current = onText;
  const hasBrowserSpeech = Boolean(
    window.isSecureContext && getBrowserSpeechRecognitionCtor(),
  );
  const supported = Boolean(
    window.isSecureContext &&
      ((typeof navigator.mediaDevices?.getUserMedia === "function" &&
        typeof window.AudioContext === "function" &&
        typeof window.AudioWorkletNode === "function") ||
        hasBrowserSpeech),
  );
  const clearError = useCallback(() => setError(""), []);
  const stopListening = useCallback(() => {
    const recording = active.current;
    active.current = null;
    if (recording) {
      recording.request.abort();
      release(recording);
      recording.frames = [];
    }
    setEngine("cloud");
    setPhase("idle");
  }, []);
  /** 当云端听写暂不可用时，无缝切换浏览器内置实时中文语音识别（免云端、零费用）。 */
  const startBrowserSpeechFallback = (recording: Recording): boolean => {
    const Ctor = getBrowserSpeechRecognitionCtor();
    if (!Ctor || active.current !== recording) return false;
    try {
      const rec = new Ctor();
      rec.lang = "zh-CN";
      rec.interimResults = false;
      rec.continuous = false;
      rec.maxAlternatives = 1;
      recording.engine = "browser";
      recording.recognition = rec;
      recording.phase = "recording";
      setEngine("browser");
      setPhase("recording");
      let delivered = false;
      rec.onresult = (event) => {
        if (active.current !== recording || delivered) return;
        const parts: string[] = [];
        for (let i = 0; i < event.results.length; i += 1) {
          const item = event.results[i]?.[0]?.transcript;
          if (typeof item === "string" && item.trim()) parts.push(item.trim());
        }
        const merged = parts.join(" ").trim();
        if (merged) {
          delivered = true;
          callback.current(
            (
              recording.existing +
              (recording.existing ? " " : "") +
              merged
            ).slice(0, recording.maxLength),
          );
        }
      };
      rec.onerror = (event) => {
        if (active.current !== recording) return;
        const code = event?.error || "";
        if (code !== "aborted" && code !== "no-speech") {
          setError(
            code === "not-allowed" || code === "service-not-allowed"
              ? "麦克风权限未开启，请在浏览器地址栏允许使用麦克风。"
              : code === "audio-capture"
                ? "未检测到可用麦克风。"
                : "本机浏览器实时听写暂不可用，请重试或直接输入文字。",
          );
        } else if (code === "no-speech") {
          setError("没有听到清晰语音，点击麦克风可再试一次。");
        }
        stopListening();
      };
      rec.onend = () => {
        if (active.current === recording) stopListening();
      };
      recording.timer = setTimeout(() => {
        if (active.current === recording) {
          try {
            rec.stop();
          } catch {
            stopListening();
          }
        }
      }, 25000);
      rec.start();
      return true;
    } catch {
      return false;
    }
  };
  const finish = async (recording: Recording) => {
    if (active.current !== recording || recording.phase !== "recording") return;
    if (recording.engine === "browser") {
      try {
        recording.recognition?.stop();
      } catch {
        stopListening();
      }
      return;
    }
    recording.phase = "transcribing";
    setPhase("transcribing");
    release(recording);
    try {
      if (!recording.heard || recording.samples < 4800)
        throw Error("没有听到清晰语音，点击麦克风可再试一次。");
      const audio = wavFromFrames(recording.frames);
      recording.frames = [];
      let text: unknown;
      if (canUseLocalOfflineAsr()) {
        const localRes = await transcribeLocalOfflineAsr(
          audio,
          undefined,
          AbortSignal.any([
            recording.request.signal,
            AbortSignal.timeout(180000),
          ]),
        );
        text = localRes?.text;
      } else {
        const id = crypto.randomUUID();
        const result = await api(
          "/my-workspace/assistant/dictation",
          "POST",
          { id, audio },
          id,
          {
            signal: AbortSignal.any([
              recording.request.signal,
              AbortSignal.timeout(100000),
            ]),
          },
        );
        text = result.data?.text;
      }
      if (active.current !== recording) return;
      preferBrowserFallback.current = false;
      if (typeof text !== "string" || !text.trim())
        throw Error("未获得可用的语音文字，请重新听写。");
      callback.current(
        (
          recording.existing +
          (recording.existing ? " " : "") +
          text.trim()
        ).slice(0, recording.maxLength),
      );
    } catch (cause) {
      if (active.current === recording) {
        const msg = (cause as Error)?.message || "";
        const isCloudUnavailable =
          cause instanceof TypeError ||
          /HTTP\s*50[234]|502|503|暂不可用|权限|未获|限流/i.test(msg);
        if (isCloudUnavailable && hasBrowserSpeech) {
          preferBrowserFallback.current = true;
          setError(
            "云端语音识别暂不可用，再次点击麦克风将自动切换本机浏览器实时听写（免云端、零费用）。",
          );
        } else {
          setError(
            cause instanceof TypeError
              ? "听写服务连接失败，请稍后重试或继续键入。"
              : msg || "听写失败，请重新录音。",
          );
        }
      }
    } finally {
      if (active.current === recording) stopListening();
    }
  };
  const start = async (existing: string, maxLength = 4000) => {
    const current = active.current;
    if (current) {
      if (current.phase === "recording") await finish(current);
      else stopListening();
      return;
    }
    setError("");
    if (!supported) {
      setError(
        "此浏览器不支持录音，请使用 HTTPS 下的 Chrome / Edge 或继续键入。",
      );
      return;
    }
    const recording: Recording = {
      phase: "connecting",
      engine: "cloud",
      request: new AbortController(),
      frames: [],
      samples: 0,
      heard: false,
      silence: 0,
      existing,
      maxLength,
    };
    active.current = recording;
    setEngine("cloud");
    setPhase("connecting");
    try {
      // 若上一轮云端识别异常且本机支持浏览器实时听写，直接切换本地零费用兜底（仍保留下次刷新后优先试云端）
      const canUseWorklet =
        typeof navigator.mediaDevices?.getUserMedia === "function" &&
        typeof window.AudioContext === "function" &&
        typeof window.AudioWorkletNode === "function";
      if (!canUseWorklet) {
        if (startBrowserSpeechFallback(recording)) return;
        throw Error("此浏览器不支持录音，请使用 Chrome / Edge 或继续键入。");
      }
      if (preferBrowserFallback.current && hasBrowserSpeech) {
        preferBrowserFallback.current = false;
        if (startBrowserSpeechFallback(recording)) return;
      }
      // 1) 桌面端内置 SenseVoice 离线高精度语音引擎时直接免云端启动；否则校验服务端听写是否就绪
      if (!canUseLocalOfflineAsr()) {
        let cloudReady = false;
        let cloudMessage = "";
        try {
          const result = await api(
            "/my-workspace/assistant/dictation",
            "GET",
            undefined,
            undefined,
            {
              signal: AbortSignal.any([
                recording.request.signal,
                AbortSignal.timeout(15000),
              ]),
            },
          );
          if (active.current !== recording) return;
          const status = result.data as AssistantDictationStatus;
          cloudReady = Boolean(status?.ready);
          cloudMessage =
            status?.message || "听写服务尚未就绪，请检查语音设置。";
        } catch (statusErr) {
          if (active.current !== recording || recording.request.signal.aborted)
            return;
          cloudReady = false;
          cloudMessage =
            (statusErr as Error)?.message || "听写服务连接超时，请检查网络。";
        }
        if (!cloudReady) {
          if (hasBrowserSpeech && startBrowserSpeechFallback(recording)) return;
          throw Error(cloudMessage);
        }
      }
      // 2) 获取麦克风音频流（增加 15s 超时保护，超时后若用户晚点授权则立即释放轨道）
      const stream = await raceWithTimeout(
        navigator.mediaDevices.getUserMedia({
          audio: {
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
            channelCount: 1,
          },
        }),
        15000,
        recording.request.signal,
        () => Error("打开麦克风超时，请确认浏览器或系统已允许麦克风权限后重试。"),
        (lateStream) => {
          lateStream.getTracks().forEach((track) => track.stop());
        },
      );
      recording.stream = stream;
      if (active.current !== recording) {
        release(recording);
        return;
      }
      // 3) 创建 AudioContext；桌面热键无点击手势时 resume() 可能挂起，增加 2.5s 超时保护
      const context = new AudioContext({ sampleRate: 24000 });
      recording.context = context;
      if (context.state === "suspended") {
        await raceWithTimeout(
          context.resume().catch(() => undefined),
          2500,
          recording.request.signal,
          () => Error("请点击输入框右侧的麦克风图标激活录音，或直接打字输入。"),
        );
      }
      if (active.current !== recording) {
        release(recording);
        return;
      }
      if (context.state !== "running")
        throw Error("请点击输入框右侧的麦克风图标激活录音，或直接打字输入。");
      if (context.sampleRate !== 24000)
        throw Error("当前设备不支持24kHz录音，请更换浏览器。");
      await context.audioWorklet.addModule("/voice-capture.js");
      if (active.current !== recording) {
        release(recording);
        return;
      }
      const recorder = new AudioWorkletNode(context, "xuti-voice-capture");
      recording.recorder = recorder;
      recording.source = context.createMediaStreamSource(stream);
      recording.phase = "recording";
      setPhase("recording");
      stream.getTracks().forEach((track) => {
        track.onended = () => {
          if (active.current !== recording) return;
          stopListening();
          setError("麦克风已断开，请重新连接后听写。");
        };
      });
      recorder.port.onmessage = ({ data }: MessageEvent<Float32Array>) => {
        if (
          active.current !== recording ||
          recording.phase !== "recording" ||
          !data.length
        )
          return;
        const frame = data.slice(0, 600000 - recording.samples);
        recording.frames.push(frame);
        recording.samples += frame.length;
        const audible =
          Math.sqrt(
            data.reduce((sum, value) => sum + value * value, 0) / data.length,
          ) > 0.012;
        recording.heard ||= audible;
        recording.silence = audible ? 0 : recording.silence + frame.length;
        if (
          recording.samples >= 600000 ||
          (recording.heard && recording.silence >= 31200)
        )
          void finish(recording);
      };
      recording.source.connect(recorder);
      recorder.connect(context.destination);
      recording.timer = setTimeout(() => void finish(recording), 25000);
    } catch (cause) {
      if (active.current !== recording) return;
      stopListening();
      const e = cause as Error;
      setError(
        e.name === "NotAllowedError"
          ? "麦克风权限未开启，请在浏览器地址栏允许使用麦克风。"
          : e.name === "NotFoundError"
            ? "未检测到可用麦克风。"
            : e.name === "NotReadableError"
              ? "麦克风被其他程序占用，请关闭占用后重试。"
              : e.message || "无法启动听写，请检查语音设置。",
      );
    }
  };
  useEffect(() => stopListening, [stopListening]);
  return {
    supported,
    listening: phase !== "idle",
    phase,
    error,
    clearError,
    start,
    stopListening,
    note:
      phase === "connecting"
        ? "正在打开麦克风…"
        : phase === "transcribing"
          ? "正在转成文字，再次点击麦克风可取消…"
          : engine === "browser"
            ? "正在使用本机浏览器实时听写（免云端）…说完停顿即可入框"
            : "正在听写，说完停顿或再次点击麦克风，核对文字后发送（最多25秒）",
  };
}
