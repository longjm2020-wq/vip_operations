import { expect, test } from "@playwright/test";

test("明暗主题切换已从顶栏移入账号下拉面板，支持非锁定页切换且锁定页隐藏", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  let appearance = { mode: "light", version: 1 };
  const appearanceWrites: string[] = [];

  await page.route("**/api/v1/**", async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname.replace("/api/v1", "");
    if (path === "/auth/me") {
      return route.fulfill({
        json: {
          data: {
            id: "theme-menu-user",
            username: "admin",
            displayName: "Loong龙",
            roleNames: ["超级管理员"],
            roleCodes: ["SUPER_ADMIN"],
            csrfToken: "csrf-theme",
            permissions: [
              "analytics.read",
              "inventory.read",
              "product.read",
              "product.update",
              "selection.read",
              "selection.manage",
              "vip.settings",
            ],
          },
        },
      });
    }
    if (path === "/my-workspace/appearance") {
      if (req.method() === "POST") {
        const body = req.postDataJSON();
        appearanceWrites.push(body.mode);
        appearance = { mode: body.mode, version: body.version + 1 };
      }
      return route.fulfill({ json: { data: appearance } });
    }
    if (path === "/my-workspace/assistant/capabilities") {
      return route.fulfill({
        json: { data: { defaultModel: "test", models: [], imageModels: [] } },
      });
    }
    if (path === "/my-workspace/assistant") {
      return route.fulfill({
        json: {
          data: { ready: false, version: 0, state: "IDLE", messages: [] },
        },
      });
    }
    if (path === "/my-workspace/assistant/desktop") {
      return route.fulfill({ json: { data: { devices: [], tasks: [] } } });
    }
    if (path === "/my-workspace/assistant/browser") {
      return route.fulfill({
        json: { data: { sessions: [], tasks: [], ready: false } },
      });
    }
    if (path === "/my-workspace/activity") {
      return route.fulfill({
        json: { data: { items: [], serverTime: new Date().toISOString() } },
      });
    }
    if (path === "/integrations/vip/status") {
      return route.fulfill({
        json: {
          data: {
            mode: "catalog",
            connections: [],
            runs: [],
            listing: { jobs: [] },
            compass: { probes: [] },
          },
        },
      });
    }
    if (path === "/integrations/vip/catalog") {
      return route.fulfill({
        json: { data: { items: [], total: 0, page: 1, pageSize: 50 } },
      });
    }
    if (path === "/product-archive-table") {
      return route.fulfill({
        json: {
          data: {
            id: "archive-1",
            initialLayout: "selection",
            fields: [
              { key: "xutiStyleNo", label: "序缇款号", width: 140, type: "text" },
              { key: "supplierColor", label: "供应商颜色", width: 120, type: "text" },
            ],
            references: {},
            canEdit: true,
            canManage: true,
          },
        },
      });
    }
    if (path.endsWith("/layout-preferences")) {
      return route.fulfill({
        json: {
          data: {
            preferences: {
              columns: [
                { key: "xutiStyleNo", label: "序缇款号", width: 140, type: "text" },
                { key: "supplierColor", label: "供应商颜色", width: 120, type: "text" },
              ],
            },
            revision: 1,
          },
        },
      });
    }
    if (path.endsWith("/shared-view")) {
      return route.fulfill({
        json: { data: { revision: 0, view: { filters: {}, sort: null } } },
      });
    }
    if (path.endsWith("/revision")) {
      return route.fulfill({ json: { data: { revision: "1" } } });
    }
    if (path.endsWith("/sync")) {
      return route.fulfill({
        json: {
          data: {
            revision: "1",
            index: [{ id: "1", token: "1" }],
            data: [
              {
                id: "1",
                xutiStyleNo: "XFW28X32302L",
                supplierColor: "军绿 / 黑藏青",
                version: 0,
                images: [],
                labelImages: [],
                extraFields: {},
                defaultCellAccess: "edit",
                hiddenCells: [],
                cellAccess: {},
                sortOrder: 1,
                createdAt: "2026-12-03T00:00:00Z",
                updatedAt: "2026-12-16T00:00:00Z",
              },
            ],
          },
        },
      });
    }
    if (path === "/inventory/summary") {
      return route.fulfill({
        json: {
          data: [
            {
              id: "sku:1",
              skuId: "1",
              styleNo: "XFW28X32302L",
              articleNo: "ART-01",
              skuCode: "SKU-001",
              barcode: "BC-001",
              colorName: "军绿",
              sizeName: "M",
              physicalQty: 26,
              inTransitQty: 0,
              transferTransitQty: 0,
              incomingQty: 0,
              reservedQty: 0,
              returnQty: 0,
              barcodeListingState: "LISTED",
              styleListingState: "LISTED",
            },
          ],
          total: 1,
          totals: { physicalQty: 26 },
          stockSourceInfo: {
            warehouseName: "序缇杭州总仓",
            finishedAt: "2026-12-16T01:30:00Z",
            receivedCount: 1,
            requestedCount: 1,
          },
          calculationFields: [],
          listingCounts: {
            barcode: { total: 1, other: 0, LISTED: 1, UNLISTED: 0, UNPUBLISHED: 0 },
            style: { total: 1, other: 0, LISTED: 1, UNLISTED: 0, PARTIAL: 0, UNPUBLISHED: 0 },
          },
        },
      });
    }
    return route.fulfill({ json: { data: [], total: 0 } });
  });

  // 1. 可切换主题页面：顶栏无切换按钮，账号下拉面板内可顺畅切换
  await page.goto("/operations/vip/integration");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await expect(
    page.locator(".topbar-actions").getByRole("button", { name: /切换为.*色主题/ }),
  ).toHaveCount(0);

  await page.locator(".account-menu-trigger").click();
  const dropdown = page.locator(".account-dropdown");
  await expect(dropdown).toBeVisible();
  await expect(dropdown).toContainText("明暗主题");
  await page.screenshot({
    path: test.info().outputPath("account-menu-theme-light.png"),
    animations: "disabled",
  });

  // 点击切换为暗色主题（下拉面板不关闭，便于连续预览）
  await dropdown.getByRole("button", { name: "切换为暗色主题", exact: true }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await expect(dropdown).toBeVisible();
  await page.screenshot({
    path: test.info().outputPath("account-menu-theme-dark.png"),
    animations: "disabled",
  });

  // 再切回亮色主题
  await dropdown.getByRole("button", { name: "切换为亮色主题", exact: true }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  expect(appearanceWrites).toEqual(["dark", "light"]);

  // 2. 商品档案、库存明细、选款登记均支持在账号面板内切换明暗主题
  for (const [routePath, shotName] of [
    ["/products", "products-dark"],
    ["/operations/vip/inventory", "inventory-dark"],
    ["/style-selections", "style-selections-dark"],
  ] as const) {
    await page.goto(routePath);
    await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
    await page.locator(".account-menu-trigger").click();
    const menu = page.locator(".account-dropdown");
    await expect(menu).toBeVisible();
    await expect(menu.locator(".account-theme-section")).toBeVisible();
    await menu.getByRole("button", { name: "切换为暗色主题", exact: true }).click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    await page.screenshot({
      path: test.info().outputPath(`${shotName}.png`),
      animations: "disabled",
    });
    // 还原为亮色供下一页面测试
    await menu.getByRole("button", { name: "切换为亮色主题", exact: true }).click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  }

  // 3. 固定暗色页面：顶栏与账号下拉面板内均不显示明暗主题切换
  await page.goto("/operations?platform=vip");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await page.locator(".account-menu-trigger").click();
  await expect(page.locator(".account-dropdown")).toBeVisible();
  await expect(page.locator(".account-dropdown .account-theme-section")).toHaveCount(0);

  // 4. 全站下拉展开面板：点击面板外空白区域自动原位缩小收起（transform-origin 居中）
  const dropdownOrigin = await page
    .locator(".ant-dropdown:not(.ant-dropdown-hidden)")
    .first()
    .evaluate((el) => {
      const htmlEl = el as HTMLElement;
      const s = window.getComputedStyle(htmlEl);
      return {
        origin: s.transformOrigin,
        w: htmlEl.offsetWidth,
        h: htmlEl.offsetHeight,
      };
    });
  const [ox, oy] = dropdownOrigin.origin.split(/\s+/).map((v) => parseFloat(v));
  expect(Math.abs(ox - dropdownOrigin.w / 2)).toBeLessThan(2);
  expect(Math.abs(oy - dropdownOrigin.h / 2)).toBeLessThan(2);
  // 点击页面左下方空白处，账号下拉菜单自动收起
  await page.mouse.click(80, 520);
  await expect(page.locator(".account-dropdown")).toBeHidden();

  // 库存明细页面：展开维度下拉 Select、悬停「唯品会工作区」下拉菜单、展开说明 Popover 后点击空白自动收起
  await page.goto("/operations/vip/inventory");
  await page.getByRole("combobox", { name: "库存汇总维度" }).click();
  await expect(page.locator(".ant-select-dropdown:visible")).toBeVisible();
  await page.mouse.click(420, 620);
  await expect(page.locator(".ant-select-dropdown:visible")).toHaveCount(0);

  await page.locator(".vip-workspace-root-link").hover();
  await expect(page.locator(".vip-workspace-root-dropdown:visible")).toBeVisible();
  await page.mouse.click(420, 620);
  await expect(page.locator(".vip-workspace-root-dropdown:visible")).toHaveCount(0);

  await page.getByRole("button", { name: "统计与补货说明" }).click();
  await expect(page.locator(".ant-popover:visible")).toBeVisible();
  await page.mouse.click(420, 620);
  await expect(page.locator(".ant-popover:visible")).toHaveCount(0);
});
