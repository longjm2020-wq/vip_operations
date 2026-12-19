import { useEffect, useRef, useState } from "react";
import { Button, Input, Modal, Popconfirm, Select, Tag } from "antd";
import {
  PlusOutlined,
  ReloadOutlined,
  StopOutlined,
} from "@ant-design/icons";
import { api } from "./api";
import { requestDesktopBridge } from "./desktop-client";
import {
  QuotaDetails,
  QuotaRing,
  quotaEvent,
  useQuota,
  type LimitWindow,
} from "./subscription-quota";
import {
  EFFORT_LABELS,
  availableEffortsForModel,
  formatSubscriptionPrefSummary,
  readAccountPref,
  removeAccountPref,
  resolveSubscriptionChatParams,
  sanitizeEffortForModel,
  subscriptionPrefsEvent,
  writeAccountPref,
  type SubscriptionAccountPref,
  type SubscriptionEffortChoice,
  type SubscriptionModelOption,
} from "./subscription-preferences";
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

const readModels = (owner: string, profile: string) =>
  call<{ models: SubscriptionModelOption[] }>(owner, "models", { profile });

// 按 owner:profile 在当前页面会话内缓存各账号实时拉取的模型目录，供大弹窗与底部快捷浮层共享复用。
export const subscriptionModelsEvent = "xuti-subscription-models-changed";
const modelsCache = new Map<string, SubscriptionModelOption[]>();
const modelsErrorMap = new Map<string, string>();
const modelsInFlight = new Map<string, Promise<void>>();
const modelCacheKey = (owner: string, profile: string) =>
  owner + ":" + profile;
const emitModelsChanged = (key: string) => {
  window.dispatchEvent(
    new CustomEvent(subscriptionModelsEvent, { detail: key }),
  );
};
function fetchAccountModels(owner: string, profile: string, force = false) {
  if (!owner || !profile || !window.xutiDesktop?.subscriptionModels) {
    return Promise.resolve();
  }
  const key = modelCacheKey(owner, profile);
  if (!force && modelsCache.has(key)) return Promise.resolve();
  const running = modelsInFlight.get(key);
  if (running) return running;
  modelsErrorMap.delete(key);
  const task = readModels(owner, profile)
    .then((result) => {
      const list = Array.isArray(result.models) ? result.models : [];
      modelsCache.set(key, list);
      modelsErrorMap.delete(key);
    })
    .catch((error: unknown) => {
      modelsErrorMap.set(
        key,
        (error as Error)?.message || "未能读取可用模型",
      );
    })
    .finally(() => {
      modelsInFlight.delete(key);
      emitModelsChanged(key);
    });
  modelsInFlight.set(key, task);
  emitModelsChanged(key);
  return task;
}
function clearAccountModels(owner: string, profile: string) {
  const key = modelCacheKey(owner, profile);
  modelsCache.delete(key);
  modelsErrorMap.delete(key);
  modelsInFlight.delete(key);
  emitModelsChanged(key);
}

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
  const [prefsTick, setPrefsTick] = useState(0);
  const [modelsTick, setModelsTick] = useState(0);
  const key = "xuti.subscription.priority." + owner;
  const account = selected?.owner === owner ? selected.account : undefined;
  const backup = selected?.owner === owner ? selected.backup : undefined;
  const modelsSupported = !!window.xutiDesktop?.subscriptionModels;
  const revision = useRef(0);
  useEffect(() => {
    const syncPrefs = (event: Event) => {
      const targetOwner = (event as CustomEvent<string>).detail;
      if (!targetOwner || targetOwner === owner) setPrefsTick((n) => n + 1);
    };
    const syncModels = () => setModelsTick((n) => n + 1);
    window.addEventListener(subscriptionPrefsEvent, syncPrefs);
    window.addEventListener(subscriptionModelsEvent, syncModels);
    return () => {
      window.removeEventListener(subscriptionPrefsEvent, syncPrefs);
      window.removeEventListener(subscriptionModelsEvent, syncModels);
    };
  }, [owner]);
  const activeKey =
    owner && account ? modelCacheKey(owner, account.profile) : "";
  const pref: SubscriptionAccountPref = account
    ? (readAccountPref(owner, account.profile) ?? { model: "", effort: "auto" })
    : { model: "", effort: "auto" };
  const models = activeKey ? modelsCache.get(activeKey) : undefined;
  const modelsLoading = activeKey ? modelsInFlight.has(activeKey) : false;
  const modelsError = activeKey ? (modelsErrorMap.get(activeKey) ?? "") : "";
  const summary = account ? formatSubscriptionPrefSummary(pref) : "";
  const ensureModels = (force = false) => {
    if (!modelsSupported || !owner || !account) return;
    void fetchAccountModels(owner, account.profile, force);
  };
  const updatePref = (next: SubscriptionAccountPref) => {
    if (!owner || !account) return;
    writeAccountPref(owner, account.profile, next);
  };
  useEffect(() => {
    if (!modelsSupported || !owner || !account) return;
    if (modelsCache.has(modelCacheKey(owner, account.profile))) return;
    void fetchAccountModels(owner, account.profile, false);
  }, [modelsSupported, owner, account?.profile]);
  void prefsTick;
  void modelsTick;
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
        engine = account.engine,
        usedModel = "";
      const modelsSupported = !!window.xutiDesktop?.subscriptionModels;
      for (const next of [account, backup]) {
        if (!next || closed || running !== task.id) break;
        if (next === backup) setState("第二订阅推理中");
        profile = next.profile;
        engine = next.engine;
        const resolved = resolveSubscriptionChatParams({
          engine,
          pref: readAccountPref(owner, profile),
          taskEffort: task.effort,
          supportsModels: modelsSupported,
          catalog: modelsCache.get(modelCacheKey(owner, profile)),
        });
        usedModel = modelsSupported ? resolved.model : "";
        const chatFields: Record<string, string> = {
          profile,
          previous: "",
          question: task.prompt,
          prompt: task.prompt,
          material: task.material,
          images: "",
          format: "text",
          effort: resolved.effort,
          search: "off",
        };
        // 仅在支持 subscriptionModels 的桌面端附加 model 字段，避免旧版白名单拒绝请求
        if (modelsSupported && resolved.model) {
          chatFields.model = resolved.model;
        }
        try {
          const result = await call<Reply>(owner, "chat", chatFields);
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
      const finishPayload: Record<string, string> = {
        id: task.id,
        answer,
        engine,
      };
      if (answer && modelsSupported && usedModel) {
        finishPayload.model = usedModel;
      }
      await post("finish", finishPayload).catch(() => setState("回传失败"));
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
    summary,
    pref,
    models,
    modelsLoading,
    modelsError,
    modelsSupported,
    ensureModels,
    updatePref,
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
    summary?: string;
  };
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
  const [modelTick, setModelTick] = useState(0);
  const [prefState, setPrefState] = useState<SubscriptionAccountPref>({
    model: "",
    effort: "auto",
  });
  const revision = useRef(0);

  const supported = !!window.xutiDesktop?.subscriptionEngines;
  const modelsSupported = !!window.xutiDesktop?.subscriptionModels;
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
  const selectedKey = owner && selected ? modelCacheKey(owner, selected) : "";
  const modelOptions = selectedKey ? modelsCache.get(selectedKey) : undefined;
  const loadingModels = selectedKey ? modelsInFlight.has(selectedKey) : false;
  const modelError = selectedKey ? (modelsErrorMap.get(selectedKey) ?? "") : "";
  void modelTick;

  useEffect(() => {
    const syncModels = () => setModelTick((n) => n + 1);
    const syncPrefs = (event: Event) => {
      const targetOwner = (event as CustomEvent<string>).detail;
      if (!targetOwner || targetOwner === owner) {
        setPrefState(
          readAccountPref(owner, selected) ?? { model: "", effort: "auto" },
        );
      }
    };
    window.addEventListener(subscriptionModelsEvent, syncModels);
    window.addEventListener(subscriptionPrefsEvent, syncPrefs);
    return () => {
      window.removeEventListener(subscriptionModelsEvent, syncModels);
      window.removeEventListener(subscriptionPrefsEvent, syncPrefs);
    };
  }, [owner, selected]);

  useEffect(() => {
    setPrefState(
      readAccountPref(owner, selected) ?? { model: "", effort: "auto" },
    );
  }, [owner, selected, open]);

  const loadAccountModels = async (profile: string, force = false) => {
    await fetchAccountModels(owner, profile, force);
  };

  useEffect(() => {
    if (!open || !modelsSupported || !selected || !logged || !ready) return;
    if (modelsCache.has(modelCacheKey(owner, selected))) return;
    void loadAccountModels(selected);
  }, [open, modelsSupported, owner, selected, logged, ready]);

  const persistPref = (next: SubscriptionAccountPref) => {
    setPrefState(next);
    writeAccountPref(owner, selected, next);
  };

  const allowedEfforts = account
    ? availableEffortsForModel(
        account.engine,
        prefState.model,
        modelOptions,
        modelsSupported,
      )
    : [];
  const defaultModelEntry = modelOptions?.find((m) => m.isDefault);
  const selectedModelEntry = prefState.model
    ? modelOptions?.find((m) => m.id === prefState.model)
    : undefined;
  const effortValue = sanitizeEffortForModel(prefState.effort, allowedEfforts);
  const effortSelectOptions = allowedEfforts.length
    ? [
        { value: "auto", label: EFFORT_LABELS.auto },
        { value: "", label: EFFORT_LABELS[""] },
        ...allowedEfforts.map((level) => ({
          value: level,
          label: EFFORT_LABELS[level],
        })),
      ]
    : [{ value: "", label: "模型内置" }];
  const modelSelectOptions = [
    {
      value: "",
      label: defaultModelEntry
        ? `官方默认（${defaultModelEntry.label}）`
        : "官方默认",
    },
    ...(modelOptions ?? []).map((item) => ({
      value: item.id,
      label: item.label,
    })),
    ...(prefState.model && !selectedModelEntry
      ? [
          {
            value: prefState.model,
            label: prefState.modelLabel || prefState.model,
          },
        ]
      : []),
  ];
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
      if (
        action === "remove" ||
        (action === "logout" && result.success)
      ) {
        clearAccountModels(owner, profile);
      }
      if (action === "remove") {
        removeAccountPref(owner, profile);
      }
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
                if (modelsSupported && selected && logged && ready) {
                  void loadAccountModels(selected, true);
                }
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
                          title="退出该账号？如当前正用于小序订阅优先将一并关闭。"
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
                  {account && (logged || prefState.model || prefState.effort !== "auto") && (
                    <div className="xe-config">
                      <div className="xe-heading">
                        <b>模型与推理配置</b>
                        <small>
                          {modelsSupported
                            ? loadingModels
                              ? "正在读取可用模型…"
                              : modelError
                                ? "模型列表读取失败"
                                : modelOptions?.length
                                  ? `已同步 ${modelOptions.length} 款模型 · 按账号本机保存`
                                  : "按账号本机保存"
                            : "需升级桌面端 1.18.2"}
                        </small>
                      </div>
                      <div className="xe-config-grid">
                        <label className="xe-config-field">
                          <span>模型型号</span>
                          <Select
                            aria-label="模型型号"
                            showSearch
                            optionFilterProp="label"
                            popupMatchSelectWidth={false}
                            disabled={!modelsSupported || (!logged && !prefState.model)}
                            loading={loadingModels}
                            value={prefState.model}
                            options={modelSelectOptions}
                            onChange={(nextModel: string) => {
                              const picked = modelOptions?.find(
                                (item) => item.id === nextModel,
                              );
                              const nextAllowed = availableEffortsForModel(
                                account.engine,
                                nextModel,
                                modelOptions,
                                modelsSupported,
                              );
                              persistPref({
                                model: nextModel,
                                modelLabel: picked?.label,
                                defaultEffort: picked?.defaultEffort,
                                variants: picked?.variants,
                                effort: sanitizeEffortForModel(
                                  prefState.effort,
                                  nextAllowed,
                                ),
                              });
                            }}
                          />
                        </label>
                        <label className="xe-config-field">
                          <span>推理强度</span>
                          <Select
                            aria-label="推理强度"
                            popupMatchSelectWidth={false}
                            disabled={!allowedEfforts.length}
                            value={effortValue}
                            options={effortSelectOptions}
                            onChange={(nextEffort: SubscriptionEffortChoice) => {
                              persistPref({
                                ...prefState,
                                effort: nextEffort,
                              });
                            }}
                          />
                        </label>
                      </div>
                      {modelsSupported && modelError && (
                        <div className="xe-config-status">
                          <small>{modelError}</small>
                          <Button
                            type="link"
                            size="small"
                            onClick={() => void loadAccountModels(selected, true)}
                          >
                            重试读取
                          </Button>
                        </div>
                      )}
                      {!modelsSupported && (
                        <small className="xe-config-hint">
                          升级至桌面端 1.18.2 可选择具体模型型号与扩展推理强度；当前仍可调整基础思考档位。
                        </small>
                      )}
                    </div>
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
                      {priority && window.xutiDesktop?.subscriptionOptions ? (
                        <>
                          <b>小序 · 订阅优先</b>
                          <p>
                            所有订阅账号与小序共用同一对话聊天界面，保留小序历史、工具和派单。工作台在线时，本人自动文本任务的上下文、页面文字、业务资料与工具结果经本机发给所选订阅，回复回传小序。首选无回复时可尝试第二订阅。超时、繁忙、失败或不支持时使用原通道，可能计费。
                          </p>
                          {!logged && (
                            <p>
                              请先点击上方「登录」完成{" "}
                              {names[account.engine]} 官方授权，登录后即可设为小序首选。
                            </p>
                          )}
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
                              ? priority.account.label +
                                (priority.summary
                                  ? " · " + priority.summary
                                  : "") +
                                " · " +
                                priority.state
                              : "仅本机记住选择，自动选型时生效"}
                          </div>
                        </>
                      ) : (
                        <>
                          <b>
                            {logged
                              ? "升级后启用小序订阅优先"
                              : "请先登录 " + names[account.engine]}
                          </b>
                          <p>
                            升级至桌面端 1.17.0 或更新版本即可将订阅账号设为小序首选，与小序共用同一对话界面。
                          </p>
                        </>
                      )}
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
          {!window.xutiDesktop?.subscriptionOptions && (
            <div className="xe-note">
              升级至桌面端 1.17.0 可在小序对话中启用订阅优先。
            </div>
          )}
          <div className="xe-note">
            {!quotaSupported && "升级至桌面端 1.18.0 可查看订阅余量。"}
            {!modelsSupported && "升级至桌面端 1.18.2 可选择具体模型与扩展推理强度。"}
            仅限本人使用 · 只使用明确选择的订阅账号 ·
            请在官方账号中核对订阅额度和超额付费设置。换机后需重新授权。
          </div>
        </>
      )}
    </Modal>
  );
}
