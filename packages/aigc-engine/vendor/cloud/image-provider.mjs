import { fail } from "./access.mjs";
import {
  AGENTAI_ORIGIN,
  AGENTAI_IMAGES,
  agentaiImageModels,
  agentaiConfigured,
  prepareAgentAi,
  submitAgentAi,
  pollAgentAi,
} from "./agentai-media.mjs";

export const IMAGE_MODELS = AGENTAI_IMAGES;
export const DEFAULT_IMAGE_MODEL = "agentai-gt-image-2.6-sunburst";

export function imageModelAvailable(id, config = {}) {
  return agentaiImageModels(config).some((model) => model.id === id);
}

export function defaultImageModel(config = {}) {
  if (imageModelAvailable(config.keyframeImageModel, config))
    return config.keyframeImageModel;
  const models = agentaiImageModels(config);
  const candidates = [
    DEFAULT_IMAGE_MODEL,
    ...models.map((model) => model.id),
  ];
  return (
    candidates.find((id) => {
      const m = models.find((item) => item.id === id);
      return m && agentaiConfigured(config, m.providerModel);
    }) ?? DEFAULT_IMAGE_MODEL
  );
}

export function imageModel(route = {}, config = {}) {
  const model = agentaiImageModels(config).find(
    (item) => item.id === (route.model || DEFAULT_IMAGE_MODEL),
  );
  if (model) return model;
  if (
    route?.protocol === "agentai-image" &&
    route.providerModel &&
    Array.isArray(route.aspects) &&
    Number.isInteger(route.maxImages)
  ) {
    return {
      id: route.model,
      providerModel: route.providerModel,
      label: route.label || "AgentAI 图片",
      detail: route.detail || "多图融合 · 实际费用以AgentAI回执为准",
      aspectField: route.aspectField || "aspect_ratio",
      sizeField: route.sizeField ?? null,
      preset: route.preset || "default",
      aspects: route.aspects,
      maxImages: route.maxImages,
      quality: route.quality,
      outputFormat: route.outputFormat,
      dynamic: true,
    };
  }
  fail("原图片模型已下线，请选择当前 AgentAI 图像模型", 409);
}

export function keyframeImageRoute(config, selection) {
  const model = imageModel(
    {
      model: selection?.modelId || defaultImageModel(config),
    },
    config,
  );
  return {
    id: "keyframe-image",
    label: model.dynamic ? model.label : "AgentAI 图片",
    protocol: "agentai-image",
    baseUrl: AGENTAI_ORIGIN,
    keyEnv: "AGENTAI_API_KEY",
    model: model.id,
    providerModel: model.providerModel,
    preset: model.preset,
    ...(model.dynamic
      ? {
          dynamic: true,
          detail: model.detail,
          aspectField: model.aspectField || "aspect_ratio",
          sizeField: model.sizeField ?? null,
          aspects: model.aspects,
          maxImages: model.maxImages,
          ...(model.quality ? { quality: model.quality } : {}),
          ...(model.outputFormat ? { outputFormat: model.outputFormat } : {}),
        }
      : {}),
  };
}

function routeModel(route, config = {}) {
  if (
    route?.protocol !== "agentai-image" ||
    route.baseUrl !== AGENTAI_ORIGIN ||
    route.keyEnv !== "AGENTAI_API_KEY"
  )
    return undefined;
  const model = agentaiImageModels(config).find(
    (item) => item.id === route?.model,
  );
  if (model) {
    return route.providerModel === model.providerModel ? model : undefined;
  }
  if (
    route.dynamic &&
    route.providerModel &&
    Array.isArray(route.aspects) &&
    Number.isInteger(route.maxImages)
  ) {
    return {
      id: route.model,
      providerModel: route.providerModel,
      label: route.label || "AgentAI 图片",
      detail: route.detail || "",
      aspectField: route.aspectField || "aspect_ratio",
      sizeField: route.sizeField ?? null,
      preset: route.preset || "default",
      aspects: route.aspects,
      maxImages: route.maxImages,
      quality: route.quality,
      outputFormat: route.outputFormat,
      dynamic: true,
    };
  }
  return undefined;
}

function requireRoute(route, config = {}) {
  const model = routeModel(route, config);
  if (!model)
    fail("原图片服务已下线或连接已变化，请核对原任务后再选当前模型", 409);
  return model;
}

export function imageRouteAvailable(route, config = {}) {
  return Boolean(routeModel(route, config));
}

export function assertImageSelection(_user, route) {
  requireRoute(route);
}

export function assertImageAccess(data, userId, route) {
  if (
    data.platform &&
    !data.platform.users.some((item) => item.id === userId && !item.disabled)
  )
    fail("账号已停用，不能提交新请求", 403);
  requireRoute(route);
}

export function imageRouteConfigured(config, route) {
  const model = routeModel(route, config);
  return Boolean(model && agentaiConfigured(config, model.providerModel));
}

export function imageCatalog(config) {
  const models = agentaiImageModels(config).map(({ adapter, ...model }) => ({
    ...model,
    configured: agentaiConfigured(config, model.providerModel),
    priceKey: `keyframe/${model.id}/${model.preset}`,
  }));
  return {
    defaultModelId: defaultImageModel(config),
    configured: models.some((model) => model.configured),
    models,
  };
}

export function validateImageReferences(route, project, aspectRatio) {
  const model = requireRoute(route);
  const people = project.assets.modelImages.length;
  const products = project.assets.productImages.length;
  const count =
    people +
    products +
    (project.sceneMode === "custom" ? project.assets.sceneImages.length : 0);
  if (!people || !products || count > model.maxImages)
    throw new Error(
      `${model.label} 需要人物和商品原图，合计 2～${model.maxImages} 张；请精简素材或改选图像模型，也可上传已制作的关键帧`,
    );
  if (!model.aspects.includes(aspectRatio))
    throw new Error(
      `${model.label} 不支持 ${aspectRatio} 关键帧比例，请切换图像模型或上传对应比例的首帧`,
    );
}

export function keyframeImageBody(
  route,
  { prompt, images = [], aspectRatio, allowFlexibleRefs = false },
) {
  const model = requireRoute(route);
  const list = Array.isArray(images) ? images : [];
  if (allowFlexibleRefs) {
    if (list.length > model.maxImages)
      throw new Error(
        `关键帧生图最多支持 ${model.maxImages} 张参考图；请精简素材后重试`,
      );
  } else if (list.length < 2 || list.length > model.maxImages) {
    throw new Error(
      `关键帧自动生图需要 2～${model.maxImages} 张人物、商品与场景参考图；请调整素材或上传已制作的关键帧`,
    );
  }
  if (!model.aspects.includes(aspectRatio))
    throw new Error("关键帧画幅不受当前图片服务支持");
  const mode = !allowFlexibleRefs
    ? "multi-reference"
    : list.length === 0
      ? "text-to-image"
      : list.length === 1
        ? "image-edit"
        : "multi-reference";
  const aspectField = model.aspectField || "aspect_ratio";
  return {
    model_id: model.providerModel,
    modality: "image",
    operation: "generate",
    params: {
      prompt,
      ...(list.length > 0 ? { images: list } : {}),
      mode,
      count: 1,
      [aspectField]: aspectRatio,
      ...(model.sizeField && model.preset && model.preset !== "default"
        ? { [model.sizeField]: model.preset }
        : {}),
      ...(model.quality && !model.dynamic
        ? { quality: model.quality, output_format: "png", moderation: "auto" }
        : {
            ...(model.quality ? { quality: model.quality } : {}),
            ...(model.outputFormat
              ? { output_format: model.outputFormat }
              : {}),
          }),
    },
  };
}

export async function dryRunKeyframe(config, route, body) {
  requireRoute(route, config);
  Object.assign(body, await prepareAgentAi(config, body));
}

export async function submitKeyframe(config, route, body) {
  const model = requireRoute(route, config);
  if (body.model_id !== model.providerModel)
    fail("图片参数与任务绑定模型不同，请重新确认");
  return submitAgentAi(config, body);
}

export async function pollKeyframe(config, route, id) {
  return pollAgentAi(
    config,
    requireRoute(route, config).providerModel,
    "image",
    id,
  );
}
