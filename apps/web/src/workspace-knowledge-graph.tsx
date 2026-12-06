import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  AimOutlined,
  CaretRightOutlined,
  MinusOutlined,
  PauseOutlined,
  PlusOutlined,
} from "@ant-design/icons";
import { Button, Empty, Select } from "antd";
import {
  buildOrbitalRingPaths,
  buildSphereArcGeometry,
  buildSphereStardustPoints,
  buildSphereWireframePaths,
  fibonacciSpherePoint,
  projectSpherePoint,
  rotateSpherePoint,
  targetAnglesForPoint,
  type SphereAngles,
  type Vec3,
} from "./workspace-knowledge-sphere";
import "./workspace-knowledge-graph.css";

interface GraphNote {
  id: string;
  title: string;
  employeeIds: string[];
}
interface Employee {
  id: string;
  name: string;
}
interface Link {
  sourceId: string;
  targetId: string;
}
interface Props {
  compact?: boolean;
  notes: GraphNote[];
  links: Link[];
  employees: Employee[];
  selectedNoteId?: string;
  onSelectNote: (id: string) => void;
  hideLocator?: boolean;
  locateNodeId?: string;
  onLocateNodeChange?: (id?: string) => void;
}
type Vertex = {
  id: string;
  label: string;
  kind: "note" | "employee";
  neighbors: Set<string>;
  sphere: Vec3;
};
type Edge = { from: Vertex; to: Vertex; grant: boolean };

const DEFAULT_ANGLES: SphereAngles = { yaw: 0.35, pitch: 0.24 };
const PITCH_LIMIT = 1.25;

/** 估算节点标签文本宽度（像素），用于精准贴合渲染 HUD 毛玻璃微胶囊背板。 */
function estimateLabelWidth(label: string, compact: boolean): number {
  const fontSize = compact ? 10.5 : 12;
  let units = 0;
  for (const ch of label) {
    units += ch.charCodeAt(0) > 255 ? 1 : 0.58;
  }
  return Math.max(compact ? 38 : 48, Math.ceil(units * fontSize + (compact ? 14 : 20)));
}

function normalizeAngleDelta(target: number, current: number) {
  let diff = (target - current) % (Math.PI * 2);
  if (diff > Math.PI) diff -= Math.PI * 2;
  if (diff < -Math.PI) diff += Math.PI * 2;
  return diff;
}

function previewData(notes: GraphNote[], links: Link[], employees: Employee[]) {
  const noteIds = new Set(notes.map((note) => note.id));
  const staffIds = new Set(employees.map((employee) => employee.id));
  const grantedNotes = new Set<string>();
  const grantedStaff = new Set<string>();
  for (const note of notes) {
    for (const id of note.employeeIds) {
      if (!staffIds.has(id)) continue;
      grantedNotes.add(note.id);
      grantedStaff.add(id);
    }
  }
  const references = links.filter(
    ({ sourceId, targetId }) =>
      sourceId !== targetId && noteIds.has(sourceId) && noteIds.has(targetId),
  );
  const chosen = new Set<string>();
  const add = (id: string) => {
    if (chosen.size < 4) chosen.add(id);
  };
  // 尽量同时保留引用关系与授权关系，即使近期笔记相互独立。
  const first =
    references.find(
      (link) =>
        grantedNotes.has(link.sourceId) || grantedNotes.has(link.targetId),
    ) ?? references[0];
  if (first) {
    add(first.sourceId);
    add(first.targetId);
  }
  if (![...chosen].some((id) => grantedNotes.has(id))) {
    const granted = notes.find((note) => grantedNotes.has(note.id));
    if (granted) add(granted.id);
  }
  for (const { sourceId, targetId } of references) {
    if (chosen.size === 4) break;
    if (chosen.has(sourceId) || chosen.has(targetId)) {
      add(sourceId);
      add(targetId);
    }
  }
  for (const note of notes) {
    if (chosen.size === 4) break;
    add(note.id);
  }
  const shown = notes.filter((note) => chosen.has(note.id));
  const readers = new Set(shown.flatMap((note) => note.employeeIds));
  return {
    notes: shown,
    links: references.filter(
      (link) => chosen.has(link.sourceId) && chosen.has(link.targetId),
    ),
    employees: employees
      .filter((employee) => readers.has(employee.id))
      .slice(0, 2),
    totalEmployees: grantedStaff.size,
  };
}

// 按连通度数排序后使用广度优先遍历顺序，并映射到三维斐波那契球面。
function layoutGraph(
  notes: GraphNote[],
  links: Link[],
  employees: Employee[],
) {
  const vertices = new Map<string, Vertex>();
  const edges: Edge[] = [];
  const employeeNames = new Map(employees.map((item) => [item.id, item.name]));

  function add(id: string, label: string, kind: Vertex["kind"]) {
    if (!vertices.has(id)) {
      vertices.set(id, {
        id,
        label,
        kind,
        neighbors: new Set(),
        sphere: { x: 0, y: 0, z: 1 },
      });
    }
  }
  function connect(a: string, b: string, grant: boolean) {
    const from = vertices.get(a);
    const to = vertices.get(b);
    if (!from || !to || a === b) return;
    from.neighbors.add(b);
    to.neighbors.add(a);
    edges.push({ from, to, grant });
  }

  for (const note of notes) add(note.id, note.title, "note");
  for (const { sourceId, targetId } of links)
    connect(sourceId, targetId, false);
  for (const note of notes) {
    for (const id of new Set(note.employeeIds)) {
      const name = employeeNames.get(id);
      if (name === undefined) continue;
      const key = "employee:" + id;
      add(key, name, "employee");
      connect(note.id, key, true);
    }
  }

  const sorted = [...vertices.values()].sort(
    (a, b) =>
      b.neighbors.size - a.neighbors.size ||
      a.label.localeCompare(b.label, "zh-CN") ||
      a.id.localeCompare(b.id),
  );
  const ordered: Vertex[] = [];
  const seen = new Set<string>();
  for (const root of sorted) {
    if (seen.has(root.id)) continue;
    seen.add(root.id);
    const queue = [root];
    while (queue.length) {
      const current = queue.shift()!;
      ordered.push(current);
      const nextNeighbors = [...current.neighbors]
        .filter((id) => !seen.has(id))
        .map((id) => vertices.get(id)!)
        .sort(
          (a, b) =>
            b.neighbors.size - a.neighbors.size ||
            a.label.localeCompare(b.label, "zh-CN"),
        );
      for (const next of nextNeighbors) {
        seen.add(next.id);
        queue.push(next);
      }
    }
  }

  ordered.forEach((vertex, index) => {
    vertex.sphere = fibonacciSpherePoint(index, ordered.length);
  });

  return { vertices, edges };
}

export function WorkspaceKnowledgeGraph({
  compact = false,
  notes,
  links,
  employees,
  selectedNoteId,
  onSelectNote,
  hideLocator = false,
  locateNodeId,
  onLocateNodeChange,
}: Props) {
  const preview = useMemo(
    () => (compact ? previewData(notes, links, employees) : undefined),
    [compact, notes, links, employees],
  );
  const graph = useMemo(
    () =>
      preview
        ? layoutGraph(preview.notes, preview.links, preview.employees)
        : layoutGraph(notes, links, employees),
    [preview, notes, links, employees],
  );
  const clipId = useId().replace(/:/g, "");
  const viewport = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 640, height: 390 });
  const [viewZoom, setViewZoom] = useState(1);
  const [angles, setAngles] = useState<SphereAngles>(DEFAULT_ANGLES);
  const [pulseClock, setPulseClock] = useState(0);
  const [autoRotate, setAutoRotate] = useState(() =>
    typeof window !== "undefined" && window.matchMedia
      ? !window.matchMedia("(prefers-reduced-motion: reduce)").matches
      : true,
  );
  const reducedMotion = useMemo(
    () =>
      typeof window !== "undefined" && window.matchMedia
        ? window.matchMedia("(prefers-reduced-motion: reduce)").matches
        : false,
    [],
  );
  const [pinned, setPinned] = useState<string>();
  const [hover, setHover] = useState<string>();

  const hoverRef = useRef<string | undefined>(undefined);
  hoverRef.current = hover;
  const autoRotateRef = useRef(autoRotate);
  autoRotateRef.current = autoRotate;
  const dragRef = useRef<{
    pointerId: number;
    lastX: number;
    lastY: number;
    lastTime: number;
  } | null>(null);
  const velocityRef = useRef<SphereAngles>({ yaw: 0, pitch: 0 });
  const targetAnglesRef = useRef<SphereAngles | null>(null);

  const selected =
    graph.vertices.get(pinned ?? "") ??
    graph.vertices.get(selectedNoteId ?? "");
  const focus = graph.vertices.get(hover ?? "") ?? selected;
  const options = useMemo(
    () =>
      [...graph.vertices.values()].map((v) => ({
        value: v.id,
        label: (v.kind === "employee" ? "员工 · " : "笔记 · ") + v.label,
      })),
    [graph],
  );
  const hasNotes = notes.length > 0;

  useLayoutEffect(() => {
    const el = viewport.current;
    if (!el) return;
    const resize = () =>
      setSize({
        width: el.clientWidth || (compact ? 300 : 640),
        height: el.clientHeight || (compact ? 145 : 390),
      });
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(el);
    return () => observer.disconnect();
  }, [hasNotes, compact]);

  // 驱动球体持续自旋转、拖拽惯性滑行、定位平滑插值及弧线能量流光
  useEffect(() => {
    if (!hasNotes) return;
    let rafId = 0;
    let lastTime = performance.now();
    let lastPulsePaint = lastTime;

    const tick = (now: number) => {
      const dt = Math.min(0.05, Math.max(0.001, (now - lastTime) / 1000));
      lastTime = now;

      if (typeof document === "undefined" || !document.hidden) {
        if (!compact && !reducedMotion && now - lastPulsePaint >= 33) {
          const pulseDt = Math.min(0.1, (now - lastPulsePaint) / 1000);
          lastPulsePaint = now;
          setPulseClock((prev) => (prev + pulseDt * 0.28) % 1000);
        }
        const target = targetAnglesRef.current;
        if (target) {
          const factor = 1 - Math.exp(-dt * 7);
          setAngles((prev) => {
            const dyaw = normalizeAngleDelta(target.yaw, prev.yaw);
            const dpitch = target.pitch - prev.pitch;
            if (Math.abs(dyaw) < 0.002 && Math.abs(dpitch) < 0.002) {
              targetAnglesRef.current = null;
              return { yaw: target.yaw, pitch: target.pitch };
            }
            return {
              yaw: prev.yaw + dyaw * factor,
              pitch: prev.pitch + dpitch * factor,
            };
          });
        } else if (!dragRef.current) {
          const vel = velocityRef.current;
          const hasInertia =
            Math.abs(vel.yaw) > 0.005 || Math.abs(vel.pitch) > 0.005;
          const shouldSpin = autoRotateRef.current && !hoverRef.current;

          if (hasInertia || shouldSpin) {
            const spinRate = compact ? 0.16 : 0.19;
            const dYaw =
              (shouldSpin ? spinRate : 0) * dt + vel.yaw * dt;
            const dPitch = vel.pitch * dt;
            if (hasInertia) {
              const damping = Math.exp(-dt * 5.5);
              velocityRef.current = {
                yaw: vel.yaw * damping,
                pitch: vel.pitch * damping,
              };
            } else {
              velocityRef.current = { yaw: 0, pitch: 0 };
            }
            setAngles((prev) => ({
              yaw: prev.yaw + dYaw,
              pitch: Math.max(
                -PITCH_LIMIT,
                Math.min(PITCH_LIMIT, prev.pitch + dPitch),
              ),
            }));
          }
        }
      }

      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [hasNotes, compact, reducedMotion]);

  function locate(id?: string) {
    setPinned(id);
    onLocateNodeChange?.(id);
    setHover(undefined);
    velocityRef.current = { yaw: 0, pitch: 0 };
    const node = id && graph.vertices.get(id);
    if (!node) {
      setViewZoom(1);
      targetAnglesRef.current = { ...DEFAULT_ANGLES };
      setAutoRotate(true);
      return;
    }
    setViewZoom(1.15);
    targetAnglesRef.current = targetAnglesForPoint(node.sphere);
  }

  // 当顶栏外部定位选择器变更目标节点时，同步平滑旋转至该节点。
  const lastExternalLocate = useRef<string | undefined>(locateNodeId);
  useEffect(() => {
    if (lastExternalLocate.current === locateNodeId) return;
    lastExternalLocate.current = locateNodeId;
    setPinned(locateNodeId);
    setHover(undefined);
    velocityRef.current = { yaw: 0, pitch: 0 };
    const node = locateNodeId && graph.vertices.get(locateNodeId);
    if (!node) {
      setViewZoom(1);
      targetAnglesRef.current = { ...DEFAULT_ANGLES };
      setAutoRotate(true);
      return;
    }
    setViewZoom(1.15);
    targetAnglesRef.current = targetAnglesForPoint(node.sphere);
  }, [locateNodeId, graph.vertices]);

  function zoom(factor: number) {
    setViewZoom((z) => Math.max(0.5, Math.min(3, Number((z * factor).toFixed(4)))));
  }

  function choose(v: Vertex) {
    if (v.kind === "employee")
      setPinned((prev) => (prev === v.id ? undefined : v.id));
    else {
      setPinned(undefined);
      onSelectNote(v.id);
    }
  }

  const baseRadius = useMemo(() => {
    const minDim = Math.min(size.width, size.height);
    if (compact) return Math.max(38, Math.min(minDim * 0.34, 56));
    return Math.max(108, Math.min(minDim * 0.37, 232));
  }, [size.width, size.height, compact]);

  const projectedMap = useMemo(() => {
    const map = new Map<
      string,
      ReturnType<typeof projectSpherePoint> & { vertex: Vertex }
    >();
    for (const v of graph.vertices.values()) {
      const rotated = rotateSpherePoint(v.sphere, angles.yaw, angles.pitch);
      const projected = projectSpherePoint(rotated, baseRadius);
      map.set(v.id, { ...projected, vertex: v });
    }
    return map;
  }, [graph.vertices, angles.yaw, angles.pitch, baseRadius]);

  const wireframe = useMemo(
    () => buildSphereWireframePaths(angles.yaw, angles.pitch, baseRadius),
    [angles.yaw, angles.pitch, baseRadius],
  );

  // 两道倾斜外环星轨（区分前后半球遮挡），赋予知识星球深空天体纵深感
  const orbitalRings = useMemo(() => {
    const primary = buildOrbitalRingPaths(
      angles.yaw,
      angles.pitch,
      baseRadius,
      compact ? 1.13 : 1.15,
      0.38,
      -0.24,
    );
    const secondary = compact
      ? { front: [], back: [] }
      : buildOrbitalRingPaths(
          angles.yaw * 0.85,
          angles.pitch,
          baseRadius,
          1.22,
          -0.46,
          0.32,
        );
    return { primary, secondary };
  }, [angles.yaw, angles.pitch, baseRadius, compact]);

  // 球面微尘星云点阵（随球体 3D 同步自转并按前后景深分层）
  const stardustBase = useMemo(
    () => buildSphereStardustPoints(compact ? 28 : 88),
    [compact],
  );
  const stardust = useMemo(() => {
    const front: Array<{ px: number; py: number; r: number; opacity: number }> =
      [];
    const back: Array<{ px: number; py: number; r: number; opacity: number }> =
      [];
    stardustBase.forEach((pt, idx) => {
      const rotated = rotateSpherePoint(pt, angles.yaw, angles.pitch);
      const proj = projectSpherePoint(rotated, baseRadius);
      const item = {
        px: Number(proj.px.toFixed(1)),
        py: Number(proj.py.toFixed(1)),
        r: Number(((idx % 5 === 0 ? 1.45 : 0.9) * proj.scale).toFixed(2)),
        opacity: Number(
          (proj.z >= 0 ? 0.16 + proj.depth * 0.44 : 0.06 + proj.depth * 0.14).toFixed(3),
        ),
      };
      if (proj.z >= 0) front.push(item);
      else back.push(item);
    });
    return { front, back };
  }, [stardustBase, angles.yaw, angles.pitch, baseRadius]);

  const sortedNodes = useMemo(
    () => [...projectedMap.values()].sort((a, b) => a.z - b.z),
    [projectedMap],
  );

  const sortedEdges = useMemo(
    () =>
      graph.edges
        .map((edge, idx) => {
          const fromProj = projectedMap.get(edge.from.id)!;
          const toProj = projectedMap.get(edge.to.id)!;
          const pulseT = compact
            ? undefined
            : (pulseClock + idx * 0.37) % 1;
          const arc = buildSphereArcGeometry(
            edge.from.sphere,
            edge.to.sphere,
            angles.yaw,
            angles.pitch,
            baseRadius,
            pulseT,
          );
          return {
            ...edge,
            fromProj,
            toProj,
            arcPath: arc.path,
            zMid: arc.zMid,
            pulse: arc.pulse,
          };
        })
        .sort((a, b) => a.zMid - b.zMid),
    [graph.edges, projectedMap, angles.yaw, angles.pitch, baseRadius, pulseClock, compact],
  );

  if (!notes.length)
    return (
      <Empty
        image={Empty.PRESENTED_IMAGE_SIMPLE}
        description="添加第一篇笔记后即可查看知识图谱"
      />
    );

  const labelLimit = compact ? 6 : 10;

  return (
    <section
      className={`workspace-kgraph${compact ? " workspace-kgraph--compact" : ""}`}
      aria-label={compact ? "知识图谱速览" : "知识图谱"}
    >
      {!compact && !hideLocator && (
        <Select
          className="workspace-kgraph__locator"
          variant="borderless"
          aria-label="定位图谱节点"
          placeholder="定位笔记或员工"
          allowClear
          showSearch={{ optionFilterProp: "label" }}
          value={pinned}
          options={options}
          onChange={locate}
        />
      )}
      <div
        className="workspace-kgraph__stage"
        ref={viewport}
        onWheel={(e) => {
          if (compact) return;
          e.preventDefault();
          zoom(e.deltaY < 0 ? 1.12 : 1 / 1.12);
        }}
      >
        <svg
          width="100%"
          height="100%"
          role="group"
          aria-label={
            compact
              ? "笔记引用和员工授权关系"
              : "笔记引用和员工授权关系，可拖动旋转三维球体"
          }
          onPointerDown={(e) => {
            if (
              compact ||
              e.button !== 0 ||
              (e.target as Element).closest("[data-vertex]")
            )
              return;
            targetAnglesRef.current = null;
            velocityRef.current = { yaw: 0, pitch: 0 };
            dragRef.current = {
              pointerId: e.pointerId,
              lastX: e.clientX,
              lastY: e.clientY,
              lastTime: performance.now(),
            };
            e.currentTarget.setPointerCapture(e.pointerId);
          }}
          onPointerMove={(e) => {
            const d = dragRef.current;
            if (!d || d.pointerId !== e.pointerId) return;
            const now = performance.now();
            const dt = Math.max(0.008, (now - d.lastTime) / 1000);
            const dx = e.clientX - d.lastX;
            const dy = e.clientY - d.lastY;
            const dYaw = dx * 0.0075;
            const dPitch = -dy * 0.0075;
            d.lastX = e.clientX;
            d.lastY = e.clientY;
            d.lastTime = now;
            velocityRef.current = {
              yaw: Math.max(-4, Math.min(4, dYaw / dt)),
              pitch: Math.max(-3, Math.min(3, dPitch / dt)),
            };
            setAngles((prev) => ({
              yaw: prev.yaw + dYaw,
              pitch: Math.max(
                -PITCH_LIMIT,
                Math.min(PITCH_LIMIT, prev.pitch + dPitch),
              ),
            }));
          }}
          onPointerUp={(e) => {
            if (dragRef.current?.pointerId === e.pointerId)
              dragRef.current = null;
          }}
          onLostPointerCapture={() => {
            dragRef.current = null;
          }}
        >
          <defs>
            <marker
              id={clipId + "-arrow"}
              viewBox="0 0 8 8"
              refX="7"
              refY="4"
              markerWidth="6"
              markerHeight="6"
              orient="auto"
            >
              <path d="M0 0 L8 4 L0 8z" fill="currentColor" />
            </marker>
            <filter
              id={clipId + "-soft-glow"}
              x="-50%"
              y="-50%"
              width="200%"
              height="200%"
            >
              <feGaussianBlur stdDeviation="3.2" result="blur" />
              <feMerge>
                <feMergeNode in="blur" />
                <feMergeNode in="SourceGraphic" />
              </feMerge>
            </filter>
            {/* 球体外围深空大气散射光晕 */}
            <radialGradient
              id={clipId + "-sphere-atmosphere"}
              cx="50%"
              cy="50%"
              r="50%"
            >
              <stop offset="68%" stopColor="#4f74ff" stopOpacity="0" />
              <stop offset="84%" stopColor="#4f74ff" stopOpacity="0.12" />
              <stop offset="93%" stopColor="#38d9e8" stopOpacity="0.06" />
              <stop offset="100%" stopColor="#38d9e8" stopOpacity="0" />
            </radialGradient>
            {/* 玻璃星体暗空深度本体 */}
            <radialGradient
              id={clipId + "-sphere-bg"}
              cx="34%"
              cy="28%"
              r="72%"
            >
              <stop offset="0%" stopColor="#6c8cff" stopOpacity="0.13" />
              <stop offset="32%" stopColor="#1b2642" stopOpacity="0.22" />
              <stop offset="72%" stopColor="#0d1324" stopOpacity="0.34" />
              <stop offset="94%" stopColor="#4f74ff" stopOpacity="0.16" />
              <stop offset="100%" stopColor="#64d2ff" stopOpacity="0.24" />
            </radialGradient>
            {/* 球心若隐若现的量子星核微光 */}
            <radialGradient
              id={clipId + "-sphere-core"}
              cx="50%"
              cy="50%"
              r="50%"
            >
              <stop offset="0%" stopColor="#64d2ff" stopOpacity="0.16" />
              <stop offset="36%" stopColor="#5b7cfa" stopOpacity="0.07" />
              <stop offset="100%" stopColor="#5b7cfa" stopOpacity="0" />
            </radialGradient>
            {/* 菲涅耳冷蓝青球缘轮廓辉光 */}
            <radialGradient
              id={clipId + "-sphere-rim"}
              cx="50%"
              cy="50%"
              r="50%"
            >
              <stop offset="76%" stopColor="#5b7cfa" stopOpacity="0" />
              <stop offset="91%" stopColor="#5b7cfa" stopOpacity="0.09" />
              <stop offset="97%" stopColor="#64d2ff" stopOpacity="0.22" />
              <stop offset="100%" stopColor="#a5d8ff" stopOpacity="0.34" />
            </radialGradient>
            {/* 左上穹顶柔滑丝绸反射高光 */}
            <radialGradient
              id={clipId + "-sphere-sheen"}
              cx="28%"
              cy="22%"
              r="40%"
            >
              <stop offset="0%" stopColor="#dbe8ff" stopOpacity="0.18" />
              <stop offset="45%" stopColor="#8cb4ff" stopOpacity="0.045" />
              <stop offset="100%" stopColor="#ffffff" stopOpacity="0" />
            </radialGradient>
            {/* 节点星核内发光渐变 */}
            <radialGradient id={clipId + "-node-note-glow"} cx="50%" cy="50%" r="50%">
              <stop offset="0%" stopColor="#9db4ff" stopOpacity="0.48" />
              <stop offset="55%" stopColor="#5b7cfa" stopOpacity="0.16" />
              <stop offset="100%" stopColor="#5b7cfa" stopOpacity="0" />
            </radialGradient>
            <radialGradient id={clipId + "-node-emp-glow"} cx="50%" cy="50%" r="50%">
              <stop offset="0%" stopColor="#7ce8f5" stopOpacity="0.52" />
              <stop offset="55%" stopColor="#38c9d8" stopOpacity="0.18" />
              <stop offset="100%" stopColor="#38c9d8" stopOpacity="0" />
            </radialGradient>
          </defs>
          <g
            transform={`translate(${size.width / 2} ${size.height / 2}) scale(${viewZoom})`}
          >
            {/* Layer 1: 外层倾斜星轨环（后半段，位于球体背后） */}
            <g className="kgraph-sphere-shell" aria-hidden="true">
              {orbitalRings.secondary.back.map((d, idx) => (
                <path
                  key={`orb2-b-${idx}`}
                  className="kgraph-sphere-ring secondary back"
                  d={d}
                />
              ))}
              {orbitalRings.primary.back.map((d, idx) => (
                <path
                  key={`orb1-b-${idx}`}
                  className="kgraph-sphere-ring primary back"
                  d={d}
                />
              ))}

              {/* Layer 2: 大气辉光 + 全息深空玻璃球体 + 量子微光核心 */}
              <circle
                r={baseRadius * 1.18}
                fill={`url(#${clipId}-sphere-atmosphere)`}
              />
              <circle
                className="kgraph-sphere-orb"
                r={baseRadius}
                fill={`url(#${clipId}-sphere-bg)`}
              />
              <circle
                className="kgraph-sphere-core-glow"
                r={baseRadius * 0.54}
                fill={`url(#${clipId}-sphere-core)`}
              />
              <circle r={baseRadius} fill={`url(#${clipId}-sphere-rim)`} />
              <circle r={baseRadius} fill={`url(#${clipId}-sphere-sheen)`} />

              {/* Layer 3: 后半球星尘与经纬网格 */}
              {stardust.back.map((dot, idx) => (
                <circle
                  key={`sd-b-${idx}`}
                  className="kgraph-stardust back"
                  cx={dot.px}
                  cy={dot.py}
                  r={dot.r}
                  opacity={dot.opacity}
                />
              ))}
              {wireframe.back.map((d, idx) => (
                <path key={`b-${idx}`} className="kgraph-sphere-wire back" d={d} />
              ))}

              {/* Layer 4: 前半球经纬网格、赤道刻线与微尘星辉 */}
              {wireframe.front.map((d, idx) => (
                <path
                  key={`f-${idx}`}
                  className="kgraph-sphere-wire front"
                  d={d}
                />
              ))}
              {wireframe.equator && (
                <path
                  className="kgraph-sphere-wire equator"
                  d={wireframe.equator}
                />
              )}
              {stardust.front.map((dot, idx) => (
                <circle
                  key={`sd-f-${idx}`}
                  className="kgraph-stardust front"
                  cx={dot.px}
                  cy={dot.py}
                  r={dot.r}
                  opacity={dot.opacity}
                />
              ))}
              <circle
                className="kgraph-sphere-orbit"
                r={baseRadius * 1.07}
              />

              {/* Layer 5: 外层倾斜星轨环（前半段，从球体正前方环抱掠过） */}
              {orbitalRings.primary.front.map((d, idx) => (
                <path
                  key={`orb1-f-${idx}`}
                  className="kgraph-sphere-ring primary front"
                  d={d}
                />
              ))}
              {orbitalRings.secondary.front.map((d, idx) => (
                <path
                  key={`orb2-f-${idx}`}
                  className="kgraph-sphere-ring secondary front"
                  d={d}
                />
              ))}
            </g>

            {/* Layer 6: 贴合球面微微拱起的三维大圆弧线连线 + 能量流光脉冲微粒 */}
            {sortedEdges.map(({ from, to, grant, arcPath, zMid, pulse }) => {
              const active = focus?.id === from.id || focus?.id === to.id;
              const depthFactor = Math.max(
                0.22,
                Math.min(1, 0.34 + ((zMid + 1) / 2) * 0.66),
              );
              const edgeOpacity = active
                ? 1
                : focus
                  ? 0.2 * depthFactor
                  : depthFactor * 0.92;

              return (
                <g
                  key={from.id + ":" + to.id}
                  className={
                    "kgraph-edge-group" +
                    (grant ? " grant" : "") +
                    (active ? " active" : "")
                  }
                  opacity={Number(edgeOpacity.toFixed(3))}
                >
                  <path
                    className={
                      "kgraph-edge-glow" +
                      (grant ? " grant" : "") +
                      (active ? " active" : "")
                    }
                    d={arcPath}
                  />
                  <path
                    className={
                      "kgraph-edge" +
                      (grant ? " grant" : "") +
                      (active ? " active" : "")
                    }
                    d={arcPath}
                    markerEnd={grant ? undefined : `url(#${clipId}-arrow)`}
                  />
                  {pulse && (
                    <g
                      className="kgraph-edge-pulse"
                      transform={`translate(${pulse.px.toFixed(1)} ${pulse.py.toFixed(1)})`}
                    >
                      <circle
                        className="kgraph-edge-pulse-halo"
                        r={Number(((active ? 5.6 : 4) * pulse.scale).toFixed(2))}
                      />
                      <circle
                        className="kgraph-edge-pulse-dot"
                        r={Number(((active ? 2.3 : 1.7) * pulse.scale).toFixed(2))}
                      />
                    </g>
                  )}
                </g>
              );
            })}

            {/* Layer 7: 发光星核节点按深度 z 从后向前绘制，附 HUD 毛玻璃标签胶囊 */}
            {sortedNodes.map((proj) => {
              const v = proj.vertex;
              const isSelected = selected?.id === v.id;
              const isHovered = hover === v.id;
              const isActive = isSelected || isHovered;
              const related =
                !focus || focus.id === v.id || focus.neighbors.has(v.id);
              const short = Array.from(v.label);
              const displayLabel =
                short.length > labelLimit
                  ? short.slice(0, labelLimit - 1).join("") + "…"
                  : v.label;
              const pillWidth = estimateLabelWidth(displayLabel, compact);
              const pillHeight = compact ? 18 : 22;
              const labelY = compact ? 23 : 33;
              const depthOpacity = 0.42 + 0.58 * proj.depth;
              const nodeOpacity = isActive
                ? 1
                : related
                  ? depthOpacity
                  : depthOpacity * 0.36;
              const outerR = compact ? 10 : v.kind === "note" ? 16 : 17.5;
              const glowFill =
                v.kind === "note"
                  ? `url(#${clipId}-node-note-glow)`
                  : `url(#${clipId}-node-emp-glow)`;

              return (
                <g
                  key={v.id}
                  data-vertex={v.id}
                  transform={`translate(${proj.px} ${proj.py}) scale(${proj.scale})`}
                  style={{ opacity: Number(nodeOpacity.toFixed(3)) }}
                  className={
                    "kgraph-node " +
                    v.kind +
                    (isSelected ? " selected" : "") +
                    (isHovered ? " hovered" : "") +
                    (related ? "" : " muted")
                  }
                  role="button"
                  tabIndex={0}
                  aria-pressed={
                    v.kind === "employee" ? isSelected : undefined
                  }
                  aria-label={
                    (v.kind === "note" ? "打开笔记 " : "查看授权员工 ") +
                    v.label
                  }
                  onMouseEnter={() => setHover(v.id)}
                  onMouseLeave={() => setHover(undefined)}
                  onFocus={() => setHover(v.id)}
                  onBlur={() => setHover(undefined)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      choose(v);
                    }
                  }}
                  onClick={() => choose(v)}
                >
                  <title>{v.label}</title>
                  <circle className="kgraph-hit" r={compact ? 19 : 26} />
                  {/* 节点柔和星辉底晕 */}
                  <circle
                    className="kgraph-node-aura"
                    r={compact ? 15 : 26}
                    fill={glowFill}
                  />
                  {/* 悬停/选中脉冲扩散雷达环 */}
                  {isActive && !compact && (
                    <circle className="kgraph-pulse-ring" r={outerR + 4} />
                  )}
                  {/* 外圈精密能量轨环 */}
                  <circle
                    className="kgraph-orbit-arc"
                    r={outerR + (compact ? 2.5 : 4)}
                  />
                  <circle className="kgraph-halo" r={outerR} />
                  {v.kind === "note" ? (
                    <>
                      <circle
                        className="kgraph-core"
                        r={compact ? 4 : 6.4}
                        filter={
                          isActive ? `url(#${clipId}-soft-glow)` : undefined
                        }
                      />
                      <circle
                        className="kgraph-core-spark"
                        r={compact ? 1.5 : 2.3}
                      />
                    </>
                  ) : (
                    <>
                      <path
                        className="kgraph-emp-frame"
                        transform={compact ? "scale(.62)" : undefined}
                        d="M0 -11.5 11.5 0 0 11.5 -11.5 0Z"
                      />
                      <path
                        className="kgraph-core"
                        transform={compact ? "scale(.58)" : undefined}
                        filter={
                          isActive ? `url(#${clipId}-soft-glow)` : undefined
                        }
                        d="M0 -7.5 7.5 0 0 7.5 -7.5 0Z"
                      />
                      <circle
                        className="kgraph-core-spark"
                        r={compact ? 1.3 : 2}
                      />
                    </>
                  )}
                  {/* HUD 暗黑毛玻璃微胶囊标签背板 */}
                  <g className="kgraph-label-group">
                    <rect
                      className="kgraph-label-bg"
                      x={-pillWidth / 2}
                      y={labelY - pillHeight + (compact ? 4 : 5.5)}
                      width={pillWidth}
                      height={pillHeight}
                      rx={pillHeight / 2}
                    />
                    <text y={labelY} textAnchor="middle">
                      {displayLabel}
                    </text>
                  </g>
                </g>
              );
            })}
          </g>
        </svg>
        {!compact && (
          <>
            <div className="workspace-kgraph__legend workspace-kgraph__legend--floating">
              <span>
                <i aria-hidden="true" />
                笔记引用
              </span>
              <span>
                <i className="grant" aria-hidden="true" />
                员工授权
              </span>
            </div>
            <div className="workspace-kgraph__tools">
              <Button
                aria-label={autoRotate ? "暂停球体旋转" : "开启球体旋转"}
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
                onClick={() => zoom(1 / 1.4)}
              />
              <Button
                aria-label="放大图谱"
                title="放大"
                size="small"
                icon={<PlusOutlined />}
                onClick={() => zoom(1.4)}
              />
              <Button
                aria-label="图谱全览"
                title="图谱全览"
                size="small"
                icon={<AimOutlined />}
                onClick={() => {
                  locate();
                }}
              />
            </div>
          </>
        )}
      </div>
      {preview &&
        (preview.notes.length < notes.length ||
          preview.employees.length < preview.totalEmployees) && (
          <div className="workspace-kgraph__counts">
            {preview.notes.length < notes.length && (
              <span>
                已显示 {preview.notes.length} / 共 {notes.length} 篇
              </span>
            )}
            {preview.employees.length < preview.totalEmployees && (
              <span>
                员工 {preview.employees.length} / {preview.totalEmployees} 位
              </span>
            )}
          </div>
        )}
      {compact && (
        <div className="workspace-kgraph__legend">
          <span>
            <i aria-hidden="true" />
            笔记引用
          </span>
          <span>
            <i className="grant" aria-hidden="true" />
            员工授权
          </span>
        </div>
      )}
      {selected?.kind === "employee" && (
        <div className="workspace-kgraph__grants">
          <strong>{selected.label}可查阅</strong>
          {[...selected.neighbors].map((id) => (
            <button
              key={id}
              type="button"
              onClick={() => choose(graph.vertices.get(id)!)}
            >
              {graph.vertices.get(id)!.label}
            </button>
          ))}
        </div>
      )}
    </section>
  );
}
