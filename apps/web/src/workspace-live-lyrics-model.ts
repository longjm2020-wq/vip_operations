/**
 * 工作台首页实况副驾「小序歌词式逐句滚动」纯函数模型。
 *
 * 设计目标：
 * 1. 将小序在实况语音（流式增量 delta）或「看屏问」（整段返回）中的回复拆分为节奏均匀的短句；
 * 2. 剥离句尾冗余逗号/句号（保留问号与感叹号语气），呈现如音乐歌词般干净通透的视觉观感；
 * 3. 保持每句稳定的唯一 id，使 React DOM 节点在 activeIndex 推进时能够通过 CSS transform + opacity
 *    物理连续地「从下方渐显升入中心 → 向上滚动渐隐退出」。
 */

export type LiveLyricCaptionInput = {
  key: string;
  source: "user" | "model";
  text: string;
};

export type LiveLyricHudAnswerInput = {
  key: string;
  text: string;
};

export type LiveLyricLine = {
  id: string;
  turnKey: string;
  text: string;
};

const MAX_LYRIC_LINES = 16;
const LONG_CLAUSE_SPLIT_THRESHOLD = 20;
const MIN_SUBCLAUSE_CHARS = 6;

/** 去除开头的「小序：」前缀及句尾无语气标点，保持歌词行干净纯粹。 */
export function cleanLyricSegment(raw: string): string {
  const trimmed = raw
    .replace(/^\s*小序\s*[：:]\s*/, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!trimmed) return "";
  // 去掉末尾普通停顿标点（，、。；：,.;:），保留？！与闭合引号/括号
  return trimmed.replace(/[，、。；：,.;:]+\s*$/u, "").trim();
}

/** 将过长的复合分句在逗号/顿号处二次切分为呼吸感舒适的短句歌词。 */
function splitLongClause(clause: string): string[] {
  const normalized = clause.trim();
  if (normalized.length <= LONG_CLAUSE_SPLIT_THRESHOLD) {
    const cleaned = cleanLyricSegment(normalized);
    return cleaned ? [cleaned] : [];
  }

  const parts = normalized.split(/([，、,]\s*)/u);
  if (parts.length <= 1) {
    const cleaned = cleanLyricSegment(normalized);
    return cleaned ? [cleaned] : [];
  }

  const result: string[] = [];
  let buffer = "";
  for (let i = 0; i < parts.length; i += 2) {
    const body = parts[i] ?? "";
    const sep = parts[i + 1] ?? "";
    const candidate = buffer + body + sep;
    const remaining = parts.slice(i + 2).join("").trim();
    if (
      candidate.trim().length >= MIN_SUBCLAUSE_CHARS &&
      (candidate.trim().length >= 13 || remaining.length >= 10) &&
      remaining.length >= MIN_SUBCLAUSE_CHARS
    ) {
      const cleaned = cleanLyricSegment(candidate);
      if (cleaned) result.push(cleaned);
      buffer = "";
    } else {
      buffer = candidate;
    }
  }
  if (buffer.trim()) {
    const cleaned = cleanLyricSegment(buffer);
    if (cleaned) result.push(cleaned);
  }
  return result;
}

/**
 * 将小序的一段回复文本拆分为适合逐句滚动展示的歌词短句列表。
 */
export function splitReplyIntoLyricLines(raw: string): string[] {
  if (!raw) return [];
  const stripped = raw
    .replace(/^\s*小序\s*[：:]\s*/, "")
    .replace(/\r\n/g, "\n")
    .trim();
  if (!stripped) return [];

  // 先按强句界（句号、问号、感叹号、分号、省略号、换行）切分，同时保留句末问号/感叹号
  const primaryChunks: string[] = [];
  let current = "";
  for (let i = 0; i < stripped.length; i++) {
    const ch = stripped[i]!;
    if (ch === "\n") {
      if (current.trim()) primaryChunks.push(current);
      current = "";
      continue;
    }
    current += ch;
    if (/[。！？；!?;]/u.test(ch)) {
      // 吞掉连续的语气标点或闭合引号（如 ！” 或 ？））
      while (
        i + 1 < stripped.length &&
        /[。！？!?）”」』"']/u.test(stripped[i + 1]!)
      ) {
        current += stripped[++i]!;
      }
      if (current.trim()) primaryChunks.push(current);
      current = "";
      continue;
    }
    if (ch === "…" && stripped[i + 1] === "…") {
      current += stripped[++i]!;
      if (current.trim()) primaryChunks.push(current);
      current = "";
    }
  }
  if (current.trim()) {
    primaryChunks.push(current);
  }

  const lines: string[] = [];
  for (const chunk of primaryChunks) {
    for (const sub of splitLongClause(chunk)) {
      if (sub) lines.push(sub);
    }
  }
  return lines;
}

/**
 * 从实况副驾字幕队列与桌面看屏问答回执中提取仅属于「小序回复」的稳定歌词行序列。
 */
export function extractModelLyricEntries(params: {
  captions: readonly LiveLyricCaptionInput[];
  hudAnswer?: LiveLyricHudAnswerInput | null;
}): LiveLyricLine[] {
  const all: LiveLyricLine[] = [];

  for (const cap of params.captions) {
    if (cap.source !== "model") continue;
    const segments = splitReplyIntoLyricLines(cap.text);
    for (let idx = 0; idx < segments.length; idx++) {
      all.push({
        id: `${cap.key}#${idx}`,
        turnKey: cap.key,
        text: segments[idx]!,
      });
    }
  }

  if (params.hudAnswer?.text) {
    const answerSegments = splitReplyIntoLyricLines(params.hudAnswer.text);
    for (let idx = 0; idx < answerSegments.length; idx++) {
      all.push({
        id: `${params.hudAnswer.key}#${idx}`,
        turnKey: params.hudAnswer.key,
        text: answerSegments[idx]!,
      });
    }
  }

  return all.slice(-MAX_LYRIC_LINES);
}

/**
 * 按单句字数估算自然阅读/跟读步进时长（毫秒），用于整段回复逐句平滑滚动。
 */
export function computeLyricStepDurationMs(lineText: string): number {
  const len = lineText.trim().length;
  return Math.min(2800, Math.max(1350, Math.round(len * 115)));
}
