import { visibleAssistantModels } from "../../../../../packages/contracts/src/assistant-model-picker.js";
import type { SmartCreateWorkflowInput } from "../../../../../packages/contracts/src/commerce-talk-workflow.js";
import { canUsePersonalAssistant } from "../../../../../packages/contracts/src/personal-assistant.js";
import { assessChatTaskComplexity } from "../../../../../packages/contracts/src/task-model-routing.js";
import type { Actor } from "../../core.js";
import { trySubscription } from "../../subscription-inference.js";
import { publicAgentCatalog } from "../workspace/agent-models.js";
import { postRelayStationChat } from "../workspace/smart-models.js";
import { isAutoModelRef } from "../workspace/task-model-router.js";

/** Director chat never inherits script/vision defaults or retries on a paid station. */
export async function routeDirectorChat(
  actor: Actor,
  input: SmartCreateWorkflowInput,
  text: string,
  systemPrompt: string,
  userContent: string,
) {
  if (!canUsePersonalAssistant(actor)) return;
  const ref = input.orchestratorModel;
  const messages = [
    { role: "system", content: systemPrompt },
    { role: "user", content: userContent },
  ];
  const response_format = { type: "json_object" };
  const feature = "aigc_commerce_script";
  let modelUsed: string;
  let content: string;
  // Older clients sent relay:station|model from the workflow script catalog.
  if (!ref || isAutoModelRef(ref) || ref.startsWith("relay:")) {
    const { tier } = assessChatTaskComplexity({
      text,
      historyCount: input.messages.length,
      hasAttachments: input.attachmentNames.length > 0,
    });
    const reply = await trySubscription(
      feature,
      { messages, response_format },
      undefined,
      85000,
      { tier },
    );
    if (!reply) return;
    modelUsed = reply.model;
    content = reply.choices[0]!.message.content;
  } else {
    if (!actor.roleCodes?.includes("SUPER_ADMIN")) return;
    const catalog = await publicAgentCatalog({
      showChannel: true,
      includeAiHubMix: false,
    });
    const selected = visibleAssistantModels(catalog).find((m) => m.id === ref);
    const match = /^relay\/([^/]+)\/(.+)$/.exec(ref);
    if (!match || !selected || selected.aiHubMix) return;
    const response = await postRelayStationChat(
      match[1]!,
      {
        model: match[2],
        messages,
        max_tokens: 4000,
        ...(selected.structured ? { response_format } : {}),
      },
      AbortSignal.timeout(85000),
      feature,
    );
    if (!response.ok) return;
    const data = await response.json();
    content = data.choices?.[0]?.message?.content;
    modelUsed = ref;
  }
  if (typeof content !== "string") return;
  let data;
  try {
    data = JSON.parse(content.replace(/^\s*```(?:json)?\s*|\s*```\s*$/gi, ""));
  } catch {
    return;
  }
  if (
    !data ||
    typeof data !== "object" ||
    Array.isArray(data) ||
    ![data.assistantReply, data.title, data.intentSummary].some(
      (value) => typeof value === "string" && value.trim(),
    )
  )
    return;
  return { data: data as Record<string, unknown>, modelUsed };
}
