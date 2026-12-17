import { describe, expect, it } from "vitest";
import { parseAssistantMarkdown } from "../../apps/web/src/assistant-markdown.js";

describe("parseAssistantMarkdown", () => {
  it("parses Chinese-adjacent bold markers, inline code, links, lists and quotes safely", () => {
    const blocks = parseAssistantMarkdown(
      [
        "截至 2026 年 12 月 17 日，我还没查到主流 AI 厂商官宣将在 **2027 年 1 月正式发布**的新模型。",
        "",
        "### 核心结论",
        "- 支持 `行内代码` 与 [官方公告](https://example.com/news)",
        "- 过滤不安全协议 [忽略](javascript:alert(1))",
        "> 提示：以上基于公开检索",
      ].join("\n"),
    );

    expect(blocks[0]).toEqual({
      kind: "paragraph",
      lines: [
        [
          {
            kind: "text",
            text: "截至 2026 年 12 月 17 日，我还没查到主流 AI 厂商官宣将在 ",
          },
          { kind: "bold", text: "2027 年 1 月正式发布" },
          { kind: "text", text: "的新模型。" },
        ],
      ],
    });
    expect(blocks[1]).toMatchObject({ kind: "heading", level: 3 });
    expect(blocks[2]).toMatchObject({ kind: "list", ordered: false });
    if (blocks[2].kind === "list") {
      expect(blocks[2].items[0]).toContainEqual({
        kind: "link",
        text: "官方公告",
        href: "https://example.com/news",
      });
      expect(blocks[2].items[1].some((n) => n.kind === "link")).toBe(false);
    }
    expect(blocks[3]).toMatchObject({ kind: "quote" });
  });
});
