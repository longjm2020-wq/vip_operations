import { describe, expect, it } from "vitest";
import ExcelJS from "exceljs";
import {
  defaultSelectionImportTemplateLabels,
  isDefaultSelectionImportTemplateLabels,
  normalizeSelectionImportTemplateLabels,
  selectionImportLimits,
  selectionImportTemplateFieldBuiltinKey,
} from "../../packages/contracts/src/selection-import-template.js";
import { createSelectionWorkbook, parseSelectionWorkbook } from "../../apps/web/src/selection-workbook.js";

const headersOf = (sheet: ExcelJS.Worksheet) =>
  (sheet.getRow(1).values as unknown[]).slice(1).map(value => String(value ?? ""));

describe("configurable Excel import template fields", () => {
  it("normalizes defaults, aliases, required style number and column limits", () => {
    expect(normalizeSelectionImportTemplateLabels(null)).toEqual([...defaultSelectionImportTemplateLabels]);
    expect(isDefaultSelectionImportTemplateLabels(null)).toBe(true);
    expect(isDefaultSelectionImportTemplateLabels([...defaultSelectionImportTemplateLabels])).toBe(true);
    expect(isDefaultSelectionImportTemplateLabels(["序缇款号", "吊牌价"])).toBe(false);

    expect(
      normalizeSelectionImportTemplateLabels([" 吊牌价 ", "", "供应商颜色", "颜色", "成分", "材质", "吊牌价", "x".repeat(41)]),
    ).toEqual(["序缇款号", "吊牌价", "供应商颜色", "成分"]);

    const overflow = Array.from({ length: selectionImportLimits.maxColumns + 20 }, (_, index) => `字段${index}`);
    const capped = normalizeSelectionImportTemplateLabels(overflow);
    expect(capped).toHaveLength(selectionImportLimits.maxColumns);
    expect(capped[0]).toBe("序缇款号");
    expect(selectionImportTemplateFieldBuiltinKey("registrationBatch")).toBe("createdAt");
    expect(selectionImportTemplateFieldBuiltinKey("custom:brand")).toBeUndefined();
  });

  it("removes unselected columns, updates cell notes dynamically, and omits unused image sheets", async () => {
    const book = await createSelectionWorkbook([], true, ["序缇款号", "吊牌价", "长标题"]);
    const sheet = book.getWorksheet("选款资料")!;
    expect(headersOf(sheet)).toEqual(["序缇款号", "吊牌价", "长标题"]);
    expect(sheet.getCell("A1").note).toContain("必填");
    expect(sheet.getCell("C1").note).toBeFalsy();
    expect(book.getWorksheet("图片明细")).toBeUndefined();
    expect(book.getWorksheet("洗唛吊牌图明细")).toBeUndefined();
    expect(book.getWorksheet("填写说明")).toBeDefined();
  });

  it("keeps only the relevant image detail sheets and supports reordered created-time notes", async () => {
    const withImages = await createSelectionWorkbook([], true, ["吊牌价", "创建时间", "图片", "序缇款号"]);
    const sheet = withImages.getWorksheet("选款资料")!;
    expect(headersOf(sheet)).toEqual(["吊牌价", "创建时间", "图片", "序缇款号"]);
    expect(sheet.getCell("B1").note).toContain("北京时间");
    expect(sheet.getCell("D1").note).toContain("必填");
    expect(withImages.getWorksheet("图片明细")).toBeDefined();
    expect(withImages.getWorksheet("洗唛吊牌图明细")).toBeUndefined();

    const withLabels = await createSelectionWorkbook([], true, ["序缇款号", "洗唛/吊牌图"]);
    expect(withLabels.getWorksheet("图片明细")).toBeUndefined();
    expect(withLabels.getWorksheet("洗唛吊牌图明细")).toBeDefined();
  });

  it("round-trips custom added template fields through parseSelectionWorkbook", async () => {
    const book = await createSelectionWorkbook([], true, ["序缇款号", "吊牌价", "活动卖点", "面料克重"]);
    const sheet = book.getWorksheet("选款资料")!;
    expect(headersOf(sheet)).toEqual(["序缇款号", "吊牌价", "活动卖点", "面料克重"]);
    sheet.addRow(["CFG-001", "299", "夏装主打", "220g"]);
    const buffer = (await book.xlsx.writeBuffer()) as unknown as ArrayBuffer;
    const parsed = await parseSelectionWorkbook(buffer);
    expect(parsed).toEqual([
      {
        xutiStyleNo: "CFG-001",
        tagPrice: "299",
        fieldValues: { 活动卖点: "夏装主打", 面料克重: "220g" },
      },
    ]);
  });
});
