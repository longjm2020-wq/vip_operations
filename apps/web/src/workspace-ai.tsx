import { useAssistantHub } from "./assistant-hub-context";
import { PersonalAssistant } from "./personal-assistant";
import { useUser, type Row } from "./shared";
import { canUsePersonalAssistant } from "../../../packages/contracts/src/personal-assistant";
import type { WorkspaceSchedule } from "../../../packages/contracts/src/personal-workspace";
import "./workspace-ai.css";
import { useWorkspaceHubStage } from "./use-workspace-hub-stage";

export function WorkspaceAI({
  sceneCovered = false,
  available,
  schedule,
  onSchedule,
}: {
  sceneCovered?: boolean;
  available: Row[];
  schedule: WorkspaceSchedule[];
  onSchedule: (event: WorkspaceSchedule) => void;
}) {
  const user = useUser();
  const hub = useAssistantHub();
  const stage = useWorkspaceHubStage();
  if (!canUsePersonalAssistant({ permissions: user.permissions })) return null;
  const backgroundTaskRunning = hub.feed?.items?.some(
    (item) => item.kind === "task" && item.status === "running",
  );
  const state =
    hub.voiceState ||
    (hub.busy || backgroundTaskRunning
      ? "working"
      : hub.conversation?.ready
        ? "idle"
        : "unavailable");
  return (
    <section
      className="workspace-ai"
      data-core-state={state}
      aria-label="小序智能工作区"
    >
      <div className="workspace-ai-start">
        <div
          className="workspace-ai-core-stage"
          ref={stage}
          inert={sceneCovered}
        >
          <div className="workspace-world-camera">
            <div className="workspace-world-plane">
              <div className="workspace-ai-orbit-slot" />
            </div>
          </div>
        </div>
        <PersonalAssistant
          available={available}
          schedule={schedule}
          onSchedule={onSchedule}
        />
      </div>
    </section>
  );
}
