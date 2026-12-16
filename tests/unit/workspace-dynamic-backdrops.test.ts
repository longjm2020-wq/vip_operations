import { describe, expect, test } from "vitest";
import {
  applyGravitationalLensing,
  createAccretionParticles,
  getHorizonGeometry,
  stepAccretionParticles,
} from "../../apps/web/src/workspace-horizon-field.js";
import { computeFallbackWarpDisplacement } from "../../apps/web/src/workspace-image-warp.js";
import {
  buildLatticeEdges,
  createLatticeNodes,
  sampleNeuralStrandPoints,
  stepLatticeNodes,
} from "../../apps/web/src/workspace-lattice-field.js";

describe("量子神经织网动态计算引擎", () => {
  test("生成均衡多深度量子节点并构建稀疏神经突触边", () => {
    const nodes = createLatticeNodes(1440, 900);
    expect(nodes.length).toBeGreaterThanOrEqual(60);
    const edges = buildLatticeEdges(nodes, 190, 4);
    expect(edges.length).toBeGreaterThan(nodes.length * 0.5);

    for (const n of nodes) {
      expect(n.baseX).toBeGreaterThanOrEqual(0);
      expect(n.baseX).toBeLessThanOrEqual(1440);
      expect(n.baseY).toBeGreaterThanOrEqual(0);
      expect(n.baseY).toBeLessThanOrEqual(900);
    }
  });

  test("鼠标悬停与滑动脉冲显著激活邻近节点并牵引神经流丝弯曲", () => {
    const nodes = createLatticeNodes(1280, 800);
    const target = nodes[Math.floor(nodes.length / 2)];
    const px = target.baseX + 24;
    const py = target.baseY + 18;

    const baselineStrand = sampleNeuralStrandPoints(
      1280,
      800,
      1.2,
      0,
      24,
      { x: -9999, y: -9999, active: 0 },
    );
    const interactiveStrand = sampleNeuralStrandPoints(
      1280,
      800,
      1.2,
      0,
      24,
      { x: 640, y: 400, active: 1 },
    );

    let maxStrandShift = 0;
    for (let i = 0; i < baselineStrand.length; i += 2) {
      maxStrandShift = Math.max(
        maxStrandShift,
        Math.hypot(
          interactiveStrand[i] - baselineStrand[i],
          interactiveStrand[i + 1] - baselineStrand[i + 1],
        ),
      );
    }
    expect(maxStrandShift).toBeGreaterThan(2);

    stepLatticeNodes(
      nodes,
      1280,
      800,
      2.4,
      1000,
      { x: px, y: py, active: 1 },
      [{ x: px, y: py, born: 900, strength: 1.1 }],
    );
    expect(target.activation).toBeGreaterThan(0.15);
  });
});

describe("事件视界引力透镜物理引擎", () => {
  test("吸积盘粒子按开普勒速度分布并随时间平滑推进", () => {
    const geom = getHorizonGeometry(1440, 900, { x: -9999, y: -9999, active: 0 });
    const particles = createAccretionParticles(1440, 900);
    expect(particles.length).toBeGreaterThanOrEqual(100);

    const first = particles[0];
    const initialAngle = first.angle;
    stepAccretionParticles(
      particles,
      geom.cx,
      geom.cy,
      geom.eventRadius,
      0.5,
      1000,
      { x: geom.cx + 120, y: geom.cy, active: 1 },
      [{ x: geom.cx + 120, y: geom.cy, born: 850, strength: 1.2 }],
    );
    expect(first.angle).not.toBe(initialAngle);
  });

  test("鼠标作为次级微引力透镜可弯曲空间采样点且黑洞视差平滑响应", () => {
    const geomRest = getHorizonGeometry(1440, 900, { x: 720, y: 450, active: 0 });
    const geomMoved = getHorizonGeometry(1440, 900, { x: 1120, y: 300, active: 1 });
    expect(geomMoved.cx).not.toBe(geomRest.cx);
    expect(geomMoved.cy).not.toBe(geomRest.cy);

    const sampleX = 960;
    const sampleY = 480;
    const withoutPointer = applyGravitationalLensing(
      sampleX,
      sampleY,
      geomRest.cx,
      geomRest.cy,
      geomRest.eventRadius,
      { x: -9999, y: -9999, active: 0 },
    );
    const withPointer = applyGravitationalLensing(
      sampleX,
      sampleY,
      geomRest.cx,
      geomRest.cy,
      geomRest.eventRadius,
      { x: sampleX + 36, y: sampleY - 24, active: 1 },
    );

    const shift = Math.hypot(
      withPointer.x - withoutPointer.x,
      withPointer.y - withoutPointer.y,
    );
    expect(shift).toBeGreaterThan(5);
    expect(withPointer.strain).toBeGreaterThan(withoutPointer.strain);
  });

  test("量子神经织网与事件视界底图纹理位移场均随鼠标位置产生动态响应", () => {
    const idleLattice = computeFallbackWarpDisplacement(640, 400, "lattice", {
      width: 1280,
      height: 800,
      timeSec: 1.5,
      pointerX: -9999,
      pointerY: -9999,
      pointerActive: 0,
      impulses: [],
      reducedMotion: false,
    });
    const hoverLattice = computeFallbackWarpDisplacement(640, 400, "lattice", {
      width: 1280,
      height: 800,
      timeSec: 1.5,
      pointerX: 600,
      pointerY: 380,
      pointerActive: 1,
      impulses: [],
      reducedMotion: false,
    });
    expect(
      Math.hypot(hoverLattice.dx - idleLattice.dx, hoverLattice.dy - idleLattice.dy),
    ).toBeGreaterThan(5);

    const idleHorizon = computeFallbackWarpDisplacement(640, 400, "horizon", {
      width: 1280,
      height: 800,
      timeSec: 1.5,
      pointerX: -9999,
      pointerY: -9999,
      pointerActive: 0,
      impulses: [],
      reducedMotion: false,
    });
    const hoverHorizon = computeFallbackWarpDisplacement(640, 400, "horizon", {
      width: 1280,
      height: 800,
      timeSec: 1.5,
      pointerX: 600,
      pointerY: 380,
      pointerActive: 1,
      impulses: [],
      reducedMotion: false,
    });
    expect(
      Math.hypot(hoverHorizon.dx - idleHorizon.dx, hoverHorizon.dy - idleHorizon.dy),
    ).toBeGreaterThan(5);

    const idleRipple = computeFallbackWarpDisplacement(640, 400, "ripple", {
      width: 1280,
      height: 800,
      timeSec: 1.5,
      pointerX: -9999,
      pointerY: -9999,
      pointerActive: 0,
      impulses: [],
      reducedMotion: false,
    });
    const hoverRipple = computeFallbackWarpDisplacement(640, 400, "ripple", {
      width: 1280,
      height: 800,
      timeSec: 1.5,
      pointerX: 600,
      pointerY: 380,
      pointerActive: 1,
      impulses: [],
      reducedMotion: false,
    });
    expect(
      Math.hypot(hoverRipple.dx - idleRipple.dx, hoverRipple.dy - idleRipple.dy),
    ).toBeGreaterThan(4);
  });
});
