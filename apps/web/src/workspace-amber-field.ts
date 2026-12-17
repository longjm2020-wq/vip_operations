/** 以 900 为画面高度，让拱廊、日轮与倒影在不同宽高比下保持比例。 */
export const COURT_HEIGHT = 900;
export const FLOOR = 648;
const TAU = 2 * Math.PI;

export type AmberFocus = { x: number; y: number; strength: number };

export function amberProjection(width: number, t: number, focus: AmberFocus) {
  const unit = Math.min(1, width / 980);
  const center = width * (0.56 + 0.21 * unit);
  const sway = Math.sin(t * 0.21) * 0.28 + (focus.x - 0.5) * focus.strength;
  const tilt = Math.cos(t * 0.17) * 0.22 + (focus.y - 0.5) * focus.strength;
  return {
    unit,
    center,
    sway,
    tilt,
    sunX: center + unit * (sway * 62 - 10),
    sunY: FLOOR - unit * (175 - tilt * 52),
    angle: -0.97 + sway * 0.34 + tilt * 0.13,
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

function arch(x: number, y: number, r: number) {
  const path = new Path2D();
  path.moveTo(x - r, FLOOR);
  path.arc(x, y, r, Math.PI, TAU);
  path.lineTo(x + r, FLOOR);
  return path;
}

export function drawAmberCourt(
  ctx: Brush,
  width: number,
  time: number,
  light: boolean,
  focus: AmberFocus,
  flash: { x: number; y: number; age: number },
) {
  const { center, unit, sway, tilt, sunX, sunY, angle } = amberProjection(
    width,
    time,
    focus,
  );
  const pulse = amberFlash(flash.age);
  const fx = flash.x * width;
  const fy = flash.y * COURT_HEIGHT;
  ctx.fillStyle = light ? "#f4e9d8" : "#090b12";
  ctx.fillRect(0, 0, width, COURT_HEIGHT);

  ctx.save();
  ctx.beginPath();
  ctx.rect(0, 0, width, FLOOR);
  ctx.clip();
  ctx.fillStyle = stops(
    ctx.createLinearGradient(0, 0, 0, FLOOR),
    light
      ? [
          [0, "#d8d3d6"],
          [0.68, "#f1d3b7"],
          [1, "#fff6de"],
        ]
      : [
          [0, "#0a0c19"],
          [0.4, "#372434"],
          [0.78, "#a34e32"],
          [1, "#2e1e23"],
        ],
  );
  ctx.fillRect(0, 0, width, FLOOR);
  halo(ctx, sunX, sunY, 290 * unit, light ? "#fffada" : "#e88943d8");
  halo(ctx, sunX, sunY, 117 * unit, light ? "#ffcc88aa" : "#ffbc6775");
  const radius = 54 * unit;
  ctx.fillStyle = stops(
    ctx.createLinearGradient(0, sunY - radius, 0, sunY + radius),
    [
      [0, "#fffef0"],
      [0.58, "#fff2ce"],
      [1, "#ffce85"],
    ],
  );
  ctx.beginPath();
  ctx.arc(sunX, sunY, radius, 0, TAU);
  ctx.fill();

  ctx.strokeStyle = light ? "#ac6a255e" : "#ffe6ad80";
  ctx.lineWidth = 0.8;
  ctx.beginPath();
  ctx.arc(sunX, sunY, radius + unit * 16, 0, TAU);
  ctx.stroke();

  // 各层玻璃围绕同一消失点展开。近处的玻璃随视角移动得更远。
  function geometry(i: number) {
    const depth = 1.31 ** i;
    return {
      depth,
      r: (84 + 61 * depth) * unit,
      x: center - (depth - 1) * unit * (32 + sway * 12),
      y: FLOOR - (208 + depth * (17 + tilt * 7)) * unit,
    };
  }
  for (let i = 0; i < 13; i++) {
    const { depth, r, x, y } = geometry(i);
    if (x - r < 0 && x + r > width && y < 0) break;
    const edge = arch(x, y, r);
    const panel = new Path2D(edge);
    // 将每次绘制裁剪在相邻拱门之间，避免外层反复重绘整块玻璃。
    const outer = geometry(i + 1);
    if (i === 12) {
      panel.lineTo(width + 8, FLOOR);
      panel.lineTo(width + 8, -8);
      panel.lineTo(-8, -8);
      panel.lineTo(-8, FLOOR);
    } else {
      panel.lineTo(outer.x + outer.r, FLOOR);
      panel.arc(outer.x, outer.y, outer.r, 0, -Math.PI, true);
      panel.lineTo(outer.x - outer.r, FLOOR);
    }
    panel.closePath();
    const mat = ctx.createLinearGradient(x - r, 0, x + r, 0);
    ctx.fillStyle = stops(
      mat,
      light
        ? [
            [0, "#e1d4c6"],
            [0.22, "#f8f0de"],
            [0.67, "#ece6e0"],
            [1, "#d8cabc"],
          ]
        : [
            [0, "#101119"],
            [0.19, "#211821"],
            [0.51, "#0b0d16"],
            [1, "#121017"],
          ],
    );
    ctx.fill(panel);
    ctx.strokeStyle = mat;
    ctx.lineWidth = 1;
    ctx.stroke(panel);
    ctx.save();
    ctx.clip(panel);
    const reflection = Math.sin(time * 0.36 + i * 0.67 + sway * 2.1);
    const glint = light ? "#fff9eade" : "#e7883a68";
    halo(ctx, x - r, y + reflection * 138, r * 0.55, glint);
    halo(ctx, x + r, y - reflection * 122, r * 0.44, glint);
    const spacing = depth * unit * 29;
    const sheen = ctx.createLinearGradient(x - r - spacing, 0, x - r, 0);
    ctx.fillStyle = stops(
      sheen,
      light
        ? [
            [0, "#fffdf700"],
            [0.54, "#fcf8f555"],
            [0.92, "#ffffffac"],
            [1, "#fff9e500"],
          ]
        : [
            [0, "#22233800"],
            [0.39, "#080b1880"],
            [0.67, "#703d1d18"],
            [0.91, "#e1893a3d"],
            [0.98, "#ffc47166"],
            [1, "#ffbd6e00"],
          ],
    );
    ctx.fillRect(0, 0, width, FLOOR);
    const band = ctx.createLinearGradient(0, y - r, 0, FLOOR);
    ctx.strokeStyle = stops(band, [
      [0, "#e3c7a222"],
      [0.37, "#ffe3b005"],
      [0.7, "#ffb45c35"],
      [1, "#ffb45c02"],
    ]);
    ctx.lineWidth = 0.18 * spacing;
    ctx.stroke(arch(x, y, r + spacing * 0.1));
    ctx.globalCompositeOperation = light ? "source-over" : "lighter";
    shaft(ctx, x - r, y + reflection * 115, angle + 0.23, 82 * unit, 0.08);
    shaft(ctx, x - r, y + reflection * 115, angle + 0.23, 20 * unit, 0.06);
    const rim = stops(ctx.createLinearGradient(x - r, y, x + r, y - r * 0.3), [
      [0, "#ffdb94"],
      [0.16, "#cf844b66"],
      [0.44, "#f5d4b320"],
      [0.77, "#ffb56975"],
      [1, "#ffe9b8"],
    ]);
    ctx.strokeStyle = rim;
    for (const [offset, opacity] of [
      [0, 0.86],
      [3, 0.24],
      [8, 0.14],
      [10, 0.09],
    ]) {
      ctx.globalAlpha = opacity;
      ctx.lineWidth = offset === 0 ? 2.6 : 0.9;
      ctx.stroke(offset ? arch(x, y, r + offset) : edge);
    }
    ctx.restore();
  }

  ctx.globalCompositeOperation = light ? "source-over" : "lighter";
  halo(ctx, sunX, sunY, 395 * unit, light ? "#fffce999" : "#ff92311c");
  const origin = sunX + (110 + sway * 70) * unit;
  shaft(ctx, origin, 100, angle, 180 * unit, 0.115);
  shaft(ctx, origin + 30, 100, angle, 53 * unit, 0.072);
  shaft(ctx, origin - 56, 100, angle, 8 * unit, 0.03);
  shaft(ctx, origin - 10, 100, angle, 4 * unit, 0.035);
  ctx.restore();

  // 镜面地坪反射本帧拱廊，反射强度随距离衰减。
  ctx.save();
  ctx.translate(0, 2 * FLOOR);
  ctx.scale(1, -1);
  ctx.globalAlpha = light ? 0.4 : 0.63;
  const h = COURT_HEIGHT - FLOOR;
  const scale = ctx.canvas.height / COURT_HEIGHT;
  ctx.drawImage(
    ctx.canvas,
    0,
    (FLOOR - h) * scale,
    ctx.canvas.width,
    h * scale,
    0,
    FLOOR - h,
    width,
    h,
  );
  ctx.restore();
  ctx.fillStyle = stops(
    ctx.createLinearGradient(0, FLOOR, 0, COURT_HEIGHT),
    light
      ? [
          [0, "#ffffff33"],
          [1, "#f8f3e9e0"],
        ]
      : [
          [0, "#120f1733"],
          [0.44, "#0c0c16ac"],
          [1, "#070b13ed"],
        ],
  );
  ctx.fillRect(0, FLOOR, width, h);
  ctx.save();
  ctx.globalCompositeOperation = light ? "source-over" : "lighter";
  ctx.translate(sunX, FLOOR);
  ctx.scale(1, 2.5);
  halo(ctx, 0, 20, 146 * unit, light ? "#fffdf0cc" : "#ffa93c55");
  ctx.restore();
  ctx.save();
  ctx.globalCompositeOperation = light ? "source-over" : "lighter";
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
  ctx.beginPath();
  ctx.rect(0, FLOOR, width, h);
  ctx.clip();
  ctx.translate(sunX, FLOOR);
  ctx.scale(1, 0.04);
  halo(ctx, 0, 0, width * 0.44, light ? "#fffbeecc" : "#ffae493d");
  ctx.restore();
  ctx.save();
  ctx.globalCompositeOperation = light ? "source-over" : "lighter";
  // 日轮在磨砂地面上留下细碎的金色倒影。
  for (let i = 0; i < 180; i++) {
    const v = (i * 0.61803399) % 1;
    const y = FLOOR + v * h;
    const spread = unit * (38 + v * 72);
    const x =
      sunX + spread * Math.sin(i * 4.68 + time * 0.21) * Math.cos(i * 8.413);
    const length = spread * (0.13 + 0.26 * Math.sin(i * 0.28) ** 2);
    ctx.globalAlpha =
      (1 - v) * 0.25 * (0.56 + 0.44 * Math.sin(i * 26.25 + time * 0.85));
    ctx.fillStyle = stops(
      ctx.createLinearGradient(x - length, 0, x + length, 0),
      [
        [0, "#ffae5000"],
        [0.5, "#ffdb86"],
        [1, "#ffae5000"],
      ],
    );
    ctx.fillRect(x - length, y, length * 2, 0.55 + v * 1.4);
  }
  // 不同深度的浮尘只在经过光束时显现。
  ctx.fillStyle = light ? "#9c6432" : "#ffdfa3";
  const count = Math.min(620, Math.round(width / 2.7));
  for (let i = 0; i < count; i++) {
    const z = (i * 0.754877666) % 1;
    const x =
      ((i * 0.61803399) % 1) * width +
      24 * Math.sin(i + time * 0.21) -
      sway * z * 35;
    const y =
      ((i * 0.381273 + 1 - ((time * (0.004 + 0.009 * z)) % 1)) % 1) * FLOOR;
    const dist = (x - origin) * Math.sin(angle) - (y - 100) * Math.cos(angle);
    const near = Math.max(
      0,
      1 - Math.hypot(focus.x * width - x, focus.y * COURT_HEIGHT - y) / 180,
    );
    const glow =
      0.1 +
      0.51 * Math.exp((-dist * dist) / 45000) +
      near * focus.strength * 0.65;
    ctx.globalAlpha =
      Math.min(1, glow) * (0.65 + 0.35 * Math.sin(i * 9 + time * 0.86));
    ctx.beginPath();
    ctx.arc(x, y, 0.38 + 1.1 * z ** 4, 0, TAU);
    ctx.fill();
  }
  ctx.restore();
}
