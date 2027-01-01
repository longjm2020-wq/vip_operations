import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  Alert,
  App,
  Button,
  Empty,
  Input,
  Modal,
  Popconfirm,
  Progress,
  Segmented,
  Select,
  Spin,
  Tag,
  Tooltip,
} from "antd";
import {
  AuditOutlined,
  CameraOutlined,
  CheckCircleOutlined,
  CloseCircleOutlined,
  DeleteOutlined,
  DownOutlined,
  EditOutlined,
  EyeInvisibleOutlined,
  FolderOpenOutlined,
  LeftOutlined,
  PauseCircleOutlined,
  PlayCircleOutlined,
  PlusOutlined,
  RobotOutlined,
  SearchOutlined,
  SendOutlined,
  StopOutlined,
  TeamOutlined,
  ThunderboltOutlined,
  UpOutlined,
  UserOutlined,
  VideoCameraOutlined,
} from "@ant-design/icons";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "./api";
import { useAssistantHub } from "./assistant-hub-context";
import { useUser } from "./shared";
import {
  AgentComposer,
  AgentFileLink,
  useAgentAttachmentUpload,
  type AgentOptions,
} from "./assistant-agent-panel";
import {
  formatDispatchModeLabel,
  formatPlanSourceLabel,
} from "./assistant-employee-board-model";
import { teamActive } from "./assistant-team-panel";
import type { DesktopState } from "../../../packages/contracts/src/assistant-desktop";
import {
  canPickLocalFolder,
  formatLocalAccelSummary,
  injectPickedLocalFolder,
  pickDesktopLocalFolder,
} from "./desktop-client";
import type { AgentFile } from "../../../packages/contracts/src/assistant-agent";
import {
  employeeKindLabels,
  employeeReviewOptions,
  maxEmployeesPerTask,
  type Employee,
  type EmployeeCatalog,
  type EmployeeProfile,
  type EmployeeReviewMode,
  type EmployeeTask,
} from "../../../packages/contracts/src/assistant-employees";
import {
  defaultTaskGroupName,
  isKnowledgeCitationUrl,
  type TeamArtifact,
  type TeamGroupMessage,
  type TeamStep,
} from "../../../packages/contracts/src/assistant-team";

const root = "/my-workspace/assistant/employees";

const kindIcons: Record<EmployeeProfile["kind"], ReactNode> = {
  image: <CameraOutlined />,
  video: <VideoCameraOutlined />,
  review: <AuditOutlined />,
  writing: <EditOutlined />,
  research: <SearchOutlined />,
  custom: <UserOutlined />,
};

const kindColors = {
  blue: "#9baaff",
  purple: "#c5a3ed",
  teal: "#8acfc3",
  amber: "#ddc18e",
  rose: "#dea5bb",
  gray: "#aeb5c5",
};

const stepStatusLabels: Record<string, string> = {
  QUEUED: "排队中",
  PLANNING: "规划中",
  RUNNING: "执行中",
  REVIEWING: "验收中",
  DONE: "已通过",
  NEEDS_USER: "待处理",
  FAILED: "失败",
  CANCELED: "已停止",
  PENDING: "待启动",
  REWORK: "返工中",
};

const roleBadgeLabels: Record<TeamGroupMessage["kind"], string> = {
  employees_recruited: "自动建岗入列",
  group_created: "建群排期",
  step_assigned: "派发工单",
  step_progress: "执行进度",
  step_delivered: "提交交付",
  step_interrupted: "执行中断",
  review_passed: "验收通过",
  review_rejected: "驳回返工",
  needs_input: "待补充资料",
  user_reply: "你回复",
  budget_warning: "预算预警",
  actuary_report: "精算报告",
  group_completed: "结项交付",
};

function formatCompactTokensUi(tokens: number): string {
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(2)}M`;
  if (tokens >= 1_000) return `${(tokens / 1_000).toFixed(1)}k`;
  return String(Math.round(tokens || 0));
}

const routeModeLabels: Record<string, string> = {
  local_silent: "本机静默优先 · 0 执行 Token",
  hybrid: "智能混合省钱 · 主图云端+辅图本机",
  cloud_tiered: "云端分级级联 · Fast探路+返工升档",
};

const purposeLabelsUi: Record<string, string> = {
  plan: "规划调度",
  knowledge: "知识检索",
  execute: "成员执行",
  review: "独立质检",
  rework: "返工重做",
};

/** 向下兼容：若任务已有真实群消息直接返回，否则按步骤与产物合成可回放的群聊流。 */
export function resolveGroupMessages(task: EmployeeTask): TeamGroupMessage[] {
  if (Array.isArray(task.groupMessages) && task.groupMessages.length > 0) {
    return task.groupMessages;
  }
  const messages: TeamGroupMessage[] = [];
  const memberName = (memberId: string) =>
    task.members.find((m) => m.id === memberId)?.name ||
    task.profiles.find((p) => `employee_${p.id}` === memberId)?.profile.name ||
    "执行成员";
  const reviewer =
    task.profiles.find((p) => p.profile.kind === "review")?.profile.name ||
    "小序（质检）";

  if (task.plan || task.steps.length > 0) {
    const names = task.profiles.map((p) => p.profile.name).join("、");
    messages.push({
      id: `${task.id}-created`,
      at: task.createdAt,
      kind: "group_created",
      senderRole: "orchestrator",
      senderName: "小序",
      text: `已组建「${task.groupName || defaultTaskGroupName(task.goal)}」，参群成员：${names || "协作员工"}（验收：${reviewer}）。\n${task.plan || ""}`,
    });
  }

  for (const step of task.steps) {
    const name = memberName(step.memberId);
    messages.push({
      id: `${task.id}-assign-${step.id}`,
      at: task.createdAt,
      kind: "step_assigned",
      senderRole: "orchestrator",
      senderName: "小序",
      mentions: [name],
      stepId: step.id,
      stepTitle: step.title,
      text: `@${name} 请执行「${step.title}」：${step.instruction}`,
    });
    const stepArtifacts = task.artifacts.filter((a) => a.stepId === step.id);
    for (const art of stepArtifacts) {
      messages.push({
        id: `${task.id}-art-${art.id}`,
        at: art.createdAt,
        kind: "step_delivered",
        senderRole: "employee",
        senderId: art.memberId,
        senderName: name,
        mentions: [reviewer],
        stepId: step.id,
        stepTitle: step.title,
        attempt: art.attempt,
        text: `${art.content}\n@${reviewer} 请验收。`,
        ...(art.fileIds.length ? { fileIds: art.fileIds } : {}),
        ...(art.citations.length ? { citations: art.citations } : {}),
      });
      if (art.review) {
        messages.push({
          id: `${task.id}-rev-${art.id}`,
          at: art.createdAt,
          kind: art.status === "REJECTED" ? "review_rejected" : "review_passed",
          senderRole: "reviewer",
          senderName: reviewer,
          mentions: [name],
          stepId: step.id,
          stepTitle: step.title,
          attempt: art.attempt,
          text:
            art.status === "REJECTED"
              ? `驳回返工：@${name} ${art.review}`
              : `验收通过：@${name} ${art.review}`,
        });
      }
    }
    if (step.status === "NEEDS_USER" && step.error) {
      messages.push({
        id: `${task.id}-err-${step.id}`,
        at: task.updatedAt,
        kind: "needs_input",
        senderRole: "employee",
        senderName: name,
        stepId: step.id,
        stepTitle: step.title,
        text: step.error,
      });
    }
  }

  if (task.status === "DONE" && task.summary) {
    const acceptedFiles = [
      ...new Set(
        task.artifacts
          .filter((a) => a.status === "ACCEPTED")
          .flatMap((a) => a.fileIds),
      ),
    ];
    messages.push({
      id: `${task.id}-done`,
      at: task.updatedAt,
      kind: "group_completed",
      senderRole: "orchestrator",
      senderName: "小序",
      text: `本群任务已全部完成并通过验收。\n${task.summary}`,
      ...(acceptedFiles.length ? { fileIds: acceptedFiles } : {}),
    });
  }
  return messages;
}

function renderMessageText(text: string): ReactNode {
  const parts = text.split(/(@[\p{L}\p{N}_（）()-]{1,32})/gu);
  return parts.map((part, idx) =>
    part.startsWith("@") && part.length > 1 ? (
      <span key={idx} className="task-group-mention">
        {part}
      </span>
    ) : (
      <span key={idx}>{part}</span>
    ),
  );
}

function readHiddenGroupIds(userId: string): string[] {
  try {
    const raw = window.localStorage.getItem(`xuti-hidden-task-groups:${userId}`);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    return [];
  }
}

function saveHiddenGroupIds(userId: string, ids: string[]): void {
  try {
    window.localStorage.setItem(
      `xuti-hidden-task-groups:${userId}`,
      JSON.stringify(ids.slice(-80)),
    );
  } catch {}
}

export function TaskGroupListView({
  employees,
  tasks,
  loading,
  error,
  catalog,
  goal,
  attachments,
  employeeIds,
  sending,
  submitError,
  reviewMode = "adaptive",
  onReviewModeChange,
  viewMode = "groups",
  onViewModeChange,
  composerOpen = false,
  onComposerOpenChange,
  boardContent,
  onGoalChange,
  onAttachmentsChange,
  onEmployeeIdsChange,
  onCreateGroup,
  onOpenGroup,
  onDeleteGroup,
  deletingGroupId,
  onRetryLoad,
  onApplyPreset,
}: {
  employees: Employee[];
  tasks: EmployeeTask[];
  loading: boolean;
  error: Error | null;
  catalog?: EmployeeCatalog;
  goal: string;
  attachments: AgentOptions;
  employeeIds: string[];
  sending: boolean;
  submitError: string;
  reviewMode?: EmployeeReviewMode;
  onReviewModeChange?: (mode: EmployeeReviewMode) => void;
  viewMode?: "groups" | "board";
  onViewModeChange?: (mode: "groups" | "board") => void;
  composerOpen?: boolean;
  onComposerOpenChange?: (open: boolean) => void;
  boardContent?: ReactNode;
  onGoalChange: (value: string) => void;
  onAttachmentsChange: (value: AgentOptions) => void;
  onEmployeeIdsChange: (value: string[]) => void;
  onCreateGroup: () => void;
  onOpenGroup: (taskId: string) => void;
  onDeleteGroup?: (taskId: string) => Promise<void> | void;
  deletingGroupId?: string | null;
  onRetryLoad: () => void;
  onApplyPreset?: (presetGoal: string) => void;
}) {
  const user = useUser();
  const { message } = App.useApp();
  const [filter, setFilter] = useState<"all" | "active" | "done">("all");
  const [pickingLocalFolder, setPickingLocalFolder] = useState(false);
  const [hiddenIds, setHiddenIds] = useState<string[]>(() =>
    readHiddenGroupIds(user.id),
  );
  const [showHidden, setShowHidden] = useState(false);

  const composerRef = useRef<React.ComponentRef<typeof Input.TextArea>>(null);
  const folderUploadTrigger = useRef<HTMLButtonElement | null>(null);
  const attachmentUploads = useAgentAttachmentUpload(
    attachments,
    onAttachmentsChange,
  );
  const { uploading } = attachmentUploads;

  const mentionsLocalPath =
    /(?:[A-Za-z]:\\[^\n"']+|\/Users\/[^\n"']+)/u.test(goal);

  const desktopStatusQuery = useQuery({
    queryKey: ["employee-desktop-python", user.id],
    enabled: Boolean(composerOpen || mentionsLocalPath),
    queryFn: async () => {
      try {
        return (await api("/my-workspace/assistant/desktop"))
          .data as DesktopState;
      } catch {
        return undefined;
      }
    },
    staleTime: 12000,
  });

  const readyLocalPythonDevice = desktopStatusQuery.data?.devices.find(
    (d) =>
      d.platform === "windows" &&
      d.online &&
      d.crossWindowAuthorized &&
      d.localPythonWorker,
  );

  const handlePickLocalFolder = async () => {
    if (pickingLocalFolder || sending || uploading) return;
    setPickingLocalFolder(true);
    const loadingKey = "group-pick-local-folder";
    try {
      let targetDeviceId: string | undefined;
      if (!canPickLocalFolder()) {
        const latest =
          desktopStatusQuery.data ?? (await desktopStatusQuery.refetch()).data;
        const onlineWin = latest?.devices.find(
          (d) => d.platform === "windows" && d.online,
        );
        if (!onlineWin) {
          message.info(
            "请先打开并连接最新版「小序桌面端」（可在助理设置下载安装版 xuti-setup.exe），即可零上传直接选择本机文件夹极速修图/剪辑",
          );
          return;
        }
        if (!onlineWin.localFolderPicker) {
          message.warning(
            "当前连接的小序桌面端版本较旧，请更新至 1.5.2+ 最新版即可一键弹窗选文件夹（也可直接在输入框粘贴如 D:\\Desktop\\素材 路径）",
          );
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
      const nextGoal = injectPickedLocalFolder(
        goal,
        picked.path,
        (dir) =>
          `围绕本机素材文件夹 ${dir}，请按公司知识库规范完成批量修图/剪辑并交付`,
      );
      onGoalChange(nextGoal);
      composerRef.current?.focus();
    } catch (err) {
      message.destroy(loadingKey);
      message.error(
        err instanceof Error ? err.message : "未能打开本机文件夹选择器",
      );
    } finally {
      setPickingLocalFolder(false);
    }
  };

  const activeEmployees = employees.filter((e) => !e.archived);
  const dispatchableEmployees = activeEmployees.filter(
    (e) => e.allowDispatch && e.accepting,
  );
  const canCreate =
    goal.trim().length >= 2 &&
    !!catalog?.ready &&
    dispatchableEmployees.length > 0 &&
    !uploading &&
    !sending;

  const groupTasks = useMemo(
    () =>
      tasks.filter(
        (t) =>
          t.origin === "dispatch" ||
          Boolean(t.groupName) ||
          t.profiles.length > 1,
      ),
    [tasks],
  );

  const activeCount = groupTasks.filter((t) => teamActive(t.status)).length;
  const visibleGroups = groupTasks.filter((t) => {
    if (!showHidden && hiddenIds.includes(t.id) && !teamActive(t.status)) {
      return false;
    }
    if (filter === "active") return teamActive(t.status);
    if (filter === "done") return !teamActive(t.status);
    return true;
  });

  const hideGroup = (e: React.MouseEvent, id: string) => {
    e.stopPropagation();
    const next = [...new Set([...hiddenIds, id])];
    setHiddenIds(next);
    saveHiddenGroupIds(user.id, next);
  };

  return (
    <div className="task-group-list-shell">
      <div className="task-group-top-toolbar">
        <div className="task-group-top-toolbar-left">
          {onViewModeChange && (
            <Segmented
              size="small"
              value={viewMode}
              onChange={(val) => onViewModeChange(val as "groups" | "board")}
              options={[
                { value: "groups", label: "群列表" },
                { value: "board", label: "看板" },
              ]}
            />
          )}
          {viewMode === "groups" && (
            <Segmented
              size="small"
              value={filter}
              onChange={(val) => setFilter(val as "all" | "active" | "done")}
              options={[
                { value: "all", label: `全部 (${groupTasks.length})` },
                { value: "active", label: `进行中 (${activeCount})` },
                {
                  value: "done",
                  label: `已完结 (${Math.max(0, groupTasks.length - activeCount)})`,
                },
              ]}
            />
          )}
        </div>
        <div className="task-group-top-toolbar-right">
          {viewMode === "groups" && hiddenIds.length > 0 && (
            <Button
              type="text"
              size="small"
              onClick={() => setShowHidden(!showHidden)}
            >
              {showHidden ? "收起已隐藏" : `已隐藏 (${hiddenIds.length})`}
            </Button>
          )}
          {onComposerOpenChange && (
            <Button
              size="small"
              type={composerOpen ? "default" : "primary"}
              icon={<PlusOutlined />}
              onClick={() => {
                const next = !composerOpen;
                onComposerOpenChange(next);
              }}
            >
              {composerOpen ? "收起新建" : "新建群"}
            </Button>
          )}
        </div>
      </div>

      {(composerOpen || !onComposerOpenChange) && (
        <div className="task-group-create-box">
          <div className="task-group-create-header">
            <strong>
              <TeamOutlined /> 新建任务执行群
            </strong>
            <span>
              {employeeReviewOptions.find((item) => item.value === reviewMode)?.title}
            </span>
          </div>

          {onReviewModeChange && (
            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <span style={{ fontSize: 12, color: "var(--app-secondary)" }}>
                验收模式
              </span>
              <Segmented
                size="small"
                value={reviewMode}
                disabled={sending}
                onChange={(val) => onReviewModeChange(val as EmployeeReviewMode)}
                options={[...employeeReviewOptions]}
              />
            </div>
          )}

          <Select
            mode="multiple"
            aria-label="指定入群员工"
            placeholder="默认由小序按需精准匹配必需员工（也可手动指定）"
            value={employeeIds}
            disabled={sending}
            maxCount={maxEmployeesPerTask}
            maxTagCount="responsive"
            options={dispatchableEmployees.map((e) => ({
              value: e.id,
              label: `${e.name}（${employeeKindLabels[e.kind]}）`,
            }))}
            onChange={onEmployeeIdsChange}
          />

          {!groupTasks.length &&
            activeEmployees.some((e) => e.kind === "image") &&
            activeEmployees.some((e) => e.kind === "video") &&
            onApplyPreset && (
              <button
                type="button"
                className="employee-chain-preset"
                onClick={() =>
                  onApplyPreset(
                    "根据我提供的商品图片：先请修图师按知识库精修并经质检员验收，通过后再请视频师制作展示视频并验收，最终汇总图文成片交付。",
                  )
                }
              >
                修图 → 质检 → 视频 → 质检
              </button>
            )}

          <Input.TextArea
            ref={composerRef}
            aria-label="执行群任务描述"
            placeholder="描述要团队协作完成的任务目标（也可附上本地文件夹路径如 D:\Desktop\修图测试）…"
            value={goal}
            maxLength={8000}
            disabled={sending}
            autoSize={{ minRows: 2, maxRows: 6 }}
            onChange={(e) => onGoalChange(e.target.value)}
            onPaste={sending ? undefined : attachmentUploads.paste}
            onKeyDown={(e) => {
              if ((e.ctrlKey || e.metaKey) && e.key === "Enter" && canCreate) {
                e.preventDefault();
                onCreateGroup();
              }
            }}
          />

          {mentionsLocalPath && (
            <Alert
              type={readyLocalPythonDevice ? "success" : "info"}
              showIcon
              title={
                readyLocalPythonDevice
                  ? `已连接本机桌面助手（${readyLocalPythonDevice.name} · ${formatLocalAccelSummary(readyLocalPythonDevice.localPythonEnv)}）`
                  : "检测到本机磁盘路径"
              }
              description={
                readyLocalPythonDevice
                  ? "零上传极速模式：执行群内的修图师/剪辑师将按知识库规范直接在本机多核/显卡加速处理原片，高清成品保留在本机，仅自动回传压缩预览图供质检与查看。"
                  : "请先打开最新版「小序桌面端」连接本机并开启跨窗口授权；或点右侧「选择文件夹上传」走云端处理。"
              }
              action={
                <Button
                  size="small"
                  disabled={sending || uploading}
                  onClick={() => folderUploadTrigger.current?.click()}
                >
                  选择文件夹上传
                </Button>
              }
            />
          )}

          <AgentComposer
            value={attachments}
            change={onAttachmentsChange}
            disabled={sending}
            uploads={attachmentUploads}
            folderTriggerRef={folderUploadTrigger}
            extraLeading={
              <Tooltip title="直接选择本机原片/视频文件夹（零上传极速运行本机多核/显卡加速脚本，高清成品留在本机）">
                <Button
                  size="small"
                  icon={<ThunderboltOutlined />}
                  loading={pickingLocalFolder}
                  disabled={sending || uploading}
                  onClick={() => void handlePickLocalFolder()}
                >
                  选择本机文件夹
                </Button>
              </Tooltip>
            }
            actions={
              <Button
                type="primary"
                size="small"
                icon={<SendOutlined />}
                loading={sending}
                disabled={!canCreate}
                onClick={onCreateGroup}
              >
                自动建群并开工
              </Button>
            }
          />

          {submitError && <Alert type="error" title={submitError} />}
          {catalog && !catalog.ready && (
            <p className="employee-note">
              智能服务尚未启用或验证，请在 AI 模型管理中配置后即可建群。
            </p>
          )}
        </div>
      )}

      {viewMode === "board" && boardContent ? (
        boardContent
      ) : (
        <>
          <div className="task-group-cards">
            {loading && !tasks.length && <Spin />}
            {error && (
              <Alert
                type="error"
                title={error.message}
                action={
                  <Button size="small" onClick={onRetryLoad}>
                    重试
                  </Button>
                }
              />
            )}
            {!visibleGroups.length && !loading && (
              <Empty
                image={Empty.PRESENTED_IMAGE_SIMPLE}
                description="暂无任务执行群；在中间直接跟小序交代任务即可自动拉群，或点右上角「新建群」发起协作"
              />
            )}
        {visibleGroups.map((task) => {
          const activeIds = task.activeEmployeeIds?.length
            ? task.activeEmployeeIds
            : task.employeeIds;
          const groupProfiles = task.profiles.filter((p) =>
            activeIds.includes(p.id),
          );
          const shownProfiles = groupProfiles.length ? groupProfiles : task.profiles;
          const running = teamActive(task.status);
          const dispatching =
            task.origin === "dispatch" &&
            !task.activeEmployeeIds?.length &&
            (task.status === "QUEUED" || task.status === "PLANNING");
          const doneSteps = task.completedSteps ?? 0;
          const totalSteps = task.stepCount ?? 0;
          const latest = task.latestGroupMessage;
          const previewText = latest
            ? `${latest.senderName}：${latest.text}`
            : task.stage || task.summary || task.goal;

          return (
            <div
              key={task.id}
              className={`task-group-card${running ? " is-active" : ""}`}
              role="button"
              tabIndex={0}
              onClick={() => onOpenGroup(task.id)}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  onOpenGroup(task.id);
                }
              }}
            >
              <div className="task-group-card-top">
                <div className="task-group-card-title">
                  <strong>
                    {task.groupName || defaultTaskGroupName(task.goal)}
                  </strong>
                  <Tag
                    color={
                      task.status === "DONE"
                        ? "success"
                        : task.status === "NEEDS_USER"
                          ? "warning"
                          : running
                            ? "processing"
                            : undefined
                    }
                  >
                    {stepStatusLabels[task.status] || task.status}
                  </Tag>
                </div>
                <div className="task-group-card-meta">
                  {totalSteps > 0 && (
                    <span>
                      {doneSteps}/{totalSteps} 步
                    </span>
                  )}
                  {!running && !hiddenIds.includes(task.id) && (
                    <Tooltip title="从列表隐藏（保留历史记录）">
                      <Button
                        type="text"
                        size="small"
                        icon={<EyeInvisibleOutlined />}
                        aria-label="隐藏执行群"
                        onClick={(ev) => hideGroup(ev, task.id)}
                      />
                    </Tooltip>
                  )}
                  {onDeleteGroup && (
                    <Popconfirm
                      title={
                        running
                          ? "该执行群仍在执行中，确定停止并删除？"
                          : "确定删除该执行群？"
                      }
                      okText="删除"
                      cancelText="取消"
                      okButtonProps={{
                        danger: true,
                        loading: deletingGroupId === task.id,
                      }}
                      onConfirm={(ev) => {
                        ev?.stopPropagation();
                        void onDeleteGroup(task.id);
                      }}
                      onCancel={(ev) => ev?.stopPropagation()}
                    >
                      <Button
                        type="text"
                        size="small"
                        danger
                        icon={<DeleteOutlined />}
                        aria-label="删除执行群"
                        title="删除执行群"
                        loading={deletingGroupId === task.id}
                        onClick={(ev) => ev.stopPropagation()}
                      />
                    </Popconfirm>
                  )}
                </div>
              </div>

              <div className="task-group-card-members">
                <span className="task-group-mini-avatar is-orchestrator">
                  <RobotOutlined />
                </span>
                {dispatching ? (
                  <span className="task-group-member-names">
                    小序正在按需拉人…
                  </span>
                ) : (
                  <>
                    {shownProfiles.slice(0, 6).map((p) => (
                      <Tooltip
                        key={p.id}
                        title={`${p.profile.name} · ${employeeKindLabels[p.profile.kind]}`}
                      >
                        <span className="task-group-mini-avatar">
                          {kindIcons[p.profile.kind]}
                        </span>
                      </Tooltip>
                    ))}
                    <span className="task-group-member-names">
                      小序、{shownProfiles.map((p) => p.profile.name).join("、")}
                    </span>
                  </>
                )}
              </div>

              <p className="task-group-card-preview">{previewText}</p>
            </div>
          );
        })}
          </div>
        </>
      )}
    </div>
  );
}

export function TaskGroupRoomView({
  taskId,
  employees,
  summaryTask,
  onBack,
  onControl,
  onReuseFiles,
  onQuickCreateInGroup,
}: {
  taskId: string;
  employees: Employee[];
  summaryTask?: EmployeeTask;
  onBack: () => void;
  onControl: (id: string, action: "pause" | "resume" | "stop") => Promise<void>;
  onReuseFiles: (files: AgentFile[]) => void;
  onQuickCreateInGroup: (goal: string, employeeIds: string[], seedFiles: AgentFile[]) => void;
}) {
  const { message } = App.useApp();
  const user = useUser();
  const queryClient = useQueryClient();
  const hub = useAssistantHub();
  const usesUnifiedWorkbenchComposer = Boolean(
    hub.workbench?.stageEmployeeInput,
  );
  const [busyAction, setBusyAction] = useState("");
  const [showDeliverables, setShowDeliverables] = useState(false);
  const [showActuaryModal, setShowActuaryModal] = useState(false);
  const [stepsExpanded, setStepsExpanded] = useState(false);
  const [replyText, setReplyText] = useState("");
  const [replyAttachments, setReplyAttachments] = useState<AgentOptions>({
    attachments: [],
  });
  const [sendingReply, setSendingReply] = useState(false);
  const [replyError, setReplyError] = useState("");
  const folderUploadTrigger = useRef<HTMLButtonElement | null>(null);
  const attachmentUploads = useAgentAttachmentUpload(
    replyAttachments,
    setReplyAttachments,
  );

  const detail = useQuery({
    queryKey: ["employee-task", taskId],
    queryFn: async () =>
      (await api(`${root}/tasks/${taskId}`)).data as EmployeeTask,
    refetchInterval: (q) => {
      const status = q.state.data?.status ?? summaryTask?.status;
      return status && teamActive(status) ? 2500 : false;
    },
  });

  const task = detail.data || summaryTask;

  // 若后台规划期动态招募了新岗位员工且本地花名册尚未同步，自动刷新员工目录
  useEffect(() => {
    if (!task) return;
    const knownIds = new Set(employees.map((e) => e.id));
    const hasUnseenProfile = task.profiles.some((p) => !knownIds.has(p.id));
    if (hasUnseenProfile) {
      void queryClient.invalidateQueries({
        queryKey: ["assistant-employees", user.id],
      });
    }
  }, [task, employees, queryClient, user.id]);

  const fileMap = useMemo(() => {
    const map = new Map<string, AgentFile>();
    if (!task) return map;
    for (const f of task.attachments || []) map.set(f.id, f);
    for (const f of task.resultFiles || []) map.set(f.id, f);
    for (const art of task.artifacts || []) {
      for (const f of art.files || []) map.set(f.id, f);
    }
    return map;
  }, [task]);

  const acceptedArtifacts: TeamArtifact[] = useMemo(
    () => (task?.artifacts || []).filter((a) => a.status === "ACCEPTED"),
    [task?.artifacts],
  );
  const acceptedFiles = useMemo(() => {
    const list: AgentFile[] = [];
    const seen = new Set<string>();
    for (const art of acceptedArtifacts) {
      for (const f of art.files) {
        if (!seen.has(f.id)) {
          seen.add(f.id);
          list.push(f);
        }
      }
    }
    return list;
  }, [acceptedArtifacts]);

  if (!task && detail.isLoading) {
    return (
      <div className="task-group-loading">
        <Spin />
      </div>
    );
  }

  if (!task) {
    return (
      <div className="task-group-loading">
        <Alert
          type="error"
          title={detail.error?.message || "未找到该任务执行群"}
          action={
            <Button size="small" onClick={onBack}>
              返回群列表
            </Button>
          }
        />
      </div>
    );
  }

  const running = teamActive(task.status);
  const doneStepsCount = task.steps.filter((s) => s.status === "DONE").length;
  const hasUnfinishedSteps =
    task.steps.length === 0 || doneStepsCount < task.steps.length;
  const canContinueInterrupted =
    !running &&
    !task.inputRequestId &&
    hasUnfinishedSteps &&
    (task.status === "NEEDS_USER" ||
      task.status === "FAILED" ||
      task.status === "CANCELED");
  const dispatching =
    task.origin === "dispatch" &&
    !task.activeEmployeeIds?.length &&
    (task.status === "QUEUED" || task.status === "PLANNING");
  const activeIds = task.activeEmployeeIds?.length
    ? task.activeEmployeeIds
    : task.employeeIds;
  const groupProfiles = task.profiles.filter((p) => activeIds.includes(p.id));
  const shownProfiles = groupProfiles.length ? groupProfiles : task.profiles;
  const messages = resolveGroupMessages(task);

  const memberColor = (senderId?: string) => {
    const profile =
      employees.find(
        (e) => e.id === senderId || `employee_${e.id}` === senderId,
      ) ||
      task.profiles.find(
        (p) => p.id === senderId || `employee_${p.id}` === senderId,
      );
    const colorName =
      profile && "color" in profile ? profile.color : "blue";
    return kindColors[colorName] || kindColors.blue;
  };

  const runControl = async (action: "pause" | "resume" | "stop") => {
    setBusyAction(action);
    try {
      await onControl(task.id, action);
      await detail.refetch();
    } catch (e) {
      message.error((e as Error).message);
    } finally {
      setBusyAction("");
    }
  };

  const runContinue = async () => {
    if (busyAction) return;
    setBusyAction("continue");
    try {
      await api(`${root}/tasks/${task.id}/continue`, "POST", {});
      await Promise.all([
        detail.refetch(),
        queryClient.invalidateQueries({ queryKey: ["employee-tasks", user.id] }),
      ]);
      message.success("已保留已完成成果，从断点继续推进未完成步骤");
    } catch (e) {
      message.error((e as Error).message);
    } finally {
      setBusyAction("");
    }
  };

  const runRate = async (rating: "accept" | "reject") => {
    if (busyAction) return;
    setBusyAction("rating");
    try {
      await api(`${root}/tasks/${encodeURIComponent(task.id)}/rating`, "POST", {
        rating,
      });
      await Promise.all([
        detail.refetch(),
        queryClient.invalidateQueries({ queryKey: ["employee-tasks", user.id] }),
      ]);
      message.success(
        rating === "accept" ? "已采纳本次交付" : "已退回并停用后续复用",
      );
    } catch (e) {
      message.error((e as Error).message);
    } finally {
      setBusyAction("");
    }
  };

  const sendSupplement = async () => {
    if (
      !task.inputRequestId ||
      (!replyText.trim() && !replyAttachments.attachments.length) ||
      sendingReply
    ) {
      return;
    }
    setSendingReply(true);
    setReplyError("");
    try {
      await api(`${root}/tasks/${task.id}/supplement`, "POST", {
        requestId: task.inputRequestId,
        text: replyText.trim(),
        attachmentIds: replyAttachments.attachments.map((f) => f.id),
      });
      setReplyText("");
      setReplyAttachments({ attachments: [] });
      await detail.refetch();
      message.success("已提交补充资料，执行群继续推进");
    } catch (e) {
      setReplyError((e as Error).message);
    } finally {
      setSendingReply(false);
    }
  };

  return (
    <div className="task-group-room">
      <div className="task-group-room-topbar">
        <div className="task-group-room-topbar-left">
          <Button
            type="text"
            size="small"
            icon={<LeftOutlined />}
            onClick={onBack}
          >
            群列表
          </Button>
          <span className="task-group-room-divider" aria-hidden="true" />
          <div className="task-group-room-title">
            <strong title={task.groupName || defaultTaskGroupName(task.goal)}>
              {task.groupName || defaultTaskGroupName(task.goal)}
            </strong>
            <Tag
              color={
                task.status === "DONE"
                  ? "success"
                  : task.status === "NEEDS_USER"
                    ? "warning"
                    : running
                      ? "processing"
                      : undefined
              }
            >
              {task.inputRequestId
                ? "待补充资料"
                : stepStatusLabels[task.status] || task.status}
            </Tag>
          </div>
        </div>
        <div className="task-group-room-controls">
          <span className="task-group-call-counter">
            调用 {task.modelCalls}/{task.maxModelCalls}
          </span>
          {task.tokenLedger && (
            <Tooltip title="点击查看实时 Token 消耗精算账单与降本明细">
              <button
                type="button"
                className={`task-group-actuary-pill${task.tokenLedger.budgetExceeded ? " is-danger" : task.tokenLedger.budgetWarned ? " is-warn" : ""}`}
                onClick={() => setShowActuaryModal(true)}
              >
                <ThunderboltOutlined />
                <span>
                  {formatCompactTokensUi(task.tokenLedger.totalTokens)} · ¥
                  {task.tokenLedger.costRmb.toFixed(2)}
                </span>
                {task.tokenLedger.cacheHitRate > 0 && (
                  <small>缓存 {task.tokenLedger.cacheHitRate}%</small>
                )}
              </button>
            </Tooltip>
          )}
          <Button
            size="small"
            icon={<FolderOpenOutlined />}
            onClick={() => setShowDeliverables(true)}
          >
            交付汇总 ({acceptedFiles.length})
          </Button>
          {canContinueInterrupted && (
            <Button
              type="primary"
              size="small"
              icon={<PlayCircleOutlined />}
              loading={busyAction === "continue"}
              onClick={() => void runContinue()}
            >
              继续推进
            </Button>
          )}
          {!running && (
            <Button
              size="small"
              onClick={() =>
                onQuickCreateInGroup(
                  task.goal,
                  shownProfiles.map((p) => p.id),
                  acceptedFiles,
                )
              }
            >
              原班追派
            </Button>
          )}
          {task.status === "DONE" && task.dispatchInfo && (
            <>
              <Button
                size="small"
                type={task.dispatchInfo.rating === "accept" ? "primary" : "default"}
                loading={busyAction === "rating"}
                onClick={() => void runRate("accept")}
              >
                {task.dispatchInfo.rating === "accept" ? "已采纳" : "采纳"}
              </Button>
              <Button
                size="small"
                danger
                type={task.dispatchInfo.rating === "reject" ? "primary" : "default"}
                loading={busyAction === "rating"}
                onClick={() => void runRate("reject")}
              >
                {task.dispatchInfo.rating === "reject" ? "已停用复用" : "停用复用"}
              </Button>
            </>
          )}
          {running && (
            <>
              <Button
                size="small"
                icon={
                  task.paused ? (
                    <PlayCircleOutlined />
                  ) : (
                    <PauseCircleOutlined />
                  )
                }
                loading={busyAction === "pause" || busyAction === "resume"}
                onClick={() =>
                  void runControl(task.paused ? "resume" : "pause")
                }
              >
                {task.paused ? "继续" : "暂停"}
              </Button>
              <Button
                size="small"
                danger
                icon={<StopOutlined />}
                loading={busyAction === "stop"}
                onClick={() => void runControl("stop")}
              >
                停止
              </Button>
            </>
          )}
        </div>
      </div>

      <div className="task-group-room-subbar">
        <div className="task-group-room-subbar-inner">
          <div className="task-group-member-strip">
            <span className="task-group-member-chip is-orchestrator">
              <RobotOutlined /> 小序
            </span>
            {dispatching ? (
              <span className="task-group-member-chip">正在按需点将拉群…</span>
            ) : (
              shownProfiles.map((p) => (
                <span key={p.id} className="task-group-member-chip">
                  {kindIcons[p.profile.kind]}
                  <span>{p.profile.name}</span>
                  {p.profile.kind === "review" && (
                    <small className="task-group-reviewer-badge">验收</small>
                  )}
                </span>
              ))
            )}
          </div>
          {task.dispatchInfo && (
            <span className="task-group-call-counter">
              {formatDispatchModeLabel(task.dispatchInfo.mode)} ·{" "}
              {formatPlanSourceLabel(task.dispatchInfo.plan)} · 峰值{" "}
              {task.dispatchInfo.peak} · 核验 {task.dispatchInfo.codeChecks}/
              {task.dispatchInfo.modelChecks}
              {task.dispatchInfo.reused > 0
                ? ` · 复用 ${task.dispatchInfo.reused}`
                : ""}
              {task.dispatchInfo.recoveries > 0
                ? ` · 恢复 ${task.dispatchInfo.recoveries}`
                : ""}
            </span>
          )}
          {task.steps.length > 0 && (
            <button
              type="button"
              className="task-group-steps-toggle"
              aria-expanded={stepsExpanded}
              onClick={() => setStepsExpanded((prev) => !prev)}
            >
              <span>
                {task.steps.filter((s) => s.status === "DONE").length}/
                {task.steps.length} 步
              </span>
              {stepsExpanded ? <UpOutlined /> : <DownOutlined />}
            </button>
          )}
        </div>
        {stepsExpanded && task.steps.length > 0 && (
          <div className="task-group-steps-strip">
            {task.steps.map((s: TeamStep, idx: number) => {
              const mName =
                task.members.find((m) => m.id === s.memberId)?.name || "";
              return (
                <div
                  key={s.id}
                  className={`task-group-step-pill is-${s.status.toLowerCase()}`}
                >
                  <span>
                    {idx + 1}. {s.title}
                  </span>
                  <small>
                    {mName} · {stepStatusLabels[s.status] || s.status}
                    {s.auditReason ? ` · ${s.auditReason}` : ""}
                  </small>
                </div>
              );
            })}
          </div>
        )}
      </div>

      <Modal
        open={showDeliverables}
        onCancel={() => setShowDeliverables(false)}
        title={`已验收交付物 (${acceptedArtifacts.length} 项)`}
        width={680}
        footer={
          acceptedFiles.length > 0
            ? [
                <Button key="close" onClick={() => setShowDeliverables(false)}>
                  关闭
                </Button>,
                <Button
                  key="reuse"
                  type="primary"
                  onClick={() => {
                    setShowDeliverables(false);
                    onReuseFiles(acceptedFiles);
                  }}
                >
                  带入新任务
                </Button>,
              ]
            : null
        }
      >
        <div className="task-group-deliverables-modal-body">
          {!acceptedArtifacts.length ? (
            <Empty
              image={Empty.PRESENTED_IMAGE_SIMPLE}
              description="暂无通过质检验收的交付产物"
            />
          ) : (
            acceptedArtifacts.map((art) => (
              <div key={art.id} className="task-group-deliverable-card">
                <div className="task-group-deliverable-card-head">
                  <strong>{art.title}</strong>
                  <Tag color="success">已验收</Tag>
                </div>
                <p className="task-group-deliverable-excerpt">
                  {art.content.slice(0, 360)}
                  {art.content.length > 360 ? "…" : ""}
                </p>
                {art.files.length > 0 && (
                  <div className="task-group-bubble-files">
                    {art.files.map((f) => (
                      <AgentFileLink key={f.id} file={f} />
                    ))}
                  </div>
                )}
              </div>
            ))
          )}
        </div>
      </Modal>

      <div className="task-group-feed">
        <div className="task-group-bubble-row is-user">
          <div className="task-group-bubble is-user">
            <div className="task-group-bubble-meta">
              <strong>你 · 发起需求</strong>
            </div>
            <div className="task-group-bubble-body">{task.goal}</div>
            {task.attachments.length > 0 && (
              <div className="task-group-bubble-files">
                {task.attachments.map((f) => (
                  <AgentFileLink key={f.id} file={f} />
                ))}
              </div>
            )}
          </div>
        </div>

        {messages.map((msg) => {
          const isUser = msg.senderRole === "user";
          const files = (msg.fileIds || [])
            .map((fid) => fileMap.get(fid))
            .filter((f): f is AgentFile => Boolean(f));
          const avatarBg =
            msg.senderRole === "orchestrator"
              ? "#6f86ec"
              : msg.senderRole === "reviewer"
                ? "#3aa696"
                : memberColor(msg.senderId);

          return (
            <div
              key={msg.id}
              className={`task-group-bubble-row${isUser ? " is-user" : ""}`}
            >
              {!isUser && (
                <span
                  className="task-group-sender-avatar"
                  style={{ background: avatarBg }}
                  aria-hidden
                >
                  {msg.senderRole === "orchestrator" ? (
                    <RobotOutlined />
                  ) : msg.senderRole === "reviewer" ? (
                    <AuditOutlined />
                  ) : (
                    kindIcons[(msg.senderKind as EmployeeProfile["kind"]) || "custom"] || (
                      <UserOutlined />
                    )
                  )}
                </span>
              )}
              <div
                className={`task-group-bubble${isUser ? " is-user" : ""} kind-${msg.kind}`}
              >
                <div className="task-group-bubble-meta">
                  <strong>{msg.senderName}</strong>
                  <Tag
                    color={
                      msg.kind === "review_passed" || msg.kind === "group_completed"
                        ? "success"
                        : msg.kind === "review_rejected" ||
                            msg.kind === "needs_input" ||
                            msg.kind === "step_interrupted"
                          ? "warning"
                          : msg.kind === "step_assigned" ||
                              msg.kind === "employees_recruited"
                            ? "processing"
                            : undefined
                    }
                    icon={
                      msg.kind === "review_passed" ? (
                        <CheckCircleOutlined />
                      ) : msg.kind === "review_rejected" ? (
                        <CloseCircleOutlined />
                      ) : msg.kind === "employees_recruited" ? (
                        <PlusOutlined />
                      ) : undefined
                    }
                  >
                    {msg.kind === "needs_input" &&
                    !task.inputRequestId &&
                    msg.text.startsWith("步骤「")
                      ? "执行中断"
                      : roleBadgeLabels[msg.kind]}
                    {msg.attempt && msg.attempt > 1 ? ` · 第${msg.attempt}轮` : ""}
                  </Tag>
                  <time>{new Date(msg.at).toLocaleTimeString()}</time>
                </div>
                <div className="task-group-bubble-body">
                  {renderMessageText(msg.text)}
                </div>
                {files.length > 0 && (
                  <div className="task-group-bubble-files">
                    {files.map((f) => (
                      <AgentFileLink key={f.id} file={f} />
                    ))}
                  </div>
                )}
                {msg.citations && msg.citations.length > 0 && (
                  <div className="task-group-bubble-citations">
                    {msg.citations.map((cite, idx) => (
                      <a
                        key={`${cite.url}-${idx}`}
                        href={cite.url}
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        {cite.consultedOnly ? "查阅：" : "引用："}
                        {cite.title ||
                          (isKnowledgeCitationUrl(cite.url)
                            ? "公司知识库"
                            : cite.url)}
                      </a>
                    ))}
                  </div>
                )}
              </div>
            </div>
          );
        })}

        {running && (
          <div className="task-group-live-status" role="status">
            <Spin size="small" />
            <span>{task.stage || "成员正在群内协作执行…"}</span>
          </div>
        )}

        {canContinueInterrupted && (
          <div className="task-group-followup-bar">
            <span>
              {task.error ? (
                <>
                  执行中断：{task.error}
                  {doneStepsCount > 0
                    ? `（已完成 ${doneStepsCount}/${task.steps.length} 步成果已完整保留）`
                    : ""}
                </>
              ) : (
                <>
                  当前步骤因模型响应超时或服务中断暂停，
                  <strong>无需额外提供资料</strong>
                  {doneStepsCount > 0
                    ? `（已完成 ${doneStepsCount}/${task.steps.length} 步成果已完整保留）`
                    : ""}
                  ，可直接断点继续推进，也可附补充说明后推进。
                </>
              )}
            </span>
            <div style={{ display: "inline-flex", gap: 8, flexShrink: 0 }}>
              {usesUnifiedWorkbenchComposer && (
                <Button
                  size="small"
                  onClick={() =>
                    hub.workbench?.stageEmployeeInput?.({
                      mode: "group-reply",
                      replyTo: {
                        taskId: task.id,
                        title: task.groupName || defaultTaskGroupName(task.goal),
                      },
                      focus: true,
                    })
                  }
                >
                  附说明推进
                </Button>
              )}
              <Button
                type="primary"
                size="small"
                icon={<PlayCircleOutlined />}
                loading={busyAction === "continue"}
                onClick={() => void runContinue()}
              >
                继续推进未完成步骤
              </Button>
            </div>
          </div>
        )}

        {task.inputRequestId && usesUnifiedWorkbenchComposer && (
          <div className="task-group-followup-bar">
            <span>当前任务等待你补充说明或素材，可在中栏输入框直接提交</span>
            <Button
              type="primary"
              size="small"
              onClick={() =>
                hub.workbench?.stageEmployeeInput?.({
                  mode: "group-reply",
                  replyTo: {
                    taskId: task.id,
                    requestId: task.inputRequestId!,
                    title: task.groupName || defaultTaskGroupName(task.goal),
                  },
                  focus: true,
                })
              }
            >
              在中栏补充资料
            </Button>
          </div>
        )}
      </div>

      {task.inputRequestId && !usesUnifiedWorkbenchComposer ? (
        <div className="task-group-reply-box">
          <Input.TextArea
            aria-label="群内补充资料"
            placeholder="在群内补充说明或上传缺失素材，小序将通知对应员工接力继续…"
            value={replyText}
            maxLength={8000}
            autoSize={{ minRows: 2, maxRows: 5 }}
            disabled={sendingReply}
            onChange={(e) => setReplyText(e.target.value)}
            onKeyDown={(e) => {
              if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
                e.preventDefault();
                void sendSupplement();
              }
            }}
          />
          <AgentComposer
            value={replyAttachments}
            change={setReplyAttachments}
            disabled={sendingReply}
            uploads={attachmentUploads}
            folderTriggerRef={folderUploadTrigger}
            actions={
              <Button
                type="primary"
                size="small"
                icon={<SendOutlined />}
                loading={sendingReply}
                disabled={
                  attachmentUploads.uploading ||
                  (!replyText.trim() && !replyAttachments.attachments.length)
                }
                onClick={() => void sendSupplement()}
              >
                发送并续跑
              </Button>
            }
          />
          {replyError && <Alert type="error" title={replyError} />}
        </div>
      ) : null}
      {task.tokenLedger && (
        <Modal
          open={showActuaryModal}
          onCancel={() => setShowActuaryModal(false)}
          footer={null}
          width={680}
          title="Token 消耗精算账单 · 实时监控"
        >
          <div className="actuary-modal-body">
            <div className="actuary-route-banner">
              <Tag color="geekblue">
                {routeModeLabels[task.tokenLedger.recommendedRoute] ||
                  "智能分级路由"}
              </Tag>
              <span>{task.tokenLedger.routeReason}</span>
            </div>
            <div className="employee-growth-metrics">
              <div className="employee-growth-metric">
                <span>总消耗 Tokens</span>
                <strong>{formatCompactTokensUi(task.tokenLedger.totalTokens)}</strong>
              </div>
              <div className="employee-growth-metric">
                <span>估算 / 实付费用</span>
                <strong>¥{task.tokenLedger.costRmb.toFixed(3)}</strong>
              </div>
              <div className="employee-growth-metric">
                <span>Prompt Cache 命中</span>
                <strong>{task.tokenLedger.cacheHitRate}%</strong>
              </div>
              <div className="employee-growth-metric">
                <span>精算策略已省</span>
                <strong>¥{task.tokenLedger.estimatedSavedRmb.toFixed(2)}</strong>
              </div>
            </div>
            <div className="actuary-budget-bar">
              <div className="actuary-budget-head">
                <span>任务预算护栏</span>
                <small>
                  ¥{task.tokenLedger.costRmb.toFixed(3)} / ¥
                  {task.tokenLedger.budgetLimitRmb.toFixed(2)}
                </small>
              </div>
              <Progress
                percent={Math.min(
                  100,
                  Math.round(
                    (task.tokenLedger.costRmb /
                      Math.max(0.01, task.tokenLedger.budgetLimitRmb)) *
                      100,
                  ),
                )}
                size="small"
                status={
                  task.tokenLedger.budgetExceeded
                    ? "exception"
                    : task.tokenLedger.budgetWarned
                      ? "active"
                      : "normal"
                }
              />
            </div>
            <div className="actuary-saving-pills">
              <Tag>本机静默执行 {task.tokenLedger.localSilentJobs} 次</Tag>
              <Tag>0 Token 代码初审拦截 {task.tokenLedger.codeRefereeBlocked} 次</Tag>
              <Tag>级联自动升档 {task.tokenLedger.cascadeEscalations} 次</Tag>
              <Tag>
                上下文折叠{" "}
                {formatCompactTokensUi(task.tokenLedger.contextFoldedChars)} 字
              </Tag>
              <Tag color={task.tokenLedger.reworkCostRmb > 0 ? "orange" : "green"}>
                返工耗费 ¥{task.tokenLedger.reworkCostRmb.toFixed(3)}
              </Tag>
            </div>
            <div className="actuary-section">
              <h4>分环节拆解</h4>
              <div className="actuary-breakdown-grid">
                {(
                  ["plan", "knowledge", "execute", "review", "rework"] as const
                ).map((k) => {
                  const b = task.tokenLedger!.byPurpose[k];
                  const pct =
                    task.tokenLedger!.totalTokens > 0
                      ? Math.round(
                          (b.totalTokens / task.tokenLedger!.totalTokens) * 100,
                        )
                      : 0;
                  return (
                    <div key={k} className="actuary-breakdown-row">
                      <span>{purposeLabelsUi[k]}</span>
                      <strong>
                        {formatCompactTokensUi(b.totalTokens)} ({pct}%)
                      </strong>
                      <small>
                        ¥{b.costRmb.toFixed(3)} · {b.calls}次
                      </small>
                    </div>
                  );
                })}
              </div>
            </div>
            {task.tokenLedger.byModel.length > 0 && (
              <div className="actuary-section">
                <h4>分模型明细</h4>
                <div className="actuary-table">
                  {task.tokenLedger.byModel.map((m) => (
                    <div key={m.model} className="actuary-table-row">
                      <span title={m.model}>{m.model}</span>
                      <small>
                        入 {formatCompactTokensUi(m.inputTokens)} / 出{" "}
                        {formatCompactTokensUi(m.outputTokens)}
                        {m.reasoningTokens > 0
                          ? `（思 ${formatCompactTokensUi(m.reasoningTokens)}）`
                          : ""}
                      </small>
                      <strong>¥{m.costRmb.toFixed(3)}</strong>
                    </div>
                  ))}
                </div>
              </div>
            )}
            {task.tokenLedger.byEmployee.length > 0 && (
              <div className="actuary-section">
                <h4>分员工消耗</h4>
                <div className="actuary-table">
                  {task.tokenLedger.byEmployee.map((e) => (
                    <div key={e.memberId} className="actuary-table-row">
                      <span>{e.memberName}</span>
                      <small>
                        {formatCompactTokensUi(e.totalTokens)} Tokens · {e.calls}次
                        {e.reworkCostRmb > 0
                          ? `（返工 ¥${e.reworkCostRmb.toFixed(3)}）`
                          : ""}
                      </small>
                      <strong>¥{e.costRmb.toFixed(3)}</strong>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </Modal>
      )}
    </div>
  );
}
