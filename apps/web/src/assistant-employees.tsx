import { EmployeeWorkflowLibrary } from "./employee-workflow-library";
import { useEmployeeReviewMode } from "./use-employee-review-mode";
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import {
  Alert,
  App,
  Button,
  Checkbox,
  Collapse,
  Empty,
  Input,
  InputNumber,
  Modal,
  Popconfirm,
  Select,
  Segmented,
  Spin,
  Switch,
  Tag,
  Tooltip,
} from "antd";
import {
  ApartmentOutlined,
  AuditOutlined,
  CameraOutlined,
  DeleteOutlined,
  DownOutlined,
  EditOutlined,
  FileMarkdownOutlined,
  LoadingOutlined,
  LeftOutlined,
  LockOutlined,
  PlusOutlined,
  RightOutlined,
  RocketOutlined,
  SearchOutlined,
  SendOutlined,
  SettingOutlined,
  TeamOutlined,
  ThunderboltOutlined,
  UserOutlined,
  VideoCameraOutlined,
} from "@ant-design/icons";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { api } from "./api";
import type { AgentActivity, EmployeeAgentStatus, SubscriptionEngine } from "./subscription-router";
import { useUser } from "./shared";
import { useAssistantHub } from "./assistant-hub-context";
import { WorkspaceDualSidebar } from "./workspace-dual-rail";
import {
  defaultKnowledgeCategory,
  getKnowledgeCategoryTone,
  knowledgeCategoryNames,
  type KnowledgeDirectory,
} from "../../../packages/contracts/src/assistant-knowledge";
import type { DesktopState } from "../../../packages/contracts/src/assistant-desktop";
import {
  canPickLocalFolder,
  formatLocalAccelSummary,
  injectPickedLocalFolder,
  pickDesktopLocalFolder,
} from "./desktop-client";
import {
  AgentComposer,
  AgentFileLink,
  useAgentAttachmentUpload,
  type AgentOptions,
} from "./assistant-agent-panel";
import { AgentFileBridgeButtons } from "./workspace-file-bridge";
import { ArtifactCard, teamActive } from "./assistant-team-panel";
import { defaultTaskGroupName } from "../../../packages/contracts/src/assistant-team";
import {
  formatDispatchModeLabel,
  formatEmployeeCharges,
  formatPlanSourceLabel,
} from "./assistant-employee-board-model";
import { AssistantEmployeeBoard } from "./assistant-employee-board";
import { TaskGroupListView, TaskGroupRoomView } from "./assistant-task-group";
import { EvolutionLabModal } from "./assistant-evolution-lab";
import { SkillMarkdownView } from "./skill-markdown-view";
import {
  agentCallableCliCommands,
  defaultCliCommandsForEmployeeKind,
  resolveEffectiveEmployeeCliPolicy,
} from "../../../packages/contracts/src/workspace-cli";
import {
  employeeKindLabels,
  employeeSampleRetouchGoal,
  employeeReuseRetouchGoal, employeeInspectionGoal, isRetouchPreset, employeeBatchPrefix,
  employeeWritingTemplates,
  employeeKinds,
  employeeTemplate,
  employeeProfileSchema,
  maxEmployeesPerTask,
  type ActuaryAuditReport,
  type Employee,
  type EmployeeDirectory,
  type EmployeeCatalog,
  type EmployeeLesson,
  type EmployeeLocalSkill,
  type EmployeeModelPolicy,
  type EmployeeProfile,
  employeeReviewOptions,
  type EmployeeTask,
  type EmployeeSkillDocument,
  type EmployeeSkillsApplied,
} from "../../../packages/contracts/src/assistant-employees";
import type { AgentFile } from "../../../packages/contracts/src/assistant-agent";
import "./assistant-employees.css";

export function EmployeeDirectPresets({
  employee, goal, files, onFill, imageHint,
}: {
  employee: Employee;
  goal: string;
  files: readonly Pick<AgentFile, "mime">[];
  onFill: (text: string) => void;
  imageHint?: string;
}) {
  if (["writing","research","custom"].includes(employee.kind) && !goal && !files.length)
    return <div className="employee-direct-presets">
      {employee.maxSteps >= 2 && <Button size="small" onClick={() => onFill(employeeBatchPrefix + "\n")}>逐项执行</Button>}
      {employee.kind === "writing" && employeeWritingTemplates.map((template) => (
        <Button size="small" key={template.title} onClick={() => onFill(template.prefix + "\n")}>
          {template.title}
        </Button>
      ))}
    </div>;
  if (goal.startsWith(employeeBatchPrefix)) return <small>第一行写共同要求，随后每行一个独立对象，支持 2–{employee.maxSteps} 项纯文字或研究任务。</small>;
  if (employee.kind !== "image" || (goal && !isRetouchPreset(goal.trim()) && goal.trim() !== employeeInspectionGoal)) return null;
  const limit = Math.min(6, employee.maxSteps);
  const imagesOnly = files.length && files.every((file) => file.mime.startsWith("image/"));
  const hint = imageHint || (!imagesOnly || files.length < 2 || files.length > limit
    ? "精修需 2 至 " + limit + " 张独立原图" : "");
  return <div className="employee-direct-presets">
    {!goal && <>
      <Button size="small" disabled={!imagesOnly} onClick={() => onFill(employeeInspectionGoal)}>素材体检</Button>
      {limit >= 2 && <>
        <Button size="small" disabled={Boolean(hint)} onClick={() => onFill(employeeSampleRetouchGoal)}>逐张精修 · 先验首图</Button>
        <Button size="small" disabled={Boolean(hint)} onClick={() => onFill(employeeReuseRetouchGoal)}>优先复用成品</Button>
      </>}
    </>}
    <span>{goal.trim() === employeeInspectionGoal ? "服务器直接检查文件，严格或仅终审模式另有模型验收。" :
      hint || (goal ? "保持模板原文。智能验收按组试修，模型验收可能收费。" : "每张原图独立出图，模型验收可能收费。")}</span>
  </div>;
}

const root = "/my-workspace/assistant/employees";
const directoryEntry = "directory";
const boardEntry = "board";
const groupsEntry = "groups";
const knowledgeEntry = "knowledge";
const groupRoomPrefix = "group:";
const sceneAvatarLimit = 18;
const directoryPageSize = 15;
const taskPageSize = 30;
const directoryKey = (id: string) => ["assistant-employees", id];
const tasksKey = (id: string) => ["employee-tasks", id];
const icons: Record<EmployeeProfile["kind"], ReactNode> = {
  image: <CameraOutlined />,
  video: <VideoCameraOutlined />,
  review: <AuditOutlined />,
  writing: <EditOutlined />,
  research: <SearchOutlined />,
  custom: <UserOutlined />,
};
const colors = {
  blue: "#9baaff",
  purple: "#c5a3ed",
  teal: "#8acfc3",
  amber: "#ddc18e",
  rose: "#dea5bb",
  gray: "#aeb5c5",
};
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

/** 将单个在职 AI 员工的工作模型切回自动智能路由（优先走个人订阅主通道）。 */
export async function switchEmployeeToSmartRoute(emp: Employee): Promise<void> {
  const baseProfile = Object.fromEntries(
    Object.keys(employeeProfileSchema.shape).map((k) => [
      k,
      emp[k as keyof Employee],
    ]),
  );
  const parsed = employeeProfileSchema.safeParse({
    ...baseProfile,
    knowledge: "",
    workModel: { mode: "auto", modelIds: [] },
  });
  if (!parsed.success) {
    throw new Error(`员工「${emp.name}」配置校验未通过，请进入编辑页手动切换`);
  }
  await api(root, "POST", {
    id: emp.id,
    version: emp.version,
    profile: parsed.data,
  });
}
export function useEmployeeDirectory(
  enabled = true,
  refetchInterval: number | false = 15000,
) {
  const user = useUser();
  return useQuery({
    queryKey: directoryKey(user.id),
    enabled,
    queryFn: async () => (await api(root)).data as EmployeeDirectory,
    staleTime: 10000,
    refetchInterval:
      enabled && refetchInterval !== false
        ? (query) =>
            (query.state.data?.employees?.length || 0) > sceneAvatarLimit
              ? Math.max(refetchInterval, 45000)
              : refetchInterval
        : false,
  });
}
function EmployeeAvatar({
  employee,
}: {
  employee: Pick<EmployeeProfile, "color" | "kind">;
}) {
  return (
    <span
      className="employee-avatar"
      style={{ "--employee-color": colors[employee.color] } as CSSProperties}
    >
      {icons[employee.kind]}
    </span>
  );
}

function matchesEmployee(query: string, name: string, kindLabel = "") {
  return `${name} ${kindLabel}`
    .toLowerCase()
    .includes(query.trim().toLowerCase());
}

const employeeOptionSearch = {
  filterOption: (
    query: string,
    option?: { label: string; kindLabel?: string },
  ) => !!option && matchesEmployee(query, option.label, option.kindLabel),
};

function EmployeeListPager({
  label,
  page,
  pages,
  onChange,
}: {
  label: string;
  page: number;
  pages: number;
  onChange: (page: number) => void;
}) {
  if (pages <= 1) return null;
  return (
    <div className="employee-list-pager" role="group" aria-label={label}>
      <Button
        size="small"
        icon={<LeftOutlined />}
        aria-label="上一页"
        disabled={page === 1}
        onClick={() => onChange(page - 1)}
      />
      <span>
        {page} / {pages}
      </span>
      <Button
        size="small"
        icon={<RightOutlined />}
        aria-label="下一页"
        disabled={page === pages}
        onClick={() => onChange(page + 1)}
      />
    </div>
  );
}

export function EmployeeStrip() {
  const hub = useAssistantHub();
  const query = useEmployeeDirectory(hub.allowed);
  if (!hub.allowed || !hub.workbench) return null;
  const employees = (query.data?.employees || []).filter((e) => !e.archived);
  return (
    <section
      className="workspace-employee-strip"
      data-world-ui
      aria-label="AI 员工列表"
    >
      <div className="employee-strip-heading">
        <span className="employee-strip-title">
          AI 员工 <small>{employees.length || ""}</small>
        </span>
        {employees.length > sceneAvatarLimit && (
          <button
            className="employee-strip-dispatch"
            type="button"
            onClick={() => hub.workbench?.openEmployee(directoryEntry)}
          >
            全部员工
          </button>
        )}
        <button
          className="employee-strip-dispatch"
          type="button"
          onClick={() => hub.workbench?.openEmployee()}
        >
          执行群
        </button>
        <button
          type="button"
          className="employee-strip-add"
          aria-label="新建 AI 员工"
          title="新建员工"
          onClick={() => hub.workbench?.openEmployee("new")}
        >
          <PlusOutlined />
        </button>
      </div>
      {query.error ? (
        <button
          className="employee-load-retry"
          onClick={() => void query.refetch()}
        >
          加载失败，重试
        </button>
      ) : (
        <div className="employee-avatar-grid">
          {employees.slice(0, sceneAvatarLimit).map((e) => (
            <Tooltip
              key={e.id}
              title={`${e.name} · ${e.activeTasks ? `执行中 ${e.activeTasks}` : !e.accepting ? "暂停接单" : "空闲"}${e.queuedTasks ? ` · 排队 ${e.queuedTasks}` : ""}`}
            >
              <button
                type="button"
                className="employee-entry"
                aria-label={`打开员工：${e.name}`}
                onClick={() => hub.workbench?.openEmployee(e.id)}
              >
                <EmployeeAvatar employee={e} />
                <i
                  className="employee-status-dot"
                  data-status={
                    e.activeTasks ? "busy" : !e.accepting ? "paused" : "idle"
                  }
                />
                <span className="employee-entry-name">{e.name}</span>
              </button>
            </Tooltip>
          ))}
          {!employees.length && !query.isLoading && (
            <button
              type="button"
              className="employee-empty-entry"
              onClick={() => hub.workbench?.openEmployee("new")}
            >
              <PlusOutlined /> 添加第一位员工
            </button>
          )}
          {query.isLoading && <Spin size="small" />}
        </div>
      )}
    </section>
  );
}

function ModelPolicy({
  title,
  value,
  change,
  models,
}: {
  title: string;
  value: EmployeeModelPolicy;
  change: (v: EmployeeModelPolicy) => void;
  models: { id: string; name: string; model: string }[];
}) {
  const options = models.map((m) => ({
    value: m.id,
    label: `${m.name} · ${m.model}`,
  }));
  for (const id of value.modelIds)
    if (!options.some((o) => o.value === id))
      options.push({ value: id, label: "原型号当前不可用，请重新选择" });
  return (
    <fieldset className="employee-model-field">
      <legend>{title}</legend>
      <Select
        aria-label={`${title}策略`}
        value={value.mode}
        options={[
          { value: "auto", label: "自动匹配" },
          { value: "fixed", label: "固定型号" },
          { value: "candidates", label: "限定候选" },
          { value: "fallback", label: "主用 / 备用" },
        ]}
        onChange={(mode) =>
          change({
            mode,
            modelIds:
              mode === "auto"
                ? []
                : mode === "fixed"
                  ? value.modelIds.slice(0, 1)
                  : value.modelIds,
          })
        }
      />
      {value.mode !== "auto" && (
        <Select
          aria-label={`${title}型号`}
          mode={value.mode === "fixed" ? undefined : "multiple"}
          maxCount={4}
          showSearch
          optionFilterProp="label"
          placeholder={
            value.mode === "fixed" ? "选择一个型号" : "按顺序选择 2–4 个型号"
          }
          value={value.mode === "fixed" ? value.modelIds[0] : value.modelIds}
          options={options}
          onChange={(selected) =>
            change({
              ...value,
              modelIds: Array.isArray(selected) ? selected : [selected],
            })
          }
        />
      )}
    </fieldset>
  );
}
function EmployeeEditor({
  employee,
  catalog,
  saved,
}: {
  employee?: Employee;
  catalog?: EmployeeCatalog;
  saved: (id: string) => void;
}) {
  const user = useUser(),
    client = useQueryClient(),
    { message } = App.useApp();
  const [draft, setDraft] = useState<EmployeeProfile>(() =>
    employee
      ? employeeProfileSchema.parse(
          Object.fromEntries(
            Object.keys(employeeProfileSchema.shape).map((k) => [
              k,
              employee[k as keyof Employee],
            ]),
          ),
        )
      : employeeTemplate("image"),
  );
  const [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const [skillOpen, setSkillOpen] = useState(false),
    [skillPreview, setSkillPreview] = useState(false),
    [skillId, setSkillId] = useState<string>();
  const [newLessonRule, setNewLessonRule] = useState(""),
    [lessonBusy, setLessonBusy] = useState(false);
  const [newSkillName, setNewSkillName] = useState(""),
    [newSkillKind, setNewSkillKind] = useState<
      "silent_data_batch" | "retouch_batch" | "video_edit_batch"
    >("silent_data_batch"),
    [newSkillHint, setNewSkillHint] = useState(""),
    [localSkillBusy, setLocalSkillBusy] = useState(false);
  const localSkillKindLabels: Record<EmployeeLocalSkill["scriptKind"], string> = {
    silent_data_batch: "本机静默表格/文件",
    retouch_batch: "本机批量精修",
    video_edit_batch: "本机批量剪辑",
  };
  const submitLocalSkill = async () => {
    if (!employee) return;
    if (newSkillName.trim().length < 2 || newSkillHint.trim().length < 2) {
      message.warning("请填写技能名称与触发场景说明");
      return;
    }
    setLocalSkillBusy(true);
    try {
      const res = await api(`${root}/${employee.id}/local-skills`, "POST", {
        name: newSkillName.trim(),
        scriptKind: newSkillKind,
        triggerHint: newSkillHint.trim(),
        params: {},
      });
      const updated = (res.data as { localSkills: EmployeeLocalSkill[] })
        .localSkills;
      version.current += 1;
      update("localSkills", updated);
      setNewSkillName("");
      setNewSkillHint("");
      message.success("已固化为本机零 Token 静默技能");
      await refresh();
    } catch (e) {
      message.error(e instanceof Error ? e.message : "固化本机技能失败");
    } finally {
      setLocalSkillBusy(false);
    }
  };
  const removeLocalSkill = async (skillId: string) => {
    if (!employee) return;
    setLocalSkillBusy(true);
    try {
      const res = await api(
        `${root}/${employee.id}/local-skills/${encodeURIComponent(skillId)}/delete`,
        "POST",
        {},
      );
      const updated = (res.data as { localSkills: EmployeeLocalSkill[] })
        .localSkills;
      version.current += 1;
      update("localSkills", updated);
      message.success("已移除该本机技能");
      await refresh();
    } catch (e) {
      message.error(e instanceof Error ? e.message : "移除本机技能失败");
    } finally {
      setLocalSkillBusy(false);
    }
  };
  const lessonSourceLabels: Record<EmployeeLesson["source"], string> = {
    owner_feedback: "老板纠偏",
    review_reject: "质检复盘",
    manual: "人工带教",
    benchmark: "标杆固化",
  };
  const submitLesson = async () => {
    if (!employee) return;
    const cleaned = newLessonRule.trim();
    if (cleaned.length < 2) {
      message.warning("请至少输入两个字的规范或避坑要求");
      return;
    }
    setLessonBusy(true);
    try {
      const res = await api(`${root}/${employee.id}/lessons`, "POST", {
        rule: cleaned,
        pinned: true,
        source: "manual",
      });
      const updated = (res.data as { lessons: EmployeeLesson[] }).lessons;
      version.current += 1;
      update("lessons", updated);
      setNewLessonRule("");
      message.success("已记为该员工永久红线，新任务自动生效");
      await refresh();
    } catch (e) {
      message.error(e instanceof Error ? e.message : "添加带教规范失败");
    } finally {
      setLessonBusy(false);
    }
  };
  const togglePinLesson = async (lessonId: string) => {
    if (!employee) return;
    setLessonBusy(true);
    try {
      const res = await api(
        `${root}/${employee.id}/lessons/${encodeURIComponent(lessonId)}/toggle-pin`,
        "POST",
        {},
      );
      const updated = (res.data as { lessons: EmployeeLesson[] }).lessons;
      version.current += 1;
      update("lessons", updated);
      await refresh();
    } catch (e) {
      message.error(e instanceof Error ? e.message : "更新置顶状态失败");
    } finally {
      setLessonBusy(false);
    }
  };
  const removeLesson = async (lessonId: string) => {
    if (!employee) return;
    setLessonBusy(true);
    try {
      const res = await api(
        `${root}/${employee.id}/lessons/${encodeURIComponent(lessonId)}/delete`,
        "POST",
        {},
      );
      const updated = (res.data as { lessons: EmployeeLesson[] }).lessons;
      version.current += 1;
      update("lessons", updated);
      message.success("已移除该条错题本守则");
      await refresh();
    } catch (e) {
      message.error(e instanceof Error ? e.message : "移除守则失败");
    } finally {
      setLessonBusy(false);
    }
  };
  const skillInput = useRef<HTMLInputElement>(null);
  const skills = useQuery({
    queryKey: ["employee-skills", user.id],
    enabled: skillOpen,
    queryFn: async () =>
      (await api(`${root}/skills`)).data as EmployeeSkillDocument[],
    staleTime: 60000,
  });
  const exportSkill = () => {
    const url = URL.createObjectURL(
      new Blob([draft.skill], { type: "text/markdown;charset=utf-8" }),
    );
    const link = document.createElement("a");
    link.href = url;
    link.download = `${draft.name.replace(/[\\/:*?"<>|]/g, "_") || "employee"}-SKILL.md`;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  const version = useRef(employee?.version || 0),
    id = useRef(employee?.id || crypto.randomUUID());
  const update = <K extends keyof EmployeeProfile>(
    key: K,
    value: EmployeeProfile[K],
  ) => setDraft((d) => ({ ...d, [key]: value }));
  const refresh = async () => {
    await client.invalidateQueries({ queryKey: directoryKey(user.id) });
  };
  const save = async () => {
    const parsed = employeeProfileSchema.safeParse({ ...draft, knowledge: "" });
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message || "请检查员工配置");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const result = (
        await api(root, "POST", {
          id: id.current,
          version: version.current,
          profile: parsed.data,
        })
      ).data as Employee;
      version.current = result.version;
      await refresh();
      saved(result.id);
      message.success("员工配置已保存，新任务使用新配置");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const archive = async () => {
    if (!employee) return;
    setBusy(true);
    setError("");
    try {
      const result = (
        await api(`${root}/${employee.id}/archive`, "POST", {
          version: version.current,
          archived: !employee.archived,
        })
      ).data as Employee;
      version.current = result.version;
      await refresh();
      saved("");
      message.success(
        employee.archived ? "员工已恢复" : "员工已归档，历史任务仍保留",
      );
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="employee-editor">
      <div className="employee-form-row">
        <label>
          称呼
          <Input
            aria-label="员工称呼"
            maxLength={30}
            value={draft.name}
            onChange={(e) => update("name", e.target.value)}
          />
        </label>
        <label>
          岗位
          <Select
            aria-label="员工岗位"
            value={draft.kind}
            options={employeeKinds.map((k) => ({
              value: k,
              label: employeeKindLabels[k],
            }))}
            onChange={(kind) =>
              employee ? update("kind", kind) : setDraft(employeeTemplate(kind))
            }
          />
        </label>
      </div>
      <label>
        工作职责
        <Input.TextArea
          aria-label="员工工作职责"
          autoSize={{ minRows: 3, maxRows: 7 }}
          maxLength={3000}
          value={draft.instructions}
          onChange={(e) => update("instructions", e.target.value)}
        />
      </label>
      <label>
        验收标准
        <Input.TextArea
          aria-label="员工验收标准"
          autoSize={{ minRows: 2, maxRows: 5 }}
          maxLength={3000}
          value={draft.acceptance}
          onChange={(e) => update("acceptance", e.target.value)}
        />
      </label>
      <div className="employee-switches">
        <label>
          <Switch
            size="small"
            checked={draft.allowDispatch}
            onChange={(v) => update("allowDispatch", v)}
            aria-label="允许小序派单"
          />
          允许小序派单
        </label>
        <label>
          <Switch
            size="small"
            checked={draft.accepting}
            onChange={(v) => update("accepting", v)}
            aria-label="接受新任务"
          />
          接受新任务
        </label>
      </div>
      <Collapse
        ghost
        defaultActiveKey={employee ? ["cultivation"] : []}
        onChange={(keys) => setSkillOpen(keys.includes("knowledge"))}
        items={[
          ...(employee
            ? [
                {
                  key: "cultivation",
                  label: `自我修养 · 成长与错题本 (${draft.lessons?.length || 0})`,
                  children: (
                    <div className="employee-cultivation-panel">
                      <div className="employee-growth-metrics">
                        <div className="employee-growth-metric">
                          <span>累计通过</span>
                          <strong>{employee.growthStats?.completedSteps ?? 0}</strong>
                        </div>
                        <div className="employee-growth-metric">
                          <span>一次通过率</span>
                          <strong>
                            {employee.growthStats?.completedSteps
                              ? `${employee.growthStats.firstPassRate}%`
                              : "—"}
                          </strong>
                        </div>
                        <div className="employee-growth-metric">
                          <span>质检返工</span>
                          <strong>{employee.growthStats?.reworkCount ?? 0}</strong>
                        </div>
                        <div className="employee-growth-metric">
                          <span>沉淀守则</span>
                          <strong>{draft.lessons?.length || 0}</strong>
                        </div>
                      </div>
                      <div className="employee-lesson-composer">
                        <Input
                          size="small"
                          maxLength={240}
                          disabled={lessonBusy}
                          value={newLessonRule}
                          onChange={(e) => setNewLessonRule(e.target.value)}
                          onPressEnter={() => void submitLesson()}
                          placeholder="一键带教：输入永久红线或避坑规范（如：棚拍深色鞋必须走无损融合，严禁切鞋底）"
                        />
                        <Button
                          size="small"
                          type="primary"
                          loading={lessonBusy}
                          disabled={!newLessonRule.trim()}
                          onClick={() => void submitLesson()}
                        >
                          记为红线
                        </Button>
                      </div>
                      <p className="employee-note">
                        老板在任务中纠偏或质检打回后成功修改，系统会自动沉淀经验到此处；每次接单自动召回最相关的置顶红线与避坑守则。
                      </p>
                      {draft.lessons && draft.lessons.length > 0 ? (
                        <div className="employee-lesson-list">
                          {draft.lessons.map((lesson) => (
                            <div
                              key={lesson.id}
                              className={`employee-lesson-item${lesson.pinned ? " is-pinned" : ""}`}
                            >
                              <div className="employee-lesson-body">
                                <div className="employee-lesson-meta">
                                  {lesson.pinned && (
                                    <Tag color="gold" className="employee-lesson-tag">
                                      置顶红线
                                    </Tag>
                                  )}
                                  <Tag className="employee-lesson-tag">
                                    {lessonSourceLabels[lesson.source] || "经验"}
                                  </Tag>
                                  {lesson.hitCount > 0 && (
                                    <small>已生效 {lesson.hitCount} 次</small>
                                  )}
                                </div>
                                <p>{lesson.rule}</p>
                              </div>
                              <div className="employee-lesson-actions">
                                <Button
                                  size="small"
                                  type="text"
                                  disabled={lessonBusy}
                                  onClick={() => void togglePinLesson(lesson.id)}
                                >
                                  {lesson.pinned ? "取消置顶" : "置顶"}
                                </Button>
                                <Button
                                  size="small"
                                  type="text"
                                  danger
                                  disabled={lessonBusy}
                                  onClick={() => void removeLesson(lesson.id)}
                                >
                                  删除
                                </Button>
                              </div>
                            </div>
                          ))}
                        </div>
                      ) : (
                        <p className="employee-note">
                          暂无沉淀守则。可通过上方输入框直接带教，或在任务协作中通过纠偏/质检复盘自动积累。
                        </p>
                      )}
                    </div>
                  ),
                },
                {
                  key: "actuary",
                  label: `Token 精算 · ROI 与本机零费技能 (${draft.localSkills?.length || 0})`,
                  children: (
                    <div className="employee-cultivation-panel">
                      <div className="employee-growth-metrics">
                        <div className="employee-growth-metric">
                          <span>30天总花费</span>
                          <strong>
                            ¥{(employee.costStats?.totalCostRmb ?? 0).toFixed(2)}
                          </strong>
                        </div>
                        <div className="employee-growth-metric">
                          <span>单次均价</span>
                          <strong>
                            ¥{(employee.costStats?.avgCostPerRunRmb ?? 0).toFixed(2)}
                          </strong>
                        </div>
                        <div className="employee-growth-metric">
                          <span>缓存命中率</span>
                          <strong>
                            {employee.costStats?.totalTokens
                              ? `${employee.costStats.cacheHitRate}%`
                              : "—"}
                          </strong>
                        </div>
                        <div className="employee-growth-metric">
                          <span>返工浪费占比</span>
                          <strong>
                            {employee.costStats?.totalCostRmb
                              ? `${employee.costStats.reworkWasteRate}%`
                              : "0%"}
                          </strong>
                        </div>
                      </div>
                      {employee.costStats?.paretoTip && (
                        <div className="actuary-pareto-tip">
                          <ThunderboltOutlined />
                          <span>{employee.costStats.paretoTip}</span>
                        </div>
                      )}
                      <div className="actuary-local-skill-form">
                        <Input
                          size="small"
                          maxLength={60}
                          disabled={localSkillBusy}
                          value={newSkillName}
                          onChange={(e) => setNewSkillName(e.target.value)}
                          placeholder="固化高频本机零费技能名（如：每日销售表合并去重）"
                        />
                        <Select
                          size="small"
                          disabled={localSkillBusy}
                          value={newSkillKind}
                          onChange={(v) => setNewSkillKind(v)}
                          options={[
                            { value: "silent_data_batch", label: "本机静默表格/文件" },
                            { value: "retouch_batch", label: "本机批量精修" },
                            { value: "video_edit_batch", label: "本机批量剪辑" },
                          ]}
                        />
                        <Input
                          size="small"
                          maxLength={160}
                          disabled={localSkillBusy}
                          value={newSkillHint}
                          onChange={(e) => setNewSkillHint(e.target.value)}
                          placeholder="触发场景说明（如：收到本机销售报表文件夹时直接零Token去重汇总）"
                        />
                        <Button
                          size="small"
                          type="primary"
                          loading={localSkillBusy}
                          disabled={!newSkillName.trim() || !newSkillHint.trim()}
                          onClick={() => void submitLocalSkill()}
                        >
                          固化本机技能
                        </Button>
                      </div>
                      {draft.localSkills && draft.localSkills.length > 0 ? (
                        <div className="employee-lesson-list">
                          {draft.localSkills.map((sk) => (
                            <div key={sk.id} className="employee-lesson-item">
                              <div className="employee-lesson-body">
                                <div className="employee-lesson-meta">
                                  <Tag color="cyan" className="employee-lesson-tag">
                                    {localSkillKindLabels[sk.scriptKind] || sk.scriptKind}
                                  </Tag>
                                  <strong>{sk.name}</strong>
                                </div>
                                <p>{sk.triggerHint}</p>
                              </div>
                              <div className="employee-lesson-actions">
                                <Button
                                  size="small"
                                  type="text"
                                  danger
                                  disabled={localSkillBusy}
                                  onClick={() => void removeLocalSkill(sk.id)}
                                >
                                  删除
                                </Button>
                              </div>
                            </div>
                          ))}
                        </div>
                      ) : (
                        <p className="employee-note">
                          可将高频批处理（表格清洗、目录盘点、固定规格精修/剪辑）固化为本机零 Token 静默技能，小序派单时优先直跑。
                        </p>
                      )}
                    </div>
                  ),
                },
                {
                  key: "cli",
                  label: (() => {
                    const eff = resolveEffectiveEmployeeCliPolicy(draft);
                    return `CLI 命令权限（${eff.enabled ? `允许 ${eff.allowedCommands.length} 条` : "已关闭"}）`;
                  })(),
                  children: (() => {
                    const eff = resolveEffectiveEmployeeCliPolicy(draft);
                    const defaults = new Set(
                      defaultCliCommandsForEmployeeKind(draft.kind),
                    );
                    const currentPolicy = draft.cliPolicy ?? {
                      enabled: true,
                      allowedCommands: [],
                      requireApprovalCommands: [],
                      maxCallsPerRun: 12,
                      maxLocalJobsPerRun: 4,
                    };
                    const setPolicy = (
                      patch: Partial<NonNullable<typeof draft.cliPolicy>>,
                    ) =>
                      update("cliPolicy", {
                        ...currentPolicy,
                        ...patch,
                      });
                    return (
                      <div className="employee-cultivation-panel">
                        <div className="employee-row">
                          <Switch
                            checked={eff.enabled}
                            onChange={(checked) =>
                              setPolicy({ enabled: checked })
                            }
                          />
                          <span>启用 CLI 命令库自主调用（零 Token）</span>
                          <Button
                            size="small"
                            onClick={() =>
                              setPolicy({
                                enabled: true,
                                allowedCommands: [],
                                requireApprovalCommands: [],
                              })
                            }
                          >
                            恢复岗位默认
                          </Button>
                        </div>
                        <Checkbox.Group
                          disabled={!eff.enabled}
                          value={eff.allowedCommands}
                          onChange={(vals) => {
                            const nextAllowed = vals.map(String);
                            const nextApproval =
                              currentPolicy.requireApprovalCommands.filter(
                                (id) => nextAllowed.includes(id),
                              );
                            setPolicy({
                              allowedCommands: nextAllowed,
                              requireApprovalCommands: nextApproval,
                            });
                          }}
                        >
                          <div className="employee-cli-grid">
                            {agentCallableCliCommands.map((spec) => (
                              <Checkbox key={spec.id} value={spec.id}>
                                <span>
                                  {spec.title}
                                  <Tag
                                    color={
                                      spec.target === "cloud" ? "blue" : "gold"
                                    }
                                    style={{ marginLeft: 6 }}
                                  >
                                    {spec.riskLevel === "read"
                                      ? "只读"
                                      : "副本写入"}
                                  </Tag>
                                  {defaults.has(spec.id) && (
                                    <Tag style={{ marginLeft: 4 }}>默认</Tag>
                                  )}
                                </span>
                              </Checkbox>
                            ))}
                          </div>
                        </Checkbox.Group>
                        <div>
                          <label className="employee-note">
                            需人工审批命令（命中时挂起任务等待确认）
                          </label>
                          <Select
                            mode="multiple"
                            style={{ width: "100%", marginTop: 4 }}
                            disabled={!eff.enabled}
                            placeholder="留空表示允许列表内全部自动放行（仍受工作区目录授权约束）"
                            value={currentPolicy.requireApprovalCommands.filter(
                              (id) => eff.allowedCommands.includes(id),
                            )}
                            onChange={(vals) =>
                              setPolicy({ requireApprovalCommands: vals })
                            }
                            options={agentCallableCliCommands
                              .filter((s) => eff.allowedCommands.includes(s.id))
                              .map((s) => ({
                                label: `${s.title} (${s.id})`,
                                value: s.id,
                              }))}
                          />
                        </div>
                        <div className="employee-row">
                          <label>
                            单次任务最多调用 CLI
                            <InputNumber
                              size="small"
                              min={1}
                              max={40}
                              disabled={!eff.enabled}
                              value={eff.maxCallsPerRun || 12}
                              onChange={(v) =>
                                setPolicy({
                                  maxCallsPerRun: Math.max(
                                    1,
                                    Math.min(40, Number(v) || 12),
                                  ),
                                })
                              }
                              style={{ marginLeft: 8, width: 72 }}
                            />
                          </label>
                          <label>
                            单次任务最多本机批处理
                            <InputNumber
                              size="small"
                              min={1}
                              max={10}
                              disabled={!eff.enabled}
                              value={eff.maxLocalJobsPerRun || 4}
                              onChange={(v) =>
                                setPolicy({
                                  maxLocalJobsPerRun: Math.max(
                                    1,
                                    Math.min(10, Number(v) || 4),
                                  ),
                                })
                              }
                              style={{ marginLeft: 8, width: 72 }}
                            />
                          </label>
                        </div>
                        <p className="employee-note">
                          本机命令仅可处理「CLI 命令库 → 工作区目录授权」内已授权的实体目录；未授权或超出范围会自动挂起等待你批准，全部调用写入审计记录。
                        </p>
                      </div>
                    );
                  })(),
                },
              ]
            : []),
          {
            key: "models",
            label: "模型",
            children: (
              <>
                <ModelPolicy
                  title="工作模型"
                  value={draft.workModel}
                  change={(v) => update("workModel", v)}
                  models={catalog?.models || []}
                />
                {draft.workModel.mode !== "auto" && (
                  <Alert
                    type="warning"
                    showIcon
                    style={{ marginBottom: 12 }}
                    title="当前岗位已锁定专用工作模型，不会走个人订阅主通道"
                    action={
                      <Button
                        size="small"
                        type="primary"
                        onClick={() =>
                          update("workModel", { mode: "auto", modelIds: [] })
                        }
                      >
                        改回个人订阅智能路由
                      </Button>
                    }
                  />
                )}
                {draft.workModel.mode === "auto" && (
                  <div className="employee-agent-choice">
                    <label>岗位 Agent · 优先订阅引擎</label>
                    <Segmented
                      size="small"
                      value={draft.preferredEngine ?? "auto"}
                      options={[
                        {label:"智能分配",value:"auto"},
                        {label:"Codex",value:"codex"},
                        {label:"Antigravity",value:"antigravity"},
                      ]}
                      onChange={v => update("preferredEngine",v === "auto" ? undefined : v as SubscriptionEngine)}
                    />
                    <p className="employee-note">
                      保存后用于新任务的订阅自由路由。优先引擎忙碌、额度不足或能力不符时可调度到其他可用引擎。锁定账号和指定工作模型优先。
                    </p>
                  </div>
                )}
                {["image", "custom"].includes(draft.kind) && (
                  <ModelPolicy
                    title="图像模型"
                    value={draft.imageModel}
                    change={(v) => update("imageModel", v)}
                    models={catalog?.imageModels || []}
                  />
                )}
                {["video", "custom"].includes(draft.kind) && (
                  <ModelPolicy
                    title="视频模型"
                    value={draft.videoModel}
                    change={(v) => update("videoModel", v)}
                    models={catalog?.videoModels || []}
                  />
                )}
                <p className="employee-note">
                  自动模式按任务难易度智能匹配最强模型与思考深度（绝不自动切换至 AiHubMix）：高难任务 / 主脑规划 / 长文档拆解 → 自动匹配最强旗舰模型 + 高思考深度；常规任务 / 独立验收 → 自动匹配高质主力模型（余量或能力不足时自动上探旗舰）；简单任务 → 自动匹配轻量高速模型，高效省额度。固定型号不替换；目录列出不代表调用已验证。
                </p>
              </>
            ),
          },
          {
            key: "knowledge",
            label: "技能与知识",
            children: (
              <>
                <p className="employee-note">
                  <Link
                    to="/my-workspace?assistant=knowledge"
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    打开公司知识库
                  </Link>
                  ，统一管理并授权这位员工可查阅的业务笔记与参考资料；下方仅配置岗位作业流程与交付格式。
                </p>
                <div className="employee-skill-controls">
                  <strong>岗位技能 · SKILL.md</strong>
                  <Segmented
                    size="small"
                    aria-label="员工技能编辑或预览"
                    value={skillPreview ? "preview" : "edit"}
                    options={[
                      { value: "edit", label: "编辑" },
                      { value: "preview", label: "预览" },
                    ]}
                    onChange={(value) => setSkillPreview(value === "preview")}
                  />
                </div>
                <div className="employee-skill-controls">
                  <Select
                    aria-label="选择岗位技能模板"
                    placeholder="选择岗位技能"
                    value={skillId}
                    onChange={setSkillId}
                    loading={skills.isLoading}
                    options={(skills.data || []).map((s) => ({
                      value: s.id,
                      label: s.name,
                    }))}
                  />
                  <Button
                    size="small"
                    disabled={busy || !skillId}
                    onClick={() => {
                      const skill = skills.data?.find((s) => s.id === skillId);
                      if (skill) {
                        update("skill", skill.content);
                        setSkillPreview(true);
                      }
                    }}
                  >
                    填入模板
                  </Button>
                  <Button
                    size="small"
                    disabled={busy}
                    onClick={() => skillInput.current?.click()}
                  >
                    导入 MD
                  </Button>
                  <Button
                    size="small"
                    disabled={!draft.skill.trim()}
                    onClick={exportSkill}
                  >
                    下载 MD
                  </Button>
                  <input
                    ref={skillInput}
                    hidden
                    type="file"
                    accept=".md,.markdown,text/markdown"
                    onChange={async (event) => {
                      const file = event.currentTarget.files?.[0];
                      event.currentTarget.value = "";
                      if (!file) return;
                      if (
                        !/\.(md|markdown)$/i.test(file.name) ||
                        file.size > 64000
                      ) {
                        setError("请选择不超过 64KB 的 Markdown 文件");
                        return;
                      }
                      try {
                        const text = (await file.text()).replace(/^\uFEFF/, "");
                        if (!text.trim() || text.length > 6000) {
                          setError("技能文档需为 1 至 6000 字符");
                          return;
                        }
                        update("skill", text);
                        setError("");
                        setSkillPreview(true);
                      } catch {
                        setError(
                          "无法读取技能文档，请使用 UTF-8 格式的 Markdown 文件",
                        );
                      }
                    }}
                  />
                </div>
                {skills.error && (
                  <Alert
                    type="error"
                    title="岗位技能加载失败"
                    action={
                      <Button
                        size="small"
                        onClick={() => void skills.refetch()}
                      >
                        重试
                      </Button>
                    }
                  />
                )}
                {skillPreview ? (
                  <div className="employee-skill-preview">
                    <SkillMarkdownView source={draft.skill} />
                  </div>
                ) : (
                  <Input.TextArea
                    aria-label="员工技能"
                    maxLength={6000}
                    autoSize={{ minRows: 4, maxRows: 12 }}
                    value={draft.skill}
                    onChange={(e) => update("skill", e.target.value)}
                    placeholder="工作步骤、交付格式与品牌规范"
                  />
                )}
                <p className="employee-note">
                  填入模板或导入只修改当前草稿，点击“保存员工”后对新任务生效。执行时最多读取前
                  4000 字符，内置技能均可完整读取。
                </p>
              </>
            ),
          },
          {
            key: "limits",
            label: "接单规则",
            children: (
              <>
                <div className="employee-form-row">
                  {(
                    [
                      ["concurrency", "同时处理", 1, 3],
                      ["priority", "优先级", 0, 9],
                      ["maxSteps", "单任务步骤", 1, 8],
                      ["maxRevisions", "最多返工", 0, 2],
                      ["maxModelCalls", "调用上限", 6, 120],
                      ["taskBudgetRmb", "预算护栏(元)", 0.5, 200],
                    ] as const
                  ).map(([key, label, min, max]) => (
                    <label key={key}>
                      {label}
                      <InputNumber
                        aria-label={`员工${label}`}
                        min={min}
                        max={max}
                        step={key === "taskBudgetRmb" ? 1 : 1}
                        value={draft[key]}
                        onChange={(v) => v !== null && update(key, v)}
                      />
                    </label>
                  ))}
                </div>
                <p className="employee-note">
                  优先级越大越先接单；关闭接单会让排队任务等待，正在执行的任务继续。预算护栏触发 80% 群聊提醒、100% 软熔断暂停待拍板，杜绝失控烧钱。
                </p>
                <label>
                  头像颜色
                  <Select
                    aria-label="员工头像颜色"
                    value={draft.color}
                    options={Object.keys(colors).map((color, i) => ({
                      value: color,
                      label: ["蓝", "紫", "青", "金", "粉", "灰"][i],
                    }))}
                    onChange={(v) => update("color", v)}
                  />
                </label>
              </>
            ),
          },
        ]}
      />
      {error && <Alert type="error" showIcon title={error} />}
      <div className="employee-form-actions">
        <Button
          type="primary"
          loading={busy}
          onClick={() => void save()}
          disabled={employee?.archived}
        >
          保存员工
        </Button>
        {employee && (
          <Button type="text" disabled={busy} onClick={() => void archive()}>
            {employee.archived ? "恢复员工" : "归档员工"}
          </Button>
        )}
      </div>
    </div>
  );
}

function TaskCard({
  task: summary,
  control,
  onContinue,
  reuse,
  onSupplement,
  onCopyRequest,
  onOpenGroup,
}: {
  task: EmployeeTask;
  control: (id: string, action: "pause" | "resume" | "stop") => Promise<void>;
  onContinue?: (id: string) => Promise<void>;
  reuse: (files: AgentFile[]) => void;
  onSupplement?: () => void;
  onCopyRequest?: () => void;
  onOpenGroup?: () => void;
}) {
  const user = useUser(),
    queryClient = useQueryClient(),
    { message } = App.useApp(),
    [expanded, setExpanded] = useState(false);
  const detail = useQuery({
    queryKey: [...tasksKey(user.id), "detail", summary.id],
    enabled: expanded && !!summary.summaryOnly,
    queryFn: async () =>
      (await api(`${root}/tasks/${summary.id}`)).data as EmployeeTask,
    refetchInterval: expanded && teamActive(summary.status) ? 5000 : false,
  });
  const task = detail.data
    ? {
        ...detail.data,
        status: summary.status,
        paused: summary.paused,
        stage: summary.stage,
        summary: summary.summary,
        modelCalls: summary.modelCalls,
      }
    : summary;
  const [busy, setBusy] = useState(false);
  const [ratingBusy, setRatingBusy] = useState(false);
  const rate = async (rating: "accept" | "reject") => {
    setRatingBusy(true);
    try {
      await api(`${root}/tasks/${encodeURIComponent(task.id)}/rating`, "POST", {
        rating,
      });
      await Promise.all([
        expanded && summary.summaryOnly ? detail.refetch() : Promise.resolve(),
        queryClient.invalidateQueries({ queryKey: tasksKey(user.id) }),
      ]);
      message.success(rating === "accept" ? "已采纳本次交付" : "已退回并停用后续复用");
    } catch (e) {
      message.error((e as Error).message);
    } finally {
      setRatingBusy(false);
    }
  };
  const run = async (action: "pause" | "resume" | "stop") => {
    setBusy(true);
    try {
      await control(task.id, action);
    } finally {
      setBusy(false);
    }
  };
  const runContinueCard = async () => {
    if (!onContinue) return;
    setBusy(true);
    try {
      await onContinue(task.id);
    } finally {
      setBusy(false);
    }
  };
  const active = teamActive(task.status),
    files =
      summary.resultFiles ??
      task.artifacts
        .filter((a) => a.status === "ACCEPTED")
        .flatMap((a) => a.files);
  const status = summary.inputRequestId
    ? "待补充资料"
    : task.paused && active
      ? task.status === "QUEUED"
        ? "已暂停"
        : "当前步骤结束后暂停"
      : statusLabels[task.status];
  return (
    <article className="employee-task" aria-label={`员工任务：${task.goal}`}>
      <div className="employee-task-request">
        <span>{task.origin === "direct" ? "你交办" : "小序派单"}</span>
        <p>{task.goal}</p>
        {task.attachments.map((f) => (
          <AgentFileLink key={f.id} file={f} />
        ))}
      </div>
      <div className="employee-task-answer">
        <div className="employee-task-meta">
          <strong>{task.profiles.map((e) => e.profile.name).join("、")}</strong>
          <Tag
            color={
              task.status === "DONE"
                ? "success"
                : task.status === "NEEDS_USER"
                  ? "warning"
                  : undefined
            }
          >
            {status}
          </Tag>
        </div>
        {task.stage !== status && (
          <p className="employee-note" role="status">
            {task.stage}
          </p>
        )}
        {task.summary && (
          <div className="employee-result-text">{task.summary}</div>
        )}
        {files.slice(0, 3).map((file) => (
          <div
            key={file.id}
            style={{
              display: "flex",
              flexDirection: "column",
              gap: 2,
              marginBottom: 4,
            }}
          >
            <AgentFileLink file={file} />
            <AgentFileBridgeButtons
              file={file}
              goalFiles={files}
              goalHint={`基于「${task.goal.slice(0, 60)}」继续推进：`}
            />
          </div>
        ))}
        {task.error && <Alert type="warning" title={task.error} />}
        {(task.steps.length > 0 ||
          task.artifacts.length > 0 ||
          summary.summaryOnly) && (
          <Collapse
            ghost
            onChange={(keys) => setExpanded(keys.includes("details"))}
            items={[
              {
                key: "details",
                label:
                  (summary.stepCount ?? task.steps.length) > 0
                    ? `进度与产物 · ${summary.completedSteps ?? task.steps.filter((s) => s.status === "DONE").length}/${summary.stepCount ?? task.steps.length}${files.length > 3 ? ` · 共 ${files.length} 份文件` : ""}`
                    : "任务详情",
                children: (
                  <>
                    {detail.isLoading && <Spin />}
                    {detail.error && (
                      <Alert
                        type="error"
                        title={detail.error.message}
                        action={
                          <Button onClick={() => void detail.refetch()}>
                            重试
                          </Button>
                        }
                      />
                    )}
                    {task.plan && <p>{task.plan}</p>}
                    {task.steps.map((s) => (
                      <div key={s.id} className="employee-step">
                        <strong>{s.title}</strong>
                        <span>
                          {statusLabels[s.status]} ·{" "}
                          {task.members.find((m) => m.id === s.memberId)?.name}
                        </span>
                        {s.model && <small>实际工作模型：{s.model}</small>}
                        {s.auditReason && <small>验收原因：{s.auditReason}</small>}
                        {s.routeReason && <small>{s.routeReason}</small>}
                        {s.error && <p>{s.error}</p>}
                        {s.review && <p>验收：{s.review}</p>}
                      </div>
                    ))}
                    {task.artifacts.map((a) => (
                      <ArtifactCard key={a.id} artifact={a} />
                    ))}
                    {task.mediaJobs?.map((job) => (
                      <p className="employee-note" key={job.id}>
                        {job.title} · {statusLabels[job.status] || job.stage}
                        {job.model ? ` · 生成型号：${job.model}` : ""}
                      </p>
                    ))}
                    <p className="employee-note">
                      调用：{task.modelCalls}/{task.maxModelCalls} · 配置版本{" "}
                      {task.profiles
                        .map((e) => `${e.profile.name} v${e.version}`)
                        .join("、")}
                    </p>
                    {task.dispatchInfo && (
                      <p className="employee-note">
                        调度：{formatDispatchModeLabel(task.dispatchInfo.mode)} ·{" "}
                        {formatPlanSourceLabel(task.dispatchInfo.plan)} · 并行峰值{" "}
                        {task.dispatchInfo.peak}/{task.dispatchInfo.capacity} · 核验（代码{" "}
                        {task.dispatchInfo.codeChecks} / 模型{" "}
                        {task.dispatchInfo.modelChecks}）
                        {task.dispatchInfo.reused > 0
                          ? ` · 复用 ${task.dispatchInfo.reused}`
                          : ""}
                        {task.dispatchInfo.recoveries > 0
                          ? ` · 恢复 ${task.dispatchInfo.recoveries}`
                          : ""}
                        {task.dispatchInfo.rating
                          ? ` · ${task.dispatchInfo.rating === "accept" ? "已采纳" : "已停用复用"}`
                          : ""}
                      </p>
                    )}
                    {task.tokenLedger &&
                      (task.tokenLedger.totalTokens > 0 ||
                        task.tokenLedger.costRmb > 0) && (
                        <p className="employee-note">
                          费用回执：
                          {formatEmployeeCharges([task])} ·{" "}
                          {task.tokenLedger.totalTokens.toLocaleString()} Tokens
                          {task.tokenLedger.cacheHitRate > 0
                            ? ` · 缓存 ${task.tokenLedger.cacheHitRate}%`
                            : ""}
                        </p>
                      )}
                  </>
                ),
              },
            ]}
          />
        )}
        <div className="employee-task-actions">
          {summary.inputRequestId && onSupplement && (
            <Button size="small" onClick={onSupplement}>
              补充这项任务
            </Button>
          )}
          {(task.status === "NEEDS_USER" || task.status === "FAILED") &&
            !summary.inputRequestId &&
            onContinue && (
              <Button
                type="primary"
                size="small"
                loading={busy}
                onClick={() => void runContinueCard()}
              >
                继续推进这项任务
              </Button>
            )}
          {task.status === "NEEDS_USER" &&
            !summary.inputRequestId &&
            onCopyRequest && (
              <Button size="small" onClick={onCopyRequest}>
                沿用交办内容新建
              </Button>
            )}
          {active && (
            <>
              <Button
                size="small"
                aria-label={task.paused ? "继续任务" : "暂停任务"}
                aria-busy={busy}
                disabled={busy}
                icon={busy ? <LoadingOutlined aria-hidden /> : undefined}
                onClick={() => void run(task.paused ? "resume" : "pause")}
              >
                {task.paused ? "继续任务" : "暂停任务"}
              </Button>
              <Button
                size="small"
                disabled={busy}
                onClick={() => void run("stop")}
              >
                停止任务
              </Button>
            </>
          )}
          {onOpenGroup && (
            <Button size="small" icon={<TeamOutlined />} onClick={onOpenGroup}>
              进入执行群
            </Button>
          )}
          {files.length > 0 && (
            <Button type="text" size="small" onClick={() => reuse(files)}>
              将产物用于下一次任务
            </Button>
          )}
          {task.status === "DONE" && task.dispatchInfo && (
            <>
              <Button
                size="small"
                type={task.dispatchInfo.rating === "accept" ? "primary" : "default"}
                loading={ratingBusy}
                onClick={() => void rate("accept")}
              >
                {task.dispatchInfo.rating === "accept" ? "已采纳" : "采纳"}
              </Button>
              <Button
                size="small"
                danger
                type={task.dispatchInfo.rating === "reject" ? "primary" : "default"}
                loading={ratingBusy}
                onClick={() => void rate("reject")}
              >
                {task.dispatchInfo.rating === "reject" ? "已停用复用" : "停用复用"}
              </Button>
            </>
          )}
        </div>
      </div>
    </article>
  );
}

export type EmployeeDraft = {
  goal: string;
  attachments: AgentOptions;
  employeeIds: string[];
  requestId?: string;
  replyTo?: { taskId: string; requestId: string; title: string } | null;
};

function employeeReplyTarget(task?: EmployeeTask) {
  return task?.inputRequestId
    ? { taskId: task.id, requestId: task.inputRequestId, title: task.goal }
    : null;
}
const agentEngineNames = { codex: "Codex", antigravity: "Antigravity" };
function agentLabel(session: EmployeeAgentStatus) {
  const phase = {
    plan: "规划",
    execute: "执行",
    review: "验收",
    knowledge: "资料整理",
  }[session.phase];
  return [
    session.engine ? agentEngineNames[session.engine] : "等待引擎",
    phase,
    session.title,
  ]
    .filter(Boolean)
    .join(" · ");
}
function EmployeeLoad({
  employees,
  activity,
  engines,
}: {
  employees: Employee[];
  activity?: AgentActivity;
  engines: SubscriptionEngine[];
}) {
  const sessions = activity?.sessions ?? [];
  const working = employees.filter(
    (e) =>
      e.activeTasks || sessions.some((s) => s.employeeId === e.id && s.engine),
  );
  const free = employees.filter((e) => !working.includes(e));
  const pending = free.filter((e) => e.queuedTasks).length;
  const paused = free.filter((e) => !e.queuedTasks && !e.accepting).length;
  const waiting =
    (activity?.waiting ?? 0) + sessions.filter((s) => !s.engine).length;
  return (
    <div className="employee-load" aria-label="员工与订阅会话状态">
      <span title="已接单人数，含协作任务中等待前置步骤的成员">
        已接单 <b>{working.length}</b>
      </span>
      <span>
        排队 <b>{pending}</b>
      </span>
      <span>
        空闲 <b>{free.length - pending - paused}</b>
      </span>
      {paused > 0 && (
        <span>
          暂停接单 <b>{paused}</b>
        </span>
      )}
      <div className="employee-agent-load">
        {!activity ? (
          <span title="在 Windows 工作台的多引擎订阅账号中登录并启用订阅路由">
            本机订阅未连接
          </span>
        ) : (
          <>
            <span>
              {activity.parallel ? "本机 Agent" : "本机 Agent · 单路"}
            </span>
            {Array.from(
              new Set([
                ...engines,
                ...sessions.flatMap((s) => (s.engine ? [s.engine] : [])),
              ]),
            ).map((engine) => {
              const active = sessions.filter((s) => s.engine === engine);
              return (
                <span
                  key={engine}
                  className="employee-engine-count"
                  data-active={active.length > 0}
                  title={
                    active
                      .map((s) =>
                        [s.name, agentLabel(s), s.model]
                          .filter(Boolean)
                          .join(" · "),
                      )
                      .join("\n") || "当前会话数 / 引擎并发上限，共享账号额度"
                  }
                >
                  {agentEngineNames[engine]}{" "}
                  <b>
                    {active.length} / {activity.parallel ? 2 : 1}
                  </b>
                </span>
              );
            })}
            {waiting > 0 && (
              <span>
                等待引擎 <b>{waiting}</b>
              </span>
            )}
          </>
        )}
      </div>
    </div>
  );
}

export function AssistantEmployeesPanel({
  activity,
  engines = [],
  selected: selection,
  select,
  drafts,
  setDrafts,
  createProjectSignal = 0,
  knowledgeView,
  activeKnowledgeItem: controlledKnowledgeItem,
  onActiveKnowledgeItemChange,
}: {
  activity?: AgentActivity;
  engines?: SubscriptionEngine[];
  selected?: string;
  select: (id?: string) => void;
  drafts: Record<string, EmployeeDraft>;
  setDrafts: React.Dispatch<
    React.SetStateAction<Record<string, EmployeeDraft>>
  >;
  createProjectSignal?: number;
  knowledgeView?: ReactNode;
  activeKnowledgeItem?: string;
  onActiveKnowledgeItemChange?: (item: string) => void;
}) {
  const hub = useAssistantHub();
  const user = useUser(),
    client = useQueryClient(),
    { message } = App.useApp();
  const directory = useEmployeeDirectory(true, selection === directoryEntry ? 5000 : 15000);
  const catalog = useQuery({
    queryKey: ["employee-catalog", user.id],
    queryFn: async () => (await api(`${root}/catalog`)).data as EmployeeCatalog,
    staleTime: 30000,
  });
  const inKnowledge = selection === knowledgeEntry && Boolean(knowledgeView);
  const [uncontrolledKnowledgeItem, setUncontrolledKnowledgeItem] =
    useState<string>("overview");
  const activeKnowledgeItem =
    controlledKnowledgeItem ?? uncontrolledKnowledgeItem;
  const setActiveKnowledgeItem = (item: string) => {
    setUncontrolledKnowledgeItem(item);
    onActiveKnowledgeItemChange?.(item);
  };
  const knowledgeDirectory = useQuery({
    queryKey: ["assistant-knowledge", user.id, "directory", ""],
    enabled: Boolean(hub.workbench && inKnowledge),
    queryFn: async () =>
      (await api("/my-workspace/assistant/knowledge"))
        .data as KnowledgeDirectory | null,
    staleTime: 15000,
  });
  const knowledgeNotes = knowledgeDirectory.data?.notes || [];
  const [collapsedCategories, setCollapsedCategories] = useState<
    Record<string, boolean>
  >({});
  const groupedKnowledgeNotes = useMemo(() => {
    const bucket = new Map<string, typeof knowledgeNotes>();
    for (const note of knowledgeNotes) {
      const cat = note.category || defaultKnowledgeCategory;
      const list = bucket.get(cat);
      if (list) list.push(note);
      else bucket.set(cat, [note]);
    }
    const groups: { category: string; notes: typeof knowledgeNotes }[] = [];
    for (const name of knowledgeCategoryNames) {
      const list = bucket.get(name);
      if (list?.length) {
        groups.push({ category: name, notes: list });
        bucket.delete(name);
      }
    }
    for (const [category, list] of bucket.entries()) {
      groups.push({ category, notes: list });
    }
    return groups;
  }, [knowledgeNotes]);
  const inDirectory = selection === directoryEntry;
  const inGroupRoom = Boolean(selection?.startsWith(groupRoomPrefix));
  const inGroupsHome =
    !selection || selection === groupsEntry || selection === boardEntry;
  const selected =
    inKnowledge || inDirectory || inGroupsHome || inGroupRoom
      ? undefined
      : selection;
  const employees = directory.data?.employees || [],
    employee = employees.find((e) => e.id === selected),
    creating = selected === "new";
  const [homeView, setHomeView] = useState<"groups" | "board">(
    selection === boardEntry ? "board" : "groups",
  );
  const [composerOpen, setComposerOpen] = useState(createProjectSignal > 0);
  const lastCreateProjectSignal = useRef(createProjectSignal);
  useEffect(() => {
    if (createProjectSignal <= 0 || createProjectSignal === lastCreateProjectSignal.current) return;
    lastCreateProjectSignal.current = createProjectSignal;
    setHomeView("groups");
    setComposerOpen(true);
    select(undefined);
  }, [createProjectSignal, select]);
  const [editingEmployee, setEditingEmployee] = useState(false),
    [sending, setSending] = useState(false),
    [deletingGroupId, setDeletingGroupId] = useState<string | null>(null),
    [error, setError] = useState("");
  const [reviewMode, changeReviewMode] = useEmployeeReviewMode(user.id);
  const [applyingSkills, setApplyingSkills] = useState(false),
    [switchingSmartRoute, setSwitchingSmartRoute] = useState(false),
    [skillResult, setSkillResult] = useState<EmployeeSkillsApplied>();
  const [employeeSearch, setEmployeeSearch] = useState("");
  const [directoryPage, setDirectoryPage] = useState(1);
  const [taskPage, setTaskPage] = useState(1);
  const [onlyUnfinished, setOnlyUnfinished] = useState(false);
  useEffect(() => {
    setEditingEmployee(false);
    setEmployeeSearch("");
    setDirectoryPage(1);
    setTaskPage(1);
    setOnlyUnfinished(false);
    setError("");
    if (selection === boardEntry) setHomeView("board");
    else if (selection === groupsEntry) setHomeView("groups");
  }, [selection]);
  const activeEmployees = employees.filter((e) => !e.archived);
  const directoryMatches = employees.filter((e) =>
    matchesEmployee(employeeSearch, e.name, employeeKindLabels[e.kind]),
  );
  const directoryPages = Math.max(
    1,
    Math.ceil(directoryMatches.length / directoryPageSize),
  );
  const visibleDirectoryPage = Math.min(directoryPage, directoryPages);
  const visibleEmployees = directoryMatches.slice(
    (visibleDirectoryPage - 1) * directoryPageSize,
    visibleDirectoryPage * directoryPageSize,
  );
  const groupTaskId = inGroupRoom
    ? selection!.slice(groupRoomPrefix.length)
    : undefined;
  const chatHistory = useRef<HTMLDivElement>(null);
  const scope =
      user.id + ":" + (inGroupsHome ? groupsEntry : selected || "dispatch"),
    draft: EmployeeDraft = drafts[scope] || {
      goal: "",
      attachments: { attachments: [] },
      employeeIds: [],
    };
  const [workflowOpen, setWorkflowOpen] = useState(false);
  const [actuaryOpen, setActuaryOpen] = useState(false);
  const [evolutionOpen, setEvolutionOpen] = useState(false);
  const [actuaryDays, setActuaryDays] = useState<number>(30);
  const actuaryAudit = useQuery({
    queryKey: ["employee-actuary-audit", user.id, actuaryDays],
    enabled: actuaryOpen,
    queryFn: async () =>
      (await api(`${root}/actuary-audit?days=${actuaryDays}`))
        .data as ActuaryAuditReport,
    staleTime: 15000,
  });
  const tasks = useQuery({
    queryKey: [...tasksKey(user.id), selected || "dispatch"],
    enabled: !inDirectory && !creating && (!selected || !!employee),
    queryFn: async () =>
      (
        await api(
          `${root}/tasks${selected ? `?employeeId=${encodeURIComponent(selected)}` : ""}`,
        )
      ).data as EmployeeTask[],
    refetchInterval: (query) =>
      query.state.data?.some((task) => teamActive(task.status)) ? 5000 : 15000,
  });
  const history = Array.isArray(tasks.data) ? tasks.data : [];
  const unfinished = history.filter((task) => teamActive(task.status));
  const filteredTasks = onlyUnfinished ? unfinished : history;
  const taskPages = Math.max(1, Math.ceil(filteredTasks.length / taskPageSize));
  const visibleTaskPage = Math.min(taskPage, taskPages);
  const visibleTasks = filteredTasks.slice(
    (visibleTaskPage - 1) * taskPageSize,
    visibleTaskPage * taskPageSize,
  );
  const sameConversation = (task: EmployeeTask) =>
    selected
      ? task.origin === "direct" && task.employeeId === selected
      : task.origin === "dispatch";
  const emptyDraft = !draft.goal && !draft.attachments.attachments.length;
  const replyTo =
    inGroupsHome || inGroupRoom
      ? null
      : draft.replyTo === undefined && emptyDraft
        ? employeeReplyTarget(history.find(sameConversation))
        : draft.replyTo;
  const updateDraft = (change: Partial<EmployeeDraft>) =>
    setDrafts((all) => ({
      ...all,
      [scope]: {
        ...(all[scope] || draft),
        replyTo,
        ...change,
        requestId: undefined,
      },
    }));
  const attachmentUploads = useAgentAttachmentUpload(
    draft.attachments,
    (attachments) => updateDraft({ attachments }),
  );
  const { uploading } = attachmentUploads;
  const composerInput = useRef<React.ComponentRef<typeof Input.TextArea>>(null);
  const folderUploadTrigger = useRef<HTMLButtonElement | null>(null);
  const [pickingLocalFolder, setPickingLocalFolder] = useState(false);
  const mentionsLocalPath =
    /(?:[A-Za-z]:\\[^\n"']+|\/Users\/[^\n"']+)/u.test(draft.goal);
  const desktopStatusQuery = useQuery({
    queryKey: ["employee-desktop-python", user.id],
    enabled: Boolean(selected || mentionsLocalPath),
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
    const loadingKey = "employee-pick-local-folder";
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
      const nextGoal = injectPickedLocalFolder(draft.goal, picked.path, (dir) =>
        employee?.kind === "image"
          ? `按知识库修图规范批量精修本机文件夹 ${dir}，高清成品保留在本机并回传预览验收`
          : employee?.kind === "video"
            ? `按知识库剪辑规范批量剪辑本机文件夹 ${dir}，高清成片保留在本机并回传关键帧验收`
            : `处理本机素材文件夹 ${dir}：`,
      );
      updateDraft({ goal: nextGoal });
      composerInput.current?.focus();
    } catch (err) {
      message.destroy(loadingKey);
      message.error(
        err instanceof Error ? err.message : "未能打开本机文件夹选择器",
      );
    } finally {
      setPickingLocalFolder(false);
    }
  };
  const canSend = replyTo
    ? !!draft.goal.trim() || draft.attachments.attachments.length > 0
    : draft.goal.trim().length >= 2 &&
      catalog.data?.ready &&
      (employee ||
        employees.some((e) => !e.archived && e.allowDispatch && e.accepting));
  useEffect(() => {
    const scroll = chatHistory.current;
    if (scroll)
      scroll.scrollTo({ top: visibleTaskPage === 1 ? scroll.scrollHeight : 0 });
  }, [selection, visibleTaskPage, onlyUnfinished, history.length]);
  const refresh = async () => {
    await Promise.all([
      client.invalidateQueries({ queryKey: tasksKey(user.id) }),
      client.invalidateQueries({ queryKey: directoryKey(user.id) }),
      client.invalidateQueries({ queryKey: ["employee-task"] }),
    ]);
  };
  const changeEmployee = (id?: string) => {
    select(id || undefined);
    setEditingEmployee(false);
    setError("");
  };
  const send = async () => {
    if (!canSend || uploading || sending) return;
    const id = draft.requestId || crypto.randomUUID();
    setDrafts((all) => ({
      ...all,
      [scope]: { ...draft, replyTo, requestId: id },
    }));
    setSending(true);
    setError("");
    try {
      const attachmentIds = draft.attachments.attachments.map((f) => f.id);
      if (replyTo) {
        await api(
          `${root}/tasks/${replyTo.taskId}/supplement`,
          "POST",
          {
            requestId: replyTo.requestId,
            text: draft.goal.trim(),
            attachmentIds,
          },
          id,
        );
      } else {
        const res = await api(
          `${root}/tasks`,
          "POST",
          {
            id,
            employeeId: selected,
            employeeIds: selected ? [] : draft.employeeIds,
            goal: draft.goal.trim(),
            attachmentIds,
            reviewMode,
            ...(selected ? { carryHistory: false } : {}),
          },
          id,
        );
        const created = res.data as EmployeeTask | undefined;
        setDrafts((all) => ({
          ...all,
          [scope]: {
            goal: "",
            attachments: { attachments: [] },
            employeeIds: draft.employeeIds,
          },
        }));
        setTaskPage(1);
        await refresh();
        if (inGroupsHome && created?.id) {
          setComposerOpen(false);
          changeEmployee(groupRoomPrefix + created.id);
        }
        return;
      }
      setDrafts((all) => ({
        ...all,
        [scope]: {
          goal: "",
          attachments: { attachments: [] },
          employeeIds: draft.employeeIds,
        },
      }));
      setTaskPage(1);
      await refresh();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSending(false);
    }
  };
  const control = async (id: string, action: "pause" | "resume" | "stop") => {
    try {
      await api(`${root}/tasks/${id}/control`, "POST", { action });
      await refresh();
    } catch (e) {
      message.error((e as Error).message);
    }
  };
  const continueTask = async (id: string) => {
    try {
      await api(`${root}/tasks/${id}/continue`, "POST", {});
      await refresh();
      message.success("已保留已完成成果，从断点继续推进");
    } catch (e) {
      message.error((e as Error).message);
    }
  };
  const deleteTaskGroup = async (taskId: string) => {
    setDeletingGroupId(taskId);
    try {
      await api(`${root}/tasks/${taskId}/delete`, "POST");
      if (inGroupRoom && groupTaskId === taskId) {
        changeEmployee(undefined);
      }
      await refresh();
      message.success("已删除执行群");
    } catch (e) {
      message.error((e as Error).message);
    } finally {
      setDeletingGroupId((cur) => (cur === taskId ? null : cur));
    }
  };
  const usesUnifiedWorkbenchComposer = Boolean(
    hub.workbench?.stageEmployeeInput,
  );
  const reuse = (files: AgentFile[]) => {
    if (usesUnifiedWorkbenchComposer) {
      hub.workbench?.stageEmployeeInput?.({
        mode: employee ? "employee" : "employees",
        employeeId: employee?.id,
        employeeName: employee?.name,
        attachments: files,
        focus: true,
      });
      message.success("已附加产物到中栏输入框，可继续填写任务；每次最多 6 个文件");
      return;
    }
    updateDraft({
      replyTo: null,
      attachments: {
        attachments: [
          ...new Map(
            [...draft.attachments.attachments, ...files].map((f) => [f.id, f]),
          ).values(),
        ].slice(0, 6),
      },
    });
    message.success("已附加产物，可继续填写任务；每次最多 6 个文件");
  };
  const employeeStatus = employee
    ? employee.archived
      ? "已归档"
      : employee.activeTasks
        ? `执行中 ${employee.activeTasks}`
        : !employee.accepting
          ? "暂停接单"
          : employee.queuedTasks
            ? `排队 ${employee.queuedTasks}`
            : "空闲"
    : "";
  const editing = creating || inDirectory || editingEmployee;
  const settingsLabel = editing
    ? employee
      ? "返回员工聊天"
      : "返回任务执行群"
    : employee
      ? "员工配置"
      : "员工管理";
  const sidebarGroupTasks = history.filter(
    (item) =>
      item.origin === "dispatch" ||
      item.employeeIds.length > 1 ||
      !!item.groupName,
  );
  const currentGroupTask =
    inGroupRoom && groupTaskId
      ? history.find((item) => item.id === groupTaskId)
      : undefined;
  const stageHeadingTitle = inKnowledge
    ? "公司知识库"
    : creating
      ? "新建 AI 员工"
      : inDirectory
        ? "全员管理"
        : employee
          ? employee.name
          : currentGroupTask
            ? currentGroupTask.groupName ||
              defaultTaskGroupName(currentGroupTask.goal)
            : "子任务执行群";
  // 仅在真正需要对话互动或下达单人/群聊任务的视图中显示底部输入舱；
  // 全员管理、子任务执行群列表/看板、新建/编辑员工、公司知识库均不显示多余对话框。
  const showStageComposer =
    Boolean(hub.workbench) &&
    (inGroupRoom || (Boolean(employee) && !editingEmployee));

  // 宽幅与自带 44px 一体顶栏的视图（子任务执行群/看板、执行群房间、全员管理、公司知识库）避免与外层空壳顶栏重叠。
  const wideSurface = inKnowledge || inGroupsHome || inDirectory || inGroupRoom;
  const showStageTopbar = !wideSurface;

  const stageMainBody = (
    <>
      <div
        className={`employee-panel-surface${wideSurface ? " is-wide-surface" : ""}${inKnowledge ? " is-knowledge-surface" : ""}`}
      >
        {(directory.error || catalog.error) && (
          <Alert
            type="error"
            title={(directory.error || catalog.error)?.message}
            action={
              <Button
                size="small"
                onClick={() => {
                  void directory.refetch();
                  void catalog.refetch();
                }}
              >
                重试
              </Button>
            }
          />
        )}
        {inKnowledge && knowledgeView ? (
          <div
            key="employee-knowledge"
            className="employee-knowledge-stage stage-emerge-item"
          >
            {knowledgeView}
          </div>
        ) : creating ? (
          <EmployeeEditor
            key="new"
            catalog={catalog.data}
            saved={(id) => changeEmployee(id)}
          />
        ) : selected && !employee ? (
          <Spin />
        ) : (
          <div
            key={
              editingEmployee && employee && !inDirectory
                ? `edit-${employee.id}`
                : inDirectory
                  ? "directory"
                  : inGroupsHome
                    ? "groups-home"
                    : inGroupRoom && groupTaskId
                      ? `room-${groupTaskId}`
                      : `emp-${selected || "none"}`
            }
            className="employee-view-emerge stage-emerge-item"
          >
          {editingEmployee && employee && !inDirectory ? (
            <EmployeeEditor
              key={employee.id}
              employee={employee}
              catalog={catalog.data}
              saved={() => void refresh()}
            />
          ) : inDirectory ? (
            <div className="employee-directory">
              <div className="employee-directory-topbar">
                <div className="employee-directory-topbar-left">
                  <Input
                    className="employee-directory-search"
                    aria-label="搜索员工"
                    placeholder="按称呼或岗位搜索"
                    prefix={<SearchOutlined />}
                    allowClear
                    size="small"
                    value={employeeSearch}
                    onChange={(event) => {
                      setEmployeeSearch(event.target.value);
                      setDirectoryPage(1);
                    }}
                  />
                  {directory.data && (
                    <span className="employee-note">
                      在职 {activeEmployees.length} /{" "}
                      {directory.data.maxEmployees}
                    </span>
                  )}
                  <EmployeeListPager
                    label="员工列表分页"
                    page={visibleDirectoryPage}
                    pages={directoryPages}
                    onChange={setDirectoryPage}
                  />
                </div>
                <div className="employee-directory-topbar-right">
                  <Button
                    size="small"
                    icon={<RocketOutlined />}
                    onClick={() => setEvolutionOpen(true)}
                  >
                    野心进化实验室
                  </Button>
                  <Button size="small" icon={<ApartmentOutlined />} onClick={() => setWorkflowOpen(true)}>工作流库</Button>
                  <Button
                    size="small"
                    icon={<ThunderboltOutlined />}
                    onClick={() => setActuaryOpen(true)}
                  >
                    Token 精算审计
                  </Button>
                  <Button
                    size="small"
                    loading={switchingSmartRoute}
                    disabled={
                      !activeEmployees.length ||
                      directory.isFetching ||
                      activeEmployees.every((e) => e.workModel.mode === "auto")
                    }
                    title={
                      activeEmployees.length &&
                      activeEmployees.every((e) => e.workModel.mode === "auto")
                        ? "全部在职员工已启用智能难度路由"
                        : "将全部未启用自动匹配的在职员工切换为按任务难易度智能匹配强模型"
                    }
                    onClick={async () => {
                      const targets = activeEmployees.filter(
                        (e) => e.workModel.mode !== "auto",
                      );
                      if (!targets.length) {
                        message.info("全部在职员工已启用智能难度路由");
                        return;
                      }
                      setSwitchingSmartRoute(true);
                      let updatedCount = 0;
                      const failedNames: string[] = [];
                      try {
                        for (const emp of targets) {
                          try {
                            await switchEmployeeToSmartRoute(emp);
                            updatedCount += 1;
                          } catch {
                            failedNames.push(emp.name);
                          }
                        }
                        await refresh();
                        if (updatedCount > 0) {
                          message.success(
                            `已将 ${updatedCount} 位在职员工切换为按任务难易度智能匹配强模型`,
                          );
                        }
                        if (failedNames.length > 0) {
                          message.warning(
                            `以下员工切换失败，请单独编辑：${failedNames.join("、")}`,
                          );
                        }
                      } finally {
                        setSwitchingSmartRoute(false);
                      }
                    }}
                  >
                    {activeEmployees.length > 0 &&
                    activeEmployees.every((e) => e.workModel.mode === "auto")
                      ? "已启用智能路由"
                      : "一键设为智能路由"}
                  </Button>
                  <Button
                    size="small"
                    loading={applyingSkills}
                    disabled={!activeEmployees.length || directory.isFetching}
                    title="按称呼或岗位匹配，仅填写空白技能；保留已有内容和模型配置"
                    onClick={async () => {
                      setApplyingSkills(true);
                      try {
                        const result = (
                          await api(`${root}/skills/apply`, "POST", {
                            employees: activeEmployees.map((e) => ({
                              id: e.id,
                              version: e.version,
                            })),
                          })
                        ).data as EmployeeSkillsApplied;
                        setSkillResult(result);
                        await refresh();
                        message.success(
                          `已为 ${result.applied.length} 位员工配齐技能`,
                        );
                      } catch (e) {
                        message.error((e as Error).message);
                      } finally {
                        setApplyingSkills(false);
                      }
                    }}
                  >
                    配齐岗位技能
                  </Button>
                  <Button
                    size="small"
                    type="primary"
                    icon={<PlusOutlined />}
                    onClick={() => changeEmployee("new")}
                  >
                    新建员工
                  </Button>
                </div>
              </div>
              {directory.data && <EmployeeLoad employees={activeEmployees} activity={activity} engines={engines} />}
              <div className="employee-directory-body">
                {skillResult && (
                  <Alert
                    type="info"
                    closable
                    onClose={() => setSkillResult(undefined)}
                    title={`已配置 ${skillResult.applied.length} 位，保留已有技能 ${skillResult.kept.length} 位`}
                    description={
                      skillResult.unmatched.length
                        ? `未匹配：${skillResult.unmatched.join("、")}，可到配置中选择模板。`
                        : undefined
                    }
                  />
                )}
                {employeeSearch.trim() && !visibleEmployees.length && (
                  <p className="employee-note">没有匹配的员工</p>
                )}
                <div className="employee-directory-grid">
                  {visibleEmployees.map((e) => (
                    <button
                      key={e.id}
                      type="button"
                      className="employee-directory-card"
                      onClick={() => changeEmployee(e.id)}
                    >
                      <EmployeeAvatar employee={e} />
                      <span className="employee-directory-meta">
                        <strong className="employee-directory-title">
                          <span className="employee-directory-name">{e.name}</span>
                          {(e.generation || 1) > 1 && (
                            <span className="employee-gen-badge">
                              Gen-{e.generation}
                            </span>
                          )}
                        </strong>
                        <small>
                          {employeeKindLabels[e.kind]}
                          {e.archived
                            ? " · 已归档"
                            : e.activeTasks
                              ? ` · 执行中 ${e.activeTasks}`
                              : activity?.sessions.some(s => s.employeeId === e.id)
                                ? " · 已接单"
                              : e.queuedTasks
                                ? ` · 排队 ${e.queuedTasks}`
                              : !e.accepting
                                ? " · 暂停接单"
                                : " · 空闲"}
                          {e.growthStats && e.growthStats.completedSteps > 0
                            ? ` · 通过率 ${e.growthStats.firstPassRate}%`
                            : ""}
                          {(e.lessons?.length || 0) > 0
                            ? ` · ${e.lessons.length} 条守则`
                            : ""}
                          {e.costStats && e.costStats.totalCostRmb > 0
                            ? ` · 30天 ¥${e.costStats.totalCostRmb.toFixed(2)}`
                            : ""}
                        </small>
                        <div style={{ marginTop: 4 }}>
                          {e.workModel.mode === "auto" ? (
                            <span
                              style={{
                                fontSize: 11,
                                color: "var(--app-text-muted, rgba(148, 163, 184, 0.8))",
                              }}
                            >
                              智能路由
                            </span>
                          ) : (
                            <Tag
                              color="warning"
                              style={{ marginInlineEnd: 0, fontSize: 11, lineHeight: "16px" }}
                            >
                              固定模型
                            </Tag>
                          )}
                        </div>
                        {activity?.sessions.filter(s => s.employeeId === e.id).map((s, i) => (
                          <small key={i} className="employee-session" title={[agentLabel(s), s.model].filter(Boolean).join(" · ")}>
                            {agentLabel(s)}
                          </small>
                        ))}
                      </span>
                    </button>
                  ))}
                </div>
              </div>
              {workflowOpen && <EmployeeWorkflowLibrary
                key={user.id}
                mode={reviewMode}
                employees={activeEmployees}
                onClose={() => setWorkflowOpen(false)}
                onCreated={task => {
                  setWorkflowOpen(false);
                  void refresh();
                  setTaskPage(1);
                  changeEmployee(task.origin === "direct" && task.employeeId ? task.employeeId : groupRoomPrefix + task.id);
                  message.success("已创建员工任务");
                }}
              />}
              <Modal
                open={actuaryOpen}
                onCancel={() => setActuaryOpen(false)}
                footer={null}
                width={760}
                title="Token 消耗精算师 · 全局成本审计与降本处方"
              >
                <div className="actuary-modal-body">
                  <div className="actuary-audit-toolbar">
                    <span>统计周期</span>
                    <Segmented
                      size="small"
                      value={actuaryDays}
                      onChange={(v) => setActuaryDays(Number(v))}
                      options={[
                        { label: "近 7 天", value: 7 },
                        { label: "近 30 天", value: 30 },
                        { label: "近 90 天", value: 90 },
                      ]}
                    />
                  </div>
                  {actuaryAudit.isLoading ? (
                    <div style={{ padding: 28, textAlign: "center" }}>
                      <Spin />
                    </div>
                  ) : actuaryAudit.data ? (
                    <>
                      <div className="employee-growth-metrics">
                        <div className="employee-growth-metric">
                          <span>累计消耗费用</span>
                          <strong>
                            ¥{actuaryAudit.data.totalCostRmb.toFixed(2)}
                          </strong>
                        </div>
                        <div className="employee-growth-metric">
                          <span>精算已省费用</span>
                          <strong>
                            ¥{actuaryAudit.data.estimatedSavedRmb.toFixed(2)}
                          </strong>
                        </div>
                        <div className="employee-growth-metric">
                          <span>缓存命中率</span>
                          <strong>{actuaryAudit.data.cacheHitRate}%</strong>
                        </div>
                        <div className="employee-growth-metric">
                          <span>返工浪费占比</span>
                          <strong>{actuaryAudit.data.reworkWasteRate}%</strong>
                        </div>
                      </div>
                      <div className="actuary-saving-pills">
                        <Tag>统计任务 {actuaryAudit.data.totalRuns} 场</Tag>
                        <Tag>模型调用 {actuaryAudit.data.totalCalls} 次</Tag>
                        <Tag color="cyan">
                          本机静默执行 {actuaryAudit.data.localSilentJobs} 次
                        </Tag>
                        <Tag color="geekblue">
                          0 Token 代码初审拦截{" "}
                          {actuaryAudit.data.codeRefereeBlocked} 次
                        </Tag>
                        <Tag>
                          级联升档 {actuaryAudit.data.cascadeEscalations} 次
                        </Tag>
                      </div>
                      <div className="actuary-section">
                        <h4>精算师降本处方</h4>
                        <div className="employee-lesson-list">
                          {actuaryAudit.data.recommendations.map((rec) => (
                            <div key={rec.id} className="employee-lesson-item">
                              <div className="employee-lesson-body">
                                <div className="employee-lesson-meta">
                                  <Tag
                                    color={
                                      rec.severity === "high"
                                        ? "red"
                                        : rec.severity === "medium"
                                          ? "orange"
                                          : "green"
                                    }
                                    className="employee-lesson-tag"
                                  >
                                    {rec.severity === "high"
                                      ? "高优降本"
                                      : rec.severity === "medium"
                                        ? "建议调优"
                                        : "运行良好"}
                                  </Tag>
                                  <strong>{rec.title}</strong>
                                  {rec.estimatedMonthlySaveRmb > 0 && (
                                    <small>
                                      预计月省 ¥
                                      {rec.estimatedMonthlySaveRmb.toFixed(2)}
                                    </small>
                                  )}
                                </div>
                                <p>{rec.detail}</p>
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>
                      {actuaryAudit.data.byModel.length > 0 && (
                        <div className="actuary-section">
                          <h4>模型消耗排行</h4>
                          <div className="actuary-table">
                            {actuaryAudit.data.byModel.map((m) => (
                              <div key={m.model} className="actuary-table-row">
                                <span title={m.model}>{m.model}</span>
                                <small>
                                  {m.calls}次 ·{" "}
                                  {m.totalTokens >= 1000
                                    ? `${(m.totalTokens / 1000).toFixed(1)}k`
                                    : m.totalTokens}{" "}
                                  Tokens · 缓存 {m.cacheHitRate}%
                                </small>
                                <strong>¥{m.costRmb.toFixed(3)}</strong>
                              </div>
                            ))}
                          </div>
                        </div>
                      )}
                      {actuaryAudit.data.topRuns.length > 0 && (
                        <div className="actuary-section">
                          <h4>高耗任务 Top 6</h4>
                          <div className="actuary-table">
                            {actuaryAudit.data.topRuns.map((run) => (
                              <div key={run.runId} className="actuary-table-row">
                                <span title={run.groupName}>{run.groupName}</span>
                                <small>
                                  {run.totalTokens >= 1000
                                    ? `${(run.totalTokens / 1000).toFixed(1)}k`
                                    : run.totalTokens}{" "}
                                  Tokens
                                  {run.reworkCostRmb > 0
                                    ? ` · 返工 ¥${run.reworkCostRmb.toFixed(2)}`
                                    : ""}
                                  {run.localSilentJobs > 0
                                    ? ` · 本机静默 ${run.localSilentJobs}次`
                                    : ""}
                                </small>
                                <strong>¥{run.costRmb.toFixed(3)}</strong>
                              </div>
                            ))}
                          </div>
                        </div>
                      )}
                    </>
                  ) : (
                    <Empty description="暂无计费审计记录，发起协作任务后精算师会自动生成报告" />
                  )}
                </div>
              </Modal>
              <EvolutionLabModal
                open={evolutionOpen}
                onClose={() => setEvolutionOpen(false)}
                employees={employees}
                onMutated={() => void refresh()}
              />
            </div>
          ) : inGroupsHome ? (
            <TaskGroupListView
              employees={employees}
              tasks={history.filter(
                (t) =>
                  t.origin === "dispatch" ||
                  t.employeeIds.length > 1 ||
                  !!t.groupName,
              )}
              loading={tasks.isLoading}
              error={tasks.error}
              catalog={catalog.data}
              goal={draft.goal}
              attachments={draft.attachments}
              employeeIds={draft.employeeIds}
              sending={sending}
              submitError={error}
              reviewMode={reviewMode}
              onReviewModeChange={changeReviewMode}
              viewMode={homeView}
              onViewModeChange={setHomeView}
              composerOpen={composerOpen}
              onComposerOpenChange={setComposerOpen}
              boardContent={
                <AssistantEmployeeBoard
                  employees={employees}
                  tasks={history}
                  loading={tasks.isLoading}
                  error={tasks.error}
                  refresh={refresh}
                  control={control}
                  reuse={reuse}
                  onOpenTask={(task, supplement) => {
                    if (
                      !supplement &&
                      (task.origin === "dispatch" ||
                        task.employeeIds.length > 1 ||
                        !!task.groupName)
                    ) {
                      changeEmployee(groupRoomPrefix + task.id);
                      return;
                    }
                    const target =
                      task.origin === "direct" ? task.employeeId : undefined;
                    if (supplement && task.inputRequestId) {
                      const targetScope =
                        user.id + ":" + (target || "dispatch");
                      setDrafts((all) => ({
                        ...all,
                        [targetScope]: {
                          ...(all[targetScope] || {
                            goal: "",
                            attachments: { attachments: [] },
                            employeeIds: [],
                          }),
                          replyTo: {
                            taskId: task.id,
                            requestId: task.inputRequestId!,
                            title: task.goal,
                          },
                        },
                      }));
                    }
                    changeEmployee(target);
                  }}
                  onDispatchNew={() => {
                    setHomeView("groups");
                    setComposerOpen(true);
                    changeEmployee(undefined);
                  }}
                />
              }
              onGoalChange={(goal) => updateDraft({ goal })}
              onAttachmentsChange={(attachments) =>
                updateDraft({ attachments })
              }
              onEmployeeIdsChange={(employeeIds) =>
                updateDraft({ employeeIds })
              }
              onCreateGroup={() => void send()}
              onOpenGroup={(id) => changeEmployee(groupRoomPrefix + id)}
              onDeleteGroup={deleteTaskGroup}
              deletingGroupId={deletingGroupId}
              onRetryLoad={() => void tasks.refetch()}
              onApplyPreset={(presetGoal) => updateDraft({ goal: presetGoal })}
            />
          ) : inGroupRoom && groupTaskId ? (
            <TaskGroupRoomView
              taskId={groupTaskId}
              employees={employees}
              summaryTask={history.find((t) => t.id === groupTaskId)}
              onBack={() => changeEmployee(undefined)}
              onControl={control}
              onReuseFiles={(files) => {
                const targetScope = user.id + ":" + groupsEntry;
                setDrafts((all) => ({
                  ...all,
                  [targetScope]: {
                    goal: all[targetScope]?.goal || "",
                    employeeIds: all[targetScope]?.employeeIds || [],
                    attachments: {
                      attachments: [
                        ...new Map(
                          [
                            ...(all[targetScope]?.attachments.attachments || []),
                            ...files,
                          ].map((f) => [f.id, f]),
                        ).values(),
                      ].slice(0, 6),
                    },
                    replyTo: null,
                  },
                }));
                setHomeView("groups");
                setComposerOpen(true);
                changeEmployee(undefined);
                message.success("已附加产物到建群面板");
              }}
              onQuickCreateInGroup={(presetGoal, empIds, seedFiles) => {
                const targetScope = user.id + ":" + groupsEntry;
                setDrafts((all) => ({
                  ...all,
                  [targetScope]: {
                    goal: presetGoal,
                    employeeIds: empIds.slice(0, maxEmployeesPerTask),
                    attachments: {
                      attachments: seedFiles.slice(0, 6),
                    },
                    replyTo: null,
                  },
                }));
                setHomeView("groups");
                setComposerOpen(true);
                changeEmployee(undefined);
              }}
            />
          ) : (
            <>
              {(history.length > taskPageSize || onlyUnfinished) && (
                <div className="employee-list-navigation">
                  <Checkbox
                    checked={onlyUnfinished}
                    onChange={(event) => {
                      setOnlyUnfinished(event.target.checked);
                      setTaskPage(1);
                    }}
                  >
                    仅未结束（{unfinished.length}）
                  </Checkbox>
                  <EmployeeListPager
                    label="员工任务分页"
                    page={visibleTaskPage}
                    pages={taskPages}
                    onChange={setTaskPage}
                  />
                </div>
              )}
              <div className="employee-chat-history" ref={chatHistory}>
                {tasks.isLoading && <Spin />}
                {tasks.error && (
                  <Alert
                    type="error"
                    title={tasks.error.message}
                    action={
                      <Button size="small" onClick={() => void tasks.refetch()}>
                        重试
                      </Button>
                    }
                  />
                )}
                {!visibleTasks.length && !tasks.isLoading && (
                  <Empty
                    image={Empty.PRESENTED_IMAGE_SIMPLE}
                    description={
                      onlyUnfinished
                        ? "暂无未结束任务"
                        : employee
                          ? `把任务交给${employee.name}`
                          : "让小序组织员工一起完成任务"
                    }
                  />
                )}{" "}
                {visibleTasks
                  .slice()
                  .reverse()
                  .map((task) => (
                    <TaskCard
                      key={task.id}
                      task={task}
                      control={control}
                      onContinue={!employee?.archived ? continueTask : undefined}
                      reuse={reuse}
                      onOpenGroup={
                        task.origin === "dispatch" ||
                        task.employeeIds.length > 1 ||
                        !!task.groupName
                          ? () => changeEmployee(groupRoomPrefix + task.id)
                          : undefined
                      }
                      onSupplement={
                        !employee?.archived &&
                        sameConversation(task) &&
                        !sending &&
                        !uploading &&
                        (usesUnifiedWorkbenchComposer ||
                          task.inputRequestId !== replyTo?.requestId)
                          ? () => {
                              if (usesUnifiedWorkbenchComposer) {
                                hub.workbench?.stageEmployeeInput?.({
                                  mode: employee ? "employee" : "group-reply",
                                  employeeId: employee?.id,
                                  employeeName: employee?.name,
                                  replyTo: employeeReplyTarget(task) || undefined,
                                  focus: true,
                                });
                                return;
                              }
                              updateDraft({
                                replyTo: employeeReplyTarget(task),
                              });
                              composerInput.current?.focus();
                            }
                          : undefined
                      }
                      onCopyRequest={
                        !employee?.archived &&
                        sameConversation(task) &&
                        (usesUnifiedWorkbenchComposer || emptyDraft) &&
                        !sending &&
                        !uploading
                          ? () => {
                              if (usesUnifiedWorkbenchComposer) {
                                hub.workbench?.stageEmployeeInput?.({
                                  mode: employee ? "employee" : "employees",
                                  employeeId: employee?.id,
                                  employeeName: employee?.name,
                                  text: task.goal,
                                  attachments: task.attachments,
                                  focus: true,
                                });
                                return;
                              }
                              updateDraft({
                                replyTo: null,
                                goal: task.goal,
                                attachments: { attachments: task.attachments },
                                employeeIds:
                                  task.origin === "dispatch"
                                    ? task.employeeIds
                                    : [],
                              });
                              composerInput.current?.focus({ cursor: "end" });
                            }
                          : undefined
                      }
                    />
                  ))}
              </div>
              {!employee?.archived && !usesUnifiedWorkbenchComposer && (
                <div className="employee-composer">
                  {replyTo && (
                    <div className="employee-reply-target">
                      <span title={replyTo.title}>
                        补充原任务 · {replyTo.title}
                      </span>
                      <Button
                        type="text"
                        size="small"
                        disabled={sending || uploading}
                        onClick={() => updateDraft({ replyTo: null })}
                      >
                        另开任务
                      </Button>
                    </div>
                  )}
                  {!employee && !replyTo && (
                    <Select
                      mode="multiple"
                      aria-label="协作员工"
                      placeholder="自动从允许派单的员工中安排"
                      value={draft.employeeIds}
                      disabled={sending}
                      showSearch={employeeOptionSearch}
                      maxCount={maxEmployeesPerTask}
                      maxTagCount="responsive"
                      options={activeEmployees
                        .filter((e) => e.allowDispatch && e.accepting)
                        .map((e) => ({
                          value: e.id,
                          label: e.name,
                          kindLabel: employeeKindLabels[e.kind],
                        }))}
                      onChange={(employeeIds) => updateDraft({ employeeIds })}
                    />
                  )}
                  {!employee &&
                    !replyTo &&
                    draft.employeeIds.length >= maxEmployeesPerTask && (
                      <p className="employee-note">
                        每次派单最多选择 {maxEmployeesPerTask} 位员工。
                      </p>
                    )}
                  {!employee &&
                    !history.length &&
                    employees.some((e) => e.kind === "image") &&
                    employees.some((e) => e.kind === "video") && (
                      <button
                        className="employee-chain-preset"
                        onClick={() =>
                          updateDraft({
                            goal: "根据我上传的商品图片：修图并验收，通过后制作视频并验收，交付图片和视频文件。保持服装版型、颜色和细节一致。",
                          })
                        }
                      >
                        修图 → 质检 → 视频 → 质检
                      </button>
                    )}
                  {employee && ["writing", "image"].includes(employee.kind) && !replyTo && !sending && (
                    <div className="employee-direct-presets">
                      <Select
                          size="small"
                          aria-label="交办验收方式"
                          value={reviewMode}
                          onChange={changeReviewMode}
                          options={[...employeeReviewOptions]}
                      />
                      <EmployeeDirectPresets employee={employee} goal={draft.goal} files={draft.attachments.attachments}
                        onFill={(goal) => {
                          updateDraft({ goal });
                          composerInput.current?.focus({ cursor: "end" });
                        }}
                      />
                    </div>
                  )}
                  <Input.TextArea
                    ref={composerInput}
                    aria-label={replyTo ? "补充员工任务" : "交办员工任务"}
                    placeholder={
                      replyTo
                        ? "填写补充说明，或用＋上传缺少的素材…"
                        : employee
                          ? `交给${employee.name}的任务…`
                          : "描述目标，小序会安排员工…"
                    }
                    value={draft.goal}
                    maxLength={8000}
                    disabled={sending}
                    autoSize={{ minRows: 3, maxRows: 8 }}
                    onChange={(e) => updateDraft({ goal: e.target.value })}
                    onPaste={sending ? undefined : attachmentUploads.paste}
                    onKeyDown={(e) => {
                      if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
                        e.preventDefault();
                        void send();
                      }
                    }}
                  />
                  {mentionsLocalPath && (
                    <Alert
                      type={readyLocalPythonDevice ? "success" : "info"}
                      showIcon
                      style={{ marginTop: 8 }}
                      title={
                        readyLocalPythonDevice
                          ? `已连接本机桌面助手（${readyLocalPythonDevice.name} · ${formatLocalAccelSummary(readyLocalPythonDevice.localPythonEnv)}）`
                          : "云端 AI 员工默认无法直接读取本机磁盘路径"
                      }
                      description={
                        readyLocalPythonDevice
                          ? readyLocalPythonDevice.localPythonEnv?.ready
                            ? "零上传极速模式已就绪：发送后将按公司知识库规范直接在本机多核/显卡加速处理原片或视频，高清成品留在本机，仅自动回传压缩预览图供质检与展示。"
                            : "检测到你的本机 Python 修图/剪辑环境尚未初始化，首次下发任务时桌面端会自动配置独立 Python / OpenCV / FFmpeg 环境并开启多核/显卡加速处理，高清成品保留在本机。"
                          : "请打开并连接最新版「小序桌面端」（并开启跨窗口操作授权）直跑本机极速原片处理；或点击右侧「选择文件夹上传」走云端处理（每批最多 6 张）。"
                      }
                      action={
                        <Button
                          size="small"
                          type={readyLocalPythonDevice ? "default" : "primary"}
                          disabled={sending || uploading}
                          onClick={() => folderUploadTrigger.current?.click()}
                        >
                          选择文件夹上传
                        </Button>
                      }
                    />
                  )}
                  <AgentComposer
                    value={draft.attachments}
                    change={(attachments) => updateDraft({ attachments })}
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
                        shape="circle"
                        aria-label={replyTo ? "提交补充资料" : "发送员工任务"}
                        icon={<SendOutlined />}
                        loading={sending}
                        disabled={uploading || !canSend}
                        onClick={() => void send()}
                      />
                    }
                  />
                  {error && <Alert type="error" title={error} />}{" "}
                  {catalog.data && !catalog.data.ready && (
                    <p className="employee-note">
                      创作连接尚未启用或验证，请在 AI 模型管理中配置。
                    </p>
                  )}
                  {employee && !employee.accepting && (
                    <p className="employee-note">
                      该员工已暂停接单，新任务会排队等待。
                    </p>
                  )}
                </div>
              )}
            </>
          )}
        </div>
      )}
      </div>
      {showStageComposer && (
        <div className="employee-stage-composer-slot">
          {hub.compose("codex")}
        </div>
      )}
    </>
  );

  if (hub.workbench) {
    return (
      <section
        className="employee-panel employee-stage-split"
        aria-label="AI 员工工作台"
      >
        <WorkspaceDualSidebar
          activeRail={inKnowledge ? "knowledge" : "employees"}
          title={inKnowledge ? "公司知识库" : "AI 员工"}
          ariaLabel="AI 员工与知识库导航"
          closeLabel="收起右侧工具栏"
          onClose={() => hub.workbench?.setStage("ambient", { effect: "depth" })}
          onSelectEmployees={() => {
            if (inKnowledge) changeEmployee(undefined);
          }}
          onSelectKnowledge={() => {
            if (!knowledgeView) return;
            setActiveKnowledgeItem("overview");
            changeEmployee(knowledgeEntry);
            hub.workbench?.openKnowledge();
          }}
          headerActions={
            inKnowledge ? (
              <Button
                type="text"
                size="small"
                icon={<PlusOutlined />}
                aria-label="新建知识笔记"
                title="新建知识笔记"
                onClick={() => {
                  setActiveKnowledgeItem("new");
                  hub.workbench?.openKnowledge("new");
                }}
              />
            ) : (
              <Button
                type="text"
                size="small"
                icon={<PlusOutlined />}
                aria-label="新建员工"
                title="新建员工"
                disabled={sending}
                onClick={() => changeEmployee("new")}
              />
            )
          }
        >
          {inKnowledge ? (
            <>
              <div className="workspace-sublist-section">
                <button
                  type="button"
                  className={`workspace-sublist-row${activeKnowledgeItem === "overview" ? " is-active" : ""}`}
                  onClick={() => {
                    setActiveKnowledgeItem("overview");
                    hub.workbench?.openKnowledge();
                  }}
                >
                  <span className="workspace-sublist-icon" data-tone="violet">
                    <ApartmentOutlined />
                  </span>
                  <span className="workspace-sublist-row-text">知识星球全景</span>
                </button>
              </div>
              <div className="workspace-sublist-section">
                <div className="workspace-sublist-group-label">
                  <span>知识笔记</span>
                  {knowledgeNotes.length > 0 && (
                    <span>{knowledgeNotes.length}</span>
                  )}
                </div>
                {groupedKnowledgeNotes.length > 0 ? (
                  groupedKnowledgeNotes.map((group) => {
                    const collapsed = Boolean(
                      collapsedCategories[group.category],
                    );
                    return (
                      <div
                        key={group.category}
                        className="workspace-sublist-category-group"
                      >
                        <button
                          type="button"
                          className="workspace-sublist-category-toggle"
                          aria-expanded={!collapsed}
                          data-tone={getKnowledgeCategoryTone(group.category)}
                          onClick={() =>
                            setCollapsedCategories((prev) => ({
                              ...prev,
                              [group.category]: !prev[group.category],
                            }))
                          }
                        >
                          <span
                            className="workspace-sublist-category-dot"
                            aria-hidden
                          />
                          <span className="workspace-sublist-category-name">
                            {group.category}
                          </span>
                          <span className="workspace-sublist-category-count">
                            {group.notes.length}
                          </span>
                          <span
                            className={`workspace-sublist-category-caret${collapsed ? " is-collapsed" : ""}`}
                            aria-hidden
                          >
                            <DownOutlined />
                          </span>
                        </button>
                        {!collapsed &&
                          group.notes.map((note) => {
                            const tagText = note.tags?.length
                              ? ` · ${note.tags.map((t) => `#${t}`).join(" ")}`
                              : "";
                            const isLocked = Boolean(note.sharedReadOnly);
                            return (
                              <button
                                key={note.id}
                                type="button"
                                className={`workspace-sublist-row workspace-sublist-row--indented${activeKnowledgeItem === note.id ? " is-active" : ""}${isLocked ? " is-locked" : ""}`}
                                title={
                                  isLocked
                                    ? `[${group.category}] ${note.title}（超级管理员保密授权 · 仅 AI 员工可用，详情不可查看）`
                                    : `[${group.category}] ${note.title}${tagText}`
                                }
                                onClick={() => {
                                  if (isLocked) {
                                    message.info(
                                      "该笔记为超级管理员保密授权，仅允许您的 AI 员工在执行任务时检索引用，详情不可查看",
                                    );
                                    return;
                                  }
                                  setActiveKnowledgeItem(note.id);
                                  hub.workbench?.openKnowledge({ id: note.id });
                                }}
                              >
                                <span
                                  className="workspace-sublist-icon"
                                  data-tone={isLocked ? "amber" : "violet"}
                                >
                                  {isLocked ? (
                                    <LockOutlined />
                                  ) : (
                                    <FileMarkdownOutlined />
                                  )}
                                </span>
                                <span className="workspace-sublist-row-text">
                                  {note.title}
                                </span>
                              </button>
                            );
                          })}
                      </div>
                    );
                  })
                ) : (
                  <div className="workspace-sublist-empty">
                    {knowledgeDirectory.isPending
                      ? "正在载入笔记目录…"
                      : "暂无公司知识笔记"}
                  </div>
                )}
              </div>
            </>
          ) : (
            <>
              <div className="workspace-sublist-section">
                <button
                  type="button"
                  className={`workspace-sublist-row${inDirectory || creating ? " is-active" : ""}`}
                  disabled={sending || uploading}
                  onClick={() => changeEmployee(directoryEntry)}
                >
                  <span className="workspace-sublist-icon" data-tone="blue">
                    <TeamOutlined />
                  </span>
                  <span className="workspace-sublist-row-text">全员管理</span>
                  {activeEmployees.length > 0 && (
                    <span className="workspace-sublist-row-meta">
                      {activeEmployees.length}
                    </span>
                  )}
                </button>
                <button
                  type="button"
                  className={`workspace-sublist-row${inGroupsHome ? " is-active" : ""}`}
                  disabled={sending || uploading}
                  onClick={() => changeEmployee(undefined)}
                >
                  <span className="workspace-sublist-icon" data-tone="teal">
                    <ApartmentOutlined />
                  </span>
                  <span className="workspace-sublist-row-text">子任务执行群</span>
                  {sidebarGroupTasks.length > 0 && (
                    <span className="workspace-sublist-row-meta">
                      {sidebarGroupTasks.length}
                    </span>
                  )}
                </button>
              </div>
              <div className="workspace-sublist-section">
                <div className="workspace-sublist-group-label">
                  <span>执行群列表</span>
                  <Button
                    type="text"
                    size="small"
                    icon={<PlusOutlined />}
                    aria-label="新建协作任务"
                    title="新建协作任务"
                    onClick={() => {
                      changeEmployee(undefined);
                      setHomeView("groups");
                      setComposerOpen(true);
                    }}
                  />
                </div>
                {sidebarGroupTasks.length > 0 ? (
                  sidebarGroupTasks.map((task) => {
                    const activeRoom = inGroupRoom && groupTaskId === task.id;
                    const running = teamActive(task.status);
                    const title =
                      task.groupName || defaultTaskGroupName(task.goal);
                    return (
                      <div
                        key={task.id}
                        className={`workspace-sublist-row-wrap${activeRoom ? " is-active" : ""}`}
                      >
                        <button
                          type="button"
                          className={`workspace-sublist-row${activeRoom ? " is-active" : ""}`}
                          title={title}
                          onClick={() =>
                            changeEmployee(groupRoomPrefix + task.id)
                          }
                        >
                          <span
                            className="workspace-sublist-icon"
                            data-tone={
                              running
                                ? "teal"
                                : task.status === "NEEDS_USER"
                                  ? "amber"
                                  : "blue"
                            }
                          >
                            <i
                              className="employee-group-dot"
                              data-status={
                                running
                                  ? "busy"
                                  : task.status === "NEEDS_USER"
                                    ? "warn"
                                    : "done"
                              }
                              aria-hidden="true"
                            />
                          </span>
                          <span className="workspace-sublist-row-text">
                            {title}
                          </span>
                        </button>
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
                            void deleteTaskGroup(task.id);
                          }}
                          onCancel={(ev) => ev?.stopPropagation()}
                        >
                          <button
                            type="button"
                            className="workspace-sublist-row-action"
                            aria-label={`删除执行群 ${title}`}
                            title="删除执行群"
                            disabled={deletingGroupId === task.id}
                            onClick={(ev) => ev.stopPropagation()}
                          >
                            <DeleteOutlined />
                          </button>
                        </Popconfirm>
                      </div>
                    );
                  })
                ) : (
                  <div className="workspace-sublist-empty">暂无子任务执行群</div>
                )}
              </div>
            </>
          )}
        </WorkspaceDualSidebar>
        <div className="employee-stage-main">
          {showStageTopbar && (
            <header className="employee-panel-heading employee-stage-topbar">
              <div className="employee-stage-topbar-title">
                {employee ? (
                  <EmployeeAvatar employee={employee} />
                ) : (
                  <TeamOutlined />
                )}
                <strong>{stageHeadingTitle}</strong>
                {employee && (
                  <span
                    className="employee-current-status"
                    role="status"
                    title={employeeStatus}
                  >
                    {employeeStatus}
                  </span>
                )}
              </div>
              {employee && (
                <div className="employee-constellation-actions">
                  <Button
                    type="text"
                    size="small"
                    icon={editingEmployee ? <LeftOutlined /> : <SettingOutlined />}
                    aria-label={settingsLabel}
                    title={settingsLabel}
                    disabled={sending || uploading}
                    onClick={() => setEditingEmployee(!editingEmployee)}
                  />
                </div>
              )}
            </header>
          )}
          {stageMainBody}
        </div>
      </section>
    );
  }

  return (
    <section className="employee-panel" aria-label="AI 员工工作台">
      <header className="employee-panel-heading">
        {employee ? (
          <span
            title={`${employeeKindLabels[employee.kind]} · ${employeeStatus}${employee.queuedTasks ? ` · 排队 ${employee.queuedTasks}` : ""}`}
          >
            <EmployeeAvatar employee={employee} />
          </span>
        ) : (
          <span
            className="employee-avatar employee-dispatch-avatar"
            aria-hidden
          >
            {creating ? <UserOutlined /> : <TeamOutlined />}
          </span>
        )}
        <Select
          className="employee-switcher"
          variant="borderless"
          size="small"
          aria-label="选择员工"
          showSearch={employeeOptionSearch}
          value={
            inGroupsHome || inGroupRoom ? groupsEntry : selected || groupsEntry
          }
          disabled={sending || uploading}
          onChange={(v) => changeEmployee(v === groupsEntry ? undefined : v)}
          options={[
            { value: groupsEntry, label: "任务执行群" },
            ...employees
              .filter((e) => !e.archived || e.id === selected)
              .map((e) => ({
                value: e.id,
                label: e.name + (e.archived ? " · 已归档" : ""),
                kindLabel: employeeKindLabels[e.kind],
              })),
            ...(creating ? [{ value: "new", label: "新建员工" }] : []),
          ]}
        />
        {employee && (
          <span
            className="employee-current-status"
            role="status"
            title={employeeStatus}
          >
            {employeeStatus}
          </span>
        )}
        <Button
          type="text"
          size="small"
          icon={editing ? <LeftOutlined /> : <SettingOutlined />}
          aria-label={settingsLabel}
          title={settingsLabel}
          disabled={sending || uploading}
          onClick={() => {
            if (creating || inDirectory) changeEmployee();
            else if (employee) setEditingEmployee(!editingEmployee);
            else changeEmployee(directoryEntry);
          }}
        />
        <Button
          type="text"
          size="small"
          icon={<PlusOutlined />}
          aria-label="新建员工"
          title="新建员工"
          onClick={() => changeEmployee("new")}
          disabled={sending}
        />
      </header>
      {stageMainBody}
    </section>
  );
}
