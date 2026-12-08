import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  Alert,
  App,
  Button,
  Empty,
  Input,
  Modal,
  Popconfirm,
  Segmented,
  Select,
  Spin,
} from "antd";
import {
  ApartmentOutlined,
  ArrowLeftOutlined,
  BookOutlined,
  DeleteOutlined,
  EditOutlined,
  FileMarkdownOutlined,
  LeftOutlined,
  LinkOutlined,
  LockOutlined,
  PlusOutlined,
  ReloadOutlined,
  RightOutlined,
  SearchOutlined,
  TagOutlined,
  TeamOutlined,
  UnorderedListOutlined,
  UploadOutlined,
} from "@ant-design/icons";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  classifyKnowledgeNote,
  defaultKnowledgeCategory,
  getKnowledgeCategoryTone,
  knowledgeCategories,
  knowledgeCategoryNames,
  knowledgeContentLimit,
  knowledgeMaxTags,
  knowledgeOverviewSchema,
  knowledgeTagLimit,
  knowledgeTitleLimit,
  type KnowledgeDirectory,
  type KnowledgeNote,
  type KnowledgeNoteSummary,
  type KnowledgeRevision,
  type KnowledgeShareUser,
} from "../../../packages/contracts/src/assistant-knowledge";
import { useEmployeeDirectory } from "./assistant-employees";
import { useAssistantHub } from "./assistant-hub-context";
import { api } from "./api";
import { copyTextToClipboard } from "./copyable-code";
import { useUser } from "./shared";
import { SkillMarkdownView } from "./skill-markdown-view";
import { WorkspaceKnowledgeGraph } from "./workspace-knowledge-graph";
import {
  creativeHubSections,
  useWorkspaceCreativeAssets,
  type CreativeHubSection,
} from "./workspace-creative-hub";
import "./assistant-knowledge.css";

const root = "/my-workspace/assistant/knowledge";
const confidentialLockedNotice =
  "该笔记为超级管理员保密授权，仅允许您的 AI 员工在执行任务时检索引用，详情不可查看";
type Selection = { id: string; version?: number };
export type KnowledgeTarget = {
  key: string;
  destination?: Selection | "new";
};
type Draft = Pick<
  KnowledgeNote,
  "id" | "title" | "content" | "version" | "employeeIds"
> & {
  category?: string;
  tags?: string[];
  tagsLocked?: boolean;
  sharedUserIds?: string[];
};
type EmployeeChoice = { id: string; name: string; archived: boolean };
const formatTime = (date: string) =>
  new Date(date).toLocaleString("zh-CN", { hour12: false });
const blankDraft = (): Draft => ({
  id: crypto.randomUUID(),
  title: "",
  content: "",
  version: 0,
  employeeIds: [],
  category: "",
  tags: [],
  tagsLocked: false,
  sharedUserIds: [],
});

const knowledgeViews = [
  { value: "graph", label: "知识图谱", icon: <ApartmentOutlined /> },
  { value: "list", label: "笔记列表", icon: <UnorderedListOutlined /> },
] as const;

function useKnowledgeDirectory(
  userId: string,
  query: string,
  enabled: boolean,
) {
  return useQuery({
    queryKey: ["assistant-knowledge", userId, "directory", query],
    enabled,
    queryFn: async ({ signal }) => {
      const { data } = await api(
        query ? `${root}?q=${encodeURIComponent(query)}` : root,
        "GET",
        undefined,
        undefined,
        { signal },
      );
      const result = data as KnowledgeDirectory | null;
      if (
        !Array.isArray(result?.notes) ||
        !Array.isArray(result.links) ||
        !result.notes.every(
          (note) =>
            typeof note?.id === "string" &&
            typeof note.title === "string" &&
            Array.isArray(note.employeeIds),
        ) ||
        !result.links.every(
          (link) =>
            typeof link?.sourceId === "string" &&
            typeof link.targetId === "string",
        )
      )
        throw new Error("无法读取知识库目录");
      return result;
    },
  });
}

function useKnowledgeShareUsers(userId: string, enabled: boolean) {
  return useQuery({
    queryKey: ["assistant-knowledge", userId, "share-users"],
    enabled,
    staleTime: 60_000,
    queryFn: async ({ signal }) => {
      const { data } = await api(
        `${root}/share-users`,
        "GET",
        undefined,
        undefined,
        { signal },
      );
      return Array.isArray(data) ? (data as KnowledgeShareUser[]) : [];
    },
  });
}

export function WorkspaceKnowledgeCard() {
  const { allowed, workbench } = useAssistantHub();
  const { message } = App.useApp();
  const user = useUser();
  const [view, setView] = useState<"graph" | "list">("graph");
  const enabled = allowed && !!workbench;
  const overview = useQuery({
    queryKey: ["assistant-knowledge", user.id, "directory", { overview: true }],
    enabled: enabled && view === "list",
    staleTime: 30000,
    queryFn: async ({ signal }) => {
      const { data } = await api(
        `${root}/overview`,
        "GET",
        undefined,
        undefined,
        { signal },
      );
      return knowledgeOverviewSchema.parse(data);
    },
  });
  const directory = useKnowledgeDirectory(
    user.id,
    "",
    enabled && view === "graph",
  );
  const employees = useEmployeeDirectory(
    enabled && view === "graph" && !!directory.data?.notes.length,
    // The employee card above already refreshes their shared directory.
    false,
  );
  const activeStaff = useMemo(
    () =>
      employees.data?.employees?.filter((employee) => !employee.archived) || [],
    [employees.data],
  );
  if (!allowed || !workbench) return null;
  const { data, isError } = overview;
  const count =
    view === "graph"
      ? directory.data?.notes.length
      : isError
        ? undefined
        : data?.total;
  return (
    <section
      className="workspace-knowledge-card"
      aria-label="公司知识库速览"
      data-world-ui
    >
      <div className="employee-strip-heading">
        <span className="employee-strip-title">
          公司知识库 {count !== undefined && <small>{count} 篇</small>}
        </span>
        <button
          className="employee-strip-dispatch"
          type="button"
          aria-label="打开公司知识库"
          onClick={() => workbench.openKnowledge()}
        >
          打开 <RightOutlined aria-hidden />
        </button>
        <button
          className="employee-strip-add"
          type="button"
          aria-label="新建笔记"
          title="新建笔记"
          onClick={() => workbench.openKnowledge("new")}
        >
          <PlusOutlined aria-hidden />
        </button>
      </div>
      <Segmented
        className="knowledge-card-switch"
        size="small"
        block
        aria-label="知识库速览视图"
        value={view}
        options={[...knowledgeViews]}
        onChange={setView}
      />
      {view === "graph" ? (
        directory.isError ||
        (!!directory.data?.notes.length && employees.isError) ? (
          <p className="knowledge-card-status">
            图谱加载失败{" "}
            <button
              type="button"
              onClick={() => {
                if (directory.isError) void directory.refetch();
                if (employees.isError) void employees.refetch();
              }}
            >
              重试
            </button>
          </p>
        ) : directory.data?.notes.length === 0 ? (
          <p className="knowledge-card-status">暂无笔记</p>
        ) : !directory.data || !employees.data ? (
          <p className="knowledge-card-status">正在加载图谱…</p>
        ) : (
          <WorkspaceKnowledgeGraph
            compact
            notes={directory.data.notes}
            links={directory.data.links}
            employees={activeStaff}
            onSelectNote={(id) => {
              const targetNote = directory.data?.notes.find(
                (item) => item.id === id,
              );
              if (targetNote?.sharedReadOnly) {
                message.info(confidentialLockedNotice);
                return;
              }
              workbench.openKnowledge({ id });
            }}
          />
        )
      ) : isError ? (
        <p className="knowledge-card-status">
          笔记加载失败{" "}
          <button type="button" onClick={() => void overview.refetch()}>
            重试
          </button>
        </p>
      ) : data?.recent.length ? (
        <>
          <p className="knowledge-card-caption">最近更新</p>
          <ul className="knowledge-card-notes" aria-label="最近更新的笔记">
            {data.recent.map((note) => (
              <li key={note.id}>
                <button
                  type="button"
                  title={
                    note.sharedReadOnly ? confidentialLockedNotice : note.title
                  }
                  onClick={() => {
                    if (note.sharedReadOnly) {
                      message.info(confidentialLockedNotice);
                      return;
                    }
                    workbench.openKnowledge({ id: note.id });
                  }}
                >
                  {note.sharedReadOnly ? (
                    <LockOutlined aria-hidden />
                  ) : (
                    <FileMarkdownOutlined aria-hidden />
                  )}
                  <span>{note.title}</span>
                </button>
              </li>
            ))}
          </ul>
        </>
      ) : (
        <p className="knowledge-card-status">
          {data ? "暂无笔记" : "正在加载笔记…"}
        </p>
      )}
    </section>
  );
}

function KnowledgeEditor({
  initial,
  employees,
  isSuperAdmin = false,
  shareUsers = [],
  inline = false,
  onCancel,
  onSaved,
}: {
  initial: Draft;
  employees: EmployeeChoice[];
  isSuperAdmin?: boolean;
  shareUsers?: KnowledgeShareUser[];
  inline?: boolean;
  onCancel: () => void;
  onSaved: (note: KnowledgeNote) => void;
}) {
  const { modal } = App.useApp();
  const [draft, setDraft] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");
  const [conflict, setConflict] = useState(false);
  const [online, setOnline] = useState<KnowledgeNote>();
  const employeeIds = employees
    .filter((e) => !e.archived && draft.employeeIds.includes(e.id))
    .map((e) => e.id);
  const autoClassified = useMemo(
    () => classifyKnowledgeNote(draft.title, draft.content),
    [draft.title, draft.content],
  );
  const effectiveCategory = draft.tagsLocked
    ? draft.category || autoClassified.category
    : autoClassified.category;
  const effectiveTags = draft.tagsLocked
    ? draft.tags?.length
      ? draft.tags
      : autoClassified.tags
    : autoClassified.tags;
  const dirty = draft !== initial || (!draft.version && !!draft.content);
  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);
  const cancel = () => {
    if (!dirty) onCancel();
    else
      modal.confirm({
        title: "放弃未保存的笔记？",
        okText: "放弃草稿",
        cancelText: "继续编辑",
        onOk: onCancel,
      });
  };
  const save = async () => {
    setBusy(true);
    setFailure("");
    try {
      const { id, version, title, content, tagsLocked, sharedUserIds } = draft;
      onSaved(
        (
          await api(root, "POST", {
            id,
            version,
            title: title.trim(),
            content,
            employeeIds,
            ...(tagsLocked
              ? {
                  category: effectiveCategory,
                  tags: effectiveTags,
                  tagsLocked: true,
                }
              : { tagsLocked: false }),
            ...(isSuperAdmin
              ? {
                  sharedUserIds: (sharedUserIds || []).filter((uid) =>
                    shareUsers.some((u) => u.id === uid),
                  ),
                }
              : {}),
          })
        ).data as KnowledgeNote,
      );
    } catch (error) {
      setFailure((error as Error).message);
      if ((error as { status?: number }).status === 409) setConflict(true);
    } finally {
      setBusy(false);
    }
  };
  const loadOnline = async () => {
    setBusy(true);
    try {
      setOnline((await api(`${root}/${draft.id}`)).data as KnowledgeNote);
    } catch (error) {
      setFailure((error as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const editorBody = (
    <div className="knowledge-editor">
      {failure && (
        <Alert
          showIcon
          type="error"
          title={failure}
          action={
            conflict &&
            !online && (
              <div className="knowledge-actions">
                <Button size="small" loading={busy} onClick={loadOnline}>
                  查看线上版本
                </Button>
                <Button
                  size="small"
                  disabled={busy}
                  onClick={() => {
                    setDraft({
                      ...blankDraft(),
                      title: draft.title,
                      content: draft.content,
                    });
                    setConflict(false);
                    setFailure("");
                  }}
                >
                  转为新笔记草稿
                </Button>
              </div>
            )
          }
        />
      )}
      {online && (
        <section className="knowledge-compare">
          <strong>
            线上第 {online.version} 版 · {online.title}
          </strong>
          <p>
            可读取的员工 ·{" "}
            {online.employeeIds
              .map(
                (id) =>
                  employees.find((e) => e.id === id)?.name || "已归档员工",
              )
              .join("、") || "无"}
          </p>
          <pre>{online.content}</pre>
          <Button
            size="small"
            onClick={() => {
              setDraft({
                ...draft,
                version: online.version,
                employeeIds: online.employeeIds,
              });
              setOnline(undefined);
              setConflict(false);
              setFailure("");
            }}
          >
            保留草稿，按线上权限继续编辑
          </Button>
        </section>
      )}
      <label htmlFor="knowledge-note-title">笔记标题</label>
      <Input
        id="knowledge-note-title"
        maxLength={knowledgeTitleLimit}
        value={draft.title}
        disabled={busy}
        onChange={(e) => setDraft({ ...draft, title: e.target.value })}
        autoFocus
      />
      <label htmlFor="knowledge-note-content">正文 · Markdown</label>
      <Input.TextArea
        id="knowledge-note-content"
        maxLength={knowledgeContentLimit}
        autoSize={{ minRows: inline ? 8 : 6, maxRows: 18 }}
        value={draft.content}
        disabled={busy}
        onChange={(e) => setDraft({ ...draft, content: e.target.value })}
        placeholder="使用 [[笔记标题]] 关联其他笔记"
      />
      <div className="knowledge-editor-taxonomy">
        <div className="knowledge-editor-taxonomy-head">
          <label htmlFor="knowledge-note-category">
            分类与标签{" "}
            <span className="knowledge-taxonomy-mode">
              {draft.tagsLocked ? "已手动指定" : "随内容自动识别"}
            </span>
          </label>
          {draft.tagsLocked && (
            <Button
              type="link"
              size="small"
              disabled={busy}
              onClick={() =>
                setDraft({
                  ...draft,
                  category: "",
                  tags: [],
                  tagsLocked: false,
                })
              }
            >
              恢复自动分类
            </Button>
          )}
        </div>
        <div className="knowledge-editor-taxonomy-fields">
          <Select
            id="knowledge-note-category"
            aria-label="笔记主分类"
            disabled={busy}
            value={effectiveCategory}
            options={knowledgeCategories.map((item) => ({
              value: item.name,
              label: item.name,
            }))}
            onChange={(value) =>
              setDraft({
                ...draft,
                category: value,
                tags: effectiveTags,
                tagsLocked: true,
              })
            }
          />
          <Select
            id="knowledge-note-tags"
            mode="tags"
            aria-label="笔记标签"
            disabled={busy}
            maxCount={knowledgeMaxTags}
            maxTagCount="responsive"
            tokenSeparators={[",", "，", " "]}
            placeholder="输入回车添加自定义标签，或留空自动识别"
            value={effectiveTags}
            onChange={(values) => {
              const cleaned = values
                .map((item) => item.trim().replace(/^#+/, "").slice(0, knowledgeTagLimit))
                .filter(Boolean);
              setDraft({
                ...draft,
                category: effectiveCategory,
                tags: cleaned,
                tagsLocked: cleaned.length > 0,
              });
            }}
          />
        </div>
      </div>
      <label htmlFor="knowledge-note-grants">可读取此笔记的 AI 员工</label>
      <Select
        id="knowledge-note-grants"
        mode="multiple"
        maxTagCount="responsive"
        optionFilterProp="label"
        placeholder="选择员工，留空则仅自己可读"
        value={employeeIds}
        disabled={busy}
        options={employees
          .filter((e) => !e.archived)
          .map((e) => ({ value: e.id, label: e.name }))}
        onChange={(ids) => setDraft({ ...draft, employeeIds: ids })}
      />
      {isSuperAdmin && (
        <>
          <label htmlFor="knowledge-note-share-users">
            跨账号保密授权（站内账号仅见列表，详情保密，其 AI 员工可用）
          </label>
          <Select
            id="knowledge-note-share-users"
            mode="multiple"
            maxTagCount="responsive"
            optionFilterProp="label"
            placeholder="选择授权给站内哪些账号使用，留空则不对外分享"
            value={(draft.sharedUserIds || []).filter((uid) =>
              shareUsers.some((u) => u.id === uid),
            )}
            disabled={busy}
            options={shareUsers.map((u) => ({
              value: u.id,
              label: u.username
                ? `${u.displayName} (${u.username})`
                : u.displayName,
            }))}
            onChange={(ids) => setDraft({ ...draft, sharedUserIds: ids })}
          />
        </>
      )}
    </div>
  );

  if (inline) {
    return (
      <section
        className="knowledge-inline-editor stage-emerge-item"
        aria-label={draft.version ? "编辑笔记" : "新建笔记"}
      >
        <div className="knowledge-inline-editor-head">
          <Button
            type="text"
            size="small"
            icon={<ArrowLeftOutlined />}
            disabled={busy}
            onClick={cancel}
          >
            返回知识库
          </Button>
          <strong>{draft.version ? "编辑笔记" : "新建笔记"}</strong>
          <div className="knowledge-actions">
            <Button size="small" disabled={busy} onClick={cancel}>
              取消
            </Button>
            <Button
              size="small"
              type="primary"
              loading={busy}
              disabled={!draft.title.trim() || !draft.content.trim() || conflict}
              onClick={save}
            >
              保存笔记
            </Button>
          </div>
        </div>
        {editorBody}
      </section>
    );
  }

  return (
    <Modal
      open
      title={draft.version ? "编辑笔记" : "新建笔记"}
      width={720}
      onCancel={cancel}
      closable={!busy}
      mask={{ closable: false }}
      keyboard={!busy}
      footer={[
        <Button key="cancel" disabled={busy} onClick={cancel}>
          取消
        </Button>,
        <Button
          key="save"
          type="primary"
          loading={busy}
          disabled={!draft.title.trim() || !draft.content.trim() || conflict}
          onClick={save}
        >
          保存笔记
        </Button>,
      ]}
    >
      {editorBody}
    </Modal>
  );
}

export function AssistantKnowledgePanel({
  target,
  consumeCreate,
  collapseTools,
  embeddedInEmployees = false,
  onActiveItemChange,
}: {
  target?: KnowledgeTarget;
  consumeCreate: (key: string) => void;
  collapseTools?: ReactNode;
  embeddedInEmployees?: boolean;
  onActiveItemChange?: (item: string) => void;
}) {
  const user = useUser();
  const { workbench } = useAssistantHub();
  const client = useQueryClient();
  const { message } = App.useApp();
  const destination = target?.destination;
  const [selection, select] = useState<Selection | undefined>(
    typeof destination === "object" ? destination : undefined,
  );
  const [view, setView] = useState<"graph" | "list">("graph");
  const [search, setSearch] = useState("");
  const [term, setTerm] = useState("");
  const [selectedCategory, setSelectedCategory] = useState<string>("all");
  const [selectedTag, setSelectedTag] = useState<string>("");
  const [graphLocateId, setGraphLocateId] = useState<string>();
  const [draft, setDraft] = useState<Draft>();
  const [deleting, setDeleting] = useState(false);
  const [readingFile, setReadingFile] = useState(false);
  const [shareTarget, setShareTarget] = useState<KnowledgeNoteSummary | null>(
    null,
  );
  const [shareDraftIds, setShareDraftIds] = useState<string[]>([]);
  const [shareSaving, setShareSaving] = useState(false);
  const isSuperAdmin = Boolean(user.roleCodes?.includes("SUPER_ADMIN"));
  const fileInput = useRef<HTMLInputElement>(null);
  const handledTargetKey = useRef<string | undefined>(target?.key);
  useEffect(() => {
    const timer = window.setTimeout(() => setTerm(search.trim()), 220);
    return () => window.clearTimeout(timer);
  }, [search]);
  const employees = useEmployeeDirectory();
  // 响应左侧导航或快捷卡片的新目标，原位切换视图而不卸载组件。
  useEffect(() => {
    if (!target || handledTargetKey.current === target.key) return;
    handledTargetKey.current = target.key;
    if (target.destination === "new") {
      select(undefined);
      return;
    }
    setDraft(undefined);
    select(
      typeof target.destination === "object" ? target.destination : undefined,
    );
  }, [target]);
  useEffect(() => {
    if (target?.destination === "new" && employees.data && !employees.error) {
      select(undefined);
      setDraft(blankDraft());
      consumeCreate(target.key);
    }
  }, [target, consumeCreate, employees.data, employees.error]);
  // 实时同步当前展示项至左侧侧栏，确保图谱点击、返回全景、保存/删除后高亮一致。
  useEffect(() => {
    if (!onActiveItemChange) return;
    if (draft) {
      onActiveItemChange(draft.version ? draft.id : "new");
    } else if (selection?.id) {
      onActiveItemChange(selection.id);
    } else {
      onActiveItemChange("overview");
    }
  }, [draft, selection?.id, onActiveItemChange]);
  const staff = employees.data?.employees || [];
  const activeStaff = useMemo(
    () => employees.data?.employees.filter((e) => !e.archived) || [],
    [employees.data],
  );
  const scope = ["assistant-knowledge", user.id];
  const query = view === "list" && !selection ? term : "";
  const directory = useKnowledgeDirectory(user.id, query, !selection);
  const shareUsersQuery = useKnowledgeShareUsers(user.id, isSuperAdmin);
  const shareUsers = shareUsersQuery.data || [];
  const openShareModal = (targetNote: KnowledgeNoteSummary) => {
    setShareTarget(targetNote);
    setShareDraftIds(targetNote.sharedUserIds || []);
  };
  const saveUserGrants = async () => {
    if (!shareTarget) return;
    setShareSaving(true);
    try {
      const { data } = await api(
        `${root}/${encodeURIComponent(shareTarget.id)}/user-grants`,
        "POST",
        { userIds: shareDraftIds },
      );
      const updatedIds = Array.isArray(
        (data as { sharedUserIds?: unknown })?.sharedUserIds,
      )
        ? ((data as { sharedUserIds: string[] }).sharedUserIds || [])
        : shareDraftIds;
      client.setQueryData(
        [...scope, "note", shareTarget.id],
        (prev: KnowledgeNote | undefined) =>
          prev ? { ...prev, sharedUserIds: updatedIds } : prev,
      );
      void client.invalidateQueries({ queryKey: [...scope, "directory"] });
      setShareTarget(null);
      message.success(
        updatedIds.length
          ? `已保密授权给 ${updatedIds.length} 个站内账号使用`
          : "已撤回该笔记的跨账号授权",
      );
    } catch (error) {
      message.error((error as Error).message);
    } finally {
      setShareSaving(false);
    }
  };
  const creativeHub = useWorkspaceCreativeAssets(
    Boolean(embeddedInEmployees && !selection),
  );
  const note = useQuery({
    queryKey: [...scope, "note", selection?.id],
    enabled: !!selection,
    queryFn: async ({ signal }) =>
      (
        await api(
          `${root}/${encodeURIComponent(selection!.id)}`,
          "GET",
          undefined,
          undefined,
          { signal },
        )
      ).data as KnowledgeNote,
  });
  const requestedRevision = selection?.version;
  const revision = useQuery({
    queryKey: [...scope, "revision", selection?.id, requestedRevision],
    enabled:
      !!selection &&
      !!requestedRevision &&
      note.data?.version !== requestedRevision,
    queryFn: async ({ signal }) =>
      (
        await api(
          `${root}/${encodeURIComponent(selection!.id)}/versions/${requestedRevision}`,
          "GET",
          undefined,
          undefined,
          { signal },
        )
      ).data as KnowledgeRevision,
  });
  const displayed =
    requestedRevision && requestedRevision !== note.data?.version
      ? revision.data
      : note.data;
  const historical = !!displayed && displayed.version !== note.data?.version;
  const allNotes = directory.data?.notes || [];
  const allLinks = directory.data?.links || [];
  const categoryStats = useMemo(() => {
    const counts = new Map<string, number>();
    for (const item of allNotes) {
      const cat = item.category || defaultKnowledgeCategory;
      counts.set(cat, (counts.get(cat) ?? 0) + 1);
    }
    const ordered: { name: string; count: number }[] = [];
    for (const name of knowledgeCategoryNames) {
      const count = counts.get(name);
      if (count) {
        ordered.push({ name, count });
        counts.delete(name);
      }
    }
    for (const [name, count] of counts.entries()) {
      ordered.push({ name, count });
    }
    return ordered;
  }, [allNotes]);
  const activeCategory =
    selectedCategory === "all" ||
    categoryStats.some((item) => item.name === selectedCategory)
      ? selectedCategory
      : "all";
  const categoryNotes = useMemo(
    () =>
      activeCategory === "all"
        ? allNotes
        : allNotes.filter(
            (item) => (item.category || defaultKnowledgeCategory) === activeCategory,
          ),
    [allNotes, activeCategory],
  );
  const availableTags = useMemo(() => {
    const counts = new Map<string, number>();
    for (const item of categoryNotes) {
      for (const tag of item.tags || []) {
        counts.set(tag, (counts.get(tag) ?? 0) + 1);
      }
    }
    return [...counts.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], "zh-CN"))
      .map(([name, count]) => ({ name, count }));
  }, [categoryNotes]);
  const activeTag =
    selectedTag && availableTags.some((item) => item.name === selectedTag)
      ? selectedTag
      : "";
  const notes = useMemo(
    () =>
      activeTag
        ? categoryNotes.filter((item) => (item.tags || []).includes(activeTag))
        : categoryNotes,
    [categoryNotes, activeTag],
  );
  const links = useMemo(() => {
    const visibleIds = new Set(notes.map((item) => item.id));
    return allLinks.filter(
      ({ sourceId, targetId }) =>
        visibleIds.has(sourceId) && visibleIds.has(targetId),
    );
  }, [allLinks, notes]);
  const graphCreativeNodes = useMemo(() => {
    if (!embeddedInEmployees || !creativeHub.ready) return [];
    const items: Array<{
      id: string;
      title: string;
      employeeIds: string[];
      category: string;
      tags: string[];
    }> = [];
    for (const ch of creativeHub.characters) {
      items.push({
        id: `asset:characters:${ch.id}`,
        title: `形象 · ${ch.name}`,
        employeeIds: ch.employeeIds || [],
        category: "数字人形象",
        tags: ["形象库"],
      });
    }
    for (const v of creativeHub.voices) {
      items.push({
        id: `asset:voices:${v.id}`,
        title: `音色 · ${v.name}`,
        employeeIds: v.employeeIds || [],
        category: "数字人音频",
        tags: ["音频库"],
      });
    }
    for (const g of creativeHub.garments) {
      items.push({
        id: `asset:garments:${g.id}`,
        title: `服饰 · ${g.name}`,
        employeeIds: g.employeeIds || [],
        category: "服饰库",
        tags: g.tags || [],
      });
    }
    for (const p of creativeHub.props) {
      items.push({
        id: `asset:props:${p.id}`,
        title: `道具 · ${p.name}`,
        employeeIds: p.employeeIds || [],
        category: "道具库",
        tags: p.tags || [],
      });
    }
    for (const s of creativeHub.scenes) {
      items.push({
        id: `asset:scenes:${s.id}`,
        title: `场景 · ${s.name}`,
        employeeIds: s.employeeIds || [],
        category: "场景库",
        tags: s.tags || [],
      });
    }
    return items;
  }, [
    embeddedInEmployees,
    creativeHub.ready,
    creativeHub.characters,
    creativeHub.voices,
    creativeHub.garments,
    creativeHub.props,
    creativeHub.scenes,
  ]);

  const graphNodes = useMemo(() => {
    if (
      creativeHubSections.some((sec) => sec.graphCategory === selectedCategory)
    ) {
      return graphCreativeNodes.filter(
        (item) => item.category === selectedCategory,
      );
    }
    if (activeCategory === "all" && !activeTag) {
      return [...notes, ...graphCreativeNodes];
    }
    return notes;
  }, [notes, graphCreativeNodes, selectedCategory, activeCategory, activeTag]);

  const graphCategoryStats = useMemo(() => {
    const counts = new Map<string, number>();
    for (const item of graphCreativeNodes) {
      counts.set(item.category, (counts.get(item.category) ?? 0) + 1);
    }
    const extra = creativeHubSections
      .map((sec) => ({
        name: sec.graphCategory,
        count: counts.get(sec.graphCategory) ?? 0,
      }))
      .filter((item) => item.count > 0);
    return [...categoryStats, ...extra];
  }, [categoryStats, graphCreativeNodes]);

  const graphLocatorOptions = useMemo(() => {
    const opts = graphNodes.map((n) => ({
      value: n.id,
      label: n.id.startsWith("asset:")
        ? n.title
        : `笔记 · [${n.category || defaultKnowledgeCategory}] ${n.title}`,
    }));
    const grantedEmployeeIds = new Set(graphNodes.flatMap((n) => n.employeeIds));
    for (const emp of activeStaff) {
      if (grantedEmployeeIds.has(emp.id)) {
        opts.push({ value: `employee:${emp.id}`, label: `员工 · ${emp.name}` });
      }
    }
    return opts;
  }, [graphNodes, activeStaff]);

  const handleGraphSelectNode = (nodeId: string) => {
    if (nodeId.startsWith("asset:")) {
      const sec = nodeId.split(":")[1] as CreativeHubSection | undefined;
      if (sec && creativeHubSections.some((item) => item.key === sec)) {
        workbench?.openCreativeAssets(sec);
        return;
      }
    }
    const targetNote = allNotes.find((item) => item.id === nodeId);
    if (targetNote?.sharedReadOnly) {
      message.info(confidentialLockedNotice);
      return;
    }
    select({ id: nodeId });
  };
  const importMarkdown = async (file?: File) => {
    if (!file) return;
    setReadingFile(true);
    try {
      if (!/\.(md|markdown)$/i.test(file.name))
        throw new Error("请选择 .md 或 .markdown 格式的 Markdown 文件");
      if (file.size > knowledgeContentLimit * 4 + 3)
        throw new Error(
          `请选择不超过 ${knowledgeContentLimit} 字符的 UTF-8 Markdown 文件`,
        );
      const content = new TextDecoder("utf-8", { fatal: true }).decode(
        await file.arrayBuffer(),
      );
      if (content.includes("\0"))
        throw new Error("文件内容包含无效字符，请确认是纯文本 Markdown 文件");
      if (!content.trim() || content.length > knowledgeContentLimit)
        throw new Error(`笔记正文需为 1 至 ${knowledgeContentLimit} 字符`);
      setDraft({
        ...blankDraft(),
        title: file.name
          .replace(/\.(md|markdown)$/i, "")
          .slice(0, knowledgeTitleLimit),
        content,
      });
    } catch (error) {
      message.error(
        error instanceof TypeError
          ? "无法读取文件，请使用 UTF-8 编码"
          : (error as Error).message,
      );
    } finally {
      setReadingFile(false);
    }
  };
  const saved = (value: KnowledgeNote) => {
    client.setQueryData([...scope, "note", value.id], value);
    void client.invalidateQueries({ queryKey: [...scope, "directory"] });
    select({ id: value.id });
    setDraft(undefined);
    message.success(`已保存第 ${value.version} 版`);
  };
  const remove = async () => {
    if (!note.data) return;
    setDeleting(true);
    try {
      await api(`${root}/${note.data.id}/delete`, "POST", {
        version: note.data.version,
      });
      client.removeQueries({ queryKey: [...scope, "revision", note.data.id] });
      client.removeQueries({ queryKey: [...scope, "note", note.data.id] });
      select(undefined);
      void client.invalidateQueries({ queryKey: [...scope, "directory"] });
      message.success("笔记已删除");
    } catch (error) {
      message.error((error as Error).message);
      void note.refetch();
    } finally {
      setDeleting(false);
    }
  };
  return (
    <section
      className={`knowledge-library${embeddedInEmployees ? " is-embedded-stage" : ""}`}
      aria-label="公司知识库"
    >
      {embeddedInEmployees && draft ? (
        <div className="knowledge-stage-scroll">
          <KnowledgeEditor
            initial={draft}
            employees={staff}
            isSuperAdmin={isSuperAdmin}
            shareUsers={shareUsers}
            inline
            onCancel={() => setDraft(undefined)}
            onSaved={saved}
          />
        </div>
      ) : selection ? (
        <>
          <div className="knowledge-toolbar">
            <Button
              type="text"
              size="small"
              aria-label="返回知识库"
              icon={<ArrowLeftOutlined />}
              onClick={() => select(undefined)}
            >
              知识库
            </Button>
            <div className="knowledge-actions">
              {note.data && !historical && displayed && (
                <>
                  {isSuperAdmin && !note.data.sharedReadOnly && (
                    <Button
                      size="small"
                      aria-label="跨账号授权"
                      icon={<TeamOutlined />}
                      onClick={() => openShareModal(note.data!)}
                    >
                      授权账号
                    </Button>
                  )}
                  <Button
                    size="small"
                    aria-label="编辑笔记"
                    icon={<EditOutlined />}
                    disabled={!employees.data || !!employees.error}
                    onClick={() => setDraft(note.data)}
                  >
                    编辑
                  </Button>
                  <Popconfirm
                    title="删除这篇笔记？"
                    description="删除后员工无法再检索这篇笔记。"
                    okText="删除"
                    cancelText="取消"
                    onConfirm={remove}
                  >
                    <Button
                      size="small"
                      type="text"
                      danger
                      loading={deleting}
                      icon={<DeleteOutlined />}
                      aria-label="删除笔记"
                    />
                  </Popconfirm>
                </>
              )}
              {collapseTools}
            </div>
          </div>
          <div className="knowledge-stage-scroll">
            {note.isPending && !displayed && (
              <div className="knowledge-stage-loading">
                <Spin />
              </div>
            )}
            {((!displayed && note.error) ||
              (requestedRevision !== note.data?.version && revision.error)) && (
              <Alert
                type="error"
                showIcon
                title={(revision.error || note.error)?.message}
                action={
                  <Button
                    size="small"
                    onClick={() => {
                      void note.refetch();
                      if (requestedRevision) void revision.refetch();
                    }}
                  >
                    重试
                  </Button>
                }
              />
            )}
            {note.data && !displayed && revision.isLoading && (
              <div className="knowledge-stage-loading">
                <Spin />
              </div>
            )}
            {displayed && (
              <article className="knowledge-reader">
                <h2>{displayed.title}</h2>
                <div className="knowledge-metadata">
                  <span>第 {displayed.version} 版</span>
                  <time dateTime={displayed.updatedAt}>
                    {formatTime(displayed.updatedAt)}
                  </time>
                  <a
                    href={`/my-workspace?assistant=knowledge&note=${displayed.id}&version=${displayed.version}`}
                    onClick={(event) => {
                      if (
                        event.metaKey ||
                        event.ctrlKey ||
                        event.shiftKey ||
                        event.altKey
                      )
                        return;
                      event.preventDefault();
                      void copyTextToClipboard(event.currentTarget.href).then(
                        () =>
                          message.success(`已复制第 ${displayed.version} 版链接`),
                        () => message.warning("请使用链接菜单中的复制链接地址"),
                      );
                    }}
                  >
                    <LinkOutlined aria-hidden /> 复制版本链接
                  </a>
                </div>
                {note.data && (
                  <div className="knowledge-reader-tags">
                    <button
                      type="button"
                      className="knowledge-category-badge"
                      data-tone={getKnowledgeCategoryTone(note.data.category)}
                      onClick={() => {
                        setSelectedCategory(
                          note.data?.category || defaultKnowledgeCategory,
                        );
                        setSelectedTag("");
                        setView("list");
                        select(undefined);
                      }}
                    >
                      <span className="knowledge-tone-dot" aria-hidden />
                      {note.data.category || defaultKnowledgeCategory}
                    </button>
                    {(note.data.tags || []).map((tag) => (
                      <button
                        key={tag}
                        type="button"
                        className="knowledge-tag-chip"
                        onClick={() => {
                          setSelectedCategory("all");
                          setSelectedTag(tag);
                          setView("list");
                          select(undefined);
                        }}
                      >
                        <TagOutlined aria-hidden />
                        {tag}
                      </button>
                    ))}
                  </div>
                )}
                {note.data && (
                  <div className="knowledge-readers">
                    当前访问权限 ·{" "}
                    {note.data.employeeIds
                      .map(
                        (id) =>
                          staff.find((e) => e.id === id)?.name || "已授权员工",
                      )
                      .join("、") || "仅自己"}
                    {isSuperAdmin &&
                      (note.data.sharedUserIds?.length || 0) > 0 && (
                        <>
                          {" "}
                          · 已保密授权账号：
                          {(note.data.sharedUserIds || [])
                            .map((uid) => {
                              const found = shareUsers.find(
                                (u) => u.id === uid,
                              );
                              return found?.displayName || found?.username || uid;
                            })
                            .join("、")}
                        </>
                      )}
                  </div>
                )}
                <SkillMarkdownView source={displayed.content} />
                {note.data && note.data.version > 1 && (
                  <nav className="knowledge-history" aria-label="笔记版本">
                    <Button
                      size="small"
                      icon={<LeftOutlined />}
                      disabled={displayed.version <= 1}
                      onClick={() =>
                        select({
                          id: displayed.id,
                          version: displayed.version - 1,
                        })
                      }
                    >
                      上一版
                    </Button>
                    <span>
                      第 {displayed.version} / {note.data.version} 版
                    </span>
                    <Button
                      size="small"
                      icon={<RightOutlined />}
                      disabled={!historical}
                      onClick={() =>
                        select({
                          id: displayed.id,
                          version: displayed.version + 1,
                        })
                      }
                    >
                      下一版
                    </Button>
                    {historical && (
                      <Button
                        size="small"
                        type="link"
                        onClick={() => select({ id: displayed.id })}
                      >
                        当前版本
                      </Button>
                    )}
                  </nav>
                )}
              </article>
            )}
          </div>
        </>
      ) : (
        <>
          <header className="knowledge-toolbar">
            <div className="knowledge-toolbar-lead">
              {!embeddedInEmployees && (
                <h2>
                  <BookOutlined /> 公司知识库
                </h2>
              )}
              <Segmented
                size="small"
                value={view}
                aria-label="知识库视图"
                options={[...knowledgeViews]}
                onChange={setView}
              />
              {embeddedInEmployees &&
                view === "graph" &&
                (allNotes.length > 0 || graphCreativeNodes.length > 0) && (
                <>
                  {graphCategoryStats.length > 1 && (
                    <Select
                      className="knowledge-category-select"
                      size="small"
                      aria-label="按分类筛选图谱"
                      value={
                        selectedCategory === "all" ||
                        graphCategoryStats.some(
                          (item) => item.name === selectedCategory,
                        )
                          ? selectedCategory
                          : "all"
                      }
                      options={[
                        { value: "all", label: "全部分类" },
                        ...graphCategoryStats.map((item) => ({
                          value: item.name,
                          label: `${item.name} · ${item.count}`,
                        })),
                      ]}
                      onChange={(value) => {
                        setSelectedCategory(value);
                        setSelectedTag("");
                        setGraphLocateId(undefined);
                      }}
                    />
                  )}
                  <Select
                    className="knowledge-locator-select"
                    size="small"
                    aria-label="定位图谱节点"
                    placeholder="定位笔记、资产或员工"
                    allowClear
                    showSearch={{ optionFilterProp: "label" }}
                    value={graphLocateId}
                    options={graphLocatorOptions}
                    onChange={(value) => setGraphLocateId(value)}
                  />
                </>
              )}
              {view === "list" && (
                <Input
                  className="knowledge-search-input"
                  size="small"
                  aria-label="搜索笔记标题、标签或正文"
                  maxLength={200}
                  allowClear
                  prefix={<SearchOutlined />}
                  placeholder="搜索标题、标签或正文"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                />
              )}
            </div>
            <div className="knowledge-actions">
              <Button
                size="small"
                type="text"
                icon={<ReloadOutlined />}
                aria-label="刷新知识库"
                title="刷新知识库"
                loading={directory.isFetching}
                onClick={() => void directory.refetch()}
              />
              <Button
                size="small"
                icon={<UploadOutlined />}
                loading={readingFile}
                disabled={!employees.data || !!employees.error}
                onClick={() => fileInput.current?.click()}
              >
                导入 Markdown
              </Button>
              <Button
                size="small"
                type="primary"
                icon={<PlusOutlined />}
                disabled={!employees.data || !!employees.error}
                onClick={() => setDraft(blankDraft())}
              >
                新建笔记
              </Button>
              {collapseTools}
              <input
                type="file"
                accept=".md,.markdown"
                hidden
                ref={fileInput}
                onChange={(e) => {
                  const file = e.currentTarget.files?.[0];
                  e.currentTarget.value = "";
                  void importMarkdown(file);
                }}
              />
            </div>
          </header>
          {directory.error && (
            <div className="knowledge-stage-alert">
              <Alert
                type="error"
                showIcon
                title={directory.error.message}
                action={
                  <Button size="small" onClick={() => void directory.refetch()}>
                    重新加载
                  </Button>
                }
              />
            </div>
          )}
          {directory.isLoading && (
            <div className="knowledge-stage-loading">
              <Spin />
            </div>
          )}
          {directory.data && view === "graph" && (
            <WorkspaceKnowledgeGraph
              notes={graphNodes}
              links={links}
              employees={activeStaff}
              hideLocator={embeddedInEmployees}
              locateNodeId={embeddedInEmployees ? graphLocateId : undefined}
              onLocateNodeChange={
                embeddedInEmployees ? setGraphLocateId : undefined
              }
              onSelectNote={handleGraphSelectNode}
            />
          )}
          {view === "list" && directory.data && (
            <div className="knowledge-stage-scroll">
              {allNotes.length > 0 && (
                <div className="knowledge-filter-bar" aria-label="按分类和标签筛选笔记">
                  <div className="knowledge-category-pills" role="tablist">
                    <button
                      type="button"
                      role="tab"
                      aria-selected={activeCategory === "all"}
                      className={`knowledge-category-pill${activeCategory === "all" ? " is-active" : ""}`}
                      onClick={() => {
                        setSelectedCategory("all");
                        setSelectedTag("");
                      }}
                    >
                      <span>全部</span>
                      <span className="knowledge-pill-count">{allNotes.length}</span>
                    </button>
                    {categoryStats.map((item) => (
                      <button
                        key={item.name}
                        type="button"
                        role="tab"
                        aria-selected={activeCategory === item.name}
                        className={`knowledge-category-pill${activeCategory === item.name ? " is-active" : ""}`}
                        data-tone={getKnowledgeCategoryTone(item.name)}
                        onClick={() => {
                          setSelectedCategory(item.name);
                          setSelectedTag("");
                        }}
                      >
                        <span className="knowledge-tone-dot" aria-hidden />
                        <span>{item.name}</span>
                        <span className="knowledge-pill-count">{item.count}</span>
                      </button>
                    ))}
                  </div>
                  {availableTags.length > 0 && (
                    <div className="knowledge-tag-pills">
                      {availableTags.slice(0, 14).map((tag) => (
                        <button
                          key={tag.name}
                          type="button"
                          className={`knowledge-tag-pill${activeTag === tag.name ? " is-active" : ""}`}
                          onClick={() =>
                            setSelectedTag(activeTag === tag.name ? "" : tag.name)
                          }
                        >
                          #{tag.name}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}
              {notes.length ? (
                <ul className="knowledge-notes">
                  {notes.map((n) => {
                    const noteCategory = n.category || defaultKnowledgeCategory;
                    const visibleTags = (n.tags || [])
                      .filter((t) => t !== noteCategory)
                      .slice(0, 2);
                    const sharedCount = n.sharedUserIds?.length || 0;
                    if (n.sharedReadOnly) {
                      return (
                        <li key={n.id}>
                          <div
                            className="knowledge-note-card is-shared-locked"
                            aria-label={`${n.title}（保密授权，不可查看详情）`}
                            title={confidentialLockedNotice}
                            onClick={() => message.info(confidentialLockedNotice)}
                          >
                            <LockOutlined />
                            <span className="knowledge-note-copy">
                              <strong className="knowledge-note-title">
                                {n.title}
                              </strong>
                              <span className="knowledge-note-tags">
                                <span
                                  className="knowledge-category-badge is-compact"
                                  data-tone={getKnowledgeCategoryTone(
                                    noteCategory,
                                  )}
                                >
                                  <span
                                    className="knowledge-tone-dot"
                                    aria-hidden
                                  />
                                  {noteCategory}
                                </span>
                                <span className="knowledge-shared-badge">
                                  保密授权
                                </span>
                                {visibleTags.slice(0, 1).map((tag) => (
                                  <span key={tag} className="knowledge-note-tag">
                                    #{tag}
                                  </span>
                                ))}
                              </span>
                              <small className="knowledge-note-meta">
                                第 {n.version} 版 ·{" "}
                                {n.ownerName || "超级管理员"}授权 · 仅 AI
                                员工可引用 · 详情保密
                              </small>
                            </span>
                          </div>
                        </li>
                      );
                    }
                    return (
                      <li key={n.id}>
                        <div className="knowledge-note-tile">
                          <button
                            type="button"
                            title={`[${noteCategory}] ${n.title}`}
                            onClick={() => select({ id: n.id })}
                          >
                            <FileMarkdownOutlined />
                            <span className="knowledge-note-copy">
                              <strong className="knowledge-note-title">
                                {n.title}
                              </strong>
                              <span className="knowledge-note-tags">
                                <span
                                  className="knowledge-category-badge is-compact"
                                  data-tone={getKnowledgeCategoryTone(
                                    noteCategory,
                                  )}
                                >
                                  <span
                                    className="knowledge-tone-dot"
                                    aria-hidden
                                  />
                                  {noteCategory}
                                </span>
                                {visibleTags.map((tag) => (
                                  <span key={tag} className="knowledge-note-tag">
                                    #{tag}
                                  </span>
                                ))}
                              </span>
                              <small className="knowledge-note-meta">
                                第 {n.version} 版 ·{" "}
                                {n.employeeIds.length
                                  ? `${n.employeeIds.length} 位员工可读`
                                  : "仅自己"}
                                {isSuperAdmin && sharedCount > 0
                                  ? ` · 已授 ${sharedCount} 账号`
                                  : ""}
                              </small>
                            </span>
                            <RightOutlined />
                          </button>
                          {isSuperAdmin && (
                            <Button
                              size="small"
                              type="text"
                              className="knowledge-note-share-btn"
                              icon={<TeamOutlined />}
                              aria-label={`将「${n.title}」保密授权给站内账号`}
                              title="跨账号保密授权（仅见列表，AI 员工可用）"
                              onClick={(event) => {
                                event.stopPropagation();
                                openShareModal(n);
                              }}
                            >
                              {sharedCount > 0 ? sharedCount : "授权"}
                            </Button>
                          )}
                        </div>
                      </li>
                    );
                  })}
                </ul>
              ) : (
                <Empty
                  image={Empty.PRESENTED_IMAGE_SIMPLE}
                  description={
                    query || activeCategory !== "all" || activeTag
                      ? "没有匹配的笔记"
                      : "还没有笔记"
                  }
                />
              )}
            </div>
          )}
        </>
      )}
      {employees.error && (
        <Alert
          type="error"
          showIcon
          title="员工目录加载失败"
          action={
            <Button size="small" onClick={() => void employees.refetch()}>
              重试
            </Button>
          }
        />
      )}
      {!embeddedInEmployees && draft && (
        <KnowledgeEditor
          initial={draft}
          employees={staff}
          isSuperAdmin={isSuperAdmin}
          shareUsers={shareUsers}
          onCancel={() => setDraft(undefined)}
          onSaved={saved}
        />
      )}
      {isSuperAdmin && shareTarget && (
        <Modal
          open
          title={`跨账号保密授权 · ${shareTarget.title}`}
          width={540}
          okText="保存授权"
          cancelText="取消"
          confirmLoading={shareSaving}
          onCancel={() => {
            if (!shareSaving) setShareTarget(null);
          }}
          onOk={() => void saveUserGrants()}
        >
          <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            <Alert
              type="info"
              showIcon
              title="被授权账号仅在知识库列表中看到此笔记标题与分类，无法点击打开或阅读正文；但该账号下的在职 AI 员工在执行任务时会自动检索并遵循此规范。"
            />
            <Select
              mode="multiple"
              allowClear
              maxTagCount="responsive"
              optionFilterProp="label"
              loading={shareUsersQuery.isLoading}
              placeholder="选择要授权的站内账号（留空保存即撤回所有跨账号授权）"
              value={shareDraftIds}
              options={shareUsers.map((u) => ({
                value: u.id,
                label: u.username
                  ? `${u.displayName} (${u.username})`
                  : u.displayName,
              }))}
              onChange={(ids) => setShareDraftIds(ids)}
            />
          </div>
        </Modal>
      )}
    </section>
  );
}
