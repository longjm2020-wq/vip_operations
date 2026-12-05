import { describe, expect, test } from "vitest";
import {
  WELCOME_FEATURE_POOL,
  buildDecodeFrame,
  buildWelcomeHeadlines,
  createSwarmBodies,
  pickWelcomeShowcase,
  stepSwarmBodies,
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
      expect(slot.yPct).toBeGreaterThanOrEqual(29);
      expect(slot.yPct).toBeLessThanOrEqual(76);
      expect(slot.floatDurationSec).toBeGreaterThanOrEqual(4.5);
    }

    const headlines = buildWelcomeHeadlines("Loong龙");
    expect(headlines.length).toBeGreaterThanOrEqual(4);
    expect(headlines[0]).toContain("Loong龙");

    // 切换下一批时优先轮换上一批未出现的能力，并生成不同随机排列
    const nextBatch = pickWelcomeShowcase(
      WELCOME_FEATURE_POOL,
      6,
      seededRng(99),
      placed.map((item) => item.feature.id),
    );
    expect(nextBatch).toHaveLength(6);
    const overlap = nextBatch.filter((item) => ids.has(item.feature.id));
    expect(overlap.length).toBeLessThan(6);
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

  test("蜂群飞行物理保持安全边界、自动齐飞巡航并在鼠标靠近时磁吸减速", () => {
    const placed = pickWelcomeShowcase(WELCOME_FEATURE_POOL, 6, seededRng(7));
    const arena = {
      width: 1400,
      height: 800,
      topSafe: 146,
      bottomSafe: 94,
      cardWidth: 236,
      cardHeight: 58,
    };
    const bodies = createSwarmBodies(placed, arena, false);
    const startX = bodies[0].x;
    for (let step = 0; step < 240; step++) {
      stepSwarmBodies(bodies, arena, 0.016, step * 0.016, null, false);
    }
    expect(bodies[0].x).not.toBe(startX);
    for (const b of bodies) {
      expect(b.x).toBeGreaterThanOrEqual(arena.cardWidth / 2 + 22);
      expect(b.x).toBeLessThanOrEqual(arena.width - arena.cardWidth / 2 - 22);
      expect(b.y).toBeGreaterThanOrEqual(arena.topSafe + arena.cardHeight / 2);
      expect(b.y).toBeLessThanOrEqual(
        arena.height - arena.bottomSafe - arena.cardHeight / 2,
      );
    }
    // 连续多帧巡航后，任意两张卡片不应发生矩形边角重叠
    for (let i = 0; i < bodies.length; i++) {
      for (let j = i + 1; j < bodies.length; j++) {
        const dx = Math.abs(bodies[i].x - bodies[j].x);
        const dy = Math.abs(bodies[i].y - bodies[j].y);
        expect(dx >= arena.cardWidth || dy >= arena.cardHeight).toBe(true);
      }
    }

    // 鼠标贴近第 0 张卡片时触发磁吸标记并降低速度便于点击
    const nearPointer = { x: bodies[0].x + 30, y: bodies[0].y + 10 };
    stepSwarmBodies(bodies, arena, 0.016, 1.0, nearPointer, false);
    expect(bodies[0].attracted).toBe(true);
  });
});
