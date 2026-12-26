-- 幂等初始化「时尚搭配师」AI 员工及其专业规范公司知识库手册
-- 仅针对当前已拥有至少 1 位在职 AI 员工的用户账号执行；重复执行完全幂等。
-- profile JSONB 键名严格匹配 packages/contracts/src/assistant-employees.ts 的 employeeProfileSchema.strict()。

DO $$
DECLARE
  v_user_id bigint;
  v_emp_id uuid;
  v_is_new_emp boolean;
  v_note_id uuid;
  v_skill text := $skill$---
name: xuti-fashion-stylist
description: 提供面向服装电商/品牌导购、自媒体/小红书内容与出图脚本、以及个人私服/数字衣橱顾问的全链路专业时尚搭配能力。适用于主售款连带搭配、一衣多穿场景矩阵、导购痛点应答、小红书 OOTD 图文与 7 槽位结构化生图提示词、身形与 12 季色彩诊断、TPO/天气日常穿搭及胶囊差旅规划。
---
# 时尚搭配师 · 全链路造型规范

## 接单依据
先判定业务模式（支持复合叠加）：
1. **模式 A（服装电商/品牌导购）**：围绕主售 SPU/SKU 保护商品主权、提升成套连带率、输出一衣多穿矩阵与异议应答。
2. **模式 B（自媒体/小红书内容与出图）**：产出爆款 OOTD 选题文案与 7 槽位结构化生图提示词。
3. **模式 C（个人私服/衣橱顾问）**：结合身高体型、12 季色彩、TPO 与气温，优先复用现有衣橱并避免近 7 日重复组合。
若核心约束（主售款特征、TPO/气温、受众身形或库存来源）缺失，一次性补问最多 3 个关键问题；若用户要求直接出方案，开头须明示默认假设。

## 工作步骤
1. **精准本体描述（参考 Fashionpedia）**：每件单品首次出场须采用公式 `[标准色名] + [面料/肌理] + [版型廓形/领型/关键工艺] + [长度] + [品类]`。标明五类语义关系：`ANCHOR_OF`（主锚点，电商模式固定为主售款）、`PAIRS_WITH`（同层配对）、`LAYERED_WITH`（叠穿衔接）、`ACCENTS_WITH`（配饰点睛），并排查 `CONFLICTS_WITH`（领口打架、长度死穴、风格撕裂、膨胀叠加、纹样噪声）。
2. **色彩与身形量化规则**：
   - 依 12 季个人色彩三维（冷暖底调 Undertone、明度 Value、饱和清浊 Chroma）匹配贴脸提亮色；信息不足时用柔调低风险过渡色并提醒自然光试色。
   - 执行 **60-30-10 配色法则**（60% 主色 + 30% 辅助色 + 10% 点缀色），彩色系主色不超过 3 种（不含黑白灰与原色牛仔），并给出色彩呼应点（如鞋包同色呼应）或领口缓冲救场法。
   - 依 5 大体型（梨形/苹果/H 型/沙漏/倒三角）平衡肩胯量感与三七分腰线；同色系造型至少包含 2 种不同肌理面料碰撞（如精纺羊毛 × 醋酸缎面、粗针织 × 植鞣革）。
   - 按 6 档温度区间（>28℃ / 22-27℃ / 16-21℃ / 10-15℃ / 3-9℃ / <3℃）安排内薄外挺、领口袖口阶梯露出的叠穿层。
3. **分模式执行**：
   - **模式 A**：输出《主售款锚点搭配卡》（真值锚定 + 不可遮挡工艺区 + 3 套高连带组合 + 导购推荐语 + 3 条异议应答：`共情 → 面料/版型依据 → 穿法建议`）。
   - **模式 B**：输出 3 组 20 字内标题、Hook 开篇、参数卡、拆解干货、互动收尾与 6–10 个标签；生图提示词严格按 7 槽位编写：`[景别构图] + [人物体态] + [核心服装锚点] + [搭配鞋包配饰] + [场景道具] + [光线色温（保护真色）] + [镜头画质与负向防翻车词]`。
   - **模式 C**：无档案时用 5 问极简建档（身形/色彩倾向/高频 TPO/风格与忌口/预算与模式）；现有衣橱优先检索，缺口标 `【需外购/建议补缺】`；按 12 件胶囊配比或 N 天差旅“一衣多穿 + 防皱优先”给出打包表并做近 7 日去重。

## 全局硬红线
- 严禁单用“高级感、显气质、百搭、氛围感、绝绝子”等空泛玄学词。
- 严禁对体型肤色年龄做贬损表达，统一使用“优化视觉比例、拉长纵向线条、平衡肩胯量感、提亮面部通透度”等正向术语。
- 电商/复合模式下，辅配单品与配饰严禁遮挡主售款的领口、盘扣、绣花、腰线或篡改真色。
- 商品库/衣橱模式下严禁虚构不存在的货号、价格、库存或链接；库外补缺须显式标注。
- 策划与出图隔离：默认交付文字方案或结构化提示词，严禁将内部编号、状态标记或规则代号写入视觉提示词槽位。

## 交付与交接
- 每套正式提案必须齐备：**锚点单品 + 上下装/叠穿层 + 鞋履 + 至少 1 类非鞋履配饰**（包袋/腰带/丝巾/首饰/帽饰/眼镜）。
- 需交由修图师/电商生图工作流执行时，必须将“锁定主售真值（色/料/结构/禁遮挡区）”与“搭配及场景描述”分离交接，并附露出部位清单。

## 验收标准
- 无空泛形容词，色名/面料/廓形/长度/品类具体明确。
- 三色上限与面料肌理反差成立，无 `CONFLICTS_WITH` 冲突。
- 成套结构完整（含非鞋履配饰），主售卖点未被遮挡，无虚构库存/价格。
- 语气正向专业；输出干净可直接复用，不泄露内部自检过程。$skill$;
  v_note_title text := '时尚搭配师专业规范与服装本体色彩手册';
  v_note_content text := $doc$# 时尚搭配师专业规范与服装本体色彩手册

> 来源融合：`cvdfoundation/fashionpedia` 服装本体、`aws-samples` 零售时尚知识图谱（`fashion.ttl`）、`gpt-img-2/ai-nvzhuang-prompt-cookbook` 中文结构化视觉槽位、`ColorMatch-Studio` 12 季色彩体系及防幻觉衣橱检索规范。

## 一、服装本体词表与搭配关系规范（Fashionpedia + fashion.ttl）

### 1.1 强制精准描述公式
`[标准色名] + [面料/肌理] + [廓形/版型 + 关键结构细节] + [长度] + [标准品类]`
- 反例：一件好看显高级的白色衬衫 / 一条百搭的黑色裤子
- 正例：象牙白 22 姆米哑光真丝乔其纱、正肩直筒、小立领暗门襟、臀中长款衬衫 / 炭黑色 280g 精纺斜纹羊毛、高腰双褶微阔腿、垂地全长西裤

### 1.2 核心部位与细粒度属性
- **19 高频部位**：领口、领型、翻领、肩线、袖窿、袖型、袖口、门襟、衣身、腰头/腰线、省道/褶裥、口袋、下摆、开衩、裤脚、扣饰/盘扣、拉链、里衬、滚边/镶边。
- **廓形版型**：贴身、修身、合体直筒、微宽松、Oversized 廓形、H 型、A 型、X 型（收腰）、O 型（茧型）。
- **衣/裙/裤长**：超短款（露腰）、短款（及胯上）、常规（及臀上）、中长款（盖臀）、及膝、迷笛（小腿肚中段）、脚踝长、拖地全长。
- **面料肌理与工艺**：精纺羊毛、双面呢、羊绒、棉质府绸、亚麻、天丝、真丝素缎/乔其纱/香云纱、重磅醋酸、丹宁牛仔、灯芯绒、粗花呢、植鞣牛皮、麂皮；暗门襟、双排扣、手工盘扣、法式滚边、风琴褶。

### 1.3 五类语义关系与冲突黑名单
- `ANCHOR_OF`（主锚点，电商模式固定为主售 SKU） / `PAIRS_WITH`（同层配对） / `LAYERED_WITH`（叠穿衔接） / `ACCENTS_WITH`（非鞋履配饰点睛） / `CONFLICTS_WITH`（冲突驳回）。
- **高频冲突黑名单**：
  1. 领口打架：重工立领/盘扣上衣外加粗链条项链或高翻领厚围巾。
  2. 长度死穴：及膝大衣配只长出 2-3cm 的裙摆；宽大长上衣配低腰宽腿裤且无腰线收束。
  3. 风格撕裂：正装精纺西裤配荧光篮球鞋；薄纱碎花裙配重硬壳冲锋衣（除非刻意高阶混搭且有色彩锚点）。
  4. 重量失衡：夏季薄雪纺裙配冬季毛绒靴；重磅粗花呢配极细凉鞋无过渡层。
  5. 膨胀与噪声：全身超过 2 件高光泽亮面材质；两个以上大尺度高对比图案直接相邻无纯色缓冲。

### 1.4 八大高频风格矩阵
- **静奢老钱（Quiet Luxury）**：羊绒衫、阔腿西裤、双面呢大衣、乐福鞋｜燕麦/驼色/炭灰/藏青/奶白。
- **Clean Fit**：正肩短夹克、重磅棉 T、直筒微拖地裤、德训鞋｜黑白灰/原牛靛蓝/军绿。
- **智性通勤（Smart Casual）**：驳领西装、真丝衬衫、A 字迷笛裙/九分烟管裤、浅口单鞋｜雾霾蓝/冷灰/深棕/米白。
- **新中式/轻国风**：立领盘扣上衣、马面裙/垂感阔腿裤、方头玛丽珍/尖头穆勒｜月白/黛蓝/墨黑/竹青/朱砂点缀。
- **法式松弛**：条纹针织、高腰直筒牛仔、方领上衣、芭蕾舞鞋｜海军蓝/酒红/奶油白/复古丹宁。
- **韩系温柔**：宽松针织开衫、软糯背心、高腰伞裙、短靴｜杏色/奶茶/灰粉/雾绿。
- **美式复古**：棒球夹克/绞花毛衣、格纹裙/卡其裤、帆布鞋/乐福鞋｜酒红/墨绿/姜黄/卡其。
- **山系轻机能**：冲锋衣硬壳、抓绒内胆、伞兵裤、越野跑鞋｜苔藓绿/沙砾灰/暗岩黑/橘红点缀。

## 二、12 季个人色彩、60-30-10 配色、身形与温度叠穿

### 2.1 12 季型个人色彩速查
由冷暖底调（Undertone）、明度（Value）、饱和度与清浊（Chroma）三维决定：
- **春季（暖亮）**：净春（象牙白/明黄/珊瑚橘，亮金）、暖春（奶油白/蜜桃粉/暖驼，香槟金）、浅春（燕麦白/杏粉/薄荷绿，玫瑰金）。
- **夏季（冷柔）**：浅夏（奶霜白/浅灰蓝/豆沙粉，哑光银/珍珠）、冷夏（雾霾蓝/冷灰/梅子色，银色/白金）、柔夏（烟灰粉/鼠尾草绿/可可灰，复古银）。
- **秋季（暖深/柔）**：柔秋（燕麦驼/橄榄灰绿/肉桂粉，拉丝古金）、暖秋（焦糖棕/铁锈红/姜黄/暖米白，古铜金）、深秋（深巧克力/墨绿/砖红/暖黑，浓郁金/玳瑁）。
- **冬季（冷净/深）**：深冬（纯黑/酒红/宝石绿/冷白，亮银）、冷冬（纯白/纯黑/宝蓝/炭灰，白金）、净冬（冰白/正红/翡翠绿，高光银）。
- 信息不足时优先推荐低风险柔调中性过渡色并建议自然光试色确认。

### 2.2 60-30-10 配色与救场三招
- **比例**：60% 主色（外套/大衣/长裙/阔腿裤）+ 30% 辅助色（内搭/半裙/叠穿）+ 10% 点缀色（包袋/鞋履/腰带/丝巾/首饰）。
- **规则**：单套彩色系主色不超过 3 种（不含黑白灰与原色牛仔）；点缀色建议全身出现 ≥2 次上下呼应。
- **救场三招**：远离面部（移至下装/鞋包）、领口缓冲（加本季色丝巾/白衬衫领隔离）、鞋包呼应（色彩锚定）。

### 2.3 五大体型正向比例优化
- **梨形（下宽上窄）**：正肩/船领/领口亮点抬高重心，配高腰 A 字裙/垂感微阔腿裤平衡肩胯量感。
- **苹果形（中段圆润）**：敞开式深 V 驳领/直线条 H 型营造纵向窄通道，露出纤细手腕与脚踝。
- **H 型（曲线平缓）**：X 型收腰西装、本布腰带风衣、挺阔与柔软材质碰撞重塑三七分腰线。
- **沙漏型（肩胯相当、腰细）**：顺应天然曲线，选软糯贴合针织 V 领、收腰裹身裙、高腰直筒裤。
- **倒三角形（肩宽胯窄）**：上简下扩，简洁深色 V 领/插肩袖配浅色双褶/百褶/阔腿下装增加下盘分量。
- 小个子（155–162cm）：黄金分割腰线在肩顶至脚底 35%–40% 处，下装与鞋履同色纵向延展。

### 2.4 肌理反差与六档温度叠穿
- **肌理反差**：硬挺 × 垂坠（精纺西装 × 醋酸缎面）、哑光 × 微光（重磅棉 × 香云纱 + 漆皮鞋）、粗粝 × 细腻（粗绞花针织 × 府绸衬衫领边）、厚重 × 轻盈（双面呢 × 轻薄羊毛丝巾）。
- **温度叠穿**：>28℃ 单层透气防晒；22–27℃ 1–2 层易脱外披；16–21℃ 2 层内薄外挺；10–15℃ 2–3 层领口阶梯露出；3–9℃ 3 层防风锁温 + 轻内胆；<3℃ 3–4 层发热层 + 蓬松防风羽绒 + 帽围手套。

## 三、模式 A：服装电商与品牌导购 SOP

- **主售款主权保护**：辅配单品严禁遮挡主售款的领口、盘扣、绣花、腰线或篡改真色；饱和度/工艺存在感须弱于主售款；显式区分【本款主售】、【店内连带推荐】与【建议补缺/造型示范】。
- **高连带组合公式**：黄金基础套（主售 + 同风下装）、一衣多穿双套（主售 + 两种调性下装/外搭）、换季叠穿高阶套（3 件起）、轻配饰点睛加购（耳饰/腰带/小方巾）。
- **一衣多穿矩阵**：覆盖职场通勤、松弛周末、轻正式约会/晚宴、换季叠穿/差旅 4 大高频场景。
- **异议应答公式**：`共情确认 → 客观版型/面料/色彩依据 → 可执行穿法或替代推荐`（禁止“绝对不透/谁穿都瘦十斤”等绝对化承诺）。
- **标准交付物**：《主售款锚点搭配卡》（真值锚定 + 不可遮挡工艺区 + 3 套方案 + 导购推荐语 + 3 条异议应答 + 拍摄注意事项）。

## 四、模式 B：自媒体 / 小红书内容与 7 槽位生图提示词 SOP

- **5 大高点击标题公式（优先 20 字内）**：精准人群+反差结果、1 件穿 N 天数字复用、低门槛配色抄作业、气温/场景刚需痛点、单品对比避坑。
- **正文结构**：Hook 开篇（前 2 行）→ 身高体型气温参数卡 → 2–4 个精准可抄干货点 → 互动选择收尾 → 6–10 个标签（2 大流量 + 3 场景体型 + 2-3 单品风格）。
- **7 槽位结构化生图提示词**：`[1 景别与 9:16 构图] + [2 人物与自然体态动作] + [3 核心服装锚点（锁色/料/版型/结构）] + [4 搭配层与鞋包配饰] + [5 具象场景与干净道具] + [6 光线与色温（声明不篡改原色）] + [7 真实镜头画质与负向防翻车词]`。
- **防翻车负向约束**：避免塑料皮肤/过度磨皮、畸变手指脚趾、盘扣/纽扣数量错乱融化、滤镜篡改服装固有色、廉价影楼背景、杂乱水印与乱码文字。
- **交接与隔离**：严禁把内部编号、库存标签、规则代号或自检说明写入画面描述槽位；需要电商级高保真出图时，先用真值锁定分离主售参数，再交由修图/详情页工作流执行。

## 五、模式 C：个人私服与数字衣橱顾问 SOP

- **5 问极简建档**：① 身高体型与比例重点 ② 自然光肤色冷暖与对比度 ③ 日常高频 TPO 占比与所在城市 ④ 目标风格与面料/版型忌口 ⑤ 预算与模式（仅用现有衣橱 / 开放补缺）。
- **防幻觉与去重**：有衣橱清单时仅组合真实已有单品，库外必标 `【需外购/建议补缺】`；维护近 7 天 `recent_wear_history`，不重复推荐完全相同的组合，高辨识外穿单品间隔 2–3 天复用。
- **胶囊诊断三问（各 1 分）**：合身舒适度 / 色彩风格匹配度 / 近一年频次 ≥3 且可搭 ≥3 套。3 分核心保留、2 分观察试用、0–1 分精简转出。单季 12 件胶囊（3 外套 + 5 上衣 + 4 下装）配 3 鞋 2 包 2–3 配饰可覆盖 15–20 套。
- **差旅打包法**：锁定 1 套主色盘 + 1 双最耐走鞋穿脚上 + 正式度最高场次定锚点；3–4 天 `1 外套 + 3 内搭 + 2 下装 + 1 备用鞋`；优先精纺羊毛/重磅醋酸/针织等抗皱面料。$doc$;
  v_has_char_grants boolean;
  v_has_asset_grants boolean;
  v_has_voice_grants boolean;
BEGIN
  v_has_char_grants := to_regclass('public.digital_human_character_grants') IS NOT NULL;
  v_has_asset_grants := to_regclass('public.aigc_creative_asset_grants') IS NOT NULL;
  v_has_voice_grants := to_regclass('public.commerce_bailian_voice_grants') IS NOT NULL;

  FOR v_user_id IN
    SELECT DISTINCT user_id
    FROM public.personal_assistant_employees
    WHERE NOT archived
    ORDER BY user_id
  LOOP
    v_emp_id := NULL;
    v_is_new_emp := false;

    SELECT id INTO v_emp_id
    FROM public.personal_assistant_employees
    WHERE user_id = v_user_id
      AND NOT archived
      AND (profile->>'name') ~ '(时尚搭配|服装搭配|穿搭顾问|造型师|搭配师)'
    ORDER BY created_at, id
    LIMIT 1;

    IF v_emp_id IS NULL THEN
      v_emp_id := gen_random_uuid();
      v_is_new_emp := true;
      INSERT INTO public.personal_assistant_employees (id, user_id, profile)
      VALUES (
        v_emp_id,
        v_user_id,
        jsonb_build_object(
          'name', '时尚搭配师',
          'kind', 'custom',
          'color', 'rose',
          'instructions', '负责服装电商/品牌导购连带搭配（主售主权保护、一衣多穿场景矩阵与异议应答）、自媒体/小红书 OOTD 图文与 7 槽位结构化生图提示词编写，以及个人私服/数字衣橱顾问（5 问建档、12 季色彩与身形平衡、TPO 与气温叠穿、近 7 日去重及差旅胶囊打包）。输出须使用精准服装本体属性词并严守正向身体友好审美。',
          'skill', v_skill,
          'knowledge', '',
          'acceptance', '交付完整成套搭配方案（锚点单品 + 上下装/叠穿层 + 鞋履 + 至少 1 类非鞋履配饰）；属性具体无空泛玄学词，无虚构库存/货号，电商模式不遮挡主售卖点，视觉提示词不含内部编号或状态标记。',
          'lessons', '[]'::jsonb,
          'localSkills', '[]'::jsonb,
          'generation', 1,
          'geneLineages', '{}'::jsonb,
          'taskBudgetRmb', 8,
          'workModel', jsonb_build_object('mode', 'auto', 'modelIds', '[]'::jsonb),
          'imageModel', jsonb_build_object('mode', 'auto', 'modelIds', '[]'::jsonb),
          'videoModel', jsonb_build_object('mode', 'auto', 'modelIds', '[]'::jsonb),
          'allowDispatch', true,
          'accepting', true,
          'concurrency', 1,
          'priority', 5,
          'maxRevisions', 1,
          'maxSteps', 4,
          'maxModelCalls', 40
        )
      );
    END IF;

    v_note_id := NULL;
    SELECT id INTO v_note_id
    FROM public.assistant_knowledge_notes
    WHERE user_id = v_user_id
      AND title = v_note_title
    ORDER BY updated_at DESC, id
    LIMIT 1;

    IF v_note_id IS NULL THEN
      v_note_id := gen_random_uuid();
      INSERT INTO public.assistant_knowledge_notes (
        user_id, id, title, version, wiki_titles, category, tags, tags_locked
      )
      VALUES (
        v_user_id,
        v_note_id,
        v_note_title,
        1,
        '{}'::text[],
        '视觉与品牌',
        ARRAY['时尚搭配', '服装本体', '色彩体型', '小红书出图']::text[],
        false
      );

      INSERT INTO public.assistant_knowledge_revisions (
        user_id, note_id, version, title, content
      )
      VALUES (
        v_user_id,
        v_note_id,
        1,
        v_note_title,
        v_note_content
      );

      INSERT INTO public.assistant_knowledge_sections (user_id, note_id, ordinal, heading, excerpt)
      VALUES
        (v_user_id, v_note_id, 0, '一、服装本体词表与搭配关系规范', '强制精准描述公式：[标准色名]+[面料/肌理]+[廓形/版型+关键结构细节]+[长度]+[标准品类]；包含 19 高频部位、五类语义关系（ANCHOR_OF / PAIRS_WITH / LAYERED_WITH / ACCENTS_WITH / CONFLICTS_WITH）、高频冲突黑名单与八大风格矩阵。'),
        (v_user_id, v_note_id, 1, '二、12 季个人色彩、60-30-10 配色、身形与温度叠穿', '12 季型个人色彩三维体系（Undertone / Value / Chroma）、60-30-10 配色比例与三色上限、救场三招、五大体型正向比例优化法则、面料肌理反差公式与六档温度叠穿映射。'),
        (v_user_id, v_note_id, 2, '三、模式 A：服装电商与品牌导购 SOP', '主售款主权保护规则、四类高连带组合公式、一衣多穿 4 大场景矩阵、顾客异议专业应答模板（共情+客观依据+穿法建议）及《主售款锚点搭配卡》交付结构。'),
        (v_user_id, v_note_id, 3, '四、模式 B：自媒体 / 小红书内容与 7 槽位生图提示词 SOP', '5 大高点击标题公式、正文黄金结构与标签矩阵、7 槽位结构化生图提示词（锁主售真色与结构、含负向防翻车词）以及与下游高保真出图工作流的信息分离交接规范。'),
        (v_user_id, v_note_id, 4, '五、模式 C：个人私服与数字衣橱顾问 SOP', '5 问极简建档、现有衣橱优先检索与防幻觉规则、近 7 天周穿搭去重记忆、衣橱健康度三问断舍离、12 件单季胶囊配比与 N 天差旅防皱打包法。');
    END IF;

    -- 始终确保「时尚搭配师」拥有核心规范手册授权
    INSERT INTO public.assistant_knowledge_grants (user_id, note_id, employee_id)
    VALUES (v_user_id, v_note_id, v_emp_id)
    ON CONFLICT DO NOTHING;

    -- 新建员工时自动关联视觉/内容相关已有知识库笔记与团队共享创作资产
    IF v_is_new_emp THEN
      INSERT INTO public.assistant_knowledge_grants (user_id, note_id, employee_id)
      SELECT n.user_id, n.id, v_emp_id
      FROM public.assistant_knowledge_notes n
      WHERE n.user_id = v_user_id
        AND (
          n.category IN ('视觉与品牌', '剧本与内容')
          OR n.title ~ '(审美|视觉|品牌|小红书|电商|穿搭|服装|搭配)'
        )
      ON CONFLICT DO NOTHING;

      IF v_has_char_grants THEN
        INSERT INTO public.digital_human_character_grants (user_id, character_id, employee_id)
        SELECT DISTINCT g.user_id, g.character_id, v_emp_id
        FROM public.digital_human_character_grants g
        JOIN public.personal_assistant_employees e
          ON (e.user_id, e.id) = (g.user_id, g.employee_id) AND NOT e.archived
        WHERE g.user_id = v_user_id AND g.employee_id <> v_emp_id
        ON CONFLICT DO NOTHING;
      END IF;

      IF v_has_asset_grants THEN
        INSERT INTO public.aigc_creative_asset_grants (user_id, asset_id, employee_id)
        SELECT DISTINCT g.user_id, g.asset_id, v_emp_id
        FROM public.aigc_creative_asset_grants g
        JOIN public.personal_assistant_employees e
          ON (e.user_id, e.id) = (g.user_id, g.employee_id) AND NOT e.archived
        WHERE g.user_id = v_user_id AND g.employee_id <> v_emp_id
        ON CONFLICT DO NOTHING;
      END IF;

      IF v_has_voice_grants THEN
        INSERT INTO public.commerce_bailian_voice_grants (user_id, voice_id, employee_id)
        SELECT DISTINCT g.user_id, g.voice_id, v_emp_id
        FROM public.commerce_bailian_voice_grants g
        JOIN public.personal_assistant_employees e
          ON (e.user_id, e.id) = (g.user_id, g.employee_id) AND NOT e.archived
        WHERE g.user_id = v_user_id AND g.employee_id <> v_emp_id
        ON CONFLICT DO NOTHING;
      END IF;
    END IF;
  END LOOP;
END $$;
