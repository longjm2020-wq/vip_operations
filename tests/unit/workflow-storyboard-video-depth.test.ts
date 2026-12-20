import { PGlite } from "@electric-sql/pglite";
import { readFile, readFile as readFileAsync } from "node:fs/promises";
import { readFileSync } from "node:fs";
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

import {
  buildSingleFrameStoryboardPrompt,
  buildWorkflowVideoModelMaterialSpec,
  handleCommerceTalkWorkflow,
  prepareWorkflowVideoReferenceImages,
} from "../../apps/api/src/modules/aigc/commerce-talk-workflow.js";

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

beforeEach(async () => {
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

  it("POST /workflows/:id/previs/depth-greybox 未配置返回 503；已配置直调 RunningHub 并落库绑定灰模", async () => {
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

    // 1. 未配置 runninghubApiKey -> 503
    const res503 = createMockRes();
    await expect(
      handleCommerceTalkWorkflow(
        mockStudio,
        actor,
        `/workflows/${wfId}/previs/depth-greybox`,
        { method: "POST", query: {} } as Request,
        res503 as unknown as Response,
        async () => ({ shotIds: ["shot-1"] }),
      ),
    ).rejects.toMatchObject({ status: 503 });

    // 2. 配置 runninghubApiKey -> 202 并后台跑通 FFmpeg 运镜 MP4 -> RunningHub -> 下载绑定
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
      async () => ({ shotIds: ["shot-1"] }),
    );
    expect(res202.getStatus()).toBe(202);

    // 轮询等待异步后台任务完成（含 FFmpeg zoompan 合成 MP4）
    let doneRow:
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
      doneRow = queryRes.rows[0];
      if (
        doneRow?.cozyclay_state?.depthJob?.status &&
        doneRow.cozyclay_state.depthJob.status !== "running"
      ) {
        break;
      }
    }

    expect(doneRow?.cozyclay_state?.depthJob?.status).toBe("completed");
    expect(doneRow?.shots[0].greyboxAssetId).toBeTruthy();
    expect(doneRow?.shots[0].firstFrameAssetId).toBe("asset-sb-1");
    expect(doneRow?.shots[0].type).toBe("previs_video");
    expect(fixture.depthCalls.preflight).toBe(1);
    expect(fixture.depthCalls.upload).toBe(1);
    expect(fixture.depthCalls.uploadedBytes).toBeGreaterThan(100);
    expect(fixture.depthCalls.submit).toBe(1);
    expect(fixture.depthCalls.poll).toBe(1);
  }, 30000);
});
