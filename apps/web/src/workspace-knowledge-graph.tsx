import {
  lazy,
  Suspense,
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
  buildSphereArcGeometry,
  buildSphereWireframePaths,
  fibonacciSpherePoint,
  projectSpherePoint,
  rotateSpherePoint,
  targetAnglesForPoint,
  type SphereAngles,
  type Vec3,
} from "./workspace-knowledge-sphere";
import "./workspace-knowledge-graph.css";

const WorkspaceKnowledgeWebGL = lazy(
  () => import("./workspace-knowledge-webgl"),
);

interface GraphNote {
  id: string;
  title: string;
  employeeIds: string[];
  category?: string;
  tags?: string[];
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
  const [webglFallback, setWebglFallback] = useState(false);
  const [isLightTheme, setIsLightTheme] = useState(
    () =>
      typeof document !== "undefined" &&
      document.documentElement.dataset.theme === "light",
  );
  const useWebGL = !compact && !webglFallback;

  useEffect(() => {
    if (typeof document === "undefined") return;
    const sync = () =>
      setIsLightTheme(document.documentElement.dataset.theme === "light");
    sync();
    const observer = new MutationObserver(sync);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme"],
    });
    return () => observer.disconnect();
  }, []);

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

  // 驱动球体持续自旋转、拖拽惯性滑行、定位平滑插值及弧线能量流光（仅 SVG 预览/降级模式运行）
  useEffect(() => {
    if (!hasNotes || useWebGL) return;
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
  }, [hasNotes, compact, reducedMotion, useWebGL]);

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

  // 细密发丝级经纬网格（区分前后半球景深，纯净呈现三维球面结构）
  const wireframe = useMemo(
    () =>
      buildSphereWireframePaths(
        angles.yaw,
        angles.pitch,
        baseRadius,
        3.2,
        !compact,
      ),
    [angles.yaw, angles.pitch, baseRadius, compact],
  );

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

  // 全屏工作台图谱启用 Three.js 真 3D WebGL 引擎（支持经纬球体 / 科幻星云 / 分类星团三模无缝切换）
  if (useWebGL) {
    return (
      <Suspense
        fallback={
          <section
            className="workspace-kgraph workspace-kgraph--webgl"
            aria-label="知识关系 3D WebGL 图谱加载中"
          >
            <div className="workspace-kgraph__stage workspace-kgraph__stage--webgl workspace-kgraph__loading">
              正在初始化 3D 知识星图…
            </div>
          </section>
        }
      >
        <WorkspaceKnowledgeWebGL
          notes={notes}
          links={links}
          employees={employees}
          selectedNoteId={selectedNoteId}
          onSelectNote={onSelectNote}
          hideLocator={hideLocator}
          locateNodeId={locateNodeId}
          onLocateNodeChange={onLocateNodeChange}
          onFallback={() => setWebglFallback(true)}
        />
      </Suspense>
    );
  }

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
              markerWidth="5.5"
              markerHeight="5.5"
              orient="auto"
            >
              <path d="M0 0 L8 4 L0 8z" fill="currentColor" />
            </marker>
            {/* 按明暗主题自适应的玻璃球体基底 */}
            <radialGradient
              id={clipId + "-sphere-bg"}
              cx="34%"
              cy="28%"
              r="72%"
            >
              {isLightTheme ? (
                <>
                  <stop offset="0%" stopColor="#ffffff" stopOpacity="0.48" />
                  <stop offset="48%" stopColor="#e6edff" stopOpacity="0.34" />
                  <stop offset="88%" stopColor="#cfdafe" stopOpacity="0.32" />
                  <stop offset="100%" stopColor="#435ee5" stopOpacity="0.16" />
                </>
              ) : (
                <>
                  <stop offset="0%" stopColor="#8ba6ff" stopOpacity="0.065" />
                  <stop offset="48%" stopColor="#121828" stopOpacity="0.16" />
                  <stop offset="88%" stopColor="#0c1120" stopOpacity="0.24" />
                  <stop offset="100%" stopColor="#6c8cff" stopOpacity="0.14" />
                </>
              )}
            </radialGradient>
            {/* 克制的菲涅耳球缘微光 */}
            <radialGradient
              id={clipId + "-sphere-rim"}
              cx="50%"
              cy="50%"
              r="50%"
            >
              {isLightTheme ? (
                <>
                  <stop offset="84%" stopColor="#435ee5" stopOpacity="0" />
                  <stop offset="95%" stopColor="#435ee5" stopOpacity="0.09" />
                  <stop offset="100%" stopColor="#5a76ee" stopOpacity="0.22" />
                </>
              ) : (
                <>
                  <stop offset="84%" stopColor="#6c8cff" stopOpacity="0" />
                  <stop offset="95%" stopColor="#6c8cff" stopOpacity="0.07" />
                  <stop offset="100%" stopColor="#9ec5ff" stopOpacity="0.18" />
                </>
              )}
            </radialGradient>
            {/* 极克制的左上柔滑反射高光 */}
            <radialGradient
              id={clipId + "-sphere-sheen"}
              cx="28%"
              cy="22%"
              r="36%"
            >
              {isLightTheme ? (
                <>
                  <stop offset="0%" stopColor="#ffffff" stopOpacity="0.52" />
                  <stop offset="50%" stopColor="#eef3ff" stopOpacity="0.16" />
                  <stop offset="100%" stopColor="#ffffff" stopOpacity="0" />
                </>
              ) : (
                <>
                  <stop offset="0%" stopColor="#e6f0ff" stopOpacity="0.11" />
                  <stop offset="50%" stopColor="#9ab8ff" stopOpacity="0.025" />
                  <stop offset="100%" stopColor="#ffffff" stopOpacity="0" />
                </>
              )}
            </radialGradient>
          </defs>
          <g
            transform={`translate(${size.width / 2} ${size.height / 2}) scale(${viewZoom})`}
          >
            {/* 极简暗色玻璃球体 + 发丝级细密经纬网格（前后半球分层景深） */}
            <g className="kgraph-sphere-shell" aria-hidden="true">
              <circle
                className="kgraph-sphere-orb"
                r={baseRadius}
                fill={`url(#${clipId}-sphere-bg)`}
              />
              <circle r={baseRadius} fill={`url(#${clipId}-sphere-rim)`} />
              <circle r={baseRadius} fill={`url(#${clipId}-sphere-sheen)`} />
              {wireframe.back.map((d, idx) => (
                <path
                  key={`b-${idx}`}
                  className="kgraph-sphere-wire back"
                  d={d}
                />
              ))}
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
            </g>

            {/* 贴合球面的三维大圆弧线连线 + 细微流光星点 */}
            {sortedEdges.map(({ from, to, grant, arcPath, zMid, pulse }) => {
              const active = focus?.id === from.id || focus?.id === to.id;
              const depthFactor = Math.max(
                0.22,
                Math.min(1, 0.34 + ((zMid + 1) / 2) * 0.66),
              );
              const edgeOpacity = active
                ? 1
                : focus
                  ? 0.18 * depthFactor
                  : depthFactor * 0.85;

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
                  {active && (
                    <path
                      className={"kgraph-edge-glow" + (grant ? " grant" : "")}
                      d={arcPath}
                    />
                  )}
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
                    <circle
                      className="kgraph-edge-pulse-dot"
                      cx={Number(pulse.px.toFixed(1))}
                      cy={Number(pulse.py.toFixed(1))}
                      r={Number(((active ? 2.2 : 1.55) * pulse.scale).toFixed(2))}
                    />
                  )}
                </g>
              );
            })}

            {/* 节点按深度 z 从后向前绘制，精炼克制、主次分明 */}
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
              const pillHeight = compact ? 18 : 21;
              const labelY = compact ? 22 : 31;
              const depthOpacity = 0.42 + 0.58 * proj.depth;
              const nodeOpacity = isActive
                ? 1
                : related
                  ? depthOpacity
                  : depthOpacity * 0.34;
              const outerR = compact ? 9 : v.kind === "note" ? 13.5 : 14.5;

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
                  <circle className="kgraph-hit" r={compact ? 18 : 24} />
                  {isActive && !compact && (
                    <circle className="kgraph-pulse-ring" r={outerR + 3} />
                  )}
                  <circle className="kgraph-halo" r={outerR} />
                  {v.kind === "note" ? (
                    <circle className="kgraph-core" r={compact ? 3.8 : 5.5} />
                  ) : (
                    <path
                      className="kgraph-core"
                      transform={compact ? "scale(.6)" : undefined}
                      d="M0 -7.2 7.2 0 0 7.2 -7.2 0Z"
                    />
                  )}
                  <g className="kgraph-label-group">
                    <rect
                      className="kgraph-label-bg"
                      x={-pillWidth / 2}
                      y={labelY - pillHeight + (compact ? 4 : 5)}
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
