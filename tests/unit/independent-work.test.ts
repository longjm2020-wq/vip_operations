import { test } from "vitest";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import {
  browserRun,
  independentRoute,
  supportsBackgroundTabs,
} from "../../apps/web/src/independent-work.js";

test("does not route background tasks to the older browser extension", () => {
  for (const version of [undefined, "1.0.2", "1.0.99", "invalid"])
    assert.equal(supportsBackgroundTabs(version), false);
  for (const version of ["1.1.0", "1.10.0", "2.0.0"])
    assert.equal(supportsBackgroundTabs(version), true);
});

const vm = {
  name: "AI虚拟机 · guest",
  id: "vm",
  online: true,
  crossWindowAuthorized: true,
};
const child = { ...vm, id: "child", name: "AI子会话 · pc" };
const host = { ...vm, id: "host", name: "pc" };
const options = {
  enabled: true,
  desktop: true,
  extension: false,
  devices: [vm, child, host],
  local: "host",
};
const intent = {
  kind: "web" as const,
  mode: "desktop" as const,
  url: "https://www.baidu.com/",
  instruction: "后台打开百度搜索服装",
};
const frame = {
  ok: true,
  revision: "10",
  page: {
    title: "test",
    url: intent.url,
    textExcerpt: "",
    elements: [{ selector: "ref-0" }],
  },
};

test("selects an isolated channel or refuses, never uses foreground as fallback", () => {
  assert.deepEqual(independentRoute(intent.instruction, options), intent);
  assert.deepEqual(independentRoute("请帮我打开百度搜索服装", options), intent);
  assert.equal(independentRoute("打开记事本", options), undefined);
  assert.equal(independentRoute("打开百度", options), undefined);
  assert.equal(
    independentRoute("用Chrome打开百度搜索图片", options)?.kind,
    "blocked",
  );
  const extension = independentRoute(
    "用Edge打开 https://example.org/ 搜索图片",
    { ...options, desktop: false, extension: true },
  );
  assert.ok(extension?.kind === "web" && extension.mode === "extension");
  assert.deepEqual(independentRoute("生成文件清单", options), {
    kind: "tools",
    tool: "inventory",
  });
  assert.equal(independentRoute("打开AI虚拟机", options)?.kind, "tools");
  assert.equal(
    independentRoute("后台打开 http://example.org", options)?.kind,
    "blocked",
  );
  assert.equal(
    independentRoute("后台打开 https://me:pwd@example.org", options)?.kind,
    "blocked",
  );
  assert.equal(
    independentRoute(intent.instruction, { ...options, enabled: false })?.kind,
    "blocked",
  );
  assert.equal(independentRoute("今天天气如何", options), undefined);
});

test("does not send a guest task to the local or wrong machine", () => {
  const guest = independentRoute("在AI虚拟机打开记事本", options);
  const secondary = independentRoute("在AI桌面打开记事本", options);
  assert.ok(guest?.kind === "worker" && guest.id === "vm");
  assert.ok(secondary?.kind === "worker" && secondary.id === "child");
  for (const devices of [
    [host],
    [host, { ...vm, online: false }],
    [{ ...vm, crossWindowAuthorized: false }],
    [vm, { ...vm, id: "next" }],
  ])
    assert.equal(
      independentRoute("在AI虚拟机打开记事本", { ...options, devices })?.kind,
      "blocked",
    );
  assert.equal(
    independentRoute("在AI虚拟机打开记事本", { ...options, local: "vm" })?.kind,
    "blocked",
  );
  assert.equal(
    independentRoute("在AI虚拟机打开记事本", {
      ...options,
      preferred: "vm",
      devices: [
        { ...vm, online: false },
        { ...vm, id: "other" },
      ],
    })?.kind,
    "blocked",
  );
});

test("cancelling while the model is deciding prevents the late click", async () => {
  const calls: string[] = [];
  const job = browserRun(
    intent,
    () => {},
    () => true,
    async (op) => {
      calls.push(op);
      return frame;
    },
    async () => {
      job.cancel(true);
      return { kind: "click", selector: "ref-0", reason: "next" };
    },
  );
  await assert.rejects(job.execute(), /结束/);
  assert.ok(!calls.includes("act") && calls.includes("takeover"));
});

test("a rejected page, different origin, or unobserved selector cannot execute", async () => {
  for (const snap of [
    { ok: false, error: "验证" },
    { ...frame, page: { ...frame.page, url: "https://example.org" } },
    frame,
  ]) {
    const calls: string[] = [];
    const job = browserRun(
      intent,
      () => {},
      () => true,
      async (op) => {
        calls.push(op);
        return op === "inspect" ? snap : { ok: true };
      },
      async () => ({ kind: "click", selector: "body", reason: "test" }),
    );
    try {
      await job.execute();
    } catch (e) {
      assert.match(String(e), /跨站|拒绝/);
    }
    assert.ok(!calls.includes("act"));
    assert.equal(calls.at(-1), "stop");
  }
});

test("recovers an incomplete page read but does not replay an uncertain input", async () => {
  const calls:string[]=[];
  let reads=0;
  const job=browserRun(intent,()=>{},()=>true,async op=>{
    calls.push(op);
    if(op==="inspect" && ++reads===1)return {ok:true};
    if(op==="act")return {ok:false,error:"回执不明确"};
    return frame;
  },async()=>({kind:"scroll",deltaY:300,reason:"more"}));
  assert.equal(await job.execute(),"回执不明确");
  assert.deepEqual(calls,["open","inspect","inspect","act","stop"]);
});

test("a successful step is bound to a snapshot and verified before completion", async () => {
  const calls: string[] = [];
  let i = 0;
  const job = browserRun(
    intent,
    () => {},
    () => true,
    async (op, payload) => {
      calls.push(op);
      if (op === "act") assert.equal(payload.revision, frame.revision);
      return frame;
    },
    async () =>
      i++ === 0
        ? { kind: "scroll", deltaY: 300, reason: "more" }
        : { kind: "done", summary: "ok" },
  );
  assert.equal(await job.execute(), "ok");
  assert.deepEqual(calls, ["open", "inspect", "act", "inspect", "stop"]);
});

test("the page driver checks document identity, visible credentials, hidden-tab state and overlays", () => {
  const origin = "https://example.org";
  let clicked = 0,
    blocked = false,
    password = false;
  const button = {
    tagName: "BUTTON",
    type: "button",
    innerText: "下一页",
    getAttribute: () => null,
    closest: () => null,
    hasAttribute: () => false,
    click: () => clicked++,
    contains: (hit: unknown) => !!hit,
    getBoundingClientRect: () => ({
      left: 0,
      top: 0,
      width: 50,
      height: 20,
      bottom: 20,
      right: 50,
    }),
  };
  const doc = {
    title: "test",
    readyState: "complete",
    hidden: true,
    body: { innerText: "test" },
    elementFromPoint: () => (blocked ? null : button),
    querySelectorAll: (s: string) =>
      s.startsWith("input[type") ? (password ? [button] : []) : [button],
  };
  const win = {};
  const performance = { timeOrigin: 1 };
  const run = runInNewContext(
    readFileSync("apps/browser-extension/background-page.js", "utf8") +
      "\nxutiBackgroundPage",
    {
      location: {
        protocol: "https:",
        origin,
        pathname: "/",
        href: origin + "/?token=private",
      },
      document: doc,
      window: Object.assign(win, { top: win }),
      performance,
      innerWidth: 500,
      innerHeight: 600,
      getComputedStyle: () => ({ visibility: "visible", opacity: 1 }),
    },
  );
  const request = { op: "inspect", origin, requireHidden: true };
  const snap = run(request);
  assert.equal(snap.page.url, origin + "/");
  const action = {
    ...request,
    op: "act",
    revision: snap.revision,
    action: { kind: "click", selector: "ref-0" },
  };
  assert.ok(run(action).ok);
  blocked = true;
  assert.ok(!run(action).ok);
  blocked = false;
  performance.timeOrigin++;
  assert.ok(!run(action).ok);
  doc.hidden = false;
  assert.ok(!run(request).ok);
  doc.hidden = true;
  password = true;
  assert.ok(!run(request).ok);
  assert.equal(clicked, 1);
});
