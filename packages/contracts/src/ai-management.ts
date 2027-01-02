export const aiFeatures = [
  {
    id: "assistant_subscription",
    name: "小序多引擎 · 个人订阅",
    group: "小序",
    href: "/my-workspace?assistant=chat&engines=1",
    boundary: "Windows 桌面端在「多引擎 · 订阅账号」管理本机 Codex 与 Antigravity 个人订阅，所有订阅账号统一与小序共用同一对话聊天界面。全站 13 项核心文本、规划、检索、持续学习、识屏与视觉分析任务默认使用个人订阅主通道（Codex / Antigravity），支持根据任务难易程度以及各账号官方实时剩余额度在全部已登录模型中自由路由切换（识图与联网能力自动调度至有额度的 Codex 账号）。AiHubMix 模型仅在超级管理员手动选择时使用，不参与任何自动路由或回退。桌面端 1.18.0 起可按账号查看官方 CLI 返回的额度窗口与重置时间，1.18.2 起支持按账号选择具体模型与扩展推理强度。1.19.0 起支持员工独立会话，Codex、Antigravity 分别最多同时执行 2 个岗位委派，按本机账号共享官方额度。",
    kind: "fixed",
  },
  {
    id: "assistant_chat",
    name: "小序互动对话",
    group: "小序",
    href: "/my-workspace?assistant=chat",
    boundary:
      "支持实时流式吐字与思考过程展示、文本/图像/音频/视频/PDF 与 Office 文档多模态输入、图像/全模态视频/音频输出工具编排、URL 上下文抓取、受控安全代码解释器计算、已上传文件全文检索、联网搜索与引用标注、长久记忆及提示缓存。智能模式可识别「在百度搜索」等指令并选择后台浏览。智能模式与独立工作中的后台浏览按本项默认路由逐步调用 embedded-step，发送用户目标、站点路径、正文与可见控件摘要，复用平台配额和用量记录，不继承聊天临时选型。聊天菜单展示由超级管理员配置的已测速验证算力中转站多模态目录；原 OpenRouter、百炼聊天、AgentAI 文字及 Runware 模型已移除。纯文字型号不接收图片或音频，工具未验证不执行操作。主动附件按模型能力处理，工具遵守账号权限；对话中可临时切换。小序校验成功响应的准确型号、请求回执和完整结果，按实际用量和可识别失败码记录。",
    kind: "chat",
  },
  {
    id: "assistant_intent",
    name: "小序操作意图识别",
    group: "小序",
    href: "/my-workspace?assistant=chat",
    boundary:
      "工作台优先按本条文字和最近任务判断去向。智能模式对未直接识别的文件、软件、点歌和站点请求使用本项结构化模型提取类别与原文片段，成对引号中的名称用占位符替代，仅提交本条短句。续操作仅判断意图类别。先用配置型号，回退优先考虑成本。设备、窗口、网页和授权由执行服务核验。明确指令的规则识别不调用本项，语义识别按实际调用回执单独计量。",
    kind: "structured",
  },
  {
    id: "assistant_task_planner",
    name: "小序通用任务规划引擎",
    group: "小序",
    href: "/my-workspace?assistant=chat",
    boundary:
      "智能模式识别多步复合目标时，优先走本机规则快速拆解和已验证技能复用（不调用模型）；仅在规则和技能库未命中时，调用本项结构化模型将目标拆解为受控白名单工具步骤图（DAG）与验收标准，并按本机代码 > 后台浏览器 > AI 独立桌面 > 当前桌面协助优先级路由。严禁生成任意系统脚本或擅自接管主桌面；仅按实际调用回执单独计量。",
    kind: "structured",
  },
  {
    id: "assistant_search",
    name: "小序公开网页检索",
    group: "小序",
    href: "/my-workspace?assistant=chat",
    boundary:
      "在工作台普通对话直接提出独立的公开资料或时效信息查询，小序按文字识别后检索公开网页并返回来源。只向搜索服务提交当条文字，使用本项配置的算力中转站型号或系统默认型号，按调用回执单独统计。AI 员工沿用其已经授权的公开检索流程。",
    kind: "chat",
  },
  {
    id: "assistant_website",
    name: "小序网站识别",
    group: "小序",
    href: "/my-workspace?assistant=chat",
    boundary: "根据网站名称核对官网地址；只打开页面，不登录或填写表单。",
    kind: "chat",
  },
  {
    id: "assistant_desktop",
    name: "小序电脑识屏与操作",
    group: "小序",
    href: "/my-workspace?assistant=desktop",
    boundary:
      "Windows 1.24.8 实况副驾按已推送画面和物理鼠标落点校准，本机保留画面编号，实时上传的 JPEG 带坐标网格，点击需提供目标中心整数坐标。实况副驾的智能接续优先使用配置的官方 Gemini Live（服务端中继，密钥配置不等于可用），明确触发上游配额限制时可接续按需副驾。按需模式每句使用输入框听写路由，语音插话可中断看屏等待或在设备已开启回声消除时打断朗读，任务进度查询只读最近回执，唯一 OCR 匹配在本机画框，其他看屏问答按需交给本项视觉路由，分别按实际回执计量，未回报保留未知。只有用户明确的执行口令才交给按需模式的电脑操作，直启白名单应用优先本机处理。部分桌面复合任务先按进程定位或启动，再观察目标窗口继续，纯文本声称完成时补图核验。全自动驾驶可依据同窗口画面与成功回执拦截重复操作，重新观察仍停滞时跳过纯文本规划并按原视觉路由补图，按实际回执计量。Windows 1.24.0 起，解除窗口位置移动或缩放即中断任务的限制并改为动态追踪最新窗口/控件坐标（完整保留进程身份、防遮挡与物理敏感控件拦截）；内置零依赖 Windows 原生中文 OCR 实时感知引擎（纯 CPU 离线、智能字距拆词），支持本机 OCR+UIA 直达提案与免截图纯文本快车道（textOnly: true，信息不足自动补发截图）；并接入 Gemini Live API（v1beta）1 FPS 实时视频流与 WebRTC 音视频看屏（临时 auth_token 隔离，主密钥永不暴露前端）。Windows 1.23.0 起，全面落地五级加速架构：L0 系统级零识屏媒体控制（播放/暂停、上一首/下一首、静音与音量调节）；L1 通用本机 UI 技能模板缓存（自动学习并持久化应用搜索框相对坐标，帧差未变自动淘汰并回退视觉）；L2A 极速直连视觉快车道（仅选用已验证、未冷却、非 AiHubMix 的低延迟视觉模型）；L2B 本机直连零中转闭环（截图留在本机内存直调空闲订阅热引擎，仅上传轻量化动作提案由服务端执行权威安全校验并一步合签 permitIssued，省去二次 /permit 往返）。Windows 1.22.8 起，悬浮电脑任务卡采用深底微透毛玻璃防止透底叠字，订阅登录态短期缓存并复用无状态 Codex 热进程，已记忆慢控件树窗口快路径缩短至 140ms，并强化单次 batch 连续动作合并规划。Windows 1.22.7 起，慢控件树窗口自动记忆并启用快速采集预算，常规步骤直连下一轮规划并即时唤醒订阅主通道，显著缩短单步耗时；全自动驾驶下展示带缓动的鼠标平滑移动轨迹与对截屏隐身的点击水波纹动效。Windows 1.22.6 起，慢控件树窗口的 UIA 控件采集采用独立限时预算并在动态子节点刷新时平滑跳过，达到限时后保留当前清晰画面与已识别控件继续操作，避免误报窗口读取超时。Windows 1.22.5 起，全自动驾驶在已授权的应用启动后可核对目标进程和回执再自动切窗，这一步无需视觉模型，后续识屏仍按实际调用计量。Computer Use 在 Windows 1.22.4 起按窗口限时读取控件和画面，超时丢弃，不会将该次画面提交给模型。指定电脑新建具名文件夹且未写路径时默认使用桌面，支持一次补齐至多 100 个空白文本，由本机核验，不调用识屏模型。Windows 1.15.0 起，智能模式可优先在本机 AI 桌面新开记事本、计算器，或按播放器与曲名独立点歌（连接失败不改派主桌面），连接与授权不调用模型，后续识屏按本项计量。Windows 1.13.0 起，明确的桌面建目录（含按数量自动编号）和批量空白文本指令优先交由本机代码执行，无需识屏或模型调用，不产生该步骤的模型用量。独立工作可将明确指令交给已配对的子会话或 Hyper-V 来宾设备，复用电脑任务授权、识屏路由与用量记录。工作台普通对话中的智能模式在执行电脑指令前核对目标设备。协助操作按次确认后向本机或已选电脑提交任务。在桌面端可沿用已授权且能接单的本机。1.2.9 起，已记住授权的设备可在本机执行单条打开或切换记事本指令，核实前台窗口后完成，全程无需识屏模型。1.2.10 起可在已核验的原记事本文档连续输入普通文字。桌面端 1.2.11 起，明确的桌面建文件任务从核验后的资源管理器目录开始，复用本项识屏配置。可单独观察归属明确的标准菜单。Windows 1.2.12 及以上的资源管理器和已配对的 Mac Finder 助手可按明确的源与目标路径复制文件。Windows 1.2.13 起也可在桌面新建指定文件夹并复制源目录内容。Windows 1.2.14 起，普通复制默认在后台进行，明确要求复制粘贴快捷键时使用资源管理器。这些复制流程和结果核验均在设备执行，无需模型。Windows 1.2.15 起，单纯打开或定位企业微信由设备核验前台窗口，无需上传截图或调用模型。1.2.16 起，明确的桌面批量建文件夹任务也由设备在后台执行并核验，无需识屏模型。1.2.17 起，给上一批子目录创建同名文本也沿用本机执行方式。1.2.18 起，可一次下达建子目录和同名文本的组合指令，全程由设备后台执行和核验。1.2.19 起，也可在聊天中附上文件，交由 Windows 客户端后台分发到指定子目录，按文件内容核验，无需识屏模型。1.2.20 起，这条本地执行路径支持多附件，默认先补齐缺少的父目录和子目录再分发，执行计划可复用上一条任务已核验的目录。企业微信内的搜索和草稿准备使用本行配置，仅按实际识屏调用计量。前台任务让出窗口后，重新观察和规划时使用本行配置。其他识屏任务仅使用已授权窗口，本地浏览器仅使用专用窗口的网页内容。识屏默认沿用个人订阅智能路由，显式指定或后台绑定时需支持视觉，按实际通道回执计量，调用失败时暂停并显示原因。 Windows 1.20.8 起，控件文本与 SoM 在同次观察中生成，截图编号一次编码；执行回执确认后立即重新观察，UIA 执行前核对目标身份，后台模式支持不抢占前台窗口。",
    kind: "vision",
  },
  {
    id: "assistant_browser",
    name: "小序独立浏览器（已停用）",
    group: "小序",
    href: "/my-workspace?assistant=browser",
    boundary:
      "工作台已移除「云端独立浏览器」入口并停用 Worker 云端沙箱浏览器任务；外部网页浏览已收口至桌面端原生 WebView2 内嵌「本地浏览器」（普通浏览器使用本机新标签页），不再调用云端浏览器执行与识屏模型。",
    kind: "vision",
  },
  {
    id: "assistant_image",
    name: "小序图像创作",
    group: "小序",
    href: "/my-workspace?assistant=chat",
    boundary: "通过 AgentAI 图像模型（或已配置的中转站图像线路）生成图片；参考图、画幅等能力按所选图像模型校验。",
    kind: "image",
  },
  {
    id: "assistant_learning",
    name: "小序与 AI 员工持续学习",
    group: "AI 员工",
    href: "/my-workspace?assistant=employees",
    boundary: "自主学习需按账号启用或手动发起。每轮通过公开网站检索并读取独立机构原文，以个人订阅主通道优先提炼可实践技能，允许符合中央配置的中转模型回退；AiHubMix 仅显式指定时允许。两处原文摘录通过程序核验后归档，相关任务按关键词召回。学习不执行外部指令或代码，不发送公司数据作公开搜索词。实际模型调用通过共享计量记录，检索、原文核验、归档、召回不产生模型费用；中断或证据不足显示失败。",
    kind: "structured",
  },
  {
    id: "assistant_employee",
    name: "工作台 AI 员工",
    group: "AI 员工",
    href: "/my-workspace?assistant=employees",
    goalHref: "/my-workspace?assistant=goals",
    boundary:
      "持续经营将阶段重点、近七轮交付与费用统计、经用户勾选且有权读取的经营罗盘款号销售汇总交给本项工作模型。简报随任务交付，阶段计算与站内提醒不额外调用模型。智能模式在本地识别多项交付、周期和加急请求，也支持明确交办。团队建议和时间预算预填不调用模型，确认后才创建目标。「本次只对话」返回原文，按普通对话发送时走对应的对话或检索配置。工作台目标、独立交办与小序派单共用员工队列和用量归属。目标按轮次拆解，按难度路由，并行执行前预留工作模型预算，回执或估算用于预算判断，用量未知时保留预留金额。加急优先排队，周期调度和用户确认不调用模型。每个后台工作进程默认并行6单，文档、图像和视频分别调度。工作流库保存与交付效果统计不调用模型。符合条件的简单写作、逐项执行、素材体检和逐张精修模板可免规划。本人近期同配置文本计划可复用，其他派单按难度规划，简报随计划生成。单篇文案与批量原图按独立交付处理，首张试修必须模型验收，通过后其余原图同单最多四路并行。智能验收按风险、样图分组和异常决定复审，快速直出通过代码检查后可跳过复审，仅终审合并核验最终交付，严格验收和目标任务保留逐步独立模型验收。图片体检由服务器执行，模型复审另计。缺资料可原单补充，沿用调用额度。岗位 SKILL.md 与配置按任务保存快照，执行读取技能前4000字符。执行和员工验收按子任务主题检索已授权笔记，无匹配时不附加。目标常规文字、文档步骤首次自动匹配时，符合条件的同站 GPT-6.2 Sol 优先于 Astra。单份文档可随文件同时给出交付说明，仍须独立验收。目标作战室的任务地图、交付时间轴和表格图表不调用模型。目标按轮次和型号区分金额回执与估算，支持逐笔核对。AiHubMix 的 GPT-6.2/6.3 Astra 与 Sol 缺少写入量时可按写入价保守估算，缓存命中率仅统计回报缓存和输入的请求。配置、库内检索和归档不调用模型。自动匹配且未指定工作模型时，按员工岗位、订阅引擎偏好、可用能力、剩余额度和负载分配本机独立会话。锁定订阅账号优先，固定型号、候选与受限备用策略保持生效。识图、联网限适配的 Codex。桌面端 1.19.0 起两种引擎各最多并行 2 个会话，繁忙时限时排队。订阅 CLI 回执计入「小序多引擎 · 个人订阅」，已连接不等于实际验证。手动指定的工作模型用量在本项记录，公开搜索、图像和 AIGC 视频分别计量，未返回费用显示未知。技能不授予浏览器、电脑、发布或业务写入权限。",
    kind: "team",
  },
  {
    id: "ai_decision_router",
    name: "智能模型编排决策（Gemini Decision 2）",
    group: "AI 员工",
    href: "/settings/ai",
    boundary:
      "通过 AiHubMix 专用 Decisions API（POST https://aihubmix.com/gemini/v1beta/decisions）调用 gemini-decision-2，仅在自动选型且有多个可选能力档位时，按精简的任务说明决定工作模型档位（fast/standard/strong）并附带多模态与置信度护栏。仅按共享输入计费、输出 0 Token，不作为普通聊天模型使用；超时或渠道未就绪时自动回退既有静态难度路由，按实际调用回执计量。",
    kind: "decision",
  },
  {
    id: "compass_analysis",
    name: "经营分析与日报解读",
    group: "经营与商品",
    href: "/analytics/compass",
    boundary: "分析已导入的经营报表汇总；同一数据与模型的结果供日报复用。",
    kind: "structured",
  },
  {
    id: "product_titles",
    name: "商品标题与描述",
    group: "经营与商品",
    href: "/products",
    boundary:
      "商品档案、选款登记和项目协作表格共用此配置。每批最多10款，使用有权查看的资料与图片生成候选，逐款校验，跳过不合格款式。合格候选经人工确认后写入。使用已验证算力中转站多模态结构化模型，按实际响应计量，单独重试由用户发起。",
    kind: "vision_structured",
  },
  {
    id: "product_standards",
    name: "安全类别与执行标准适配",
    group: "经营与商品",
    href: "/products",
    boundary: "依据商品资料给出待核对建议，不替代检测报告或合规判断。",
    kind: "vision_structured",
  },
  {
    id: "aigc_compile",
    name: "AIGC 脚本、分镜与视觉分析",
    group: "AIGC",
    href: "/aigc",
    boundary:
      "分析主动上传或从公开链接成功导入的参考片和项目素材，生成脚本、分镜和视觉检查。导入只登记素材，首次拆解使用当前算力中转站配置，已提交任务保留原模型并按实际响应计量。",
    kind: "aigc_compile",
  },
  {
    id: "aigc_commerce_script",
    name: "AIGC 四大板块 · 知识库增强编排与创作",
    group: "AIGC",
    href: "/aigc",
    boundary: "统一承担 AIGC 创作工作台四大板块（AI智能成片编排/脚本/剪辑、电商详情页知识库策划、数字人口播文案生成与实时知识库问答、短剧工坊 AI 编剧/剧本医生/拆镜/圣经补全）的知识库增强推理，使用个人订阅主通道统一计量（严禁自动切换至 AiHubMix）。超级管理员可在 AI 智能成片编排对话中改选已接通的非 AiHubMix 模型。保密授权笔记仅在服务端用于能力增强，不回显原文。",
    kind: "external",
  },
  {
    id: "commerce_bailian_voice_enrollment",
    name: "服装口播 · 百炼音色复刻",
    group: "AIGC",
    href: "/aigc?view=talk-video",
    boundary: "使用本人或已授权的单人录音创建百炼复刻音色。音色绑定北京业务空间和所选目标模型。",
    kind: "external",
  },
  {
    id: "commerce_bailian_speech",
    name: "服装口播 · 百炼配音",
    group: "AIGC",
    href: "/aigc?view=talk-video",
    boundary: "按主播所选百炼音色及其绑定模型生成 MP3。正式出片仅在本次配音报价上限内提交。",
    kind: "external",
  },
  {
    id: "aigc_image",
    name: "AIGC 图片与关键帧",
    group: "AIGC",
    href: "/aigc",
    boundary:
      "生成商品图片与视频首帧；项目选择可覆盖默认值，素材数量和比例按模型校验。AgentAI 开放适配的多参考图片型号，使用独立密钥，目录不等于生成验证。",
    kind: "aigc_image",
  },
  {
    id: "aigc_video",
    name: "AIGC 视频生成",
    group: "AIGC",
    href: "/aigc",
    boundary:
      "通过 AgentAI（Seedance 2.0/2.5、MiniMax H3、MU Video、GK Imagine 1.5 Pro、Wan 3.0、可灵 4.0 等）或三宝影像工坊筛选的过真人视频型号生成视频（百炼视频已停用）；供 AIGC 创作、AI 员工与小序主对话全模态视频生成共用（纯文生视频补绘分镜另计入小序图像创作，音频合轨在本地完成不额外计费）。CozyClay 绑定片段支持参考图与音轨对位，双人身份和口型须审片。以供应商实际回执记录用量，原请求编号保留，结果待核实时不自动重试。",
    kind: "aigc_video",
  },
  {
    id: "aigc_depth",
    name: "AIGC 深度估计",
    group: "AIGC",
    href: "/aigc",
    boundary: "通过 RunningHub 工作流生成深度结果；需要有效工作流与独立密钥。",
    kind: "external",
  },
  {
    id: "aigc_lip_sync",
    name: "数字人口播 · 原声对口型",
    group: "AIGC",
    href: "/aigc?view=talk-video&mode=lip-sync",
    boundary:
      "固定 MiniMax H3 Max Lip Sync，使用独立 fal API Key。原声及服装口播发送一张授权照片和 5～15 秒录音或配音，生成 768P 口播。记录供应商回执的成片秒数，未回传的金额与 Token 显示未知。",
    kind: "external",
  },
  {
    id: "aigc_digitalhuman",
    name: "AIGC 数字人",
    group: "AIGC",
    href: "/aigc",
    boundary: "由已配置的数字人网关处理人物与语音素材，包含服装口播的形象驱动。能力由网关决定。",
    kind: "external",
  },
  {
    id: "voice_realtime",
    name: "小序实时语音通话",
    group: "语音",
    href: "/my-workspace?assistant=voice",
    boundary:
      "持续语音交流与打断，按本次识别文字处理站内、外站或电脑任务；涉及深度策划、复杂推理分析与方案文档交付时交由后台强推理能力异步处理并在完成后主动语音汇报。XUTI DESKTOP 工作台的本机应用指令沿用「小序电脑识屏与操作」的设备和授权规则。网页规划及识屏使用各自模型，语音用量单独记录。讲解时可展示图文、图表、视频与页面高亮（豆包通道不提供演示工具），演示在浏览器本地渲染。WebRTC 用量由供应商结算。",
    kind: "realtime",
  },
  {
    id: "voice_audio",
    name: "小序分段语音与朗读",
    group: "语音",
    href: "/my-workspace?assistant=voice",
    boundary:
      "朗读与对话音频文件输出（generate_audio，生成可播放下载 MP3）均使用阿里云百炼北京 qwen-audio-3.1-tts-plus（支持内置音色与长文自动分段拼接），分段录音优先使用已配置的百炼北京 qwen-audio-3.1-asr-flash；授权拒绝时尝试 qwen3-asr-flash、不同的已保存百炼连接，再尝试已配置的非 AiHubMix 中转站。",
    kind: "audio",
  },
  {
    id: "browser_dictation",
    name: "输入框麦克风听写",
    group: "语音",
    href: "/my-workspace?assistant=chat",
    boundary:
      "默认使用百炼北京 qwen-audio-3.1-asr-flash，授权拒绝时尝试 qwen3-asr-flash 和另一已保存百炼连接，再尝试已配置的非 AiHubMix 中转站。管理员可独立绑定支持音频的中转站模型；普通输入框仅返回可编辑文字。另用于「我的电脑」按需副驾的分句听写与语音插话，和朗读重叠的操作口令不会派单，开启后会将识别内容用于看屏提问或在明确的“小序执行”口令下派单。",
    kind: "vision",
  },
  {
    id: "agentai_speech",
    name: "语音制作与配音",
    group: "语音制作",
    href: "/aigc?view=talk-video",
    boundary:
      "已切换至阿里云百炼北京复刻配音模型（qwen-audio-3.1-tts-plus / cosyvoice-v3.5-plus / cosyvoice-v3.5-flash），按实际回传字符数计量；原高价 AgentAI 音频通道已停用，历史用量保留查询。",
    kind: "external",
  },
  {
    id: "agentai_voice_clone",
    name: "音色克隆与复刻",
    group: "语音制作",
    href: "/aigc?view=talk-video",
    boundary:
      "已切换至阿里云百炼北京 voice-enrollment 音色复刻服务（支持 qwen-audio-3.1-tts-plus / cosyvoice-v3.5-plus / cosyvoice-v3.5-flash），需上传合规授权录音；原高价 AgentAI 音频克隆已停用，历史用量保留查询。",
    kind: "external",
  },
  {
    id: "product_ocr",
    name: "商品合格证文字识别",
    group: "本地与浏览器",
    href: "/products",
    boundary: "浏览器本地 OCR，识别结果需要人工校对；不调用收费模型 API。",
    kind: "fixed",
  },
] as const;

export type AiFeatureId = (typeof aiFeatures)[number]["id"];
export const subscriptionFeatures: readonly AiFeatureId[] = [
  "assistant_chat",
  "assistant_intent",
  "assistant_task_planner",
  "assistant_search",
  "assistant_website",
  "assistant_desktop",
  "assistant_employee",
  "assistant_learning",
  "compass_analysis",
  "product_titles",
  "product_standards",
  "aigc_compile",
  "aigc_commerce_script",
];
export type AiFeatureKind = (typeof aiFeatures)[number]["kind"];
export type AiModelChoice = {
  value: string;
  label: string;
  source: string;
  boundary: string;
  available: boolean;
};
export type AiFeatureUsage = {
  requests: number;
  succeeded: number;
  failed: number;
  unknown: number;
  inputTokens: number | null;
  inputCharacters?: number | null;
  inputVideoSeconds?: number | null;
  outputVideoSeconds?: number | null;
  billableImages?: number | null;
  voiceOperations?: number | null;
  outputTokens: number | null;
  totalTokens: number | null;
  amounts: { unit: string; amount: number }[];
  firstRecordedAt: string | null;
  lastSuccessAt: string | null;
  lastModel: string | null;
  lastError: string | null;
};
export type AiManagementRow = {
  id: AiFeatureId;
  name: string;
  group: string;
  href: string;
  goalHref?: string;
  boundary: string;
  model: string;
  selection: string;
  revision: number;
  source: string;
  status:
    | "ready"
    | "configured"
    | "unconfigured"
    | "disabled"
    | "unavailable"
    | "local";
  statusText: string;
  choices: AiModelChoice[];
  mode: "select" | "voice" | "aigc" | "fixed" | "agentai";
  usage: AiFeatureUsage;
  usageNote: string;
};
export type AiManagement = {
  features: AiManagementRow[];
  historicalUsage: { id: string; name: string; usage: AiFeatureUsage }[];
  days: number;
  generatedAt: string;
  recordingSince: string | null;
  catalogNotice: string;
};
/** 工作台对话模型下拉列表中的单个候选模型信息 */
export type AssistantPickerModelOption = {
  id: string;
  label: string;
  provider: string;
  channelLabel: string;
  vision: boolean;
  available: boolean;
};
/** 超级管理员可配置的工作台对话模型列表状态 */
export type AssistantPickerConfig = {
  configured: boolean;
  allowedModels: string[];
  revision: number;
  updatedAt: string | null;
  options: AssistantPickerModelOption[];
};
