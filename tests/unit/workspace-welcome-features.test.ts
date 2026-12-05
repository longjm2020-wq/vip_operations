import { describe, expect, test } from "vitest";
import {
  WELCOME_FEATURE_POOL,
  buildDecodeFrame,
  pickWelcomeShowcase,
} from "../../apps/web/src/workspace-welcome-features.js";

function seededRng(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

describe("待命欢迎页 AI 能力漂浮星场与机器码解码", () => {
  test("随机抽取指定数量不重复能力并分配安全可视坐标", () => {
    const placed = pickWelcomeShowcase(WELCOME_FEATURE_POOL, 6, seededRng(42));
    expect(placed).toHaveLength(6);
    const ids = new Set(placed.map((item) => item.feature.id));
    expect(ids.size).toBe(6);

    for (const { slot } of placed) {
      expect(slot.xPct).toBeGreaterThanOrEqual(12);
      expect(slot.xPct).toBeLessThanOrEqual(88);
      expect(slot.yPct).toBeGreaterThanOrEqual(18);
      expect(slot.yPct).toBeLessThanOrEqual(76);
      expect(slot.floatDurationSec).toBeGreaterThanOrEqual(7.5);
    }
  });

  test("机器码解码严格经历待机 -> 机器码快速滚动 -> 逐字翻译 -> 完整可读文字", () => {
    const title = "AI智能剪辑";
    const before = buildDecodeFrame(title, -10);
    expect(before).toEqual({ decodedText: "", scrambleText: "", done: false });

    const scrambling = buildDecodeFrame(title, 180, {
      scrambleDurationMs: 400,
      charIntervalMs: 90,
    });
    expect(scrambling.decodedText).toBe("");
    expect(scrambling.scrambleText.length).toBeGreaterThanOrEqual(2);
    expect(scrambling.done).toBe(false);

    const mid = buildDecodeFrame(title, 550, {
      scrambleDurationMs: 400,
      charIntervalMs: 90,
    });
    expect(mid.decodedText.length).toBeGreaterThan(0);
    expect(mid.decodedText.length).toBeLessThan(Array.from(title).length);
    expect(title.startsWith(mid.decodedText)).toBe(true);
    expect(mid.scrambleText.length).toBeGreaterThan(0);
    expect(mid.done).toBe(false);

    const finished = buildDecodeFrame(title, 1500, {
      scrambleDurationMs: 400,
      charIntervalMs: 90,
    });
    expect(finished).toEqual({
      decodedText: title,
      scrambleText: "",
      done: true,
    });
  });
});
