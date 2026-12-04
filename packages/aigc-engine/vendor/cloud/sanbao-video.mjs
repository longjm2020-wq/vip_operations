import { modelFetch, modelReceipt } from "./ai-accounting.mjs";
import { jobRequestSignal } from "./job-request.mjs";

export const SANBAO_ORIGIN = "https://sanbaobeauty.com";
const MAX_UPLOAD_IMAGE_BYTES = 20 * 1024 * 1024;
const CREDITS_PER_RMB = 10;

function safeHttpsUrl(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw Error("三宝影像工坊未返回有效 HTTPS 地址");
  }
  if (url.protocol !== "https:" || url.username || url.password) {
    throw Error("三宝影像工坊素材与结果必须是无凭据的 HTTPS 地址");
  }
  return url.href;
}

function safeSanbaoError(raw) {
  const text = String(raw || "").slice(0, 600);
  if (/balance|credit|insufficient|余额|积分不足/i.test(text)) {
    return "三宝影像工坊账号积分不足，请充值后重试";
  }
  if (/safety|sensitive|filter|nsfw|审核|敏感|违规/i.test(text)) {
    return "参考素材或提示词未通过供应商安全审核";
  }
  if (/timeout|busy|rate|429|limit/i.test(text)) {
    return "三宝影像工坊服务繁忙，请稍后核对任务状态";
  }
  return "三宝影像工坊视频任务未成功；请在三宝控制台核对任务记录，勿重复提交";
}

/** 将三宝已同步视频目录映射为 AIGC 引擎标准视频模型结构 */
export function sanbaoVideoModels(config = {}) {
  const list = Array.isArray(config?.sanbaoModels) ? config.sanbaoModels : [];
  const seen = new Set();
  const models = [];

  for (const item of list) {
    if (!item || typeof item !== "object" || typeof item.model !== "string") {
      continue;
    }
    const modelId = item.model.trim();
    if (!modelId || seen.has(modelId) || item.available === false) continue;
    const durations = Array.isArray(item.durations)
      ? item.durations.filter((d) => Number.isInteger(d) && d > 0)
      : [];
    const resolutions = Array.isArray(item.resolutions)
      ? item.resolutions.filter(Boolean)
      : [];
    const aspects = Array.isArray(item.ratios)
      ? item.ratios.filter(Boolean)
      : [];
    if (!durations.length || !resolutions.length || !aspects.length) continue;

    seen.add(modelId);
    const billingLabel =
      item.billing === "per_second" ? "按秒计费(<1元/秒)" : "按次计费";
    const priceHint =
      item.minPriceRmb != null
        ? item.minPriceRmb === item.maxPriceRmb
          ? `¥${item.minPriceRmb}/${item.billing === "per_second" ? "秒" : "次"}`
          : `¥${item.minPriceRmb}~¥${item.maxPriceRmb}/${item.billing === "per_second" ? "秒" : "次"}`
        : undefined;

    models.push({
      id: modelId,
      model: modelId,
      label: item.name || modelId,
      durations,
      maxImages: Math.max(2, Math.min(30, Number(item.maxImages) || 9)),
      resolutions,
      aspects,
      maxPromptChars: 5000,
      billing: item.billing || "per_generation",
      priceByResolutionRmb: item.priceByResolutionRmb || {},
      priceHint,
      note: `${billingLabel} · 过真人/过人脸；${item.description || "支持图片参考生视频，实际扣费以三宝积分回执为准（1元=10积分）。"}`,
    });
  }
  return models;
}

export function sanbaoConfigured(config, modelId) {
  if (!config?.videoSecrets?.SANBAO_API_KEY || !modelId) return false;
  return sanbaoVideoModels(config).some((item) => item.model === modelId);
}

export function sanbaoVideoBody(route, input) {
  return {
    model: route.model.model,
    prompt: input.prompt,
    ratio: input.aspectRatio,
    resolution: route.resolution,
    duration: Number(input.duration),
    concurrency: 1,
    reference: "all",
    images: input.referenceImages,
  };
}

/** 将本地 data URL 原始二进制上传到三宝素材库并换取公开访问地址 */
export async function uploadSanbaoImage(config, source, index = 0) {
  const key = config?.videoSecrets?.SANBAO_API_KEY;
  if (!key) throw Error("请先在 AI 模型管理中启用并配置三宝影像工坊 API Key");
  if (!/^data:image\/(?:jpeg|jpg|png|webp);base64,/i.test(source)) {
    return safeHttpsUrl(source);
  }
  const mimeMatch = /^data:(image\/(?:jpeg|jpg|png|webp));base64,(.+)$/i.exec(
    source,
  );
  if (!mimeMatch) throw Error("三宝影像工坊参考图片格式不受支持");
  const rawMime = mimeMatch[1].toLowerCase();
  const mime = rawMime === "image/jpg" ? "image/jpeg" : rawMime;
  const ext =
    mime === "image/png" ? "png" : mime === "image/webp" ? "webp" : "jpg";
  const buffer = Buffer.from(mimeMatch[2], "base64");
  if (!buffer.length || buffer.length > MAX_UPLOAD_IMAGE_BYTES) {
    throw Error("三宝影像工坊单张参考图须不超过 20MB");
  }

  const fileName = encodeURIComponent(`ref-${index + 1}.${ext}`);
  const uploadUrl = `${SANBAO_ORIGIN}/openapi/v1/uploads/raw?kind=image&fileName=${fileName}`;
  const response = await fetch(uploadUrl, {
    method: "POST",
    redirect: "error",
    signal: jobRequestSignal(60_000),
    headers: {
      Authorization: `Bearer ${key}`,
      "Content-Type": mime,
    },
    body: buffer,
  });
  if (!response.ok) {
    throw Object.assign(
      Error(`三宝影像工坊上传参考图失败（HTTP ${response.status}）`),
      { notSubmitted: true },
    );
  }
  const result = await response.json();
  const uploadedUrl = result?.file?.url || result?.data?.file?.url || result?.url;
  return safeHttpsUrl(uploadedUrl);
}

async function callSanbaoVideo(config, route, pathname, body) {
  const key = config?.videoSecrets?.SANBAO_API_KEY;
  if (!key) throw Error("请先配置三宝影像工坊 API Key");
  const url = `${route.baseUrl}${pathname}`;
  const caller = body
    ? (targetUrl, init) => modelFetch(config, "aigc_video", targetUrl, init)
    : fetch;
  const response = await caller(url, {
    method: body ? "POST" : "GET",
    redirect: "error",
    signal: jobRequestSignal(body ? 120_000 : 60_000),
    headers: {
      Authorization: `Bearer ${key}`,
      "Content-Type": "application/json",
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  if (!response.ok) {
    throw Object.assign(
      Error(
        `三宝影像工坊 HTTP ${response.status}；请核对 API Key、积分余额与参数`,
      ),
      {
        notSubmitted: [400, 401, 402, 403, 404, 413, 422, 429].includes(
          response.status,
        ),
        statusCode: response.status,
      },
    );
  }
  return response.json();
}

export async function submitSanbaoVideo(config, route, input) {
  if (!sanbaoConfigured(config, route.model?.model)) {
    throw Error("三宝影像工坊连接未启用或所选型号已不可用");
  }
  const uploadedImages = [];
  for (const [idx, img] of (input.referenceImages || []).entries()) {
    uploadedImages.push(await uploadSanbaoImage(config, img, idx));
  }
  const body = sanbaoVideoBody(route, {
    ...input,
    referenceImages: uploadedImages,
  });
  const result = await callSanbaoVideo(
    config,
    route,
    "/openapi/v1/videos",
    body,
  );
  const data =
    result?.data && typeof result.data === "object" ? result.data : result;
  const taskId = data?.id || data?.task_id;
  if (
    typeof taskId !== "string" ||
    !/^[A-Za-z0-9._:-]{1,200}$/.test(taskId.trim())
  ) {
    throw Error("三宝影像工坊未返回有效任务编号，请核对控制台任务记录");
  }
  return taskId.trim();
}

export async function pollSanbaoVideo(config, route, id) {
  const result = await callSanbaoVideo(
    config,
    route,
    `/openapi/v1/videos/${encodeURIComponent(id)}`,
  );
  const data =
    result?.data && typeof result.data === "object" ? result.data : result;
  const status = String(data?.status || "").toLowerCase();
  if (["queued", "processing", "pending", "running"].includes(status)) {
    return { pending: true, state: status };
  }
  const isSucceeded = status === "succeeded" || status === "completed" || status === "success";
  const isTerminalFailure = ["failed", "canceled", "cancelled", "expired"].includes(
    status,
  );
  if (isSucceeded || isTerminalFailure) {
    const costCredits = Number(data?.cost);
    const receipt = {
      ...data,
      task_id: id,
      ...(Number.isFinite(costCredits) && costCredits >= 0
        ? {
            cost_rmb: Number((costCredits / CREDITS_PER_RMB).toFixed(4)),
            cost_currency: "CNY",
          }
        : {}),
    };
    await modelReceipt(
      config,
      "aigc_video",
      route.baseUrl,
      route.model.model,
      receipt,
    );
  }
  if (isSucceeded) {
    const videoUrl = data?.video_url || data?.download_url;
    return { pending: false, state: "success", url: safeHttpsUrl(videoUrl) };
  }
  if (isTerminalFailure) {
    return {
      pending: false,
      state: status.startsWith("cancel") ? "cancelled" : status === "expired" ? "expired" : "failed",
      errorHint: safeSanbaoError(data?.error),
    };
  }
  return {
    pending: false,
    state: "unknown",
    errorHint: safeSanbaoError(data?.error),
  };
}
