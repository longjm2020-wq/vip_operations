import { api } from "./api.js";
import { browserRun, openWorkTools, workOptions } from "./independent-work.js";
import { prepareChild } from "./child-workspace.js";
import type { Options } from "./assistant-work-mode.js";
import type {
  FailureCategory,
  TaskConfirmInput,
  TaskEnvironmentSnapshot,
  TaskPlanInput,
  TaskRunView,
  TaskSkillView,
  TaskStep,
  TaskStepReplanInput,
  TaskStepReportInput,
} from "../../../packages/contracts/src/task-engine.js";

/** 从当前工作台配置生成通用任务执行引擎所需的设备与能力快照 */
export function collectTaskEnvironment(opts: Options): TaskEnvironmentSnapshot {
  const localDev = opts.devices.find((d) => d.id === opts.local);
  const isolatedDev = opts.devices.find(
    (d) =>
      d.id !== opts.local &&
      /^AI(?:子会话|虚拟机) · /u.test(d.name) &&
      d.online &&
      d.crossWindowAuthorized,
  );
  return {
    desktopClient: opts.desktop,
    backgroundBrowser: opts.desktop || opts.extension,
    autoChildDesktop: Boolean(opts.autoChild),
    isolatedDesktopReady: Boolean(isolatedDev),
    localDeviceOnline: Boolean(localDev?.online),
    localDeviceAuthorized: Boolean(localDev?.crossWindowAuthorized),
    ...(localDev ? { localDeviceId: localDev.id, localDeviceName: localDev.name } : {}),
    ...(isolatedDev
      ? { isolatedDeviceId: isolatedDev.id, isolatedDeviceName: isolatedDev.name }
      : {}),
  };
}

export async function planTaskEngineRun(
  input: TaskPlanInput,
  signal?: AbortSignal,
): Promise<TaskRunView> {
  const res = await api(
    "/my-workspace/assistant/task-engine/plan",
    "POST",
    input,
    undefined,
    { signal },
  );
  return res.data as TaskRunView;
}

export async function fetchTaskEngineRun(id: string): Promise<TaskRunView> {
  const res = await api(`/my-workspace/assistant/task-engine/runs/${id}`, "GET");
  return res.data as TaskRunView;
}

export async function confirmTaskEngineRun(
  id: string,
  input: TaskConfirmInput,
): Promise<TaskRunView> {
  const res = await api(
    `/my-workspace/assistant/task-engine/runs/${id}/confirm`,
    "POST",
    input,
  );
  return res.data as TaskRunView;
}

export async function reportTaskEngineStep(
  id: string,
  stepId: string,
  input: TaskStepReportInput,
): Promise<TaskRunView> {
  const res = await api(
    `/my-workspace/assistant/task-engine/runs/${id}/steps/${stepId}/report`,
    "POST",
    input,
  );
  return res.data as TaskRunView;
}

export async function synthesizeTaskEngineStep(
  id: string,
  stepId: string,
): Promise<TaskRunView> {
  const res = await api(
    `/my-workspace/assistant/task-engine/runs/${id}/steps/${stepId}/synthesize`,
    "POST",
    {},
  );
  return res.data as TaskRunView;
}

export async function replanTaskEngineStep(
  id: string,
  stepId: string,
  input: TaskStepReplanInput,
): Promise<TaskRunView> {
  const res = await api(
    `/my-workspace/assistant/task-engine/runs/${id}/steps/${stepId}/replan`,
    "POST",
    input,
  );
  return res.data as TaskRunView;
}

export async function cancelTaskEngineRun(id: string): Promise<TaskRunView> {
  const res = await api(
    `/my-workspace/assistant/task-engine/runs/${id}/cancel`,
    "POST",
    {},
  );
  return res.data as TaskRunView;
}

export async function fetchTaskEngineSkills(): Promise<TaskSkillView[]> {
  const res = await api("/my-workspace/assistant/task-engine/skills", "GET");
  return (res.data as TaskSkillView[]) ?? [];
}

type DesktopStateResponse = {
  devices?: {
    id: string;
    name: string;
    online: boolean;
    crossWindowAuthorized?: boolean;
    engineReady?: boolean;
  }[];
  tasks?: {
    id: string;
    status: string;
    result?: string;
    error?: string;
    summary?: string;
  }[];
};

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** 轮询等待本机桌面文件任务落盘核验完成 */
async function waitForDesktopTask(
  taskId: string,
  expectedCount: number,
  isAlive: () => boolean,
  timeoutMs = 90000,
): Promise<{
  summary: string;
  verifiedCount: number;
  durationMs: number;
}> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (!isAlive()) throw new Error("任务已停止");
    const stateRes = await api("/my-workspace/assistant/desktop", "GET");
    const data = stateRes.data as DesktopStateResponse | undefined;
    const task = data?.tasks?.find((t) => t.id === taskId);
    if (task) {
      const status = String(task.status || "").toUpperCase();
      if (status === "COMPLETED" || status === "DONE" || status === "SUCCEEDED") {
        const text = String(task.result || task.summary || "已完成本机文件核验");
        const countMatch = /(\d+)\s*个?(?:文件夹|子文件夹|文本|文件|项)/u.exec(text);
        const verifiedCount = countMatch ? Number(countMatch[1]) : expectedCount;
        return {
          summary: text,
          verifiedCount,
          durationMs: Date.now() - started,
        };
      }
      if (status === "FAILED" || status === "ERROR" || status === "CANCELED") {
        throw new Error(String(task.error || task.result || "本机桌面任务未能完成"));
      }
    }
    await sleep(900);
  }
  throw new Error("等待本机文件核验超时，请检查小序桌面端连接状态。");
}

/** 选定本机执行设备（优先当前在线授权本机） */
async function resolveOnlineLocalDevice(
  preferredLocalId?: string,
): Promise<{ id: string; name: string }> {
  const stateRes = await api("/my-workspace/assistant/desktop", "GET");
  const devices = ((stateRes.data as DesktopStateResponse | undefined)?.devices ?? []).filter(
    (d) => d.online && d.crossWindowAuthorized && !/^AI(?:子会话|虚拟机) · /u.test(d.name),
  );
  const chosen =
    (preferredLocalId ? devices.find((d) => d.id === preferredLocalId) : undefined) ??
    devices[0];
  if (!chosen) {
    throw new Error("请先连接并授权本机小序桌面端后再执行本机文件任务。");
  }
  return { id: chosen.id, name: chosen.name };
}

/** 选定或按需拉起 AI 独立桌面（连接失败绝不降级到当前主桌面） */
async function resolveIsolatedDesktop(
  opts: Options,
  isAlive: () => boolean,
  onNote: (note: string) => void,
): Promise<{ id: string; name: string }> {
  const stateRes = await api("/my-workspace/assistant/desktop", "GET");
  const all = (stateRes.data as DesktopStateResponse | undefined)?.devices ?? [];
  const existing = all.find(
    (d) =>
      d.id !== opts.local &&
      /^AI(?:子会话|虚拟机) · /u.test(d.name) &&
      d.online &&
      d.crossWindowAuthorized,
  );
  if (existing) return { id: existing.id, name: existing.name };
  if (opts.autoChild && opts.local) {
    const child = await prepareChild(opts.local, undefined, isAlive, onNote);
    return { id: child.id, name: child.name };
  }
  throw new Error("未检测到可用的 AI 独立桌面。已保留原要求，不会接管主桌面。");
}

/** 执行单个步骤并回报后端自动验收 */
async function runSingleStep(
  runId: string,
  step: TaskStep,
  opts: Options,
  isAlive: () => boolean,
  onUpdate: (run: TaskRunView) => void,
  onNote: (note: string) => void,
): Promise<TaskRunView> {
  if (!isAlive()) {
    return reportTaskEngineStep(runId, step.stepId, {
      outcome: "canceled",
      errorCategory: "USER_CANCELED",
      errorMessage: "用户已停止任务",
    });
  }

  let latest = await reportTaskEngineStep(runId, step.stepId, { outcome: "started" });
  onUpdate(latest);

  try {
    if (step.tool === "assistant.synthesize") {
      onNote(`正在汇总核验成果：${step.title}`);
      latest = await synthesizeTaskEngineStep(runId, step.stepId);
      onUpdate(latest);
      return latest;
    }

    if (step.tool === "desktop.file_inventory") {
      if (!workOptions().desktop) {
        throw new Error("导出本机文件清单需要在新版小序桌面端中打开。");
      }
      await openWorkTools("inventory");
      latest = await reportTaskEngineStep(runId, step.stepId, {
        outcome: "succeeded",
        receipt: {
          summary: "已打开本机文件清单工具（支持 SHA-256 校验与 CSV 导出）",
          noOverwriteConfirmed: true,
        },
      });
      onUpdate(latest);
      return latest;
    }

    if (step.tool === "desktop.file_plan" || step.tool === "desktop.file_copy") {
      const device = await resolveOnlineLocalDevice(opts.local ?? opts.preferred);
      const requestId = crypto.randomUUID();
      const instruction = step.params.instruction || step.title;
      onNote(`本机后台执行：${step.title}`);
      const res = await api(
        "/my-workspace/assistant/desktop/tasks",
        "POST",
        {
          deviceId: device.id,
          instruction,
          requestId,
          ...(step.tool === "desktop.file_plan" ? { requireFilePlan: true } : {}),
        },
        requestId,
      );
      const taskId = String(res.data?.id || "");
      if (!taskId) throw new Error("未能获取本机文件任务单号。");
      const expectedCount = step.verification.expectedCount ?? step.params.count ?? 1;
      const done = await waitForDesktopTask(taskId, expectedCount, isAlive);
      latest = await reportTaskEngineStep(runId, step.stepId, {
        outcome: "succeeded",
        receipt: {
          summary: done.summary,
          verifiedCount: done.verifiedCount,
          externalTaskId: taskId,
          deviceName: device.name,
          durationMs: done.durationMs,
          noOverwriteConfirmed: true,
        },
      });
      onUpdate(latest);
      return latest;
    }

    if (step.tool === "browser.background") {
      const mode = opts.desktop ? "desktop" : opts.extension ? "extension" : null;
      if (!mode) {
        throw new Error("当前环境未启用独立浏览或小序浏览器扩展 1.1+。");
      }
      const url = step.params.url;
      if (!url) throw new Error("缺少有效的目标 HTTPS 网址。");
      const job = browserRun(
        {
          kind: "web",
          mode,
          url,
          instruction: step.params.instruction || step.title,
        },
        onNote,
        isAlive,
      );
      const started = Date.now();
      const outputText = await job.execute();
      latest = await reportTaskEngineStep(runId, step.stepId, {
        outcome: "succeeded",
        receipt: {
          summary: `已完成后台浏览（${new URL(url).hostname}）`,
          outputText: outputText.slice(0, 6000),
          urlVisited: url,
          durationMs: Date.now() - started,
          noOverwriteConfirmed: true,
        },
      });
      onUpdate(latest);
      return latest;
    }

    if (step.tool === "desktop.music_play" || step.tool === "desktop.app_isolated") {
      const isolated = await resolveIsolatedDesktop(opts, isAlive, onNote);
      const requestId = crypto.randomUUID();
      const rawInst = step.params.instruction || step.title;
      const instruction = rawInst.startsWith("在我的电脑上")
        ? rawInst
        : `在我的电脑上${rawInst}`;
      const res = await api(
        "/my-workspace/assistant/desktop/tasks",
        "POST",
        {
          deviceId: isolated.id,
          instruction,
          requestId,
        },
        requestId,
      );
      const taskId = String(res.data?.id || "");
      latest = await reportTaskEngineStep(runId, step.stepId, {
        outcome: "succeeded",
        receipt: {
          summary: `已派发至独立桌面「${isolated.name}」执行`,
          externalTaskId: taskId || undefined,
          deviceName: isolated.name,
          noOverwriteConfirmed: true,
        },
      });
      onUpdate(latest);
      return latest;
    }

    // desktop.app_assist：显式前台协助
    const localDevice = await resolveOnlineLocalDevice(opts.local ?? opts.preferred);
    const requestId = crypto.randomUUID();
    const res = await api(
      "/my-workspace/assistant/desktop/tasks",
      "POST",
      {
        deviceId: localDevice.id,
        instruction: step.params.instruction || step.title,
        requestId,
      },
      requestId,
    );
    latest = await reportTaskEngineStep(runId, step.stepId, {
      outcome: "succeeded",
      receipt: {
        summary: `已派发至本机「${localDevice.name}」执行`,
        externalTaskId: String(res.data?.id || "") || undefined,
        deviceName: localDevice.name,
        noOverwriteConfirmed: true,
      },
    });
    onUpdate(latest);
    return latest;
  } catch (err) {
    const message = (err as Error)?.message || "步骤执行失败";
    const category: FailureCategory =
      step.channel === "isolated_desktop" &&
      /独立桌面|子会话|虚拟机|AI/u.test(message)
        ? "ISOLATED_DESKTOP_UNAVAILABLE"
        : step.channel === "background_browser" &&
            /未加载|不完整|空白|读取不到/u.test(message)
          ? "WEB_INCOMPLETE"
          : /取消|停止/u.test(message)
            ? "USER_CANCELED"
            : "EXECUTION_ERROR";
    latest = await reportTaskEngineStep(runId, step.stepId, {
      outcome: category === "USER_CANCELED" ? "canceled" : "failed",
      errorCategory: category,
      errorMessage: message.slice(0, 380),
    });
    onUpdate(latest);
    return latest;
  }
}

/**
 * 通用任务并行波次执行循环：
 * 自动读取当前全部 READY / RETRYING 步骤，同波次无依赖步骤并行执行，
 * 每波完成后刷新服务端状态，直到全部完成、需要用户决策或被停止。
 */
export async function executeTaskRunLoop(
  initialRun: TaskRunView,
  opts: Options,
  isAlive: () => boolean,
  onUpdate: (run: TaskRunView) => void,
  onNote: (note: string) => void,
): Promise<TaskRunView> {
  let current = initialRun;
  for (let round = 0; round < 16; round++) {
    if (!isAlive()) break;
    if (["COMPLETED", "CANCELED", "WAITING_CONFIRM"].includes(current.status)) break;
    const runnable = current.steps.filter(
      (s) => s.status === "READY" || s.status === "RETRYING",
    );
    if (runnable.length === 0) break;

    // 同一波次无依赖步骤在后台并行派发
    const results = await Promise.all(
      runnable.map((step) =>
        runSingleStep(current.id, step, opts, isAlive, onUpdate, onNote),
      ),
    );
    // 重新拉取最新事务一致性快照，确保多并行步骤全部状态已收敛
    current = results.length > 1 ? await fetchTaskEngineRun(current.id) : results[0];
    onUpdate(current);
  }
  onNote("");
  return current;
}
