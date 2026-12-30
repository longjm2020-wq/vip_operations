import type { OfficeClipboardPayload } from "./selection-office-clipboard.js";
import { loadExcelJS } from "./exceljs-loader.js";

/** 导出带图表格时的图片最大显示框（较剪贴板预览放大一倍，兼顾清晰度与单元格排版）。 */
const WORKBOOK_IMAGE_MAX_WIDTH = 220;
const WORKBOOK_IMAGE_MAX_HEIGHT = 188;
const WORKBOOK_IMAGE_ROW_HEIGHT = 156;
const WORKBOOK_IMAGE_COL_WIDTH = 34;

/** 计算单张图片在导出表格中的显示像素尺寸（按 2 倍目标框等比缩放）。 */
function workbookImageExt(picture: { width: number; height: number; naturalWidth?: number; naturalHeight?: number }) {
  if (picture.naturalWidth && picture.naturalHeight) {
    const scale = Math.min(1, WORKBOOK_IMAGE_MAX_WIDTH / picture.naturalWidth, WORKBOOK_IMAGE_MAX_HEIGHT / picture.naturalHeight);
    return {
      width: Math.max(1, Math.round(picture.naturalWidth * scale)),
      height: Math.max(1, Math.round(picture.naturalHeight * scale)),
    };
  }
  const scale = Math.min(2, WORKBOOK_IMAGE_MAX_WIDTH / Math.max(1, picture.width), WORKBOOK_IMAGE_MAX_HEIGHT / Math.max(1, picture.height));
  return {
    width: Math.max(1, Math.round(picture.width * scale)),
    height: Math.max(1, Math.round(picture.height * scale)),
  };
}

export async function officeClipboardWorkbook(payload: OfficeClipboardPayload, headers: readonly string[]) {
  if (headers.length !== (payload.cells[0]?.length || 0)) throw Error("表头与选区列数不一致，请重新选择后下载");
  const ExcelJS = await loadExcelJS();
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet("表格选区");
  const columnCount = payload.cells[0]?.length || 0;
  const imageColumns = new Set<number>();
  for (const rowCells of payload.cells) {
    for (let columnIndex = 0; columnIndex < rowCells.length; columnIndex++) {
      if (rowCells[columnIndex]?.image) imageColumns.add(columnIndex);
    }
  }
  sheet.columns = Array.from({ length: columnCount }, (_, index) => ({
    width: imageColumns.has(index) ? WORKBOOK_IMAGE_COL_WIDTH : 22,
  }));
  const header = sheet.addRow([...headers]);
  header.height = Math.max(24, ...headers.map(label => Math.min(10, label.split(/\r\n?|\n/).length) * 15));
  header.eachCell({ includeEmpty: true }, cell => {
    cell.numFmt = "@";
    cell.font = { bold: true };
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFF3F4F6" } };
    cell.alignment = { vertical: "middle", wrapText: true };
  });
  const skippedKeys = new Set((payload.skipped ?? []).map(item => `${item.rowId}::${item.columnKey}`));
  for (let rowIndex = 0; rowIndex < payload.cells.length; rowIndex++) {
    const cells = payload.cells[rowIndex];
    const row = sheet.addRow(cells.map(cell => cell.image ? "" : cell.text));
    const hasEmbeddedImage = cells.some(cell => Boolean(cell.image && payload.images.get(`${cell.image.rowId}::${cell.image.columnKey}`)?.jpeg));
    row.height = Math.min(240, Math.max(hasEmbeddedImage ? WORKBOOK_IMAGE_ROW_HEIGHT : 24,
      ...cells.map(cell => Math.min(10, (cell.image ? "" : cell.text).split(/\r\n?|\n/).length) * 15)));
    row.eachCell({ includeEmpty: true }, cell => {
      cell.numFmt = "@";
      cell.alignment = { vertical: "middle", wrapText: true };
    });
    for (let columnIndex = 0; columnIndex < cells.length; columnIndex++) {
      const cell = cells[columnIndex];
      if (!cell.image) continue;
      const key = `${cell.image.rowId}::${cell.image.columnKey}`;
      const picture = payload.images.get(key);
      if (!picture?.jpeg) {
        if (skippedKeys.has(key)) continue;
        throw Error("图片资料不完整，请重新准备后下载");
      }
      const bytes = new Uint8Array(await picture.jpeg.arrayBuffer());
      let binary = "";
      for (let offset = 0; offset < bytes.length; offset += 8192)
        binary += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
      const imageId = workbook.addImage({ base64: btoa(binary), extension: "jpeg" });
      sheet.addImage(imageId, { tl: { col: columnIndex + .04, row: row.number - 1 + .04 },
        ext: workbookImageExt(picture), editAs: "oneCell" });
    }
  }
  const bytes = await workbook.xlsx.writeBuffer();
  return new Blob([new Uint8Array(bytes)], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
}
