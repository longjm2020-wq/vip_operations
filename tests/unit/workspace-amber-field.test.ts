import { describe, expect, test } from "vitest";
import {
  amberFlash,
  glassCrossing,
  amberProjection,
  COURT_HEIGHT,
} from "../../apps/web/src/workspace-amber-field.js";

describe("琥珀光庭", () => {
  test("横竖屏下高光始终落在两片玻璃的交点，避开左侧区域", () => {
    for (const width of [360, 900, 1440, 2100]) {
      for (const time of [0, 7, 18, 26]) {
        for (const x of [0, 1]) {
          for (const y of [0, 1]) {
            const view = amberProjection(width, time, { x, y, strength: 1 });
            expect(view.frontX).toBeGreaterThan(width * 0.34);
            expect(view.x).toBeLessThan(width);
            expect(view.y).toBeGreaterThan(0);
            expect(view.frontY).toBeLessThan(COURT_HEIGHT);
            const cross = glassCrossing(view);
            expect(cross.x).toBeGreaterThan(view.frontX);
            expect(cross.x).toBeLessThan(view.x);
            expect(cross.y).toBeGreaterThan(view.y);
            expect(cross.y).toBeLessThan(view.frontY);
            for (const [cx, cy, angle] of [
              [view.x, view.y, view.farAngle],
              [view.frontX, view.frontY, view.nearAngle],
            ]) {
              const scale = 0.5 + 0.5 * view.unit;
              const dx = (cross.x - cx) / scale,
                dy = (cross.y - cy) / scale;
              const u = dx * Math.cos(angle) + dy * Math.sin(angle);
              const v = dy * Math.cos(angle) - dx * Math.sin(angle);
              expect(v).toBeCloseTo((u * u) / 4000, 5);
            }
          }
        }
      }
    }
  });

  test("保持缓慢漂移，指针靠近时玻璃偏转、前片视差更大，离开后恢复", () => {
    const rest = { x: 0.5, y: 0.5, strength: 0 };
    const first = amberProjection(1440, 0, rest);
    const active = amberProjection(1440, 0, { x: 1, y: 0.5, strength: 1 });
    expect(amberProjection(1440, 4, rest).x).not.toBe(first.x);
    expect(active.nearAngle).not.toBe(first.nearAngle);
    expect(active.frontX - first.frontX).toBeGreaterThan(active.x - first.x);
    expect(amberProjection(1440, 0, { x: 1, y: 1, strength: 0 })).toEqual(
      first,
    );
  });

  test("点击金光先增强后淡出", () => {
    expect(amberFlash(0)).toBe(0);
    expect(amberFlash(0.13)).toBeGreaterThan(0.8);
    expect(amberFlash(1)).toBeLessThan(amberFlash(0.13));
    expect(amberFlash(1.8)).toBe(0);
    expect(amberFlash(Infinity)).toBe(0);
  });
});
