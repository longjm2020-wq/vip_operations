import { useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import {
  AimOutlined,
  ApartmentOutlined,
  CaretRightOutlined,
  ClusterOutlined,
  GlobalOutlined,
  MinusOutlined,
  PauseOutlined,
  PlusOutlined,
  TagOutlined,
} from "@ant-design/icons";
import { Button, Select } from "antd";
import {
  computeEdgeControlPoint,
  computeKnowledgeGraph3D,
  EMPLOYEE_NODE_HEX,
  SPHERE_RADIUS_3D,
  type GraphNode3D,
  type KnowledgeGraphEmployeeInput,
  type KnowledgeGraphLinkInput,
  type KnowledgeGraphMode,
  type KnowledgeGraphNoteInput,
} from "./workspace-knowledge-layouts";
import type { Vec3 } from "./workspace-knowledge-sphere";

export interface WorkspaceKnowledgeWebGLProps {
  notes: KnowledgeGraphNoteInput[];
  links: KnowledgeGraphLinkInput[];
  employees: KnowledgeGraphEmployeeInput[];
  mode: KnowledgeGraphMode;
  onModeChange: (mode: KnowledgeGraphMode) => void;
  selectedNoteId?: string;
  onSelectNote: (id: string) => void;
  hideLocator?: boolean;
  locateNodeId?: string;
  onLocateNodeChange?: (id?: string) => void;
  onFallback?: () => void;
}

const MODE_OPTIONS: {
  value: KnowledgeGraphMode;
  label: string;
  icon: typeof GlobalOutlined;
}[] = [
  { value: "sphere", label: "经纬球体", icon: GlobalOutlined },
  { value: "nebula", label: "科幻星云", icon: ApartmentOutlined },
  { value: "cluster", label: "分类星团", icon: ClusterOutlined },
];

const EDGE_SEGMENTS = 24;
const PARTICLES_PER_EDGE = 3;

/** 确定性哈希，用于生成不闪烁、每次加载一致的有机星云微尘。 */
function seededRand(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 1. 生成柔和星核光晕贴图（极平滑高斯衰减，彻底消除硬边缘）。 */
function createSoftOrbTexture(): THREE.CanvasTexture {
  const size = 128;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d")!;
  const half = size / 2;
  const grad = ctx.createRadialGradient(half, half, 0, half, half, half);
  grad.addColorStop(0.0, "rgba(255, 255, 255, 1.0)");
  grad.addColorStop(0.12, "rgba(255, 255, 255, 0.82)");
  grad.addColorStop(0.32, "rgba(255, 255, 255, 0.30)");
  grad.addColorStop(0.62, "rgba(255, 255, 255, 0.06)");
  grad.addColorStop(1.0, "rgba(255, 255, 255, 0.0)");
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);
  const tex = new THREE.CanvasTexture(canvas);
  tex.needsUpdate = true;
  return tex;
}

/** 2. 生成恒星十字柔光星芒贴图（用于节点核心与 AI 员工能量核，灵动通透无硬棱角）。 */
function createStarFlareTexture(): THREE.CanvasTexture {
  const size = 256;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d")!;
  const half = size / 2;

  // 中心柔和光球
  const core = ctx.createRadialGradient(half, half, 0, half, half, half * 0.62);
  core.addColorStop(0.0, "rgba(255, 255, 255, 1.0)");
  core.addColorStop(0.14, "rgba(255, 255, 255, 0.72)");
  core.addColorStop(0.38, "rgba(255, 255, 255, 0.16)");
  core.addColorStop(1.0, "rgba(255, 255, 255, 0.0)");
  ctx.fillStyle = core;
  ctx.fillRect(0, 0, size, size);

  // 水平与垂直纤细渐隐星芒
  const drawSpike = (angle: number, length: number, thickness: number, alpha: number) => {
    ctx.save();
    ctx.translate(half, half);
    ctx.rotate(angle);
    const g = ctx.createLinearGradient(-length, 0, length, 0);
    g.addColorStop(0.0, "rgba(255, 255, 255, 0)");
    g.addColorStop(0.42, `rgba(255, 255, 255, ${alpha * 0.35})`);
    g.addColorStop(0.5, `rgba(255, 255, 255, ${alpha})`);
    g.addColorStop(0.58, `rgba(255, 255, 255, ${alpha * 0.35})`);
    g.addColorStop(1.0, "rgba(255, 255, 255, 0)");
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.ellipse(0, 0, length, thickness, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  };

  drawSpike(0, half * 0.92, 2.2, 0.75);
  drawSpike(Math.PI / 2, half * 0.92, 2.2, 0.75);
  drawSpike(Math.PI / 4, half * 0.48, 1.5, 0.35);
  drawSpike(-Math.PI / 4, half * 0.48, 1.5, 0.35);

  const tex = new THREE.CanvasTexture(canvas);
  tex.needsUpdate = true;
  return tex;
}

/** 3. 生成有机云雾/烟雾团贴图（多团偏移叠画 + 极柔羽化，彻底替代硬圆圈与硬块）。 */
function createNebulaSmokeTexture(): THREE.CanvasTexture {
  const size = 256;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d")!;
  const rng = seededRand(20261206);
  const half = size / 2;

  ctx.clearRect(0, 0, size, size);
  for (let i = 0; i < 18; i++) {
    const ang = rng() * Math.PI * 2;
    const dist = rng() * half * 0.34;
    const cx = half + Math.cos(ang) * dist;
    const cy = half + Math.sin(ang) * dist;
    const r = half * (0.34 + rng() * 0.32);
    const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, r);
    const peak = 0.08 + rng() * 0.08;
    g.addColorStop(0.0, `rgba(255, 255, 255, ${peak})`);
    g.addColorStop(0.48, `rgba(255, 255, 255, ${peak * 0.36})`);
    g.addColorStop(1.0, "rgba(255, 255, 255, 0)");
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fill();
  }

  // 外缘软遮罩，确保贴图四角绝对为 0，绝无方框接缝
  ctx.globalCompositeOperation = "destination-in";
  const mask = ctx.createRadialGradient(half, half, half * 0.12, half, half, half);
  mask.addColorStop(0.0, "rgba(255,255,255,1)");
  mask.addColorStop(0.65, "rgba(255,255,255,0.65)");
  mask.addColorStop(1.0, "rgba(255,255,255,0)");
  ctx.fillStyle = mask;
  ctx.fillRect(0, 0, size, size);

  const tex = new THREE.CanvasTexture(canvas);
  tex.needsUpdate = true;
  return tex;
}

/** GLSL 程序化流动星云体积雾着色器（FBM 分形噪声，在星团与深空中形成缓缓翻涌的宇宙烟雾）。 */
function createNebulaCloudMaterial(
  colorHex: string,
  secondaryHex: string,
  seed: number,
): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
    uniforms: {
      uTime: { value: 0 },
      uOpacity: { value: 0 },
      uSeed: { value: seed },
      uColorA: { value: new THREE.Color(colorHex) },
      uColorB: { value: new THREE.Color(secondaryHex) },
    },
    vertexShader: `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform float uTime;
      uniform float uOpacity;
      uniform float uSeed;
      uniform vec3 uColorA;
      uniform vec3 uColorB;
      varying vec2 vUv;

      float hash(vec2 p) {
        return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
      }
      float noise(vec2 p) {
        vec2 i = floor(p);
        vec2 f = fract(p);
        vec2 u = f * f * (3.0 - 2.0 * f);
        return mix(
          mix(hash(i + vec2(0.0, 0.0)), hash(i + vec2(1.0, 0.0)), u.x),
          mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x),
          u.y
        );
      }
      float fbm(vec2 p) {
        float v = 0.0;
        float a = 0.5;
        mat2 rot = mat2(0.80, 0.60, -0.60, 0.80);
        for (int i = 0; i < 4; i++) {
          v += a * noise(p);
          p = rot * p * 2.04 + vec2(1.7, 9.2);
          a *= 0.5;
        }
        return v;
      }

      void main() {
        vec2 centered = (vUv - 0.5) * 2.0;
        float dist = length(centered);
        if (dist > 1.0) discard;

        // 柔和径向羽化，绝不产生硬圆形边缘
        float radial = pow(clamp(1.0 - dist, 0.0, 1.0), 1.9);
        vec2 q = centered * 2.3 + vec2(uSeed * 3.1, uSeed * 1.7);
        float drift = uTime * 0.065;
        float n1 = fbm(q + vec2(drift, -drift * 0.7));
        float n2 = fbm(q * 1.65 + vec2(n1 * 1.4 - drift * 0.5, n1 * 1.1 + drift * 0.4));
        float cloud = smoothstep(0.24, 0.86, n2) * radial;

        // 中心微暖/微亮丝绸雾感，外围消散于深空
        vec3 col = mix(uColorB, uColorA, clamp(n1 * 1.15, 0.0, 1.0));
        float alpha = cloud * uOpacity;
        if (alpha < 0.002) discard;
        gl_FragColor = vec4(col, alpha);
      }
    `,
  });
}

/** 构造球体舞台：内部流动星云大气雾球 + 若隐若现全息细密经纬光丝 + 柔光赤道雾环。 */
function buildAtmosphereSphereGroup(
  radius: number,
  smokeTex: THREE.Texture,
): THREE.Group {
  const group = new THREE.Group();

  // 1. 内部体积雾球（Fresnel 柔光大气壳 + 球面微弱流光噪点）
  const atmoGeo = new THREE.SphereGeometry(radius * 0.992, 64, 48);
  const atmoMat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.FrontSide,
    uniforms: {
      uTime: { value: 0 },
      uOpacity: { value: 1.0 },
      uDeepColor: { value: new THREE.Color("#090d17") },
      uNebulaColor: { value: new THREE.Color("#2a3d66") },
      uRimColor: { value: new THREE.Color("#6e8fc2") },
    },
    vertexShader: `
      varying vec3 vNormalView;
      varying vec3 vViewPos;
      varying vec3 vLocalPos;
      void main() {
        vLocalPos = normalize(position);
        vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
        vNormalView = normalize(normalMatrix * normal);
        vViewPos = -mvPos.xyz;
        gl_Position = projectionMatrix * mvPos;
      }
    `,
    fragmentShader: `
      uniform float uTime;
      uniform float uOpacity;
      uniform vec3 uDeepColor;
      uniform vec3 uNebulaColor;
      uniform vec3 uRimColor;
      varying vec3 vNormalView;
      varying vec3 vViewPos;
      varying vec3 vLocalPos;

      float wave(vec3 p) {
        return sin(p.x * 3.8 + uTime * 0.28) * cos(p.y * 3.2 - uTime * 0.22) * sin(p.z * 3.5 + uTime * 0.18);
      }

      void main() {
        vec3 N = normalize(vNormalView);
        vec3 V = normalize(vViewPos);
        float ndotv = clamp(dot(N, V), 0.0, 1.0);
        float fresnel = pow(1.0 - ndotv, 2.6);
        float swirl = 0.5 + 0.5 * wave(vLocalPos + vec3(wave(vLocalPos * 1.9) * 0.25));
        vec3 inner = mix(uDeepColor, uNebulaColor, swirl * 0.2);
        vec3 col = mix(inner, uRimColor, fresnel * 0.56);
        float alpha = (0.12 + swirl * 0.045 + fresnel * 0.28) * uOpacity;
        gl_FragColor = vec4(col, alpha);
      }
    `,
  });
  const atmoMesh = new THREE.Mesh(atmoGeo, atmoMat);
  atmoMesh.name = "sphere-atmo";
  group.add(atmoMesh);

  // 2. 疏朗克制 30° 经纬光丝（6 条经线 + 5 条纬线，清晰勾勒球体轮廓但不与关系线打架）
  const wirePoints: number[] = [];
  const stepRad = Math.PI / 6; // 30° 疏朗优雅间距
  for (let i = -2; i <= 2; i++) {
    if (i === 0) continue;
    const lat = i * stepRad;
    const r = Math.cos(lat) * radius;
    const y = Math.sin(lat) * radius;
    for (let s = 0; s < 64; s++) {
      const a0 = (s / 64) * Math.PI * 2;
      const a1 = ((s + 1) / 64) * Math.PI * 2;
      wirePoints.push(
        Math.cos(a0) * r,
        y,
        Math.sin(a0) * r,
        Math.cos(a1) * r,
        y,
        Math.sin(a1) * r,
      );
    }
  }
  for (let m = 0; m < 6; m++) {
    const lon = m * stepRad;
    const cosL = Math.cos(lon);
    const sinL = Math.sin(lon);
    for (let s = 0; s < 64; s++) {
      const a0 = (s / 64) * Math.PI * 2;
      const a1 = ((s + 1) / 64) * Math.PI * 2;
      wirePoints.push(
        Math.cos(a0) * cosL * radius,
        Math.sin(a0) * radius,
        Math.cos(a0) * sinL * radius,
        Math.cos(a1) * cosL * radius,
        Math.sin(a1) * radius,
        Math.cos(a1) * sinL * radius,
      );
    }
  }
  const wireGeo = new THREE.BufferGeometry();
  wireGeo.setAttribute(
    "position",
    new THREE.Float32BufferAttribute(wirePoints, 3),
  );
  const wireMat = new THREE.LineBasicMaterial({
    color: new THREE.Color("#869fc9"),
    transparent: true,
    opacity: 0.055,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  const wireLines = new THREE.LineSegments(wireGeo, wireMat);
  wireLines.name = "sphere-wire";
  group.add(wireLines);

  // 3. 赤道粒子星环（用密集发光微粒子代替生硬实线环）
  const eqCount = 180;
  const eqPos = new Float32Array(eqCount * 3);
  const rng = seededRand(88123);
  for (let i = 0; i < eqCount; i++) {
    const a = (i / eqCount) * Math.PI * 2;
    const jitterR = radius * (1.01 + (rng() - 0.5) * 0.045);
    const jitterY = (rng() - 0.5) * 5.5;
    eqPos[i * 3] = Math.cos(a) * jitterR;
    eqPos[i * 3 + 1] = jitterY;
    eqPos[i * 3 + 2] = Math.sin(a) * jitterR;
  }
  const eqGeo = new THREE.BufferGeometry();
  eqGeo.setAttribute("position", new THREE.BufferAttribute(eqPos, 3));
  const eqMat = new THREE.PointsMaterial({
    size: 6.2,
    map: smokeTex,
    color: new THREE.Color("#88b7cc"),
    transparent: true,
    opacity: 0.28,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  const eqParticles = new THREE.Points(eqGeo, eqMat);
  eqParticles.name = "sphere-equator-dust";
  group.add(eqParticles);

  // 4. 球心内部沉静灰蓝云雾内核（增强三维通透纵深）
  const coreCloudMat = new THREE.SpriteMaterial({
    map: smokeTex,
    color: new THREE.Color("#293c63"),
    transparent: true,
    opacity: 0.16,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  const coreCloud = new THREE.Sprite(coreCloudMat);
  coreCloud.scale.set(radius * 2.1, radius * 2.1, 1);
  coreCloud.name = "sphere-core-smoke";
  group.add(coreCloud);

  return group;
}

/** 构造深空双层星云粒子宇宙：900 颗细密远景星尘 + 180 团柔和星云烟雾气团粒子。 */
function buildCosmicParticleField(
  orbTex: THREE.Texture,
  smokeTex: THREE.Texture,
): { stars: THREE.Points; mist: THREE.Points } {
  const rng = seededRand(992026);
  const palette = [
    new THREE.Color("#8ea7d1"),
    new THREE.Color("#7ba8ba"),
    new THREE.Color("#9aa9c4"),
    new THREE.Color("#bcc9de"),
    new THREE.Color("#6b7f9e"),
  ];

  // 1. 远景璀璨微星尘（900 颗）
  const starCount = 900;
  const starPos = new Float32Array(starCount * 3);
  const starCol = new Float32Array(starCount * 3);
  for (let i = 0; i < starCount; i++) {
    const u = rng() * 2 - 1;
    const theta = rng() * Math.PI * 2;
    const s = Math.sqrt(Math.max(0, 1 - u * u));
    const r = 175 + rng() * 440;
    starPos[i * 3] = Math.cos(theta) * s * r;
    starPos[i * 3 + 1] = u * r * 0.85;
    starPos[i * 3 + 2] = Math.sin(theta) * s * r;
    const c = palette[i % palette.length];
    const br = 0.45 + rng() * 0.55;
    starCol[i * 3] = c.r * br;
    starCol[i * 3 + 1] = c.g * br;
    starCol[i * 3 + 2] = c.b * br;
  }
  const starGeo = new THREE.BufferGeometry();
  starGeo.setAttribute("position", new THREE.BufferAttribute(starPos, 3));
  starGeo.setAttribute("color", new THREE.BufferAttribute(starCol, 3));
  const starMat = new THREE.PointsMaterial({
    size: 3.8,
    map: orbTex,
    vertexColors: true,
    transparent: true,
    opacity: 0.42,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    sizeAttenuation: true,
  });

  // 2. 体积感深空冷雾气团粒子（纯冷靛炭灰单色系，沉静高级零杂色）
  const mistCount = 150;
  const mistPos = new Float32Array(mistCount * 3);
  const mistCol = new Float32Array(mistCount * 3);
  const mistPalette = [
    new THREE.Color("#1f3052"),
    new THREE.Color("#1c3747"),
    new THREE.Color("#25314d"),
    new THREE.Color("#17233b"),
  ];
  for (let i = 0; i < mistCount; i++) {
    const angle = rng() * Math.PI * 2;
    const r = 60 + rng() * 260;
    mistPos[i * 3] = Math.cos(angle) * r;
    mistPos[i * 3 + 1] = (rng() - 0.5) * 240;
    mistPos[i * 3 + 2] = Math.sin(angle) * r - 40;
    const c = mistPalette[i % mistPalette.length];
    mistCol[i * 3] = c.r;
    mistCol[i * 3 + 1] = c.g;
    mistCol[i * 3 + 2] = c.b;
  }
  const mistGeo = new THREE.BufferGeometry();
  mistGeo.setAttribute("position", new THREE.BufferAttribute(mistPos, 3));
  mistGeo.setAttribute("color", new THREE.BufferAttribute(mistCol, 3));
  const mistMat = new THREE.PointsMaterial({
    size: 136,
    map: smokeTex,
    vertexColors: true,
    transparent: true,
    opacity: 0.14,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    sizeAttenuation: true,
  });

  return {
    stars: new THREE.Points(starGeo, starMat),
    mist: new THREE.Points(mistGeo, mistMat),
  };
}

/** 按容器宽高比自适应计算各模式最佳观赏相机位置，确保窄屏与宽屏均舒展不贴边。 */
function defaultCameraForMode(
  mode: KnowledgeGraphMode,
  aspect = 1.35,
): THREE.Vector3 {
  const narrowBoost = aspect < 1.15 ? 1.15 / Math.max(0.68, aspect) : 1;
  if (mode === "cluster") {
    return new THREE.Vector3(0, -42, 545 * narrowBoost);
  }
  if (mode === "nebula") {
    return new THREE.Vector3(128 * narrowBoost, 74, 425 * narrowBoost);
  }
  return new THREE.Vector3(106 * narrowBoost, 72, 368 * narrowBoost);
}

function truncateLabel(label: string, maxLen = 11): string {
  const chars = Array.from(label);
  return chars.length > maxLen
    ? chars.slice(0, maxLen - 1).join("") + "…"
    : label;
}

export default function WorkspaceKnowledgeWebGL({
  notes,
  links,
  employees,
  mode,
  onModeChange,
  selectedNoteId,
  onSelectNote,
  hideLocator = false,
  locateNodeId,
  onLocateNodeChange,
  onFallback,
}: WorkspaceKnowledgeWebGLProps) {
  const graph = useMemo(
    () => computeKnowledgeGraph3D(notes, links, employees),
    [notes, links, employees],
  );

  const stageRef = useRef<HTMLDivElement>(null);
  const canvasHostRef = useRef<HTMLDivElement>(null);
  const labelRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const clusterLabelRefs = useRef<Map<string, HTMLDivElement>>(new Map());

  const reducedMotion = useMemo(
    () =>
      typeof window !== "undefined" && window.matchMedia
        ? window.matchMedia("(prefers-reduced-motion: reduce)").matches
        : false,
    [],
  );
  const [autoRotate, setAutoRotate] = useState(() => !reducedMotion);
  const [pinnedId, setPinnedId] = useState<string | undefined>(undefined);
  const [hoverId, setHoverId] = useState<string | undefined>(undefined);
  const [focusCategory, setFocusCategory] = useState<string | undefined>(
    undefined,
  );
  const [showAllLinks, setShowAllLinks] = useState(false);
  const [showAllGrants, setShowAllGrants] = useState(false);

  const modeRef = useRef<KnowledgeGraphMode>(mode);
  const reducedMotionRef = useRef(reducedMotion);
  reducedMotionRef.current = reducedMotion;
  const autoRotateRef = useRef(autoRotate);
  autoRotateRef.current = autoRotate;
  const pinnedRef = useRef<string | undefined>(pinnedId);
  pinnedRef.current = pinnedId;
  const hoverRef = useRef<string | undefined>(hoverId);
  hoverRef.current = hoverId;
  const focusCategoryRef = useRef<string | undefined>(focusCategory);
  focusCategoryRef.current = focusCategory;
  const showAllLinksRef = useRef(showAllLinks);
  showAllLinksRef.current = showAllLinks;
  const showAllGrantsRef = useRef(showAllGrants);
  showAllGrantsRef.current = showAllGrants;
  const selectedNoteRef = useRef<string | undefined>(selectedNoteId);
  selectedNoteRef.current = selectedNoteId;
  const onSelectNoteRef = useRef(onSelectNote);
  onSelectNoteRef.current = onSelectNote;
  const onLocateChangeRef = useRef(onLocateNodeChange);
  onLocateChangeRef.current = onLocateNodeChange;

  const flyTargetRef = useRef<{
    camPos: THREE.Vector3;
    lookAt: THREE.Vector3;
  } | null>(null);
  const controlsRef = useRef<OrbitControls | null>(null);
  const cameraRef = useRef<THREE.PerspectiveCamera | null>(null);
  const currentPosRef = useRef<Map<string, THREE.Vector3>>(new Map());

  const selectedNode =
    graph.nodeMap.get(pinnedId ?? "") ??
    graph.nodeMap.get(selectedNoteId ?? "");
  const hoveredNode = graph.nodeMap.get(hoverId ?? "");

  const locatorOptions = useMemo(
    () =>
      graph.nodes.map((n) => ({
        value: n.id,
        label:
          n.kind === "employee"
            ? `员工 · ${n.label}`
            : `笔记 · [${n.category}] ${n.label}`,
      })),
    [graph.nodes],
  );

  const currentAspect = () => {
    const host = canvasHostRef.current;
    if (!host || !host.clientHeight) return 1.35;
    return host.clientWidth / host.clientHeight;
  };

  const flyToNode = (id?: string, nextMode = modeRef.current) => {
    if (!id) {
      flyTargetRef.current = {
        camPos: defaultCameraForMode(nextMode, currentAspect()),
        lookAt: new THREE.Vector3(0, 0, 0),
      };
      return;
    }
    const node = graph.nodeMap.get(id);
    if (!node) return;
    const p = node.positions[nextMode];
    const target = new THREE.Vector3(p.x, p.y, p.z);
    const dir =
      target.lengthSq() > 1
        ? target.clone().normalize()
        : new THREE.Vector3(0, 0, 1);
    const distance = nextMode === "cluster" ? 185 : 176;
    const camPos =
      nextMode === "cluster"
        ? new THREE.Vector3(target.x, target.y - 32, target.z + distance)
        : target.clone().addScaledVector(dir, distance);
    flyTargetRef.current = { camPos, lookAt: target };
  };

  useEffect(() => {
    modeRef.current = mode;
    setFocusCategory(undefined);
    flyToNode(pinnedRef.current, mode);
    if (mode === "cluster") {
      setAutoRotate(false);
    }
  }, [mode]);

  const lastExternalLocate = useRef<string | undefined>(locateNodeId);
  useEffect(() => {
    if (lastExternalLocate.current === locateNodeId) return;
    lastExternalLocate.current = locateNodeId;
    setPinnedId(locateNodeId);
    setFocusCategory(undefined);
    flyToNode(locateNodeId, modeRef.current);
  }, [locateNodeId, graph]);

  // ==================== Three.js 烟雾星云 + GPU 柔光粒子渲染引擎 ====================
  useEffect(() => {
    const host = canvasHostRef.current;
    if (!host || graph.nodes.length === 0) return;

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({
        antialias: true,
        alpha: true,
        powerPreference: "high-performance",
      });
    } catch {
      onFallback?.();
      return;
    }

    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setClearColor(0x000000, 0);
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.18;
    host.innerHTML = "";
    host.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    const width = host.clientWidth || 720;
    const height = host.clientHeight || 460;
    renderer.setSize(width, height, false);

    const camera = new THREE.PerspectiveCamera(42, width / height, 1, 2400);
    camera.position.copy(defaultCameraForMode(modeRef.current, width / height));
    cameraRef.current = camera;

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.065;
    controls.rotateSpeed = 0.7;
    controls.zoomSpeed = 0.92;
    controls.minDistance = 115;
    controls.maxDistance = 960;
    controls.enablePan = true;
    controls.autoRotateSpeed = 0.55;
    controlsRef.current = controls;

    // 程序化柔光贴图（彻底告别硬边界与硬线条）
    const orbTex = createSoftOrbTexture();
    const flareTex = createStarFlareTexture();
    const smokeTex = createNebulaSmokeTexture();

    // 1. 深空双层宇宙粒子场（远景微星尘 + 体积柔雾云团）
    const { stars, mist } = buildCosmicParticleField(orbTex, smokeTex);
    scene.add(stars);
    scene.add(mist);

    // 2. 科幻星云中央流动体积雾层（统一冷深蓝银单色系，彻底移除杂色紫/橙）
    const nebulaBackdropGroup = new THREE.Group();
    const nebulaBackdropSpecs = [
      { pos: [0, 12, -55], size: 460, cA: "#354d7a", cB: "#151f36", seed: 1.2 },
      { pos: [-75, -24, -20], size: 380, cA: "#2b4563", cB: "#111b2e", seed: 4.7 },
      { pos: [82, 20, -30], size: 370, cA: "#2b5263", cB: "#101f2b", seed: 8.3 },
    ] as const;
    const nebulaBackdropMats: THREE.ShaderMaterial[] = [];
    for (const spec of nebulaBackdropSpecs) {
      const mat = createNebulaCloudMaterial(spec.cA, spec.cB, spec.seed);
      const plane = new THREE.Mesh(
        new THREE.PlaneGeometry(spec.size, spec.size),
        mat,
      );
      plane.position.set(spec.pos[0], spec.pos[1], spec.pos[2]);
      nebulaBackdropGroup.add(plane);
      nebulaBackdropMats.push(mat);
    }
    scene.add(nebulaBackdropGroup);

    // 3. 经纬球体舞台（流动大气球壳 + 极纤细全息经纬线 + 赤道星尘粒子环）
    const sphereGroup = buildAtmosphereSphereGroup(SPHERE_RADIUS_3D, smokeTex);
    scene.add(sphereGroup);

    // 4. 分类星团有机烟雾气团 + 环绕星云微尘（彻底取代硬圆圈与硬线框！）
    const clusterGroup = new THREE.Group();
    const clusterVisuals: {
      category: string;
      cloudMat: THREE.ShaderMaterial;
      cloudMesh: THREE.Mesh;
      dustPoints: THREE.Points;
      dustMat: THREE.PointsMaterial;
    }[] = [];

    const rngCluster = seededRand(512026);
    graph.clusters.forEach((c, cIdx) => {
      const baseColor = new THREE.Color(c.color);
      const darkerColor = baseColor.clone().multiplyScalar(0.38);

      // FBM 流动有机星云雾团（尺寸为星团半径 2.9 倍并做极柔径向羽化，毫无硬边界）
      const cloudMat = createNebulaCloudMaterial(
        c.color,
        `#${darkerColor.getHexString()}`,
        cIdx * 2.7 + 1.5,
      );
      const cloudPlane = new THREE.Mesh(
        new THREE.PlaneGeometry(c.radius * 3.05, c.radius * 3.05),
        cloudMat,
      );
      cloudPlane.position.set(c.center.x, c.center.y, c.center.z - 8);
      clusterGroup.add(cloudPlane);

      // 环绕该分类星团的 85 颗彩色星云粒子（呈螺旋星雾散开，自然勾勒出星团疆域）
      const dustCount = 85;
      const dPos = new Float32Array(dustCount * 3);
      for (let i = 0; i < dustCount; i++) {
        const ang = (i / dustCount) * Math.PI * 2 + rngCluster() * 0.4;
        // 高斯偏向星团外缘形成柔和光晕环带，而非生硬单线圆
        const radialMix = 0.35 + Math.pow(rngCluster(), 0.58) * 0.78;
        const r = c.radius * radialMix;
        dPos[i * 3] = Math.cos(ang) * r;
        dPos[i * 3 + 1] = Math.sin(ang) * r;
        dPos[i * 3 + 2] = (rngCluster() - 0.5) * 18;
      }
      const dustGeo = new THREE.BufferGeometry();
      dustGeo.setAttribute("position", new THREE.BufferAttribute(dPos, 3));
      const dustMat = new THREE.PointsMaterial({
        size: 10.5,
        map: orbTex,
        color: baseColor,
        transparent: true,
        opacity: 0,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        sizeAttenuation: true,
      });
      const dustPoints = new THREE.Points(dustGeo, dustMat);
      dustPoints.position.set(c.center.x, c.center.y, c.center.z - 4);
      clusterGroup.add(dustPoints);

      clusterVisuals.push({
        category: c.category,
        cloudMat,
        cloudMesh: cloudPlane,
        dustPoints,
        dustMat,
      });
    });
    scene.add(clusterGroup);

    // 5. 柔光恒星/能量核节点（彻底移除硬棱角八面体与铁丝圆环，改用多层星芒 + 星雾 + 伴星粒子）
    const nodeGroup = new THREE.Group();
    const hitMeshes: THREE.Object3D[] = [];
    const nodeObjects = new Map<
      string,
      {
        node: GraphNode3D;
        group: THREE.Group;
        coreSprite: THREE.Sprite;
        coreMat: THREE.SpriteMaterial;
        haloSprite: THREE.Sprite;
        haloMat: THREE.SpriteMaterial;
        smokeSprite: THREE.Sprite;
        smokeMat: THREE.SpriteMaterial;
        orbitDust: THREE.Points;
        orbitDustMat: THREE.PointsMaterial;
        current: THREE.Vector3;
        phase: number;
      }
    >();

    const rngNode = seededRand(778899);
    graph.nodes.forEach((node, idx) => {
      const initP = node.positions[modeRef.current];
      const prevP = currentPosRef.current.get(node.id);
      const cur = prevP
        ? prevP.clone()
        : new THREE.Vector3(initP.x, initP.y, initP.z);

      const group = new THREE.Group();
      group.position.copy(cur);

      const baseColor = new THREE.Color(node.color);
      const isEmp = node.kind === "employee";

      // 透明大点击命中球（仅用于射线检测）
      const hitMesh = new THREE.Mesh(
        new THREE.SphereGeometry(14, 10, 10),
        new THREE.MeshBasicMaterial({ visible: false }),
      );
      hitMesh.userData = { nodeId: node.id };
      group.add(hitMesh);
      hitMeshes.push(hitMesh);

      // 层 A：外围极柔冷雾光晕（克制尺寸与透明度，杜绝发白灯泡过曝）
      const smokeMat = new THREE.SpriteMaterial({
        map: smokeTex,
        color: baseColor,
        transparent: true,
        opacity: isEmp ? 0.18 : 0.14,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      });
      const smokeSprite = new THREE.Sprite(smokeMat);
      const smokeScale = isEmp ? 36 : 28;
      smokeSprite.scale.set(smokeScale, smokeScale, 1);
      group.add(smokeSprite);

      // 层 B：中层精密柔光晕
      const haloMat = new THREE.SpriteMaterial({
        map: orbTex,
        color: baseColor,
        transparent: true,
        opacity: isEmp ? 0.44 : 0.36,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      });
      const haloSprite = new THREE.Sprite(haloMat);
      const haloScale = isEmp ? 19 : 14;
      haloSprite.scale.set(haloScale, haloScale, 1);
      group.add(haloSprite);

      // 层 C：精密星核亮芯（柔和星芒，克制不刺眼）
      const coreMat = new THREE.SpriteMaterial({
        map: isEmp ? flareTex : orbTex,
        color: baseColor.clone().lerp(new THREE.Color("#e8f0ff"), isEmp ? 0.35 : 0.28),
        transparent: true,
        opacity: 0.9,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      });
      const coreSprite = new THREE.Sprite(coreMat);
      const coreScale = isEmp ? 17 : 8.5;
      coreSprite.scale.set(coreScale, coreScale, 1);
      group.add(coreSprite);

      // 层 D：环绕节点缓慢公转的微尘伴星粒子（员工 14 颗形成星尘光晕环，笔记 5 颗轻盈微尘）
      const orbCount = isEmp ? 14 : 5;
      const orbPos = new Float32Array(orbCount * 3);
      for (let k = 0; k < orbCount; k++) {
        const a = (k / orbCount) * Math.PI * 2 + rngNode() * 0.5;
        const r = isEmp ? 9.5 + rngNode() * 4.5 : 7 + rngNode() * 3.5;
        orbPos[k * 3] = Math.cos(a) * r;
        orbPos[k * 3 + 1] = (rngNode() - 0.5) * (isEmp ? 6 : 5);
        orbPos[k * 3 + 2] = Math.sin(a) * r;
      }
      const orbGeo = new THREE.BufferGeometry();
      orbGeo.setAttribute("position", new THREE.BufferAttribute(orbPos, 3));
      const orbitDustMat = new THREE.PointsMaterial({
        size: isEmp ? 4.4 : 3.4,
        map: orbTex,
        color: baseColor.clone().lerp(new THREE.Color("#ffffff"), 0.3),
        transparent: true,
        opacity: isEmp ? 0.65 : 0.42,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      });
      const orbitDust = new THREE.Points(orbGeo, orbitDustMat);
      orbitDust.rotation.set(rngNode() * 0.8, 0, rngNode() * 0.8);
      group.add(orbitDust);

      nodeGroup.add(group);
      nodeObjects.set(node.id, {
        node,
        group,
        coreSprite,
        coreMat,
        haloSprite,
        haloMat,
        smokeSprite,
        smokeMat,
        orbitDust,
        orbitDustMat,
        current: cur,
        phase: idx * 0.85,
      });
    });
    scene.add(nodeGroup);

    // 6. 渐隐能量丝带连线（两端平滑渐变消隐、极低基础透明度，绝不显“铁丝硬线”）
    const edgeGroup = new THREE.Group();
    const edgeObjects: {
      sourceId: string;
      targetId: string;
      grant: boolean;
      line: THREE.Line;
      positions: Float32Array;
      colors: Float32Array;
      mat: THREE.LineBasicMaterial;
      phaseOffset: number;
      baseColor: THREE.Color;
      particleJitter: Float32Array;
    }[] = [];

    const rngEdge = seededRand(445566);
    graph.edges.forEach((edge, idx) => {
      const vertCount = EDGE_SEGMENTS + 1;
      const positions = new Float32Array(vertCount * 3);
      const colors = new Float32Array(vertCount * 3);
      const geo = new THREE.BufferGeometry();
      geo.setAttribute("position", new THREE.BufferAttribute(positions, 3));
      geo.setAttribute("color", new THREE.BufferAttribute(colors, 3));

      const sourceNode = graph.nodeMap.get(edge.sourceId);
      const baseColor = edge.grant
        ? new THREE.Color(EMPLOYEE_NODE_HEX)
        : new THREE.Color(sourceNode?.color || "#8298ff");

      // 两端平滑渐隐曲线色（sin(pi*t) 柔化），使连线像丝绸光丝而非硬直杆
      for (let s = 0; s < vertCount; s++) {
        const t = s / EDGE_SEGMENTS;
        const fade = Math.pow(Math.sin(t * Math.PI), 0.75);
        const c = baseColor.clone().multiplyScalar(0.28 + fade * 0.72);
        colors[s * 3] = c.r;
        colors[s * 3 + 1] = c.g;
        colors[s * 3 + 2] = c.b;
      }

      const mat = new THREE.LineBasicMaterial({
        vertexColors: true,
        transparent: true,
        opacity: 0,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      });
      const line = new THREE.Line(geo, mat);
      edgeGroup.add(line);

      // 每条边上的每个粒子分配轻微空间扩散偏移，让连线呈现出真正的“流动星尘带”质感
      const particleJitter = new Float32Array(PARTICLES_PER_EDGE * 3);
      for (let k = 0; k < PARTICLES_PER_EDGE; k++) {
        particleJitter[k * 3] = (rngEdge() - 0.5) * 4.2;
        particleJitter[k * 3 + 1] = (rngEdge() - 0.5) * 4.2;
        particleJitter[k * 3 + 2] = (rngEdge() - 0.5) * 4.2;
      }

      edgeObjects.push({
        sourceId: edge.sourceId,
        targetId: edge.targetId,
        grant: edge.grant,
        line,
        positions,
        colors,
        mat,
        phaseOffset: (idx * 0.213) % 1,
        baseColor,
        particleJitter,
      });
    });
    scene.add(edgeGroup);

    // 7. 密集星河能量粒子流（每条连线 7 颗发光粒子沿贝塞尔弧线飘散穿梭）
    const totalParticles = Math.max(1, edgeObjects.length * PARTICLES_PER_EDGE);
    const particlePositions = new Float32Array(totalParticles * 3);
    const particleColors = new Float32Array(totalParticles * 3);
    const particleGeo = new THREE.BufferGeometry();
    particleGeo.setAttribute(
      "position",
      new THREE.BufferAttribute(particlePositions, 3),
    );
    particleGeo.setAttribute(
      "color",
      new THREE.BufferAttribute(particleColors, 3),
    );
    const particleMat = new THREE.PointsMaterial({
      size: 5.4,
      map: orbTex,
      vertexColors: true,
      transparent: true,
      opacity: 0.76,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      sizeAttenuation: true,
    });
    const particlePoints = new THREE.Points(particleGeo, particleMat);
    scene.add(particlePoints);

    // 8. 鼠标射线检测 + 点击区分拖拽
    const raycaster = new THREE.Raycaster();
    const pointer = new THREE.Vector2(-10, -10);
    let pointerDownPos: { x: number; y: number } | null = null;

    const updatePointer = (event: PointerEvent) => {
      const rect = renderer.domElement.getBoundingClientRect();
      pointer.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
      pointer.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;
    };

    const pickNode = (): string | undefined => {
      raycaster.setFromCamera(pointer, camera);
      const hits = raycaster.intersectObjects(hitMeshes, false);
      return hits[0]?.object.userData?.nodeId as string | undefined;
    };

    const onPointerDown = (event: PointerEvent) => {
      flyTargetRef.current = null;
      pointerDownPos = { x: event.clientX, y: event.clientY };
      updatePointer(event);
    };

    const onPointerMove = (event: PointerEvent) => {
      updatePointer(event);
      if (pointerDownPos) return;
      const hitId = pickNode();
      renderer.domElement.style.cursor = hitId ? "pointer" : "grab";
      if (hoverRef.current !== hitId) {
        setHoverId(hitId);
      }
    };

    const onPointerLeave = () => {
      pointerDownPos = null;
      if (hoverRef.current !== undefined) setHoverId(undefined);
    };

    const onPointerUp = (event: PointerEvent) => {
      if (!pointerDownPos) return;
      const moved = Math.hypot(
        event.clientX - pointerDownPos.x,
        event.clientY - pointerDownPos.y,
      );
      pointerDownPos = null;
      if (moved > 6) return;
      updatePointer(event);
      const hitId = pickNode();
      if (!hitId) {
        if (pinnedRef.current) {
          setPinnedId(undefined);
          onLocateChangeRef.current?.(undefined);
        }
        return;
      }
      const clicked = graph.nodeMap.get(hitId);
      if (!clicked) return;
      if (clicked.kind === "employee") {
        const nextPin = pinnedRef.current === hitId ? undefined : hitId;
        setPinnedId(nextPin);
        onLocateChangeRef.current?.(nextPin);
        flyToNode(nextPin, modeRef.current);
      } else {
        setPinnedId(undefined);
        onLocateChangeRef.current?.(undefined);
        onSelectNoteRef.current(clicked.id);
      }
    };

    const domEl = renderer.domElement;
    domEl.addEventListener("pointerdown", onPointerDown);
    domEl.addEventListener("pointermove", onPointerMove);
    domEl.addEventListener("pointerleave", onPointerLeave);
    domEl.addEventListener("pointerup", onPointerUp);

    const resize = () => {
      const w = host.clientWidth || 720;
      const h = host.clientHeight || 460;
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h, false);
    };
    const resizeObserver = new ResizeObserver(resize);
    resizeObserver.observe(host);

    // ==================== 60fps 烟雾星云与三模丝滑形变主循环 ====================
    let rafId = 0;
    let lastTime = performance.now();
    let elapsed = 0;
    let sphereOpacity = modeRef.current === "sphere" ? 1 : 0;
    let nebulaOpacity = modeRef.current === "nebula" ? 1 : 0;
    let clusterOpacity = modeRef.current === "cluster" ? 1 : 0;
    const projVec = new THREE.Vector3();
    const tmpColor = new THREE.Color();

    const animate = (now: number) => {
      rafId = requestAnimationFrame(animate);
      if (document.hidden) {
        lastTime = now;
        return;
      }
      const dt = Math.min(0.05, Math.max(0.001, (now - lastTime) / 1000));
      lastTime = now;
      const isReduced = reducedMotionRef.current;
      elapsed += isReduced ? 0 : dt;

      const curMode = modeRef.current;
      const morphLerp = isReduced ? 1 : 1 - Math.exp(-dt * 6.0);

      // 1. 相机平滑飞入 / 自动旋转
      const fly = flyTargetRef.current;
      if (fly) {
        controls.autoRotate = false;
        const camLerp = isReduced ? 1 : 1 - Math.exp(-dt * 5.0);
        camera.position.lerp(fly.camPos, camLerp);
        controls.target.lerp(fly.lookAt, camLerp);
        if (
          camera.position.distanceTo(fly.camPos) < 1.2 &&
          controls.target.distanceTo(fly.lookAt) < 0.8
        ) {
          camera.position.copy(fly.camPos);
          controls.target.copy(fly.lookAt);
          flyTargetRef.current = null;
        }
      } else {
        controls.autoRotate =
          !isReduced &&
          autoRotateRef.current &&
          !hoverRef.current &&
          curMode !== "cluster";
      }
      controls.update();

      // 2. 深空星尘与烟雾背景缓慢漂浮旋转（弱动效模式下保持静止）
      if (!isReduced) {
        stars.rotation.y += dt * 0.016;
        stars.rotation.x += dt * 0.005;
        mist.rotation.y -= dt * 0.012;
        mist.rotation.z += dt * 0.004;
      }

      // 3. 科幻星云大尺度 FBM 流动烟雾层淡入淡出（始终朝向相机）
      const targetNebOp = curMode === "nebula" ? 1 : curMode === "sphere" ? 0.32 : 0.25;
      nebulaOpacity += (targetNebOp - nebulaOpacity) * morphLerp;
      nebulaBackdropGroup.quaternion.copy(camera.quaternion);
      for (const mat of nebulaBackdropMats) {
        mat.uniforms.uTime.value = elapsed;
        mat.uniforms.uOpacity.value = 0.28 * nebulaOpacity;
      }

      // 4. 经纬球体舞台（流动大气球 + 全息微光经纬 + 赤道粒子星环）
      const targetSphereOp = curMode === "sphere" ? 1 : 0;
      sphereOpacity += (targetSphereOp - sphereOpacity) * morphLerp;
      sphereGroup.visible = sphereOpacity > 0.01;
      if (sphereGroup.visible) {
        const atmo = sphereGroup.getObjectByName("sphere-atmo") as
          | THREE.Mesh
          | undefined;
        if (atmo) {
          const m = atmo.material as THREE.ShaderMaterial;
          m.uniforms.uTime.value = elapsed;
          m.uniforms.uOpacity.value = sphereOpacity;
        }
        const wire = sphereGroup.getObjectByName("sphere-wire") as
          | THREE.LineSegments
          | undefined;
        if (wire) {
          (wire.material as THREE.LineBasicMaterial).opacity =
            0.055 * sphereOpacity;
        }
        const eq = sphereGroup.getObjectByName("sphere-equator-dust") as
          | THREE.Points
          | undefined;
        if (eq) {
          (eq.material as THREE.PointsMaterial).opacity = 0.28 * sphereOpacity;
          if (!isReduced) eq.rotation.y += dt * 0.08;
        }
        const coreSmoke = sphereGroup.getObjectByName("sphere-core-smoke") as
          | THREE.Sprite
          | undefined;
        if (coreSmoke) {
          (coreSmoke.material as THREE.SpriteMaterial).opacity =
            0.16 * sphereOpacity;
        }
      }

      // 5. 分类星团有机烟雾气团与环绕星尘（cluster 模式下沉静氤氲显现）
      const targetClusterOp = curMode === "cluster" ? 1 : 0;
      clusterOpacity += (targetClusterOp - clusterOpacity) * morphLerp;
      clusterGroup.visible = clusterOpacity > 0.01;
      if (clusterGroup.visible) {
        const activeCat = focusCategoryRef.current;
        for (const cv of clusterVisuals) {
          const catMatch = !activeCat || activeCat === cv.category;
          const mult = catMatch ? 1 : 0.14;
          cv.cloudMat.uniforms.uTime.value = elapsed;
          cv.cloudMat.uniforms.uOpacity.value = 0.34 * clusterOpacity * mult;
          cv.cloudMesh.quaternion.copy(camera.quaternion);
          cv.dustMat.opacity = 0.26 * clusterOpacity * mult;
          if (!isReduced) cv.dustPoints.rotation.z += dt * 0.07;
        }
      }

      // 6. 高亮焦点判定
      const activeFocusId =
        hoverRef.current ?? pinnedRef.current ?? selectedNoteRef.current;
      const focusNode = activeFocusId
        ? graph.nodeMap.get(activeFocusId)
        : undefined;
      const activeCat = focusCategoryRef.current;

      const canvasW = host.clientWidth || 720;
      const canvasH = host.clientHeight || 460;

      // 7. 节点位置形变 + 星芒呼吸 + 伴星粒子公转，收集 2D HUD 候选以执行防碰撞避让
      type LabelCandidate = {
        el: HTMLDivElement;
        sx: number;
        sy: number;
        halfW: number;
        halfH: number;
        priority: number;
        desiredOpacity: number;
        isSelf: boolean;
        forceVisible: boolean;
      };
      const labelCandidates: LabelCandidate[] = [];
      const occupiedBoxes: { x0: number; y0: number; x1: number; y1: number }[] = [];

      // 7.1 先为分类星团标题浮标沿径向外置定位并占位（彻底避免下方星团标题遮挡中央员工群）
      for (const c of graph.clusters) {
        const el = clusterLabelRefs.current.get(c.category);
        if (!el) continue;
        if (clusterOpacity < 0.05) {
          el.style.opacity = "0";
          continue;
        }
        const radialLen = Math.hypot(c.center.x, c.center.y);
        // 上方星团放顶外侧、下方星团放底外侧、左右星团偏向外缘上方，绝不侵入中心枢纽区
        let lx = c.center.x;
        let ly = c.center.y + c.radius + 14;
        if (radialLen > 10) {
          if (c.center.y < -40) {
            // 下方星团（如“视觉与品牌”）放到星团底外侧，彻底避开中心 AI 员工区
            lx = c.center.x;
            ly = c.center.y - c.radius - 20;
          } else if (Math.abs(c.center.y) <= 40) {
            // 左右两侧星团偏外缘上方，避开向中心汇聚的连线
            lx = c.center.x + Math.sign(c.center.x) * (c.radius * 0.25);
            ly = c.center.y + c.radius + 10;
          }
        }
        projVec.set(lx, ly, c.center.z);
        projVec.project(camera);
        if (projVec.z > 1 || projVec.z < -1) {
          el.style.opacity = "0";
        } else {
          const sx = THREE.MathUtils.clamp(
            (projVec.x * 0.5 + 0.5) * canvasW,
            64,
            canvasW - 64,
          );
          const sy = THREE.MathUtils.clamp(
            (-projVec.y * 0.5 + 0.5) * canvasH,
            56,
            canvasH - 64,
          );
          const catMatch = !activeCat || activeCat === c.category;
          const bw = el.offsetWidth || 100;
          const bh = el.offsetHeight || 26;
          el.style.transform = `translate3d(${Math.round(sx - bw / 2)}px, ${Math.round(sy - bh / 2)}px, 0)`;
          el.style.opacity = (clusterOpacity * (catMatch ? 0.96 : 0.24)).toFixed(3);
          if (clusterOpacity > 0.4) {
            occupiedBoxes.push({
              x0: sx - bw / 2 - 4,
              y0: sy - bh / 2 - 4,
              x1: sx + bw / 2 + 4,
              y1: sy + bh / 2 + 4,
            });
          }
        }
      }

      for (const obj of nodeObjects.values()) {
        const targetPos = obj.node.positions[curMode];
        obj.current.x += (targetPos.x - obj.current.x) * morphLerp;
        obj.current.y += (targetPos.y - obj.current.y) * morphLerp;
        obj.current.z += (targetPos.z - obj.current.z) * morphLerp;
        currentPosRef.current.set(obj.node.id, obj.current.clone());

        const driftAmp = isReduced
          ? 0
          : curMode === "nebula"
            ? 2.0
            : curMode === "cluster"
              ? 0.9
              : 0.35;
        const bobY = Math.sin(elapsed * 1.15 + obj.phase) * driftAmp;
        const bobX = Math.cos(elapsed * 0.85 + obj.phase) * driftAmp * 0.5;
        obj.group.position.set(
          obj.current.x + bobX,
          obj.current.y + bobY,
          obj.current.z,
        );

        if (!isReduced) {
          obj.orbitDust.rotation.y +=
            dt * (obj.node.kind === "employee" ? 0.55 : 0.32);
          obj.orbitDust.rotation.x += dt * 0.14;
        }

        const pulse = isReduced
          ? 1
          : 1 + Math.sin(elapsed * 2.1 + obj.phase) * 0.06;

        const isSelf = activeFocusId === obj.node.id;
        const isNeighbor = focusNode?.neighbors.has(obj.node.id) ?? false;
        const matchesCat =
          !activeCat ||
          obj.node.category === activeCat ||
          (obj.node.kind === "employee" &&
            [...obj.node.neighbors].some(
              (nid) => graph.nodeMap.get(nid)?.category === activeCat,
            ));
        const related = focusNode ? isSelf || isNeighbor : matchesCat;

        const targetScale = (isSelf ? 1.44 : related ? 1.0 : 0.72) * pulse;
        const s = obj.group.scale.x + (targetScale - obj.group.scale.x) * morphLerp;
        obj.group.scale.setScalar(s);

        const isEmp = obj.node.kind === "employee";
        obj.coreMat.opacity = isSelf ? 0.98 : related ? 0.88 : 0.2;
        obj.haloMat.opacity = isSelf
          ? 0.72
          : related
            ? isEmp
              ? 0.44
              : 0.35
            : 0.06;
        obj.smokeMat.opacity = isSelf
          ? 0.34
          : related
            ? isEmp
              ? 0.18
              : 0.14
            : 0.03;
        obj.orbitDustMat.opacity = isSelf
          ? 0.72
          : related
            ? isEmp
              ? 0.48
              : 0.3
            : 0.05;

        const labelEl = labelRefs.current.get(obj.node.id);
        if (labelEl) {
          projVec.copy(obj.group.position);
          projVec.project(camera);
          if (projVec.z > 1 || projVec.z < -1) {
            labelEl.style.opacity = "0";
          } else {
            const sx = (projVec.x * 0.5 + 0.5) * canvasW;
            const sy = (-projVec.y * 0.5 + 0.5) * canvasH + (isEmp ? 16 : 14);
            const distToCam = camera.position.distanceTo(obj.group.position);
            const depthNorm = THREE.MathUtils.clamp(
              1 - (distToCam - 200) / 480,
              0.3,
              1,
            );
            // 前半球保持高清晰可读性（0.90~1.0），后半球适度退景（0.52~0.76），避免半透明发灰糊字
            const desiredOpacity = isSelf
              ? 1
              : related
                ? curMode === "cluster"
                  ? 0.98
                  : 0.52 + depthNorm * 0.48
                : 0.18;
            const measuredW = labelEl.offsetWidth || Math.max(56, Math.min(isEmp ? 8 : 11, obj.node.label.length) * 12 + 18);
            const measuredH = labelEl.offsetHeight || 24;
            const halfW = measuredW * 0.5;
            const halfH = measuredH * 0.5;
            const priority =
              (isSelf ? 1000 : 0) +
              (isNeighbor ? 400 : 0) +
              (isEmp ? 160 : 0) +
              obj.node.degree * 6 +
              depthNorm * 50;
            labelCandidates.push({
              el: labelEl,
              sx,
              sy,
              halfW,
              halfH,
              priority,
              desiredOpacity,
              isSelf,
              forceVisible: isSelf,
            });
          }
        }
      }

      // 7.2 2D 屏幕空间标签防碰撞排布：优先保留焦点/员工/高连接度节点，避免重叠字压字
      labelCandidates.sort((a, b) => b.priority - a.priority);
      const padX = 4;
      const padY = 3;
      const overlaps = (
        cx: number,
        cy: number,
        hw: number,
        hh: number,
      ): boolean => {
        const x0 = cx - hw - padX;
        const y0 = cy - hh - padY;
        const x1 = cx + hw + padX;
        const y1 = cy + hh + padY;
        for (const b of occupiedBoxes) {
          if (x0 < b.x1 && x1 > b.x0 && y0 < b.y1 && y1 > b.y0) return true;
        }
        return false;
      };

      for (const item of labelCandidates) {
        // 避开左上角模式切换栏与底部图例/工具栏边缘
        const outOfSafeBounds =
          item.sx < 24 ||
          item.sx > canvasW - 24 ||
          item.sy < 54 ||
          item.sy > canvasH - 58;
        if (outOfSafeBounds && !item.forceVisible) {
          item.el.style.opacity = "0";
          continue;
        }
        // 尝试原位、上移、下移三个候补锚点，最大限度既展示完整又绝不叠字
        const offsets = [0, -28, 16];
        let placedY: number | null = null;
        for (const dy of offsets) {
          const cy = item.sy + dy;
          if (cy < 54 || cy > canvasH - 58) continue;
          if (item.forceVisible || !overlaps(item.sx, cy, item.halfW, item.halfH)) {
            placedY = cy;
            break;
          }
        }
        if (placedY === null) {
          item.el.style.opacity = "0";
          item.el.dataset.active = "false";
        } else {
          occupiedBoxes.push({
            x0: item.sx - item.halfW,
            y0: placedY - item.halfH,
            x1: item.sx + item.halfW,
            y1: placedY + item.halfH,
          });
          // 严格对齐整数物理像素坐标，彻底消除 translate(-50%,-50%) 与小数像素导致的文字亚像素发糊
          const pxLeft = Math.round(item.sx - item.halfW);
          const pxTop = Math.round(placedY - item.halfH);
          item.el.style.transform = `translate3d(${pxLeft}px, ${pxTop}px, 0)`;
          item.el.style.opacity = item.desiredOpacity.toFixed(3);
          item.el.dataset.active = item.isSelf ? "true" : "false";
        }
      }

      // 9. 更新渐隐能量丝带与每条边 7 颗漂浮星尘粒子流
      let pIdx = 0;
      for (const edge of edgeObjects) {
        const aObj = nodeObjects.get(edge.sourceId);
        const bObj = nodeObjects.get(edge.targetId);
        if (!aObj || !bObj) continue;

        const a: Vec3 = {
          x: aObj.group.position.x,
          y: aObj.group.position.y,
          z: aObj.group.position.z,
        };
        const b: Vec3 = {
          x: bObj.group.position.x,
          y: bObj.group.position.y,
          z: bObj.group.position.z,
        };
        const ctrl = computeEdgeControlPoint(a, b, curMode, SPHERE_RADIUS_3D);

        const posArr = edge.positions;
        for (let s = 0; s <= EDGE_SEGMENTS; s++) {
          const t = s / EDGE_SEGMENTS;
          const inv = 1 - t;
          const inv2 = inv * inv;
          const twoInvT = 2 * inv * t;
          const t2 = t * t;
          const base = s * 3;
          posArr[base] = inv2 * a.x + twoInvT * ctrl.x + t2 * b.x;
          posArr[base + 1] = inv2 * a.y + twoInvT * ctrl.y + t2 * b.y;
          posArr[base + 2] = inv2 * a.z + twoInvT * ctrl.z + t2 * b.z;
        }
        edge.line.geometry.attributes.position.needsUpdate = true;

        const edgeActive = focusNode
          ? edge.sourceId === focusNode.id || edge.targetId === focusNode.id
          : activeCat
            ? aObj.node.category === activeCat || bObj.node.category === activeCat
            : false;
        const linksShown = showAllLinksRef.current;
        const grantsShown = showAllGrantsRef.current;

        // 未选中/未悬停默认全透明（0），仅在悬停/选中/定位节点、高亮分类或手动开启图例开关时平滑浮现
        const targetEdgeOp = edgeActive
          ? edge.grant
            ? 0.56
            : 0.68
          : !focusNode && !activeCat
            ? edge.grant
              ? grantsShown
                ? 0.22
                : 0
              : linksShown
                ? 0.28
                : 0
            : 0;

        const edgeLerp = isReduced ? 1 : 1 - Math.exp(-dt * 11);
        edge.mat.opacity += (targetEdgeOp - edge.mat.opacity) * edgeLerp;
        edge.line.visible = edge.mat.opacity > 0.008;

        const showEdgeParticles = edge.mat.opacity > 0.04;
        const speed = edgeActive ? 0.3 : edge.grant ? 0.14 : 0.16;
        for (let k = 0; k < PARTICLES_PER_EDGE; k++) {
          const pBase = pIdx * 3;
          if (!showEdgeParticles) {
            particlePositions[pBase] = 99999;
            particlePositions[pBase + 1] = 99999;
            particlePositions[pBase + 2] = 99999;
            particleColors[pBase] = 0;
            particleColors[pBase + 1] = 0;
            particleColors[pBase + 2] = 0;
            pIdx += 1;
            continue;
          }
          const t = (elapsed * speed + edge.phaseOffset + k / PARTICLES_PER_EDGE) % 1;
          const inv = 1 - t;
          const archFade = Math.sin(t * Math.PI);
          const jBase = k * 3;
          const spread = archFade * (edgeActive ? 0.45 : 0.7);
          const px =
            inv * inv * a.x +
            2 * inv * t * ctrl.x +
            t * t * b.x +
            edge.particleJitter[jBase] * spread;
          const py =
            inv * inv * a.y +
            2 * inv * t * ctrl.y +
            t * t * b.y +
            edge.particleJitter[jBase + 1] * spread;
          const pz =
            inv * inv * a.z +
            2 * inv * t * ctrl.z +
            t * t * b.z +
            edge.particleJitter[jBase + 2] * spread;

          particlePositions[pBase] = px;
          particlePositions[pBase + 1] = py;
          particlePositions[pBase + 2] = pz;

          const visFactor = Math.min(1, edge.mat.opacity / 0.25);
          const brightness =
            (edgeActive ? 1.0 : 0.55) * (0.25 + archFade * 0.8) * visFactor;
          tmpColor
            .copy(edge.baseColor)
            .lerp(new THREE.Color("#e8f2ff"), edgeActive ? 0.45 : 0.2);
          particleColors[pBase] = tmpColor.r * brightness;
          particleColors[pBase + 1] = tmpColor.g * brightness;
          particleColors[pBase + 2] = tmpColor.b * brightness;
          pIdx += 1;
        }
      }
      particleGeo.attributes.position.needsUpdate = true;
      particleGeo.attributes.color.needsUpdate = true;

      renderer.render(scene, camera);
    };

    rafId = requestAnimationFrame(animate);

    return () => {
      cancelAnimationFrame(rafId);
      resizeObserver.disconnect();
      domEl.removeEventListener("pointerdown", onPointerDown);
      domEl.removeEventListener("pointermove", onPointerMove);
      domEl.removeEventListener("pointerleave", onPointerLeave);
      domEl.removeEventListener("pointerup", onPointerUp);
      controls.dispose();

      scene.traverse((obj) => {
        if (
          obj instanceof THREE.Mesh ||
          obj instanceof THREE.Line ||
          obj instanceof THREE.Points
        ) {
          obj.geometry?.dispose();
          if (Array.isArray(obj.material)) {
            obj.material.forEach((m) => m.dispose());
          } else {
            obj.material?.dispose();
          }
        } else if (obj instanceof THREE.Sprite) {
          obj.material.dispose();
        }
      });
      orbTex.dispose();
      flareTex.dispose();
      smokeTex.dispose();
      renderer.dispose();
      if (domEl.parentNode === host) host.removeChild(domEl);
      controlsRef.current = null;
      cameraRef.current = null;
    };
  }, [graph, onFallback]);

  const zoomBy = (factor: number) => {
    const cam = cameraRef.current;
    const ctrl = controlsRef.current;
    if (!cam || !ctrl) return;
    flyTargetRef.current = null;
    const offset = cam.position.clone().sub(ctrl.target);
    const nextLen = THREE.MathUtils.clamp(offset.length() * factor, 115, 920);
    offset.setLength(nextLen);
    flyTargetRef.current = {
      camPos: ctrl.target.clone().add(offset),
      lookAt: ctrl.target.clone(),
    };
  };

  const resetView = () => {
    setPinnedId(undefined);
    setFocusCategory(undefined);
    onLocateNodeChange?.(undefined);
    flyToNode(undefined, mode);
    if (mode !== "cluster") setAutoRotate(true);
  };

  return (
    <section
      className="workspace-kgraph workspace-kgraph--webgl"
      aria-label="知识关系 3D WebGL 图谱"
    >
      {!hideLocator && (
        <Select
          className="workspace-kgraph__locator"
          aria-label="定位图谱节点"
          placeholder="定位笔记或员工"
          allowClear
          showSearch={{ optionFilterProp: "label" }}
          variant="borderless"
          value={pinnedId}
          options={locatorOptions}
          onChange={(value) => {
            setPinnedId(value);
            onLocateNodeChange?.(value);
            flyToNode(value, mode);
          }}
        />
      )}

      <div
        ref={stageRef}
        className="workspace-kgraph__stage workspace-kgraph__stage--webgl"
      >
        <div ref={canvasHostRef} className="workspace-kgraph__canvas-host" />

        <div className="workspace-kgraph__hud-layer" aria-hidden="true">
          {graph.clusters.map((cluster) => (
            <div
              key={`cluster:${cluster.category}`}
              ref={(el) => {
                if (el) clusterLabelRefs.current.set(cluster.category, el);
                else clusterLabelRefs.current.delete(cluster.category);
              }}
              className="kgraph-cluster-hud"
              data-tone={cluster.tone}
            >
              <span className="kgraph-cluster-hud-dot" />
              <span>{cluster.category}</span>
              <small>{cluster.count}</small>
            </div>
          ))}
          {graph.nodes.map((node) => (
            <div
              key={node.id}
              ref={(el) => {
                if (el) labelRefs.current.set(node.id, el);
                else labelRefs.current.delete(node.id);
              }}
              className={`kgraph-hud-label kgraph-hud-label--${node.kind}`}
              data-tone={node.tone}
            >
              {truncateLabel(node.label, node.kind === "employee" ? 8 : 11)}
            </div>
          ))}
        </div>

        <div
          className="workspace-kgraph__mode-switch"
          role="tablist"
          aria-label="图谱可视化模式"
        >
          {MODE_OPTIONS.map((item) => {
            const Icon = item.icon;
            const active = mode === item.value;
            return (
              <button
                key={item.value}
                type="button"
                role="tab"
                aria-selected={active}
                className={`workspace-kgraph__mode-btn${active ? " is-active" : ""}`}
                onClick={() => onModeChange(item.value)}
              >
                <Icon aria-hidden />
                <span>{item.label}</span>
              </button>
            );
          })}
        </div>

        {(hoveredNode || selectedNode) && (
          <div className="workspace-kgraph__inspector" aria-live="polite">
            {(() => {
              const info = hoveredNode ?? selectedNode!;
              return (
                <>
                  <div className="workspace-kgraph__inspector-head">
                    <span
                      className="workspace-kgraph__inspector-dot"
                      style={{ background: info.color }}
                    />
                    <span className="workspace-kgraph__inspector-cat">
                      {info.kind === "employee" ? "AI 员工" : info.category}
                    </span>
                    <span className="workspace-kgraph__inspector-deg">
                      {info.degree} 条关联
                    </span>
                  </div>
                  <strong className="workspace-kgraph__inspector-title">
                    {info.label}
                  </strong>
                  {info.tags.length > 0 && (
                    <div className="workspace-kgraph__inspector-tags">
                      {info.tags.slice(0, 3).map((tag) => (
                        <span key={tag}>
                          <TagOutlined aria-hidden /> {tag}
                        </span>
                      ))}
                    </div>
                  )}
                </>
              );
            })()}
          </div>
        )}

        <div className="workspace-kgraph__legend workspace-kgraph__legend--floating">
          <button
            type="button"
            className={`workspace-kgraph__legend-toggle${showAllLinks ? " is-active" : ""}`}
            aria-pressed={showAllLinks}
            title={
              showAllLinks
                ? "点击隐藏常驻笔记引用线（悬停或选中节点时仍会自动显现）"
                : "点击常驻显示全部笔记引用线"
            }
            onClick={() => setShowAllLinks((prev) => !prev)}
          >
            <i aria-hidden="true" />
            笔记引用
          </button>
          <button
            type="button"
            className={`workspace-kgraph__legend-toggle${showAllGrants ? " is-active" : ""}`}
            aria-pressed={showAllGrants}
            title={
              showAllGrants
                ? "点击隐藏常驻员工授权线（悬停或选中员工时仍会自动显现）"
                : "点击常驻显示全部员工授权线"
            }
            onClick={() => setShowAllGrants((prev) => !prev)}
          >
            <i className="grant" aria-hidden="true" />
            员工授权
          </button>
          {graph.clusters.length > 1 && (
            <div className="workspace-kgraph__legend-cats">
              {graph.clusters.map((c) => {
                const active = focusCategory === c.category;
                return (
                  <button
                    key={c.category}
                    type="button"
                    className={`workspace-kgraph__legend-cat${active ? " is-active" : ""}`}
                    onClick={() =>
                      setFocusCategory((prev) =>
                        prev === c.category ? undefined : c.category,
                      )
                    }
                    title={`高亮「${c.category}」分类 (${c.count} 篇)`}
                  >
                    <span
                      className="workspace-kgraph__cat-dot"
                      style={{ background: c.color }}
                      aria-hidden="true"
                    />
                    <span>{c.category}</span>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        <div className="workspace-kgraph__tools">
          <Button
            aria-label={autoRotate ? "暂停自转" : "开启自转"}
            title={autoRotate ? "暂停自转" : "开启自转"}
            size="small"
            icon={autoRotate ? <PauseOutlined /> : <CaretRightOutlined />}
            onClick={() => setAutoRotate((prev) => !prev)}
          />
          <Button
            aria-label="缩小图谱"
            title="缩小"
            size="small"
            icon={<MinusOutlined />}
            onClick={() => zoomBy(1.28)}
          />
          <Button
            aria-label="放大图谱"
            title="放大"
            size="small"
            icon={<PlusOutlined />}
            onClick={() => zoomBy(1 / 1.28)}
          />
          <Button
            aria-label="图谱全览"
            title="图谱全览"
            size="small"
            icon={<AimOutlined />}
            onClick={resetView}
          />
        </div>
      </div>

      {selectedNode?.kind === "employee" && (
        <div className="workspace-kgraph__grants">
          <strong>{selectedNode.label}可查阅</strong>
          {[...selectedNode.neighbors].map((id) => {
            const target = graph.nodeMap.get(id);
            if (!target) return null;
            return (
              <button
                key={id}
                type="button"
                onClick={() => onSelectNote(target.id)}
              >
                {target.label}
              </button>
            );
          })}
        </div>
      )}
    </section>
  );
}
