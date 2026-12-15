import type { GoalConfig } from "../../../packages/contracts/src/assistant-goals.js";

export type GoalDraft = {
  goal: string;
  mode: GoalConfig["mode"];
  rounds?: string;
  hours?: string;
  budget?: string;
};

// Only an explicit assignment opens the review form. No model, upload, schedule
// or task is created while interpreting a draft.
export function goalDraft(input: string): GoalDraft | undefined {
  const match = input
    .trim()
    .match(
      /^(?:(?:请你?|帮我|请帮我)\s*)?(?:总目标\s*[:：]|(?:新建|创建|设定)(?:一个)?(?:团队|总)?目标[，,:：\s]+|(?:让|安排|交给|请)\s*AI\s*(?:员工|团队)(?:们)?\s*(?:分工|协作|并行|一起)?(?:完成|执行|处理)?[，,:：\s]*)([\s\S]+)$/iu,
    );
  if (!match) return;
  const goal = match[1].trim();
  if (
    goal.length < 2 ||
    /[？?]$|[吗呢][。！!]*$|^(?:如何|能否|可以吗|怎么|是否|需要多少钱|要多少钱|不要|不必|取消|暂停|停止|不用)|^(?:分工|并行|完成|执行|处理)$/u.test(
      goal,
    )
  )
    return;
  const daily = /每天|每日/u.test(goal);
  const weekly = /每周|每星期/u.test(goal);
  const deadline = goal.match(/(?:^|[^\d.])(\d{1,3})\s*小时(?:内|之内)/u)?.[1];
  const mode =
    daily && !weekly
      ? "daily"
      : weekly && !daily
        ? "weekly"
        : !daily &&
            !weekly &&
            ((/加急|紧急/.test(goal) &&
              !/不(?:用|必|要|需|需要)?(?:加急|紧急)/.test(goal)) ||
              deadline)
          ? "urgent"
          : "once";
  const count = goal.match(/(?:连续|共|持续)\s*(\d{1,3})\s*(天|周|轮|次)/u);
  const rounds =
    count &&
    (mode === "daily" || mode === "weekly") &&
    (/[轮次]/.test(count[2]) || count[2] === (mode === "daily" ? "天" : "周"))
      ? count[1]
      : undefined;
  // A product price or advertising budget is not permission to spend on models.
  const budget = goal.match(
    /(?:工作模型|模型|算力)(?:总)?预算\s*(?:为|不超过|上限|[:：])?\s*[¥￥]?\s*(\d+)\s*元/u,
  )?.[1];
  return {
    goal,
    mode,
    rounds,
    hours: mode === "urgent" ? deadline : undefined,
    budget,
  };
}
