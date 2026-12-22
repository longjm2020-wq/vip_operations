import { csrf, queryClient } from "../api.js";
import { requestJson } from "../request-json.js";
export type Item = Record<string, any>;
export const assetUrl = (id: string, download = false) =>
  `/api/v1/aigc/assets/${encodeURIComponent(id)}${download ? "?download=1" : ""}`;
/** 返回轻量 WebP 预览图地址，避免列表与切换预览直接拉取数 MB 无损原图 */
export const assetPreviewUrl = (id: string) =>
  `/api/v1/aigc/assets/${encodeURIComponent(id)}?variant=preview`;
/** 返回超轻量卡片缩略图（480×640 WebP），用于作品库网格与项目预览弹窗首屏加速 */
export const assetThumbUrl = (id: string) =>
  `/api/v1/aigc/assets/${encodeURIComponent(id)}?variant=thumb`;
export async function studioApi(
  path: string,
  method = "GET",
  body?: unknown,
  options?: { signal?: AbortSignal; readTimeoutMs?: number },
) {
  const form = body instanceof FormData;
  try {
    return await requestJson(
      `/api/v1/aigc${path}`,
      {
        method,
        credentials: "include",
        signal: options?.signal,
        headers: {
          ...(body && !form ? { "Content-Type": "application/json" } : {}),
          ...(method === "GET" ? {} : { "X-CSRF-Token": csrf }),
        },
        ...(body ? { body: form ? body : JSON.stringify(body) } : {}),
      },
      { readTimeoutMs: options?.readTimeoutMs },
    );
  } catch (error) {
    if ((error as { status?: number }).status === 401)
      queryClient.setQueryData(["me"], null);
    throw error;
  }
}

export type UploadProgressInfo = {
  percent: number;
  loaded: number;
  total: number;
};

/** 通过 XHR 上传 FormData 并实时汇报上传百分比，供大视频上传展示进度 */
export function uploadFormWithProgress(
  path: string,
  formData: FormData,
  options?: {
    onProgress?: (info: UploadProgressInfo) => void;
    timeoutMs?: number;
  },
): Promise<any> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", `/api/v1/aigc${path}`);
    xhr.withCredentials = true;
    xhr.timeout = options?.timeoutMs ?? 600_000;
    if (csrf) xhr.setRequestHeader("X-CSRF-Token", csrf);

    xhr.upload.onprogress = (event) => {
      if (!event.lengthComputable || event.total <= 0) return;
      options?.onProgress?.({
        percent: Math.min(99, Math.round((event.loaded / event.total) * 100)),
        loaded: event.loaded,
        total: event.total,
      });
    };

    xhr.onload = () => {
      let parsed: any;
      try {
        parsed = xhr.responseText ? JSON.parse(xhr.responseText) : {};
      } catch {
        parsed = {};
      }
      if (xhr.status >= 200 && xhr.status < 300) {
        options?.onProgress?.({
          percent: 100,
          loaded: 1,
          total: 1,
        });
        resolve(parsed);
        return;
      }
      if (xhr.status === 401) queryClient.setQueryData(["me"], null);
      const detail = parsed?.error;
      const msg =
        (typeof detail === "string" ? detail : detail?.message) ||
        `上传失败（HTTP ${xhr.status}）`;
      reject(Object.assign(new Error(msg), { status: xhr.status }));
    };

    xhr.onerror = () => reject(new Error("上传网络中断，请重试"));
    xhr.ontimeout = () => reject(new Error("上传超时，请检查网络后重试"));
    xhr.send(formData);
  });
}

/** 直接 PUT 文件至对象存储预签名 URL，附带实时进度与 CORS/网络降级标记 */
export function putDirectFileWithProgress(
  uploadUrl: string,
  file: File,
  contentType: string,
  options?: {
    onProgress?: (info: UploadProgressInfo) => void;
    timeoutMs?: number;
  },
): Promise<void> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", uploadUrl);
    xhr.timeout = options?.timeoutMs ?? 600_000;
    xhr.setRequestHeader("Content-Type", contentType || "application/octet-stream");

    xhr.upload.onprogress = (event) => {
      const total = event.lengthComputable ? event.total : file.size;
      if (total <= 0) return;
      options?.onProgress?.({
        percent: Math.min(99, Math.round((event.loaded / total) * 100)),
        loaded: event.loaded,
        total,
      });
    };

    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        options?.onProgress?.({
          percent: 100,
          loaded: file.size,
          total: file.size,
        });
        resolve();
        return;
      }
      reject(
        Object.assign(new Error(`对象存储直传失败（HTTP ${xhr.status}）`), {
          status: xhr.status,
          directFailed: true,
        }),
      );
    };

    xhr.onerror = () =>
      reject(
        Object.assign(new Error("对象存储直传连接不可用"), {
          directFailed: true,
        }),
      );
    xhr.ontimeout = () =>
      reject(
        Object.assign(new Error("对象存储直传超时"), {
          directFailed: true,
        }),
      );
    xhr.send(file);
  });
}
export const stateText: Record<string, string> = {
  draft: "草稿",
  queued: "排队中",
  running: "处理中",
  inflight: "生成中",
  waiting_provider: "服务处理中",
  done: "已完成",
  completed: "已完成",
  failed: "失败",
  paused: "已暂停",
  attention: "待核实",
  uncertain: "结果待核实",
  ended: "已结束",
  compiling: "拆解中",
  generating: "生成中",
  downloading: "保存中",
  saving: "保存中",
  starting: "准备中",
  ready: "已就绪",
  closed: "已结束",
  cancelled: "已取消",
  submitting: "提交中",
};
export const detailDraft = (framework = "detail-default") => ({
  name: "未命名电商项目",
  mode: "autonomous",
  renderMode: "direct",
  productionMode: "flatlay_ai",
  platformPreset: "taobao",
  outputTypes: [framework === "main-six" ? "main_image" : "detail_page"],
  outputRatios: { parse_sheet: "16:9", detail_page: "9:16", main_image: "1:1" },
  platform: "tmall",
  language: "zh-CN",
  imageModelId: "agentai-gt-image-2.6-sunburst",
  frameworkId: framework,
  mainImageCount: 5,
  brand: { name: "", intro: "", tone: "", story: "", slogan: "" },
  person: { name: "", identityNotes: "", measurements: [] },
  personFit: {
    autoInferSizeChart: true,
    sizeStandard: "GB/T 1335.2-2008",
    targetSizeRange: "S-XL",
  },
  editorialConfig: {
    visualStylePreset: "morandi_orient",
    visualStyleKeywords:
      "莫兰迪色系、国风、新中式、侘寂风、极简留白、克制高级、杂志叙事感",
    includeParseSheet: true,
    compactLuxury: true,
    modelShotCount: 4,
    stageBatchSize: 10,
    overflowMode: "expand",
    promptPrefixEnabled: true,
    promptPrefixText: "直接生图，请深度思考，但禁止输出思考过程和询问我",
    copyLanguage: "简体中文",
  },
  product: {
    name: "",
    category: "",
    primaryColor: "",
    material: "",
    sellingPoints: [],
    truthFields: [],
  },
  assets: { brand: [], person: [], product: [], scene: [], templates: [] },
  flatlayAssets: { front: [], back: [], side: [], detail: [] },
  modules: [],
  jobs: [],
  versions: [],
});
export const videoDraft = () => ({
  id: crypto.randomUUID(),
  name: "未命名短视频",
  sceneMode: "reference",
  replicationMode: "relative",
  videoAspectRatio: "9:16",
  modelMeasurements: [],
  productMeasurements: [],
  assets: {
    modelImages: [],
    productImages: [],
    sceneImages: [],
    referenceVideos: [],
    referenceAudios: [],
  },
  notes: "",
  saveReusableTemplate: true,
});
