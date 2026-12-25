import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import sharp from "sharp";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

const providerMocks = vi.hoisted(() => ({
  submitKeyframe: vi.fn(),
  pollKeyframe: vi.fn(),
  dryRunKeyframe: vi.fn(async () => undefined),
}));

vi.mock("../../packages/aigc-engine/vendor/cloud/image-provider.mjs", async () => {
  const actual = await vi.importActual<Record<string, unknown>>(
    "../../packages/aigc-engine/vendor/cloud/image-provider.mjs",
  );
  return {
    ...actual,
    DEFAULT_IMAGE_MODEL: "test-img",
    imageModelAvailable: () => true,
    imageRouteAvailable: () => true,
    imageRouteConfigured: () => true,
    imageModel: () => ({
      id: "test-img",
      maxImages: 8,
      price: 0,
      aspects: ["1:1", "3:4", "4:3", "9:16", "16:9", "2:3", "3:2"],
    }),
    keyframeImageRoute: (_config: unknown, opts?: { modelId?: string }) => ({
      provider: "agentai",
      model: opts?.modelId || "test-img",
    }),
    keyframeImageBody: (_route: unknown, payload: unknown) => payload,
    dryRunKeyframe: providerMocks.dryRunKeyframe,
    submitKeyframe: providerMocks.submitKeyframe,
    pollKeyframe: providerMocks.pollKeyframe,
  };
});

import {
  processDetailJobs,
  queueDetailImages,
  saveDetailProject,
} from "../../packages/aigc-engine/vendor/cloud/detail-workspace.mjs";
import { CloudStore } from "../../packages/aigc-engine/vendor/cloud/store.mjs";

const user = {
  id: "1",
  username: "autopilot-tester",
  displayName: "全托管测试员",
  role: "operator",
};

const config = {
  detailJobConcurrency: 4,
  workerConcurrency: 2,
};

function makeTerminalError(message: string) {
  return Object.assign(new Error(message), { terminal: true });
}

function makeModule(id: string, name: string, type: string) {
  return {
    id,
    name,
    type,
    enabled: true,
    required: false,
    content: { headline: "", subheadline: "", body: "", data_blocks: [] },
    layout: {
      template: "editorial",
      text_position: "auto",
      image_position: "center",
      whitespace_level: "medium",
      grid: null,
    },
    shot: { shot_size: "full", angle: "front", pose: "", camera_notes: "" },
    asset_bindings: {
      brand_asset_ids: [],
      person_asset_ids: [],
      product_asset_ids: [],
      scene_asset_ids: [],
    },
    locks: { product_truth: true, person_truth: true, brand_rules: true },
    prompt_overrides: { positive: "", negative: "" },
    trigger_tags: [],
  };
}

describe("电商详情页全托管容错流水线与真并行调度", () => {
  let tempDir = "";
  let store: CloudStore;
  let pngBuffer: Buffer;
  let prodAsset = "";
  let prodAsset2 = "";
  let modelAsset = "";
  const originalFetch = globalThis.fetch;

  beforeAll(async () => {
    pngBuffer = await sharp({
      create: { width: 64, height: 64, channels: 3, background: "#c8beb2" },
    })
      .png()
      .toBuffer();
  });

  beforeEach(async () => {
    tempDir = await mkdtemp(path.join(tmpdir(), "xuti-detail-autopilot-"));
    store = new CloudStore({
      dataDir: tempDir,
      kernel: { sha256: "test", revisions: [] },
    });
    await store.init();
    prodAsset = (
      await store.putAsset({
        buffer: pngBuffer,
        name: "prod.png",
        kind: "product",
        mime: "image/png",
        ownerId: user.id,
      })
    ).path;
    prodAsset2 = (
      await store.putAsset({
        buffer: pngBuffer,
        name: "prod-detail.png",
        kind: "product",
        mime: "image/png",
        ownerId: user.id,
      })
    ).path;
    modelAsset = (
      await store.putAsset({
        buffer: pngBuffer,
        name: "model.png",
        kind: "person",
        mime: "image/png",
        ownerId: user.id,
      })
    ).path;

    providerMocks.submitKeyframe.mockReset();
    providerMocks.pollKeyframe.mockReset();
    providerMocks.dryRunKeyframe.mockClear();

    globalThis.fetch = vi.fn(async () => {
      return new Response(new Uint8Array(pngBuffer), {
        status: 200,
        headers: { "content-type": "image/png" },
      });
    }) as typeof fetch;
  });

  afterEach(async () => {
    globalThis.fetch = originalFetch;
    if (tempDir) {
      await rm(tempDir, { recursive: true, force: true }).catch(() => {});
      tempDir = "";
    }
  });

  afterAll(() => {
    globalThis.fetch = originalFetch;
  });

  async function createProject(modules: ReturnType<typeof makeModule>[]) {
    return saveDetailProject(store, user, {
      name: "全托管测试款",
      mode: "autonomous",
      imageModelId: "test-img",
      outputTypes: ["detail_page"],
      assets: {
        product: [prodAsset, prodAsset2],
        person: [modelAsset],
        brand: [],
        scene: [],
        templates: [],
      },
      product: {
        name: "测试羊绒外套",
        category: "外套",
        primaryColor: "葡萄紫",
        material: "绵羊皮毛一体",
        sellingPoints: ["轻盈保暖"],
        truthFields: {},
      },
      editorialConfig: {
        includeParseSheet: modules.some((m) => m.id === "DP-00"),
      },
      modules,
    });
  }

  it("DP-00 首次失败时不阻断：自动续接其余全部屏，尾盘自动重试 DP-00 成功并复位状态", async () => {
    const project = await createProject([
      makeModule("DP-00", "产品多视角解析图", "parse_sheet"),
      makeModule("DP-01", "首屏主视觉", "hero"),
      makeModule("DP-02", "工艺细节", "detail"),
    ]);

    let seq = 0;
    const taskModuleMap = new Map<string, string>();
    const moduleAttempts = new Map<string, number>();

    providerMocks.submitKeyframe.mockImplementation(
      async (_cfg: unknown, _route: unknown, body: { prompt?: string }) => {
        const taskId = `task-${++seq}`;
        const moduleId = body.prompt?.includes("多视角") || body.prompt?.includes("解析")
          ? "DP-00"
          : body.prompt?.includes("首屏")
            ? "DP-01"
            : "DP-02";
        taskModuleMap.set(taskId, moduleId);
        return taskId;
      },
    );

    providerMocks.pollKeyframe.mockImplementation(
      async (_cfg: unknown, _route: unknown, taskId: string) => {
        const job = Object.values(store.data.detailJobs || {}).find(
          (j: any) => j.taskId === taskId,
        ) as any;
        const modId = job?.moduleId || taskModuleMap.get(taskId) || "";
        const n = (moduleAttempts.get(modId) || 0) + 1;
        moduleAttempts.set(modId, n);
        if (modId === "DP-00" && n === 1) {
          throw makeTerminalError("upstream temporary error");
        }
        return { pending: false, url: `https://cdn.example.com/${taskId}.png`, cost: 0 };
      },
    );

    await queueDetailImages(store, config, user, project.id, undefined, undefined, {
      autoPilot: true,
    });
    expect(store.data.detailProjects[project.id].autoPilotPending).toBe(true);
    expect(store.data.detailProjects[project.id].autoPilotStage).toBe("parse");

    // 推进若干轮直到全托管流水线自然收尾
    for (let i = 0; i < 10; i++) {
      await processDetailJobs(store, config);
    }

    const jobs = Object.values(store.data.detailJobs || {}) as any[];
    const dp00Jobs = jobs.filter((j) => j.moduleId === "DP-00");
    const dp01Jobs = jobs.filter((j) => j.moduleId === "DP-01");
    const dp02Jobs = jobs.filter((j) => j.moduleId === "DP-02");

    expect(dp00Jobs).toHaveLength(2);
    expect(dp00Jobs.some((j) => j.status === "failed")).toBe(true);
    expect(dp00Jobs.some((j) => j.status === "done")).toBe(true);
    expect(dp01Jobs).toHaveLength(1);
    expect(dp01Jobs[0].status).toBe("done");
    expect(dp02Jobs).toHaveLength(1);
    expect(dp02Jobs[0].status).toBe("done");
    expect(store.data.detailProjects[project.id].autoPilotPending).toBe(false);
    expect(store.data.detailProjects[project.id].autoPilotStage).toBe("");
  });

  it("单屏持续失败先跳过不影响其他屏，尾盘最多自动重试 1 次防死循环", async () => {
    const project = await createProject([
      makeModule("DP-01", "首屏主视觉", "hero"),
      makeModule("DP-02", "工艺细节", "detail"),
      makeModule("DP-03", "末屏收尾", "ending"),
    ]);

    let seq = 0;
    providerMocks.submitKeyframe.mockImplementation(async () => `task-${++seq}`);
    providerMocks.pollKeyframe.mockImplementation(
      async (_cfg: unknown, _route: unknown, taskId: string) => {
        const job = Object.values(store.data.detailJobs || {}).find(
          (j: any) => j.taskId === taskId,
        ) as any;
        if (job?.moduleId === "DP-01") {
          throw makeTerminalError("persistent failure");
        }
        return { pending: false, url: `https://cdn.example.com/${taskId}.png`, cost: 0 };
      },
    );

    await queueDetailImages(store, config, user, project.id, undefined, undefined, {
      autoPilot: true,
    });

    for (let i = 0; i < 10; i++) {
      await processDetailJobs(store, config);
    }

    const jobs = Object.values(store.data.detailJobs || {}) as any[];
    expect(jobs.filter((j) => j.moduleId === "DP-01")).toHaveLength(2);
    expect(
      jobs.filter((j) => j.moduleId === "DP-01").every((j) => j.status === "failed"),
    ).toBe(true);
    expect(jobs.find((j) => j.moduleId === "DP-02")?.status).toBe("done");
    expect(jobs.find((j) => j.moduleId === "DP-03")?.status).toBe("done");
    expect(store.data.detailProjects[project.id].autoPilotPending).toBe(false);
    expect(store.data.detailProjects[project.id].autoPilotRetryModules).toEqual([]);
  });

  it("4 路真并行且轮询不饿死待提交：出图释放槽位后立即补位提交其余模块", async () => {
    const project = await createProject([
      makeModule("DP-01", "屏1", "hero"),
      makeModule("DP-02", "屏2", "styling"),
      makeModule("DP-03", "屏3", "detail"),
      makeModule("DP-04", "屏4", "detail"),
      makeModule("DP-05", "屏5", "model"),
      makeModule("DP-06", "屏6", "ending"),
    ]);

    let seq = 0;
    const readyTasks = new Set<string>();
    providerMocks.submitKeyframe.mockImplementation(async () => `task-${++seq}`);
    providerMocks.pollKeyframe.mockImplementation(
      async (_cfg: unknown, _route: unknown, taskId: string) => {
        if (!readyTasks.has(taskId)) return { pending: true };
        return { pending: false, url: `https://cdn.example.com/${taskId}.png`, cost: 0 };
      },
    );

    await queueDetailImages(store, config, user, project.id, undefined, undefined, {
      autoPilot: true,
    });

    // 第一轮：并发提交 4 个（上限 4），剩余 2 个保持 pending
    await processDetailJobs(store, config);
    const afterRound1 = Object.values(store.data.detailJobs || {}) as any[];
    expect(afterRound1.filter((j) => j.status === "submitted")).toHaveLength(4);
    expect(afterRound1.filter((j) => j.status === "pending")).toHaveLength(2);

    // 第二轮：4 个均未出图，全部执行轮询且不突破并发上限
    await processDetailJobs(store, config);
    expect(providerMocks.pollKeyframe).toHaveBeenCalledTimes(4);
    expect(providerMocks.submitKeyframe).toHaveBeenCalledTimes(4);

    // 放行前 2 个完成，第三轮结算释放槽位，第四轮立刻补位提交剩余 2 个
    readyTasks.add("task-1");
    readyTasks.add("task-2");
    await processDetailJobs(store, config);
    await processDetailJobs(store, config);
    const afterRound4 = Object.values(store.data.detailJobs || {}) as any[];
    expect(afterRound4.filter((j) => j.status === "done")).toHaveLength(2);
    expect(afterRound4.filter((j) => j.status === "submitted")).toHaveLength(4);
    expect(afterRound4.filter((j) => j.status === "pending")).toHaveLength(0);
    expect(providerMocks.submitKeyframe).toHaveBeenCalledTimes(6);

    // 放行其余 4 个任务
    for (const id of ["task-3", "task-4", "task-5", "task-6"]) readyTasks.add(id);
    await processDetailJobs(store, config);
    const finalJobs = Object.values(store.data.detailJobs || {}) as any[];
    expect(finalJobs.every((j) => j.status === "done")).toBe(true);
    expect(store.data.detailProjects[project.id].autoPilotPending).toBe(false);
  });

  it("跳过已完成模块并自愈历史卡死的全托管项目", async () => {
    const project = await createProject([
      makeModule("DP-00", "产品多视角解析图", "parse_sheet"),
      makeModule("DP-01", "首屏主视觉", "hero"),
      makeModule("DP-02", "末屏收尾", "ending"),
    ]);

    // 预置 DP-01 已完成、DP-00 失败且项目卡死在 autoPilotPending=true + parse 阶段
    await store.mutate((data: any) => {
      const p = data.detailProjects[project.id];
      p.autoPilotPending = true;
      p.autoPilotStage = "parse";
      const doneJob = {
        id: "job-done-dp01",
        projectId: project.id,
        ownerId: user.id,
        moduleId: "DP-01",
        status: "done",
        outputAssetId: prodAsset,
        createdAt: new Date(Date.now() - 10_000).toISOString(),
      };
      const failedParse = {
        id: "job-fail-dp00",
        projectId: project.id,
        ownerId: user.id,
        moduleId: "DP-00",
        status: "failed",
        error: "old fail",
        createdAt: new Date(Date.now() - 20_000).toISOString(),
      };
      p.jobs.push(failedParse, doneJob);
      data.detailJobs = {
        [doneJob.id]: doneJob,
        [failedParse.id]: failedParse,
      };
    });

    let seq = 0;
    providerMocks.submitKeyframe.mockImplementation(async () => `heal-${++seq}`);
    providerMocks.pollKeyframe.mockImplementation(
      async (_cfg: unknown, _route: unknown, taskId: string) => ({
        pending: false,
        url: `https://cdn.example.com/${taskId}.png`,
        cost: 0,
      }),
    );

    // processDetailJobs 自动自愈卡死项目，跳过已 done 的 DP-01 与刚失败的 DP-00，直接排队 DP-02
    await processDetailJobs(store, config);
    await processDetailJobs(store, config);
    await processDetailJobs(store, config);

    const jobs = Object.values(store.data.detailJobs || {}) as any[];
    expect(jobs.filter((j) => j.moduleId === "DP-01")).toHaveLength(1);
    expect(jobs.some((j) => j.moduleId === "DP-02" && j.status === "done")).toBe(true);
    expect(store.data.detailProjects[project.id].autoPilotPending).toBe(false);
  });
});
