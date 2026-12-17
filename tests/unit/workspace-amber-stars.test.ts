import { describe, expect, test } from "vitest";
import {
  createAmberStars,
  starMask,
  starPulse,
} from "../../apps/web/src/workspace-amber-stars.js";

describe("琥珀光庭星河", () => {
  test("星河覆盖左侧，在标题、底部输入框和右侧折光附近淡出", () => {
    expect(starMask(0.28, 0.56)).toBeGreaterThan(0.95);
    expect(starMask(0.548, 0.19)).toBeLessThan(0.2);
    expect(starMask(0.42, 0.95)).toBeLessThan(0.05);
    expect(starMask(0.79, 0.4)).toBe(0);
  });
  test("重新进入主题时星点位置和闪烁相位一致", () => {
    const first = createAmberStars();
    expect(first.slice(0, 100)).toEqual(createAmberStars().slice(0, 100));
  });
  test("点亮的星环从落点向外扩散，离开后消散", () => {
    expect(starPulse(90, 0.5)).toBeGreaterThan(starPulse(185, 0.5));
    expect(starPulse(185, 1)).toBeGreaterThan(starPulse(90, 1));
    expect(starPulse(185, 1.65)).toBe(0);
    expect(starPulse(0, Infinity)).toBe(0);
  });
});
