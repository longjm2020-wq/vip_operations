import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { PGlite } from "@electric-sql/pglite";
import type { Row, Tx } from "../../packages/database/src/index.js";
import { installAiManagementSchema } from "../fixtures/ai-management-schema.js";

const fixture = vi.hoisted(() => ({
  db: null as PGlite | null,
}));

vi.mock("../../packages/database/src/index.js", async (original) => {
  const real =
    await original<typeof import("../../packages/database/src/index.js")>();
  const wrap = (database: Pick<PGlite, "query">) => ({
    $queryRawUnsafe: async (sql: string, ...args: unknown[]) =>
      (await database.query<Row>(sql, args)).rows,
    $executeRawUnsafe: async (sql: string, ...args: unknown[]) =>
      (await database.query(sql, args)).affectedRows || 0,
  });
  return {
    ...real,
    db: {
      $queryRawUnsafe: (sql: string, ...args: unknown[]) =>
        wrap(fixture.db!).$queryRawUnsafe(sql, ...args),
      $executeRawUnsafe: (sql: string, ...args: unknown[]) =>
        wrap(fixture.db!).$executeRawUnsafe(sql, ...args),
      $transaction: (fn: (tx: Tx) => Promise<unknown>) =>
        fixture.db!.transaction((tx) => fn(wrap(tx) as unknown as Tx)),
    },
  };
});

import {
  classifyFeatureUsageCategory,
  readAiDailyUsageOverview,
  resolveAiChannelMeta,
} from "../../apps/api/src/ai-daily-usage.js";

describe("每日多维 AI 算力监控汇总 (ai-daily-usage)", () => {
  beforeAll(async () => {
    fixture.db = new PGlite();
    await fixture.db.exec(`
      CREATE TABLE users (
        id bigint PRIMARY KEY,
        username text NOT NULL
      );
      INSERT INTO users VALUES (1, 'admin');
    `);
    await installAiManagementSchema(fixture.db);
  }, 30000);

  beforeEach(async () => {
    await fixture.db!.exec(
      "TRUNCATE ai_model_usage, ai_relay_stations RESTART IDENTITY",
    );
  });

  afterAll(async () => {
    await fixture.db?.close();
  });

  it("classifies channels and feature usage categories accurately", () => {
    const stations = new Map([["aihubmix.com", "AiHubMix 主站"]]);
    expect(resolveAiChannelMeta("aihubmix.com", stations)).toEqual({
      key: "aihubmix.com",
      label: "AiHubMix 主站",
    });
    expect(resolveAiChannelMeta("agentai.token6688.com", stations)).toEqual({
      key: "agentai.token6688.com",
      label: "AgentAI",
    });
    expect(resolveAiChannelMeta("ws-abc.cn-beijing.maas.aliyuncs.com", stations)).toEqual({
      key: "bailian",
      label: "阿里云百炼",
    });
    expect(classifyFeatureUsageCategory("assistant_employee")).toBe("text");
    expect(classifyFeatureUsageCategory("assistant_image")).toBe("image");
    expect(classifyFeatureUsageCategory("aigc_video")).toBe("video");
    expect(classifyFeatureUsageCategory("voice_realtime")).toBe("audio");
  });

  it("builds continuous daily series and aggregates by channel, model, compute and requests with filtering", async () => {
    await fixture.db!.query(
      `INSERT INTO public.ai_relay_stations (id, name, base_url, enabled, api_key_encrypted)
       VALUES ('11111111-1111-4111-8111-111111111111', 'AiHubMix', 'https://aihubmix.com/v1', true, 'enc')`,
    );
    await fixture.db!.query(
      `INSERT INTO public.ai_model_usage (
         id, feature_id, source, model, response_model, status,
         input_tokens, output_tokens, cached_tokens, total_tokens, amount, amount_unit, started_at
       ) VALUES
       ('00000000-0000-4000-8000-000000000011', 'assistant_employee', 'aihubmix.com', 'gpt-6.2-sol', 'gpt-6.2-sol', 'success', 8000, 2000, 6000, 10000, 0.32, 'CNY', now()),
       ('00000000-0000-4000-8000-000000000012', 'assistant_chat', 'aihubmix.com', 'gemini-4-argon', 'gemini-4-argon', 'success', 3000, 1000, 1500, 4000, 0.05, 'CNY', now()),
       ('00000000-0000-4000-8000-000000000013', 'assistant_employee', 'aihubmix.com', 'gpt-6.2-astra', NULL, 'failed', NULL, NULL, NULL, NULL, NULL, NULL, now() - interval '1 day'),
       ('00000000-0000-4000-8000-000000000014', 'assistant_image', 'agentai.token6688.com', 'gpt-image-2.6-sunburst', 'gpt-image-2.6-sunburst', 'success', 0, 0, 0, 0, 0.1, 'USD', now() - interval '2 days')`,
    );

    const all = await readAiDailyUsageOverview({ days: 7 });
    expect(all.days).toBe(7);
    expect(all.daily).toHaveLength(7);
    expect(all.summary.requests).toBe(4);
    expect(all.summary.succeeded).toBe(3);
    expect(all.summary.failed).toBe(1);
    expect(all.summary.totalTokens).toBe(14000);
    expect(all.summary.cachedTokens).toBe(7500);
    // 7500 / 11000 = 68.18% -> 68.2%
    expect(all.summary.cacheHitRate).toBe(68.2);
    // 0.32 + 0.05 CNY + 0.1 USD * 7.25 = 1.095 CNY
    expect(all.summary.costCny).toBeCloseTo(1.095, 3);
    expect(all.channels.map((c) => c.channelLabel)).toEqual(["AiHubMix", "AgentAI"]);
    expect(all.models).toHaveLength(4);
    expect(all.dailyDetails).toHaveLength(4);

    // 验证按渠道筛选时，汇总数据收口到目标渠道，但可用渠道下拉仍保留全部选项
    const filtered = await readAiDailyUsageOverview({
      days: 7,
      channel: "agentai.token6688.com",
    });
    expect(filtered.summary.requests).toBe(1);
    expect(filtered.channels).toHaveLength(1);
    expect(filtered.channels[0].channelLabel).toBe("AgentAI");
    expect(filtered.availableChannels).toHaveLength(2);
  });
});
