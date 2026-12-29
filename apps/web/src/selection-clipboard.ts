/** Parse tab-separated clipboard text, including Excel's quoted cells. */
export function parseSelectionClipboard(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let index = 0; index < text.length; index++) {
    const char = text[index];
    if (char === '"' && (quoted || cell === "")) {
      if (quoted && text[index + 1] === '"') { cell += '"'; index++; }
      else quoted = !quoted;
    } else if (char === "\t" && !quoted) {
      row.push(cell); cell = "";
    } else if ((char === "\n" || char === "\r") && !quoted) {
      if (char === "\r" && text[index + 1] === "\n") index++;
      row.push(cell); rows.push(row); row = []; cell = "";
    } else cell += char;
  }
  row.push(cell); rows.push(row);
  if (rows.length > 1 && rows.at(-1)?.length === 1 && rows.at(-1)?.[0] === "") rows.pop();
  return rows;
}

export type SelectionPastePosition = { rowIndex: number; colIndex: number };
export type SelectionPasteCell = { rowIndex: number; colIndex: number; value: string };
export type SelectionPastePlan = { cells: SelectionPasteCell[]; appendRowCount: number };

/**
 * 规划表格剪贴板矩阵粘贴目标，支持单格广播、单行多列向多行填充、多行整倍循环及反向框选左上角对齐。
 */
export function planSelectionPaste(options: {
  matrix: string[][];
  anchorRowIndex: number;
  anchorColIndex: number;
  selectedPositions: SelectionPastePosition[];
  totalRowCount: number;
  totalColCount: number;
}): SelectionPastePlan {
  const { matrix, anchorRowIndex, anchorColIndex, selectedPositions, totalRowCount, totalColCount } = options;
  const srcRows = matrix.length;
  const srcCols = Math.max(0, ...matrix.map((row) => row.length));
  if (srcRows === 0 || srcCols === 0 || totalColCount <= 0) {
    return { cells: [], appendRowCount: 0 };
  }

  // 对选区位置按行列去重并过滤越界项
  const seen = new Set<string>();
  const uniqueSelected: SelectionPastePosition[] = [];
  for (const pos of selectedPositions) {
    if (pos.rowIndex < 0 || pos.rowIndex >= totalRowCount || pos.colIndex < 0 || pos.colIndex >= totalColCount) continue;
    const key = `${pos.rowIndex}:${pos.colIndex}`;
    if (seen.has(key)) continue;
    seen.add(key);
    uniqueSelected.push(pos);
  }

  const hasMultiSelection = uniqueSelected.length > 1;
  const cells: SelectionPasteCell[] = [];
  const pushFromOrigin = (originRow: number, originCol: number): SelectionPastePlan => {
    for (let rOffset = 0; rOffset < srcRows; rOffset++) {
      const row = matrix[rOffset];
      for (let cOffset = 0; cOffset < row.length; cOffset++) {
        const colIndex = originCol + cOffset;
        if (colIndex >= totalColCount) continue;
        cells.push({ rowIndex: originRow + rOffset, colIndex, value: row[cOffset] ?? "" });
      }
    }
    return { cells, appendRowCount: Math.max(0, originRow + srcRows - totalRowCount) };
  };

  // Case 1：单格值复制到多格选区
  if (srcRows === 1 && srcCols === 1 && hasMultiSelection) {
    const value = matrix[0][0] ?? "";
    for (const pos of uniqueSelected) cells.push({ rowIndex: pos.rowIndex, colIndex: pos.colIndex, value });
    return { cells, appendRowCount: 0 };
  }

  // Case 2：多格选区粘贴矩阵
  if (hasMultiSelection) {
    const selectedRowIndexes = [...new Set(uniqueSelected.map((pos) => pos.rowIndex))].sort((a, b) => a - b);
    const selectedColIndexes = [...new Set(uniqueSelected.map((pos) => pos.colIndex))].sort((a, b) => a - b);
    const selRows = selectedRowIndexes.length;
    const selCols = selectedColIndexes.length;
    const isRect = selRows * selCols === uniqueSelected.length;
    const minRow = selectedRowIndexes[0];
    const minCol = selectedColIndexes[0];

    // Case 2a：复制单行多列粘贴到多行（同列数/整倍列数平铺，或从选区最左列展开写入）
    if (srcRows === 1 && selRows > 1) {
      const sourceRow = matrix[0];
      if (isRect && selCols >= srcCols && selCols % srcCols === 0) {
        for (const rowIndex of selectedRowIndexes) {
          for (let colOffset = 0; colOffset < selCols; colOffset++) {
            cells.push({
              rowIndex,
              colIndex: selectedColIndexes[colOffset],
              value: sourceRow[colOffset % srcCols] ?? "",
            });
          }
        }
      } else {
        for (const rowIndex of selectedRowIndexes) {
          for (let offset = 0; offset < srcCols; offset++) {
            const colIndex = minCol + offset;
            if (colIndex >= totalColCount) continue;
            cells.push({ rowIndex, colIndex, value: sourceRow[offset] ?? "" });
          }
        }
      }
      return { cells, appendRowCount: 0 };
    }

    // Case 2b：复制多行单列粘贴到多列矩形选区
    if (srcRows > 1 && srcCols === 1 && isRect && selCols > 1) {
      if (selRows === 1) {
        for (let rOffset = 0; rOffset < srcRows; rOffset++) {
          const value = matrix[rOffset][0] ?? "";
          for (const colIndex of selectedColIndexes) {
            cells.push({ rowIndex: minRow + rOffset, colIndex, value });
          }
        }
        return { cells, appendRowCount: Math.max(0, minRow + srcRows - totalRowCount) };
      }
      if (selRows >= srcRows && selRows % srcRows === 0) {
        for (let rOffset = 0; rOffset < selRows; rOffset++) {
          const value = matrix[rOffset % srcRows][0] ?? "";
          for (const colIndex of selectedColIndexes) {
            cells.push({ rowIndex: selectedRowIndexes[rOffset], colIndex, value });
          }
        }
        return { cells, appendRowCount: 0 };
      }
      return pushFromOrigin(minRow, minCol);
    }

    // Case 2c：复制多行多列粘贴到整数倍矩形选区（循环平铺）
    if (
      srcRows > 1 &&
      srcCols > 1 &&
      isRect &&
      selRows >= srcRows &&
      selRows % srcRows === 0 &&
      selCols >= srcCols &&
      selCols % srcCols === 0
    ) {
      for (let rOffset = 0; rOffset < selRows; rOffset++) {
        const sourceRow = matrix[rOffset % srcRows];
        for (let cOffset = 0; cOffset < selCols; cOffset++) {
          cells.push({
            rowIndex: selectedRowIndexes[rOffset],
            colIndex: selectedColIndexes[cOffset],
            value: sourceRow[cOffset % srcCols] ?? "",
          });
        }
      }
      return { cells, appendRowCount: 0 };
    }

    // Case 2d：其他多格选区按左上角起点粘贴，避免反向框选导致起点错位
    return pushFromOrigin(minRow, minCol);
  }

  // Case 3：单格起点或无多格选区
  if (anchorRowIndex < 0 || anchorColIndex < 0) {
    return { cells: [], appendRowCount: 0 };
  }
  return pushFromOrigin(anchorRowIndex, anchorColIndex);
}
