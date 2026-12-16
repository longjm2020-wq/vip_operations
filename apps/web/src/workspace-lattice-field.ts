/**
 * 「量子神经织网」工作台动态背景的拓扑网格生成、流丝波动与鼠标突触激发计算模块。
 * 1. 基于确定性 Halton/哈希抖动分布生成多深度量子节点，保证画面均衡舒展、重绘无闪烁；
 * 2. 结合鼠标指针阻尼跟随与滑动脉冲波前，实时驱动突触吸附连线、微粒唤醒与主干神经光丝偏折。
 */

export type LatticePointer = {
  /** 经平滑阻尼插值后的指针横坐标（CSS 像素）。 */
  x: number;
  /** 经平滑阻尼插值后的指针纵坐标（CSS 像素）。 */
  y: number;
  /** 当前指针活跃权重（0 表示静默或离开，1 表示正在交互）。 */
  active: number;
};

export type LatticeImpulse = {
  /** 脉冲源横坐标（CSS 像素）。 */
  x: number;
  /** 脉冲源纵坐标（CSS 像素）。 */
  y: number;
  /** 脉冲产生时间戳（毫秒）。 */
  born: number;
  /** 初始脉冲强度。 */
  strength: number;
};

export type LatticeNode = {
  /** 节点唯一索引。 */
  id: number;
  /** 基准横坐标（CSS 像素）。 */
  baseX: number;
  /** 基准纵坐标（CSS 像素）。 */
  baseY: number;
  /** 当前帧动态横坐标（CSS 像素）。 */
  x: number;
  /** 当前帧动态纵坐标（CSS 像素）。 */
  y: number;
  /** 深度层级（0 远景 / 1 中景 / 2 前景）。 */
  layer: 0 | 1 | 2;
  /** 自主呼吸相位。 */
  phase: number;
  /** 自主漂移频率系数。 */
  speed: number;
  /** 自主漂移最大半径（像素）。 */
  driftAmp: number;
  /** 色彩混合权重（0 偏深海青，1 偏极光蓝紫）。 */
  hueMix: number;
  /** 节点微粒基础半径（CSS 像素）。 */
  radius: number;
  /** 当前瞬时激活亮度（0 ~ 1）。 */
  activation: number;
};

export type LatticeEdge = {
  /** 起点节点索引。 */
  a: number;
  /** 终点节点索引。 */
  b: number;
  /** 基准间距，用于平滑衰减与脉冲行进。 */
  restDist: number;
  /** 边上流光脉冲初始相位偏移。 */
  pulseOffset: number;
};

/** 单个量子脉冲波的生命周期（毫秒）。 */
export const LATTICE_IMPULSE_LIFETIME_MS = 2400;

/** 量子脉冲传播速度（像素/秒）。 */
export const LATTICE_IMPULSE_SPEED = 240;

/** 确定性 0..1 伪随机序列，避免视口缩放后网格节点突兀跳变。 */
function seededUnit(seed: number): number {
  const s = Math.sin(seed * 127.1 + 311.7) * 43758.5453123;
  return s - Math.floor(s);
}

/**
 * 清理已过期的量子激活脉冲。
 */
export function pruneLatticeImpulses(
  impulses: ReadonlyArray<LatticeImpulse>,
  nowMs: number,
): LatticeImpulse[] {
  return impulses.filter(
    (item) => nowMs - item.born >= 0 && nowMs - item.born < LATTICE_IMPULSE_LIFETIME_MS,
  );
}

/**
 * 在指定视口尺寸下构建均衡多深度的量子神经节点列表。
 */
export function createLatticeNodes(width: number, height: number): LatticeNode[] {
  if (width <= 0 || height <= 0) return [];

  const area = width * height;
  const targetCount = Math.max(46, Math.min(118, Math.round(area / 14500)));
  const aspect = width / Math.max(1, height);
  const cols = Math.max(5, Math.round(Math.sqrt(targetCount * aspect)));
  const rows = Math.max(4, Math.round(targetCount / cols));
  const cellW = width / cols;
  const cellH = height / rows;

  const nodes: LatticeNode[] = [];
  let id = 0;

  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
      const seed = row * 97 + col * 31 + 7;
      const jitterX = (seededUnit(seed) - 0.5) * cellW * 0.78;
      const jitterY = (seededUnit(seed + 13) - 0.5) * cellH * 0.78;
      const baseX = (col + 0.5) * cellW + jitterX;
      const baseY = (row + 0.5) * cellH + jitterY;
      const layerRoll = seededUnit(seed + 29);
      const layer: 0 | 1 | 2 = layerRoll < 0.34 ? 0 : layerRoll < 0.78 ? 1 : 2;
      const depthScale = layer === 0 ? 0.65 : layer === 1 ? 1 : 1.32;

      nodes.push({
        id: id++,
        baseX,
        baseY,
        x: baseX,
        y: baseY,
        layer,
        phase: seededUnit(seed + 41) * Math.PI * 2,
        speed: 0.45 + seededUnit(seed + 53) * 0.55,
        driftAmp: (5 + seededUnit(seed + 67) * 9) * depthScale,
        hueMix: seededUnit(seed + 83),
        radius: (1.1 + seededUnit(seed + 97) * 1.4) * depthScale,
        activation: 0,
      });
    }
  }

  return nodes;
}

/**
 * 为量子节点集合构建稀疏清晰的神经突触拓扑连线。
 */
export function buildLatticeEdges(
  nodes: ReadonlyArray<LatticeNode>,
  maxDistance: number,
  maxDegree = 4,
): LatticeEdge[] {
  if (nodes.length < 2 || maxDistance <= 0) return [];

  const degree = new Uint8Array(nodes.length);
  const pairs: Array<{ a: number; b: number; dist: number }> = [];
  const maxDistSq = maxDistance * maxDistance;

  for (let i = 0; i < nodes.length; i++) {
    const ni = nodes[i];
    for (let j = i + 1; j < nodes.length; j++) {
      const nj = nodes[j];
      // 避免远景粒子与前景粒子大跨度杂乱拉丝
      if (Math.abs(ni.layer - nj.layer) > 1) continue;
      const dx = nj.baseX - ni.baseX;
      const dy = nj.baseY - ni.baseY;
      const distSq = dx * dx + dy * dy;
      if (distSq > maxDistSq) continue;
      pairs.push({ a: i, b: j, dist: Math.sqrt(distSq) });
    }
  }

  pairs.sort((left, right) => left.dist - right.dist);

  const edges: LatticeEdge[] = [];
  for (let i = 0; i < pairs.length; i++) {
    const pair = pairs[i];
    if (degree[pair.a] >= maxDegree || degree[pair.b] >= maxDegree) continue;
    degree[pair.a] += 1;
    degree[pair.b] += 1;
    edges.push({
      a: pair.a,
      b: pair.b,
      restDist: pair.dist,
      pulseOffset: seededUnit(pair.a * 17 + pair.b * 43),
    });
  }

  return edges;
}

/**
 * 推进单帧量子神经节点的漂移位移、鼠标突触吸引位移与脉冲波唤醒度。
 */
export function stepLatticeNodes(
  nodes: LatticeNode[],
  width: number,
  height: number,
  timeSec: number,
  nowMs: number,
  pointer: LatticePointer,
  impulses: ReadonlyArray<LatticeImpulse>,
): void {
  const pointerRadius = Math.max(190, Math.min(280, Math.min(width, height) * 0.34));
  const pointerRadiusSq = pointerRadius * pointerRadius;
  const bandWidth = 58;

  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i];
    const angle = timeSec * node.speed + node.phase;
    let x = node.baseX + Math.cos(angle * 0.85) * node.driftAmp;
    let y = node.baseY + Math.sin(angle * 1.1) * (node.driftAmp * 0.82);

    let targetActivation =
      (Math.sin(timeSec * 1.15 + node.phase * 1.7) * 0.5 + 0.5) * 0.14;

    if (pointer.active > 0.01) {
      const dx = pointer.x - x;
      const dy = pointer.y - y;
      const distSq = dx * dx + dy * dy;
      if (distSq < pointerRadiusSq && distSq > 1) {
        const dist = Math.sqrt(distSq);
        const falloff = 1 - dist / pointerRadius;
        const smooth = falloff * falloff * (3 - 2 * falloff);
        const pull = (node.layer === 2 ? 15 : node.layer === 1 ? 11 : 6) * pointer.active * smooth;
        x += (dx / dist) * pull;
        y += (dy / dist) * pull;
        targetActivation = Math.max(targetActivation, smooth * 0.92 * pointer.active);
      }
    }

    for (let k = 0; k < impulses.length; k++) {
      const impulse = impulses[k];
      const ageMs = nowMs - impulse.born;
      if (ageMs < 0 || ageMs >= LATTICE_IMPULSE_LIFETIME_MS) continue;
      const ageSec = ageMs * 0.001;
      const waveFront = ageSec * LATTICE_IMPULSE_SPEED;
      const dx = x - impulse.x;
      const dy = y - impulse.y;
      const dist = Math.hypot(dx, dy);
      const delta = dist - waveFront;
      if (Math.abs(delta) > bandWidth * 2.1) continue;

      const decay =
        Math.exp(-0.95 * ageSec) * (1 - ageMs / LATTICE_IMPULSE_LIFETIME_MS);
      const envelope = Math.exp(-(delta * delta) / (2 * bandWidth * bandWidth));
      const energy = Math.min(1, envelope * decay * impulse.strength * 0.95);
      targetActivation = Math.max(targetActivation, energy);
      if (dist > 4) {
        const push = energy * 7.5;
        x += (dx / dist) * push;
        y += (dy / dist) * push;
      }
    }

    node.x = x;
    node.y = y;
    node.activation = Math.min(1, node.activation * 0.72 + targetActivation * 0.28);
  }
}

/**
 * 沿着贯穿工作台的神经光丝丝带生成采样点（鼠标划过会产生柔软电磁弯曲偏折）。
 */
export function sampleNeuralStrandPoints(
  width: number,
  height: number,
  timeSec: number,
  strandIndex: number,
  segments: number,
  pointer: LatticePointer,
): Float32Array {
  const count = Math.max(8, segments);
  const points = new Float32Array((count + 1) * 2);
  const phase = strandIndex * 1.45;
  const yStart = height * (0.18 + strandIndex * 0.14);
  const yEnd = height * (0.74 - strandIndex * 0.11);
  const amp = Math.max(24, height * (0.075 - strandIndex * 0.01));

  for (let i = 0; i <= count; i++) {
    const t = i / count;
    let x = -width * 0.06 + t * width * 1.12;
    let y =
      yStart +
      (yEnd - yStart) * t +
      Math.sin(t * Math.PI * 2.3 + timeSec * 0.42 + phase) * amp +
      Math.cos(t * Math.PI * 4.1 - timeSec * 0.27 + phase) * amp * 0.36;

    if (pointer.active > 0.01) {
      const dx = x - pointer.x;
      const dy = y - pointer.y;
      const distSq = dx * dx + dy * dy;
      const reach = 210;
      if (distSq < reach * reach && distSq > 1) {
        const dist = Math.sqrt(distSq);
        const factor = (1 - dist / reach);
        const bend = factor * factor * 24 * pointer.active;
        x += (dx / dist) * bend * 0.35;
        y += (dy / dist) * bend;
      }
    }

    points[i * 2] = x;
    points[i * 2 + 1] = y;
  }

  return points;
}
