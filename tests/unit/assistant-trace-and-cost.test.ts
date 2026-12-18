import { describe, expect, it, beforeEach } from "vitest";
import {
  assistantToolStepTitle,
  clearLiveAssistantProgress,
  extractModelReasoning,
  readLiveAssistantProgress,
  sanitizeExecutionTrace,
  setLiveAssistantProgress,
} from "../../apps/api/src/modules/workspace/assistant-trace.js";
import {
  isKeyOrExecutingTraceStep,
  shouldAutoExpandLiveTrace,
} from "../../apps/web/src/assistant-trace-policy.js";

describe("assistant execution trace and reasoning sanitization", () => {
  beforeEach(() => {
    clearLiveAssistantProgress("user-101");
  });

  it("maps internal tool names to readable Chinese step titles", () => {
    expect(assistantToolStepTitle("query_compass_analytics")).toBe(
      "查询经营分析销售与趋势数据",
    );
    expect(assistantToolStepTitle("generate_image")).toBe("提交画面生成任务");
    expect(assistantToolStepTitle("unknown_custom_tool")).toBe(
      "执行工作台业务工具查询",
    );
  });

  it("extracts only public string reasoning and never exposes encrypted reasoning_details", () => {
    expect(
      extractModelReasoning({
        reasoning_details: [{ type: "reasoning.encrypted", text: "secret-block" }],
      }),
    ).toBe("");

    const cleaned = extractModelReasoning({
      reasoning_content: "先核对 9.jpg 参考图尺寸，调用 Runware 接口生成分镜。",
    });
    expect(cleaned).not.toMatch(/Runware/i);
    expect(cleaned).toContain("先核对 9.jpg 参考图尺寸");
  });

  it("tracks live turn progress per user and clears cleanly on finish", () => {
    expect(readLiveAssistantProgress("user-101")).toEqual({ active: false });

    const started = Date.now() - 1500;
    setLiveAssistantProgress("user-101", {
      startedAtMs: started,
      focus: "正在调用工具核查库存数据",
      steps: [
        { title: "解析对话意图与上下文", status: "done", durationMs: 120 },
        { title: "查询聚水潭库存快照", status: "in_progress" },
      ],
    });

    const live = readLiveAssistantProgress("user-101");
    expect(live.active).toBe(true);
    expect(live.focus).toBe("正在调用工具核查库存数据");
    expect(live.elapsedMs).toBeGreaterThanOrEqual(1400);
    expect(live.steps).toHaveLength(2);

    const sanitized = sanitizeExecutionTrace({
      summary: "已完成 2 步推理与工具执行",
      durationMs: 2450,
      steps: live.steps!,
    });
    expect(sanitized.durationMs).toBe(2450);
    expect(sanitized.steps[0].status).toBe("done");

    clearLiveAssistantProgress("user-101");
    expect(readLiveAssistantProgress("user-101")).toEqual({ active: false });
  });

  it("preserves step kind and auto-expands live trace panel only for key or executing steps", () => {
    setLiveAssistantProgress("user-101", {
      startedAtMs: Date.now() - 500,
      focus: "正在理解上下文并进行模型推理",
      steps: [
        { title: "解析对话意图与上下文", status: "done", durationMs: 80, kind: "routine" },
        { title: "分析问题并推理生成回复", status: "in_progress", kind: "routine" },
      ],
    });
    const routineLive = readLiveAssistantProgress("user-101");
    expect(routineLive.steps?.[0].kind).toBe("routine");
    // 常规起手推理阶段不自动弹出面板，仅常态显示底部流光胶囊
    expect(shouldAutoExpandLiveTrace({ remote: routineLive })).toBe(false);
    expect(shouldAutoExpandLiveTrace({ remote: null })).toBe(false);

    // 进入工具调用或关键步骤时自动弹出微透步骤面板
    setLiveAssistantProgress("user-101", {
      startedAtMs: Date.now() - 1200,
      focus: "正在查询经营分析销售与趋势数据",
      steps: [
        { title: "解析对话意图与上下文", status: "done", durationMs: 80, kind: "routine" },
        { title: "查询经营分析销售与趋势数据", status: "in_progress", kind: "tool" },
      ],
    });
    const toolLive = readLiveAssistantProgress("user-101");
    expect(toolLive.steps?.[1].kind).toBe("tool");
    expect(shouldAutoExpandLiveTrace({ remote: toolLive })).toBe(true);

    // 兼容未携带 kind 的旧格式非例行执行步骤
    expect(
      isKeyOrExecutingTraceStep({
        title: "查询聚水潭库存快照",
        status: "in_progress",
      }),
    ).toBe(true);
    expect(
      isKeyOrExecutingTraceStep({
        title: "智能算力分级 · 均衡主力档 (L2)",
        status: "done",
      }),
    ).toBe(false);

    // 存在推理摘要、公开检索或任务派发时自动弹出
    expect(
      shouldAutoExpandLiveTrace({
        remote: { active: true, reasoning: "先核对近 15 天退货率变化" },
      }),
    ).toBe(true);
    expect(shouldAutoExpandLiveTrace({ remote: null, isPublicSearch: true })).toBe(true);
    expect(shouldAutoExpandLiveTrace({ remote: null, isTaskDispatch: true })).toBe(true);

    const sanitized = sanitizeExecutionTrace({
      summary: "已完成 2 步推理与工具执行",
      durationMs: 1200,
      steps: toolLive.steps!,
    });
    expect(sanitized.steps[1].kind).toBe("tool");
  });
});
