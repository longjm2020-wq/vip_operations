export type SubscriptionEngine = "codex" | "antigravity";

export type SubscriptionEffortLevel =
  | "none"
  | "minimal"
  | "low"
  | "medium"
  | "high"
  | "xhigh"
  | "max";

export type SubscriptionEffortChoice =
  | "auto"
  | ""
  | SubscriptionEffortLevel;

export type SubscriptionModelOption = {
  id: string;
  label: string;
  defaultEffort: string;
  isDefault: boolean;
  efforts: string[];
  variants?: Record<string, string>;
};

export type SubscriptionAccountPref = {
  model: string;
  modelLabel?: string;
  effort: SubscriptionEffortChoice;
  defaultEffort?: string;
  variants?: Record<string, string>;
};

export const subscriptionPrefsEvent = "xuti-subscription-prefs-changed";

export const EFFORT_ORDER: SubscriptionEffortLevel[] = [
  "none",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
];

export const EFFORT_LABELS: Record<SubscriptionEffortChoice, string> = {
  auto: "跟随任务自动",
  "": "官方默认",
  none: "关闭思考 (None)",
  minimal: "极简 (Minimal)",
  low: "低 (Low)",
  medium: "中 (Medium)",
  high: "高 (High)",
  xhigh: "超高 (XHigh)",
  max: "极致 (Max)",
};

export const EFFORT_SHORT_LABELS: Record<SubscriptionEffortChoice, string> = {
  auto: "自动",
  "": "默认",
  none: "关闭",
  minimal: "极简",
  low: "低",
  medium: "中",
  high: "高",
  xhigh: "超高",
  max: "极致",
};

const SHORT_EFFORT_LABELS: Record<SubscriptionEffortChoice, string> = {
  auto: "自动强度",
  "": "官方默认",
  none: "关闭思考",
  minimal: "极简",
  low: "低",
  medium: "中",
  high: "高",
  xhigh: "超高",
  max: "极致",
};

export const DEFAULT_EFFORTS_BY_ENGINE: Record<
  SubscriptionEngine,
  SubscriptionEffortLevel[]
> = {
  codex: ["low", "medium", "high", "xhigh", "max"],
  antigravity: ["low", "medium", "high", "xhigh"],
};

const LEGACY_EFFORTS: SubscriptionEffortLevel[] = ["low", "medium", "high"];
const MODEL_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,79}$/;

/** 推理档位就近降级映射，确保所选模型或旧版桌面端始终收到合法档位。 */
const NEAREST_EFFORTS: Record<
  SubscriptionEffortLevel,
  SubscriptionEffortLevel[]
> = {
  none: ["minimal", "low", "medium", "high", "xhigh", "max"],
  minimal: ["none", "low", "medium", "high", "xhigh", "max"],
  low: ["medium", "minimal", "high", "none", "xhigh", "max"],
  medium: ["low", "high", "xhigh", "minimal", "max", "none"],
  high: ["medium", "xhigh", "max", "low", "minimal", "none"],
  xhigh: ["high", "max", "medium", "low", "minimal", "none"],
  max: ["xhigh", "high", "medium", "low", "minimal", "none"],
};

const prefsStorageKey = (owner: string) => "xuti.subscription.prefs." + owner;

function isEffortChoice(value: unknown): value is SubscriptionEffortChoice {
  return (
    value === "auto" ||
    value === "" ||
    (typeof value === "string" &&
      EFFORT_ORDER.includes(value as SubscriptionEffortLevel))
  );
}

function isEffortLevel(value: string): value is SubscriptionEffortLevel {
  return EFFORT_ORDER.includes(value as SubscriptionEffortLevel);
}

function sanitizeVariants(
  raw: unknown,
): Record<string, string> | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (isEffortLevel(k) && typeof v === "string" && MODEL_ID_RE.test(v)) {
      out[k] = v;
    }
  }
  return Object.keys(out).length ? out : undefined;
}

/** 读取指定系统账号在本机保存的全部订阅偏好映射。 */
export function readSubscriptionPrefs(
  owner: string,
): Record<string, SubscriptionAccountPref> {
  if (!owner) return {};
  try {
    const raw = localStorage.getItem(prefsStorageKey(owner));
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return {};
    }
    const result: Record<string, SubscriptionAccountPref> = {};
    for (const [profile, entry] of Object.entries(parsed)) {
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
      const item = entry as Record<string, unknown>;
      const model =
        typeof item.model === "string" && MODEL_ID_RE.test(item.model)
          ? item.model
          : "";
      const effort = isEffortChoice(item.effort) ? item.effort : "auto";
      const modelLabel =
        typeof item.modelLabel === "string" && item.modelLabel.trim()
          ? item.modelLabel.trim().slice(0, 64)
          : undefined;
      const defaultEffort =
        typeof item.defaultEffort === "string" &&
        isEffortLevel(item.defaultEffort)
          ? item.defaultEffort
          : undefined;
      const variants = sanitizeVariants(item.variants);
      result[profile] = {
        model,
        effort,
        ...(modelLabel ? { modelLabel } : {}),
        ...(defaultEffort ? { defaultEffort } : {}),
        ...(variants ? { variants } : {}),
      };
    }
    return result;
  } catch {
    return {};
  }
}

/** 读取单个订阅账号在本机的模型与推理强度偏好。 */
export function readAccountPref(
  owner: string,
  profile: string,
): SubscriptionAccountPref | undefined {
  if (!owner || !profile) return undefined;
  return readSubscriptionPrefs(owner)[profile];
}

function saveSubscriptionPrefs(
  owner: string,
  prefs: Record<string, SubscriptionAccountPref>,
) {
  try {
    if (Object.keys(prefs).length) {
      localStorage.setItem(prefsStorageKey(owner), JSON.stringify(prefs));
    } else {
      localStorage.removeItem(prefsStorageKey(owner));
    }
  } catch {
    /* 浏览器禁用本地存储时仅保留当前会话效果 */
  }
  window.dispatchEvent(
    new CustomEvent(subscriptionPrefsEvent, { detail: owner }),
  );
}

/** 保存单个订阅账号的模型与推理强度偏好，并广播同步同页状态。 */
export function writeAccountPref(
  owner: string,
  profile: string,
  pref: SubscriptionAccountPref,
) {
  if (!owner || !profile) return;
  const all = readSubscriptionPrefs(owner);
  const model = pref.model && MODEL_ID_RE.test(pref.model) ? pref.model : "";
  const effort = isEffortChoice(pref.effort) ? pref.effort : "auto";
  if (!model && effort === "auto") {
    delete all[profile];
  } else {
    all[profile] = {
      model,
      effort,
      ...(model && pref.modelLabel
        ? { modelLabel: pref.modelLabel.trim().slice(0, 64) }
        : {}),
      ...(model && pref.defaultEffort && isEffortLevel(pref.defaultEffort)
        ? { defaultEffort: pref.defaultEffort }
        : {}),
      ...(model && pref.variants ? { variants: pref.variants } : {}),
    };
  }
  saveSubscriptionPrefs(owner, all);
}

/** 移除已删除订阅账号的本地模型与推理偏好。 */
export function removeAccountPref(owner: string, profile: string) {
  if (!owner || !profile) return;
  const all = readSubscriptionPrefs(owner);
  if (!(profile in all)) return;
  delete all[profile];
  saveSubscriptionPrefs(owner, all);
}

/** 计算当前引擎与所选模型实际支持的可调推理档位。 */
export function availableEffortsForModel(
  engine: SubscriptionEngine,
  modelId: string,
  catalog: SubscriptionModelOption[] | undefined,
  supportsModels: boolean,
): SubscriptionEffortLevel[] {
  if (!supportsModels) return LEGACY_EFFORTS;
  const fallback = DEFAULT_EFFORTS_BY_ENGINE[engine];
  if (!modelId) return fallback;
  const found = catalog?.find((item) => item.id === modelId);
  if (!found) return fallback;
  if (!found.efforts.length) return [];
  const valid = found.efforts.filter(isEffortLevel);
  return EFFORT_ORDER.filter((level) => valid.includes(level));
}

/** 切换模型后收敛旧推理强度：无独立档位归为官方默认，不兼容档位归为自动。 */
export function sanitizeEffortForModel(
  effort: SubscriptionEffortChoice,
  allowedEfforts: string[],
): SubscriptionEffortChoice {
  if (!allowedEfforts.length) return "";
  if (effort === "auto" || effort === "") return effort;
  return allowedEfforts.includes(effort) ? effort : "auto";
}

function pickNearestEffort(
  target: string,
  candidates: string[],
): SubscriptionEffortLevel | undefined {
  if (!candidates.length) return undefined;
  const valid = candidates.filter(isEffortLevel);
  if (!valid.length) return undefined;
  if (isEffortLevel(target)) {
    if (valid.includes(target)) return target;
    for (const candidate of NEAREST_EFFORTS[target]) {
      if (valid.includes(candidate)) return candidate;
    }
  }
  for (const preferred of ["medium", "high", "low"] as SubscriptionEffortLevel[]) {
    if (valid.includes(preferred)) return preferred;
  }
  return valid[0];
}

function resolveLegacyEffort(
  choice: SubscriptionEffortChoice,
  taskEffort: string,
): "" | "low" | "medium" | "high" {
  const target = choice === "auto" ? taskEffort : choice;
  if (!target) return "";
  if (target === "low" || target === "medium" || target === "high") {
    return target;
  }
  if (target === "xhigh" || target === "max") return "high";
  if (target === "none" || target === "minimal") return "low";
  return "";
}

/** 将账号偏好与任务默认强度解析为实际发送给桌面端的 model 与 effort 参数。 */
export function resolveSubscriptionChatParams({
  engine,
  pref,
  taskEffort,
  supportsModels,
  catalog,
}: {
  engine: SubscriptionEngine;
  pref?: SubscriptionAccountPref;
  taskEffort: string;
  supportsModels: boolean;
  catalog?: SubscriptionModelOption[];
}): { model: string; effort: string } {
  const choice: SubscriptionEffortChoice = pref?.effort ?? "auto";
  // 旧版桌面端（1.17.0~1.18.1）严格禁止 model 且仅允许 low/medium/high
  if (!supportsModels) {
    return {
      model: "",
      effort: resolveLegacyEffort(choice, taskEffort),
    };
  }
  const cleanTaskEffort = isEffortLevel(taskEffort) ? taskEffort : "";
  const modelId = pref?.model && MODEL_ID_RE.test(pref.model) ? pref.model : "";
  if (!modelId) {
    return {
      model: "",
      effort: choice === "auto" ? cleanTaskEffort : choice,
    };
  }
  const modelEntry = catalog?.find((item) => item.id === modelId);
  if (engine === "antigravity") {
    const variants =
      modelEntry?.variants && Object.keys(modelEntry.variants).length
        ? modelEntry.variants
        : pref?.variants;
    if (variants && Object.keys(variants).length) {
      const defaultEff = modelEntry?.defaultEffort || pref?.defaultEffort || "";
      const target =
        choice === "auto"
          ? cleanTaskEffort || defaultEff
          : choice === ""
            ? defaultEff
            : choice;
      const matched = pickNearestEffort(target, Object.keys(variants));
      const resolvedId = matched
        ? variants[matched]
        : Object.values(variants)[0];
      // 变体模型 ID 已内含推理强度，不额外传 --effort 避免 CLI 冲突
      return { model: resolvedId, effort: "" };
    }
    if (modelEntry && !modelEntry.efforts.length) {
      return { model: modelId, effort: "" };
    }
    if (choice === "auto") {
      return {
        model: modelId,
        effort: modelEntry
          ? cleanTaskEffort
            ? (pickNearestEffort(cleanTaskEffort, modelEntry.efforts) ?? "")
            : ""
          : cleanTaskEffort,
      };
    }
    if (choice === "") return { model: modelId, effort: "" };
    return {
      model: modelId,
      effort: modelEntry
        ? (pickNearestEffort(choice, modelEntry.efforts) ?? "")
        : choice,
    };
  }
  // Codex 通过 RPC 独立接收 model 与 effort 参数
  if (modelEntry && !modelEntry.efforts.length) {
    return { model: modelId, effort: "" };
  }
  if (choice === "") return { model: modelId, effort: "" };
  const target = choice === "auto" ? cleanTaskEffort : choice;
  if (!target) return { model: modelId, effort: "" };
  return {
    model: modelId,
    effort: modelEntry
      ? (pickNearestEffort(target, modelEntry.efforts) ?? "")
      : target,
  };
}

/** 生成分段滑块档位序列：首档为自动，后续按模型真实支持强度升序排列。 */
export function buildEffortSliderStops(
  allowedEfforts: SubscriptionEffortLevel[],
): SubscriptionEffortChoice[] {
  if (!allowedEfforts.length) return [];
  return ["auto", ...allowedEfforts];
}

/** 计算当前推理强度在分段滑块中的索引、短文案、禁用态与是否处于最高档。 */
export function resolveEffortSliderState({
  effort,
  allowedEfforts,
  defaultEffort,
}: {
  effort: SubscriptionEffortChoice;
  allowedEfforts: SubscriptionEffortLevel[];
  defaultEffort?: string;
}): {
  stops: SubscriptionEffortChoice[];
  index: number;
  label: string;
  disabled: boolean;
  isPeak: boolean;
} {
  if (!allowedEfforts.length) {
    return {
      stops: [],
      index: 0,
      label: "内置",
      disabled: true,
      isPeak: false,
    };
  }
  const stops = buildEffortSliderStops(allowedEfforts);
  const peakOf = (idx: number) => stops.length > 1 && idx === stops.length - 1;
  if (effort === "auto") {
    return {
      stops,
      index: 0,
      label: EFFORT_SHORT_LABELS.auto,
      disabled: false,
      isPeak: false,
    };
  }
  if (effort === "") {
    const defaultIndex =
      defaultEffort && isEffortLevel(defaultEffort)
        ? stops.indexOf(defaultEffort)
        : -1;
    const resolvedIndex = defaultIndex >= 0 ? defaultIndex : 0;
    return {
      stops,
      index: resolvedIndex,
      label: EFFORT_SHORT_LABELS[""],
      disabled: false,
      isPeak: peakOf(resolvedIndex),
    };
  }
  const matched = stops.indexOf(effort);
  if (matched >= 0) {
    return {
      stops,
      index: matched,
      label: EFFORT_SHORT_LABELS[effort],
      disabled: false,
      isPeak: peakOf(matched),
    };
  }
  return {
    stops,
    index: 0,
    label: EFFORT_SHORT_LABELS.auto,
    disabled: false,
    isPeak: false,
  };
}

/** 生成用于弹窗状态栏与选择器提示的简短配置摘要。 */
export function formatSubscriptionPrefSummary(
  pref?: SubscriptionAccountPref,
): string {
  const modelText = pref?.model
    ? pref.modelLabel || pref.model
    : "官方默认";
  const effortText = SHORT_EFFORT_LABELS[pref?.effort ?? "auto"];
  return `${modelText} · ${effortText}`;
}
