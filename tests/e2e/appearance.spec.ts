import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import {
  openCompanionMenu,
  openPersonalAssistant,
} from "./assistant-controls.js";
import { selectionLayoutSchema } from "../../packages/contracts/src/selection-layout.js";

const store = () => ({
  accounts: new Map<string, { mode: string; version: number }>(),
  writes: [] as string[],
  appearanceReads: 0,
  fail: false,
  conflict: false,
});
type Store = ReturnType<typeof store>;
async function fixture(context: BrowserContext, state: Store, user = "1") {
  await context.route("**/api/v1/**", async (route) => {
    const request = route.request(),
      path = new URL(request.url()).pathname.replace("/api/v1", "");
    let data: unknown = [];
    if (request.method() === "POST") state.writes.push(path);
    if (path === "/auth/me")
      data = {
        id: user,
        displayName: "主题测试",
        username: "theme",
        permissions: [
          "analytics.read",
          "analytics.manage",
          "inventory.read",
          "vip.settings",
          "product.read",
          "product.update",
          "selection.read",
          "selection.manage",
          "project.read",
          "aigc.use",
        ],
        roleCodes: [],
        csrfToken: "fixture",
      };
    if (path === "/my-workspace/appearance") {
      if (request.method() === "GET") state.appearanceReads++;
      if (request.method() === "POST") {
        if (state.fail)
          return route.fulfill({
            status: 500,
            json: { error: { message: "模拟保存失败" } },
          });
        const input = request.postDataJSON();
        if (state.conflict) {
          state.conflict = false;
          state.accounts.set(user, { mode: "dark", version: 2 });
        }
        if (input.version !== (state.accounts.get(user)?.version || 0))
          return route.fulfill({
            status: 409,
            json: { error: { message: "版本冲突" } },
          });
        state.accounts.set(user, {
          mode: input.mode,
          version: input.version + 1,
        });
      }
      data = state.accounts.get(user) || { mode: "dark", version: 0 };
    }
    if (path.startsWith("/aigc/")) {
      const payload =
        path === "/aigc/status"
          ? { ready: true }
          : path === "/aigc/state"
            ? {
                projects: [],
                detailProjects: [],
                digitalHumanProjects: [],
                works: [],
                tasks: [],
              }
            : path === "/aigc/templates"
              ? { items: [] }
              : [];
      return route.fulfill({ json: payload });
    }
    if (path === "/integrations/vip/status")
      data = {
        mode: "catalog",
        connections: [],
        runs: [],
        listing: { jobs: [] },
        compass: { probes: [] },
      };
    if (path === "/integrations/vip/catalog")
      data = { items: [], total: 0, page: 1, pageSize: 50 };
    if (path === "/my-workspace")
      data = {
        version: 0,
        note: "",
        todos: [],
        schedule: [],
        shortcuts: ["inventory"],
        available: [
          {
            id: "inventory",
            title: "库存明细",
            path: "/operations/vip/inventory",
            group: "运营",
            description: "查看库存",
          },
        ],
        defaults: { name: "个人工作台", description: "", tools: [] },
      };
    if (path === "/my-workspace/assistant")
      data = {
        ready: true,
        version: 0,
        state: "IDLE",
        messages: [],
        model: "openai/gpt-6.1-sol",
      };
    if (path === "/my-workspace/assistant/capabilities")
      data = {
        defaultModel: "openai/gpt-6.1-sol",
        models: [{ id: "openai/gpt-6.1-sol", name: "通用助手", vision: true }],
        imageModels: [],
      };
    if (path === "/my-workspace/assistant/desktop")
      data = { devices: [], tasks: [] };
    if (path === "/my-workspace/assistant/browser")
      data = { sessions: [], tasks: [], ready: false };
    if (path === "/my-workspace/activity")
      data = { items: [], serverTime: new Date().toISOString() };
    if (path.endsWith("/layout-preferences"))
      data = { preferences: null, revision: 0 };
    if (path.endsWith("/shared-view"))
      data = { view: { filters: {}, sort: null }, revision: 0 };
    if (path.endsWith("/revision")) data = { revision: "theme" };
    if (path.endsWith("/sync"))
      data = {
        revision: "theme",
        index: [1, 2, 3].map((id) => ({ id: String(id), token: "1" })),
        data: [
          {
            id: "1",
            xutiStyleNo: "填色保留",
            cellColors: { xutiStyleNo: "ORANGE" },
            extraFields: {
              "custom:brand": "供应商颜色",
              "custom:soft": "标准颜色",
              "custom:choice": "规范",
            },
          },
          {
            id: "2",
            xutiStyleNo: "无填色",
            cellColors: { xutiStyleNo: "NONE" },
          },
          {
            id: "3",
            xutiStyleNo: "白色文字",
            cellTextColors: { xutiStyleNo: "#ffffff" },
          },
        ],
      };
    if (path === "/inventory/summary")
      return route.fulfill({
        json: {
          data: [
            {
              id: "sku:1",
              styleNo: "THEME-01",
              skuCode: "000001",
              barcode: "001ABC",
              articleNo: "THEME-01-01",
              colorName: "橘色",
              sizeName: "M",
              physicalQty: 13,
              barcodeListingState: "LISTED",
              styleListingState: "LISTED",
            },
          ],
          page: 1,
          pageSize: 20,
          total: 1,
          totals: {
            physicalQty: 13,
            inTransitQty: 0,
            transferTransitQty: 0,
            incomingQty: 0,
          },
        },
      });
    await route.fulfill({ json: { data, total: 0 } });
  });
}
const mode = (page: Page, value: string) =>
  expect(page.locator("html")).toHaveAttribute("data-theme", value);
const openAccountMenu = async (page: Page) => {
  if (!(await page.locator(".account-dropdown").isVisible())) {
    await page.locator(".account-menu-trigger").click();
    await expect(page.locator(".account-dropdown")).toBeVisible();
  }
};

test("全站固定暗色（忽略历史亮色缓存），移除明暗开关且跨页保留助理草稿", async ({
  page,
  context,
}) => {
  const state = store();
  state.accounts.set("1", { mode: "light", version: 3 });
  await fixture(context, state);
  await page.addInitScript(() => {
    localStorage.setItem("xuti:appearance:guest", "light");
    localStorage.setItem("xuti:appearance:1", "light");
  });
  let finishAuth!: () => void;
  const authReady = new Promise<void>((resolve) => {
    finishAuth = resolve;
  });
  await page.route("**/api/v1/auth/me", async (route) => {
    await authReady;
    await route.fallback();
  });
  try {
    await page.goto("/my-workspace/?source=theme#core");
    await mode(page, "dark");
    await expect(
      page.getByRole("button", { name: /切换为.*色主题/ }),
    ).toHaveCount(0);
  } finally {
    finishAuth();
  }
  await expect(page.locator(".personal-workspace")).toBeVisible();
  await mode(page, "dark");
  await expect(page.getByText("专属 AI 工具")).toHaveCount(0);
  await page.screenshot({
    path: test.info().outputPath("soft-dark-workspace-dividers.png"),
    animations: "disabled",
  });
  await expect(page.getByLabel("经营分析任务")).toHaveCount(0);
  for (const path of [
    "/aigc/?view=studio#top",
    "/OPERATIONS/?platform=vip#tools",
  ]) {
    await page.goto(path);
    await expect(page.locator(".sidebar")).toBeVisible();
    await mode(page, "dark");
    await expect(
      page.getByRole("button", { name: /切换为.*色主题/ }),
    ).toHaveCount(0);
  }

  await page.goto("/operations/vip/integration");
  await mode(page, "dark");
  await openAccountMenu(page);
  await expect(page.locator(".account-dropdown .account-theme-section")).toHaveCount(0);
  await page.keyboard.press("Escape");

  await openCompanionMenu(page);
  await page.getByRole("button", { name: "文字对话", exact: true }).click();
  const assistant = page.getByRole("dialog", { name: /AI 个人助理/ });
  const draft = assistant.getByPlaceholder(/告诉我你想完成什么/);
  await draft.fill("跨页后继续编辑的草稿");
  await assistant.getByRole("button", { name: "关闭", exact: true }).click();
  const instance = await page.locator(".sidebar-assistant").elementHandle();
  for (const name of ["我的工作台", "AIGC", "运营中心"]) {
    await page
      .locator(".sidebar")
      .getByRole("link", { name, exact: true })
      .click();
    await mode(page, "dark");
    await expect(
      page.getByRole("button", { name: /切换为.*色主题/ }),
    ).toHaveCount(0);
    expect(await instance!.evaluate((element) => element.isConnected)).toBe(
      true,
    );
  }
  for (let index = 0; index < 3; index++) await page.goBack();
  await expect(page).toHaveURL(/\/operations\/vip\/integration$/);
  await mode(page, "dark");
  expect(state.writes).toEqual([]);
  await openCompanionMenu(page);
  await page.getByRole("button", { name: "文字对话", exact: true }).click();
  await expect(draft).toHaveValue("跨页后继续编辑的草稿");
  expect(await instance!.evaluate((element) => element.isConnected)).toBe(true);
});

test("协作入口、编辑抽屉、业务详情与系统设置均保持暗色且不出现明暗切换", async ({
  page,
  context,
}) => {
  test.setTimeout(120_000);
  const state = store();
  state.accounts.set("1", { mode: "dark", version: 3 });
  await fixture(context, state);
  await context.route("**/api/v1/auth/me", (route) =>
    route.fulfill({
      json: {
        data: {
          id: "1",
          displayName: "主题测试",
          username: "theme",
          permissions: [
            "project.read",
            "project.create",
            "sop.manage",
            "user.read",
            "role.read",
            "audit.read",
            "analytics.manage",
            "inventory.read",
            "vip.settings",
          ],
          roleCodes: ["SUPER_ADMIN"],
          csrfToken: "fixture",
        },
      },
    }),
  );
  await context.route("**/api/v1/projects/theme-project", (route) =>
    route.fulfill({
      json: {
        data: {
          id: "theme-project",
          name: "暗色项目详情",
          status: "DRAFT",
          document: { tasks: [], stages: [], attachments: [] },
          members: [],
        },
      },
    }),
  );
  await context.route("**/api/v1/project-tables/theme-table", (route) =>
    route.fulfill({
      json: {
        data: {
          id: "theme-table",
          name: "暗色表格详情",
          initialLayout: "empty",
          canEdit: false,
          canManage: false,
        },
      },
    }),
  );

  for (const path of [
    "/sops/?source=theme#top",
    "/projects",
    "/projects/theme-project",
    "/project-tables",
    "/project-tables/theme-table",
    "/operations/vip/inventory",
  ] as const) {
    await page.goto(path);
    await expect(page.locator(".sidebar")).toBeVisible({ timeout: 15_000 });
    await mode(page, "dark");
    await expect(
      page.locator(".topbar-actions").getByRole("button", { name: /切换为.*色主题/ }),
    ).toHaveCount(0);
    await openAccountMenu(page);
    await expect(page.locator(".account-dropdown .account-theme-section")).toHaveCount(0);
    await page.keyboard.press("Escape");
    if (path.startsWith("/sops")) {
      await expect(
        page.getByRole("heading", { name: "新建SOP", exact: true }),
      ).toBeVisible();
      await page.screenshot({
        path: test.info().outputPath("dark-sop-home.png"),
        animations: "disabled",
      });
    }
    if (path === "/operations/vip/inventory") {
      await expect(
        page.locator(".inventory-summary-table tr[data-row-key]"),
      ).toHaveCount(1);
      await page.screenshot({
        path: test.info().outputPath("reference-inventory-dark.png"),
        animations: "disabled",
      });
    }
  }
  await page.goto("/project-tables");
  await page.getByRole("button", { name: "新建表格", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "新建表格", exact: true });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "关闭", exact: true }).click();
  // 打开 SOP 面板延续暗色且保留未保存草稿
  await page.goto("/sops");
  await mode(page, "dark");
  await page.getByRole("button", { name: /新建 SOP$/ }).click();
  await mode(page, "dark");
  await expect(page.locator(".project-canvas")).toBeInViewport({ ratio: 0.9 });
  await page.screenshot({
    path: test.info().outputPath("dark-sop-editor.png"),
    animations: "disabled",
  });
  const sop = page.getByRole("dialog", { name: "新建 SOP", exact: true });
  await sop.getByRole("button", { name: "编辑设置", exact: true }).click();
  const settings = page.getByRole("dialog", { name: "编辑设置", exact: true });
  await settings.getByRole("textbox").first().fill("暗色编辑区的 SOP 草稿");
  await settings.getByRole("button", { name: "关闭", exact: true }).click();
  await expect(settings).not.toBeVisible();
  await mode(page, "dark");
  await sop.getByRole("button", { name: "编辑设置", exact: true }).click();
  await expect(settings.getByRole("textbox").first()).toHaveValue(
    "暗色编辑区的 SOP 草稿",
  );
  await settings.getByRole("button", { name: "关闭", exact: true }).click();
  await expect(settings).not.toBeVisible();
  await sop.getByRole("button", { name: "关闭", exact: true }).click();
  await mode(page, "dark");
  // 打开新建项目面板延续暗色且保留草稿
  await page.goto("/projects");
  await page.getByRole("button", { name: /新建项目$/ }).click();
  const project = page.getByRole("dialog", { name: "新建项目", exact: true });
  await mode(page, "dark");
  const projectName = project.getByPlaceholder("商品周上新");
  await projectName.fill("暗色编辑区的项目草稿");
  await mode(page, "dark");
  await expect(projectName).toHaveValue("暗色编辑区的项目草稿");
  await project.getByRole("button", { name: "关闭", exact: true }).click();
  await mode(page, "dark");
  for (const path of ["/users", "/roles", "/audit-logs", "/SETTINGS/ai/"]) {
    await page.goto(path);
    await expect(page.locator(".sidebar")).toBeVisible();
    await mode(page, "dark");
  }
  expect(state.writes).not.toContain("/my-workspace/appearance");
});

test("手机端全站固定暗色，工作台和详情助理弹窗适配屏幕", async ({
  page,
  context,
}) => {
  const state = store();
  state.accounts.set("1", { mode: "light", version: 1 });
  await fixture(context, state);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/my-workspace");
  await mode(page, "dark");
  await expect(
    page.getByRole("button", { name: /切换为.*色主题/ }),
  ).toHaveCount(0);
  await expect(page.locator(".personal-workspace")).toBeVisible();
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(391);
  await page.screenshot({
    path: test.info().outputPath("forced-dark-workspace-mobile.png"),
    fullPage: true,
  });
  await openPersonalAssistant(page);
  const dialog = page.getByRole("dialog", { name: /AI 个人助理/ });
  await expect(
    dialog.getByRole("button", { name: "开始语音对话", exact: true }),
  ).toBeVisible();
  expect((await dialog.boundingBox())!.width).toBeLessThanOrEqual(390.05);
  await dialog.getByRole("button", { name: "关闭", exact: true }).click();
  expect(state.writes).toEqual([]);

  await page.goto("/operations/vip/integration");
  await mode(page, "dark");
  await page.screenshot({
    path: test.info().outputPath("dark-mobile.png"),
    fullPage: true,
  });
  await openCompanionMenu(page);
  await page.getByRole("button", { name: "文字对话", exact: true }).click();
  await expect(
    dialog.getByRole("button", { name: "开始语音对话", exact: true }),
  ).toBeVisible();
  expect((await dialog.boundingBox())!.width).toBeLessThanOrEqual(390.05);
  await dialog.getByRole("button", { name: "关闭", exact: true }).click();
});

test("所有协作表格固定暗色并保留用户填色和文字", async ({
  page,
  context,
}) => {
  const state = store();
  state.accounts.set("1", { mode: "dark", version: 3 });
  await fixture(context, state);
  for (const endpoint of [
    "/product-archive-table",
    "/project-tables/color-table",
  ]) {
    await context.route(`**/api/v1${endpoint}`, (route) =>
      route.fulfill({
        json: {
          data: {
            id: "color-table",
            name: "暗色协作表格",
            initialLayout: "selection",
            canEdit: true,
            canManage: true,
          },
        },
      }),
    );
  }
  const cells = page.locator('td[data-selection-column="xutiStyleNo"]');
  for (const path of [
    "/style-selections",
    "/products",
    "/project-tables/color-table",
  ]) {
    await page.goto(path);
    await expect(cells).toHaveCount(3);
    await mode(page, "dark");
    await expect(cells.nth(0)).toHaveCSS(
      "background-color",
      "rgb(255, 241, 231)",
    );
    await expect(cells.nth(0)).toHaveCSS("color", "rgb(39, 44, 61)");
    await expect(cells.nth(2)).toHaveCSS("color", "rgb(255, 255, 255)");
    await page.screenshot({
      path: test.info().outputPath(`dark${path.replaceAll("/", "-")}.png`),
    });
  }
  expect(state.writes).not.toContain("/my-workspace/appearance");
});

test("暗色协作表格和库存表头保留预设标签及选项原色系", async ({
  page,
  context,
}) => {
  const state = store();
  await fixture(context, state);
  const preferences = selectionLayoutSchema.parse({
    columns: [
      { key: "xutiStyleNo", label: "款号", width: 120, type: "text" },
      {
        key: "custom:brand",
        label: "品牌标签",
        width: 120,
        custom: true,
        type: "tags",
        tagConfig: {
          allowCustom: true,
          multiple: true,
          max: 30,
          order: "selection",
          color: "blue",
        },
      },
      {
        key: "custom:soft",
        label: "配套标签",
        width: 120,
        custom: true,
        type: "tags",
        tagConfig: {
          allowCustom: true,
          multiple: true,
          max: 30,
          order: "selection",
          color: "green",
        },
      },
      {
        key: "custom:choice",
        label: "核对",
        width: 120,
        custom: true,
        type: "single",
        options: ["规范", "不规范"],
      },
    ],
  });
  await page.route("**/api/v1/style-selections/layout-preferences**", (route) =>
    route.fulfill({
      json: { data: { preferences, revision: 1, canEditShared: false } },
    }),
  );
  await page.goto("/style-selections");
  await mode(page, "dark");
  const blue = page
    .locator('td[data-selection-column="custom:brand"] .ant-tag')
    .first();
  const green = page
    .locator('td[data-selection-column="custom:soft"] .ant-tag')
    .first();
  await expect(blue).toBeVisible();
  await expect(green).toBeVisible();
  await page.screenshot({
    path: test.info().outputPath("dark-tags.png"),
  });
  await page.goto("/operations/vip/inventory");
  await mode(page, "dark");
  await expect(
    page.locator(".inventory-summary-table .ant-tag-blue").first(),
  ).toBeVisible();
});
