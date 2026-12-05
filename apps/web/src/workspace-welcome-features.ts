/** 待命欢迎页 AI 代表性能力卡片定义与机器码解密、随机防重叠分布算法。 */

export type WelcomeFeatureAction =
  | { kind: "route"; to: string; label: string }
  | { kind: "stage"; stage: "chat" | "employees" | "knowledge" | "browser"; label: string }
  | { kind: "prompt"; prompt: string; label: string };

export type WelcomeFeatureItem = {
  id: string;
  title: string;
  category: string;
  tagline: string;
  summary: string;
  highlights: string[];
  promptExample: string;
  primaryAction: WelcomeFeatureAction;
  secondaryAction?: WelcomeFeatureAction;
  /** 优先保证每次随机抽样至少覆盖部分核心视觉/音视频能力。 */
  featured?: boolean;
};

export type WelcomeCardSlot = {
  /** 卡片中心点在舞台内的百分比坐标（已避开顶部“想聊什么？”与底部输入框）。 */
  xPct: number;
  yPct: number;
  floatDurationSec: number;
  floatDelaySec: number;
  floatAmpX: number;
  floatAmpY: number;
  decodeDelayMs: number;
};

export type PlacedWelcomeFeature = {
  feature: WelcomeFeatureItem;
  slot: WelcomeCardSlot;
};

/** 6 个与手绘草图一致的非重叠错落槽位（左上、中上、右上、中左、左下、右下）。 */
const BASE_SLOTS: ReadonlyArray<{
  xPct: number;
  yPct: number;
  jitterX: number;
  jitterY: number;
}> = [
  { xPct: 24, yPct: 29, jitterX: 2.4, jitterY: 2.0 },
  { xPct: 48, yPct: 25, jitterX: 2.2, jitterY: 1.8 },
  { xPct: 76, yPct: 26, jitterX: 2.4, jitterY: 2.0 },
  { xPct: 37, yPct: 48, jitterX: 2.2, jitterY: 2.0 },
  { xPct: 65, yPct: 41, jitterX: 2.2, jitterY: 2.0 },
  { xPct: 23, yPct: 67, jitterX: 2.4, jitterY: 2.0 },
  { xPct: 74, yPct: 62, jitterX: 2.4, jitterY: 2.0 },
];

/** 全站真实可用的 AI 代表性功能池。 */
export const WELCOME_FEATURE_POOL: ReadonlyArray<WelcomeFeatureItem> = [
  {
    id: "ai-smart-edit",
    title: "AI智能剪辑",
    category: "AIGC 视频",
    tagline: "爆款视频拆解复刻与多镜头自动成片",
    summary:
      "自动拆解参考视频的镜头节奏、景别构图与口播结构，结合商品素材一键编排分镜并生成高完成度展示视频。",
    highlights: [
      "智能拆解参考视频分镜脚本与镜头时长",
      "保持模特人物形象与服装版型细节高度一致",
      "支持口播对白、背景氛围与多模型自动路由",
    ],
    promptExample: "帮我拆解参考视频并结合我的商品模特图生成一条 15 秒穿搭展示视频",
    primaryAction: { kind: "route", to: "/aigc?view=talk-video", label: "进入智能剪辑" },
    secondaryAction: {
      kind: "prompt",
      prompt: "帮我拆解复刻一条穿搭展示视频，保留镜头节奏并替换成我的新款商品",
      label: "让小序直接开工",
    },
    featured: true,
  },
  {
    id: "ai-retouch",
    title: "AI修图",
    category: "AIGC 视觉",
    tagline: "服装细节保真精修与批量原片处理",
    summary:
      "面向服装电商场景的智能修图工作流，支持瑕疵去除、光影质感统一、色彩还原与本机高清原片批量直修。",
    highlights: [
      "严格保留面料纹理、版型轮廓与色准一致性",
      "支持质检员自动验收，不达标自动返工修正",
      "连接桌面助手即可直读本机文件夹无损批处理",
    ],
    promptExample: "@修图师 帮我精修最新一批商品棚拍图，保持版型和面料色泽一致",
    primaryAction: { kind: "route", to: "/aigc", label: "前往创作工作台" },
    secondaryAction: {
      kind: "prompt",
      prompt: "@修图师 帮我按品牌规范精修这批商品主图，并由质检员验收",
      label: "派单给修图师",
    },
    featured: true,
  },
  {
    id: "ai-image-gen",
    title: "AI生图",
    category: "AIGC 图像",
    tagline: "商品棚拍、场景上身与海报视觉生成",
    summary:
      "基于单件平铺或参考图快速生成多场景模特上身图、季节主题海报与详情页视觉资产，多渠道图像模型协同兜底。",
    highlights: [
      "支持参考图约束与多比例画幅精准输出",
      "自动衔接多模型线路，避免单一服务中断",
      "成片自动沉淀至作品库，支持随时复刻微调",
    ],
    promptExample: "为新款春季连衣裙生成 2 张 3:4 极简棚拍质感海报图",
    primaryAction: { kind: "route", to: "/aigc", label: "立即生成图像" },
    secondaryAction: {
      kind: "prompt",
      prompt: "为我的新款女装设计 2 张高质感主图海报，突出面料垂坠感",
      label: "用小序快速生图",
    },
    featured: true,
  },
  {
    id: "audio-clone",
    title: "音频复刻",
    category: "AIGC 语音",
    tagline: "高保真音色克隆与口播配音合成",
    summary:
      "只需极短参考音频即可复刻专属主播音色，自动匹配口播文案情绪与节奏，并无缝衔接数字人唇形同步。",
    highlights: [
      "支持自定义专属音色库与语速语调细调",
      "自动生成分镜配音音轨与精准字幕时间轴",
      "与口播视频工作流联动，一次产出完整成片",
    ],
    promptExample: "用我的品牌主播音色为这段新品卖点文案合成口播配音",
    primaryAction: { kind: "route", to: "/aigc?view=talk-video", label: "打开配音工作流" },
    secondaryAction: {
      kind: "prompt",
      prompt: "帮我撰写一段 20 秒服装新品口播脚本，准备做音色复刻配音",
      label: "先写口播脚本",
    },
    featured: true,
  },
  {
    id: "ai-team-swarm",
    title: "AI员工协作",
    category: "智能体团队",
    tagline: "自动拉群排期、分工执行与独立质检",
    summary:
      "只需说出业务目标，小序自动挑选修图师、视频师、文案师与质检员拉群协作，全流程进度透明、产物验收交付。",
    highlights: [
      "根据任务自动定编所需岗位，不拉闲置人员",
      "可视化任务看板实时追踪排队、执行与验收",
      "支持随时入群补充要求或原班人马追派新单",
    ],
    promptExample: "组织文案师、修图师和质检员，完成本周上新主图和卖点文案",
    primaryAction: { kind: "stage", stage: "employees", label: "查看 AI 员工" },
    secondaryAction: {
      kind: "prompt",
      prompt: "帮我拉群安排文案师和修图师协作完成本周新品上新素材包",
      label: "一键拉群协作",
    },
  },
  {
    id: "knowledge-sphere",
    title: "知识星球图谱",
    category: "公司知识库",
    tagline: "三维知识网络沉淀品牌规范与 SOP",
    summary:
      "用 Markdown 与双链笔记沉淀修图标准、爆款方法论与运营规范，按岗位精细授权给指定 AI 员工随时检索复用。",
    highlights: [
      "三维互动知识星球直观呈现笔记引用与授权关系",
      "完整版本历史追踪，支持回看与随时回滚",
      "AI 员工执行任务时自动查阅已授权知识规范",
    ],
    promptExample: "帮我整理一份女装详情页视觉修图规范存入公司知识库",
    primaryAction: { kind: "stage", stage: "knowledge", label: "探索知识星球" },
    secondaryAction: {
      kind: "prompt",
      prompt: "帮我起草一份服装新品上新质检 SOP，方便存入公司知识库",
      label: "生成规范草稿",
    },
  },
  {
    id: "ai-analytics",
    title: "AI经营分析",
    category: "运营决策",
    tagline: "经营核心指标诊断与异常波动洞察",
    summary:
      "自动汇总全店销售、库存周转、爆款表现与流量趋势，用清晰的数据结论指出增长机会与需优先处理的异常项。",
    highlights: [
      "每日自动提炼核心经营摘要与关键异动归因",
      "支持自然语言追问具体款号、品类或周期表现",
      "结合竞品趋势辅助定价、补货与推广决策",
    ],
    promptExample: "查看今日经营分析摘要，找出本周需要重点补货或优化的款号",
    primaryAction: { kind: "route", to: "/analytics", label: "打开经营分析" },
    secondaryAction: {
      kind: "prompt",
      prompt: "帮我总结今日经营核心指标，重点指出异常波动项",
      label: "问小序看数据",
    },
  },
  {
    id: "competitor-decode",
    title: "竞品情报拆解",
    category: "市场洞察",
    tagline: "竞品上新监控与爆款卖点结构化分析",
    summary:
      "持续追踪行业重点竞品动态、价格带分布与主推爆款，提炼可复用的视觉表达与卖点策略辅助选款定价。",
    highlights: [
      "结构化拆解竞品热销款的面料、版型与主图套路",
      "多维度对比价格带与上新节奏，快速定位空白机会",
      "支持一键分享公开分析报告给团队同步对齐",
    ],
    promptExample: "分析近期女装竞品热销趋势，提炼 3 个可借鉴的视觉卖点",
    primaryAction: { kind: "route", to: "/competitors", label: "查看竞品分析" },
    secondaryAction: {
      kind: "prompt",
      prompt: "帮我查看近期竞品分析亮点，总结值得借鉴的爆款共性",
      label: "快速提炼亮点",
    },
  },
];

/** 随机抽样并分配错落不重叠的漂浮槽位。 */
export function pickWelcomeShowcase(
  pool: ReadonlyArray<WelcomeFeatureItem> = WELCOME_FEATURE_POOL,
  count = 6,
  rng: () => number = Math.random,
): PlacedWelcomeFeature[] {
  const safeCount = Math.min(count, pool.length, BASE_SLOTS.length);
  if (safeCount <= 0) return [];

  const shuffle = <T,>(items: T[]): T[] => {
    const arr = [...items];
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [arr[i], arr[j]] = [arr[j], arr[i]];
    }
    return arr;
  };

  // 确保优先展示的 4 项代表性能力大概率出现，同时每次进入都有自然随机变化。
  const featured = shuffle(pool.filter((item) => item.featured));
  const others = shuffle(pool.filter((item) => !item.featured));
  const takeFeatured = Math.min(featured.length, Math.max(3, safeCount - 2));
  const chosen = shuffle([
    ...featured.slice(0, takeFeatured),
    ...others.slice(0, safeCount - takeFeatured),
  ]).slice(0, safeCount);

  const chosenSlots = shuffle([...BASE_SLOTS]).slice(0, safeCount);

  return chosen.map((feature, index) => {
    const base = chosenSlots[index];
    const xPct = Number(
      (base.xPct + (rng() * 2 - 1) * base.jitterX).toFixed(2),
    );
    const yPct = Number(
      (base.yPct + (rng() * 2 - 1) * base.jitterY).toFixed(2),
    );
    const dirX = index % 2 === 0 ? 1 : -1;
    const dirY = index % 3 === 0 ? -1 : 1;
    return {
      feature,
      slot: {
        xPct: Math.max(12, Math.min(88, xPct)),
        yPct: Math.max(18, Math.min(76, yPct)),
        floatDurationSec: Number((7.8 + rng() * 3.8).toFixed(2)),
        floatDelaySec: Number((-rng() * 6).toFixed(2)),
        floatAmpX: Number((dirX * (5 + rng() * 5)).toFixed(1)),
        floatAmpY: Number((dirY * (6 + rng() * 5)).toFixed(1)),
        decodeDelayMs: 140 + index * 210,
      },
    };
  });
}

const MACHINE_GLYPHS = "01011001010010110110010101#/:";

/**
 * 计算标题「先机器码快速滚动 → 逐字打字机翻译为可读文字」的当前帧内容。
 * @param target 目标中文/英文标题
 * @param elapsedMs 自该标题启动解码以来经过的毫秒数
 * @param scrambleDurationMs 纯机器码快速滚动阶段时长（毫秒）
 * @param charIntervalMs 每个字符完成翻译的步进间隔（毫秒）
 * @param seed 每张卡片独立的伪随机种子，保证各卡片机器码节奏错落
 */
export function buildDecodeFrame(
  target: string,
  elapsedMs: number,
  options?: {
    scrambleDurationMs?: number;
    charIntervalMs?: number;
    seed?: number;
  },
): {
  decodedText: string;
  scrambleText: string;
  done: boolean;
} {
  const chars = Array.from(target);
  const total = chars.length;
  if (total === 0) {
    return { decodedText: "", scrambleText: "", done: true };
  }
  const scrambleDurationMs = options?.scrambleDurationMs ?? 420;
  const charIntervalMs = options?.charIntervalMs ?? 95;
  const seed = options?.seed ?? 7;

  if (elapsedMs < 0) {
    return { decodedText: "", scrambleText: "", done: false };
  }

  const tick = Math.floor(elapsedMs / 38);
  const pickGlyph = (pos: number) => {
    const idx = Math.abs((tick * 13 + pos * 7 + seed * 19) % MACHINE_GLYPHS.length);
    return MACHINE_GLYPHS[idx];
  };

  // 阶段 1：机器码像打字机一样快速滚动展开
  if (elapsedMs < scrambleDurationMs) {
    const visibleCount = Math.min(
      total,
      Math.max(2, Math.ceil(((elapsedMs + 40) / scrambleDurationMs) * total)),
    );
    let scrambleText = "";
    for (let i = 0; i < visibleCount; i++) {
      scrambleText += pickGlyph(i);
    }
    return { decodedText: "", scrambleText, done: false };
  }

  // 阶段 2：从左到右逐字将机器码翻译为正常可读文字
  const translateElapsed = elapsedMs - scrambleDurationMs;
  const revealedCount = Math.min(
    total,
    Math.floor(translateElapsed / charIntervalMs) + 1,
  );
  if (revealedCount >= total) {
    return { decodedText: target, scrambleText: "", done: true };
  }

  const decodedText = chars.slice(0, revealedCount).join("");
  const remaining = total - revealedCount;
  // 右侧保留当前正在解码的机器码尾流（最多 3 格），呈现出清晰的翻译推进感
  const tailLen = Math.min(remaining, 3);
  let scrambleText = "";
  for (let i = 0; i < tailLen; i++) {
    scrambleText += pickGlyph(revealedCount + i);
  }
  return { decodedText, scrambleText, done: false };
}
