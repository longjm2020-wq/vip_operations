import {
  assistantWebsiteUrl,
  parseAssistantWebCommand,
} from "../../../packages/contracts/src/assistant-web-command.js";
import { api } from "./api.js";
import {
  getLatestEmbeddedBrowserState,
  openInEmbeddedBrowser,
  type EmbeddedBrowserLiveState,
} from "./assistant-open-website.js";
import {
  actOnExtensionFrame,
  getBrowserEmbedPreference,
  inspectExtensionFrame,
  isBrowserExtensionDetected,
} from "./browser-extension-client.js";
import { isDesktopClient } from "./desktop-client.js";

export type EmbeddedBrowserTaskIntent = {
  startUrl?: string;
  siteTitle?: string;
  instruction: string;
};

export type EmbeddedStepDecision =
  | { kind: "click"; selector: string; reason: string }
  | {
      kind: "type";
      selector: string;
      text: string;
      submit: boolean;
      reason: string;
    }
  | { kind: "scroll"; deltaY: number; reason: string }
  | { kind: "navigate"; url: string; reason: string }
  | { kind: "needs_user"; reason: string }
  | { kind: "done"; summary: string };

export const KNOWN_SITE_PREFIXES: Array<[RegExp, { url: string; title: string }]> = [
  [/^(?:腾讯网|腾讯|qq\.com|www\.qq\.com)/i, { url: "https://www.qq.com/", title: "腾讯网" }],
  [/^(?:百度|baidu\.com|www\.baidu\.com)/i, { url: "https://www.baidu.com/", title: "百度" }],
  [/^(?:必应|bing\.com|www\.bing\.com)/i, { url: "https://www.bing.com/", title: "必应" }],
  [/^(?:谷歌|google\.com|www\.google\.com|google)/i, { url: "https://www.google.com/", title: "谷歌" }],
  [/^(?:知乎|zhihu\.com|www\.zhihu\.com)/i, { url: "https://www.zhihu.com/", title: "知乎" }],
  [/^(?:微博|weibo\.com)/i, { url: "https://weibo.com/", title: "微博" }],
  [/^(?:小红书|xiaohongshu\.com|www\.xiaohongshu\.com)/i, { url: "https://www.xiaohongshu.com/", title: "小红书" }],
  [/^(?:抖音|douyin\.com|www\.douyin\.com)/i, { url: "https://www.douyin.com/", title: "抖音" }],
  [/^(?:快手|kuaishou\.com|www\.kuaishou\.com)/i, { url: "https://www.kuaishou.com/", title: "快手" }],
  [/^(?:哔哩哔哩|b站|bilibili\.com|www\.bilibili\.com|bilibili)/i, { url: "https://www.bilibili.com/", title: "哔哩哔哩" }],
  [/^(?:淘宝|taobao\.com|www\.taobao\.com)/i, { url: "https://www.taobao.com/", title: "淘宝" }],
  [/^(?:京东|jd\.com|www\.jd\.com)/i, { url: "https://www.jd.com/", title: "京东" }],
  [/^(?:唯品会|vip\.com|www\.vip\.com)/i, { url: "https://www.vip.com/", title: "唯品会" }],
  [/^(?:拼多多|pinduoduo\.com|www\.pinduoduo\.com)/i, { url: "https://www.pinduoduo.com/", title: "拼多多" }],
  [/^(?:1688\.com|www\.1688\.com|1688)/i, { url: "https://www.1688.com/", title: "1688" }],
  [/^(?:youtube\.com|www\.youtube\.com|youtube)/i, { url: "https://www.youtube.com/", title: "YouTube" }],
  [/^(?:github\.com|github)/i, { url: "https://github.com/", title: "GitHub" }],
];

const ACTION_IN_PAGE_PATTERN =
  /(?:查看|看下|看看|搜索|搜一下|查一下|查找|找一下|播放|放一首|放一下|听|刷|点击|点开|点一下|进入|打开.+频道|输入|填写|滚动|下滑|上滑|翻页|总结|提取|读取)/u;

const CURRENT_PAGE_FOLLOWUP_PATTERN =
  /^(?:小序[，,\s]*)?(?:请|帮我|麻烦)?(?:在)?(?:当前网页|这个网页|这个页面|右侧网页|右侧浏览器|刚才打开的网页|页面里|网页里)|^(?:请|帮我|麻烦)?(?:点击|点开|点一下|往下滚|向下滚|往上滚|向上滚|下滑|上滑|滚动页面|总结当前网页|读取当前网页|看看这个页面)/u;

/** 判断当前网页环境是否具备「右侧扩展内嵌浏览器实时自动化」能力。 */
export function canRunExtensionEmbeddedAutomation(owner?: string): boolean {
  if (isDesktopClient()) return false;
  return isBrowserExtensionDetected() && getBrowserEmbedPreference(owner);
}

/** 解析用户指令是否指向「右侧扩展内嵌浏览器」的复合打开+操作，或对当前右侧已开页面的连续操作。 */
export function parseEmbeddedBrowserTask(
  rawText: string,
  liveState: EmbeddedBrowserLiveState | undefined,
  owner?: string,
): EmbeddedBrowserTaskIntent | undefined {
  if (!canRunExtensionEmbeddedAutomation(owner)) return undefined;
  const text = rawText.trim();
  if (!text || text.length > 1500) return undefined;

  // 纯「打开某网站」指令交由既有秒开通道处理，不进入多步操作循环
  if (parseAssistantWebCommand(text)) return undefined;

  // 1) 识别「打开/访问 + 网址或常用站点 + 后续页面操作」，如「打开qq.com 查看星座相关的内容」
  const openCompound = text
    .replace(/^小序[，,、\s]*/, "")
    .replace(/^(?:请|麻烦)?(?:帮我|替我)?(?:现在|马上)?/, "")
    .match(/^(?:用浏览器)?(?:直接)?(?:打开|访问|前往|进入|去)\s*(.+)$/);
  if (openCompound) {
    const rest = openCompound[1].trim();
    for (const [pattern, site] of KNOWN_SITE_PREFIXES) {
      const m = rest.match(pattern);
      if (m) {
        const tail = rest.slice(m[0].length).replace(/^[\s，,、。然后并去再]+/u, "").trim();
        if (tail.length >= 2 && ACTION_IN_PAGE_PATTERN.test(tail)) {
          return {
            startUrl: site.url,
            siteTitle: site.title,
            instruction: text,
          };
        }
      }
    }
    const explicitUrlMatch = rest.match(
      /^((?:https?:\/\/)?(?:localhost|127\.0\.0\.1)(?::\d{2,5})(?:\/[^\s，,。！？]*)?|(?:https:\/\/)?[a-z0-9-]+(?:\.[a-z0-9-]+)+(?::\d+)?(?:\/[^\s，,。！？]*)?)\s+(.+)$/i,
    );
    if (explicitUrlMatch) {
      const rawHostUrl = explicitUrlMatch[1];
      let safeUrl = assistantWebsiteUrl(rawHostUrl);
      if (!safeUrl && /^(?:http:\/\/)?(?:localhost|127\.0\.0\.1):\d{2,5}/i.test(rawHostUrl)) {
        try {
          const parsedLocal = new URL(
            /^http:\/\//i.test(rawHostUrl) ? rawHostUrl : `http://${rawHostUrl}`,
          );
          if (!parsedLocal.username && !parsedLocal.password) {
            safeUrl = parsedLocal.href;
          }
        } catch {
          safeUrl = undefined;
        }
      }
      const tail = explicitUrlMatch[2].trim();
      if (safeUrl && tail.length >= 2 && ACTION_IN_PAGE_PATTERN.test(tail)) {
        return {
          startUrl: safeUrl,
          siteTitle: new URL(safeUrl).host,
          instruction: text,
        };
      }
    }
  }

  // 1.5) 识别直接测试 localhost 本地开发页面的指令（如「测试 localhost:5173 的结账流程」）
  const localhostTaskMatch = text.match(
    /(https?:\/\/(?:localhost|127\.0\.0\.1):\d{2,5}(?:\/[^\s，,。！？]*)?|\b(?:localhost|127\.0\.0\.1):\d{2,5}(?:\/[^\s，,。！？]*)?)/i,
  );
  if (localhostTaskMatch && /(?:测试|检查|打开|查看|点击|填写|验证|结账|登录|页面)/u.test(text)) {
    const rawLocal = localhostTaskMatch[1];
    try {
      const parsedLocal = new URL(
        /^https?:\/\//i.test(rawLocal) ? rawLocal : `http://${rawLocal}`,
      );
      if (
        (parsedLocal.protocol === "http:" || parsedLocal.protocol === "https:") &&
        !parsedLocal.username &&
        !parsedLocal.password
      ) {
        return {
          startUrl: parsedLocal.href,
          siteTitle: parsedLocal.host,
          instruction: text,
        };
      }
    } catch {
      /* 忽略非法端口 */
    }
  }

  // 2) 若右侧扩展浏览器已展开并打开某 HTTPS 网页，识别指向当前网页的连续操作
  if (
    liveState?.source === "extension" &&
    liveState.open &&
    liveState.frameKey &&
    liveState.url &&
    CURRENT_PAGE_FOLLOWUP_PATTERN.test(text)
  ) {
    return {
      instruction: text,
    };
  }

  return undefined;
}

const delay = (ms: number) => new Promise((resolve) => window.setTimeout(resolve, ms));

async function waitForReadyExtensionFrame(
  expectedHost?: string,
  timeoutMs = 6500,
): Promise<EmbeddedBrowserLiveState> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const state = getLatestEmbeddedBrowserState();
    if (state?.source === "extension" && state.frameKey && state.url) {
      if (!expectedHost) return state;
      try {
        const host = new URL(state.url).hostname.toLowerCase();
        if (host.includes(expectedHost.toLowerCase()) || expectedHost.toLowerCase().includes(host)) {
          return state;
        }
      } catch {
        /* 等待合法 URL */
      }
    }
    await delay(220);
  }
  const fallback = getLatestEmbeddedBrowserState();
  if (fallback?.source === "extension" && fallback.frameKey) return fallback;
  throw new Error("右侧内嵌浏览器尚未就绪，请稍候重试");
}

export type EmbeddedBrowserRunProgress = {
  step: number;
  title: string;
  detail: string;
  url?: string;
};

export type EmbeddedBrowserRunOutcome = {
  status: "done" | "needs_user";
  text: string;
  url?: string;
  title?: string;
  steps: string[];
};

/** 驱动右侧扩展内嵌浏览器执行可见鼠标点击、逐字输入、滚动与页面摘要汇报（最多 6 步）。 */
export async function runEmbeddedBrowserTask(options: {
  intent: EmbeddedBrowserTaskIntent;
  owner?: string;
  signal?: AbortSignal;
  onProgress?: (progress: EmbeddedBrowserRunProgress) => void;
}): Promise<EmbeddedBrowserRunOutcome> {
  const { intent, owner, signal, onProgress } = options;
  const steps: string[] = [];

  if (intent.startUrl) {
    onProgress?.({
      step: 0,
      title: `正在右侧浏览器中打开${intent.siteTitle || intent.startUrl}`,
      detail: intent.startUrl,
      url: intent.startUrl,
    });
    openInEmbeddedBrowser(intent.startUrl, owner);
    const expectedHost = new URL(intent.startUrl).hostname.replace(/^www\./i, "");
    await waitForReadyExtensionFrame(expectedHost, 6500);
    await delay(850);
    steps.push(`已在右侧浏览器打开 ${intent.siteTitle || intent.startUrl}（${intent.startUrl}）`);
  }

  let latestUrl = intent.startUrl || "";
  let latestTitle = intent.siteTitle || "";

  for (let step = 1; step <= 6; step += 1) {
    if (signal?.aborted) {
      return {
        status: "needs_user",
        text: "已停止右侧浏览器自动操作。",
        url: latestUrl,
        title: latestTitle,
        steps,
      };
    }

    const live = await waitForReadyExtensionFrame(undefined, 4000);
    if (!live.frameKey) {
      throw new Error("右侧内嵌浏览器标签页未就绪");
    }

    onProgress?.({
      step,
      title: `第 ${step} 步：正在读取右侧网页内容与可操作元素`,
      detail: live.title || live.url,
      url: live.url,
    });

    const snapshot = await inspectExtensionFrame(live.frameKey, signal);
    latestUrl = snapshot.url || live.url;
    latestTitle = snapshot.title || live.title;

    const decision = (await api(
      "/my-workspace/assistant/browser/embedded-step",
      "POST",
      {
        instruction: intent.instruction,
        page: {
          url: snapshot.url,
          title: snapshot.title,
          textExcerpt: snapshot.textExcerpt,
          elements: snapshot.elements.slice(0, 60).map((el) => ({
            index: el.index,
            selector: el.selector,
            tag: el.tag,
            ...(el.role ? { role: el.role } : {}),
            text: el.text,
            ...(el.placeholder ? { placeholder: el.placeholder } : {}),
            ...(el.href ? { href: el.href } : {}),
            ...(el.type ? { type: el.type } : {}),
          })),
        },
        history: steps.slice(-8),
      },
    )) as EmbeddedStepDecision;

    if (decision.kind === "done") {
      steps.push(`完成：${decision.summary.slice(0, 80)}`);
      return {
        status: "done",
        text: `${decision.summary}\n\n当前页面：${latestTitle || "网页"}（${latestUrl}）`,
        url: latestUrl,
        title: latestTitle,
        steps,
      };
    }

    if (decision.kind === "needs_user") {
      steps.push(`等待接手：${decision.reason}`);
      return {
        status: "needs_user",
        text: `${decision.reason}\n\n当前页面：${latestTitle || "网页"}（${latestUrl}）`,
        url: latestUrl,
        title: latestTitle,
        steps,
      };
    }

    if (decision.kind === "navigate") {
      onProgress?.({
        step,
        title: `第 ${step} 步：跳转到目标网页`,
        detail: decision.reason,
        url: decision.url,
      });
      openInEmbeddedBrowser(decision.url, owner);
      steps.push(`跳转至 ${decision.url}（${decision.reason}）`);
      await delay(1400);
      continue;
    }

    if (decision.kind === "click") {
      onProgress?.({
        step,
        title: `第 ${step} 步：自动点击网页元素`,
        detail: decision.reason,
        url: latestUrl,
      });
      const act = await actOnExtensionFrame(
        live.frameKey,
        { kind: "click", selector: decision.selector },
        signal,
      );
      steps.push(
        act.ok
          ? `已点击元素（${decision.reason}）`
          : `点击失败：${act.detail}（${decision.reason}）`,
      );
      await delay(1100);
      continue;
    }

    if (decision.kind === "type") {
      onProgress?.({
        step,
        title: `第 ${step} 步：自动输入「${decision.text.slice(0, 24)}」`,
        detail: decision.reason,
        url: latestUrl,
      });
      const act = await actOnExtensionFrame(
        live.frameKey,
        {
          kind: "type",
          selector: decision.selector,
          text: decision.text,
          submit: decision.submit,
        },
        signal,
      );
      steps.push(
        act.ok
          ? `已输入「${decision.text}」${decision.submit ? "并提交" : ""}（${decision.reason}）`
          : `输入失败：${act.detail}（${decision.reason}）`,
      );
      await delay(1200);
      continue;
    }

    if (decision.kind === "scroll") {
      onProgress?.({
        step,
        title: `第 ${step} 步：滚动浏览页面`,
        detail: decision.reason,
        url: latestUrl,
      });
      await actOnExtensionFrame(
        live.frameKey,
        { kind: "scroll", deltaY: decision.deltaY },
        signal,
      );
      steps.push(`已滚动页面（${decision.reason}）`);
      await delay(750);
    }
  }

  const finalState = getLatestEmbeddedBrowserState();
  return {
    status: "done",
    text: `已在右侧浏览器中执行 ${steps.length} 步操作，当前停留在「${finalState?.title || latestTitle || "网页"}」（${finalState?.url || latestUrl}）。你可以继续告诉我下一步要点击或查找的内容。`,
    url: finalState?.url || latestUrl,
    title: finalState?.title || latestTitle,
    steps,
  };
}
