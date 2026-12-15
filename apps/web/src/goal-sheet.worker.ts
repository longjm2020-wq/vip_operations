import { read, utils } from "xlsx";
import { goalSheet, type GoalSheet } from "./goal-chart";

// Only generated workbooks reach this worker. Read the displayed cell values,
// never evaluate formulas, render HTML, or follow links in a workbook.
self.onmessage = (e: MessageEvent<ArrayBuffer>) => {
  try {
    const book = read(e.data, {
      type: "array",
      sheetRows: 300,
      cellHTML: false,
      cellFormula: false,
      sheets: Array.from({ length: 12 }, (_, i) => i),
    });
    const result: GoalSheet[] = [];
    for (const name of book.SheetNames.slice(0, 12)) {
      const sheet = book.Sheets[name];
      if (!sheet?.["!ref"]) continue;
      const range = utils.decode_range(sheet["!ref"]);
      range.e.c = Math.min(39, range.e.c);
      range.e.r = Math.min(299, range.e.r);
      if (range.s.c > range.e.c || range.s.r > range.e.r) continue;
      const data = utils
        .sheet_to_json<string[]>(sheet, {
          header: 1,
          raw: false,
          blankrows: false,
          defval: "",
          range,
        })
        .map((row) => row.map((cell) => String(cell).slice(0, 100)));
      const view = goalSheet(name, data);
      if (view) result.push(view);
    }
    self.postMessage(result);
  } catch {
    self.postMessage([]);
  }
};
