import { PGlite } from "@electric-sql/pglite";
import { mkdtemp, readFile, readFile as readFileAsync, rm } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Request, Response } from "express";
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
import type { Studio } from "../../packages/aigc-engine/index.mjs";
import type { Actor } from "../../apps/api/src/core.js";
import type { Tx } from "../../packages/database/src/index.js";
import {
  validateAgentAiParams,
  // @ts-expect-error JavaScript media adapter.
} from "../../packages/aigc-engine/vendor/cloud/agentai-media.mjs";
import {
  keyframeImageBody,
  keyframeImageRoute,
  // @ts-expect-error JavaScript image provider.
} from "../../packages/aigc-engine/vendor/cloud/image-provider.mjs";
import {
  selectVideoRoute,
  videoRequestBody,
  // @ts-expect-error JavaScript video provider.
} from "../../packages/aigc-engine/vendor/cloud/video-providers.mjs";

const fixture = vi.hoisted(() => ({
  database: null as PGlite | null,
  depthCalls: {
    preflight: 0,
    upload: 0,
    submit: 0,
    poll: 0,
    uploadedBytes: 0,
  },
}));

vi.mock("../../packages/database/src/index.js", async (original) => {
  const actual =
    await original<typeof import("../../packages/database/src/index.js")>();
  const wrap = (connection: Pick<PGlite, "query">) => ({
    $queryRawUnsafe: async (sql: string, ...parameters: unknown[]) =>
      (await connection.query(sql, parameters)).rows,
    $executeRawUnsafe: async (sql: string, ...parameters: unknown[]) =>
      (await connection.query(sql, parameters)).affectedRows || 0,
  });
  return {
    ...actual,
    db: {
      $queryRawUnsafe: async (sql: string, ...parameters: unknown[]) =>
        (await fixture.database!.query(sql, parameters)).rows,
      $executeRawUnsafe: async (sql: string, ...parameters: unknown[]) =>
        (await fixture.database!.query(sql, parameters)).affectedRows || 0,
      $transaction: (work: (tx: Tx) => Promise<unknown>) =>
        fixture.database!.transaction((tx) => work(wrap(tx) as unknown as Tx)),
    },
  };
});

vi.mock(
  "../../packages/aigc-engine/vendor/cloud/runninghub-depth.mjs",
  () => ({
    RUNNINGHUB_DEPTH_WORKFLOW_ID: "2104409348809256962",
    RunningHubDepthClient: class MockRunningHubDepthClient {
      async preflight() {
        fixture.depthCalls.preflight++;
        return { graph: { "1": { inputs: { video: "placeholder.mp4" } } } };
      }
      async upload(filePath: string) {
        fixture.depthCalls.upload++;
        const buf = await readFileAsync(filePath);
        fixture.depthCalls.uploadedBytes = buf.byteLength;
        return "mock/input.mp4";
      }
      async submit() {
        fixture.depthCalls.submit++;
        return "2104499999999999999";
      }
      async poll() {
        fixture.depthCalls.poll++;
        return {
          state: "completed",
          url: "https://rh-images-tos.xiaoyaoyou.com/mock-depth-greybox.mp4",
          coins: 1,
        };
      }
    },
  }),
);

vi.mock("../../apps/api/src/modules/auth/service.js", () => ({
  activeActor: async () => actor,
}));

import {
  buildSingleFrameStoryboardPrompt,
  buildWorkflowVideoModelMaterialSpec,
  handleCommerceTalkWorkflow,
  prepareWorkflowVideoReferenceImages,
  processCommerceTalkWorkflow,
  workflowCatalog,
} from "../../apps/api/src/modules/aigc/commerce-talk-workflow.js";
import { handleCommerceVideo } from "../../apps/api/src/modules/aigc/commerce-video.js";
import { renderDepthGreyboxFromVideo } from "../../apps/api/src/modules/aigc/cloud-depth.js";
import { runMedia } from "../../apps/api/src/modules/workspace/agent-media.js";

const snapshot = JSON.parse(
  readFileSync(
    new URL("../fixtures/agentai-media-models.json", import.meta.url),
    "utf8",
  ),
);

const baseConfig = () => ({
  videoSecrets: {
    AGENTAI_API_KEY: "agentai-fixture-key",
  },
  agentaiModels: structuredClone(snapshot.models),
  enabledVideoProviders: ["agentai"],
  defaultVideoSelection: { providerId: "agentai", modelId: "minimax-h3" },
  keyframeImageModel: "agentai-gt-image-2.6-sunburst",
});

const actor: Actor = {
  id: "31",
  username: "director_test",
  displayName: "导演",
  permissions: ["aigc.use", "product.read"],
  roleCodes: ["USER"],
};

function createMockRes() {
  let statusCode = 200;
  let body: unknown;
  const res = {
    status(code: number) {
      statusCode = code;
      return res;
    },
    json(payload: unknown) {
      body = payload;
      return res;
    },
    send(payload: unknown) {
      body = payload;
      return res;
    },
    setHeader() {
      return res;
    },
    getStatus: () => statusCode,
    getBody: () => body,
  };
  return res;
}

beforeAll(async () => {
  const pg = (fixture.database = new PGlite());
  await pg.exec("CREATE TABLE users(id bigint PRIMARY KEY); INSERT INTO users VALUES(31);");
  await pg.exec(
    await readFile(
      "packages/database/migrations/134_commerce_talk_workflows.sql",
      "utf8",
    ),
  );
}, 30000);

afterAll(async () => {
  await fixture.database?.close();
});

const prevDisableRemote = { value: process.env.XUTI_DEPTH_DISABLE_REMOTE };

beforeEach(async () => {
  prevDisableRemote.value = process.env.XUTI_DEPTH_DISABLE_REMOTE;
  delete process.env.XUTI_DEPTH_DISABLE_REMOTE;
  fixture.depthCalls = {
    preflight: 0,
    upload: 0,
    submit: 0,
    poll: 0,
    uploadedBytes: 0,
  };
  await fixture.database!.exec("TRUNCATE commerce_talk_workflows CASCADE");
});

afterEach(() => {
  if (prevDisableRemote.value === undefined) {
    delete process.env.XUTI_DEPTH_DISABLE_REMOTE;
  } else {
    process.env.XUTI_DEPTH_DISABLE_REMOTE = prevDisableRemote.value;
  }
  vi.unstubAllGlobals();
});

describe("AI 智能成片：分镜并发、视频模型适配与 RunningHub 深度灰模直调", () => {
  it("keyframeImageBody 默认严格要求 >=2 张参考图；allowFlexibleRefs 支持 0/1/2+ 全模态生图", () => {
    const cfg = baseConfig();
    const route = keyframeImageRoute(cfg, {
      modelId: "agentai-gt-image-2.6-sunburst",
    });
    const imgs = [
      "https://assets.test/p1.png",
      "https://assets.test/p2.png",
    ];

    expect(() =>
      keyframeImageBody(route, {
        prompt: "单幅电影实拍镜头",
        images: [],
        aspectRatio: "9:16",
      }),
    ).toThrow(/2～/);

    const textOnly = keyframeImageBody(route, {
      prompt: "单幅电影实拍镜头",
      images: [],
      aspectRatio: "9:16",
      allowFlexibleRefs: true,
    });
    expect(textOnly.params.mode).toBe("text-to-image");
    expect(textOnly.params.images).toBeUndefined();
    expect(() => validateAgentAiParams(cfg, textOnly)).not.toThrow();

    const singleEdit = keyframeImageBody(route, {
      prompt: "单幅电影实拍镜头",
      images: [imgs[0]],
      aspectRatio: "9:16",
      allowFlexibleRefs: true,
    });
    expect(singleEdit.params.mode).toBe("image-edit");
    expect(singleEdit.params.images).toHaveLength(1);
    expect(() => validateAgentAiParams(cfg, singleEdit)).not.toThrow();

    const multiRef = keyframeImageBody(route, {
      prompt: "单幅电影实拍镜头",
      images: imgs,
      aspectRatio: "9:16",
      allowFlexibleRefs: true,
    });
    expect(multiRef.params.mode).toBe("multi-reference");
    expect(multiRef.params.images).toHaveLength(2);
    expect(() => validateAgentAiParams(cfg, multiRef)).not.toThrow();
  });

  it("videoRequestBody 在 allowFlexibleMode 下为 minimax-h3/seedance-2-5/kling-v4 精准切换模式", () => {
    const cfg = baseConfig();
    const imgs = [
      "https://assets.test/first.png",
      "https://assets.test/last.png",
    ];

    for (const modelId of ["minimax-h3", "seedance-2-5", "kling-v4"]) {
      const route = selectVideoRoute(cfg, {
        providerId: "agentai",
        modelId,
      });

      // 默认严格模式仍拒绝 0 张图
      expect(() =>
        videoRequestBody(route, {
          prompt: "镜头缓缓推进",
          duration: 5,
          aspectRatio: "9:16",
          referenceImages: [],
        }),
      ).toThrow(/2～/);

      const t2v = videoRequestBody(
        route,
        {
          prompt: "镜头缓缓推进",
          duration: 5,
          aspectRatio: "9:16",
          referenceImages: [],
          allowFlexibleMode: true,
        },
        cfg,
      );
      expect(t2v.params.mode).toBe("text-to-video");
      expect(t2v.params.images).toBeUndefined();
      expect(() => validateAgentAiParams(cfg, t2v)).not.toThrow();

      const i2v = videoRequestBody(
        route,
        {
          prompt: "镜头缓缓推进",
          duration: 5,
          aspectRatio: "9:16",
          referenceImages: [imgs[0]],
          allowFlexibleMode: true,
        },
        cfg,
      );
      expect(i2v.params.mode).toBe("first-frame");
      expect(i2v.params.images).toHaveLength(1);
      if (modelId === "kling-v4") {
        expect(i2v.params.aspect_ratio).toBe("9:16");
      } else {
        expect(i2v.params.aspect_ratio).toBeUndefined();
      }
      expect(() => validateAgentAiParams(cfg, i2v)).not.toThrow();

      const flf = videoRequestBody(
        route,
        {
          prompt: "镜头从首帧过渡到尾帧",
          duration: 5,
          aspectRatio: "9:16",
          referenceImages: imgs,
          allowFlexibleMode: true,
          preferredMode: "first-last",
        },
        cfg,
      );
      expect(flf.params.mode).toBe("first-last");
      expect(flf.params.images).toHaveLength(2);
      expect(() => validateAgentAiParams(cfg, flf)).not.toThrow();

      const multi = videoRequestBody(
        route,
        {
          prompt: "人物与服装多图参考展示",
          duration: 5,
          aspectRatio: "9:16",
          referenceImages: imgs,
          allowFlexibleMode: true,
        },
        cfg,
      );
      expect(multi.params.mode).toBe("reference");
      expect(multi.params.images).toHaveLength(2);
      expect(() => validateAgentAiParams(cfg, multi)).not.toThrow();
    }
  });

  it("prepareWorkflowVideoReferenceImages 按模型 minImageSide 与 maxBytes 自动规范化参考图", async () => {
    const tinyPng = await sharp({
      create: {
        width: 120,
        height: 160,
        channels: 3,
        background: { r: 28, g: 52, b: 96 },
      },
    })
      .png()
      .toBuffer();

    const refs = await prepareWorkflowVideoReferenceImages({
      studio: { config: baseConfig() } as unknown as Studio,
      route: {
        protocol: "agentai",
        model: { maxImages: 4, minImageSide: 300 },
      },
      workflowId: "wf-test-1",
      ownerId: "31",
      shotId: "shot-1",
      primaryBuffers: [tinyPng],
      maxBytes: 5 * 1024 * 1024,
    });

    expect(refs).toHaveLength(1);
    expect(refs[0]).toMatch(/^data:image\/jpeg;base64,/);
    const outBuf = Buffer.from(refs[0].split(",")[1], "base64");
    const meta = await sharp(outBuf).metadata();
    expect(Math.min(meta.width || 0, meta.height || 0)).toBeGreaterThanOrEqual(
      300,
    );
    expect(outBuf.byteLength).toBeLessThanOrEqual(5 * 1024 * 1024);
  });

  it("buildWorkflowVideoModelMaterialSpec 与单幅无字幕首帧提示词符合预期", () => {
    const seedanceModel = snapshot.models.find(
      (m: { model: string }) => m.model === "seedance-2-5",
    );
    const agentaiSpec = buildWorkflowVideoModelMaterialSpec({
      providerId: "agentai",
      model: {
        id: "seedance-2-5",
        durations: [4, 30],
        maxImages: 30,
        maxBytes: 5 * 1024 * 1024,
        minImageSide: 300,
        resolutions: ["720p", "1080p"],
        aspects: ["9:16", "16:9"],
      },
      agentaiParamSchema: seedanceModel?.paramSchema || null,
    });
    expect(agentaiSpec.minImages).toBe(0);
    expect(agentaiSpec.supportsFirstLastFrame).toBe(true);
    expect(agentaiSpec.maxImageBytesMb).toBe(5);
    expect(agentaiSpec.requirementSummary).toContain("首尾帧");

    const sanbaoSpec = buildWorkflowVideoModelMaterialSpec({
      providerId: "sanbao",
      model: {
        id: "sb-v1",
        durations: [5, 10],
        maxImages: 9,
        resolutions: ["720p", "1080p"],
        aspects: ["9:16"],
      },
    });
    expect(sanbaoSpec.minImages).toBe(1);
    expect(sanbaoSpec.requirementSummary).toContain("过人脸");

    const bailianSpec = buildWorkflowVideoModelMaterialSpec({
      providerId: "bailian",
      model: {
        id: "wan2.6-i2v",
        durations: [5, 10],
        maxImages: 4,
        resolutions: ["720p"],
        aspects: ["9:16"],
        mediaReferences: { video: { maxFiles: 1 } },
      },
    });
    expect(bailianSpec.supportsGreyboxVideo).toBe(true);
    expect(bailianSpec.requirementSummary).toContain("灰模视频");

    const prompt = buildSingleFrameStoryboardPrompt({
      shot: {
        id: "shot-1",
        order: 1,
        title: "视觉破题",
        type: "broll_video",
        caption: "诗意，不该只是博物馆里的标本",
        camera: "超微距特写",
        action: "细雨滑过深蓝真丝纹理",
        props: "",
        scene: "江南青石板巷口",
        characterNames: [],
        durationSec: 5,
        storyboardPrompt: "超微距深蓝真丝雨滴纹理",
        status: "pending",
      },
      assetsConfig: { aspectRatio: "9:16", creativeBrief: "东方极简映画感" },
      hasRefs: false,
    });
    expect(prompt).toContain("单幅全画幅");
    expect(prompt).toContain("绝对禁止多宫格");
    expect(prompt).toContain("绝对禁止任何文字、字幕");
  });

  it("POST /workflows/:id/previs/depth-greybox 默认免密钥内置生成；显式 RunningHub 无 Key 返回 503，有 Key 可切换", async () => {
    const wfId = "11111111-2222-4333-8444-555555555555";
    await fixture.database!.query(
      `INSERT INTO public.commerce_talk_workflows
         (id, user_id, title, run_mode, stage, source_platform, assets_config, shots)
       VALUES ($1::uuid, $2::bigint, $3, 'assisted', 'review_storyboard', 'manual', $4::jsonb, $5::jsonb)`,
      [
        wfId,
        actor.id,
        "深度灰模直调测试",
        JSON.stringify({ aspectRatio: "9:16", targetDurationSec: 5 }),
        JSON.stringify([
          {
            id: "shot-1",
            order: 1,
            title: "第一镜",
            type: "broll_video",
            caption: "",
            camera: "特写缓推",
            action: "雨滴滑落真丝",
            props: "",
            scene: "青石板巷",
            characterNames: [],
            durationSec: 3,
            storyboardAssetId: "asset-sb-1",
            storyboardPrompt: "真丝雨滴特写",
            status: "ready",
          },
        ]),
      ],
    );

    const pngBuf = await sharp({
      create: {
        width: 96,
        height: 160,
        channels: 3,
        background: { r: 24, g: 48, b: 88 },
      },
    })
      .png()
      .toBuffer();

    const storedAssets = new Map<string, Buffer>([["asset-sb-1", pngBuf]]);
    let putCounter = 0;
    const mockStudio = {
      config: { ...baseConfig(), runninghubApiKey: "" },
      store: {
        async readAsset(id: string) {
          const buf = storedAssets.get(id);
          return buf ? { buffer: buf } : null;
        },
        async putAsset(input: { buffer: Buffer; name: string }) {
          putCounter++;
          const pathId = `asset-out-${putCounter}`;
          storedAssets.set(pathId, input.buffer);
          return { path: pathId };
        },
      },
    } as unknown as Studio;

    const waitDepthDone = async () => {
      let row:
        | {
            shots: Array<{
              id: string;
              type: string;
              greyboxAssetId?: string;
              firstFrameAssetId?: string;
            }>;
            cozyclay_state: { depthJob?: { status: string; message?: string } };
          }
        | undefined;
      for (let i = 0; i < 60; i++) {
        await new Promise((r) => setTimeout(r, 250));
        const queryRes = await fixture.database!.query<{
          shots: Array<{
            id: string;
            type: string;
            greyboxAssetId?: string;
            firstFrameAssetId?: string;
          }>;
          cozyclay_state: { depthJob?: { status: string; message?: string } };
        }>(
          "SELECT shots, cozyclay_state FROM public.commerce_talk_workflows WHERE id=$1::uuid",
          [wfId],
        );
        row = queryRes.rows[0];
        if (
          row?.cozyclay_state?.depthJob?.status &&
          row.cozyclay_state.depthJob.status !== "running"
        ) {
          break;
        }
      }
      return row;
    };

    // 1. 显式指定 engine="runninghub" 且未配置密钥 -> 503
    const res503 = createMockRes();
    await expect(
      handleCommerceTalkWorkflow(
        mockStudio,
        actor,
        `/workflows/${wfId}/previs/depth-greybox`,
        { method: "POST", query: {} } as Request,
        res503 as unknown as Response,
        async () => ({ shotIds: ["shot-1"], engine: "runninghub" }),
      ),
    ).rejects.toMatchObject({ status: 503 });

    // 2. 默认免密钥内置引擎（离线模式走启发式深度兜底）-> 202 并生成有效 MP4 灰模
    process.env.XUTI_DEPTH_DISABLE_REMOTE = "1";
    const resBuiltin = createMockRes();
    await handleCommerceTalkWorkflow(
      mockStudio,
      actor,
      `/workflows/${wfId}/previs/depth-greybox`,
      { method: "POST", query: {} } as Request,
      resBuiltin as unknown as Response,
      async () => ({ shotIds: ["shot-1"] }),
    );
    expect(resBuiltin.getStatus()).toBe(202);
    const builtinDone = await waitDepthDone();
    expect(builtinDone?.cozyclay_state?.depthJob?.status).toBe("completed");
    expect(builtinDone?.shots[0].greyboxAssetId).toBeTruthy();
    expect(builtinDone?.shots[0].firstFrameAssetId).toBe("asset-sb-1");
    expect(builtinDone?.shots[0].type).toBe("previs_video");
    const builtinMp4 = storedAssets.get(builtinDone!.shots[0].greyboxAssetId!)!;
    expect(builtinMp4.byteLength).toBeGreaterThan(1000);
    expect(builtinMp4.toString("ascii", 4, 8)).toBe("ftyp");
    expect(fixture.depthCalls.submit).toBe(0);

    // 3. 配置 runninghubApiKey 并显式选 engine="runninghub" -> 跑通 RunningHub 链路
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        status: 200,
        arrayBuffer: async () => new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112]).buffer,
      })),
    );
    (mockStudio.config as Record<string, unknown>).runninghubApiKey =
      "rh-fixture-key";

    const res202 = createMockRes();
    await handleCommerceTalkWorkflow(
      mockStudio,
      actor,
      `/workflows/${wfId}/previs/depth-greybox`,
      { method: "POST", query: {} } as Request,
      res202 as unknown as Response,
      async () => ({ shotIds: ["shot-1"], engine: "runninghub" }),
    );
    expect(res202.getStatus()).toBe(202);
    const doneRow = await waitDepthDone();

    expect(doneRow?.cozyclay_state?.depthJob?.status).toBe("completed");
    expect(doneRow?.shots[0].greyboxAssetId).toBeTruthy();
    expect(doneRow?.shots[0].firstFrameAssetId).toBe("asset-sb-1");
    expect(doneRow?.shots[0].type).toBe("previs_video");
    expect(fixture.depthCalls.preflight).toBe(1);
    expect(fixture.depthCalls.upload).toBe(1);
    expect(fixture.depthCalls.uploadedBytes).toBeGreaterThan(100);
    expect(fixture.depthCalls.submit).toBe(1);
    expect(fixture.depthCalls.poll).toBe(1);
  }, 45000);

  it("renderDepthGreyboxFromVideo 支持视频抽帧 + EMA 平滑输出 24fps 灰模 MP4", async () => {
    const dir = await mkdtemp(join(tmpdir(), "xuti-depth-vid-test-"));
    try {
      const srcMp4 = join(dir, "src.mp4");
      const outMp4 = join(dir, "greybox.mp4");
      await runMedia([
        "-y",
        "-f",
        "lavfi",
        "-i",
        "testsrc=duration=2:size=240x320:rate=12",
        "-c:v",
        "libx264",
        "-pix_fmt",
        "yuv420p",
        srcMp4,
      ]);
      const res = await renderDepthGreyboxFromVideo(srcMp4, outMp4, {
        allowRemoteModel: false,
        durationSec: 2,
      });
      expect(res.frameCount).toBeGreaterThanOrEqual(2);
      expect(res.engineUsed).toBe("heuristic_fallback");
      const outBuf = await readFile(outMp4);
      expect(outBuf.byteLength).toBeGreaterThan(1000);
      expect(outBuf.toString("ascii", 4, 8)).toBe("ftyp");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 30000);

  it("workflowCatalog 完全排除阿里云百炼、xAI 与一切未配置或未要求接入的模型", async () => {
    const enabledSubset = (snapshot.models as Array<{ model: string; available?: boolean }>)
      .filter((m) => m.model === "minimax-h3" || m.model === "seedance-2-5")
      .map((m) => ({ ...m, available: true }));
    const mockStudio = {
      config: {
        ...baseConfig(),
        agentaiModels: enabledSubset,
        xaiApiKey: "xai-should-hide",
        videoSecrets: {
          ...baseConfig().videoSecrets,
          BAILIAN_VIDEO_API_KEY: "sk-bailian-should-hide",
          XAI_API_KEY: "xai-should-hide",
        },
        enabledVideoProviders: ["agentai", "bailian", "xai"],
      },
      digitalHuman: {
        catalog: () => ({ avatars: [], voices: [] }),
        settings: () => ({ textEnabled: false, voices: [] }),
        data: { commercePresenters: {} },
      },
      store: { data: { assets: {} } },
    } as unknown as Studio;

    const catalog = await workflowCatalog(mockStudio, actor);
    expect(
      catalog.videoModels.some(
        (m) =>
          m.providerId === "bailian" ||
          m.providerId === "xai" ||
          m.id.startsWith("bailian|") ||
          m.id.startsWith("fal|"),
      ),
    ).toBe(false);
    expect(catalog.videoModels.length).toBeGreaterThan(0);
    expect(catalog.videoModels.every((m) => m.configured === true)).toBe(true);
    expect(
      catalog.videoModels.some((m) =>
        /wan-3-0|kling-v4|magi-2|vo-4-omni|omni-flash-1-2/i.test(m.id),
      ),
    ).toBe(false);
    expect(
      catalog.imageModels.every((m: { configured: boolean }) => m.configured === true),
    ).toBe(true);
    expect(catalog.scriptModels.every((m) => m.configured === true)).toBe(true);
    expect(catalog.lipSyncModels).toEqual([]);
    expect(catalog.defaults.lipSyncModel).toBe("");
    expect(catalog.defaults.videoModel.startsWith("bailian|")).toBe(false);
    expect(catalog.depthConfigured).toBe(true);
  });

  it("画面轨分离音频、无音轨拦截 400、音频库查询与配音轨绑定/清除", async () => {
    const wfId = "22222222-3333-4444-8555-666666666666";
    const dir = await mkdtemp(join(tmpdir(), "xuti-detach-test-"));
    try {
      const withAudioPath = join(dir, "with-audio.mp4");
      const silentPath = join(dir, "silent.mp4");
      await runMedia([
        "-y",
        "-f",
        "lavfi",
        "-i",
        "color=c=navy:s=240x320:d=2",
        "-f",
        "lavfi",
        "-i",
        "sine=frequency=440:duration=2",
        "-c:v",
        "libx264",
        "-c:a",
        "aac",
        "-pix_fmt",
        "yuv420p",
        withAudioPath,
      ]);
      await runMedia([
        "-y",
        "-f",
        "lavfi",
        "-i",
        "color=c=black:s=240x320:d=2",
        "-c:v",
        "libx264",
        "-pix_fmt",
        "yuv420p",
        silentPath,
      ]);

      const withAudioBuf = await readFile(withAudioPath);
      const silentBuf = await readFile(silentPath);
      const storedAssets = new Map<string, Buffer>([
        ["clip-with-audio", withAudioBuf],
        ["clip-silent", silentBuf],
      ]);
      const assetMeta: Record<string, Record<string, unknown>> = {
        "clip-with-audio": {
          id: "clip-with-audio",
          ownerId: actor.id,
          mime: "video/mp4",
          kind: "workflow_clip",
          name: "with-audio.mp4",
        },
        "clip-silent": {
          id: "clip-silent",
          ownerId: actor.id,
          mime: "video/mp4",
          kind: "workflow_clip",
          name: "silent.mp4",
        },
      };
      let putCounter = 0;
      const mockStudio = {
        config: baseConfig(),
        store: {
          data: { assets: assetMeta },
          async readAsset(id: string) {
            const buf = storedAssets.get(id);
            return buf ? { buffer: buf } : null;
          },
          async putAsset(input: {
            buffer: Buffer;
            name: string;
            mime: string;
            kind: string;
            ownerId: string;
            source?: string;
          }) {
            putCounter++;
            const id = `audio-out-${putCounter}`;
            storedAssets.set(id, input.buffer);
            assetMeta[id] = {
              id,
              name: input.name,
              mime: input.mime,
              kind: input.kind,
              ownerId: input.ownerId,
              source: input.source || "",
              createdAt: new Date().toISOString(),
            };
            return { path: id, name: input.name };
          },
        },
      } as unknown as Studio;

      await fixture.database!.query(
        `INSERT INTO public.commerce_talk_workflows
           (id, user_id, title, run_mode, stage, source_platform, assets_config, shots)
         VALUES ($1::uuid, $2::bigint, $3, 'assisted', 'review_clips', 'manual', $4::jsonb, $5::jsonb)`,
        [
          wfId,
          actor.id,
          "音画分离测试",
          JSON.stringify({ aspectRatio: "9:16" }),
          JSON.stringify([
            {
              id: "shot-1",
              order: 1,
              title: "有声镜头",
              type: "broll_video",
              caption: "测试台词第一句，第二句。",
              camera: "",
              action: "",
              props: "",
              scene: "",
              characterNames: [],
              durationSec: 2,
              clipAssetId: "clip-with-audio",
              storyboardPrompt: "",
              status: "completed",
            },
            {
              id: "shot-2",
              order: 2,
              title: "静音镜头",
              type: "broll_video",
              caption: "",
              camera: "",
              action: "",
              props: "",
              scene: "",
              characterNames: [],
              durationSec: 2,
              clipAssetId: "clip-silent",
              storyboardPrompt: "",
              status: "completed",
            },
          ]),
        ],
      );

      // 1. 有音轨分镜分离成功 -> 自动落入配音轨并静音画面原声
      const detachRes = createMockRes();
      await handleCommerceTalkWorkflow(
        mockStudio,
        actor,
        `/workflows/${wfId}/shots/shot-1/detach-audio`,
        { method: "POST", query: {} } as Request,
        detachRes as unknown as Response,
        async () => ({}),
      );
      expect(detachRes.getStatus()).toBe(200);
      const detachedWf = detachRes.getBody() as {
        shots: Array<{
          id: string;
          audioAssetId?: string;
          audioMuted?: boolean;
          audioSource?: string;
        }>;
      };
      const extractedAudioId = detachedWf.shots[0].audioAssetId!;
      expect(extractedAudioId).toBeTruthy();
      expect(detachedWf.shots[0].audioMuted).toBe(true);
      expect(detachedWf.shots[0].audioSource).toBe("detached");
      expect(storedAssets.get(extractedAudioId)!.byteLength).toBeGreaterThan(500);

      // 2. 无音轨分镜分离返回 400
      const detachSilentRes = createMockRes();
      await expect(
        handleCommerceTalkWorkflow(
          mockStudio,
          actor,
          `/workflows/${wfId}/shots/shot-2/detach-audio`,
          { method: "POST", query: {} } as Request,
          detachSilentRes as unknown as Response,
          async () => ({}),
        ),
      ).rejects.toMatchObject({ status: 400 });

      // 3. 经由外层 handleCommerceVideo 路由验证 /audio-library 转发不再 404，并返回系统精选音色与提取出的音频资产
      const libRes = createMockRes();
      await handleCommerceVideo(
        mockStudio,
        actor,
        `/audio-library`,
        { method: "GET", query: {} } as Request,
        libRes as unknown as Response,
        async () => ({}),
      );
      expect(libRes.getStatus()).toBe(200);
      const libBody = libRes.getBody() as {
        systemVoices: Array<{ id: string }>;
        assets: Array<{ id: string }>;
      };
      expect(libBody.systemVoices).toHaveLength(4);
      expect(libBody.assets.some((a) => a.id === extractedAudioId)).toBe(true);

      // 4. 将音频库中的素材绑定至 shot-2，再清除
      const bindRes = createMockRes();
      await handleCommerceTalkWorkflow(
        mockStudio,
        actor,
        `/workflows/${wfId}/shots/shot-2/bind-audio`,
        { method: "POST", query: {} } as Request,
        bindRes as unknown as Response,
        async () => ({
          mode: "asset",
          assetId: extractedAudioId,
          label: "复用分离音轨",
          muteVideoAudio: true,
        }),
      );
      expect(bindRes.getStatus()).toBe(200);
      const boundWf = bindRes.getBody() as {
        shots: Array<{ audioAssetId?: string; audioSource?: string; audioMuted?: boolean }>;
      };
      expect(boundWf.shots[1].audioAssetId).toBe(extractedAudioId);
      expect(boundWf.shots[1].audioSource).toBe("library_asset");
      expect(boundWf.shots[1].audioMuted).toBe(true);

      const clearRes = createMockRes();
      await handleCommerceTalkWorkflow(
        mockStudio,
        actor,
        `/workflows/${wfId}/shots/shot-2/bind-audio`,
        { method: "POST", query: {} } as Request,
        clearRes as unknown as Response,
        async () => ({ mode: "clear" }),
      );
      expect(clearRes.getStatus()).toBe(200);
      const clearedWf = clearRes.getBody() as {
        shots: Array<{ audioAssetId?: string }>;
      };
      expect(clearedWf.shots[1].audioAssetId).toBeUndefined();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 30000);

  it("Seedance 2.5 支持 1 图 + 参考视频 + 参考音频，并生成清晰的能力摘要", () => {
    const cfg = baseConfig();
    const schemaEntry = (cfg.agentaiModels as Array<Record<string, any>>).find(
      (item) => item.model === "seedance-2-5",
    );
    expect(schemaEntry).toBeTruthy();

    const route = selectVideoRoute(cfg, {
      providerId: "agentai",
      modelId: "seedance-2-5",
    });
    const spec = buildWorkflowVideoModelMaterialSpec({
      providerId: "agentai",
      model: route.model,
      agentaiParamSchema: schemaEntry!.paramSchema,
    });
    expect(spec.supportsReferenceVideo).toBe(true);
    expect(spec.maxReferenceVideos).toBe(10);
    expect(spec.supportsReferenceAudio).toBe(true);
    expect(spec.maxReferenceAudios).toBe(10);
    expect(spec.requirementSummary).toContain("参考视频");
    expect(spec.requirementSummary).toContain("参考音频");

    const body = videoRequestBody(
      route,
      {
        prompt: "参考@图片1穿搭，遵循@视频1运镜，声音同步@音频1。",
        duration: 5,
        aspectRatio: "9:16",
        referenceImages: ["https://example.com/ref-1.png"],
        referenceVideos: ["https://example.com/ref-motion.mp4"],
        referenceAudios: ["https://example.com/ref-voice.mp3"],
        allowFlexibleMode: true,
      },
      cfg,
    );
    expect(body.params.mode).toBe("reference");
    expect(body.params.images).toEqual(["https://example.com/ref-1.png"]);
    expect(body.params.videos).toEqual(["https://example.com/ref-motion.mp4"]);
    expect(body.params.audios).toEqual(["https://example.com/ref-voice.mp3"]);
    expect(() => validateAgentAiParams(cfg, body)).not.toThrow();

    // 使用 seedance-2-0-official 验证 requires_visual_reference：仅传音频无图无视频时被拒绝
    const s20Entry = (cfg.agentaiModels as Array<Record<string, any>>).find(
      (item) => item.model === "seedance-2-0-official",
    );
    if (s20Entry?.paramSchema?.audios?.requires_visual_reference) {
      expect(() =>
        validateAgentAiParams(cfg, {
          model_id: "seedance-2-0-official",
          modality: "video",
          params: {
            mode: "reference",
            count: 1,
            prompt: "仅音频测试",
            aspect_ratio: "9:16",
            duration: "5",
            resolution: "720p",
            audios: ["https://example.com/only-audio.mp3"],
          },
        }),
      ).toThrow(/参考音频/);
    }
  });

  it("已有 clipAssetId 的已完成分镜在 storyboarding/producing 中不会被降级或重复调用视频模型", async () => {
    const wfId = "00000000-0000-4000-8000-000000000099";
    await fixture.database!.query("DELETE FROM public.commerce_talk_workflows");
    await fixture.database!.query(
      `INSERT INTO public.commerce_talk_workflows
         (id, user_id, title, run_mode, stage, source_platform, assets_config, model_config, shots)
       VALUES ($1::uuid, $2::bigint, $3, 'assisted', 'storyboarding', 'manual', $4::jsonb, $5::jsonb, $6::jsonb)`,
      [
        wfId,
        actor.id,
        "防重算双保险测试",
        JSON.stringify({ aspectRatio: "9:16" }),
        JSON.stringify({ videoModel: "agentai|seedance-2-5" }),
        JSON.stringify([
          {
            id: "shot-done-1",
            order: 1,
            title: "已完成分镜",
            type: "broll_video",
            caption: "测试",
            camera: "",
            action: "",
            props: "",
            scene: "",
            characterNames: [],
            durationSec: 5,
            storyboardAssetId: "sb-done-1",
            clipAssetId: "clip-done-1",
            storyboardPrompt: "",
            status: "completed",
          },
          {
            id: "shot-done-2",
            order: 2,
            title: "特写已完成分镜",
            type: "product_insert",
            caption: "",
            camera: "",
            action: "",
            props: "",
            scene: "",
            characterNames: [],
            durationSec: 3,
            clipAssetId: "clip-done-2",
            storyboardPrompt: "",
            status: "ready",
          },
        ]),
      ],
    );

    const mockStudio = {
      config: { ...baseConfig(), videoSecrets: {} },
      store: {
        data: { assets: {} },
        readAsset: async () => null,
        putAsset: async () => {
          throw new Error("不应重复上传或生成");
        },
      },
    } as unknown as Studio;

    // 1. storyboarding 阶段：保留已完成状态，不降级回 ready
    await processCommerceTalkWorkflow(mockStudio, () => true);
    const afterSb = (
      await fixture.database!.query<{
        stage: string;
        shots: Array<{ id: string; status: string }>;
      }>("SELECT stage, shots FROM public.commerce_talk_workflows WHERE id=$1::uuid", [
        wfId,
      ])
    ).rows[0];
    expect(afterSb.stage).toBe("review_storyboard");
    expect(afterSb.shots[0].status).toBe("completed");
    expect(afterSb.shots[1].status).toBe("completed");

    // 2. producing 阶段：即使没有 videoSecrets，因全部已有 clipAssetId 直接跳过不调用视频模型并进入 review_clips
    await fixture.database!.query(
      "UPDATE public.commerce_talk_workflows SET stage='producing' WHERE id=$1::uuid",
      [wfId],
    );
    await processCommerceTalkWorkflow(mockStudio, () => true);
    const afterProd = (
      await fixture.database!.query<{
        stage: string;
        shots: Array<{ id: string; status: string; clipAssetId?: string }>;
      }>("SELECT stage, shots FROM public.commerce_talk_workflows WHERE id=$1::uuid", [
        wfId,
      ])
    ).rows[0];
    expect(afterProd.stage).toBe("review_clips");
    expect(afterProd.shots[0].status).toBe("completed");
    expect(afterProd.shots[0].clipAssetId).toBe("clip-done-1");
    expect(afterProd.shots[1].status).toBe("completed");
    expect(afterProd.shots[1].clipAssetId).toBe("clip-done-2");
  });
});
