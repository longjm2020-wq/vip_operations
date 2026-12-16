import { describe, expect, test } from "vitest";
import {
  RIPPLE_LIFETIME_MS,
  RIPPLE_WAVE_SPEED,
  buildContourRings,
  displaceContourVertex,
  pruneRippleImpulses,
} from "../../apps/web/src/workspace-ripple-field.js";

describe("工作台致密等高线波纹动态引擎", () => {
  test("按视口构建多簇平滑等高线环，区分主次等高线且顶点坐标有效", () => {
    const rings = buildContourRings(1440, 900, 72);
    expect(rings.length).toBeGreaterThanOrEqual(70);
    expect(rings.some((r) => r.major)).toBe(true);
    expect(rings.some((r) => !r.major)).toBe(true);
    for (const ring of rings.slice(0, 10)) {
      expect(ring.points).toHaveLength(72);
      expect(ring.points.every((p) => Number.isFinite(p.x) && Number.isFinite(p.y))).toBe(
        true,
      );
    }
  });

  test("鼠标移入与划过波纹会平滑推开等高线顶点并点亮局部流光，过期后恢复平静", () => {
    const vertex = { x: 640, y: 420, phase: 0.8 };
    const idle = displaceContourVertex(
      vertex,
      1000,
      { x: 580, y: 420, active: 0 },
      [],
    );
    const focused = displaceContourVertex(
      vertex,
      1000,
      { x: 580, y: 420, active: 1 },
      [],
    );
    // 鼠标在顶点左侧，顶点应被平滑向右推开并产生高流光能量
    expect(focused.x).toBeGreaterThan(idle.x + 8);
    expect(focused.energy).toBeGreaterThan(0.7);

    // 验证扩散涟漪波前经过顶点时产生位移与流光
    const born = 2000;
    const now = born + 500;
    const waveFrontX = 500 + 0.5 * RIPPLE_WAVE_SPEED + 22;
    const ringVertex = { x: waveFrontX, y: 400, phase: 0.2 };
    const baseAtWave = displaceContourVertex(
      ringVertex,
      now,
      { x: -999, y: -999, active: 0 },
      [],
    );
    const hitByWave = displaceContourVertex(
      ringVertex,
      now,
      { x: -999, y: -999, active: 0 },
      [{ x: 500, y: 400, born, strength: 1.25 }],
    );
    expect(Math.hypot(hitByWave.x - baseAtWave.x, hitByWave.y - baseAtWave.y)).toBeGreaterThan(
      5,
    );
    expect(hitByWave.energy).toBeGreaterThan(0.2);

    // 涟漪过期后不再产生流光与额外位移
    const expired = displaceContourVertex(
      ringVertex,
      born + RIPPLE_LIFETIME_MS + 100,
      { x: -999, y: -999, active: 0 },
      [{ x: 500, y: 400, born, strength: 1.25 }],
    );
    expect(expired.energy).toBe(0);
  });

  test("波源裁剪移除过期脉冲并严格控制并发上限", () => {
    const now = 10000;
    const list = Array.from({ length: 18 }, (_, i) => ({
      x: i * 20,
      y: i * 10,
      born: i < 4 ? now - RIPPLE_LIFETIME_MS - 50 : now - (18 - i) * 40,
      strength: 1,
    }));
    const pruned = pruneRippleImpulses(list, now, 10);
    expect(pruned).toHaveLength(10);
    expect(pruned.every((item) => now - item.born < RIPPLE_LIFETIME_MS)).toBe(true);
  });
});
