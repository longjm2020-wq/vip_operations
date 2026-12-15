import {
  goalTiming,
  modelBudget,
  operatingRequest,
} from "./assistant-goal-schedule.js";

export type GoalDraft = ReturnType<typeof goalTiming> & {
  goal: string;
  budget?: string;
  suggestion?: string;
  operations?: boolean;
};

const assignment =
  /^(?:(?:请你?|帮我|请帮我)\s*)?(?:总目标\s*[:：]|(?:新建|创建|设定)(?:一个)?(?:团队|总)?目标[，,:：\s]+|(?:让|安排|交给|请)\s*AI\s*(?:员工|团队)(?:们)?\s*(?:分工|协作|并行|一起)?(?:完成|执行|处理)?[，,:：\s]*)([\s\S]+)$/iu;
const question =
  /[？?]|[吗呢][。！!\s]*$|^(?:如何|能否|可以吗|怎么|是否|需要多少钱|要多少钱|不要|不必|取消|暂停|停止|不用)|^(?:分工|并行|完成|执行|处理)$/u;

// Distinct work matters more than the number of nouns. For example, a title,
// selling points and a description are one writing task.
const specialties: [string, RegExp][] = [
  [
    "调研",
    /调研|搜集|收集资料|市场研究|竞品(?:对比|分析|调查)|对标品牌|(?:研究|分析|对比|调查)竞品|查找资料/u,
  ],
  [
    "数据分析",
    /分析(?:一下)?(?:[^，。；\n]{0,14})(?:销售|数据|销量|价格|利润|成本|库存|转化|流量)|(?:销售|销量|经营|库存|数据|价格|成本|利润|定价|趋势|财务)分析|测算|核算|复盘|预测|找出(?:畅销|滞销)/u,
  ],
  [
    "方案策划",
    /(?<!拍摄)方案|推广计划|营销计划|上新计划|策划|活动计划|定价策略|运营策略|执行计划|补货建议|补货计划|选品建议|行动计划|排期表/u,
  ],
  [
    "文案",
    /文案|商品标题|产品标题|卖点|宣传语|推文|新闻稿|详情页文字|小红书笔记/u,
  ],
  [
    "图片制作",
    /修图|精修|抠图|海报|主图|详情图|白底图|宣传图|配图|封面图|设计图/u,
  ],
  [
    "视频策划",
    /分镜|拍摄清单|拍摄计划|(?:拍摄|口播|短视频|视频)脚本|拍摄方案/u,
  ],
  ["视频制作", /剪辑|混剪|成片|制作短视频|视频制作|剪成视频/u],
  [
    "整理交付",
    /汇总表|(?<!拍摄)清单|对比表|报价表|明细表|数据表|表格|[周月日]报|报告|演示文稿|幻灯片|文档|PPT|Excel|PDF/iu,
  ],
  [
    "校对验收",
    /复核|校对|交叉验证|交叉核对|独立审核|质量检查|检查数据|审核结果|核对数据/u,
  ],
];

const work =
  /整理|汇总|统计|搜集|收集|调研|调查|研究|分析|跟进|跟踪|追踪|监测|检查|核对|对比|比较|生成|制定|输出|撰写|编写|编制|准备|交付|设计|制作|完成|提供|发布|策划|找出|列出|给出|提出|写|做|复盘|优化|规划|测算|核算|精修|修图|剪辑|校对|审核|更新|处理|分工|协作|执行/u;
const deliver =
  /生成|制定|输出|撰写|编写|编制|准备|交付|设计|制作|完成|给我|发我|提交|提供|写|做|整理成|汇总成|列出|给出|提出|做成|出一份|产出/u;

function inferTeam(text: string, timing: ReturnType<typeof goalTiming>) {
  // A discussion, quoted example, existing operation or direct reply should
  // never be turned into a new goal simply because it mentions several tasks.
  if (
    text.length < 6 ||
    /@|https?:\/\/|[a-z]:\\|浏览器|电脑桌面|我的电脑|文件夹|记事本|打开网页|点击|快捷键|鼠标|键盘|后台打开|打开软件|操作电脑/iu.test(
      text,
    ) ||
    /怎么|如何|怎样|能否|可否|是否|可不可以|能不能|为什么|请问|多少钱|要多久|有什么区别|什么意思|哪些|值得吗|需不需要|假设|假如|如果|举例|举个例|例如|比如说|教我|解释一下|给我解释|翻译|润色这句话|改写这段|这句话|模拟一下|讨论一下|只想了解|提醒我|闹钟|不要|不用|不需要|别安排|别执行|别派单|先别|暂不|取消|暂停|停止|撤销|只(?:要|需)?(?:聊|回答|告诉我)|进度|执行情况|做得怎么样|做完了|完成了吗/u.test(
      text,
    ) ||
    /^(?:继续|上次|刚才|之前|你说|他说|她说|客户说|老板说|我们?已经|已经|昨天我|示例|示范|看看|查询|查看|打开|访问|启动|切换|在桌面|仅供参考|仅聊天|只对话)/u.test(
      text,
    )
  )
    return;

  const areas = specialties.filter(([, pattern]) => pattern.test(text));
  const requested = work.test(text);
  const result = deliver.test(text);
  if (!requested && !result) return;
  if (timing.mode === "daily" || timing.mode === "weekly") {
    const occurrence = /每(?:个)?(?:天|日|周|星期)(?!的)/u.exec(text);
    if (!occurrence) return;
    const before = text.slice(0, occurrence.index);
    const after = text
      .slice(occurrence.index + occurrence[0].length)
      .trimStart();
    // A recurring event in the background of a request ("每周一开会，帮我写个邀请")
    // and daily data in a historical report do not request automatic scheduling.
    const clause = after.split(/[，,。；\n]/u, 1)[0];
    const onlyTime =
      /^[一二三四五六日天1-7]?(?:(?:早上|早晨|上午|中午|下午|晚上|凌晨)?[零一二两三四五六七八九十0-9点半时分:：\s]*)?$/u.test(
        clause,
      );
    const action = onlyTime ? after : clause;
    if (
      (work.test(action) || deliver.test(action)) &&
      !/^(?:[一二三四五六日天])?的|次数/u.test(after) &&
      !/(?:过去|最近|上个月|上周|历史|按天|按周|按日|按|对比)[^，,。；\n]{0,12}$/u.test(
        before,
      )
    ) {
      return timing.mode === "weekly"
        ? "这项工作需要每周重复，建议按周安排执行和验收。"
        : "这项工作需要每天重复，建议按天安排执行和验收。";
    }
    return;
  }
  if (timing.mode === "urgent" && areas.length && result)
    return "这项工作有明确的交付要求，建议加急处理并保留验收。";
  if (
    /(?:分工协作|并行(?:完成|执行|处理)|分头(?:做|完成|处理)|组织团队|安排团队|多人协作|各自负责)/u.test(
      text,
    ) &&
    requested
  )
    return "这项工作需要分工，建议由小序安排员工协作并汇总成果。";

  // Require distinct work on both sides of a connector. Two keywords
  // inside a single "销售分析报告，限 300 字" do not represent two jobs.
  const parts = text
    .split(/然后|接着|最后|再|并且?|同时|以及|还有|和|与|[，,、；;。\n]/u)
    .filter(Boolean);
  const spans = areas
    .map(([name, pattern]) => ({
      name,
      index: parts.findIndex((part) => pattern.test(part)),
    }))
    .filter((area) => area.index >= 0);
  const distinct = new Set(spans.map((area) => area.index)).size;
  if (
    distinct >= 2 &&
    (result || parts.filter((part) => work.test(part)).length >= 2)
  ) {
    return (
      "建议分工处理" +
      spans
        .slice(0, 4)
        .map((area) => area.name)
        .join("、") +
      "，再统一验收。"
    );
  }
  // Ordered work outside the familiar business categories can still qualify.
  const first = text.search(/先|第一步/u);
  const next = first >= 0 ? text.slice(first).search(/然后|接着|再/u) : -1;
  if (
    next >= 0 &&
    result &&
    areas.length !== 1 &&
    /最后|最终|汇总/u.test(text.slice(first + next)) &&
    parts.filter((part) => work.test(part)).length >= 3
  )
    return "你列出了多个有先后顺序的步骤，建议分阶段处理并核对最终成果。";
}

// Local, reversible suggestions only. Nothing is submitted to a model, queued
// or scheduled until the user confirms the goal form.
export function goalDraft(
  input: string,
  options: { infer?: boolean; now?: Date } = {},
): GoalDraft | undefined {
  const source = input.trim();
  const match = source.match(assignment);
  if (!match && (options.infer === false || source.length > 3000)) return;
  const goal = (match?.[1] ?? source).trim();
  const text = goal.replace(
    /“[^”]*”|「[^」]*」|『[^』]*』|"[^"]*"|`[^`]*`/gu,
    "引用",
  );
  if (goal.length < 2 || question.test(text)) return;
  const timing = goalTiming(text, options.now ?? new Date());
  const operations = timing.mode === "daily" && operatingRequest(text);
  const draft = { goal, ...timing, budget: modelBudget(text), operations };
  if (match) return draft;
  const suggestion = inferTeam(text, timing);
  if (suggestion)
    return {
      ...draft,
      suggestion: operations
        ? "建议每天核对经营变化，每七轮复盘一次，最后汇总成果和风险。"
        : suggestion,
    };
}
