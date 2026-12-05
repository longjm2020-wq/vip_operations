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
  const [autoRotate, setAutoRotate] = useState(() =>
    typeof window !== "undefined" && window.matchMedia
      ? !window.matchMedia("(prefers-reduced-motion: reduce)").matches
      : true,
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

  // 驱动球体持续自旋转、拖拽惯性滑行及定位平滑插值动画
  useEffect(() => {
    if (!hasNotes) return;
    let rafId = 0;
    let lastTime = performance.now();

    const tick = (now: number) => {
      const dt = Math.min(0.05, Math.max(0.001, (now - lastTime) / 1000));
      lastTime = now;

      if (typeof document === "undefined" || !document.hidden) {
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
            const spinRate = compact ? 0.18 : 0.22;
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
  }, [hasNotes, compact]);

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

  const sortedNodes = useMemo(
    () => [...projectedMap.values()].sort((a, b) => a.z - b.z),
    [projectedMap],
  );

  const sortedEdges = useMemo(
    () =>
      graph.edges
        .map((edge) => {
          const fromProj = projectedMap.get(edge.from.id)!;
          const toProj = projectedMap.get(edge.to.id)!;
          return {
            ...edge,
            fromProj,
            toProj,
            zMid: (fromProj.z + toProj.z) / 2,
          };
        })
        .sort((a, b) => a.zMid - b.zMid),
    [graph.edges, projectedMap],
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
            <radialGradient
              id={clipId + "-sphere-bg"}
              cx="36%"
              cy="30%"
              r="70%"
            >
              <stop
                offset="0%"
                stopColor="var(--app-accent)"
                stopOpacity="0.06"
              />
              <stop
                offset="55%"
                stopColor="var(--app-accent)"
                stopOpacity="0.015"
              />
              <stop
                offset="86%"
                stopColor="var(--app-accent)"
                stopOpacity="0.05"
              />
              <stop
                offset="100%"
                stopColor="var(--app-accent)"
                stopOpacity="0.11"
              />
            </radialGradient>
            <radialGradient
              id={clipId + "-sphere-rim"}
              cx="50%"
              cy="50%"
              r="50%"
            >
              <stop
                offset="80%"
                stopColor="var(--app-accent)"
                stopOpacity="0"
              />
              <stop
                offset="94%"
                stopColor="var(--app-accent)"
                stopOpacity="0.06"
              />
              <stop
                offset="100%"
                stopColor="var(--app-accent)"
                stopOpacity="0.14"
              />
            </radialGradient>
            <radialGradient
              id={clipId + "-sphere-sheen"}
              cx="30%"
              cy="24%"
              r="38%"
            >
              <stop
                offset="0%"
                stopColor="#ffffff"
                stopOpacity="0.13"
              />
              <stop
                offset="55%"
                stopColor="#ffffff"
                stopOpacity="0.03"
              />
              <stop
                offset="100%"
                stopColor="#ffffff"
                stopOpacity="0"
              />
            </radialGradient>
          </defs>
          <g
            transform={`translate(${size.width / 2} ${size.height / 2}) scale(${viewZoom})`}
          >
            {/* 三维全息球体底圆及经纬网格 */}
            <g className="kgraph-sphere-shell" aria-hidden="true">
              <circle
                className="kgraph-sphere-orb"
                r={baseRadius}
                fill={`url(#${clipId}-sphere-bg)`}
              />
              <circle r={baseRadius} fill={`url(#${clipId}-sphere-rim)`} />
              <circle r={baseRadius} fill={`url(#${clipId}-sphere-sheen)`} />
              {wireframe.back.map((d, idx) => (
                <path key={`b-${idx}`} className="kgraph-sphere-wire back" d={d} />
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
              <circle
                className="kgraph-sphere-orbit"
                r={baseRadius * 1.07}
              />
            </g>

            {/* 连线按三维中点深度从后向前绘制 */}
            {sortedEdges.map(({ from, to, grant, fromProj, toProj, zMid }) => {
              const dx = toProj.px - fromProj.px;
              const dy = toProj.py - fromProj.py;
              const dist = Math.hypot(dx, dy) || 1;
              const active = focus?.id === from.id || focus?.id === to.id;
              const baseStart = (compact ? 9 : 14) * fromProj.scale;
              const baseEnd = (compact ? 10 : 17) * toProj.scale;
              const maxSpan = dist * 0.85;
              const shrink =
                baseStart + baseEnd > maxSpan && baseStart + baseEnd > 0
                  ? maxSpan / (baseStart + baseEnd)
                  : 1;
              const rStart = baseStart * shrink;
              const rEnd = baseEnd * shrink;
              const depthFactor = Math.max(0.22, Math.min(1, 0.34 + ((zMid + 1) / 2) * 0.66));
              const edgeOpacity = active
                ? 1
                : focus
                  ? 0.24 * depthFactor
                  : depthFactor;

              return (
                <line
                  key={from.id + ":" + to.id}
                  className={
                    "kgraph-edge" +
                    (grant ? " grant" : "") +
                    (active ? " active" : "")
                  }
                  x1={fromProj.px + (dx * rStart) / dist}
                  y1={fromProj.py + (dy * rStart) / dist}
                  x2={toProj.px - (dx * rEnd) / dist}
                  y2={toProj.py - (dy * rEnd) / dist}
                  markerEnd={grant ? undefined : `url(#${clipId}-arrow)`}
                  opacity={Number(edgeOpacity.toFixed(3))}
                />
              );
            })}

            {/* 节点按深度 z 从后向前绘制，营造真实三维前后景景深 */}
            {sortedNodes.map((proj) => {
              const v = proj.vertex;
              const related =
                !focus || focus.id === v.id || focus.neighbors.has(v.id);
              const short = Array.from(v.label);
              const depthOpacity = 0.45 + 0.55 * proj.depth;
              const nodeOpacity =
                selected?.id === v.id || hover === v.id
                  ? 1
                  : related
                    ? depthOpacity
                    : depthOpacity * 0.45;
              return (
                <g
                  key={v.id}
                  data-vertex={v.id}
                  transform={`translate(${proj.px} ${proj.py}) scale(${proj.scale})`}
                  style={{ opacity: Number(nodeOpacity.toFixed(3)) }}
                  className={
                    "kgraph-node " +
                    v.kind +
                    (selected?.id === v.id ? " selected" : "") +
                    (related ? "" : " muted")
                  }
                  role="button"
                  tabIndex={0}
                  aria-pressed={
                    v.kind === "employee" ? selected?.id === v.id : undefined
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
                  <circle className="kgraph-hit" r={compact ? 18 : 23} />
                  <circle
                    className="kgraph-halo"
                    r={compact ? 9 : v.kind === "note" ? 16 : 18}
                  />
                  {v.kind === "note" ? (
                    <circle className="kgraph-core" r={compact ? 4 : 7} />
                  ) : (
                    <path
                      className="kgraph-core"
                      transform={compact ? "scale(.65)" : undefined}
                      d="M0 -9 9 0 0 9 -9 0Z"
                    />
                  )}
                  <text y={compact ? 23 : 33} textAnchor="middle">
                    {short.length > labelLimit
                      ? short.slice(0, labelLimit - 1).join("") + "…"
                      : v.label}
                  </text>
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
