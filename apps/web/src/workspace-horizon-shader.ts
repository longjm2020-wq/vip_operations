/**
 * 「事件视界」GPU 实时 3D 广义相对论黑洞光线步进渲染器（星际炽蓝电浆美学 v3）。
 * 1. 优先采用 WebGL1 史瓦西零测地线严格球对称步长二阶中点法（Midpoint，72 步）：
 *    - 步长仅依赖球对称半径 r，消除歪斜畸变与切层伪影，球核浑圆如镜、纯黑如墨；
 *    - 仅在精确赤道面穿越 `prevPos.y * pos.y <= 0.0` 时采样丝绸域扭曲吸积盘，零摩尔纹锯齿且性能极佳；
 *    - 宽阔横贯宽屏的炽蓝电浆吸积盘（左迎炽白冰青电蓝，右退深钴星靛幽紫暗尾，优雅绝不断头）；
 *    - 360° 完整圆润、刀锋般锐利的双层光子环 + 解析屏幕空间双极羽化微光喷流；
 *    - 3D 立方体针尖锐利深空星海 + 点击驱动的相对论吸积耀斑（无水波圈）。
 * 2. 在 WebGL 不可用或上下文丢失时自动无缝回退为高品质 Canvas 2D 黑洞渲染器。
 */

import {
  BASE_CAMERA_PITCH_RAD,
  DISK_TILT_RAD,
} from "./workspace-horizon-field.js";

export type HorizonShaderInput = {
  width: number;
  height: number;
  timeSec: number;
  cx: number;
  cy: number;
  eventRadius: number;
  yaw: number;
  pitch: number;
  pointerX: number;
  pointerY: number;
  pointerActive: number;
  /** 最近一次相对论吸积耀斑：[波前 0..1, 强度 0..1+]。 */
  flare0: [number, number];
  /** 次近一次相对论吸积耀斑：[波前 0..1, 强度 0..1+]。 */
  flare1: [number, number];
  reducedMotion: boolean;
};

/**
 * 判断 WebGL 渲染器名称是否属于纯 CPU 软件光栅器，以便自动切换轻量像素预算避免阻塞 UI。
 */
export function isSoftwareWebGLRenderer(
  rendererName: string | null | undefined,
): boolean {
  if (!rendererName) return false;
  return /swiftshader|llvmpipe|softpipe|software|microsoft basic render|mesa offscreen/i.test(
    rendererName,
  );
}

const HORIZON_VERTEX_SHADER = `
attribute vec2 a_pos;
varying vec2 v_uv;
void main() {
  v_uv = vec2(a_pos.x * 0.5 + 0.5, 0.5 - a_pos.y * 0.5);
  gl_Position = vec4(a_pos, 0.0, 1.0);
}
`;

const HORIZON_FRAGMENT_SHADER = `
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif

varying vec2 v_uv;

uniform vec2 u_res;
uniform vec2 u_center;
uniform float u_eventRadius;
uniform float u_time;
uniform float u_yaw;
uniform float u_pitch;
uniform vec3 u_pointer;
uniform vec2 u_flare0;
uniform vec2 u_flare1;

const float PI = 3.14159265359;
const float DISK_TILT = -0.22;
const float DISK_INNER = 1.72;
const float DISK_OUTER = 11.8;

float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

float hash31(vec3 p) {
  p = fract(p * vec3(443.897, 441.423, 437.195));
  p += dot(p, p.yzx + 19.19);
  return fract((p.x + p.y) * p.z);
}

float noise2(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float a = hash21(i);
  float b = hash21(i + vec2(1.0, 0.0));
  float c = hash21(i + vec2(0.0, 1.0));
  float d = hash21(i + vec2(1.0, 1.0));
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}

float fbm2(vec2 p) {
  float v = 0.0;
  float a = 0.5;
  mat2 rot = mat2(0.80, -0.60, 0.60, 0.80);
  for (int i = 0; i < 4; i++) {
    v += a * noise2(p);
    p = rot * p * 2.02 + vec2(11.3, 7.1);
    a *= 0.5;
  }
  return v;
}

float fbm2Fast(vec2 p) {
  float v = 0.0;
  float a = 0.55;
  mat2 rot = mat2(0.80, -0.60, 0.60, 0.80);
  for (int i = 0; i < 3; i++) {
    v += a * noise2(p);
    p = rot * p * 2.06 + vec2(5.7, 9.2);
    a *= 0.45;
  }
  return v;
}

// 评估单次点击耀斑在径向 r 处的能量包络
float flareAt(float r, vec2 flare) {
  if (flare.y <= 0.002) return 0.0;
  float fR = mix(DISK_INNER, DISK_OUTER * 0.78, flare.x);
  float band = 0.65 + flare.x * 1.1;
  float d = (r - fR) / band;
  return exp(-d * d) * flare.y;
}

// IMAX 级丝绸流体吸积盘（无缝 Domain-Warped 涡旋 + 低频柔和流丝，彻底零摩尔纹锯齿）
vec4 sampleAccretionDisk(vec3 p, vec3 rayDir, float t) {
  float r = length(p.xz);
  if (r <= DISK_INNER || r >= DISK_OUTER) return vec4(0.0);

  float u = (r - DISK_INNER) / (DISK_OUTER - DISK_INNER);
  float innerFade = smoothstep(0.0, 0.06, u);
  // 宽阔优雅的指数外缘衰减，让左右两翼横贯全屏并丝滑消融进深空
  float outerFade = pow(max(0.0, 1.0 - smoothstep(0.10, 1.0, u)), 1.95) * exp(-max(0.0, r - 4.2) * 0.11);
  float radialEnv = innerFade * outerFade;
  if (radialEnv <= 0.001) return vec4(0.0);

  // 严格通过 cos/sin 映射到无接缝的 2D 坐标，按开普勒角速度差分旋拧
  float omega = 1.45 / (r * sqrt(r) + 0.48);
  float twist = 6.8 / (r + 0.48) + 0.32 * r - t * (0.18 + omega * 0.24);
  float ct = cos(twist);
  float st = sin(twist);
  vec2 unitXZ = p.xz / max(r, 0.001);
  vec2 rotXZ = vec2(ct * unitXZ.x - st * unitXZ.y, st * unitXZ.x + ct * unitXZ.y);

  // 结合光线入射角做抗锯齿柔化（grazing angle 更柔和以杜绝薄拱边缘硬像素）
  float graze = clamp(abs(rayDir.y) * 3.8 + 0.28, 0.28, 1.0);

  // 双层无缝 Domain-Warped 涡旋云丝（无高频条纹，呈现丝绸般熔融电浆流动感）
  float nBroad = fbm2(rotXZ * (1.28 + 0.26 * r) + vec2(r * 0.28 - t * 0.08, t * 0.05));
  float nFine = fbm2(rotXZ * (2.4 + 0.28 * r) + vec2(nBroad * 1.45, r * 0.42 - t * 0.12));

  // 低频柔滑同心流光带（彻底移除 26/48 等高频摩尔纹来源）
  float flowWave = 0.5 + 0.5 * sin(r * 4.8 - t * 0.65 + nBroad * 5.2);
  float silkRibbons = mix(flowWave, nFine, 0.56);
  silkRibbons = pow(clamp(silkRibbons, 0.0, 1.0), 1.42);
  float softArms = smoothstep(0.16, 0.88, nBroad * 0.62 + nFine * 0.44);

  float density = radialEnv * (0.16 + 1.38 * silkRibbons * (0.44 + 0.84 * softArms));

  // 内缘 ISCO 炽热压缩环带（平滑柔边）
  float hotEdge = exp(-pow((r - DISK_INNER - 0.16) / 0.30, 2.0)) * (0.62 + 0.48 * nFine);
  density += hotEdge * innerFade * 0.62;

  // 相对论多普勒聚束（适度柔化对比度，保证右侧电蓝/星靛/幽紫旋臂完整延续绝不断头）
  vec3 velDir = normalize(vec3(p.z, 0.0, -p.x));
  float doppler = dot(velDir, -rayDir);
  float beaming = pow(clamp(1.0 + 0.36 * doppler, 0.56, 1.46), 1.38);

  // 点击相对论吸积耀斑
  float flare = flareAt(r, u_flare0) + flareAt(r, u_flare1);

  // 「星际炽蓝电浆」精密色阶
  vec3 colVoid = vec3(0.03, 0.04, 0.16);
  vec3 colPurple = vec3(0.20, 0.14, 0.52);
  vec3 colCobalt = vec3(0.10, 0.34, 0.82);
  vec3 colElectric = vec3(0.20, 0.64, 1.0);
  vec3 colCyan = vec3(0.52, 0.93, 1.0);
  vec3 colWhite = vec3(0.96, 0.99, 1.0);

  float energy = clamp(
    silkRibbons * 0.72 + hotEdge * 0.58 + (1.0 - u) * 0.38 + max(0.0, doppler) * 0.24 + flare * 0.58,
    0.0,
    1.42
  );
  vec3 color = mix(colVoid, colCobalt, smoothstep(0.06, 0.34, energy));
  color = mix(color, colElectric, smoothstep(0.30, 0.62, energy));
  color = mix(color, colCyan, smoothstep(0.56, 0.90, energy));
  color = mix(color, colWhite, smoothstep(0.90, 1.30, energy));

  // 右侧退行与外缘带入幽邃星靛紫罗兰，冷暖层次高雅恢弘
  float recede = clamp(-doppler, 0.0, 1.0);
  color = mix(color, colPurple, recede * 0.52 * smoothstep(0.06, 0.62, u));

  // 叠加耀斑炽白冰青过载能量
  color += vec3(0.48, 0.90, 1.0) * flare * 1.12 * (0.4 + 0.6 * silkRibbons);

  float edgeSoft = mix(0.82, 1.0, graze);
  float intensity = density * (0.34 + 0.94 * beaming + flare * 0.86) * edgeSoft;
  float alpha = clamp(density * (0.76 + flare * 0.24) * edgeSoft, 0.0, 0.92);
  return vec4(color * intensity, alpha);
}

// 精密 3D 立方体方向单元恒星场（针尖级锐利微星，零极坐标拉伸）
vec3 starLayer(vec3 d, float scale, float threshold, float brightness, float t) {
  vec3 p = d * scale;
  vec3 id = floor(p);
  vec3 f = fract(p) - 0.5;
  float r = hash31(id);
  if (r < threshold) return vec3(0.0);
  vec3 jitter = vec3(
    hash31(id + 13.1),
    hash31(id + 27.7),
    hash31(id + 41.3)
  ) - 0.5;
  float dist = length(f - jitter * 0.55);
  float core = smoothstep(0.11, 0.015, dist);
  float tw = 0.78 + 0.22 * sin(t * 1.45 + r * 95.0);
  float mag = pow(smoothstep(threshold, 1.0, r), 1.45);
  vec3 sCol = mix(vec3(0.62, 0.82, 1.0), vec3(0.95, 0.98, 1.0), fract(r * 19.7));
  return sCol * core * core * mag * tw * brightness;
}

// 采样被真实测地线偏折后的深邃宇宙背景
vec3 sampleDeepSpace(vec3 d, float t) {
  vec3 n = normalize(d);

  vec3 base = mix(vec3(0.004, 0.009, 0.022), vec3(0.013, 0.030, 0.070), exp(-abs(n.y + 0.04) * 3.0));

  // 克制的斜向深青星云尘带
  float band = exp(-pow(n.y + 0.16 * n.x - 0.03, 2.0) * 14.0);
  float nebCoord = atan(n.z, n.x) / (2.0 * PI) + 0.5;
  float neb = fbm2Fast(vec2(nebCoord * 6.5 + 2.1, n.y * 5.0 - 0.6));
  base += vec3(0.015, 0.042, 0.10) * band * pow(neb, 1.8) * 0.7;

  vec3 stars = vec3(0.0);
  stars += starLayer(n, 38.0, 0.955, 0.90, t);
  stars += starLayer(n, 74.0, 0.962, 0.62, t);
  stars += starLayer(n, 132.0, 0.970, 0.38, t);
  return base + stars;
}

// ACES Filmic 色调映射
vec3 acesToneMap(vec3 x) {
  const float a = 2.51;
  const float b = 0.03;
  const float c = 2.43;
  const float d = 0.59;
  const float e = 0.14;
  return clamp((x * (a * x + b)) / (x * (c * x + d) + e), 0.0, 1.0);
}

void main() {
  vec2 px = v_uv * u_res;
  vec2 rel = px - u_center;

  // 鼠标广域平滑次级弱引力透镜（仅径向微曲，绝无水波圈与拧转）
  if (u_pointer.z > 0.01) {
    vec2 dp = px - u_pointer.xy;
    float pd = length(dp);
    float reach = 340.0;
    if (pd < reach && pd > 0.5) {
      float f = 1.0 - pd / reach;
      float smoothF = f * f * (3.0 - 2.0 * f);
      rel += (dp / pd) * (smoothF * 10.0 * u_pointer.z);
    }
  }

  // 与前景 2D 一致的盘面倾角旋转
  float ct = cos(-DISK_TILT);
  float st = sin(-DISK_TILT);
  vec2 tilted = vec2(rel.x * ct - rel.y * st, rel.x * st + rel.y * ct);

  // 长焦电影相机 camDist = 13.5：球核浑圆庄严，双拱冠优雅舒展
  float camDist = 13.5;
  float shadowScale = 2.598 / sqrt(max(1.0, camDist * camDist - 6.75));
  vec2 uv = vec2(tilted.x, -tilted.y) / max(u_eventRadius, 16.0);
  vec2 lensPlane = uv * shadowScale;

  float cp = cos(u_pitch);
  float sp = sin(u_pitch);
  float cy = cos(u_yaw);
  float sy = sin(u_yaw);
  vec3 ro = vec3(camDist * cp * sy, camDist * sp, camDist * cp * cy);
  vec3 forward = normalize(-ro);
  vec3 right = normalize(cross(forward, vec3(0.0, 1.0, 0.0)));
  vec3 up = cross(right, forward);
  vec3 rd = normalize(forward + right * lensPlane.x + up * lensPlane.y);

  // 史瓦西零测地线：严格球对称步长 + 二阶中点法（绝不依赖 abs(pos.y)，彻底根治畸变）
  vec3 pos = ro;
  vec3 dir = rd;
  vec3 accum = vec3(0.0);
  float trans = 1.0;
  float minR = 100.0;
  bool captured = false;

  float totalFlare = u_flare0.y + u_flare1.y;

  vec3 hVec = cross(pos, dir);
  float h2 = dot(hVec, hVec);

  for (int i = 0; i < 96; i++) {
    float r2 = dot(pos, pos);
    float r = sqrt(r2);
    minR = min(minR, r);

    if (r < 1.02) {
      captured = true;
      break;
    }
    if (r > 24.0 && dot(pos, dir) > 0.0) {
      break;
    }

    // 严格球对称步长：保障黑洞阴影绝对浑圆对称，且所有弯曲光线在 96 步内自然逃逸绝无截断
    float dt = clamp(r * 0.095, 0.048, 0.95);

    vec3 prevPos = pos;

    // 二阶中点法（Midpoint）测地线积分（中心引力场 h2 严格守恒，省去循环内重复叉乘）
    float invR = 1.0 / max(0.001, r);
    float invR2 = invR * invR;
    float invR5a = invR2 * invR2 * invR;
    vec3 accA = -1.5 * h2 * pos * invR5a;
    vec3 midPos = pos + dir * (0.5 * dt);
    vec3 midDir = normalize(dir + accA * (0.5 * dt));
    float mr2 = dot(midPos, midPos);
    float invMr = 1.0 / max(0.001, sqrt(mr2));
    float invMr2 = invMr * invMr;
    float invR5b = invMr2 * invMr2 * invMr;
    vec3 accB = -1.5 * h2 * midPos * invR5b;

    dir = normalize(dir + accB * dt);
    pos += midDir * dt;

    // 仅在精确穿越赤道面（y = 0）时采样丝绸吸积盘（零切层、极速且锐利）
    if (prevPos.y * pos.y <= 0.0) {
      float denom = prevPos.y - pos.y;
      float frac = abs(denom) > 0.00001 ? clamp(prevPos.y / denom, 0.0, 1.0) : 0.5;
      vec3 hit = mix(prevPos, pos, frac);
      vec4 disk = sampleAccretionDisk(hit, dir, u_time);
      accum += trans * disk.rgb;
      trans *= 1.0 - disk.a * 0.72;
      if (trans < 0.03) break;
    }
  }

  // 若光线未被吞噬，叠加经真实测地线偏折的深空星海（吞噬光线自然保留前盘已积分的前景亮带）
  if (!captured) {
    accum += trans * sampleDeepSpace(dir, u_time);
  }

  // 360° 完整圆润、刀锋般锐利的双层炽白冰青光子环（用平滑掩码取代硬分支截断锯齿）
  float ringMask = smoothstep(1.03, 1.38, minR);
  float ringDist = abs(minR - 1.52);
  float knifeRing = exp(-ringDist * ringDist * 880.0);
  float softRing = exp(-ringDist * ringDist * 96.0);
  float outerHalo = smoothstep(1.48, 1.56, minR) * exp(-pow(max(0.0, minR - 1.52) / 0.92, 2.0));

  float ringAsym = 0.82 + 0.30 * clamp(-uv.x, -0.75, 1.0);
  float photonBoost = 1.0 + totalFlare * 0.78;

  accum += vec3(0.96, 0.99, 1.0) * knifeRing * 2.05 * ringMask * ringAsym * photonBoost;
  accum += vec3(0.32, 0.82, 1.0) * softRing * 0.66 * ringMask * ringAsym * photonBoost;
  accum += vec3(0.06, 0.22, 0.56) * outerHalo * 0.28 * (1.0 + totalFlare * 0.45);

  // 解析屏幕空间相对论双极微光喷流（零步进开销、丝滑羽化抗锯齿）
  float absUy = abs(uv.y);
  if (absUy > 0.92 && absUy < 4.6) {
    float coneW = 0.08 + (absUy - 0.92) * 0.062;
    float radialJet = exp(-pow(abs(uv.x) / coneW, 2.0) * 2.1);
    float axialJet = smoothstep(0.92, 1.55, absUy) * exp(-(absUy - 1.3) * 0.92);
    float flowJet = 0.68 + 0.32 * sin(absUy * 4.2 - u_time * 1.65);
    accum += vec3(0.26, 0.74, 1.0) * radialJet * axialJet * flowJet * 0.28 * (1.0 + totalFlare * 0.65);
  }

  // 鼠标周围极克制的冷银深空微辉（球核内保持纯黑深渊）
  if (u_pointer.z > 0.01 && !captured) {
    float pd = length(px - u_pointer.xy);
    float pGlow = exp(-pow(pd / 180.0, 2.0)) * 0.06 * u_pointer.z;
    accum += vec3(0.20, 0.50, 0.94) * pGlow;
  }

  // ACES 色调映射 + 顶部/边缘深空暗角保护（保证工作台标题和浮卡极佳可读性）
  vec3 mapped = acesToneMap(accum * 1.15);
  mapped = pow(max(mapped, vec3(0.0)), vec3(0.97));

  float topSafe = 1.0 - 0.30 * smoothstep(0.24, 0.0, v_uv.y);
  vec2 edgeVec = (v_uv - 0.5) * vec2(1.12, 1.16);
  float vignette = 1.0 - 0.26 * smoothstep(0.50, 1.08, length(edgeVec));
  mapped *= topSafe * vignette;

  gl_FragColor = vec4(mapped, 1.0);
}
`;

function compileShader(
  gl: WebGLRenderingContext,
  type: number,
  source: string,
): WebGLShader | null {
  const shader = gl.createShader(type);
  if (!shader) return null;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    gl.deleteShader(shader);
    return null;
  }
  return shader;
}

/**
 * 「事件视界」GPU 实时 3D 黑洞渲染器（带无 WebGL 高品质 2D 回退）。
 */
export class WorkspaceHorizonRenderer {
  private readonly canvas: HTMLCanvasElement;
  private readonly onReadyChange: (ready: boolean) => void;
  private gl: WebGLRenderingContext | null = null;
  private program: WebGLProgram | null = null;
  private buffer: WebGLBuffer | null = null;
  private ctx2d: CanvasRenderingContext2D | null = null;
  private webglAvailable = false;
  private softwareRenderer = false;
  private disposed = false;

  private uRes: WebGLUniformLocation | null = null;
  private uCenter: WebGLUniformLocation | null = null;
  private uEventRadius: WebGLUniformLocation | null = null;
  private uTime: WebGLUniformLocation | null = null;
  private uYaw: WebGLUniformLocation | null = null;
  private uPitch: WebGLUniformLocation | null = null;
  private uPointer: WebGLUniformLocation | null = null;
  private uFlare0: WebGLUniformLocation | null = null;
  private uFlare1: WebGLUniformLocation | null = null;

  private readonly onContextLost = (event: Event) => {
    event.preventDefault();
    this.webglAvailable = false;
    this.gl = null;
    this.program = null;
    if (!this.ctx2d) {
      this.ctx2d = this.canvas.getContext("2d");
    }
  };

  private readonly onContextRestored = () => {
    if (this.disposed) return;
    this.initWebGL();
  };

  constructor(
    canvas: HTMLCanvasElement,
    onReadyChange: (ready: boolean) => void,
  ) {
    this.canvas = canvas;
    this.onReadyChange = onReadyChange;

    this.canvas.addEventListener("webglcontextlost", this.onContextLost);
    this.canvas.addEventListener(
      "webglcontextrestored",
      this.onContextRestored,
    );

    if (!this.initWebGL()) {
      this.ctx2d = this.canvas.getContext("2d");
    }
    this.onReadyChange(true);
  }

  private initWebGL(): boolean {
    const attrs: WebGLContextAttributes = {
      alpha: true,
      antialias: false,
      depth: false,
      stencil: false,
      premultipliedAlpha: true,
      preserveDrawingBuffer: true,
      powerPreference: "high-performance",
    };
    const gl =
      this.canvas.getContext("webgl", attrs) ||
      (this.canvas.getContext(
        "experimental-webgl",
        attrs,
      ) as WebGLRenderingContext | null);

    if (!gl) return false;

    const vs = compileShader(gl, gl.VERTEX_SHADER, HORIZON_VERTEX_SHADER);
    const fs = compileShader(gl, gl.FRAGMENT_SHADER, HORIZON_FRAGMENT_SHADER);
    if (!vs || !fs) {
      if (vs) gl.deleteShader(vs);
      if (fs) gl.deleteShader(fs);
      return false;
    }

    const prog = gl.createProgram();
    if (!prog) {
      gl.deleteShader(vs);
      gl.deleteShader(fs);
      return false;
    }
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    gl.deleteShader(vs);
    gl.deleteShader(fs);

    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      gl.deleteProgram(prog);
      return false;
    }

    const buf = gl.createBuffer();
    if (!buf) {
      gl.deleteProgram(prog);
      return false;
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]),
      gl.STATIC_DRAW,
    );
    const loc = gl.getAttribLocation(prog, "a_pos");
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);

    this.gl = gl;
    this.program = prog;
    this.buffer = buf;
    this.uRes = gl.getUniformLocation(prog, "u_res");
    this.uCenter = gl.getUniformLocation(prog, "u_center");
    this.uEventRadius = gl.getUniformLocation(prog, "u_eventRadius");
    this.uTime = gl.getUniformLocation(prog, "u_time");
    this.uYaw = gl.getUniformLocation(prog, "u_yaw");
    this.uPitch = gl.getUniformLocation(prog, "u_pitch");
    this.uPointer = gl.getUniformLocation(prog, "u_pointer");
    this.uFlare0 = gl.getUniformLocation(prog, "u_flare0");
    this.uFlare1 = gl.getUniformLocation(prog, "u_flare1");
    this.webglAvailable = true;
    try {
      const dbgExt = gl.getExtension("WEBGL_debug_renderer_info");
      const name = dbgExt
        ? String(gl.getParameter(dbgExt.UNMASKED_RENDERER_WEBGL) ?? "")
        : String(gl.getParameter(gl.RENDERER) ?? "");
      this.softwareRenderer = isSoftwareWebGLRenderer(name);
    } catch {
      this.softwareRenderer = false;
    }
    return true;
  }

  public isWebGL(): boolean {
    return this.webglAvailable && Boolean(this.gl && this.program);
  }

  public isSoftwareRenderer(): boolean {
    return this.softwareRenderer;
  }

  public render(input: HorizonShaderInput): void {
    if (this.disposed || input.width <= 0 || input.height <= 0) return;

    if (this.gl && this.program && this.webglAvailable) {
      const gl = this.gl;
      gl.viewport(0, 0, this.canvas.width, this.canvas.height);
      gl.useProgram(this.program);
      gl.uniform2f(this.uRes, input.width, input.height);
      gl.uniform2f(this.uCenter, input.cx, input.cy);
      gl.uniform1f(this.uEventRadius, input.eventRadius);
      gl.uniform1f(this.uTime, input.reducedMotion ? 12.0 : input.timeSec);
      gl.uniform1f(this.uYaw, input.reducedMotion ? 0 : input.yaw);
      gl.uniform1f(
        this.uPitch,
        input.reducedMotion ? BASE_CAMERA_PITCH_RAD : input.pitch,
      );
      gl.uniform3f(
        this.uPointer,
        input.pointerX,
        input.pointerY,
        input.reducedMotion ? 0 : input.pointerActive,
      );
      gl.uniform2f(
        this.uFlare0,
        input.flare0[0],
        input.reducedMotion ? 0 : input.flare0[1],
      );
      gl.uniform2f(
        this.uFlare1,
        input.flare1[0],
        input.reducedMotion ? 0 : input.flare1[1],
      );
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      return;
    }

    this.renderFallback2D(input);
  }

  /**
   * 无 WebGL 环境下的高品质 Canvas 2D 黑洞回退渲染（与 WebGL 同源坐标与星际炽蓝电浆色阶）。
   */
  private renderFallback2D(input: HorizonShaderInput): void {
    const ctx = this.ctx2d;
    if (!ctx) return;
    const { width, height, cx, cy, eventRadius } = input;
    const t = input.reducedMotion ? 12.0 : input.timeSec;
    const dpr = this.canvas.width / Math.max(1, width);
    const flareEnergy = input.reducedMotion
      ? 0
      : Math.min(1.2, input.flare0[1] + input.flare1[1]);

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const sky = ctx.createRadialGradient(
      cx,
      cy,
      eventRadius * 0.8,
      cx,
      cy,
      Math.max(width, height) * 0.8,
    );
    sky.addColorStop(0, "#0b1e42");
    sky.addColorStop(0.28, "#051026");
    sky.addColorStop(0.68, "#030714");
    sky.addColorStop(1, "#02040a");
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, width, height);

    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(DISK_TILT_RAD);

    ctx.globalCompositeOperation = "lighter";
    const jetH = eventRadius * 4.4;
    for (const dir of [-1, 1]) {
      const jet = ctx.createLinearGradient(0, dir * eventRadius, 0, dir * jetH);
      jet.addColorStop(
        0,
        `rgba(98, 212, 255, ${(0.18 + flareEnergy * 0.14).toFixed(3)})`,
      );
      jet.addColorStop(0.35, "rgba(48, 128, 245, 0.07)");
      jet.addColorStop(1, "rgba(18, 42, 110, 0)");
      ctx.fillStyle = jet;
      ctx.beginPath();
      ctx.moveTo(-eventRadius * 0.14, dir * eventRadius * 0.96);
      ctx.lineTo(-eventRadius * 0.42, dir * jetH);
      ctx.lineTo(eventRadius * 0.42, dir * jetH);
      ctx.lineTo(eventRadius * 0.14, dir * eventRadius * 0.96);
      ctx.closePath();
      ctx.fill();
    }

    for (let i = 0; i < 6; i++) {
      const k = i / 5;
      const archR = eventRadius * (1.14 + k * 0.42);
      const grad = ctx.createLinearGradient(-archR, 0, archR, 0);
      grad.addColorStop(
        0,
        `rgba(182, 240, 255, ${(0.34 * (1 - k * 0.6) + flareEnergy * 0.15).toFixed(3)})`,
      );
      grad.addColorStop(
        0.5,
        `rgba(74, 154, 255, ${(0.26 * (1 - k * 0.55)).toFixed(3)})`,
      );
      grad.addColorStop(
        1,
        `rgba(76, 62, 178, ${(0.2 * (1 - k * 0.62)).toFixed(3)})`,
      );
      ctx.strokeStyle = grad;
      ctx.lineWidth = (4.0 - k * 2.2) * (eventRadius / 78);
      ctx.beginPath();
      ctx.ellipse(
        0,
        -eventRadius * 0.03,
        archR * 1.04,
        archR * 0.94,
        0,
        Math.PI * 1.04,
        Math.PI * 1.96,
      );
      ctx.stroke();

      ctx.beginPath();
      ctx.ellipse(
        0,
        eventRadius * 0.03,
        archR * 1.01,
        archR * 0.78,
        0,
        Math.PI * 0.1,
        Math.PI * 0.9,
      );
      ctx.stroke();
    }

    const ratio = Math.max(
      0.16,
      Math.min(0.42, 0.28 * (input.pitch / BASE_CAMERA_PITCH_RAD)),
    );
    const layers = 16;
    for (let i = 0; i < layers; i++) {
      const f = i / (layers - 1);
      const rx = eventRadius * (1.42 + f * 4.1);
      const ry = rx * ratio;
      const diskGrad = ctx.createLinearGradient(-rx, 0, rx, 0);
      diskGrad.addColorStop(
        0,
        `rgba(220, 248, 255, ${(0.48 * (1 - f * 0.74) + flareEnergy * 0.16).toFixed(3)})`,
      );
      diskGrad.addColorStop(
        0.3,
        `rgba(74, 198, 255, ${(0.4 * (1 - f * 0.68)).toFixed(3)})`,
      );
      diskGrad.addColorStop(
        0.65,
        `rgba(42, 118, 240, ${(0.32 * (1 - f * 0.66)).toFixed(3)})`,
      );
      diskGrad.addColorStop(
        1,
        `rgba(66, 48, 168, ${(0.24 * (1 - f * 0.68)).toFixed(3)})`,
      );
      ctx.strokeStyle = diskGrad;
      ctx.lineWidth = (7.4 - f * 4.2) * (eventRadius / 78);
      ctx.beginPath();
      ctx.ellipse(
        0,
        Math.sin(t * 0.36 + i * 0.7) * 1.4,
        rx,
        ry,
        0,
        0,
        Math.PI * 2,
      );
      ctx.stroke();
    }

    ctx.globalCompositeOperation = "source-over";
    ctx.fillStyle = "#010205";
    ctx.beginPath();
    ctx.arc(0, 0, eventRadius * 0.99, 0, Math.PI * 2);
    ctx.fill();

    ctx.globalCompositeOperation = "lighter";
    const ringHalo = ctx.createRadialGradient(
      0,
      0,
      eventRadius * 0.97,
      0,
      0,
      eventRadius * 1.42,
    );
    ringHalo.addColorStop(
      0,
      `rgba(235, 250, 255, ${(0.78 + flareEnergy * 0.22).toFixed(3)})`,
    );
    ringHalo.addColorStop(0.12, "rgba(86, 212, 255, 0.44)");
    ringHalo.addColorStop(0.42, "rgba(38, 112, 232, 0.14)");
    ringHalo.addColorStop(1, "rgba(10, 24, 64, 0)");
    ctx.fillStyle = ringHalo;
    ctx.beginPath();
    ctx.arc(0, 0, eventRadius * 1.42, 0, Math.PI * 2);
    ctx.fill();

    ctx.strokeStyle = `rgba(242, 252, 255, ${(0.92 + flareEnergy * 0.08).toFixed(3)})`;
    ctx.lineWidth = 1.9;
    ctx.beginPath();
    ctx.arc(0, 0, eventRadius * 1.0, 0, Math.PI * 2);
    ctx.stroke();

    for (let i = 0; i < 6; i++) {
      const f = i / 5;
      const rx = eventRadius * (1.38 + f * 2.5);
      const ry = rx * ratio;
      const frontGrad = ctx.createLinearGradient(-rx, 0, rx, 0);
      frontGrad.addColorStop(
        0,
        `rgba(240, 252, 255, ${(0.56 * (1 - f * 0.56)).toFixed(3)})`,
      );
      frontGrad.addColorStop(
        0.45,
        `rgba(68, 192, 255, ${(0.42 * (1 - f * 0.56)).toFixed(3)})`,
      );
      frontGrad.addColorStop(
        1,
        `rgba(58, 76, 198, ${(0.24 * (1 - f * 0.62)).toFixed(3)})`,
      );
      ctx.strokeStyle = frontGrad;
      ctx.lineWidth = (4.0 - f * 2.0) * (eventRadius / 78);
      ctx.beginPath();
      ctx.ellipse(0, 0, rx, ry, 0, Math.PI * 0.04, Math.PI * 0.96);
      ctx.stroke();
    }

    ctx.restore();
    ctx.globalCompositeOperation = "source-over";
  }

  public dispose(): void {
    this.disposed = true;
    this.canvas.removeEventListener("webglcontextlost", this.onContextLost);
    this.canvas.removeEventListener(
      "webglcontextrestored",
      this.onContextRestored,
    );
    if (this.gl) {
      if (this.buffer) this.gl.deleteBuffer(this.buffer);
      if (this.program) this.gl.deleteProgram(this.program);
      this.buffer = null;
      this.program = null;
      this.gl = null;
    }
    this.ctx2d = null;
  }
}
