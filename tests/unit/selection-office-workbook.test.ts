import { describe, expect, it } from "vitest";
import ExcelJS from "exceljs";
import sharp from "sharp";
import { officeClipboardWorkbook } from "../../apps/web/src/selection-office-workbook.js";
import type { OfficeClipboardPayload } from "../../apps/web/src/selection-office-clipboard.js";

describe("embedded picture workbook", () => {
  it("stores actual picture bytes and literal editable cells without external image links", async () => {
    const bytes = await sharp({ create: { width: 360, height: 480, channels: 3, background: "#4361ee" } }).jpeg().toBuffer();
    const payload: OfficeClipboardPayload = {
      cells: [[{ text: "/private/first;/private/second", image: { rowId: "9", columnKey: "images", imageId: "first" } },
        { text: "0009" }, { text: "面料\n里料" }, { text: "=1+2" }],
        [{ text: "••••" }, { text: "0010" }, { text: "" }, { text: "" }]],
      text: "", html: "", refreshAfter: 0, skipped: [],
      images: new Map([["9::images", { url: "https://private.test/image", width: 71, height: 94, naturalWidth: 360, naturalHeight: 480, jpeg: new Blob([new Uint8Array(bytes)], { type: "image/jpeg" }) }]]),
    };
    const headers = ["商品图片", "序缇款号", "面料成分\n说明", "=自定义字段名"];
    const blob = await officeClipboardWorkbook(payload, headers);
    const book = new ExcelJS.Workbook();
    await book.xlsx.load(await blob.arrayBuffer());
    const sheet = book.worksheets[0];
    expect(sheet.getRow(1).values).toEqual([undefined, ...headers]);
    expect(sheet.getRow(2).values).toEqual([undefined, "", "0009", "面料\n里料", "=1+2"]);
    expect(sheet.getCell("D1").type).toBe(ExcelJS.ValueType.String);
    expect(sheet.getCell("D2").type).toBe(ExcelJS.ValueType.String);
    expect(sheet.getCell("B2").numFmt).toBe("@");
    expect(sheet.getCell("C2").alignment.wrapText).toBe(true);
    expect(sheet.getCell("A3").value).toBe("••••");
    expect(sheet.getImages()).toHaveLength(1);
    const placed = sheet.getImages()[0];
    expect(placed.range.tl.nativeRow).toBe(1);
    expect(placed.range.tl.nativeCol).toBe(0);
    expect((placed.range as { ext?: { width: number; height: number } }).ext).toEqual({ width: 141, height: 188 });
    const stored = book.getImage(Number(placed.imageId));
    expect(stored.extension).toBe("jpeg");
    expect(Buffer.from(stored.buffer!)).toEqual(bytes);
    expect(sheet.getRow(2).height! * 4 / 3).toBeGreaterThan(188);
    expect(sheet.getColumn(1).width).toBe(34);
    expect(sheet.getColumn(2).width).toBe(22);
  });

  it("rejects an incomplete picture rather than exporting its private URL as a picture cell", async () => {
    await expect(officeClipboardWorkbook({
      cells: [[{ text: "/private/image", image: { rowId: "1", columnKey: "images", imageId: "a" } }]],
      text: "", html: "", images: new Map(), skipped: [], refreshAfter: 0,
    }, ["图片"])).rejects.toThrow("图片资料不完整");
  });

  it("leaves explicitly skipped pictures blank while embedding remaining images in aligned rows", async () => {
    const bytes = await sharp({ create: { width: 360, height: 480, channels: 3, background: "#4361ee" } }).jpeg().toBuffer();
    const payload: OfficeClipboardPayload = {
      cells: [
        [{ text: "/private/missing", image: { rowId: "1", columnKey: "images", imageId: "missing" } }, { text: "H1" }],
        [{ text: "/private/ok", image: { rowId: "2", columnKey: "images", imageId: "ok" } }, { text: "H2" }],
      ],
      text: "", html: "", refreshAfter: 0,
      images: new Map([["2::images", { url: "https://private.test/ok", width: 71, height: 94, naturalWidth: 360, naturalHeight: 480, jpeg: new Blob([new Uint8Array(bytes)], { type: "image/jpeg" }) }]]),
      skipped: [{ rowId: "1", columnKey: "images", label: "H1 · 图片", index: 1, total: 2, reason: "图片无法读取" }],
    };
    const blob = await officeClipboardWorkbook(payload, ["图片", "款号"]);
    const book = new ExcelJS.Workbook();
    await book.xlsx.load(await blob.arrayBuffer());
    const sheet = book.worksheets[0];
    expect(sheet.getRow(2).values).toEqual([undefined, "", "H1"]);
    expect(sheet.getRow(3).values).toEqual([undefined, "", "H2"]);
    expect(sheet.getImages()).toHaveLength(1);
    expect(sheet.getImages()[0].range.tl.nativeRow).toBe(2);
    expect(sheet.getImages()[0].range.tl.nativeCol).toBe(0);
    expect(sheet.getRow(2).height).toBe(24);
    expect(sheet.getRow(3).height! * 4 / 3).toBeGreaterThan(188);
  });
});
