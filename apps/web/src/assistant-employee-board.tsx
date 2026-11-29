import { useEffect, useMemo, useState, type ReactNode } from "react";
import {
  Alert,
  Button,
  Empty,
  Input,
  Modal,
  Progress,
  Segmented,
  Spin,
  Tag,
} from "antd";
import {
  AuditOutlined,
  CameraOutlined,
  EditOutlined,
  ExpandOutlined,
  FullscreenExitOutlined,
  PauseCircleOutlined,
  PlayCircleOutlined,
  PlusOutlined,
  ReloadOutlined,
  SearchOutlined,
  StopOutlined,
  UserOutlined,
  VideoCameraOutlined,
} from "@ant-design/icons";
import { useQuery } from "@tanstack/react-query";
import { api } from "./api";
import { useUser } from "./shared";
import { AgentFileLink } from "./assistant-agent-panel";
import { ArtifactCard, teamActive } from "./assistant-team-panel";
import {
  filterEmployeeBoardTasks,
  groupTasksByBoardColumn,
  summarizeEmployeeBoard,
  taskProgressPercent,
  type EmployeeBoardFilters,
} from "./assistant-employee-board-model";
import type { AgentFile } from "../../../packages/contracts/src/assistant-agent";
import type {
  Employee,
  EmployeeProfile,
  EmployeeTask,
} from "../../../packages/contracts/src/assistant-employees";
import "./assistant-employee-board.css";

const root = "/my-workspace/assistant/employees";

const statusLabels: Record<string, string> = {
  QUEUED: "排队中",
  PLANNING: "规划中",
  RUNNING: "执行中",
  REVIEWING: "验收中",
  DONE: "已完成",
  NEEDS_USER: "待处理",
  FAILED: "失败",
  CANCELED: "已停止",
  PENDING: "待执行",
  REWORK: "返工中",
};

const kindIcons: Record<EmployeeProfile["kind"], ReactNode> = {
  image: <CameraOutlined />,
  video: <VideoCameraOutlined />,
  review: <AuditOutlined />,
  writing: <EditOutlined />,
  research: <SearchOutlined />,
  custom: <UserOutlined />,
};

function taskTagColor(task: EmployeeTask) {
  if (task.inputRequestId || task.status === "NEEDS_USER") return "warning";
  if (task.status === "DONE") return "success";
  if (task.status === "FAILED" || task.status === "CANCELED") return "error";
  return "processing";
}

function taskStatusText(task: EmployeeTask) {
  if (task.inputRequestId) return "待补充资料";
  if (task.paused && teamActive(task.status)) {
    return task.status === "QUEUED" ? "已暂停" : "本步后暂停";
  }
  return statusLabels[task.status] || task.status;
}

function relativeTime(iso: string) {
  const diffSec = Math.max(
    0,
    Math.floor((Date.now() - new Date(iso).getTime()) / 1000),
  );
  if (diffSec < 60) return "刚刚";
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)} 分钟前`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)} 小时前`;
  return new Date(iso).toLocaleDateString("zh-CN");
}

export function AssistantEmployeeBoard({
  employees,
  tasks,
  loading,
  error,
  refresh,
  control,
  reuse,
  onOpenTask,
  onDispatchNew,
}: {
  employees: Employee[];
  tasks: EmployeeTask[];
  loading: boolean;
  error?: Error | null;
  refresh: () => Promise<void>;
  control: (id: string, action: "pause" | "resume" | "stop") => Promise<void>;
  reuse: (files: AgentFile[]) => void;
  onOpenTask: (task: EmployeeTask, supplement?: boolean) => void;
  onDispatchNew: () => void;
}) {
  const user = useUser();
  const [fullscreen, setFullscreen] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [busyId, setBusyId] = useState<string>();
  const [detailTaskId, setDetailTaskId] = useState<string>();
  const [filters, setFilters] = useState<EmployeeBoardFilters>({
    search: "",
    origin: "all",
    employeeId: undefined,
    statusBucket: "all",
  });

  useEffect(() => {
    if (!fullscreen) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        setFullscreen(false);
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [fullscreen]);

  const activeEmployees = useMemo(
    () => employees.filter((e) => !e.archived),
    [employees],
  );
  const summary = useMemo(() => summarizeEmployeeBoard(tasks), [tasks]);
  const filtered = useMemo(
    () => filterEmployeeBoardTasks(tasks, filters),
    [tasks, filters],
  );
  const columns = useMemo(
    () => groupTasksByBoardColumn(filtered),
    [filtered],
  );

  const detailSummary = tasks.find((t) => t.id === detailTaskId);
  const detailQuery = useQuery({
    queryKey: ["employee-tasks", user.id, "detail", detailTaskId],
    enabled: !!detailTaskId,
    queryFn: async () =>
      (await api(`${root}/tasks/${encodeURIComponent(detailTaskId!)}`))
        .data as EmployeeTask,
    refetchInterval:
      detailSummary && teamActive(detailSummary.status) ? 5000 : false,
  });
  const detailTask = detailQuery.data ?? detailSummary;

  const handleControl = async (
    taskId: string,
    action: "pause" | "resume" | "stop",
  ) => {
    setBusyId(taskId);
    try {
      await control(taskId, action);
    } finally {
      setBusyId(undefined);
    }
  };

  const toggleBucket = (
    bucket: NonNullable<EmployeeBoardFilters["statusBucket"]>,
  ) => {
    setFilters((prev) => ({
      ...prev,
      statusBucket: prev.statusBucket === bucket ? "all" : bucket,
    }));
  };

  const kpiItems: {
    key: NonNullable<EmployeeBoardFilters["statusBucket"]>;
    label: string;
    value: number;
    tone: string;
  }[] = [
    { key: "active", label: "执行与验收", value: summary.running, tone: "blue" },
    { key: "queued", label: "排队待办", value: summary.queued, tone: "slate" },
    { key: "needs_user", label: "待我补充", value: summary.needsUser, tone: "amber" },
    { key: "done", label: "已完成", value: summary.done, tone: "green" },
    { key: "failed", label: "异常/已停止", value: summary.failed, tone: "red" },
  ];

  return (
    <div
      className={`employee-board${fullscreen ? " employee-board--fullscreen" : ""}`}
      aria-label="AI 员工任务可视化看板"
    >
      <div className="employee-board-toolbar">
        <div className="employee-board-toolbar-row">
          <div className="employee-board-title">
            <strong>AI 员工与小序派单看板</strong>
            <small>共 {summary.total} 项任务</small>
          </div>
          <div className="employee-board-actions">
            <Button
              size="small"
              icon={<PlusOutlined />}
              type="primary"
              onClick={onDispatchNew}
            >
              新建派单
            </Button>
            <Button
              size="small"
              icon={<ReloadOutlined />}
              loading={refreshing}
              aria-label="刷新任务看板"
              onClick={async () => {
                setRefreshing(true);
                try {
                  await refresh();
                } finally {
                  setRefreshing(false);
                }
              }}
            />
            <Button
              size="small"
              icon={fullscreen ? <FullscreenExitOutlined /> : <ExpandOutlined />}
              aria-label={fullscreen ? "退出全屏看板" : "全屏展开看板"}
              title={fullscreen ? "退出全屏 (Esc)" : "全屏展开看板"}
              onClick={() => setFullscreen((prev) => !prev)}
            />
          </div>
        </div>

        <div className="employee-board-filters">
          <Input
            size="small"
            allowClear
            prefix={<SearchOutlined />}
            placeholder="搜索任务目标、阶段或员工…"
            value={filters.search}
            onChange={(event) =>
              setFilters((prev) => ({ ...prev, search: event.target.value }))
            }
          />
          <Segmented
            size="small"
            value={filters.origin}
            onChange={(value) =>
              setFilters((prev) => ({
                ...prev,
                origin: value as EmployeeBoardFilters["origin"],
              }))
            }
            options={[
              { label: "全部", value: "all" },
              { label: "小序派单", value: "dispatch" },
              { label: "直接交办", value: "direct" },
            ]}
          />
        </div>
      </div>

      <div className="employee-board-kpis" role="group" aria-label="任务状态统计">
        {kpiItems.map((item) => {
          const active = filters.statusBucket === item.key;
          return (
            <button
              key={item.key}
              type="button"
              className={`employee-board-kpi tone-${item.tone}${active ? " is-active" : ""}`}
              aria-pressed={active}
              onClick={() => toggleBucket(item.key)}
            >
              <span>{item.label}</span>
              <strong>{item.value}</strong>
            </button>
          );
        })}
      </div>

      {activeEmployees.length > 0 && (
        <div className="employee-board-staff" aria-label="员工实时负载筛选">
          <button
            type="button"
            className={`employee-board-staff-chip${!filters.employeeId ? " is-active" : ""}`}
            onClick={() =>
              setFilters((prev) => ({ ...prev, employeeId: undefined }))
            }
          >
            全部员工 ({activeEmployees.length})
          </button>
          {activeEmployees.map((emp) => {
            const active = filters.employeeId === emp.id;
            const loadText = emp.activeTasks
              ? `执行 ${emp.activeTasks}`
              : emp.queuedTasks
                ? `排队 ${emp.queuedTasks}`
                : emp.accepting
                  ? "空闲"
                  : "暂停";
            return (
              <button
                key={emp.id}
                type="button"
                className={`employee-board-staff-chip${active ? " is-active" : ""}`}
                onClick={() =>
                  setFilters((prev) => ({
                    ...prev,
                    employeeId: prev.employeeId === emp.id ? undefined : emp.id,
                  }))
                }
              >
                {kindIcons[emp.kind]}
                <span>{emp.name}</span>
                <small data-busy={emp.activeTasks > 0 ? "true" : undefined}>
                  {loadText}
                </small>
              </button>
            );
          })}
        </div>
      )}

      {error && (
        <Alert
          type="error"
          showIcon
          title={error.message}
          action={
            <Button size="small" onClick={() => void refresh()}>
              重试
            </Button>
          }
        />
      )}

      {loading && !tasks.length ? (
        <div className="employee-board-loading">
          <Spin />
        </div>
      ) : (
        <div className="employee-board-lanes">
          {columns.map((column) => (
            <section
              key={column.key}
              className={`employee-board-lane lane-${column.key}`}
              aria-label={column.title}
            >
              <header className="employee-board-lane-head">
                <strong>{column.title}</strong>
                <span>{column.items.length}</span>
              </header>
              <div className="employee-board-lane-body">
                {!column.items.length ? (
                  <Empty
                    image={Empty.PRESENTED_IMAGE_SIMPLE}
                    description="暂无任务"
                  />
                ) : (
                  column.items.map((task) => {
                    const active = teamActive(task.status);
                    const pct = taskProgressPercent(task);
                    const stepTotal = task.stepCount ?? task.steps.length;
                    const stepDone =
                      task.completedSteps ??
                      task.steps.filter((s) => s.status === "DONE").length;
                    const resultCount =
                      task.resultFiles?.length ??
                      task.artifacts.filter((a) => a.status === "ACCEPTED")
                        .length;
                    const isBusy = busyId === task.id;
                    return (
                      <article key={task.id} className="employee-board-card">
                        <div className="employee-board-card-top">
                          <span
                            className={`employee-board-origin origin-${task.origin}`}
                          >
                            {task.origin === "dispatch" ? "小序派单" : "直接交办"}
                          </span>
                          <Tag color={taskTagColor(task)}>
                            {taskStatusText(task)}
                          </Tag>
                        </div>

                        <h4
                          className="employee-board-card-goal"
                          title={task.goal}
                        >
                          {task.goal}
                        </h4>

                        <div className="employee-board-card-members">
                          {task.profiles.map((p) => (
                            <span key={`${p.id}-${p.version}`}>
                              {kindIcons[p.profile.kind]}
                              {p.profile.name}
                            </span>
                          ))}
                        </div>

                        {(active || task.status === "DONE") && (
                          <Progress
                            percent={pct}
                            size="small"
                            showInfo={false}
                            status={
                              task.status === "DONE"
                                ? "success"
                                : task.paused
                                  ? "normal"
                                  : "active"
                            }
                          />
                        )}

                        <div className="employee-board-card-meta">
                          <span title={task.stage}>{task.stage}</span>
                          <small>
                            {stepTotal > 0 ? `步骤 ${stepDone}/${stepTotal} · ` : ""}
                            调用 {task.modelCalls}/{task.maxModelCalls}
                            {resultCount > 0 ? ` · 产物 ${resultCount}` : ""}
                            {" · "}
                            {relativeTime(task.updatedAt)}
                          </small>
                        </div>

                        <div className="employee-board-card-actions">
                          {task.inputRequestId && (
                            <Button
                              size="small"
                              type="primary"
                              onClick={() => onOpenTask(task, true)}
                            >
                              去补充
                            </Button>
                          )}
                          {active && (
                            <>
                              <Button
                                size="small"
                                type="text"
                                loading={isBusy}
                                icon={
                                  task.paused ? (
                                    <PlayCircleOutlined />
                                  ) : (
                                    <PauseCircleOutlined />
                                  )
                                }
                                onClick={() =>
                                  void handleControl(
                                    task.id,
                                    task.paused ? "resume" : "pause",
                                  )
                                }
                              >
                                {task.paused ? "继续" : "暂停"}
                              </Button>
                              <Button
                                size="small"
                                type="text"
                                danger
                                disabled={isBusy}
                                icon={<StopOutlined />}
                                onClick={() =>
                                  void handleControl(task.id, "stop")
                                }
                              >
                                停止
                              </Button>
                            </>
                          )}
                          <Button
                            size="small"
                            type="text"
                            onClick={() => setDetailTaskId(task.id)}
                          >
                            详情
                          </Button>
                          <Button
                            size="small"
                            type="text"
                            onClick={() => onOpenTask(task, false)}
                          >
                            会话
                          </Button>
                        </div>
                      </article>
                    );
                  })
                )}
              </div>
            </section>
          ))}
        </div>
      )}

      <Modal
        open={!!detailTaskId}
        onCancel={() => setDetailTaskId(undefined)}
        title={detailTask ? `任务详情 · ${taskStatusText(detailTask)}` : "任务详情"}
        footer={
          detailTask ? (
            <div className="employee-board-modal-footer">
              <Button onClick={() => setDetailTaskId(undefined)}>关闭</Button>
              <Button
                type="primary"
                onClick={() => {
                  const target = detailTask;
                  setDetailTaskId(undefined);
                  onOpenTask(target, !!target.inputRequestId);
                }}
              >
                {detailTask.inputRequestId ? "前往会话补充资料" : "打开对应会话"}
              </Button>
            </div>
          ) : null
        }
        width={680}
      >
        {detailQuery.isLoading && !detailTask?.steps.length && <Spin />}
        {detailTask && (
          <div className="employee-board-detail">
            <p className="employee-board-detail-goal">{detailTask.goal}</p>
            <div className="employee-board-detail-meta">
              <Tag color={taskTagColor(detailTask)}>
                {taskStatusText(detailTask)}
              </Tag>
              <span>
                来源：{detailTask.origin === "dispatch" ? "小序派单" : "直接交办"}
              </span>
              <span>
                模型调用：{detailTask.modelCalls}/{detailTask.maxModelCalls}
              </span>
            </div>
            {detailTask.error && (
              <Alert type="warning" showIcon title={detailTask.error} />
            )}
            {detailTask.plan && (
              <div className="employee-board-detail-block">
                <strong>执行方案</strong>
                <p>{detailTask.plan}</p>
              </div>
            )}
            {detailTask.steps.length > 0 && (
              <div className="employee-board-detail-block">
                <strong>执行步骤</strong>
                <ol className="employee-board-detail-steps">
                  {detailTask.steps.map((step) => (
                    <li key={step.id}>
                      <div>
                        <strong>{step.title}</strong>
                        <Tag>{statusLabels[step.status] || step.status}</Tag>
                      </div>
                      <small>
                        {detailTask.members.find((m) => m.id === step.memberId)
                          ?.name || step.memberId}
                        {step.model ? ` · 模型：${step.model}` : ""}
                      </small>
                      {step.review && <p>验收：{step.review}</p>}
                      {step.error && <p>{step.error}</p>}
                    </li>
                  ))}
                </ol>
              </div>
            )}
            {detailTask.summary && (
              <div className="employee-board-detail-block">
                <strong>任务汇总</strong>
                <p>{detailTask.summary}</p>
              </div>
            )}
            {detailTask.artifacts.length > 0 && (
              <div className="employee-board-detail-block">
                <strong>阶段产物</strong>
                {detailTask.artifacts.map((artifact) => (
                  <ArtifactCard key={artifact.id} artifact={artifact} />
                ))}
              </div>
            )}
            {!!detailTask.resultFiles?.length && (
              <div className="employee-board-detail-block">
                <strong>最终成果文件</strong>
                {detailTask.resultFiles.map((file) => (
                  <AgentFileLink key={file.id} file={file} preview />
                ))}
                <Button
                  size="small"
                  onClick={() => {
                    reuse(detailTask.resultFiles || []);
                    setDetailTaskId(undefined);
                    onOpenTask(detailTask, false);
                  }}
                >
                  将产物用于下一次任务
                </Button>
              </div>
            )}
          </div>
        )}
      </Modal>
    </div>
  );
}
