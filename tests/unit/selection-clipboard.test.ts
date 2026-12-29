import { describe, expect, it } from "vitest";
import { parseSelectionClipboard, planSelectionPaste } from "../../apps/web/src/selection-clipboard.js";

describe("selection clipboard", () => {
  it("splits external spreadsheet cells into rows and columns", () => {
    expect(parseSelectionClipboard("A001\r\nA002\r\nA003\r\n")).toEqual([["A001"], ["A002"], ["A003"]]);
    expect(parseSelectionClipboard("A001\t红\nA002\t蓝")).toEqual([["A001", "红"], ["A002", "蓝"]]);
  });

  it("keeps tabs and newlines inside quoted cells", () => {
    expect(parseSelectionClipboard('"A\n001"\t"有""引号"')).toEqual([["A\n001", '有"引号']]);
  });

  it("fills a copied single row across multiple selected rows (same width)", () => {
    const plan = planSelectionPaste({
      matrix: [["规范", "规范", "否", "缝领标/查二次车缝"]],
      anchorRowIndex: 1,
      anchorColIndex: 0,
      selectedPositions: [1, 2, 3].flatMap((rowIndex) => [0, 1, 2, 3].map((colIndex) => ({ rowIndex, colIndex }))),
      totalRowCount: 5,
      totalColCount: 6,
    });
    expect(plan.appendRowCount).toBe(0);
    expect(plan.cells).toHaveLength(12);
    expect(plan.cells).toEqual([
      { rowIndex: 1, colIndex: 0, value: "规范" },
      { rowIndex: 1, colIndex: 1, value: "规范" },
      { rowIndex: 1, colIndex: 2, value: "否" },
      { rowIndex: 1, colIndex: 3, value: "缝领标/查二次车缝" },
      { rowIndex: 2, colIndex: 0, value: "规范" },
      { rowIndex: 2, colIndex: 1, value: "规范" },
      { rowIndex: 2, colIndex: 2, value: "否" },
      { rowIndex: 2, colIndex: 3, value: "缝领标/查二次车缝" },
      { rowIndex: 3, colIndex: 0, value: "规范" },
      { rowIndex: 3, colIndex: 1, value: "规范" },
      { rowIndex: 3, colIndex: 2, value: "否" },
      { rowIndex: 3, colIndex: 3, value: "缝领标/查二次车缝" },
    ]);
  });

  it("expands a copied single row horizontally when pasting onto multiple rows of one column", () => {
    const plan = planSelectionPaste({
      matrix: [["规范", "规范", "否", "查二次车缝"]],
      anchorRowIndex: 1,
      anchorColIndex: 2,
      selectedPositions: [{ rowIndex: 1, colIndex: 2 }, { rowIndex: 2, colIndex: 2 }, { rowIndex: 3, colIndex: 2 }],
      totalRowCount: 5,
      totalColCount: 6,
    });
    expect(plan.appendRowCount).toBe(0);
    expect(plan.cells).toEqual([
      { rowIndex: 1, colIndex: 2, value: "规范" },
      { rowIndex: 1, colIndex: 3, value: "规范" },
      { rowIndex: 1, colIndex: 4, value: "否" },
      { rowIndex: 1, colIndex: 5, value: "查二次车缝" },
      { rowIndex: 2, colIndex: 2, value: "规范" },
      { rowIndex: 2, colIndex: 3, value: "规范" },
      { rowIndex: 2, colIndex: 4, value: "否" },
      { rowIndex: 2, colIndex: 5, value: "查二次车缝" },
      { rowIndex: 3, colIndex: 2, value: "规范" },
      { rowIndex: 3, colIndex: 3, value: "规范" },
      { rowIndex: 3, colIndex: 4, value: "否" },
      { rowIndex: 3, colIndex: 5, value: "查二次车缝" },
    ]);
  });

  it("tiles a copied single row across an integer multiple of columns", () => {
    const plan = planSelectionPaste({
      matrix: [["A", "B"]],
      anchorRowIndex: 0,
      anchorColIndex: 0,
      selectedPositions: [0, 1].flatMap((rowIndex) => [0, 1, 2, 3].map((colIndex) => ({ rowIndex, colIndex }))),
      totalRowCount: 3,
      totalColCount: 5,
    });
    expect(plan.appendRowCount).toBe(0);
    expect(plan.cells).toEqual([
      { rowIndex: 0, colIndex: 0, value: "A" },
      { rowIndex: 0, colIndex: 1, value: "B" },
      { rowIndex: 0, colIndex: 2, value: "A" },
      { rowIndex: 0, colIndex: 3, value: "B" },
      { rowIndex: 1, colIndex: 0, value: "A" },
      { rowIndex: 1, colIndex: 1, value: "B" },
      { rowIndex: 1, colIndex: 2, value: "A" },
      { rowIndex: 1, colIndex: 3, value: "B" },
    ]);
  });

  it("aligns reverse-dragged multi-cell selection from top-left", () => {
    const positions = [3, 2, 1].flatMap((rowIndex) => [4, 3, 2, 1].map((colIndex) => ({ rowIndex, colIndex })));
    const plan = planSelectionPaste({
      matrix: [["V1", "V2", "V3", "V4"]],
      anchorRowIndex: 3,
      anchorColIndex: 4,
      selectedPositions: positions,
      totalRowCount: 5,
      totalColCount: 6,
    });
    expect(plan.appendRowCount).toBe(0);
    expect(plan.cells[0]).toEqual({ rowIndex: 1, colIndex: 1, value: "V1" });
    expect(plan.cells.at(-1)).toEqual({ rowIndex: 3, colIndex: 4, value: "V4" });
  });

  it("expands from leftmost column and clips at totalColCount for non-multiple column counts", () => {
    const plan = planSelectionPaste({
      matrix: [["A", "B", "C", "D"]],
      anchorRowIndex: 0,
      anchorColIndex: 2,
      selectedPositions: [0, 1].flatMap((rowIndex) => [2, 3, 4].map((colIndex) => ({ rowIndex, colIndex }))),
      totalRowCount: 3,
      totalColCount: 5,
    });
    expect(plan.appendRowCount).toBe(0);
    expect(plan.cells).toEqual([
      { rowIndex: 0, colIndex: 2, value: "A" },
      { rowIndex: 0, colIndex: 3, value: "B" },
      { rowIndex: 0, colIndex: 4, value: "C" },
      { rowIndex: 1, colIndex: 2, value: "A" },
      { rowIndex: 1, colIndex: 3, value: "B" },
      { rowIndex: 1, colIndex: 4, value: "C" },
    ]);
  });

  it("cycles a multi-row matrix across an integer multiple selection", () => {
    const plan = planSelectionPaste({
      matrix: [["A", "1"], ["B", "2"]],
      anchorRowIndex: 0,
      anchorColIndex: 0,
      selectedPositions: [0, 1, 2, 3].flatMap((rowIndex) => [0, 1].map((colIndex) => ({ rowIndex, colIndex }))),
      totalRowCount: 4,
      totalColCount: 3,
    });
    expect(plan.appendRowCount).toBe(0);
    expect(plan.cells).toEqual([
      { rowIndex: 0, colIndex: 0, value: "A" },
      { rowIndex: 0, colIndex: 1, value: "1" },
      { rowIndex: 1, colIndex: 0, value: "B" },
      { rowIndex: 1, colIndex: 1, value: "2" },
      { rowIndex: 2, colIndex: 0, value: "A" },
      { rowIndex: 2, colIndex: 1, value: "1" },
      { rowIndex: 3, colIndex: 0, value: "B" },
      { rowIndex: 3, colIndex: 1, value: "2" },
    ]);
  });

  it("tiles a single-column multiline copy across multiple selected columns", () => {
    const plan = planSelectionPaste({
      matrix: [["X"], ["Y"]],
      anchorRowIndex: 0,
      anchorColIndex: 0,
      selectedPositions: [0, 1].flatMap((rowIndex) => [0, 1, 2].map((colIndex) => ({ rowIndex, colIndex }))),
      totalRowCount: 3,
      totalColCount: 4,
    });
    expect(plan.appendRowCount).toBe(0);
    expect(plan.cells).toEqual([
      { rowIndex: 0, colIndex: 0, value: "X" },
      { rowIndex: 0, colIndex: 1, value: "X" },
      { rowIndex: 0, colIndex: 2, value: "X" },
      { rowIndex: 1, colIndex: 0, value: "Y" },
      { rowIndex: 1, colIndex: 1, value: "Y" },
      { rowIndex: 1, colIndex: 2, value: "Y" },
    ]);
  });

  it("broadcasts a single cell value into all selected cells", () => {
    const plan = planSelectionPaste({
      matrix: [["规范"]],
      anchorRowIndex: 0,
      anchorColIndex: 0,
      selectedPositions: [{ rowIndex: 0, colIndex: 0 }, { rowIndex: 1, colIndex: 2 }],
      totalRowCount: 3,
      totalColCount: 4,
    });
    expect(plan.appendRowCount).toBe(0);
    expect(plan.cells).toEqual([
      { rowIndex: 0, colIndex: 0, value: "规范" },
      { rowIndex: 1, colIndex: 2, value: "规范" },
    ]);
  });

  it("reports appendRowCount when pasting from a single anchor past the last row", () => {
    const plan = planSelectionPaste({
      matrix: [["R1"], ["R2"], ["R3"]],
      anchorRowIndex: 1,
      anchorColIndex: 0,
      selectedPositions: [],
      totalRowCount: 2,
      totalColCount: 3,
    });
    expect(plan.appendRowCount).toBe(2);
    expect(plan.cells).toEqual([
      { rowIndex: 1, colIndex: 0, value: "R1" },
      { rowIndex: 2, colIndex: 0, value: "R2" },
      { rowIndex: 3, colIndex: 0, value: "R3" },
    ]);
  });
});
