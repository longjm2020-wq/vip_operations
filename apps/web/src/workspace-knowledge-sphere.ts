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

/** 生成三维球体前/后半球的经纬线与赤道 SVG 路径字符串。 */
export function buildSphereWireframePaths(
  yaw: number,
  pitch: number,
  radius: number,
  cameraDist = 3.2,
): { front: string[]; back: string[]; equator: string } {
  const frontSegments: string[] = [];
  const backSegments: string[] = [];
  const equatorSegments: string[] = [];
  const steps = 36;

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

      if (isEquator) {
        if (!currentEquator) currentEquator = `M${ax} ${ay}L${bx} ${by}`;
        else currentEquator += `L${bx} ${by}`;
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

  // 3 条纬线（-40°, 0°, +40°）
  for (const deg of [-40, 0, 40]) {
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

  // 4 条完整大圆经线（0°, 45°, 90°, 135°）
  for (const deg of [0, 45, 90, 135]) {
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
