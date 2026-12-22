import { describe, expect, test } from "vitest";
import {
  HORIZON_FLARE_LIFETIME_MS,
  applyGravitationalLensing,
  computeHorizonFlareEnergy,
  createAccretionParticles,
  getHorizonGeometry,
  spawnHorizonBurstParticles,
  spawnHorizonTrailParticles,
  stepAccretionParticles,
  stepHorizonBurstParticles,
} from "../../apps/web/src/workspace-horizon-field.js";
import { isSoftwareWebGLRenderer } from "../../apps/web/src/workspace-horizon-shader.js";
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
  });

  test("事件视界提供3D轨道视差、相对论耀斑波前以及拖尾与暗影遮挡", () => {
    const geomRest = getHorizonGeometry(1440, 900, {
      x: 720,
      y: 450,
      active: 0,
    });
    const geomMoved = getHorizonGeometry(1440, 900, {
      x: 1200,
      y: 260,
      active: 1,
    });
    expect(geomMoved.yaw).not.toBe(geomRest.yaw);
    expect(geomMoved.pitch).not.toBe(geomRest.pitch);
    expect(geomRest.diskInner).toBeCloseTo(geomRest.eventRadius * 1.48, 4);
    expect(geomRest.diskOuter).toBeGreaterThan(geomRest.diskInner);

    // 相对论点击吸积耀斑随时间向外推进，超过生命周期自动归零
    const early = computeHorizonFlareEnergy(
      [{ x: 640, y: 400, born: 1000, strength: 1.0 }],
      1250,
    );
    const late = computeHorizonFlareEnergy(
      [{ x: 640, y: 400, born: 1000, strength: 1.0 }],
      2100,
    );
    const expired = computeHorizonFlareEnergy(
      [{ x: 640, y: 400, born: 1000, strength: 1.0 }],
      1000 + HORIZON_FLARE_LIFETIME_MS + 10,
    );
    expect(early[0].intensity).toBeGreaterThan(0.15);
    expect(late[0].front).toBeGreaterThan(early[0].front);
    expect(expired[0].intensity).toBe(0);

    // 粒子更新后应生成切向拖尾前帧坐标，后半弧落入视界暗影区时标记 occluded
    const particles = createAccretionParticles(1440, 900);
    particles[0].angle = Math.PI * 1.5; // 后半弧正中
    particles[0].angularSpeed = 0;
    particles[0].orbitRadius = geomRest.eventRadius * 0.8;
    particles[0].verticalOffset = 0;
    stepAccretionParticles(
      particles,
      geomRest.cx,
      geomRest.cy,
      geomRest.eventRadius,
      0.016,
      1000,
      { x: -9999, y: -9999, active: 0 },
      [],
      geomRest.pitch,
    );
    expect(particles[0].inFront).toBe(false);
    expect(particles[0].occluded).toBe(true);
    expect(particles[0].boost).toBe(0);

    const trailDist = Math.hypot(
      particles[1].x - particles[1].prevX,
      particles[1].y - particles[1].prevY,
    );
    expect(trailDist).toBeGreaterThan(2);
  });

  test("软件光栅器检测准确区分 CPU 回退与硬件 GPU", () => {
    expect(
      isSoftwareWebGLRenderer(
        "ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver)",
      ),
    ).toBe(true);
    expect(isSoftwareWebGLRenderer("llvmpipe (LLVM 15.0.7, 256 bits)")).toBe(true);
    expect(isSoftwareWebGLRenderer("Microsoft Basic Render Driver")).toBe(true);
    expect(isSoftwareWebGLRenderer("NVIDIA GeForce RTX 4070")).toBe(false);
    expect(isSoftwareWebGLRenderer("Apple M3")).toBe(false);
    expect(isSoftwareWebGLRenderer("Intel(R) Iris(R) Xe Graphics")).toBe(false);
    expect(isSoftwareWebGLRenderer(null)).toBe(false);
  });

  test("鼠标电浆粒子爆炸与拖尾火花支持全向爆裂、阻尼衰减、到期清理与视界吞噬", () => {
    const burst = spawnHorizonBurstParticles(900, 520, 40, 1.0, 7);
    expect(burst).toHaveLength(40);
    expect(burst.some((p) => p.vx > 50)).toBe(true);
    expect(burst.some((p) => p.vx < -50)).toBe(true);
    expect(burst.some((p) => p.vy > 50)).toBe(true);
    expect(burst.some((p) => p.vy < -50)).toBe(true);
    expect(burst.some((p) => p.spark)).toBe(true);

    const trail = spawnHorizonTrailParticles(900, 520, 28, 0, 11);
    expect(trail.length).toBeGreaterThanOrEqual(2);
    expect(trail.length).toBeLessThanOrEqual(4);

    // 推进 0.12s 后速度应因阻尼下降且坐标离开爆心
    const v0 = Math.hypot(burst[0].vx, burst[0].vy);
    const stepped = stepHorizonBurstParticles(burst, 700, 450, 90, 0.12);
    expect(stepped.length).toBeGreaterThan(0);
    const v1 = Math.hypot(stepped[0].vx, stepped[0].vy);
    expect(v1).toBeLessThan(v0);
    expect(Math.hypot(stepped[0].x - 900, stepped[0].y - 520)).toBeGreaterThan(10);

    // 超出生命周期自动回收
    const expired = stepHorizonBurstParticles(burst, 700, 450, 90, 3.0);
    expect(expired).toHaveLength(0);

    // 落入黑洞事件视界内部应被吞噬剔除
    const swallowed = stepHorizonBurstParticles(
      [
        {
          x: 700,
          y: 450,
          prevX: 700,
          prevY: 450,
          vx: 10,
          vy: 0,
          age: 0,
          life: 1.0,
          size: 1.5,
          drag: 2.0,
          hueMix: 0.2,
          spark: true,
        },
      ],
      700,
      450,
      90,
      0.016,
    );
    expect(swallowed).toHaveLength(0);
  });
});
