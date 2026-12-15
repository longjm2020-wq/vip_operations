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

export function resolveAssistantModelPickerState({
  catalog,
  value,
}: {
  catalog?: AgentCatalog;
  value?: string;
}) {
  const models = visibleAssistantModels(catalog);
  if (value === AUTO_CHAT_MODEL_ID) {
    const primary = models.find((m) => m.vision) || models[0];
    return {
      models,
      selectedId: AUTO_CHAT_MODEL_ID,
      selected: primary,
      title: "智能性价比",
      autoSwitched: false,
      isAutoRouting: true,
      hint: "",
    };
  }
  const preferredId = value || catalog?.defaultModel;
  const explicitAgentAi = preferredId?.startsWith("agentai/");
  const excludedRunware =
    preferredId?.startsWith("runware/") || preferredId?.startsWith("runware|");
  const selected =
    models.find((model) => model.id === preferredId) ||
    (explicitAgentAi ? undefined : models[0]);
  const selectedId = selected?.id;
  const autoSwitched =
    !!preferredId && !!selected && selected.id !== preferredId;
  const title =
    selected?.displayName ||
    selected?.name ||
    (explicitAgentAi
      ? "所选 AgentAI 型号不可用"
      : models.length
        ? "默认模型"
        : preferredId
          ? "所选模型不可用"
          : "默认模型");
  const hint =
    explicitAgentAi && !selected
      ? "所选 AgentAI 型号尚未接通或验证已失效，请验证连接或重新选择；未自动切换线路。"
      : autoSwitched && !excludedRunware
        ? `已自动切换到 ${selected?.displayName || selected?.name}（原默认模型未接通）`
        : catalog?.fallbackNotice || "";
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
