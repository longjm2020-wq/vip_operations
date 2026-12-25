import { useRef, useState } from "react";
import { Alert, Button, Input, Space, Tag } from "antd";
import { PauseOutlined, StopOutlined } from "@ant-design/icons";
import {
  desktopExecutionModeLabels,
  desktopExecutionModes,
  desktopMissingAttachmentDirectory,
  desktopStatusLabels,
  type DesktopDevice,
  type DesktopExecutionMode,
  type DesktopTask,
} from "../../../packages/contracts/src/assistant-desktop";
import { desktopExplorerIntent } from "../../../packages/contracts/src/assistant-execution";
import { desktopEntryIntent, desktopFolderAttachmentTargetPolicy } from "../../../packages/contracts/src/desktop-folder-creation";
import { api } from "./api";
import { canUseSkydiveHud, showSkydiveHud } from "./desktop-client";
import { desktopReceiverProblem } from "./desktop-setup";

export const isActiveDesktopTask = (task: DesktopTask) =>
  ["WAITING", "RUNNING", "PAUSED", "NEEDS_USER"].includes(task.status);

export const isRunningDesktopTask = (task: DesktopTask) =>
  ["WAITING", "RUNNING"].includes(task.status);

const backgroundTaskLabels: Partial<Record<NonNullable<DesktopTask["nativeAction"]>, string>> = {
  copy_folder_attachment: "后台分发附件",
  copy_folder_attachments: "后台分发附件",
  create_folders_with_attachments: "后台建目录并分发附件",
  create_desktop_entries: "后台创建并核验文件",
  create_desktop_folders: "后台批量建文件夹",
  create_folder_notes: "后台批量建文本",
  create_folders_with_notes: "后台批量建目录和文本",
};

const folderStepLabels: Record<NonNullable<DesktopTask["folderSteps"]>[number], string> = {
  copy_attachment: "按附件原名复制到每个指定子目录",
  copy_attachments: "将每个附件按原名复制到每个指定子目录",
  ensure_desktop_entries: "按清单补齐桌面文件夹或文本文件，保留已有内容",
  ensure_directories: "按名称清单补齐父目录和子目录",
  ensure_same_name_text: "在每个子目录中补齐同名 .txt 文件",
  verify: "核对清单中的所有目标并返回结果",
};

type StepReceipt = NonNullable<DesktopTask["recentSteps"]>[number];
const actionLabels: Record<StepReceipt["action"], string> = {
  locate_wecom: "定位企业微信",
  file_copy: "后台复制文件",
  copy_attachment: "复制并核验附件",
  copy_attachments: "复制并核验各目录中的全部附件",
  create_desktop_entries: "后台创建并核验桌面文件",
  create_folders: "批量创建文件夹",
  create_notes: "核对同名文本文件",
  create_folders_and_notes: "创建并核验目录和同名文本",
  click: "点击",
  click_element: "精准点击控件",
  scroll: "滚动",
  type: "输入文字",
  type_element: "控件精准写入",
  key: "按键",
  switch_window: "切换窗口",
  launch_app: "启动应用",
  wait: "等待",
  guide_highlight: "屏幕画圈引导",
  batch: "多步连续动作",
  media_control: "系统媒体控制",
};
const resultLabels: Record<StepReceipt["result"], string> = {
  ok: "已执行",
  blocked: "未执行",
  uncertain: "未确认",
};

function receiptAction(receipt: StepReceipt) {
  if (receipt.action === "key" && receipt.fileShortcut === "copy") return "复制文件";
  if (receipt.action === "key" && receipt.fileShortcut === "paste") return "粘贴文件";
  return actionLabels[receipt.action];
}

function receiptResult(receipt: StepReceipt) {
  if (receipt.action === "key" && receipt.fileShortcut === "paste" && receipt.verifiedAfterPaste)
    return "事后已核验";
  if (["file_copy", "copy_attachment", "copy_attachments", "create_desktop_entries", "create_folders", "create_notes", "create_folders_and_notes"].includes(receipt.action) && receipt.result === "ok") return "已核验";
  return resultLabels[receipt.result];
}

function missingAttachmentDirectory(task: DesktopTask) {
  if (task.status === "NEEDS_USER" && (task.nativeAction === "copy_folder_attachment" || task.nativeAction === "copy_folder_attachments"))
    return desktopMissingAttachmentDirectory(task.stage, task.folderCreation);
}

function handoffHint(task: DesktopTask, device?: DesktopDevice, missingDirectory?: string) {
  if (task.status !== "NEEDS_USER" && task.status !== "PAUSED") return;
  if (missingDirectory) {
    if (desktopFolderAttachmentTargetPolicy(task.instruction) === "create-missing")
      return "在 Windows 小序 1.2.20 或更高版本点击「继续当前任务」，会自动补齐清单中缺少的目录，使用原附件继续分发。";
    return "这条指令限制了可用目录。请核对并备齐原清单中的目录，再点击「继续当前任务」，已提交的附件会继续使用。";
  }
  if (task.folderAttachment || task.folderAttachments?.length)
    return "请按任务提示核对目标目录和同名文件，再继续补齐附件。";
  if (task.nativeAction === "create_desktop_entries")
    return "请核对桌面上的目录和同名文件，继续时只补齐缺失项。";
  if (task.nativeAction === "create_folders_with_notes")
    return "请核对任务提示中的目录或文件，处理后继续，客户端会补齐缺少的目录和同名文本。";
  if (task.nativeAction === "create_folder_notes")
    return "请在执行电脑核对提示中的目录或文件，处理后可继续补齐缺少的同名文本。";
  if (task.nativeAction === "create_desktop_folders")
    return "请在执行电脑的桌面核对目标文件夹，处理任务提示后可继续，已有的普通目录会再次核验。";
  if (task.nativeAction === "copy_finder_files")
    return "请在 Mac 核对源文件和目标文件夹，确认 Finder 助手正在接单，再点「继续当前任务」。";
  if (!task.nativeAction && !task.localBrowser && !task.previousTaskId && !task.fileCopyMode) {
    const entries = desktopEntryIntent(task.instruction);
    if (entries && entries !== "invalid") {
      const { parentName, textFileNames } = entries.plan;
      const target = parentName ? "桌面 / " + parentName : "桌面";
      return "请核对目标「" + target + "」。点击「继续当前任务」后，原电脑将在后台核验" +
        (textFileNames.length ? textFileNames.length + " 个文本文件" : "文件夹") +
        "，只补齐缺失项，无需截屏。";
    }
  }
  if (task.stage.includes("遮挡") || task.stage.includes("弹出菜单已变化")) {
    if (
      !task.localBrowser &&
      !task.previousTaskId &&
      desktopExplorerIntent(task.instruction)
    ) {
      const resume =
        device?.crossWindowAuthorized === undefined
          ? "按提示继续原任务"
          : device.crossWindowAuthorized
            ? "点击「从此窗口继续」"
            : "点击「允许本次任务」";
      return `在目标电脑的文件资源管理器打开「桌面」，核对已有的文件夹和文件，打开要继续操作的目录。移开遮挡窗口，在本机「电脑任务 → 高级设置」选择这个资源管理器窗口，${resume}。`;
    }
    const target = task.window ? `「${task.window}」` : "原操作窗口";
    const next = task.stage.includes("遮挡") ? "移开遮挡窗口" : "核对当前菜单";
    return `在目标电脑切回${target}，${next}后点击「继续当前任务」。`;
  }
  return "处理暂停原因后，点击「继续当前任务」。发送新的电脑指令会替代原任务。";
}

export function AssistantDesktopTaskCard({
  task,
  device,
  localDeviceId,
  refresh,
  compact = false,
}: {
  task: DesktopTask;
  device?: DesktopDevice;
  localDeviceId?: string;
  refresh: () => Promise<unknown>;
  compact?: boolean;
}) {
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [steerText, setSteerText] = useState("");
  const pending = useRef(false);
  const active = isActiveDesktopTask(task);
  const latestStep = task.recentSteps?.at(-1);
  const receiverProblem = device ? desktopReceiverProblem(device) : "";
  const taskLabel = task.localBrowser ? "本地浏览器任务" : "电脑任务";
  const backgroundLabel = task.fileCopyMode === "background" ? "后台文件复制" :
    task.nativeAction && backgroundTaskLabels[task.nativeAction];
  const attachments = task.folderAttachments ?? (task.folderAttachment ? [task.folderAttachment] : []);
  const folderCount = task.folderCreation?.folderNames.length ?? 0;
  const awaitingVerification = task.status === "NEEDS_USER" && task.fileCopyProgress === "awaiting_verification";
  const canResume = !awaitingVerification && (task.status === "PAUSED" || task.status === "NEEDS_USER");
  const retrying = task.status === "WAITING" && task.fileCopyProgress === "retrying";
  const verified = task.status === "DONE" && (task.fileCopyProgress === "verified" ||
    (task.fileCopyMode === "background" && task.recentSteps?.some(receipt => receipt.action === "file_copy" && receipt.result === "ok")));
  const statusLabel = awaitingVerification ? "等待自动核验" : retrying ? "等待自动重试" :
    verified ? "复制已核验" : desktopStatusLabels[task.status];
  const missingDirectory = missingAttachmentDirectory(task);
  const hint = awaitingVerification ? undefined : handoffHint(task, device, missingDirectory);
  const control = async (action: "pause" | "resume" | "stop") => {
    if (pending.current) return;
    pending.current = true;
    setBusy(action);
    setError("");
    try {
      await api(
        `/my-workspace/assistant/desktop/tasks/${task.id}/control`,
        "POST",
        { action },
      );
      await refresh();
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      pending.current = false;
      setBusy("");
    }
  };
  const submitSteer = async () => {
    const trimmed = steerText.trim();
    if (!trimmed || pending.current) return;
    pending.current = true;
    setBusy("steer");
    setError("");
    try {
      await api(`/my-workspace/assistant/desktop/tasks/${task.id}/control`, "POST", {
        action: "steer",
        note: trimmed,
        source: "web",
      });
      setSteerText("");
      await refresh();
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      pending.current = false;
      setBusy("");
    }
  };
  const switchMode = async (executionMode: DesktopExecutionMode) => {
    if (pending.current || task.executionMode === executionMode) return;
    pending.current = true;
    setBusy("mode");
    setError("");
    try {
      await api(`/my-workspace/assistant/desktop/tasks/${task.id}/control`, "POST", {
        action: "set_mode",
        executionMode,
      });
      await refresh();
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      pending.current = false;
      setBusy("");
    }
  };
  const recentSteers = task.copilotSummary?.steerNotes?.slice(-3) ?? [];
  return (
    <section
      className={`assistant-desktop-item assistant-desktop-task${compact ? " assistant-desktop-task-compact" : ""}`}
      aria-label={`${taskLabel}：${task.instruction}`}
      data-desktop-task-id={task.id}
    >
      <div className="assistant-desktop-task-heading">
        <Tag
          color={
            task.status === "RUNNING" || awaitingVerification || retrying
              ? "processing"
              : ["PAUSED", "NEEDS_USER"].includes(task.status)
                ? "warning"
                : task.status === "DONE"
                  ? "success"
                  : undefined
          }
        >
          {statusLabel}
        </Tag>
        {task.executionMode && task.executionMode !== "drive" && (
          <Tag
            color={
              task.executionMode === "guide"
                ? "green"
                : task.executionMode === "dry_run"
                  ? "gold"
                  : "cyan"
            }
          >
            {desktopExecutionModeLabels[task.executionMode]}
          </Tag>
        )}
        {Number(task.copilotSummary?.injectionBlockedCount || 0) > 0 && (
          <Tag color="volcano">
            已拦截 {task.copilotSummary?.injectionBlockedCount} 处屏幕注入风险
          </Tag>
        )}
        <strong>{task.instruction}</strong>
      </div>
      {task.copilotSummary?.lastGuide?.label && (
        <div
          style={{
            marginTop: 6,
            padding: "6px 10px",
            borderRadius: 6,
            background: "rgba(16, 185, 129, 0.1)",
            border: "1px solid rgba(16, 185, 129, 0.3)",
            fontSize: 12,
          }}
        >
          <strong>屏幕引导：</strong>
          {task.copilotSummary.lastGuide.label}
          {task.copilotSummary.lastGuide.stepHint
            ? ` · ${task.copilotSummary.lastGuide.stepHint}`
            : ""}
        </div>
      )}
      {attachments.length > 0 && (
        <div className="assistant-desktop-attachments">
          <p>{attachments.map(file => file.name).join("、")}</p>
          {folderCount > 0 && <p>{attachments.length} 个附件 × {folderCount} 个子目录，共 {attachments.length * folderCount} 份</p>}
        </div>
      )}
      <p role="status">{awaitingVerification
        ? "请保持所选电脑的最新版桌面端连接。接单后会自动检查目标文件，无需再次粘贴。"
        : missingDirectory ? `找不到目标目录「${missingDirectory}」。` : task.stage}</p>
      <div className="assistant-desktop-task-meta">
        {task.localBrowser && "本地浏览器 · "}
        {backgroundLabel && `${backgroundLabel} · `}
        {task.deviceName || device?.name || "所选电脑"}
        {task.nativeAction !== "create_desktop_entries" && ` · 步骤回执 ${task.step} 次`}
        {task.nativeAction !== "create_desktop_entries" && typeof task.confirmedSteps === "number" &&
          ` · 已确认执行 ${task.confirmedSteps} 步`}
        {!backgroundLabel && (task.window ? ` · ${task.window}` : " · 暂无窗口记录")}
        <time dateTime={task.updatedAt}>
          更新于 {new Date(task.updatedAt).toLocaleTimeString("zh-CN")}
        </time>
      </div>
      {!!task.folderSteps?.length && (
        <details className="assistant-desktop-plan">
          <summary>后台执行计划</summary>
          <ol>{task.folderSteps.map(step => <li key={step}>{folderStepLabels[step]}</li>)}</ol>
        </details>
      )}
      {task.status === "RUNNING" && latestStep && (
        <div className="assistant-desktop-latest-step">
          <span className="assistant-desktop-latest-step-dot" data-result={latestStep.result} />
          <span>第 {latestStep.step} 步 · {receiptAction(latestStep)} · {receiptResult(latestStep)}</span>
        </div>
      )}
      {!!task.recentSteps?.length && (
        <details className="assistant-desktop-receipts">
          <summary>最近步骤回执</summary>
          <ol aria-label="最近步骤回执">
            {task.recentSteps.map((receipt) => (
              <li key={receipt.step}>
                <span>第 {receipt.step} 步</span>
                <span>{receiptAction(receipt)}</span>
                <span>{receiptResult(receipt)}</span>
              </li>
            ))}
          </ol>
        </details>
      )}
      {hint && <p className="assistant-desktop-task-hint">{hint}</p>}
      {active &&
        device?.purpose === "dedicated" &&
        task.deviceId !== localDeviceId && (
          <p className="assistant-desktop-task-hint">
            手动接管请到所选电脑上操作。这里显示任务进度，不提供实时画面。
          </p>
        )}
      {(task.status === "WAITING" || awaitingVerification) && receiverProblem && (
        <p className="assistant-desktop-task-hint">{receiverProblem}</p>
      )}
      {task.status === "WAITING" &&
        !backgroundLabel &&
        !receiverProblem &&
        device &&
        !device.crossWindowAuthorized && (
          <p className="assistant-desktop-task-hint">
            请在该电脑的「电脑任务」选择窗口并允许本次任务。
          </p>
        )}
      {active && !backgroundLabel && !task.nativeAction && (
        <div style={{ marginTop: 8, display: "flex", flexDirection: "column", gap: 6 }}>
          <Space size={4} wrap>
            {desktopExecutionModes.map((mode) => (
              <Button
                key={mode}
                size="small"
                type={(task.executionMode || "drive") === mode ? "primary" : "default"}
                disabled={!!busy}
                onClick={() => void switchMode(mode)}
              >
                {desktopExecutionModeLabels[mode]}
              </Button>
            ))}
            {canUseSkydiveHud() && (
              <Button
                size="small"
                type="link"
                onClick={() => {
                  try {
                    void showSkydiveHud().catch((e: Error) => setError(e.message));
                  } catch (e) {
                    setError((e as Error).message);
                  }
                }}
              >
                唤出悬浮条
              </Button>
            )}
          </Space>
          {recentSteers.length > 0 && (
            <Space size={4} wrap>
              {recentSteers.map((note) => (
                <Tag key={`${note.at}-${note.text.slice(0, 8)}`} color="blue" style={{ marginInlineEnd: 0 }}>
                  已纠偏：{note.text.length > 18 ? `${note.text.slice(0, 18)}…` : note.text}
                </Tag>
              ))}
            </Space>
          )}
          <Space.Compact size="small" style={{ width: "100%" }}>
            <Input
              placeholder="随时插话纠偏（Enter 立即转向）"
              value={steerText}
              disabled={!!busy}
              onChange={(e) => setSteerText(e.target.value)}
              onPressEnter={() => void submitSteer()}
            />
            <Button
              type="primary"
              loading={busy === "steer"}
              disabled={!!busy || !steerText.trim()}
              onClick={() => void submitSteer()}
            >
              纠偏
            </Button>
          </Space.Compact>
        </div>
      )}
      {active && (
        <Space wrap className="assistant-desktop-task-actions">
          {canResume && (
            <Button
              type="primary"
              size="small"
              loading={busy === "resume"}
              disabled={!!busy}
              onClick={() => void control("resume")}
            >
              继续当前任务
            </Button>
          )}
          {(task.status === "RUNNING" || awaitingVerification || retrying) && (
            <Button
              size="small"
              icon={<PauseOutlined aria-hidden />}
              loading={busy === "pause"}
              disabled={!!busy}
              onClick={() => void control("pause")}
            >
              暂停任务
            </Button>
          )}
          <Button
            size="small"
            icon={<StopOutlined aria-hidden />}
            loading={busy === "stop"}
            disabled={!!busy}
            onClick={() => void control("stop")}
          >
            停止任务
          </Button>
        </Space>
      )}
      {error && <Alert type="error" showIcon title={error} />}
    </section>
  );
}
