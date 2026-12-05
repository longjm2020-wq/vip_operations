import { describe, expect, test } from "vitest";
import {
  DEFAULT_WORKSPACE_BACKDROP_ID,
  WORKSPACE_BACKDROP_THEMES,
  getWorkspaceBackdropTheme,
  resolveWorkspaceBackdropId,
} from "../../apps/web/src/workspace-backdrop-themes.js";

describe("待命页多套暗调底图主题配置", () => {
  test("包含宇航员、暗夜丝绸、深空星轨与立裁扫描 4 套完整方案", () => {
    const ids = WORKSPACE_BACKDROP_THEMES.map((item) => item.id);
    expect(ids).toEqual(["space", "silk", "orbit", "atelier"]);
    for (const theme of WORKSPACE_BACKDROP_THEMES) {
      expect(theme.label.length).toBeGreaterThan(0);
      expect(theme.src.startsWith("/brand/workspace-")).toBe(true);
      expect(theme.ambientAlpha).toBeGreaterThan(0);
      expect(theme.ambientAlpha).toBeLessThanOrEqual(0.1);
    }
  });

  test("未知或非法主题 ID 自动回退至默认宇航员方案", () => {
    expect(resolveWorkspaceBackdropId("silk")).toBe("silk");
    expect(resolveWorkspaceBackdropId("orbit")).toBe("orbit");
    expect(resolveWorkspaceBackdropId("atelier")).toBe("atelier");
    expect(resolveWorkspaceBackdropId("unknown-id")).toBe(
      DEFAULT_WORKSPACE_BACKDROP_ID,
    );
    expect(resolveWorkspaceBackdropId(null)).toBe(DEFAULT_WORKSPACE_BACKDROP_ID);
    expect(getWorkspaceBackdropTheme("atelier").fit).toBe("cover");
    expect(getWorkspaceBackdropTheme("space").fit).toBe("astronaut-extend");
  });
});
