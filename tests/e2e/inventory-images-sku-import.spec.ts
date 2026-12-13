import { expect, test, type Page } from "@playwright/test";
import ExcelJS from "exceljs";
import { readFile } from "node:fs/promises";

const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);
const initialRows = [
  {
    id: "101", skuId: "101", productId: "1", styleNo: "S22X20130", skuCode: "S22X20130-BLK-M", supplierStyleCode: "QQWJX5992", colorName: "黑色", sizeName: "M",
    mainImageUrl: "/api/v1/inventory/images/broken",
    imageSources: [
      { url: "/api/v1/inventory/images/broken", source: "vip" },
      { url: "/api/v1/inventory/images/good", source: "user" },
    ],
    inventoryUserImage: { id: "good" }, imageUploadColor: "", physicalQty: 1,
  },
  {
    id: "102", skuId: "102", productId: "2", styleNo: "S15X19287", skuCode: "S15X19287-WHT-L", supplierStyleCode: "FDL6258402", colorName: "白色", sizeName: "L",
    mainImageUrl: null, imageSources: [], inventoryUserImage: null, imageUploadColor: "", physicalQty: 2,
  },
];

async function fixture(page: Page) {
  const rows = structuredClone(initialRows);
  const writes: { path: string; body: any }[] = [];
  await page.route("**/api/v1/**", async (route) => {
    const request = route.request(), url = new URL(request.url());
    if (request.method() !== "GET") writes.push({ path: url.pathname, body: request.postDataJSON() });
    if (url.pathname.endsWith("/auth/me"))
      return route.fulfill({ json: { data: { id: "9", username: "ops", displayName: "运营", permissions: ["inventory.read", "inventory.adjust", "product.create", "product.update"], roleCodes: [], csrfToken: "t" } } });
    if (url.pathname === "/api/v1/my-workspace/assistant/desktop") return route.fulfill({ json: { data: { devices: [], tasks: [] } } });
    if (url.pathname === "/api/v1/my-workspace/assistant/browser") return route.fulfill({ json: { data: { ready: false, canBrowse: false, workerOnline: false, encryptionReady: false, note: "", profile: null, tasks: [] } } });
    if (url.pathname === "/api/v1/my-workspace/assistant/capabilities") return route.fulfill({ json: { data: { models: [], imageModels: [] } } });
    if (url.pathname.endsWith("/inventory/images/broken")) return route.fulfill({ status: 404, body: "" });
    if (url.pathname.endsWith("/inventory/images/good")) return route.fulfill({ status: 200, contentType: "image/png", body: png });
    if (url.pathname.endsWith("/inventory/images") && request.method() === "POST")
      return route.fulfill({ json: { data: { id: "new", url: "/api/v1/inventory/images/new" } } });
    if (url.pathname.endsWith("/inventory/images/batch"))
      return route.fulfill({ json: { data: { results: request.postDataJSON().items.map((item: any) => ({ ...item, status: "SAVED" })) } } });
    if (url.pathname.endsWith("/inventory/skus/delete") && request.method() === "POST") {
      const skuIds: string[] = request.postDataJSON().skuIds || [];
      if (skuIds.includes("101")) {
        return route.fulfill({ status: 409, json: { error: { code: "SKU_IN_USE", message: "商品编码「S22X20130-BLK-M」已关联库存流水，不能删除。" } } });
      }
      for (const id of skuIds) {
        const index = rows.findIndex((row) => row.skuId === id);
        if (index >= 0) rows.splice(index, 1);
      }
      return route.fulfill({ json: { data: { deletedCount: skuIds.length, deletedIds: skuIds } } });
    }
    if (url.pathname.endsWith("/inventory/fulfilment/sku-import/styles"))
      return route.fulfill({ json: { data: { styles: [{ styleNo: "S22X20130", supplierStyleCode: "YL77" }] } } });
    if (url.pathname.endsWith("/inventory/fulfilment/import-batch"))
      return route.fulfill({ json: { data: { results: request.postDataJSON().rows.map((row: any) => ({
        key: row.key, saved: true,
        result: { skuCode: row.input.skuCode, supplierStyleCodeChange: { styleNo: "S22X20130", from: "YL77", to: row.input.creation.supplierStyleCode } },
      })) } } });
    if (url.pathname.endsWith("/inventory/summary"))
      return route.fulfill({ json: { data: rows, total: rows.length, page: 1, pageSize: 20, listingCounts: null, totals: { physicalQty: rows.reduce((sum, row) => sum + row.physicalQty, 0) } } });
    if (url.pathname.endsWith("/my-workspace/appearance")) return route.fulfill({ json: { data: { mode: "light", version: 1 } } });
    return route.fulfill({ json: { data: [], total: 0 } });
  });
  await page.goto("/operations/vip/inventory");
  await expect(page.locator(".inventory-summary-table")).toContainText("S22X20130");
  return writes;
}

test("库存图片加载失败时回退到下一来源，缺图时可直接上传", async ({ page }) => {
  const writes = await fixture(page);
  const table = page.locator(".inventory-summary-table");
  await expect(table.locator('img.compass-product-image-thumb[src="/api/v1/inventory/images/good"]')).toBeVisible();
  await expect(table.getByRole("img", { name: /暂无图片 S22X20130/ })).toHaveCount(0);
  const upload = table.getByRole("button", { name: "上传图片 S15X19287" });
  await expect(upload).toBeVisible();
  await table.getByLabel("选择图片 S15X19287").setInputFiles({ name: "S15X19287.png", mimeType: "image/png", buffer: png });
  await expect.poll(() => writes.find((write) => write.path.endsWith("/inventory/images"))?.body).toMatchObject({ productId: "2", colorName: "" });
});

async function workbook(rows: (string | null)[][]) {
  const book = new ExcelJS.Workbook(), sheet = book.addWorksheet("数据");
  sheet.addRow(["图片（选填）", "款号（必填）", "货号（必填）", "商品编码（必填）", "供应商款式编码（必填）", "颜色（必填）", "尺码（必填）"]);
  for (const row of rows) sheet.addRow(row);
  return { name: "sku.xlsx", mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", buffer: Buffer.from(await book.xlsx.writeBuffer()) };
}

test("导入SKU提供模板下载、逐行校验并在确认后导入和保存图片", async ({ page }) => {
  const writes = await fixture(page);
  await page.getByRole("button", { name: "导入SKU" }).click();
  const dialog = page.getByRole("dialog", { name: "导入SKU" });
  const download = page.waitForEvent("download");
  await dialog.getByRole("button", { name: "模板下载" }).click();
  const template = new ExcelJS.Workbook();
  await template.xlsx.load(new Uint8Array(await readFile(await (await download).path())) as never);
  expect((template.getWorksheet("数据")!.getRow(1).values as string[]).slice(1)).toEqual([
    "图片（选填）", "款号（必填）", "货号（必填）", "商品编码（必填）", "供应商款式编码（必填）", "颜色（必填）", "尺码（必填）",
  ]);
  const input = dialog.locator('input[type="file"]');
  await input.setInputFiles(await workbook([
    ["", "S22X20130", "A1", "SKU-1", "QQWJX5992", "黑色", "M"],
    ["", "", "A1", "SKU-2", "QQWJX5992", "", "L"],
  ]));
  await expect(dialog.getByRole("list", { name: "校验错误" })).toContainText("第 3 行：「款号」必填；「颜色」必填");
  await expect(dialog.getByRole("button", { name: "确认导入" })).toBeDisabled();
  await input.setInputFiles(await workbook([
    ["", "S22X20130", "A1", "SKU-1", "YL77", "黑色", "M"],
    ["", "S22X20130", "A1", "SKU-2", "QQWJX5992", "黑色", "L"],
  ]));
  await expect(dialog.getByRole("list", { name: "校验错误" })).toContainText("第 2 行：款号 S22X20130 在文件中有多个供应商款式编码：YL77（第 2 行）、QQWJX5992（第 3 行）");
  await expect(dialog.getByRole("button", { name: "确认导入" })).toBeDisabled();
  await input.setInputFiles(await workbook([
    ["https://a.vpimg4.com/s22.jpg", "S22X20130", "A1", "SKU-1", "QQWJX5992", "黑色", "M"],
    ["", "S22X20130", "A1", "SKU-2", "QQWJX5992", "黑色", "L"],
  ]));
  await expect(dialog).toContainText("校验通过：共 2 行，含图片 1 行");
  await expect(dialog.getByRole("table")).toContainText("SKU-2");
  await expect(dialog).toContainText("将以导入表格为准更新 1 个款号的供应商款式编码");
  await expect(dialog.getByRole("list", { name: "供应商款式编码变更" })).toHaveText("S22X20130：供应商款式编码 YL77 → QQWJX5992");
  await expect(dialog.getByRole("table")).toContainText("供应商款式编码 YL77 → QQWJX5992");
  expect(writes.find((write) => write.path.endsWith("/sku-import/styles"))!.body).toEqual({ styleNos: ["S22X20130"] });
  await dialog.getByRole("button", { name: "确认导入" }).click();
  await expect(dialog).toContainText("导入成功 2 行，失败 0 行；图片 1 / 1 张已保存。已按导入表格更新 1 个款号的供应商款式编码。");
  await expect(dialog.getByRole("list", { name: "已更新供应商款式编码" })).toHaveText("S22X20130：供应商款式编码 YL77 → QQWJX5992");
  const batch = writes.find((write) => write.path.endsWith("/fulfilment/import-batch"))!.body;
  expect(batch.rows.map((row: any) => row.input)).toEqual([
    expect.objectContaining({ skuCode: "SKU-1", mode: "sku", creation: expect.objectContaining({ styleNo: "S22X20130", mainImageUrl: "https://a.vpimg4.com/s22.jpg" }) }),
    expect.objectContaining({ skuCode: "SKU-2", mode: "sku", changes: { colorName: "黑色", sizeName: "L", articleNo: "A1" } }),
  ]);
  expect(writes.find((write) => write.path.endsWith("/inventory/images/batch"))!.body.items).toEqual([
    expect.objectContaining({ styleNo: "S22X20130", colorName: "黑色", url: "https://a.vpimg4.com/s22.jpg", source: "excel" }),
  ]);
});

test("库存明细支持勾选删除未占用 SKU，存在库存流水时展示明确报错", async ({ page }) => {
  const writes = await fixture(page);
  const deleteButton = page.getByRole("button", { name: /删除/ });
  await expect(deleteButton).toBeDisabled();

  await page.getByRole("checkbox", { name: "选择 S22X20130-BLK-M" }).check();
  await expect(deleteButton).toBeEnabled();
  await deleteButton.click();
  await page.getByRole("button", { name: "确认删除" }).click();
  await expect(page.getByText("商品编码「S22X20130-BLK-M」已关联库存流水，不能删除。")).toBeVisible();
  await expect(page.locator(".inventory-summary-table")).toContainText("S22X20130");

  await page.getByRole("checkbox", { name: "选择 S22X20130-BLK-M" }).uncheck();
  await page.getByRole("checkbox", { name: "选择 S15X19287-WHT-L" }).check();
  await deleteButton.click();
  await page.getByRole("button", { name: "确认删除" }).click();
  await expect(page.getByText("已删除 1 条 SKU")).toBeVisible();
  await expect(page.locator(".inventory-summary-table")).not.toContainText("S15X19287");
  expect(writes.filter((write) => write.path.endsWith("/inventory/skus/delete")).map((write) => write.body)).toEqual([
    { skuIds: ["101"] },
    { skuIds: ["102"] },
  ]);
});
