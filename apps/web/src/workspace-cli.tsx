import { useEffect, useRef, useState } from "react";
import { Alert, App, Button, Checkbox, Input, Select, Space, Tag } from "antd";
import {
  CodeOutlined,
  CopyOutlined,
  FolderOpenOutlined,
  SearchOutlined,
} from "@ant-design/icons";
import { useQuery } from "@tanstack/react-query";
import { api } from "./api";
import {
  batchRequest,
  parseWorkCommand,
  watchComplete,
  workCommands,
} from "../../../packages/contracts/src/workspace-cli";
import type { DesktopState } from "../../../packages/contracts/src/assistant-desktop";
import {
  localScriptStatusLabels,
  type LocalScriptJobView,
} from "../../../packages/contracts/src/desktop-local-script";
import "./workspace-cli.css";

const root = "/my-workspace/assistant/";
const desktop = root + "desktop";
const jobs = desktop + "/cli/jobs";
const columns = (v: string) =>
  v
    .split(/[,，]/)
    .map((x) => x.trim())
    .filter(Boolean);
const lineFor = (s: string) => s.trim().replace(/^xuti\s+/i, "");
const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
type Item = Record<string, unknown>;
function Result({
  data,
  command,
  choose,
}: {
  data: unknown;
  command: string;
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
      ? list.map(({ id, name, kind, activeTasks, queuedTasks }) => ({
          id,
          name,
          kind,
          activeTasks,
          queuedTasks,
        }))
      : data;
  const json = JSON.stringify(display, null, 2);
  return (
    <div className="wc-output" aria-label="运行结果">
      <div className="wc-between">
        <strong>
          运行结果 {Array.isArray(list) && " · " + list.length + " 条"}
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
                  ? "执行 " + row.activeTasks + " · 排队 " + row.queuedTasks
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
  const [line, setLine] = useState("xuti employee list"),
    [search, setSearch] = useState("");
  const [device, setDevice] = useState(""),
    [recursive, setRecursive] = useState(false);
  const [dedupe, setDedupe] = useState(""),
    [group, setGroup] = useState(""),
    [sum, setSum] = useState("");
  const [state, setState] = useState(""),
    [error, setError] = useState("");
  const [result, setResult] = useState<{ cmd: string; data: unknown }>();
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
  const local = active?.[2] === "本机";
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
    setLine(value);
    setError("");
    setPick(undefined);
    setResult(undefined);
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
  const output = (cmd: string, data: unknown) => setResult({ cmd, data });
  async function follow(
    id: string,
    signal: AbortSignal,
    first?: LocalScriptJobView,
  ) {
    setState("跟踪本机任务");
    for (let n = 0; n < 300 && !signal.aborted; n++) {
      const job =
        n === 0 && first
          ? first
          : ((
              await api(jobs + "/" + id, "GET", undefined, undefined, {
                signal,
              })
            ).data as LocalScriptJobView);
      if (signal.aborted) return;
      output(job.title, job);
      if (["DONE", "FAILED", "CANCELED"].includes(job.status)) {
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
        setState(cmd.command === "task watch" ? "跟踪任务中" : "查询中");
        setHistory((prev) =>
          [value, ...prev.filter((x) => x !== value)].slice(0, 6),
        );
        for (let n = 0; n < 200 && !signal.aborted; n++) {
          const data = (
            await api(root + cmd.path, "GET", undefined, undefined, { signal })
          ).data;
          if (signal.aborted) return;
          output(value, data);
          if (cmd.command !== "task watch" || watchComplete(data.status))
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
      });
      if (!parsed.success) throw Error("请检查文件名前缀或表格列名及数量");
      setState("正在提交");
      setPick(undefined);
      const job = (
        await api(jobs, "POST", parsed.data, pick.requestId, { signal })
      ).data;
      if (signal.aborted) return;
      void devices.refetch();
      await follow(job.id, signal, job);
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
        <Input
          aria-label="搜索命令"
          placeholder="搜索名称或命令"
          prefix={<SearchOutlined />}
          allowClear
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
      </div>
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
              : "仅执行已登记的查询，按当前账号权限返回结果。"}
          </small>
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
              command={lineFor(result.cmd).split(" ").slice(0, 2).join(" ")}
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
              {devices.data?.scriptJobs
                ?.filter((j) => j.scriptKind === "silent_data_batch")
                .map((j) => (
                  <button
                    key={j.id}
                    className="wc-record"
                    disabled={busy}
                    onClick={() =>
                      void perform((signal) => follow(j.id, signal))
                    }
                  >
                    {j.title} · {localScriptStatusLabels[j.status]} ·{" "}
                    {new Date(j.createdAt).toLocaleString()}
                  </button>
                ))}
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
    </section>
  );
}
