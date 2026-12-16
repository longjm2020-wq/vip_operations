import type {
  SelectionFilter,
  SelectionView,
} from "../../../packages/contracts/src/selection-view.js";
import {
  activeSelectionFilterKeys,
  matchesSelectionFilters,
  selectionFilterOptions,
  sortSelectionRows,
  type SelectionFilters,
} from "./selection-filters.js";

export type DecisionFilterColumn = {
  key: string;
  label: string;
  type?: string;
  fallbackType?: string;
  custom?: boolean;
};

type Row = Record<string, any>;

const IMAGE_COLUMN_KEYS = new Set(["images", "labelImages"]);

/** 常用商品档案字段置顶优先级（优先按 key 匹配，其次按字段名称匹配）。 */
const QUICK_KEY_PRIORITY = [
  "registrationBatch",
  "xutiStyleNo",
  "supplierCode",
  "supplierStyleNo",
  "color",
  "sizeRange",
];

const QUICK_LABEL_PRIORITY = [
  "创建时间",
  "序缇款号",
  "三级类目",
  "供应商名称",
  "供应商编码",
  "供应商款号",
  "标准颜色",
  "供应商颜色",
  "颜色",
];

const FILTER_MODE_LABELS: Record<string, string> = {
  contains: "包含",
  notContains: "不包含",
  equals: "等于",
  notEquals: "不等于",
  starts: "开头是",
  ends: "结尾是",
  gt: "大于",
  gte: "≥",
  lt: "小于",
  lte: "≤",
  between: "介于",
  empty: "为空",
  filled: "不为空",
};

/** 过滤出经营决策独立筛选可用的商品档案字段，并拆分为常用快捷列与其余更多列。 */
export function pickDecisionFilterColumns(
  columns: readonly DecisionFilterColumn[],
  activeKeys: ReadonlySet<string> = new Set(),
  maxQuick = 6,
): {
  filterableColumns: DecisionFilterColumn[];
  quickColumns: DecisionFilterColumn[];
  moreColumns: DecisionFilterColumn[];
} {
  const filterableColumns = columns.filter(
    (col) =>
      !IMAGE_COLUMN_KEYS.has(col.key) &&
      col.type !== "image" &&
      col.fallbackType !== "image",
  );
  const score = (col: DecisionFilterColumn) => {
    const labelRank = QUICK_LABEL_PRIORITY.indexOf(col.label.trim());
    if (labelRank >= 0) return labelRank;
    const keyRank = QUICK_KEY_PRIORITY.indexOf(col.key);
    if (keyRank >= 0) return QUICK_LABEL_PRIORITY.length + keyRank;
    return 999;
  };
  const quickCandidates = [...filterableColumns]
    .filter((col) => score(col) < 999)
    .sort((a, b) => score(a) - score(b))
    .slice(0, maxQuick);
  const quickKeySet = new Set(quickCandidates.map((col) => col.key));
  for (const col of filterableColumns) {
    if (activeKeys.has(col.key)) quickKeySet.add(col.key);
  }
  const quickColumns = [
    ...quickCandidates,
    ...filterableColumns.filter(
      (col) => quickKeySet.has(col.key) && !quickCandidates.some((q) => q.key === col.key),
    ),
  ];
  const moreColumns = filterableColumns.filter((col) => !quickKeySet.has(col.key));
  return { filterableColumns, quickColumns, moreColumns };
}

/** 将某列当前生效的筛选条件格式化为紧凑胶囊摘要，便于一眼查看已选条件。 */
export function formatDecisionFilterSummary(
  filter: SelectionFilter | undefined,
  columnKey: string,
  rows: readonly Row[],
): string {
  if (!filter) return "";
  const parts: string[] = [];
  if (filter.values !== undefined) {
    if (filter.values.length === 0) {
      parts.push("未选任何项");
    } else {
      const options = selectionFilterOptions([...rows], columnKey);
      const labelMap = new Map(
        options.map((opt) => [opt.value, (opt.label ?? opt.value) || "(空白)"]),
      );
      const firstLabel =
        labelMap.get(filter.values[0]) ?? (filter.values[0] || "(空白)");
      const clipped =
        firstLabel.length > 12 ? `${firstLabel.slice(0, 12)}…` : firstLabel;
      parts.push(
        filter.values.length > 1
          ? `${clipped} 等${filter.values.length}项`
          : clipped,
      );
    }
  }
  if (filter.mode === "empty" || filter.mode === "filled") {
    parts.push(FILTER_MODE_LABELS[filter.mode]);
  } else if (filter.value?.trim()) {
    const val = filter.value.trim();
    if (filter.mode === "between" && filter.end?.trim()) {
      parts.push(`${val} ~ ${filter.end.trim()}`);
    } else {
      parts.push(`${FILTER_MODE_LABELS[filter.mode] ?? "包含"} ${val}`);
    }
  }
  if (filter.colors?.length) {
    parts.push(`颜色(${filter.colors.length})`);
  }
  return parts.join(" · ");
}

/** 计算经营决策页面独立的商品档案数据源，彻底解耦商品档案主表列筛选。 */
export function filterOperatingDecisionSourceRows<T extends Row>(
  fieldViewRows: readonly T[],
  options: {
    filters: SelectionFilters;
    sort: SelectionView["sort"];
    columns: readonly DecisionFilterColumn[];
    readableCell: (row: T, key: string) => boolean;
    imageSearchRowId?: string | null;
    searchTerms?: readonly string[];
    matchesSearch?: (row: T) => boolean;
  },
): T[] {
  const {
    filters,
    sort,
    columns,
    readableCell,
    imageSearchRowId = null,
    searchTerms = [],
    matchesSearch,
  } = options;
  const activeFilterKeys = [...activeSelectionFilterKeys([...fieldViewRows], filters)];
  const matched = fieldViewRows.filter((row) => {
    if (!row.id || !String(row.xutiStyleNo || "").trim()) return false;
    if (!readableCell(row, "xutiStyleNo")) return false;
    if (imageSearchRowId !== null) {
      return String(row.id) === imageSearchRowId && readableCell(row, "images");
    }
    if (searchTerms.length && matchesSearch) {
      return matchesSearch(row);
    }
    if (!activeFilterKeys.length) return true;
    return (
      activeFilterKeys.every((key) => readableCell(row, key)) &&
      matchesSelectionFilters(row, filters)
    );
  });
  return sortSelectionRows(matched, sort, columns) as T[];
}
