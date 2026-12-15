import { expect, test } from "vitest";
import { goalDraft } from "../../apps/web/src/assistant-goal-draft.js";
import { planWork } from "../../apps/web/src/assistant-work-mode.js";

const host = {
  id: "local",
  name: "本机",
  online: true,
  crossWindowAuthorized: true,
};
const base = {
  enabled: true,
  desktop: true,
  native: true,
  extension: false,
  autoChild: true,
  smartApps: true,
  local: host.id,
  preferred: host.id,
  devices: [host],
};

test("explicit team assignments prefill only what the user specified", () => {
  expect(
    goalDraft("总目标：每周核对销量，连续4周，模型预算12元"),
  ).toMatchObject({
    mode: "weekly",
    rounds: "4",
    budget: "12",
    goal: "每周核对销量，连续4周，模型预算12元",
  });
  expect(goalDraft("请安排 AI 员工并行完成每天检查订单，共3轮")).toMatchObject({
    mode: "daily",
    rounds: "3",
  });
  expect(goalDraft("让AI团队3小时内完成文案，投放预算200元")).toMatchObject({
    mode: "urgent",
    hours: "3",
    budget: undefined,
  });
  expect(goalDraft("新建一个目标，整理报表，不用加急")?.mode).toBe("once");
  expect(goalDraft("创建目标：加急整理报表")?.mode).toBe("urgent");
  expect(goalDraft("总目标：每周跟进每天的销售额")?.mode).toBe("weekly");
  expect(goalDraft("总目标：每天汇总订单，每周提交报告")?.mode).toBe("once");
  expect(
    goalDraft("交给AI员工整理上季度明细，算力总预算不超过8元")?.budget,
  ).toBe("8");
});
test.each([
  "打开记事本",
  "这个月的总目标是什么",
  "请问如何安排 AI 员工",
  "让AI员工怎么协作",
  "安排AI员工有用吗",
  "总目标：",
  "总目标：取消任务",
  "请安排AI员工处理",
  "@文案师 总目标：写文案",
  "请不要安排AI员工分析数据",
  "每天都帮我记账吗？",
])("keeps %s out of goal review", (input) => {
  expect(goalDraft(input)).toBeUndefined();
});
test.each(["打开记事本", "启动计算器", "请帮我打开记事本，输入你好"])(
  "offers a separate desktop for %s",
  (text) => {
    expect(planWork(text, "smart", base)).toMatchObject({
      kind: "child",
      host: "local",
    });
    expect(planWork(text, "smart", { ...base, enabled: false })?.kind).toBe(
      "blocked",
    );
    expect(planWork(text, "smart", { ...base, devices: [] })?.kind).toBe(
      "blocked",
    );
    expect(planWork(text, "assist", base)?.kind).toBe("assist");
    for (const extra of [
      { autoChild: false },
      { smartApps: false },
      { native: false },
      { preferred: "remote" },
      { namedDevice: "仓库" },
    ])
      expect(planWork(text, "smart", { ...base, ...extra })?.kind).not.toBe(
        "child",
      );
  },
);
test.each([
  "切换到记事本",
  "打开微信",
  "在我的电脑上打开计算器",
  "打开记事本，切换到当前窗口",
  "打开记事本可以吗？",
])("preserves the existing route for %s", (input) => {
  expect(planWork(input, "smart", base)?.kind).not.toBe("child");
});
test.each([
  "在我的电脑中找到汽水音乐，并播放爱你",
  "帮我用网易云音乐播放《爱你》",
  "打开QQ音乐，播放爱你。",
  "在酷狗音乐里播放爱你",
  "用酷我音乐播放爱你",
])("keeps music playback off the primary desktop for %s", (text) => {
  for (const mode of ["smart", "independent"] as const) {
    expect(planWork(text, mode, base)).toMatchObject({
      kind: "child",
      host: "local",
      instruction: expect.stringContaining("《爱你》"),
    });
    for (const extra of [
      { enabled: false },
      { autoChild: false },
      { devices: [] },
      { preferred: "another", devices: [host, { ...host, id: "another" }] },
    ])
      expect(planWork(text, mode, { ...base, ...extra })?.kind).toBe("blocked");
  }
  expect(planWork(text, "assist", base)?.kind).toBe("assist");
});
test("does not move a current player, a question or a mixed command", () => {
  for (const text of [
    "在当前窗口打开汽水音乐播放爱你",
    "汽水音乐播放爱你吗？",
    "用汽水音乐播放爱你，然后打开微信",
  ])
    expect(planWork(text, "smart", base)?.kind).not.toBe("child");
});
test("uses typed file and website actions before screen control", () => {
  expect(planWork("在百度搜索服装", "smart", base)).toMatchObject({
    kind: "web",
    mode: "desktop",
  });
  expect(planWork("在右侧浏览器在百度搜索服装", "smart", base)?.kind).not.toBe(
    "web",
  );
  expect(
    planWork("在百度搜索服装", "smart", { ...base, enabled: false })?.kind,
  ).not.toBe("web");
  expect(
    planWork(
      "在电脑桌面新建一个叫操作电脑测试文件夹，在目录下新建10个记事本文件",
      "smart",
      base,
    ),
  ).toMatchObject({
    kind: "files",
    summary: expect.stringContaining("10 个文本文件"),
  });
  expect(
    planWork(
      "在桌面新建文件夹“样品”，在里面新建2个子文件夹，命名为A01至A02",
      "smart",
      base,
    ),
  ).toMatchObject({
    kind: "files",
    summary: expect.stringContaining("2 个子文件夹"),
  });
});
