import { describe, expect, it } from "vitest";
import {
  GEMINI_DECISION_MODEL,
  buildTeamRoutingQuestions,
  resolveTeamRoutingFromAnswers,
} from "../../apps/api/src/modules/workspace/decision-router.js";
import { compressOldToolMessages } from "../../apps/api/src/modules/workspace/token-actuary.js";

describe("gemini-decision-2 model routing & actuary visual folding", () => {
  it("uses gemini-decision-2 as the active decision router model", () => {
    expect(GEMINI_DECISION_MODEL).toBe("gemini-decision-2");
  });

  it("builds valid Decisions API v1beta questions schema", () => {
    const q = buildTeamRoutingQuestions();
    expect(q.needs_vision.type).toBe("noul");
    expect(q.task_tier.type).toBe("choice");
    expect(q.rework_risk.type).toBe("score");
    expect(Array.isArray(q.rework_risk.criteria)).toBe(true);
    expect(q.rework_risk.criteria).toHaveLength(3);
    expect(Object.keys(q.task_tier.criteria)).toEqual([
      "fast",
      "standard",
      "strong",
    ]);
  });

  it("upgrades fast -> standard when vision is required", () => {
    const res = resolveTeamRoutingFromAnswers(
      {
        needs_vision: { noul: 0.92, confidence: 0.92 },
        task_tier: { choice: "fast", confidence: 0.88 },
        delivery_priority: { choice: "speed_first", confidence: 0.8 },
        rework_risk: { score: 0.5, confidence: 0.7 },
        media_tier: { choice: "none", confidence: 0.95 },
      },
      { vision: false, latencyMs: 180 },
    );
    expect(res.needsVision).toBe(true);
    expect(res.desiredTier).toBe("standard");
    expect(res.guardrailNotes.some((n) => n.includes("多模态约束"))).toBe(true);
  });

  it("upgrades low-confidence fast decisions safely to standard", () => {
    const res = resolveTeamRoutingFromAnswers({
      needs_vision: { noul: 0.05, confidence: 0.95 },
      task_tier: { choice: "fast", confidence: 0.51 },
      delivery_priority: { choice: "speed_first", confidence: 0.75 },
      rework_risk: { score: 0.8, confidence: 0.6 },
      media_tier: { choice: "none", confidence: 0.95 },
    });
    expect(res.desiredTier).toBe("standard");
    expect(res.guardrailNotes.some((n) => n.includes("低置信兜底"))).toBe(true);
  });

  it("upgrades high-risk quality_first tasks to strong flagship", () => {
    const res = resolveTeamRoutingFromAnswers({
      needs_vision: { noul: 0.85, confidence: 0.85 },
      task_tier: { choice: "standard", confidence: 0.76 },
      delivery_priority: { choice: "quality_first", confidence: 0.92 },
      rework_risk: { score: 1.65, confidence: 0.81 },
      media_tier: { choice: "commercial_final", confidence: 0.9 },
    });
    expect(res.desiredTier).toBe("strong");
    expect(res.reason).toContain("Gemini Decision 2 智能编排");
  });

  it("calms down overkill strong -> standard on cost_first low-risk tasks", () => {
    const res = resolveTeamRoutingFromAnswers({
      needs_vision: { noul: 0.1, confidence: 0.9 },
      task_tier: { choice: "strong", confidence: 0.74 },
      delivery_priority: { choice: "cost_first", confidence: 0.91 },
      rework_risk: { score: 0.85, confidence: 0.72 },
      media_tier: { choice: "draft_preview", confidence: 0.88 },
    });
    expect(res.desiredTier).toBe("standard");
    expect(res.guardrailNotes.some((n) => n.includes("性价比护栏"))).toBe(true);
  });

  it("folds historical image_url blocks in older user messages during multi-round tool loops", () => {
    const messages: Array<Record<string, unknown>> = [
      {
        role: "user",
        content: [
          { type: "text", text: "参考图 fileId=f1" },
          { type: "image_url", image_url: { url: "data:image/jpeg;base64," + "A".repeat(4000) } },
        ],
      },
      { role: "tool", content: JSON.stringify({ ok: true, step: 1 }) },
      { role: "tool", content: JSON.stringify({ ok: true, step: 2 }) },
      { role: "tool", content: JSON.stringify({ ok: true, step: 3 }) },
    ];
    const folded = compressOldToolMessages(messages);
    expect(folded.foldedCount).toBe(1);
    expect(folded.savedChars).toBeGreaterThan(3000);
    const parts = messages[0].content as Array<Record<string, unknown>>;
    expect(parts[0]).toEqual({ type: "text", text: "参考图 fileId=f1" });
    expect(parts[1].type).toBe("text");
    expect(String(parts[1].text)).toContain("历史视觉图片已由前期轮次审阅");
  });
});
