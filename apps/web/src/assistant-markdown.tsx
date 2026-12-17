import { Fragment, type ReactNode } from "react";

type InlineNode =
  | { kind: "text"; text: string }
  | { kind: "bold"; text: string }
  | { kind: "code"; text: string }
  | { kind: "link"; text: string; href: string };

type BlockNode =
  | { kind: "heading"; level: 1 | 2 | 3 | 4; lines: InlineNode[][] }
  | { kind: "list"; ordered: boolean; items: InlineNode[][] }
  | { kind: "quote"; lines: InlineNode[][] }
  | { kind: "code"; lang?: string; text: string }
  | { kind: "hr" }
  | { kind: "paragraph"; lines: InlineNode[][] };

const SAFE_LINK_RE = /^https?:\/\/[^\s<>"]+$/i;

/** 解析行内粗体、行内代码与安全 HTTPS 链接（支持中文字符直接紧邻 **...**）。 */
function parseInline(text: string): InlineNode[] {
  const out: InlineNode[] = [];
  const re =
    /(\*\*[^*\n]+?\*\*|`[^`\n]+?`|\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\))/g;
  let last = 0;
  for (const match of text.matchAll(re)) {
    const idx = match.index ?? 0;
    if (idx > last) {
      out.push({ kind: "text", text: text.slice(last, idx) });
    }
    const token = match[0];
    if (token.startsWith("**") && token.endsWith("**") && token.length > 4) {
      out.push({ kind: "bold", text: token.slice(2, -2) });
    } else if (token.startsWith("`") && token.endsWith("`") && token.length > 2) {
      out.push({ kind: "code", text: token.slice(1, -1) });
    } else if (match[2] && match[3] && SAFE_LINK_RE.test(match[3])) {
      out.push({ kind: "link", text: match[2], href: match[3] });
    } else {
      out.push({ kind: "text", text: token });
    }
    last = idx + token.length;
  }
  if (last < text.length) {
    out.push({ kind: "text", text: text.slice(last) });
  }
  return out;
}

/** 将小序回复解析为轻量结构化块，保留普通段落单换行，避免使用 innerHTML。 */
export function parseAssistantMarkdown(source: string): BlockNode[] {
  const blocks: BlockNode[] = [];
  const lines = source.replace(/\r\n?/g, "\n").split("\n");
  let paragraph: string[] = [];

  const flushParagraph = () => {
    if (!paragraph.length) return;
    blocks.push({
      kind: "paragraph",
      lines: paragraph.map((line) => parseInline(line)),
    });
    paragraph = [];
  };

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const trimmed = raw.trim();

    if (trimmed.startsWith("```")) {
      flushParagraph();
      const lang = trimmed.slice(3).trim() || undefined;
      const codeLines: string[] = [];
      while (++i < lines.length && !lines[i].trim().startsWith("```")) {
        codeLines.push(lines[i]);
      }
      blocks.push({ kind: "code", lang, text: codeLines.join("\n") });
      continue;
    }

    if (!trimmed) {
      flushParagraph();
      continue;
    }

    if (/^(?:-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      flushParagraph();
      blocks.push({ kind: "hr" });
      continue;
    }

    const heading = /^(#{1,4})\s+(.+)$/.exec(trimmed);
    if (heading) {
      flushParagraph();
      blocks.push({
        kind: "heading",
        level: heading[1].length as 1 | 2 | 3 | 4,
        lines: [parseInline(heading[2])],
      });
      continue;
    }

    const listMatch = /^(?:([-*+•])|(\d+)[.)])\s+(.+)$/.exec(trimmed);
    if (listMatch) {
      flushParagraph();
      const ordered = Boolean(listMatch[2]);
      const itemNodes = parseInline(listMatch[3]);
      const prev = blocks[blocks.length - 1];
      if (prev && prev.kind === "list" && prev.ordered === ordered) {
        prev.items.push(itemNodes);
      } else {
        blocks.push({ kind: "list", ordered, items: [itemNodes] });
      }
      continue;
    }

    if (trimmed.startsWith(">")) {
      flushParagraph();
      const quoteNodes = parseInline(trimmed.replace(/^>\s?/, ""));
      const prev = blocks[blocks.length - 1];
      if (prev && prev.kind === "quote") {
        prev.lines.push(quoteNodes);
      } else {
        blocks.push({ kind: "quote", lines: [quoteNodes] });
      }
      continue;
    }

    paragraph.push(raw);
  }

  flushParagraph();
  return blocks;
}

function renderInlineNodes(nodes: InlineNode[]): ReactNode {
  return nodes.map((node, idx) => {
    switch (node.kind) {
      case "bold":
        return <strong key={idx}>{node.text}</strong>;
      case "code":
        return <code key={idx}>{node.text}</code>;
      case "link":
        return (
          <a
            key={idx}
            href={node.href}
            target="_blank"
            rel="noopener noreferrer"
          >
            {node.text}
          </a>
        );
      default:
        return <Fragment key={idx}>{node.text}</Fragment>;
    }
  });
}

function renderLines(lines: InlineNode[][]): ReactNode {
  return lines.map((nodes, idx) => (
    <Fragment key={idx}>
      {idx > 0 && <br />}
      {renderInlineNodes(nodes)}
    </Fragment>
  ));
}

/**
 * 小序回复安全 Markdown 渲染器：
 * 纯 React 渲染粗体、行内代码、链接、列表、引用与代码块，支持流式输出期间平滑排版。
 */
export function AssistantMarkdownText({
  text,
  trailing,
}: {
  text: string;
  trailing?: ReactNode;
}) {
  if (!text) return trailing ? <>{trailing}</> : null;
  const blocks = parseAssistantMarkdown(text);
  if (!blocks.length) return <>{text}{trailing}</>;

  return (
    <div className="assistant-md">
      {blocks.map((block, index) => {
        const isLast = index === blocks.length - 1;
        switch (block.kind) {
          case "heading": {
            const Tag = `h${Math.min(block.level + 2, 6)}` as
              | "h3"
              | "h4"
              | "h5"
              | "h6";
            return (
              <Tag key={index} className="assistant-md-heading">
                {renderLines(block.lines)}
                {isLast ? trailing : null}
              </Tag>
            );
          }
          case "list": {
            const ListTag = block.ordered ? "ol" : "ul";
            return (
              <ListTag key={index} className="assistant-md-list">
                {block.items.map((item, j) => (
                  <li key={j}>
                    {renderInlineNodes(item)}
                    {isLast && j === block.items.length - 1 ? trailing : null}
                  </li>
                ))}
              </ListTag>
            );
          }
          case "quote":
            return (
              <blockquote key={index} className="assistant-md-quote">
                {renderLines(block.lines)}
                {isLast ? trailing : null}
              </blockquote>
            );
          case "code":
            return (
              <pre key={index} className="assistant-md-code">
                <code>{block.text}</code>
                {isLast ? trailing : null}
              </pre>
            );
          case "hr":
            return (
              <Fragment key={index}>
                <hr className="assistant-md-hr" />
                {isLast ? trailing : null}
              </Fragment>
            );
          default:
            return (
              <p key={index} className="assistant-md-p">
                {renderLines(block.lines)}
                {isLast ? trailing : null}
              </p>
            );
        }
      })}
    </div>
  );
}
