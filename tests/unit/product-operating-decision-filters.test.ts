import { describe, expect, it } from "vitest";
import {
  filterOperatingDecisionSourceRows,
  formatDecisionFilterSummary,
  pickDecisionFilterColumns,
  type DecisionFilterColumn,
} from "../../apps/web/src/product-operating-decision-filters.js";

const sampleColumns: DecisionFilterColumn[] = [
  { key: "registrationBatch", label: "创建时间", type: "date" },
  { key: "images", label: "图片", type: "image" },
  { key: "xutiStyleNo", label: "序缇款号", type: "text" },
  { key: "custom:category3", label: "三级类目", type: "select", custom: true },
  { key: "supplierStyleNo", label: "供应商款号", type: "text" },
  { key: "supplierCode", label: "供应商名称", type: "text" },
  { key: "custom:supplierColor", label: "供应商颜色", type: "select", custom: true },
  { key: "color", label: "标准颜色", type: "select" },
  { key: "sizeRange", label: "尺码范围", type: "text" },
  { key: "custom:composition", label: "成分", type: "text", custom: true },
  { key: "labelImages", label: "洗唛/吊牌图", type: "image" },
  { key: "customPhoto", label: "实拍图", fallbackType: "image", custom: true },
];

const sampleRows = [
  {
    id: "row-1",
    registrationBatch: "2026-12-01",
    xutiStyleNo: "XFW28X32257L",
    supplierCode: "H27D",
    supplierStyleNo: "76091",
    color: "奶茶色",
    sizeRange: "S M L",
    extraFields: {
      "custom:category3": "女式外套",
      "custom:composition": "100%羊毛皮",
    },
  },
  {
    id: "row-2",
    registrationBatch: "2026-11-18",
    xutiStyleNo: "XFW27X32203L",
    supplierCode: "H527",
    supplierStyleNo: "26SPC182-1",
    color: "黑色",
    sizeRange: "S M L",
    extraFields: {
      "custom:category3": "女式大衣",
      "custom:composition": "72.9%绵羊毛",
    },
  },
  {
    id: "row-3",
    registrationBatch: "2026-10-09",
    xutiStyleNo: "XFW19X32221L",
    supplierCode: "J186",
    supplierStyleNo: "17617",
    color: "驼色",
    sizeRange: "S M L",
    extraFields: {
      "custom:category3": "女式针织衫",
      "custom:composition": "100%牦牛绒",
    },
  },
  {
    id: "",
    registrationBatch: "2026-12-01",
    xutiStyleNo: "UNSAVED-1",
    supplierCode: "H27D",
    color: "白色",
    extraFields: { "custom:category3": "女式外套" },
  },
  {
    id: "row-empty-style",
    registrationBatch: "2026-12-01",
    xutiStyleNo: "   ",
    supplierCode: "H27D",
    color: "白色",
    extraFields: { "custom:category3": "女式外套" },
  },
];

describe("pickDecisionFilterColumns", () => {
  it("排除图片列，按业务优先级挑选常用列，并将其余列归入更多字段", () => {
    const result = pickDecisionFilterColumns(sampleColumns, new Set(), 6);

    expect(result.filterableColumns.map((c) => c.key)).not.toContain("images");
    expect(result.filterableColumns.map((c) => c.key)).not.toContain("labelImages");
    expect(result.filterableColumns.map((c) => c.key)).not.toContain("customPhoto");

    expect(result.quickColumns.map((c) => c.key)).toEqual([
      "registrationBatch",
      "xutiStyleNo",
      "custom:category3",
      "supplierCode",
      "supplierStyleNo",
      "color",
    ]);
    expect(result.moreColumns.map((c) => c.key)).toEqual([
      "custom:supplierColor",
      "sizeRange",
      "custom:composition",
    ]);
  });

  it("已激活筛选的非常用字段会自动提升到快捷展示区且从更多字段移除", () => {
    const result = pickDecisionFilterColumns(
      sampleColumns,
      new Set(["custom:composition"]),
      6,
    );

    expect(result.quickColumns.map((c) => c.key)).toContain("custom:composition");
    expect(result.moreColumns.map((c) => c.key)).not.toContain("custom:composition");
  });
});

describe("formatDecisionFilterSummary", () => {
  it("准确格式化单选、多选、空白条件、区间与颜色摘要", () => {
    expect(
      formatDecisionFilterSummary(
        { mode: "contains", value: "", values: ["2026-12-01"] },
        "registrationBatch",
        sampleRows,
      ),
    ).toBe("2026-12-01");

    expect(
      formatDecisionFilterSummary(
        { mode: "contains", value: "", values: ["女式外套", "女式大衣"] },
        "custom:category3",
        sampleRows,
      ),
    ).toBe("女式外套 等2项");

    expect(
      formatDecisionFilterSummary(
        { mode: "empty", value: "" },
        "supplierStyleNo",
        sampleRows,
      ),
    ).toBe("为空");

    expect(
      formatDecisionFilterSummary(
        { mode: "between", value: "2026-11-01", end: "2026-12-01" },
        "registrationBatch",
        sampleRows,
      ),
    ).toBe("2026-11-01 ~ 2026-12-01");

    expect(
      formatDecisionFilterSummary(
        { mode: "contains", value: "H27", colors: ["bg:#fef08a", "text:#dc2626"] },
        "supplierCode",
        sampleRows,
      ),
    ).toBe("包含 H27 · 颜色(2)");
  });
});

describe("filterOperatingDecisionSourceRows", () => {
  it("无独立筛选时返回全量已保存且有权查看款号的商品，不受商品档案表筛选约束", () => {
    const rows = filterOperatingDecisionSourceRows(sampleRows, {
      filters: {},
      sort: null,
      columns: sampleColumns,
      readableCell: () => true,
    });

    expect(rows.map((r) => r.id)).toEqual(["row-1", "row-2", "row-3"]);
  });

  it("按经营决策独立筛选与排序生效，并拦截无读取权限的受保护单元格", () => {
    const rows = filterOperatingDecisionSourceRows(sampleRows, {
      filters: {
        "custom:category3": {
          mode: "contains",
          value: "",
          values: ["女式外套", "女式大衣"],
        },
      },
      sort: { key: "registrationBatch", direction: "asc" },
      columns: sampleColumns,
      readableCell: (row, key) =>
        !(row.id === "row-1" && key === "custom:category3"),
    });

    // row-1 对 custom:category3 无读取权限应被过滤掉，仅命中 row-2
    expect(rows.map((r) => r.id)).toEqual(["row-2"]);

    const allAllowed = filterOperatingDecisionSourceRows(sampleRows, {
      filters: {
        "custom:category3": {
          mode: "contains",
          value: "",
          values: ["女式外套", "女式大衣"],
        },
      },
      sort: { key: "registrationBatch", direction: "asc" },
      columns: sampleColumns,
      readableCell: () => true,
    });
    expect(allAllowed.map((r) => r.id)).toEqual(["row-2", "row-1"]);
  });

  it("顶部关键词搜索和图片查找激活时优先于经营决策独立筛选", () => {
    const bySearch = filterOperatingDecisionSourceRows(sampleRows, {
      filters: {
        registrationBatch: { mode: "contains", value: "", values: ["2026-12-01"] },
      },
      sort: null,
      columns: sampleColumns,
      readableCell: () => true,
      searchTerms: ["XFW19X32221L"],
      matchesSearch: (row) => row.xutiStyleNo === "XFW19X32221L",
    });
    expect(bySearch.map((r) => r.id)).toEqual(["row-3"]);

    const byImage = filterOperatingDecisionSourceRows(sampleRows, {
      filters: {
        registrationBatch: { mode: "contains", value: "", values: ["2026-12-01"] },
      },
      sort: null,
      columns: sampleColumns,
      readableCell: () => true,
      imageSearchRowId: "row-2",
    });
    expect(byImage.map((r) => r.id)).toEqual(["row-2"]);
  });
});
