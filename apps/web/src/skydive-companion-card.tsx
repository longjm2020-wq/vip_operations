import { useCallback, useEffect, useRef, useState } from "react";
import { Alert, Button, Input, Space, Tag } from "antd";
import {
  AudioOutlined,
  ReloadOutlined,
  SendOutlined,
  StopOutlined,
  ThunderboltOutlined,
} from "@ant-design/icons";
import {
  SkydiveCompanionSocket,
  probeSkydiveCompanion,
  type SkydiveCompanionEvent,
  type SkydiveCompanionHealth,
  type SkydiveCompanionSocketState,
} from "./skydive-companion-client";

const DEFAULT_DOUYIN_KEYWORD = "近期热门歌曲TOP50";

/**
 * 「我的电脑」面板内嵌的 Skydive 本机实况伴侣联动卡：
 * - 未检测到本机运行时仅显示紧凑一行提示，不报错、不打扰未使用用户；
 * - 检测到 127.0.0.1:17890 在线后自动建立 WebSocket，支持一键启停语音/看屏、发自然语言指令与人工接手续跑。
 */
export function SkydiveCompanionCard() {
  const [probing, setProbing] = useState(false);
  const [health, setHealth] = useState<SkydiveCompanionHealth | null>(null);
  const [socketState, setSocketState] =
    useState<SkydiveCompanionSocketState>("disconnected");
  const [realtimeRunning, setRealtimeRunning] = useState(false);
  const [instruction, setInstruction] = useState("");
  const [latestLine, setLatestLine] = useState("");
  const [handoff, setHandoff] = useState<{
    reason: string;
    keyword: string;
  } | null>(null);
  const [doneResult, setDoneResult] = useState<{
    rowCount?: number;
    filePath?: string;
  } | null>(null);
  const [taskBusy, setTaskBusy] = useState(false);

  const socketRef = useRef<SkydiveCompanionSocket | null>(null);

  const handleEvent = useCallback((event: SkydiveCompanionEvent) => {
    switch (event.type) {
      case "status":
        setHealth(event.data);
        setRealtimeRunning(event.data.realtimeRunning);
        break;
      case "realtime_state":
        setRealtimeRunning(event.running);
        setLatestLine(
          event.running
            ? "已开启语音与看屏，你可以直接说话或输入指令。"
            : "已停止语音与看屏，伴侣仍在后台待命。",
        );
        break;
      case "transcript":
        if (event.text) {
          setLatestLine(
            `${event.source === "user" ? "你" : "小序"}：${event.text}`,
          );
        }
        break;
      case "task_progress":
        setDoneResult(null);
        setHandoff(null);
        setTaskBusy(true);
        setLatestLine(
          `正在后台整理「${event.keyword || DEFAULT_DOUYIN_KEYWORD}」，不影响你正常使用鼠标…`,
        );
        break;
      case "handoff_required":
        setTaskBusy(false);
        setHandoff({
          reason: event.reason,
          keyword: event.keyword || DEFAULT_DOUYIN_KEYWORD,
        });
        setLatestLine(`需要你接手：${event.reason}`);
        break;
      case "task_done":
        setTaskBusy(false);
        setHandoff(null);
        setDoneResult({
          rowCount: event.rowCount,
          filePath: event.filePath,
        });
        setLatestLine(
          event.rowCount !== undefined
            ? `已整理 ${event.rowCount} 条结果并保存到桌面 Excel。`
            : "任务已完成，表格已保存到桌面。",
        );
        break;
      case "safety_changed":
        if (event.status.state === "tripped") {
          setTaskBusy(false);
          setLatestLine(
            event.status.reason || "已紧急停止，控制权已交还给你。",
          );
        }
        break;
      case "douyin_result": {
        setTaskBusy(false);
        const requiresHandoff = Boolean(event.data.requiresUserHandoff);
        if (requiresHandoff) {
          const reason =
            typeof event.data.handoffReason === "string"
              ? event.data.handoffReason
              : "请在浏览器窗口完成登录或验证后继续";
          setHandoff({ reason, keyword: DEFAULT_DOUYIN_KEYWORD });
        }
        break;
      }
      case "error":
        setTaskBusy(false);
        setLatestLine(`提示：${event.message}`);
        break;
      default:
        break;
    }
  }, []);

  const ensureConnected = useCallback(async () => {
    setProbing(true);
    try {
      const detected = await probeSkydiveCompanion(1500);
      setHealth(detected);
      if (!detected) {
        socketRef.current?.disconnect();
        setRealtimeRunning(false);
        return;
      }
      setRealtimeRunning(detected.realtimeRunning);
      if (!socketRef.current) {
        socketRef.current = new SkydiveCompanionSocket({
          onStateChange: setSocketState,
          onEvent: handleEvent,
        });
      }
      socketRef.current.connect();
    } finally {
      setProbing(false);
    }
  }, [handleEvent]);

  useEffect(() => {
    void ensureConnected();
    return () => {
      socketRef.current?.disconnect();
      socketRef.current = null;
    };
  }, [ensureConnected]);

  const sendInstruction = () => {
    const clean = instruction.trim();
    if (!clean) return;
    setDoneResult(null);
    setHandoff(null);
    if (socketRef.current?.sendInstruction(clean)) {
      setInstruction("");
      setLatestLine(`已发送到本机助手：${clean}`);
    } else {
      setLatestLine("当前与本机伴侣断开，请点击「重新检测」。");
    }
  };

  const triggerDouyinTask = (keyword = DEFAULT_DOUYIN_KEYWORD) => {
    setDoneResult(null);
    setHandoff(null);
    setTaskBusy(true);
    const ok = socketRef.current?.runDouyinTask({
      keyword,
      maxItems: 50,
      useDemoFixture: false,
    });
    if (!ok) {
      setTaskBusy(false);
      setLatestLine("当前与本机伴侣断开，请点击「重新检测」。");
    }
  };

  // 未检测到本机伴侣时保持极简低调，不打扰普通网页用户
  if (!health) {
    return (
      <div
        style={{
          marginTop: 8,
          padding: "7px 10px",
          borderRadius: 8,
          border: "1px solid rgba(148, 163, 184, 0.16)",
          background: "rgba(15, 23, 42, 0.28)",
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 8,
          fontSize: 12,
          color: "#94a3b8",
        }}
      >
        <span>Skydive 本机实况伴侣（可选）· 未检测到运行</span>
        <Button
          size="small"
          type="text"
          icon={<ReloadOutlined spin={probing} />}
          onClick={() => void ensureConnected()}
          style={{ color: "#93c5fd" }}
        >
          重新检测
        </Button>
      </div>
    );
  }

  return (
    <section
      aria-label="Skydive 本机实况伴侣"
      style={{
        marginTop: 10,
        padding: "10px 12px",
        borderRadius: 10,
        border: "1px solid rgba(34, 197, 94, 0.3)",
        background: "rgba(15, 23, 42, 0.55)",
        display: "flex",
        flexDirection: "column",
        gap: 8,
      }}
    >
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 8,
          flexWrap: "wrap",
        }}
      >
        <Space size={6} wrap>
          <ThunderboltOutlined style={{ color: "#38bdf8" }} />
          <strong style={{ fontSize: 13 }}>Skydive 本机实况伴侣</strong>
          <Tag color={socketState === "connected" ? "success" : "default"} style={{ margin: 0 }}>
            {socketState === "connected"
              ? `已连接 v${health.version}`
              : "连接中…"}
          </Tag>
          {realtimeRunning && (
            <Tag color="processing" style={{ margin: 0 }}>
              语音/看屏中
            </Tag>
          )}
        </Space>
        <Button
          size="small"
          type="text"
          icon={<ReloadOutlined spin={probing} />}
          onClick={() => void ensureConnected()}
        >
          刷新
        </Button>
      </div>

      <Space size={6} wrap>
        <Button
          size="small"
          type={realtimeRunning ? "default" : "primary"}
          icon={<AudioOutlined />}
          disabled={socketState !== "connected"}
          onClick={() => {
            if (realtimeRunning) {
              socketRef.current?.stopRealtime();
            } else {
              socketRef.current?.startRealtime();
            }
          }}
        >
          {realtimeRunning ? "停止语音/看屏" : "开启语音/看屏"}
        </Button>
        <Button
          size="small"
          loading={taskBusy}
          disabled={socketState !== "connected"}
          onClick={() => triggerDouyinTask()}
        >
          后台采集抖音热歌导出 Excel
        </Button>
        <Button
          size="small"
          danger
          icon={<StopOutlined />}
          disabled={socketState !== "connected"}
          onClick={() => {
            setTaskBusy(false);
            socketRef.current?.stopAll();
          }}
        >
          一键停止
        </Button>
      </Space>

      <div style={{ display: "flex", gap: 6 }}>
        <Input
          size="small"
          value={instruction}
          onChange={(e) => setInstruction(e.target.value)}
          onPressEnter={sendInstruction}
          disabled={socketState !== "connected"}
          placeholder="告诉本机桌面助手要做什么，回车执行…"
        />
        <Button
          size="small"
          type="primary"
          icon={<SendOutlined />}
          disabled={socketState !== "connected" || !instruction.trim()}
          onClick={sendInstruction}
        >
          发送
        </Button>
      </div>

      {latestLine && (
        <div
          style={{
            fontSize: 12,
            color: "#cbd5e1",
            lineHeight: 1.45,
          }}
        >
          {latestLine}
        </div>
      )}

      {handoff && (
        <Alert
          type="warning"
          showIcon
          title="需要你在浏览器里扫码或完成验证"
          description={handoff.reason}
          action={
            <Button
              size="small"
              type="primary"
              onClick={() => triggerDouyinTask(handoff.keyword)}
            >
              我已完成，继续
            </Button>
          }
        />
      )}

      {doneResult && (
        <Alert
          type="success"
          showIcon
          title={
            doneResult.rowCount !== undefined
              ? `已为你整理好 ${doneResult.rowCount} 条结果并存到桌面`
              : "已为你整理好表格并存到桌面"
          }
          description={doneResult.filePath || undefined}
        />
      )}
    </section>
  );
}
