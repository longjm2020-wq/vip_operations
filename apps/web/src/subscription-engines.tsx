import { useEffect, useRef, useState } from "react";
import { Button, Input, Modal, Popconfirm, Select, Tag } from "antd";
import { PlusOutlined, ReloadOutlined, StopOutlined } from "@ant-design/icons";
import { requestDesktopBridge } from "./desktop-client";
import { AssistantMarkdownText } from "./assistant-markdown";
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
        (action !== "list" ||
          ("accounts" in value &&
            Array.isArray(value.accounts) &&
            "runtimes" in value &&
            Array.isArray(value.runtimes))),
    },
  );
}

export function SubscriptionEngines({
  owner,
  open,
  close,
  settings = false,
  onChoose,
  activeProfile,
  onReset,
  onRename,
}: {
  owner: string;
  open: boolean;
  close: () => void;
  settings?: boolean;
  onChoose?: (account: Account) => void;
  activeProfile?: string;
  onReset?: (profile: string) => void;
  onRename?: (profile: string, label: string) => void;
}) {
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [selected, select] = useState("");
  const [editing, edit] = useState("");
  const [label, setLabel] = useState("");
  const [engine, setEngine] = useState<Engine>("codex");
  const [issue, setIssue] = useState("");
  const [tasks, setTasks] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const revision = useRef(0);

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
    if (open && activeProfile) select(activeProfile);
  }, [open, activeProfile]);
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
      if (editing !== "new") onRename?.(editing, label.trim());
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
    setTasks((t) => ({
      ...t,
      [profile]: action === "login" ? "请在官方窗口完成登录" : "处理中",
    }));
    try {
      const result = await call<Reply>(owner, action, { profile });
      if (
        action === "remove" ||
        action === "login" ||
        (action === "logout" && result.success) ||
        (action === "check" && !result.success)
      )
        onReset?.(profile);
      if (result.success === false)
        setIssue((account?.label || "账号") + " · " + result.text);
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
      title="多引擎 · 订阅账号管理"
      width={760}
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
                    <div className="xe-empty">
                      <b>
                        {logged
                          ? "在工作台使用 " + names[account.engine]
                          : "请先登录 " + names[account.engine]}
                      </b>
                      <p>
                        选好账号后，在工作台底部输入文字。普通文字草稿可带入空白输入框，不会自动发送。各账号分别保留本次对话和草稿。
                      </p>
                      <Button
                        type="primary"
                        disabled={!logged || !ready || !!task}
                        onClick={() => onChoose?.(account)}
                      >
                        {activeProfile === selected
                          ? "返回当前对话"
                          : "使用此账号"}
                      </Button>
                    </div>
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

type Session = { draft: string; pending?: string; turns: Turn[] };
function emptySession(): Session {
  return { draft: "", turns: [] };
}

export function useSubscriptionChat(owner: string) {
  const [account, setAccount] = useState<Account>();
  const [sessions, setSessions] = useState<Record<string, Session>>({});
  const running = useRef(new Map<string, symbol>());
  useEffect(() => {
    const requests = running.current;
    setAccount(undefined);
    setSessions({});
    return () => {
      for (const profile of requests.keys())
        void call(owner, "stop", { profile }).catch(() => {});
      requests.clear();
    };
  }, [owner]);
  const id = account?.profile ?? "";
  const session = sessions[id] ?? emptySession();
  function update(profile: string, change: (s: Session) => Session) {
    setSessions((all) => ({
      ...all,
      [profile]: change(all[profile] ?? emptySession()),
    }));
  }
  function reset(profile: string) {
    running.current.delete(profile);
    update(profile, emptySession);
    setAccount((a) => (a?.profile === profile ? undefined : a));
  }
  function rename(profile: string, label: string) {
    setAccount((a) => (a?.profile === profile ? { ...a, label } : a));
  }
  function choose(next: Account, draft: string) {
    setAccount(next);
    // Only move plain, unsent text into an otherwise empty subscription draft.
    if (
      account ||
      !draft.trim() ||
      sessions[next.profile]?.draft ||
      running.current.has(next.profile)
    )
      return false;
    update(next.profile, (session) => ({ ...session, draft }));
    return true;
  }
  function changeDraft(draft: string) {
    update(id, (s) => ({ ...s, draft }));
  }
  const send = async (value: string) => {
    const question = value.trim();
    if (
      !account ||
      !question ||
      question.length > 12000 ||
      running.current.has(id)
    )
      return;
    const request = Symbol();
    running.current.set(id, request);
    update(id, (s) => ({ ...s, pending: question, draft: "" }));
    let prefix = "";
    for (const turn of session.turns
      .filter((t) => t.ok)
      .slice(-8)
      .reverse()) {
      const pair = "用户：" + turn.question + "\n助手：" + turn.answer + "\n";
      if (pair.length + prefix.length + question.length > 15900) break;
      prefix = pair + prefix;
    }
    const prompt = prefix
      ? "延续以下对话，回答最后的问题。\n" + prefix + "用户：" + question
      : question;
    let turn: Turn;
    try {
      const result = await call<Reply>(owner, "chat", { profile: id, prompt });
      const note =
        (result.total == null
          ? "用量未返回"
          : result.total.toLocaleString() + " Token") +
        (!result.recorded ? " · 用量未同步" : "");
      turn = { question, answer: result.text, ok: result.success, note };
    } catch (error) {
      turn = {
        question,
        answer: (error as Error).message,
        ok: false,
        note: "未切换账号或付费 API",
      };
    }
    if (running.current.get(id) !== request) return;
    running.current.delete(id);
    update(id, (s) => ({
      turns: [...s.turns, turn],
      draft: turn.ok ? "" : value,
    }));
  };
  const stop = () => call(owner, "stop", { profile: id });
  const clear = () => {
    if (!running.current.has(id)) update(id, emptySession);
  };
  return {
    account,
    select: setAccount,
    choose,
    reset,
    rename,
    changeDraft,
    send,
    stop,
    clear,
    session,
  };
}

type Chat = ReturnType<typeof useSubscriptionChat>;

export function SubscriptionMessages({ chat }: { chat: Chat }) {
  const {
    session: { turns, pending },
    account,
  } = chat;
  if (!account) return null;
  const engine = names[account.engine];
  return (
    <div className="xe-workspace" aria-label="订阅对话" aria-live="polite">
      {!turns.length && !pending && (
        <div className="xe-intro">
          <h2>{engine}</h2>
          <b>{account.label}</b>
          <p>
            在下方输入文字。只发送当前账号的消息和最近对话，刷新页面后清空。
          </p>
        </div>
      )}
      {turns.map((t, i) => (
        <article key={i}>
          <div className="xe-question">{t.question}</div>
          <small>
            {engine} · {account.label}
          </small>
          {t.ok ? (
            <AssistantMarkdownText text={t.answer} />
          ) : (
            <div role="alert" className="xe-error">
              {t.answer}
            </div>
          )}
          <small>{t.note}</small>
        </article>
      ))}
      {pending && (
        <article>
          <div className="xe-question">{pending}</div>
          <span role="status">{engine} 正在回答…</span>
        </article>
      )}
    </div>
  );
}

export function SubscriptionFooter({
  chat,
  manage,
  leave,
  renderSend,
  stop,
}: {
  chat: Chat;
  manage: () => void;
  leave: () => void;
  renderSend: (name: string, disabled: boolean) => React.ReactNode;
  stop: () => void;
}) {
  const {
    account,
    session: { pending, draft },
  } = chat;
  if (!account) return null;
  const name = names[account.engine] + " · " + account.label;
  return (
    <div className="xe-footer">
      <Button
        type="text"
        size="small"
        className="xe-switch"
        aria-label={"多引擎，当前账号 " + name}
        title={name + "，点击切换账号"}
        onClick={manage}
      >
        <span>{name}</span>⌄
      </Button>
      <Button size="small" type="text" onClick={leave}>
        切回小序
      </Button>
      {draft.length > 12000 && <span role="alert">最多 12000 字</span>}
      {pending ? (
        <Button
          shape="circle"
          icon={<StopOutlined />}
          aria-label="停止订阅对话"
          onClick={stop}
        />
      ) : (
        renderSend(name, !draft.trim() || draft.length > 12000)
      )}
    </div>
  );
}
