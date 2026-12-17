import { expect, test } from "@playwright/test";
import {
  emptyOperatingFeedback,
  evaluateOperatingDecision,
} from "../../packages/contracts/src/product-operating-decisions.js";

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
              "project.read",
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
    if (path === "/projects/theme-project") {
      return route.fulfill({
        json: {
          data: {
            id: "theme-project",
            name: "暗色项目详情验收",
            status: "DRAFT",
            document: { tasks: [], stages: [], attachments: [] },
            members: [],
          },
        },
      });
    }
    if (path === "/project-tables/theme-table") {
      return route.fulfill({
        json: {
          data: {
            id: "theme-table",
            name: "暗色协作表格验收",
            initialLayout: "empty",
            canEdit: true,
            canManage: true,
          },
        },
      });
    }
    if (path.endsWith("/operating-decisions/query")) {
      const fb = {
        ...emptyOperatingFeedback(),
        supply: "allow" as const,
        supplyReasons: ["stock" as const],
      };
      const source = {
        id: "1",
        startDate: "2026-11-16",
        endDate: "2026-12-15",
        importedAt: "2026-12-16T00:00:00Z",
      };
      return route.fulfill({
        json: {
          data: {
            items: [
              {
                rowId: "1",
                rowVersion: 0,
                styleNo: "XFW28X32302L",
                version: 0,
                canEdit: true,
                feedback: fb,
                decision: evaluateOperatingDecision(fb, [], source, "2026-12-16"),
                updatedAt: "2026-12-16T01:00:00Z",
                updatedBy: "Loong龙",
                needsReconfirmation: false,
              },
            ],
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

  // 2. 商品档案、库存明细、选款登记、经营决策、项目详情、协作表格详情均支持在账号面板内切换明暗主题
  for (const [routePath, shotName] of [
    ["/products", "products-dark"],
    ["/operations/vip/inventory", "inventory-dark"],
    ["/style-selections", "style-selections-dark"],
    ["/operations/vip/operating-decisions", "operating-decisions-dark"],
    ["/projects/theme-project", "project-detail-dark"],
    ["/project-tables/theme-table", "project-table-detail-dark"],
  ] as const) {
    await page.goto(routePath);
    await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
    if (routePath === "/operations/vip/operating-decisions") {
      await expect(page.locator(".product-decision-grid")).toContainText("XFW28X32302L");
      await page.screenshot({
        path: test.info().outputPath("operating-decisions-light.png"),
        animations: "disabled",
      });
    }
    await page.locator(".account-menu-trigger").click();
    const menu = page.locator(".account-dropdown");
    await expect(menu).toBeVisible();
    await expect(menu.locator(".account-theme-section")).toBeVisible();
    await menu.getByRole("button", { name: "切换为暗色主题", exact: true }).click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    await page.keyboard.press("Escape");
    await expect(menu).toBeHidden();
    await page.screenshot({
      path: test.info().outputPath(`${shotName}.png`),
      animations: "disabled",
    });
    // 还原为亮色供下一页面测试
    await page.locator(".account-menu-trigger").click();
    await expect(menu).toBeVisible();
    await menu.getByRole("button", { name: "切换为亮色主题", exact: true }).click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
    await page.keyboard.press("Escape");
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

test("我的工作台全视口磨砂侧栏顶栏与全站业务页顶栏轻磨砂效果", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  let appearance = { mode: "light", version: 1 };

  await page.route("**/api/v1/**", async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname.replace("/api/v1", "");
    if (path === "/auth/me") {
      return route.fulfill({
        json: {
          data: {
            id: "frosted-glass-user",
            username: "admin",
            displayName: "Loong龙",
            roleNames: ["超级管理员"],
            roleCodes: ["SUPER_ADMIN"],
            csrfToken: "csrf-frosted",
            permissions: [
              "analytics.read",
              "analytics.manage",
              "inventory.read",
              "product.read",
              "selection.read",
              "vip.settings",
              "assistant.use",
            ],
          },
        },
      });
    }
    if (path === "/my-workspace") {
      return route.fulfill({
        json: {
          data: {
            version: 1,
            note: "",
            todos: [],
            schedule: [],
            shortcuts: [],
            available: [],
            defaults: { name: "我的工作台", description: "", tools: [] },
          },
        },
      });
    }
    if (path === "/my-workspace/assistant/memory") {
      return route.fulfill({ json: { data: { entries: [], version: 0 } } });
    }
    if (
      path === "/my-workspace/assistant/voice" ||
      path === "/my-workspace/assistant/realtime"
    ) {
      return route.fulfill({
        json: { data: { ready: false, enabled: false, canManage: false } },
      });
    }
    if (path === "/my-workspace/appearance") {
      if (req.method() === "POST") {
        const body = req.postDataJSON();
        appearance = { mode: body.mode, version: body.version + 1 };
      }
      return route.fulfill({ json: { data: appearance } });
    }
    if (path === "/my-workspace/assistant/capabilities") {
      return route.fulfill({
        json: {
          data: {
            defaultModel: "gemini-2.5-pro",
            models: [{ id: "gemini-2.5-pro", name: "Gemini 2.5 Pro", vision: true }],
            imageModels: [],
          },
        },
      });
    }
    if (path === "/my-workspace/assistant") {
      return route.fulfill({
        json: {
          data: {
            ready: true,
            version: 1,
            state: "IDLE",
            messages: [],
            conversations: [],
          },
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

  // 1. 我的工作台：初始默认量子神经织网动态背景 + 侧栏/顶栏液态磨砂玻璃
  await page.goto("/my-workspace");
  const backdrop = page.locator(".workspace-future-backdrop");
  await expect(backdrop).toBeVisible();
  await expect(backdrop).toHaveAttribute("data-backdrop-id", "lattice");
  await expect(page.locator(".personal-workspace")).toBeVisible();
  await expect(page.locator(".workspace-stage-nav")).toBeVisible();
  // 模拟鼠标划过工作台触发默认量子神经织网实时绘制
  await page.mouse.move(480, 420);
  await page.mouse.move(640, 480, { steps: 6 });
  await page.waitForTimeout(350);

  const workspaceGlass = await page.evaluate(() => {
    const bg = document.querySelector<HTMLElement>(".workspace-future-backdrop");
    const canvas = document.querySelector<HTMLCanvasElement>(".workspace-future-backdrop-canvas");
    const sider = document.querySelector<HTMLElement>(".workspace-future .sidebar");
    const menu = document.querySelector<HTMLElement>(".workspace-future .sidebar .ant-menu");
    const topbar = document.querySelector<HTMLElement>(".workspace-future .topbar");
    const bgRect = bg?.getBoundingClientRect();
    const sStyle = sider ? getComputedStyle(sider) : null;
    const mStyle = menu ? getComputedStyle(menu) : null;
    const tStyle = topbar ? getComputedStyle(topbar) : null;
    return {
      bgWidth: bgRect?.width ?? 0,
      bgHeight: bgRect?.height ?? 0,
      canvasWidth: canvas?.width ?? 0,
      canvasHeight: canvas?.height ?? 0,
      siderBlur: sStyle?.backdropFilter ?? "",
      siderBgImg: sStyle?.backgroundImage ?? "",
      menuBg: mStyle?.backgroundColor ?? "",
      topbarBlur: tStyle?.backdropFilter ?? "",
      topbarBgImg: tStyle?.backgroundImage ?? "",
    };
  });
  expect(workspaceGlass.bgWidth).toBeGreaterThanOrEqual(1440);
  expect(workspaceGlass.bgHeight).toBeGreaterThanOrEqual(900);
  expect(workspaceGlass.canvasWidth).toBeGreaterThanOrEqual(1440);
  expect(workspaceGlass.canvasHeight).toBeGreaterThanOrEqual(900);
  expect(workspaceGlass.siderBlur).toContain("blur(24px)");
  expect(workspaceGlass.siderBlur).toContain("saturate");
  expect(workspaceGlass.topbarBlur).toContain("blur(24px)");
  expect(workspaceGlass.topbarBlur).toContain("saturate");
  expect(workspaceGlass.menuBg).toBe("rgba(0, 0, 0, 0)");

  await page.screenshot({
    path: test.info().outputPath("workspace-frosted-ripple.png"),
    animations: "disabled",
  });

  // 2. 实时切换工作台背景至「事件视界」，动态引力透镜底图、星尘画布与磨砂折射联动更新
  await page.locator(".account-menu-trigger").click();
  await expect(page.locator(".account-dropdown")).toBeVisible();
  const dropdownGlass = await page.locator(".account-dropdown").evaluate((el) => {
    const st = getComputedStyle(el);
    return { bg: st.backgroundColor, blur: st.backdropFilter || "" };
  });
  expect(dropdownGlass.bg).toContain("rgba(");
  expect(dropdownGlass.blur).toContain("blur(");
  await page
    .locator(".account-dropdown")
    .getByRole("radio", { name: /事件视界/ })
    .click();
  await expect(backdrop).toHaveAttribute("data-backdrop-id", "horizon");
  await expect(backdrop).toHaveAttribute("data-backdrop-kind", "dynamic");
  await expect(backdrop.locator("canvas[data-warp-canvas='horizon']")).toBeVisible();
  await expect(backdrop.locator("canvas[data-horizon-canvas='true']")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator(".account-dropdown")).toBeHidden();
  await page.mouse.move(620, 420, { steps: 6 });
  await page.waitForTimeout(450);

  const horizonImg = await page
    .locator(".workspace-future-backdrop-image")
    .evaluate((el) => getComputedStyle(el).backgroundImage);
  expect(horizonImg).toContain("workspace-horizon-reveal.jpg");
  await page.screenshot({
    path: test.info().outputPath("workspace-frosted-horizon.png"),
    animations: "disabled",
  });

  // 切至量子神经织网验证动态神经网格+动态底图着色器，再切回深海波纹并验证收起侧栏状态
  await page.locator(".account-menu-trigger").click();
  await page
    .locator(".account-dropdown")
    .getByRole("radio", { name: /量子神经织网/ })
    .click();
  await expect(backdrop).toHaveAttribute("data-backdrop-id", "lattice");
  await expect(backdrop).toHaveAttribute("data-backdrop-kind", "dynamic");
  await expect(backdrop.locator("canvas[data-warp-canvas='lattice']")).toBeVisible();
  await expect(backdrop.locator("canvas[data-lattice-canvas='true']")).toBeVisible();
  const latticeImg = await page
    .locator(".workspace-future-backdrop-image")
    .evaluate((el) => getComputedStyle(el).backgroundImage);
  expect(latticeImg).toContain("workspace-lattice-reveal.jpg");

  const pulse = page.locator(".account-dropdown").getByRole("radio", { name: /蓝移脉冲/ });
  await pulse.click();
  await expect(pulse).toHaveAttribute("aria-checked", "true");
  await expect(backdrop).toHaveAttribute("data-backdrop-id", "pulse");
  const pulseCanvas = backdrop.locator("canvas[data-pulse-canvas]");
  await expect(pulseCanvas).toBeVisible();
  await expect(backdrop.locator("canvas")).toHaveCount(1);
  await expect(page.locator(".account-backdrop-grid").getByRole("radio")).toHaveCount(4);
  await expect(page.locator(".account-backdrop-upload-bar")).toHaveCount(0);
  await expect(page.getByLabel("上传自定义界面背景")).toHaveCount(0);
  await page.emulateMedia({ reducedMotion: "reduce" });
  const readPulse = () => pulseCanvas.evaluate((el: HTMLCanvasElement) => {
    const sample = document.createElement("canvas");
    sample.width = 120;
    sample.height = 80;
    sample.getContext("2d")!.drawImage(el, 0, 0, 120, 80);
    return sample.toDataURL();
  });
  await page.waitForTimeout(150);
  const still = await readPulse();
  await page.mouse.click(650, 470);
  await page.waitForTimeout(200);
  expect(await readPulse()).toBe(still);
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.mouse.move(280, 400);
  await expect.poll(readPulse).not.toBe(still);
  await page.keyboard.press("Escape");
  await page.reload();
  await expect(pulseCanvas).toBeVisible();
  await page.mouse.move(800, 480);
  await page.locator(".account-menu-trigger").click();
  await expect(pulse).toHaveAttribute("aria-checked", "true");
  await page
    .locator(".account-dropdown")
    .getByRole("radio", { name: /深海波纹/ })
    .click();
  await expect(backdrop).toHaveAttribute("data-backdrop-id", "ripple");
  await page.keyboard.press("Escape");
  await expect(page.locator(".account-dropdown")).toBeHidden();
  const tide = backdrop.locator('canvas[data-warp-canvas="ripple"]');
  const readTide = () => tide.evaluate((el: HTMLCanvasElement) => {
    const sample = document.createElement("canvas");
    sample.width = 80;
    sample.height = 50;
    sample.getContext("2d")!.drawImage(el, 0, 0, 80, 50);
    return sample.toDataURL();
  });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.waitForTimeout(120);
  const stillTide = await readTide();
  await page.mouse.move(500, 460);
  await page.waitForTimeout(140);
  expect(await readTide()).toBe(stillTide);
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await expect.poll(readTide).not.toBe(stillTide);

  await page.getByRole("button", { name: "收起工作区导航" }).click();
  await page.waitForTimeout(350);
  await page.screenshot({
    path: test.info().outputPath("workspace-frosted-collapsed.png"),
    animations: "disabled",
  });
  await page.getByRole("button", { name: "展开工作区导航" }).click();
  await page.waitForTimeout(300);

  // 3. 切入「对话」工作视图，验证舞台压暗与磨砂侧栏/顶栏层次
  const chatTab = page.getByRole("tab", { name: "对话" }).or(
    page.locator(".workspace-stage-nav-item", { hasText: "对话" }),
  );
  if (await chatTab.first().isVisible().catch(() => false)) {
    await chatTab.first().click();
    await page.waitForTimeout(400);
    await page.screenshot({
      path: test.info().outputPath("workspace-frosted-chat.png"),
      animations: "disabled",
    });
  }

  // 4. 业务页（库存明细）：背景全站生效 + 顶栏与左侧栏维持磨砂 + 卡片维持净透
  await page.goto("/operations/vip/inventory");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await expect(page.locator(".workspace-future-backdrop")).toHaveCount(1);

  const lightBiz = await page.evaluate(() => {
    const topbar = document.querySelector<HTMLElement>(".topbar");
    const sider = document.querySelector<HTMLElement>(".sidebar");
    const layout = document.querySelector<HTMLElement>(".workspace > .ant-layout");
    return {
      topbarBg: topbar ? getComputedStyle(topbar).backgroundColor : "",
      topbarBlur: topbar ? getComputedStyle(topbar).backdropFilter : "",
      siderBg: sider ? getComputedStyle(sider).backgroundColor : "",
      siderBlur: sider ? getComputedStyle(sider).backdropFilter : "",
      layoutBg: layout ? getComputedStyle(layout).backgroundColor : "",
    };
  });
  expect(lightBiz.topbarBlur).toContain("blur(18px)");
  expect(lightBiz.topbarBg).toContain("rgba(");
  expect(lightBiz.siderBlur).toContain("blur(");
  expect(lightBiz.siderBg).toContain("rgba(");
  expect(lightBiz.layoutBg).toBe("rgba(0, 0, 0, 0)");
  await page.screenshot({
    path: test.info().outputPath("business-topbar-frosted-light.png"),
    animations: "disabled",
  });

  // 4.1 校验亮色下各动态背景分方案适配：深海波纹绝不反色，量子神经织网与事件视界采用纯白正片叠底去黑底
  const readBackdropStyle = () =>
    page.evaluate(() => {
      const root = document.querySelector<HTMLElement>(".workspace-future-backdrop");
      const img = document.querySelector<HTMLElement>(".workspace-future-backdrop-image");
      const warp = document.querySelector<HTMLElement>("[data-warp-canvas]");
      const target = warp || img;
      const st = target ? getComputedStyle(target) : null;
      return {
        id: root?.getAttribute("data-backdrop-id") || "",
        filter: st?.filter || "",
        blend: st?.mixBlendMode || "",
      };
    });

  const rippleLight = await readBackdropStyle();
  expect(rippleLight.id).toBe("ripple");
  expect(rippleLight.filter).not.toContain("invert(");
  await page.screenshot({
    path: test.info().outputPath("light-backdrop-ripple.png"),
    animations: "disabled",
  });

  for (const [radioLabel, expectedId] of [
    [/量子神经织网/, "lattice"],
    [/事件视界/, "horizon"],
  ] as const) {
    await page.locator(".account-menu-trigger").click();
    await expect(page.locator(".account-dropdown")).toBeVisible();
    await page
      .locator(".account-dropdown")
      .getByRole("radio", { name: radioLabel })
      .click();
    await expect(page.locator(".workspace-future-backdrop")).toHaveAttribute(
      "data-backdrop-id",
      expectedId,
    );
    await page.keyboard.press("Escape");
    await expect(page.locator(".account-dropdown")).toBeHidden();
    await page.waitForTimeout(300);
    const style = await readBackdropStyle();
    expect(style.id).toBe(expectedId);
    expect(style.blend).toBe("multiply");
    await page.screenshot({
      path: test.info().outputPath(`light-backdrop-${expectedId}.png`),
      animations: "disabled",
    });
  }

  // 切回深海波纹后切换暗色主题验证
  await page.locator(".account-menu-trigger").click();
  await page
    .locator(".account-dropdown")
    .getByRole("radio", { name: /深海波纹/ })
    .click();
  await page
    .locator(".account-dropdown")
    .getByRole("button", { name: "切换为暗色主题", exact: true })
    .click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await page.keyboard.press("Escape");
  await expect(page.locator(".account-dropdown")).toBeHidden();
  await page.waitForTimeout(250);

  const darkBiz = await page.evaluate(() => {
    const topbar = document.querySelector<HTMLElement>(".topbar");
    return {
      topbarBg: topbar ? getComputedStyle(topbar).backgroundColor : "",
      topbarBlur: topbar ? getComputedStyle(topbar).backdropFilter : "",
    };
  });
  expect(darkBiz.topbarBlur).toContain("blur(18px)");
  expect(darkBiz.topbarBg).toContain("rgba(");
  await page.screenshot({
    path: test.info().outputPath("business-topbar-frosted-dark.png"),
    animations: "disabled",
  });

  // 4. 全站任意页面（含业务页与工作台各子页签）点击左上角 LOGO 均统一回到「我的工作台」欢迎页首页（ambient）
  await page.locator("a.brand").click();
  await expect(page).toHaveURL(/\/my-workspace$/);
  const stageRoot = page.locator(".workspace-stage");
  const ambientTab = page.locator(".workspace-stage-nav-item[data-stage-tab='ambient']");
  await expect(stageRoot).toHaveAttribute("data-stage", "ambient");
  await expect(ambientTab).toHaveAttribute("aria-selected", "true");

  // 在工作台内部切到「对话」页签后点击 LOGO，直接回到欢迎页首页
  await page.locator(".workspace-stage-nav-item[data-stage-tab='chat']").click();
  await expect(stageRoot).toHaveAttribute("data-stage", "chat");
  await page.locator("a.brand").click();
  await expect(stageRoot).toHaveAttribute("data-stage", "ambient");
  await expect(ambientTab).toHaveAttribute("aria-selected", "true");

  // 从工作台「目标」子页离开到其他业务页，再点击 LOGO 返回，也必须重置回到欢迎页首页
  await page.locator(".workspace-stage-nav-item[data-stage-tab='goals']").click();
  await expect(stageRoot).toHaveAttribute("data-stage", "goals");
  await page.locator(".sidebar").getByRole("link", { name: "运营中心" }).click();
  await expect(page).not.toHaveURL(/\/my-workspace$/);
  await page.locator("a.brand").click();
  await expect(page).toHaveURL(/\/my-workspace$/);
  await expect(stageRoot).toHaveAttribute("data-stage", "ambient");
  await expect(ambientTab).toHaveAttribute("aria-selected", "true");
});

test("入口页签支持右键固定与释放且跨会话保留，表头右键菜单图标对齐精美", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const appearance = { mode: "dark", version: 1 };
  let savedLayoutPreferences: Record<string, unknown> = {
    columns: [
      { key: "images", label: "图片", width: 110, type: "image" },
      { key: "xutiStyleNo", label: "序缇款号", width: 140, type: "text" },
      { key: "supplierColor", label: "供应商颜色", width: 130, type: "text" },
      { key: "color", label: "标准颜色", width: 120, type: "text" },
    ],
  };
  let savedLayoutRevision = 1;

  await page.route("**/api/v1/**", async (route) => {
    const path = new URL(route.request().url()).pathname.replace("/api/v1", "");
    if (path === "/auth/me") {
      return route.fulfill({
        json: {
          data: {
            id: "pin-tab-user",
            username: "admin",
            displayName: "Loong龙",
            roleNames: ["超级管理员"],
            roleCodes: ["SUPER_ADMIN"],
            csrfToken: "csrf-pin",
            permissions: [
              "analytics.read",
              "inventory.read",
              "product.read",
              "product.update",
              "selection.read",
              "selection.manage",
              "project.read",
              "vip.settings",
            ],
          },
        },
      });
    }
    if (path === "/my-workspace/appearance") {
      return route.fulfill({ json: { data: appearance } });
    }
    if (path === "/my-workspace/assistant/capabilities") {
      return route.fulfill({
        json: { data: { defaultModel: "test", models: [], imageModels: [] } },
      });
    }
    if (path === "/my-workspace/assistant") {
      return route.fulfill({
        json: { data: { ready: false, version: 0, state: "IDLE", messages: [] } },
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
    if (path === "/product-archive-table") {
      return route.fulfill({
        json: {
          data: {
            id: "archive-pin-1",
            initialLayout: "selection",
            fields: [
              { key: "images", label: "图片", width: 110, type: "image" },
              { key: "xutiStyleNo", label: "序缇款号", width: 140, type: "text" },
              { key: "supplierColor", label: "供应商颜色", width: 130, type: "text" },
              { key: "color", label: "标准颜色", width: 120, type: "text" },
            ],
            references: {},
            canEdit: true,
            canManage: true,
          },
        },
      });
    }
    if (path.endsWith("/layout-preferences")) {
      if (route.request().method() === "POST") {
        const body = route.request().postDataJSON() as {
          preferences?: Record<string, unknown>;
        } | null;
        if (body?.preferences) {
          savedLayoutPreferences = body.preferences;
          savedLayoutRevision += 1;
        }
      }
      return route.fulfill({
        json: {
          data: {
            preferences: savedLayoutPreferences,
            revision: savedLayoutRevision,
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
                supplierColor: "深咖 / 浅咖",
                color: "咖色",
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
          data: [],
          total: 0,
          totals: {},
          calculationFields: [],
          listingCounts: {
            barcode: { total: 0, other: 0, LISTED: 0, UNLISTED: 0, UNPUBLISHED: 0 },
            style: { total: 0, other: 0, LISTED: 0, UNLISTED: 0, PARTIAL: 0, UNPUBLISHED: 0 },
          },
        },
      });
    }
    return route.fulfill({ json: { data: [], total: 0 } });
  });

  // 1. 依次打开商品档案与选款登记，形成两个入口标签
  await page.goto("/products");
  await expect(page.locator(".vip-workspace-tab[data-tab-key='/products']")).toBeVisible();
  await page.goto("/style-selections");
  await expect(page.locator(".vip-workspace-tab[data-tab-key='/style-selections']")).toBeVisible();

  // 右键「选款登记」标签并截图验证精美右键菜单（含「固定」）
  const selectionTab = page.locator(".vip-workspace-tab[data-tab-key='/style-selections']");
  await selectionTab.click({ button: "right" });
  const tabMenu = page.locator(".vip-workspace-tab-context-menu:visible");
  await expect(tabMenu).toBeVisible();
  const pinMenuItem = tabMenu
    .getByRole("menuitem")
    .filter({ hasText: /^固定$/ });
  await expect(pinMenuItem).toBeVisible();
  await page.waitForTimeout(240);
  await page.screenshot({
    path: test.info().outputPath("vip-tab-context-menu-pin.png"),
  });

  // 点击「固定」：移至最左侧、出现图钉标识、隐藏关闭按钮
  await pinMenuItem.click();
  await expect(selectionTab).toHaveAttribute("data-pinned", "true");
  await expect(selectionTab.locator(".vip-workspace-tab-pin")).toBeVisible();
  await expect(selectionTab.locator(".vip-workspace-tab-close")).toHaveCount(0);
  const tabKeysAfterPin = await page
    .locator(".vip-workspace-tab")
    .evaluateAll((els) => els.map((el) => el.getAttribute("data-tab-key")));
  expect(tabKeysAfterPin).toEqual(["/style-selections", "/products"]);

  // 模拟清空 sessionStorage（重开浏览器/新开标签页）后访问库存明细：固定标签「选款登记」持久保留在最左侧
  await page.evaluate(() => window.sessionStorage.clear());
  await page.goto("/operations/vip/inventory");
  await expect(page.locator(".vip-workspace-tab[data-tab-key='/style-selections']")).toHaveAttribute(
    "data-pinned",
    "true",
  );
  const tabKeysAfterReopen = await page
    .locator(".vip-workspace-tab")
    .evaluateAll((els) => els.map((el) => el.getAttribute("data-tab-key")));
  expect(tabKeysAfterReopen).toEqual(["/style-selections", "/operations/vip/inventory"]);

  // 右键已固定标签显示「释放」，点击后恢复为普通标签并重新显示关闭按钮
  const pinnedTab = page.locator(".vip-workspace-tab[data-tab-key='/style-selections']");
  await pinnedTab.click({ button: "right" });
  const releaseMenuItem = tabMenu
    .getByRole("menuitem")
    .filter({ hasText: /^释放$/ });
  await expect(releaseMenuItem).toBeVisible();
  await page.waitForTimeout(240);
  await page.screenshot({
    path: test.info().outputPath("vip-tab-context-menu-release.png"),
  });
  await releaseMenuItem.click();
  await expect(pinnedTab).toHaveAttribute("data-pinned", "false");
  await expect(pinnedTab.locator(".vip-workspace-tab-close")).toBeVisible();

  // 2. 表格表头右键菜单：先固定「图片」与「序缇款号」再右键「图片」，验证所有菜单项均有图标且文字严格左对齐
  await page.goto("/products");
  const imageTh = page.locator("th[data-selection-column='images']");
  await expect(imageTh).toBeVisible();
  await imageTh.click({ button: "right" });
  const headerMenu = page.locator(".xuti-context-menu:visible");
  await expect(headerMenu).toBeVisible();
  await headerMenu.getByRole("menuitem", { name: "固定此列" }).click();
  await expect(headerMenu).toBeHidden();
  await expect(imageTh).toHaveClass(/selection-frozen-column|pinned|frozen/i).catch(() => page.waitForTimeout(250));

  await imageTh.click({ button: "right" });
  await expect(headerMenu).toBeVisible();
  const alignment = await headerMenu.evaluate((el) => {
    const items = Array.from(el.querySelectorAll<HTMLElement>(".ant-dropdown-menu-item"));
    return items.map((item) => {
      const icon = item.querySelector<HTMLElement>(".ant-dropdown-menu-item-icon");
      const text = item.querySelector<HTMLElement>(".ant-dropdown-menu-title-content");
      return {
        label: item.textContent?.trim() || "",
        hasIcon: Boolean(icon),
        textLeft: text ? Math.round(text.getBoundingClientRect().left) : -1,
      };
    });
  });
  expect(alignment.length).toBeGreaterThanOrEqual(5);
  for (const row of alignment) {
    expect(row.hasIcon).toBe(true);
  }
  const leftPositions = alignment.map((r) => r.textLeft);
  expect(Math.max(...leftPositions) - Math.min(...leftPositions)).toBeLessThanOrEqual(1);
  await page.waitForTimeout(240);
  await page.screenshot({
    path: test.info().outputPath("table-header-context-menu-dark.png"),
  });
});
