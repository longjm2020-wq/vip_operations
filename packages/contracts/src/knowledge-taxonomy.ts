/**
 * 公司知识库笔记自动分类与标签提取引擎（前后端共享）。
 *
 * 设计目标：
 * 1. 剥离代码块与 [[双链]] 引用，避免因文末“推荐关联阅读”互相引用导致跨分类误判；
 * 2. 标题（权重 4）+ Markdown 章节标题（权重 2）+ 正文去重词频（权重 1，封顶防刷）综合打分；
 * 3. 每篇笔记必归属 1 个清晰主分类（category），并提取 1~4 个高辨识度细标签（tags）；
 * 4. 兼容 Markdown YAML Frontmatter 中显式声明的 category / tags。
 */

export type KnowledgeCategoryTone =
  | "amber"
  | "indigo"
  | "cyan"
  | "violet"
  | "emerald"
  | "slate";

export type KnowledgeCategoryMeta = {
  name: string;
  tone: KnowledgeCategoryTone;
  description: string;
};

export const knowledgeCategories: readonly KnowledgeCategoryMeta[] = [
  {
    name: "视觉与品牌",
    tone: "amber",
    description: "品牌 VI、平面印前、吊牌包装、商品精修与重打光规范",
  },
  {
    name: "视频与导演",
    tone: "indigo",
    description: "导演分镜、爆款短视频策划、穿戴视频拆解与跨镜头一致性",
  },
  {
    name: "后期与剪辑",
    tone: "cyan",
    description: "自动化精剪、达芬奇套底、多机位合板、卡点与多画幅重构",
  },
  {
    name: "剧本与内容",
    tone: "violet",
    description: "短剧编剧、扫榜拆书、戏剧引擎、防吃书账本与文案策划",
  },
  {
    name: "运营与增长",
    tone: "emerald",
    description: "电商运营、投流投放、选品复盘、增长策略与市场情报",
  },
  {
    name: "业务与规范",
    tone: "slate",
    description: "库存售后、面料质检、资产管理与通用团队 SOP 规范",
  },
] as const;

export const defaultKnowledgeCategory = "业务与规范";
export const knowledgeCategoryNames = knowledgeCategories.map(
  (item) => item.name,
);
export const knowledgeCategoryLimit = 32;
export const knowledgeTagLimit = 24;
export const knowledgeMaxTags = 6;

const categoryToneMap = new Map<string, KnowledgeCategoryTone>(
  knowledgeCategories.map((item) => [item.name, item.tone]),
);

/** 根据主分类名称返回对应的低饱和度色系标识。 */
export function getKnowledgeCategoryTone(
  category?: string,
): KnowledgeCategoryTone {
  return categoryToneMap.get(category || "") || "slate";
}

type KeywordRule = {
  term: string;
  weight: number;
};

type CategoryRule = {
  name: string;
  keywords: readonly KeywordRule[];
};

type TagRule = {
  tag: string;
  category: string;
  keywords: readonly KeywordRule[];
};

const categoryRules: readonly CategoryRule[] = [
  {
    name: "视觉与品牌",
    keywords: [
      { term: "品牌视觉", weight: 6 },
      { term: "vi 规范", weight: 6 },
      { term: "vi规范", weight: 6 },
      { term: "brand.md", weight: 5 },
      { term: "design tokens", weight: 4 },
      { term: "商业精修", weight: 6 },
      { term: "人像精修", weight: 5 },
      { term: "修图", weight: 6 },
      { term: "重打光", weight: 6 },
      { term: "ic-light", weight: 5 },
      { term: "高低频", weight: 5 },
      { term: "中性灰", weight: 5 },
      { term: "吊牌", weight: 6 },
      { term: "包装", weight: 4 },
      { term: "印前", weight: 6 },
      { term: "cmyk", weight: 6 },
      { term: "出血", weight: 5 },
      { term: "拼版", weight: 5 },
      { term: "刀版", weight: 5 },
      { term: "平面设计", weight: 5 },
      { term: "专色", weight: 4 },
      { term: "photoshop", weight: 4 },
      { term: "illustrator", weight: 4 },
      { term: "色彩管理", weight: 4 },
    ],
  },
  {
    name: "视频与导演",
    keywords: [
      { term: "穿戴商品视频", weight: 7 },
      { term: "自动拆解编译", weight: 7 },
      { term: "视频拆解", weight: 6 },
      { term: "商业视频导演", weight: 7 },
      { term: "电影级", weight: 4 },
      { term: "分镜", weight: 6 },
      { term: "跨镜头一致性", weight: 7 },
      { term: "景别", weight: 4 },
      { term: "机位运镜", weight: 5 },
      { term: "爆款短视频", weight: 7 },
      { term: "前3秒钩子", weight: 7 },
      { term: "前 3 秒钩子", weight: 7 },
      { term: "完播率", weight: 4 },
      { term: "口播脚本", weight: 5 },
      { term: "视频脚本", weight: 5 },
      { term: "storyboard", weight: 5 },
      { term: "vimax", weight: 4 },
      { term: "角色一致性", weight: 4 },
    ],
  },
  {
    name: "后期与剪辑",
    keywords: [
      { term: "自动化剪辑", weight: 7 },
      { term: "自动化精剪", weight: 7 },
      { term: "非破坏性", weight: 6 },
      { term: "达芬奇", weight: 6 },
      { term: "davinci", weight: 6 },
      { term: "套底", weight: 6 },
      { term: "conform", weight: 5 },
      { term: "母版响度", weight: 6 },
      { term: "ebu r128", weight: 6 },
      { term: "lufs", weight: 6 },
      { term: "剪映工程", weight: 7 },
      { term: "剪映草稿", weight: 6 },
      { term: "pyjianyingdraft", weight: 6 },
      { term: "多平台交付", weight: 6 },
      { term: "多机位", weight: 7 },
      { term: "声波合板", weight: 7 },
      { term: "自动切机位", weight: 7 },
      { term: "综艺花字", weight: 6 },
      { term: "去气口", weight: 6 },
      { term: "auto-editor", weight: 5 },
      { term: "音乐卡点", weight: 7 },
      { term: "能量波剪辑", weight: 7 },
      { term: "多画幅", weight: 7 },
      { term: "auto-reframe", weight: 6 },
      { term: "智能重构", weight: 6 },
      { term: "otio", weight: 5 },
      { term: "fcpxml", weight: 5 },
      { term: "pyscenedetect", weight: 5 },
      { term: "transnetv2", weight: 5 },
    ],
  },
  {
    name: "剧本与内容",
    keywords: [
      { term: "短剧", weight: 7 },
      { term: "网文", weight: 7 },
      { term: "扫榜拆书", weight: 7 },
      { term: "拆书", weight: 6 },
      { term: "选题基因", weight: 6 },
      { term: "商业编剧", weight: 7 },
      { term: "戏剧引擎", weight: 7 },
      { term: "剧本医生", weight: 7 },
      { term: "防吃书", weight: 7 },
      { term: "状态账本", weight: 7 },
      { term: "世界观资产", weight: 7 },
      { term: "黄金三章", weight: 5 },
      { term: "黄金前三集", weight: 5 },
      { term: "爽点", weight: 5 },
      { term: "伏笔", weight: 5 },
      { term: "大纲", weight: 4 },
      { term: "分场剧本", weight: 5 },
      { term: "ooc", weight: 4 },
      { term: "金手指", weight: 4 },
    ],
  },
  {
    name: "运营与增长",
    keywords: [
      { term: "电商运营", weight: 6 },
      { term: "投流", weight: 6 },
      { term: "千川", weight: 6 },
      { term: "信息流投放", weight: 5 },
      { term: "选品", weight: 6 },
      { term: "数据复盘", weight: 6 },
      { term: "转化率", weight: 5 },
      { term: "roi", weight: 5 },
      { term: "gmv", weight: 5 },
      { term: "私域", weight: 5 },
      { term: "增长策略", weight: 6 },
      { term: "竞品分析", weight: 5 },
      { term: "直播运营", weight: 6 },
      { term: "货盘", weight: 5 },
      { term: "爆款选品", weight: 6 },
    ],
  },
  {
    name: "业务与规范",
    keywords: [
      { term: "库存", weight: 5 },
      { term: "退货", weight: 5 },
      { term: "售后", weight: 5 },
      { term: "订单流程", weight: 5 },
      { term: "水洗标", weight: 5 },
      { term: "服装纤维", weight: 5 },
      { term: "供应链", weight: 5 },
      { term: "仓储", weight: 5 },
      { term: "入库", weight: 4 },
      { term: "报销", weight: 4 },
      { term: "考勤", weight: 4 },
      { term: "审批", weight: 4 },
    ],
  },
];

const tagRules: readonly TagRule[] = [
  // 视觉与品牌
  {
    tag: "品牌VI",
    category: "视觉与品牌",
    keywords: [
      { term: "vi 规范", weight: 6 },
      { term: "vi规范", weight: 6 },
      { term: "品牌视觉", weight: 6 },
      { term: "brand.md", weight: 5 },
      { term: "design tokens", weight: 4 },
    ],
  },
  {
    tag: "商业精修",
    category: "视觉与品牌",
    keywords: [
      { term: "商业精修", weight: 6 },
      { term: "修图", weight: 6 },
      { term: "人像精修", weight: 5 },
      { term: "高低频", weight: 4 },
      { term: "中性灰", weight: 4 },
    ],
  },
  {
    tag: "AI重打光",
    category: "视觉与品牌",
    keywords: [
      { term: "重打光", weight: 6 },
      { term: "ic-light", weight: 5 },
      { term: "打光", weight: 3 },
    ],
  },
  {
    tag: "印前交付",
    category: "视觉与品牌",
    keywords: [
      { term: "印前", weight: 6 },
      { term: "cmyk", weight: 5 },
      { term: "出血", weight: 4 },
      { term: "拼版", weight: 4 },
    ],
  },
  {
    tag: "吊牌包装",
    category: "视觉与品牌",
    keywords: [
      { term: "吊牌", weight: 6 },
      { term: "包装", weight: 5 },
      { term: "刀版", weight: 4 },
    ],
  },
  // 视频与导演
  {
    tag: "穿戴视频",
    category: "视频与导演",
    keywords: [
      { term: "穿戴商品视频", weight: 7 },
      { term: "自动拆解编译", weight: 6 },
      { term: "视频拆解", weight: 5 },
    ],
  },
  {
    tag: "爆款短视频",
    category: "视频与导演",
    keywords: [
      { term: "爆款短视频", weight: 6 },
      { term: "前3秒钩子", weight: 6 },
      { term: "前 3 秒钩子", weight: 6 },
      { term: "完播率", weight: 4 },
    ],
  },
  {
    tag: "导演分镜",
    category: "视频与导演",
    keywords: [
      { term: "视频导演", weight: 6 },
      { term: "分镜", weight: 6 },
      { term: "storyboard", weight: 5 },
      { term: "运镜", weight: 4 },
    ],
  },
  {
    tag: "跨镜头一致性",
    category: "视频与导演",
    keywords: [
      { term: "跨镜头一致性", weight: 7 },
      { term: "角色一致性", weight: 5 },
      { term: "人物漂移", weight: 4 },
    ],
  },
  {
    tag: "去AI味脚本",
    category: "视频与导演",
    keywords: [
      { term: "去ai味", weight: 5 },
      { term: "去 ai 味", weight: 5 },
      { term: "口播脚本", weight: 5 },
      { term: "脚本", weight: 3 },
    ],
  },
  // 后期与剪辑
  {
    tag: "剪映工程",
    category: "后期与剪辑",
    keywords: [
      { term: "剪映工程", weight: 7 },
      { term: "剪映草稿", weight: 6 },
      { term: "pyjianyingdraft", weight: 6 },
    ],
  },
  {
    tag: "多平台交付",
    category: "后期与剪辑",
    keywords: [
      { term: "多平台交付", weight: 6 },
      { term: "安全区", weight: 3 },
      { term: "一稿多投", weight: 4 },
    ],
  },
  {
    tag: "达芬奇套底",
    category: "后期与剪辑",
    keywords: [
      { term: "达芬奇", weight: 6 },
      { term: "套底", weight: 6 },
      { term: "非破坏性", weight: 5 },
      { term: "otio", weight: 4 },
      { term: "fcpxml", weight: 4 },
    ],
  },
  {
    tag: "响度质检",
    category: "后期与剪辑",
    keywords: [
      { term: "响度", weight: 6 },
      { term: "ebu r128", weight: 6 },
      { term: "lufs", weight: 6 },
    ],
  },
  {
    tag: "多机位合板",
    category: "后期与剪辑",
    keywords: [
      { term: "多机位", weight: 6 },
      { term: "声波合板", weight: 6 },
      { term: "自动切机位", weight: 6 },
      { term: "去气口", weight: 5 },
    ],
  },
  {
    tag: "综艺花字",
    category: "后期与剪辑",
    keywords: [
      { term: "综艺花字", weight: 6 },
      { term: "动态花字", weight: 5 },
      { term: "pyonfx", weight: 5 },
      { term: "特效字幕", weight: 4 },
    ],
  },
  {
    tag: "音乐卡点",
    category: "后期与剪辑",
    keywords: [
      { term: "音乐卡点", weight: 7 },
      { term: "能量波剪辑", weight: 6 },
      { term: "节拍网格", weight: 5 },
      { term: "beatsync", weight: 5 },
    ],
  },
  {
    tag: "多画幅重构",
    category: "后期与剪辑",
    keywords: [
      { term: "多画幅", weight: 7 },
      { term: "智能重构", weight: 6 },
      { term: "auto-reframe", weight: 6 },
      { term: "横转竖", weight: 4 },
    ],
  },
  // 剧本与内容
  {
    tag: "扫榜拆书",
    category: "剧本与内容",
    keywords: [
      { term: "扫榜", weight: 6 },
      { term: "拆书", weight: 6 },
      { term: "选题基因", weight: 6 },
      { term: "榜单", weight: 4 },
    ],
  },
  {
    tag: "短剧编剧",
    category: "剧本与内容",
    keywords: [
      { term: "短剧", weight: 6 },
      { term: "戏剧引擎", weight: 6 },
      { term: "商业编剧", weight: 6 },
      { term: "黄金前三集", weight: 5 },
    ],
  },
  {
    tag: "剧本医生",
    category: "剧本与内容",
    keywords: [
      { term: "剧本医生", weight: 6 },
      { term: "过审", weight: 4 },
      { term: "砍水", weight: 4 },
    ],
  },
  {
    tag: "防吃书账本",
    category: "剧本与内容",
    keywords: [
      { term: "防吃书", weight: 7 },
      { term: "状态账本", weight: 7 },
      { term: "真相账本", weight: 6 },
      { term: "双时间线", weight: 5 },
    ],
  },
  {
    tag: "世界观资产",
    category: "剧本与内容",
    keywords: [
      { term: "世界观", weight: 6 },
      { term: "实体资产", weight: 5 },
      { term: "伏笔", weight: 4 },
      { term: "ooc", weight: 4 },
    ],
  },
  // 运营与增长
  {
    tag: "电商运营",
    category: "运营与增长",
    keywords: [
      { term: "电商运营", weight: 6 },
      { term: "直播运营", weight: 5 },
      { term: "选品", weight: 5 },
      { term: "货盘", weight: 4 },
    ],
  },
  {
    tag: "投流投放",
    category: "运营与增长",
    keywords: [
      { term: "投流", weight: 6 },
      { term: "千川", weight: 6 },
      { term: "roi", weight: 4 },
      { term: "信息流", weight: 3 },
    ],
  },
  {
    tag: "数据复盘",
    category: "运营与增长",
    keywords: [
      { term: "数据复盘", weight: 6 },
      { term: "转化率", weight: 5 },
      { term: "竞品分析", weight: 5 },
    ],
  },
  // 业务与规范
  {
    tag: "库存与售后",
    category: "业务与规范",
    keywords: [
      { term: "库存", weight: 5 },
      { term: "退货", weight: 5 },
      { term: "售后", weight: 5 },
      { term: "订单", weight: 4 },
    ],
  },
  {
    tag: "面料与质检",
    category: "业务与规范",
    keywords: [
      { term: "服装纤维", weight: 6 },
      { term: "水洗标", weight: 5 },
      { term: "面料", weight: 4 },
      { term: "棉", weight: 2 },
    ],
  },
  {
    tag: "规范SOP",
    category: "业务与规范",
    keywords: [
      { term: "sop", weight: 4 },
      { term: "规范", weight: 2 },
      { term: "流程", weight: 2 },
    ],
  },
];

/** 清洗并规范化单个标签。 */
export function normalizeKnowledgeTag(raw: string): string {
  return raw
    .normalize("NFKC")
    .replace(/^#+/, "")
    .replace(/[\r\n\t]+/g, " ")
    .trim()
    .slice(0, knowledgeTagLimit);
}

/** 清洗标签列表（去空、去重、限长）。 */
export function normalizeKnowledgeTags(rawTags: readonly string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const item of rawTags) {
    const clean = normalizeKnowledgeTag(item);
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(clean);
    if (result.length >= knowledgeMaxTags) break;
  }
  return result;
}

/** 清洗主分类名称，若为空则返回空字符串。 */
export function normalizeKnowledgeCategory(raw?: string): string {
  if (!raw) return "";
  return raw
    .normalize("NFKC")
    .replace(/[\r\n\t]+/g, " ")
    .trim()
    .slice(0, knowledgeCategoryLimit);
}

/** 剥离 Markdown 代码块、YAML Frontmatter 和 [[双链]]，分别提取章节标题与纯正文。 */
function extractSignalText(content: string): {
  frontmatterCategory: string;
  frontmatterTags: string[];
  headings: string;
  body: string;
} {
  let text = content;
  let frontmatterCategory = "";
  const frontmatterTags: string[] = [];

  const fm = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text);
  if (fm) {
    text = text.slice(fm[0].length);
    const fmBlock = fm[1];
    const catMatch = /^\s*category\s*:\s*(.+?)\s*$/im.exec(fmBlock);
    if (catMatch) {
      frontmatterCategory = normalizeKnowledgeCategory(
        catMatch[1].replace(/^["']|["']$/g, ""),
      );
    }
    const inlineTags = /^\s*tags\s*:\s*\[([^\]]+)\]/im.exec(fmBlock);
    if (inlineTags) {
      for (const piece of inlineTags[1].split(/[,，]/)) {
        const clean = normalizeKnowledgeTag(
          piece.trim().replace(/^["']|["']$/g, ""),
        );
        if (clean) frontmatterTags.push(clean);
      }
    } else {
      const listTags = /^\s*tags\s*:\s*\r?\n((?:\s*-\s*.+\r?\n?)+)/im.exec(
        fmBlock,
      );
      if (listTags) {
        for (const line of listTags[1].split(/\r?\n/)) {
          const item = /^\s*-\s*(.+)$/.exec(line);
          if (item) {
            const clean = normalizeKnowledgeTag(
              item[1].trim().replace(/^["']|["']$/g, ""),
            );
            if (clean) frontmatterTags.push(clean);
          }
        }
      }
    }
  }

  const headingLines: string[] = [];
  const bodyLines: string[] = [];
  let fence = "";
  for (const rawLine of text.split(/\r\n?|\n/)) {
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(rawLine);
    if (fence || marker) {
      if (!fence && marker) fence = marker[1];
      else if (marker && marker[1].startsWith(fence) && !marker[2].trim())
        fence = "";
      continue;
    }
    // 跳过“推荐关联阅读”行与 [[双链]] 引用，避免引用其他分类笔记时造成分类串扰。
    if (/推荐关联阅读/.test(rawLine)) continue;
    const cleaned = rawLine
      .replace(/\[\[[^\]]+\]\]/g, " ")
      .replace(/https?:\/\/\S+/g, " ");
    const header = /^ {0,3}#{1,6}[ \t]+(.+?)\s*$/.exec(cleaned);
    if (header) {
      headingLines.push(header[1].replace(/\s+#+\s*$/, ""));
    } else {
      bodyLines.push(cleaned);
    }
  }

  return {
    frontmatterCategory,
    frontmatterTags: normalizeKnowledgeTags(frontmatterTags),
    headings: headingLines.join(" ").toLowerCase(),
    body: bodyLines.join("\n").toLowerCase(),
  };
}

/** 计算一组关键词在标题、章节标题和正文中的综合权重得分。 */
function scoreKeywords(
  rules: readonly KeywordRule[],
  titleLower: string,
  headingsLower: string,
  bodyLower: string,
): number {
  let score = 0;
  for (const { term, weight } of rules) {
    const t = term.toLowerCase();
    if (titleLower.includes(t)) score += weight * 4;
    if (headingsLower.includes(t)) score += weight * 2;
    if (bodyLower.includes(t)) {
      // 统计正文命中次数，单关键词正文最高记 2 次防止长文重复刷偏
      let count = 0;
      let idx = 0;
      while (count < 2) {
        const found = bodyLower.indexOf(t, idx);
        if (found === -1) break;
        count += 1;
        idx = found + t.length;
      }
      score += weight * count * 0.75;
    }
  }
  return score;
}

/**
 * 自动为知识笔记计算所属主分类与 1~4 个高辨识度细标签。
 * 无论是存量笔记回填，还是后续新建、导入 Markdown、编辑保存，均复用同一确定性算法。
 */
export function classifyKnowledgeNote(
  title: string,
  content: string,
): { category: string; tags: string[] } {
  const titleLower = title.normalize("NFKC").toLowerCase();
  const { frontmatterCategory, frontmatterTags, headings, body } =
    extractSignalText(content);

  // 1. 判定主分类（优先使用合法的 Frontmatter 声明，否则按多维打分取最高分）
  let category = frontmatterCategory;
  if (!category) {
    let bestName = defaultKnowledgeCategory;
    let bestScore = 0;
    for (const rule of categoryRules) {
      const score = scoreKeywords(rule.keywords, titleLower, headings, body);
      if (score > bestScore) {
        bestScore = score;
        bestName = rule.name;
      }
    }
    category = bestName;
  }

  // 2. 提取细分子标签（最多 4 个：优先 Frontmatter 显式标签 + 高分匹配标签，且优先同主分类标签）
  const scoredTags: { tag: string; score: number }[] = [];
  for (const rule of tagRules) {
    const rawScore = scoreKeywords(rule.keywords, titleLower, headings, body);
    if (rawScore <= 0) continue;
    // 属于当前主分类的细标签给予轻微加权，确保主标签与主分类高度贴合
    const bonus = rule.category === category ? 1.35 : 0.8;
    const finalScore = rawScore * bonus;
    if (finalScore >= 4.5) {
      scoredTags.push({ tag: rule.tag, score: finalScore });
    }
  }
  scoredTags.sort(
    (a, b) => b.score - a.score || a.tag.localeCompare(b.tag, "zh-CN"),
  );

  const picked = normalizeKnowledgeTags([
    ...frontmatterTags,
    ...scoredTags.slice(0, 3).map((item) => item.tag),
  ]).slice(0, 4);

  // 兜底：若正文极短未命中细标签，至少赋予主分类同名标签，保证 100% 有标签可筛
  const tags = picked.length > 0 ? picked : [category];
  return { category, tags };
}
