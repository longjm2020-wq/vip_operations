import { parseVoiceCommand } from "./assistant-voice-commands.js";

export type AssistantWebCommand = { url: string; title: string };
export type AssistantWebOpenResult =
  "opened" | "requested" | "blocked" | "pending" | "embedded";
export type AssistantWebsiteRequest = {
  name: string;
  destination?: AssistantWebCommand;
};

const websites: Record<string, AssistantWebCommand> = {
  百度: { url: "https://www.baidu.com/", title: "百度" },
  必应: { url: "https://www.bing.com/", title: "必应" },
  谷歌: { url: "https://www.google.com/", title: "谷歌" },
  google: { url: "https://www.google.com/", title: "Google" },
  github: { url: "https://github.com/", title: "GitHub" },
  腾讯网: { url: "https://www.qq.com/", title: "腾讯网" },
  腾讯: { url: "https://www.qq.com/", title: "腾讯网" },
  知乎: { url: "https://www.zhihu.com/", title: "知乎" },
  微博: { url: "https://weibo.com/", title: "微博" },
  小红书: { url: "https://www.xiaohongshu.com/", title: "小红书" },
  抖音: { url: "https://www.douyin.com/", title: "抖音" },
  b站: { url: "https://www.bilibili.com/", title: "哔哩哔哩" },
  bilibili: { url: "https://www.bilibili.com/", title: "哔哩哔哩" },
  哔哩哔哩: { url: "https://www.bilibili.com/", title: "哔哩哔哩" },
  淘宝: { url: "https://www.taobao.com/", title: "淘宝" },
  京东: { url: "https://www.jd.com/", title: "京东" },
  唯品会: { url: "https://www.vip.com/", title: "唯品会" },
  "1688": { url: "https://www.1688.com/", title: "1688" },
  拼多多: { url: "https://www.pinduoduo.com/", title: "拼多多" },
  "163邮箱": { url: "https://mail.163.com/", title: "网易 163 邮箱" },
  网易邮箱: { url: "https://mail.163.com/", title: "网易邮箱" },
  qq邮箱: { url: "https://mail.qq.com/", title: "QQ 邮箱" },
};

/** Web navigation only: never accept local files, executable schemes or credentials. */
export function assistantWebsiteUrl(value: string): string | undefined {
  if (
    !value ||
    value.length > 2048 ||
    /[\s\u0000-\u001f\u007f\\<>"'`，。！？；]/u.test(value)
  )
    return;
  try {
    const url = new URL(value.includes("://") ? value : `https://${value}`);
    if (
      url.protocol !== "https:" ||
      url.username ||
      url.password ||
      !/^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z](?:[a-z0-9-]*[a-z0-9])?$/i.test(
        url.hostname,
      )
    )
      return;
    return url.href;
  } catch {
    return;
  }
}

// Match only the user's complete, explicit command, never model output or a quoted link.
function openingTarget(text: string) {
  const command = text
    .trim()
    .replace(/^小序[，,、\s]*/, "")
    .replace(/^(?:请|麻烦)?(?:帮我|替我)?(?:现在|马上)?/, "");
  const match =
    /^(?:用浏览器)?(?:直接)?(?:打开|访问|前往)(?:一下)?(?:网页|网站|网址)?\s*(.+)$/.exec(
      command,
    );
  return match?.[1].trim();
}

export function parseAssistantWebCommand(
  text: string,
): AssistantWebCommand | undefined {
  const target = openingTarget(text);
  if (!target) return;
  const name = target
    .replace(/[。.!！]+$/, "")
    .replace(/(?:首页|网站|网页)?(?:一下|吧)?$/, "")
    .toLowerCase();
  const named = Object.hasOwn(websites, name) ? websites[name] : undefined;
  if (named) return { ...named };
  // A URL must be written explicitly; Chinese prose after a domain is not a URL.
  if (
    !/^(?:https:\/\/)?[a-z0-9.-]+(?::\d+)?(?:[/?#][^\u4e00-\u9fff]*)?$/i.test(
      target,
    )
  )
    return;
  const url = assistantWebsiteUrl(target);
  if (url) return { url, title: new URL(url).hostname };
}

/** A name is a request to resolve a website, never permission to invent a destination. */
export function parseAssistantWebsiteRequest(
  text: string,
): AssistantWebsiteRequest | undefined {
  const destination = parseAssistantWebCommand(text);
  if (destination) return { name: destination.title, destination };
  if (parseVoiceCommand(text)) return;
  const name = openingTarget(text)
    ?.replace(/[。.!！]+$/, "")
    .replace(/(?:一下|吧)$/, "")
    .trim();
  if (!name || !/^[\p{Script=Han}A-Za-z0-9·&+（）() -]{2,60}$/u.test(name))
    return;
  if (
    /不要|别打开|是否|怎么|如何|为什么|能否|可以|请问|然后|并|以及|或者|还是|搜索|查找|删除|登录|登陆|付款|发给|发送|下载|安装|执行|运行/.test(
      name,
    ) ||
    /[吗呢么]$/.test(name)
  )
    return;
  if (
    /^(?:我的|这个|那个|当前)|(?:文件|应用|程序|客户端|浏览器|窗口|终端|命令|设置|日程|待办|备忘)$/.test(
      name,
    )
  )
    return;
  if (/^(?:constructor|prototype|__proto__)$/i.test(name)) return;
  return { name };
}

export function assistantWebOpenText(
  command: AssistantWebCommand,
  result?: AssistantWebOpenResult,
) {
  if (result === "embedded")
    return `已在右侧浏览器中打开${command.title}（${command.url}）。如需继续浏览或查找特定内容，请随时告知。`;
  if (result === "opened")
    return `已在新标签页打开${command.title}，当前对话保留。`;
  if (result === "requested")
    return `已向桌面端发出打开${command.title}的请求，请查看新网页窗口。`;
  if (result === "pending")
    return `已找到${command.title}（${command.url}），正在浏览器中打开。`;
  if (result === "blocked")
    return `浏览器阻止了新窗口，请点击下方“打开${command.title}”继续。`;
  return `点击下方“打开${command.title}”即可访问网页。`;
}

export type AssistantSiteSearchCommand = {
  url: string;
  title: string;
  siteTitle: string;
  query: string;
};

const SITE_SEARCH_RULES: Array<{
  pattern: RegExp;
  siteTitle: string;
  buildUrl: (query: string) => string;
}> = [
  {
    pattern: /^(?:百度|baidu\.com|www\.baidu\.com)/i,
    siteTitle: "百度",
    buildUrl: (q) => `https://www.baidu.com/s?wd=${encodeURIComponent(q)}`,
  },
  {
    pattern: /^(?:必应|bing\.com|www\.bing\.com)/i,
    siteTitle: "必应",
    buildUrl: (q) => `https://www.bing.com/search?q=${encodeURIComponent(q)}`,
  },
  {
    pattern: /^(?:谷歌|google\.com|www\.google\.com|google)/i,
    siteTitle: "Google",
    buildUrl: (q) => `https://www.google.com/search?q=${encodeURIComponent(q)}`,
  },
  {
    pattern: /^(?:github\.com|github)/i,
    siteTitle: "GitHub",
    buildUrl: (q) => `https://github.com/search?q=${encodeURIComponent(q)}`,
  },
  {
    pattern: /^(?:知乎|zhihu\.com|www\.zhihu\.com)/i,
    siteTitle: "知乎",
    buildUrl: (q) => `https://www.zhihu.com/search?q=${encodeURIComponent(q)}`,
  },
  {
    pattern: /^(?:哔哩哔哩|b站|bilibili\.com|www\.bilibili\.com|bilibili)/i,
    siteTitle: "哔哩哔哩",
    buildUrl: (q) => `https://search.bilibili.com/all?keyword=${encodeURIComponent(q)}`,
  },
  {
    pattern: /^(?:小红书|xiaohongshu\.com|www\.xiaohongshu\.com)/i,
    siteTitle: "小红书",
    buildUrl: (q) =>
      `https://www.xiaohongshu.com/search_result?keyword=${encodeURIComponent(q)}`,
  },
  {
    pattern: /^(?:淘宝|taobao\.com|www\.taobao\.com)/i,
    siteTitle: "淘宝",
    buildUrl: (q) => `https://s.taobao.com/search?q=${encodeURIComponent(q)}`,
  },
  {
    pattern: /^(?:京东|jd\.com|www\.jd\.com)/i,
    siteTitle: "京东",
    buildUrl: (q) => `https://search.jd.com/Search?keyword=${encodeURIComponent(q)}`,
  },
  {
    pattern: /^(?:唯品会|vip\.com|www\.vip\.com)/i,
    siteTitle: "唯品会",
    buildUrl: (q) =>
      `https://category.vip.com/suggest.php?keyword=${encodeURIComponent(q)}`,
  },
  {
    pattern: /^(?:1688\.com|www\.1688\.com|1688)/i,
    siteTitle: "1688",
    buildUrl: (q) =>
      `https://s.1688.com/selloffer/offer_search.htm?keywords=${encodeURIComponent(q)}`,
  },
  {
    pattern: /^(?:微博|weibo\.com|www\.weibo\.com)/i,
    siteTitle: "微博",
    buildUrl: (q) => `https://s.weibo.com/weibo?q=${encodeURIComponent(q)}`,
  },
  {
    pattern: /^(?:抖音|douyin\.com|www\.douyin\.com)/i,
    siteTitle: "抖音",
    buildUrl: (q) => `https://www.douyin.com/search/${encodeURIComponent(q)}`,
  },
];

/**
 * 识别「打开/去某网站 + 搜索/查找关键词」直达搜索指令，如「帮我打开百度，搜索热门音乐」。
 * 直接拼装可验证的 HTTPS 搜索页地址供右侧浏览器秒开，不走已停用的云端独立浏览器。
 */
export function parseAssistantSiteSearch(
  text: string,
): AssistantSiteSearchCommand | undefined {
  const raw = text.trim();
  if (!raw || raw.length > 300) return undefined;
  if (
    /[?？]|(?:不要|别打开|不用|不必|禁止|取消|暂停|停止|如何|怎么|怎样|能否|能不能|可不可以|是否|为什么|为何)|[吗呢么]\s*[。.!！]*$/u.test(
      raw,
    )
  ) {
    return undefined;
  }
  const normalized = raw
    .replace(/^小序[，,、\s]*/u, "")
    .replace(/^(?:请(?:你)?|麻烦(?:你)?|帮我|替我|现在|马上)\s*/iu, "")
    .replace(/^(?:用浏览器|在浏览器(?:里|中)?|在右侧浏览器(?:里|中)?)\s*/u, "");
  const openMatch =
    /^(?:直接)?(?:打开|访问|前往|进入|去|在|上|到)\s*(?:https?:\/\/)?(.+)$/iu.exec(
      normalized,
    );
  if (!openMatch) return undefined;
  const rest = openMatch[1].trim();
  for (const rule of SITE_SEARCH_RULES) {
    const matchedSite = rule.pattern.exec(rest);
    if (!matchedSite) continue;
    const afterSite = rest
      .slice(matchedSite[0].length)
      .replace(/^(?:首页|官网|网站|网页)?(?:\s*(?:里|中|上))?/u, "")
      .replace(/^[\s，,、。:：;；]*(?:然后|再|并|并且|接着|去|帮我|给我)?\s*/u, "");
    const searchMatch =
      /^(?:搜索|搜一下|搜一搜|搜|查一下|查找|查询|找一下|找|检索|播放|放一首|放一下|听一首|听)\s*(?:一下|下|一首|首歌|歌曲|视频)?\s*[：:「『“"'《]?(.+?)[」』”"'》。.!！]*$/u.exec(
        afterSite,
      );
    if (!searchMatch) continue;
    const query = searchMatch[1].trim();
    if (
      !query ||
      query.length > 120 ||
      /(?:登录|登陆|付款|支付|转账|删除|购买|点击|输入密码)/u.test(query)
    ) {
      continue;
    }
    const url = assistantWebsiteUrl(rule.buildUrl(query));
    if (!url) continue;
    return {
      url,
      title: `${rule.siteTitle}搜索 · ${query}`,
      siteTitle: rule.siteTitle,
      query,
    };
  }
  return undefined;
}

const namedSiteEntries = Object.entries(websites).sort(
  (a, b) => b[0].length - a[0].length,
);

/**
 * 从任意自然语言网页浏览/操作指令中提取适合在右侧浏览器自动加载的 HTTPS 起始地址。
 * 仅接受明确 HTTPS 网址、已知常用网站名或浏览器关键词搜索；绝不编造未知域名。
 */
export function extractBrowsingTargetUrl(text: string): string | undefined {
  const trimmed = text.trim();
  if (!trimmed) return undefined;
  const siteSearch = parseAssistantSiteSearch(trimmed);
  if (siteSearch?.url) return siteSearch.url;

  const direct = parseAssistantWebCommand(trimmed);
  if (direct?.url) return direct.url;

  const urlMatch = /https:\/\/[^\s"'<>，。！？；、）)]+/iu.exec(trimmed);
  if (urlMatch) {
    const valid = assistantWebsiteUrl(urlMatch[0].replace(/[。.!！]+$/, ""));
    if (valid) return valid;
  }

  const domainMatch =
    /\b((?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+(?:com|cn|org|net|io|gov|edu|co|ai)(?:\/[^\s"'<>，。！？；、）)]*)?)\b/iu.exec(
      trimmed,
    );
  if (domainMatch) {
    const valid = assistantWebsiteUrl(domainMatch[1].replace(/[。.!！]+$/, ""));
    if (valid) return valid;
  }

  const browserSearchMatch =
    /(?:在|用|使用|打开|操作)?(?:我的|本机|右侧|本地)?浏览器(?:里|中|上)?\s*[,、:：]?\s*(?:搜索|搜一下|搜一搜|查一下|查找|查询)\s*(.+)$/iu.exec(
      trimmed,
    );
  const query = browserSearchMatch?.[1]?.replace(/[。.!！]+$/, "").trim();
  if (query && query.length <= 120) {
    return `https://www.baidu.com/s?wd=${encodeURIComponent(query)}`;
  }

  const lower = trimmed.toLowerCase();
  for (const [key, site] of namedSiteEntries) {
    if (lower.includes(key)) return site.url;
  }
  return undefined;
}
