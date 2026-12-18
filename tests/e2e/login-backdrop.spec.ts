import { expect, test } from "@playwright/test";

test("登录页默认暗色且移除主题切换，每次进入随机换背景且表单重试保持同一款", async ({ page }) => {
  await page.route("**/api/v1/auth/me", route =>
    route.fulfill({ status: 401, json: {} }),
  );
  await page.route("**/api/v1/auth/login", route =>
    route.fulfill({ status: 401, json: { error: { message: "用户名或密码有误" } } }),
  );
  await page.addInitScript(() => {
    localStorage.setItem("xuti:appearance:guest", "light");
    localStorage.setItem("xuti.workspace.backdrop.v2:guest", "horizon");
  });
  await page.goto("/");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await expect(page.getByRole("button", { name: /切换为.*色主题/ })).toHaveCount(0);
  const backdrop = page.locator(".login .workspace-future-backdrop");
  await expect(backdrop).toHaveCSS("filter", "none");
  const scenes = /^(ripple|lattice|horizon|pulse)$/;
  await expect(backdrop).toHaveAttribute("data-backdrop-id", scenes);
  await expect(backdrop.locator("canvas").first()).toBeVisible();
  await expect(page.locator(".login video")).toHaveCount(0);
  const initial = await backdrop.getAttribute("data-backdrop-id");
  await page.getByLabel("用户名", { exact: true }).fill("fixture");
  await page.getByLabel("密码", { exact: true }).fill("fixture");
  await page.getByRole("checkbox", { name: "保持登录 30 天" }).check();
  await page.getByRole("button", { name: "进入工作台" }).click();
  await expect(page.getByText("用户名或密码有误")).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await expect(backdrop).toHaveAttribute("data-backdrop-id", initial!);
  await page.setViewportSize({ width: 360, height: 740 });
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await expect(page.getByRole("button", { name: /切换为.*色主题/ })).toHaveCount(0);
  await expect(backdrop).toHaveAttribute("data-backdrop-id", scenes);
  await expect(backdrop).not.toHaveAttribute("data-backdrop-id", initial!);
  await expect(page.getByRole("button", { name: "进入工作台" })).toBeInViewport();
  expect(await page.evaluate(() => localStorage.getItem("xuti.workspace.backdrop.v2:guest"))).toBe("horizon");
});
