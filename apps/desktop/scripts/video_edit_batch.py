#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
小序桌面助手受控批量视频剪辑与商业混剪脚本（GPU/多核并发 + xfade 转场 + 时尚电子 BGM 引擎）。
支持两种核心模式：
1. montage（默认多镜头商业混剪）：自动分析目录素材并避开废镜、HDR->Rec.709 色彩映射、
   防裁头主体构图、动态推镜/缓放运镜、杂志质感调色锐化、xfade 多风格转场拼接，
   并自动混入本地音乐或内置 4 套时尚电子节拍 BGM，产出 N 条差异化高清成片与关键帧拼图。
2. single（单片段精剪/直连模式）：向后兼容按单个视频或指定 clips 列表逐条导出或首尾合并。
"""

import argparse
import concurrent.futures
import datetime
import json
import math
import os
import re
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import wave
from dataclasses import dataclass
from pathlib import Path

import cv2
import imageio_ffmpeg
import numpy as np
from PIL import Image

SUPPORTED_EXTS = {".mp4", ".mov", ".mkv", ".avi", ".m4v", ".webm"}
SUPPORTED_AUDIO_EXTS = {".mp3", ".wav", ".m4a", ".aac", ".flac", ".ogg"}
PROGRESS_LOCK = threading.Lock()

ASPECT_DIMENSIONS = {
    "9:16": (1080, 1920),
    "16:9": (1920, 1080),
    "1:1": (1080, 1080),
    "3:4": (1080, 1440),
}

FASHION_TRANSITIONS = [
    "fadewhite",
    "smoothleft",
    "dissolve",
    "zoomin",
    "wipeleft",
    "slideright",
]

CPU_FALLBACK_SPEC = (
    "libx264",
    "CPU 多核 libx264",
    False,
    ["-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-threads", "0"],
)

HW_ENCODER_CANDIDATES: list[tuple[str, str, list[str]]] = [
    (
        "h264_nvenc",
        "NVIDIA NVENC 显卡加速",
        ["-c:v", "h264_nvenc", "-preset", "p4", "-rc", "vbr", "-cq", "21"],
    ),
    (
        "h264_nvenc",
        "NVIDIA NVENC 显卡加速",
        ["-c:v", "h264_nvenc", "-preset", "fast", "-qp", "21"],
    ),
    (
        "h264_qsv",
        "Intel QSV 硬件加速",
        ["-c:v", "h264_qsv", "-preset", "veryfast", "-global_quality", "21"],
    ),
    (
        "h264_amf",
        "AMD AMF 显卡加速",
        ["-c:v", "h264_amf", "-quality", "balanced", "-rc", "cqp", "-qp_i", "21", "-qp_p", "21"],
    ),
]


@dataclass
class VideoMeta:
    """单个源视频探测后的基础元数据与高光锚点信息。"""

    name: str
    path: Path
    duration: float
    width: int
    height: int
    is_hdr: bool
    has_audio: bool
    highlight_times: list[float]


def report_progress(pct: int, stage: str) -> None:
    """向桌面端标准输出上报进度百分比与阶段提示。"""
    pct_clamped = max(0, min(100, int(pct)))
    clean_stage = stage.replace("\r", " ").replace("\n", " ").strip()
    with PROGRESS_LOCK:
        print(f"PROGRESS {pct_clamped} {clean_stage}", flush=True)


def safe_subdir_name(raw: str, prefix: str) -> str:
    """生成安全的输出子目录名，防止路径穿越和非法文件名字符。"""
    cleaned = (raw or "").strip()
    if cleaned and not any(ch in cleaned for ch in '\\/:*?"<>|\r\n\t') and ".." not in cleaned:
        return cleaned[:80]
    stamp = datetime.datetime.now().strftime("%Y%m%d_%H%M%S")
    return f"{prefix}_{stamp}"


def collect_source_videos(input_dir: Path) -> dict[str, Path]:
    """扫描输入目录顶层全部受支持的视频文件。"""
    if not input_dir.exists() or not input_dir.is_dir():
        raise FileNotFoundError(f"输入目录不存在：{input_dir}")
    result: dict[str, Path] = {}
    for entry in sorted(input_dir.iterdir(), key=lambda p: p.name.lower()):
        if entry.is_file() and entry.suffix.lower() in SUPPORTED_EXTS:
            result[entry.name] = entry
    return result


def probe_best_h264_encoder(ffmpeg_exe: str) -> tuple[str, str, bool, list[str]]:
    """实测探测本机可用 H.264 硬件编码器；失败自动回退多核 libx264。"""
    try:
        enc_proc = subprocess.run(
            [ffmpeg_exe, "-hide_banner", "-encoders"],
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            encoding="utf-8",
            errors="ignore",
            timeout=5,
            shell=False,
        )
        listed = enc_proc.stdout or ""
    except Exception:
        return CPU_FALLBACK_SPEC

    for name, label, args in HW_ENCODER_CANDIDATES:
        if name not in listed:
            continue
        test_cmd = [
            ffmpeg_exe,
            "-hide_banner",
            "-loglevel",
            "error",
            "-f",
            "lavfi",
            "-i",
            "color=c=black:s=256x256:r=30:d=0.1",
            "-frames:v",
            "1",
            "-pix_fmt",
            "yuv420p",
            *args,
            "-f",
            "null",
            "-",
        ]
        try:
            probe = subprocess.run(
                test_cmd,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                text=True,
                encoding="utf-8",
                errors="ignore",
                timeout=4,
                shell=False,
            )
            if probe.returncode == 0:
                return (name, label, True, args)
        except Exception:
            continue

    return CPU_FALLBACK_SPEC


def parse_ffmpeg_media_info(video_path: Path, ffmpeg_exe: str) -> tuple[float, int, int, bool, bool]:
    """使用 ffmpeg -i 快速读取视频时长、宽高、HDR 标记及是否存在音轨。"""
    proc = subprocess.run(
        [ffmpeg_exe, "-hide_banner", "-i", str(video_path)],
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        encoding="utf-8",
        errors="ignore",
        timeout=10,
        shell=False,
    )
    info = proc.stderr or ""
    dur = 0.0
    dm = re.search(r"Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)", info)
    if dm:
        dur = int(dm.group(1)) * 3600 + int(dm.group(2)) * 60 + float(dm.group(3))

    w, h = 1080, 1920
    is_hdr = False
    for line in info.splitlines():
        if "Video:" in line:
            rm = re.search(r"(\d{3,5})x(\d{3,5})", line)
            if rm:
                w, h = int(rm.group(1)), int(rm.group(2))
            lower_line = line.lower()
            if any(k in lower_line for k in ("bt2020", "arib-std-b67", "smpte2084", "yuv420p10le")):
                is_hdr = True
            break

    if "rotation of -90" in info or "rotation of 90" in info:
        if w > h:
            w, h = h, w

    has_audio = "Audio:" in info
    return max(0.5, dur), w, h, is_hdr, has_audio


def sample_highlight_anchors(video_path: Path, duration: float) -> list[float]:
    """跳过开头结尾晃动废镜，抽样 3 个时间点评估清晰度以返回优选高光起始时间。"""
    if duration <= 3.5:
        return [0.0]

    safe_start = 1.2 if duration > 6.0 else 0.35
    safe_end = max(safe_start + 1.5, duration - 1.2)
    span = safe_end - safe_start
    candidates = [
        round(safe_start + span * ratio, 2)
        for ratio in (0.12, 0.42, 0.72)
    ]

    cap = cv2.VideoCapture(str(video_path))
    if not cap.isOpened():
        return candidates

    scored: list[tuple[float, float]] = []
    try:
        fps = float(cap.get(cv2.CAP_PROP_FPS) or 30.0)
        for t in candidates:
            cap.set(cv2.CAP_PROP_POS_FRAMES, max(0, int(t * fps)))
            ok, frame = cap.read()
            if not ok or frame is None:
                scored.append((t, 0.0))
                continue
            small = cv2.resize(frame, (160, 280), interpolation=cv2.INTER_AREA)
            gray = cv2.cvtColor(small, cv2.COLOR_BGR2GRAY)
            sharpness = float(cv2.Laplacian(gray, cv2.CV_64F).var())
            mean_luma = float(np.mean(gray))
            # 过滤极端欠曝或全白过曝帧
            luma_penalty = 1.0 if 35.0 <= mean_luma <= 225.0 else 0.35
            scored.append((t, sharpness * luma_penalty))
    finally:
        cap.release()

    scored.sort(key=lambda pair: pair[1], reverse=True)
    return [t for t, _ in scored] if scored else candidates


def analyze_source_videos(
    video_map: dict[str, Path],
    ffmpeg_exe: str,
) -> list[VideoMeta]:
    """并发解析全部素材元数据与高光起始时间戳。"""
    names = list(video_map.keys())
    max_workers = min(8, max(2, len(names)))

    def inspect_one(name: str) -> VideoMeta:
        path = video_map[name]
        dur, w, h, is_hdr, has_audio = parse_ffmpeg_media_info(path, ffmpeg_exe)
        anchors = sample_highlight_anchors(path, dur)
        return VideoMeta(
            name=name,
            path=path,
            duration=dur,
            width=w,
            height=h,
            is_hdr=is_hdr,
            has_audio=has_audio,
            highlight_times=anchors,
        )

    metas_by_name: dict[str, VideoMeta] = {}
    with concurrent.futures.ThreadPoolExecutor(max_workers=max_workers) as pool:
        futs = {pool.submit(inspect_one, name): name for name in names}
        for fut in concurrent.futures.as_completed(futs):
            meta = fut.result()
            metas_by_name[meta.name] = meta

    return [metas_by_name[name] for name in names]


def build_atempo_filters(speed: float) -> list[str]:
    """构造合规范围内（0.5~2.0）的音频变速滤镜链。"""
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


def build_color_grade_filters(
    color_preset: str,
    brightness: float,
    contrast: float,
    saturation: float,
) -> list[str]:
    """生成风格化调色与面料清晰度增强滤镜序列。"""
    filters: list[str] = []
    preset = (color_preset or "fashion_editorial").lower()

    if preset == "fashion_editorial":
        # 时尚杂志质感：高光微暖通透、阴影微冷高级、保留原始高光层次并锐化服装面料细节
        filters.append("colorbalance=rs=0.015:gs=0.005:bs=0.02:rm=-0.005:gm=0.0:bm=0.005:rh=0.02:gh=0.01:bh=-0.01")
        filters.append(f"eq=brightness={brightness:.3f}:contrast={max(1.04, contrast * 1.03):.3f}:saturation={max(1.05, saturation * 1.05):.3f}")
        filters.append("cas=strength=0.26")
        filters.append("vignette=angle=PI/7.0")
    elif preset == "clean_bright":
        filters.append(f"eq=brightness={brightness + 0.04:.3f}:contrast={max(1.02, contrast):.3f}:saturation={max(1.03, saturation):.3f}:gamma=1.04")
        filters.append("cas=strength=0.22")
    elif preset == "warm_film":
        filters.append("colorbalance=rs=0.04:gs=0.01:bs=-0.03:rh=0.05:gh=0.02:bh=-0.03")
        filters.append(f"eq=brightness={brightness + 0.01:.3f}:contrast={max(1.05, contrast * 1.03):.3f}:saturation={max(0.96, saturation * 0.96):.3f}")
        filters.append("vignette=angle=PI/5.5")
    else:
        if abs(brightness) > 1e-3 or abs(contrast - 1.0) > 1e-3 or abs(saturation - 1.0) > 1e-3:
            filters.append(
                f"eq=brightness={brightness:.3f}:contrast={contrast:.3f}:saturation={saturation:.3f}"
            )
    return filters


def build_shot_filter_chain(
    *,
    is_hdr: bool,
    hdr_tonemap: bool,
    speed: float,
    aspect_ratio: str,
    fit_mode: str,
    motion_style: str,
    motion_dir: str,
    shot_duration: float,
    color_preset: str,
    brightness: float,
    contrast: float,
    saturation: float,
    fade_in_sec: float = 0.0,
) -> str:
    """构建单个分镜的完整视频滤镜链（含时间轴归零、HDR映射、构图防裁头、动态运镜与调色）。"""
    filters: list[str] = []

    # 1. 时间戳归零 + 变速，并先行统一为 30fps（减少后续 HDR 转换与调色 50% 算力）
    if abs(speed - 1.0) > 1e-3:
        filters.append(f"setpts=(PTS-STARTPTS)/{speed:.4f},fps=30")
    else:
        filters.append("setpts=PTS-STARTPTS,fps=30")

    dims = ASPECT_DIMENSIONS.get(aspect_ratio)
    if dims is not None:
        tw, th = dims
        if fit_mode == "crop":
            # 防裁头构图：先行缩小到目标竖屏尺寸，并优先偏上 22% 对齐以保护人物头部
            filters.append(
                f"scale={tw}:{th}:force_original_aspect_ratio=increase,crop={tw}:{th}:(iw-ow)/2:(ih-oh)*0.22"
            )
        else:
            filters.append(
                f"scale={tw}:{th}:force_original_aspect_ratio=decrease,pad={tw}:{th}:(ow-iw)/2:(oh-ih)/2:black"
            )

    # 2. 若源素材为 iPhone HLG/PQ HDR 10-bit，在目标分辨率后做 Mobius Rec.709 映射（画质通透且提速 4~8 倍）
    if is_hdr and hdr_tonemap:
        filters.append(
            "zscale=t=linear:npl=400,format=gbrpf32le,zscale=p=bt709,tonemap=tonemap=mobius:param=0.3:desat=0,zscale=t=bt709:m=bt709:r=tv,format=yuv420p"
        )

    if dims is not None:
        tw, th = dims
        # 3. 轻柔运镜（推近 / 拉远），避免机械死板定格
        if motion_style != "none" and fit_mode == "crop":
            zoom_span = 0.07 if motion_style == "dynamic_zoom" else 0.035
            dur_safe = max(0.8, shot_duration)
            if motion_dir == "in":
                zoom_expr = f"1+{zoom_span:.3f}*min(1\\,t/{dur_safe:.3f})"
            else:
                zoom_expr = f"{1.0 + zoom_span:.3f}-{zoom_span:.3f}*min(1\\,t/{dur_safe:.3f})"
            filters.append(
                f"scale=w='trunc({tw}*({zoom_expr})/2)*2':h='trunc({th}*({zoom_expr})/2)*2':eval=frame,crop={tw}:{th}:(iw-{tw})/2:(ih-{th})*0.26"
            )

    filters.extend(build_color_grade_filters(color_preset, brightness, contrast, saturation))

    if fade_in_sec > 0.05:
        filters.append(f"fade=t=in:st=0:d={fade_in_sec:.2f}")

    filters.extend(["setsar=1", "settb=AVTB", "format=yuv420p"])
    return ",".join(filters)


def render_single_shot_segment(
    ffmpeg_exe: str,
    meta: VideoMeta,
    out_path: Path,
    *,
    encoder_spec: tuple[str, str, bool, list[str]],
    start_sec: float,
    output_duration: float,
    speed: float,
    aspect_ratio: str,
    fit_mode: str,
    motion_style: str,
    motion_dir: str,
    color_preset: str,
    brightness: float,
    contrast: float,
    saturation: float,
    keep_audio: bool,
    hdr_tonemap: bool,
    fade_in_sec: float = 0.0,
) -> str:
    """将源视频的指定高光片段规范化渲染为统一样式的中间片段，支持 HDR/硬件编码双重自动回退。"""
    out_path.parent.mkdir(parents=True, exist_ok=True)
    enc_name, _, is_hw, enc_args = encoder_spec

    source_need_dur = output_duration * max(speed, 0.25)
    safe_start = max(0.0, min(start_sec, max(0.0, meta.duration - 1.2)))
    # 中间过渡片段若为 CPU 编码，优先 ultrafast crf=15 避免二遍重复压缩慢与画质损耗
    fast_mid_enc = (
        enc_args
        if is_hw
        else ["-c:v", "libx264", "-preset", "ultrafast", "-crf", "15", "-threads", "0"]
    )
    attempts = [
        (hdr_tonemap and meta.is_hdr, enc_name, fast_mid_enc),
        (False, enc_name, fast_mid_enc),
    ]
    if is_hw:
        attempts.append((False, CPU_FALLBACK_SPEC[0], ["-c:v", "libx264", "-preset", "ultrafast", "-crf", "15", "-threads", "0"]))

    last_err = ""
    for try_hdr, try_enc_name, try_enc_args in attempts:
        vf = build_shot_filter_chain(
            is_hdr=meta.is_hdr,
            hdr_tonemap=try_hdr,
            speed=speed,
            aspect_ratio=aspect_ratio,
            fit_mode=fit_mode,
            motion_style=motion_style,
            motion_dir=motion_dir,
            shot_duration=output_duration,
            color_preset=color_preset,
            brightness=brightness,
            contrast=contrast,
            saturation=saturation,
            fade_in_sec=fade_in_sec,
        )
        cmd = [ffmpeg_exe, "-y", "-hide_banner", "-loglevel", "error"]
        if safe_start > 0.02:
            cmd.extend(["-ss", f"{safe_start:.3f}"])
        cmd.extend(["-t", f"{source_need_dur + 0.15:.3f}", "-i", str(meta.path)])
        cmd.extend(["-vf", vf, "-map", "0:v:0"])
        if keep_audio and meta.has_audio:
            a_filters = build_atempo_filters(speed)
            if a_filters:
                cmd.extend(["-af", ",".join(a_filters)])
            cmd.extend(["-map", "0:a:0?", "-c:a", "aac", "-ar", "44100", "-ac", "2", "-b:a", "128k"])
        else:
            cmd.append("-an")
        cmd.extend([
            "-t", f"{output_duration:.3f}",
            "-color_primaries", "bt709", "-color_trc", "bt709", "-colorspace", "bt709",
            *try_enc_args,
            str(out_path),
        ])

        proc = subprocess.run(
            cmd,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            encoding="utf-8",
            errors="ignore",
            shell=False,
        )
        if proc.returncode == 0 and out_path.exists() and out_path.stat().st_size > 0:
            return try_enc_name
        last_err = (proc.stderr or "").strip()
        try:
            if out_path.exists():
                out_path.unlink()
        except Exception:
            pass

    raise RuntimeError(f"分镜渲染失败（{meta.name}）：{last_err[:240]}")


def synthesize_fashion_bgm_wav(
    wav_path: Path,
    duration_sec: float,
    style: str,
    variant_idx: int = 0,
) -> None:
    """使用纯 numpy 合成具备底鼓呼吸感、律动 Hi-Hat、暖和弦与立体声 Pluck 回声的时尚电子 BGM。"""
    sr = 44100
    n_samples = max(int(sr * 1.0), int(round(duration_sec * sr)))
    t = np.arange(n_samples, dtype=np.float64) / sr

    style_key = (style or "fashion_house").lower()
    # 不同风格的节拍与小调/九和弦进行
    if style_key == "runway_chic":
        bpm = 124.0
        chords_base = [
            [146.83, 174.61, 220.00, 261.63],  # Dm7
            [116.54, 146.83, 174.61, 220.00],  # Bbmaj7
            [130.81, 164.81, 196.00, 233.08],  # C7/G -> Fmaj7 feel
            [110.00, 130.81, 164.81, 196.00],  # Am7
        ]
        bass_roots = [73.42, 58.27, 65.41, 55.00]
    elif style_key == "luxury_minimal":
        bpm = 116.0
        chords_base = [
            [185.00, 220.00, 277.18, 329.63],  # F#m7
            [146.83, 185.00, 220.00, 277.18],  # Dmaj7
            [164.81, 196.00, 246.94, 293.66],  # Em7
            [138.59, 164.81, 207.65, 246.94],  # C#m7
        ]
        bass_roots = [92.50, 73.42, 82.41, 69.30]
    elif style_key == "upbeat_pop":
        bpm = 126.0
        chords_base = [
            [196.00, 246.94, 293.66, 369.99],  # Gmaj7
            [164.81, 196.00, 246.94, 293.66],  # Em7
            [130.81, 164.81, 196.00, 246.94],  # Cmaj7
            [146.83, 185.00, 220.00, 261.63],  # D7
        ]
        bass_roots = [98.00, 82.41, 65.41, 73.42]
    else:
        # fashion_house 默认经典 120 BPM 时尚博主/街拍风格
        bpm = 120.0
        chords_base = [
            [220.00, 261.63, 329.63, 392.00],  # Am7
            [174.61, 220.00, 261.63, 329.63],  # Fmaj7
            [130.81, 164.81, 196.00, 246.94],  # Cmaj7
            [196.00, 246.94, 293.66, 349.23],  # G6/7 feel
        ]
        bass_roots = [55.00, 43.65, 65.41, 49.00]

    # 按成片编号微调移调，令批量生成的 10 条成片 BGM 听感各有新鲜感
    semitone_shift = (variant_idx % 4) - 1
    pitch_mult = 2.0 ** (semitone_shift / 12.0)

    beat_sec = 60.0 / bpm
    step_sec = beat_sec / 4.0  # 16 分音符
    total_steps = int(math.ceil(duration_sec / step_sec)) + 4
    rng = np.random.default_rng(10086 + variant_idx * 97)

    left = np.zeros(n_samples, dtype=np.float64)
    right = np.zeros(n_samples, dtype=np.float64)

    # 1. 4-on-the-floor 电子底鼓（每拍）
    kick_len = int(0.32 * sr)
    kt = np.arange(kick_len, dtype=np.float64) / sr
    kick_freq = 44.0 + 115.0 * np.exp(-kt * 26.0)
    kick_phase = 2.0 * np.pi * np.cumsum(kick_freq) / sr
    kick_wave = np.sin(kick_phase) * np.exp(-kt * 9.5) + 0.18 * np.sin(2 * np.pi * 1600 * kt) * np.exp(-kt * 95.0)

    # 2. 清脆时尚 Clap / Snare（第 2、4 拍）
    clap_len = int(0.18 * sr)
    ct = np.arange(clap_len, dtype=np.float64) / sr
    clap_noise = rng.normal(0.0, 1.0, clap_len)
    clap_env = (np.exp(-ct * 28.0) + 0.65 * np.exp(-np.maximum(0.0, ct - 0.014) * 32.0)) * (ct >= 0.0)
    clap_body = np.sin(2.0 * np.pi * 210.0 * ct) * np.exp(-ct * 40.0) * 0.25
    clap_mono = clap_noise * clap_env * 0.45 + clap_body

    # 3. 十六分 & 反拍立体声 Hi-Hat
    hat_len = int(0.08 * sr)
    ht = np.arange(hat_len, dtype=np.float64) / sr
    hat_raw = rng.normal(0.0, 1.0, hat_len)
    hat_hp = hat_raw - np.concatenate([[0.0], hat_raw[:-1]])

    for step in range(total_steps):
        pos = int(round(step * step_sec * sr))
        if pos >= n_samples:
            break
        beat_in_bar = (step // 4) % 4
        sub_step = step % 4

        # Kick: 0, 4, 8, 12
        if sub_step == 0:
            end = min(n_samples, pos + kick_len)
            seg = kick_wave[: end - pos] * 0.68
            left[pos:end] += seg
            right[pos:end] += seg

        # Clap: 第 2、4 拍
        if sub_step == 0 and beat_in_bar in (1, 3):
            end = min(n_samples, pos + clap_len)
            seg = clap_mono[: end - pos] * 0.60
            left[pos:end] += seg * 0.96
            right[pos:end] += seg * 1.04

        # Hi-Hat: 反拍（sub_step == 2）加重，其余十六分音符轻扫律动
        if sub_step == 2:
            amp = 0.26
            decay = 24.0
        elif sub_step in (1, 3) and (step + variant_idx) % 2 == 0:
            amp = 0.11
            decay = 55.0
        else:
            amp = 0.0
            decay = 55.0
        if amp > 0:
            end = min(n_samples, pos + hat_len)
            h_seg = hat_hp[: end - pos] * np.exp(-ht[: end - pos] * decay) * amp
            pan_l = 0.78 if (step % 2 == 0) else 1.05
            pan_r = 1.05 if (step % 2 == 0) else 0.78
            left[pos:end] += h_seg * pan_l
            right[pos:end] += h_seg * pan_r

    # 4. 侧链呼吸感贝斯 + 暖和弦 Pad（按每小节切换和弦）
    bar_sec = beat_sec * 4.0
    beat_phase = (t % beat_sec) / beat_sec
    # 模拟侧链压限呼吸包络：Kick 刚落下的前 18% 快速衰减让位，随后抬升
    sidechain = np.minimum(1.0, np.power(np.clip(beat_phase / 0.28, 0.08, 1.0), 1.35))

    pad_l = np.zeros(n_samples, dtype=np.float64)
    pad_r = np.zeros(n_samples, dtype=np.float64)
    bass_mono = np.zeros(n_samples, dtype=np.float64)

    bar_indices = (t / bar_sec).astype(np.int64) % len(chords_base)
    for bar_i in range(len(chords_base)):
        mask = bar_indices == bar_i
        if not np.any(mask):
            continue
        tb = t[mask]
        root_f = bass_roots[bar_i] * pitch_mult
        # 温暖 Sub + 泛音贝斯，配合切分脉冲门控
        bass_groove = 0.72 + 0.28 * np.sin(2.0 * np.pi * (tb / step_sec / 2.0))
        bass_val = (np.sin(2.0 * np.pi * root_f * tb) * 0.78 + np.sin(4.0 * np.pi * root_f * tb) * 0.26) * bass_groove
        bass_mono[mask] = bass_val * 0.42

        chord_freqs = [f * pitch_mult for f in chords_base[bar_i]]
        chord_l = np.zeros_like(tb)
        chord_r = np.zeros_like(tb)
        for ci, cf in enumerate(chord_freqs):
            detune = 1.0 + (ci - 1.5) * 0.0018
            osc_l = np.sin(2.0 * np.pi * cf * detune * tb) + 0.16 * np.sin(4.0 * np.pi * cf * tb)
            osc_r = np.sin(2.0 * np.pi * cf / detune * tb) + 0.16 * np.sin(4.0 * np.pi * cf * tb)
            chord_l += osc_l
            chord_r += osc_r
        pad_l[mask] = (chord_l / len(chord_freqs)) * 0.30
        pad_r[mask] = (chord_r / len(chord_freqs)) * 0.30

    left += (bass_mono + pad_l) * sidechain
    right += (bass_mono + pad_r) * sidechain

    # 5. 时尚旋律 Pluck 拨弦 + 立体声 Ping-Pong 回声
    pluck_len = int(0.28 * sr)
    pt = np.arange(pluck_len, dtype=np.float64) / sr
    melody_pattern = [0, 2, 1, 3, 2, 0, 3, 1]
    delay_samples = int(round(step_sec * 3 * sr))  # 附点八分延迟回声

    for step in range(total_steps):
        if step % 2 != 0:
            continue
        pos = int(round(step * step_sec * sr))
        if pos >= n_samples:
            break
        # 保留呼吸留白，不每个八分音符都挤满
        if ((step // 2) + variant_idx) % 5 == 3:
            continue
        bar_i = (step // 16) % len(chords_base)
        note_idx = melody_pattern[(step // 2 + variant_idx) % len(melody_pattern)]
        freq = chords_base[bar_i][note_idx] * 2.0 * pitch_mult
        pluck_wave = (
            np.sin(2.0 * np.pi * freq * pt) * 0.72
            + np.sin(4.0 * np.pi * freq * pt) * 0.28 * np.exp(-pt * 18.0)
        ) * np.exp(-pt * 11.0)

        end = min(n_samples, pos + pluck_len)
        seg = pluck_wave[: end - pos] * 0.24
        left[pos:end] += seg * 0.85
        right[pos:end] += seg * 1.05

        echo_pos = pos + delay_samples
        if echo_pos < n_samples:
            e_end = min(n_samples, echo_pos + pluck_len)
            e_seg = pluck_wave[: e_end - echo_pos] * 0.11
            left[echo_pos:e_end] += e_seg * 1.1
            right[echo_pos:e_end] += e_seg * 0.65

    # 6. 柔和片头淡入 (0.25s)、片尾淡出 (1.6s) 与母带软限幅
    fade_in_n = min(n_samples, int(0.25 * sr))
    fade_out_n = min(n_samples, int(1.60 * sr))
    env = np.ones(n_samples, dtype=np.float64)
    if fade_in_n > 0:
        env[:fade_in_n] = np.linspace(0.0, 1.0, fade_in_n)
    if fade_out_n > 0:
        env[-fade_out_n:] *= np.linspace(1.0, 0.0, fade_out_n)

    left = np.tanh(left * 1.15) * 0.84 * env
    right = np.tanh(right * 1.15) * 0.84 * env

    stereo = np.stack([left, right], axis=1)
    pcm = np.clip(stereo * 32767.0, -32767.0, 32767.0).astype("<i2")

    wav_path.parent.mkdir(parents=True, exist_ok=True)
    with wave.open(str(wav_path), "wb") as wf:
        wf.setnchannels(2)
        wf.setsampwidth(2)
        wf.setframerate(sr)
        wf.writeframes(pcm.tobytes())


def resolve_user_bgm_file(bgm_path_raw: str, video_idx: int) -> Path | None:
    """若用户提供了外部 BGM 文件或文件夹，安全解析返回有效音频路径。"""
    raw = (bgm_path_raw or "").strip()
    if not raw:
        return None
    p = Path(raw)
    if p.is_file() and p.suffix.lower() in SUPPORTED_AUDIO_EXTS:
        return p
    if p.is_dir():
        tracks = sorted(
            [f for f in p.iterdir() if f.is_file() and f.suffix.lower() in SUPPORTED_AUDIO_EXTS],
            key=lambda x: x.name.lower(),
        )
        if tracks:
            return tracks[video_idx % len(tracks)]
    return None


def find_chinese_font_path() -> str | None:
    """查找 Windows 系统中文字体路径供可选花字 drawtext 使用。"""
    for candidate in (
        "C:/Windows/Fonts/msyhbd.ttc",
        "C:/Windows/Fonts/msyh.ttc",
        "C:/Windows/Fonts/simhei.ttf",
        "C:/Windows/Fonts/Dengb.ttf",
    ):
        if Path(candidate).exists():
            return candidate
    return None


def compose_montage_video(
    ffmpeg_exe: str,
    segment_paths: list[Path],
    segment_durations: list[float],
    out_path: Path,
    *,
    encoder_spec: tuple[str, str, bool, list[str]],
    target_duration: float,
    transition_style: str,
    transition_sec: float,
    bgm_audio_path: Path | None,
    bgm_volume: float,
    keep_original_audio: bool,
    title_text: str,
    tmp_dir: Path,
) -> str:
    """将多段规范化镜头通过 xfade 转场无损衔接，混入时尚 BGM（可选叠加花字）并精确锁定时长。"""
    out_path.parent.mkdir(parents=True, exist_ok=True)
    enc_name, _, is_hw, enc_args = encoder_spec
    n_seg = len(segment_paths)
    use_xfade = n_seg > 1 and transition_style != "none" and transition_sec >= 0.08
    trans = min(transition_sec, 0.8) if use_xfade else 0.0

    # 构建可选花字标题 UTF-8 textfile（避免特殊标点在 FFmpeg filter_complex 内转义失效）
    font_path = find_chinese_font_path() if title_text.strip() else None
    text_file: Path | None = None
    if title_text.strip() and font_path:
        text_file = tmp_dir / f"title_{out_path.stem}.txt"
        text_file.write_text(title_text.strip()[:36], encoding="utf-8")

    def build_compose_cmd(use_enc_args: list[str], allow_xfade: bool) -> list[str]:
        cmd = [ffmpeg_exe, "-y", "-hide_banner", "-loglevel", "error"]
        for sp in segment_paths:
            cmd.extend(["-i", str(sp)])
        bgm_input_idx: int | None = None
        if bgm_audio_path is not None and bgm_audio_path.exists():
            bgm_input_idx = n_seg
            cmd.extend(["-stream_loop", "-1", "-i", str(bgm_audio_path)])

        fc_parts: list[str] = []
        for i in range(n_seg):
            fc_parts.append(f"[{i}:v]fps=30,settb=AVTB,format=yuv420p[vin{i}]")

        if allow_xfade and n_seg > 1:
            acc = segment_durations[0]
            prev_label = "vin0"
            for i in range(1, n_seg):
                offset = max(0.2, acc - trans)
                t_name = (
                    FASHION_TRANSITIONS[(i - 1) % len(FASHION_TRANSITIONS)]
                    if transition_style == "fashion_mix"
                    else transition_style
                )
                next_label = f"vxf{i}"
                fc_parts.append(
                    f"[{prev_label}][vin{i}]xfade=transition={t_name}:duration={trans:.3f}:offset={offset:.3f}[{next_label}]"
                )
                prev_label = next_label
                acc = offset + segment_durations[i]
            v_cur = prev_label
        elif n_seg > 1:
            concat_in = "".join(f"[vin{i}]" for i in range(n_seg))
            fc_parts.append(f"{concat_in}concat=n={n_seg}:v=1:a=0[vcat]")
            v_cur = "vcat"
        else:
            v_cur = "vin0"

        # 可选花字标题（前 4.5 秒带半透明深色底框淡入淡出展示）
        if text_file is not None and font_path is not None:
            font_esc = font_path.replace("\\", "/").replace(":", "\\:")
            txt_esc = str(text_file).replace("\\", "/").replace(":", "\\:")
            fc_parts.append(
                f"[{v_cur}]drawtext=fontfile='{font_esc}':textfile='{txt_esc}':"
                f"fontsize=52:fontcolor=white:borderw=2:bordercolor=black@0.6:"
                f"box=1:boxcolor=black@0.42:boxborderw=18:"
                f"x=(w-text_w)/2:y=h*0.14:enable='between(t\\,0.2\\,4.5)'[vtxt]"
            )
            v_cur = "vtxt"

        fade_out_st = max(0.5, target_duration - 0.55)
        fc_parts.append(f"[{v_cur}]fade=t=out:st={fade_out_st:.3f}:d=0.55,format=yuv420p[vout]")

        # 音轨混音：默认纯享时尚 BGM，可选混入低音量原片声
        audio_map_flag = "-an"
        if bgm_input_idx is not None:
            fade_a_st = max(0.5, target_duration - 1.4)
            fc_parts.append(
                f"[{bgm_input_idx}:a]atrim=0:{target_duration:.3f},asetpts=PTS-STARTPTS,"
                f"volume={bgm_volume:.2f},afade=t=in:st=0:d=0.25,afade=t=out:st={fade_a_st:.3f}:d=1.4[abgm]"
            )
            if keep_original_audio:
                fc_parts.append(
                    f"[0:a?]volume=0.18[aorig];[aorig][abgm]amix=inputs=2:duration=longest:dropout_transition=0.2[aout]"
                )
            else:
                fc_parts.append("[abgm]acopy[aout]")
            audio_map_flag = "fc"

        cmd.extend(["-filter_complex", ";".join(fc_parts), "-map", "[vout]"])
        if audio_map_flag == "fc":
            cmd.extend(["-map", "[aout]", "-c:a", "aac", "-ar", "48000", "-ac", "2", "-b:a", "192k"])
        else:
            cmd.append("-an")
        cmd.extend([
            "-t", f"{target_duration:.3f}",
            "-color_primaries", "bt709", "-color_trc", "bt709", "-colorspace", "bt709",
            *use_enc_args,
            "-movflags", "+faststart",
            str(out_path),
        ])
        return cmd

    attempts = [(enc_name, enc_args, use_xfade)]
    if is_hw:
        attempts.append((CPU_FALLBACK_SPEC[0], CPU_FALLBACK_SPEC[3], use_xfade))
    if use_xfade:
        attempts.append((CPU_FALLBACK_SPEC[0], CPU_FALLBACK_SPEC[3], False))

    last_err = ""
    for try_enc_name, try_enc_args, try_xfade in attempts:
        cmd = build_compose_cmd(try_enc_args, try_xfade)
        proc = subprocess.run(
            cmd,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            encoding="utf-8",
            errors="ignore",
            shell=False,
        )
        if proc.returncode == 0 and out_path.exists() and out_path.stat().st_size > 0:
            return try_enc_name
        last_err = (proc.stderr or "").strip()
        try:
            if out_path.exists():
                out_path.unlink()
        except Exception:
            pass

    raise RuntimeError(f"混剪合成失败（{out_path.name}）：{last_err[:260]}")


def plan_montage_recipes(
    metas: list[VideoMeta],
    *,
    output_count: int,
    target_duration: float,
    shots_per_video: int,
    transition_sec: float,
    transition_style: str,
) -> list[dict]:
    """根据素材池质量与时长，为 N 条成片智能编排各不相同的多镜头分镜脚本。"""
    n_meta = len(metas)
    eff_shots = max(2, min(shots_per_video, max(2, int(target_duration / 1.8))))
    eff_trans = min(transition_sec, 0.8) if transition_style != "none" else 0.0
    raw_total = target_duration + max(0, eff_shots - 1) * eff_trans
    base_len = raw_total / eff_shots

    # 设计快-稳-定格的商业混剪节奏权重：首镜短促钩子、中段节奏切换、尾镜稳展示
    weights: list[float] = []
    for i in range(eff_shots):
        if i == 0:
            weights.append(0.84)
        elif i == eff_shots - 1:
            weights.append(1.16)
        else:
            weights.append(0.95 if i % 2 == 1 else 1.05)
    w_sum = sum(weights)
    shot_durs = [round(raw_total * (w / w_sum), 3) for w in weights]
    # 将浮点舍入差补到最后一个镜头以严锁总时长
    shot_durs[-1] = round(raw_total - sum(shot_durs[:-1]), 3)

    # 横跨全目录采样：stride 控制各成片起点不同，shot_gap 控制同一成片内镜头横跨多机位多场景
    stride = 3 if math.gcd(n_meta, 3) == 1 else (5 if math.gcd(n_meta, 5) == 1 else 1)
    shot_gap = max(1, n_meta // eff_shots) if n_meta > eff_shots else 1

    recipes: list[dict] = []
    for out_idx in range(output_count):
        shots: list[dict] = []
        lead_idx = (out_idx * stride) % n_meta
        for s_idx in range(eff_shots):
            src_idx = (lead_idx + s_idx * shot_gap) % n_meta
            meta = metas[src_idx]
            d_out = shot_durs[s_idx]
            # 混剪速度微调：首镜略微加速提升吸睛率，中后期大特写略微放缓增强高级感
            speed = 1.08 if s_idx == 0 else (0.94 if s_idx == eff_shots - 1 else 1.0)
            need_src = d_out * speed + 0.2

            anchors = meta.highlight_times or [0.0]
            anchor = anchors[(out_idx + s_idx) % len(anchors)]
            max_start = max(0.0, meta.duration - need_src)
            start_sec = round(min(anchor, max_start), 2)

            shots.append(
                {
                    "shotIndex": s_idx + 1,
                    "fileName": meta.name,
                    "startSec": start_sec,
                    "outputDuration": d_out,
                    "speed": speed,
                    "motionDir": "in" if s_idx % 2 == 0 else "out",
                }
            )

        recipes.append(
            {
                "videoIndex": out_idx + 1,
                "outputName": f"时尚混剪_{out_idx + 1:02d}_9x16_{int(round(target_duration))}s.mp4",
                "shots": shots,
            }
        )
    return recipes


def make_video_contact_sheet(video_path: Path, dest: Path) -> tuple[int, int]:
    """抽取成片 4 个关键时间点的画面并生成 2x2 高清网格预览图。"""
    cap = cv2.VideoCapture(str(video_path))
    if not cap.isOpened():
        raise RuntimeError(f"无法读取生成成片以抽取关键帧：{video_path.name}")
    try:
        frame_count = int(cap.get(cv2.CAP_PROP_FRAME_COUNT) or 0)
        vw = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH) or 1080)
        vh = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT) or 1920)
        targets = [0.08, 0.34, 0.62, 0.88]
        tiles: list[np.ndarray] = []
        cell_w = 540
        cell_h = max(240, min(960, int(round(cell_w * (vh / max(1, vw))))))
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
            grid = cv2.resize(
                grid,
                (max(1, int(w * scale)), max(1, int(h * scale))),
                interpolation=cv2.INTER_AREA,
            )
        dest.parent.mkdir(parents=True, exist_ok=True)
        Image.fromarray(grid, mode="RGB").save(dest, format="JPEG", quality=84, optimize=True)
        return vw, vh
    finally:
        cap.release()


def choose_video_workers(total_jobs: int, is_hw: bool) -> int:
    """结合显卡会话数与 CPU 核心数决定并发工作线程数。"""
    if total_jobs <= 1:
        return 1
    if is_hw:
        return min(2, total_jobs)
    cpu = os.cpu_count() or 4
    return 2 if cpu >= 4 else 1


def run_montage_pipeline(
    *,
    ffmpeg_exe: str,
    input_dir: Path,
    output_dir: Path,
    preview_dir: Path,
    encoder_spec: tuple[str, str, bool, list[str]],
    video_map: dict[str, Path],
    params: dict,
    started: float,
    manifest_path: Path,
) -> None:
    """执行商业多镜头时尚混剪主流水线。"""
    enc_name, enc_label, is_hw, _ = encoder_spec
    aspect = str(params.get("aspectRatio", "9:16"))
    fit_mode = str(params.get("fitMode", "crop"))
    brightness = float(params.get("brightness", 0.0))
    contrast = float(params.get("contrast", 1.06))
    saturation = float(params.get("saturation", 1.08))
    target_duration = float(params.get("targetDurationSec") or params.get("maxDurationSec") or 15.0)
    target_duration = max(5.0, min(120.0, target_duration))
    output_count = max(1, min(30, int(params.get("outputCount", 1))))
    shots_per_video = max(2, min(12, int(params.get("shotsPerVideo", 6))))
    transition_style = str(params.get("transitionStyle", "fashion_mix"))
    transition_sec = max(0.0, min(1.0, float(params.get("transitionSec", 0.32))))
    motion_style = str(params.get("motionStyle", "dynamic_zoom"))
    color_preset = str(params.get("colorPreset", "fashion_editorial"))
    bgm_style = str(params.get("bgmStyle", "fashion_house"))
    bgm_path_raw = str(params.get("bgmPath") or "")
    bgm_volume = max(0.0, min(1.5, float(params.get("bgmVolume", 0.85))))
    keep_original_audio = bool(params.get("keepOriginalAudio", False)) and (not bool(params.get("mute", False)))
    title_text = str(params.get("titleText") or "")
    hdr_tonemap = bool(params.get("hdrTonemap", True))
    max_preview = max(1, min(10, int(params.get("maxPreviewCount", 6))))

    report_progress(8, f"正在并发分析 {len(video_map)} 个原视频的高光画面与色彩空间")
    metas = analyze_source_videos(video_map, ffmpeg_exe)
    meta_by_name = {m.name: m for m in metas}

    recipes = plan_montage_recipes(
        metas,
        output_count=output_count,
        target_duration=target_duration,
        shots_per_video=shots_per_video,
        transition_sec=transition_sec,
        transition_style=transition_style,
    )

    tmp_work_dir = Path(tempfile.mkdtemp(prefix="xuti-montage-"))
    used_encoders: set[str] = set()
    written_outputs: list[dict] = []
    final_videos: list[Path] = []

    try:
        total_recipes = len(recipes)
        workers = choose_video_workers(6, is_hw)
        report_progress(
            14,
            f"已启用 {enc_label} + {color_preset} 调色与 {bgm_style} BGM，开始混剪 {total_recipes} 条成片",
        )

        for r_idx, recipe in enumerate(recipes):
            v_num = recipe["videoIndex"]
            out_name = recipe["outputName"]
            out_path = output_dir / out_name
            shots = recipe["shots"]
            seg_dir = tmp_work_dir / f"v{v_num:02d}"
            seg_dir.mkdir(parents=True, exist_ok=True)

            # 并发渲染当前成片所需的全部规范化镜头片段
            seg_paths: list[Path | None] = [None] * len(shots)
            seg_durs: list[float] = [float(s["outputDuration"]) for s in shots]

            def render_shot_worker(idx: int, shot: dict) -> tuple[int, Path, str]:
                meta = meta_by_name[shot["fileName"]]
                seg_file = seg_dir / f"shot_{idx + 1:02d}.mp4"
                used_enc = render_single_shot_segment(
                    ffmpeg_exe,
                    meta,
                    seg_file,
                    encoder_spec=encoder_spec,
                    start_sec=float(shot["startSec"]),
                    output_duration=float(shot["outputDuration"]),
                    speed=float(shot["speed"]),
                    aspect_ratio=aspect,
                    fit_mode=fit_mode,
                    motion_style=motion_style,
                    motion_dir=str(shot["motionDir"]),
                    color_preset=color_preset,
                    brightness=brightness,
                    contrast=contrast,
                    saturation=saturation,
                    keep_audio=keep_original_audio and idx == 0,
                    hdr_tonemap=hdr_tonemap,
                    fade_in_sec=0.28 if idx == 0 else 0.0,
                )
                return idx, seg_file, used_enc

            with concurrent.futures.ThreadPoolExecutor(max_workers=workers) as pool:
                futs = {pool.submit(render_shot_worker, idx, sh): sh for idx, sh in enumerate(shots)}
                for fut in concurrent.futures.as_completed(futs):
                    s_idx, seg_file, used_enc = fut.result()
                    seg_paths[s_idx] = seg_file
                    used_encoders.add(used_enc)

            ordered_segs = [p for p in seg_paths if p is not None]

            # 准备时尚 BGM：优先使用用户指定音乐文件，否则实时合成与成片长度匹配的时尚电子伴奏
            bgm_file: Path | None = None
            if bgm_style != "none":
                user_bgm = resolve_user_bgm_file(bgm_path_raw, r_idx)
                if user_bgm is not None:
                    bgm_file = user_bgm
                else:
                    bgm_file = tmp_work_dir / f"bgm_{v_num:02d}.wav"
                    synthesize_fashion_bgm_wav(bgm_file, target_duration + 0.5, bgm_style, variant_idx=r_idx)

            comp_enc = compose_montage_video(
                ffmpeg_exe,
                ordered_segs,
                seg_durs,
                out_path,
                encoder_spec=encoder_spec,
                target_duration=target_duration,
                transition_style=transition_style,
                transition_sec=transition_sec,
                bgm_audio_path=bgm_file,
                bgm_volume=bgm_volume,
                keep_original_audio=keep_original_audio,
                title_text=title_text,
                tmp_dir=tmp_work_dir,
            )
            used_encoders.add(comp_enc)
            final_videos.append(out_path)
            written_outputs.append(
                {
                    "source": "+".join(sh["fileName"] for sh in shots),
                    "shotCount": len(shots),
                    "targetDurationSec": target_duration,
                    "bgmStyle": bgm_style if bgm_file else "none",
                    "transitionStyle": transition_style,
                    "colorPreset": color_preset,
                    "outputPath": str(out_path),
                    "bytes": out_path.stat().st_size,
                    "shots": shots,
                }
            )

            pct = 16 + int(((r_idx + 1) / total_recipes) * 72)
            report_progress(pct, f"已完成第 {r_idx + 1}/{total_recipes} 条时尚混剪成片：{out_name}")

        previews: list[dict] = []
        for idx, video_file in enumerate(final_videos[:max_preview]):
            report_progress(
                90 + int((idx / max(1, min(len(final_videos), max_preview))) * 6),
                f"生成关键帧 2x2 拼图预览：{video_file.name}",
            )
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
        actual_enc = enc_name if enc_name in used_encoders else (sorted(used_encoders)[0] if used_encoders else enc_name)
        manifest = {
            "editMode": "montage",
            "localOutputDir": str(output_dir),
            "sourceCount": len(video_map),
            "outputCount": len(written_outputs),
            "targetDurationSec": target_duration,
            "shotsPerVideo": shots_per_video,
            "transitionStyle": transition_style,
            "colorPreset": color_preset,
            "bgmStyle": bgm_style,
            "videoEncoder": actual_enc,
            "hardwareAccelerated": actual_enc != "libx264",
            "parallelWorkers": workers,
            "outputs": written_outputs,
            "previews": previews,
            "durationSec": duration,
            "note": str(params.get("note") or ""),
        }
        manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")
        report_progress(
            98,
            f"时尚混剪完成（{actual_enc}，共产出 {len(written_outputs)} 条 {int(round(target_duration))}s 成片，耗时 {duration}s）",
        )
    finally:
        shutil.rmtree(tmp_work_dir, ignore_errors=True)


def run_single_pipeline(
    *,
    ffmpeg_exe: str,
    input_dir: Path,
    output_dir: Path,
    preview_dir: Path,
    encoder_spec: tuple[str, str, bool, list[str]],
    video_map: dict[str, Path],
    params: dict,
    started: float,
    manifest_path: Path,
) -> None:
    """执行单段精剪/顺序合并兼容模式（保持与旧 clips/mergeClips 调用向后兼容）。"""
    enc_name, enc_label, is_hw, _ = encoder_spec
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
    motion_style = str(params.get("motionStyle", "subtle_zoom"))
    color_preset = str(params.get("colorPreset", "fashion_editorial"))
    bgm_style = str(params.get("bgmStyle", "none"))
    bgm_path_raw = str(params.get("bgmPath") or "")
    bgm_volume = max(0.0, min(1.5, float(params.get("bgmVolume", 0.7))))
    hdr_tonemap = bool(params.get("hdrTonemap", True))
    max_preview = max(1, min(10, int(params.get("maxPreviewCount", 4))))
    effective_aspect = "9:16" if (merge_clips and aspect not in ASPECT_DIMENSIONS) else aspect

    for clip in clips:
        fname = str(clip["fileName"])
        if fname not in video_map:
            raise FileNotFoundError(f"输入目录中找不到指定视频文件：{fname}")

    metas = analyze_source_videos({str(c["fileName"]): video_map[str(c["fileName"])] for c in clips}, ffmpeg_exe)
    meta_by_name = {m.name: m for m in metas}
    total = len(clips)
    workers = choose_video_workers(total, is_hw)
    report_progress(8, f"已启用 {enc_label}（{workers} 路并行，共 {total} 段视频）")

    ordered_paths: list[Path | None] = [None] * total
    ordered_durs: list[float] = [0.0] * total
    used_encoders: set[str] = set()
    completed_clips = 0

    def render_task(idx: int, clip_item: dict) -> tuple[int, Path, float, str]:
        fname = str(clip_item["fileName"])
        meta = meta_by_name[fname]
        start_s = float(clip_item.get("startSec", 0.0))
        end_raw = clip_item.get("endSec")
        speed = float(clip_item.get("speed", 1.0))
        if end_raw is not None and float(end_raw) > start_s:
            raw_dur = float(end_raw) - start_s
        else:
            raw_dur = max(0.5, meta.duration - start_s)
        out_dur = min(raw_dur / max(speed, 0.25), max_duration)

        out_name = f"clip_{idx + 1:02d}_{meta.path.stem}.mp4" if merge_clips else f"{meta.path.stem}_精剪.mp4"
        out_path = (output_dir / "_segments" / out_name) if merge_clips else (output_dir / out_name)
        used = render_single_shot_segment(
            ffmpeg_exe,
            meta,
            out_path,
            encoder_spec=encoder_spec,
            start_sec=start_s,
            output_duration=out_dur,
            speed=speed,
            aspect_ratio=effective_aspect,
            fit_mode=fit_mode,
            motion_style=motion_style,
            motion_dir="in" if idx % 2 == 0 else "out",
            color_preset=color_preset,
            brightness=brightness,
            contrast=contrast,
            saturation=saturation,
            keep_audio=not mute,
            hdr_tonemap=hdr_tonemap,
            fade_in_sec=fade_sec,
        )
        return idx, out_path, out_dur, used

    with concurrent.futures.ThreadPoolExecutor(max_workers=workers) as pool:
        futs = {pool.submit(render_task, idx, clip): clip for idx, clip in enumerate(clips)}
        for fut in concurrent.futures.as_completed(futs):
            clip = futs[fut]
            idx, out_path, out_dur, used_enc = fut.result()
            ordered_paths[idx] = out_path
            ordered_durs[idx] = out_dur
            used_encoders.add(used_enc)
            completed_clips += 1
            pct = 10 + int((completed_clips / total) * 72)
            report_progress(pct, f"已完成第 {completed_clips}/{total} 段剪辑（{enc_label}）：{clip['fileName']}")

    rendered_paths = [p for p in ordered_paths if p is not None]
    written_outputs: list[dict] = []
    final_videos = rendered_paths

    if merge_clips and rendered_paths:
        report_progress(84, "正在转场合成全部视频片段为成片")
        tmp_merge_dir = Path(tempfile.mkdtemp(prefix="xuti-merge-"))
        try:
            merged_out = output_dir / "合成成片.mp4"
            trans_style = str(params.get("transitionStyle", "fashion_mix"))
            trans_sec = float(params.get("transitionSec", 0.3))
            eff_trans = min(trans_sec, 0.8) if trans_style != "none" else 0.0
            merged_dur = max(1.0, sum(ordered_durs) - max(0, len(ordered_durs) - 1) * eff_trans)
            bgm_file: Path | None = None
            if bgm_style != "none":
                bgm_file = resolve_user_bgm_file(bgm_path_raw, 0)
                if bgm_file is None:
                    bgm_file = tmp_merge_dir / "bgm.wav"
                    synthesize_fashion_bgm_wav(bgm_file, merged_dur + 0.5, bgm_style, variant_idx=0)
            comp_enc = compose_montage_video(
                ffmpeg_exe,
                rendered_paths,
                ordered_durs,
                merged_out,
                encoder_spec=encoder_spec,
                target_duration=merged_dur,
                transition_style=trans_style,
                transition_sec=trans_sec,
                bgm_audio_path=bgm_file,
                bgm_volume=bgm_volume,
                keep_original_audio=not mute,
                title_text=str(params.get("titleText") or ""),
                tmp_dir=tmp_merge_dir,
            )
            used_encoders.add(comp_enc)
            final_videos = [merged_out]
            written_outputs = [{"source": "merged", "outputPath": str(merged_out), "bytes": merged_out.stat().st_size}]
        finally:
            shutil.rmtree(tmp_merge_dir, ignore_errors=True)
    else:
        for idx, p in enumerate(rendered_paths):
            written_outputs.append({"source": str(clips[idx]["fileName"]), "outputPath": str(p), "bytes": p.stat().st_size})

    previews: list[dict] = []
    for idx, video_file in enumerate(final_videos[:max_preview]):
        report_progress(90 + int((idx / max(1, min(len(final_videos), max_preview))) * 6), f"生成关键帧预览：{video_file.name}")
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
    actual_enc = enc_name if enc_name in used_encoders else (sorted(used_encoders)[0] if used_encoders else enc_name)
    manifest = {
        "editMode": "single",
        "localOutputDir": str(output_dir),
        "sourceCount": len(clips),
        "outputCount": len(written_outputs),
        "videoEncoder": actual_enc,
        "hardwareAccelerated": actual_enc != "libx264",
        "parallelWorkers": workers,
        "outputs": written_outputs,
        "previews": previews,
        "durationSec": duration,
        "note": str(params.get("note") or ""),
    }
    manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")
    report_progress(98, f"本机视频剪辑完成（{actual_enc}，共 {len(written_outputs)} 支成片，耗时 {duration}s）")


def run(config_path: Path) -> None:
    """脚本主入口：解析配置并分派至商业混剪模式或单片段精剪模式。"""
    started = time.time()
    config = json.loads(config_path.read_text(encoding="utf-8"))
    params = config["params"]
    input_dir = Path(params["inputDir"])
    preview_dir = Path(config["previewDir"])
    manifest_path = Path(config["manifestPath"])
    preview_dir.mkdir(parents=True, exist_ok=True)

    ffmpeg_exe = imageio_ffmpeg.get_ffmpeg_exe()
    report_progress(4, "正在扫描本机视频素材目录并探测显卡硬件编码器")
    video_map = collect_source_videos(input_dir)
    if not video_map:
        raise RuntimeError(f"文件夹中未找到可剪辑的视频文件（支持 mp4/mov/mkv/avi）：{input_dir}")

    encoder_spec = probe_best_h264_encoder(ffmpeg_exe)
    subdir = safe_subdir_name(params.get("outputSubdir", ""), "小序剪辑")
    output_dir = input_dir / subdir
    output_dir.mkdir(parents=True, exist_ok=True)

    raw_mode = str(params.get("editMode") or "").strip().lower()
    has_explicit_clips = bool(params.get("clips"))
    output_count = int(params.get("outputCount", 1) or 1)
    # 若显式指定 single，或传入了具体 clips 且未要求多条混剪，则走单段精剪；否则默认执行多镜头商业混剪
    use_montage = (raw_mode == "montage") or (
        raw_mode != "single" and (not has_explicit_clips or output_count > 1)
    )

    if use_montage:
        run_montage_pipeline(
            ffmpeg_exe=ffmpeg_exe,
            input_dir=input_dir,
            output_dir=output_dir,
            preview_dir=preview_dir,
            encoder_spec=encoder_spec,
            video_map=video_map,
            params=params,
            started=started,
            manifest_path=manifest_path,
        )
    else:
        run_single_pipeline(
            ffmpeg_exe=ffmpeg_exe,
            input_dir=input_dir,
            output_dir=output_dir,
            preview_dir=preview_dir,
            encoder_spec=encoder_spec,
            video_map=video_map,
            params=params,
            started=started,
            manifest_path=manifest_path,
        )


def main() -> None:
    parser = argparse.ArgumentParser(description="小序受控本机批量视频剪辑与时尚混剪引擎")
    parser.add_argument("--config", required=True, help="JSON 配置文件路径")
    args = parser.parse_args()
    run(Path(args.config))


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        print(f"ERROR {exc}", file=sys.stderr, flush=True)
        sys.exit(1)
