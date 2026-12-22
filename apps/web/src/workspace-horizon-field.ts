/**
 * 「事件视界」工作台动态背景的广域弱引力透镜偏折、开普勒吸积盘粒子、3D 视差几何与相对论耀斑计算模块。
 * 1. 为底层 WebGL 3D 广义相对论黑洞光线步进着色器与前景 Canvas 2D 流光层提供同源几何（cx, cy, eventRadius, yaw, pitch）；
 * 2. 基于开普勒角速度分布与倾斜椭圆投影生成多层带速度拖尾的银蓝/冰青吸积盘星尘流光弧；
 * 3. 结合黑洞中心奇点与鼠标广域次级弱引力质量，对局部度规网格与星点施加连续平滑的径向光线偏折；
 * 4. 鼠标经过引发 3D 轨道视差与温和切向潮汐拖曳，点击驱动光子环与吸积盘旋臂的相对论吸积耀斑（无水波圈）。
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
  /** 耀斑触发源横坐标（CSS 像素）。 */
  x: number;
  /** 耀斑触发源纵坐标（CSS 像素）。 */
  y: number;
  /** 产生时间戳（毫秒）。 */
  born: number;
  /** 初始波幅强度。 */
  strength: number;
};

export type HorizonFlareSample = {
  /** 耀斑沿吸积盘半径推进的归一化波前（0 ~ 1）。 */
  front: number;
  /** 当前耀斑包络强度（0 ~ 1）。 */
  intensity: number;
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
  /** 色彩倾向（0 偏炽白冷银，0.5 偏冰青，1 偏高能电蓝）。 */
  hueMix: number;
  /** 基础透明度（0 ~ 1）。 */
  baseAlpha: number;
  /** 当前渲染横坐标。 */
  x: number;
  /** 当前渲染纵坐标。 */
  y: number;
  /** 拖尾起点横坐标（按切向速度方向回溯）。 */
  prevX: number;
  /** 拖尾起点纵坐标（按切向速度方向回溯）。 */
  prevY: number;
  /** 切向拖尾长度系数。 */
  trailLen: number;
  /** 景深权重（0 远，1 近）。 */
  depth: number;
  /** 当前激活增亮值（0 ~ 1）。 */
  boost: number;
  /** 是否位于黑洞本体前方半弧。 */
  inFront: boolean;
  /** 是否被事件视界暗影遮挡。 */
  occluded: boolean;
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
  /** 星体色温倾向（0 偏冰青，0.5 偏纯白，1 偏星蓝紫）。 */
  tone: number;
};

export type HorizonBurstParticle = {
  /** 当前粒子横坐标（CSS 像素）。 */
  x: number;
  /** 当前粒子纵坐标（CSS 像素）。 */
  y: number;
  /** 上一帧横坐标（用于流光拖尾）。 */
  prevX: number;
  /** 上一帧纵坐标（用于流光拖尾）。 */
  prevY: number;
  /** 水平速度（CSS 像素/秒）。 */
  vx: number;
  /** 垂直速度（CSS 像素/秒）。 */
  vy: number;
  /** 已存活时间（秒）。 */
  age: number;
  /** 总寿命（秒）。 */
  life: number;
  /** 粒子半径（CSS 像素）。 */
  size: number;
  /** 指数速度阻尼系数。 */
  drag: number;
  /** 色彩倾向（0 炽白冰青，0.5 高能电蓝，1 星海紫蓝）。 */
  hueMix: number;
  /** 是否为高速针状电浆火花。 */
  spark: boolean;
};

export type HorizonBurstFlash = {
  /** 爆心横坐标（CSS 像素）。 */
  x: number;
  /** 爆心纵坐标（CSS 像素）。 */
  y: number;
  /** 产生时间戳（毫秒）。 */
  born: number;
  /** 闪光总时长（毫秒）。 */
  lifeMs: number;
  /** 峰值半径（CSS 像素）。 */
  radius: number;
};

/** 单个星尘潮汐微光生命周期（毫秒）。 */
export const HORIZON_RIPPLE_LIFETIME_MS = 2600;

/** 相对论吸积耀斑生命周期（毫秒）。 */
export const HORIZON_FLARE_LIFETIME_MS = 2400;

/** 引力波/潮汐微光传播速度（像素/秒）。 */
export const HORIZON_RIPPLE_SPEED = 220;

/** 鼠标爆炸与拖尾电浆粒子池上限。 */
export const MAX_BURST_PARTICLES = 240;

/** 吸积盘倾角（弧度）与基础椭圆扁率参数。 */
export const DISK_TILT_RAD = -0.22;
export const DISK_ELLIPSE_RATIO = 0.31;

/** 基准俯仰角（弧度），约 8.3° 经典宏伟双拱冠视角。 */
export const BASE_CAMERA_PITCH_RAD = 0.145;

function seededUnit(seed: number): number {
  const s = Math.sin(seed * 193.7 + 79.3) * 43758.5453123;
  return s - Math.floor(s);
}

/**
 * 清理过期的潮汐/耀斑记录。
 */
export function pruneHorizonRipples(
  ripples: ReadonlyArray<HorizonRipple>,
  nowMs: number,
): HorizonRipple[] {
  return ripples.filter(
    (item) =>
      nowMs - item.born >= 0 && nowMs - item.born < HORIZON_RIPPLE_LIFETIME_MS,
  );
}

/**
 * 将最近 2 次点击转换为相对论吸积耀斑波前参数，供 WebGL 光子环与旋臂着色器使用。
 */
export function computeHorizonFlareEnergy(
  ripples: ReadonlyArray<HorizonRipple>,
  nowMs: number,
): [HorizonFlareSample, HorizonFlareSample] {
  const active: HorizonFlareSample[] = [];
  for (let i = ripples.length - 1; i >= 0 && active.length < 2; i--) {
    const item = ripples[i];
    const ageMs = nowMs - item.born;
    if (ageMs < 0 || ageMs >= HORIZON_FLARE_LIFETIME_MS) continue;
    const progress = ageMs / HORIZON_FLARE_LIFETIME_MS;
    const attack = Math.min(1, progress / 0.08);
    const decay = Math.pow(1 - progress, 1.55) * Math.exp(-progress * 1.15);
    const intensity = Math.min(1.25, attack * decay * item.strength * 1.25);
    if (intensity <= 0.005) continue;
    // 波前随时间由内向外快速冲刷吸积盘旋臂
    const front = Math.min(1, Math.pow(progress, 0.72));
    active.push({ front, intensity });
  }
  const empty: HorizonFlareSample = { front: 0, intensity: 0 };
  return [active[0] ?? empty, active[1] ?? empty];
}

/**
 * 根据视口尺寸与鼠标状态生成事件视界中心的同源几何及 3D 轨道视差参数。
 */
export function getHorizonGeometry(
  width: number,
  height: number,
  pointer: HorizonPointer,
) {
  const minDim = Math.max(240, Math.min(width, height));
  const active = Math.max(0, Math.min(1, pointer.active));
  const normX =
    active > 0.01 ? (pointer.x - width * 0.5) / Math.max(1, width) : 0;
  const normY =
    active > 0.01 ? (pointer.y - height * 0.5) / Math.max(1, height) : 0;

  const parallaxX = active > 0.01 ? normX * -30 * active : 0;
  const parallaxY = active > 0.01 ? normY * -20 * active : 0;
  const eventRadius = Math.max(62, Math.min(116, minDim * 0.124));
  const diskInner = eventRadius * 1.48;
  const diskOuter = Math.max(300, Math.min(620, minDim * 0.64));
  const yaw = active > 0.01 ? normX * 0.28 * active : 0;
  const pitch =
    BASE_CAMERA_PITCH_RAD + (active > 0.01 ? normY * -0.11 * active : 0);

  return {
    cx: width * 0.49 + parallaxX,
    cy: height * 0.51 + parallaxY,
    eventRadius,
    diskInner,
    diskOuter,
    yaw,
    pitch,
  };
}

/**
 * 生成绕事件视界旋转的多层开普勒吸积盘流光粒子集群（内圈炽白冰青短弧，外圈飘逸冷银星尘）。
 */
export function createAccretionParticles(
  width: number,
  height: number,
): AccretionParticle[] {
  const minDim = Math.max(240, Math.min(width, height));
  const eventRadius = Math.max(62, Math.min(116, minDim * 0.124));
  const diskInner = eventRadius * 1.48;
  const diskOuter = Math.max(300, Math.min(620, minDim * 0.64));
  const count = Math.max(
    150,
    Math.min(240, Math.round((width * height) / 6800)),
  );

  const particles: AccretionParticle[] = [];
  for (let i = 0; i < count; i++) {
    const s = i * 17 + 5;
    // 内圈更密更疾，向外平滑稀疏
    const t = Math.pow(seededUnit(s), 1.48);
    const orbitRadius = diskInner + t * (diskOuter - diskInner);
    const angle = seededUnit(s + 3) * Math.PI * 2;
    const kepler =
      0.42 * Math.pow(diskInner / Math.max(diskInner, orbitRadius), 1.25);
    const depth = 0.35 + (1 - t * 0.55) * seededUnit(s + 29) * 0.65;
    particles.push({
      orbitRadius,
      angle,
      angularSpeed: kepler * (0.84 + seededUnit(s + 7) * 0.34),
      verticalOffset: (seededUnit(s + 11) - 0.5) * (6 + t * 22),
      size: 0.75 + (1 - t * 0.52) * seededUnit(s + 19) * 1.75,
      hueMix: Math.min(1, Math.max(0, t * 0.55 + seededUnit(s + 23) * 0.48)),
      baseAlpha: 0.2 + (1 - t * 0.62) * 0.62,
      x: 0,
      y: 0,
      prevX: 0,
      prevY: 0,
      trailLen: (1 - t * 0.58) * (0.7 + seededUnit(s + 31) * 0.9),
      depth,
      boost: 0,
      inFront: false,
      occluded: false,
    });
  }

  return particles;
}

/**
 * 生成远景恒星点阵列，带色温与闪烁相位，供引力透镜偏折渲染。
 */
export function createLensedStars(width: number, height: number): LensedStar[] {
  const count = Math.max(
    80,
    Math.min(140, Math.round((width * height) / 11500)),
  );
  const stars: LensedStar[] = [];
  for (let i = 0; i < count; i++) {
    const s = i * 29 + 11;
    const brightRoll = seededUnit(s + 37);
    const isHero = brightRoll > 0.88;
    stars.push({
      baseX: seededUnit(s) * width,
      baseY: seededUnit(s + 5) * height,
      size: isHero
        ? 1.55 + seededUnit(s + 13) * 1.15
        : 0.65 + seededUnit(s + 13) * 1.1,
      twinklePhase: seededUnit(s + 17) * Math.PI * 2,
      alpha: isHero
        ? 0.48 + seededUnit(s + 21) * 0.34
        : 0.16 + seededUnit(s + 21) * 0.38,
      tone: seededUnit(s + 41),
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
    const lensRadius = eventRadius * 1.52;
    const force =
      (lensRadius * lensRadius) / (distSq + eventRadius * eventRadius * 0.82);
    const bend = Math.min(38, force * 26);
    outX += (dx / dist) * bend;
    outY += (dy / dist) * bend;
    strain = Math.min(1, force * 0.72);
  }

  // 鼠标作为广域平滑的次级弱引力透镜（纯粹径向微曲，去除切向拧转）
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
      strain = Math.min(1, strain + smooth * 0.62 * pointer.active);
    }
  }

  return { x: outX, y: outY, strain };
}

/**
 * 推进单帧吸积盘星尘绕轨位置、3D 俯仰投影、速度拖尾、鼠标潮汐拖曳、事件视界遮挡与多普勒微光增强。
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
  pitchRad = BASE_CAMERA_PITCH_RAD,
): void {
  const cosTilt = Math.cos(DISK_TILT_RAD);
  const sinTilt = Math.sin(DISK_TILT_RAD);
  // 随 3D 相机俯仰动态调整椭圆扁率，使前景星尘弧与 WebGL 吸积盘盘面严格贴合
  const dynamicRatio = Math.max(
    0.16,
    Math.min(0.46, DISK_ELLIPSE_RATIO * (pitchRad / BASE_CAMERA_PITCH_RAD)),
  );
  const pointerReach = 220;
  const pointerReachSq = pointerReach * pointerReach;

  for (let i = 0; i < particles.length; i++) {
    const p = particles[i];
    p.angle = (p.angle + p.angularSpeed * dtSec) % (Math.PI * 2);

    const cosA = Math.cos(p.angle);
    const sinA = Math.sin(p.angle);
    const localX = cosA * p.orbitRadius;
    const localY = sinA * p.orbitRadius * dynamicRatio + p.verticalOffset;

    let rx = cx + localX * cosTilt - localY * sinTilt;
    let ry = cy + localX * sinTilt + localY * cosTilt;
    p.inFront = sinA >= 0;

    // 计算当前轨道切向速度方向，用于绘制顺滑的弧形拖尾（而非直僵噪点）
    const dLocalX = -sinA * p.orbitRadius;
    const dLocalY = cosA * p.orbitRadius * dynamicRatio;
    let vx = dLocalX * cosTilt - dLocalY * sinTilt;
    let vy = dLocalX * sinTilt + dLocalY * cosTilt;
    const vLen = Math.hypot(vx, vy) || 1;
    vx /= vLen;
    vy /= vLen;

    let boost = 0;

    // 鼠标经过吸积星尘时产生柔和的切向轨道潮汐拖曳与星光微亮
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
          rx += tx * smooth * 6 * pointer.active;
          ry += ty * smooth * 6 * pointer.active;
        }
        boost = Math.max(boost, smooth * 0.65 * pointer.active);
      }
    }

    // 点击引发的星尘潮汐耀斑微光扫过（柔和克制，无水波圈）
    for (let k = 0; k < ripples.length; k++) {
      const ripple = ripples[k];
      const ageMs = nowMs - ripple.born;
      if (ageMs < 0 || ageMs >= HORIZON_RIPPLE_LIFETIME_MS) continue;
      const waveFront = ageMs * 0.001 * HORIZON_RIPPLE_SPEED;
      const delta = Math.abs(Math.hypot(rx - ripple.x, ry - ripple.y) - waveFront);
      if (delta < 72) {
        const energy =
          (1 - delta / 72) *
          (1 - ageMs / HORIZON_RIPPLE_LIFETIME_MS) *
          ripple.strength;
        boost = Math.max(boost, Math.min(1, energy * 0.72));
      }
    }

    // 吸积盘靠近左侧旋入视角边缘时增强多普勒蓝移亮度
    const doppler = Math.max(0, -cosA) * 0.34;
    // 保护事件视界暗影：后半弧进入黑洞球核投影区时标记遮挡并压暗
    const coreDist = Math.hypot(rx - cx, ry - cy);
    const occluded = !p.inFront && coreDist < eventRadius * 1.04;
    if (occluded) {
      boost = 0;
    }

    const trailPx = Math.min(
      34,
      Math.max(4, p.orbitRadius * p.angularSpeed * 0.088 * p.trailLen),
    );
    p.x = rx;
    p.y = ry;
    p.prevX = rx - vx * trailPx;
    p.prevY = ry - vy * trailPx;
    p.occluded = occluded;
    p.boost = occluded
      ? 0
      : Math.min(1, p.boost * 0.72 + Math.max(boost, doppler) * 0.28);
  }
}

/**
 * 在鼠标点击处全向 360° 爆裂生成多层星际炽蓝电浆粒子（针状火花、等离子星屑与星芒余烬）。
 */
export function spawnHorizonBurstParticles(
  x: number,
  y: number,
  count = 60,
  intensity = 1,
  seedBase = 1,
): HorizonBurstParticle[] {
  const safeCount = Math.max(0, Math.min(MAX_BURST_PARTICLES, Math.floor(count)));
  const out: HorizonBurstParticle[] = [];
  for (let i = 0; i < safeCount; i++) {
    const s = seedBase * 131.7 + i * 29.3;
    const roll = seededUnit(s + 1);
    const angleBase = (i / Math.max(1, safeCount)) * Math.PI * 2;
    const angle = angleBase + (seededUnit(s + 3) - 0.5) * 0.48;
    const cosA = Math.cos(angle);
    const sinA = Math.sin(angle);

    let speed: number;
    let drag: number;
    let life: number;
    let size: number;
    let hueMix: number;
    let spark: boolean;

    if (roll < 0.52) {
      // 高速针状电浆火花（炽白冰青到高能电蓝）
      speed = (220 + seededUnit(s + 7) * 350) * intensity;
      drag = 2.0 + seededUnit(s + 11) * 1.1;
      life = 0.65 + seededUnit(s + 13) * 0.55;
      size = 1.2 + seededUnit(s + 17) * 1.05;
      hueMix = 0.1 + seededUnit(s + 19) * 0.55;
      spark = true;
    } else if (roll < 0.84) {
      // 电蓝/幽紫等离子星屑（呼应黑洞分层色温）
      speed = (95 + seededUnit(s + 7) * 190) * intensity;
      drag = 1.35 + seededUnit(s + 11) * 0.75;
      life = 0.9 + seededUnit(s + 13) * 0.68;
      size = 1.45 + seededUnit(s + 17) * 1.45;
      hueMix = 0.45 + seededUnit(s + 19) * 0.55;
      spark = false;
    } else {
      // 高亮星芒余烬（极亮炽白冰青十字星闪）
      speed = (150 + seededUnit(s + 7) * 230) * intensity;
      drag = 1.65 + seededUnit(s + 11) * 0.8;
      life = 0.75 + seededUnit(s + 13) * 0.62;
      size = 2.2 + seededUnit(s + 17) * 1.05;
      hueMix = seededUnit(s + 19) * 0.36;
      spark = true;
    }

    out.push({
      x,
      y,
      prevX: x,
      prevY: y,
      vx: cosA * speed,
      vy: sinA * speed,
      age: 0,
      life,
      size,
      drag,
      hueMix,
      spark,
    });
  }
  return out;
}

/**
 * 鼠标滑过时沿运动反方向锥面发射 2~4 颗轻盈星尘电浆火花。
 */
export function spawnHorizonTrailParticles(
  x: number,
  y: number,
  dx: number,
  dy: number,
  seedBase = 1,
): HorizonBurstParticle[] {
  const dist = Math.hypot(dx, dy);
  const count = dist > 34 ? 4 : dist > 20 ? 3 : 2;
  const backAngle = dist > 0.5 ? Math.atan2(-dy, -dx) : seededUnit(seedBase) * Math.PI * 2;
  const out: HorizonBurstParticle[] = [];

  for (let i = 0; i < count; i++) {
    const s = seedBase * 73.1 + i * 19.7;
    const angle = backAngle + (seededUnit(s + 3) - 0.5) * 1.7;
    const speed = 45 + seededUnit(s + 7) * 120;
    const hueMix = seededUnit(s + 19) * 0.85;
    out.push({
      x: x + (seededUnit(s + 23) - 0.5) * 5,
      y: y + (seededUnit(s + 29) - 0.5) * 5,
      prevX: x,
      prevY: y,
      vx: Math.cos(angle) * speed,
      vy: Math.sin(angle) * speed,
      age: 0,
      life: 0.36 + seededUnit(s + 13) * 0.36,
      size: 0.85 + seededUnit(s + 17) * 0.9,
      drag: 2.6 + seededUnit(s + 11) * 1.2,
      hueMix,
      spark: i % 2 === 0,
    });
  }
  return out;
}

/**
 * 推进单帧爆炸与火花粒子：执行指数阻尼、温和黑洞向心引力弯曲及视界吞噬清理。
 */
export function stepHorizonBurstParticles(
  particles: ReadonlyArray<HorizonBurstParticle>,
  cx: number,
  cy: number,
  eventRadius: number,
  dtSec: number,
): HorizonBurstParticle[] {
  const alive: HorizonBurstParticle[] = [];
  if (dtSec <= 0) {
    for (let i = 0; i < particles.length; i++) {
      const p = particles[i];
      if (p.age < p.life) alive.push(p);
    }
    return alive;
  }

  const horizonKill = eventRadius * 0.92;
  const pullReach = eventRadius * 6.5;

  for (let i = 0; i < particles.length; i++) {
    const p = particles[i];
    const nextAge = p.age + dtSec;
    if (nextAge >= p.life) continue;

    const dx = cx - p.x;
    const dy = cy - p.y;
    const dist = Math.hypot(dx, dy);
    if (dist < horizonKill) continue;

    const damp = Math.exp(-p.drag * dtSec);
    let vx = p.vx * damp;
    let vy = p.vy * damp;

    // 黑洞引力场温和牵引飞散粒子并施加微量顺时针轨道偏转
    if (dist < pullReach && dist > 1) {
      const nx = dx / dist;
      const ny = dy / dist;
      const pull = (1 - dist / pullReach) * 135;
      vx += (nx * pull - ny * pull * 0.28) * dtSec;
      vy += (ny * pull + nx * pull * 0.28) * dtSec;
    }

    const nextX = p.x + vx * dtSec;
    const nextY = p.y + vy * dtSec;
    if (Math.hypot(cx - nextX, cy - nextY) < horizonKill) continue;

    alive.push({
      ...p,
      prevX: p.x,
      prevY: p.y,
      x: nextX,
      y: nextY,
      vx,
      vy,
      age: nextAge,
    });
  }
  return alive;
}
