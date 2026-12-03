#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
小序桌面助手受控批量视频剪辑脚本。
通过 imageio_ffmpeg 内置静态 FFmpeg（shell=False）处理本地视频素材，高清成片留在本地目录并抽帧回传 2x2 关键帧预览图。
"""

import argparse
import datetime
import json
import subprocess
import sys
import time
from pathlib import Path

import cv2
import imageio_ffmpeg
import numpy as np
from PIL import Image

SUPPORTED_EXTS = {".mp4", ".mov", ".mkv", ".avi", ".m4v", ".webm"}
SKIP_DIR_PREFIXES = ("小序精修_", "小序剪辑_")

ASPECT_DIMENSIONS = {
    "9:16": (1080, 1920),
    "16:9": (1920, 1080),
    "1:1": (1080, 1080),
    "3:4": (1080, 1440),
}


def report_progress(pct: int, stage: str) -> None:
    pct_clamped = max(0, min(100, int(pct)))
    clean_stage = stage.replace("\r", " ").replace("\n", " ").strip()
    print(f"PROGRESS {pct_clamped} {clean_stage}", flush=True)


def safe_subdir_name(raw: str, prefix: str) -> str:
    cleaned = (raw or "").strip()
    if cleaned and not any(ch in cleaned for ch in '\\/:*?"<>|\r\n\t') and ".." not in cleaned:
        return cleaned[:80]
    stamp = datetime.datetime.now().strftime("%Y%m%d_%H%M%S")
    return f"{prefix}_{stamp}"


def collect_source_videos(input_dir: Path) -> dict[str, Path]:
    if not input_dir.exists() or not input_dir.is_dir():
        raise FileNotFoundError(f"输入目录不存在：{input_dir}")
    result: dict[str, Path] = {}
    for entry in sorted(input_dir.iterdir(), key=lambda p: p.name.lower()):
        if entry.is_file() and entry.suffix.lower() in SUPPORTED_EXTS:
            result[entry.name] = entry
    return result


def build_atempo_filters(speed: float) -> list[str]:
    remaining = float(speed)
    parts: list[str] = []
    while remaining > 2.0 + 1e-6:
        parts.append("atempo=2.0")
        remaining /= 2.0
    while remaining < 0.5 - 1e-6:
        parts.append("atempo=0.5")
        remaining /= 0.5
    if abs(remaining - 1.0) > 1e-3:
        parts.append(f"atempo={remaining:.4f}")
    return parts


def has_audio_stream(video_path: Path, ffmpeg_exe: str) -> bool:
    proc = subprocess.run(
        [ffmpeg_exe, "-hide_banner", "-i", str(video_path)],
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        encoding="utf-8",
        errors="ignore",
        shell=False,
    )
    return "Audio:" in (proc.stderr or "")


def render_clip(
    ffmpeg_exe: str,
    src_path: Path,
    out_path: Path,
    *,
    start_sec: float,
    end_sec: float | None,
    speed: float,
    aspect_ratio: str,
    fit_mode: str,
    brightness: float,
    contrast: float,
    saturation: float,
    mute: bool,
    fade_sec: float,
    max_duration_sec: float,
) -> None:
    out_path.parent.mkdir(parents=True, exist_ok=True)
    cmd = [ffmpeg_exe, "-y", "-hide_banner", "-loglevel", "error"]
    if start_sec > 0:
        cmd.extend(["-ss", f"{start_sec:.3f}"])
    cmd.extend(["-i", str(src_path)])

    raw_duration = None
    if end_sec is not None and end_sec > start_sec:
        raw_duration = end_sec - start_sec
    effective_limit = (
        min(raw_duration, max_duration_sec * speed)
        if raw_duration is not None
        else max_duration_sec * speed
    )
    cmd.extend(["-t", f"{effective_limit:.3f}"])

    v_filters: list[str] = []
    if abs(speed - 1.0) > 1e-3:
        v_filters.append(f"setpts={1.0 / speed:.4f}*PTS")

    dims = ASPECT_DIMENSIONS.get(aspect_ratio)
    if dims is not None:
        tw, th = dims
        if fit_mode == "crop":
            v_filters.append(
                f"scale={tw}:{th}:force_original_aspect_ratio=increase,crop={tw}:{th}"
            )
        else:
            # pad_blur 或 pad_black 统一保持中心完整画面
            v_filters.append(
                f"scale={tw}:{th}:force_original_aspect_ratio=decrease,pad={tw}:{th}:(ow-iw)/2:(oh-ih)/2:black"
            )

    if abs(brightness) > 1e-3 or abs(contrast - 1.0) > 1e-3 or abs(saturation - 1.0) > 1e-3:
        v_filters.append(
            f"eq=brightness={brightness:.3f}:contrast={contrast:.3f}:saturation={saturation:.3f}"
        )

    if fade_sec > 0.05:
        v_filters.append(f"fade=t=in:st=0:d={fade_sec:.2f}")

    v_filters.append("fps=30,format=yuv420p")

    if dims is not None and fit_mode == "pad_blur":
        tw, th = dims
        other_filters = [f for f in v_filters if not f.startswith(f"scale={tw}:{th}")]
        pre = ",".join(other_filters)
        filter_complex = (
            f"[0:v]split=2[bg][fg];"
            f"[bg]scale={tw}:{th}:force_original_aspect_ratio=increase,crop={tw}:{th},boxblur=20:5[bgb];"
            f"[fg]scale={tw}:{th}:force_original_aspect_ratio=decrease[fgs];"
            f"[bgb][fgs]overlay=(W-w)/2:(H-h)/2"
            + (f",{pre}" if pre else "")
            + "[vout]"
        )
        cmd.extend(["-filter_complex", filter_complex, "-map", "[vout]"])
    else:
        cmd.extend(["-vf", ",".join(v_filters), "-map", "0:v:0"])

    if mute or not has_audio_stream(src_path, ffmpeg_exe):
        cmd.append("-an")
    else:
        a_filters = build_atempo_filters(speed)
        if a_filters:
            cmd.extend(["-af", ",".join(a_filters)])
        cmd.extend(["-map", "0:a:0?", "-c:a", "aac", "-ar", "44100", "-ac", "2", "-b:a", "128k"])

    cmd.extend(["-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-movflags", "+faststart", str(out_path)])
    proc = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, encoding="utf-8", errors="ignore", shell=False)
    if proc.returncode != 0 or not out_path.exists():
        raise RuntimeError(f"FFmpeg 剪辑失败（{src_path.name}）：{(proc.stderr or '').strip()[:240]}")


def make_video_contact_sheet(video_path: Path, dest: Path) -> tuple[int, int]:
    cap = cv2.VideoCapture(str(video_path))
    if not cap.isOpened():
        raise RuntimeError(f"无法读取生成成片以抽取关键帧：{video_path.name}")
    try:
        frame_count = int(cap.get(cv2.CAP_PROP_FRAME_COUNT) or 0)
        vw = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH) or 1080)
        vh = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT) or 1920)
        targets = [0.1, 0.35, 0.65, 0.9]
        tiles: list[np.ndarray] = []
        cell_w = 560
        cell_h = max(240, min(720, int(round(cell_w * (vh / max(1, vw))))))
        for ratio in targets:
            pos = int(frame_count * ratio) if frame_count > 4 else 0
            cap.set(cv2.CAP_PROP_POS_FRAMES, pos)
            ok, frame = cap.read()
            if not ok or frame is None:
                continue
            rgb = cv2.cvtColor(frame, cv2.COLOR_BGR2RGB)
            resized = cv2.resize(rgb, (cell_w, cell_h), interpolation=cv2.INTER_AREA)
            tiles.append(resized)
        if not tiles:
            raise RuntimeError(f"未能从 {video_path.name} 抽取有效视频帧")
        while len(tiles) < 4:
            tiles.append(tiles[-1])
        top = np.concatenate([tiles[0], tiles[1]], axis=1)
        bottom = np.concatenate([tiles[2], tiles[3]], axis=1)
        grid = np.concatenate([top, bottom], axis=0)
        h, w = grid.shape[:2]
        scale = min(1.0, 1280.0 / max(h, w))
        if scale < 1.0:
            grid = cv2.resize(grid, (max(1, int(w * scale)), max(1, int(h * scale))), interpolation=cv2.INTER_AREA)
        dest.parent.mkdir(parents=True, exist_ok=True)
        Image.fromarray(grid, mode="RGB").save(dest, format="JPEG", quality=82, optimize=True)
        return vw, vh
    finally:
        cap.release()


def run(config_path: Path) -> None:
    started = time.time()
    config = json.loads(config_path.read_text(encoding="utf-8"))
    params = config["params"]
    input_dir = Path(params["inputDir"])
    preview_dir = Path(config["previewDir"])
    manifest_path = Path(config["manifestPath"])
    preview_dir.mkdir(parents=True, exist_ok=True)

    ffmpeg_exe = imageio_ffmpeg.get_ffmpeg_exe()
    report_progress(5, "正在扫描本机视频素材目录")
    video_map = collect_source_videos(input_dir)
    if not video_map:
        raise RuntimeError(f"文件夹中未找到可剪辑的视频文件（支持 mp4/mov/mkv/avi）：{input_dir}")

    subdir = safe_subdir_name(params.get("outputSubdir", ""), "小序剪辑")
    output_dir = input_dir / subdir
    output_dir.mkdir(parents=True, exist_ok=True)

    clips = list(params.get("clips") or [])
    if not clips:
        clips = [
            {"fileName": name, "startSec": 0.0, "endSec": None, "speed": 1.0}
            for name in video_map.keys()
        ]

    aspect = str(params.get("aspectRatio", "9:16"))
    fit_mode = str(params.get("fitMode", "crop"))
    brightness = float(params.get("brightness", 0.0))
    contrast = float(params.get("contrast", 1.04))
    saturation = float(params.get("saturation", 1.05))
    mute = bool(params.get("mute", False))
    fade_sec = float(params.get("fadeSec", 0.0))
    max_duration = float(params.get("maxDurationSec", 60.0))
    merge_clips = bool(params.get("mergeClips", False)) and len(clips) > 1
    max_preview = max(1, min(8, int(params.get("maxPreviewCount", 4))))

    rendered_paths: list[Path] = []
    written_outputs: list[dict] = []
    total = len(clips)

    for idx, clip in enumerate(clips):
        fname = str(clip["fileName"])
        src = video_map.get(fname)
        if not src:
            raise FileNotFoundError(f"输入目录中找不到指定视频文件：{fname}")
        pct = 10 + int((idx / total) * 72)
        report_progress(pct, f"正在剪辑第 {idx + 1}/{total} 段：{fname}")
        out_name = f"clip_{idx + 1:02d}_{src.stem}.mp4" if merge_clips else f"{src.stem}_精剪.mp4"
        out_path = (output_dir / "_segments" / out_name) if merge_clips else (output_dir / out_name)
        render_clip(
            ffmpeg_exe,
            src,
            out_path,
            start_sec=float(clip.get("startSec", 0.0)),
            end_sec=clip.get("endSec"),
            speed=float(clip.get("speed", 1.0)),
            aspect_ratio=aspect,
            fit_mode=fit_mode,
            brightness=brightness,
            contrast=contrast,
            saturation=saturation,
            mute=mute,
            fade_sec=fade_sec,
            max_duration_sec=max_duration,
        )
        rendered_paths.append(out_path)
        if not merge_clips:
            written_outputs.append(
                {
                    "source": fname,
                    "outputPath": str(out_path),
                    "bytes": out_path.stat().st_size,
                }
            )

    final_videos = rendered_paths
    if merge_clips and rendered_paths:
        report_progress(84, "正在合并全部视频片段为成片")
        concat_file = output_dir / "_segments" / "concat_list.txt"
        concat_lines = [
            f"file '{str(p.resolve()).replace(chr(39), chr(39) + chr(92) + chr(39) + chr(39))}'"
            for p in rendered_paths
        ]
        concat_file.write_text("\n".join(concat_lines), encoding="utf-8")
        merged_out = output_dir / "合成成片.mp4"
        proc = subprocess.run(
            [
                ffmpeg_exe,
                "-y",
                "-hide_banner",
                "-loglevel",
                "error",
                "-f",
                "concat",
                "-safe",
                "0",
                "-i",
                str(concat_file),
                "-c",
                "copy",
                "-movflags",
                "+faststart",
                str(merged_out),
            ],
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            encoding="utf-8",
            errors="ignore",
            shell=False,
        )
        if proc.returncode != 0 or not merged_out.exists():
            raise RuntimeError(f"片段合并失败：{(proc.stderr or '').strip()[:240]}")
        final_videos = [merged_out]
        written_outputs = [
            {
                "source": "merged",
                "outputPath": str(merged_out),
                "bytes": merged_out.stat().st_size,
            }
        ]

    previews: list[dict] = []
    for idx, video_file in enumerate(final_videos[:max_preview]):
        report_progress(90 + int((idx / max(1, len(final_videos))) * 6), f"生成关键帧预览：{video_file.name}")
        prev_file = preview_dir / f"video_preview_{idx + 1:02d}_{video_file.stem}.jpg"
        vw, vh = make_video_contact_sheet(video_file, prev_file)
        previews.append(
            {
                "previewPath": str(prev_file),
                "fileName": prev_file.name,
                "originalName": video_file.name,
                "width": vw,
                "height": vh,
                "originalBytes": video_file.stat().st_size,
            }
        )

    duration = round(time.time() - started, 2)
    manifest = {
        "localOutputDir": str(output_dir),
        "sourceCount": len(clips),
        "outputCount": len(written_outputs),
        "outputs": written_outputs,
        "previews": previews,
        "durationSec": duration,
        "note": str(params.get("note") or ""),
    }
    manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")
    report_progress(96, f"本机视频剪辑完成（{len(written_outputs)} 支成片），准备回传关键帧预览")


def main() -> None:
    parser = argparse.ArgumentParser(description="小序受控本机批量视频剪辑")
    parser.add_argument("--config", required=True, help="JSON 配置文件路径")
    args = parser.parse_args()
    run(Path(args.config))


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        print(f"ERROR {exc}", file=sys.stderr, flush=True)
        sys.exit(1)
