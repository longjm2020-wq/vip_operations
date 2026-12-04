import {
  MAX_SHEET_ROWS,
  SheetColumn,
  SheetRow,
  displayCell,
  parseDelimited,
} from "./sheet-data.js";
import { loadExcelJS } from "./exceljs-loader.js";
const normalizeHeader = (value: string) => value.trim().replace(/\s+/g, "")
  .replaceAll("（", "(").replaceAll("）", ")").toUpperCase();
function cachedImageLink(result: unknown): string | null {
  if (typeof result !== "string") return null;
  const link = result.trim();
  if (link.length > 2048 || !/^https?:\/\//i.test(link)) return null;
  try {
    const url = new URL(link);
    return ["http:", "https:"].includes(url.protocol) && !!url.hostname ? link : null;
  } catch {
    return null;
  }
}
export type EmbeddedImage = { type: string; bytes: Uint8Array };

/** 对简单标量单元格直接转换文本，避免高频触发 ExcelJS 的 cell.text getter 开销 */
function fastCellText(cell: { text: string }, value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number") return String(value);
  if (typeof value === "boolean") return value ? "true" : "false";
  return cell.text;
}

export async function readWorkbook(
  file: File,
  options: {
    formattedCells?: boolean;
    dateTimeColumns?: string[];
    /** Read only saved HTTP(S) image links; never evaluate workbook formulas. */
    cachedImageFormulaColumns?: readonly string[];
    /** Long platform identifiers must remain text in the source workbook. */
    textOnlyColumns?: readonly string[];
    /** Pictures floating over these columns are returned per data row. */
    embeddedImageColumns?: readonly string[];
    maxFileSizeMB?: number;
    maxRows?: number;
  } = {},
) {
  const maxFileSizeMB = options.maxFileSizeMB ?? 5,
    maxRows = options.maxRows ?? MAX_SHEET_ROWS;
  if (file.size > maxFileSizeMB * 1024 * 1024)
    throw Error(`文件不能超过 ${maxFileSizeMB}MB，请拆分后导入`);
  if (/\.csv$/i.test(file.name))
    return [
      {
        name: file.name,
        rows: parseDelimited(await file.text(), ",", maxRows),
        images: {} as Record<number, EmbeddedImage>,
      },
    ];
  if (!/\.xlsx$/i.test(file.name))
    throw Error("支持 .xlsx 和 UTF-8 CSV；旧版 .xls 请另存为 .xlsx");
  const { Workbook } = await loadExcelJS();
  const book = new Workbook();
  await book.xlsx.load(await file.arrayBuffer());
  const allowedImageHeaders = new Set(options.cachedImageFormulaColumns?.map(normalizeHeader));
  const textOnlyHeaders = new Set(options.textOnlyColumns?.map(normalizeHeader));
  const embeddedHeaders = new Set(options.embeddedImageColumns?.map(normalizeHeader));
  return book.worksheets
    .map((sheet) => {
      // ExcelJS derives columnCount by scanning rows; compute it once for large sheets.
      const columnCount = sheet.columnCount;
      if (sheet.rowCount > maxRows + 1 || columnCount > 100)
        throw Error(`表格超过 ${maxRows} 行或 100 列，请拆分并清除多余格式`);
      // 预先读取首行表头并缓存列级标志，避免在百万级单元格循环内重复读取表头
      const headerRow = sheet.getRow(1);
      const headerTexts: string[] = new Array(columnCount + 1);
      const normalizedHeaders: string[] = new Array(columnCount + 1);
      const textOnlyColFlags: boolean[] = new Array(columnCount + 1);
      const dateTimeColFlags: boolean[] = new Array(columnCount + 1);
      const dateTimeHeaders = options.dateTimeColumns?.length
        ? new Set(options.dateTimeColumns)
        : null;
      const imageFormulaColumns = new Set<number>();
      for (let c = 1; c <= columnCount; c++) {
        const headerText = headerRow.getCell(c).text.trim();
        const normalized = normalizeHeader(headerText);
        headerTexts[c] = headerText;
        normalizedHeaders[c] = normalized;
        textOnlyColFlags[c] = textOnlyHeaders.has(normalized);
        dateTimeColFlags[c] = dateTimeHeaders ? dateTimeHeaders.has(headerText) : false;
        if (allowedImageHeaders.has(normalized)) imageFormulaColumns.add(c);
      }
      const rows: string[][] = [];
      sheet.eachRow({ includeEmpty: true }, (row) => {
        const values: string[] = new Array(columnCount);
        const isDataRow = row.number > 1;
        for (let c = 1; c <= columnCount; c++) {
          const cell = row.getCell(c),
            value = cell.value;
          if (isDataRow && typeof value === "number" && textOnlyColFlags[c]) {
            throw Error(`工作表「${sheet.name}」${cell.address} 的编号被存成数字，请重新从平台导出并保留文本格式，避免长编号或前导零丢失`);
          }
          if (
            value &&
            typeof value === "object" &&
            ("formula" in value || "sharedFormula" in value)
          ) {
            if (imageFormulaColumns.has(c)) {
              // ExcelJS exposes the stored result without calculating or opening
              // external workbooks. Do not coerce errors, numbers or empty caches.
              const link = cachedImageLink(value.result);
              if (link !== null) {
                values[c - 1] = link;
                continue;
              }
              throw Error(`工作表「${sheet.name}」${cell.address} 的图片公式没有有效的 http/https 链接缓存，请将图片列粘贴为值或直接填写图片链接后导入`);
            }
            throw Error(
              `工作表「${sheet.name}」${cell.address} 含公式，请粘贴为值后导入`,
            );
          }
          // Excel may store codes as numbers with a zero-padding display format.
          if (options.formattedCells && value instanceof Date) {
            values[c - 1] = value
              .toISOString()
              .slice(0, dateTimeColFlags[c] ? 19 : 10)
              .replace("T", " ");
          } else if (
            options.formattedCells &&
            typeof value === "number" &&
            /%/.test(cell.numFmt || "")
          ) {
            values[c - 1] = Number((value * 100).toPrecision(12)) + "%";
          } else if (
            typeof value === "number" &&
            /^0+$/.test(cell.numFmt || "")
          ) {
            values[c - 1] = String(value).padStart(cell.numFmt.length, "0");
          } else {
            values[c - 1] = fastCellText(cell, value);
          }
        }
        rows.push(values);
      });
      // Floating pictures anchored in an image column belong to that row. The
      // first picture per row wins; rows index matches `rows` (header is 0).
      const images: Record<number, EmbeddedImage> = {};
      if (embeddedHeaders.size) {
        const columns = new Set(Array.from({ length: columnCount }, (_, index) => index)
          .filter((index) => embeddedHeaders.has(normalizeHeader(sheet.getRow(1).getCell(index + 1).text))));
        for (const image of sheet.getImages()) {
          const row = Math.floor(image.range.tl.nativeRow ?? image.range.tl.row), col = Math.floor(image.range.tl.nativeCol ?? image.range.tl.col);
          if (row < 1 || !columns.has(col) || images[row]) continue;
          const media = book.getImage(Number(image.imageId)) as { buffer?: ArrayBuffer | Uint8Array; base64?: string; extension?: string };
          const type = ({ png: "image/png", jpeg: "image/jpeg", jpg: "image/jpeg", webp: "image/webp", gif: "image/gif" } as Record<string, string>)[String(media.extension).toLowerCase()];
          const bytes = media.buffer ? new Uint8Array(media.buffer as ArrayBuffer) : undefined;
          if (!type || (!bytes && !media.base64)) continue;
          images[row] = { type, bytes: bytes ?? Uint8Array.from(atob(media.base64!.replace(/^data:[^,]*,/, "")), (c) => c.charCodeAt(0)) };
        }
      }
      while (rows.length && rows.at(-1)!.every((v) => !v) && !images[rows.length - 1]) rows.pop();
      return { name: sheet.name, rows, images };
    })
    .filter((s) => s.rows.length);
}
export async function downloadWorkbook(
  name: string,
  columns: SheetColumn[],
  rows: SheetRow[] = [],
  instructions?: string[],
) {
  const { Workbook } = await loadExcelJS();
  const book = new Workbook(),
    sheet = book.addWorksheet("数据");
  sheet.columns = columns.map((c) => ({
    header: c.label,
    key: c.key,
    width: 24,
    style: { numFmt: "@" },
  }));
  for (const row of rows)
    sheet.addRow(
      Object.fromEntries(
        columns.map((c) => [c.key, displayCell(row[c.key], c)]),
      ),
    );
  sheet.getRow(1).font = { bold: true, color: { argb: "FFFFFFFF" } };
  sheet.getRow(1).fill = {
    type: "pattern",
    pattern: "solid",
    fgColor: { argb: "FF28685F" },
  };
  sheet.views = [{ state: "frozen", ySplit: 1 }];
  const notes = book.addWorksheet("填写说明");
  notes.addRows([
    ...(
      instructions || [
        "首行是列名；每批最多500行；编码和条码请使用文本格式；公式请转为值。",
        "导入只进入待保存表格，不会自动修改线上数据。",
      ]
    ).map((line) => [line]),
    ...columns.map((c) => [
      c.label,
      c.required ? "必填" : "选填",
      c.options
        ? c.options
            .map((o) => o.label)
            .join("；")
            .slice(0, 30000)
        : c.type || "文本",
    ]),
  ]);
  const buffer = await book.xlsx.writeBuffer();
  const url = URL.createObjectURL(
    new Blob([buffer as BlobPart], {
      type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    }),
  );
  const link = document.createElement("a");
  link.href = url;
  link.download = name + ".xlsx";
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
