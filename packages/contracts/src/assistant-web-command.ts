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

  const lower = trimmed.toLowerCase();
  for (const [key, site] of namedSiteEntries) {
    if (lower.includes(key)) return site.url;
  }

  const browserSearchMatch =
    /(?:在|用|使用|打开|操作)?(?:我的|本机|右侧|本地)?浏览器(?:里|中|上)?\s*[,、:：]?\s*(?:搜索|搜一下|搜一搜|查一下|查找|查询)\s*(.+)$/iu.exec(
      trimmed,
    );
  const query = browserSearchMatch?.[1]?.replace(/[。.!！]+$/, "").trim();
  if (query && query.length <= 120) {
    return `https://www.baidu.com/s?wd=${encodeURIComponent(query)}`;
  }
  return undefined;
}
