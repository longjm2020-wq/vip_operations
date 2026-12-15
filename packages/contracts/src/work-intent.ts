import { z } from "zod";
import { countFolders } from "./desktop-folder-creation.js";

export const workKinds = [
  "folders",
  "texts",
  "player",
  "website",
  "application",
  "chat",
  "unclear",
] as const;
export const workSlots = z
  .object({
    kind: z.enum(workKinds),
    name: z.string().max(100),
    count: z.string().max(5),
    song: z.string().max(100),
  })
  .strict();
export type WorkSlots = z.infer<typeof workSlots>;

const literals =
  /「([^」\n]+)」|“([^”\n]+)”|"([^"\n]+)"|『([^』\n]+)』|《([^》\n]+)》|‘([^’\n]+)’/gu;
export function maskWorkNames(text: string) {
  const names: string[] = [];
  const masked = text.replace(literals, (_, ...args) => {
    names.push(args.slice(0, 6).find(Boolean));
    return "【片段" + names.length + "】";
  });
  return { masked, names };
}

// This filter only decides whether to ask for interpretation, never authorizes work.
export function workTopic(input: string) {
  const text = input.trim();
  if (
    !text ||
    text.length > 380 ||
    /[\n\r【】\\/<>|]|(?:https?:|[a-z]:|\.exe\b)|密码|口令|密钥|验证码|银行卡|身份证|token|api.?key|登录|付款|下单|支付|购买|发给|发送|删除|覆盖|清空|卸载|安装|脚本|命令行|终端|powershell|cmd\b|(?:另一|那)台|远程|其他设备/iu.test(
      text,
    )
  )
    return;
  const { masked } = maskWorkNames(text);
  if (
    /如何|怎么|能否|可以吗|为什么|请问|教程|假如|假设|比如|举例|解释|帮我写|告诉我|是否|什么是|能不能|不要|别再|不用|不是要|不想|先别|暂停|取消|停止|[?？]|[吗呢么]$|当前窗口|前台|切换到|这个窗口|已打开|上一步|刚才|接着上|已选|剪贴板|复制|粘贴|移动|修改|重命名|压缩|整理文件|点击|右键|快捷键|鼠标|键盘/u.test(
      masked,
    )
  )
    return;
  if (
    !/帮|请|给我|想|需要|麻烦|替我|来[一几个点首]|弄|搞|做|建|加|生成|放|开|找|启动|查|搜|看看|看下|听|播|准备|安排|运行|访问|浏览|进入|列出|读|用|操作|算|导出/u.test(
      masked,
    )
  )
    return;
  if (
    /文件夹|目录|记事本文件|文本文档|文本文件|空白文本|txt\b/iu.test(masked)
  ) {
    if (
      !/桌面/u.test(masked) ||
      /写入|填入|内容|命名规则|分别|编号为|从.+到|每个|每一个|各自|多层|附件|表格|文档里|文档中|文档内|照片|图片|视频|下载/u.test(
        masked,
      )
    )
      return;
    return "files";
  }
  if (/音乐|听歌|点歌|放首歌|播放器/u.test(masked)) return "player";
  if (
    /网站|浏览器|网页|百度|必应|谷歌|小红书|淘宝|京东|唯品会|知乎|微博|哔哩哔哩|抖音|github/iu.test(
      masked,
    )
  )
    return "website";
  if (
    (/电脑|桌面|本机|软件|应用|客户端|程序|计算器|记事本|画图|Excel|Word|WPS|Photoshop|剪映/iu.test(
      masked,
    ) ||
      /(?:启动|运行|调出|唤起|开启|拉起)\s*[\p{L}\p{N}【]|把.{1,36}(?:打开|启动|调出来)|打开.{1,36}[，, ]+(?:并|然后|再|帮我)/u.test(
        masked,
      )) &&
    !/文件|文件夹|目录|文档|磁盘|微信|邮箱|邮件|备份|设置|改成|系统|服务|命令|进程|控制台|注册表|关机|重启|服务器/u.test(
      masked,
    )
  )
    return "application";
}
export const workInput = z
  .object({
    text: z
      .string()
      .trim()
      .min(2)
      .max(380)
      .refine((t) => !!workTopic(t)),
  })
  .strict();

// No generated path, target, command or quantity. Only exact source fragments may survive.
export function checkedWorkSlots(
  text: string,
  raw: unknown,
  maskedReply = false,
): WorkSlots | undefined {
  const topic = workTopic(text);
  const result = workSlots.safeParse(raw);
  if (!topic || !result.success) return;
  const { kind, count } = result.data;
  const { names } = maskWorkNames(text);
  const restore = (value: string) => {
    const match = maskedReply && /^【片段([1-9]\d?)】$/u.exec(value);
    return match ? names[Number(match[1]) - 1] : value;
  };
  const name = restore(result.data.name),
    song = restore(result.data.song);
  if (
    name === undefined ||
    song === undefined ||
    !text.includes(name) ||
    !text.includes(song)
  )
    return;
  if (kind === "chat" || kind === "unclear")
    return !name && !count && !song ? result.data : undefined;
  if (kind === "folders" || kind === "texts") {
    if (topic !== "files" || song || /[「」“”"'『』【】《》]/u.test(name))
      return;
    const hasText = /记事本|文本|txt/iu.test(maskWorkNames(text).masked);
    if ((kind === "texts") !== hasText) return;
    const n = countFolders(count);
    if (
      count &&
      (!n ||
        n > 100 ||
        !Number.isInteger(n) ||
        !text
          .replace(name || "\0", "")
          .match(
            /(?<![0-9０-９一二两三四五六七八九十百])[0-9０-９一二两三四五六七八九十百]+/gu,
          )
          ?.includes(count))
    )
      return;
  } else if (
    kind !== topic ||
    count ||
    !name ||
    (kind !== "player" && song) ||
    (kind === "player" && !song)
  )
    return;
  return { kind, name, count, song };
}
