import { useEffect, useRef, useState } from "react";
import {
  Alert,
  App,
  Button,
  Checkbox,
  Input,
  Segmented,
  Select,
  Space,
  Tag,
} from "antd";
import {
  AuditOutlined,
  CodeOutlined,
  CopyOutlined,
  FolderOpenOutlined,
  ReloadOutlined,
  SearchOutlined,
  ThunderboltOutlined,
} from "@ant-design/icons";
import { useQuery } from "@tanstack/react-query";
import { api } from "./api";
import {
  batchRequest,
  parseWorkCommand,
  presetCliPipelines,
  watchComplete,
  workCommandKey,
  workCommands,
  type CliAuditOverview,
  type CliCallerType,
  type CliExecutionStatus,
  type WorkspaceGrantAccessMode,
  type WorkspaceGrantView,
} from "../../../packages/contracts/src/workspace-cli";
import type { DesktopState } from "../../../packages/contracts/src/assistant-desktop";
import {
  localScriptStatusLabels,
  type LocalScriptJobView,
} from "../../../packages/contracts/src/desktop-local-script";
import "./workspace-cli.css";

const root = "/my-workspace/assistant/";
const cliRoot = root + "cli";
const executePath = cliRoot + "/execute";
const grantsPath = cliRoot + "/grants";
const executionsPath = cliRoot + "/executions";
const pipelinesPath = cliRoot + "/pipelines";
const launchPipelinePath = pipelinesPath + "/launch";
const desktop = root + "desktop";
const jobs = desktop + "/cli/jobs";
const callerLabels: Record<CliCallerType, string> = {
  web_cli: "网页端",
  ai_employee: "AI 员工",
  external_cli: "外部 CLI",
};
const auditStatusMeta: Record<
  CliExecutionStatus,
  { label: string; color: string }
> = {
  DONE: { label: "已完成", color: "green" },
  QUEUED: { label: "排队中", color: "blue" },
  RUNNING: { label: "执行中", color: "processing" },
  FAILED: { label: "失败", color: "red" },
  DENIED: { label: "已拒绝", color: "volcano" },
  APPROVAL_REQUIRED: { label: "待审批", color: "gold" },
  CANCELED: { label: "已取消", color: "default" },
};
const auditCallerOptions = [
  { label: "全部调用方", value: "" as const },
  { label: "AI 员工", value: "ai_employee" as const },
  { label: "网页端", value: "web_cli" as const },
];
const auditStatusOptions = [
  { label: "全部状态", value: "" as const },
  { label: "已完成", value: "DONE" as const },
  { label: "失败", value: "FAILED" as const },
  { label: "已拒绝", value: "DENIED" as const },
  { label: "待审批", value: "APPROVAL_REQUIRED" as const },
  { label: "排队中", value: "QUEUED" as const },
  { label: "已取消", value: "CANCELED" as const },
];
const grantModeLabels: Record<WorkspaceGrantAccessMode, string> = {
  read_only: "仅只读",
  copy_to_subdir: "仅写入独立副本子目录",
  read_write: "读写",
};
const grantModeOptions = [
  { label: "仅写入独立副本子目录（推荐）", value: "copy_to_subdir" as const },
  { label: "仅只读（盘点/提取）", value: "read_only" as const },
];
const grantExpiryOptions = [
  { label: "7 天", value: 7 },
  { label: "30 天（推荐）", value: 30 },
  { label: "90 天", value: 90 },
  { label: "长期有效", value: 0 },
];
const columns = (v: string) =>
  v
    .split(/[,，]/)
    .map((x) => x.trim())
    .filter(Boolean);
const lineFor = (s: string) => s.trim().replace(/^xuti\s+/i, "");
const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const nonRetryablePollStatuses = new Set([401, 403, 404]);
const summaryCharOptions = [
  { label: "500 字", value: 500 },
  { label: "2000 字（推荐）", value: 2000 },
  { label: "4000 字", value: 4000 },
  { label: "8000 字", value: 8000 },
];
const extractPrefixArg = (raw: string) => {
  const rest = lineFor(raw).replace(/^files\s+rename-copy\s*/i, "");
  return rest.replace(/^"(.+)"$/, "$1");
};
const employeeStatusText = (row: Item) =>
  row.archived === true
    ? "已归档"
    : row.accepting === false
      ? "暂停接单"
      : "接单中";
const shouldDiscardPickOnError = (err: unknown) => {
  const failure = err as { status?: number; code?: string; message?: string };
  if (failure.code === "PICK_REQUIRED" || failure.code === "DUPLICATE_JOB") {
    return true;
  }
  return (
    failure.status === 409 &&
    /重新选择文件夹|此目录选择已提交|已被新请求覆盖/.test(
      String(failure.message || ""),
    )
  );
};
type Item = Record<string, unknown>;
function Result({
  data,
  command,
  label,
  choose,
}: {
  data: unknown;
  command: string;
  label?: string;
  choose: (v: string) => void;
}) {
  const { message } = App.useApp();
  const obj = data as Item;
  const list = Array.isArray(data) ? data : (obj?.employees ?? obj?.notes);
  const detail =
    command === "task list"
      ? "task show"
      : command === "goal list"
        ? "goal deliveries"
        : command === "knowledge search"
          ? "knowledge show"
          : "";
  const display =
    Array.isArray(list) && command === "employee list"
      ? list.map(
          ({
            id,
            name,
            kind,
            accepting,
            concurrency,
            archived,
            activeTasks,
            queuedTasks,
          }) => ({
            id,
            name,
            kind,
            accepting,
            concurrency,
            archived,
            activeTasks,
            queuedTasks,
          }),
        )
      : data;
  const json = JSON.stringify(display, null, 2);
  return (
    <div className="wc-output" aria-label="运行结果">
      <div className="wc-between">
        <strong>
          {label ? label + " · 运行结果" : "运行结果"}
          {Array.isArray(list) && " · " + list.length + " 条"}
        </strong>
        <Button
          size="small"
          icon={<CopyOutlined />}
          onClick={() =>
            void navigator.clipboard.writeText(json).then(
              () => message.success("已复制"),
              () => message.error("无法访问剪贴板，请手动复制"),
            )
          }
        >
          复制 JSON
        </Button>
      </div>
      {Array.isArray(list) ? (
        list.length ? (
          list.map((row: Item, i: number) => (
            <div key={String(row.id ?? i)} className="wc-item">
              <strong>
                {String(
                  row.name ??
                    row.title ??
                    row.goal ??
                    row.stage ??
                    "记录 " + (i + 1),
                )}
              </strong>
              <span>
                {row.activeTasks !== undefined
                  ? `${employeeStatusText(row)} · 执行 ${row.activeTasks} · 排队 ${row.queuedTasks}${
                      row.concurrency !== undefined
                        ? ` · 并发上限 ${row.concurrency}`
                        : ""
                    }`
                  : String(row.status ?? row.category ?? "")}
              </span>
              <small>{String(row.id ?? "")}</small>
              {detail && !!row.id && (
                <Space>
                  <Button
                    size="small"
                    onClick={() => choose(detail + " " + row.id)}
                  >
                    查看
                  </Button>
                  {command === "task list" && (
                    <Button
                      size="small"
                      onClick={() => choose("task watch " + row.id)}
                    >
                      跟踪
                    </Button>
                  )}
                </Space>
              )}
            </div>
          ))
        ) : (
          <p>没有匹配的记录</p>
        )
      ) : null}
      {typeof obj?.content === "string" && <pre>{obj.content}</pre>}
      {typeof obj?.stage === "string" && (
        <p>
          {String(obj.status)} · {obj.stage}
        </p>
      )}
      {typeof obj?.summary === "string" && <pre>{obj.summary}</pre>}
      {typeof obj?.localOutputDir === "string" && !!obj.localOutputDir && (
        <p>输出目录　{obj.localOutputDir}</p>
      )}
      {!!obj?.errorNote && <Alert type="error" title={String(obj.errorNote)} />}
      <details open={!Array.isArray(list) && !obj?.content}>
        <summary>JSON 详情</summary>
        <pre>{json}</pre>
      </details>
    </div>
  );
}

export function WorkspaceCli({ owner }: { owner: string }) {
  const [tab, setTab] = useState<"run" | "audit" | "pipelines">("run");
  const [auditCaller, setAuditCaller] = useState<"" | CliCallerType>("");
  const [auditStatus, setAuditStatus] = useState<"" | CliExecutionStatus>("");
  const [pipelineId, setPipelineId] = useState<
    "new_arrival_full" | "retouch_and_qa" | "video_matrix_batch"
  >("new_arrival_full");
  const [pipelineStyleNo, setPipelineStyleNo] = useState("");
  const [pipelineLocalDir, setPipelineLocalDir] = useState("");
  const [pipelineChannel, setPipelineChannel] = useState<
    "taobao" | "vipshop" | "douyin" | "xiaohongshu"
  >("taobao");
  const [pipelineNote, setPipelineNote] = useState("");
  const [pipelineBusy, setPipelineBusy] = useState(false);
  const [pipelineLaunched, setPipelineLaunched] = useState<{
    taskId: string;
    groupName: string;
    pipelineTitle: string;
  }>();
  const [quickFlowBusy, setQuickFlowBusy] = useState("");
  const [quickFlowResult, setQuickFlowResult] = useState<{
    title: string;
    steps: { label: string; ok: boolean; count?: number; error?: string }[];
    data: Record<string, unknown>;
  } | null>(null);
  /** 一键运行免本机目录的云端巡检流水线，或切换并预填对应本机命令。 */
  const runQuickCliPipeline = async (templateId: string) => {
    const tpl = presetCliPipelines.find((item) => item.id === templateId);
    if (!tpl) return;
    if (tpl.requiresLocalDir) {
      setTab("run");
      setLine("xuti " + tpl.steps[0].command);
      setError("");
      message.info(
        `已切换至「${tpl.steps[0].command}」，请在右侧选择已授权常驻目录后按序执行。`,
      );
      return;
    }
    setQuickFlowBusy(tpl.id);
    setError("");
    const stepResults: { label: string; ok: boolean; count?: number; error?: string }[] = [];
    const merged: Record<string, unknown> = {};
    try {
      for (const step of tpl.steps) {
        try {
          const parsed = parseWorkCommand(step.command);
          if (!parsed.path) throw new Error("命令路径无效");
          const res = await api(root + parsed.path);
          const payload = res.data;
          const count = Array.isArray(payload)
            ? payload.length
            : payload &&
                typeof payload === "object" &&
                Array.isArray((payload as { items?: unknown[] }).items)
              ? (payload as { items: unknown[] }).items.length
              : undefined;
          merged[step.command] = payload;
          stepResults.push({ label: step.label, ok: true, count });
        } catch (err) {
          const msg = err instanceof Error ? err.message : "执行失败";
          stepResults.push({ label: step.label, ok: false, error: msg });
        }
      }
      setQuickFlowResult({ title: tpl.title, steps: stepResults, data: merged });
      const okCount = stepResults.filter((s) => s.ok).length;
      message.success(
        `「${tpl.title}」执行完毕（成功 ${okCount}/${stepResults.length} 步）`,
      );
    } finally {
      setQuickFlowBusy("");
    }
  };
  const [line, setLine] = useState("xuti employee list"),
    [search, setSearch] = useState("");
  const [device, setDevice] = useState(""),
    [recursive, setRecursive] = useState(false);
  const [dedupe, setDedupe] = useState(""),
    [group, setGroup] = useState(""),
    [sum, setSum] = useState("");
  const [maxSummaryChars, setMaxSummaryChars] = useState(2000);
  const [desktopRunMode, setDesktopRunMode] = useState<
    "dry_run" | "guide" | "background" | "drive"
  >("dry_run");
  const [grantMode, setGrantMode] =
    useState<WorkspaceGrantAccessMode>("copy_to_subdir");
  const [grantDays, setGrantDays] = useState<number>(30);
  const [state, setState] = useState(""),
    [error, setError] = useState("");
  const [result, setResult] = useState<{
    cmd: string;
    label?: string;
    data: unknown;
  }>();
  const [pick, setPick] = useState<{
    requestId: string;
    deviceId: string;
    path: string;
  }>();
  const [history, setHistory] = useState<string[]>([]);
  const controller = useRef<AbortController | null>(null);
  useEffect(() => () => controller.current?.abort(), []);
  const active = workCommands.find(
    ([key]) => lineFor(line) === key || lineFor(line).startsWith(key + " "),
  );
  const isDesktopDirect =
    active?.[0] === "desktop status" ||
    active?.[0] === "desktop guide" ||
    active?.[0] === "desktop run";
  const local = active?.[2] === "本机" && !isDesktopDirect;
  const devices = useQuery({
    queryKey: ["workspace-cli-devices", owner, desktop],
    gcTime: 0,
    enabled: local,
    queryFn: async ({ signal }) =>
      (await api(desktop, "GET", undefined, undefined, { signal }))
        .data as DesktopState,
    refetchInterval: local ? 15000 : false,
    retry: false,
  });
  const recentJobs = useQuery({
    queryKey: ["workspace-cli-jobs", owner, jobs],
    gcTime: 0,
    enabled: local,
    queryFn: async ({ signal }) =>
      (await api(jobs + "?limit=20", "GET", undefined, undefined, { signal }))
        .data as LocalScriptJobView[],
    refetchInterval: local ? 15000 : false,
    retry: false,
  });
  const grants = useQuery({
    queryKey: ["workspace-cli-grants", owner, grantsPath],
    gcTime: 0,
    enabled: (local && tab === "run") || tab === "pipelines",
    queryFn: async ({ signal }) =>
      (await api(grantsPath, "GET", undefined, undefined, { signal }))
        .data as WorkspaceGrantView[],
    refetchInterval: local && tab === "run" ? 30000 : false,
    retry: false,
  });
  const pipelinesQuery = useQuery({
    queryKey: ["workspace-cli-pipelines", owner, pipelinesPath],
    enabled: tab === "pipelines",
    queryFn: async ({ signal }) =>
      (await api(pipelinesPath, "GET", undefined, undefined, { signal })).data as Array<{
        id: "new_arrival_full" | "retouch_and_qa" | "video_matrix_batch";
        title: string;
        tagline: string;
        requiresLocalDir: boolean;
        deliverables: string[];
        recommendedRoles: string[];
        efficiencyHint: string;
      }>,
    retry: false,
  });
  const auditQuery = useQuery({
    queryKey: ["workspace-cli-audit", owner, auditCaller, auditStatus],
    gcTime: 0,
    enabled: tab === "audit",
    queryFn: async ({ signal }) => {
      const params = new URLSearchParams({ limit: "50" });
      if (auditCaller) params.set("callerType", auditCaller);
      if (auditStatus) params.set("status", auditStatus);
      return (
        await api(
          `${executionsPath}?${params.toString()}`,
          "GET",
          undefined,
          undefined,
          { signal },
        )
      ).data as CliAuditOverview;
    },
    refetchInterval: tab === "audit" ? 15000 : false,
    retry: false,
  });
  const { message } = App.useApp();
  const online =
    devices.data?.devices?.filter(
      (d) =>
        d.online &&
        d.crossWindowAuthorized &&
        d.localPythonWorker &&
        d.localFolderPicker,
    ) ?? [];
  const selected =
    online.find((d) => d.id === device) ||
    (!device && online.length === 1 ? online[0] : undefined);
  const busy = !!state;
  function change(value: string) {
    const prevKey = workCommandKey(line);
    const nextKey = workCommandKey(value);
    setLine(value);
    setError("");
    if (prevKey !== nextKey) {
      setPick(undefined);
      setResult(undefined);
    }
  }
  function updatePrefix(prefixValue: string) {
    const trimmedLeading = prefixValue.replace(/^\s+/, "");
    change(
      trimmedLeading
        ? "xuti files rename-copy " + trimmedLeading
        : "xuti files rename-copy ",
    );
  }
  async function perform(fn: (signal: AbortSignal) => Promise<void>) {
    if (controller.current) return;
    const c = new AbortController();
    controller.current = c;
    setError("");
    try {
      await fn(c.signal);
    } catch (e) {
      if (!c.signal.aborted) setError((e as Error).message);
    } finally {
      if (controller.current === c) {
        controller.current = null;
        setState("");
      }
    }
  }
  const output = (cmd: string, data: unknown, label?: string) =>
    setResult({ cmd, label, data });
  async function follow(
    id: string,
    signal: AbortSignal,
    cmdKey = "local-job",
    first?: LocalScriptJobView,
  ) {
    setState("跟踪本机任务");
    let failures = 0;
    for (let n = 0; n < 300 && !signal.aborted; n++) {
      let job: LocalScriptJobView;
      try {
        job =
          n === 0 && first
            ? first
            : ((
                await api(jobs + "/" + id, "GET", undefined, undefined, {
                  signal,
                })
              ).data as LocalScriptJobView);
        failures = 0;
      } catch (e) {
        if (signal.aborted) return;
        const status = (e as { status?: number }).status || 0;
        failures += 1;
        if (nonRetryablePollStatuses.has(status) || failures > 3) throw e;
        await delay(1000 * failures);
        continue;
      }
      if (signal.aborted) return;
      output(cmdKey, job, job.title);
      if (["DONE", "FAILED", "CANCELED"].includes(job.status)) {
        void recentJobs.refetch();
        void devices.refetch();
        return;
      }
      await delay(2000);
    }
    if (!signal.aborted)
      throw Error("已停止跟踪，可从最近的本机任务中重新查看。");
  }
  function execute(value = line) {
    void perform(async (signal) => {
      const cmd = parseWorkCommand(value);
      setResult(undefined);
      if (cmd.path) {
        setState(cmd.command === "task watch" ? "跟踪任务中" : "执行中");
        setHistory((prev) =>
          [value, ...prev.filter((x) => x !== value)].slice(0, 6),
        );
        let failures = 0;
        for (let n = 0; n < 200 && !signal.aborted; n++) {
          let data: Item;
          try {
            if (n === 0) {
              const execRes = (
                await api(
                  executePath,
                  "POST",
                  cmd.command === "desktop run"
                    ? { rawCommand: value, args: { mode: desktopRunMode } }
                    : { rawCommand: value },
                  undefined,
                  { signal },
                )
              ).data as { data: Item };
              data = execRes.data;
            } else {
              data = (
                await api(root + cmd.path, "GET", undefined, undefined, {
                  signal,
                })
              ).data as Item;
            }
            failures = 0;
          } catch (e) {
            if (signal.aborted) return;
            const status = (e as { status?: number }).status || 0;
            failures += 1;
            if (
              cmd.command !== "task watch" ||
              nonRetryablePollStatuses.has(status) ||
              failures > 3
            ) {
              throw e;
            }
            await delay(1000 * failures);
            continue;
          }
          if (signal.aborted) return;
          output(cmd.command, data, cmd.title);
          if (
            cmd.command !== "task watch" ||
            watchComplete(String(data?.status ?? ""))
          )
            return;
          await delay(3000);
        }
        if (!signal.aborted)
          throw Error("已跟踪 10 分钟，可重新运行命令继续查看。");
        return;
      }
      if (!selected) throw Error("请连接并选择一台已授权的 Windows 电脑");
      const deviceId = selected.id;
      const base = desktop + "/devices/" + deviceId + "/pick-folder";
      if (!pick || pick.deviceId !== deviceId) {
        setState("请在目标电脑上选择文件夹");
        const { requestId } = (
          await api(base, "POST", undefined, undefined, { signal })
        ).data;
        for (let n = 0; n < 120 && !signal.aborted; n++) {
          await delay(1000);
          const response = (
            await api(base + "/" + requestId, "GET", undefined, undefined, {
              signal,
            })
          ).data;
          if (signal.aborted) return;
          if (response.status === "DONE") {
            setPick({ deviceId, requestId, path: response.path });
            return;
          }
          if (response.status === "CANCELED") return;
          if (response.status === "FAILED")
            throw Error(response.error || "选择失败");
        }
        throw Error("选择超时，请重新选择");
      }
      const merged = cmd.command === "table merge";
      const parsed = batchRequest.safeParse({
        command: cmd.command,
        deviceId,
        requestId: pick.requestId,
        recursive,
        prefix: cmd.arg,
        dedupe: merged ? columns(dedupe) : [],
        group: merged ? group : "",
        sum: merged ? columns(sum) : [],
        maxSummaryChars: cmd.command === "docs extract" ? maxSummaryChars : 2000,
      });
      if (!parsed.success) throw Error("请检查文件名前缀或表格列名及数量");
      setState("正在提交");
      let job: LocalScriptJobView;
      try {
        job = (
          await api(jobs, "POST", parsed.data, pick.requestId, { signal })
        ).data as LocalScriptJobView;
      } catch (e) {
        if (shouldDiscardPickOnError(e)) setPick(undefined);
        throw e;
      }
      setPick(undefined);
      if (signal.aborted) return;
      void recentJobs.refetch();
      void devices.refetch();
      await follow(job.id, signal, cmd.command, job);
    });
  }
  function saveCurrentPickAsGrant() {
    if (!selected || !pick || pick.deviceId !== selected.id) return;
    void perform(async (signal) => {
      setState("正在保存目录授权");
      try {
        await api(
          grantsPath,
          "POST",
          {
            deviceId: selected.id,
            requestId: pick.requestId,
            accessMode: grantMode,
            expiresInDays: grantDays === 0 ? null : grantDays,
          },
          pick.requestId,
          { signal },
        );
      } catch (e) {
        if (shouldDiscardPickOnError(e)) setPick(undefined);
        throw e;
      }
      setPick(undefined);
      message.success("已添加到工作区目录授权");
      void grants.refetch();
    });
  }
  function revokeGrant(grantId: string) {
    void perform(async (signal) => {
      setState("正在撤销授权");
      await api(grantsPath + "/" + grantId + "/revoke", "POST", undefined, undefined, {
        signal,
      });
      message.success("已撤销该目录授权");
      void grants.refetch();
    });
  }
  const visible = workCommands.filter((row) =>
    row.join(" ").toLowerCase().includes(search.trim().toLowerCase()),
  );
  const confirmed = pick && pick.deviceId === selected?.id;
  return (
    <section className="workspace-cli" aria-label="CLI 命令库">
      <div className="wc-between">
        <div>
          <h2>
            <CodeOutlined /> CLI 命令库
          </h2>
          <span>8 条工作台查询 · 4 条本机处理</span>
        </div>
        <Space wrap>
          <Segmented
            aria-label="CLI 视图切换"
            value={tab}
            onChange={(v) => setTab(v as "run" | "audit" | "pipelines")}
            options={[
              { label: "命令执行", value: "run", icon: <CodeOutlined /> },
              { label: "一键产线", value: "pipelines", icon: <ThunderboltOutlined /> },
              { label: "执行审计", value: "audit", icon: <AuditOutlined /> },
            ]}
          />
          {tab === "run" && (
            <Input
              aria-label="搜索命令"
              placeholder="搜索名称或命令"
              prefix={<SearchOutlined />}
              allowClear
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          )}
        </Space>
      </div>
      {tab === "pipelines" ? (() => {
        const specs = pipelinesQuery.data || [];
        const selectedSpec = specs.find((p) => p.id === pipelineId) || specs[0];
        const grantPaths = (grants.data || [])
          .filter((g) => !g.revokedAt)
          .map((g) => ({ value: g.rootPath, label: `${g.rootPath}（${grantModeLabels[g.accessMode]}）` }));
        const submitPipeline = async () => {
          if (!selectedSpec) return;
          setPipelineBusy(true);
          try {
            const res = await api(launchPipelinePath, "POST", {
              pipelineId: selectedSpec.id,
              ...(pipelineStyleNo.trim() ? { styleNo: pipelineStyleNo.trim() } : {}),
              ...(pipelineLocalDir.trim() ? { localDir: pipelineLocalDir.trim() } : {}),
              channelPreset: pipelineChannel,
              outputs: selectedSpec.deliverables,
              ...(pipelineNote.trim() ? { note: pipelineNote.trim() } : {}),
            });
            setPipelineLaunched(res.data);
          } catch (e: unknown) {
            setError(e instanceof Error ? e.message : "启动商业产线失败");
          } finally {
            setPipelineBusy(false);
          }
        };
        return (
          <div className="wc-pipelines" aria-label="一键商业产线">
            <div
              style={{
                display: "grid",
                gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))",
                gap: 10,
                marginBottom: 14,
              }}
            >
              {presetCliPipelines.map((tpl) => (
                <div
                  key={tpl.id}
                  style={{
                    padding: "10px 12px",
                    borderRadius: 10,
                    background: "rgba(15, 23, 42, 0.72)",
                    border: "1px solid rgba(148, 163, 184, 0.2)",
                    display: "flex",
                    flexDirection: "column",
                    gap: 6,
                  }}
                >
                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 6,
                    }}
                  >
                    <strong style={{ fontSize: 13 }}>{tpl.title}</strong>
                    <Tag
                      color={tpl.requiresLocalDir ? "blue" : "green"}
                      style={{ margin: 0 }}
                    >
                      {tpl.requiresLocalDir ? "本机授权" : "云端直跑"}
                    </Tag>
                  </div>
                  <span
                    style={{ fontSize: 11.5, opacity: 0.8, lineHeight: 1.45 }}
                  >
                    {tpl.summary}
                  </span>
                  <div
                    style={{
                      display: "flex",
                      justifyContent: "flex-end",
                      marginTop: "auto",
                    }}
                  >
                    <Button
                      size="small"
                      type={tpl.requiresLocalDir ? "default" : "primary"}
                      loading={quickFlowBusy === tpl.id}
                      onClick={() => void runQuickCliPipeline(tpl.id)}
                    >
                      {tpl.requiresLocalDir ? "预填并选目录" : "一键执行巡检"}
                    </Button>
                  </div>
                </div>
              ))}
            </div>
            {quickFlowResult && (
              <Alert
                style={{ marginBottom: 14 }}
                type={
                  quickFlowResult.steps.every((s) => s.ok)
                    ? "success"
                    : "warning"
                }
                showIcon
                title={`快捷流水线：${quickFlowResult.title}`}
                description={
                  <div
                    style={{ display: "flex", flexDirection: "column", gap: 4 }}
                  >
                    <Space wrap size={[6, 4]}>
                      {quickFlowResult.steps.map((st) => (
                        <Tag key={st.label} color={st.ok ? "success" : "error"}>
                          {st.label}
                          {st.ok
                            ? st.count !== undefined
                              ? `（${st.count} 条）`
                              : " ✓"
                            : `：${st.error || "失败"}`}
                        </Tag>
                      ))}
                    </Space>
                    <Button
                      size="small"
                      icon={<CopyOutlined />}
                      style={{ alignSelf: "flex-start", marginTop: 4 }}
                      onClick={() => {
                        void navigator.clipboard?.writeText(
                          JSON.stringify(quickFlowResult.data, null, 2),
                        );
                        message.success("已复制巡检汇总 JSON");
                      }}
                    >
                      复制汇总 JSON
                    </Button>
                  </div>
                }
              />
            )}
            <div className="wc-pipeline-grid">
              {specs.map((spec) => (
                <button
                  key={spec.id}
                  type="button"
                  className={`wc-pipeline-card${selectedSpec?.id === spec.id ? " is-selected" : ""}`}
                  onClick={() => {
                    setPipelineId(spec.id);
                    setError("");
                  }}
                >
                  <div className="wc-pipeline-head">
                    <strong>{spec.title}</strong>
                    <span>{spec.efficiencyHint}</span>
                  </div>
                  <p>{spec.tagline}</p>
                  <ul>
                    {spec.deliverables.map((item) => (
                      <li key={item}>{item}</li>
                    ))}
                  </ul>
                </button>
              ))}
            </div>

            {selectedSpec && (
              <div className="wc-pipeline-form">
                <div className="wc-pipeline-row">
                  <label>
                    <span>目标款号（选填）</span>
                    <Input
                      value={pipelineStyleNo}
                      placeholder="如 XT-2027-001"
                      onChange={(e) => setPipelineStyleNo(e.target.value)}
                    />
                  </label>
                  <label>
                    <span>投放渠道规范</span>
                    <Select
                      value={pipelineChannel}
                      onChange={(v) => setPipelineChannel(v)}
                      options={[
                        { value: "taobao", label: "淘宝 / 天猫（750px 切片）" },
                        { value: "vipshop", label: "唯品会（790px + 3:4）" },
                        { value: "douyin", label: "抖音电商（1080P 竖屏）" },
                        { value: "xiaohongshu", label: "小红书（3:4 高清图文）" },
                      ]}
                    />
                  </label>
                </div>

                <label>
                  <span>
                    本机授权素材目录{selectedSpec.requiresLocalDir ? "（必填）" : "（选填）"}
                  </span>
                  <div className="wc-pipeline-dir">
                    {grantPaths.length > 0 && (
                      <Select
                        placeholder="直接选择已授权目录"
                        allowClear
                        value={grantPaths.some((g) => g.value === pipelineLocalDir) ? pipelineLocalDir : undefined}
                        options={grantPaths}
                        onChange={(v) => setPipelineLocalDir(v || "")}
                      />
                    )}
                    <Input
                      value={pipelineLocalDir}
                      placeholder="或粘贴已授权的 Windows 路径，如 D:\\拍摄原片\\款号01"
                      onChange={(e) => setPipelineLocalDir(e.target.value)}
                    />
                  </div>
                </label>

                <label>
                  <span>一句话补充要求（选填）</span>
                  <Input
                    value={pipelineNote}
                    placeholder="如：主图保留原色偏清透自然光，短视频节奏轻快突出领口细节"
                    onChange={(e) => setPipelineNote(e.target.value)}
                  />
                </label>

                <div className="wc-pipeline-actions">
                  <Button
                    type="primary"
                    icon={<ThunderboltOutlined />}
                    loading={pipelineBusy}
                    onClick={() => void submitPipeline()}
                  >
                    一键启动「{selectedSpec.title}」
                  </Button>
                </div>
              </div>
            )}

            {error && <Alert type="error" showIcon title={error} />}
            {pipelineLaunched && (
              <Alert
                type="success"
                showIcon
                title={`已启动「${pipelineLaunched.pipelineTitle}」，执行群：${pipelineLaunched.groupName}`}
                description={`任务 ID：${pipelineLaunched.taskId}。系统已自动安排 AI 员工并行开工并安排独立质检。`}
                action={
                  <Button
                    size="small"
                    type="primary"
                    href="/my-workspace?assistant=employees"
                  >
                    打开 AI 员工查看进度
                  </Button>
                }
              />
            )}
          </div>
        );
      })() : tab === "audit" ? (
        <div className="wc-audit" aria-label="CLI 执行审计">
          <div className="wc-audit-filters">
            <Select
              aria-label="筛选调用方"
              value={auditCaller}
              onChange={(v) => setAuditCaller(v)}
              options={auditCallerOptions}
              style={{ minWidth: 132 }}
            />
            <Select
              aria-label="筛选状态"
              value={auditStatus}
              onChange={(v) => setAuditStatus(v)}
              options={auditStatusOptions}
              style={{ minWidth: 120 }}
            />
            <Button
              icon={<ReloadOutlined />}
              loading={auditQuery.isFetching}
              onClick={() => void auditQuery.refetch()}
            >
              刷新
            </Button>
          </div>
          {auditQuery.error && (
            <Alert type="error" title={(auditQuery.error as Error).message} />
          )}
          <div className="wc-audit-stats">
            <div className="wc-audit-stat">
              <span>总调用次数</span>
              <strong>{auditQuery.data?.total ?? 0}</strong>
            </div>
            <div className="wc-audit-stat">
              <span>成功</span>
              <strong>{auditQuery.data?.done ?? 0}</strong>
            </div>
            <div className="wc-audit-stat">
              <span>失败</span>
              <strong>{auditQuery.data?.failed ?? 0}</strong>
            </div>
            <div className="wc-audit-stat">
              <span>拒绝 / 待审批</span>
              <strong>{auditQuery.data?.deniedOrApproval ?? 0}</strong>
              <small>
                平均耗时{" "}
                {auditQuery.data?.avgDurationMs !== null &&
                auditQuery.data?.avgDurationMs !== undefined
                  ? `${auditQuery.data.avgDurationMs} ms`
                  : "—"}
              </small>
            </div>
          </div>
          <div className="wc-audit-list">
            {(auditQuery.data?.items ?? []).map((item) => {
              const st = auditStatusMeta[item.status] ?? {
                label: item.status,
                color: "default",
              };
              return (
                <div key={item.id} className="wc-audit-item">
                  <div className="wc-between">
                    <Space wrap size={6}>
                      <code>{item.commandId}</code>
                      <Tag color={item.callerType === "ai_employee" ? "purple" : "cyan"}>
                        {callerLabels[item.callerType] ?? item.callerType}
                      </Tag>
                      <Tag color={st.color}>{st.label}</Tag>
                      {item.artifactFileId && <Tag color="geekblue">含产物文件</Tag>}
                    </Space>
                    <small>
                      {item.durationMs !== null ? `${item.durationMs} ms · ` : ""}
                      {new Date(item.createdAt).toLocaleString()}
                    </small>
                  </div>
                  {item.rawCommand && <small>{item.rawCommand}</small>}
                  {item.errorNote && (
                    <Alert
                      type={item.status === "APPROVAL_REQUIRED" ? "warning" : "error"}
                      title={item.errorNote}
                    />
                  )}
                  <details>
                    <summary>脱敏参数与结果摘要</summary>
                    <pre>
                      {JSON.stringify(
                        {
                          params: item.sanitizedParams,
                          summary: item.resultSummary,
                          ...(item.employeeId ? { employeeId: item.employeeId } : {}),
                          ...(item.teamRunId ? { teamRunId: item.teamRunId } : {}),
                          ...(item.workspaceGrantId
                            ? { workspaceGrantId: item.workspaceGrantId }
                            : {}),
                          ...(item.localScriptJobId
                            ? { localScriptJobId: item.localScriptJobId }
                            : {}),
                        },
                        null,
                        2,
                      )}
                    </pre>
                  </details>
                </div>
              );
            })}
            {!auditQuery.data?.items?.length && !auditQuery.isFetching && (
              <p className="wc-audit-empty">暂无符合筛选条件的 CLI 执行审计记录。</p>
            )}
          </div>
        </div>
      ) : (
      <div className="wc-grid">
        <div className="wc-menu">
          {visible.map(([key, title, kind, hint]) => (
            <button
              type="button"
              key={key}
              disabled={busy}
              aria-pressed={active?.[0] === key}
              onClick={() => change("xuti " + key + (hint ? " " : ""))}
            >
              <strong>{title}</strong>
              <code>{key}</code>
              <span>{kind}</span>
            </button>
          ))}
          {!visible.length && <p>没有匹配的命令</p>}
        </div>
        <div className="wc-main">
          <div className="wc-between">
            <strong>{active?.[1] ?? "输入命令"}</strong>
            <Tag color={local ? "gold" : "blue"}>
              {local ? "本机生成副本" : "工作台查询"}
            </Tag>
          </div>
          <Input
            className="wc-input"
            aria-label="命令行"
            value={line}
            disabled={busy}
            onChange={(e) => change(e.target.value)}
            onPressEnter={() => {
              if (!local) execute();
            }}
          />
          <small>
            {active?.[3] ? "在命令后加空格和" + active[3] + "。" : ""}
            {local
              ? "请使用专用工作目录，原件保留。"
              : isDesktopDirect
                ? "直接调用桌面副驾安全网关（支持预演/画圈引导/后台无鼠标/自动驾驶）。"
                : "仅执行已登记的查询，按当前账号权限返回结果。"}
          </small>
          {active?.[0] === "desktop run" && (
            <Select
              aria-label="桌面运行模式"
              value={desktopRunMode}
              disabled={busy}
              onChange={(v) => setDesktopRunMode(v)}
              options={[
                { value: "dry_run", label: "预演模式（默认安全 · 仅高亮不输入）" },
                { value: "guide", label: "画圈引导（透明穿透浮层 · 零点击）" },
                { value: "background", label: "后台无鼠标（UIA Pattern 触发）" },
                { value: "drive", label: "全自动驾驶（SoM 编号 + 连续微动作）" },
              ]}
            />
          )}
          {local && (
            <>
              <Select
                aria-label="执行电脑"
                placeholder="选择执行电脑"
                value={selected?.id}
                disabled={busy}
                onChange={(v) => {
                  setDevice(v);
                  setPick(undefined);
                }}
                options={online.map((d) => ({ label: d.name, value: d.id }))}
              />
              {!online.length && !devices.isFetching && (
                <Alert
                  type="warning"
                  title={
                    devices.error?.message ||
                    "请在 Windows 桌面端连接电脑并记住本机操作授权，需支持 Python 和文件夹选择。"
                  }
                />
              )}
              <Checkbox
                checked={recursive}
                disabled={busy}
                onChange={(e) => setRecursive(e.target.checked)}
              >
                包含子目录
              </Checkbox>
              {active?.[0] === "files rename-copy" && (
                <>
                  <Input
                    aria-label="文件名前缀"
                    placeholder="新文件名前缀（例如 2027春装_）"
                    value={extractPrefixArg(line)}
                    disabled={busy}
                    onChange={(e) => updatePrefix(e.target.value)}
                  />
                  <small>修改前缀不会清空已选文件夹；原文件保持不变。</small>
                </>
              )}
              {active?.[0] === "docs extract" && (
                <>
                  <Select
                    aria-label="网页预览摘要字数"
                    value={maxSummaryChars}
                    disabled={busy}
                    onChange={(v) => setMaxSummaryChars(v)}
                    options={summaryCharOptions}
                  />
                  <small>
                    网页端仅回传前 {maxSummaryChars} 字摘要，完整正文保存于输出目录「汇总文档正文.md」。
                  </small>
                </>
              )}
              {active?.[0] === "table merge" && (
                <>
                  <Input
                    placeholder="去重列，可用逗号分隔，留空保留全部行"
                    value={dedupe}
                    disabled={busy}
                    onChange={(e) => setDedupe(e.target.value)}
                  />
                  <Input
                    placeholder="分组列（可选）"
                    value={group}
                    disabled={busy}
                    onChange={(e) => setGroup(e.target.value)}
                  />
                  <Input
                    placeholder="求和列，逗号分隔（可选）"
                    value={sum}
                    disabled={busy}
                    onChange={(e) => setSum(e.target.value)}
                  />
                  <small>请核对每份表的列名，缺失的去重列会按空值处理。</small>
                </>
              )}
              {confirmed && (
                <Alert
                  type="info"
                  title={selected?.name + " · " + pick.path}
                  description="写入新子目录。目录路径和处理摘要会回传工作台，可能含文件名、数据统计或正文片段。"
                />
              )}
            </>
          )}
          <Space wrap>
            {!busy ? (
              <Button
                type="primary"
                disabled={local && !selected}
                icon={local && !confirmed ? <FolderOpenOutlined /> : undefined}
                onClick={() => execute()}
              >
                {local ? (confirmed ? "确认执行" : "选择文件夹") : "运行命令"}
              </Button>
            ) : (
              <Button
                disabled={state === "正在提交"}
                onClick={() => controller.current?.abort()}
              >
                {state} · 停止等待
              </Button>
            )}
            {confirmed && !busy && (
              <Button onClick={() => setPick(undefined)}>重新选择</Button>
            )}
            {busy && <small>停止等待不会取消任务</small>}
          </Space>
          {error && <Alert type="error" title={error} />}
          {result && (
            <Result
              command={result.cmd}
              label={result.label}
              data={result.data}
              choose={(v) => {
                if (!busy) {
                  change("xuti " + v);
                  execute("xuti " + v);
                }
              }}
            />
          )}
          {local && (
            <details open>
              <summary>最近的本机任务</summary>
              {(recentJobs.data ?? []).map((j) => (
                <button
                  key={j.id}
                  className="wc-record"
                  disabled={busy}
                  onClick={() =>
                    void perform((signal) => follow(j.id, signal, "local-job"))
                  }
                >
                  {j.title} · {localScriptStatusLabels[j.status]} ·{" "}
                  {new Date(j.createdAt).toLocaleString()}
                </button>
              ))}
              {!recentJobs.data?.length && !recentJobs.isFetching && (
                <small>暂无本机 CLI 任务记录</small>
              )}
            </details>
          )}
          {local && (
            <details>
              <summary>
                工作区目录授权（{(grants.data ?? []).length} 条有效）
              </summary>
              <small>
                授权后的目录可在有效期内供后续 AI 员工安全复用（默认仅写入独立副本子目录，随时可撤销）。
              </small>
              <Space wrap>
                <Select
                  aria-label="目录授权模式"
                  size="small"
                  value={grantMode}
                  disabled={busy}
                  onChange={(v) => setGrantMode(v)}
                  options={grantModeOptions}
                />
                <Select
                  aria-label="授权有效期"
                  size="small"
                  value={grantDays}
                  disabled={busy}
                  onChange={(v) => setGrantDays(v)}
                  options={grantExpiryOptions}
                />
                <Button
                  size="small"
                  disabled={busy || !confirmed}
                  onClick={saveCurrentPickAsGrant}
                >
                  将当前所选目录加入授权
                </Button>
              </Space>
              {(grants.data ?? []).map((g) => (
                <div key={g.id} className="wc-item">
                  <strong>{g.rootPath}</strong>
                  <span>
                    {g.deviceName || "Windows 电脑"} ·{" "}
                    {grantModeLabels[g.accessMode]} ·{" "}
                    {g.expiresAt
                      ? `到期 ${new Date(g.expiresAt).toLocaleDateString()}`
                      : "长期有效"}
                  </span>
                  <Space>
                    <Button
                      size="small"
                      danger
                      disabled={busy}
                      onClick={() => revokeGrant(g.id)}
                    >
                      撤销
                    </Button>
                  </Space>
                </div>
              ))}
              {!grants.data?.length && !grants.isFetching && (
                <small>暂无持久化目录授权，请先点击「选择文件夹」后加入授权。</small>
              )}
            </details>
          )}
          {!!history.length && (
            <details>
              <summary>本次查询记录</summary>
              {history.map((h) => (
                <button
                  key={h}
                  disabled={busy}
                  className="wc-record"
                  onClick={() => change(h)}
                >
                  {h}
                </button>
              ))}
            </details>
          )}
        </div>
      </div>
      )}
    </section>
  );
}
