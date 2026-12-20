import { useSyncExternalStore } from "react";
import { api, queryClient } from "./api.js";
import {
  canUseLocalSessionHub,
  openLocalSessionWindow,
  runLocalCompassDownload,
} from "./desktop-client.js";
import {
  compassDimensions,
  compassLabels,
  normalizeCompassWorkbook,
  type CompassDimension,
} from "../../../packages/contracts/src/compass-analytics.js";

export type CompassDimProgressState = {
  stage: "IDLE" | "DOWNLOADING" | "PARSING" | "IMPORTING" | "COMPLETE" | "ERROR";
  percent: number;
  note: string;
};

export type CompassUpdateNoticeEvent = {
  seq: number;
  type: "success" | "info" | "warning" | "error";
  text: string;
};

export type CompassUpdateSnapshot = {
  ownerUserId: string | null;
  running: boolean;
  waitingLogin: boolean;
  trackerOpen: boolean;
  minimized: boolean;
  statusNotice: string;
  dimStates: Record<CompassDimension, CompassDimProgressState>;
  lastEvent: CompassUpdateNoticeEvent | null;
};

export type StartCompassUpdateResult =
  | "STARTED"
  | "ALREADY_RUNNING"
  | "NEEDS_DESKTOP";

const AUTO_HIDE_DELAY_MS = 5000;
const IMPORT_CHUNK_SIZE = 1000;

function createInitialDimStates(): Record<
  CompassDimension,
  CompassDimProgressState
> {
  return {
    style: { stage: "IDLE", percent: 0, note: "等待开始" },
    article: { stage: "IDLE", percent: 0, note: "等待开始" },
    barcode: { stage: "IDLE", percent: 0, note: "等待开始" },
  };
}

function createInitialSnapshot(
  ownerUserId: string | null = null,
): CompassUpdateSnapshot {
  return {
    ownerUserId,
    running: false,
    waitingLogin: false,
    trackerOpen: false,
    minimized: false,
    statusNotice: "",
    dimStates: createInitialDimStates(),
    lastEvent: null,
  };
}

function base64ToUint8Array(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const buf = new Uint8Array(bytes).buffer;
  const hash = await crypto.subtle.digest("SHA-256", buf);
  return Array.from(new Uint8Array(hash))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

let state: CompassUpdateSnapshot = createInitialSnapshot();
let activeRun = false;
let runToken = 0;
let eventSeq = 0;
let autoHideTimer: ReturnType<typeof setTimeout> | null = null;
const listeners = new Set<() => void>();

function emitChange() {
  for (const listener of listeners) {
    listener();
  }
}

function setState(next: CompassUpdateSnapshot) {
  state = next;
  emitChange();
}

function patchState(partial: Partial<CompassUpdateSnapshot>) {
  setState({ ...state, ...partial });
}

function clearAutoHideTimer() {
  if (autoHideTimer !== null) {
    clearTimeout(autoHideTimer);
    autoHideTimer = null;
  }
}

function pushNoticeEvent(
  type: CompassUpdateNoticeEvent["type"],
  text: string,
): CompassUpdateNoticeEvent {
  eventSeq += 1;
  return { seq: eventSeq, type, text };
}

function updateDimState(dim: CompassDimension, next: CompassDimProgressState) {
  patchState({
    dimStates: {
      ...state.dimStates,
      [dim]: next,
    },
  });
}

function invalidateCompassQueries() {
  return Promise.all([
    queryClient.invalidateQueries({ queryKey: ["compass-dashboard"] }),
    queryClient.invalidateQueries({ queryKey: ["compass-ai-report"] }),
    queryClient.invalidateQueries({ queryKey: ["compass-update-status"] }),
    queryClient.invalidateQueries({
      queryKey: ["local-session-hub-status"],
    }),
  ]);
}

/** 读取魔方罗盘全局更新快照。 */
export function getCompassUpdateSnapshot(): CompassUpdateSnapshot {
  return state;
}

/** 订阅魔方罗盘全局更新状态变化。 */
export function subscribeCompassUpdate(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** React 组件订阅魔方罗盘全局更新状态。 */
export function useCompassUpdateSnapshot(): CompassUpdateSnapshot {
  return useSyncExternalStore(
    subscribeCompassUpdate,
    getCompassUpdateSnapshot,
    getCompassUpdateSnapshot,
  );
}

/** 计算三维度总体完成情况与百分比。 */
export function getCompassOverallStats(snapshot: CompassUpdateSnapshot): {
  completedCount: number;
  allDone: boolean;
  overallPercent: number;
} {
  const completedCount = compassDimensions.filter(
    (dim) => snapshot.dimStates[dim].stage === "COMPLETE",
  ).length;
  const overallPercent = Math.round(
    compassDimensions.reduce(
      (sum, dim) => sum + snapshot.dimStates[dim].percent,
      0,
    ) / compassDimensions.length,
  );
  return {
    completedCount,
    allDone: completedCount === compassDimensions.length,
    overallPercent,
  };
}

/**
 * 切换登录用户或退出登录时重置全局更新状态并安全中止旧任务，避免串号入库。
 * 若传入相同非空 userId，则保留正在运行的后台任务。
 */
export function resetCompassUpdateForUser(userId: string | null): void {
  const normalized = userId ? String(userId) : null;
  if (normalized && state.ownerUserId === normalized) {
    return;
  }
  runToken += 1;
  activeRun = false;
  clearAutoHideTimer();
  setState(createInitialSnapshot(normalized));
}

/** 控制全局进度浮卡显隐。 */
export function setCompassTrackerOpen(open: boolean): void {
  clearAutoHideTimer();
  patchState(open ? { trackerOpen: true, minimized: false } : { trackerOpen: false, minimized: false });
}

/** 折叠或展开右上角紧凑进度胶囊，不影响后台执行。 */
export function setCompassTrackerMinimized(minimized: boolean): void {
  patchState(minimized ? { trackerOpen: true, minimized: true } : { trackerOpen: true, minimized: false });
}

/** 关闭浮卡；若仍在运行则改为折叠为右上角胶囊，避免误关闭提示。 */
export function dismissCompassTracker(): void {
  if (activeRun || state.running) {
    setCompassTrackerMinimized(true);
    return;
  }
  clearAutoHideTimer();
  patchState({
    waitingLogin: false,
    trackerOpen: false,
    minimized: false,
  });
}

/** 打开桌面端魔方罗盘窗口供用户扫码登录或处理安全验证。 */
export async function openCompassLoginWindow(userId: string): Promise<void> {
  const normalized = String(userId);
  if (state.ownerUserId !== normalized) {
    resetCompassUpdateForUser(normalized);
  }
  try {
    await openLocalSessionWindow("compass");
    if (state.ownerUserId === normalized) {
      patchState({
        waitingLogin: true,
        trackerOpen: true,
        minimized: false,
      });
    }
  } catch (e) {
    if (state.ownerUserId === normalized) {
      patchState({
        lastEvent: pushNoticeEvent(
          "error",
          (e as Error).message || "无法打开本机魔方罗盘窗口",
        ),
      });
    }
  }
}

/** 扫码登录就绪后跨页自动续跑尚未完成的维度。 */
export function resumeCompassUpdateAfterLogin(userId: string): StartCompassUpdateResult {
  const normalized = String(userId);
  if (state.ownerUserId !== normalized || !state.waitingLogin || activeRun) {
    return activeRun ? "ALREADY_RUNNING" : "STARTED";
  }
  patchState({
    waitingLogin: false,
    statusNotice: "",
    lastEvent: pushNoticeEvent(
      "info",
      "魔方罗盘登录成功，正在自动继续更新剩余报表",
    ),
  });
  return startCompassUpdate(false, normalized);
}

/**
 * 启动全局持久化的魔方罗盘三维度逐项更新任务。
 * 任务运行于模块级执行器中，切换 SPA 路由卸载页面组件不会中断下载、解析与入库。
 */
export function startCompassUpdate(
  resetCompleted: boolean,
  userId: string,
): StartCompassUpdateResult {
  const normalized = String(userId);
  if (!canUseLocalSessionHub()) {
    return "NEEDS_DESKTOP";
  }
  if (state.ownerUserId !== normalized) {
    resetCompassUpdateForUser(normalized);
  }
  if (activeRun) {
    patchState({ trackerOpen: true, minimized: false });
    return "ALREADY_RUNNING";
  }

  clearAutoHideTimer();
  activeRun = true;
  const token = ++runToken;

  const baseState = resetCompleted
    ? createInitialDimStates()
    : { ...state.dimStates };
  for (const dim of compassDimensions) {
    if (baseState[dim].stage !== "COMPLETE") {
      baseState[dim] = { stage: "IDLE", percent: 0, note: "等待执行" };
    }
  }

  patchState({
    ownerUserId: normalized,
    running: true,
    waitingLogin: false,
    trackerOpen: true,
    minimized: false,
    statusNotice: "",
    dimStates: baseState,
  });

  void executeCompassUpdate(token, normalized);
  return "STARTED";
}

async function executeCompassUpdate(token: number, ownerUserId: string) {
  let anyImported = false;
  const isStale = () => token !== runToken || state.ownerUserId !== ownerUserId;

  try {
    for (const dim of compassDimensions) {
      if (isStale()) return;
      if (state.dimStates[dim].stage === "COMPLETE") continue;
      const dimLabel = compassLabels[dim];

      updateDimState(dim, {
        stage: "DOWNLOADING",
        percent: 15,
        note: "正在后台下载原始报表…",
      });

      const dl = await runLocalCompassDownload([dim]);
      if (isStale()) return;

      if (dl.status !== "OK" || !dl.reports?.length) {
        const needsLoginOrVerify =
          dl.status === "LOGIN_REQUIRED" ||
          dl.status === "VERIFICATION_REQUIRED";
        const note =
          dl.note ||
          (needsLoginOrVerify
            ? "魔方罗盘会话已过期，请在弹出的窗口扫码登录或完成验证，完成后将自动继续更新"
            : `「按${dimLabel}（近30天）」后台下载未完成，请重试`);
        updateDimState(dim, {
          stage: "ERROR",
          percent: 0,
          note: needsLoginOrVerify ? "等待扫码登录后继续" : note,
        });
        patchState({
          statusNotice: note,
          waitingLogin: needsLoginOrVerify,
          lastEvent: needsLoginOrVerify
            ? state.lastEvent
            : pushNoticeEvent("warning", note),
        });
        void queryClient.invalidateQueries({
          queryKey: ["local-session-hub-status"],
        });
        return;
      }

      const item = dl.reports[0];
      updateDimState(dim, {
        stage: "PARSING",
        percent: 45,
        note: `正在解析 ${item.fileName}…`,
      });

      const bytes = base64ToUint8Array(item.base64);
      const fileHash = await sha256Hex(bytes);
      if (isStale()) return;

      const { readWorkbook } = await import("./sheet-excel.js");
      if (isStale()) return;

      const file = new File([new Uint8Array(bytes)], item.fileName);
      const sheets = await readWorkbook(file, {
        formattedCells: true,
        dateTimeColumns: ["首次上架时间"],
        maxFileSizeMB: 100,
        maxRows: 200000,
      });
      if (isStale()) return;

      if (sheets.length !== 1) {
        throw new Error(`按${dimLabel}报表不是单工作表原始文件，请稍后重试`);
      }
      const report = normalizeCompassWorkbook(sheets[0].rows, item.fileName);
      if (report.dimension !== dim) {
        throw new Error(`下载的报表维度与按${dimLabel}不一致`);
      }

      updateDimState(dim, {
        stage: "IMPORTING",
        percent: 60,
        note: `已解析 ${report.records.length.toLocaleString("zh-CN")} 行，正在入库…`,
      });

      const begin = await api("/analytics/compass/imports", "POST", {
        dimension: dim,
        fileName: item.fileName,
        fileHash,
        startDate: report.startDate,
        endDate: report.endDate,
        expectedRows: report.records.length,
        normalizationVersion: 3,
      });
      if (isStale()) return;

      const importId = String(begin.data.id);

      if (begin.data.status !== "COMPLETE") {
        const total = report.records.length;
        for (let offset = 0; offset < total; offset += IMPORT_CHUNK_SIZE) {
          if (isStale()) return;
          const slice = report.records.slice(offset, offset + IMPORT_CHUNK_SIZE);
          await api(`/analytics/compass/imports/${importId}/chunks`, "POST", {
            records: slice,
          });
          if (isStale()) return;
          const imported = Math.min(offset + slice.length, total);
          const pct = Math.min(95, 60 + Math.round((imported / total) * 35));
          updateDimState(dim, {
            stage: "IMPORTING",
            percent: pct,
            note: `已入库 ${imported.toLocaleString("zh-CN")} / ${total.toLocaleString("zh-CN")} 行`,
          });
        }
        if (isStale()) return;
        await api(`/analytics/compass/imports/${importId}/finish`, "POST", {});
        if (isStale()) return;
      }

      anyImported = true;
      updateDimState(dim, {
        stage: "COMPLETE",
        percent: 100,
        note: `已核验入库（${report.startDate} 至 ${report.endDate}，共 ${report.records.length.toLocaleString("zh-CN")} 行）`,
      });
    }

    await invalidateCompassQueries();
    if (isStale()) return;

    patchState({
      lastEvent: pushNoticeEvent(
        "success",
        "魔方罗盘三张报表已核验入库，经营分析已刷新",
      ),
    });
    autoHideTimer = setTimeout(() => {
      if (!activeRun && !isStale()) {
        patchState({ trackerOpen: false, minimized: false });
      }
    }, AUTO_HIDE_DELAY_MS);
  } catch (e) {
    if (isStale()) return;
    const msg =
      (e as Error).message || "魔方罗盘后台更新未完成，请稍后重试";
    const activeDim = compassDimensions.find(
      (d) =>
        state.dimStates[d].stage === "DOWNLOADING" ||
        state.dimStates[d].stage === "PARSING" ||
        state.dimStates[d].stage === "IMPORTING",
    );
    if (activeDim) {
      updateDimState(activeDim, { stage: "ERROR", percent: 0, note: msg });
    }
    if (anyImported) {
      void queryClient.invalidateQueries({ queryKey: ["compass-dashboard"] });
      void queryClient.invalidateQueries({
        queryKey: ["compass-update-status"],
      });
    }
    patchState({
      statusNotice: msg,
      lastEvent: pushNoticeEvent("error", msg),
    });
  } finally {
    if (token === runToken) {
      activeRun = false;
      if (state.ownerUserId === ownerUserId) {
        patchState({ running: false });
      }
    }
  }
}
