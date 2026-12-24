/**
 * 高定电商详情页 / 主图视觉策划与独立提示词共享引擎
 *
 * 将「全平台通用 AI 电商详情页 / 主图策划与分镜生图提示词模板」内核化为
 * 零额外 API 费用、完全确定性、可单元测试的纯计算模块：
 * 1. 9 大主流电商平台默认规格速查表；
 * 2. 5 套高定视觉美学预设 + 商业摄影预设 + RAW 级人像质感与全局负面红线；
 * 3. 模特身型与衣长/裙摆真实落点数学度量（不编造缺失数据）；
 * 4. 国标尺码表智能推算引擎（GB/T 1335.2 / GB/T 1335.1 / 国际码）；
 * 5. A/B/C/D 四类材质、非遗工艺、产地溯源与泛品类触发引擎；
 * 6. 智能极简穿搭与防穿模法则锚点；
 * 7. [图A]~[图D] 与 [产品解析图] 显式参考图角色映射；
 * 8. 1 条可选强指令前缀 + 6 个标准段落的独立生图提示词与分阶段 Markdown 工作包。
 */

/** 6 大全品类电商视觉模板（服饰 / 珠宝 / 美妆 / 3C / 家居 / 食品） */
export const DETAIL_CATEGORY_TEMPLATES = {
  apparel: {
    id: "apparel",
    label: "服饰鞋帽",
    defaultStylePreset: "morandi_orient",
    slotLabels: { front: "正面", back: "背面", side: "侧面", detail: "细节" },
    specTitle: "SIZE & FABRIC",
    specPlaceholders: ["面料成分", "克重", "版型", "洗护建议"],
    sceneStillDirective:
      "高级成衣静物与立体悬垂摄影，自然侧窗光柔和展现织物纹理、走线与辅料光泽，保留 45% 以上呼吸留白。",
    compactModules: null,
  },
  jewelry: {
    id: "jewelry",
    label: "珠宝配饰",
    defaultStylePreset: "morandi_orient",
    slotLabels: { front: "正视主图", back: "背面工艺", side: "立体侧影", detail: "镶嵌微距" },
    specTitle: "MATERIAL & CRAFT",
    specPlaceholders: ["材质成色", "宝石/珍珠规格", "链长/尺寸", "总重量(g)", "保养建议"],
    sceneStillDirective:
      "高定珠宝静物微距摄影（Cartier / Tiffany 画册审美），温润天然石材或暗调丝绒衬底，点状柔和控光精准勾勒金属切面、珍珠晕彩与微镶火彩，大面积高级负空间。",
    compactModules: [
      { id: "DP-01", name: "封面开篇", type: "hero", shot: "full", angle: "front" },
      { id: "DP-02", name: "造型氛围大片", type: "styling", shot: "full", angle: "three_quarter" },
      { id: "DP-04A", name: "材质与切面微距", type: "detail", shot: "closeup", angle: "multi" },
      { id: "DP-04B", name: "侧面弧度与比例", type: "detail", shot: "medium", angle: "side" },
      { id: "DP-06A", name: "静物艺术陈列", type: "editorial", shot: "full", angle: "custom" },
      { id: "DP-03B", name: "规格与保养档案", type: "size", shot: "none", angle: "front" },
      { id: "DP-07", name: "品牌落版收尾", type: "ending", shot: "none", angle: "front" },
    ],
  },
  beauty: {
    id: "beauty",
    label: "美妆护肤",
    defaultStylePreset: "urban_luxury",
    slotLabels: { front: "瓶身正面", back: "成分背标", side: "侧面质感", detail: "质地/滴管" },
    specTitle: "INGREDIENTS & SPEC",
    specPlaceholders: ["净含量/容量", "核心活性成分", "适用肤质", "使用方法", "保质期"],
    sceneStillDirective:
      "临床纯净高奢美妆静物摄影（Aesop / La Mer 审美），通透玻璃折射、水波/植物柔和光影、极简浅石灰岩台面，干净通透、大留白呼吸感。",
    compactModules: [
      { id: "DP-01", name: "封面主视觉", type: "hero", shot: "full", angle: "front" },
      { id: "DP-04A", name: "质地与滴管微距", type: "detail", shot: "closeup", angle: "multi" },
      { id: "DP-05", name: "核心成分溯源", type: "story", shot: "closeup", angle: "front" },
      { id: "DP-06A", name: "极简洗漱台氛围", type: "editorial", shot: "full", angle: "custom" },
      { id: "DP-03B", name: "成分与规格表", type: "size", shot: "none", angle: "front" },
      { id: "DP-07", name: "品牌落版收尾", type: "ending", shot: "none", angle: "front" },
    ],
  },
  electronics: {
    id: "electronics",
    label: "3C 数码",
    defaultStylePreset: "studio_minimal",
    slotLabels: { front: "主机正面", back: "背面/散热", side: "接口/厚度", detail: "细节/配件" },
    specTitle: "TECH SPECS",
    specPlaceholders: ["尺寸(mm)", "重量(g)", "核心芯片/参数", "接口/续航", "包装清单"],
    sceneStillDirective:
      "包豪斯极简工业设计摄影（Apple / Sony / Dieter Rams 审美），精准金属拉丝与阳极氧化质感，冷灰无缝背景，利落硬软结合轮廓光，零杂物大留白。",
    compactModules: [
      { id: "DP-01", name: "产品工业美学封面", type: "hero", shot: "full", angle: "front" },
      { id: "DP-04A", name: "接口与材质工艺微距", type: "detail", shot: "closeup", angle: "side" },
      { id: "DP-05", name: "核心结构与设计解析", type: "story", shot: "closeup", angle: "multi" },
      { id: "DP-06A", name: "极简桌面使用场景", type: "editorial", shot: "full", angle: "custom" },
      { id: "DP-03B", name: "核心技术规格表", type: "size", shot: "none", angle: "front" },
      { id: "DP-07", name: "品牌落版收尾", type: "ending", shot: "none", angle: "front" },
    ],
  },
  home: {
    id: "home",
    label: "家居百货",
    defaultStylePreset: "french_relaxed",
    slotLabels: { front: "整体外观", back: "背面/底部", side: "侧面比例", detail: "肌理细节" },
    specTitle: "DIMENSIONS & CARE",
    specPlaceholders: ["长×宽×高(cm)", "主要材质", "重量", "适用空间", "清洁养护"],
    sceneStillDirective:
      "北欧/日系侘寂生活方式摄影（Kinfolk / MUJI 审美），原木与亚麻自然质感，柔和午后斜照窗景光影，松弛克制的生活氛围与充足负空间。",
    compactModules: [
      { id: "DP-01", name: "空间氛围封面", type: "hero", shot: "full", angle: "front" },
      { id: "DP-04A", name: "材质与收边微距", type: "detail", shot: "closeup", angle: "multi" },
      { id: "DP-06A", name: "自然家居场景陈列", type: "editorial", shot: "full", angle: "custom" },
      { id: "DP-06B", name: "细节局部光影特写", type: "detail", shot: "medium", angle: "three_quarter" },
      { id: "DP-03B", name: "尺寸与养护档案", type: "size", shot: "none", angle: "front" },
      { id: "DP-07", name: "品牌落版收尾", type: "ending", shot: "none", angle: "front" },
    ],
  },
  food: {
    id: "food",
    label: "食品礼盒",
    defaultStylePreset: "morandi_orient",
    slotLabels: { front: "礼盒正面", back: "营养背标", side: "开盒侧景", detail: "食材特写" },
    specTitle: "INFO & ORIGIN",
    specPlaceholders: ["净含量/规格", "原料产地", "配料表", "保质期", "储存方式"],
    sceneStillDirective:
      "东方食尚高端礼盒与食材静物摄影，温润陶瓷/原木/素宣布景，柔和自然侧逆光呈现新鲜饱满肌理与雅致礼赠高级感，留白充裕。",
    compactModules: [
      { id: "DP-01", name: "礼盒雅致封面", type: "hero", shot: "full", angle: "front" },
      { id: "DP-04A", name: "原料风味微距特写", type: "detail", shot: "closeup", angle: "multi" },
      { id: "DP-05", name: "产地与古法工艺溯源", type: "story", shot: "closeup", angle: "front" },
      { id: "DP-06A", name: "茶席/礼赠氛围陈列", type: "editorial", shot: "full", angle: "custom" },
      { id: "DP-03B", name: "配料与规格档案", type: "size", shot: "none", angle: "front" },
      { id: "DP-07", name: "品牌落版收尾", type: "ending", shot: "none", angle: "front" },
    ],
  },
};

/** 解析类目模板（缺省返回服饰鞋帽） */
export function resolveCategoryTemplate(categoryId) {
  return DETAIL_CATEGORY_TEMPLATES[categoryId] || DETAIL_CATEGORY_TEMPLATES.apparel;
}

/** 9 大主流电商平台默认规格速查表 */
export const DETAIL_PLATFORM_PRESETS = {
  taobao: {
    id: "taobao",
    label: "天猫 / 淘宝",
    shortDesc: "详情 750px 自动切片 · 主图 800",
    detailWidth: 750,
    maxSliceHeight: 1500,
    mainSize: [800, 800],
    mainMaxBytes: 480 * 1024,
    ratios: { parse_sheet: "16:9", detail_page: "9:16", main_image: "1:1" },
    recommendedDetailCount: "10–14 张",
    recommendedMainCount: 5,
    focus: "品牌调性与质感叙事并重，注重详情转化闭环",
  },
  jd: {
    id: "jd",
    label: "京东",
    shortDesc: "详情 750px 切片 · 卖点参数直给",
    detailWidth: 750,
    maxSliceHeight: 1500,
    mainSize: [800, 800],
    mainMaxBytes: 600 * 1024,
    ratios: { parse_sheet: "16:9", detail_page: "9:16", main_image: "1:1" },
    recommendedDetailCount: "8–12 张",
    recommendedMainCount: 5,
    focus: "卖点直给、参数与材质背书清晰、信任感强",
  },
  vipshop: {
    id: "vipshop",
    label: "唯品会",
    shortDesc: "详情 790px · 主图 3:4",
    detailWidth: 790,
    maxSliceHeight: 1600,
    mainSize: [1000, 1333],
    mainMaxBytes: 1024 * 1024,
    ratios: { parse_sheet: "16:9", detail_page: "3:4", main_image: "3:4" },
    recommendedDetailCount: "8–12 张",
    recommendedMainCount: 5,
    focus: "高质感女装穿搭画册感，版型细节与实测尺码清晰",
  },
  douyin: {
    id: "douyin",
    label: "抖音电商",
    shortDesc: "详情 1080px · 首屏强视觉钩子",
    detailWidth: 1080,
    maxSliceHeight: 1920,
    mainSize: [1080, 1080],
    mainMaxBytes: 1536 * 1024,
    ratios: { parse_sheet: "16:9", detail_page: "9:16", main_image: "3:4" },
    recommendedDetailCount: "8–10 张",
    recommendedMainCount: 5,
    focus: "首屏强钩子、高视觉冲击力、移动端大字号可读",
  },
  xiaohongshu: {
    id: "xiaohongshu",
    label: "小红书电商",
    shortDesc: "3:4 杂志画册 · PLOG 穿搭氛围",
    detailWidth: 1242,
    maxSliceHeight: 1656,
    mainSize: [1242, 1656],
    mainMaxBytes: 2048 * 1024,
    ratios: { parse_sheet: "16:9", detail_page: "3:4", main_image: "3:4" },
    recommendedDetailCount: "6–10 张",
    recommendedMainCount: 6,
    focus: "强杂志感 / PLOG 真实穿搭氛围，克制去营销感",
  },
  pdd: {
    id: "pdd",
    label: "拼多多",
    shortDesc: "详情 750px · 高对比直观卖点",
    detailWidth: 750,
    maxSliceHeight: 1500,
    mainSize: [800, 800],
    mainMaxBytes: 500 * 1024,
    ratios: { parse_sheet: "16:9", detail_page: "9:16", main_image: "1:1" },
    recommendedDetailCount: "6–8 张",
    recommendedMainCount: 5,
    focus: "信息直观明确、对比突出、高性价比与品质感知",
  },
  wechat: {
    id: "wechat",
    label: "微信小店 / 视频号",
    shortDesc: "详情 1080px · 柔和精致工艺故事",
    detailWidth: 1080,
    maxSliceHeight: 1920,
    mainSize: [1080, 1080],
    mainMaxBytes: 1536 * 1024,
    ratios: { parse_sheet: "16:9", detail_page: "9:16", main_image: "1:1" },
    recommendedDetailCount: "8–12 张",
    recommendedMainCount: 5,
    focus: "调性柔和精致，强调工艺故事与礼赠/生活场景",
  },
  dewu: {
    id: "dewu",
    label: "得物",
    shortDesc: "极简棚拍质感 · 细节微距与版型",
    detailWidth: 1080,
    maxSliceHeight: 1440,
    mainSize: [1080, 1080],
    mainMaxBytes: 1536 * 1024,
    ratios: { parse_sheet: "16:9", detail_page: "3:4", main_image: "1:1" },
    recommendedDetailCount: "6–8 张",
    recommendedMainCount: 5,
    focus: "极简工业风/棚拍质感，细节微距与版型精准度",
  },
  overseas: {
    id: "overseas",
    label: "Amazon / Shopify",
    shortDesc: "横屏 A+ 1464px · 主图 4:5",
    detailWidth: 1464,
    maxSliceHeight: 1800,
    mainSize: [1200, 1500],
    mainMaxBytes: 2048 * 1024,
    ratios: { parse_sheet: "16:9", detail_page: "16:9", main_image: "4:5" },
    recommendedDetailCount: "6–9 张",
    recommendedMainCount: 6,
    focus: "英文/多语言简练卖点、场景生活化、参数图表化",
  },
};

/** 5 套高定视觉美学预设 */
export const VISUAL_STYLE_PRESETS = [
  {
    id: "morandi_orient",
    label: "新中式高定",
    keywords: "莫兰迪色系、国风、新中式、侘寂风、极简留白、克制高级、杂志叙事感",
    defaultTheme: "morandi_orient",
    sceneFallback: "素雅微水泥与原木格栅构成的东方侘寂静谧庭院/画室空间，柔和斜照自然窗光",
    stylingPalette: "米白、燕麦、暖灰、温润珍珠白与浅赭石低饱和莫兰迪配色",
  },
  {
    id: "urban_luxury",
    label: "现代都市轻奢",
    keywords: "高级灰驼、静奢老钱风、利落建筑感、克制极简、杂志大片、通透自然光",
    defaultTheme: "editorial_light",
    sceneFallback: "现代极简石灰岩与落地玻璃艺术展廊空间，干净利落的几何自然光影",
    stylingPalette: "象牙白、浅驼、炭灰与细小哑光金属低饱和配色",
  },
  {
    id: "french_relaxed",
    label: "法式松弛自然",
    keywords: "奶油米白、法式复古、午后阳光、松弛叙事、胶片柔焦、自然呼吸感",
    defaultTheme: "minimal_luxury",
    sceneFallback: "带法式石膏线条与亚麻纱帘的明亮复古公寓窗边，温柔午后暖阳洒落",
    stylingPalette: "奶油白、裸杏、复古茶褐与做旧浅金配饰",
  },
  {
    id: "studio_minimal",
    label: "极简棚拍画册",
    keywords: "无杂物纯色棚拍、柔光箱塑形、材质高锐还原、版型精准、画册留白",
    defaultTheme: "editorial_light",
    sceneFallback: "高级暖灰/浅米色无缝摄影背景纸商业影棚，柔和顶侧光勾勒轮廓与织纹",
    stylingPalette: "纯白、浅灰、黑曜极简克制配色，最大限度突出产品本体",
  },
  {
    id: "lifestyle_global",
    label: "跨境生活叙事",
    keywords: "阳光户外生活感、真实松弛、自然肤色、清晰卖点层级、国际独立站审美",
    defaultTheme: "editorial_light",
    sceneFallback: "地中海浅色石材庭院或干净现代家居露台，通透自然日光与浅景深绿植",
    stylingPalette: "原白、亚麻米、浅沙色与天然草编/皮革低饱和日常配件",
  },
];

export const DEFAULT_PROMPT_PREFIX =
  "直接生图，请深度思考，但禁止输出思考过程和询问我";

export const DEFAULT_PHOTOGRAPHY_PRESET =
  "大片级商业人像摄影，索尼 A7R IV，85mm 镜头，f/1.4 光圈，柯达 Portra 400 胶片质感，自然阳光，电影级光影，画面干净通透，主体清晰，背景层次分明，材质纹理完整自然。";

export const DEFAULT_STILL_LIFE_PHOTOGRAPHY_PRESET =
  "大片级商业静物与织物摄影，索尼 A7R IV，90mm 微距/中焦镜头，f/4 光圈，柯达 Portra 400 胶片质感，柔和自然侧逆光，画面干净通透，主体轮廓立体，纤维纹理、走线与辅料光泽完整清晰。";

export const PORTRAIT_REALISM_RULES =
  "保持 [图C] 原模特身份特征、五官比例、脸型骨相与东方/原生气质完全不变，呈现高端品牌商业模特质感。发丝根根分明带自然健康光泽；极简清透裸妆，野生自然眉、干净眼妆、裸粉唇色，眼神明亮有神，表情松弛从容；去除明显瑕疵、暗沉、疲态与杂乱碎发。真实自然皮肤质感，保留清晰毛孔、面部绒毛、细微干纹、鼻翼纹理、眼下细纹和自然肤色差异，局部轻微泛红与淡雀斑，皮肤表面具有真实微起伏和细腻颗粒感，柔和侧光揭示皮肤肌理，自然高光克制，白皙通透但不过曝，RAW 级真实影像，商业精修但不磨皮。禁止过度锐化、色斑、噪点、碎纹崩坏和画面畸变。";

/**
 * 锁脸专用人像质感规则：
 * 移除会篡改参考图五官与妆容的“野生自然眉、裸粉唇色、淡雀斑、局部轻微泛红”等强覆盖词，
 * 100% 忠实复刻人脸主锚点的五官骨相与原生妆感气质。
 */
export const FACE_LOCKED_PORTRAIT_REALISM_RULES =
  "100% 忠实复刻人脸主锚点（Image 1 / 第1张参考图 / <IMAGE_1>）的真实眼型、双眼皮形态、眉形、眼距、鼻梁与鼻翼比例、唇形、颧骨与下颌线骨相、发际线及原生妆感气质，绝不重画或替换妆容五官。仅在统一本屏自然光线与商业精修肤质的前提下融入画面：发丝根根分明带自然光泽，眼神明亮自然，去除明显瑕疵与暗沉；保留真实自然皮肤毛孔肌理、细微面部绒毛与柔和光影微起伏，自然克制高光、通透不过曝，RAW 级真实影像，商业精修但不磨皮、不塑料脸。禁止过度锐化、色斑、噪点、碎纹崩坏与畸变。";

export const GLOBAL_NEGATIVE_RULES =
  "禁止改变人物身份、五官比例、脸型骨相；禁止 AI 假脸、网红滤镜、过度美颜、过度磨皮、塑料皮肤、蜡像感；禁止浓妆、夸张睫毛、大眼瘦脸过度、皮肤过白过曝；禁止脸部模糊、眼神空洞、面部比例失衡、鼻子变形、嘴唇变形、牙齿异常；禁止手指畸形、脖子变长、头身比例异常；禁止服饰细节融合二创、明显色差、辅料刻字改变、穿模（如项链戳穿衣领、包包穿入衣袖）；禁止露出模特原图无关运动内搭/打底衣物；禁止重绘或扭曲品牌 LOGO；禁止文字堆叠挤压、错别字乱码、侵权字体感及违禁广告词；禁止文字与背景或服装色彩相近融在一起导致辨识不清；禁止廉价电商促销贴纸、花哨角标、多重画框、密集文字墙、拼贴拥挤感及每屏重复雷同摆拍。";

/** 大牌静奢编辑部审美守则 */
export const QUIET_LUXURY_DIRECTIVE =
  "高定杂志编辑部审美（Kinfolk / Lemaire / VOGUE 极简画册质感），坚持一屏一视觉焦点、45%–70% 负空间呼吸留白与克制色彩层次；严禁廉价电商大促感、花哨贴纸、多重边框、每屏堆砌卖点标签或把冗长搜索标题直接印在画面上。";

/**
 * 大牌画册短标题提炼器：自动剥离【...】促销前缀、年份季节与冗余词，
 * 避免淘宝 SEO 长标题直接印在杂志封面上破坏高级感。
 */
export function distillEditorialCopy(project) {
  const product = project?.product || {};
  const rawName = String(product.name || project?.name || "").trim();
  const stripped = rawName
    .replace(/【[^】]*】/g, " ")
    .replace(/\[[^\]]*\]/g, " ")
    .replace(/\b20\d{2}\b/g, " ")
    .replace(/(?:春季|夏季|秋季|冬季|春装|夏装|秋装|冬装|新款|爆款|正品|现货|包邮|显瘦|气质|高级感|百搭|法式|复古|重工|非遗|系带|圆领|短袖|长袖|无袖|收腰|宽松|装饰)/g, " ")
    .replace(/[^\w\u4e00-\u9fff]+/g, " ")
    .trim();

  const category = String(product.category || "").trim();
  const materialClean = String(product.material || "")
    .replace(/[（(][^）)]*[）)]/g, "")
    .replace(/\s+/g, " ")
    .trim();

  const coreParts = stripped.split(/\s+/).filter(Boolean);
  let shortTitle = coreParts.join("") || category || rawName.slice(0, 10);
  if (Array.from(shortTitle).length > 10) {
    // 优先保留“关键工艺/面料 + 品类”
    const prefixHit = ["香云纱", "宋锦", "蜀锦", "云锦", "苏绣", "缂丝", "山羊绒", "羊绒", "桑蚕丝", "真丝", "亚麻", "绵羊毛", "醋酸"]
      .find((k) => rawName.includes(k) || materialClean.includes(k));
    if (prefixHit && category && !prefixHit.includes(category)) {
      shortTitle = `${prefixHit} · ${category}`;
    } else if (category) {
      shortTitle = category;
    } else {
      shortTitle = Array.from(shortTitle).slice(0, 10).join("");
    }
  }

  const toneFirst = String(project?.brand?.tone || "")
    .split(/[\/、，,\s]+/)
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, 2)
    .join(" · ");
  const firstSellingClause = (Array.isArray(product.sellingPoints) ? product.sellingPoints : [])
    .map((s) =>
      String(s || "")
        .split(/[，,。；;！!\n]+/)
        .map((part) => part.trim())
        .filter(Boolean)[0] || "",
    )
    .find(Boolean) || "";
  const shortSubtitleRaw = [materialClean, toneFirst]
    .filter(Boolean)
    .join(" · ");
  const shortSubtitle = (shortSubtitleRaw || firstSellingClause).slice(0, 18);

  return {
    shortTitle: shortTitle || "新品画册",
    shortSubtitle: shortSubtitle || (product.primaryColor ? String(product.primaryColor).slice(0, 14) : ""),
  };
}

/** 根据模块类型划分纯净视觉角色，彻底杜绝人像/穿搭/摄影参数污染纯表格与微距页 */
export function resolveModuleVisualRole(module) {
  if (!module) return "pure_editorial";
  if (module.type === "parse_sheet") return "parse_sheet";
  if (["size", "material", "fitting"].includes(module.type)) return "spec_sheet";
  if (["detail", "story"].includes(module.type) || module.id === "MAIN-005" || /4\s*宫格|多角度细节/.test(module.name || "")) {
    return "macro_still";
  }
  if (module.type === "hero") return "cover";
  if (module.type === "ending") return "ending";
  if (module.type === "model" || (module.id && module.id.startsWith("MAIN-"))) {
    return "pure_editorial";
  }
  return "editorial_model";
}

/** 差异化电影感无字大片机位剧本（消除多屏雷同摆拍） */
const EDITORIAL_SHOT_SCRIPTS = {
  "DP-06A": "极简建筑光影全景静立，人物居画面偏左或右侧三分线，保留大面积纯净墙面与柔和自然光影负空间，气场沉静克制。",
  "DP-06B": "自然漫步轻盈动态抓拍，步伐从容，衣摆/裙摆随空气微微扬起，模特低眸或远眺不看镜头，真实电影呼吸感。",
  "DP-06C": "柔和斜照窗光半身倚靠或微侧 3/4 回眸，突出肩颈线条、领口与侧面垂坠廓形，背景极简虚化。",
  "DP-06D": "电影级氛围感近景特写，聚焦领口工艺、袖口细节与指尖自然微姿，光影勾勒高级织物光泽与情绪留白。",
  "DP-06E": "全景背面剪裁与走位背影，极简对称构图完整展现后领、腰线收束与衣摆真实落点。",
  "DP-06F": "中景正面松弛站姿，自然斜侧光柔和照亮服装正面纹理与立体层次，不刻意摆拍。",
  "DP-06G": "木椅或石阶半身坐姿/倚靠意境画面，姿态舒展高级，展现静谧生活方式氛围。",
  "DP-06H": "柔和逆光行走抓拍，透出丝质/天然面料轻盈通透肌理，留白充足。",
  "DP-06I": "极简建筑线条低仰或轻微俯拍视角，拉长整体比例与空间纵深感。",
  "DP-06J": "静谧空间背影回头瞬间，发丝轻扬，眼神温和克制，尾声叙事感拉满。",
};

/** 获取视觉美学预设（缺省返回新中式高定） */
export function resolveVisualStylePreset(presetId) {
  return (
    VISUAL_STYLE_PRESETS.find((item) => item.id === presetId) ||
    VISUAL_STYLE_PRESETS[0]
  );
}

/** 获取平台默认规格（缺省返回天猫/淘宝） */
export function resolvePlatformPreset(platformId) {
  return DETAIL_PLATFORM_PRESETS[platformId] || DETAIL_PLATFORM_PRESETS.taobao;
}

/** 解析安全正数，无效值返回 null */
function posNum(raw) {
  if (raw === null || raw === undefined || raw === "") return null;
  const n = typeof raw === "number" ? raw : Number(String(raw).replace(/[^\d.-]/g, ""));
  return Number.isFinite(n) && n > 0 && n < 500 ? n : null;
}

/**
 * 模特身型与衣长/裙摆真实落点数学度量。
 * 若缺少高肩点/肩峰点至脚底长度或衣长数据，则返回 null，绝不编造。
 */
export function computeHemlineDrop(personFit) {
  if (!personFit || typeof personFit !== "object") return null;
  const garmentLen = posNum(personFit.garmentLengthCm);
  const highShoulder = posNum(personFit.highShoulderToFloorCm);
  const shoulderPoint = posNum(personFit.shoulderPointToFloorCm);
  const referenceFloor = highShoulder ?? shoulderPoint;
  if (!garmentLen || !referenceFloor) return null;

  const refLabel = highShoulder ? "高肩点至脚底" : "肩峰点至脚底";
  const clearanceCm = Math.round((referenceFloor - garmentLen) * 10) / 10;
  const ratio = garmentLen / referenceFloor;

  let zone = "";
  if (clearanceCm <= 4) {
    zone = "接近及地 / 轻扫脚面";
  } else if (clearanceCm <= 16) {
    zone = "脚踝上方 / 及踝长款位置";
  } else if (clearanceCm <= 32) {
    zone = "小腿肚偏下 / 脚踝上方位置";
  } else if (clearanceCm <= 46) {
    zone = "小腿肚中部 / 过膝中长款位置";
  } else if (clearanceCm <= 58) {
    zone = "膝盖附近 / 膝上或齐膝位置";
  } else if (clearanceCm <= 78) {
    zone = "大腿中下段位置";
  } else {
    zone = "腰臀附近 / 短款上装位置";
  }

  return {
    garmentLengthCm: garmentLen,
    referenceLabel: refLabel,
    referenceCm: referenceFloor,
    clearanceCm,
    coverageRatio: Math.round(ratio * 1000) / 1000,
    zone,
    description: `${refLabel} ${referenceFloor}cm，衣长/裙长 ${garmentLen}cm → 衣摆/裙摆离地约 ${Math.max(0, Math.round(clearanceCm))}cm，落在模特「${zone}」`,
  };
}

/** 标准服装尺码序列与国标档差定义 */
const SIZE_ORDER = ["XXS", "XS", "S", "M", "L", "XL", "XXL", "2XL", "3XL", "4XL", "5XL"];
const CANONICAL_SIZE_MAP = { XXL: "2XL", XXXL: "3XL", XXXXL: "4XL" };
const CANONICAL_ORDER = ["XXS", "XS", "S", "M", "L", "XL", "2XL", "3XL", "4XL", "5XL"];

const STANDARD_GRADING = {
  "GB/T 1335.2-2008": {
    label: "GB/T 1335.2-2008（中国女装国标）",
    chest: 4,
    waist: 4,
    hip: 4,
    shoulder: 1.2,
    length: 1.5,
    sleeve: 1,
    weightKg: 6,
  },
  "GB/T 1335.1-2008": {
    label: "GB/T 1335.1-2008（中国男装国标）",
    chest: 4,
    waist: 4,
    hip: 4,
    shoulder: 1.5,
    length: 2,
    sleeve: 1,
    weightKg: 7.5,
  },
  INTL: {
    label: "国际标准女装码（INTL）",
    chest: 4,
    waist: 4,
    hip: 4,
    shoulder: 1.2,
    length: 1.5,
    sleeve: 1,
    weightKg: 6,
  },
};

function normalizeSizeToken(raw) {
  const token = String(raw || "")
    .trim()
    .toUpperCase()
    .replace(/码$/u, "");
  return CANONICAL_SIZE_MAP[token] || token;
}

/** 解析目标尺码范围字符串（如 "L-3XL" / "S~XL" / "M,L,XL"） */
export function parseSizeRange(rangeStr) {
  const text = String(rangeStr || "")
    .trim()
    .toUpperCase();
  if (!text) return ["S", "M", "L", "XL"];
  if (/[,，、/\s]+/.test(text) && !text.includes("-") && !text.includes("~") && !text.includes("–")) {
    const tokens = text
      .split(/[,，、/\s]+/)
      .map(normalizeSizeToken)
      .filter((t) => SIZE_ORDER.includes(t));
    if (tokens.length) return [...new Set(tokens)];
  }
  const parts = text.split(/[-–—~到至]+/).map(normalizeSizeToken);
  if (parts.length === 2) {
    const startIdx = CANONICAL_ORDER.indexOf(parts[0]);
    const endIdx = CANONICAL_ORDER.indexOf(parts[1]);
    if (startIdx >= 0 && endIdx >= startIdx) {
      return CANONICAL_ORDER.slice(startIdx, endIdx + 1);
    }
  }
  return ["S", "M", "L", "XL"];
}

function roundHalf(val) {
  return Math.round(val * 2) / 2;
}

function formatCm(val) {
  return Number.isInteger(val) ? String(val) : val.toFixed(1).replace(/\.0$/, "");
}

/**
 * 国标尺码表智能推算引擎。
 * 若未开启推算或缺少基准码任何关键实测值，则返回 null（不编造缺失数据）。
 */
export function inferSizeChart(personFit) {
  if (!personFit || typeof personFit !== "object") return null;
  if (personFit.autoInferSizeChart === false) return null;

  const baseBust = posNum(personFit.garmentBustCm);
  const baseWaist = posNum(personFit.garmentWaistCm);
  const baseHip = posNum(personFit.garmentHipCm);
  const baseShoulder = posNum(personFit.shoulderWidthCm);
  const baseLength = posNum(personFit.garmentLengthCm);
  const baseSleeve = posNum(personFit.sleeveLengthCm);
  const baseWeight = posNum(personFit.weightKg);

  // 至少需要 2 项真实实测尺寸才允许按国标档差推算
  const measuredCount = [
    baseBust,
    baseWaist,
    baseHip,
    baseShoulder,
    baseLength,
    baseSleeve,
  ].filter((v) => v !== null).length;
  if (measuredCount < 2) return null;

  const standardKey = STANDARD_GRADING[personFit.sizeStandard]
    ? personFit.sizeStandard
    : "GB/T 1335.2-2008";
  const grade = STANDARD_GRADING[standardKey];
  const baseSize = normalizeSizeToken(
    personFit.baseSize || personFit.tryOnSize || "M",
  );
  const baseIdx = CANONICAL_ORDER.indexOf(baseSize);
  if (baseIdx < 0) return null;

  const sizes = parseSizeRange(personFit.targetSizeRange || "S-XL");
  const columns = ["尺码"];
  if (baseShoulder !== null) columns.push("肩宽");
  if (baseBust !== null) columns.push("胸围");
  if (baseWaist !== null) columns.push("腰围");
  if (baseHip !== null) columns.push("臀围");
  if (baseSleeve !== null) columns.push("袖长");
  if (baseLength !== null) columns.push("衣长/裙长");
  if (baseWeight !== null) columns.push("参考体重(kg)");

  const rows = sizes.map((size) => {
    const idx = CANONICAL_ORDER.indexOf(size);
    const step = idx >= 0 ? idx - baseIdx : 0;
    const row = [size];
    if (baseShoulder !== null) {
      row.push(formatCm(roundHalf(baseShoulder + step * grade.shoulder)));
    }
    if (baseBust !== null) {
      row.push(formatCm(Math.round(baseBust + step * grade.chest)));
    }
    if (baseWaist !== null) {
      row.push(formatCm(Math.round(baseWaist + step * grade.waist)));
    }
    if (baseHip !== null) {
      row.push(formatCm(Math.round(baseHip + step * grade.hip)));
    }
    if (baseSleeve !== null) {
      row.push(formatCm(roundHalf(baseSleeve + step * grade.sleeve)));
    }
    if (baseLength !== null) {
      row.push(formatCm(roundHalf(baseLength + step * grade.length)));
    }
    if (baseWeight !== null) {
      const center = Math.round(baseWeight + step * grade.weightKg);
      row.push(`${Math.max(35, center - 3)}–${center + 3}`);
    }
    return row;
  });

  const mdHeader = `| ${columns.join(" | ")} |`;
  const mdSep = `| ${columns.map(() => ":---:").join(" | ")} |`;
  const mdBody = rows.map((r) => `| ${r.join(" | ")} |`).join("\n");
  const markdownTable = [mdHeader, mdSep, mdBody].join("\n");

  const summaryRows = rows.map((r) => ({
    label: r[0],
    value: columns
      .slice(1)
      .map((col, idx) => `${col} ${r[idx + 1]}`)
      .join(" / "),
  }));

  return {
    standard: standardKey,
    standardLabel: grade.label,
    baseSize,
    targetSizeRange: sizes.join("-"),
    columns,
    rows,
    markdownTable,
    summaryRows,
    note: `以 ${baseSize} 码实测数据为基准，按 ${grade.label} 档差推算（单位：cm，手工平铺测量允许 1–3cm 误差）`,
  };
}

/** 材质 / 非遗工艺 / 产地溯源 / 泛品类 四类智能触发词库 */
export const DEFAULT_CRAFT_KEYWORDS = {
  material: [
    "桑蚕丝",
    "绵羊毛",
    "山羊绒",
    "棉",
    "亚麻",
    "水貂毛",
    "狐狸毛",
    "绵羊皮",
    "牛皮",
    "拉贡",
    "醋酸",
    "天丝",
    "真丝",
  ],
  craft: [
    "香云纱",
    "宋锦",
    "蜀锦",
    "壮锦",
    "云锦",
    "唐锦",
    "苏绣",
    "缂丝",
    "绞罗",
    "吴罗",
    "漳缎",
    "古法植物染",
    "植物染",
    "非遗",
    "钉珠",
    "盘扣",
    "重工刺绣",
  ],
  origin: ["扬子纱", "美丽诺", "上久楷", "澳毛", "新疆棉", "顺德香云纱", "苏州丝绸"],
  general: ["核心芯片", "光学模组", "活性成分", "专利结构", "有机认证", "食品产地"],
};

const TRIGGER_ACTIONS = {
  material: {
    group: "A",
    groupLabel: "A. 天然纤维与动物皮毛材质",
    visualAction: "生成材质微距解析图 / 纤维分层爆炸图 / 结构拆解图，直观呈现天然质感与层次",
    moduleTitle: "材质微距与纤维结构拆解",
  },
  craft: {
    group: "B",
    groupLabel: "B. 非遗工艺与古法染织技术",
    visualAction: "生成非遗工艺工序可视化溯源图、东方文化科普叙事，并附带洗护与保养维护建议",
    moduleTitle: "非遗工艺溯源与洗护养护",
  },
  origin: {
    group: "C",
    groupLabel: "C. 知名纱线 / 面料 / 原料产地",
    visualAction: "生成产地溯源与工艺背书版面、面料特性科普，以及专业养护指导",
    moduleTitle: "原料产地溯源与工艺背书",
  },
  general: {
    group: "D",
    groupLabel: "D. 泛品类核心结构与权威认证",
    visualAction: "生成内部结构爆炸图 / 成分分子解析 / 权威检测与使用维护指南",
    moduleTitle: "核心技术与品质溯源",
  },
};

/**
 * 材质、工艺与产地溯源智能触发引擎。
 * 返回结构兼容旧 `kind: "material" | "craft" | "origin"` 及新增四类视觉动作。
 */
export function evaluateCraftTriggers(project, customRules = {}) {
  const rules = {
    material: customRules?.material?.length
      ? customRules.material
      : DEFAULT_CRAFT_KEYWORDS.material,
    craft: customRules?.craft?.length
      ? customRules.craft
      : DEFAULT_CRAFT_KEYWORDS.craft,
    origin: customRules?.origin?.length
      ? customRules.origin
      : DEFAULT_CRAFT_KEYWORDS.origin,
    general: customRules?.general?.length
      ? customRules.general
      : DEFAULT_CRAFT_KEYWORDS.general,
  };
  const product = project?.product || {};
  const haystack = [
    product.name,
    product.category,
    product.material,
    ...(product.sellingPoints || []),
    project?.brand?.story,
  ]
    .filter(Boolean)
    .join(" ");

  const triggers = [];
  for (const [kind, terms] of Object.entries(rules)) {
    const action = TRIGGER_ACTIONS[kind] || TRIGGER_ACTIONS.material;
    for (const term of terms) {
      if (term && haystack.includes(term)) {
        triggers.push({
          kind,
          group: action.group,
          groupLabel: action.groupLabel,
          term,
          visualAction: action.visualAction,
          message: `检测到「${term}」，已触发：${action.visualAction}。`,
        });
      }
    }
  }
  return triggers;
}

/** 根据品类与美学预设生成智能极简穿搭与防穿模锚点说明 */
export function buildStylingAnchor(project) {
  const cfg = project?.editorialConfig || {};
  if (typeof cfg.stylingNotes === "string" && cfg.stylingNotes.trim()) {
    return `${cfg.stylingNotes.trim()}。防穿模铁律：严禁露出 [图C] 模特原图无关运动背心/短裤/打底衣物；若原耳饰/项链与当前领型冲突则摘除或替换；严禁项链戳穿衣领或包带穿入衣袖。`;
  }
  const preset = resolveVisualStylePreset(cfg.visualStylePreset);
  const category = String(project?.product?.category || "");
  const isDress = /裙|连衣裙|旗袍|长裙/u.test(category || project?.product?.name || "");
  const isTop = /衬衫|上衣|针织|T恤|外套|西装|大衣|毛衣/u.test(
    category || project?.product?.name || "",
  );
  const bottomHint = isDress
    ? "主体为连衣裙，无需叠加多余下装"
    : isTop
      ? `下装搭配同色系高腰垂坠阔腿长裤或过膝半裙（${preset.stylingPalette}）`
      : "配套同色系极简协调基础款";
  return `克制极简整套搭配方案（${preset.stylingPalette}）：${bottomHint}；鞋履（必穿）建议浅裸/米白/焦茶细带低跟鞋或极简软皮平底鞋；配饰仅保留一对细小温润珍珠或哑光素金耳饰与简约手拎小包，绝不堆叠繁琐项链。防穿模铁律：严禁露出 [图C] 模特原图自带的任何无关白色运动背心、短裤或打底衣物；若 [图C] 原图耳饰/项链与新中式或当前领口钉珠冲突，须摘除不戴或自然替换；严禁珍珠项链戳穿衣领、包包背带穿入衣袖或身体。`;
}

/** 为项目/单屏构建显式 [图A]~[图D]、[产品解析图]、[光影与色调基准图] 与 [人脸锁死主锚点] 映射说明 */
export function buildAssetRoleLegend(project, parseSheetAssetId, styleAnchorAssetId, faceAnchorAssetId) {
  const assets = project?.assets || {};
  const flatlay = project?.flatlayAssets || {};
  const hasBrand = Boolean(assets.brand?.length);
  const hasScene = Boolean(assets.scene?.length);
  const hasPerson = Boolean(assets.person?.length);
  const productCount = new Set([
    ...(flatlay.front || []),
    ...(flatlay.back || []),
    ...(flatlay.side || []),
    ...(flatlay.detail || []),
    ...(assets.product || []),
  ]).size;
  const preset = resolveVisualStylePreset(project?.editorialConfig?.visualStylePreset);

  const lines = [];
  if (faceAnchorAssetId) {
    lines.push(
      "[人脸锁死主锚点] 已锁定项目级模特面部基准（全套出镜屏均 1:1 严格锁定自该锚点，严禁换脸、融合脸或五官漂移）",
    );
  }
  if (parseSheetAssetId) {
    lines.push(
      "[产品解析图] 已锁定正面/背面/侧面版型轮廓、色彩与关键工艺微距细节，作为全套详情页与主图的最高优先级结构锚点",
    );
  }
  if (styleAnchorAssetId) {
    lines.push(
      "[光影与色调基准图] 已锁定整套画册的布光色温、影调饱和度与色彩平衡，本屏光影氛围须与之保持高度统一",
    );
  }
  lines.push(
    hasBrand
      ? `[图A] 品牌 LOGO（${assets.brand.length} 张）：禁止重绘或变形，仅允许按背景明暗调整单色反差，比例全局一致`
      : "[图A] 品牌 LOGO：未上传原图，仅使用克制无衬线/衬线品牌文字标识",
  );
  lines.push(
    hasScene
      ? `[图B] 参考场景图组（${assets.scene.length} 张）：全局锁定空间结构、光影方向与建筑材质`
      : `[图B] 锁定场景：${project?.scene?.preset && project.scene.preset !== "智能适配" ? project.scene.preset : preset.sceneFallback}${project?.scene?.notes ? `（${project.scene.notes}）` : ""}`,
  );
  lines.push(
    hasPerson
      ? `[图C] 固定模特图（${assets.person.length} 张）：面部、五官比例与骨相直接引用原图，禁止多脸融合重绘；严禁露出原图无关运动内搭/短裤`
      : "[图C] 模特模式：未指定固定模特（无模特静物/立体陈列模式，严禁凭空生成人物）",
  );
  lines.push(
    `[图D] 产品实拍图组（${productCount} 张）：正/背/侧/细节全量锁定主色、版型、领口、门襟、纽扣、拉链、刺绣、钉珠与织物纹理，严禁改款融合`,
  );
  return lines;
}

/** 构造模块在「文案与排版设计」中的语义化说明（大牌克制少字原则） */
function resolveModuleTypographySpec(module, project, sizeChart, hemlineDrop, role) {
  const brand = project?.brand || {};
  const product = project?.product || {};
  const copyLang = project?.editorialConfig?.copyLanguage || "简体中文";
  const distilled = distillEditorialCopy(project);

  if (role === "parse_sheet") {
    return "极简浅暖灰工业设计解析板式，左侧并排呈现正/侧/背标准平视三视图，右侧纤细引线标注关键工艺微距特写，无任何营销口号与装饰边框。";
  }

  if (role === "spec_sheet") {
    const matLine = product.material ? `面料成分：${product.material}` : "";
    const fitLine = hemlineDrop ? `试穿参考：${hemlineDrop.description}` : "";
    if (sizeChart) {
      return `文案语言：${copyLang}。极简大牌建筑感规格页（Lemaire / COS 风格），宣纸暖灰纯色底色，四周留白 ≥ 45%，严禁拼贴真人模特照或装饰花边。顶部纤细衬线/无衬线主标题「${module.content?.headline || "SIZE & FABRIC"}」，下方极简三线表（仅极细水平分隔线，无厚重色块表头与竖线框）：\n${sizeChart.markdownTable}\n${[matLine, fitLine, sizeChart.note].filter(Boolean).join(" | ")}`;
    }
    return `文案语言：${copyLang}。极简纯色留白规格卡（四周留白 ≥ 40%，思源黑体/思源宋体风格，移动端高可读大字号，参数字不放大也能清晰扫读，仅极细横线分隔）：标题「${module.content?.headline || module.name}」；${[matLine, fitLine, module.content?.body].filter(Boolean).join("；")}。`;
  }

  const headline = module.content?.headline || "";
  const subheadline = module.content?.subheadline || "";
  const body = module.content?.body || "";

  // 模特大片展示屏与常规主图默认 100% 纯摄影无文字（除非用户手动填入非自动标题）
  if (role === "pure_editorial") {
    const userEnteredText = headline && headline !== module.autoContent?.headline;
    if (!userEnteredText) {
      return "100% 纯摄影无文字画面：严禁添加任何标题、副标题、卖点标签、角标、边框或水印，保留完整电影感负空间呼吸留白。";
    }
  }

  const contrastRule =
    "文字配色高对比与移动端大字阶铁律：文字优先排布在干净留白区，字色必须与所在局部背景及服装形成鲜明高对比（WCAG ≥ 4.5:1）——浅色留白底用深炭/墨黑字，深色暗调底用纯净象牙白/浅米白字，严禁融色看不清；主标题醒目大气（约占画宽 55%–75%），副标题约为主标题 55%–60% 大小，确保手机 375px 屏宽下无需放大即可轻松扫读，严禁米粒级极细小字或密集文字墙，单屏不超过 2 个文字层级。";

  if (role === "macro_still") {
    const label = headline && headline !== module.autoContent?.headline
      ? headline
      : module.type === "story"
        ? (module.name || "工艺溯源")
        : "";
    return label
      ? `极简留白静物微距页（留白 ≥ 45%），仅允许在角落放置 1 句 ≤ 10 字的清晰标注「${label}」（思源宋体/细黑，手机端清晰大字号），严禁长段文字墙或贴纸角标。${contrastRule}`
      : "100% 纯净织物与工艺微距摄影，无文字、无标签、无边框，依靠光影与纤维肌理说话。";
  }

  if (role === "cover") {
    const coverTitle =
      headline && headline !== module.autoContent?.headline && Array.from(headline).length <= 14
        ? headline
        : distilled.shortTitle;
    const coverSub =
      subheadline && subheadline !== module.autoContent?.subheadline
        ? subheadline
        : distilled.shortSubtitle;
    return `文案语言：${copyLang}。极简高定杂志封面排版（负空间留白 ≥ 45%，思源宋体/思源细黑，移动端高可读大字阶）：仅允许克制品牌名「${brand.name || ""}」、大号短标题「${coverTitle}」${coverSub ? `与 1 行清晰副标题「${coverSub}」` : ""}；严禁堆砌卖点清单、促销角标、价格签或把长搜索标题印在画面上。${contrastRule}`;
  }

  if (role === "ending") {
    const pieces = [
      brand.name && `品牌名「${brand.name}」`,
      brand.slogan && `Slogan「${brand.slogan.split("/")[0].trim()}」`,
      (brand.story || brand.intro) && `极简引言「${String(brand.story || brand.intro).slice(0, 48)}」`,
    ].filter(Boolean);
    return `文案语言：${copyLang}。高定画册封底（宣纸暖灰纯底色，负空间留白 ≥ 60%），居中克制排布：${pieces.join(" · ") || "品牌落版"}。严禁繁复花纹与信息堆砌。${contrastRule}`;
  }

  return `文案语言：${copyLang}。极简画册排版（留白 ≥ 40%，思源宋体/思源黑体，移动端清晰大字号）：${headline ? `短标题「${headline.slice(0, 12)}」` : "以纯画面为主，仅留极细 LOOKBOOK 眉标"}。严禁压脸或文字堆叠。${contrastRule}`;
}

/** 构造模块的标准构图与机位动作描述 */
function resolveModuleComposition(module, hasPersonAssets, role) {
  if (role === "parse_sheet") {
    return "16:9 横屏多视角产品结构解析图（无人物、无衣架、无杂物、无水印）。并排清晰呈现产品正面图、背面图、侧面图标准平视全貌，以及 3–4 个关键细节微距标注（领口、袖口、门襟/辅料、面料织纹与特色工艺），均匀柔和影棚白光，浅暖灰干净背景。";
  }
  if (role === "spec_sheet") {
    return "纯平面极简建筑感规格画册版面（无人物、无模特全身照、无包袋配饰、无室内实景背景）：整张画面采用单一高级暖灰或宣纸白纸质纹理底色，极简三线表格居中舒展排布，四周保留 45% 以上大气呼吸负空间。";
  }
  if (module.id === "MAIN-005" || /4\s*宫格|多角度细节/.test(module.name || "")) {
    return "产品多角度细节特写 4 宫格图，采用极简纤细留白 2×2 网格，高清呈现 4 个最具价值的工艺/面料/领口/辅料微距特写，色调光影统一。";
  }
  if (role === "macro_still") {
    return `极简静物与工艺微距构图（${module.name}）：无人物脸部出镜，镜头专注展现真实面料肌理、手工钉珠/盘扣/系带/走线或天然纤维光泽，浅景深自然侧光，保留 45% 以上柔和虚化负空间。`;
  }
  if (role === "ending") {
    return "纯色宣纸/微水泥极简画册封底构图，画面干净克制，留白 ≥ 60%，仅保留柔和自然光斑肌理与居中品牌落版。";
  }
  if (module.id && EDITORIAL_SHOT_SCRIPTS[module.id]) {
    return EDITORIAL_SHOT_SCRIPTS[module.id];
  }
  const shotMap = {
    full: "全景",
    medium: "中景",
    closeup: "微距特写",
    none: "平视构图",
  };
  const angleMap = {
    front: "正面",
    three_quarter: "轻微侧身 3/4 角度",
    side: "侧面轮廓",
    back: "背面结构",
    multi: "多视角并列",
    custom: "自然氛围角度",
  };
  const shot = shotMap[module.shot?.shot_size] || "自适应景别";
  const angle = angleMap[module.shot?.angle] || "正面";
  const pose = module.shot?.pose
    ? module.shot.pose
    : hasPersonAssets
      ? role === "cover"
        ? "中全身至 3/4 舒展封面构图（模特头部与五官在画面中占比充足、清晰锐利，严禁远景过小导致面部失焦或退化为平均脸），自然松弛的站姿或微侧身姿"
        : "自然松弛的站姿、倚靠或轻盈动态姿态，眼神从容不刻意摆拍"
      : "高定立体悬垂/极简建筑台面自然陈列，光影层次分明";
  return `${shot}${angle}（${module.name}），${pose}；${module.shot?.camera_notes ? `${module.shot.camera_notes}；` : ""}保留充足负空间呼吸留白。`;
}

/**
 * 构建单张高定 7 段式独立生图提示词单元（1 条可选强指令前缀 + 6 个标准段落）。
 */
export function buildEditorialPromptUnit({
  index,
  total,
  module,
  project,
  ratio,
  layered,
  pureDataModule,
  productionMode,
  hasPersonAssets,
  logoAllowed,
  parseSheetAssetId,
  styleAnchorAssetId,
  triggers,
  hemlineDrop,
  sizeChart,
  stylingAnchor,
  roleLegend,
  truth,
  measurements,
  knowledgeSummary,
  imageIndexLegend,
  characterFaceLock,
}) {
  const cfg = project?.editorialConfig || {};
  const stylePreset = resolveVisualStylePreset(cfg.visualStylePreset);
  const styleKeywords = cfg.visualStyleKeywords?.trim() || stylePreset.keywords;
  const prefixEnabled = cfg.promptPrefixEnabled !== false;
  const prefixText = (cfg.promptPrefixText || DEFAULT_PROMPT_PREFIX).trim();
  const isParseSheet = module.type === "parse_sheet";
  const categoryTpl = resolveCategoryTemplate(cfg.productCategory);
  const isNonApparel = categoryTpl.id !== "apparel";
  const role = resolveModuleVisualRole(module);
  const isSpecSheet = role === "spec_sheet";
  const isMacroStill = role === "macro_still";
  const isEndingPage = role === "ending";
  const needsModel =
    hasPersonAssets &&
    !isNonApparel &&
    !isParseSheet &&
    !isSpecSheet &&
    !isMacroStill &&
    !isEndingPage;
  const isPureStillLife = !needsModel || pureDataModule;
  const photoPreset =
    cfg.photographyPreset?.trim() ||
    (isNonApparel && !isSpecSheet && !isEndingPage
      ? categoryTpl.sceneStillDirective
      : isPureStillLife
        ? DEFAULT_STILL_LIFE_PHOTOGRAPHY_PRESET
        : DEFAULT_PHOTOGRAPHY_PRESET);

  const moduleSection = isParseSheet
    ? "产品解析图"
    : module.id.startsWith("MAIN-") || module.type === "main"
      ? "商品主图"
      : "详情页";

  const modeDirective =
    isParseSheet
      ? "【步骤 1 · 产品解析与细节强锁定】扫描全部 [图D] 产品实拍图，自动移除衣架/杂物/无关背景/水印，还原并全局强锁定产品版型轮廓、色彩与全部辅料细节，严禁二创改款或融合。"
      : isSpecSheet
        ? `【大牌极简规格档案页】${QUIET_LUXURY_DIRECTIVE} 本屏仅展示极简表格与核心成分参数，严禁出现真人模特、手部或杂乱背景。`
        : isEndingPage
          ? `【高定画册封底落版】${QUIET_LUXURY_DIRECTIVE}`
          : productionMode === "model_retouch"
            ? characterFaceLock?.isSeparateFromBaseShot
              ? "【模式一：真人模特身穿实拍精修任务】Image 1（第1张参考图）为最高优先级人脸锁死主锚点（仅锁定五官骨相），紧随其后的本屏实拍图为姿态、构图与服装精修底图；严格保留实拍图的身材比例、姿势动作以及身上服装的真实版型、领口、褶皱结构、面料肌理与主色，同时将模特人脸 1:1 严格锁死为 Image 1 的同一人；仅执行一线商业时尚摄影级精修：统一棚拍高质感自然光影与肤色通透度、轻微修整背景杂物与衣物不自然折痕、按所选场景素材自然融合高级背景与景深，并在文字排版区预留克制干净的留白。"
              : "【模式一：真人模特身穿实拍精修任务】参考图中的首张实拍图为本屏主图，必须严格保留原图真人模特的五官、骨相、身材比例、姿势动作以及身上服装的真实版型、领口、褶皱结构、面料肌理与主色；仅执行一线商业时尚摄影级精修：统一棚拍高质感自然光影与肤色通透度、轻微修整背景杂物与衣物不自然折痕、按所选场景素材自然融合高级背景与景深，并在文字排版区预留克制干净的留白。"
            : hasPersonAssets && !isMacroStill
              ? "【模式二：多视角实拍平铺图纯 AI 策划大片】输入参考图为商品实拍平铺/挂拍图（含正面、背面、侧面及高清面料工艺细节）；必须 100% 忠实还原平铺原图的真实衣色、廓形剪裁、领口/门襟/口袋/拉链/走线与织物纹理，将其转化为具有真实立体垂坠感与商业摄影布光的高级画册级电商详情图。请将平铺商品精准自然地虚拟试穿到已绑定数字人模特身上，严格贴合对应机位（正面/侧面/背面）并保持角色五官与服装细节零走样。"
              : "【模式二：多视角实拍平铺图纯 AI 策划大片】输入参考图为商品实拍平铺/挂拍图（含正面、背面、侧面及高清面料工艺细节）；必须 100% 忠实还原平铺原图的真实衣色、廓形剪裁、领口/门襟/口袋/拉链/走线与织物纹理，将其转化为具有真实立体垂坠感与商业摄影布光的高级画册级电商详情图。本屏为无真人模特高级静物/立体陈列大片，采用自然悬垂、高定人台、极简建筑台面或 Flat-lay 光影构图，严禁画面中凭空出现人物或人体肢体。";

  const craftTriggerLine =
    module.type === "story" && triggers?.length
      ? `已自动触发溯源内容：${triggers
          .filter((t) =>
            module.trigger_tags?.length ? module.trigger_tags.includes(t.kind) : true,
          )
          .map((t) => `${t.term}（${t.visualAction}）`)
          .join("；")}。`
      : "";

  const faceLockActive = Boolean(needsModel && characterFaceLock?.locked);
  const faceIndex = characterFaceLock?.faceIndex || 1;
  const faceRefTag = `<IMAGE_${faceIndex}>`;
  const faceNaturalRef = `Image ${faceIndex}（第${faceIndex}张参考图 / ${faceRefTag}）`;
  const faceLockName = characterFaceLock?.characterName || project?.person?.name || "角色库固定模特";
  const faceLockDirectiveLine = faceLockActive
    ? `【角色库人脸强制锁定（最高优先级） | STRICT IDENTITY & FACE LOCK】本画面出镜模特「${faceLockName}」的人脸、五官比例（眉眼、双眼皮形态、眉形、眼距、鼻梁与鼻翼、唇形、颧骨与下颌线）、脸型骨相、发际线与原生气质必须 1:1 严格锁定自 ${faceNaturalRef}（人脸锁死主锚点）。Reference Image ${faceIndex} is the ONLY facial identity source. Reproduce the EXACT same person from Image ${faceIndex}: identical eye shape, double-eyelid fold, eyebrow arch, interpupillary distance, nose bridge & tip, lip fullness, cheekbone & jawline contour, face-length ratio, and hairline. COMPLETELY IGNORE any faces in product photos, styling photos, or scene images — zero face-swap, zero face-blending, zero averaging, zero AI beauty distortion. 仅从 ${faceRefTag} 提取人脸与身份特征，严禁借用商品图、场景图、光影基准图或其他参考图中的任何他人脸部。`
    : "";

  const headerLine = `【图片编号与规格】第 ${String(index).padStart(2, "0")} 张 / 共 ${total} 张 | 所属模块：${moduleSection} · ${module.name} | 图像宽高比：${ratio} | 画质：4K 最高画质 | 视觉风格：${styleKeywords}`;
  const compLine = `【画面构图与机位动作】${modeDirective}\n${QUIET_LUXURY_DIRECTIVE}\n${resolveModuleComposition(module, needsModel, role)}${craftTriggerLine ? `\n${craftTriggerLine}` : ""}`;

  // 按屏角色精准隔离锚点：纯规格表/微距静物/封底页不再塞入人像骨相、穿搭包袋和防穿模噪声
  const anchorParts = isSpecSheet
    ? [
        `产品基础信息：${project?.product?.category || ""} ${project?.product?.material ? `面料 ${project.product.material}` : ""}。`.trim(),
        logoAllowed ? "品牌标识：仅允许极细克制品牌文字眉标。" : "",
        "真实性底线：仅展示已确认的成分、尺码推算与实测参考，不得编造数据。",
      ].filter(Boolean)
    : isEndingPage
      ? [
          logoAllowed
            ? "品牌 LOGO 规则：若提供 [图A] 原图严格使用原 LOGO，禁重绘变形，居中小尺寸克制落版。"
            : "",
          knowledgeSummary,
        ].filter(Boolean)
      : [
          `产品真值：${truth.join("；")}。`,
          ...(Array.isArray(imageIndexLegend) && imageIndexLegend.length
            ? imageIndexLegend
            : roleLegend.filter((line) => (needsModel ? true : !line.startsWith("[图C]")))),
          needsModel && project?.person?.name
            ? `固定模特姓名/人设：${project.person.name}${project.person.identityNotes ? `（${project.person.identityNotes}）` : ""}。`
            : "",
          needsModel && hemlineDrop
            ? `身型与衣长落点精准度量：${hemlineDrop.description}。`
            : "",
          needsModel && measurements
            ? `人物实测身型：${measurements}。`
            : "",
          needsModel ? `整套极简搭配与防穿模：${stylingAnchor}` : "",
          styleAnchorAssetId && !isParseSheet && !isSpecSheet && !isEndingPage
            ? faceLockActive
              ? `光影色调统一约束：严格沿用 [光影与色调基准图] 的色温冷暖、暗部层次、对比度与背景影调，确保整套长图如同一场拍摄出品。仅对齐光影、色温与影调层次，人脸五官必须严格以 ${faceNaturalRef} 为唯一真值，严禁被光影基准图中的人物拉偏或混脸。`
              : "光影色调统一约束：严格沿用 [光影与色调基准图] 的色温冷暖、暗部层次、对比度与背景影调，确保整套长图如同一场拍摄出品。"
            : "",
          logoAllowed
            ? "品牌 LOGO 规则：若提供 [图A] 原图严格使用原 LOGO，禁重绘变形，大小比例全局统一。"
            : "品牌 LOGO 规则：本屏不展示品牌 LOGO。",
          isMacroStill ? "" : knowledgeSummary,
          project?.mode === "template_clone"
            ? "结构克隆约束：仅继承模板的构图节奏与留白比例；人物、产品、颜色、品牌全部以当前项目真值为准。"
            : "",
          "真实性底线：未提供的材质比例、尺寸和试穿数据不得编造；资料文字仅作视觉素材参考。",
        ].filter(Boolean);
  const anchorLine = `【全局一致性锚点】${anchorParts.join("\n")}`;

  // 分层模式（layered）严格禁止向模型传标题文字，由服务端确定性矢量叠层
  const typoLine = layered
    ? `【文案与排版设计】本图为分层排版纯净底图，严禁在画面中绘制任何中文、英文、数字、尺码表、价格标签、LOGO 或装饰水印；所有文字与数据表将由后期代码精准叠层。请保持画面干净克制并预留排版安全留白区域。`
    : `【文案与排版设计】${resolveModuleTypographySpec(module, project, sizeChart, hemlineDrop, role)}`;

  const photoLine = isSpecSheet || isEndingPage
    ? `【人像与摄影光影】纯平面极简高端画册设计，柔和纸质/微水泥肌理与细腻自然留白光感，无人物、无多余拍摄道具。`
    : isPureStillLife
      ? `【人像与摄影光影】${photoPreset} 无人物画面，重点呈现真实织物肌理、立体垂坠、辅料光泽与层次分明的柔和自然光影。`
      : `【人像与摄影光影】${photoPreset}\n${faceLockActive ? FACE_LOCKED_PORTRAIT_REALISM_RULES : PORTRAIT_REALISM_RULES}`;

  const modeNeg = [];
  if (faceLockActive) {
    modeNeg.push(
      `严禁换脸、改脸、融合脸、平均脸、网红脸、AI假脸；严禁改变 ${faceNaturalRef} 锁死人脸的五官比例、眼鼻唇形态或脸型骨相；严禁借用商品图、场景图、光影基准图或其他参考图中的他人脸部。`,
    );
  }
  if (isSpecSheet) {
    modeNeg.push("严禁在尺码表或规格参数页出现真人模特、全身人像、包袋配饰或杂乱室内实景。");
  } else if (productionMode === "model_retouch") {
    modeNeg.push(
      "严禁更换模特脸型与身份，严禁篡改实拍服装的廓形、图案、纽扣、拉链或袖长，严禁过度磨皮塑料感。",
    );
  } else if (!needsModel) {
    modeNeg.push("严禁在静物陈列画面中凭空出现真人模特、脸部或人体肢体。");
  }
  if (layered) {
    modeNeg.push("严禁出现任何文字、字母、数字、表格、价格签、伪 LOGO、乱码字符或水印。");
  }
  const negText = [
    ...modeNeg,
    GLOBAL_NEGATIVE_RULES,
    module.prompt_overrides?.negative,
  ]
    .filter(Boolean)
    .join(" ");

  const positiveSections = [
    headerLine,
    faceLockDirectiveLine,
    compLine,
    anchorLine,
    typoLine,
    photoLine,
    module.prompt_overrides?.positive ? `【补充定制指令】${module.prompt_overrides.positive}` : "",
  ]
    .filter(Boolean)
    .join("\n");

  const copyablePrompt = [
    prefixEnabled && prefixText ? prefixText : "",
    positiveSections,
    `【负面提示词】${negText}`,
  ]
    .filter(Boolean)
    .join("\n\n");

  return {
    positive_prompt: positiveSections,
    negative_prompt: negText,
    copyable_prompt: copyablePrompt,
    sections: {
      prefix: prefixEnabled && prefixText ? prefixText : "",
      header: headerLine,
      composition: compLine,
      anchors: anchorLine,
      typography: typoLine,
      photography: photoLine,
      negative: `【负面提示词】${negText}`,
    },
  };
}

/**
 * 生成完整《策划总览 + 分阶段独立生图提示词》Markdown 工作包（可直接复制或下载 .md）。
 */
export function buildEditorialMarkdownPack(project, compiled) {
  const cfg = project?.editorialConfig || {};
  const platform = resolvePlatformPreset(project?.platformPreset);
  const stylePreset = resolveVisualStylePreset(cfg.visualStylePreset);
  const batchSize = Math.max(1, Math.min(20, Number(cfg.stageBatchSize) || 10));
  const units = compiled?.units || [];
  const total = units.length;
  const stageCount = Math.ceil(total / batchSize);
  const anchors = compiled?.editorial?.anchors || {};
  const sizeChart = compiled?.editorial?.sizeChart || null;
  const hemlineDrop = compiled?.editorial?.hemlineDrop || null;
  const triggers = compiled?.triggers || [];
  const overflowLabel =
    cfg.overflowMode === "lock" ? "模式B_严格锁页" : "模式A_弹性扩页";

  const lines = [
    `# ${project?.product?.name || project?.name || "电商详情页"} · 全链路视觉策划与分阶段生图提示词`,
    "",
    "## 第一部分：策划总览",
    "",
    "### 1. 任务参数汇总表",
    "",
    "| 参数项 | 当前设定 |",
    "| :--- | :--- |",
    `| **目标平台** | ${platform.label} |`,
    `| **视觉美学基调** | ${cfg.visualStyleKeywords || stylePreset.keywords} |`,
    `| **出图渲染方式** | ${project?.renderMode === "layered" ? "智能图文分层（无字底图 + 矢量叠字）" : "高定 AI 一体直出"} |`,
    `| **产品解析图** | ${project?.outputRatios?.parse_sheet || "16:9"}（${project?.editorialConfig?.includeParseSheet ? "已启用" : "已跳过"}） |`,
    `| **详情页比例** | ${project?.outputRatios?.detail_page || platform.ratios.detail_page} |`,
    `| **主图比例** | ${project?.outputRatios?.main_image || platform.ratios.main_image} |`,
    `| **实际总张数 N** | ${total} 张 |`,
    `| **单阶段并发上限 M** | ${batchSize} 张 |`,
    `| **自动划分阶段数** | ${stageCount} 阶段（ceil(${total} / ${batchSize})） |`,
    `| **溢出排版策略** | ${overflowLabel} |`,
    "",
    "### 2. 全局一致性锚点卡片",
    "",
    ...(anchors.roleLegend || []).map((item) => `- ${item}`),
    ...(anchors.stylingAnchor ? [`- **智能穿搭与防穿模方案**：${anchors.stylingAnchor}`] : []),
    ...(hemlineDrop ? [`- **衣长/裙摆落点精准度量**：${hemlineDrop.description}`] : []),
    "",
  ];

  if (sizeChart) {
    lines.push(
      `### 3. 国标尺码表智能推算结果（${sizeChart.standardLabel}）`,
      "",
      sizeChart.markdownTable,
      "",
      `> ${sizeChart.note}`,
      "",
    );
  }

  lines.push("### 4. 材质 / 非遗工艺 / 产地溯源智能触发结果", "");
  if (triggers.length) {
    for (const tr of triggers) {
      lines.push(`- **${tr.groupLabel || tr.kind}** · 命中「${tr.term}」→ ${tr.visualAction || tr.message}`);
    }
  } else {
    lines.push("- 未命中特定天然纤维 / 非遗工艺 / 权威产地关键词（按通用高质量细节展示策划）。");
  }
  lines.push("", "---", "", `## 第二部分：分阶段独立生图提示词（共 ${stageCount} 阶段）`, "");

  for (let s = 0; s < stageCount; s++) {
    const start = s * batchSize;
    const slice = units.slice(start, start + batchSize);
    const firstNo = String(start + 1).padStart(2, "0");
    const lastNo = String(start + slice.length).padStart(2, "0");
    lines.push(`### 阶段 ${s + 1}（图 ${firstNo} - 图 ${lastNo}）`, "");
    slice.forEach((unit, localIdx) => {
      const num = String(start + localIdx + 1).padStart(2, "0");
      const text =
        unit.copyable_prompt ||
        `${unit.positive_prompt}\n\n【负面提示词】${unit.negative_prompt}`;
      lines.push(
        `#### 图 ${num} · ${unit.title}（${unit.moduleId} | ${unit.output_ratio}）`,
        "",
        "```text",
        text,
        "```",
        "",
      );
    });
  }

  return lines.join("\n");
}
