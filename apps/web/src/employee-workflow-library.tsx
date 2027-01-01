import { useRef, useState } from "react";
import {
  Alert,
  App,
  Button,
  Empty,
  Input,
  Modal,
  Popconfirm,
  Select,
  Space,
  Tabs,
  Tag,
} from "antd";
import { useQuery } from "@tanstack/react-query";
import {
  employeeBatchPrefix,
  employeeWritingTemplates,
  employeeInspectionGoal,
  employeeReuseRetouchGoal,
  employeeReviewOptions,
  isRetouchPreset,
  type Employee,
  type EmployeeReviewMode,
  type EmployeeTask,
} from "../../../packages/contracts/src/assistant-employees";
import type {
  WorkflowDraft,
  WorkflowLibrary,
  WorkflowStats,
  SavedWorkflow,
} from "../../../packages/contracts/src/employee-workflows";
import {
  AgentComposer,
  useAgentAttachmentUpload,
  type AgentOptions,
} from "./assistant-agent-panel";
import { api } from "./api";
import { useUser } from "./shared";
import "./employee-workflow-library.css";

const root = "/my-workspace/assistant/employees";
const presets = [
  {
    name: "上新全套",
    goal: "根据所附商品资料，核对款号、颜色、版型与面料，合并交付卖点、搭配与平台文案。并行精修主图和制作短视频，验收后整理发布包，缺失信息标注待确认，不执行对外发布。",
  },
  { name: "批量商业精修", goal: employeeReuseRetouchGoal, kind: "image" },
  { name: "素材体检", goal: employeeInspectionGoal, kind: "image" },
  {
    name: "逐款文案",
    goal:
      employeeBatchPrefix +
      "\n按款号写标题、核心卖点与搭配建议，保留原始商品事实。\n",
    kind: "writing",
  },
  ...employeeWritingTemplates.map((t) => ({
    name: t.title,
    goal: t.prefix + "\n",
    kind: "writing",
  })),
];

function metrics(s: WorkflowStats) {
  const ratings = s.accepted + s.rejected;
  const unit =
    s.incomplete || !s.qualified
      ? "—"
      : [
          s.cny || !s.usd ? "¥" + (s.cny / s.qualified).toFixed(4) : "",
          s.usd ? "$" + (s.usd / s.qualified).toFixed(4) : "",
        ]
          .filter(Boolean)
          .join(" + ");
  return (
    <>
      <td>
        {s.qualified} / {s.runs}
      </td>
      <td>{Math.round((100 * s.firstPass) / s.runs)}%</td>
      <td>{ratings ? s.accepted + " / " + ratings : "—"}</td>
      <td>{s.qualified ? Math.round(s.seconds / s.qualified) + " 秒" : "—"}</td>
      <td>
        {s.reported} / {s.calls}
      </td>
      <td>{s.estimatedRmb > 0 ? "约 ¥" + s.estimatedRmb.toFixed(4) : "—"}</td>
      <td>{unit}</td>
    </>
  );
}

function Report({ data }: { data: WorkflowLibrary }) {
  if (!data.routes.length) return <Empty description="暂无已结束的调度记录" />;
  return (
    <>
      {data.comparisons?.map((c) => (
        <p key={c.employeeId}>
          <strong>
            {c.name} · v{c.from} → v{c.to}
          </strong>
          　{c.pairs} 条同题对照，一次通过 {c.before} → {c.after} 条，
          总调用变化 {c.callDelta > 0 ? "+" : ""}
          {c.callDelta} 次。
          {c.pairs < 3
            ? "样本较少"
            : c.before > c.after
              ? "建议复核新版技能"
              : "未观察到一次通过数下降"}
        </p>
      ))}
      <p>
        近 30 天最近 300
        条调度记录。上表按规划方式分组，下表仅比较直派员工的历史配置版本。任务难度可能不同，数据仅供参考。
      </p>
      {[data.routes, data.versions].map(
        (rows, i) =>
          rows.length > 0 && (
            <div className="workflow-report" key={i}>
              <table>
                <thead>
                  <tr>
                    <th>{i ? "员工版本" : "规划方式"}</th>
                    <th>合格 / 总单</th>
                    <th>一次通过</th>
                    <th>采纳 / 反馈</th>
                    <th>平均交付</th>
                    <th>回执 / 调用</th>
                    <th>估算合计</th>
                    <th>每单合格模型费</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r, index) => (
                    <tr key={index}>
                      <th>
                        {r.name}
                        {"version" in r ? " · v" + r.version : ""}
                      </th>
                      {metrics(r.stats)}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ),
      )}
      <small>
        总单含已完成和失败任务。合格指已完成且未停用复用，一次通过要求所有步骤只执行一次。平均用时含等待。合格单价用整组模型金额回执合计除以合格数，含返工及失败成本，币种分列。调用回执不全或无样本显示
        —，不含硬件、订阅固定费和独立工具费用。
      </small>
    </>
  );
}

type Editable = WorkflowDraft & Partial<Pick<SavedWorkflow, "ref">>;
export function EmployeeWorkflowLibrary({
  employees,
  mode,
  onClose,
  onCreated,
}: {
  employees: Employee[];
  mode: EmployeeReviewMode;
  onClose: () => void;
  onCreated: (task: EmployeeTask) => void;
}) {
  const user = useUser();
  const { message } = App.useApp();
  const library = useQuery({
    queryKey: ["employee-workflows", user.id],
    gcTime: 0,
    queryFn: async () =>
      (await api(root + "/workflows")).data as WorkflowLibrary,
  });
  const [draft, set] = useState<Editable>({ name: "", goal: "", mode });
  const [files, change] = useState<AgentOptions>({ attachments: [] });
  const uploads = useAgentAttachmentUpload(files, change);
  const [busy, working] = useState(false);
  const last = useRef<{ key: string; id: string } | null>(null);
  const disabled = busy || uploads.uploading;
  const [tab, select] = useState("preset");
  const employee = employees.find((e) => e.id === draft.employeeId);
  const goal = draft.goal.trim();
  const image = isRetouchPreset(goal) || goal === employeeInspectionGoal;
  const batch = goal.startsWith(employeeBatchPrefix);
  const items = goal
    .slice(employeeBatchPrefix.length)
    .split(/\r?\n/u)
    .map((x) => x.trim())
    .filter(Boolean)
    .slice(1);
  const limit = Math.min(6, employee?.maxSteps ?? 6);
  const min = isRetouchPreset(goal) ? 2 : 1;
  const issue =
    draft.employeeId && (!employee || !employee.accepting)
      ? "员工已归档或暂停接单，请重新选择"
      : image && employee?.kind !== "image"
        ? "请选择修图岗位"
        : image &&
            (files.attachments.length < min ||
              files.attachments.length > limit ||
              files.attachments.some((f) => !f.mime.startsWith("image/")))
          ? "请上传 " + min + " 至 " + limit + " 张原图"
          : batch &&
              (!employee ||
                !["writing", "research", "custom"].includes(employee.kind))
            ? "请选择写作、研究或自定义员工"
            : batch &&
                employee &&
                (files.attachments.length ||
                  items.length < 2 ||
                  items.length > employee.maxSteps ||
                  new Set(items).size !== items.length)
              ? "共同要求后每行填一个不同对象，支持 2 至 " +
                employee.maxSteps +
                " 项纯文字，不带附件"
              : employeeWritingTemplates.some((t) => goal === t.prefix)
                ? "请在提示语后填写本次资料"
                : goal.length < 2
                  ? "请选择流程或填写交付要求"
                  : "";
  const update = (patch: Partial<Editable>) =>
    set((old) => ({ ...old, ...patch }));
  function choose(value: Editable) {
    if (disabled) return;
    set(value);
    change({ attachments: [] });
  }
  async function perform(fn: () => Promise<void>) {
    working(true);
    try {
      await fn();
    } catch (e) {
      message.error((e as Error).message);
    } finally {
      working(false);
    }
  }
  function save(copy: boolean) {
    void perform(async () => {
      const { name, employeeId, mode, ref } = draft;
      const saved = await api(root + "/workflows", "POST", {
        name,
        goal,
        employeeId,
        mode,
        ref: copy ? undefined : ref,
      });
      update({ ref: saved.data });
      select("saved");
      await library.refetch();
      message.success("工作流已保存，附件仅供本次使用");
    });
  }
  function send() {
    void perform(async () => {
      const body = {
        goal,
        employeeId: draft.employeeId,
        employeeIds: [],
        attachmentIds: files.attachments.map((f) => f.id),
        reviewMode: draft.mode,
        carryHistory: false,
      };
      const key = JSON.stringify(body);
      if (last.current?.key !== key)
        last.current = { key, id: crypto.randomUUID() };
      const { id } = last.current;
      const response = await api(root + "/tasks", "POST", { ...body, id }, id);
      onCreated(response.data);
    });
  }
  const data = library.data;
  const choices =
    tab === "preset"
      ? presets.map((p) => ({
          label: p.name,
          value: {
            name: p.name,
            goal: p.goal,
            mode,
            employeeId:
              "kind" in p
                ? employees.find((e) => e.accepting && e.kind === p.kind)?.id
                : undefined,
          },
        }))
      : tab === "saved"
        ? data?.saved.map((value) => ({ label: value.name, value }))
        : data?.learned.map(({ runId, steps, accepted, ...value }) => ({
            label:
              (accepted ? "已采纳 · " : "") + steps + " 步 · " + value.name,
            value,
          }));
  return (
    <Modal
      open
      title="工作流库"
      width={880}
      footer={null}
      onCancel={onClose}
      closable={!disabled}
      keyboard={!disabled}
      maskClosable={!disabled}
    >
      <Tabs
        activeKey={tab}
        onChange={select}
        items={[
          { key: "preset", label: "预置产线" },
          { key: "saved", label: "我的工作流" },
          { key: "learned", label: "历史成功流程" },
          { key: "report", label: "交付效果" },
        ]}
      />
      {library.error && (
        <Alert
          type="warning"
          message="个人流程与统计读取失败"
          action={<Button onClick={() => void library.refetch()}>重试</Button>}
        />
      )}
      {tab === "report" ? (
        data && <Report data={data} />
      ) : (
        <div className="workflow-columns">
          <div className="workflow-list">
            <Button
              disabled={disabled}
              type="dashed"
              onClick={() => choose({ name: "", goal: "", mode })}
            >
              ＋ 自定义
            </Button>
            {choices?.map(({ label, value }, i) => (
              <Button
                key={i}
                title={label}
                type={draft.name === value.name ? "primary" : "default"}
                disabled={disabled}
                onClick={() => choose(value)}
              >
                {label}
              </Button>
            ))}
            {choices?.length === 0 && (
              <Empty
                image={Empty.PRESENTED_IMAGE_SIMPLE}
                description={
                  tab === "learned"
                    ? "暂无符合复用条件的文本计划"
                    : "尚未保存工作流"
                }
              />
            )}
          </div>
          <div className="workflow-edit">
            {tab === "learned" && (
              <small>
                仅列出近期一次通过且可复用的独立文本计划。配置或需求改变会重新规划。采纳和停用在任务详情操作。
              </small>
            )}
            <Input
              disabled={disabled}
              placeholder="工作流名称"
              aria-label="工作流名称"
              value={draft.name}
              maxLength={48}
              onChange={(e) => update({ name: e.target.value })}
            />
            <div className="workflow-row">
              <Select
                aria-label="执行员工"
                disabled={disabled}
                value={draft.employeeId || ""}
                onChange={(id) => update({ employeeId: id || undefined })}
                options={[
                  { value: "", label: "小序调度团队" },
                  ...employees.map((e) => ({
                    label: e.name,
                    value: e.id,
                    disabled: !e.accepting,
                  })),
                ]}
              />
              <Select
                aria-label="工作流验收方式"
                disabled={disabled}
                value={draft.mode}
                options={[...employeeReviewOptions]}
                onChange={(mode) => update({ mode })}
              />
            </div>
            <Input.TextArea
              aria-label="交付要求"
              autoSize={{ minRows: 5, maxRows: 10 }}
              maxLength={8000}
              value={draft.goal}
              disabled={disabled}
              placeholder="填写交付要求、商品资料与验收标准"
              onChange={(e) => update({ goal: e.target.value })}
              onPaste={uploads.paste}
            />
            <Space wrap>
              <Button
                disabled={disabled || !draft.name.trim() || goal.length < 2}
                onClick={() => save(false)}
              >
                {draft.ref ? "保存修改" : "保存为个人流程"}
              </Button>
              {draft.ref && (
                <>
                  <Button
                    disabled={disabled || !draft.name.trim() || goal.length < 2}
                    onClick={() => save(true)}
                  >
                    另存为
                  </Button>
                  <Popconfirm
                    title="移除此工作流？历史任务保留。"
                    onConfirm={() =>
                      perform(async () => {
                        await api(
                          root + "/workflows/remove",
                          "POST",
                          draft.ref,
                        );
                        set({ name: "", goal: "", mode });
                        change({ attachments: [] });
                        await library.refetch();
                      })
                    }
                  >
                    <Button disabled={disabled} danger>
                      移除
                    </Button>
                  </Popconfirm>
                </>
              )}
            </Space>
            <small>
              保存名称、要求、执行员工及验收方式。切换流程会清空当前编辑和附件。发单使用当前岗位配置，可能产生模型费用。
            </small>
            {issue && <Tag color="gold">{issue}</Tag>}
            <AgentComposer
              value={files}
              change={change}
              uploads={uploads}
              disabled={busy}
              actions={
                <Button
                  type="primary"
                  loading={busy}
                  disabled={disabled || Boolean(issue)}
                  onClick={send}
                >
                  确认发单
                </Button>
              }
            />
          </div>
        </div>
      )}
    </Modal>
  );
}
