import { useState } from "react";
import {
  Alert,
  App,
  Button,
  Empty,
  Flex,
  Select,
  Spin,
  Switch,
  Tag,
} from "antd";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  learningDomains,
  type WorkspaceLearningState,
} from "../../../packages/contracts/src/workspace-learning";
import { api } from "./api";
import { useUser } from "./shared";

const root = "/my-workspace/assistant/employees/evolution/learning";
const localTime = (value: string | null) =>
  value ? new Date(value).toLocaleString("zh-CN", { hour12: false }) : "—";

export function WorkspaceLearningPanel() {
  const user = useUser();
  const client = useQueryClient();
  const { message } = App.useApp();
  const [busy, setBusy] = useState("");
  const key = ["workspace-learning", user.id];
  const query = useQuery({
    queryKey: key,
    queryFn: async () => (await api(root)).data as WorkspaceLearningState,
    refetchInterval: (q) =>
      q.state.data?.pending ||
      q.state.data?.runs.some((r) => r.status === "RUNNING")
        ? 5000
        : 30000,
  });
  const state = query.data;
  async function mutate(path: string, data: unknown) {
    setBusy(path);
    try {
      const response = await api(root + path, "POST", data);
      client.setQueryData(key, response.data);
      message.success(path === "/run" ? "已安排下一轮公开学习" : "已保存");
    } catch (err) {
      message.error(err instanceof Error ? err.message : "操作失败");
    } finally {
      setBusy("");
    }
  }
  if (query.isLoading) return <Spin />;
  if (!state)
    return (
      <Alert
        type="error"
        showIcon
        message="无法读取持续学习状态"
        action={<Button onClick={() => void query.refetch()}>重试</Button>}
      />
    );
  const running = state.runs.some((r) => r.status === "RUNNING");
  const queued = state.pending || running;
  const coverage = Object.values(state.coverage).reduce(
    (total, count) => total + Number(count),
    0,
  );
  return (
    <div className="evolution-list">
      <div className="evolution-proposal-card">
        <Flex align="center" justify="space-between" wrap gap={12}>
          <div>
            <strong style={{ fontSize: 16 }}>自主学习与知识积累</strong>
            <div style={{ opacity: 0.75, marginTop: 4 }}>
              小序和 AI 员工共享经过来源核验的公开技能，按任务相关性调用。
            </div>
          </div>
          <Switch
            checked={state.enabled}
            loading={busy === "/config"}
            checkedChildren="持续学习"
            unCheckedChildren="已暂停"
            onChange={(enabled) =>
              void mutate("/config", {
                enabled,
                intervalHours: state.intervalHours,
              })
            }
          />
        </Flex>
        <Flex align="center" wrap gap={10} style={{ marginTop: 14 }}>
          <span>学习频率</span>
          <Select
            value={state.intervalHours}
            style={{ width: 120 }}
            disabled={Boolean(busy)}
            options={[6, 12, 24].map((h) => ({
              value: h,
              label: `每 ${h} 小时`,
            }))}
            onChange={(intervalHours) =>
              void mutate("/config", { enabled: state.enabled, intervalHours })
            }
          />
          <Button
            type="primary"
            disabled={queued || Boolean(busy)}
            loading={busy === "/run"}
            onClick={() => void mutate("/run", {})}
          >
            立即学习一轮
          </Button>
          <Tag
            color={
              queued ? "processing" : state.enabled ? "success" : "default"
            }
          >
            {running
              ? "学习中"
              : state.pending
                ? "已排队"
                : state.enabled
                  ? "定时运行"
                  : "已暂停"}
          </Tag>
          <span style={{ opacity: 0.75 }}>
            下轮 {learningDomains[state.nextDomain]} ·{" "}
            {localTime(state.nextRunAt)}
          </span>
        </Flex>
        <Alert
          style={{ marginTop: 12 }}
          type="info"
          showIcon
          message="每轮聚焦一个领域，从可信的公开网站检索、读取并核对两家独立来源。模型按 AI 模型管理配置与实际回执计量。订阅设备需在线，失败保留记录；已学成果可随时停用。"
        />
        <Flex align="center" wrap gap={6} style={{ marginTop: 14 }}>
          <strong>可用知识 {coverage} 条</strong>
          {Object.entries(learningDomains).map(([domain, label]) => (
            <Tag
              key={domain}
              color={
                state.coverage[domain as keyof typeof learningDomains]
                  ? "blue"
                  : "default"
              }
            >
              {label}{" "}
              {state.coverage[domain as keyof typeof learningDomains] || 0}
            </Tag>
          ))}
        </Flex>
      </div>
      {!state.runs.length && (
        <Empty description="开启持续学习或立即学习，首轮成果完成后将在这里显示" />
      )}
      {state.runs.map((run) => (
        <div className="evolution-proposal-card" key={run.id}>
          <Flex align="center" justify="space-between" wrap gap={8}>
            <Flex align="center" gap={6} wrap>
              <Tag color="geekblue">{learningDomains[run.domain]}</Tag>
              <Tag
                color={
                  run.status === "LEARNED"
                    ? run.active
                      ? "success"
                      : "default"
                    : run.status === "RUNNING"
                      ? "processing"
                      : "error"
                }
              >
                {run.status === "LEARNED"
                  ? run.active
                    ? "已归档 · 可召回"
                    : "已停用"
                  : run.status === "RUNNING"
                    ? "检索与研读中"
                    : "本轮失败"}
              </Tag>
              <span style={{ opacity: 0.7 }}>{localTime(run.startedAt)}</span>
              {run.model && <Tag>{run.model}</Tag>}
            </Flex>
            {run.status === "LEARNED" && (
              <Button
                size="small"
                loading={busy === `/cards/${run.id}/control`}
                disabled={Boolean(busy)}
                onClick={() =>
                  void mutate(`/cards/${run.id}/control`, {
                    active: !run.active,
                  })
                }
              >
                {run.active ? "停用" : "恢复使用"}
              </Button>
            )}
          </Flex>
          {run.error && (
            <Alert
              type="warning"
              showIcon
              message={run.error}
              style={{ marginTop: 8 }}
            />
          )}
          {run.card && (
            <>
              <h4 style={{ margin: "12px 0 8px" }}>{run.card.title}</h4>
              <p>{run.card.insight}</p>
              <p>
                <strong>实践方法　</strong>
                {run.card.practice}
              </p>
              <p>
                <strong>适用边界　</strong>
                {run.card.caveat}
              </p>
              <Flex wrap gap={4}>
                {run.card.keywords.map((kw, index) => (
                  <Tag key={index}>{kw}</Tag>
                ))}
              </Flex>
              <div style={{ marginTop: 12, opacity: 0.9 }}>
                <strong>原文核验记录</strong>
                {run.card.sources.map((source) => (
                  <div key={source.url} style={{ marginTop: 6 }}>
                    <a
                      href={source.url}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      {source.title}
                    </a>
                    <span style={{ opacity: 0.65 }}>
                      {" "}
                      · {localTime(source.readAt)}
                    </span>
                    <div style={{ fontSize: 12, opacity: 0.8 }}>
                      “{source.quote}”
                    </div>
                  </div>
                ))}
              </div>
            </>
          )}
        </div>
      ))}
    </div>
  );
}
