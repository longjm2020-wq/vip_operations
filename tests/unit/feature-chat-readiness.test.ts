import fs from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentInternalModel } from "../../apps/api/src/modules/workspace/agent-models.js";

const manualAiHubMixModel: AgentInternalModel = {
  id: "relay/hub/gemini-helium",
  actual: "gemini-helium",
  provider: "relay",
  stationId: "hub",
  stationName: "AiHubMix",
  aiHubMix: true,
  explicitManualSelection: true,
  name: "Gemini Helium · AiHubMix",
  displayName: "Gemini Helium · AiHubMix",
  vision: true,
  pdf: false,
  structured: true,
  parameters: ["tools", "structured_outputs", "response_format"],
  chatVerifiedAt: "2026-12-21T08:00:00Z",
};

const subscriptionModel: AgentInternalModel = {
  id: "subscription/auto",
  actual: "subscription/auto",
  provider: "subscription",
  name: "个人订阅主通道 · 智能路由（Codex / Antigravity）",
  displayName: "个人订阅主通道 · 智能路由（Codex / Antigravity）",
  vision: true,
  pdf: false,
  structured: true,
  parameters: ["tools", "structured_outputs", "response_format"],
  chatVerifiedAt: "2026-12-21T08:00:00Z",
};

afterEach(() => {
  vi.resetModules();
  vi.doUnmock("../../apps/api/src/modules/analytics/secrets.js");
  vi.doUnmock("../../apps/api/src/modules/workspace/agent-models.js");
  vi.doUnmock("../../apps/api/src/subscription-inference.js");
  vi.doUnmock("../../packages/database/src/index.js");
});

describe("checkFeatureChatReady 全站功能级就绪检查", () => {
  async function loadRouterWithMocks(options: {
    selectedModel?: AgentInternalModel;
    resolveError?: Error;
    subscriptionOnline: boolean;
    relayRows?: Array<{ base_url: string }>;
    encryptionReady?: boolean;
  }) {
    vi.resetModules();
    vi.doMock("../../apps/api/src/modules/analytics/secrets.js", () => ({
      encryptionReady: () => options.encryptionReady ?? true,
      decryptSecret: (v: string) => v,
    }));
    vi.doMock("../../apps/api/src/modules/workspace/agent-models.js", async (orig) => {
      const mod = await orig<typeof import("../../apps/api/src/modules/workspace/agent-models.js")>();
      return {
        ...mod,
        resolveFeatureModel: async () => {
          if (options.resolveError) throw options.resolveError;
          return options.selectedModel ?? subscriptionModel;
        },
      };
    });
    vi.doMock("../../apps/api/src/subscription-inference.js", async (orig) => {
      const mod = await orig<typeof import("../../apps/api/src/subscription-inference.js")>();
      return {
        ...mod,
        subscriptionOnline: async () => options.subscriptionOnline,
      };
    });
    vi.doMock("../../packages/database/src/index.js", () => ({
      db: {},
      one: async () => undefined,
      rows: async () => options.relayRows ?? [],
    }));
    return import("../../apps/api/src/ai-quota-router.js");
  }

  it("个人订阅主通道在线时，商品标题与标准适配返回就绪", async () => {
    const { checkFeatureChatReady } = await loadRouterWithMocks({
      selectedModel: subscriptionModel,
      subscriptionOnline: true,
      relayRows: [{ base_url: "https://aihubmix.com/v1" }],
    });
    expect(await checkFeatureChatReady("product_titles")).toEqual({
      ready: true,
      mode: "subscription",
      message: "AI 服务已就绪",
    });
    expect(await checkFeatureChatReady("product_standards")).toEqual({
      ready: true,
      mode: "subscription",
      message: "AI 服务已就绪",
    });
  });

  it("个人订阅主通道离线且仅有 AiHubMix 时，返回准确的个人订阅离线提示而非误报未配置 AI", async () => {
    const { checkFeatureChatReady } = await loadRouterWithMocks({
      selectedModel: subscriptionModel,
      subscriptionOnline: false,
      relayRows: [{ base_url: "https://aihubmix.com/v1" }],
    });
    const status = await checkFeatureChatReady("product_titles");
    expect(status.ready).toBe(false);
    expect(status.mode).toBe("subscription");
    expect(status.message).toContain("个人订阅主通道当前离线");
    expect(status.message).not.toContain("请超级管理员在系统设置 → AI 模型管理中启用 AI");
  });

  it("超级管理员手动指定 AiHubMix 模型时，即使个人订阅离线也返回就绪", async () => {
    const { checkFeatureChatReady } = await loadRouterWithMocks({
      selectedModel: manualAiHubMixModel,
      subscriptionOnline: false,
      relayRows: [{ base_url: "https://aihubmix.com/v1" }],
    });
    expect(await checkFeatureChatReady("product_titles")).toEqual({
      ready: true,
      mode: "manual",
      message: "AI 服务已就绪",
    });
    expect(await checkFeatureChatReady("aigc_commerce_script")).toEqual({
      ready: true,
      mode: "manual",
      message: "AI 服务已就绪",
    });
  });

  it("手动指定模型但凭据加密未就绪或模型已失效时，返回明确不可用提示", async () => {
    const noEnc = await loadRouterWithMocks({
      selectedModel: manualAiHubMixModel,
      subscriptionOnline: false,
      encryptionReady: false,
    });
    expect(await noEnc.checkFeatureChatReady("product_titles")).toEqual({
      ready: false,
      mode: "unavailable",
      message: "AI 凭据加密尚未配置，请联系管理员",
    });

    const broken = await loadRouterWithMocks({
      resolveError: new Error("所选模型已不可用"),
      subscriptionOnline: false,
    });
    expect(await broken.checkFeatureChatReady("product_titles")).toEqual({
      ready: false,
      mode: "unavailable",
      message: "所选模型已不可用",
    });
  });
});

describe("工作台品牌标题与统一渐变蓝方形 LOGO 资源", () => {
  const root = path.resolve(import.meta.dirname, "../..");

  it("网页标题为 XUTI智能工作台，且引用新的蓝色矢量与 PNG 站点图标", async () => {
    const html = await fs.readFile(path.join(root, "apps/web/index.html"), "utf8");
    expect(html).toContain("<title>XUTI智能工作台</title>");
    expect(html).toContain('href="/xuti-favicon.svg"');
    expect(html).toContain('href="/xuti-favicon.png"');
  });

  it("全站方形 LOGO（网页、桌面快捷方式、浏览器扩展）均存在且符合规范尺寸", async () => {
    const expectedSizes: Array<[string, number]> = [
      ["apps/web/public/xuti-logo.png", 512],
      ["apps/web/public/xuti-favicon.png", 256],
      ["apps/desktop/xuti-icon.png", 256],
      ["apps/browser-extension/icons/icon-128.png", 128],
      ["apps/browser-extension/icons/icon-48.png", 48],
      ["apps/browser-extension/icons/icon-16.png", 16],
    ];
    for (const [rel, size] of expectedSizes) {
      const meta = await sharp(path.join(root, rel)).metadata();
      expect(meta.width, rel).toBe(size);
      expect(meta.height, rel).toBe(size);
    }
  });
});
