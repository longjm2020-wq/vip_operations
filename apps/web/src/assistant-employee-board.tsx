import { useEffect, useMemo, useState, type ReactNode } from "react";
import {
  Alert,
  Button,
  Empty,
  Input,
  Modal,
  Progress,
  Segmented,
  Select,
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
  formatDispatchModeLabel,
  formatPlanSourceLabel,
  groupTasksByBoardColumn,
  summarizeBoardDispatch,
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
}: {
  employees: Employee[];
  tasks: EmployeeTask[];
  loading: boolean;
  error?: Error | null;
  refresh: () => Promise<void>;
  control: (id: string, action: "pause" | "resume" | "stop") => Promise<void>;
  reuse: (files: AgentFile[]) => void;
  onOpenTask: (task: EmployeeTask, supplement?: boolean) => void;
  onDispatchNew?: () => void;
}) {
  const user = useUser();
  const [fullscreen, setFullscreen] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [busyId, setBusyId] = useState<string>();
  const [ratingBusy, setRatingBusy] = useState(false);
  const [ratingError, setRatingError] = useState("");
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
  const dispatchSummary = useMemo(() => summarizeBoardDispatch(tasks), [tasks]);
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

  const handleRate = async (taskId: string, rating: "accept" | "reject") => {
    setRatingBusy(true);
    setRatingError("");
    try {
      await api(`${root}/tasks/${encodeURIComponent(taskId)}/rating`, "POST", {
        rating,
      });
      await Promise.all([detailQuery.refetch(), refresh()]);
    } catch (err) {
      setRatingError((err as Error).message);
    } finally {
      setRatingBusy(false);
    }
  };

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

  const staffOptions = useMemo(
    () =>
      activeEmployees.map((emp) => {
        const loadText = emp.activeTasks
          ? `执行 ${emp.activeTasks}`
          : emp.queuedTasks
            ? `排队 ${emp.queuedTasks}`
            : emp.accepting
              ? "空闲"
              : "暂停";
        return {
          value: emp.id,
          label: `${emp.name} · ${loadText}`,
        };
      }),
    [activeEmployees],
  );

  return (
    <div
      className={`employee-board${fullscreen ? " employee-board--fullscreen" : ""}`}
      aria-label="AI 员工任务可视化看板"
    >
      {/* 单行紧凑筛选条：去除与泳道列标题重复的大指标卡、重复标题行与冗余新建按钮 */}
      <div className="employee-board-filters">
        <Input
          className="employee-board-search"
          size="small"
          allowClear
          prefix={<SearchOutlined />}
          placeholder={`搜索 ${summary.total} 项任务目标、阶段或员工…`}
          value={filters.search}
          onChange={(event) =>
            setFilters((prev) => ({ ...prev, search: event.target.value }))
          }
        />
        {activeEmployees.length > 0 && (
          <Select
            className="employee-board-staff-select"
            size="small"
            allowClear
            showSearch
            optionFilterProp="label"
            aria-label="按员工筛选"
            placeholder={`全部员工 (${activeEmployees.length})`}
            value={filters.employeeId}
            options={staffOptions}
            onChange={(value) =>
              setFilters((prev) => ({ ...prev, employeeId: value }))
            }
          />
        )}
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
        {summary.failed > 0 && (
          <Button
            size="small"
            type={filters.statusBucket === "failed" ? "primary" : "default"}
            danger={filters.statusBucket === "failed"}
            onClick={() => toggleBucket("failed")}
          >
            异常/停止 ({summary.failed})
          </Button>
        )}
        <div className="employee-board-actions">
          <Button
            size="small"
            type="text"
            icon={<ReloadOutlined />}
            loading={refreshing}
            aria-label="刷新任务看板"
            title="刷新任务看板"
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
            type="text"
            icon={fullscreen ? <FullscreenExitOutlined /> : <ExpandOutlined />}
            aria-label={fullscreen ? "退出全屏看板" : "全屏展开看板"}
            title={fullscreen ? "退出全屏 (Esc)" : "全屏展开看板"}
            onClick={() => setFullscreen((prev) => !prev)}
          />
        </div>
      </div>

      {(dispatchSummary.trackedTasks > 0 || dispatchSummary.tokensTotal > 0) && (
        <div
          className="employee-board-dispatch-bar"
          aria-label="调度与费用回执摘要"
        >
          <span>
            并行 <strong>{dispatchSummary.activeSteps}</strong>
            {dispatchSummary.waitingSteps > 0
              ? ` · 等待 ${dispatchSummary.waitingSteps}`
              : ""}
          </span>
          {dispatchSummary.peakParallel > 0 && (
            <span>
              峰值并发 <strong>{dispatchSummary.peakParallel}</strong>
            </span>
          )}
          {dispatchSummary.slots != null && (
            <span>
              订阅槽位{" "}
              <strong>
                {dispatchSummary.busy ?? 0}/{dispatchSummary.slots}
              </strong>
            </span>
          )}
          <span>
            核验 代码 <strong>{dispatchSummary.codeChecksTotal}</strong> / 模型{" "}
            <strong>{dispatchSummary.modelChecksTotal}</strong>
          </span>
          {dispatchSummary.reusedTotal > 0 && (
            <span>
              复用 <strong>{dispatchSummary.reusedTotal}</strong>
            </span>
          )}
          {dispatchSummary.recoveriesTotal > 0 && (
            <span>
              恢复 <strong>{dispatchSummary.recoveriesTotal}</strong>
            </span>
          )}
          {(dispatchSummary.tokensTotal > 0 ||
            dispatchSummary.costRmbTotal > 0) && (
            <span>
              费用{" "}
              <strong>
                {dispatchSummary.exactCostCalls === 0 ? "估 " : ""}¥
                {dispatchSummary.costRmbTotal.toFixed(2)}
              </strong>
            </span>
          )}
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
                          <div className="employee-board-card-badges">
                            <span
                              className={`employee-board-origin origin-${task.origin}`}
                            >
                              {task.origin === "dispatch" ? "执行群" : "直接交办"}
                            </span>
                            {task.dispatchInfo && (
                              <Tag className="employee-board-mini-tag">
                                {formatDispatchModeLabel(task.dispatchInfo.mode)}
                              </Tag>
                            )}
                            {task.dispatchInfo?.plan === "reuse" && (
                              <Tag
                                color="cyan"
                                className="employee-board-mini-tag"
                              >
                                复用流程
                              </Tag>
                            )}
                            {task.dispatchInfo &&
                              task.dispatchInfo.reused > 0 && (
                                <Tag
                                  color="blue"
                                  className="employee-board-mini-tag"
                                >
                                  复用 ×{task.dispatchInfo.reused}
                                </Tag>
                              )}
                          </div>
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
                            {task.dispatchInfo
                              ? active
                                ? `并行 ${task.dispatchInfo.active}/${task.dispatchInfo.capacity} · `
                                : task.dispatchInfo.peak > 0
                                  ? `峰值 ${task.dispatchInfo.peak} · `
                                  : ""
                              : ""}
                            调用 {task.modelCalls}/{task.maxModelCalls}
                            {task.dispatchInfo &&
                            task.dispatchInfo.recoveries > 0
                              ? ` · 恢复 ${task.dispatchInfo.recoveries}`
                              : ""}
                            {task.tokenLedger &&
                            (task.tokenLedger.totalTokens > 0 ||
                              task.tokenLedger.costRmb > 0)
                              ? ` · ${
                                  task.tokenLedger.totalTokens >= 1000
                                    ? `${(task.tokenLedger.totalTokens / 1000).toFixed(1)}k`
                                    : task.tokenLedger.totalTokens
                                } · ${task.tokenLedger.exactCostCalls === 0 ? "估 " : ""}¥${task.tokenLedger.costRmb.toFixed(2)}${task.tokenLedger.cacheHitRate > 0 ? ` · 缓存 ${task.tokenLedger.cacheHitRate}%` : ""}`
                              : ""}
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
        onCancel={() => {
          setDetailTaskId(undefined);
          setRatingError("");
        }}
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
                来源：{detailTask.origin === "dispatch" ? "执行群" : "直接交办"}
              </span>
              <span>
                模型调用：{detailTask.modelCalls}/{detailTask.maxModelCalls}
              </span>
            </div>
            {detailTask.error && (
              <Alert type="warning" showIcon title={detailTask.error} />
            )}
            {ratingError && (
              <Alert type="error" showIcon title={ratingError} />
            )}
            {detailTask.dispatchInfo && (
              <div className="employee-board-detail-block employee-board-dispatch-detail">
                <div className="employee-board-dispatch-head">
                  <strong>调度与费用回执</strong>
                  {detailTask.dispatchInfo.rating && (
                    <Tag
                      color={
                        detailTask.dispatchInfo.rating === "accept"
                          ? "success"
                          : "error"
                      }
                    >
                      {detailTask.dispatchInfo.rating === "accept"
                        ? "已采纳"
                        : "已停用复用"}
                    </Tag>
                  )}
                </div>
                <div className="employee-board-dispatch-grid">
                  <span>
                    验收模式：{formatDispatchModeLabel(detailTask.dispatchInfo.mode)}
                  </span>
                  <span>
                    规划方式：{formatPlanSourceLabel(detailTask.dispatchInfo.plan)}
                  </span>
                  <span>
                    并发上限 / 峰值：{detailTask.dispatchInfo.capacity} /{" "}
                    {detailTask.dispatchInfo.peak}
                  </span>
                  <span>
                    核验次数：代码 {detailTask.dispatchInfo.codeChecks} / 模型{" "}
                    {detailTask.dispatchInfo.modelChecks}
                  </span>
                  <span>
                    复用 / 恢复：{detailTask.dispatchInfo.reused} /{" "}
                    {detailTask.dispatchInfo.recoveries}
                  </span>
                  {detailTask.dispatchInfo.slots != null && (
                    <span>
                      订阅槽位：{detailTask.dispatchInfo.busy ?? 0}/
                      {detailTask.dispatchInfo.slots}
                    </span>
                  )}
                  {detailTask.tokenLedger && (
                    <span>
                      费用回执：
                      {detailTask.tokenLedger.exactCostCalls === 0 ? "估 " : ""}¥
                      {detailTask.tokenLedger.costRmb.toFixed(3)}（
                      {detailTask.tokenLedger.totalTokens.toLocaleString()} Tokens
                      {detailTask.tokenLedger.cacheHitRate > 0
                        ? ` · 缓存 ${detailTask.tokenLedger.cacheHitRate}%`
                        : ""}
                      ）
                    </span>
                  )}
                </div>
                {detailTask.status === "DONE" && (
                  <div className="employee-board-rating-actions">
                    <Button
                      size="small"
                      type={
                        detailTask.dispatchInfo.rating === "accept"
                          ? "primary"
                          : "default"
                      }
                      loading={ratingBusy}
                      onClick={() => void handleRate(detailTask.id, "accept")}
                    >
                      采纳交付
                    </Button>
                    <Button
                      size="small"
                      danger
                      type={
                        detailTask.dispatchInfo.rating === "reject"
                          ? "primary"
                          : "default"
                      }
                      loading={ratingBusy}
                      onClick={() => void handleRate(detailTask.id, "reject")}
                    >
                      退回（停用复用）
                    </Button>
                  </div>
                )}
              </div>
            )}
            {!!detailTask.dispatchInfo?.facts?.length && (
              <div className="employee-board-detail-block">
                <strong>已提取关键事实</strong>
                <ul className="employee-board-detail-facts">
                  {detailTask.dispatchInfo.facts.map((item) => (
                    <li key={item.stepId}>
                      <small>{item.stepId}</small>
                      <span>{item.facts.join("；")}</span>
                    </li>
                  ))}
                </ul>
              </div>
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
                        {step.auditReason ? ` · 验收原因：${step.auditReason}` : ""}
                      </small>
                      {step.routeReason && <small>{step.routeReason}</small>}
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
