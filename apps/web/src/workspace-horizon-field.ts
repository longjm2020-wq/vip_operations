/**
 * 「事件视界」工作台动态背景的广域弱引力透镜偏折、开普勒吸积盘粒子与潮汐微光计算模块。
 * 1. 基于开普勒角速度分布与倾斜椭圆投影生成银蓝吸积盘星尘环；
 * 2. 结合黑洞中心奇点与鼠标广域次级弱引力质量，对背景时空微格与星点施加连续平滑的径向光线偏折；
 * 3. 鼠标经过引发温和切向轨道潮汐拖曳，点击沿星尘带轻柔扫过冷银潮汐微光（无水波圈）。
 */

export type HorizonPointer = {
  /** 经平滑阻尼插值后的指针横坐标（CSS 像素）。 */
  x: number;
  /** 经平滑阻尼插值后的指针纵坐标（CSS 像素）。 */
  y: number;
  /** 当前指针活跃权重（0 表示静默或移出，1 表示活跃交互）。 */
  active: number;
};

export type HorizonRipple = {
  /** 引力波源横坐标（CSS 像素）。 */
  x: number;
  /** 引力波源纵坐标（CSS 像素）。 */
  y: number;
  /** 产生时间戳（毫秒）。 */
  born: number;
  /** 初始波幅强度。 */
  strength: number;
};

export type AccretionParticle = {
  /** 轨道半长轴半径（CSS 像素）。 */
  orbitRadius: number;
  /** 当前轨道角（弧度）。 */
  angle: number;
  /** 轨道角速度（弧度/秒）。 */
  angularSpeed: number;
  /** 垂直盘面的微扰偏移。 */
  verticalOffset: number;
  /** 星尘微粒半径（CSS 像素）。 */
  size: number;
  /** 色彩倾向（0 偏冷银白，1 偏冰电蓝）。 */
  hueMix: number;
  /** 基础透明度（0 ~ 1）。 */
  baseAlpha: number;
  /** 当前渲染横坐标。 */
  x: number;
  /** 当前渲染纵坐标。 */
  y: number;
  /** 当前激活增亮值（0 ~ 1）。 */
  boost: number;
  /** 是否位于黑洞本体前方半弧。 */
  inFront: boolean;
};

export type LensedStar = {
  /** 原始星体横坐标。 */
  baseX: number;
  /** 原始星体纵坐标。 */
  baseY: number;
  /** 星体基础半径。 */
  size: number;
  /** 闪烁相位。 */
  twinklePhase: number;
  /** 基础亮度。 */
  alpha: number;
};

/** 单个引力波涟漪生命周期（毫秒）。 */
export const HORIZON_RIPPLE_LIFETIME_MS = 2600;

/** 引力波传播速度（像素/秒）。 */
export const HORIZON_RIPPLE_SPEED = 220;

/** 吸积盘倾角与椭圆扁率参数。 */
export const DISK_TILT_RAD = -0.24;
export const DISK_ELLIPSE_RATIO = 0.31;

function seededUnit(seed: number): number {
  const s = Math.sin(seed * 193.7 + 79.3) * 43758.5453123;
  return s - Math.floor(s);
}

/**
 * 清理过期的引力波涟漪。
 */
export function pruneHorizonRipples(
  ripples: ReadonlyArray<HorizonRipple>,
  nowMs: number,
): HorizonRipple[] {
  return ripples.filter(
    (item) => nowMs - item.born >= 0 && nowMs - item.born < HORIZON_RIPPLE_LIFETIME_MS,
  );
}

/**
 * 根据视口尺寸生成事件视界中心的基准位置与半径参数。
 */
export function getHorizonGeometry(width: number, height: number, pointer: HorizonPointer) {
  const minDim = Math.max(240, Math.min(width, height));
  const parallaxX =
    pointer.active > 0.01 ? ((pointer.x - width * 0.5) / Math.max(1, width)) * -26 * pointer.active : 0;
  const parallaxY =
    pointer.active > 0.01 ? ((pointer.y - height * 0.5) / Math.max(1, height)) * -18 * pointer.active : 0;

  return {
    cx: width * 0.5 + parallaxX,
    cy: height * 0.45 + parallaxY,
    eventRadius: Math.max(46, Math.min(88, minDim * 0.095)),
    diskInner: Math.max(76, Math.min(132, minDim * 0.145)),
    diskOuter: Math.max(230, Math.min(460, minDim * 0.48)),
  };
}

/**
 * 生成绕事件视界旋转的开普勒吸积盘粒子集群。
 */
export function createAccretionParticles(
  width: number,
  height: number,
): AccretionParticle[] {
  const minDim = Math.max(240, Math.min(width, height));
  const diskInner = Math.max(76, Math.min(132, minDim * 0.145));
  const diskOuter = Math.max(230, Math.min(460, minDim * 0.48));
  const count = Math.max(110, Math.min(200, Math.round((width * height) / 9200)));

  const particles: AccretionParticle[] = [];
  for (let i = 0; i < count; i++) {
    const s = i * 17 + 5;
    // 内圈更密，向外平稳稀疏
    const t = Math.pow(seededUnit(s), 1.38);
    const orbitRadius = diskInner + t * (diskOuter - diskInner);
    const angle = seededUnit(s + 3) * Math.PI * 2;
    const kepler = 0.24 * Math.pow(diskInner / Math.max(diskInner, orbitRadius), 1.15);
    particles.push({
      orbitRadius,
      angle,
      angularSpeed: kepler * (0.82 + seededUnit(s + 7) * 0.36),
      verticalOffset: (seededUnit(s + 11) - 0.5) * (8 + t * 18),
      size: 0.9 + (1 - t * 0.45) * seededUnit(s + 19) * 1.65,
      hueMix: seededUnit(s + 23),
      baseAlpha: 0.22 + (1 - t * 0.65) * 0.55,
      x: 0,
      y: 0,
      boost: 0,
      inFront: false,
    });
  }

  return particles;
}

/**
 * 生成远景恒星点阵列，供引力透镜偏折渲染。
 */
export function createLensedStars(width: number, height: number): LensedStar[] {
  const count = Math.max(48, Math.min(96, Math.round((width * height) / 18000)));
  const stars: LensedStar[] = [];
  for (let i = 0; i < count; i++) {
    const s = i * 29 + 11;
    stars.push({
      baseX: seededUnit(s) * width,
      baseY: seededUnit(s + 5) * height,
      size: 0.75 + seededUnit(s + 13) * 1.35,
      twinklePhase: seededUnit(s + 17) * Math.PI * 2,
      alpha: 0.16 + seededUnit(s + 21) * 0.38,
    });
  }
  return stars;
}

/**
 * 计算点 `(x, y)` 在中心黑洞视界与鼠标次级引力质量作用下的光线透镜偏折坐标。
 */
export function applyGravitationalLensing(
  x: number,
  y: number,
  cx: number,
  cy: number,
  eventRadius: number,
  pointer: HorizonPointer,
): { x: number; y: number; strain: number } {
  let outX = x;
  let outY = y;
  let strain = 0;

  // 主黑洞爱因斯坦环排斥弯曲
  const dx = outX - cx;
  const dy = outY - cy;
  const distSq = dx * dx + dy * dy;
  const maxReach = eventRadius * 5.2;
  if (distSq > 4 && distSq < maxReach * maxReach) {
    const dist = Math.sqrt(distSq);
    const lensRadius = eventRadius * 1.48;
    const force = (lensRadius * lensRadius) / (distSq + eventRadius * eventRadius * 0.85);
    const bend = Math.min(34, force * 24);
    outX += (dx / dist) * bend;
    outY += (dy / dist) * bend;
    strain = Math.min(1, force * 0.65);
  }

  // 鼠标作为广域平滑的次级弱引力透镜（仅保留纯粹径向微曲，去除切向拧转）
  if (pointer.active > 0.01) {
    const px = outX - pointer.x;
    const py = outY - pointer.y;
    const pDistSq = px * px + py * py;
    const pReach = 280;
    if (pDistSq > 4 && pDistSq < pReach * pReach) {
      const pDist = Math.sqrt(pDistSq);
      const falloff = 1 - pDist / pReach;
      const smooth = falloff * falloff * (3 - 2 * falloff);
      const pinch = smooth * 13 * pointer.active;
      outX += (px / pDist) * pinch;
      outY += (py / pDist) * pinch;
      strain = Math.min(1, strain + smooth * 0.6 * pointer.active);
    }
  }

  return { x: outX, y: outY, strain };
}

/**
 * 推进单帧吸积盘星尘绕轨位置、鼠标引力加速与多普勒微光增强。
 */
export function stepAccretionParticles(
  particles: AccretionParticle[],
  cx: number,
  cy: number,
  eventRadius: number,
  dtSec: number,
  nowMs: number,
  pointer: HorizonPointer,
  ripples: ReadonlyArray<HorizonRipple>,
): void {
  const cosTilt = Math.cos(DISK_TILT_RAD);
  const sinTilt = Math.sin(DISK_TILT_RAD);
  const pointerReach = 210;
  const pointerReachSq = pointerReach * pointerReach;

  for (let i = 0; i < particles.length; i++) {
    const p = particles[i];
    p.angle = (p.angle + p.angularSpeed * dtSec) % (Math.PI * 2);

    const localX = Math.cos(p.angle) * p.orbitRadius;
    const localY =
      Math.sin(p.angle) * p.orbitRadius * DISK_ELLIPSE_RATIO + p.verticalOffset;

    let rx = cx + localX * cosTilt - localY * sinTilt;
    let ry = cy + localX * sinTilt + localY * cosTilt;
    p.inFront = Math.sin(p.angle) >= 0;

    let boost = 0;

    // 鼠标经过吸积星尘时产生柔和的切向轨道潮汐拖曳与星光微亮（不推开成水花）
    if (pointer.active > 0.01) {
      const dx = rx - pointer.x;
      const dy = ry - pointer.y;
      const dSq = dx * dx + dy * dy;
      if (dSq < pointerReachSq && dSq > 1) {
        const dist = Math.sqrt(dSq);
        const falloff = 1 - dist / pointerReach;
        const smooth = falloff * falloff;
        const cdx = rx - cx;
        const cdy = ry - cy;
        const cDist = Math.hypot(cdx, cdy);
        if (cDist > 1) {
          const tx = -cdy / cDist;
          const ty = cdx / cDist;
          rx += tx * smooth * 5 * pointer.active;
          ry += ty * smooth * 5 * pointer.active;
        }
        boost = Math.max(boost, smooth * 0.55 * pointer.active);
      }
    }

    // 点击引发的星尘潮汐微光扫过（柔和克制）
    for (let k = 0; k < ripples.length; k++) {
      const ripple = ripples[k];
      const ageMs = nowMs - ripple.born;
      if (ageMs < 0 || ageMs >= HORIZON_RIPPLE_LIFETIME_MS) continue;
      const waveFront = ageMs * 0.001 * HORIZON_RIPPLE_SPEED;
      const delta = Math.abs(Math.hypot(rx - ripple.x, ry - ripple.y) - waveFront);
      if (delta < 65) {
        const energy =
          (1 - delta / 65) *
          (1 - ageMs / HORIZON_RIPPLE_LIFETIME_MS) *
          ripple.strength;
        boost = Math.max(boost, Math.min(1, energy * 0.55));
      }
    }

    // 吸积盘靠近左侧旋入视角边缘时增强多普勒蓝移亮度
    const doppler = Math.max(0, -Math.cos(p.angle)) * 0.25;
    // 保护事件视界内部不被前盘杂粒遮挡
    const coreDist = Math.hypot(rx - cx, ry - cy);
    if (!p.inFront && coreDist < eventRadius * 0.98) {
      boost = 0;
    }

    p.x = rx;
    p.y = ry;
    p.boost = Math.min(1, p.boost * 0.72 + Math.max(boost, doppler) * 0.28);
  }
}
