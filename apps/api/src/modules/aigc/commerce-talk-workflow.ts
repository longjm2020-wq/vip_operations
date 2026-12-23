import { createHash, randomUUID } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdtemp, readFile, rm, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import Busboy from "busboy";
import type { Request, Response } from "express";
import JSZip from "jszip";
import sharp from "sharp";
import { z } from "zod";
import type { Studio } from "../../../../../packages/aigc-engine/index.mjs";
// @ts-expect-error 复用内部 ESM 模块（无独立 d.mts）
import { inspectCozyClayProject } from "../../../../../packages/aigc-engine/vendor/shared/cozyclay.mjs";
import { buildCozyClayProjectV5 } from "../../../../../packages/aigc-engine/vendor/shared/cozyclay-export.mjs";
import {
  imageCatalog,
  imageRouteConfigured,
  keyframeImageBody,
  keyframeImageRoute,
  pollKeyframe,
  submitKeyframe,
  // @ts-expect-error 复用内部 ESM 模块（无独立 d.mts）
} from "../../../../../packages/aigc-engine/vendor/cloud/image-provider.mjs";
import {
  pollVideo,
  preflightAgentAiVideo,
  selectVideoRoute,
  submitVideo,
  videoCatalog,
  videoKey,
  // @ts-expect-error 复用内部 ESM 模块（无独立 d.mts）
} from "../../../../../packages/aigc-engine/vendor/cloud/video-providers.mjs";
import {
  uploadAgentAiMediaFile,
  // @ts-expect-error 复用内部 ESM 模块（无独立 d.mts）
} from "../../../../../packages/aigc-engine/vendor/cloud/agentai-media.mjs";
import {
  referenceDownloadUrl,
  // @ts-expect-error 复用内部 ESM 模块（无独立 d.mts）
} from "../../../../../packages/aigc-engine/vendor/cloud/media-references.mjs";
import {
  RUNNINGHUB_DEPTH_WORKFLOW_ID,
  RunningHubDepthClient,
  // @ts-expect-error 复用内部 ESM 模块（无独立 d.mts）
} from "../../../../../packages/aigc-engine/vendor/cloud/runninghub-depth.mjs";
import {
  depthOutputUrl,
  // @ts-expect-error 复用内部 ESM 模块（无独立 d.mts）
} from "../../../../../packages/aigc-engine/vendor/cloud/depth-jobs.mjs";
import {
  type CloudDepthEngineUsed,
  renderDepthGreyboxFromImage,
  renderDepthGreyboxFromVideo,
} from "./cloud-depth.js";
import { bailianCommerceVoiceModels } from "../../../../../packages/contracts/src/bailian-commerce-voice.js";
import { bailianSystemSpeechVoices } from "../../../../../packages/contracts/src/assistant-voice.js";
import {
  advanceWorkflowInputSchema,
  aiEditWorkflowInputSchema,
  applySourceVideoMetaToAssetsConfig,
  createWorkflowInputSchema,
  inferWorkflowAspectRatio,
  normalizeWorkflowDurationSec,
  smartCreateWorkflowInputSchema,
  updateWorkflowInputSchema,
  workflowActiveStages,
  workflowDeconstructSchema,
  workflowEffects,
  workflowFilters,
  workflowMotions,
  workflowPolishColorGrades,
  workflowPolishConfigSchema,
  workflowPolishPresets,
  workflowShotPostEditSchema,
  workflowShotSchema,
  workflowSubtitleStyles,
  workflowTransitions,
  workflowVoiceEmotionPresets,
  type SmartCreateWorkflowInput,
  type WorkflowAspectRatio,
  type WorkflowAssetsConfig,
  type WorkflowCozyClayState,
  type WorkflowDeconstructData,
  type WorkflowModelConfig,
  type WorkflowPolishConfig,
  type WorkflowRunMode,
  type WorkflowShot,
  type WorkflowSourceVideoMeta,
  type WorkflowStage,
} from "../../../../../packages/contracts/src/commerce-talk-workflow.js";
import {
  db,
  one,
  rows,
  type Row,
} from "../../../../../packages/database/src/index.js";
import { aiFetch } from "../../ai-metering.js";
import { isAiHubMixBaseUrl } from "../../../../../packages/contracts/src/smart-models.js";
import { routeDirectorChat } from "./director-chat.js";
import { resolveAigcKnowledgeContext } from "./aigc-knowledge.js";
import type { AigcKnowledgeHitSummary } from "../../../../../packages/contracts/src/aigc-knowledge.js";
import { trySubscription } from "../../subscription-inference.js";
import { setCurrentAiUser } from "../../ai-user-context.js";
import { fail, parse, requirePermission, type Actor } from "../../core.js";
import { decryptSecret, encryptionReady } from "../analytics/secrets.js";
import { activeActor } from "../auth/service.js";
import { runMedia } from "../workspace/agent-media.js";
import {
  renderWorkflowVideo,
  type WorkflowRenderSegment,
} from "../workspace/commerce-video-render.js";
import {
  buildAfterEffectsScript,
  buildHeuristicPostEditPlan,
  buildJianyingDraftFiles,
  sanitizeAiPostEditResponse,
} from "../workspace/workflow-post-edit.js";
import { listRelayStations } from "../workspace/smart-models.js";
import {
  classifyWorkflowLlmFailure,
  executeWithWorkflowLlmFallback,
  isLikelyVisionModel,
  WorkflowLlmCallError,
  type WorkflowLlmCandidate,
  type WorkflowLlmRoutedResult,
} from "./workflow-llm-router.js";
import { commerceFalConfigured } from "./commerce-fal.js";
import {
  advanceBailianCommerceSpeech,
  bailianCommerceVoiceCatalog,
  currentBailianCommerceVoices,
  listBailianCommerceVoices,
} from "./bailian-commerce-voice.js";
import {
  getBailianVoiceConnection,
  synthesizeBailianSystemSpeech,
} from "./bailian-voice-provider.js";
import { planWorkflowVoiceDirections } from "./voice-director.js";
import { findReadyLocalPythonDevice } from "../workspace/desktop-local-script.js";
import {
  commercePresenterOptions,
  readCommercePresenterVideo,
  startCommercePresenterVideo,
} from "./commerce-presenter.js";
import type { Context } from "../../core.js";
import { commerceProduct, commerceProductImage } from "./commerce-products.js";
import {
  CHARACTER_FACE_LOCK_NEGATIVES,
  buildCharacterFaceLockDirective,
  characterAnglePromptHint,
  listDigitalHumanCharacters,
  loadDigitalHumanCharactersByIds,
  pickCharacterViewAssetIds,
} from "./digital-human-characters.js";
import { maxAssetBytes } from "./persistence.js";
import { downloadPublicReference } from "./public-reference-download.js";

const workflowPrefix = "/api/v1/aigc/commerce-video/workflows";
const assetUrl = (assetId?: string) =>
  assetId ? `/api/v1/aigc/assets/${assetId}` : undefined;

/** 根据视频模型支持的时长列表选择最接近目标秒数的合法时长 */
export function pickSupportedVideoDuration(
  durations: number[] | undefined,
  desiredSec: number,
): number {
  const target = Math.max(1, Math.round(Number(desiredSec) || 5));
  if (!Array.isArray(durations) || durations.length === 0) {
    return Math.max(4, Math.min(15, target));
  }
  const valid = durations.filter((d) => Number.isFinite(d) && d > 0);
  if (valid.length === 0) {
    return Math.max(4, Math.min(15, target));
  }
  let best = valid[0];
  let bestDiff = Math.abs(best - target);
  for (const d of valid.slice(1)) {
    const diff = Math.abs(d - target);
    if (diff < bestDiff || (diff === bestDiff && d > best)) {
      best = d;
      bestDiff = diff;
    }
  }
  return best;
}

/** 收集工作流公共参考图（服装 + 补充角色 + 道具 + 场景 + 绑定商品主图） */
async function collectWorkflowBaseRefBuffers(
  studio: Studio,
  actor: Actor,
  assetsConfig: Partial<WorkflowAssetsConfig>,
): Promise<Buffer[]> {
  const buffers: Buffer[] = [];
  for (const item of [
    ...(assetsConfig.garments || []).slice(0, 2),
    ...(assetsConfig.characters || []).slice(0, 2),
    ...(assetsConfig.props || []).slice(0, 2),
    ...(assetsConfig.scenes || []).slice(0, 1),
  ]) {
    const loaded = await studio.store.readAsset(item.assetId);
    if (loaded?.buffer) buffers.push(loaded.buffer);
  }
  if (assetsConfig.productId && assetsConfig.productImageIds?.length) {
    const product = await commerceProduct(actor, assetsConfig.productId).catch(
      () => undefined,
    );
    if (product) {
      for (const pid of assetsConfig.productImageIds.slice(0, 2)) {
        const p = product.images.find((img) => img.id === pid);
        if (p) {
          const img = await commerceProductImage(p.source, product.tableId).catch(
            () => undefined,
          );
          if (img?.content) buffers.push(img.content);
        }
      }
    }
  }
  return buffers;
}

/** 视频模型素材要求画像，供前端动态提示与后端自动准备参考素材 */
export interface WorkflowVideoModelMaterialSpec {
  supportedModes: string[];
  minImages: number;
  maxImages: number;
  minImageSide: number;
  maxImageBytesMb: number;
  supportsGreyboxVideo: boolean;
  supportsReferenceVideo: boolean;
  maxReferenceVideos: number;
  supportsReferenceAudio: boolean;
  maxReferenceAudios: number;
  supportsFirstLastFrame: boolean;
  aspects: string[];
  requirementSummary: string;
}

/** 构造单个视频模型的标准化素材要求画像 */
export function buildWorkflowVideoModelMaterialSpec(params: {
  providerId: string;
  model: {
    id?: string;
    model?: string;
    durations?: number[];
    maxImages?: number;
    maxBytes?: number;
    minImageSide?: number;
    resolutions?: string[];
    aspects?: string[];
    inputMode?: string;
    mediaReferences?: {
      video?: { maxFiles?: number } | unknown;
      audio?: { maxFiles?: number } | unknown;
    };
  };
  agentaiParamSchema?: Record<string, Record<string, any>> | null;
}): WorkflowVideoModelMaterialSpec {
  const { providerId, model, agentaiParamSchema } = params;
  const maxImages = Math.max(1, Number(model.maxImages || 9));
  const minImageSide = Math.max(0, Number(model.minImageSide || 256));
  const maxImageBytesMb = Math.max(
    1,
    Math.round((Number(model.maxBytes) || 20 * 1024 * 1024) / 1024 / 1024),
  );
  const aspects = Array.isArray(model.aspects) && model.aspects.length
    ? model.aspects
    : ["9:16", "16:9"];
  const bailianVideoRef = model.mediaReferences?.video as
    | { maxFiles?: number }
    | undefined;
  const bailianAudioRef = model.mediaReferences?.audio as
    | { maxFiles?: number }
    | undefined;
  const agentaiVideoMax = Number(
    agentaiParamSchema?.videos?.max_items_by_mode?.reference ??
      agentaiParamSchema?.videos?.max_items ??
      0,
  );
  const agentaiAudioMax = Number(
    agentaiParamSchema?.audios?.max_items_by_mode?.reference ??
      agentaiParamSchema?.audios?.max_items ??
      0,
  );
  const supportsReferenceVideo =
    (providerId === "bailian" && Boolean(bailianVideoRef)) ||
    (providerId === "agentai" && agentaiVideoMax > 0);
  const supportsReferenceAudio =
    (providerId === "bailian" && Boolean(bailianAudioRef)) ||
    (providerId === "agentai" && agentaiAudioMax > 0);
  const maxReferenceVideos =
    providerId === "agentai"
      ? Math.max(0, agentaiVideoMax)
      : providerId === "bailian" && bailianVideoRef
        ? Math.max(1, Number(bailianVideoRef.maxFiles || 1))
        : 0;
  const maxReferenceAudios =
    providerId === "agentai"
      ? Math.max(0, agentaiAudioMax)
      : providerId === "bailian" && bailianAudioRef
        ? Math.max(1, Number(bailianAudioRef.maxFiles || 1))
        : 0;
  const supportsGreyboxVideo = supportsReferenceVideo;

  let supportedModes: string[];
  if (providerId === "agentai") {
    const schemaModes = agentaiParamSchema?.mode?.enum;
    supportedModes =
      Array.isArray(schemaModes) && schemaModes.length > 0
        ? schemaModes.filter((m) =>
            ["text-to-video", "first-frame", "first-last", "reference"].includes(
              m,
            ),
          )
        : ["text-to-video", "first-frame", "reference"];
    if (!supportedModes.length) {
      supportedModes = ["reference"];
    }
  } else if (providerId === "sanbao") {
    supportedModes = ["reference"];
  } else if (providerId === "bailian") {
    supportedModes =
      model.inputMode === "first-frame" ? ["first-frame"] : ["reference"];
  } else {
    supportedModes = ["first-frame", "reference"];
  }

  const supportsTextToVideo = supportedModes.includes("text-to-video");
  const supportsFirstFrame = supportedModes.includes("first-frame");
  const supportsFirstLastFrame = supportedModes.includes("first-last");
  const minImages = supportsTextToVideo
    ? 0
    : supportsFirstFrame || providerId === "sanbao" || providerId === "xai"
      ? 1
      : 2;

  const modeLabels: string[] = [];
  if (supportsTextToVideo) modeLabels.push("文生");
  if (supportsFirstFrame) modeLabels.push("首帧");
  if (supportsFirstLastFrame) modeLabels.push("首尾帧");
  if (supportedModes.includes("reference")) modeLabels.push("多图参考");

  const mediaHints: string[] = [];
  if (supportsReferenceVideo && maxReferenceVideos > 0) {
    mediaHints.push(
      providerId === "bailian"
        ? `灰模视频（≤${maxReferenceVideos}段）`
        : `参考视频（≤${maxReferenceVideos}段）`,
    );
  }
  if (supportsReferenceAudio && maxReferenceAudios > 0) {
    mediaHints.push(`参考音频（≤${maxReferenceAudios}段）`);
  }

  const durations = Array.isArray(model.durations) ? model.durations : [];
  const durHint = durations.length
    ? `${Math.min(...durations)}～${Math.max(...durations)}s`
    : "5～10s";
  const resHint = Array.isArray(model.resolutions) && model.resolutions.length
    ? model.resolutions.join("/")
    : "720p";

  const mediaSuffix = mediaHints.length ? ` + ${mediaHints.join(" + ")}` : "";
  const requirementSummary = `支持${modeLabels.join("/") || "图片参考"}（${minImages}～${maxImages}张）${mediaSuffix} · ${durHint} · ${resHint}${providerId === "sanbao" ? " · 过人脸" : ""}`;

  return {
    supportedModes,
    minImages,
    maxImages,
    minImageSide,
    maxImageBytesMb,
    supportsGreyboxVideo,
    supportsReferenceVideo,
    maxReferenceVideos,
    supportsReferenceAudio,
    maxReferenceAudios,
    supportsFirstLastFrame,
    aspects,
    requirementSummary,
  };
}

/** 构造严格单幅全画幅电影实拍首帧提示词，杜绝多宫格拼图与烧录字幕，并强制锁定角色库人脸 */
export function buildSingleFrameStoryboardPrompt(params: {
  shot: WorkflowShot;
  assetsConfig: Partial<WorkflowAssetsConfig>;
  shotChar?: { name?: string; persona?: string; hasFaceAnchor?: boolean };
  hasRefs: boolean;
  charRefCount?: number;
}): string {
  const { shot, assetsConfig, shotChar, hasRefs, charRefCount = 0 } = params;
  const ratioOrientation =
    assetsConfig.aspectRatio === "16:9" || assetsConfig.aspectRatio === "4:3"
      ? "横屏"
      : assetsConfig.aspectRatio === "1:1"
        ? "方形"
        : "竖屏";
  const angleHint = shot.characterAngle
    ? characterAnglePromptHint(shot.characterAngle)
    : "";
  const coreScene =
    shot.storyboardPrompt || `${shot.camera}，${shot.action}，${shot.scene}`;
  const extraCharRefLabels =
    charRefCount > 1
      ? Array.from({ length: charRefCount - 1 }, (_, i) => `<IMAGE_${i + 2}>`)
      : [];
  const faceLockBlock =
    hasRefs && shotChar && charRefCount > 0
      ? buildCharacterFaceLockDirective({
          name: shotChar.name,
          persona: shotChar.persona,
          faceRefLabel: "<IMAGE_1>",
          extraRefLabels: extraCharRefLabels,
          angle: shot.characterAngle,
        })
      : "";
  return [
    faceLockBlock,
    `单幅全画幅${ratioOrientation}电影级实拍首帧静帧画面（Single Full-Frame Cinematic Still，单镜头唯一画面）：${coreScene}。`,
    assetsConfig.creativeBrief
      ? `视觉基调：${assetsConfig.creativeBrief.slice(0, 180)}。`
      : "",
    angleHint ? `机位与视角：${angleHint}。` : "",
    !faceLockBlock && shotChar?.persona ? `出镜人物特征：${shotChar.persona}。` : "",
    !faceLockBlock && hasRefs ? "严格保持参考人物面部五官与服装材质一致。" : "",
    faceLockBlock ? CHARACTER_FACE_LOCK_NEGATIVES : "",
    "电影级自然光影与细腻真实材质，画面铺满全屏，绝对禁止多宫格/分栏/故事板拼图/上下黑边白边，绝对禁止任何文字、字幕、对白框或水印。",
  ]
    .filter(Boolean)
    .join("");
}

/** 根据目标画幅返回适用于深度视频预演的紧凑尺寸 */
function depthTargetSize(aspectRatio?: string): { width: number; height: number } {
  switch (aspectRatio) {
    case "16:9":
      return { width: 960, height: 544 };
    case "4:3":
      return { width: 768, height: 576 };
    case "3:4":
      return { width: 576, height: 768 };
    case "1:1":
      return { width: 720, height: 720 };
    default:
      return { width: 544, height: 960 };
  }
}

/**
 * 将单幅分镜图通过 FFmpeg 平滑 zoompan 运镜合成为 24fps 基准 MP4，
 * 供 RunningHub Video-Depth-Anything 深度模型直接推理灰模视频。
 */
export async function prepareDepthSourceClipFromImage(
  imageBuffer: Buffer,
  outMp4Path: string,
  opts: {
    durationSec?: number;
    aspectRatio?: string;
    cameraHint?: string;
  } = {},
): Promise<string> {
  const { width, height } = depthTargetSize(opts.aspectRatio);
  const durSec = Math.max(3, Math.min(8, Math.round(opts.durationSec || 5)));
  const fps = 24;
  const totalFrames = durSec * fps;
  const hint = String(opts.cameraHint || "");
  const isPullOut = /拉远|缓拉|后拉|pull\s*out/i.test(hint);
  const isPan = /横移|跟拍|平移|pan/i.test(hint);
  const zExpr = isPullOut
    ? `if(eq(on,0),1.14,max(1.0,zoom-0.0012))`
    : `min(zoom+0.0012,1.14)`;
  const xExpr = isPan
    ? `max(0,min(iw-iw/zoom,(iw-iw/zoom)*on/${totalFrames}))`
    : `iw/2-(iw/zoom/2)`;
  const yExpr = `ih/2-(ih/zoom/2)`;

  const tempDir = await mkdtemp(join(tmpdir(), "xuti-depth-img-"));
  try {
    const imgPath = join(tempDir, "frame.png");
    await sharp(imageBuffer)
      .resize({
        width: width * 2,
        height: height * 2,
        fit: "cover",
        position: "centre",
      })
      .png()
      .toFile(imgPath);
    const vf = `zoompan=z='${zExpr}':x='${xExpr}':y='${yExpr}':d=${totalFrames}:s=${width}x${height}:fps=${fps},format=yuv420p`;
    await runMedia(
      [
        "-y",
        "-loop",
        "1",
        "-i",
        imgPath,
        "-vf",
        vf,
        "-t",
        String(durSec),
        "-an",
        "-c:v",
        "libx264",
        "-preset",
        "veryfast",
        "-crf",
        "24",
        "-movflags",
        "+faststart",
        outMp4Path,
      ],
      undefined,
      90_000,
    );
    return outMp4Path;
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
}

/**
 * 为工作流分镜视频生成符合目标模型协议的参考图列表：
 * - 百炼（bailian）要求无凭据的公网 HTTPS 地址，先规范化后落库并生成限时签名下载链接；
 * - AgentAI / 三宝等协议保留为合规 JPEG Data URI，并按模型 minImageSide 与 maxBytes 自动缩放压缩。
 */
export async function prepareWorkflowVideoReferenceImages(params: {
  studio: Studio;
  route: {
    protocol?: string;
    model?: {
      inputMode?: string;
      maxImages?: number;
      minImageSide?: number;
      maxBytes?: number;
    };
  };
  workflowId: string;
  ownerId: string;
  shotId: string;
  primaryBuffers: Buffer[];
  fallbackBuffers?: Buffer[];
  maxBytes?: number;
}): Promise<string[]> {
  const {
    studio,
    route,
    workflowId,
    ownerId,
    shotId,
    primaryBuffers,
    fallbackBuffers = [],
  } = params;
  const maxRefs =
    route.model?.inputMode === "first-frame"
      ? 1
      : Math.min(4, Math.max(1, route.model?.maxImages || 4));
  const selected = [...primaryBuffers, ...fallbackBuffers].slice(0, maxRefs);
  const minSide = Math.max(
    route.protocol === "bailian" ? 256 : 0,
    route.model?.minImageSide || 0,
  );
  const rawLimit = params.maxBytes ?? route.model?.maxBytes ?? 20 * 1024 * 1024;
  const safeMaxBytes = Math.max(200 * 1024, Math.floor(rawLimit * 0.88));
  const results: string[] = [];

  for (let idx = 0; idx < selected.length; idx++) {
    let targetEdge = 1600;
    let quality = 84;
    let jpegBuf = await sharp(selected[idx])
      .resize({
        width: targetEdge,
        height: targetEdge,
        fit: "inside",
        withoutEnlargement: true,
      })
      .jpeg({ quality })
      .toBuffer();
    let meta = await sharp(jpegBuf).metadata();

    while (jpegBuf.length > safeMaxBytes && quality > 50) {
      targetEdge = Math.max(Math.max(minSide, 640), Math.round(targetEdge * 0.8));
      quality = Math.max(50, quality - 10);
      jpegBuf = await sharp(selected[idx])
        .resize({
          width: targetEdge,
          height: targetEdge,
          fit: "inside",
          withoutEnlargement: true,
        })
        .jpeg({ quality })
        .toBuffer();
      meta = await sharp(jpegBuf).metadata();
    }

    if (
      minSide > 0 &&
      meta.width &&
      meta.height &&
      Math.min(meta.width, meta.height) < minSide
    ) {
      const scale = minSide / Math.min(meta.width, meta.height);
      jpegBuf = await sharp(jpegBuf)
        .resize({
          width: Math.ceil(meta.width * scale),
          height: Math.ceil(meta.height * scale),
          fit: "fill",
          withoutEnlargement: false,
        })
        .jpeg({ quality: 86 })
        .toBuffer();
      meta = await sharp(jpegBuf).metadata();
    }

    if (route.protocol === "bailian") {
      const ratio =
        meta.width && meta.height ? meta.width / meta.height : 0;
      if (
        !meta.width ||
        !meta.height ||
        Math.min(meta.width, meta.height) < 256 ||
        Math.max(meta.width, meta.height) > 5760 ||
        ratio < 0.4 ||
        ratio > 2.5 ||
        jpegBuf.length > 30 * 1024 * 1024
      ) {
        throw Error(
          "百炼参考图须为 256～5760 像素、宽高比 0.4～2.5，单张不超过 30MB",
        );
      }
      const saved = await studio.store.putAsset({
        buffer: jpegBuf,
        name: `workflow-bailian-ref-${shotId}-${idx + 1}.jpg`,
        kind: "referenceImage",
        mime: "image/jpeg",
        ownerId,
        projectId: workflowId,
        source: "commerce-workflow-bailian-reference",
      });
      results.push(
        referenceDownloadUrl(
          studio.config,
          saved.path,
          workflowId,
          Date.now(),
          2 * 3600,
        ),
      );
    } else {
      results.push(`data:image/jpeg;base64,${jpegBuf.toString("base64")}`);
    }
  }
  return results;
}

export interface WorkflowAssetTransfer {
  presignPut: (
    assetId: string,
    mime: string,
    size: number,
  ) => Promise<{ uploadUrl: string; objectKey: string } | undefined>;
  verifyUploaded: (
    assetId: string,
    expectedSize: number,
  ) => Promise<{ size: number; objectKey: string }>;
}

const allowedWorkflowUploadSlots = new Set([
  "referenceVideo",
  "character",
  "prop",
  "scene",
  "garment",
  "storyboard",
  "cozyclayProject",
  "greybox",
  "firstFrame",
  "lastFrame",
  "audio",
  "shotRefVideo",
  "shotRefAudio",
]);

/** 将已入库的媒体资产绑定到指定工作流槽位并持久化更新 */
async function bindWorkflowAssetSlot(
  workflow: Row,
  asset: { path: string; name: string },
  slot: string,
  label: string,
  shotId: string,
  note?: string,
  cozyclayMeta?: ReturnType<typeof inspectCozyClayProject>,
  sourceVideoMeta?: WorkflowSourceVideoMeta,
) {
  let assetsConfig = {
    ...(workflow.assets_config || {}),
  } as WorkflowAssetsConfig;
  const shots = ([...(workflow.shots || [])] as WorkflowShot[]);
  const cozyclayState = {
    ...(workflow.cozyclay_state || {}),
  } as WorkflowCozyClayState;
  let referenceAssetId = workflow.reference_asset_id as string | null;

  if (slot === "referenceVideo") {
    referenceAssetId = asset.path;
    if (sourceVideoMeta) {
      assetsConfig = applySourceVideoMetaToAssetsConfig(
        assetsConfig,
        sourceVideoMeta,
      ) as WorkflowAssetsConfig;
    }
  } else if (
    slot === "character" ||
    slot === "prop" ||
    slot === "scene" ||
    slot === "garment"
  ) {
    const key =
      slot === "character"
        ? "characters"
        : slot === "prop"
          ? "props"
          : slot === "scene"
            ? "scenes"
            : "garments";
    const list = Array.isArray(assetsConfig[key]) ? [...assetsConfig[key]] : [];
    list.push({
      id: randomUUID(),
      name: label,
      assetId: asset.path,
      note: note || undefined,
    });
    assetsConfig[key] = list;
  } else if (slot === "cozyclayProject" && cozyclayMeta) {
    cozyclayState.importedProjectAssetId = asset.path;
    cozyclayState.importedProjectName = cozyclayMeta.name;
    cozyclayState.importedShots = cozyclayMeta.shots;
    cozyclayState.skipped = false;
  } else if (
    shotId &&
    [
      "storyboard",
      "greybox",
      "firstFrame",
      "lastFrame",
      "audio",
      "shotRefVideo",
      "shotRefAudio",
    ].includes(slot)
  ) {
    const idx = shots.findIndex((s) => s.id === shotId);
    if (idx < 0) fail("SHOT_NOT_FOUND", "找不到对应分镜", 404);
    const patch: Partial<WorkflowShot> =
      slot === "storyboard"
        ? { storyboardAssetId: asset.path }
        : slot === "greybox"
          ? { greyboxAssetId: asset.path, type: "previs_video" }
          : slot === "shotRefVideo"
            ? {
                referenceVideoAssetId: asset.path,
                referenceVideoLabel: label.slice(0, 120),
              }
            : slot === "firstFrame"
              ? { firstFrameAssetId: asset.path }
              : slot === "lastFrame"
                ? { lastFrameAssetId: asset.path }
                : slot === "shotRefAudio"
                  ? {
                      audioAssetId: asset.path,
                      audioLabel: label.slice(0, 120),
                      audioSource: "upload",
                      audioVoiceId: undefined,
                      useAudioAsVideoRef: true,
                    }
                  : {
                      audioAssetId: asset.path,
                      audioLabel: label.slice(0, 120),
                      audioSource: "upload",
                      audioVoiceId: undefined,
                    };
    shots[idx] = { ...shots[idx], ...patch };
  }

  const updated = await one(
    db,
    `UPDATE public.commerce_talk_workflows
     SET reference_asset_id=$2::uuid, assets_config=$3::jsonb, shots=$4::jsonb,
         cozyclay_state=$5::jsonb, revision=revision+1, updated_at=now()
     WHERE id=$1::uuid RETURNING *`,
    workflow.id,
    referenceAssetId,
    JSON.stringify(assetsConfig),
    JSON.stringify(shots),
    JSON.stringify(cozyclayState),
  );
  return {
    asset: { id: asset.path, name: asset.name, url: assetUrl(asset.path) },
    workflow: workflowView(updated!),
  };
}

/** 将工作流 ID 与分镜 ID 稳定派生为确定性 UUID，保证对口型/配音幂等 */
function deterministicUuid(seed: string): string {
  const bytes = createHash("sha256").update(seed).digest().subarray(0, 16);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

/** 将数据库行转换为前端安全视图 */
function workflowView(row: Row) {
  const shots = (Array.isArray(row.shots) ? row.shots : []) as WorkflowShot[];
  const assetsConfig = (row.assets_config || {}) as Partial<WorkflowAssetsConfig>;
  const cozyclayState = (row.cozyclay_state || {}) as Partial<WorkflowCozyClayState>;
  const outputUrl = assetUrl(row.output_asset_id || undefined);
  return {
    id: row.id as string,
    title: row.title as string,
    runMode: row.run_mode as WorkflowRunMode,
    stage: row.stage as WorkflowStage,
    sourcePlatform: row.source_platform as string,
    sourceUrl: (row.source_url as string) || undefined,
    sourceMeta: (row.source_meta || {}) as Record<string, unknown>,
    referenceAssetId: (row.reference_asset_id as string) || undefined,
    referenceVideoUrl: assetUrl(row.reference_asset_id || undefined),
    deconstructData: (row.deconstruct_data as WorkflowDeconstructData | null) || undefined,
    assetsConfig: {
      productImageIds: [],
      sceneMode: "smart",
      creativeBrief: "",
      aspectRatio: "9:16",
      targetDurationSec: 20,
      pauseBeforePrevis: true,
      ...assetsConfig,
      characters: (assetsConfig.characters || []).map((c) => ({
        ...c,
        url: assetUrl(c.assetId),
      })),
      props: (assetsConfig.props || []).map((p) => ({
        ...p,
        url: assetUrl(p.assetId),
      })),
      scenes: (assetsConfig.scenes || []).map((s) => ({
        ...s,
        url: assetUrl(s.assetId),
      })),
      garments: (assetsConfig.garments || []).map((g) => ({
        ...g,
        url: assetUrl(g.assetId),
      })),
      sceneKeywords: assetsConfig.sceneKeywords || [],
      propKeywords: assetsConfig.propKeywords || [],
      garmentKeywords: assetsConfig.garmentKeywords || [],
      knowledgeEnabled: assetsConfig.knowledgeEnabled !== false,
      knowledgeNoteIds: Array.isArray(assetsConfig.knowledgeNoteIds)
        ? assetsConfig.knowledgeNoteIds
        : [],
      knowledgeLastHits: Array.isArray(assetsConfig.knowledgeLastHits)
        ? assetsConfig.knowledgeLastHits
        : [],
    },
    modelConfig: (row.model_config || {}) as WorkflowModelConfig,
    shots: shots.map((shot) => ({
      ...shot,
      storyboardUrl: assetUrl(shot.storyboardAssetId),
      greyboxUrl: assetUrl(shot.greyboxAssetId),
      referenceVideoUrl: assetUrl(shot.referenceVideoAssetId),
      firstFrameUrl: assetUrl(shot.firstFrameAssetId),
      lastFrameUrl: assetUrl(shot.lastFrameAssetId),
      audioUrl: assetUrl(shot.audioAssetId),
      clipUrl: assetUrl(shot.clipAssetId),
    })),
    cozyclayState: {
      importedShots: [],
      skipped: false,
      authorized: false,
      ...cozyclayState,
      importedProjectUrl: assetUrl(cozyclayState.importedProjectAssetId),
    },
    maxSpeechCny:
      row.max_speech_cny == null ? undefined : Number(row.max_speech_cny),
    outputAssetId: (row.output_asset_id as string) || undefined,
    videoUrl: outputUrl,
    downloadUrl: outputUrl ? `${outputUrl}?download=1` : undefined,
    message: (row.message as string) || undefined,
    revision: Number(row.revision || 0),
    createdAt: new Date(row.created_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString(),
  };
}

async function ownedWorkflow(actor: Actor, workflowId: string) {
  const row = await one(
    db,
    "SELECT * FROM public.commerce_talk_workflows WHERE id=$1::uuid AND user_id=$2::bigint",
    workflowId,
    actor.id,
  );
  if (!row) fail("NOT_FOUND", "找不到该服装口播工作流", 404);
  return row;
}

/** 汇总全环节可选模型目录（拆解/脚本、分镜图、克隆语音、对口型、视频生成含 Magi-2 动态探测） */
export async function workflowCatalog(studio: Studio, actor: Actor) {
  const [presenterOptions, relayStations] = await Promise.all([
    commercePresenterOptions(studio, actor),
    listRelayStations().catch(() => []),
  ]);
  const falReady = commerceFalConfigured(studio);

  // 1. 拆解与分镜脚本模型目录（仅算力中转站；Runware 与百炼聊天均已移除）
  const scriptModels: Array<{
    id: string;
    label: string;
    provider: string;
    configured: boolean;
    description: string;
  }> = [];

  for (const station of relayStations) {
    if (!station.enabled || !station.apiKeyConfigured || isAiHubMixBaseUrl(station.baseUrl)) continue;
    for (const model of (station.models || []).slice(0, 12)) {
      if (model.category === "chat" && model.available) {
        scriptModels.push({
          id: `relay:${station.id}|${model.model}`,
          label: `${model.name || model.model}（${station.name}）`,
          provider: "relay",
          configured: true,
          description: `通过中转站「${station.name}」执行`,
        });
      }
    }
  }

  // 百炼聊天模型已停用，不再加入拆解与脚本生成候选目录

  // 2. 分镜图生成模型目录（仅返回已配置模型）
  const imgCat = imageCatalog(studio.config);
  const imageModels = imgCat.models
    .filter((m: Record<string, any>) => Boolean(m.configured))
    .map((m: Record<string, any>) => ({
      id: m.id as string,
      label: m.label as string,
      configured: true,
      maxImages: Number(m.maxImages || 4),
      detail: String(m.detail || ""),
    }));

  // 3. 克隆音色模型目录（仅在百炼音色连接已配置时展示）
  const voiceModels = presenterOptions.bailian?.configured
    ? bailianCommerceVoiceModels.map((m) => ({
        id: m.id,
        label: m.label,
        provider: "bailian",
        cnyPer10k: m.cnyPer10k,
        configured: true,
      }))
    : [];

  // 4. 对口型模型目录（仅在 fal 口型服务已配置时展示）
  const lipSyncModels = falReady
    ? [
        {
          id: "fal-minimax-h3-max-lip-sync",
          label: "MiniMax H3 Max Lip Sync（fal）",
          provider: "fal",
          configured: true,
          note: "支持 5～15 秒单人正脸授权照 + 克隆音频高精度对口型",
        },
      ]
    : [];

  // 5. 视频生成模型目录（严格只展示正式接入的 AgentAI / 三宝影像工坊中已配置可用的模型，严禁混入百炼、xAI 或任何未配置模型）
  const rawVideoProviders = videoCatalog(studio.config);
  const agentaiModelSchemaMap = new Map<string, Record<string, Record<string, any>>>();
  for (const item of (studio.config.agentaiModels || []) as Array<Record<string, any>>) {
    if (item && typeof item.model === "string" && item.paramSchema) {
      agentaiModelSchemaMap.set(item.model, item.paramSchema);
      if (typeof item.publicId === "string" && item.publicId) {
        agentaiModelSchemaMap.set(item.publicId, item.paramSchema);
      }
      if (typeof item.id === "string" && item.id) {
        agentaiModelSchemaMap.set(item.id, item.paramSchema);
      }
    }
  }
  const videoModels: Array<{
    id: string;
    providerId: string;
    modelId: string;
    label: string;
    configured: boolean;
    supportsPrevis: boolean;
    resolutions: string[];
    durations: number[];
    note: string;
    priceHint?: string;
    materialSpec: WorkflowVideoModelMaterialSpec;
  }> = [];

  for (const provider of rawVideoProviders) {
    if (provider.id === "bailian" || provider.id === "xai") continue;
    for (const model of provider.models) {
      if (!model.configured) continue;
      const materialSpec = buildWorkflowVideoModelMaterialSpec({
        providerId: provider.id,
        model,
        agentaiParamSchema:
          provider.id === "agentai"
            ? agentaiModelSchemaMap.get(model.id) || null
            : null,
      });
      videoModels.push({
        id: `${provider.id}|${model.id}`,
        providerId: provider.id,
        modelId: model.id,
        label: `${model.label}（${provider.label}）`,
        configured: true,
        supportsPrevis: materialSpec.supportsGreyboxVideo,
        resolutions: model.resolutions || ["720p"],
        durations: model.durations || [5, 10],
        note: model.note || "",
        ...(model.priceHint ? { priceHint: String(model.priceHint) } : {}),
        materialSpec,
      });
    }
  }

  const firstConfiguredScript = scriptModels[0]?.id || "";
  const firstConfiguredVision =
    scriptModels.find((m) => isLikelyVisionModel(m.id))?.id || "";
  const characters = await listDigitalHumanCharacters(actor).catch(() => []);
  return {
    scriptModels,
    imageModels,
    voiceModels,
    lipSyncModels,
    videoModels,
    depthConfigured: true,
    runninghubDepthConfigured: Boolean(studio.config.runninghubApiKey),
    depthEngine: "内置 Depth Anything V2（免密钥 · 0元）",
    cozyclayBaseUrl: String((studio.config as Record<string, any>).cozyclayBaseUrl || ""),
    presenters: presenterOptions.presenters,
    bailian: presenterOptions.bailian,
    characters,
    defaults: {
      deconstructModel: firstConfiguredVision || firstConfiguredScript || "",
      scriptModel: firstConfiguredScript || "",
      storyboardImageModel:
        imageModels.find((m: { id: string }) => m.id === imgCat.defaultModelId)?.id ||
        imageModels[0]?.id ||
        "",
      voiceModel: voiceModels[0]?.id || "",
      lipSyncModel: lipSyncModels[0]?.id || "",
      videoModel: videoModels[0]?.id || "",
    },
  };
}

/** 解析中转站凭据（仅在服务端执行调用时使用） */
async function readRelayStationSecret(stationId: string) {
  if (!encryptionReady()) return undefined;
  const row = await one(
    db,
    "SELECT id,name,base_url,api_key_encrypted,enabled FROM public.ai_relay_stations WHERE id=$1",
    stationId,
  );
  if (!row?.enabled || !row.api_key_encrypted) return undefined;
  return {
    name: String(row.name),
    baseUrl: String(row.base_url).replace(/\/+$/, ""),
    apiKey: decryptSecret(String(row.api_key_encrypted)),
  };
}

/** 收集工作流当前全部已连接且可用的大模型候选（算力中转站；Runware 与百炼聊天已移除） */
async function collectWorkflowLlmCandidates(
  _studio: Studio,
  _preferredSpec: string | undefined,
): Promise<WorkflowLlmCandidate[]> {
  const candidates: WorkflowLlmCandidate[] = [];
  const stations = await listRelayStations().catch(() => []);

  for (const station of stations) {
    if (!station.enabled || !station.apiKeyConfigured) continue;
    // AiHubMix 仅在超级管理员手动指定具体模型时允许调用，不参与自动候选池
    if (isAiHubMixBaseUrl(station.baseUrl)) continue;
    const secret = await readRelayStationSecret(station.id).catch(() => undefined);
    if (!secret) continue;
    for (const m of (station.models || []).slice(0, 12)) {
      if (m.category === "chat" && m.available) {
        candidates.push({
          spec: `relay:${station.id}|${m.model}`,
          providerKey: `relay:${station.id}`,
          provider: "relay",
          modelId: m.model,
          label: `${m.name || m.model}（${station.name}）`,
          endpoint: `${secret.baseUrl}/chat/completions`,
          apiKey: secret.apiKey,
          visionLikely: isLikelyVisionModel(m.model),
        });
      }
    }
  }

  // 百炼聊天模型已停用，此处不纳入百炼聊天候选
  return candidates;
}

/** 统一调用已配置的多模态/文本大模型，遇到无余额（HTTP 402）或渠道不可用时自动路由至可用模型 */
async function callWorkflowLlmWithMeta(
  studio: Studio,
  modelSpec: string | undefined,
  systemPrompt: string,
  userContent: string | Array<Record<string, unknown>>,
): Promise<WorkflowLlmRoutedResult<Record<string, unknown>>> {
  const preferredSpec = (modelSpec || "").trim();
  const local = await trySubscription("aigc_commerce_script", {
    messages: [
      { role: "system", content: systemPrompt },
      { role: "user", content: userContent },
    ],
    response_format: { type: "json_object" },
  });
  if (local)
    return {
      data: JSON.parse(local.choices[0]!.message.content),
      candidate: {
        spec: local.model,
        providerKey: "subscription",
        provider: "subscription",
        modelId: local.model,
        label: local.model,
        endpoint: "",
        apiKey: "",
        visionLikely: false,
      },
    };
  const candidates = await collectWorkflowLlmCandidates(studio, preferredSpec);
  const needsVision =
    Array.isArray(userContent) &&
    userContent.some((part) => part?.type === "image_url");

  return executeWithWorkflowLlmFallback(
    candidates,
    preferredSpec,
    needsVision,
    async (candidate) => {
      const sendRequest = async (useResponseFormat: boolean) => {
        const payload: Record<string, unknown> = {
          model: candidate.modelId,
          max_tokens: 4000,
          messages: [
            { role: "system", content: systemPrompt },
            { role: "user", content: userContent },
          ],
        };
        if (useResponseFormat) {
          payload.response_format = { type: "json_object" };
        }
        return aiFetch("aigc_commerce_script", candidate.endpoint, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${candidate.apiKey}`,
            "Content-Type": "application/json",
          },
          signal: AbortSignal.timeout(120_000),
          body: JSON.stringify(payload),
        });
      };

      let response = await sendRequest(true);
      let errBody = "";
      if (!response.ok) {
        errBody = (await response.text().catch(() => "")).slice(0, 600);
        if (
          response.status === 400 &&
          /response_format|json_object/i.test(errBody)
        ) {
          response = await sendRequest(false);
          if (!response.ok) {
            errBody = (await response.text().catch(() => "")).slice(0, 600);
          }
        }
      }

      if (!response.ok) {
        let detail = "";
        try {
          const parsed = JSON.parse(errBody) as {
            error?: { message?: string } | string;
          };
          detail =
            typeof parsed?.error === "string"
              ? parsed.error
              : parsed?.error?.message || "";
        } catch {
          /* 忽略非 JSON 错误体 */
        }
        const kind = classifyWorkflowLlmFailure(response.status, errBody);
        throw new WorkflowLlmCallError(
          `模型调用失败（${candidate.label}，HTTP ${response.status}${detail ? `：${detail.slice(0, 120)}` : ""}）`,
          response.status,
          errBody,
          kind,
        );
      }

      const body = (await response.json()) as {
        choices?: Array<{ message?: { content?: string } }>;
      };
      const raw = String(body.choices?.[0]?.message?.content || "").trim();
      const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)\s*```/i)?.[1] ?? raw;
      const start = fenced.indexOf("{");
      const end = fenced.lastIndexOf("}");
      if (start < 0 || end <= start) {
        throw new WorkflowLlmCallError(
          "模型未返回合法的 JSON 结构",
          502,
          raw.slice(0, 200),
          "model_unavailable",
        );
      }
      return JSON.parse(fenced.slice(start, end + 1)) as Record<string, unknown>;
    },
  );
}

/** 兼容旧调用签名：返回解析后的 JSON 对象 */
async function callWorkflowLlm(
  studio: Studio,
  modelSpec: string | undefined,
  systemPrompt: string,
  userContent: string | Array<Record<string, unknown>>,
) {
  const routed = await callWorkflowLlmWithMeta(
    studio,
    modelSpec,
    systemPrompt,
    userContent,
  );
  return routed.data;
}

/** 从 FFmpeg 日志文本解析视频时长、物理宽高（含旋转角校正）与标准画幅比例 */
export function parseFfmpegVideoMeta(log: string): WorkflowSourceVideoMeta {
  let durationSec: number | undefined;
  const durMatch = log.match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/);
  if (durMatch) {
    const parsedDur =
      Number(durMatch[1]) * 3600 + Number(durMatch[2]) * 60 + Number(durMatch[3]);
    if (Number.isFinite(parsedDur) && parsedDur > 0 && parsedDur <= 3600) {
      durationSec = Number(parsedDur.toFixed(2));
    }
  }

  let width: number | undefined;
  let height: number | undefined;
  const videoStreamLine = log
    .split(/\r?\n/)
    .find((line) => /Stream\s+#/i.test(line) && /Video:/i.test(line));
  if (videoStreamLine) {
    const sizeMatch = videoStreamLine.match(/,\s*([1-9]\d{1,4})x([1-9]\d{1,4})(?=[\s,\[]|$)/);
    if (sizeMatch) {
      width = Number(sizeMatch[1]);
      height = Number(sizeMatch[2]);
    }
  }

  const rotMatch =
    log.match(/rotate\s*:\s*(-?\d+(?:\.\d+)?)/i) ||
    log.match(/rotation\s+of\s+(-?\d+(?:\.\d+)?)\s+degrees/i);
  if (rotMatch && width && height) {
    const angle = Math.round(Math.abs(Number(rotMatch[1])));
    if (angle % 180 === 90) {
      [width, height] = [height, width];
    }
  }

  const aspectRatio = inferWorkflowAspectRatio(width, height);
  return {
    ...(width ? { width } : {}),
    ...(height ? { height } : {}),
    ...(aspectRatio ? { aspectRatio } : {}),
    ...(durationSec ? { durationSec } : {}),
  };
}

/** 探测本地视频文件分辨率、画幅比例与真实时长 */
async function probeVideoFileMeta(videoPath: string): Promise<WorkflowSourceVideoMeta> {
  try {
    const log = await runMedia(
      ["-hide_banner", "-i", videoPath, "-t", "0.1", "-f", "null", "-"],
      undefined,
      20_000,
    );
    return parseFfmpegVideoMeta(log);
  } catch (err) {
    return parseFfmpegVideoMeta(String((err as Error)?.message || ""));
  }
}

/** 从参考视频抽取最多 5 帧代表关键帧，并返回真实分辨率/画幅/时长用于逆向拆解 */
async function extractReferenceKeyframes(videoBuffer: Buffer): Promise<{
  frames: Array<{ sec: number; dataUrl: string }>;
  durationSec?: number;
  width?: number;
  height?: number;
  aspectRatio?: WorkflowAspectRatio;
}> {
  const dir = await mkdtemp(join(tmpdir(), "xuti-wf-frames-"));
  const videoPath = join(dir, "ref.mp4");
  try {
    await writeFile(videoPath, videoBuffer);
    const meta = await probeVideoFileMeta(videoPath);
    const durationSec = meta.durationSec;
    const dur = durationSec && durationSec > 1 ? durationSec : 15;
    const count = Math.min(5, Math.max(3, Math.round(dur / 4)));
    const frames: Array<{ sec: number; dataUrl: string }> = [];
    for (let i = 0; i < count; i++) {
      const sec = Number((((i + 0.5) / count) * dur).toFixed(2));
      const framePath = join(dir, `f-${i}.jpg`);
      try {
        await runMedia(
          [
            "-y",
            "-ss",
            String(sec),
            "-i",
            videoPath,
            "-frames:v",
            "1",
            "-vf",
            "scale='min(960,iw)':-2",
            framePath,
          ],
          undefined,
          25_000,
        );
        const buf = await readFile(framePath);
        const jpg = await sharp(buf).jpeg({ quality: 78 }).toBuffer();
        frames.push({
          sec,
          dataUrl: `data:image/jpeg;base64,${jpg.toString("base64")}`,
        });
      } catch {
        // 单帧抽帧失败忽略，继续抽取其余关键帧
      }
    }
    return {
      frames,
      durationSec,
      width: meta.width,
      height: meta.height,
      aspectRatio: meta.aspectRatio,
    };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** 处理工作流素材 multipart 流式上传（大视频直接流式落盘，避免整文件驻留堆内存） */
async function uploadWorkflowAsset(
  studio: Studio,
  actor: Actor,
  workflow: Row,
  req: Request,
) {
  const maxBytes = maxAssetBytes();
  const stagedTempPath =
    typeof studio.store.createUploadTempPath === "function"
      ? String(studio.store.createUploadTempPath())
      : undefined;
  let wroteTempPath: string | undefined;

  const parsed = await new Promise<{
    fields: Record<string, string>;
    file?: {
      buffer?: Buffer;
      tempPath?: string;
      size: number;
      filename: string;
      mime: string;
    };
  }>((resolve, reject) => {
    const bb = Busboy({
      headers: req.headers,
      limits: { fileSize: maxBytes, files: 1, fields: 16 },
    });
    const fields: Record<string, string> = {};
    let fileInfo:
      | {
          buffer?: Buffer;
          tempPath?: string;
          size: number;
          filename: string;
          mime: string;
        }
      | undefined;
    let truncated = false;
    let pendingWrite: Promise<void> | undefined;

    bb.on("field", (name, val) => {
      fields[name] = val.slice(0, 500);
    });
    bb.on("file", (_name, stream, info) => {
      const filename = info.filename || "upload.bin";
      const mime = info.mimeType || "application/octet-stream";
      if (stagedTempPath && fields.slot !== "cozyclayProject") {
        wroteTempPath = stagedTempPath;
        const out = createWriteStream(stagedTempPath, { mode: 0o600 });
        let bytes = 0;
        pendingWrite = new Promise<void>((resWrite, rejWrite) => {
          out.on("error", rejWrite);
          out.on("finish", resWrite);
        });
        stream.on("data", (d: Buffer) => {
          bytes += d.length;
        });
        stream.on("limit", () => {
          truncated = true;
          stream.unpipe(out);
          out.destroy();
        });
        stream.on("end", () => {
          if (!truncated) out.end();
          fileInfo = { tempPath: stagedTempPath, size: bytes, filename, mime };
        });
        stream.pipe(out);
      } else {
        const chunks: Buffer[] = [];
        stream.on("data", (d: Buffer) => chunks.push(d));
        stream.on("limit", () => {
          truncated = true;
        });
        stream.on("end", () => {
          const buffer = Buffer.concat(chunks);
          fileInfo = { buffer, size: buffer.length, filename, mime };
        });
      }
    });
    bb.on("error", reject);
    bb.on("finish", () => {
      void Promise.resolve(pendingWrite)
        .then(() => {
          if (truncated) {
            reject(
              Object.assign(new Error("上传文件超过大小上限"), { statusCode: 413 }),
            );
          } else {
            resolve({ fields, file: fileInfo });
          }
        })
        .catch(reject);
    });
    req.pipe(bb);
  }).catch(async (err) => {
    if (wroteTempPath) await unlink(wroteTempPath).catch(() => undefined);
    throw err;
  });

  if (!parsed.file || parsed.file.size <= 0) {
    if (wroteTempPath) await unlink(wroteTempPath).catch(() => undefined);
    fail("UPLOAD_EMPTY", "请选择要上传的文件", 400);
  }

  const slot = parsed.fields.slot || "";
  const label = (parsed.fields.name || parsed.file.filename).slice(0, 80);
  const shotId = parsed.fields.shotId || "";
  if (!allowedWorkflowUploadSlots.has(slot)) {
    if (wroteTempPath) await unlink(wroteTempPath).catch(() => undefined);
    fail("INVALID_SLOT", "不支持的素材类型", 400);
  }

  let sourceVideoMeta: WorkflowSourceVideoMeta | undefined;
  if (slot === "referenceVideo") {
    const fieldWidth = Number(parsed.fields.videoWidth) || undefined;
    const fieldHeight = Number(parsed.fields.videoHeight) || undefined;
    const fieldDuration = Number(parsed.fields.videoDurationSec) || undefined;
    let probed: WorkflowSourceVideoMeta = {};
    if (!fieldWidth || !fieldHeight || !fieldDuration) {
      if (parsed.file.tempPath) {
        probed = await probeVideoFileMeta(parsed.file.tempPath);
      } else if (parsed.file.buffer) {
        const probeDir = await mkdtemp(join(tmpdir(), "xuti-wf-probe-"));
        const probePath = join(probeDir, "upload.mp4");
        try {
          await writeFile(probePath, parsed.file.buffer);
          probed = await probeVideoFileMeta(probePath);
        } finally {
          await rm(probeDir, { recursive: true, force: true });
        }
      }
    }
    const width = fieldWidth || probed.width;
    const height = fieldHeight || probed.height;
    const durationSec = fieldDuration || probed.durationSec;
    const aspectRatio = inferWorkflowAspectRatio(width, height) ?? probed.aspectRatio;
    if (width || height || aspectRatio || durationSec) {
      sourceVideoMeta = {
        ...(width ? { width } : {}),
        ...(height ? { height } : {}),
        ...(aspectRatio ? { aspectRatio } : {}),
        ...(durationSec ? { durationSec } : {}),
      };
    }
  }

  let cozyclayMeta: ReturnType<typeof inspectCozyClayProject> | undefined;
  if (slot === "cozyclayProject") {
    const rawText = parsed.file.buffer
      ? parsed.file.buffer.toString("utf8")
      : await readFile(parsed.file.tempPath!, "utf8");
    cozyclayMeta = inspectCozyClayProject(rawText);
  }

  let asset: { path: string; name: string };
  try {
    asset =
      parsed.file.tempPath && typeof studio.store.putAssetFromUpload === "function"
        ? await studio.store.putAssetFromUpload({
            tempPath: parsed.file.tempPath,
            name: parsed.file.filename,
            kind: `workflow_${slot}`,
            mime: parsed.file.mime,
            ownerId: actor.id,
            projectId: workflow.id,
            source: `commerce-talk-workflow:${workflow.id}:${slot}`,
          })
        : await studio.store.putAsset({
            buffer:
              parsed.file.buffer ?? (await readFile(parsed.file.tempPath!)),
            name: parsed.file.filename,
            kind: `workflow_${slot}`,
            mime: parsed.file.mime,
            ownerId: actor.id,
            projectId: workflow.id,
            source: `commerce-talk-workflow:${workflow.id}:${slot}`,
          });
  } catch (err) {
    if (wroteTempPath) await unlink(wroteTempPath).catch(() => undefined);
    throw err;
  }

  return await bindWorkflowAssetSlot(
    workflow,
    asset,
    slot,
    label,
    shotId,
    parsed.fields.note,
    cozyclayMeta,
    sourceVideoMeta,
  );
}

/** 根据用户输入、多轮对话、附件或剧本文本智能识别创作意图（优先 LLM，失败时启发式兜底） */
async function analyzeSmartCreateIntent(
  actor: Actor,
  input: SmartCreateWorkflowInput,
) {
  const combinedText = [
    ...input.messages
      .filter((m) => m.role === "user")
      .map((m) => m.content),
    input.prompt,
    input.scriptContent || "",
  ]
    .filter(Boolean)
    .join("\n")
    .trim();

  const urlMatch = combinedText.match(/https?:\/\/[^\s"'<>]+/i);
  const hasViralUrl = Boolean(
    urlMatch &&
      (/douyin\.com|iesdouyin\.com|xiaohongshu\.com|xhslink\.com|rednote\.com/i.test(
        urlMatch[0],
      ) ||
        input.mode === "viral_link"),
  );
  const looksLikeScript = Boolean(
    input.mode === "script" ||
      input.scriptContent?.trim() ||
      /(第[一二三四五六七八九十\d]+[场镜幕]|分镜\s*\d+|镜头\s*\d+|景别|台词[:：]|旁白[:：]|画面[:：])/i.test(
        combinedText,
      ),
  );

  let detectedIntent: "viral_link" | "script" | "chat" =
    input.mode === "viral_link"
      ? "viral_link"
      : input.mode === "script"
        ? "script"
        : input.mode === "chat"
          ? "chat"
          : hasViralUrl
            ? "viral_link"
            : looksLikeScript
              ? "script"
              : "chat";

  const sourcePlatform: "douyin" | "xhs" | "url" | "manual" =
    detectedIntent === "viral_link"
      ? /douyin\.com|iesdouyin\.com/i.test(combinedText)
        ? "douyin"
        : /xiaohongshu\.com|xhslink\.com|rednote\.com/i.test(combinedText)
          ? "xhs"
          : urlMatch
            ? "url"
            : "manual"
      : "manual";

  // 启发式提取题材推荐（场景/道具/服饰）
  const isWuxia = /武侠|江湖|侠客|古风|仙侠|刀剑|铠甲/.test(combinedText);
  const isOutdoor = /户外|露营|街拍|citywalk|公园|海边/i.test(combinedText);
  const isStudio = /棚拍|极简|高级|杂志|纯色|大片/.test(combinedText);
  const suggestedScenes = isWuxia
    ? ["竹林深处武侠秘境：苍翠竹海、晨雾光束、古风江湖意境"]
    : isOutdoor
      ? ["巴黎午后街拍：法式街角咖啡馆、柔和自然日光、松弛通勤氛围"]
      : isStudio
        ? ["极简纯白影棚：柔和漫反射灯光、高级杂志质感、干净背景"]
        : ["现代买手店展厅：暖调射灯、木质陈列架、高级穿搭氛围"];
  const suggestedProps = isWuxia
    ? ["长剑", "佩刀", "折扇"]
    : isOutdoor
      ? ["咖啡杯", "手提包", "墨镜"]
      : ["衣架", "穿搭镜", "手提包"];
  const suggestedGarments = isWuxia
    ? ["玄铁铠甲", "粗麻布衣", "侠客披风"]
    : ["通勤西装外套", "垂感阔腿裤"];

  // 从剧本中启发式切分初始分镜
  const parseScriptShots = (raw: string): WorkflowShot[] => {
    const lines = raw
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    const blocks: string[] = [];
    for (const line of lines) {
      if (
        /^(第[一二三四五六七八九十\d]+[场镜幕]|分镜\s*\d+|镜头\s*\d+|S\d+|\d+[\.、])/i.test(
          line,
        ) ||
        !blocks.length
      ) {
        blocks.push(line);
      } else {
        blocks[blocks.length - 1] += ` ${line}`;
      }
    }
    return blocks.slice(0, 8).map((block, idx) => ({
      id: `S${String(idx + 1).padStart(2, "0")}`,
      order: idx + 1,
      title: block.slice(0, 18) || `分镜 ${idx + 1}`,
      type: idx === 0 ? "talking_head" : "broll_video",
      caption: block.slice(0, 120),
      camera: idx === 0 ? "中近景竖屏，平视焦点" : "中景跟拍，展示细节",
      action: block.slice(0, 140),
      props: suggestedProps.slice(0, 2).join("、"),
      scene: suggestedScenes[0]?.split("：")[0] || "室内实拍场景",
      characterNames: ["主播"],
      durationSec: 5,
      storyboardPrompt: block.slice(0, 160),
      status: "pending",
    }));
  };

  const defaultTitle =
    detectedIntent === "viral_link"
      ? sourcePlatform === "douyin"
        ? "抖音爆款复刻成片"
        : sourcePlatform === "xhs"
          ? "小红书爆款复刻成片"
          : "爆款链接复刻成片"
      : detectedIntent === "script"
        ? (input.scriptFileName?.replace(/\.[^.]+$/, "") ||
            combinedText.split(/\r?\n/)[0]?.slice(0, 24) ||
            "创作剧本智能成片")
        : combinedText.slice(0, 22) || "AI 对话智能成片";

  const userTurns =
    input.messages.filter((m) => m.role === "user").length +
    (input.prompt ? 1 : 0);
  const needsClarification =
    detectedIntent === "chat" &&
    userTurns <= 1 &&
    combinedText.length < 36 &&
    !input.attachmentNames.length;

  let intent = {
    detectedIntent,
    sourcePlatform,
    sourceUrl: urlMatch?.[0] || (detectedIntent === "viral_link" ? combinedText : undefined),
    title: defaultTitle,
    creativeBrief: combinedText.slice(0, 1200) || "自然流畅的短视频智能成片创作",
    aspectRatio: (/16:9|横屏/.test(combinedText)
      ? "16:9"
      : /4:3/.test(combinedText)
        ? "4:3"
        : /1:1|方形/.test(combinedText)
          ? "1:1"
          : /3:4|小红书/.test(combinedText)
            ? "3:4"
            : "9:16") as WorkflowAspectRatio,
    targetDurationSec: Number(combinedText.match(/(\d{1,3})\s*秒/)?.[1]) || 20,
    readyToCreate: !needsClarification,
    followUpQuestions: needsClarification
      ? [
          "风格偏向高级杂志感还是自然日常口播？",
          "目标时长大约 15 秒还是 30 秒，需要突出哪些核心卖点？",
        ]
      : ([] as string[]),
    modelUsed: "",
    knowledgeHits: [] as AigcKnowledgeHitSummary[],
    confidentialHitCount: 0,
    intentSummary:
      detectedIntent === "viral_link"
        ? `已识别为${sourcePlatform === "douyin" ? "抖音" : sourcePlatform === "xhs" ? "小红书" : "外部"}爆款视频链接，将自动拉取并逆向拆解镜头与钩子。`
        : detectedIntent === "script"
          ? "已识别为创作剧本，将自动提取结构要点并拆分为可执行分镜轨道。"
          : `已识别为 AI 对话创作需求${input.attachmentNames.length ? `（含 ${input.attachmentNames.length} 个附件）` : ""}，已智能提炼拍摄方案并匹配场景/道具/服饰。`,
    assistantReply:
      detectedIntent === "viral_link"
        ? "已识别到爆款参考链接，点击「确认创建项目」即可立即导入并逆向拆解镜头与钩子。"
        : detectedIntent === "script"
          ? "已解析你的创作剧本并拆好初始分镜。如需调整节奏或台词可直接告诉我，或点击「确认创建项目」。"
          : needsClarification
            ? `收到你的初步想法「${defaultTitle}」！为了帮你编排得更精准，可以再告诉我：风格偏向高级感还是自然口播？目标时长和重点卖点是什么？（也可直接点下方快捷回复或立即建项）`
            : `已充分了解你的需求，为你规划了「${defaultTitle}」（${/16:9|横屏/.test(combinedText) ? "16:9 横屏" : "9:16 竖屏"}）。确认无误后点击下方「确认创建项目」即可开始制作。`,
    suggestedScenes,
    suggestedProps,
    suggestedGarments,
    deconstructData:
      detectedIntent !== "viral_link" && combinedText
        ? {
            summary: combinedText.slice(0, 260),
            hook: combinedText.split(/[。！？\n]/)[0]?.slice(0, 80) || "开场直接切入核心看点",
            pacing: "前 3 秒强吸引钩子，中段细节展示，结尾自然收束引导",
            sellingPoints: [defaultTitle],
            targetAudience: "短视频精准兴趣人群",
            estimatedDurationSec: 20,
            referenceShots: [],
          }
        : undefined,
    initialShots:
      detectedIntent === "script" && combinedText
        ? parseScriptShots(input.scriptContent || combinedText)
        : ([] as WorkflowShot[]),
  };

  if (combinedText) {
    const kb = await resolveAigcKnowledgeContext(actor, {
      domain: "talk_video",
      query: combinedText,
      enabled: input.knowledgeEnabled,
      pinnedNoteIds: input.knowledgeNoteIds,
      limit: 5,
    }).catch(() => ({ promptBlock: "", hits: [] as AigcKnowledgeHitSummary[], confidentialHitCount: 0 }));
    intent.knowledgeHits = kb.hits;
    intent.confidentialHitCount = kb.confidentialHitCount;
    try {
      const directorSystemPrompt = [
        '你是专业短视频总导演与多轮对话编排模型。请结合完整多轮对话历史、用户输入、附件与剧本文本，判断是否已充分了解创作需求并输出严格 JSON：{"detectedIntent":"viral_link|script|chat","readyToCreate":true,"followUpQuestions":["简短追问1"],"title":"简短项目标题(<=24字)","intentSummary":"一句话总结编排方案","assistantReply":"像专业导演一样自然简短地回复用户(<=120字)；若需求尚模糊则设 readyToCreate=false 并温和追问 1~2 个关键问题(如风格/卖点/时长/主角)，若需求已明确或用户贴了爆款链接/剧本则设 readyToCreate=true 并告知可直接建项","creativeBrief":"整理后的完整拍摄与剪辑需求","aspectRatio":"9:16|16:9|3:4","targetDurationSec":20,"suggestedScenes":["场景名称：关键词"],"suggestedProps":["道具1"],"suggestedGarments":["服饰1"],"hook":"前3秒钩子","summary":"整体结构总结","pacing":"节奏建议","sellingPoints":["核心卖点1"],"shots":[{"title":"分镜标题","caption":"台词/旁白","camera":"机位景别","action":"画面动作","durationSec":5}]}。仅在识别为 script 时输出 shots（3~8 镜），其他模式 shots 输出空数组。',
        kb.promptBlock ? `\n${kb.promptBlock}` : "",
      ]
        .filter(Boolean)
        .join("\n");
      const routed = await routeDirectorChat(
        actor,
        input,
        combinedText,
        directorSystemPrompt,
        JSON.stringify({
          mode: input.mode,
          conversation: input.messages.slice(-12),
          latestPrompt: input.prompt,
          scriptFileName: input.scriptFileName,
          scriptContent: input.scriptContent?.slice(0, 6000),
          attachmentNames: input.attachmentNames,
        }),
      );
      if (!routed) return intent;
      const llmRaw = routed.data;
      const actualModelUsed = routed.modelUsed;
      const llmIntent = String(llmRaw.detectedIntent || "");
      if (
        input.mode === "auto" &&
        (llmIntent === "viral_link" || llmIntent === "script" || llmIntent === "chat")
      ) {
        detectedIntent = llmIntent;
      }
      const llmShotsRaw = Array.isArray(llmRaw.shots) ? llmRaw.shots : [];
      const llmShots: WorkflowShot[] =
        detectedIntent === "script" && llmShotsRaw.length
          ? llmShotsRaw.slice(0, 10).map((s: any, idx: number) => ({
              id: `S${String(idx + 1).padStart(2, "0")}`,
              order: idx + 1,
              title: String(s?.title || `分镜 ${idx + 1}`).slice(0, 60),
              type: idx === 0 ? "talking_head" : "broll_video",
              caption: String(s?.caption || "").slice(0, 300),
              camera: String(s?.camera || "中景竖屏").slice(0, 120),
              action: String(s?.action || "").slice(0, 300),
              props: (Array.isArray(llmRaw.suggestedProps)
                ? llmRaw.suggestedProps.slice(0, 2).join("、")
                : suggestedProps.slice(0, 2).join("、")),
              scene: String(
                (Array.isArray(llmRaw.suggestedScenes) && llmRaw.suggestedScenes[0]) ||
                  suggestedScenes[0] ||
                  "",
              ).slice(0, 80),
              characterNames: ["主播"],
              durationSec: Math.max(2, Math.min(20, Number(s?.durationSec) || 5)),
              storyboardPrompt: String(s?.action || s?.title || "").slice(0, 300),
              status: "pending",
            }))
          : intent.initialShots;

      intent = {
        ...intent,
        detectedIntent,
        modelUsed: actualModelUsed,
        readyToCreate:
          typeof llmRaw.readyToCreate === "boolean"
            ? llmRaw.readyToCreate
            : detectedIntent !== "chat" || userTurns >= 2,
        followUpQuestions: Array.isArray(llmRaw.followUpQuestions)
          ? llmRaw.followUpQuestions.map((x: unknown) => String(x).slice(0, 80)).filter(Boolean).slice(0, 3)
          : [],
        title: String(llmRaw.title || intent.title).slice(0, 60),
        intentSummary: String(llmRaw.intentSummary || intent.intentSummary).slice(0, 220),
        assistantReply: String(llmRaw.assistantReply || intent.assistantReply).slice(0, 320),
        creativeBrief: String(llmRaw.creativeBrief || intent.creativeBrief).slice(0, 1500),
        aspectRatio:
          llmRaw.aspectRatio === "16:9" ||
          llmRaw.aspectRatio === "3:4" ||
          llmRaw.aspectRatio === "4:3" ||
          llmRaw.aspectRatio === "1:1"
            ? llmRaw.aspectRatio
            : "9:16",
        targetDurationSec: Math.max(
          3,
          Math.min(300, Math.round(Number(llmRaw.targetDurationSec) || intent.targetDurationSec)),
        ),
        suggestedScenes:
          Array.isArray(llmRaw.suggestedScenes) && llmRaw.suggestedScenes.length
            ? llmRaw.suggestedScenes.map((x: unknown) => String(x).slice(0, 80)).slice(0, 4)
            : intent.suggestedScenes,
        suggestedProps:
          Array.isArray(llmRaw.suggestedProps) && llmRaw.suggestedProps.length
            ? llmRaw.suggestedProps.map((x: unknown) => String(x).slice(0, 40)).slice(0, 6)
            : intent.suggestedProps,
        suggestedGarments:
          Array.isArray(llmRaw.suggestedGarments) && llmRaw.suggestedGarments.length
            ? llmRaw.suggestedGarments.map((x: unknown) => String(x).slice(0, 40)).slice(0, 6)
            : intent.suggestedGarments,
        deconstructData:
          detectedIntent !== "viral_link"
            ? {
                summary: String(llmRaw.summary || intent.deconstructData?.summary || "").slice(0, 800),
                hook: String(llmRaw.hook || intent.deconstructData?.hook || "").slice(0, 300),
                pacing: String(llmRaw.pacing || intent.deconstructData?.pacing || "").slice(0, 300),
                sellingPoints: Array.isArray(llmRaw.sellingPoints)
                  ? llmRaw.sellingPoints.map((x: unknown) => String(x).slice(0, 100)).slice(0, 8)
                  : intent.deconstructData?.sellingPoints || [],
                targetAudience: "短视频精准兴趣人群",
                estimatedDurationSec: intent.targetDurationSec,
                referenceShots: [],
              }
            : undefined,
        initialShots: llmShots,
      };
    } catch {
      // 模型未配置或超时时平滑使用启发式识别结果
    }
  }

  return intent;
}

/** 服装口播爆款复刻工作流 REST API 路由处理 */
export async function handleCommerceTalkWorkflow(
  studio: Studio,
  actor: Actor,
  suffix: string,
  req: Request,
  res: Response,
  readBody: () => Promise<unknown>,
  assetTransfer?: WorkflowAssetTransfer,
) {
  requirePermission(actor, "product.read");

  if (suffix === "/workflows/catalog" && req.method === "GET") {
    return res.json(await workflowCatalog(studio, actor));
  }

  if (suffix === "/workflows/smart-create" && req.method === "POST") {
    const input = parse(smartCreateWorkflowInputSchema, await readBody());
    const intent = await analyzeSmartCreateIntent(actor, input);
    if (input.previewOnly) {
      return res.json({ intent });
    }

    const id = randomUUID();
    const isViral = intent.detectedIntent === "viral_link" && Boolean(intent.sourceUrl);
    const hasScriptShots =
      intent.detectedIntent === "script" && intent.initialShots.length > 0;
    const initialStage: WorkflowStage = isViral
      ? "importing"
      : hasScriptShots
        ? "review_script"
        : "draft";

    const assetsConfig: Partial<WorkflowAssetsConfig> = {
      creativeBrief: intent.creativeBrief,
      aspectRatio: intent.aspectRatio,
      targetDurationSec: intent.targetDurationSec,
      sceneKeywords: intent.suggestedScenes,
      propKeywords: intent.suggestedProps,
      garmentKeywords: intent.suggestedGarments,
      knowledgeEnabled: input.knowledgeEnabled !== false,
      knowledgeNoteIds: input.knowledgeNoteIds || [],
      ...(intent.knowledgeHits.length
        ? { knowledgeLastHits: intent.knowledgeHits }
        : {}),
    };

    const created = await one(
      db,
      `INSERT INTO public.commerce_talk_workflows
       (id, user_id, title, run_mode, stage, source_platform, source_url, source_meta, deconstruct_data, assets_config, model_config, shots)
       VALUES ($1::uuid, $2::bigint, $3, 'assisted', $4, $5, $6, $7::jsonb, $8::jsonb, $9::jsonb, $10::jsonb, $11::jsonb)
       RETURNING *`,
      id,
      actor.id,
      intent.title,
      initialStage,
      intent.sourcePlatform,
      intent.sourceUrl || null,
      JSON.stringify({
        intentType: intent.detectedIntent,
        intentSummary: intent.intentSummary,
        scriptFileName: input.scriptFileName,
      }),
      intent.deconstructData ? JSON.stringify(intent.deconstructData) : null,
      JSON.stringify(assetsConfig),
      JSON.stringify(input.modelConfig || {}),
      JSON.stringify(intent.initialShots || []),
    );
    return res.status(201).json({
      workflow: workflowView(created!),
      intent,
    });
  }

  if (suffix === "/audio-library" && req.method === "GET") {
    const [bailianCatalog, rawVoices] = await Promise.all([
      bailianCommerceVoiceCatalog().catch(() => ({ configured: false })),
      listBailianCommerceVoices(actor).catch(() => []),
    ]);
    // 复用创作资产库完整音色列表，并将已就绪且可用音色排在最前
    const voices = [...rawVoices].sort((a, b) => {
      const aReady =
        a.available !== false && (!a.status || a.status === "ready");
      const bReady =
        b.available !== false && (!b.status || b.status === "ready");
      if (aReady === bReady) return 0;
      return aReady ? -1 : 1;
    });
    const systemVoiceMeta: Record<string, { label: string; desc: string }> = {
      longanhuan: { label: "龙安欢 · 温润女声", desc: "适合穿搭讲解、品牌故事与温柔口播" },
      longanyang: { label: "龙安阳 · 沉稳男声", desc: "适合男装测评、干货分享与旁白解说" },
      longhuhu_v3: { label: "龙呼呼 · 活力女声", desc: "适合爆款种草、快节奏开场抓人" },
      longpaopao_v3: { label: "龙泡泡 · 甜美童声", desc: "适合萌系穿搭与趣味花絮配音" },
    };
    const systemVoices = bailianSystemSpeechVoices.map((id) => ({
      id,
      label: systemVoiceMeta[id]?.label || id,
      description: systemVoiceMeta[id]?.desc || "系统精选内置音色",
      configured: Boolean(bailianCatalog.configured),
    }));
    const rawAssets = Object.values(
      (studio.store?.data?.assets || {}) as Record<string, Record<string, any>>,
    );
    const assets = rawAssets
      .filter(
        (item) =>
          String(item?.ownerId || "") === String(actor.id) &&
          (String(item?.mime || "").startsWith("audio/") ||
            item?.kind === "workflow_audio"),
      )
      .sort((a, b) =>
        String(b?.createdAt || "").localeCompare(String(a?.createdAt || "")),
      )
      .slice(0, 60)
      .map((item) => ({
        id: String(item.id || item.path || ""),
        name: String(item.name || "音频素材"),
        mime: String(item.mime || "audio/mpeg"),
        kind: String(item.kind || "workflow_audio"),
        source: String(item.source || ""),
        createdAt: String(item.createdAt || ""),
        url: assetUrl(String(item.id || item.path || "")),
      }))
      .filter((item) => Boolean(item.id));
    return res.json({
      bailianConfigured: Boolean(bailianCatalog.configured),
      voices,
      systemVoices,
      assets,
    });
  }

  if (suffix === "/workflows" && req.method === "GET") {
    const list = await rows(
      db,
      "SELECT * FROM public.commerce_talk_workflows WHERE user_id=$1::bigint ORDER BY updated_at DESC LIMIT 30",
      actor.id,
    );
    return res.json({ workflows: list.map(workflowView) });
  }

  if (suffix === "/workflows" && req.method === "POST") {
    const input = parse(createWorkflowInputSchema, await readBody());
    const id = randomUUID();
    const title =
      input.title ||
      input.sourceMeta?.title?.slice(0, 80) ||
      (input.sourcePlatform === "douyin"
        ? "抖音爆款复刻口播"
        : input.sourcePlatform === "xhs"
          ? "小红书爆款复刻口播"
          : "服装口播工作流");
    const initialStage: WorkflowStage =
      input.autoStart && input.sourceUrl ? "importing" : "draft";
    const created = await one(
      db,
      `INSERT INTO public.commerce_talk_workflows
       (id, user_id, title, run_mode, stage, source_platform, source_url, source_meta, assets_config, model_config, max_speech_cny)
       VALUES ($1::uuid, $2::bigint, $3, $4, $5, $6, $7, $8::jsonb, $9::jsonb, $10::jsonb, $11)
       RETURNING *`,
      id,
      actor.id,
      title,
      input.runMode,
      initialStage,
      input.sourcePlatform,
      input.sourceUrl || null,
      JSON.stringify(input.sourceMeta || {}),
      JSON.stringify(input.assetsConfig || {}),
      JSON.stringify(input.modelConfig || {}),
      input.maxSpeechCny ?? null,
    );
    return res.status(201).json(workflowView(created!));
  }

  const wfMatch =
    /^\/workflows\/([a-f0-9-]{36})(?:\/(assets\/presign|assets\/complete|assets|import-reference|advance|cozyclay\/export|previs\/depth-greybox|ai-edit|polish|ae-script|jianying-draft)|\/shots\/([\w-]+)\/(regenerate|detach-audio|bind-audio))?$/i.exec(
      suffix,
    );
  if (!wfMatch) return res.status(404).json({ error: "找不到该工作流接口" });

  const [, workflowId, action, shotId, shotAction] = wfMatch;
  const workflow = await ownedWorkflow(actor, workflowId);

  if (!action && !shotId) {
    if (req.method === "GET") return res.json(workflowView(workflow));
    if (req.method === "DELETE") {
      await db.$executeRawUnsafe(
        "DELETE FROM public.commerce_talk_workflows WHERE id=$1::uuid AND user_id=$2::bigint",
        workflow.id,
        actor.id,
      );
      return res.json({ deleted: true });
    }
    if (req.method === "PATCH") {
      const patch = parse(updateWorkflowInputSchema, await readBody());
      const prevAssets = (workflow.assets_config || {}) as Partial<WorkflowAssetsConfig>;
      let mergedAssets: unknown = workflow.assets_config;
      if (patch.assetsConfig) {
        const nextAssets: Partial<WorkflowAssetsConfig> = {
          ...prevAssets,
          ...patch.assetsConfig,
        };
        if (
          patch.assetsConfig.aspectRatio !== undefined &&
          patch.assetsConfig.aspectRatioCustom === undefined &&
          patch.assetsConfig.aspectRatio !== prevAssets.aspectRatio
        ) {
          nextAssets.aspectRatioCustom = true;
        }
        if (
          patch.assetsConfig.targetDurationSec !== undefined &&
          patch.assetsConfig.targetDurationCustom === undefined &&
          patch.assetsConfig.targetDurationSec !== prevAssets.targetDurationSec
        ) {
          nextAssets.targetDurationCustom = true;
        }
        mergedAssets = nextAssets;
      }
      const mergedModels = patch.modelConfig
        ? { ...(workflow.model_config || {}), ...patch.modelConfig }
        : workflow.model_config;
      const mergedCozyclay = patch.cozyclayState
        ? { ...(workflow.cozyclay_state || {}), ...patch.cozyclayState }
        : workflow.cozyclay_state;
      const updated = await one(
        db,
        `UPDATE public.commerce_talk_workflows
         SET title=COALESCE($2, title),
             run_mode=COALESCE($3, run_mode),
             deconstruct_data=COALESCE($4::jsonb, deconstruct_data),
             assets_config=$5::jsonb,
             model_config=$6::jsonb,
             shots=COALESCE($7::jsonb, shots),
             cozyclay_state=$8::jsonb,
             max_speech_cny=CASE WHEN $9 THEN $10 ELSE max_speech_cny END,
             revision=revision+1,
             updated_at=now()
         WHERE id=$1::uuid RETURNING *`,
        workflow.id,
        patch.title ?? null,
        patch.runMode ?? null,
        patch.deconstructData ? JSON.stringify(patch.deconstructData) : null,
        JSON.stringify(mergedAssets || {}),
        JSON.stringify(mergedModels || {}),
        patch.shots ? JSON.stringify(patch.shots) : null,
        JSON.stringify(mergedCozyclay || {}),
        patch.maxSpeechCny !== undefined,
        patch.maxSpeechCny ?? null,
      );
      return res.json(workflowView(updated!));
    }
  }

  if (action === "assets/presign" && req.method === "POST") {
    const body = parse(
      z
        .object({
          slot: z.string().trim().min(1).max(40),
          filename: z.string().trim().min(1).max(200),
          mime: z.string().trim().min(1).max(160),
          size: z.number().int().positive().max(maxAssetBytes()),
        })
        .strict(),
      await readBody(),
    );
    if (!allowedWorkflowUploadSlots.has(body.slot)) {
      fail("INVALID_SLOT", "不支持的素材类型", 400);
    }
    if (body.slot === "cozyclayProject" || !assetTransfer) {
      return res.json({ direct: false });
    }
    const assetId = randomUUID();
    const signed = await assetTransfer
      .presignPut(assetId, body.mime, body.size)
      .catch(() => undefined);
    if (!signed) {
      return res.json({ direct: false });
    }
    return res.json({
      direct: true,
      assetId,
      uploadUrl: signed.uploadUrl,
      contentType: body.mime,
    });
  }

  if (action === "assets/complete" && req.method === "POST") {
    if (!assetTransfer) {
      fail("STORAGE_UNAVAILABLE", "对象存储直传当前不可用", 503);
    }
    const body = parse(
      z
        .object({
          assetId: z.string().uuid(),
          slot: z.string().trim().min(1).max(40),
          filename: z.string().trim().min(1).max(200),
          mime: z.string().trim().min(1).max(160),
          size: z.number().int().positive().max(maxAssetBytes()),
          name: z.string().trim().max(80).optional(),
          shotId: z.string().trim().max(80).optional(),
          note: z.string().trim().max(500).optional(),
          videoWidth: z.number().int().positive().max(16384).optional(),
          videoHeight: z.number().int().positive().max(16384).optional(),
          videoDurationSec: z.number().positive().max(3600).optional(),
        })
        .strict(),
      await readBody(),
    );
    if (!allowedWorkflowUploadSlots.has(body.slot) || body.slot === "cozyclayProject") {
      fail("INVALID_SLOT", "不支持直传该素材类型", 400);
    }
    const verified = await assetTransfer.verifyUploaded(body.assetId, body.size);
    const asset = await studio.store.registerExternalAsset({
      id: body.assetId,
      name: body.filename,
      kind: `workflow_${body.slot}`,
      mime: body.mime,
      size: verified.size,
      ownerId: actor.id,
      projectId: workflow.id,
      source: `commerce-talk-workflow:${workflow.id}:${body.slot}`,
    });
    const label = (body.name || body.filename).slice(0, 80);
    const sourceVideoMeta: WorkflowSourceVideoMeta | undefined =
      body.slot === "referenceVideo" &&
      (body.videoWidth || body.videoHeight || body.videoDurationSec)
        ? {
            ...(body.videoWidth ? { width: body.videoWidth } : {}),
            ...(body.videoHeight ? { height: body.videoHeight } : {}),
            ...(inferWorkflowAspectRatio(body.videoWidth, body.videoHeight)
              ? {
                  aspectRatio: inferWorkflowAspectRatio(
                    body.videoWidth,
                    body.videoHeight,
                  ),
                }
              : {}),
            ...(body.videoDurationSec ? { durationSec: body.videoDurationSec } : {}),
          }
        : undefined;
    return res
      .status(201)
      .json(
        await bindWorkflowAssetSlot(
          workflow,
          asset,
          body.slot,
          label,
          body.shotId || "",
          body.note,
          undefined,
          sourceVideoMeta,
        ),
      );
  }

  if (action === "assets" && req.method === "POST") {
    return res
      .status(201)
      .json(await uploadWorkflowAsset(studio, actor, workflow, req));
  }

  if (action === "import-reference" && req.method === "POST") {
    const body = parse(
      z
        .object({
          shareText: z.string().trim().min(1).max(4096),
          fallbackVideoUrl: z.string().trim().max(4096).optional(),
          sourcePlatform: z
            .enum(["douyin", "xhs", "url", "upload", "manual"])
            .optional(),
          title: z.string().trim().max(200).optional(),
        })
        .strict(),
      await readBody(),
    );
    const dir = await mkdtemp(join(tmpdir(), "xuti-wf-ref-"));
    const target = join(dir, "reference.bin");
    const controller = new AbortController();
    try {
      let downloaded;
      try {
        downloaded = await downloadPublicReference(
          body.shareText,
          target,
          maxAssetBytes(),
          controller.signal,
        );
      } catch (primaryErr) {
        if (!body.fallbackVideoUrl) throw primaryErr;
        downloaded = await downloadPublicReference(
          body.fallbackVideoUrl,
          target,
          maxAssetBytes(),
          controller.signal,
        );
      }
      const probedMeta = await probeVideoFileMeta(target);
      const nextAssetsConfig = applySourceVideoMetaToAssetsConfig(
        (workflow.assets_config || {}) as Partial<WorkflowAssetsConfig>,
        probedMeta,
      );
      const buffer = await readFile(target);
      const asset = await studio.store.putAsset({
        buffer,
        name: downloaded.name || `reference${extname(target) || ".mp4"}`,
        kind: "workflow_referenceVideo",
        mime: downloaded.mime || "video/mp4",
        ownerId: actor.id,
        projectId: workflow.id,
        source: `commerce-talk-workflow:${workflow.id}:reference`,
      });
      const updated = await one(
        db,
        `UPDATE public.commerce_talk_workflows
         SET source_url=$2,
             source_platform=COALESCE($3, source_platform),
             title=CASE WHEN $4<>'' THEN $4 ELSE title END,
             reference_asset_id=$5::uuid,
             assets_config=$6::jsonb,
             message=NULL,
             revision=revision+1,
             updated_at=now()
         WHERE id=$1::uuid RETURNING *`,
        workflow.id,
        body.shareText,
        body.sourcePlatform ?? null,
        body.title || downloaded.name || "",
        asset.path,
        JSON.stringify(nextAssetsConfig),
      );
      return res.status(201).json(workflowView(updated!));
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  if (action === "cozyclay/export" && req.method === "GET") {
    const assetsConfig = (workflow.assets_config || {}) as Partial<WorkflowAssetsConfig>;
    const shots = (Array.isArray(workflow.shots) ? workflow.shots : []) as WorkflowShot[];
    const project = buildCozyClayProjectV5({
      workflowId: workflow.id,
      title: workflow.title,
      characters: [
        { id: "char_presenter", name: "主播" },
        ...(assetsConfig.characters || []).map((c) => ({ id: c.id, name: c.name })),
      ],
      props: (assetsConfig.props || []).map((p) => ({
        id: p.id,
        name: p.name,
        note: p.note,
      })),
      shots,
    });
    const nextState = {
      ...(workflow.cozyclay_state || {}),
      exportedAt: new Date().toISOString(),
    };
    await db.$executeRawUnsafe(
      "UPDATE public.commerce_talk_workflows SET cozyclay_state=$2::jsonb, updated_at=now() WHERE id=$1::uuid",
      workflow.id,
      JSON.stringify(nextState),
    );
    if (req.query.download === "1") {
      res.setHeader(
        "Content-Disposition",
        `attachment; filename="xuti-previs-${String(workflow.id).slice(0, 8)}.cclayproject"`,
      );
    }
    return res.json(project);
  }

  // AI 代码自动化智能剪辑：调用大模型（带确定性节奏编排降级）自动编排全部分镜的转场、滤镜、特效、运镜动画与动态字幕
  if (action === "ai-edit" && req.method === "POST") {
    const input = parse(aiEditWorkflowInputSchema, await readBody());
    const shots = (Array.isArray(workflow.shots) ? workflow.shots : []) as WorkflowShot[];
    if (!shots.length) {
      fail("NO_SHOTS", "当前工作流尚无分镜，请先生成分镜脚本或新增分镜后再执行 AI 智能剪辑", 400);
    }

    const fallback = buildHeuristicPostEditPlan(shots, input);
    let plan = fallback;
    let engine: "llm" | "heuristic" = "heuristic";
    const wfAssets = (workflow.assets_config || {}) as Partial<WorkflowAssetsConfig>;
    const editKb = await resolveAigcKnowledgeContext(actor, {
      domain: "talk_video",
      query: [
        String(workflow.title || ""),
        input.preset,
        input.instruction,
        shots.slice(0, 4).map((s) => `${s.title} ${s.caption}`).join(" "),
      ]
        .filter(Boolean)
        .join(" "),
      enabled: input.knowledgeEnabled ?? wfAssets.knowledgeEnabled ?? true,
      pinnedNoteIds: input.knowledgeNoteIds?.length
        ? input.knowledgeNoteIds
        : wfAssets.knowledgeNoteIds || [],
      limit: 5,
    }).catch(() => ({ promptBlock: "", hits: [] as AigcKnowledgeHitSummary[], confidentialHitCount: 0 }));

    try {
      const modelConfig = (workflow.model_config || {}) as Partial<WorkflowModelConfig>;
      const systemPrompt = [
        "你是资深服装短视频与 Adobe After Effects 后期剪辑导演。",
        "请根据用户的剪辑指令与分镜脚本，为每个分镜编排最契合节奏的后期剪辑参数（仅输出合法 JSON）。",
        `可选 transition: ${workflowTransitions.join(", ")}（第1镜固定 none）`,
        `可选 filter: ${workflowFilters.join(", ")}`,
        `可选 effect: ${workflowEffects.join(", ")}`,
        `可选 motion: ${workflowMotions.join(", ")}`,
        `可选 subtitleStyle: ${workflowSubtitleStyles.join(", ")}`,
        "JSON 格式：{ \"summary\": \"一句话剪辑思路\", \"shots\": [{ \"id\": \"S01\", \"postEdit\": { \"transition\": \"none\", \"transitionDurationSec\": 0.4, \"filter\": \"warm_fashion\", \"effect\": \"flash_in\", \"motion\": \"pop_in\", \"subtitleStyle\": \"hormozi_pop\", \"titleOverlay\": \"显瘦神裤\" } }] }",
        editKb.promptBlock ? `\n${editKb.promptBlock}` : "",
      ]
        .filter(Boolean)
        .join("\n");
      const userPrompt = JSON.stringify({
        preset: input.preset,
        instruction: input.instruction || "自动优化服装带货短视频的节奏、转场、滤镜、特效、运镜与字幕动效",
        title: workflow.title,
        shots: shots.map((s) => ({
          id: s.id,
          title: s.title,
          type: s.type,
          durationSec: s.durationSec,
          caption: s.caption,
          action: s.action,
        })),
      });
      const raw = await callWorkflowLlm(
        studio,
        modelConfig.scriptModel,
        systemPrompt,
        userPrompt,
      );
      plan = sanitizeAiPostEditResponse(raw, shots, fallback);
      engine = "llm";
    } catch {
      // 未配置外部大模型或网络异常时，无缝降级为内置智能节奏编排引擎，保证功能 100% 可用
      plan = fallback;
      engine = "heuristic";
    }

    const nextShots: WorkflowShot[] = shots.map((shot) => ({
      ...shot,
      postEdit: plan.shotEdits[shot.id] || shot.postEdit,
    }));
    const nextAssetsConfig = {
      ...(workflow.assets_config || {}),
      postEditDefaults: plan.postEditDefaults,
      knowledgeEnabled: input.knowledgeEnabled ?? wfAssets.knowledgeEnabled ?? true,
      knowledgeNoteIds: input.knowledgeNoteIds?.length
        ? input.knowledgeNoteIds
        : wfAssets.knowledgeNoteIds || [],
      ...(editKb.hits.length ? { knowledgeLastHits: editKb.hits } : {}),
    };

    const updated = await one(
      db,
      `UPDATE public.commerce_talk_workflows
       SET shots=$2::jsonb,
           assets_config=$3::jsonb,
           message=$4,
           revision=revision+1,
           updated_at=now()
       WHERE id=$1::uuid RETURNING *`,
      workflow.id,
      JSON.stringify(nextShots),
      JSON.stringify(nextAssetsConfig),
      plan.summary,
    );
    return res.json({
      workflow: workflowView(updated!),
      summary: plan.summary,
      engine,
      knowledgeHits: editKb.hits,
      confidentialHitCount: editKb.confidentialHitCount,
    });
  }

  // 一键应用商业视频精修 / 精剪预设并保存至工作流配置，同时探测本机 GPU 桌面助手在线状态
  if (action === "polish" && req.method === "POST") {
    const polishInputSchema = z
      .object({
        enabled: z.boolean().default(true),
        preset: z.enum(workflowPolishPresets).default("commercial_luxury"),
        trimSilence: z.boolean().optional(),
        audioMastering: z.boolean().optional(),
        visualPolish: z.boolean().optional(),
        colorGrade: z.enum(workflowPolishColorGrades).optional(),
        smoothFps: z.union([z.literal(30), z.literal(60)]).optional(),
        preferLocalGpu: z.boolean().optional(),
        applyAiPostEdit: z.boolean().optional(),
      })
      .strict();
    const input = parse(polishInputSchema, await readBody());
    const presetDefaults: Record<
      (typeof workflowPolishPresets)[number],
      Omit<WorkflowPolishConfig, "enabled" | "preset">
    > = {
      standard: {
        trimSilence: false,
        audioMastering: true,
        visualPolish: false,
        colorGrade: "keep",
        smoothFps: 30,
        preferLocalGpu: false,
      },
      commercial_luxury: {
        trimSilence: true,
        audioMastering: true,
        visualPolish: true,
        colorGrade: "cinema_oriental",
        smoothFps: 30,
        preferLocalGpu: false,
      },
      douyin_fast: {
        trimSilence: true,
        audioMastering: true,
        visualPolish: true,
        colorGrade: "douyin_vivid",
        smoothFps: 60,
        preferLocalGpu: false,
      },
      local_gpu_flagship: {
        trimSilence: true,
        audioMastering: true,
        visualPolish: true,
        colorGrade: "luxury_clean",
        smoothFps: 60,
        preferLocalGpu: true,
      },
    };
    const basePreset = presetDefaults[input.preset];
    const nextPolish = workflowPolishConfigSchema.parse({
      enabled: input.enabled,
      preset: input.preset,
      trimSilence: input.trimSilence ?? basePreset.trimSilence,
      audioMastering: input.audioMastering ?? basePreset.audioMastering,
      visualPolish: input.visualPolish ?? basePreset.visualPolish,
      colorGrade: input.colorGrade ?? basePreset.colorGrade,
      smoothFps: input.smoothFps ?? basePreset.smoothFps,
      preferLocalGpu: input.preferLocalGpu ?? basePreset.preferLocalGpu,
    });
    const shots = (Array.isArray(workflow.shots) ? workflow.shots : []) as WorkflowShot[];
    let nextShots = shots;
    let aiSummary = "";
    if (input.applyAiPostEdit && shots.length > 0) {
      const mappedPreset =
        input.preset === "douyin_fast"
          ? "douyin_viral"
          : input.preset === "commercial_luxury"
            ? "editorial_cool"
            : "clean_talk";
      const plan = buildHeuristicPostEditPlan(shots, {
        preset: mappedPreset,
        instruction: "商业精修精剪节奏优化",
      });
      nextShots = shots.map((s) => ({
        ...s,
        postEdit: plan.shotEdits[s.id] || s.postEdit,
      }));
      aiSummary = plan.summary;
    }
    const nextAssetsConfig = {
      ...(workflow.assets_config || {}),
      polishConfig: nextPolish,
    };
    const summaryText = nextPolish.enabled
      ? `已启用「${
          input.preset === "commercial_luxury"
            ? "高定品牌精修"
            : input.preset === "douyin_fast"
              ? "抖音快节奏卡点"
              : input.preset === "local_gpu_flagship"
                ? "本机 GPU 旗舰精修"
                : "标准精修"
        }」（${[
          nextPolish.trimSilence ? "去气口" : "",
          nextPolish.audioMastering ? "-14 LUFS 母带与闪避" : "",
          nextPolish.visualPolish ? "去噪锐化调色" : "",
          `${nextPolish.smoothFps}fps`,
        ]
          .filter(Boolean)
          .join(" · ")}）${aiSummary ? `；${aiSummary}` : ""}`
      : "已关闭商业视频精修管线";
    const [updated, readyDevice] = await Promise.all([
      one(
        db,
        `UPDATE public.commerce_talk_workflows
         SET assets_config=$2::jsonb,
             shots=$3::jsonb,
             message=$4,
             revision=revision+1,
             updated_at=now()
         WHERE id=$1::uuid RETURNING *`,
        workflow.id,
        JSON.stringify(nextAssetsConfig),
        JSON.stringify(nextShots),
        summaryText.slice(0, 240),
      ),
      findReadyLocalPythonDevice(actor.id).catch(() => null),
    ]);
    return res.json({
      workflow: workflowView(updated!),
      polishConfig: nextPolish,
      summary: summaryText,
      localGpuAvailable: Boolean(readyDevice),
      localDeviceName: readyDevice?.name || null,
    });
  }

  // 导出剪映专业版兼容草稿包 (.zip，含 draft_content.json、真实配音文件与 OTIO 清单)
  if (action === "jianying-draft" && req.method === "GET") {
    const assetsConfig = (workflow.assets_config || {}) as Partial<WorkflowAssetsConfig>;
    const shots = (Array.isArray(workflow.shots) ? workflow.shots : []) as WorkflowShot[];
    const draft = buildJianyingDraftFiles({
      id: workflow.id,
      title: workflow.title,
      aspectRatio: assetsConfig.aspectRatio,
      polishConfig: assetsConfig.polishConfig,
      shots,
    });
    const zip = new JSZip();
    zip.file("draft_content.json", draft.draftContentJson);
    zip.file("draft_meta_info.json", draft.draftMetaInfoJson);
    zip.file("timeline_otio_lite.json", draft.otioTimelineJson);
    zip.file("导入剪映说明.txt", draft.readmeText);
    for (const shot of shots) {
      if (!shot.audioAssetId) continue;
      const loadedAudio = await studio.store
        .readAsset(shot.audioAssetId)
        .catch(() => null);
      if (loadedAudio?.buffer?.length) {
        zip.file(`media/audio/${shot.id}.mp3`, loadedAudio.buffer);
      }
    }
    const buffer = await zip.generateAsync({ type: "nodebuffer" });
    res.setHeader("Content-Type", "application/zip");
    if (req.query.download === "1") {
      res.setHeader(
        "Content-Disposition",
        `attachment; filename="xuti-jianying-draft-${String(workflow.id).slice(0, 8)}.zip"`,
      );
    }
    res.setHeader("Content-Length", String(buffer.byteLength));
    return res.end(buffer);
  }

  // 导出标准 Adobe After Effects ExtendScript (.jsx) 自动化剪辑脚本
  if (action === "ae-script" && req.method === "GET") {
    const assetsConfig = (workflow.assets_config || {}) as Partial<WorkflowAssetsConfig>;
    const shots = (Array.isArray(workflow.shots) ? workflow.shots : []) as WorkflowShot[];
    const script = buildAfterEffectsScript({
      id: workflow.id,
      title: workflow.title,
      aspectRatio: assetsConfig.aspectRatio,
      shots,
    });
    res.setHeader("Content-Type", "application/javascript; charset=utf-8");
    if (req.query.download === "1") {
      res.setHeader(
        "Content-Disposition",
        `attachment; filename="xuti-ae-edit-${String(workflow.id).slice(0, 8)}.jsx"`,
      );
    }
    return res.send(script);
  }

  /** 生成单镜或全部分镜深度灰模视频（默认免密钥内置 Depth Anything V2，可选 RunningHub） */
  if (action === "previs/depth-greybox" && req.method === "POST") {
    const body = parse(
      z
        .object({
          shotIds: z.array(z.string().max(64)).max(24).optional(),
          engine: z.enum(["builtin", "runninghub"]).default("builtin"),
        })
        .strict(),
      await readBody(),
    );
    const depthEngine = body.engine;
    if (depthEngine === "runninghub" && !studio.config.runninghubApiKey) {
      fail(
        "DEPTH_NOT_CONFIGURED",
        "尚未配置 RunningHub 深度视频 API Key，可切回「内置 Depth Anything V2（免密钥）」直接生成灰模视频，或在「系统设置 → AI 模型管理」配置密钥",
        503,
      );
    }
    const prevState = (workflow.cozyclay_state || {}) as Partial<WorkflowCozyClayState>;
    const prevJob = prevState.depthJob;
    if (
      prevJob?.status === "running" &&
      Date.now() - Date.parse(prevJob.updatedAt || "") < 8 * 60_000
    ) {
      fail("DEPTH_BUSY", "深度灰模生成任务正在后台运行中，请稍候", 409);
    }
    const shots = (Array.isArray(workflow.shots) ? workflow.shots : []) as WorkflowShot[];
    if (!shots.length) {
      fail("SHOTS_REQUIRED", "请先拆分分镜后再生成深度灰模视频", 400);
    }
    const requestedIds = body.shotIds?.length ? new Set(body.shotIds) : null;
    let targetShots = requestedIds
      ? shots.filter((s) => requestedIds.has(s.id))
      : shots.filter((s) => !s.greyboxAssetId);
    if (!targetShots.length && !requestedIds) {
      targetShots = shots;
    }
    if (!targetShots.length) {
      fail("SHOT_NOT_FOUND", "未找到待生成灰模的目标分镜", 404);
    }
    const targetShotIds = targetShots.map((s) => s.id);
    const engineInitLabel =
      depthEngine === "runninghub"
        ? "RunningHub 深度视频模型"
        : "内置 Depth Anything V2 深度引擎（免密钥）";
    const nextCozyclayState: Partial<WorkflowCozyClayState> = {
      ...prevState,
      depthJob: {
        status: "running",
        targetShotIds,
        completedCount: 0,
        totalCount: targetShotIds.length,
        message: `正在启动${engineInitLabel}生成灰模（0/${targetShotIds.length}）…`,
        updatedAt: new Date().toISOString(),
      },
    };
    const updated = await one(
      db,
      `UPDATE public.commerce_talk_workflows
       SET cozyclay_state=$2::jsonb, revision=revision+1, updated_at=now()
       WHERE id=$1::uuid RETURNING *`,
      workflow.id,
      JSON.stringify(nextCozyclayState),
    );
    // 异步在后台并发跑完灰模生成，前端通过 3.5s 轮询实时读取进度
    void runWorkflowDepthGreyboxBatch(
      studio,
      actor,
      String(workflow.id),
      targetShotIds,
      depthEngine,
    ).catch(() => {});
    return res.status(202).json(workflowView(updated!));
  }

  if (action === "advance" && req.method === "POST") {
    const { action: step } = parse(advanceWorkflowInputSchema, await readBody());
    if (workflowActiveStages.includes(workflow.stage)) {
      fail("WORKFLOW_BUSY", "当前步骤正在后台处理中，请稍候", 409);
    }
    let nextStage: WorkflowStage = workflow.stage;
    let nextRunMode: WorkflowRunMode = workflow.run_mode;
    const cozyclayState = {
      ...(workflow.cozyclay_state || {}),
    } as WorkflowCozyClayState;

    if (step === "deconstruct") nextStage = "deconstructing";
    else if (step === "script") nextStage = "scripting";
    else if (step === "storyboard") nextStage = "storyboarding";
    else if (step === "skip_previs") {
      cozyclayState.skipped = true;
      nextStage = "producing";
    } else if (step === "produce") nextStage = "producing";
    else if (step === "render") nextStage = "rendering";
    else if (step === "auto_finish") {
      nextRunMode = "auto";
      if (workflow.stage === "draft")
        nextStage = workflow.source_url && !workflow.reference_asset_id ? "importing" : "deconstructing";
      else if (workflow.stage === "review_deconstruct") nextStage = "scripting";
      else if (workflow.stage === "review_script") nextStage = "storyboarding";
      else if (workflow.stage === "review_storyboard" || workflow.stage === "previs")
        nextStage = "producing";
      else if (workflow.stage === "review_clips") nextStage = "rendering";
      else nextStage = "deconstructing";
    }

    const updated = await one(
      db,
      `UPDATE public.commerce_talk_workflows
       SET stage=$2, run_mode=$3, cozyclay_state=$4::jsonb, message=NULL, revision=revision+1, updated_at=now()
       WHERE id=$1::uuid RETURNING *`,
      workflow.id,
      nextStage,
      nextRunMode,
      JSON.stringify(cozyclayState),
    );
    return res.status(202).json(workflowView(updated!));
  }

  if (shotId && shotAction === "detach-audio" && req.method === "POST") {
    const shots = ([...(Array.isArray(workflow.shots) ? workflow.shots : [])] as WorkflowShot[]);
    const idx = shots.findIndex((s) => s.id === shotId);
    if (idx < 0) fail("SHOT_NOT_FOUND", "找不到该分镜", 404);
    const shot = shots[idx];

    let sourceAssetId: string | undefined;
    let isRef = false;
    if (shot.clipAssetId) {
      sourceAssetId = shot.clipAssetId;
    } else if (workflow.reference_asset_id) {
      sourceAssetId = String(workflow.reference_asset_id);
      isRef = true;
    }
    if (!sourceAssetId) {
      fail("NO_VIDEO_FOR_AUDIO", "该分镜暂无可分离音频的视频素材", 400);
    }
    const loaded = await studio.store.readAsset(sourceAssetId);
    if (!loaded?.buffer) {
      fail("NO_VIDEO_FOR_AUDIO", "源视频素材已失效，请重新生成或上传", 400);
    }

    let startOffset = 0;
    const durSec = Math.max(1, Math.min(30, Number(shot.durationSec) || 5));
    if (isRef) {
      for (let i = 0; i < idx; i++) {
        startOffset += Math.max(1, Number(shots[i]?.durationSec) || 5);
      }
    }

    const tempDir = await mkdtemp(join(tmpdir(), "xuti-detach-audio-"));
    try {
      const srcPath = join(tempDir, "source.mp4");
      const outMp3 = join(tempDir, "detached.mp3");
      await writeFile(srcPath, loaded.buffer);
      let probeLog = "";
      try {
        probeLog = await runMedia(
          ["-hide_banner", "-i", srcPath, "-t", "0.1", "-f", "null", "-"],
          undefined,
          20_000,
        );
      } catch (err) {
        probeLog = err instanceof Error ? err.message : "";
      }
      if (!/Stream\s+#.*Audio:/i.test(probeLog)) {
        fail(
          "NO_AUDIO_STREAM",
          "当前分镜视频不含可分离的音轨，可直接从配音轨选择音频库声音",
          400,
        );
      }
      const ffmpegArgs = [
        "-y",
        ...(isRef ? ["-ss", String(startOffset)] : []),
        "-i",
        srcPath,
        ...(isRef ? ["-t", String(durSec)] : []),
        "-vn",
        "-ac",
        "2",
        "-ar",
        "48000",
        "-b:a",
        "192k",
        outMp3,
      ];
      await runMedia(ffmpegArgs, undefined, 60_000);
      const mp3Buf = await readFile(outMp3);
      if (!mp3Buf.length) {
        fail("NO_AUDIO_STREAM", "音频分离结果为空，请确认视频包含有效音轨", 400);
      }
      const saved = await studio.store.putAsset({
        buffer: mp3Buf,
        name: `分离音频-${shot.id}.mp3`,
        kind: "workflow_audio",
        mime: "audio/mpeg",
        ownerId: actor.id,
        projectId: workflow.id,
        source: `commerce-talk-workflow:${workflow.id}:detached-audio:${shot.id}`,
      });
      shots[idx] = {
        ...shot,
        audioAssetId: saved.path,
        audioMuted: true,
        audioLabel: `分离音频 · ${shot.title || shot.id}`.slice(0, 120),
        audioSource: "detached",
        audioVoiceId: undefined,
      };
      const updated = await one(
        db,
        `UPDATE public.commerce_talk_workflows
         SET shots=$2::jsonb, revision=revision+1, updated_at=now()
         WHERE id=$1::uuid RETURNING *`,
        workflow.id,
        JSON.stringify(shots),
      );
      return res.json(workflowView(updated!));
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  }

  if (shotId && shotAction === "bind-audio" && req.method === "POST") {
    const bindAudioSchema = z.discriminatedUnion("mode", [
      z
        .object({
          mode: z.literal("asset"),
          assetId: z.string().min(1).max(120),
          label: z.string().trim().max(120).optional(),
          muteVideoAudio: z.boolean().optional(),
        })
        .strict(),
      z
        .object({
          mode: z.literal("voice_tts"),
          voiceId: z.string().uuid(),
          text: z.string().trim().max(500).optional(),
          applyAll: z.boolean().optional(),
          muteVideoAudio: z.boolean().optional(),
          emotionPreset: z.enum(workflowVoiceEmotionPresets).optional(),
          customInstruction: z.string().trim().max(180).optional(),
          rate: z.number().min(0.75).max(1.35).optional(),
          pitch: z.number().min(0.85).max(1.18).optional(),
        })
        .strict(),
      z
        .object({
          mode: z.literal("system_tts"),
          voice: z.enum(bailianSystemSpeechVoices),
          text: z.string().trim().max(500).optional(),
          applyAll: z.boolean().optional(),
          muteVideoAudio: z.boolean().optional(),
          emotionPreset: z.enum(workflowVoiceEmotionPresets).optional(),
          customInstruction: z.string().trim().max(180).optional(),
          rate: z.number().min(0.75).max(1.35).optional(),
          pitch: z.number().min(0.85).max(1.18).optional(),
        })
        .strict(),
      z.object({ mode: z.literal("clear") }).strict(),
    ]);
    const body = parse(bindAudioSchema, await readBody());
    const shots = ([...(Array.isArray(workflow.shots) ? workflow.shots : [])] as WorkflowShot[]);
    const idx = shots.findIndex((s) => s.id === shotId);
    if (idx < 0) fail("SHOT_NOT_FOUND", "找不到该分镜", 404);

    if (body.mode === "clear") {
      shots[idx] = {
        ...shots[idx],
        audioAssetId: undefined,
        audioLabel: undefined,
        audioSource: undefined,
        audioVoiceId: undefined,
        audioEmotion: undefined,
        audioEmotionLabel: undefined,
        audioInstruction: undefined,
        audioRate: undefined,
        audioPitch: undefined,
      };
    } else if (body.mode === "asset") {
      const storeMeta = (studio.store?.data?.assets || {})[body.assetId] as
        | Record<string, any>
        | undefined;
      if (storeMeta && String(storeMeta.ownerId || "") !== String(actor.id)) {
        fail("FORBIDDEN", "无权引用其他账号的音频素材", 403);
      }
      const loaded = await studio.store.readAsset(body.assetId);
      if (!loaded?.buffer) {
        fail("ASSET_NOT_FOUND", "找不到该音频素材或文件已失效", 404);
      }
      shots[idx] = {
        ...shots[idx],
        audioAssetId: body.assetId,
        audioLabel: (body.label || String(storeMeta?.name || "音频库素材")).slice(0, 120),
        audioSource: "library_asset",
        audioVoiceId: undefined,
        ...(typeof body.muteVideoAudio === "boolean"
          ? { audioMuted: body.muteVideoAudio }
          : {}),
      };
    } else if (body.mode === "voice_tts") {
      const voices = await currentBailianCommerceVoices(actor).catch(() => []);
      const voiceMeta = voices.find((v) => v.id === body.voiceId);
      const voiceName = voiceMeta?.name || "克隆音色";
      const targets = body.applyAll
        ? shots
            .map((s, i) => ({ s, i }))
            .filter(({ s, i }) => i === idx || Boolean((s.caption || "").trim()))
        : [{ s: shots[idx], i: idx }];
      const wfAssets = (workflow.assets_config || {}) as Partial<WorkflowAssetsConfig>;
      const wfModelCfg = (workflow.model_config || {}) as Partial<WorkflowModelConfig>;
      const directedShots = shots.map((s, i) =>
        i === idx && body.text?.trim() ? { ...s, caption: body.text.trim() } : s,
      );
      const { directions } = await planWorkflowVoiceDirections({
        title: String(workflow.title || ""),
        creativeBrief: wfAssets.creativeBrief || "",
        shots: directedShots,
        targetIndices: targets.map((t) => t.i),
        emotionPreset: body.emotionPreset ?? "auto",
        customInstruction: body.customInstruction,
        rateOverride: body.rate,
        pitchOverride: body.pitch,
        callLlm: async (sys, usr) =>
          JSON.stringify(
            await callWorkflowLlm(studio, wfModelCfg.scriptModel, sys, usr),
          ),
      });
      const maxCny = Math.max(1, Number(workflow.max_speech_cny ?? 10));
      let synthCount = 0;
      for (const target of targets) {
        const speakText = (
          target.i === idx && body.text?.trim() ? body.text : target.s.caption || ""
        ).trim();
        if (!speakText) {
          if (target.i === idx) fail("EMPTY_CAPTION", "请先填写配音文案后再生成声音", 400);
          continue;
        }
        const dir = directions[target.s.id];
        const speechRes = await advanceBailianCommerceSpeech(
          { actor, requestId: randomUUID() } as Context,
          {
            runId: randomUUID(),
            voiceId: body.voiceId,
            text: speakText.slice(0, 500),
            maxCny,
            ...(dir?.instruction ? { instruction: dir.instruction } : {}),
            ...(dir?.rate !== undefined ? { rate: dir.rate } : {}),
            ...(dir?.pitch !== undefined ? { pitch: dir.pitch } : {}),
          },
        );
        if (speechRes.status !== "ready" || !speechRes.audio) {
          fail(
            "VOICE_TTS_FAILED",
            speechRes.note || "克隆音色配音生成失败，请稍后重试",
            502,
          );
        }
        const saved = await studio.store.putAsset({
          buffer: speechRes.audio,
          name: `${voiceName}-${target.s.id}.mp3`,
          kind: "workflow_audio",
          mime: "audio/mpeg",
          ownerId: actor.id,
          projectId: workflow.id,
          source: `commerce-talk-workflow:${workflow.id}:voice-tts:${target.s.id}`,
        });
        shots[target.i] = {
          ...shots[target.i],
          audioAssetId: saved.path,
          audioLabel: `音色 · ${voiceName}`.slice(0, 120),
          audioSource: "library_voice",
          audioVoiceId: body.voiceId,
          ...(dir
            ? {
                audioEmotion: dir.emotionPreset,
                audioEmotionLabel: dir.emotionLabel,
                audioInstruction: dir.instruction,
                audioRate: dir.rate,
                audioPitch: dir.pitch,
              }
            : {}),
          ...(typeof body.muteVideoAudio === "boolean"
            ? { audioMuted: body.muteVideoAudio }
            : {}),
        };
        synthCount++;
      }
      if (!synthCount) {
        fail("EMPTY_CAPTION", "没有可合成配音的台词文案", 400);
      }
    } else if (body.mode === "system_tts") {
      const conn = await getBailianVoiceConnection();
      if (!conn) {
        fail(
          "BAILIAN_VOICE_NOT_CONFIGURED",
          "请管理员在「AIGC 服务配置」的百炼音色连接中设置北京业务空间与 API Key",
          503,
        );
      }
      const voiceLabelMap: Record<string, string> = {
        longanhuan: "龙安欢",
        longanyang: "龙安阳",
        longhuhu_v3: "龙呼呼",
        longpaopao_v3: "龙泡泡",
      };
      const voiceName = voiceLabelMap[body.voice] || body.voice;
      const targets = body.applyAll
        ? shots
            .map((s, i) => ({ s, i }))
            .filter(({ s, i }) => i === idx || Boolean((s.caption || "").trim()))
        : [{ s: shots[idx], i: idx }];
      const wfAssets = (workflow.assets_config || {}) as Partial<WorkflowAssetsConfig>;
      const wfModelCfg = (workflow.model_config || {}) as Partial<WorkflowModelConfig>;
      const directedShots = shots.map((s, i) =>
        i === idx && body.text?.trim() ? { ...s, caption: body.text.trim() } : s,
      );
      const { directions } = await planWorkflowVoiceDirections({
        title: String(workflow.title || ""),
        creativeBrief: wfAssets.creativeBrief || "",
        shots: directedShots,
        targetIndices: targets.map((t) => t.i),
        emotionPreset: body.emotionPreset ?? "auto",
        customInstruction: body.customInstruction,
        rateOverride: body.rate,
        pitchOverride: body.pitch,
        callLlm: async (sys, usr) =>
          JSON.stringify(
            await callWorkflowLlm(studio, wfModelCfg.scriptModel, sys, usr),
          ),
      });
      let synthCount = 0;
      for (const target of targets) {
        const speakText = (
          target.i === idx && body.text?.trim() ? body.text : target.s.caption || ""
        ).trim();
        if (!speakText) {
          if (target.i === idx) fail("EMPTY_CAPTION", "请先填写配音文案后再生成声音", 400);
          continue;
        }
        const dir = directions[target.s.id];
        const synth = await synthesizeBailianSystemSpeech(conn, {
          voice: body.voice,
          text: speakText.slice(0, 500),
          feature: "commerce_bailian_speech",
          ...(dir?.instruction ? { instruction: dir.instruction } : {}),
          ...(dir?.rate !== undefined ? { rate: dir.rate } : {}),
          ...(dir?.pitch !== undefined ? { pitch: dir.pitch } : {}),
        });
        const saved = await studio.store.putAsset({
          buffer: synth.bytes,
          name: `${voiceName}-${target.s.id}.mp3`,
          kind: "workflow_audio",
          mime: "audio/mpeg",
          ownerId: actor.id,
          projectId: workflow.id,
          source: `commerce-talk-workflow:${workflow.id}:system-tts:${target.s.id}`,
        });
        shots[target.i] = {
          ...shots[target.i],
          audioAssetId: saved.path,
          audioLabel: `系统 · ${voiceName}`.slice(0, 120),
          audioSource: "library_voice",
          audioVoiceId: `system:${body.voice}`,
          ...(dir
            ? {
                audioEmotion: dir.emotionPreset,
                audioEmotionLabel: dir.emotionLabel,
                audioInstruction: dir.instruction,
                audioRate: dir.rate,
                audioPitch: dir.pitch,
              }
            : {}),
          ...(typeof body.muteVideoAudio === "boolean"
            ? { audioMuted: body.muteVideoAudio }
            : {}),
        };
        synthCount++;
      }
      if (!synthCount) {
        fail("EMPTY_CAPTION", "没有可合成配音的台词文案", 400);
      }
    }

    const updated = await one(
      db,
      `UPDATE public.commerce_talk_workflows
       SET shots=$2::jsonb, revision=revision+1, updated_at=now()
       WHERE id=$1::uuid RETURNING *`,
      workflow.id,
      JSON.stringify(shots),
    );
    return res.json(workflowView(updated!));
  }

  if (shotId && shotAction === "regenerate" && req.method === "POST") {
    const body = parse(
      z
        .object({
          target: z.enum(["storyboard", "clip"]),
          videoModelOverride: z.string().trim().max(160).optional(),
        })
        .strict(),
      await readBody(),
    );
    const shots = ([...(workflow.shots || [])] as WorkflowShot[]);
    const idx = shots.findIndex((s) => s.id === shotId);
    if (idx < 0) fail("SHOT_NOT_FOUND", "找不到该分镜", 404);
    if (body.target === "storyboard") {
      shots[idx] = {
        ...shots[idx],
        storyboardAssetId: undefined,
        status: "pending",
        error: undefined,
      };
    } else {
      shots[idx] = {
        ...shots[idx],
        clipAssetId: undefined,
        operationId: undefined,
        videoModelOverride: body.videoModelOverride ?? shots[idx].videoModelOverride,
        status: "ready",
        error: undefined,
      };
    }
    const nextStage: WorkflowStage =
      body.target === "storyboard" ? "storyboarding" : "producing";
    const updated = await one(
      db,
      `UPDATE public.commerce_talk_workflows
       SET shots=$2::jsonb, stage=$3, message=NULL, revision=revision+1, updated_at=now()
       WHERE id=$1::uuid RETURNING *`,
      workflow.id,
      JSON.stringify(shots),
      nextStage,
    );
    return res.status(202).json(workflowView(updated!));
  }

  return res.status(405).json({ error: "不支持此操作" });
}

const activeDepthWorkflows = new Set<string>();

/** 后台并发执行深度视频推理（默认免密钥内置 Depth Anything V2，可选 RunningHub），将真实灰模 MP4 绑定回对应分镜 */
export async function runWorkflowDepthGreyboxBatch(
  studio: Studio,
  actor: Actor,
  workflowId: string,
  targetShotIds: string[],
  engine: "builtin" | "runninghub" = "builtin",
): Promise<void> {
  if (activeDepthWorkflows.has(workflowId)) return;
  activeDepthWorkflows.add(workflowId);
  try {
    const wf = await one(
      db,
      "SELECT * FROM public.commerce_talk_workflows WHERE id=$1::uuid AND user_id=$2::bigint",
      workflowId,
      actor.id,
    );
    if (!wf) return;

    const shots = ([...(Array.isArray(wf.shots) ? wf.shots : [])] as WorkflowShot[]);
    const assetsConfig = (wf.assets_config || {}) as Partial<WorkflowAssetsConfig>;
    const modelConfig = (wf.model_config || {}) as WorkflowModelConfig;
    let cozyclayState: Partial<WorkflowCozyClayState> = {
      ...((wf.cozyclay_state || {}) as Partial<WorkflowCozyClayState>),
    };

    const totalCount = targetShotIds.length;
    let completedCount = 0;
    let successCount = 0;
    let failCount = 0;
    let firstError = "";
    let usedDepthModel = false;
    let usedHeuristic = false;
    let persistQueue = Promise.resolve();

    const persistState = (status: "running" | "completed" | "failed", message: string) => {
      const nextState: Partial<WorkflowCozyClayState> = {
        ...cozyclayState,
        depthJob: {
          status,
          targetShotIds,
          completedCount,
          totalCount,
          message: message.slice(0, 290),
          updatedAt: new Date().toISOString(),
        },
      };
      cozyclayState = nextState;
      const snapshotShots = JSON.stringify(shots);
      const snapshotState = JSON.stringify(nextState);
      persistQueue = persistQueue.then(async () => {
        await db.$executeRawUnsafe(
          `UPDATE public.commerce_talk_workflows
           SET shots=$2::jsonb, cozyclay_state=$3::jsonb, updated_at=now()
           WHERE id=$1::uuid`,
          workflowId,
          snapshotShots,
          snapshotState,
        );
      });
      return persistQueue;
    };

    let client: InstanceType<typeof RunningHubDepthClient> | null = null;
    let graph: Record<string, unknown> | null = null;
    if (engine === "runninghub") {
      client = new RunningHubDepthClient({
        apiKey: studio.config.runninghubApiKey,
        workflowId:
          studio.config.runninghubWorkflowId || RUNNINGHUB_DEPTH_WORKFLOW_ID,
        recordUsage: studio.config.recordAiReceipt,
      });
      try {
        const preflight = await client.preflight();
        graph = preflight.graph;
      } catch (err) {
        await persistState(
          "failed",
          err instanceof Error
            ? err.message
            : "RunningHub 深度工作流校验失败，请检查密钥与工作流配置",
        );
        return;
      }
    }

    const imgRoute = keyframeImageRoute(studio.config, {
      modelId: modelConfig.storyboardImageModel,
    });
    const imageReady = imageRouteConfigured(studio.config, imgRoute);

    // 预计算每镜在参考原片上的累计起始秒数
    const offsetByShotId = new Map<string, number>();
    let accSec = 0;
    for (const s of shots) {
      offsetByShotId.set(s.id, accSec);
      accSec += Math.max(2, Number(s.durationSec) || 5);
    }

    let cursor = 0;
    const workerCount = Math.min(2, targetShotIds.length);
    const workers = Array.from({ length: workerCount }, async () => {
      while (cursor < targetShotIds.length) {
        const myShotId = targetShotIds[cursor++];
        const idx = shots.findIndex((s) => s.id === myShotId);
        if (idx < 0) {
          completedCount++;
          continue;
        }
        const shot = shots[idx];
        const tempDir = await mkdtemp(join(tmpdir(), "xuti-wf-depth-"));
        try {
          const inputMp4 = join(tempDir, "input.mp4");
          const outGreyboxMp4 = join(tempDir, "greybox.mp4");
          let boundFirstFrameAssetId = shot.firstFrameAssetId || shot.storyboardAssetId;
          const durSec = Math.max(3, Math.min(12, Math.round(shot.durationSec || 5)));

          // 辅助：为纯脚本分镜获取或现生单幅首帧图
          const ensureShotImageBuffer = async (): Promise<Buffer> => {
            let sourceImgBuf: Buffer | undefined;
            if (boundFirstFrameAssetId) {
              const imgLoaded = await studio.store.readAsset(boundFirstFrameAssetId);
              if (imgLoaded?.buffer) sourceImgBuf = imgLoaded.buffer;
            }
            if (!sourceImgBuf && imageReady) {
              const prompt = buildSingleFrameStoryboardPrompt({
                shot,
                assetsConfig,
                hasRefs: false,
              });
              const body = keyframeImageBody(imgRoute, {
                prompt,
                images: [],
                aspectRatio: assetsConfig.aspectRatio || "9:16",
                allowFlexibleRefs: true,
              });
              const imgTaskId = await submitKeyframe(studio.config, imgRoute, body);
              let imgUrl = "";
              for (let poll = 0; poll < 40; poll++) {
                await new Promise((r) => setTimeout(r, poll === 0 ? 1500 : 2000));
                const res = await pollKeyframe(studio.config, imgRoute, imgTaskId);
                if (!res.pending) {
                  if (res.state === "success" && res.url) imgUrl = res.url;
                  break;
                }
              }
              if (imgUrl) {
                const fetched = await fetch(imgUrl, { signal: AbortSignal.timeout(30_000) });
                if (fetched.ok) {
                  sourceImgBuf = Buffer.from(await fetched.arrayBuffer());
                  const savedSb = await studio.store.putAsset({
                    buffer: sourceImgBuf,
                    name: `storyboard-${shot.id}.png`,
                    kind: "workflow_storyboard",
                    mime: "image/png",
                    ownerId: actor.id,
                    projectId: workflowId,
                    source: `commerce-talk-workflow:${workflowId}:storyboard:${shot.id}`,
                  });
                  boundFirstFrameAssetId = savedSb.path;
                  shots[idx] = { ...shots[idx], storyboardAssetId: savedSb.path };
                }
              }
            }
            if (!sourceImgBuf) {
              throw Error("该分镜暂无首帧图、成片或参考原片，请先生成分镜图");
            }
            return sourceImgBuf;
          };

          // 辅助：从视频文件抽取首帧并落盘绑定
          const bindFirstFrameFromVideo = async (videoPath: string) => {
            if (boundFirstFrameAssetId) return;
            const firstPng = join(tempDir, "first-frame.png");
            await runMedia(
              ["-y", "-i", videoPath, "-frames:v", "1", "-update", "1", firstPng],
              undefined,
              45_000,
            );
            const firstBuf = await readFile(firstPng);
            const savedFirst = await studio.store.putAsset({
              buffer: firstBuf,
              name: `first-frame-${shot.id}.png`,
              kind: "output",
              mime: "image/png",
              ownerId: actor.id,
              projectId: workflowId,
              source: `commerce-talk-workflow:${workflowId}:first-frame:${shot.id}`,
            });
            boundFirstFrameAssetId = savedFirst.path;
          };

          let depthBuf: Buffer;
          if (engine === "builtin") {
            let engineUsed: CloudDepthEngineUsed;
            if (shot.clipAssetId) {
              const clip = await studio.store.readAsset(shot.clipAssetId);
              if (!clip?.buffer) throw Error("分镜成片文件已失效");
              const rawPath = join(tempDir, "raw-clip.mp4");
              await writeFile(rawPath, clip.buffer);
              await bindFirstFrameFromVideo(rawPath);
              const rendered = await renderDepthGreyboxFromVideo(rawPath, outGreyboxMp4, {
                durationSec: durSec,
              });
              engineUsed = rendered.engineUsed;
            } else if (wf.reference_asset_id) {
              const ref = await studio.store.readAsset(String(wf.reference_asset_id));
              if (!ref?.buffer) throw Error("参考原片已失效");
              const rawPath = join(tempDir, "ref.mp4");
              await writeFile(rawPath, ref.buffer);
              const startOffset = offsetByShotId.get(shot.id) || 0;
              await runMedia(
                [
                  "-y",
                  "-ss",
                  String(startOffset),
                  "-i",
                  rawPath,
                  "-t",
                  String(durSec),
                  "-map",
                  "0:v:0",
                  "-an",
                  "-vf",
                  "scale=768:768:force_original_aspect_ratio=decrease:force_divisible_by=2,setsar=1,fps=24",
                  "-c:v",
                  "libx264",
                  "-pix_fmt",
                  "yuv420p",
                  "-crf",
                  "23",
                  inputMp4,
                ],
                undefined,
                90_000,
              );
              await bindFirstFrameFromVideo(inputMp4);
              const rendered = await renderDepthGreyboxFromVideo(inputMp4, outGreyboxMp4, {
                durationSec: durSec,
              });
              engineUsed = rendered.engineUsed;
            } else {
              const sourceImgBuf = await ensureShotImageBuffer();
              const rendered = await renderDepthGreyboxFromImage(sourceImgBuf, outGreyboxMp4, {
                durationSec: durSec,
                aspectRatio: assetsConfig.aspectRatio,
                cameraHint: shot.camera,
              });
              engineUsed = rendered.engineUsed;
            }
            if (engineUsed === "depth_anything_v2") usedDepthModel = true;
            else usedHeuristic = true;
            depthBuf = await readFile(outGreyboxMp4);
          } else {
            if (shot.clipAssetId) {
              const clip = await studio.store.readAsset(shot.clipAssetId);
              if (!clip?.buffer) throw Error("分镜成片文件已失效");
              const rawPath = join(tempDir, "raw-clip.mp4");
              await writeFile(rawPath, clip.buffer);
              await runMedia(
                [
                  "-y",
                  "-i",
                  rawPath,
                  "-t",
                  String(durSec),
                  "-map",
                  "0:v:0",
                  "-an",
                  "-vf",
                  "scale=768:768:force_original_aspect_ratio=decrease:force_divisible_by=2,setsar=1,fps=24",
                  "-c:v",
                  "libx264",
                  "-pix_fmt",
                  "yuv420p",
                  "-crf",
                  "23",
                  inputMp4,
                ],
                undefined,
                90_000,
              );
            } else if (wf.reference_asset_id) {
              const ref = await studio.store.readAsset(String(wf.reference_asset_id));
              if (!ref?.buffer) throw Error("参考原片已失效");
              const rawPath = join(tempDir, "ref.mp4");
              await writeFile(rawPath, ref.buffer);
              const startOffset = offsetByShotId.get(shot.id) || 0;
              await runMedia(
                [
                  "-y",
                  "-ss",
                  String(startOffset),
                  "-i",
                  rawPath,
                  "-t",
                  String(durSec),
                  "-map",
                  "0:v:0",
                  "-an",
                  "-vf",
                  "scale=768:768:force_original_aspect_ratio=decrease:force_divisible_by=2,setsar=1,fps=24",
                  "-c:v",
                  "libx264",
                  "-pix_fmt",
                  "yuv420p",
                  "-crf",
                  "23",
                  inputMp4,
                ],
                undefined,
                90_000,
              );
            } else {
              const sourceImgBuf = await ensureShotImageBuffer();
              await prepareDepthSourceClipFromImage(sourceImgBuf, inputMp4, {
                durationSec: durSec,
                aspectRatio: assetsConfig.aspectRatio,
                cameraHint: shot.camera,
              });
            }

            await bindFirstFrameFromVideo(inputMp4);

            const fileName = await client!.upload(inputMp4);
            const taskId = await client!.submit(fileName, graph!);
            let outputUrl = "";
            for (let poll = 0; poll < 50; poll++) {
              await new Promise((r) => setTimeout(r, poll === 0 ? 2000 : 3000));
              const res = await client!.poll(taskId);
              if (res.state === "completed" && res.url) {
                outputUrl = depthOutputUrl(res.url);
                break;
              }
              if (res.state === "failed") {
                throw Error("RunningHub 深度推理任务失败");
              }
            }
            if (!outputUrl) {
              throw Error("RunningHub 深度推理等待超时");
            }
            const fetchedDepth = await fetch(outputUrl, {
              signal: AbortSignal.timeout(45_000),
            });
            if (!fetchedDepth.ok) {
              throw Error("下载 RunningHub 深度灰模视频失败");
            }
            depthBuf = Buffer.from(await fetchedDepth.arrayBuffer());
          }

          const savedDepth = await studio.store.putAsset({
            buffer: depthBuf,
            name: `greybox-${shot.id}.mp4`,
            kind: "workflow_greybox",
            mime: "video/mp4",
            ownerId: actor.id,
            projectId: workflowId,
            source: `commerce-talk-workflow:${workflowId}:greybox:${shot.id}`,
          });
          shots[idx] = {
            ...shots[idx],
            greyboxAssetId: savedDepth.path,
            firstFrameAssetId: boundFirstFrameAssetId,
            type: "previs_video",
            error: undefined,
          };
          successCount++;
        } catch (err) {
          failCount++;
          const msg = err instanceof Error ? err.message : "深度灰模生成失败";
          if (!firstError) firstError = msg;
          shots[idx] = {
            ...shots[idx],
            error: msg.slice(0, 140),
          };
        } finally {
          completedCount++;
          await rm(tempDir, { recursive: true, force: true });
          await persistState(
            "running",
            `正在生成深度灰模视频（已完成 ${completedCount}/${totalCount}，成功 ${successCount}，失败 ${failCount}）`,
          );
        }
      }
    });

    await Promise.all(workers);
    await persistQueue;
    const engineSummary =
      engine === "runninghub"
        ? "RunningHub · Video-Depth-Anything"
        : usedDepthModel && !usedHeuristic
          ? "内置 Depth Anything V2（免密钥）"
          : usedDepthModel && usedHeuristic
            ? "内置 Depth Anything V2 + 启发式兜底"
            : "内置启发式深度估计兜底（离线/模型不可达）";
    await persistState(
      successCount > 0 ? "completed" : "failed",
      successCount > 0
        ? `已完成深度灰模视频生成（${engineSummary}）：成功 ${successCount}/${totalCount}${failCount > 0 ? `，失败 ${failCount}（${firstError}）` : ""}`
        : `深度灰模生成失败（${failCount}/${totalCount}）：${firstError || (engine === "runninghub" ? "请核对 RunningHub 配置" : "请确认分镜已有首帧图或参考原片")}`,
    );
  } finally {
    activeDepthWorkflows.delete(workflowId);
  }
}

/** 后台异步状态机：按阶段推进服装口播工作流（支持全自动与人工介入暂停） */
export async function processCommerceTalkWorkflow(
  studio: Studio,
  active: () => boolean,
) {
  const wf = await one(
    db,
    `SELECT * FROM public.commerce_talk_workflows
     WHERE stage IN ('importing','deconstructing','scripting','storyboarding','producing','rendering')
     ORDER BY updated_at LIMIT 1`,
  );
  if (!wf || !active()) return;

  const stage = String(wf.stage) as WorkflowStage;
  const runMode = String(wf.run_mode) as WorkflowRunMode;
  const modelConfig = (wf.model_config || {}) as WorkflowModelConfig;
  const assetsConfig = (wf.assets_config || {}) as Partial<WorkflowAssetsConfig>;

  try {
    const actor = await activeActor(String(wf.user_id));
    setCurrentAiUser({
      userId: actor.id,
      username: actor.username,
      roleCodes: actor.roleCodes,
    });
    requirePermission(actor, "aigc.use");
    requirePermission(actor, "product.read");

    // 阶段 A：自动导入抖音/小红书参考视频
    if (stage === "importing") {
      const sourceUrl = String(wf.source_url || "");
      const meta = (wf.source_meta || {}) as Record<string, any>;
      if (!sourceUrl && !wf.reference_asset_id) {
        await db.$executeRawUnsafe(
          "UPDATE public.commerce_talk_workflows SET stage='deconstructing', updated_at=now() WHERE id=$1::uuid",
          wf.id,
        );
        return;
      }
      let refAssetId = wf.reference_asset_id as string | null;
      let nextAssetsConfig = assetsConfig;
      if (!refAssetId && sourceUrl) {
        const dir = await mkdtemp(join(tmpdir(), "xuti-wf-imp-"));
        const target = join(dir, "ref.bin");
        try {
          let downloaded;
          try {
            downloaded = await downloadPublicReference(
              sourceUrl,
              target,
              maxAssetBytes(),
              AbortSignal.timeout(45_000),
            );
          } catch {
            if (typeof meta.fallbackVideoUrl === "string" && meta.fallbackVideoUrl) {
              downloaded = await downloadPublicReference(
                meta.fallbackVideoUrl,
                target,
                maxAssetBytes(),
                AbortSignal.timeout(45_000),
              );
            }
          }
          if (downloaded) {
            const probedMeta = await probeVideoFileMeta(target);
            nextAssetsConfig = applySourceVideoMetaToAssetsConfig(
              assetsConfig,
              probedMeta,
            );
            const buffer = await readFile(target);
            const stored = await studio.store.putAsset({
              buffer,
              name: downloaded.name || "reference.mp4",
              kind: "workflow_referenceVideo",
              mime: downloaded.mime || "video/mp4",
              ownerId: actor.id,
              projectId: wf.id,
              source: `commerce-talk-workflow:${wf.id}:reference`,
            });
            refAssetId = stored.path;
          }
        } finally {
          await rm(dir, { recursive: true, force: true });
        }
      }
      await db.$executeRawUnsafe(
        `UPDATE public.commerce_talk_workflows
         SET reference_asset_id=$2::uuid, assets_config=$3::jsonb, stage='deconstructing', message=$4, updated_at=now()
         WHERE id=$1::uuid`,
        wf.id,
        refAssetId,
        JSON.stringify(nextAssetsConfig),
        refAssetId ? null : "未能自动拉取视频文件，已基于页面元数据继续逆向拆解（你也可手动上传参考视频）",
      );
      return;
    }

    // 阶段 B：爆款视频逆向拆解
    if (stage === "deconstructing") {
      const contentParts: Array<Record<string, unknown>> = [];
      let durationSec: number | undefined;
      let width: number | undefined;
      let height: number | undefined;
      let aspectRatio: WorkflowAspectRatio | undefined;
      if (wf.reference_asset_id) {
        const ref = await studio.store.readAsset(wf.reference_asset_id);
        if (ref?.buffer) {
          const extracted = await extractReferenceKeyframes(ref.buffer);
          durationSec = extracted.durationSec;
          width = extracted.width;
          height = extracted.height;
          aspectRatio = extracted.aspectRatio;
          for (const frame of extracted.frames) {
            contentParts.push({
              type: "text",
              text: `参考视频关键帧（约 ${frame.sec} 秒）`,
            });
            contentParts.push({
              type: "image_url",
              image_url: { url: frame.dataUrl },
            });
          }
        }
      }
      const nextAssetsConfig = applySourceVideoMetaToAssetsConfig(assetsConfig, {
        width,
        height,
        aspectRatio,
        durationSec,
      });
      contentParts.unshift({
        type: "text",
        text: JSON.stringify({
          来源平台: wf.source_platform,
          来源链接: wf.source_url || "",
          页面元数据: wf.source_meta || {},
          参考时长秒: durationSec || null,
          参考画幅比例: aspectRatio || nextAssetsConfig.aspectRatio || null,
          拍摄需求补充: nextAssetsConfig.creativeBrief || "",
        }),
      });
      const deconstructKb = await resolveAigcKnowledgeContext(actor, {
        domain: "talk_video",
        query: [
          String(wf.title || ""),
          String(nextAssetsConfig.creativeBrief || ""),
          String((wf.source_meta as Record<string, unknown> | null)?.title || ""),
          "爆款视频拆解 钩子 节奏",
        ]
          .filter(Boolean)
          .join(" "),
        enabled: nextAssetsConfig.knowledgeEnabled !== false,
        pinnedNoteIds: nextAssetsConfig.knowledgeNoteIds || [],
        limit: 5,
      }).catch(() => ({ promptBlock: "", hits: [] as AigcKnowledgeHitSummary[], confidentialHitCount: 0 }));
      const systemPrompt = [
        '你是资深服装短视频爆款导演。请对提供的同行爆款服装口播参考视频关键帧及元数据进行逆向拆解，严格输出 JSON：{"summary":"整体结构总结","hook":"前3秒留人钩子","pacing":"节奏与转场分析","sellingPoints":["卖点1"],"targetAudience":"目标受众","estimatedDurationSec":20,"referenceShots":[{"index":1,"timeRange":"0-4s","shotType":"口播/展示/特写","camera":"景别与运镜","action":"人物动作与展示重点","transcript":"推断口播要点","visualHook":"视觉吸睛点"}]}。只输出合法 JSON。',
        deconstructKb.promptBlock ? `\n${deconstructKb.promptBlock}` : "",
      ]
        .filter(Boolean)
        .join("\n");
      const nextAssetsWithKb = deconstructKb.hits.length
        ? { ...nextAssetsConfig, knowledgeLastHits: deconstructKb.hits }
        : nextAssetsConfig;
      const routed = await callWorkflowLlmWithMeta(
        studio,
        modelConfig.deconstructModel || "",
        systemPrompt,
        contentParts,
      );
      const raw = routed.data;
      const deconstruct = workflowDeconstructSchema.parse({
        ...raw,
        estimatedDurationSec:
          normalizeWorkflowDurationSec(durationSec) ||
          Number(raw.estimatedDurationSec) ||
          20,
      });
      const nextStage: WorkflowStage =
        runMode === "auto" ? "scripting" : "review_deconstruct";
      const nextModelConfig = routed.switchedFrom
        ? { ...modelConfig, deconstructModel: routed.candidate.spec }
        : modelConfig;
      const switchNotice = routed.switchedFrom
        ? `原拆解模型${routed.switchedFrom.reason}，已自动路由至 ${routed.candidate.label} 完成拆解`
        : null;
      await db.$executeRawUnsafe(
        `UPDATE public.commerce_talk_workflows
         SET deconstruct_data=$2::jsonb, assets_config=$3::jsonb, model_config=$4::jsonb, stage=$5, message=$6, updated_at=now()
         WHERE id=$1::uuid`,
        wf.id,
        JSON.stringify(deconstruct),
        JSON.stringify(nextAssetsWithKb),
        JSON.stringify(nextModelConfig),
        nextStage,
        switchNotice,
      );
      return;
    }

    // 阶段 C：融合数字人角色库（面部+三视图+音色）/商品/道具/场景/需求重构多角度出镜分镜脚本
    if (stage === "scripting") {
      const product = assetsConfig.productId
        ? await commerceProduct(actor, assetsConfig.productId).catch(() => undefined)
        : undefined;
      const boundCharacters = await loadDigitalHumanCharactersByIds(
        actor,
        assetsConfig.characterLibraryIds || [],
      );
      const scriptKb = await resolveAigcKnowledgeContext(actor, {
        domain: "talk_video",
        query: [
          String(wf.title || ""),
          String(assetsConfig.creativeBrief || ""),
          String((wf.deconstruct_data as Record<string, unknown> | null)?.summary || ""),
          String(product?.facts?.name || ""),
          "口播脚本 分镜 跨镜头一致性",
        ]
          .filter(Boolean)
          .join(" "),
        enabled: assetsConfig.knowledgeEnabled !== false,
        pinnedNoteIds: assetsConfig.knowledgeNoteIds || [],
        limit: 6,
      }).catch(() => ({ promptBlock: "", hits: [] as AigcKnowledgeHitSummary[], confidentialHitCount: 0 }));
      const systemPrompt = [
        '你是服装口播分镜导演。请结合「同行爆款拆解结构」「我的商品真实资料」「数字人角色库（具备面部与正面/背面/侧面三视图）」「道具/场景」「拍摄需求」创作可直接拍摄与 AI 生成的多角度出镜分镜脚本。重要原则：数字人可以自然参与全片各类镜头出镜，严禁局限于固定一个角度位置进行呆板口播，应合理编排正面近景（front_closeup）、正面中景（front_medium）、45°/90°侧面轮廓（side_profile）、背面展示/回眸（back_turn）、全身走动交互（walking_full）、过肩/对镜视角（over_shoulder）。严格输出 JSON：{"shots":[{"id":"S01","order":1,"title":"开场痛点钩子","type":"talking_head|previs_video|broll_video|product_insert","characterId":"绑定角色库ID（可选）","characterAngle":"front_closeup|front_medium|side_profile|back_turn|walking_full|over_shoulder|auto","caption":"自然普通话口播台词（6至42字，严禁编造未提供的面料/价格）","camera":"景别与机位描述","action":"人物动作、走位转身与服装展示细节","props":"涉及道具或服饰细节","scene":"场景光影与环境","characterNames":["角色名"],"durationSec":5,"storyboardPrompt":"契合目标画幅比例的高质量分镜画面提示词"}]}。共生成 3 至 8 镜，只输出合法 JSON。',
        scriptKb.promptBlock ? `\n${scriptKb.promptBlock}` : "",
      ]
        .filter(Boolean)
        .join("\n");
      const userPayload = JSON.stringify({
        爆款拆解结构: wf.deconstruct_data || {},
        商品资料: product?.facts || { 说明: "未绑定档案商品，按拍摄需求中性表达" },
        数字人角色库: boundCharacters.map((c) => ({
          id: c.id,
          name: c.name,
          persona: c.persona,
          已备视图: [
            c.faceAssetId ? "面部" : null,
            c.frontAssetId ? "正面" : null,
            c.backAssetId ? "背面" : null,
            c.sideAssetId ? "侧面" : null,
          ].filter(Boolean),
        })),
        补充角色图: (assetsConfig.characters || []).map((c) => c.name),
        服饰库: [
          ...(assetsConfig.garments || []).map((g) => g.name),
          ...(assetsConfig.garmentKeywords || []),
        ],
        道具库: [
          ...(assetsConfig.props || []).map((p) => p.name),
          ...(assetsConfig.propKeywords || []),
        ],
        场景库: [
          ...(assetsConfig.scenes || []).map((s) => s.name),
          ...(assetsConfig.sceneKeywords || []),
        ],
        场景模式: assetsConfig.sceneMode || "smart",
        目标画幅比例: assetsConfig.aspectRatio || "9:16",
        目标时长秒: assetsConfig.targetDurationSec || 20,
        拍摄需求: assetsConfig.creativeBrief || "自然真实服装带货口播，多机位多角度出镜",
      });
      const routed = await callWorkflowLlmWithMeta(
        studio,
        modelConfig.scriptModel || "",
        systemPrompt,
        userPayload,
      );
      const raw = routed.data;
      const rawShots = Array.isArray(raw.shots) ? raw.shots : [];
      if (!rawShots.length)
        throw Error("脚本模型未返回有效分镜，请补充拍摄需求后重试");
      const productImageIds = assetsConfig.productImageIds || [];
      const validCharIds = new Set(boundCharacters.map((c) => c.id));
      const defaultChar = boundCharacters[0];
      const shots: WorkflowShot[] = rawShots.slice(0, 12).map((item: any, idx: number) =>
        workflowShotSchema.parse({
          id: `S${String(idx + 1).padStart(2, "0")}`,
          order: idx + 1,
          title: String(item.title || `分镜 ${idx + 1}`).slice(0, 80),
          type: [
            "talking_head",
            "previs_video",
            "broll_video",
            "product_insert",
          ].includes(item.type)
            ? item.type
            : idx === 0
              ? "talking_head"
              : "broll_video",
          caption: String(item.caption || "").slice(0, 180),
          camera: String(item.camera || "").slice(0, 600),
          action: String(item.action || "").slice(0, 800),
          props: String(item.props || "").slice(0, 300),
          scene: String(item.scene || "").slice(0, 400),
          characterNames: Array.isArray(item.characterNames)
            ? item.characterNames.slice(0, 4).map((n: unknown) => String(n).slice(0, 60))
            : defaultChar
              ? [defaultChar.name]
              : ["主播"],
          characterId:
            typeof item.characterId === "string" && validCharIds.has(item.characterId)
              ? item.characterId
              : defaultChar?.id,
          characterAngle: [
            "auto",
            "front_closeup",
            "front_medium",
            "side_profile",
            "back_turn",
            "walking_full",
            "over_shoulder",
          ].includes(item.characterAngle)
            ? item.characterAngle
            : idx === 0
              ? "front_medium"
              : idx % 3 === 1
                ? "side_profile"
                : idx % 3 === 2
                  ? "walking_full"
                  : "back_turn",
          productImageId: productImageIds.length
            ? productImageIds[idx % productImageIds.length]
            : undefined,
          durationSec: Math.max(3, Math.min(15, Number(item.durationSec) || 5)),
          storyboardPrompt: String(
            item.storyboardPrompt || `${item.camera || ""} ${item.action || ""} ${item.scene || ""}`,
          ).slice(0, 2000),
          status: "pending",
        }),
      );
      const nextStage: WorkflowStage =
        runMode === "auto" ? "storyboarding" : "review_script";
      const nextModelConfig = routed.switchedFrom
        ? { ...modelConfig, scriptModel: routed.candidate.spec }
        : modelConfig;
      const switchNotice = routed.switchedFrom
        ? `原脚本模型${routed.switchedFrom.reason}，已自动路由至 ${routed.candidate.label} 生成分镜`
        : null;
      const nextScriptAssets = scriptKb.hits.length
        ? { ...assetsConfig, knowledgeLastHits: scriptKb.hits }
        : assetsConfig;
      await db.$executeRawUnsafe(
        `UPDATE public.commerce_talk_workflows
         SET shots=$2::jsonb, assets_config=$3::jsonb, model_config=$4::jsonb, stage=$5, message=$6, updated_at=now()
         WHERE id=$1::uuid`,
        wf.id,
        JSON.stringify(shots),
        JSON.stringify(nextScriptAssets),
        JSON.stringify(nextModelConfig),
        nextStage,
        switchNotice,
      );
      return;
    }

    // 阶段 D：分镜图（单幅全画幅首帧）3 路并发实时生成
    if (stage === "storyboarding") {
      const shots = ([...(wf.shots || [])] as WorkflowShot[]);
      const imgRoute = keyframeImageRoute(studio.config, {
        modelId: modelConfig.storyboardImageModel,
      });
      const imageReady = imageRouteConfigured(studio.config, imgRoute);
      const modelLabel = String(imgRoute.label || imgRoute.model || "图像模型");

      // 收集公共参考图（补充角色 + 商品 + 道具 + 场景）以及角色库多视图映射
      const boundCharacters = await loadDigitalHumanCharactersByIds(
        actor,
        [
          ...(assetsConfig.characterLibraryIds || []),
          ...shots.map((s) => s.characterId || ""),
        ],
      );
      const characterMap = new Map(boundCharacters.map((c) => [c.id, c]));
      const baseRefBuffers = await collectWorkflowBaseRefBuffers(
        studio,
        actor,
        assetsConfig,
      );

      const toDataUri = async (buf: Buffer) => {
        const jpg = await sharp(buf)
          .resize({ width: 1280, height: 1280, fit: "inside", withoutEnlargement: true })
          .jpeg({ quality: 84 })
          .toBuffer();
        return `data:image/jpeg;base64,${jpg.toString("base64")}`;
      };

      let okCount = 0;
      let failCount = 0;
      let firstError = "";

      if (imageReady) {
        const pendingIndices: number[] = [];
        for (let i = 0; i < shots.length; i++) {
          if (shots[i].storyboardAssetId || shots[i].type === "product_insert") {
            // 已出片的分镜严禁降级回 ready，防止后续阶段重复调用视频模型浪费算力
            const preserveCompleted =
              shots[i].status === "completed" || Boolean(shots[i].clipAssetId);
            shots[i] = {
              ...shots[i],
              status: preserveCompleted ? "completed" : "ready",
            };
          } else {
            shots[i] = { ...shots[i], status: "producing", error: undefined };
            pendingIndices.push(i);
          }
        }

        const totalPending = pendingIndices.length;
        let doneCount = 0;
        let persistChain = Promise.resolve();
        const persistProgress = (msg: string) => {
          const snapshot = JSON.stringify(shots);
          persistChain = persistChain.then(async () => {
            await db.$executeRawUnsafe(
              `UPDATE public.commerce_talk_workflows
               SET shots=$2::jsonb, message=$3, updated_at=now()
               WHERE id=$1::uuid`,
              wf.id,
              snapshot,
              msg.slice(0, 240),
            );
          });
          return persistChain;
        };

        if (totalPending > 0) {
          await persistProgress(
            `正在调用 ${modelLabel} 并发生成分镜图（0/${totalPending}）…`,
          );
          const baseDataUris = await Promise.all(
            baseRefBuffers.slice(0, 4).map(toDataUri),
          );
          let cursor = 0;
          const workerCount = Math.min(3, totalPending);

          const workers = Array.from({ length: workerCount }, async () => {
            while (cursor < totalPending && active()) {
              const shotIndex = pendingIndices[cursor++];
              const shot = shots[shotIndex];
              try {
                // 优先按分镜视角注入该数字人角色的面部 + 正/背/侧对应三视图
                const shotChar =
                  (shot.characterId
                    ? characterMap.get(shot.characterId)
                    : undefined) || boundCharacters[0];
                const charViewUris: string[] = [];
                if (shotChar) {
                  const viewIds = pickCharacterViewAssetIds(
                    shotChar,
                    shot.characterAngle || "auto",
                  ).slice(0, 3);
                  for (const vid of viewIds) {
                    const loaded = await studio.store.readAsset(vid);
                    if (loaded?.buffer) {
                      charViewUris.push(await toDataUri(loaded.buffer));
                    }
                  }
                }
                const shotImages = [...charViewUris, ...baseDataUris].slice(0, 6);
                const prompt = buildSingleFrameStoryboardPrompt({
                  shot,
                  assetsConfig,
                  shotChar: shotChar
                    ? {
                        name: shotChar.name,
                        persona: shotChar.persona,
                        hasFaceAnchor: Boolean(shotChar.faceAssetId),
                      }
                    : undefined,
                  hasRefs: shotImages.length > 0,
                  charRefCount: charViewUris.length,
                });
                const body = keyframeImageBody(imgRoute, {
                  prompt,
                  images: shotImages,
                  aspectRatio: assetsConfig.aspectRatio || "9:16",
                  allowFlexibleRefs: true,
                });
                const taskId = await submitKeyframe(studio.config, imgRoute, body);
                let url = "";
                for (let poll = 0; poll < 45; poll++) {
                  if (!active()) return;
                  await new Promise((r) => setTimeout(r, poll === 0 ? 1500 : 2000));
                  const res = await pollKeyframe(studio.config, imgRoute, taskId);
                  if (!res.pending) {
                    if (res.state === "success" && res.url) url = res.url;
                    break;
                  }
                }
                if (url) {
                  const fetched = await fetch(url, {
                    signal: AbortSignal.timeout(30_000),
                  });
                  if (fetched.ok) {
                    const imgBuf = Buffer.from(await fetched.arrayBuffer());
                    const saved = await studio.store.putAsset({
                      buffer: imgBuf,
                      name: `storyboard-${shot.id}.png`,
                      kind: "workflow_storyboard",
                      mime: "image/png",
                      ownerId: actor.id,
                      projectId: wf.id,
                      source: `commerce-talk-workflow:${wf.id}:storyboard:${shot.id}`,
                    });
                    shots[shotIndex] = {
                      ...shot,
                      storyboardAssetId: saved.path,
                      status: "ready",
                      error: undefined,
                    };
                    okCount++;
                  } else {
                    failCount++;
                    const errText = `下载分镜图失败 HTTP ${fetched.status}`;
                    if (!firstError) firstError = errText;
                    shots[shotIndex] = {
                      ...shot,
                      status: "ready",
                      error: errText,
                    };
                  }
                } else {
                  failCount++;
                  const errText = "分镜图未返回，可点击重试或更换模型";
                  if (!firstError) firstError = errText;
                  shots[shotIndex] = {
                    ...shot,
                    status: "ready",
                    error: errText,
                  };
                }
              } catch (err) {
                failCount++;
                const errText = (err as Error).message.slice(0, 120);
                if (!firstError) firstError = errText;
                shots[shotIndex] = {
                  ...shot,
                  status: "ready",
                  error: errText,
                };
              } finally {
                doneCount++;
                if (active()) {
                  await persistProgress(
                    `已生成分镜图 ${doneCount}/${totalPending}（成功 ${okCount}，失败 ${failCount} · 模型：${modelLabel}）`,
                  );
                }
              }
            }
          });

          await Promise.all(workers);
          await persistChain;
          if (!active()) return;
        }
      } else {
        for (let i = 0; i < shots.length; i++) {
          // 未配置生图服务跳过时同样保留已完成状态，避免后续阶段重复调用视频模型
          const preserveCompleted =
            shots[i].status === "completed" || Boolean(shots[i].clipAssetId);
          shots[i] = {
            ...shots[i],
            status: preserveCompleted ? "completed" : "ready",
          };
        }
      }

      const nextStage: WorkflowStage =
        runMode === "auto"
          ? assetsConfig.pauseBeforePrevis
            ? "previs"
            : "producing"
          : "review_storyboard";
      const notice = !imageReady
        ? "当前未配置 AgentAI 图像生图服务，已跳过自动生分镜图（你仍可手动上传分镜图或直接继续）。"
        : failCount > 0
          ? `分镜图生成完成：成功 ${okCount} 张，失败 ${failCount} 张（${firstError}）`
          : okCount > 0
            ? `已完成 ${okCount}/${okCount} 张分镜图生成（模型：${modelLabel}），可直接选择视频模型生成动态分镜视频`
            : null;
      await db.$executeRawUnsafe(
        `UPDATE public.commerce_talk_workflows
         SET shots=$2::jsonb, stage=$3, message=$4, updated_at=now()
         WHERE id=$1::uuid`,
        wf.id,
        JSON.stringify(shots),
        nextStage,
        notice,
      );
      return;
    }

    // 阶段 E：逐镜生产（克隆配音 + 对口型 / 数字人多角度动态出镜 / CozyClay 预演 H3 / 多模型视频生成）
    if (stage === "producing") {
      const shots = ([...(wf.shots || [])] as WorkflowShot[]);
      const boundCharacters = await loadDigitalHumanCharactersByIds(
        actor,
        [
          ...(assetsConfig.characterLibraryIds || []),
          ...shots.map((s) => s.characterId || ""),
        ],
      );
      const characterMap = new Map(boundCharacters.map((c) => [c.id, c]));
      const baseRefBuffers = await collectWorkflowBaseRefBuffers(
        studio,
        actor,
        assetsConfig,
      );
      let allDone = true;

      for (let i = 0; i < shots.length; i++) {
        if (!active()) return;
        const shot = shots[i];
        // 双保险：已标记 completed 或已存在成片资产的分镜直接跳过，绝不重复扣费生视频
        if (shot.status === "completed" || Boolean(shot.clipAssetId)) continue;

        // 1. 商品实拍特写镜直接标记完成（在合成阶段以图片动效渲染）
        if (shot.type === "product_insert") {
          shots[i] = { ...shot, status: "completed", error: undefined };
          continue;
        }

        // 2. 固定正面数字人口播对口型分镜（当镜头为非正面多角度视角如侧身/背面/全身走动时，自动转为多模态视频生成以打破固定角度限制）
        const isFixedFrontTalking =
          shot.type === "talking_head" &&
          Boolean(assetsConfig.presenterId) &&
          !["side_profile", "back_turn", "walking_full", "over_shoulder"].includes(
            shot.characterAngle || "auto",
          );
        if (isFixedFrontTalking) {
          if (!assetsConfig.presenterId) {
            throw Error("请先在「资产与模型」中选择已授权的数字人主播");
          }
          const runId = deterministicUuid(`${wf.id}:${shot.id}:${wf.revision}`);
          const current = shot.operationId
            ? await readCommercePresenterVideo(studio, actor, shot.operationId)
            : await startCommercePresenterVideo(studio, actor, {
                runId,
                presenterId: assetsConfig.presenterId,
                title: `${wf.title} · ${shot.id}`,
                text: shot.caption || shot.title || "欢迎来看这款实拍穿搭。",
                maxSpeechCny:
                  wf.max_speech_cny == null ? undefined : Number(wf.max_speech_cny),
              });

          if (["failed", "stopped"].includes(current.status)) {
            shots[i] = {
              ...shot,
              status: "failed",
              error: current.message || "数字人口播生成失败",
            };
            continue;
          }
          if (current.status === "completed" && current.content) {
            const saved = await studio.store.putAsset({
              buffer: current.content,
              name: `clip-${shot.id}.mp4`,
              kind: "workflow_clip",
              mime: "video/mp4",
              ownerId: actor.id,
              projectId: wf.id,
              source: `commerce-talk-workflow:${wf.id}:clip:${shot.id}`,
            });
            shots[i] = {
              ...shot,
              operationId: current.operationId || shot.operationId,
              clipAssetId: saved.path,
              status: "completed",
              error: undefined,
            };
          } else {
            allDone = false;
            shots[i] = {
              ...shot,
              operationId: current.operationId || shot.operationId,
              status: "producing",
            };
          }
          continue;
        }

        // 3. 视频生成分镜（broll_video / previs_video -> 按所选视频模型与真实素材能力自动适配，百炼视频已停用）
        const availableVideoCatalog = (videoCatalog(studio.config) as Array<{
          id: string;
          models: Array<{ id: string; configured?: boolean }>;
        }>).filter((provider) => provider.id !== "bailian");
        const firstConfiguredEntry = availableVideoCatalog
          .flatMap((provider) =>
            provider.models
              .filter((m) => m.configured)
              .map((m) => `${provider.id}|${m.id}`),
          )[0];
        const chosenModel =
          shot.videoModelOverride ||
          modelConfig.videoModel ||
          firstConfiguredEntry ||
          "agentai|minimax-h3";
        const [rawProviderId, ...modelRest] = chosenModel.split("|");
        const rawModelId = modelRest.join("|");
        const fallbackEntry = firstConfiguredEntry || "agentai|minimax-h3";
        const [fallbackProviderId, ...fallbackModelRest] = fallbackEntry.split("|");
        const resolvedProviderId =
          rawProviderId === "bailian" ? fallbackProviderId : rawProviderId;
        const resolvedModelId =
          rawProviderId === "bailian" ? fallbackModelRest.join("|") : rawModelId;

        try {
          const baseRoute = selectVideoRoute(studio.config, {
            providerId: resolvedProviderId,
            modelId: resolvedModelId,
          });
          // 跨模型切换时按不区分大小写匹配合法画质，未命中则采用模型默认画质
          const matchedResolution = modelConfig.videoResolution
            ? (baseRoute.model.resolutions || []).find(
                (r: string) =>
                  r.toLowerCase() ===
                  String(modelConfig.videoResolution).toLowerCase(),
              )
            : undefined;
          const route = matchedResolution
            ? selectVideoRoute(studio.config, {
                providerId: resolvedProviderId,
                modelId: resolvedModelId,
                resolution: matchedResolution,
              })
            : baseRoute;
          if (!videoKey(studio.config, route)) {
            throw Error(`视频模型 ${chosenModel} 尚未配置 API Key`);
          }
          if (!shot.operationId) {
            const matchedSchema = (
              (studio.config.agentaiModels || []) as Array<Record<string, any>>
            ).find(
              (item) =>
                item &&
                (item.model === route.model?.model ||
                  item.publicId === route.model?.id ||
                  item.id === route.model?.id),
            )?.paramSchema;
            const matSpec = buildWorkflowVideoModelMaterialSpec({
              providerId: resolvedProviderId,
              model: route.model,
              agentaiParamSchema: matchedSchema || null,
            });

            // 参考图优先级：首帧/预演图 -> 单幅分镜图 -> 出镜数字人多视角三视图
            const primaryBuffers: Buffer[] = [];
            let firstBuf: Buffer | undefined;
            const firstId = shot.firstFrameAssetId || shot.storyboardAssetId;
            if (firstId) {
              const loaded = await studio.store.readAsset(firstId);
              if (loaded?.buffer) {
                firstBuf = loaded.buffer;
                primaryBuffers.push(loaded.buffer);
              }
            }
            let lastBuf: Buffer | undefined;
            if (shot.lastFrameAssetId && matSpec.supportsFirstLastFrame && firstBuf) {
              const loadedLast = await studio.store.readAsset(shot.lastFrameAssetId);
              if (loadedLast?.buffer) lastBuf = loadedLast.buffer;
            }
            const shotChar =
              (shot.characterId ? characterMap.get(shot.characterId) : undefined) ||
              boundCharacters[0];
            let injectedCharViewCount = 0;
            if (!lastBuf && shotChar) {
              const viewIds = pickCharacterViewAssetIds(
                shotChar,
                shot.characterAngle || "auto",
              ).slice(0, 3);
              for (const vid of viewIds) {
                const loaded = await studio.store.readAsset(vid);
                if (loaded?.buffer) {
                  primaryBuffers.push(loaded.buffer);
                  injectedCharViewCount += 1;
                }
              }
            }

            let preferredMode:
              | "text-to-video"
              | "first-frame"
              | "first-last"
              | "reference"
              | undefined;
            let rawRefBuffers: Buffer[];
            let rawFallbackBuffers: Buffer[] = [];
            if (firstBuf && lastBuf && matSpec.supportsFirstLastFrame) {
              rawRefBuffers = [firstBuf, lastBuf];
              preferredMode = "first-last";
            } else {
              rawRefBuffers = primaryBuffers;
              rawFallbackBuffers = baseRefBuffers;
            }

            // 当模型强制要求 >=2 张参考图且当前仅 1 张图时，自动从其他分镜图借位或中心裁切特写补齐第 2 张
            const combinedCandidateCount =
              rawRefBuffers.length + rawFallbackBuffers.length;
            if (
              !preferredMode &&
              matSpec.minImages >= 2 &&
              combinedCandidateCount === 1
            ) {
              const otherSb = shots.find(
                (other) => other.id !== shot.id && other.storyboardAssetId,
              );
              let supplementBuf: Buffer | undefined;
              if (otherSb?.storyboardAssetId) {
                const loadedOther = await studio.store.readAsset(
                  otherSb.storyboardAssetId,
                );
                if (loadedOther?.buffer) supplementBuf = loadedOther.buffer;
              }
              if (!supplementBuf) {
                const single = rawRefBuffers[0] || rawFallbackBuffers[0];
                const meta = await sharp(single).metadata();
                if (meta.width && meta.height && meta.width > 16 && meta.height > 16) {
                  supplementBuf = await sharp(single)
                    .extract({
                      left: Math.round(meta.width * 0.15),
                      top: Math.round(meta.height * 0.15),
                      width: Math.max(16, Math.round(meta.width * 0.7)),
                      height: Math.max(16, Math.round(meta.height * 0.7)),
                    })
                    .jpeg({ quality: 86 })
                    .toBuffer();
                }
              }
              if (supplementBuf) rawFallbackBuffers = [...rawFallbackBuffers, supplementBuf];
            }

            const refImages = await prepareWorkflowVideoReferenceImages({
              studio,
              route,
              workflowId: wf.id,
              ownerId: actor.id,
              shotId: shot.id,
              primaryBuffers: rawRefBuffers,
              fallbackBuffers: rawFallbackBuffers,
              maxBytes: route.model?.maxBytes,
            });

            // 若所选模型支持参考视频（AgentAI Seedance / 百炼等），优先注入独立上传参考视频，其次回退深度灰模
            const referenceVideos: string[] = [];
            const refVidId =
              shot.referenceVideoAssetId ||
              (shot.greyboxAssetId && shot.useGreyboxAsVideoRef !== false
                ? shot.greyboxAssetId
                : undefined);
            if (refVidId && matSpec.supportsReferenceVideo) {
              if (route.protocol === "agentai") {
                const loadedVid = await studio.store.readAsset(refVidId);
                if (loadedVid?.buffer) {
                  const vidMeta = loadedVid as { mime?: string; name?: string };
                  referenceVideos.push(
                    await uploadAgentAiMediaFile(studio.config, {
                      buffer: loadedVid.buffer,
                      mime: vidMeta.mime || "video/mp4",
                      filename: vidMeta.name || `${shot.id}-ref.mp4`,
                      maxBytes:
                        Number(matchedSchema?.videos?.max_bytes) ||
                        50 * 1024 * 1024,
                    }),
                  );
                }
              } else if (route.protocol === "bailian") {
                referenceVideos.push(
                  referenceDownloadUrl(
                    studio.config,
                    refVidId,
                    wf.id,
                    Date.now(),
                    2 * 3600,
                  ),
                );
              }
            }

            // 若所选模型支持参考音频且分镜已勾选将配音轨同步作为视频参考，注入参考音频 URL
            const referenceAudios: string[] = [];
            if (
              shot.audioAssetId &&
              shot.useAudioAsVideoRef === true &&
              matSpec.supportsReferenceAudio
            ) {
              if (route.protocol === "agentai") {
                const loadedAud = await studio.store.readAsset(shot.audioAssetId);
                if (loadedAud?.buffer) {
                  const audMeta = loadedAud as { mime?: string; name?: string };
                  referenceAudios.push(
                    await uploadAgentAiMediaFile(studio.config, {
                      buffer: loadedAud.buffer,
                      mime: audMeta.mime || "audio/mpeg",
                      filename: audMeta.name || `${shot.id}-ref.mp3`,
                      maxBytes:
                        Number(matchedSchema?.audios?.max_bytes) ||
                        15 * 1024 * 1024,
                    }),
                  );
                }
              } else if (route.protocol === "bailian") {
                referenceAudios.push(
                  referenceDownloadUrl(
                    studio.config,
                    shot.audioAssetId,
                    wf.id,
                    Date.now(),
                    2 * 3600,
                  ),
                );
              }
            }

            const hasAgentAiMediaRef =
              route.protocol === "agentai" &&
              (referenceVideos.length > 0 || referenceAudios.length > 0);
            if (hasAgentAiMediaRef) {
              preferredMode = "reference";
            } else if (!preferredMode) {
              if (refImages.length === 0 && matSpec.supportedModes.includes("text-to-video")) {
                preferredMode = "text-to-video";
              } else if (refImages.length === 1 && matSpec.supportedModes.includes("first-frame")) {
                preferredMode = "first-frame";
              } else if (refImages.length >= 2 && matSpec.supportedModes.includes("reference")) {
                preferredMode = "reference";
              } else if (matSpec.supportedModes.includes("first-frame") && refImages.length > 0) {
                preferredMode = "first-frame";
              }
            }
            const finalRefImages = hasAgentAiMediaRef
              ? refImages
              : preferredMode === "first-frame"
                ? refImages.slice(0, 1)
                : preferredMode === "text-to-video"
                  ? []
                  : refImages;

            if (
              hasAgentAiMediaRef &&
              finalRefImages.length === 0 &&
              referenceVideos.length === 0
            ) {
              throw Error("使用参考音频时需至少搭配 1 张分镜图或 1 段参考视频");
            }

            const angleHint = characterAnglePromptHint(shot.characterAngle || "auto");
            const desiredAspect = assetsConfig.aspectRatio || "9:16";
            const safeAspect = matSpec.aspects.includes(desiredAspect)
              ? desiredAspect
              : matSpec.aspects.includes("9:16")
                ? "9:16"
                : matSpec.aspects[0];
            const videoFaceIndex = firstBuf ? 2 : 1;
            const videoFaceTag =
              route.protocol === "agentai"
                ? `@图片${videoFaceIndex}`
                : `<IMAGE_${videoFaceIndex}>`;
            const videoFaceLock =
              shotChar &&
              (preferredMode === "first-frame" || preferredMode === "first-last"
                ? buildCharacterFaceLockDirective({
                    name: shotChar.name,
                    persona: shotChar.persona,
                    angle: shot.characterAngle,
                    firstFrameOnly: true,
                  })
                : injectedCharViewCount > 0 && finalRefImages.length >= videoFaceIndex
                  ? buildCharacterFaceLockDirective({
                      name: shotChar.name,
                      persona: shotChar.persona,
                      faceRefLabel: videoFaceTag,
                      angle: shot.characterAngle,
                    })
                  : "");
            const basePrompt = [
              videoFaceLock,
              shot.type === "previs_video"
                ? "严格遵循三维预演灰模机位、运镜节奏与人物走位。"
                : "",
              safeAspect !== desiredAspect ? `原构图意图：${desiredAspect}。` : "",
              `出镜视角：${angleHint}。`,
              !videoFaceLock && shotChar?.persona ? `出镜数字人特征：${shotChar.persona}。` : "",
              shot.camera,
              shot.action,
              shot.props ? `道具细节：${shot.props}` : "",
              shot.scene,
            ]
              .filter(Boolean)
              .join(" ");
            // 为 AgentAI 多模态音视频参考自动补充 @图片1/@视频1/@音频1 引用指令，无需用户手写
            const autoRefDirectives: string[] = [];
            if (hasAgentAiMediaRef) {
              if (referenceVideos.length > 0 && !basePrompt.includes("@视频1")) {
                autoRefDirectives.push(
                  finalRefImages.length > 0
                    ? "参考@图片1的人物形象与服饰风格，严格遵循@视频1的运镜轨迹、节奏与主体动作。"
                    : "严格参考@视频1的运镜轨迹、节奏与动作表现。",
                );
              }
              if (referenceAudios.length > 0 && !basePrompt.includes("@音频1")) {
                autoRefDirectives.push("声音与节奏同步参考@音频1的配音语调与节拍。");
              }
            }
            const prompt = [...autoRefDirectives, basePrompt]
              .filter(Boolean)
              .join(" ");
            const ratioOrientation =
              safeAspect === "16:9" || safeAspect === "4:3"
                ? "横屏"
                : safeAspect === "1:1"
                  ? "方形"
                  : "竖屏";
            const videoPayload = {
              prompt: prompt || `${ratioOrientation}服装实拍展示，自然光影，高清细节。`,
              duration: pickSupportedVideoDuration(
                route.model?.durations,
                shot.durationSec || 5,
              ),
              aspectRatio: safeAspect,
              referenceImages: finalRefImages,
              ...(referenceVideos.length ? { referenceVideos } : {}),
              ...(referenceAudios.length ? { referenceAudios } : {}),
              allowFlexibleMode: true,
              ...(preferredMode ? { preferredMode } : {}),
            };
            const preflight =
              route.protocol === "agentai"
                ? await preflightAgentAiVideo(studio.config, route, videoPayload)
                : undefined;
            const taskId = await submitVideo(
              studio.config,
              route,
              videoPayload,
              preflight,
            );
            allDone = false;
            shots[i] = { ...shot, operationId: String(taskId), status: "producing", error: undefined };
          } else {
            const polled = await pollVideo(studio.config, route, shot.operationId);
            if (polled.pending) {
              allDone = false;
              shots[i] = { ...shot, status: "producing" };
            } else if (polled.state === "success" && polled.url) {
              const fetched = await fetch(polled.url, {
                signal: AbortSignal.timeout(45_000),
              });
              if (!fetched.ok) throw Error("下载分镜生成视频失败");
              const saved = await studio.store.putAsset({
                buffer: Buffer.from(await fetched.arrayBuffer()),
                name: `clip-${shot.id}.mp4`,
                kind: "workflow_clip",
                mime: "video/mp4",
                ownerId: actor.id,
                projectId: wf.id,
                source: `commerce-talk-workflow:${wf.id}:clip:${shot.id}`,
              });
              shots[i] = {
                ...shot,
                clipAssetId: saved.path,
                status: "completed",
                error: undefined,
              };
            } else {
              shots[i] = {
                ...shot,
                status: "failed",
                error: polled.errorHint || "分镜视频生成失败",
              };
            }
          }
        } catch (err) {
          shots[i] = {
            ...shot,
            status: "failed",
            error: (err as Error).message.slice(0, 140),
          };
        }
      }

      const doneClipCount = shots.filter((s) => s.status === "completed").length;
      const hasFailed = shots.some((s) => s.status === "failed");
      const nextStage: WorkflowStage = !allDone
        ? "producing"
        : hasFailed || runMode === "assisted"
          ? "review_clips"
          : "rendering";

      await db.$executeRawUnsafe(
        `UPDATE public.commerce_talk_workflows
         SET shots=$2::jsonb, stage=$3, message=$4, updated_at=now()
         WHERE id=$1::uuid`,
        wf.id,
        JSON.stringify(shots),
        nextStage,
        !allDone
          ? `正在生成分镜视频（已完成 ${doneClipCount}/${shots.length}）…`
          : hasFailed
            ? "部分分镜生成失败，可在下方查看原因并单独重试或切换模型"
            : null,
      );
      return;
    }

    // 阶段 F：FFmpeg 多分镜混剪 + 中文字幕烧录 + 入库 AIGC 作品库
    if (stage === "rendering") {
      const shots = (Array.isArray(wf.shots) ? wf.shots : []) as WorkflowShot[];
      const product = assetsConfig.productId
        ? await commerceProduct(actor, assetsConfig.productId).catch(() => undefined)
        : undefined;

      const segments: WorkflowRenderSegment[] = [];
      for (const shot of shots) {
        const mergedPostEdit =
          shot.postEdit || assetsConfig.postEditDefaults
            ? workflowShotPostEditSchema.parse({
                ...(assetsConfig.postEditDefaults || {}),
                ...(shot.postEdit || {}),
              })
            : undefined;
        let audioContent: Buffer | undefined;
        if (shot.audioAssetId) {
          const loadedAudio = await studio.store
            .readAsset(shot.audioAssetId)
            .catch(() => null);
          if (loadedAudio?.buffer) audioContent = loadedAudio.buffer;
        }
        const commonAudioProps = {
          ...(audioContent ? { audioContent } : {}),
          audioMuted: Boolean(shot.audioMuted),
          ...(shot.subtitleCues?.length ? { subtitleCues: shot.subtitleCues } : {}),
        };
        if (shot.clipAssetId) {
          const clip = await studio.store.readAsset(shot.clipAssetId);
          if (clip?.buffer) {
            segments.push({
              kind: "video",
              content: clip.buffer,
              caption: shot.caption || "",
              durationSec: shot.durationSec || 5,
              postEdit: mergedPostEdit,
              ...commonAudioProps,
            });
            continue;
          }
        }
        if (shot.storyboardAssetId) {
          const img = await studio.store.readAsset(shot.storyboardAssetId);
          if (img?.buffer) {
            segments.push({
              kind: "image",
              content: img.buffer,
              caption: shot.caption || "",
              durationSec: shot.durationSec || 4,
              postEdit: mergedPostEdit,
              ...commonAudioProps,
            });
            continue;
          }
        }
        if (product && shot.productImageId) {
          const p = product.images.find((x) => x.id === shot.productImageId);
          if (p) {
            const loaded = await commerceProductImage(p.source, product.tableId);
            segments.push({
              kind: "image",
              content: loaded.content,
              caption: shot.caption || "",
              durationSec: shot.durationSec || 4,
              postEdit: mergedPostEdit,
              ...commonAudioProps,
            });
          }
        }
      }

      if (!segments.length)
        throw Error("暂无可合成的分镜视频或图片，请先完成至少一个分镜制作");

      const rendered = await renderWorkflowVideo(segments, undefined, {
        aspectRatio: assetsConfig.aspectRatio,
        quality: assetsConfig.renderQuality || "1080p",
        loudnorm: true,
        ...(assetsConfig.polishConfig?.enabled
          ? { polish: assetsConfig.polishConfig }
          : {}),
      });
      if (!active()) return;
      if (rendered.content.length > maxAssetBytes())
        throw Error("最终成片超过 AIGC 存储上限，请精简分镜时长");

      const asset = await studio.store.putAsset({
        buffer: rendered.content,
        name: `${wf.title}.mp4`,
        kind: "output",
        mime: "video/mp4",
        ownerId: actor.id,
        projectId: wf.id,
        source: `commerce-talk-workflow:${wf.id}:output:${wf.revision}`,
      });

      await studio.store.mutate((data: Row) => {
        const workId = `commerce-wf-${wf.id}`;
        const existing = data.appState.works.find((w: Row) => w.id === workId);
        const entry = {
          id: workId,
          ownerId: actor.id,
          category: "digital_human",
          title: wf.title,
          updatedAt: new Date().toISOString(),
          cover: asset,
          videos: [asset],
        };
        if (existing) Object.assign(existing, entry);
        else data.appState.works.push({ ...entry, createdAt: entry.updatedAt });
      });

      await db.$executeRawUnsafe(
        `UPDATE public.commerce_talk_workflows
         SET stage='completed', output_asset_id=$2::uuid, message=NULL, updated_at=now()
         WHERE id=$1::uuid`,
        wf.id,
        asset.path,
      );
    }
  } catch (error) {
    if (!active()) return;
    const message =
      error instanceof Error ? error.message.slice(0, 240) : "工作流执行中断";
    await db.$executeRawUnsafe(
      `UPDATE public.commerce_talk_workflows
       SET stage='failed', message=$2, updated_at=now()
       WHERE id=$1::uuid AND stage=$3`,
      wf.id,
      message,
      stage,
    );
  }
}

export { workflowPrefix };
