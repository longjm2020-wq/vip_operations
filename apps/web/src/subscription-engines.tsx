import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Button, Input, Modal, Popconfirm, Select, Switch, Tag } from "antd";
import {
  PlusOutlined,
  ReloadOutlined,
  StopOutlined,
  CloseOutlined,
  MessageOutlined,
} from "@ant-design/icons";
import { api } from "./api";
import { requestDesktopBridge } from "./desktop-client";
import { AssistantMarkdownText } from "./assistant-markdown";
import { PaperClipOutlined, SettingOutlined } from "@ant-design/icons";
import {
  accepts,
  excerpts,
  readMaterial,
  type Material,
} from "./subscription-material";
import { ScriptRun } from "./subscription-script";
import {
  QuotaDetails,
  QuotaRing,
  quotaEvent,
  useQuota,
  type LimitWindow,
} from "./subscription-quota";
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
  image?: string;
  context?: number;
  searched?: boolean;
  success: boolean;
  text: string;
  total: number | null;
  recorded: boolean;
  continuation?: string;
  reused?: boolean;
  cached?: number | null;
  input?: number | null;
  output?: number | null;
};
type Turn = {
  image?: string;
  sources?: string;
  format?: string;
  question: string;
  answer: string;
  ok: boolean;
  note: string;
};
const names = { codex: "Codex", antigravity: "Antigravity" };
const pending = (state: string) => state !== "就绪" && state !== "安装失败";

function call<T>(
  owner: string,
  action: string,
  fields: Record<string, string> = {},
  onProgress?: (phase: string, text: string) => void,
) {
  const bridge = window.chrome?.webview;
  if (!bridge || !window.xutiDesktop?.subscriptionEngines)
    throw Error("请更新小序桌面端至 1.16.0 或以上版本。");
  return requestDesktopBridge<T>(
    bridge,
    { owner, action: "engine-" + action, ...fields },
    {
      onProgress,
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
  ).finally(() => {
    if (action === "chat")
      window.dispatchEvent(
        new CustomEvent(quotaEvent, { detail: fields.profile }),
      );
  });
}

const readLimits = (owner: string, profile: string) =>
  call<{ limits: LimitWindow[] }>(owner, "quota", { profile });

type InferenceTask = {
  id: string;
  prompt: string;
  material: string;
  effort: string;
};
export function useSubscriptionPriority(owner: string) {
  const [selected, select] = useState<{
    owner: string;
    account: Account;
    backup?: Account;
    generation: number;
  }>();
  const [state, setState] = useState("正在连接");
  const key = "xuti.subscription.priority." + owner;
  const account = selected?.owner === owner ? selected.account : undefined;
  const backup = selected?.owner === owner ? selected.backup : undefined;
  const revision = useRef(0);
  function choose(next?: Account, second?: Account) {
    revision.current++;
    try {
      if (next)
        localStorage.setItem(key, [next.profile, second?.profile].join("|"));
      else localStorage.removeItem(key);
    } catch {
      /* session only */
    }
    setState("正在连接");
    select(
      next
        ? { owner, account: next, backup: second, generation: revision.current }
        : undefined,
    );
  }
  useEffect(() => {
    select(undefined);
    if (!owner || !window.xutiDesktop?.subscriptionOptions) return;
    let profile: string | null;
    try {
      profile = localStorage.getItem(key);
    } catch {
      return;
    }
    if (!profile) return;
    const current = ++revision.current;
    void call<Snapshot>(owner, "list")
      .then(({ accounts }) => {
        const [first, second] = profile.split("|");
        const find = (id: string) =>
          accounts.find(
            (a) => a.profile === id && a.status && a.status !== "已退出",
          );
        const found = find(first);
        if (current === revision.current && found)
          select({
            owner,
            account: found,
            backup: find(second),
            generation: current,
          });
      })
      .catch(() => {});
    return () => {
      revision.current++;
    };
  }, [owner, key]);

  useEffect(() => {
    if (!account || !owner) return;
    const client = crypto.randomUUID();
    let profile = account.profile;
    let closed = false,
      timer = 0,
      running = "",
      started = false;
    const post = async (op: string, extra: Record<string, string> = {}) =>
      (
        await api(
          "/my-workspace/assistant/subscriptions/inference",
          "POST",
          { op, client, owner, ...extra },
          undefined,
          { keepalive: op === "stop", readTimeoutMs: 8000 },
        )
      ).data;
    const cancel = () => {
      if (running) void call(owner, "stop", { profile }).catch(() => {});
      running = "";
    };
    const run = async (task: InferenceTask) => {
      running = task.id;
      setState("推理中");
      let answer = "",
        engine = account.engine;
      for (const next of [account, backup]) {
        if (!next || closed || running !== task.id) break;
        if (next === backup) setState("第二订阅推理中");
        profile = next.profile;
        engine = next.engine;
        try {
          const result = await call<Reply>(owner, "chat", {
            profile,
            previous: "",
            question: task.prompt,
            prompt: task.prompt,
            material: task.material,
            images: "",
            format: "text",
            effort: task.effort,
            search: "off",
          });
          if (
            result.success &&
            result.text.trim() &&
            result.text.length <= 90000
          ) {
            answer = result.text;
            break;
          }
        } catch {
          /* next opt-in engine, then the original provider */
        }
      }
      if (closed || running !== task.id) return;
      running = "";
      setState(answer ? "已连接" : "本轮转备用");
      await post("finish", { id: task.id, answer, engine }).catch(() =>
        setState("回传失败"),
      );
    };
    const tick = async () => {
      try {
        const data = started
          ? await post("poll")
          : await post("start", { engine: account.engine });
        if (closed) {
          void post("stop").catch(() => {});
          return;
        }
        if (!data.active) {
          cancel();
          setState("已在其他窗口切换");
          return;
        }
        started = true;
        if (running && data.current !== running) cancel();
        if (data.task) void run(data.task);
        else if (!running) setState((s) => (s === "本轮转备用" ? s : "已连接"));
      } catch {
        if (!closed) setState("连接中断 · 备用");
      }
      if (!closed) timer = window.setTimeout(tick, running ? 2500 : 1300);
    };
    void tick();
    return () => {
      closed = true;
      window.clearTimeout(timer);
      cancel();
      void post("stop").catch(() => {});
    };
  }, [selected?.generation, owner]);
  return {
    account,
    backup,
    choose,
    state,
    reset: (profile: string) => {
      if (account?.profile === profile) choose();
      else if (backup?.profile === profile) choose(account);
    },
    rename: (profile: string, label: string) => {
      if (!selected || !account) return;
      const update = (a: Account) =>
        a.profile === profile ? { ...a, label } : a;
      select({
        ...selected,
        account: update(account),
        backup: backup && update(backup),
      });
    },
  };
}

export function SubscriptionEngines({
  priority,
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
  priority?: {
    account?: Account;
    backup?: Account;
    choose: (a?: Account, second?: Account) => void;
    state: string;
  };
  onChoose?: (account: Account) => void;
  activeProfile?: string;
  onReset?: (profile: string) => void;
  onRename?: (profile: string, label: string) => void;
}) {
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [selected, select] = useState("");
  const [secondary, setSecondary] = useState("");
  useEffect(() => {
    setSecondary(
      priority?.account?.profile === selected
        ? (priority?.backup?.profile ?? "")
        : "",
    );
  }, [open, selected, priority?.backup?.profile, priority?.account?.profile]);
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
  const others = accounts.filter(
    (a) => a.engine !== account?.engine && a.status && a.status !== "已退出",
  );
  const ready =
    snapshot?.runtimes.find((r) => r.engine === account?.engine)?.state ===
    "就绪";
  const logged = account && !!account.status && account.status !== "已退出";
  const quotaSupported = !!window.xutiDesktop?.subscriptionQuota;
  const profiles = accounts
    .filter(
      (a) =>
        a.status &&
        a.status !== "已退出" &&
        snapshot?.runtimes.some(
          (r) => r.engine === a.engine && r.state === "就绪",
        ),
    )
    .map((a) => a.profile);
  const quota = useQuota(
    owner,
    open && quotaSupported,
    profiles,
    selected,
    readLimits,
  );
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
      zIndex={2100}
      width={quotaSupported ? 850 : 760}
      footer={null}
      className={"xuti-engines" + (quotaSupported ? " has-quota" : "")}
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
              aria-label="刷新"
              onClick={() => {
                setIssue("");
                quota.refresh();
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
              {quotaSupported && profiles.length > 0 && (
                <div className="xe-quota-hint">
                  圆环显示已知窗口的最低剩余比例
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
                  {quotaSupported && profiles.includes(a.profile) && (
                    <QuotaRing data={quota.all[a.profile]} />
                  )}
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
                          title="退出该账号并清空本页该账号的对话和草稿？"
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
                  {quotaSupported && logged && ready && (
                    <QuotaDetails data={quota.all[selected]} />
                  )}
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
                    <div className="xe-empty xe-priority">
                      {priority && window.xutiDesktop?.subscriptionOptions && (
                        <>
                          <b>小序 · 订阅优先</b>
                          <p>
                            保留小序历史、工具和派单。工作台在线时，本人自动文本任务的上下文、页面文字、业务资料与工具结果经本机发给所选订阅，回复回传小序。首选无回复时可尝试第二订阅。超时、繁忙、失败或不支持时使用原通道，可能计费。
                          </p>
                          {!!others.length && (
                            <Select
                              aria-label="第二订阅"
                              style={{ width: "100%", marginBottom: 12 }}
                              value={secondary}
                              onChange={setSecondary}
                              options={[
                                { value: "", label: "不使用第二订阅" },
                                ...others.map((a) => ({
                                  value: a.profile,
                                  label:
                                    "第二订阅 · " +
                                    names[a.engine] +
                                    " · " +
                                    a.label,
                                })),
                              ]}
                            />
                          )}

                          <Button
                            type="primary"
                            disabled={
                              !logged || !ready || !!task || account.busy
                            }
                            onClick={() =>
                              priority.choose(
                                account,
                                others.find((a) => a.profile === secondary),
                              )
                            }
                          >
                            {priority.account?.profile === selected
                              ? "继续使用订阅优先"
                              : "设为小序首选"}
                          </Button>
                          {priority.account && (
                            <Button
                              type="link"
                              onClick={() => priority.choose()}
                            >
                              关闭订阅优先
                            </Button>
                          )}
                          <div className="xe-note">
                            {priority.account
                              ? priority.account.label + " · " + priority.state
                              : "仅本机记住选择，自动选型时生效"}
                          </div>
                          <hr />
                        </>
                      )}
                      <b>
                        {logged
                          ? names[account.engine] + " · 独立直聊"
                          : "请先登录 " + names[account.engine]}
                      </b>
                      <p>
                        单独保留本页对话和草稿，不接入业务工具，不自动转付费
                        API。
                      </p>
                      <Button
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
          {!window.xutiDesktop?.subscriptionStreaming && (
            <div className="xe-note">
              升级至桌面端 1.17.0 可逐段查看回复并复用会话。
            </div>
          )}
          <div className="xe-note">
            {!quotaSupported && "升级至桌面端 1.18.0 可查看订阅余量。"}
            仅限本人使用 · 只使用明确选择的订阅账号 ·
            请在官方账号中核对订阅额度和超额付费设置。换机后需重新授权。
          </div>
        </>
      )}
    </Modal>
  );
}

// Subscribe only the active answer to token updates, keeping the rest of the
// workspace (including every completed message) out of the streaming hot path.
function createPreview() {
  const listeners = new Set<() => void>();
  let state = { text: "", label: "正在连接…", done: false };
  const start = performance.now();
  let first = 0;
  return {
    get: () => state,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    timing: () => (first ? " · 首段 " + (first / 1000).toFixed(1) + " 秒" : ""),
    accept: (phase: string, text: string) => {
      if (state.done) return;
      if (phase === "complete" || phase === "replace" || phase === "append") {
        if (!first && text) first = performance.now() - start;
        state = {
          text: phase === "append" ? state.text + text : text,
          label: phase === "complete" ? "正在同步用量…" : "正在回答…",
          done: phase === "complete",
        };
      } else {
        state = {
          ...state,
          label:
            phase === "starting"
              ? "正在启动…"
              : phase === "resumed"
                ? "已续接会话，正在回答…"
                : "正在回答…",
        };
      }
      for (const notify of listeners) notify();
    },
  };
}
type Preview = ReturnType<typeof createPreview>;
function LiveReply({ preview, engine }: { preview: Preview; engine: string }) {
  const { text, label, done } = useSyncExternalStore(
    preview.subscribe,
    preview.get,
  );
  return (
    <>
      <small role="status">
        {engine} · {label}
      </small>
      {text &&
        (done ? (
          <AssistantMarkdownText text={text} />
        ) : (
          <div className="xe-live">{text}</div>
        ))}
    </>
  );
}
type Choices = {
  effort: string;
  search: "off" | "live";
  format: "text" | "json" | "image";
};
const defaults: Choices = { effort: "", search: "off", format: "text" };
type Session = {
  choices: Choices;
  files: Material[];
  reading?: boolean;
  issue?: string;
  key: string;
  draft: string;
  pending?: string;
  turns: Turn[];
  preview?: Preview;
  continuation?: string;
};
function emptySession(): Session {
  return {
    key: crypto.randomUUID(),
    draft: "",
    turns: [],
    choices: defaults,
    files: [],
  };
}

export function useSubscriptionChat(owner: string) {
  const [account, setAccount] = useState<Account>();
  // Index zero is the active thread. No subscription text enters the ERP history store.
  const [sessions, setSessions] = useState<Record<string, Session[]>>({});
  const [blank] = useState(emptySession);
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
  const threads = sessions[id] ?? [];
  const session = threads[0] ?? blank;
  function update(profile: string, change: (s: Session) => Session) {
    setSessions((all) => {
      const [current, ...older] = all[profile] ?? [];
      return {
        ...all,
        [profile]: [change(current ?? emptySession()), ...older],
      };
    });
  }
  function reset(profile: string) {
    running.current.delete(profile);
    setSessions((all) => ({ ...all, [profile]: [] }));
    setAccount((a) => (a?.profile === profile ? undefined : a));
  }
  function rename(profile: string, label: string) {
    setAccount((a) => (a?.profile === profile ? { ...a, label } : a));
  }
  function choose(next: Account, draft: string) {
    setAccount(next);
    if (!sessions[next.profile]?.length) update(next.profile, (s) => s);
    // Only move plain, unsent text into an otherwise empty subscription draft.
    if (
      account ||
      !draft.trim() ||
      sessions[next.profile]?.[0]?.draft ||
      running.current.has(next.profile)
    )
      return false;
    update(next.profile, (session) => ({ ...session, draft }));
    return true;
  }
  function changeDraft(draft: string) {
    update(id, (s) => ({ ...s, draft }));
  }
  function configure(changes: Partial<Choices>) {
    update(id, (s) => ({ ...s, choices: { ...s.choices, ...changes } }));
  }
  const enhanced = !!window.xutiDesktop?.subscriptionOptions;
  function discard(index: number) {
    update(id, (s) => ({
      ...s,
      issue: "",
      files: s.files.filter((_, i) => index !== i),
    }));
  }
  const attach = async (files: File[]) => {
    if (
      !files.length ||
      !account ||
      !enhanced ||
      session.pending ||
      session.reading
    )
      return;
    const key = session.key;
    const apply = (changes: Partial<Session>) =>
      setSessions((all) => {
        const book = all[id];
        if (!book?.some((s) => s.key === key)) return all;
        return {
          ...all,
          [id]: book.map((s) => (s.key === key ? { ...s, ...changes } : s)),
        };
      });
    apply({ reading: true, issue: "" });
    try {
      if (files.length + session.files.length > 3)
        throw Error("每次最多 3 个附件");
      const selected = [...session.files];
      const signal = AbortSignal.timeout(120000);
      for (const file of files)
        selected.push(
          await readMaterial(file, account.engine === "codex", signal),
        );
      const pictures = selected.flatMap((f) => f.images);
      if (pictures.length > 3 || pictures.join("|").length > 4000000)
        throw Error("画面超过 3 张或过大，请减少图片或降低分辨率。");
      apply({ reading: false, files: selected });
    } catch (e) {
      apply({
        reading: false,
        issue: (e as Error).message.slice(0, 160) || "附件解析失败",
      });
    }
  };
  const paste = (event: React.ClipboardEvent) => {
    if (enhanced && event.clipboardData.files.length) {
      event.preventDefault();
      void attach(Array.from(event.clipboardData.files));
    }
  };
  const send = async (value: string) => {
    const question = value.trim();
    if (
      !account ||
      !question ||
      session.reading ||
      question.length > 12000 ||
      running.current.has(id)
    )
      return;
    const request = Symbol();
    running.current.set(id, request);
    const preview = createPreview();
    const streaming = !!window.xutiDesktop?.subscriptionStreaming;
    update(id, (s) => ({
      ...s,
      pending: question,
      draft: "",
      preview: streaming ? preview : undefined,
    }));
    let continuation: string | undefined;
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
      const result = await call<Reply>(
        owner,
        "chat",
        {
          profile: id,
          prompt,
          ...(enhanced && streaming
            ? {
                ...session.choices,
                images: session.files.flatMap((f) => f.images).join("|"),
                material: excerpts(session.files, question),
              }
            : {}),
          ...(streaming
            ? { previous: session.continuation ?? "", question }
            : {}),
        },
        preview.accept,
      );
      continuation = result.success ? result.continuation : undefined;
      const note =
        (result.total == null
          ? "用量未返回"
          : result.total.toLocaleString() + " Token") +
        (result.input != null && result.output != null
          ? " · 输入 " +
            result.input.toLocaleString() +
            " / 输出 " +
            result.output.toLocaleString()
          : "") +
        (result.cached != null
          ? " · 缓存 " + result.cached.toLocaleString()
          : "") +
        (result.context
          ? " · 上下文窗口 " + result.context.toLocaleString()
          : "") +
        (result.searched
          ? " · 已联网搜索"
          : session.choices.search === "live"
            ? " · 未收到搜索回执"
            : "") +
        (result.reused ? " · 会话已复用" : "") +
        preview.timing() +
        (!result.recorded ? " · 用量未同步" : "");
      turn = {
        question,
        answer: result.text,
        ok: result.success,
        note,
        image: result.success ? result.image : undefined,
        format: session.choices.format,
        sources: session.files.map((f) => f.name + " · " + f.kind).join("，"),
      };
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
      key: s.key,
      choices: s.choices,
      files: turn.ok ? [] : s.files,
      continuation,
      turns: [...s.turns, turn],
      draft: turn.ok ? "" : value,
    }));
  };
  const stop = () => call(owner, "stop", { profile: id });
  function release() {
    if (window.xutiDesktop?.subscriptionStreaming)
      void call(owner, "release", { profile: id }).catch(() => {});
  }
  function newChat() {
    if (running.current.has(id)) return;
    const next = emptySession();
    setSessions((all) => ({
      ...all,
      [id]: [next, ...(all[id] ?? []).filter(hasContent)],
    }));
    release();
  }
  function activate(key: string) {
    if (running.current.has(id)) return;
    setSessions((all) => {
      const items = all[id] ?? [];
      const saved = items.find((s) => s.key === key);
      if (!saved) return all;
      return {
        ...all,
        [id]: [saved, ...items.filter((s) => s !== saved && hasContent(s))],
      };
    });
  }
  function remove(key: string) {
    if (running.current.has(id)) return;
    const current = key === session.key;
    const next = emptySession();
    setSessions((all) => {
      const items = (all[id] ?? []).filter((s) => s.key !== key);
      return { ...all, [id]: current ? [next, ...items] : items };
    });
    if (current) release();
  }
  const clear = () => remove(session.key);
  return {
    account,
    select: setAccount,
    choose,
    reset,
    rename,
    changeDraft,
    configure,
    attach,
    discard,
    paste,
    enhanced,
    send,
    stop,
    clear,
    newChat,
    activate,
    remove,
    threads,
    session,
  };
}

type Chat = ReturnType<typeof useSubscriptionChat>;

function hasContent(s: Session) {
  return !!(
    s.turns.length ||
    s.pending ||
    s.draft.trim() ||
    s.files.length ||
    s.reading
  );
}
export function SubscriptionHistory({
  chat,
  query,
  focus,
}: {
  chat: Chat;
  query: string;
  focus: () => void;
}) {
  const { account, session } = chat;
  if (!account) return null;
  const search = query.trim().toLowerCase();
  const threads = chat.threads.filter(
    (s) =>
      hasContent(s) &&
      (!search ||
        s.draft.toLowerCase().includes(search) ||
        s.pending?.toLowerCase().includes(search) ||
        s.turns.some(
          (t) =>
            t.question.toLowerCase().includes(search) ||
            t.answer.toLowerCase().includes(search),
        )),
  );
  return (
    <div
      className="workspace-sublist-section xe-history"
      aria-label="订阅最近对话"
    >
      <div
        className="workspace-sublist-group-label"
        title={account.label + " · 仅保留在本页"}
      >
        <span>{names[account.engine]} · 最近对话</span>
      </div>
      {threads.map((s) => {
        const title = (
          s.turns[0]?.question ||
          s.pending ||
          s.draft.trim() ||
          s.files[0]?.name ||
          "读取附件中"
        )
          .trim()
          .replace(/\s+/g, " ")
          .slice(0, 64);
        const active = s.key === session.key;
        return (
          <div
            key={s.key}
            className={
              "workspace-sublist-row-wrap" + (active ? " is-active" : "")
            }
          >
            <button
              type="button"
              className="workspace-sublist-row"
              aria-label={title}
              aria-current={active ? "page" : undefined}
              title={title}
              disabled={!!session.pending && !active}
              onClick={() => {
                chat.activate(s.key);
                focus();
              }}
            >
              <span className="workspace-sublist-icon" data-tone="blue">
                <MessageOutlined />
              </span>
              <span className="workspace-sublist-row-text">{title}</span>
              {s.pending ? (
                <span className="workspace-sublist-row-meta">回答中</span>
              ) : (
                !!s.draft.trim() && (
                  <span className="workspace-sublist-row-meta">草稿</span>
                )
              )}
            </button>
            <Popconfirm
              title="删除这条订阅对话及草稿？"
              okText="删除"
              cancelText="取消"
              onConfirm={() => chat.remove(s.key)}
            >
              <button
                type="button"
                className="workspace-sublist-row-action"
                disabled={!!session.pending}
                aria-label={"删除订阅会话 " + title}
                title="删除订阅会话"
              >
                <CloseOutlined />
              </button>
            </Popconfirm>
          </div>
        );
      })}
      {!threads.length && (
        <div className="workspace-sublist-empty">
          {search ? "未找到匹配会话" : "发送消息后显示在这里"}
        </div>
      )}
    </div>
  );
}

export function SubscriptionMessages({ chat }: { chat: Chat }) {
  const {
    session: { turns, pending, preview },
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
            从下方开始对话。左侧「新聊天」沿用此账号，历史仅保留在本页，刷新后清空。
          </p>
        </div>
      )}
      {turns.map((t, i) => (
        <article key={i}>
          <div className="xe-question">{t.question}</div>
          <small>
            {engine} · {account.label}
            {t.sources && " · " + t.sources}
          </small>
          {t.ok ? (
            t.format === "json" ? (
              <pre className="xe-json">{t.answer}</pre>
            ) : (
              <AssistantMarkdownText text={t.answer} />
            )
          ) : (
            <div role="alert" className="xe-error">
              {t.answer}
            </div>
          )}
          {t.image && <GeneratedImage data={t.image} />}
          {t.ok && t.format === "text" && (
            <ScriptRun key={chat.session.key + ":" + i} answer={t.answer} />
          )}
          <small>{t.note}</small>
        </article>
      ))}
      {pending && (
        <article>
          <div className="xe-question">{pending}</div>
          {preview ? (
            <LiveReply preview={preview} engine={engine} />
          ) : (
            <span role="status">{engine} 正在回答…</span>
          )}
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
      {chat.enhanced && <Materials chat={chat} />}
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
      {chat.enhanced && (
        <Options key={account.profile + chat.session.key} chat={chat} />
      )}
      <Button size="small" type="text" onClick={leave}>
        {chat.enhanced ? "小序工作台" : "切回小序"}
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
        renderSend(
          name,
          !!chat.session.reading || !draft.trim() || draft.length > 12000,
        )
      )}
    </div>
  );
}

function GeneratedImage({ data }: { data: string }) {
  const src =
    "data:image/" +
    (data.startsWith("/9j/") ? "jpeg" : "png") +
    ";base64," +
    data;
  return (
    <a
      href={src}
      download={"XUTI." + (data.startsWith("/9j/") ? "jpg" : "png")}
    >
      <img
        src={src}
        alt="Codex 生成的图片，点击下载"
        className="xe-generated"
      />
      下载图片
    </a>
  );
}
function Materials({ chat }: { chat: Chat }) {
  const { files, reading, issue, pending } = chat.session;
  if (!files.length && !reading && !issue) return null;
  return (
    <div className="xe-materials">
      {files.map((file, i) => (
        <Tag
          key={i}
          closable={!reading && !pending}
          onClose={(e) => {
            e.preventDefault();
            chat.discard(i);
          }}
          title={file.name}
        >
          {file.name.slice(0, 25)} · {file.kind}
          {file.text.length > 46000 / files.filter((f) => f.text).length
            ? " · 按问题摘录"
            : ""}
        </Tag>
      ))}
      {reading && <span role="status">本机读取中…</span>}
      {issue && <span role="alert">{issue}</span>}
    </div>
  );
}
function Options({ chat }: { chat: Chat }) {
  const [open, setOpen] = useState(false);
  const picker = useRef<HTMLInputElement>(null);
  const codex = chat.account?.engine === "codex";
  const { pending, choices, reading } = chat.session;
  const label = [
    { low: "低", medium: "中", high: "高" }[choices.effort],
    choices.search === "live" ? "联网" : "",
    choices.format === "json"
      ? "JSON"
      : choices.format === "image"
        ? "生图"
        : "",
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <>
      <input
        hidden
        type="file"
        ref={picker}
        multiple
        aria-label="选择订阅附件"
        accept={accepts + (codex ? ",.mp4,.webm,.mov" : "")}
        onChange={(e) => {
          void chat.attach(Array.from(e.target.files ?? []));
          e.target.value = "";
        }}
      />
      <Button
        size="small"
        type="text"
        icon={<PaperClipOutlined />}
        aria-label="添加订阅附件"
        title={codex ? "添加图片、视频画面或文档" : "添加文档或识别图片文字"}
        disabled={!!pending || reading}
        onClick={() => picker.current?.click()}
      />
      <Button
        size="small"
        type="text"
        icon={<SettingOutlined />}
        aria-label="订阅能力设置"
        disabled={!!pending}
        onClick={() => setOpen(true)}
      >
        {label || "能力"}
      </Button>
      <Modal
        title={(codex ? "Codex" : "Antigravity") + " · 本会话能力"}
        open={open}
        onCancel={() => setOpen(false)}
        footer={
          <Button type="primary" onClick={() => setOpen(false)}>
            完成
          </Button>
        }
        width={540}
      >
        <div className="xe-choices">
          <label>
            思考强度
            <Select
              aria-label="思考强度"
              value={choices.effort}
              onChange={(effort) => chat.configure({ effort })}
              options={["", "low", "medium", "high"].map((value, i) => ({
                value,
                label: ["官方默认", "低", "中", "高"][i],
              }))}
            />
          </label>
          <label>
            输出格式
            <Select
              aria-label="输出格式"
              value={choices.format}
              onChange={(format) => chat.configure({ format })}
              options={[
                { value: "text", label: "文本" },
                { value: "json", label: "JSON · 答案与要点" },
                ...(codex
                  ? [{ value: "image", label: "图片 · 取决于订阅" }]
                  : []),
              ]}
            />
          </label>
          {codex && (
            <label>
              联网搜索与来源链接
              <Switch
                aria-label="联网搜索"
                checked={choices.search === "live"}
                onChange={(value) =>
                  chat.configure({ search: value ? "live" : "off" })
                }
              />
            </label>
          )}
          <p>
            更改立即应用于本会话的下一条消息，切换设置会重建上下文。模型由官方
            CLI 选择。思考档位、上下文和最大输出受账号与模型限制。
          </p>
          {codex && (
            <p>
              开启联网后，查询可能包含对话信息。实际搜索以回执为准。生图会使用官方订阅权益，只有收到可显示的图片才算成功。
            </p>
          )}
          <strong>本机附件处理</strong>
          <p>
            每次最多 3 个文件。支持 PDF 文字层、DOCX
            正文、TXT、Markdown、CSV、JSON、SRT 和 VTT。长文按问题检索片段。
            {codex
              ? "图片会压缩后发送，视频只取 3 帧，不含音轨。"
              : "图片只发送本机识别出的文字。"}{" "}
            发送后如需重新分析原件，请再次附上。
          </p>
          <strong>工具与用量</strong>
          <p>
            支持逐段回复、连续追问和用量回执。文本回复中的 JavaScript
            可手动在隔离环境运行。缓存由服务商管理。对话记录仅保留在本页。
          </p>
          <p>
            此接入未开放原生音频、视频生成、任意函数调用、电脑控制或跨会话记忆。独立的「AIGC创作」使用其自己的服务与计费。
          </p>
          <Button type="link" onClick={() => chat.configure(defaults)}>
            恢复默认
          </Button>
        </div>
      </Modal>
    </>
  );
}
