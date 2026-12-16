/**
 * 工作台等高线波纹动态背景的纯数学引擎：
 * 1. 生成多组致密、疏密有致的有机地形等高线曲线族（还原参考图细腻丝滑的深海等高线质感）；
 * 2. 基于鼠标指针引力柔波与滑过轨迹扩散涟漪，计算每个曲线顶点的实时平滑位移与流光能量。
 */

export type RippleImpulse = {
  /** 波源在画布中的横坐标（CSS 像素）。 */
  x: number;
  /** 波源在画布中的纵坐标（CSS 像素）。 */
  y: number;
  /** 波源产生的时间戳（毫秒）。 */
  born: number;
  /** 初始波幅强度（通常为 0.65 ~ 1.45）。 */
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

export type ContourVertex = {
  x: number;
  y: number;
  /** 顶点所在曲线的归一化相位，用于缓慢呼吸起伏。 */
  phase: number;
};

export type ContourRing = {
  /** 曲线簇索引（用于分配深海青碧 / 星蓝渐变色系）。 */
  clusterIndex: number;
  /** 环序号（用于按每 5 条设置主等高线加粗提亮）。 */
  ringIndex: number;
  /** 是否为主等高线（Index Contour）。 */
  major: boolean;
  /** 该闭合等高线的基准采样顶点列表（绝对 CSS 像素坐标）。 */
  points: ContourVertex[];
};

export type DisplacedVertex = {
  x: number;
  y: number;
  /** 受鼠标邻近或涟漪波前激发的局部流光能量（0 ~ 1）。 */
  energy: number;
};

/** 单个鼠标水波涟漪的存活时长（毫秒）。 */
export const RIPPLE_LIFETIME_MS = 2800;

/** 涟漪波前向外传播速度（像素/秒）。 */
export const RIPPLE_WAVE_SPEED = 185;

type ClusterSpec = {
  /** 中心点相对视口宽高的比例坐标。 */
  cx: number;
  cy: number;
  /** 旋转角度（弧度）。 */
  rotation: number;
  /** 横纵椭圆基准比例。 */
  aspectX: number;
  aspectY: number;
  /** 圈数。 */
  rings: number;
  /** 起始与递增半径系数（相对视口短边/对角线）。 */
  minRadius: number;
  ringStep: number;
  /** 有机谐波形状种子，让每簇山丘/海谷自然不同。 */
  seed: number;
};

/**
 * 3 组错落舒展的有机等高线簇（与目标作战室等高线同构：左下、右上、右下），
 * 减少屏幕正中多余交叠，保留流畅舒展、疏密有致的地形纹路。
 */
const CLUSTER_SPECS: ReadonlyArray<ClusterSpec> = [
  {
    cx: 0.12,
    cy: 0.86,
    rotation: -0.34,
    aspectX: 1.24,
    aspectY: 0.82,
    rings: 26,
    minRadius: 0.045,
    ringStep: 0.024,
    seed: 1.1,
  },
  {
    cx: 0.86,
    cy: 0.1,
    rotation: 2.52,
    aspectX: 1.28,
    aspectY: 0.8,
    rings: 26,
    minRadius: 0.042,
    ringStep: 0.025,
    seed: 2.7,
  },
  {
    cx: 0.88,
    cy: 0.96,
    rotation: 0.28,
    aspectX: 1.16,
    aspectY: 0.76,
    rings: 22,
    minRadius: 0.048,
    ringStep: 0.023,
    seed: 4.3,
  },
];

/**
 * 为指定视口尺寸构建致密平滑的有机地形等高线几何缓存（仅在窗口缩放时重建一次）。
 */
export function buildContourRings(
  width: number,
  height: number,
  segmentsPerRing = 84,
): ContourRing[] {
  const unit = Math.max(680, Math.hypot(width, height) * 0.78);
  const result: ContourRing[] = [];

  CLUSTER_SPECS.forEach((spec, clusterIndex) => {
    const originX = width * spec.cx;
    const originY = height * spec.cy;

    for (let ringIndex = 0; ringIndex < spec.rings; ringIndex++) {
      const baseR = (spec.minRadius + ringIndex * spec.ringStep) * unit;
      // 随圈层略微旋转与平滑演化形状，再现真实地形等高线的疏密变化
      const angleOffset = spec.rotation + ringIndex * 0.018;
      const cosR = Math.cos(angleOffset);
      const sinR = Math.sin(angleOffset);
      const ringProgress = ringIndex / Math.max(1, spec.rings - 1);
      const organicGain = 0.095 + ringProgress * 0.085;

      const points: ContourVertex[] = [];
      for (let i = 0; i < segmentsPerRing; i++) {
        const theta = (i / segmentsPerRing) * Math.PI * 2;
        const lobe =
          1 +
          Math.sin(theta * 2 + spec.seed + ringIndex * 0.06) * organicGain * 0.82 +
          Math.cos(theta * 3 - spec.seed * 1.4 + ringIndex * 0.04) *
            organicGain *
            0.54 +
          Math.sin(theta * 5 + spec.seed * 0.7 - ringIndex * 0.03) *
            organicGain *
            0.26 +
          Math.cos(theta * 7 + spec.seed * 2.1) * organicGain * 0.1;

        const lx = Math.cos(theta) * baseR * spec.aspectX * lobe;
        const ly = Math.sin(theta) * baseR * spec.aspectY * lobe;

        const wx = originX + lx * cosR - ly * sinR;
        const wy = originY + lx * sinR + ly * cosR;
        points.push({
          x: wx,
          y: wy,
          phase: theta + spec.seed + ringIndex * 0.24,
        });
      }

      result.push({
        clusterIndex,
        ringIndex,
        major: ringIndex % 5 === 0,
        points,
      });
    }
  });

  return result;
}

/**
 * 计算单个等高线顶点在当前时刻的实时位置与激发能量：
 * 结合极缓深海呼吸潮汐 + 鼠标引力柔波推开 + 划过轨迹扩散环形水波涟漪。
 */
export function displaceContourVertex(
  vertex: ContourVertex,
  nowMs: number,
  pointer: PointerFocus,
  impulses: ReadonlyArray<RippleImpulse>,
): DisplacedVertex {
  const timeSec = nowMs * 0.001;

  // 1. 极舒缓的背景呼吸微动（无鼠标交互时画面也像静谧海面缓缓流淌）
  const ambientAngle =
    vertex.x * 0.0042 + vertex.y * 0.0036 + timeSec * 0.32 + vertex.phase * 0.35;
  let dx = Math.sin(ambientAngle) * 3.8 + Math.cos(vertex.y * 0.005 - timeSec * 0.24) * 2.2;
  let dy = Math.cos(ambientAngle * 0.92) * 3.8 + Math.sin(vertex.x * 0.0048 + timeSec * 0.21) * 2.2;
  let energy = 0;

  // 2. 鼠标指针柔波推开（高阶平滑高斯核，指针所到之处等高线丝滑让道弯折）
  if (pointer.active > 0.004) {
    const px = vertex.x - pointer.x;
    const py = vertex.y - pointer.y;
    const distSq = px * px + py * py;
    const radius = 210;
    if (distSq < radius * radius * 3.8) {
      const dist = Math.sqrt(distSq);
      const gaussian = Math.exp(-distSq / (2 * radius * radius * 0.42));
      const invDist = dist > 0.5 ? 1 / dist : 0;
      const radialPush = pointer.active * 28 * gaussian * (dist / (dist + 42));
      // 叠加极轻微切向微旋，让波纹更柔和有流体张力
      const swirl = pointer.active * 6.5 * gaussian;
      dx += (px * radialPush - py * swirl) * invDist;
      dy += (py * radialPush + px * swirl) * invDist;
      energy = Math.max(energy, pointer.active * gaussian * 0.95);
    }
  }

  // 3. 鼠标滑过与轻点投下的扩散水波脉冲
  for (let i = 0; i < impulses.length; i++) {
    const impulse = impulses[i];
    const ageMs = nowMs - impulse.born;
    if (ageMs < 0 || ageMs >= RIPPLE_LIFETIME_MS) continue;

    const ageSec = ageMs * 0.001;
    const waveFront = ageSec * RIPPLE_WAVE_SPEED;
    const bandWidth = 58 + ageSec * 24;
    const maxReach = waveFront + bandWidth * 2.6;

    const rx = vertex.x - impulse.x;
    const ry = vertex.y - impulse.y;
    if (Math.abs(rx) > maxReach || Math.abs(ry) > maxReach) continue;

    const dist = Math.hypot(rx, ry);
    if (dist < 1) continue;
    const delta = dist - waveFront;
    const env = Math.exp(-(delta * delta) / (2 * bandWidth * bandWidth));
    if (env < 0.015) continue;

    const attack = Math.min(1, ageMs / 120);
    const decay = Math.exp(-1.12 * ageSec) * (1 - ageMs / RIPPLE_LIFETIME_MS);
    const wave = Math.sin(delta * 0.062);
    const amp = impulse.strength * attack * decay * env;
    const shift = amp * 24 * wave;

    dx += (rx / dist) * shift;
    dy += (ry / dist) * shift;
    energy = Math.max(
      energy,
      Math.min(1, amp * (0.48 + 0.52 * Math.abs(wave))),
    );
  }

  return {
    x: vertex.x + dx,
    y: vertex.y + dy,
    energy,
  };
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
