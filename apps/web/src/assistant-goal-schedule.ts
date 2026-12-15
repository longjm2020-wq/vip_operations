import type { GoalConfig } from "../../../packages/contracts/src/assistant-goals.js";

type Timing = {
  mode: GoalConfig["mode"];
  rounds?: string;
  hours?: string;
  start?: string;
  timingNote?: string;
};

// Limit recognition to whole numbers. In particular, never round a budget
// or silently turn half an hour into an integer deadline.
function numberOf(s?: string): number | undefined {
  if (!s) return;
  if (/^\d+$/.test(s)) return Number(s);
  const digits = "零一二三四五六七八九";
  const parts = s
    .replace("两", "二")
    .match(/^(?:([一二三四五六七八九]?)十)?([一二三四五六七八九])?$/u);
  if (!parts) return;
  return (
    (parts[1] === undefined ? 0 : (digits.indexOf(parts[1]) || 1) * 10) +
    (parts[2] ? digits.indexOf(parts[2]) : 0)
  );
}

const quantity = "([0-9]{1,5}|[一二两三四五六七八九十]{1,3})";
const countPattern = new RegExp(
  "(?:连续|持续|一共|共|坚持|执行|接下来|未来)\\s*" +
    quantity +
    "\\s*(?:个)?(天|周|星期|轮|次)",
  "u",
);
const deadlinePattern = new RegExp(
  "(?:^|[^\\d.一二两三四五六七八九十])" +
    quantity +
    "\\s*(?:个)?小时(?:内|之内)",
  "u",
);
const clockPattern = new RegExp(
  "^(上午|早上|早晨|下午|晚上|中午|凌晨)?\\s*" +
    quantity +
    "(?:[:：]([0-5]\\d)|[时点](半|[0-5]?\\d分)?)",
  "u",
);
const budgetPattern = new RegExp(
  "(?:工作模型|模型|算力)(?:总)?预算\\s*(?:为|不超过|上限|[:：])?\\s*[¥￥]?\\s*" +
    quantity +
    "\\s*元",
  "u",
);

export function modelBudget(text: string) {
  const matches = text.match(new RegExp(budgetPattern.source, "gu"));
  if (matches?.length !== 1) return;
  return numberOf(matches[0].match(budgetPattern)?.[1])?.toString();
}

const two = (n: number) => String(n).padStart(2, "0");
function localStamp(d: Date) {
  return (
    d.getFullYear() +
    "-" +
    two(d.getMonth() + 1) +
    "-" +
    two(d.getDate()) +
    "T" +
    two(d.getHours()) +
    ":" +
    two(d.getMinutes())
  );
}

// The server schedules from the first occurrence. Keep the review value in
// local wall time, just like the datetime-local field the user can edit.
function firstOccurrence(
  rest: string,
  weekly: boolean,
  now: Date,
): Partial<Timing> {
  const day =
    weekly &&
    !/^(?:\d{1,2}[:：点时]|[一二两三四五六七八九十]{1,3}[点时])/u.test(rest)
      ? rest.match(/^[一二三四五六日天1-7](?![个次轮份款])/u)?.[0]
      : undefined;
  const time = (day ? rest.slice(1) : rest).trimStart();
  const clock = time.match(clockPattern);
  const ask = { timingNote: "请核对首次开始时间。留空会立即开始。" };
  if (!clock)
    return day ||
      /^(?:早上|上午|中午|下午|晚上|凌晨|早晨|[一二两三四五六七八九十\d]+[:：点时])/u.test(
        time,
      )
      ? ask
      : {};
  if (/^[前后至到左右分\d]/u.test(time.slice(clock[0].length))) return ask;
  const [, period, h, m, suffix] = clock;
  let hour = numberOf(h);
  const minute = m
    ? Number(m)
    : suffix === "半"
      ? 30
      : Number(suffix?.slice(0, -1) || "0");
  if (hour === undefined || hour > 23 || (period && (hour > 12 || hour === 0)))
    return ask;
  if (hour === 12 && /^(?:凌晨|早上|上午|晚上)$/.test(period)) return ask;
  if (/^(?:下午|晚上)$/.test(period) && hour < 12) hour += 12;
  if (period === "中午" && hour < 12) return ask;
  const at = new Date(now);
  if (day) {
    const weekday =
      day === "天" || day === "日" ? 0 : Number(numberOf(day)) % 7;
    at.setDate(at.getDate() + ((weekday - at.getDay() + 7) % 7));
  }
  at.setHours(hour, minute, 0, 0);
  if (at <= now) at.setDate(at.getDate() + (day ? 7 : 1));
  if (at.getHours() !== hour) return ask;
  return { start: localStamp(at) };
}

export function operatingRequest(text: string) {
  return (
    /经营|店铺|销售|销量|转化率|库存|退货率|利润|电商|营业额/u.test(text) &&
    /持续经营|经营目标|经营效率|增长机会|提升|提高|改善|改进|优化|复盘|降本|降低|增长|跟踪经营|经营分析/u.test(
      text,
    )
  );
}

export function goalTiming(text: string, now: Date): Timing {
  // A weekly recap of daily operations is an output, not a second schedule.
  if (operatingRequest(text) && /每天|每日/u.test(text))
    text = text.replace(
      /每(?:个)?(?:周|星期)(?:进行一次|给我|向我|做一次|提交|生成|进行|做)?(?:汇报|复盘|总结|周报)/gu,
      "阶段复盘",
    );
  const daily = /(?:每天|每日)(?!的)/u.exec(text);
  const weekly = /每(?:个)?(?:周|星期)(?!的)/u.exec(text);
  const recurrence = daily || weekly;
  const hours = numberOf(text.match(deadlinePattern)?.[1]);
  const urgent =
    hours !== undefined ||
    /加急|紧急/.test(
      text.replace(/不(?:用|必|要|需|需要)?(?:加急|紧急)/gu, ""),
    );
  if (daily && weekly)
    return {
      mode: "once",
      timingNote: "同时提到了每天和每周，请选择一个执行周期。",
    };
  if (!recurrence) {
    if (urgent) return { mode: "urgent", hours: hours?.toString() };
    return { mode: "once" };
  }
  const mode = daily ? "daily" : "weekly";
  const rest = text.slice(recurrence.index + recurrence[0].length).trimStart();
  const count = text.match(countPattern);
  const unit = count?.[2];
  const rounds =
    unit &&
    (unit === "轮" ||
      unit === "次" ||
      (daily ? unit === "天" : /周|星期/.test(unit)))
      ? numberOf(count?.[1])?.toString()
      : undefined;
  const schedule =
    /(?:工作日|周末|节假日|每(?:个)?(?:周|星期)[一二三四五六日天1-7][、和至到~～-](?:周|星期)?[一二三四五六日天1-7]|每(?:个)?(?:天|日|周|星期)[两二三四五六七八九十2-9]次)/u.test(
      text,
    )
      ? { timingNote: "周期任务只支持固定间隔。请核对首次时间和执行轮数。" }
      : firstOccurrence(rest, !!weekly, now);
  return {
    mode,
    rounds,
    ...schedule,
    ...(urgent
      ? { timingNote: "周期任务无法同时加急，请核对执行方式和首次开始时间。" }
      : {}),
  };
}
