import { describe, expect, test } from "vitest";
import {
  amberFlash,
  amberProjection,
  COURT_HEIGHT,
} from "../../apps/web/src/workspace-amber-field.js";

describe("琥珀光庭", () => {
  test("横竖屏下两片玻璃的折射点始终相连并避开左侧区域", () => {
    for (const width of [360, 900, 1440, 2100]) {
      for (const time of [0, 7, 18, 26]) {
        for (const x of [0, 1]) {
          for (const y of [0, 1]) {
            const view = amberProjection(width, time, { x, y, strength: 1 });
            expect(view.frontX).toBeGreaterThan(width * 0.34);
            expect(view.x).toBeLessThan(width);
            expect(view.y).toBeGreaterThan(0);
            expect(view.frontY).toBeLessThan(COURT_HEIGHT);
            expect(
              view.frontX + Math.cos(view.bend) * view.distance,
            ).toBeCloseTo(view.x);
            expect(
              view.frontY + Math.sin(view.bend) * view.distance,
            ).toBeCloseTo(view.y);
          }
        }
      }
    }
  });

  test("保持缓慢漂移，指针靠近时光束偏转、前片视差更大，离开后恢复", () => {
    const rest = { x: 0.5, y: 0.5, strength: 0 };
    const first = amberProjection(1440, 0, rest);
    const active = amberProjection(1440, 0, { x: 1, y: 0.5, strength: 1 });
    expect(amberProjection(1440, 4, rest).x).not.toBe(first.x);
    expect(active.angle).not.toBe(first.angle);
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
