import { afterEach, describe, expect, it, vi } from "vitest";

const clientFlags = vi.hoisted(() => ({
  desktop: true,
  embed: true,
  extensionDetected: false,
  extensionEmbedPref: true,
}));

vi.mock("../../apps/web/src/desktop-client.js", () => ({
  isDesktopClient: () => clientFlags.desktop,
  canEmbedLocalBrowser: () => clientFlags.embed,
}));

vi.mock("../../apps/web/src/browser-extension-client.js", () => ({
  isBrowserExtensionDetected: () => clientFlags.extensionDetected,
  getBrowserEmbedPreference: () => clientFlags.extensionEmbedPref,
}));

import {
  EMBEDDED_BROWSER_OPEN_EVENT,
  consumePendingEmbeddedBrowserUrl,
  openAssistantWebsite,
  prepareAssistantWebsite,
} from "../../apps/web/src/assistant-open-website.js";

describe("assistant-open-website embedded browser routing", () => {
  afterEach(() => {
    clientFlags.extensionDetected = false;
    clientFlags.extensionEmbedPref = true;
    consumePendingEmbeddedBrowserUrl();
    vi.unstubAllGlobals();
  });

  it("routes desktop website opening to embedded right-rail browser without calling window.open", () => {
    clientFlags.desktop = true;
    clientFlags.embed = true;

    const dispatched: Array<{ type: string; detail?: { url?: string } }> = [];
    const openSpy = vi.fn();
    vi.stubGlobal("window", {
      location: { origin: "https://vip-web-production.up.railway.app" },
      open: openSpy,
      dispatchEvent: (ev: { type: string; detail?: { url?: string } }) => {
        dispatched.push(ev);
        return true;
      },
    });
    vi.stubGlobal(
      "CustomEvent",
      class MockCustomEvent {
        type: string;
        detail?: { url?: string };
        constructor(type: string, init?: { detail?: { url?: string } }) {
          this.type = type;
          this.detail = init?.detail;
        }
      },
    );

    const res = openAssistantWebsite("https://www.qq.com/");
    expect(res).toBe("embedded");
    expect(openSpy).not.toHaveBeenCalled();
    expect(dispatched).toHaveLength(1);
    expect(dispatched[0].type).toBe(EMBEDDED_BROWSER_OPEN_EVENT);
    expect(dispatched[0].detail?.url).toBe("https://www.qq.com/");
    expect(consumePendingEmbeddedBrowserUrl()).toBe("https://www.qq.com/");
    expect(consumePendingEmbeddedBrowserUrl()).toBeUndefined();
  });

  it("routes web browser with XUTI extension to right-rail ExtensionEmbeddedBrowser without calling window.open", () => {
    clientFlags.desktop = false;
    clientFlags.embed = false;
    clientFlags.extensionDetected = true;
    clientFlags.extensionEmbedPref = true;

    const dispatched: Array<{ type: string; detail?: { url?: string } }> = [];
    const openSpy = vi.fn();
    vi.stubGlobal("window", {
      location: { origin: "https://vip-web-production.up.railway.app" },
      open: openSpy,
      dispatchEvent: (ev: { type: string; detail?: { url?: string } }) => {
        dispatched.push(ev);
        return true;
      },
    });
    vi.stubGlobal(
      "CustomEvent",
      class MockCustomEvent {
        type: string;
        detail?: { url?: string };
        constructor(type: string, init?: { detail?: { url?: string } }) {
          this.type = type;
          this.detail = init?.detail;
        }
      },
    );

    const res = openAssistantWebsite("https://www.qq.com/", "user-1");
    expect(res).toBe("embedded");
    expect(openSpy).not.toHaveBeenCalled();
    expect(dispatched).toHaveLength(1);
    expect(dispatched[0].type).toBe(EMBEDDED_BROWSER_OPEN_EVENT);
    expect(dispatched[0].detail?.url).toBe("https://www.qq.com/");
  });

  it("opens right-rail browser panel on pending website lookup without spawning popup", () => {
    clientFlags.desktop = true;
    clientFlags.embed = true;

    const dispatched: Array<{ type: string; detail?: { url?: string } }> = [];
    const openSpy = vi.fn();
    vi.stubGlobal("window", {
      location: { origin: "https://vip-web-production.up.railway.app" },
      open: openSpy,
      dispatchEvent: (ev: { type: string; detail?: { url?: string } }) => {
        dispatched.push(ev);
        return true;
      },
    });
    vi.stubGlobal(
      "CustomEvent",
      class MockCustomEvent {
        type: string;
        detail?: { url?: string };
        constructor(type: string, init?: { detail?: { url?: string } }) {
          this.type = type;
          this.detail = init?.detail;
        }
      },
    );

    const res = prepareAssistantWebsite("11111111-2222-3333-4444-555555555555");
    expect(res).toBe("pending");
    expect(openSpy).not.toHaveBeenCalled();
    expect(dispatched).toHaveLength(1);
    expect(dispatched[0].type).toBe(EMBEDDED_BROWSER_OPEN_EVENT);
    expect(dispatched[0].detail?.url).toBeUndefined();
  });

  it("falls back to window.open on legacy desktop clients without embedded browser", () => {
    clientFlags.desktop = true;
    clientFlags.embed = false;

    const openSpy = vi.fn();
    vi.stubGlobal("window", {
      location: { origin: "https://vip-web-production.up.railway.app" },
      open: openSpy,
      dispatchEvent: vi.fn(),
    });

    const res = openAssistantWebsite("https://www.qq.com/");
    expect(res).toBe("requested");
    expect(openSpy).toHaveBeenCalledTimes(1);
    expect(openSpy).toHaveBeenCalledWith(
      "https://www.qq.com/",
      "_blank",
      "noopener,noreferrer",
    );
  });

  it("blocks unsafe URLs", () => {
    clientFlags.desktop = true;
    clientFlags.embed = true;
    expect(openAssistantWebsite("javascript:alert(1)")).toBe("blocked");
    expect(openAssistantWebsite("file:///C:/Windows/win.ini")).toBe("blocked");
  });
});
