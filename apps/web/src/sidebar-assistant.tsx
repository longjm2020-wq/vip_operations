import { useEffect, useRef, useState } from "react";
import { subscribeCompanionGaze } from "./companion-gaze";
import { useAssistantHub } from "./assistant-hub-context";
import { activityFingerprint } from "../../../packages/contracts/src/assistant-activity";
import "./sidebar-assistant.css";
import { CompanionVoice } from "./companion-voice";
export function SidebarAssistant({
  floating = false,
  docked = false,
  compact = false,
  onInteract,
}: {
  floating?: boolean;
  docked?: boolean;
  compact?: boolean;
  onInteract?: () => void;
}) {
  const hub = useAssistantHub();
  const launch = useRef<HTMLButtonElement>(null);
  const figure = useRef<HTMLDivElement>(null);
  const lastActive = useRef(Date.now());
  useEffect(() => {
    if (!figure.current) return;
    return subscribeCompanionGaze(figure.current);
  }, []);
  const [idle, setIdle] = useState(false);
  useEffect(() => {
    const active = () => {
      lastActive.current = Date.now();
      setIdle(false);
    };
    window.addEventListener("pointerdown", active);
    window.addEventListener("keydown", active);
    const timer = window.setInterval(
      () => setIdle(Date.now() - lastActive.current > 90000),
      15000,
    );
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("pointerdown", active);
      window.removeEventListener("keydown", active);
    };
  }, []);
  const items = hub.feed?.items || [];
  const unread = items.filter(
    (item) => !hub.seen.includes(activityFingerprint(item)),
  );
  const running = items.find(
    (item) => item.kind === "task" && item.status === "running",
  );
  const attention = unread.find((item) => item.status === "attention");
  const state = hub.voiceState
    ? hub.voiceState
    : hub.busy || running
      ? "working"
      : hub.feedError ||
          hub.conversation?.state === "FAILED" ||
          (hub.voiceVisible && hub.gptVoice.error)
        ? "error"
        : attention || unread.some((item) => item.status !== "upcoming")
          ? "notice"
          : idle
            ? "slacking"
            : "idle";
  const announced = useRef<Set<string> | null>(null);
  const [reminder, setReminder] = useState("");
  useEffect(() => {
    if (compact || !hub.feed?.items) return;
    const fresh = hub.feed.items.filter(
      (item) =>
        !hub.seen.includes(activityFingerprint(item)) &&
        !announced.current?.has(activityFingerprint(item)),
    );
    // Existing history stays unread in the feed; only urgent items announce on first load.
    const next =
      fresh.find((item) => item.status === "attention") ||
      (announced.current ? fresh[0] : undefined);
    announced.current = new Set(
      [
        ...(announced.current || []),
        ...hub.feed.items.map(activityFingerprint),
      ].slice(-300),
    );
    if (next) {
      const text = next.title + "：" + next.detail;
      setReminder(text.length > 32 ? text.slice(0, 31) + "…" : text);
      hub.announce?.(text.slice(0, 100));
    }
  }, [compact, hub.feed, hub.seen, hub.announce]);
  useEffect(() => {
    if (!reminder) return;
    const timer = setTimeout(() => setReminder(""), 8000);
    return () => clearTimeout(timer);
  }, [reminder]);
  const openPanel = (tab: "chat" | "activity") => {
    hub.openPanel(tab);
  };
  const launchLabel = hub.allowed ? "打开小序文字对话" : "打开 AI 个人助理";
  return (
    <section
      className={`sidebar-assistant${compact ? " sidebar-assistant-compact" : ""}`}
      data-state={state}
      data-muted={hub.gptVoice.muted}
      data-compact={compact ? "true" : undefined}
      aria-label="小序个人助理"
    >
      <button
        ref={launch}
        className="companion-launch"
        type="button"
        aria-label={launchLabel}
        aria-haspopup="dialog"
        title={
          compact
            ? "点击回到文字对话"
            : docked
              ? "点击光核打开文字对话 · 点下方声波实时语音 · 拖动离巢 · Home 回巢"
              : floating
                ? "点击光核打开文字对话 · 点下方声波实时语音 · 拖动自由放置 · 方向键移动 · Home 寻找空位"
                : "点击光核打开文字对话 · 点下方声波实时语音"
        }
        onClick={(event) => {
          onInteract?.();
          if (
            hub.allowed &&
            !compact &&
            (event.target as Element).closest(".companion-mouth-hitbox")
          ) {
            hub.startVoice();
            return;
          }
          openPanel(hub.allowed ? "chat" : "activity");
        }}
      >
        <div className="companion-stage" aria-hidden="true">
          <div className="companion-body">
            <div className="companion-figure" ref={figure}>
              <div className="companion-orbit" />
              <div className="companion-core" />
              <div className="companion-corona" />
              <div className="companion-pose-front">
                <span className="companion-eye companion-eye-left">
                  <span className="companion-eye-dot" />
                </span>
                <span className="companion-eye companion-eye-right">
                  <span className="companion-eye-dot" />
                </span>
                <span className="companion-mouth">
                  {[0, 1, 2, 3, 4].map((bar) => (
                    <span key={bar} className="companion-mouth-open" />
                  ))}
                  {hub.allowed && !compact && (
                    <span
                      className="companion-mouth-hitbox"
                      title="点击声波进行实时语音聊天"
                    />
                  )}
                </span>
              </div>
              <div className="companion-orbit companion-orbit-front" />
            </div>
          </div>
        </div>
      </button>
      {hub.allowed && !compact && <CompanionVoice anchor={launch} />}
      {reminder && !compact && !hub.voiceVisible && (
        <div className="companion-reminder" role="status" aria-live="polite">
          {reminder}
        </div>
      )}
    </section>
  );
}
