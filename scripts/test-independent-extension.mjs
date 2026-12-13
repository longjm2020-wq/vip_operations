// Run with Playwright Chromium and a disposable profile. All page requests are fulfilled locally.
import { chromium } from "@playwright/test";
import assert from "node:assert/strict";
import path from "node:path";
import { randomUUID } from "node:crypto";

const source = path.resolve(import.meta.dirname, "../apps/browser-extension");
import { spawn } from "node:child_process";
import { mkdtemp, rm, cp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { once } from "node:events";
const profile = await mkdtemp(path.join(tmpdir(), "xuti-mv3-test-"));
const extension = path.join(profile, "extension");
await cp(source, extension, {
  recursive: true,
  filter: (p) => path.basename(p) !== "_metadata",
});
// The normal Playwright launch path emulates focus on every tab. Use a disposable
// Chrome for Testing profile with the browser's native visibility settings.
const proc = spawn(
  chromium.executablePath(),
  [
    "--headless=new",
    "--user-data-dir=" + profile,
    "--no-first-run",
    "--no-default-browser-check",
    "--remote-debugging-port=0",
    "--remote-debugging-address=127.0.0.1",
    "--disable-extensions-except=" + extension,
    "--load-extension=" + extension,
    "about:blank",
  ],
  { windowsHide: true, stdio: ["ignore", "ignore", "pipe"] },
);
let browser;
const workspace = "https://vip-web-production.up.railway.app";
const target = "https://work-fixture.test";
try {
  const endpoint = await new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(Error("Chromium launch timeout")),
      15000,
    );
    proc.on("error", reject);
    proc.stderr.on("data", (buf) => {
      const m = buf
        .toString()
        .match(
          /DevTools listening on (ws:\/\/127\.0\.0\.1:\d+\/devtools\/browser\/[\w-]+)/,
        );
      if (m) {
        clearTimeout(timer);
        resolve(m[1]);
      }
    });
  });
  browser = await chromium.connectOverCDP(endpoint, { noDefaults: true });
  const [context] = browser.contexts();
  await context.route("**/*", async (route) => {
    const origin = new URL(route.request().url()).origin;

    if (origin !== workspace && origin !== target) return route.abort();
    await route.fulfill({
      contentType: "text/html; charset=utf-8",
      body:
        origin === workspace
          ? "<!doctype html><input id='mine'>"
          : "<!doctype html><input type='search'><button onclick=\"document.title='clicked'\">Next</button>",
    });
  });
  const host = context.pages()[0] || (await context.newPage());
  await host.goto(workspace + "/my-workspace");
  await host.waitForFunction(
    () => document.documentElement.dataset.xutiExtensionVersion,
    undefined,
    { timeout: 5000 },
  );
  await host.locator("#mine").fill("主窗口保留");
  host.on("dialog", (dialog) => dialog.accept());
  const run = randomUUID();
  const send = (op, data = {}) =>
    host.evaluate(
      ({ op, payload }) =>
        new Promise((resolve, reject) => {
          const id = crypto.randomUUID(),
            channel = "xuti-extension-host";
          const timer = setTimeout(() => reject(Error("timeout " + op)), 8000);
          const receive = (e) => {
            if (
              e.source !== window ||
              e.data?.direction !== "ext-to-page" ||
              e.data?.id !== id
            )
              return;
            window.removeEventListener("message", receive);
            clearTimeout(timer);
            if (!e.data.ok) reject(Error(e.data.error));
            else resolve(e.data.data);
          };
          window.addEventListener("message", receive);
          window.postMessage(
            {
              channel,
              id,
              direction: "page-to-ext",
              action: "workspace." + op,
              payload,
            },
            location.origin,
          );
        }),
      { op, payload: { run, ...data } },
    );
  const tabPromise = context.waitForEvent("page");
  assert.ok((await send("open", { url: target + "/" })).ok);
  const worker = await tabPromise;
  await worker.waitForLoadState("load");
  // CDP may attach after the extension-created tab has issued its first request.
  if (worker.url() !== target + "/") await worker.goto(target + "/");
  await worker.waitForLoadState("load");
  await host.waitForLoadState("domcontentloaded");
  const serviceWorkers = context
    .serviceWorkers()
    .filter((w) => w.url().endsWith("/background.js"));
  const extensionWorker = (
    await Promise.all(
      serviceWorkers.map(async (w) =>
        (await w.evaluate(() => chrome.runtime.getManifest().name)) ===
        "XUTI 小序浏览器助手"
          ? w
          : undefined,
      ),
    )
  ).find(Boolean);
  const chromeTabs = await extensionWorker.evaluate(async () =>
    (await chrome.tabs.query({})).map((tab) => ({
      active: tab.active,
      url: tab.url,
    })),
  );
  assert.equal(
    chromeTabs.find((tab) => tab.url?.startsWith(target))?.active,
    false,
  );
  assert.equal(await host.evaluate(() => document.hidden), false);
  assert.equal(await worker.evaluate(() => document.hidden), true);
  let snap = await send("inspect");
  assert.equal(snap.page.url, target + "/");
  const input = {
    revision: snap.revision,
    action: {
      kind: "type",
      selector: "ref-0",
      text: "测试 102",
      submit: false,
    },
  };
  assert.ok((await send("act", input)).ok);
  assert.equal(await worker.locator("input").inputValue(), "测试 102");
  await assert.rejects(send("act", input));
  snap = await send("inspect");
  await host.locator("#mine").fill("真人同时操作");
  assert.ok(
    (
      await send("act", {
        revision: snap.revision,
        action: { kind: "click", selector: "ref-1" },
      })
    ).ok,
  );
  assert.equal(await worker.title(), "clicked");
  assert.equal(await host.locator("#mine").inputValue(), "真人同时操作");
  await worker.bringToFront();
  await assert.rejects(send("inspect"));
  console.log(
    "PASS Chromium MV3: background click and typing, foreground preserved, replay rejected, takeover stops control.",
  );
} finally {
  if (browser) {
    const client = await browser.newBrowserCDPSession();
    await client.send("Browser.close").catch(() => {});
  }
  if (proc.exitCode === null && proc.pid) {
    const close = once(proc, "exit");
    const timeout = setTimeout(() => proc.kill(), 4000);
    await close;
    clearTimeout(timeout);
  }
  if (
    path.dirname(profile) === path.resolve(tmpdir()) &&
    path.basename(profile).startsWith("xuti-mv3-test-")
  )
    await rm(profile, { recursive: true, force: true, maxRetries: 4 });
}
