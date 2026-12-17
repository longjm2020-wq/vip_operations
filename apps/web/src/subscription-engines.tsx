import { useEffect, useRef, useState } from "react";
import { Button, Input, Modal, Popconfirm, Select, Tag, Tooltip } from "antd";
import {
  PlusOutlined,
  ReloadOutlined,
  SendOutlined,
  StopOutlined,
} from "@ant-design/icons";
import { requestDesktopBridge } from "./desktop-client";
import "./subscription-engines.css";

type Engine = "codex" | "antigravity";
type Account = {
  profile: string;
  engine: Engine;
  label: string;
  status: string;
  busy: boolean;
};
type Snapshot = {
  accounts: Account[];
  runtimes: { engine: Engine; version: string; state: string }[];
};
type Reply = {
  success: boolean;
  text: string;
  total: number | null;
  recorded: boolean;
};
type Turn = { question: string; answer: string; ok: boolean; note: string };
const names = { codex: "Codex", antigravity: "Antigravity" };
const pending = (state: string) => state !== "就绪" && state !== "安装失败";

function call<T>(
  owner: string,
  action: string,
  fields: Record<string, string> = {},
) {
  const bridge = window.chrome?.webview;
  if (!bridge || !window.xutiDesktop?.subscriptionEngines)
    throw Error("请更新小序桌面端至 1.16.0 或以上版本。");
  return requestDesktopBridge<T>(
    bridge,
    { owner, action: "engine-" + action, ...fields },
    {
      timeout: ["chat", "login", "logout"].includes(action) ? 660000 : 90000,
      timeoutMessage: "等待桌面端超时，请刷新状态。",
      failureMessage: "操作未完成，请重试。",
      valid: (value) =>
        !!value &&
        typeof value === "object" &&
        (action !== "list" || ("accounts" in value && Array.isArray(value.accounts) && "runtimes" in value && Array.isArray(value.runtimes))),
    },
  );
}

export function SubscriptionEngines({
  owner,
  open,
  close,
  settings = false,
  draft = "",
}: {
  owner: string;
  open: boolean;
  close: () => void;
  settings?: boolean;
  draft?: string;
}) {
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [selected, select] = useState("");
  const [editing, edit] = useState("");
  const [label, setLabel] = useState("");
  const [engine, setEngine] = useState<Engine>("codex");
  const [issue, setIssue] = useState("");
  const [turns, setTurns] = useState<Record<string, Turn[]>>({});
  const [texts, setTexts] = useState<Record<string, string>>({});
  const [tasks, setTasks] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const revision = useRef(0);
  const end = useRef<HTMLDivElement>(null);
  const supported = !!window.xutiDesktop?.subscriptionEngines;
  const accounts = snapshot?.accounts ?? [];
  const account = accounts.find((a) => a.profile === selected);
  const ready =
    snapshot?.runtimes.find((r) => r.engine === account?.engine)?.state ===
    "就绪";
  const logged = account && !!account.status && account.status !== "已退出";
  const task = tasks[selected] || (account?.busy ? "处理中" : "");
  const loading =
    snapshot?.runtimes.some((r) => pending(r.state)) ||
    accounts.some((a) => a.busy);
  const history = turns[selected] ?? [];
  const value = texts[selected] ?? "";
  const refresh = async () => {
    const rev = ++revision.current;
    try {
      const next = await call<Snapshot>(owner, "list");
      if (rev !== revision.current) return;
      setSnapshot(next);
      select((id) =>
        next.accounts.some((a) => a.profile === id)
          ? id
          : (next.accounts[0]?.profile ?? ""),
      );
    } catch (e) {
      if (rev === revision.current) setIssue((e as Error).message);
    }
  };
  useEffect(() => {
    if (!open || !supported) return;
    void refresh();
    const interval = loading
      ? window.setInterval(() => void refresh(), 4000)
      : undefined;
    return () => {
      window.clearInterval(interval);
    };
  }, [open, owner, supported, loading]);
  useEffect(() => {
    if (open) end.current?.scrollIntoView({ block: "nearest" });
  }, [open, selected, turns, task]);
  const save = async () => {
    if (!label.trim() || saving) return;
    setIssue("");
    setSaving(true);
    try {
      const result =
        editing === "new"
          ? await call<{ profile: string }>(owner, "add", {
              engine,
              label: label.trim(),
            })
          : await call<{ profile?: string }>(owner, "rename", {
              profile: editing,
              label: label.trim(),
            });
      select(result.profile || editing);
      edit("");
      setLabel("");
      await refresh();
    } catch (e) {
      setIssue((e as Error).message);
    } finally {
      setSaving(false);
    }
  };
  const run = async (action: string) => {
    const profile = selected;
    if (!profile || (task && action !== "stop")) return;
    setIssue("");
    if (action === "stop") {
      try {
        await call(owner, "stop", { profile });
        await refresh();
      } catch (e) {
        setIssue((e as Error).message);
      }
      return;
    }
    const question = value.trim();
    const chat = action === "chat";
    const fields: Record<string, string> = { profile };
    if (chat) {
      if (!question) return;
      let prompt = question;
      for (const turn of history
        .filter((t) => t.ok)
        .slice(-8)
        .reverse()) {
        const prefix =
          "用户：" + turn.question + "\n助手：" + turn.answer + "\n";
        if (prefix.length + prompt.length > 15900) break;
        prompt = prefix + prompt;
      }
      fields.prompt =
        prompt === question
          ? question
          : "延续以下对话，回答最后的问题。\n" +
            prompt.slice(0, -question.length) +
            "用户：" +
            question;
    }
    setTasks((t) => ({
      ...t,
      [profile]: chat
        ? "正在回答"
        : action === "login"
          ? "请在官方窗口完成登录"
          : "处理中",
    }));
    try {
      const result = await call<Reply>(owner, action, fields);
      if (chat) {
        const note =
          (result.total == null
            ? "用量未返回"
            : result.total.toLocaleString() + " Token") +
          (!result.recorded ? " · 用量未同步" : "");
        setTurns((all) => ({
          ...all,
          [profile]: [
            ...(all[profile] || []),
            { question, answer: result.text, ok: result.success, note },
          ],
        }));
        if (result.success) setTexts((t) => ({ ...t, [profile]: "" }));
      } else {
        if (action === "logout" || action === "remove" || action === "login") {
          setTurns((all) => ({ ...all, [profile]: [] }));
          setTexts((t) => ({ ...t, [profile]: "" }));
        }
        if (result.success === false)
          setIssue((account?.label || "账号") + " · " + result.text);
      }
    } catch (e) {
      setIssue((e as Error).message);
    } finally {
      setTasks((t) => ({ ...t, [profile]: "" }));
      await refresh();
    }
  };
  return (
    <Modal
      open={open}
      onCancel={close}
      title="小序 XUTI 多引擎智能工作台"
      width={940}
      footer={null}
      className="xuti-engines"
    >
      {!supported ? (
        <div className="xe-empty">
          <b>需要 Windows 桌面端 1.16.0 或更新版本</b>
          <p>
            在桌面端首次打开时自动配置两款 CLI。换机后请分别登录你的订阅账号。
          </p>
        </div>
      ) : (
        <>
          <div className="xe-runtimes">
            {snapshot?.runtimes.map((r) => (
              <div key={r.engine}>
                <b>{names[r.engine]}</b> <small>v{r.version}</small>{" "}
                <Tag
                  color={
                    r.state === "就绪"
                      ? "green"
                      : pending(r.state)
                        ? "blue"
                        : "red"
                  }
                >
                  {r.state}
                </Tag>
              </div>
            ))}
            {snapshot?.runtimes.some((r) => r.state === "安装失败") && (
              <Button
                size="small"
                onClick={async () => {
                  try {
                    await call(owner, "retry");
                    await refresh();
                  } catch (e) {
                    setIssue((e as Error).message);
                  }
                }}
              >
                重试安装
              </Button>
            )}
            <Button
              size="small"
              type="text"
              icon={<ReloadOutlined />}
              onClick={() => {
                setIssue("");
                void refresh();
              }}
            >
              刷新
            </Button>
          </div>
          {issue && (
            <div role="alert" className="xe-error">
              {issue}
            </div>
          )}
          <div className="xe-layout">
            <aside>
              <div className="xe-heading">
                <b>订阅账号 · {accounts.length}</b>
                <Button
                  size="small"
                  icon={<PlusOutlined />}
                  onClick={() => {
                    edit("new");
                    setLabel("");
                  }}
                >
                  添加
                </Button>
              </div>
              {editing && (
                <div className="xe-add">
                  {editing === "new" && (
                    <Select
                      aria-label="引擎"
                      value={engine}
                      onChange={setEngine}
                      options={Object.entries(names).map(([value, label]) => ({
                        value,
                        label,
                      }))}
                    />
                  )}
                  <Input
                    aria-label="账号备注"
                    placeholder="备注，如工作账号"
                    value={label}
                    onChange={(e) => setLabel(e.target.value)}
                    maxLength={32}
                    onPressEnter={() => void save()}
                  />
                  <div>
                    <Button
                      size="small"
                      type="primary"
                      loading={saving}
                      disabled={!label.trim()}
                      onClick={() => void save()}
                    >
                      保存
                    </Button>{" "}
                    <Button size="small" onClick={() => edit("")}>
                      取消
                    </Button>
                  </div>
                </div>
              )}
              {accounts.map((a) => (
                <button
                  type="button"
                  className="xe-account"
                  aria-pressed={selected === a.profile}
                  key={a.profile}
                  onClick={() => {
                    select(a.profile);
                    setIssue("");
                    edit("");
                  }}
                >
                  <b>{a.label}</b>
                  <span>
                    {names[a.engine]} ·{" "}
                    {tasks[a.profile] ||
                      (a.busy ? "处理中" : a.status || "待登录")}
                  </span>
                </button>
              ))}
              {!accounts.length && !editing && (
                <p>
                  {snapshot
                    ? "添加账号后，逐个在官方窗口登录。"
                    : "正在读取本机环境…"}
                </p>
              )}
            </aside>
            <section>
              {!account ? (
                <div className="xe-empty">
                  <b>在一个面板管理个人订阅</b>
                  <p>
                    可添加多个 Codex 和 Antigravity
                    账号，分别保持登录。选择账号后，只有该账号会收到你的问题。
                  </p>
                  <Button
                    type="primary"
                    onClick={() => {
                      edit("new");
                      setLabel("");
                    }}
                  >
                    添加订阅账号
                  </Button>
                </div>
              ) : (
                <>
                  <div className="xe-heading">
                    <div>
                      <b>{account.label}</b> · {names[account.engine]}{" "}
                      <Tag>{account.status || "待登录"}</Tag>
                    </div>
                    <div>
                      <Button
                        type="link"
                        size="small"
                        disabled={!!task}
                        onClick={() => {
                          edit(selected);
                          setLabel(account.label);
                        }}
                      >
                        改名
                      </Button>
                      <Button
                        size="small"
                        disabled={!!task || !ready}
                        onClick={() => void run("check")}
                      >
                        检测登录
                      </Button>{" "}
                      {logged ? (
                        <Popconfirm
                          title="退出该账号并清空本次对话？"
                          onConfirm={() => run("logout")}
                        >
                          <Button size="small" disabled={!!task || !ready}>
                            退出
                          </Button>
                        </Popconfirm>
                      ) : (
                        <>
                          <Button
                            size="small"
                            type="primary"
                            disabled={!!task || !ready}
                            onClick={() => void run("login")}
                          >
                            登录
                          </Button>
                          <Popconfirm
                            title="移除这份本机账号配置和会话数据？"
                            onConfirm={() => run("remove")}
                          >
                            <Button
                              type="text"
                              size="small"
                              danger
                              disabled={!!task}
                            >
                              移除
                            </Button>
                          </Popconfirm>
                        </>
                      )}
                    </div>
                  </div>
                  {settings ? (
                    <div className="xe-empty">
                      <b>账号仅保存在本机</b>
                      <p>
                        登录检测不消耗对话额度。首次成功回答后会标记为「对话已验证」。
                      </p>
                      <Button href="/my-workspace?assistant=chat&engines=1">
                        进入工作台对话
                      </Button>
                    </div>
                  ) : (
                    <>
                      <div className="xe-chat">
                        {!history.length && (
                          <div className="xe-empty">
                            <b>
                              {logged
                                ? "用 " + account.label + " 开始独立对话"
                                : "请先登录 " + names[account.engine]}
                            </b>
                            <p>
                              仅发送此处的文字和当前账号最近的对话。切换账号不会带入其他账号的内容。刷新页面会清空面板记录。
                            </p>
                          </div>
                        )}
                        {history.map((t, i) => (
                          <div key={i}>
                            <div className="xe-question">{t.question}</div>
                            <div className={t.ok ? "xe-answer" : "xe-error"}>
                              {t.answer}
                            </div>
                            <small>{t.note}</small>
                          </div>
                        ))}
                        <div ref={end} />
                      </div>
                      <Input.TextArea
                        value={value}
                        aria-label="订阅对话"
                        maxLength={12000}
                        autoSize={{ minRows: 2, maxRows: 5 }}
                        placeholder="输入文字，Enter 发送，Shift + Enter 换行"
                        disabled={!!task}
                        onChange={(e) =>
                          setTexts((t) => ({
                            ...t,
                            [selected]: e.target.value,
                          }))
                        }
                        onKeyDown={(e) => {
                          if (
                            e.key === "Enter" &&
                            !e.shiftKey &&
                            !e.nativeEvent.isComposing
                          ) {
                            e.preventDefault();
                            if (logged && ready) void run("chat");
                          }
                        }}
                      />
                      <div className="xe-heading">
                        <div>
                          {!!draft.trim() && !value && (
                            <Button
                              type="link"
                              size="small"
                              disabled={!!task}
                              onClick={() =>
                                setTexts((t) => ({
                                  ...t,
                                  [selected]: draft.slice(0, 12000),
                                }))
                              }
                            >
                              带入工作台草稿
                            </Button>
                          )}
                          <Button
                            size="small"
                            disabled={!!task || !history.length}
                            onClick={() =>
                              setTurns((t) => ({ ...t, [selected]: [] }))
                            }
                          >
                            新对话
                          </Button>
                        </div>
                        {!task && (
                          <Tooltip
                            title={
                              ready ? "使用官方默认模型" : "请等待引擎就绪"
                            }
                          >
                            <Button
                              type="primary"
                              icon={<SendOutlined />}
                              disabled={!ready || !logged || !value.trim()}
                              onClick={() => void run("chat")}
                            >
                              发送给 {names[account.engine]}
                            </Button>
                          </Tooltip>
                        )}
                      </div>
                    </>
                  )}
                  {task && (
                    <div className="xe-heading" role="status">
                      {task}
                      <Button
                        icon={<StopOutlined />}
                        onClick={() => void run("stop")}
                      >
                        停止
                      </Button>
                    </div>
                  )}
                </>
              )}
            </section>
          </div>
          <div className="xe-note">
            仅限本人使用 · 不自动切换账号或付费 API ·
            请在官方账号中核对订阅额度和超额付费设置。换机后需重新授权。
          </div>
        </>
      )}
    </Modal>
  );
}
