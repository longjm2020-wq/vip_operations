import { test, expect } from "vitest";
import { aiFeatures } from "../../packages/contracts/src/ai-management.js";
import { chatOnly, planWork } from "../../apps/web/src/assistant-work-mode.js";
import { browserRun } from "../../apps/web/src/independent-work.js";
import { assistantSendSchema } from "../../packages/contracts/src/personal-assistant.js";

test("desktop confirmation is device-specific, denied or absent for older clients", () => {
  const request = {
    message: "打开记事本",
    version: 0,
    requestId: "11111111-1111-4111-8111-111111111111",
    includePersonalContext: false,
    autoExecution: true,
  };
  for (const confirmedDesktopId of [
    undefined,
    false,
    "22222222-2222-4222-8222-222222222222",
  ]) {
    expect(
      assistantSendSchema.safeParse({ ...request, confirmedDesktopId }).success,
    ).toBe(true);
  }
  for (const confirmedDesktopId of [true, "any", ""]) {
    expect(
      assistantSendSchema.safeParse({ ...request, confirmedDesktopId }).success,
    ).toBe(false);
  }
});

test("work modes keep the existing managed chat and desktop routes", () => {
  const chat = aiFeatures.find((f) => f.id === "assistant_chat");
  const desktop = aiFeatures.find((f) => f.id === "assistant_desktop");
  expect(chat?.href).toBe("/my-workspace?assistant=chat");
  expect(chat?.boundary).toContain("embedded-step");
  expect(desktop?.href).toBe("/my-workspace?assistant=desktop");
  expect(desktop?.boundary).toContain("协助操作");
});

const local = {
  id: "here",
  name: "办公室",
  online: true,
  crossWindowAuthorized: true,
};
const worker = { ...local, id: "remote", name: "AI子会话 · 测试机" };
const guest = { ...local, id: "guest", name: "AI虚拟机 · 来宾" };
const base = {
  native: true,
  desktop: true,
  extension: false,
  enabled: true,
  devices: [local, worker],
  preferred: "here",
  local: "here",
};

test("smart handles ordinary chat, background and explicitly named worker commands", () => {
  expect(planWork("总结本月经营情况", "smart", base)).toBeUndefined();
  expect(planWork("帮我打开百度搜索夏装", "smart", base)?.kind).toBe("web");
  expect(planWork("在AI桌面打开记事本", "smart", base)).toMatchObject({
    kind: "worker",
    id: "remote",
  });
  expect(planWork("生成本地文件清单", "smart", base)).toEqual({
    kind: "tools",
    tool: "inventory",
  });
});

test("independent routes common website requests and never selects a normal computer", () => {
  for (const text of [
    "打开百度",
    "在百度搜索夏装",
    "帮我打开 https://example.org/ 总结页面",
  ]) {
    expect(planWork(text, "independent", base)?.kind, text).toBe("web");
  }
  expect(planWork("打开记事本", "independent", base)).toMatchObject({
    kind: "worker",
    id: "remote",
  });
  expect(
    planWork("在我的电脑上打开记事本", "independent", {
      ...base,
      route: "desktop",
    }),
  ).toMatchObject({
    kind: "worker",
    id: "remote",
    instruction: "在我的电脑上打开记事本",
  });
  for (const devices of [
    [local],
    [local, guest, worker],
    [local, { ...worker, online: false }],
    [local, { ...worker, crossWindowAuthorized: false }],
  ]) {
    expect(
      planWork("打开记事本", "independent", { ...base, devices })?.kind,
    ).toBe("blocked");
  }
  expect(
    planWork("打开记事本", "independent", {
      ...base,
      devices: [guest, worker],
      preferred: guest.id,
    }),
  ).toMatchObject({ kind: "worker", id: guest.id });
  expect(planWork("怎么使用记事本？", "independent", base)).toBeUndefined();
  expect(chatOnly("independent", true)).toBe(true);
});

test("assist requires the current authorized device and pause takes precedence", () => {
  expect(
    planWork("打开记事本", "assist", { ...base, preferred: "remote" }),
  ).toMatchObject({ kind: "assist", id: "here" });
  for (const options of [
    { local: undefined },
    { local: worker.id },
    { devices: [{ ...local, crossWindowAuthorized: false }] },
    { namedDevice: "错误目标" },
  ]) {
    expect(
      planWork("打开记事本", "assist", { ...base, ...options })?.kind,
    ).toBe("blocked");
  }
  for (const mode of ["smart", "assist", "independent"] as const) {
    expect(chatOnly(mode, false)).toBe(true);
    for (const text of ["打开记事本", "在AI桌面打开记事本", "后台打开百度"])
      expect(planWork(text, mode, { ...base, enabled: false })?.kind).toBe(
        "blocked",
      );
  }
});
test("a pause invalidates an in-flight decision before resuming", async () => {
  const intent = {
    kind: "web",
    mode: "desktop",
    url: "https://example.org/",
    instruction: "后台打开示例",
  } as const;
  const calls: string[] = [];
  let rounds = 0;
  const job = browserRun(
    intent,
    () => {},
    () => true,
    async (op) => {
      calls.push(op);
      return {
        ok: true,
        revision: "1",
        page: {
          title: "Test",
          textExcerpt: "",
          url: intent.url,
          elements: [{ selector: "ref-0" }],
        },
      };
    },
    async () => {
      if (++rounds === 1) {
        job.setPaused(true);
        setTimeout(() => job.setPaused(false), 20);
        return { kind: "click", selector: "ref-0", reason: "旧决定" };
      }
      return { kind: "done", summary: "新页面" };
    },
  );
  expect(await job.execute()).toBe("新页面");
  expect(calls).toEqual(["open", "inspect", "inspect", "stop"]);
});
