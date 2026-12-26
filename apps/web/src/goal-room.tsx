import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { App, Button, Tag } from "antd";
import {
  AimOutlined,
  CheckOutlined,
  ClockCircleOutlined,
  FlagFilled,
  NodeIndexOutlined,
  PauseOutlined,
  PlayCircleOutlined,
  RightOutlined,
  WarningOutlined,
} from "@ant-design/icons";
import { api } from "./api";
import { useUser } from "./shared";
import {
  switchEmployeeToSmartRoute,
  useEmployeeDirectory,
} from "./assistant-employees";
import type {
  AssistantGoal,
  GoalDelivery,
  GoalRound,
} from "../../../packages/contracts/src/assistant-goals";
import type { EmployeeTask } from "../../../packages/contracts/src/assistant-employees";
import type { TeamStep } from "../../../packages/contracts/src/assistant-team";
import { deliverySequence, goalMapLayout } from "./goal-map";
import { GoalResult } from "./goal-result";
import "./goal-room.css";

const labels = {
  DONE: "已通过",
  NEEDS_USER: "待你处理",
  FAILED: "需核对",
  RUNNING: "执行中",
  PENDING: "待执行",
  REWORK: "修改中",
  REVIEWING: "质检中",
  CANCELED: "已停止",
};
const tone = (s?: TeamStep["status"]) =>
  s === "DONE"
    ? "done"
    : s === "NEEDS_USER" || s === "FAILED"
      ? "warn"
      : s === "RUNNING" || s === "REWORK" || s === "REVIEWING"
        ? "active"
        : "idle";
const timestamp = (s: string) =>
  new Date(s).toLocaleString("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
function Terrain() {
  return (
    <svg
      className="gw-terrain"
      viewBox="0 0 920 380"
      preserveAspectRatio="none"
      aria-hidden="true"
    >
      {[
        "translate(104 340) rotate(-19)",
        "translate(748 26) rotate(155)",
        "translate(807 432) rotate(15)",
      ].map((t, i) => (
        <g
          key={t}
          transform={t}
          stroke={i === 1 ? "#669aff" : "#39b9c9"}
          fill="none"
        >
          {Array.from({ length: 25 }, (_, n) => (
            <path
              key={n}
              vectorEffect="non-scaling-stroke"
              strokeWidth={n % 5 ? 0.7 : 1.1}
              opacity={n % 5 ? 0.12 : 0.2}
              transform={
                "scale(" + (0.2 + n * 0.078) + ") rotate(" + n * 0.85 + ")"
              }
              d="M-220,4 C-211,-41 -158,-28 -125,-79 S-89,-128 -19,-106 S40,-139 107,-95 S120,-53 192,-31 S223,15 157,65 S64,44 31,94 S-42,139 -69,104 S-122,74 -145,59 S-232,49 -220,4Z"
            />
          ))}
        </g>
      ))}
    </svg>
  );
}

function TaskMap({
  task,
  focus,
  select,
  waiting,
  frozen,
}: {
  task?: EmployeeTask;
  focus?: string;
  select: (s: TeamStep) => void;
  waiting: string;
  frozen: boolean;
}) {
  const steps = task?.steps ?? [];
  const { width, height, nodes, edges, origin, finish } = goalMapLayout(steps);
  const [zoom, setZoom] = useState(1);
  const scroller = useRef<HTMLDivElement>(null);
  const active = useRef<HTMLButtonElement>(null);
  const position = (p: typeof origin) => ({
    left: (100 * p.x) / width + "%",
    top: (100 * p.y) / height + "%",
  });
  useEffect(() => {
    const box = scroller.current;
    const target = active.current;
    if (!box) return;
    const x = target?.offsetLeft ?? box.scrollWidth / 2;
    const y = target?.offsetTop ?? box.scrollHeight / 2;
    box.scrollTo(x - box.clientWidth / 2, y - box.clientHeight / 2);
  }, [focus, width, height, zoom, task?.id]);
  return (
    <div className="gw-map" data-frozen={frozen}>
      <div className="gw-mapbar">
        <strong>
          <NodeIndexOutlined /> 任务地图
        </strong>
        <div className="gw-key">
          <span data-tone="done">通过</span>
          <span data-tone="active">进行中</span>
          <span data-tone="warn">待处理</span>
          <span data-tone="idle">等待</span>
        </div>
        <div className="gw-zoom">
          <button
            aria-label="缩小地图"
            disabled={zoom <= 0.8}
            onClick={() => setZoom((z) => Math.max(0.8, z - 0.2))}
          >
            −
          </button>
          <button aria-label="重置地图" onClick={() => setZoom(1)}>
            {Math.round(zoom * 100)}%
          </button>
          <button
            aria-label="放大地图"
            disabled={zoom >= 1.6}
            onClick={() => setZoom((z) => Math.min(1.6, z + 0.2))}
          >
            +
          </button>
        </div>
      </div>
      <div
        className="gw-pan"
        ref={scroller}
        tabIndex={0}
        aria-label="任务依赖地图，可滚动"
      >
        <div
          className="gw-surface"
          style={{
            minWidth: width * zoom,
            minHeight: height * Math.max(1, zoom),
            width: Math.max(1, zoom) * 100 + "%",
            height: Math.max(1, zoom) * 100 + "%",
            fontSize: zoom * 10 + "px",
          }}
        >
          <Terrain />
          <svg
            className="gw-lines"
            viewBox={"0 0 " + width + " " + height}
            preserveAspectRatio="none"
            aria-hidden="true"
          >
            {!nodes.length && (
              <path
                d={"M55 " + origin.y + " H" + finish.x}
                strokeDasharray="4 8"
              />
            )}
            {edges.map(({ from, to, source, target }, i) => {
              const dest = steps.find((s) => s.id === target);
              const src = steps.find((s) => s.id === source);
              const status = tone(dest?.status ?? src?.status);
              const x = (from.x + to.x) / 2;
              const d =
                "M" +
                from.x +
                " " +
                from.y +
                " C" +
                x +
                " " +
                from.y +
                " " +
                x +
                " " +
                to.y +
                " " +
                to.x +
                " " +
                to.y;
              return (
                <g
                  key={i}
                  data-tone={status}
                  data-lit={source === focus || target === focus}
                >
                  <path d={d} className="gw-track" />
                  <path d={d} className="gw-stream" />
                </g>
              );
            })}
          </svg>
          <div className="gw-beacon" style={position(origin)}>
            <AimOutlined />
            <small>目标</small>
          </div>
          <div
            className="gw-beacon"
            data-end={task?.status === "DONE"}
            style={position(finish)}
          >
            <FlagFilled />
            <small>交付</small>
          </div>
          {!steps.length && (
            <div className="gw-wait" role="status">
              <ClockCircleOutlined /> {waiting}
            </div>
          )}
          {nodes.map((node) => {
            const s = steps[node.index];
            return (
              <button
                type="button"
                key={s.id}
                className="gw-pin"
                style={position(node)}
                ref={s.id === focus ? active : undefined}
                data-tone={tone(s.status)}
                aria-pressed={s.id === focus}
                title={s.title + " · " + labels[s.status]}
                onClick={() => select(s)}
              >
                <b>
                  {s.status === "DONE" ? (
                    <CheckOutlined />
                  ) : tone(s.status) === "warn" ? (
                    "!"
                  ) : (
                    node.index + 1
                  )}
                </b>
                <span>
                  <strong>{s.title}</strong>
                  <small>
                    {task?.members.find((m) => m.id === s.memberId)?.name} ·{" "}
                    {labels[s.status]}
                  </small>
                </span>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}

type Choice = { runId: string; stepId: string; id?: string };
export function GoalRoom({
  goal,
  round,
  task,
  changeRound,
  status,
  failed,
  subscriptionActive = false,
}: {
  goal: AssistantGoal;
  round?: GoalRound;
  task?: EmployeeTask;
  changeRound: (run: string) => void;
  status: string;
  failed: boolean;
  subscriptionActive?: boolean;
}) {
  const { message } = App.useApp();
  const user = useUser();
  const queryClient = useQueryClient();
  const directory = useEmployeeDirectory(true, false);
  const [switchingEmpId, setSwitchingEmpId] = useState("");
  const [choice, setChoice] = useState<Choice>();
  const [playing, setPlaying] = useState(false);
  const selected = choice?.runId === round?.id ? choice : undefined;
  const latest = goal.history[0];
  const index = useQuery({
    queryKey: [
      "goal-deliveries",
      user.id,
      goal.id,
      latest?.id,
      latest?.passed,
      latest?.status,
    ],
    queryFn: async () =>
      (
        await api(
          "/my-workspace/assistant/employees/goals/" + goal.id + "/deliveries",
        )
      ).data as GoalDelivery[],
    enabled: goal.history.length > 1,
  });
  const accepted = task?.artifacts.filter((a) => a.status === "ACCEPTED");
  const sequence = deliverySequence(
    index.data ?? [],
    round?.id ?? "",
    accepted,
  );
  const result = selected
    ? accepted?.find((a) =>
        selected.id ? a.id === selected.id : a.stepId === selected.stepId,
      )
    : accepted
        ?.slice()
        .sort(
          (a, b) =>
            Date.parse(b.createdAt) - Date.parse(a.createdAt) ||
            b.id.localeCompare(a.id),
        )[0];
  const steps = task?.steps ?? [];
  const focus =
    steps.find((s) => s.id === (selected?.stepId ?? result?.stepId)) ??
    steps.find((s) => tone(s.status) === "warn") ??
    steps.find((s) => tone(s.status) === "active") ??
    steps[0];
  const issue = steps.find((s) => tone(s.status) === "warn");
  const chosenId = result?.id ?? selected?.id;
  const current = sequence.findIndex((d) => d.id === chosenId);
  const rail = useRef<HTMLDivElement>(null);
  const cursor = useRef<HTMLButtonElement>(null);
  const rounds = new Map(goal.history.map((r) => [r.id, r.number]));
  const choose = (item: GoalDelivery) => {
    setChoice({ runId: item.runId, stepId: item.stepId, id: item.id });
    changeRound(item.runId === latest?.id ? "" : item.runId);
  };
  useEffect(() => {
    const box = rail.current;
    if (!box) return;
    box.scrollLeft = cursor.current
      ? cursor.current.offsetLeft -
        (box.clientWidth - cursor.current.offsetWidth) / 2
      : box.scrollWidth;
  }, [chosenId, sequence.length]);
  const next = sequence[current + 1];
  useEffect(() => {
    if (!playing) return;
    if (!selected || failed) {
      setPlaying(false);
      return;
    }
    if (!task) return;
    if (!next || !result) {
      setPlaying(false);
      return;
    }
    const timer = window.setTimeout(() => choose(next), 4500);
    return () => clearTimeout(timer);
  }, [playing, selected, failed, task?.id, result?.id, next?.id]);
  const waiting = failed
    ? "轮次加载失败"
    : !round
      ? status
      : !task
        ? "正在读取分工"
        : round.stage || status;
  const stop = () => setPlaying(false);
  const selectStep = (step: TeamStep) => {
    stop();
    if (round) setChoice({ runId: round.id, stepId: step.id });
  };
  const passed = steps.filter((s) => s.status === "DONE").length;
  const focusMember = focus
    ? task?.members.find((m) => m.id === focus.memberId)
    : undefined;
  const focusEmployee = focusMember
    ? directory.data?.employees.find(
        (e) =>
          !e.archived &&
          (e.id === focusMember.id ||
            e.name === focusMember.name ||
            e.name === focusMember.name.trim()),
      )
    : undefined;
  const focusIsFixed = Boolean(
    focusEmployee && focusEmployee.workModel.mode !== "auto",
  );
  const errorMentionsFixedModel = Boolean(
    (focus?.error || task?.error || "").includes("固定指定专用工作模型"),
  );
  const handleSwitchFocusEmployee = async () => {
    if (!focusEmployee) return;
    setSwitchingEmpId(focusEmployee.id);
    try {
      await switchEmployeeToSmartRoute(focusEmployee);
      await queryClient.invalidateQueries({
        queryKey: ["assistant-employees", user.id],
      });
      message.success("已将该岗位切回个人订阅智能路由，可点击重新推进继续执行");
    } catch (e) {
      message.error((e as Error).message || "切换智能路由失败");
    } finally {
      setSwitchingEmpId("");
    }
  };
  return (
    <section className="gw" aria-label="目标作战室">
      <div className="gw-top">
        <div className="gw-pass">
          <b
            style={{
              background:
                "conic-gradient(var(--app-success) " +
                (steps.length ? (passed / steps.length) * 100 : 0) +
                "%, var(--app-border-strong) 0)",
            }}
          >
            <span>
              {steps.length
                ? Math.round((passed / steps.length) * 100) + "%"
                : "—"}
            </span>
          </b>
          <div>
            <strong>{round ? "第 " + round.number + " 轮" : "等待派单"}</strong>
            <small>
              {steps.length
                ? passed + " / " + steps.length + " 步通过"
                : waiting}
            </small>
          </div>
        </div>
        {issue ? (
          <button className="gw-issue" onClick={() => selectStep(issue)}>
            <WarningOutlined />
            <span>
              {labels[issue.status]} · {issue.title}
            </span>
            <RightOutlined />
          </button>
        ) : (
          <span className="gw-stage">{round?.stage || status}</span>
        )}
        {goal.history.length > 1 && (
          <select
            aria-label="查看轮次"
            value={round?.id}
            onChange={(e) => {
              stop();
              setChoice(undefined);
              changeRound(e.target.value === latest?.id ? "" : e.target.value);
            }}
          >
            {goal.history.map((r) => (
              <option key={r.id} value={r.id}>
                第 {r.number} 轮 · {timestamp(r.createdAt)} · {r.stage}
              </option>
            ))}
          </select>
        )}
        {round && round.id !== latest.id && (
          <button
            className="gw-link"
            onClick={() => {
              stop();
              setChoice(undefined);
              changeRound("");
            }}
          >
            回到最新
          </button>
        )}
      </div>
      <div className="gw-grid">
        <TaskMap
          task={task}
          focus={focus?.id}
          select={selectStep}
          waiting={waiting}
          frozen={
            !!round?.paused ||
            goal.status !== "ACTIVE" ||
            round?.id !== goal.activeId
          }
        />
        <section
          className="gw-focus"
          key={result?.id ?? focus?.id ?? waiting}
          aria-label="节点详情"
        >
          <div className="gw-focus-title">
            <strong>{result ? "成果聚焦" : "任务详情"}</strong>
            <span>
              {result
                ? timestamp(result.createdAt)
                : focus
                  ? labels[focus.status]
                  : status}
            </span>
          </div>
          {result ? (
            <>
              <GoalResult artifact={result} />
              {focus && (
                <details>
                  <summary>任务分工与依赖</summary>
                  <p>
                    {task?.members.find((m) => m.id === focus.memberId)?.name} ·{" "}
                    {focus.dependencies.length
                      ? "依赖 " +
                        focus.dependencies
                          .map((id) => steps.find((s) => s.id === id)?.title)
                          .join("、")
                      : "可独立执行"}
                  </p>
                  <p>{focus.instruction}</p>
                </details>
              )}
            </>
          ) : focus ? (
            <>
              <h3>{focus.title}</h3>
              <small style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                <span>
                  {focusMember?.name} ·{" "}
                  {focus.dependencies.length
                    ? "依赖 " +
                      focus.dependencies
                        .map((id) => steps.find((s) => s.id === id)?.title)
                        .join("、")
                    : "可独立执行"}
                </span>
                {focusEmployee &&
                  (focusIsFixed ? (
                    <Tag color="warning" style={{ marginInlineEnd: 0, fontSize: 11 }}>
                      已固定专用模型 ·{" "}
                      {focusEmployee.workModel.modelIds[0] ||
                        focusEmployee.workModel.mode}
                    </Tag>
                  ) : (
                    <Tag color="success" style={{ marginInlineEnd: 0, fontSize: 11 }}>
                      {subscriptionActive ? "个人订阅智能路由" : "自动智能路由"}
                    </Tag>
                  ))}
              </small>
              {(focus.error || task?.error) && (
                <p className="goal-warn">{focus.error || task?.error}</p>
              )}
              {focusEmployee && (focusIsFixed || errorMentionsFixedModel) && (
                <div style={{ margin: "6px 0 8px" }}>
                  <Button
                    size="small"
                    type="primary"
                    loading={switchingEmpId === focusEmployee.id}
                    onClick={() => void handleSwitchFocusEmployee()}
                  >
                    一键改回智能路由
                  </Button>
                </div>
              )}
              <p>{focus.instruction}</p>
              {focus.review && <p>{focus.review}</p>}
            </>
          ) : (
            <>
              <h3>{waiting}</h3>
              <p>
                {task?.error ||
                  task?.plan ||
                  goal.note ||
                  goal.criteria ||
                  "分工后可在地图查看负责人和前置步骤。成果通过验收后会出现在这里。"}
              </p>
            </>
          )}
        </section>
      </div>
      <div className="gw-timehead">
        <strong>
          <ClockCircleOutlined /> 交付时间轴
        </strong>
        <small>
          {index.isError
            ? "仅显示所选轮次"
            : index.isFetching
              ? "核对中…"
              : sequence.length + " 项已验收"}
        </small>
        {index.isError && (
          <button className="gw-link" onClick={() => void index.refetch()}>
            重试
          </button>
        )}
        {sequence.length > 1 && (
          <button
            className="gw-link"
            onClick={() => {
              if (!playing) choose(sequence[0]);
              setPlaying(!playing);
            }}
          >
            {playing ? <PauseOutlined /> : <PlayCircleOutlined />}{" "}
            {playing ? "暂停回放" : "顺序回放"}
          </button>
        )}
      </div>
      <div className="gw-rail" ref={rail}>
        {!sequence.length && (
          <small>尚无已验收成果，交付后将按生成时间排列。</small>
        )}
        {sequence.map((d) => (
          <button
            type="button"
            key={d.id}
            ref={chosenId === d.id ? cursor : undefined}
            aria-pressed={chosenId === d.id}
            title={
              new Date(d.createdAt).toLocaleString("zh-CN") + " · " + d.title
            }
            onClick={() => {
              stop();
              choose(d);
            }}
          >
            <small>
              {timestamp(d.createdAt)} · 第 {rounds.get(d.runId)} 轮
            </small>
            <strong>{d.title}</strong>
          </button>
        ))}
      </div>
    </section>
  );
}
