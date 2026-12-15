import type { AgentFile } from "../../../packages/contracts/src/assistant-agent.js";

export const maxAgentArtifactPreviewBytes = 2 * 1024 * 1024;

export type ArtifactPreviewKind =
  | "html"
  | "svg"
  | "image"
  | "video"
  | "audio"
  | "pdf"
  | "spreadsheet"
  | "document"
  | "archive"
  | "software"
  | "binary";

export const artifactPreviewKindLabels: Record<ArtifactPreviewKind, string> = {
  html: "HTML 网页",
  svg: "矢量图形",
  image: "图片",
  video: "视频",
  audio: "音频",
  pdf: "PDF 文档",
  spreadsheet: "电子表格",
  document: "文档",
  archive: "压缩包",
  software: "软件安装包",
  binary: "文件",
};

type AgentArtifactAnalysis = {
  kind: "html" | "svg" | "text";
  code: string;
};

function baseMime(mime: string): string {
  return mime.split(";")[0].trim().toLowerCase();
}

/** 按文件名后缀与 MIME 精确判定右侧交付物预览器类型 */
export function classifyArtifactPreviewKind(
  file: Pick<AgentFile, "name" | "mime">,
): ArtifactPreviewKind {
  const mime = baseMime(file.mime || "");
  const name = (file.name || "").toLowerCase();
  if (mime === "text/html" || /\.html?$/i.test(name)) return "html";
  if (mime === "image/svg+xml" || /\.svg$/i.test(name)) return "svg";
  if (
    mime.startsWith("image/") ||
    /\.(?:png|jpe?g|webp|gif|bmp|avif)$/i.test(name)
  ) {
    return "image";
  }
  if (mime.startsWith("video/") || /\.(?:mp4|mov|webm|mkv)$/i.test(name)) {
    return "video";
  }
  if (
    mime.startsWith("audio/") ||
    /\.(?:mp3|wav|m4a|ogg|flac|aac)$/i.test(name)
  ) {
    return "audio";
  }
  if (mime === "application/pdf" || /\.pdf$/i.test(name)) return "pdf";
  if (
    mime.includes("spreadsheetml") ||
    mime === "text/csv" ||
    /\.(?:xlsx|xls|csv)$/i.test(name)
  ) {
    return "spreadsheet";
  }
  if (
    mime.includes("zip") ||
    mime.includes("rar") ||
    mime.includes("7z") ||
    mime.includes("tar") ||
    mime.includes("gzip") ||
    /\.(?:zip|rar|7z|tar|gz|tgz)$/i.test(name)
  ) {
    return "archive";
  }
  if (
    mime.includes("portable-executable") ||
    mime.includes("x-msi") ||
    mime.includes("diskimage") ||
    mime.includes("android.package-archive") ||
    mime.includes("debian.binary-package") ||
    /\.(?:exe|msi|dmg|apk|pkg|deb|rpm|cmd|bat|ps1|sh)$/i.test(name)
  ) {
    return "software";
  }
  if (
    mime.startsWith("text/") ||
    mime === "application/json" ||
    mime.includes("wordprocessingml") ||
    mime.includes("presentationml") ||
    /\.(?:docx|pptx|md|txt|json|srt|xml|log|yaml|yml)$/i.test(name)
  ) {
    return "document";
  }
  return "binary";
}

/** 所有有效交付文件（文档/HTML/图片/视频/音频/软件/压缩包）均支持点击在右侧面板展开预览 */
export function canPreviewAgentArtifact(file: AgentFile): boolean {
  return Boolean(file && file.size > 0);
}

export type InlineVisualArtifact = {
  id: string;
  title: string;
  kind: "html" | "svg";
  code: string;
  byteSize: number;
};

/**
 * 从小序回复正文中自动识别并剥离大段 HTML / SVG 代码块，
 * 将其转为右侧面板可一键渲染查看的交付卡，避免几百行代码在对话流中刷屏。
 */
export function extractInlineVisualArtifacts(
  messageId: string,
  text: string,
): { cleanText: string; artifacts: InlineVisualArtifact[] } {
  if (!text || text.length < 160) return { cleanText: text, artifacts: [] };
  const artifacts: InlineVisualArtifact[] = [];
  let idx = 0;

  const makeArtifact = (kind: "html" | "svg", rawCode: string) => {
    const code = rawCode.trim();
    const titleMatch =
      kind === "html"
        ? /<title[^>]*>([^<]{1,80})<\/title>/i.exec(code) ??
          /<h1[^>]*>([^<]{1,80})<\/h1>/i.exec(code)
        : /<title[^>]*>([^<]{1,80})<\/title>/i.exec(code);
    const titleBase =
      titleMatch?.[1]?.replace(/\s+/g, " ").trim() ||
      (kind === "html" ? "HTML 可视化页面" : "SVG 矢量图形");
    idx += 1;
    const ext = kind === "html" ? ".html" : ".svg";
    const artifact: InlineVisualArtifact = {
      id: `inline:${messageId}:${idx}`,
      title: titleBase.endsWith(ext) ? titleBase : `${titleBase}${ext}`,
      kind,
      code,
      byteSize: new TextEncoder().encode(code).byteLength,
    };
    artifacts.push(artifact);
    return artifact;
  };

  // 1. 匹配围栏代码块 ```html ... ``` 或 ```svg ... ```（至少 160 字符或含完整根标签）
  let cleanText = text.replace(
    /```[ \t]*(html?|svg)[ \t]*\r?\n([\s\S]*?)```/gi,
    (full, lang: string, body: string) => {
      const normalized = body.trim();
      const isSvg = /^svg$/i.test(lang) || /^<svg[\s>]/i.test(normalized);
      const isHtml =
        /^html?$/i.test(lang) &&
        (normalized.length >= 160 ||
          /<!doctype\s+html|<html[\s>]|<body[\s>]|<div[\s>]/i.test(normalized));
      if (!isSvg && !isHtml) return full;
      makeArtifact(isSvg ? "svg" : "html", normalized);
      return "";
    },
  );

  // 2. 若未加围栏但直接裸输出完整 <!DOCTYPE html>...</html> 或 <svg>...</svg>
  if (artifacts.length === 0) {
    cleanText = cleanText.replace(
      /(<!doctype\s+html[\s\S]*?<\/html\s*>|<html[\s>][\s\S]*?<\/html\s*>|<svg[\s>][\s\S]*?<\/svg\s*>)/gi,
      (full) => {
        if (full.length < 160) return full;
        const isSvg = /^<svg[\s>]/i.test(full.trimStart());
        makeArtifact(isSvg ? "svg" : "html", full);
        return "";
      },
    );
  }

  cleanText = cleanText.replace(/\n{3,}/g, "\n\n").trim();
  return { cleanText, artifacts };
}

function markupKind(
  code: string,
  allowHtmlFragment = false,
): "html" | "svg" | undefined {
  const start = code
    .trimStart()
    .replace(/^(?:\s*(?:<\?xml\b[^?]*\?>|<!--[\s\S]*?-->))+/i, "")
    .trimStart();
  if (/^<svg[\s/>]/i.test(start)) return "svg";
  if (/^<!doctype\s+html[\s>]/i.test(start)) return "html";
  if (
    /^<html[\s>]/i.test(start) &&
    /<(?:head|body)[\s>]|<\/html\s*>/i.test(start)
  )
    return "html";
  const leadingTag = allowHtmlFragment
    ? /^<([a-z][a-z0-9]*)[\s/>]/i.exec(start)?.[1].toLowerCase()
    : undefined;
  if (
    leadingTag &&
    (htmlTags.has(leadingTag) || ["html", "head", "body"].includes(leadingTag))
  )
    return "html";
}

export function analyzeAgentArtifact(
  source: string,
  mime = "",
): AgentArtifactAnalysis {
  const kind = markupKind(source, baseMime(mime) === "text/html");
  if (kind) return { kind, code: source };

  // Legacy document jobs prepend the section heading to generated source.
  const documentStart = source.search(
    /(?:^|\n)[\t ]*(?:<!doctype\s+html\b|<html[\s>]|<svg[\s>])/i,
  );
  const documentSource =
    documentStart < 0 ? "" : source.slice(documentStart).trim();
  const documentKind = markupKind(documentSource);
  if (
    documentKind &&
    (documentKind === "svg" ? /<\/svg\s*>$/i : /<\/html\s*>$/i).test(
      documentSource,
    )
  )
    return { kind: documentKind, code: documentSource };

  const lines = source.split(/\r?\n/);
  const fencePattern = /^[\t ]*(```|~~~)[\t ]*(html?|svg)[\t ]*$/i;
  const opening = lines.findIndex((line) => fencePattern.test(line));
  if (opening >= 0) {
    const [, fence, language] = lines[opening].match(fencePattern)!;
    const closing = lines.findIndex(
      (line, i) => i > opening && line.trim() === fence,
    );
    if (closing > opening) {
      const code = lines.slice(opening + 1, closing).join("\n");
      const kind = markupKind(code, /^html?$/i.test(language));
      if (kind) return { kind, code };
    }
  }

  return { kind: "text", code: source };
}

const htmlNamespace = "http://www.w3.org/1999/xhtml";
const svgNamespace = "http://www.w3.org/2000/svg";
const htmlTags = new Set(
  (
    "a abbr address article aside b bdi bdo blockquote br button caption cite code col colgroup " +
    "dd del details dfn dialog div dl dt em fieldset figcaption figure footer h1 h2 h3 h4 h5 h6 " +
    "header hgroup hr i img input ins kbd label legend li main mark meter nav ol optgroup option output " +
    "p picture pre progress q rp rt ruby s samp section select small span strong style sub summary sup " +
    "table tbody td textarea tfoot th thead time tr u ul var wbr"
  ).split(" "),
);
const svgTags = new Set(
  (
    "a animate animatemotion animatetransform circle clippath defs desc ellipse feblend fecolormatrix " +
    "fecomponenttransfer fecomposite feconvolvematrix fediffuselighting fedisplacementmap fedistantlight " +
    "fedropshadow feflood fefunca fefuncb fefuncg fefuncr fegaussianblur feimage femerge femergenode " +
    "femorphology feoffset fepointlight fespecularlighting fespotlight fetile feturbulence filter g image " +
    "line lineargradient marker mask mpath path pattern polygon polyline radialgradient rect set stop style " +
    "svg switch symbol text textpath title tspan use view"
  ).split(" "),
);
const htmlAttributes = new Set(
  (
    "alt checked class cols colspan datetime dir disabled for height hidden id lang max maxlength min minlength " +
    "multiple name open placeholder readonly role rows rowspan scope selected start step style tabindex title type value width"
  ).split(" "),
);
const wrapperAttributes = ["class", "dir", "id", "lang", "style", "title"];
const svgReferenceTags = new Set(
  "animate animatemotion animatetransform feimage image lineargradient mpath pattern radialgradient set textpath use".split(
    " ",
  ),
);
const svgAnimatedAttributes = new Set(
  (
    "alignment-baseline color cx cy d dx dy display fill fill-opacity font-size fx fy gradienttransform height " +
    "marker-height marker-width offset opacity pathlength points r rotate rx ry scale stop-color stop-opacity " +
    "stroke stroke-dasharray stroke-dashoffset stroke-opacity stroke-width text-anchor transform viewbox visibility " +
    "width x x1 x2 y y1 y2"
  ).split(" "),
);
const svgBlockedAttributes = new Set(
  "action autofocus background download formaction is nonce ping poster src srcdoc srcset target xml:base".split(
    " ",
  ),
);
const localFragment = /^#[^\s"'<>#]+$/;
const embeddedImage =
  /^data:image\/(?:avif|gif|jpeg|png|svg\+xml|webp)(?:;[^,]*)?,/i;

function allowedAttribute(
  element: Element,
  tag: string,
  attribute: Attr,
): boolean {
  const name = attribute.name.toLowerCase();
  if (name.startsWith("on")) return false;
  if (element.namespaceURI === htmlNamespace) {
    if (name === "src")
      return tag === "img" && embeddedImage.test(attribute.value);
    if (
      name === "type" &&
      tag === "input" &&
      attribute.value.toLowerCase() === "file"
    )
      return false;
    return (
      htmlAttributes.has(name) ||
      name.startsWith("aria-") ||
      name.startsWith("data-")
    );
  }

  if (name === "href" || name === "xlink:href")
    return (
      svgReferenceTags.has(tag) &&
      (localFragment.test(attribute.value) ||
        (["feimage", "image"].includes(tag) &&
          embeddedImage.test(attribute.value)))
    );
  return !svgBlockedAttributes.has(name);
}

function sanitizeMarkup(template: HTMLTemplateElement): void {
  for (const element of template.content.querySelectorAll("*")) {
    const tag = element.localName.toLowerCase();
    const namespace = element.namespaceURI;
    const tags = namespace === htmlNamespace ? htmlTags : svgTags;
    if (
      (namespace !== htmlNamespace && namespace !== svgNamespace) ||
      !tags.has(tag)
    ) {
      element.remove();
      continue;
    }

    if (
      namespace === svgNamespace &&
      (tag.startsWith("animate") || tag === "set")
    ) {
      const attribute = element.getAttribute("attributeName")?.toLowerCase();
      if (
        tag === "animatemotion"
          ? attribute !== undefined
          : tag === "animatetransform"
            ? attribute !== "transform"
            : !attribute || !svgAnimatedAttributes.has(attribute)
      ) {
        element.remove();
        continue;
      }
    }

    for (const attribute of Array.from(element.attributes)) {
      if (!allowedAttribute(element, tag, attribute))
        element.removeAttributeNode(attribute);
    }
  }
}

function retainWrapperAttributes(
  template: HTMLTemplateElement,
  code: string,
  wrapper: HTMLElement,
): void {
  const name = wrapper.localName;
  const start = code.match(
    new RegExp(`<${name}(?=\\s|>)((?:[^"'><]|"[^"]*"|'[^']*')*)>`, "i"),
  );
  if (!start?.[1]) return;
  template.innerHTML = `<div${start[1]}></div>`;
  const parsed = template.content.firstElementChild;
  for (const attribute of wrapperAttributes) {
    const value = parsed?.getAttribute(attribute);
    if (value != null) wrapper.setAttribute(attribute, value);
  }
}

export function buildAgentArtifactFrame(analysis: AgentArtifactAnalysis) {
  if (analysis.kind === "text") return undefined;

  const template = document.createElement("template");
  template.innerHTML = analysis.code;
  const scripts = Array.from(template.content.querySelectorAll("script"))
    .filter((script) => {
      const type = script.getAttribute("type")?.trim().toLowerCase();
      return (
        !(
          script.hasAttribute("src") ||
          script.hasAttribute("href") ||
          script.hasAttribute("xlink:href")
        ) &&
        (!type ||
          /^(?:text|application)\/(?:javascript|ecmascript)$/.test(type))
      );
    })
    .map((script) => script.textContent ?? "")
    .filter((source) => source.trim());
  sanitizeMarkup(template);

  // Assemble the output in the template's inert document as well.
  const inertDocument = template.content.ownerDocument;
  const html = inertDocument.createElement("html");
  const head = inertDocument.createElement("head");
  const body = inertDocument.createElement("body");
  head.innerHTML =
    '<meta charset="utf-8">' +
    "<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'\">" +
    '<meta name="referrer" content="no-referrer">' +
    '<meta name="viewport" content="width=device-width, initial-scale=1">' +
    (analysis.kind === "svg"
      ? "<style>body > svg:only-child { max-width: 100%; height: auto }</style>"
      : "");
  body.append(template.content);
  if (analysis.kind === "html") {
    retainWrapperAttributes(template, analysis.code, html);
    retainWrapperAttributes(template, analysis.code, body);
  }
  html.append(head, body);
  // Scripts stay separate from the iframe and run through the worker.
  return { html: `<!doctype html>${html.outerHTML}`, scripts };
}
