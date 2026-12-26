/**
 * Skydive 本机实况伴侣核心 HTTP + WebSocket 服务（默认监听 127.0.0.1:17890）。
 * 与前端 `apps/web/src/skydive-companion-client.ts` 及 `workspace-health-badge.tsx` 契约严格对齐。
 */
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocket, WebSocketServer } from "ws";
import {
  closeActiveCollectorContext,
  collectDouyinSongs,
} from "./douyin-collector.mjs";
import {
  COMPANION_SERVICE,
  COMPANION_VERSION,
  DEFAULT_HOST,
  DEFAULT_PORT,
  buildCorsHeaders,
  detectSensitiveInstruction,
  isOriginAllowed,
  resolveWindowsDesktopDir,
} from "./protocol.mjs";

const DOUYIN_TASK_TRIGGER = /抖音.*(?:热歌|热门歌曲|歌单|榜单|采集|导出)|(?:热歌|热门歌曲|歌单|榜单).*抖音/;
const STATUS_QUERY_TRIGGER = /(?:状态|版本|桌面路径|桌面目录|在哪|运行情况)/;

/** 向单个 WebSocket 客户端安全发送 JSON 消息。 */
function sendJson(socket, payload) {
  if (socket && socket.readyState === WebSocket.OPEN) {
    socket.send(JSON.stringify(payload));
  }
}

/**
 * 创建 Skydive 本机实况伴侣 HTTP + WebSocket 服务实例（支持测试注入端口与采集器）。
 * @param {{
 *   host?: string,
 *   port?: number,
 *   version?: string,
 *   outputDir?: string,
 *   collector?: typeof collectDouyinSongs,
 *   onCloseBrowser?: () => Promise<void>,
 * }} [options]
 */
export function createSkydiveCompanionServer(options = {}) {
  const host = options.host ?? DEFAULT_HOST;
  const port = options.port ?? Number(process.env.SKYDIVE_PORT || DEFAULT_PORT);
  const version = options.version ?? COMPANION_VERSION;
  const outputDir = options.outputDir;
  const collector = options.collector ?? collectDouyinSongs;
  const onCloseBrowser = options.onCloseBrowser ?? closeActiveCollectorContext;

  const state = {
    mode: "circle_guide",
    safetyState: "armed",
    realtimeRunning: false,
    realtimeBackend: null,
    lastOutputFile: undefined,
  };

  /** @type {Set<import("ws").WebSocket>} */
  const clients = new Set();
  /** @type {AbortController | null} */
  let taskAbort = null;

  function getHealth() {
    return {
      ok: true,
      service: COMPANION_SERVICE,
      version,
      mode: state.mode,
      safetyState: state.safetyState,
      realtimeRunning: state.realtimeRunning,
      realtimeBackend: state.realtimeBackend,
      activeClients: clients.size,
      ...(state.lastOutputFile ? { lastOutputFile: state.lastOutputFile } : {}),
    };
  }

  function broadcast(payload) {
    const raw = JSON.stringify(payload);
    for (const client of clients) {
      if (client.readyState === WebSocket.OPEN) {
        client.send(raw);
      }
    }
  }

  async function runDouyinTask(req) {
    if (taskAbort) {
      broadcast({
        type: "error",
        message: "已有后台采集任务正在执行，请稍候或先点击「一键停止」。",
      });
      return;
    }
    const keyword = String(req.keyword || "近期热门歌曲TOP50").trim();
    const maxItems = Math.max(1, Math.min(100, Number(req.maxItems) || 50));
    const useDemoFixture = Boolean(req.useDemoFixture);
    const controller = new AbortController();
    taskAbort = controller;

    broadcast({ type: "task_progress", stage: "collecting", keyword });

    try {
      const result = await collector({
        keyword,
        maxItems,
        useDemoFixture,
        outputDir,
        signal: controller.signal,
      });
      if (controller.signal.aborted) {
        return;
      }
      if (result.requiresUserHandoff) {
        const reason =
          result.handoffReason ||
          "请在浏览器窗口完成登录或安全验证后继续。";
        broadcast({ type: "handoff_required", reason, keyword });
        broadcast({
          type: "douyin_result",
          data: { requiresUserHandoff: true, handoffReason: reason, keyword },
        });
        return;
      }
      state.lastOutputFile = result.filePath;
      broadcast({
        type: "task_done",
        keyword,
        rowCount: result.rowCount,
        filePath: result.filePath,
      });
      broadcast({
        type: "douyin_result",
        data: {
          requiresUserHandoff: false,
          keyword,
          rowCount: result.rowCount,
          filePath: result.filePath,
        },
      });
      broadcast({ type: "status", data: getHealth() });
    } catch (err) {
      if (controller.signal.aborted || err?.name === "AbortError") {
        return;
      }
      const message =
        err instanceof Error && err.message
          ? `采集任务未完成：${err.message}`
          : "采集任务未完成，请稍后重试。";
      broadcast({ type: "error", message });
    } finally {
      if (taskAbort === controller) {
        taskAbort = null;
      }
    }
  }

  async function handleStopAll() {
    if (taskAbort) {
      taskAbort.abort();
      taskAbort = null;
    }
    await onCloseBrowser().catch(() => {});
    state.realtimeRunning = false;
    state.realtimeBackend = null;
    state.safetyState = "tripped";
    broadcast({
      type: "safety_changed",
      status: {
        state: "tripped",
        reason: "已紧急停止所有本机伴侣任务，控制权已交还给你。",
        hookMode: "local_ws",
      },
    });
    broadcast({ type: "realtime_state", running: false, backend: null });
    state.safetyState = "armed";
    broadcast({ type: "status", data: getHealth() });
  }

  function handleMessage(socket, rawBuffer) {
    let msg;
    try {
      const text =
        typeof rawBuffer === "string"
          ? rawBuffer
          : Buffer.from(rawBuffer).toString("utf8");
      const parsed = JSON.parse(text);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        throw new Error("NOT_OBJECT");
      }
      msg = parsed;
    } catch {
      sendJson(socket, { type: "error", message: "指令格式无效" });
      return;
    }

    const type = typeof msg.type === "string" ? msg.type : "";
    switch (type) {
      case "ping":
        sendJson(socket, { type: "pong", ts: Date.now() });
        break;
      case "get_status":
        sendJson(socket, { type: "status", data: getHealth() });
        break;
      case "start_realtime":
        state.realtimeRunning = true;
        state.realtimeBackend = "xuti_local_companion";
        state.safetyState = "armed";
        sendJson(socket, { type: "ack", action: "start_realtime" });
        broadcast({
          type: "realtime_state",
          running: true,
          backend: state.realtimeBackend,
        });
        broadcast({ type: "status", data: getHealth() });
        break;
      case "stop_realtime":
        state.realtimeRunning = false;
        state.realtimeBackend = null;
        sendJson(socket, { type: "ack", action: "stop_realtime" });
        broadcast({ type: "realtime_state", running: false, backend: null });
        broadcast({ type: "status", data: getHealth() });
        break;
      case "stop_all":
        sendJson(socket, { type: "ack", action: "stop_all" });
        void handleStopAll();
        break;
      case "send_instruction": {
        const text = typeof msg.text === "string" ? msg.text.trim() : "";
        if (!text) {
          sendJson(socket, { type: "error", message: "指令内容不能为空" });
          break;
        }
        const sensitiveReason = detectSensitiveInstruction(text);
        if (sensitiveReason) {
          sendJson(socket, {
            type: "handoff_required",
            reason: sensitiveReason,
          });
          break;
        }
        sendJson(socket, { type: "ack", action: "send_instruction", text });
        broadcast({ type: "transcript", source: "user", text });
        if (DOUYIN_TASK_TRIGGER.test(text)) {
          void runDouyinTask({ keyword: text, maxItems: 50, useDemoFixture: false });
        } else if (STATUS_QUERY_TRIGGER.test(text)) {
          const desktopDir = outputDir || resolveWindowsDesktopDir();
          broadcast({
            type: "transcript",
            source: "model",
            text: `Skydive 伴侣 v${version} 运行正常，导出桌面目录为 ${desktopDir}。`,
          });
        } else {
          broadcast({
            type: "transcript",
            source: "model",
            text: "已收到指令。你可以直接下发抖音热歌采集导出任务，或配合上方「全自动驾驶 / 协助操作」执行完整桌面 GUI 流程。",
          });
        }
        break;
      }
      case "run_douyin_task":
        sendJson(socket, { type: "ack", action: "run_douyin_task" });
        void runDouyinTask({
          keyword: msg.keyword,
          maxItems: msg.maxItems,
          useDemoFixture: msg.useDemoFixture,
        });
        break;
      default:
        sendJson(socket, {
          type: "error",
          message: `暂不支持的指令类型：${type || "unknown"}`,
        });
    }
  }

  const wss = new WebSocketServer({ noServer: true });
  wss.on("connection", (socket) => {
    clients.add(socket);
    sendJson(socket, { type: "status", data: getHealth() });

    socket.on("message", (data) => handleMessage(socket, data));
    socket.on("close", () => {
      clients.delete(socket);
    });
    socket.on("error", () => {
      clients.delete(socket);
    });
  });

  const server = http.createServer((req, res) => {
    const origin = req.headers.origin;
    if (!isOriginAllowed(origin)) {
      res.writeHead(403, {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
      });
      res.end(JSON.stringify({ ok: false, error: "FORBIDDEN_ORIGIN" }));
      return;
    }

    const corsHeaders = buildCorsHeaders(origin);
    if (req.method === "OPTIONS") {
      res.writeHead(204, corsHeaders);
      res.end();
      return;
    }

    const pathname = (req.url || "/").split("?")[0];
    if (req.method === "GET" && pathname === "/health") {
      res.writeHead(200, {
        ...corsHeaders,
        "Content-Type": "application/json; charset=utf-8",
      });
      res.end(JSON.stringify(getHealth()));
      return;
    }

    res.writeHead(404, {
      ...corsHeaders,
      "Content-Type": "application/json; charset=utf-8",
    });
    res.end(JSON.stringify({ ok: false, error: "NOT_FOUND" }));
  });

  server.on("upgrade", (req, socket, head) => {
    const origin = req.headers.origin;
    if (!isOriginAllowed(origin)) {
      socket.write("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      wss.emit("connection", ws, req);
    });
  });

  return {
    server,
    wss,
    getHealth,
    start() {
      return new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(port, host, () => {
          server.removeListener("error", reject);
          const addr = server.address();
          resolve(addr);
        });
      });
    },
    async stop() {
      if (taskAbort) {
        taskAbort.abort();
        taskAbort = null;
      }
      await onCloseBrowser().catch(() => {});
      for (const client of clients) {
        try {
          client.close();
        } catch {
          /* 忽略关闭异常 */
        }
      }
      clients.clear();
      await new Promise((resolve) => wss.close(() => resolve()));
      await new Promise((resolve) => server.close(() => resolve()));
    },
  };
}

/** 探测指定地址是否已有健康的 skydive-companion 单实例在运行。 */
async function probeExistingInstance(host, port) {
  try {
    const resp = await fetch(`http://${host}:${port}/health`, {
      signal: AbortSignal.timeout(1200),
    });
    if (!resp.ok) return false;
    const data = await resp.json();
    return Boolean(data?.ok === true && data?.service === COMPANION_SERVICE);
  } catch {
    return false;
  }
}

async function runCli() {
  const host = DEFAULT_HOST;
  const port = Number(process.env.SKYDIVE_PORT || DEFAULT_PORT);
  const runtimeDir = path.join(
    process.env.LOCALAPPDATA || os.tmpdir(),
    "XutiSkydiveCompanion",
  );
  const pidFile = path.join(runtimeDir, "pid.txt");

  const alreadyRunning = await probeExistingInstance(host, port);
  if (alreadyRunning) {
    console.log(
      `[${new Date().toISOString()}] Skydive companion already running on http://${host}:${port}/health`,
    );
    return;
  }

  fs.mkdirSync(runtimeDir, { recursive: true });
  const app = createSkydiveCompanionServer({ host, port });
  await app.start();
  fs.writeFileSync(pidFile, String(process.pid), "utf8");
  console.log(
    `[${new Date().toISOString()}] Skydive companion v${COMPANION_VERSION} listening on http://${host}:${port} (pid=${process.pid})`,
  );

  const shutdown = async (signal) => {
    console.log(`[${new Date().toISOString()}] Received ${signal}, shutting down...`);
    try {
      if (fs.existsSync(pidFile) && fs.readFileSync(pidFile, "utf8").trim() === String(process.pid)) {
        fs.unlinkSync(pidFile);
      }
    } catch {
      /* 忽略 PID 清理异常 */
    }
    await app.stop();
    process.exit(0);
  };

  process.once("SIGINT", () => void shutdown("SIGINT"));
  process.once("SIGTERM", () => void shutdown("SIGTERM"));
}

const isMain =
  process.argv[1] &&
  path.resolve(fileURLToPath(import.meta.url)) === path.resolve(process.argv[1]);
if (isMain) {
  runCli().catch((err) => {
    console.error(`[${new Date().toISOString()}] Failed to start Skydive companion:`, err);
    process.exit(1);
  });
}
