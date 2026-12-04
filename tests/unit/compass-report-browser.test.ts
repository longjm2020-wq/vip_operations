import { existsSync } from "node:fs";
import { readFile, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { createServer, type Server } from "node:http";
import { chromium, type Browser, type Page } from "@playwright/test";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import {
  checkCompassLogin,
  cleanupCompassDownloads,
  compassReportTitles,
  compassSourceUrl,
  compassPageDiagnostics,
  compassVisibleRange,
  downloadCompassReports,
} from "../../apps/worker/src/compass-report-browser.js";
import { compassDimensions } from "../../packages/contracts/src/compass-analytics.js";

const targetStart = "2026-09-11",
  targetEnd = "2026-10-10";
const originalCsv = "日期,款号,销售额\n2026-10-10,000123,12.30\n";
let browser: Browser;
const pages: Page[] = [];
const servers: Server[] = [];
beforeAll(async () => {
  const chrome = "C:/Program Files/Google/Chrome/Application/chrome.exe";
  browser = await chromium.launch({
    headless: true,
    ...(existsSync(chrome) ? { executablePath: chrome } : {}),
  });
}, 30000);
afterEach(async () => {
  for (const page of pages.splice(0)) await page.context().close();
  for (const server of servers.splice(0))
    await new Promise<void>((resolve) => server.close(() => resolve()));
});
afterAll(async () => {
  await browser?.close();
});

function reportPage(
  options: { pending?: boolean; range?: string; generate?: boolean } = {},
) {
  return `<!doctype html><html lang="zh"><body>
  <button>自助报表</button><button>下载中心</button>
  <table>${compassDimensions.map((dimension) => `<tr id="${dimension}"><td>${compassReportTitles[dimension]}</td><td class="range">${options.range ?? `${targetStart} — ${targetEnd}`}</td><td class="state">${options.pending ? "生成中" : "已完成"}</td><td>${options.pending ? "" : `<a download href="/${dimension}.csv">下载</a>`}${options.generate ? `<button onclick="document.querySelector('#${dimension} .range').textContent='${targetStart} — ${targetEnd}'">生成报表</button>` : ""}</td></tr>`).join("")}</table>
  </body></html>`;
}
async function fixture(html: string, download: string | Buffer = originalCsv, transportFileName?: string) {
  // Chromium downloads can bypass Playwright routing. These fixtures serve
  // synthetic file bytes locally and never contact a real report endpoint.
  const server = createServer((request, response) => {
    response.writeHead(200, {
      "content-type": transportFileName ? "application/octet-stream" : "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="${transportFileName ?? request.url?.slice(1)}"`,
    });
    response.end(download);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  servers.push(server);
  const address = server.address();
  if (!address || typeof address === "string")
    throw Error("Fixture server unavailable");
  const fixtureHtml = html.replaceAll(
    'href="/',
    `href="http://127.0.0.1:${address.port}/`,
  );
  const context = await browser.newContext({ acceptDownloads: true });
  await context.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith(".csv")) {
      await route.fulfill({
        status: 200,
        headers: {
          "content-type": transportFileName ? "application/octet-stream" : "text/csv; charset=utf-8",
          "content-disposition": `attachment; filename="${transportFileName ?? url.pathname.slice(1)}"`,
        },
        body: download,
      });
    } else {
      await route.fulfill({
        status: 200,
        contentType: "text/html; charset=utf-8",
        body:
          url.hostname === "passport.vip.com" ? "<p>扫码登录</p>" : fixtureHtml,
      });
    }
  });
  const page = await context.newPage();
  pages.push(page);
  await page.goto(compassSourceUrl);
  return page;
}

describe("Compass official browser reports", () => {
  it.each(["style.csv", "transport.data"])(
    "saves the original report when dispatch removes its row and the transport supplies %s",
    async (transportName) => {
      const visibleName = "我的报表_按款号（近30天）_20260911-20261010.csv";
      const html = reportPage()
        .replace(compassReportTitles.style, `<span title="${visibleName}">${compassReportTitles.style}</span>`)
        .replace(
          '<a download href="/style.csv">下载</a>',
          `<a download href="/style.csv" onclick="event.preventDefault();const trigger = this.cloneNode(false);trigger.removeAttribute('onclick');document.body.append(trigger);this.closest('tr').remove();trigger.click();trigger.remove();">下载</a>`,
        );
      const page = await fixture(html, originalCsv, transportName);
      page.setDefaultTimeout(3000);
      const files = await downloadCompassReports(page, ["style"], targetStart, targetEnd, () => {}, undefined, { maxWaitMs: 5000 });
      try {
        expect(await page.locator("#style").count()).toBe(0);
        expect(files[0].fileName).toBe(transportName === "style.csv" ? transportName : visibleName);
        expect(await readFile(files[0].path, "utf8")).toBe(originalCsv);
      } finally {
        await cleanupCompassDownloads(files);
      }
    },
    15000,
  );
  it("uses the visible original filename when the download transport supplies a generic filename", async () => {
    const fileName = "我的报表_按款号（近30天）_20260911-20261010.csv";
    const page = await fixture(reportPage().replace(compassReportTitles.style, fileName), originalCsv, "transport.data");
    const files = await downloadCompassReports(page, ["style"], targetStart, targetEnd, () => {}, undefined, { maxWaitMs: 5000 });
    expect(files[0].fileName).toBe(fileName);
    expect(await readFile(files[0].path, "utf8")).toBe(originalCsv);
    await cleanupCompassDownloads(files);
  }, 15000);
  it("recovers when an ordinary announcement appears after the menu was observed and intercepts navigation", async () => {
    const page = await fixture('<div class="vis-notice-force-read-dialog" style="position:fixed;inset:0;z-index:99;background:white"><div class="el-dialog" role="dialog" style="display:none"><h2>本页面有1条关联的公告</h2><p>普通仓储服务公告</p><button onclick="document.querySelector(\'.vis-notice-force-read-dialog\').remove()">关闭</button></div></div><a href="https://compass.vip.com/fixture-reports">魔方罗盘</a><script>setTimeout(()=>document.querySelector(\'.el-dialog\').style.display=\'block\',600)</script>');
    await page.context().route("https://compass.vip.com/fixture-reports", route => route.fulfill({ status: 200, contentType: "text/html; charset=utf-8", body: reportPage() }));
    expect(await checkCompassLogin(page, { load: false })).toMatchObject({ verified: true, reason: "READY" });
  }, 25000);
  it("waits for asynchronously loaded download-centre rows instead of trying to generate an already prepared report", async () => {
    const page = await fixture(reportPage().replace('<button>下载中心</button>', '<a href="https://compass.vip.com/fixture-download-center"><i>\ue602</i>下载中心</a>'));
    const href = await page.getByRole("link", { name: "下载", exact: true }).first().getAttribute("href");
    const row = `<tr><td><span title="我的报表_${compassReportTitles.style}_20260911-20261010.xlsx">我的报表_按款...</span></td><td>${targetStart} — ${targetEnd}</td><td><a download href="${href}"><span> 下载 </span></a></td></tr>`;
    await page.context().route("https://compass.vip.com/fixture-download-center", route => route.fulfill({ status: 200, contentType: "text/html; charset=utf-8", body: `<button>自助报表</button><button>下载中心</button><table id="pending-rows"></table><script>setTimeout(()=>document.querySelector('table').innerHTML=${JSON.stringify(row)},850)</script>` }));
    const files = await downloadCompassReports(page, ["style"], targetStart, targetEnd, () => {}, undefined, { maxWaitMs: 5000 });
    expect(files).toHaveLength(1);
    expect(await readFile(files[0].path, "utf8")).toBe(originalCsv);
    await cleanupCompassDownloads(files);
  }, 15000);
  it("downloads successfully after dismissing an ordinary announcement that intercepts the download click", async () => {
    const html = `${reportPage()}<div class="vis-notice-force-read-dialog" style="position:fixed;inset:0;z-index:99;background:rgba(255,255,255,0.6)"><div class="el-dialog" role="dialog" style="display:none"><h2>本页面有1条关联的公告</h2><p>普通仓储通知</p><button onclick="document.querySelector('.vis-notice-force-read-dialog').remove()">关闭</button></div></div><script>setTimeout(()=>{const d=document.querySelector('.el-dialog');if(d)d.style.display='block';},300)</script>`;
    const page = await fixture(html);
    const files = await downloadCompassReports(page, ["style"], targetStart, targetEnd, () => {}, undefined, { maxWaitMs: 12000 });
    try {
      expect(files).toHaveLength(1);
      expect(await readFile(files[0].path, "utf8")).toBe(originalCsv);
    } finally {
      await cleanupCompassDownloads(files);
    }
  }, 20000);
  it("activates a download link blocked by a non-modal floating overlay when no dialog is present", async () => {
    const html = `${reportPage()}<div id="floating-tip" style="position:fixed;inset:0;z-index:50;background:transparent">悬浮提示遮挡层</div>`;
    const page = await fixture(html);
    const files = await downloadCompassReports(page, ["style"], targetStart, targetEnd, () => {}, undefined, { maxWaitMs: 15000 });
    try {
      expect(files).toHaveLength(1);
      expect(await readFile(files[0].path, "utf8")).toBe(originalCsv);
    } finally {
      await cleanupCompassDownloads(files);
    }
  }, 25000);
  it("never bypasses an unrecognized modal dialog that intercepts the download click", async () => {
    const html = `${reportPage().replace(
      compassReportTitles.style,
      `我的报表_${compassReportTitles.style}_20260911-20261010.csv`,
    )}<div class="el-dialog" role="dialog" style="position:fixed;inset:0;z-index:99;background:white"><h2>未识别弹窗</h2><button>同意并继续</button></div>`;
    const page = await fixture(html);
    await expect(
      downloadCompassReports(page, ["style"], targetStart, targetEnd, () => {}, undefined, { maxWaitMs: 15000 }),
    ).rejects.toMatchObject({ code: "DOWNLOAD_FAILED", operation: "CLICK" });
  }, 20000);
  it("reuses the visible download-centre table across dimensions without redundant navigation", async () => {
    let navClicks = 0;
    let html = reportPage().replace(
      "<button>下载中心</button>",
      `<button onclick="window.__navClicks=(window.__navClicks||0)+1">下载中心</button>`,
    );
    for (const dimension of compassDimensions) {
      html = html.replace(
        compassReportTitles[dimension],
        `我的报表_${compassReportTitles[dimension]}_20260911-20261010.csv`,
      );
    }
    const page = await fixture(html);
    const files = await downloadCompassReports(page, compassDimensions, targetStart, targetEnd, () => {});
    try {
      navClicks = await page.evaluate(() => (window as any).__navClicks ?? 0);
      expect(files).toHaveLength(3);
      expect(navClicks).toBe(0);
    } finally {
      await cleanupCompassDownloads(files);
    }
  }, 20000);
  it("switches to the download centre when the initial self-service report table has no original filenames", async () => {
    const selfServiceHtml = `<!doctype html><html lang="zh"><body>
      <link data-dl href="/style.csv">
      <button>自助报表</button>
      <a href="https://compass.vip.com/fixture-download-center">下载中心</a>
      <table>${compassDimensions.map((dimension) => `<tr id="self-${dimension}"><td>${compassReportTitles[dimension]}</td><td>${targetStart} — ${targetEnd}</td><td><button>生成报表</button></td></tr>`).join("")}</table>
    </body></html>`;
    const page = await fixture(selfServiceHtml, originalCsv, "transport.data");
    const dlOrigin = new URL((await page.locator("link[data-dl]").getAttribute("href"))!).origin;
    const downloadCenterHtml = reportPage()
      .replaceAll('href="/', `href="${dlOrigin}/`)
      .replace(
        compassReportTitles.style,
        `<span title="我的报表_${compassReportTitles.style}_20260911-20261010.csv">我的报表_按款...</span>`,
      );
    await page.context().route("https://compass.vip.com/fixture-download-center", (route) =>
      route.fulfill({ status: 200, contentType: "text/html; charset=utf-8", body: downloadCenterHtml }),
    );
    const files = await downloadCompassReports(page, ["style"], targetStart, targetEnd, () => {}, undefined, { maxWaitMs: 8000 });
    try {
      expect(files).toHaveLength(1);
      expect(new URL(page.url()).pathname).toBe("/fixture-download-center");
      expect(files[0].fileName).toBe(`我的报表_${compassReportTitles.style}_20260911-20261010.csv`);
      expect(await readFile(files[0].path, "utf8")).toBe(originalCsv);
    } finally {
      await cleanupCompassDownloads(files);
    }
  }, 20000);
  it("sniffs valid ZIP xlsx bytes when both transport and row lack an extension, and rejects HTML payloads", async () => {
    const zipBytes = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x00, 0x00]);
    const zipPage = await fixture(reportPage(), zipBytes, "download-blob");
    const files = await downloadCompassReports(zipPage, ["style"], targetStart, targetEnd, () => {}, undefined, { maxWaitMs: 8000 });
    try {
      expect(files).toHaveLength(1);
      expect(files[0].fileName).toBe(`${compassReportTitles.style}.xlsx`);
      expect(files[0].path.endsWith("style.xlsx")).toBe(true);
      expect(await readFile(files[0].path)).toEqual(zipBytes);
    } finally {
      await cleanupCompassDownloads(files);
    }

    const htmlPage = await fixture(reportPage(), "<!doctype html><html><body>请登录</body></html>", "download-blob");
    await expect(
      downloadCompassReports(htmlPage, ["style"], targetStart, targetEnd, () => {}, undefined, { maxWaitMs: 8000 }),
    ).rejects.toMatchObject({ code: "DOWNLOAD_FAILED", operation: "VALIDATE_FILE" });
  }, 20000);
  it("recognizes the compact date range in the platform's original Excel filename", () => {
    expect(compassVisibleRange("我的报表_按款号（近30天）_20260913-20261012_202610130800.xlsx")).toEqual({ start: "2026-09-13", end: "2026-10-12" });
  });
  it("waits for the supplier reading countdown before closing its ordinary announcement", async () => {
    const page = await fixture('<div class="vis-notice-force-read-dialog"><div class="el-dialog" role="dialog"><h2>本页面有1条关联的公告</h2><p>阅读倒计时1秒</p><button disabled onclick="document.querySelector(\'.vis-notice-force-read-dialog\').remove()">关闭</button></div></div><a href="https://compass.vip.com/fixture-reports">魔方罗盘</a><script>setTimeout(()=>document.querySelector(\'button\').disabled=false,800)</script>');
    await page.context().route("https://compass.vip.com/fixture-reports", route => route.fulfill({ status: 200, contentType: "text/html; charset=utf-8", body: reportPage() }));
    expect(await checkCompassLogin(page, { load: false })).toMatchObject({ verified: true, reason: "READY" });
  }, 15000);
  it("dismisses the read-only restock metrics reminder with its normal acknowledgement, without granting authorization", async () => {
    const page = await fixture(`${reportPage()}<div class="el-dialog" role="dialog"><h2>重要提醒</h2><input readonly value="synthetic brand"><p>用户授权抢货/订阅提醒待补货提醒（补货可挽回业绩）</p><p>断货商品数 69 授权待补货商品数 4 订阅待补货商品数 17</p><button onclick="this.closest('.el-dialog').remove()"><span>已知悉</span></button></div>`);
    expect(await checkCompassLogin(page, { load: false })).toMatchObject({ verified: true, reason: "READY" });
    expect(await page.getByRole("button", { name: "已知悉", exact: true }).count()).toBe(0);
  }, 10000);
  it("closes an ordinary supplier announcement using its visible close button before following the report link", async () => {
    const page = await fixture('<div class="vis-notice-force-read-dialog"><div class="el-dialog" role="dialog"><h2>本页面有7条关联的公告</h2><p>全国物流仓储及云仓服务助力品牌发展</p><button onclick="document.querySelector(\'.vis-notice-force-read-dialog\').remove()">关闭</button><button onclick="throw Error(\'must not acknowledge\')">查看详情即不再弹窗提醒</button></div><div style="position:fixed;inset:0;z-index:99" aria-label="floating ordinary announcement"></div></div><a href="https://compass.vip.com/fixture-reports">魔方罗盘</a>');
    await page.context().route("https://compass.vip.com/fixture-reports", route => route.fulfill({ status: 200, contentType: "text/html; charset=utf-8", body: reportPage() }));
    expect(await checkCompassLogin(page, { load: false })).toMatchObject({ verified: true, reason: "READY" });
  }, 15000);
  it("leaves supplier agreement announcements for the user without clicking close or acknowledgement", async () => {
    const page = await fixture('<div class="vis-notice-force-read-dialog"><div class="el-dialog" role="dialog"><h2>本页面有1条关联的公告</h2><p>请确认服务协议</p><button onclick="document.body.textContent=\'must not close\'">关闭</button></div></div><button>魔方罗盘</button>');
    expect(await checkCompassLogin(page, { load: false })).toMatchObject({ verified: false, reason: "HUMAN_VERIFICATION" });
    expect(await page.getByRole("button", { name: "关闭", exact: true }).count()).toBe(1);
  }, 10000);
  it("reports only official frame counts and catalogue booleans without session names, values or URL queries", async () => {
    const page = await fixture(`${reportPage()}<iframe src="https://passport.vip.com/login/bLogin?token=SECRET"></iframe><iframe src="https://other.example/?password=SECRET"></iframe>`);
    await page.evaluate(() => { sessionStorage.setItem("SECRET-key", "SECRET-value"); window.name = "SECRET"; });
    const unknown = await page.context().newPage();
    await unknown.goto("https://other.example/?token=SECRET");
    const diagnostics = await compassPageDiagnostics(page);
    expect(diagnostics).toHaveLength(1);
    expect(diagnostics?.[0]).toMatchObject({ hostname: "vis.vip.com", menuPresent: true, reportMenuPresent: true, reports: { style: true, article: true, barcode: true } });
    expect(diagnostics?.[0].frames).toEqual(expect.arrayContaining([expect.objectContaining({ hostname: "vis.vip.com", readyState: "complete", sessionStorageEntries: 1, windowNameLength: 6 })]));
    expect([...new Set(diagnostics?.[0].frames.map(frame => frame.hostname))]).toEqual(["vis.vip.com", "passport.vip.com"]);
    expect(JSON.stringify(diagnostics)).not.toMatch(/SECRET|other.example|https:|login\/bLogin/);
  }, 10000);
  it("enters through the observed supplier homepage and follows its visible Compass link to a real catalogue", async () => {
    const page = await fixture('<h1>供应商平台</h1><a target="_blank" href="https://compass.vip.com/fixture-reports">魔方罗盘</a>');
    await page.context().route("https://compass.vip.com/fixture-reports", route => route.fulfill({ status: 200, contentType: "text/html; charset=utf-8", body: reportPage() }));
    const navigations: string[] = [];
    page.on("framenavigated", frame => { if (frame === page.mainFrame()) navigations.push(frame.url()); });
    expect(await checkCompassLogin(page)).toMatchObject({ verified: true, reason: "READY" });
    expect(navigations).toContain(compassSourceUrl);
    expect(page.context().pages().some(candidate => new URL(candidate.url()).hostname === "compass.vip.com")).toBe(true);
  }, 15000);
  it("does not verify a supplier watermark or an embedded passport login", async () => {
    const watermark = await fixture("<div>供应商平台 水印</div>");
    expect(
      await checkCompassLogin(watermark, { alreadyLoaded: true }),
    ).toMatchObject({ verified: false, reason: "UNKNOWN_PAGE" });
    const login = await fixture(
      '<h1>供应商平台</h1><iframe src="https://passport.vip.com/login/bLogin"></iframe>',
    );
    expect(
      await checkCompassLogin(login, { alreadyLoaded: true }),
    ).toMatchObject({ verified: false, reason: "LOGIN_REQUIRED" });
  }, 15000);
  it("requires the actual three report names, and stops for a visible human challenge", async () => {
    const page = await fixture(reportPage());
    expect(
      await checkCompassLogin(page, { alreadyLoaded: true }),
    ).toMatchObject({ verified: true, reason: "READY" });
    await page.setContent(`${reportPage()}<p>请完成安全验证</p>`);
    expect(
      await checkCompassLogin(page, { alreadyLoaded: true }),
    ).toMatchObject({ verified: false, reason: "HUMAN_VERIFICATION" });
    await page.setContent("<p>下载中心</p><p>按款号（近7天）</p>");
    expect(
      (await checkCompassLogin(page, { alreadyLoaded: true })).verified,
    ).toBe(false);
  }, 20000);
  it("waits for a delayed SSO passport handoff but verifies only the resulting real catalogue", async () => {
    const page = await fixture('<iframe src="https://passport.vip.com/login/bLogin"></iframe><script>setTimeout(()=>location.href="https://compass.vip.com/ready",1800)</script>');
    await page.context().route("https://compass.vip.com/ready", route => route.fulfill({ status: 200, contentType: "text/html; charset=utf-8", body: reportPage() }));
    const result = await checkCompassLogin(page, { alreadyLoaded: true });
    expect(await page.locator("body").innerText()).toContain(compassReportTitles.style);
    expect({ result, path: new URL(page.url()).pathname }).toMatchObject({ result: { verified: true, reason: "READY" }, path: "/ready" });
    expect(new URL(page.url()).pathname).toBe("/ready");
  }, 12000);
  it("dismisses a nonbinding important notice before navigating an intercepted report menu", async () => {
    const page = await fixture(`<button onclick='document.body.innerHTML=${JSON.stringify(reportPage())}'>自助报表</button><div role="dialog" style="position:fixed;inset:0;background:white;z-index:99"><h2>重要提醒</h2><p>库存、税额和价格数据仅供报表参考，请及时核对。</p><button onclick="this.closest('[role=dialog]').remove()">已知晓</button></div>`);
    expect(await checkCompassLogin(page, { alreadyLoaded: true })).toMatchObject({ verified: true, reason: "READY" });
    expect(await page.getByRole("dialog").count()).toBe(0);
  }, 12000);
  it("requires the user for an agreement notice even with a catalogue visible behind it", async () => {
    const page = await fixture(`${reportPage()}<div role="dialog"><h2>重要提醒</h2><p>点击已知晓表示同意授权协议和条款。</p><button onclick="this.closest('[role=dialog]').remove()">已知晓</button></div>`);
    expect(await checkCompassLogin(page, { alreadyLoaded: true })).toMatchObject({ verified: false, reason: "HUMAN_VERIFICATION" });
    expect(await page.getByRole("dialog").count()).toBe(1);
  }, 12000);
  it("returns a genuinely expired login after bounded SSO settling without claiming success", async () => {
    const page = await fixture('<iframe src="https://passport.vip.com/login/bLogin"></iframe>');
    const start = Date.now();
    expect(await checkCompassLogin(page, { alreadyLoaded: true })).toMatchObject({ verified: false, reason: "LOGIN_REQUIRED" });
    expect(Date.now() - start).toBeLessThan(10000);
    expect(await page.locator("iframe").count()).toBe(1);
  }, 15000);
  it("downloads three original files unchanged and cleans only its own temporary directory", async () => {
    const page = await fixture(reportPage());
    const notes: string[] = [];
    const stages: string[] = [];
    const files = await downloadCompassReports(
      page,
      compassDimensions,
      targetStart,
      targetEnd,
      (note, dimension, stage) => {
        notes.push(note);
        stages.push(`${dimension}:${stage}`);
      },
    );
    try {
      expect(files.map((file) => file.dimension)).toEqual(compassDimensions);
      for (const file of files) {
        expect(await readFile(file.path, "utf8")).toBe(originalCsv);
        expect(file.fileName).toBe(`${file.dimension}.csv`);
      }
      expect(notes.filter((note) => note.includes("已下载"))).toHaveLength(3);
      for (const dimension of compassDimensions) {
        expect(stages.filter(stage => stage.startsWith(dimension + ":"))).toEqual([
          `${dimension}:FINDING`, `${dimension}:DOWNLOADING`, `${dimension}:DOWNLOADING`,
        ]);
      }
      await cleanupCompassDownloads([{ ...files[0], tempDirectory: tmpdir() }]);
      expect(existsSync(files[0].path)).toBe(true);
    } finally {
      await cleanupCompassDownloads(files);
    }
    expect(existsSync(files[0].tempDirectory)).toBe(false);
  }, 30000);
  it("skips visibly stale dates, generates the named report once and downloads the new range", async () => {
    const page = await fixture(
      reportPage({ range: "2026-09-10 至 2026-10-09", generate: true }),
    );
    const files = await downloadCompassReports(
      page,
      ["style"],
      targetStart,
      targetEnd,
      () => {},
      undefined,
      { maxWaitMs: 12000 },
    );
    try {
      expect(files).toHaveLength(1);
      expect(await page.locator("#style .range").innerText()).toBe(
        `${targetStart} — ${targetEnd}`,
      );
    } finally {
      await cleanupCompassDownloads(files);
    }
  }, 30000);
  it("reports pending generation as not ready and removes unsuccessful download directories", async () => {
    const before = (await readdir(tmpdir())).filter((name) =>
      name.startsWith("compass-reports-"),
    );
    const page = await fixture(reportPage({ pending: true }));
    const stages: string[] = [];
    await expect(
      downloadCompassReports(
        page,
        ["style"],
        targetStart,
        targetEnd,
        (_note, _dimension, stage) => { if (stage) stages.push(stage); },
        undefined,
        { maxWaitMs: 1000 },
      ),
    ).rejects.toMatchObject({ code: "REPORT_NOT_READY" });
    expect(stages).toContain("PREPARING");
    expect(stages).not.toContain("DOWNLOADING");
    expect(
      (await readdir(tmpdir()))
        .filter((name) => name.startsWith("compass-reports-"))
        .sort(),
    ).toEqual(before.sort());
  }, 15000);
  it("does not reuse an unchanged completed task after a forced generation", async () => {
    const page = await fixture(reportPage({ generate: true }));
    await expect(
      downloadCompassReports(
        page,
        ["style"],
        targetStart,
        targetEnd,
        () => {},
        undefined,
        { maxWaitMs: 1000, forceGenerate: true },
      ),
    ).rejects.toMatchObject({ code: "REPORT_NOT_READY" });
  }, 15000);
  it("rejects an HTML login response named CSV instead of treating it as an imported report", async () => {
    const page = await fixture(
      reportPage(),
      "<!doctype html><html><p>请登录</p></html>",
    );
    await expect(
      downloadCompassReports(page, ["style"], targetStart, targetEnd, () => {}),
    ).rejects.toMatchObject({ code: "DOWNLOAD_FAILED" });
  }, 15000);
  it("recognizes only explicit visible date ranges and respects cancellation", async () => {
    expect(compassVisibleRange("统计时间 2026/9/11 至 2026/10/10")).toEqual({
      start: targetStart,
      end: targetEnd,
    });
    expect(compassVisibleRange("20260911 \n-\n 20261010")).toEqual({ start: targetStart, end: targetEnd });
    expect(compassVisibleRange("创建时间 2026-10-11 08:00:00")).toBeNull();
    const page = await fixture(reportPage());
    const controller = new AbortController();
    controller.abort();
    await expect(
      downloadCompassReports(
        page,
        ["style"],
        targetStart,
        targetEnd,
        () => {},
        controller.signal,
      ),
    ).rejects.toMatchObject({ code: "CANCELLED" });
  });
});
