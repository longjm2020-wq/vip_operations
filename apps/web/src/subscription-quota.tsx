import { useEffect, useRef, useState } from "react";

export type LimitWindow = {
  group: string;
  window: string;
  remaining: number | null;
  reset: number | null;
};
type Readout = {
  limits: LimitWindow[];
  time?: number;
  pending?: boolean;
  failed?: boolean;
};
export const quotaEvent = "xuti-subscription-usage-changed";
type ReadLimits = (
  owner: string,
  profile: string,
) => Promise<{ limits: LimitWindow[] }>;

// Cache only while the current owner's account manager is open. One query per
// profile at a time; background tabs do not keep starting CLI processes.
export function useQuota(
  owner: string,
  enabled: boolean,
  profiles: string[],
  selected: string,
  read: ReadLimits,
) {
  const [all, setAll] = useState<Record<string, Readout>>({});
  const reload = useRef<() => void>(() => {});
  const active = useRef(selected);
  active.current = selected;
  const key = enabled ? profiles.join("|") : "";
  useEffect(() => {
    if (!owner || !key) {
      setAll({});
      return;
    }
    const ids = key.split("|");
    let disposed = false;
    const queue: string[] = [];
    const running = new Set<string>();
    const update = (id: string, change: Partial<Readout>) => {
      if (!disposed)
        setAll((prev) => ({
          ...prev,
          [id]: { ...(prev[id] ?? { limits: [] }), ...change },
        }));
    };
    const pump = async () => {
      while (
        !disposed &&
        !document.hidden &&
        queue.length &&
        running.size < 2
      ) {
        const id = queue.shift()!;
        running.add(id);
        update(id, { pending: true });
        try {
          const { limits } = await read(owner, id);
          if (!Array.isArray(limits)) throw Error();
          update(id, {
            limits,
            time: Date.now(),
            pending: false,
            failed: false,
          });
        } catch {
          update(id, { failed: true, pending: false });
        } finally {
          running.delete(id);
        }
      }
    };
    const refresh = (only?: string) => {
      if (document.hidden || disposed) return;
      for (const id of ids) {
        if ((!only || only === id) && !running.has(id) && !queue.includes(id))
          queue.push(id);
      }
      queue.sort(
        (a, b) => Number(b === active.current) - Number(a === active.current),
      );
      void pump();
      void pump();
    };
    const refreshAll = () => refresh();
    const afterChat = (event: Event) =>
      refresh((event as CustomEvent<string>).detail);
    reload.current = refreshAll;
    const timer = window.setInterval(refreshAll, 60000);
    window.addEventListener(quotaEvent, afterChat);
    document.addEventListener("visibilitychange", refreshAll);
    refreshAll();
    return () => {
      disposed = true;
      reload.current = () => {};
      window.clearInterval(timer);
      window.removeEventListener(quotaEvent, afterChat);
      document.removeEventListener("visibilitychange", refreshAll);
    };
  }, [owner, key, read]);
  return { all, refresh: () => reload.current() };
}

function percent(n: number) {
  if (n > 0 && n < 1) return "<1%";
  if (n > 99 && n < 100) return ">99%";
  return Math.round(n) + "%";
}
const color = (n: number) =>
  n <= 10 ? "#e45858" : n <= 25 ? "#da9326" : "#2aaa88";
const clock = (ms: number) =>
  new Date(ms).toLocaleTimeString("zh-CN", {
    hour12: false,
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
function resetTime(seconds: number | null) {
  if (!seconds) return "重置时间未知";
  const date = new Date(seconds * 1000);
  return (
    date.toLocaleString("zh-CN", {
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }) + " 重置"
  );
}

export function QuotaRing({ data }: { data?: Readout }) {
  const lowest = data?.limits
    .filter((row) => row.remaining != null)
    .sort((a, b) => a.remaining! - b.remaining!)[0];
  const n = lowest?.remaining;
  const title =
    lowest && n != null
      ? lowest.group +
        " · " +
        lowest.window +
        " 剩余 " +
        percent(n) +
        (data?.failed ? "（上次结果）" : "")
      : data?.pending
        ? "查询中"
        : "额度未知";
  return (
    <span
      className={"xe-ring" + (data?.failed ? " is-old" : "")}
      title={title}
      role="img"
      aria-label={title}
    >
      <svg viewBox="0 0 44 44" aria-hidden="true">
        <circle cx="22" cy="22" r="19" stroke="currentColor" opacity=".16" />
        {n != null && n > 0 && (
          <circle
            cx="22"
            cy="22"
            r="19"
            pathLength="100"
            stroke={color(n)}
            strokeDasharray={n + " 100"}
            transform="rotate(-90 22 22)"
          />
        )}
      </svg>
      <strong>{n != null ? percent(n) : data?.pending ? "…" : "—"}</strong>
    </span>
  );
}
export function QuotaDetails({ data }: { data?: Readout }) {
  const groups = new Map<string, LimitWindow[]>();
  for (const row of data?.limits ?? []) {
    if (!groups.has(row.group)) groups.set(row.group, []);
    groups.get(row.group)!.push(row);
  }
  return (
    <div className="xe-quota">
      <div className="xe-heading">
        <b>订阅剩余</b>
        <small>
          {data?.time ? clock(data.time) + " 更新 · " : ""}
          {data?.pending ? "查询中" : data?.failed ? "刷新失败" : "每分钟刷新"}
        </small>
      </div>
      {data?.failed && (
        <small role="status">
          {data.time ? "显示上次结果。" : ""}请稍后刷新或检测登录。
        </small>
      )}
      {!groups.size && !data?.failed && (
        <small>
          {!data || data.pending ? "正在读取官方额度…" : "官方暂未返回额度"}
        </small>
      )}
      {[...groups].map(([name, windows]) => (
        <div key={name} className="xe-quota-group">
          {(groups.size > 1 || name !== "Codex") && (
            <div className="xe-group-name">{name}</div>
          )}
          <div className="xe-window-grid">
            {windows.map(({ window, remaining, reset }, index) => (
              <div key={index}>
                <div className="xe-heading">
                  <span>{window}</span>
                  <b>{remaining == null ? "未知" : percent(remaining)}</b>
                </div>
                <div
                  className="xe-meter"
                  role={remaining == null ? undefined : "meter"}
                  aria-label={name + " " + window + " 剩余"}
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={remaining ?? undefined}
                >
                  {remaining != null && (
                    <div
                      style={{
                        width: remaining + "%",
                        background: color(remaining),
                      }}
                    />
                  )}
                </div>
                <small>{resetTime(reset)}</small>
              </div>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}
