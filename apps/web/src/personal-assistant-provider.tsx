import { useEmployeeReviewMode } from "./use-employee-review-mode";
import {WorkspaceCli} from "./workspace-cli";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentRef,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { DISMISS_ALL_DROPDOWNS_EVENT } from "./dropdown-dismiss";
import { Bubble, Sender } from "@ant-design/x";
import {
  App,
  Alert,
  Button,
  Checkbox,
  Drawer,
  Dropdown,
  Input,
  Modal,
  Spin,
  Tabs,
  Tooltip,
} from "antd";
import {
  ArrowRightOutlined,
  CalendarOutlined,
  CheckOutlined,
  DeleteOutlined,
  EditOutlined,
  FolderOutlined,
  MessageOutlined,
  PlusOutlined,
  ReloadOutlined,
  SearchOutlined,
  SoundOutlined,
  StopOutlined,
  ThunderboltOutlined,
  EllipsisOutlined,
  AudioOutlined,
  DesktopOutlined,
  DownOutlined,
  GlobalOutlined,
  CloseOutlined,
} from "@ant-design/icons";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate, useLocation } from "react-router-dom";
import { api } from "./api";
import { workOptions, browserRun, openWorkTools } from "./independent-work";
import { prepareChild } from "./child-workspace";
import { FileReview } from "./assistant-work-review";
import { AssistantTaskCard } from "./assistant-task-card";
import { collectTaskEnvironment, planTaskEngineRun } from "./assistant-task-engine";
import {
  isCompoundTaskRequest,
  type TaskRunView,
} from "../../../packages/contracts/src/task-engine";
import { canInterpret, fileProposal, interpretDraft } from "./assistant-work-intent";
import { chatOnly, musicPlayback, planWork, type Plan, type WorkMode } from "./assistant-work-mode";
import { AssistantWorkMenu, WorkSettings, type WorkSettingsView } from "./assistant-work-menu";
import { useUser } from "./shared";
import {
  canUsePersonalAssistant,
  type AssistantConversation,
  type AssistantAction,
  type AssistantMemory,
  type AssistantMemoryEntry,
  type AssistantThreadSummary,
} from "../../../packages/contracts/src/personal-assistant";
import { assistantNavigationTools } from "../../../packages/contracts/src/assistant-voice-commands";
import {
  AssistantAigcHandoffBar,
  hasChatAigcHandoff,
} from "./assistant-aigc-handoff";
import {
  assistantFollowupAnchor,
  canConsiderAssistantFollowup,
  classifyAssistantExecution,
  classifyAssistantFollowup,
  isLocalMediaBatchRequest,
  isNativeDesktopAppCommand,
  shouldOpenSideBrowser,
  shouldSearchAssistantPublicWeb,
} from "../../../packages/contracts/src/assistant-execution";
import { desktopFolderAttachmentFollowup } from "../../../packages/contracts/src/desktop-folder-creation";
import {
  extractActiveAtMention,
  filterMentionCandidates,
  matchLeadingEmployeeMention,
  workbenchDraftTarget,
  type DraftTarget,
  type MentionCandidate,
} from "./assistant-draft-target";
import {
  AssistantHubContext,
  assistantToolGroup,
  workspaceMoreTools,
  type AssistantSection,
  type AssistantToolSection,
  type WorkspaceStage,
  type WorkspaceStageTransitionEffect,
} from "./assistant-hub-context";
import { AssistantMarkdownText } from "./assistant-markdown";
import {
  AssistantLiveTrace,
  AssistantMessageTrace,
  type LiveProgressSnapshot,
} from "./assistant-trace-view";
import { AssistantActivityPanel } from "./assistant-activity-panel";
import type { AssistantActivityFeed } from "../../../packages/contracts/src/assistant-activity";
import type { WorkspaceSchedule } from "../../../packages/contracts/src/personal-workspace";
import { WorkspaceDualSidebar } from "./workspace-dual-rail";
import "./personal-assistant.css";
import { useAssistantVoice } from "./use-assistant-voice";
import { AssistantMemoryPanel } from "./assistant-memory-panel";
import {
  AssistantKnowledgePanel,
  type KnowledgeTarget,
} from "./assistant-knowledge-panel";
import {
  WorkspaceCreativeAssetsStage,
  useWorkspaceCreativeAssets,
  type CreativeHubSection,
} from "./workspace-creative-hub";
import {
  ComposerCreativeTriggers,
  CreativeAssetPickerModal,
  SelectedCreativeAssetChips,
  WorkspaceMediaComposerBar,
  buildCreativeSpecPayloadAndPrompt,
  initialComposerCreativeDraft,
  type ComposerCreativeDraft,
} from "./workspace-media-composer-bar";
import {
  isRetouchPreset, employeeInspectionGoal,
  type EmployeeDirectory,
  type EmployeeCatalog,
} from "../../../packages/contracts/src/assistant-employees";
import {
  AgentComposer,
  AgentMessageResults,
  AgentTasksPanel,
  useAgentAttachmentUpload,
  type AgentOptions,
} from "./assistant-agent-panel";
import {
  AssistantArtifactPreview,
  type ArtifactInlineSource,
} from "./assistant-artifact-preview";
import { extractInlineVisualArtifacts } from "./assistant-artifact-document";
import {
  canRecoverAssistantSend,
  recoverAssistantSend,
} from "./assistant-send-recovery";
import type {
  AgentCatalog,
  AgentFile,
  AgentJob,
} from "../../../packages/contracts/src/assistant-agent";
import { AssistantModelPicker } from "./assistant-model-picker";
import { SubscriptionEngines, useSubscriptionPriority } from "./subscription-engines";
import { AssistantModelPickerConfigPanel } from "./assistant-model-picker-config";
import {
  AUTO_CHAT_MODEL_ID,
  resolveAssistantModelPickerState,
} from "../../../packages/contracts/src/assistant-model-picker";
import {
  XUTI_ASK_ASSISTANT_EVENT,
  type AskXiaoxuPayload,
} from "./assistant-bridge";
import { AssistantCollaborationHistory } from "./assistant-team-panel";
import { AssistantTeamMessage } from "./assistant-team-message";
import {
  AssistantEmployeesPanel,
  EmployeeDirectPresets,
  type EmployeeDraft,
} from "./assistant-employees";
import { AssistantGoals, OperatingInbox, type GoalHandoff } from "./assistant-goals";
import { goalDraft } from "./assistant-goal-draft";
import { parseVoiceCommand } from "../../../packages/contracts/src/assistant-voice-commands.js";
import { assistantPublicText } from "../../../packages/contracts/src/ai-presentation";
import { AssistantBusinessResults } from "./assistant-business-results";
import { AssistantVoiceSettingsPanel } from "./assistant-realtime-panel";
import { useGptVoice } from "./use-gpt-voice";
import { useRealtimeVoice } from "./use-realtime-voice";
import { VoicePresentationPanel } from "./voice-presentation-panel";
import { captureScreenContext } from "./realtime-page-controller";
import type { RealtimeStatus } from "../../../packages/contracts/src/assistant-realtime";
import { useGptSpeech } from "./use-gpt-speech";
import type { AssistantVoiceStatus } from "../../../packages/contracts/src/assistant-voice";
import { AssistantDesktopPanel } from "./assistant-desktop-panel";
import { useSkydiveLiveCopilot } from "./use-skydive-live-copilot";
import {
  AssistantBrowserPanel,
  AssistantBrowserTaskCard,
  isActiveBrowserTask,
} from "./assistant-browser-panel";
import type { BrowserState } from "../../../packages/contracts/src/assistant-browser";
import {
  defaultPluginSettings,
  resolveBrowserSurface,
  type AssistantPluginCenterState,
  type AssistantPluginSettings,
} from "../../../packages/contracts/src/assistant-plugins";
import { AssistantPluginsPanel } from "./assistant-plugins-panel";
import {
  detectBrowserFamily,
  getExtensionInstallOption,
  isBrowserExtensionDetected,
  useBrowserEmbedPreference,
  useBrowserExtension,
} from "./browser-extension-client";
import {
  canPickLocalFolder,
  canUseChromeDevTools,
  desktopClientRequest,
  formatLocalAccelSummary,
  injectPickedLocalFolder,
  isDesktopClient,
  pickDesktopLocalFolder,
  subscribeDesktopCopilotVoiceTrigger,
  subscribeSkydiveHudEvent,
} from "./desktop-client";
import {
  AssistantDesktopTaskCard,
  isActiveDesktopTask,
  isRunningDesktopTask,
} from "./assistant-desktop-task-card";
import {
  connectAndAuthorizeDesktop,
  desktopReceiverProblem,
  macCopyExample,
  desktopSetupMessage,
  readNativeWorkbenchDevice,
} from "./desktop-setup";
import type { DesktopState } from "../../../packages/contracts/src/assistant-desktop";
import { useWorkspaceSceneCover } from "./workspace-scene-presence";
import {
  EMBEDDED_BROWSER_OPEN_EVENT,
  getLatestEmbeddedBrowserState,
  openAssistantWebsite,
  openInEmbeddedBrowser,
  prepareAssistantWebsite,
} from "./assistant-open-website";
import {
  parseEmbeddedBrowserTask,
  runEmbeddedBrowserTask,
} from "./embedded-browser-agent";
import {
  parseChromeDevToolsTask,
  runChromeDevToolsTask,
} from "./chrome-devtools-agent";
import {
  assistantWebsiteUrl,
  extractBrowsingTargetUrl,
  parseAssistantSiteSearch,
  parseAssistantWebCommand,
  parseAssistantWebsiteRequest,
} from "../../../packages/contracts/src/assistant-web-command";
import { useAssistantChatScroll } from "./assistant-chat-scroll";
import {
  SUBSCRIPTION_LIVE_STREAM_EVENT,
  mergeOptimisticUserMessage,
  wakeSubscriptionInference,
  type SubscriptionLiveStreamState,
} from "./subscription-stream";
import {
  archiveAndStartNewThread,
  filterSavedThreads,
  hasExplicitlyClearedThreads,
  loadSavedThreads,
  removeSavedThread,
  saveThreadsToStorage,
  shouldSuppressResidualServerMessages,
  upsertActiveThread,
  type SavedChatThread,
} from "./assistant-chat-threads";
import type { EmployeeTask } from "../../../packages/contracts/src/assistant-employees";
import { defaultTaskGroupName } from "../../../packages/contracts/src/assistant-team";
import { SidebarAssistant } from "./sidebar-assistant";

const desktopSelectionKey = (userId: string) =>
  `xuti-assistant-desktop:${userId}`;
const preferredDesktopKey = (userId: string) =>
  `xuti-assistant-preferred-desktop:${userId}`;
const desktopAutoControlKey = (userId: string) =>
  `xuti-assistant-desktop-auto:${userId}`;
function readDesktopAutoControl(userId: string): boolean {
  try {
    return localStorage.getItem(desktopAutoControlKey(userId)) !== "0";
  } catch {
    return true;
  }
}
const includeMemoryKey = (userId: string) =>
  `xuti-assistant-include-memory:${userId}`;
/** 读取当前账号是否启用个人记忆与长久记忆库，默认开启。 */
function readIncludeMemoryPreference(userId: string): boolean {
  try {
    return localStorage.getItem(includeMemoryKey(userId)) !== "0";
  } catch {
    return true;
  }
}
/** 持久化当前账号的个人记忆库开关偏好。 */
function writeIncludeMemoryPreference(userId: string, enabled: boolean): void {
  try {
    localStorage.setItem(includeMemoryKey(userId), enabled ? "1" : "0");
  } catch {
    /* 忽略存储受限环境 */
  }
}
const currentBrowserPagePrefix = "在小序独立浏览器中操作当前网页：";
const currentLocalPagePrefix = "在小序本地浏览器中操作当前网页：";
const browserPagePrefixes = [currentBrowserPagePrefix, currentLocalPagePrefix];
type DesktopChoice =
  { mode: "site" } | { mode: "browser" } | { mode: "device"; deviceId: string };
const desktopIdPattern = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
function readDesktopSelection(userId: string): DesktopChoice {
  try {
    const stored = localStorage.getItem(desktopSelectionKey(userId));
    if (stored && desktopIdPattern.test(stored))
      return { mode: "device", deviceId: stored };
    const choice = stored ? JSON.parse(stored) : null;
    if (choice?.mode === "browser") return { mode: "browser" };
    if (choice?.mode === "dedicated")
      localStorage.removeItem(desktopSelectionKey(userId));
  } catch {
    /* A missing or invalid stored choice starts in the website. */
  }
  return { mode: "site" };
}
function readAssistantDesktopChoices(userId: string) {
  const choice = readDesktopSelection(userId);
  let preferredDeviceId =
    choice.mode === "device" ? choice.deviceId : undefined;
  try {
    const stored = localStorage.getItem(preferredDesktopKey(userId));
    if (stored && desktopIdPattern.test(stored)) preferredDeviceId = stored;
  } catch {
    /* Keep the existing device choice when storage is unavailable. */
  }
  return { owner: userId, choice, preferredDeviceId };
}

function isCommerceVideoRequest(text: string) {
  return /^(?:小序[，,\s]*)?(?:(?:请|帮我|给我|为我|我想|我要|能帮我)[，,\s]*)*(?:用[^。！？\n]{1,60}?)?(?:帮我|给我)?(?:拍|做|制作|生成|剪|剪辑|出)[^。！？\n]{0,100}(?:口播|带货)[^。！？\n]{0,24}(?:视频|成片|短片)/.test(text.trim());
}

/** 从用户指令中识别显式提到的副驾操控模式，未指定时沿用界面当前所选模式。 */
const AUTO_APPROVE_SAFE_OPS_KEY = "xuti.assistant.autoApproveSafeOps";
function readAutoApproveSafeOps(): boolean {
  try {
    return window.sessionStorage.getItem(AUTO_APPROVE_SAFE_OPS_KEY) === "1";
  } catch {
    return false;
  }
}
function saveAutoApproveSafeOps(enabled: boolean): void {
  try {
    if (enabled) window.sessionStorage.setItem(AUTO_APPROVE_SAFE_OPS_KEY, "1");
    else window.sessionStorage.removeItem(AUTO_APPROVE_SAFE_OPS_KEY);
  } catch {
    /* 忽略无痕模式 sessionStorage 异常 */
  }
}

function resolveDesktopExecutionModeFromText(
  instruction: string,
  fallback: "dry_run" | "guide" | "background" | "drive",
): "dry_run" | "guide" | "background" | "drive" {
  const text = instruction.trim();
  if (/(?:画圈引导|画框引导|只画圈|只引导|指引模式)/u.test(text)) return "guide";
  if (/(?:预演模式|预演|试跑|只高亮不点击)/u.test(text)) return "dry_run";
  if (/(?:后台无鼠标|后台模式|不抢鼠标|无鼠标模式)/u.test(text)) return "background";
  if (/(?:全自动驾驶|全自动模式)/u.test(text)) return "drive";
  return fallback;
}

export function PersonalAssistantProvider({
  children,
}: {
  children: ReactNode;
}) {
  const user = useUser(),
    { message, modal } = App.useApp();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const location = useLocation();
  const inWorkspace = location.pathname === "/my-workspace";
  const [enginesOpen,setEnginesOpen] = useState(false);
  useEffect(()=>{
    if(!inWorkspace) setEnginesOpen(false);
  },[inWorkspace,user.id]);
  const available = assistantNavigationTools({
    permissions: user.permissions,
    roleCodes: user.roleCodes,
  });
  const allowed = canUsePersonalAssistant({ permissions: user.permissions });
  const docked = inWorkspace && allowed;
  const aigcParams = location.pathname === "/aigc" ? new URLSearchParams(location.search) : null;
  const inDirector = aigcParams?.get("view") === "talk-video" &&
    !["commerce", "lip-sync"].includes(aigcParams.get("mode") || "") &&
    user.permissions.includes("product.read");
  const canManageEngines = allowed && (inWorkspace || inDirector);
  const keepSubscriptionOnline =
    allowed && (Boolean(window.xutiDesktop?.subscriptionGlobal) || canManageEngines);
  const priority = useSubscriptionPriority(
    keepSubscriptionOnline ? String(user.id) : "",
  );
  const hasLocalSubscription =
    (priority.mode === "auto" || !!priority.account) &&
    priority.readyCount > 0 &&
    ["已连接", "推理中", "本轮未返回", "本轮转备用"].includes(priority.state);
  const [delegatedSubscription, setDelegatedSubscription] = useState<{
    grantedCount: number;
    onlineCount: number;
    online: boolean;
    engines: ("codex" | "antigravity")[];
    capabilities?: {
      antigravityVision?: boolean;
      antigravitySearch?: boolean;
    };
  }>();
  useEffect(() => {
    if (!allowed || hasLocalSubscription) {
      if (hasLocalSubscription) setDelegatedSubscription(undefined);
      return;
    }
    let cancelled = false;
    const pollStatus = async () => {
      try {
        const res = await api(
          "/my-workspace/assistant/subscriptions/grants/status",
          "GET",
        );
        if (!cancelled) {
          setDelegatedSubscription(
            res.data as {
              grantedCount: number;
              onlineCount: number;
              online: boolean;
              engines: ("codex" | "antigravity")[];
              capabilities?: {
                antigravityVision?: boolean;
                antigravitySearch?: boolean;
              };
            },
          );
        }
      } catch {
        /* 保持上次状态 */
      }
    };
    void pollStatus();
    const timer = window.setInterval(() => void pollStatus(), 30_000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [allowed, user.id, hasLocalSubscription]);
  const [section, setSectionState] = useState<AssistantSection>("chat");
  const [workspaceTool, setWorkspaceTool] =
    useState<AssistantToolSection>("browser");
  const [workspaceChatOpen, setWorkspaceChatOpen] = useState(false);
  const [selectedEmployee, setSelectedEmployee] = useState<string>();
  const [createProjectSignal, setCreateProjectSignal] = useState(0);
  const [knowledgeTarget, setKnowledgeTarget] = useState<KnowledgeTarget>();
  const [activeKnowledgeItem, setActiveKnowledgeItem] =
    useState<string>("overview");
  const consumeKnowledgeCreate = useCallback((key: string) => {
    setKnowledgeTarget((current) =>
      current?.key === key && current.destination === "new" ? { key } : current,
    );
  }, []);
  const [employeeDrafts, setEmployeeDrafts] = useState<
    Record<string, EmployeeDraft>
  >({});
  const [employeeReviewMode, changeEmployeeReviewMode] = useEmployeeReviewMode(user.id);
  const [employeeCarryHistory, setEmployeeCarryHistory] = useState(false);
  const [activeThreadId, setActiveThreadId] = useState<string>(() =>
    crypto.randomUUID(),
  );
  const [savedThreads, setSavedThreads] = useState<SavedChatThread[]>(() =>
    loadSavedThreads(user.id),
  );
  const [threadsExplicitlyCleared, setThreadsExplicitlyCleared] = useState<boolean>(
    () => hasExplicitlyClearedThreads(user.id),
  );
  const [viewingThreadId, setViewingThreadId] = useState<string | null>(null);
  const [optimisticBlankChat, setOptimisticBlankChat] = useState(false);
  const [localEmbeddedMessages, setLocalEmbeddedMessages] = useState<
    AssistantConversation["messages"]
  >([]);
  const [optimisticUserMsg, setOptimisticUserMsg] = useState<
    (AssistantConversation["messages"][number] & { requestId: string }) | null
  >(null);
  const [localSubStream, setLocalSubStream] =
    useState<SubscriptionLiveStreamState | null>(null);
  useEffect(() => {
    const ownerId = String(user.id);
    const handleStream = (event: Event) => {
      const detail = (event as CustomEvent<SubscriptionLiveStreamState>).detail;
      if (!detail || detail.owner !== ownerId) return;
      if (detail.phase === "idle") {
        setLocalSubStream(null);
        return;
      }
      setLocalSubStream(detail);
    };
    window.addEventListener(SUBSCRIPTION_LIVE_STREAM_EVENT, handleStream);
    return () => {
      window.removeEventListener(SUBSCRIPTION_LIVE_STREAM_EVENT, handleStream);
    };
  }, [user.id]);
  const [taskEngineRuns, setTaskEngineRuns] = useState<
    Record<string, TaskRunView>
  >({});
  const [embeddedBrowserRunningNote, setEmbeddedBrowserRunningNote] =
    useState("");
  const [chromePreviewShot, setChromePreviewShot] = useState<{
    dataUrl: string;
    caption: string;
    url?: string;
  } | null>(null);
  const chromeSessionUsedRef = useRef(false);
  const backgroundRun = useRef<ReturnType<typeof browserRun> | null>(null);
  const [webPaused, setWebPaused] = useState(false);
  const [workMode, setWorkMode] = useState<WorkMode>("smart");
  const [handoff, setHandoff] = useState<GoalHandoff>();
  const [inboxGoal, setInboxGoal] = useState<string>();
  const [workSettings, setWorkSettings] = useState<WorkSettingsView | null>(null);
  useEffect(() => {
    const stop = () => { backgroundRun.current?.cancel(); backgroundRun.current = null; };
    window.addEventListener("pagehide", stop);
    return () => { window.removeEventListener("pagehide", stop); stop(); };
  }, [user.id]);
  const [threadSearchOpen, setThreadSearchOpen] = useState(false);
  const [threadSearch, setThreadSearch] = useState("");
  const draftOwner = useRef(user.id);
  useEffect(() => {
    if (draftOwner.current === user.id) return;
    draftOwner.current = user.id;
    setSelectedEmployee(undefined);
    setKnowledgeTarget(undefined);
    setActiveKnowledgeItem("overview");
    setEmployeeDrafts({});
    setEmployeeCarryHistory(false);
    setWorkspaceToolsOpen(false);
    setWorkspaceChatOpen(false);
    setBrowserSidebarOpen(false);
    setDesktopAutoControl(readDesktopAutoControl(user.id));
    setWorkMode("smart");
    setWorkSettings(null);
    setHandoff(undefined);
    setInboxGoal(undefined);
    setWebPaused(false);
    setIncludeMemoryState(readIncludeMemoryPreference(user.id));
    setActiveThreadId(crypto.randomUUID());
    setSavedThreads(loadSavedThreads(user.id));
    setThreadsExplicitlyCleared(hasExplicitlyClearedThreads(user.id));
    setViewingThreadId(null);
    setSwitchingThreadId(null);
    setOptimisticBlankChat(false);
    setOptimisticUserMsg(null);
    setLocalSubStream(null);
    setLocalEmbeddedMessages([]);
    setEmbeddedBrowserRunningNote("");
    setThreadSearch("");
    setThreadSearchOpen(false);
  }, [user.id]);
  // 进入或刷新「我的工作台」时右侧工具栏与浏览器侧边栏默认保持折叠收起状态。
  const [workspaceToolsOpen, setWorkspaceToolsOpen] = useState(false);
  const [browserSidebarOpen, setBrowserSidebarOpen] = useState(false);
  const [desktopAutoControl, setDesktopAutoControl] = useState<boolean>(() =>
    readDesktopAutoControl(user.id),
  );
  const toggleDesktopAutoControl = useCallback(() => {
    setDesktopAutoControl((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(desktopAutoControlKey(user.id), next ? "1" : "0");
      } catch {
        /* 忽略存储受限环境 */
      }
      return next;
    });
  }, [user.id]);
  useEffect(() => {
    const onOpenEmbedded = () => {
      setArtifactPreview(undefined);
      setBrowserSidebarOpen(true);
    };
    window.addEventListener(EMBEDDED_BROWSER_OPEN_EVENT, onOpenEmbedded);
    return () =>
      window.removeEventListener(EMBEDDED_BROWSER_OPEN_EVENT, onOpenEmbedded);
  }, []);
  const [creativeAssetSection, setCreativeAssetSection] =
    useState<CreativeHubSection>("characters");
  const [creativeDraft, setCreativeDraft] = useState<ComposerCreativeDraft>(
    () => initialComposerCreativeDraft("video"),
  );
  const [assetPickerOpen, setAssetPickerOpen] = useState(false);
  const [stageTransitionSeq, setStageTransitionSeq] = useState(0);
  const [stageTransitionEffect, setStageTransitionEffect] =
    useState<WorkspaceStageTransitionEffect>("depth");
  const [workspaceToolsHost, setWorkspaceToolsHost] =
    useState<HTMLDivElement | null>(null);
  const [workspaceChatHost, setWorkspaceChatHost] =
    useState<HTMLDivElement | null>(null);
  const [workspaceBrowserHost, setWorkspaceBrowserHost] =
    useState<HTMLDivElement | null>(null);
  const toggleBrowserSidebar = useCallback(() => {
    setBrowserSidebarOpen((prev) => !prev);
  }, []);
  const activeStage: WorkspaceStage = !docked
    ? "ambient"
    : workspaceToolsOpen
      ? workspaceTool === "employees" && selectedEmployee === "knowledge"
        ? "knowledge"
        : workspaceTool
      : workspaceChatOpen
        ? "chat"
        : "ambient";
  const activeStageRef = useRef<WorkspaceStage>(activeStage);
  activeStageRef.current = activeStage;
  const setStage = useCallback(
    (
      next: WorkspaceStage,
      options?: {
        effect?: WorkspaceStageTransitionEffect;
        exclusive?: boolean;
      },
    ) => {
      // 浏览器在工作台默认折叠，仅在用户点击右侧图标或被任务/指令主动调用时展开。
      if (next === "browser") {
        setArtifactPreview(undefined);
        setBrowserSidebarOpen(true);
        return;
      }
      // 公司知识库与 AI 员工共用舞台组件：切「知识库」定位至知识库，切「AI 员工」则从知识库回到员工视图。
      const normalizedNext: WorkspaceStage =
        next === "knowledge" ? "employees" : next;
      if (next === "knowledge") {
        setSelectedEmployee("knowledge");
      } else if (next === "employees") {
        setSelectedEmployee((prev) => (prev === "knowledge" ? undefined : prev));
      }
      const effect = options?.effect ?? "depth";
      const current = activeStageRef.current;
      // 使用真实境域（区分 employees 与 knowledge）判断是否发生跨屏切换，
      // 避免在知识库内切换笔记时误触发整屏沉降残影或重播切屏动效。
      const stageChanged = next !== current;
      // 在 React 提交新场景前同步广播，供舞台容器为即将被替换的工具屏制作“沉入屏幕”的残影。
      if (stageChanged && typeof window !== "undefined")
        window.dispatchEvent(
          new CustomEvent("xuti-stage-before-change", {
            detail: { from: current, to: next },
          }),
        );
      if (stageChanged || effect === "ripple") {
        setStageTransitionEffect(effect);
        setStageTransitionSeq((seq) => seq + 1);
      }
      if (normalizedNext === "ambient") {
        setWorkspaceChatOpen(false);
        setWorkspaceToolsOpen(false);
        setOpen(false);
        return;
      }
      if (normalizedNext === "chat") {
        setSectionState("chat");
        setWorkspaceToolsOpen(false);
        setWorkspaceChatOpen(true);
        return;
      }
      setSectionState(normalizedNext);
      setWorkspaceChatOpen(false);
      setWorkspaceTool(normalizedNext);
      setWorkspaceToolsOpen(true);
    },
    [],
  );
  const setToolsOpen = useCallback((value: boolean) => {
    setStageTransitionEffect("depth");
    setStageTransitionSeq((seq) => seq + 1);
    setWorkspaceToolsOpen(value);
    if (value) setWorkspaceChatOpen(false);
  }, []);
  const setSection = useCallback(
    (next: AssistantSection) => {
      setSectionState(next);
      if (!docked) return;
      setStage(next, { effect: "depth" });
    },
    [docked, setStage],
  );
  const panelSection = docked ? workspaceTool : section;
  const [pendingSchedules, setPendingSchedules] = useState<WorkspaceSchedule[]>(
    [],
  );
  const [draftSchedule, setDraftSchedule] = useState<
    WorkspaceSchedule[] | null
  >(null);
  const schedule = draftSchedule || [];
  const [seen, setSeen] = useState<string[]>(() => {
    try {
      const saved = JSON.parse(
        localStorage.getItem("xuti-assistant-seen:" + user.id) || "[]",
      );
      return Array.isArray(saved)
        ? saved.filter((key) => typeof key === "string").slice(-300)
        : [];
    } catch {
      return [];
    }
  });
  const activity = useQuery({
    queryKey: ["assistant-activity", user.id],
    queryFn: async () =>
      (await api("/my-workspace/activity")).data as AssistantActivityFeed,
    refetchInterval: 30000,
    staleTime: 15000,
  });
  const markSeen = (keys: string[]) =>
    setSeen((previous) => {
      const next = [...new Set([...previous, ...keys])].slice(-300);
      try {
        localStorage.setItem(
          "xuti-assistant-seen:" + user.id,
          JSON.stringify(next),
        );
      } catch {
        /* Read marks remain available for this session. */
      }
      return next;
    });
  const onSchedule = (event: WorkspaceSchedule) => {
    setPendingSchedules((previous) =>
      previous.some((item) => item.id === event.id)
        ? previous
        : [...previous, event],
    );
    // Continue in the workspace schedule panel without stacking two drawers.
    playbackAllowed.current = false;
    setOpen(false);
    setWorkspaceChatOpen(false);
    voice.stop();
    speech.stop();
    navigate("/my-workspace");
  };
  const [open, setOpen] = useState(false),
    [text, setText] = useState("");
  const [draftOverride, setDraftOverride] = useState<DraftTarget>();
  const [composerFocused, setComposerFocused] = useState(false);
  const [targetMenuOpen, setTargetMenuOpen] = useState(false);
  const [mentionIndex, setMentionIndex] = useState(0);
  const [mentionDismissedFor, setMentionDismissedFor] = useState("");
  const autoEmployeeSynced = useRef(false);
  const blurTimer = useRef<number | undefined>(undefined);
  const stagedPagePrefix = useRef<string | undefined>(undefined);
  useEffect(() => {
    setDraftOverride(undefined);
    autoEmployeeSynced.current = false;
    setWorkMode("smart");
    setWorkSettings(null);
    stagedPagePrefix.current = undefined;
  }, [user.id, docked]);
  const chatSender = useRef<ComponentRef<typeof Sender>>(null);
  const workspaceSender = useRef<ComponentRef<typeof Sender>>(null);
  const composeRootRef = useRef<HTMLDivElement>(null);
  const focusWorkspaceSender = useCallback(() => {
    window.clearTimeout(blurTimer.current);
    setComposerFocused(true);
    window.setTimeout(() => {
      workspaceSender.current?.focus({ cursor: "end" });
      chatSender.current?.focus({ cursor: "end" });
    }, 0);
  }, []);
  /** 展开态下点击输入框及下拉菜单之外的任意空白处时，立即自动收起回 44px 单行胶囊。 */
  useEffect(() => {
    if (!composerFocused) return;
    const handleOutsidePointerDown = (event: PointerEvent) => {
      const target = event.target as HTMLElement | null;
      if (!target) return;
      // 多个场景同时挂载各自的 .assistant-compose 实例，直接按最近祖先判断，避免单一 ref 被隐藏实例覆盖。
      if (target.closest(".assistant-compose")) return;
      if (
        target.closest(
          ".ant-dropdown, .ant-select-dropdown, .ant-popover, .ant-modal-root, .ant-tooltip",
        )
      ) {
        return;
      }
      window.clearTimeout(blurTimer.current);
      setTargetMenuOpen(false);
      setComposerFocused(false);
      if (
        document.activeElement instanceof HTMLElement &&
        document.activeElement.closest(".assistant-compose")
      ) {
        document.activeElement.blur();
      }
    };
    document.addEventListener("pointerdown", handleOutsidePointerDown, true);
    return () =>
      document.removeEventListener(
        "pointerdown",
        handleOutsidePointerDown,
        true,
      );
  }, [docked, composerFocused]);
  const employeeDirectory = useQuery({
    queryKey: ["assistant-employees", user.id],
    queryFn: async () =>
      (await api("/my-workspace/assistant/employees")).data as EmployeeDirectory,
    enabled: docked && allowed,
    staleTime: 15000,
  });
  const activeWorkspaceEmployees = (
    employeeDirectory.data?.employees || []
  ).filter((emp) => !emp.archived);
  const hasRunningEmployees = activeWorkspaceEmployees.some(
    (emp) => Boolean(emp.activeTasks) || Boolean(emp.queuedTasks),
  );
  /** 右侧展开 AI 员工或任务执行群时，自动联动中栏唯一主输入框目标至当前员工/执行群；离开后自动恢复自动识别。 */
  useEffect(() => {
    if (!docked) return;
    if (workspaceToolsOpen && workspaceTool === "employees") {
      if (
        selectedEmployee &&
        selectedEmployee !== "new" &&
        selectedEmployee !== "all" &&
        selectedEmployee !== "knowledge" &&
        !selectedEmployee.startsWith("group:")
      ) {
        const matched = activeWorkspaceEmployees.find(
          (emp) => emp.id === selectedEmployee,
        );
        if (matched) {
          autoEmployeeSynced.current = true;
          setDraftOverride((current) =>
            current?.mode === "employee" &&
            current.employeeId === matched.id &&
            current.employeeName === matched.name
              ? current
              : {
                  mode: "employee",
                  employeeId: matched.id,
                  employeeName: matched.name,
                },
          );
          return;
        }
      }
      if (!selectedEmployee) {
        autoEmployeeSynced.current = true;
        setDraftOverride((current) =>
          current?.mode === "employees" ? current : { mode: "employees" },
        );
        return;
      }
      if (selectedEmployee.startsWith("group:")) {
        const roomTaskId = selectedEmployee.slice("group:".length);
        autoEmployeeSynced.current = true;
        setDraftOverride((current) =>
          current?.mode === "group-reply" && current.taskId === roomTaskId
            ? current
            : { mode: "employees" },
        );
        return;
      }
    } else if (autoEmployeeSynced.current) {
      autoEmployeeSynced.current = false;
      setDraftOverride((current) =>
        current &&
        (current.mode === "employee" ||
          current.mode === "employees" ||
          current.mode === "group-reply")
          ? undefined
          : current,
      );
    }
  }, [
    docked,
    workspaceToolsOpen,
    workspaceTool,
    selectedEmployee,
    employeeDirectory.data,
  ]);
  const [artifactPreview, setArtifactPreview] = useState<{
    owner: string;
    file: AgentFile;
    inlineSource?: ArtifactInlineSource;
    returnTo:
      | { tool: Exclude<AssistantToolSection, "artifact">; open: boolean }
      | { section: Exclude<AssistantSection, "artifact"> };
  }>();
  const openArtifactPreview = useCallback(
    (file: AgentFile, inlineSource?: ArtifactInlineSource) => {
      setArtifactPreview((previous) => {
        if (
          previous &&
          previous.owner === user.id &&
          (docked || panelSection === "artifact")
        )
          return { ...previous, file, inlineSource };
        return {
          owner: user.id,
          file,
          inlineSource,
          returnTo: docked
            ? {
                tool: workspaceTool === "artifact" ? "tasks" : workspaceTool,
                open: workspaceToolsOpen,
              }
            : { section: section === "artifact" ? "chat" : section },
        };
      });
      if (docked) {
        // 在工作台直接展开右侧分栏预览，不切走当前对话
        setBrowserSidebarOpen(true);
      } else {
        setSectionState("artifact");
        setOpen(true);
      }
    },
    [
      docked,
      panelSection,
      section,
      user.id,
      workspaceTool,
      workspaceToolsOpen,
    ],
  );
  const closeArtifactPreview = () => {
    const returnTo = artifactPreview?.returnTo;
    setArtifactPreview(undefined);
    if (docked) {
      setBrowserSidebarOpen(false);
    } else if (!docked) {
      setSectionState(
        returnTo && "section" in returnTo ? returnTo.section : "chat",
      );
    }
  };
  const previousWorkspace = useRef(inWorkspace);
  useEffect(() => {
    if (previousWorkspace.current && !inWorkspace) {
      setOpen(false);
      setWorkspaceToolsOpen(false);
    }
    previousWorkspace.current = inWorkspace;
  }, [inWorkspace]);
  const chatVisible = docked ? workspaceChatOpen : open && section === "chat";
  const sceneCovered = docked ? workspaceChatOpen : open;
  const toolsVisible = docked ? workspaceToolsOpen : open;
  useWorkspaceSceneCover(sceneCovered);
  const [includeContext, setIncludeContext] = useState(false),
    [sending, setSending] = useState(false);
  const [checkingSend, setCheckingSend] = useState(false);
  const activeSend = useRef<string | null>(null);
  const [error, setError] = useState("");
  const [agent, setAgent] = useState<AgentOptions>({
    attachments: [],
  });
  const attachmentUploads = useAgentAttachmentUpload(agent, setAgent);
  const { uploading } = attachmentUploads;
  const [chatModel, setChatModel] = useState<string>(AUTO_CHAT_MODEL_ID);
  const [pickerConfigOpen, setPickerConfigOpen] = useState(false);
  const isSuperAdmin = Boolean(user.roleCodes?.includes("SUPER_ADMIN"));
  const canConfigureModelPicker =
    isSuperAdmin && user.permissions.includes("analytics.manage");
  const modelCatalog = useQuery({
    queryKey: ["assistant-capabilities", user.id],
    enabled: allowed,
    queryFn: async () =>
      (await api("/my-workspace/assistant/capabilities")).data as AgentCatalog,
    staleTime: 30000,
  });
  const [desktopSelection, setDesktopSelection] = useState(() =>
    readAssistantDesktopChoices(user.id),
  );
  const { choice: desktopChoice, preferredDeviceId } =
    desktopSelection.owner === user.id
      ? desktopSelection
      : readAssistantDesktopChoices(user.id);
  const browserMode = !docked && desktopChoice.mode === "browser";
  const desktopMode = !docked && desktopChoice.mode === "device";
  const externalMode = desktopMode || browserMode;
  const nativeDesktop = isDesktopClient();
  const localClient = useQuery({
    queryKey: ["assistant-desktop-local", user.id],
    enabled: allowed && nativeDesktop,
    queryFn: ({ signal }) => desktopClientRequest("status", undefined, signal),
    refetchOnWindowFocus: "always",
    refetchInterval: toolsVisible && panelSection === "desktop" ? 10000 : false,
    retry: false,
  });
  const [desktopConnecting, setDesktopConnecting] = useState(false);
  const [desktopExecutionMode, setDesktopExecutionMode] = useState<
    "dry_run" | "guide" | "background" | "drive"
  >(() => {
    try {
      const saved = window.localStorage.getItem("xuti:desktop-execution-mode");
      if (
        saved === "dry_run" ||
        saved === "guide" ||
        saved === "background" ||
        saved === "drive"
      ) {
        return saved;
      }
    } catch {
      /* 隐私模式忽略本地存储异常 */
    }
    return "drive";
  });
  const changeDesktopExecutionMode = useCallback(
    (next: "dry_run" | "guide" | "background" | "drive") => {
      setDesktopExecutionMode(next);
      try {
        window.localStorage.setItem("xuti:desktop-execution-mode", next);
      } catch {
        /* 隐私模式忽略 */
      }
    },
    [],
  );
  const [checkingVoiceTarget, setCheckingVoiceTarget] = useState(false);
  const voiceStartAttempt = useRef(0);
  const voiceStartPending = useRef(false);
  const [desktopSetupNote, setDesktopSetupNote] = useState("");
  const desktopSetupRunning = useRef(false);
  const desktopSetupLifecycle = useRef({ mounted: true, epoch: 0 });
  const currentOwner = useRef(user.id);
  currentOwner.current = user.id;
  useEffect(() => {
    desktopSetupLifecycle.current.mounted = true;
    return () => {
      desktopSetupLifecycle.current.mounted = false;
      desktopSetupLifecycle.current.epoch++;
    };
  }, []);
  const rememberDesktopChoice = (choice: DesktopChoice) => {
    if (docked && choice.mode !== "device") return;
    setDraftOverride((current) =>
      docked && choice.mode === "device" &&
      current?.mode === "desktop" && !current.deviceId
        ? { mode: "desktop", deviceId: choice.deviceId }
        : undefined,
    );
    setDesktopSelection({
      owner: user.id,
      choice: docked ? desktopChoice : choice,
      preferredDeviceId:
        choice.mode === "device" ? choice.deviceId : preferredDeviceId,
    });
    try {
      if (choice.mode === "device")
        localStorage.setItem(preferredDesktopKey(user.id), choice.deviceId);
      if (docked) return;
      if (choice.mode === "site")
        localStorage.removeItem(desktopSelectionKey(user.id));
      else
        localStorage.setItem(
          desktopSelectionKey(user.id),
          choice.mode === "device" ? choice.deviceId : JSON.stringify(choice),
        );
    } catch {
      /* The choice remains available for this page. */
    }
  };
  const rememberDesktop = (id?: string) =>
    rememberDesktopChoice(
      id ? { mode: "device", deviceId: id } : { mode: "site" },
    );
  useEffect(() => {
    const next = resolveAssistantModelPickerState({
      catalog: modelCatalog.data,
      value: chatModel,
      showChannel: isSuperAdmin,
    });
    if (next.autoSwitched && next.selectedId && next.selectedId !== chatModel)
      setChatModel(next.selectedId);
  }, [modelCatalog.data, chatModel, isSuperAdmin]);
  useEffect(() => {
    const onAskFromPage = (rawEvent: Event) => {
      if (!allowed) return;
      const detail = (rawEvent as CustomEvent<AskXiaoxuPayload>).detail;
      if (!detail?.prompt) return;
      if (docked) {
        setWorkspaceToolsOpen(false);
        setWorkspaceChatOpen(true);
      } else {
        setOpen(true);
        setSectionState("chat");
      }
      setText(detail.prompt);
    };
    window.addEventListener(XUTI_ASK_ASSISTANT_EVENT, onAskFromPage);
    return () =>
      window.removeEventListener(XUTI_ASK_ASSISTANT_EVENT, onAskFromPage);
  }, [allowed, docked]);
  const desktop = useQuery({
    queryKey: ["assistant-desktop", user.id],
    enabled: allowed,
    queryFn: async () =>
      (await api("/my-workspace/assistant/desktop")).data as DesktopState,
    refetchInterval: (query) =>
      query.state.data?.tasks.some(isRunningDesktopTask)
        ? 1200
        : (toolsVisible && panelSection === "desktop") || desktopMode || query.state.data?.tasks.some(isActiveDesktopTask)
          ? 4000
          : false,
    // Native execution moves focus away from this WebView; task progress must continue.
    refetchIntervalInBackground: true,
    refetchOnWindowFocus: "always",
    refetchOnReconnect: "always",
  });
  const localDesktopId = localClient.data?.connected
    ? localClient.data.deviceId
    : undefined;
  const childHost = useRef({ id: localDesktopId, enabled: desktopAutoControl, mode: workMode, epoch: 0 });
  if (childHost.current.id !== localDesktopId || childHost.current.enabled !== desktopAutoControl || childHost.current.mode !== workMode)
    childHost.current = { id: localDesktopId, enabled: desktopAutoControl, mode: workMode, epoch: childHost.current.epoch + 1 };
  const localDevice = desktop.data?.devices.find(
    (device) => device.id === localDesktopId,
  );
  const onlineAuthorizedDevices = (desktop.data?.devices || []).filter(
    (device) => device.online && device.crossWindowAuthorized,
  );
  const implicitLocalId =
    localClient.data?.authorized && localDevice?.crossWindowAuthorized
      ? localDesktopId
      : onlineAuthorizedDevices.length === 1 &&
          !/^AI(?:子会话|虚拟机) · /u.test(onlineAuthorizedDevices[0].name)
        ? onlineAuthorizedDevices[0].id
        : undefined;
  const desktopTargetId = docked
    ? (preferredDeviceId ?? implicitLocalId)
    : desktopChoice.mode === "device"
      ? desktopChoice.deviceId
      : undefined;
  const effectiveAutoDesktopTargetId =
    docked && (!desktopAutoControl || workMode==="independent") ? undefined : desktopTargetId;
  const nativePreference = useRef(effectiveAutoDesktopTargetId);
  nativePreference.current =
    docked && nativeDesktop ? effectiveAutoDesktopTargetId : undefined;
  const isNativeAppRequest = (value: string) =>
    docked &&
    nativeDesktop &&
    desktopAutoControl &&
    isNativeDesktopAppCommand(value);
  const verifiedNativeDevice = async (selected?: string) => {
    if (!selected || selected !== nativePreference.current) return undefined;
    const verified = await readNativeWorkbenchDevice(selected);
    return selected === nativePreference.current ? verified : undefined;
  };
  const revealBrowserAfter = useRef<Set<string> | null>(null);
  const [browserSelection, setBrowserSelection] = useState<{
    id?: string;
    cloud?: true;
  }>({});
  const setSelectedBrowserTaskId = useCallback(
    (id?: string) => setBrowserSelection({ id }),
    [],
  );
  const [browserExpanded, setBrowserExpanded] = useState(false);
  const [browserStarting, setBrowserStarting] = useState(false);
  const browser = useQuery({
    queryKey: ["assistant-browser", user.id],
    enabled: false,
    queryFn: async ({ signal }) => {
      const state = (
        await api(
          "/my-workspace/assistant/browser",
          "GET",
          undefined,
          undefined,
          { signal },
        )
      ).data as BrowserState;
      if (
        !state ||
        !Array.isArray(state.tasks) ||
        typeof state.ready !== "boolean"
      )
        throw new Error("暂时无法核对独立浏览器，请刷新后重试。");
      return state;
    },
  });
  useEffect(() => {
    if ((!browserMode && !docked) || !browser.data || !revealBrowserAfter.current)
      return;
    const created = browser.data.tasks.find(
      (task) => !revealBrowserAfter.current!.has(task.id),
    );
    if (!created) return;
    revealBrowserAfter.current = new Set(
      browser.data.tasks.map((task) => task.id),
    );
    setSelectedBrowserTaskId(created.id);
    setSection("browser");
    setOpen(true);
  }, [browser.data, browserMode, docked]);
  const activeBrowserTask = browser.data?.tasks.find(
    (task) => isActiveBrowserTask(task) && task.mode !== "BROWSE",
  );
  const browserProblem = !browserMode
    ? ""
    : browser.isPending
      ? "正在核对小序独立浏览器…"
      : browser.error
        ? "暂时无法核对独立浏览器，请刷新后重试；未切换执行位置。"
        : !browser.data?.ready
          ? browser.data?.note ||
            "小序独立浏览器尚未就绪；不会改到我的电脑或网站内执行。"
          : "";
  const desktopTarget = desktop.data?.devices.find(
    (device) => device.id === desktopTargetId,
  );
  const activeDesktopTask = desktop.data?.tasks.find(
    (task) =>
      (docked || task.deviceId === desktopTargetId) &&
      isRunningDesktopTask(task),
  );
  // A remembered ID is only routed after the current account's server list confirms ownership.
  const desktopDeviceId = desktopTarget?.id;
  const desktopProblem = !desktopMode
    ? ""
    : desktop.isPending
      ? "正在核对已记住的电脑…"
      : desktop.error
        ? "暂时无法核对电脑连接，请刷新后重试。"
        : !desktopTarget
          ? "上次选择的电脑连接已失效，请重新连接或主动返回网站对话。"
          : desktopReceiverProblem(desktopTarget, localClient.data);
  const jobs = useQuery({
    queryKey: ["assistant-jobs", user.id],
    enabled: allowed,
    queryFn: async () =>
      (await api("/my-workspace/assistant/jobs")).data as AgentJob[],
    refetchInterval: (query) =>
      query.state.data?.some(
        (j) => j.status === "QUEUED" || j.status === "RUNNING",
      )
        ? 3000
        : 30000,
  });
  const [includeMemory, setIncludeMemoryState] = useState<boolean>(() =>
    readIncludeMemoryPreference(user.id),
  );
  const setIncludeMemory = useCallback(
    (enabled: boolean) => {
      setIncludeMemoryState(enabled);
      writeIncludeMemoryPreference(user.id, enabled);
    },
    [user.id],
  );
  const [switchingThreadId, setSwitchingThreadId] = useState<string | null>(
    null,
  );
  const [voiceReply, setVoiceReply] = useState(false),
    [voiceReminders, setVoiceReminders] = useState(false);
  const [executing, setExecuting] = useState<string | null>(null);
  const [memorySuggestion, setMemorySuggestion] =
    useState<AssistantMemoryEntry | null>(null);
  const pendingHudVoiceTaskRef = useRef<string>("");
  const desktopRefetchRef = useRef<() => Promise<unknown>>(async () => undefined);
  const handleVoiceTranscript = useCallback(
    (nextText: string) => {
      const targetTaskId = pendingHudVoiceTaskRef.current;
      if (targetTaskId) {
        const cleaned = nextText.trim();
        if (!cleaned) return;
        pendingHudVoiceTaskRef.current = "";
        void api(
          `/my-workspace/assistant/desktop/tasks/${targetTaskId}/control`,
          "POST",
          { action: "steer", note: cleaned, source: "voice" },
        )
          .then(() => {
            message.success(`已实时语音纠偏：${cleaned.slice(0, 24)}`);
            return desktopRefetchRef.current();
          })
          .catch((err: Error) => {
            message.error(`语音纠偏失败：${err.message}`);
          });
        return;
      }
      setText(nextText);
    },
    [message],
  );
  const voice = useAssistantVoice(handleVoiceTranscript);
  useEffect(() => {
    voice.stopListening();
  }, [location.pathname, voice.stopListening]);
  const speech = useGptSpeech();
  const [voiceVisible, setVoiceVisible] = useState(false);
  const voiceStatus = useQuery({
    queryKey: ["assistant-voice", user.id],
    enabled: allowed,
    queryFn: async () =>
      (await api("/my-workspace/assistant/voice")).data as AssistantVoiceStatus,
    staleTime: 30000,
  });
  const playbackAllowed = useRef(false);
  const realtimeStatus = useQuery({
    queryKey: ["assistant-realtime", user.id],
    enabled: allowed,
    queryFn: async () =>
      (await api("/my-workspace/assistant/realtime")).data as RealtimeStatus,
    staleTime: 30000,
  });
  playbackAllowed.current = chatVisible && voiceReply;
  const memory = useQuery({
    queryKey: ["assistant-memory", user.id],
    enabled: allowed && (panelSection === "memory" || includeMemory),
    queryFn: async () =>
      (await api("/my-workspace/assistant/memory")).data as AssistantMemory,
    staleTime: 15000,
  });
  const [pluginsSaving, setPluginsSaving] = useState(false);
  const pluginsQuery = useQuery({
    queryKey: ["assistant-plugins", user.id],
    enabled: allowed,
    queryFn: async () =>
      (await api("/my-workspace/assistant/plugins"))
        .data as AssistantPluginCenterState,
    staleTime: 30000,
  });
  const activePluginSettings =
    pluginsQuery.data?.settings ?? defaultPluginSettings();
  const savePlugins = async (next: AssistantPluginSettings) => {
    setPluginsSaving(true);
    try {
      const updated = (
        await api("/my-workspace/assistant/plugins", "POST", next)
      ).data as AssistantPluginCenterState;
      queryClient.setQueryData(["assistant-plugins", user.id], updated);
      message.success("插件配置已保存");
    } finally {
      setPluginsSaving(false);
    }
  };
  const saveMemory = async (entries: AssistantMemoryEntry[]) => {
    if (!memory.data) throw Error("请先刷新个人记忆");
    await api("/my-workspace/assistant/memory", "POST", {
      version: memory.data.version,
      entries,
    });
    await memory.refetch();
    message.success("个人记忆已保存");
  };
  const bottom = useRef<HTMLDivElement>(null);
  const q = useQuery({
    queryKey: ["personal-assistant", user.id],
    queryFn: () => api("/my-workspace/assistant"),
    enabled: allowed,
    staleTime: 15000,
    refetchInterval: (query) =>
      sending ||
      query.state.data?.data?.state === "PENDING" ||
      query.state.data?.data?.messages?.some(
        (item: { actions?: AssistantAction[] }) =>
          item.actions?.some((action) => action.status === "SUBMITTING"),
      )
        ? 3000
        : false,
  });
  const data = q.data?.data as AssistantConversation | undefined;
  const anchorRequest = assistantFollowupAnchor(data?.messages || [], undefined, true)?.requestId;
  const draftStart = useRef<{ owner: string; anchor?: string } | undefined>(
    undefined,
  );
  useEffect(() => {
    if (!docked || !text.trim() || draftStart.current?.owner !== user.id)
      draftStart.current = undefined;
    if (docked && text.trim() && !draftStart.current && data)
      draftStart.current = { owner: user.id, anchor: anchorRequest };
  }, [docked, text, data, anchorRequest, user.id]);
  const pickerState = resolveAssistantModelPickerState({
    catalog: modelCatalog.data,
    value: chatModel,
    showChannel: isSuperAdmin,
  });
  const subscriptionReady =
    ((priority.mode === "auto" || !!priority.account) &&
      priority.readyCount > 0 &&
      chatModel === AUTO_CHAT_MODEL_ID &&
      ["已连接", "推理中", "本轮未返回", "本轮转备用"].includes(priority.state)) ||
    Boolean(chatModel === AUTO_CHAT_MODEL_ID && delegatedSubscription?.online);
  const modelHint = !externalMode && !subscriptionReady ? pickerState.hint : "";
  const modelProblem =
    !subscriptionReady &&
    !externalMode &&
    modelCatalog.data &&
    chatModel !== AUTO_CHAT_MODEL_ID &&
    !pickerState.selected
      ? pickerState.models.length
        ? "所选模型当前不可用，请重新选择或验证连接。"
        : "暂无已接通的聊天模型，请管理员检查连接。"
      : "";
  const shouldSearch = (value: string) =>
    !externalMode &&
    (!docked || !draftOverride || draftOverride.mode === "chat") &&
    !agent.attachments.length &&
    shouldSearchAssistantPublicWeb(value);
  const draftIsPublicSearch = shouldSearch(text);
  const resolveDraft = (value: string) =>
    workbenchDraftTarget(value, {
      target: draftOverride,
      messages: data?.messages || [],
      desktop: desktop.data,
      browser: browser.data,
      deviceId: effectiveAutoDesktopTargetId,
      native: nativeDesktop && desktopAutoControl,
      attachments: !!agent.attachments.length,
      employees: activeWorkspaceEmployees,
    });
  const leadingMention =
    docked && !draftOverride
      ? matchLeadingEmployeeMention(text, activeWorkspaceEmployees)
      : undefined;
  const draftRoute = docked ? resolveDraft(text) : undefined;
  const workContext = (route: ReturnType<typeof resolveDraft>) => ({
    ...workOptions(), enabled: desktopAutoControl, native: nativeDesktop,
    devices: desktop.data?.devices || [], preferred: desktopTargetId, local: localDesktopId,
    route: route.kind, namedDevice: route.kind==="desktop"?route.deviceName:undefined,
  });
  const workPlan = (value:string, route=resolveDraft(value)) =>
    !docked || draftOverride || route.kind==="employees" ? undefined : planWork(value, workMode, workContext(route));
  const interpretation = useRef<AbortController | null>(null);
  useEffect(()=>()=>interpretation.current?.abort(),[user.id]);
  const currentDraft = useRef("");
  currentDraft.current = JSON.stringify([text, activeThreadId, desktopTargetId, draftOverride, agent.attachments.map(a=>a.id),location.pathname]);
  const reviewGoal = (value: string, route: ReturnType<typeof resolveDraft>, plan: ReturnType<typeof workPlan>) => {
    if (!docked || !allowed || !desktopAutoControl || workMode !== "smart" ||
        draftOverride || route.kind === "employees" ||
        matchLeadingEmployeeMention(value, activeWorkspaceEmployees)) return;
    return goalDraft(value, {
      infer: route.kind === "site" && !plan && !isLocalMediaBatchRequest(value) &&
        !isCommerceVideoRequest(value) && !parseAssistantWebsiteRequest(value) &&
        !shouldOpenSideBrowser(value) && !parseVoiceCommand(value),
    });
  };
  const previewPlan = draftRoute && text.trim() ? workPlan(text, draftRoute) : undefined;
  const draftGoal = draftRoute && text.trim() ? reviewGoal(text, draftRoute, previewPlan) : undefined;
  const draftUsesNativeApp =
    !draftOverride &&
    !leadingMention &&
    !agent.attachments.length &&
    isNativeAppRequest(text);
  const draftIsSite =
    !draftIsPublicSearch &&
    (!docked || (!draftUsesNativeApp && draftRoute?.kind === "site"));
  const receiverReady =
    desktopTarget?.engineReady === true &&
    !desktopReceiverProblem(desktopTarget, localClient.data);
  const desktopOnlyPrompt =
    docked &&
    receiverReady &&
    !subscriptionReady && (!data?.ready || !!modelProblem) &&
    (!text.trim() ||
      draftUsesNativeApp ||
      (draftRoute?.kind === "desktop" &&
        (!draftRoute.deviceName ||
          draftRoute.deviceName === desktopTarget?.name)));
  const showChatModel = !externalMode && draftIsSite && !desktopOnlyPrompt;
  const desktopExample = desktopTarget?.platform === "macos"
    ? macCopyExample
    : "在我的电脑上打开记事本";
  const isEmployeeTarget =
    docked &&
    (draftOverride?.mode === "employee" ||
      draftOverride?.mode === "employees" ||
      draftOverride?.mode === "group-reply" ||
      Boolean(leadingMention));
  const isEmployeeSupplement =
    docked &&
    ((draftOverride?.mode === "employee" && Boolean(draftOverride.replyTo)) ||
      draftOverride?.mode === "group-reply");
  const composerReady = isEmployeeTarget || Boolean(draftGoal) || Boolean(previewPlan)
    ? !!data
    : draftIsPublicSearch
      ? !!data
      : docked
        ? !!data &&
          !browserPagePrefixes.includes(text.trim()) &&
          (draftOverride?.mode !== "desktop" || !!draftOverride.deviceId) &&
          (!draftIsSite || subscriptionReady || (data.ready && !modelProblem))
        : browserMode
          ? !!data && browser.data?.ready && !browserProblem
          : desktopMode
            ? !!data && !desktopProblem
            : data?.ready && !modelProblem;
  const canEditComposer = docked || !externalMode ? !!data : composerReady;
  const showVoiceTask = (result?: {
    browserTaskId?: string;
    desktopTaskId?: string;
  }) => {
    if (!docked) return;
    if (result?.browserTaskId) {
      setSelectedBrowserTaskId(result.browserTaskId);
      setSection("browser");
      setOpen(true);
    } else if (result?.desktopTaskId) {
      setSection("desktop");
      setOpen(true);
    }
  };
  const legacyVoice = useGptVoice(
    (result) => {
      void q.refetch();
      void activity.refetch();
      if (result?.browserTaskId) void browser.refetch();
      if (result?.desktopTaskId) void desktop.refetch();
      showVoiceTask(result);
    },
    (toolId) => {
      const tool = available.find((item) => item.id === toolId);
      if (tool) navigate(tool.path);
    },
  );
  const realtimeVoice = useRealtimeVoice(
    (result) => {
      void q.refetch();
      void activity.refetch();
      void desktop.refetch();
      void browser.refetch();
      if (result?.deepTaskId) void jobs.refetch();
      showVoiceTask(result);
    },
    (toolId) => {
      const tool = available.find((item) => item.id === toolId);
      if (tool) navigate(tool.path);
    },
    realtimeStatus.data?.transport,
    realtimeStatus.data?.provider,
    {
      prepare: () => {
        setOpen(false);
        setWorkspaceChatOpen(false);
      },
      navigate: (path) => navigate(path),
    },
  );
  // A live call owns its transport until it ends, including configuration refetches.
  const useRealtime =
    realtimeVoice.active ||
    (!legacyVoice.active && !!realtimeStatus.data?.enabled);
  const gptVoice = useRealtime ? realtimeVoice : legacyVoice;
  const activeVoiceDesktopLabel = useRef<string | undefined>(undefined);
  const selectedVoiceExecutionLabel = docked
    ? "自动选择 · 支持看屏与操控"
    : useRealtime && browserMode
      ? "小序独立浏览器"
      : useRealtime && desktopMode
        ? `我的电脑 · ${desktopTarget?.name || "尚未选择设备"}`
        : "网站内 · 可看屏与操控";
  const voiceExecutionLabel = gptVoice.active
    ? activeVoiceDesktopLabel.current || selectedVoiceExecutionLabel
    : selectedVoiceExecutionLabel;
  const selectedVoiceStatus =
    useRealtime && realtimeStatus.data
      ? {
          ...realtimeStatus.data,
          // The shared voice display does not carry provider-specific settings.
          provider: undefined,
          profiles: undefined,
          model: "小序实时语音",
          maxSeconds: 3600,
          assistantReady: true,
        }
      : voiceStatus.data;
  const activeVoiceStatus = selectedVoiceStatus
    ? {
        ...selectedVoiceStatus,
        ready:
          !realtimeStatus.isLoading &&
          !realtimeStatus.error &&
          selectedVoiceStatus.ready,
      }
    : undefined;
  const busy =
    browserStarting ||
    desktopConnecting ||
    checkingVoiceTarget ||
    sending ||
    uploading ||
    data?.state === "PENDING" ||
    !!executing ||
    gptVoice.active;
  const executionBusy = useRef(false);
  executionBusy.current =
    browserStarting ||
    checkingVoiceTarget ||
    sending ||
    uploading ||
    data?.state === "PENDING" ||
    !!executing ||
    gptVoice.active ||
    voice.listening;
  const openDesktopComposer = () => {
    setDesktopSetupNote("");
    setSection("chat");
    setOpen(true);
    requestAnimationFrame(() => chatSender.current?.focus());
  };
  const chooseDesktop = (id: string) => {
    if (executionBusy.current || desktopSetupRunning.current) return;
    const device = desktop.data?.devices.find((entry) => entry.id === id);
    if (!device) return;
    const problem = desktopReceiverProblem(device, localClient.data);
    if (problem) {
      setDesktopSetupNote(problem);
      setSection("desktop");
      setOpen(true);
      return;
    }
    rememberDesktop(id);
    openDesktopComposer();
  };
  const stageBrowserDraft = (prefix: string) => {
    if (executionBusy.current || desktopSetupRunning.current) return false;
    const existingPrefix = browserPagePrefixes.find((entry) =>
      text.startsWith(entry),
    );
    const draft = existingPrefix ? text.slice(existingPrefix.length) : text;
    if (draft.length + prefix.length > 4000) {
      message.info("请缩短草稿后再添加当前网页的操作目标");
      return false;
    }
    setDraftOverride(undefined);
    stagedPagePrefix.current = prefix;
    setText(`${prefix}${draft}`);
    setSection("chat");
    setOpen(true);
    return true;
  };
  const chooseBrowser = () => {
    if (docked) {
      stageBrowserDraft(currentBrowserPagePrefix);
      return;
    }
    if (executionBusy.current || desktopSetupRunning.current) return;
    rememberDesktopChoice({ mode: "browser" });
    if (!browser.data?.ready) setBrowserSelection({ cloud: true });
    setSection(browser.data?.ready ? "chat" : "browser");
    setOpen(true);
  };
  const chooseLocalBrowser = () => {
    if (executionBusy.current || desktopSetupRunning.current) return;
    if (!localDesktopId || localDesktopId !== desktopTargetId) {
      message.info(
        "请在「我的电脑」连接这台电脑并设为常用电脑，再操作本地网页",
      );
      setSection("desktop");
      setOpen(true);
      return;
    }
    if (stageBrowserDraft(currentLocalPagePrefix))
      setDraftOverride({ mode: "local", deviceId: localDesktopId });
  };
  const inspectBrowser = (id?: string) => {
    setSelectedBrowserTaskId(id);
    setSection("browser");
    setOpen(true);
  };
  const setupDesktop = async () => {
    if (!desktopSetupLifecycle.current.mounted || desktopSetupRunning.current)
      return;
    if (executionBusy.current) {
      setDesktopSetupNote("请先结束当前语音或等待发送完成，再选择操作电脑。");
      setSection("desktop");
      setOpen(true);
      return;
    }
    const owner = user.id;
    const epoch = desktopSetupLifecycle.current.epoch;
    const isCurrent = () =>
      desktopSetupLifecycle.current.mounted &&
      desktopSetupLifecycle.current.epoch === epoch &&
      currentOwner.current === owner;
    desktopSetupRunning.current = true;
    setDesktopConnecting(true);
    setDesktopSetupNote("");
    try {
      const latest = await desktop.refetch();
      if (!isCurrent()) return;
      if (latest.error || !latest.data)
        throw new Error("无法核对当前账号的电脑连接，请稍后重试。");
      if (executionBusy.current) {
        setDesktopSetupNote("请先结束当前语音或等待发送完成，再选择操作电脑。");
        return;
      }
      const result = await connectAndAuthorizeDesktop(
        latest.data.devices.map((device) => device.id),
        isCurrent,
      );
      if (!isCurrent()) return;
      const refreshed = await desktop.refetch();
      if (!isCurrent() || executionBusy.current) return;
      if (result.authorized === true) {
        const device = refreshed.data?.devices.find(
          (d) => d.id === result.deviceId,
        );
        if (refreshed.error || !device)
          throw new Error("本机连接尚未同步，请稍后重试。");
        if (!device.crossWindowAuthorized)
          throw new Error("本机授权尚未同步，请在「电脑任务」核对授权状态。");
        rememberDesktop(result.deviceId);
        queryClient.setQueryData(["assistant-desktop-local", owner], result);
        const problem = desktopReceiverProblem(device, result);
        if (problem) {
          setSection("desktop");
          setOpen(true);
          return;
        }
        openDesktopComposer();
        message.success(
          docked
            ? "已选择本机，可在小序输入框直接下达电脑指令"
            : "已选择本机，可以直接下达电脑操作指令",
        );
      } else {
        setDesktopSetupNote(desktopSetupMessage(result.authorized));
        setSection("desktop");
        setOpen(true);
      }
    } catch (cause) {
      if (isCurrent()) {
        setDesktopSetupNote((cause as Error).message);
        setSection("desktop");
        setOpen(true);
      }
    } finally {
      if (isCurrent()) {
        desktopSetupRunning.current = false;
        setDesktopConnecting(false);
      }
    }
  };
  const setupChild = async () => {
    if (desktopSetupRunning.current || executionBusy.current || activeSend.current) {
      setError("请等待当前操作完成，再连接 AI 桌面。");
      return;
    }
    const current = childHost.current;
    const epoch = desktopSetupLifecycle.current.epoch;
    const valid = () => desktopSetupLifecycle.current.mounted && desktopSetupLifecycle.current.epoch === epoch && currentOwner.current === user.id;
    const live = () => valid() && childHost.current === current && current.enabled;
    setSection("desktop");
    setOpen(true);
    if (!current.enabled || !current.id) {
      setDesktopSetupNote(!current.enabled ? "请先恢复自动操作。" : "请先连接并授权本机。");
      return;
    }
    desktopSetupRunning.current = true;
    setDesktopConnecting(true);
    try {
      await prepareChild(current.id, undefined, live, setDesktopSetupNote);
      if (live()) {
        setDesktopSetupNote("AI 桌面已就绪。可以回到对话，发送「在 AI 桌面打开记事本」。");
        void desktop.refetch();
      }
    } catch (e) {
      if (valid()) setDesktopSetupNote((e as Error).message);
    } finally {
      if (valid()) {
        desktopSetupRunning.current = false;
        setDesktopConnecting(false);
      }
    }
  };
  const setupChildRef = useRef(setupChild);
  setupChildRef.current = setupChild;
  useEffect(() => {
    if (!allowed || !nativeDesktop || !workOptions().autoChild || !docked) return;
    const request = (event: Event) => {
      event.preventDefault();
      void setupChildRef.current();
    };
    window.addEventListener("xuti-child-setup", request);
    return () => window.removeEventListener("xuti-child-setup", request);
  }, [allowed, nativeDesktop, docked]);
  const setupDesktopRef = useRef(setupDesktop);
  setupDesktopRef.current = setupDesktop;
  useEffect(() => {
    if (!allowed || !nativeDesktop) return;
    const requestSetup = (event: Event) => {
      event.preventDefault();
      setSection("desktop");
      setOpen(true);
      void setupDesktopRef.current();
    };
    window.addEventListener("xuti-desktop-setup", requestSetup);
    return () => window.removeEventListener("xuti-desktop-setup", requestSetup);
  }, [allowed, nativeDesktop]);
  const skydiveLive = useSkydiveLiveCopilot({
    enabled: allowed && nativeDesktop,
    targetDeviceId: localClient.data?.authorized && localDevice?.crossWindowAuthorized ? localDesktopId : undefined,
    activeTask: desktop.data?.tasks.find(t=>t.deviceId===localDesktopId && isActiveDesktopTask(t)),
    tasks: desktop.data?.tasks,
    userId: String(user.id),
    executionMode: desktopExecutionMode,
    onTaskChanged: () => desktop.refetch(),
  });
  const [skydiveHudAnswer, setSkydiveHudAnswer] = useState<{
    key: string;
    text: string;
  } | null>(null);
  const clearSkydiveHudAnswer = useCallback(() => {
    setSkydiveHudAnswer(null);
  }, []);
  const voiceCopilotRef = useRef({
    text,
    voice,
    speech,
    setSection,
    setOpen,
    setComposerFocused,
    activeDesktopTask,
    localDesktopId,
    desktopExecutionMode,
    skydiveLive,
    refetchDesktop: () => desktop.refetch(),
  });
  desktopRefetchRef.current = () => desktop.refetch();
  voiceCopilotRef.current = {
    text,
    voice,
    speech,
    setSection,
    setOpen,
    setComposerFocused,
    activeDesktopTask,
    localDesktopId,
    desktopExecutionMode,
    skydiveLive,
    refetchDesktop: () => desktop.refetch(),
  };
  useEffect(() => {
    if (!allowed || !nativeDesktop) return;
    return subscribeSkydiveHudEvent((ev) => {
      const latest = voiceCopilotRef.current;
      if (ev.kind === "answer") {
        const ansText = (ev.text || "").trim();
        if (!ansText) {
          setSkydiveHudAnswer(null);
        } else {
          setSkydiveHudAnswer({
            key: `hud-answer-${Date.now()}`,
            text: ansText,
          });
        }
        return;
      }
      if (ev.kind === "speak") {
        const speakText = (ev.text || "").trim();
        if (
          !speakText ||
          typeof window === "undefined" ||
          !("speechSynthesis" in window) ||
          !("SpeechSynthesisUtterance" in window)
        ) {
          return;
        }
        try {
          window.speechSynthesis.cancel();
          const utterance = new SpeechSynthesisUtterance(speakText.slice(0, 120));
          utterance.lang = "zh-CN";
          utterance.rate = 1.08;
          const voices = window.speechSynthesis
            .getVoices()
            .filter((v) => /^zh/i.test(v.lang));
          utterance.voice = voices.find((v) => v.localService) || voices[0] || null;
          window.speechSynthesis.speak(utterance);
        } catch {
          /* 播报失败静默忽略 */
        }
        return;
      }
      if (ev.kind === "voice") {
        latest.speech.stop();
        if (latest.skydiveLive.active) {
          latest.skydiveLive.stop();
          message.info("已结束实况副驾");
          return;
        }
        if (latest.skydiveLive.canStart) {
          void latest.skydiveLive.start({ minimizeHost: false, route: "turn" });
          return;
        }
        const activeTask = latest.activeDesktopTask;
        if (activeTask) {
          if (latest.voice.listening) {
            latest.voice.start("", 600);
          } else {
            pendingHudVoiceTaskRef.current = activeTask.id;
            latest.voice.start("", 600);
            message.info("正在收音，说完再点「语音」或按 Ctrl+Shift+Space 即可实时纠偏");
          }
          return;
        }
        pendingHudVoiceTaskRef.current = "";
        latest.setOpen(true);
        latest.setSection("chat");
        latest.voice.start(latest.text, 4000);
        return;
      }
      if (ev.kind === "new-task") {
        const instruction = (ev.text || "").trim();
        const deviceId = latest.localDesktopId;
        if (!instruction || !deviceId) {
          message.warning("请先在「我的电脑」连接并授权本机设备");
          return;
        }
        void api("/my-workspace/assistant/desktop/tasks", "POST", {
          deviceId,
          requestId: crypto.randomUUID(),
          instruction,
          executionMode: latest.desktopExecutionMode,
        })
          .then(() => {
            message.success("已从实况悬浮条派发本机任务");
            return latest.refetchDesktop();
          })
          .catch((err: Error) => {
            message.error(`派发任务失败：${err.message}`);
          });
      }
    });
  }, [allowed, nativeDesktop, message]);
  useEffect(() => {
    if (!allowed || !nativeDesktop) return;
    return subscribeDesktopCopilotVoiceTrigger((payload) => {
      const latest = voiceCopilotRef.current;
      latest.speech.stop();
      if (latest.skydiveLive.active) {
        latest.skydiveLive.stop();
        message.info("已结束实况副驾");
        return;
      }
      if (payload.inHud && latest.skydiveLive.canStart && !latest.activeDesktopTask) {
        void latest.skydiveLive.start({ minimizeHost: false, route: "turn" });
        message.info("正在启动副驾（再按 Ctrl+Shift+Space 结束）");
        return;
      }
      const wasListening = latest.voice.listening;
      // 有活跃任务且从 HUD 热键唤起时，不抢切主窗口，静默收音直达实时纠偏
      if (payload.inHud && latest.activeDesktopTask) {
        if (wasListening) {
          latest.voice.start("", 600);
          message.info("已结束语音纠偏收音，正在转向…");
        } else {
          pendingHudVoiceTaskRef.current = latest.activeDesktopTask.id;
          latest.voice.start("", 600);
          message.info("实况悬浮条已开启语音纠偏收音（再按一次 Ctrl+Shift+Space 发送）");
        }
        return;
      }
      pendingHudVoiceTaskRef.current = "";
      latest.setOpen(true);
      latest.setSection("chat");
      latest.setComposerFocused(true);
      latest.voice.start(latest.text, 4000);
      window.setTimeout(() => {
        const el = document.querySelector<HTMLTextAreaElement>(
          ".assistant-composer textarea, textarea[data-assistant-composer], textarea",
        );
        el?.focus();
      }, 80);
      if (wasListening) {
        message.info("已结束本段录音，正在识别语音内容…");
        return;
      }
      const ctx = payload.screenContext;
      if (ctx?.hasWindow) {
        message.info(
          `已切回对话并锁定「${ctx.app}${ctx.title ? " · " + ctx.title : ""}」（${ctx.elementCount} 个控件），正在收音，请直接开口说话或打字（再按一次 Ctrl+Shift+Space 结束录音）`,
        );
      } else {
        message.info(
          "已切回对话并开启语音看屏收音，请直接开口说话或打字（再按一次 Ctrl+Shift+Space 结束录音）",
        );
      }
    });
  }, [allowed, nativeDesktop, message]);
  const announce = useCallback(
    (value: string) => {
      if (
        voiceReminders &&
        !voice.listening &&
        !voice.speaking &&
        !speech.active &&
        !busy
      )
        voice.speak(value);
    },
    [
      voiceReminders,
      voice.listening,
      voice.speaking,
      speech.active,
      busy,
      voice.speak,
    ],
  );
  const serverThreadsQuery = useQuery({
    queryKey: ["personal-assistant-threads", user.id],
    enabled: allowed,
    staleTime: 15000,
    queryFn: async () => {
      try {
        const res = await api("/my-workspace/assistant/threads");
        const payload = res?.data as
          | {
              activeThreadId?: string | null;
              threads?: AssistantThreadSummary[];
            }
          | undefined;
        return {
          activeThreadId: payload?.activeThreadId ?? null,
          threads: Array.isArray(payload?.threads) ? payload.threads : [],
        };
      } catch {
        return {
          activeThreadId: null,
          threads: [] as AssistantThreadSummary[],
        };
      }
    },
  });
  const serverThreads = serverThreadsQuery.data?.threads || [];
  useEffect(() => {
    const serverActiveId =
      data?.activeThreadId || serverThreadsQuery.data?.activeThreadId;
    if (serverActiveId && serverActiveId !== activeThreadId) {
      setActiveThreadId(serverActiveId);
    }
  }, [
    data?.activeThreadId,
    serverThreadsQuery.data?.activeThreadId,
    activeThreadId,
  ]);
  const mergedThreads = useMemo<SavedChatThread[]>(() => {
    const localById = new Map(savedThreads.map((item) => [item.id, item]));
    const seen = new Set<string>();
    const combined: SavedChatThread[] = [];
    for (const remote of serverThreads) {
      seen.add(remote.id);
      const local = localById.get(remote.id);
      combined.push({
        id: remote.id,
        title: remote.title || local?.title || "新对话",
        updatedAt: remote.updatedAt || local?.updatedAt || new Date().toISOString(),
        messages: local?.messages || [],
      });
    }
    for (const local of savedThreads) {
      if (seen.has(local.id) || !local.messages.length) continue;
      combined.push(local);
    }
    return combined
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .slice(0, 40);
  }, [savedThreads, serverThreads]);
  const serverMessages = data?.messages || [];
  const viewedThread = viewingThreadId
    ? mergedThreads.find((item) => item.id === viewingThreadId)
    : undefined;
  const suppressResidualServerMessages =
    serverThreads.length === 0 &&
    shouldSuppressResidualServerMessages({
      savedThreads,
      explicitlyCleared: threadsExplicitlyCleared,
      viewingThreadId,
      busy: busy || sending || !!executing,
    });
  const baseMessages =
    optimisticBlankChat || suppressResidualServerMessages
      ? localEmbeddedMessages
      : viewedThread && viewedThread.messages.length > 0
        ? viewedThread.messages
        : localEmbeddedMessages.length
          ? [...serverMessages, ...localEmbeddedMessages]
          : serverMessages;
  const messages = mergeOptimisticUserMessage(baseMessages, optimisticUserMsg);
  /** 激活并切换至指定云端/本地历史会话，确保后续发言无缝延续该对话上下文。 */
  const activateSavedThread = useCallback(
    async (
      thread: SavedChatThread,
      options?: { silent?: boolean },
    ): Promise<AssistantConversation | undefined> => {
      if (sending || !!executing || data?.state === "PENDING") {
        if (!options?.silent) {
          message.info("当前对话仍在回复，请稍候再切换会话");
        }
        return undefined;
      }
      if (
        thread.id === activeThreadId &&
        serverMessages.length > 0 &&
        !viewingThreadId
      ) {
        return data;
      }
      setSwitchingThreadId(thread.id);
      setViewingThreadId(thread.id);
      setError("");
      setDraftOverride(undefined);
      setLocalEmbeddedMessages([]);
      setOptimisticUserMsg(null);
      setLocalSubStream(null);
      setEmbeddedBrowserRunningNote("");
      const fallbackMessages = thread.messages.length
        ? thread.messages
        : undefined;
      const callActivate = async (version?: number) => {
        const res = await api(
          `/my-workspace/assistant/threads/${thread.id}/activate`,
          "POST",
          {
            ...(typeof version === "number" ? { version } : {}),
            title: thread.title,
            ...(fallbackMessages ? { fallbackMessages } : {}),
          },
        );
        return res.data as AssistantConversation;
      };
      try {
        let activated: AssistantConversation;
        try {
          activated = await callActivate(data?.version);
        } catch (cause) {
          if ((cause as { status?: number })?.status === 409) {
            const latest = await q.refetch();
            const latestVersion = (
              latest.data?.data as AssistantConversation | undefined
            )?.version;
            activated = await callActivate(latestVersion);
          } else {
            throw cause;
          }
        }
        queryClient.setQueryData(["personal-assistant", user.id], {
          data: activated,
        });
        const resolvedId = activated.activeThreadId || thread.id;
        setActiveThreadId(resolvedId);
        setViewingThreadId(null);
        setOptimisticBlankChat(false);
    setOptimisticUserMsg(null);
    setLocalSubStream(null);
        setThreadsExplicitlyCleared(false);
        if (activated.messages.length) {
          setSavedThreads((prev) => {
            const next = upsertActiveThread(prev, resolvedId, activated.messages);
            saveThreadsToStorage(user.id, next);
            return next;
          });
        }
        void serverThreadsQuery.refetch();
        return activated;
      } catch (cause) {
        if (!options?.silent) {
          message.error(
            `切换历史对话失败：${(cause as Error).message || "请稍后重试"}`,
          );
        }
        return undefined;
      } finally {
        setSwitchingThreadId((current) =>
          current === thread.id ? null : current,
        );
      }
    },
    [
      activeThreadId,
      data,
      executing,
      message,
      q,
      queryClient,
      sending,
      serverMessages.length,
      serverThreadsQuery,
      user.id,
      viewingThreadId,
    ],
  );
  // 清空服务端活跃会话（若版本落后则自动刷新一次版本号后重试，避免旧对话遗留复活）。
  const clearServerConversation = useCallback(
    async (versionHint?: number) => {
      const tryClear = async (ver: number) => {
        await api("/my-workspace/assistant/clear", "POST", { version: ver });
      };
      try {
        if (typeof versionHint === "number") {
          await tryClear(versionHint);
        } else {
          const latest = await q.refetch();
          if (latest.data?.messages.length) {
            await tryClear(latest.data.version);
          }
        }
        await q.refetch();
      } catch (cause) {
        if ((cause as { status?: number })?.status === 409) {
          const latest = await q.refetch();
          if (latest.data?.messages.length) {
            await tryClear(latest.data.version).catch(() => {});
            await q.refetch();
          }
        }
      }
    },
    [q],
  );
  const residualClearTriggered = useRef(false);
  useEffect(() => {
    if (!suppressResidualServerMessages) {
      residualClearTriggered.current = false;
      return;
    }
    if (
      !serverMessages.length ||
      !data ||
      data.state === "PENDING" ||
      residualClearTriggered.current
    ) {
      return;
    }
    residualClearTriggered.current = true;
    void clearServerConversation(data.version);
  }, [
    suppressResidualServerMessages,
    serverMessages.length,
    data,
    clearServerConversation,
  ]);
  useEffect(() => {
    if (
      optimisticBlankChat ||
      suppressResidualServerMessages ||
      viewingThreadId ||
      !serverMessages.length
    )
      return;
    setSavedThreads((prev) => {
      const next = upsertActiveThread(prev, activeThreadId, serverMessages);
      saveThreadsToStorage(user.id, next);
      return next;
    });
  }, [
    user.id,
    activeThreadId,
    serverMessages,
    optimisticBlankChat,
    suppressResidualServerMessages,
    viewingThreadId,
  ]);
  const chatEmployeeTasks = useQuery({
    queryKey: ["employee-tasks", user.id],
    enabled: docked && workspaceChatOpen,
    staleTime: 15000,
    queryFn: async () =>
      (await api("/my-workspace/assistant/employees/tasks")).data as {
        tasks: EmployeeTask[];
      },
  });
  const recentProjectGroups = (chatEmployeeTasks.data?.tasks || [])
    .filter(
      (task) =>
        task.origin === "dispatch" ||
        task.employeeIds.length > 1 ||
        !!task.groupName,
    )
    .slice(0, 6);
  const filteredSavedThreads = filterSavedThreads(mergedThreads, threadSearch);
  const startNewChat = async () => {
    if (sending || !!executing || data?.state === "PENDING") {
      message.info("当前对话仍在回复，请稍候再新建聊天");
      return;
    }
    setViewingThreadId(null);
    setSwitchingThreadId(null);
    setDraftOverride(undefined);
    setError("");
    setLocalEmbeddedMessages([]);
    setEmbeddedBrowserRunningNote("");
    if (serverMessages.length > 0 && data) {
      const archived = archiveAndStartNewThread(
        savedThreads,
        activeThreadId,
        serverMessages,
      );
      setSavedThreads(archived.threads);
      saveThreadsToStorage(user.id, archived.threads);
      setActiveThreadId(archived.nextActiveId);
      setOptimisticUserMsg(null);
      setLocalSubStream(null);
      setOptimisticBlankChat(true);
      try {
        const startOnServer = async (version?: number) => {
          const res = await api("/my-workspace/assistant/threads/new", "POST", {
            ...(typeof version === "number" ? { version } : {}),
          });
          return res.data as AssistantConversation;
        };
        let created: AssistantConversation | undefined;
        try {
          created = await startOnServer(data.version);
        } catch (cause) {
          const status = (cause as { status?: number })?.status;
          if (status === 409) {
            const latest = await q.refetch();
            const latestVersion = (
              latest.data?.data as AssistantConversation | undefined
            )?.version;
            created = await startOnServer(latestVersion);
          } else if (status === 404) {
            await api("/my-workspace/assistant/clear", "POST", {
              version: data.version,
            });
            await q.refetch();
          } else {
            throw cause;
          }
        }
        if (created) {
          queryClient.setQueryData(["personal-assistant", user.id], {
            data: created,
          });
          if (created.activeThreadId) {
            setActiveThreadId(created.activeThreadId);
          }
        }
        void serverThreadsQuery.refetch();
      } catch (cause) {
        message.error((cause as Error).message);
      } finally {
        setOptimisticBlankChat(false);
    setOptimisticUserMsg(null);
    setLocalSubStream(null);
      }
    } else {
      setActiveThreadId(crypto.randomUUID());
    }
    focusWorkspaceSender();
  };
  const startNewChatRef = useRef(startNewChat);
  startNewChatRef.current = startNewChat;
  const setStageRef = useRef(setStage);
  setStageRef.current = setStage;
  useEffect(() => {
    /** 响应小序桌面端标题栏快捷面板动作（新建会话 / 创建 AI 协作项目）。 */
    const onQuickAction = (event: Event) => {
      const detail = (event as CustomEvent<{ action?: string }>).detail;
      if (!detail?.action) return;
      if (detail.action === "new-chat") {
        event.preventDefault();
        if (!inWorkspace) navigate("/my-workspace");
        setStageRef.current("chat");
        void startNewChatRef.current();
      } else if (detail.action === "new-project") {
        event.preventDefault();
        if (!inWorkspace) navigate("/my-workspace");
        setSelectedEmployee(undefined);
        setStageRef.current("employees");
        setCreateProjectSignal((n) => n + 1);
      }
    };
    const onGoHome = () => {
      setArtifactPreview(undefined);
      setBrowserSidebarOpen(false);
      setStageRef.current("ambient", { effect: "depth" });
    };
    window.addEventListener("xuti-desktop-quick-action", onQuickAction);
    window.addEventListener("xuti:workspace-go-home", onGoHome);
    return () => {
      window.removeEventListener("xuti-desktop-quick-action", onQuickAction);
      window.removeEventListener("xuti:workspace-go-home", onGoHome);
    };
  }, [inWorkspace, navigate]);
  useEffect(() => {
    if (!inWorkspace || !allowed) return;
    const params = new URLSearchParams(location.search);
    const wantsNewChat = params.get("newChat") === "1";
    const wantsNewProject = params.get("newProject") === "1";
    if (!wantsNewChat && !wantsNewProject) return;
    params.delete("newChat");
    params.delete("newProject");
    const nextSearch = params.toString();
    navigate(
      nextSearch ? `/my-workspace?${nextSearch}` : "/my-workspace",
      { replace: true },
    );
    if (wantsNewProject) {
      setSelectedEmployee(undefined);
      setStageRef.current("employees");
      setCreateProjectSignal((n) => n + 1);
    } else {
      setStageRef.current("chat");
      void startNewChatRef.current();
    }
  }, [allowed, inWorkspace, location.search, navigate]);
  const liveCaptions = (voiceVisible ? gptVoice.captions : []).filter(
    (caption) =>
      !messages.some(
        (item) =>
          item.id === caption.id ||
          (!useRealtime &&
            item.role === caption.role &&
            item.text === caption.text),
      ),
  );
  useEffect(() => {
    if (!chatVisible) speech.stop();
  }, [chatVisible, speech.stop]);
  const [drawerSettled, setDrawerSettled] = useState(false);
  const [workspaceChatSettled, setWorkspaceChatSettled] = useState(false);
  // Pin history after the portal body has mounted and received its column height.
  useEffect(() => {
    setWorkspaceChatSettled(false);
    if (!docked || !workspaceChatOpen || !workspaceChatHost) return;
    const frame = requestAnimationFrame(() => setWorkspaceChatSettled(true));
    return () => cancelAnimationFrame(frame);
  }, [docked, workspaceChatOpen, workspaceChatHost]);
  useAssistantChatScroll(
    chatVisible || (!docked && open && section === "browser"),
    docked ? workspaceChatSettled : drawerSettled,
    bottom,
    `${section}:${messages.length}:${Number(busy)}:${liveCaptions.at(-1)?.text || ""}:${Number(voiceVisible)}:${Number(q.isLoading)}:${optimisticUserMsg?.id || ""}:${Math.floor((localSubStream?.text.length || 0) / 48)}`,
  );
  const send = async (value: string) => {
    if (
      (!value.trim() && !(isEmployeeSupplement && agent.attachments.length)) ||
      !composerReady ||
      busy ||
      activeSend.current ||
      voice.listening
    )
      return;
    const route = docked ? resolveDraft(value) : undefined;
    const plan = route ? workPlan(value, route) : undefined;
    const goal = route ? reviewGoal(value, route, plan) : undefined;
    if (goal) {
      if (goal.goal.length > 3000) {
        setError("请把目标精简到 3000 字以内，详细资料可以作为附件。");
        return;
      }
      const source = value.trim();
      const attachments = agent.attachments.slice();
      const sameDraft = handoff && handoff.owner === user.id && handoff.source === source &&
        handoff.attachments.length === attachments.length &&
        attachments.every((file, i) => file.id === handoff.attachments[i].id);
      setHandoff({ ...goal, source, owner: user.id, attachments,
        requestId: sameDraft ? handoff.requestId : crypto.randomUUID() });
      setError("");
      selectSection("goals");
      return;
    }
    let activeConversationVersion = data?.version;
    if (viewingThreadId) {
      const pendingThread = mergedThreads.find(
        (item) => item.id === viewingThreadId,
      );
      if (pendingThread) {
        const activated = await activateSavedThread(pendingThread, {
          silent: true,
        });
        if (activated) {
          activeConversationVersion = activated.version;
        }
      }
      setViewingThreadId(null);
    }
    if (optimisticBlankChat) setOptimisticBlankChat(false);
    if (threadsExplicitlyCleared) setThreadsExplicitlyCleared(false);
    if (
      (!draftOverride || draftOverride.mode === "local") && !agent.attachments.length &&
      user.permissions.includes("aigc.use") && user.permissions.includes("product.read") &&
      isCommerceVideoRequest(value)
    ) {
      navigate("/aigc?view=talk-video", { state: { talkVideoPrompt: value.trim().slice(0, 800) } });
      return;
    }
    const requestId = crypto.randomUUID();
    const epoch = desktopSetupLifecycle.current.epoch;
    const isCurrent = () =>
      desktopSetupLifecycle.current.mounted &&
      desktopSetupLifecycle.current.epoch === epoch &&
      currentOwner.current === user.id;
    const inlineMention =
      docked && !draftOverride
        ? matchLeadingEmployeeMention(value, activeWorkspaceEmployees)
        : undefined;
    const effectiveEmployeeTarget: DraftTarget | undefined =
      draftOverride?.mode === "employees" ||
      draftOverride?.mode === "employee" ||
      draftOverride?.mode === "group-reply"
        ? draftOverride
        : inlineMention?.mode === "employee"
          ? {
              mode: "employee",
              employeeId: inlineMention.employeeId,
              employeeName: inlineMention.employeeName,
            }
          : inlineMention?.mode === "employees"
            ? { mode: "employees" }
            : undefined;
    if (docked && effectiveEmployeeTarget) {
      const goalText = inlineMention ? inlineMention.remainder : value.trim();
      const attachmentIds = agent.attachments.map((f) => f.id);
      const supplementInfo =
        effectiveEmployeeTarget.mode === "group-reply"
          ? {
              taskId: effectiveEmployeeTarget.taskId,
              requestId: effectiveEmployeeTarget.requestId,
            }
          : effectiveEmployeeTarget.mode === "employee" &&
              effectiveEmployeeTarget.replyTo
            ? {
                taskId: effectiveEmployeeTarget.replyTo.taskId,
                requestId: effectiveEmployeeTarget.replyTo.requestId,
              }
            : undefined;
      if (inlineMention && !goalText) {
        // 仅输入了 @员工名 且尚未填写任务内容：转为目标热点锁定并清空前缀，方便继续输入任务
        autoEmployeeSynced.current = false;
        setDraftOverride(effectiveEmployeeTarget);
        setText("");
        setMentionDismissedFor("");
        if (effectiveEmployeeTarget.mode === "employee") {
          setSelectedEmployee(effectiveEmployeeTarget.employeeId);
          setSection("employees");
        } else {
          setSelectedEmployee(undefined);
          setSection("employees");
        }
        focusWorkspaceSender();
        return;
      }
      if (supplementInfo) {
        if (!goalText && !attachmentIds.length) {
          setError("请填写补充说明或上传缺少的素材");
          return;
        }
      } else if (goalText.length < 2) {
        setError(
          effectiveEmployeeTarget.mode === "employee"
            ? `请至少输入 2 个字描述交给${effectiveEmployeeTarget.employeeName}的任务`
            : "请至少输入 2 个字描述需要团队协作的任务目标",
        );
        return;
      }
      activeSend.current = requestId;
      setSending(true);
      setError("");
      voice.stop();
      speech.stop();
      let recruitedTaskEmployeeNames: string[] = [];
      let escalatedToGroup = false;
      try {
        if (supplementInfo) {
          if (supplementInfo.requestId) {
            await api(
              `/my-workspace/assistant/employees/tasks/${supplementInfo.taskId}/supplement`,
              "POST",
              {
                requestId: supplementInfo.requestId,
                text: goalText,
                attachmentIds,
              },
              requestId,
            );
          } else {
            await api(
              `/my-workspace/assistant/employees/tasks/${supplementInfo.taskId}/continue`,
              "POST",
              {
                text: goalText,
                attachmentIds,
              },
              requestId,
            );
          }
        } else {
          const targetEmp =
            effectiveEmployeeTarget.mode === "employee"
              ? activeWorkspaceEmployees.find(
                  (e) => e.id === effectiveEmployeeTarget.employeeId,
                )
              : undefined;
          const forceMediaSpec =
            targetEmp?.kind === "image" || targetEmp?.kind === "video";
          const builtSpec = buildCreativeSpecPayloadAndPrompt(
            creativeDraft,
            composerCatalogQuery.data,
            composerCreativeAssets,
            { forceMediaSpec },
          );
          const sampleRetouch = targetEmp?.kind === "image" && isRetouchPreset(goalText);
          const inspection = targetEmp?.kind === "image" && goalText === employeeInspectionGoal;
          if (sampleRetouch && sampleRetouchHint) {
            setError(sampleRetouchHint);
            return;
          }
          // Keep the exact preset text while sending the selected image settings as structured fields.
          const finalGoal = sampleRetouch || inspection ? goalText : (goalText + builtSpec.promptSuffix).slice(0, 8000);
          const res = await api(
            "/my-workspace/assistant/employees/tasks",
            "POST",
            {
              id: requestId,
              employeeId:
                effectiveEmployeeTarget.mode === "employee"
                  ? effectiveEmployeeTarget.employeeId
                  : undefined,
              employeeIds: [],
              goal: finalGoal,
              attachmentIds,
              reviewMode: employeeReviewMode,
              ...(effectiveEmployeeTarget.mode === "employee"
                ? { carryHistory: employeeCarryHistory }
                : {}),
              ...(!inspection && builtSpec.creativeSpec
                ? { creativeSpec: builtSpec.creativeSpec }
                : {}),
            },
            requestId,
          );
          if (selectedCreativeAssetCount > 0) {
            setCreativeDraft((prev) => ({
              ...prev,
              characterIds: [],
              voiceIds: [],
              assetIds: [],
            }));
          }
          const createdData = res.data as
            | {
                id?: string;
                origin?: "direct" | "dispatch";
                recruitedEmployees?: Array<{ id: string; name: string }>;
              }
            | undefined;
          const createdId = createdData?.id;
          recruitedTaskEmployeeNames = (
            createdData?.recruitedEmployees || []
          ).map((item) => item.name);
          escalatedToGroup = createdData?.origin === "dispatch";
          if (
            (effectiveEmployeeTarget.mode === "employees" || escalatedToGroup) &&
            createdId
          ) {
            setSelectedEmployee(`group:${createdId}`);
            setStage("employees", { effect: "ripple" });
          } else if (effectiveEmployeeTarget.mode === "employee") {
            setSelectedEmployee(effectiveEmployeeTarget.employeeId);
            setStage("employees", { effect: "ripple" });
          } else {
            setStage("employees", { effect: "ripple" });
          }
        }
        if (supplementInfo) {
          setStage("employees", { effect: "ripple" });
        }
        setText((current) =>
          current.trim() === value.trim() || current.trim() === goalText
            ? ""
            : current,
        );
        stagedPagePrefix.current = undefined;
        setAgent((previous) => ({
          ...previous,
          attachments: previous.attachments.filter(
            (file) => !attachmentIds.includes(file.id),
          ),
        }));
        if (
          effectiveEmployeeTarget.mode === "employee" &&
          effectiveEmployeeTarget.replyTo
        ) {
          setDraftOverride({
            mode: "employee",
            employeeId: effectiveEmployeeTarget.employeeId,
            employeeName: effectiveEmployeeTarget.employeeName,
          });
        } else if (
          effectiveEmployeeTarget.mode === "group-reply" ||
          escalatedToGroup
        ) {
          setDraftOverride({ mode: "employees" });
        } else if (inlineMention) {
          setDraftOverride(effectiveEmployeeTarget);
        }
        await Promise.all([
          queryClient.invalidateQueries({
            queryKey: ["employee-tasks", user.id],
          }),
          queryClient.invalidateQueries({
            queryKey: ["assistant-employees", user.id],
          }),
          queryClient.invalidateQueries({ queryKey: ["employee-task"] }),
        ]);
        if (supplementInfo)
          message.success(
            supplementInfo.requestId
              ? "已提交补充资料并继续执行"
              : "已保留已完成成果，从断点继续推进",
          );
        else if (recruitedTaskEmployeeNames.length > 0)
          message.success(
            `已自动新建「${recruitedTaskEmployeeNames.join("、")}」并组建执行群开工`,
          );
        else if (
          effectiveEmployeeTarget.mode === "employees" ||
          escalatedToGroup
        )
          message.success("已自动拉群开工");
        else if (effectiveEmployeeTarget.mode === "employee")
          message.success(`已派发给 ${effectiveEmployeeTarget.employeeName}`);
      } catch (e) {
        if (isCurrent()) setError((e as Error).message);
      } finally {
        if (activeSend.current === requestId) activeSend.current = "";
        setSending(false);
      }
      return;
    }
    if (!data) return;
    // Protected drafts must never go back through automatic desktop routing.
    let protectedChat = docked && !draftOverride && chatOnly(workMode,desktopAutoControl);
    if (docked && draftOverride && ["desktop","local","cloud"].includes(draftOverride.mode) &&
        (!desktopAutoControl || workMode==="independent")) {
      setError("当前模式不会操控前台。请先返回普通对话，再选择工作模式。");
      return;
    }
    const initialChildHost = childHost.current;
    const draftKey = currentDraft.current;
    const sameDraft = () => isCurrent() && currentDraft.current === draftKey && initialChildHost === childHost.current;
    let suggested: Plan | undefined;
    let song: ReturnType<typeof musicPlayback>;
    let reviewedFiles=false;
    // 原版 Chrome 眼睛与手（chrome-devtools-mcp）优先于复合任务规划与旧后台浏览
    const earlyLiveEmbeddedState = getLatestEmbeddedBrowserState();
    const earlySurfaceDecision =
      docked &&
      !protectedChat &&
      draftOverride?.mode !== "chat" &&
      workMode !== "assist" &&
      !agent.attachments.length
        ? resolveBrowserSurface({
            instruction: value,
            settings: activePluginSettings,
            isDesktopApp: nativeDesktop,
            extensionConnected: isBrowserExtensionDetected(),
            detectedBrowserFamily: detectBrowserFamily(),
            hasActiveEmbeddedTab: Boolean(
              (earlyLiveEmbeddedState?.open && earlyLiveEmbeddedState.frameKey) ||
                chromeSessionUsedRef.current,
            ),
            chromeDevToolsAvailable: canUseChromeDevTools(),
          })
        : undefined;
    const chromeDevToolsTask =
      docked &&
      !protectedChat &&
      draftOverride?.mode !== "chat" &&
      workMode !== "assist" &&
      !agent.attachments.length &&
      earlySurfaceDecision?.surface !== "prefer_tool" &&
      earlySurfaceDecision?.surface !== "unavailable"
        ? parseChromeDevToolsTask(value, {
            chromeAvailable: canUseChromeDevTools(),
            hasActiveChromePage: chromeSessionUsedRef.current,
            browserEnabled: activePluginSettings.browserEnabled,
          })
        : undefined;
    if (chromeDevToolsTask) {
      const userMsgId = crypto.randomUUID();
      const assistantMsgId = crypto.randomUUID();
      const nowIso = new Date().toISOString();
      setSection("chat");
      setOpen(true);
      activeSend.current = requestId;
      setSending(true);
      setError("");
      setText("");
      voice.stop();
      speech.stop();
      setLocalEmbeddedMessages((prev) => [
        ...prev,
        {
          id: userMsgId,
          role: "user",
          text: value,
          createdAt: nowIso,
        },
      ]);
      const startedAt = Date.now();
      try {
        const outcome = await runChromeDevToolsTask({
          intent: chromeDevToolsTask,
          onProgress: (progress) => {
            setEmbeddedBrowserRunningNote(
              `${progress.title}${progress.detail ? ` · ${progress.detail}` : ""}`,
            );
          },
        });
        chromeSessionUsedRef.current = true;
        const durationMs = Math.max(200, Date.now() - startedAt);
        setLocalEmbeddedMessages((prev) => [
          ...prev,
          {
            id: assistantMsgId,
            role: "assistant",
            text: outcome.text,
            createdAt: new Date().toISOString(),
            ...(outcome.url
              ? {
                  webNavigation: {
                    url: outcome.url,
                    title: outcome.title || new URL(outcome.url).hostname,
                  },
                }
              : {}),
            ...(outcome.screenshots.length
              ? { chromeScreenshots: outcome.screenshots }
              : {}),
            ...(outcome.diagnostics
              ? { chromeDiagnostics: outcome.diagnostics }
              : {}),
            trace: {
              summary:
                outcome.status === "done"
                  ? "已在原版 Chrome 完成检查与截图"
                  : "已在原版 Chrome 暂停等待你处理",
              durationMs,
              steps: outcome.steps.map((stepText) => ({
                title: stepText,
                status: "done" as const,
              })),
            },
          },
        ]);
      } catch (e) {
        if (activeSend.current === requestId) {
          setError(`原版 Chrome 执行失败：${(e as Error).message}`);
        }
      } finally {
        setEmbeddedBrowserRunningNote("");
        if (activeSend.current === requestId) activeSend.current = "";
        setSending(false);
      }
      return;
    }
    // 多步复合自然语言目标优先由通用任务执行引擎规划 DAG 并渲染统一任务进度卡
    if (
      docked &&
      route &&
      route.kind !== "employees" &&
      !draftOverride &&
      workMode === "smart" &&
      desktopAutoControl &&
      !agent.attachments.length &&
      !plan &&
      !isLocalMediaBatchRequest(value) &&
      !parseVoiceCommand(value) &&
      isCompoundTaskRequest(value)
    ) {
      const opts = workContext(route);
      activeSend.current = requestId;
      setSending(true);
      setError("");
      const pending = new AbortController();
      interpretation.current = pending;
      setEmbeddedBrowserRunningNote("正在拆解复合任务并选择执行方式…");
      try {
        const recentContext = (data?.messages ?? [])
          .slice(-4)
          .filter((m) => m.text?.trim())
          .map((m) => ({
            role: m.role,
            text: m.text.trim().slice(0, 280),
          }));
        const plannedRun = await planTaskEngineRun(
          {
            goal: value,
            recentContext,
            environment: collectTaskEnvironment(opts),
          },
          pending.signal,
        );
        if (
          pending.signal.aborted ||
          !sameDraft() ||
          activeSend.current !== requestId
        )
          return;
        setTaskEngineRuns((prev) => ({ ...prev, [plannedRun.id]: plannedRun }));
        setSection("chat");
        setOpen(true);
        setText("");
        speech.stop();
        voice.stop();
        const nowIso = new Date().toISOString();
        setLocalEmbeddedMessages((old) => [
          ...old,
          { id: crypto.randomUUID(), role: "user", text: value, createdAt: nowIso },
          {
            id: crypto.randomUUID(),
            role: "assistant",
            text: `已为你的目标规划好 ${plannedRun.steps.length} 个受控步骤（${plannedRun.waves.length} 个阶段）。请在下方的统一任务进度卡中核对并确认启动。`,
            createdAt: nowIso,
            taskEngineRunId: plannedRun.id,
          },
        ]);
        return;
      } catch {
        // 无法拆解为受控多步计划时平滑回退到原有单步识别或普通对话
      } finally {
        if (interpretation.current === pending) interpretation.current = null;
        if (activeSend.current === requestId) {
          activeSend.current = "";
          setSending(false);
          setEmbeddedBrowserRunningNote("");
        }
      }
    }
    if (docked && route && route.kind!=="employees" && !draftOverride && workMode==="smart" &&
        !agent.attachments.length && !isLocalMediaBatchRequest(value) && !parseVoiceCommand(value) &&
        !parseAssistantSiteSearch(value) && !parseAssistantWebCommand(value) &&
        canInterpret(value, plan, workContext(route))) {
      const opts=workContext(route);
      activeSend.current=requestId;
      setSending(true);
      setError("");
      const pending = new AbortController();
      interpretation.current=pending;
      setEmbeddedBrowserRunningNote("正在理解你的要求…");
      try {
        const result=await interpretDraft(value,opts,undefined,pending.signal);
        if(pending.signal.aborted || !sameDraft() || activeSend.current!==requestId)return;
        interpretation.current=null;
        setEmbeddedBrowserRunningNote("");
        if(result.chat) protectedChat=true;
        if(result.files){
          let edit=fileProposal(result.files,opts);
          if(edit?.kind==="blocked"){
            setWorkSettings({reason:edit.reason,next:edit.next ?? "manage"});
            return;
          }
          const review=modal.confirm({
            zIndex:2200,width:460,title:"在桌面创建什么？",
            content:<FileReview initial={result.files} opts={opts} onPlan={next=>{
              edit=next;
              review.update({okButtonProps:{disabled:edit?.kind!=="files"}});
            }}/>,
            okText:"在后台创建",cancelText:"取消",autoFocusButton:"cancel",
            okButtonProps:{disabled:edit?.kind!=="files"},
          });
          const accepted=await review;
          if(!accepted || !sameDraft() || activeSend.current!==requestId || edit?.kind!=="files")return;
          suggested=edit;
          reviewedFiles=true;
        }else if(result.plan){
          suggested=result.plan;
          song=result.music;
          if(suggested.kind==="web" && !readAutoApproveSafeOps()){
            let rememberSafe = false;
            const accepted=await modal.confirm({zIndex:2200,title:"在后台浏览？",
              content:<>
                <p>{new URL(suggested.url).hostname}</p>
                <p>{value}</p>
                <label style={{display:"inline-flex",alignItems:"center",gap:6,marginTop:8,fontSize:12,opacity:0.85,cursor:"pointer"}}>
                  <input type="checkbox" onChange={(e)=>{rememberSafe = e.target.checked;}} />
                  本次会话内低危后台操作免重复确认
                </label>
              </>,
              okText:"开始浏览",cancelText:"取消",autoFocusButton:"cancel"});
            if(!accepted || !sameDraft() || activeSend.current!==requestId)return;
            if(rememberSafe) saveAutoApproveSafeOps(true);
          }
        }
      }catch{
        if(isCurrent())setError("这次没有派单。请核对原话后重试。");
        return;
      }finally{
        if(interpretation.current===pending)interpretation.current=null;
        if(activeSend.current===requestId){
          activeSend.current="";
          setSending(false);
          setEmbeddedBrowserRunningNote("");
        }
      }
    }
    const isolated = protectedChat && !chatOnly(workMode,desktopAutoControl) ? undefined : suggested ?? plan;
    const playback = song ?? ((isolated?.kind === "child" || isolated?.kind === "worker") && musicPlayback(value));
    if (isolated) {
      if (isolated.kind === "blocked") {
        if (isolated.next)
          setWorkSettings({ reason: isolated.reason, next: isolated.next });
        else setError(isolated.reason);
        return;
      }
      if (agent.attachments.length) {
        setError("请单独发送这条操作指令。附件已保留。");
        return;
      }
      if (isolated.kind === "tools") {
        try {
          if (isolated.tool === "child" && workOptions().autoChild)
            await setupChild();
          else await openWorkTools(isolated.tool);
          if (isCurrent()) setText("");
        } catch (e) {
          if (isCurrent()) setError((e as Error).message);
        }
        return;
      }
      const effectiveDesktopMode = resolveDesktopExecutionModeFromText(
        value,
        desktopExecutionMode,
      );
      const isLowRiskFilesOp = isolated.kind === "files" && !reviewedFiles;
      const skipSafeConfirm = isLowRiskFilesOp && readAutoApproveSafeOps();
      if (
        !skipSafeConfirm &&
        (isolated.kind === "worker" ||
          isolated.kind === "child" ||
          (isolated.kind === "assist" && effectiveDesktopMode === "drive") ||
          isLowRiskFilesOp)
      ) {
        const foreground = isolated.kind === "assist";
        let rememberSafe = false;
        const accepted = await modal.confirm({
          zIndex: 2200,
          title:
            isolated.kind === "files"
              ? isolated.numberedFolders ? "在后台建 " + isolated.numberedFolders + " 个文件夹？" : "在后台创建并核验文件？"
              : playback
                ? "在独立桌面点歌？"
              : foreground
                ? "允许小序使用这台电脑的鼠标和键盘？"
                : "在 AI 桌面上执行？",
          content:
            isolated.kind === "files" ? (
              <>
                <p>
                  {isolated.name} · {isolated.summary}
                </p>
                {!isolated.numberedFolders && <p>{value}</p>}
                <p>{isolated.numberedFolders ? "只补齐缺少的文件夹，不占用鼠标和键盘。" : "小序将在后台处理，不占用鼠标和键盘，也不会覆盖同名文件。"}</p>
                <label style={{display:"inline-flex",alignItems:"center",gap:6,marginTop:8,fontSize:12,opacity:0.85,cursor:"pointer"}}>
                  <input type="checkbox" onChange={(e)=>{rememberSafe = e.target.checked;}} />
                  本次会话内低危后台操作免重复确认
                </label>
              </>
            ) : (
              <>
                {playback && <p><strong>{playback.player} · 《{playback.title}》</strong></p>}
                <p>
                  {isolated.name.replace(/^AI子会话 · (.+)$/u, "$1 的 AI 桌面")}{!playback && " · " + value}
                </p>
                {playback && <p>不占用当前鼠标和键盘。播放器可能需要登录，声音取决于独立桌面的音频设置。</p>}
                <p>
                  {playback ? (isolated.kind === "child" ? "首次连接需授权，两个桌面共享文件。连接失败会停止。" : "连接失败会停止。") : foreground
                    ? "全自动驾驶期间请暂时不要移动鼠标或打字。Windows 1.22.3 起按一次 Esc 即可退出。需要同时使用电脑时，可选择「后台无鼠标」或独立 AI 桌面。"
                    : isolated.kind === "child"
                      ? "你可以继续使用电脑。首次连接需要你授权，两个桌面可以访问相同的文件。连接失败时任务会停止。"
                      : "你可以继续使用当前电脑。"}
                </p>
              </>
            ),
          okText: "开始操作",
          cancelText: "取消",
          autoFocusButton: "cancel",
        });
        if (!accepted || !isCurrent() || activeSend.current) return;
        if ((suggested && !sameDraft()) || (isolated.kind === "child" && childHost.current !== initialChildHost)) return;
        if (isLowRiskFilesOp && rememberSafe) saveAutoApproveSafeOps(true);
      }
      activeSend.current = requestId;
      setSending(true);
      setError("");
      setSection("chat");
      setOpen(true);
      setText("");
      speech.stop();
      voice.stop();
      const live = () => isCurrent() && activeSend.current === requestId;
      const append = (
        role: "assistant" | "user",
        body: string,
        desktopTaskId?: string,
      ) => {
        if (live())
          setLocalEmbeddedMessages((old) => [
            ...old,
            {
              id: crypto.randomUUID(),
              role,
              text: body,
              createdAt: new Date().toISOString(),
              ...(desktopTaskId ? { desktopTaskId } : {}),
            },
          ]);
      };
      append("user", value);
      try {
        if (isolated.kind === "web") {
          setWebPaused(false);
          const job = browserRun(
            isolated,
            (note) => {
              if (live()) setEmbeddedBrowserRunningNote(note);
            },
            live,
          );
          backgroundRun.current = job;
          append("assistant", await job.execute());
        } else {
          const childLive = () => live() && childHost.current === initialChildHost && initialChildHost.enabled;
          const selected = isolated.kind === "child"
            ? await prepareChild(isolated.host, isolated.expected, childLive, setEmbeddedBrowserRunningNote)
            : isolated;
          const snapshot = await desktop.refetch();
          if (!live()) return;
          if (isolated.kind === "child" && (!childLive() || selected.name !== isolated.name))
            throw new Error("已停止连接，未派发任务。");
          const target = snapshot.data?.devices.find(
            (d) => d.id === selected.id,
          );
          if (
            snapshot.error ||
            !target ||
            !target.online ||
            !target.crossWindowAuthorized ||
            target.name !== selected.name ||
            ((isolated.kind === "worker" || isolated.kind === "child") && target.id === localDesktopId) ||
            (isolated.kind === "child" && target.engineReady !== true) ||
            ((isolated.kind === "assist" ||
              (isolated.kind === "files" && workMode === "assist")) &&
              nativeDesktop &&
              target.id !== localDesktopId)
          )
            throw new Error("电脑连接已变化，未向其他设备发送任务。");
          const response = await api(
            "/my-workspace/assistant/desktop/tasks",
            "POST",
            {
              deviceId: target.id,
              instruction: isolated.instruction,
              requestId,
              ...(isolated.kind === "files"
                ? { requireFilePlan: true }
                : { executionMode: effectiveDesktopMode }),
            },
            requestId,
          );
          if (isolated.kind === "files") {
            append(
              "assistant",
              "已提交给「" + target.name + "」在后台处理。你可以继续使用电脑。\n" + isolated.summary,
              response.data?.id,
            );
          } else if (isolated.kind === "assist" && response.data?.id) {
            append(
              "assistant",
              "已提交给「" + target.name + "」。可在下方任务卡查看进度、暂停或停止操作。",
              response.data.id,
            );
          } else {
            append(
              "assistant",
              "已提交给 " +
                target.name.replace(/^AI子会话 · (.+)$/u, "$1 的 AI 桌面") +
                "。在「我的电脑」查看进度、暂停或停止任务。",
            );
          }
          if (live()) {
            if (
              isolated.kind === "assist" ||
              (isolated.kind === "files" && workMode === "assist")
            )
              setWorkMode("smart");
            if (isolated.kind !== "files" && !(isolated.kind === "assist" && response.data?.id) && !playback)
              setSection("desktop");
            void desktop.refetch();
          }
        }
      } catch (e) {
        if (live() && (isolated.kind === "files" || isolated.kind === "child" || isolated.kind === "assist"))
          setText((prev) => prev || value);
        append("assistant", "任务已停止或结果待核对 · " + (e as Error).message);
      } finally {
        if (activeSend.current === requestId) {
          backgroundRun.current = null;
          activeSend.current = "";
          setEmbeddedBrowserRunningNote("");
          setWebPaused(false);
          setSending(false);
        }
      }
      return;
    }
    const liveEmbeddedState = getLatestEmbeddedBrowserState();
    const surfaceDecision =
      docked &&
      !protectedChat &&
      draftOverride?.mode !== "chat" &&
      !agent.attachments.length
        ? resolveBrowserSurface({
            instruction: value,
            settings: activePluginSettings,
            isDesktopApp: nativeDesktop,
            extensionConnected: isBrowserExtensionDetected(),
            detectedBrowserFamily: detectBrowserFamily(),
            hasActiveEmbeddedTab: Boolean(
              liveEmbeddedState?.open && liveEmbeddedState.frameKey,
            ),
            chromeDevToolsAvailable: canUseChromeDevTools(),
          })
        : undefined;
    if (
      surfaceDecision?.surface === "unavailable" &&
      surfaceDecision.explicit &&
      /(?:chrome|edge|brave|opera|vivaldi|浏览器|localhost|127\.0\.0\.1)/i.test(
        value,
      )
    ) {
      setError(surfaceDecision.reason);
      message.warning(surfaceDecision.reason);
      return;
    }
    const embeddedBrowserTask =
      docked &&
      !protectedChat &&
      draftOverride?.mode !== "chat" &&
      !agent.attachments.length &&
      surfaceDecision?.surface !== "prefer_tool" &&
      surfaceDecision?.surface !== "unavailable"
        ? parseEmbeddedBrowserTask(value, liveEmbeddedState, user.id)
        : undefined;
    if (embeddedBrowserTask) {
      const userMsgId = crypto.randomUUID();
      const assistantMsgId = crypto.randomUUID();
      const nowIso = new Date().toISOString();
      setSection("chat");
      setOpen(true);
      setBrowserSidebarOpen(true);
      activeSend.current = requestId;
      setSending(true);
      setError("");
      setText("");
      voice.stop();
      speech.stop();
      setLocalEmbeddedMessages((prev) => [
        ...prev,
        {
          id: userMsgId,
          role: "user",
          text: value,
          createdAt: nowIso,
        },
      ]);
      const startedAt = Date.now();
      try {
        const outcome = await runEmbeddedBrowserTask({
          intent: embeddedBrowserTask,
          owner: user.id,
          onProgress: (progress) => {
            setEmbeddedBrowserRunningNote(
              `${progress.title}${progress.detail ? ` · ${progress.detail}` : ""}`,
            );
          },
        });
        const durationMs = Math.max(200, Date.now() - startedAt);
        setLocalEmbeddedMessages((prev) => [
          ...prev,
          {
            id: assistantMsgId,
            role: "assistant",
            text: outcome.text,
            createdAt: new Date().toISOString(),
            ...(outcome.url
              ? {
                  webNavigation: {
                    url: outcome.url,
                    title: outcome.title || new URL(outcome.url).hostname,
                  },
                }
              : {}),
            trace: {
              summary:
                outcome.status === "done"
                  ? "已在右侧浏览器完成网页操作"
                  : "已在右侧浏览器暂停等待你接手",
              durationMs,
              steps: outcome.steps.map((stepText) => ({
                title: stepText,
                status: "done" as const,
              })),
            },
          },
        ]);
      } catch (e) {
        if (activeSend.current === requestId) {
          setError(`右侧浏览器自动操作失败：${(e as Error).message}`);
        }
      } finally {
        setEmbeddedBrowserRunningNote("");
        if (activeSend.current === requestId) activeSend.current = "";
        setSending(false);
      }
      return;
    }
    const directSiteSearch =
      docked && !protectedChat &&
      draftOverride?.mode !== "chat" &&
      !agent.attachments.length
        ? parseAssistantSiteSearch(value)
        : undefined;
    if (directSiteSearch) {
      const userMsgId = crypto.randomUUID();
      const assistantMsgId = crypto.randomUUID();
      const nowIso = new Date().toISOString();
      setSection("chat");
      setOpen(true);
      setBrowserSidebarOpen(true);
      const openedInSide = openInEmbeddedBrowser(directSiteSearch.url, user.id);
      if (!openedInSide) {
        openAssistantWebsite(directSiteSearch.url, user.id);
      }
      setError("");
      setText("");
      voice.stop();
      speech.stop();
      setLocalEmbeddedMessages((prev) => [
        ...prev,
        {
          id: userMsgId,
          role: "user",
          text: value,
          createdAt: nowIso,
        },
        {
          id: assistantMsgId,
          role: "assistant",
          text: openedInSide
            ? `已在右侧浏览器打开${directSiteSearch.siteTitle}并搜索「${directSiteSearch.query}」。你可以直接在右侧浏览搜索结果，或告诉我继续查找其他内容。`
            : `已为你打开${directSiteSearch.siteTitle}搜索「${directSiteSearch.query}」，如需继续查找请随时告知。`,
          createdAt: new Date().toISOString(),
          webNavigation: {
            url: directSiteSearch.url,
            title: directSiteSearch.title,
          },
          trace: {
            summary: `已在右侧浏览器打开${directSiteSearch.siteTitle}搜索结果`,
            durationMs: 120,
            steps: [
              {
                title: `识别站点搜索意图：${directSiteSearch.siteTitle} · ${directSiteSearch.query}`,
                status: "done",
              },
              {
                title: openedInSide
                  ? "自动展开右侧浏览器并加载搜索结果页"
                  : "打开目标搜索结果页",
                status: "done",
              },
            ],
          },
        },
      ]);
      return;
    }
    const publicSearch = shouldSearch(value);
    const execution = docked && !publicSearch && !protectedChat ? resolveDraft(value) : undefined;
    const target = execution?.kind;
    const selected = protectedChat ? {mode:"chat" as const} : docked ? draftOverride : undefined;
    const localMediaBatchBypassDesktop =
      !selected && isLocalMediaBatchRequest(value);
    const automatic = docked && (!selected || selected.mode === "local");
    const sendToBrowser = browserMode || selected?.mode === "cloud";
    const selectedDeviceId =
      selected?.mode === "desktop" || selected?.mode === "local"
        ? selected.deviceId
        : desktopMode && !localMediaBatchBypassDesktop
          ? desktopDeviceId
          : undefined;
    const nativeAppRequest = !selected && !agent.attachments.length && isNativeAppRequest(value);
    let confirmedDesktopId: string | false = false;
    if (docked && (nativeAppRequest || execution?.kind==="desktop")) {
      const named=execution?.kind==="desktop" && execution.deviceName;
      const matches=desktop.data?.devices.filter(d=>named
        ? d.name.trim().toLowerCase()===named.trim().toLowerCase()
        : d.id===(selectedDeviceId ?? desktopTargetId));
      const effectiveMode = resolveDesktopExecutionModeFromText(
        value,
        desktopExecutionMode,
      );
      if (matches?.length===1) {
        if (effectiveMode === "drive") {
          const accepted=await modal.confirm({
            zIndex:2200, title:"允许小序操作电脑？",
            content:<><p>{matches[0].name} · {value}</p><p>这个任务可能使用鼠标和键盘。想继续使用电脑，可以取消后选择「预演 / 画圈引导 / 后台无鼠标」或「独立工作」。</p></>,
            okText:"允许本次操作",cancelText:"取消",autoFocusButton:"cancel",
          });
          if (!accepted || !isCurrent() || activeSend.current) return;
        }
        confirmedDesktopId=matches[0].id;
      } else {
        setWorkSettings({reason:"请先连接并选择要操作的电脑。", next: nativeDesktop && !localDevice ? "connect":"manage"});
        return;
      }
    }
    const siteRequest =
      !publicSearch &&
      !externalMode &&
      !nativeAppRequest &&
      (!target || target === "site" || target === "pending");
    const websiteRequest =
      siteRequest && selected?.mode !== "chat" && !agent.attachments.length
        ? parseAssistantWebsiteRequest(value)
        : undefined;
    const autoOpenSideBrowser =
      docked &&
      selected?.mode !== "chat" &&
      !agent.attachments.length &&
      (Boolean(websiteRequest) ||
        shouldOpenSideBrowser(value) ||
        (execution?.kind === "desktop" && Boolean(execution.localBrowser)) ||
        execution?.kind === "browser");
    const browsingUrl = autoOpenSideBrowser
      ? websiteRequest?.destination?.url || extractBrowsingTargetUrl(value)
      : undefined;
    if (autoOpenSideBrowser && !websiteRequest) {
      setBrowserSidebarOpen(true);
      if (browsingUrl) openInEmbeddedBrowser(browsingUrl, user.id);
    }
    const webOpenResult = websiteRequest
      ? websiteRequest.destination
        ? openAssistantWebsite(websiteRequest.destination.url, user.id)
        : prepareAssistantWebsite(requestId, user.id)
      : undefined;
    if (docked || section !== "browser" || !browserMode) setSection("chat");
    setOpen(true);
    activeSend.current = requestId;
    setSending(true);
    setError("");
    voice.stop();
    speech.stop();
    if (voiceReply && voiceStatus.data?.ready) speech.prepare();
    try {
      if (
        draftStart.current && draftStart.current.anchor !== anchorRequest && (
          (automatic && !selected && !agent.attachments.length &&
            (classifyAssistantFollowup(value) || canConsiderAssistantFollowup(value))) ||
          (target === "desktop" && agent.attachments.length > 0 && desktopFolderAttachmentFollowup(value))
        )
      )
        throw new Error(
          "编写这条指令时，对话的操作目标已变化。请核对最近的任务，再重新输入或选择本条目标。",
        );
      if (agent.attachments.length && (sendToBrowser || selected?.mode === "local"))
        throw new Error("网页操作请单独发送文字。要把附件复制到电脑，请选择「我的电脑」并写明目标文件夹。");
      if (
        execution?.kind === "desktop" &&
        !execution.deviceName &&
        localDevice &&
        desktopTargetId === localDevice.id &&
        localClient.data?.engineReady === false
      )
        throw new Error(desktopReceiverProblem(localDevice, localClient.data));
      if (sendToBrowser) {
        const epoch = desktopSetupLifecycle.current.epoch;
        const current = await browser.refetch();
        if (
          !desktopSetupLifecycle.current.mounted ||
          desktopSetupLifecycle.current.epoch !== epoch ||
          currentOwner.current !== user.id
        )
          return;
        if (current.error || !current.data?.ready)
          throw new Error(
            current.data?.note || "独立浏览器暂不可用，未切换到其他执行位置。",
          );
        if (
          current.data.tasks.some(
            (task) => isActiveBrowserTask(task) && task.mode !== "BROWSE",
          )
        ) {
          message.info(
            "已显示当前浏览器任务。指令已保留，请先继续或停止当前任务，无需重复发送。",
          );
          return;
        }
      }
      if (selectedDeviceId) {
        const current = await desktop.refetch();
        if (
          !desktopSetupLifecycle.current.mounted ||
          currentOwner.current !== user.id
        )
          return;
        if (current.error || !current.data)
          throw new Error("暂时无法核对电脑任务，请刷新后重试。");
        const currentDevice = current.data.devices.find(
          (device) => device.id === selectedDeviceId,
        );
        if (!currentDevice)
          throw new Error(
            "所选电脑的连接已变化，请重新选择后发送；未切换到其他电脑。",
          );
        const problem = desktopReceiverProblem(currentDevice, localClient.data);
        if (problem) throw new Error(problem);
        const last = data.messages.at(-1);
        const retryingTurn = data.state === "FAILED" && last?.role === "user" &&
          !last.source && last.text === value.trim() ? last.id : null;
        if (
          current.data.tasks.some(
            (task) =>
              task.deviceId === selectedDeviceId && isRunningDesktopTask(task) &&
              (!retryingTurn || task.requestId !== retryingTurn),
          )
        ) {
          message.info(
            "电脑正在执行上一条任务，请稍候或点击停止后再发送。",
          );
          return;
        }
      }
      if (selected?.mode === "local") {
        const pageRoute = classifyAssistantExecution(value);
        if (pageRoute.kind !== "desktop" || !pageRoute.localBrowser)
          throw new Error("请说明要在本地网页执行的操作，或切换本条目标。");
        const currentClient = await localClient.refetch();
        if (!isCurrent()) return;
        if (desktopTargetId !== selected.deviceId || currentClient.error ||
            !currentClient.data?.connected || currentClient.data.deviceId !== selected.deviceId)
          throw new Error("本地浏览器连接已变化，请重新选择这台电脑后发送。");
      }
      if (sendToBrowser)
        revealBrowserAfter.current = new Set(
          (
            queryClient.getQueryData<BrowserState>([
              "assistant-browser",
              user.id,
            ])?.tasks || []
          ).map((task) => task.id),
        );
      const nativeDesktopDeviceId = nativeAppRequest
        ? await verifiedNativeDevice(effectiveAutoDesktopTargetId)
        : undefined;
      if (!isCurrent()) return;
      if (nativeAppRequest && !nativeDesktopDeviceId)
        throw new Error(
          (localDevice &&
            desktopReceiverProblem(localDevice, localClient.data)) ||
            "请在「我的电脑」检查本机连接和授权。已选择其他常用电脑时，请在指令中写明目标电脑。",
        );
      const screenContext = siteRequest ? captureScreenContext() : undefined;
      const desktopExecutionDeviceId = localMediaBatchBypassDesktop
        ? undefined
        : selected?.mode === "chat" || sendToBrowser
          ? undefined
          : selectedDeviceId ??
            (docked ? effectiveAutoDesktopTargetId : desktopDeviceId);
      const input = {
        message: value.trim(),
        version: activeConversationVersion ?? data.version,
        requestId,
        includePersonalContext: siteRequest && includeContext,
        includeMemory: siteRequest && includeMemory,
        attachmentIds: agent.attachments.map((f) => f.id),
        ...(siteRequest && chatModel && chatModel !== AUTO_CHAT_MODEL_ID ? { model: chatModel } : {}),
        ...(screenContext ? { screenContext } : {}),
        desktopDeviceId: desktopExecutionDeviceId,
        ...(desktopExecutionDeviceId
          ? {
              desktopExecutionMode: resolveDesktopExecutionModeFromText(
                value,
                desktopExecutionMode,
              ),
            }
          : {}),
        ...(nativeDesktopDeviceId ? { nativeDesktopDeviceId } : {}),
        ...(automatic ? { autoExecution: true } : {}),
        ...(docked && data.supportsDesktopConfirmation && (automatic || selectedDeviceId)
          ? { confirmedDesktopId } : {}),
        ...(selected?.mode === "chat" ? { explicitChat: true } : {}),
        ...(sendToBrowser ? { browserExecution: true } : {}),
        webOpenResult,
      };
      const submittedAt = Date.now();
      const submittedText = input.message;
      const submittedAttachments = agent.attachments.slice();
      const submittedDraftOverride = draftOverride;
      let clearedInputEarly = false;
      const wakeTimers: number[] = [];
      const restoreDraftInput = () => {
        setText((current) => current || submittedText);
        setDraftOverride(submittedDraftOverride);
        if (submittedAttachments.length) {
          setAgent((previous) => {
            const existing = new Set(previous.attachments.map((f) => f.id));
            return {
              ...previous,
              attachments: [
                ...previous.attachments,
                ...submittedAttachments.filter((f) => !existing.has(f.id)),
              ],
            };
          });
        }
      };
      // 发送瞬间 0ms 乐观上屏用户气泡并清空输入框，避免等完整轮询才看到消息
      setOptimisticUserMsg({
        requestId,
        id: requestId,
        role: "user",
        text: submittedText,
        createdAt: new Date(submittedAt).toISOString(),
        ...(submittedAttachments.length
          ? { attachments: submittedAttachments }
          : {}),
      });
      setLocalSubStream(null);
      setText((current) => (current.trim() === submittedText ? "" : current));
      setDraftOverride(undefined);
      stagedPagePrefix.current = undefined;
      setAgent((previous) => ({
        ...previous,
        attachments: previous.attachments.filter(
          (file) => !input.attachmentIds.includes(file.id),
        ),
      }));
      clearedInputEarly = true;
      // 发送后立即唤醒本机订阅桥，省去默认 1.3s 轮询起步空等
      const ownerId = String(user.id);
      wakeSubscriptionInference(ownerId);
      wakeTimers.push(
        window.setTimeout(() => wakeSubscriptionInference(ownerId), 150),
        window.setTimeout(() => wakeSubscriptionInference(ownerId), 450),
      );
      try {
        const { conversation, reply } = await api(
          "/my-workspace/assistant",
          "POST",
          input,
        )
          .then(({ data }: { data: AssistantConversation }) => ({
            conversation: data,
            reply: data.messages.at(-1),
          }))
          .catch(async (cause) => {
            if (!isCurrent() || !canRecoverAssistantSend(cause)) throw cause;
            setCheckingSend(true);
            const recovered = await recoverAssistantSend({
              requestId,
              submittedAt,
              isCurrent,
              read: async () => {
                const result = await q.refetch();
                return result.isSuccess ? result.data.data : undefined;
              },
            });
            if (!recovered) throw cause;
            return recovered;
          });
        if (!isCurrent()) return;
        queryClient.setQueryData(["personal-assistant", user.id], {
          data: conversation,
        });
        setOptimisticUserMsg(null);
        setLocalSubStream(null);
        const latest = reply;
        const latestIsCurrent = conversation.messages.at(-1)?.id === latest?.id;
        if (
          siteRequest &&
          conversation.state === "FAILED" &&
          latest?.role !== "assistant" &&
          (input.model ?? modelCatalog.data?.defaultModel)?.startsWith("agentai/")
        )
          void modelCatalog.refetch();
        if (
          conversation.state === "FAILED" &&
          latest?.role !== "assistant" &&
          clearedInputEarly
        ) {
          // 发送未完成时自动回填草稿与附件，避免用户丢失输入
          restoreDraftInput();
        }
        void jobs.refetch();
        const conversationIdle = conversation.state === "IDLE" && latestIsCurrent;
        if (desktopMode || latest?.desktopTaskId) await desktop.refetch();
        if (browserMode || latest?.browserTaskId) await browser.refetch();
        if (!isCurrent()) return;
        if (conversationIdle && latest?.browserTaskId) {
          setSelectedBrowserTaskId(latest.browserTaskId);
          revealBrowserAfter.current = null;
          if (docked) {
            setBrowserSidebarOpen(true);
            if (browsingUrl) openInEmbeddedBrowser(browsingUrl, user.id);
          } else setSection("browser");
        } else if (docked && conversationIdle && latest?.desktopTaskId) {
          const isLocalBrowserTask =
            autoOpenSideBrowser ||
            (execution?.kind === "desktop" && Boolean(execution.localBrowser));
          if (isLocalBrowserTask) {
            setBrowserSidebarOpen(true);
            if (browsingUrl) openInEmbeddedBrowser(browsingUrl, user.id);
          }
        }
        if (conversationIdle && latest?.role === "assistant") {
          // 支持右侧内嵌浏览器（桌面端原生 WebView2 或浏览器扩展）时，若后端刚解析出官网地址（如“打开163邮箱”），直接在已展开的右侧内嵌浏览器加载
          if (
            websiteRequest &&
            !websiteRequest.destination &&
            latest.webNavigation?.url
          ) {
            openInEmbeddedBrowser(latest.webNavigation.url, user.id);
          }
          const matchedGroupHref = latest.evidence
            ?.find(
              (item) =>
                item.ok !== false &&
                typeof item.href === "string" &&
                /[?&]group=[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i.test(
                  item.href,
                ),
            )
            ?.href;
          const groupIdMatch = matchedGroupHref?.match(
            /[?&]group=([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i,
          );
          if (groupIdMatch?.[1]) {
            void queryClient.invalidateQueries({
              queryKey: ["employee-tasks", user.id],
            });
            void queryClient.invalidateQueries({
              queryKey: ["assistant-employees", user.id],
            });
            setSelectedEmployee(`group:${groupIdMatch[1]}`);
            if (docked) setStage("employees", { effect: "ripple" });
            else {
              setSection("employees");
              setOpen(true);
            }
          }
          const tool = available.find((entry) => entry.id === latest.navigation);
          if (tool) {
            navigate(tool.path);
            setOpen(false);
          }
        }
        if (
          playbackAllowed.current &&
          !document.hidden &&
          voiceStatus.data?.ready &&
          latest?.role === "assistant" &&
          conversationIdle
        )
          void speech.read(latest.id);
        else speech.stop();
      } catch (innerErr) {
        if (clearedInputEarly && isCurrent()) {
          setOptimisticUserMsg(null);
          setLocalSubStream(null);
          restoreDraftInput();
        }
        throw innerErr;
      } finally {
        for (const t of wakeTimers) window.clearTimeout(t);
      }
    } catch (e) {
      if (!isCurrent()) return;
      speech.stop();
      setError(
        (webOpenResult === "opened" || webOpenResult === "embedded"
          ? "网页已打开，但对话保存失败："
          : webOpenResult === "requested"
            ? "已发出打开网页请求，但对话保存失败："
            : webOpenResult === "pending"
              ? "网站查询未完成，请关闭等待页后重试："
              : "") + (e as Error).message,
      );
    } finally {
      try {
        if (isCurrent()) {
          await q.refetch();
          void serverThreadsQuery.refetch();
          if (includeMemory) void memory.refetch();
        }
      } finally {
        if (activeSend.current === requestId) activeSend.current = null;
        if (isCurrent()) {
          if (!playbackAllowed.current) speech.stop();
          setOptimisticUserMsg(null);
          setLocalSubStream(null);
          setCheckingSend(false);
          setSending(false);
        }
      }
    }
  };
  const execute = async (action: AssistantAction) => {
    if (executing) return;
    setExecuting(action.id);
    setError("");
    voice.stop();
    speech.stop();
    try {
      const result = (
        await api("/my-workspace/assistant/actions", "POST", { id: action.id })
      ).data as AssistantAction;
      if (result.status === "FAILED") message.error(result.note);
      else if (result.status === "SUBMITTED") message.success("任务状态已更新");
      await Promise.all([q.refetch(), activity.refetch()]);
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setExecuting(null);
    }
  };
  const closeVoice = () => {
    voiceStartAttempt.current++;
    voiceStartPending.current = false;
    setCheckingVoiceTarget(false);
    gptVoice.stop();
    setVoiceVisible(false);
  };
  type VoiceStartOverride =
    | { mode: "site" }
    | { mode: "device"; deviceId: string };
  const startVoiceWithTarget = async (override?: VoiceStartOverride) => {
    if (!allowed) return;
    // An existing call keeps its bound target and can always be interrupted.
    if (!override && gptVoice.active) {
      if (gptVoice.state === "speaking") gptVoice.interrupt();
      setVoiceVisible(true);
      return;
    }
    if (docked && (workMode!=="smart" || !desktopAutoControl)) {
      if (!override) {
        message.info("当前模式使用语音输入，核对文字后再发送。");
        voice.start(text,4000);
      } else message.info("请先切换到智能模式并允许自动操作。");
      return;
    }
    if (!override && voiceStartPending.current) return;
    if (!override && (desktopConnecting || desktopProblem || browserProblem)) {
      message.info(desktopProblem || browserProblem || "请先完成本机连接");
      return;
    }
    if (!activeVoiceStatus?.ready) {
      void voiceStatus.refetch();
      void realtimeStatus.refetch();
      return;
    }
    if (sending || executing || uploading || data?.state === "PENDING") return;
    const nextBrowserMode = override ? false : browserMode;
    const nextDesktopMode = override
      ? override.mode === "device"
      : desktopMode;
    const nextExternalMode = nextDesktopMode || nextBrowserMode;
    if (nextExternalMode && !useRealtime) {
      message.info("外部操作请使用实时语音或文字输入。");
      return;
    }
    const attempt = ++voiceStartAttempt.current;
    const owner = user.id;
    const epoch = desktopSetupLifecycle.current.epoch;
    const capturedDeviceId = override
      ? override.mode === "device"
        ? override.deviceId
        : undefined
      : docked
        ? desktopTargetId
        : desktopDeviceId;
    const nextExecutionLabel = override
      ? override.mode === "device"
        ? `我的电脑 · ${desktop.data?.devices.find((entry) => entry.id === override.deviceId)?.name || "已连接电脑"}`
        : "网站内 · 可看屏与操控"
      : selectedVoiceExecutionLabel;
    const isCurrent = () =>
      desktopSetupLifecycle.current.mounted &&
      desktopSetupLifecycle.current.epoch === epoch &&
      currentOwner.current === owner &&
      voiceStartAttempt.current === attempt;
    voiceStartPending.current = true;
    try {
      if (docked && override?.mode !== "site" && (capturedDeviceId || onlineAuthorizedDevices.length) && !readAutoApproveSafeOps()) {
        const device = desktop.data?.devices.find((entry) => entry.id === capturedDeviceId);
        let rememberSafe = false;
        const accepted = await modal.confirm({
          zIndex: 2200,
          title: "允许本次语音通话操作电脑？",
          content: (
            <>
              <p>
                {(device ? "当前选择了「" + device.name + "」。" : "") +
                  "通话期间，小序可按语音指令使用已授权电脑的鼠标和键盘，不会逐条询问。想逐条确认，请取消后使用麦克风听写。"}
              </p>
              <label style={{display:"inline-flex",alignItems:"center",gap:6,marginTop:8,fontSize:12,opacity:0.85,cursor:"pointer"}}>
                <input type="checkbox" onChange={(e)=>{rememberSafe = e.target.checked;}} />
                本次会话免重复确认
              </label>
            </>
          ),
          okText: "开始通话", cancelText: "取消", autoFocusButton: "cancel",
        });
        if (!accepted || !isCurrent()) return;
        if (rememberSafe) saveAutoApproveSafeOps(true);
      }
      const checkNativeTarget = docked && nativeDesktop && !!capturedDeviceId;
      if (checkNativeTarget) setCheckingVoiceTarget(true);
      const nativeDesktopDeviceId = checkNativeTarget
        ? await verifiedNativeDevice(capturedDeviceId)
        : undefined;
      if (!isCurrent()) return;
      if (nextBrowserMode) {
        setCheckingVoiceTarget(true);
        const current = await browser.refetch();
        if (!isCurrent()) return;
        if (current.error || !current.data?.ready)
          throw new Error(
            current.data?.note || "独立浏览器暂不可用，未切换到其他执行位置。",
          );
      }
      if (nextDesktopMode) {
        setCheckingVoiceTarget(true);
        const current = await desktop.refetch();
        if (!isCurrent()) return;
        const device = current.data?.devices.find(
          (entry) => entry.id === capturedDeviceId,
        );
        if (current.error || !device)
          throw new Error(
            "所选电脑的连接已变化，请重新选择后开始语音；未切换到其他电脑。",
          );
        const problem = desktopReceiverProblem(device, localClient.data);
        if (problem) throw new Error(problem);
      }
      if (!isCurrent()) return;
      if (nextBrowserMode)
        revealBrowserAfter.current = new Set(
          (
            queryClient.getQueryData<BrowserState>([
              "assistant-browser",
              user.id,
            ])?.tasks || []
          ).map((task) => task.id),
        );
      activeVoiceDesktopLabel.current = nextExecutionLabel;
      voice.stop();
      speech.stop();
      // Starting or stopping a call never opens or closes the text chat panel.
      setVoiceVisible(true);
      await gptVoice.start({
        includePersonalContext: nextExternalMode ? false : includeContext,
        includeMemory: nextExternalMode ? false : includeMemory,
        ...(docked && override?.mode !== "site" ? { autoExecution: true as const } : {}),
        ...(nativeDesktopDeviceId ? { nativeDesktopDeviceId } : {}),
        ...(useRealtime && nextBrowserMode ? { browserExecution: true } : {}),
        ...((docked || useRealtime) && capturedDeviceId
          ? { desktopDeviceId: capturedDeviceId }
          : {}),
      });
    } catch (cause) {
      if (isCurrent()) message.info((cause as Error).message);
    } finally {
      if (isCurrent()) {
        voiceStartPending.current = false;
        setCheckingVoiceTarget(false);
      }
    }
  };
  const startVoice = () => {
    void startVoiceWithTarget();
  };
  const switchVoiceToSiteScreen = async () => {
    const wasActive = gptVoice.active;
    rememberDesktop();
    if (wasActive) {
      gptVoice.stop();
      await startVoiceWithTarget({ mode: "site" });
      message.info("已切回网站内看屏与鼠键操控模式");
      return;
    }
    message.info("已切回网站内看屏与鼠键操控模式");
  };
  const switchVoiceToDesktopScreen = async () => {
    const preferredId = desktopTargetId || preferredDeviceId;
    const onlineDevice =
      desktop.data?.devices.find(
        (device) =>
          device.id === preferredId &&
          device.online &&
          !desktopReceiverProblem(device, localClient.data),
      ) ||
      desktop.data?.devices.find(
        (device) =>
          device.online && !desktopReceiverProblem(device, localClient.data),
      );
    if (!onlineDevice) {
      closeVoice();
      voice.stop();
      speech.stop();
      setSection("desktop");
      setOpen(true);
      message.info("请先在“我的电脑”配对并保持电脑在线，再开启本机鼠标键盘操控");
      return;
    }
    const wasActive = gptVoice.active;
    rememberDesktop(onlineDevice.id);
    if (wasActive) {
      gptVoice.stop();
      await startVoiceWithTarget({ mode: "device", deviceId: onlineDevice.id });
      message.info(`已切换到 ${onlineDevice.name}，支持本机全局鼠标键盘操控`);
      return;
    }
    message.info(`已切换到 ${onlineDevice.name}，点击通话即可操控本机鼠标键盘`);
  };
  const openVoiceSettings = () => {
    closeVoice();
    voice.stop();
    speech.stop();
    setSection("voice");
    setOpen(true);
  };
  const openPanel = (tab: "chat" | "activity" | "voice" = "chat") => {
    if (tab === "voice") {
      startVoice();
      return;
    }
    if (tab !== "chat" || !gptVoice.active) closeVoice();
    voice.stop();
    speech.stop();
    setSection(allowed ? tab : "activity");
    setOpen(true);
  };
  const selectSection = (next: AssistantSection) => {
    if (next === "desktop" && busy) return;
    if (next === "browser" && !docked) setSelectedBrowserTaskId();
    playbackAllowed.current = false;
    closeVoice();
    voice.stop();
    speech.stop();
    setSection(allowed ? next : "activity");
    setOpen(true);
  };
  const consumedAssistantLink = useRef("");
  useEffect(() => {
    if (!allowed || location.pathname !== "/my-workspace") return;
    const params = new URLSearchParams(location.search);
    const target = params.get("assistant");
    const wantsEngines =
      target === "engines" || params.get("engines") === "1";
    const assistantTargets = [
      "chat",
      "team",
      "desktop",
      "browser",
      "voice",
      "tasks",
      "employees",
      "goals",
      "knowledge",
      "assets",
      "plugins",
      "cli",
    ];
    const isAssistantTarget = assistantTargets.includes(target || "");
    if (
      (!isAssistantTarget && !wantsEngines) ||
      consumedAssistantLink.current === location.key
    )
      return;
    consumedAssistantLink.current = location.key;
    const connect = target === "desktop" && params.get("connect") === "1";
    if (target === "knowledge") {
      const id = params.get("note");
      const version = Number(params.get("version"));
      setKnowledgeTarget(
        id
          ? {
              destination: {
                id,
                version:
                  Number.isSafeInteger(version) && version > 0
                    ? version
                    : undefined,
              },
              key: location.key,
            }
          : undefined,
      );
      params.delete("note");
      params.delete("version");
    }
    const groupParam = params.get("group") || "";
    const validGroupUuid =
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
        groupParam,
      );
    if (wantsEngines) params.delete("engines");
    if (target === "engines" || isAssistantTarget) params.delete("assistant");
    params.delete("connect");
    params.delete("group");
    navigate(
      {
        pathname: location.pathname,
        search: params.toString() ? `?${params}` : "",
        hash: location.hash,
      },
      { replace: true },
    );
    if (wantsEngines) setEnginesOpen(true);
    // A settings deep link never starts recording or opens a voice session.
    if (!isAssistantTarget) return;
    if (target === "voice") openVoiceSettings();
    else if (target === "desktop") {
      if (connect && nativeDesktop) {
        setSection("desktop");
        setOpen(true);
        // Start after StrictMode's mount cleanup, while the link is consumed once.
        const owner = user.id;
        queueMicrotask(() => {
          if (
            desktopSetupLifecycle.current.mounted &&
            currentOwner.current === owner
          )
            void setupDesktopRef.current();
        });
      } else selectSection("desktop");
    } else if (target === "browser") selectSection("browser");
    else if (target === "goals") selectSection("goals");
    else if (target === "team" || target === "employees") {
      setSelectedEmployee(
        validGroupUuid
          ? `group:${groupParam}`
          : groupParam === "groups"
            ? "groups"
            : undefined,
      );
      selectSection("employees");
    } else if (target === "knowledge") selectSection("knowledge");
    else if (target === "assets" || target === "plugins" || target === "cli")
      selectSection(target);
    else if (target === "tasks") selectSection("tasks");
    else openPanel("chat");
    // React to navigation, not to changing voice/session state.
  }, [location.key, location.pathname, location.search, allowed]);
  const sectionItems = !allowed
    ? [{ key: "activity", label: "动态反馈" }]
    : [
        ...(!docked
          ? [
              { key: "chat", label: "聊天" },
              { key: "employees", label: "AI 员工" },
              { key: "knowledge", label: "知识库" },
              { key: "browser", label: "浏览器" },
            ]
          : []),
        ...workspaceMoreTools,
      ];
  const panelGroup = allowed ? assistantToolGroup(panelSection) : panelSection;
  const [browserEmbedEnabled, setBrowserEmbedEnabled] =
    useBrowserEmbedPreference(user?.id);
  const extensionStatus = useBrowserExtension(
    !nativeDesktop && allowed && panelGroup === "device",
  );
  const extensionInstall = getExtensionInstallOption();
  const switchGroupTab = (key: string) => {
    if (docked) setSection(key as AssistantSection);
    else selectSection(key as AssistantSection);
  };
  const conversationSettings = (
    <>
      <div className="assistant-settings-preferences">
        <strong>发送内容</strong>
        <Checkbox
          checked={includeContext}
          onChange={(e) => setIncludeContext(e.target.checked)}
          disabled={busy}
        >
          附带已保存日程与待办
        </Checkbox>
        <Checkbox
          checked={includeMemory}
          onChange={(e) => setIncludeMemory(e.target.checked)}
          disabled={busy}
        >
          使用个人记忆与长久记忆库
        </Checkbox>
        <p>
          默认开启：提问时自动结合你的个人记忆、个人/授权知识库及过往对话摘要，并持续自动沉淀你明确交代的长期偏好（不包含密码、密钥等敏感凭证）。
        </p>
        <strong>声音</strong>
        <Checkbox
          checked={voiceReply}
          disabled={!speech.supported || !voiceStatus.data?.ready}
          onChange={(e) => {
            setVoiceReply(e.target.checked);
            playbackAllowed.current =
              open && section === "chat" && e.target.checked;
            if (!e.target.checked) speech.stop();
          }}
        >
          语音回复
        </Checkbox>
        <Checkbox
          checked={voiceReminders}
          disabled={!voice.canSpeak}
          onChange={(e) => {
            setVoiceReminders(e.target.checked);
            if (!e.target.checked) voice.stopSpeaking();
          }}
        >
          播报新提醒
        </Checkbox>
        <p>
          小序的声音 · AI 生成
          {voiceStatus.data?.ready
            ? ` · ${voiceStatus.data.voice}`
            : " · 尚未就绪"}
        </p>
        <strong>浏览器内嵌</strong>
        {nativeDesktop ? (
          <p>
            当前正在使用小序 Windows 桌面端，已内置原生 60fps 内嵌浏览器，无需安装扩展。
          </p>
        ) : (
          <>
            <Checkbox
              checked={browserEmbedEnabled}
              onChange={(e) => setBrowserEmbedEnabled(e.target.checked)}
            >
              在工作台右栏内嵌浏览外部网页
            </Checkbox>
            {extensionStatus.ready ? (
              <p>
                已连接 XUTI 小序浏览器助手 v{extensionStatus.info?.version}
                （支持框架内多标签浏览与本地自动化桥接）。关闭后将改为在新标签页打开。
              </p>
            ) : (
              <p>
                尚未检测到浏览器扩展（受浏览器安全策略限制，需先添加扩展后才能在网页框架内打开外部站点）。{" "}
                <a
                  href={extensionInstall.href}
                  {...(extensionInstall.isStore
                    ? { target: "_blank", rel: "noopener noreferrer" }
                    : {})}
                >
                  {extensionInstall.label}
                </a>
                {extensionInstall.isStore &&
                  extensionInstall.storeName === "Edge" &&
                  typeof navigator !== "undefined" &&
                  !/\bEdg\//.test(navigator.userAgent) && (
                    <>
                      {" "}
                      或{" "}
                      <a href="/downloads/xuti-browser-extension.zip">
                        下载离线扩展包
                      </a>
                    </>
                  )}
              </p>
            )}
          </>
        )}
      </div>
      <Button style={{ marginTop: 20 }} onClick={() => selectSection("chat")}>
        返回对话
      </Button>
    </>
  );
  const changeExecution = (value: string) => {
    if (busy || voice.listening) return;
    if (value === "site") {
      rememberDesktop();
    } else if (value === "browser") chooseBrowser();
    else if (value === "computer") {
      if (nativeDesktop) void setupDesktop();
      else if (desktopTarget?.online) chooseDesktop(desktopTarget.id);
      else selectSection("desktop");
    }
  };
  const chooseDraftTarget = (key: string) => {
    if (busy || voice.listening) return;
    autoEmployeeSynced.current = false;
    if (key.startsWith("employee:")) {
      const targetId = key.slice("employee:".length);
      const matched = activeWorkspaceEmployees.find((e) => e.id === targetId);
      if (matched) {
        setDraftOverride({
          mode: "employee",
          employeeId: matched.id,
          employeeName: matched.name,
        });
        setSelectedEmployee(matched.id);
        setSection("employees");
        focusWorkspaceSender();
      }
      return;
    }
    if (key === "local") {
      chooseLocalBrowser();
      return;
    }
    if (key === "desktop" && !desktopTarget) {
      setDraftOverride({ mode: "desktop" });
      setSection("desktop");
      setOpen(true);
      message.info("请先在「我的电脑」选择要操作的设备。");
      return;
    }
    const prefix = stagedPagePrefix.current;
    if (prefix && text.startsWith(prefix)) setText(text.slice(prefix.length));
    stagedPagePrefix.current = undefined;
    if (key === "desktop" && desktopTarget)
      setDraftOverride({ mode: "desktop", deviceId: desktopTarget.id });
    else if (key === "employees") {
      setDraftOverride({ mode: "employees" });
      setSelectedEmployee(undefined);
      setSection("employees");
      focusWorkspaceSender();
    } else if (key === "chat" || key === "cloud")
      setDraftOverride({ mode: key });
    else setDraftOverride(undefined);
  };
  const selectedTargetKey =
    draftOverride?.mode === "employee"
      ? `employee:${draftOverride.employeeId}`
      : draftOverride?.mode === "group-reply"
        ? "employees"
        : draftOverride?.mode || "auto";
  const targetLabel = draftOverride?.mode === "chat" ? "本次只对话" : draftRoute?.label;
  const drawerModeKey = desktopMode
    ? "computer"
    : browserMode
      ? "browser"
      : "site";
  const drawerModeMeta =
    drawerModeKey === "computer"
      ? {
          title: "我的电脑",
          hint: "连接小序桌面端协助操作本机软件与文件",
          icon: <DesktopOutlined />,
          cls: "mode-assist",
        }
      : drawerModeKey === "browser"
        ? {
            title: "浏览器",
            hint: "在独立浏览器中执行网页调研与页面任务",
            icon: <GlobalOutlined />,
            cls: "mode-independent",
          }
        : {
            title: "智能模式",
            hint: "结合当前页面自动问答、查数与整理文档",
            icon: <ThunderboltOutlined />,
            cls: "mode-smart",
          };
  const drawerModePicker = (
    <Dropdown
      trigger={["click"]}
      placement="topLeft"
      disabled={busy || voice.listening}
      onOpenChange={setTargetMenuOpen}
      classNames={{ root: "work-mode-menu" }}
      menu={{
        selectable: true,
        selectedKeys: [drawerModeKey],
        onClick: ({ key }) => {
          if (key === "open-browser") {
            selectSection("browser");
            return;
          }
          if (key === "open-desktop") {
            if (nativeDesktop) void setupDesktop();
            else if (desktopTarget?.online) chooseDesktop(desktopTarget.id);
            else selectSection("desktop");
            return;
          }
          changeExecution(key);
          focusWorkspaceSender();
        },
        items: [
          {
            key: "site",
            label: (
              <span className="work-mode-option">
                <span className="work-mode-icon">
                  <ThunderboltOutlined />
                </span>
                <span>
                  <b>智能模式</b>
                  <small>结合当前页面问答、查数与生成交付件</small>
                </span>
                {drawerModeKey === "site" && (
                  <CheckOutlined className="work-mode-check" />
                )}
              </span>
            ),
          },
          {
            key: "browser",
            label: (
              <span className="work-mode-option">
                <span className="work-mode-icon">
                  <GlobalOutlined />
                </span>
                <span>
                  <b>独立浏览器</b>
                  <small>在独立浏览器中执行网页调研与操作</small>
                </span>
                {drawerModeKey === "browser" && (
                  <CheckOutlined className="work-mode-check" />
                )}
              </span>
            ),
          },
          {
            key: "computer",
            label: (
              <span className="work-mode-option">
                <span className="work-mode-icon">
                  <DesktopOutlined />
                </span>
                <span>
                  <b>我的电脑</b>
                  <small>连接小序桌面端协助处理本机应用与文件</small>
                </span>
                {drawerModeKey === "computer" && (
                  <CheckOutlined className="work-mode-check" />
                )}
              </span>
            ),
          },
          { type: "divider" as const },
          {
            key: "open-browser",
            label: (
              <span className="work-settings-link">
                <GlobalOutlined />
                打开浏览器工作区
              </span>
            ),
          },
          {
            key: "open-desktop",
            label: (
              <span className="work-settings-link">
                <DesktopOutlined />
                {nativeDesktop ? "连接本机桌面端" : "管理我的电脑"}
              </span>
            ),
          },
        ],
      }}
    >
      <Button
        type="text"
        size="small"
        className={`work-mode-trigger ${drawerModeMeta.cls}`}
        aria-label={`AI 工作模式，${drawerModeMeta.title}`}
        aria-haspopup="menu"
        title={drawerModeMeta.hint}
        loading={desktopConnecting}
        disabled={busy || voice.listening}
        onMouseDown={(e) => e.preventDefault()}
        icon={drawerModeMeta.icon}
      >
        {drawerModeMeta.title}
        <DownOutlined aria-hidden />
      </Button>
    </Dropdown>
  );
  const targetPicker = docked
    ? draftRoute &&
      (!draftOverride && !leadingMention ? (
        <AssistantWorkMenu
          mode={workMode}
          enabled={desktopAutoControl}
          preview={
            draftGoal?.suggestion
              ? "建议团队协作"
              : draftGoal
                ? "确认团队目标"
                : previewPlan?.kind === "files"
                  ? "后台建文件"
                  : previewPlan?.kind === "web"
                    ? "后台浏览"
                    : (previewPlan?.kind === "child" ||
                          previewPlan?.kind === "worker") &&
                        musicPlayback(text)
                      ? "独立点歌"
                      : previewPlan?.kind === "child"
                        ? "AI 桌面"
                        : undefined
          }
          disabled={busy || voice.listening}
          choose={(mode) => {
            setWorkMode(mode);
            setError("");
            focusWorkspaceSender();
          }}
          openDesktop={() => selectSection("desktop")}
          settings={() => setWorkSettings("settings")}
          resume={() => {
            toggleDesktopAutoControl();
            setWorkMode("smart");
            setError("");
          }}
        />
      ) : (
        <Dropdown
          trigger={["click"]}
          disabled={busy || voice.listening}
          onOpenChange={setTargetMenuOpen}
          menu={{
            selectable: true,
            selectedKeys: [selectedTargetKey],
            onClick: ({ key }) => chooseDraftTarget(key),
            items: [
              {
                key: "auto",
                label:
                  draftOverride?.mode === "chat"
                    ? "恢复智能模式"
                    : "返回普通对话",
              },
              {
                key: "employees-group",
                label: "AI 员工",
                popupClassName: "assistant-draft-target-submenu",
                children: [
                  { key: "employees", label: "AI 员工执行群" },
                  ...(activeWorkspaceEmployees.length
                    ? [{ type: "divider" as const }]
                    : []),
                  ...activeWorkspaceEmployees.map((emp) => ({
                    key: `employee:${emp.id}`,
                    label: `@${emp.name}`,
                  })),
                ],
              },
            ],
          }}
        >
          <Button
            type="text"
            size="small"
            className={`assistant-draft-target${isEmployeeTarget ? " is-employee" : ""}`}
            aria-label={`本条目标：${targetLabel}`}
            title={`本条目标：${targetLabel}。点击更改`}
            disabled={busy || voice.listening}
          >
            <span>{targetLabel}</span>
            <DownOutlined aria-hidden />
          </Button>
        </Dropdown>
      ))
    : drawerModePicker;
  const composerTargetEmployee =
    docked && draftOverride?.mode === "employee"
      ? activeWorkspaceEmployees.find((e) => e.id === draftOverride.employeeId)
      : undefined;
  const isComposerTeamDispatch =
    docked && draftOverride?.mode === "employees";
  const isComposerMediaEmployee =
    composerTargetEmployee?.kind === "image" ||
    composerTargetEmployee?.kind === "video";
  const showComposerCreativeTools =
    docked &&
    (draftOverride?.mode === "employee" ||
      draftOverride?.mode === "employees");
  const showComposerLocalFolderTool =
    docked &&
    (draftOverride?.mode === "employee" ||
      draftOverride?.mode === "employees" ||
      draftOverride?.mode === "group-reply");
  const [composerPickingFolder, setComposerPickingFolder] = useState(false);
  const isBrowserOrGuiDraftTarget =
    browserMode ||
    draftOverride?.mode === "cloud" ||
    draftOverride?.mode === "local" ||
    draftOverride?.mode === "desktop" ||
    draftOverride?.mode === "chat";
  const showDefaultComposerLocalFolderTool =
    docked && !showComposerCreativeTools && draftOverride?.mode !== "group-reply" && !isBrowserOrGuiDraftTarget;
  const composerMentionsLocalPath =
    (showComposerLocalFolderTool || showDefaultComposerLocalFolderTool) &&
    /(?:[A-Za-z]:\\[^\n"']+|\/Users\/[^\n"']+)/u.test(text);
  const readyComposerPythonDevice = desktop.data?.devices.find(
    (d) =>
      d.platform === "windows" &&
      d.online &&
      d.crossWindowAuthorized &&
      d.localPythonWorker,
  );
  const onlineUnauthComposerWin = desktop.data?.devices.find(
    (d) => d.platform === "windows" && d.online && !d.crossWindowAuthorized,
  );
  const handleComposerPickLocalFolder = async () => {
    if (composerPickingFolder || busy || voice.listening) return;
    setComposerPickingFolder(true);
    const loadingKey = "global-composer-pick-folder";
    try {
      let targetDeviceId: string | undefined;
      if (nativeDesktop) {
        // 若用户正在小序桌面端窗口内但尚未一键连接/授权本机，先自动协助完成连接授权
        if (!readyComposerPythonDevice) {
          await setupDesktop();
          await desktop.refetch();
        }
        if (!canPickLocalFolder()) {
          message.warning(
            "当前小序桌面端版本较旧，请在「我的电脑」面板下载更新至 v1.5.2+ 以一键选择本机文件夹",
          );
          selectSection("desktop");
          return;
        }
      } else {
        const latest =
          desktop.data ?? (await desktop.refetch()).data;
        const onlineWin = latest?.devices.find(
          (d) => d.platform === "windows" && d.online,
        );
        if (!onlineWin) {
          message.info(
            "尚未检测到运行中的「小序 Windows 桌面端」：已为你打开右侧连接面板，请先下载并启动小序桌面端（v1.5.2）连接本机，即可零上传极速修图/剪辑",
          );
          selectSection("desktop");
          return;
        }
        if (!onlineWin.localFolderPicker) {
          message.warning(
            "检测到你的小序桌面端版本较旧，请在右侧「我的电脑」下载更新至 v1.5.2+ 最新版（也可直接在输入框粘贴路径）",
          );
          selectSection("desktop");
          return;
        }
        targetDeviceId = onlineWin.id;
        message.open({
          key: loadingKey,
          type: "loading",
          content: "已在本机桌面弹出文件夹选择窗口，请在桌面弹窗中选择素材目录…",
          duration: 0,
        });
      }
      const picked = await pickDesktopLocalFolder({
        apiCall: (path, method = "GET") => api(path, method),
        deviceId: targetDeviceId,
      });
      message.destroy(loadingKey);
      if (picked.canceled || !picked.path) return;
      const autoPickedEmployee =
        !draftOverride && docked
          ? (() => {
              const wantsVideo = /(?:视频|剪辑|混剪|切条|加字幕|成片)/u.test(text);
              const preferred =
                activeWorkspaceEmployees.find((e) =>
                  wantsVideo ? e.kind === "video" : e.kind === "image",
                ) ??
                activeWorkspaceEmployees.find(
                  (e) => e.kind === "image" || e.kind === "video",
                );
              if (preferred) {
                return {
                  mode: "employee" as const,
                  employeeId: preferred.id,
                  employeeName: preferred.name,
                };
              }
              return activeWorkspaceEmployees.length > 0
                ? ({ mode: "employees" } as const)
                : undefined;
            })()
          : undefined;
      const targetKind =
        autoPickedEmployee?.mode === "employee"
          ? activeWorkspaceEmployees.find((e) => e.id === autoPickedEmployee.employeeId)?.kind
          : composerTargetEmployee?.kind;
      const nextText = injectPickedLocalFolder(text, picked.path, (dir) =>
        targetKind === "image"
          ? `按知识库修图规范批量精修本机文件夹 "${dir}"，高清成品留在本机并回传预览验收`
          : targetKind === "video"
            ? `按知识库剪辑规范批量剪辑本机文件夹 "${dir}"，高清成片留在本机并回传关键帧验收`
            : `处理本机素材文件夹 "${dir}"：`,
      );
      if (autoPickedEmployee) {
        autoEmployeeSynced.current = false;
        setDraftOverride(autoPickedEmployee);
        if (autoPickedEmployee.mode === "employee") {
          setSelectedEmployee(autoPickedEmployee.employeeId);
        }
        setSection("employees");
      }
      setText(nextText);
      focusWorkspaceSender();
    } catch (err) {
      message.destroy(loadingKey);
      message.error(
        err instanceof Error ? err.message : "未能打开本机文件夹选择器",
      );
    } finally {
      setComposerPickingFolder(false);
    }
  };
  const composerCatalogQuery = useQuery({
    queryKey: ["assistant-employees-catalog", user.id],
    enabled: Boolean(
      allowed &&
        docked &&
        (isComposerMediaEmployee || creativeDraft.enabled || assetPickerOpen),
    ),
    staleTime: 30_000,
    queryFn: async () =>
      (await api("/my-workspace/assistant/employees/catalog"))
        .data as EmployeeCatalog,
  });
  const composerCreativeAssets = useWorkspaceCreativeAssets(
    Boolean(
      allowed &&
        docked &&
        (showComposerCreativeTools ||
          assetPickerOpen ||
          creativeDraft.characterIds.length > 0 ||
          creativeDraft.voiceIds.length > 0 ||
          creativeDraft.assetIds.length > 0),
    ),
  );
  const selectedCreativeAssetCount =
    creativeDraft.characterIds.length +
    creativeDraft.voiceIds.length +
    creativeDraft.assetIds.length;
  const sampleRetouchHint = selectedCreativeAssetCount
    ? "逐张精修只使用上传的原图，请先移除创作资产"
    : creativeDraft.mediaKind !== "image" ||
        !composerCatalogQuery.data?.imageModels.find((model) => model.id === creativeDraft.modelId)?.reference
      ? "逐张精修需要选择支持参考图的图片模型"
      : "";
  const selectedCreativeImageCount = useMemo(() => {
    const charImgs = composerCreativeAssets.characters
      .filter((c) => creativeDraft.characterIds.includes(c.id))
      .reduce(
        (sum, c) =>
          sum +
          [c.faceUrl, c.frontUrl, c.backUrl, c.sideUrl].filter(Boolean).length,
        0,
      );
    const assetImgs = [
      ...composerCreativeAssets.garments,
      ...composerCreativeAssets.props,
      ...composerCreativeAssets.scenes,
    ].filter(
      (a) => creativeDraft.assetIds.includes(a.id) && Boolean(a.imageUrl),
    ).length;
    return charImgs + assetImgs;
  }, [
    composerCreativeAssets.characters,
    composerCreativeAssets.garments,
    composerCreativeAssets.props,
    composerCreativeAssets.scenes,
    creativeDraft.characterIds,
    creativeDraft.assetIds,
  ]);

  const replyBanner =
    docked && draftOverride?.mode === "employee" && draftOverride.replyTo
      ? {
          title: `${draftOverride.replyTo.requestId ? "补充原任务" : "断点继续推进"} · ${draftOverride.replyTo.title}`,
          cancel: () =>
            setDraftOverride({
              mode: "employee",
              employeeId: draftOverride.employeeId,
              employeeName: draftOverride.employeeName,
            }),
        }
      : docked && draftOverride?.mode === "group-reply"
        ? {
            title: `${draftOverride.requestId ? "群内补充资料" : "断点继续推进本群"} · ${draftOverride.title}`,
            cancel: () => setDraftOverride({ mode: "employees" }),
          }
        : undefined;
  const composerPlaceholder =
    docked && draftOverride?.mode === "employee"
      ? draftOverride.replyTo
        ? draftOverride.replyTo.requestId
          ? "填写补充说明，或点击＋上传缺少的素材…"
          : "填写调整要求或上传参考素材，保留已完成成果继续推进…"
        : `给 ${draftOverride.employeeName} 下达任务`
      : docked && draftOverride?.mode === "group-reply"
        ? draftOverride.requestId
          ? "在群内补充说明或上传素材，小序将通知对应员工接力"
          : "填写补充调整要求或上传素材，保留已完成成果继续推进本群…"
        : docked && draftOverride?.mode === "employees"
          ? "描述任务目标，小序将自动拉群安排 AI 员工协作"
          : docked && !draftOverride
            ? !desktopAutoControl ? "自动操作已暂停，仍然可以提问…"
              : workMode==="independent" ? "想让我在后台做什么？例如，打开百度搜索服装"
              : workMode==="assist" ? "描述这次电脑操作，确认后开始…"
              : "告诉小序你想完成什么，复杂任务会建议团队协作，@ 指定员工…"
          : desktopOnlyPrompt
            ? `输入电脑操作指令，如：${desktopExample}`
            : data?.ready ||
                desktopMode ||
                draftIsPublicSearch ||
                ((docked || browserMode) && browser.data?.ready)
              ? browserMode
                ? "描述网页目标，小序将在浏览器中执行"
                : desktopMode
                  ? desktop.data?.devices?.find((d) => d.id === desktopDeviceId)
                      ?.crossWindowAuthorized
                    ? "输入电脑任务，小序将按设备授权执行"
                    : "输入电脑任务，发送后在所选电脑确认"
                  : "告诉小序你想完成什么…"
              : q.isLoading
                ? "正在连接个人助理…"
                : "AI 尚未就绪，可打开小序的文字对话查看原因";
  const activeMention =
    docked && !busy && !voice.listening
      ? extractActiveAtMention(text)
      : undefined;
  const mentionCandidates = activeMention
    ? filterMentionCandidates(activeMention.query, activeWorkspaceEmployees)
    : [];
  const activeMentionKey = activeMention
    ? `${activeMention.start}:${activeMention.query}`
    : "";
  const mentionOpen = Boolean(
    activeMention &&
      mentionCandidates.length > 0 &&
      mentionDismissedFor !== activeMentionKey,
  );
  useEffect(() => {
    if (!mentionOpen) return;
    const dismiss = () => setMentionDismissedFor(activeMentionKey);
    window.addEventListener(DISMISS_ALL_DROPDOWNS_EVENT, dismiss);
    return () =>
      window.removeEventListener(DISMISS_ALL_DROPDOWNS_EVENT, dismiss);
  }, [mentionOpen, activeMentionKey]);
  const safeMentionIndex = mentionCandidates.length
    ? Math.max(0, Math.min(mentionIndex, mentionCandidates.length - 1))
    : 0;
  const applyMentionCandidate = (candidate: MentionCandidate) => {
    autoEmployeeSynced.current = false;
    setMentionDismissedFor("");
    setMentionIndex(0);
    if (activeMention) {
      const nextText = (
        text.slice(0, activeMention.start) + text.slice(activeMention.end)
      ).replace(/^\s+/, "");
      setText(nextText);
    }
    if (candidate.mode === "employee") {
      setDraftOverride({
        mode: "employee",
        employeeId: candidate.employeeId,
        employeeName: candidate.employeeName,
      });
      setSelectedEmployee(candidate.employeeId);
      setSection("employees");
    } else {
      setDraftOverride({ mode: "employees" });
      setSelectedEmployee(undefined);
      setSection("employees");
    }
    focusWorkspaceSender();
  };
  const handleComposerTextChange = (raw: string) => {
    const next = raw.slice(0, 4000);
    if (next !== text) interpretation.current?.abort();
    setMentionIndex(0);
    setMentionDismissedFor("");
    // 输入完整 @员工名 后敲空格/逗号/冒号时，自动转化为热点目标胶囊并清理正文前缀
    if (docked && !draftOverride && /^@[^\s@]+[\s,，:：]/.test(next.trimStart())) {
      const matched = matchLeadingEmployeeMention(next, activeWorkspaceEmployees);
      if (matched) {
        autoEmployeeSynced.current = false;
        if (matched.mode === "employee") {
          setDraftOverride({
            mode: "employee",
            employeeId: matched.employeeId,
            employeeName: matched.employeeName,
          });
          setSelectedEmployee(matched.employeeId);
          setSection("employees");
        } else {
          setDraftOverride({ mode: "employees" });
          setSelectedEmployee(undefined);
          setSection("employees");
        }
        setText(matched.remainder);
        focusWorkspaceSender();
        return;
      }
    }
    setText(next);
  };
  const composerVisibleOnStage = !docked || activeStage === "ambient";
  const showCloudModels =
    !externalMode &&
    !desktopOnlyPrompt &&
    (!docked || draftRoute?.kind === "site");
  // Share chat and desktop state without carrying a workbench-only choice into the director.
  const directorCatalog = inDirector && modelCatalog.data?.models
    ? {
        ...modelCatalog.data,
        models: modelCatalog.data.models.filter((model) =>
          !model.aiHubMix && !/aihubmix/i.test([model.name, model.displayName, model.id].join(" "))),
      }
    : undefined;
  const directorValue = isSuperAdmin && directorCatalog?.models.some((m) => m.id === chatModel)
    ? chatModel
    : AUTO_CHAT_MODEL_ID;
  const renderPicker = (director: boolean, disabled: boolean) => (
    <AssistantModelPicker
      catalog={director ? directorCatalog : modelCatalog.data}
      value={director ? directorValue : chatModel}
      onChange={(next) => {
        if (next === AUTO_CHAT_MODEL_ID && canManageEngines && priority.mode === "off" && window.xutiDesktop?.subscriptionOptions) {
          priority.enableAutoRouting();
        }
        setChatModel(next);
      }}
      disabled={disabled}
      loading={(director || showCloudModels) && modelCatalog.isFetching}
      failed={(director || showCloudModels) && !!modelCatalog.error}
      refresh={() => void modelCatalog.refetch()}
      canConfigure={!director && canConfigureModelPicker}
      onConfigure={() => setPickerConfigOpen(true)}
      showModels={director || showCloudModels}
      showChannel={isSuperAdmin}
      engines={
        (director ? canManageEngines : docked) ||
        Boolean(delegatedSubscription && delegatedSubscription.grantedCount > 0)
          ? {
              available: director ? canManageEngines : docked,
              mode: priority.mode,
              readyCount: priority.readyCount,
              delegated: delegatedSubscription,
              accounts: priority.accounts,
              lastRouted: priority.lastRouted,
              activeAccount: priority.account,
              state: priority.state,
              prefSummary: priority.summary,
              pref: priority.pref,
              models: priority.models,
              modelsLoading: priority.modelsLoading,
              modelsError: priority.modelsError,
              modelsSupported: priority.modelsSupported,
              ensureModels: priority.ensureModels,
              updatePref: priority.updatePref,
              onEnableAuto: () => {
                priority.enableAutoRouting();
                setChatModel(AUTO_CHAT_MODEL_ID);
                message.info("已开启个人订阅智能自由路由");
              },
              onPinAccount: (profile) => {
                const target = priority.accounts.find(
                  (item) => item.profile === profile,
                );
                if (target) {
                  priority.choose(target);
                  setChatModel(AUTO_CHAT_MODEL_ID);
                  message.info(`已锁定 ${target.label}（可点击胶囊调节模型与推理强度）`);
                }
              },
              onOpen: () => setEnginesOpen(true),
            }
          : undefined
      }
    />
  );
  const modelEnginePicker = (
    showCloudModels ||
    docked ||
    Boolean(delegatedSubscription && delegatedSubscription.grantedCount > 0)
  ) && renderPicker(false, busy || voice.listening || gptVoice.active);
  const sender = (mode: boolean | "floating" | "codex" = false) => {
    const inDrawer = mode === true;
    const isFloatingDock = mode === "floating" || mode === false;
    const composerHidden =
      isFloatingDock &&
      inWorkspace &&
      (docked ? !composerVisibleOnStage : sceneCovered);
    const isCompactCapsule =
      !composerFocused &&
      !targetMenuOpen &&
      !text.trim() &&
      !agent.attachments.length &&
      !selectedCreativeAssetCount &&
      !isComposerMediaEmployee &&
      !creativeDraft.enabled &&
      !assetPickerOpen &&
      !voice.listening &&
      !gptVoice.active &&
      !busy &&
      !replyBanner;
    return (
    <div
      ref={!composerHidden ? composeRootRef : undefined}
      className={`assistant-compose${isCompactCapsule ? " assistant-compose--compact" : ""}`}
      data-compact={isCompactCapsule ? "true" : undefined}
      data-suppressed={composerHidden ? "true" : undefined}
      inert={composerHidden}
      aria-hidden={composerHidden ? true : undefined}
      onFocus={(event) => {
        if (!event.currentTarget.contains(event.target) ||
            (event.target as HTMLElement).closest(".work-mode-trigger")) return;
        window.clearTimeout(blurTimer.current);
        setComposerFocused(true);
      }}
      onBlur={(event) => {
        const root = event.currentTarget;
        const nextTarget = event.relatedTarget as HTMLElement | null;
        if (nextTarget && root.contains(nextTarget)) return;
        if (
          nextTarget?.closest?.(
            ".ant-dropdown, .ant-select-dropdown, .ant-popover, .ant-modal-root",
          )
        ) {
          return;
        }
        window.clearTimeout(blurTimer.current);
        blurTimer.current = window.setTimeout(() => {
          if (root.contains(document.activeElement)) return;
          const openPopup = document.querySelector(
            ".ant-dropdown:not(.ant-dropdown-hidden), .ant-select-dropdown:not(.ant-select-dropdown-hidden)",
          );
          if (openPopup) return;
          setComposerFocused(false);
        }, 160);
      }}
    >
      {activeDesktopTask && (
        <AssistantDesktopTaskCard
          task={activeDesktopTask}
          device={desktop.data?.devices.find(
            (device) => device.id === activeDesktopTask.deviceId,
          )}
          localDeviceId={localDesktopId}
          compact
          refresh={() => desktop.refetch()}
        />
      )}
      {(docked || browserMode) &&
        activeBrowserTask &&
        !(toolsVisible && panelSection === "browser") && (
          <AssistantBrowserTaskCard
            task={activeBrowserTask}
            compact
            refresh={() => browser.refetch()}
            inspect={() => inspectBrowser(activeBrowserTask.id)}
          />
        )}
      {replyBanner && (
        <div className="assistant-compose-reply-banner">
          <span title={replyBanner.title}>{replyBanner.title}</span>
          <Button
            type="text"
            size="small"
            disabled={busy}
            onClick={replyBanner.cancel}
          >
            取消补充
          </Button>
        </div>
      )}
      {!isCompactCapsule && mentionOpen && (
        <div
          className="assistant-mention-popover"
          role="listbox"
          aria-label="选择 AI 员工"
        >
          <div className="assistant-mention-header">
            <span>选择 @AI 员工</span>
            <small>↑↓ 选择 · Enter 确认</small>
          </div>
          <div className="assistant-mention-list">
            {mentionCandidates.map((item, idx) => (
              <button
                key={item.key}
                type="button"
                role="option"
                aria-selected={idx === safeMentionIndex}
                className={`assistant-mention-item${idx === safeMentionIndex ? " is-active" : ""}`}
                onMouseEnter={() => setMentionIndex(idx)}
                onMouseDown={(event) => {
                  event.preventDefault();
                  applyMentionCandidate(item);
                }}
              >
                <span className="assistant-mention-badge">@</span>
                <span className="assistant-mention-name">{item.label}</span>
                <span className="assistant-mention-sub">{item.subtitle}</span>
              </button>
            ))}
          </div>
        </div>
      )}
      {isCompactCapsule ? (
        <div className="assistant-compose-pill">
          {targetPicker && (
            <div className="assistant-compose-pill-leading">{targetPicker}</div>
          )}
          <button
            type="button"
            className="assistant-compose-pill-trigger"
            aria-label="展开输入框"
            disabled={!canEditComposer}
            onClick={focusWorkspaceSender}
            onFocus={focusWorkspaceSender}
          >
            <span>{composerPlaceholder}</span>
          </button>
          <div className="assistant-compose-pill-actions">
            {modelEnginePicker}
            <Button
              type="text"
              shape="circle"
              size="small"
              className="assistant-dictation-button"
              icon={<AudioOutlined />}
              aria-label="语音输入"
              title="语音输入 · 转成文字后发送"
              disabled={busy}
              onClick={() => {
                setComposerFocused(true);
                speech.stop();
                voice.start(text, 4000);
              }}
            />
            <Button
              type="primary"
              shape="circle"
              size="small"
              className="assistant-voice-button assistant-voice-button--compact"
              aria-label="开始语音对话"
              title={useRealtime ? "实时语音对话" : "语音对话"}
              disabled={
                voice.listening || !!desktopProblem || !!browserProblem
              }
              onClick={startVoice}
            >
              <svg
                viewBox="0 0 20 20"
                width="16"
                height="16"
                aria-hidden="true"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
              >
                <path d="M3 8v4M6.5 5v10M10 3v14M13.5 6v8M17 8v4" />
              </svg>
            </Button>
          </div>
        </div>
      ) : (
      <div
        className="assistant-sender-shell"
        onKeyDownCapture={(event) => {
          if (mentionOpen) {
            if (event.key === "ArrowDown") {
              event.preventDefault();
              event.stopPropagation();
              setMentionIndex((prev) => (prev + 1) % mentionCandidates.length);
              return;
            }
            if (event.key === "ArrowUp") {
              event.preventDefault();
              event.stopPropagation();
              setMentionIndex(
                (prev) =>
                  (prev - 1 + mentionCandidates.length) %
                  mentionCandidates.length,
              );
              return;
            }
            if ((event.key === "Enter" && !event.shiftKey) || event.key === "Tab") {
              const chosen = mentionCandidates[safeMentionIndex];
              if (chosen) {
                event.preventDefault();
                event.stopPropagation();
                applyMentionCandidate(chosen);
                return;
              }
            }
            if (event.key === "Escape") {
              event.preventDefault();
              event.stopPropagation();
              setMentionDismissedFor(activeMentionKey);
              return;
            }
          }
          if (
            event.key === "Backspace" &&
            !text &&
            docked &&
            (draftOverride?.mode === "employee" ||
              draftOverride?.mode === "employees" ||
              draftOverride?.mode === "group-reply")
          ) {
            autoEmployeeSynced.current = false;
            setDraftOverride(undefined);
          }
        }}
      >
      {docked && composerMentionsLocalPath && (
        <Alert
          style={{ margin: "0 0 8px", borderRadius: 10 }}
          type={readyComposerPythonDevice ? "success" : "warning"}
          showIcon
          title={
            readyComposerPythonDevice
              ? `本机零上传极速通道已就绪（${readyComposerPythonDevice.name} · ${formatLocalAccelSummary(readyComposerPythonDevice.localPythonEnv)}）`
              : onlineUnauthComposerWin
                ? `检测到小序桌面端（${onlineUnauthComposerWin.name}）在线，但尚未开启本机执行授权`
                : "检测到本机文件夹路径，但当前未连接在线的「小序 Windows 桌面端」"
          }
          description={
            readyComposerPythonDevice
              ? "发送后 AI 员工将直接读取你本机文件夹执行多核/显卡加速处理，高清成品保存在本机，仅自动回传压缩预览图验收。"
              : nativeDesktop
                ? "点击右侧「一键连接本机」完成授权后发送，即可零上传直接在本机极速处理。"
                : onlineUnauthComposerWin
                  ? "请在桌面上的小序客户端点击允许授权（或打开右侧电脑面板核对），授权后再发送任务。"
                  : "云端网页无法直接读取本机磁盘：请先打开并连接「小序 Windows 桌面端 v1.5.2」，连好后再发送即可零上传极速执行。"
          }
          action={
            !readyComposerPythonDevice ? (
              nativeDesktop ? (
                <Button
                  size="small"
                  type="primary"
                  loading={desktopConnecting}
                  onClick={() => void setupDesktop()}
                >
                  一键连接本机
                </Button>
              ) : (
                <Button
                  size="small"
                  type="primary"
                  onClick={() => selectSection("desktop")}
                >
                  连接 / 下载桌面端
                </Button>
              )
            ) : undefined
          }
        />
      )}
      <Sender
        ref={inDrawer ? chatSender : workspaceSender}
        value={text}
        onPaste={
          canEditComposer && !busy && !voice.listening
            ? attachmentUploads.paste
            : undefined
        }
        onChange={handleComposerTextChange}
        onSubmit={(value) => void send(value)}
        loading={busy}
        readOnly={(busy && !interpretation.current) || voice.listening}
        disabled={!canEditComposer || (busy && !interpretation.current)}
        submitType="enter"
        suffix={false}
        header={
          docked && showComposerCreativeTools ? (
            <div className="assistant-dispatch-header-wrap">
              <div className="assistant-dispatch-header">
                <div className="assistant-dispatch-target">{targetPicker}</div>
                <span className="assistant-dispatch-divider" aria-hidden="true" />
                <div className="assistant-dispatch-tools">
                  <ComposerCreativeTriggers
                    canToggleSpec={!isComposerMediaEmployee}
                    specOpen={creativeDraft.enabled}
                    selectedAssetCount={selectedCreativeAssetCount}
                    disabled={busy || voice.listening}
                    pickingLocalFolder={composerPickingFolder}
                    reviewMode={employeeReviewMode}
                    onReviewModeChange={changeEmployeeReviewMode}
                    showCarryHistory={draftOverride?.mode === "employee"}
                    carryHistory={employeeCarryHistory}
                    onToggleCarryHistory={() =>
                      setEmployeeCarryHistory((prev) => !prev)
                    }
                    onPickLocalFolder={() => void handleComposerPickLocalFolder()}
                    onOpenAssetPicker={() => setAssetPickerOpen(true)}
                    onToggleSpec={() =>
                      setCreativeDraft((prev) => ({
                        ...prev,
                        enabled: !prev.enabled,
                      }))
                    }
                  />
                </div>
              </div>
              {composerTargetEmployee && !isEmployeeSupplement && !busy && !voice.listening && (
                <EmployeeDirectPresets
                  employee={composerTargetEmployee}
                  files={agent.attachments}
                  goal={text}
                  imageHint={sampleRetouchHint}
                  onFill={(value) => {
                    handleComposerTextChange(value);
                    focusWorkspaceSender();
                  }}
                />
              )}
              <WorkspaceMediaComposerBar
                targetEmployee={composerTargetEmployee}
                isTeamDispatch={isComposerTeamDispatch}
                catalog={composerCatalogQuery.data}
                draft={creativeDraft}
                attachmentCount={agent.attachments.length}
                selectedCreativeImageCount={selectedCreativeImageCount}
                disabled={busy || voice.listening}
                onChange={setCreativeDraft}
              />
              <SelectedCreativeAssetChips
                draft={creativeDraft}
                creativeAssets={composerCreativeAssets}
                disabled={busy || voice.listening}
                onChange={setCreativeDraft}
              />
            </div>
          ) : undefined
        }
        footer={(_, { components }) => (
          <AgentComposer
            value={agent}
            change={setAgent}
            disabled={busy || voice.listening}
            uploads={attachmentUploads}
            targetPicker={docked && showComposerCreativeTools ? undefined : targetPicker}
            localFolders={showDefaultComposerLocalFolderTool ? {
              pick:()=>void handleComposerPickLocalFolder(),
              loading:composerPickingFolder,
              inventory:workOptions().desktop ? ()=>void openWorkTools("inventory").catch(e=>setError(e.message)) : undefined,
            }:undefined}
            extraLeading={
              docked && draftOverride?.mode === "group-reply" ? (
                  <Tooltip title="直接选择本机原片或视频文件夹，补充本群任务">
                    <Button
                      size="small"
                      type="text"
                      className="composer-creative-btn"
                      loading={composerPickingFolder}
                      disabled={busy || voice.listening}
                      onClick={() => void handleComposerPickLocalFolder()}
                    >
                      <span>⚡ 本机文件夹</span>
                    </Button>
                  </Tooltip>
              ) : undefined
            }
            actions={
              <div className="assistant-send-actions">
                {modelEnginePicker}
                <Button
                  type="text"
                  shape="circle"
                  className="assistant-dictation-button"
                  icon={voice.listening ? <StopOutlined /> : <AudioOutlined />}
                  aria-label={
                    voice.listening
                      ? voice.phase === "recording"
                        ? "停止听写"
                        : "取消听写"
                      : "语音输入"
                  }
                  aria-pressed={voice.listening}
                  title={
                    voice.listening
                      ? "结束或取消听写"
                      : "语音输入 · 转成文字后发送"
                  }
                  disabled={busy}
                  onClick={() => {
                    speech.stop();
                    voice.start(text, 4000);
                  }}
                />
                {(voice.speaking || speech.active) && (
                  <Button
                    type="text"
                    shape="circle"
                    icon={<StopOutlined />}
                    aria-label="停止朗读"
                    onClick={() => {
                      voice.stopSpeaking();
                      speech.stop();
                    }}
                  />
                )}
                {gptVoice.active ? (
                  <Button
                    type="primary"
                    shape="circle"
                    className="assistant-voice-button"
                    aria-label="结束语音对话"
                    title="结束语音对话"
                    onClick={closeVoice}
                  >
                    <StopOutlined />
                  </Button>
                ) : busy ? (
                  <Button
                    loading
                    disabled
                    shape="circle"
                    aria-label="助理正在回复"
                  />
                ) : text.trim() || (isEmployeeSupplement && agent.attachments.length) ? (
                  <components.SendButton
                    aria-label="发送给个人助理"
                    disabled={
                      (!text.trim() &&
                        !(isEmployeeSupplement && agent.attachments.length)) ||
                      !composerReady ||
                      voice.listening
                    }
                  />
                ) : (
                  <Button
                    type="primary"
                    shape="circle"
                    className="assistant-voice-button"
                    aria-label="开始语音对话"
                    title={useRealtime ? "实时语音对话" : "语音对话"}
                    disabled={
                      voice.listening || !!desktopProblem || !!browserProblem
                    }
                    onClick={startVoice}
                  >
                    <svg
                      viewBox="0 0 20 20"
                      width="20"
                      height="20"
                      aria-hidden="true"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.7"
                      strokeLinecap="round"
                    >
                      <path d="M3 8v4M6.5 5v10M10 3v14M13.5 6v8M17 8v4" />
                    </svg>
                  </Button>
                )}
              </div>
            }
          />
        )}
        placeholder={composerPlaceholder}
        autoSize={{ minRows: 2, maxRows: 5 }}
      />
      </div>
      )}
      {voice.listening && (
        <div className="assistant-voice-status" role="status">
          <i />
          <i />
          <i />
          {voice.note}
        </div>
      )}
      {voice.error && (
        <div className="assistant-voice-error" role="alert">
          {voice.error}
        </div>
      )}
      {draftIsPublicSearch && sending && (
        <div className="assistant-model-hint" role="status">
          正在搜索公开网页…
        </div>
      )}
      {showChatModel && modelProblem && (
        <div className="assistant-voice-error" role="alert">
          {modelProblem}
        </div>
      )}
      {showChatModel && !modelProblem && modelHint && (
        <div className="assistant-model-hint" role="status">
          {modelHint}
        </div>
      )}
      {!docked && desktopMode && (
        <div className="assistant-desktop-note">
          <span>
            我的电脑 · {desktopTarget?.name || "尚未选择设备"}
            。仅发送本条指令，请移除附件。
            {desktopTarget &&
              !desktopTarget.crossWindowAuthorized &&
              " 设备授权尚未开启，任务需在所选电脑允许。"}
          </span>
          <Button
            size="small"
            type="link"
            disabled={busy}
            onClick={() => rememberDesktop()}
          >
            返回网站对话
          </Button>
        </div>
      )}
      {desktopProblem && <Alert type="warning" title={desktopProblem} />}
      {!docked && browserMode && (
        <div className="assistant-desktop-note">
          <span>
            小序独立浏览器 ·
            仅发送本条指令，请移除附件。需要你处理时可查看画面并接管。
          </span>
          <Button
            size="small"
            type="link"
            disabled={busy}
            onClick={() => rememberDesktop()}
          >
            返回网站对话
          </Button>
        </div>
      )}
      {browserProblem && <Alert type="warning" title={browserProblem} />}
    </div>
    );
  };
  const panelMenu = (
    <Dropdown
      trigger={["click"]}
      menu={{
        items: [
          ...sectionItems,
          ...((docked || section === "chat") && allowed
            ? [
                { type: "divider" as const },
                {
                  key: "clear",
                  label: "清空对话",
                  icon: <DeleteOutlined aria-hidden />,
                  danger: true,
                  disabled: busy || !messages.length,
                },
              ]
            : []),
        ],
        selectedKeys: [panelGroup === "device" ? "desktop" : panelGroup],
        onClick: ({ key }) => {
          if (key !== "clear") {
            selectSection(key as AssistantSection);
            return;
          }
          if (busy || !messages.length || !allowed) return;
          modal.confirm({
            title: "清空当前账号的助理对话？",
            content:
              "清除聊天中的文字、语音和历史协作卡片。日程、待办、记忆和任务档案保留，未执行的操作卡片将取消。",
            okText: "清空",
            cancelText: "取消",
            okButtonProps: { danger: true },
            onOk: async () => {
              closeVoice();
              speech.stop();
              try {
                await api("/my-workspace/assistant/clear", "POST", {
                  version: data?.version || 0,
                });
                await q.refetch();
                setError("");
              } catch (e) {
                message.error((e as Error).message);
                throw e;
              }
            },
          });
        },
      }}
    >
      <Button
        type="text"
        className="assistant-panel-more"
        icon={<EllipsisOutlined />}
        aria-label="更多助理操作"
        title="更多"
      />
    </Dropdown>
  );
  const activityPanel = (
    <AssistantActivityPanel
      feed={activity.data}
      loading={activity.isFetching}
      error={activity.error}
      seen={seen}
      markSeen={markSeen}
      refresh={() => void activity.refetch()}
      onNavigate={() => setOpen(false)}
    />
  );
  const collapseTools = docked ? (
    <Button
      type="text"
      size="small"
      className="stage-close-btn"
      icon={<CloseOutlined />}
      aria-label="收起右侧工具栏"
      title="返回待命屏（Esc）"
      onClick={() => setStage("ambient", { effect: "depth" })}
    />
  ) : undefined;
  const requestArtifactRepair = (repairPrompt: string) => {
    setSection("chat");
    setOpen(true);
    setText(repairPrompt);
    focusWorkspaceSender();
  };
  const panels = (
    <>
      {allowed &&
        toolsVisible &&
        panelSection === "artifact" &&
        artifactPreview &&
        artifactPreview.owner === user.id && (
          <AssistantArtifactPreview
            key={artifactPreview.file.id}
            file={artifactPreview.file}
            inlineSource={artifactPreview.inlineSource}
            onClose={closeArtifactPreview}
            onRequestRepair={requestArtifactRepair}
            collapseTools={collapseTools}
          />
        )}
      {allowed && panelSection === "goals" && (
        <AssistantGoals
          key={user.id}
          initialId={inboxGoal}
          subscriptionActive={
            (priority.mode === "auto" || !!priority.account) &&
            priority.readyCount > 0
          }
          subscriptionSummary={priority.summary}
          draft={handoff?.owner === user.id ? handoff : undefined}
          onDismiss={(submitted) => {
            if (!handoff || currentOwner.current !== handoff.owner) return;
            setHandoff((prev) => prev?.requestId === handoff.requestId ? undefined : prev);
            if (!submitted || submitted === "chat") {
              if (submitted === "chat") setDraftOverride({ mode: "chat" });
              setSection("chat");
              focusWorkspaceSender();
              return;
            }
            setText((prev) => prev.trim() === handoff.source ? "" : prev);
            const used = new Set(submitted);
            setAgent((prev) => ({ ...prev,
              attachments: prev.attachments.filter((file) => !used.has(file.id)),
            }));
          }}
        />
      )}
      {allowed && panelSection === "employees" && (
        <AssistantEmployeesPanel
          key={user.id}
          activity={priority.activity}
          engines={priority.account ? [priority.account.engine] : priority.accounts.map(a => a.engine)}
          selected={selectedEmployee}
          select={setSelectedEmployee}
          drafts={employeeDrafts}
          setDrafts={setEmployeeDrafts}
          createProjectSignal={createProjectSignal}
          activeKnowledgeItem={activeKnowledgeItem}
          onActiveKnowledgeItemChange={setActiveKnowledgeItem}
          knowledgeView={
            docked ? (
              <AssistantKnowledgePanel
                key={user.id}
                target={knowledgeTarget}
                consumeCreate={consumeKnowledgeCreate}
                onActiveItemChange={setActiveKnowledgeItem}
                embeddedInEmployees
              />
            ) : undefined
          }
        />
      )}
      {!docked && allowed && panelSection === "knowledge" && (
        <AssistantKnowledgePanel
          key={user.id}
          target={knowledgeTarget}
          consumeCreate={consumeKnowledgeCreate}
          onActiveItemChange={setActiveKnowledgeItem}
          collapseTools={collapseTools}
        />
      )}
      {allowed && panelSection === "assets" && (
        <WorkspaceCreativeAssetsStage
          key={user.id}
          section={creativeAssetSection}
          onSectionChange={setCreativeAssetSection}
          onClose={() => setStage("ambient", { effect: "depth" })}
          collapseTools={docked ? undefined : collapseTools}
        />
      )}
      {allowed && panelGroup === "device" && (
        <Tabs
          tabBarExtraContent={collapseTools}
          size="small"
          activeKey={panelSection}
          onChange={switchGroupTab}
          items={[
            {
              key: "desktop",
              label: "我的电脑",
              children: (
                <AssistantDesktopPanel
                  open={toolsVisible && (docked || drawerSettled)}
                  data={desktop.data}
                  client={localClient.data}
                  clientError={localClient.error?.message}
                  error={desktop.error?.message || ""}
                  refresh={() =>
                    Promise.all([
                      desktop.refetch(),
                      ...(nativeDesktop ? [localClient.refetch()] : []),
                    ])
                  }
                  choose={chooseDesktop}
                  compose={() => {
                    if (docked && desktopTargetId)
                      setDraftOverride({
                        mode: "desktop",
                        deviceId: desktopTargetId,
                      });
                    openDesktopComposer();
                  }}
                  connectLocal={() => void setupDesktop()}
                  connecting={desktopConnecting}
                  disabled={busy || voice.listening}
                  setupNote={desktopSetupNote}
                  selectedId={desktopTargetId}
                  preferredId={preferredDeviceId}
                  automatic={docked}
                  executionMode={desktopExecutionMode}
                  onChangeExecutionMode={changeDesktopExecutionMode}
                  skydiveLive={skydiveLive}
                />
              ),
            },
            {
              key: "plugins",
              label: "浏览器与扩展",
              children: (
                <AssistantPluginsPanel
                  onOpenCli={() => switchGroupTab("cli")}
                  data={pluginsQuery.data}
                  loading={pluginsQuery.isFetching}
                  saving={pluginsSaving}
                  error={pluginsQuery.error as Error | null}
                  nativeDesktop={nativeDesktop}
                  extensionStatus={extensionStatus}
                  browserEmbedEnabled={browserEmbedEnabled}
                  setBrowserEmbedEnabled={setBrowserEmbedEnabled}
                  onSave={savePlugins}
                  onTryPrompt={(promptText) => {
                    setText(promptText);
                    setComposerFocused(true);
                    if (docked) {
                      setSection("chat");
                    } else {
                      selectSection("chat");
                    }
                    setOpen(true);
                  }}
                  onOpenDesktopPanel={() => switchGroupTab("desktop")}
                />
              ),
            },
            {
              key: "cli",
              label: "CLI 命令库",
              children: toolsVisible ? (
                <WorkspaceCli key={user.id} owner={String(user.id)} />
              ) : null,
            },
          ]}
        />
      )}
      {allowed && panelGroup === "settings" && (
        <Tabs
          tabBarExtraContent={collapseTools}
          size="small"
          activeKey={panelSection}
          onChange={switchGroupTab}
          items={[
            {
              key: "settings",
              label: "对话设置",
              children: conversationSettings,
            },
            {
              key: "voice",
              label: "语音设置",
              disabled: !docked && (sending || !!executing),
              children: toolsVisible && (
                <AssistantVoiceSettingsPanel
                  executionLabel={voiceExecutionLabel}
                  realtime={realtimeStatus}
                  status={voiceStatus}
                  context={includeContext}
                  setContext={setIncludeContext}
                  memory={includeMemory}
                  setMemory={setIncludeMemory}
                  startVoice={startVoice}
                />
              ),
            },
            {
              key: "memory",
              label: "个人记忆",
              children: (
                <AssistantMemoryPanel
                  data={memory.data}
                  loading={memory.isFetching}
                  error={memory.error}
                  save={saveMemory}
                  refresh={() => void memory.refetch()}
                  suggestion={memorySuggestion}
                  clearSuggestion={() => setMemorySuggestion(null)}
                />
              ),
            },
          ]}
        />
      )}
      {allowed && panelGroup === "tasks" && (
        <Tabs
          tabBarExtraContent={collapseTools}
          size="small"
          activeKey={panelSection}
          onChange={switchGroupTab}
          items={[
            {
              key: "tasks",
              label: "任务与文件",
              children: (
                <>
                  <AssistantCollaborationHistory key={user.id} />
                  <AgentTasksPanel
                    jobs={jobs.data || []}
                    refresh={() => void jobs.refetch()}
                    onAttach={(file) => {
                      if (uploading) {
                        message.info("请等附件上传完成后再添加");
                        return;
                      }
                      if (agent.attachments.length >= 6) {
                        message.warning("每次最多附加6个文件");
                        return;
                      }
                      setAgent((previous) => ({
                        ...previous,
                        attachments: [
                          ...previous.attachments.filter(
                            (f) => f.id !== file.id,
                          ),
                          file,
                        ],
                      }));
                      setSection("chat");
                    }}
                  />
                </>
              ),
            },
            { key: "activity", label: "动态反馈", children: activityPanel },
          ]}
        />
      )}
      {!docked && panelSection === "browser" && allowed && (
        <AssistantBrowserPanel
          key={user.id}
          open={toolsVisible && drawerSettled}
          owner={user.id}
          data={browser.data}
          error={browser.error?.message}
          refresh={() => browser.refetch()}
          choose={chooseBrowser}
          chooseLocal={undefined}
          disabled={busy || voice.listening}
          selection={browserSelection}
          selectTask={setSelectedBrowserTaskId}
          returnToChat={() => setSection("chat")}
          embedded={false}
          expanded={browserExpanded}
          toggleExpanded={() => setBrowserExpanded((value) => !value)}
          onSubmitting={setBrowserStarting}
          onStarted={(task) => setSelectedBrowserTaskId(task.id)}
        />
      )}
      {!allowed && panelSection === "activity" && activityPanel}
    </>
  );
  const chatContent = (
    <>
      {allowed &&
        chatVisible &&
        (speech.active || speech.blocked || speech.error) && (
          <div className="assistant-speech-status">
            <span>
              小序的声音 · AI 生成
              {voiceStatus.data?.ready
                ? ` · ${voiceStatus.data.voice}`
                : " · 尚未就绪"}
            </span>
            {!voiceStatus.data?.ready && (
              <Button size="small" type="link" onClick={openVoiceSettings}>
                语音设置
              </Button>
            )}
            {speech.active && (
              <span role="status">
                {speech.state === "thinking"
                  ? "小序正在准备声音…"
                  : "小序正在说话"}
              </span>
            )}
            {speech.blocked && (
              <Button size="small" onClick={speech.play}>
                播放小序声音
              </Button>
            )}
            {speech.error && <div role="alert">{speech.error}</div>}
          </div>
        )}
      <div
        className={
          !docked && section === "browser"
            ? "assistant-browser-chat"
            : undefined
        }
        hidden={(!docked && !["chat", "browser"].includes(section)) || !allowed}
      >
        <div
          className={
            !docked && section === "browser"
              ? "assistant-browser-chat-scroll assistant-chat-body"
              : undefined
          }
        >
          {!docked && (
            <div className="assistant-status">
              <span>
                {browserMode
                  ? browser.data?.ready
                    ? "独立浏览器已就绪"
                    : "独立浏览器暂未就绪"
                  : desktopMode || desktopOnlyPrompt
                    ? receiverReady
                      ? `电脑可接收任务 · ${desktopTarget?.name}`
                      : "我的电脑"
                    : data?.ready
                      ? "小序已就绪"
                      : "普通对话暂未就绪"}
              </span>
              <Button
                type="text"
                size="small"
                icon={<ReloadOutlined />}
                aria-label="刷新助理状态"
                onClick={() => void q.refetch()}
                loading={q.isFetching}
              />
            </div>
          )}
          {q.isLoading && <Spin />}
          {q.error && <Alert type="error" title={(q.error as Error).message} />}
          {showChatModel && !subscriptionReady && !q.isLoading && data && !data.ready && (
            <Alert
              type="warning"
              title={
                data.availabilityMessage || "请管理员启用并验证 AI 模型连接"
              }
            />
          )}
          {!messages.length && !liveCaptions.length && !voiceVisible && (
            docked ? (
              <div className="chat-codex-empty">
                <svg
                  className="chat-codex-emblem"
                  viewBox="0 0 40 40"
                  width="36"
                  height="36"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.5"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <rect x="6" y="8" width="28" height="20" rx="5" />
                  <path d="M14 28l-3 5 7-5" />
                  <path d="M13 16h14M13 21h9" />
                </svg>
                <h2>今天推进哪项业务</h2>
                <p className="chat-codex-empty-sub">
                  直接交代目标，支持查经营数据、跟进项目或 @AI 员工拉群执行
                </p>
                <div className="chat-codex-prompts">
                  {[
                    "查看今日经营分析与核心指标",
                    "查看我参与的项目最新进度",
                    "帮我安排明天下午 3 点的选款会",
                    "@修图师 帮我处理最新一批商品图",
                  ].map((prompt) => (
                    <button
                      key={prompt}
                      type="button"
                      className="chat-codex-prompt-btn"
                      disabled={busy}
                      onClick={() => {
                        setText(prompt);
                        focusWorkspaceSender();
                      }}
                    >
                      <span>{prompt}</span>
                      <ArrowRightOutlined aria-hidden="true" />
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              <div className="assistant-empty">
                <h3>从一句话开始处理业务</h3>
                <p>
                  {desktopOnlyPrompt
                    ? "在下方输入框描述要在电脑上执行的任务。"
                    : "查库存、看经营分析、跟进项目或派单给 AI 员工。"}
                </p>
                {(desktopOnlyPrompt
                  ? [desktopExample]
                  : [
                      "帮我安排明天下午3点的选款会",
                      "查看我参与的项目进度",
                      "查看最近的同步任务结果",
                      "@修图师 帮我处理最新一批商品图",
                    ]
                ).map((prompt) => (
                  <button
                    type="button"
                    key={prompt}
                    onClick={() => {
                      setText(prompt);
                    }}
                    disabled={busy}
                  >
                    {prompt}
                    <ArrowRightOutlined />
                  </button>
                ))}
              </div>
            )
          )}
          {viewedThread && (
            <div className="chat-codex-history-notice">
              <span>
                {switchingThreadId === viewedThread.id
                  ? `正在载入历史会话上下文 · ${viewedThread.title}`
                  : `历史会话 · ${viewedThread.title}`}
              </span>
              <Button
                type="link"
                size="small"
                onClick={() => setViewingThreadId(null)}
              >
                返回当前对话
              </Button>
            </div>
          )}
          <div className="assistant-messages" aria-label="助理对话记录">
            {messages.map((item, messageIndex) => {
              if (item.teamRunId) {
                return <AssistantTeamMessage key={item.id} id={item.teamRunId} />;
              }
              const rawPublicText =
                item.role === "assistant"
                  ? assistantPublicText(item.text)
                  : item.text;
              let prevUserText = "";
              if (item.role === "assistant") {
                for (let idx = messageIndex - 1; idx >= 0; idx--) {
                  if (messages[idx]?.role === "user") {
                    prevUserText = messages[idx].text;
                    break;
                  }
                }
              }
              const hasAigcEvidence = Boolean(
                item.evidence?.some(
                  (ev) => typeof ev.href === "string" && ev.href.startsWith("/aigc?"),
                ),
              );
              const isStreamingPlaceholder =
                item.role === "assistant" &&
                busy &&
                messageIndex === messages.length - 1;
              const suppressGenericAigcLink =
                item.role === "assistant" &&
                (hasAigcEvidence ||
                  (!isStreamingPlaceholder &&
                    hasChatAigcHandoff(
                      rawPublicText,
                      prevUserText,
                      user.permissions,
                      hasAigcEvidence,
                    )));
              const visibleToolEntries = (item.tools || [])
                .filter((id) => !(suppressGenericAigcLink && id === "aigc"))
                .map((id) => available.find((entry) => entry.id === id))
                .filter((entry): entry is (typeof available)[number] => Boolean(entry));
              return (
                <div
                  key={item.id}
                  className={`assistant-message assistant-message-${item.role}`}
                >
                  <Bubble
                    placement={item.role === "user" ? "end" : "start"}
                    variant={item.role === "user" ? "filled" : "borderless"}
                    header={
                      (item.role === "user" ? "你" : "小序") +
                      (item.source === "voice"
                        ? " · 语音"
                        : item.source === "team"
                          ? " · 团队任务"
                          : "")
                    }
                    content={(() => {
                      const extracted =
                        item.role === "assistant"
                          ? extractInlineVisualArtifacts(item.id, rawPublicText)
                          : { cleanText: rawPublicText, artifacts: [] };
                      return (
                        <div className="assistant-message-body">
                          {item.role === "assistant" && item.trace ? (
                            <AssistantMessageTrace trace={item.trace} />
                          ) : null}
                          <div className="assistant-message-text">
                            {(() => {
                              const displayText =
                                extracted.cleanText ||
                                (extracted.artifacts.length
                                  ? "已为你生成可视化页面，点击下方卡片即可在右侧面板直接查看成品与源码。"
                                  : "");
                              return item.role === "assistant" ? (
                                <AssistantMarkdownText text={displayText} />
                              ) : (
                                displayText
                              );
                            })()}
                            {item.role === "assistant" && item.notice ? (
                              <div className="assistant-model-hint">
                                {item.notice}
                              </div>
                            ) : null}
                          </div>
                          {extracted.artifacts.length > 0 && (
                            <div className="assistant-inline-artifact-list">
                              {extracted.artifacts.map((art) => {
                                const virtualFile: AgentFile = {
                                  id: art.id,
                                  name: art.title,
                                  mime:
                                    art.kind === "svg"
                                      ? "image/svg+xml"
                                      : "text/html",
                                  size: art.byteSize,
                                  source: "generated",
                                  createdAt: item.createdAt,
                                };
                                return (
                                  <div
                                    key={art.id}
                                    role="button"
                                    tabIndex={0}
                                    className="assistant-inline-artifact-card"
                                    onClick={() =>
                                      openArtifactPreview(virtualFile, {
                                        kind: art.kind,
                                        code: art.code,
                                      })
                                    }
                                    onKeyDown={(e) => {
                                      if (e.key === "Enter" || e.key === " ") {
                                        e.preventDefault();
                                        openArtifactPreview(virtualFile, {
                                          kind: art.kind,
                                          code: art.code,
                                        });
                                      }
                                    }}
                                  >
                                    <div className="assistant-inline-artifact-info">
                                      <span className="assistant-inline-artifact-icon">
                                        <GlobalOutlined />
                                      </span>
                                      <div className="assistant-inline-artifact-meta">
                                        <strong title={art.title}>
                                          {art.title}
                                        </strong>
                                        <small>
                                          {art.kind === "svg"
                                            ? "SVG 矢量图 · 点击在右侧预览与查看源码"
                                            : "HTML 成品页面 · 点击在右侧预览与下载"}
                                        </small>
                                      </div>
                                    </div>
                                    <Button size="small" type="primary">
                                      右侧预览
                                    </Button>
                                  </div>
                                );
                              })}
                            </div>
                          )}
                        </div>
                      );
                    })()}
                  />
                  {item.role === "assistant" && (
                    <div className="assistant-message-actions">
                      <Button
                        size="small"
                        type="text"
                        className={`assistant-speech-btn${speech.messageId === item.id ? " is-playing" : ""}`}
                        icon={
                          speech.messageId === item.id ? (
                            <StopOutlined />
                          ) : (
                            <SoundOutlined />
                          )
                        }
                        aria-label={
                          speech.messageId === item.id
                            ? "停止小序朗读"
                            : "小序朗读这条回复"
                        }
                        disabled={
                          !speech.supported || !voiceStatus.data?.ready || busy
                        }
                        onClick={() => {
                          if (speech.messageId === item.id) speech.stop();
                          else {
                            voice.stop();
                            void speech.read(item.id);
                          }
                        }}
                      >
                        {speech.messageId === item.id ? "停止朗读" : "小序朗读"}
                      </Button>
                    </div>
                  )}
                  <AssistantBusinessResults
                    item={item}
                    feed={activity.data}
                    executing={executing}
                    execute={(action) => void execute(action)}
                    remember={(entry) => {
                      setMemorySuggestion({
                        ...entry,
                        id: crypto.randomUUID(),
                      });
                      setSection("memory");
                    }}
                  />
                  {item.role === "assistant" && !isStreamingPlaceholder && (
                    <AssistantAigcHandoffBar
                      messageId={item.id}
                      assistantText={rawPublicText}
                      userText={prevUserText}
                      permissions={user.permissions}
                      busy={busy}
                      hasAigcEvidence={hasAigcEvidence}
                      onNavigate={(href) => {
                        if (!docked) setOpen(false);
                        navigate(href);
                      }}
                      onSendFollowUp={(prompt) => {
                        void send(prompt);
                      }}
                    />
                  )}
                  {item.role === "assistant" &&
                    (item.chromeDiagnostics || item.chromeScreenshots?.length) && (
                      <div className="assistant-chrome-report">
                        {item.chromeDiagnostics && (
                          <div className="assistant-chrome-badges">
                            <span className="assistant-chrome-badge">
                              原版 Chrome
                              {item.chromeDiagnostics.chromeVersion
                                ? ` ${item.chromeDiagnostics.chromeVersion.split(".")[0]}`
                                : ""}
                              {" · "}
                              {item.chromeDiagnostics.mode === "autoconnect"
                                ? "直连日常"
                                : "独立托管"}
                            </span>
                            <span
                              className={`assistant-chrome-badge ${item.chromeDiagnostics.consoleErrors > 0 ? "is-err" : item.chromeDiagnostics.consoleWarnings > 0 ? "is-warn" : "is-ok"}`}
                            >
                              控制台 {item.chromeDiagnostics.consoleErrors} 错误 /{" "}
                              {item.chromeDiagnostics.consoleWarnings} 警告
                            </span>
                            <span
                              className={`assistant-chrome-badge ${item.chromeDiagnostics.failedRequests > 0 ? "is-warn" : "is-ok"}`}
                            >
                              网络 {item.chromeDiagnostics.failedRequests}/
                              {item.chromeDiagnostics.totalRequests} 异常
                            </span>
                            {typeof item.chromeDiagnostics.performanceScore ===
                              "number" && (
                              <span
                                className={`assistant-chrome-badge ${item.chromeDiagnostics.performanceScore >= 80 ? "is-ok" : item.chromeDiagnostics.performanceScore >= 50 ? "is-warn" : "is-err"}`}
                              >
                                性能 {item.chromeDiagnostics.performanceScore} 分
                              </span>
                            )}
                            {typeof item.chromeDiagnostics.lcpMs === "number" && (
                              <span className="assistant-chrome-badge">
                                首屏 LCP {(item.chromeDiagnostics.lcpMs / 1000).toFixed(1)}s
                              </span>
                            )}
                          </div>
                        )}
                        {item.chromeScreenshots && item.chromeScreenshots.length > 0 && (
                          <div className="assistant-chrome-shots">
                            {item.chromeScreenshots.map((shot, idx) => (
                              <div key={`${item.id}-shot-${idx}`} className="assistant-chrome-shot">
                                <img
                                  className="assistant-chrome-shot-img"
                                  src={shot.dataUrl}
                                  alt={shot.caption}
                                  onClick={() => setChromePreviewShot(shot)}
                                />
                                <div className="assistant-chrome-shot-foot">
                                  <span title={shot.caption}>{shot.caption}</span>
                                  <a
                                    href={shot.dataUrl}
                                    download={`chrome-screenshot-${idx + 1}.jpg`}
                                  >
                                    保存
                                  </a>
                                </div>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    )}
                  {item.role === "assistant" &&
                    item.webNavigation &&
                    assistantWebsiteUrl(item.webNavigation.url) && (
                      <div className="assistant-tool-links">
                        <a
                          href={assistantWebsiteUrl(item.webNavigation.url)}
                          target="_blank"
                          rel="noopener noreferrer"
                          onClick={(event) => {
                            const safeUrl = assistantWebsiteUrl(
                              item.webNavigation!.url,
                            );
                            if (safeUrl && openInEmbeddedBrowser(safeUrl, user.id)) {
                              event.preventDefault();
                            }
                          }}
                        >
                          打开{item.webNavigation.title}
                          <ArrowRightOutlined />
                        </a>
                      </div>
                    )}
                  {!!item.schedules?.length && (
                    <>
                      <AgentMessageResults item={item} jobs={jobs.data || []} />
                      <div className="assistant-schedule-proposals">
                        {item.schedules.map((event) => {
                          const added = [...schedule, ...pendingSchedules].some(
                            (existing) => existing.id === event.id,
                          );
                          return (
                            <div
                              key={event.id}
                              className="assistant-schedule-proposal"
                            >
                              <span>
                                <CalendarOutlined /> 待确认日程
                              </span>
                              <strong>{event.title}</strong>
                              <p>
                                {event.date} · {event.startTime || "全天"}
                                {event.endTime ? `–${event.endTime}` : ""}
                              </p>
                              {event.note && <p>{event.note}</p>}
                              <Button
                                size="small"
                                disabled={added || schedule.length >= 500}
                                onClick={() => onSchedule(event)}
                              >
                                {added ? "已加入日程草稿" : "加入日程草稿"}
                              </Button>
                            </div>
                          );
                        })}
                      </div>
                    </>
                  )}
                  {visibleToolEntries.length > 0 && (
                    <div className="assistant-tool-links">
                      {visibleToolEntries.map((tool) => (
                        <Link
                          key={tool.id}
                          to={tool.path}
                          onClick={() => {
                            if (!docked) setOpen(false);
                          }}
                        >
                          {tool.title}
                          <ArrowRightOutlined />
                        </Link>
                      ))}
                    </div>
                  )}
                  {!item.schedules?.length && (
                    <AgentMessageResults item={item} jobs={jobs.data || []} />
                  )}
                  {item.browserTaskId &&
                    item.browserTaskId !==
                      (docked || browserMode
                        ? activeBrowserTask?.id
                        : undefined) &&
                    (() => {
                      const task = browser.data?.tasks.find(
                        (entry) => entry.id === item.browserTaskId,
                      );
                      return task ? (
                        <AssistantBrowserTaskCard
                          task={task}
                          refresh={() => browser.refetch()}
                          inspect={() => inspectBrowser(task.id)}
                        />
                      ) : (
                        <Button
                          size="small"
                          onClick={() => inspectBrowser(item.browserTaskId)}
                        >
                          查看浏览器任务进度
                        </Button>
                      );
                    })()}
                  {item.desktopTaskId &&
                    item.desktopTaskId !== activeDesktopTask?.id &&
                    (() => {
                      const task = desktop.data?.tasks.find(
                        (entry) => entry.id === item.desktopTaskId,
                      );
                      return task ? (
                        <AssistantDesktopTaskCard
                          task={task}
                          localDeviceId={localDesktopId}
                          device={desktop.data?.devices.find(
                            (entry) => entry.id === task.deviceId,
                          )}
                          refresh={() => desktop.refetch()}
                        />
                      ) : (
                        <Button
                          size="small"
                          onClick={() => setSection("desktop")}
                        >
                          查看电脑任务进度
                        </Button>
                      );
                    })()}
                  {item.taskEngineRunId && (
                    <AssistantTaskCard
                      runId={item.taskEngineRunId}
                      initialRun={taskEngineRuns[item.taskEngineRunId]}
                      workOpts={workContext(
                        draftRoute ?? {
                          kind: "site",
                          label: "网站内",
                        },
                      )}
                      onRefreshDesktop={() => void desktop.refetch()}
                    />
                  )}
                </div>
              );
            })}
            {liveCaptions.map((caption) => (
              <Bubble
                key={caption.id}
                placement={caption.role === "user" ? "end" : "start"}
                variant={caption.role === "user" ? "filled" : "borderless"}
                header={caption.role === "user" ? "你 · 语音" : "小序 · 语音"}
                content={
                  <div className="assistant-message-text">{caption.text}</div>
                }
              />
            ))}
            {voiceVisible && <div className="assistant-chat-voice-slot" />}
            {checkingSend ? (
              <div className="assistant-status" role="status">
                <Spin size="small" />
                <span>正在核对发送结果…</span>
              </div>
            ) : embeddedBrowserRunningNote ? (
              <Bubble
                placement="start"
                variant="borderless"
                header="小序"
                content={
                  <div className="work-progress" role="status">
                    <span>{!webPaused && <Spin size="small" />} {webPaused?"已暂停，等待你继续":embeddedBrowserRunningNote}</span>
                    {backgroundRun.current && <>
                      <small>你可以继续使用电脑。接手后，本次自动操作结束。</small>
                      <div className="work-progress-actions">
                        <Button size="small" onClick={()=>{
                          backgroundRun.current?.setPaused(!webPaused);
                          setWebPaused(!webPaused);
                        }}>{webPaused?"继续":"暂停"}</Button>
                        <Button size="small" onClick={() => backgroundRun.current?.cancel(true)}>人工接手</Button>
                        <Button size="small" danger onClick={() => backgroundRun.current?.cancel()}>停止</Button>
                      </div>
                    </>}
                  </div>
                }
              />
            ) : busy && !gptVoice.active ? (
              <Bubble
                placement="start"
                variant="borderless"
                header="小序"
                content={
                  <AssistantLiveTrace
                    hasAttachments={
                      agent.attachments.length > 0 ||
                      Boolean(messages.at(-1)?.attachments?.length)
                    }
                    isPublicSearch={Boolean(
                      messages.at(-1)?.role === "user" &&
                        !messages.at(-1)?.attachments?.length &&
                        shouldSearchAssistantPublicWeb(messages.at(-1)!.text),
                    )}
                    isTaskDispatch={browserMode || desktopMode}
                    localStream={localSubStream}
                    fetchProgress={() =>
                      api("/my-workspace/assistant/progress")
                        .then(
                          (res: { data?: LiveProgressSnapshot }) => res.data,
                        )
                        .catch(() => undefined)
                    }
                  />
                }
              />
            ) : null}
            {!checkingSend && (error || data?.error) && (
              <Alert type="error" title={error || data?.error} showIcon />
            )}
            <div ref={bottom} />
          </div>
        </div>
        {!docked && section === "browser" && allowed && (
          <div className="assistant-browser-chat-compose">{sender(true)}</div>
        )}
      </div>
    </>
  );
  return (
    <AssistantHubContext.Provider
      value={{
        allowed,
        directorModel: {
          value: directorValue,
          picker: (disabled) => allowed
            ? renderPicker(true, disabled)
            : <span className="wf-muted" title="使用订阅路由需要工作台对话权限">规则识别</span>,
        },
        conversation: data,
        busy,
        gptVoice,
        voiceStatus: activeVoiceStatus,
        voiceStatusError:
          realtimeStatus.error?.message ||
          (!useRealtime && voiceStatus.error?.message) ||
          "",
        voiceVisible,
        voiceExecutionLabel,
        voiceCanSwitchToSiteScreen: !docked && (browserMode || desktopMode),
        switchVoiceToSiteScreen: () => {
          void switchVoiceToSiteScreen();
        },
        voiceCanSwitchToDesktopScreen: !docked && !desktopMode,
        switchVoiceToDesktopScreen: () => {
          void switchVoiceToDesktopScreen();
        },
        startVoice,
        closeVoice,
        openVoiceSettings,
        voiceState: gptVoice.active
          ? (gptVoice.state as Exclude<typeof gptVoice.state, "idle">)
          : speech.active
            ? (speech.state as "thinking" | "speaking")
            : voice.listening
              ? "listening"
              : voice.speaking
                ? "speaking"
                : undefined,
        announce,
        compose: (variant?: "floating" | "codex") =>
          sender(variant === "codex" ? "codex" : "floating"),
        openPanel,
        previewArtifact: allowed ? openArtifactPreview : undefined,
        feed: activity.data,
        feedLoading: activity.isLoading,
        feedError: activity.error,
        seen,
        pendingSchedules,
        consumeSchedule: (id) =>
          setPendingSchedules((previous) =>
            previous.filter((event) => event.id !== id),
          ),
        setDraftSchedule,
        skydiveLive,
        skydiveHudAnswer,
        clearSkydiveHudAnswer,
        desktopExecutionMode,
        onChangeDesktopExecutionMode: changeDesktopExecutionMode,
        workbench: allowed
          ? {
              toolsOpen: workspaceToolsOpen,
              chatOpen: workspaceChatOpen,
              tool: workspaceTool,
              activeStage,
              stageTransitionSeq,
              stageTransitionEffect,
              hasRunningEmployees,
              showBrowserEdgeToggle:
                activeStage === "ambient" ||
                activeStage === "chat" ||
                (activeStage === "employees" &&
                  Boolean(selectedEmployee) &&
                  selectedEmployee !== "directory" &&
                  selectedEmployee !== "groups" &&
                  selectedEmployee !== "board" &&
                  selectedEmployee !== "new" &&
                  selectedEmployee !== "knowledge"),
              setStage,
              setToolsOpen,
              selectTool: setSection,
              openEmployee: (id) => {
                setSelectedEmployee(id);
                setStage("employees", { effect: "depth" });
              },
              openKnowledge: (destination) => {
                setKnowledgeTarget({ destination, key: crypto.randomUUID() });
                setActiveKnowledgeItem(
                  destination === "new"
                    ? "new"
                    : typeof destination === "object"
                      ? destination.id
                      : "overview",
                );
                setStage("knowledge", { effect: "depth" });
              },
              openCreativeAssets: (nextSection) => {
                if (nextSection) setCreativeAssetSection(nextSection);
                setStage("assets", { effect: "depth" });
              },
              startGoalWithFiles: (payload) => {
                const requestId = crypto.randomUUID();
                setHandoff({
                  owner: user.id,
                  requestId,
                  goal: payload.goal || "",
                  source: "",
                  mode: "once",
                  rounds: "7",
                  hours: "2",
                  start: "",
                  attachments: payload.attachments.slice(0, 6),
                });
                setStage("goals", { effect: "depth" });
              },
              stageEmployeeInput: (payload) => {
                autoEmployeeSynced.current = false;
                if (
                  payload.mode === "employee" &&
                  payload.employeeId &&
                  payload.employeeName
                ) {
                  setDraftOverride({
                    mode: "employee",
                    employeeId: payload.employeeId,
                    employeeName: payload.employeeName,
                    replyTo: payload.replyTo,
                  });
                } else if (payload.mode === "group-reply" && payload.replyTo) {
                  setDraftOverride({
                    mode: "group-reply",
                    taskId: payload.replyTo.taskId,
                    requestId: payload.replyTo.requestId,
                    title: payload.replyTo.title,
                  });
                } else if (payload.mode === "auto") {
                  setDraftOverride(undefined);
                } else {
                  setDraftOverride({ mode: "employees" });
                }
                if (typeof payload.text === "string") {
                  setText(payload.text.slice(0, 4000));
                }
                if (payload.attachments?.length) {
                  setAgent((previous) => ({
                    ...previous,
                    attachments: [
                      ...new Map(
                        [...previous.attachments, ...payload.attachments!].map(
                          (f) => [f.id, f],
                        ),
                      ).values(),
                    ].slice(0, 6),
                  }));
                }
                if (payload.focus !== false) focusWorkspaceSender();
              },
              hasRunningBrowser: Boolean(activeBrowserTask),
              agentActivity: priority.activity,
              agentEngines: priority.account
                ? [priority.account.engine]
                : priority.accounts.map((a) => a.engine),
              desktopOnline: Boolean(
                desktop.data?.devices.some((d) => d.online),
              ),
              openGoal: (goalId) => {
                setInboxGoal(goalId);
                setStage("goals", { effect: "depth" });
              },
              browserSidebarOpen,
              setBrowserSidebarOpen,
              toggleBrowserSidebar,
              registerTools: setWorkspaceToolsHost,
              registerChat: setWorkspaceChatHost,
              registerBrowserSidebar: setWorkspaceBrowserHost,
            }
          : undefined,
      }}
    >
      {children}
      {canManageEngines && (
        <SubscriptionEngines
          key={user.id}
          open={enginesOpen}
          close={() => setEnginesOpen(false)}
          owner={String(user.id)}
          isSuperAdmin={isSuperAdmin}
          activeProfile={priority.account?.profile}
          priority={{
            ...priority,
            choose: (account) => {
              priority.choose(account);
              if (account) {
                setChatModel(AUTO_CHAT_MODEL_ID);
                setEnginesOpen(false);
                message.info(`已锁定 ${account.label}，连接后仅使用该账号`);
              }
            },
            enableAutoRouting: () => {
              priority.enableAutoRouting();
              setChatModel(AUTO_CHAT_MODEL_ID);
              setEnginesOpen(false);
              message.info("已开启个人订阅智能自由路由");
            },
            disableSubscription: () => {
              priority.disableSubscription();
              message.info("已关闭本机个人订阅主通道");
            },
          }}
          onReset={(id) => priority.reset(id)}
          onRename={(id, name) => priority.rename(id, name)}
        />
      )}
      <VoicePresentationPanel
        voiceActive={realtimeVoice.active}
        speaking={realtimeVoice.state === "speaking"}
        caption={realtimeVoice.captions
          .filter((caption) => caption.role === "assistant")
          .at(-1)}
      />
      {docked &&
        workspaceToolsHost &&
        createPortal(
          <div className="workspace-tool-panels" data-tool={panelSection}>
            {panels}
          </div>,
          workspaceToolsHost,
        )}
      {docked &&
        workspaceBrowserHost &&
        createPortal(
          artifactPreview && artifactPreview.owner === user.id ? (
            <AssistantArtifactPreview
              key={artifactPreview.file.id}
              file={artifactPreview.file}
              inlineSource={artifactPreview.inlineSource}
              onSwitchToBrowser={() => setArtifactPreview(undefined)}
              onRequestRepair={requestArtifactRepair}
              onClose={closeArtifactPreview}
            />
          ) : (
            <AssistantBrowserPanel
              key={user.id}
              open={browserSidebarOpen}
              owner={user.id}
              data={browser.data}
              error={browser.error?.message}
              refresh={() => browser.refetch()}
              choose={chooseBrowser}
              chooseLocal={chooseLocalBrowser}
              disabled={busy || voice.listening}
              selection={browserSelection}
              selectTask={setSelectedBrowserTaskId}
              returnToChat={() => setBrowserSidebarOpen(false)}
              embedded
              expanded={browserExpanded}
              toggleExpanded={() => setBrowserExpanded((value) => !value)}
              onSubmitting={setBrowserStarting}
              onStarted={(task) => setSelectedBrowserTaskId(task.id)}
            />
          ),
          workspaceBrowserHost,
        )}
      {docked &&
        workspaceChatHost &&
        createPortal(
          <section
            className="workspace-inline-chat chat-codex-layout assistant-screen"
            role="dialog"
            aria-modal={false}
            aria-label="AI 个人助理"
          >
            <WorkspaceDualSidebar
              activeRail="chat"
              title="小序对话"
              ariaLabel="对话会话列表"
              extraMenu={panelMenu}
              closeLabel="收起文字对话"
              onClose={() => {
                setStage("ambient", { effect: "depth" });
                voice.stop();
                speech.stop();
              }}
              headerActions={
                <>
                  <Button
                    type="text"
                    size="small"
                    icon={<SearchOutlined />}
                    aria-label="搜索历史会话"
                    title="搜索历史会话"
                    onClick={() => {
                      setThreadSearchOpen((prev) => !prev);
                      if (threadSearchOpen) setThreadSearch("");
                    }}
                  />
                  <Button
                    type="text"
                    size="small"
                    icon={<PlusOutlined />}
                    aria-label="发起新聊天"
                    title="新聊天"
                    onClick={() => void startNewChat()}
                  />
                </>
              }
              subheader={
                threadSearchOpen ? (
                  <Input
                    size="small"
                    allowClear
                    prefix={<SearchOutlined />}
                    placeholder="搜索对话…"
                    value={threadSearch}
                    onChange={(event) => setThreadSearch(event.target.value)}
                    autoFocus
                  />
                ) : undefined
              }
            >
              <div className="workspace-sublist-section">
                <button
                  type="button"
                  aria-label="新聊天"
                  className={`workspace-sublist-row${
                    !viewingThreadId &&
                    (optimisticBlankChat ||
                      suppressResidualServerMessages ||
                      serverMessages.length === 0)
                      ? " is-active"
                      : ""
                  }`}
                  onClick={() => void startNewChat()}
                >
                  <span className="workspace-sublist-icon" data-tone="blue">
                    <EditOutlined />
                  </span>
                  <span className="workspace-sublist-row-text">新聊天</span>
                </button>
              </div>
              {recentProjectGroups.length > 0 && (
                <div className="workspace-sublist-section">
                  <div className="workspace-sublist-group-label">
                    <span>协作项目</span>
                  </div>
                  {recentProjectGroups.map((task) => {
                    const groupTitle =
                      task.groupName || defaultTaskGroupName(task.goal);
                    return (
                      <button
                        key={task.id}
                        type="button"
                        className="workspace-sublist-row"
                        title={groupTitle}
                        onClick={() => {
                          setSelectedEmployee(`group:${task.id}`);
                          setStage("employees", { effect: "depth" });
                        }}
                      >
                        <span
                          className="workspace-sublist-icon"
                          data-tone="amber"
                        >
                          <FolderOutlined />
                        </span>
                        <span className="workspace-sublist-row-text">
                          {groupTitle}
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}
              <div className="workspace-sublist-section">
                <div className="workspace-sublist-group-label">
                  <span>最近对话</span>
                </div>
                {filteredSavedThreads.length ? (
                  filteredSavedThreads.map((thread) => {
                    const isActive = viewingThreadId
                      ? viewingThreadId === thread.id
                      : !optimisticBlankChat &&
                        serverMessages.length > 0 &&
                        activeThreadId === thread.id;
                    return (
                      <div
                        key={thread.id}
                        className={`workspace-sublist-row-wrap${isActive ? " is-active" : ""}`}
                      >
                        <button
                          type="button"
                          className={`workspace-sublist-row${isActive ? " is-active" : ""}`}
                          title={thread.title}
                          onClick={() => {
                            void activateSavedThread(thread);
                          }}
                        >
                          <span
                            className="workspace-sublist-icon"
                            data-tone="teal"
                          >
                            <MessageOutlined />
                          </span>
                          <span className="workspace-sublist-row-text">
                            {thread.title}
                          </span>
                        </button>
                        <button
                          type="button"
                          className="workspace-sublist-row-action"
                          aria-label={`删除会话 ${thread.title}`}
                          title="删除会话记录"
                          onClick={() => {
                            const nextThreads = removeSavedThread(
                              savedThreads,
                              thread.id,
                            );
                            const remainingCount = mergedThreads.filter(
                              (item) => item.id !== thread.id,
                            ).length;
                            const isDeletingActive =
                              thread.id === activeThreadId ||
                              (Boolean(serverMessages[0]?.id) &&
                                thread.messages[0]?.id ===
                                  serverMessages[0]?.id);
                            setSavedThreads(nextThreads);
                            saveThreadsToStorage(user.id, nextThreads);
                            if (viewingThreadId === thread.id) {
                              setViewingThreadId(null);
                            }
                            if (remainingCount === 0) {
                              setThreadsExplicitlyCleared(true);
                            }
                            if (
                              (isDeletingActive || remainingCount === 0) &&
                              serverMessages.length > 0 &&
                              !sending &&
                              !executing &&
                              data?.state !== "PENDING"
                            ) {
                              setActiveThreadId(crypto.randomUUID());
                              setOptimisticBlankChat(true);
                            }
                            void api(
                              `/my-workspace/assistant/threads/${thread.id}/delete`,
                              "POST",
                              {},
                            )
                              .then((res) => {
                                const payload = res?.data as
                                  | {
                                      clearedActive?: boolean;
                                      conversation?: AssistantConversation;
                                    }
                                  | undefined;
                                if (payload?.conversation) {
                                  queryClient.setQueryData(
                                    ["personal-assistant", user.id],
                                    { data: payload.conversation },
                                  );
                                } else if (isDeletingActive || remainingCount === 0) {
                                  void clearServerConversation(data?.version);
                                }
                                void serverThreadsQuery.refetch();
                              })
                              .catch(() => {
                                if (isDeletingActive || remainingCount === 0) {
                                  void clearServerConversation(data?.version);
                                }
                              })
                              .finally(() => setOptimisticBlankChat(false));
                          }}
                        >
                          <CloseOutlined />
                        </button>
                      </div>
                    );
                  })
                ) : (
                  <div className="workspace-sublist-empty">
                    {threadSearch.trim() ? "未找到匹配会话" : "暂无历史会话"}
                  </div>
                )}
              </div>
            </WorkspaceDualSidebar>
            <div className="chat-codex-main">
              {allowed && chatVisible && !handoff && (
                <OperatingInbox key={user.id} open={id=>{setInboxGoal(id);selectSection("goals");}}/>
              )}
              <div className="workspace-inline-chat-scroll chat-codex-scroll assistant-chat-body ant-drawer-body">
                {chatContent}
              </div>
              <div className="chat-codex-composer-wrap">{sender("codex")}</div>
            </div>
          </section>,
          workspaceChatHost,
        )}
      {!docked && (
        <Drawer
          open={open}
          aria-label="AI 个人助理"
          aria-labelledby=""
          closable={{ placement: "end" }}
          afterOpenChange={setDrawerSettled}
          onClose={() => {
            playbackAllowed.current = false;
            setOpen(false);
            voice.stop();
            speech.stop();
          }}
          title={
            <span className="assistant-panel-heading">
              {allowed && <SidebarAssistant compact />}
              <span className="assistant-panel-title-group">
                <span className="assistant-panel-title">
                  {section === "chat"
                    ? "小序"
                    : section === "artifact"
                      ? "文件预览"
                      : panelGroup === "device"
                        ? "本机与设备"
                        : sectionItems.find((item) => item.key === panelGroup)
                            ?.label}
                </span>
                {section === "chat" && (
                  <span className="assistant-panel-badge">AI 个人助理</span>
                )}
              </span>
            </span>
          }
          size={1120}
          rootClassName={`personal-assistant-drawer assistant-screen${section === "browser" ? ` assistant-browser-workspace${browserExpanded ? " assistant-browser-expanded" : ""}` : ""}`}
          classNames={{
            body:
              section === "browser"
                ? "assistant-browser-body"
                : section === "chat"
                  ? "assistant-chat-body"
                  : "assistant-secondary-body",
          }}
          extra={panelMenu}
          footer={section === "chat" && allowed ? sender(true) : null}
        >
          {panels}
          {chatContent}
        </Drawer>
      )}
      {docked && <WorkSettings view={workSettings}
        close={()=>setWorkSettings(null)}
        enabled={desktopAutoControl}
        toggle={toggleDesktopAutoControl}
        desktop={workOptions().desktop}
        ready={!!(nativeDesktop?localDevice:desktopTarget)?.online && !!(nativeDesktop?localDevice:desktopTarget)?.crossWindowAuthorized}
        device={(nativeDesktop?localDevice:desktopTarget)?.name}
        manage={()=>{setWorkspaceToolsOpen(true);selectSection("desktop");}}
        connect={nativeDesktop?()=>void setupDesktop():undefined}
        setup={()=>void openWorkTools("panel").catch(e=>setError(e.message))}
        employee={()=>{setText(prev=>prev.trim()?prev.trimEnd()+" @":"@");setMentionDismissedFor("");focusWorkspaceSender();}}
      />}
      {docked && (
        <CreativeAssetPickerModal
          open={assetPickerOpen}
          draft={creativeDraft}
          creativeAssets={composerCreativeAssets}
          onChange={setCreativeDraft}
          onClose={() => setAssetPickerOpen(false)}
        />
      )}
      <Modal
        open={Boolean(chromePreviewShot)}
        title={chromePreviewShot?.caption || "原版 Chrome 实拍截图"}
        footer={
          chromePreviewShot ? (
            <Button
              type="primary"
              href={chromePreviewShot.dataUrl}
              download="chrome-screenshot.jpg"
            >
              保存截图
            </Button>
          ) : null
        }
        width={960}
        destroyOnHidden
        onCancel={() => setChromePreviewShot(null)}
      >
        {chromePreviewShot && (
          <img
            src={chromePreviewShot.dataUrl}
            alt={chromePreviewShot.caption}
            style={{ width: "100%", borderRadius: 8, display: "block" }}
          />
        )}
      </Modal>
      {canConfigureModelPicker && (
        <Modal
          open={pickerConfigOpen}
          title="配置工作台对话模型列表"
          footer={null}
          width={780}
          destroyOnHidden
          onCancel={() => setPickerConfigOpen(false)}
        >
          <AssistantModelPickerConfigPanel
            modal
            onSaved={() => {
              setPickerConfigOpen(false);
              void modelCatalog.refetch();
            }}
          />
        </Modal>
      )}
    </AssistantHubContext.Provider>
  );
}
