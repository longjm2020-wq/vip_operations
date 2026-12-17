import type { AmberFocus } from "./workspace-amber-field";

const clamp = (n: number) => Math.min(1, Math.max(0, n));
function smooth(x: number) {
  const u = clamp(x);
  return u * u * (3 - 2 * u);
}

function ridge(u: number) {
  return 0.87 - 1.17 * u + 0.045 * Math.sin(11 * u - 1.1);
}
export function starMask(u: number, v: number) {
  return (
    smooth((0.78 - u) / 0.29) *
    smooth((0.975 - v) / 0.21) *
    smooth((v - 0.035) / 0.11) *
    (1 - 0.86 * Math.exp(-(((u - 0.548) * 6) ** 2 + ((v - 0.19) * 10) ** 2)))
  );
}

// 固定随机序列，缩放窗口和切换主题时保留星点的位置与明暗层次。
export function createAmberStars() {
  let seed = 436003903;
  function random() {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  }

  return Array.from({ length: 5400 }, () => {
    const x = random() * 0.83 - 0.035,
      band = random() < 0.57;
    const spread = random() + random() + random() - 1.5;
    const y = band
      ? ridge(x) + spread * (0.09 + random() * 0.19)
      : random() * 1.06 - 0.03;
    return {
      x,
      y,
      band,
      depth: random(),
      phase: random() * 2 * Math.PI,
      shine: random() ** 8,
      shade: random(),
    };
  });
}

export function starPulse(distance: number, age: number) {
  if (age <= 0 || age >= 1.65) return 0;
  return Math.exp(-(((distance - age * 185) / 39) ** 2)) * (1 - age / 1.65);
}

export function drawAmberStars(
  ctx: CanvasRenderingContext2D,
  stars: ReturnType<typeof createAmberStars>,
  sky: HTMLImageElement,
  w: number,
  h: number,
  t: number,
  focus: AmberFocus,
  flash: { x: number; y: number; age: number },
) {
  const px = focus.x - 0.5,
    py = focus.y - 0.5,
    power = focus.strength;
  const hx = flash.x * w,
    hy = flash.y * h,
    age = flash.age;
  const count = Math.min(stars.length, Math.round((w * h) / 345));
  ctx.save();
  ctx.setTransform(ctx.canvas.width / w, 0, 0, ctx.canvas.height / h, 0, 0);
  // 星云纹理已按连续的柔边光带预渲染，运行时仅随视差平移和呼吸。
  if (sky.complete && sky.naturalWidth) {
    ctx.globalCompositeOperation = "screen";
    ctx.globalAlpha = 0.84 + 0.08 * Math.sin(t * 0.23);
    ctx.drawImage(
      sky,
      -10 + power * px * 6,
      -9 + power * py * 6,
      w + 20,
      h + 18,
    );
  }
  ctx.globalCompositeOperation = "lighter";
  for (let i = 0; i < count; i++) {
    const p = stars[i];
    const z = 0.09 + p.depth ** 2;
    const x =
      p.x * w + z * (8 * Math.sin(t * 0.085 + p.phase) + px * power * 19);
    const y =
      p.y * h + z * (6 * Math.sin(t * 0.11 + p.phase * 1.7) + py * power * 15);
    const alpha = starMask(x / w, y / h);
    if (alpha < 0.01 || x < 0 || y < 0 || x > w || y > h) continue;
    const rr = (x - focus.x * w) ** 2 + (y - focus.y * h) ** 2;
    let local = power * Math.exp(-rr / 16500);
    if (age > 0 && age < 1.65)
      local += starPulse(Math.hypot(x - hx, y - hy), age);
    const twinkle =
      0.76 + 0.24 * Math.sin(p.phase + t * (0.46 + 0.52 * p.depth));
    const mag =
      (0.23 + 0.45 * p.depth + 0.32 * p.shine) *
      alpha *
      twinkle *
      (p.band ? 0.66 : 0.98);
    const r =
      (0.31 + z * 0.32 + p.shine * (p.band ? 0.41 : 0.73)) * (1 + local * 0.36);
    const bright = Math.min(1, mag * (1 + local * 2.2));
    ctx.globalAlpha = bright;
    ctx.fillStyle =
      p.shade > 0.948
        ? "#ffe2ad"
        : p.shade > 0.64
          ? "#f0f6ff"
          : p.shade > 0.15
            ? "#a3ceff"
            : "#739df0";
    if (r < 0.73) ctx.fillRect(x - r, y - r, r * 2, r * 2);
    else {
      ctx.beginPath();
      ctx.arc(x, y, r, 0, 2 * Math.PI);
      ctx.fill();
    }
    if (r > 1.04 || (local > 0.4 && r > 0.87)) {
      const g = ctx.createRadialGradient(x, y, 0, x, y, 7 * r);
      g.addColorStop(0, "#badaff94");
      g.addColorStop(0.25, "#619eff31");
      g.addColorStop(1, "#497aff00");
      ctx.fillStyle = g;
      ctx.fillRect(x - 7 * r, y - 7 * r, 14 * r, 14 * r);
      if (p.shine > 0.84 && !p.band) {
        ctx.fillStyle = "#e4f1ff";
        ctx.globalAlpha = bright * 0.5;
        ctx.fillRect(x - 0.32, y - 4 * r, 0.64, 8 * r);
        ctx.fillRect(x - 3 * r, y - 0.32, 6 * r, 0.64);
      }
    }
  }

  ctx.restore();
}
