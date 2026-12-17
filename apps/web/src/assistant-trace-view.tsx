import { useEffect, useState } from "react";
import { RightOutlined } from "@ant-design/icons";
import { AssistantMarkdownText } from "./assistant-markdown";
import type {
  AssistantExecutionTrace,
  AssistantTraceStep,
  AssistantTraceStepStatus,
} from "../../../packages/contracts/src/personal-assistant.js";

/** 将毫秒耗时格式化为类似 "8s"、"1m 7s" 或 "0.8s" 的紧凑展示文案 */
export function formatTraceDuration(ms: number): string {
  const safeMs = Math.max(0, Math.round(ms));
  if (safeMs < 1000) {
    return `${Math.max(0.1, Math.round(safeMs / 100) / 10).toFixed(1)}s`;
  }
  const totalSec = Math.floor(safeMs / 1000);
  if (totalSec < 60) {
    return `${totalSec}s`;
  }
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return secs > 0 ? `${mins}m ${secs}s` : `${mins}m`;
}

function StepStatusIcon({ status }: { status: AssistantTraceStepStatus }) {
  if (status === "in_progress") {
    return (
      <span className="assistant-trace-icon assistant-trace-icon-active" aria-hidden>
        <i />
        <i />
        <i />
        <i />
      </span>
    );
  }
  if (status === "done") {
    return (
      <span className="assistant-trace-icon assistant-trace-icon-done" aria-hidden>
        <svg viewBox="0 0 16 16" width="14" height="14" fill="none">
          <circle cx="8" cy="8" r="6.5" stroke="currentColor" strokeWidth="1.4" />
          <path
            d="M5.2 8.2L7.1 10.1L10.9 6.1"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </span>
    );
  }
  return <span className="assistant-trace-icon assistant-trace-icon-pending" aria-hidden />;
}

function TraceStepsCard({
  steps,
  reasoning,
}: {
  steps: AssistantTraceStep[];
  reasoning?: string;
}) {
  return (
    <div className="assistant-trace-card">
      <ul className="assistant-trace-steps">
        {steps.map((step, index) => (
          <li
            key={`${index}-${step.title}`}
            className={`assistant-trace-step assistant-trace-step-${step.status}`}
          >
            <StepStatusIcon status={step.status} />
            <div className="assistant-trace-step-body">
              <div className="assistant-trace-step-row">
                <span className="assistant-trace-step-title">{step.title}</span>
                {typeof step.durationMs === "number" && step.durationMs > 0 && (
                  <span className="assistant-trace-step-time">
                    {formatTraceDuration(step.durationMs)}
                  </span>
                )}
              </div>
              {step.detail && (
                <div className="assistant-trace-step-detail">{step.detail}</div>
              )}
            </div>
          </li>
        ))}
      </ul>
      {reasoning && (
        <div className="assistant-trace-reasoning">
          <div className="assistant-trace-reasoning-label">推理摘要</div>
          <div className="assistant-trace-reasoning-body">{reasoning}</div>
        </div>
      )}
    </div>
  );
}

export type LiveProgressSnapshot = {
  active: boolean;
  elapsedMs?: number;
  focus?: string;
  reasoning?: string;
  streamedText?: string;
  steps?: AssistantTraceStep[];
};

/**
 * 发送等待期间的实时步骤清单与推理状态视图（对齐四点动态图标 + 步骤清单卡 + 耗时摘要条）
 */
export function AssistantLiveTrace({
  hasAttachments,
  isPublicSearch,
  isTaskDispatch,
  fetchProgress,
}: {
  hasAttachments?: boolean;
  isPublicSearch?: boolean;
  isTaskDispatch?: boolean;
  fetchProgress: () => Promise<LiveProgressSnapshot | undefined>;
}) {
  const [startedAt] = useState(() => Date.now());
  const [elapsedMs, setElapsedMs] = useState(200);
  const [remote, setRemote] = useState<LiveProgressSnapshot | null>(null);
  const [collapsed, setCollapsed] = useState(false);

  useEffect(() => {
    let mounted = true;
    let sseConnected = false;
    let eventSource: EventSource | null = null;
    const tick = window.setInterval(() => {
      if (mounted) {
        setElapsedMs(Date.now() - startedAt);
      }
    }, 500);
    const poll = async () => {
      if (sseConnected) return;
      try {
        const next = await fetchProgress();
        if (mounted && next?.active) {
          setRemote(next);
        }
      } catch {
        /* 轮询进度失败不影响主请求等待 */
      }
    };
    if (typeof EventSource !== "undefined") {
      try {
        eventSource = new EventSource(
          "/api/v1/my-workspace/assistant/progress/stream",
          { withCredentials: true },
        );
        eventSource.onopen = () => {
          sseConnected = true;
        };
        eventSource.onmessage = (event) => {
          if (!mounted || !event.data) return;
          try {
            const parsed = JSON.parse(event.data) as LiveProgressSnapshot;
            if (parsed?.active) {
              setRemote(parsed);
            }
          } catch {
            /* 忽略心跳或无效片段 */
          }
        };
        eventSource.onerror = () => {
          sseConnected = false;
        };
      } catch {
        sseConnected = false;
      }
    }
    const initialTimer = window.setTimeout(() => void poll(), 400);
    const pollTimer = window.setInterval(() => void poll(), 1200);
    return () => {
      mounted = false;
      eventSource?.close();
      window.clearInterval(tick);
      window.clearTimeout(initialTimer);
      window.clearInterval(pollTimer);
    };
  }, [fetchProgress, startedAt]);

  const fallbackSteps: AssistantTraceStep[] = isPublicSearch
    ? [
        {
          title: "解析公开检索意图",
          status: elapsedMs > 900 ? "done" : "in_progress",
        },
        {
          title: "检索公开网页来源并核验引用",
          status: elapsedMs > 900 ? "in_progress" : "pending",
        },
        {
          title: "整理来源摘要并生成回复",
          status: "pending",
        },
      ]
    : isTaskDispatch
      ? [
          {
            title: "核对目标执行环境与连接状态",
            status: elapsedMs > 800 ? "done" : "in_progress",
          },
          {
            title: "派发后台执行任务并登记回执",
            status: elapsedMs > 800 ? "in_progress" : "pending",
          },
        ]
      : [
          {
            title: hasAttachments
              ? "解析对话意图与上传附件素材"
              : "解析对话意图与工作台上下文",
            status: elapsedMs > 1000 ? "done" : "in_progress",
          },
          {
            title: hasAttachments
              ? "识别素材特征并匹配可用工具"
              : "核查业务工具与上下文数据",
            status:
              elapsedMs <= 1000
                ? "pending"
                : elapsedMs > 4500
                  ? "done"
                  : "in_progress",
          },
          {
            title: "模型推理并生成结构化回复",
            status: elapsedMs > 4500 ? "in_progress" : "pending",
          },
        ];

  const steps = remote?.steps?.length ? remote.steps : fallbackSteps;
  const displayElapsed = Math.max(elapsedMs, remote?.elapsedMs || 0);
  const focusText =
    remote?.focus ||
    steps.find((s) => s.status === "in_progress")?.title ||
    "正在推理并准备回复";

  return (
    <div className="assistant-trace-live" role="status" aria-live="polite">
      {!collapsed && (
        <TraceStepsCard steps={steps} reasoning={remote?.reasoning} />
      )}
      <button
        type="button"
        className="assistant-trace-toggle"
        aria-expanded={!collapsed}
        onClick={() => setCollapsed((prev) => !prev)}
      >
        <span className="assistant-trace-toggle-text">{focusText}</span>
        <span className="assistant-trace-toggle-meta">
          {formatTraceDuration(displayElapsed)}
          <RightOutlined
            className={`assistant-trace-arrow${!collapsed ? " is-open" : ""}`}
          />
        </span>
      </button>
      {remote?.streamedText && (
        <div className="assistant-stream-preview">
          <div className="assistant-message-text">
            <AssistantMarkdownText
              text={remote.streamedText}
              trailing={<span className="assistant-stream-cursor" aria-hidden />}
            />
          </div>
        </div>
      )}
    </div>
  );
}

/**
 * 已完成消息上方的可折叠推理与执行过程条（点击展开完整步骤清单与思考摘要）
 */
export function AssistantMessageTrace({
  trace,
}: {
  trace: AssistantExecutionTrace;
}) {
  const [open, setOpen] = useState(false);
  if (!trace.steps?.length) return null;

  return (
    <div className="assistant-trace-finished">
      {open && <TraceStepsCard steps={trace.steps} reasoning={trace.reasoning} />}
      <button
        type="button"
        className="assistant-trace-toggle"
        aria-expanded={open}
        onClick={() => setOpen((prev) => !prev)}
      >
        <span className="assistant-trace-toggle-text">{trace.summary}</span>
        <span className="assistant-trace-toggle-meta">
          {formatTraceDuration(trace.durationMs)}
          <RightOutlined
            className={`assistant-trace-arrow${open ? " is-open" : ""}`}
          />
        </span>
      </button>
    </div>
  );
}
