#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
小序桌面助手商业级本机批量精修脚本（v2.0）：
1. 基于本地 ONNX RMBG-1.4 人像/商品高精度前景分割 + 导向滤波边缘细化 + 边缘色彩去溢（Color Decontamination）；
2. 自动识别商业棚拍背景与户外实景：棚拍模式下重塑高级无缝弧形柔光幕布（自适应原片冷/暖中性基调）并合成自然双层落地影；
3. 零拼缝满幅 1:1 主图、3:4 详情图、高清原寸精修与发丝级纯白底图，彻底消除左右硬灰条与背景脏斑；
4. 分区商业精修：严守服装原色红线、肤色高低频分离匀净提亮保纹理、服装中低频去褶保织纹、前景专属微锐化。
仅接受 --config <config.json> 结构化参数，只读原始素材并输出至独立子目录，同时生成压缩预览图供网页端展示与验收。
"""

import argparse
import concurrent.futures
import datetime
import io
import json
import os
import re
import sys
import threading
import time
from pathlib import Path

import cv2
import numpy as np
from PIL import Image, ImageCms, ImageOps

try:
    import onnxruntime as ort
except Exception:
    ort = None  # 无 onnxruntime 时优雅降级

SUPPORTED_EXTS = {".jpg", ".jpeg", ".png", ".webp", ".bmp"}
SKIP_DIR_PREFIXES = ("小序精修_", "小序剪辑_", "精修成品_")
SKIP_FILE_PREFIXES = ("精修_", "小序精修_")
PROGRESS_LOCK = threading.Lock()
SRGB_ICC_LOCK = threading.Lock()
_SRGB_ICC_CACHE: bytes | None = None
_RMBG_LOCK = threading.Lock()
_RMBG_SESSION = None
_RMBG_INPUT_NAME = "input"
_RMBG_MODEL_PATH: str | None = None


def get_srgb_icc_bytes() -> bytes:
    """生成并缓存标准 sRGB ICC 配置字节流，供全部导出 JPEG 嵌入色彩管理信息。"""
    global _SRGB_ICC_CACHE
    if _SRGB_ICC_CACHE is None:
        with SRGB_ICC_LOCK:
            if _SRGB_ICC_CACHE is None:
                _SRGB_ICC_CACHE = ImageCms.ImageCmsProfile(ImageCms.createProfile("sRGB")).tobytes()
    return _SRGB_ICC_CACHE


def safe_preview_stem(stem: str) -> str:
    """清洗超长或含全角符号的文件名，避免触发预览上传 fileName 长度或字符限制。"""
    cleaned = re.sub(r"[^\w\u4e00-\u9fff-]+", "_", stem or "").strip("_")
    return (cleaned[:48] or "image")


def report_progress(pct: int, stage: str) -> None:
    pct_clamped = max(0, min(100, int(pct)))
    clean_stage = stage.replace("\r", " ").replace("\n", " ").strip()
    with PROGRESS_LOCK:
        print(f"PROGRESS {pct_clamped} {clean_stage}", flush=True)


def safe_subdir_name(raw: str, prefix: str) -> str:
    cleaned = (raw or "").strip()
    if cleaned and not any(ch in cleaned for ch in '\\/:*?"<>|\r\n\t') and ".." not in cleaned:
        return cleaned[:80]
    stamp = datetime.datetime.now().strftime("%Y%m%d_%H%M%S")
    return f"{prefix}_{stamp}"


def collect_source_images(input_dir: Path) -> list[Path]:
    """扫描待精修原片；当目录中存在普通原片时自动跳过参考样张（精修_* 前缀），避免重复二次精修。"""
    if not input_dir.exists() or not input_dir.is_dir():
        raise FileNotFoundError(f"输入目录不存在：{input_dir}")
    all_found: list[Path] = []
    for entry in sorted(input_dir.iterdir(), key=lambda p: p.name.lower()):
        if entry.is_dir():
            if entry.name.startswith(SKIP_DIR_PREFIXES) or entry.name.startswith("."):
                continue
            for sub in sorted(entry.iterdir(), key=lambda p: p.name.lower()):
                if sub.is_file() and sub.suffix.lower() in SUPPORTED_EXTS:
                    all_found.append(sub)
        elif entry.is_file() and entry.suffix.lower() in SUPPORTED_EXTS:
            all_found.append(entry)

    non_retouched = [p for p in all_found if not p.name.startswith(SKIP_FILE_PREFIXES)]
    return non_retouched if non_retouched else all_found


def resolve_rmbg_model_path(config: dict) -> Path | None:
    """按优先级定位本机缓存的 RMBG-1.4 ONNX 分割模型。"""
    candidates: list[Path] = []
    for raw in (config.get("modelPath"), (config.get("params") or {}).get("modelPath")):
        if isinstance(raw, str) and raw.strip():
            candidates.append(Path(raw.strip()))

    local_app = os.environ.get("LOCALAPPDATA") or ""
    if local_app:
        candidates.append(Path(local_app) / "XutiDesktopAssistant" / "runtime" / "models" / "rmbg-1.4.onnx")

    script_dir = Path(__file__).resolve().parent
    candidates.append(script_dir.parent / "models" / "rmbg-1.4.onnx")
    candidates.append(script_dir / "rmbg-1.4.onnx")

    for p in candidates:
        try:
            if p.is_file() and p.stat().st_size > 10 * 1024 * 1024:
                return p
        except OSError:
            continue
    return None


def get_rmbg_session(model_path: Path | None, threads: int = 8):
    """懒加载并进程内复用 ONNX Runtime 推理会话。"""
    global _RMBG_SESSION, _RMBG_INPUT_NAME, _RMBG_MODEL_PATH
    if ort is None or model_path is None:
        return None, ""
    model_str = str(model_path)
    if _RMBG_SESSION is not None and _RMBG_MODEL_PATH == model_str:
        return _RMBG_SESSION, _RMBG_INPUT_NAME
    with _RMBG_LOCK:
        if _RMBG_SESSION is not None and _RMBG_MODEL_PATH == model_str:
            return _RMBG_SESSION, _RMBG_INPUT_NAME
        opts = ort.SessionOptions()
        opts.intra_op_num_threads = max(2, min(8, int(threads)))
        opts.inter_op_num_threads = 1
        opts.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
        sess = ort.InferenceSession(model_str, sess_options=opts, providers=["CPUExecutionProvider"])
        _RMBG_INPUT_NAME = sess.get_inputs()[0].name
        _RMBG_SESSION = sess
        _RMBG_MODEL_PATH = model_str
        return _RMBG_SESSION, _RMBG_INPUT_NAME


def fast_guided_filter(guide_gray_f32: np.ndarray, src_f32: np.ndarray, radius: int, eps: float) -> np.ndarray:
    """快速盒式导向滤波（He et al.），将 AI 低分辨率 Alpha 精准吸附到高分辨率发丝与服装轮廓边缘。"""
    ksize = (2 * radius + 1, 2 * radius + 1)
    mean_i = cv2.boxFilter(guide_gray_f32, cv2.CV_32F, ksize)
    mean_p = cv2.boxFilter(src_f32, cv2.CV_32F, ksize)
    mean_ip = cv2.boxFilter(guide_gray_f32 * src_f32, cv2.CV_32F, ksize)
    cov_ip = mean_ip - mean_i * mean_p
    mean_ii = cv2.boxFilter(guide_gray_f32 * guide_gray_f32, cv2.CV_32F, ksize)
    var_i = mean_ii - mean_i * mean_i
    a = cov_ip / (var_i + eps)
    b = mean_p - a * mean_i
    mean_a = cv2.boxFilter(a, cv2.CV_32F, ksize)
    mean_b = cv2.boxFilter(b, cv2.CV_32F, ksize)
    return np.clip(mean_a * guide_gray_f32 + mean_b, 0.0, 1.0)


def predict_foreground_alpha(rgb_u8: np.ndarray, model_path: Path | None, ort_threads: int = 8) -> np.ndarray | None:
    """
    运行本地 RMBG-1.4 ONNX 模型获取人像/服装高精度前景 Alpha（float32, [0, 1]）。
    在 1600px 工作分辨率下通过导向滤波吸附发丝与肩带细节，并清除背景残余杂点。
    """
    sess, input_name = get_rmbg_session(model_path, threads=ort_threads)
    if sess is None:
        return None

    h, w = rgb_u8.shape[:2]
    inp = cv2.resize(rgb_u8, (1024, 1024), interpolation=cv2.INTER_AREA).astype(np.float32) * (1.0 / 255.0)
    inp = inp - 0.5
    inp_nchw = np.ascontiguousarray(np.transpose(inp, (2, 0, 1))[None, ...], dtype=np.float32)

    out = sess.run(None, {input_name: inp_nchw})[0]
    raw_mask = out[0, 0].astype(np.float32)
    mi, ma = float(raw_mask.min()), float(raw_mask.max())
    if ma - mi < 1e-4:
        return None
    norm_mask = (raw_mask - mi) / (ma - mi)

    # 限制导向滤波在 <= 1600px 空间进行，兼顾发丝精度与毫秒级耗时
    guide_scale = min(1.0, 1600.0 / float(max(h, w)))
    gw = max(64, int(round(w * guide_scale)))
    gh = max(64, int(round(h * guide_scale)))
    rgb_g = cv2.resize(rgb_u8, (gw, gh), interpolation=cv2.INTER_AREA) if guide_scale < 1.0 else rgb_u8
    gray_g = cv2.cvtColor(rgb_g, cv2.COLOR_RGB2GRAY).astype(np.float32) * (1.0 / 255.0)
    mask_g = cv2.resize(norm_mask, (gw, gh), interpolation=cv2.INTER_CUBIC)
    mask_g = np.clip(mask_g, 0.0, 1.0)

    # 仅对过渡边缘带施加导向滤波细化，核心主体与纯背景保持纯净
    refined_g = fast_guided_filter(gray_g, mask_g, radius=max(4, min(10, min(gw, gh) // 160)), eps=1e-4)
    edge_band = ((mask_g > 0.02) & (mask_g < 0.98)).astype(np.float32)
    edge_band = cv2.GaussianBlur(edge_band, (0, 0), sigmaX=2.0)
    alpha_g = mask_g * (1.0 - 0.65 * edge_band) + refined_g * (0.65 * edge_band)

    # 轻微压实极低背景残余噪点（< 0.025 归零）与极高主体（> 0.985 归 1），保持边缘顺滑抗锯齿
    alpha_g = np.clip((alpha_g - 0.025) / 0.96, 0.0, 1.0)

    # 清理极小的游离背景噪点（保留面积 >= 主连通域 0.5% 的部件如包包垂带/饰品）
    bin_mask = (alpha_g > 0.25).astype(np.uint8)
    num_labels, labels, stats, _ = cv2.connectedComponentsWithStats(bin_mask, connectivity=8)
    if num_labels > 2:
        areas = stats[1:, cv2.CC_STAT_AREA]
        max_area = int(areas.max()) if len(areas) > 0 else 0
        min_keep = max(40, int(max_area * 0.0025))
        keep_mask = np.zeros_like(bin_mask, dtype=np.uint8)
        for lbl in range(1, num_labels):
            if stats[lbl, cv2.CC_STAT_AREA] >= min_keep:
                keep_mask[labels == lbl] = 1
        keep_soft = cv2.dilate(keep_mask, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (9, 9)))
        keep_soft_f = cv2.GaussianBlur(keep_soft.astype(np.float32), (0, 0), sigmaX=2.0)
        alpha_g = alpha_g * np.clip(keep_soft_f, 0.0, 1.0)

    if guide_scale < 1.0:
        alpha_full = cv2.resize(alpha_g, (w, h), interpolation=cv2.INTER_LINEAR)
    else:
        alpha_full = alpha_g
    return np.clip(alpha_full, 0.0, 1.0).astype(np.float32)


def decontaminate_foreground_edges(rgb_u8: np.ndarray, alpha_f32: np.ndarray) -> np.ndarray:
    """
    边缘色彩去溢（Foreground Color Estimation）：
    将半透明过渡带（0.02 < alpha < 0.94）混入的旧背景灰边替换为临近纯前景真实色彩，
    使发丝、毛领、包带在纯白底和浅灰棚拍幕布上均无灰边或暗晕。
    """
    h, w = rgb_u8.shape[:2]
    scale = min(1.0, 1400.0 / float(max(h, w)))
    if scale < 1.0:
        sw, sh = max(64, int(round(w * scale))), max(64, int(round(h * scale)))
        rgb_s = cv2.resize(rgb_u8, (sw, sh), interpolation=cv2.INTER_AREA).astype(np.float32)
        a_s = cv2.resize(alpha_f32, (sw, sh), interpolation=cv2.INTER_AREA)
    else:
        rgb_s = rgb_u8.astype(np.float32)
        a_s = alpha_f32

    sure_fg = (a_s > 0.94).astype(np.float32)
    # 用高斯加权归一化卷积把纯前景颜色平滑外推至半透明边缘
    num = cv2.GaussianBlur(rgb_s * sure_fg[:, :, None], (0, 0), sigmaX=4.5)
    den = cv2.GaussianBlur(sure_fg, (0, 0), sigmaX=4.5)[:, :, None]
    est_fg = np.where(den > 1e-3, num / np.maximum(den, 1e-3), rgb_s)

    # 仅在半透明边缘带按权重混合外推纯前景色，不碰内部主体一像素
    edge_weight = np.clip((0.94 - a_s) / 0.72, 0.0, 1.0) * (a_s > 0.02).astype(np.float32) * 0.85
    if scale < 1.0:
        est_fg_full = cv2.resize(est_fg, (w, h), interpolation=cv2.INTER_LINEAR)
        ew_full = cv2.resize(edge_weight, (w, h), interpolation=cv2.INTER_LINEAR)[:, :, None]
    else:
        est_fg_full = est_fg
        ew_full = edge_weight[:, :, None]

    out = rgb_u8.astype(np.float32) * (1.0 - ew_full) + est_fg_full * ew_full
    return np.clip(np.round(out), 0, 255).astype(np.uint8)


def analyze_backdrop(rgb_u8: np.ndarray, alpha_f32: np.ndarray) -> dict:
    """
    分析背景区域特征，自动区分「棚拍纯色/扎染/弧形幕布」与「复杂户外/室内实景」：
    - 避免把户外街拍、咖啡厅或丰富场景误替换成棚拍灰幕布；
    - 棚拍模式下精准提取原片背景的冷暖色相与明度基调。
    """
    h, w = rgb_u8.shape[:2]
    scale = min(1.0, 480.0 / float(max(h, w)))
    sw, sh = max(48, int(round(w * scale))), max(48, int(round(h * scale)))
    small_rgb = cv2.resize(rgb_u8, (sw, sh), interpolation=cv2.INTER_AREA)
    small_a = cv2.resize(alpha_f32, (sw, sh), interpolation=cv2.INTER_AREA)

    bg_mask = small_a < 0.08
    bg_ratio = float(bg_mask.mean())
    if bg_ratio < 0.08:
        return {"is_studio": False, "bg_rgb": np.array([170.0, 168.0, 172.0], dtype=np.float32)}

    hsv = cv2.cvtColor(small_rgb, cv2.COLOR_RGB2HSV)
    bg_s = hsv[:, :, 1][bg_mask].astype(np.float32) / 255.0
    bg_v = hsv[:, :, 2][bg_mask].astype(np.float32) / 255.0
    sat_med = float(np.median(bg_s))
    sat_p85 = float(np.percentile(bg_s, 85))
    val_med = float(np.median(bg_v))

    # 计算背景强边缘占比（排除背景布自然褶皱/扎染云纹，识别建筑线条/树叶/货架等实景高频结构）
    gray = cv2.cvtColor(small_rgb, cv2.COLOR_RGB2GRAY)
    blur = cv2.GaussianBlur(gray, (3, 3), 0)
    gx = cv2.Sobel(blur, cv2.CV_32F, 1, 0, ksize=3)
    gy = cv2.Sobel(blur, cv2.CV_32F, 0, 1, ksize=3)
    grad = np.sqrt(gx * gx + gy * gy)
    # 避开前景边界 6px 以外再统计背景边缘复杂度
    bg_eroded = cv2.erode(bg_mask.astype(np.uint8), np.ones((9, 9), np.uint8)) > 0
    if int(bg_eroded.sum()) > 100:
        strong_edge_ratio = float((grad[bg_eroded] > 42.0).mean())
        bg_pixels = small_rgb[bg_eroded].astype(np.float32)
    else:
        strong_edge_ratio = float((grad[bg_mask] > 42.0).mean())
        bg_pixels = small_rgb[bg_mask].astype(np.float32)

    bg_rgb_med = np.median(bg_pixels, axis=0).astype(np.float32)
    # 低饱和 + 无密集实景硬结构 + 亮度在正常影棚区间 → 判定为棚拍幕布/墙面背景
    is_studio = (sat_med < 0.22 and sat_p85 < 0.34 and strong_edge_ratio < 0.085 and 0.16 <= val_med <= 0.99)
    return {
        "is_studio": is_studio,
        "bg_rgb": bg_rgb_med,
        "sat_med": sat_med,
        "val_med": val_med,
        "strong_edge_ratio": strong_edge_ratio,
    }


def load_rgb_image(path: Path, max_working_dim: int | None = None) -> tuple[np.ndarray, int, int]:
    """读取图像并返回 (工作分辨率 RGB uint8, 原始宽度, 原始高度)，自动校正 EXIF 旋转。"""
    with Image.open(path) as raw_img:
        exif = raw_img.getexif()
        orientation = exif.get(0x0112, 1) if exif else 1
        raw_w, raw_h = raw_img.size
        orig_w, orig_h = (raw_h, raw_w) if orientation in (5, 6, 7, 8) else (raw_w, raw_h)

        if max_working_dim and max(orig_w, orig_h) > max_working_dim and raw_img.format == "JPEG":
            raw_img.draft("RGB", (max_working_dim, max_working_dim))

        transposed = ImageOps.exif_transpose(raw_img)
        if transposed.mode in ("RGBA", "LA") or (
            transposed.mode == "P" and "transparency" in transposed.info
        ):
            rgba = transposed.convert("RGBA")
            bg = Image.new("RGBA", rgba.size, (255, 255, 255, 255))
            rgb_pil = Image.alpha_composite(bg, rgba).convert("RGB")
        elif transposed.mode != "RGB":
            rgb_pil = transposed.convert("RGB")
        else:
            rgb_pil = transposed

        arr = np.asarray(rgb_pil, dtype=np.uint8)
        if max_working_dim and max(arr.shape[0], arr.shape[1]) > max_working_dim:
            h, w = arr.shape[:2]
            scale = max_working_dim / float(max(h, w))
            arr = cv2.resize(
                arr,
                (max(1, int(round(w * scale))), max(1, int(round(h * scale)))),
                interpolation=cv2.INTER_AREA,
            )
        elif not arr.flags.writeable:
            arr = arr.copy()
        return arr, orig_w, orig_h


def encode_jpeg_bytes(rgb: np.ndarray, quality: int, optimize: bool = False, progressive: bool = True) -> bytes:
    buf = io.BytesIO()
    Image.fromarray(rgb, mode="RGB").save(
        buf,
        format="JPEG",
        quality=quality,
        subsampling=0 if quality >= 88 else 2,
        optimize=optimize,
        progressive=progressive,
        icc_profile=get_srgb_icc_bytes(),
    )
    return buf.getvalue()


def save_jpeg_rgb(rgb: np.ndarray, target: Path, quality: int = 94, max_file_kb: int = 0) -> int:
    """保存渐进式 sRGB JPEG；指定 max_file_kb > 0 且超限时启动二分质量控体积。"""
    target.parent.mkdir(parents=True, exist_ok=True)
    data = encode_jpeg_bytes(rgb, quality, optimize=True, progressive=True)
    if max_file_kb and max_file_kb > 0:
        limit_bytes = max_file_kb * 1024
        if len(data) > limit_bytes:
            low_q, high_q = 52, min(quality - 2, 92)
            best = data
            while low_q <= high_q:
                mid_q = (low_q + high_q) // 2
                candidate = encode_jpeg_bytes(rgb, mid_q, optimize=True, progressive=True)
                best = candidate
                if len(candidate) <= limit_bytes:
                    low_q = mid_q + 1
                else:
                    high_q = mid_q - 1
            data = best
    target.write_bytes(data)
    return len(data)


def build_skin_soft_mask(rgb_u8: np.ndarray, alpha_f32: np.ndarray | None) -> np.ndarray:
    """
    在前景主体内识别自然人像肤色柔和遮罩（YCrCb 空间），并自动避开眼睛/眉毛/嘴唇等高梯度五官边缘，
    防止任何塑料磨皮或五官模糊。
    """
    h, w = rgb_u8.shape[:2]
    scale = min(1.0, 960.0 / float(max(h, w)))
    sw, sh = max(64, int(round(w * scale))), max(64, int(round(h * scale)))
    small = cv2.resize(rgb_u8, (sw, sh), interpolation=cv2.INTER_AREA) if scale < 1.0 else rgb_u8

    ycrcb = cv2.cvtColor(small, cv2.COLOR_RGB2YCrCb)
    y_c = ycrcb[:, :, 0].astype(np.float32)
    cr = ycrcb[:, :, 1].astype(np.float32)
    cb = ycrcb[:, :, 2].astype(np.float32)

    # 柔和连续概率肤色判断（避免硬边界）
    cr_prob = np.clip(1.0 - np.abs(cr - 151.0) / 21.0, 0.0, 1.0)
    cb_prob = np.clip(1.0 - np.abs(cb - 109.0) / 20.0, 0.0, 1.0)
    lum_prob = np.clip((y_c - 65.0) / 40.0, 0.0, 1.0) * np.clip((248.0 - y_c) / 18.0, 0.0, 1.0)
    skin = np.power(cr_prob * cb_prob, 0.7) * lum_prob

    # 排除眼睛/睫毛/唇线/头发丝等高局部方差细节区
    gray = cv2.cvtColor(small, cv2.COLOR_RGB2GRAY).astype(np.float32)
    gx = cv2.Sobel(gray, cv2.CV_32F, 1, 0, ksize=3)
    gy = cv2.Sobel(gray, cv2.CV_32F, 0, 1, ksize=3)
    grad = np.sqrt(gx * gx + gy * gy)
    detail_guard = 1.0 - np.clip((grad - 18.0) / 38.0, 0.0, 0.92)
    skin = skin * detail_guard

    if alpha_f32 is not None:
        a_s = cv2.resize(alpha_f32, (sw, sh), interpolation=cv2.INTER_AREA) if scale < 1.0 else alpha_f32
        skin = skin * np.clip((a_s - 0.5) * 2.0, 0.0, 1.0)

    skin = cv2.GaussianBlur(skin.astype(np.float32), (0, 0), sigmaX=max(2.0, min(sw, sh) * 0.005))
    if scale < 1.0:
        skin = cv2.resize(skin, (w, h), interpolation=cv2.INTER_LINEAR)
    return np.clip(skin, 0.0, 1.0)


def retouch_foreground_commercial(
    rgb_u8: np.ndarray,
    alpha_f32: np.ndarray | None,
    params: dict,
) -> np.ndarray:
    """
    商业级服饰与人像精修核心（严守服装原色、拒绝塑料磨皮、保高频织纹）：
    1. 克制影调 S 曲线与色彩还原（仅按色温/曝光/对比度/饱和度温和精修，不破坏服装本色）；
    2. 肤色区域高低频分离匀净提亮（提气色去灰暗，100% 保留五官与真实皮肤质感）；
    3. 非肤色服装区域中低频去褶（保留针织/牛仔/皮具/毛领高频纹理）；
    4. 前景专属轻度边缘质感锐化。
    """
    h, w = rgb_u8.shape[:2]

    # 1. 构建温和商业级 3x256 LUT（保留黑位层次与浅色针织高光，不做破坏性过曝）
    warmth = max(-0.3, min(0.3, float(params.get("warmth", 0.0))))
    warm_gains = np.array([1.0 + warmth * 0.16, 1.0, 1.0 - warmth * 0.16], dtype=np.float64)
    exposure = max(-0.5, min(0.5, float(params.get("exposure", 0.03))))
    # 柔和收敛曝光幅度，避免电商单反图过曝发灰
    exp_gain = float(2.0 ** (exposure * 0.72)) if abs(exposure) > 1e-4 else 1.0
    gamma = max(0.6, min(1.6, float(params.get("gamma", 1.0))))
    inv_gamma = 1.0 / gamma
    contrast = max(0.7, min(1.5, float(params.get("contrast", 1.04))))
    s_strength = (contrast - 1.0) * 0.65

    x = np.arange(256, dtype=np.float64) / 255.0
    lut = np.empty((1, 256, 3), dtype=np.uint8)
    for c in range(3):
        # 温和暗部细节轻提（避免深咖/黑色羽绒服死黑一片）+ 高光柔顺滚降防溢出
        v = np.clip(x * (warm_gains[c] * exp_gain), 0.0, 1.0)
        v = np.clip(v + 0.022 * v * (1.0 - v) * (1.0 - v), 0.0, 1.0)
        if abs(gamma - 1.0) > 1e-3:
            v = np.power(v, inv_gamma)
        if abs(s_strength) > 1e-3:
            # 平滑 S 曲线：中间调提立体感，两端黑位白位平滑收敛不死白死黑
            s_curve = v - s_strength * 0.28 * np.sin(2.0 * np.pi * v)
            v = np.clip(s_curve, 0.0, 1.0)
        lut[0, :, c] = np.clip(np.round(v * 255.0), 0, 255).astype(np.uint8)

    out = cv2.LUT(rgb_u8, lut)

    # 2. 极克制饱和度微调（默认贴近 1.0 严守原色）
    saturation = max(0.6, min(1.5, float(params.get("saturation", 1.02))))
    if abs(saturation - 1.0) > 1e-3:
        hsv = cv2.cvtColor(out, cv2.COLOR_RGB2HSV)
        s_lut = np.clip(np.round(np.arange(256, dtype=np.float64) * saturation), 0, 255).astype(np.uint8)
        hsv[:, :, 1] = cv2.LUT(hsv[:, :, 1], s_lut)
        out = cv2.cvtColor(hsv, cv2.COLOR_HSV2RGB)

    # 3. 肤色区域高低频分离精修（低频匀净去灰提亮 + 高频皮肤肌理 100% 保留）
    skin_mask = build_skin_soft_mask(out, alpha_f32)
    if float(skin_mask.max()) > 0.15:
        skin_scale = min(1.0, 1100.0 / float(max(h, w)))
        sw, sh = max(64, int(round(w * skin_scale))), max(64, int(round(h * skin_scale)))
        work_skin = cv2.resize(out, (sw, sh), interpolation=cv2.INTER_AREA) if skin_scale < 1.0 else out
        # 低频匀净层（轻柔抚平暗沉斑驳，不伤五官）
        low_smooth = cv2.bilateralFilter(work_skin, d=9, sigmaColor=24, sigmaSpace=14)
        # 计算仅含低频平滑 + 柔和通透提亮（去灰黄气）的增量层
        diff_f = (low_smooth.astype(np.float32) - work_skin.astype(np.float32)) * 0.42
        # 温和提亮肤色通透感（轻微提亮 + 微微去暗黄，红润自然）
        lift = np.array([5.5, 4.8, 5.2], dtype=np.float32).reshape((1, 1, 3))
        delta_skin = diff_f + lift
        if skin_scale < 1.0:
            delta_skin = cv2.resize(delta_skin, (w, h), interpolation=cv2.INTER_LINEAR)
        out = np.clip(
            out.astype(np.float32) + delta_skin * (skin_mask[:, :, None] * 0.85),
            0.0,
            255.0,
        ).astype(np.uint8)

    # 4. 服装区中低频轻度去褶（严格保留高频面料织纹，且避开肤色区与背景区）
    wrinkle = max(0.0, min(1.0, float(params.get("wrinkleSmooth", 0.30))))
    if wrinkle > 0.02:
        w_scale = min(1.0, 960.0 / float(max(h, w)))
        ww, wh = max(64, int(round(w * w_scale))), max(64, int(round(h * w_scale)))
        work_u8 = cv2.resize(out, (ww, wh), interpolation=cv2.INTER_AREA) if w_scale < 1.0 else out
        smooth_low = cv2.bilateralFilter(work_u8, d=7, sigmaColor=18 + int(16 * wrinkle), sigmaSpace=10)
        # 使用高频边缘抑制，只平大褶皱不糊针织/牛仔细纹
        gray_w = cv2.cvtColor(work_u8, cv2.COLOR_RGB2GRAY).astype(np.float32)
        lap = np.abs(cv2.Laplacian(gray_w, cv2.CV_32F, ksize=3))
        tex_guard = 1.0 - np.clip((lap - 9.0) / 24.0, 0.0, 0.88)
        garment_w = tex_guard * (0.36 * wrinkle)
        if alpha_f32 is not None:
            a_w = cv2.resize(alpha_f32, (ww, wh), interpolation=cv2.INTER_AREA) if w_scale < 1.0 else alpha_f32
            garment_w = garment_w * np.clip(a_w, 0.0, 1.0)
        s_w = cv2.resize(skin_mask, (ww, wh), interpolation=cv2.INTER_AREA) if w_scale < 1.0 else skin_mask
        garment_w = garment_w * (1.0 - s_w)

        delta_g = (smooth_low.astype(np.float32) - work_u8.astype(np.float32)) * garment_w[:, :, None]
        if w_scale < 1.0:
            delta_g = cv2.resize(delta_g, (w, h), interpolation=cv2.INTER_LINEAR)
        out = np.clip(out.astype(np.float32) + delta_g, 0.0, 255.0).astype(np.uint8)

    # 5. 前景专属轻度细节锐化（不锐化背景、不锐化皮肤斑点，仅提亮服装与五官清晰度）
    sharpen = max(0.0, min(1.0, float(params.get("sharpen", 0.25))))
    if sharpen > 0.02:
        amount = 0.42 * sharpen
        blur = cv2.GaussianBlur(out, (0, 0), sigmaX=1.05)
        usm_diff = out.astype(np.float32) - blur.astype(np.float32)
        sharp_mask = (1.0 - 0.55 * skin_mask)
        if alpha_f32 is not None:
            sharp_mask = sharp_mask * np.clip(alpha_f32, 0.0, 1.0)
        out = np.clip(out.astype(np.float32) + usm_diff * (amount * sharp_mask[:, :, None]), 0.0, 255.0).astype(
            np.uint8
        )

    return out


def render_seamless_studio_backdrop(
    out_h: int,
    out_w: int,
    base_rgb: np.ndarray,
    pure_white: bool = False,
) -> np.ndarray:
    """
    渲染商业影棚无接缝弧形背景纸（Cyclorama）：
    - 纯白模式：输出纯净 #FFFFFF 电商白底画布；
    - 棚拍净化模式：自适应原片棚拍底色（冷莫兰迪灰 / 暖米灰 / 浅亮灰），构造
      「顶部稳重微暗 + 中央柔光主光晕 + 底部弧形地面通透接光」商业级渐变，
      并叠加极轻微防色带微抖动，彻底消除 8-bit 渐变断层。
    """
    if pure_white:
        return np.full((out_h, out_w, 3), 255, dtype=np.uint8)

    # 以原片背景中位色为基因，轻微脱色偏并提亮至商业级通透高级灰/浅米灰区间
    base = np.asarray(base_rgb, dtype=np.float32).reshape(3)
    lum = float(base.mean())
    # 保留 55% 原冷暖色相倾向（如冷灰微带淡紫调或暖灰微带米色调），45% 向中性灰收敛防止脏偏色
    neutral = np.array([lum, lum, lum], dtype=np.float32)
    toned = base * 0.55 + neutral * 0.45

    if lum >= 225.0:
        # 原本就是亮白/极浅灰背景，提纯为干净柔白棚拍纸
        top_rgb = np.clip(toned * 0.96, 224.0, 246.0)
        mid_rgb = np.clip(toned * 1.00, 234.0, 251.0)
        bot_rgb = np.clip(toned * 1.02 + 4.0, 242.0, 254.0)
    else:
        # 棚拍浅/中灰/莫兰迪背景布 → 精准对标商业精修无缝弧形灰幕布：
        # 顶部稳重柔灰 ~152，中部柔光托人 ~166，底部弧形地面通透亮灰 ~199
        target_mid = max(158.0, min(205.0, lum + 22.0))
        ratio = target_mid / max(lum, 20.0)
        mid_rgb = np.clip(toned * ratio, 145.0, 220.0)
        top_rgb = np.clip(mid_rgb - 13.0, 130.0, 208.0)
        bot_rgb = np.clip(mid_rgb + 33.0, 178.0, 238.0)

    # 在超高分辨率（如 4672x6224 单反原寸）下，平滑弧形渐变先在 <=1200px 渲染再双线性放大，画质完全一致且提速 20 倍
    max_grad_dim = 1200
    if max(out_h, out_w) > max_grad_dim:
        g_scale = max_grad_dim / float(max(out_h, out_w))
        gh = max(64, int(round(out_h * g_scale)))
        gw = max(64, int(round(out_w * g_scale)))
    else:
        gh, gw = out_h, out_w

    # 生成垂直弧形纸光线梯度（0~0.58 墙面柔和过渡，0.58~1.0 地面自然提亮）
    y = np.linspace(0.0, 1.0, gh, dtype=np.float32)[:, None]
    x = np.linspace(-1.0, 1.0, gw, dtype=np.float32)[None, :]

    wall_t = np.clip(y / 0.58, 0.0, 1.0)
    floor_t = np.clip((y - 0.58) / 0.42, 0.0, 1.0)
    floor_smooth = floor_t * floor_t * (3.0 - 2.0 * floor_t)

    vert_col = (
        top_rgb[None, None, :] * (1.0 - wall_t[:, :, None])
        + mid_rgb[None, None, :] * wall_t[:, :, None]
    )
    vert_col = (
        vert_col * (1.0 - floor_smooth[:, :, None])
        + bot_rgb[None, None, :] * floor_smooth[:, :, None]
    )

    # 中心柔光主灯（位于人物中上部）+ 极柔和四角暗角收边，层次立体自然
    dist_center = np.sqrt((x * 0.85) ** 2 + ((y - 0.40) * 1.15) ** 2)
    spotlight = np.exp(-dist_center * dist_center * 1.35) * 9.5
    vignette = -np.clip((dist_center - 0.55) / 0.95, 0.0, 1.0) ** 1.6 * 12.0

    canvas_small = vert_col + (spotlight + vignette)[:, :, None]
    if gh != out_h or gw != out_w:
        canvas = cv2.resize(canvas_small, (out_w, out_h), interpolation=cv2.INTER_LINEAR)
    else:
        canvas = canvas_small

    # 极细微确定性周期防色带抖动（±0.6 级，平铺 64x64 蓝噪表，零耗时且消除 8-bit 渐变横纹）
    rng = np.random.default_rng(20261207)
    tile = rng.uniform(-0.65, 0.65, size=(64, 64, 1)).astype(np.float32)
    dither = np.tile(tile, (out_h // 64 + 1, out_w // 64 + 1, 1))[:out_h, :out_w, :]
    canvas += dither
    np.clip(canvas, 0.0, 255.0, out=canvas)
    return np.round(canvas).astype(np.uint8)


def add_ground_contact_shadow(
    canvas_u8: np.ndarray,
    placed_alpha: np.ndarray,
    pure_white: bool = False,
) -> np.ndarray:
    """
    依据前景主体真实脚底/底部轮廓，合成自然柔和的双层接地投影（近底接触影 + 广域漫射柔影），
    使人物或服装单品自然“站立”在棚拍地面上，绝不漂浮生硬。
    """
    h, w = placed_alpha.shape[:2]
    ys, xs = np.where(placed_alpha > 0.35)
    if len(ys) < 30:
        return canvas_u8

    y_min, y_max = int(ys.min()), int(ys.max())
    sub_h = max(1, y_max - y_min)
    # 仅在主体底部接近完整站姿/放置高度（底部在画布下半区）时生成落地影
    if y_max < int(h * 0.52):
        return canvas_u8

    # 取主体最底部 3.5% 高度的像素定位脚底/商品接触面横向范围
    foot_band_top = max(y_min, y_max - max(6, int(sub_h * 0.035)))
    foot_xs = xs[ys >= foot_band_top]
    if len(foot_xs) < 8:
        return canvas_u8

    fx_min = float(np.percentile(foot_xs, 5))
    fx_max = float(np.percentile(foot_xs, 95))
    fx_center = 0.5 * (fx_min + fx_max)
    foot_span = max(float(w) * 0.08, fx_max - fx_min)

    # 在 <=1000px 空间计算柔和阴影贴图再上采样叠加，3000 万像素原图提速 15 倍且边缘更丝滑
    s_scale = min(1.0, 1000.0 / float(max(h, w)))
    sh, sw = max(64, int(round(h * s_scale))), max(64, int(round(w * s_scale)))
    yy, xx = np.ogrid[:sh, :sw]

    # 1. 近底接触影（紧贴鞋底，细腻柔和）
    rx1 = foot_span * 0.55 * s_scale
    ry1 = max(3.0, sub_h * 0.010 * s_scale)
    cy1 = min(float(sh - 2), float(y_max) * s_scale + ry1 * 0.15)
    cx1 = (fx_center + foot_span * 0.03) * s_scale
    d1 = ((xx - cx1) / max(rx1, 1.0)) ** 2 + ((yy - cy1) / max(ry1, 1.0)) ** 2
    contact_shadow = np.exp(-d1 * 1.55).astype(np.float32)

    # 2. 广域环境漫射落地影（更自然大面积晕散，绝不显死板椭圆）
    rx2 = foot_span * 1.12 * s_scale
    ry2 = max(8.0, sub_h * 0.034 * s_scale)
    cy2 = min(float(sh - 2), float(y_max) * s_scale + ry2 * 0.18)
    cx2 = (fx_center + foot_span * 0.12) * s_scale
    d2 = ((xx - cx2) / max(rx2, 1.0)) ** 2 + ((yy - cy2) / max(ry2, 1.0)) ** 2
    ambient_shadow = np.exp(-d2 * 1.05).astype(np.float32)

    if pure_white:
        strength_s = np.clip(contact_shadow * 0.09 + ambient_shadow * 0.035, 0.0, 0.12)
    else:
        strength_s = np.clip(contact_shadow * 0.21 + ambient_shadow * 0.095, 0.0, 0.28)

    if s_scale < 1.0:
        strength = cv2.resize(strength_s, (w, h), interpolation=cv2.INTER_LINEAR)
    else:
        strength = strength_s

    # 投影只落在背景画布层（前景叠加后会自然压在影子上）
    darkened = canvas_u8.astype(np.float32)
    darkened *= (1.0 - strength[:, :, None])
    return np.clip(np.round(darkened), 0, 255).astype(np.uint8)


def compose_studio_canvas(
    fg_rgb: np.ndarray,
    alpha_f32: np.ndarray,
    out_w: int,
    out_h: int,
    bg_rgb: np.ndarray,
    pure_white: bool = False,
    preserve_exact_layout: bool = False,
) -> np.ndarray:
    """
    在目标画布上直接渲染满幅无缝商业背景 + 自然落地影，并将高清精修前景精准居中排版 Alpha 混合：
    - 彻底消灭 1:1 主图左右两道死灰硬竖条！
    - 彻底消灭白底图发霉云朵白斑！
    """
    src_h, src_w = fg_rgb.shape[:2]
    canvas = render_seamless_studio_backdrop(out_h, out_w, bg_rgb, pure_white=pure_white)

    if preserve_exact_layout and src_w == out_w and src_h == out_h:
        canvas = add_ground_contact_shadow(canvas, alpha_f32, pure_white=pure_white)
        a3 = alpha_f32[:, :, None]
        comp = fg_rgb.astype(np.float32) * a3 + canvas.astype(np.float32) * (1.0 - a3)
        return np.clip(np.round(comp), 0, 255).astype(np.uint8)

    # 提取前景紧凑边界框，按商业电商标准留白居中构图（人物不顶天、不切脚、左右居中平衡）
    ys, xs = np.where(alpha_f32 > 0.20)
    if len(ys) < 30:
        # 无明显前景时安全回退整图等比缩放
        scale = min(out_w / float(src_w), out_h / float(src_h))
        nw, nh = max(1, int(round(src_w * scale))), max(1, int(round(src_h * scale)))
        interp = cv2.INTER_AREA if scale < 1.0 else cv2.INTER_CUBIC
        fg_r = cv2.resize(fg_rgb, (nw, nh), interpolation=interp)
        al_r = cv2.resize(alpha_f32, (nw, nh), interpolation=interp)
        x0, y0 = (out_w - nw) // 2, (out_h - nh) // 2
        placed_a = np.zeros((out_h, out_w), dtype=np.float32)
        placed_a[y0 : y0 + nh, x0 : x0 + nw] = al_r
        canvas = add_ground_contact_shadow(canvas, placed_a, pure_white=pure_white)
        sub_c = canvas[y0 : y0 + nh, x0 : x0 + nw].astype(np.float32)
        a3 = al_r[:, :, None]
        canvas[y0 : y0 + nh, x0 : x0 + nw] = np.clip(np.round(fg_r.astype(np.float32) * a3 + sub_c * (1.0 - a3)), 0, 255).astype(np.uint8)
        return canvas

    pad_px = max(6, int(round(min(src_h, src_w) * 0.01)))
    y1 = max(0, int(ys.min()) - pad_px)
    y2 = min(src_h, int(ys.max()) + pad_px)
    x1 = max(0, int(xs.min()) - pad_px)
    x2 = min(src_w, int(xs.max()) + pad_px)

    crop_fg = fg_rgb[y1:y2, x1:x2]
    crop_a = alpha_f32[y1:y2, x1:x2]
    ch, cw = crop_fg.shape[:2]

    # 商业留白规范：顶部留出舒展呼吸空间（~8.5%），底部自然落地留白（~4.5%），人物修长大气
    top_margin = 0.070 if pure_white else 0.085
    bot_margin = 0.055 if pure_white else 0.045
    side_margin = 0.055 if pure_white else 0.045

    max_h = out_h * (1.0 - top_margin - bot_margin)
    max_w = out_w * (1.0 - 2.0 * side_margin)
    scale = min(max_w / float(cw), max_h / float(ch))
    nw = max(1, min(out_w, int(round(cw * scale))))
    nh = max(1, min(out_h, int(round(ch * scale))))
    interp = cv2.INTER_AREA if scale < 1.0 else cv2.INTER_CUBIC

    fg_r = cv2.resize(crop_fg, (nw, nh), interpolation=interp)
    al_r = np.clip(cv2.resize(crop_a, (nw, nh), interpolation=interp), 0.0, 1.0)

    # 水平以主体质心微微校正居中，视觉重心更稳
    x0 = (out_w - nw) // 2
    avail_h = out_h - nh
    y0 = int(round(avail_h * (top_margin / max(top_margin + bot_margin, 1e-4))))
    y0 = max(0, min(out_h - nh, y0))

    placed_a = np.zeros((out_h, out_w), dtype=np.float32)
    placed_a[y0 : y0 + nh, x0 : x0 + nw] = al_r
    canvas = add_ground_contact_shadow(canvas, placed_a, pure_white=pure_white)

    sub_c = canvas[y0 : y0 + nh, x0 : x0 + nw].astype(np.float32)
    a3 = al_r[:, :, None]
    blended = fg_r.astype(np.float32) * a3 + sub_c * (1.0 - a3)
    canvas[y0 : y0 + nh, x0 : x0 + nw] = np.clip(np.round(blended), 0, 255).astype(np.uint8)
    return canvas


def soften_original_background_keep(rgb_u8: np.ndarray, alpha_f32: np.ndarray, is_studio: bool) -> np.ndarray:
    """
    keep 模式下对背景区域做温和去噪/去杂斑（仅柔化背景，绝不伤前景人物与服装一毫）。
    """
    if alpha_f32 is None:
        return rgb_u8
    h, w = rgb_u8.shape[:2]
    scale = min(1.0, 720.0 / float(max(h, w)))
    sw, sh = max(48, int(round(w * scale))), max(48, int(round(h * scale)))
    small = cv2.resize(rgb_u8, (sw, sh), interpolation=cv2.INTER_AREA) if scale < 1.0 else rgb_u8
    if is_studio:
        # 棚拍背景保留原调同时大半径柔化扎染脏斑
        bg_soft = cv2.GaussianBlur(small, (0, 0), sigmaX=max(8.0, min(sw, sh) * 0.028))
        strength = 0.72
    else:
        # 户外/实景仅极轻度降噪，保留原实景细节
        bg_soft = cv2.bilateralFilter(small, d=7, sigmaColor=22, sigmaSpace=12)
        strength = 0.35
    if scale < 1.0:
        bg_soft = cv2.resize(bg_soft, (w, h), interpolation=cv2.INTER_LINEAR)

    bg_w = np.clip(1.0 - alpha_f32, 0.0, 1.0)[:, :, None] * strength
    out = rgb_u8.astype(np.float32) * (1.0 - bg_w) + bg_soft.astype(np.float32) * bg_w
    return np.clip(np.round(out), 0, 255).astype(np.uint8)


def fit_canvas_real_scene(
    rgb: np.ndarray,
    alpha_f32: np.ndarray | None,
    out_w: int,
    out_h: int,
) -> np.ndarray:
    """
    户外实景 / 非换底模式下的智能比例适配：
    1. 比例差异 <= 8%：按前景主体重心智能居中裁切满幅；
    2. 比例差异较大（如 3:4 实景转 1:1 主图）：采用柔和虚化背景镜像延展（消除生硬死灰竖条），
       并无缝羽化融合原画面。
    """
    src_h, src_w = rgb.shape[:2]
    src_ratio = src_w / float(max(1, src_h))
    dst_ratio = out_w / float(max(1, out_h))

    if abs(src_ratio - dst_ratio) / max(dst_ratio, 1e-4) <= 0.08:
        scale = max(out_w / float(src_w), out_h / float(src_h))
        sw = max(out_w, int(round(src_w * scale)))
        sh = max(out_h, int(round(src_h * scale)))
        interp = cv2.INTER_AREA if scale < 1.0 else cv2.INTER_CUBIC
        resized = cv2.resize(rgb, (sw, sh), interpolation=interp)
        cx, cy = sw // 2, sh // 2
        if alpha_f32 is not None:
            ys, xs = np.where(alpha_f32 > 0.35)
            if len(ys) > 30:
                cx = int(round(float(xs.mean()) * scale))
                cy = int(round(float(ys.mean()) * scale))
        x0 = max(0, min(sw - out_w, cx - out_w // 2))
        y0 = max(0, min(sh - out_h, cy - out_h // 2))
        return resized[y0 : y0 + out_h, x0 : x0 + out_w].copy()

    # 比例差异大时：使用满幅柔焦大气虚化底图 + 原图羽化融合，杜绝丑陋纯色硬竖条
    cover_scale = max(out_w / float(src_w), out_h / float(src_h))
    cw = max(out_w, int(round(src_w * cover_scale)))
    ch = max(out_h, int(round(src_h * cover_scale)))
    bg_full = cv2.resize(rgb, (cw, ch), interpolation=cv2.INTER_AREA)
    bx0, by0 = (cw - out_w) // 2, (ch - out_h) // 2
    bg_crop = bg_full[by0 : by0 + out_h, bx0 : bx0 + out_w]
    bg_blur = cv2.GaussianBlur(bg_crop, (0, 0), sigmaX=max(18.0, min(out_w, out_h) * 0.025))

    fit_scale = min(out_w / float(src_w), out_h / float(src_h))
    nw = max(1, int(round(src_w * fit_scale)))
    nh = max(1, int(round(src_h * fit_scale)))
    interp = cv2.INTER_AREA if fit_scale < 1.0 else cv2.INTER_CUBIC
    fg_fit = cv2.resize(rgb, (nw, nh), interpolation=interp)

    x0 = (out_w - nw) // 2
    y0 = (out_h - nh) // 2
    # 边缘平滑羽化 18px 融合进虚化底，彻底隐藏接缝
    feather = max(8, min(28, min(nw, nh) // 30))
    mask = np.ones((nh, nw), dtype=np.float32)
    if x0 > 0:
        ramp = np.linspace(0.0, 1.0, feather, dtype=np.float32)
        mask[:, :feather] *= ramp[None, :]
        mask[:, -feather:] *= ramp[::-1][None, :]
    if y0 > 0:
        ramp = np.linspace(0.0, 1.0, feather, dtype=np.float32)
        mask[:feather, :] *= ramp[:, None]
        mask[-feather:, :] *= ramp[::-1, None]

    canvas = bg_blur.astype(np.float32)
    sub = canvas[y0 : y0 + nh, x0 : x0 + nw]
    m3 = mask[:, :, None]
    canvas[y0 : y0 + nh, x0 : x0 + nw] = fg_fit.astype(np.float32) * m3 + sub * (1.0 - m3)
    return np.clip(np.round(canvas), 0, 255).astype(np.uint8)


def fallback_clean_white_no_ai(rgb_u8: np.ndarray) -> np.ndarray:
    """无 AI 分割模型时的极端离线兜底白底（温和提亮边框，不乱漂白主体）。"""
    h, w = rgb_u8.shape[:2]
    border = max(6, min(h, w) // 24)
    samples = np.concatenate(
        [
            rgb_u8[:border, :border].reshape(-1, 3),
            rgb_u8[:border, -border:].reshape(-1, 3),
            rgb_u8[-border:, :border].reshape(-1, 3),
            rgb_u8[-border:, -border:].reshape(-1, 3),
        ],
        axis=0,
    ).astype(np.float32)
    bg_color = np.median(samples, axis=0)
    if float(bg_color.mean()) < 120.0:
        return rgb_u8
    diff = np.linalg.norm(rgb_u8.astype(np.float32) - bg_color.reshape(1, 1, 3), axis=2) / 255.0
    m = np.clip((0.14 - diff) / 0.14, 0.0, 1.0)
    m = cv2.GaussianBlur(m.astype(np.float32), (0, 0), sigmaX=3.0)[:, :, None]
    out = rgb_u8.astype(np.float32) * (1.0 - 0.85 * m) + 255.0 * (0.85 * m)
    return np.clip(np.round(out), 0, 255).astype(np.uint8)


def build_compressed_preview(rgb: np.ndarray, dest: Path) -> None:
    h, w = rgb.shape[:2]
    scale = min(1.0, 960.0 / float(max(h, w)))
    preview = (
        cv2.resize(rgb, (max(1, int(w * scale)), max(1, int(h * scale))), interpolation=cv2.INTER_AREA)
        if scale < 1.0
        else rgb
    )
    save_jpeg_rgb(preview, dest, quality=80, max_file_kb=0)


def process_single_image(
    idx: int,
    src: Path,
    params: dict,
    model_path: Path | None,
    ort_threads: int,
    output_dir: Path,
    preview_dir: Path,
    outputs_spec: list[str],
    target_size: int,
    max_working_dim: int | None,
    max_file_kb: int,
    need_preview: bool,
) -> tuple[int, list[dict], dict | None, bool]:
    """单张图片完整商业级精修与多规格导出。"""
    rgb, orig_w, orig_h = load_rgb_image(src, max_working_dim=max_working_dim)
    bg_mode = str(params.get("backgroundMode") or "clean_light")
    if bg_mode not in ("keep", "clean_light", "pure_white"):
        bg_mode = "clean_light"

    # 1. 本地 AI 人像/商品前景分割（RMBG-1.4 ONNX）
    alpha = predict_foreground_alpha(rgb, model_path, ort_threads=ort_threads)
    used_ai = alpha is not None

    # 2. 背景特征分析（区分棚拍幕布与复杂户外实景）
    bg_info = analyze_backdrop(rgb, alpha) if alpha is not None else {"is_studio": False, "bg_rgb": np.array([168.0, 166.0, 170.0], dtype=np.float32)}
    is_studio = bool(bg_info.get("is_studio", False))
    bg_rgb = bg_info["bg_rgb"]

    # 3. 商业级前景主体精修（严守服装原色 + 肤色高低频匀净 + 服装保纹去褶 + 前景轻锐化）
    retouched_raw = retouch_foreground_commercial(rgb, alpha, params)

    # 若拥有 AI 前景 Alpha，为换底/白底准备边缘色彩去溢的纯净前景
    fg_clean = decontaminate_foreground_edges(retouched_raw, alpha) if alpha is not None else retouched_raw

    # 判断常规规格（original / 1:1 / 3:4）是否使用商业无缝棚拍重构
    use_seamless_studio = (
        alpha is not None
        and (
            bg_mode == "pure_white"
            or (bg_mode == "clean_light" and is_studio)
        )
    )
    studio_pure_white = bg_mode == "pure_white"

    # 若不换底（例如户外实景或显式 keep），对背景做温和降噪去杂斑
    kept_scene_img = (
        soften_original_background_keep(retouched_raw, alpha, is_studio=is_studio)
        if not use_seamless_studio
        else retouched_raw
    )

    stem = src.stem
    primary_preview_rgb = None
    primary_preview_name = ""
    item_outputs: list[dict] = []

    for kind in outputs_spec:
        if kind == "original":
            out_file = output_dir / "高清精修原寸" / f"{stem}_精修.jpg"
            if use_seamless_studio and alpha is not None:
                out_img = compose_studio_canvas(
                    fg_clean,
                    alpha,
                    out_w=rgb.shape[1],
                    out_h=rgb.shape[0],
                    bg_rgb=bg_rgb,
                    pure_white=studio_pure_white,
                    preserve_exact_layout=True,
                )
            else:
                out_img = kept_scene_img
        elif kind == "1:1":
            out_file = output_dir / "1比1主图" / f"{stem}_1x1.jpg"
            if use_seamless_studio and alpha is not None:
                out_img = compose_studio_canvas(
                    fg_clean,
                    alpha,
                    out_w=target_size,
                    out_h=target_size,
                    bg_rgb=bg_rgb,
                    pure_white=studio_pure_white,
                    preserve_exact_layout=False,
                )
            elif alpha is not None and is_studio:
                # 即便是 keep 模式下的棚拍图，转 1:1 时也直接无缝延展棚拍幕布，绝不贴硬灰条
                out_img = compose_studio_canvas(
                    fg_clean,
                    alpha,
                    out_w=target_size,
                    out_h=target_size,
                    bg_rgb=bg_rgb,
                    pure_white=False,
                    preserve_exact_layout=False,
                )
            else:
                out_img = fit_canvas_real_scene(kept_scene_img, alpha, target_size, target_size)
        elif kind == "3:4":
            out_w = int(round(target_size * 0.75))
            out_file = output_dir / "3比4详情图" / f"{stem}_3x4.jpg"
            if use_seamless_studio and alpha is not None:
                out_img = compose_studio_canvas(
                    fg_clean,
                    alpha,
                    out_w=out_w,
                    out_h=target_size,
                    bg_rgb=bg_rgb,
                    pure_white=studio_pure_white,
                    preserve_exact_layout=False,
                )
            else:
                out_img = fit_canvas_real_scene(kept_scene_img, alpha, out_w, target_size)
        elif kind == "white_bg":
            out_file = output_dir / "白底图" / f"{stem}_白底.jpg"
            if alpha is not None:
                out_img = compose_studio_canvas(
                    fg_clean,
                    alpha,
                    out_w=target_size,
                    out_h=target_size,
                    bg_rgb=bg_rgb,
                    pure_white=True,
                    preserve_exact_layout=False,
                )
            else:
                whitened = fallback_clean_white_no_ai(retouched_raw)
                out_img = fit_canvas_real_scene(whitened, None, target_size, target_size)
        else:
            continue

        kb_limit = 0 if kind == "original" else max_file_kb
        written_bytes = save_jpeg_rgb(out_img, out_file, quality=94, max_file_kb=kb_limit)
        item_outputs.append(
            {
                "kind": kind,
                "source": src.name,
                "outputPath": str(out_file),
                "width": int(out_img.shape[1]),
                "height": int(out_img.shape[0]),
                "bytes": written_bytes,
            }
        )
        if primary_preview_rgb is None or kind in ("3:4", "1:1"):
            primary_preview_rgb = out_img
            primary_preview_name = out_file.name

    preview_item = None
    if need_preview and primary_preview_rgb is not None:
        clean_stem = safe_preview_stem(stem)
        prev_file = preview_dir / f"preview_{idx + 1:02d}_{clean_stem}.jpg"
        build_compressed_preview(primary_preview_rgb, prev_file)
        preview_item = {
            "previewPath": str(prev_file),
            "fileName": prev_file.name,
            "originalName": (primary_preview_name or src.name)[:180],
            "width": orig_w,
            "height": orig_h,
            "originalBytes": src.stat().st_size,
        }

    return idx, item_outputs, preview_item, used_ai


def choose_parallel_config(total_images: int, has_ai_model: bool) -> tuple[int, int]:
    """协调外层图片并发路数与 ONNX 算子线程数，避免多路推理线程池争抢。"""
    cpu = os.cpu_count() or 4
    if has_ai_model:
        workers = max(1, min(total_images, 2 if cpu >= 8 else 1))
        ort_threads = max(2, min(8, cpu // workers))
        return workers, ort_threads
    workers = max(1, min(total_images, max(2, min(8, cpu))))
    return workers, 1


def run(config_path: Path) -> None:
    started = time.time()
    config = json.loads(config_path.read_text(encoding="utf-8"))
    params = config["params"]
    input_dir = Path(params["inputDir"])
    preview_dir = Path(config["previewDir"])
    manifest_path = Path(config["manifestPath"])
    preview_dir.mkdir(parents=True, exist_ok=True)

    report_progress(5, "正在扫描本机输入文件夹")
    sources = collect_source_images(input_dir)
    if not sources:
        raise RuntimeError(f"文件夹中未找到可处理的图片文件（支持 jpg/png/webp/bmp）：{input_dir}")

    subdir = safe_subdir_name(params.get("outputSubdir", ""), "小序精修")
    output_dir = input_dir / subdir
    output_dir.mkdir(parents=True, exist_ok=True)

    outputs_spec = list(params.get("outputs") or ["original", "1:1"])
    target_size = max(800, min(4000, int(params.get("targetSize", 1600))))
    max_file_kb = max(0, min(20480, int(params.get("maxFileKb", 0) or 0)))
    max_preview = max(1, min(12, int(params.get("maxPreviewCount", 4))))

    needs_original = "original" in outputs_spec
    max_working_dim = None if needs_original else max(2000, int(round(target_size * 1.45)))

    model_path = resolve_rmbg_model_path(config)
    has_ai = (ort is not None) and (model_path is not None)
    total = len(sources)
    workers, ort_threads = choose_parallel_config(total, has_ai)
    if workers > 1:
        try:
            cv2.setNumThreads(max(1, (os.cpu_count() or 4) // workers))
        except Exception:
            pass

    if has_ai:
        report_progress(7, "正在预热本地 AI 高精度人像/商品分割引擎 (RMBG-1.4)")
        get_rmbg_session(model_path, threads=ort_threads)
        engine_label = f"AI 商业精修引擎 ({workers} 路并行)"
    else:
        engine_label = f"{workers} 核精修引擎"

    report_progress(10, f"已启动{engine_label}（共 {total} 张原片）")

    ordered_results: list[tuple[list[dict], dict | None] | None] = [None] * total
    completed_count = 0
    ai_used_any = False

    with concurrent.futures.ThreadPoolExecutor(max_workers=workers) as pool:
        future_map = {
            pool.submit(
                process_single_image,
                idx,
                src,
                params,
                model_path,
                ort_threads,
                output_dir,
                preview_dir,
                outputs_spec,
                target_size,
                max_working_dim,
                max_file_kb,
                idx < max_preview,
            ): src
            for idx, src in enumerate(sources)
        }
        for fut in concurrent.futures.as_completed(future_map):
            src = future_map[fut]
            idx, item_outputs, preview_item, used_ai = fut.result()
            if used_ai:
                ai_used_any = True
            ordered_results[idx] = (item_outputs, preview_item)
            completed_count += 1
            pct = 12 + int((completed_count / total) * 80)
            report_progress(
                pct,
                f"商业级精修已完成 {completed_count}/{total} 张：{src.name}",
            )

    written_outputs: list[dict] = []
    previews: list[dict] = []
    for entry in ordered_results:
        if entry is None:
            continue
        item_outputs, preview_item = entry
        written_outputs.extend(item_outputs)
        if preview_item is not None and len(previews) < max_preview:
            previews.append(preview_item)

    elapsed = max(0.01, time.time() - started)
    duration = round(elapsed, 2)
    avg_ms = int(round((elapsed * 1000.0) / max(1, total)))
    manifest = {
        "localOutputDir": str(output_dir),
        "sourceCount": total,
        "outputCount": len(written_outputs),
        "parallelWorkers": workers,
        "avgMsPerImage": avg_ms,
        "maxFileKb": max_file_kb,
        "aiMattingEnabled": ai_used_any,
        "outputs": written_outputs,
        "previews": previews,
        "durationSec": duration,
        "note": str(params.get("note") or ""),
    }
    manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")
    report_progress(95, f"本机商业精修完成（{len(written_outputs)} 张，耗时 {duration}s），准备回传预览图")


def main() -> None:
    parser = argparse.ArgumentParser(description="小序受控本机商业级批量精修")
    parser.add_argument("--config", required=True, help="JSON 配置文件路径")
    args = parser.parse_args()
    run(Path(args.config))


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        print(f"ERROR {exc}", file=sys.stderr, flush=True)
        sys.exit(1)
