import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { lookup } from "node:dns/promises";
import { BlockList, isIP } from "node:net";
import { request } from "node:https";
import { setTimeout as delay } from "node:timers/promises";
import * as teamEngineVideo from "../../../../../packages/aigc-engine/team-video.mjs";
import { z } from "zod";
import {
  db,
  one,
  type Row,
} from "../../../../../packages/database/src/index.js";
import { videoGenerationSchema } from "../../../../../packages/contracts/src/assistant-agent.js";
import type { TeamVideoModel } from "../../../../../packages/contracts/src/assistant-team.js";
import { fail, parse, requirePermission, type Context } from "../../core.js";
import { engineConfig } from "../aigc/config.js";
import { openAgentImage, ownedAgentFiles } from "./agent-files.js";
import { modelRef } from "./agent-models.js";
import { smartRankVideoModels } from "./smart-models.js";
import { stripModelChannelLabel } from "../../../../../packages/contracts/src/assistant-model-picker.js";

const {
  videoProviders,
  videoKey,
  selectVideoRoute,
  validateVideoInput,
  preflightAgentAiVideo,
  submitVideo,
  pollVideo,
  withJobSignal,
} = teamEngineVideo;

const uuidSchema = z.string().uuid();

function validBailianPublicBase(config: {
  publicBaseUrl?: unknown;
  sessionSecret?: unknown;
}) {
  if (
    typeof config.sessionSecret !== "string" ||
    !config.sessionSecret.trim() ||
    typeof config.publicBaseUrl !== "string" ||
    !config.publicBaseUrl.trim()
  ) {
    return undefined;
  }
  try {
    const u = new URL(config.publicBaseUrl);
    if (u.protocol !== "https:" || u.username || u.password) return undefined;
    return u.href.replace(/\/+$/, "");
  } catch {
    return undefined;
  }
}

function teamVideoRefSignature(
  secret: string,
  fileId: string,
  jobId: string,
  expires: string,
) {
  return createHmac("sha256", secret)
    .update(`team-video-ref:${fileId}:${jobId}:${expires}`)
    .digest("hex");
}

/** 为百炼等公网回调视频供应商签发有时效、任务绑定的参考图只读地址 */
export function signTeamVideoRefUrl(
  config: { publicBaseUrl?: unknown; sessionSecret?: unknown },
  fileId: string,
  jobId: string,
  expiresInSeconds = 2 * 3600,
) {
  const base = validBailianPublicBase(config);
  const secret =
    typeof config.sessionSecret === "string" ? config.sessionSecret : "";
  if (!base || !secret) {
    throw Error(
      "请配置 APP_ORIGIN 网站 HTTPS 地址与加密密钥后再使用百炼视频参考图",
    );
  }
  const expires = String(Math.floor(Date.now() / 1000) + expiresInSeconds);
  const sig = teamVideoRefSignature(secret, fileId, jobId, expires);
  return `${base}/api/v1/my-workspace/assistant/employees/video-ref/${encodeURIComponent(fileId)}?job=${encodeURIComponent(jobId)}&expires=${expires}&signature=${sig}`;
}

/** 校验并读取已签名的视频参考图（转为最长边 1800px JPEG 供云端视频供应商拉取） */
export async function readSignedTeamVideoRef(
  fileId: string,
  jobId: string,
  expiresRaw: string,
  sigRaw: string,
) {
  parse(uuidSchema, fileId);
  parse(uuidSchema, jobId);
  if (
    !/^\d{1,12}$/.test(String(expiresRaw || "")) ||
    !/^[a-f0-9]{64}$/i.test(String(sigRaw || ""))
  ) {
    fail("FORBIDDEN", "参考图访问签名无效", 403);
  }
  if (Number(expiresRaw) * 1000 < Date.now()) {
    fail("FORBIDDEN", "参考图访问授权已过期", 403);
  }
  const secret = process.env.COMPASS_MAIL_KEY || "";
  if (!secret) fail("UNAVAILABLE", "服务器加密配置未就绪", 503);
  const expected = teamVideoRefSignature(secret, fileId, jobId, expiresRaw);
  const actualBuf = Buffer.from(sigRaw.toLowerCase(), "utf8");
  const expectedBuf = Buffer.from(expected, "utf8");
  if (
    actualBuf.length !== expectedBuf.length ||
    !timingSafeEqual(actualBuf, expectedBuf)
  ) {
    fail("FORBIDDEN", "参考图访问签名验证失败", 403);
  }
  const job = await one(
    db,
    "SELECT user_id::text AS user_id,kind,status,input FROM public.personal_assistant_jobs WHERE id=$1::uuid",
    jobId,
  );
  if (
    !job ||
    job.kind !== "video" ||
    ["FAILED", "CANCELED"].includes(String(job.status)) ||
    !Array.isArray(job.input?.referenceIds) ||
    !job.input.referenceIds.includes(fileId)
  ) {
    fail("NOT_FOUND", "参考图授权任务不存在或已结束", 404);
  }
  const file = await one(
    db,
    "SELECT mime,content FROM public.personal_assistant_files WHERE id=$1::uuid AND user_id=$2::bigint",
    fileId,
    job.user_id,
  );
  if (!file || !String(file.mime || "").startsWith("image/") || !file.content) {
    fail("NOT_FOUND", "视频参考图不存在", 404);
  }
  const buffer = await openAgentImage(Buffer.from(file.content))
    .resize({
      width: 1800,
      height: 1800,
      fit: "inside",
      withoutEnlargement: true,
    })
    .jpeg({ quality: 90 })
    .toBuffer();
  return { buffer, mime: "image/jpeg" };
}

function resolveEffectiveMaxImages(
  config: Row,
  providerProtocol: string,
  model: Row,
) {
  let rawMax = Number(model.maxImages) || 4;
  if (providerProtocol === "agentai" && Array.isArray(config.agentaiModels)) {
    const schemaEntry = config.agentaiModels.find(
      (item: Row) =>
        item && (item.model === model.model || item.publicId === model.id),
    );
    const imgRule = schemaEntry?.paramSchema?.images;
    if (imgRule) {
      const modeName = String(model.params?.mode || "reference");
      const modeLimit = imgRule.max_items_by_mode?.[modeName];
      const qualityName = model.params?.quality
        ? String(model.params.quality)
        : undefined;
      const qualityLimit = qualityName
        ? imgRule.max_items_by_quality?.[qualityName]
        : undefined;
      for (const candidate of [modeLimit, qualityLimit, imgRule.max_items]) {
        if (typeof candidate === "number" && Number.isInteger(candidate) && candidate >= 1) {
          rawMax = Math.min(rawMax, candidate);
        }
      }
    }
  }
  return Math.max(1, Math.min(4, rawMax));
}

const signature = (value: unknown) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");
async function catalog(c: Context) {
  if (!c.actor.permissions.includes("aigc.use")) return [];
  const config = await engineConfig();
  const enabledIds = Array.isArray(config.enabledVideoProviders)
    ? config.enabledVideoProviders
    : undefined;
  return videoProviders(config)
    .filter(
      (provider) =>
        provider.id !== "bailian" &&
        provider.protocol !== "bailian" &&
        (!enabledIds || enabledIds.includes(provider.id)),
    )
    .flatMap((provider) =>
    provider.models.flatMap((model) => {
      if (model.legacy) return [];
      const route = selectVideoRoute(config, {
        providerId: provider.id,
        modelId: model.id,
      });
      if (!videoKey(config, route)) return [];
      if (
        provider.protocol === "bailian" &&
        !validBailianPublicBase(config as Row)
      ) {
        return [];
      }
      const maxImages = resolveEffectiveMaxImages(
        config as Row,
        provider.protocol,
        model as Row,
      );
      const minImages = Math.min(
        maxImages,
        model.inputMode === "first-frame" ? 1 : 2,
      );
      const maxPromptChars =
        typeof model.maxPromptChars === "number" && model.maxPromptChars > 0
          ? model.maxPromptChars
          : undefined;
      const resolutions =
        Array.isArray((model as Row).resolutions) &&
        ((model as Row).resolutions as string[]).length
          ? ((model as Row).resolutions as string[])
          : [route.resolution];
      const info: TeamVideoModel = {
        id: modelRef(`video/${provider.id}/${model.id}`),
        name: `${provider.label} · ${model.label}`,
        model: model.model,
        durations: route.model.durations.filter((n) => n <= 30),
        aspects: model.aspects,
        minImages,
        maxImages,
        resolution: route.resolution,
        resolutions,
        inputMode: model.inputMode || "reference",
        ...(maxPromptChars ? { maxPromptChars } : {}),
      };
      return info.durations.length
        ? [
            {
              config,
              route,
              info,
              selection: {
                providerId: provider.id,
                modelId: model.id,
                resolution: route.resolution,
                signature: signature(route),
              },
            },
          ]
        : [];
    }),
  );
}
export async function publicTeamVideoCatalog(
  c: Context,
): Promise<TeamVideoModel[]> {
  const showChannel = Boolean(c.actor.roleCodes?.includes("SUPER_ADMIN"));
  return (await catalog(c)).map((item) =>
    showChannel
      ? item.info
      : { ...item.info, name: stripModelChannelLabel(item.info.name) },
  );
}
export async function resolveTeamVideoModel(
  c: Context,
  ref?: string,
  input?: {
    duration: number;
    aspectRatio: string;
    referenceIds: string[];
    resolution?: string;
  },
  options?: {
    /** 允许在素材张数不足模型最低要求时自动通过抽帧或补绘分镜参考图补齐 */
    allowAutoStoryboard?: boolean;
  },
) {
  requirePermission(c.actor, "aigc.use");
  const models = await catalog(c);
  const matchesExact = (m: (typeof models)[number]) =>
    !input ||
    (m.info.durations.includes(input.duration) &&
      m.info.aspects.includes(input.aspectRatio) &&
      input.referenceIds.length >= m.info.minImages &&
      input.referenceIds.length <= m.info.maxImages);
  const matchesWithAutoStoryboard = (m: (typeof models)[number]) =>
    !input ||
    (m.info.durations.includes(input.duration) &&
      m.info.aspects.includes(input.aspectRatio) &&
      input.referenceIds.length <= m.info.maxImages);
  const ranked = ref ? models : await smartRankVideoModels(models);
  const found = ref
    ? models.find((m) => m.info.id === ref)
    : ranked.find(matchesExact) ||
      (options?.allowAutoStoryboard
        ? ranked.find(matchesWithAutoStoryboard)
        : undefined);
  if (!found)
    fail(
      "VIDEO_UNAVAILABLE",
      "视频生成服务未配置或没有适合本次素材、时长和画幅的模型，请在 AIGC 服务设置中检查",
      400,
    );
  const valid = options?.allowAutoStoryboard
    ? matchesWithAutoStoryboard(found)
    : matchesExact(found);
  if (!valid)
    fail(
      "VIDEO_CAPABILITY",
      "所选视频模型不支持本次参考图数量、时长或画幅；未替换模型，请调整参数",
      400,
    );
  const desiredRes = input?.resolution?.trim().toLowerCase();
  if (
    desiredRes &&
    found.info.resolutions?.some((r) => r.toLowerCase() === desiredRes)
  ) {
    const matchedRes = found.info.resolutions.find(
      (r) => r.toLowerCase() === desiredRes,
    )!;
    const customRoute = selectVideoRoute(found.config, {
      providerId: found.selection.providerId,
      modelId: found.selection.modelId,
      resolution: matchedRes,
    });
    return {
      ...found,
      route: customRoute,
      info: { ...found.info, resolution: customRoute.resolution },
      selection: {
        ...found.selection,
        resolution: customRoute.resolution,
        signature: signature(customRoute),
      },
    };
  }
  return found;
}

/** 纯本地、零计费的视频生成入队前预检（验证参数规则、参考图尺寸与协议限制） */
export async function preflightTeamVideoArgs(
  c: Context,
  selected: Awaited<ReturnType<typeof resolveTeamVideoModel>>,
  input: {
    prompt: string;
    duration: number;
    aspectRatio: string;
    referenceIds: string[];
  },
  options?: {
    /** 预计在执行阶段通过参考视频抽帧或分镜补绘后最终提交的参考图数量 */
    plannedReferenceCount?: number;
  },
) {
  const files = input.referenceIds.length
    ? await ownedAgentFiles(c, input.referenceIds, true)
    : [];
  const { config, route } = selected;
  for (const file of files) {
    if (!file.mime.startsWith("image/")) {
      fail("VIDEO_PARAM_INVALID", "视频生成参考素材必须为图片", 400);
    }
    const meta = await openAgentImage(Buffer.from(file.content)).metadata();
    if (
      route.model.minImageSide &&
      Math.min(meta.width || 0, meta.height || 0) < route.model.minImageSide
    ) {
      fail(
        "VIDEO_PARAM_INVALID",
        `${route.model.label} 要求参考图最短边至少 ${route.model.minImageSide}px`,
        400,
      );
    }
    if (route.protocol === "bailian") {
      const ratio = meta.width && meta.height ? meta.width / meta.height : 0;
      if (
        !meta.width ||
        !meta.height ||
        Math.min(meta.width, meta.height) < 256 ||
        Math.max(meta.width, meta.height) > 5760 ||
        ratio < 0.4 ||
        ratio > 2.5
      ) {
        fail(
          "VIDEO_PARAM_INVALID",
          "百炼参考图须为 256～5760 像素且宽高比 0.4～2.5",
          400,
        );
      }
    }
  }
  const refCount = Math.max(
    input.referenceIds.length,
    options?.plannedReferenceCount ?? 0,
  );
  const placeholderRefs = Array.from({ length: refCount }, (_, idx) =>
    route.protocol === "bailian"
      ? `https://example.com/ref-${idx + 1}.jpg`
      : "data:image/jpeg;base64,AA==",
  );
  const dummyPayload = {
    prompt: input.prompt,
    duration: input.duration,
    aspectRatio: input.aspectRatio,
    referenceImages: placeholderRefs,
  };
  try {
    validateVideoInput(route, dummyPayload);
    const engineMod = teamEngineVideo as {
      videoRequestBody?: (r: unknown, p: unknown) => unknown;
      validateAgentAiParams?: (cfg: unknown, body: unknown) => unknown;
    };
    if (
      route.protocol === "agentai" &&
      typeof engineMod.videoRequestBody === "function" &&
      typeof engineMod.validateAgentAiParams === "function"
    ) {
      const body = engineMod.videoRequestBody(route, dummyPayload);
      engineMod.validateAgentAiParams(config, body);
    }
  } catch (err) {
    fail(
      "VIDEO_PARAM_INVALID",
      err instanceof Error ? err.message : "视频参数不符合所选模型要求",
      400,
    );
  }
}

export const videoGenerationTool = {
  type: "function",
  function: {
    name: "generate_video",
    description:
      "使用已配置的 AIGC 视频模型生成真实短片，最长30秒。需要本任务授权的1至4张参考图，具体数量、时长和画幅见视频目录。返回后台任务ID，必须等待真实文件完成才能交付；不改变用户指定模型、时长或画幅。没有参考图时可先由图像成员生成。",
    parameters: {
      type: "object",
      additionalProperties: false,
      required: ["title", "prompt", "referenceIds", "duration", "aspectRatio"],
      properties: {
        title: { type: "string" },
        prompt: { type: "string" },
        referenceIds: { type: "array", items: { type: "string" } },
        duration: { type: "integer", minimum: 1, maximum: 30 },
        aspectRatio: {
          type: "string",
          enum: ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9", "3:2", "2:3"],
        },
        resolution: {
          type: "string",
          description: "可选输出清晰度，如 480p / 720p / 1080p / 2k / 4k",
        },
      },
    },
  },
};

const privateV4 = new BlockList(),
  privateV6 = new BlockList();
for (const [ip, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 3],
] as const)
  privateV4.addSubnet(ip, prefix, "ipv4");
for (const [ip, prefix] of [
  ["::", 96],
  ["::ffff:0:0", 96],
  ["fc00::", 7],
  ["fe80::", 10],
  ["fec0::", 10],
  ["ff00::", 8],
  ["2001:db8::", 32],
] as const)
  privateV6.addSubnet(ip, prefix, "ipv6");
export function publicVideoAddress(address: string) {
  const family = isIP(address);
  return family === 4
    ? !privateV4.check(address, "ipv4")
    : family === 6 && !privateV6.check(address, "ipv6");
}
/** Pin a public DNS result for every redirect; never fetch local/private URLs returned by providers. */
export async function downloadTeamVideo(
  raw: string,
  signal: AbortSignal,
  redirects = 0,
): Promise<Buffer> {
  const url = new URL(raw),
    host = url.hostname.replace(/^\[|\]$/g, "");
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    (url.port && url.port !== "443") ||
    redirects > 3
  )
    throw Error("视频结果地址不受支持");
  signal.throwIfAborted();
  const addresses = isIP(host)
    ? [{ address: host, family: isIP(host) }]
    : await lookup(host, { all: true });
  if (
    !addresses.length ||
    addresses.some((item) => !publicVideoAddress(item.address))
  )
    throw Error("视频结果地址不属于公开网络");
  const address = addresses[0];
  const response = await new Promise<import("node:http").IncomingMessage>(
    (resolve, reject) => {
      const req = request(
        url,
        {
          method: "GET",
          signal: AbortSignal.any([signal, AbortSignal.timeout(120000)]),
          lookup: (_hostname, options, callback) => {
            if (options.all)
              callback(null, [
                { address: address.address, family: address.family },
              ]);
            else callback(null, address.address, address.family);
          },
        },
        resolve,
      );
      req.on("error", reject);
      req.end();
    },
  );
  if (
    [301, 302, 303, 307, 308].includes(response.statusCode || 0) &&
    response.headers.location
  ) {
    response.destroy();
    return downloadTeamVideo(
      new URL(response.headers.location, url).href,
      signal,
      redirects + 1,
    );
  }
  const limit = 100 * 1024 * 1024;
  if (
    response.statusCode !== 200 ||
    Number(response.headers["content-length"] || 0) > limit
  ) {
    response.destroy();
    throw Error("视频下载失败或文件超过100MB");
  }
  const chunks: Buffer[] = [];
  let size = 0;
  try {
    for await (const chunk of response) {
      signal.throwIfAborted();
      size += chunk.length;
      if (size > limit) throw Error("视频文件超过100MB");
      chunks.push(Buffer.from(chunk));
    }
  } finally {
    response.destroy();
  }
  if (!size) throw Error("视频服务返回空文件");
  return Buffer.concat(chunks);
}

async function waitForTeamVideo(
  config: Awaited<ReturnType<typeof engineConfig>>,
  route: Parameters<typeof pollVideo>[1],
  remote: string,
  progress: (n: number, stage: string) => Promise<void>,
  deadline: AbortSignal,
  minutes: number,
) {
  for (let poll = 0; poll < minutes * 12; poll++) {
    deadline.throwIfAborted();
    await progress(Math.min(85, 20 + poll), "视频模型生成中");
    let result;
    try {
      result = await pollVideo(config, route, remote);
    } catch (error) {
      const status = (error as { statusCode?: number }).statusCode;
      if (
        route.protocol !== "agentai" ||
        ![429, 500, 502, 503, 504].includes(status || 0)
      )
        throw error;
      await progress(
        Math.min(85, 20 + poll),
        "视频状态查询暂不可用，保留原任务编号继续查询",
      );
      await delay(5000, undefined, { signal: deadline });
      continue;
    }
    if (!result.pending) {
      if (!result.url)
        throw Error(
          result.errorHint
            ? `视频生成失败：${result.errorHint}`
            : "视频服务未生成可下载成片，已停止；未自动重试",
        );
      await progress(90, "下载视频成片");
      return downloadTeamVideo(result.url, deadline);
    }
    await delay(5000, undefined, { signal: deadline });
  }
  throw Error("视频生成等待超时，远端任务可能仍在处理；请核对后再决定重试");
}

export async function generateTeamVideo(
  c: Context,
  job: Row,
  progress: (n: number, stage: string) => Promise<void>,
  signal: AbortSignal,
  extraReferenceBuffers: Buffer[] = [],
) {
  requirePermission(c.actor, "aigc.use");
  const {
    generation: _generation,
    videoSelection,
    model: _model,
    providerRequestId: _remote,
    providerParameterMismatch: _mismatch,
    storyboardImageModel: _storyboardModel,
    minRequiredImages: _minRequiredImages,
    ...raw
  } = job.input;
  const input = parse(videoGenerationSchema, raw);
  const config = await engineConfig();
  if (_mismatch)
    throw Error("远端任务曾调整请求参数，请人工核对原任务，未自动重试或归档");
  const resumingAgentAi =
    videoSelection?.providerId === "agentai" &&
    typeof _remote === "string" &&
    _remote.length > 0;
  // A paid AgentAI task is queried by its saved receipt, even after a model is
  // removed from the new-task menu. Resume never uploads or submits again.
  if (resumingAgentAi) {
    if (!config.videoSecrets?.AGENTAI_API_KEY)
      throw Error("AgentAI 连接不可用，请恢复连接后查询原视频任务");
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(65 * 60000)]);
    return withJobSignal(deadline, () =>
      waitForTeamVideo(
        config,
        { protocol: "agentai", model: { model: _model } },
        _remote,
        progress,
        deadline,
        65,
      ),
    );
  }
  const route = selectVideoRoute(config, videoSelection);
  if (signature(route) !== videoSelection.signature || !videoKey(config, route))
    throw Error("视频服务配置已变化，未自动换模型或重新提交");
  const files = input.referenceIds.length
    ? await ownedAgentFiles(c, input.referenceIds, true)
    : [];
  const references: string[] = [];
  for (const file of files) {
    if (!file.mime.startsWith("image/"))
      throw Error("视频生成参考素材必须为图片");
    const meta = await openAgentImage(Buffer.from(file.content)).metadata();
    if (
      route.model.minImageSide &&
      Math.min(meta.width || 0, meta.height || 0) < route.model.minImageSide
    )
      throw Error("视频参考图尺寸低于所选模型要求");
    const buffer = await openAgentImage(Buffer.from(file.content))
      .resize({
        width: 1800,
        height: 1800,
        fit: "inside",
        withoutEnlargement: true,
      })
      .jpeg({ quality: 90 })
      .toBuffer();
    if (buffer.length > 5 * 1024 * 1024) throw Error("视频参考图压缩后超过5MB");
    if (route.protocol === "bailian") {
      const ratio = meta.width && meta.height ? meta.width / meta.height : 0;
      if (
        !meta.width ||
        !meta.height ||
        Math.min(meta.width, meta.height) < 256 ||
        Math.max(meta.width, meta.height) > 5760 ||
        ratio < 0.4 ||
        ratio > 2.5
      ) {
        throw Error("百炼参考图须为 256～5760 像素且宽高比 0.4～2.5");
      }
      references.push(signTeamVideoRefUrl(config, file.id, String(job.id)));
    } else {
      references.push("data:image/jpeg;base64," + buffer.toString("base64"));
    }
  }
  if (extraReferenceBuffers.length) {
    if (route.protocol === "bailian") {
      throw Error("当前百炼视频通道暂不支持自动抽帧参考，请直接附加参考图片");
    }
    for (const rawBuf of extraReferenceBuffers) {
      let pipeline = openAgentImage(rawBuf);
      const meta = await pipeline.metadata();
      const minSide = Math.max(route.model.minImageSide || 0, 320);
      if (meta.width && meta.height && Math.min(meta.width, meta.height) < minSide) {
        const scale = minSide / Math.min(meta.width, meta.height);
        pipeline = pipeline.resize({
          width: Math.round(meta.width * scale),
          height: Math.round(meta.height * scale),
          fit: "inside",
        });
      }
      const buffer = await pipeline
        .resize({
          width: 1800,
          height: 1800,
          fit: "inside",
          withoutEnlargement: true,
        })
        .jpeg({ quality: 90 })
        .toBuffer();
      if (buffer.length > 5 * 1024 * 1024)
        throw Error("视频参考帧压缩后超过5MB");
      references.push("data:image/jpeg;base64," + buffer.toString("base64"));
    }
  }
  const pollMinutes = route.protocol === "agentai" ? 65 : 20;
  const deadline = AbortSignal.any([
    signal,
    AbortSignal.timeout(pollMinutes * 60000),
  ]);
  return withJobSignal(deadline, async () => {
    const payload = {
      prompt: input.prompt,
      duration: input.duration,
      aspectRatio: input.aspectRatio,
      referenceImages: references,
    };
    validateVideoInput(route, payload);
    const preflight = await preflightAgentAiVideo(config, route, payload);
    await progress(15, "提交视频生成");
    let remote: string;
    let adjusted = false;
    try {
      remote = await submitVideo(config, route, payload, preflight);
    } catch (error) {
      const agentaiAdjusted =
        route.protocol === "agentai" &&
        error instanceof Error &&
        "parameterMismatch" in error &&
        error.parameterMismatch === true &&
        "taskId" in error &&
        typeof error.taskId === "string";
      if (!agentaiAdjusted) throw error;
      remote = (error as Error & { taskId: string }).taskId;
      adjusted = true;
    }
    const saved = await one(
      db,
      "UPDATE public.personal_assistant_jobs SET input=input || $3::jsonb,updated_at=now() WHERE id=$1::uuid AND lease_id=$2::uuid AND user_id=$4::bigint AND status IN ('RUNNING','CANCELED','FAILED') RETURNING id,status",
      job.id,
      job.lease_id,
      JSON.stringify({
        providerRequestId: remote,
        ...(adjusted ? { providerParameterMismatch: true } : {}),
      }),
      c.actor.id,
    );
    if (!saved || saved.status !== "RUNNING")
      throw Error("视频任务已中断，远端提交结果需核对；未自动重试");
    if (adjusted)
      throw Error(
        "视频服务已创建任务但调整了请求参数；已保存远端任务编号，请人工核对，未自动重试或归档",
      );
    return waitForTeamVideo(
      config,
      route,
      remote,
      progress,
      deadline,
      pollMinutes,
    );
  });
}
