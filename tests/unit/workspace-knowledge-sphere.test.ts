import { describe, expect, it } from "vitest";
import {
  buildOrbitalRingPaths,
  buildSphereArcGeometry,
  buildSphereStardustPoints,
  buildSphereWireframePaths,
  fibonacciSpherePoint,
  projectSpherePoint,
  rotateSpherePoint,
  targetAnglesForPoint,
} from "../../apps/web/src/workspace-knowledge-sphere.js";

describe("workspace-knowledge-sphere 3D math", () => {
  it("distributes vertices evenly on a unit sphere without duplicates", () => {
    expect(fibonacciSpherePoint(0, 1)).toEqual({ x: 0, y: 0, z: 1 });

    const points = Array.from({ length: 12 }, (_, idx) =>
      fibonacciSpherePoint(idx, 12),
    );
    for (const p of points) {
      expect(Math.hypot(p.x, p.y, p.z)).toBeCloseTo(1, 6);
    }
    for (let i = 0; i < points.length; i++) {
      for (let j = i + 1; j < points.length; j++) {
        const dist = Math.hypot(
          points[i].x - points[j].x,
          points[i].y - points[j].y,
          points[i].z - points[j].z,
        );
        expect(dist).toBeGreaterThan(0.35);
      }
    }
  });

  it("preserves vector norm during rotation and applies perspective depth scaling", () => {
    const p = fibonacciSpherePoint(3, 10);
    const rotated = rotateSpherePoint(p, 0.85, -0.4);
    expect(Math.hypot(rotated.x, rotated.y, rotated.z)).toBeCloseTo(1, 6);

    const near = projectSpherePoint({ x: 0.4, y: 0.2, z: 0.9 }, 120);
    const far = projectSpherePoint({ x: 0.4, y: 0.2, z: -0.9 }, 120);
    expect(near.scale).toBeGreaterThan(far.scale);
    expect(near.depth).toBeGreaterThan(far.depth);
    expect(Math.hypot(near.px, near.py)).toBeGreaterThan(
      Math.hypot(far.px, far.py),
    );
  });

  it("computes target angles that rotate any distributed sphere node directly to the front", () => {
    for (let total = 2; total <= 16; total += 3) {
      for (let i = 0; i < total; i++) {
        const p = fibonacciSpherePoint(i, total);
        const { yaw, pitch } = targetAnglesForPoint(p);
        const front = rotateSpherePoint(p, yaw, pitch);
        expect(front.x).toBeCloseTo(0, 5);
        expect(front.y).toBeCloseTo(0, 5);
        expect(front.z).toBeCloseTo(1, 5);
      }
    }
  });

  it("generates valid front, back, and equator SVG wireframe paths", () => {
    const { front, back, equator } = buildSphereWireframePaths(0.4, 0.25, 120);
    expect(front.length).toBeGreaterThan(0);
    expect(back.length).toBeGreaterThan(0);
    expect(equator.startsWith("M")).toBe(true);
    for (const seg of [...front, ...back, equator]) {
      expect(seg).not.toContain("NaN");
    }
  });

  it("generates tilted orbital rings, curved 3D arcs with pulse points, and unit stardust", () => {
    const ring = buildOrbitalRingPaths(0.35, 0.24, 160);
    expect(ring.front.length).toBeGreaterThan(0);
    expect(ring.back.length).toBeGreaterThan(0);
    for (const seg of [...ring.front, ...ring.back]) {
      expect(seg.startsWith("M")).toBe(true);
      expect(seg).not.toContain("NaN");
    }

    const a = fibonacciSpherePoint(0, 6);
    const b = fibonacciSpherePoint(4, 6);
    const arc = buildSphereArcGeometry(a, b, 0.35, 0.24, 160, 0.42);
    expect(arc.path.startsWith("M")).toBe(true);
    expect(arc.path).not.toContain("NaN");
    expect(arc.pulse).toBeDefined();
    expect(Number.isFinite(arc.pulse!.px)).toBe(true);
    expect(Number.isFinite(arc.pulse!.py)).toBe(true);

    const dust = buildSphereStardustPoints(40);
    expect(dust).toHaveLength(40);
    for (const p of dust) {
      expect(Math.hypot(p.x, p.y, p.z)).toBeCloseTo(1, 6);
    }
  });
});
