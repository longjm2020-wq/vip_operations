/**
 * HTML 交互产物服务端静态质量验收卡点（零外部依赖）
 *
 * 作用：
 * 1. 在 create_document(format="html", htmlContent) 入队前，毫秒级完成语法与质量门禁校验；
 * 2. 拦截 JS 语法截断/非法语法、外链阻塞脚本/资源、敷衍省略占位、免责甩锅话术以及空壳 Canvas；
 * 3. 未通过时输出精确修复提示，交由小序主对话 tool-calling 循环驱动模型在同一轮内自动修复重交。
 */
import vm from "node:vm";

export type HtmlQualityIssue = {
  code:
    | "EMPTY_HTML"
    | "JS_SYNTAX_ERROR"
    | "EXTERNAL_DEPENDENCY"
    | "LAZY_PLACEHOLDER"
    | "LAZY_DISCLAIMER"
    | "CANVAS_WITHOUT_RENDER"
    | "GAME_TOO_MINIMAL"
    | "MISSING_INTERACTION_LOOP";
  message: string;
};

export type HtmlQualityReport = {
  passed: boolean;
  isInteractiveGame: boolean;
  sizeBytes: number;
  issues: HtmlQualityIssue[];
  repairMessage: string;
};

const GAME_TITLE_OR_BODY_RE =
  /(?:小游戏|网页游戏|超级玛丽|马里奥|mario|贪吃蛇|俄罗斯方块|tetris|打砖块|飞机大战|扫雷|五子棋|象棋|2048|消消乐|跳一跳|跑酷|闯关|金币山谷|平台跳跃|射击游戏)/iu;

const EXTERNAL_BLOCKING_RE =
  /<(?:script|link|img|audio|video|source)\b[^>]*\b(?:src|href)\s*=\s*["']\s*(?:https?:|\/\/)([^"']+)["']/gi;

const LAZY_PLACEHOLDER_RE =
  /\/\/\s*(?:\.\.\.|…)\s*(?:其余|省略|略去|此处略|更多|rest|more|todo|implement)|<!--\s*(?:\.\.\.|…)\s*(?:其余|省略|more)/i;

const LAZY_DISCLAIMER_RE =
  /如果预览没显示|预览无法显示.*下载|下载\s*html\s*文件.*本地打开|无法预览请下载/i;

function extractInlineScripts(html: string): Array<{ index: number; code: string; isModule: boolean }> {
  const scripts: Array<{ index: number; code: string; isModule: boolean }> = [];
  const regex = /<script(\b[^>]*)>([\s\S]*?)<\/script\s*>/gi;
  let match: RegExpExecArray | null;
  let index = 0;
  while ((match = regex.exec(html)) !== null) {
    const attrs = match[1] || "";
    const code = match[2] || "";
    if (/\bsrc\s*=/i.test(attrs)) continue;
    const typeMatch = /\btype\s*=\s*["']([^"']+)["']/i.exec(attrs);
    const typeNorm = typeMatch?.[1]?.trim().toLowerCase() || "";
    if (
      typeNorm &&
      typeNorm !== "text/javascript" &&
      typeNorm !== "application/javascript" &&
      typeNorm !== "text/ecmascript" &&
      typeNorm !== "application/ecmascript" &&
      typeNorm !== "module"
    ) {
      continue;
    }
    scripts.push({ index, code, isModule: typeNorm === "module" });
    index += 1;
  }
  return scripts;
}

/**
 * 校验待交付的 HTML 源码是否满足工作台安全沙箱与高质量交付标准
 */
export function validateHtmlArtifactQuality(params: {
  title: string;
  html: string;
}): HtmlQualityReport {
  const html = (params.html || "").trim();
  const title = (params.title || "").trim();
  const sizeBytes = Buffer.byteLength(html, "utf8");
  const issues: HtmlQualityIssue[] = [];

  if (!html) {
    issues.push({ code: "EMPTY_HTML", message: "HTML 源码为空" });
    return {
      passed: false,
      isInteractiveGame: false,
      sizeBytes: 0,
      issues,
      repairMessage: "HTML 产物未通过质量验收：htmlContent 不能为空，请提供完整的单文件 HTML 源码。",
    };
  }

  const hasCanvas = /<canvas\b/i.test(html);
  const isInteractiveGame =
    hasCanvas ||
    GAME_TITLE_OR_BODY_RE.test(title) ||
    GAME_TITLE_OR_BODY_RE.test(html.slice(0, 1500));

  // 1. 内联 JS 真实语法预编译检验（第一时间拦下截断、未闭合括号或语法错）
  const scripts = extractInlineScripts(html);
  for (const script of scripts) {
    if (!script.code.trim()) continue;
    if (script.isModule && /^\s*(?:import|export)\b/m.test(script.code)) continue;
    try {
      new vm.Script(script.code, { filename: `artifact-script-${script.index}.js` });
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      issues.push({
        code: "JS_SYNTAX_ERROR",
        message: `内联脚本 #${script.index + 1} 存在 JS 语法错误（${detail}）`,
      });
    }
  }

  // 2. 禁止依赖会被离线安全沙箱阻断的外部 HTTP 脚本/样式/媒体资源
  const externalMatches: string[] = [];
  EXTERNAL_BLOCKING_RE.lastIndex = 0;
  let extMatch: RegExpExecArray | null;
  while ((extMatch = EXTERNAL_BLOCKING_RE.exec(html)) !== null) {
    externalMatches.push(extMatch[1]);
    if (externalMatches.length >= 3) break;
  }
  if (externalMatches.length > 0) {
    issues.push({
      code: "EXTERNAL_DEPENDENCY",
      message: "检测到外部 HTTP 资源链接（安全沙箱禁止外网访问，请全部改为内联 CSS/JS、Canvas 程序化绘制或 data URI）",
    });
  }

  // 3. 拦截偷懒截断注释与免责下载甩锅话术
  if (LAZY_PLACEHOLDER_RE.test(html)) {
    issues.push({
      code: "LAZY_PLACEHOLDER",
      message: "代码中包含省略占位注释，请输出 100% 完整可运行源码",
    });
  }
  if (LAZY_DISCLAIMER_RE.test(html)) {
    issues.push({
      code: "LAZY_DISCLAIMER",
      message: "禁止写入“如预览无画面请下载打开”等免责话术，右侧安全沙箱已原生支持 Canvas 与完整交互",
    });
  }

  // 4. Canvas 与交互游戏专项质量红线
  const joinedScript = scripts.map((s) => s.code).join("\n");
  if (hasCanvas) {
    const hasDrawApi =
      /getContext\s*\(/i.test(joinedScript) &&
      /(?:fillRect|strokeRect|drawImage|arc|lineTo|fillText|strokeText|fill\s*\(|stroke\s*\(|putImageData|clearRect|gl\.)/i.test(
        joinedScript,
      );
    if (!scripts.length || !hasDrawApi) {
      issues.push({
        code: "CANVAS_WITHOUT_RENDER",
        message: "页面声明了 <canvas> 但缺少有效的 getContext 与实际绘制代码，会导致空白无画面",
      });
    }
  }

  if (isInteractiveGame) {
    const hasLoopOrEvents =
      /requestAnimationFrame|setInterval/i.test(joinedScript) ||
      /addEventListener\s*\(\s*['"](?:keydown|keyup|pointerdown|mousedown|touchstart|click)['"]/i.test(
        joinedScript,
      );
    if (!hasLoopOrEvents) {
      issues.push({
        code: "MISSING_INTERACTION_LOOP",
        message: "互动游戏缺少主循环（requestAnimationFrame）或键盘/点击交互事件监听",
      });
    }
    if (sizeBytes < 3500) {
      issues.push({
        code: "GAME_TOO_MINIMAL",
        message: `互动游戏源码仅 ${(sizeBytes / 1024).toFixed(1)} KB 过于简陋，请补齐完整场景渲染、物理/规则逻辑、状态机（开始/游玩/胜负重开）与 Web Audio 音效`,
      });
    }
  }

  const passed = issues.length === 0;
  const repairMessage = passed
    ? ""
    : `HTML 产物未通过质量验收，请立即修复以下问题后重新调用 create_document 提交：${issues
        .map((item, idx) => `${idx + 1}) ${item.message}`)
        .join("；")}`;

  return {
    passed,
    isInteractiveGame,
    sizeBytes,
    issues,
    repairMessage,
  };
}
