import { z } from "zod";

export const sanbaoOrigin = "https://sanbaobeauty.com";
export const sanbaoApiKeysUrl = "https://sanbaobeauty.com/api-keys.html";
export const sanbaoDocsUrl = "https://sanbaobeauty.com/docs.html";
/** 官方换算比例：1 元人民币 = 10 积分 */
export const sanbaoCreditsPerRmb = 10;
/** SD2.0 / SD2.5 按秒计费严格价格上限（低于 1 元/秒） */
export const sanbaoMaxPerSecondRmb = 1;

export type SanbaoVideoFamily =
  | "sd2.5"
  | "sd2.0"
  | "hailuo-h3"
  | "magi-2"
  | "wan3.0";

export type SanbaoBillingMode = "per_generation" | "per_second";

export const sanbaoSaveSchema = z
  .object({
    version: z.number().int().nonnegative(),
    enabled: z.boolean(),
    apiKey: z
      .union([
        z.literal(""),
        z
          .string()
          .trim()
          .min(8)
          .max(512)
          .regex(/^[A-Za-z0-9._-]+$/),
      ])
      .optional(),
    clearKey: z.boolean().default(false),
  })
  .strict();

export type SanbaoVideoModel = {
  model: string;
  name: string;
  description: string;
  family: SanbaoVideoFamily;
  billing: SanbaoBillingMode;
  realFace: true;
  resolutions: string[];
  durations: number[];
  ratios: string[];
  maxImages: number;
  maxVideos: number;
  maxAudios: number;
  priceByResolutionRmb: Record<string, number>;
  minPriceRmb: number | null;
  maxPriceRmb: number | null;
  available: boolean;
};

export type SanbaoStatus = {
  enabled: boolean;
  endpoint: string;
  apiKeysUrl: string;
  docsUrl: string;
  apiKeyConfigured: boolean;
  encryptionReady: boolean;
  verifiedAt: string | null;
  catalogAt: string | null;
  errorNote: string;
  version: number;
  accountCredits?: number | null;
  models: SanbaoVideoModel[];
};

const safeText = (value: unknown, max = 240) =>
  typeof value === "string"
    ? value.replace(/[\u0000-\u001f<>]/g, "").trim().slice(0, max)
    : "";

/** 识别三宝视频模型所属系列，仅放行用户指定的五大目标系列 */
export function classifySanbaoVideoFamily(
  id: string,
  name: string,
): SanbaoVideoFamily | null {
  const normalizedId = id.trim();
  const normalizedName = name.trim();
  if (/^(?:sd_?2_?5|sd25)/i.test(normalizedId) || /SD\s*2\.5/i.test(normalizedName)) {
    return "sd2.5";
  }
  if (/^(?:sd_?2_?0|sd2_|sd_20)/i.test(normalizedId) || /SD\s*2\.0/i.test(normalizedName)) {
    return "sd2.0";
  }
  if (/hailuo[-_]?h3/i.test(normalizedId) || /Hailuo[-\s]?H3/i.test(normalizedName)) {
    return "hailuo-h3";
  }
  if (/magi[-_]?2/i.test(normalizedId) || /MAGI[-\s]?2/i.test(normalizedName)) {
    return "magi-2";
  }
  if (/wan[-_]?3\.?0/i.test(normalizedId) || /wan\s*3\.?0/i.test(normalizedName)) {
    return "wan3.0";
  }
  return null;
}

/** 校验模型是否明确支持过真人/过人脸 */
export function supportsSanbaoRealFace(
  name: string,
  description: string,
): boolean {
  return /过真人|过人脸|支持真人|真人/i.test(`${name} ${description}`);
}

const VALID_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/;
const VALID_RATIO_PATTERN = /^(?:\d+:\d+|adaptive)$/;

/** 按三宝官方规范与用户筛选规则过滤并标准化单个视频模型 */
export function filterSanbaoVideoModel(raw: unknown): SanbaoVideoModel | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const item = raw as Record<string, unknown>;
  const rawType = item.type ?? item.category;
  if (rawType !== "video") return null;
  if (item.deprecated === true || item.available === false) return null;

  const model =
    typeof item.id === "string"
      ? item.id.trim()
      : typeof item.model === "string"
        ? item.model.trim()
        : "";
  if (!model || !VALID_ID_PATTERN.test(model)) return null;

  const name = safeText(item.name || item.title || model, 120) || model;
  const description = safeText(item.description || "", 360);
  const family = classifySanbaoVideoFamily(model, name);
  if (!family) return null;
  if (!supportsSanbaoRealFace(name, description)) return null;

  const billing: SanbaoBillingMode =
    item.billing === "per_second" ? "per_second" : "per_generation";

  const rawResolutions = Array.isArray(item.resolutions)
    ? item.resolutions
        .map((r) => safeText(String(r || ""), 20).toLowerCase())
        .filter(Boolean)
    : [];

  const creditMapRaw =
    billing === "per_second"
      ? item.price_per_second_by_resolution_credits
      : item.price_by_resolution_credits;
  const fallbackCredits =
    billing === "per_second"
      ? (item.price_per_second_credits ?? item.price_credits)
      : item.price_credits;

  const priceByResolutionRmb: Record<string, number> = {};
  if (
    creditMapRaw &&
    typeof creditMapRaw === "object" &&
    !Array.isArray(creditMapRaw)
  ) {
    for (const [resKey, creditVal] of Object.entries(
      creditMapRaw as Record<string, unknown>,
    )) {
      const normalizedRes = safeText(resKey, 20).toLowerCase();
      const num = Number(creditVal);
      if (normalizedRes && Number.isFinite(num) && num >= 0) {
        priceByResolutionRmb[normalizedRes] = Number(
          (num / sanbaoCreditsPerRmb).toFixed(4),
        );
      }
    }
  } else if (
    fallbackCredits !== undefined &&
    fallbackCredits !== null &&
    Number.isFinite(Number(fallbackCredits)) &&
    Number(fallbackCredits) >= 0
  ) {
    const rmb = Number((Number(fallbackCredits) / sanbaoCreditsPerRmb).toFixed(4));
    const keys = rawResolutions.length ? rawResolutions : ["720p"];
    for (const k of keys) priceByResolutionRmb[k] = rmb;
  }

  let resolutions = rawResolutions.length
    ? [...new Set(rawResolutions)]
    : Object.keys(priceByResolutionRmb);
  if (!resolutions.length) return null;

  // SD2.0 / SD2.5 按秒计费必须严格低于 1 元/秒，仅保留达标画质档位
  if (
    (family === "sd2.0" || family === "sd2.5") &&
    billing === "per_second"
  ) {
    resolutions = resolutions.filter((res) => {
      const price = priceByResolutionRmb[res];
      return (
        typeof price === "number" &&
        Number.isFinite(price) &&
        price < sanbaoMaxPerSecondRmb
      );
    });
    if (!resolutions.length) return null;
    for (const key of Object.keys(priceByResolutionRmb)) {
      if (!resolutions.includes(key)) delete priceByResolutionRmb[key];
    }
  }

  const durationsRaw = Array.isArray(item.durations)
    ? item.durations
        .map((d) => Number(d))
        .filter((d) => Number.isInteger(d) && d > 0)
    : [];
  const durations = durationsRaw.length
    ? [...new Set(durationsRaw)].sort((a, b) => a - b)
    : [5, 10, 15];

  const ratiosSource = Array.isArray(item.ratios)
    ? item.ratios
    : Array.isArray(item.aspect_ratios)
      ? item.aspect_ratios
      : ["16:9", "9:16"];
  const ratios = [
    ...new Set(
      ratiosSource
        .map((r) => safeText(String(r || ""), 20))
        .filter((r) => VALID_RATIO_PATTERN.test(r)),
    ),
  ];
  if (!ratios.length) ratios.push("16:9", "9:16");

  const maxImagesRaw = Number(item.max_images ?? item.maxImages ?? 9);
  const maxImages =
    Number.isInteger(maxImagesRaw) && maxImagesRaw > 0
      ? Math.min(30, maxImagesRaw)
      : 9;
  const maxVideosRaw = Number(item.max_videos ?? item.maxVideos ?? 0);
  const maxAudiosRaw = Number(item.max_audios ?? item.maxAudios ?? 0);

  const activePrices = resolutions
    .map((r) => priceByResolutionRmb[r])
    .filter((v): v is number => typeof v === "number" && Number.isFinite(v));

  return {
    model,
    name,
    description,
    family,
    billing,
    realFace: true,
    resolutions,
    durations,
    ratios,
    maxImages,
    maxVideos:
      Number.isInteger(maxVideosRaw) && maxVideosRaw >= 0 ? maxVideosRaw : 0,
    maxAudios:
      Number.isInteger(maxAudiosRaw) && maxAudiosRaw >= 0 ? maxAudiosRaw : 0,
    priceByResolutionRmb,
    minPriceRmb: activePrices.length ? Math.min(...activePrices) : null,
    maxPriceRmb: activePrices.length ? Math.max(...activePrices) : null,
    available: true,
  };
}
