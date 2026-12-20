/**
 * 知识图谱三模式 3D 空间布局引擎（经纬球体 / 科幻星云 / 分类星团）。
 * 纯确定性数学计算，无 DOM 或 WebGL 依赖，便于单元测试与 60fps 平滑形变插值。
 */

import {
  defaultKnowledgeCategory,
  getKnowledgeCategoryTone,
  knowledgeCategoryNames,
  type KnowledgeCategoryTone,
} from "../../../packages/contracts/src/assistant-knowledge.js";
import {
  fibonacciSpherePoint,
  type Vec3,
} from "./workspace-knowledge-sphere.js";

export type KnowledgeGraphMode = "sphere" | "nebula" | "cluster";

export interface KnowledgeGraphNoteInput {
  id: string;
  title: string;
  employeeIds: string[];
  category?: string;
  tags?: string[];
}

export interface KnowledgeGraphEmployeeInput {
  id: string;
  name: string;
}

export interface KnowledgeGraphLinkInput {
  sourceId: string;
  targetId: string;
}

export interface GraphNode3D {
  id: string;
  label: string;
  kind: "note" | "employee";
  category: string;
  tone: KnowledgeCategoryTone;
  color: string;
  tags: string[];
  neighbors: Set<string>;
  degree: number;
  positions: Record<KnowledgeGraphMode, Vec3>;
}

export interface GraphEdge3D {
  id: string;
  sourceId: string;
  targetId: string;
  grant: boolean;
}

export interface GraphClusterRing {
  category: string;
  tone: KnowledgeCategoryTone;
  color: string;
  count: number;
  center: Vec3;
  radius: number;
}

export interface ComputedKnowledgeGraph3D {
  nodes: GraphNode3D[];
  nodeMap: Map<string, GraphNode3D>;
  edges: GraphEdge3D[];
  clusters: GraphClusterRing[];
  sphereRadius: number;
}

/** 极简高定单色系冷银蓝阶梯（色相严格锁死在 200°~228° 窄区间，杜绝彩虹撞色与廉价霓虹感）。 */
export const KNOWLEDGE_TONE_HEX: Record<KnowledgeCategoryTone, string> = {
  amber: "#cbd6ea",   // 视觉与品牌 · 月光冷银
  indigo: "#8fa8da",  // 视频与导演 · 星际钢蓝
  cyan: "#7cb5c9",    // 后期与剪辑 · 冰川雾青
  violet: "#9aa5c4",  // 剧本与内容 · 冷岩灰蓝
  emerald: "#84a9b8", // 运营与增长 · 寒海灰青
  slate: "#75849e",   // 业务与规范 · 深铅蓝灰
};

export const EMPLOYEE_NODE_HEX = "#92dce8";
export const SPHERE_RADIUS_3D = 132;

/** 简单确定性伪随机数（Mulberry32），确保同一组数据每次生成稳定美观的星云布局。 */
function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hashString(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/** 计算节点与边集合，并一次性产出 sphere / nebula / cluster 三套 3D 坐标与分类星团光环。 */
export function computeKnowledgeGraph3D(
  notes: KnowledgeGraphNoteInput[],
  links: KnowledgeGraphLinkInput[],
  employees: KnowledgeGraphEmployeeInput[],
): ComputedKnowledgeGraph3D {
  const nodeMap = new Map<string, GraphNode3D>();
  const edges: GraphEdge3D[] = [];
  const edgeKeys = new Set<string>();
  const employeeNames = new Map(employees.map((e) => [e.id, e.name]));

  const addNode = (
    id: string,
    label: string,
    kind: "note" | "employee",
    category: string,
    tags: string[],
  ) => {
    if (nodeMap.has(id)) return;
    const tone =
      kind === "employee" ? "cyan" : getKnowledgeCategoryTone(category);
    const color =
      kind === "employee" ? EMPLOYEE_NODE_HEX : KNOWLEDGE_TONE_HEX[tone];
    nodeMap.set(id, {
      id,
      label,
      kind,
      category,
      tone,
      color,
      tags,
      neighbors: new Set(),
      degree: 0,
      positions: {
        sphere: { x: 0, y: 0, z: 0 },
        nebula: { x: 0, y: 0, z: 0 },
        cluster: { x: 0, y: 0, z: 0 },
      },
    });
  };

  const addEdge = (sourceId: string, targetId: string, grant: boolean) => {
    const a = nodeMap.get(sourceId);
    const b = nodeMap.get(targetId);
    if (!a || !b || sourceId === targetId) return;
    const key = grant
      ? `g:${[sourceId, targetId].sort().join("|")}`
      : `r:${sourceId}->${targetId}`;
    if (edgeKeys.has(key)) return;
    edgeKeys.add(key);
    a.neighbors.add(targetId);
    b.neighbors.add(sourceId);
    edges.push({ id: key, sourceId, targetId, grant });
  };

  for (const note of notes) {
    const category = note.category?.trim() || defaultKnowledgeCategory;
    addNode(note.id, note.title, "note", category, note.tags ?? []);
  }
  for (const link of links) {
    addEdge(link.sourceId, link.targetId, false);
  }
  for (const note of notes) {
    for (const empId of new Set(note.employeeIds)) {
      const name = employeeNames.get(empId);
      if (name === undefined) continue;
      const key = `employee:${empId}`;
      addNode(key, name, "employee", "AI 员工", []);
      addEdge(note.id, key, true);
    }
  }

  for (const node of nodeMap.values()) {
    node.degree = node.neighbors.size;
  }

  // 1. BFS 连通优先排序，确保互联节点在球面上自然邻近
  const sorted = [...nodeMap.values()].sort(
    (a, b) =>
      b.degree - a.degree ||
      a.label.localeCompare(b.label, "zh-CN") ||
      a.id.localeCompare(b.id),
  );
  const ordered: GraphNode3D[] = [];
  const seen = new Set<string>();
  for (const root of sorted) {
    if (seen.has(root.id)) continue;
    seen.add(root.id);
    const queue = [root];
    while (queue.length) {
      const cur = queue.shift()!;
      ordered.push(cur);
      const nextList = [...cur.neighbors]
        .filter((id) => !seen.has(id))
        .map((id) => nodeMap.get(id)!)
        .sort(
          (a, b) =>
            b.degree - a.degree || a.label.localeCompare(b.label, "zh-CN"),
        );
      for (const next of nextList) {
        seen.add(next.id);
        queue.push(next);
      }
    }
  }

  // ==================== 模式 1：3D 经纬球体坐标 ====================
  ordered.forEach((node, index) => {
    const unit = fibonacciSpherePoint(index, ordered.length);
    node.positions.sphere = {
      x: unit.x * SPHERE_RADIUS_3D,
      y: unit.y * SPHERE_RADIUS_3D,
      z: unit.z * SPHERE_RADIUS_3D,
    };
  });

  // ==================== 模式 3：高级暗黑分类星团坐标（先行计算便于星云共用分类锚点） ====================
  const noteGroups = new Map<string, GraphNode3D[]>();
  const staffNodes: GraphNode3D[] = [];
  for (const node of ordered) {
    if (node.kind === "employee") {
      staffNodes.push(node);
      continue;
    }
    const list = noteGroups.get(node.category);
    if (list) list.push(node);
    else noteGroups.set(node.category, [node]);
  }

  const orderedCategoryNames: string[] = [];
  for (const name of knowledgeCategoryNames) {
    if (noteGroups.has(name)) orderedCategoryNames.push(name);
  }
  for (const name of noteGroups.keys()) {
    if (!orderedCategoryNames.includes(name)) orderedCategoryNames.push(name);
  }

  const clusters: GraphClusterRing[] = [];
  const clusterCount = orderedCategoryNames.length;
  const clusterOrbitRadius =
    clusterCount <= 1 ? 0 : clusterCount === 2 ? 128 : clusterCount <= 4 ? 148 : 168;

  orderedCategoryNames.forEach((cat, idx) => {
    const groupNodes = noteGroups.get(cat)!;
    const angle =
      clusterCount === 1
        ? 0
        : -Math.PI / 2 + (idx / clusterCount) * Math.PI * 2;
    const cx = Math.cos(angle) * clusterOrbitRadius;
    const cy = Math.sin(angle) * clusterOrbitRadius * 0.86;
    // 微微错落 Z 轴，让 2.5D 俯视角度更有空间层次感
    const cz = (idx % 2 === 0 ? 1 : -1) * 8;

    const localRadius =
      groupNodes.length <= 1
        ? 0
        : Math.min(68, Math.max(38, 22 + groupNodes.length * 7.5));
    const ringRadius = Math.max(46, localRadius + 24);
    const tone = getKnowledgeCategoryTone(cat);

    clusters.push({
      category: cat,
      tone,
      color: KNOWLEDGE_TONE_HEX[tone],
      count: groupNodes.length,
      center: { x: cx, y: cy, z: cz },
      radius: ringRadius,
    });

    groupNodes.forEach((node, nIdx) => {
      if (groupNodes.length === 1) {
        node.positions.cluster = { x: cx, y: cy, z: cz + 4 };
        return;
      }
      // 多于 6 篇时采用双圈同心排布，避免大分类拥挤
      const innerCap = 6;
      const isOuter = groupNodes.length > innerCap && nIdx >= innerCap;
      const ringIdx = isOuter ? nIdx - innerCap : nIdx;
      const ringTotal = isOuter
        ? groupNodes.length - innerCap
        : Math.min(groupNodes.length, innerCap);
      const r = isOuter ? localRadius : groupNodes.length > innerCap ? localRadius * 0.48 : localRadius;
      const theta = angle + (ringIdx / ringTotal) * Math.PI * 2 + (isOuter ? 0.35 : 0);
      node.positions.cluster = {
        x: cx + Math.cos(theta) * r,
        y: cy + Math.sin(theta) * r,
        z: cz + Math.sin(theta * 2) * 5,
      };
    });
  });

  // AI 员工节点悬停在星团中央枢纽带（偏向其授权笔记的质心，并保证彼此不重叠）
  staffNodes.forEach((emp, idx) => {
    const connectedNotes = [...emp.neighbors]
      .map((id) => nodeMap.get(id))
      .filter((n): n is GraphNode3D => Boolean(n && n.kind === "note"));
    const theta = (idx / Math.max(1, staffNodes.length)) * Math.PI * 2 - Math.PI / 4;
    const hubRadius = clusterCount <= 1 ? 115 : Math.min(62, 26 + staffNodes.length * 3.4);
    let tx = Math.cos(theta) * hubRadius;
    let ty = Math.sin(theta) * hubRadius * 0.88;
    if (connectedNotes.length > 0 && clusterCount > 1) {
      let ax = 0;
      let ay = 0;
      for (const n of connectedNotes) {
        ax += n.positions.cluster.x;
        ay += n.positions.cluster.y;
      }
      ax /= connectedNotes.length;
      ay /= connectedNotes.length;
      // 35% 朝向其负责的分类星团质心偏移，65% 保持中央枢纽有序圆环
      tx = tx * 0.65 + ax * 0.35;
      ty = ty * 0.65 + ay * 0.35;
    }
    emp.positions.cluster = {
      x: tx,
      y: ty,
      z: 24 + (idx % 3) * 6,
    };
  });

  // ==================== 模式 2：3D 科幻流光星云（确定性 3D 物理力导向布局） ====================
  const count = ordered.length;
  const posX = new Float64Array(count);
  const posY = new Float64Array(count);
  const posZ = new Float64Array(count);
  const velX = new Float64Array(count);
  const velY = new Float64Array(count);
  const velZ = new Float64Array(count);
  const indexMap = new Map<string, number>();

  const clusterCenterByCat = new Map<string, Vec3>();
  clusters.forEach((c, idx) => {
    const phi = Math.acos(1 - (2 * (idx + 0.5)) / Math.max(1, clusters.length));
    const theta = Math.PI * (1 + Math.sqrt(5)) * idx;
    clusterCenterByCat.set(c.category, {
      x: Math.sin(phi) * Math.cos(theta) * 95,
      y: Math.cos(phi) * 80,
      z: Math.sin(phi) * Math.sin(theta) * 95,
    });
  });

  ordered.forEach((node, i) => {
    indexMap.set(node.id, i);
    const rng = seededRandom(hashString(node.id) ^ (i * 2654435761));
    const anchor = clusterCenterByCat.get(node.category);
    if (anchor && node.kind === "note") {
      posX[i] = anchor.x + (rng() - 0.5) * 76;
      posY[i] = anchor.y + (rng() - 0.5) * 76;
      posZ[i] = anchor.z + (rng() - 0.5) * 76;
    } else {
      // AI 员工初始位于星云内壳，随弹簧引力稳定到关联星团之间
      const u = fibonacciSpherePoint(i, Math.max(1, count));
      posX[i] = u.x * 68 + (rng() - 0.5) * 28;
      posY[i] = u.y * 68 + (rng() - 0.5) * 28;
      posZ[i] = u.z * 68 + (rng() - 0.5) * 28;
    }
  });

  const indexedEdges = edges
    .map((e) => ({
      a: indexMap.get(e.sourceId)!,
      b: indexMap.get(e.targetId)!,
      grant: e.grant,
    }))
    .filter((e) => e.a !== undefined && e.b !== undefined);

  const iterations = 135;
  const repulsion = 26000;
  const minDistSq = 18 * 18;
  const damping = 0.84;

  for (let step = 0; step < iterations; step++) {
    const cooling = 1 - (step / iterations) * 0.55;

    // 1. 节点间库仑斥力（保证星云开阔不粘连）
    for (let i = 0; i < count; i++) {
      for (let j = i + 1; j < count; j++) {
        let dx = posX[i] - posX[j];
        const dy = posY[i] - posY[j];
        const dz = posZ[i] - posZ[j];
        let distSq = dx * dx + dy * dy + dz * dz;
        if (distSq < minDistSq) {
          distSq = minDistSq;
          if (dx === 0 && dy === 0 && dz === 0) dx = 0.5;
        }
        const dist = Math.sqrt(distSq);
        const force = (repulsion / distSq) * cooling;
        const fx = (dx / dist) * force;
        const fy = (dy / dist) * force;
        const fz = (dz / dist) * force;
        velX[i] += fx;
        velY[i] += fy;
        velZ[i] += fz;
        velX[j] -= fx;
        velY[j] -= fy;
        velZ[j] -= fz;
      }
    }

    // 2. 边弹簧引力（双链引用更紧、员工授权稍舒展）
    for (const { a, b, grant } of indexedEdges) {
      const dx = posX[b] - posX[a];
      const dy = posY[b] - posY[a];
      const dz = posZ[b] - posZ[a];
      const dist = Math.hypot(dx, dy, dz) || 1;
      const ideal = grant ? 96 : 74;
      const k = (grant ? 0.014 : 0.024) * cooling;
      const stretch = (dist - ideal) * k;
      const fx = (dx / dist) * stretch;
      const fy = (dy / dist) * stretch;
      const fz = (dz / dist) * stretch;
      velX[a] += fx;
      velY[a] += fy;
      velZ[a] += fz;
      velX[b] -= fx;
      velY[b] -= fy;
      velZ[b] -= fz;
    }

    // 3. 分类星云弱聚合力 + 中心软向心力（防止孤立节点飘太远）
    for (let i = 0; i < count; i++) {
      const node = ordered[i];
      const anchor = clusterCenterByCat.get(node.category);
      if (anchor && node.kind === "note") {
        velX[i] += (anchor.x - posX[i]) * 0.0085 * cooling;
        velY[i] += (anchor.y - posY[i]) * 0.0085 * cooling;
        velZ[i] += (anchor.z - posZ[i]) * 0.0085 * cooling;
      }
      velX[i] -= posX[i] * 0.011 * cooling;
      velY[i] -= posY[i] * 0.011 * cooling;
      velZ[i] -= posZ[i] * 0.011 * cooling;

      velX[i] *= damping;
      velY[i] *= damping;
      velZ[i] *= damping;

      const speed = Math.hypot(velX[i], velY[i], velZ[i]);
      const maxSpeed = 24 * cooling + 2;
      if (speed > maxSpeed) {
        const s = maxSpeed / speed;
        velX[i] *= s;
        velY[i] *= s;
        velZ[i] *= s;
      }

      posX[i] += velX[i];
      posY[i] += velY[i];
      posZ[i] += velZ[i];
    }
  }

  // 居中归一化，确保星云视觉尺寸始终与球体/星团和谐一致
  let meanX = 0;
  let meanY = 0;
  let meanZ = 0;
  for (let i = 0; i < count; i++) {
    meanX += posX[i];
    meanY += posY[i];
    meanZ += posZ[i];
  }
  if (count > 0) {
    meanX /= count;
    meanY /= count;
    meanZ /= count;
  }
  let maxRadius = 1;
  for (let i = 0; i < count; i++) {
    posX[i] -= meanX;
    posY[i] -= meanY;
    posZ[i] -= meanZ;
    const r = Math.hypot(posX[i], posY[i], posZ[i]);
    if (r > maxRadius) maxRadius = r;
  }
  const targetNebulaRadius = 172;
  const scale = maxRadius > 10 ? targetNebulaRadius / maxRadius : 1;

  ordered.forEach((node, i) => {
    node.positions.nebula = {
      x: posX[i] * scale,
      y: posY[i] * scale,
      z: posZ[i] * scale,
    };
  });

  return {
    nodes: ordered,
    nodeMap,
    edges,
    clusters,
    sphereRadius: SPHERE_RADIUS_3D,
  };
}

/** 构造两个 3D 节点间的拱起贝塞尔控制点：球体模式沿球面外拱，星云/聚类模式轻微空间弧起。 */
export function computeEdgeControlPoint(
  a: Vec3,
  b: Vec3,
  mode: KnowledgeGraphMode,
  sphereRadius = SPHERE_RADIUS_3D,
): Vec3 {
  const mx = (a.x + b.x) * 0.5;
  const my = (a.y + b.y) * 0.5;
  const mz = (a.z + b.z) * 0.5;
  const chord = Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);

  if (mode === "sphere") {
    const len = Math.hypot(mx, my, mz);
    const lift = sphereRadius * (1.08 + Math.min(0.32, (chord / (sphereRadius * 2)) * 0.28));
    if (len < 1e-4) {
      // 对跖点兜底法向量
      return { x: 0, y: lift, z: 0 };
    }
    return {
      x: (mx / len) * lift,
      y: (my / len) * lift,
      z: (mz / len) * lift,
    };
  }

  if (mode === "cluster") {
    // 2.5D 聚类模式将连线朝向观察者前方微微拱起，形成立体优雅飞线
    return {
      x: mx,
      y: my,
      z: mz + Math.min(46, 12 + chord * 0.14),
    };
  }

  // 3D 科幻星云：沿离原点的法线轻微向外弯曲，避免连线穿过正中心打架
  const len = Math.hypot(mx, my, mz) || 1;
  const lift = Math.min(28, chord * 0.12);
  return {
    x: mx + (mx / len) * lift,
    y: my + (my / len) * lift,
    z: mz + (mz / len) * lift,
  };
}
