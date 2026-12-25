import { describe, expect, it } from "vitest";
import {
  makeTextTask,
  prepareSubscriptionTask,
  decodeTextReply,
  exchangeSchema,
  exchange,
  trySubscription,
} from "../../apps/api/src/subscription-inference.js";
import { desktopUsageSchema } from "../../apps/api/src/ai-metering.js";
import { runWithAiUser } from "../../apps/api/src/ai-user-context.js";
import { randomUUID } from "node:crypto";
import { subscriptionFeatures } from "../../packages/contracts/src/ai-management.js";

const body = {
  messages: [{ role: "user", content: "写文案" }],
  reasoning_effort: "high",
  response_format: { type: "json_object" },
};
describe("小序订阅优先", () => {
  it("只传已注册文本任务，不传上游鉴权、推理记录或媒体，搜索走能力标记", async () => {
    expect(subscriptionFeatures).toContain("aigc_compile");
    expect(subscriptionFeatures).toContain("aigc_commerce_script");
    for (const id of subscriptionFeatures) {
      const task = makeTextTask(id, {
        ...body,
        messages: [{ ...body.messages[0], reasoning_details: ["secret"] }],
        apiKey: "secret",
      });
      expect(task?.effort).toBe("high");
      expect(task?.material).toContain("写文案");
      expect(task?.material).not.toContain("secret");
    }
    const search = makeTextTask("assistant_chat", {
      ...body, plugins: [{ id: "web", privateConfig: "not-forwarded" }],
    });
    expect(search?.search).toBe("live");
    expect(search?.material).not.toContain("not-forwarded");
    for (const changed of [
      { messages: [{ role: "user", content: [{ type: "image_url" }] }] },
      { messages: [{ role: "user", content: "x".repeat(48000) }] },
    ])
      expect(
        makeTextTask("assistant_chat", { ...body, ...changed }),
      ).toBeUndefined();
    expect(makeTextTask("assistant_desktop", body)?.feature).toBe("assistant_desktop");
    expect(makeTextTask("assistant_browser", body)).toBeUndefined();
    expect(makeTextTask("assistant_search", { ...body, web_search_options: {} })?.search).toBe("live");
    expect(makeTextTask("product_titles", body)?.expectJson).toBe(true);
    expect(
      makeTextTask("assistant_chat", {
        messages: [{ role: "user", content: "普通聊天" }],
      })?.expectJson,
    ).toBe(false);
    expect(
      makeTextTask("assistant_chat", {
        messages: [{ role: "user", content: "需要工具" }],
        tools: [{ function: { name: "query_inventory" } }],
      })?.expectJson,
    ).toBe(true);
    expect(
      makeTextTask("product_titles", {
        ...body,
        reasoning_effort: "none",
      })?.effort,
    ).toBe("none");
    expect(
      makeTextTask("product_titles", {
        ...body,
        reasoning_effort: "minimal",
      })?.effort,
    ).toBe("minimal");
    const parallelTask = await prepareSubscriptionTask(
      "product_titles",
      { ...body, reasoning_effort: "none" },
      { parallel: true },
    );
    expect(parallelTask?.parallel).toBe(true);
    expect(parallelTask?.agent).toBeUndefined();
    expect(parallelTask?.effort).toBe("none");
  });
  it("稳健提取被说明文字/代码围栏包裹的结构化 JSON 及 rows 顶层数组，且不误判普通对话", () => {
    const schemaBody = {
      messages: [{ role: "user", content: "生成标题" }],
      response_format: {
        type: "json_schema",
        json_schema: {
          name: "selection_product_titles",
          strict: true,
          schema: {
            type: "object",
            properties: {
              rows: { type: "array" },
            },
          },
        },
      },
    };

    // 前后带有中文说明文字和代码围栏
    const fencedWithProse =
      '以下是生成的候选标题（引用商品资料第 1 段）：\n```json\n{"rows":[{"id":"101","titles":[]}]}\n```\n请人工核对。';
    const decodedFenced = decodeTextReply(
      fencedWithProse,
      "codex",
      schemaBody,
      "gpt-6.2-sol",
    );
    expect(decodedFenced?.model).toBe("Codex · gpt-6.2-sol");
    expect(JSON.parse(decodedFenced!.choices[0].message.content as string)).toEqual({
      rows: [{ id: "101", titles: [] }],
    });

    // 裸 JSON 前后带有说明文字，且字符串内包含大括号和转义引号
    const rawWithProse =
      '结果如下：{"rows":[{"id":"102","note":"含有{花括号}与\\"引号\\""}]} 以上为全部内容。';
    const decodedRaw = decodeTextReply(rawWithProse, "codex", schemaBody);
    expect(JSON.parse(decodedRaw!.choices[0].message.content as string)).toEqual({
      rows: [{ id: "102", note: '含有{花括号}与"引号"' }],
    });

    // schema 声明 rows 数组时，顶层数组自动归一化为 { rows: [...] }
    const arrayReply = '根据资料整理：\n[{"id":"103","titles":[]}]';
    const decodedArray = decodeTextReply(arrayReply, "antigravity", schemaBody);
    expect(JSON.parse(decodedArray!.choices[0].message.content as string)).toEqual({
      rows: [{ id: "103", titles: [] }],
    });

    // 无 rows 定义的顶层数组与无效纯文本仍返回 undefined
    expect(decodeTextReply('[{"id":"1"}]', "codex", body)).toBeUndefined();
    expect(decodeTextReply("本轮未能生成", "codex", schemaBody)).toBeUndefined();
    expect(
      decodeTextReply('```json\n{"tool_calls":[{"name":"bad","arguments":{}}]}\n```', "codex", {
        ...schemaBody,
        tools: [{ function: { name: "query_inventory" } }],
      }),
    ).toBeUndefined();

    // 无 response_format 的普通回复中夹带示例 JSON，不得误触发 tool_calls
    const plainChat = decodeTextReply(
      '你可以这样调用：{"tool_calls":[{"name":"query_inventory","arguments":{"sku":"A"}}]}',
      "codex",
      {
        messages: [{ role: "user", content: "怎么调用" }],
        tools: [{ function: { name: "query_inventory" } }],
      },
    );
    expect(plainChat?.choices[0].finish_reason).toBe("stop");
    expect(plainChat?.choices[0].message.tool_calls).toBeUndefined();
  });
  it("只接受本轮允许的工具并保留真实引擎，不伪造用量", () => {
    const text = JSON.stringify({
      tool_calls: [{ name: "query_inventory", arguments: { sku: "A" } }],
    });
    const tools = [{ function: { name: "query_inventory" } }];
    for (const input of [
      body,
      { ...body, tools, tool_choice: "none" },
      { ...body, tools, tool_choice: { function: { name: "other" } } },
    ])
      expect(decodeTextReply(text, "codex", input)).toBeUndefined();
    expect(decodeTextReply("bad", "codex", body)).toBeUndefined();
    const parsed = decodeTextReply(text, "antigravity", { ...body, tools });
    expect(parsed?.model).toContain("Antigravity");
    expect(parsed?.model).toContain("个人订阅");
    expect(parsed?.choices[0].message.tool_calls[0].function.arguments).toBe(
      '{"sku":"A"}',
    );
    expect(parsed).not.toHaveProperty("usage");
    const withModel = decodeTextReply(
      text,
      "codex",
      { ...body, tools },
      "gpt-6.3-astra",
    );
    expect(withModel?.model).toBe("Codex · gpt-6.3-astra");
  });
  it("拒绝跨用户、伪造费用、无身份与取消的任务", async () => {
    const poll = { op: "poll" as const, owner: "5", client: randomUUID() };
    expect(exchangeSchema.safeParse({ ...poll, cost: 1 }).success).toBe(false);
    const finishBase = {
      op: "finish" as const,
      owner: "5",
      client: randomUUID(),
      id: randomUUID(),
      answer: "ok",
      engine: "codex" as const,
    };
    expect(
      exchangeSchema.safeParse({ ...finishBase, model: "gpt-6.3-astra" })
        .success,
    ).toBe(true);
    expect(
      exchangeSchema.safeParse({ ...finishBase, model: "--bad" }).success,
    ).toBe(false);
    expect(
      exchangeSchema.safeParse({ ...finishBase, model: "bad model" }).success,
    ).toBe(false);
    await expect(exchange("6", poll)).rejects.toThrow();
    expect(await trySubscription("assistant_chat", body)).toBeUndefined();
    expect(
      await runWithAiUser({ userId: "5" }, () =>
        trySubscription("assistant_chat", body, AbortSignal.abort()),
      ),
    ).toBeUndefined();
  });

  it("校验 start/poll 携带 readyProfiles 与 capabilities，以及 desktopUsageSchema 可选 jobId", () => {
    const profileId = randomUUID();
    const clientId = randomUUID();
    expect(
      exchangeSchema.safeParse({
        op: "start",
        owner: "1",
        client: clientId,
        engine: "codex",
        agentSlots: 4,
        readyProfiles: [profileId],
        capabilities: { antigravityVision: true, antigravitySearch: true },
      }).success,
    ).toBe(true);
    expect(
      exchangeSchema.safeParse({
        op: "poll",
        owner: "1",
        client: clientId,
        readyProfiles: [profileId],
        capabilities: { antigravityVision: true, antigravitySearch: false },
      }).success,
    ).toBe(true);
    expect(
      exchangeSchema.safeParse({
        op: "poll",
        owner: "1",
        client: clientId,
        readyProfiles: ["not-a-uuid"],
      }).success,
    ).toBe(false);
    expect(
      exchangeSchema.safeParse({
        op: "poll",
        owner: "1",
        client: clientId,
        capabilities: { arbitraryFlag: true },
      }).success,
    ).toBe(false);

    const runId = randomUUID();
    const jobId = randomUUID();
    expect(
      desktopUsageSchema.safeParse({
        run: runId,
        engine: "antigravity",
        jobId,
        success: true,
        input: 100,
        output: 50,
        total: 150,
        cached: null,
      }).success,
    ).toBe(true);
    expect(
      desktopUsageSchema.safeParse({
        run: runId,
        engine: "antigravity",
        jobId: "bad-id",
        success: true,
        input: null,
        output: null,
        total: null,
        cached: null,
      }).success,
    ).toBe(false);
    // 严禁客户端伪造 userId
    expect(
      desktopUsageSchema.safeParse({
        run: runId,
        engine: "codex",
        userId: "99",
        success: true,
        input: 10,
        output: 5,
        total: 15,
        cached: 0,
      }).success,
    ).toBe(false);
  });
});
