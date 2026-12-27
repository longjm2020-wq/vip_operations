import type { SelectionField } from "./selection-layout.js";

/** Keep workbook validation, upload hints and API batch limits in sync. */
export const selectionImportLimits = {
  maxFileBytes: 200 * 1024 * 1024,
  maxRows: 5000,
  maxColumns: 500,
  requestBodyBytes: 200 * 1024 * 1024,
} as const;

/** Workbook labels are stable input names, never client-selected storage keys. */
export type SelectionImportTemplateField = {
  label: string;
  type: NonNullable<SelectionField["type"]>;
  builtinKey?: string;
  readonly?: true;
};

export const selectionImportTemplateFields: readonly SelectionImportTemplateField[] = [
  { label: "创建时间", type: "createdTime", builtinKey: "createdAt" },
  { label: "图片", type: "image", builtinKey: "images" },
  { label: "序缇款号", type: "text", builtinKey: "xutiStyleNo" },
  { label: "三级类目", type: "text" },
  { label: "供应商款号", type: "text", builtinKey: "supplierStyleNo" },
  { label: "供应商编码", type: "text", builtinKey: "supplierCode" },
  { label: "供应商颜色", type: "text", builtinKey: "color" },
  { label: "标准颜色", type: "text" },
  { label: "尺码范围", type: "text", builtinKey: "sizeRange" },
  { label: "成分", type: "text", builtinKey: "material" },
  { label: "洗唛/吊牌图", type: "image", builtinKey: "labelImages" },
  { label: "安全类别", type: "text" },
  { label: "执行标准", type: "text" },
  { label: "洗涤标志核对", type: "text" },
  { label: "面料材质核对", type: "text" },
  { label: "是否豁免二次车缝", type: "text" },
  { label: "衣服整改措施", type: "text" },
  { label: "供货价（不含税）", type: "currency", builtinKey: "supplyPriceExclTax" },
  { label: "唯品价", type: "currency", builtinKey: "vipPrice" },
  { label: "直播价", type: "currency", builtinKey: "livePrice" },
  { label: "吊牌价", type: "currency", builtinKey: "tagPrice" },
  { label: "长标题", type: "text" },
  { label: "短标题", type: "text" },
  { label: "尺码表", type: "text" },
];

const templateByLabel = new Map(selectionImportTemplateFields.map(field => [field.label, field]));
const aliases = new Map([
  ["颜色", "供应商颜色"],
  ["材质", "成分"],
  ["材质成分", "成分"],
  ["供货价(不含税)", "供货价（不含税）"],
]);
const legacyBatch: SelectionImportTemplateField = { label: "登记批次", type: "date", builtinKey: "registrationBatch" };

/** Legacy batch dates stay separate from explicitly imported creation timestamps. */
export function selectionImportHeader(header: string): SelectionImportTemplateField | undefined {
  const label = header.trim();
  return label === legacyBatch.label ? legacyBatch : templateByLabel.get(aliases.get(label) || label);
}

/** System-generated / computed field types cannot be imported or added to the template. */
export const selectionImportReadonlyFieldTypes = new Set<string>([
  "creator",
  "modifier",
  "modifiedTime",
  "autonumber",
  "vipTagPriceLimit",
]);

/** Default ordered labels shipped in the Excel import template. */
export const defaultSelectionImportTemplateLabels: readonly string[] = selectionImportTemplateFields.map(field => field.label);

const templateByBuiltinKey = new Map(
  selectionImportTemplateFields
    .filter((field): field is SelectionImportTemplateField & { builtinKey: string } => !!field.builtinKey)
    .map(field => [field.builtinKey, field]),
);

/** Map a table column key to the corresponding import template built-in key. */
export function selectionImportTemplateFieldBuiltinKey(columnKey: string): string | undefined {
  const mapped = columnKey === "registrationBatch" ? "createdAt" : columnKey;
  return templateByBuiltinKey.has(mapped) ? mapped : undefined;
}

/** Canonical deduplication identity shared by template config and workbook parsing. */
export function selectionImportTemplateIdentity(header: string): string {
  const label = header.trim();
  const known = selectionImportHeader(label);
  return known?.builtinKey ? `builtin:${known.builtinKey}` : `label:${known?.label || label}`;
}

/** Whether the configured list matches the standard 24-column default template. */
export function isDefaultSelectionImportTemplateLabels(labels: readonly string[] | null | undefined): boolean {
  if (!labels?.length) return true;
  if (labels.length !== defaultSelectionImportTemplateLabels.length) return false;
  return labels.every((label, index) => label === defaultSelectionImportTemplateLabels[index]);
}

/** Clean, deduplicate (with alias normalization), ensure style number exists, and cap column count. */
export function normalizeSelectionImportTemplateLabels(labels: readonly string[] | null | undefined): string[] {
  if (!labels?.length) return [...defaultSelectionImportTemplateLabels];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of labels) {
    const trimmed = String(raw || "").trim();
    if (!trimmed || trimmed.length > 40) continue;
    const identity = selectionImportTemplateIdentity(trimmed);
    if (seen.has(identity)) continue;
    seen.add(identity);
    result.push(trimmed);
    if (result.length >= selectionImportLimits.maxColumns) break;
  }
  if (!seen.has("builtin:xutiStyleNo")) {
    if (result.length >= selectionImportLimits.maxColumns) result.pop();
    result.unshift("序缇款号");
  }
  return result;
}

/** Resolve normalized labels into typed template column definitions. */
export function resolveSelectionImportTemplateFields(labels?: readonly string[] | null): SelectionImportTemplateField[] {
  return normalizeSelectionImportTemplateLabels(labels).map(label => {
    const known = selectionImportHeader(label);
    return known ? { ...known, label } : { label, type: "text" };
  });
}
