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

describe("工作台动态背景配置", () => {
  test("内置四套动态方案，默认量子神经织网", () => {
    const ids = WORKSPACE_BACKDROP_THEMES.map((item) => item.id);
    expect(ids).toEqual(["ripple", "lattice", "horizon", "pulse"]);
    expect(DEFAULT_WORKSPACE_BACKDROP_ID).toBe("lattice");
    for (const theme of WORKSPACE_BACKDROP_THEMES) {
      expect(resolveWorkspaceBackdropId(theme.id)).toBe(theme.id);
      expect(theme.kind).toBe("dynamic");
      expect(theme.label.length).toBeGreaterThan(0);
      expect(theme.src.startsWith("/brand/workspace-")).toBe(true);
      expect(theme.ambientAlpha).toBeGreaterThan(0);
      expect(theme.ambientAlpha).toBeLessThanOrEqual(0.1);
    }
  });

  test("沿用第四张背景的选择，停用上传背景后回退到默认方案", () => {
    expect(resolveWorkspaceBackdropId("amber")).toBe("pulse");
    expect(getWorkspaceBackdropTheme("amber").label).toBe("蓝移脉冲");
    for (const id of ["custom", "silicon", "cyber-heritage", "unknown-id", null]) {
      expect(resolveWorkspaceBackdropId(id)).toBe(DEFAULT_WORKSPACE_BACKDROP_ID);
    }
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

    store.set("xuti.workspace.backdrop.v2:u:303", "amber");
    store.set("xuti.workspace.backdrop.v2:u:404", "custom");
    store.set("xuti.workspace.backdrop.custom.v2:u:404", "data:image/webp;base64,AAAA");
    expect(setWorkspaceBackdropAccount("303")).toBe("pulse");
    expect(setWorkspaceBackdropAccount("404")).toBe("lattice");
    expect(store.has("xuti.workspace.backdrop.custom.v2:u:404")).toBe(true);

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
