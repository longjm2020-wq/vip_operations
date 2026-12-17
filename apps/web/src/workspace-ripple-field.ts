/**
 * 工作台等高线波纹动态背景的标量地形场、鼠标水波扰动与连续拓扑等高线追踪引擎。
 * 1. 基于连续光滑地形高度场，保证同一帧内各层等高线天然永不相交、不打结；
 * 2. 通过 Marching Squares 网格拓扑追踪将离散交点串接为完整有序的连续曲线，消除碎片断线与折角；
 * 3. 结合平滑饱和的水波位移核，保证鼠标滑过时波纹如水面般柔和起伏而不过度挤折。
 */

export type RippleImpulse = {
  /** 波源在画布中的横坐标（CSS 像素）。 */
  x: number;
  /** 波源在画布中的纵坐标（CSS 像素）。 */
  y: number;
  /** 波源产生的时间戳（毫秒）。 */
  born: number;
  /** 初始波幅强度（通常为 0.65 ~ 1.35）。 */
  strength: number;
};

export type PointerFocus = {
  /** 经平滑阻尼插值后的指针横坐标（CSS 像素）。 */
  x: number;
  /** 经平滑阻尼插值后的指针纵坐标（CSS 像素）。 */
  y: number;
  /** 当前指针活跃权重（0 表示移出或静止衰减完毕，1 表示正在划过）。 */
  active: number;
};

export type Polyline2D = {
  /** 顺次排列的像素坐标平铺数组 [x0, y0, x1, y1, ...]。 */
  coords: number[];
  /** 是否为首尾闭合环。 */
  closed: boolean;
};

/** 单个鼠标水波涟漪的存活时长（毫秒）。 */
export const RIPPLE_LIFETIME_MS = 2800;

/** 涟漪波前向外传播速度（像素/秒）。 */
export const RIPPLE_WAVE_SPEED = 175;

/**
 * 16 个 Marching Squares 格元掩码对应的边索引对（0:上, 1:右, 2:下, 3:左）。
 * 位顺序：bit0=左上, bit1=右上, bit2=右下, bit3=左下。
 */
export const MARCHING_SQUARES_EDGES: ReadonlyArray<
  ReadonlyArray<readonly [number, number]>
> = [
  [],
  [[3, 0]],
  [[0, 1]],
  [[3, 1]],
  [[1, 2]],
  [
    [3, 0],
    [1, 2],
  ],
  [[0, 2]],
  [[3, 2]],
  [[2, 3]],
  [[2, 0]],
  [
    [0, 1],
    [2, 3],
  ],
  [[2, 1]],
  [[1, 3]],
  [[1, 0]],
  [[0, 3]],
  [],
];

const OPPOSITE_EDGE = [2, 3, 0, 1] as const;
const EDGE_STEP_X = [0, 1, 0, -1] as const;
const EDGE_STEP_Y = [-1, 0, 1, 0] as const;

/**
 * 计算大尺度、极其舒缓流畅的深海地形高度（与目标作战室地图的舒展曲线质感同源）。
 */
export function baseTerrainHeight(
  x: number,
  y: number,
  width: number,
  height: number,
  timeSec: number,
): number {
  const scale = Math.max(520, Math.min(width, height));
  const nx = (x - width * 0.5) / scale;
  const ny = (y - height * 0.5) / scale;

  // 左下海丘、右上高地与右下缓坡构成三大舒展主等高线区，避免高频细碎抖动
  const dx1 = nx + 0.62 + Math.sin(timeSec * 0.11) * 0.04;
  const dy1 = ny - 0.36 + Math.cos(timeSec * 0.09) * 0.035;
  const peak1 = 1.15 * Math.exp(-(dx1 * dx1 + dy1 * dy1) * 1.45);

  const dx2 = nx - 0.62 + Math.cos(timeSec * 0.1) * 0.045;
  const dy2 = ny + 0.38 + Math.sin(timeSec * 0.12) * 0.04;
  const peak2 = 1.08 * Math.exp(-(dx2 * dx2 + dy2 * dy2) * 1.38);

  const dx3 = nx - 0.45 + Math.sin(timeSec * 0.08 + 1.1) * 0.04;
  const dy3 = ny - 0.45 + Math.cos(timeSec * 0.1 + 0.6) * 0.035;
  const basin3 = -0.82 * Math.exp(-(dx3 * dx3 + dy3 * dy3) * 1.65);

  // 极柔和低频横贯洋流波浪，让画面中央的等高线舒展贯通而不拥挤
  const warpX = nx * 1.7 + Math.sin(ny * 1.5 + timeSec * 0.14) * 0.28;
  const warpY = ny * 1.65 + Math.cos(nx * 1.4 - timeSec * 0.12) * 0.28;
  const swell =
    Math.sin(warpX + warpY * 0.72 + timeSec * 0.12) * 0.28 +
    Math.cos(warpX * 1.15 - warpY * 0.95 - timeSec * 0.1) * 0.18;

  return peak1 + peak2 + basin3 + swell;
}

/**
 * 综合采样任意坐标处的实时地形高度：
 * 对指针隆起与扩散涟漪叠加做平滑软限幅，避免多波源叠加时等高线挤压自交。
 */
export function sampleTerrainHeight(
  x: number,
  y: number,
  width: number,
  height: number,
  nowMs: number,
  pointer: PointerFocus,
  impulses: ReadonlyArray<RippleImpulse>,
): number {
  const timeSec = nowMs * 0.001;
  const base = baseTerrainHeight(x, y, width, height, timeSec);
  return base + sampleRippleDisturbance(x, y, nowMs, pointer, impulses);
}

/** 供等高线、光丝和粒子共用的实时水波位移。 */
export function sampleRippleDisturbance(
  x: number,
  y: number,
  nowMs: number,
  pointer: PointerFocus,
  impulses: ReadonlyArray<RippleImpulse>,
): number {
  let waveDelta = 0;

  // 1. 鼠标所在处柔和地形隆起（大半径平滑高斯核）
  if (pointer.active > 0.004) {
    const pdx = x - pointer.x;
    const pdy = y - pointer.y;
    const distSq = pdx * pdx + pdy * pdy;
    const sigmaSq = 195 * 195;
    if (distSq < sigmaSq * 6) {
      const gaussian = Math.exp(-distSq / (2 * sigmaSq));
      waveDelta += pointer.active * 0.38 * gaussian;
    }
  }

  // 2. 鼠标划过与轻点激发的宽幅舒缓环形水波
  for (let i = 0; i < impulses.length; i++) {
    const impulse = impulses[i];
    const ageMs = nowMs - impulse.born;
    if (ageMs < 0 || ageMs >= RIPPLE_LIFETIME_MS) continue;
    const ageSec = ageMs * 0.001;
    const waveFront = ageSec * RIPPLE_WAVE_SPEED;
    const bandWidth = 74 + ageSec * 28;
    const maxReach = waveFront + bandWidth * 2.6;

    const dx = x - impulse.x;
    const dy = y - impulse.y;
    if (Math.abs(dx) > maxReach || Math.abs(dy) > maxReach) continue;

    const dist = Math.hypot(dx, dy);
    const delta = dist - waveFront;
    const env = Math.exp(-(delta * delta) / (2 * bandWidth * bandWidth));
    if (env < 0.015) continue;

    const attack = Math.min(1, ageMs / 140);
    const decay = Math.exp(-1.1 * ageSec) * (1 - ageMs / RIPPLE_LIFETIME_MS);
    const phase = Math.sin(delta * 0.032);
    waveDelta += impulse.strength * attack * decay * env * 0.24 * phase;
  }

  // 平滑双曲正切限幅，保持曲线永远温润舒展不发生剧烈折叠
  const clampedDelta = 0.44 * Math.tanh(waveDelta / 0.44);
  return clampedDelta;
}

/** 计算网格某条边上的线性插值坐标。 */
function edgePoint(
  edge: number,
  gx: number,
  gy: number,
  stepX: number,
  stepY: number,
  v0: number,
  v1: number,
  v2: number,
  v3: number,
  level: number,
): [number, number] {
  const safeT = (a: number, b: number) => {
    const denom = b - a;
    if (Math.abs(denom) < 1e-6) return 0.5;
    return Math.max(0.02, Math.min(0.98, (level - a) / denom));
  };
  const x0 = gx * stepX;
  const y0 = gy * stepY;
  switch (edge) {
    case 0:
      return [x0 + safeT(v0, v1) * stepX, y0];
    case 1:
      return [x0 + stepX, y0 + safeT(v1, v2) * stepY];
    case 2:
      return [x0 + safeT(v3, v2) * stepX, y0 + stepY];
    default:
      return [x0, y0 + safeT(v0, v3) * stepY];
  }
}

/**
 * 对指定高度层执行拓扑感知的连续 Marching Squares 等高线提取，
 * 返回完全首尾相连、有序的连续折线/闭合环集合（不再产生散碎线段）。
 */
export function traceContourPolylines(
  heights: Float32Array,
  cols: number,
  rows: number,
  stepX: number,
  stepY: number,
  level: number,
): Polyline2D[] {
  const stride = cols + 1;
  const cellCount = cols * rows;
  const masks = new Uint8Array(cellCount);
  // pendingBits: bit0 表示第 0 对线段未访问，bit1 表示第 1 对线段未访问
  const pending = new Uint8Array(cellCount);

  for (let gy = 0; gy < rows; gy++) {
    const r0 = gy * stride;
    const r1 = r0 + stride;
    const cRow = gy * cols;
    for (let gx = 0; gx < cols; gx++) {
      let mask = 0;
      if (heights[r0 + gx] >= level) mask |= 1;
      if (heights[r0 + gx + 1] >= level) mask |= 2;
      if (heights[r1 + gx + 1] >= level) mask |= 4;
      if (heights[r1 + gx] >= level) mask |= 8;
      if (mask !== 0 && mask !== 15) {
        const idx = cRow + gx;
        masks[idx] = mask;
        pending[idx] = MARCHING_SQUARES_EDGES[mask].length > 1 ? 3 : 1;
      }
    }
  }

  const getPoint = (gx: number, gy: number, edge: number): [number, number] => {
    const r0 = gy * stride;
    const r1 = r0 + stride;
    return edgePoint(
      edge,
      gx,
      gy,
      stepX,
      stepY,
      heights[r0 + gx],
      heights[r0 + gx + 1],
      heights[r1 + gx + 1],
      heights[r1 + gx],
      level,
    );
  };

  /** 在格子 (gx, gy) 中消费匹配入口边的线段并返回出口边；若无则返回 -1。 */
  const consumeMatchingSegment = (
    gx: number,
    gy: number,
    entryEdge: number,
  ): number => {
    if (gx < 0 || gx >= cols || gy < 0 || gy >= rows) return -1;
    const idx = gy * cols + gx;
    const p = pending[idx];
    if (!p) return -1;
    const pairs = MARCHING_SQUARES_EDGES[masks[idx]];
    for (let i = 0; i < pairs.length; i++) {
      const bit = 1 << i;
      if (!(p & bit)) continue;
      const [a, b] = pairs[i];
      if (a === entryEdge) {
        pending[idx] &= ~bit;
        return b;
      }
      if (b === entryEdge) {
        pending[idx] &= ~bit;
        return a;
      }
    }
    return -1;
  };

  /** 沿给定初始边向相邻格网单向延展并追加坐标点。 */
  const walkFrom = (
    startGx: number,
    startGy: number,
    firstExitEdge: number,
    coords: number[],
  ) => {
    let gx = startGx;
    let gy = startGy;
    let exitEdge = firstExitEdge;

    for (let guard = 0; guard < cellCount * 2; guard++) {
      const nextGx = gx + EDGE_STEP_X[exitEdge];
      const nextGy = gy + EDGE_STEP_Y[exitEdge];
      const entryEdge = OPPOSITE_EDGE[exitEdge];
      const nextExit = consumeMatchingSegment(nextGx, nextGy, entryEdge);
      if (nextExit === -1) break;

      const [px, py] = getPoint(nextGx, nextGy, nextExit);
      coords.push(px, py);
      gx = nextGx;
      gy = nextGy;
      exitEdge = nextExit;
    }
  };

  const polylines: Polyline2D[] = [];

  for (let gy = 0; gy < rows; gy++) {
    for (let gx = 0; gx < cols; gx++) {
      const idx = gy * cols + gx;
      while (pending[idx]) {
        const pairs = MARCHING_SQUARES_EDGES[masks[idx]];
        const segIdx = pending[idx] & 1 ? 0 : 1;
        pending[idx] &= ~(1 << segIdx);
        const [edgeA, edgeB] = pairs[segIdx];

        const [ax, ay] = getPoint(gx, gy, edgeA);
        const [bx, by] = getPoint(gx, gy, edgeB);

        // 先向 edgeB 方向延展
        const forward: number[] = [ax, ay, bx, by];
        walkFrom(gx, gy, edgeB, forward);

        // 检测是否已自然闭合回到起点
        const endX = forward[forward.length - 2];
        const endY = forward[forward.length - 1];
        const closed =
          forward.length >= 6 && Math.hypot(endX - ax, endY - ay) < 1.5;

        if (closed) {
          // 去掉末尾与起点重合的冗余点
          forward.pop();
          forward.pop();
          polylines.push({ coords: forward, closed: true });
          continue;
        }

        // 未闭合则说明触及画布边缘，反向从 edgeA 延展另一半直至边界
        const backward: number[] = [];
        walkFrom(gx, gy, edgeA, backward);
        if (backward.length) {
          const combined: number[] = [];
          for (let k = backward.length - 2; k >= 0; k -= 2) {
            combined.push(backward[k], backward[k + 1]);
          }
          for (let k = 0; k < forward.length; k++) {
            combined.push(forward[k]);
          }
          polylines.push({ coords: combined, closed: false });
        } else {
          polylines.push({ coords: forward, closed: false });
        }
      }
    }
  }

  return polylines;
}

/** 将一条连续点集以二次贝塞尔中点平滑写入 Path2D，实现绝对零折角的丝滑曲线。 */
export function appendSmoothPolylineToPath(
  path: Path2D,
  polyline: Polyline2D,
): void {
  const { coords, closed } = polyline;
  const count = coords.length >> 1;
  if (count < 2) return;

  if (closed && count >= 3) {
    const lastIdx = (count - 1) * 2;
    let mx = (coords[lastIdx] + coords[0]) * 0.5;
    let my = (coords[lastIdx + 1] + coords[1]) * 0.5;
    path.moveTo(mx, my);
    for (let i = 0; i < count; i++) {
      const pIdx = i * 2;
      const nIdx = ((i + 1) % count) * 2;
      mx = (coords[pIdx] + coords[nIdx]) * 0.5;
      my = (coords[pIdx + 1] + coords[nIdx + 1]) * 0.5;
      path.quadraticCurveTo(coords[pIdx], coords[pIdx + 1], mx, my);
    }
    return;
  }

  path.moveTo(coords[0], coords[1]);
  if (count === 2) {
    path.lineTo(coords[2], coords[3]);
    return;
  }
  for (let i = 1; i < count - 1; i++) {
    const pIdx = i * 2;
    const nIdx = pIdx + 2;
    const mx = (coords[pIdx] + coords[nIdx]) * 0.5;
    const my = (coords[pIdx + 1] + coords[nIdx + 1]) * 0.5;
    path.quadraticCurveTo(coords[pIdx], coords[pIdx + 1], mx, my);
  }
  const endIdx = (count - 1) * 2;
  path.lineTo(coords[endIdx], coords[endIdx + 1]);
}

/** 清理已过期衰减完毕的水波脉冲并控制最大并发数量。 */
export function pruneRippleImpulses(
  impulses: ReadonlyArray<RippleImpulse>,
  nowMs: number,
  maxCount = 10,
): RippleImpulse[] {
  const active = impulses.filter(
    (item) => nowMs >= item.born && nowMs - item.born < RIPPLE_LIFETIME_MS,
  );
  return active.length > maxCount ? active.slice(-maxCount) : active;
}
