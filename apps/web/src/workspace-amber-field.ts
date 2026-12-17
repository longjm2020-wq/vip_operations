/** 以 900 为画面高度，光路以两个玻璃切面上的折射点定位。 */
export const COURT_HEIGHT = 900;
const TAU = 2 * Math.PI;

export type AmberFocus = { x: number; y: number; strength: number };

export function amberProjection(width: number, t: number, focus: AmberFocus) {
  const unit = Math.min(1, width / 980);
  const sway = Math.sin(t * 0.21) * 0.28 + (focus.x - 0.5) * focus.strength;
  const tilt = Math.cos(t * 0.17) * 0.22 + (focus.y - 0.5) * focus.strength;
  const x = width * (0.69 + unit * 0.1) + unit * sway * 62;
  const y = COURT_HEIGHT * 0.39 + tilt * 52;
  const angle = -0.97 + sway * 0.34 + tilt * 0.13;
  // 前片视差更大。两片间的光路始终接在同一对折射点上。
  const span = unit * (246 - sway * 55);
  const drop = unit * (184 + tilt * 52);
  return {
    unit,
    sway,
    angle,
    x,
    y,
    frontX: x - span,
    frontY: y + drop,
    bend: -Math.atan2(drop, span),
    distance: Math.hypot(span, drop),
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

// 在局部坐标中画一束沿入射方向逐渐发散的光，避免在光束边缘出现硬切线。
function shaft(
  ctx: Brush,
  x: number,
  y: number,
  angle: number,
  breadth: number,
  alpha: number,
) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(angle);
  ctx.globalAlpha = alpha;
  ctx.fillStyle = stops(ctx.createLinearGradient(0, -breadth, 0, breadth), [
    [0, "#ffcf8800"],
    [0.42, "#ffba65aa"],
    [0.5, "#fff0c6"],
    [0.54, "#ffcb8080"],
    [1, "#ffcf8800"],
  ]);
  ctx.fillRect(-2600, -breadth, 5200, 2 * breadth);
  ctx.restore();
}

// 在玻璃局部坐标中绘制缓弯的切面。边缘高光随入射点衰减，不勾勒整块玻璃。
function glass(
  ctx: Brush,
  x: number,
  y: number,
  angle: number,
  scale: number,
  light: boolean,
) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(angle);
  ctx.scale(scale, scale);
  const edge = new Path2D();
  edge.moveTo(-1600, 640);
  edge.quadraticCurveTo(0, -640, 1600, 640);
  const face = new Path2D(edge);
  face.lineTo(1600, 1700);
  face.lineTo(-1600, 1700);
  face.closePath();

  ctx.save();
  ctx.clip(face);
  ctx.fillStyle = stops(
    ctx.createLinearGradient(0, 0, 0, 490),
    light
      ? [
          [0, "#b58a5440"],
          [0.08, "#f6ce9026"],
          [0.42, "#fffcf7ac"],
          [1, "#ffffff00"],
        ]
      : [
          [0, "#6e512e59"],
          [0.09, "#362b247a"],
          [0.42, "#07090ece"],
          [1, "#05060700"],
        ],
  );
  ctx.fillRect(-1600, 0, 3200, 1700);
  halo(ctx, 0, 0, 305, light ? "#ffdfa07a" : "#e89a392e");
  ctx.restore();

  const rim = stops(ctx.createLinearGradient(-740, 0, 740, 0), [
    [0, "#ad814700"],
    [0.29, "#be8f4e36"],
    [0.44, "#ffc369b0"],
    [0.5, light ? "#ad7335cb" : "#fff4d1"],
    [0.54, "#ffcc85bb"],
    [0.8, "#dea85928"],
    [1, "#d5914600"],
  ]);
  ctx.strokeStyle = rim;
  ctx.lineWidth = 1.3;
  ctx.stroke(edge);
  ctx.translate(0, 4);
  ctx.globalAlpha = 0.24;
  ctx.lineWidth = 3;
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

export function drawAmberCourt(
  ctx: Brush,
  width: number,
  time: number,
  light: boolean,
  focus: AmberFocus,
  flash: { x: number; y: number; age: number },
) {
  const { unit, sway, angle, x, y, frontX, frontY, bend, distance } =
    amberProjection(width, time, focus);
  const pulse = amberFlash(flash.age);
  const fx = flash.x * width;
  const fy = flash.y * COURT_HEIGHT;
  const scale = 0.5 + 0.5 * unit;
  const nearAngle = -0.26 + sway * 0.08;
  const farAngle = -1.34 + sway * 0.1;
  const midX = (frontX + x) / 2;
  const midY = (frontY + y) / 2;
  ctx.fillStyle = light ? "#f9f8f5" : "#090b11";
  ctx.fillRect(0, 0, width, COURT_HEIGHT);
  ctx.save();
  ctx.globalAlpha = 0.78 + 0.16 * Math.sin(time * 0.38);
  halo(ctx, x, y, 635 * scale, light ? "#ffdeac7a" : "#c373282f");
  ctx.restore();

  glass(ctx, x, y, farAngle, scale, light);
  ctx.save();
  ctx.globalCompositeOperation = light ? "source-over" : "lighter";
  const reach = 275 * scale;
  const sourceX = x + Math.cos(angle) * reach;
  const sourceY = y + Math.sin(angle) * reach;
  glint(
    ctx,
    sourceX,
    sourceY,
    angle,
    reach * 1.7,
    102 * scale,
    light ? "#dfa45252" : "#f892342d",
  );
  glint(ctx, sourceX, sourceY, angle, reach * 1.2, 18 * scale, "#ffbf6736");
  glint(
    ctx,
    sourceX,
    sourceY,
    angle,
    reach * 1.25,
    2.2 * scale,
    light ? "#a46a284d" : "#ffe2ab65",
  );
  glint(
    ctx,
    midX,
    midY,
    bend,
    distance * 0.68,
    46 * scale,
    light ? "#b37b3245" : "#ffb04941",
  );
  glint(
    ctx,
    midX,
    midY,
    bend,
    distance * 0.62,
    2.4 * scale,
    light ? "#bb812664" : "#ffdc987d",
  );
  ctx.restore();
  glass(ctx, frontX, frontY, nearAngle, scale, light);

  ctx.save();
  ctx.globalCompositeOperation = light ? "source-over" : "lighter";
  // 折射后琥珀色和香槟金分开少许，在靠近画面中央前消散。
  for (const [a, spread, color] of [
    [angle + 0.08, 52, light ? "#d995363b" : "#f5822638"],
    [angle + 0.19, 14, "#ffb85838"],
    [angle + 0.2, 2, "#ffeac078"],
  ] as const) {
    const offset = 137 * scale;
    glint(
      ctx,
      frontX - Math.cos(a) * offset,
      frontY - Math.sin(a) * offset,
      a,
      197 * scale,
      spread * scale,
      color,
    );
  }
  for (const [px, py, direction] of [
    [x, y, farAngle],
    [frontX, frontY, nearAngle],
  ]) {
    glint(ctx, px, py, direction, 195 * scale, 16 * scale, "#ffb54242");
    glint(ctx, px, py, direction, 94 * scale, 2.1, "#fff4dea0");
    halo(ctx, px, py, 59 * scale, light ? "#ffffffbc" : "#ffd69043");
  }
  if (focus.strength > 0.001) {
    ctx.globalAlpha = focus.strength;
    halo(
      ctx,
      focus.x * width,
      focus.y * COURT_HEIGHT,
      210,
      light ? "#ffffffa0" : "#ffb75b30",
    );
    ctx.globalAlpha = 1;
    shaft(
      ctx,
      focus.x * width,
      focus.y * COURT_HEIGHT,
      angle,
      62,
      0.055 * focus.strength,
    );
  }
  if (pulse > 0) {
    shaft(ctx, fx, fy, angle, 124, pulse * 0.23);
    shaft(ctx, fx, fy, angle, 12 + flash.age * 18, pulse * 0.32);
    shaft(ctx, fx - 22, fy, angle, 3, pulse * 0.35);
    ctx.globalAlpha = pulse;
    halo(ctx, fx, fy, 210, "#ffba5855");
  }

  ctx.globalAlpha = 1;
  // 不同深度的浮尘只在经过光束时显现。
  ctx.fillStyle = light ? "#9c6432" : "#ffdfa3";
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
    const dist = (dustX - x) * Math.sin(angle) - (dustY - y) * Math.cos(angle);
    const near = Math.max(
      0,
      1 -
        Math.hypot(focus.x * width - dustX, focus.y * COURT_HEIGHT - dustY) /
          180,
    );
    const glow =
      0.03 +
      0.51 * Math.exp((-dist * dist) / 45000) +
      near * focus.strength * 0.65;
    ctx.globalAlpha =
      Math.min(1, glow) * (0.65 + 0.35 * Math.sin(i * 9 + time * 0.86));
    ctx.beginPath();
    ctx.arc(dustX, dustY, 0.38 + 1.1 * z ** 4, 0, TAU);
    ctx.fill();
  }
  ctx.restore();
}
