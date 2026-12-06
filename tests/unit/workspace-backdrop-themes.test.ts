import { describe, expect, test } from "vitest";
import {
  DEFAULT_WORKSPACE_BACKDROP_ID,
  WORKSPACE_BACKDROP_THEMES,
  getWorkspaceBackdropTheme,
  resolveWorkspaceBackdropId,
} from "../../apps/web/src/workspace-backdrop-themes.js";

describe("工作台多套暗调背景主题配置", () => {
  test("包含量子神经织网、事件视界、硅基晶圆与赛博非遗 4 套完整方案", () => {
    const ids = WORKSPACE_BACKDROP_THEMES.map((item) => item.id);
    expect(ids).toEqual(["lattice", "horizon", "silicon", "cyber-heritage"]);
    expect(DEFAULT_WORKSPACE_BACKDROP_ID).toBe("lattice");
    for (const theme of WORKSPACE_BACKDROP_THEMES) {
      expect(theme.label.length).toBeGreaterThan(0);
      expect(theme.src.startsWith("/brand/workspace-")).toBe(true);
      expect(theme.ambientAlpha).toBeGreaterThan(0);
      expect(theme.ambientAlpha).toBeLessThanOrEqual(0.1);
    }
  });

  test("旧版或非法主题 ID 自动回退至默认量子神经织网方案", () => {
    expect(resolveWorkspaceBackdropId("lattice")).toBe("lattice");
    expect(resolveWorkspaceBackdropId("horizon")).toBe("horizon");
    expect(resolveWorkspaceBackdropId("silicon")).toBe("silicon");
    expect(resolveWorkspaceBackdropId("cyber-heritage")).toBe("cyber-heritage");
    expect(resolveWorkspaceBackdropId("space")).toBe(
      DEFAULT_WORKSPACE_BACKDROP_ID,
    );
    expect(resolveWorkspaceBackdropId("monolith")).toBe(
      DEFAULT_WORKSPACE_BACKDROP_ID,
    );
    expect(resolveWorkspaceBackdropId("unknown-id")).toBe(
      DEFAULT_WORKSPACE_BACKDROP_ID,
    );
    expect(resolveWorkspaceBackdropId(null)).toBe(DEFAULT_WORKSPACE_BACKDROP_ID);
    expect(getWorkspaceBackdropTheme("silicon").src).toBe(
      "/brand/workspace-silicon-reveal.jpg",
    );
    expect(getWorkspaceBackdropTheme("cyber-heritage").src).toBe(
      "/brand/workspace-cyber-heritage-reveal.jpg",
    );
  });
});
