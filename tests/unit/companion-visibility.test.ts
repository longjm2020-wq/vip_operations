import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  XUTI_COMPANION_VISIBLE_EVENT,
  XUTI_COMPANION_VISIBLE_STORAGE_KEY,
  readCompanionVisible,
  subscribeCompanionVisible,
  writeCompanionVisible,
} from "../../apps/web/src/companion-visibility.js";

class MemoryStorage implements Storage {
  private store = new Map<string, string>();
  get length() {
    return this.store.size;
  }
  clear() {
    this.store.clear();
  }
  getItem(key: string) {
    return this.store.has(key) ? this.store.get(key)! : null;
  }
  key(index: number) {
    return Array.from(this.store.keys())[index] ?? null;
  }
  removeItem(key: string) {
    this.store.delete(key);
  }
  setItem(key: string, value: string) {
    this.store.set(key, String(value));
  }
}

describe("小序悬浮形象显隐偏好持久化与事件同步", () => {
  const originalWindow = globalThis.window;

  beforeEach(() => {
    const target = new EventTarget();
    const localStorage = new MemoryStorage();
    const mockWin = Object.assign(target, { localStorage });
    vi.stubGlobal("window", mockWin);
    if (typeof globalThis.CustomEvent === "undefined") {
      class PolyfillCustomEvent<T = unknown> extends Event {
        detail: T;
        constructor(type: string, init?: CustomEventInit<T>) {
          super(type, init);
          this.detail = init?.detail as T;
        }
      }
      vi.stubGlobal("CustomEvent", PolyfillCustomEvent);
    }
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    if (originalWindow !== undefined) {
      globalThis.window = originalWindow;
    }
  });

  it("未设置时默认开启显示小序形象", () => {
    expect(readCompanionVisible()).toBe(true);
  });

  it("写入隐藏与开启状态后持久化并通知订阅者", () => {
    const received: boolean[] = [];
    const unsubscribe = subscribeCompanionVisible((v) => received.push(v));

    expect(writeCompanionVisible(false)).toBe(false);
    expect(readCompanionVisible()).toBe(false);
    expect(window.localStorage.getItem(XUTI_COMPANION_VISIBLE_STORAGE_KEY)).toBe(
      "false",
    );

    expect(writeCompanionVisible(true)).toBe(true);
    expect(readCompanionVisible()).toBe(true);
    expect(window.localStorage.getItem(XUTI_COMPANION_VISIBLE_STORAGE_KEY)).toBe(
      "true",
    );

    unsubscribe();
    writeCompanionVisible(false);
    expect(received).toEqual([false, true]);
  });

  it("监听跨标签页 storage 事件与自定义事件同步状态", () => {
    const received: boolean[] = [];
    const unsubscribe = subscribeCompanionVisible((v) => received.push(v));

    window.localStorage.setItem(XUTI_COMPANION_VISIBLE_STORAGE_KEY, "0");
    const storageEvent = new Event("storage") as Event & { key?: string | null };
    Object.defineProperty(storageEvent, "key", {
      value: XUTI_COMPANION_VISIBLE_STORAGE_KEY,
    });
    window.dispatchEvent(storageEvent);

    window.dispatchEvent(
      new CustomEvent(XUTI_COMPANION_VISIBLE_EVENT, { detail: true }),
    );

    unsubscribe();
    expect(received).toEqual([false, true]);
  });
});
