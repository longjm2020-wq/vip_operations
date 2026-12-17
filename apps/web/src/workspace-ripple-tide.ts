/** 波面与等高线共用同一帧的网格。以纵深为参数投影水面，曲面折返处的光丝自然聚亮。 */
export type TideGrid = {
  cols: number;
  rows: number;
  heights: Float32Array;
  disturbance: Float32Array;
};

export function sampleTideGrid(
  grid: Pick<TideGrid, "cols" | "rows">,
  values: Float32Array,
  u: number,
  v: number,
): number {
  const { cols, rows } = grid;
  const x = Math.max(0, Math.min(1, u)) * cols;
  const y = Math.max(0, Math.min(1, v)) * rows;
  const ix = Math.min(cols - 1, Math.floor(x));
  const iy = Math.min(rows - 1, Math.floor(y));
  const a = iy * (cols + 1) + ix;
  const b = a + cols + 1;
  const top = values[a] + (values[a + 1] - values[a]) * (x - ix);
  const bottom = values[b] + (values[b + 1] - values[b]) * (x - ix);
  return top + (bottom - top) * (y - iy);
}

// A stable distribution keeps each glint on its own current as the surface moves.
function createPlankton(count: number) {
  let seed = 1729;
  const random = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  return Array.from({ length: count }, () => ({
    u: random(),
    depth: random(),
    phase: random() * Math.PI * 2,
    scatter: (random() - 0.5) * random() ** 3,
    size: 0.65 + random() ** 6 * 1.35,
  }));
}

const plankton = createPlankton(3600);

export function drawRippleTide(
  ctx: CanvasRenderingContext2D,
  bloom: CanvasRenderingContext2D,
  width: number,
  height: number,
  grid: TideGrid,
  time: number,
  light: boolean,
) {
  const scale = Math.min(width * 0.8, height);
  const t = time * 0.29;
  const segments = Math.min(210, Math.max(80, Math.ceil(width / 10)));
  const layers = 64;
  const line = new Float32Array((layers + 1) * (segments + 1));
  ctx.clearRect(0, 0, width, height);
  // 用低分辨率缓存扩散光晕，避免每帧对全屏画布做高斯模糊。
  const bw = bloom.canvas.width;
  const bh = bloom.canvas.height;
  bloom.setTransform(bw / width, 0, 0, bh / height, 0, 0);
  bloom.clearRect(0, 0, width, height);
  bloom.lineCap = "round";
  bloom.lineJoin = "round";
  const silk = ctx.createLinearGradient(0, 0, width, 0);
  const shades = light
    ? ["#248888", "#008a88", "#497795", "#836381", "#c57345", "#a86b3c"]
    : ["#279dba", "#55ffdc", "#78cee8", "#c7a6d9", "#ffae72", "#ffda9e"];
  [0, 0.23, 0.43, 0.6, 0.8, 1].forEach((stop, i) =>
    silk.addColorStop(stop, shades[i]),
  );
  bloom.strokeStyle = silk;
  ctx.strokeStyle = silk;
  ctx.fillStyle = silk;
  ctx.globalCompositeOperation = light ? "source-over" : "lighter";

  for (let i = 0; i <= layers; i++) {
    const z = i / layers;
    const depth = z - 0.5;
    const path = new Path2D();
    for (let j = 0; j <= segments; j++) {
      const u = j / segments;
      const swell = Math.sin(u * 7.8 - t * 0.72 + z * 3.8);
      const curl = Math.sin(u * 12.4 + t * 0.89 - z * 4.6);
      const crest = 0.68 - 0.19 * u + depth * 0.26;
      const y =
        height * crest +
        scale *
          (0.126 * swell +
            0.073 * curl +
            0.027 * Math.sin(u * 18 - t * 1.2 + z * 6.3));
      const v = y / height;
      const level = sampleTideGrid(grid, grid.heights, u, v);
      const wave = sampleTideGrid(grid, grid.disturbance, u, v);
      const projected =
        y - scale * ((level - 0.5) * 0.067 + wave * (0.15 + 0.13 * z));
      line[i * (segments + 1) + j] = projected;
      path.lineTo(u * width, projected);
    }

    const weight = Math.sin(Math.PI * z) ** 0.65;
    bloom.globalAlpha = weight * (light ? 0.014 : 0.012);
    bloom.lineWidth = scale * 0.075;
    bloom.stroke(path);
    ctx.globalAlpha =
      weight * (light ? 0.135 : 0.23) * (0.63 + 0.37 * Math.cos(i * 2.4));
    ctx.lineWidth = i % 9 === 0 ? 1.15 : 0.58;
    ctx.stroke(path);
  }

  // 叠加波峰照明，指针在光带以外移动时，底色也随同一波面明暗变化。
  bloom.fillStyle = silk;
  const dx = width / grid.cols;
  const dy = height / grid.rows;
  for (let y = 0; y <= grid.rows; y++) {
    for (let x = 0; x <= grid.cols; x++) {
      const wave = grid.disturbance[y * (grid.cols + 1) + x];
      if (wave <= 0.002) continue;
      bloom.globalAlpha = wave * 0.14;
      bloom.fillRect((x - 1) * dx, (y - 1) * dy, 2 * dx, 2 * dy);
    }
  }
  ctx.globalAlpha = 0.84;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(bloom.canvas, 0, 0, width, height);

  // Interpolate the projected surface instead of separately animating the spray.
  const surface = { cols: segments, rows: layers };
  const count = Math.min(plankton.length, Math.round((width * height) / 370));
  for (let i = 0; i < count; i++) {
    const p = plankton[i];
    const u = (p.u + time * (0.004 + 0.006 * p.depth)) % 1;
    const v = sampleTideGrid(surface, line, u, p.depth) / height;
    const y = i % 5 === 0 ? p.depth : v + p.scatter * 0.52;
    const wave = sampleTideGrid(grid, grid.disturbance, u, y);
    const shine = 0.62 + 0.38 * Math.sin(p.phase + time * 0.96);
    const size = p.size * (1 + Math.abs(wave) * 1.5);
    const py =
      y * height -
      wave * scale * (i % 5 === 0 ? 0.2 : 0.04) +
      Math.sin(t + p.phase) * 5;
    ctx.globalAlpha = Math.min(
      0.9,
      shine * (i % 5 === 0 ? 0.45 : 0.82) + Math.abs(wave),
    );
    if (size < 1.2) {
      ctx.fillRect(u * width, py, size, size);
    } else {
      ctx.beginPath();
      ctx.arc(u * width, py, size / 2, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = "source-over";
}
