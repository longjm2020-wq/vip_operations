import { useEffect, useRef, useState } from "react";
import { Button, Input, InputNumber, Progress, Tag } from "antd";
import {
  CheckCircleFilled,
  CloseCircleFilled,
  LoadingOutlined,
  PlayCircleOutlined,
  ReloadOutlined,
  StepForwardOutlined,
  StopOutlined,
  ThunderboltOutlined,
} from "@ant-design/icons";
import {
  taskChannelLabel,
  type TaskPlanSource,
  type TaskRunView,
  type TaskStep,
} from "../../../packages/contracts/src/task-engine.js";
import type { Options } from "./assistant-work-mode.js";
import {
  cancelTaskEngineRun,
  confirmTaskEngineRun,
  executeTaskRunLoop,
  fetchTaskEngineRun,
  replanTaskEngineStep,
} from "./assistant-task-engine.js";
import "./assistant-task-card.css";

const sourceLabel: Record<TaskPlanSource, string> = {
  local_rule: "规则快速规划 · 零模型消耗",
  skill_reuse: "复用已验证技能",
  ai_planner: "AI 任务拆解规划",
};

const runStatusMeta: Record<
  TaskRunView["status"],
  { text: string; color: string }
> = {
  PLANNED: { text: "已规划", color: "default" },
  WAITING_CONFIRM: { text: "待确认执行", color: "processing" },
  RUNNING: { text: "后台并行执行中", color: "processing" },
  VERIFYING: { text: "结果核验中", color: "processing" },
  COMPLETED: { text: "全部核验交付", color: "success" },
  PARTIAL: { text: "部分完成 · 待处理", color: "warning" },
  FAILED: { text: "执行受阻", color: "error" },
  CANCELED: { text: "已停止", color: "default" },
};

const stepStatusText: Record<TaskStep["status"], string> = {
  PENDING: "等待前置步骤",
  READY: "就绪",
  RUNNING: "执行中",
  NEEDS_CONFIRM: "待确认",
  VERIFYING: "自动核验中",
  PASSED: "已核验",
  FAILED: "失败待处理",
  RETRYING: "自动重试中",
  SKIPPED: "已跳过",
  CANCELED: "已取消",
};

type StepDraftEdit = {
  folderName?: string;
  count?: number;
  skip?: boolean;
};

/** 统一任务进度卡：一张卡片覆盖目标拆解、参数微调、并行波次进度、异常恢复与结构化交付报告 */
export function AssistantTaskCard({
  runId,
  initialRun,
  workOpts,
  onRefreshDesktop,
}: {
  runId: string;
  initialRun?: TaskRunView;
  workOpts: Options;
  onRefreshDesktop?: () => void;
}) {
  const [run, setRun] = useState<TaskRunView | null>(initialRun ?? null);
  const [loading, setLoading] = useState(!initialRun);
  const [busy, setBusy] = useState(false);
  const [liveNote, setLiveNote] = useState("");
  const [error, setError] = useState("");
  const [edits, setEdits] = useState<Record<string, StepDraftEdit>>({});
  const aliveRef = useRef(true);
  const runningRef = useRef(false);

  useEffect(() => {
    aliveRef.current = true;
    if (!initialRun) {
      setLoading(true);
      fetchTaskEngineRun(runId)
        .then((data) => {
          if (aliveRef.current) setRun(data);
        })
        .catch((e) => {
          if (aliveRef.current) setError((e as Error).message);
        })
        .finally(() => {
          if (aliveRef.current) setLoading(false);
        });
    }
    return () => {
      aliveRef.current = false;
    };
  }, [runId, initialRun]);

  const driveExecution = async (nextRun: TaskRunView) => {
    if (runningRef.current) return;
    runningRef.current = true;
    setBusy(true);
    setError("");
    try {
      const finished = await executeTaskRunLoop(
        nextRun,
        workOpts,
        () => aliveRef.current && runningRef.current,
        (updated) => {
          if (aliveRef.current) setRun(updated);
        },
        (note) => {
          if (aliveRef.current) setLiveNote(note);
        },
      );
      if (aliveRef.current) {
        setRun(finished);
        onRefreshDesktop?.();
      }
    } catch (e) {
      if (aliveRef.current) setError((e as Error).message);
    } finally {
      runningRef.current = false;
      if (aliveRef.current) {
        setBusy(false);
        setLiveNote("");
      }
    }
  };

  const handleConfirm = async () => {
    if (!run || busy) return;
    setBusy(true);
    setError("");
    try {
      const stepOverrides = Object.entries(edits).map(([stepId, patch]) => ({
        stepId,
        ...patch,
      }));
      const confirmed = await confirmTaskEngineRun(run.id, {
        version: run.version,
        ...(stepOverrides.length ? { stepOverrides } : {}),
      });
      if (!aliveRef.current) return;
      setRun(confirmed);
      setBusy(false);
      await driveExecution(confirmed);
    } catch (e) {
      if (aliveRef.current) {
        setError((e as Error).message);
        setBusy(false);
      }
    }
  };

  const handleStepAction = async (
    stepId: string,
    action: "retry" | "skip" | "replan",
  ) => {
    if (!run || busy) return;
    setBusy(true);
    setError("");
    try {
      const updated = await replanTaskEngineStep(run.id, stepId, { action });
      if (!aliveRef.current) return;
      setRun(updated);
      setBusy(false);
      if (updated.readyStepIds.length > 0) {
        await driveExecution(updated);
      }
    } catch (e) {
      if (aliveRef.current) {
        setError((e as Error).message);
        setBusy(false);
      }
    }
  };

  const handleCancel = async () => {
    if (!run) return;
    runningRef.current = false;
    setBusy(true);
    setError("");
    try {
      const canceled = await cancelTaskEngineRun(run.id);
      if (aliveRef.current) setRun(canceled);
    } catch (e) {
      if (aliveRef.current) setError((e as Error).message);
    } finally {
      if (aliveRef.current) {
        setBusy(false);
        setLiveNote("");
      }
    }
  };

  if (loading) {
    return (
      <div className="ute-card ute-loading" role="status">
        <LoadingOutlined /> 正在加载任务执行计划…
      </div>
    );
  }
  if (!run) {
    return (
      <div className="ute-card ute-error">
        {error || "未能读取任务记录。"}
      </div>
    );
  }

  const passedCount = run.steps.filter((s) => s.status === "PASSED").length;
  const skippedCount = run.steps.filter((s) => s.status === "SKIPPED").length;
  const percent = run.steps.length
    ? Math.round(((passedCount + skippedCount) / run.steps.length) * 100)
    : 0;
  const statusMeta = runStatusMeta[run.status];
  const stepMap = new Map(run.steps.map((s) => [s.stepId, s]));
  const editableBeforeConfirm = run.status === "WAITING_CONFIRM";
  const hasInvalidFileDraft =
    editableBeforeConfirm &&
    run.steps.some((step) => {
      if (step.tool !== "desktop.file_plan") return false;
      const edit = edits[step.stepId] ?? {};
      if (edit.skip) return false;
      const name = (edit.folderName ?? step.params.folderName ?? "").trim();
      return step.params.fileKind !== "texts" && !name;
    });

  const displayStepTitle = (step: TaskStep, edit: StepDraftEdit) => {
    if (!editableBeforeConfirm || step.tool !== "desktop.file_plan") {
      return step.title;
    }
    const name = (edit.folderName ?? step.params.folderName ?? "").trim();
    const count = edit.count ?? step.params.count ?? 1;
    const kind = step.params.fileKind ?? (count > 1 ? "folders" : "folder");
    if (kind === "texts") {
      return name
        ? `桌面「${name}」后台建 ${count} 个空白文本`
        : `桌面后台创建 ${count} 个空白文本`;
    }
    if (kind === "folders") {
      return `桌面后台建「${name || "请填写目录名"}」及 ${count} 个子目录`;
    }
    return `桌面后台建文件夹「${name || "请填写目录名"}」`;
  };

  const displayVerifyText = (step: TaskStep, edit: StepDraftEdit) => {
    if (!editableBeforeConfirm || step.tool !== "desktop.file_plan") {
      return step.verification.description;
    }
    const count = edit.count ?? step.params.count ?? 1;
    return `本机落盘核验 ${count} 项，不覆盖已有文件`;
  };

  const displayStepState = (step: TaskStep, isSkippedEdit: boolean) => {
    if (editableBeforeConfirm) {
      if (isSkippedEdit) return "本次跳过";
      return step.dependsOn.length === 0 ? "待确认启动" : "等待前序阶段";
    }
    return stepStatusText[step.status];
  };

  return (
    <section className="ute-card" aria-label="小序通用任务进度卡">
      <header className="ute-header">
        <div className="ute-title-row">
          <strong className="ute-title">{run.title}</strong>
          <Tag color={statusMeta.color}>{statusMeta.text}</Tag>
        </div>
        <div className="ute-meta-row">
          <span className="ute-source-badge">
            <ThunderboltOutlined /> {sourceLabel[run.source]}
          </span>
          <span className="ute-step-counter">
            已核验 {passedCount} / {run.steps.length} 步
          </span>
        </div>
        <Progress
          percent={percent}
          size="small"
          showInfo={false}
          status={
            run.status === "FAILED"
              ? "exception"
              : run.status === "COMPLETED"
                ? "success"
                : "active"
          }
        />
        {liveNote && (
          <div className="ute-live-note" role="status">
            <LoadingOutlined /> {liveNote}
          </div>
        )}
        {error && <div className="ute-inline-error">{error}</div>}
      </header>

      <div className="ute-waves">
        {run.waves.map((wave, waveIndex) => (
          <div className="ute-wave" key={wave.join("-")}>
            <div className="ute-wave-label">
              第 {waveIndex + 1} 阶段
              {wave.length > 1 ? ` · 可并行 ${wave.length} 步` : ""}
            </div>
            <div className="ute-step-list">
              {wave.map((stepId) => {
                const step = stepMap.get(stepId);
                if (!step) return null;
                const edit = edits[step.stepId] ?? {};
                const isSkippedEdit = Boolean(edit.skip);
                return (
                  <div
                    key={step.stepId}
                    className={`ute-step ute-step-${step.status.toLowerCase()}${
                      isSkippedEdit ? " ute-step-preview-skip" : ""
                    }`}
                  >
                    <div className="ute-step-top">
                      <span className="ute-step-icon">
                        {step.status === "PASSED" ? (
                          <CheckCircleFilled className="ute-icon-pass" />
                        ) : step.status === "FAILED" ? (
                          <CloseCircleFilled className="ute-icon-fail" />
                        ) : step.status === "RUNNING" ||
                          step.status === "RETRYING" ||
                          step.status === "VERIFYING" ? (
                          <LoadingOutlined className="ute-icon-run" />
                        ) : (
                          <span className="ute-dot" />
                        )}
                      </span>
                      <span className="ute-step-title">
                        {displayStepTitle(step, edit)}
                      </span>
                      <span className="ute-channel-pill">
                        {taskChannelLabel[step.channel]}
                      </span>
                      <span className="ute-step-state">
                        {displayStepState(step, isSkippedEdit)}
                      </span>
                    </div>

                    <div className="ute-step-verify">
                      验收标准：{displayVerifyText(step, edit)}
                    </div>

                    {editableBeforeConfirm &&
                      step.tool === "desktop.file_plan" &&
                      !isSkippedEdit && (
                        <div className="ute-inline-edit">
                          <label>
                            <span>目录名</span>
                            <Input
                              className="ute-inline-name-input"
                              size="small"
                              maxLength={100}
                              placeholder="例如 春装"
                              value={edit.folderName ?? step.params.folderName ?? ""}
                              onChange={(e) =>
                                setEdits((prev) => ({
                                  ...prev,
                                  [step.stepId]: {
                                    ...prev[step.stepId],
                                    folderName: e.target.value,
                                  },
                                }))
                              }
                            />
                          </label>
                          {step.params.fileKind !== "folder" && (
                            <label>
                              <span>数量</span>
                              <InputNumber
                                className="ute-inline-count-input"
                                size="small"
                                min={1}
                                max={100}
                                value={edit.count ?? step.params.count ?? 1}
                                onChange={(val) =>
                                  setEdits((prev) => ({
                                    ...prev,
                                    [step.stepId]: {
                                      ...prev[step.stepId],
                                      count: val ?? 1,
                                    },
                                  }))
                                }
                              />
                            </label>
                          )}
                        </div>
                      )}

                    {editableBeforeConfirm && step.tool !== "assistant.synthesize" && (
                      <div className="ute-step-pre-actions">
                        <Button
                          type="link"
                          size="small"
                          onClick={() =>
                            setEdits((prev) => ({
                              ...prev,
                              [step.stepId]: {
                                ...prev[step.stepId],
                                skip: !isSkippedEdit,
                              },
                            }))
                          }
                        >
                          {isSkippedEdit ? "恢复执行此步" : "本次跳过此步"}
                        </Button>
                      </div>
                    )}

                    {step.verificationResult && (
                      <div
                        className={`ute-receipt ${
                          step.verificationResult.passed
                            ? "ute-receipt-pass"
                            : "ute-receipt-fail"
                        }`}
                      >
                        <div>{step.verificationResult.summary}</div>
                        {step.verificationResult.details.length > 0 && (
                          <div className="ute-receipt-details">
                            {step.verificationResult.details.join(" · ")}
                          </div>
                        )}
                      </div>
                    )}

                    {step.errorMessage && (
                      <div className="ute-step-error">
                        原因：{step.errorMessage}
                      </div>
                    )}
                    {step.recoveryHint && step.status !== "PASSED" && (
                      <div className="ute-recovery-hint">{step.recoveryHint}</div>
                    )}

                    {step.status === "FAILED" && !busy && (
                      <div className="ute-step-actions">
                        <Button
                          size="small"
                          icon={<ReloadOutlined />}
                          onClick={() => void handleStepAction(step.stepId, "retry")}
                        >
                          重试该步
                        </Button>
                        <Button
                          size="small"
                          onClick={() => void handleStepAction(step.stepId, "replan")}
                        >
                          重新规划策略
                        </Button>
                        <Button
                          size="small"
                          icon={<StepForwardOutlined />}
                          onClick={() => void handleStepAction(step.stepId, "skip")}
                        >
                          跳过继续
                        </Button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        ))}
      </div>

      {run.deliveryReport && (
        <div className="ute-delivery">
          <div className="ute-delivery-head">
            <strong>交付报告 · {run.deliveryReport.headline}</strong>
            {run.deliveryReport.skillSaved && (
              <Tag color="cyan">
                已沉淀为可复用技能
              </Tag>
            )}
          </div>
          {run.deliveryReport.verifiedHighlights.length > 0 && (
            <ul className="ute-delivery-list">
              {run.deliveryReport.verifiedHighlights.map((line, i) => (
                <li key={i}>{line}</li>
              ))}
            </ul>
          )}
          {run.deliveryReport.warnings.length > 0 && (
            <div className="ute-delivery-warnings">
              {run.deliveryReport.warnings.map((w, i) => (
                <div key={i}>{w}</div>
              ))}
            </div>
          )}
        </div>
      )}

      <footer className="ute-footer">
        {run.status === "WAITING_CONFIRM" && (
          <>
            <Button
              type="primary"
              size="small"
              icon={<PlayCircleOutlined />}
              loading={busy}
              disabled={hasInvalidFileDraft}
              onClick={() => void handleConfirm()}
            >
              确认并后台执行
            </Button>
            <Button
              size="small"
              disabled={busy}
              onClick={() => void handleCancel()}
            >
              取消
            </Button>
            <span className="ute-footer-note">
              优先走本机代码与后台通道，独立桌面失败不会接管主桌面。
            </span>
          </>
        )}
        {(run.status === "RUNNING" || run.status === "VERIFYING") && (
          <Button
            size="small"
            danger
            icon={<StopOutlined />}
            onClick={() => void handleCancel()}
          >
            停止任务（保留已完成成果）
          </Button>
        )}
      </footer>
    </section>
  );
}
