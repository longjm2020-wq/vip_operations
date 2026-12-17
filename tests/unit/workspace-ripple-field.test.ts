import { describe, expect, test } from "vitest";
import {
  MARCHING_SQUARES_EDGES,
  RIPPLE_LIFETIME_MS,
  RIPPLE_WAVE_SPEED,
  baseTerrainHeight,
  pruneRippleImpulses,
  sampleTerrainHeight,
  sampleRippleDisturbance,
  traceContourPolylines,
} from "../../apps/web/src/workspace-ripple-field.js";

import { sampleTideGrid } from "../../apps/web/src/workspace-ripple-tide.js";

describe("工作台连续拓扑等高线波纹动态引擎", () => {
  test("基础地形场连续平滑且随时间缓慢起伏", () => {
    const t0 = baseTerrainHeight(480, 360, 1440, 900, 0);
    const t1 = baseTerrainHeight(480, 360, 1440, 900, 6);
    expect(Number.isFinite(t0)).toBe(true);
    expect(Number.isFinite(t1)).toBe(true);
    expect(t0).not.toBeCloseTo(t1, 4);
  });

  test("鼠标隆起与扩散涟漪会在局部平滑抬升/波动标量场，过期后复原", () => {
    const base = sampleTerrainHeight(
      640,
      420,
      1440,
      900,
      1000,
      { x: 640, y: 420, active: 0 },
      [],
    );
    const focused = sampleTerrainHeight(
      640,
      420,
      1440,
      900,
      1000,
      { x: 640, y: 420, active: 1 },
      [],
    );
    expect(focused).toBeGreaterThan(base + 0.2);

    const born = 2000;
    const now = born + 500;
    const waveFrontX = 500 + 0.5 * RIPPLE_WAVE_SPEED + 25;
    const calm = sampleTerrainHeight(
      waveFrontX,
      400,
      1440,
      900,
      now,
      { x: -999, y: -999, active: 0 },
      [],
    );
    const hit = sampleTerrainHeight(
      waveFrontX,
      400,
      1440,
      900,
      now,
      { x: -999, y: -999, active: 0 },
      [{ x: 500, y: 400, born, strength: 1.2 }],
    );
    expect(Math.abs(hit - calm)).toBeGreaterThan(0.05);

    const expired = sampleTerrainHeight(
      waveFrontX,
      400,
      1440,
      900,
      born + RIPPLE_LIFETIME_MS + 100,
      { x: -999, y: -999, active: 0 },
      [{ x: 500, y: 400, born, strength: 1.2 }],
    );
    expect(expired).toBeCloseTo(
      sampleTerrainHeight(
        waveFrontX,
        400,
        1440,
        900,
        born + RIPPLE_LIFETIME_MS + 100,
        { x: -999, y: -999, active: 0 },
        [],
      ),
      6,
    );
  });

  test("光丝与前景共享波峰位移，边缘取样不会越界", () => {
    const pointer = { x: 520, y: 400, active: 0.8 };
    const impulses = [{ x: 400, y: 400, born: 100, strength: 1 }];
    const rise = sampleRippleDisturbance(520, 400, 600, pointer, impulses);
    expect(rise).toBeGreaterThan(0.2);
    const field = new Float32Array([0, 0, 0, rise]);
    const grid = { cols: 1, rows: 1 };
    expect(sampleTideGrid(grid, field, 1, 1)).toBeCloseTo(
      sampleTerrainHeight(520, 400, 1440, 900, 600, pointer, impulses) -
        baseTerrainHeight(520, 400, 1440, 900, 0.6),
    );
    expect(sampleTideGrid(grid, field, 0.5, 0.5)).toBeCloseTo(rise / 4);
    expect(sampleTideGrid(grid, field, 1.2, 1.1)).toBeCloseTo(rise);
    expect(sampleTideGrid(grid, field, 0.5, -0.1)).toBe(0);
  });

  test("拓扑等高线追踪能将闭合环与边界线完整串接成有序连续折线", () => {
    // 构造一个中央单峰高斯高度场（12x10），验证提取出单个完整闭合环
    const cols = 12;
    const rows = 10;
    const heights = new Float32Array((cols + 1) * (rows + 1));
    for (let gy = 0; gy <= rows; gy++) {
      for (let gx = 0; gx <= cols; gx++) {
        const dx = gx - cols / 2;
        const dy = gy - rows / 2;
        heights[gy * (cols + 1) + gx] = Math.exp(-(dx * dx + dy * dy) / 8);
      }
    }
    const loops = traceContourPolylines(heights, cols, rows, 20, 20, 0.5);
    expect(loops).toHaveLength(1);
    expect(loops[0].closed).toBe(true);
    expect(loops[0].coords.length).toBeGreaterThanOrEqual(16);

    // 验证波源裁剪与 Marching Squares 掩码表完整
    expect(MARCHING_SQUARES_EDGES).toHaveLength(16);
    const now = 10000;
    const pruned = pruneRippleImpulses(
      Array.from({ length: 16 }, (_, i) => ({
        x: i * 10,
        y: i * 10,
        born: i < 4 ? now - RIPPLE_LIFETIME_MS - 10 : now - (16 - i) * 50,
        strength: 1,
      })),
      now,
      10,
    );
    expect(pruned).toHaveLength(10);
  });
});
