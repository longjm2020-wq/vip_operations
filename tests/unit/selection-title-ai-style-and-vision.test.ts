import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import type { Context } from "../../apps/api/src/core.js";
import type { Row, Tx } from "../../packages/database/src/index.js";
import { defaultProtection } from "../../packages/contracts/src/selection-protection.js";
import { installAiManagementSchema } from "../fixtures/ai-management-schema.js";
import { installSelectionContentCreatedTimeSchema } from "../fixtures/selection-content-created-time-schema.js";

const fixture = vi.hoisted(() => ({
  database: null as PGlite | null,
  imageCalls: [] as string[],
  subscriptionOnlineValue: true,
  modelCalls: [] as Array<{
    products: Row[];
    styleExamples: Row[];
    imageCount: number;
    reasoningEffort?: string;
    tier?: string;
  }>,
  failBatchIndex: -1,
}));

vi.mock("../../packages/database/src/index.js", async importOriginal => {
  const original = await importOriginal<typeof import("../../packages/database/src/index.js")>();
  const wrap = (database: Pick<PGlite, "query">) => ({
    $queryRawUnsafe: async (sql: string, ...parameters: unknown[]) =>
      (await database.query<Row>(sql, parameters)).rows,
    $executeRawUnsafe: async (sql: string, ...parameters: unknown[]) =>
      (await database.query(sql, parameters)).affectedRows || 0,
  }) as unknown as Tx;
  return {
    ...original,
    db: {
      $queryRawUnsafe: async (sql: string, ...parameters: unknown[]) =>
        (await fixture.database!.query<Row>(sql, parameters)).rows,
      $transaction: async (work: (tx: Tx) => Promise<unknown>) =>
        fixture.database!.transaction(transaction => work(wrap(transaction))),
    },
  };
});

vi.mock("../../apps/api/src/modules/style-selections/archive.js", () => ({
  isArchive: async () => false,
  mirrorArchiveRow: async () => undefined,
}));

vi.mock("../../apps/api/src/modules/style-selections/title-ai-images.js", () => ({
  titleImageData: async (_context: unknown, url: string) => {
    fixture.imageCalls.push(url);
    return `data:image/jpeg;base64,/9j/${Buffer.from(url).toString("base64").slice(0, 16)}`;
  },
}));

vi.mock("../../apps/api/src/subscription-inference.js", () => ({
  subscriptionOnline: async () => fixture.subscriptionOnlineValue,
}));

vi.mock("../../apps/api/src/modules/workspace/agent-models.js", () => ({
  resolveFeatureModel: async () => ({
    id: "subscription/auto",
    actual: "subscription-auto",
    provider: "subscription",
    name: "个人订阅主通道 · Codex / Antigravity",
    vision: true,
    pdf: false,
    structured: true,
    parameters: ["tools", "structured_outputs", "response_format"],
  }),
}));

const poeticPool = ["穗纹吟", "回纹舟", "揽月", "枝间语", "绮庭吟", "微风弦", "溪上舟", "松间月", "流泉音"];

vi.mock("../../apps/api/src/ai-quota-router.js", () => ({
  checkFeatureChatReady: async () => ({
    ready: true,
    mode: "subscription",
    message: "AI 服务已就绪",
  }),
  hasAnyReadyChatChannel: async () => true,
  matchesRoutedModel: () => true,
  executeChatWithQuotaFallback: async (options: {
    messages: Array<{ role: string; content: unknown }>;
    reasoningEffort?: string;
    tier?: string;
  }) => {
    const userContent = options.messages[1].content as Array<{ type: string; text?: string }>;
    const payload = JSON.parse(userContent[0].text || "{}") as {
      products: Row[];
      styleExamples: Row[];
    };
    const imageCount = userContent.filter(part => part.type === "image_url").length;
    const callIdx = fixture.modelCalls.length;
    fixture.modelCalls.push({
      products: payload.products,
      styleExamples: payload.styleExamples,
      imageCount,
      reasoningEffort: options.reasoningEffort,
      tier: options.tier,
    });
    if (fixture.failBatchIndex === callIdx) {
      throw new Error("模拟子批网络抖动");
    }
    const rowsResult = payload.products.map(product => {
      const numericIndex = Number(product.id) - 1;
      const name = poeticPool[numericIndex % poeticPool.length]!;
      const targets = product.targets as Array<{ key: string; kind: "long" | "short" }>;
      return {
        id: String(product.id),
        poeticName: name,
        nameAlternatives: [],
        titles: targets.map(target => ({
          key: target.key,
          value:
            target.kind === "long"
              ? `【100桑蚕丝】${name}秋冬新中式立领斜襟长袖宽松绣花外套女`.slice(0, 30)
              : `${name}提花立领盘扣短外套`,
        })),
        evidence: ["基于商品图与成分"],
        warnings: [],
      };
    });
    return {
      payload: {
        model: "subscription-auto",
        choices: [{ finish_reason: "stop", message: { content: JSON.stringify({ rows: rowsResult }) } }],
      },
      rawText: JSON.stringify({ rows: rowsResult }),
      candidate: { modelId: "subscription-auto" },
    };
  },
}));

import { generateTitles } from "../../apps/api/src/modules/style-selections/title-ai.js";

const longKey = "custom:long";
const shortKey = "custom:short";
const categoryKey = "custom:category";
const actor = (): Context => ({
  actor: {
    id: "7",
    username: "editor",
    displayName: "Editor",
    permissions: ["selection.read", "selection.manage"],
    roleCodes: [],
  },
  requestId: "style-vision-test",
  key: "style-vision",
});
const read = async (sql: string, parameters: unknown[] = []) =>
  (await fixture.database!.query<Row>(sql, parameters)).rows;

async function insertProduct(
  styleNo: string,
  extraFields: Row,
  options: { material?: string; images?: Array<{ url: string }>; updatedAtOffsetMinutes?: number } = {},
) {
  const offsetMin = options.updatedAtOffsetMinutes ?? 0;
  const rows = await read(
    `INSERT INTO style_selections(xuti_style_no, material, extra_fields, images, updated_at)
     VALUES($1, $2, $3::jsonb, $4::jsonb, now() - ($5 || ' minutes')::interval)
     RETURNING *`,
    [
      styleNo,
      options.material ?? "面料：100%桑蚕丝\n里料：100%聚酯纤维",
      JSON.stringify(extraFields),
      JSON.stringify(options.images ?? []),
      String(offsetMin),
    ],
  );
  return rows[0]!;
}

beforeAll(async () => {
  fixture.database = new PGlite();
  await fixture.database.exec(`
    CREATE TABLE users(id bigint PRIMARY KEY,display_name text,username text);
    INSERT INTO users VALUES(7,'Editor','editor');
    CREATE TABLE style_selection_protection(id int PRIMARY KEY,settings jsonb,revision int DEFAULT 1);
    CREATE TABLE selection_field_registry(workspace_key text,field_key text,owner_id bigint,visibility text,definition jsonb,revision int DEFAULT 1,updated_at timestamptz DEFAULT now(),PRIMARY KEY(workspace_key,field_key));
    CREATE TABLE style_selections(
      id bigserial PRIMARY KEY,registration_batch date,images jsonb DEFAULT '[]',label_images jsonb DEFAULT '[]',
      cell_colors jsonb DEFAULT '{}',cell_alignments jsonb DEFAULT '{}',cell_vertical_alignments jsonb DEFAULT '{}',cell_text_colors jsonb DEFAULT '{}',cell_number_formats jsonb DEFAULT '{}',extra_fields jsonb DEFAULT '{}',
      xuti_style_no text,supplier_style_no text,supplier_code text,color text,size_range text,material text,
      supply_price_excl_tax numeric,vip_price numeric,live_price numeric,tag_price numeric,selling_points text,reorder_days int,collection_inventory jsonb DEFAULT '[]',
      sort_order int DEFAULT 0,row_color text DEFAULT 'NONE',created_by bigint DEFAULT 7,updated_by bigint DEFAULT 7,version int DEFAULT 1,
      created_at timestamptz DEFAULT now(),updated_at timestamptz DEFAULT now(),cell_owners jsonb DEFAULT '{}',claimed_by bigint,
      migration_locked boolean DEFAULT false,migration_target_workspace text,migration_target_row_id bigint,migrated_at timestamptz,product_id bigint
    );
    CREATE TABLE idempotency_records(id bigserial,actor_id bigint,operation text,idempotency_key text,request_hash text,response_status int,response_body jsonb);
    CREATE TABLE audit_logs(id bigserial,actor_id bigint,actor_label text,action text,entity_type text,entity_id text,request_id text,before_data jsonb,after_data jsonb,reason text,selection_table_id bigint);
    CREATE TABLE compass_ai_settings(id int PRIMARY KEY,enabled boolean,api_key_encrypted text,verified_at timestamptz);
  `);
  await installAiManagementSchema(fixture.database);
  await installSelectionContentCreatedTimeSchema(fixture.database);
}, 30000);

beforeEach(async () => {
  vi.stubEnv("COMPASS_MAIL_KEY", "a".repeat(64));
  fixture.imageCalls = [];
  fixture.modelCalls = [];
  fixture.subscriptionOnlineValue = true;
  fixture.failBatchIndex = -1;
  await fixture.database!.exec(
    "TRUNCATE style_selections,selection_field_registry,style_selection_protection,idempotency_records,audit_logs,compass_ai_settings RESTART IDENTITY",
  );
  await fixture.database!.query(
    "INSERT INTO style_selection_protection(id,settings) VALUES(1,$1)",
    [JSON.stringify(defaultProtection)],
  );
  for (const [key, label, type, textConfig] of [
    [longKey, "长标题", "text", { countMode: "characters", maxLength: 30 }],
    [shortKey, "短标题", "text", { countMode: "characters", maxLength: 20 }],
    [categoryKey, "三级类目", "single", undefined],
  ] as const) {
    await fixture.database!.query(
      "INSERT INTO selection_field_registry(workspace_key,field_key,owner_id,visibility,definition) VALUES('default',$1,7,'PUBLIC',$2)",
      [
        key,
        JSON.stringify({
          key,
          label,
          custom: true,
          width: 100,
          type,
          textConfig,
          options: label === "三级类目" ? ["女式外套", "女式大衣"] : undefined,
        }),
      ],
    );
  }
});

afterEach(() => {
  vi.unstubAllEnvs();
});

afterAll(async () => {
  await fixture.database?.close();
});

describe("AI 商品标题风格对齐与视觉子批并行", () => {
  it("个人订阅通道在线时 100% 全量抓图并按每 3 款拆分视觉子批并行调用", async () => {
    const created: Row[] = [];
    for (let i = 1; i <= 7; i++) {
      created.push(
        await insertProduct(
          `XFW23X3235${i}L`,
          { [categoryKey]: "女式外套" },
          { images: [{ url: `https://a.vpimg2.com/upload/style-${i}.jpg` }] },
        ),
      );
    }

    const preview = await generateTitles(actor(), {
      rowIds: created.map(row => String(row.id)),
      targetKeys: [longKey, shortKey],
      mode: "blank",
      strictness: "flexible",
    });

    // 7 款商品必须 100% 全部抓取图片，不再只抓前 3 款
    expect(fixture.imageCalls).toHaveLength(7);
    expect(new Set(fixture.imageCalls).size).toBe(7);

    // 7 款拆分成 3 个视觉子批（3 + 3 + 1），每批 image_url 数量 <= 3 且等于本批款数
    expect(fixture.modelCalls).toHaveLength(3);
    expect(fixture.modelCalls.map(call => call.products.length).sort((a, b) => a - b)).toEqual([1, 3, 3]);
    for (const call of fixture.modelCalls) {
      expect(call.imageCount).toBeLessThanOrEqual(3);
      expect(call.imageCount).toBe(call.products.length);
      expect(call.reasoningEffort).toBe("low");
      expect(call.tier).toBe("standard");
    }

    expect(preview.rows).toHaveLength(7);
    expect(preview.skippedRows).toEqual([]);
    expect(new Set(preview.rows.map(row => row.poeticName)).size).toBe(7);
  });

  it("范例池彻底排除低质模板标题并优先匹配同品类高质量序缇标杆", async () => {
    // 最近更新的 2 条是低质复读模板（必须被过滤）
    await insertProduct(
      "BAD-COAT-1",
      {
        [categoryKey]: "女式外套",
        [longKey]: "【100%桑蚕丝】吟霏外套女士经典简约百搭气质时尚优雅通勤款",
        [shortKey]: "吟霏桑蚕丝外套",
      },
      { updatedAtOffsetMinutes: 1 },
    );
    await insertProduct(
      "BAD-COAT-2",
      {
        [categoryKey]: "女式大衣",
        [longKey]: "【含绵羊毛山羊绒】怀袖大衣女士经典简约百搭气质时尚优雅通勤款",
        [shortKey]: "怀袖山羊绒大衣",
      },
      { updatedAtOffsetMinutes: 2 },
    );
    // 较早更新的高质量大衣与外套标题（应被保留，且同品类外套优先）
    await insertProduct(
      "GOOD-OVERCOAT",
      {
        [categoryKey]: "女式大衣",
        [longKey]: "【含羊毛羊绒】揽月秋冬狐狸毛领翻领收腰系带长袖中长款大衣女",
        [shortKey]: "揽月狐狸毛领收腰大衣",
      },
      { material: "面料：70%绵羊毛30%山羊绒\n毛领：狐狸毛", updatedAtOffsetMinutes: 20 },
    );
    await insertProduct(
      "GOOD-JACKET",
      {
        [categoryKey]: "女式外套",
        [longKey]: "【100桑蚕丝】穗纹吟秋冬新中式立领斜襟长袖宽松绣花外套女",
        [shortKey]: "穗纹吟立领斜襟绣花外套",
      },
      { updatedAtOffsetMinutes: 40 },
    );
    const target = await insertProduct(
      "TARGET-JACKET",
      { [categoryKey]: "女式外套" },
      { images: [{ url: "https://a.vpimg2.com/upload/target-jacket.jpg" }] },
    );

    await generateTitles(actor(), {
      rowIds: [String(target.id)],
      targetKeys: [longKey, shortKey],
      mode: "blank",
      strictness: "flexible",
    });

    expect(fixture.modelCalls).toHaveLength(1);
    const examples = fixture.modelCalls[0]!.styleExamples;
    const longExamples = examples.filter(item => item.kind === "long").map(item => String(item.value));
    const shortExamples = examples.filter(item => item.kind === "short").map(item => String(item.value));

    expect(longExamples).not.toContain("【100%桑蚕丝】吟霏外套女士经典简约百搭气质时尚优雅通勤款");
    expect(longExamples).not.toContain("【含绵羊毛山羊绒】怀袖大衣女士经典简约百搭气质时尚优雅通勤款");
    expect(shortExamples).not.toContain("吟霏桑蚕丝外套");
    expect(shortExamples).not.toContain("怀袖山羊绒大衣");

    // 同品类“外套”标杆排在第一位
    expect(longExamples[0]).toBe("【100桑蚕丝】穗纹吟秋冬新中式立领斜襟长袖宽松绣花外套女");
    expect(longExamples).toContain("【含羊毛羊绒】揽月秋冬狐狸毛领翻领收腰系带长袖中长款大衣女");
    expect(shortExamples[0]).toBe("穗纹吟立领斜襟绣花外套");
    expect(shortExamples).toContain("揽月狐狸毛领收腰大衣");
  });

  it("单个视觉子批失败时保留成功子批候选，失败款式写入 skippedRows", async () => {
    const created: Row[] = [];
    for (let i = 1; i <= 5; i++) {
      created.push(
        await insertProduct(
          `PARTIAL-${i}`,
          { [categoryKey]: "女式外套" },
          { images: [{ url: `https://a.vpimg2.com/upload/partial-${i}.jpg` }] },
        ),
      );
    }
    fixture.failBatchIndex = 1;

    const preview = await generateTitles(actor(), {
      rowIds: created.map(row => String(row.id)),
      targetKeys: [longKey, shortKey],
      mode: "blank",
      strictness: "flexible",
    });

    expect(fixture.modelCalls).toHaveLength(2);
    expect(preview.rows).toHaveLength(3);
    expect(preview.skippedRows).toHaveLength(2);
    expect(preview.skippedRows!.every(item => item.reason.includes("模拟子批网络抖动"))).toBe(true);
  });
});
