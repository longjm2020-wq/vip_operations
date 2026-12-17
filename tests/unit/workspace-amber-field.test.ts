import { describe, expect, test } from "vitest";
import {
  amberFlash,
  amberProjection,
  FLOOR,
} from "../../apps/web/src/workspace-amber-field.js";

describe("琥珀光庭", () => {
  test("横竖屏日轮在玻璃拱内，静止时缓慢移动，光束随指针偏转", () => {
    for (const width of [360, 900, 1440, 2100]) {
      const rest = { x: 0.5, y: 0.5, strength: 0 };
      const first = amberProjection(width, 0, rest);
      expect(amberProjection(width, 4, rest).sunX).not.toBe(first.sunX);
      for (const direction of [0, 1]) {
        const view = amberProjection(width, 4, {
          x: direction,
          y: direction,
          strength: 1,
        });
        expect(view.angle).not.toBe(first.angle);
        expect(Math.abs(view.sunX - view.center) + view.unit * 54).toBeLessThan(
          view.unit * 145,
        );
        expect(view.sunY + view.unit * 54).toBeLessThan(FLOOR);
        expect(view.sunX + view.unit * 54).toBeLessThan(width);
      }
      expect(amberProjection(width, 0, { x: 0, y: 0, strength: 0 })).toEqual(
        first,
      );
    }
  });

  test("点击金光先增强后淡出", () => {
    expect(amberFlash(0)).toBe(0);
    expect(amberFlash(0.13)).toBeGreaterThan(0.8);
    expect(amberFlash(1)).toBeLessThan(amberFlash(0.13));
    expect(amberFlash(1.8)).toBe(0);
    expect(amberFlash(Infinity)).toBe(0);
  });
});
