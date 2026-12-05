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

/** 兜底防重叠槽位（已避开顶部“想聊什么？”与打字机欢迎语区域）。 */
const FALLBACK_SLOTS: ReadonlyArray<{ xPct: number; yPct: number }> = [
  { xPct: 22, yPct: 33 },
  { xPct: 50, yPct: 35 },
  { xPct: 78, yPct: 33 },
  { xPct: 31, yPct: 54 },
  { xPct: 69, yPct: 52 },
  { xPct: 24, yPct: 72 },
  { xPct: 74, yPct: 70 },
];

/** 按当前本地时间返回简洁自然的中文时段问候。 */
export function getWelcomeTimeGreeting(hour = new Date().getHours()): string {
  if (hour < 6) return "夜深了";
  if (hour < 11) return "早上好";
  if (hour < 14) return "中午好";
  if (hour < 18) return "下午好";
  return "晚上好";
}

/** 生成待命欢迎页顶部轮播的打字机欢迎语序列。 */
export function buildWelcomeHeadlines(displayName?: string): string[] {
  const greeting = getWelcomeTimeGreeting();
  const who = displayName?.trim() ? `${greeting}，${displayName.trim()}` : greeting;
  return [
    `${who}，XUTI 智能工作台已就绪`,
    "一句话交代目标，AI 员工自动拉群协作交付",
    "智能剪辑、保真修图、音色复刻与经营决策一站协同",
    "点击下方漂浮能力卡片探索，或在底部直接告诉小序",
  ];
}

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
  {
    id: "ai-browser-pilot",
    title: "本地浏览器操控",
    category: "网页自动化",
    tagline: "右栏多标签内嵌网页与 AI 自动填表操作",
    summary:
      "在工作台右栏直接内嵌浏览外部业务网站，结合本机浏览器扩展实现点击、输入、滚动与页面信息提取。",
    highlights: [
      "支持工作台内多标签无缝切换外部平台",
      "由用户授权驱动 AI 自动完成重复网页检索与填表",
      "所有登录态与浏览记录仅保留在本地浏览器内",
    ],
    promptExample: "帮我打开右侧浏览器，检索今年春季法式连衣裙热门趋势",
    primaryAction: { kind: "stage", stage: "browser", label: "展开右侧浏览器" },
    secondaryAction: {
      kind: "prompt",
      prompt: "帮我在右侧浏览器搜索 2026 春夏女装流行色彩与面料趋势",
      label: "下达检索指令",
    },
  },
  {
    id: "ai-style-select",
    title: "AI智能选款",
    category: "商品企划",
    tagline: "以图搜款、爆款筛选与协同评分决策",
    summary:
      "上传样衣或参考图即可在图库中快速匹配相似款式，结合多维度评分与批次管理提升选款评审效率。",
    highlights: [
      "支持以图搜图快速查重与关联历史畅销款",
      "手机端随拍随传样衣图，团队实时协同打分",
      "选款定稿后一键流转至商品档案与生产排期",
    ],
    promptExample: "查看最新一批待评审选款进度，汇总高分候选款式",
    primaryAction: { kind: "route", to: "/selections", label: "进入选款协同" },
    secondaryAction: {
      kind: "prompt",
      prompt: "帮我梳理近期选款项目进度和重点高分款式",
      label: "问小序看选款",
    },
  },
  {
    id: "ai-talk-script",
    title: "口播分镜脚本",
    category: "AIGC 创作",
    tagline: "服装卖点提炼、景别编排与口播对白生成",
    summary:
      "根据单款服装卖点与受众人群，自动生成含黄金前 3 秒钩子、镜头景别与时长节奏的完整口播分镜脚本。",
    highlights: [
      "精准突出面料质感、显瘦剪裁与穿搭场景卖点",
      "自动匹配分镜画面描述，可直接送入视频生成",
      "支持按抖音/小红书不同平台节奏一键改写",
    ],
    promptExample: "为新款醋酸缎面半身裙写一段 20 秒小红书穿搭口播分镜脚本",
    primaryAction: { kind: "route", to: "/aigc?view=talk-video", label: "打开口播创作" },
    secondaryAction: {
      kind: "prompt",
      prompt: "帮我写一段 20 秒春装新款口播分镜脚本，突出面料垂坠和显瘦版型",
      label: "立即生成脚本",
    },
  },
  {
    id: "ai-voice-live",
    title: "实时语音助手",
    category: "多模态交互",
    tagline: "自然语音实时对话、查数与任务调度",
    summary:
      "解放双手直接开口沟通，小序实时听懂你的业务指令，边对话边调取经营数据、记录日程或安排 AI 员工开工。",
    highlights: [
      "支持低延迟全双工语音对话与随时自然打断",
      "口述灵感即刻转为待办、日程或执行群任务",
      "完整保留上下文，随时切入图文会话继续深聊",
    ],
    promptExample: "打开小序对话，直接告诉我今天最紧急的 3 项待办",
    primaryAction: { kind: "stage", stage: "chat", label: "进入小序对话" },
    secondaryAction: {
      kind: "prompt",
      prompt: "帮我盘点今天最重要的 3 项待办事项并排好优先级",
      label: "马上开始对话",
    },
  },
];

/** 在安全可视区域内随机采样互不重叠的卡片坐标，确保每批排列独一无二。 */
function sampleRandomSlots(
  count: number,
  rng: () => number,
): Array<{ xPct: number; yPct: number }> {
  const placed: Array<{ xPct: number; yPct: number }> = [];
  const minDx = 21;
  const minDy = 15;

  const isValid = (x: number, y: number) => {
    // 避开顶部中央「想聊什么？」与打字机欢迎语区域
    if (y < 29) return false;
    return placed.every(
      (pt) => Math.abs(pt.xPct - x) >= minDx || Math.abs(pt.yPct - y) >= minDy,
    );
  };

  for (let i = 0; i < count; i++) {
    let found: { xPct: number; yPct: number } | null = null;
    for (let attempt = 0; attempt < 160; attempt++) {
      const x = 14 + rng() * 72;
      const y = 30 + rng() * 44;
      if (isValid(x, y)) {
        found = { xPct: Number(x.toFixed(2)), yPct: Number(y.toFixed(2)) };
        break;
      }
    }
    if (!found) {
      const candidate =
        FALLBACK_SLOTS.find((slot) => isValid(slot.xPct, slot.yPct)) ||
        FALLBACK_SLOTS[i % FALLBACK_SLOTS.length];
      found = {
        xPct: Number((candidate.xPct + (rng() * 2 - 1) * 2).toFixed(2)),
        yPct: Number((candidate.yPct + (rng() * 2 - 1) * 1.5).toFixed(2)),
      };
    }
    placed.push(found);
  }
  return placed;
}

/**
 * 随机抽样一批 AI 代表性功能并生成全新随机防重叠排列。
 * 传入 `previousIds` 时优先轮换上一批未展示的能力，确保批次切换总有新鲜感。
 */
export function pickWelcomeShowcase(
  pool: ReadonlyArray<WelcomeFeatureItem> = WELCOME_FEATURE_POOL,
  count = 6,
  rng: () => number = Math.random,
  previousIds: ReadonlyArray<string> = [],
): PlacedWelcomeFeature[] {
  const safeCount = Math.min(count, pool.length);
  if (safeCount <= 0) return [];

  const shuffle = <T,>(items: T[]): T[] => {
    const arr = [...items];
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [arr[i], arr[j]] = [arr[j], arr[i]];
    }
    return arr;
  };

  const prevSet = new Set(previousIds);
  const freshPool = shuffle(pool.filter((item) => !prevSet.has(item.id)));
  const repeatPool = shuffle(pool.filter((item) => prevSet.has(item.id)));

  // 优先展示上一批未出现的能力，不足部分从余下池中随机补齐。
  const chosen = shuffle([...freshPool, ...repeatPool].slice(0, safeCount));
  const randomSlots = sampleRandomSlots(safeCount, rng);

  return chosen.map((feature, index) => {
    const base = randomSlots[index];
    const dirX = rng() > 0.5 ? 1 : -1;
    const dirY = rng() > 0.5 ? 1 : -1;
    return {
      feature,
      slot: {
        xPct: Math.max(12, Math.min(88, base.xPct)),
        yPct: Math.max(18, Math.min(76, base.yPct)),
        floatDurationSec: Number((4.8 + rng() * 2.6).toFixed(2)),
        floatDelaySec: Number((-rng() * 4).toFixed(2)),
        floatAmpX: Number((dirX * (9 + rng() * 6)).toFixed(1)),
        floatAmpY: Number((dirY * (10 + rng() * 7)).toFixed(1)),
        decodeDelayMs: 110 + index * 210,
      },
    };
  });
}

export type SwarmBody = {
  id: string;
  x: number;
  y: number;
  vx: number;
  vy: number;
  phase: number;
  speedBias: number;
  bankDeg: number;
  attracted: boolean;
};

export type SwarmArena = {
  width: number;
  height: number;
  topSafe: number;
  bottomSafe: number;
  cardWidth: number;
  cardHeight: number;
};

/** 温和位置级防穿插：确保任意两张卡片在空域内保持安全缝隙、零重叠。 */
function resolveSwarmOverlaps(
  bodies: SwarmBody[],
  minX: number,
  maxX: number,
  minY: number,
  maxY: number,
  hardX: number,
  hardY: number,
  passes = 2,
): void {
  if (bodies.length <= 1) return;
  for (let pass = 0; pass < passes; pass++) {
    for (let i = 0; i < bodies.length; i++) {
      for (let j = i + 1; j < bodies.length; j++) {
        const a = bodies[i];
        const b = bodies[j];
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const penX = hardX - Math.abs(dx);
        const penY = hardY - Math.abs(dy);
        if (penX > 0 && penY > 0) {
          if (penX < penY) {
            const push = penX * 0.52;
            const sign = dx === 0 ? 1 : Math.sign(dx);
            a.x = Math.max(minX, Math.min(maxX, a.x - sign * push));
            b.x = Math.max(minX, Math.min(maxX, b.x + sign * push));
          } else {
            const push = penY * 0.52;
            const sign = dy === 0 ? 1 : Math.sign(dy);
            a.y = Math.max(minY, Math.min(maxY, a.y - sign * push));
            b.y = Math.max(minY, Math.min(maxY, b.y + sign * push));
          }
        }
      }
    }
  }
}

/** 按当前物理空域初始化一批蜂群飞行体（从舞台外缘或错落位置切入巡航）。 */
export function createSwarmBodies(
  items: ReadonlyArray<PlacedWelcomeFeature>,
  arena: SwarmArena,
  fromEdge = false,
): SwarmBody[] {
  const minX = arena.cardWidth / 2 + 24;
  const maxX = Math.max(minX + 10, arena.width - arena.cardWidth / 2 - 24);
  const minY = arena.topSafe + arena.cardHeight / 2;
  const maxY = Math.max(
    minY + 10,
    arena.height - arena.bottomSafe - arena.cardHeight / 2,
  );

  const bodies = items.map((entry, idx) => {
    const targetX = minX + ((entry.slot.xPct - 12) / 76) * (maxX - minX);
    const targetY = minY + ((entry.slot.yPct - 28) / 48) * (maxY - minY);
    const angle = (idx / Math.max(1, items.length)) * Math.PI * 2 + 0.6;
    const speed = 42 + (idx % 3) * 11;
    // 切换新批次时从四面轻盈切入，首屏则在当前空域自然启航
    const edgeOffsetX = fromEdge ? Math.cos(angle) * 140 : 0;
    const edgeOffsetY = fromEdge ? Math.sin(angle) * 90 : 0;
    return {
      id: entry.feature.id,
      x: Math.max(minX, Math.min(maxX, targetX + edgeOffsetX)),
      y: Math.max(minY, Math.min(maxY, targetY + edgeOffsetY)),
      vx: Math.cos(angle) * speed,
      vy: Math.sin(angle) * speed * 0.72,
      phase: idx * 1.37 + 0.5,
      speedBias: 0.88 + (idx % 4) * 0.09,
      bankDeg: 0,
      attracted: false,
    };
  });

  // 首帧生成即做防重叠解穿插，杜绝换批边缘钳位时卡片贴叠
  resolveSwarmOverlaps(
    bodies,
    minX,
    maxX,
    minY,
    maxY,
    arena.cardWidth + 16,
    arena.cardHeight + 14,
    4,
  );
  return bodies;
}

/**
 * 推进一帧 Boids 蜂群飞行物理：
 * 结合分离防撞、群体齐飞、有机巡航锚点、边界柔折以及鼠标靠近刹车磁吸。
 */
export function stepSwarmBodies(
  bodies: SwarmBody[],
  arena: SwarmArena,
  dtSec: number,
  timeSec: number,
  pointer: { x: number; y: number } | null,
  leaving = false,
): void {
  const dt = Math.min(0.04, Math.max(0.004, dtSec));
  const minX = arena.cardWidth / 2 + 22;
  const maxX = Math.max(minX + 10, arena.width - arena.cardWidth / 2 - 22);
  const minY = arena.topSafe + arena.cardHeight / 2;
  const maxY = Math.max(
    minY + 10,
    arena.height - arena.bottomSafe - arena.cardHeight / 2,
  );
  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;
  const spanX = Math.max(150, (maxX - minX) * 0.36);
  const spanY = Math.max(95, (maxY - minY) * 0.3);

  // 隐形蜂群领航点在空域内缓缓画 ∞ 字巡航
  const leaderX = cx + Math.sin(timeSec * 0.3) * spanX * 0.55;
  const leaderY = cy + Math.sin(timeSec * 0.6) * spanY * 0.45;
  // 每张卡片各自围绕领航点保持舒展的蜂群编队半径，避免向同一点聚拢抱团
  const orbitX = Math.max(arena.cardWidth * 0.95, (maxX - minX) * 0.33);
  const orbitY = Math.max(arena.cardHeight * 1.9, (maxY - minY) * 0.34);

  const safeX = arena.cardWidth + 36;
  const safeY = arena.cardHeight + 30;
  const hardX = arena.cardWidth + 14;
  const hardY = arena.cardHeight + 12;
  const magnetRadius = 190;

  for (let i = 0; i < bodies.length; i++) {
    const b = bodies[i];
    let ax = 0;
    let ay = 0;
    b.attracted = false;

    if (leaving) {
      // 换批离场：向外缘轻盈散开飞离
      const outX = b.x - cx || 1;
      const outY = b.y - cy || -1;
      const dist = Math.hypot(outX, outY) || 1;
      ax += (outX / dist) * 320;
      ay += (outY / dist) * 260;
    } else {
      // 1. 群体齐飞（Alignment）+ 矩形安全盒防擦碰（Separation）
      let alignVx = 0;
      let alignVy = 0;
      let neighborCount = 0;
      for (let j = 0; j < bodies.length; j++) {
        if (i === j) continue;
        const other = bodies[j];
        const dx = b.x - other.x;
        const dy = b.y - other.y;
        const absDx = Math.abs(dx);
        const absDy = Math.abs(dy);
        if (absDx < safeX && absDy < safeY) {
          const overlapX = (safeX - absDx) / safeX;
          const overlapY = (safeY - absDy) / safeY;
          const signX = dx === 0 ? (i < j ? -1 : 1) : Math.sign(dx);
          const signY = dy === 0 ? (i < j ? -1 : 1) : Math.sign(dy);
          // 优先沿侵入更浅的轴柔和推开，同时保留轻微斜向分离，避免两张卡片迎头死锁
          if (overlapX < overlapY) {
            ax += signX * (260 + overlapX * 420);
            ay += signY * overlapY * 140;
          } else {
            ax += signX * overlapX * 160;
            ay += signY * (240 + overlapY * 380);
          }
        }
        const rawDist = Math.hypot(dx, dy);
        if (rawDist < 420) {
          alignVx += other.vx;
          alignVy += other.vy;
          neighborCount += 1;
        }
      }
      if (neighborCount > 0) {
        ax += (alignVx / neighborCount - b.vx) * 0.45;
        ay += (alignVy / neighborCount - b.vy) * 0.45;
      }

      // 2. 蜂群编队环绕领航点巡航 + 个体翼尖轻扰动
      const slotAngle =
        (i / Math.max(1, bodies.length)) * Math.PI * 2 + timeSec * 0.16;
      const anchorX = Math.max(
        minX,
        Math.min(maxX, leaderX + Math.cos(slotAngle) * orbitX),
      );
      const anchorY = Math.max(
        minY,
        Math.min(maxY, leaderY + Math.sin(slotAngle) * orbitY),
      );
      ax += (anchorX - b.x) * 0.1;
      ay += (anchorY - b.y) * 0.11;

      // 切向轻旋力，营造蜂群环绕飞翔韵律
      const swirlAngle = timeSec * 0.52 + b.phase;
      ax += Math.cos(swirlAngle) * 26;
      ay += Math.sin(swirlAngle * 1.25) * 20;

      // 3. 鼠标靠近时：主动平滑磁吸并温柔刹车，确保随时精准可点
      if (pointer) {
        const pdx = pointer.x - b.x;
        const pdy = pointer.y - b.y;
        const pdist = Math.hypot(pdx, pdy);
        if (pdist < magnetRadius) {
          b.attracted = true;
          const strength = 1 - pdist / magnetRadius;
          // 靠近后显著阻尼降速，同时向指针方向产生柔和磁吸牵引
          const damping = Math.exp(-dt * (5.5 + strength * 5.5));
          b.vx *= damping;
          b.vy *= damping;
          if (pdist > 26) {
            ax += (pdx / pdist) * strength * 115;
            ay += (pdy / pdist) * strength * 115;
          }
        }
      }

      // 4. 柔和空域边界围栏，提前顺滑转向不硬撞
      const edgePadX = 68;
      const edgePadY = 48;
      if (b.x < minX + edgePadX) ax += (minX + edgePadX - b.x) * 3.2;
      if (b.x > maxX - edgePadX) ax -= (b.x - (maxX - edgePadX)) * 3.2;
      if (b.y < minY + edgePadY) ay += (minY + edgePadY - b.y) * 3.6;
      if (b.y > maxY - edgePadY) ay -= (b.y - (maxY - edgePadY)) * 3.6;
    }

    b.vx += ax * dt;
    b.vy += ay * dt;

    // 速度柔和限幅：既像蜂群持续轻盈巡航，又不会飞太快晃眼
    const speed = Math.hypot(b.vx, b.vy);
    const maxSpeed = leaving ? 260 : b.attracted ? 46 : 68 * b.speedBias;
    const minSpeed = leaving || b.attracted ? 0 : 24 * b.speedBias;
    if (speed > maxSpeed && speed > 0.001) {
      const k = maxSpeed / speed;
      b.vx *= k;
      b.vy *= k;
    } else if (speed < minSpeed && speed > 0.001) {
      const k = minSpeed / speed;
      b.vx *= k;
      b.vy *= k;
    }

    b.x += b.vx * dt;
    b.y += b.vy * dt;

    if (!leaving) {
      if (b.x < minX) {
        b.x = minX;
        b.vx = Math.abs(b.vx) * 0.6;
      } else if (b.x > maxX) {
        b.x = maxX;
        b.vx = -Math.abs(b.vx) * 0.6;
      }
      if (b.y < minY) {
        b.y = minY;
        b.vy = Math.abs(b.vy) * 0.6;
      } else if (b.y > maxY) {
        b.y = maxY;
        b.vy = -Math.abs(b.vy) * 0.6;
      }
    }

    // 根据横向巡航速度计算极克制的飞行微倾角（磁吸悬停时归零）
    const targetBank = b.attracted
      ? 0
      : Math.max(-2.6, Math.min(2.6, b.vx * 0.038));
    b.bankDeg += (targetBank - b.bankDeg) * Math.min(1, dt * 7);
  }

  // 5. 位置级温和防穿插修正：在空域足够宽裕时确保任意两张卡片零边角贴靠重叠
  if (!leaving) {
    resolveSwarmOverlaps(bodies, minX, maxX, minY, maxY, hardX, hardY, 2);
  }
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
