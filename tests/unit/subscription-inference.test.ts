import { describe, expect, it } from "vitest";
import {
  makeTextTask,
  decodeTextReply,
  exchangeSchema,
  exchange,
  trySubscription,
} from "../../apps/api/src/subscription-inference.js";
import { runWithAiUser } from "../../apps/api/src/ai-user-context.js";
import { randomUUID } from "node:crypto";
import { subscriptionFeatures } from "../../packages/contracts/src/ai-management.js";

const body = {
  messages: [{ role: "user", content: "写文案" }],
  reasoning_effort: "high",
  response_format: { type: "json_object" },
};
describe("小序订阅优先", () => {
  it("只传已注册文本任务，不传上游鉴权、推理记录或媒体，搜索走能力标记", () => {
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
});
