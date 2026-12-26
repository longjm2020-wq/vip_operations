import { useEffect, useRef, useState } from "react";
import type { GoalDraft } from "./assistant-goal-draft";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Alert, App, Button, Empty, Popconfirm, Spin, Tag } from "antd";
import {
  FullscreenOutlined,
  FullscreenExitOutlined,
  AimOutlined,
  ArrowLeftOutlined,
  ArrowRightOutlined,
  CheckCircleFilled,
  DeleteOutlined,
  EditOutlined,
  PlusOutlined,
  ReloadOutlined,
  RollbackOutlined,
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
import {
  switchEmployeeToSmartRoute,
  useEmployeeDirectory,
} from "./assistant-employees";
import type { EmployeeTask } from "../../../packages/contracts/src/assistant-employees";
import {
  goalCreateSchema,
  goalUpdateSchema,
  type GoalAction,
  type AssistantGoal,
  type GoalConfig,
  type GoalRound,
} from "../../../packages/contracts/src/assistant-goals";
import "./assistant-goals.css";
import { GoalRoom } from "./goal-room";
import { operatingPlan, operatingMetrics, operatingAdvice } from "../../../packages/contracts/src/goal-operations";

const root = "/my-workspace/assistant/employees";
const modes = {
  once: "单次完成",
  urgent: "短期加急",
  daily: "每天推进",
  weekly: "每周推进",
};
const modeChoices: Array<{
  value: GoalConfig["mode"];
  title: string;
  desc: string;
}> = [
  { value: "once", title: "单次完成", desc: "一次性交付" },
  { value: "urgent", title: "短期加急", desc: "优先排队" },
  { value: "daily", title: "每天推进", desc: "按日循环" },
  { value: "weekly", title: "每周推进", desc: "按周复盘" },
];
const modePresets = {
  daily: [7, 14, 30],
  weekly: [4, 8, 12],
  urgent: [2, 6, 24],
} as const;
const budgetPresets = [5, 8, 20] as const;
function toLocalDateTimeInput(iso?: string) {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}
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
  editing,
  onCreated,
  onUpdated,
  cancel,
  chatOnly,
  subscriptionActive = false,
  subscriptionSummary = "",
}: {
  draft?: GoalHandoff;
  editing?: AssistantGoal;
  onCreated: (id: string, submitted: string[]) => void;
  onUpdated?: (restarted: boolean) => void;
  cancel?: () => void;
  chatOnly?: () => void;
  subscriptionActive?: boolean;
  subscriptionSummary?: string;
}) {
  const canReadCompass = useUser().permissions.includes("analytics.read");
  const isEditing = Boolean(editing);
  const [operations, setOperations] = useState(
    Boolean(editing ? editing.operations : draft?.operations),
  );
  const [compass, setCompass] = useState(
    Boolean(editing?.operations === "compass"),
  );
  const [id] = useState(() => editing?.id ?? draft?.requestId ?? crypto.randomUUID());
  const [goal, setGoal] = useState(editing?.goal ?? draft?.goal ?? ""),
    [criteria, setCriteria] = useState(editing?.criteria ?? "");
  const [mode, setMode] = useState<GoalConfig["mode"]>(
    editing?.mode ?? draft?.mode ?? "once",
  );
  const [budget, setBudget] = useState(
      editing ? String(editing.budget) : draft?.budget ?? "8",
    ),
    [budgetCustomized, setBudgetCustomized] = useState(
      Boolean(editing || draft?.budget),
    ),
    [rounds, setRounds] = useState(
      editing
        ? editing.mode === "daily" || editing.mode === "weekly"
          ? String(editing.rounds)
          : "7"
        : draft?.rounds ?? "7",
    ),
    [roundsCustomized, setRoundsCustomized] = useState(
      Boolean(
        (editing && (editing.mode === "daily" || editing.mode === "weekly")) ||
          draft?.rounds,
      ),
    ),
    [hours, setHours] = useState(
      editing?.hours ? String(editing.hours) : draft?.hours ?? "2",
    );
  const [review, setReview] = useState(editing?.review ?? false),
    [start, setStart] = useState(
      editing ? toLocalDateTimeInput(editing.startAt) : draft?.start ?? "",
    );
  const [restartActiveRound, setRestartActiveRound] = useState(false);
  const [resumeAfterSave, setResumeAfterSave] = useState(
    Boolean(editing && ["PAUSED", "BLOCKED", "STOPPED"].includes(editing.status)),
  );
  const [files, setFiles] = useState<AgentOptions>({
    attachments: editing?.attachments ?? draft?.attachments ?? [],
  });
  const uploads = useAgentAttachmentUpload(files, setFiles);
  const [saving, setSaving] = useState(false),
    [error, setError] = useState("");
  const recurring = mode === "daily" || mode === "weekly";
  const hasActiveUnfinishedRound = Boolean(
    editing?.activeId &&
      editing.history[0]?.status !== "DONE" &&
      editing.status !== "STOPPED",
  );
  const canResumeOnSave = Boolean(
    editing && ["PAUSED", "BLOCKED", "STOPPED"].includes(editing.status),
  );
  const lockToRecurring = Boolean(editing && editing.completed >= 2);
  const minRoundsForEdit = editing
    ? Math.max(
        2,
        editing.completed +
          (hasActiveUnfinishedRound && !restartActiveRound ? 1 : 0),
      )
    : 2;
  const parsedRounds = Number(rounds);
  const parsedHours = Number(hours);
  const parsedBudget = Number(budget);
  const roundsValid =
    !recurring ||
    (rounds.trim() !== "" &&
      Number.isInteger(parsedRounds) &&
      parsedRounds >= minRoundsForEdit &&
      parsedRounds <= 365);
  const hoursValid =
    mode !== "urgent" ||
    (hours.trim() !== "" &&
      Number.isInteger(parsedHours) &&
      parsedHours >= 1 &&
      parsedHours <= 168);
  const count = recurring ? (roundsValid ? parsedRounds : 0) : 1;
  const minBudget = Math.ceil(Math.max(1, count) * 0.5);
  const effectiveBudget =
    subscriptionActive && !budgetCustomized
      ? Math.max(parsedBudget || 0, minBudget)
      : parsedBudget;
  const showTime =
    mode !== "urgent" && Boolean(draft?.start || draft?.timingNote);
  const startField = mode !== "urgent" && (
    <label>
      首次开始（留空立即执行）
      <input
        type="datetime-local"
        value={start}
        onChange={(e) => setStart(e.target.value)}
      />
    </label>
  );
  useEffect(() => {
    if (subscriptionActive && !budgetCustomized && Number(budget) < minBudget) {
      setBudget(String(Math.max(8, minBudget)));
    }
  }, [budget, budgetCustomized, minBudget, subscriptionActive]);
  function selectMode(nextMode: GoalConfig["mode"]) {
    if (lockToRecurring && (nextMode === "once" || nextMode === "urgent")) {
      return;
    }
    setMode(nextMode);
    setCompass(false);
    if (!roundsCustomized) {
      if (nextMode === "weekly") setRounds("4");
      else if (nextMode === "daily") setRounds("7");
    } else if (
      (nextMode === "daily" || nextMode === "weekly") &&
      Number(rounds) < minRoundsForEdit
    ) {
      setRounds(String(minRoundsForEdit));
    }
  }
  const examples = [
    {
      name: "30 天经营",
      text: "未来30天，每天分析店铺经营数据，找出增长机会，提出改善措施，每周复盘。缺少数据时先问我。",
      mode: "daily",
    },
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
  const advancedHints = [
    criteria.trim() && "已填验收标准",
    start && mode !== "urgent" && "已预约开始",
    review && "每轮由我确认",
  ].filter(Boolean);
  const doneNeedsMoreRounds = Boolean(
    editing && editing.status === "DONE" && count > 0 && count <= editing.completed,
  );
  async function submit() {
    if (!roundsValid || !hoursValid) {
      setError("请先修正标黄的周期或时间设置。");
      return;
    }
    const basePayload = {
      goal,
      criteria,
      mode,
      rounds: count,
      ...(mode === "daily" && operations
        ? { operations: compass && canReadCompass ? "compass" : "materials" }
        : {}),
      hours: mode === "urgent" ? parsedHours : undefined,
      startAt:
        mode !== "urgent" && start ? new Date(start).toISOString() : undefined,
      budget: effectiveBudget,
      review,
      attachmentIds: files.attachments.map((f) => f.id),
    };
    if (editing) {
      const parsed = goalUpdateSchema.safeParse({
        version: editing.version,
        ...basePayload,
        restartActiveRound: hasActiveUnfinishedRound && restartActiveRound,
        resumeAfterSave: canResumeOnSave && resumeAfterSave,
      });
      if (!parsed.success) {
        setError(
          parsed.error.issues[0]?.message ||
            "请检查目标、轮数、预算和时间设置。",
        );
        return;
      }
      setSaving(true);
      setError("");
      try {
        const res = await api(root + "/goals/" + editing.id + "/update", "POST", parsed.data);
        onUpdated?.(Boolean(res.data?.restarted));
      } catch (e) {
        setError((e as Error).message);
        setSaving(false);
      }
      return;
    }
    const data = goalCreateSchema.safeParse({
      id,
      ...basePayload,
    });
    if (!data.success) {
      setError(
        subscriptionActive
          ? "请检查目标、周期和时间设置。"
          : "请检查目标和时间，每轮至少预留 ¥0.50 工作模型预算。",
      );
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
  const submitLabel = editing
    ? hasActiveUnfinishedRound && restartActiveRound
      ? "保存并重新派单"
      : "保存调整"
    : start && mode !== "urgent"
      ? "安排目标"
      : "开始执行";
  return (
    <form
      className="goal-editor"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <div className="goal-editor-head">
        <div className="goal-kicker">
          <AimOutlined /> 目标工作台
        </div>
        {subscriptionActive && (
          <span
            className="goal-subscription-badge"
            title={`优先走${subscriptionSummary || "本机个人订阅"}，不按人民币计费；仅机密资料、PDF 或指定云端模型时按用量估算`}
          >
            <span className="goal-subscription-dot" aria-hidden="true" />
            <span>个人订阅免预算</span>
            {subscriptionSummary && <small>{subscriptionSummary}</small>}
          </span>
        )}
      </div>
      <h2>
        {editing
          ? "调整目标与安排"
          : draft
            ? subscriptionActive
              ? "确认目标与安排"
              : "确认目标与预算"
            : "想让团队完成什么？"}
      </h2>
      <p className="goal-subtitle">
        {editing
          ? "随时更新目标内容、验收标准、资料或执行节奏；默认不影响已完成的历史成果。"
          : draft?.suggestion
            ? draft.suggestion + "确认后才会派单；选「本次只对话」可返回原文核对。"
            : draft
              ? "尚未派单，请核对节奏与附件。确认后小序会自动拆解分工并验收成果。"
              : "自动创建作战室，拆分分工执行，并按时间展示已验收成果。"}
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
            actions={<span className="goal-char-count">{goal.length} / 3000</span>}
          />
        </div>
        {!isEditing && !goal && (
          <div className="goal-examples">
            <span>试试</span>
            {examples.map((e) => (
              <button
                type="button"
                key={e.name}
                onClick={() => {
                  setGoal(e.text);
                  setMode(e.mode);
                  const operating = e.name === "30 天经营";
                  setOperations(operating);
                  setCompass(false);
                  setRoundsCustomized(false);
                  setRounds(operating ? "30" : e.mode === "weekly" ? "4" : "7");
                }}
              >
                {e.name}
              </button>
            ))}
          </div>
        )}
        <div className="goal-section">
          <div className="goal-section-label">执行方式</div>
          <div className="goal-mode-grid" role="radiogroup" aria-label="执行方式">
            {modeChoices.map((item) => {
              const active = mode === item.value;
              const disabledMode =
                lockToRecurring &&
                (item.value === "once" || item.value === "urgent");
              return (
                <button
                  key={item.value}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  disabled={disabledMode}
                  title={
                    disabledMode
                      ? "该目标已完成多轮，请保持周期推进"
                      : undefined
                  }
                  className={`goal-mode-card${active ? " is-active" : ""}`}
                  onClick={() => selectMode(item.value)}
                >
                  <span className="goal-mode-card-title">{item.title}</span>
                  <span className="goal-mode-card-desc">{item.desc}</span>
                </button>
              );
            })}
          </div>
        </div>
        {recurring && (
          <div className="goal-cadence-bar">
            <div className="goal-cadence-row">
              <span className="goal-cadence-label">
                {mode === "daily" ? "持续天数" : "持续周数"}
                {editing && editing.completed > 0 && (
                  <small className="goal-cadence-done">
                    已完成 {editing.completed} 轮
                  </small>
                )}
              </span>
              <div className="goal-cadence-controls">
                {modePresets[mode].map((preset) => {
                  if (editing && preset < minRoundsForEdit) return null;
                  const active = roundsValid && parsedRounds === preset;
                  return (
                    <button
                      key={preset}
                      type="button"
                      className={`goal-preset-btn${active ? " is-active" : ""}`}
                      onClick={() => {
                        setRounds(String(preset));
                        setRoundsCustomized(true);
                      }}
                    >
                      {preset} {mode === "daily" ? "天" : "周"}
                    </button>
                  );
                })}
                <label className="goal-unit-input">
                  <input
                    className="goal-unit-input-control"
                    type="number"
                    aria-label={mode === "daily" ? "持续天数" : "持续周数"}
                    min={minRoundsForEdit}
                    max={365}
                    placeholder={String(Math.max(minRoundsForEdit, mode === "daily" ? 7 : 4))}
                    value={rounds}
                    onChange={(e) => {
                      setRounds(e.target.value);
                      setRoundsCustomized(true);
                    }}
                  />
                  <span>{mode === "daily" ? "天" : "周"}</span>
                </label>
              </div>
            </div>
            {roundsValid ? (
              <p className="goal-cadence-note">
                {editing
                  ? `总计 ${parsedRounds} 轮（每${mode === "daily" ? "天" : "周"}推进 1 轮）${subscriptionActive ? "" : `，每轮均分约 ${money(effectiveBudget / Math.max(1, parsedRounds))}`}。`
                  : `首轮${start ? stamp(start) : "立即开始"}，此后每${mode === "daily" ? "天" : "周"}推进 1 轮，共 ${parsedRounds} 轮${subscriptionActive ? "" : `，首轮约 ${money(effectiveBudget / Math.max(1, parsedRounds))}`}。`}
              </p>
            ) : (
              <p className="goal-inline-error">
                请填写 {minRoundsForEdit}–365 之间的整数
                {mode === "daily" ? "天数" : "周数"}，或直接点选常用选项。
              </p>
            )}
          </div>
        )}
        {mode === "urgent" && (
          <div className="goal-cadence-bar">
            <div className="goal-cadence-row">
              <span className="goal-cadence-label">期望交付</span>
              <div className="goal-cadence-controls">
                {modePresets.urgent.map((preset) => {
                  const active = hoursValid && parsedHours === preset;
                  return (
                    <button
                      key={preset}
                      type="button"
                      className={`goal-preset-btn${active ? " is-active" : ""}`}
                      onClick={() => setHours(String(preset))}
                    >
                      {preset} 小时
                    </button>
                  );
                })}
                <label className="goal-unit-input">
                  <input
                    className="goal-unit-input-control"
                    type="number"
                    aria-label="期望几小时内完成"
                    min={1}
                    max={168}
                    placeholder="2"
                    value={hours}
                    onChange={(e) => setHours(e.target.value)}
                  />
                  <span>小时</span>
                </label>
              </div>
            </div>
            {hoursValid ? (
              <p className="goal-cadence-note">
                <ThunderboltOutlined /> 优先排队并保留质检，实际耗时取决于资料和员工负载。
              </p>
            ) : (
              <p className="goal-inline-error">
                请填写 1–168 小时内的期望时间，或直接点选常用选项。
              </p>
            )}
          </div>
        )}
        {!subscriptionActive && (
          <div className="goal-cadence-bar">
            <div className="goal-cadence-row">
              <span className="goal-cadence-label">模型总预算</span>
              <div className="goal-cadence-controls">
                {budgetPresets.map((preset) => {
                  if (preset < minBudget) return null;
                  const active = Number(budget) === preset;
                  return (
                    <button
                      key={preset}
                      type="button"
                      className={`goal-preset-btn${active ? " is-active" : ""}`}
                      onClick={() => {
                        setBudgetCustomized(true);
                        setBudget(String(preset));
                      }}
                    >
                      ¥{preset}
                    </button>
                  );
                })}
                <label className="goal-unit-input">
                  <input
                    className="goal-unit-input-control"
                    type="number"
                    aria-label="工作模型总预算（元）"
                    min={Math.max(1, minBudget)}
                    max={10000}
                    value={budget}
                    onChange={(e) => {
                      setBudgetCustomized(true);
                      setBudget(e.target.value);
                    }}
                  />
                  <span>元</span>
                </label>
              </div>
            </div>
          </div>
        )}
        {mode === "daily" && (
          <div className="goal-operating">
            <label className="goal-check">
              <input
                type="checkbox"
                checked={operations}
                onChange={(e) => {
                  setOperations(e.target.checked);
                  setCompass(false);
                }}
              />
              持续经营模式
            </label>
            {operations && (
              <>
                <p>首轮确认基线，之后每天核对变化，每 7 轮复盘，末轮总结。</p>
                {canReadCompass && (
                  <label className="goal-check">
                    <input
                      type="checkbox"
                      checked={compass}
                      onChange={(e) => setCompass(e.target.checked)}
                    />
                    每轮使用经营罗盘汇总
                  </label>
                )}
                <small>
                  {canReadCompass && compass
                    ? "将款号整体销售额、净额、销量和退货量交给工作模型；未更新至昨日会暂停派单。"
                    : "使用你提供的资料；原附件不会自动更新，缺少当期资料时需要补充。"}
                </small>
              </>
            )}
          </div>
        )}
        {showTime && <div className="goal-time">{startField}</div>}
        {draft?.timingNote && mode === draft.mode && (
          <p className="goal-warn">{draft.timingNote}</p>
        )}
        {effectiveBudget < minBudget && (
          <p className="goal-inline-error">
            执行 {count} 轮至少需要 ¥{minBudget} 的总预算。
            {minBudget <= 10000 && !draft?.budget && (
              <Button size="small" onClick={() => setBudget(String(minBudget))}>
                填入最低预算
              </Button>
            )}
          </p>
        )}
        {editing && (hasActiveUnfinishedRound || canResumeOnSave || doneNeedsMoreRounds) && (
          <div className="goal-edit-options">
            {hasActiveUnfinishedRound && (
              <div className="goal-edit-option">
                <label className="goal-check">
                  <input
                    type="checkbox"
                    checked={restartActiveRound}
                    onChange={(e) => setRestartActiveRound(e.target.checked)}
                  />
                  取消当前未完成轮次，按新目标立即重新派单
                </label>
                <small>
                  不勾选时保留当前正在执行的轮次，调整内容从下一轮生效；勾选后将停止本轮并立即按新要求重跑。
                </small>
              </div>
            )}
            {canResumeOnSave && (
              <label className="goal-check">
                <input
                  type="checkbox"
                  checked={resumeAfterSave}
                  onChange={(e) => setResumeAfterSave(e.target.checked)}
                />
                保存后立即恢复推进
              </label>
            )}
            {doneNeedsMoreRounds && (
              <p className="goal-cadence-note">
                该目标已完成；如需继续推进，请切换周期并增加总轮数。
              </p>
            )}
          </div>
        )}
        <details
          className="goal-settings"
          open={
            isEditing && (Boolean(criteria.trim()) || Boolean(start) || review)
              ? true
              : undefined
          }
        >
          <summary>
            验收标准与更多设置
            {advancedHints.length > 0 ? ` · ${advancedHints.join(" · ")}` : ""}
          </summary>
          <div className="goal-settings-body">
            <label>
              验收标准（可选）
              <textarea
                aria-label="验收标准"
                rows={2}
                value={criteria}
                maxLength={1000}
                placeholder="例如每款至少 3 个卖点，标注数据来源，缺少资料时先问我。"
                onChange={(e) => setCriteria(e.target.value)}
              />
            </label>
            {((!showTime && mode !== "urgent") || subscriptionActive) && (
              <div className="goal-settings-row">
                {!showTime && startField}
                {subscriptionActive && (
                  <label>
                    云端回退兜底预算（元，可选）
                    <input
                      type="number"
                      min={Math.max(1, minBudget)}
                      max={10000}
                      value={budget}
                      onChange={(e) => {
                        setBudgetCustomized(true);
                        setBudget(e.target.value);
                      }}
                    />
                    <small>仅在引用机密资料、PDF 或指定云端模型时生效</small>
                  </label>
                )}
              </div>
            )}
            <label className="goal-check">
              <input
                type="checkbox"
                checked={review}
                onChange={(e) => setReview(e.target.checked)}
              />
              每轮由我确认后再继续或完成
            </label>
          </div>
        </details>
      </fieldset>
      {error && <Alert type="error" title={error} className="goal-form-alert" />}
      <div className="goal-editor-footer">
        <p className="goal-fine">
          {subscriptionActive
            ? "关闭页面仍会在后台执行；搜索、图片和视频按实际另计。"
            : "按实际用量估算，关闭页面仍会执行；搜索、图片和视频另计。"}
        </p>
        <div className="goal-actions">
          {chatOnly && (
            <Button
              type="text"
              size="large"
              disabled={saving || uploads.uploading}
              onClick={chatOnly}
            >
              本次只对话
            </Button>
          )}
          {cancel && (
            <Button size="large" disabled={saving} onClick={cancel}>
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
              !roundsValid ||
              !hoursValid ||
              effectiveBudget < minBudget
            }
            loading={saving}
          >
            {submitLabel} <ArrowRightOutlined />
          </Button>
        </div>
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

function RoundView({ round, task, canContinue, refresh, subscriptionActive = false }: {
  round: GoalRound;
  task: ReturnType<typeof useRoundTask>;
  canContinue: boolean;
  refresh: () => void;
  subscriptionActive?: boolean;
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
          {subscriptionActive && round.used === 0 && round.pending === 0
            ? `${stamp(round.createdAt)} · 个人订阅免计费`
            : `${stamp(round.createdAt)} · 本轮 ${money(round.used)} / ${money(round.allowance)}`}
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

type Notice = {id:string;key:string;name:string;message:string};
export function OperatingInbox({open}:{open:(id:string)=>void}){
  const user=useUser();
  const storage="xuti:operating-seen:"+user.id;
  const [seen,setSeen]=useState<string[]>(()=>{
    try{
      const keys=JSON.parse(localStorage.getItem(storage)||"[]");
      return Array.isArray(keys)?keys.filter((k)=>typeof k==="string").slice(-80):[];
    }catch{return [];}
  });
  const notices=useQuery({
    queryKey:["operating-notices",user.id],
    queryFn:async()=>(await api(root+"/operating-notices")).data as Notice[],
    refetchInterval:90000,
    retry:false,
  });
  const item=Array.isArray(notices.data)?notices.data.find(n=>n?.key && !seen.includes(n.key)):undefined;
  if(!item)return null;
  function dismiss(key:string){
    const next=[...seen,key].slice(-80);
    setSeen(next);
    try{localStorage.setItem(storage,JSON.stringify(next));}catch{/* Session only. */}
  }
  return <div className="goal-inbox" role="status">
    <button type="button" onClick={()=>{dismiss(item.key);open(item.id);}}>
      <strong>经营简报 · {item.message}</strong>　{item.name}
    </button>
    <Button type="text" size="small" onClick={()=>dismiss(item.key)}>已读</Button>
  </div>;
}

function OperationsReport({goal:g,round}:{goal:AssistantGoal;round?:GoalRound}){
  const n=round?.number ?? 1;
  const historical=round && round.id!==g.history[0]?.id;
  const plan=operatingPlan(n,g.rounds);
  const history=g.history.filter(r=>r.number>=plan.start && r.number<=n);
  const stats=operatingMetrics(history);
  const advice=operatingAdvice(history);
  const next=g.status==="REVIEW"?"等待你确认本轮成果。":
    g.status==="BLOCKED"?g.note:
    g.status==="DONE"?"已完成，请复核最终成果。":
    g.status==="STOPPED"?"已停止派单。":
    g.status==="PAUSED"?"恢复后再继续。":
    round?.status==="NEEDS_USER"?"请在下方补充资料。":
    round?.status==="FAILED"?"请查看本轮失败原因后继续。":advice;
  return <section className="goal-operating" aria-label="经营简报">
    <strong>第 {plan.week} 阶段 · 第 {plan.start}–{plan.end} 轮</strong>
    <p>第 {n} 轮 · {plan.report}　{plan.focus}</p>
    <p>{historical ? advice : next}</p>
    <details>
      <summary>本阶段已验收 {stats.accepted} 份 · 退回 {stats.rejected} 次 · {stats.pending ? "费用待核算" : "工作模型约 "+money(stats.used)}</summary>
      <p>截至第 {n} 轮，平均每份模型费用{stats.perDelivery === null?"待核算":"约 "+money(stats.perDelivery)}，
        {stats.minutes===null?"暂无完成用时":"已完成轮次平均用时 "+Math.ceil(stats.minutes)+" 分钟"}。</p>
      <small>按阶段已记费用均摊至已验收成果，用时从派单算至最后一份通过验收的成果生成。搜索和媒体费用另计。</small>
    </details>
    <small>资料来源 · {g.operations==="compass"?"经营罗盘款号汇总与所提供资料":"所提供资料"}{g.activeId || g.status!=="ACTIVE"?"":"　下一轮 "+stamp(g.nextDueAt)}</small>
  </section>;
}

function GoalDetail({
  goal: g,
  refresh,
  subscriptionActive = false,
  inTrash = false,
  onEdit,
  onTrashed,
  onRestore,
  onPurge,
}: {
  goal: AssistantGoal;
  refresh: () => void;
  subscriptionActive?: boolean;
  inTrash?: boolean;
  onEdit?: () => void;
  onTrashed?: () => void;
  onRestore?: () => Promise<void>;
  onPurge?: () => Promise<void>;
}) {
  const { message } = App.useApp();
  const user = useUser();
  const queryClient = useQueryClient();
  const employeeDirectory = useEmployeeDirectory(true, false);
  const [switchingAllRoutes, setSwitchingAllRoutes] = useState(false);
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
  const participatingFixedEmployees = subscriptionActive
    ? (employeeDirectory.data?.employees || []).filter(
        (emp) =>
          !emp.archived &&
          emp.workModel.mode !== "auto" &&
          (task.data?.members || []).some(
            (m) => m.id === emp.id || m.name === emp.name,
          ),
      )
    : [];
  const switchAllGoalEmployeesToSmartRoute = async () => {
    if (!participatingFixedEmployees.length) return;
    setSwitchingAllRoutes(true);
    let ok = 0;
    const failedNames: string[] = [];
    try {
      for (const emp of participatingFixedEmployees) {
        try {
          await switchEmployeeToSmartRoute(emp);
          ok += 1;
        } catch {
          failedNames.push(emp.name);
        }
      }
      await queryClient.invalidateQueries({
        queryKey: ["assistant-employees", user.id],
      });
      if (ok > 0) {
        message.success(`已将 ${ok} 个岗位切回个人订阅智能路由`);
      }
      if (failedNames.length > 0) {
        message.warning(`以下岗位切换失败：${failedNames.join("、")}`);
      }
    } finally {
      setSwitchingAllRoutes(false);
    }
  };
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
      if (action === "trash") onTrashed?.();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      refresh();
      setBusy(false);
    }
  }
  const statusTone =
    g.status === "DONE"
      ? "done"
      : g.status === "BLOCKED" || overdue
        ? "warn"
        : g.status === "ACTIVE" || g.status === "REVIEW"
          ? "active"
          : "idle";
  return (
    <article ref={screen} className="goal-detail">
      <header className="goal-hero">
        <div className="goal-hero-main">
          <div className="goal-title-row">
            <h2>{g.goal.length > 88 ? g.goal.slice(0, 88) + "…" : g.goal}</h2>
            <span className="goal-status-badge" data-tone={statusTone}>
              <i aria-hidden="true" />
              {stateLabel(g)}
            </span>
            <span className="goal-mode-tag">{modes[g.mode]}</span>
          </div>
          {(g.criteria || g.goal.length > 88) && (
            <details className="gw-criteria">
              <summary>查看完整目标与验收标准</summary>
              <p>{g.goal}</p>
              {g.criteria && <p>验收标准　{g.criteria}</p>}
            </details>
          )}
        </div>
        <div className="goal-actions">
          {!inTrash && onEdit && (
            <Button
              size="small"
              icon={<EditOutlined />}
              disabled={busy}
              onClick={onEdit}
            >
              编辑目标
            </Button>
          )}
          {document.fullscreenEnabled && (
            <Button
              size="small"
              icon={full ? <FullscreenExitOutlined /> : <FullscreenOutlined />}
              onClick={() => void toggleFull()}
            >
              {full ? "退出全屏" : "全屏展示"}
            </Button>
          )}
          {!inTrash && live && (
            <Button
              size="small"
              disabled={busy}
              onClick={() => void act(paused ? "resume" : "pause")}
            >
              {paused ? "恢复" : "暂停"}
            </Button>
          )}
          {!inTrash && g.status === "BLOCKED" && !g.activeId && (
            <Button size="small" disabled={busy} onClick={() => void act("retry")}>
              重新派单
            </Button>
          )}
          {!inTrash && ongoing && (
            <Popconfirm
              getPopupContainer={(node) => screen.current ?? node.parentElement!}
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
          {!inTrash && (
            <Popconfirm
              getPopupContainer={(node) => screen.current ?? node.parentElement!}
              title="将该目标移入回收站？"
              description={
                ongoing
                  ? "移入回收站后将停止当前推进并隐藏显示，后续可在回收站随时恢复。"
                  : "移入回收站后将从列表隐藏，历史交付与轮次仍保留，可随时恢复。"
              }
              okText="移入回收站"
              cancelText="取消"
              onConfirm={() => act("trash")}
            >
              <Button
                size="small"
                icon={<DeleteOutlined />}
                disabled={busy}
              >
                删除
              </Button>
            </Popconfirm>
          )}
          {inTrash && onRestore && (
            <Button
              type="primary"
              size="small"
              icon={<RollbackOutlined />}
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                setError("");
                try {
                  await onRestore();
                } catch (e) {
                  setError((e as Error).message);
                } finally {
                  setBusy(false);
                }
              }}
            >
              恢复目标
            </Button>
          )}
          {inTrash && onPurge && (
            <Popconfirm
              getPopupContainer={(node) => screen.current ?? node.parentElement!}
              title="彻底删除这个目标？"
              description="删除后无法恢复，历史轮次关联记录也会一并清除。"
              okText="彻底删除"
              okButtonProps={{ danger: true }}
              cancelText="取消"
              onConfirm={async () => {
                setBusy(true);
                setError("");
                try {
                  await onPurge();
                } catch (e) {
                  setError((e as Error).message);
                } finally {
                  setBusy(false);
                }
              }}
            >
              <Button danger size="small" icon={<DeleteOutlined />} disabled={busy}>
                彻底删除
              </Button>
            </Popconfirm>
          )}
        </div>
      </header>
      <div className="goal-stats">
        <div>
          <span>已完成</span>
          <strong>
            {g.completed} / {g.rounds} 轮
          </strong>
        </div>
        <div>
          <span>
            {subscriptionActive && used === 0 && pending === 0
              ? "工作模型费用"
              : "工作模型用量折算 / 总预算"}
          </span>
          <strong>
            {subscriptionActive && used === 0 && pending === 0
              ? "个人订阅 · ¥0.00"
              : `${pending && used === 0 ? "待核算" : money(used)} / ¥${g.budget}`}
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
      {participatingFixedEmployees.length > 0 && (
        <Alert
          type="warning"
          showIcon
          style={{ marginBottom: 10 }}
          title={`当前目标中有 ${participatingFixedEmployees.length} 个岗位锁定了专用模型（${participatingFixedEmployees.map((e) => e.name).join("、")}），未走个人订阅主通道`}
          action={
            <Button
              size="small"
              type="primary"
              loading={switchingAllRoutes}
              onClick={() => void switchAllGoalEmployeesToSmartRoute()}
            >
              一键全部改回智能路由
            </Button>
          }
        />
      )}
      {g.operations && <OperationsReport goal={g} round={round}/>}
      <GoalRoom goal={g} round={round} task={task.data} failed={task.isError}
        changeRound={setView} status={stateLabel(g)}
        subscriptionActive={subscriptionActive} />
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
      {!inTrash && g.deletedAt === undefined && ((g.status === "BLOCKED" && !g.activeId) ||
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
          subscriptionActive={subscriptionActive}
        />
      )}
      {!inTrash && g.status === "REVIEW" && round?.id === g.activeId && (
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

export function AssistantGoals({
  draft,
  onDismiss,
  initialId,
  subscriptionActive = false,
  subscriptionSummary = "",
}: {
  initialId?: string;
  draft?: GoalHandoff;
  onDismiss?: (submitted?: string[] | "chat") => void;
  subscriptionActive?: boolean;
  subscriptionSummary?: string;
} = {}) {
  const user = useUser();
  const { message } = App.useApp();
  const [selected, setSelected] = useState(initialId ?? ""),
    [creating, setCreating] = useState(false),
    [editingGoalId, setEditingGoalId] = useState(""),
    [trashOpen, setTrashOpen] = useState(false),
    [trashSelected, setTrashSelected] = useState(""),
    [trashBusyId, setTrashBusyId] = useState("");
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
  const trashQuery = useQuery({
    queryKey: ["assistant-goals-trash", user.id],
    queryFn: async () =>
      (await api(root + "/goals?trashed=1")).data as AssistantGoal[],
    staleTime: 15000,
  });
  const goals = query.data || [];
  const trashGoals = trashQuery.data || [];
  const current = goals.find((g) => g.id === selected) || goals[0];
  const editingGoal = goals.find((g) => g.id === editingGoalId);
  const currentTrashed = trashGoals.find((g) => g.id === trashSelected);
  const refresh = () => {
    void query.refetch();
    void trashQuery.refetch();
  };
  const restoreGoal = async (g: AssistantGoal) => {
    setTrashBusyId(g.id);
    try {
      await api(root + "/goals/" + g.id + "/control", "POST", {
        action: "restore",
        version: g.version,
      });
      message.success("已从回收站恢复目标");
      setTrashSelected("");
      setTrashOpen(false);
      setSelected(g.id);
      refresh();
    } catch (e) {
      message.error((e as Error).message || "恢复目标失败");
    } finally {
      setTrashBusyId("");
    }
  };
  const purgeGoal = async (g: AssistantGoal) => {
    setTrashBusyId(g.id);
    try {
      await api(root + "/goals/" + g.id + "/control", "POST", {
        action: "purge",
        version: g.version,
      });
      message.success("已彻底删除该目标");
      if (trashSelected === g.id) setTrashSelected("");
      refresh();
    } catch (e) {
      message.error((e as Error).message || "彻底删除失败");
    } finally {
      setTrashBusyId("");
    }
  };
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
      ) : trashOpen ? (
        <div className="goal-columns">
          <nav className="gw-toolbar" aria-label="目标回收站">
            <strong>目标回收站（{trashGoals.length}）</strong>
            <Button
              size="small"
              icon={<ArrowLeftOutlined />}
              onClick={() => {
                setTrashOpen(false);
                setTrashSelected("");
              }}
            >
              返回我的目标
            </Button>
            <Button
              type="text"
              aria-label="刷新回收站"
              icon={<ReloadOutlined />}
              onClick={refresh}
            />
          </nav>
          {trashQuery.isLoading ? (
            <Spin />
          ) : trashGoals.length === 0 ? (
            <div style={{ padding: "48px 16px" }}>
              <Empty description="回收站暂无已删除的目标" />
            </div>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
              <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                {trashGoals.map((g) => (
                  <div
                    key={g.id}
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      flexWrap: "wrap",
                      gap: 10,
                      padding: "12px 14px",
                      borderRadius: 10,
                      background:
                        currentTrashed?.id === g.id
                          ? "rgba(56, 189, 248, 0.12)"
                          : "rgba(15, 23, 42, 0.65)",
                      border:
                        currentTrashed?.id === g.id
                          ? "1px solid rgba(56, 189, 248, 0.45)"
                          : "1px solid rgba(148, 163, 184, 0.18)",
                    }}
                  >
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div
                        style={{
                          display: "flex",
                          alignItems: "center",
                          gap: 8,
                          flexWrap: "wrap",
                        }}
                      >
                        <strong style={{ color: "#f1f5f9", fontSize: 13.5 }}>
                          {g.goal.length > 80 ? g.goal.slice(0, 80) + "…" : g.goal}
                        </strong>
                        <Tag style={{ margin: 0 }}>{stateLabel(g)}</Tag>
                        <Tag color="blue" style={{ margin: 0 }}>
                          {modes[g.mode]}
                        </Tag>
                      </div>
                      <div
                        style={{
                          marginTop: 4,
                          fontSize: 12,
                          color: "#94a3b8",
                        }}
                      >
                        已完成 {g.completed} / {g.rounds} 轮
                        {g.deletedAt ? ` · 删除于 ${stamp(g.deletedAt)}` : ""}
                      </div>
                    </div>
                    <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                      <Button
                        size="small"
                        onClick={() =>
                          setTrashSelected(
                            currentTrashed?.id === g.id ? "" : g.id,
                          )
                        }
                      >
                        {currentTrashed?.id === g.id ? "收起详情" : "查看历史"}
                      </Button>
                      <Button
                        type="primary"
                        size="small"
                        icon={<RollbackOutlined />}
                        loading={trashBusyId === g.id}
                        onClick={() => void restoreGoal(g)}
                      >
                        恢复
                      </Button>
                      <Popconfirm
                        title="彻底删除这个目标？"
                        description="删除后无法恢复，历史轮次关联记录也会一并清除。"
                        okText="彻底删除"
                        okButtonProps={{ danger: true }}
                        cancelText="取消"
                        onConfirm={() => purgeGoal(g)}
                      >
                        <Button
                          danger
                          size="small"
                          icon={<DeleteOutlined />}
                          loading={trashBusyId === g.id}
                        >
                          彻底删除
                        </Button>
                      </Popconfirm>
                    </div>
                  </div>
                ))}
              </div>
              {currentTrashed && (
                <GoalDetail
                  key={currentTrashed.id}
                  goal={currentTrashed}
                  refresh={refresh}
                  subscriptionActive={subscriptionActive}
                  inTrash
                  onRestore={() => restoreGoal(currentTrashed)}
                  onPurge={() => purgeGoal(currentTrashed)}
                />
              )}
            </div>
          )}
        </div>
      ) : editingGoal ? (
        <Editor
          key={`${editingGoal.id}-${editingGoal.version}`}
          editing={editingGoal}
          subscriptionActive={subscriptionActive}
          subscriptionSummary={subscriptionSummary}
          cancel={() => setEditingGoalId("")}
          onCreated={(id) => {
            setSelected(id);
            setEditingGoalId("");
            refresh();
          }}
          onUpdated={(restarted) => {
            message.success(
              restarted
                ? "目标已更新，正在按新要求重新派单"
                : "目标调整已保存",
            );
            setEditingGoalId("");
            refresh();
          }}
        />
      ) : query.data && (draft || creating || (!current && trashGoals.length === 0)) ? (
        <Editor
          key={draft?.requestId ?? "new"}
          draft={draft}
          subscriptionActive={subscriptionActive}
          subscriptionSummary={subscriptionSummary}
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
            <select aria-label="切换目标" value={current.id} onChange={e => { setSelected(e.target.value); setEditingGoalId(""); }}>
              {goals.map(g => <option key={g.id} value={g.id}>
                {stateLabel(g)} · {g.goal.slice(0,80)}
              </option>)}
            </select>
            <Button type="text" aria-label="刷新目标" icon={<ReloadOutlined />} onClick={refresh} />
            <Button
              icon={<DeleteOutlined />}
              onClick={() => {
                setEditingGoalId("");
                setTrashOpen(true);
                void trashQuery.refetch();
              }}
            >
              {trashGoals.length > 0 ? `回收站 (${trashGoals.length})` : "回收站"}
            </Button>
            <Button icon={<PlusOutlined />} type="primary" onClick={() => { setEditingGoalId(""); setCreating(true); }}>新建目标</Button>
          </nav>
          <GoalDetail
            key={current.id}
            goal={current}
            refresh={refresh}
            subscriptionActive={subscriptionActive}
            onEdit={() => setEditingGoalId(current.id)}
            onTrashed={() => {
              message.success("已移入回收站，可随时点击「回收站」恢复");
              setEditingGoalId("");
              if (selected === current.id) setSelected("");
            }}
          />
        </div>
      ) : query.data && trashGoals.length > 0 ? (
        <div style={{ padding: "48px 16px", textAlign: "center" }}>
          <Empty
            description="暂无进行中的目标"
            style={{ marginBottom: 16 }}
          />
          <div style={{ display: "inline-flex", gap: 8 }}>
            <Button
              icon={<DeleteOutlined />}
              onClick={() => {
                setTrashOpen(true);
                void trashQuery.refetch();
              }}
            >
              打开回收站（{trashGoals.length}）
            </Button>
            <Button
              type="primary"
              icon={<PlusOutlined />}
              onClick={() => setCreating(true)}
            >
              新建目标
            </Button>
          </div>
        </div>
      ) : null}
    </section>
  );
}
