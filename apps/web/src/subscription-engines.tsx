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
import {
  createCooldownTimestamp,
  availableAgentRoutes,
  effectiveRemainingPercent,
  isUsableSubscriptionReply,
  type AgentActivity,
  type EmployeeAgentStatus,
  type OccupiedRoute,
  planSubscriptionRoute,
  subscriptionCooldownKey,
  subscriptionQuotaGroupForModel,
  type SubscriptionRoutingMode,
  type SubscriptionTaskTier,
} from "./subscription-router";
import {
  SUBSCRIPTION_WAKE_EVENT,
  applyDesktopProgressToBuffer,
  emitSubscriptionLiveStream,
  emitSubscriptionOnline,
  extractSubscriptionStreamPreview,
} from "./subscription-stream";
import { registerLocalSubscriptionLiveRegistry } from "./subscription-local-live";
import "./subscription-engines.css";

type Engine = "codex" | "antigravity";
type Account = {
  profile: string;
  engine: Engine;
  label: string;
  status: string;
  busy: boolean;
  agentBusy?: boolean;
};
type Snapshot = {
  accounts: Account[];
  runtimes: { engine: Engine; version: string; state: string }[];
};
type Reply = {
  busy?: boolean;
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
  customTimeoutMs?: number,
) {
  const bridge = window.chrome?.webview;
  if (!bridge || !window.xutiDesktop?.subscriptionEngines)
    throw Error("请更新小序桌面端至 1.16.0 或以上版本。");
  return requestDesktopBridge<T>(
    bridge,
    { owner, action: "engine-" + action, ...fields },
    {
      onProgress,
      timeout:
        customTimeoutMs ??
        (["chat", "login", "logout"].includes(action) ? 660000 : 90000),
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

const readLimits = async (owner: string, profile: string) => {
  const result = await call<{ limits: LimitWindow[] }>(owner, "quota", {
    profile,
  });
  if (Array.isArray(result.limits)) {
    quotaCache.set(modelCacheKey(owner, profile), {
      limits: result.limits,
      time: Date.now(),
    });
  }
  return result;
};

const readModels = (owner: string, profile: string) =>
  call<{ models: SubscriptionModelOption[] }>(owner, "models", { profile });

// 按 owner:profile 在当前页面会话内缓存各账号实时拉取的模型目录、官方额度与失败冷却时间，供大弹窗、后台路由器与底部浮层共享。
export const subscriptionModelsEvent = "xuti-subscription-models-changed";
const SUBSCRIPTION_ACCOUNTS_CHANGED_EVENT =
  "xuti-subscription-accounts-changed";

type SubscriptionAccountsChangedDetail = {
  owner: string;
  snapshot: Snapshot;
};

/**
 * 创建优先由独立 Blob Web Worker 驱动的后台定时器：
 * Dedicated Worker 不受 Chromium 主线程后台 60s 强节流影响，
 * 若 CSP/环境禁用 Blob Worker 则自动回退到 window.setTimeout。
 */
function createBackgroundScheduler() {
  let disposed = false;
  let worker: Worker | undefined;
  let workerUrl = "";
  let fallbackTimer = 0;
  let seq = 0;
  let pendingId = 0;
  let pendingCb: (() => void) | undefined;

  const clear = () => {
    pendingCb = undefined;
    if (fallbackTimer) {
      window.clearTimeout(fallbackTimer);
      fallbackTimer = 0;
    }
    if (worker && pendingId) {
      worker.postMessage({ op: "clear", id: pendingId });
      pendingId = 0;
    }
  };

  try {
    if (typeof Worker !== "undefined" && typeof Blob !== "undefined") {
      const source =
        "const t=new Map();self.onmessage=e=>{const d=e.data||{};if(d.op==='clear'){const h=t.get(d.id);if(h){clearTimeout(h);t.delete(d.id);}return;}if(d.op==='set'){const h=setTimeout(()=>{t.delete(d.id);self.postMessage(d.id);},d.ms);t.set(d.id,h);}};";
      workerUrl = URL.createObjectURL(
        new Blob([source], { type: "application/javascript" }),
      );
      worker = new Worker(workerUrl);
      worker.onmessage = (event: MessageEvent<number>) => {
        if (disposed || event.data !== pendingId) return;
        const cb = pendingCb;
        pendingId = 0;
        pendingCb = undefined;
        cb?.();
      };
      worker.onerror = () => {
        if (worker) {
          worker.terminate();
          worker = undefined;
        }
        if (workerUrl) {
          URL.revokeObjectURL(workerUrl);
          workerUrl = "";
        }
        if (!disposed && pendingCb && !fallbackTimer) {
          const cb = pendingCb;
          pendingId = 0;
          fallbackTimer = window.setTimeout(() => {
            fallbackTimer = 0;
            const current = pendingCb;
            pendingCb = undefined;
            (current ?? cb)();
          }, 1300);
        }
      };
    }
  } catch {
    worker = undefined;
    if (workerUrl) {
      URL.revokeObjectURL(workerUrl);
      workerUrl = "";
    }
  }

  return {
    schedule(delayMs: number, cb: () => void) {
      if (disposed) return;
      clear();
      pendingCb = cb;
      if (worker) {
        const id = ++seq;
        pendingId = id;
        worker.postMessage({ op: "set", id, ms: delayMs });
      } else {
        fallbackTimer = window.setTimeout(() => {
          fallbackTimer = 0;
          const current = pendingCb;
          pendingCb = undefined;
          current?.();
        }, delayMs);
      }
    },
    clear,
    dispose() {
      disposed = true;
      clear();
      if (worker) {
        worker.terminate();
        worker = undefined;
      }
      if (workerUrl) {
        URL.revokeObjectURL(workerUrl);
        workerUrl = "";
      }
    },
  };
}
const modelsCache = new Map<string, SubscriptionModelOption[]>();
const modelsErrorMap = new Map<string, string>();
const modelsInFlight = new Map<string, Promise<void>>();
const quotaCache = new Map<string, { limits: LimitWindow[]; time: number }>();
const quotaInFlight = new Map<string, Promise<void>>();
const cooldownMap = new Map<string, number>();
const warmInitialPromiseMap = new Map<string, Promise<void>>();
const warmLastFullMap = new Map<string, number>();
const modelCacheKey = (owner: string, profile: string) =>
  owner + ":" + profile;
const emitModelsChanged = (key: string) => {
  window.dispatchEvent(
    new CustomEvent(subscriptionModelsEvent, { detail: key }),
  );
};
function fetchAccountQuota(owner: string, profile: string, force = false) {
  if (!owner || !profile || !window.xutiDesktop?.subscriptionQuota) {
    return Promise.resolve();
  }
  const key = modelCacheKey(owner, profile);
  const existing = quotaCache.get(key);
  if (!force && existing && Date.now() - existing.time < 45_000) {
    return Promise.resolve();
  }
  const running = quotaInFlight.get(key);
  if (running) return running;
  const task = readLimits(owner, profile)
    .then(() => undefined)
    .catch(() => undefined)
    .finally(() => {
      quotaInFlight.delete(key);
    });
  quotaInFlight.set(key, task);
  return task;
}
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
  quotaCache.delete(key);
  quotaInFlight.delete(key);
  emitModelsChanged(key);
}

type InferenceTask = {
  id: string;
  agent?: EmployeeAgentStatus;
  parallel?: boolean;
  delegated?: { allowedProfiles: string[] };
  prompt: string;
  material: string;
  effort: string;
  feature?: string;
  tier?: SubscriptionTaskTier;
  images?: string;
  search?: "off" | "live";
  expectJson?: boolean;
};
export type LastRoutedSummary = {
  accountLabel: string;
  engine: Engine;
  modelLabel: string;
  tier?: SubscriptionTaskTier;
};
export function useSubscriptionPriority(owner: string) {
  const [selected, select] = useState<{
    owner: string;
    mode: SubscriptionRoutingMode;
    account?: Account;
    generation: number;
  }>();
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [lastRouted, setLastRouted] = useState<LastRoutedSummary>();
  const [state, setState] = useState("正在连接");
  const [activity, setActivity] = useState<AgentActivity>();
  const [prefsTick, setPrefsTick] = useState(0);
  const [modelsTick, setModelsTick] = useState(0);
  const key = "xuti.subscription.priority." + owner;
  const activeSelection = selected?.owner === owner ? selected : undefined;
  const mode: SubscriptionRoutingMode = activeSelection?.mode ?? "off";
  const account = mode === "pinned" ? activeSelection?.account : undefined;
  const accounts = snapshot?.accounts ?? [];
  const readyEngines = new Set<Engine>(
    (snapshot?.runtimes ?? [])
      .filter((r) => r.state === "就绪")
      .map((r) => r.engine),
  );
  const readyAccounts = accounts.filter(
    (a) =>
      a.status &&
      a.status !== "已退出" &&
      readyEngines.has(a.engine),
  );
  const snapshotRef = useRef<Snapshot | undefined>(snapshot);
  snapshotRef.current = snapshot;
  const modeRef = useRef<SubscriptionRoutingMode>(mode);
  modeRef.current = mode;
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
  const summary =
    mode === "auto"
      ? `智能路由（${readyAccounts.length} 个账号）`
      : account
        ? formatSubscriptionPrefSummary(pref)
        : "";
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

  function enableAutoRouting() {
    revision.current++;
    try {
      localStorage.setItem(key, "auto");
    } catch {
      /* session only */
    }
    setState("正在连接");
    select({
      owner,
      mode: "auto",
      generation: revision.current,
    });
  }
  function disableSubscription() {
    revision.current++;
    try {
      localStorage.setItem(key, "off");
    } catch {
      /* session only */
    }
    setState("已关闭");
    select({
      owner,
      mode: "off",
      generation: revision.current,
    });
  }
  function choose(next?: Account) {
    if (!next) {
      disableSubscription();
      return;
    }
    revision.current++;
    try {
      localStorage.setItem(key, "pinned:" + next.profile);
    } catch {
      /* session only */
    }
    setState("正在连接");
    select({
      owner,
      mode: "pinned",
      account: next,
      generation: revision.current,
    });
  }

  // 初始化读取本机账号列表并确定默认路由模式（冷启动校验中自动重试，弹窗新登录后自动上线）
  useEffect(() => {
    select(undefined);
    setSnapshot(undefined);
    if (!owner || !window.xutiDesktop?.subscriptionOptions) return;
    const readStoredMode = () => {
      try {
        return localStorage.getItem(key);
      } catch {
        return null;
      }
    };
    const applySnapshot = (
      snap: Snapshot,
      generation: number,
      allowAutoStart: boolean,
    ) => {
      setSnapshot(snap);
      const readySet = new Set<Engine>(
        snap.runtimes.filter((r) => r.state === "就绪").map((r) => r.engine),
      );
      const loggedReady = snap.accounts.filter(
        (a) => a.status && a.status !== "已退出" && readySet.has(a.engine),
      );
      if (!loggedReady.length) return false;
      if (!allowAutoStart) return true;
      const stored = readStoredMode();
      if (stored === "off") return true;
      if (stored && stored.startsWith("pinned:")) {
        const pinnedProfile = stored.slice("pinned:".length).split("|")[0];
        const found = loggedReady.find((a) => a.profile === pinnedProfile);
        if (found) {
          select({
            owner,
            mode: "pinned",
            account: found,
            generation,
          });
          return true;
        }
      } else if (stored && stored !== "auto") {
        // 历史版本未带 pinned: 前缀的纯 profile 存储自动升级为智能自由路由，避免老用户被暗中锁死单号
        try {
          localStorage.setItem(key, "auto");
        } catch {
          /* session only */
        }
      }
      // 默认开启智能自由路由，跨本机全部已登录且就绪的 Codex / Antigravity 账号按难度与额度切换
      select({
        owner,
        mode: "auto",
        generation,
      });
      return true;
    };

    const onAccountsChanged = (event: Event) => {
      const detail = (event as CustomEvent<SubscriptionAccountsChangedDetail>)
        .detail;
      if (!detail || detail.owner !== owner) return;
      const shouldStart =
        modeRef.current === "off" && readStoredMode() !== "off";
      if (shouldStart) {
        const gen = ++revision.current;
        applySnapshot(detail.snapshot, gen, true);
      } else {
        setSnapshot(detail.snapshot);
      }
    };
    window.addEventListener(
      SUBSCRIPTION_ACCOUNTS_CHANGED_EVENT,
      onAccountsChanged,
    );

    let cancelled = false;
    let retryTimer = 0;
    let pendingRetries = 0;
    let errorRetries = 0;
    let hasActivated = false;
    const bootstrap = () => {
      if (cancelled || readStoredMode() === "off") return;
      const current = ++revision.current;
      void call<Snapshot>(owner, "list")
        .then((snap) => {
          if (cancelled || current !== revision.current) return;
          errorRetries = 0;
          if (!hasActivated) {
            hasActivated = applySnapshot(snap, current, true);
          } else {
            setSnapshot(snap);
          }
          if (
            snap.runtimes.some((r) => pending(r.state)) &&
            pendingRetries < 90
          ) {
            // 持续轮询直至全部订阅引擎（含较慢完成哈希校验的第二引擎）均完成就绪检测
            pendingRetries += 1;
            retryTimer = window.setTimeout(bootstrap, 2000);
          }
        })
        .catch(() => {
          if (cancelled || current !== revision.current) return;
          if (errorRetries < 3) {
            errorRetries += 1;
            retryTimer = window.setTimeout(bootstrap, errorRetries * 2000);
          }
        });
    };
    if (readStoredMode() !== "off") {
      bootstrap();
    }
    return () => {
      cancelled = true;
      revision.current++;
      if (retryTimer) window.clearTimeout(retryTimer);
      window.removeEventListener(
        SUBSCRIPTION_ACCOUNTS_CHANGED_EVENT,
        onAccountsChanged,
      );
    };
  }, [owner, key]);

  // 订阅激活期间刷新账号快照、模型目录与实时官方额度（后台缺少缓存或超过 3 分钟仍执行兜底刷新）
  useEffect(() => {
    if (!owner || (mode !== "auto" && mode !== "pinned")) return;
    let cancelled = false;
    const warmAccounts = async (forceBackground = false) => {
      if (cancelled) return;
      const runTask = (async () => {
        try {
          const snap = await call<Snapshot>(owner, "list");
          if (cancelled) return;
          setSnapshot(snap);
          const readySet = new Set<Engine>(
            snap.runtimes.filter((r) => r.state === "就绪").map((r) => r.engine),
          );
          const list = snap.accounts.filter(
            (a) => a.status && a.status !== "已退出" && readySet.has(a.engine),
          );
          const hasMissingQuota = list.some(
            (item) => !quotaCache.has(modelCacheKey(owner, item.profile)),
          );
          const lastFull = warmLastFullMap.get(owner) ?? 0;
          const staleInBackground = Date.now() - lastFull >= 180_000;
          if (
            document.hidden &&
            !forceBackground &&
            !hasMissingQuota &&
            !staleInBackground
          ) {
            return;
          }
          // 后台并发降为 1，前台并发 2，保证额度缓存及时且不争抢过多 CLI 进程
          const batchSize = document.hidden ? 1 : 2;
          for (let i = 0; i < list.length; i += batchSize) {
            if (cancelled) return;
            const batch = list.slice(i, i + batchSize);
            await Promise.all(
              batch.map(async (item) => {
                await fetchAccountQuota(owner, item.profile, false);
                if (modelsSupported) {
                  await fetchAccountModels(owner, item.profile, false);
                }
              }),
            );
          }
          warmLastFullMap.set(owner, Date.now());
        } catch {
          /* 保持上次快照 */
        }
      })();
      if (!warmInitialPromiseMap.has(owner)) {
        warmInitialPromiseMap.set(owner, runTask);
        void runTask.finally(() => {
          if (warmInitialPromiseMap.get(owner) === runTask) {
            warmInitialPromiseMap.delete(owner);
          }
        });
      }
      await runTask;
    };
    const handleVisibility = () => {
      if (!document.hidden && Date.now() - (warmLastFullMap.get(owner) ?? 0) >= 45_000) {
        void warmAccounts(false);
      }
    };
    void warmAccounts(true);
    const timer = window.setInterval(() => void warmAccounts(false), 60_000);
    document.addEventListener("visibilitychange", handleVisibility);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", handleVisibility);
    };
  }, [owner, mode, modelsSupported]);

  // 将当前就绪且未冷却的本机订阅路由快照单向同步给同进程 DesktopShell（供桌面副驾 L2B 零中转闭环直接调用）
  useEffect(() => {
    const bridge = window.chrome?.webview;
    if (!owner || !bridge || !window.xutiDesktop?.localDesktopVision) return;
    const readySet = new Set<Engine>(
      (snapshot?.runtimes ?? [])
        .filter((r) => r.state === "就绪")
        .map((r) => r.engine),
    );
    const nowMs = Date.now();
    const isRouteAvailable = (a: Account, model: string) => {
      if (!a.status || a.status === "已退出" || !readySet.has(a.engine)) {
        return false;
      }
      const group = subscriptionQuotaGroupForModel(a.engine, model);
      const until = cooldownMap.get(subscriptionCooldownKey(a.profile, group));
      if (until && until > nowMs) return false;
      const cachedQuota = quotaCache.get(modelCacheKey(owner, a.profile));
      const remaining = effectiveRemainingPercent(
        a.engine,
        model,
        cachedQuota?.limits,
      );
      return remaining !== 0;
    };
    const buildRoutes = () => {
      if (mode === "off") return [];
      const supportsModels = !!window.xutiDesktop?.subscriptionModels;
      if (mode === "pinned" && account) {
        const resolved = resolveSubscriptionChatParams({
          engine: account.engine,
          pref: readAccountPref(owner, account.profile),
          taskEffort: "low",
          supportsModels,
          catalog: modelsCache.get(modelCacheKey(owner, account.profile)),
        });
        if (!isRouteAvailable(account, resolved.model)) return [];
        return [
          {
            profile: account.profile,
            engine: account.engine,
            model: supportsModels ? resolved.model : "",
            effort: resolved.effort || "low",
          },
        ];
      }
      const scored = (snapshot?.accounts ?? [])
        .map((a) => {
          const resolved = resolveSubscriptionChatParams({
            engine: a.engine,
            pref: readAccountPref(owner, a.profile),
            taskEffort: "low",
            supportsModels,
            catalog: modelsCache.get(modelCacheKey(owner, a.profile)),
          });
          if (!isRouteAvailable(a, resolved.model)) return null;
          const cachedQuota = quotaCache.get(modelCacheKey(owner, a.profile));
          const remaining = effectiveRemainingPercent(
            a.engine,
            resolved.model,
            cachedQuota?.limits,
          );
          return {
            profile: a.profile,
            engine: a.engine,
            model: supportsModels ? resolved.model : "",
            effort: resolved.effort || "low",
            remaining: remaining ?? 50,
          };
        })
        .filter((item): item is NonNullable<typeof item> => item !== null)
        .sort((a, b) => {
          // 桌面视觉直连优先原生单轮多模态 + 热进程复用的 Codex，同引擎内按剩余额度降序
          if (a.engine !== b.engine) return a.engine === "codex" ? -1 : 1;
          return b.remaining - a.remaining;
        })
        .slice(0, 8)
        .map(({ profile, engine, model, effort }) => ({
          profile,
          engine,
          model,
          effort,
        }));
      return scored;
    };
    const routes = buildRoutes();
    try {
      bridge.postMessage({
        channel: "xuti-desktop",
        action: "engine-local-route",
        id: crypto.randomUUID(),
        owner,
        enabled: routes.length > 0 ? "true" : "false",
        routes: JSON.stringify(routes),
      });
    } catch {
      /* 单向内存同步失败不影响主聊天与订阅租约 */
    }
  }, [owner, mode, account?.profile, snapshot, prefsTick, modelsTick]);

  // 同步当前个人订阅路由上下文供实况副驾在本机进程内零中转直连看屏
  useEffect(() => {
    if (!owner) {
      registerLocalSubscriptionLiveRegistry(undefined);
      return;
    }
    registerLocalSubscriptionLiveRegistry({
      owner,
      initialized: Boolean(activeSelection),
      mode,
      pinnedProfile: account?.profile,
      getSnapshot: () => snapshotRef.current,
      getQuotasByProfile: () => {
        const map: Record<string, readonly LimitWindow[] | undefined> = {};
        for (const a of snapshotRef.current?.accounts ?? []) {
          const entry = quotaCache.get(modelCacheKey(owner, a.profile));
          if (entry) map[a.profile] = entry.limits;
        }
        return map;
      },
      getModelsByProfile: () => {
        const map: Record<
          string,
          SubscriptionModelOption[] | undefined
        > = {};
        for (const a of snapshotRef.current?.accounts ?? []) {
          const list = modelsCache.get(modelCacheKey(owner, a.profile));
          if (list) map[a.profile] = list;
        }
        return map;
      },
      getCooldownsByKey: () => {
        const map: Record<string, number | undefined> = {};
        for (const [k, v] of cooldownMap.entries()) map[k] = v;
        return map;
      },
      markCooldown: (k, until) => {
        cooldownMap.set(k, until);
      },
      refreshQuota: (profile) => {
        void fetchAccountQuota(owner, profile, true);
      },
    });
    return () => {
      registerLocalSubscriptionLiveRegistry(undefined);
    };
  }, [owner, mode, account?.profile]);

  // 注册本机在线租约并执行来自服务端的订阅推理任务
  useEffect(() => {
    if (!owner || (mode !== "auto" && mode !== "pinned")) return;
    if (mode === "pinned" && !account) return;
    const client = crypto.randomUUID();
    const parallel = !!window.xutiDesktop?.employeeAgents;
    const agentSlots = parallel ? (mode === "pinned" ? 2 : 4) : 1;
    const running = new Map<
      string,
      {
        task: InferenceTask;
        route?: OccupiedRoute;
        model?: string;
      }
    >();
    let waiting = 0;
    let lastActivity = "";
    const publish = () => {
      if (closed) return;
      const sessions = Array.from(running.values()).flatMap(
        ({ task, route, model }) =>
          task.agent ? [{ ...task.agent, engine: route?.engine, model }] : [],
      );
      const snapshot = { sessions, waiting, parallel };
      const key = JSON.stringify(snapshot);
      if (key !== lastActivity) {
        lastActivity = key;
        setActivity(snapshot);
      }
    };
    let closed = false,
      expiry = 0,
      started = false,
      consecutiveFailures = 0;
    const scheduler = createBackgroundScheduler();
    const post = async (op: string, extra: Record<string, unknown> = {}) =>
      (
        await api(
          "/my-workspace/assistant/subscriptions/inference",
          "POST",
          { op, client, owner, ...extra },
          undefined,
          { keepalive: op === "stop", readTimeoutMs: 8000 },
        )
      ).data;
    const cancel = (id: string) => {
      const route = running.get(id)?.route;
      running.delete(id);
      if (route) {
        void call(owner, "stop", {
          profile: route.profile,
          ...(parallel && route.agent ? { agentJob: id } : {}),
        }).catch(() => {});
      }
    };
    const cancelAll = () => {
      for (const id of running.keys()) cancel(id);
      setActivity(undefined);
      lastActivity = "";
    };
    const buildQuotasMap = () => {
      const map: Record<string, readonly LimitWindow[] | undefined> = {};
      const snap = snapshotRef.current;
      for (const a of snap?.accounts ?? []) {
        const entry = quotaCache.get(modelCacheKey(owner, a.profile));
        if (entry) map[a.profile] = entry.limits;
      }
      return map;
    };
    const buildModelsMap = () => {
      const map: Record<
        string,
        readonly SubscriptionModelOption[] | undefined
      > = {};
      const snap = snapshotRef.current;
      for (const a of snap?.accounts ?? []) {
        const list = modelsCache.get(modelCacheKey(owner, a.profile));
        if (list) map[a.profile] = list;
      }
      return map;
    };
    const buildCooldownsMap = () => {
      const map: Record<string, number | undefined> = {};
      for (const [k, v] of cooldownMap.entries()) map[k] = v;
      return map;
    };
    const primaryEngineForLease = (): Engine => {
      if (mode === "pinned" && account) return account.engine;
      const snap = snapshotRef.current;
      const readySet = new Set<Engine>(
        (snap?.runtimes ?? [])
          .filter((r) => r.state === "就绪")
          .map((r) => r.engine),
      );
      if (readySet.has("codex")) return "codex";
      return "antigravity";
    };
    const run = async (task: InferenceTask) => {
      const entry = running.get(task.id);
      if (!entry || entry.route || closed) return;
      setState("推理中");
      let answer = "",
        usedEngine: Engine = primaryEngineForLease(),
        usedModel = "",
        lastModelLabel = "";
      const supportsModels = !!window.xutiDesktop?.subscriptionModels;
      const antigravityVision = !!window.xutiDesktop?.antigravityVision;
      const antigravitySearch = !!window.xutiDesktop?.antigravitySearch;
      const delegatedProfiles = task.delegated?.allowedProfiles;
      const isDelegated = Boolean(delegatedProfiles && delegatedProfiles.length > 0);
      const streamToMainChat =
        !isDelegated && !task.agent && !task.parallel && task.feature === "assistant_chat";
      const isQueuedJob = Boolean(isDelegated || task.agent || task.parallel);
      const needsVision = Boolean(task.images && task.images.length > 0);
      const needsSearch = task.search === "live";
      const tier: SubscriptionTaskTier = task.tier || "standard";

      const snap = snapshotRef.current;
      const readySet = new Set<Engine>(
        (snap?.runtimes ?? [])
          .filter((r) => r.state === "就绪")
          .map((r) => r.engine),
      );

      // 若本机额度缓存为空且首轮预热正在进行，最多短等 2.5 秒以获取真实剩余额度
      const warmPromise = warmInitialPromiseMap.get(owner);
      if (Object.keys(buildQuotasMap()).length === 0 && warmPromise) {
        await Promise.race([
          warmPromise,
          new Promise<void>((resolve) => window.setTimeout(resolve, 2500)),
        ]);
        if (closed || !running.has(task.id)) return;
      }

      // 构造本轮执行候选列表
      type AttemptStep = {
        profile: string;
        engine: Engine;
        accountLabel: string;
        model: string;
        modelLabel: string;
        effort: string;
        stripImages?: boolean;
      };
      let plan: AttemptStep[] = [];
      const pinnedBlockedByVision = needsVision && !antigravityVision && account?.engine !== "codex";
      const pinnedBlockedBySearch = needsSearch && !antigravitySearch && account?.engine !== "codex";
      if (isDelegated && delegatedProfiles) {
        // 委派任务严格仅允许在服务端下发的授权白名单 profile 中路由，不受超管本人锁定账号影响。
        const allowedSet = new Set(delegatedProfiles);
        plan = planSubscriptionRoute({
          accounts: (snap?.accounts ?? [])
            .filter((a) => allowedSet.has(a.profile))
            .map((a) =>
              a.agentBusy || (isQueuedJob && parallel) ? { ...a, busy: false } : a,
            ),
          readyEngines: readySet,
          quotasByProfile: buildQuotasMap(),
          modelsByProfile: buildModelsMap(),
          cooldownsByKey: buildCooldownsMap(),
          tier,
          taskEffort: task.effort,
          needsVision,
          needsSearch,
          antigravityVision,
          antigravitySearch,
          preferCodexForVision: Boolean((task.agent || task.parallel) && needsVision),
          allowVisionTextFallback:
            needsVision && !needsSearch && task.feature !== "product_titles",
          supportsModels,
          limit: 12,
        });
      } else if (
        mode === "pinned" &&
        account &&
        !pinnedBlockedByVision &&
        !pinnedBlockedBySearch
      ) {
        const resolved = resolveSubscriptionChatParams({
          engine: account.engine,
          pref: readAccountPref(owner, account.profile),
          taskEffort: task.effort,
          supportsModels,
          catalog: modelsCache.get(modelCacheKey(owner, account.profile)),
        });
        plan = [
          {
            profile: account.profile,
            engine: account.engine,
            accountLabel: account.label,
            model: supportsModels ? resolved.model : "",
            modelLabel:
              resolved.model ||
              (account.engine === "codex" ? "Codex 默认" : "Antigravity 默认"),
            effort: resolved.effort,
          },
        ];
      } else {
        // 智能自由路由模式（v1.22.0 起 Codex 与 Antigravity 均支持识图与联网；旧版桌面端平滑降级）
        plan = planSubscriptionRoute({
          accounts: (snap?.accounts ?? []).map((a) =>
            a.agentBusy || (isQueuedJob && parallel) ? { ...a, busy: false } : a,
          ),
          readyEngines: readySet,
          quotasByProfile: buildQuotasMap(),
          modelsByProfile: buildModelsMap(),
          cooldownsByKey: buildCooldownsMap(),
          tier,
          taskEffort: task.effort,
          needsVision,
          needsSearch,
          antigravityVision,
          antigravitySearch,
          preferCodexForVision: Boolean((task.agent || task.parallel) && needsVision),
          allowVisionTextFallback:
            needsVision && !needsSearch && task.feature !== "product_titles",
          supportsModels,
          limit: isQueuedJob ? 64 : 12,
        });
      }

      if (task.agent) {
        const quotas = buildQuotasMap();
        plan = plan.filter((step) => {
          const group = subscriptionQuotaGroupForModel(step.engine, step.model);
          const until = cooldownMap.get(
            subscriptionCooldownKey(step.profile, group),
          );
          const remaining = effectiveRemainingPercent(
            step.engine,
            step.model,
            quotas[step.profile],
          );
          return (!until || until <= Date.now()) && remaining !== 0;
        });
      }
      const occupied = () =>
        Array.from(running.values()).flatMap((e) =>
          e !== entry && e.route ? [e.route] : [],
        );
      const candidates = availableAgentRoutes(
        plan,
        occupied(),
        parallel,
        isQueuedJob,
        task.agent?.preferredEngine,
      );
      if (!candidates.length && plan.length) return; // wait for an occupied slot
      const runStartedAt = Date.now();
      let attemptIndex = 0;
      for (const step of candidates.slice(0, task.agent ? 3 : 6)) {
        if (closed || !running.has(task.id)) return;
        if (
          attemptIndex > 0 &&
          Date.now() - runStartedAt > (isQueuedJob ? 220_000 : 58_000)
        )
          break;
        if (
          !availableAgentRoutes([step], occupied(), parallel, isQueuedJob)
            .length
        )
          continue;
        attemptIndex += 1;
        entry.route = {
          engine: step.engine,
          profile: step.profile,
          agent: isQueuedJob,
        };
        entry.model = step.modelLabel;
        publish();
        usedEngine = step.engine;
        usedModel = supportsModels ? step.model : "";
        let rawBuffer = "";
        if (streamToMainChat) {
          emitSubscriptionLiveStream({
            owner,
            taskId: task.id,
            phase: "thinking",
            text: "",
            engine: step.engine,
            modelLabel: step.modelLabel,
          });
        }
        const chatFields: Record<string, string> = {
          ...(isQueuedJob && parallel ? { agentJob: task.id } : {}),
          profile: step.profile,
          previous: "",
          question: task.prompt,
          prompt: task.prompt,
          material: task.material,
          images: step.stripImages ? "" : task.images || "",
          format: "text",
          effort: step.effort,
          search: task.search || "off",
        };
        // 仅在支持 subscriptionModels 的桌面端附加 model 字段，避免旧版白名单拒绝请求
        if (supportsModels && step.model) {
          chatFields.model = step.model;
        }
        let sawStreamText = false;
        try {
          const result = await call<Reply>(
            owner,
            "chat",
            chatFields,
            (phase, chunk) => {
              if (closed || !running.has(task.id)) return;
              if (
                phase !== "starting" &&
                phase !== "thinking" &&
                phase !== "resumed" &&
                typeof chunk === "string" &&
                chunk.trim().length > 0
              ) {
                sawStreamText = true;
              }
              if (!streamToMainChat) return;
              if (
                phase === "starting" ||
                phase === "thinking" ||
                phase === "resumed"
              ) {
                if (!rawBuffer) {
                  emitSubscriptionLiveStream({
                    owner,
                    taskId: task.id,
                    phase: "thinking",
                    text: "",
                    engine: step.engine,
                    modelLabel: step.modelLabel,
                  });
                }
                return;
              }
              rawBuffer = applyDesktopProgressToBuffer(
                rawBuffer,
                phase,
                chunk,
              );
              const preview = extractSubscriptionStreamPreview(rawBuffer);
              if (preview.isToolCall) {
                emitSubscriptionLiveStream({
                  owner,
                  taskId: task.id,
                  phase: "tool",
                  text: "",
                  engine: step.engine,
                  modelLabel: step.modelLabel,
                });
              } else if (preview.text) {
                emitSubscriptionLiveStream({
                  owner,
                  taskId: task.id,
                  phase: "streaming",
                  text: preview.text,
                  engine: step.engine,
                  modelLabel: step.modelLabel,
                });
              }
            },
            task.agent ? 180_000 : undefined,
          );
          if (closed || !running.has(task.id)) return;
          if (result.busy && isQueuedJob) {
            entry.route = undefined;
            entry.model = undefined;
            publish();
            return;
          }
          if (
            result.success &&
            isUsableSubscriptionReply(result.text, Boolean(task.expectJson))
          ) {
            answer = result.text;
            lastModelLabel = step.modelLabel;
            if (!isDelegated) {
              setLastRouted({
                accountLabel: step.accountLabel,
                engine: step.engine,
                modelLabel: step.modelLabel,
                tier,
              });
            }
            void fetchAccountQuota(owner, step.profile, true);
            break;
          }
          if (streamToMainChat) {
            emitSubscriptionLiveStream({
              owner,
              taskId: task.id,
              phase: "thinking",
              text: "",
              engine: step.engine,
              modelLabel: step.modelLabel,
            });
          }
          // 返回空、失败或不可用内容：记录模型组冷却并刷新额度，继续尝试下一个有额度账号
          const group = subscriptionQuotaGroupForModel(step.engine, step.model);
          cooldownMap.set(
            subscriptionCooldownKey(step.profile, group),
            createCooldownTimestamp(),
          );
          void fetchAccountQuota(owner, step.profile, true);
          // 仅当本账号已产生实质输出时保守停止自动切换；零输出（启动/审批/限流挂起）允许自动故障转移
          const hadSubstantialOutput =
            sawStreamText || rawBuffer.trim().length > 0;
          if (task.agent && hadSubstantialOutput) break;
        } catch {
          if (closed || !running.has(task.id)) return;
          if (streamToMainChat) {
            emitSubscriptionLiveStream({
              owner,
              taskId: task.id,
              phase: "thinking",
              text: "",
              engine: step.engine,
              modelLabel: step.modelLabel,
            });
          }
          const group = subscriptionQuotaGroupForModel(step.engine, step.model);
          cooldownMap.set(
            subscriptionCooldownKey(step.profile, group),
            createCooldownTimestamp(),
          );
          void fetchAccountQuota(owner, step.profile, true);
          const hadSubstantialOutput =
            sawStreamText || rawBuffer.trim().length > 0;
          if (task.agent && hadSubstantialOutput) break;
        }
      }

      if (closed || !running.delete(task.id)) return;
      publish();
      if (streamToMainChat) {
        if (answer) {
          const finalPreview = extractSubscriptionStreamPreview(answer);
          if (!finalPreview.isToolCall && finalPreview.text) {
            emitSubscriptionLiveStream({
              owner,
              taskId: task.id,
              phase: "done",
              text: finalPreview.text,
              engine: usedEngine,
              modelLabel: lastModelLabel,
            });
          } else {
            emitSubscriptionLiveStream({
              owner,
              taskId: task.id,
              phase: "tool",
              text: "",
              engine: usedEngine,
              modelLabel: lastModelLabel,
            });
          }
        } else {
          emitSubscriptionLiveStream({ owner, phase: "idle", text: "" });
        }
      }
      setState(running.size ? "推理中" : answer ? "已连接" : "本轮未返回");
      const finishPayload: Record<string, unknown> = {
        ...(isQueuedJob ? { agent: true } : {}),
        id: task.id,
        answer,
        engine: usedEngine,
      };
      if (answer && supportsModels && usedModel) {
        finishPayload.model = usedModel;
      }
      try {
        const receipt = await post("finish", finishPayload);
        if (!closed && receipt?.accepted === false) setState("本轮已过期");
      } catch {
        if (!closed) setState("回传失败");
      }
    };
    const buildReadyProfilesPayload = () => {
      const snap = snapshotRef.current;
      const readySet = new Set<Engine>(
        (snap?.runtimes ?? [])
          .filter((r) => r.state === "就绪")
          .map((r) => r.engine),
      );
      return (snap?.accounts ?? [])
        .filter((a) => a.status && a.status !== "已退出" && readySet.has(a.engine))
        .map((a) => a.profile);
    };
    const buildCapabilitiesPayload = () => ({
      antigravityVision: Boolean(window.xutiDesktop?.antigravityVision),
      antigravitySearch: Boolean(window.xutiDesktop?.antigravitySearch),
    });
    let polling = false;
    const tick = async () => {
      if (closed || polling) return;
      polling = true;
      try {
        const readyProfiles = buildReadyProfilesPayload();
        const capabilities = buildCapabilitiesPayload();
        const data = started
          ? await post("poll", { readyProfiles, capabilities })
          : await post("start", {
              engine: primaryEngineForLease(),
              agentSlots,
              readyProfiles,
              capabilities,
            });
        if (closed) {
          void post("stop").catch(() => {});
          return;
        }
        window.clearTimeout(expiry);
        consecutiveFailures = 0;
        if (!data.active) {
          if (data.reason === "replaced") {
            cancelAll();
            setState("已在其他窗口切换");
            return;
          }
          // 休眠/断网超过清理窗口导致旧租约被移除，降回 start 状态并自动重连
          started = false;
          cancelAll();
          setState("正在重新连接");
        } else {
          expiry = window.setTimeout(() => {
            cancelAll();
            setState("连接中断，自动重连中");
          }, 80_000);
          const newlyOnline = !started;
          started = true;
          if (newlyOnline) emitSubscriptionOnline(owner);
          for (const [id, entry] of running) {
            if (
              entry.task.delegated || entry.task.agent || entry.task.parallel
                ? data.agents && !data.agents.current.includes(id)
                : data.current !== id
            )
              cancel(id);
          }
          if (data.agents) waiting = data.agents.waiting;
          for (const task of [data.task, data.agents?.task]) {
            if (task && !running.has(task.id)) running.set(task.id, { task });
          }
          for (const { task, route } of running.values())
            if (!route) void run(task);
          publish();
          if (!running.size)
            setState((s) => (s === "本轮未返回" ? s : "已连接"));
        }
      } catch {
        if (!closed) {
          consecutiveFailures += 1;
          setState("连接中断，自动重连中");
        }
      } finally {
        polling = false;
      }
      if (!closed) {
        const nextDelay =
          consecutiveFailures > 0
            ? Math.min(
                10_000,
                1500 * Math.pow(2, Math.min(consecutiveFailures - 1, 3)),
              )
            : !started
              ? 1000
              : waiting && running.size < agentSlots
                ? 200
                : 1300;
        scheduler.schedule(nextDelay, () => void tick());
      }
    };
    const handleWake = (event: Event) => {
      const targetOwner = (event as CustomEvent<string | undefined>).detail;
      if (targetOwner && targetOwner !== owner) return;
      if (closed || !started || polling) return;
      scheduler.clear();
      void tick();
    };
    const handleResume = () => {
      if (document.hidden || closed || polling) return;
      consecutiveFailures = 0;
      scheduler.clear();
      void tick();
    };
    window.addEventListener(SUBSCRIPTION_WAKE_EVENT, handleWake);
    window.addEventListener("online", handleResume);
    document.addEventListener("visibilitychange", handleResume);
    void tick();
    return () => {
      closed = true;
      window.removeEventListener(SUBSCRIPTION_WAKE_EVENT, handleWake);
      window.removeEventListener("online", handleResume);
      document.removeEventListener("visibilitychange", handleResume);
      scheduler.dispose();
      window.clearTimeout(expiry);
      cancelAll();
      void post("stop").catch(() => {});
    };
  }, [activeSelection?.generation, mode, owner]);

  return {
    mode,
    activity,
    account,
    accounts: readyAccounts,
    readyCount: readyAccounts.length,
    lastRouted,
    choose,
    enableAutoRouting,
    disableSubscription,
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
      if (mode === "pinned" && account?.profile === profile) {
        enableAutoRouting();
      }
    },
    rename: (profile: string, label: string) => {
      setSnapshot((prev) =>
        prev
          ? {
              ...prev,
              accounts: prev.accounts.map((item) =>
                item.profile === profile ? { ...item, label } : item,
              ),
            }
          : prev,
      );
      if (!selected || !account || account.profile !== profile) return;
      select({
        ...selected,
        account: { ...account, label },
      });
    },
  };
}

type GrantRecord = {
  id: string;
  profileId: string;
  engine: Engine;
  accountLabel: string;
  granteeUserId: string;
  granteeUsername: string;
  granteeDisplayName: string;
  granteeStatus: string;
  note: string;
  online: boolean;
};
type GrantCandidate = {
  userId: string;
  username: string;
  displayName: string;
  roleNames: string[];
};

export function SubscriptionEngines({
  priority,
  owner,
  open,
  close,
  settings = false,
  isSuperAdmin = false,
  activeProfile,
  onReset,
  onRename,
}: {
  owner: string;
  open: boolean;
  close: () => void;
  settings?: boolean;
  isSuperAdmin?: boolean;
  priority?: {
    mode?: SubscriptionRoutingMode;
    readyCount?: number;
    account?: Account;
    choose: (a?: Account) => void;
    enableAutoRouting?: () => void;
    disableSubscription?: () => void;
    state: string;
    summary?: string;
    lastRouted?: LastRoutedSummary;
  };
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
  const [modelTick, setModelTick] = useState(0);
  const [prefState, setPrefState] = useState<SubscriptionAccountPref>({
    model: "",
    effort: "auto",
  });
  const [grants, setGrants] = useState<GrantRecord[]>([]);
  const [grantHostOnline, setGrantHostOnline] = useState(false);
  const [grantCandidates, setGrantCandidates] = useState<GrantCandidate[]>([]);
  const [grantDraftUsers, setGrantDraftUsers] = useState<string[]>([]);
  const [grantDraftNote, setGrantDraftNote] = useState("");
  const [grantLoading, setGrantLoading] = useState(false);
  const [grantSaving, setGrantSaving] = useState(false);
  const [grantNotice, setGrantNotice] = useState("");
  const revision = useRef(0);

  const supported = !!window.xutiDesktop?.subscriptionEngines;
  const modelsSupported = !!window.xutiDesktop?.subscriptionModels;
  const accounts = snapshot?.accounts ?? [];
  const account = accounts.find((a) => a.profile === selected);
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
      window.dispatchEvent(
        new CustomEvent<SubscriptionAccountsChangedDetail>(
          SUBSCRIPTION_ACCOUNTS_CHANGED_EVENT,
          { detail: { owner, snapshot: next } },
        ),
      );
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
  useEffect(() => {
    if (!open || !isSuperAdmin) return;
    let cancelled = false;
    const loadGrants = async () => {
      setGrantLoading(true);
      try {
        const [grantsRes, candidatesRes] = await Promise.all([
          api("/my-workspace/assistant/subscriptions/grants", "GET"),
          api("/my-workspace/assistant/subscriptions/grants/candidates", "GET"),
        ]);
        if (cancelled) return;
        const gData = grantsRes.data as {
          hostOnline?: boolean;
          grants?: GrantRecord[];
        };
        const cData = candidatesRes.data as { users?: GrantCandidate[] };
        setGrantHostOnline(Boolean(gData?.hostOnline));
        setGrants(Array.isArray(gData?.grants) ? gData.grants : []);
        setGrantCandidates(Array.isArray(cData?.users) ? cData.users : []);
      } catch {
        if (!cancelled) setGrantNotice("未能读取授权列表，请稍后刷新。");
      } finally {
        if (!cancelled) setGrantLoading(false);
      }
    };
    void loadGrants();
    return () => {
      cancelled = true;
    };
  }, [open, isSuperAdmin]);

  const selectedGrants = grants.filter((g) => g.profileId === selected);
  const grantCountByProfile = new Map<string, number>();
  for (const g of grants) {
    grantCountByProfile.set(
      g.profileId,
      (grantCountByProfile.get(g.profileId) ?? 0) + 1,
    );
  }
  useEffect(() => {
    const matched = grants.filter((g) => g.profileId === selected);
    setGrantDraftUsers(matched.map((g) => g.granteeUserId));
    setGrantDraftNote(matched[0]?.note ?? "");
    setGrantNotice("");
  }, [selected, grants]);

  const reloadGrants = async () => {
    if (!isSuperAdmin) return;
    const res = await api("/my-workspace/assistant/subscriptions/grants", "GET");
    const gData = res.data as {
      hostOnline?: boolean;
      grants?: GrantRecord[];
    };
    setGrantHostOnline(Boolean(gData?.hostOnline));
    setGrants(Array.isArray(gData?.grants) ? gData.grants : []);
  };
  const saveGrants = async () => {
    if (!isSuperAdmin || !account || grantSaving) return;
    setGrantSaving(true);
    setGrantNotice("");
    setIssue("");
    try {
      const res = await api("/my-workspace/assistant/subscriptions/grants", "POST", {
        profileId: account.profile,
        engine: account.engine,
        accountLabel: account.label,
        granteeUserIds: grantDraftUsers,
        note: grantDraftNote.trim(),
      });
      const gData = res.data as {
        hostOnline?: boolean;
        grants?: GrantRecord[];
      };
      if (Array.isArray(gData?.grants)) {
        setGrantHostOnline(Boolean(gData?.hostOnline));
        setGrants((prev) => [
          ...prev.filter((g) => g.profileId !== account.profile),
          ...gData.grants!,
        ]);
      } else {
        await reloadGrants();
      }
      setGrantNotice(
        grantDraftUsers.length
          ? `已保存授权（共 ${grantDraftUsers.length} 位用户）`
          : "已清空该账号的对外授权",
      );
    } catch (e) {
      setIssue((e as Error).message || "保存授权失败，请重试。");
    } finally {
      setGrantSaving(false);
    }
  };
  const revokeSingleGrant = async (grantId: string) => {
    if (!isSuperAdmin || grantSaving) return;
    setGrantSaving(true);
    setGrantNotice("");
    setIssue("");
    try {
      await api(
        `/my-workspace/assistant/subscriptions/grants/${grantId}/revoke`,
        "POST",
      );
      setGrants((prev) => prev.filter((g) => g.id !== grantId));
      setGrantNotice("已撤销该用户授权");
    } catch (e) {
      setIssue((e as Error).message || "撤销授权失败，请重试。");
    } finally {
      setGrantSaving(false);
    }
  };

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
      if (editing !== "new") {
        onRename?.(editing, label.trim());
        if (isSuperAdmin) {
          void api("/my-workspace/assistant/subscriptions/grants/profile-sync", "POST", {
            op: "rename",
            profileId: editing,
            accountLabel: label.trim(),
          })
            .then(() => reloadGrants())
            .catch(() => {});
        }
      }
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
        if (isSuperAdmin) {
          void api("/my-workspace/assistant/subscriptions/grants/profile-sync", "POST", {
            op: "revoke",
            profileId: profile,
          })
            .then(() => reloadGrants())
            .catch(() => {});
        }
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
                  <span className="xe-account-meta">
                    <span>
                      {names[a.engine]} ·{" "}
                      {tasks[a.profile] ||
                        (a.busy ? "处理中" : a.status || "待登录")}
                    </span>
                    {isSuperAdmin && (grantCountByProfile.get(a.profile) ?? 0) > 0 && (
                      <Tag color="blue" className="xe-grant-badge">
                        已授权 {grantCountByProfile.get(a.profile)} 人
                      </Tag>
                    )}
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
                  {isSuperAdmin && account && logged && (
                    <div className="xe-grants">
                      <div className="xe-heading">
                        <b>授权给用户使用（超级管理员）</b>
                        <Tag color={grantHostOnline ? "green" : "default"}>
                          {grantHostOnline ? "宿主在线可接单" : "宿主离线"}
                        </Tag>
                      </div>
                      <small>
                        凭据保留在本机，被授权用户无需登录即可使用此账号额度；需保持当前或常驻桌面端在线，调用量计入实际使用人。
                      </small>
                      {priority?.mode === "off" && (
                        <div className="xe-grants-warn">
                          当前本机订阅主通道已关闭，对外授权将暂停接单，请开启智能自由路由或锁定通道以保持在线。
                        </div>
                      )}
                      <div className="xe-grants-controls">
                        <Select
                          mode="multiple"
                          allowClear
                          showSearch
                          optionFilterProp="label"
                          aria-label="选择授权用户"
                          placeholder="选择要授权的用户"
                          loading={grantLoading}
                          value={grantDraftUsers}
                          onChange={(vals: string[]) => setGrantDraftUsers(vals)}
                          options={grantCandidates.map((u) => ({
                            value: u.userId,
                            label: `${u.displayName}（${u.username}）`,
                          }))}
                        />
                        <Input
                          aria-label="授权备注"
                          placeholder="备注（可选）"
                          maxLength={200}
                          value={grantDraftNote}
                          onChange={(e) => setGrantDraftNote(e.target.value)}
                        />
                        <Button
                          type="primary"
                          size="small"
                          loading={grantSaving}
                          onClick={() => void saveGrants()}
                        >
                          保存授权
                        </Button>
                      </div>
                      {selectedGrants.length > 0 && (
                        <div className="xe-grants-tags">
                          {selectedGrants.map((g) => (
                            <Tag
                              key={g.id}
                              color={g.online ? "blue" : "default"}
                              closable
                              onClose={(e) => {
                                e.preventDefault();
                                void revokeSingleGrant(g.id);
                              }}
                            >
                              {g.granteeDisplayName}（{g.granteeUsername}）
                            </Tag>
                          ))}
                        </div>
                      )}
                      {grantNotice && (
                        <small className="xe-config-hint">{grantNotice}</small>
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
                          <b>小序 · 个人订阅主通道</b>
                          <p>
                            默认跨本机所有已登录的 Codex 与 Antigravity 账号，按任务难易程度和实时剩余额度自由路由切换（桌面端 v1.22.0 起 Codex 与 Antigravity 均支持识图与联网检索）。AiHubMix 仅限超级管理员手动选择，不参与任何自动路由。
                          </p>
                          {!logged && (
                            <p>
                              请先点击上方「登录」完成{" "}
                              {names[account.engine]} 官方授权，登录后即可加入智能路由池或锁定单独使用。
                            </p>
                          )}

                          <div style={{ display: "flex", flexWrap: "wrap", gap: 8, justifyContent: "center" }}>
                            {priority.enableAutoRouting && (
                              <Button
                                type={priority.mode === "auto" ? "primary" : "default"}
                                onClick={() => priority.enableAutoRouting?.()}
                              >
                                {priority.mode === "auto"
                                  ? "智能自由路由（已开启）"
                                  : "开启智能自由路由（推荐）"}
                              </Button>
                            )}
                            <Button
                              type={priority.mode === "pinned" && priority.account?.profile === selected ? "primary" : "default"}
                              disabled={
                                !logged || !ready || !!task || account.busy
                              }
                              onClick={() => priority.choose(account)}
                            >
                              {priority.mode === "pinned" && priority.account?.profile === selected
                                ? "已锁定仅用此账号"
                                : "锁定仅用此账号"}
                            </Button>
                            {priority.mode !== "off" && (
                              <Button
                                type="link"
                                onClick={() =>
                                  priority.disableSubscription
                                    ? priority.disableSubscription()
                                    : priority.choose()
                                }
                              >
                                关闭订阅主通道
                              </Button>
                            )}
                          </div>
                          <div className="xe-note">
                            {priority.mode === "auto"
                              ? `智能自由路由已开启 · ${priority.readyCount ?? 0} 个就绪账号` +
                                (priority.lastRouted
                                  ? ` · 最近：${priority.lastRouted.accountLabel}（${priority.lastRouted.modelLabel}）`
                                  : "") +
                                " · " +
                                priority.state
                              : priority.account
                                ? priority.account.label +
                                  (priority.summary
                                    ? " · " + priority.summary
                                    : "") +
                                  " · " +
                                  priority.state
                                : "已关闭本机订阅主通道"}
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
