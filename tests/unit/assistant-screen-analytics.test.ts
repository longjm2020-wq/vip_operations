import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Context } from "../../apps/api/src/core.js";
import { assistantSendSchema } from "../../packages/contracts/src/personal-assistant.js";
import { realtimeToolSchema } from "../../packages/contracts/src/assistant-realtime.js";
import { screenContextSchema } from "../../packages/contracts/src/assistant-page.js";
import {
  RealtimePageController,
  captureScreenContext,
} from "../../apps/web/src/realtime-page-controller.js";

const f = vi.hoisted(() => ({
  dashboard: vi.fn(),
}));

vi.mock("../../packages/database/src/index.js", () => ({
  db: {},
  rows: vi.fn(),
  snake: (v: string) => v,
}));

vi.mock("../../apps/api/src/modules/analytics/service.js", () => ({
  dashboard: f.dashboard,
}));

import {
  assistantToolDefinitions,
  executeAssistantTool,
  type AssistantToolSession,
} from "../../apps/api/src/modules/workspace/assistant-tools.js";

const ctx = (permissions: string[]): Context => ({
  actor: {
    id: "7",
    username: "tester",
    displayName: "测试",
    permissions,
    roleCodes: ["SUPER_ADMIN"],
  },
  requestId: randomUUID(),
});

const newSession = (): AssistantToolSession => ({
  evidence: [],
  actions: [],
  memorySuggestions: [],
});

beforeEach(() => {
  f.dashboard.mockReset();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("screenContext contract and capture safety", () => {
  it("validates screenContext in both chat send and realtime tool schemas", () => {
    const valid = {
      path: "/analytics/compass?days=15",
      pageName: "经营分析",
      title: "经营分析 - XUTI",
      headings: ["经营分析", "每日销售趋势"],
      text: "销售额 ¥85,909.85\n净销售额 ¥44,293.80",
    };
    expect(screenContextSchema.safeParse(valid).success).toBe(true);
    expect(
      assistantSendSchema.safeParse({
        message: "帮我根据当前屏幕数据做PPT",
        version: 1,
        requestId: randomUUID(),
        includePersonalContext: false,
        screenContext: valid,
      }).success,
    ).toBe(true);
    expect(
      realtimeToolSchema.safeParse({
        callId: "c1",
        request: "看看屏幕里的销售数据",
        screenContext: valid,
      }).success,
    ).toBe(true);
    expect(
      screenContextSchema.safeParse({ ...valid, extra: "bad" }).success,
    ).toBe(false);
    expect(
      captureScreenContext(),
    ).toBeUndefined();
  });
});

describe("query_compass_analytics assistant tool", () => {
  it("exposes the tool only when analytics.read is granted and rejects unauthorized execution", async () => {
    const noPermTools = assistantToolDefinitions(ctx(["inventory.read"])).map(
      (t) => t.function.name,
    );
    expect(noPermTools).not.toContain("query_compass_analytics");
    expect(noPermTools).toContain("query_inventory");

    const session = newSession();
    const denied = (await executeAssistantTool(
      ctx(["inventory.read"]),
      "query_compass_analytics",
      JSON.stringify({ days: 15, dimension: "style", q: "" }),
      session,
      false,
    )) as { ok: boolean; summary: string };
    expect(denied.ok).toBe(false);
    expect(denied.summary).toContain("无权");

    const withPermTools = assistantToolDefinitions(ctx(["analytics.read"])).map(
      (t) => t.function.name,
    );
    expect(withPermTools).toContain("query_compass_analytics");
  });

  it("returns summary metrics, daily trend, and top 10 items from analytics dashboard", async () => {
    f.dashboard.mockResolvedValue({
      empty: false,
      dimension: "style",
      startDate: "2026-11-15",
      endDate: "2026-11-29",
      days: 15,
      complete: true,
      stale: false,
      summary: {
        salesAmount: 85909.85,
        netSalesAmount: 44293.8,
        salesQty: 420,
        returnsQty: 35,
        returnRate: 0.0833,
        exposure: 383816,
        detailViews: 28109,
        clickRate: 0.0732,
        conversionRate: 0.0042,
        customers: 117,
        onSaleStock: 512,
        saleableStock: 498,
        covered_days: 15,
        entities: 410,
      },
      daily: [
        {
          date: "2026-11-28",
          salesAmount: 8100,
          netSalesAmount: 4300,
          salesQty: 40,
          returnsQty: 2,
          detailViews: 2100,
          customers: 11,
        },
        {
          date: "2026-11-29",
          salesAmount: 9200,
          netSalesAmount: 4900,
          salesQty: 46,
          returnsQty: 3,
          detailViews: 2400,
          customers: 14,
        },
      ],
      top: [
        {
          code: "XFW60X31778L",
          style_no: "XFW60X31778L",
          article_no: "A01",
          salesAmount: 12500,
          netSalesAmount: 8200,
          salesQty: 60,
          returnRate: 0.05,
          conversionRate: 0.012,
          saleableStock: 42,
        },
      ],
      metricNotes: ["三个报表独立统计，不合并相加。"],
    });

    const session = newSession();
    const res = (await executeAssistantTool(
      ctx(["analytics.read"]),
      "query_compass_analytics",
      JSON.stringify({ days: 15, dimension: "style", q: "" }),
      session,
      false,
    )) as {
      ok: boolean;
      summary: string;
      rows: unknown[];
      dailyTrend: unknown[];
      topItems: unknown[];
    };

    expect(f.dashboard).toHaveBeenCalledWith(
      { dimension: "style", days: 15, q: "", page: 1, pageSize: 10 },
      expect.anything(),
      10,
    );
    expect(res.ok).toBe(true);
    expect(res.summary).toContain("¥85909.85");
    expect(res.summary).toContain("¥44293.80");
    expect(res.rows).toHaveLength(1);
    expect(res.dailyTrend).toHaveLength(2);
    expect(res.topItems).toHaveLength(1);
    expect(session.evidence).toHaveLength(1);
  });

  it("handles empty analytics gracefully without crashing", async () => {
    f.dashboard.mockResolvedValue({
      empty: true,
      dimension: "style",
      items: [],
      daily: [],
      top: [],
      total: 0,
    });
    const session = newSession();
    const res = (await executeAssistantTool(
      ctx(["analytics.read"]),
      "query_compass_analytics",
      JSON.stringify({ days: 7, dimension: "style", q: "" }),
      session,
      false,
    )) as { ok: boolean; summary: string };
    expect(res.ok).toBe(true);
    expect(res.summary).toContain("暂未导入");
  });
});

describe("RealtimePageController menu wrapper navigation", () => {
  it("navigates via the sole inner anchor when clicking an Ant Design menuitem wrapper and rejects external hrefs", async () => {
    class FakeElement {
      tagName: string;
      isConnected = true;
      parentElement: FakeElement | null = null;
      children: FakeElement[] = [];
      dataset: Record<string, string> = {};
      attrs: Record<string, string> = {};
      rect = { left: 10, top: 10, right: 140, bottom: 44, width: 130, height: 34 };
      constructor(tag: string, attrs: Record<string, string> = {}, public textContent = "") {
        this.tagName = tag.toUpperCase();
        this.attrs = attrs;
      }
      appendChild(child: FakeElement) {
        child.parentElement = this;
        this.children.push(child);
        return child;
      }
      contains(other: FakeElement | null): boolean {
        let cur = other;
        while (cur) {
          if (cur === this) return true;
          cur = cur.parentElement;
        }
        return false;
      }
      getAttribute(name: string) {
        return name in this.attrs ? this.attrs[name] : null;
      }
      hasAttribute(name: string) {
        return name in this.attrs;
      }
      getBoundingClientRect() {
        return this.rect;
      }
      matches(selector: string) {
        return selector
          .split(",")
          .map((s) => s.trim())
          .some((s) => s.toLowerCase() === this.tagName.toLowerCase());
      }
      closest(selector: string): FakeElement | null {
        const parts = selector.split(",").map((s) => s.trim());
        const matches = (el: FakeElement) =>
          parts.some((p) => {
            if (p === "a[href]" || p === "a") return el.tagName === "A" && "href" in el.attrs;
            if (p === "button") return el.tagName === "BUTTON";
            return false;
          });
        if (matches(this)) return this;
        let parent = this.parentElement;
        while (parent) {
          if (matches(parent)) return parent;
          parent = parent.parentElement;
        }
        return null;
      }
      querySelectorAll(selector: string): FakeElement[] {
        const out: FakeElement[] = [];
        const parts = selector.split(",").map((s) => s.trim());
        const visit = (node: FakeElement) => {
          for (const child of node.children) {
            const match = parts.some((p) => {
              if (p === "a[href]") return child.tagName === "A" && "href" in child.attrs;
              if (p === "[role=menuitem]") return child.attrs.role === "menuitem";
              if (p === "[role=button]") return child.attrs.role === "button";
              return child.tagName.toLowerCase() === p;
            });
            if (match) out.push(child);
            visit(child);
          }
        };
        visit(this);
        return out;
      }
      click() {}
    }
    class FakeAnchor extends FakeElement {}
    class FakeButton extends FakeElement {}

    const root = new FakeElement("div");
    const menuItem = new FakeElement("li", { role: "menuitem" });
    const innerLink = new FakeAnchor("a", { href: "/analytics/compass" }, "经营分析");
    menuItem.appendChild(innerLink);

    const externalWrapper = new FakeElement("li", { role: "menuitem" });
    externalWrapper.rect = { left: 10, top: 80, right: 140, bottom: 114, width: 130, height: 34 };
    const externalLink = new FakeAnchor("a", { href: "https://evil.example/phish" }, "外链");
    externalLink.rect = { left: 10, top: 80, right: 140, bottom: 114, width: 130, height: 34 };
    externalWrapper.appendChild(externalLink);

    root.appendChild(menuItem);
    root.appendChild(externalWrapper);

    const allInteractives = [menuItem, externalWrapper];

    vi.stubGlobal("HTMLElement", FakeElement);
    vi.stubGlobal("HTMLAnchorElement", FakeAnchor);
    vi.stubGlobal("HTMLButtonElement", FakeButton);
    vi.stubGlobal("HTMLInputElement", class {});
    vi.stubGlobal("HTMLTextAreaElement", class {});
    vi.stubGlobal("HTMLSelectElement", class {});
    vi.stubGlobal("NodeFilter", { SHOW_TEXT: 4 });
    vi.stubGlobal("innerWidth", 1280);
    vi.stubGlobal("innerHeight", 800);
    vi.stubGlobal("window", globalThis);
    vi.stubGlobal("location", {
      href: "https://xuti.test/my-workspace",
      origin: "https://xuti.test",
      pathname: "/my-workspace",
      search: "",
      hash: "",
    });
    vi.stubGlobal("getComputedStyle", () => ({
      display: "block",
      visibility: "visible",
      opacity: "1",
      overflowY: "visible",
    }));
    vi.stubGlobal("document", {
      title: "我的工作台",
      body: root,
      querySelector: () => null,
      querySelectorAll: (sel: string) =>
        sel.includes("[role=menuitem]") ? allInteractives : [],
      createTreeWalker: (target: FakeElement) => {
        const texts: { textContent: string; parentElement: FakeElement }[] = [];
        const walk = (n: FakeElement) => {
          if (n.textContent) texts.push({ textContent: n.textContent, parentElement: n });
          n.children.forEach(walk);
        };
        walk(target);
        let idx = -1;
        return {
          get currentNode() {
            return texts[idx];
          },
          nextNode() {
            idx++;
            return idx < texts.length;
          },
        };
      },
      elementFromPoint: (_x: number, y: number) =>
        y < 60 ? innerLink : externalLink,
    });

    const navigate = vi.fn();
    const controller = new RealtimePageController({ navigate });
    const obs = controller.observe();
    const menuCtrl = obs.controls.find((c) => c.name.includes("经营分析"));
    expect(menuCtrl).toBeDefined();

    const actionRes = await controller.action(
      { snapshotId: obs.snapshotId, ref: menuCtrl!.ref, action: "click" },
      { isCurrent: () => true },
    );
    expect(actionRes.dispatched).toBe(true);
    expect(navigate).toHaveBeenCalledWith("/analytics/compass");

    // 验证外部域名包裹链接依然被安全拒绝
    const obs2 = controller.observe();
    const extCtrl = obs2.controls.find((c) => c.name.includes("外链"));
    expect(extCtrl).toBeDefined();
    const extRes = await controller.action(
      { snapshotId: obs2.snapshotId, ref: extCtrl!.ref, action: "click" },
      { isCurrent: () => true },
    );
    expect(extRes.dispatched).toBe(false);
    expect(extRes.text).toContain("不属于当前网站页面");
  });

  it("supports mouse double/hover clicks, fill pressEnter, keyboard page_press, and desktop mouse/keyboard intent routing", async () => {
    const dispatched: { target: string; type: string; key?: string; detail?: number }[] = [];
    class FakeEvent {
      type: string;
      bubbles: boolean;
      cancelable: boolean;
      key?: string;
      code?: string;
      detail?: number;
      constructor(type: string, init: Record<string, unknown> = {}) {
        this.type = type;
        this.bubbles = Boolean(init.bubbles);
        this.cancelable = Boolean(init.cancelable);
        if (typeof init.key === "string") this.key = init.key;
        if (typeof init.code === "string") this.code = init.code;
        if (typeof init.detail === "number") this.detail = init.detail;
      }
    }
    class FakeElement {
      tagName: string;
      isConnected = true;
      parentElement: FakeElement | null = null;
      children: FakeElement[] = [];
      dataset: Record<string, string> = {};
      attrs: Record<string, string> = {};
      rect = { left: 20, top: 20, right: 180, bottom: 56, width: 160, height: 36 };
      clickCount = 0;
      focused = false;
      constructor(
        tag: string,
        attrs: Record<string, string> = {},
        public textContent = "",
      ) {
        this.tagName = tag.toUpperCase();
        this.attrs = attrs;
      }
      appendChild(child: FakeElement) {
        child.parentElement = this;
        this.children.push(child);
        return child;
      }
      contains(other: FakeElement | null): boolean {
        let cur = other;
        while (cur) {
          if (cur === this) return true;
          cur = cur.parentElement;
        }
        return false;
      }
      getAttribute(name: string) {
        return name in this.attrs ? this.attrs[name] : null;
      }
      hasAttribute(name: string) {
        return name in this.attrs;
      }
      getBoundingClientRect() {
        return this.rect;
      }
      matches(selector: string) {
        return selector
          .split(",")
          .map((s) => s.trim())
          .some((s) => s.toLowerCase() === this.tagName.toLowerCase());
      }
      closest() {
        return null;
      }
      querySelectorAll() {
        return [];
      }
      focus() {
        this.focused = true;
      }
      click() {
        this.clickCount++;
      }
      dispatchEvent(ev: FakeEvent) {
        dispatched.push({
          target: this.tagName + (this.textContent ? `:${this.textContent}` : ""),
          type: ev.type,
          ...(ev.key ? { key: ev.key } : {}),
          ...(ev.detail ? { detail: ev.detail } : {}),
        });
        return true;
      }
    }
    let innerVal = "";
    class FakeInput extends FakeElement {
      type = "text";
      placeholder = "";
      readOnly = false;
      disabled = false;
      selectionStart: number | null = null;
      selectionEnd: number | null = null;
      form = {
        submitted: 0,
        requestSubmit() {
          this.submitted++;
        },
      };
      constructor(attrs: Record<string, string> = {}) {
        super("input", attrs);
        this.placeholder = attrs.placeholder || "";
      }
      get value() {
        return innerVal;
      }
      set value(v: string) {
        innerVal = v;
      }
      setSelectionRange(start: number, end: number) {
        this.selectionStart = start;
        this.selectionEnd = end;
      }
    }
    class FakeButton extends FakeElement {}

    const root = new FakeElement("div");
    const rowBtn = new FakeButton("button", {}, "31559 详情");
    const searchInput = new FakeInput({ placeholder: "搜索款号" });
    searchInput.rect = { left: 20, top: 80, right: 220, bottom: 112, width: 200, height: 32 };
    root.appendChild(rowBtn);
    root.appendChild(searchInput);

    vi.stubGlobal("HTMLElement", FakeElement);
    vi.stubGlobal("HTMLAnchorElement", class {});
    vi.stubGlobal("HTMLButtonElement", FakeButton);
    vi.stubGlobal("HTMLInputElement", FakeInput);
    vi.stubGlobal("HTMLTextAreaElement", class {});
    vi.stubGlobal("HTMLSelectElement", class {});
    vi.stubGlobal("Event", FakeEvent);
    vi.stubGlobal("MouseEvent", FakeEvent);
    vi.stubGlobal("PointerEvent", FakeEvent);
    vi.stubGlobal("KeyboardEvent", FakeEvent);
    vi.stubGlobal("NodeFilter", { SHOW_TEXT: 4 });
    vi.stubGlobal("innerWidth", 1280);
    vi.stubGlobal("innerHeight", 800);
    vi.stubGlobal("window", globalThis);
    vi.stubGlobal("location", {
      href: "https://xuti.test/analytics/compass",
      origin: "https://xuti.test",
      pathname: "/analytics/compass",
      search: "",
      hash: "",
    });
    vi.stubGlobal("getComputedStyle", () => ({
      display: "block",
      visibility: "visible",
      opacity: "1",
      overflowY: "visible",
    }));
    vi.stubGlobal("document", {
      title: "经营分析",
      body: root,
      activeElement: root,
      querySelector: () => null,
      querySelectorAll: (sel: string) =>
        sel.includes("button") || sel.includes("input")
          ? [rowBtn, searchInput]
          : [],
      createTreeWalker: (target: FakeElement) => {
        const texts: { textContent: string; parentElement: FakeElement }[] = [];
        const walk = (n: FakeElement) => {
          if (n.textContent)
            texts.push({ textContent: n.textContent, parentElement: n });
          n.children.forEach(walk);
        };
        walk(target);
        let idx = -1;
        return {
          get currentNode() {
            return texts[idx];
          },
          nextNode() {
            idx++;
            return idx < texts.length;
          },
        };
      },
      elementFromPoint: (_x: number, y: number) =>
        y < 70 ? rowBtn : searchInput,
    });

    const controller = new RealtimePageController();
    const obsHover = controller.observe();
    const btnCtrl = obsHover.controls.find((c) => c.name.includes("31559"));
    expect(btnCtrl).toBeDefined();

    // 1. 鼠标悬停 hover
    const hoverRes = await controller.action(
      { snapshotId: obsHover.snapshotId, ref: btnCtrl!.ref, action: "click", button: "hover" },
      { isCurrent: () => true },
    );
    expect(hoverRes.dispatched).toBe(true);
    expect(rowBtn.clickCount).toBe(0);
    expect(dispatched.some((e) => e.type === "mouseenter")).toBe(true);

    // 2. 鼠标双击 double
    dispatched.length = 0;
    const obsDbl = controller.observe();
    const btnDbl = obsDbl.controls.find((c) => c.name.includes("31559"));
    const dblRes = await controller.action(
      { snapshotId: obsDbl.snapshotId, ref: btnDbl!.ref, action: "click", button: "double" },
      { isCurrent: () => true },
    );
    expect(dblRes.dispatched).toBe(true);
    expect(rowBtn.clickCount).toBe(2);
    expect(dispatched.some((e) => e.type === "dblclick" && e.detail === 2)).toBe(true);

    // 3. 输入并回车提交 fill(pressEnter: true)
    dispatched.length = 0;
    const obsFill = controller.observe();
    const inputCtrl = obsFill.controls.find((c) => c.role === "textbox");
    const fillRes = await controller.action(
      {
        snapshotId: obsFill.snapshotId,
        ref: inputCtrl!.ref,
        action: "fill",
        value: "31559",
        pressEnter: true,
      },
      { isCurrent: () => true },
    );
    expect(fillRes.dispatched).toBe(true);
    expect(innerVal).toBe("31559");
    expect(searchInput.form.submitted).toBe(1);
    expect(dispatched.some((e) => e.type === "keydown" && e.key === "Enter")).toBe(true);

    // 4. 键盘退格 Backspace 删除最后一个字符 + 无 ref 全局 Escape
    const obsPress = controller.observe();
    const inputPress = obsPress.controls.find((c) => c.role === "textbox");
    const bsRes = await controller.action(
      { snapshotId: obsPress.snapshotId, ref: inputPress!.ref, action: "press", key: "Backspace" },
      { isCurrent: () => true },
    );
    expect(bsRes.dispatched).toBe(true);
    expect(innerVal).toBe("3155");

    dispatched.length = 0;
    const obsEsc = controller.observe();
    const escRes = await controller.action(
      { snapshotId: obsEsc.snapshotId, action: "press", key: "Escape" },
      { isCurrent: () => true },
    );
    expect(escRes.dispatched).toBe(true);
    expect(dispatched.some((e) => e.target === "DIV" && e.key === "Escape")).toBe(true);

    const { classifyAssistantExecution } = await import(
      "../../packages/contracts/src/assistant-execution.js"
    );
    expect(classifyAssistantExecution("控制我的电脑鼠标点一下桌面右下角")).toEqual({
      kind: "desktop",
    });
    expect(classifyAssistantExecution("按本机键盘回车")).toEqual({
      kind: "desktop",
    });
  });
});
