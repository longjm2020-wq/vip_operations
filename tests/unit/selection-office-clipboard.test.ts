import { afterEach, describe, expect, it, vi } from "vitest";
import { officeClipboardHtml, prepareOfficeClipboard } from "../../apps/web/src/selection-office-clipboard.js";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("spreadsheet clipboard HTML", () => {
  it("keeps a cell grid, leading zeroes, multiline text and safe literal text", () => {
    const html = officeClipboardHtml([[{ text: "0001" }, { text: '面料\n<script>&"' }], [{ text: "=1+2" }, { text: "" }]]);
    expect(html.match(/<tr/g)).toHaveLength(2);
    expect(html.match(/<td /g)).toHaveLength(4);
    expect(html).toContain("mso-number-format:'\\@'");
    expect(html).toContain('面料<br style="mso-data-placement:same-cell">&lt;script&gt;&amp;&quot;');
    expect(html).not.toContain("<script>");
    expect(html).toContain(">=1+2</td>");
  });

  it("uses one transferable image per cell and reserves its row height", () => {
    const html = officeClipboardHtml([
      [{ text: "001" }, { text: "/private/one;/private/two", image: { rowId: "1", columnKey: "images", imageId: "a" } }],
      [{ text: "••••" }, { text: "" }],
    ], new Map([["1::images", { url: "https://example.test/image?a=1&b=2", width: 70, height: 94 }]]));
    expect(html.match(/<img /g)).toHaveLength(1);
    expect(html).toContain('height="100"');
    expect(html).toContain('width="70" height="94"');
    expect(html).toContain("image?a=1&amp;b=2");
    expect(html).not.toContain("/private/");
    expect(html).toContain("••••");
  });

  it("leaves skipped picture cells empty without leaking raw URLs or reserving image row height", () => {
    const html = officeClipboardHtml([
      [{ text: "001" }, { text: "/private/missing.jpg", image: { rowId: "1", columnKey: "images", imageId: "missing" } }],
      [{ text: "002" }, { text: "/private/ok.jpg", image: { rowId: "2", columnKey: "images", imageId: "ok" } }],
    ], new Map([["2::images", { url: "https://example.test/ok.jpg", width: 70, height: 94 }]]));
    const rows = html.match(/<tr[\s\S]*?<\/tr>/g) || [];
    expect(rows).toHaveLength(2);
    expect(rows[0]).not.toContain('height="100"');
    expect(rows[0]).not.toContain("/private/missing.jpg");
    expect(rows[0]).toContain('vertical-align:middle"></td>');
    expect(rows[1]).toContain('height="100"');
    expect(rows[1]).toContain('<img src="https://example.test/ok.jpg"');
  });
});

describe("prepareOfficeClipboard fault tolerance", () => {
  const origin = "https://app.example.test";
  const jpegBlob = () => new Blob([new Uint8Array([0xff, 0xd8, 0xff])], { type: "image/jpeg" });
  const jsonResponse = (status: number, message: string) =>
    new Response(JSON.stringify({ error: { message } }), { status, headers: { "content-type": "application/json" } });

  function stubBrowser(fetcher: ReturnType<typeof vi.fn>) {
    vi.stubGlobal("window", { location: { origin } });
    vi.stubGlobal("fetch", fetcher);
    vi.stubGlobal("createImageBitmap", vi.fn(async () => ({ width: 120, height: 160, close: vi.fn() })));
  }

  it("skips unreadable 400 and 502 images, keeps progress advancing, and sorts skipped items", async () => {
    const fetcher = vi.fn(async (input: URL | string) => {
      const path = String(input);
      if (path.endsWith("/0.jpg")) return jsonResponse(400, "图片无法读取，请先上传图片后重新复制");
      if (path.endsWith("/2.jpg")) return jsonResponse(502, "来源图片暂时无法读取，请重试");
      return new Response(jpegBlob(), { status: 200, headers: { "content-type": "image/jpeg" } });
    });
    stubBrowser(fetcher);
    const progress: [number, number][] = [];
    const cells = [
      [{ text: "H1" }, { text: "/private/0", image: { rowId: "1", columnKey: "images", imageId: "a" }, imageLabel: "H1 · 图片" }],
      [{ text: "H2" }, { text: "/private/1", image: { rowId: "2", columnKey: "images", imageId: "b" }, imageLabel: "H2 · 图片" }],
      [{ text: "H3" }, { text: "/private/2", image: { rowId: "3", columnKey: "images", imageId: "c" }, imageLabel: "H3 · 图片" }],
    ];
    const result = await prepareOfficeClipboard(
      cells,
      "H1\t/private/0\nH2\t/private/1\nH3\t/private/2",
      async images => images.map((image, index) => ({ rowId: image.rowId, columnKey: image.columnKey, url: `${origin}/api/v1/selection-clipboard/batch/${index}.jpg` })),
      new AbortController().signal,
      (done, total) => progress.push([done, total]),
    );
    expect(result.images.size).toBe(1);
    expect(result.images.has("2::images")).toBe(true);
    expect(result.skipped).toEqual([
      { rowId: "1", columnKey: "images", label: "H1 · 图片", index: 1, total: 3, reason: "图片无法读取，请先上传图片后重新复制" },
      { rowId: "3", columnKey: "images", label: "H3 · 图片", index: 3, total: 3, reason: "来源图片暂时无法读取，请重试" },
    ]);
    expect(progress.at(-1)).toEqual([3, 3]);
    expect(result.html.match(/<img /g)).toHaveLength(1);
    expect(result.html).not.toContain("/private/");
  });

  it("aborts immediately on 403 or expired batch 404", async () => {
    const cells = [
      [{ text: "H1", image: { rowId: "1", columnKey: "images", imageId: "a" }, imageLabel: "H1 · 图片" }],
      [{ text: "H2", image: { rowId: "2", columnKey: "images", imageId: "b" }, imageLabel: "H2 · 图片" }],
    ];
    stubBrowser(vi.fn(async () => jsonResponse(403, "图片查看权限已变更")));
    await expect(prepareOfficeClipboard(
      cells, "", async images => images.map((image, index) => ({ rowId: image.rowId, columnKey: image.columnKey, url: `${origin}/api/v1/selection-clipboard/batch/${index}.jpg` })),
      new AbortController().signal,
    )).rejects.toThrow("图片查看权限已变更");

    stubBrowser(vi.fn(async () => jsonResponse(404, "图片复制链接已过期，请重新复制")));
    await expect(prepareOfficeClipboard(
      cells, "", async images => images.map((image, index) => ({ rowId: image.rowId, columnKey: image.columnKey, url: `${origin}/api/v1/selection-clipboard/batch/${index}.jpg` })),
      new AbortController().signal,
    )).rejects.toThrow("图片复制链接已过期，请重新复制");
  });

  it("throws when all selected images fail (single and multiple)", async () => {
    stubBrowser(vi.fn(async () => jsonResponse(400, "图片无法读取，请先上传图片后重新复制")));
    await expect(prepareOfficeClipboard(
      [[{ text: "/private/only", image: { rowId: "1", columnKey: "images", imageId: "a" }, imageLabel: "H1 · 图片" }]],
      "", async images => images.map((image, index) => ({ rowId: image.rowId, columnKey: image.columnKey, url: `${origin}/api/v1/selection-clipboard/batch/${index}.jpg` })),
      new AbortController().signal,
    )).rejects.toThrow("H1 · 图片（第 1/1 张图片）准备失败：图片无法读取，请先上传图片后重新复制");

    await expect(prepareOfficeClipboard(
      [
        [{ text: "/private/1", image: { rowId: "1", columnKey: "images", imageId: "a" }, imageLabel: "H1 · 图片" }],
        [{ text: "/private/2", image: { rowId: "2", columnKey: "images", imageId: "b" }, imageLabel: "H2 · 图片" }],
      ],
      "", async images => images.map((image, index) => ({ rowId: image.rowId, columnKey: image.columnKey, url: `${origin}/api/v1/selection-clipboard/batch/${index}.jpg` })),
      new AbortController().signal,
    )).rejects.toThrow("所选 2 张图片均无法读取，例如 H1 · 图片（第 1/2 张图片）：图片无法读取，请先上传图片后重新复制");
  });
});
