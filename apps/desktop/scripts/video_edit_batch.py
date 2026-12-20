#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
小序桌面助手受控商业级视频剪辑与方案驱动混剪引擎（GPU 硬件加速 + 5 大剪辑能力）。

支持四种核心模式：
1. probe_only：秒级侦察本地视频目录元数据（时长、分辨率、方向、HDR、推荐锚点）与拼图预览，供 AI 策划专业剪辑方案。
2. plan_driven：严格按结构化剪辑方案（editPlan）代码驱动剪辑，逐分镜应用特效、转场、动态字幕与花字、商业滤镜、精细调节与 BPM 卡点 BGM。
3. montage：未传 editPlan 时自动策划高水准差异化商业剪辑方案，再交由方案驱动管线渲染 N 条成片并落盘方案说明。
4. single：单段精剪与顺序合并兼容模式。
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
from PIL import Image, ImageDraw, ImageFont

SUPPORTED_EXTS = {".mp4", ".mov", ".mkv", ".avi", ".m4v", ".webm"}
SUPPORTED_AUDIO_EXTS = {".mp3", ".wav", ".m4a", ".aac", ".flac", ".ogg"}
PROGRESS_LOCK = threading.Lock()
CACHE_LOCK = threading.Lock()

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
    "diagtl",
]

VALID_XFADE_TRANSITIONS = {
    "fade",
    "fadewhite",
    "fadeblack",
    "dissolve",
    "smoothleft",
    "smoothright",
    "smoothup",
    "smoothdown",
    "slideleft",
    "slideright",
    "zoomin",
    "wipeleft",
    "wiperight",
    "diagtl",
    "circleopen",
    "radial",
    "pixelize",
}

BGM_BPM_MAP = {
    "fashion_house": 120.0,
    "runway_chic": 124.0,
    "luxury_minimal": 116.0,
    "upbeat_pop": 126.0,
}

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
        ["-c:v", "h264_nvenc", "-preset", "p3", "-rc", "vbr", "-cq", "20"],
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
    fps: float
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


def safe_output_filename(raw: str, fallback: str) -> str:
    """清洗输出成片文件名，确保带有 .mp4 扩展名且不含路径字符。"""
    cleaned = re.sub(r'[\\/:*?"<>|\r\n\t]+', "_", (raw or "").strip()).replace("..", "")
    if not cleaned:
        return fallback
    if not cleaned.lower().endswith(".mp4"):
        cleaned = f"{cleaned}.mp4"
    return cleaned[:84]


def collect_source_videos(input_dir: Path) -> dict[str, Path]:
    """扫描输入目录顶层全部受支持的视频文件。"""
    if not input_dir.exists() or not input_dir.is_dir():
        raise FileNotFoundError(f"输入目录不存在：{input_dir}")
    result: dict[str, Path] = {}
    for entry in sorted(input_dir.iterdir(), key=lambda p: p.name.lower()):
        if entry.is_file() and entry.suffix.lower() in SUPPORTED_EXTS:
            result[entry.name] = entry
    return result


def get_meta_cache_path() -> Path:
    """返回本机视频元数据缓存路径，不可写时自动回退系统临时目录。"""
    local_app = os.environ.get("LOCALAPPDATA", "").strip()
    if local_app:
        candidate = Path(local_app) / "XutiDesktopAssistant" / "cache" / "video_meta_cache.json"
        try:
            candidate.parent.mkdir(parents=True, exist_ok=True)
            return candidate
        except Exception:
            pass
    fallback = Path(tempfile.gettempdir()) / "xuti_video_meta_cache.json"
    fallback.parent.mkdir(parents=True, exist_ok=True)
    return fallback


def load_meta_cache() -> dict[str, dict]:
    """读取本地视频元数据缓存字典。"""
    cache_path = get_meta_cache_path()
    try:
        if cache_path.exists():
            data = json.loads(cache_path.read_text(encoding="utf-8"))
            if isinstance(data, dict):
                return data
    except Exception:
        pass
    return {}


def save_meta_cache(cache: dict[str, dict]) -> None:
    """原子持久化视频元数据缓存，最多保留最近 800 条。"""
    cache_path = get_meta_cache_path()
    try:
        if len(cache) > 800:
            keys = sorted(cache.keys(), key=lambda k: float(cache[k].get("ts", 0)), reverse=True)[:800]
            cache = {k: cache[k] for k in keys}
        tmp = cache_path.with_suffix(".tmp")
        tmp.write_text(json.dumps(cache, ensure_ascii=False), encoding="utf-8")
        tmp.replace(cache_path)
    except Exception:
        pass


def probe_encoder_on_exe(ffmpeg_exe: str) -> tuple[str, str, bool, list[str]] | None:
    """在指定 ffmpeg 可执行文件上实测是否支持 H.264 硬件编码。"""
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
        return None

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
                timeout=5,
                shell=False,
            )
            if probe.returncode == 0:
                return (name, label, True, args)
        except Exception:
            continue
    return None


def resolve_best_ffmpeg_and_encoder(
    preferred_ffmpeg: str = "",
) -> tuple[str, tuple[str, str, bool, list[str]]]:
    """智能多源探测本机最佳 FFmpeg 与硬件编码器（优先使用可真实激活 NVENC/QSV/AMF 的版本）。"""
    candidates: list[str] = []
    if preferred_ffmpeg and Path(preferred_ffmpeg).is_file():
        candidates.append(preferred_ffmpeg)

    local_app = os.environ.get("LOCALAPPDATA", "").strip()
    if local_app:
        hw_ff = Path(local_app) / "XutiDesktopAssistant" / "runtime" / "ffmpeg-hw" / "ffmpeg.exe"
        if hw_ff.is_file():
            candidates.append(str(hw_ff))

    script_dir = Path(__file__).resolve().parent
    for local_cand in (
        script_dir / "ffmpeg.exe",
        script_dir.parent / "ffmpeg.exe",
        script_dir.parent / "ffmpeg-hw" / "ffmpeg.exe",
    ):
        if local_cand.is_file():
            candidates.append(str(local_cand))

    try:
        candidates.append(imageio_ffmpeg.get_ffmpeg_exe())
    except Exception:
        pass

    which_ff = shutil.which("ffmpeg")
    if which_ff:
        candidates.append(which_ff)

    deduped: list[str] = []
    seen_norm: set[str] = set()
    for cand in candidates:
        if not cand:
            continue
        p = Path(cand)
        if not p.is_file():
            continue
        norm = str(p.resolve()).lower()
        if norm not in seen_norm:
            seen_norm.add(norm)
            deduped.append(str(p))

    if not deduped:
        raise RuntimeError("本机未找到可用的 FFmpeg 可执行文件")

    for exe in deduped:
        hw_spec = probe_encoder_on_exe(exe)
        if hw_spec is not None:
            return exe, hw_spec

    return deduped[0], CPU_FALLBACK_SPEC


def parse_ffmpeg_media_info(video_path: Path, ffmpeg_exe: str) -> tuple[float, int, int, float, bool, bool]:
    """使用 ffmpeg -i 快速读取视频时长、宽高、帧率、HDR 标记及是否存在音轨。"""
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
    fps = 30.0
    is_hdr = False
    for line in info.splitlines():
        if "Video:" in line:
            rm = re.search(r"(\d{3,5})x(\d{3,5})", line)
            if rm:
                w, h = int(rm.group(1)), int(rm.group(2))
            fm = re.search(r"(\d+(?:\.\d+)?)\s*fps", line)
            if fm:
                fps = max(12.0, min(120.0, float(fm.group(1))))
            lower_line = line.lower()
            if any(k in lower_line for k in ("bt2020", "arib-std-b67", "smpte2084", "yuv420p10le")):
                is_hdr = True
            break

    if re.search(r"rotation of (?:-?90|270|-270)", info):
        if w > h:
            w, h = h, w

    has_audio = "Audio:" in info
    return max(0.5, dur), w, h, round(fps, 2), is_hdr, has_audio


def default_anchor_candidates(duration: float) -> list[float]:
    """无需解码整片即可给出的经验高光起始时间候选（自动避开首尾晃动）。"""
    if duration <= 3.2:
        return [0.0]
    safe_start = 1.0 if duration > 6.0 else 0.35
    safe_end = max(safe_start + 1.5, duration - 1.0)
    span = safe_end - safe_start
    return [round(safe_start + span * ratio, 2) for ratio in (0.15, 0.45, 0.72)]


def sample_highlight_anchors(video_path: Path, duration: float) -> list[float]:
    """跳过开头结尾晃动废镜，按需抽样 3 个时间点评估清晰度以返回优选高光起始时间。"""
    candidates = default_anchor_candidates(duration)
    if duration <= 3.2:
        return candidates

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
            luma_penalty = 1.0 if 35.0 <= mean_luma <= 225.0 else 0.35
            scored.append((t, sharpness * luma_penalty))
    finally:
        cap.release()

    scored.sort(key=lambda pair: pair[1], reverse=True)
    return [t for t, _ in scored] if scored else candidates


def analyze_source_videos(
    video_map: dict[str, Path],
    ffmpeg_exe: str,
    *,
    sample_highlights: bool = False,
) -> list[VideoMeta]:
    """并发解析全部素材元数据（带本地文件指纹缓存）；默认跳过重解码高光抽样以实现秒级启动。"""
    names = list(video_map.keys())
    cache = load_meta_cache()
    cache_dirty = False
    max_workers = min(12, max(2, len(names)))

    def inspect_one(name: str) -> VideoMeta:
        nonlocal cache_dirty
        path = video_map[name]
        st = path.stat()
        cache_key = str(path.resolve()).lower()
        cached = cache.get(cache_key)
        if (
            isinstance(cached, dict)
            and cached.get("size") == st.st_size
            and cached.get("mtime_ns") == st.st_mtime_ns
        ):
            dur = float(cached.get("duration", 1.0))
            w = int(cached.get("width", 1080))
            h = int(cached.get("height", 1920))
            fps = float(cached.get("fps", 30.0))
            is_hdr = bool(cached.get("is_hdr", False))
            has_audio = bool(cached.get("has_audio", False))
            anchors = cached.get("highlight_times")
            if sample_highlights and not cached.get("anchors_sampled"):
                anchors = sample_highlight_anchors(path, dur)
                with CACHE_LOCK:
                    cache[cache_key] = {
                        **cached,
                        "highlight_times": anchors,
                        "anchors_sampled": True,
                        "ts": time.time(),
                    }
                    cache_dirty = True
            elif not isinstance(anchors, list) or not anchors:
                anchors = default_anchor_candidates(dur)
            return VideoMeta(
                name=name,
                path=path,
                duration=dur,
                width=w,
                height=h,
                fps=fps,
                is_hdr=is_hdr,
                has_audio=has_audio,
                highlight_times=[float(a) for a in anchors],
            )

        dur, w, h, fps, is_hdr, has_audio = parse_ffmpeg_media_info(path, ffmpeg_exe)
        if sample_highlights:
            anchors = sample_highlight_anchors(path, dur)
            sampled_flag = True
        else:
            anchors = default_anchor_candidates(dur)
            sampled_flag = False

        with CACHE_LOCK:
            cache[cache_key] = {
                "size": st.st_size,
                "mtime_ns": st.st_mtime_ns,
                "duration": dur,
                "width": w,
                "height": h,
                "fps": fps,
                "is_hdr": is_hdr,
                "has_audio": has_audio,
                "highlight_times": anchors,
                "anchors_sampled": sampled_flag,
                "ts": time.time(),
            }
            cache_dirty = True

        return VideoMeta(
            name=name,
            path=path,
            duration=dur,
            width=w,
            height=h,
            fps=fps,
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

    if cache_dirty:
        save_meta_cache(cache)

    return [metas_by_name[name] for name in names]


def ensure_anchors_for_selected_metas(
    metas: list[VideoMeta],
    selected_names: set[str],
) -> None:
    """仅对真正被选入片单且尚未采样高光锚点的视频执行按需清晰度抽样，并回写缓存。"""
    cache = load_meta_cache()
    targets = [m for m in metas if m.name in selected_names]
    need_sample: list[VideoMeta] = []
    for m in targets:
        ck = str(m.path.resolve()).lower()
        entry = cache.get(ck)
        if isinstance(entry, dict) and entry.get("anchors_sampled") and entry.get("highlight_times"):
            m.highlight_times = [float(x) for x in entry["highlight_times"]]
        elif m.duration > 3.2:
            need_sample.append(m)

    if not need_sample:
        return

    def run_one(meta: VideoMeta) -> None:
        anchors = sample_highlight_anchors(meta.path, meta.duration)
        meta.highlight_times = anchors
        ck = str(meta.path.resolve()).lower()
        with CACHE_LOCK:
            old = cache.get(ck) if isinstance(cache.get(ck), dict) else {}
            st = meta.path.stat()
            cache[ck] = {
                **old,
                "size": st.st_size,
                "mtime_ns": st.st_mtime_ns,
                "duration": meta.duration,
                "width": meta.width,
                "height": meta.height,
                "fps": meta.fps,
                "is_hdr": meta.is_hdr,
                "has_audio": meta.has_audio,
                "highlight_times": anchors,
                "anchors_sampled": True,
                "ts": time.time(),
            }

    workers = min(6, max(1, len(need_sample)))
    with concurrent.futures.ThreadPoolExecutor(max_workers=workers) as pool:
        list(pool.map(run_one, need_sample))
    save_meta_cache(cache)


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


# 9 套商业级调色滤镜参数定义：色偏 (rs, gs, bs, rh, gh, bh) + eq 增量 + 锐化 + 暗角 + 黑白标记
FILTER_PRESETS: dict[str, dict] = {
    "fashion_editorial": {
        "cb": (0.015, 0.005, 0.02, 0.02, 0.01, -0.01),
        "bright": 0.0,
        "contrast": 1.06,
        "sat": 1.06,
        "gamma": 1.0,
        "cas": 0.26,
        "vignette": 0.22,
        "bw": False,
    },
    "warm_film": {
        "cb": (0.045, 0.012, -0.035, 0.05, 0.02, -0.035),
        "bright": 0.01,
        "contrast": 1.06,
        "sat": 0.96,
        "gamma": 1.02,
        "cas": 0.18,
        "vignette": 0.32,
        "bw": False,
    },
    "teal_orange": {
        "cb": (-0.045, 0.01, 0.055, 0.06, 0.01, -0.04),
        "bright": 0.0,
        "contrast": 1.12,
        "sat": 1.12,
        "gamma": 0.98,
        "cas": 0.28,
        "vignette": 0.28,
        "bw": False,
    },
    "clean_bright": {
        "cb": (0.005, 0.005, 0.01, 0.01, 0.01, 0.0),
        "bright": 0.04,
        "contrast": 1.03,
        "sat": 1.04,
        "gamma": 1.05,
        "cas": 0.24,
        "vignette": 0.0,
        "bw": False,
    },
    "cream_soft": {
        "cb": (0.03, 0.02, -0.01, 0.035, 0.025, -0.01),
        "bright": 0.045,
        "contrast": 0.95,
        "sat": 0.95,
        "gamma": 1.07,
        "cas": 0.10,
        "vignette": 0.0,
        "bw": False,
    },
    "vintage_hongkong": {
        "cb": (0.035, 0.04, -0.02, 0.04, 0.015, -0.04),
        "bright": -0.01,
        "contrast": 1.14,
        "sat": 0.90,
        "gamma": 0.96,
        "cas": 0.20,
        "vignette": 0.40,
        "bw": False,
    },
    "high_contrast_pop": {
        "cb": (0.01, 0.0, 0.01, 0.02, 0.0, -0.01),
        "bright": 0.01,
        "contrast": 1.18,
        "sat": 1.22,
        "gamma": 0.97,
        "cas": 0.36,
        "vignette": 0.15,
        "bw": False,
    },
    "bw_cinema": {
        "cb": (0.0, 0.0, 0.0, 0.0, 0.0, 0.0),
        "bright": 0.01,
        "contrast": 1.22,
        "sat": 0.0,
        "gamma": 0.98,
        "cas": 0.32,
        "vignette": 0.38,
        "bw": True,
    },
    "neutral": {
        "cb": (0.0, 0.0, 0.0, 0.0, 0.0, 0.0),
        "bright": 0.0,
        "contrast": 1.0,
        "sat": 1.0,
        "gamma": 1.0,
        "cas": 0.0,
        "vignette": 0.0,
        "bw": False,
    },
}


def merge_adjust_dicts(base: dict | None, override: dict | None) -> dict:
    """合并全局/成片/分镜三层精细调节参数。"""
    out = dict(base or {})
    for k, v in (override or {}).items():
        if v is not None:
            out[k] = float(v)
    return out


def build_color_and_adjust_filters(
    *,
    filter_name: str,
    filter_intensity: float,
    adjust: dict,
    legacy_brightness: float,
    legacy_contrast: float,
    legacy_saturation: float,
    is_hdr: bool,
    hdr_tonemap: bool,
    hdr_mode: str,
) -> list[str]:
    """合并 HDR 映射、商业滤镜与 11 项精细调节为最精简的 FFmpeg 滤镜序列（单次曲线与单次 eq）。"""
    filters: list[str] = []
    use_fast_hdr = bool(is_hdr and hdr_tonemap and hdr_mode != "accurate")

    # 1. HDR -> Rec.709 色彩映射
    if is_hdr and hdr_tonemap:
        if hdr_mode == "accurate":
            filters.append(
                "zscale=t=linear:npl=400,format=gbrpf32le,zscale=p=bt709,tonemap=tonemap=mobius:param=0.3:desat=0,zscale=t=bt709:m=bt709:r=tv,format=yuv420p"
            )
        else:
            filters.append("format=yuv420p")

    preset = FILTER_PRESETS.get((filter_name or "fashion_editorial").lower(), FILTER_PRESETS["fashion_editorial"])
    alpha = max(0.0, min(1.0, float(filter_intensity)))

    # 计算滤镜色偏 + 色温(temperature) + 色调(tint)
    rs, gs, bs, rh, gh, bh = [c * alpha for c in preset["cb"]]
    temp = float(adjust.get("temperature", 0.0))
    tint = float(adjust.get("tint", 0.0))
    if abs(temp) > 1e-3:
        rs += temp * 0.06
        rh += temp * 0.07
        bs -= temp * 0.06
        bh -= temp * 0.07
    if abs(tint) > 1e-3:
        gs -= tint * 0.05
        gh -= tint * 0.05
        rs += tint * 0.025
        bs += tint * 0.025

    if any(abs(v) > 1e-3 for v in (rs, gs, bs, rh, gh, bh)):
        filters.append(
            f"colorbalance=rs={rs:.3f}:gs={gs:.3f}:bs={bs:.3f}:rh={rh:.3f}:gh={gh:.3f}:bh={bh:.3f}"
        )

    # 2. 合并曲线调节：fast HDR 曲线 + 高光(highlights) + 阴影(shadows) + 胶片褪色(fade) 为单次 curves
    hl = float(adjust.get("highlights", 0.0))
    sh = float(adjust.get("shadows", 0.0))
    fade_lift = float(adjust.get("fade", 0.0))
    if use_fast_hdr or abs(hl) > 1e-3 or abs(sh) > 1e-3 or fade_lift > 1e-3:
        base_25 = 0.29 if use_fast_hdr else 0.25
        base_75 = 0.78 if use_fast_hdr else 0.75
        base_100 = 0.98 if use_fast_hdr else 1.00
        p0 = max(0.0, min(0.22, fade_lift * 0.35))
        p25 = max(0.05, min(0.48, base_25 + sh * 0.10 + fade_lift * 0.12))
        p75 = max(0.55, min(0.95, base_75 + hl * 0.10))
        p100 = max(0.85, min(1.0, base_100 + hl * 0.04))
        filters.append(f"curves=master='0/{p0:.3f} 0.25/{p25:.3f} 0.75/{p75:.3f} 1/{p100:.3f}'")

    # 3. 合并基础影调调节（含 fast HDR 饱和度与 Gamma 补偿）为单次 eq
    f_bright = preset["bright"] * alpha
    f_contrast = 1.0 + (preset["contrast"] - 1.0) * alpha
    f_sat = 0.0 if preset["bw"] else (1.0 + (preset["sat"] - 1.0) * alpha)
    f_gamma = (1.0 + (preset["gamma"] - 1.0) * alpha) * (1.05 if use_fast_hdr else 1.0)

    adj_exp = float(adjust.get("exposure", 0.0))
    adj_con = float(adjust.get("contrast", legacy_contrast))
    adj_sat = float(adjust.get("saturation", legacy_saturation))

    total_bright = max(-0.45, min(0.45, f_bright + legacy_brightness + adj_exp))
    total_con = max(0.55, min(1.75, f_contrast * adj_con))
    hdr_sat_mult = 1.18 if use_fast_hdr else 1.0
    total_sat = 0.0 if preset["bw"] else max(0.0, min(2.0, f_sat * adj_sat * hdr_sat_mult))

    if (
        abs(total_bright) > 1e-3
        or abs(total_con - 1.0) > 1e-3
        or abs(total_sat - 1.0) > 1e-3
        or abs(f_gamma - 1.0) > 1e-3
    ):
        filters.append(
            f"eq=brightness={total_bright:.3f}:contrast={total_con:.3f}:saturation={total_sat:.3f}:gamma={f_gamma:.3f}"
        )

    # 4. 清晰度/锐化
    total_sharpen = max(0.0, min(1.0, preset["cas"] * alpha + float(adjust.get("sharpen", 0.0)) * 0.55))
    if total_sharpen > 0.03:
        filters.append(f"cas=strength={total_sharpen:.3f}")

    # 5. 暗角与胶片颗粒
    total_vig = max(0.0, min(1.0, preset["vignette"] * alpha + float(adjust.get("vignette", 0.0))))
    if total_vig > 0.05:
        angle_div = max(3.6, 8.5 - total_vig * 4.5)
        filters.append(f"vignette=angle=PI/{angle_div:.2f}")

    grain = max(0.0, min(1.0, float(adjust.get("grain", 0.0))))
    if grain > 0.03:
        strength = int(round(4 + grain * 14))
        filters.append(f"noise=alls={strength}:allf=t+u")

    return filters


def build_motion_filter(
    motion: str,
    fit_mode: str,
    tw: int,
    th: int,
    shot_duration: float,
) -> list[str]:
    """构造单分镜的关键帧运镜滤镜（推镜、拉远、弹入、左右摇移、呼吸微动）。"""
    m = (motion or "none").lower()
    if m == "none" or fit_mode != "crop":
        return []
    dur_safe = max(0.6, float(shot_duration))

    if m in ("zoom_in", "dynamic_zoom"):
        span = 0.08 if m == "zoom_in" else 0.065
        expr = f"1+{span:.3f}*min(1\\,t/{dur_safe:.3f})"
        return [
            f"scale=w='trunc({tw}*({expr})/2)*2':h='trunc({th}*({expr})/2)*2':flags=bilinear:eval=frame,crop={tw}:{th}:(iw-{tw})/2:(ih-{th})*0.24"
        ]
    if m == "zoom_out":
        expr = f"1.090-0.090*min(1\\,t/{dur_safe:.3f})"
        return [
            f"scale=w='trunc({tw}*({expr})/2)*2':h='trunc({th}*({expr})/2)*2':flags=bilinear:eval=frame,crop={tw}:{th}:(iw-{tw})/2:(ih-{th})*0.24"
        ]
    if m == "subtle_zoom":
        expr = f"1+0.035*min(1\\,t/{dur_safe:.3f})"
        return [
            f"scale=w='trunc({tw}*({expr})/2)*2':h='trunc({th}*({expr})/2)*2':flags=bilinear:eval=frame,crop={tw}:{th}:(iw-{tw})/2:(ih-{th})*0.24"
        ]
    if m == "pop_in":
        expr = "1+0.150*max(0\\,1-t/0.32)"
        return [
            f"scale=w='trunc({tw}*({expr})/2)*2':h='trunc({th}*({expr})/2)*2':flags=bilinear:eval=frame,crop={tw}:{th}:(iw-{tw})/2:(ih-{th})*0.24"
        ]
    if m == "pan_left":
        sw, sh = int(round(tw * 1.10 / 2) * 2), int(round(th * 1.10 / 2) * 2)
        return [
            f"scale={sw}:{sh}:flags=bilinear,crop={tw}:{th}:x='(iw-ow)*(1-min(t/{dur_safe:.3f}\\,1))':y='(ih-oh)*0.24'"
        ]
    if m == "pan_right":
        sw, sh = int(round(tw * 1.10 / 2) * 2), int(round(th * 1.10 / 2) * 2)
        return [
            f"scale={sw}:{sh}:flags=bilinear,crop={tw}:{th}:x='(iw-ow)*min(t/{dur_safe:.3f}\\,1)':y='(ih-oh)*0.24'"
        ]
    if m == "sway":
        sw, sh = int(round(tw * 1.08 / 2) * 2), int(round(th * 1.08 / 2) * 2)
        return [
            f"scale={sw}:{sh}:flags=bilinear,crop={tw}:{th}:x='(iw-ow)*(0.5+0.42*sin(2.4*t))':y='(ih-oh)*0.24'"
        ]
    if m == "breathe":
        expr = "1.035+0.035*sin(2.5*t)"
        return [
            f"scale=w='trunc({tw}*({expr})/2)*2':h='trunc({th}*({expr})/2)*2':flags=bilinear:eval=frame,crop={tw}:{th}:(iw-{tw})/2:(ih-{th})*0.24"
        ]
    return []


def build_effect_filters(effects: list[str], dims: tuple[int, int] | None) -> tuple[list[str], bool]:
    """将画面特效列表转换为 FFmpeg 滤镜链，严格锁死目标画幅尺寸，并标记是否需要多流柔光混合。"""
    simple_filters: list[str] = []
    need_dream_glow = False
    for raw_eff in effects:
        eff = (raw_eff or "none").lower()
        if eff == "none":
            continue
        if eff == "flash_in":
            simple_filters.append("fade=t=in:st=0:d=0.18:color=white")
        elif eff == "flash_black":
            simple_filters.append("fade=t=in:st=0:d=0.20:color=black")
        elif eff == "focus_in":
            simple_filters.append("gblur=sigma=10:enable='lt(t\\,0.12)',gblur=sigma=4:enable='between(t\\,0.12\\,0.28)'")
        elif eff == "rgb_shake":
            if dims is not None:
                tw, th = dims
                sw = int(round(tw * 1.04 / 2) * 2)
                sh = int(round(th * 1.04 / 2) * 2)
                simple_filters.append(
                    f"rgbashift=rh=5:bh=-5:enable='lt(t\\,0.28)',scale={sw}:{sh}:flags=bilinear,"
                    f"crop={tw}:{th}:x='(iw-{tw})/2+6*sin(32*t)*lt(t\\,0.34)':y='(ih-{th})/2+4*cos(26*t)*lt(t\\,0.34)'"
                )
            else:
                simple_filters.append("rgbashift=rh=6:bh=-6:enable='lt(t\\,0.32)'")
        elif eff == "glitch_pulse":
            simple_filters.append("rgbashift=rh=11:gh=-4:bh=-11:enable='lt(t\\,0.22)'")
        elif eff in ("glow_soft", "dreamy_sparkle"):
            need_dream_glow = True
        elif eff == "vignette_cinema":
            simple_filters.append("vignette=angle=PI/4.5")
        elif eff == "film_grain":
            simple_filters.append("noise=alls=9:allf=t+u")
        elif eff == "sharpen_pop":
            simple_filters.append("cas=strength=0.45")
        elif eff == "cinema_bars":
            simple_filters.append(
                "drawbox=x=0:y=0:w=iw:h=ih*0.10:color=black:t=fill,drawbox=x=0:y=ih*0.90:w=iw:h=ih*0.10:color=black:t=fill"
            )
        elif eff == "stutter_frame":
            simple_filters.append("fps=12,fps=30")
    return simple_filters, need_dream_glow


def build_shot_filter_graph(
    *,
    is_hdr: bool,
    hdr_tonemap: bool,
    hdr_mode: str,
    speed: float,
    aspect_ratio: str,
    fit_mode: str,
    motion_style: str,
    effects: list[str],
    shot_duration: float,
    color_preset: str,
    filter_intensity: float,
    adjust: dict,
    brightness: float,
    contrast: float,
    saturation: float,
    fade_in_sec: float = 0.0,
) -> tuple[str, bool]:
    """
    构建单个分镜的完整 FFmpeg 滤镜链。
    返回 (filter_expr, is_filter_complex)：当含 split+blend 多流柔光或模糊背景时返回 True。
    """
    dims = ASPECT_DIMENSIONS.get(aspect_ratio)
    use_blur_bg = ("split_blur_bg" in effects or fit_mode == "pad_blur") and dims is not None

    head_filters: list[str] = []
    if abs(speed - 1.0) > 1e-3:
        head_filters.append(f"setpts=(PTS-STARTPTS)/{speed:.4f},fps=30")
    else:
        head_filters.append("setpts=PTS-STARTPTS,fps=30")

    # 构图适配：普通裁切直接单链缩放到目标画幅以大幅减少后续像素处理算力
    if dims is not None and not use_blur_bg:
        tw, th = dims
        if fit_mode == "crop":
            head_filters.append(
                f"scale={tw}:{th}:force_original_aspect_ratio=increase:flags=bilinear,crop={tw}:{th}:(iw-ow)/2:(ih-oh)*0.22"
            )
        else:
            head_filters.append(
                f"scale={tw}:{th}:force_original_aspect_ratio=decrease:flags=bilinear,pad={tw}:{th}:(ow-iw)/2:(oh-ih)/2:black"
            )

    tail_filters: list[str] = []
    if dims is not None and not use_blur_bg:
        tw, th = dims
        tail_filters.extend(build_motion_filter(motion_style, fit_mode, tw, th, shot_duration))

    tail_filters.extend(
        build_color_and_adjust_filters(
            filter_name=color_preset,
            filter_intensity=filter_intensity,
            adjust=adjust,
            legacy_brightness=brightness,
            legacy_contrast=contrast,
            legacy_saturation=saturation,
            is_hdr=is_hdr,
            hdr_tonemap=hdr_tonemap,
            hdr_mode=hdr_mode,
        )
    )

    eff_filters, need_dream_glow = build_effect_filters(effects, dims)
    tail_filters.extend(eff_filters)

    if fade_in_sec > 0.05 and "flash_in" not in effects and "flash_black" not in effects:
        tail_filters.append(f"fade=t=in:st=0:d={fade_in_sec:.2f}")

    # 若既无模糊背景也无多流梦幻柔光，直接返回极简高性能单链 -vf
    if not use_blur_bg and not need_dream_glow:
        tail_filters.extend(["setsar=1", "settb=AVTB", "format=yuv420p"])
        return ",".join(head_filters + tail_filters), False

    # 需要多流复合（模糊背景 或 柔光辉光）：生成规范的 -filter_complex 图
    fc_parts: list[str] = []
    cur_label = "0:v"

    if head_filters:
        fc_parts.append(f"[{cur_label}]{','.join(head_filters)}[vhdr]")
        cur_label = "vhdr"

    if use_blur_bg and dims is not None:
        tw, th = dims
        fc_parts.append(f"[{cur_label}]split=2[vbg_in][vfg_in]")
        fc_parts.append(
            f"[vbg_in]scale={tw}:{th}:force_original_aspect_ratio=increase:flags=bilinear,crop={tw}:{th},gblur=sigma=24,eq=brightness=-0.06[vbg]"
        )
        fc_parts.append(
            f"[vfg_in]scale={tw}:{th}:force_original_aspect_ratio=decrease:flags=bilinear[vfg]"
        )
        fc_parts.append("[vbg][vfg]overlay=(W-w)/2:(H-h)/2[vcomp]")
        cur_label = "vcomp"

    if tail_filters:
        fc_parts.append(f"[{cur_label}]{','.join(tail_filters)},format=yuv420p[vcol]")
        cur_label = "vcol"

    if need_dream_glow:
        fc_parts.append(f"[{cur_label}]split=2[vg_base][vg_blur]")
        if dims is not None:
            tw, th = dims
            hw, hh = max(64, (tw // 4) * 2), max(64, (th // 4) * 2)
            fc_parts.append(
                f"[vg_blur]scale={hw}:{hh}:flags=fast_bilinear,gblur=sigma=7,scale={tw}:{th}:flags=bilinear,eq=brightness=-0.06[vg_soft]"
            )
        else:
            fc_parts.append("[vg_blur]gblur=sigma=12,eq=brightness=-0.06[vg_soft]")
        # 仅对亮度通道(Y=c0)做 Screen 高光柔光混合，保持 U/V 色度(c1/c2)原样防止 YUV 空间偏粉偏紫
        fc_parts.append("[vg_base][vg_soft]blend=c0_mode=screen:c0_opacity=0.22:c1_mode=normal:c2_mode=normal[vg_out]")
        cur_label = "vg_out"

    fc_parts.append(f"[{cur_label}]setsar=1,settb=AVTB,format=yuv420p[vout]")
    return ";".join(fc_parts), True


def extract_concise_ffmpeg_error(stderr_text: str) -> str:
    """从 FFmpeg 输出中精准提取非空错误行，过滤无害解码提示，避免空报错。"""
    lines = [ln.strip() for ln in (stderr_text or "").splitlines() if ln.strip()]
    err_lines = [
        ln
        for ln in lines
        if any(k in ln.lower() for k in ("error", "invalid", "failed", "no such", "unable", "could not", "conversion"))
    ]
    chosen = err_lines[-3:] if err_lines else lines[-3:]
    msg = " | ".join(chosen).strip()
    return msg[:260] if msg else "FFmpeg 返回非零退出码或生成了空文件"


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
    effects: list[str],
    color_preset: str,
    filter_intensity: float,
    adjust: dict,
    brightness: float,
    contrast: float,
    saturation: float,
    keep_audio: bool,
    hdr_tonemap: bool,
    hdr_mode: str,
    fade_in_sec: float = 0.0,
) -> str:
    """将源视频的指定高光片段规范化渲染为统一样式的中间片段，带多层自动降级兜底以彻底杜绝偶发失败。"""
    out_path.parent.mkdir(parents=True, exist_ok=True)
    enc_name, _, is_hw, enc_args = encoder_spec
    source_need_dur = max(0.5, output_duration * max(speed, 0.25))
    safe_start = max(0.0, min(float(start_sec), max(0.0, meta.duration - max(0.8, source_need_dur + 0.1))))

    fast_mid_enc = (
        enc_args
        if is_hw
        else ["-c:v", "libx264", "-preset", "ultrafast", "-crf", "16", "-threads", "4"]
    )
    use_cuda_dec = enc_name == "h264_nvenc"

    # 多级稳健回退阶梯：(cuda硬解, 是否保留特效, hdr模式, 起始时间, 编码器)
    attempts: list[tuple[bool, list[str], str, float, str, list[str]]] = [
        (use_cuda_dec, effects, hdr_mode, safe_start, enc_name, fast_mid_enc),
        (False, effects, "fast", safe_start, enc_name, fast_mid_enc),
        (False, [], "fast", 0.0, enc_name, fast_mid_enc),
    ]
    if is_hw:
        attempts.append(
            (False, [], "fast", 0.0, CPU_FALLBACK_SPEC[0], ["-c:v", "libx264", "-preset", "ultrafast", "-crf", "17", "-threads", "4"])
        )

    last_err = ""
    for try_cuda, try_effects, try_hdr_mode, try_start, try_enc_name, try_enc_args in attempts:
        filter_expr, is_fc = build_shot_filter_graph(
            is_hdr=meta.is_hdr,
            hdr_tonemap=hdr_tonemap,
            hdr_mode=try_hdr_mode,
            speed=speed,
            aspect_ratio=aspect_ratio,
            fit_mode=fit_mode,
            motion_style=motion_style,
            effects=try_effects,
            shot_duration=output_duration,
            color_preset=color_preset,
            filter_intensity=filter_intensity,
            adjust=adjust,
            brightness=brightness,
            contrast=contrast,
            saturation=saturation,
            fade_in_sec=fade_in_sec,
        )
        cmd = [ffmpeg_exe, "-y", "-hide_banner", "-loglevel", "warning"]
        if try_cuda:
            cmd.extend(["-hwaccel", "cuda"])
        else:
            cmd.extend(["-threads", "4"])
        if try_start > 0.02:
            cmd.extend(["-ss", f"{try_start:.3f}"])
        cmd.extend(["-t", f"{source_need_dur + 0.25:.3f}", "-i", str(meta.path)])

        if is_fc:
            cmd.extend(["-filter_complex", filter_expr, "-map", "[vout]"])
        else:
            cmd.extend(["-vf", filter_expr, "-map", "0:v:0"])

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
        if proc.returncode == 0 and out_path.exists() and out_path.stat().st_size > 1024:
            return try_enc_name
        last_err = extract_concise_ffmpeg_error(proc.stderr)
        try:
            if out_path.exists():
                out_path.unlink()
        except Exception:
            pass

    raise RuntimeError(f"分镜渲染失败（{meta.name}）：{last_err}")


def synthesize_fashion_bgm_wav(
    wav_path: Path,
    duration_sec: float,
    style: str,
    variant_idx: int = 0,
    bpm_override: float | None = None,
) -> None:
    """使用纯 numpy 合成具备底鼓呼吸感、律动 Hi-Hat、暖和弦与立体声 Pluck 回声的时尚电子 BGM。"""
    sr = 44100
    n_samples = max(int(sr * 1.0), int(round(duration_sec * sr)))
    t = np.arange(n_samples, dtype=np.float64) / sr

    style_key = (style or "fashion_house").lower()
    if style_key == "runway_chic":
        bpm = bpm_override or 124.0
        chords_base = [
            [146.83, 174.61, 220.00, 261.63],
            [116.54, 146.83, 174.61, 220.00],
            [130.81, 164.81, 196.00, 233.08],
            [110.00, 130.81, 164.81, 196.00],
        ]
        bass_roots = [73.42, 58.27, 65.41, 55.00]
    elif style_key == "luxury_minimal":
        bpm = bpm_override or 116.0
        chords_base = [
            [185.00, 220.00, 277.18, 329.63],
            [146.83, 185.00, 220.00, 277.18],
            [164.81, 196.00, 246.94, 293.66],
            [138.59, 164.81, 207.65, 246.94],
        ]
        bass_roots = [92.50, 73.42, 82.41, 69.30]
    elif style_key == "upbeat_pop":
        bpm = bpm_override or 126.0
        chords_base = [
            [196.00, 246.94, 293.66, 369.99],
            [164.81, 196.00, 246.94, 293.66],
            [130.81, 164.81, 196.00, 246.94],
            [146.83, 185.00, 220.00, 261.63],
        ]
        bass_roots = [98.00, 82.41, 65.41, 73.42]
    else:
        bpm = bpm_override or 120.0
        chords_base = [
            [220.00, 261.63, 329.63, 392.00],
            [174.61, 220.00, 261.63, 329.63],
            [130.81, 164.81, 196.00, 246.94],
            [196.00, 246.94, 293.66, 349.23],
        ]
        bass_roots = [55.00, 43.65, 65.41, 49.00]

    semitone_shift = (variant_idx % 4) - 1
    pitch_mult = 2.0 ** (semitone_shift / 12.0)

    beat_sec = 60.0 / bpm
    step_sec = beat_sec / 4.0
    total_steps = int(math.ceil(duration_sec / step_sec)) + 4
    rng = np.random.default_rng(10086 + variant_idx * 97)

    left = np.zeros(n_samples, dtype=np.float64)
    right = np.zeros(n_samples, dtype=np.float64)

    kick_len = int(0.32 * sr)
    kt = np.arange(kick_len, dtype=np.float64) / sr
    kick_freq = 44.0 + 115.0 * np.exp(-kt * 26.0)
    kick_phase = 2.0 * np.pi * np.cumsum(kick_freq) / sr
    kick_wave = np.sin(kick_phase) * np.exp(-kt * 9.5) + 0.18 * np.sin(2 * np.pi * 1600 * kt) * np.exp(-kt * 95.0)

    clap_len = int(0.18 * sr)
    ct = np.arange(clap_len, dtype=np.float64) / sr
    clap_noise = rng.normal(0.0, 1.0, clap_len)
    clap_env = (np.exp(-ct * 28.0) + 0.65 * np.exp(-np.maximum(0.0, ct - 0.014) * 32.0)) * (ct >= 0.0)
    clap_body = np.sin(2.0 * np.pi * 210.0 * ct) * np.exp(-ct * 40.0) * 0.25
    clap_mono = clap_noise * clap_env * 0.45 + clap_body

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

        if sub_step == 0:
            end = min(n_samples, pos + kick_len)
            seg = kick_wave[: end - pos] * 0.68
            left[pos:end] += seg
            right[pos:end] += seg

        if sub_step == 0 and beat_in_bar in (1, 3):
            end = min(n_samples, pos + clap_len)
            seg = clap_mono[: end - pos] * 0.60
            left[pos:end] += seg * 0.96
            right[pos:end] += seg * 1.04

        if sub_step == 2:
            amp, decay = 0.26, 24.0
        elif sub_step in (1, 3) and (step + variant_idx) % 2 == 0:
            amp, decay = 0.11, 55.0
        else:
            amp, decay = 0.0, 55.0

        if amp > 0:
            end = min(n_samples, pos + hat_len)
            h_seg = hat_hp[: end - pos] * np.exp(-ht[: end - pos] * decay) * amp
            pan_l = 0.78 if (step % 2 == 0) else 1.05
            pan_r = 1.05 if (step % 2 == 0) else 0.78
            left[pos:end] += h_seg * pan_l
            right[pos:end] += h_seg * pan_r

    bar_sec = beat_sec * 4.0
    beat_phase = (t % beat_sec) / beat_sec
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
        bass_groove = 0.72 + 0.28 * np.sin(2.0 * np.pi * (tb / step_sec / 2.0))
        bass_val = (np.sin(2.0 * np.pi * root_f * tb) * 0.78 + np.sin(4.0 * np.pi * root_f * tb) * 0.26) * bass_groove
        bass_mono[mask] = bass_val * 0.42

        chord_freqs = [f * pitch_mult for f in chords_base[bar_i]]
        chord_l = np.zeros_like(tb)
        chord_r = np.zeros_like(tb)
        for ci, cf in enumerate(chord_freqs):
            detune = 1.0 + (ci - 1.5) * 0.0018
            chord_l += np.sin(2.0 * np.pi * cf * detune * tb) + 0.16 * np.sin(4.0 * np.pi * cf * tb)
            chord_r += np.sin(2.0 * np.pi * cf / detune * tb) + 0.16 * np.sin(4.0 * np.pi * cf * tb)
        pad_l[mask] = (chord_l / len(chord_freqs)) * 0.30
        pad_r[mask] = (chord_r / len(chord_freqs)) * 0.30

    left += (bass_mono + pad_l) * sidechain
    right += (bass_mono + pad_r) * sidechain

    pluck_len = int(0.28 * sr)
    pt = np.arange(pluck_len, dtype=np.float64) / sr
    melody_pattern = [0, 2, 1, 3, 2, 0, 3, 1]
    delay_samples = int(round(step_sec * 3 * sr))

    for step in range(total_steps):
        if step % 2 != 0:
            continue
        pos = int(round(step * step_sec * sr))
        if pos >= n_samples:
            break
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


def find_chinese_font_family() -> str:
    """返回适用于 Windows ASS 字幕的字体家族名称。"""
    for path, name in (
        ("C:/Windows/Fonts/msyhbd.ttc", "Microsoft YaHei"),
        ("C:/Windows/Fonts/msyh.ttc", "Microsoft YaHei"),
        ("C:/Windows/Fonts/simhei.ttf", "SimHei"),
        ("C:/Windows/Fonts/Dengb.ttf", "DengXian"),
    ):
        if Path(path).exists():
            return name
    return "Microsoft YaHei"


def ensure_single_font_dir() -> Path | None:
    """在本地缓存目录准备仅含单一中文字体文件的专用 fontsdir，避免 libass 扫描整个系统 Fonts 目录耗时十余秒。"""
    local_app = os.environ.get("LOCALAPPDATA", "").strip()
    if local_app:
        font_dir = Path(local_app) / "XutiDesktopAssistant" / "cache" / "fonts"
    else:
        font_dir = Path(tempfile.gettempdir()) / "xuti_ass_fonts"
    try:
        font_dir.mkdir(parents=True, exist_ok=True)
        for src_path_str in (
            "C:/Windows/Fonts/msyhbd.ttc",
            "C:/Windows/Fonts/msyh.ttc",
            "C:/Windows/Fonts/simhei.ttf",
            "C:/Windows/Fonts/Dengb.ttf",
        ):
            src_path = Path(src_path_str)
            if src_path.is_file():
                target = font_dir / src_path.name
                if not target.exists() or target.stat().st_size != src_path.stat().st_size:
                    shutil.copy2(src_path, target)
                return font_dir
    except Exception:
        pass
    return None


def format_ass_time(sec: float) -> str:
    """将秒数格式化为 ASS 时间戳 H:MM:SS.cs。"""
    cs_total = max(0, int(round(sec * 100)))
    h = cs_total // 360000
    m = (cs_total // 6000) % 60
    s = (cs_total // 100) % 60
    cs = cs_total % 100
    return f"{h}:{m:02d}:{s:02d}.{cs:02d}"


def escape_ass_text(raw: str) -> str:
    """清洗 ASS 对话正文中的特殊控制字符，防止花括号破坏特效标签。"""
    cleaned = re.sub(r"\s+", " ", (raw or "")).strip()
    return cleaned.replace("{", "｛").replace("}", "｝").replace("\\", "＼")


def generate_ass_subtitle_file(
    dest_path: Path,
    *,
    width: int,
    height: int,
    total_duration: float,
    default_style: str,
    title_text: str,
    subtitle_items: list[dict],
    overlay_items: list[dict],
) -> Path | None:
    """生成支持 6 套动态字幕样式与顶部花字贴纸的 V4+ ASS 字幕文件。"""
    if not title_text.strip() and not subtitle_items and not overlay_items:
        return None

    font = find_chinese_font_family()
    scale_ref = min(width, height) / 1080.0
    events: list[str] = []

    style_map = {
        "hormozi_pop": "HormoziPop",
        "karaoke_glow": "KaraokeGlow",
        "editorial_luxury": "EditorialLuxury",
        "minimal_bar": "MinimalBar",
        "neon_pink": "NeonPink",
        "cinema_sub": "CinemaSub",
    }

    def build_styled_body(text: str, style_key: str, dur: float, pos_mode: str) -> tuple[str, str]:
        s_name = style_map.get((style_key or default_style).lower(), "HormoziPop")
        body = escape_ass_text(text)
        if not body:
            return s_name, ""
        pos_tag = ""
        if pos_mode == "center":
            pos_tag = f"\\an5\\pos({width // 2},{int(height * 0.50)})"
        elif pos_mode == "top":
            pos_tag = f"\\an8\\pos({width // 2},{int(height * 0.14)})"

        if s_name == "HormoziPop":
            anim = "\\fscx80\\fscy80\\t(0,120,\\fscx108\\fscy108)\\t(120,220,\\fscx100\\fscy100)"
        elif s_name == "KaraokeGlow":
            chars = list(body)
            per_cs = max(6, int(round((dur * 100) / max(1, len(chars)))))
            body = "".join(f"{{\\kf{per_cs}}}{ch}" for ch in chars)
            anim = "\\fad(80,100)"
        elif s_name == "NeonPink":
            anim = "\\fscx92\\fscy92\\t(0,140,\\fscx104\\fscy104)\\t(140,240,\\fscx100\\fscy100)"
        else:
            anim = "\\fad(120,120)"

        prefix = f"{{{pos_tag}{anim}}}" if (pos_tag or anim) else ""
        return s_name, f"{prefix}{body}"

    # 1. 全局片头主花字（前 3.6 秒顶部安全区弹入展示，避免遮挡人物头部）
    if title_text.strip():
        t_clean = escape_ass_text(title_text.strip()[:36])
        end_t = min(total_duration, 3.6)
        badge_x = width // 2
        badge_y = int(height * 0.08)
        body = (
            f"{{\\an8\\pos({badge_x},{badge_y})\\fscx76\\fscy76\\fad(150,240)"
            f"\\t(0,180,\\fscx106\\fscy106)\\t(180,320,\\fscx100\\fscy100)}}{t_clean}"
        )
        events.append(f"Dialogue: 2,{format_ass_time(0.15)},{format_ass_time(end_t)},TitleBadge,,0,0,0,,{body}")

    # 2. 分镜卖点花字贴纸
    for ov in overlay_items:
        st = max(0.0, float(ov["startSec"]))
        ed = min(total_duration, float(ov["endSec"]))
        txt = escape_ass_text(str(ov.get("text", "")))
        if not txt or ed <= st + 0.1:
            continue
        badge_x = width // 2
        badge_y = int(height * 0.145 if title_text.strip() and st < 3.6 else height * 0.08)
        body = (
            f"{{\\an8\\pos({badge_x},{badge_y})\\fscx78\\fscy78\\fad(120,180)"
            f"\\t(0,150,\\fscx105\\fscy105)\\t(150,260,\\fscx100\\fscy100)}}{txt}"
        )
        events.append(f"Dialogue: 2,{format_ass_time(st)},{format_ass_time(ed)},TitleBadge,,0,0,0,,{body}")

    # 3. 逐分镜与时间轴动态字幕
    for sub in subtitle_items:
        st = max(0.0, float(sub["startSec"]))
        ed = min(total_duration, float(sub["endSec"]))
        if ed <= st + 0.08:
            continue
        s_name, body = build_styled_body(
            str(sub.get("text", "")),
            str(sub.get("style") or default_style),
            ed - st,
            str(sub.get("position") or "bottom"),
        )
        if body:
            events.append(f"Dialogue: 1,{format_ass_time(st)},{format_ass_time(ed)},{s_name},,0,0,0,,{body}")

    if not events:
        return None

    fs_pop = max(44, int(round(62 * scale_ref)))
    fs_kara = max(40, int(round(56 * scale_ref)))
    fs_ed = max(36, int(round(50 * scale_ref)))
    fs_min = max(34, int(round(46 * scale_ref)))
    fs_neon = max(40, int(round(56 * scale_ref)))
    fs_cin = max(34, int(round(46 * scale_ref)))
    fs_badge = max(46, int(round(64 * scale_ref)))
    mv = max(90, int(round(height * 0.085)))

    content = "\n".join([
        "[Script Info]",
        "ScriptType: v4.00+",
        f"PlayResX: {width}",
        f"PlayResY: {height}",
        "WrapStyle: 0",
        "ScaledBorderAndShadow: yes",
        "",
        "[V4+ Styles]",
        "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding",
        f"Style: HormoziPop,{font},{fs_pop},&H0018E5FF,&H00FFFFFF,&H000D0D0D,&H80000000,-1,0,0,0,100,100,1,0,1,5,2,2,56,56,{mv + 20},1",
        f"Style: KaraokeGlow,{font},{fs_kara},&H0048F0FF,&H00EBEBEB,&H00161616,&H80000000,-1,0,0,0,100,100,0,0,1,4,2,2,56,56,{mv + 12},1",
        f"Style: EditorialLuxury,{font},{fs_ed},&H00FFFFFF,&H00FFFFFF,&H00141414,&H70000000,0,0,0,0,100,100,4,0,1,2,1,2,64,64,{mv + 10},1",
        f"Style: MinimalBar,{font},{fs_min},&H00FFFFFF,&H00FFFFFF,&H0012141A,&H9912141A,0,0,0,0,100,100,2,0,3,12,0,2,60,60,{mv},1",
        f"Style: NeonPink,{font},{fs_neon},&H00FFFFFF,&H00FFFFFF,&H00B538FF,&H80220A33,-1,0,0,0,100,100,1,0,1,5,2,2,56,56,{mv + 14},1",
        f"Style: CinemaSub,{font},{fs_cin},&H00F2F2F2,&H00FFFFFF,&H00101010,&H80000000,0,0,0,0,100,100,2,0,1,3,1,2,64,64,{mv},1",
        f"Style: TitleBadge,{font},{fs_badge},&H0026EEFF,&H00FFFFFF,&H0012141C,&H9912141C,-1,0,0,0,100,100,2,0,1,5,2,8,48,48,{mv},1",
        "",
        "[Events]",
        "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
        *events,
        "",
    ])
    dest_path.parent.mkdir(parents=True, exist_ok=True)
    dest_path.write_text(content, encoding="utf-8")
    return dest_path


def compose_montage_video(
    ffmpeg_exe: str,
    segment_paths: list[Path],
    segment_durations: list[float],
    shot_transitions: list[tuple[str, float]],
    out_path: Path,
    *,
    encoder_spec: tuple[str, str, bool, list[str]],
    target_duration: float,
    aspect_ratio: str,
    bgm_audio_path: Path | None,
    bgm_volume: float,
    keep_original_audio: bool,
    original_audio_volume: float,
    subtitle_style: str,
    title_text: str,
    subtitle_items: list[dict],
    overlay_items: list[dict],
    tmp_dir: Path,
) -> str:
    """将多段规范化镜头通过逐接缝 xfade/硬切拼接，烧录动态 ASS 字幕与花字，并混入 BPM 卡点 BGM。"""
    out_path.parent.mkdir(parents=True, exist_ok=True)
    enc_name, _, is_hw, enc_args = encoder_spec
    n_seg = len(segment_paths)
    dims = ASPECT_DIMENSIONS.get(aspect_ratio)
    vw, vh = dims if dims is not None else (1080, 1920)
    font_dir = ensure_single_font_dir()
    ascii_ass_name = f"sub_{abs(hash(out_path.name)) % 1000000:06d}.ass"

    ass_file = generate_ass_subtitle_file(
        tmp_dir / ascii_ass_name,
        width=vw,
        height=vh,
        total_duration=target_duration,
        default_style=subtitle_style,
        title_text=title_text,
        subtitle_items=subtitle_items,
        overlay_items=overlay_items,
    )

    has_any_xfade = n_seg > 1 and any(
        t_name not in ("none", "cut") and t_sec >= 0.08
        for t_name, t_sec in shot_transitions[: max(0, n_seg - 1)]
    )

    def build_compose_cmd(use_enc_args: list[str], allow_xfade: bool, allow_ass: bool) -> list[str]:
        cmd = [ffmpeg_exe, "-y", "-hide_banner", "-loglevel", "warning"]
        for sp in segment_paths:
            cmd.extend(["-i", str(sp)])
        bgm_input_idx: int | None = None
        if bgm_audio_path is not None and bgm_audio_path.exists():
            bgm_input_idx = n_seg
            cmd.extend(["-stream_loop", "-1", "-i", str(bgm_audio_path)])

        fc_parts: list[str] = []
        for i in range(n_seg):
            if dims is not None:
                fc_parts.append(
                    f"[{i}:v]scale={vw}:{vh}:force_original_aspect_ratio=increase:flags=fast_bilinear,"
                    f"crop={vw}:{vh},fps=30,setsar=1,settb=AVTB,format=yuv420p[vin{i}]"
                )
            else:
                fc_parts.append(f"[{i}:v]fps=30,setsar=1,settb=AVTB,format=yuv420p[vin{i}]")

        if allow_xfade and n_seg > 1:
            acc = segment_durations[0]
            prev_label = "vin0"
            for i in range(1, n_seg):
                raw_t_name, raw_t_sec = (
                    shot_transitions[i - 1]
                    if i - 1 < len(shot_transitions)
                    else ("fashion_mix", 0.30)
                )
                if raw_t_name == "fashion_mix":
                    t_name = FASHION_TRANSITIONS[(i - 1) % len(FASHION_TRANSITIONS)]
                elif raw_t_name in VALID_XFADE_TRANSITIONS:
                    t_name = raw_t_name
                else:
                    t_name = "fade"

                if raw_t_name in ("none", "cut") or raw_t_sec < 0.08:
                    # 1 帧极短叠化实现平滑卡点硬切，保持全线 xfade 图统一不断裂
                    eff_t_sec = 0.034
                    t_name = "fade"
                else:
                    eff_t_sec = min(float(raw_t_sec), 1.0, max(0.08, min(segment_durations[i - 1], segment_durations[i]) * 0.45))

                offset = max(0.15, acc - eff_t_sec)
                next_label = f"vxf{i}"
                fc_parts.append(
                    f"[{prev_label}][vin{i}]xfade=transition={t_name}:duration={eff_t_sec:.3f}:offset={offset:.3f}[{next_label}]"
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

        if allow_ass and ass_file is not None and ass_file.exists():
            ass_esc = str(ass_file).replace("\\", "/").replace(":", "\\:")
            if font_dir is not None and font_dir.exists():
                fdir_esc = str(font_dir).replace("\\", "/").replace(":", "\\:")
                fc_parts.append(f"[{v_cur}]ass='{ass_esc}':fontsdir='{fdir_esc}'[vsub]")
            else:
                fc_parts.append(f"[{v_cur}]ass='{ass_esc}'[vsub]")
            v_cur = "vsub"

        fade_out_st = max(0.5, target_duration - 0.50)
        fc_parts.append(f"[{v_cur}]fade=t=out:st={fade_out_st:.3f}:d=0.50,format=yuv420p[vout]")

        audio_map_flag = "-an"
        if bgm_input_idx is not None:
            fade_a_st = max(0.5, target_duration - 1.35)
            fc_parts.append(
                f"[{bgm_input_idx}:a]atrim=0:{target_duration:.3f},asetpts=PTS-STARTPTS,"
                f"volume={bgm_volume:.2f},afade=t=in:st=0:d=0.22,afade=t=out:st={fade_a_st:.3f}:d=1.35[abgm]"
            )
            if keep_original_audio:
                fc_parts.append(
                    f"[0:a?]volume={original_audio_volume:.2f}[aorig];[aorig][abgm]amix=inputs=2:duration=longest:dropout_transition=0.2[aout]"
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

    attempts = [(enc_name, enc_args, has_any_xfade, True)]
    if ass_file is not None:
        attempts.append((enc_name, enc_args, has_any_xfade, False))
    if is_hw:
        attempts.append((CPU_FALLBACK_SPEC[0], CPU_FALLBACK_SPEC[3], has_any_xfade, True))
    if has_any_xfade:
        attempts.append((CPU_FALLBACK_SPEC[0], CPU_FALLBACK_SPEC[3], False, False))

    last_err = ""
    for try_enc_name, try_enc_args, try_xfade, try_ass in attempts:
        cmd = build_compose_cmd(try_enc_args, try_xfade, try_ass)
        proc = subprocess.run(
            cmd,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            encoding="utf-8",
            errors="ignore",
            shell=False,
        )
        if proc.returncode == 0 and out_path.exists() and out_path.stat().st_size > 1024:
            return try_enc_name
        last_err = extract_concise_ffmpeg_error(proc.stderr)
        try:
            if out_path.exists():
                out_path.unlink()
        except Exception:
            pass

    raise RuntimeError(f"混剪合成失败（{out_path.name}）：{last_err}")


def snap_duration_to_beat(raw_dur: float, bpm: float) -> float:
    """将分镜时长对齐到半拍网格（最小 0.6s），令转场切换精准落在节拍点上。"""
    half_beat = 30.0 / max(60.0, min(180.0, bpm))
    snapped = max(half_beat * 2.0, round(raw_dur / half_beat) * half_beat)
    return round(snapped, 3)


def build_rich_auto_edit_plan(
    metas: list[VideoMeta],
    *,
    output_count: int,
    target_duration: float,
    shots_per_video: int,
    transition_sec: float,
    transition_style: str,
    motion_style: str,
    color_preset: str,
    filter_intensity: float,
    effect: str,
    subtitle_style: str,
    bgm_style: str,
    bgm_volume: float,
    title_text: str,
    subtitles: list[dict],
    adjust: dict,
    beat_sync: bool,
) -> dict:
    """在用户未显式传入 editPlan 时，自动生成包含特效、转场、运镜、滤镜与节拍卡点的高水准剪辑方案。"""
    n_meta = len(metas)
    eff_shots = max(2, min(shots_per_video, max(2, int(target_duration / 1.5))))
    eff_trans = min(transition_sec, 0.8) if transition_style not in ("none", "cut") else 0.034
    bpm = BGM_BPM_MAP.get(bgm_style, 120.0)

    weights: list[float] = []
    for i in range(eff_shots):
        if i == 0:
            weights.append(0.84)
        elif i == eff_shots - 1:
            weights.append(1.16)
        else:
            weights.append(0.95 if i % 2 == 1 else 1.05)
    w_sum = sum(weights)

    raw_total = target_duration + max(0, eff_shots - 1) * eff_trans
    shot_durs = [round(raw_total * (w / w_sum), 3) for w in weights]
    if beat_sync and bgm_style != "none":
        shot_durs = [snap_duration_to_beat(d, bpm) for d in shot_durs]
    # 严锁总时长，把差值吸收到尾镜
    diff = round(raw_total - sum(shot_durs), 3)
    shot_durs[-1] = round(max(0.8, shot_durs[-1] + diff), 3)

    stride = 3 if math.gcd(n_meta, 3) == 1 else (5 if math.gcd(n_meta, 5) == 1 else 1)
    shot_gap = max(1, n_meta // eff_shots) if n_meta > eff_shots else 1

    # 对待选源视频做按需高光抽样
    chosen_names: set[str] = set()
    for out_idx in range(output_count):
        lead_idx = (out_idx * stride) % n_meta
        for s_idx in range(eff_shots):
            chosen_names.add(metas[(lead_idx + s_idx * shot_gap) % n_meta].name)
    ensure_anchors_for_selected_metas(metas, chosen_names)

    auto_motion_cycle = ["pop_in", "zoom_in", "pan_left", "zoom_out", "pan_right", "breathe"]
    auto_effect_cycle = ["focus_in", "sharpen_pop", "rgb_shake", "glow_soft", "flash_in", "vignette_cinema"]

    videos: list[dict] = []
    for out_idx in range(output_count):
        shots: list[dict] = []
        lead_idx = (out_idx * stride) % n_meta
        for s_idx in range(eff_shots):
            src_idx = (lead_idx + s_idx * shot_gap) % n_meta
            meta = metas[src_idx]
            d_out = shot_durs[s_idx]
            speed = 1.08 if s_idx == 0 else (0.94 if s_idx == eff_shots - 1 else 1.0)
            need_src = d_out * speed + 0.25

            anchors = meta.highlight_times or [0.0]
            anchor = anchors[(out_idx + s_idx) % len(anchors)]
            max_start = max(0.0, meta.duration - need_src)
            start_sec = round(min(anchor, max_start), 2)

            shot_motion = (
                auto_motion_cycle[(s_idx + out_idx) % len(auto_motion_cycle)]
                if motion_style in ("dynamic_zoom", "subtle_zoom")
                else motion_style
            )
            shot_effect = (
                auto_effect_cycle[s_idx % len(auto_effect_cycle)]
                if effect == "none" and s_idx in (0, 2, eff_shots - 1)
                else effect
            )
            shot_trans = (
                FASHION_TRANSITIONS[(s_idx + out_idx - 1) % len(FASHION_TRANSITIONS)]
                if (s_idx > 0 and transition_style == "fashion_mix")
                else ("none" if s_idx == 0 else transition_style)
            )
            shots.append({
                "fileName": meta.name,
                "startSec": start_sec,
                "durationSec": d_out,
                "speed": speed,
                "motion": shot_motion,
                "effect": shot_effect,
                "transition": shot_trans,
                "transitionSec": transition_sec if s_idx > 0 else 0.0,
                "note": "开场拉焦钩子" if s_idx == 0 else ("质感高光特写" if s_idx == eff_shots - 1 else "节奏快切展示"),
            })

        videos.append({
            "outputName": f"时尚大片_{out_idx + 1:02d}_{int(round(target_duration))}s.mp4",
            "titleText": title_text,
            "targetDurationSec": target_duration,
            "bgmStyle": bgm_style,
            "bgmVolume": bgm_volume,
            "filter": color_preset,
            "filterIntensity": filter_intensity,
            "adjust": adjust,
            "subtitleStyle": subtitle_style,
            "subtitles": subtitles,
            "shots": shots,
        })

    return {
        "concept": f"自动商业混剪方案：{color_preset} 调色 + {bgm_style} ({int(bpm)} BPM) 卡点快切 + 动态运镜与氛围特效",
        "bpm": bpm,
        "beatSync": beat_sync,
        "globalFilter": color_preset,
        "filterIntensity": filter_intensity,
        "globalEffect": effect,
        "globalAdjust": adjust,
        "subtitleStyle": subtitle_style,
        "videos": videos,
    }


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


def make_probe_overview_sheet(
    metas: list[VideoMeta],
    ffmpeg_exe: str,
    dest: Path,
    tmp_dir: Path,
) -> Path | None:
    """在 probe_only 模式下为前 8 个视频各高速抽取 1 帧并生成带文件名与时长的素材总览拼图。"""
    sample_metas = metas[:8]
    if not sample_metas:
        return None

    thumbs_dir = tmp_dir / "probe_thumbs"
    thumbs_dir.mkdir(parents=True, exist_ok=True)

    def grab_thumb(idx: int, meta: VideoMeta) -> tuple[int, Image.Image | None]:
        t = min(max(0.1, meta.duration * 0.25), max(0.0, meta.duration - 0.3))
        out_jpg = thumbs_dir / f"t_{idx:02d}.jpg"
        cmd = [
            ffmpeg_exe, "-y", "-hide_banner", "-loglevel", "error",
            "-ss", f"{t:.2f}", "-i", str(meta.path),
            "-frames:v", "1", "-vf", "scale=320:-2:flags=fast_bilinear",
            "-q:v", "4", str(out_jpg),
        ]
        subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=8, shell=False)
        if out_jpg.exists() and out_jpg.stat().st_size > 0:
            try:
                img = Image.open(out_jpg).convert("RGB")
                return idx, img
            except Exception:
                pass
        return idx, None

    with concurrent.futures.ThreadPoolExecutor(max_workers=min(6, len(sample_metas))) as pool:
        results = list(pool.map(lambda p: grab_thumb(*p), enumerate(sample_metas)))

    results.sort(key=lambda x: x[0])
    cell_w, cell_h = 320, 420
    cols = min(4, len(sample_metas))
    rows = math.ceil(len(sample_metas) / cols)
    canvas = Image.new("RGB", (cols * cell_w, rows * cell_h), (20, 22, 28))
    draw = ImageDraw.Draw(canvas)
    try:
        font = ImageFont.truetype("C:/Windows/Fonts/msyh.ttc", 16)
    except Exception:
        font = ImageFont.load_default()

    for idx, img in results:
        meta = sample_metas[idx]
        r_i = idx // cols
        c_i = idx % cols
        x0, y0 = c_i * cell_w, r_i * cell_h
        if img is not None:
            ratio = min(cell_w / img.width, cell_h / img.height)
            nw, nh = max(1, int(img.width * ratio)), max(1, int(img.height * ratio))
            resized = img.resize((nw, nh), Image.Resampling.BILINEAR)
            canvas.paste(resized, (x0 + (cell_w - nw) // 2, y0 + (cell_h - nh) // 2))
        draw.rectangle([x0, y0 + cell_h - 32, x0 + cell_w, y0 + cell_h], fill=(12, 14, 18))
        label = f"{meta.name[:20]} ({meta.duration:.1f}s)"
        draw.text((x0 + 8, y0 + cell_h - 25), label, fill=(240, 244, 255), font=font)

    dest.parent.mkdir(parents=True, exist_ok=True)
    canvas.save(dest, format="JPEG", quality=82, optimize=True)
    return dest


def choose_video_workers(total_jobs: int, is_hw: bool, has_4k: bool) -> int:
    """结合显卡型号、是否 4K 高码率素材与 CPU 核心数选择最优并行路数。"""
    if total_jobs <= 1:
        return 1
    if is_hw:
        return min(3 if has_4k else 4, total_jobs)
    cpu = os.cpu_count() or 4
    return min(3 if cpu >= 8 else 2, total_jobs)


def write_human_readable_plan_md(
    dest: Path,
    edit_plan: dict,
    *,
    encoder_label: str,
    actual_enc: str,
    duration_sec: float,
) -> None:
    """将结构化剪辑方案写入可读 Markdown 文件留档。"""
    lines = [
        "# 小序智能视频剪辑方案说明",
        "",
        f"- **创意总纲**：{edit_plan.get('concept') or '商业风格化多镜头混剪'}",
        f"- **全局滤镜**：`{edit_plan.get('globalFilter') or 'fashion_editorial'}`（强度 {edit_plan.get('filterIntensity', 0.85)}）",
        f"- **编码加速后端**：{encoder_label} (`{actual_enc}`)",
        f"- **总渲染耗时**：{duration_sec} 秒",
        "",
    ]
    for v_idx, vid in enumerate(edit_plan.get("videos", []), start=1):
        lines.append(f"## 成片 {v_idx}：{vid.get('outputName', f'成片_{v_idx}.mp4')}")
        if vid.get("titleText"):
            lines.append(f"- 开场花字：{vid['titleText']}")
        lines.append(f"- 配乐：`{vid.get('bgmStyle', 'fashion_house')}` | 字幕样式：`{vid.get('subtitleStyle', 'hormozi_pop')}`")
        lines.append("")
        lines.append("| 镜号 | 素材 | 起止(秒) | 时长 | 倍速 | 运镜 | 特效 | 转场 | 字幕/花字 |")
        lines.append("|---|---|---|---|---|---|---|---|---|")
        for s_idx, sh in enumerate(vid.get("shots", []), start=1):
            eff_str = ",".join(sh.get("effects") or ([sh.get("effect")] if sh.get("effect") and sh.get("effect") != "none" else [])) or "-"
            sub_str = " / ".join(x for x in [sh.get("titleOverlay"), sh.get("subtitle")] if x) or "-"
            lines.append(
                f"| {s_idx} | {sh['fileName']} | {sh.get('startSec', 0):.2f}s | {sh.get('durationSec', 2.0):.2f}s | "
                f"{sh.get('speed', 1.0):.2f}x | {sh.get('motion', 'none')} | {eff_str} | "
                f"{sh.get('transition', 'none')} | {sub_str} |"
            )
        lines.append("")
    dest.write_text("\n".join(lines), encoding="utf-8")


def run_probe_only_pipeline(
    *,
    ffmpeg_exe: str,
    encoder_spec: tuple[str, str, bool, list[str]],
    video_map: dict[str, Path],
    preview_dir: Path,
    started: float,
    manifest_path: Path,
    params: dict,
) -> None:
    """极速侦察本地视频目录并生成素材清单 mediaInventory 与拼图预览，不产出最终视频。"""
    enc_name, enc_label, is_hw, _ = encoder_spec
    report_progress(15, f"正在并发侦察 {len(video_map)} 个本地视频元数据（{enc_label}）")
    metas = analyze_source_videos(video_map, ffmpeg_exe, sample_highlights=False)

    inventory: list[dict] = []
    for m in metas[:80]:
        orient = "portrait" if m.height > m.width else ("square" if m.width == m.height else "landscape")
        inventory.append({
            "fileName": m.name,
            "durationSec": round(m.duration, 2),
            "width": m.width,
            "height": m.height,
            "fps": m.fps,
            "orientation": orient,
            "isHdr": m.is_hdr,
            "hasAudio": m.has_audio,
            "suggestedAnchors": m.highlight_times[:3],
        })

    tmp_probe_dir = Path(tempfile.mkdtemp(prefix="xuti-probe-"))
    previews: list[dict] = []
    try:
        report_progress(65, "正在抽取核心素材首帧拼图用于策划剪辑方案")
        overview_file = preview_dir / "media_overview.jpg"
        saved = make_probe_overview_sheet(metas, ffmpeg_exe, overview_file, tmp_probe_dir)
        if saved is not None and saved.exists():
            previews.append({
                "previewPath": str(saved),
                "fileName": saved.name,
                "originalName": f"素材目录总览({len(metas)}个视频)",
                "width": 1280,
                "height": 840,
                "originalBytes": sum(m.path.stat().st_size for m in metas),
            })
    finally:
        shutil.rmtree(tmp_probe_dir, ignore_errors=True)

    duration = round(time.time() - started, 2)
    manifest = {
        "editMode": "probe_only",
        "localOutputDir": str(params["inputDir"]),
        "sourceCount": len(metas),
        "outputCount": 0,
        "videoEncoder": enc_name,
        "hardwareAccelerated": is_hw,
        "mediaInventory": inventory,
        "previews": previews,
        "outputs": [],
        "durationSec": duration,
        "note": f"已完成 {len(metas)} 个本地视频极速侦察（耗时 {duration}s，编码后端 {enc_name}）",
    }
    manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")
    report_progress(98, f"素材侦察完成（共 {len(metas)} 个视频，耗时 {duration}s）")


def run_plan_driven_pipeline(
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
    edit_mode_label: str,
) -> None:
    """执行方案驱动商业视频剪辑主流水线（支持全量特效、转场、字幕花字、滤镜、调节与 BPM 卡点）。"""
    enc_name, enc_label, is_hw, _ = encoder_spec
    aspect = str(params.get("aspectRatio", "9:16"))
    fit_mode = str(params.get("fitMode", "crop"))
    hdr_tonemap = bool(params.get("hdrTonemap", True))
    hdr_mode = str(params.get("hdrMode", "fast"))
    beat_sync = bool(params.get("beatSync", True))
    brightness = float(params.get("brightness", 0.0))
    contrast = float(params.get("contrast", 1.04))
    saturation = float(params.get("saturation", 1.05))
    transition_style = str(params.get("transitionStyle", "fashion_mix"))
    transition_sec = max(0.0, min(1.2, float(params.get("transitionSec", 0.32))))
    motion_style = str(params.get("motionStyle", "dynamic_zoom"))
    color_preset = str(params.get("colorPreset", "fashion_editorial"))
    filter_intensity = max(0.0, min(1.0, float(params.get("filterIntensity", 0.85))))
    effect = str(params.get("effect", "none"))
    subtitle_style = str(params.get("subtitleStyle", "hormozi_pop"))
    global_subtitles = list(params.get("subtitles") or [])
    global_adjust = dict(params.get("adjust") or {})
    bgm_style = str(params.get("bgmStyle", "fashion_house"))
    bgm_path_raw = str(params.get("bgmPath") or "")
    bgm_volume = max(0.0, min(1.5, float(params.get("bgmVolume", 0.85))))
    keep_original_audio = bool(params.get("keepOriginalAudio", False)) and (not bool(params.get("mute", False)))
    original_audio_volume = max(0.0, min(1.0, float(params.get("originalAudioVolume", 0.18))))
    title_text = str(params.get("titleText") or "")
    max_preview = max(1, min(10, int(params.get("maxPreviewCount", 4))))

    report_progress(8, f"正在并发读取 {len(video_map)} 个素材元数据（缓存加速中）")
    metas = analyze_source_videos(video_map, ffmpeg_exe, sample_highlights=False)
    meta_by_name = {m.name: m for m in metas}
    has_4k = any(max(m.width, m.height) >= 2560 for m in metas)

    raw_plan = params.get("editPlan")
    if isinstance(raw_plan, dict) and isinstance(raw_plan.get("videos"), list) and len(raw_plan["videos"]) > 0:
        edit_plan = raw_plan
    else:
        target_dur = max(3.0, min(180.0, float(params.get("targetDurationSec") or params.get("maxDurationSec") or 15.0)))
        output_count = max(1, min(30, int(params.get("outputCount", 1))))
        shots_per_video = max(2, min(16, int(params.get("shotsPerVideo", 6))))
        edit_plan = build_rich_auto_edit_plan(
            metas,
            output_count=output_count,
            target_duration=target_dur,
            shots_per_video=shots_per_video,
            transition_sec=transition_sec,
            transition_style=transition_style,
            motion_style=motion_style,
            color_preset=color_preset,
            filter_intensity=filter_intensity,
            effect=effect,
            subtitle_style=subtitle_style,
            bgm_style=bgm_style,
            bgm_volume=bgm_volume,
            title_text=title_text,
            subtitles=global_subtitles,
            adjust=global_adjust,
            beat_sync=beat_sync,
        )

    plan_videos = list(edit_plan.get("videos") or [])
    if not plan_videos:
        raise RuntimeError("剪辑方案中未包含任何有效成片配置")

    # 校验方案中指定的全部文件名，并补全缺失的高光采样
    plan_file_names: set[str] = set()
    for vid in plan_videos:
        for sh in vid.get("shots") or []:
            fn = str(sh.get("fileName") or "").strip()
            if fn not in meta_by_name:
                raise FileNotFoundError(f"剪辑方案引用的视频不存在：{fn}")
            plan_file_names.add(fn)

    tmp_work_dir = Path(tempfile.mkdtemp(prefix="xuti-plan-edit-"))
    used_encoders: set[str] = set()
    written_outputs: list[dict] = []
    final_videos: list[Path] = []

    try:
        total_videos = len(plan_videos)
        workers = choose_video_workers(max(len(v.get("shots", [])) for v in plan_videos), is_hw, has_4k)
        report_progress(
            14,
            f"已启用 {enc_label}（{workers} 路并行），开始按剪辑方案渲染 {total_videos} 条成片",
        )

        plan_global_filter = str(edit_plan.get("globalFilter") or color_preset)
        plan_global_int = float(edit_plan.get("filterIntensity", filter_intensity))
        plan_global_eff = str(edit_plan.get("globalEffect") or effect)
        plan_global_adj = merge_adjust_dicts(global_adjust, edit_plan.get("globalAdjust"))
        plan_sub_style = str(edit_plan.get("subtitleStyle") or subtitle_style)
        plan_beat_sync = bool(edit_plan.get("beatSync", beat_sync))

        for v_idx, vid in enumerate(plan_videos):
            shots = list(vid.get("shots") or [])
            if not shots:
                continue
            vid_bgm_style = str(vid.get("bgmStyle") or bgm_style)
            vid_bgm_vol = max(0.0, min(1.5, float(vid.get("bgmVolume", bgm_volume))))
            vid_bpm = float(edit_plan.get("bpm") or BGM_BPM_MAP.get(vid_bgm_style, 120.0))
            vid_filter = str(vid.get("filter") or plan_global_filter)
            vid_filter_int = float(vid.get("filterIntensity", plan_global_int))
            vid_adj = merge_adjust_dicts(plan_global_adj, vid.get("adjust"))
            vid_sub_style = str(vid.get("subtitleStyle") or plan_sub_style)
            vid_title = str(vid.get("titleText") if vid.get("titleText") is not None else title_text)

            default_name = f"成片_{v_idx + 1:02d}.mp4"
            out_name = safe_output_filename(str(vid.get("outputName") or ""), default_name)
            out_path = output_dir / out_name
            seg_dir = tmp_work_dir / f"v{v_idx + 1:02d}"
            seg_dir.mkdir(parents=True, exist_ok=True)

            # 计算逐接缝转场、准确时间轴与分镜附带的字幕/花字
            shot_transitions: list[tuple[str, float]] = []
            seg_durs: list[float] = []
            for s_idx, sh in enumerate(shots):
                d_sec = max(0.4, float(sh.get("durationSec", 2.5)))
                seg_durs.append(d_sec)
                if s_idx > 0:
                    t_name = str(sh.get("transition") or transition_style)
                    t_sec = float(sh.get("transitionSec", transition_sec))
                    shot_transitions.append((t_name, t_sec))

            # 推算合成后精确时间轴，以便将逐镜 subtitle 与 titleOverlay 映射到全局时间戳
            timeline_starts: list[float] = [0.0]
            acc_t = seg_durs[0]
            for i in range(1, len(shots)):
                t_n, t_s = shot_transitions[i - 1]
                eff_ts = 0.034 if t_n in ("none", "cut") or t_s < 0.08 else min(t_s, 1.0, min(seg_durs[i - 1], seg_durs[i]) * 0.45)
                st_i = max(0.15, acc_t - eff_ts)
                timeline_starts.append(st_i)
                acc_t = st_i + seg_durs[i]

            computed_total_dur = max(1.0, acc_t)
            target_dur = float(vid.get("targetDurationSec") or computed_total_dur)
            target_dur = max(1.5, min(180.0, min(target_dur, computed_total_dur) if abs(target_dur - computed_total_dur) > 0.25 else computed_total_dur))

            vid_subtitles = list(vid.get("subtitles") or global_subtitles)
            vid_overlays: list[dict] = []
            for s_idx, sh in enumerate(shots):
                st_t = timeline_starts[s_idx]
                ed_t = min(target_dur, st_t + seg_durs[s_idx])
                if sh.get("subtitle"):
                    vid_subtitles.append({
                        "startSec": round(st_t + 0.08, 2),
                        "endSec": round(max(st_t + 0.25, ed_t - 0.12), 2),
                        "text": str(sh["subtitle"]),
                        "style": str(sh.get("subtitleStyle") or vid_sub_style),
                        "position": "bottom",
                    })
                if sh.get("titleOverlay"):
                    vid_overlays.append({
                        "startSec": round(st_t + 0.08, 2),
                        "endSec": round(min(ed_t, st_t + 3.0), 2),
                        "text": str(sh["titleOverlay"]),
                    })

            seg_paths: list[Path | None] = [None] * len(shots)

            def render_shot_worker(idx: int, sh: dict) -> tuple[int, Path, str]:
                meta = meta_by_name[str(sh["fileName"])]
                seg_file = seg_dir / f"shot_{idx + 1:02d}.mp4"
                sh_effs: list[str] = []
                if isinstance(sh.get("effects"), list):
                    sh_effs.extend(str(x) for x in sh["effects"] if x)
                elif sh.get("effect"):
                    sh_effs.append(str(sh["effect"]))
                elif plan_global_eff and plan_global_eff != "none":
                    sh_effs.append(plan_global_eff)

                used_enc = render_single_shot_segment(
                    ffmpeg_exe,
                    meta,
                    seg_file,
                    encoder_spec=encoder_spec,
                    start_sec=float(sh.get("startSec", 0.0)),
                    output_duration=seg_durs[idx],
                    speed=float(sh.get("speed", 1.0)),
                    aspect_ratio=aspect,
                    fit_mode=fit_mode,
                    motion_style=str(sh.get("motion") or motion_style),
                    effects=sh_effs,
                    color_preset=str(sh.get("filter") or vid_filter),
                    filter_intensity=float(sh.get("filterIntensity", vid_filter_int)),
                    adjust=merge_adjust_dicts(vid_adj, sh.get("adjust")),
                    brightness=brightness,
                    contrast=contrast,
                    saturation=saturation,
                    keep_audio=keep_original_audio and idx == 0,
                    hdr_tonemap=hdr_tonemap,
                    hdr_mode=hdr_mode,
                    fade_in_sec=0.22 if idx == 0 else 0.0,
                )
                return idx, seg_file, used_enc

            with concurrent.futures.ThreadPoolExecutor(max_workers=workers) as pool:
                futs = {pool.submit(render_shot_worker, idx, sh): sh for idx, sh in enumerate(shots)}
                for fut in concurrent.futures.as_completed(futs):
                    s_idx, seg_file, used_enc = fut.result()
                    seg_paths[s_idx] = seg_file
                    used_encoders.add(used_enc)

            ordered_segs = [p for p in seg_paths if p is not None]

            bgm_file: Path | None = None
            if vid_bgm_style != "none":
                user_bgm = resolve_user_bgm_file(bgm_path_raw, v_idx)
                if user_bgm is not None:
                    bgm_file = user_bgm
                else:
                    bgm_file = tmp_work_dir / f"bgm_{v_idx + 1:02d}.wav"
                    synthesize_fashion_bgm_wav(
                        bgm_file,
                        target_dur + 0.5,
                        vid_bgm_style,
                        variant_idx=v_idx,
                        bpm_override=vid_bpm if plan_beat_sync else None,
                    )

            comp_enc = compose_montage_video(
                ffmpeg_exe,
                ordered_segs,
                seg_durs,
                shot_transitions,
                out_path,
                encoder_spec=encoder_spec,
                target_duration=target_dur,
                aspect_ratio=aspect,
                bgm_audio_path=bgm_file,
                bgm_volume=vid_bgm_vol,
                keep_original_audio=keep_original_audio,
                original_audio_volume=original_audio_volume,
                subtitle_style=vid_sub_style,
                title_text=vid_title,
                subtitle_items=vid_subtitles,
                overlay_items=vid_overlays,
                tmp_dir=tmp_work_dir,
            )
            used_encoders.add(comp_enc)
            final_videos.append(out_path)
            written_outputs.append({
                "source": "+".join(str(sh["fileName"]) for sh in shots),
                "shotCount": len(shots),
                "targetDurationSec": round(target_dur, 2),
                "bgmStyle": vid_bgm_style if bgm_file else "none",
                "colorPreset": vid_filter,
                "subtitleStyle": vid_sub_style,
                "outputPath": str(out_path),
                "bytes": out_path.stat().st_size,
                "shots": shots,
            })

            pct = 16 + int(((v_idx + 1) / total_videos) * 72)
            report_progress(pct, f"已完成第 {v_idx + 1}/{total_videos} 条成片：{out_name}")

        previews: list[dict] = []
        for idx, video_file in enumerate(final_videos[:max_preview]):
            report_progress(
                90 + int((idx / max(1, min(len(final_videos), max_preview))) * 6),
                f"生成关键帧 2x2 拼图预览：{video_file.name}",
            )
            prev_file = preview_dir / f"video_preview_{idx + 1:02d}_{video_file.stem}.jpg"
            vw, vh = make_video_contact_sheet(video_file, prev_file)
            previews.append({
                "previewPath": str(prev_file),
                "fileName": prev_file.name,
                "originalName": video_file.name,
                "width": vw,
                "height": vh,
                "originalBytes": video_file.stat().st_size,
            })

        duration = round(time.time() - started, 2)
        actual_enc = enc_name if enc_name in used_encoders else (sorted(used_encoders)[0] if used_encoders else enc_name)

        # 保存结构化与可读剪辑方案到输出目录，并同步落盘剪映专业版草稿 JSON
        (output_dir / "edit_plan.json").write_text(json.dumps(edit_plan, ensure_ascii=False, indent=2), encoding="utf-8")
        write_human_readable_plan_md(
            output_dir / "剪辑方案说明.md",
            edit_plan,
            encoder_label=enc_label,
            actual_enc=actual_enc,
            duration_sec=duration,
        )
        jianying_draft_dir = write_jianying_draft_json(
            output_dir=output_dir,
            edit_plan=edit_plan,
            written_outputs=written_outputs,
            video_map=video_map,
            aspect_ratio=str(params.get("aspectRatio") or "9:16"),
        )

        manifest = {
            "editMode": edit_mode_label,
            "localOutputDir": str(output_dir),
            "jianyingDraftDir": str(jianying_draft_dir) if jianying_draft_dir else None,
            "sourceCount": len(video_map),
            "outputCount": len(written_outputs),
            "hdrMode": hdr_mode,
            "videoEncoder": actual_enc,
            "hardwareAccelerated": actual_enc != "libx264",
            "parallelWorkers": workers,
            "editPlanSummary": str(edit_plan.get("concept") or f"{edit_mode_label} 共 {len(written_outputs)} 条成片"),
            "outputs": written_outputs,
            "previews": previews,
            "durationSec": duration,
            "note": str(params.get("note") or ""),
        }
        manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")
        report_progress(
            98,
            f"方案驱动剪辑完成（{actual_enc}，共产出 {len(written_outputs)} 条成片，耗时 {duration}s）",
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
    """执行单段精剪/顺序合并兼容模式（全量支持新滤镜、特效、调节、动态字幕与硬件编码）。"""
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
    filter_intensity = max(0.0, min(1.0, float(params.get("filterIntensity", 0.85))))
    effect = str(params.get("effect", "none"))
    subtitle_style = str(params.get("subtitleStyle", "hormozi_pop"))
    subtitles = list(params.get("subtitles") or [])
    adjust = dict(params.get("adjust") or {})
    bgm_style = str(params.get("bgmStyle", "none"))
    bgm_path_raw = str(params.get("bgmPath") or "")
    bgm_volume = max(0.0, min(1.5, float(params.get("bgmVolume", 0.7))))
    original_audio_volume = max(0.0, min(1.0, float(params.get("originalAudioVolume", 0.18))))
    hdr_tonemap = bool(params.get("hdrTonemap", True))
    hdr_mode = str(params.get("hdrMode", "fast"))
    max_preview = max(1, min(10, int(params.get("maxPreviewCount", 4))))
    effective_aspect = "9:16" if (merge_clips and aspect not in ASPECT_DIMENSIONS) else aspect

    for clip in clips:
        fname = str(clip["fileName"])
        if fname not in video_map:
            raise FileNotFoundError(f"输入目录中找不到指定视频文件：{fname}")

    metas = analyze_source_videos({str(c["fileName"]): video_map[str(c["fileName"])] for c in clips}, ffmpeg_exe, sample_highlights=False)
    meta_by_name = {m.name: m for m in metas}
    has_4k = any(max(m.width, m.height) >= 2560 for m in metas)
    total = len(clips)
    workers = choose_video_workers(total, is_hw, has_4k)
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
        eff_list = [effect] if effect and effect != "none" else []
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
            effects=eff_list,
            color_preset=color_preset,
            filter_intensity=filter_intensity,
            adjust=adjust,
            brightness=brightness,
            contrast=contrast,
            saturation=saturation,
            keep_audio=not mute,
            hdr_tonemap=hdr_tonemap,
            hdr_mode=hdr_mode,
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
            eff_trans = 0.034 if trans_style in ("none", "cut") or trans_sec < 0.08 else min(trans_sec, 0.8)
            merged_dur = max(1.0, sum(ordered_durs) - max(0, len(ordered_durs) - 1) * eff_trans)
            bgm_file: Path | None = None
            if bgm_style != "none":
                bgm_file = resolve_user_bgm_file(bgm_path_raw, 0)
                if bgm_file is None:
                    bgm_file = tmp_merge_dir / "bgm.wav"
                    synthesize_fashion_bgm_wav(bgm_file, merged_dur + 0.5, bgm_style, variant_idx=0)
            shot_transitions = [(trans_style, trans_sec) for _ in range(max(0, len(rendered_paths) - 1))]
            comp_enc = compose_montage_video(
                ffmpeg_exe,
                rendered_paths,
                ordered_durs,
                shot_transitions,
                merged_out,
                encoder_spec=encoder_spec,
                target_duration=merged_dur,
                aspect_ratio=effective_aspect,
                bgm_audio_path=bgm_file,
                bgm_volume=bgm_volume,
                keep_original_audio=not mute,
                original_audio_volume=original_audio_volume,
                subtitle_style=subtitle_style,
                title_text=str(params.get("titleText") or ""),
                subtitle_items=subtitles,
                overlay_items=[],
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
        previews.append({
            "previewPath": str(prev_file),
            "fileName": prev_file.name,
            "originalName": video_file.name,
            "width": vw,
            "height": vh,
            "originalBytes": video_file.stat().st_size,
        })

    duration = round(time.time() - started, 2)
    actual_enc = enc_name if enc_name in used_encoders else (sorted(used_encoders)[0] if used_encoders else enc_name)
    manifest = {
        "editMode": "single",
        "localOutputDir": str(output_dir),
        "sourceCount": len(clips),
        "outputCount": len(written_outputs),
        "hdrMode": hdr_mode,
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


POLISH_COLOR_GRADES: dict[str, str] = {
    "cinema_oriental": "eq=contrast=1.08:brightness=-0.01:saturation=0.96,colorbalance=rs=-0.03:gs=0.02:bs=0.04:rh=0.05:gh=0.02:bh=-0.04",
    "luxury_clean": "eq=contrast=1.06:brightness=0.02:saturation=0.94,colorbalance=rs=0.01:gs=0.01:bs=0.02",
    "douyin_vivid": "eq=contrast=1.14:brightness=0.02:saturation=1.20,colorbalance=rs=0.03:gs=0.0:bs=-0.02",
    "film_kodak": "eq=contrast=1.07:brightness=0.01:saturation=0.92,colorbalance=rs=0.07:gs=0.03:bs=-0.06",
}


def detect_local_gpu_polish_tools() -> dict[str, dict]:
    """探测本机 PATH 与小序桌面端 tools 目录下可用的开源 GPU 精修工具，不存在时绝不报错。"""
    import importlib.util

    local_app = os.environ.get("LOCALAPPDATA", "").strip()
    tool_dirs: list[Path] = []
    if local_app:
        tool_dirs.append(Path(local_app) / "XutiDesktopAssistant" / "tools")
    tool_dirs.append(Path(__file__).resolve().parent / "tools")

    def find_exe(names: list[str]) -> str | None:
        for name in names:
            found = shutil.which(name)
            if found:
                return found
            for d in tool_dirs:
                cand = d / name
                if cand.is_file():
                    return str(cand)
        return None

    realesrgan = find_exe(["realesrgan-ncnn-vulkan.exe", "realesrgan-ncnn-vulkan"])
    rife = find_exe(["rife-ncnn-vulkan.exe", "rife-ncnn-vulkan"])
    deepfilter = find_exe(["deep-filter.exe", "deep-filter", "DeepFilterNet"])
    has_codeformer = importlib.util.find_spec("codeformer") is not None
    has_gfpgan = importlib.util.find_spec("gfpgan") is not None

    return {
        "realesrgan": {"available": bool(realesrgan), "path": realesrgan or ""},
        "rife": {"available": bool(rife), "path": rife or ""},
        "deepfilter": {"available": bool(deepfilter), "path": deepfilter or ""},
        "face_restore": {
            "available": bool(has_codeformer or has_gfpgan),
            "engine": "codeformer" if has_codeformer else ("gfpgan" if has_gfpgan else ""),
        },
        "tools_dir": {"available": True, "path": str(tool_dirs[0])},
    }


def detect_scene_cuts_opencv(video_path: Path, threshold: float = 0.38) -> list[float]:
    """借鉴 PySceneDetect：基于 HSV 直方图帧间巴氏距离检测镜头切点时间戳（秒）。"""
    cap = cv2.VideoCapture(str(video_path))
    if not cap.isOpened():
        return []
    cuts: list[float] = []
    try:
        fps = float(cap.get(cv2.CAP_PROP_FPS) or 25.0)
        if not math.isfinite(fps) or fps <= 1.0:
            fps = 25.0
        step = max(1, int(round(fps / 6.0)))
        prev_hist = None
        last_cut_sec = -1.0
        frame_idx = 0
        while True:
            ok, frame = cap.read()
            if not ok or frame is None:
                break
            if frame_idx % step == 0:
                small = cv2.resize(frame, (160, 90), interpolation=cv2.INTER_AREA)
                hsv = cv2.cvtColor(small, cv2.COLOR_BGR2HSV)
                hist = cv2.calcHist([hsv], [0, 1], None, [24, 16], [0, 180, 0, 256])
                cv2.normalize(hist, hist, 0, 1, cv2.NORM_MINMAX)
                if prev_hist is not None:
                    diff = float(cv2.compareHist(prev_hist, hist, cv2.HISTCMP_BHATTACHARYYA))
                    ts = frame_idx / fps
                    if diff >= threshold and (ts - last_cut_sec) >= 0.4:
                        cuts.append(round(ts, 2))
                        last_cut_sec = ts
                prev_hist = hist
            frame_idx += 1
    finally:
        cap.release()
    return cuts[:120]


def detect_trim_bounds_ffmpeg(
    ffmpeg_exe: str,
    video_path: Path,
    duration: float,
) -> tuple[float, float]:
    """借鉴 auto-editor：利用 FFmpeg silencedetect 仅收紧首尾无效死静音气口并保留呼吸留白。"""
    if duration <= 1.5:
        return 0.0, duration
    cmd = [
        ffmpeg_exe,
        "-hide_banner",
        "-i",
        str(video_path),
        "-af",
        "silencedetect=noise=-42dB:d=0.25",
        "-f",
        "null",
        "-",
    ]
    proc = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=90)
    log = (proc.stderr or "") + "\n" + (proc.stdout or "")
    starts = [float(x) for x in re.findall(r"silence_start:\s*([0-9.]+)", log)]
    ends = [float(x) for x in re.findall(r"silence_end:\s*([0-9.]+)", log)]

    trim_start = 0.0
    trim_end = duration
    if starts and ends and starts[0] <= 0.15:
        trim_start = max(0.0, ends[0] - 0.10)
    if starts and starts[-1] > max(trim_start + 0.8, duration * 0.5):
        if len(ends) < len(starts) or (ends and abs(ends[-1] - duration) <= 0.2):
            trim_end = min(duration, starts[-1] + 0.12)
    if trim_end - trim_start < max(0.8, duration * 0.25):
        return 0.0, duration
    return round(trim_start, 3), round(trim_end, 3)


def run_polish_pipeline(
    *,
    ffmpeg_exe: str,
    output_dir: Path,
    preview_dir: Path,
    encoder_spec: tuple[str, str, bool, list[str]],
    video_map: dict[str, Path],
    params: dict,
    started: float,
    manifest_path: Path,
) -> None:
    """商业级视频精修 / 精剪流水线：去气口、镜头切点探测、调色去噪锐化、广播级响度母带与剪映草稿输出。"""
    enc_name, enc_label, _is_hw, enc_args = encoder_spec
    opts = params.get("polishOptions") if isinstance(params.get("polishOptions"), dict) else {}
    trim_silence = bool(opts.get("trimSilence", True))
    loudnorm = bool(opts.get("loudnorm", True))
    denoise_audio = bool(opts.get("denoiseAudio", True))
    scene_detect = bool(opts.get("sceneDetect", True))
    want_upscale = bool(opts.get("upscale", False))
    want_60fps = bool(opts.get("interpolate60fps", False))
    want_face = bool(opts.get("faceRestore", False))
    color_grade = str(opts.get("colorGrade") or "cinema_oriental")

    tools = detect_local_gpu_polish_tools()
    report_progress(8, f"已就绪：{enc_label}；正在检测本机 GPU 精修插件")

    output_dir.mkdir(parents=True, exist_ok=True)
    color_expr = POLISH_COLOR_GRADES.get(color_grade, "")
    max_previews = max(1, min(10, int(params.get("maxPreviewCount", 4) or 4)))

    processed_outputs: list[dict] = []
    previews: list[dict] = []
    scene_cuts_all: dict[str, list[float]] = {}
    items = list(video_map.items())
    total = len(items)
    tmp_root = Path(tempfile.mkdtemp(prefix="xuti_polish_"))
    try:
        for idx, (fname, src_path) in enumerate(items):
            pct = 12 + int(round((idx / max(1, total)) * 74))
            report_progress(pct, f"正在精修 ({idx + 1}/{total})：{fname}")
            duration, vw, vh, fps, _is_hdr, has_audio = parse_ffmpeg_media_info(src_path, ffmpeg_exe)

            cuts: list[float] = []
            if scene_detect:
                cuts = detect_scene_cuts_opencv(src_path)
                scene_cuts_all[fname] = cuts

            trim_start, trim_end = (0.0, duration)
            if trim_silence and has_audio:
                trim_start, trim_end = detect_trim_bounds_ffmpeg(ffmpeg_exe, src_path, duration)

            # 可选：若本机已安装 DeepFilterNet CLI 则先对人声音轨执行深度学习降噪
            denoised_audio_path: Path | None = None
            if denoise_audio and has_audio and tools["deepfilter"]["available"]:
                try:
                    raw_wav = tmp_root / f"raw_{idx}.wav"
                    df_out_dir = tmp_root / f"df_{idx}"
                    df_out_dir.mkdir(parents=True, exist_ok=True)
                    subprocess.run(
                        [
                            ffmpeg_exe, "-y",
                            "-ss", str(trim_start), "-to", str(trim_end),
                            "-i", str(src_path), "-vn", "-ar", "48000", "-ac", "1",
                            str(raw_wav),
                        ],
                        capture_output=True, check=True, timeout=120,
                    )
                    subprocess.run(
                        [tools["deepfilter"]["path"], str(raw_wav), "-o", str(df_out_dir)],
                        capture_output=True, check=True, timeout=180,
                    )
                    cand_wav = df_out_dir / raw_wav.name
                    if cand_wav.is_file() and cand_wav.stat().st_size > 1000:
                        denoised_audio_path = cand_wav
                except Exception:
                    denoised_audio_path = None

            out_name = safe_output_filename(f"{src_path.stem}_精修.mp4", f"polished_{idx + 1}.mp4")
            out_path = output_dir / out_name

            vf_parts: list[str] = ["scale=trunc(iw/2)*2:trunc(ih/2)*2,setsar=1"]
            if want_upscale and max(vw, vh) < 1920 and not tools["realesrgan"]["available"]:
                scale_factor = 1920.0 / max(1, max(vw, vh))
                tw = max(2, (int(round(vw * scale_factor)) // 2) * 2)
                th = max(2, (int(round(vh * scale_factor)) // 2) * 2)
                vf_parts.append(f"scale={tw}:{th}:flags=lanczos")
            vf_parts.extend(["hqdn3d=1.2:1.2:4:4", "unsharp=5:5:0.75:5:5:0.15"])
            if color_expr:
                vf_parts.append(color_expr)
            if want_60fps and fps < 55.0:
                vf_parts.append("minterpolate=fps=60:mi_mode=blend" if not tools["rife"]["available"] else "fps=60")

            af_parts: list[str] = []
            if denoise_audio and not denoised_audio_path:
                af_parts.append("afftdn=nf=-25")
            if loudnorm:
                af_parts.extend([
                    "highpass=f=85",
                    "acompressor=threshold=-18dB:ratio=2.4:attack=15:release=180",
                    "loudnorm=I=-14:TP=-1.5:LRA=11",
                ])

            cmd = [ffmpeg_exe, "-y"]
            if trim_start > 0.01 or trim_end < duration - 0.05:
                cmd.extend(["-ss", f"{trim_start:.3f}", "-to", f"{trim_end:.3f}"])
            cmd.extend(["-i", str(src_path)])
            if denoised_audio_path is not None:
                cmd.extend(["-i", str(denoised_audio_path), "-map", "0:v:0", "-map", "1:a:0"])
            cmd.extend(["-vf", ",".join(vf_parts)])
            if has_audio:
                if af_parts:
                    cmd.extend(["-af", ",".join(af_parts)])
                cmd.extend(["-ar", "48000", "-ac", "2", "-c:a", "aac", "-b:a", "192k"])
            else:
                cmd.extend(["-an"])
            cmd.extend([*enc_args, "-pix_fmt", "yuv420p", "-movflags", "+faststart", str(out_path)])

            proc = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=600)
            if proc.returncode != 0:
                raise RuntimeError(f"精修 {fname} 失败：{extract_concise_ffmpeg_error(proc.stderr)}")

            final_dur = max(0.5, trim_end - trim_start)
            processed_outputs.append({
                "fileName": out_name,
                "sourceName": fname,
                "path": str(out_path),
                "durationSec": round(final_dur, 2),
                "trimmedSec": round(max(0.0, duration - final_dur), 2),
                "sceneCutsCount": len(cuts),
                "audioDenoiseEngine": "DeepFilterNet" if denoised_audio_path else ("afftdn" if (denoise_audio and has_audio) else "none"),
                "shots": [{
                    "fileName": out_name,
                    "startSec": 0.0,
                    "endSec": round(final_dur, 2),
                    "durationSec": round(final_dur, 2),
                    "speed": 1.0,
                }],
            })

            if len(previews) < max_previews:
                pv_path = preview_dir / f"polish_preview_{idx + 1}.jpg"
                try:
                    pw, ph = make_video_contact_sheet(out_path, pv_path)
                    previews.append({
                        "fileName": pv_path.name,
                        "originalName": out_name,
                        "width": pw,
                        "height": ph,
                        "bytes": pv_path.stat().st_size,
                    })
                except Exception:
                    pass

        report_progress(92, "正在生成镜头切点清单、精修报告与剪映草稿")
        (output_dir / "scene_cuts.json").write_text(
            json.dumps(scene_cuts_all, ensure_ascii=False, indent=2),
            encoding="utf-8",
        )
        polished_map = {item["fileName"]: Path(item["path"]) for item in processed_outputs}
        draft_dir = write_jianying_draft_json(
            output_dir=output_dir,
            edit_plan={"concept": f"{params.get('title', '视频精修')}_精修草稿"},
            written_outputs=processed_outputs,
            video_map=polished_map,
        )

        notes: list[str] = []
        if want_upscale and not tools["realesrgan"]["available"]:
            notes.append(f"未检测到 realesrgan-ncnn-vulkan.exe，已回退 FFmpeg Lanczos 超分+锐化（可将开源插件放入 {tools['tools_dir']['path']}）")
        if want_60fps and not tools["rife"]["available"]:
            notes.append("未检测到 rife-ncnn-vulkan.exe，已使用 FFmpeg 帧混合升频 60fps")
        if want_face and not tools["face_restore"]["available"]:
            notes.append("未检测到 CodeFormer/GFPGAN Python 包，已跳过面部复原")
        if denoise_audio and not tools["deepfilter"]["available"]:
            notes.append("未检测到 deep-filter.exe，已使用 FFmpeg afftdn 降噪")

        report_lines = [
            "# 视频精修 / 精剪执行报告",
            "",
            f"- 编码引擎：{enc_label} (`{enc_name}`)",
            f"- 调色风格：`{color_grade}`",
            f"- 处理数量：{len(processed_outputs)} 条（原视频文件未做任何修改）",
            f"- 耗时：{round(time.time() - started, 2)} 秒",
            f"- 剪映草稿：`{draft_dir}`" if draft_dir else "- 剪映草稿：无",
            "",
            "## 本机开源 GPU 插件探测",
            f"- Real-ESRGAN 超分：{'✅ 已就绪' if tools['realesrgan']['available'] else '⚪ 未安装（已自动回退 FFmpeg）'}",
            f"- Practical-RIFE 补帧：{'✅ 已就绪' if tools['rife']['available'] else '⚪ 未安装（已自动回退 FFmpeg）'}",
            f"- DeepFilterNet 降噪：{'✅ 已就绪' if tools['deepfilter']['available'] else '⚪ 未安装（已自动回退 afftdn）'}",
            f"- CodeFormer/GFPGAN 人脸：{'✅ 已就绪' if tools['face_restore']['available'] else '⚪ 未安装'}",
            "",
            "## 明细",
            *[
                f"- `{item['sourceName']}` → `{item['fileName']}`（时长 {item['durationSec']}s，收紧静音 {item['trimmedSec']}s，切点 {item['sceneCutsCount']} 处，降噪 `{item['audioDenoiseEngine']}`）"
                for item in processed_outputs
            ],
            *(["" , "## 说明", *[f"- {n}" for n in notes]] if notes else []),
            "",
        ]
        (output_dir / "视频精修报告.md").write_text("\n".join(report_lines), encoding="utf-8")

        manifest = {
            "ok": True,
            "editMode": "polish",
            "encoder": enc_name,
            "encoderLabel": enc_label,
            "localOutputDir": str(output_dir),
            "jianyingDraftDir": str(draft_dir) if draft_dir else "",
            "sceneCutsFile": str(output_dir / "scene_cuts.json"),
            "reportFile": str(output_dir / "视频精修报告.md"),
            "gpuTools": tools,
            "notes": notes,
            "outputs": processed_outputs,
            "previews": previews,
            "elapsedSec": round(time.time() - started, 2),
        }
        manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")
        report_progress(100, f"已完成 {len(processed_outputs)} 条视频商业级精修，保存至 {output_dir.name}")
    finally:
        shutil.rmtree(tmp_root, ignore_errors=True)


def run(config_path: Path) -> None:
    """脚本主入口：探测最佳硬件编码 FFmpeg 并分派至侦察/方案驱动/混剪/单剪流水线。"""
    started = time.time()
    config = json.loads(config_path.read_text(encoding="utf-8"))
    params = config["params"]
    input_dir = Path(params["inputDir"])
    preview_dir = Path(config["previewDir"])
    manifest_path = Path(config["manifestPath"])
    preview_dir.mkdir(parents=True, exist_ok=True)

    report_progress(4, "正在扫描本机视频素材目录并探测最佳硬件加速引擎")
    video_map = collect_source_videos(input_dir)
    if not video_map:
        raise RuntimeError(f"文件夹中未找到可剪辑的视频文件（支持 mp4/mov/mkv/avi）：{input_dir}")

    preferred_ff = str(config.get("ffmpegPath") or params.get("ffmpegPath") or "")
    ffmpeg_exe, encoder_spec = resolve_best_ffmpeg_and_encoder(preferred_ff)

    raw_mode = str(params.get("editMode") or "").strip().lower()
    if raw_mode == "probe_only":
        run_probe_only_pipeline(
            ffmpeg_exe=ffmpeg_exe,
            encoder_spec=encoder_spec,
            video_map=video_map,
            preview_dir=preview_dir,
            started=started,
            manifest_path=manifest_path,
            params=params,
        )
        return

    if raw_mode == "polish":
        subdir = safe_subdir_name(params.get("outputSubdir", ""), "小序视频精修")
        output_dir = input_dir / subdir
        run_polish_pipeline(
            ffmpeg_exe=ffmpeg_exe,
            output_dir=output_dir,
            preview_dir=preview_dir,
            encoder_spec=encoder_spec,
            video_map=video_map,
            params=params,
            started=started,
            manifest_path=manifest_path,
        )
        return

    subdir = safe_subdir_name(params.get("outputSubdir", ""), "小序剪辑")
    output_dir = input_dir / subdir
    output_dir.mkdir(parents=True, exist_ok=True)

    has_explicit_clips = bool(params.get("clips"))
    has_edit_plan = isinstance(params.get("editPlan"), dict) and bool(params["editPlan"].get("videos"))
    output_count = int(params.get("outputCount", 1) or 1)

    if raw_mode == "plan_driven" or has_edit_plan:
        run_plan_driven_pipeline(
            ffmpeg_exe=ffmpeg_exe,
            input_dir=input_dir,
            output_dir=output_dir,
            preview_dir=preview_dir,
            encoder_spec=encoder_spec,
            video_map=video_map,
            params=params,
            started=started,
            manifest_path=manifest_path,
            edit_mode_label="plan_driven",
        )
    elif raw_mode == "single" or (raw_mode != "montage" and has_explicit_clips and output_count <= 1):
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
    else:
        run_plan_driven_pipeline(
            ffmpeg_exe=ffmpeg_exe,
            input_dir=input_dir,
            output_dir=output_dir,
            preview_dir=preview_dir,
            encoder_spec=encoder_spec,
            video_map=video_map,
            params=params,
            started=started,
            manifest_path=manifest_path,
            edit_mode_label="montage",
        )


def write_jianying_draft_json(
    *,
    output_dir: Path,
    edit_plan: dict,
    written_outputs: list[dict],
    video_map: dict[str, Path],
    aspect_ratio: str = "9:16",
) -> Path | None:
    """在剪辑输出目录同步生成指向本机真实源素材的剪映专业版草稿 JSON，便于人工 3 分钟微调定稿。"""
    if not written_outputs:
        return None
    draft_dir = output_dir / "jianying_draft"
    draft_dir.mkdir(parents=True, exist_ok=True)
    w, h = ASPECT_DIMENSIONS.get(aspect_ratio, (1080, 1920))
    primary = written_outputs[0]
    shots = primary.get("shots") or []
    us = 1_000_000
    now_us = int(time.time() * us)
    videos: list[dict] = []
    video_segments: list[dict] = []
    cursor_sec = 0.0
    for idx, sh in enumerate(shots):
        fname = str(sh.get("fileName") or "")
        src_path = video_map.get(fname)
        start_s = float(sh.get("startSec") or 0.0)
        end_s = float(sh.get("endSec") or (start_s + float(sh.get("durationSec") or 3.0)))
        dur_s = max(0.5, end_s - start_s)
        mat_id = f"mat-video-{idx + 1}"
        videos.append({
            "id": mat_id,
            "type": "video",
            "path": str(src_path.resolve()) if src_path else fname,
            "material_name": fname or f"shot_{idx + 1}",
            "duration": int(round(dur_s * us)),
            "width": w,
            "height": h,
        })
        video_segments.append({
            "id": f"seg-video-{idx + 1}",
            "material_id": mat_id,
            "source_timerange": {"start": int(round(start_s * us)), "duration": int(round(dur_s * us))},
            "target_timerange": {"start": int(round(cursor_sec * us)), "duration": int(round(dur_s * us))},
            "speed": float(sh.get("speed") or 1.0),
            "volume": 1.0,
            "extra_material_refs": [],
        })
        cursor_sec += dur_s
    total_us = max(us, int(round(cursor_sec * us)))
    draft_id = f"XUTI-LOCAL-{int(time.time())}"
    draft_content = {
        "id": draft_id,
        "name": str(edit_plan.get("concept") or "XUTI_本机剪辑草稿")[:60],
        "duration": total_us,
        "fps": 30.0,
        "platform": {"os": "windows", "app_id": 3704, "app_source": "lv"},
        "canvas_config": {"width": w, "height": h, "ratio": aspect_ratio},
        "materials": {"videos": videos, "audios": [], "texts": [], "transitions": [], "effects": []},
        "tracks": [{"id": "track-video-main", "type": "video", "flag": 0, "segments": video_segments}],
    }
    draft_meta = {
        "draft_id": draft_id,
        "draft_name": draft_content["name"],
        "draft_fold_path": str(draft_dir.resolve()),
        "tm_draft_create": now_us,
        "tm_draft_modified": now_us,
        "tm_duration": total_us,
        "draft_resolution": f"{w}x{h}",
        "draft_fps": 30,
    }
    (draft_dir / "draft_content.json").write_text(json.dumps(draft_content, ensure_ascii=False, indent=2), encoding="utf-8")
    (draft_dir / "draft_meta_info.json").write_text(json.dumps(draft_meta, ensure_ascii=False, indent=2), encoding="utf-8")
    return draft_dir


def main() -> None:
    parser = argparse.ArgumentParser(description="小序受控本机商业视频剪辑与方案驱动引擎")
    parser.add_argument("--config", required=True, help="JSON 配置文件路径")
    args = parser.parse_args()
    run(Path(args.config))


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        print(f"ERROR {exc}", file=sys.stderr, flush=True)
        sys.exit(1)
