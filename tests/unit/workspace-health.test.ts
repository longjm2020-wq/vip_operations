import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Context } from "../../apps/api/src/core.js";

const mocks = vi.hoisted(() => ({
  subscriptionOnline: vi.fn(async () => true),
  readDictationStatus: vi.fn(async () => ({
    ready: true,
    maxSeconds: 25,
    message: "听写已就绪",
  })),
  rows: vi.fn(async () => [] as Record<string, unknown>[]),
  one: vi.fn(async () => ({ cnt: 1 }) as Record<string, unknown> | undefined),
  encryptionReady: vi.fn(() => true),
}));

vi.mock("../../apps/api/src/subscription-inference.js", () => ({
  subscriptionOnline: mocks.subscriptionOnline,
}));
vi.mock("../../apps/api/src/modules/workspace/assistant-voice.js", () => ({
  readDictationStatus: mocks.readDictationStatus,
}));
vi.mock("../../apps/api/src/modules/analytics/secrets.js", () => ({
  encryptionReady: mocks.encryptionReady,
}));
vi.mock("../../packages/database/src/index.js", () => ({
  db: {},
  rows: mocks.rows,
  one: mocks.one,
}));

import { readWorkspaceHealth } from "../../apps/api/src/modules/workspace/workspace-health.js";

const actor: Context = {
  actor: {
    id: "1",
    username: "admin",
    displayName: "Admin",
    permissions: ["analytics.read", "analytics.manage"],
    roleCodes: ["SUPER_ADMIN"],
  },
  requestId: "00000000-0000-4000-8000-000000000001",
};

describe("工作台全链路健康自检", () => {
  beforeEach(() => {
    mocks.subscriptionOnline.mockResolvedValue(true);
    mocks.readDictationStatus.mockResolvedValue({
      ready: true,
      maxSeconds: 25,
      message: "听写已就绪",
    });
    mocks.encryptionReady.mockReturnValue(true);
    mocks.rows.mockReset();
    mocks.one.mockResolvedValue({ cnt: 1 });
  });

  it("所有核心通道就绪且桌面端已授权时返回 healthy", async () => {
    mocks.rows
      .mockResolvedValueOnce([{ base_url: "https://relay.example.com/v1" }])
      .mockResolvedValueOnce([
        {
          name: "办公电脑",
          client_version: "1.20.6",
          authorized: true,
          online: true,
        },
      ]);
    const report = await readWorkspaceHealth(actor);
    expect(report.overall).toBe("healthy");
    expect(report.items).toHaveLength(4);
    expect(report.items.every((item) => item.status === "healthy")).toBe(true);
  });

  it("订阅离线且听写未就绪时返回 offline 与浏览器兜底说明", async () => {
    mocks.subscriptionOnline.mockResolvedValue(false);
    mocks.readDictationStatus.mockResolvedValue({
      ready: false,
      maxSeconds: 25,
      message: "未配置",
    });
    mocks.rows.mockResolvedValueOnce([]).mockResolvedValueOnce([]);
    const report = await readWorkspaceHealth(actor);
    expect(report.overall).toBe("offline");
    const sub = report.items.find((i) => i.key === "subscription");
    const voice = report.items.find((i) => i.key === "voice");
    expect(sub?.status).toBe("offline");
    expect(sub?.actionHref).toBe("/my-workspace?assistant=engines");
    expect(voice?.status).toBe("degraded");
    expect(voice?.summary).toContain("浏览器本地实时听写兜底");
  });
});
