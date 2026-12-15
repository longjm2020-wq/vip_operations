import { useEffect, useRef, useState } from "react";
import type { GoalDraft } from "./assistant-goal-draft";
import { useQuery } from "@tanstack/react-query";
import { Alert, Button, Popconfirm, Spin } from "antd";
import {
  FullscreenOutlined, FullscreenExitOutlined, RadarChartOutlined,
  AimOutlined,
  ArrowRightOutlined,
  CheckCircleFilled,
  PlusOutlined,
  ReloadOutlined,
  ThunderboltOutlined,
} from "@ant-design/icons";
import { api } from "./api";
import { useUser } from "./shared";
import {
  AgentComposer,
  useAgentAttachmentUpload,
  type AgentOptions,
} from "./assistant-agent-panel";
import { ArtifactCard, teamActive } from "./assistant-team-panel";
import type { EmployeeTask } from "../../../packages/contracts/src/assistant-employees";
import {
  goalCreateSchema,
  type GoalAction,
  type AssistantGoal,
  type GoalConfig,
  type GoalRound,
} from "../../../packages/contracts/src/assistant-goals";
import "./assistant-goals.css";
import { GoalRoom } from "./goal-room";

const root = "/my-workspace/assistant/employees";
const modes = {
  once: "单次完成",
  urgent: "短期加急",
  daily: "每天推进",
  weekly: "每周推进",
};
const statusLabels = {
  QUEUED: "排队中",
  PLANNING: "拆分目标",
  REWORK: "修改中",
  PENDING: "待执行",
  RUNNING: "执行中",
  REVIEWING: "质检中",
  NEEDS_USER: "待你处理",
  FAILED: "需核对",
  CANCELED: "已停止",
  DONE: "已通过",
};
const stamp = (d: string) =>
  new Date(d).toLocaleString("zh-CN", {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
const money = (n: number) =>
  "¥" + (n > 0 && n < 0.01 ? n.toFixed(4) : n.toFixed(2));
const stageNames = {
  plan: "派单", execute: "执行", review: "验收", rework: "返工",
  webCheck: "联网判断", knowledge: "知识筛选",
};
function RoundUsage({ ledger }: { ledger: EmployeeTask["tokenLedger"] }) {
  if (!ledger?.calls || !ledger.byModel?.length) return null;
  return (
    <details className="goal-settings goal-usage">
      <summary>本轮费用与缓存 · 已记录 {ledger.calls} 次工作模型调用</summary>
      {ledger.byModel.map((item) => {
        const amounts = item.receipts;
        const cache = item.reportedCache;
        const historical = item.calls - (amounts?.calls ?? 0) - (amounts?.estimates ?? 0);
        return (
          <div key={item.model}>
            <strong>{item.model} · {item.calls} 次 · 约 {money(item.costRmb)}</strong>
            {amounts && amounts.calls > 0 && (
              <p>金额回执 {amounts.calls} 次 · {[
                amounts.usd > 0 && "$" + Number(amounts.usd.toFixed(8)),
                amounts.cny > 0 && "¥" + Number(amounts.cny.toFixed(8)),
              ].filter(Boolean).join(" + ") || "回执金额为零"}</p>
            )}
            {amounts && amounts.estimates > 0 && (
              <p>按用量估算 {amounts.estimates} 次 · {money(amounts.estimatedRmb)}</p>
            )}
            {historical > 0 && <p>历史记录 {historical} 次未分列原币金额</p>}
            <p>{cache?.input
              ? `缓存命中 ${(100 * cache.read / cache.input).toFixed(1)}% · ${cache.read.toLocaleString()} / ${cache.input.toLocaleString()} 输入 Token · 回报覆盖 ${cache.calls}/${item.calls} 次`
              : "缺少可计算命中率的缓存回执"}</p>
          </div>
        );
      })}
      {!!ledger.goalRequests?.length && (
        <details className="goal-requests">
          <summary>逐笔核对 · {ledger.goalRequests.length} 条回执</summary>
          <div>
            <table>
              <thead><tr><th>回执时间</th><th>环节 / 型号</th><th>输入</th><th>输出</th><th>缓存读取</th><th>金额</th></tr></thead>
              <tbody>{ledger.goalRequests.map((r, i) => (
                <tr key={i}>
                  <td>{new Date(r.at).toLocaleTimeString("zh-CN", { hour12: false })}</td>
                  <td>{stageNames[r.stage]} · {r.model}</td>
                  <td>{r.input?.toLocaleString() ?? "—"}</td>
                  <td>{r.output?.toLocaleString() ?? "—"}</td>
                  <td>{r.cached?.toLocaleString() ?? "—"}</td>
                  <td>{r.receipt
                    ? (r.receipt.unit === "USD" ? "$" : "¥") + r.receipt.amount
                    : "估 " + money(r.costRmb) + (r.estimatedWrites ? "*" : "")}</td>
                </tr>
              ))}</tbody>
            </table>
          </div>
          <small>仅列新版收到的用量或金额回执，时间按本机时区显示。— 表示未回报。</small>
          {ledger.goalRequests.some(r => r.estimatedWrites) && (
            <small>* 未回报缓存写入量，未命中部分按写入价保守估算，实际费用可能更低。</small>
          )}
        </details>
      )}
      <small>只统计本轮已记录的工作模型用量。美元按 1 美元约 ¥7.25 折算。命中率只计同时回报缓存和输入的请求，未回报的请求不按零命中计算。</small>
    </details>
  );
}
function stateLabel(g: AssistantGoal) {
  const current = g.history[0];
  if (g.status !== "ACTIVE")
    return {
      DONE: "已完成",
      REVIEW: "待你确认",
      PAUSED: "已暂停",
      BLOCKED: "需核对",
      STOPPED: "已停止",
    }[g.status];
  if (g.activeId && current)
    return current.paused && teamActive(current.status)
      ? "已暂停"
      : current.status === "DONE"
        ? "核对成果"
        : statusLabels[current.status];
  return Date.parse(g.nextDueAt) > Date.now() ? "等待下轮" : "准备派单";
}

export type GoalHandoff = GoalDraft & {
  source: string;
  owner: string;
  attachments: AgentOptions["attachments"];
  requestId: string;
};

function Editor({
  draft,
  onCreated,
  cancel,
  chatOnly,
}: {
  draft?: GoalHandoff;
  onCreated: (id: string, submitted: string[]) => void;
  cancel?: () => void;
  chatOnly?: () => void;
}) {
  const [id] = useState(() => draft?.requestId ?? crypto.randomUUID());
  const [goal, setGoal] = useState(draft?.goal ?? ""),
    [criteria, setCriteria] = useState("");
  const [mode, setMode] = useState<GoalConfig["mode"]>(draft?.mode ?? "once");
  const [budget, setBudget] = useState(draft?.budget ?? "8"),
    [rounds, setRounds] = useState(draft?.rounds ?? "7"),
    [hours, setHours] = useState(draft?.hours ?? "2");
  const [review, setReview] = useState(false),
    [start, setStart] = useState(draft?.start ?? "");
  const [files, setFiles] = useState<AgentOptions>({ attachments: draft?.attachments ?? [] });
  const uploads = useAgentAttachmentUpload(files, setFiles);
  const [saving, setSaving] = useState(false),
    [error, setError] = useState("");
  const recurring = mode === "daily" || mode === "weekly";
  const showTime = mode !== "urgent" && Boolean(draft?.start || draft?.timingNote);
  const startField = mode !== "urgent" && (
    <label>
      首次开始（本地时间，留空立即执行）
      <input
        type="datetime-local"
        value={start}
        onChange={(e) => setStart(e.target.value)}
      />
    </label>
  );
  const count = recurring ? Number(rounds) : 1;
  const minBudget = Math.ceil(count * 0.5);
  const examples = [
    {
      name: "上新文案",
      text: "为附件中的每款女装准备商品标题、卖点和尺码说明，汇总为一张表，缺失数据标明待确认。",
      mode: "urgent",
    },
    {
      name: "每周复盘",
      text: "根据本周提供的销售资料，分析畅销款和滞销款，核对数据后列出下周的三项优先行动。",
      mode: "weekly",
    },
    {
      name: "内容选题",
      text: "每天为通勤女装策划 3 个不重复的短视频选题，给出开场白、分镜和拍摄清单。",
      mode: "daily",
    },
  ] as const;
  async function submit() {
    const data = goalCreateSchema.safeParse({
      id,
      goal,
      criteria,
      mode,
      rounds: count,
      hours: mode === "urgent" ? Number(hours) : undefined,
      startAt:
        mode !== "urgent" && start ? new Date(start).toISOString() : undefined,
      budget: Number(budget),
      review,
      attachmentIds: files.attachments.map((f) => f.id),
    });
    if (!data.success) {
      setError("请检查目标和时间，每轮至少预留 ¥0.50 工作模型预算。");
      return;
    }
    setSaving(true);
    setError("");
    try {
      await api(root + "/goals", "POST", data.data);
      onCreated(id, data.data.attachmentIds);
    } catch (e) {
      setError((e as Error).message);
      setSaving(false);
    }
  }
  return (
    <form
      className="goal-editor"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <div className="goal-kicker">
        <AimOutlined /> 目标工作台
      </div>
      <h2>{draft ? "确认目标和预算" : "想让团队完成什么？"}</h2>
      <p>
        {draft?.suggestion
          ? draft.suggestion + "确认后才会派单。选「本次只对话」可返回原文，核对后再发送。"
          : draft
            ? "还没开始执行。请核对周期、次数、预算和附件。确认后，小序会拆分任务，安排 AI 员工并行处理并验收成果。"
            : "每个目标自动创建作战室，地图跟踪分工，按时间展示已验收成果。"}
      </p>
      <fieldset disabled={saving}>
        <div className="goal-writing">
          <textarea
            aria-label="总目标"
            required
            maxLength={3000}
            rows={3}
            value={goal}
            placeholder="写下总目标，例如为 10 款女装准备上新文案和拍摄清单…"
            onChange={(e) => setGoal(e.target.value)}
          />
          <AgentComposer
            value={files}
            change={setFiles}
            uploads={uploads}
            disabled={saving}
            extraLeading={<span>添加参考资料</span>}
            actions={<span>{goal.length} / 3000</span>}
          />
        </div>
        {!goal && (
          <div className="goal-examples">
            <span>试试</span>
            {examples.map((e) => (
              <button
                type="button"
                key={e.name}
                onClick={() => {
                  setGoal(e.text);
                  setMode(e.mode);
                }}
              >
                {e.name}
              </button>
            ))}
          </div>
        )}
        <div className="goal-fields">
          <label>
            执行方式
            <select
              value={mode}
              onChange={(e) => setMode(e.target.value as GoalConfig["mode"])}
            >
              {Object.entries(modes).map(([key, value]) => (
                <option key={key} value={key}>
                  {value}
                </option>
              ))}
            </select>
          </label>
          {recurring && (
            <label>
              执行轮数
              <input
                type="number"
                required
                min={2}
                max={365}
                value={rounds}
                onChange={(e) => setRounds(e.target.value)}
              />
            </label>
          )}
          {mode === "urgent" && (
            <label>
              期望几小时内完成
              <input
                type="number"
                required
                min={1}
                max={168}
                value={hours}
                onChange={(e) => setHours(e.target.value)}
              />
            </label>
          )}
          <label>
            工作模型总预算（元）
            <input
              type="number"
              required
              min={Math.max(1, minBudget)}
              max={10000}
              value={budget}
              onChange={(e) => setBudget(e.target.value)}
            />
          </label>
        </div>
        {showTime && <div className="goal-time">{startField}</div>}
        {draft?.timingNote && mode === draft.mode && (
          <p className="goal-warn">{draft.timingNote}</p>
        )}
        {mode === "urgent" ? (
          <p>
            <ThunderboltOutlined />{" "}
            优先排队，保留质检。实际交付时间取决于资料和员工负载。
          </p>
        ) : recurring ? (
          <p>
            首轮{start ? stamp(start) : "立即开始"}，此后
            {mode === "daily" ? "每天" : "每周"}推进一轮，首轮分配约{" "}
            {money(Number(budget) / Math.max(1, count))}。
          </p>
        ) : null}
        {Number(budget) < minBudget && (
          <p className="goal-warn">
            执行 {count} 轮至少需要 ¥{minBudget} 的总预算。
          </p>
        )}
        <details className="goal-settings">
          <summary>验收标准与更多设置{review ? " · 每轮由我确认" : ""}</summary>
          <textarea
            aria-label="验收标准"
            rows={2}
            value={criteria}
            maxLength={1000}
            placeholder="例如每款至少 3 个卖点，标注数据来源，缺少资料时先问我。"
            onChange={(e) => setCriteria(e.target.value)}
          />
          {!showTime && startField}
          <label className="goal-check">
            <input
              type="checkbox"
              checked={review}
              onChange={(e) => setReview(e.target.checked)}
            />
            每轮由我确认后再继续或完成
          </label>
        </details>
      </fieldset>
      <p className="goal-fine">
        工作模型按用量估算，受员工单次预算限制。搜索、图片和视频另计。开始后关闭页面仍会执行。
      </p>
      {error && <Alert type="error" title={error} />}
      <div className="goal-actions">
        {chatOnly && (
          <Button type="text" disabled={saving || uploads.uploading} onClick={chatOnly}>
            本次只对话
          </Button>
        )}
        {cancel && (
          <Button disabled={saving} onClick={cancel}>
            取消
          </Button>
        )}
        <Button
          htmlType="submit"
          type="primary"
          size="large"
          disabled={
            uploads.uploading ||
            goal.trim().length < 2 ||
            goal.length > 3000 ||
            !count ||
            Number(budget) < minBudget
          }
          loading={saving}
        >
          {start && mode !== "urgent" ? "安排目标" : "开始执行"}{" "}
          <ArrowRightOutlined />
        </Button>
      </div>
    </form>
  );
}
function useRoundTask(round?: GoalRound) {
  const user = useUser();
  return useQuery({
    queryKey: ["goal-task", user.id, round?.id],
    queryFn: async () => (await api(root + "/tasks/" + round!.id)).data as EmployeeTask,
    enabled: !!round,
    refetchInterval: round && teamActive(round.status) && !round.paused ? 6000 : false,
  });
}

function RoundView({ round, task, canContinue, refresh }: {
  round: GoalRound;
  task: ReturnType<typeof useRoundTask>;
  canContinue: boolean;
  refresh: () => void;
}) {
  const [text, setText] = useState(""),
    [files, setFiles] = useState<AgentOptions>({ attachments: [] }),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const uploads = useAgentAttachmentUpload(files, setFiles);
  const t = task.data;
  if (!t)
    return task.error ? (
      <Alert
        type="error"
        title={task.error.message}
        action={<Button onClick={() => void task.refetch()}>重试</Button>}
      />
    ) : (
      <Spin />
    );
  async function resume() {
    setBusy(true);
    setError("");
    try {
      const requestId = t?.inputRequestId;
      await api(
        root + "/tasks/" + round.id + (requestId ? "/supplement" : "/continue"),
        "POST",
        { requestId, text, attachmentIds: files.attachments.map((f) => f.id) },
      );
      setText("");
      setFiles({ attachments: [] });
      refresh();
      void task.refetch();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  const accepted = t.artifacts.filter((a) => a.status === "ACCEPTED");
  return (
    <div className="goal-round">
      <div className="goal-heading">
        <h3>
          {round.steps
            ? `子任务 · ${round.passed}/${round.steps} 通过`
            : round.stage}
        </h3>
        <span>
          {stamp(round.createdAt)} · 本轮 {money(round.used)} /{" "}
          {money(round.allowance)}
        </span>
      </div>
      <RoundUsage ledger={t.tokenLedger} />
      {t.plan && <p>{t.plan}</p>}
      {t.steps.map((s, i) => (
        <details key={s.id} className="goal-step">
          <summary>
            <b>{s.status === "DONE" ? <CheckCircleFilled /> : i + 1}</b>
            <span>
              {s.title}
              <small>
                {t.members.find((m) => m.id === s.memberId)?.name} ·{" "}
                {s.dependencies.length
                  ? "依赖 " +
                    s.dependencies
                      .map((id) => t.steps.find((d) => d.id === id)?.title)
                      .join("、")
                  : "可独立执行"}
              </small>
            </span>
            <em>{statusLabels[s.status]}</em>
          </summary>
          <p>{s.instruction}</p>
          {s.acceptance && <p>验收要求　{String(s.acceptance)}</p>}
          {s.review && <p>质检意见　{s.review}</p>}
          {s.error && <p className="goal-warn">{s.error}</p>}
          {s.model && (
            <small>
              {s.model} · 已尝试 {s.attempts} 次　{s.routeReason}
            </small>
          )}
        </details>
      ))}
      {t.error && <Alert type="warning" title={t.error} />}
      {t.summary && <p className="goal-summary">{t.summary}</p>}
      {accepted.length > 0 && (
        <>
          <h3>已验收成果 · {accepted.length}</h3>
          {accepted.map((a) => (
            <ArtifactCard key={a.id} artifact={a} />
          ))}
        </>
      )}
      {canContinue && ["NEEDS_USER", "FAILED"].includes(t.status) && (
        <div className="goal-followup">
          <textarea
            aria-label="补充说明"
            value={text}
            maxLength={8000}
            placeholder="补充资料或说明，保留已通过的步骤"
            onChange={(e) => setText(e.target.value)}
          />
          <AgentComposer
            value={files}
            change={setFiles}
            uploads={uploads}
            disabled={busy}
            actions={
              <Button
                type="primary"
                loading={busy}
                disabled={
                  uploads.uploading ||
                  !!(
                    t.inputRequestId &&
                    !text.trim() &&
                    !files.attachments.length
                  )
                }
                onClick={() => void resume()}
              >
                继续本轮
              </Button>
            }
          />
          {error && <Alert title={error} type="error" />}
        </div>
      )}
    </div>
  );
}

function GoalDetail({
  goal: g,
  refresh,
}: {
  goal: AssistantGoal;
  refresh: () => void;
}) {
  const [view, setView] = useState(""),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const round = g.history.find((r) => r.id === view) || g.history[0];
  const latest = g.history[0];
  const task = useRoundTask(round);
  const {refetch} = task;
  useEffect(() => {
    if (round) void refetch();
  }, [round?.id, round?.paused, round?.status, round?.passed, refetch]);
  const screen = useRef<HTMLElement>(null);
  const [full,setFull] = useState(false);
  useEffect(() => {
    const sync = () => setFull(document.fullscreenElement === screen.current);
    document.addEventListener("fullscreenchange", sync);
    return () => document.removeEventListener("fullscreenchange", sync);
  }, []);
  async function toggleFull() {
    try {
      if (full) await document.exitFullscreen();
      else await screen.current?.requestFullscreen();
    } catch { setError("当前浏览器无法开启全屏，请检查浏览器全屏权限。"); }
  }
  const [extra, setExtra] = useState("2");
  const paused = stateLabel(g) === "已暂停";
  const live = ["ACTIVE", "PAUSED"].includes(g.status);
  const ongoing = live || g.status === "REVIEW" || g.status === "BLOCKED";
  const used = g.history.reduce((v, r) => v + r.used, 0),
    held = g.history.reduce((v, r) => v + r.held, 0),
    pending = g.history.reduce((v, r) => v + r.pending, 0);
  const overdue =
    live &&
    g.deadlineAt &&
    Date.parse(g.deadlineAt) < Date.now() &&
    latest?.status !== "DONE";
  async function act(action: GoalAction) {
    setBusy(true);
    setError("");
    try {
      await api(root + "/goals/" + g.id + "/control", "POST", {
        action,
        version: g.version,
        ...(action === "increase" ? { extra: Number(extra) } : {}),
      });
      setView("");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      refresh();
      setBusy(false);
    }
  }
  return (
    <article ref={screen} className="goal-detail">
      <div className="goal-heading">
        <span className="goal-kicker">
          <RadarChartOutlined /> 目标作战室　{modes[g.mode]} · {stateLabel(g)}
        </span>
        <div className="goal-actions">
          {document.fullscreenEnabled && <Button size="small"
            icon={full ? <FullscreenExitOutlined /> : <FullscreenOutlined />}
            onClick={() => void toggleFull()}>{full ? "退出全屏" : "全屏展示"}</Button>}
          {live && (
            <Button
              size="small"
              disabled={busy}
              onClick={() => void act(paused ? "resume" : "pause")}
            >
              {paused ? "恢复" : "暂停"}
            </Button>
          )}
          {g.status === "BLOCKED" && !g.activeId && (
            <Button disabled={busy} onClick={() => void act("retry")}>
              重新派单
            </Button>
          )}
          {ongoing && (
            <Popconfirm
              getPopupContainer={node => screen.current ?? node.parentElement!}
              title="停止这个目标？"
              description="不会再派单，已发出的请求可能产生费用。"
              okText="确认停止"
              cancelText="保留"
              onConfirm={() => act("stop")}
            >
              <Button danger size="small" disabled={busy}>
                停止
              </Button>
            </Popconfirm>
          )}
        </div>
      </div>
      <h2>{g.goal.length > 88 ? g.goal.slice(0,88)+"…" : g.goal}</h2>
      {(g.criteria || g.goal.length > 88) && <details className="gw-criteria">
        <summary>查看完整目标与验收标准</summary><p>{g.goal}</p>{g.criteria && <p>验收标准　{g.criteria}</p>}
      </details>}
      <div className="goal-stats">
        <div>
          <span>已完成</span>
          <strong>
            {g.completed} / {g.rounds} 轮
          </strong>
        </div>
        <div>
          <span>工作模型用量折算 / 总预算</span>
          <strong>
            {pending && used === 0 ? "待核算" : money(used)} / ¥{g.budget}
          </strong>
        </div>
        <div>
          <span>
            {g.deadlineAt
              ? "期望交付"
              : g.activeId
                ? "本轮进度"
                : live
                  ? "计划开始"
                  : "目标状态"}
          </span>
          <strong className={overdue ? "goal-warn" : ""}>
            {g.deadlineAt
              ? (overdue ? "已超时 · " : "") + stamp(g.deadlineAt)
              : g.activeId && latest
                ? latest.stage
                : live
                  ? stamp(g.nextDueAt)
                  : stateLabel(g)}
          </strong>
        </div>
      </div>
      <GoalRoom goal={g} round={round} task={task.data} failed={task.isError}
        changeRound={setView} status={stateLabel(g)} />
      <p className="goal-fine">
        {pending
          ? `${pending} 次请求在途或用量未知，预留 ${money(held)}。 `
          : ""}
        优先按金额回执折算，缺少金额时按用量估算。搜索、图片和视频另计。
        {paused && "当前步骤完成后暂停。"}
      </p>
      {error && <Alert type="error" title={error} />}
      {g.note && (
        <Alert
          type={g.status === "REVIEW" ? "info" : "warning"}
          title={g.note}
        />
      )}
      {!round && live && (
        <p>
          {paused
            ? "已暂停，恢复后再安排。"
            : Date.parse(g.nextDueAt) > Date.now()
              ? "已预约，到时将自动安排 AI 员工。"
              : "等待小序分配员工，稍后在这里查看分工和成果。"}
        </p>
      )}
      {((g.status === "BLOCKED" && !g.activeId) ||
        (g.status === "ACTIVE" &&
          g.activeId &&
          latest &&
          ["NEEDS_USER", "FAILED"].includes(latest.status))) && (
        <details className="goal-settings">
          <summary>追加工作模型预算</summary>
          <p>
            追加后总预算为 ¥{g.budget + Number(extra)}
            ，本轮仍受员工预算限制。确认后需手动继续。
          </p>
          <label>
            追加金额（元）
            <input
              type="number"
              min={1}
              max={10000 - g.budget}
              value={extra}
              onChange={(e) => setExtra(e.target.value)}
            />
          </label>
          <Button
            disabled={
              busy ||
              !Number.isInteger(Number(extra)) ||
              Number(extra) < 1 ||
              Number(extra) + g.budget > 10000
            }
            onClick={() => void act("increase")}
          >
            确认追加
          </Button>
        </details>
      )}
      {round && (
        <RoundView
          key={round.id}
          round={round}
          task={task}
          canContinue={g.activeId === round.id && g.status === "ACTIVE"}
          refresh={refresh}
        />
      )}
      {g.status === "REVIEW" && round?.id === g.activeId && (
        <Button
          type="primary"
          disabled={busy}
          onClick={() => void act("approve")}
        >
          确认本轮交付
        </Button>
      )}
    </article>
  );
}

export function AssistantGoals({ draft, onDismiss }: {
  draft?: GoalHandoff;
  onDismiss?: (submitted?: string[] | "chat") => void;
} = {}) {
  const user = useUser();
  const [selected, setSelected] = useState(""),
    [creating, setCreating] = useState(false);
  const query = useQuery({
    queryKey: ["assistant-goals", user.id],
    queryFn: async () => (await api(root + "/goals")).data as AssistantGoal[],
    refetchInterval: (q) =>
      q.state.data?.some(
        (g) =>
          g.status === "ACTIVE" &&
          (g.activeId || Date.parse(g.nextDueAt) <= Date.now() + 30000),
      )
        ? 6000
        : 30000,
  });
  const goals = query.data || [];
  const current = goals.find((g) => g.id === selected) || goals[0];
  const refresh = () => void query.refetch();
  return (
    <section className="goal-workspace" aria-label="目标工作台">
      {query.error && (
        <Alert
          type="error"
          title={query.error.message}
          action={<Button onClick={refresh}>重试</Button>}
        />
      )}
      {query.isLoading ? (
        <Spin />
      ) : query.data && (draft || creating || !current) ? (
        <Editor
          key={draft?.requestId ?? "new"}
          draft={draft}
          chatOnly={draft?.suggestion ? () => onDismiss?.("chat") : undefined}
          cancel={draft ? () => onDismiss?.() : current ? () => setCreating(false) : undefined}
          onCreated={(id, submitted) => {
            if (draft) onDismiss?.(submitted);
            setSelected(id);
            setCreating(false);
            refresh();
          }}
        />
      ) : current ? (
        <div className="goal-columns">
          <nav className="gw-toolbar" aria-label="我的目标">
            <strong>我的目标</strong>
            <select aria-label="切换目标" value={current.id} onChange={e => setSelected(e.target.value)}>
              {goals.map(g => <option key={g.id} value={g.id}>
                {stateLabel(g)} · {g.goal.slice(0,80)}
              </option>)}
            </select>
            <Button type="text" aria-label="刷新目标" icon={<ReloadOutlined />} onClick={refresh} />
            <Button icon={<PlusOutlined />} type="primary" onClick={() => setCreating(true)}>新建目标</Button>
          </nav>
          <GoalDetail key={current.id} goal={current} refresh={refresh} />
        </div>
      ) : null}
    </section>
  );
}
