import { expect, test } from "vitest";
import { goalDraft } from "../../apps/web/src/assistant-goal-draft.js";
import {
  goalTiming,
  modelBudget,
} from "../../apps/web/src/assistant-goal-schedule.js";

const now = new Date(2026, 11, 15, 10, 20); // Tuesday, local time
test("leaves long chat drafts editable outside the goal editor", () => {
  expect(goalDraft("请调研竞品并准备文案，" + "资料".repeat(1550))).toBeUndefined();
  expect(goalDraft("先再".repeat(1400) + "做个摘要")).toBeUndefined();
});
test.each([
  "先调研竞品，再分析价格，最后写出上新文案和拍摄脚本",
  "分析竞品并写上新文案",
  "先分析价格再对比竞品",
  "先收集反馈，然后制定改进措施，最后汇总交付",
  "每周一上午九点，帮我分析上周销量",
  "帮我把销售数据整理成表格，再分析滞销款，给出补货建议",
  "帮我做这批新品的主图、上架文案和口播脚本",
  "给我做一份新品上市方案，包括竞品分析、定价策略和推广文案",
  "为下周的路演整理资料、核对数据，并制作PPT",
  "把这些访谈整理成报告，校对后再给我汇总表",
  "分别制作宣传海报和视频脚本",
  "请分头处理客户反馈并写一份报告",
  "请组织团队协作，制定秋季促销方案",
  "帮我在两个小时内完成营销方案",
  "每天给我一份库存日报",
  "每个星期一早上九点整理订单并生成周报，连续三周",
  "每周跟进每天的销售额",
])(
  "an actionable request is a suggestion, retaining the user's wording: %s",
  (goal) => {
    const draft = goalDraft(goal, { now });
    expect(draft?.goal).toBe(goal);
    expect(draft?.suggestion).toBeTruthy();
    expect(goalDraft(goal, { infer: false })).toBeUndefined();
  },
);
test.each([
  "帮我写标题、卖点和一段商品文案",
  "帮我分析一下这个月的经营情况",
  "帮我整理成一份销售分析报告",
  "写一份销售分析报告，控制在300字以内",
  "帮我写一份拍摄方案和拍摄清单",
  "整理一份库存表格，调整表格排版",
  "怎么安排调研、分析价格和撰写上新文案？",
  "每周一开会，帮我写个会议邀请",
  "帮我看过去四周每天卖得怎么样",
  "帮我整理每天的销量",
  "每周的库存数据怎么统计",
  "每周提醒我交周报",
  "每天早上设个闹钟",
  "暂停每天生成库存报告",
  "每周整理报告的任务完成了吗",
  "不要安排员工，帮我调研竞品、再写文案",
  "如果每周一做报告会怎么样",
  "把“每周整理销售数据，给我一份周报”翻译成英文",
  "给我解释一下「做海报和文案」",
  "客户说每天整理商品文案和主图",
  "查看上一次做活动方案和拍摄脚本的进度",
  "@文案师 调研竞品，然后做主图和文案",
  "打开浏览器查资料、撰写调研报告",
  "在桌面创建库存表格和上新文案文件夹",
  "在我的电脑上把新品文案和主图整理成清单",
  "每周在 D:\\素材 修图并做好主图和文案",
  "只想了解竞品调研和写文案的区别",
  "我已经完成调研和文案了",
  "请举例说明每周分析销售数据并写报告",
  "帮我赶紧写一句宣传语",
])("preserves ordinary chat, questions and existing routes: %s", (input) => {
  expect(goalDraft(input, { now })).toBeUndefined();
});
test("an explicit assignment still works when automatic suggestions are excluded", () => {
  expect(goalDraft("总目标：整理销售数据", { infer: false })).toMatchObject({
    goal: "整理销售数据",
    mode: "once",
  });
});
test("accepts Chinese schedule fields without reading advertising spend as model spend", () => {
  const result = goalDraft(
    "每周一上午九点整理上周订单，连续四周，推广预算500元，模型预算十二元",
    { now },
  );
  expect(result).toMatchObject({
    mode: "weekly",
    rounds: "4",
    start: "2026-12-21T09:00",
    budget: "12",
  });
  expect(
    goalDraft("请在三个小时内完成调研报告，投放预算20元", { now }),
  ).toMatchObject({ mode: "urgent", hours: "3", budget: undefined });
  expect(
    goalDraft("每天早上八点半整理库存，持续十四天", { now }),
  ).toMatchObject({ mode: "daily", rounds: "14", start: "2026-12-16T08:30" });
});
test.each([
  ["每天下午三点半整理报告", "2026-12-15T15:30"],
  ["每天16:08整理报告", "2026-12-15T16:08"],
  ["每周二10:20整理报告", "2026-12-22T10:20"],
  ["每周二10:21整理报告", "2026-12-15T10:21"],
  ["每周18:00整理报告", "2026-12-15T18:00"],
  ["每星期日晚上八点整理报告", "2026-12-20T20:00"],
  ["每周六上午10点整理报告", "2026-12-19T10:00"],
])("uses the upcoming local occurrence of %s", (input, stamp) => {
  expect(goalTiming(input, now).start).toBe(stamp);
});
test.each([
  "每周一出报告",
  "每天25:00写报告",
  "每周一九点前提交报告",
  "每周一和周五汇总订单",
  "每天和每周各制作一份报告",
])("does not silently invent a time for %s", (text) => {
  const schedule = goalTiming(text, now);
  expect(schedule.start).toBeUndefined();
  expect(schedule.timingNote).toBeTruthy();
});
test.each([
  "预算800元",
  "投放预算30元",
  "模型预算2.5元",
  "模型预算10元，算力预算20元",
  "模型预算一百二十元",
])("does not guess a model budget from %s", (text) => {
  expect(modelBudget(text)).toBeUndefined();
});
