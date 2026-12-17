const clamp = (n: number) => Math.max(0, Math.min(1, n));
function smooth(n: number) {
  const t = clamp(n);
  return t * t * (3 - 2 * t);
}

export type PulsePoint = { x: number; y: number };
export type PulseWave = PulsePoint & { start: number };

const dark = [
  "#4affde",
  "#38e6ff",
  "#52bcff",
  "#508fff",
  "#6880ff",
  "#a386ff",
  "#d395ff",
  "#ff9ed9",
];
const light = [
  "#00aaac",
  "#069dc8",
  "#1081de",
  "#2f70e3",
  "#545cde",
  "#854bdb",
  "#a658ce",
  "#d859a5",
];

// Bake the soft light once per hue. The sharp capsules are drawn at screen resolution.
function bloom(color: string) {
  const tile = document.createElement("canvas");
  tile.width = tile.height = 96;
  const ctx = tile.getContext("2d")!;
  const gradient = ctx.createRadialGradient(48, 48, 0, 48, 48, 48);
  gradient.addColorStop(0, color);
  gradient.addColorStop(0.25, color + "93");
  gradient.addColorStop(0.55, color + "32");
  gradient.addColorStop(1, color + "00");
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, 96, 96);
  return tile;
}

export function createPulseField(w: number, h: number) {
  const scale = Math.max(0.52, Math.min(1.4, w / 1720, h / 790));
  const radius = Math.min(0.43 * w, 0.64 * h, 508 * scale);
  const step = Math.max(20, 40 * scale, Math.sqrt((w * h) / 1800));
  let seed = 314159;
  const random = () =>
    (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;
  const points = [];
  // A staggered lattice and a finer layer of stardust refract together.
  for (let row = -1; row < h / step + 1; row++) {
    for (let col = -1; col < w / step + 1; col++) {
      const x = (col + (row & 1) * 0.5 + (random() - 0.5) * 0.62) * step;
      const y = (row + (random() - 0.5) * 0.62) * step;
      points.push({
        x,
        y,
        phase: random() * Math.PI * 2,
        depth: 0.64 + 0.51 * random(),
        dust: false,
      });
      points.push({
        x: x + random() * step,
        y: y + random() * step,
        phase: random() * Math.PI * 2,
        depth: random(),
        dust: true,
      });
    }
  }
  return { w, h, scale, radius, points };
}

export function createPulseRenderer(ctx: CanvasRenderingContext2D) {
  const halos = dark.map(bloom);
  const glow = (
    x: number,
    y: number,
    size: number,
    tone: number,
    alpha: number,
  ) => {
    ctx.globalAlpha = alpha;
    ctx.drawImage(halos[tone], x - size, y - size, 2 * size, 2 * size);
  };
  return function paint(
    field: ReturnType<typeof createPulseField>,
    time: number,
    focus: PulsePoint,
    waves: PulseWave[],
    isLight: boolean,
  ) {
    const { w, h, scale, radius, points } = field;
    const ox = focus.x * w,
      oy = focus.y * h;
    const palette = isLight ? light : dark;
    const breath = Math.sin(time * 1.42);
    const rotation = 0.38 * Math.sin(time * 0.65) + 0.12;
    const tilt = Math.sin(rotation),
      pan = Math.cos(rotation);
    ctx.clearRect(0, 0, w, h);
    ctx.lineCap = "round";
    ctx.globalCompositeOperation = isLight ? "source-over" : "lighter";
    // Move the underlying light with the crest, leaving the centre clear.
    for (const side of [-1, 1]) {
      const x = ox + side * radius * 0.84 * pan,
        y = oy + side * radius * tilt;
      glow(x, y, radius * 1.17, side < 0 ? 1 : 5, isLight ? 0.16 : 0.14);
      glow(x, y, radius * 0.58, side < 0 ? 2 : 6, isLight ? 0.06 : 0.075);
    }
    for (const p of points) {
      const phase = time * 0.74 + p.phase;
      const dx = p.x - ox + 4 * scale * Math.cos(phase);
      const dy = p.y - oy + 4 * scale * Math.sin(phase);
      const distance = Math.sqrt(dx * dx + dy * dy) || 0.001;
      const ux = dx / distance,
        uy = dy / distance;
      const angle = Math.atan2(dy, dx);
      const bend =
        0.058 * Math.sin(3 * angle + time * 0.88) +
        0.04 * Math.cos(5 * angle - time * 0.69);
      const r = distance / (radius * (1 + 0.044 * breath + bend));
      // Displace the field continuously so that the particles gather along the crest.
      const pull =
        Math.sin(Math.min(1, r / 0.67) * Math.PI * 0.5) *
        (1 - smooth((r - 0.67) / 0.59));
      const shift =
        radius * (0.24 + 0.022 * breath) * pull * (0.87 + 0.13 * p.depth);
      let x = ox + dx + ux * shift,
        y = oy + dy + uy * shift;
      let vx = ux,
        vy = uy,
        flash = 0;
      for (const wave of waves) {
        const age = time - wave.start;
        const wx = p.x - wave.x * w,
          wy = p.y - wave.y * h;
        const wd = Math.sqrt(wx * wx + wy * wy) || 0.001;
        const delta = wd / radius - age * 1.24;
        if (Math.abs(delta) > 0.42) continue;
        const power =
          Math.exp(-delta * delta * 35) *
          (1 - smooth((age - 0.36) / 1.13)) *
          smooth(age / 0.14);
        x += (power * radius * 0.054 * wx) / wd;
        y += (power * radius * 0.054 * wy) / wd;
        vx += (wx / wd - vx) * power;
        vy += (wy / wd - vy) * power;
        flash = Math.max(flash, power);
      }
      if (x < -16 || x > w + 16 || y < -16 || y > h + 16) continue;
      const crest = smooth((r - 0.05) / 0.68) * (1 - smooth((r - 0.77) / 0.45));
      const shimmer = 0.5 + 0.5 * Math.cos(phase + time * 1.18 - 8 * r);
      const energy = Math.min(
        1.14,
        crest * (0.72 + 0.28 * shimmer) + flash * 0.9,
      );
      const spectrum =
        0.48 +
        0.318 * (ux * pan + uy * tilt) +
        0.136 * Math.sin(3 * angle - time * 0.66 + 2 * r) +
        0.066 * Math.sin(p.phase);
      const tone = Math.round(7 * clamp(spectrum));
      const margin = smooth(Math.min(y, h - y) / (h * 0.19));
      const alpha = (0.19 + 0.81 * margin) * (isLight ? 0.57 : 0.92);
      if (p.dust) {
        const size = scale * (0.65 + p.depth * (0.74 + energy));
        ctx.globalAlpha =
          alpha * (0.15 + 0.44 * shimmer) * (0.38 + 0.62 * energy);
        ctx.fillStyle = palette[tone];
        ctx.fillRect(x, y, size, size);
        continue;
      }
      const size = scale * p.depth;
      const len = (0.71 + energy * (3.9 + shimmer * 1.3)) * size;
      const width = Math.max(0.72, size) + 3.55 * energy * size;
      if (energy > 0.21 && !isLight) {
        glow(x, y, 4.9 * width, tone, 0.44 * energy * energy * alpha);
      }
      ctx.globalAlpha = alpha * (0.6 + 0.4 * energy);
      ctx.strokeStyle = palette[tone];
      ctx.lineWidth = width;
      ctx.beginPath();
      ctx.moveTo(x - vx * len, y - vy * len);
      ctx.lineTo(x + vx * len, y + vy * len);
      ctx.stroke();
      // A narrow illuminated tip gives the larger dashes a direction.
      if (energy > 0.36 && !isLight) {
        ctx.strokeStyle = "#e6faff";
        ctx.globalAlpha =
          clamp((energy - 0.36) * (0.5 + shimmer * 0.64) + flash * 0.48) *
          alpha;
        ctx.lineWidth = width * 0.55;
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.lineTo(x + vx * len, y + vy * len);
        ctx.stroke();
      }
    }
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = "source-over";
  };
}
