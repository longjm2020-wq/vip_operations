import { describe, expect, it } from "vitest";
import { excerpts } from "../../apps/web/src/subscription-material.js";

describe("subscription material", () => {
  it("keeps a late matching passage and bounds the combined payload", () => {
    const payload = excerpts([
      { name: "库存.csv", kind: "正文", text: "普通款".repeat(60000) + "冬装库存 103", images: [] },
      { name: "采购.pdf", kind: "PDF 文字", text: "春季".repeat(70000) + "冬装采购 200", images: [] },
    ], "冬装采购");
    expect(payload.length).toBeLessThanOrEqual(48000);
    expect(payload).toContain("仅提供部分片段");
    expect(payload).toContain("冬装库存 103");
    expect(payload).toContain("冬装采购 200");
  });
  it("keeps image bytes out of the document text", () => {
    expect(excerpts([{ name: "detail.jpg", kind: "图片", text: "", images: ["test"] }], "inspect")).toBe("");
  });
});
