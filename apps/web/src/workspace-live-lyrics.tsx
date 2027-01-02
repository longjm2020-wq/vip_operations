import { useEffect, useMemo, useRef, useState } from "react";
import {
  AudioMutedOutlined,
  AudioOutlined,
  CloseOutlined,
} from "@ant-design/icons";
import { useAssistantHub } from "./assistant-hub-context";
import {
  computeLyricStepDurationMs,
  extractModelLyricEntries,
} from "./workspace-live-lyrics-model";
import "./workspace-live-lyrics.css";

const MIN_STREAM_HOLD_MS = 860;
const IDLE_FADE_AFTER_STOP_MS = 7500;

/**
 * 工作台首页实况副驾「歌词式逐句渐显进入、渐隐退出滚动」舞台。
 *
 * - 实时流式语音（Gemini Live）与悬浮胶囊「看屏问」的小序回复均汇聚于此；
 * - 当前句居中高亮清晰浮现，上一句向上滑动半透明退居次席，更早句子穿过顶部羽化遮罩渐隐消失；
 * - 整段一次性到达的多句回复按自然语速逐句推进滚动，不会瞬间跳帧。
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
  const lastStepAtRef = useRef<number>(0);
  const stepTimerRef = useRef<number | null>(null);
  const lingerTimerRef = useRef<number | null>(null);

  const liveActive = Boolean(live?.active);
  const hasAnswer = Boolean(hudAnswer?.text);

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
      // 首次进入或旧窗口已滑出：若一次来了多句同一轮回复，从该轮第一句开始逐句滚动！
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

  return (
    <aside
      className={`workspace-live-lyrics${hasLyrics ? " has-lyrics" : " is-waiting"}`}
      data-phase={liveActive ? phase : "answer"}
      data-home-live-lyrics={hasLyrics ? "active" : "idle"}
      data-world-ui
      aria-label="小序实况副驾实时歌词字幕"
      aria-live="polite"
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

      {hasLyrics && (
        <div className="wll-viewport">
          {lines.map((line, idx) => {
            const offset = idx - resolvedIdx;
            // 仅渲染焦点句前后各 2 句，既保证渐入/渐出完整过渡又保持极简 DOM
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
      )}
    </aside>
  );
}
