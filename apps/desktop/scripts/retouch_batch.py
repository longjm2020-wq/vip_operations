#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
小序桌面助手商业级本机批量精修脚本（v3.0 - 精细边缘 + 真实落地影保真 + 参考图拆解修图）：
1. 本地 ONNX RMBG-1.4 高精度分割 + 分区边缘精修（顶部发丝柔细吸附，下部服装/裤脚/鞋底高精实边防溶蚀）；
2. 原片真实脚底接触影物理保留（Ground Contact Shadow Recovery）：不再糊成毛边或贴假椭圆，鞋底轮廓锐利、物理紧贴地面；
3. 参考拆解修图（Reference-Guided Retouching）：
   - 自动发现或指定参考标杆图（含网页上传参考图 / 目录内 精修_* / 参考_* 样张）；
   - 拆解参考图 2D 空间背景光影场与微颗粒质感、头脚黄金留白构图、接地阴影强度、前景影调与肤色标准；
   - 若命中同目录配对原片（如 精修_雨晴0066.JPG.png ↔ 雨晴0066.JPG），自动启动配对精准差分校准，1:1 复刻商业修图师风格；
4. 零拼缝满幅 1:1 主图、3:4 详情图、高清原寸精修与刀锋级纯白底图。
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
    ort = None

SUPPORTED_EXTS = {".jpg", ".jpeg", ".png", ".webp", ".bmp"}
SKIP_DIR_PREFIXES = ("小序精修_", "小序剪辑_", "精修成品_")
REF_FILE_PREFIXES = ("精修_", "参考_", "样片_", "标杆_", "ref_", "reference_", "style_")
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


def is_reference_file_name(name: str) -> bool:
    low = name.lower()
    return any(low.startswith(p.lower()) for p in REF_FILE_PREFIXES)


def collect_all_images(input_dir: Path) -> list[Path]:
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
    return all_found


def resolve_reference_and_sources(
    input_dir: Path,
    config: dict,
    params: dict,
) -> tuple[list[Path], Path | None]:
    """
    解析本次任务的待修原片列表与参考拆解图：
    1. 优先采用网页上传下发的 config.referenceImagePath；
    2. 其次采用 params.referenceImage（绝对路径或输入目录内文件名）；
    3. 当 referenceMode != 'none' 时，自动探测目录内 精修_* / 参考_* 标杆样张；
    4. 待修原片列表自动排除参考样张，避免把标杆图重复二次精修。
    """
    all_imgs = collect_all_images(input_dir)
    ref_mode = str(params.get("referenceMode") or "auto").strip().lower()
    ref_path: Path | None = None

    if ref_mode != "none":
        explicit_cfg = str(config.get("referenceImagePath") or "").strip()
        if explicit_cfg:
            p = Path(explicit_cfg)
            if p.is_file():
                ref_path = p

        if ref_path is None:
            raw_param_ref = str(params.get("referenceImage") or "").strip().strip('"').strip("'")
            if raw_param_ref:
                cand = Path(raw_param_ref)
                if cand.is_file():
                    ref_path = cand
                else:
                    in_dir_cand = input_dir / raw_param_ref
                    if in_dir_cand.is_file():
                        ref_path = in_dir_cand
                    else:
                        # 模糊按文件名匹配目录内文件
                        low_target = Path(raw_param_ref).name.lower()
                        for item in all_imgs:
                            if item.name.lower() == low_target:
                                ref_path = item
                                break

        if ref_path is None:
            for item in all_imgs:
                if is_reference_file_name(item.name):
                    ref_path = item
                    break

    ref_resolved = ref_path.resolve() if ref_path is not None else None
    sources = [
        p
        for p in all_imgs
        if not is_reference_file_name(p.name)
        and (ref_resolved is None or p.resolve() != ref_resolved)
    ]
    if not sources:
        # 若整个目录都是精修前缀文件，则退回处理非参考图的全部图片
        sources = [p for p in all_imgs if ref_resolved is None or p.resolve() != ref_resolved] or all_imgs

    return sources, ref_path


def find_paired_raw_for_reference(ref_path: Path, sources: list[Path]) -> Path | None:
    """
    判断目录内是否存在参考图对应的同款未修原片（例如 精修_雨晴0066.JPG.png ↔ 雨晴0066.JPG）。
    命中配对后可做精确的「原片→参考精修」差分校准。
    """
    ref_name = ref_path.name
    cleaned = ref_name
    for prefix in REF_FILE_PREFIXES:
        if cleaned.lower().startswith(prefix.lower()):
            cleaned = cleaned[len(prefix) :]
            break
    # 剥离多重扩展名得到核心词干（如 雨晴0066.JPG.png -> 雨晴0066）
    stem_core = cleaned
    while True:
        p = Path(stem_core)
        if p.suffix.lower() in SUPPORTED_EXTS:
            stem_core = p.stem
        else:
            break
    stem_core = stem_core.strip(" _-").lower()
    if len(stem_core) < 2:
        return None

    for src in sources:
        if src.stem.lower() == stem_core:
            return src
    for src in sources:
        if stem_core in src.stem.lower() or src.stem.lower() in stem_core:
            return src
    return None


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
    """快速盒式导向滤波，将 AI Alpha 精准吸附到高分辨率原图轮廓边缘。"""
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


def refine_lower_solid_and_shoe_alpha(
    rgb_g: np.ndarray,
    gray_g: np.ndarray,
    alpha_g: np.ndarray,
) -> np.ndarray:
    """
    核心细节精修（根治鞋底与裤脚毛边/虚化溶蚀）：
    1. 对主体顶部 24%（头部/发丝区）保持细腻半透明发丝过渡；
    2. 对主体下部 76%（服装、裤脚、皮包、高跟鞋）收紧半透明雾带，避免鞋底与地面阴影混淆形成毛茸茸半透明云雾；
    3. 针对最底部 14% 的鞋履接地带，结合原图与局部干净地面的色差与亮度差：
       - 明确是深色实心鞋体（与干净地面色差显著且位于 AI 鞋底候选区内）→ 强力拉实为 1.0 锐利轮廓；
       - 属于地面柔和灰影（浅灰且低饱和，与地面色相接近但微暗）→ 从前景 Alpha 中彻底剥离（交由专门的物理接触影通道还原），
         确保鞋底边缘像钢笔精抠一样清晰硬朗、零毛边！
    """
    gh, gw = alpha_g.shape[:2]
    ys, xs = np.where(alpha_g > 0.30)
    if len(ys) < 60:
        return alpha_g

    y_min, y_max = int(ys.min()), int(ys.max())
    sub_h = max(1, y_max - y_min)
    hair_cut_y = y_min + int(sub_h * 0.24)
    shoe_start_y = y_min + int(sub_h * 0.85)

    out = alpha_g.copy()

    # 1. 服装与鞋履实心区域（y > hair_cut_y）：使用紧致小半径导向滤波 + 锐化半透明过渡带
    if hair_cut_y < gh - 4:
        tight_refined = fast_guided_filter(gray_g, alpha_g, radius=max(2, min(4, min(gw, gh) // 320)), eps=2e-5)
        # 在过渡带收紧软雾（把 0.0~0.18 脏雾归零、0.78~1.0 拉实），保留 2~3px 抗锯齿平滑边
        solid_alpha = np.clip((tight_refined - 0.14) / 0.68, 0.0, 1.0)
        # 在 hair_cut_y 附近平滑垂直融合 3% 高度，避免接缝
        trans_h = max(8, int(sub_h * 0.04))
        y_coords = np.arange(gh, dtype=np.float32)[:, None]
        solid_weight = np.clip((y_coords - hair_cut_y) / float(trans_h), 0.0, 1.0)
        out = out * (1.0 - solid_weight) + solid_alpha * solid_weight

    # 2. 鞋底/最底部接地精细化（消除“毛茸茸半透明鞋底”）：
    if shoe_start_y < gh - 4:
        band_y1 = max(0, shoe_start_y)
        band_y2 = min(gh, y_max + max(16, int(sub_h * 0.04)))
        band_rgb = rgb_g[band_y1:band_y2].astype(np.float32)
        band_gray = gray_g[band_y1:band_y2]
        band_a_raw = alpha_g[band_y1:band_y2]
        band_a_cur = out[band_y1:band_y2]

        # 估计该水平带左右两侧干净地面的真实颜色（远离前景像素）
        pure_floor_mask = band_a_raw < 0.04
        if int(pure_floor_mask.sum()) > 80:
            floor_pixels = band_rgb[pure_floor_mask]
            # 取 65 分位亮度代表无阴影的干净地面色
            floor_rgb = np.percentile(floor_pixels, 65, axis=0).astype(np.float32)
            floor_lum = float(floor_rgb.mean())
            if floor_lum > 85.0:
                # 计算每个像素相对干净地面的亮度比与非灰度色度差
                pix_lum = band_rgb.mean(axis=2)
                lum_ratio = pix_lum / max(floor_lum, 1.0)
                # 地面投影只是亮度下降、RGB 比例与地面几乎相同；鞋子/牛仔裤则要么极暗（<0.46 地面亮度）要么有明显色偏
                scaled_floor = floor_rgb.reshape(1, 1, 3) * np.clip(lum_ratio[:, :, None], 0.15, 1.15)
                chroma_diff = np.linalg.norm(band_rgb - scaled_floor, axis=2)

                # 在 AI 识别到鞋底附近（raw alpha 膨胀候选区内）区分「实心鞋体/裤脚」与「地面柔和阴影」
                cand_zone = cv2.dilate(
                    (band_a_raw > 0.12).astype(np.uint8),
                    cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (11, 11)),
                ) > 0
                is_shoe_dark = (lum_ratio < 0.44) & (band_a_raw > 0.08)
                is_garment_color = (chroma_diff > 18.0) & (band_a_raw > 0.12)
                is_shadow_mist = (lum_ratio >= 0.48) & (chroma_diff < 14.0) & (band_a_raw < 0.78)

                shoe_hard = band_a_cur.copy()
                # 实心深色鞋体（如黑/深棕皮鞋底）补实至 1.0，杜绝边缘发虚，并用 3x3 闭运算抹平 2px 鞋底微齿
                shoe_hard = np.where(cand_zone & (is_shoe_dark | is_garment_color), np.maximum(shoe_hard, 0.96), shoe_hard)
                # 把混进 Alpha 的半透明地面灰影雾气干净剔除
                shoe_hard = np.where(is_shadow_mist, shoe_hard * 0.05, shoe_hard)
                shoe_hard = cv2.morphologyEx(
                    shoe_hard.astype(np.float32),
                    cv2.MORPH_CLOSE,
                    cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (3, 3)),
                )

                # 用极小半径导向滤波（r=2）贴合原图鞋底刀锋边界，既有 1~2px 自然抗锯齿又极度清晰锐利
                shoe_refined = fast_guided_filter(band_gray, shoe_hard.astype(np.float32), radius=2, eps=1.5e-5)
                shoe_refined = np.clip((shoe_refined - 0.18) / 0.66, 0.0, 1.0)

                # 垂直平滑过渡，只在鞋底接触区生效
                bh = band_y2 - band_y1
                ramp = np.clip(np.linspace(0.0, 1.0, max(6, bh // 4), dtype=np.float32), 0.0, 1.0)
                v_w = np.ones((bh, 1), dtype=np.float32)
                v_w[: len(ramp), 0] = ramp
                out[band_y1:band_y2] = band_a_cur * (1.0 - v_w) + shoe_refined * v_w

    return np.clip(out, 0.0, 1.0)


def predict_foreground_alpha(rgb_u8: np.ndarray, model_path: Path | None, ort_threads: int = 8) -> np.ndarray | None:
    """运行本地 RMBG-1.4 ONNX 模型 + 分区精修（发丝柔细、裤脚/鞋底刀锋锐利）获取高精度前景 Alpha。"""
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

    guide_scale = min(1.0, 1600.0 / float(max(h, w)))
    gw = max(64, int(round(w * guide_scale)))
    gh = max(64, int(round(h * guide_scale)))
    rgb_g = cv2.resize(rgb_u8, (gw, gh), interpolation=cv2.INTER_AREA) if guide_scale < 1.0 else rgb_u8
    gray_g = cv2.cvtColor(rgb_g, cv2.COLOR_RGB2GRAY).astype(np.float32) * (1.0 / 255.0)
    mask_g = np.clip(cv2.resize(norm_mask, (gw, gh), interpolation=cv2.INTER_CUBIC), 0.0, 1.0)

    refined_g = fast_guided_filter(gray_g, mask_g, radius=max(4, min(8, min(gw, gh) // 180)), eps=8e-5)
    edge_band = ((mask_g > 0.02) & (mask_g < 0.98)).astype(np.float32)
    edge_band = cv2.GaussianBlur(edge_band, (0, 0), sigmaX=1.8)
    alpha_g = mask_g * (1.0 - 0.65 * edge_band) + refined_g * (0.65 * edge_band)
    alpha_g = np.clip((alpha_g - 0.025) / 0.96, 0.0, 1.0)

    # 分区精修：锁住顶部发丝，同时将下部服装与鞋底轮廓修成刀锋锐利实边
    alpha_g = refine_lower_solid_and_shoe_alpha(rgb_g, gray_g, alpha_g)

    # 清除极小背景噪点（保留包带、垂饰等主体部件）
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
        keep_soft = cv2.dilate(keep_mask, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (7, 7)))
        keep_soft_f = cv2.GaussianBlur(keep_soft.astype(np.float32), (0, 0), sigmaX=1.5)
        alpha_g = alpha_g * np.clip(keep_soft_f, 0.0, 1.0)

    if guide_scale < 1.0:
        alpha_full = cv2.resize(alpha_g, (w, h), interpolation=cv2.INTER_LINEAR)
    else:
        alpha_full = alpha_g
    return np.clip(alpha_full, 0.0, 1.0).astype(np.float32)


def extract_real_ground_shadow_map(rgb_u8: np.ndarray, alpha_f32: np.ndarray) -> np.ndarray | None:
    """
    从原片物理提取鞋底/脚部真实接地阴影衰减图（值域 [0.42, 1.0]，1.0 表示无阴影）：
    - 仅在主体底部接触带及其紧邻地面区域提取真实自然投影；
    - 消除假椭圆贴片感，使鞋子与棚拍地面实现 100% 物理咬合！
    """
    h, w = rgb_u8.shape[:2]
    scale = min(1.0, 1200.0 / float(max(h, w)))
    sw, sh = max(64, int(round(w * scale))), max(64, int(round(h * scale)))
    rgb_s = cv2.resize(rgb_u8, (sw, sh), interpolation=cv2.INTER_AREA) if scale < 1.0 else rgb_u8
    a_s = cv2.resize(alpha_f32, (sw, sh), interpolation=cv2.INTER_AREA) if scale < 1.0 else alpha_f32

    ys, xs = np.where(a_s > 0.45)
    if len(ys) < 50:
        return None
    y_min, y_max = int(ys.min()), int(ys.max())
    sub_h = max(1, y_max - y_min)
    if y_max < int(sh * 0.50):
        return None

    # 定位鞋底接触带水平范围
    foot_top = max(y_min, y_max - max(6, int(sub_h * 0.05)))
    foot_xs = xs[ys >= foot_top]
    if len(foot_xs) < 8:
        return None
    fx1 = float(np.percentile(foot_xs, 3))
    fx2 = float(np.percentile(foot_xs, 97))
    f_span = max(float(sw) * 0.12, fx2 - fx1)
    fx_mid = 0.5 * (fx1 + fx2)

    # 估算下半区干净地面局部亮度（沿每行取非前景区域 72 分位亮度，滤除阴影和地面脚印脏点）
    gray_s = cv2.cvtColor(rgb_s, cv2.COLOR_RGB2GRAY).astype(np.float32)
    bg_mask = a_s < 0.06
    row_ref = np.full(sh, -1.0, dtype=np.float32)
    band_start = max(0, y_max - int(sub_h * 0.12))
    band_end = min(sh, y_max + int(sub_h * 0.10))
    for r in range(band_start, band_end):
        row_bg = gray_s[r][bg_mask[r]]
        if len(row_bg) > 24:
            row_ref[r] = float(np.percentile(row_bg, 72))

    valid_rows = row_ref > 40.0
    if int(valid_rows.sum()) < 5:
        return None
    valid_idx = np.where(valid_rows)[0]
    interp_ref = np.interp(np.arange(sh), valid_idx, row_ref[valid_idx]).astype(np.float32)
    # 平滑每行参考地面亮度
    interp_ref = cv2.GaussianBlur(interp_ref[:, None], (1, 15), 0)[:, 0]

    # 计算物理光照比率（仅保留暗于干净地面的真实投影部分）
    ratio = np.clip(gray_s / np.maximum(interp_ref[:, None], 30.0), 0.42, 1.0)
    # 轻微平滑去除地面原本的细微灰尘斑点，同时保留紧贴鞋底的清晰软阴影
    ratio_smooth = cv2.bilateralFilter(ratio.astype(np.float32), d=7, sigmaColor=0.08, sigmaSpace=8)
    # 滤除极微弱地面亮度波动（> 0.96 归 1.0，保持四周地面 100% 纯净无脏块）
    shadow_depth = np.clip((0.96 - ratio_smooth) / 0.54, 0.0, 1.0)

    # 构建脚底物理空间衰减窗口：只在鞋底周边椭圆范围内保留真实地影，远离脚部自然归零
    yy, xx = np.ogrid[:sh, :sw]
    rx = f_span * 1.15
    ry_up = max(10.0, sub_h * 0.045)
    ry_dn = max(14.0, sub_h * 0.060)
    cy = float(y_max) - sub_h * 0.005
    dy = yy - cy
    ry_map = np.where(dy < 0, ry_up, ry_dn)
    dist2 = ((xx - fx_mid) / max(rx, 1.0)) ** 2 + (dy / np.maximum(ry_map, 1.0)) ** 2
    spatial_window = np.exp(-np.maximum(0.0, dist2 - 0.18) * 1.85).astype(np.float32)

    # 在鞋底像素正下方再补充极轻微平滑，避免硬截断
    shadow_map_s = 1.0 - np.clip(shadow_depth * spatial_window * 0.72, 0.0, 0.52)
    shadow_map_s = cv2.GaussianBlur(shadow_map_s.astype(np.float32), (0, 0), sigmaX=max(1.2, min(sw, sh) * 0.0022))

    if scale < 1.0:
        shadow_map = cv2.resize(shadow_map_s, (w, h), interpolation=cv2.INTER_LINEAR)
    else:
        shadow_map = shadow_map_s
    return np.clip(shadow_map, 0.45, 1.0).astype(np.float32)


def decontaminate_foreground_edges(rgb_u8: np.ndarray, alpha_f32: np.ndarray) -> np.ndarray:
    """
    紧致边缘色彩去溢（Tight Foreground Color Estimation）：
    仅作用于真正半透明过渡像素（0.02 < alpha < 0.88），半径紧致（sigma=2.4），
    彻底消除白底/浅灰幕布上的灰边与色溢，同时绝不把牛仔裤脚或鞋底抹糊！
    """
    h, w = rgb_u8.shape[:2]
    scale = min(1.0, 1600.0 / float(max(h, w)))
    if scale < 1.0:
        sw, sh = max(64, int(round(w * scale))), max(64, int(round(h * scale)))
        rgb_s = cv2.resize(rgb_u8, (sw, sh), interpolation=cv2.INTER_AREA).astype(np.float32)
        a_s = cv2.resize(alpha_f32, (sw, sh), interpolation=cv2.INTER_AREA)
    else:
        rgb_s = rgb_u8.astype(np.float32)
        a_s = alpha_f32

    sure_fg = (a_s > 0.92).astype(np.float32)
    num = cv2.GaussianBlur(rgb_s * sure_fg[:, :, None], (0, 0), sigmaX=2.4)
    den = cv2.GaussianBlur(sure_fg, (0, 0), sigmaX=2.4)[:, :, None]
    est_fg = np.where(den > 1e-3, num / np.maximum(den, 1e-3), rgb_s)

    edge_weight = np.clip((0.88 - a_s) / 0.68, 0.0, 1.0) * (a_s > 0.02).astype(np.float32) * 0.80
    if scale < 1.0:
        est_fg_full = cv2.resize(est_fg, (w, h), interpolation=cv2.INTER_LINEAR)
        ew_full = cv2.resize(edge_weight, (w, h), interpolation=cv2.INTER_LINEAR)[:, :, None]
    else:
        est_fg_full = est_fg
        ew_full = edge_weight[:, :, None]

    out = rgb_u8.astype(np.float32) * (1.0 - ew_full) + est_fg_full * ew_full
    return np.clip(np.round(out), 0, 255).astype(np.uint8)


def analyze_backdrop(rgb_u8: np.ndarray, alpha_f32: np.ndarray) -> dict:
    """区分「棚拍纯色/扎染/弧形幕布」与「复杂户外/室内实景」，并提取原片背景中位色。"""
    h, w = rgb_u8.shape[:2]
    scale = min(1.0, 480.0 / float(max(h, w)))
    sw, sh = max(48, int(round(w * scale))), max(48, int(round(h * scale)))
    small_rgb = cv2.resize(rgb_u8, (sw, sh), interpolation=cv2.INTER_AREA)
    small_a = cv2.resize(alpha_f32, (sw, sh), interpolation=cv2.INTER_AREA)

    bg_mask = small_a < 0.08
    if float(bg_mask.mean()) < 0.08:
        return {"is_studio": False, "bg_rgb": np.array([170.0, 168.0, 172.0], dtype=np.float32)}

    hsv = cv2.cvtColor(small_rgb, cv2.COLOR_RGB2HSV)
    bg_s = hsv[:, :, 1][bg_mask].astype(np.float32) / 255.0
    bg_v = hsv[:, :, 2][bg_mask].astype(np.float32) / 255.0
    sat_med = float(np.median(bg_s))
    sat_p85 = float(np.percentile(bg_s, 85))
    val_med = float(np.median(bg_v))

    gray = cv2.cvtColor(small_rgb, cv2.COLOR_RGB2GRAY)
    blur = cv2.GaussianBlur(gray, (3, 3), 0)
    gx = cv2.Sobel(blur, cv2.CV_32F, 1, 0, ksize=3)
    gy = cv2.Sobel(blur, cv2.CV_32F, 0, 1, ksize=3)
    grad = np.sqrt(gx * gx + gy * gy)
    bg_eroded = cv2.erode(bg_mask.astype(np.uint8), np.ones((9, 9), np.uint8)) > 0
    if int(bg_eroded.sum()) > 100:
        strong_edge_ratio = float((grad[bg_eroded] > 42.0).mean())
        bg_pixels = small_rgb[bg_eroded].astype(np.float32)
    else:
        strong_edge_ratio = float((grad[bg_mask] > 42.0).mean())
        bg_pixels = small_rgb[bg_mask].astype(np.float32)

    bg_rgb_med = np.median(bg_pixels, axis=0).astype(np.float32)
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
    """在前景主体内识别自然人像肤色柔和遮罩，并避开眼睛/眉毛/嘴唇等高梯度五官边缘。"""
    h, w = rgb_u8.shape[:2]
    scale = min(1.0, 960.0 / float(max(h, w)))
    sw, sh = max(64, int(round(w * scale))), max(64, int(round(h * scale)))
    small = cv2.resize(rgb_u8, (sw, sh), interpolation=cv2.INTER_AREA) if scale < 1.0 else rgb_u8

    ycrcb = cv2.cvtColor(small, cv2.COLOR_RGB2YCrCb)
    y_c = ycrcb[:, :, 0].astype(np.float32)
    cr = ycrcb[:, :, 1].astype(np.float32)
    cb = ycrcb[:, :, 2].astype(np.float32)

    cr_prob = np.clip(1.0 - np.abs(cr - 151.0) / 21.0, 0.0, 1.0)
    cb_prob = np.clip(1.0 - np.abs(cb - 109.0) / 20.0, 0.0, 1.0)
    lum_prob = np.clip((y_c - 65.0) / 40.0, 0.0, 1.0) * np.clip((248.0 - y_c) / 18.0, 0.0, 1.0)
    skin = np.power(cr_prob * cb_prob, 0.7) * lum_prob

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


def deconstruct_reference_image(
    ref_path: Path,
    paired_raw_path: Path | None,
    model_path: Path | None,
    ort_threads: int = 8,
) -> dict:
    """
    参考图商业级像素拆解引擎（Reference Deconstruction）：
    1. 拆解 2D 商业棚拍背景光影场（真实顶暗/中柔光/底亮弧形纸梯度 + 胶片微颗粒度）；
    2. 拆解人物构图留白规范（头顶留白、脚底留白、占画幅高度比）；
    3. 拆解前景影调与肤色目标；若存在配对原片（如 精修_雨晴0066 ↔ 雨晴0066），
       执行原片-精修配对精准差分校准，1:1 复刻标杆图的影调曲线、色温微调与通透肤色！
    """
    ref_rgb, ref_orig_w, ref_orig_h = load_rgb_image(ref_path, max_working_dim=1400)
    rh, rw = ref_rgb.shape[:2]
    ref_alpha = predict_foreground_alpha(ref_rgb, model_path, ort_threads=ort_threads)
    if ref_alpha is None:
        return {"enabled": False, "reason": "no_ai_model"}

    bg_info = analyze_backdrop(ref_rgb, ref_alpha)
    is_studio = bool(bg_info.get("is_studio", False))

    # 1. 拆解构图留白规范
    ys, xs = np.where(ref_alpha > 0.30)
    if len(ys) > 50:
        top_margin = float(np.clip(ys.min() / float(rh), 0.035, 0.16))
        bot_margin = float(np.clip((rh - 1 - ys.max()) / float(rh), 0.025, 0.14))
        side_margin = float(np.clip(min(xs.min(), rw - 1 - xs.max()) / float(rw), 0.035, 0.16))
    else:
        top_margin, bot_margin, side_margin = 0.085, 0.045, 0.045

    # 2. 重建参考图 2D 纯净棚拍背景光影场（扣除人物后 Inpaint + 平滑拟合真实布光场）
    backdrop_field: np.ndarray | None = None
    grain_std = 1.0
    bg_palette = {"top": [152, 148, 154], "mid": [165, 161, 167], "bottom": [198, 196, 202]}
    if is_studio:
        fh = 320
        fw = max(180, int(round(fh * rw / float(max(1, rh)))))
        small_ref = cv2.resize(ref_rgb, (fw, fh), interpolation=cv2.INTER_AREA)
        small_a = cv2.resize(ref_alpha, (fw, fh), interpolation=cv2.INTER_AREA)

        # 估计背景微颗粒质感（防止合成背景过于塑料平滑）
        bg_only = small_a < 0.05
        if int(bg_only.sum()) > 200:
            g_gray = cv2.cvtColor(small_ref, cv2.COLOR_RGB2GRAY).astype(np.float32)
            g_hp = g_gray - cv2.GaussianBlur(g_gray, (0, 0), sigmaX=1.6)
            grain_std = float(np.clip(np.std(g_hp[bg_only]), 0.4, 2.0))

        # 膨胀前景并连同脚底阴影区一起标记为待修复区，得到完全纯净的 2D 棚拍光影幕布
        fg_dil = cv2.dilate((small_a > 0.05).astype(np.uint8), cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (23, 23)))
        # 也把人物脚底正下方极窄的阴影带纳入修复，确保拟合出的 2D 幕布本身不带上一个人的旧鞋影
        ys_s, xs_s = np.where(small_a > 0.35)
        if len(ys_s) > 20:
            fy_max = int(ys_s.max())
            fx_min, fx_max = int(xs_s.min()), int(xs_s.max())
            pad_x = max(8, int((fx_max - fx_min) * 0.25))
            pad_y = max(8, int(fh * 0.05))
            cv2.rectangle(
                fg_dil,
                (max(0, fx_min - pad_x), max(0, fy_max - pad_y)),
                (min(fw - 1, fx_max + pad_x), min(fh - 1, fy_max + pad_y)),
                1,
                -1,
            )

        inpainted = cv2.inpaint(small_ref, (fg_dil * 255).astype(np.uint8), inpaintRadius=14, flags=cv2.INPAINT_TELEA)
        # 大尺度低通平滑得到丝滑无瑕的参考图 2D 光影场（完整保留顶部暗角、中部柔光与底部亮地面梯度）
        backdrop_field = cv2.GaussianBlur(inpainted.astype(np.float32), (0, 0), sigmaX=max(14.0, min(fw, fh) * 0.08))
        bg_palette = {
            "top": [int(round(v)) for v in backdrop_field[:16, :].mean(axis=(0, 1))],
            "mid": [int(round(v)) for v in backdrop_field[fh // 2 - 12 : fh // 2 + 12, :].mean(axis=(0, 1))],
            "bottom": [int(round(v)) for v in backdrop_field[-16:, :].mean(axis=(0, 1))],
        }

    # 3. 前景影调与肤色拆解（优先执行配对原片差分校准！）
    ref_lab = cv2.cvtColor(ref_rgb, cv2.COLOR_RGB2LAB).astype(np.float32)
    ref_fg_mask = ref_alpha > 0.70
    ref_skin_mask = build_skin_soft_mask(ref_rgb, ref_alpha) > 0.35

    paired_calibrated = False
    tone_deltas = {
        "l_shadow_delta": 0.0,
        "l_mid_delta": 0.0,
        "l_high_delta": 0.0,
        "a_delta": 0.0,
        "b_delta": 0.0,
        "skin_l_delta": 5.2,
        "skin_a_delta": 0.6,
        "skin_b_delta": -0.8,
    }
    paired_name = ""

    if paired_raw_path is not None and paired_raw_path.is_file():
        raw_rgb, _, _ = load_rgb_image(paired_raw_path, max_working_dim=1400)
        raw_alpha = predict_foreground_alpha(raw_rgb, model_path, ort_threads=ort_threads)
        if raw_alpha is not None:
            raw_lab = cv2.cvtColor(raw_rgb, cv2.COLOR_RGB2LAB).astype(np.float32)
            raw_fg_mask = raw_alpha > 0.70
            raw_skin_mask = build_skin_soft_mask(raw_rgb, raw_alpha) > 0.35

            if int(ref_fg_mask.sum()) > 500 and int(raw_fg_mask.sum()) > 500:
                ref_l = ref_lab[:, :, 0][ref_fg_mask]
                raw_l = raw_lab[:, :, 0][raw_fg_mask]
                # 暗部(P12)、中灰(P50)、高光(P88) 三点精准影调差分（限幅保守，防过曝或死黑）
                dl_sh = float(np.clip(np.percentile(ref_l, 12) - np.percentile(raw_l, 12), -8.0, 12.0))
                dl_mid = float(np.clip(np.percentile(ref_l, 50) - np.percentile(raw_l, 50), -8.0, 14.0))
                dl_hi = float(np.clip(np.percentile(ref_l, 88) - np.percentile(raw_l, 88), -8.0, 10.0))
                # 色相/色温克制差分（限幅 ±3.5，严守其他款式服装原色）
                da = float(np.clip(np.median(ref_lab[:, :, 1][ref_fg_mask]) - np.median(raw_lab[:, :, 1][raw_fg_mask]), -3.5, 3.5))
                db = float(np.clip(np.median(ref_lab[:, :, 2][ref_fg_mask]) - np.median(raw_lab[:, :, 2][raw_fg_mask]), -3.5, 3.5))
                tone_deltas["l_shadow_delta"] = dl_sh
                tone_deltas["l_mid_delta"] = dl_mid
                tone_deltas["l_high_delta"] = dl_hi
                tone_deltas["a_delta"] = da
                tone_deltas["b_delta"] = db
                paired_calibrated = True
                paired_name = paired_raw_path.name

            if int(ref_skin_mask.sum()) > 120 and int(raw_skin_mask.sum()) > 120:
                # 精准算出标杆图对人像肤色的提亮与去黄气增量
                d_sl = float(np.clip(np.median(ref_lab[:, :, 0][ref_skin_mask]) - np.median(raw_lab[:, :, 0][raw_skin_mask]), -2.0, 14.0))
                d_sa = float(np.clip(np.median(ref_lab[:, :, 1][ref_skin_mask]) - np.median(raw_lab[:, :, 1][raw_skin_mask]), -3.0, 4.0))
                d_sb = float(np.clip(np.median(ref_lab[:, :, 2][ref_skin_mask]) - np.median(raw_lab[:, :, 2][raw_skin_mask]), -5.0, 2.5))
                tone_deltas["skin_l_delta"] = d_sl
                tone_deltas["skin_a_delta"] = d_sa
                tone_deltas["skin_b_delta"] = d_sb
    else:
        # 非配对外部参考图：温和对齐肤色明度目标
        if int(ref_skin_mask.sum()) > 120:
            ref_skin_l = float(np.median(ref_lab[:, :, 0][ref_skin_mask]))
            tone_deltas["target_skin_l"] = ref_skin_l

    summary = {
        "referenceFile": ref_path.name,
        "referenceResolution": f"{ref_orig_w}x{ref_orig_h}",
        "pairedCalibration": paired_calibrated,
        "pairedRawFile": paired_name,
        "backdropType": "commercial_studio_2d_field" if is_studio else "real_scene",
        "backdropPaletteRgb": bg_palette,
        "backdropGrainStd": round(grain_std, 2),
        "framing": {
            "topMarginPct": round(top_margin * 100.0, 1),
            "bottomMarginPct": round(bot_margin * 100.0, 1),
            "sideMarginPct": round(side_margin * 100.0, 1),
        },
        "toneCalibration": {k: round(float(v), 2) for k, v in tone_deltas.items()},
    }

    return {
        "enabled": True,
        "is_studio": is_studio,
        "backdrop_field": backdrop_field,
        "bg_rgb": bg_info["bg_rgb"],
        "grain_std": grain_std,
        "top_margin": top_margin,
        "bot_margin": bot_margin,
        "side_margin": side_margin,
        "tone_deltas": tone_deltas,
        "paired_calibrated": paired_calibrated,
        "summary": summary,
    }


def retouch_foreground_commercial(
    rgb_u8: np.ndarray,
    alpha_f32: np.ndarray | None,
    params: dict,
    ref_profile: dict | None = None,
) -> np.ndarray:
    """
    商业级服饰与人像精修核心（支持参考图配对校准 + 严守服装原色 + 高低频自然肤色 + 保纹去褶）：
    """
    h, w = rgb_u8.shape[:2]

    # 1. 构建温和商业级 3x256 LUT
    warmth = max(-0.3, min(0.3, float(params.get("warmth", 0.0))))
    warm_gains = np.array([1.0 + warmth * 0.16, 1.0, 1.0 - warmth * 0.16], dtype=np.float64)
    exposure = max(-0.5, min(0.5, float(params.get("exposure", 0.03))))
    exp_gain = float(2.0 ** (exposure * 0.68)) if abs(exposure) > 1e-4 else 1.0
    gamma = max(0.6, min(1.6, float(params.get("gamma", 1.0))))
    inv_gamma = 1.0 / gamma
    contrast = max(0.7, min(1.5, float(params.get("contrast", 1.04))))
    s_strength = (contrast - 1.0) * 0.60

    x = np.arange(256, dtype=np.float64) / 255.0
    lut = np.empty((1, 256, 3), dtype=np.uint8)
    for c in range(3):
        v = np.clip(x * (warm_gains[c] * exp_gain), 0.0, 1.0)
        v = np.clip(v + 0.018 * v * (1.0 - v) * (1.0 - v), 0.0, 1.0)
        if abs(gamma - 1.0) > 1e-3:
            v = np.power(v, inv_gamma)
        if abs(s_strength) > 1e-3:
            s_curve = v - s_strength * 0.25 * np.sin(2.0 * np.pi * v)
            v = np.clip(s_curve, 0.0, 1.0)
        lut[0, :, c] = np.clip(np.round(v * 255.0), 0, 255).astype(np.uint8)

    out = cv2.LUT(rgb_u8, lut)

    # 2. 若启用了参考图配对校准，在 Lab 空间施加丝滑三点影调校准（精准复刻标杆图的明暗与冷暖氛围）
    td = (ref_profile or {}).get("tone_deltas") if (ref_profile and ref_profile.get("enabled")) else None
    if td and ref_profile.get("paired_calibrated"):
        lab = cv2.cvtColor(out, cv2.COLOR_RGB2LAB)
        # 构建平滑 L 通道三点校准 LUT（暗部 P12 / 中灰 P50 / 高光 P88）
        l_pts_x = np.array([0.0, 32.0, 128.0, 224.0, 255.0], dtype=np.float64)
        l_pts_y = np.array(
            [
                0.0,
                np.clip(32.0 + td.get("l_shadow_delta", 0.0) * 0.80, 12.0, 64.0),
                np.clip(128.0 + td.get("l_mid_delta", 0.0) * 0.80, 100.0, 158.0),
                np.clip(224.0 + td.get("l_high_delta", 0.0) * 0.75, 198.0, 245.0),
                255.0,
            ],
            dtype=np.float64,
        )
        l_lut = np.clip(np.round(np.interp(np.arange(256, dtype=np.float64), l_pts_x, l_pts_y)), 0, 255).astype(np.uint8)
        lab[:, :, 0] = cv2.LUT(lab[:, :, 0], l_lut)
        da = float(td.get("a_delta", 0.0)) * 0.65
        db = float(td.get("b_delta", 0.0)) * 0.65
        if abs(da) > 0.15:
            a_lut = np.clip(np.round(np.arange(256, dtype=np.float64) + da), 0, 255).astype(np.uint8)
            lab[:, :, 1] = cv2.LUT(lab[:, :, 1], a_lut)
        if abs(db) > 0.15:
            b_lut = np.clip(np.round(np.arange(256, dtype=np.float64) + db), 0, 255).astype(np.uint8)
            lab[:, :, 2] = cv2.LUT(lab[:, :, 2], b_lut)
        out = cv2.cvtColor(lab, cv2.COLOR_LAB2RGB)

    # 3. 极克制饱和度微调（默认贴近 1.0 严守原色）
    saturation = max(0.6, min(1.5, float(params.get("saturation", 1.01))))
    if abs(saturation - 1.0) > 1e-3:
        hsv = cv2.cvtColor(out, cv2.COLOR_RGB2HSV)
        s_lut = np.clip(np.round(np.arange(256, dtype=np.float64) * saturation), 0, 255).astype(np.uint8)
        hsv[:, :, 1] = cv2.LUT(hsv[:, :, 1], s_lut)
        out = cv2.cvtColor(hsv, cv2.COLOR_HSV2RGB)

    # 4. 肤色区域高低频分离精修（对齐参考图肤色通透度 + 100% 保留五官与真实皮肤纹理）
    skin_mask = build_skin_soft_mask(out, alpha_f32)
    if float(skin_mask.max()) > 0.15:
        skin_scale = min(1.0, 1100.0 / float(max(h, w)))
        sw, sh = max(64, int(round(w * skin_scale))), max(64, int(round(h * skin_scale)))
        work_skin = cv2.resize(out, (sw, sh), interpolation=cv2.INTER_AREA) if skin_scale < 1.0 else out
        low_smooth = cv2.bilateralFilter(work_skin, d=9, sigmaColor=22, sigmaSpace=14)
        diff_f = (low_smooth.astype(np.float32) - work_skin.astype(np.float32)) * 0.40

        # 结合参考图拆解结果微调肤色提亮与去黄气
        if td and "skin_l_delta" in td:
            sl = float(np.clip(td["skin_l_delta"], 1.5, 11.0))
            sa = float(np.clip(td.get("skin_a_delta", 0.5), -2.0, 3.0))
            sb = float(np.clip(td.get("skin_b_delta", -0.6), -3.5, 1.5))
            # Lab 近似映射到 RGB 提亮增量（保持红润通透、轻去暗黄）
            lift = np.array([sl * 0.88 + sa * 0.65, sl * 0.82 - sa * 0.25, sl * 0.85 - sb * 0.70], dtype=np.float32)
        else:
            lift = np.array([5.0, 4.4, 4.8], dtype=np.float32)

        delta_skin = diff_f + lift.reshape((1, 1, 3))
        if skin_scale < 1.0:
            delta_skin = cv2.resize(delta_skin, (w, h), interpolation=cv2.INTER_LINEAR)
        out = np.clip(
            out.astype(np.float32) + delta_skin * (skin_mask[:, :, None] * 0.82),
            0.0,
            255.0,
        ).astype(np.uint8)

    # 5. 服装区中低频轻度去褶（严格保留针织/牛仔/毛领高频织纹）
    wrinkle = max(0.0, min(1.0, float(params.get("wrinkleSmooth", 0.30))))
    if wrinkle > 0.02:
        w_scale = min(1.0, 960.0 / float(max(h, w)))
        ww, wh = max(64, int(round(w * w_scale))), max(64, int(round(h * w_scale)))
        work_u8 = cv2.resize(out, (ww, wh), interpolation=cv2.INTER_AREA) if w_scale < 1.0 else out
        smooth_low = cv2.bilateralFilter(work_u8, d=7, sigmaColor=18 + int(15 * wrinkle), sigmaSpace=10)
        gray_w = cv2.cvtColor(work_u8, cv2.COLOR_RGB2GRAY).astype(np.float32)
        lap = np.abs(cv2.Laplacian(gray_w, cv2.CV_32F, ksize=3))
        tex_guard = 1.0 - np.clip((lap - 9.0) / 24.0, 0.0, 0.88)
        garment_w = tex_guard * (0.34 * wrinkle)
        if alpha_f32 is not None:
            a_w = cv2.resize(alpha_f32, (ww, wh), interpolation=cv2.INTER_AREA) if w_scale < 1.0 else alpha_f32
            garment_w = garment_w * np.clip(a_w, 0.0, 1.0)
        s_w = cv2.resize(skin_mask, (ww, wh), interpolation=cv2.INTER_AREA) if w_scale < 1.0 else skin_mask
        garment_w = garment_w * (1.0 - s_w)

        delta_g = (smooth_low.astype(np.float32) - work_u8.astype(np.float32)) * garment_w[:, :, None]
        if w_scale < 1.0:
            delta_g = cv2.resize(delta_g, (w, h), interpolation=cv2.INTER_LINEAR)
        out = np.clip(out.astype(np.float32) + delta_g, 0.0, 255.0).astype(np.uint8)

    # 6. 前景专属轻度细节锐化（锁住布料质感与鞋履/五官锐度，绝不锐化背景）
    sharpen = max(0.0, min(1.0, float(params.get("sharpen", 0.25))))
    if sharpen > 0.02:
        amount = 0.42 * sharpen
        blur = cv2.GaussianBlur(out, (0, 0), sigmaX=1.05)
        usm_diff = out.astype(np.float32) - blur.astype(np.float32)
        sharp_mask = 1.0 - 0.55 * skin_mask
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
    ref_profile: dict | None = None,
) -> np.ndarray:
    """
    渲染商业影棚无接缝弧形背景纸：
    - 若存在参考拆解的 2D 棚拍光影场（ref_profile.backdrop_field），直接 1:1 复刻参考图的
      真实棚拍布光梯度、冷暖色调与柔和棚拍微颗粒质感；
    - 否则自适应原片背景基调生成顶部稳重、中部柔光、底部弧形地面通透的高级棚拍幕布。
    """
    if pure_white:
        return np.full((out_h, out_w, 3), 255, dtype=np.uint8)

    # 优先复刻参考图拆解出来的 2D 商业棚拍背景光影场！
    if ref_profile and ref_profile.get("enabled") and ref_profile.get("backdrop_field") is not None:
        ref_field = ref_profile["backdrop_field"]  # float32 (fh, fw, 3)
        canvas = cv2.resize(ref_field, (out_w, out_h), interpolation=cv2.INTER_CUBIC)
        grain = float(np.clip(ref_profile.get("grain_std", 1.0), 0.5, 1.6))
        rng = np.random.default_rng(20261207)
        tile = rng.normal(0.0, grain * 0.55, size=(128, 128, 1)).astype(np.float32)
        dither = np.tile(tile, (out_h // 128 + 1, out_w // 128 + 1, 1))[:out_h, :out_w, :]
        canvas += dither
        np.clip(canvas, 0.0, 255.0, out=canvas)
        return np.round(canvas).astype(np.uint8)

    base = np.asarray(base_rgb, dtype=np.float32).reshape(3)
    lum = float(base.mean())
    neutral = np.array([lum, lum, lum], dtype=np.float32)
    toned = base * 0.55 + neutral * 0.45

    if lum >= 225.0:
        top_rgb = np.clip(toned * 0.96, 224.0, 246.0)
        mid_rgb = np.clip(toned * 1.00, 234.0, 251.0)
        bot_rgb = np.clip(toned * 1.02 + 4.0, 242.0, 254.0)
    else:
        target_mid = max(158.0, min(205.0, lum + 22.0))
        ratio = target_mid / max(lum, 20.0)
        mid_rgb = np.clip(toned * ratio, 145.0, 220.0)
        top_rgb = np.clip(mid_rgb - 13.0, 130.0, 208.0)
        bot_rgb = np.clip(mid_rgb + 33.0, 178.0, 238.0)

    max_grad_dim = 1200
    if max(out_h, out_w) > max_grad_dim:
        g_scale = max_grad_dim / float(max(out_h, out_w))
        gh = max(64, int(round(out_h * g_scale)))
        gw = max(64, int(round(out_w * g_scale)))
    else:
        gh, gw = out_h, out_w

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

    dist_center = np.sqrt((x * 0.85) ** 2 + ((y - 0.40) * 1.15) ** 2)
    spotlight = np.exp(-dist_center * dist_center * 1.35) * 9.5
    vignette = -np.clip((dist_center - 0.55) / 0.95, 0.0, 1.0) ** 1.6 * 12.0

    canvas_small = vert_col + (spotlight + vignette)[:, :, None]
    canvas = cv2.resize(canvas_small, (out_w, out_h), interpolation=cv2.INTER_LINEAR) if (gh != out_h or gw != out_w) else canvas_small

    rng = np.random.default_rng(20261207)
    tile = rng.normal(0.0, 0.55, size=(128, 128, 1)).astype(np.float32)
    dither = np.tile(tile, (out_h // 128 + 1, out_w // 128 + 1, 1))[:out_h, :out_w, :]
    canvas += dither
    np.clip(canvas, 0.0, 255.0, out=canvas)
    return np.round(canvas).astype(np.uint8)


def apply_real_or_soft_shadow(
    canvas_u8: np.ndarray,
    placed_alpha: np.ndarray,
    placed_shadow_map: np.ndarray | None,
    pure_white: bool = False,
) -> np.ndarray:
    """
    优先将原片物理提取的真实鞋底接触影无损乘回干净无缝地面（物理咬合零穿帮）；
    仅在无法提取原片地影时退回极柔和的微妙稳重心底影。
    """
    if placed_shadow_map is not None:
        if pure_white:
            # 白底图保持极致纯净，只保留 18% 极淡自然定心接触影
            eff_map = 1.0 - (1.0 - placed_shadow_map) * 0.18
        else:
            eff_map = placed_shadow_map
        darkened = canvas_u8.astype(np.float32)
        darkened *= eff_map[:, :, None]
        return np.clip(np.round(darkened), 0, 255).astype(np.uint8)

    # 兜底：当原片本身无可见地面时补一抹极淡柔和接地影
    h, w = placed_alpha.shape[:2]
    ys, xs = np.where(placed_alpha > 0.35)
    if len(ys) < 30 or int(ys.max()) < int(h * 0.52):
        return canvas_u8
    y_min, y_max = int(ys.min()), int(ys.max())
    sub_h = max(1, y_max - y_min)
    foot_xs = xs[ys >= max(y_min, y_max - max(6, int(sub_h * 0.035)))]
    if len(foot_xs) < 8:
        return canvas_u8
    fx_center = 0.5 * (float(np.percentile(foot_xs, 5)) + float(np.percentile(foot_xs, 95)))
    foot_span = max(float(w) * 0.08, float(np.percentile(foot_xs, 95)) - float(np.percentile(foot_xs, 5)))
    s_scale = min(1.0, 1000.0 / float(max(h, w)))
    sh, sw = max(64, int(round(h * s_scale))), max(64, int(round(w * s_scale)))
    yy, xx = np.ogrid[:sh, :sw]
    rx1, ry1 = foot_span * 0.52 * s_scale, max(3.0, sub_h * 0.009 * s_scale)
    d1 = ((xx - fx_center * s_scale) / max(rx1, 1.0)) ** 2 + ((yy - (y_max * s_scale + ry1 * 0.12)) / max(ry1, 1.0)) ** 2
    strength_s = np.exp(-d1 * 1.65).astype(np.float32) * (0.08 if pure_white else 0.16)
    strength = cv2.resize(strength_s, (w, h), interpolation=cv2.INTER_LINEAR) if s_scale < 1.0 else strength_s
    darkened = canvas_u8.astype(np.float32)
    darkened *= (1.0 - strength[:, :, None])
    return np.clip(np.round(darkened), 0, 255).astype(np.uint8)


def compose_studio_canvas(
    fg_rgb: np.ndarray,
    alpha_f32: np.ndarray,
    shadow_map: np.ndarray | None,
    out_w: int,
    out_h: int,
    bg_rgb: np.ndarray,
    pure_white: bool = False,
    preserve_exact_layout: bool = False,
    ref_profile: dict | None = None,
) -> np.ndarray:
    """
    在目标画布上渲染无缝商业背景（优先复刻参考图 2D 棚拍光影场）+ 物理还原原片真实鞋底接触影，
    并按参考图黄金留白规范精准排版合成高清前景，彻底消灭 1:1 硬灰条、白底灰斑与鞋底毛边。
    """
    src_h, src_w = fg_rgb.shape[:2]
    canvas = render_seamless_studio_backdrop(
        out_h,
        out_w,
        bg_rgb,
        pure_white=pure_white,
        ref_profile=None if pure_white else ref_profile,
    )

    if preserve_exact_layout and src_w == out_w and src_h == out_h:
        canvas = apply_real_or_soft_shadow(canvas, alpha_f32, shadow_map, pure_white=pure_white)
        a3 = alpha_f32[:, :, None]
        comp = fg_rgb.astype(np.float32) * a3 + canvas.astype(np.float32) * (1.0 - a3)
        return np.clip(np.round(comp), 0, 255).astype(np.uint8)

    ys, xs = np.where(alpha_f32 > 0.25)
    if len(ys) < 30:
        scale = min(out_w / float(src_w), out_h / float(src_h))
        nw, nh = max(1, int(round(src_w * scale))), max(1, int(round(src_h * scale)))
        interp = cv2.INTER_AREA if scale < 1.0 else cv2.INTER_CUBIC
        fg_r = cv2.resize(fg_rgb, (nw, nh), interpolation=interp)
        al_r = cv2.resize(alpha_f32, (nw, nh), interpolation=interp)
        x0, y0 = (out_w - nw) // 2, (out_h - nh) // 2
        sub_c = canvas[y0 : y0 + nh, x0 : x0 + nw].astype(np.float32)
        a3 = al_r[:, :, None]
        canvas[y0 : y0 + nh, x0 : x0 + nw] = np.clip(
            np.round(fg_r.astype(np.float32) * a3 + sub_c * (1.0 - a3)), 0, 255
        ).astype(np.uint8)
        return canvas

    # 前景主体紧凑框（同时保留脚底下方 5% 阴影延伸带，以便把真实接触影随人物等比无损迁移过去！）
    sub_h_raw = max(1, int(ys.max()) - int(ys.min()))
    sub_w_raw = max(1, int(xs.max()) - int(xs.min()))
    pad_top = max(6, int(round(sub_h_raw * 0.01)))
    pad_side = max(10, int(round(sub_w_raw * 0.08)))
    pad_bot = max(12, int(round(sub_h_raw * 0.055)))

    # 人物主体实际几何边界
    subj_y1, subj_y2 = int(ys.min()), int(ys.max())
    subj_x1, subj_x2 = int(xs.min()), int(xs.max())

    # 扩展裁剪框用于一并搬运脚底真实接触影
    ext_y1 = max(0, subj_y1 - pad_top)
    ext_y2 = min(src_h, subj_y2 + pad_bot)
    ext_x1 = max(0, subj_x1 - pad_side)
    ext_x2 = min(src_w, subj_x2 + pad_side)

    # 复用参考图拆解出来的头脚留白比例（若无参考图则采用商业默认留白）
    if ref_profile and ref_profile.get("enabled") and not pure_white:
        top_margin = float(ref_profile.get("top_margin", 0.085))
        bot_margin = float(ref_profile.get("bot_margin", 0.045))
        side_margin = float(ref_profile.get("side_margin", 0.045))
    else:
        top_margin = 0.070 if pure_white else 0.085
        bot_margin = 0.055 if pure_white else 0.045
        side_margin = 0.055 if pure_white else 0.045

    max_h = out_h * (1.0 - top_margin - bot_margin)
    max_w = out_w * (1.0 - 2.0 * side_margin)
    scale = min(max_w / float(sub_w_raw), max_h / float(sub_h_raw))
    interp = cv2.INTER_AREA if scale < 1.0 else cv2.INTER_CUBIC

    # 将主体实际位置精准锚定到目标画布的商业留白坐标
    subj_nw = max(1, int(round(sub_w_raw * scale)))
    subj_nh = max(1, int(round(sub_h_raw * scale)))
    target_subj_x = (out_w - subj_nw) // 2
    avail_h = max(0, out_h - subj_nh)
    target_subj_y = int(round(avail_h * (top_margin / max(top_margin + bot_margin, 1e-4))))
    target_subj_y = max(0, min(out_h - subj_nh, target_subj_y))

    # 换算扩展框（含脚底真实接触影）在目标画布上的精确坐标
    crop_fg = fg_rgb[ext_y1:ext_y2, ext_x1:ext_x2]
    crop_a = alpha_f32[ext_y1:ext_y2, ext_x1:ext_x2]
    crop_sh = shadow_map[ext_y1:ext_y2, ext_x1:ext_x2] if shadow_map is not None else None

    ew_r = max(1, int(round(crop_fg.shape[1] * scale)))
    eh_r = max(1, int(round(crop_fg.shape[0] * scale)))
    fg_r = cv2.resize(crop_fg, (ew_r, eh_r), interpolation=interp)
    al_r = np.clip(cv2.resize(crop_a, (ew_r, eh_r), interpolation=interp), 0.0, 1.0)
    sh_r = np.clip(cv2.resize(crop_sh, (ew_r, eh_r), interpolation=interp), 0.45, 1.0) if crop_sh is not None else None

    ox = target_subj_x - int(round((subj_x1 - ext_x1) * scale))
    oy = target_subj_y - int(round((subj_y1 - ext_y1) * scale))

    # 安全裁切到目标画布交集区域
    dst_x1 = max(0, ox)
    dst_y1 = max(0, oy)
    dst_x2 = min(out_w, ox + ew_r)
    dst_y2 = min(out_h, oy + eh_r)
    src_x1 = dst_x1 - ox
    src_y1 = dst_y1 - oy
    src_x2 = src_x1 + (dst_x2 - dst_x1)
    src_y2 = src_y1 + (dst_y2 - dst_y1)

    if dst_x2 > dst_x1 and dst_y2 > dst_y1:
        placed_a = np.zeros((out_h, out_w), dtype=np.float32)
        placed_a[dst_y1:dst_y2, dst_x1:dst_x2] = al_r[src_y1:src_y2, src_x1:src_x2]
        placed_sh = None
        if sh_r is not None:
            placed_sh = np.ones((out_h, out_w), dtype=np.float32)
            placed_sh[dst_y1:dst_y2, dst_x1:dst_x2] = sh_r[src_y1:src_y2, src_x1:src_x2]

        canvas = apply_real_or_soft_shadow(canvas, placed_a, placed_sh, pure_white=pure_white)

        sub_c = canvas[dst_y1:dst_y2, dst_x1:dst_x2].astype(np.float32)
        sub_fg = fg_r[src_y1:src_y2, src_x1:src_x2].astype(np.float32)
        a3 = al_r[src_y1:src_y2, src_x1:src_x2, None]
        canvas[dst_y1:dst_y2, dst_x1:dst_x2] = np.clip(np.round(sub_fg * a3 + sub_c * (1.0 - a3)), 0, 255).astype(np.uint8)

    return canvas


def soften_original_background_keep(rgb_u8: np.ndarray, alpha_f32: np.ndarray, is_studio: bool) -> np.ndarray:
    """keep 模式下对背景区域做温和去噪/去杂斑（仅柔化背景，绝不伤前景人物与服装一毫）。"""
    if alpha_f32 is None:
        return rgb_u8
    h, w = rgb_u8.shape[:2]
    scale = min(1.0, 720.0 / float(max(h, w)))
    sw, sh = max(48, int(round(w * scale))), max(48, int(round(h * scale)))
    small = cv2.resize(rgb_u8, (sw, sh), interpolation=cv2.INTER_AREA) if scale < 1.0 else rgb_u8
    if is_studio:
        bg_soft = cv2.GaussianBlur(small, (0, 0), sigmaX=max(8.0, min(sw, sh) * 0.028))
        strength = 0.70
    else:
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
    """户外实景 / 非换底模式下的智能比例适配（杜绝丑陋纯色硬竖条）。"""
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
    """无 AI 分割模型时的极端离线兜底白底。"""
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


def build_nondestructive_studio_master(
    raw_rgb: np.ndarray,
    fg_clean: np.ndarray,
    alpha_f32: np.ndarray,
    bg_rgb: np.ndarray,
    ref_profile: dict | None = None,
) -> tuple[np.ndarray, np.ndarray]:
    """
    核心无损棚拍融合（根治鞋底被抠融/缺口/锯齿）：
    1. 不再用抠图 Alpha 去硬切鞋底！在主体底部 16%（裤脚 + 鞋履 + 真实接地投影）构建物理光照保护罩；
    2. 估算原片扣除主体与鞋影后的干净背景场 raw_bg_full，构造物理光照比率迁移层
       ratio_layer = raw_rgb * clamp(target_bg / raw_bg_full, 0.55, 1.65)；
    3. 仅在保护罩内的浅灰干净地面区做选择性 5x5 中值去微尘（绝不碰暗色鞋底与裤脚一像素）；
    4. 远离脚部 100% 使用纯净无缝棚拍幕布 target_bg，鞋底及真实地影 100% 保留原相机原生像素，
       放大 400% 看鞋底依然刀锋锐利、零缺口零毛边！
    """
    h, w = raw_rgb.shape[:2]
    fh = 320
    fw = max(180, int(round(fh * w / float(max(1, h)))))
    small_rgb = cv2.resize(raw_rgb, (fw, fh), interpolation=cv2.INTER_AREA)
    small_a = cv2.resize(alpha_f32, (fw, fh), interpolation=cv2.INTER_AREA)

    # 1. 估算原片扣除主体与鞋底阴影后的平滑参考背景场 raw_bg_full
    fg_dil = cv2.dilate((small_a > 0.05).astype(np.uint8), cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (23, 23)))
    ys_s, xs_s = np.where(small_a > 0.35)
    if len(ys_s) > 20:
        fy_max = int(ys_s.max())
        fx_min, fx_max = int(xs_s.min()), int(xs_s.max())
        pad_x = max(10, int((fx_max - fx_min) * 0.28))
        cv2.rectangle(
            fg_dil,
            (max(0, fx_min - pad_x), max(0, fy_max - 10)),
            (min(fw - 1, fx_max + pad_x), min(fh - 1, fy_max + 18)),
            1,
            -1,
        )
    raw_bg_inp = cv2.inpaint(small_rgb, (fg_dil * 255).astype(np.uint8), inpaintRadius=14, flags=cv2.INPAINT_TELEA)
    raw_bg_smooth = cv2.GaussianBlur(raw_bg_inp.astype(np.float32), (0, 0), sigmaX=max(10.0, min(fw, fh) * 0.045))
    raw_bg_full = cv2.resize(raw_bg_smooth, (w, h), interpolation=cv2.INTER_CUBIC)

    # 2. 渲染与原片同尺寸的目标商业棚拍背景 target_bg
    target_bg = render_seamless_studio_backdrop(h, w, bg_rgb, pure_white=False, ref_profile=ref_profile).astype(np.float32)

    # 3. 物理光照比率迁移层（保留原生鞋底 + 原生真实接地投影）
    gain = np.clip(target_bg / np.maximum(raw_bg_full, 25.0), 0.55, 1.65)
    ratio_layer = np.clip(raw_rgb.astype(np.float32) * gain, 0.0, 255.0)

    # 4. 构建鞋底与接地投影柔顺保护罩 foot_preserve
    ys, xs = np.where(alpha_f32 > 0.35)
    if len(ys) < 40:
        a3 = alpha_f32[:, :, None]
        comp = np.clip(np.round(fg_clean.astype(np.float32) * a3 + target_bg * (1.0 - a3)), 0, 255).astype(np.uint8)
        return comp, np.zeros((h, w), dtype=np.float32)

    y_min, y_max = int(ys.min()), int(ys.max())
    sub_h = max(1, y_max - y_min)
    foot_start_y = y_min + int(sub_h * 0.84)

    # 在小分辨率构建鞋底保护罩再平滑放大
    foot_seed_s = ((small_a > 0.20) & (np.arange(fh)[:, None] >= int(foot_start_y * fh / float(h)))).astype(np.uint8)
    fs_inner = cv2.dilate(foot_seed_s, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (15, 15)))
    kernel_dn = np.zeros((21, 21), np.uint8)
    kernel_dn[10:, 4:17] = 1
    fs_shadow = cv2.dilate(fs_inner, kernel_dn)
    foot_preserve_s = cv2.GaussianBlur(fs_shadow.astype(np.float32), (0, 0), sigmaX=7.0)
    foot_preserve = np.clip(cv2.resize(foot_preserve_s, (w, h), interpolation=cv2.INTER_LINEAR) * 1.15, 0.0, 1.0)

    # 5. 对保护罩内“干净浅灰地面”做选择性中值滤波抹除微尘黑点（绝不触碰暗色鞋底或裤脚）
    bot_y1 = max(0, foot_start_y - 16)
    bot_y2 = min(h, y_max + max(40, int(sub_h * 0.12)))
    if bot_y2 > bot_y1 + 8:
        sub_ratio_u8 = np.round(ratio_layer[bot_y1:bot_y2]).astype(np.uint8)
        sub_a = alpha_f32[bot_y1:bot_y2]
        sub_tbg_lum = target_bg[bot_y1:bot_y2].mean(axis=2)
        sub_rat_lum = sub_ratio_u8.astype(np.float32).mean(axis=2)
        # 仅在明显不属于前景且亮度接近干净地面的浅灰区去微小黑点（如地灰/鞋印碎点）
        dust_clean = cv2.medianBlur(sub_ratio_u8, 5).astype(np.float32)
        # 如果中值滤波结果比原像素亮且位于干净地面区，则柔和抹平该微尘点
        dust_mask = (
            (sub_a < 0.06)
            & (sub_rat_lum > sub_tbg_lum * 0.66)
            & ((dust_clean.mean(axis=2) - sub_rat_lum) > 4.0)
        ).astype(np.float32)
        dust_mask = cv2.GaussianBlur(dust_mask, (0, 0), sigmaX=1.2)[:, :, None]
        ratio_layer[bot_y1:bot_y2] = ratio_layer[bot_y1:bot_y2] * (1.0 - dust_mask) + dust_clean * dust_mask

    # 6. 合并背景层（远离脚底=丝滑 target_bg；脚底保护罩=无损原生鞋底与真实地影）
    bg_with_real_foot = target_bg * (1.0 - foot_preserve[:, :, None]) + ratio_layer * foot_preserve[:, :, None]

    # 7. 上半身（头发/羽绒服/包包）精细混合，鞋底保护区内仅确信内部叠加调色前景，过渡边交给原片无损像素
    solid_core = np.clip((alpha_f32 - 0.55) / 0.35, 0.0, 1.0)
    eff_alpha = alpha_f32 * (1.0 - foot_preserve) + solid_core * foot_preserve
    a3 = eff_alpha[:, :, None]
    master = np.clip(np.round(fg_clean.astype(np.float32) * a3 + bg_with_real_foot * (1.0 - a3)), 0, 255).astype(np.uint8)
    return master, foot_preserve


def place_nondestructive_master_on_canvas(
    master_rgb: np.ndarray,
    alpha_f32: np.ndarray,
    foot_preserve: np.ndarray,
    out_w: int,
    out_h: int,
    bg_rgb: np.ndarray,
    ref_profile: dict | None = None,
) -> np.ndarray:
    """
    将已完成无损鞋底融合的棚拍母版精准排版到目标 3:4 / 1:1 满幅无缝画布：
    - 1:1 主图左右满幅无缝延展，0 硬灰条；
    - 3:4 详情图精准复刻参考图头顶与脚底黄金留白；
    - 人物与鞋底保护罩内 100% 完整保留原生无损像素，四周通过宽羽化 + 边缘亮度微对齐实现 0 接缝融合！
    """
    src_h, src_w = master_rgb.shape[:2]
    canvas = render_seamless_studio_backdrop(out_h, out_w, bg_rgb, pure_white=False, ref_profile=ref_profile)

    ys, xs = np.where(alpha_f32 > 0.25)
    if len(ys) < 30:
        return cv2.resize(master_rgb, (out_w, out_h), interpolation=cv2.INTER_AREA)

    subj_y1, subj_y2 = int(ys.min()), int(ys.max())
    subj_x1, subj_x2 = int(xs.min()), int(xs.max())
    sub_h_raw = max(1, subj_y2 - subj_y1)
    sub_w_raw = max(1, subj_x2 - subj_x1)

    if ref_profile and ref_profile.get("enabled"):
        top_margin = float(ref_profile.get("top_margin", 0.085))
        bot_margin = float(ref_profile.get("bot_margin", 0.045))
        side_margin = float(ref_profile.get("side_margin", 0.045))
    else:
        top_margin, bot_margin, side_margin = 0.085, 0.045, 0.045

    max_h = out_h * (1.0 - top_margin - bot_margin)
    max_w = out_w * (1.0 - 2.0 * side_margin)
    scale = min(max_w / float(sub_w_raw), max_h / float(sub_h_raw))
    interp = cv2.INTER_AREA if scale < 1.0 else cv2.INTER_CUBIC

    subj_nw = max(1, int(round(sub_w_raw * scale)))
    subj_nh = max(1, int(round(sub_h_raw * scale)))
    target_subj_x = (out_w - subj_nw) // 2
    avail_h = max(0, out_h - subj_nh)
    target_subj_y = int(round(avail_h * (top_margin / max(top_margin + bot_margin, 1e-4))))
    target_subj_y = max(0, min(out_h - subj_nh, target_subj_y))

    # 扩展裁剪框包含主体 + 完整脚底真实投影 + 宽羽化边缘带
    pad_top = max(24, int(round(sub_h_raw * 0.04)))
    pad_side = max(40, int(round(sub_w_raw * 0.14)))
    pad_bot = max(36, int(round(sub_h_raw * 0.085)))
    ext_y1 = max(0, subj_y1 - pad_top)
    ext_y2 = min(src_h, subj_y2 + pad_bot)
    ext_x1 = max(0, subj_x1 - pad_side)
    ext_x2 = min(src_w, subj_x2 + pad_side)

    crop_master = master_rgb[ext_y1:ext_y2, ext_x1:ext_x2]
    crop_a = alpha_f32[ext_y1:ext_y2, ext_x1:ext_x2]
    crop_fp = foot_preserve[ext_y1:ext_y2, ext_x1:ext_x2]

    ew_r = max(1, int(round(crop_master.shape[1] * scale)))
    eh_r = max(1, int(round(crop_master.shape[0] * scale)))
    m_r = cv2.resize(crop_master, (ew_r, eh_r), interpolation=interp).astype(np.float32)
    a_r = np.clip(cv2.resize(crop_a, (ew_r, eh_r), interpolation=interp), 0.0, 1.0)
    fp_r = np.clip(cv2.resize(crop_fp, (ew_r, eh_r), interpolation=interp), 0.0, 1.0)

    ox = target_subj_x - int(round((subj_x1 - ext_x1) * scale))
    oy = target_subj_y - int(round((subj_y1 - ext_y1) * scale))

    dst_x1 = max(0, ox)
    dst_y1 = max(0, oy)
    dst_x2 = min(out_w, ox + ew_r)
    dst_y2 = min(out_h, oy + eh_r)
    src_x1 = dst_x1 - ox
    src_y1 = dst_y1 - oy
    src_x2 = src_x1 + (dst_x2 - dst_x1)
    src_y2 = src_y1 + (dst_y2 - dst_y1)

    if dst_x2 > dst_x1 and dst_y2 > dst_y1:
        sub_m = m_r[src_y1:src_y2, src_x1:src_x2]
        sub_a = a_r[src_y1:src_y2, src_x1:src_x2]
        sub_fp = fp_r[src_y1:src_y2, src_x1:src_x2]
        sub_c = canvas[dst_y1:dst_y2, dst_x1:dst_x2].astype(np.float32)

        # 构造融合蒙版：人物主体与脚底保护罩 100% 保持原样，外圈自然柔顺淡出至目标画布
        # 同时在贴片最外边界强制平滑归零，绝不产生任何矩形边界线！
        blend_mask = np.maximum(sub_a, sub_fp)
        rh_s, rw_s = blend_mask.shape[:2]
        edge_f = max(10, min(32, min(rh_s, rw_s) // 16))
        win = np.ones((rh_s, rw_s), dtype=np.float32)
        ramp = np.linspace(0.0, 1.0, edge_f, dtype=np.float32)
        if dst_x1 > 0:
            win[:, :edge_f] *= ramp[None, :]
        if dst_x2 < out_w:
            win[:, -edge_f:] *= ramp[::-1][None, :]
        if dst_y1 > 0:
            win[:edge_f, :] *= ramp[:, None]
        if dst_y2 < out_h:
            win[-edge_f:, :] *= ramp[::-1, None]
        # 只对背景过渡区（非人物核心）施加边界渐隐，人物像素始终 100% 保真
        blend_mask = np.maximum(sub_a, blend_mask * win)

        # 对脚底外圈背景带做极微量的局部底色对齐，抵消上下微移带来的 1~3 级地面亮度差
        ring = (sub_fp > 0.08) & (sub_fp < 0.70) & (sub_a < 0.05)
        if int(ring.sum()) > 80:
            diff_med = np.median(sub_c[ring] - sub_m[ring], axis=0).astype(np.float32)
            diff_med = np.clip(diff_med, -12.0, 12.0)
            bg_shift_w = (1.0 - sub_a)[:, :, None] * sub_fp[:, :, None]
            sub_m = np.clip(sub_m + diff_med.reshape((1, 1, 3)) * bg_shift_w, 0.0, 255.0)

        b3 = np.clip(blend_mask, 0.0, 1.0)[:, :, None]
        canvas[dst_y1:dst_y2, dst_x1:dst_x2] = np.clip(np.round(sub_m * b3 + sub_c * (1.0 - b3)), 0, 255).astype(np.uint8)

    return canvas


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
    ref_profile: dict | None,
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

    # 1. 本地 AI 人像/商品分割 + 服装/鞋底刀锋级边缘精修
    alpha = predict_foreground_alpha(rgb, model_path, ort_threads=ort_threads)
    used_ai = alpha is not None

    # 2. 背景特征分析与原片真实鞋底接触影物理提取
    bg_info = (
        analyze_backdrop(rgb, alpha)
        if alpha is not None
        else {"is_studio": False, "bg_rgb": np.array([168.0, 166.0, 170.0], dtype=np.float32)}
    )
    is_studio = bool(bg_info.get("is_studio", False))
    bg_rgb = bg_info["bg_rgb"]
    shadow_map = extract_real_ground_shadow_map(rgb, alpha) if (alpha is not None and is_studio) else None

    # 3. 商业级前景主体精修（融合参考图配对影调/肤色校准 + 严守服装原色 + 保纹去褶）
    retouched_raw = retouch_foreground_commercial(rgb, alpha, params, ref_profile=ref_profile)

    # 紧致边缘色彩去溢（避免灰边又不糊实心鞋底与牛仔裤脚）
    fg_clean = decontaminate_foreground_edges(retouched_raw, alpha) if alpha is not None else retouched_raw

    # 若参考图提供了商业棚拍 2D 背景场，且当前图也是棚拍原片（或明确要求 reference_guided / clean_light），启用商业无缝棚拍重构
    ref_forces_studio = bool(
        ref_profile
        and ref_profile.get("enabled")
        and ref_profile.get("backdrop_field") is not None
        and str(params.get("referenceMode") or "auto") == "reference_guided"
    )
    use_seamless_studio = alpha is not None and (
        bg_mode == "pure_white"
        or (bg_mode == "clean_light" and is_studio)
        or (ref_forces_studio and bg_mode != "keep")
    )
    studio_pure_white = bg_mode == "pure_white"

    kept_scene_img = (
        soften_original_background_keep(retouched_raw, alpha, is_studio=is_studio)
        if not use_seamless_studio
        else retouched_raw
    )

    # 棚拍非纯白模式：构建“无损鞋底物理光照融合母版”（零鞋底缺口 + 地面微尘去点）
    use_nondestructive_studio = bool(
        alpha is not None
        and not studio_pure_white
        and (use_seamless_studio or (is_studio and "1:1" in outputs_spec))
    )
    studio_master_rgb: np.ndarray | None = None
    studio_foot_preserve: np.ndarray | None = None
    if use_nondestructive_studio and alpha is not None:
        studio_master_rgb, studio_foot_preserve = build_nondestructive_studio_master(
            rgb,
            fg_clean,
            alpha,
            bg_rgb=bg_rgb,
            ref_profile=ref_profile,
        )

    stem = src.stem
    primary_preview_rgb = None
    primary_preview_name = ""
    item_outputs: list[dict] = []

    for kind in outputs_spec:
        if kind == "original":
            out_file = output_dir / "高清精修原寸" / f"{stem}_精修.jpg"
            if use_seamless_studio and studio_master_rgb is not None:
                out_img = studio_master_rgb
            elif use_seamless_studio and alpha is not None:
                out_img = compose_studio_canvas(
                    fg_clean,
                    alpha,
                    shadow_map,
                    out_w=rgb.shape[1],
                    out_h=rgb.shape[0],
                    bg_rgb=bg_rgb,
                    pure_white=studio_pure_white,
                    preserve_exact_layout=True,
                    ref_profile=ref_profile,
                )
            else:
                out_img = kept_scene_img
        elif kind == "1:1":
            out_file = output_dir / "1比1主图" / f"{stem}_1x1.jpg"
            if (use_seamless_studio or is_studio) and studio_master_rgb is not None and studio_foot_preserve is not None and alpha is not None:
                out_img = place_nondestructive_master_on_canvas(
                    studio_master_rgb,
                    alpha,
                    studio_foot_preserve,
                    out_w=target_size,
                    out_h=target_size,
                    bg_rgb=bg_rgb,
                    ref_profile=ref_profile,
                )
            elif use_seamless_studio and alpha is not None:
                out_img = compose_studio_canvas(
                    fg_clean,
                    alpha,
                    shadow_map,
                    out_w=target_size,
                    out_h=target_size,
                    bg_rgb=bg_rgb,
                    pure_white=studio_pure_white,
                    preserve_exact_layout=False,
                    ref_profile=ref_profile,
                )
            else:
                out_img = fit_canvas_real_scene(kept_scene_img, alpha, target_size, target_size)
        elif kind == "3:4":
            out_w = int(round(target_size * 0.75))
            out_file = output_dir / "3比4详情图" / f"{stem}_3x4.jpg"
            if use_seamless_studio and studio_master_rgb is not None and studio_foot_preserve is not None and alpha is not None:
                out_img = place_nondestructive_master_on_canvas(
                    studio_master_rgb,
                    alpha,
                    studio_foot_preserve,
                    out_w=out_w,
                    out_h=target_size,
                    bg_rgb=bg_rgb,
                    ref_profile=ref_profile,
                )
            elif use_seamless_studio and alpha is not None:
                out_img = compose_studio_canvas(
                    fg_clean,
                    alpha,
                    shadow_map,
                    out_w=out_w,
                    out_h=target_size,
                    bg_rgb=bg_rgb,
                    pure_white=studio_pure_white,
                    preserve_exact_layout=False,
                    ref_profile=ref_profile,
                )
            else:
                out_img = fit_canvas_real_scene(kept_scene_img, alpha, out_w, target_size)
        elif kind == "white_bg":
            out_file = output_dir / "白底图" / f"{stem}_白底.jpg"
            if alpha is not None:
                out_img = compose_studio_canvas(
                    fg_clean,
                    alpha,
                    shadow_map,
                    out_w=target_size,
                    out_h=target_size,
                    bg_rgb=bg_rgb,
                    pure_white=True,
                    preserve_exact_layout=False,
                    ref_profile=None,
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


def process_ai_refined_single_image(
    idx: int,
    src: Path,
    ai_refined_path: Path,
    params: dict,
    model_path: Path | None,
    ort_threads: int,
    ref_profile: dict | None,
    output_dir: Path,
    preview_dir: Path,
    outputs_spec: list[str],
    target_size: int,
    max_file_kb: int,
    need_preview: bool,
) -> tuple[int, list[dict], dict | None, bool]:
    """
    引擎 2 阶段 3：读取云端 AI 深度精修成品作为母图，保存原寸并衍生 3:4 / 1:1 / 白底全规格。
    - 同比例直接保真缩放导出，不重复二次损毁画质；
    - 跨比例（如 3:4 AI 精修图扩成 1:1 主图）通过无损鞋底物理融合满幅无缝延展；
    - 白底图通过本地 RMBG-1.4 高精度分割导出纯净 #FFFFFF 白底。
    """
    ai_rgb, orig_w, orig_h = load_rgb_image(ai_refined_path, max_working_dim=None)
    need_alpha = any(k in ("white_bg", "1:1", "3:4") for k in outputs_spec)
    alpha = predict_foreground_alpha(ai_rgb, model_path, ort_threads=ort_threads) if need_alpha else None
    used_ai_mat = alpha is not None
    bg_info = (
        analyze_backdrop(ai_rgb, alpha)
        if alpha is not None
        else {"is_studio": True, "bg_rgb": np.array([168.0, 166.0, 170.0], dtype=np.float32)}
    )
    is_studio = bool(bg_info.get("is_studio", True))
    bg_rgb = bg_info["bg_rgb"]
    shadow_map = extract_real_ground_shadow_map(ai_rgb, alpha) if (alpha is not None and is_studio) else None
    fg_clean = decontaminate_foreground_edges(ai_rgb, alpha) if alpha is not None else ai_rgb

    stem = src.stem
    primary_preview_rgb = None
    primary_preview_name = ""
    item_outputs: list[dict] = []

    for kind in outputs_spec:
        if kind == "original":
            out_file = output_dir / "高清精修原寸" / f"{stem}_AI精修.jpg"
            out_img = ai_rgb
        elif kind == "3:4":
            out_w = int(round(target_size * 0.75))
            out_file = output_dir / "3比4详情图" / f"{stem}_3x4.jpg"
            src_ratio = ai_rgb.shape[1] / float(max(1, ai_rgb.shape[0]))
            dst_ratio = out_w / float(max(1, target_size))
            if abs(src_ratio - dst_ratio) / max(dst_ratio, 1e-4) <= 0.08:
                out_img = fit_canvas_real_scene(ai_rgb, alpha, out_w, target_size)
            elif alpha is not None and is_studio:
                master_rgb, fp = build_nondestructive_studio_master(ai_rgb, fg_clean, alpha, bg_rgb=bg_rgb, ref_profile=ref_profile)
                out_img = place_nondestructive_master_on_canvas(master_rgb, alpha, fp, out_w, target_size, bg_rgb=bg_rgb, ref_profile=ref_profile)
            else:
                out_img = fit_canvas_real_scene(ai_rgb, alpha, out_w, target_size)
        elif kind == "1:1":
            out_file = output_dir / "1比1主图" / f"{stem}_1x1.jpg"
            src_ratio = ai_rgb.shape[1] / float(max(1, ai_rgb.shape[0]))
            if abs(src_ratio - 1.0) <= 0.08:
                out_img = fit_canvas_real_scene(ai_rgb, alpha, target_size, target_size)
            elif alpha is not None and is_studio:
                master_rgb, fp = build_nondestructive_studio_master(ai_rgb, fg_clean, alpha, bg_rgb=bg_rgb, ref_profile=ref_profile)
                out_img = place_nondestructive_master_on_canvas(master_rgb, alpha, fp, target_size, target_size, bg_rgb=bg_rgb, ref_profile=ref_profile)
            else:
                out_img = fit_canvas_real_scene(ai_rgb, alpha, target_size, target_size)
        elif kind == "white_bg":
            out_file = output_dir / "白底图" / f"{stem}_白底.jpg"
            if alpha is not None:
                out_img = compose_studio_canvas(
                    fg_clean,
                    alpha,
                    shadow_map,
                    out_w=target_size,
                    out_h=target_size,
                    bg_rgb=bg_rgb,
                    pure_white=True,
                    preserve_exact_layout=False,
                    ref_profile=None,
                )
            else:
                out_img = fit_canvas_real_scene(fallback_clean_white_no_ai(ai_rgb), None, target_size, target_size)
        else:
            continue

        kb_limit = 0 if kind == "original" else max_file_kb
        written_bytes = save_jpeg_rgb(out_img, out_file, quality=94, max_file_kb=kb_limit)
        item_outputs.append(
            {
                "kind": kind,
                "source": src.name,
                "refinedBy": "ai_cloud",
                "outputPath": str(out_file),
                "width": int(out_img.shape[1]),
                "height": int(out_img.shape[0]),
                "bytes": written_bytes,
            }
        )
        if primary_preview_rgb is None or kind in ("3:4", "1:1", "original"):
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
            "originalBytes": ai_refined_path.stat().st_size,
        }

    return idx, item_outputs, preview_item, used_ai_mat


def run_prepare_sources_stage(
    started: float,
    config: dict,
    params: dict,
    sources: list[Path],
    ref_path: Path | None,
    preview_dir: Path,
    manifest_path: Path,
    model_path: Path | None,
    has_ai: bool,
) -> None:
    """
    引擎 2 阶段 1：为云端 AI 深度精修准备高保真待修原片与参考标杆图（长边 <= 1600px JPEG），
    同时产出参考拆解报告，经由预览通道并发回传服务端，供云端生图编辑模型逐张精修。
    """
    max_ai_images = max(1, min(20, int(params.get("maxAiImages", 12) or 12)))
    selected = sources[:max_ai_images]
    previews: list[dict] = []
    prepared_sources: list[dict] = []
    prepared_ref: dict | None = None

    ref_profile: dict | None = None
    if has_ai and ref_path is not None:
        paired_raw = find_paired_raw_for_reference(ref_path, selected)
        report_progress(15, f"正在拆解参考标杆图：{ref_path.name}")
        ref_profile = deconstruct_reference_image(ref_path, paired_raw, model_path, ort_threads=6)

    # 若存在本机目录内参考图（而非网页已上传的），一并打包上传供云端生图模型作为风格参考图
    cfg_ref_str = str(config.get("referenceImagePath") or "").strip()
    if ref_path is not None and (not cfg_ref_str or Path(cfg_ref_str).resolve() != ref_path.resolve()):
        ref_rgb, r_ow, r_oh = load_rgb_image(ref_path, max_working_dim=1400)
        ref_fname = f"airef_00_{safe_preview_stem(ref_path.stem)}.jpg"
        ref_out = preview_dir / ref_fname
        save_jpeg_rgb(ref_rgb, ref_out, quality=90, max_file_kb=900)
        previews.append(
            {
                "previewPath": str(ref_out),
                "fileName": ref_fname,
                "originalName": f"__AI_REF__:{ref_path.name}"[:180],
                "width": r_ow,
                "height": r_oh,
                "originalBytes": ref_path.stat().st_size,
            }
        )
        prepared_ref = {"sourceName": ref_path.name, "previewFileName": ref_fname}

    total = len(selected)
    for idx, src in enumerate(selected):
        rgb, ow, oh = load_rgb_image(src, max_working_dim=1600)
        fname = f"aisrc_{idx + 1:02d}_{safe_preview_stem(src.stem)}.jpg"
        out_p = preview_dir / fname
        save_jpeg_rgb(rgb, out_p, quality=92, max_file_kb=1200)
        previews.append(
            {
                "previewPath": str(out_p),
                "fileName": fname,
                "originalName": f"__AI_SRC__:{src.name}"[:180],
                "width": ow,
                "height": oh,
                "originalBytes": src.stat().st_size,
            }
        )
        prepared_sources.append(
            {
                "sourceName": src.name,
                "previewFileName": fname,
                "width": ow,
                "height": oh,
            }
        )
        pct = 20 + int(((idx + 1) / max(1, total)) * 70)
        report_progress(pct, f"已采集待 AI 深度精修原片 {idx + 1}/{total} 张：{src.name}")

    elapsed = round(max(0.01, time.time() - started), 2)
    manifest: dict = {
        "localOutputDir": str(Path(params["inputDir"])),
        "sourceCount": total,
        "totalDetectedCount": len(sources),
        "outputCount": len(prepared_sources),
        "aiStage": "prepare_sources",
        "aiPreparedSources": prepared_sources,
        "previews": previews,
        "outputs": [],
        "durationSec": elapsed,
        "note": str(params.get("note") or ""),
    }
    if prepared_ref:
        manifest["aiPreparedReference"] = prepared_ref
    if ref_profile and ref_profile.get("enabled") and ref_profile.get("summary"):
        manifest["referenceAnalysis"] = ref_profile["summary"]

    manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")
    report_progress(95, f"原片采集完成（{total} 张），准备送往云端 AI 精修模型")


def choose_parallel_config(total_images: int, has_ai_model: bool) -> tuple[int, int]:
    """协调外层图片并发路数与 ONNX 算子线程数，避免线程池争抢。"""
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

    report_progress(5, "正在扫描本机输入文件夹并识别参考标杆图")
    sources, ref_path = resolve_reference_and_sources(input_dir, config, params)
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
    ai_stage = str(params.get("aiStage") or "").strip().lower()

    if ai_stage == "prepare_sources":
        run_prepare_sources_stage(started, config, params, sources, ref_path, preview_dir, manifest_path, model_path, has_ai)
        return

    # 阶段 3（finalize_ai_outputs）：读取桌面端流式下载回本机的 AI 精修成品映射
    ai_refined_map_raw = config.get("aiRefinedMap") or {}
    ai_refined_map: dict[str, Path] = {}
    if isinstance(ai_refined_map_raw, dict):
        for k, v in ai_refined_map_raw.items():
            if isinstance(k, str) and isinstance(v, str) and Path(v).is_file():
                ai_refined_map[k] = Path(v)

    total = len(sources)
    workers, ort_threads = choose_parallel_config(total, has_ai)
    if workers > 1:
        try:
            cv2.setNumThreads(max(1, (os.cpu_count() or 4) // workers))
        except Exception:
            pass

    if has_ai:
        report_progress(7, "正在预热本地 AI 高精度分割与边缘精修引擎 (RMBG-1.4)")
        get_rmbg_session(model_path, threads=ort_threads)

    # 参考拆解阶段（若存在参考标杆图）
    ref_profile: dict | None = None
    if has_ai and ref_path is not None:
        paired_raw = find_paired_raw_for_reference(ref_path, sources)
        pair_hint = f"（命中原片 {paired_raw.name} 配对精准校准）" if paired_raw else ""
        report_progress(9, f"正在拆解参考标杆图：{ref_path.name}{pair_hint}")
        ref_profile = deconstruct_reference_image(ref_path, paired_raw, model_path, ort_threads=max(4, ort_threads))

    if ai_stage == "finalize_ai_outputs" and ai_refined_map:
        mode_desc = f"AI 大模型深度精修落盘与多规格引擎（命中 {len(ai_refined_map)}/{total} 张 AI 成品，{workers} 路并行）"
    elif ref_profile and ref_profile.get("enabled") and ref_path is not None:
        mode_desc = f"本机无损参考拆解精修引擎（标杆：{ref_path.name}，{workers} 路并行）"
    elif has_ai:
        mode_desc = f"本机无损 AI 商业精修引擎（{workers} 路并行）"
    else:
        mode_desc = f"{workers} 核精修引擎"
    report_progress(12, f"已启动{mode_desc}（共 {total} 张原片）")

    ordered_results: list[tuple[list[dict], dict | None] | None] = [None] * total
    completed_count = 0
    ai_used_any = False

    with concurrent.futures.ThreadPoolExecutor(max_workers=workers) as pool:
        future_map = {}
        for idx, src in enumerate(sources):
            refined_file = ai_refined_map.get(src.name) if ai_stage == "finalize_ai_outputs" else None
            if refined_file is not None and refined_file.is_file():
                fut = pool.submit(
                    process_ai_refined_single_image,
                    idx,
                    src,
                    refined_file,
                    params,
                    model_path,
                    ort_threads,
                    ref_profile,
                    output_dir,
                    preview_dir,
                    outputs_spec,
                    target_size,
                    max_file_kb,
                    idx < max_preview,
                )
            else:
                fut = pool.submit(
                    process_single_image,
                    idx,
                    src,
                    params,
                    model_path,
                    ort_threads,
                    ref_profile,
                    output_dir,
                    preview_dir,
                    outputs_spec,
                    target_size,
                    max_working_dim,
                    max_file_kb,
                    idx < max_preview,
                )
            future_map[fut] = src
        for fut in concurrent.futures.as_completed(future_map):
            src = future_map[fut]
            idx, item_outputs, preview_item, used_ai = fut.result()
            if used_ai:
                ai_used_any = True
            ordered_results[idx] = (item_outputs, preview_item)
            completed_count += 1
            pct = 14 + int((completed_count / total) * 78)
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
    manifest: dict = {
        "localOutputDir": str(output_dir),
        "sourceCount": total,
        "outputCount": len(written_outputs),
        "parallelWorkers": workers,
        "avgMsPerImage": avg_ms,
        "maxFileKb": max_file_kb,
        "aiMattingEnabled": ai_used_any,
        "aiCloudRefinedCount": len(ai_refined_map),
        "outputs": written_outputs,
        "previews": previews,
        "durationSec": duration,
        "note": str(params.get("note") or ""),
    }
    if ref_profile and ref_profile.get("enabled") and ref_profile.get("summary"):
        manifest["referenceAnalysis"] = ref_profile["summary"]

    manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")
    report_progress(95, f"本机商业精修完成（{len(written_outputs)} 张，耗时 {duration}s），准备回传预览图")


def main() -> None:
    parser = argparse.ArgumentParser(description="小序受控本机商业级批量精修与参考拆解引擎")
    parser.add_argument("--config", required=True, help="JSON 配置文件路径")
    args = parser.parse_args()
    run(Path(args.config))


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        print(f"ERROR {exc}", file=sys.stderr, flush=True)
        sys.exit(1)
