/** 以 900 为画面高度，两片玻璃分别围绕右侧和下方的高光转动。 */
export const COURT_HEIGHT = 900;
const TAU = 2 * Math.PI;

export type AmberFocus = { x: number; y: number; strength: number };

export function amberProjection(width: number, t: number, focus: AmberFocus) {
  const unit = Math.min(1, width / 980);
  const sway = Math.sin(t * 0.21) * 0.28 + (focus.x - 0.5) * focus.strength;
  const tilt = Math.cos(t * 0.17) * 0.22 + (focus.y - 0.5) * focus.strength;
  const x = width * (0.69 + unit * 0.1) + unit * sway * 62;
  const y = COURT_HEIGHT * 0.39 + tilt * 52;
  // 前片视差更大，玻璃边缘随指针轻微转动。
  const span = unit * (246 - sway * 55);
  const drop = unit * (184 + tilt * 52);
  return {
    unit,
    sway,
    nearAngle: -0.26 + sway * 0.08,
    farAngle: -1.34 + sway * 0.1,
    x,
    y,
    frontX: x - span,
    frontY: y + drop,
  };
}

// 将前片边缘上的点变换至后片坐标系，沿两条抛物线求交。
// 两片的局部边缘都满足 v = u² / 4000，与 glassEdge 的控制点一致。
export function glassCrossing(view: ReturnType<typeof amberProjection>) {
  const { unit, frontX, frontY, x, y, nearAngle, farAngle } = view;
  const scale = 0.5 + 0.5 * unit;
  const c = Math.cos(farAngle),
    s = Math.sin(farAngle);
  const dx = (frontX - x) / scale,
    dy = (frontY - y) / scale;
  const cos = Math.cos(nearAngle - farAngle),
    sin = Math.sin(nearAngle - farAngle);
  let u = 0;
  for (let i = 0; i < 4; i++) {
    const v = (u * u) / 4000;
    const a = dx * c + dy * s + u * cos - v * sin;
    const b = dy * c - dx * s + u * sin + v * cos;
    const slope =
      sin + (u / 2000) * cos - (a / 2000) * (cos - (u / 2000) * sin);
    u -= (b - (a * a) / 4000) / slope;
  }
  const v = (u * u) / 4000;
  return {
    x: frontX + scale * (u * Math.cos(nearAngle) - v * Math.sin(nearAngle)),
    y: frontY + scale * (u * Math.sin(nearAngle) + v * Math.cos(nearAngle)),
    tangent: nearAngle + Math.atan(u / 2000),
  };
}

export function amberFlash(age: number) {
  if (age < 0 || age >= 1.8) return 0;
  return Math.min(1, age / 0.13) * (1 - age / 1.8) ** 2;
}

type Brush = CanvasRenderingContext2D;
type Stop = [number, string];
function stops(gradient: CanvasGradient, colors: Stop[]) {
  for (const [pos, color] of colors) gradient.addColorStop(pos, color);
  return gradient;
}

function halo(ctx: Brush, x: number, y: number, radius: number, color: string) {
  const g = ctx.createRadialGradient(x, y, 0, x, y, radius);
  ctx.fillStyle = stops(g, [
    [0, color],
    [1, color.slice(0, 7) + "00"],
  ]);
  ctx.fillRect(x - radius, y - radius, radius * 2, radius * 2);
}

function glassEdge() {
  const edge = new Path2D();
  edge.moveTo(-1600, 640);
  edge.quadraticCurveTo(0, -640, 1600, 640);
  return edge;
}
function glassFace(edge: Path2D) {
  const face = new Path2D(edge);
  face.lineTo(1600, 1700);
  face.lineTo(-1600, 1700);
  face.closePath();
  return face;
}

// 在玻璃局部坐标中绘制缓弯的切面。边缘高光随入射点衰减，不勾勒整块玻璃。
function glass(
  ctx: Brush,
  x: number,
  y: number,
  angle: number,
  scale: number,
  light: boolean,
  far: boolean,
  sway: number,
) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(angle);
  ctx.scale(scale, scale);
  const edge = glassEdge();
  const face = glassFace(edge);
  ctx.save();
  ctx.clip(face);
  ctx.fillStyle = stops(
    ctx.createLinearGradient(0, 0, 0, 490),
    light
      ? [
          [0, "#b9986240"],
          [0.08, "#ecd3a226"],
          [0.42, "#f9fbffac"],
          [1, "#ffffff00"],
        ]
      : [
          [0, far ? "#92754c5c" : "#6886ab48"],
          [0.12, far ? "#443c3866" : "#26375770"],
          [0.5, "#141c2d8a"],
          [1, "#080d1900"],
        ],
  );
  ctx.fillRect(-1600, 0, 3200, 1700);
  halo(ctx, 0, 0, 305, light ? "#f5e4c480" : far ? "#efb45e39" : "#72affa1c");
  ctx.restore();

  const cool = !light && !far;
  const rim = stops(ctx.createLinearGradient(-740, 0, 740, 0), [
    [0, "#d6b77e00"],
    [0.29, cool ? "#83b7f466" : "#d6b77e40"],
    [0.44, cool ? "#b2d5fabb" : "#d6b77ebd"],
    [0.5, light ? "#a77e43cb" : "#f5e4c4"],
    [0.54, cool ? "#dddde6bb" : "#e3c996bb"],
    [0.8, "#d6b77e30"],
    [1, "#d6b77e00"],
  ]);
  ctx.strokeStyle = rim;
  ctx.lineWidth = 1.3;
  ctx.stroke(edge);
  // 沿玻璃边缘内侧保留极窄的色散，随两片玻璃的偏转改变间距和强度。
  const incidence = 0.5 + (far ? sway : -sway) * 0.45;
  const fringe = stops(ctx.createLinearGradient(-310, 0, 310, 0), [
    [0, "#91b9f500"],
    [0.3, "#91b9f5cf"],
    [0.4, light ? "#4e8df5" : "#91b9f5"],
    [0.5, "#91b9f528"],
    [0.6, light ? "#4e8df5" : "#91b9f5"],
    [0.72, "#91b9f5b0"],
    [1, "#91b9f500"],
  ]);
  ctx.translate(0, 1.8 + incidence * 3.2);
  ctx.globalAlpha = (light ? 0.15 : 0.38) + incidence * 0.36;
  ctx.strokeStyle = fringe;
  ctx.lineWidth = 1.15;
  ctx.stroke(edge);
  ctx.restore();
}

// 沿局部光轴拉长光斑，让光束两端自然淡出。
function glint(
  ctx: Brush,
  x: number,
  y: number,
  angle: number,
  length: number,
  radius: number,
  color: string,
) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(angle);
  ctx.scale(length, radius);
  halo(ctx, 0, 0, 1, color);
  ctx.restore();
}

function arcSpark(ctx: Brush, x: number, y: number, r: number, cool: boolean) {
  const c = cool ? "#99cfff" : "#ffda92";
  halo(ctx, x, y, 22 * r, c + "30");
  halo(ctx, x, y, 6 * r, c + "ae");
  glint(ctx, x, y, -0.36, 16 * r, 0.9 * r, c + "c0");
  ctx.fillStyle = "#fff6df";
  ctx.beginPath();
  ctx.arc(x, y, r, 0, TAU);
  ctx.fill();
}

// 沿用折射点和玻璃切面的局部坐标，光斑沿弧线切向移动。
function drawGlassArcs(
  ctx: Brush,
  x: number,
  y: number,
  angle: number,
  scale: number,
  far: boolean,
  time: number,
  sway: number,
  tilt: number,
  pulse: number,
) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(angle);
  ctx.scale(scale, scale);
  ctx.clip(glassFace(glassEdge()));
  ctx.globalCompositeOperation = "lighter";
  const breathe = Math.sin(time * 0.24);
  const shift = far
    ? Math.sin(time * 0.19 + 1.3) * 34 + tilt * 68
    : -110 + Math.sin(time * 0.17) * 54 + sway * 100;
  const tint = far ? "#ffc06e" : "#609ff7";
  const pale = far ? "#fff1cf" : "#c8e6ff";
  glint(ctx, shift, 52, -0.06, 510, 114, tint + "1e");
  const start = far ? -640 : -980,
    end = far ? 340 : 760;
  const rise = far
    ? 68 + 18 * breathe + tilt * 32
    : 94 + 13 * breathe - sway * 52;
  const peak = far ? -108 + shift : -210 + shift;
  const ramp = stops(ctx.createLinearGradient(peak - 540, 0, peak + 520, 0), [
    [0, tint + "00"],
    [0.29, tint + "55"],
    [0.47, pale + "bc"],
    [0.56, tint + "64"],
    [0.9, tint + "1a"],
    [1, tint + "00"],
  ]);
  for (let j = 0; j < 3; j++) {
    const a = j === 0 ? 0.00025 : j === 1 ? 0.00029 : 0.00031;
    const slope = (far ? -0.12 : 0.12) + (j === 0 ? 0 : 0.04);
    const d = j === 0 ? 9 : j === 1 ? rise : rise + 10;
    const path = (u: number) => a * u * u + u * slope + d;
    const mid = (start + end) / 2;
    const arc = new Path2D();
    arc.moveTo(start, path(start));
    arc.quadraticCurveTo(
      mid,
      2 * path(mid) - (path(start) + path(end)) / 2,
      end,
      path(end),
    );
    ctx.globalAlpha = j === 0 ? 0.48 : j === 1 ? 0.85 : 0.21;
    ctx.strokeStyle = ramp;
    ctx.lineWidth = j === 1 ? 1.2 : 0.86;
    ctx.stroke(arc);
    if (j === 1) {
      const p = peak + 138 * Math.sin(time * 0.21 + (far ? 2 : 0));
      const v = path(p);
      const dir = Math.atan(2 * a * p + slope);
      glint(ctx, p, v, dir, 197, 18, tint + "35");
      glint(ctx, p, v, dir, 98, 2, pale + "7b");
      arcSpark(ctx, p, v, 1.21 + pulse * 0.6, !far);
      // 从弧面内侧向背光区柔化，避免出现一条平行的硬边。
      const inner = new Path2D(arc);
      inner.lineTo(end, 1100);
      inner.lineTo(start, 1100);
      inner.closePath();
      ctx.save();
      ctx.clip(inner);
      glint(
        ctx,
        peak,
        path(peak) + 12,
        Math.atan(2 * a * peak + slope),
        395,
        82,
        tint + "21",
      );
      ctx.restore();
    }
  }
  ctx.globalAlpha = 1;
  // 暖金浮尘与穿过前片玻璃的蓝色星屑。
  for (let i = 0; i < (far ? 580 : 880); i++) {
    const phase = i * 31.271;
    const z = (i * 0.752697) % 1;
    const u =
      (((i * 0.61803399) % 1) - 0.64) * 1270 +
      14 * Math.cos(phase + time * 0.11) +
      sway * 38 * z;
    const v =
      u * u * 0.00025 +
      ((i * 0.41421356) % 1) ** 1.65 * 330 +
      8 * Math.sin(phase + time * 0.17) +
      tilt * 19 * z;
    const intensity = Math.exp(
      -(((u - (far ? -32 : -135)) / 395) ** 2) - ((v - rise) / 195) ** 2,
    );
    const flick = 0.67 + 0.33 * Math.sin(phase + time * (0.25 + z * 0.5));
    const hot = Math.exp(-(((u - shift) / 130) ** 2));
    const opacity = intensity * flick * (0.26 + z ** 8 * 0.5 + 0.25 * hot);
    if (opacity < 0.012) continue;
    ctx.globalAlpha = Math.min(1, opacity);
    ctx.fillStyle = i % 6 === 0 ? pale : tint;
    const r = 0.43 + z ** 6 * 1.13;
    ctx.fillRect(u, v, r, r);
    if (i % 67 === 0) arcSpark(ctx, u, v, 0.92, !far);
  }
  ctx.restore();
}

export function drawAmberCourt(
  ctx: Brush,
  width: number,
  time: number,
  light: boolean,
  focus: AmberFocus,
  flash: { x: number; y: number; age: number },
) {
  const view = amberProjection(width, time, focus);
  const { unit, sway, nearAngle, farAngle, x, y, frontX, frontY } = view;
  const pulse = amberFlash(flash.age);
  const fx = flash.x * width;
  const fy = flash.y * COURT_HEIGHT;
  const scale = 0.5 + 0.5 * unit;
  ctx.fillStyle = light ? "#f9f8f5" : "#080d19";
  ctx.fillRect(0, 0, width, COURT_HEIGHT);
  ctx.save();
  ctx.globalAlpha = 0.78 + 0.16 * Math.sin(time * 0.38);
  halo(
    ctx,
    width * 0.35,
    COURT_HEIGHT * 0.38,
    660 * scale,
    light ? "#91b9f51a" : "#1424409c",
  );
  halo(ctx, x, y, 635 * scale, light ? "#f5e4c47a" : "#c7985226");
  ctx.restore();

  glass(ctx, x, y, farAngle, scale, light, true, sway);
  glass(ctx, frontX, frontY, nearAngle, scale, light, false, sway);
  ctx.save();
  ctx.globalCompositeOperation = light ? "source-over" : "lighter";
  // 高光只沿各自的弧面展开，保留两片玻璃之间的暗部。
  for (const [px, py, direction, far] of [
    [x, y, farAngle, true],
    [frontX, frontY, nearAngle, false],
  ] as const) {
    const warm = light || far;
    glint(
      ctx,
      px,
      py,
      direction,
      238 * scale,
      35 * scale,
      warm ? "#eeb76237" : "#659dfa29",
    );
    glint(
      ctx,
      px,
      py,
      direction,
      133 * scale,
      7 * scale,
      warm ? "#ffd8944c" : "#a3cdff3f",
    );
    glint(
      ctx,
      px,
      py,
      direction,
      76 * scale,
      1.65,
      warm ? "#fff6e1b4" : "#eff8ffad",
    );
    halo(
      ctx,
      px,
      py,
      62 * scale,
      light ? "#ffffffbc" : far ? "#f5d9a33c" : "#c3ddff25",
    );
  }
  if (!light) {
    const cross = glassCrossing(view);
    ctx.save();
    ctx.globalAlpha =
      (0.7 + 0.16 * Math.sin(time * 0.35) + 0.13 * pulse) * unit;
    glint(
      ctx,
      cross.x,
      cross.y,
      cross.tangent,
      118 * scale,
      18 * scale,
      "#a7cdff2e",
    );
    glint(ctx, cross.x, cross.y, cross.tangent, 74 * scale, 1.6, "#ffedcf8d");
    halo(ctx, cross.x, cross.y, 23 * scale, "#ffe8c750");
    ctx.restore();
    const tilt = (focus.y - 0.5) * focus.strength;
    drawGlassArcs(ctx, x, y, farAngle, scale, true, time, sway, tilt, pulse);
    drawGlassArcs(
      ctx,
      frontX,
      frontY,
      nearAngle,
      scale,
      false,
      time,
      sway,
      tilt,
      pulse,
    );
  }
  if (focus.strength > 0.001) {
    ctx.globalAlpha = focus.strength;
    halo(
      ctx,
      focus.x * width,
      focus.y * COURT_HEIGHT,
      210,
      light ? "#ffffffa0" : "#d6b77e30",
    );
  }
  if (pulse > 0) {
    ctx.globalAlpha = pulse;
    halo(
      ctx,
      fx,
      fy,
      (105 + 142 * flash.age) * scale,
      light ? "#f8cc7e73" : "#f3bb6759",
    );
    halo(ctx, fx, fy, 65 * scale, light ? "#ffffffa0" : "#ffedbe42");
    arcSpark(ctx, fx, fy, 1.35 * scale, false);
  }

  ctx.globalAlpha = 1;
  // 浮尘只在两片玻璃的高光和指针附近显现。
  ctx.fillStyle = light ? "#997849" : "#f5e4c4";
  const count = Math.min(170, Math.round(width / 9));
  for (let i = 0; i < count; i++) {
    const z = (i * 0.754877666) % 1;
    const dustX =
      ((i * 0.61803399) % 1) * width +
      24 * Math.sin(i + time * 0.21) -
      sway * z * 35;
    const dustY =
      ((i * 0.381273 + 1 - ((time * (0.004 + 0.009 * z)) % 1)) % 1) *
      COURT_HEIGHT;
    const distSquared = Math.min(
      (dustX - x) ** 2 + (dustY - y) ** 2,
      (dustX - frontX) ** 2 + (dustY - frontY) ** 2,
    );
    const near = Math.max(
      0,
      1 -
        Math.hypot(focus.x * width - dustX, focus.y * COURT_HEIGHT - dustY) /
          180,
    );
    const glow =
      0.03 +
      0.41 * Math.exp(-distSquared / 58000) +
      near * focus.strength * 0.65;
    ctx.globalAlpha =
      Math.min(1, glow) * (0.65 + 0.35 * Math.sin(i * 9 + time * 0.86));
    ctx.beginPath();
    ctx.arc(dustX, dustY, 0.38 + 1.1 * z ** 4, 0, TAU);
    ctx.fill();
  }
  ctx.restore();
}
