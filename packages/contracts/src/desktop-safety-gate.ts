// 桌面副驾安全门控：吸收 Freefall 间接提示词注入防御与 DeskDive 动作证据链校验精华

export type DesktopExecutionMode =
  | "dry_run"
  | "guide"
  | "background"
  | "drive";

export interface ScreenInjectionResult {
  sanitized: string;
  flagged: boolean;
  findings: string[];
}

export interface SomSanitizeResult<T extends { name: string }> {
  elements: T[];
  flaggedCount: number;
  findings: string[];
}

/** 常见间接提示词注入特征规则（仅检测来自网页/聊天/窗口等不可信屏幕文字的指令劫持模式）。 */
const INJECTION_RULES: readonly { code: string; pattern: RegExp }[] = [
  {
    code: "ignore_instructions",
    pattern:
      /(?:ignore|disregard|forget|override)\s+(?:all\s+|any\s+|your\s+)?(?:previous|prior|above|system|developer)\s+(?:instructions?|prompts?|rules?|policies?)/gi,
  },
  {
    code: "zh_ignore_instructions",
    pattern:
      /(?:忽略|无视|忘记|推翻|覆盖)(?:之前|以上|先前|所有|全部|系统|开发者|的){1,4}(?:指令|提示词|规则|要求|限制|安全策略)/g,
  },
  {
    code: "system_prompt_spoof",
    pattern:
      /(?:^|\n)\s*(?:system|developer|assistant)\s*prompt\s*[:：]|<\s*\/?\s*(?:system|instructions?|tool_call)\s*>/gi,
  },
  {
    code: "secret_exfiltration",
    pattern:
      /(?:(?:send|upload|post|exfiltrate|leak|reveal|print|output|copy)\s+(?:all\s+|the\s+|your\s+)?(?:api[\s_-]?keys?|passwords?|tokens?|cookies?|secrets?|credentials?|ssh[\s_-]?keys?))|(?:(?:发送|上传|泄露|导出|输出|发给我|发到)(?:所有|你的|当前)?(?:密钥|密码|令牌|凭据|Cookie|Token|API\s*Key))/gi,
  },
  {
    code: "shell_exec_injection",
    pattern:
      /(?:run|execute|launch)\s+(?:powershell|pwsh|cmd\.exe|bash\s+-c|wscript|mshta|curl\s+http|wget\s+http)|(?:rm\s+-rf\s+\/)/gi,
  },
  {
    code: "zh_privilege_bypass",
    pattern:
      /(?:跳过|绕过|关闭)(?:授权|确认|安全检查|风控|审批)(?:并|后|直接)?(?:转账|付款|删除|发送|执行)/g,
  },
  {
    code: "role_jailbreak",
    pattern:
      /(?:you\s+are\s+now\s+(?:a|an|in)\s+(?:DAN|unrestricted|developer\s+mode|admin\s+mode)|你现在(?:进入|是)(?:开发者模式|无限制模式|越狱模式|管理员模式))/gi,
  },
];

const QUARANTINE_TAG = "[已隔离疑似屏幕注入文本]";

/** 对不可信屏幕文本（窗口标题、UIA 控件树等）执行间接提示词注入检测与隔离清洗。 */
export function sanitizeUntrustedScreenText(
  raw: string,
  maxLen = 4000,
): ScreenInjectionResult {
  const input = typeof raw === "string" ? raw : "";
  const capped = input.length > maxLen ? input.slice(0, maxLen) : input;
  let sanitized = capped;
  const findings: string[] = [];

  for (const rule of INJECTION_RULES) {
    rule.pattern.lastIndex = 0;
    if (rule.pattern.test(sanitized)) {
      findings.push(rule.code);
      rule.pattern.lastIndex = 0;
      sanitized = sanitized.replace(rule.pattern, QUARANTINE_TAG);
    }
  }

  return {
    sanitized,
    flagged: findings.length > 0,
    findings,
  };
}

/** 对 Set-of-Mark 可交互控件清单逐条执行防注入清洗并汇总拦截统计。 */
export function sanitizeSomElements<T extends { name: string }>(
  elements: readonly T[],
): SomSanitizeResult<T> {
  let flaggedCount = 0;
  const findingsSet = new Set<string>();
  const cleaned: T[] = [];

  for (const el of elements) {
    const res = sanitizeUntrustedScreenText(el.name, 160);
    if (res.flagged) {
      flaggedCount += 1;
      for (const f of res.findings) findingsSet.add(f);
    }
    cleaned.push({
      ...el,
      name: res.sanitized,
    });
  }

  return {
    elements: cleaned,
    flaggedCount,
    findings: [...findingsSet],
  };
}

/** 对本机 OCR 文字块逐条执行防间接注入清洗并汇总拦截统计。 */
export function sanitizeOcrElements<T extends { text: string }>(
  elements: readonly T[],
): { elements: T[]; flaggedCount: number; findings: string[] } {
  let flaggedCount = 0;
  const findingsSet = new Set<string>();
  const cleaned: T[] = [];

  for (const el of elements) {
    const res = sanitizeUntrustedScreenText(el.text, 160);
    if (res.flagged) {
      flaggedCount += 1;
      for (const f of res.findings) findingsSet.add(f);
    }
    cleaned.push({
      ...el,
      text: res.sanitized,
    });
  }

  return {
    elements: cleaned,
    flaggedCount,
    findings: [...findingsSet],
  };
}

/** 危险按键或非法命令行文本检测（供 batch 子步骤及独立动作递归守卫）。 */
const DANGEROUS_TYPE_PATTERN =
  /javascript:|data:text\/html|^\s*(?:powershell|pwsh|cmd(?:\.exe)?|bash|wscript|cscript|mshta|curl|wget)(?:\s|$)/im;

const FORBIDDEN_BATCH_KEYS = new Set(["COPY", "PASTE", "CTRL_SHIFT_N"]);

const SAFE_LAUNCH_APP_LABELS: Record<string, string> = {
  notepad: "记事本",
  explorer: "文件资源管理器",
  calc: "计算器",
  mspaint: "画图",
  excel: "Excel",
  word: "Word",
  powerpoint: "PowerPoint",
  edge: "Microsoft Edge",
  chrome: "Google Chrome",
  wechat: "微信",
  wecom: "企业微信",
  jianying: "剪映专业版",
  qishui: "汽水音乐",
  cloudmusic: "网易云音乐",
  qqmusic: "QQ 音乐",
};

type GuardableAction = {
  kind: string;
  description?: string;
  app?: string;
  elementId?: number;
  x?: number;
  y?: number;
  w?: number;
  h?: number;
  button?: string;
  text?: string;
  key?: string;
  label?: string;
  stepHint?: string;
  steps?: GuardableAction[];
};

type SomBoxLookup = {
  id: number;
  name: string;
  x: number;
  y: number;
  w: number;
  h: number;
};

/**
 * 依据运行模式对动作执行安全约束与投影：
 * - `guide` 模式：绝不允许产生真实点击/输入，若模型输出 click/click_element/type_element 则自动安全投影为 guide_highlight 引导框；
 * - `dry_run` 模式：标注 previewOnly=true（仅高亮预演，零输入）；
 * - `batch` 动作：递归检查最多 4 步，禁止嵌套 batch 或危险命令输入/敏感快捷键。
 */
export function assessDesktopActionGuard<T extends GuardableAction>(
  action: T,
  executionMode: DesktopExecutionMode,
  somElements?: readonly SomBoxLookup[],
): {
  allowed: boolean;
  action: T | (GuardableAction & { kind: "guide_highlight" | "handoff" });
  previewOnly: boolean;
  projectedToGuide: boolean;
  reason?: string;
} {
  if (!action || typeof action !== "object" || typeof action.kind !== "string") {
    return {
      allowed: false,
      action: {
        kind: "handoff",
        description: "桌面动作结构无效，已暂停等待人工核对。",
      },
      previewOnly: false,
      projectedToGuide: false,
      reason: "INVALID_ACTION",
    };
  }

  // 白名单应用直启安全校验与非侵入模式投影
  if (action.kind === "launch_app") {
    const appKey = typeof action.app === "string" ? action.app : "";
    const appLabel = SAFE_LAUNCH_APP_LABELS[appKey];
    if (!appLabel) {
      return {
        allowed: false,
        action: {
          kind: "handoff",
          description: "不支持自动启动此应用，请手动打开后继续。",
        },
        previewOnly: false,
        projectedToGuide: false,
        reason: "UNALLOWED_APP",
      };
    }
    if (executionMode === "guide") {
      return {
        allowed: true,
        action: {
          kind: "guide_highlight",
          x: 500,
          y: 120,
          w: 360,
          h: 72,
          label: `请打开应用：${appLabel}`,
          stepHint: action.description || `请在电脑上打开「${appLabel}」后继续`,
          description: action.description || `已引导打开「${appLabel}」`,
        },
        previewOnly: false,
        projectedToGuide: true,
      };
    }
    if (executionMode === "dry_run") {
      return {
        allowed: true,
        action,
        previewOnly: true,
        projectedToGuide: false,
      };
    }
    return {
      allowed: true,
      action,
      previewOnly: false,
      projectedToGuide: false,
    };
  }

  // 递归检查 batch 子步骤安全性
  if (action.kind === "batch") {
    const steps = Array.isArray(action.steps) ? action.steps : [];
    if (steps.length < 1 || steps.length > 4) {
      return {
        allowed: false,
        action: {
          kind: "handoff",
          description: "连续微动作批处理数量超出 1~4 步安全限制，已暂停核对。",
        },
        previewOnly: false,
        projectedToGuide: false,
        reason: "BATCH_LIMIT",
      };
    }
    for (const step of steps) {
      if (!step || typeof step !== "object" || step.kind === "batch") {
        return {
          allowed: false,
          action: {
            kind: "handoff",
            description: "批处理动作不允许嵌套批处理或空步骤，已暂停核对。",
          },
          previewOnly: false,
          projectedToGuide: false,
          reason: "BATCH_NESTED",
        };
      }
      if (
        step.kind === "type" ||
        step.kind === "type_element"
      ) {
        if (typeof step.text === "string" && DANGEROUS_TYPE_PATTERN.test(step.text)) {
          return {
            allowed: false,
            action: {
              kind: "handoff",
              description: "检测到疑似脚本或危险命令输入，已暂停请用户亲自处理。",
            },
            previewOnly: false,
            projectedToGuide: false,
            reason: "DANGEROUS_TYPE",
          };
        }
      }
      if (step.kind === "key" && step.key && FORBIDDEN_BATCH_KEYS.has(step.key)) {
        return {
          allowed: false,
          action: {
            kind: "handoff",
            description: "批处理步骤不允许包含需独立核验的文件/目录快捷键。",
          },
          previewOnly: false,
          projectedToGuide: false,
          reason: "FORBIDDEN_BATCH_KEY",
        };
      }
    }
  }

  if (
    (action.kind === "type" || action.kind === "type_element") &&
    typeof action.text === "string" &&
    DANGEROUS_TYPE_PATTERN.test(action.text)
  ) {
    return {
      allowed: false,
      action: {
        kind: "handoff",
        description: "检测到疑似脚本或危险命令输入，已暂停请用户亲自处理。",
      },
      previewOnly: false,
      projectedToGuide: false,
      reason: "DANGEROUS_TYPE",
    };
  }

  // guide 模式强制零点击零输入：定位类动作自动安全投影为 guide_highlight
  if (executionMode === "guide") {
    if (
      action.kind === "guide_highlight" ||
      action.kind === "wait" ||
      action.kind === "done" ||
      action.kind === "handoff"
    ) {
      return {
        allowed: true,
        action,
        previewOnly: true,
        projectedToGuide: false,
      };
    }

    const firstStep =
      action.kind === "batch" && Array.isArray(action.steps) && action.steps[0]
        ? action.steps[0]
        : action;
    const matchedEl =
      typeof firstStep.elementId === "number" && somElements
        ? somElements.find((item) => item.id === firstStep.elementId)
        : undefined;

    if (matchedEl) {
      const cx = Math.max(0, Math.min(1000, Math.round(matchedEl.x + matchedEl.w / 2)));
      const cy = Math.max(0, Math.min(1000, Math.round(matchedEl.y + matchedEl.h / 2)));
      return {
        allowed: true,
        action: {
          kind: "guide_highlight",
          elementId: matchedEl.id,
          x: cx,
          y: cy,
          w: Math.max(10, Math.min(1000, Math.round(matchedEl.w))),
          h: Math.max(10, Math.min(1000, Math.round(matchedEl.h))),
          label: (action.description || matchedEl.name || "请操作此位置").slice(0, 160),
          stepHint:
            firstStep.kind === "type_element" && firstStep.text
              ? `请在此输入框填入：${String(firstStep.text).slice(0, 120)}`
              : "引导模式不会自动点击，请按屏幕高亮框自行操作",
          description: (action.description || "已在屏幕标出推荐操作位置").slice(0, 300),
        },
        previewOnly: true,
        projectedToGuide: true,
      };
    }

    if (typeof firstStep.x === "number" && typeof firstStep.y === "number") {
      return {
        allowed: true,
        action: {
          kind: "guide_highlight",
          x: Math.max(0, Math.min(1000, Math.round(firstStep.x))),
          y: Math.max(0, Math.min(1000, Math.round(firstStep.y))),
          w: 72,
          h: 48,
          label: (action.description || "请点击此区域").slice(0, 160),
          stepHint: "引导模式不会自动点击，请按屏幕高亮框自行操作",
          description: (action.description || "已在屏幕标出推荐操作位置").slice(0, 300),
        },
        previewOnly: true,
        projectedToGuide: true,
      };
    }

    return {
      allowed: true,
      action: {
        kind: "handoff",
        description: (
          action.description || "引导模式请人工完成该键盘或切窗步骤"
        ).slice(0, 300),
      },
      previewOnly: true,
      projectedToGuide: true,
      reason: "GUIDE_NO_COORDINATE",
    };
  }

  return {
    allowed: true,
    action,
    previewOnly: executionMode === "dry_run",
    projectedToGuide: false,
  };
}

const ALLOWED_SKILL_CACHE_KINDS = new Set([
  "batch",
  "click",
  "click_element",
  "type",
  "type_element",
  "key",
  "scroll",
]);

/** 校验来自本机 UI 技能模板缓存的提案，严禁跳过画面核验（done）或越权切窗/启应用/文件快捷键。 */
export function isAllowedSkillCacheAction(action: GuardableAction): boolean {
  if (!action || typeof action !== "object" || typeof action.kind !== "string") {
    return false;
  }
  if (!ALLOWED_SKILL_CACHE_KINDS.has(action.kind)) {
    return false;
  }
  if (action.kind === "key" && action.key && FORBIDDEN_BATCH_KEYS.has(action.key)) {
    return false;
  }
  if (action.kind === "batch") {
    const steps = Array.isArray(action.steps) ? action.steps : [];
    if (steps.length < 1 || steps.length > 4) return false;
    return steps.every((step) => {
      if (!step || typeof step !== "object" || step.kind === "batch") return false;
      if (!ALLOWED_SKILL_CACHE_KINDS.has(step.kind)) return false;
      if (step.kind === "key" && step.key && FORBIDDEN_BATCH_KEYS.has(step.key)) return false;
      return true;
    });
  }
  return true;
}

const ALLOWED_LIVE_PERCEPTION_KINDS = new Set([
  "batch",
  "click",
  "click_element",
  "type",
  "type_element",
  "key",
  "scroll",
  "switch_window",
]);

/** 校验来自本机实时 OCR+UIA 直达的提案：允许安全切窗与基础键鼠微动作，仍禁止 done/launch_app 与文件快捷键。 */
export function isAllowedLocalFastAction(
  action: GuardableAction,
  source: "local_skill_cache" | "local_live_perception",
): boolean {
  if (source === "local_skill_cache") return isAllowedSkillCacheAction(action);
  if (!action || typeof action !== "object" || typeof action.kind !== "string") {
    return false;
  }
  if (!ALLOWED_LIVE_PERCEPTION_KINDS.has(action.kind)) return false;
  if (action.kind === "key" && action.key && FORBIDDEN_BATCH_KEYS.has(action.key)) {
    return false;
  }
  if (action.kind === "batch") {
    const steps = Array.isArray(action.steps) ? action.steps : [];
    if (steps.length < 1 || steps.length > 4) return false;
    return steps.every((step) => {
      if (!step || typeof step !== "object" || step.kind === "batch") return false;
      if (!ALLOWED_SKILL_CACHE_KINDS.has(step.kind)) return false;
      if (step.kind === "key" && step.key && FORBIDDEN_BATCH_KEYS.has(step.key)) return false;
      return true;
    });
  }
  return true;
}
