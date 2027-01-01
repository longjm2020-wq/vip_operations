import { useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import {
  Alert,
  App,
  Button,
  Popover,
  Progress,
  Segmented,
  Spin,
  Switch,
  Tag,
  Tooltip,
} from "antd";
import {
  AppstoreOutlined,
  ArrowDownOutlined,
  ArrowRightOutlined,
  ArrowUpOutlined,
  BarChartOutlined,
  CameraOutlined,
  CheckCircleOutlined,
  DashboardOutlined,
  DislikeOutlined,
  ExclamationCircleOutlined,
  FileTextOutlined,
  FolderOpenOutlined,
  LikeOutlined,
  PauseCircleOutlined,
  PlayCircleOutlined,
  ReloadOutlined,
  SearchOutlined,
  SettingOutlined,
  SlidersOutlined,
  SwapOutlined,
  TeamOutlined,
  ThunderboltOutlined,
  UnorderedListOutlined,
} from "@ant-design/icons";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import { api } from "./api";
import { useUser } from "./shared";
import { AssistantHubContext } from "./assistant-hub-context";
import { WorkspaceWelcomeCards } from "./workspace-welcome-cards";
import {
  buildCompassSparkPath,
  buildGreetingByHour,
  buildTrendSparkGeometry,
  formatCompactRmb,
  formatDeltaPercent,
  formatRelativeTimeShort,
  orderedAllDashboardCards,
  resolveDashboardViewMode,
} from "./workspace-dashboard-model";
import { formatDispatchModeLabel } from "./assistant-employee-board-model";
import { canUsePersonalAssistant } from "../../../packages/contracts/src/personal-assistant";
import {
  employeeBatchPrefix,
  employeeInspectionGoal,
  employeeReuseRetouchGoal,
  employeeSampleRetouchGoal,
} from "../../../packages/contracts/src/assistant-employees";
import {
  defaultWorkspaceDashboardPref,
  workspaceDashboardCardIds,
  workspaceDashboardCardLabels,
  type WorkspaceDashboardCardId,
  type WorkspaceDashboardDeliverable,
  type WorkspaceDashboardLiveTask,
  type WorkspaceDashboardPayload,
  type WorkspaceDashboardPendingItem,
  type WorkspaceDashboardPref,
  type WorkspaceDashboardViewMode,
} from "../../../packages/contracts/src/workspace-dashboard";
import "./workspace-dashboard.css";

const prefStorageKey = (uid: string | number) => `xuti.workspace.dashboard.${uid}`;

const statusLabels: Record<string, string> = {
  QUEUED: "排队中",
  PLANNING: "规划中",
  RUNNING: "执行中",
  REVIEWING: "验收中",
  DONE: "已完成",
  NEEDS_USER: "待处理",
  FAILED: "失败",
  CANCELED: "已停止",
  ACTIVE: "进行中",
  REVIEW: "待确认",
  BLOCKED: "已阻塞",
  PAUSED: "已暂停",
};

const pendingKindMeta: Record<
  WorkspaceDashboardPendingItem["kind"],
  { label: string; color: string }
> = {
  task_input: { label: "待补充", color: "warning" },
  task_attention: { label: "待核对", color: "orange" },
  goal_review: { label: "待确认", color: "gold" },
  goal_blocked: { label: "已阻塞", color: "error" },
};

const engineNames: Record<string, string> = {
  antigravity: "Antigravity",
  codex: "Codex",
};

const liveStatuses = new Set(["QUEUED", "PLANNING", "RUNNING", "REVIEWING"]);

function readLocalPref(uid: string | number): WorkspaceDashboardPref | undefined {
  try {
    const raw = localStorage.getItem(prefStorageKey(uid));
    if (!raw) return undefined;
    const parsed = JSON.parse(raw) as Partial<WorkspaceDashboardPref>;
    return {
      viewMode:
        parsed.viewMode === "dashboard" ||
        parsed.viewMode === "zen" ||
        parsed.viewMode === "auto"
          ? parsed.viewMode
          : "auto",
      hiddenCards: Array.isArray(parsed.hiddenCards)
        ? parsed.hiddenCards.filter((id): id is WorkspaceDashboardCardId =>
            (workspaceDashboardCardIds as readonly string[]).includes(id),
          )
        : [],
      cardOrder: orderedAllDashboardCards(parsed),
    };
  } catch {
    return undefined;
  }
}

function writeLocalPref(uid: string | number, pref: WorkspaceDashboardPref) {
  try {
    localStorage.setItem(prefStorageKey(uid), JSON.stringify(pref));
  } catch {
    // 忽略本地存储异常
  }
}

function taskPercent(task: WorkspaceDashboardLiveTask): number {
  if (task.status === "DONE") return 100;
  if (task.stepCount > 0) {
    return Math.max(
      8,
      Math.min(96, Math.round((task.completedSteps / task.stepCount) * 100)),
    );
  }
  if (task.status === "REVIEWING") return 82;
  if (task.status === "RUNNING") return 46;
  if (task.status === "PLANNING") return 18;
  return 8;
}

/** 成果缩略图（失败时优雅降级为文档/媒体图标）。 */
function DeliverableThumb({
  item,
  onOpen,
}: {
  item: WorkspaceDashboardDeliverable;
  onOpen: () => void;
}) {
  const [imgFailed, setImgFailed] = useState(false);
  const isImage = Boolean(item.file?.mime.startsWith("image/")) && !imgFailed;
  return (
    <div
      className="wd-deliv-media"
      role="button"
      tabIndex={0}
      aria-label={`预览成果：${item.title}`}
      onClick={onOpen}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onOpen();
        }
      }}
    >
      {isImage && item.file ? (
        <img
          src={`/api/v1/my-workspace/assistant/files/${encodeURIComponent(item.file.id)}/preview`}
          alt={item.file.name || item.title}
          loading="lazy"
          onError={() => setImgFailed(true)}
        />
      ) : (
        <div className="wd-deliv-doc-icon">
          <FileTextOutlined />
          <span>{item.file?.name || item.excerpt || item.title}</span>
        </div>
      )}
    </div>
  );
}

/** 首页可视化指挥舱（V1 + V2），支持与极简星环一键切换。 */
export function WorkspaceDashboard({
  hidden = false,
  initialPref,
  onActiveChange,
}: {
  hidden?: boolean;
  initialPref?: WorkspaceDashboardPref;
  onActiveChange?: (active: boolean) => void;
}) {
  const user = useUser();
  const navigate = useNavigate();
  const hub = useContext(AssistantHubContext);
  const queryClient = useQueryClient();
  const { message } = App.useApp();

  const canUseAssistant = canUsePersonalAssistant({
    permissions: user.permissions,
  });

  const [pref, setPref] = useState<WorkspaceDashboardPref>(
    () => initialPref ?? readLocalPref(user.id) ?? defaultWorkspaceDashboardPref,
  );
  const [busyTaskId, setBusyTaskId] = useState<string>();
  const [ratingId, setRatingId] = useState<string>();
  const [prefSaving, setPrefSaving] = useState(false);

  useEffect(() => {
    if (initialPref) {
      setPref({
        viewMode: initialPref.viewMode,
        hiddenCards: initialPref.hiddenCards ?? [],
        cardOrder: orderedAllDashboardCards(initialPref),
      });
      writeLocalPref(user.id, initialPref);
    } else {
      const local = readLocalPref(user.id);
      if (local) setPref(local);
    }
  }, [user.id, initialPref]);

  const dashboardQuery = useQuery({
    queryKey: ["workspace-dashboard", user.id],
    enabled: canUseAssistant && !hidden,
    queryFn: async () =>
      (await api("/my-workspace/dashboard")).data as WorkspaceDashboardPayload,
    staleTime: 8000,
    refetchInterval: (q) =>
      (q.state.data?.kpi.activeTasks ?? 0) > 0 ? 8000 : 30000,
  });

  const data = dashboardQuery.data;

  // 若服务端返回更新的偏好且本地无更早指定，保持一致
  const hasWorkspaceData = data?.hasWorkspaceData ?? false;
  const effectiveView = useMemo(
    () =>
      canUseAssistant
        ? resolveDashboardViewMode(pref, hasWorkspaceData)
        : "zen",
    [canUseAssistant, pref, hasWorkspaceData],
  );
  const isDashboardActive = !hidden && effectiveView === "dashboard";

  useEffect(() => {
    onActiveChange?.(isDashboardActive);
  }, [isDashboardActive, onActiveChange]);

  const persistPref = async (next: WorkspaceDashboardPref) => {
    const normalized: WorkspaceDashboardPref = {
      viewMode: next.viewMode,
      hiddenCards: [...new Set(next.hiddenCards)],
      cardOrder: orderedAllDashboardCards(next),
    };
    setPref(normalized);
    writeLocalPref(user.id, normalized);
    if (!canUseAssistant) return;
    setPrefSaving(true);
    try {
      await api("/my-workspace/dashboard/preferences", "POST", normalized);
      void queryClient.invalidateQueries({
        queryKey: ["personal-workspace", user.id],
      });
    } catch {
      // 保留当前本地偏好，避免打断用户操作
    } finally {
      setPrefSaving(false);
    }
  };

  const setViewMode = (mode: WorkspaceDashboardViewMode) => {
    void persistPref({ ...pref, viewMode: mode });
  };

  const toggleCardVisible = (id: WorkspaceDashboardCardId, visible: boolean) => {
    const hiddenSet = new Set(pref.hiddenCards);
    if (visible) hiddenSet.delete(id);
    else hiddenSet.add(id);
    void persistPref({ ...pref, hiddenCards: [...hiddenSet] });
  };

  const moveCardOrder = (id: WorkspaceDashboardCardId, offset: -1 | 1) => {
    const list = orderedAllDashboardCards(pref);
    const idx = list.indexOf(id);
    const target = idx + offset;
    if (idx < 0 || target < 0 || target >= list.length) return;
    [list[idx], list[target]] = [list[target], list[idx]];
    void persistPref({ ...pref, cardOrder: list });
  };

  const resetPref = () => {
    void persistPref({
      ...defaultWorkspaceDashboardPref,
      viewMode: "dashboard",
      cardOrder: [...defaultWorkspaceDashboardPref.cardOrder],
      hiddenCards: [],
    });
  };

  const openTaskTarget = (task: Pick<WorkspaceDashboardLiveTask, "id" | "origin" | "employeeId">) => {
    if (task.origin === "dispatch") {
      hub?.workbench?.openEmployee("group:" + task.id);
    } else {
      hub?.workbench?.openEmployee(task.employeeId || undefined);
    }
  };

  const handlePendingAction = (item: WorkspaceDashboardPendingItem) => {
    if (item.kind === "goal_review" || item.kind === "goal_blocked") {
      hub?.workbench?.openGoal?.(item.targetId);
      return;
    }
    if (item.kind === "task_input" && item.requestId) {
      hub?.workbench?.stageEmployeeInput?.({
        mode:
          item.origin === "direct" && item.employeeId
            ? "employee"
            : "group-reply",
        ...(item.employeeId ? { employeeId: item.employeeId } : {}),
        ...(item.employeeName ? { employeeName: item.employeeName } : {}),
        replyTo: {
          taskId: item.targetId,
          requestId: item.requestId,
          title: item.title,
        },
        focus: true,
      });
      return;
    }
    hub?.workbench?.openEmployee(
      item.origin === "dispatch"
        ? "group:" + item.targetId
        : item.employeeId || undefined,
    );
  };

  const handleTaskControl = async (
    taskId: string,
    action: "pause" | "resume",
  ) => {
    setBusyTaskId(taskId);
    try {
      await api(
        `/my-workspace/assistant/employees/tasks/${encodeURIComponent(taskId)}/control`,
        "POST",
        { action },
      );
      await dashboardQuery.refetch();
      message.success(action === "pause" ? "已请求暂停任务" : "已恢复任务执行");
    } catch (e) {
      message.error((e as Error).message);
    } finally {
      setBusyTaskId(undefined);
    }
  };

  const handleRate = async (
    item: WorkspaceDashboardDeliverable,
    rating: "accept" | "reject",
  ) => {
    setRatingId(item.artifactId);
    try {
      await api(
        `/my-workspace/assistant/employees/tasks/${encodeURIComponent(item.taskId)}/rating`,
        "POST",
        { rating },
      );
      await dashboardQuery.refetch();
      message.success(
        rating === "accept" ? "已采纳并允许复用" : "已退回并停用复用",
      );
    } catch (e) {
      message.error((e as Error).message);
    } finally {
      setRatingId(undefined);
    }
  };

  const handleOpenDeliverable = (item: WorkspaceDashboardDeliverable) => {
    if (item.file && hub?.previewArtifact) {
      hub.previewArtifact(item.file);
      return;
    }
    if (item.file) {
      window.open(
        `/api/v1/my-workspace/assistant/files/${encodeURIComponent(item.file.id)}/content`,
        "_blank",
        "noopener,noreferrer",
      );
      return;
    }
    hub?.workbench?.openEmployee(
      item.origin === "dispatch" ? "group:" + item.taskId : undefined,
    );
  };

  const handleReuseDeliverable = (item: WorkspaceDashboardDeliverable) => {
    if (!item.file) return;
    hub?.workbench?.stageEmployeeInput?.({
      mode: "auto",
      attachments: [item.file],
      focus: true,
    });
    message.success("已带入下方指令框");
  };

  const stagePrompt = (text: string) => {
    hub?.workbench?.stageEmployeeInput?.({
      mode: "auto",
      text,
      focus: true,
    });
  };

  const trendGeo = useMemo(
    () => buildTrendSparkGeometry(data?.dailyTrend ?? [], 248, 86),
    [data?.dailyTrend],
  );
  const compassGeo = useMemo(
    () => buildCompassSparkPath(data?.compass?.recent7d ?? [], 228, 48),
    [data?.compass?.recent7d],
  );

  // 未开通 AI 助理时沿用原有极简星环页
  if (!canUseAssistant) {
    return <WorkspaceWelcomeCards hidden={hidden} />;
  }

  // 极简星环模式：保留原漂浮卡并在右上角提供一键切回指挥舱入口
  if (effectiveView === "zen") {
    return (
      <>
        <WorkspaceWelcomeCards hidden={hidden} />
        {!hidden && (
          <div className="workspace-dashboard-zen-toggle" data-world-ui>
            <button
              type="button"
              className="workspace-dashboard-zen-btn"
              aria-label="进入指挥舱"
              onClick={() => setViewMode("dashboard")}
            >
              <DashboardOutlined />
              <span>指挥舱</span>
              {(data?.kpi.pendingCount ?? 0) > 0 && (
                <Tag
                  color="warning"
                  style={{ margin: 0, paddingInline: 5, lineHeight: "16px" }}
                >
                  {data?.kpi.pendingCount}
                </Tag>
              )}
            </button>
          </div>
        )}
      </>
    );
  }

  if (hidden) return null;

  const hiddenSet = new Set(pref.hiddenCards);
  const orderedIds = orderedAllDashboardCards(pref).filter(
    (id) => !hiddenSet.has(id) && (id !== "compass_pulse" || data?.compass !== null),
  );

  const localActivity = hub?.workbench?.agentActivity;
  const localEngines = hub?.workbench?.agentEngines ?? [];
  const sessions = localActivity?.sessions ?? [];
  const engineChips = Array.from(
    new Set([
      ...localEngines,
      ...sessions.flatMap((s) => (s.engine ? [s.engine] : [])),
    ]),
  );

  const prefPopoverContent = (
    <div className="wd-pref-panel">
      {orderedAllDashboardCards(pref).map((id, idx, arr) => {
        const disabledByPerm = id === "compass_pulse" && data?.compass === null;
        return (
          <div key={id} className="wd-pref-row">
            <span>
              {workspaceDashboardCardLabels[id]}
              {disabledByPerm ? "（无权限）" : ""}
            </span>
            <div className="wd-pref-order-btns">
              <Button
                size="small"
                type="text"
                icon={<ArrowUpOutlined />}
                aria-label={`上移${workspaceDashboardCardLabels[id]}`}
                disabled={idx === 0 || prefSaving}
                onClick={() => moveCardOrder(id, -1)}
              />
              <Button
                size="small"
                type="text"
                icon={<ArrowDownOutlined />}
                aria-label={`下移${workspaceDashboardCardLabels[id]}`}
                disabled={idx === arr.length - 1 || prefSaving}
                onClick={() => moveCardOrder(id, 1)}
              />
              <Switch
                size="small"
                checked={!hiddenSet.has(id) && !disabledByPerm}
                disabled={disabledByPerm || prefSaving}
                aria-label={`显示${workspaceDashboardCardLabels[id]}`}
                onChange={(checked) => toggleCardVisible(id, checked)}
              />
            </div>
          </div>
        );
      })}
      <div className="wd-section-divider" />
      <Button size="small" block onClick={resetPref} disabled={prefSaving}>
        恢复默认布局
      </Button>
    </div>
  );

  const renderCard = (cardId: WorkspaceDashboardCardId): ReactNode => {
    if (cardId === "action_center") {
      const pending = data?.pendingActions ?? [];
      const goals = data?.activeGoals ?? [];
      return (
        <section key={cardId} className="wd-card" aria-label="行动中心与目标">
          <div className="wd-card-head">
            <span className="wd-card-title">
              <ExclamationCircleOutlined /> 行动中心
              {pending.length > 0 && (
                <Tag color="warning" style={{ margin: 0, lineHeight: "16px" }}>
                  {pending.length}
                </Tag>
              )}
            </span>
            <button
              type="button"
              className="wd-card-link"
              onClick={() => hub?.workbench?.openGoal?.()}
            >
              目标工作台 <ArrowRightOutlined />
            </button>
          </div>

          {pending.length === 0 ? (
            <div className="wd-empty-green">
              <CheckCircleOutlined />
              <span>全部流程畅通，暂无待你拍板事项</span>
            </div>
          ) : (
            <div className="wd-list">
              {pending.slice(0, 4).map((item) => {
                const meta = pendingKindMeta[item.kind];
                return (
                  <div key={item.id} className="wd-pending-item">
                    <div className="wd-pending-body">
                      <div className="wd-pending-top">
                        <Tag
                          color={meta.color}
                          style={{ margin: 0, lineHeight: "16px", paddingInline: 5 }}
                        >
                          {meta.label}
                        </Tag>
                        <strong title={item.title}>{item.title}</strong>
                      </div>
                      <small title={item.detail}>{item.detail}</small>
                    </div>
                    <Button
                      size="small"
                      type="primary"
                      ghost
                      onClick={() => handlePendingAction(item)}
                    >
                      {item.kind === "task_input"
                        ? "去补充"
                        : item.kind === "goal_review"
                          ? "去确认"
                          : "查看"}
                    </Button>
                  </div>
                );
              })}
            </div>
          )}

          <div className="wd-section-divider" />
          <div className="wd-card-head">
            <span className="wd-card-title">长期目标心跳</span>
            <span className="wd-muted">{goals.length} 项进行中</span>
          </div>
          {goals.length === 0 ? (
            <p className="wd-muted" style={{ margin: 0 }}>
              暂无进行中的周期目标，可在顶部「目标」创建 30 天经营或周报计划。
            </p>
          ) : (
            <div className="wd-list">
              {goals.slice(0, 3).map((g) => {
                const pct = Math.min(
                  100,
                  Math.round((g.completed / Math.max(1, g.rounds)) * 100),
                );
                const remain = Math.max(0, g.budgetRmb - g.consumedRmb);
                return (
                  <div
                    key={g.id}
                    className="wd-goal-item"
                    role="button"
                    tabIndex={0}
                    onClick={() => hub?.workbench?.openGoal?.(g.id)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") hub?.workbench?.openGoal?.(g.id);
                    }}
                  >
                    <div className="wd-goal-top">
                      <strong title={g.title}>{g.title}</strong>
                      <Tag
                        color={
                          g.status === "REVIEW"
                            ? "gold"
                            : g.status === "BLOCKED"
                              ? "error"
                              : "processing"
                        }
                        style={{ margin: 0, lineHeight: "16px", paddingInline: 5 }}
                      >
                        {statusLabels[g.status] || g.status}
                      </Tag>
                    </div>
                    <Progress percent={pct} size="small" showInfo={false} />
                    <div className="wd-goal-meta">
                      <span>
                        第 {g.completed}/{g.rounds} 轮
                      </span>
                      <span>剩预算 ¥{remain.toFixed(1)}</span>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      );
    }

    if (cardId === "live_production") {
      const tasks = data?.liveTasks ?? [];
      return (
        <section key={cardId} className="wd-card" aria-label="实时并行生产">
          <div className="wd-card-head">
            <span className="wd-card-title">
              <ThunderboltOutlined />{" "}
              {(data?.kpi.activeTasks ?? 0) > 0 ? "实时并行生产" : "最近交付动态"}
            </span>
            <button
              type="button"
              className="wd-card-link"
              onClick={() => hub?.workbench?.openEmployee("board")}
            >
              任务看板 <ArrowRightOutlined />
            </button>
          </div>
          {tasks.length === 0 ? (
            <p className="wd-muted" style={{ margin: 0 }}>
              还没有正在运行或近期完成的任务，从下方快启栏或指令框发起第一单。
            </p>
          ) : (
            <div className="wd-list">
              {tasks.slice(0, 3).map((task) => {
                const live = liveStatuses.has(task.status);
                const pct = taskPercent(task);
                return (
                  <div key={task.id} className="wd-task-item">
                    <div className="wd-task-top">
                      <div className="wd-task-title-wrap">
                        <span
                          className={`wd-dot${live ? " is-busy" : task.status === "DONE" ? " is-online" : ""}`}
                        />
                        <strong title={task.goal}>
                          {task.groupName || task.goal}
                        </strong>
                      </div>
                      <div className="wd-task-tags">
                        {task.dispatchInfo && (
                          <Tag>{formatDispatchModeLabel(task.dispatchInfo.mode)}</Tag>
                        )}
                        <Tag
                          color={
                            task.status === "DONE"
                              ? "success"
                              : task.status === "NEEDS_USER"
                                ? "warning"
                                : live
                                  ? "processing"
                                  : undefined
                          }
                        >
                          {task.inputRequestId
                            ? "待补充"
                            : task.paused && live
                              ? "已暂停"
                              : statusLabels[task.status] || task.status}
                        </Tag>
                      </div>
                    </div>
                    <Progress
                      percent={pct}
                      size="small"
                      showInfo={false}
                      status={
                        task.status === "DONE"
                          ? "success"
                          : task.paused
                            ? "normal"
                            : live
                              ? "active"
                              : "normal"
                      }
                    />
                    <div className="wd-task-foot">
                      <span>
                        {task.stepCount > 0 ? `${task.completedSteps}/${task.stepCount} 步` : task.stage}
                        {task.dispatchInfo
                          ? live
                            ? ` · 并行 ${task.dispatchInfo.active}/${task.dispatchInfo.capacity}`
                            : task.dispatchInfo.peak > 0
                              ? ` · 峰值 ${task.dispatchInfo.peak}`
                              : ""
                          : ""}
                        {task.dispatchInfo && task.dispatchInfo.reused > 0
                          ? ` · 复用×${task.dispatchInfo.reused}`
                          : ""}
                        {task.tokenLedger &&
                        (task.tokenLedger.costRmb > 0 ||
                          task.tokenLedger.totalTokens > 0)
                          ? ` · ${task.tokenLedger.exactCostCalls === 0 ? "估 " : ""}¥${task.tokenLedger.costRmb.toFixed(2)}`
                          : ""}
                        {` · ${formatRelativeTimeShort(task.updatedAt)}`}
                      </span>
                      <div className="wd-task-actions">
                        {live && (
                          <Button
                            size="small"
                            type="text"
                            loading={busyTaskId === task.id}
                            aria-label={task.paused ? "继续任务" : "暂停任务"}
                            icon={
                              task.paused ? (
                                <PlayCircleOutlined />
                              ) : (
                                <PauseCircleOutlined />
                              )
                            }
                            onClick={() =>
                              void handleTaskControl(
                                task.id,
                                task.paused ? "resume" : "pause",
                              )
                            }
                          />
                        )}
                        <Button
                          size="small"
                          type="text"
                          onClick={() => openTaskTarget(task)}
                        >
                          打开
                        </Button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      );
    }

    if (cardId === "deliverables") {
      const items = data?.recentDeliverables ?? [];
      return (
        <section key={cardId} className="wd-card" aria-label="最近已验收成果">
          <div className="wd-card-head">
            <span className="wd-card-title">
              <FolderOpenOutlined /> 最近已验收成果
            </span>
            <button
              type="button"
              className="wd-card-link"
              onClick={() => hub?.workbench?.openEmployee("board")}
            >
              全部产物 <ArrowRightOutlined />
            </button>
          </div>
          {items.length === 0 ? (
            <p className="wd-muted" style={{ margin: 0 }}>
              暂无通过验收的成品，任务完成后图片与报告将自动汇总到这里。
            </p>
          ) : (
            <div className="wd-deliverable-grid">
              {items.slice(0, 4).map((item) => (
                <article key={item.artifactId} className="wd-deliv-card">
                  <DeliverableThumb
                    item={item}
                    onOpen={() => handleOpenDeliverable(item)}
                  />
                  <div className="wd-deliv-title" title={item.title}>
                    {item.title}
                  </div>
                  <div className="wd-deliv-actions">
                    <span className="wd-muted" style={{ fontSize: 10 }}>
                      {formatRelativeTimeShort(item.createdAt)}
                    </span>
                    <div className="wd-deliv-btns">
                      {item.canRate && (
                        <>
                          <Tooltip title="采纳交付（允许后续复用）">
                            <Button
                              size="small"
                              type={item.rating === "accept" ? "primary" : "text"}
                              loading={ratingId === item.artifactId}
                              icon={<LikeOutlined />}
                              aria-label="采纳交付"
                              onClick={() => void handleRate(item, "accept")}
                            />
                          </Tooltip>
                          <Tooltip title="退回（停用后续复用）">
                            <Button
                              size="small"
                              danger={item.rating === "reject"}
                              type={item.rating === "reject" ? "primary" : "text"}
                              loading={ratingId === item.artifactId}
                              icon={<DislikeOutlined />}
                              aria-label="停用复用"
                              onClick={() => void handleRate(item, "reject")}
                            />
                          </Tooltip>
                        </>
                      )}
                      {item.file && (
                        <Tooltip title="带入底部指令框继续创作">
                          <Button
                            size="small"
                            type="text"
                            icon={<SwapOutlined />}
                            aria-label="带入新任务"
                            onClick={() => handleReuseDeliverable(item)}
                          />
                        </Tooltip>
                      )}
                    </div>
                  </div>
                </article>
              ))}
            </div>
          )}
        </section>
      );
    }

    if (cardId === "compass_pulse") {
      const compass = data?.compass;
      if (!compass) return null;
      return (
        <section key={cardId} className="wd-card" aria-label="经营罗盘对比">
          <div className="wd-card-head">
            <span className="wd-card-title">
              <BarChartOutlined /> 经营罗盘 · 昨日
            </span>
            <button
              type="button"
              className="wd-card-link"
              onClick={() => navigate("/analytics/compass")}
            >
              详情 <ArrowRightOutlined />
            </button>
          </div>
          {!compass.available || !compass.yesterday ? (
            <p className="wd-muted" style={{ margin: 0 }}>
              昨日款号报表尚未更新，前往经营分析导入后可自动对比涨跌。
            </p>
          ) : (
            <>
              <div className="wd-compass-stats">
                <strong>{formatCompactRmb(compass.yesterday.salesAmount)}</strong>
                <Tag
                  color={
                    (compass.salesDeltaPct ?? 0) > 0
                      ? "success"
                      : (compass.salesDeltaPct ?? 0) < 0
                        ? "error"
                        : "default"
                  }
                  style={{ margin: 0 }}
                >
                  较前日 {formatDeltaPercent(compass.salesDeltaPct)}
                </Tag>
              </div>
              <div className="wd-compass-sub">
                <span>净额 {formatCompactRmb(compass.yesterday.netSalesAmount)}</span>
                <span>销 {compass.yesterday.salesQty ?? "—"}</span>
                <span>退 {compass.yesterday.returnsQty ?? "—"}</span>
              </div>
              {compassGeo.hasData && (
                <svg
                  className="wd-spark-svg"
                  viewBox="0 0 228 48"
                  aria-label="近 7 日销售额趋势"
                >
                  <path
                    d={compassGeo.areaPath}
                    fill="rgba(107, 212, 236, 0.14)"
                  />
                  <path
                    d={compassGeo.linePath}
                    fill="none"
                    stroke="#6bd4ec"
                    strokeWidth="1.8"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                  <circle
                    cx={compassGeo.lastX}
                    cy={compassGeo.lastY}
                    r="2.8"
                    fill="#6bd4ec"
                  />
                </svg>
              )}
            </>
          )}
          {compass.notices.slice(0, 1).map((n) => (
            <div key={n.key} className="wd-notice-line" title={`${n.name}：${n.message}`}>
              <ExclamationCircleOutlined />
              <span>
                {n.name} · {n.message}
              </span>
            </div>
          ))}
        </section>
      );
    }

    if (cardId === "actuary_roi") {
      const a = data?.actuary7d;
      return (
        <section key={cardId} className="wd-card" aria-label="7日算力 ROI">
          <div className="wd-card-head">
            <span className="wd-card-title">
              <SlidersOutlined /> 近 7 日算力 ROI
            </span>
            <button
              type="button"
              className="wd-card-link"
              onClick={() => hub?.workbench?.openEmployee("board")}
            >
              看板 <ArrowRightOutlined />
            </button>
          </div>
          <div className="wd-metric-pair">
            <div className="wd-metric-box">
              <span>{a && a.exactCostCalls === 0 ? "估算费用" : "累计费用"}</span>
              <strong>¥{(a?.costRmb ?? 0).toFixed(2)}</strong>
              <small>缓存命中 {a?.cacheHitRate ?? 0}%</small>
            </div>
            <div className="wd-metric-box is-save">
              <span>精算/复用已省</span>
              <strong>≈¥{(a?.estimatedSavedRmb ?? 0).toFixed(2)}</strong>
              <small>
                静默 {a?.localSilentJobs ?? 0} · 复用 {a?.reusedCount ?? 0}
              </small>
            </div>
          </div>
          <div className="wd-spark-wrap">
            <div className="wd-spark-legend">
              <span>柱：合格交付</span>
              <span>线：单次均价</span>
            </div>
            <svg
              className="wd-spark-svg"
              viewBox="0 0 248 86"
              aria-label="近 7 日合格交付数与单次交付平均成本趋势"
            >
              {trendGeo.bars.map((bar) => (
                <g key={bar.date}>
                  <title>{`${bar.label}｜合格交付 ${bar.deliveries} · 费用 ¥${bar.costRmb.toFixed(3)}${bar.avgCost !== null ? ` · 均价 ¥${bar.avgCost.toFixed(3)}` : ""}`}</title>
                  <rect
                    className="wd-spark-bar"
                    x={bar.x}
                    y={bar.height > 0 ? bar.y : 66}
                    width={bar.width}
                    height={bar.height > 0 ? bar.height : 2}
                    rx={3}
                  />
                  <text
                    className="wd-spark-axis"
                    x={bar.dotX}
                    y={82}
                    textAnchor="middle"
                  >
                    {bar.label.slice(3)}
                  </text>
                </g>
              ))}
              {trendGeo.hasCostLine && (
                <path
                  d={trendGeo.linePath}
                  fill="none"
                  stroke="#e5b869"
                  strokeWidth="1.6"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              )}
              {trendGeo.bars.map(
                (bar) =>
                  bar.dotY !== null && (
                    <circle
                      key={`dot-${bar.date}`}
                      cx={bar.dotX}
                      cy={bar.dotY}
                      r="2.4"
                      fill="#e5b869"
                    />
                  ),
              )}
            </svg>
          </div>
        </section>
      );
    }

    // team_roster
    const roster = data?.employees ?? [];
    return (
      <section key={cardId} className="wd-card" aria-label="AI 员工席位">
        <div className="wd-card-head">
          <span className="wd-card-title">
            <TeamOutlined /> AI 员工 ({data?.kpi.totalEmployees ?? roster.length})
          </span>
          <button
            type="button"
            className="wd-card-link"
            onClick={() => hub?.workbench?.openEmployee("directory")}
          >
            全员 <ArrowRightOutlined />
          </button>
        </div>
        <div className="wd-roster-summary">
          <span>忙 {data?.kpi.busyEmployees ?? 0}</span>
          <span>排 {data?.kpi.queuedEmployees ?? 0}</span>
          <span>闲 {data?.kpi.idleEmployees ?? 0}</span>
        </div>
        {roster.length === 0 ? (
          <p className="wd-muted" style={{ margin: 0 }}>
            暂无在职员工，可在「AI 员工」新建岗位。
          </p>
        ) : (
          <div className="wd-roster-grid">
            {roster.slice(0, 18).map((emp) => {
              const dotClass =
                emp.activeTasks > 0
                  ? "is-busy"
                  : emp.queuedTasks > 0
                    ? "is-queued"
                    : emp.accepting
                      ? "is-online"
                      : "";
              return (
                <Tooltip
                  key={emp.id}
                  title={`${emp.name} · Gen-${emp.generation} · 一次通过率 ${emp.firstPassRate}%（点击直接 @ 派单）`}
                >
                  <button
                    type="button"
                    className="wd-emp-chip"
                    onClick={() =>
                      hub?.workbench?.stageEmployeeInput?.({
                        mode: "employee",
                        employeeId: emp.id,
                        employeeName: emp.name,
                        focus: true,
                      })
                    }
                  >
                    <i className={`wd-dot ${dotClass}`} />
                    <span>{emp.name}</span>
                    {emp.generation > 1 && (
                      <small className="wd-emp-gen">G{emp.generation}</small>
                    )}
                  </button>
                </Tooltip>
              );
            })}
          </div>
        )}
      </section>
    );
  };

  const colGroups: Record<"left" | "mid" | "right", WorkspaceDashboardCardId[]> = {
    left: orderedIds.filter((id) => id === "action_center"),
    mid: orderedIds.filter(
      (id) => id === "live_production" || id === "deliverables",
    ),
    right: orderedIds.filter(
      (id) =>
        id === "compass_pulse" || id === "actuary_roi" || id === "team_roster",
    ),
  };

  const displayName = user.displayName || user.username || "主人";

  return (
    <div
      className="workspace-dashboard-stage"
      aria-label="智能工作台可视化指挥舱"
    >
      {/* 顶部问候与系统脉搏条 */}
      <header className="wd-pulse-bar" data-world-ui>
        <div className="wd-pulse-left">
          <h2 className="wd-greeting">
            {buildGreetingByHour()}，{displayName}
          </h2>
          <div className="wd-pulse-kpis">
            <span>
              今日完成 <strong>{data?.kpi.todayDoneRuns ?? 0}</strong>
            </span>
            <span className={(data?.kpi.activeTasks ?? 0) > 0 ? "is-live" : undefined}>
              推进中 <strong>{data?.kpi.activeTasks ?? 0}</strong>
              {(data?.kpi.parallelSteps ?? 0) > 0
                ? `（${data?.kpi.parallelSteps} 路并行）`
                : ""}
            </span>
            <span className={(data?.kpi.pendingCount ?? 0) > 0 ? "is-warn" : undefined}>
              待拍板 <strong>{data?.kpi.pendingCount ?? 0}</strong>
            </span>
            {(data?.kpi.reusedToday ?? 0) > 0 && (
              <span>
                今日复用 <strong>{data?.kpi.reusedToday}</strong>
              </span>
            )}
          </div>
        </div>

        <div className="wd-pulse-right">
          <div className="wd-channel-pills">
            <span className="wd-channel-pill">
              <i
                className={`wd-dot${hub?.workbench?.desktopOnline ? " is-online" : ""}`}
              />
              桌面助手 {hub?.workbench?.desktopOnline ? "在线" : "离线"}
            </span>
            {localActivity && engineChips.length > 0 ? (
              engineChips.map((engine) => {
                const used = sessions.filter((s) => s.engine === engine).length;
                const cap = localActivity.parallel ? 2 : 1;
                return (
                  <span key={engine} className="wd-channel-pill">
                    <i className={`wd-dot${used > 0 ? " is-busy" : " is-online"}`} />
                    {engineNames[engine] || engine} {used}/{cap}
                  </span>
                );
              })
            ) : data?.slots ? (
              <span className="wd-channel-pill">
                <i className="wd-dot is-online" />
                订阅槽位 {data.slots.busy}/{data.slots.total}
              </span>
            ) : null}
          </div>

          <Button
            size="small"
            type="text"
            icon={<ReloadOutlined />}
            aria-label="刷新指挥舱"
            loading={dashboardQuery.isFetching}
            onClick={() => void dashboardQuery.refetch()}
          />
          <Popover
            trigger="click"
            placement="bottomRight"
            title="自定义指挥舱卡片"
            content={prefPopoverContent}
          >
            <Button
              size="small"
              type="text"
              icon={<SettingOutlined />}
              aria-label="自定义指挥舱卡片"
            />
          </Popover>
          <Segmented
            size="small"
            aria-label="切换首页视图"
            value="dashboard"
            onChange={(val) => setViewMode(val as WorkspaceDashboardViewMode)}
            options={[
              {
                value: "dashboard",
                label: "指挥舱",
                icon: <DashboardOutlined />,
              },
              { value: "zen", label: "极简", icon: <AppstoreOutlined /> },
            ]}
          />
        </div>
      </header>

      {dashboardQuery.error && (
        <div style={{ pointerEvents: "auto" }} data-world-ui>
          <Alert
            type="error"
            showIcon
            title={dashboardQuery.error.message}
            action={
              <Button size="small" onClick={() => void dashboardQuery.refetch()}>
                重试
              </Button>
            }
          />
        </div>
      )}

      {/* 核心 3 栏 Bento 主视区 */}
      <div className="wd-bento-scroll" data-world-ui>
        {dashboardQuery.isLoading && !data ? (
          <div style={{ display: "grid", placeItems: "center", height: 180 }}>
            <Spin />
          </div>
        ) : (
          <div className="wd-bento-grid">
            {colGroups.left.length > 0 && (
              <div className="wd-col-left">
                {colGroups.left.map((id) => renderCard(id))}
              </div>
            )}
            {colGroups.mid.length > 0 && (
              <div className="wd-col-mid">
                {colGroups.mid.map((id) => renderCard(id))}
              </div>
            )}
            {colGroups.right.length > 0 && (
              <div className="wd-col-right">
                {colGroups.right.map((id) => renderCard(id))}
              </div>
            )}
          </div>
        )}
      </div>

      {/* 高频产线快启栏 */}
      <div className="wd-quick-bar" data-world-ui aria-label="高频产线快启">
        <button
          type="button"
          className="wd-quick-pill"
          onClick={() => stagePrompt(employeeSampleRetouchGoal)}
        >
          <CameraOutlined /> 逐张精修 · 先验首图
        </button>
        <button
          type="button"
          className="wd-quick-pill"
          onClick={() => stagePrompt(employeeInspectionGoal)}
        >
          <SearchOutlined /> 素材体检
        </button>
        <button
          type="button"
          className="wd-quick-pill"
          onClick={() => stagePrompt(employeeReuseRetouchGoal)}
        >
          <SwapOutlined /> 优先复用成品
        </button>
        <button
          type="button"
          className="wd-quick-pill"
          onClick={() => stagePrompt(`${employeeBatchPrefix}\n`)}
        >
          <UnorderedListOutlined /> 逐项并行执行
        </button>
        <button
          type="button"
          className="wd-quick-pill"
          onClick={() =>
            stagePrompt(
              "请汇总最近7天经营罗盘销售、净额与退货变化，识别波动原因并给出下周可执行行动建议。",
            )
          }
        >
          <BarChartOutlined /> 经营复盘
        </button>
        <button
          type="button"
          className="wd-quick-pill"
          onClick={() => hub?.workbench?.openEmployee("board")}
        >
          <DashboardOutlined /> 任务看板
        </button>
      </div>
    </div>
  );
}
