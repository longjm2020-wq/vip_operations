/**
 * 与 WorkspaceImageReveal 同源的二维平滑噪声有机云雾遮罩生成器。
 * 用于工作台沉浸境域切入/切出时，呈现如鼠标揭露星球般的羽化云雾渐显与渐隐效果。
 */

const clamp = (value: number) => Math.max(0, Math.min(1, value));
const smooth = (value: number) => {
  const t = clamp(value);
  return t * t * (3 - 2 * t);
};

function noise2d(x: number, y: number, seed: number) {
  const hash = (a: number, b: number) => {
    let n = Math.imul(a, 374761393) ^ Math.imul(b, 668265263) ^ seed;
    n = Math.imul(n ^ (n >>> 13), 1274126177);
    return ((n ^ (n >>> 16)) >>> 0) / 4294967295;
  };
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = smooth(x - ix);
  const fy = smooth(y - iy);
  const a = hash(ix, iy) * (1 - fx) + hash(ix + 1, iy) * fx;
  const b = hash(ix, iy + 1) * (1 - fx) + hash(ix + 1, iy + 1) * fx;
  return a * (1 - fy) + b * fy;
}

let cachedMaskCss: string | null = null;

/**
 * 生成并缓存有机云雾羽化 Alpha 遮罩的 CSS `url(...)` 值。
 * 中心保持完全不透明（alpha = 1），向外呈不规则云絮状柔和衰减至完全透明。
 */
export function getOrganicCloudMaskCssValue(seed = 29): string {
  if (cachedMaskCss !== null) return cachedMaskCss;
  if (typeof document === "undefined") return "";
  try {
    const width = 320;
    const height = 220;
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d");
    if (!context) {
      cachedMaskCss = "";
      return "";
    }
    const image = context.createImageData(width, height);
    const cx = width / 2;
    const cy = height / 2;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const nx = (x - cx) / cx;
        const ny = (y - cy) / cy;
        const angle = Math.atan2(ny, nx);
        const radius = Math.hypot(nx, ny);
        const clouds =
          noise2d(x / 58, y / 58, seed) * 0.62 +
          noise2d(x / 24, y / 24, seed + 17) * 0.38;
        const organicEdge =
          0.74 +
          Math.sin(angle * 3 + seed) * 0.085 +
          Math.sin(angle * 5 - seed * 0.7) * 0.05 +
          (clouds - 0.5) * 0.2;
        // 中心区域（radius <= 0.34）确保完全实心，避免放大后中心出现半透斑驳。
        const core = smooth((0.42 - radius) / 0.16);
        const feather = smooth((organicEdge - radius) / 0.42) * (0.68 + clouds * 0.32);
        const alpha = Math.max(core, feather);
        const offset = (y * width + x) * 4;
        image.data[offset] = 255;
        image.data[offset + 1] = 255;
        image.data[offset + 2] = 255;
        image.data[offset + 3] = Math.round(clamp(alpha) * 255);
      }
    }
    context.putImageData(image, 0, 0);
    const dataUrl = canvas.toDataURL("image/png");
    cachedMaskCss = dataUrl ? `url("${dataUrl}")` : "";
    return cachedMaskCss;
  } catch {
    cachedMaskCss = "";
    return "";
  }
}
