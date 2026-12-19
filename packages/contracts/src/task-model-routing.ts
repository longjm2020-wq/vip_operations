/**
 * 全站任务难易度评估与极致性价比算力分级路由契约（零网络开销、确定性可测试）。
 *
 * 分级原则：
 * - simple  (L1 · 极速省钱档)：寒暄/短问答、意图分类、网站解析、标题与标准、简单检索汇总、常规单步识屏/网页点击；默认关闭无效思考预算。
 * - standard(L2 · 均衡主力档)：业务数据查询分析、普通文档/HTML/表格交付、中等图文理解、识屏/浏览器首次遇阻纠错。
 * - complex (L3 · 旗舰攻坚档)：深度思考、多页完整策略策划、系统架构/疑难代码调试、跨周期经营归因、识屏/浏览器连续失败攻坚。
 */

export type TaskComplexityTier = "simple" | "standard" | "complex";
export type ReasoningEffortLevel = "none" | "low" | "medium" | "high";

export const AUTO_CHAT_MODEL_ID = "auto";

export const TASK_COMPLEXITY_LABELS: Record<TaskComplexityTier, string> = {
  simple: "极速省钱档 (L1)",
  standard: "均衡主力档 (L2)",
  complex: "旗舰攻坚档 (L3)",
};

export type ModelCostBucket = "economy" | "balanced" | "flagship" | "ultra";

export const MODEL_COST_BUCKET_LABELS: Record<ModelCostBucket, string> = {
  economy: "极速省钱",
  balanced: "均衡主力",
  flagship: "旗舰攻坚",
  ultra: "超旗舰",
};

/**
 * 识别模型所属成本梯队（兼容 AiHubMix 现行精选 4 款聊天模型及其他常见中转站模型）：
 * - economy : flash / mini / nano / haiku / lite / argon / turbo / deepseek-v4.1-flash 等（成本约为旗舰的 1/15~1/25）
 * - balanced: gemini-helium / gemini-4-hydrogen / gemini-4-carbon / deepseek-v4-pro / qwen-plus / gpt-4.1 等（成本约为旗舰的 1/4~1/6）
 * - flagship: gpt-6.2-sol / claude-sonnet / gemini-4-neon / gemini-pro / gpt-5 / qwen-max 等高性价比主力旗舰
 * - ultra   : gpt-6.3-astra / gpt-6.2-astra / claude-opus / claude-fable 等超高单价旗舰（仅用户显式指定或兜底时启用，绝不自动乱烧）
 */
export function classifyModelCostBucket(modelId: string): ModelCostBucket {
  const id = (modelId || "").toLowerCase();
  if (!id) return "balanced";
  if (/(?:gpt-6\.[23]-astra|claude[^/\s]*opus|claude[^/\s]*fable|\bo1-pro\b|\bo3-pro\b)/i.test(id)) {
    return "ultra";
  }
  if (
    /(?:^|[-/:._\s])(?:deepseek-v4\.1-flash|gemini-3\.8-flash|gemini-4-argon|flash-lite|flash|mini|nano|haiku|lite|small|turbo|argon)(?:[-/:.@]|$)/i.test(
      id,
    )
  ) {
    return "economy";
  }
  if (
    /(?:gemini-helium|gemini-4-helium|gemini-4-hydrogen|gemini-4-carbon|deepseek-v4-pro|deepseek-chat|deepseek-v3|qwen[^/\s]*plus|gpt-4\.1(?!-nano|-mini)|gpt-4o(?!-mini)|doubao|glm|kimi|moonshot)/i.test(
      id,
    )
  ) {
    return "balanced";
  }
  if (
    /(?:gpt-6\.2-sol|gpt-6|gpt-5|claude[^/\s]*sonnet|gemini-4-neon|gemini[^/\s]*pro|qwen[^/\s]*max|o3|o4|grok-4)/i.test(
      id,
    )
  ) {
    return "flagship";
  }
  return "balanced";
}

/**
 * 根据目标任务难度与是否需要视觉能力，为候选模型计算性价比优先分（分数越低越优先）。
 * 同档内精确排序确保优先选出延迟低、单价低且能力稳的型号，同时天然避开超高单价 `ultra` 模型。
 */
export function scoreModelForTaskTier(
  modelId: string,
  tier: TaskComplexityTier,
  needsVision: boolean,
): number {
  const id = (modelId || "").toLowerCase();
  const bucket = classifyModelCostBucket(id);

  // 同档内精细偏好序（AiHubMix 实测主力梯队）
  const finePreference = (patterns: RegExp[]): number => {
    const idx = patterns.findIndex((re) => re.test(id));
    return idx >= 0 ? idx : patterns.length + 5;
  };

  if (tier === "simple") {
    const bucketRank: Record<ModelCostBucket, number> = {
      economy: 0,
      balanced: 100,
      flagship: 200,
      ultra: 900,
    };
    const pref = needsVision
      ? finePreference([
          /gemini-3\.8-flash/i,
          /gemini-4-argon/i,
          /gemini-helium/i,
          /gemini-4-hydrogen/i,
          /flash/i,
          /mini|nano|haiku|lite/i,
          /gemini-4-carbon/i,
          /gemini-4-neon/i,
        ])
      : finePreference([
          /deepseek-v4\.1-flash/i,
          /gemini-3\.8-flash/i,
          /gemini-4-argon/i,
          /flash|nano|mini|turbo|lite/i,
          /gemini-helium/i,
          /gemini-4-hydrogen/i,
          /deepseek-v4-pro/i,
        ]);
    return bucketRank[bucket] + pref;
  }

  if (tier === "standard") {
    const bucketRank: Record<ModelCostBucket, number> = {
      balanced: 0,
      economy: 40,
      flagship: 100,
      ultra: 900,
    };
    const pref = needsVision
      ? finePreference([
          /gemini-helium/i,
          /gemini-4-hydrogen/i,
          /gemini-4-carbon/i,
          /gemini-3\.8-flash/i,
          /gemini-4-argon/i,
          /gemini-4-neon/i,
          /gpt-6\.2-sol/i,
          /claude-sonnet/i,
        ])
      : finePreference([
          /gemini-helium/i,
          /deepseek-v4-pro/i,
          /gemini-4-carbon/i,
          /gemini-4-hydrogen/i,
          /gemini-3\.8-flash/i,
          /gemini-4-neon/i,
          /gpt-6\.2-sol/i,
          /claude-sonnet/i,
        ]);
    return bucketRank[bucket] + pref;
  }

  // complex（旗舰攻坚档）：优先高性价比旗舰（gpt-6.2-sol / claude-sonnet / gemini-4-neon），
  // 依然将 ultra 超高单价模型排在普通旗舰之后，避免无谓烧钱
  const bucketRank: Record<ModelCostBucket, number> = {
    flagship: 0,
    balanced: 80,
    ultra: 160,
    economy: 240,
  };
  const pref = needsVision
    ? finePreference([
        /gpt-6\.2-sol/i,
        /claude-sonnet/i,
        /gemini-4-neon/i,
        /gemini-helium/i,
        /gemini-4-carbon/i,
        /gpt-6\.3-astra/i,
        /gpt-6\.2-astra/i,
        /claude-opus/i,
        /claude-fable/i,
      ])
    : finePreference([
        /gpt-6\.2-sol/i,
        /claude-sonnet/i,
        /deepseek-v4-pro/i,
        /gemini-4-neon/i,
        /gemini-helium/i,
        /gemini-4-carbon/i,
        /gpt-6\.3-astra/i,
        /gpt-6\.2-astra/i,
        /claude-opus/i,
        /claude-fable/i,
      ]);
  return bucketRank[bucket] + pref;
}

export interface ChatComplexityAssessment {
  tier: TaskComplexityTier;
  reasoningEffort: ReasoningEffortLevel;
  maxTokens: number;
  reason: string;
  estimatedSavingsPct: number;
}

const COMPLEX_CHAT_RE =
  /(?:深度(?:分析|策划|复盘|调研|思考|重构)|完整(?:方案|代码|架构|报告|计划书|商业计划)|系统架构|架构设计|根因(?:排查|分析)|算法优化|疑难(?:排查|报错|问题)|多维度(?:归因|对比|分析)|战略规划|年度(?:规划|预算|复盘)|财务模型|合同(?:审查|起草)|全链路|从0到1|从零到一|重构整个|debug|refactor|architecture)/iu;

/** 网页互动小游戏、Canvas/WebGL 或富交互前端应用：需要更强代码规划与充裕输出上限，避免 L1 挤出残缺骨架 */
const INTERACTIVE_HTML_APP_RE =
  /(?:(?:制作|做个|做一个|写个|写一个|开发|生成|创建|来个|来一个|修复).{0,16}(?:小游戏|网页游戏|网页版.{0,12}游戏|互动网页|交互网页|交互应用|canvas|webgl|3d.{0,8}(?:网页|场景|动画))|超级玛丽|马里奥|贪吃蛇|俄罗斯方块|打砖块|飞机大战|扫雷|2048|五子棋|消消乐|跳一跳|可马上玩的.{0,12}(?:网页|游戏)|(?:网页版|h5).{0,12}(?:游戏|闯关|模拟器))/iu;

const STANDARD_CHAT_RE =
  /(?:经营分析|罗盘|销售额|营业额|毛利|转化率|库存|聚水潭|发货|补货|选款|企划|跟单|采购|供应商|竞品|项目|任务|待办|日程|(?:生成|制作|做个|做一个|开发|搭建).{0,14}(?:文档|表格|报告|ppt|word|excel|html|网页|页面|小工具|看板|卡片|计算器|图片|海报|视频|音频|配音|播客)|写(?:一篇|一份|个|一个).{0,12}(?:文案|方案|邮件|周报|月报|总结|脚本|代码|sql|html|svg|网页|页面)|分析一下|对比一下|统计|汇总|表格|图表|可视化|代码|脚本|公式|函数|sql|python|typescript|react|css|html|svg|拉群|ai员工|团队协作)/iu;

const SIMPLE_CHAT_RE =
  /^(?:你好|您好|hi|hello|在吗|早上好|下午好|晚上好|谢谢|感谢|好的|明白|收到|ok|再见|拜拜|帮我翻译|翻译成|改写|润色|起个名字|取名|怎么读|是什么意思|什么是|今天几号|几点了|天气|查一下天气)/iu;

/**
 * 评估主对话单轮请求的难易度，自动决定模型算力档位、思考预算与输出上限。
 */
export function assessChatTaskComplexity(input: {
  text: string;
  historyCount?: number;
  hasAttachments?: boolean;
  hasVisionAttachment?: boolean;
  deepReasoning?: boolean;
  hasScreenContext?: boolean;
  isContinuation?: boolean;
}): ChatComplexityAssessment {
  const text = (input.text || "").trim();
  const len = text.length;

  if (input.deepReasoning) {
    return {
      tier: "complex",
      reasoningEffort: "high",
      maxTokens: 16384,
      reason: "已开启深度思考模式，路由至旗舰攻坚档",
      estimatedSavingsPct: 0,
    };
  }

  if (INTERACTIVE_HTML_APP_RE.test(text)) {
    return {
      tier: "complex",
      reasoningEffort: "medium",
      maxTokens: 16384,
      reason: "检测到网页小游戏或富交互前端应用开发需求，自动升档至旗舰攻坚档并分配充裕输出上限",
      estimatedSavingsPct: 15,
    };
  }

  if (
    COMPLEX_CHAT_RE.test(text) ||
    len >= 420 ||
    (input.hasAttachments && len >= 200) ||
    (input.isContinuation && len >= 40)
  ) {
    return {
      tier: "complex",
      reasoningEffort: "medium",
      maxTokens: 12288,
      reason: "检测到复杂策划、架构/代码或长篇深度任务，自动升档至旗舰攻坚档",
      estimatedSavingsPct: 20,
    };
  }

  if (
    input.hasAttachments ||
    input.hasVisionAttachment ||
    input.hasScreenContext ||
    input.isContinuation ||
    STANDARD_CHAT_RE.test(text) ||
    len >= 120 ||
    (input.historyCount ?? 0) >= 12
  ) {
    const needsLongOutput =
      input.isContinuation ||
      /svg|html|css|代码|组件|脚本|流程图|架构图|完整版|详细|ppt|word|excel|文档|报告|方案/iu.test(
        text,
      );
    return {
      tier: "standard",
      reasoningEffort: "low",
      maxTokens: needsLongOutput ? 10240 : 6144,
      reason: "常规业务分析、工具查询或图文/文档产出，路由至均衡主力档",
      estimatedSavingsPct: 70,
    };
  }

  if (SIMPLE_CHAT_RE.test(text) || len <= 119) {
    return {
      tier: "simple",
      reasoningEffort: "none",
      maxTokens: 2048,
      reason: "轻量问答、简短改写或日常指令，路由至极速省钱档并关闭冗余思考",
      estimatedSavingsPct: 88,
    };
  }

  return {
    tier: "standard",
    reasoningEffort: "low",
    maxTokens: 6144,
    reason: "默认路由至均衡主力档",
    estimatedSavingsPct: 70,
  };
}

export interface DesktopStepComplexityAssessment {
  tier: TaskComplexityTier;
  reasoningEffort: ReasoningEffortLevel;
  maxTokens: number;
  maxImageWidth: number;
  jpegQuality: number;
  reason: string;
}

/**
 * 评估 Computer Use 桌面识屏单步难易度：
 * - 常规顺畅步骤走极速视觉省钱档（压缩带宽与 Token、响应提速 3 倍、成本降 85%+）；
 * - 遇到拦截/不确定/多步复杂界面自动平滑升档至均衡/旗舰视觉模型攻坚。
 */
export function assessDesktopStepComplexity(input: {
  step: number;
  recentSteps?: Array<{ action?: string; result?: string }>;
  isDesktopSurface?: boolean;
  instruction?: string;
}): DesktopStepComplexityAssessment {
  const recent = (input.recentSteps || []).slice(-4);
  const recentFailures = recent.filter(
    (s) => s.result === "blocked" || s.result === "uncertain",
  ).length;
  const trailingWaits = recent
    .slice(-3)
    .filter((s) => s.action === "wait").length;

  if (recentFailures >= 2 || input.step >= 18) {
    return {
      tier: "complex",
      reasoningEffort: "low",
      maxTokens: 1000,
      maxImageWidth: 1400,
      jpegQuality: 82,
      reason: "近期连续遇阻或任务较长，自动升档旗舰视觉模型高清攻坚",
    };
  }

  if (
    recentFailures === 1 ||
    trailingWaits >= 3 ||
    input.step >= 10 ||
    /表格|公式|复杂筛选|批量核对|对账|修图参数/u.test(input.instruction || "")
  ) {
    return {
      tier: "standard",
      reasoningEffort: "low",
      maxTokens: 800,
      maxImageWidth: 1280,
      jpegQuality: 78,
      reason: "界面纠错或中等复杂度操作，升档至均衡视觉主力档",
    };
  }

  return {
    tier: "simple",
    reasoningEffort: "none",
    maxTokens: 600,
    maxImageWidth: input.isDesktopSurface ? 1152 : 1152,
    jpegQuality: 72,
    reason: "常规界面识别、点击、切换窗口或文本输入，路由至极速视觉省钱档",
  };
}

export interface BrowserStepComplexityAssessment {
  tier: TaskComplexityTier;
  reasoningEffort: ReasoningEffortLevel;
  maxTokens: number;
  reason: string;
}

/**
 * 评估 Browser Use 浏览器自动化单步难易度：
 * - 常规跳转、搜索、点击、滚动走极速省钱档；
 * - 复杂表单（大量控件）或长步骤/连续原地停滞自动升档纠错。
 */
export function assessBrowserStepComplexity(input: {
  step: number;
  recentSteps?: Array<{ kind?: string; url?: string }>;
  controlCount?: number;
}): BrowserStepComplexityAssessment {
  const recent = (input.recentSteps || []).slice(-4);
  const repeatedSameUrl =
    recent.length >= 3 &&
    recent.slice(-3).every((s) => s.url && s.url === recent[recent.length - 1]?.url);

  if (input.step >= 18 || (repeatedSameUrl && input.step >= 8)) {
    return {
      tier: "complex",
      reasoningEffort: "low",
      maxTokens: 1200,
      reason: "多步同页停滞或深层交互，自动升档旗舰模型破局",
    };
  }

  if (input.step >= 10 || (input.controlCount ?? 0) >= 75 || repeatedSameUrl) {
    return {
      tier: "standard",
      reasoningEffort: "low",
      maxTokens: 900,
      reason: "复杂页面控件较多或需要多步核对，路由至均衡主力档",
    };
  }

  return {
    tier: "simple",
    reasoningEffort: "none",
    maxTokens: 700,
    reason: "常规网页浏览、搜索、点击与信息提取，路由至极速省钱档",
  };
}
