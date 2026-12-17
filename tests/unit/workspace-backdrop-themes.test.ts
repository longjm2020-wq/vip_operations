import { afterEach, describe, expect, test, vi } from "vitest";
import {
  DEFAULT_WORKSPACE_BACKDROP_ID,
  WORKSPACE_BACKDROP_THEMES,
  getWorkspaceBackdropTheme,
  readWorkspaceBackdropId,
  resolveWorkspaceBackdropId,
  setWorkspaceBackdropAccount,
  writeWorkspaceBackdropId,
} from "../../apps/web/src/workspace-backdrop-themes.js";

describe("工作台内置与自定义暗调背景配置", () => {
  test("内置四套动态方案，默认量子神经织网", () => {
    const ids = WORKSPACE_BACKDROP_THEMES.map((item) => item.id);
    expect(ids).toEqual(["ripple", "lattice", "horizon", "amber"]);
    expect(DEFAULT_WORKSPACE_BACKDROP_ID).toBe("lattice");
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

  afterEach(() => {
    setWorkspaceBackdropAccount(null);
    vi.unstubAllGlobals();
  });

  test("所有账号初始默认背景均为量子神经织网，且不同账号切换背景互不串联", () => {
    const store = new Map<string, string>();
    const fakeWindow = {
      localStorage: {
        getItem: (key: string) => store.get(key) ?? null,
        setItem: (key: string, value: string) => {
          store.set(key, value);
        },
        removeItem: (key: string) => {
          store.delete(key);
        },
      },
      dispatchEvent: vi.fn(),
    };
    vi.stubGlobal("window", fakeWindow);
    vi.stubGlobal("CustomEvent", class {
      type: string;
      detail: unknown;
      constructor(type: string, init?: { detail?: unknown }) {
        this.type = type;
        this.detail = init?.detail;
      }
    });

    // 账号 A 初始默认为量子神经织网，手动切换到事件视界
    expect(setWorkspaceBackdropAccount("101")).toBe("lattice");
    expect(readWorkspaceBackdropId()).toBe("lattice");
    writeWorkspaceBackdropId("horizon");
    expect(readWorkspaceBackdropId()).toBe("horizon");

    // 切换到新账号 B：初始默认仍为量子神经织网，不受账号 A 影响
    expect(setWorkspaceBackdropAccount("202")).toBe("lattice");
    expect(readWorkspaceBackdropId()).toBe("lattice");

    // 切回账号 A：保留账号 A 之前手动选择的事件视界
    expect(setWorkspaceBackdropAccount("101")).toBe("horizon");
    expect(readWorkspaceBackdropId()).toBe("horizon");
  });
});
