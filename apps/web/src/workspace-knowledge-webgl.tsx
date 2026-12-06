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

const EDGE_SEGMENTS = 20;
const PARTICLES_PER_EDGE = 2;

/** 生成高质量径向发光粒子/光晕贴图（CanvasTexture），实现选择性柔光辉光且 100% 保持画布透明。 */
function createGlowTexture(): THREE.CanvasTexture {
  const size = 128;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d")!;
  const half = size / 2;
  const grad = ctx.createRadialGradient(half, half, 0, half, half, half);
  grad.addColorStop(0, "rgba(255, 255, 255, 1)");
  grad.addColorStop(0.18, "rgba(255, 255, 255, 0.78)");
  grad.addColorStop(0.45, "rgba(255, 255, 255, 0.22)");
  grad.addColorStop(0.78, "rgba(255, 255, 255, 0.04)");
  grad.addColorStop(1, "rgba(255, 255, 255, 0)");
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);
  const texture = new THREE.CanvasTexture(canvas);
  texture.needsUpdate = true;
  return texture;
}

/** 构造球体 15° 细密经纬网格与赤道光环几何。 */
function buildSphereWireframeGroup(radius: number): THREE.Group {
  const group = new THREE.Group();

  // 1. 半透明光学暗色玻璃内核球（自定义 Fresnel 边缘泛光 Shader）
  const glassGeo = new THREE.SphereGeometry(radius * 0.992, 64, 48);
  const glassMat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.FrontSide,
    uniforms: {
      uOpacity: { value: 1.0 },
      uInnerColor: { value: new THREE.Color("#0d1324") },
      uRimColor: { value: new THREE.Color("#6b9bff") },
    },
    vertexShader: `
      varying vec3 vNormalView;
      varying vec3 vViewPos;
      void main() {
        vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
        vNormalView = normalize(normalMatrix * normal);
        vViewPos = -mvPos.xyz;
        gl_Position = projectionMatrix * mvPos;
      }
    `,
    fragmentShader: `
      uniform float uOpacity;
      uniform vec3 uInnerColor;
      uniform vec3 uRimColor;
      varying vec3 vNormalView;
      varying vec3 vViewPos;
      void main() {
        vec3 N = normalize(vNormalView);
        vec3 V = normalize(vViewPos);
        float ndotv = clamp(dot(N, V), 0.0, 1.0);
        float fresnel = pow(1.0 - ndotv, 2.8);
        vec3 col = mix(uInnerColor, uRimColor, fresnel * 0.85);
        float alpha = (0.16 + fresnel * 0.42) * uOpacity;
        gl_FragColor = vec4(col, alpha);
      }
    `,
  });
  const glassMesh = new THREE.Mesh(glassGeo, glassMat);
  glassMesh.name = "sphere-glass";
  group.add(glassMesh);

  // 2. 15° 细密经纬线（12 条经线全圆 + 11 条纬线）
  const wirePoints: number[] = [];
  const stepRad = Math.PI / 12; // 15°
  const latSteps = 72;
  const lonSteps = 72;

  for (let i = -5; i <= 5; i++) {
    if (i === 0) continue; // 赤道单独高亮绘制
    const lat = i * stepRad;
    const r = Math.cos(lat) * radius;
    const y = Math.sin(lat) * radius;
    for (let s = 0; s < lonSteps; s++) {
      const a0 = (s / lonSteps) * Math.PI * 2;
      const a1 = ((s + 1) / lonSteps) * Math.PI * 2;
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
  for (let m = 0; m < 12; m++) {
    const lon = m * stepRad;
    const cosL = Math.cos(lon);
    const sinL = Math.sin(lon);
    for (let s = 0; s < latSteps; s++) {
      const a0 = (s / latSteps) * Math.PI * 2;
      const a1 = ((s + 1) / latSteps) * Math.PI * 2;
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
    color: new THREE.Color("#7fa8ff"),
    transparent: true,
    opacity: 0.14,
    depthWrite: false,
  });
  const wireLines = new THREE.LineSegments(wireGeo, wireMat);
  wireLines.name = "sphere-wire";
  group.add(wireLines);

  // 3. 赤道赛博青主环 + 微倾外轨道细环
  const eqPoints: THREE.Vector3[] = [];
  for (let s = 0; s <= 96; s++) {
    const a = (s / 96) * Math.PI * 2;
    eqPoints.push(
      new THREE.Vector3(Math.cos(a) * radius * 1.004, 0, Math.sin(a) * radius * 1.004),
    );
  }
  const eqGeo = new THREE.BufferGeometry().setFromPoints(eqPoints);
  const eqMat = new THREE.LineBasicMaterial({
    color: new THREE.Color("#4ee0ef"),
    transparent: true,
    opacity: 0.36,
    depthWrite: false,
  });
  const eqLoop = new THREE.Line(eqGeo, eqMat);
  eqLoop.name = "sphere-equator";
  group.add(eqLoop);

  // 4. 外围微倾装饰星环
  const outerPoints: THREE.Vector3[] = [];
  for (let s = 0; s <= 112; s++) {
    const a = (s / 112) * Math.PI * 2;
    outerPoints.push(
      new THREE.Vector3(Math.cos(a) * radius * 1.16, 0, Math.sin(a) * radius * 1.16),
    );
  }
  const outerGeo = new THREE.BufferGeometry().setFromPoints(outerPoints);
  const outerMat = new THREE.LineBasicMaterial({
    color: new THREE.Color("#7b98f2"),
    transparent: true,
    opacity: 0.12,
    depthWrite: false,
  });
  const outerRing = new THREE.Line(outerGeo, outerMat);
  outerRing.rotation.set(0.32, 0.2, 0.14);
  outerRing.name = "sphere-outer-ring";
  group.add(outerRing);

  return group;
}

/** 构造深空 3D 星尘粒子背景，随视角旋转呈现立体宇宙纵深。 */
function buildStarfield(glowTexture: THREE.Texture): THREE.Points {
  const count = 380;
  const positions = new Float32Array(count * 3);
  const colors = new Float32Array(count * 3);
  const palette = [
    new THREE.Color("#8da9ff"),
    new THREE.Color("#56d6e6"),
    new THREE.Color("#b48bf5"),
    new THREE.Color("#c8d8f8"),
  ];
  for (let i = 0; i < count; i++) {
    // 确定性黄金螺旋球壳分布，在半径 220 ~ 560 之间形成立体星云尘埃
    const u = ((i * 0.61803398875) % 1) * 2 - 1;
    const theta = i * 2.399963229728653;
    const s = Math.sqrt(Math.max(0, 1 - u * u));
    const r = 230 + ((i * 73) % 310);
    positions[i * 3] = Math.cos(theta) * s * r;
    positions[i * 3 + 1] = u * r;
    positions[i * 3 + 2] = Math.sin(theta) * s * r;

    const c = palette[i % palette.length];
    colors[i * 3] = c.r;
    colors[i * 3 + 1] = c.g;
    colors[i * 3 + 2] = c.b;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  geo.setAttribute("color", new THREE.BufferAttribute(colors, 3));
  const mat = new THREE.PointsMaterial({
    size: 4.5,
    map: glowTexture,
    vertexColors: true,
    transparent: true,
    opacity: 0.42,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    sizeAttenuation: true,
  });
  return new THREE.Points(geo, mat);
}

/** 各模式的推荐初始相机位置，保证切换模式时自动飞到最佳构图角度。 */
function defaultCameraForMode(mode: KnowledgeGraphMode): THREE.Vector3 {
  if (mode === "cluster") {
    return new THREE.Vector3(0, -58, 435);
  }
  if (mode === "nebula") {
    return new THREE.Vector3(115, 76, 395);
  }
  return new THREE.Vector3(98, 72, 340);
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

  const [autoRotate, setAutoRotate] = useState(() =>
    typeof window !== "undefined" && window.matchMedia
      ? !window.matchMedia("(prefers-reduced-motion: reduce)").matches
      : true,
  );
  const [pinnedId, setPinnedId] = useState<string | undefined>(undefined);
  const [hoverId, setHoverId] = useState<string | undefined>(undefined);
  const [focusCategory, setFocusCategory] = useState<string | undefined>(
    undefined,
  );

  // 通过 Ref 将最新 React 状态零开销同步给 60fps Three.js 渲染循环
  const modeRef = useRef<KnowledgeGraphMode>(mode);
  const autoRotateRef = useRef(autoRotate);
  autoRotateRef.current = autoRotate;
  const pinnedRef = useRef<string | undefined>(pinnedId);
  pinnedRef.current = pinnedId;
  const hoverRef = useRef<string | undefined>(hoverId);
  hoverRef.current = hoverId;
  const focusCategoryRef = useRef<string | undefined>(focusCategory);
  focusCategoryRef.current = focusCategory;
  const selectedNoteRef = useRef<string | undefined>(selectedNoteId);
  selectedNoteRef.current = selectedNoteId;
  const onSelectNoteRef = useRef(onSelectNote);
  onSelectNoteRef.current = onSelectNote;
  const onLocateChangeRef = useRef(onLocateNodeChange);
  onLocateChangeRef.current = onLocateNodeChange;

  // 相机平滑飞入与控制器引用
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

  // 触发相机飞入指定节点或复位全览
  const flyToNode = (id?: string, nextMode = modeRef.current) => {
    if (!id) {
      flyTargetRef.current = {
        camPos: defaultCameraForMode(nextMode),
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
    const distance = nextMode === "cluster" ? 155 : 168;
    const camPos =
      nextMode === "cluster"
        ? new THREE.Vector3(target.x, target.y - 34, target.z + distance)
        : target.clone().addScaledVector(dir, distance);
    flyTargetRef.current = { camPos, lookAt: target };
  };

  // 模式切换时更新目标模式并平滑飞入该模式的最佳观赏视角
  useEffect(() => {
    modeRef.current = mode;
    setFocusCategory(undefined);
    const activeId = pinnedRef.current;
    flyToNode(activeId, mode);
    // 聚类模式默认关闭持续公转以便清晰审阅星团，球体/星云恢复自转
    if (mode === "cluster") {
      setAutoRotate(false);
    }
  }, [mode]);

  // 响应外部顶栏定位选择器变更
  const lastExternalLocate = useRef<string | undefined>(locateNodeId);
  useEffect(() => {
    if (lastExternalLocate.current === locateNodeId) return;
    lastExternalLocate.current = locateNodeId;
    setPinnedId(locateNodeId);
    setFocusCategory(undefined);
    flyToNode(locateNodeId, modeRef.current);
  }, [locateNodeId, graph]);

  // ==================== Three.js 场景生命周期与 60fps 渲染引擎 ====================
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
    renderer.toneMappingExposure = 1.12;
    host.innerHTML = "";
    host.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    const width = host.clientWidth || 720;
    const height = host.clientHeight || 460;
    renderer.setSize(width, height, false);

    const camera = new THREE.PerspectiveCamera(42, width / height, 1, 2200);
    camera.position.copy(defaultCameraForMode(modeRef.current));
    cameraRef.current = camera;

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.068;
    controls.rotateSpeed = 0.72;
    controls.zoomSpeed = 0.92;
    controls.minDistance = 110;
    controls.maxDistance = 820;
    controls.enablePan = true;
    controls.autoRotateSpeed = 0.65;
    controlsRef.current = controls;

    // 灯光系统：深空冷蓝环境光 + 双方向立体高光
    const ambientLight = new THREE.AmbientLight("#b9cfff", 1.15);
    scene.add(ambientLight);
    const keyLight = new THREE.PointLight("#86b5ff", 2.2, 1200);
    keyLight.position.set(220, 260, 320);
    scene.add(keyLight);
    const rimLight = new THREE.PointLight("#4be2ee", 1.6, 1100);
    rimLight.position.set(-240, -160, -200);
    scene.add(rimLight);

    const glowTexture = createGlowTexture();

    // 1. 深空星尘背景
    const starfield = buildStarfield(glowTexture);
    scene.add(starfield);

    // 2. 经纬球体舞台（仅在 sphere 模式下显现）
    const sphereGroup = buildSphereWireframeGroup(SPHERE_RADIUS_3D);
    scene.add(sphereGroup);

    // 3. 分类星团光环舞台（仅在 cluster 模式下显现）
    const clusterGroup = new THREE.Group();
    const clusterVisuals: {
      category: string;
      discMat: THREE.MeshBasicMaterial;
      ringMat: THREE.LineBasicMaterial;
      outerMat: THREE.LineBasicMaterial;
    }[] = [];

    for (const c of graph.clusters) {
      const color = new THREE.Color(c.color);
      const discGeo = new THREE.CircleGeometry(c.radius, 64);
      const discMat = new THREE.MeshBasicMaterial({
        color,
        transparent: true,
        opacity: 0,
        depthWrite: false,
        side: THREE.DoubleSide,
      });
      const disc = new THREE.Mesh(discGeo, discMat);
      disc.position.set(c.center.x, c.center.y, c.center.z - 2);
      clusterGroup.add(disc);

      const pts: THREE.Vector3[] = [];
      const outerPts: THREE.Vector3[] = [];
      for (let s = 0; s <= 72; s++) {
        const a = (s / 72) * Math.PI * 2;
        pts.push(
          new THREE.Vector3(
            c.center.x + Math.cos(a) * c.radius,
            c.center.y + Math.sin(a) * c.radius,
            c.center.z - 1.2,
          ),
        );
        outerPts.push(
          new THREE.Vector3(
            c.center.x + Math.cos(a) * (c.radius + 5),
            c.center.y + Math.sin(a) * (c.radius + 5),
            c.center.z - 1.5,
          ),
        );
      }
      const ringMat = new THREE.LineBasicMaterial({
        color,
        transparent: true,
        opacity: 0,
        depthWrite: false,
      });
      clusterGroup.add(
        new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), ringMat),
      );
      const outerMat = new THREE.LineBasicMaterial({
        color,
        transparent: true,
        opacity: 0,
        depthWrite: false,
      });
      clusterGroup.add(
        new THREE.Line(
          new THREE.BufferGeometry().setFromPoints(outerPts),
          outerMat,
        ),
      );
      clusterVisuals.push({ category: c.category, discMat, ringMat, outerMat });
    }
    scene.add(clusterGroup);

    // 4. 节点 3D 网格构建（笔记：发光晶体球 + 外环光晕；员工：自转赛博青八面体 + 轨道环）
    const nodeGroup = new THREE.Group();
    const hitMeshes: THREE.Object3D[] = [];
    const nodeObjects = new Map<
      string,
      {
        node: GraphNode3D;
        group: THREE.Group;
        coreMesh: THREE.Mesh;
        coreMat: THREE.MeshStandardMaterial;
        ringMesh: THREE.Mesh;
        ringMat: THREE.MeshBasicMaterial;
        glowSprite: THREE.Sprite;
        glowMat: THREE.SpriteMaterial;
        current: THREE.Vector3;
      }
    >();

    const noteGeo = new THREE.SphereGeometry(4.4, 24, 24);
    const empGeo = new THREE.OctahedronGeometry(6.2, 0);
    const noteRingGeo = new THREE.RingGeometry(6.4, 7.6, 32);
    const empRingGeo = new THREE.TorusGeometry(9.2, 0.42, 10, 40);

    for (const node of graph.nodes) {
      const initP = node.positions[modeRef.current];
      const prevP = currentPosRef.current.get(node.id);
      const cur = prevP
        ? prevP.clone()
        : new THREE.Vector3(initP.x, initP.y, initP.z);

      const group = new THREE.Group();
      group.position.copy(cur);

      const baseColor = new THREE.Color(node.color);
      const coreMat = new THREE.MeshStandardMaterial({
        color: baseColor,
        emissive: baseColor,
        emissiveIntensity: node.kind === "employee" ? 1.15 : 0.85,
        roughness: 0.22,
        metalness: 0.35,
        transparent: true,
        opacity: 1,
      });
      const coreMesh = new THREE.Mesh(
        node.kind === "employee" ? empGeo : noteGeo,
        coreMat,
      );
      coreMesh.userData = { nodeId: node.id };
      group.add(coreMesh);

      // 透明大点击命中球，大幅提升鼠标交互容错率
      const hitMesh = new THREE.Mesh(
        new THREE.SphereGeometry(12, 10, 10),
        new THREE.MeshBasicMaterial({ visible: false }),
      );
      hitMesh.userData = { nodeId: node.id };
      group.add(hitMesh);
      hitMeshes.push(hitMesh);

      const ringMat = new THREE.MeshBasicMaterial({
        color: baseColor,
        transparent: true,
        opacity: node.kind === "employee" ? 0.55 : 0.36,
        side: THREE.DoubleSide,
        depthWrite: false,
      });
      const ringMesh = new THREE.Mesh(
        node.kind === "employee" ? empRingGeo : noteRingGeo,
        ringMat,
      );
      if (node.kind === "employee") {
        ringMesh.rotation.set(Math.PI / 3, Math.PI / 5, 0);
      }
      group.add(ringMesh);

      // 柔和选择性光晕 Sprite（不糊文字、保持透明背景！）
      const glowMat = new THREE.SpriteMaterial({
        map: glowTexture,
        color: baseColor,
        transparent: true,
        opacity: node.kind === "employee" ? 0.58 : 0.44,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      });
      const glowSprite = new THREE.Sprite(glowMat);
      const scale = node.kind === "employee" ? 32 : 24;
      glowSprite.scale.set(scale, scale, 1);
      group.add(glowSprite);

      nodeGroup.add(group);
      nodeObjects.set(node.id, {
        node,
        group,
        coreMesh,
        coreMat,
        ringMesh,
        ringMat,
        glowSprite,
        glowMat,
        current: cur,
      });
    }
    scene.add(nodeGroup);

    // 5. 3D 贝塞尔曲线连线系统（每条线独立材质以支持聚焦/退景透明度渐变）
    const edgeGroup = new THREE.Group();
    const edgeObjects: {
      sourceId: string;
      targetId: string;
      grant: boolean;
      line: THREE.Line;
      positions: Float32Array;
      mat: THREE.LineBasicMaterial;
      phaseOffset: number;
      baseColor: THREE.Color;
    }[] = [];

    graph.edges.forEach((edge, idx) => {
      const positions = new Float32Array((EDGE_SEGMENTS + 1) * 3);
      const geo = new THREE.BufferGeometry();
      geo.setAttribute("position", new THREE.BufferAttribute(positions, 3));
      const sourceNode = graph.nodeMap.get(edge.sourceId);
      const baseColor = edge.grant
        ? new THREE.Color(EMPLOYEE_NODE_HEX)
        : new THREE.Color(sourceNode?.color || "#7c9aff");
      const mat = new THREE.LineBasicMaterial({
        color: baseColor,
        transparent: true,
        opacity: edge.grant ? 0.24 : 0.42,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      });
      const line = new THREE.Line(geo, mat);
      edgeGroup.add(line);
      edgeObjects.push({
        sourceId: edge.sourceId,
        targetId: edge.targetId,
        grant: edge.grant,
        line,
        positions,
        mat,
        phaseOffset: (idx * 0.237) % 1,
        baseColor,
      });
    });
    scene.add(edgeGroup);

    // 6. GPU 流光脉冲粒子束（沿所有引用/授权弧线持续穿梭的光点）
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
      size: 9.5,
      map: glowTexture,
      vertexColors: true,
      transparent: true,
      opacity: 0.92,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      sizeAttenuation: true,
    });
    const particlePoints = new THREE.Points(particleGeo, particleMat);
    scene.add(particlePoints);

    // 7. 鼠标射线检测 + 点击区分拖拽
    const raycaster = new THREE.Raycaster();
    const pointer = new THREE.Vector2(-10, -10);
    let pointerDownPos: { x: number; y: number } | null = null;
    let isPointerInside = false;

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
      flyTargetRef.current = null; // 用户开始手动操作时立即交还相机控制权
      pointerDownPos = { x: event.clientX, y: event.clientY };
      updatePointer(event);
    };

    const onPointerMove = (event: PointerEvent) => {
      isPointerInside = true;
      updatePointer(event);
      if (pointerDownPos) return;
      const hitId = pickNode();
      renderer.domElement.style.cursor = hitId ? "pointer" : "grab";
      if (hoverRef.current !== hitId) {
        setHoverId(hitId);
      }
    };

    const onPointerLeave = () => {
      isPointerInside = false;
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

    // 响应容器尺寸变化
    const resize = () => {
      const w = host.clientWidth || 720;
      const h = host.clientHeight || 460;
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h, false);
    };
    const resizeObserver = new ResizeObserver(resize);
    resizeObserver.observe(host);

    // ==================== 60fps 主渲染与形变循环 ====================
    let rafId = 0;
    let lastTime = performance.now();
    let elapsed = 0;
    let sphereOpacity = modeRef.current === "sphere" ? 1 : 0;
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
      elapsed += dt;

      const curMode = modeRef.current;
      const morphLerp = 1 - Math.exp(-dt * 6.5);

      // 1. 相机自动旋转与平滑飞入插值
      const fly = flyTargetRef.current;
      if (fly) {
        controls.autoRotate = false;
        const camLerp = 1 - Math.exp(-dt * 5.2);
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
          autoRotateRef.current && !hoverRef.current && curMode !== "cluster";
      }
      controls.update();

      // 2. 舞台视觉元素淡入淡出
      const targetSphereOp = curMode === "sphere" ? 1 : 0;
      sphereOpacity += (targetSphereOp - sphereOpacity) * morphLerp;
      sphereGroup.visible = sphereOpacity > 0.01;
      if (sphereGroup.visible) {
        const glass = sphereGroup.getObjectByName("sphere-glass") as
          | THREE.Mesh
          | undefined;
        if (glass) {
          (glass.material as THREE.ShaderMaterial).uniforms.uOpacity.value =
            sphereOpacity;
        }
        const wire = sphereGroup.getObjectByName("sphere-wire") as
          | THREE.LineSegments
          | undefined;
        if (wire) {
          (wire.material as THREE.LineBasicMaterial).opacity =
            0.145 * sphereOpacity;
        }
        const eq = sphereGroup.getObjectByName("sphere-equator") as
          | THREE.Line
          | undefined;
        if (eq) {
          (eq.material as THREE.LineBasicMaterial).opacity =
            0.38 * sphereOpacity;
        }
        const outer = sphereGroup.getObjectByName("sphere-outer-ring") as
          | THREE.Line
          | undefined;
        if (outer) {
          (outer.material as THREE.LineBasicMaterial).opacity =
            0.13 * sphereOpacity;
          outer.rotation.z += dt * 0.06;
        }
      }

      const targetClusterOp = curMode === "cluster" ? 1 : 0;
      clusterOpacity += (targetClusterOp - clusterOpacity) * morphLerp;
      clusterGroup.visible = clusterOpacity > 0.01;
      if (clusterGroup.visible) {
        const activeCat = focusCategoryRef.current;
        for (const cv of clusterVisuals) {
          const catMatch = !activeCat || activeCat === cv.category;
          const mult = catMatch ? 1 : 0.22;
          cv.discMat.opacity = 0.075 * clusterOpacity * mult;
          cv.ringMat.opacity = 0.42 * clusterOpacity * mult;
          cv.outerMat.opacity = 0.14 * clusterOpacity * mult;
        }
      }

      // 深空星尘缓慢微旋
      starfield.rotation.y += dt * 0.018;
      starfield.rotation.x += dt * 0.006;

      // 3. 确定当前高亮焦点（悬停 > 锁定 > 外部选中 > 分类聚焦）
      const activeFocusId =
        hoverRef.current ?? pinnedRef.current ?? selectedNoteRef.current;
      const focusNode = activeFocusId
        ? graph.nodeMap.get(activeFocusId)
        : undefined;
      const activeCat = focusCategoryRef.current;

      // 4. 更新每个节点位置（三模式平滑形变）+ 自转 + 高亮视觉
      const canvasW = host.clientWidth || 720;
      const canvasH = host.clientHeight || 460;

      for (const obj of nodeObjects.values()) {
        const targetPos = obj.node.positions[curMode];
        obj.current.x += (targetPos.x - obj.current.x) * morphLerp;
        obj.current.y += (targetPos.y - obj.current.y) * morphLerp;
        obj.current.z += (targetPos.z - obj.current.z) * morphLerp;
        currentPosRef.current.set(obj.node.id, obj.current.clone());

        // 轻微漂浮呼吸（星云模式下更具生命力）
        const bob =
          curMode === "nebula"
            ? Math.sin(elapsed * 1.4 + obj.current.x * 0.04) * 1.6
            : 0;
        obj.group.position.set(obj.current.x, obj.current.y + bob, obj.current.z);

        if (obj.node.kind === "employee") {
          obj.coreMesh.rotation.y += dt * 0.9;
          obj.coreMesh.rotation.x += dt * 0.35;
          obj.ringMesh.rotation.z -= dt * 0.55;
        } else {
          // 笔记外光环始终朝向相机
          obj.ringMesh.quaternion.copy(camera.quaternion);
        }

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

        const targetScale = isSelf ? 1.42 : related ? 1.0 : 0.78;
        const s = obj.group.scale.x + (targetScale - obj.group.scale.x) * morphLerp;
        obj.group.scale.setScalar(s);

        obj.coreMat.opacity = isSelf ? 1 : related ? 0.95 : 0.24;
        obj.coreMat.emissiveIntensity = isSelf
          ? 1.85
          : related
            ? obj.node.kind === "employee"
              ? 1.2
              : 0.9
            : 0.25;
        obj.ringMat.opacity = isSelf
          ? 0.92
          : related
            ? obj.node.kind === "employee"
              ? 0.55
              : 0.38
            : 0.08;
        obj.glowMat.opacity = isSelf
          ? 0.88
          : related
            ? obj.node.kind === "employee"
              ? 0.54
              : 0.42
            : 0.06;

        // 同步更新 2D 锐利中文 HUD 标签位置
        const labelEl = labelRefs.current.get(obj.node.id);
        if (labelEl) {
          projVec.copy(obj.group.position);
          projVec.project(camera);
          const behind = projVec.z > 1 || projVec.z < -1;
          if (behind) {
            labelEl.style.opacity = "0";
          } else {
            const sx = (projVec.x * 0.5 + 0.5) * canvasW;
            const sy = (-projVec.y * 0.5 + 0.5) * canvasH;
            // 深度系数：球体背侧标签更克制，前侧更清晰
            const distToCam = camera.position.distanceTo(obj.group.position);
            const depthNorm = THREE.MathUtils.clamp(
              1 - (distToCam - 180) / 420,
              0.28,
              1,
            );
            const finalOp = isSelf
              ? 1
              : related
                ? curMode === "cluster"
                  ? 0.94
                  : 0.35 + depthNorm * 0.65
                : 0.14;
            labelEl.style.transform = `translate3d(${sx.toFixed(1)}px, ${(sy + (obj.node.kind === "employee" ? 18 : 15)).toFixed(1)}px, 0) translate(-50%, 0)`;
            labelEl.style.opacity = finalOp.toFixed(3);
            labelEl.dataset.active = isSelf ? "true" : "false";
          }
        }
      }

      // 5. 同步更新分类星团标题 HUD（仅 cluster 模式显示）
      for (const c of graph.clusters) {
        const el = clusterLabelRefs.current.get(c.category);
        if (!el) continue;
        if (clusterOpacity < 0.05) {
          el.style.opacity = "0";
          continue;
        }
        projVec.set(c.center.x, c.center.y + c.radius + 10, c.center.z);
        projVec.project(camera);
        if (projVec.z > 1 || projVec.z < -1) {
          el.style.opacity = "0";
        } else {
          const sx = (projVec.x * 0.5 + 0.5) * canvasW;
          const sy = (-projVec.y * 0.5 + 0.5) * canvasH;
          const catMatch = !activeCat || activeCat === c.category;
          el.style.transform = `translate3d(${sx.toFixed(1)}px, ${sy.toFixed(1)}px, 0) translate(-50%, -100%)`;
          el.style.opacity = (clusterOpacity * (catMatch ? 0.95 : 0.24)).toFixed(3);
        }
      }

      // 6. 逐帧更新 3D 贝塞尔曲线与沿曲线高速流动的发光粒子束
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
        const edgeDimmed = (Boolean(focusNode) || Boolean(activeCat)) && !edgeActive;

        edge.mat.opacity = edgeActive
          ? 0.88
          : edgeDimmed
            ? 0.055
            : edge.grant
              ? 0.24
              : 0.42;

        // 更新该边上的流光能量粒子坐标与亮度
        const speed = edgeActive ? 0.42 : edge.grant ? 0.19 : 0.24;
        for (let k = 0; k < PARTICLES_PER_EDGE; k++) {
          const t = (elapsed * speed + edge.phaseOffset + k / PARTICLES_PER_EDGE) % 1;
          const inv = 1 - t;
          const px = inv * inv * a.x + 2 * inv * t * ctrl.x + t * t * b.x;
          const py = inv * inv * a.y + 2 * inv * t * ctrl.y + t * t * b.y;
          const pz = inv * inv * a.z + 2 * inv * t * ctrl.z + t * t * b.z;

          const pBase = pIdx * 3;
          particlePositions[pBase] = px;
          particlePositions[pBase + 1] = py;
          particlePositions[pBase + 2] = pz;

          const brightness = edgeActive ? 1.15 : edgeDimmed ? 0.08 : 0.68;
          tmpColor.copy(edge.baseColor).lerp(new THREE.Color("#ffffff"), edgeActive ? 0.55 : 0.25);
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
        if (obj instanceof THREE.Mesh || obj instanceof THREE.Line || obj instanceof THREE.Points) {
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
      glowTexture.dispose();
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
    const nextLen = THREE.MathUtils.clamp(offset.length() * factor, 115, 800);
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

      <div ref={stageRef} className="workspace-kgraph__stage workspace-kgraph__stage--webgl">
        {/* Three.js WebGL 渲染画布 */}
        <div ref={canvasHostRef} className="workspace-kgraph__canvas-host" />

        {/* 2D 锐利中文 HUD 叠加层（不受模糊影响，零锯齿） */}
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

        {/* 左上角三模式丝滑切换悬浮胶囊 */}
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

        {/* 右上角悬停/聚焦节点详情速览卡 */}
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

        {/* 左下角浮动图例 + 分类快速聚焦色点 */}
        <div className="workspace-kgraph__legend workspace-kgraph__legend--floating">
          <span>
            <i aria-hidden="true" />
            笔记引用
          </span>
          <span>
            <i className="grant" aria-hidden="true" />
            员工授权
          </span>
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
                    <em style={{ background: c.color }} />
                    <span>{c.category}</span>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* 右下角控制栏 */}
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
