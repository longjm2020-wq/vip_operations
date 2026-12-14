import { api } from "./api.js";
import { requestDesktopBridge } from "./desktop-client.js";
import type { DesktopDevice } from "../../../packages/contracts/src/assistant-desktop.js";

type Device = Pick<
  DesktopDevice,
  "id" | "name" | "online" | "crossWindowAuthorized" | "engineReady"
>;
type Child = { deviceId: string; authorized: boolean };
type Step = "start" | "pair" | "allow" | "check";
type Driver = {
  devices: () => Promise<Device[]>;
  code: () => Promise<string>;
  step: (op: Step, value?: string) => Promise<Child>;
};
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;

function localDriver(host: string, run: string): Driver {
  return {
    devices: async () =>
      (
        await api(
          "/my-workspace/assistant/desktop",
          "GET",
          undefined,
          undefined,
          { cache: "no-store" },
        )
      ).data.devices,
    code: async () =>
      (await api("/my-workspace/assistant/desktop/pair-code", "POST")).data
        .code,
    step: async (op, value) => {
      const bridge = window.chrome?.webview;
      if (!bridge || !window.xutiDesktop?.autoChild)
        throw new Error("请从主机的新版小序连接 AI 桌面。");
      return requestDesktopBridge<Child>(
        bridge,
        {
          action: "workspace-child-" + op,
          host,
          run,
          ...(op === "pair"
            ? { code: value }
            : value
              ? { deviceId: value }
              : {}),
        },
        {
          timeout: op === "allow" ? 125000 : op === "start" ? 90000 : 30000,
          timeoutMessage:
            "AI 桌面响应超时。请检查连接后重新发送，未在当前桌面执行。",
          failureMessage: "AI 桌面连接失败，请重试。",
          valid: (d) =>
            typeof d?.authorized === "boolean" &&
            typeof d.deviceId === "string" &&
            (uuid.test(d.deviceId) ||
              (op === "start" && !d.deviceId && !d.authorized)),
        },
      );
    },
  };
}

// Pair only on first use. Never replace a selected device, pick a same-named device
// from the account, or retry a task submission after a connection failure.
export async function prepareChild(
  host: string,
  expected: string | undefined,
  live: () => boolean,
  note: (message: string) => void,
  driver: Driver = localDriver(host, crypto.randomUUID()),
) {
  const check = () => {
    if (!live()) throw new Error("已停止连接 AI 桌面。");
  };
  const devices = async () => {
    check();
    const list = await driver.devices();
    check();
    const parent = list.find((d) => d.id === host);
    if (
      !parent?.online ||
      !parent.crossWindowAuthorized ||
      parent.engineReady === false ||
      /^AI(?:子会话|虚拟机) · /.test(parent.name)
    )
      throw new Error("本机授权或连接已变化，请先连接本机。");
    return { list, name: "AI子会话 · " + parent.name };
  };
  const { name } = await devices();
  note("正在连接 AI 桌面并启动接单程序…");
  let child = await driver.step("start");
  check();
  if (expected && child.deviceId !== expected)
    throw new Error("已选设备与本机 AI 桌面不一致，请在「我的电脑」重新选择。");
  if (!child.deviceId) {
    await devices();
    note("正在为本机 AI 桌面单独配对…");
    const code = await driver.code();
    check();
    if (!/^[a-f0-9]{32}$/.test(code)) throw new Error("配对码无效，请重试。");
    child = await driver.step("pair", code);
    check();
  }
  const id = child.deviceId;
  const accountChild = async () => {
    const snapshot = await devices();
    const device = snapshot.list.find((d) => d.id === id);
    if (!id || id === host || snapshot.name !== name || device?.name !== name)
      throw new Error(
        "无法核对 AI 桌面所属账号。请检查登录与配对，未向其他设备派单。",
      );
    return device;
  };
  await accountChild();
  if (!child.authorized) {
    note("请在 AI 桌面窗口中确认首次操作授权。");
    const grant = await driver.step("allow", id);
    check();
    if (!grant.authorized || grant.deviceId !== id)
      throw new Error("未授权这台 AI 桌面。");
  }
  note("正在核对 AI 桌面接单状态…");
  // A restored credential cannot receive tasks until its exact ID has been
  // matched to the current account and its native grant has been checked.
  await accountChild();
  const verified = await driver.step("check", id);
  check();
  if (!verified.authorized || verified.deviceId !== id)
    throw new Error("AI 桌面授权已变化，未派发任务。");
  for (let i = 0; i < 12; i++) {
    const device = await accountChild();
    if (
      device.online &&
      device.engineReady === true &&
      device.crossWindowAuthorized
    ) {
      return { id, name };
    }
    await new Promise((resolve) => setTimeout(resolve, 750));
  }
  throw new Error("AI 桌面尚未就绪，未向主桌面派单。请检查授权后重试。");
}
