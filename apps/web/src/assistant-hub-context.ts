import { createContext, useContext, type ReactNode } from "react";
import type { AssistantConversation } from "../../../packages/contracts/src/personal-assistant";
import type { AssistantActivityFeed } from "../../../packages/contracts/src/assistant-activity";
import type { AgentFile } from "../../../packages/contracts/src/assistant-agent";
import type { WorkspaceSchedule } from "../../../packages/contracts/src/personal-workspace";
import type { AssistantVoiceStatus } from "../../../packages/contracts/src/assistant-voice";
import type { useGptVoice, VoiceState } from "./use-gpt-voice";
import type { SkydiveLiveCopilotController } from "./use-skydive-live-copilot";

export type AssistantSection =
  | "chat"
  | "activity"
  | "memory"
  | "voice"
  | "tasks"
  | "artifact"
  | "desktop"
  | "browser"
  | "employees"
  | "goals"
  | "knowledge"
  | "assets"
  | "cli"
  | "plugins"
  | "settings";
export type AssistantToolSection = Exclude<AssistantSection, "chat">;
export type WorkspaceStage = "ambient" | "chat" | AssistantToolSection;
export type WorkspaceStageTransitionEffect = "depth" | "ripple";

export const workspaceMoreTools = [
  { key: "desktop", label: "本机与设备" },
  { key: "tasks", label: "任务与文件" },
  { key: "settings", label: "助理设置" },
] satisfies { key: AssistantToolSection; label: string }[];

export function assistantToolGroup(section: AssistantSection) {
  if (section === "desktop" || section === "plugins" || section === "cli")
    return "device";
  if (section === "voice" || section === "memory") return "settings";
  if (section === "activity") return "tasks";
  return section;
}

export type AssistantHubState = {
  allowed: boolean;
  directorModel: { value: string; picker: (disabled: boolean) => ReactNode };
  conversation?: AssistantConversation;
  busy: boolean;
  voiceState?: Exclude<VoiceState, "idle">;
  gptVoice: Omit<ReturnType<typeof useGptVoice>, "play"> & {
    play: () => void;
    realtime?: boolean;
  };
  voiceStatus?: AssistantVoiceStatus;
  voiceStatusError: string;
  voiceVisible: boolean;
  voiceExecutionLabel?: string;
  voiceCanSwitchToSiteScreen?: boolean;
  switchVoiceToSiteScreen?: () => void;
  voiceCanSwitchToDesktopScreen?: boolean;
  switchVoiceToDesktopScreen?: () => void;
  startVoice: () => void;
  closeVoice: () => void;
  openVoiceSettings: () => void;
  announce?: (text: string) => void;
  compose: (variant?: "floating" | "codex") => ReactNode;
  openPanel: (tab?: "chat" | "activity" | "voice") => void;
  previewArtifact?: (
    file: AgentFile,
    inlineSource?: { kind: "html" | "svg"; code: string },
  ) => void;
  feed?: AssistantActivityFeed;
  feedLoading: boolean;
  feedError: Error | null;
  seen: string[];
  pendingSchedules: WorkspaceSchedule[];
  consumeSchedule: (id: string) => void;
  setDraftSchedule: (value: WorkspaceSchedule[] | null) => void;
  /** 实况副驾全局控制器与看屏问答回执（供工作台首页滚动歌词舞台与设备面板共享）。 */
  skydiveLive?: SkydiveLiveCopilotController;
  skydiveHudAnswer?: { key: string; text: string } | null;
  clearSkydiveHudAnswer?: () => void;
  desktopExecutionMode?: "dry_run" | "guide" | "background" | "drive";
  onChangeDesktopExecutionMode?: (
    mode: "dry_run" | "guide" | "background" | "drive",
  ) => void;
  workbench?: {
    toolsOpen: boolean;
    chatOpen: boolean;
    tool: AssistantToolSection;
    /** 当前整屏沉浸剧场激活的场景（待命 / 对话 / AI 员工（含知识库）/ 浏览器边栏等）。 */
    activeStage: WorkspaceStage;
    /** 每次切换场景递增的序号与转场特效类型（depth：电影景深推拉；ripple：派单光幕涟漪）。 */
    stageTransitionSeq: number;
    stageTransitionEffect: WorkspaceStageTransitionEffect;
    /** 是否有 AI 员工正在运行或排队任务（用于顶栏呼吸光点提示）。 */
    hasRunningEmployees: boolean;
    /** 是否有独立浏览器任务正在运行（用于右侧折叠图标微光提示）。 */
    hasRunningBrowser?: boolean;
    /** 本机订阅代理实时活动状态与可用引擎。 */
    agentActivity?: import("./subscription-router").AgentActivity;
    agentEngines?: import("./subscription-router").SubscriptionEngine[];
    /** 当前账号是否有在线 Windows/Mac 桌面助手设备。 */
    desktopOnline?: boolean;
    /** 直达目标工作台并可选聚焦指定目标。 */
    openGoal?: (goalId?: string) => void;
    /** 当前工作台视图是否支持 AI 对话或下达浏览器操控指令（无对话页不显示右上角浏览器图标）。 */
    showBrowserEdgeToggle?: boolean;
    /**
     * 切换整屏沉浸场景，支持指定景深推拉或光幕涟漪转场。
     * exclusive：显式独占切换（如顶栏切换条），会同时收起浏览器边栏或左侧对话。
     */
    setStage: (
      stage: WorkspaceStage,
      options?: {
        effect?: WorkspaceStageTransitionEffect;
        exclusive?: boolean;
      },
    ) => void;
    setToolsOpen: (open: boolean) => void;
    selectTool: (tool: AssistantToolSection) => void;
    openEmployee: (id?: string) => void;
    openKnowledge: (destination?: "new" | { id: string }) => void;
    openCreativeAssets: (
      section?: "characters" | "voices" | "garments" | "props" | "scenes",
    ) => void;
    /** 携带已选文件一键跳转至新建目标表单，实现产物到新目标的无缝复用。 */
    startGoalWithFiles?: (payload: {
      goal?: string;
      attachments: AgentFile[];
    }) => void;
    /** 由右侧 AI 员工/任务执行群桥接，将目标、补充资料上下文或产物附件注入中栏单一主输入框并聚焦展开。 */
    stageEmployeeInput?: (payload: {
      mode: "auto" | "employee" | "employees" | "group-reply";
      employeeId?: string;
      employeeName?: string;
      replyTo?: { taskId: string; requestId?: string; title: string };
      text?: string;
      attachments?: AgentFile[];
      focus?: boolean;
    }) => void;
    /** 右侧屏内浏览器侧边栏是否展开（可与左侧主屏待命/对话/AI 员工共存）。 */
    browserSidebarOpen: boolean;
    setBrowserSidebarOpen: (open: boolean) => void;
    toggleBrowserSidebar: () => void;
    registerTools: (host: HTMLDivElement | null) => void;
    registerChat: (host: HTMLDivElement | null) => void;
    registerBrowserSidebar: (host: HTMLDivElement | null) => void;
  };
};
export const AssistantHubContext = createContext<AssistantHubState | null>(
  null,
);
export function useAssistantHub() {
  const state = useContext(AssistantHubContext);
  if (!state) throw new Error("Assistant hub provider missing");
  return state;
}
