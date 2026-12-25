import { useSyncExternalStore } from "react";
import {
  downloadFileViaBlobWithProgress,
  formatDownloadBytes,
  triggerBlobAnchorDownload,
} from "./download-utils";

export type ExportDownloadStatus =
  | "preparing"
  | "packing"
  | "downloading"
  | "done"
  | "error"
  | "cancelled";

export type ExportDownloadTask = {
  id: string;
  dedupeKey: string;
  title: string;
  projectName: string;
  status: ExportDownloadStatus;
  stageText: string;
  percent: number;
  loadedBytes: number;
  totalBytes: number;
  fileName?: string;
  error?: string;
  blobUrl?: string;
  createdAt: number;
};

type StoreState = {
  tasks: ExportDownloadTask[];
  minimized: boolean;
};

const BLOB_KEEP_TTL_MS = 5 * 60 * 1000;
const MAX_TASK_HISTORY = 12;

let state: StoreState = {
  tasks: [],
  minimized: false,
};

const listeners = new Set<() => void>();
const controllers = new Map<string, AbortController>();
const packingTimers = new Map<string, number>();
const revokeTimers = new Map<string, number>();

const ACTIVE_STATUSES = new Set<ExportDownloadStatus>([
  "preparing",
  "packing",
  "downloading",
]);

let cachedSnapshot = buildSnapshot(state);

function buildSnapshot(current: StoreState) {
  const activeTasks = current.tasks.filter((t) => ACTIVE_STATUSES.has(t.status));
  const activeCount = activeTasks.length;
  const aggregatePercent =
    activeCount > 0
      ? Math.round(
          activeTasks.reduce((sum, t) => sum + t.percent, 0) / activeCount,
        )
      : current.tasks.length > 0
        ? 100
        : 0;
  return {
    tasks: current.tasks,
    minimized: current.minimized,
    activeCount,
    aggregatePercent,
  };
}

function emit(next: StoreState) {
  state = next;
  cachedSnapshot = buildSnapshot(state);
  listeners.forEach((fn) => fn());
}

function clearPackingTimer(id: string) {
  const timer = packingTimers.get(id);
  if (timer !== undefined) {
    window.clearInterval(timer);
    packingTimers.delete(id);
  }
}

function scheduleBlobRevoke(id: string, blobUrl: string) {
  const prev = revokeTimers.get(id);
  if (prev !== undefined) window.clearTimeout(prev);
  const timer = window.setTimeout(() => {
    revokeTimers.delete(id);
    URL.revokeObjectURL(blobUrl);
    patchTask(id, { blobUrl: undefined });
  }, BLOB_KEEP_TTL_MS);
  revokeTimers.set(id, timer);
}

function revokeTaskBlob(task?: ExportDownloadTask) {
  if (!task) return;
  const timer = revokeTimers.get(task.id);
  if (timer !== undefined) {
    window.clearTimeout(timer);
    revokeTimers.delete(task.id);
  }
  if (task.blobUrl) {
    try {
      URL.revokeObjectURL(task.blobUrl);
    } catch {
      /* ignore */
    }
  }
}

function patchTask(id: string, patch: Partial<ExportDownloadTask>) {
  let changed = false;
  const nextTasks = state.tasks.map((task) => {
    if (task.id !== id) return task;
    changed = true;
    return { ...task, ...patch };
  });
  if (changed) emit({ ...state, tasks: nextTasks });
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getSnapshot() {
  return cachedSnapshot;
}

/**
 * 订阅全局详情页导出后台下载任务队列（跨组件卸载持续有效）。
 */
export function useExportDownloads() {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

/**
 * 切换右下角下载进度面板的展开/后台静默收起态。
 */
export function setExportDockMinimized(minimized: boolean) {
  if (state.minimized === minimized) return;
  emit({ ...state, minimized });
}

/**
 * 取消正在进行的导出下载任务。
 */
export function cancelExportDownload(id: string) {
  clearPackingTimer(id);
  const controller = controllers.get(id);
  if (controller) {
    controllers.delete(id);
    controller.abort();
  }
  patchTask(id, {
    status: "cancelled",
    stageText: "已取消下载",
  });
}

/**
 * 复用仍保留在内存中的 Blob 再次弹出系统「另存为」面板。
 */
export function resaveExportDownload(id: string): boolean {
  const task = state.tasks.find((item) => item.id === id);
  if (!task?.blobUrl || !task.fileName) return false;
  triggerBlobAnchorDownload(task.blobUrl, task.fileName);
  return true;
}

/**
 * 移除指定任务并释放对应内存。
 */
export function removeExportDownload(id: string) {
  clearPackingTimer(id);
  const controller = controllers.get(id);
  if (controller) {
    controllers.delete(id);
    controller.abort();
  }
  const target = state.tasks.find((t) => t.id === id);
  revokeTaskBlob(target);
  const nextTasks = state.tasks.filter((t) => t.id !== id);
  emit({
    ...state,
    tasks: nextTasks,
    minimized: nextTasks.length === 0 ? false : state.minimized,
  });
}

/**
 * 清空所有已完成、失败或已取消的历史任务。
 */
export function clearFinishedExportDownloads() {
  const keep: ExportDownloadTask[] = [];
  for (const task of state.tasks) {
    if (ACTIVE_STATUSES.has(task.status)) {
      keep.push(task);
    } else {
      revokeTaskBlob(task);
    }
  }
  emit({
    ...state,
    tasks: keep,
    minimized: keep.length === 0 ? false : state.minimized,
  });
}

export type StartBackgroundExportParams = {
  dedupeKey: string;
  title: string;
  projectName: string;
  fallbackName: string;
  prepare: (signal: AbortSignal) => Promise<string>;
  onDone?: (fileName: string) => void;
  onError?: (message: string) => void;
};

/**
 * 启动一项后台静默导出下载任务：
 * 自动防止同项目同平台重复连点，支持打包阶段平滑进度反馈、流式真实字节百分比及完成后复用再次保存。
 */
export function startBackgroundExportTask(
  params: StartBackgroundExportParams,
): { duplicate: boolean; taskId?: string } {
  const existing = state.tasks.find(
    (t) => t.dedupeKey === params.dedupeKey && ACTIVE_STATUSES.has(t.status),
  );
  if (existing) {
    emit({ ...state, minimized: false });
    return { duplicate: true, taskId: existing.id };
  }

  const id = `exp-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const controller = new AbortController();
  controllers.set(id, controller);

  const newTask: ExportDownloadTask = {
    id,
    dedupeKey: params.dedupeKey,
    title: params.title,
    projectName: params.projectName || "详情页项目",
    status: "preparing",
    stageText: "正在保存并刷新排版…",
    percent: 8,
    loadedBytes: 0,
    totalBytes: 0,
    createdAt: Date.now(),
  };

  // 裁剪超出的已完成历史任务并释放内存
  const merged = [newTask, ...state.tasks];
  const kept: ExportDownloadTask[] = [];
  let finishedSeen = 0;
  for (const item of merged) {
    if (ACTIVE_STATUSES.has(item.status) || finishedSeen < MAX_TASK_HISTORY) {
      kept.push(item);
      if (!ACTIVE_STATUSES.has(item.status)) finishedSeen += 1;
    } else {
      revokeTaskBlob(item);
    }
  }
  emit({ tasks: kept, minimized: false });

  void (async () => {
    try {
      const downloadUrl = await params.prepare(controller.signal);
      if (controller.signal.aborted) return;

      let simulatedPercent = 14;
      patchTask(id, {
        status: "packing",
        stageText: "云端正在渲染切片并打包…",
        percent: simulatedPercent,
      });

      const timer = window.setInterval(() => {
        if (controller.signal.aborted) {
          clearPackingTimer(id);
          return;
        }
        const task = state.tasks.find((t) => t.id === id);
        if (!task || task.status !== "packing") {
          clearPackingTimer(id);
          return;
        }
        if (simulatedPercent < 32) {
          simulatedPercent = Math.min(32, simulatedPercent + 2);
          patchTask(id, { percent: simulatedPercent });
        }
      }, 600);
      packingTimers.set(id, timer);

      const result = await downloadFileViaBlobWithProgress(
        downloadUrl,
        params.fallbackName,
        {
          signal: controller.signal,
          keepBlobUrl: true,
          onProgress: (info) => {
            if (info.phase === "waiting") return;
            clearPackingTimer(id);
            if (info.phase === "downloading") {
              const byteRatio =
                info.percent !== null ? info.percent / 100 : null;
              const mappedPercent =
                byteRatio !== null
                  ? Math.max(35, Math.min(98, Math.round(35 + byteRatio * 63)))
                  : Math.max(35, Math.min(90, simulatedPercent + 10));
              const sizeText =
                info.totalBytes > 0
                  ? `${formatDownloadBytes(info.loadedBytes)} / ${formatDownloadBytes(info.totalBytes)}`
                  : `已下载 ${formatDownloadBytes(info.loadedBytes)}`;
              patchTask(id, {
                status: "downloading",
                stageText: `正在下载 ${sizeText}`,
                percent: mappedPercent,
                loadedBytes: info.loadedBytes,
                totalBytes: info.totalBytes,
                fileName: info.fileName,
              });
            } else if (info.phase === "saving") {
              patchTask(id, {
                status: "downloading",
                stageText: "正在唤醒系统保存面板…",
                percent: 99,
                loadedBytes: info.loadedBytes,
                totalBytes: info.totalBytes,
                fileName: info.fileName,
              });
            }
          },
        },
      );

      clearPackingTimer(id);
      controllers.delete(id);
      if (result.blobUrl) scheduleBlobRevoke(id, result.blobUrl);

      patchTask(id, {
        status: "done",
        stageText: `已完成（${formatDownloadBytes(result.sizeBytes)}）· 已弹出保存面板`,
        percent: 100,
        loadedBytes: result.sizeBytes,
        totalBytes: result.sizeBytes,
        fileName: result.fileName,
        blobUrl: result.blobUrl,
      });
      params.onDone?.(result.fileName);
    } catch (err: unknown) {
      clearPackingTimer(id);
      controllers.delete(id);
      const isAbort =
        controller.signal.aborted ||
        (err instanceof DOMException && err.name === "AbortError");
      if (isAbort) {
        patchTask(id, {
          status: "cancelled",
          stageText: "已取消下载",
        });
        return;
      }
      const errMsg = err instanceof Error ? err.message : "导出失败，请稍后重试";
      patchTask(id, {
        status: "error",
        stageText: errMsg,
        error: errMsg,
      });
      params.onError?.(errMsg);
    }
  })();

  return { duplicate: false, taskId: id };
}
