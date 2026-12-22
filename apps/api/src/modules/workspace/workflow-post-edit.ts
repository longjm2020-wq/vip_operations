import type {
  AiEditWorkflowInput,
  WorkflowEffect,
  WorkflowFilter,
  WorkflowMotion,
  WorkflowPolishConfig,
  WorkflowShot,
  WorkflowShotPostEdit,
  WorkflowSubtitleCue,
  WorkflowSubtitleStyle,
  WorkflowTransition,
} from "../../../../../packages/contracts/src/commerce-talk-workflow.js";
import {
  splitShotCaptionIntoCues,
  workflowEffects,
  workflowFilters,
  workflowMotions,
  workflowShotPostEditSchema,
  workflowSubtitleStyles,
  workflowTransitions,
} from "../../../../../packages/contracts/src/commerce-talk-workflow.js";

export type StyledSubtitleScene = {
  start: number;
  end: number;
  caption: string;
  subtitleStyle?: WorkflowSubtitleStyle;
  titleOverlay?: string;
  subtitlePosX?: number;
  subtitlePosY?: number;
  subtitleMaxChars?: number;
  subtitleCues?: WorkflowSubtitleCue[];
};

/**
 * 将商业视频精修参数映射为 FFmpeg 画面精修滤镜串：
 * 电影级调色曲线 + hqdn3d 轻量时域去噪 + unsharp 细节织物锐化。
 */
export function buildPolishVisualFilterExpr(
  polish?: WorkflowPolishConfig,
): string | null {
  if (!polish?.enabled) return null;
  const parts: string[] = [];
  switch (polish.colorGrade) {
    case "cinema_oriental":
      parts.push(
        "eq=contrast=1.08:brightness=-0.01:saturation=0.96,colorbalance=rs=-0.03:gs=0.02:bs=0.04:rh=0.05:gh=0.02:bh=-0.04",
      );
      break;
    case "luxury_clean":
      parts.push(
        "eq=contrast=1.06:brightness=0.02:saturation=0.94,colorbalance=rs=0.01:gs=0.01:bs=0.02",
      );
      break;
    case "douyin_vivid":
      parts.push(
        "eq=contrast=1.14:brightness=0.02:saturation=1.2,colorbalance=rs=0.03:gs=0.0:bs=-0.02",
      );
      break;
    case "film_kodak":
      parts.push(
        "eq=contrast=1.07:brightness=0.01:saturation=0.92,colorbalance=rs=0.07:gs=0.03:bs=-0.06",
      );
      break;
    default:
      break;
  }
  if (polish.visualPolish) {
    parts.push("hqdn3d=1.2:1.2:4:4", "unsharp=5:5:0.75:5:5:0.15");
  }
  return parts.length ? parts.join(",") : null;
}

/**
 * 将商业视频精修参数映射为 FFmpeg 音频母带滤镜串（取自 auto-editor 与 ffmpeg-normalize 精华）：
 * 可选收紧首尾死静音气口 + 85Hz 高通除闷 + 广播级人声动态压缩 + EBU R128 (-14 LUFS) 响度统一。
 */
export function buildPolishAudioFilterChain(
  polish?: WorkflowPolishConfig,
): string | null {
  if (!polish?.enabled) return null;
  const parts: string[] = [];
  if (polish.trimSilence) {
    parts.push(
      "silenceremove=start_periods=1:start_duration=0.12:start_threshold=-42dB:stop_periods=1:stop_duration=0.25:stop_threshold=-42dB",
    );
  }
  if (polish.audioMastering) {
    parts.push(
      "highpass=f=85",
      "acompressor=threshold=-18dB:ratio=2.4:attack=15:release=180",
      "loudnorm=I=-14:TP=-1.5:LRA=11",
    );
  }
  return parts.length ? parts.join(",") : null;
}

/** 将色彩滤镜枚举转换为标准 FFmpeg 视频滤镜表达式 */
export function buildColorFilterExpr(filter?: WorkflowFilter): string | null {
  switch (filter) {
    case "warm_fashion":
      return "eq=contrast=1.06:brightness=0.02:saturation=1.18,colorbalance=rs=0.06:gs=0.01:bs=-0.05";
    case "cool_editorial":
      return "eq=contrast=1.1:brightness=-0.01:saturation=0.92,colorbalance=rs=-0.05:gs=0.01:bs=0.07";
    case "vintage_film":
      return "eq=contrast=1.08:brightness=0.01:saturation=0.82,colorbalance=rs=0.08:gs=0.03:bs=-0.07";
    case "high_contrast":
      return "eq=contrast=1.22:brightness=0.02:saturation=1.24";
    case "soft_beauty":
      return "eq=contrast=0.96:brightness=0.05:saturation=1.08:gamma=1.04";
    case "bw_cinema":
      return "hue=s=0,eq=contrast=1.18:brightness=0.01";
    default:
      return null;
  }
}

/** 将画面特效枚举转换为标准 FFmpeg 滤镜表达式 */
export function buildEffectFilterExpr(effect?: WorkflowEffect): string | null {
  switch (effect) {
    case "vignette":
      return "vignette=angle=PI/4.5";
    case "flash_in":
      return "fade=t=in:st=0:d=0.18:color=white";
    case "rgb_shake":
      // 通过小幅高频裁剪位移模拟节奏感微震动
      return "scale=iw*1.04:ih*1.04,crop=iw/1.04:ih/1.04:x='(iw-ow)/2+6*sin(28*t)':y='(ih-oh)/2+4*cos(22*t)'";
    case "sharpen_pop":
      return "unsharp=5:5:1.15:5:5:0.2";
    case "film_grain":
      return "noise=alls=10:allf=t+u";
    case "glow_soft":
      return "eq=brightness=0.04:contrast=0.95,unsharp=3:3:-0.35:3:3:-0.15";
    default:
      return null;
  }
}

/**
 * 将运镜/关键帧动画枚举转换为 FFmpeg 动画滤镜表达式。
 * - 静态图片使用 zoompan 实现平滑 30fps Ken Burns 推拉摇移；
 * - 动态视频使用时间函数表达式驱动平滑缩放裁剪。
 */
export function buildMotionFilterExpr(
  motion: WorkflowMotion | undefined,
  kind: "video" | "image",
  width: number,
  height: number,
  durationSec: number,
): string | null {
  if (!motion || motion === "none") return null;
  const fps = 30;
  const totalFrames = Math.max(30, Math.round(durationSec * fps));

  if (kind === "image") {
    switch (motion) {
      case "zoom_in":
        return `zoompan=z='min(zoom+0.0012,1.18)':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=${totalFrames}:s=${width}x${height}:fps=${fps}`;
      case "zoom_out":
        return `zoompan=z='max(1.18-0.0012*on,1.0)':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=${totalFrames}:s=${width}x${height}:fps=${fps}`;
      case "pan_left":
        return `zoompan=z='1.12':x='(iw-iw/zoom)*(1-on/${totalFrames})':y='ih/2-(ih/zoom/2)':d=${totalFrames}:s=${width}x${height}:fps=${fps}`;
      case "pan_right":
        return `zoompan=z='1.12':x='(iw-iw/zoom)*(on/${totalFrames})':y='ih/2-(ih/zoom/2)':d=${totalFrames}:s=${width}x${height}:fps=${fps}`;
      case "pop_in":
        return `zoompan=z='if(lt(on,10),1.22-0.022*on,1.0)':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=${totalFrames}:s=${width}x${height}:fps=${fps}`;
      default:
        return null;
    }
  }

  // 视频片段运镜（保持 30fps，不破坏原视频帧率与时长）
  const dur = Math.max(1, durationSec).toFixed(2);
  switch (motion) {
    case "zoom_in":
      return `scale=w='trunc(${width}*(1+0.12*min(t/${dur},1))/2)*2':h='trunc(${height}*(1+0.12*min(t/${dur},1))/2)*2':eval=frame,crop=${width}:${height}`;
    case "zoom_out":
      return `scale=w='trunc(${width}*(1.12-0.12*min(t/${dur},1))/2)*2':h='trunc(${height}*(1.12-0.12*min(t/${dur},1))/2)*2':eval=frame,crop=${width}:${height}`;
    case "pan_left":
      return `scale=${Math.round(width * 1.12)}:${Math.round(height * 1.12)},crop=${width}:${height}:x='(iw-ow)*(1-min(t/${dur},1))':y='(ih-oh)/2'`;
    case "pan_right":
      return `scale=${Math.round(width * 1.12)}:${Math.round(height * 1.12)},crop=${width}:${height}:x='(iw-ow)*min(t/${dur},1)':y='(ih-oh)/2'`;
    case "pop_in":
      return `scale=w='trunc(${width}*(1+0.15*max(0,1-t/0.35))/2)*2':h='trunc(${height}*(1+0.15*max(0,1-t/0.35))/2)*2':eval=frame,crop=${width}:${height}`;
    default:
      return null;
  }
}

function subtitleTime(seconds: number) {
  const units = Math.round(Math.max(0, seconds) * 100);
  return `${Math.floor(units / 360000)}:${String(Math.floor(units / 6000) % 60).padStart(2, "0")}:${((units / 100) % 60).toFixed(2).padStart(5, "0")}`;
}

function escapeAssText(text: string): string {
  return text
    .replace(/\s+/gu, " ")
    .replace(/[\p{Cc}\p{Cf}]/gu, "")
    .replaceAll("{", "｛")
    .replaceAll("}", "｝")
    .replaceAll("\\", "＼")
    .trim();
}

/**
 * 将较长中文口播文案按标点与长度智能切分为适合短视频卡点的短句片段（默认每句 ≤ 14 字），
 * 并按各段字符权重单调连续分配起止时间戳。
 */
export function splitCaptionChunks(
  caption: string,
  startSec: number,
  endSec: number,
  maxChars = 14,
): Array<{ text: string; start: number; end: number }> {
  const safeStart = Math.max(0, Number.isFinite(startSec) ? startSec : 0);
  const safeEnd = Math.max(safeStart, Number.isFinite(endSec) ? endSec : safeStart);
  const duration = safeEnd - safeStart;
  const cleaned = escapeAssText(caption || "");
  if (!cleaned || duration <= 0.05) return [];

  const limit = Math.max(6, Math.min(28, Math.floor(maxChars)));
  const rawSegments = cleaned
    .split(/(?<=[，。！？；、：,!?])/u)
    .map((seg) => seg.trim())
    .filter(Boolean);

  const balancedSplit = (text: string): string[] => {
    const chars = Array.from(text);
    if (chars.length <= limit) return [text];
    const count = Math.ceil(chars.length / limit);
    const base = Math.floor(chars.length / count);
    const rem = chars.length % count;
    const out: string[] = [];
    let pos = 0;
    for (let i = 0; i < count; i++) {
      const size = base + (i < rem ? 1 : 0);
      const chunk = chars.slice(pos, pos + size).join("").trim();
      if (chunk) out.push(chunk);
      pos += size;
    }
    return out;
  };

  const pieces: string[] = [];
  for (const seg of rawSegments) {
    const chars = Array.from(seg);
    if (chars.length <= limit) {
      const prev = pieces.at(-1);
      if (prev && Array.from(prev).length + chars.length <= Math.min(limit, 12)) {
        pieces[pieces.length - 1] = `${prev}${seg}`;
      } else {
        pieces.push(seg);
      }
      continue;
    }
    pieces.push(...balancedSplit(seg));
  }
  const normalized = pieces.length ? pieces : [cleaned];
  const weights = normalized.map((p) => Math.max(1, Array.from(p).length));
  const totalWeight = weights.reduce((sum, w) => sum + w, 0);

  let cursor = safeStart;
  return normalized.map((text, idx) => {
    const isLast = idx === normalized.length - 1;
    const nextEnd = isLast
      ? safeEnd
      : Math.min(safeEnd, cursor + (duration * weights[idx]) / totalWeight);
    const item = {
      text,
      start: Number(cursor.toFixed(3)),
      end: Number(nextEnd.toFixed(3)),
    };
    cursor = nextEnd;
    return item;
  });
}

/**
 * 生成支持 5 种 AE 级动态样式的 ASS 字幕与顶部花字贴纸脚本：
 * - 自动按中文标点与 14 字短句切分，提升口播节奏感
 * - 按画幅宽度自动等比缩放字号（1080P 商业高清清晰度）
 */
export function makeStyledSubtitles(
  scenes: readonly StyledSubtitleScene[],
  duration: number,
  width = 720,
  height = 1280,
): string {
  const font =
    process.platform === "win32" ? "Microsoft YaHei" : "Noto Sans CJK SC";
  const fontScale = width >= 1080 ? 1.45 : width >= 900 ? 1.2 : 1;
  const sc = (n: number) => Math.round(n * fontScale);
  const events: string[] = [];

  for (const scene of scenes) {
    const startSec = Math.max(0, scene.start);
    const endSec = Math.min(scene.end, duration);
    if (endSec <= startSec) continue;

    const styleKey = scene.subtitleStyle || "classic";
    const sceneCues = scene.subtitleCues?.length
      ? scene.subtitleCues
          .map((cue) => {
            const cStart = Math.max(startSec, startSec + Math.max(0, cue.startSec));
            const cEnd = Math.min(endSec, startSec + Math.max(0, cue.endSec));
            return {
              text: escapeAssText(cue.text || ""),
              start: cStart,
              end: cEnd,
            };
          })
          .filter((cue) => cue.text && cue.end > cue.start + 0.03)
      : [];
    const chunks = sceneCues.length
      ? sceneCues
      : splitCaptionChunks(
          scene.caption || "",
          startSec,
          endSec,
          scene.subtitleMaxChars ?? 12,
        );
    const hasCustomPos =
      typeof scene.subtitlePosX === "number" ||
      typeof scene.subtitlePosY === "number";
    const posTag = hasCustomPos
      ? `\\an5\\pos(${Math.round((scene.subtitlePosX ?? 0.5) * width)},${Math.round((scene.subtitlePosY ?? 0.86) * height)})`
      : "";
    for (const chunk of chunks) {
      let styleName = "Classic";
      let body = posTag ? `{${posTag}}${chunk.text}` : chunk.text;
      if (styleKey === "hormozi_pop") {
        styleName = "HormoziPop";
        body = `{${posTag}\\fscx82\\fscy82\\t(0,130,\\fscx108\\fscy108)\\t(130,240,\\fscx100\\fscy100)}${chunk.text}`;
      } else if (styleKey === "karaoke_glow") {
        styleName = "KaraokeGlow";
        const chars = [...chunk.text];
        const perCharCs = Math.max(
          8,
          Math.round(((chunk.end - chunk.start) * 100) / Math.max(1, chars.length)),
        );
        const karaoke = chars.map((ch) => `{\\kf${perCharCs}}${ch}`).join("");
        body = posTag ? `{${posTag}}${karaoke}` : karaoke;
      } else if (styleKey === "minimal_bar") {
        styleName = "MinimalBar";
        body = `{${posTag}\\fad(120,120)}${chunk.text}`;
      } else if (styleKey === "neon_pink") {
        styleName = "NeonPink";
        body = `{${posTag}\\fscx92\\fscy92\\t(0,150,\\fscx103\\fscy103)\\t(150,260,\\fscx100\\fscy100)}${chunk.text}`;
      }
      events.push(
        `Dialogue: 0,${subtitleTime(chunk.start)},${subtitleTime(chunk.end)},${styleName},,0,0,0,,${body}`,
      );
    }

    const overlay = escapeAssText(scene.titleOverlay || "");
    if (overlay) {
      const overlayEnd = Math.min(endSec, startSec + 3.2);
      const animatedTitle = `{\\an8\\pos(${Math.round(width / 2)},${Math.round(height * 0.13)})\\fscx75\\fscy75\\fad(150,220)\\t(0,180,\\fscx105\\fscy105)\\t(180,320,\\fscx100\\fscy100)}${overlay}`;
      events.push(
        `Dialogue: 1,${subtitleTime(startSec)},${subtitleTime(overlayEnd)},TitleBadge,,0,0,0,,${animatedTitle}`,
      );
    }
  }

  if (!events.length) return "";
  return [
    "[Script Info]",
    "ScriptType: v4.00+",
    `PlayResX: ${width}`,
    `PlayResY: ${height}`,
    "WrapStyle: 0",
    "",
    "[V4+ Styles]",
    "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding",
    `Style: Classic,${font},${sc(37)},&H00FFFFFF,&H00FFFFFF,&H00161616,&H80161616,-1,0,0,0,100,100,0,0,1,${sc(3)},1,2,${sc(46)},${sc(46)},${Math.round(height * 0.082)},1`,
    `Style: HormoziPop,${font},${sc(44)},&H0018E5FF,&H00FFFFFF,&H000D0D0D,&H80000000,-1,0,0,0,100,100,1,0,1,${sc(4)},2,2,${sc(40)},${sc(40)},${Math.round(height * 0.094)},1`,
    `Style: KaraokeGlow,${font},${sc(40)},&H0048F0FF,&H00E8E8E8,&H00161616,&H80000000,-1,0,0,0,100,100,0,0,1,${sc(3)},1,2,${sc(44)},${sc(44)},${Math.round(height * 0.088)},1`,
    `Style: MinimalBar,${font},${sc(34)},&H00FFFFFF,&H00FFFFFF,&H00000000,&H99101218,0,0,0,0,100,100,1,0,3,${sc(8)},0,2,${sc(48)},${sc(48)},${Math.round(height * 0.075)},1`,
    `Style: NeonPink,${font},${sc(41)},&H00FFFFFF,&H00FFFFFF,&H00B538FF,&H80220A33,-1,0,0,0,100,100,1,0,1,${sc(4)},2,2,${sc(44)},${sc(44)},${Math.round(height * 0.089)},1`,
    `Style: TitleBadge,${font},${sc(46)},&H0026EEFF,&H00FFFFFF,&H0012141C,&H9912141C,-1,0,0,0,100,100,2,0,1,${sc(4)},2,8,${sc(40)},${sc(40)},${Math.round(height * 0.094)},1`,
    "",
    "[Events]",
    "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
    ...events,
    "",
  ].join("\n");
}

/**
 * 确定性智能后期剪辑编排器（用于快捷预设及 LLM 不可用时的零失败兜底）。
 */
export function buildHeuristicPostEditPlan(
  shots: readonly WorkflowShot[],
  input: Pick<AiEditWorkflowInput, "instruction" | "preset">,
): {
  summary: string;
  postEditDefaults: Partial<WorkflowShotPostEdit>;
  shotEdits: Record<string, WorkflowShotPostEdit>;
} {
  const text = `${input.preset} ${input.instruction}`.toLowerCase();
  const isVintage = input.preset === "vintage_fashion" || /复古|胶片|氛围/.test(text);
  const isEditorial = input.preset === "editorial_cool" || /高级|杂志|冷调|极简/.test(text);
  const isClean = input.preset === "clean_talk" || /干货|清晰|简约|口播/.test(text);

  const baseFilter: WorkflowFilter = isVintage
    ? "vintage_film"
    : isEditorial
      ? "cool_editorial"
      : isClean
        ? "soft_beauty"
        : "warm_fashion";

  const baseSubtitle: WorkflowSubtitleStyle = isVintage
    ? "minimal_bar"
    : isEditorial
      ? "minimal_bar"
      : isClean
        ? "karaoke_glow"
        : "hormozi_pop";

  const transitionsPool: WorkflowTransition[] = isClean
    ? ["fade", "dissolve"]
    : isEditorial
      ? ["fadeblack", "fade", "dissolve"]
      : ["slideleft", "zoomin", "wipeleft", "fade"];

  const shotEdits: Record<string, WorkflowShotPostEdit> = {};
  shots.forEach((shot, index) => {
    const isFirst = index === 0;
    const isLast = index === shots.length - 1;
    const transition: WorkflowTransition = isFirst
      ? "none"
      : transitionsPool[index % transitionsPool.length];
    const effect: WorkflowEffect = isFirst
      ? isClean
        ? "none"
        : "flash_in"
      : isVintage
        ? "film_grain"
        : shot.type === "product_insert"
          ? "sharpen_pop"
          : isEditorial
            ? "vignette"
            : "none";
    const motion: WorkflowMotion = isFirst
      ? "pop_in"
      : isLast
        ? "zoom_in"
        : shot.type === "product_insert"
          ? index % 2 === 0
            ? "zoom_in"
            : "pan_left"
          : shot.type === "broll_video"
            ? "zoom_out"
            : "none";

    shotEdits[shot.id] = workflowShotPostEditSchema.parse({
      transition,
      transitionDurationSec: isClean ? 0.35 : 0.4,
      filter: baseFilter,
      effect,
      motion,
      subtitleStyle: baseSubtitle,
      titleOverlay: isFirst ? (shot.title || "爆款穿搭推荐").slice(0, 14) : "",
    });
  });

  const presetNames: Record<AiEditWorkflowInput["preset"], string> = {
    douyin_viral: "抖音爆款快节奏剪辑",
    editorial_cool: "高级杂志冷调剪辑",
    vintage_fashion: "复古胶片穿搭剪辑",
    clean_talk: "极简干货口播剪辑",
    custom: "AI 自定义智能剪辑",
  };

  return {
    summary: `已应用「${presetNames[input.preset]}」方案：全局 ${baseFilter} 调色、${baseSubtitle} 动态字幕，并为 ${shots.length} 个分镜自动分配转场、特效与运镜关键帧。`,
    postEditDefaults: {
      filter: baseFilter,
      subtitleStyle: baseSubtitle,
      transition: transitionsPool[0],
      transitionDurationSec: 0.4,
    },
    shotEdits,
  };
}

/** 校验并清洗 LLM 返回的剪辑 JSON，确保 100% 符合枚举约束 */
export function sanitizeAiPostEditResponse(
  raw: Record<string, unknown>,
  shots: readonly WorkflowShot[],
  fallback: ReturnType<typeof buildHeuristicPostEditPlan>,
) {
  const validTrans = new Set<string>(workflowTransitions);
  const validFilters = new Set<string>(workflowFilters);
  const validEffects = new Set<string>(workflowEffects);
  const validMotions = new Set<string>(workflowMotions);
  const validSubs = new Set<string>(workflowSubtitleStyles);

  const rawShots = Array.isArray(raw.shots)
    ? (raw.shots as Array<Record<string, unknown>>)
    : [];
  const byId = new Map<string, Record<string, unknown>>();
  for (const item of rawShots) {
    if (typeof item?.id === "string") byId.set(item.id, item);
  }

  const shotEdits: Record<string, WorkflowShotPostEdit> = {};
  for (const shot of shots) {
    const fb = fallback.shotEdits[shot.id] || workflowShotPostEditSchema.parse({});
    const item = byId.get(shot.id) || {};
    const post = (item.postEdit && typeof item.postEdit === "object"
      ? item.postEdit
      : item) as Record<string, unknown>;

    shotEdits[shot.id] = workflowShotPostEditSchema.parse({
      transition: validTrans.has(String(post.transition))
        ? (post.transition as WorkflowTransition)
        : fb.transition,
      transitionDurationSec:
        typeof post.transitionDurationSec === "number" &&
        Number.isFinite(post.transitionDurationSec)
          ? Math.min(1.5, Math.max(0.2, post.transitionDurationSec))
          : fb.transitionDurationSec,
      filter: validFilters.has(String(post.filter))
        ? (post.filter as WorkflowFilter)
        : fb.filter,
      effect: validEffects.has(String(post.effect))
        ? (post.effect as WorkflowEffect)
        : fb.effect,
      motion: validMotions.has(String(post.motion))
        ? (post.motion as WorkflowMotion)
        : fb.motion,
      subtitleStyle: validSubs.has(String(post.subtitleStyle))
        ? (post.subtitleStyle as WorkflowSubtitleStyle)
        : fb.subtitleStyle,
      titleOverlay:
        typeof post.titleOverlay === "string"
          ? post.titleOverlay.trim().slice(0, 24)
          : fb.titleOverlay,
    });
  }

  return {
    summary:
      typeof raw.summary === "string" && raw.summary.trim()
        ? raw.summary.trim().slice(0, 240)
        : fallback.summary,
    postEditDefaults: fallback.postEditDefaults,
    shotEdits,
  };
}

/**
 * 将当前工作流的全部时间轴分镜、字幕、花字、滤镜、特效、转场与关键帧动画
 * 编译为标准 Adobe After Effects ExtendScript (.jsx) 自动化工程脚本。
 * 用户可直接在 AE 中通过「文件 → 脚本 → 运行脚本文件」一键生成完整合成。
 */
export function buildAfterEffectsScript(workflow: {
  id: string;
  title: string;
  aspectRatio?: string;
  shots: readonly WorkflowShot[];
}): string {
  const aspect = workflow.aspectRatio || "9:16";
  const [compW, compH] =
    aspect === "16:9"
      ? [1920, 1080]
      : aspect === "3:4"
        ? [1080, 1440]
        : aspect === "4:3"
          ? [1440, 1080]
          : aspect === "1:1"
            ? [1080, 1080]
            : [1080, 1920];
  const fps = 30;

  let cursor = 0;
  const shotSpecs = workflow.shots.map((shot, idx) => {
    const dur = Math.max(2, Number(shot.durationSec) || 5);
    const pe = shot.postEdit || workflowShotPostEditSchema.parse({});
    const overlap = idx > 0 && pe.transition !== "none" ? Math.min(pe.transitionDurationSec, dur / 2) : 0;
    const start = Math.max(0, cursor - overlap);
    cursor = start + dur;
    const cues = shot.subtitleCues?.length
      ? shot.subtitleCues.map((c) => ({
          text: c.text,
          start: Number((start + Math.max(0, c.startSec)).toFixed(2)),
          end: Number(Math.min(start + dur, start + Math.max(0.1, c.endSec)).toFixed(2)),
        }))
      : splitShotCaptionIntoCues(
          shot.caption || "",
          dur,
          pe.subtitleMaxChars ?? 12,
          start,
        ).map((c) => ({
          text: c.text,
          start: Number(c.startSec.toFixed(2)),
          end: Number(c.endSec.toFixed(2)),
        }));
    return {
      id: shot.id,
      title: shot.title || shot.id,
      type: shot.type,
      caption: shot.caption || "",
      cues,
      start: Number(start.toFixed(2)),
      duration: Number(dur.toFixed(2)),
      postEdit: pe,
    };
  });

  const totalDuration = Math.max(5, Number(cursor.toFixed(2)));
  const safeJson = JSON.stringify(
    {
      workflowId: workflow.id,
      compName: `${workflow.title || "XUTI_AI_Edit"}_AE`,
      width: compW,
      height: compH,
      fps,
      totalDuration,
      shots: shotSpecs,
    },
    null,
    2,
  );

  return `/**
 * XUTI AI 代码自动化智能剪辑 · Adobe After Effects ExtendScript (.jsx)
 * 使用方法：打开 Adobe After Effects → 文件(File) → 脚本(Scripts) → 运行脚本文件(Run Script File)
 * 功能：自动创建合成、按时间轴排布分镜占位/素材图层、绑定关键帧运镜动画、转场淡入淡出、花字贴纸与动态字幕图层。
 */
(function buildXutiAeComposition() {
  var spec = ${safeJson};
  app.beginUndoGroup("XUTI AI 自动智能剪辑合成");
  try {
    var project = app.project || app.newProject();
    var comp = project.items.addComp(
      spec.compName,
      spec.width,
      spec.height,
      1.0,
      spec.totalDuration,
      spec.fps
    );
    comp.bgColor = [0.06, 0.07, 0.09];

    for (var i = 0; i < spec.shots.length; i++) {
      var s = spec.shots[i];
      var pe = s.postEdit || {};

      // 1. 创建分镜占位合成层（可直接在 AE 中 Alt+拖拽替换为真实 MP4/图片素材）
      var layerColor = (i % 2 === 0) ? [0.14, 0.17, 0.24] : [0.18, 0.15, 0.24];
      var clipLayer = comp.layers.addSolid(
        layerColor,
        s.id + " - " + s.title + " [" + (pe.filter || "none") + "]",
        spec.width,
        spec.height,
        1.0,
        s.duration
      );
      clipLayer.startTime = s.start;
      clipLayer.inPoint = s.start;
      clipLayer.outPoint = s.start + s.duration;

      // 2. 自动写入关键帧运镜动画（Scale / Position）
      var transform = clipLayer.property("ADBE Transform Group");
      var scaleProp = transform.property("ADBE Scale");
      var posProp = transform.property("ADBE Position");
      var opacityProp = transform.property("ADBE Opacity");

      if (pe.motion === "zoom_in") {
        scaleProp.setValueAtTime(s.start, [100, 100]);
        scaleProp.setValueAtTime(s.start + s.duration, [114, 114]);
      } else if (pe.motion === "zoom_out") {
        scaleProp.setValueAtTime(s.start, [114, 114]);
        scaleProp.setValueAtTime(s.start + s.duration, [100, 100]);
      } else if (pe.motion === "pop_in") {
        scaleProp.setValueAtTime(s.start, [120, 120]);
        scaleProp.setValueAtTime(s.start + 0.35, [100, 100]);
      } else if (pe.motion === "pan_left" || pe.motion === "pan_right") {
        scaleProp.setValue([112, 112]);
        var shift = pe.motion === "pan_left" ? 55 : -55;
        posProp.setValueAtTime(s.start, [spec.width / 2 + shift, spec.height / 2]);
        posProp.setValueAtTime(s.start + s.duration, [spec.width / 2 - shift, spec.height / 2]);
      }

      // 3. 转场过渡（叠化 / 滑入关键帧）
      if (i > 0 && pe.transition && pe.transition !== "none") {
        var td = Math.min(pe.transitionDurationSec || 0.4, s.duration / 2);
        opacityProp.setValueAtTime(s.start, 0);
        opacityProp.setValueAtTime(s.start + td, 100);
        if (pe.transition === "slideleft" || pe.transition === "slideright") {
          var offsetX = pe.transition === "slideleft" ? spec.width * 0.35 : -spec.width * 0.35;
          posProp.setValueAtTime(s.start, [spec.width / 2 + offsetX, spec.height / 2]);
          posProp.setValueAtTime(s.start + td, [spec.width / 2, spec.height / 2]);
        }
      }

      // 4. 创建按时间顺序分句输出的动态口播字幕图层（同步用户自定义摆放坐标）
      var subList = (s.cues && s.cues.length) ? s.cues : (s.caption ? [{ text: s.caption, start: s.start, end: s.start + s.duration }] : []);
      var subPosX = typeof pe.subtitlePosX === "number" ? pe.subtitlePosX : 0.5;
      var subPosY = typeof pe.subtitlePosY === "number" ? pe.subtitlePosY : 0.86;
      for (var ci = 0; ci < subList.length; ci++) {
        var cue = subList[ci];
        if (!cue.text || cue.end <= cue.start) continue;
        var textLayer = comp.layers.addText(cue.text);
        textLayer.name = "字幕_" + s.id + "_" + (ci + 1);
        textLayer.inPoint = cue.start;
        textLayer.outPoint = cue.end;
        var textProp = textLayer.property("ADBE Text Properties").property("ADBE Text Document");
        var textDoc = textProp.value;
        textDoc.fontSize = pe.subtitleStyle === "hormozi_pop" ? 68 : 54;
        textDoc.fillColor = pe.subtitleStyle === "hormozi_pop" ? [1, 0.9, 0.1] : [1, 1, 1];
        textDoc.strokeColor = [0.06, 0.06, 0.08];
        textDoc.strokeWidth = 6;
        textDoc.applyStroke = true;
        textDoc.justification = ParagraphJustification.CENTER_JUSTIFY;
        textProp.setValue(textDoc);
        var tTrans = textLayer.property("ADBE Transform Group");
        tTrans.property("ADBE Position").setValue([spec.width * subPosX, spec.height * subPosY]);
        if (pe.subtitleStyle === "hormozi_pop" || pe.subtitleStyle === "neon_pink") {
          var tScale = tTrans.property("ADBE Scale");
          tScale.setValueAtTime(cue.start, [82, 82]);
          tScale.setValueAtTime(Math.min(cue.end, cue.start + 0.14), [108, 108]);
          tScale.setValueAtTime(Math.min(cue.end, cue.start + 0.26), [100, 100]);
        }
      }

      // 5. 创建顶部卖点花字贴纸图层
      if (pe.titleOverlay) {
        var badgeLayer = comp.layers.addText(pe.titleOverlay);
        badgeLayer.name = "花字_" + s.id;
        badgeLayer.inPoint = s.start;
        badgeLayer.outPoint = Math.min(s.start + s.duration, s.start + 3.2);
        var bProp = badgeLayer.property("ADBE Text Properties").property("ADBE Text Document");
        var bDoc = bProp.value;
        bDoc.fontSize = 74;
        bDoc.fillColor = [1, 0.92, 0.18];
        bDoc.strokeColor = [0.08, 0.09, 0.12];
        bDoc.strokeWidth = 7;
        bDoc.applyStroke = true;
        bDoc.justification = ParagraphJustification.CENTER_JUSTIFY;
        bProp.setValue(bDoc);
        var bTrans = badgeLayer.property("ADBE Transform Group");
        bTrans.property("ADBE Position").setValue([spec.width / 2, spec.height * 0.16]);
        var bScale = bTrans.property("ADBE Scale");
        bScale.setValueAtTime(s.start, [75, 75]);
        bScale.setValueAtTime(s.start + 0.18, [106, 106]);
        bScale.setValueAtTime(s.start + 0.32, [100, 100]);
      }
    }

    comp.openInViewer();
    alert("XUTI AI 剪辑合成已生成，共 " + spec.shots.length + " 个分镜与动态字幕图层！");
  } finally {
    app.endUndoGroup();
  }
})();
`;
}

/**
 * 构建剪映专业版（JianyingPro / CapCut）兼容的草稿 JSON 文件集，
 * 使用微秒级（μs）时间轴协议组织视频主轨、智能短句字幕轨与花字贴纸轨。
 */
export function buildJianyingDraftFiles(workflow: {
  id: string;
  title: string;
  aspectRatio?: string;
  polishConfig?: WorkflowPolishConfig;
  shots: readonly WorkflowShot[];
}): {
  draftContentJson: string;
  draftMetaInfoJson: string;
  otioTimelineJson: string;
  readmeText: string;
  durationUs: number;
  width: number;
  height: number;
} {
  const ratio = workflow.aspectRatio || "9:16";
  const [width, height] =
    ratio === "16:9"
      ? [1920, 1080]
      : ratio === "3:4"
        ? [1080, 1440]
        : ratio === "4:3"
          ? [1440, 1080]
          : ratio === "1:1"
            ? [1080, 1080]
            : [1080, 1920];
  const US = 1_000_000;
  const nowUs = Date.now() * 1000;
  const fps = workflow.polishConfig?.smoothFps === 60 ? 60 : 30;

  const videos: Array<Record<string, unknown>> = [];
  const audios: Array<Record<string, unknown>> = [];
  const texts: Array<Record<string, unknown>> = [];
  const transitions: Array<Record<string, unknown>> = [];
  const videoSegments: Array<Record<string, unknown>> = [];
  const audioSegments: Array<Record<string, unknown>> = [];
  const subtitleSegments: Array<Record<string, unknown>> = [];
  const titleSegments: Array<Record<string, unknown>> = [];
  const otioClips: Array<Record<string, unknown>> = [];

  let cursorSec = 0;
  workflow.shots.forEach((shot, idx) => {
    const durSec = Math.max(1, Number(shot.durationSec) || 5);
    const pe = shot.postEdit || workflowShotPostEditSchema.parse({});
    const startUs = Math.round(cursorSec * US);
    const durUs = Math.round(durSec * US);
    const vidMatId = `mat-video-${idx + 1}`;
    videos.push({
      id: vidMatId,
      type: shot.clipAssetId ? "video" : "photo",
      path: `media/${shot.id}.mp4`,
      material_name: shot.title || shot.id,
      duration: durUs,
      width,
      height,
    });
    const extraRefs: string[] = [];
    if (idx > 0 && pe.transition && pe.transition !== "none") {
      const trId = `mat-trans-${idx + 1}`;
      transitions.push({
        id: trId,
        type: "transition",
        name: pe.transition,
        duration: Math.round(Math.min(1.5, Math.max(0.2, pe.transitionDurationSec || 0.4)) * US),
        is_overlap: true,
      });
      extraRefs.push(trId);
    }
    videoSegments.push({
      id: `seg-video-${idx + 1}`,
      material_id: vidMatId,
      target_timerange: { start: startUs, duration: durUs },
      source_timerange: { start: 0, duration: durUs },
      speed: 1.0,
      volume: shot.audioMuted ? 0.0 : 1.0,
      extra_material_refs: extraRefs,
      render_index: 0,
    });

    if (shot.audioAssetId) {
      const audMatId = `mat-audio-${idx + 1}`;
      audios.push({
        id: audMatId,
        type: "extract_music",
        path: `media/audio/${shot.id}.mp3`,
        name: shot.audioLabel || `${shot.id}_配音`,
        duration: durUs,
      });
      audioSegments.push({
        id: `seg-audio-${idx + 1}`,
        material_id: audMatId,
        target_timerange: { start: startUs, duration: durUs },
        source_timerange: { start: 0, duration: durUs },
        speed: 1.0,
        volume: 1.0,
        render_index: 1000,
      });
    }

    const subPosX =
      typeof pe.subtitlePosX === "number"
        ? Number(((pe.subtitlePosX - 0.5) * 2).toFixed(3))
        : 0;
    const subPosY =
      typeof pe.subtitlePosY === "number"
        ? Number(((0.5 - pe.subtitlePosY) * 2).toFixed(3))
        : -0.72;
    const chunks = shot.subtitleCues?.length
      ? shot.subtitleCues
          .map((cue) => ({
            text: cue.text,
            start: cursorSec + Math.max(0, cue.startSec),
            end: Math.min(cursorSec + durSec, cursorSec + Math.max(0, cue.endSec)),
          }))
          .filter((cue) => cue.text && cue.end > cue.start + 0.03)
      : splitCaptionChunks(
          shot.caption || "",
          cursorSec,
          cursorSec + durSec,
          pe.subtitleMaxChars ?? 12,
        );
    chunks.forEach((chunk, ci) => {
      const tMatId = `mat-sub-${idx + 1}-${ci + 1}`;
      texts.push({
        id: tMatId,
        type: "subtitle",
        content: JSON.stringify({
          text: chunk.text,
          styles: [
            {
              fill: {
                content: {
                  render_type: "solid",
                  solid: {
                    alpha: 1.0,
                    color: pe.subtitleStyle === "hormozi_pop" ? [1.0, 0.9, 0.1] : [1.0, 1.0, 1.0],
                  },
                },
              },
              range: [0, chunk.text.length],
              size: pe.subtitleStyle === "hormozi_pop" ? 10 : 8,
            },
          ],
        }),
        alignment: 1,
        font_size: pe.subtitleStyle === "hormozi_pop" ? 10 : 8,
      });
      const cStart = Math.round(chunk.start * US);
      const cDur = Math.max(100_000, Math.round((chunk.end - chunk.start) * US));
      subtitleSegments.push({
        id: `seg-sub-${idx + 1}-${ci + 1}`,
        material_id: tMatId,
        target_timerange: { start: cStart, duration: cDur },
        clip: { transform: { x: subPosX, y: subPosY } },
        render_index: 14000,
      });
    });

    if (pe.titleOverlay?.trim()) {
      const hMatId = `mat-title-${idx + 1}`;
      const badge = pe.titleOverlay.trim();
      texts.push({
        id: hMatId,
        type: "text",
        content: JSON.stringify({
          text: badge,
          styles: [
            {
              fill: {
                content: {
                  render_type: "solid",
                  solid: { alpha: 1.0, color: [1.0, 0.92, 0.2] },
                },
              },
              range: [0, badge.length],
              size: 11,
            },
          ],
        }),
        alignment: 1,
        font_size: 11,
      });
      titleSegments.push({
        id: `seg-title-${idx + 1}`,
        material_id: hMatId,
        target_timerange: {
          start: startUs,
          duration: Math.round(Math.min(durSec, 3.2) * US),
        },
        clip: { transform: { x: 0, y: 0.68 } },
        render_index: 15000,
      });
    }
    otioClips.push({
      OTIO_SCHEMA: "Clip.1",
      name: `${shot.id} · ${shot.title || "分镜"}`,
      source_range: {
        start_time: { value: 0, rate: fps },
        duration: { value: Math.round(durSec * fps), rate: fps },
      },
      media_reference: {
        target_url: `media/${shot.id}.mp4`,
      },
      metadata: {
        xuti: {
          shotId: shot.id,
          startSec: Number(cursorSec.toFixed(3)),
          durationSec: durSec,
          transition: pe.transition,
          filter: pe.filter,
          effect: pe.effect,
          motion: pe.motion,
          audioMuted: Boolean(shot.audioMuted),
          audioFile: shot.audioAssetId ? `media/audio/${shot.id}.mp3` : null,
          audioEmotion: shot.audioEmotionLabel || null,
          audioInstruction: shot.audioInstruction || null,
          audioRate: shot.audioRate ?? null,
          audioPitch: shot.audioPitch ?? null,
          cues: chunks.map((c) => ({
            text: c.text,
            start: Number(c.start.toFixed(3)),
            end: Number(c.end.toFixed(3)),
          })),
        },
      },
    });
    cursorSec += durSec;
  });

  const durationUs = Math.max(US, Math.round(cursorSec * US));
  const draftId = `XUTI-${String(workflow.id).slice(0, 8)}`;
  const draftContent = {
    id: draftId,
    name: `${workflow.title || "XUTI_成片"}_剪映草稿`,
    duration: durationUs,
    fps,
    platform: { os: "windows", app_id: 3704, app_source: "lv" },
    canvas_config: { width, height, ratio },
    materials: {
      videos,
      audios,
      texts,
      transitions,
      effects: [],
    },
    tracks: [
      { id: "track-video-main", type: "video", flag: 0, segments: videoSegments },
      ...(audioSegments.length
        ? [{ id: "track-audio-voiceover", type: "audio", flag: 0, segments: audioSegments }]
        : []),
      ...(subtitleSegments.length
        ? [{ id: "track-subtitle-main", type: "text", flag: 0, segments: subtitleSegments }]
        : []),
      ...(titleSegments.length
        ? [{ id: "track-title-badge", type: "text", flag: 0, segments: titleSegments }]
        : []),
    ],
  };

  const otioTimeline = {
    OTIO_SCHEMA: "Timeline.1",
    name: `${workflow.title || "XUTI_成片"}_OTIO`,
    global_start_time: { value: 0, rate: fps },
    metadata: {
      xuti: {
        workflowId: workflow.id,
        resolution: `${width}x${height}`,
        aspectRatio: ratio,
        fps,
        polishConfig: workflow.polishConfig || null,
      },
    },
    tracks: {
      OTIO_SCHEMA: "Stack.1",
      children: [
        {
          OTIO_SCHEMA: "Track.1",
          name: "VideoMain",
          kind: "Video",
          children: otioClips,
        },
      ],
    },
  };

  const draftMetaInfo = {
    draft_id: draftId,
    draft_name: draftContent.name,
    draft_fold_path: "",
    tm_draft_create: nowUs,
    tm_draft_modified: nowUs,
    tm_duration: durationUs,
    draft_resolution: `${width}x${height}`,
    draft_fps: fps,
  };

  const readmeText = [
    "XUTI AI 剪映专业版草稿导入说明",
    "================================",
    `草稿名称：${draftContent.name}`,
    `目标画幅：${width} x ${height}（${ratio}），${fps}fps，共 ${workflow.shots.length} 个分镜，${audioSegments.length} 条独立情绪配音轨`,
    "",
    "包含文件：",
    "- draft_content.json / draft_meta_info.json：剪映专业版多轨草稿（视频主轨 + 独立配音轨 + 智能短句字幕轨 + 卖点花字轨）",
    "- media/audio/*.mp3：已绑定的 AI 情绪配音真实音频文件（解压即可直接播放）",
    "- timeline_otio_lite.json：精简 OpenTimelineIO 时间线清单（含转场、调色、情绪指令与切点，可供达芬奇/Premiere/脚本联动）",
    "",
    "导入步骤：",
    "1. 将本压缩包解压为独立文件夹，复制放入剪映专业版的草稿目录（设置 → 全局设置 → 草稿位置）。",
    "2. 重启剪映专业版，即可在草稿箱看到已按时间轴排好的视频主轨、独立情绪配音轨、智能短句字幕轨与卖点花字轨。",
    "3. 在剪映内按提示一键替换 media/ 下的真实分镜素材（或配合本机成片素材微调），3 分钟即可完成投流定稿。",
    "",
  ].join("\n");

  return {
    draftContentJson: JSON.stringify(draftContent, null, 2),
    draftMetaInfoJson: JSON.stringify(draftMetaInfo, null, 2),
    otioTimelineJson: JSON.stringify(otioTimeline, null, 2),
    readmeText,
    durationUs,
    width,
    height,
  };
}
