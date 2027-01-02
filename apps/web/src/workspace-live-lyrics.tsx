import { useEffect, useMemo, useRef, useState } from "react";
import {
  AudioMutedOutlined,
  AudioOutlined,
  CloseOutlined,
  SendOutlined,
  SettingOutlined,
} from "@ant-design/icons";
import {
  desktopExecutionModeLabels,
  desktopExecutionModes,
} from "../../../packages/contracts/src/assistant-desktop";
import { useAssistantHub } from "./assistant-hub-context";
import {
  canUseSkydiveHud,
  hideSkydiveHud,
  showSkydiveHud,
} from "./desktop-client";
import {
  computeLyricStepDurationMs,
  extractModelLyricEntries,
} from "./workspace-live-lyrics-model";
import "./workspace-live-lyrics.css";

const MIN_STREAM_HOLD_MS = 860;
const IDLE_FADE_AFTER_STOP_MS = 7500;

/**
 * 工作台首页实况副驾：
 * 1. 顶部居中吸顶极简状态胶囊（与左上角待处理胶囊平齐），右侧小齿轮点击才展开操控设置面板；
 * 2. 舞台正中央纯粹无遮挡的「逐句上浮渐显、向上渐隐退出」滚动歌词视窗。
 */
export function WorkspaceLiveLyrics({ hidden = false }: { hidden?: boolean }) {
  const hub = useAssistantHub();
  const live = hub.skydiveLive;
  const hudAnswer = hub.skydiveHudAnswer;

  const lines = useMemo(
    () =>
      extractModelLyricEntries({
        captions: live?.captions ?? [],
        hudAnswer,
      }),
    [live?.captions, hudAnswer],
  );

  const [activeId, setActiveId] = useState<string>("");
  const [lingering, setLingering] = useState(false);
  const [gearOpen, setGearOpen] = useState(false);
  const [steerText, setSteerText] = useState("");
  const [externalHudPinned, setExternalHudPinned] = useState(false);

  const capsuleWrapRef = useRef<HTMLDivElement>(null);
  const lastStepAtRef = useRef<number>(0);
  const stepTimerRef = useRef<number | null>(null);
  const lingerTimerRef = useRef<number | null>(null);

  const liveActive = Boolean(live?.active);
  const hasAnswer = Boolean(hudAnswer?.text);

  // 点击胶囊与展开面板外部空白或按 Esc 时自动收起小齿轮面板
  useEffect(() => {
    if (!gearOpen) return;
    const onPointerDown = (ev: PointerEvent) => {
      if (
        capsuleWrapRef.current &&
        !capsuleWrapRef.current.contains(ev.target as Node)
      ) {
        setGearOpen(false);
      }
    };
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") {
        setGearOpen(false);
      }
    };
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [gearOpen]);

  useEffect(() => {
    if (!liveActive) {
      setGearOpen(false);
      setExternalHudPinned(false);
    }
  }, [liveActive]);

  // 管理实况结束或单次「看屏问」播完后的柔和余韵退场
  useEffect(() => {
    if (lingerTimerRef.current !== null) {
      window.clearTimeout(lingerTimerRef.current);
      lingerTimerRef.current = null;
    }
    if (liveActive) {
      setLingering(true);
      return;
    }
    if (lines.length > 0 || hasAnswer) {
      setLingering(true);
      lingerTimerRef.current = window.setTimeout(() => {
        setLingering(false);
        hub.clearSkydiveHudAnswer?.();
      }, IDLE_FADE_AFTER_STOP_MS);
      return () => {
        if (lingerTimerRef.current !== null) {
          window.clearTimeout(lingerTimerRef.current);
          lingerTimerRef.current = null;
        }
      };
    }
    setLingering(false);
  }, [liveActive, lines.length, hasAnswer, hudAnswer?.key, hub]);

  // 逐句节奏步进引擎：既支持流式吐字跟随，也支持多句一次性到达时按语速逐句向上滚动
  useEffect(() => {
    if (stepTimerRef.current !== null) {
      window.clearTimeout(stepTimerRef.current);
      stepTimerRef.current = null;
    }
    if (lines.length === 0) {
      setActiveId("");
      return;
    }

    const currentIdx = lines.findIndex((item) => item.id === activeId);
    if (currentIdx === -1) {
      const latestTurn = lines[lines.length - 1]!.turnKey;
      const firstOfLatestTurn = lines.findIndex(
        (item) => item.turnKey === latestTurn,
      );
      const startIdx = firstOfLatestTurn >= 0 ? firstOfLatestTurn : 0;
      setActiveId(lines[startIdx]!.id);
      lastStepAtRef.current = Date.now();
      return;
    }

    if (currentIdx < lines.length - 1) {
      const currentLine = lines[currentIdx]!;
      const nextLine = lines[currentIdx + 1]!;
      const sameTurn = currentLine.turnKey === nextLine.turnKey;
      const targetHold = sameTurn
        ? computeLyricStepDurationMs(currentLine.text)
        : MIN_STREAM_HOLD_MS;
      const elapsed = Date.now() - lastStepAtRef.current;
      const waitMs = Math.max(120, targetHold - elapsed);

      stepTimerRef.current = window.setTimeout(() => {
        stepTimerRef.current = null;
        lastStepAtRef.current = Date.now();
        setActiveId(nextLine.id);
      }, waitMs);
    }

    return () => {
      if (stepTimerRef.current !== null) {
        window.clearTimeout(stepTimerRef.current);
        stepTimerRef.current = null;
      }
    };
  }, [lines, activeId]);

  if (hidden || (!liveActive && !lingering)) {
    return null;
  }

  const activeIdx = Math.max(
    0,
    lines.findIndex((item) => item.id === activeId),
  );
  const resolvedIdx =
    activeId && lines[activeIdx]?.id === activeId
      ? activeIdx
      : Math.max(0, lines.length - 1);

  const phase = live?.phase ?? "idle";
  const phaseLabel = !liveActive
    ? "小序看屏解答"
    : phase === "connecting"
      ? "实况副驾 · 正在连接"
      : phase === "speaking"
        ? "小序正在回答"
        : phase === "thinking"
          ? "小序正在思考"
          : live?.muted
            ? "实况副驾 · 已静音"
            : "实况副驾 · 正在聆听";

  const watching = live?.watchingWindow
    ? live.watchingWindow.length > 22
      ? live.watchingWindow.slice(0, 22) + "…"
      : live.watchingWindow
    : "";

  const hasLyrics = lines.length > 0;
  const execMode = hub.desktopExecutionMode ?? "drive";
  const canSendText = Boolean(
    liveActive &&
      live &&
      !(live.channel !== "turn" && live.model === "gemini-live-duplex-1"),
  );

  const submitSteerText = () => {
    const clean = steerText.trim();
    if (!clean || !live) return;
    if (live.sendText(clean)) {
      setSteerText("");
    }
  };

  return (
    <div
      className={`workspace-live-lyrics${hasLyrics ? " has-lyrics" : " is-waiting"}`}
      data-phase={liveActive ? phase : "answer"}
      data-home-live-lyrics="active"
      aria-label="小序实况副驾舞台"
    >
      {/* 1. 顶部居中吸顶胶囊 + 小齿轮点击展开操控面板 */}
      <div
        ref={capsuleWrapRef}
        className={`wll-top-dock${gearOpen ? " is-open" : ""}`}
        data-world-ui
      >
        <div className="wll-header">
          <span className="wll-status-pill">
            <i className="wll-dot" aria-hidden="true" />
            <span className="wll-phase">{phaseLabel}</span>
            {watching && (
              <span className="wll-window" title={live?.watchingWindow}>
                · {watching}
              </span>
            )}
          </span>
          {liveActive && live ? (
            <span className="wll-actions">
              <button
                type="button"
                className="wll-icon-btn"
                onClick={live.toggleMute}
                aria-label={live.muted ? "取消静音" : "静音麦克风"}
                title={live.muted ? "取消静音" : "静音麦克风"}
              >
                {live.muted ? <AudioMutedOutlined /> : <AudioOutlined />}
              </button>
              <button
                type="button"
                className={`wll-icon-btn${gearOpen ? " is-active" : ""}`}
                aria-expanded={gearOpen}
                aria-label="实况副驾操控与设置"
                title="展开实况副驾操控面板"
                onClick={() => setGearOpen((v) => !v)}
              >
                <SettingOutlined />
              </button>
              <button
                type="button"
                className="wll-icon-btn is-danger"
                onClick={live.stop}
                aria-label="结束实况副驾"
                title="结束实况副驾"
              >
                <CloseOutlined />
              </button>
            </span>
          ) : hasAnswer ? (
            <span className="wll-actions">
              <button
                type="button"
                className="wll-icon-btn"
                onClick={() => {
                  setLingering(false);
                  hub.clearSkydiveHudAnswer?.();
                }}
                aria-label="收起实况字幕"
                title="收起实况字幕"
              >
                <CloseOutlined />
              </button>
            </span>
          ) : null}
        </div>

        {gearOpen && liveActive && live && (
          <div
            className="wll-gear-popover"
            role="dialog"
            aria-label="实况副驾设置与操控"
          >
            <div className="wll-gear-row">
              <span className="wll-gear-label">操控模式</span>
              <div className="wll-mode-group" role="radiogroup" aria-label="操控模式">
                {desktopExecutionModes.map((m) => (
                  <button
                    key={m}
                    type="button"
                    role="radio"
                    aria-checked={execMode === m}
                    className={`wll-mode-chip${execMode === m ? " is-selected" : ""}`}
                    onClick={() => hub.onChangeDesktopExecutionMode?.(m)}
                  >
                    {desktopExecutionModeLabels[m]}
                  </button>
                ))}
              </div>
            </div>

            <div className="wll-gear-row">
              <span className="wll-gear-label">当前通道</span>
              <div className="wll-channel-meta">
                <span>
                  {live.channel === "turn"
                    ? "按需副驾（听写 + 按需识屏）"
                    : "Gemini Live 实时语音看屏"}
                </span>
                {!live.muted && live.micAvailable && (
                  <span className="wll-mic-meter" aria-label="收音电平">
                    <i
                      style={{
                        width: `${Math.round(Math.max(6, Math.min(1, live.micLevel) * 100))}%`,
                      }}
                    />
                  </span>
                )}
              </div>
            </div>

            {canSendText && (
              <div className="wll-steer-box">
                <input
                  type="text"
                  value={steerText}
                  onChange={(e) => setSteerText(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      submitSteerText();
                    }
                  }}
                  placeholder={
                    live.channel === "turn"
                      ? "输入看屏问题，或「执行：打开记事本」"
                      : "输入文字实时插话、纠偏或派单（回车发送）"
                  }
                  aria-label="实况文字插话或纠偏"
                />
                <button
                  type="button"
                  className="wll-steer-send"
                  disabled={!steerText.trim()}
                  onClick={submitSteerText}
                  aria-label="发送插话"
                >
                  <SendOutlined />
                </button>
              </div>
            )}

            {canUseSkydiveHud() && (
              <div className="wll-gear-foot">
                <span className="wll-gear-hint">
                  最小化工作台时桌面顶部会自动浮现迷你胶囊
                </span>
                <button
                  type="button"
                  className="wll-hud-toggle"
                  onClick={() => {
                    if (externalHudPinned) {
                      setExternalHudPinned(false);
                      void hideSkydiveHud();
                    } else {
                      setExternalHudPinned(true);
                      void showSkydiveHud().catch(() => {});
                    }
                  }}
                >
                  {externalHudPinned ? "收起外部浮窗" : "唤出外部浮窗"}
                </button>
              </div>
            )}
          </div>
        )}
      </div>

      {/* 2. 舞台中央纯净逐句滚动歌词视窗 */}
      {hasLyrics && (
        <div className="wll-center-stage" aria-live="polite">
          <div className="wll-viewport">
            {lines.map((line, idx) => {
              const offset = idx - resolvedIdx;
              if (offset < -2 || offset > 2) return null;
              const clampedOffset = Math.max(-2, Math.min(2, offset));
              return (
                <p
                  key={line.id}
                  className="wll-line"
                  data-offset={clampedOffset}
                  aria-current={offset === 0 ? "true" : undefined}
                >
                  <span>{line.text}</span>
                </p>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
