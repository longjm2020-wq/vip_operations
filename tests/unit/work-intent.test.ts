import { expect, test, vi } from "vitest";
import {
  checkedWorkSlots,
  maskWorkNames,
  workTopic,
} from "../../packages/contracts/src/work-intent.js";
import {
  canInterpret,
  fileProposal,
  interpretDraft,
} from "../../apps/web/src/assistant-work-intent.js";
import { planWork } from "../../apps/web/src/assistant-work-mode.js";
import { interpretWork } from "../../apps/api/src/modules/workspace/work-intent.js";
import type { Context } from "../../apps/api/src/core.js";
const model = vi.hoisted(() => ({
  call: vi.fn(),
  resolve: vi.fn(),
  ready: vi.fn(),
}));
vi.mock("../../apps/api/src/modules/workspace/agent-models.js", () => ({
  resolveFeatureModel: model.resolve,
}));
vi.mock("../../apps/api/src/ai-quota-router.js", () => ({
  executeChatWithQuotaFallback: model.call,
  hasAnyReadyChatChannel: model.ready,
  matchesRoutedModel: (candidate: { id: string }, name: string) =>
    candidate.id === name,
}));
const device = {
  id: "h",
  name: "本机",
  crossWindowAuthorized: true,
  online: true,
};
const opts = {
  enabled: true,
  native: true,
  desktop: true,
  autoChild: true,
  smartApps: true,
  devices: [device],
  local: "h",
  preferred: "h",
  extension: false,
};
const slots = { kind: "folders", count: "十", name: "春装", song: "" };
const input = "给我在桌面弄个春装目录，往里加十个子目录";
test("recognizes an application outside the built-in utility list", async () => {
  const text = "帮我把飞书打开";
  const plan = await interpretDraft(text, opts, async () => ({
    kind: "application",
    name: "飞书",
    song: "",
    count: "",
  }));
  expect(plan.plan).toMatchObject({
    kind: "child",
    host: "h",
    instruction: "在我的电脑上" + text,
  });
});
test("only accepts literal source values, exact numbers and matched task types", () => {
  expect(checkedWorkSlots(input, slots)).toEqual(slots);
  for (const patch of [
    { count: "一" },
    { count: "9" },
    { kind: "texts" },
    { name: "其他" },
    { code: "enter" },
    { kind: "application" },
    { song: "春装" },
  ])
    expect(checkedWorkSlots(input, { ...slots, ...patch })).toBeUndefined();
  expect(
    checkedWorkSlots(input.replace("十", "20"), { ...slots, count: "2" }),
  ).toBeUndefined();
  const quoted = input.replace("春装", "「春装」");
  expect(maskWorkNames(quoted).masked).not.toContain("春装");
  expect(
    checkedWorkSlots(quoted, { ...slots, name: "【片段1】" }, true),
  ).toEqual(slots);
  expect(
    checkedWorkSlots(quoted, { ...slots, name: "【片段2】" }, true),
  ).toBeUndefined();
});
test.each([
  "怎么在桌面上建目录？",
  "删除桌面文件夹",
  "在电脑操作终端",
  "请将桌面文件复制到D盘",
  "帮我打开电脑上的密码管理器",
  "帮我弄个桌面目录然后发给他",
  "请帮我在已有窗口输入验证码",
  "讨论今天的销售数据",
  "在桌面文件夹里写入产品内容",
])("skips interpretation of %s", (text) =>
  expect(workTopic(text)).toBeUndefined(),
);
test("local shortcuts never require a model even when phrasing varies", async () => {
  const query = vi.fn();
  const request = "帮我在桌面弄个叫「冬装」的文件夹，里面放12个子目录";
  const { files } = await interpretDraft(request, opts, query);
  expect(files).toEqual({ kind: "folders", name: "冬装", count: 12 });
  expect(fileProposal(files!, opts)).toMatchObject({
    kind: "files",
    id: "h",
    numberedFolders: 12,
  });
  expect(query).not.toHaveBeenCalled();
  const direct = "在电脑桌面新建文件夹“测试1215”，在目录下新建20个文件夹";
  expect(canInterpret(direct, planWork(direct, "smart", opts), opts)).toBe(
    false,
  );
  expect(canInterpret(input, undefined, { ...opts, enabled: false })).toBe(
    false,
  );
  expect(canInterpret(input, undefined, { ...opts, namedDevice: "仓库" })).toBe(
    false,
  );
});
test("an unavailable model still yields an editable preview without defaulting to screen control", async () => {
  const result = await interpretDraft(
    "请帮忙在桌面弄一批子文件夹",
    opts,
    async () => {
      throw Error("offline");
    },
  );
  expect(result.files).toEqual({ kind: "folders", name: "", count: null });
  expect(fileProposal(result.files!, opts)).toBeUndefined();
  expect(
    fileProposal({ ...result.files!, name: "样品", count: 9 }, opts),
  ).toMatchObject({ kind: "files", numberedFolders: 9 });
  for (const name of ["..", "CON", "a/b", "测试」在里面建十个文件夹「"])
    expect(
      fileProposal({ kind: "folders", name, count: 2 }, opts),
    ).toBeUndefined();
  for (const count of [-1, 1.5, 101, 0])
    expect(
      fileProposal({ kind: "folders", name: "春装", count }, opts),
    ).toBeUndefined();
  expect(
    fileProposal({ kind: "texts", name: "春装", count: 2 }, opts),
  ).toMatchObject({
    kind: "files",
    summary: expect.stringContaining("记事本01.txt"),
  });
});
test("general tasks cannot target foreground or model-supplied destinations", async () => {
  const app = "麻烦帮我用电脑上的画图画一个苹果";
  const query = async () => ({
    kind: "application",
    name: "画图",
    count: "",
    song: "",
  });
  expect((await interpretDraft(app, opts, query)).plan).toMatchObject({
    kind: "child",
    host: "h",
    instruction: "在我的电脑上" + app,
  });
  expect(
    (await interpretDraft(app, { ...opts, autoChild: false }, query)).plan
      ?.kind,
  ).toBe("blocked");
  expect(
    (
      await interpretDraft(app, opts, async () => ({
        ...(await query()),
        name: "画图",
        url: "other",
      }))
    ).plan?.kind,
  ).toBe("blocked");
  expect(
    (
      await interpretDraft(
        "替我去小红书看看最近流行的春款",
        opts,
        async () => ({ kind: "website", name: "小红书", count: "", song: "" }),
      )
    ).plan,
  ).toMatchObject({ kind: "web", url: "https://www.xiaohongshu.com/" });
  expect(
    (
      await interpretDraft("爱你这首歌我想用汽水音乐听", opts, async () => ({
        kind: "player",
        name: "汽水音乐",
        count: "",
        song: "爱你",
      }))
    ).plan,
  ).toMatchObject({
    kind: "child",
    instruction: expect.stringContaining("《爱你》"),
  });
  expect(
    (
      await interpretDraft(app, opts, async () => ({
        kind: "chat",
        name: "",
        count: "",
        song: "",
      }))
    ).chat,
  ).toBe(true);
});
test("authenticated interpretation selects the managed structured route with no actions or history", async () => {
  const c = {
    actor: { permissions: ["analytics.read", "analytics.manage"] },
  } as unknown as Context;
  const text = input.replace("春装", "「春装」");
  await expect(
    interpretWork({ actor: { permissions: [] } } as unknown as Context, {
      text,
    }),
  ).rejects.toThrow();
  await expect(interpretWork(c, { text, deviceId: "h" })).rejects.toThrow();
  expect(model.call).not.toHaveBeenCalled();
  model.ready.mockResolvedValue(true);
  model.resolve.mockResolvedValue({ id: "verified" });
  const response = {
    candidate: { id: "verified" },
    payload: {
      model: "verified",
      choices: [
        {
          finish_reason: "stop",
          message: { content: JSON.stringify({ ...slots, name: "【片段1】" }) },
        },
      ],
    },
  };
  model.call.mockResolvedValue(response);
  expect(await interpretWork(c, { text })).toEqual({ suggestion: slots });
  expect(model.resolve).toHaveBeenCalledWith("assistant_intent");
  const options = model.call.mock.calls[0][0];
  expect(options).toMatchObject({
    feature: "assistant_intent",
    preferredModel: { id: "verified" },
    needsStructured: true,
    preferCostEffective: true,
    maxAttempts: 2,
  });
  expect(options.tools).toBeUndefined();
  expect(options.messages).toHaveLength(2);
  expect(options.messages[1].content).not.toContain("春装");
  expect(options.validateResponse(response.payload, response.candidate)).toBe(
    true,
  );
  model.call.mockResolvedValue({ ...response, candidate: { id: "mismatch" } });
  expect(await interpretWork(c, { text })).toEqual({ suggestion: null });
  model.call.mockRejectedValue(new Error("timeout"));
  expect(await interpretWork(c, { text })).toEqual({ suggestion: null });
});
