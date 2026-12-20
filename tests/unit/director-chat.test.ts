import { beforeEach, expect, it, vi } from "vitest";
import { smartCreateWorkflowInputSchema } from "../../packages/contracts/src/commerce-talk-workflow.js";
import { routeDirectorChat } from "../../apps/api/src/modules/aigc/director-chat.js";

const calls = vi.hoisted(() => ({
  subscription: vi.fn(),
  catalog: vi.fn(),
  relay: vi.fn(),
}));
vi.mock("../../apps/api/src/subscription-inference.js", () => ({
  trySubscription: calls.subscription,
}));
vi.mock("../../apps/api/src/modules/workspace/agent-models.js", () => ({
  publicAgentCatalog: calls.catalog,
}));
vi.mock("../../apps/api/src/modules/workspace/smart-models.js", () => ({
  postRelayStationChat: calls.relay,
}));

const actor = {
  id: "1",
  username: "test",
  displayName: "导演",
  permissions: ["aigc.use", "product.read", "product.update"],
  roleCodes: ["SUPER_ADMIN"],
};
const reply = {
  model: "Codex · test",
  choices: [{ message: { content: JSON.stringify({ title: "通勤穿搭" }) } }],
};
const run = (orchestratorModel?: string, user = actor) =>
  routeDirectorChat(
    user,
    smartCreateWorkflowInputSchema.parse({
      orchestratorModel,
      modelConfig: { scriptModel: "relay:hub|old" },
    }),
    "编排穿搭短片",
    "导演指令",
    "剧本",
  );
beforeEach(() => {
  vi.resetAllMocks();
  calls.catalog.mockResolvedValue({
    pickerConfigured: true,
    models: [{ id: "relay/other/model/v2", structured: true }],
  });
});

it.each([undefined, "auto", "subscription/auto", "relay:hub|old"])(
  "无中转站时编排使用订阅并忽略脚本默认值和旧缓存 %s",
  async (ref) => {
    calls.subscription.mockResolvedValue(reply);
    expect(await run(ref)).toEqual({
      data: { title: "通勤穿搭" },
      modelUsed: reply.model,
    });
    expect(calls.subscription).toHaveBeenCalledWith(
      "aigc_commerce_script",
      {
        messages: [
          { role: "system", content: "导演指令" },
          { role: "user", content: "剧本" },
        ],
        response_format: { type: "json_object" },
      },
      undefined,
      85000,
      { tier: expect.stringMatching(/^(simple|standard|complex)$/) },
    );
    expect(calls.catalog).not.toHaveBeenCalled();
    expect(calls.relay).not.toHaveBeenCalled();
  },
);

it("订阅未响应或空回复时不请求付费接口", async () => {
  expect(await run("auto")).toBeUndefined();
  calls.subscription.mockResolvedValue({
    choices: [{ message: { content: "{}" } }],
  });
  expect(await run("auto")).toBeUndefined();
  expect(calls.relay).not.toHaveBeenCalled();
});

it("超管手动选择只发送到工作台可用的指定渠道，保留模型路径和计量功能", async () => {
  calls.relay.mockResolvedValue(Response.json(reply));
  expect((await run("relay/other/model/v2"))?.modelUsed).toBe(
    "relay/other/model/v2",
  );
  expect(calls.catalog).toHaveBeenCalledWith({
    showChannel: true,
    includeAiHubMix: false,
  });
  expect(calls.relay).toHaveBeenCalledWith(
    "other",
    expect.objectContaining({ model: "model/v2" }),
    expect.any(AbortSignal),
    "aigc_commerce_script",
  );
  expect(calls.subscription).not.toHaveBeenCalled();
});

it("拒绝非授权、隐藏和已移除的渠道，不替换用户指定型号", async () => {
  expect(await run("relay/hub/old")).toBeUndefined();
  expect(
    await run("relay/other/model/v2", { ...actor, roleCodes: [] }),
  ).toBeUndefined();
  expect(
    await run("auto", { ...actor, permissions: ["aigc.use", "product.read"] }),
  ).toBeUndefined();
  expect(calls.subscription).not.toHaveBeenCalled();
  expect(calls.relay).not.toHaveBeenCalled();
});
