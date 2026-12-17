import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { appThemes } from "../../apps/web/src/workspace-theme.js";
import { resolveDualTrendHoverIndex } from "../../apps/web/src/compass-trend-data.js";

const root = path.resolve(import.meta.dirname, "../..");

describe("全站点击焦点边框清理与 360° 趋势图悬浮数据标签", () => {
  it("Ant Design 深浅主题均关闭默认 3px 粗蓝焦点外框", () => {
    for (const mode of ["dark", "light"] as const) {
      const token = appThemes[mode].token as Record<string, unknown>;
      expect(token.focusOutline).toBe(false);
      expect(token.lineWidthFocus).toBe(0);
    }
  });

  it("全局样式在鼠标/触控模式下隐藏所有非表格查找高亮元素的焦点外边框", () => {
    const themeCss = readFileSync(
      path.join(root, "apps/web/src/theme.css"),
      "utf8",
    );
    expect(themeCss).toContain(
      ':root:not([data-focus-mode="keyboard"]) *:not([data-table-find-cell]):is(:focus, :focus-visible)',
    );
    expect(themeCss).toContain("outline: none !important;");
    expect(themeCss).not.toContain(
      ":where(.ant-btn, .ant-input, .ant-select-selector, .ant-segmented-item):focus-visible",
    );
  });

  it("resolveDualTrendHoverIndex 按鼠标水平坐标精确映射趋势图日期索引", () => {
    // 25 天趋势，容器宽 560，padXRatio = 14 / 560 = 0.025（有效绘图区 14..546）
    const padRatio = 14 / 560;
    expect(resolveDualTrendHoverIndex(0, 0, 560, padRatio, 25)).toBe(0);
    expect(resolveDualTrendHoverIndex(14, 0, 560, padRatio, 25)).toBe(0);
    expect(resolveDualTrendHoverIndex(280, 0, 560, padRatio, 25)).toBe(12);
    expect(resolveDualTrendHoverIndex(546, 0, 560, padRatio, 25)).toBe(24);
    expect(resolveDualTrendHoverIndex(600, 0, 560, padRatio, 25)).toBe(24);
    // 带容器左偏移量 rectLeft = 100
    expect(resolveDualTrendHoverIndex(380, 100, 560, padRatio, 25)).toBe(12);
    // 单天数据与空宽边界安全兜底
    expect(resolveDualTrendHoverIndex(200, 0, 560, padRatio, 1)).toBe(0);
    expect(resolveDualTrendHoverIndex(200, 0, 0, padRatio, 25)).toBe(0);
  });
});
