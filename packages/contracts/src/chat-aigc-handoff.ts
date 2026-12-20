/**
 * 主对话 → AIGC 创作工坊无缝衔接解析器（纯函数，前后端共享）。
 * 从小序主对话的结构化回复中识别：
 * 1. 视频 / 品牌宣传片 / 短剧分镜脚本（提取时长、画幅、分镜数、分集及旁白稿）；
 * 2. 电商详情页卖点策划案（提取商品名、品类、主色、面料、品牌与卖点列表）。
 */
import {
  parseDramaScriptToShots,
  type DramaAspectRatio,
} from "./drama-studio.js";

export interface ChatAigcVideoHandoffPlan {
  kind: "video_script";
  title: string;
  genre: string;
  aspectRatio: DramaAspectRatio;
  targetDurationSec: number;
  shotCount: number;
  episodeCount: number;
  scriptText: string;
  creativeBrief: string;
  voiceoverText: string;
  episodes?: Array<{
    title: string;
    scriptText: string;
    targetDurationSec?: number;
  }>;
}

export interface ChatAigcDetailHandoffPlan {
  kind: "detail_copy";
  title: string;
  productName: string;
  category: string;
  primaryColor: string;
  material: string;
  brandName: string;
  brandTone: string;
  brandStory: string;
  sellingPoints: string[];
}

export type ChatAigcHandoffPlan =
  | ChatAigcVideoHandoffPlan
  | ChatAigcDetailHandoffPlan;

const TIMECODE_RANGE_RE = /\b(\d{1,2}):(\d{2})\s*[-–—~至到]\s*(\d{1,2}):(\d{2})\b/g;
const BRIEF_TAIL_HEADING_RE =
  /^(?:#{1,4}\s*)?(?:[一二三四五六七八九十\d]+[、.．]\s*)?(?:拍摄与交付|交付自检|自检要点|执行建议|拍摄要点|制作建议|预算与排期|注意事项)/u;
const FOLLOW_UP_TAIL_RE =
  /^(?:如需继续推进|如果你需要|我可以为您|下一步建议|后续可为您)/u;
const VOICEOVER_LINE_RE =
  /^(?:[-•·*]\s*)?(?:\*\*)?(?:旁白|配音|口播|画外音|VO)(?:\*\*)?\s*[:：]\s*(.+)$/iu;
const EPISODE_HEADING_RE =
  /^(?:#{1,4}\s*)?(?:\*\*)?第\s*([1-6一二三四五六])\s*集(?:\s*[:：\-—·|｜《]\s*|\s+)?([^（(\n《》]*)[》]?(?:[（(]([^）)]+)[）)])?/u;

const CHINESE_NUM_MAP: Record<string, number> = {
  一: 1,
  二: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
};

function stripMarkdownDecorations(line: string): string {
  return line
    .replace(/^#{1,6}\s*/u, "")
    .replace(/^[-•·*]\s*/u, "")
    .replace(/\*\*/g, "")
    .replace(/^[一二三四五六七八九十\d]+[、.．]\s*/u, "")
    .trim();
}

function stripQuotes(raw: string): string {
  return raw.trim().replace(/^[“"「『]+|[”"」』]+$/gu, "").trim();
}

function parseMaxTimecodeEndSec(text: string): number | undefined {
  let maxEnd = 0;
  for (const match of text.matchAll(TIMECODE_RANGE_RE)) {
    const endMin = Number(match[3]);
    const endSec = Number(match[4]);
    if (Number.isFinite(endMin) && Number.isFinite(endSec) && endSec < 60) {
      const total = endMin * 60 + endSec;
      if (total > maxEnd) maxEnd = total;
    }
  }
  return maxEnd > 0 ? Math.max(15, Math.min(300, maxEnd)) : undefined;
}

function detectAspectRatio(combinedText: string): DramaAspectRatio {
  if (/16:9|横屏|宽屏/.test(combinedText)) return "16:9";
  if (/3:4|小红书/.test(combinedText)) return "3:4";
  if (/1:1|方形/.test(combinedText)) return "1:1";
  return "9:16";
}

function detectGenre(combinedText: string, episodeCount: number): string {
  if (episodeCount >= 2 || /第\s*[1-6一二三四五六]\s*集|短剧|悬念|反转/.test(combinedText)) {
    return "短剧";
  }
  if (/品牌|宣传片|TVC|形象片|非遗/i.test(combinedText)) {
    return "品牌宣传片";
  }
  if (/带货|口播|上新|卖点/.test(combinedText)) {
    return "电商口播";
  }
  return "创意短片";
}

function extractVideoTitle(
  cleanLines: string[],
  userText: string,
  genre: string,
): string {
  const fullText = `${cleanLines.slice(0, 8).join("\n")}\n${userText}`;
  const bookTitleMatch = /《([^》]{2,32})》/u.exec(fullText);
  if (bookTitleMatch) {
    return bookTitleMatch[1].trim().slice(0, 36);
  }
  for (const line of cleanLines.slice(0, 6)) {
    if (/\d{1,2}:\d{2}\s*[-–—~至到]\s*\d{1,2}:\d{2}/.test(line)) continue;
    if (/^(?:画面|镜头|旁白|配音|口播|台词|音效|BGM)\s*[:：]/iu.test(line)) continue;
    const cleaned = stripMarkdownDecorations(line);
    if (cleaned.length >= 2 && cleaned.length <= 36) {
      return cleaned;
    }
  }
  const userCleaned = userText.replace(/\s+/g, " ").trim();
  if (userCleaned.length >= 4 && userCleaned.length <= 32) {
    return userCleaned;
  }
  return genre === "短剧" ? "短剧分镜脚本" : "品牌视频分镜方案";
}

/** 拆分正文为“纯脚本区”与“拍摄交付要求区（汇入 creativeBrief）” */
function splitScriptAndBrief(rawText: string): {
  cleanScript: string;
  cleanLines: string[];
  rawHeadLines: string[];
  creativeBrief: string;
} {
  const allLines = rawText
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((l) => l.trim());

  const scriptLines: string[] = [];
  const briefLines: string[] = [];
  let section: "script" | "brief" | "followup" = "script";

  for (const line of allLines) {
    if (!line) {
      if (section === "script" && scriptLines.length) scriptLines.push("");
      continue;
    }
    if (FOLLOW_UP_TAIL_RE.test(line)) {
      section = "followup";
      continue;
    }
    if (BRIEF_TAIL_HEADING_RE.test(line)) {
      section = "brief";
      continue;
    }
    if (section === "script") {
      scriptLines.push(line);
    } else if (section === "brief") {
      const stripped = stripMarkdownDecorations(line);
      if (stripped) briefLines.push(stripped);
    }
  }

  // 若存在明确时间轴、分集或标准分场起点，剥离其前的策划引言并汇入 creativeBrief，避免引言被误拆为第 1 镜
  const startMarkerRe =
    /^(?:(?:[•·\-*]\s*)?(?:\*\*)?\d{1,2}:\d{2}\s*[-–—~至到]\s*\d{1,2}:\d{2}|(?:#{1,4}\s*)?(?:\*\*)?第\s*[1-6一二三四五六]\s*集|场\s*\d+\s*[|｜]|(?:[-•·*]\s*)?(?:\*\*)?(?:画面|镜头)(?:\*\*)?\s*[:：])/u;
  const firstStartIdx = scriptLines.findIndex((line) => startMarkerRe.test(line));
  let finalScriptLines = scriptLines;
  let introBriefLines: string[] = [];
  if (firstStartIdx > 0) {
    introBriefLines = scriptLines
      .slice(0, firstStartIdx)
      .map((line) => stripMarkdownDecorations(line))
      .filter(Boolean);
    finalScriptLines = scriptLines.slice(firstStartIdx);
  }

  const trimmedScriptLines = finalScriptLines.filter(Boolean);
  const combinedBrief = [...introBriefLines, ...briefLines]
    .join("；")
    .slice(0, 1800);
  return {
    cleanScript: finalScriptLines.join("\n").trim(),
    cleanLines: trimmedScriptLines,
    rawHeadLines: scriptLines.filter(Boolean),
    creativeBrief: combinedBrief,
  };
}

/** 提取多集短剧各集片段 */
function splitEpisodes(cleanScript: string): Array<{
  title: string;
  scriptText: string;
  targetDurationSec?: number;
}> {
  const lines = cleanScript.split("\n");
  const buckets: Array<{
    epNo: number;
    title: string;
    lines: string[];
    targetDurationSec?: number;
  }> = [];

  for (const rawLine of lines) {
    const line = rawLine.trim();
    const match = EPISODE_HEADING_RE.exec(line);
    if (match && !/^(?:画面|镜头|旁白|配音|台词)/.test(line)) {
      const epRaw = match[1];
      const epNo = CHINESE_NUM_MAP[epRaw] ?? (Number(epRaw) || buckets.length + 1);
      const bookInLine = /《([^》]{1,40})》/u.exec(line);
      const subtitle = (bookInLine?.[1] || match[2] || "").replace(/\*\*/g, "").trim();
      const durationHint = match[3] || line;
      const rangeDur = /(\d{2,3})\s*[~～\-–—]\s*(\d{2,3})\s*秒/.exec(durationHint);
      const singleDur = /(\d{2,3})\s*秒/.exec(durationHint);
      const targetDurationSec = rangeDur
        ? Math.round((Number(rangeDur[1]) + Number(rangeDur[2])) / 2)
        : singleDur
          ? Number(singleDur[1])
          : undefined;
      buckets.push({
        epNo,
        title: subtitle ? `第 ${epNo} 集《${subtitle}》` : `第 ${epNo} 集`,
        lines: [],
        targetDurationSec:
          targetDurationSec && targetDurationSec >= 15 && targetDurationSec <= 180
            ? targetDurationSec
            : undefined,
      });
      continue;
    }
    if (buckets.length > 0) {
      buckets[buckets.length - 1].lines.push(rawLine);
    }
  }

  return buckets
    .map((bucket) => ({
      title: bucket.title.slice(0, 80),
      scriptText: bucket.lines.join("\n").trim(),
      ...(bucket.targetDurationSec
        ? { targetDurationSec: bucket.targetDurationSec }
        : {}),
    }))
    .filter((ep) => ep.scriptText.length >= 10)
    .slice(0, 6);
}

function extractFieldValue(text: string, labels: readonly string[]): string {
  for (const label of labels) {
    const re = new RegExp(
      `(?:^|\\n)\\s*(?:[-•·*]\\s*)?(?:\\*\\*)?${label}(?:\\*\\*)?\\s*[:：]\\s*([^\\n]+)`,
      "u",
    );
    const match = re.exec(text);
    if (match?.[1]) {
      return match[1].replace(/\*\*/g, "").trim().slice(0, 120);
    }
  }
  return "";
}

function extractDetailCopyPlan(
  assistantText: string,
  userText: string,
): ChatAigcDetailHandoffPlan | null {
  const combined = `${userText}\n${assistantText}`;
  if (!/(?:详情页|商品主图|首屏卖点|详情策划|电商详情)/u.test(combined)) {
    return null;
  }

  const lines = assistantText
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);

  const sellingPoints: string[] = [];
  const seen = new Set<string>();
  const pushPoint = (raw: string) => {
    const cleaned = stripMarkdownDecorations(raw)
      .replace(/^(?:卖点|核心卖点|亮点|优势|首屏|模块\s*\d*|第\s*\d+\s*屏)\s*[:：\-—]?\s*/u, "")
      .trim()
      .slice(0, 120);
    if (cleaned.length < 4 || cleaned.length > 120) return;
    if (seen.has(cleaned)) return;
    seen.add(cleaned);
    sellingPoints.push(cleaned);
  };

  let inSellingSection = false;
  for (const line of lines) {
    if (FOLLOW_UP_TAIL_RE.test(line)) break;
    if (/^(?:#{1,4}\s*)?(?:[一二三四五六七八九十\d]+[、.．]\s*)?(?:核心卖点|商品卖点|详情页卖点|卖点提炼|分屏规划|详情页模块|画面与卖点)/u.test(line)) {
      inSellingSection = true;
      continue;
    }
    const isBullet = /^(?:[-•·*]|\d+[、.．])\s+/u.test(line);
    if (
      (inSellingSection && isBullet) ||
      /(?:核心卖点|卖点|面料|版型|工艺|屏\s*[:：]|模块\s*[:：])/u.test(line)
    ) {
      if (isBullet || /[:：]/.test(line)) {
        pushPoint(line);
      }
    }
    if (sellingPoints.length >= 8) break;
  }

  if (sellingPoints.length < 2) return null;

  const productName = extractFieldValue(assistantText, [
    "商品名称",
    "产品名称",
    "商品",
    "品名",
    "款名",
  ]);
  const category = extractFieldValue(assistantText, ["品类", "类目"]);
  const primaryColor = extractFieldValue(assistantText, ["主色", "颜色", "色系"]);
  const material = extractFieldValue(assistantText, ["面料成分", "面料", "材质"]);
  const brandName = extractFieldValue(assistantText, ["品牌名称", "品牌"]);
  const brandTone = extractFieldValue(assistantText, ["品牌调性", "风格调性", "视觉调性"]);
  const brandStory = extractFieldValue(assistantText, ["品牌故事", "品牌理念"]);

  const bookTitle = /《([^》]{2,32})》/u.exec(assistantText)?.[1]?.trim();
  const title = (productName || bookTitle || "电商详情页策划案").slice(0, 60);

  return {
    kind: "detail_copy",
    title,
    productName: productName || title,
    category,
    primaryColor,
    material,
    brandName,
    brandTone,
    brandStory,
    sellingPoints,
  };
}

/**
 * 从主对话回复中自动提取可直接衔接至 AIGC 创作工坊的结构化方案。
 * 普通问答返回 null，避免误挂操作条。
 */
export function extractChatAigcHandoff(
  assistantText: string,
  userText = "",
): ChatAigcHandoffPlan | null {
  const normalized = String(assistantText || "").trim();
  if (normalized.length < 40) return null;

  const timecodeMatches = normalized.match(TIMECODE_RANGE_RE) || [];
  const hasVisualTag =
    /(?:^|\n)\s*(?:[-•·*]\s*)?(?:\*\*)?(?:画面|镜头)(?:\*\*)?\s*[:：]/mu.test(
      normalized,
    );
  const hasDialogueTag =
    /(?:^|\n)\s*(?:[-•·*]\s*)?(?:\*\*)?(?:旁白|口播|台词|配音)(?:\*\*)?\s*[:：]/mu.test(
      normalized,
    );
  const sceneMarkers =
    normalized.match(
      /(?:^|\n)\s*(?:场\s*\d+\s*[|｜]|【[^】]{2,20}】|(?:分镜|镜头)\s*\d+)/gmu,
    ) || [];
  const episodeMatches =
    normalized.match(
      /(?:^|\n)\s*(?:#{1,4}\s*)?(?:\*\*)?第\s*[1-6一二三四五六]\s*集/gmu,
    ) || [];

  const isVideoScript =
    timecodeMatches.length >= 2 ||
    (hasVisualTag && hasDialogueTag) ||
    sceneMarkers.length >= 2 ||
    episodeMatches.length >= 2;

  if (isVideoScript) {
    const { cleanScript, cleanLines, rawHeadLines, creativeBrief } =
      splitScriptAndBrief(normalized);
    if (cleanScript.length < 20) return null;

    const combinedText = `${userText}\n${cleanScript}`;
    const aspectRatio = detectAspectRatio(combinedText);
    const episodes = splitEpisodes(cleanScript);
    const isMultiEpisode = episodes.length >= 2;
    const genre = detectGenre(combinedText, isMultiEpisode ? episodes.length : 1);
    const title = extractVideoTitle(rawHeadLines, userText, genre);

    let targetDurationSec = parseMaxTimecodeEndSec(cleanScript);
    if (!targetDurationSec) {
      const secMatch = /(?:约|共|时长|片长)?\s*(\d{2,3})\s*秒/.exec(
        `${userText}\n${cleanScript}`,
      );
      if (secMatch) {
        const parsed = Number(secMatch[1]);
        if (parsed >= 15 && parsed <= 180) {
          targetDurationSec = parsed;
        }
      }
    }

    let shotCount = 0;
    let totalDurationSec = 0;
    let singleShotsDialogue = "";
    if (isMultiEpisode) {
      for (const ep of episodes) {
        const epTarget = ep.targetDurationSec ?? 75;
        const epShotTarget = Math.max(
          6,
          Math.min(18, Math.round(epTarget / 7)),
        );
        const epShots = parseDramaScriptToShots(
          ep.scriptText,
          {},
          epShotTarget,
          epTarget,
        );
        shotCount += epShots.length;
        totalDurationSec += epShots.reduce((sum, s) => sum + s.durationSec, 0);
      }
    } else {
      const shotTarget = targetDurationSec
        ? Math.max(4, Math.min(12, Math.round(targetDurationSec / 7)))
        : 10;
      const shots = parseDramaScriptToShots(
        cleanScript,
        {},
        shotTarget,
        targetDurationSec,
      );
      if (shots.length === 0) {
        return extractDetailCopyPlan(normalized, userText);
      }
      shotCount = shots.length;
      totalDurationSec = shots.reduce((sum, s) => sum + s.durationSec, 0);
      singleShotsDialogue = shots
        .map((s) => s.dialogue.trim())
        .filter(Boolean)
        .join("\n");
    }

    const voLines: string[] = [];
    for (const rawLine of cleanLines) {
      const voMatch = VOICEOVER_LINE_RE.exec(rawLine);
      if (voMatch?.[1]) {
        const cleanedVo = stripQuotes(voMatch[1]);
        if (cleanedVo) voLines.push(cleanedVo);
      }
    }
    const voiceoverText = voLines.length
      ? voLines.join("\n")
      : Array.from(singleShotsDialogue).length >= 12
        ? singleShotsDialogue
        : "";

    const finalDuration =
      targetDurationSec ?? Math.max(10, Math.round(totalDurationSec));

    if (shotCount === 0) {
      return extractDetailCopyPlan(normalized, userText);
    }

    return {
      kind: "video_script",
      title,
      genre,
      aspectRatio,
      targetDurationSec: finalDuration,
      shotCount,
      episodeCount: isMultiEpisode ? episodes.length : 1,
      scriptText: cleanScript.slice(0, 20000),
      creativeBrief,
      voiceoverText: voiceoverText.slice(0, 1500),
      ...(isMultiEpisode ? { episodes } : {}),
    };
  }

  return extractDetailCopyPlan(normalized, userText);
}
