import { api } from "./api.js";
import { countFolders, desktopEntryIntent } from "../../../packages/contracts/src/desktop-folder-creation.js";
import {
  checkedWorkSlots,
  maskWorkNames,
  workTopic,
  type WorkSlots,
} from "../../../packages/contracts/src/work-intent.js";
import {
  extractBrowsingTargetUrl,
  parseAssistantWebCommand,
} from "../../../packages/contracts/src/assistant-web-command.js";
import {
  musicPlayback,
  planWork,
  type Options,
  type Plan,
} from "./assistant-work-mode.js";
import { independentRoute, localChildPlan } from "./independent-work.js";

export type Files = {
  kind: "folder" | "folders" | "texts";
  name: string;
  count: number | null;
};
type Result = {
  files?: Files;
  plan?: Plan;
  music?: ReturnType<typeof musicPlayback>;
  chat?: boolean;
};
type Lookup = (text: string, signal?: AbortSignal) => Promise<unknown>;
const lookup: Lookup = async (text, signal) => {
  const response = await api(
    "/my-workspace/assistant/desktop/interpret",
    "POST",
    { text },
    undefined,
    { signal },
  );
  return response.data?.suggestion;
};
export function canInterpret(
  value: string,
  plan: Plan | undefined,
  opts: Options,
) {
  if (
    !opts.enabled ||
    opts.namedDevice ||
    (!opts.desktop && !opts.extension && !opts.preferred)
  )
    return false;
  if (plan && !(plan.kind === "blocked" && !plan.next)) return false;
  if (desktopEntryIntent(value) === "invalid") return false;
  // Preserve the user's explicit destination, a continuation or an existing direct action.
  if (
    /^(?:在|用|使用|通过)(?:电脑|设备)?[「“"]|^(?:请|帮我|请帮我)?(?:打开|启动)(?:记事本|计算器|微信|企业微信)[。！!\s]*$|^(?:打开|访问)(?:https?:|www\.)|(?:在|用)AI\s*(?:桌面|子会话|虚拟机)|(?:再|继续)(?:输入|点|打开|用)|右侧浏览器/iu.test(
      value.trim(),
    )
  )
    return false;
  return !!workTopic(value);
}

function draftFiles(text: string, slots?: WorkSlots): Files {
  const { masked, names } = maskWorkNames(text);
  const texts = /记事本|文本|txt/iu.test(masked);
  const numbers = Array.from(
    masked.matchAll(
      /([0-9０-９]+|[一二两三四五六七八九十百]+)\s*(?:个|份|张)?\s*(?:空白的?)?(?:子?文件夹|子?目录|记事本|文本|txt)/giu,
    ),
    (m) => m[1],
  );
  const raw = slots?.count || numbers.at(-1);
  const n = countFolders(raw);
  const name = slots?.name || (names.length === 1 ? names[0] : "");
  const multiple =
    /子目录|子文件夹|里面|里边|其中|下边|几个|一批|多个|一组|一些|若干/u.test(
      masked,
    ) ||
    (n !== undefined && n !== 1);
  const kind = texts ? "texts" : multiple ? "folders" : "folder";
  return { kind, name, count: n && n <= 100 ? n : null };
}

export function fileProposal(values: Files, opts: Options): Plan | undefined {
  const { kind, count } = values;
  const name = values.name.trim();
  if (
    (!name && kind !== "texts") ||
    name.length > 100 ||
    /[「」“”"'『』【】《》\\/:*?<>|\p{Cc}\p{Cf}]/u.test(name)
  )
    return;
  if (
    kind !== "folder" &&
    (!count || !Number.isInteger(count) || count < 1 || count > 100)
  )
    return;
  const parent = name ? "新建文件夹「" + name + "」" : "";
  const child =
    kind === "folder"
      ? ""
      : (name ? "，在里面" : "") +
        "新建" +
        count +
        "个" +
        (kind === "texts" ? "文本文件" : "子文件夹");
  const plan = planWork("在桌面" + parent + child, "smart", opts);
  return plan?.kind === "files" || (plan?.kind === "blocked" && plan.next)
    ? plan
    : undefined;
}

export async function interpretDraft(
  text: string,
  opts: Options,
  query: Lookup = lookup,
  signal?: AbortSignal,
): Promise<Result> {
  const topic = workTopic(text);
  if (!topic || !opts.enabled || opts.namedDevice) return {};
  const { masked, names } = maskWorkNames(text);
  const local = topic === "files" ? draftFiles(text) : undefined;
  if (
    local &&
    names.length === 1 &&
    local.count &&
    /子目录|子文件夹|空白文本|空白的?记事本|空白的?txt/iu.test(masked)
  )
    return { files: local };
  let slots: WorkSlots | undefined;
  try {
    slots = checkedWorkSlots(text, await query(text, signal));
  } catch {
    /* Keep the editable local preview on connection failure. */
  }
  if (slots?.kind === "chat") return { chat: true };
  if (topic === "files") return { files: draftFiles(text, slots) };
  if (slots?.kind === "player") {
    const command = "用" + slots.name + "播放《" + slots.song + "》";
    const music = musicPlayback(command);
    if (music && music.player === slots.name && music.title === slots.song) {
      const plan = planWork(command, "smart", opts);
      if (plan) return { plan, music };
    }
  }
  if (slots?.kind === "website" && /^[\p{L}\p{N}]+$/u.test(slots.name)) {
    const site = parseAssistantWebCommand("打开" + slots.name);
    const web = site && independentRoute("后台打开" + site.url, opts);
    if (web?.kind === "web") return { plan: { ...web, instruction: text } };
    if (web?.kind === "blocked") return { plan: web };
  }
  if (topic === "website") {
    const fallbackUrl = extractBrowsingTargetUrl(text);
    if (fallbackUrl) {
      const web = independentRoute("后台打开" + fallbackUrl, opts);
      if (web?.kind === "web") return { plan: { ...web, instruction: text } };
      if (web?.kind === "blocked") return { plan: web };
    }
  }
  if (slots?.kind === "application") {
    // The model cannot supply a command. Pass the original request unchanged.
    const child = localChildPlan(
      text.replace(/^在我的电脑[上里中]?/u, ""),
      opts,
    );
    if (child) return { plan: child };
    const worker = opts.devices.find(
      (d) =>
        d.id === opts.preferred &&
        d.id !== opts.local &&
        /^AI(?:子会话|虚拟机) · /u.test(d.name),
    );
    if (worker?.online && worker.crossWindowAuthorized)
      return {
        plan: {
          kind: "worker",
          id: worker.id,
          name: worker.name,
          instruction: text,
        },
      };
    return {
      plan: {
        kind: "blocked",
        reason: "请先连接独立桌面。当前桌面不会被操作。",
        next: "setup",
      },
    };
  }
  return {
    plan: {
      kind: "blocked",
      reason:
        topic === "player"
          ? "请补充播放器和歌名，例如「用汽水音乐播放爱你」。"
          : topic === "website"
            ? "请说明要打开的网站，例如「在百度搜索春装」。"
            : "请补充要用的软件和要完成的操作。原话已保留。",
    },
  };
}
