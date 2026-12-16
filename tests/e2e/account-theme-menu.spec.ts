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

  // 2. 固定暗色页面：顶栏与账号下拉面板内均不显示明暗主题切换
  await page.goto("/operations?platform=vip");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await page.locator(".account-menu-trigger").click();
  await expect(page.locator(".account-dropdown")).toBeVisible();
  await expect(page.locator(".account-dropdown .account-theme-section")).toHaveCount(0);
});
