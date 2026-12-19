import type { AgentCatalog } from "./assistant-agent.js";
import { AUTO_CHAT_MODEL_ID } from "./task-model-routing.js";

export { AUTO_CHAT_MODEL_ID };

/** 判断模型是否属于已移除的 Runware 渠道 */
function isRunwareModel(model: AgentCatalog["models"][number]) {
  return (
    model.id.startsWith("runware/") ||
    model.id.startsWith("runware|") ||
    /\bRunware\b/i.test(model.displayName || "") ||
    /\bRunware\b/i.test(model.name || "")
  );
}

export function visibleAssistantModels(catalog?: AgentCatalog) {
  const nonRunware = (catalog?.models || []).filter(
    (model) => !isRunwareModel(model),
  );
  if (catalog?.pickerConfigured) {
    return nonRunware;
  }
  return nonRunware.filter(
    (model) =>
      model.vision === true ||
      (model.id.startsWith("agentai/") && !!model.chatVerifiedAt),
  );
}

/** 转义正则表达式特殊字符，确保自定义渠道名可安全用于正则边界匹配。 */
function escapeRegExp(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const KNOWN_CHANNEL_PATTERN =
  "(?:AiHubMix|算力中转站|AgentAI|三宝影像工坊|三宝|OpenRouter|Runware|阿里云百炼|百炼)";

/** 剥离模型展示名中的渠道前缀或后缀（如 `· AiHubMix`、`AgentAI ·`），保留模型本体名称。 */
export function stripModelChannelLabel(
  label: string,
  stationName?: string,
): string {
  const trimmed = String(label || "").trim();
  if (!trimmed) return "";
  let cleaned = trimmed;
  const custom = String(stationName || "").trim();
  if (custom) {
    const escaped = escapeRegExp(custom);
    cleaned = cleaned
      .replace(new RegExp(`(?:\\s*[·•|/／]\\s*${escaped})+\\s*$`, "gi"), "")
      .replace(new RegExp(`^\\s*(?:${escaped}\\s*[·•|/／]\\s*)+`, "gi"), "")
      .trim();
  }
  cleaned = cleaned
    .replace(
      new RegExp(`(?:\\s*[·•|/／]\\s*${KNOWN_CHANNEL_PATTERN})+\\s*$`, "gi"),
      "",
    )
    .replace(
      new RegExp(`^\\s*(?:${KNOWN_CHANNEL_PATTERN}\\s*[·•|/／]\\s*)+`, "gi"),
      "",
    )
    .trim();
  return cleaned || trimmed;
}

export function resolveAssistantModelPickerState({
  catalog,
  value,
  showChannel = true,
}: {
  catalog?: AgentCatalog;
  value?: string;
  showChannel?: boolean;
}) {
  const models = visibleAssistantModels(catalog);
  const formatName = (raw?: string) => {
    const text = String(raw || "").trim();
    if (!text) return "";
    return showChannel ? text : stripModelChannelLabel(text);
  };
  const effectiveValue = value || catalog?.defaultModel;
  if (effectiveValue === AUTO_CHAT_MODEL_ID) {
    const primary = models.find((m) => m.vision) || models[0];
    return {
      models,
      selectedId: AUTO_CHAT_MODEL_ID,
      selected: primary,
      title: "个人订阅主通道",
      autoSwitched: false,
      isAutoRouting: true,
      hint: "",
    };
  }
  const preferredId = effectiveValue;
  const explicitAgentAi = preferredId?.startsWith("agentai/");
  const excludedRunware =
    preferredId?.startsWith("runware/") || preferredId?.startsWith("runware|");
  const selected =
    models.find((model) => model.id === preferredId) ||
    (explicitAgentAi ? undefined : models[0]);
  const selectedId = selected?.id;
  const autoSwitched =
    !!preferredId && !!selected && selected.id !== preferredId;
  const selectedLabel = formatName(selected?.displayName || selected?.name);
  const title =
    selectedLabel ||
    (explicitAgentAi
      ? showChannel
        ? "所选 AgentAI 型号不可用"
        : "所选模型不可用"
      : models.length
        ? "默认模型"
        : preferredId
          ? "所选模型不可用"
          : "默认模型");
  const fallbackNotice = catalog?.fallbackNotice
    ? showChannel
      ? catalog.fallbackNotice
      : catalog.fallbackNotice.replace(
          /已自动切换到\s+([^（]+)(（|$)/,
          (_, modelName: string, tail: string) =>
            `已自动切换到 ${stripModelChannelLabel(modelName)}${tail}`,
        )
    : "";
  const hint =
    explicitAgentAi && !selected
      ? showChannel
        ? "所选 AgentAI 型号尚未接通或验证已失效，请验证连接或重新选择；未自动切换线路。"
        : "所选模型尚未接通或验证已失效，请联系管理员核对。"
      : autoSwitched && !excludedRunware
        ? `已自动切换到 ${selectedLabel}（原默认模型未接通）`
        : fallbackNotice;
  return {
    models,
    selectedId,
    selected,
    title,
    autoSwitched,
    isAutoRouting: false,
    hint,
  };
}
