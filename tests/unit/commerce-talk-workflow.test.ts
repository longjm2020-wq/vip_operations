import { readFileSync } from "node:fs";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { createStudio } from "../../packages/aigc-engine/index.mjs";
// @ts-expect-error 复用内部 ESM 模块（无独立 d.mts）
import { inspectCozyClayProject } from "../../packages/aigc-engine/vendor/shared/cozyclay.mjs";
import { buildCozyClayProjectV5 } from "../../packages/aigc-engine/vendor/shared/cozyclay-export.mjs";
// @ts-expect-error 复用内部 ESM 模块（无独立 d.mts）
import { referenceDownloadOwner } from "../../packages/aigc-engine/vendor/cloud/media-references.mjs";
import {
  advanceWorkflowInputSchema,
  applySourceVideoMetaToAssetsConfig,
  createWorkflowInputSchema,
  inferWorkflowAspectRatio,
  magi2VideoModelSpec,
  normalizeWorkflowDurationSec,
  recommendedScriptModels,
  updateWorkflowInputSchema,
  workflowShotSchema,
} from "../../packages/contracts/src/commerce-talk-workflow.js";
import {
  parseFfmpegVideoMeta,
  pickSupportedVideoDuration,
  prepareWorkflowVideoReferenceImages,
} from "../../apps/api/src/modules/aigc/commerce-talk-workflow.js";
import {
  classifyWorkflowLlmFailure,
  executeWithWorkflowLlmFallback,
  prioritizeWorkflowLlmCandidates,
  WorkflowLlmCallError,
  type WorkflowLlmCandidate,
} from "../../apps/api/src/modules/aigc/workflow-llm-router.js";

describe("服装口播爆款复刻工作流契约与 CozyClay 导出", () => {
  it("导出的 CozyClay v5 工程严格通过 inspectCozyClayProject 校验", () => {
    const exported = buildCozyClayProjectV5({
      workflowId: "wf-demo-001",
      title: "秋冬大衣爆款口播复刻",
      characters: [
        { id: "char_host", name: "周总主播" },
        { id: "char_model", name: "穿搭模特" },
      ],
      props: [{ id: "prop_coat", name: "羊绒大衣", note: "驼色长款" }],
      shots: [
        {
          id: "S01",
          title: "开场痛点钩子",
          type: "talking_head",
          caption: "秋冬选大衣最怕压身高，这款版型直接拉长比例。",
          camera: "中景正机位",
          action: "主播手拿大衣展示肩线",
          props: "羊绒大衣",
          scene: "现代极简服装展厅",
          characterNames: ["周总主播"],
          durationSec: 5,
        },
        {
          id: "S02",
          title: "转身走位展示",
          type: "previs_video",
          caption: "侧身看下摆垂坠感，走路带风不显臃肿。",
          camera: "缓慢横移跟拍",
          action: "模特穿大衣转身走两步",
          props: "羊绒大衣",
          scene: "现代极简服装展厅",
          characterNames: ["穿搭模特"],
          durationSec: 6,
        },
      ],
    });

    const inspected = inspectCozyClayProject(JSON.stringify(exported));
    expect(inspected.name).toBe("秋冬大衣爆款口播复刻");
    expect(inspected.shots).toHaveLength(2);
    expect(inspected.shots[0].id).toBe("S01");
    expect(inspected.shots[0].startFrame).toBe(0);
    expect(inspected.shots[0].endFrame).toBe(120);
    expect(inspected.shots[1].startFrame).toBe(120);
    expect(inspected.shots[1].endFrame).toBe(264);
    expect(inspected.shots[0].characters[0].name).toBe("周总主播");
    expect(inspected.shots[1].characters[0].name).toBe("穿搭模特");
  });

  it("内置推荐脚本模型包含 Gemini 4 Carbon / Neon 与 GPT-6.2 Astra，且包含 Magi-2 视频规格", () => {
    const ids = recommendedScriptModels.map((m) => m.id);
    expect(ids).toContain("runware|google:gemini@4-carbon");
    expect(ids).toContain("runware|google:gemini@4-neon");
    expect(ids).toContain("runware|openai:gpt@6.2-astra");
    expect(magi2VideoModelSpec.id).toBe("magi-2");
    expect(magi2VideoModelSpec.providerCandidates).toContain("agentai");
  });

  it("正确校验工作流创建、人工修改与推进动作契约", () => {
    const created = createWorkflowInputSchema.parse({
      runMode: "assisted",
      sourcePlatform: "douyin",
      sourceUrl: "https://www.douyin.com/video/7400000000000000001",
      autoStart: true,
    });
    expect(created.runMode).toBe("assisted");
    expect(created.sourcePlatform).toBe("douyin");

    const shot = workflowShotSchema.parse({
      id: "S01",
      order: 1,
      type: "talking_head",
      caption: "这款风衣上身非常挺括。",
      durationSec: 5,
    });
    const patched = updateWorkflowInputSchema.parse({
      runMode: "auto",
      modelConfig: {
        deconstructModel: "runware|google:gemini@4-neon",
        scriptModel: "runware|openai:gpt@6.2-astra",
        videoModel: "agentai|seedance-2-5",
      },
      shots: [shot],
    });
    expect(patched.runMode).toBe("auto");
    expect(patched.shots).toHaveLength(1);

    expect(
      advanceWorkflowInputSchema.parse({ action: "auto_finish" }).action,
    ).toBe("auto_finish");
  });

  it("浏览器插件 Manifest V3 配置完整且覆盖抖音与小红书", () => {
    const manifestPath = resolve(
      process.cwd(),
      "apps/browser-extension/manifest.json",
    );
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as {
      manifest_version: number;
      permissions: string[];
      host_permissions: string[];
    };
    expect(manifest.manifest_version).toBe(3);
    expect(manifest.permissions).toContain("contextMenus");
    expect(manifest.host_permissions).toContain("https://*.douyin.com/*");
    expect(manifest.host_permissions).toContain("https://*.xiaohongshu.com/*");
  });

  it("在首选模型无余额（HTTP 402）时跳过同渠道并自动路由到可用渠道模型", async () => {
    const candidates: WorkflowLlmCandidate[] = [
      {
        spec: "runware|google:gemini@4-neon",
        providerKey: "runware",
        provider: "runware",
        modelId: "google:gemini@4-neon",
        label: "Gemini 4 Neon（Runware）",
        endpoint: "https://api.runware.ai/v1/chat/completions",
        apiKey: "rw-key",
        visionLikely: true,
      },
      {
        spec: "runware|openai:gpt@6.2-astra",
        providerKey: "runware",
        provider: "runware",
        modelId: "openai:gpt@6.2-astra",
        label: "GPT-6.2 Astra（Runware）",
        endpoint: "https://api.runware.ai/v1/chat/completions",
        apiKey: "rw-key",
        visionLikely: true,
      },
      {
        spec: "agentai|qwen-vl-max",
        providerKey: "agentai",
        provider: "agentai",
        modelId: "qwen-vl-max",
        label: "Qwen VL Max（AgentAI）",
        endpoint: "https://agentai.token6688.com/v1/chat/completions",
        apiKey: "ag-key",
        visionLikely: true,
      },
      {
        spec: "bailian|deepseek-v4.1-flash-1017",
        providerKey: "bailian",
        provider: "bailian",
        modelId: "deepseek-v4.1-flash-1017",
        label: "DeepSeek V4.1 Flash（阿里云百炼）",
        endpoint: "https://dashscope.example/v1/chat/completions",
        apiKey: "bl-key",
        visionLikely: false,
      },
    ];

    const attempted: string[] = [];
    const routed = await executeWithWorkflowLlmFallback(
      candidates,
      "runware|google:gemini@4-neon",
      true,
      async (candidate) => {
        attempted.push(candidate.spec);
        if (candidate.providerKey === "runware") {
          throw new WorkflowLlmCallError(
            "Insufficient credits",
            402,
            '{"error":{"message":"Insufficient credits"}}',
            classifyWorkflowLlmFailure(402, '{"error":{"message":"Insufficient credits"}}'),
          );
        }
        return { summary: "ok" };
      },
    );

    expect(attempted).toEqual([
      "runware|google:gemini@4-neon",
      "agentai|qwen-vl-max",
    ]);
    expect(routed.candidate.spec).toBe("agentai|qwen-vl-max");
    expect(routed.switchedFrom).toEqual({
      spec: "runware|google:gemini@4-neon",
      reason: "账户余额不足（HTTP 402）",
    });
  });

  it("多模态拆解优先路由到视觉模型，限流 429 时继续尝试下一候选并汇总全失败错误", async () => {
    const candidates: WorkflowLlmCandidate[] = [
      {
        spec: "bailian|deepseek-v4.1-flash-1017",
        providerKey: "bailian",
        provider: "bailian",
        modelId: "deepseek-v4.1-flash-1017",
        label: "DeepSeek（百炼）",
        endpoint: "https://bailian.example/v1",
        apiKey: "k1",
        visionLikely: false,
      },
      {
        spec: "relay:s1|gemini-2.5-pro",
        providerKey: "relay:s1",
        provider: "relay",
        modelId: "gemini-2.5-pro",
        label: "Gemini 2.5 Pro（中转站）",
        endpoint: "https://relay.example/v1",
        apiKey: "k2",
        visionLikely: true,
      },
    ];

    const prioritized = prioritizeWorkflowLlmCandidates(candidates, undefined, true);
    expect(prioritized[0].spec).toBe("relay:s1|gemini-2.5-pro");

    expect(classifyWorkflowLlmFailure(429, "Rate limit exceeded")).toBe("model_unavailable");
    expect(classifyWorkflowLlmFailure(400, "余额不足")).toBe("channel_exhausted");

    const routed = await executeWithWorkflowLlmFallback(
      candidates,
      "relay:s1|gemini-2.5-pro",
      true,
      async (candidate) => {
        if (candidate.spec === "relay:s1|gemini-2.5-pro") {
          throw new WorkflowLlmCallError("Rate limited", 429, "Rate limited", "model_unavailable");
        }
        return { ok: true };
      },
    );
    expect(routed.candidate.spec).toBe("bailian|deepseek-v4.1-flash-1017");

    await expect(
      executeWithWorkflowLlmFallback(candidates, undefined, true, async () => {
        throw new WorkflowLlmCallError("Down", 503, "Down", classifyWorkflowLlmFailure(503, "Down"));
      }),
    ).rejects.toThrow("所有可用模型渠道均调用失败");
  });

  it("支持登记外部直传媒体资产元数据而不重复写盘", async () => {
    const dir = mkdtempSync(join(tmpdir(), "xuti-wf-store-"));
    let snapshot: any;
    const studio = await createStudio({
      config: { dataDir: dir },
      persistence: {
        readState: async () => {
          if (!snapshot) throw Object.assign(Error("empty"), { code: "ENOENT" });
          return snapshot;
        },
        writeState: async (data: any) => {
          snapshot = structuredClone(data);
        },
        hydrate: async () => {},
      },
      users: [{ id: "1", username: "u1", displayName: "U1", role: "operator" }],
    });

    try {
      const assetId = "11111111-1111-4111-8111-111111111111";
      const res = await studio.store.registerExternalAsset({
        id: assetId,
        name: "demo-ref.mp4",
        kind: "workflow_referenceVideo",
        mime: "video/mp4",
        size: 1024 * 512,
        ownerId: "1",
        projectId: "22222222-2222-4222-8222-222222222222",
      });
      expect(res).toMatchObject({
        path: assetId,
        name: "demo-ref.mp4",
        size: 1024 * 512,
        kind: "workflow_referenceVideo",
        mime: "video/mp4",
      });
      expect(studio.store.getAssetMetadata(assetId)).toMatchObject({
        id: assetId,
        storageName: `${assetId}.bin`,
        ownerId: "1",
      });
    } finally {
      studio.stop();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("自动识别视频源画幅比例（含旋转角校正）与时长，并在未自定义时默认优先、自定义后不覆盖", () => {
    expect(inferWorkflowAspectRatio(1080, 1920)).toBe("9:16");
    expect(inferWorkflowAspectRatio(1920, 1080)).toBe("16:9");
    expect(inferWorkflowAspectRatio(1080, 1440)).toBe("3:4");
    expect(inferWorkflowAspectRatio(1440, 1080)).toBe("4:3");
    expect(inferWorkflowAspectRatio(1080, 1080)).toBe("1:1");
    expect(inferWorkflowAspectRatio(886, 1920)).toBe("9:16");
    expect(normalizeWorkflowDurationSec(33.6)).toBe(34);

    // 普通横屏 FFmpeg 输出（需跳过 0x31637661 等 16 进制编码标识）
    const landscapeMeta = parseFfmpegVideoMeta(`
      Duration: 00:00:34.42, start: 0.000000, bitrate: 3200 kb/s
      Stream #0:0(und): Video: h264 (High) (avc1 / 0x31637661), yuv420p, 1920x1080 [SAR 1:1 DAR 16:9], 30 fps
    `);
    expect(landscapeMeta).toEqual({
      width: 1920,
      height: 1080,
      aspectRatio: "16:9",
      durationSec: 34.42,
    });

    // 带旋转角的手机竖拍视频（1920x1080 + rotate: 90 / rotation of -90 degrees -> 1080x1920 / 9:16）
    const rotatedMeta = parseFfmpegVideoMeta(`
      Duration: 00:01:02.10, start: 0.000000
      Stream #0:0: Video: hevc, yuv420p, 1920x1080, 29.97 fps
      Metadata:
        rotate          : 90
      Side data:
        displaymatrix: rotation of -90.00 degrees
    `);
    expect(rotatedMeta).toEqual({
      width: 1080,
      height: 1920,
      aspectRatio: "9:16",
      durationSec: 62.1,
    });

    // 未自定义时优先采用视频源规格
    const synced = applySourceVideoMetaToAssetsConfig(
      { aspectRatio: "9:16", targetDurationSec: 20 },
      landscapeMeta,
    );
    expect(synced.aspectRatio).toBe("16:9");
    expect(synced.targetDurationSec).toBe(34);
    expect(synced.aspectRatioCustom).toBe(false);
    expect(synced.targetDurationCustom).toBe(false);
    expect(synced.sourceVideoMeta).toEqual(landscapeMeta);

    // 用户自定义后不覆盖自定义值，同时保留/更新最新视频源元信息并支持取消自定义标记恢复
    const customPreserved = applySourceVideoMetaToAssetsConfig(
      {
        aspectRatio: "1:1",
        aspectRatioCustom: true,
        targetDurationSec: 45,
        targetDurationCustom: true,
      },
      landscapeMeta,
    );
    expect(customPreserved.aspectRatio).toBe("1:1");
    expect(customPreserved.targetDurationSec).toBe(45);
    expect(customPreserved.sourceVideoMeta).toEqual(landscapeMeta);

    const restored = applySourceVideoMetaToAssetsConfig(
      {
        ...customPreserved,
        aspectRatioCustom: false,
        targetDurationCustom: false,
      },
      landscapeMeta,
    );
    expect(restored.aspectRatio).toBe("16:9");
    expect(restored.targetDurationSec).toBe(34);
  });

  it("为百炼与 AgentAI 分镜视频准备合规参考图（含 HTTPS 签名链接、公共参考图补齐、小图放大与时长对齐）", async () => {
    const dir = mkdtempSync(join(tmpdir(), "xuti-wf-video-refs-"));
    let snapshot: any;
    const studio = await createStudio({
      config: {
        dataDir: dir,
        publicBaseUrl: "https://website.test",
        sessionSecret: "test-signing-key",
      },
      persistence: {
        readState: async () => {
          if (!snapshot) throw Object.assign(Error("empty"), { code: "ENOENT" });
          return snapshot;
        },
        writeState: async (data: any) => {
          snapshot = structuredClone(data);
        },
        hydrate: async () => {},
      },
      users: [{ id: "1", username: "u1", displayName: "U1", role: "operator" }],
    });

    try {
      const tinyPng = await sharp({
        create: { width: 160, height: 160, channels: 3, background: "white" },
      })
        .png()
        .toBuffer();
      const normalPng = await sharp({
        create: { width: 320, height: 480, channels: 3, background: "black" },
      })
        .png()
        .toBuffer();

      const bailianUrls = await prepareWorkflowVideoReferenceImages({
        studio,
        route: {
          protocol: "bailian",
          model: { inputMode: "references", maxImages: 9, minImageSide: 256 },
        },
        workflowId: "wf-101",
        ownerId: "1",
        shotId: "S01",
        primaryBuffers: [tinyPng],
        fallbackBuffers: [normalPng],
      });
      expect(bailianUrls).toHaveLength(2);
      for (const href of bailianUrls) {
        const parsed = new URL(href);
        expect(parsed.protocol).toBe("https:");
        expect(parsed.pathname).toMatch(
          /^\/api\/v1\/aigc\/generation-reference\//,
        );
        const assetId = parsed.pathname.split("/").pop()!;
        const owner = referenceDownloadOwner(
          studio.store,
          studio.config,
          assetId,
          parsed.searchParams,
        );
        expect(owner).toBe("1");
        const loaded = await studio.store.readAsset(assetId);
        const meta = await sharp(loaded!.buffer).metadata();
        expect(Math.min(meta.width || 0, meta.height || 0)).toBeGreaterThanOrEqual(
          256,
        );
      }

      const agentaiUris = await prepareWorkflowVideoReferenceImages({
        studio,
        route: {
          protocol: "agentai",
          model: { inputMode: "references", maxImages: 9, minImageSide: 300 },
        },
        workflowId: "wf-101",
        ownerId: "1",
        shotId: "S01",
        primaryBuffers: [tinyPng],
        fallbackBuffers: [normalPng],
      });
      expect(agentaiUris).toHaveLength(2);
      expect(
        agentaiUris.every((uri) => uri.startsWith("data:image/jpeg;base64,")),
      ).toBe(true);
      const enlargedBuf = Buffer.from(
        agentaiUris[0].slice("data:image/jpeg;base64,".length),
        "base64",
      );
      const enlargedMeta = await sharp(enlargedBuf).metadata();
      expect(
        Math.min(enlargedMeta.width || 0, enlargedMeta.height || 0),
      ).toBeGreaterThanOrEqual(300);

      expect(
        pickSupportedVideoDuration([4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15], 4),
      ).toBe(4);
      expect(pickSupportedVideoDuration([3, 4, 5, 6, 8, 10, 12, 15], 7)).toBe(8);
      expect(pickSupportedVideoDuration([10], 4)).toBe(10);
      expect(pickSupportedVideoDuration([30], 5)).toBe(30);
    } finally {
      studio.stop();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
