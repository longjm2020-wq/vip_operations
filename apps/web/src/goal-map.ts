import type { TeamStep } from "../../../packages/contracts/src/assistant-team.js";
import type { GoalDelivery } from "../../../packages/contracts/src/assistant-goals.js";

export function deliverySequence(
  index: GoalDelivery[],
  selectedRun: string,
  current?: GoalDelivery[],
) {
  const merged = new Map<string, GoalDelivery>();
  for (const item of index)
    if (!current || item.runId !== selectedRun) merged.set(item.id, item);
  for (const item of current || []) merged.set(item.id, item);
  return [...merged.values()].sort(
    (a, b) =>
      Date.parse(a.createdAt) - Date.parse(b.createdAt) ||
      a.id.localeCompare(b.id),
  );
}

export type MapStep = Pick<TeamStep, "id" | "dependencies">;
export function goalMapLayout(steps: MapStep[]) {
  const byId = new Map(steps.map((s) => [s.id, s]));
  const levels = new Map<string, number>();
  const ancestors = new Set<string>();
  function level(s: MapStep): number {
    if (levels.has(s.id)) return levels.get(s.id)!;
    ancestors.add(s.id);
    let depth = 0;
    for (const id of s.dependencies) {
      const previous = byId.get(id);
      if (previous && !ancestors.has(id))
        depth = Math.max(depth, level(previous) + 1);
    }
    ancestors.delete(s.id);
    levels.set(s.id, depth);
    return depth;
  }
  const columns: string[][] = [];
  for (const step of steps) (columns[level(step)] ??= []).push(step.id);
  const cols = Math.max(1, columns.length);
  const rows = Math.max(1, ...columns.map((c) => c.length));
  const width = Math.max(460, 156 + 207 * cols);
  const height = Math.max(322, rows * 145 + 32);
  const origin = { x: 55, y: height / 2 - 14 };
  const finish = { x: width - 55, y: origin.y };
  const nodes = steps.map((step, index) => {
    const col = levels.get(step.id)!;
    const lane = columns[col];
    const stagger =
      lane.length === 1 && cols > 1
        ? (col % 2 ? 1 : -1) * (rows === 1 ? 42 : 12)
        : 0;
    return {
      id: step.id,
      index,
      x: 78 + ((width - 156) * (col + 0.5)) / cols,
      y:
        origin.y -
        12 +
        (lane.indexOf(step.id) - (lane.length - 1) / 2) * 145 +
        stagger,
    };
  });
  const positions = new Map(nodes.map((n) => [n.id, n]));
  const parents = new Set(steps.flatMap((s) => s.dependencies));
  const edges: {
    from: typeof origin;
    to: typeof origin;
    source?: string;
    target?: string;
  }[] = [];
  for (const node of nodes) {
    const prev = steps[node.index].dependencies
      .map((id) => positions.get(id))
      .filter((n) => !!n);
    if (!prev.length) edges.push({ from: origin, to: node, target: node.id });
    for (const from of prev)
      edges.push({ from, to: node, source: from.id, target: node.id });
    if (!parents.has(node.id))
      edges.push({ from: node, to: finish, source: node.id });
  }
  return { width, height, nodes, edges, origin, finish };
}
