import { describe, expect, test } from "vitest";
import {
  DEFAULT_WORKSPACE_BACKDROP_ID,
  WORKSPACE_BACKDROP_THEMES,
  getWorkspaceBackdropTheme,
  resolveWorkspaceBackdropId,
} from "../../apps/web/src/workspace-backdrop-themes.js";

describe("工作台内置与自定义暗调背景配置", () => {
  test("内置四套动态方案，默认深海波纹", () => {
    const ids = WORKSPACE_BACKDROP_THEMES.map((item) => item.id);
    expect(ids).toEqual(["ripple", "lattice", "horizon", "amber"]);
    expect(DEFAULT_WORKSPACE_BACKDROP_ID).toBe("ripple");
    for (const theme of WORKSPACE_BACKDROP_THEMES) {
      expect(resolveWorkspaceBackdropId(theme.id, true)).toBe(theme.id);
      expect(theme.kind).toBe("dynamic");
      expect(theme.label.length).toBeGreaterThan(0);
      expect(theme.src.startsWith("/brand/workspace-")).toBe(true);
      expect(theme.ambientAlpha).toBeGreaterThan(0);
      expect(theme.ambientAlpha).toBeLessThanOrEqual(0.1);
    }
  });

  test("支持自定义上传背景解析，缺失图片或旧版 ID 自动回退默认方案", () => {
    const fakeDataUrl = "data:image/webp;base64,UklGRh4AAABXRUJQVlA4TBEAAAAvAAAAAAfQ//73v/+BiOh/AAA=";
    expect(resolveWorkspaceBackdropId("custom", true)).toBe("custom");
    expect(resolveWorkspaceBackdropId("custom", false)).toBe(
      DEFAULT_WORKSPACE_BACKDROP_ID,
    );
    const customTheme = getWorkspaceBackdropTheme("custom", fakeDataUrl);
    expect(customTheme.id).toBe("custom");
    expect(customTheme.label).toBe("自定义背景");
    expect(customTheme.src).toBe(fakeDataUrl);

    // 缺失自定义图或传入已移除的旧方案 ID 时回退默认方案
    expect(getWorkspaceBackdropTheme("custom", null).id).toBe(
      DEFAULT_WORKSPACE_BACKDROP_ID,
    );
    expect(resolveWorkspaceBackdropId("silicon", false)).toBe(
      DEFAULT_WORKSPACE_BACKDROP_ID,
    );
    expect(resolveWorkspaceBackdropId("cyber-heritage", false)).toBe(
      DEFAULT_WORKSPACE_BACKDROP_ID,
    );
    expect(resolveWorkspaceBackdropId("unknown-id", false)).toBe(
      DEFAULT_WORKSPACE_BACKDROP_ID,
    );
  });
});
