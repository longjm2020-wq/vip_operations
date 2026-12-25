import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Context } from "../../apps/api/src/core.js";

const mocks = vi.hoisted(() => ({
  subscriptionOnline: vi.fn(async () => true),
  readDictationStatus: vi.fn(async () => ({
    ready: true,
    maxSeconds: 25,
    message: "听写已就绪",
  })),
  rows: vi.fn(
    async (_db: unknown, _sql: string, ..._params: unknown[]) =>
      [] as Record<string, unknown>[],
  ),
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
  });

  it("订阅在线、未配额外中转站且桌面端已授权时返回 healthy（relay 不误报黄灯）", async () => {
    mocks.rows
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([
        {
          name: "办公电脑",
          authorized: true,
          online: true,
          engine_ready: true,
        },
      ]);
    const report = await readWorkspaceHealth(actor);
    expect(report.overall).toBe("healthy");
    expect(report.items).toHaveLength(4);
    expect(report.items.every((item) => item.status === "healthy")).toBe(true);
    const sql = String(mocks.rows.mock.calls[1]?.[1] || "");
    expect(sql).toContain("last_seen_at");
    expect(sql).not.toContain("client_version");
    expect(sql).not.toMatch(/\bseen_at\b/);
    const relay = report.items.find((i) => i.key === "relay");
    expect(relay?.summary).toContain("个人订阅主通道承载");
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

  it("普通用户在离线状态下仅保留「去连接订阅」入口，不返回无权限的 /settings/ai 跳转", async () => {
    const normalUser: Context = {
      actor: {
        id: "2",
        username: "operator",
        displayName: "运营",
        permissions: ["product.read", "product.update"],
        roleCodes: ["OPERATOR"],
      },
      requestId: "00000000-0000-4000-8000-000000000002",
    };
    mocks.subscriptionOnline.mockResolvedValue(false);
    mocks.readDictationStatus.mockResolvedValue({
      ready: false,
      maxSeconds: 25,
      message: "未配置",
    });
    mocks.rows.mockResolvedValueOnce([]).mockResolvedValueOnce([]);
    const report = await readWorkspaceHealth(normalUser);
    const sub = report.items.find((i) => i.key === "subscription");
    const voice = report.items.find((i) => i.key === "voice");
    const relay = report.items.find((i) => i.key === "relay");
    expect(sub?.actionLabel).toBe("去连接订阅");
    expect(sub?.actionHref).toBe("/my-workspace?assistant=engines");
    expect(voice?.actionHref).toBeUndefined();
    expect(relay?.actionHref).toBeUndefined();
  });
});
