import { test, expect } from "@playwright/test";

test("小序订阅优先保留普通会话，无中转站也能往返桌面并关闭", async ({
  page,
}) => {
  test.skip(!process.env.COMPASS_MAIL_KEY, "需要本地隔离库的测试加密密钥");

  const login = await page.request.post("/api/v1/auth/login", {
    data: { username: "admin", password: process.env.E2E_PASSWORD },
  });
  await expect(login).toBeOK();
  await page.addInitScript(() => {
    const w = window as any;
    w.xutiDesktop = {
      version: "1.17.0",
      subscriptionOptions: true,
      subscriptionStreaming: true,
      subscriptionEngines: true,
    };
    const bus = new EventTarget();
    w.calls = [];
    Object.assign(w.chrome || (w.chrome = {}), {
      webview: {
        addEventListener: bus.addEventListener.bind(bus),
        removeEventListener: bus.removeEventListener.bind(bus),
        postMessage: (request: any) => {
          const engine = "codex";
          const data =
            request.action === "engine-list"
              ? {
                  runtimes: [{ engine, state: "就绪", version: "0.178.0" }],
                  accounts: [
                    {
                      engine,
                      profile: "test",
                      label: "测试订阅",
                      status: "已登录",
                      busy: false,
                    },
                    {
                      engine: "antigravity",
                      profile: "second",
                      label: "策划",
                      status: "已登录",
                      busy: false,
                    },
                  ],
                }
              : request.action === "engine-chat"
                ? {
                    success: request.profile === "second",
                    recorded: true,
                    text: JSON.stringify({
                      text: "订阅回答已送达",
                      schedules: [],
                      tools: [],
                    }),
                  }
                : {};
          if (request.action === "engine-chat") w.calls.push(request);
          queueMicrotask(() =>
            bus.dispatchEvent(
              new MessageEvent("message", {
                data: {
                  channel: "xuti-desktop",
                  id: request.id,
                  ok: true,
                  data,
                },
              }),
            ),
          );
        },
      },
    });
  });
  await page.goto("/my-workspace");
  const picker = page.locator(".assistant-model-picker:visible").first();
  await expect(picker).toBeVisible({ timeout: 30000 });
  const openEngines = async () => {
    await picker.click();
    const menuItem = page.locator(".assistant-model-dropdown:visible").getByText("多引擎 · 订阅账号");
    if (await menuItem.isVisible().catch(() => false)) {
      await menuItem.click();
    }
  };
  await page.getByRole("button", { name: "展开输入框" }).first().click();
  const input = page
    .locator(".assistant-compose:visible textarea:visible")
    .first();
  await input.fill("写一句春季宣传文案");
  await openEngines();
  await page.locator(".xe-priority .ant-select").click();
  await page
    .locator(".ant-select-item-option-content")
    .getByText("第二订阅 · Antigravity · 策划")
    .click();
  await page.getByRole("button", { name: "设为小序首选" }).click();
  await expect(picker).toContainText("Codex", { timeout: 10000 });
  await expect(picker).toContainText("自动", { timeout: 10000 });
  await expect(picker).toHaveClass(/is-subscription-pill/);
  await expect(input).toHaveValue("写一句春季宣传文案");
  await input.press("Enter");
  await expect(
    page.getByText("订阅回答已送达", { exact: true }).first(),
  ).toBeVisible({ timeout: 20000 });
  const calls = await page.evaluate(() => (window as any).calls);
  expect(calls.map((c: any) => c.profile)).toEqual(["test", "second"]);
  expect(calls.at(-1)).toMatchObject({
    profile: "second",
    previous: "",
    format: "text",
    search: "off",
  });
  expect(calls.at(-1).material).toContain("写一句春季宣传文案");
  await openEngines();
  await page.getByRole("button", { name: "关闭订阅优先" }).click();
  await expect(picker).not.toHaveClass(/is-subscription-pill/);
});
