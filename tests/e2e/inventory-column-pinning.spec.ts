import { expect, test, type Locator, type Page } from "@playwright/test";

const inventoryUrl = "/operations/vip/inventory";
const allHeaders = [
  "图片",
  "款号",
  "货号",
  "商品编码",
  "供应商款式编码",
  "颜色",
  "尺码",
  "在仓总库存",
  "实际库存数",
  "采购在途数",
  "调拨在途数",
  "进货仓库存",
  "虚拟库存数",
  "期间销量",
  "预估销退数",
  "渠道日销参考",
  "订单占有数",
  "销退仓库存",
  "退货率",
  "补货日均",
  "可售天数",
  "补货建议",
  "补货状态",
  "条码状态",
  "款号状态",
  "状态核验时间",
  "最后上下架时间",
  "最后上下架操作",
];

async function fixture(page: Page, longContent = false, extraRows = 0) {
  let userId = "inventory-reader-101";
  const writes: string[] = [];
  const rows = [
    {
      id: "101",
      styleNo: "PIN-STYLE-001",
      articleNo: "PIN-ARTICLE-001",
      skuCode: longContent ? "0012345678901234567890".repeat(10) : "PIN-SKU-001",
      supplierStyleCode: "SUPPLIER-001",
      colorName: longContent ? "米白色与浅粉色的超长颜色说明".repeat(20) : "米白色",
      sizeName: "M",
      mainImageUrl: null,
      physicalQty: 17,
      inTransitQty: 4,
      transferTransitQty: 2,
      incomingQty: 3,
      virtualQty: 8,
      estimatedReturns: 1,
      dailySales: 2,
      returnRate: 0.02,
      coverageDays: 8,
      replenishmentQty: 12,
    },
    {
      id: "102",
      styleNo: "PIN-STYLE-002",
      articleNo: "PIN-ARTICLE-002",
      skuCode: "PIN-SKU-002",
      supplierStyleCode: "SUPPLIER-002",
      colorName: "黑色",
      sizeName: "L",
      mainImageUrl: null,
      physicalQty: 12,
      inTransitQty: 6,
      transferTransitQty: 3,
      incomingQty: 7,
      virtualQty: 5,
      estimatedReturns: 2,
      dailySales: 1,
      returnRate: 0.01,
      coverageDays: 12,
      replenishmentQty: 5,
    },
  ];
  for (let index = 0; index < extraRows; index++) rows.push({ ...rows[1], id: String(103 + index) });
  await page.route("**/api/v1/**", async (route) => {
    const request = route.request(),
      url = new URL(request.url());
    if (!["GET", "HEAD"].includes(request.method()))
      writes.push(`${request.method()} ${url.pathname}`);
    if (url.pathname.endsWith("/auth/me")) {
      await route.fulfill({
        json: {
          data: {
            id: userId,
            username: userId,
            displayName: "库存只读验收",
            roleCodes: [],
            permissions: ["inventory.read"],
            csrfToken: "fixture",
          },
        },
      });
    } else if (url.pathname.endsWith("/inventory/summary")) {
      await route.fulfill({
        json: {
          data: rows,
          total: rows.length,
          page: 1,
          pageSize: 20,
          dimension: url.searchParams.get("dimension") ?? "sku",
          totals: {
            physicalQty: 29,
            inTransitQty: 10,
            transferTransitQty: 5,
            incomingQty: 10,
            availableQty: 29,
            reservedQty: 0,
            damagedQty: 0,
          },
        },
      });
    } else {
      await route.fulfill({ json: { data: [], total: 0 } });
    }
  });
  await page.route("**/api/v1/my-workspace/appearance", route => route.fulfill({ json: { data: { mode: "light", version: 1 } } }));
  await page.goto(inventoryUrl);
  await expect(
    page.getByRole("region", { name: "库存明细", exact: true }),
  ).toBeVisible();
  await expect(dataRows(page)).toHaveCount(rows.length);
  return {
    writes,
    setUser(id: string) {
      userId = id;
    },
  };
}

const table = (page: Page) => page.locator(".inventory-summary-table");
const dataRows = (page: Page) =>
  table(page).locator(".ant-table-tbody > tr[data-row-key]");
const headers = (page: Page) => table(page).getByRole("columnheader");
const header = (page: Page, name: string) =>
  table(page).getByRole("columnheader", { name, exact: true });
const menu = (page: Page) =>
  page.locator(".inventory-column-pinning-menu").getByRole("menu");
const menuItem = (page: Page, name: string) =>
  menu(page)
    .getByRole("menuitem")
    .filter({ hasText: new RegExp(`^${name}$`) });
const summary = (page: Page) =>
  page.getByRole("row", { name: "当前筛选库存总计", exact: true });

async function headerIndex(page: Page, name: string) {
  const labels = (await headers(page).allTextContents()).map((text) =>
    text.trim(),
  );
  const index = labels.indexOf(name);
  expect(index, `表头包含 ${name}`).toBeGreaterThanOrEqual(0);
  return index;
}

async function cells(page: Page, name: string) {
  const index = await headerIndex(page, name);
  return {
    header: header(page, name),
    body: dataRows(page).first().locator("td").nth(index),
    summary: summary(page).locator("td").nth(index),
  };
}

async function x(locator: Locator) {
  const box = await locator.boundingBox();
  expect(box).not.toBeNull();
  return box!.x;
}

async function selectedNames(page: Page) {
  return headers(page).evaluateAll((elements) =>
    elements
      .filter((element) => element.getAttribute("aria-selected") === "true")
      .map((element) => element.textContent?.trim() ?? ""),
  );
}

/** Click the first column, Ctrl/Cmd+click the rest, then pin them from the header context menu. */
async function selectPins(page: Page, names: string[]) {
  await header(page, names[0]).click();
  for (const name of names.slice(1))
    await header(page, name).click({ modifiers: ["ControlOrMeta"] });
  await header(page, names[0]).click({ button: "right" });
  await menuItem(
    page,
    names.length > 1 ? `固定所选 ${names.length} 列` : "固定此列",
  ).click();
  await expect(menu(page)).toBeHidden();
}

/** The last pinned column follows the current theme's border color. */
async function expectDivider(group: Record<string, Locator>) {
  for (const cell of Object.values(group)) {
    await expect(cell).toHaveCSS("border-right-width", "1px");
    await expect(cell).toHaveCSS("border-right-style", "solid");
    const border = await cell.evaluate(el => getComputedStyle(el).borderRightColor);
    expect(border).toBe(await group.header.evaluate(el => getComputedStyle(el).borderRightColor));
  }
}

async function fixedNames(page: Page) {
  return headers(page).evaluateAll((elements) =>
    elements
      .filter((element) => getComputedStyle(element).position === "sticky")
      .map((element) => element.textContent?.trim() ?? ""),
  );
}

test("Ctrl/⌘ 跳选非连续多列后右键固定，横滚时表头、数据和总计保持对齐", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  const state = await fixture(page);
  await expect(
    page.getByRole("button", { name: /固定多列|应用固定|取消所有固定列/ }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "导入", exact: true }),
  ).toHaveCount(0);

  // Right-clicking an unselected body cell acts on that single column.
  const stock = await cells(page, "实际库存数");
  await stock.body.click({ button: "right" });
  await expect(menuItem(page, "固定此列")).toBeVisible();
  await expect(page.getByRole("checkbox")).toHaveCount(0);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(await selectedNames(page)).toEqual(["实际库存数"]);
  await page.keyboard.press("Escape");
  await expect(menu(page)).toBeHidden();

  await header(page, "实际库存数").click();
  await header(page, "款号").click({ modifiers: ["ControlOrMeta"] });
  expect(await selectedNames(page)).toEqual(["款号", "实际库存数"]);
  await header(page, "实际库存数").click({ button: "right" });
  await expect(menuItem(page, "固定所选 2 列")).toBeVisible();
  await expect(menuItem(page, "取消所有固定列")).toHaveCount(0);
  await menuItem(page, "固定所选 2 列").click();
  await expect(menu(page)).toBeHidden();
  expect(await selectedNames(page)).toEqual([]);
  expect(await fixedNames(page)).toEqual(["款号", "实际库存数"]);
  expect(
    (await headers(page).allTextContents())
      .map((text) => text.trim())
      .slice(0, 2),
  ).toEqual(["款号", "实际库存数"]);

  const styleCells = await cells(page, "款号"),
    stockCells = await cells(page, "实际库存数");
  await expect(styleCells.body).toHaveText("PIN-STYLE-001");
  await expect(stockCells.body).toHaveText("17");
  await expect(stockCells.summary).toHaveText("29");
  await expect(summary(page)).toContainText("总计");
  await expectDivider(stockCells);
  const styleX = await x(styleCells.header),
    stockX = await x(stockCells.header);
  const moving = header(page, "商品编码"),
    movingX = await x(moving);
  const scrollBody = table(page).locator(".ant-table-body");
  await scrollBody.evaluate((element) => {
    element.scrollLeft = 450;
  });
  await expect
    .poll(() => scrollBody.evaluate((element) => element.scrollLeft))
    .toBeGreaterThan(300);
  await expect.poll(() => x(moving)).toBeLessThan(movingX - 250);

  for (const [group, originalX] of [
    [styleCells, styleX],
    [stockCells, stockX],
  ] as const) {
    await expect.poll(() => x(group.header)).toBeCloseTo(originalX, 0);
    expect(Math.abs((await x(group.body)) - originalX)).toBeLessThan(2);
    expect(Math.abs((await x(group.summary)) - originalX)).toBeLessThan(2);
  }
  await expect(stockCells.summary).toHaveText("29");
  await expectDivider(stockCells);
  const styleBorder = await styleCells.body.evaluate(
    (element) => getComputedStyle(element).borderRightWidth,
  );
  expect(styleBorder).toBe("0px");
  expect(state.writes).toEqual([]);
});

test("Shift 连续选列后右键固定，可单列取消或取消所有固定列，Esc 与空白点击清除选择", async ({
  page,
}) => {
  const state = await fixture(page);
  await header(page, "颜色").click();
  await header(page, "实际库存数").click({ modifiers: ["Shift"] });
  expect(await selectedNames(page)).toEqual(["颜色", "尺码", "在仓总库存", "实际库存数"]);
  await page.keyboard.press("Escape");
  expect(await selectedNames(page)).toEqual([]);

  await header(page, "颜色").click();
  await header(page, "实际库存数").click({ modifiers: ["Shift"] });
  await dataRows(page).first().locator("td").first().click();
  expect(await selectedNames(page)).toEqual([]);

  await header(page, "实际库存数").click();
  await header(page, "颜色").click({ modifiers: ["Shift"] });
  await header(page, "尺码").click({ button: "right" });
  await expect(menuItem(page, "固定所选 4 列")).toBeVisible();
  await page.screenshot({
    path: ".local/inventory-column-pinning-preview-20261017.png",
    animations: "disabled",
    caret: "hide",
  });
  await menuItem(page, "固定所选 4 列").click();
  expect(await fixedNames(page)).toEqual(["颜色", "尺码", "在仓总库存", "实际库存数"]);

  // Right-clicking an unselected header acts only on that column.
  await header(page, "款号").click();
  await header(page, "货号").click({ modifiers: ["ControlOrMeta"] });
  await header(page, "商品编码").click({ button: "right" });
  expect(await selectedNames(page)).toEqual(["商品编码"]);
  await menuItem(page, "固定此列").click();
  expect(await fixedNames(page)).toEqual([
    "商品编码",
    "颜色",
    "尺码",
    "在仓总库存",
    "实际库存数",
  ]);

  await header(page, "尺码").click({ button: "right" });
  await expect(menuItem(page, "固定此列")).toHaveCount(0);
  await menuItem(page, "取消固定此列").click();
  expect(await fixedNames(page)).toEqual(["商品编码", "颜色", "在仓总库存", "实际库存数"]);

  await header(page, "颜色").click();
  await header(page, "采购在途数").click({ modifiers: ["ControlOrMeta"] });
  await header(page, "颜色").click({ button: "right" });
  await expect(menuItem(page, "固定所选 2 列")).toBeVisible();
  await expect(menuItem(page, "取消固定所选 2 列")).toBeVisible();
  await menuItem(page, "取消固定所选 2 列").click();
  expect(await fixedNames(page)).toEqual(["商品编码", "在仓总库存", "实际库存数"]);

  await page.reload();
  await expect(dataRows(page)).toHaveCount(2);
  expect(await fixedNames(page)).toEqual(["商品编码", "在仓总库存", "实际库存数"]);
  await (await cells(page, "颜色")).body.click({ button: "right" });
  await menuItem(page, "取消所有固定列").click();
  expect(await fixedNames(page)).toEqual([]);
  expect(
    (await headers(page).allTextContents()).map((text) => text.trim()),
  ).toEqual(allHeaders);
  const stockCells = await cells(page, "实际库存数");
  await expect(stockCells.summary).toHaveText("29");
  await page.reload();
  await expect(dataRows(page)).toHaveCount(2);
  expect(await fixedNames(page)).toEqual([]);
  expect(state.writes).toEqual([]);
});

test("三个汇总维度分别记住固定列，刷新恢复且切换账号隔离", async ({ page }) => {
  const state = await fixture(page);
  await selectPins(page, ["款号", "实际库存数"]);
  await page.getByRole("combobox", { name: "库存汇总维度", exact: true }).click();
  await page.locator(".ant-select-dropdown:visible .ant-select-item-option").filter({ hasText: /^货号$/ }).click();
  expect(await fixedNames(page)).toEqual([]);
  await selectPins(page, ["供应商款式编码", "采购在途数"]);
  await page.getByRole("combobox", { name: "库存汇总维度", exact: true }).click();
  await page.locator(".ant-select-dropdown:visible .ant-select-item-option").filter({ hasText: /^款号$/ }).click();
  expect(await fixedNames(page)).toEqual([]);
  await selectPins(page, ["调拨在途数"]);
  expect(await fixedNames(page)).toEqual(["调拨在途数"]);

  await page.reload();
  await expect(dataRows(page)).toHaveCount(2);
  expect(await fixedNames(page)).toEqual(["款号", "实际库存数"]);
  await page.getByRole("combobox", { name: "库存汇总维度", exact: true }).click();
  await page.locator(".ant-select-dropdown:visible .ant-select-item-option").filter({ hasText: /^货号$/ }).click();
  expect(await fixedNames(page)).toEqual(["供应商款式编码", "采购在途数"]);
  await page.getByRole("combobox", { name: "库存汇总维度", exact: true }).click();
  await page.locator(".ant-select-dropdown:visible .ant-select-item-option").filter({ hasText: /^款号$/ }).click();
  expect(await fixedNames(page)).toEqual(["调拨在途数"]);

  state.setUser("inventory-reader-202");
  await page.reload();
  await expect(dataRows(page)).toHaveCount(2);
  expect(await fixedNames(page)).toEqual([]);
  await selectPins(page, ["颜色"]);
  expect(await fixedNames(page)).toEqual(["颜色"]);
  state.setUser("inventory-reader-101");
  await page.reload();
  await expect(dataRows(page)).toHaveCount(2);
  expect(await fixedNames(page)).toEqual(["款号", "实际库存数"]);
  expect(state.writes).toEqual([]);
});

test("固定总宽超出窗口时阻止固定，已保存固定在窄窗口暂时停用并可恢复", async ({
  page,
}) => {
  const state = await fixture(page);
  await header(page, "图片").click();
  await header(page, "最后上下架操作").click({ modifiers: ["Shift"] });
  expect(await selectedNames(page)).toEqual(allHeaders);
  await header(page, "款号").click({ button: "right" });
  await menuItem(page, `固定所选 ${allHeaders.length} 列`).click();
  await expect(
    page.getByText("固定列总宽超过当前可视区域，请减少选中列后再固定", {
      exact: true,
    }),
  ).toBeVisible();
  expect(await fixedNames(page)).toEqual([]);
  expect(await selectedNames(page)).toEqual(allHeaders);
  await page.keyboard.press("Escape");
  await selectPins(page, [
    "款号",
    "货号",
    "供应商款式编码",
    "颜色",
    "实际库存数",
  ]);
  expect(await fixedNames(page)).toEqual([
    "款号",
    "货号",
    "供应商款式编码",
    "颜色",
    "实际库存数",
  ]);
  await page.setViewportSize({ width: 760, height: 900 });
  await expect.poll(() => fixedNames(page)).toEqual([]);
  const scrollBody = table(page).locator(".ant-table-body");
  await scrollBody.evaluate((element) => {
    element.scrollLeft = element.scrollWidth;
  });
  await expect
    .poll(() => scrollBody.evaluate((element) => element.scrollLeft))
    .toBeGreaterThan(0);
  await expect(header(page, "最后上下架操作")).toBeInViewport();
  await scrollBody.evaluate((element) => {
    element.scrollLeft = 0;
  });
  await header(page, "颜色").click({ button: "right" });
  await expect(menuItem(page, "窗口较窄，固定暂时停用")).toBeVisible();
  await expect(menuItem(page, "取消固定此列")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(menu(page)).toBeHidden();
  await page.setViewportSize({ width: 1440, height: 1000 });
  await expect
    .poll(() => fixedNames(page))
    .toEqual(["款号", "货号", "供应商款式编码", "颜色", "实际库存数"]);
  expect(state.writes).toEqual([]);
});

async function dragHeaders(page: Page, from: string, to: string, ctrl = false) {
  const start = (await header(page, from).boundingBox())!,
    end = (await header(page, to).boundingBox())!;
  if (ctrl) await page.keyboard.down("ControlOrMeta");
  await page.mouse.move(start.x + 12, start.y + start.height / 2);
  await page.mouse.down();
  await page.mouse.move(end.x + 12, end.y + end.height / 2, { steps: 8 });
}

async function releaseDrag(page: Page, ctrl = false) {
  await page.mouse.up();
  if (ctrl) await page.keyboard.up("ControlOrMeta");
}

test("按住鼠标拖过表头连续选列，Ctrl/⌘ 拖动追加范围，右键固定所选列", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  const state = await fixture(page);
  await dragHeaders(page, "颜色", "货号");
  // Live highlight while the mouse button is still held.
  await expect.poll(() => selectedNames(page)).toEqual([
    "货号",
    "商品编码",
    "供应商款式编码",
    "颜色",
  ]);
  await releaseDrag(page);
  expect(await selectedNames(page)).toEqual([
    "货号",
    "商品编码",
    "供应商款式编码",
    "颜色",
  ]);
  expect(
    await page.evaluate(() => window.getSelection()?.toString() ?? ""),
  ).toBe("");

  // A plain drag replaces the selection; Ctrl/⌘ + drag adds its range.
  await dragHeaders(page, "尺码", "实际库存数");
  await releaseDrag(page);
  expect(await selectedNames(page)).toEqual(["尺码", "在仓总库存", "实际库存数"]);
  await header(page, "款号").click({ modifiers: ["ControlOrMeta"] });
  await dragHeaders(page, "商品编码", "货号", true);
  await expect
    .poll(() => selectedNames(page))
    .toEqual(["款号", "货号", "商品编码", "尺码", "在仓总库存", "实际库存数"]);
  await page.screenshot({
    path: ".local/inventory-column-drag-select-20261017.png",
    animations: "disabled",
    caret: "hide",
  });
  await releaseDrag(page, true);
  await header(page, "尺码").click({ button: "right" });
  await menuItem(page, "固定所选 6 列").click();
  expect(await fixedNames(page)).toEqual([
    "款号",
    "货号",
    "商品编码",
    "尺码",
    "在仓总库存",
    "实际库存数",
  ]);
  expect(await selectedNames(page)).toEqual([]);

  // Dragging back onto the starting header keeps a single-column selection.
  await dragHeaders(page, "颜色", "供应商款式编码");
  const color = (await header(page, "颜色").boundingBox())!;
  await page.mouse.move(color.x + 12, color.y + color.height / 2, {
    steps: 4,
  });
  await releaseDrag(page);
  expect(await selectedNames(page)).toEqual(["颜色"]);
  await page.keyboard.press("Escape");
  expect(await selectedNames(page)).toEqual([]);
  expect(state.writes).toEqual([]);
});


async function resize(page: Page, name: string, delta: number, cancel = false) {
  const handle = header(page, name).getByRole("separator", { name: name + "列宽", exact: true });
  await handle.scrollIntoViewIfNeeded();
  const box = (await handle.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + delta, box.y + box.height / 2, { steps: 8 });
  if (cancel) await page.keyboard.press("Escape");
  await page.mouse.up();
}

async function expectWidth(page: Page, name: string, width: number) {
  await expect(header(page, name)).toBeVisible();
  await expect(dataRows(page).first()).toBeVisible();
  const group = await cells(page, name);
  for (const cell of Object.values(group))
    await expect.poll(async () => Math.round((await cell.boundingBox())!.width)).toBe(width);
}

test("库存列初始120px，长内容自动换行且不撑开宽度与84px行高", async ({ page }) => {
  await fixture(page, true);
  await expect(page.getByRole("heading", { name: "库存明细", exact: true })).toHaveCount(0);
  await expect(page.getByRole("combobox", { name: "库存汇总维度", exact: true })).toBeVisible();
  await expect(page.getByRole("tab", { name: "条码（商品编码）", exact: true })).toHaveCount(0);
  for (const viewport of [{ width: 1280, height: 900 }, { width: 2200, height: 1000 }]) {
    await page.setViewportSize(viewport);
    await expect.poll(() => headers(page).evaluateAll(elements => elements.map(element => Math.round(element.getBoundingClientRect().width)))).toEqual(allHeaders.map(() => 120));
    await expect.poll(() => dataRows(page).evaluateAll(elements => elements.map(element => Math.round(element.getBoundingClientRect().height)))).toEqual([84, 84]);
  }
  for (const name of ["商品编码", "颜色"]) {
    const content = (await cells(page, name)).body.locator(".inventory-cell-content");
    const sizes = await content.evaluate(element => ({ width: element.clientWidth, scrollWidth: element.scrollWidth, height: element.clientHeight, scrollHeight: element.scrollHeight, wrap: getComputedStyle(element).overflowWrap }));
    expect(sizes.scrollWidth).toBeLessThanOrEqual(sizes.width);
    expect(sizes.scrollHeight).toBeGreaterThan(sizes.height);
    expect(sizes.height).toBeLessThanOrEqual(66);
    expect(sizes.wrap).toBe("anywhere");
  }
  await resize(page, "颜色", -48);
  await expectWidth(page, "颜色", 72);
  await expect.poll(() => dataRows(page).evaluateAll(elements => elements.map(element => Math.round(element.getBoundingClientRect().height)))).toEqual([84, 84]);
  await page.getByRole("combobox", { name: "库存汇总维度", exact: true }).click();
  await page.locator(".ant-select-dropdown:visible .ant-select-item-option").filter({ hasText: /^款号$/ }).click();
  await expectWidth(page, "款号", 120);
  await expectWidth(page, "状态核验时间", 120);
});

test("拖动固定列同步表头、明细和总计，保留横滚位置并按账号和维度记忆列宽", async ({ page }) => {
  const state = await fixture(page, false, 18);
  await selectPins(page, ["款号", "商品编码"]);
  const body = table(page).locator(".ant-table-body");
  await body.evaluate(element => { element.scrollLeft = 400; });
  await resize(page, "款号", 80);
  await expectWidth(page, "款号", 200);
  await expectWidth(page, "商品编码", 120);
  expect(await selectedNames(page)).toEqual([]);
  expect(await body.evaluate(element => element.scrollLeft)).toBe(400);
  const group = await cells(page, "商品编码");
  expect(await x(group.body)).toBeCloseTo(await x(group.header), 0);
  expect(await x(group.summary)).toBeCloseTo(await x(group.header), 0);
  await expect(table(page).locator(".ant-pagination")).toBeInViewport({ ratio: 1 });
  await page.screenshot({ path: ".local/inventory-resize-local.png", animations: "disabled", caret: "hide" });
  await page.reload();
  await expectWidth(page, "款号", 200);
  await page.getByRole("combobox", { name: "库存汇总维度", exact: true }).click();
  await page.locator(".ant-select-dropdown:visible .ant-select-item-option").filter({ hasText: /^款号$/ }).click();
  await expectWidth(page, "款号", 120);
  await resize(page, "款号", 40);
  await expectWidth(page, "款号", 160);
  await page.getByRole("combobox", { name: "库存汇总维度", exact: true }).click();
  await page.locator(".ant-select-dropdown:visible .ant-select-item-option").filter({ hasText: /^条码（商品编码）$/ }).click();
  await expectWidth(page, "款号", 200);
  state.setUser("inventory-reader-102");
  await page.reload();
  await expectWidth(page, "款号", 120);
  expect(state.writes).toEqual([]);
});

test("取消拖动恢复原宽度，双击恢复120px，键盘调整有上下限", async ({ page }) => {
  await fixture(page);
  await resize(page, "款号", 60);
  await expectWidth(page, "款号", 180);
  await resize(page, "款号", 90, true);
  await expectWidth(page, "款号", 180);
  await expect(page.locator("body")).not.toHaveClass(/inventory-column-resizing/);
  await page.reload();
  await expectWidth(page, "款号", 180);
  const handle = header(page, "款号").getByRole("separator");
  await handle.dblclick();
  await expectWidth(page, "款号", 120);
  await handle.focus();
  await page.keyboard.press("ArrowRight");
  await expectWidth(page, "款号", 130);
  await page.keyboard.press("Home");
  await expectWidth(page, "款号", 120);
  await resize(page, "款号", -110);
  await expectWidth(page, "款号", 72);
  await resize(page, "款号", 650);
  await expectWidth(page, "款号", 600);
  expect(await selectedNames(page)).toEqual([]);
});

test("款号列在默认120px与窄列宽下自动换行且不出现横向滚动条", async ({ page }) => {
  await fixture(page);
  const styleCell = (await cells(page, "款号")).body;
  const content = styleCell.locator(".inventory-cell-content");

  const checkNoHorizontalOverflow = async (expectNoVerticalOverflow: boolean) => {
    const metrics = await content.evaluate((el) => {
      const btn = el.querySelector(".vip-style-link-btn");
      const wrap = el.querySelector(".copyable-code");
      const elRect = el.getBoundingClientRect();
      return {
        overflowX: getComputedStyle(el).overflowX,
        clientWidth: el.clientWidth,
        scrollWidth: el.scrollWidth,
        clientHeight: el.clientHeight,
        scrollHeight: el.scrollHeight,
        btnRight: btn ? btn.getBoundingClientRect().right : 0,
        wrapRight: wrap ? wrap.getBoundingClientRect().right : 0,
        elRight: elRect.right,
        hasBtn: Boolean(btn),
        hasWrap: Boolean(wrap),
      };
    });
    expect(metrics.overflowX).toBe("hidden");
    expect(metrics.scrollWidth).toBeLessThanOrEqual(metrics.clientWidth);
    expect(metrics.clientHeight).toBeLessThanOrEqual(66);
    if (expectNoVerticalOverflow) {
      expect(metrics.scrollHeight).toBeLessThanOrEqual(metrics.clientHeight);
    }
    expect(metrics.hasBtn).toBe(true);
    expect(metrics.hasWrap).toBe(true);
    expect(metrics.btnRight).toBeLessThanOrEqual(metrics.elRight + 1);
    expect(metrics.wrapRight).toBeLessThanOrEqual(metrics.elRight + 1);
    await expect.poll(() =>
      dataRows(page).evaluateAll((elements) =>
        elements.map((element) => Math.round(element.getBoundingClientRect().height)),
      ),
    ).toEqual([84, 84]);
  };

  await expectWidth(page, "款号", 120);
  await checkNoHorizontalOverflow(true);

  // 点击款号按钮可正常触发交互且无运行时错误
  const pageErrors: string[] = [];
  page.on("pageerror", (err) => pageErrors.push(err.message));
  await content.locator(".vip-style-link-btn").click();
  await expect(page.locator(".ant-drawer-open")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator(".ant-drawer-open")).toHaveCount(0);
  await expect(page.locator(".ant-drawer-mask")).toBeHidden();
  expect(pageErrors).toEqual([]);

  // 拖窄到最小列宽 72px 后仍无横向滚动条
  await resize(page, "款号", -48);
  await expectWidth(page, "款号", 72);
  await checkNoHorizontalOverflow(false);
});
