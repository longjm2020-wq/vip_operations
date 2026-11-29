import { test, expect, type Page } from "@playwright/test";
import {
  aiFeatures,
  type AiManagementRow,
} from "../../packages/contracts/src/ai-management.js";

async function fixture(page: Page, superAdmin = true, withHistory = false) {
  const changes: Record<string, unknown>[] = [],
    connectionChanges: Record<string, unknown>[] = [],
    verifications: string[] = [],
    sessions: string[] = [];
  const connection = {
    enabled: true,
    model: "openai/gpt-6.1-sol",
    encryptionReady: true,
    apiKeyConfigured: true,
    verifiedAt: null as string | null,
  };
  const usage = {
    requests: 0,
    succeeded: 0,
    failed: 0,
    unknown: 0,
    inputTokens: null,
    outputTokens: null,
    totalTokens: null,
    amounts: [],
    firstRecordedAt: null,
    lastSuccessAt: null,
    lastModel: null,
    lastError: null,
  };
  const currentFeatures = aiFeatures;
  const features: AiManagementRow[] = currentFeatures.map((f) => ({
    ...f,
    model: f.kind === "fixed" ? "浏览器服务" : "openai/gpt-6.1-sol",
    selection: "",
    revision: 0,
    source:
      f.kind === "realtime"
        ? "阿里云百炼 · 北京业务空间 / WebRTC"
        : "OpenRouter · https://openrouter.ai/api/v1",
    status: f.kind === "fixed" ? "local" : "configured",
    statusText: f.kind === "fixed" ? "浏览器支持" : "已配置；当前型号待验证",
    choices: [
      {
        value: "",
        label: "系统默认",
        available: true,
        source: "OpenRouter",
        boundary: "默认",
      },
      {
        value: "fixture-b",
        label: "视觉模型 B",
        available: true,
        source: "OpenRouter",
        boundary: "图片和结构化输出",
      },
    ],
    mode:
      f.kind === "fixed"
        ? "fixed"
        : f.group === "语音"
          ? "voice"
          : f.kind === "external"
            ? "aigc"
            : "select",
    usage: { ...usage },
    usageNote: "只统计供应商真实回执；未返回的消耗为未知。",
  }));
  await page.addInitScript(() => {
    Object.defineProperty(navigator.mediaDevices, "getUserMedia", {
      value: () => {
        throw new Error("Settings must not start the microphone");
      },
    });
  });
  await page.route("**/api/v1/**", async (route) => {
    const req = route.request(),
      url = new URL(req.url()),
      path = url.pathname.replace("/api/v1", "");
    let data: unknown = [];
    if (path.includes("/sessions")) sessions.push(path);
    if (path === "/auth/me")
      data = {
        id: "1",
        username: "test",
        displayName: "管理测试",
        roleCodes: superAdmin ? ["SUPER_ADMIN"] : ["ADMIN"],
        permissions: [
          "analytics.manage",
          "analytics.read",
          "product.read",
          "aigc.use",
          "aigc.manage",
        ],
        csrfToken: "fixture",
      };
    if (path === "/my-workspace/appearance")
      data = { version: 0, mode: "dark" };
    if (path === "/my-workspace")
      data = {
        version: 0,
        note: "",
        todos: [],
        schedule: [],
        shortcuts: [],
        available: [],
        defaults: { name: "工作台", description: "", tools: [] },
      };
    if (path === "/my-workspace/content") data = { items: [], hasMore: false };
    if (path === "/my-workspace/activity")
      data = { items: [], serverTime: new Date().toISOString() };
    if (path === "/my-workspace/assistant")
      data = {
        ready: true,
        model: "openai/gpt-6.1-sol",
        version: 0,
        state: "IDLE",
        error: "",
        messages: [],
      };
    if (path === "/my-workspace/assistant/memory")
      data = { version: 0, entries: [] };
    if (path === "/my-workspace/assistant/desktop")
      data = { devices: [], tasks: [] };
    if (path === "/my-workspace/assistant/voice")
      data = {
        ready: false,
        enabled: false,
        model: "openai/gpt-audio",
        voice: "coral",
        canManage: true,
        version: 0,
        maxSeconds: 25,
        assistantReady: true,
        encryptionReady: true,
        apiKeyConfigured: false,
      };
    if (path === "/my-workspace/assistant/realtime")
      data = {
        provider: "openai",
        enabled: false,
        ready: false,
        voice: "marin",
        canManage: true,
        version: 0,
        encryptionReady: true,
        apiKeyConfigured: false,
        verifiedAt: null,
        error: "",
      };
    if (path === "/analytics/compass/ai-settings") {
      if (req.method() === "POST") {
        const input = req.postDataJSON();
        connectionChanges.push(input);
        connection.enabled = input.enabled;
        if (input.clearKey) {
          connection.apiKeyConfigured = false;
          connection.verifiedAt = null;
        }
      }
      data = connection;
    }
    if (path === "/analytics/compass/ai-test") {
      verifications.push(path);
      connection.verifiedAt = new Date().toISOString();
      data = { model: connection.model };
    }
    if (path === "/ai-model-management/smart")
      data = {
        settings: {
          enabled: true,
          preset: "balanced",
          weights: { stability: 30, price: 25, speed: 20, quality: 25 },
          filterPolicy: { hideShielded: true, requireLiveStats: false, minSuccessRate: 80, minScore: 60, maxPriceMultiplier: 3 },
          rolePolicies: {},
          channelOverrides: [],
          version: 1,
        },
        encryptionReady: true,
        stations: [],
        models: [],
        roleAllocations: [],
        summary: { activeChannels: 0, shieldedChannels: 0, recommendedModels: 0, shieldedModels: 0 },
        generatedAt: new Date().toISOString(),
      };
    if (path === "/ai-model-management") {
      if (req.method() === "POST") {
        const input = req.postDataJSON();
        changes.push(input);
        const row = features.find((f) => f.id === input.feature)!;
        row.selection = input.model;
        row.model = "provider/vision-b";
        row.revision++;
        data = { revision: row.revision };
      } else
        data = {
          features,
          historicalUsage: withHistory
            ? [
                {
                  id: "mastra_team",
                  name: "Mastra 智能体团队",
                  usage: {
                    ...usage,
                    requests: 1,
                    totalTokens: 25,
                    amounts: [{ unit: "USD", amount: 0.2 }],
                  },
                },
              ]
            : [],
          days: Number(url.searchParams.get("days")),
          generatedAt: new Date().toISOString(),
          recordingSince: "2026-11-08T00:00:00Z",
          catalogNotice: "目录列出不代表密钥均能调用；未知用量不记为零。",
        };
    }
    await route.fulfill({ json: { data } });
  });
  return { changes, sessions, connectionChanges, verifications };
}

test("AgentAI separates saving, catalog access and model verification without changing defaults", async ({
  page,
}) => {
  const existing = await fixture(page);
  const calls: string[] = [];
  let saved: Record<string, unknown> | undefined;
  let status: any = {
    enabled: false,
    endpoint: "https://agentai.token6688.com/v1",
    apiKeyConfigured: false,
    encryptionReady: true,
    verifiedAt: null,
    errorNote: "",
    version: 0,
    catalogAt: null,
    models: [
      {
        id: "agentai/test-chat",
        model: "test-chat",
        name: "Test Chat",
        type: "chat",
        available: true,
        vision: false,
        parameters: [],
        chatVerifiedAt: null,
        toolsVerifiedAt: null,
        structuredVerifiedAt: null,
      },
    ],
  };
  await page.route("**/api/v1/ai-model-management/agentai**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (route.request().method() === "POST") {
      calls.push(path);
      if (path.endsWith("/sync"))
        status = {
          ...status,
          verifiedAt: new Date().toISOString(),
          catalogAt: new Date().toISOString(),
        };
      else if (path.endsWith("/test")) {
        expect(route.request().postDataJSON()).toEqual({
          model: "agentai/test-chat",
          capability: "chat",
        });
        status = {
          ...status,
          models: [
            { ...status.models[0], chatVerifiedAt: new Date().toISOString() },
          ],
        };
      } else {
        saved = route.request().postDataJSON();
        status = {
          ...status,
          version: 1,
          enabled: true,
          apiKeyConfigured: true,
        };
      }
    }
    await route.fulfill({ json: { data: status } });
  });
  await page.goto("/settings/ai");
  await page.getByRole("button", { name: /智选与连接配置/ }).click();
  await page.getByRole("tab", { name: "AgentAI 连接", exact: true }).click();
  const drawer = page.getByRole("dialog", {
    name: "AgentAI 模型连接",
    exact: true,
  });
  await drawer.getByRole("switch", { name: "启用 AgentAI" }).click();
  await drawer
    .getByLabel("API Key", { exact: true })
    .fill("sk-fixture-not-a-secret");
  await drawer.getByRole("button", { name: "保存连接", exact: true }).click();
  await expect(
    drawer.getByRole("button", { name: "同步模型目录", exact: true }),
  ).toBeEnabled();
  await expect(drawer.getByLabel("API Key", { exact: true })).toHaveValue("");
  expect(saved).toMatchObject({
    apiKey: "sk-fixture-not-a-secret",
    enabled: true,
    version: 0,
  });
  expect(calls).toHaveLength(1);
  await expect(
    drawer.getByRole("button", { name: "验证聊天", exact: true }),
  ).toBeDisabled();
  await drawer
    .getByRole("button", { name: "同步模型目录", exact: true })
    .click();
  await expect(
    drawer.getByText("密钥和模型目录已接通", { exact: true }),
  ).toBeVisible();
  await drawer.getByRole("button", { name: "验证聊天", exact: true }).click();
  await expect(
    drawer.getByRole("button", { name: "✓ 聊天", exact: true }),
  ).toBeVisible();
  await expect(
    drawer.getByRole("button", { name: "验证工具", exact: true }),
  ).toBeVisible();
  expect(calls).toHaveLength(3);
  expect(existing.changes).toEqual([]);
  expect(existing.connectionChanges).toEqual([]);
});

test("Bailian chat copies a saved connection without changing the default and verifies only on request", async ({
  page,
}) => {
  const existing = await fixture(page);
  let value: any = {
    enabled: false,
    workspaceId: "",
    model: "deepseek-v4.1-flash-1017",
    endpoint: "",
    apiKeyConfigured: false,
    encryptionReady: true,
    verifiedAt: null,
    errorNote: "",
    version: 0,
    reuseAvailable: true,
    reuseWorkspaceId: "ws-fixture12345678",
  };
  let saved: any,
    calls = 0;
  await page.route(
    "**/api/v1/ai-model-management/bailian-chat",
    async (route) => {
      if (route.request().method() === "POST") {
        saved = route.request().postDataJSON();
        value = {
          ...value,
          enabled: saved.enabled,
          workspaceId: saved.workspaceId,
          apiKeyConfigured: true,
          version: 1,
        };
      }
      await route.fulfill({ json: { data: value } });
    },
  );
  await page.route(
    "**/api/v1/ai-model-management/bailian-chat/test",
    async (route) => {
      calls++;
      value = { ...value, verifiedAt: new Date().toISOString() };
      await route.fulfill({ json: { data: value } });
    },
  );
  await page.goto("/settings/ai");
  await page.getByRole("button", { name: /智选与连接配置/ }).click();
  await page.getByRole("tab", { name: "百炼聊天连接", exact: true }).click();
  const drawer = page.getByRole("dialog", {
    name: "百炼聊天连接",
    exact: true,
  });
  await drawer.getByText("使用已保存的百炼语音连接", { exact: true }).click();
  await expect(drawer.getByLabel("百炼北京业务空间 ID")).toHaveValue(
    "ws-fixture12345678",
  );
  await drawer.getByRole("switch", { name: "启用百炼聊天" }).click();
  await drawer
    .getByRole("button", { name: "保存聊天连接", exact: true })
    .click();
  await expect(
    drawer.getByRole("button", { name: "验证 DeepSeek 连接" }),
  ).toBeEnabled();
  expect(saved).toMatchObject({
    enabled: true,
    workspaceId: "ws-fixture12345678",
    useSavedQwenConnection: true,
    apiKey: "",
  });
  expect(calls).toBe(0);
  expect(existing.changes).toEqual([]);
  await drawer.getByRole("button", { name: "验证 DeepSeek 连接" }).click();
  await expect(
    drawer.getByText("聊天连接已验证", { exact: true }),
  ).toBeVisible();
  expect(calls).toBe(1);
  expect(existing.changes).toEqual([]);
});

test("shared connection preserves the saved key and does not verify a disabled service", async ({
  page,
}) => {
  const f = await fixture(page);
  await page.goto("/settings/ai");
  await page.getByRole("button", { name: /智选与连接配置/ }).click();
  await page.getByRole("tab", { name: "OpenRouter 连接", exact: true }).click();
  const dialog = page.getByRole("dialog", {
    name: "OpenRouter 连接",
    exact: true,
  });
  await expect(dialog.getByLabel("API Key", { exact: true })).toHaveValue("");
  await dialog.getByRole("button", { name: "保存并验证", exact: true }).click();
  await expect(dialog.getByText("连接已验证", { exact: true })).toBeVisible();
  expect(f.connectionChanges).toEqual([{ enabled: true }]);
  expect(f.verifications).toHaveLength(1);
  await dialog.getByRole("switch", { name: "启用连接" }).click();
  await dialog.getByRole("button", { name: "保存", exact: true }).click();
  await expect(dialog.getByText("已关闭", { exact: true })).toBeVisible();
  expect(f.connectionChanges).toEqual([{ enabled: true }, { enabled: false }]);
  expect(f.verifications).toHaveLength(1);
  await dialog.getByRole("button", { name: "清除密钥", exact: true }).click();
  await page.getByRole("button", { name: "取消", exact: true }).click();
  await expect(
    page.getByRole("dialog", {
      name: "清除 OpenRouter API Key？",
      exact: true,
    }),
  ).toBeHidden();
  expect(f.connectionChanges).toHaveLength(2);
  await page.screenshot({
    path: test.info().outputPath("compact-connection.png"),
  });
});

test("management lists actual sources, persists a per-feature model and filters entries", async ({
  page,
}) => {
  const f = await fixture(page);
  await page.goto("/settings/ai");
  await expect(
    page.getByRole("heading", { name: "AI 模型管理", exact: true }),
  ).toBeVisible();
  await expect(page.locator("tr[data-row-key]")).toHaveCount(aiFeatures.length);
  await expect(page.getByText("已配置；当前型号待验证").first()).toBeVisible();
  await page.getByRole("combobox", { name: "小序互动对话的默认模型" }).click();
  await page.getByText("视觉模型 B", { exact: true }).click();
  await expect
    .poll(() => f.changes)
    .toEqual([{ feature: "assistant_chat", model: "fixture-b", revision: 0 }]);
  await expect(
    page.getByText("provider/vision-b", { exact: true }),
  ).toBeVisible();
  await expect(
    page
      .locator('tr[data-row-key="assistant_employee"]')
      .getByRole("link", { name: "打开工作台 AI 员工" }),
  ).toBeVisible();
  await expect(
    page.locator(
      'tr[data-row-key="assistant_team"], tr[data-row-key="deerflow_team"], tr[data-row-key="mastra_team"]',
    ),
  ).toHaveCount(0);
  await page.getByRole("textbox", { name: "搜索 AI 功能" }).fill("商品");
  await expect(page.locator("tr[data-row-key]")).toHaveCount(2);
  await expect(page.getByText("积分 / 金额：未知").first()).toBeVisible();
  await page.getByRole("textbox", { name: "搜索 AI 功能" }).fill("");
  await page.screenshot({
    path: test.info().outputPath("ai-management-desktop.png"),
    fullPage: true,
  });
});

test("retired team billing is read-only and separate from active model settings", async ({
  page,
}) => {
  await fixture(page, true, true);
  await page.goto("/settings/ai");
  const history = page.locator("details").filter({ hasText: "历史功能用量" });
  await history.locator("summary").click();
  const row = history.locator('tr[data-row-key="mastra_team"]');
  await expect(row).toContainText("0.2 USD");
  await expect(row.getByRole("combobox")).toHaveCount(0);
  await expect(row.getByRole("link")).toHaveCount(0);
  await row.getByRole("button", { name: "查看明细说明" }).click();
  await expect(page.getByRole("dialog")).toContainText("Mastra 智能体团队");
});

test("voice configuration and direct links do not start a call", async ({
  page,
}) => {
  const f = await fixture(page);
  await page.goto("/settings/ai");
  await page
    .locator('tr[data-row-key="voice_realtime"]')
    .getByRole("button", { name: "切换 / 配置" })
    .click();
  await expect(
    page.getByRole("dialog").getByText("实时通话", { exact: true }),
  ).toBeVisible();
  expect(f.sessions).toEqual([]);
  await page.getByRole("button", { name: "关闭", exact: true }).click();
  await page
    .locator('tr[data-row-key="browser_dictation"]')
    .getByRole("button", { name: "切换 / 配置" })
    .click();
  await expect(
    page
      .getByRole("dialog")
      .getByRole("combobox", { name: "语音模型", exact: true }),
  ).toBeVisible();
  await expect(page.getByRole("dialog")).toContainText(
    "麦克风听写与分段语音使用同一识别模型",
  );
  expect(f.sessions).toEqual([]);
  await page.getByRole("button", { name: "关闭", exact: true }).click();
  await page.getByRole("link", { name: "打开小序实时语音通话" }).click();
  // The workspace consumes this one-shot deep link before opening settings.
  await expect(page).toHaveURL(/\/my-workspace(?:\?|$)/);
  await expect(page.getByText("小序的声音", { exact: false })).toBeVisible();
  expect(f.sessions).toEqual([]);
});

test("mobile keeps the wide comparison inside a scrollable table", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await fixture(page);
  await page.goto("/settings/ai");
  await expect(
    page.getByRole("heading", { name: "AI 模型管理", exact: true }),
  ).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth + 1,
    ),
  ).toBe(true);
  expect(
    await page
      .locator(".ai-management .ant-table-content")
      .evaluate((el) => el.scrollWidth > el.clientWidth),
  ).toBe(true);
  await page.screenshot({
    path: test.info().outputPath("ai-management-mobile.png"),
    fullPage: true,
  });
});

test("non-super-admin cannot access the management interface", async ({
  page,
}) => {
  await fixture(page, false);
  await page.goto("/settings/ai");
  await expect(
    page.getByText("仅超级管理员可以配置 AI 模型", { exact: true }),
  ).toBeVisible();
  await expect(page.locator(".ai-management")).toHaveCount(0);
});

test("Qwen audio configuration reuses the saved connection without exposing a credential or starting a call", async ({
  page,
}) => {
  const f = await fixture(page);
  const writes: Record<string, unknown>[] = [];
  let version = 0;
  await page.route("**/api/v1/my-workspace/assistant/realtime", (route) =>
    route.fulfill({
      json: {
        data: {
          provider: "qwen",
          enabled: true,
          ready: true,
          canManage: true,
          version: 2,
          voice: "Mia",
          apiKeyConfigured: true,
          encryptionReady: true,
          verifiedAt: "2026-11-08T00:00:00Z",
          error: "",
          profiles: {
            qwen: {
              voice: "Mia",
              apiKeyConfigured: true,
              workspaceId: "ws-test",
              verifiedAt: "2026-11-08T00:00:00Z",
              error: "",
            },
          },
        },
      },
    }),
  );
  await page.route(
    "**/api/v1/my-workspace/assistant/voice**",
    async (route) => {
      if (route.request().method() === "POST") {
        writes.push(route.request().postDataJSON());
        version++;
      }
      await route.fulfill({
        json: {
          data: {
            provider: version ? "qwen" : "openrouter",
            enabled: !!version,
            ready: false,
            canManage: true,
            version,
            model: version ? "qwen3.8-omni-flash" : "openai/gpt-audio",
            voice: version ? "Serena" : "coral",
            speechModel: version ? "qwen3-tts-flash" : "openai/gpt-audio",
            workspaceId: version ? "ws-test" : undefined,
            apiKeyConfigured: !!version,
            encryptionReady: true,
            verifiedAt: null,
            error: "",
            maxSeconds: 25,
            assistantReady: true,
          },
        },
      });
    },
  );
  await page.goto("/settings/ai");
  await page
    .locator('tr[data-row-key="browser_dictation"]')
    .getByRole("button", { name: "切换 / 配置" })
    .click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("combobox", { name: "音频服务", exact: true }).click();
  await page.getByText("千问 · 北京", { exact: true }).click();
  await expect(
    dialog.getByText("qwen3.8-omni-flash", { exact: true }),
  ).toBeVisible();
  await expect(dialog.getByRole("textbox", { name: "朗读模型" })).toHaveValue(
    "qwen3-tts-flash",
  );
  await dialog
    .getByRole("checkbox", { name: "使用已保存的千问实时语音连接" })
    .check();
  await dialog.getByRole("switch", { name: "启用分段语音与听写" }).click();
  await expect(
    dialog.getByRole("button", { name: "验证并试听" }),
  ).toBeDisabled();
  await dialog.getByRole("button", { name: "保存语音设置" }).click();
  await expect
    .poll(() => writes)
    .toEqual([
      {
        version: 0,
        provider: "qwen",
        enabled: true,
        model: "qwen3.8-omni-flash",
        voice: "Serena",
        workspaceId: "ws-test",
        useRealtimeCredentials: true,
        clearKey: false,
      },
    ]);
  await expect(
    dialog.getByRole("button", { name: "验证并试听" }),
  ).toBeEnabled();
  await expect(
    dialog.getByLabel("千问北京 API Key", { exact: true }),
  ).toHaveValue("");
  expect(f.sessions).toEqual([]);
});

test("AI 模型管理固定顶部与表头、统一行高溢出查看详情，且小序可在收起侧边栏停靠", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await fixture(page);
  await page.goto("/settings/ai");

  await expect(page.getByText("每个 AI 功能都在此登记")).toHaveCount(0);

  const rows = page.locator(".ai-management-main-table tbody tr[data-row-key]");
  await expect(rows.first()).toBeVisible();
  const heights = await rows.evaluateAll((els) =>
    els.map((el) => el.getBoundingClientRect().height),
  );
  expect(heights.length).toBeGreaterThan(5);
  expect(Math.max(...heights) - Math.min(...heights)).toBeLessThanOrEqual(4);
  expect(Math.min(...heights)).toBeGreaterThanOrEqual(78);
  expect(Math.max(...heights)).toBeLessThanOrEqual(86);

  const boundaryBtn = page
    .locator('.ai-management-more-btn[aria-label$="的模型能力边界详情"]')
    .first();
  await expect(boundaryBtn).toBeVisible();
  const label = (await boundaryBtn.getAttribute("aria-label")) || "";
  const featureName = label.replace(/^查看/, "").replace(/的模型能力边界详情$/, "");
  await boundaryBtn.click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText(featureName);
  await expect(dialog).toContainText("模型能力边界（完整内容）");
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);

  const scrollBox = page.locator(".ai-management-main-table .ant-table-content");
  const topOf = async (locator: ReturnType<Page["locator"]>) =>
    (await locator.boundingBox())!.y;
  const heading = page.getByRole("heading", { name: "AI 模型管理" });
  const overview = page.locator(".ai-management-overview");
  const toolbar = page.locator(".ai-management-toolbar");
  const fixedHead = page.locator(".ai-management-main-table thead th").first();
  const scrollHead = page.locator(".ai-management-main-table thead th").nth(3);

  const before = {
    heading: await topOf(heading),
    overview: await topOf(overview),
    toolbar: await topOf(toolbar),
    fixedHead: await topOf(fixedHead),
    scrollHead: await topOf(scrollHead),
    row: await topOf(rows.first()),
  };
  const scrolledTop = await scrollBox.evaluate((el) => {
    el.scrollTop = 320;
    return el.scrollTop;
  });
  expect(scrolledTop).toBeGreaterThan(150);

  const after = {
    heading: await topOf(heading),
    overview: await topOf(overview),
    toolbar: await topOf(toolbar),
    fixedHead: await topOf(fixedHead),
    scrollHead: await topOf(scrollHead),
    row: await topOf(rows.first()),
  };
  expect(Math.abs(after.heading - before.heading)).toBeLessThanOrEqual(1.5);
  expect(Math.abs(after.overview - before.overview)).toBeLessThanOrEqual(1.5);
  expect(Math.abs(after.toolbar - before.toolbar)).toBeLessThanOrEqual(1.5);
  expect(Math.abs(after.fixedHead - before.fixedHead)).toBeLessThanOrEqual(1.5);
  expect(Math.abs(after.scrollHead - before.scrollHead)).toBeLessThanOrEqual(1.5);
  expect(after.row).toBeLessThan(before.row - 150);

  await page.getByRole("button", { name: "收起工作区导航", exact: true }).click();
  const sidebar = page.locator(".workspace > .sidebar");
  await expect
    .poll(async () => (await sidebar.boundingBox())?.width ?? 999)
    .toBeLessThanOrEqual(85);

  const companion = page.locator(".workspace-companion");
  const handle = companion.getByRole("button", {
    name: "打开小序文字对话",
    exact: true,
  });
  await expect(handle).toBeVisible();
  const from = (await handle.boundingBox())!;
  const nav = (await sidebar.boundingBox())!;
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(nav.x + nav.width / 2, nav.y + nav.height * 0.72, {
    steps: 14,
  });
  await page.mouse.up();

  const insideSidebar = async (collapsedOnly: boolean) => {
    const box = await companion.boundingBox();
    const s = await sidebar.boundingBox();
    return (
      !!box &&
      !!s &&
      (!collapsedOnly || s.width <= 85) &&
      box.x >= s.x &&
      box.x + box.width <= s.x + s.width &&
      box.y >= s.y &&
      box.y + box.height <= s.y + s.height
    );
  };
  await expect.poll(() => insideSidebar(true)).toBe(true);
  await expect(companion).toHaveClass(/is-compact/);

  await page.reload();
  await expect.poll(() => insideSidebar(false)).toBe(true);
  await page.getByRole("button", { name: "收起工作区导航", exact: true }).click();
  await expect.poll(() => insideSidebar(true)).toBe(true);
  await expect(companion).toHaveClass(/is-compact/);
});
