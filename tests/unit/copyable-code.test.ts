import { describe, expect, it } from "vitest";
import { codeText, productCodeLabel } from "../../apps/web/src/copyable-code-utils.js";

describe("copyable-code 全站款号/货号/条码字段识别与值清洗", () => {
  it("准确识别常见款号、货号、商品编码、条码与供应商款式编码字段", () => {
    const matchedPairs: Array<[string, string | undefined]> = [
      ["序缇款号", "xutiStyleNo"],
      ["款号", "styleNo"],
      ["竞品款号", "styleCode"],
      ["货号", "articleNo"],
      ["商品编码", "skuCode"],
      ["条码", "barcode"],
      ["条形码", undefined],
      ["聚水潭原始编码", "sourceSku"],
      ["网站商品编码", "targetCode"],
      ["供应商款式编码", "supplierStyleCode"],
      ["唯品会条码", "vipBarcode"],
      ["SKU编码", undefined],
      ["款号/货号", undefined],
    ];
    for (const [label, key] of matchedPairs) {
      expect(productCodeLabel(label, key)).toBe(true);
      expect(productCodeLabel(label)).toBe(true);
      if (key) expect(productCodeLabel("自定义列", key)).toBe(true);
    }
  });

  it("不误识别包含编码字样的状态、数量、时间或说明列", () => {
    const unmatched: Array<[string, string]> = [
      ["条码状态", "barcodeListingState"],
      ["款号状态", "styleListingState"],
      ["款号数量", "styleCount"],
      ["条码更新时间", "barcodeUpdatedAt"],
      ["款号备注", "styleNote"],
      ["颜色", "colorName"],
      ["尺码", "sizeName"],
    ];
    for (const [label, key] of unmatched) {
      expect(productCodeLabel(label, key)).toBe(false);
    }
  });

  it("清洗空白与占位符值并保留前导零", () => {
    expect(codeText("000123456789")).toBe("000123456789");
    expect(codeText("XFA16X31197L001003")).toBe("XFA16X31197L001003");
    expect(codeText("")).toBeUndefined();
    expect(codeText("   ")).toBeUndefined();
    expect(codeText("—")).toBeUndefined();
    expect(codeText("-")).toBeUndefined();
    expect(codeText("未维护货号")).toBeUndefined();
    expect(codeText("暂无数据")).toBeUndefined();
    expect(codeText(null)).toBeUndefined();
  });
});
