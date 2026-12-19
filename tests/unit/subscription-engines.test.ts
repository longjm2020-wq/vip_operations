import { describe, expect, it, vi } from "vitest";
import { aiFeatures } from "../../packages/contracts/src/ai-management.js";
const write = vi.hoisted(() => vi.fn());
vi.mock("../../packages/database/src/index.js", () => ({
  db: { $executeRawUnsafe: write },
  one: async () => undefined,
}));
import {
  desktopUsageSchema,
  recordDesktopUsage,
} from "../../apps/api/src/ai-metering.js";

describe("desktop subscriptions", () => {
  const sample = {
    run: "3ca8c7de-1dc4-4f77-bdca-5b66a8487995",
    engine: "codex",
    success: true,
    input: 105,
    output: 22,
    cached: 0,
    total: null,
  };
  it("links the fixed model registry entry to the subscription panel", () => {
    expect(aiFeatures.find((f) => f.id === "assistant_subscription")).toMatchObject({
      href: "/my-workspace?assistant=chat&engines=1",
      kind: "fixed",
    });
  });
  it("rejects client identity, bills, prompts and unsupported channels", () => {
    for (const extra of [{ owner: "1" }, { amount: 0 }, { prompt: "x" }, { engine: "relay" }, { input: -1 }, { model: "--bad" }, { model: "bad model" }])
      expect(desktopUsageSchema.safeParse({ ...sample, ...extra }).success).toBe(false);
  });
  it("stores per-user idempotent telemetry with unknown totals kept null", async () => {
    await recordDesktopUsage("24", desktopUsageSchema.parse(sample));
    expect(write).toHaveBeenCalledWith(
      expect.stringContaining("ON CONFLICT DO NOTHING"),
      expect.any(String), "desktop.codex", "codex · 官方默认", "24",
      "24/" + sample.run, "success", 105, 22, null, 0, null,
    );
    await recordDesktopUsage(
      "24",
      desktopUsageSchema.parse({ ...sample, model: "gpt-6.3-astra" }),
    );
    expect(write).toHaveBeenCalledWith(
      expect.stringContaining("ON CONFLICT DO NOTHING"),
      expect.any(String), "desktop.codex", "codex · gpt-6.3-astra", "24",
      "24/" + sample.run, "success", 105, 22, null, 0, null,
    );
  });
});
