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
    "a abbr address article aside audio b bdi bdo blockquote br button canvas caption cite code col colgroup " +
    "dd del details dfn dialog div dl dt em fieldset figcaption figure footer h1 h2 h3 h4 h5 h6 " +
    "header hgroup hr i img input ins kbd label legend li main mark meter nav ol optgroup option output " +
    "p picture pre progress q rp rt ruby s samp section select small source span strong style sub summary sup " +
    "table tbody td textarea tfoot th thead time tr u ul var video wbr"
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

/** 交互式安全沙箱专用 CSP：放行单文件内联 JS/Canvas/Audio，彻底阻断一切对外网络请求与嵌套外框 */
export const interactiveArtifactSandboxCsp =
  "default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' blob:; style-src 'unsafe-inline'; img-src data: blob:; media-src data: blob:; font-src data:; connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'";

export type ArtifactFrameBuildResult = {
  html: string;
  scripts: string[];
  mode: "interactive" | "static";
  bridgeToken: string;
};

/** 提取 HTML 中的可执行内联脚本片段（不含外链 src 与非 JS 数据块） */
function extractExecutableInlineScripts(code: string): string[] {
  const result: string[] = [];
  const regex = /<script(\b[^>]*)>([\s\S]*?)<\/script\s*>/gi;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(code)) !== null) {
    const attrs = match[1] || "";
    const body = (match[2] || "").trim();
    if (!body) continue;
    if (/\b(?:src|href|xlink:href)\s*=/i.test(attrs)) continue;
    const typeMatch = /\btype\s*=\s*["']([^"']+)["']/i.exec(attrs);
    if (typeMatch) {
      const normalized = typeMatch[1].trim().toLowerCase();
      if (
        normalized !== "text/javascript" &&
        normalized !== "application/javascript" &&
        normalized !== "text/ecmascript" &&
        normalized !== "application/ecmascript" &&
        normalized !== "module"
      ) {
        continue;
      }
    }
    result.push(body);
  }
  return result;
}

/** 剥离可能绕过安全策略或发起外部请求的标签与属性，确保沙箱 0 出站流量 */
function stripUnsafeExternalMarkup(rawHtml: string): string {
  return rawHtml
    // 移除产物自带的 CSP / refresh / base 标签，防止覆盖安全策略或劫持相对路径
    .replace(
      /<meta\b[^>]*\bhttp-equiv\s*=\s*["']?(?:content-security-policy|refresh)["']?[^>]*>/gi,
      "",
    )
    .replace(/<base\b[^>]*>/gi, "")
    // 移除嵌套外框与插件标签
    .replace(/<(?:iframe|object|embed|applet)\b[^>]*>[\s\S]*?<\/(?:iframe|object|embed|applet)\s*>/gi, "")
    .replace(/<(?:iframe|object|embed|applet)\b[^>]*\/?>/gi, "")
    // 移除所有指向外部 HTTP(S) 或协议相对地址的外链脚本与外链样式
    .replace(
      /<script\b[^>]*\bsrc\s*=\s*["']\s*(?:https?:|\/\/)[^"']*["'][^>]*>[\s\S]*?<\/script\s*>/gi,
      "",
    )
    .replace(/<link\b[^>]*\bhref\s*=\s*["']\s*(?:https?:|\/\/)[^"']*["'][^>]*\/?>/gi, "")
    // 剥离媒体或图片标签中指向外网的 src / href，避免触发无效网络请求或隐私泄露
    .replace(
      /(<(?:img|image|feimage|audio|video|source)\b[^>]*?)\s+(?:src|href|xlink:href)\s*=\s*["']\s*(?:https?:|\/\/)[^"']*["']/gi,
      "$1",
    );
}

/** 生成闭包隔离的沙箱运行时探针（捕获异常、探测首帧 Canvas 白屏、响应父窗口焦点与探活指令） */
function buildArtifactRuntimeBridgeScript(bridgeToken: string): string {
  const safeToken = JSON.stringify(bridgeToken);
  return `(function(g){
if(g.__XUTI_PREVIEW_BRIDGE__)return;
Object.defineProperty(g,"__XUTI_PREVIEW_BRIDGE__",{value:true,enumerable:false});
var TOKEN=${safeToken};
var postParent=g.parent&&g.parent!==g&&typeof g.parent.postMessage==="function"?g.parent.postMessage.bind(g.parent):null;
var errCount=0;
function emit(type,payload){
  if(!postParent)return;
  try{postParent({channel:"xuti-artifact-sandbox",token:TOKEN,type:type,payload:payload},"*");}catch(_e){}
}
function pushErr(info){
  if(errCount>=15)return;
  errCount+=1;
  emit("RUNTIME_ERROR",Object.assign({index:errCount},info));
}
g.addEventListener("error",function(ev){
  if(ev&&ev.target&&ev.target!==g){
    var t=ev.target.tagName||"RESOURCE";
    var s=ev.target.src||ev.target.href||"";
    pushErr({kind:"resource_error",message:"资源加载失败: <"+String(t).toLowerCase()+"> "+s});
    return;
  }
  pushErr({
    kind:"uncaught_error",
    message:(ev&&ev.message)||"脚本运行异常",
    lineno:(ev&&ev.lineno)||0,
    colno:(ev&&ev.colno)||0,
    stack:ev&&ev.error&&ev.error.stack?String(ev.error.stack).slice(0,900):""
  });
},true);
g.addEventListener("unhandledrejection",function(ev){
  var r=ev&&ev.reason;
  pushErr({
    kind:"unhandled_rejection",
    message:r instanceof Error?r.message:String(r||"未处理的 Promise 异常"),
    stack:r instanceof Error&&r.stack?String(r.stack).slice(0,900):""
  });
});
if(g.console&&typeof g.console.error==="function"){
  var rawErr=g.console.error.bind(g.console);
  g.console.error=function(){
    try{
      var msg=Array.prototype.slice.call(arguments).map(function(a){
        if(a instanceof Error)return a.message;
        return typeof a==="object"&&a!==null?JSON.stringify(a):String(a);
      }).join(" ").slice(0,500);
      pushErr({kind:"console_error",message:msg});
    }catch(_e){}
    return rawErr.apply(g.console,arguments);
  };
}
function probeCanvas(c){
  var r=c.getBoundingClientRect();
  var out={width:c.width,height:c.height,clientWidth:Math.round(r.width),clientHeight:Math.round(r.height),visible:r.width>=32&&r.height>=32,sampled:false,dominantRatio:1,uniqueColorBuckets:0,nonTransparentRatio:0,isBlankSuspected:true};
  if(!out.visible||c.width<=0||c.height<=0)return out;
  try{
    var p=document.createElement("canvas");p.width=32;p.height=32;
    var ctx=p.getContext("2d",{willReadFrequently:true});
    if(!ctx)return out;
    ctx.drawImage(c,0,0,32,32);
    var d=ctx.getImageData(0,0,32,32).data;
    var total=1024,nonAlpha=0,buckets=new Map();
    for(var i=0;i<d.length;i+=4){
      var a=d[i+3]>>4;if(a>0)nonAlpha+=1;
      var k=((d[i]>>4)<<12)|((d[i+1]>>4)<<8)|((d[i+2]>>4)<<4)|a;
      buckets.set(k,(buckets.get(k)||0)+1);
    }
    var maxC=0;buckets.forEach(function(v){if(v>maxC)maxC=v;});
    out.sampled=true;
    out.dominantRatio=Number((maxC/total).toFixed(4));
    out.uniqueColorBuckets=buckets.size;
    out.nonTransparentRatio=Number((nonAlpha/total).toFixed(4));
    out.isBlankSuspected=out.nonTransparentRatio<0.05||(out.dominantRatio>0.94&&out.uniqueColorBuckets<=3);
  }catch(_e){
    out.sampled=false;out.isBlankSuspected=false;
  }
  return out;
}
function runProbe(stage){
  var list=Array.prototype.slice.call(document.querySelectorAll("canvas")).map(probeCanvas);
  var hasCanvas=list.length>0;
  var allBlank=hasCanvas&&list.every(function(item){return item.isBlankSuspected;});
  var summary={stage:stage,hasCanvas:hasCanvas,canvasCount:list.length,canvases:list,allCanvasesBlank:allBlank,errorCount:errCount};
  emit("HEALTH_PROBE",summary);
  if(stage==="settled"&&allBlank)emit("CANVAS_BLANK_SUSPECTED",summary);
}
g.addEventListener("message",function(ev){
  var d=ev&&ev.data;
  if(!d||d.channel!=="xuti-artifact-host"||d.token!==TOKEN)return;
  if(d.type==="PING_HEALTH"){runProbe("manual");}
  else if(d.type==="FOCUS_SANDBOX"){
    try{
      g.focus();
      var c=document.querySelector("canvas");
      if(c){if(!c.hasAttribute("tabindex"))c.setAttribute("tabindex","0");c.focus();}
    }catch(_e){}
  }
});
emit("BRIDGE_READY",{readyState:document.readyState});
g.addEventListener("load",function(){
  setTimeout(function(){runProbe("initial");},350);
  setTimeout(function(){runProbe("settled");},1200);
});
})(window);`.replace(/<\/script>/gi, "<\\/script>");
}

function injectHeadPayload(html: string, headPayload: string): string {
  if (/<head(\s[^>]*)?>/i.test(html)) {
    return html.replace(/<head(\s[^>]*)?>/i, (match) => `${match}\n${headPayload}`);
  }
  if (/<html(\s[^>]*)?>/i.test(html)) {
    return html.replace(/<html(\s[^>]*)?>/i, (match) => `${match}\n<head>\n${headPayload}\n</head>`);
  }
  return `<!doctype html><html lang="zh-CN"><head>\n${headPayload}\n</head><body>\n${html}\n</body></html>`;
}

function createBridgeToken(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `bridge-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

/** 构造可供「新窗口独立运行」的安全离线 HTML（强制零外网 CSP，不含父子通信桥） */
export function buildStandaloneSafeHtml(rawCode: string): string {
  const cleaned = stripUnsafeExternalMarkup(rawCode);
  const headPayload =
    '<meta charset="utf-8">\n' +
    `<meta http-equiv="Content-Security-Policy" content="${interactiveArtifactSandboxCsp}">\n` +
    '<meta name="referrer" content="no-referrer">\n' +
    '<meta name="viewport" content="width=device-width, initial-scale=1">';
  return injectHeadPayload(cleaned, headPayload);
}

/**
 * 构造右侧预览面板渲染帧：
 * - 含内联 <script> / <canvas> / 内联交互事件的 HTML：进入不透明源交互安全沙箱（allow-scripts 无 allow-same-origin + 严格离线 CSP + Runtime Bridge 探活），原生支持 Canvas 游戏、键盘与 Web Audio；
 * - 纯静态 HTML / SVG：走严格标签白名单净化与 script-src 'none' 无脚本静态渲染。
 */
export function buildAgentArtifactFrame(
  analysis: AgentArtifactAnalysis,
): ArtifactFrameBuildResult | undefined {
  if (analysis.kind === "text") return undefined;

  const scripts =
    analysis.kind === "html" ? extractExecutableInlineScripts(analysis.code) : [];
  const hasInteractiveMarkup =
    analysis.kind === "html" &&
    (scripts.length > 0 ||
      /<canvas\b/i.test(analysis.code) ||
      /\son(?:click|keydown|keyup|mousedown|pointerdown|input|change|submit)\s*=/i.test(
        analysis.code,
      ));

  if (hasInteractiveMarkup) {
    const bridgeToken = createBridgeToken();
    const cleaned = stripUnsafeExternalMarkup(analysis.code);
    const bridgeScript = buildArtifactRuntimeBridgeScript(bridgeToken);
    const headPayload =
      '<meta charset="utf-8">\n' +
      `<meta http-equiv="Content-Security-Policy" content="${interactiveArtifactSandboxCsp}">\n` +
      '<meta name="referrer" content="no-referrer">\n' +
      '<meta name="viewport" content="width=device-width, initial-scale=1">\n' +
      `<script data-xuti-sandbox-bridge="true">\n${bridgeScript}\n</script>`;
    return {
      html: injectHeadPayload(cleaned, headPayload),
      scripts,
      mode: "interactive",
      bridgeToken,
    };
  }

  // 纯静态 HTML / SVG（在浏览器环境中走 DOM 严格白名单净化；非 DOM 单元测试环境做降级包装）
  if (typeof document === "undefined") {
    const cleaned = stripUnsafeExternalMarkup(analysis.code);
    const staticHead =
      '<meta charset="utf-8">\n' +
      "<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'\">\n" +
      '<meta name="referrer" content="no-referrer">\n' +
      '<meta name="viewport" content="width=device-width, initial-scale=1">';
    return {
      html: injectHeadPayload(cleaned, staticHead),
      scripts: [],
      mode: "static",
      bridgeToken: "",
    };
  }

  const template = document.createElement("template");
  template.innerHTML = analysis.code;
  sanitizeMarkup(template);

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
  return {
    html: `<!doctype html>${html.outerHTML}`,
    scripts: [],
    mode: "static",
    bridgeToken: "",
  };
}
