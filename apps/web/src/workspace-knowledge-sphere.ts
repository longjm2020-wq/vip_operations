/** 三维单位球面坐标。 */
export type Vec3 = { x: number; y: number; z: number };

/** 球体旋转角度（弧度）。 */
export type SphereAngles = { yaw: number; pitch: number };

/** 透视投影后的二维坐标及深度缩放信息。 */
export type ProjectedPoint = {
  px: number;
  py: number;
  scale: number;
  depth: number;
  z: number;
};

const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));
const PITCH_LIMIT = 1.25;

/** 将索引为 index 的节点通过斐波那契黄金螺旋均匀映射至单位球面。 */
export function fibonacciSpherePoint(index: number, total: number): Vec3 {
  if (total <= 1) return { x: 0, y: 0, z: 1 };
  const yRaw = 1 - ((index + 0.5) * 2) / total;
  const y = yRaw * 0.84;
  const ringR = Math.sqrt(Math.max(0, 1 - y * y));
  const theta = index * GOLDEN_ANGLE + 0.6;
  const x = ringR * Math.cos(theta);
  const z = ringR * Math.sin(theta);
  const len = Math.hypot(x, y, z) || 1;
  return { x: x / len, y: y / len, z: z / len };
}

/** 围绕 Y 轴（yaw）和 X 轴（pitch）旋转三维球面点。 */
export function rotateSpherePoint(
  p: Vec3,
  yaw: number,
  pitch: number,
): Vec3 {
  const cosY = Math.cos(yaw);
  const sinY = Math.sin(yaw);
  const x1 = p.x * cosY + p.z * sinY;
  const z1 = -p.x * sinY + p.z * cosY;

  const cosP = Math.cos(pitch);
  const sinP = Math.sin(pitch);
  const y2 = p.y * cosP - z1 * sinP;
  const z2 = p.y * sinP + z1 * cosP;

  return { x: x1, y: y2, z: z2 };
}

/** 对旋转后的单位球面点进行透视投影，计算二维位置与深度缩放比例。 */
export function projectSpherePoint(
  p: Vec3,
  radius: number,
  cameraDist = 3.2,
): ProjectedPoint {
  const persp = cameraDist / Math.max(0.5, cameraDist - p.z);
  const px = p.x * radius * persp;
  const py = p.y * radius * persp;
  const depth = Math.max(0, Math.min(1, (p.z + 1) / 2));
  const scale = 0.68 + 0.44 * depth;
  return { px, py, scale, depth, z: p.z };
}

/** 计算使指定球面点转至正前方 (0, 0, +1) 所需的目标欧拉角。 */
export function targetAnglesForPoint(p: Vec3): SphereAngles {
  const yaw = Math.atan2(-p.x, p.z);
  const z1 = Math.hypot(p.x, p.z);
  const rawPitch = Math.atan2(p.y, z1);
  const pitch = Math.max(-PITCH_LIMIT, Math.min(PITCH_LIMIT, rawPitch));
  return { yaw, pitch };
}

/** 生成三维球体前/后半球的细密经纬线与赤道 SVG 路径字符串。 */
export function buildSphereWireframePaths(
  yaw: number,
  pitch: number,
  radius: number,
  cameraDist = 3.2,
  dense = true,
): { front: string[]; back: string[]; equator: string } {
  const frontSegments: string[] = [];
  const backSegments: string[] = [];
  const equatorSegments: string[] = [];
  const steps = dense ? 48 : 36;

  const pushCircle = (
    sample: (t: number) => Vec3,
    isEquator = false,
  ) => {
    const projected: ProjectedPoint[] = [];
    for (let i = 0; i <= steps; i++) {
      const t = (i / steps) * Math.PI * 2;
      const rotated = rotateSpherePoint(sample(t), yaw, pitch);
      projected.push(projectSpherePoint(rotated, radius, cameraDist));
    }
    let currentFront = "";
    let currentBack = "";
    let currentEquator = "";

    for (let i = 0; i < steps; i++) {
      const a = projected[i];
      const b = projected[i + 1];
      const zMid = (a.z + b.z) / 2;
      const ax = a.px.toFixed(2);
      const ay = a.py.toFixed(2);
      const bx = b.px.toFixed(2);
      const by = b.py.toFixed(2);

      if (isEquator && zMid >= 0) {
        currentEquator = currentEquator
          ? `${currentEquator}L${bx} ${by}`
          : `M${ax} ${ay}L${bx} ${by}`;
      } else if (isEquator && currentEquator) {
        equatorSegments.push(currentEquator);
        currentEquator = "";
      }

      if (zMid >= 0) {
        if (currentBack) {
          backSegments.push(currentBack);
          currentBack = "";
        }
        currentFront = currentFront
          ? `${currentFront}L${bx} ${by}`
          : `M${ax} ${ay}L${bx} ${by}`;
      } else {
        if (currentFront) {
          frontSegments.push(currentFront);
          currentFront = "";
        }
        currentBack = currentBack
          ? `${currentBack}L${bx} ${by}`
          : `M${ax} ${ay}L${bx} ${by}`;
      }
    }
    if (currentFront) frontSegments.push(currentFront);
    if (currentBack) backSegments.push(currentBack);
    if (isEquator && currentEquator) equatorSegments.push(currentEquator);
  };

  // 纬线：细密模式每 15° 一条（11 条），紧凑模式每 30° 一条（5 条）
  const latitudes = dense
    ? [-75, -60, -45, -30, -15, 0, 15, 30, 45, 60, 75]
    : [-60, -30, 0, 30, 60];
  for (const deg of latitudes) {
    const lat = (deg * Math.PI) / 180;
    const cosLat = Math.cos(lat);
    const sinLat = Math.sin(lat);
    pushCircle(
      (t) => ({
        x: cosLat * Math.cos(t),
        y: sinLat,
        z: cosLat * Math.sin(t),
      }),
      deg === 0,
    );
  }

  // 经线：细密模式每 15° 一条大圆（12 条大圆 / 24 条半经线），紧凑模式每 30° 一条
  const lonStep = dense ? 15 : 30;
  for (let deg = 0; deg < 180; deg += lonStep) {
    const lon = (deg * Math.PI) / 180;
    const cosLon = Math.cos(lon);
    const sinLon = Math.sin(lon);
    pushCircle((t) => {
      const cosT = Math.cos(t);
      const sinT = Math.sin(t);
      return {
        x: cosT * cosLon,
        y: sinT,
        z: cosT * sinLon,
      };
    });
  }

  return {
    front: frontSegments,
    back: backSegments,
    equator: equatorSegments.join(" "),
  };
}

/**
 * 生成绕球体倾斜旋转的外层星轨环（区分前后半球遮挡层次）。
 */
export function buildOrbitalRingPaths(
  yaw: number,
  pitch: number,
  radius: number,
  ringScale = 1.16,
  tiltX = 0.42,
  tiltZ = -0.28,
  cameraDist = 3.2,
): { front: string[]; back: string[] } {
  const front: string[] = [];
  const back: string[] = [];
  const steps = 64;
  const cosX = Math.cos(tiltX);
  const sinX = Math.sin(tiltX);
  const cosZ = Math.cos(tiltZ);
  const sinZ = Math.sin(tiltZ);

  const projected: ProjectedPoint[] = [];
  for (let i = 0; i <= steps; i++) {
    const t = (i / steps) * Math.PI * 2;
    const x0 = Math.cos(t) * ringScale;
    const y0 = 0;
    const z0 = Math.sin(t) * ringScale;
    // 先沿本地 X / Z 轴倾斜星环，再随球体整体欧拉角旋转
    const y1 = y0 * cosX - z0 * sinX;
    const z1 = y0 * sinX + z0 * cosX;
    const x2 = x0 * cosZ - y1 * sinZ;
    const y2 = x0 * sinZ + y1 * cosZ;
    const rotated = rotateSpherePoint({ x: x2, y: y2, z: z1 }, yaw, pitch);
    projected.push(projectSpherePoint(rotated, radius, cameraDist));
  }

  let currentFront = "";
  let currentBack = "";
  for (let i = 0; i < steps; i++) {
    const a = projected[i];
    const b = projected[i + 1];
    const zMid = (a.z + b.z) / 2;
    const ax = a.px.toFixed(2);
    const ay = a.py.toFixed(2);
    const bx = b.px.toFixed(2);
    const by = b.py.toFixed(2);

    if (zMid >= 0) {
      if (currentBack) {
        back.push(currentBack);
        currentBack = "";
      }
      currentFront = currentFront
        ? `${currentFront}L${bx} ${by}`
        : `M${ax} ${ay}L${bx} ${by}`;
    } else {
      if (currentFront) {
        front.push(currentFront);
        currentFront = "";
      }
      currentBack = currentBack
        ? `${currentBack}L${bx} ${by}`
        : `M${ax} ${ay}L${bx} ${by}`;
    }
  }
  if (currentFront) front.push(currentFront);
  if (currentBack) back.push(currentBack);
  return { front, back };
}

/**
 * 计算球面上两点之间贴合球面微微拱起的三维大圆弧线 SVG 路径及指定进度点。
 */
export function buildSphereArcGeometry(
  from: Vec3,
  to: Vec3,
  yaw: number,
  pitch: number,
  radius: number,
  pulseT?: number,
  cameraDist = 3.2,
): {
  path: string;
  zMid: number;
  pulse?: { px: number; py: number; scale: number; depth: number };
} {
  const dot = Math.max(-1, Math.min(1, from.x * to.x + from.y * to.y + from.z * to.z));
  const chord = Math.hypot(to.x - from.x, to.y - from.y, to.z - from.z);
  // 弦越长拱起越舒展，避免穿过球心显得生硬
  const peakLift = 1.035 + Math.min(0.11, chord * 0.055);
  const steps = 18;
  // 若两点几乎相对（对跖点），引入稳定正交扰动轴避免退化
  const nearOpposite = dot < -0.985;
  const fallbackAxis =
    Math.abs(from.y) < 0.8 ? { x: 0, y: 1, z: 0 } : { x: 1, y: 0, z: 0 };

  const sampleAt = (t: number): ProjectedPoint => {
    let x = from.x * (1 - t) + to.x * t;
    let y = from.y * (1 - t) + to.y * t;
    let z = from.z * (1 - t) + to.z * t;
    if (nearOpposite) {
      const bump = Math.sin(t * Math.PI) * 0.35;
      x += fallbackAxis.x * bump;
      y += fallbackAxis.y * bump;
      z += fallbackAxis.z * bump;
    }
    const len = Math.hypot(x, y, z) || 1;
    const lift = 1 + Math.sin(t * Math.PI) * (peakLift - 1);
    const pt = {
      x: (x / len) * lift,
      y: (y / len) * lift,
      z: (z / len) * lift,
    };
    const rotated = rotateSpherePoint(pt, yaw, pitch);
    return projectSpherePoint(rotated, radius, cameraDist);
  };

  let path = "";
  let zSum = 0;
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const p = sampleAt(t);
    zSum += p.z;
    const cmd = i === 0 ? "M" : "L";
    path += `${cmd}${p.px.toFixed(2)} ${p.py.toFixed(2)}`;
  }

  let pulse: { px: number; py: number; scale: number; depth: number } | undefined;
  if (typeof pulseT === "number") {
    const clampedT = ((pulseT % 1) + 1) % 1;
    const p = sampleAt(clampedT);
    pulse = { px: p.px, py: p.py, scale: p.scale, depth: p.depth };
  }

  return { path, zMid: zSum / (steps + 1), pulse };
}

/** 预生成均匀分布于单位球面的静态星尘坐标，增强深空星球体积层次。 */
export function buildSphereStardustPoints(count: number): Vec3[] {
  const pts: Vec3[] = [];
  for (let i = 0; i < count; i++) {
    const y = 1 - ((i + 0.5) * 2) / count;
    const ringR = Math.sqrt(Math.max(0, 1 - y * y));
    const theta = i * GOLDEN_ANGLE * 1.618 + 1.1;
    const x = ringR * Math.cos(theta);
    const z = ringR * Math.sin(theta);
    const len = Math.hypot(x, y, z) || 1;
    pts.push({ x: x / len, y: y / len, z: z / len });
  }
  return pts;
}
