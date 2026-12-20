import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mockApi = vi.fn();
const mockInvalidateQueries = vi.fn(() => Promise.resolve());
const mockCanUseLocalSessionHub = vi.fn(() => true);
const mockOpenLocalSessionWindow = vi.fn(() => Promise.resolve());
const mockRunLocalCompassDownload = vi.fn();
const mockReadWorkbook = vi.fn();
const mockNormalizeCompassWorkbook = vi.fn();

vi.mock("../../apps/web/src/api.js", () => ({
  api: mockApi,
  queryClient: {
    invalidateQueries: mockInvalidateQueries,
  },
}));

vi.mock("../../apps/web/src/desktop-client.js", () => ({
  canUseLocalSessionHub: mockCanUseLocalSessionHub,
  openLocalSessionWindow: mockOpenLocalSessionWindow,
  runLocalCompassDownload: mockRunLocalCompassDownload,
}));

vi.mock("../../apps/web/src/sheet-excel.js", () => ({
  readWorkbook: mockReadWorkbook,
}));

vi.mock("../../packages/contracts/src/compass-analytics.js", () => ({
  compassDimensions: ["style", "article", "barcode"],
  compassLabels: {
    style: "款号",
    article: "货号",
    barcode: "条码",
  },
  normalizeCompassWorkbook: mockNormalizeCompassWorkbook,
}));

type Deferred<T> = {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
};

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function flushAsync() {
  for (let i = 0; i < 8; i++) {
    await Promise.resolve();
  }
}

describe("魔方罗盘全局后台更新存储 compass-update-store", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    mockApi.mockReset();
    mockInvalidateQueries.mockReset().mockResolvedValue(undefined);
    mockCanUseLocalSessionHub.mockReset().mockReturnValue(true);
    mockOpenLocalSessionWindow.mockReset().mockResolvedValue(undefined);
    mockRunLocalCompassDownload.mockReset();
    mockReadWorkbook.mockReset();
    mockNormalizeCompassWorkbook.mockReset();
  });

  afterEach(async () => {
    const store = await import("../../apps/web/src/compass-update-store.js");
    store.resetCompassUpdateForUser(null);
    vi.useRealTimers();
  });

  it("订阅组件卸载退订后，三维度仍完整执行到 COMPLETE 并刷新查询缓存", async () => {
    const store = await import("../../apps/web/src/compass-update-store.js");
    store.resetCompassUpdateForUser("user-a");

    const styleDownload = createDeferred<{
      status: string;
      reports: Array<{ fileName: string; base64: string }>;
    }>();

    mockRunLocalCompassDownload.mockImplementation((dims: string[]) => {
      const dim = dims[0];
      if (dim === "style") return styleDownload.promise;
      return Promise.resolve({
        status: "OK",
        reports: [{ fileName: `${dim}.xlsx`, base64: btoa("mock-xlsx") }],
      });
    });

    mockReadWorkbook.mockResolvedValue([{ rows: [["header"], ["row"]] }]);
    mockNormalizeCompassWorkbook.mockImplementation(
      (_rows: unknown, fileName: string) => {
        const dim = fileName.replace(".xlsx", "");
        return {
          dimension: dim,
          startDate: "2026-11-20",
          endDate: "2026-12-19",
          records: [{ code: `${dim}-1` }, { code: `${dim}-2` }],
        };
      },
    );

    mockApi.mockImplementation((url: string) => {
      if (url === "/analytics/compass/imports") {
        return Promise.resolve({ data: { id: "imp-1", status: "PENDING" } });
      }
      return Promise.resolve({ data: { ok: true } });
    });

    const listener = vi.fn();
    const unsubscribe = store.subscribeCompassUpdate(listener);

    const result = store.startCompassUpdate(true, "user-a");
    expect(result).toBe("STARTED");
    expect(store.getCompassUpdateSnapshot().running).toBe(true);

    // 模拟用户从 /analytics/compass 切换到其他页面，页面组件卸载并取消订阅
    unsubscribe();

    styleDownload.resolve({
      status: "OK",
      reports: [{ fileName: "style.xlsx", base64: btoa("mock-style") }],
    });

    await vi.waitFor(() => {
      expect(store.getCompassUpdateSnapshot().running).toBe(false);
    });
    await flushAsync();

    const snap = store.getCompassUpdateSnapshot();
    expect(snap.dimStates.style.stage).toBe("COMPLETE");
    expect(snap.dimStates.article.stage).toBe("COMPLETE");
    expect(snap.dimStates.barcode.stage).toBe("COMPLETE");
    expect(store.getCompassOverallStats(snap)).toEqual({
      completedCount: 3,
      allDone: true,
      overallPercent: 100,
    });
    expect(snap.lastEvent?.type).toBe("success");
    expect(mockInvalidateQueries).toHaveBeenCalledTimes(4);

    // 5 秒后自动收起浮卡
    vi.advanceTimersByTime(5000);
    expect(store.getCompassUpdateSnapshot().trackerOpen).toBe(false);
  });

  it("运行中重复启动幂等防重入，并支持折叠为右上角胶囊而不中断运行", async () => {
    const store = await import("../../apps/web/src/compass-update-store.js");
    store.resetCompassUpdateForUser("user-b");

    const pendingDownload = createDeferred<{
      status: string;
      reports: Array<{ fileName: string; base64: string }>;
    }>();
    mockRunLocalCompassDownload.mockReturnValue(pendingDownload.promise);

    expect(store.startCompassUpdate(true, "user-b")).toBe("STARTED");
    store.dismissCompassTracker();
    expect(store.getCompassUpdateSnapshot().minimized).toBe(true);
    expect(store.getCompassUpdateSnapshot().trackerOpen).toBe(true);
    expect(store.getCompassUpdateSnapshot().running).toBe(true);

    // 再次点击更新按钮应防重入并重新展开浮卡
    expect(store.startCompassUpdate(true, "user-b")).toBe("ALREADY_RUNNING");
    expect(store.getCompassUpdateSnapshot().minimized).toBe(false);
    expect(mockRunLocalCompassDownload).toHaveBeenCalledTimes(1);

    // 清理挂起的异步请求
    store.resetCompassUpdateForUser(null);
    pendingDownload.resolve({ status: "OK", reports: [] });
    await flushAsync();
  });

  it("切号或退出登录后立即中止旧任务，不再调用后续分块和维度入库接口", async () => {
    const store = await import("../../apps/web/src/compass-update-store.js");
    store.resetCompassUpdateForUser("user-old");

    const firstChunk = createDeferred<{ data: { ok: boolean } }>();
    const totalRows = 2500;
    const records = Array.from({ length: totalRows }, (_, i) => ({
      code: `row-${i}`,
    }));

    mockRunLocalCompassDownload.mockResolvedValue({
      status: "OK",
      reports: [{ fileName: "style.xlsx", base64: btoa("mock-style") }],
    });
    mockReadWorkbook.mockResolvedValue([{ rows: [["header"], ["row"]] }]);
    mockNormalizeCompassWorkbook.mockReturnValue({
      dimension: "style",
      startDate: "2026-11-20",
      endDate: "2026-12-19",
      records,
    });
    mockApi.mockImplementation((url: string) => {
      if (url === "/analytics/compass/imports") {
        return Promise.resolve({ data: { id: "imp-old", status: "PENDING" } });
      }
      if (url === "/analytics/compass/imports/imp-old/chunks") {
        return firstChunk.promise;
      }
      return Promise.resolve({ data: { ok: true } });
    });

    store.startCompassUpdate(true, "user-old");

    await vi.waitFor(() => {
      expect(mockApi).toHaveBeenCalledWith(
        "/analytics/compass/imports/imp-old/chunks",
        "POST",
        expect.anything(),
      );
    });

    // 模拟切换为新账号
    store.resetCompassUpdateForUser("user-new");
    expect(store.getCompassUpdateSnapshot().ownerUserId).toBe("user-new");
    expect(store.getCompassUpdateSnapshot().running).toBe(false);

    // 即使旧分块请求随后返回，也严禁继续发第二批分块、finish 或下载下一维度
    const apiCallCountAfterSwitch = mockApi.mock.calls.length;
    const dlCallCountAfterSwitch = mockRunLocalCompassDownload.mock.calls.length;
    firstChunk.resolve({ data: { ok: true } });
    await flushAsync();

    expect(mockApi).toHaveBeenCalledTimes(apiCallCountAfterSwitch);
    expect(mockRunLocalCompassDownload).toHaveBeenCalledTimes(
      dlCallCountAfterSwitch,
    );
    expect(store.getCompassUpdateSnapshot().ownerUserId).toBe("user-new");
    expect(store.getCompassUpdateSnapshot().dimStates.style.stage).toBe("IDLE");
    expect(store.getCompassUpdateSnapshot().trackerOpen).toBe(false);

    // 退出登录同样彻底清空
    store.resetCompassUpdateForUser(null);
    expect(store.getCompassUpdateSnapshot().ownerUserId).toBeNull();
  });
});
