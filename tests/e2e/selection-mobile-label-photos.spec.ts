import { test, expect } from "@playwright/test";
import { randomUUID } from "node:crypto";

test("mobile capture saves wash label photos independently without a color", async ({
  page,
}) => {
  await page.goto("/");
  await page.getByLabel("用户名", { exact: true }).fill("admin");
  await page
    .getByLabel("密码", { exact: true })
    .fill(process.env.E2E_PASSWORD!);
  await page.getByRole("button", { name: "进入工作台" }).click();
  await expect(page.getByRole("heading", { name: /欢迎回来/ })).toBeVisible();

  await page.goto("/mobile/style-photos");
  await page.getByRole("button", { name: "新增款式" }).click();
  await expect(
    page.getByRole("dialog", { name: "补充款号与颜色" }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);

  const styleId = new URL(page.url()).searchParams.get("id");
  expect(styleId).toBeTruthy();
  const labelSection = page.locator("#mobile-label-photos");
  await expect(
    labelSection.getByRole("heading", { name: /洗唛\/吊牌图/ }),
  ).toBeVisible();
  await expect(
    labelSection.getByRole("button", { name: "拍照上传" }),
  ).toBeEnabled();
  await expect(
    page
      .locator(".mobile-photo-current")
      .getByRole("button", { name: "拍照上传" }),
  ).toBeDisabled();

  const chooser = page.waitForEvent("filechooser");
  await labelSection.getByRole("button", { name: "相册选择" }).click();
  await (
    await chooser
  ).setFiles({
    name: "wash-label.png",
    mimeType: "image/png",
    buffer: Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jz1sAAAAASUVORK5CYII=",
      "base64",
    ),
  });
  await expect(labelSection.getByAltText("洗唛/吊牌图")).toHaveCount(1);
  const row = await page.evaluate(
    async (id) =>
      (await (await fetch("/api/v1/style-selections/" + id)).json()).data,
    styleId,
  );
  expect(row.images).toHaveLength(0);
  expect(row.labelImages).toHaveLength(1);
  expect(row.labelImages[0].color).toBe("");
});

test("手机颜色标签改名保留图片，并拒绝覆盖其他人新上传的图片", async ({
  page,
}) => {
  await page.setViewportSize({ width: 393, height: 852 });
  await page.goto("/");
  await page.getByLabel("用户名", { exact: true }).fill("admin");
  await page
    .getByLabel("密码", { exact: true })
    .fill(process.env.E2E_PASSWORD!);
  await page.getByRole("button", { name: "进入工作台" }).click();
  await expect(page.getByRole("heading", { name: /欢迎回来/ })).toBeVisible();
  const me = (await (await page.request.get("/api/v1/auth/me")).json()).data;
  const headers = {
    "X-CSRF-Token": me.csrfToken,
    Origin: "http://127.0.0.1:5174",
  };
  const images = ["粉色", "粉色", "黑色"].map((color, index) => ({
    id: randomUUID(),
    color,
    url: `https://example.test/color-${index}.png`,
  }));
  const labelImages = [
    { id: randomUUID(), color: "", url: "https://example.test/wash-label.png" },
  ];
  const created = await page.request.post("/api/v1/style-selections", {
    headers: { ...headers, "Idempotency-Key": randomUUID() },
    data: {
      xutiStyleNo: "MOBILE-COLOR-QA",
      color: "粉色/黑色",
      images,
      labelImages,
      material: "颜色编辑测试材质",
    },
  });
  expect(created.ok()).toBe(true);
  const id = (await created.json()).data.id;
  await page.route("https://example.test/**", (route) =>
    route.fulfill({
      contentType: "image/png",
      body: Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jz1sAAAAASUVORK5CYII=",
        "base64",
      ),
    }),
  );
  await page.goto(`/mobile/style-photos?id=${id}`);
  const tags = page.locator(".mobile-photo-colors");
  await expect(
    tags.getByRole("button", { name: "粉色 · 2 张", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  await tags
    .getByRole("button", { name: "修改颜色 粉色", exact: true })
    .click();
  const dialog = page.getByRole("dialog", { name: "修改颜色标签" });
  const name = dialog.getByLabel("颜色名称", { exact: true });
  await name.fill("黑色");
  await dialog.getByRole("button", { name: "保存颜色" }).click();
  await expect(
    dialog.getByText("该款已有此颜色，请使用不同名称"),
  ).toBeVisible();
  await name.fill("");
  await dialog.getByRole("button", { name: "保存颜色" }).click();
  await expect(dialog.getByText("请填写颜色名称")).toBeVisible();
  await name.fill("粉/白");
  await dialog.getByRole("button", { name: "保存颜色" }).click();
  await expect(
    dialog.getByText(
      "单个颜色名称不能包含 /，请在编辑款号 / 颜色中添加多种颜色",
    ),
  ).toBeVisible();
  await name.fill("未保存颜色");
  await dialog.getByRole("button", { name: "关闭", exact: true }).click();
  await expect(
    tags.getByRole("button", { name: "粉色 · 2 张", exact: true }),
  ).toBeVisible();
  await tags
    .getByRole("button", { name: "修改颜色 粉色", exact: true })
    .click();
  await name.fill(" 藕粉 ");
  await dialog.getByRole("button", { name: "保存颜色" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(
    tags.getByRole("button", { name: "藕粉 · 2 张", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  let saved = (
    await (await page.request.get(`/api/v1/style-selections/${id}`)).json()
  ).data;
  expect(saved.color).toBe("藕粉/黑色");
  expect(saved.images).toEqual(
    images.map((image) =>
      image.color === "粉色" ? { ...image, color: "藕粉" } : image,
    ),
  );
  expect(saved.labelImages).toEqual(labelImages);
  expect(saved.material).toBe("颜色编辑测试材质");
  await page.reload();
  await tags
    .getByRole("button", { name: "修改颜色 藕粉", exact: true })
    .click();
  const concurrentImage = {
    id: randomUUID(),
    color: "藕粉",
    url: "https://example.test/concurrent.png",
  };
  const appended = await page.request.post(
    `/api/v1/style-selections/${id}/photos`,
    {
      headers: { ...headers, "Idempotency-Key": randomUUID() },
      data: { action: "add", image: concurrentImage },
    },
  );
  expect(appended.ok()).toBe(true);
  await name.fill("豆沙粉");
  await dialog.getByRole("button", { name: "保存颜色" }).click();
  await expect(dialog.getByText(/记录已被其他人修改/)).toBeVisible();
  saved = (
    await (await page.request.get(`/api/v1/style-selections/${id}`)).json()
  ).data;
  expect(saved.color).toBe("藕粉/黑色");
  expect(saved.images).toHaveLength(4);
  expect(saved.images).toContainEqual(concurrentImage);
  await dialog.getByRole("button", { name: "关闭", exact: true }).click();
  await expect(
    tags.getByRole("button", { name: "藕粉 · 3 张", exact: true }),
  ).toBeVisible();
  await tags
    .getByRole("button", { name: "修改颜色 藕粉", exact: true })
    .click();
  await name.fill("豆沙粉");
  await dialog.getByRole("button", { name: "保存颜色" }).click();
  await expect(
    tags.getByRole("button", { name: "豆沙粉 · 3 张", exact: true }),
  ).toBeVisible();
  saved = (
    await (await page.request.get(`/api/v1/style-selections/${id}`)).json()
  ).data;
  expect(saved.images).toHaveLength(4);
  expect(saved.images.map((image: any) => image.id)).toEqual([
    ...images.map((image) => image.id),
    concurrentImage.id,
  ]);
  expect(saved.labelImages).toEqual(labelImages);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
});

test("手机供应商颜色改名仅更新旧图片，保留标准颜色与受保护关联", async ({ page }) => {
  await page.setViewportSize({ width: 393, height: 852 });
  const images = [
    { id: "legacy", color: "粉色", url: "https://example.test/legacy.png" },
    { id: "standard", color: "粉色", url: "https://example.test/standard.png", colorFieldKey: "custom:standard" },
    { id: "private", color: "粉色", url: "https://example.test/private.png", colorFieldKey: "protected" },
  ];
  const row = {
    id: "123", xutiStyleNo: "LINKED-COLOR-TEST", color: "粉色/黑色", images,
    labelImages: [], extraFields: { "custom:standard": "粉色" },
    updatedAt: "2026-10-11T00:00:00.000Z", defaultCellAccess: "edit",
  };
  const patches: Record<string, any>[] = [];
  await page.route("https://example.test/**", route => route.fulfill({
    contentType: "image/png",
    body: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jz1sAAAAASUVORK5CYII=", "base64"),
  }));
  await page.route("**/api/v1/**", async route => {
    const request = route.request(), path = new URL(request.url()).pathname;
    let data: unknown = [];
    if (path.endsWith("/auth/me")) data = {
      id: "7", displayName: "图片关联测试", roleCodes: [], csrfToken: "fixture",
      permissions: ["selection.read", "selection.manage"],
    };
    if (path.endsWith("/style-selections/123")) {
      if (request.method() === "PATCH") {
        const body = request.postDataJSON();
        patches.push(body);
        Object.assign(row, body, { updatedAt: "2026-10-11T00:00:01.000Z" });
      }
      data = row;
    }
    await route.fulfill({ json: { data } });
  });
  await page.goto("/mobile/style-photos?id=123");
  await page.getByRole("button", { name: "修改颜色 粉色", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "修改颜色标签" });
  await dialog.getByLabel("颜色名称", { exact: true }).fill("藕粉");
  await dialog.getByRole("button", { name: "保存颜色", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  expect(patches).toHaveLength(1);
  expect(patches[0].color).toBe("藕粉/黑色");
  expect(patches[0].images).toEqual([
    { ...images[0], color: "藕粉" }, images[1], images[2],
  ]);
  expect(patches[0]).not.toHaveProperty("extraFields");
  await expect(page.locator(".mobile-photo-colors").getByRole("button", { name: "藕粉 · 1 张", exact: true })).toHaveAttribute("aria-pressed", "true");
});

for (const mode of ["readonly", "protected"] as const) {
  test(`手机颜色标签 ${mode} 权限不显示改名按钮`, async ({ page }) => {
    await page.route("**/api/v1/**", (route) => {
      const path = new URL(route.request().url()).pathname;
      const data = path.endsWith("/auth/me")
        ? {
            id: "1",
            displayName: "权限测试",
            roleCodes: [],
            csrfToken: "fixture",
            permissions:
              mode === "readonly"
                ? ["selection.read"]
                : ["selection.read", "selection.manage"],
          }
        : path.endsWith("/style-selections/123")
          ? {
              id: "123",
              xutiStyleNo: "PROTECTED-TEST",
              color: "粉色",
              images: [],
              labelImages: [],
              updatedAt: "2026-10-05T00:00:00.000Z",
              ...(mode === "protected"
                ? {
                    cellAccess: { color: "read", images: "edit" },
                    defaultCellAccess: "edit",
                  }
                : {}),
            }
          : [];
      return route.fulfill({ json: { data } });
    });
    await page.goto("/mobile/style-photos?id=123");
    await expect(
      page
        .locator(".mobile-photo-colors")
        .getByRole("button", { name: "粉色 · 0 张", exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "修改颜色 粉色", exact: true }),
    ).toHaveCount(0);
  });
}

test("手机拍图遇到瞬时 503 自动幂等重试成功，持续失败时置顶提醒并拦截误切下一款", async ({ page }) => {
  await page.setViewportSize({ width: 393, height: 852 });
  const row: Record<string, any> = {
    id: "176",
    xutiStyleNo: "XFW28-32233L",
    color: "黑色",
    images: [],
    labelImages: [],
    updatedAt: "2026-12-12T00:00:00.000Z",
    defaultCellAccess: "edit",
  };
  let uploadCalls = 0;
  let forceFail = false;
  const uploadKeys: string[] = [];
  await page.route("**/api/v1/**", async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path.endsWith("/auth/me")) {
      return route.fulfill({
        json: {
          data: {
            id: "1",
            displayName: "拍图测试",
            roleCodes: [],
            csrfToken: "fixture",
            permissions: ["selection.read", "selection.manage"],
          },
        },
      });
    }
    if (path.endsWith("/style-selections/images") && request.method() === "POST") {
      uploadCalls++;
      uploadKeys.push(request.headers()["idempotency-key"] || "");
      if (forceFail || uploadCalls === 1) {
        return route.fulfill({
          status: 503,
          json: { error: { message: "服务暂时不可用，请重试" } },
        });
      }
      return route.fulfill({
        json: { data: { url: "https://example.test/uploaded-1.png" } },
      });
    }
    if (path.endsWith("/style-selections/176/photos") && request.method() === "POST") {
      const body = request.postDataJSON();
      row.images = [...row.images, body.image];
      return route.fulfill({ json: { data: { ...row } } });
    }
    if (path.endsWith("/style-selections/176/photo-next")) {
      return route.fulfill({ json: { data: { ...row, id: "177", xutiStyleNo: "XFW28-32231L" } } });
    }
    if (path.endsWith("/style-selections/176")) {
      return route.fulfill({ json: { data: { ...row } } });
    }
    return route.fulfill({ json: { data: [], total: 0 } });
  });
  await page.route("https://example.test/**", (route) =>
    route.fulfill({
      contentType: "image/png",
      body: Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jz1sAAAAASUVORK5CYII=",
        "base64",
      ),
    }),
  );

  await page.goto("/mobile/style-photos?id=176");
  const currentSection = page.locator(".mobile-photo-current");
  await expect(currentSection.getByRole("button", { name: "相册选择" })).toBeEnabled();

  // 第 1 次遇到 503，自动复用同一 Idempotency-Key 重试后成功
  const pngBuffer = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jz1sAAAAASUVORK5CYII=",
    "base64",
  );
  let chooser = page.waitForEvent("filechooser");
  await currentSection.getByRole("button", { name: "相册选择" }).click();
  await (await chooser).setFiles({ name: "retry-ok.png", mimeType: "image/png", buffer: pngBuffer });
  await expect(page.locator(".mobile-photo-colors").getByRole("button", { name: "黑色 · 1 张", exact: true })).toBeVisible();
  expect(uploadCalls).toBe(2);
  expect(uploadKeys[0]).toBeTruthy();
  expect(uploadKeys[0]).toBe(uploadKeys[1]);

  // 持续失败时：页面顶部展示失败告警，点击「完成本款 · 下一款」弹出防漏切款确认框
  forceFail = true;
  chooser = page.waitForEvent("filechooser");
  await currentSection.getByRole("button", { name: "相册选择" }).click();
  await (await chooser).setFiles({ name: "always-fail.png", mimeType: "image/png", buffer: pngBuffer });
  const failedAlert = page.locator(".mobile-photo-failed");
  await expect(failedAlert).toBeVisible();
  await expect(failedAlert.getByText(/XFW28-32233L/)).toBeVisible();

  await page.getByRole("button", { name: "完成本款 · 下一款" }).click();
  await expect(page.getByRole("dialog", { name: "当前款式有图片未上传成功" })).toBeVisible();
  await page.getByRole("button", { name: "留下重试" }).click();
  expect(new URL(page.url()).searchParams.get("id")).toBe("176");
});
