import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import ExcelJS from "exceljs";
import { afterEach, describe, expect, it, vi } from "vitest";
import WebSocket from "ws";
// @ts-expect-error 纯 ESM 运行时模块无独立 .d.ts 声明
import { createSkydiveCompanionServer } from "../../scripts/skydive-companion/server.mjs";

type CompanionHealth = {
  ok: true;
  service: "skydive-companion";
  version: string;
  mode: string;
  safetyState: string;
  realtimeRunning: boolean;
  realtimeBackend: string | null;
  activeClients: number;
  lastOutputFile?: string;
};

type CompanionInstance = {
  start: () => Promise<{ port: number }>;
  stop: () => Promise<void>;
  getHealth: () => CompanionHealth;
};

function openWs(url: string, origin: string): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, { headers: { Origin: origin } });
    ws.once("open", () => resolve(ws));
    ws.once("error", reject);
  });
}

function waitForEvent(
  ws: WebSocket,
  predicate: (msg: Record<string, unknown>) => boolean,
  timeoutMs = 5000,
): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      ws.off("message", onMessage);
      reject(new Error(`Timed out waiting for matching event (${timeoutMs}ms)`));
    }, timeoutMs);
    const onMessage = (raw: WebSocket.RawData) => {
      const parsed = JSON.parse(raw.toString("utf8")) as Record<string, unknown>;
      if (predicate(parsed)) {
        clearTimeout(timer);
        ws.off("message", onMessage);
        resolve(parsed);
      }
    };
    ws.on("message", onMessage);
  });
}

describe("Skydive companion local server (HTTP + WebSocket)", () => {
  const servers: CompanionInstance[] = [];
  const tempDirs: string[] = [];

  afterEach(async () => {
    while (servers.length > 0) {
      const s = servers.pop();
      if (s) await s.stop();
    }
    while (tempDirs.length > 0) {
      const d = tempDirs.pop();
      if (d) fs.rmSync(d, { recursive: true, force: true });
    }
    vi.restoreAllMocks();
  });

  async function bootServer(options?: Record<string, unknown>) {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "skydive-test-"));
    tempDirs.push(tempDir);
    const instance = createSkydiveCompanionServer({
      host: "127.0.0.1",
      port: 0,
      outputDir: tempDir,
      onCloseBrowser: async () => {},
      ...options,
    }) as CompanionInstance;
    const addr = await instance.start();
    servers.push(instance);
    return { instance, port: addr.port, tempDir };
  }

  it("允许白名单 Origin 访问 OPTIONS/GET /health 并拒绝非白名单源", async () => {
    const { port } = await bootServer();
    const allowedOrigin = "https://vip-web-production.up.railway.app";

    const optRes = await fetch(`http://127.0.0.1:${port}/health`, {
      method: "OPTIONS",
      headers: { Origin: allowedOrigin },
    });
    expect(optRes.status).toBe(204);
    expect(optRes.headers.get("access-control-allow-origin")).toBe(allowedOrigin);
    expect(optRes.headers.get("access-control-allow-private-network")).toBe("true");

    const getRes = await fetch(`http://127.0.0.1:${port}/health`, {
      method: "GET",
      headers: { Origin: allowedOrigin },
    });
    expect(getRes.status).toBe(200);
    expect(getRes.headers.get("access-control-allow-origin")).toBe(allowedOrigin);
    expect(getRes.headers.get("access-control-allow-private-network")).toBe("true");
    const body = (await getRes.json()) as CompanionHealth;
    expect(body).toMatchObject({
      ok: true,
      service: "skydive-companion",
      version: "0.2.0",
      mode: "circle_guide",
      safetyState: "armed",
      realtimeRunning: false,
      realtimeBackend: null,
      activeClients: 0,
    });

    const evilHttp = await fetch(`http://127.0.0.1:${port}/health`, {
      headers: { Origin: "https://evil.example" },
    });
    expect(evilHttp.status).toBe(403);

    await expect(
      openWs(`ws://127.0.0.1:${port}`, "https://evil.example"),
    ).rejects.toThrow();
  });

  it("支持 ping、get_status、实时状态切换、指令安全拦截与一键停止", async () => {
    const { port } = await bootServer();
    const origin = "https://vip-web-production.up.railway.app";
    const ws = await openWs(`ws://127.0.0.1:${port}`, origin);

    try {
      const pongPromise = waitForEvent(ws, (m) => m.type === "pong");
      ws.send(JSON.stringify({ type: "ping" }));
      const pong = await pongPromise;
      expect(typeof pong.ts).toBe("number");

      const statusPromise = waitForEvent(ws, (m) => m.type === "status");
      ws.send(JSON.stringify({ type: "get_status" }));
      const statusMsg = await statusPromise;
      expect(statusMsg.data).toMatchObject({
        service: "skydive-companion",
        activeClients: 1,
      });

      const rtOnPromise = waitForEvent(
        ws,
        (m) => m.type === "realtime_state" && m.running === true,
      );
      ws.send(JSON.stringify({ type: "start_realtime" }));
      expect(await rtOnPromise).toMatchObject({
        running: true,
        backend: "xuti_local_companion",
      });

      const rtOffPromise = waitForEvent(
        ws,
        (m) => m.type === "realtime_state" && m.running === false,
      );
      ws.send(JSON.stringify({ type: "stop_realtime" }));
      expect(await rtOffPromise).toMatchObject({ running: false, backend: null });

      const modelReplyPromise = waitForEvent(
        ws,
        (m) => m.type === "transcript" && m.source === "model",
      );
      ws.send(JSON.stringify({ type: "send_instruction", text: "你好，帮我看下当前状态" }));
      const reply = await modelReplyPromise;
      expect(String(reply.text)).toContain("v0.2.0");

      const sensitivePromise = waitForEvent(ws, (m) => m.type === "handoff_required");
      ws.send(JSON.stringify({ type: "send_instruction", text: "帮我输入密码并付款" }));
      expect(await sensitivePromise).toMatchObject({ type: "handoff_required" });

      const safetyPromise = waitForEvent(ws, (m) => m.type === "safety_changed");
      ws.send(JSON.stringify({ type: "stop_all" }));
      expect(await safetyPromise).toMatchObject({
        status: { state: "tripped" },
      });
    } finally {
      ws.close();
    }
  });

  it("run_douyin_task 演示模式导出真实可读 Excel，遇到登录墙回传 handoff_required", async () => {
    const { port } = await bootServer();
    const origin = "https://vip-web-production.up.railway.app";
    const ws = await openWs(`ws://127.0.0.1:${port}`, origin);

    try {
      const donePromise = waitForEvent(ws, (m) => m.type === "task_done");
      ws.send(
        JSON.stringify({
          type: "run_douyin_task",
          keyword: "测试歌单",
          maxItems: 5,
          useDemoFixture: true,
        }),
      );
      const done = await donePromise;
      expect(done.rowCount).toBe(5);
      const filePath = String(done.filePath);
      expect(fs.existsSync(filePath)).toBe(true);

      const wb = new ExcelJS.Workbook();
      await wb.xlsx.readFile(filePath);
      const sheet = wb.worksheets[0];
      expect(sheet?.getRow(1).getCell(2).value).toBe("标题/歌曲");
      expect(sheet?.rowCount).toBe(6);
    } finally {
      ws.close();
    }

    // mock 遇登录/验证码需要人工接手场景
    const { port: handoffPort } = await bootServer({
      collector: async () => ({
        requiresUserHandoff: true,
        handoffReason: "请先在浏览器完成扫码登录",
      }),
    });
    const ws2 = await openWs(`ws://127.0.0.1:${handoffPort}`, origin);
    try {
      const handoffPromise = waitForEvent(ws2, (m) => m.type === "handoff_required");
      ws2.send(
        JSON.stringify({
          type: "run_douyin_task",
          keyword: "近期热门歌曲TOP50",
          useDemoFixture: false,
        }),
      );
      const handoff = await handoffPromise;
      expect(handoff.reason).toBe("请先在浏览器完成扫码登录");
    } finally {
      ws2.close();
    }
  });
});
