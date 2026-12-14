import { expect, test } from "vitest";
import { planWork } from "../../apps/web/src/assistant-work-mode.js";
import { prepareChild } from "../../apps/web/src/child-workspace.js";

const parent = {
  id: "local",
  name: "门店",
  online: true,
  crossWindowAuthorized: true,
  engineReady: true,
};
const child = { ...parent, id: "child", name: "AI子会话 · 门店" };
const base = {
  native: true,
  desktop: true,
  extension: false,
  autoChild: true,
  enabled: true,
  local: parent.id,
  preferred: parent.id,
  devices: [parent],
};

test("wake the local child only for isolated app work and explicit child instructions", () => {
  const target = {
    kind: "child",
    host: "local",
    name: child.name,
    instruction: "在我的电脑上打开记事本",
  };
  expect(planWork("在 AI 桌面打开记事本", "smart", base)).toEqual(target);
  expect(planWork("打开记事本", "independent", base)).toEqual(target);
  expect(planWork("打开记事本，不要影响我正常使用电脑", "smart", base)).toEqual(
    target,
  );
  expect(planWork("打开百度搜索服装，别打扰我", "smart", base)?.kind).toBe(
    "web",
  );
  expect(
    planWork("在桌面新建一个文本文档，不要影响我", "smart", base)?.kind,
  ).toBe("files");
  expect(planWork("帮我处理任务，别打扰我", "smart", base)?.kind).toBe(
    "blocked",
  );
  expect(planWork("打开记事本", "smart", base)?.kind).not.toBe("child");
  expect(planWork("在桌面新建一个文本文档", "independent", base)?.kind).toBe(
    "files",
  );
  expect(planWork("打开百度搜索服装", "independent", base)?.kind).toBe("web");
  expect(planWork("在AI虚拟机打开记事本", "smart", base)?.kind).toBe("blocked");
  expect(
    planWork("在AI桌面打开记事本", "smart", { ...base, enabled: false })?.kind,
  ).toBe("blocked");
  expect(
    planWork("在AI桌面打开记事本", "smart", { ...base, autoChild: false })
      ?.kind,
  ).toBe("blocked");
  expect(
    planWork("在AI桌面打开记事本", "smart", { ...base, local: undefined })
      ?.kind,
  ).toBe("blocked");
  expect(
    planWork("在AI桌面打开记事本", "smart", {
      ...base,
      devices: [parent, child],
      preferred: child.id,
    }),
  ).toMatchObject({ ...target, expected: child.id });
});

function fixture(initial: "new" | "paired" | "ready") {
  const calls: string[] = [];
  const state = {
    live: true,
    enabled: true,
    connected: initial !== "new",
    authorized: initial === "ready",
    id: child.id,
    owned: true,
    declined: false,
    changed: false,
    cancelAfter: "",
    badCode: false,
  };
  const record = (op: string) => {
    calls.push(op);
    if (state.cancelAfter === op) state.live = false;
  };
  const run = (expected?: string) =>
    prepareChild(
      parent.id,
      expected,
      () => state.live,
      () => {},
      {
        devices: async () => [
          { ...parent, crossWindowAuthorized: state.enabled },
          ...(state.connected && state.owned
            ? [{ ...child, crossWindowAuthorized: state.authorized }]
            : []),
        ],
        code: async () => {
          record("code");
          return state.badCode ? "bad" : "a".repeat(32);
        },
        step: async (op, value) => {
          record(op);
          if (op === "pair") {
            expect(value).toBe("a".repeat(32));
            state.connected = true;
          }
          if (op === "allow" || op === "check") expect(value).toBe(child.id);
          if (op === "allow") state.authorized = !state.declined;
          return {
            deviceId:
              op === "check" && state.changed
                ? "other"
                : state.connected
                  ? state.id
                  : "",
            authorized: state.authorized,
          };
        },
      },
    );
  return { run, calls, state };
}

test("first use pairs once, subsequent connections reuse verified consent", async () => {
  const f = fixture("new");
  await expect(f.run()).resolves.toEqual({ id: child.id, name: child.name });
  expect(f.calls).toEqual(["start", "code", "pair", "allow", "check"]);
  f.calls.length = 0;
  await f.run();
  expect(f.calls).toEqual(["start", "check"]);
});
test("resume after pairing but before authorization without issuing another code", async () => {
  const f = fixture("new");
  f.state.cancelAfter = "pair";
  await expect(f.run()).rejects.toThrow();
  expect(f.calls).toEqual(["start", "code", "pair"]);
  f.state.live = true;
  f.calls.length = 0;
  await f.run();
  expect(f.calls).toEqual(["start", "allow", "check"]);
});
test("never replace a selected child or authorize a device from a different account", async () => {
  const f = fixture("paired");
  f.state.owned = false;
  await expect(f.run()).rejects.toThrow();
  expect(f.calls).toEqual(["start"]);
  const g = fixture("new");
  await expect(g.run("previous")).rejects.toThrow();
  expect(g.calls).toEqual(["start"]);
});
test("reject revoked, declined or changed links and malformed codes", async () => {
  const f = fixture("paired");
  f.state.declined = true;
  await expect(f.run()).rejects.toThrow();
  expect(f.calls).toEqual(["start", "allow"]);
  const g = fixture("ready");
  g.state.changed = true;
  await expect(g.run()).rejects.toThrow();
  const h = fixture("new");
  h.state.enabled = false;
  await expect(h.run()).rejects.toThrow();
  expect(h.calls).toEqual([]);
  h.state.enabled = true;
  h.state.badCode = true;
  await expect(h.run()).rejects.toThrow();
  expect(h.calls).toEqual(["start", "code"]);
});
test.each(["start", "code", "allow", "check"])(
  "stop on pause after %s",
  async (op) => {
    const f = fixture("new");
    f.state.cancelAfter = op;
    await expect(f.run()).rejects.toThrow();
    expect(f.calls.at(-1)).toBe(op);
  },
);
