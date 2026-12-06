import { describe, expect, it } from "vitest";
import {
  computeEdgeControlPoint,
  computeKnowledgeGraph3D,
  SPHERE_RADIUS_3D,
} from "../../apps/web/src/workspace-knowledge-layouts.js";

describe("workspace-knowledge-layouts 三模式 3D 布局引擎", () => {
  const notes = [
    {
      id: "n1",
      title: "商业级品牌视觉与 VI 规范执行技能_v1",
      employeeIds: ["e1", "e2"],
      category: "视觉与品牌",
      tags: ["品牌VI"],
    },
    {
      id: "n2",
      title: "电商商品与人像商业精修及 AI 重打光技能_v1",
      employeeIds: ["e1"],
      category: "视觉与品牌",
      tags: ["商业精修"],
    },
    {
      id: "n3",
      title: "非破坏性自动化精剪、达芬奇套底与母版响度质检技能_v1",
      employeeIds: ["e2", "e3"],
      category: "后期与剪辑",
      tags: ["达芬奇套底"],
    },
    {
      id: "n4",
      title: "全品类短剧商业编剧、六大戏剧引擎与剧本医生技能_v1",
      employeeIds: ["e3"],
      category: "剧本与内容",
      tags: ["短剧编剧"],
    },
  ];
  const links = [
    { sourceId: "n1", targetId: "n2" },
    { sourceId: "n3", targetId: "n1" },
    { sourceId: "n4", targetId: "n3" },
  ];
  const employees = [
    { id: "e1", name: "修图师" },
    { id: "e2", name: "剪辑师" },
    { id: "e3", name: "文案师" },
  ];

  it("为所有节点稳定计算 sphere / nebula / cluster 三套有效三维坐标且无 NaN", () => {
    const graph = computeKnowledgeGraph3D(notes, links, employees);
    expect(graph.nodes).toHaveLength(7);
    expect(graph.clusters.map((c) => c.category)).toEqual([
      "视觉与品牌",
      "后期与剪辑",
      "剧本与内容",
    ]);

    for (const node of graph.nodes) {
      for (const mode of ["sphere", "nebula", "cluster"] as const) {
        const p = node.positions[mode];
        expect(Number.isFinite(p.x)).toBe(true);
        expect(Number.isFinite(p.y)).toBe(true);
        expect(Number.isFinite(p.z)).toBe(true);
      }
      // 球体模式应精确落在 SPHERE_RADIUS_3D 球面上
      const sp = node.positions.sphere;
      expect(Math.hypot(sp.x, sp.y, sp.z)).toBeCloseTo(SPHERE_RADIUS_3D, 3);
    }

    // 同一输入二次计算结果应完全一致（确定性伪随机）
    const again = computeKnowledgeGraph3D(notes, links, employees);
    expect(again.nodeMap.get("n3")!.positions.nebula).toEqual(
      graph.nodeMap.get("n3")!.positions.nebula,
    );
  });

  it("在分类星团模式下将同分类笔记聚合在对应星团光环范围内", () => {
    const graph = computeKnowledgeGraph3D(notes, links, employees);
    const visualCluster = graph.clusters.find(
      (c) => c.category === "视觉与品牌",
    )!;
    expect(visualCluster.count).toBe(2);
    for (const id of ["n1", "n2"]) {
      const p = graph.nodeMap.get(id)!.positions.cluster;
      const dist = Math.hypot(
        p.x - visualCluster.center.x,
        p.y - visualCluster.center.y,
      );
      expect(dist).toBeLessThan(visualCluster.radius);
    }
  });

  it("为三种模式分别生成合法的 3D 贝塞尔控制点", () => {
    const a = { x: SPHERE_RADIUS_3D, y: 0, z: 0 };
    const b = { x: 0, y: SPHERE_RADIUS_3D, z: 0 };
    const sphereCtrl = computeEdgeControlPoint(a, b, "sphere", SPHERE_RADIUS_3D);
    expect(Math.hypot(sphereCtrl.x, sphereCtrl.y, sphereCtrl.z)).toBeGreaterThan(
      SPHERE_RADIUS_3D,
    );

    const clusterCtrl = computeEdgeControlPoint(a, b, "cluster");
    expect(clusterCtrl.z).toBeGreaterThan(0);

    const nebulaCtrl = computeEdgeControlPoint(a, b, "nebula");
    expect(Number.isFinite(nebulaCtrl.x)).toBe(true);
  });
});
