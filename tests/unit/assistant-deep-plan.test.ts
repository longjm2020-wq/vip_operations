import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Context } from "../../apps/api/src/core.js";

const f = vi.hoisted(() => ({
  one: vi.fn(),
  execute: vi.fn(),
  askAssistantModel: vi.fn(),
  hydrateTeamMessages: vi.fn(),
}));

vi.mock("../../packages/database/src/index.js", () => ({
  db: {
    $executeRawUnsafe: f.execute,
    $transaction: async (
      work: (tx: {
        $executeRawUnsafe: typeof f.execute;
      }) => Promise<unknown>,
    ) => work({ $executeRawUnsafe: f.execute }),
  },
  one: f.one,
}));

vi.mock("../../apps/api/src/modules/workspace/assistant-model.js", () => ({
  askAssistantModel: f.askAssistantModel,
}));

vi.mock(
  "../../apps/api/src/modules/workspace/assistant-shared-context.js",
  () => ({
    hydrateTeamMessages: f.hydrateTeamMessages,
  }),
);

import {
  buildSpokenDeepPlanSummary,
  clearRealtimeDeepTasksForTest,
  isDeepPlanningRequest,
  listSessionDeepTasks,
  shouldUseDeepPlan,
  startRealtimeDeepPlan,
  subscribeRealtimeDeepTask,
} from "../../apps/api/src/modules/workspace/assistant-deep-plan.js";

const actor = (id = "7"): Context => ({
  actor: {
    id,
    username: "tester",
    displayName: "测试账号",
    permissions: ["analytics.read", "analytics.manage"],
    roleCodes: ["SUPER_ADMIN"],
  },
  requestId: randomUUID(),
});

beforeEach(() => {
  clearRealtimeDeepTasksForTest();
  f.one.mockReset().mockResolvedValue({ messages: [], state: "IDLE" });
  f.execute.mockReset().mockResolvedValue(1);
  f.hydrateTeamMessages.mockReset().mockImplementation(async (_u, msgs) => msgs);
  f.askAssistantModel.mockReset().mockResolvedValue({
    text: "## 核心策划\n**第一阶段**：聚焦高毛利连衣裙清仓，目标提升动销率20%。\n**第二阶段**：联动会员复购活动。",
    schedules: [],
    tools: [],
    evidence: [],
    actions: [],
    memorySuggestions: [],
    jobIds: ["job-1"],
    citations: [],
  });
});

afterEach(() => {
  clearRealtimeDeepTasksForTest();
});

describe("realtime deep planning classifier and async coordinator", () => {
  it("detects deep planning and deliverable requests while excluding chat, negations, inquiries and commands", () => {
    expect(isDeepPlanningRequest("帮我深度策划双十二女装清仓活动方案")).toBe(true);
    expect(isDeepPlanningRequest("请做一份近30天经营归因和复盘PPT")).toBe(true);
    expect(isDeepPlanningRequest("给我写一份新品推广策略拆解Word文档")).toBe(true);

    expect(isDeepPlanningRequest("你好呀")).toBe(false);
    expect(isDeepPlanningRequest("不要帮我策划方案了")).toBe(false);
    expect(isDeepPlanningRequest("你能帮我策划活动方案吗")).toBe(false);
    expect(isDeepPlanningRequest("打开经营分析")).toBe(false);
    expect(isDeepPlanningRequest("同步聚水潭库存")).toBe(false);

    expect(shouldUseDeepPlan("看看本月趋势", "deep_plan")).toBe(true);
    expect(shouldUseDeepPlan("深度策划秋装活动方案", "standard")).toBe(false);
    expect(shouldUseDeepPlan("打开经营分析", "deep_plan")).toBe(false);
    expect(shouldUseDeepPlan("不用写策划方案了", "deep_plan")).toBe(false);
    expect(shouldUseDeepPlan("写一份冬季爆款营销策划案")).toBe(true);
  });

  it("formats concise spoken summaries without leaking internal provider names", () => {
    const summary = buildSpokenDeepPlanSummary(
      "# 方案总览\n- **策略一**：OpenRouter 数据驱动选品，提升转化率15%。\n- 策略二：会员分群触达。",
      1,
    );
    expect(summary).not.toMatch(/#|[*]{2}|OpenRouter/i);
    expect(summary).toContain("策略一");
    expect(summary).toContain("同时已为你排队生成交付文档");

    const plain = buildSpokenDeepPlanSummary("已完成核心结论分析。", 0);
    expect(plain).toContain("完整方案已保存到对话记录中。");
  });

  it("isolates tasks by account/session, notifies listeners on completion, and caps per-session concurrency", async () => {
    const sessionA = randomUUID();
    const sessionB = randomUUID();
    const events: unknown[] = [];
    const unsubscribe = subscribeRealtimeDeepTask(sessionA, (state) => {
      events.push(state);
    });

    const started = startRealtimeDeepPlan(actor("7"), {
      sessionId: sessionA,
      callId: "call-1",
      request: "帮我策划双十二清仓方案并生成文档",
      requestId: randomUUID(),
      includePersonalContext: false,
      includeMemory: false,
    });
    expect(started.deepTaskStatus).toBe("RUNNING");
    expect(started.deepTaskId).toBeTruthy();

    expect(listSessionDeepTasks("8", sessionA)).toHaveLength(0);
    expect(listSessionDeepTasks("7", sessionB)).toHaveLength(0);
    expect(listSessionDeepTasks("7", sessionA)).toHaveLength(1);

    await vi.waitFor(() => {
      expect(events).toHaveLength(1);
    });

    expect(f.askAssistantModel).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      expect.any(Array),
      null,
      expect.any(String),
      null,
      false,
      expect.objectContaining({ deepReasoning: true }),
    );
    expect(events[0]).toMatchObject({
      id: started.deepTaskId,
      status: "DONE",
      jobIds: ["job-1"],
    });
    expect((events[0] as { summary: string }).summary).toContain(
      "同时已为你排队生成交付文档",
    );

    unsubscribe();

    // 验证单会话并发上限为 3 个 RUNNING 任务
    f.askAssistantModel.mockImplementation(() => new Promise(() => {}));
    for (let i = 0; i < 3; i++) {
      const r = startRealtimeDeepPlan(actor("7"), {
        sessionId: sessionB,
        callId: `c-${i}`,
        request: "深度策划任务",
        requestId: randomUUID(),
        includePersonalContext: false,
        includeMemory: false,
      });
      expect(r.deepTaskStatus).toBe("RUNNING");
    }
    const capped = startRealtimeDeepPlan(actor("7"), {
      sessionId: sessionB,
      callId: "c-4",
      request: "深度策划任务4",
      requestId: randomUUID(),
      includePersonalContext: false,
      includeMemory: false,
    });
    expect(capped.deepTaskId).toBeUndefined();
    expect(capped.text).toContain("多个深度策划任务正在后台处理中");
  });
});
