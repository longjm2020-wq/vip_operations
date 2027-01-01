import { useContext, useMemo, useState } from "react";
import { App, Button, Popover, Progress, Tag } from "antd";
import {
  ArrowRightOutlined,
  BarChartOutlined,
  CameraOutlined,
  CompassOutlined,
  DashboardOutlined,
  PauseCircleOutlined,
  PlayCircleOutlined,
  RollbackOutlined,
  SearchOutlined,
  SwapOutlined,
  UnorderedListOutlined,
} from "@ant-design/icons";
import { useQuery } from "@tanstack/react-query";
import { api } from "./api";
import { useUser } from "./shared";
import { AssistantHubContext } from "./assistant-hub-context";
import { WorkspaceWelcomeCards } from "./workspace-welcome-cards";
import {
  buildWorkspaceHeroHeadline,
  formatRelativeTimeShort,
  selectFreshPendingActions,
  stripTaskSpecSuffix,
} from "./workspace-dashboard-model";
import { formatDispatchModeLabel } from "./assistant-employee-board-model";
import { canUsePersonalAssistant } from "../../../packages/contracts/src/personal-assistant";
import {
  employeeBatchPrefix,
  employeeInspectionGoal,
  employeeReuseRetouchGoal,
  employeeSampleRetouchGoal,
} from "../../../packages/contracts/src/assistant-employees";
import type {
  WorkspaceDashboardLiveTask,
  WorkspaceDashboardPayload,
  WorkspaceDashboardPendingItem,
} from "../../../packages/contracts/src/workspace-dashboard";
import "./workspace-dashboard.css";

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
  { label: string; color: string; cta: string }
> = {
  task_input: { label: "待补充", color: "warning", cta: "去补充" },
  task_attention: { label: "待核对", color: "orange", cta: "查看" },
  goal_review: { label: "待确认", color: "gold", cta: "去确认" },
  goal_blocked: { label: "已阻塞", color: "error", cta: "查看" },
};

const engineNames: Record<string, string> = {
  antigravity: "Antigravity",
  codex: "Codex",
};

const liveStatuses = new Set(["QUEUED", "PLANNING", "RUNNING", "REVIEWING"]);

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

/** 极简星环首页：顶部轻量通道/运行/近期待办胶囊 + 居中问候语 + 底部高频快启按钮。 */
export function WorkspaceDashboard({ hidden = false }: { hidden?: boolean }) {
  const user = useUser();
  const hub = useContext(AssistantHubContext);
  const { message } = App.useApp();

  const canUseAssistant = canUsePersonalAssistant({
    permissions: user.permissions,
  });

  // 默认直接呈现纯净极简态，不读取历史 zen 偏好；可一键切换探索能力浮卡。
  const [showShowcase, setShowShowcase] = useState(false);
  const [busyTaskId, setBusyTaskId] = useState<string>();

  const dashboardQuery = useQuery({
    queryKey: ["workspace-dashboard", user.id],
    enabled: canUseAssistant && !hidden && !showShowcase,
    queryFn: async () =>
      (await api("/my-workspace/dashboard")).data as WorkspaceDashboardPayload,
    staleTime: 10000,
    refetchInterval: (q) =>
      (q.state.data?.kpi.activeTasks ?? 0) > 0 ? 8000 : 45000,
  });

  const data = dashboardQuery.data;

  const runningTasks = useMemo(
    () => (data?.liveTasks ?? []).filter((t) => liveStatuses.has(t.status)),
    [data?.liveTasks],
  );
  const freshPending = useMemo(
    () => selectFreshPendingActions(data?.pendingActions ?? []),
    [data?.pendingActions],
  );
  const todayDoneRuns = data?.kpi.todayDoneRuns ?? 0;

  const openTaskTarget = (
    task: Pick<WorkspaceDashboardLiveTask, "id" | "origin" | "employeeId">,
  ) => {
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

  const stagePrompt = (text: string) => {
    hub?.workbench?.stageEmployeeInput?.({
      mode: "auto",
      text,
      focus: true,
    });
  };

  // 未开通 AI 助理权限时沿用原有能力引导星场
  if (!canUseAssistant) {
    return <WorkspaceWelcomeCards hidden={hidden} />;
  }

  // 用户手动开启「功能探索」时展示原 6 张漂浮能力引导卡
  if (showShowcase) {
    return (
      <>
        <WorkspaceWelcomeCards hidden={hidden} />
        {!hidden && (
          <div className="wd-showcase-toggle" data-world-ui>
            <button
              type="button"
              className="wd-pill"
              aria-label="返回工作台"
              onClick={() => setShowShowcase(false)}
            >
              <RollbackOutlined />
              <span>返回工作台</span>
            </button>
          </div>
        )}
      </>
    );
  }

  if (hidden) return null;

  const localActivity = hub?.workbench?.agentActivity;
  const localEngines = hub?.workbench?.agentEngines ?? [];
  const sessions = localActivity?.sessions ?? [];
  const engineChips = Array.from(
    new Set([
      ...localEngines,
      ...sessions.flatMap((s) => (s.engine ? [s.engine] : [])),
    ]),
  );

  const displayName = user.displayName || user.username || "主人";
  const parallelSteps = data?.kpi.parallelSteps ?? 0;

  const runningPopoverContent = (
    <div className="wd-pop-list">
      {runningTasks.slice(0, 6).map((task) => {
        const cleanTitle = stripTaskSpecSuffix(task.groupName || task.goal);
        const pct = taskPercent(task);
        return (
          <div key={task.id} className="wd-pop-item">
            <div className="wd-pop-item-head">
              <strong title={cleanTitle}>{cleanTitle}</strong>
              <div className="wd-pop-tags">
                {task.dispatchInfo && (
                  <Tag>{formatDispatchModeLabel(task.dispatchInfo.mode)}</Tag>
                )}
                <Tag color="processing">
                  {task.paused ? "已暂停" : statusLabels[task.status] || task.status}
                </Tag>
              </div>
            </div>
            <Progress
              percent={pct}
              size="small"
              showInfo={false}
              status={task.paused ? "normal" : "active"}
            />
            <div className="wd-pop-item-foot">
              <span>
                {task.stepCount > 0
                  ? `${task.completedSteps}/${task.stepCount} 步`
                  : task.stage}
                {task.dispatchInfo && task.dispatchInfo.active > 0
                  ? ` · 并行 ${task.dispatchInfo.active}/${task.dispatchInfo.capacity}`
                  : ""}
                {` · ${formatRelativeTimeShort(task.updatedAt)}`}
              </span>
              <div className="wd-pop-actions">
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
      <div className="wd-pop-foot">
        <button
          type="button"
          className="wd-pop-link"
          onClick={() => hub?.workbench?.openEmployee("board")}
        >
          任务看板 <ArrowRightOutlined />
        </button>
      </div>
    </div>
  );

  const pendingPopoverContent = (
    <div className="wd-pop-list">
      {freshPending.slice(0, 6).map((item) => {
        const meta = pendingKindMeta[item.kind];
        const cleanTitle = stripTaskSpecSuffix(item.title);
        return (
          <div key={item.id} className="wd-pop-item is-pending">
            <div className="wd-pop-item-head">
              <div className="wd-pop-pending-title">
                <Tag color={meta.color}>{meta.label}</Tag>
                <strong title={cleanTitle}>{cleanTitle}</strong>
              </div>
              <Button
                size="small"
                type="primary"
                ghost
                onClick={() => handlePendingAction(item)}
              >
                {meta.cta}
              </Button>
            </div>
            <div className="wd-pop-item-foot">
              <span title={item.detail}>{item.detail}</span>
              <span>{formatRelativeTimeShort(item.updatedAt)}</span>
            </div>
          </div>
        );
      })}
    </div>
  );

  return (
    <div
      className="workspace-dashboard-stage"
      aria-label="智能工作台极简概览"
    >
      {/* 顶部左右两端轻量悬浮胶囊栏（中间留白给实时语音字幕） */}
      <header className="wd-top-bar">
        <div className="wd-top-left" data-world-ui>
          {runningTasks.length > 0 && (
            <Popover
              trigger="click"
              placement="bottomLeft"
              title="正在后台推进的任务"
              content={runningPopoverContent}
            >
              <button type="button" className="wd-pill wd-pill-live">
                <i className="wd-dot is-busy is-pulse" />
                <span>
                  {runningTasks.length} 项运行中
                  {parallelSteps > 0 ? ` · ${parallelSteps} 路并行` : ""}
                </span>
              </button>
            </Popover>
          )}
          {freshPending.length > 0 && (
            <Popover
              trigger="click"
              placement="bottomLeft"
              title="近期待你处理"
              content={pendingPopoverContent}
            >
              <button type="button" className="wd-pill wd-pill-pending">
                <i className="wd-dot is-pending" />
                <span>{freshPending.length} 项待处理</span>
              </button>
            </Popover>
          )}
          {todayDoneRuns > 0 && (
            <button
              type="button"
              className="wd-pill wd-pill-muted"
              onClick={() => hub?.workbench?.openEmployee("board")}
            >
              <span>今日完成 {todayDoneRuns}</span>
            </button>
          )}
        </div>

        <div className="wd-top-right" data-world-ui>
          <div className="wd-status-cluster" aria-label="本机通道与订阅状态">
            <span className="wd-status-seg">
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
                  <span key={engine} className="wd-status-seg">
                    <i
                      className={`wd-dot${used > 0 ? " is-busy" : " is-online"}`}
                    />
                    {engineNames[engine] || engine} {used}/{cap}
                  </span>
                );
              })
            ) : data?.slots ? (
              <span className="wd-status-seg">
                <i className="wd-dot is-online" />
                订阅槽位 {data.slots.busy}/{data.slots.total}
              </span>
            ) : null}
          </div>

          <button
            type="button"
            className="wd-pill"
            aria-label="展开站点 AI 功能浮卡"
            onClick={() => setShowShowcase(true)}
          >
            <CompassOutlined />
            <span>功能探索</span>
          </button>
        </div>
      </header>

      {/* 中上方纯净居中问候语，大面积留白让星环 100% 通透呼吸 */}
      <div className="wd-center-hero">
        <h2 className="wd-hero-title">
          {buildWorkspaceHeroHeadline(displayName, runningTasks.length)}
        </h2>
      </div>

      {/* 底部高频产线快启栏 */}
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
