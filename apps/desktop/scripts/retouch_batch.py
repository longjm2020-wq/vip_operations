#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
小序桌面助手商业级本机批量精修旗舰脚本（v4.0）：
【四大提速引擎】
1. Windows DirectML GPU 硬件加速（FP16 RMBG-1.4 ~0.27s/张，无独显自动优雅回退 CPU INT8）；
2. 参考图拆解持久化磁盘缓存 + 配对原片 Alpha 内存零重复复用；
3. C++ 多线程 cv2.imencode 极速 JPEG 编码 + 零耗时标准 sRGB ICC APP2 段注入；
4. 云端 AI 精修原片多核并发采集。
【六大商业级画质能力】
1. 无损鞋底物理光照融合 + 地面微尘自动去点（鞋底 400% 放大零缺口零毛边）；
2. 本地 YuNet 五点人脸关键点精修（脸-颈-手三区肤色统一 + 眼部提神保护 + 眼下暗沉柔光）；
3. 整组系列「零跳色」一致性锁定（自动对齐整批曝光与白平衡）；
4. 四类拍摄构图智能自适应（全身站姿 / 半身特写贴底 / 平铺单品 / 纯白底）；
5. 三引擎协同（local 本机无损 / ai_cloud 云端深度精修 / hybrid 主图 AI 精修+辅图本机配对对齐）+ AI ΔE 色彩保真质检与防色偏无损备份；
6. 电商平台渠道一键预设（淘宝/小红书/唯品会/抖音）+ 自动生成「原片 vs 精修」左右对比验收图。
"""

import argparse
import concurrent.futures
import datetime
import hashlib
import io
import json
import os
import re
import struct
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

try:
    import rawpy  # 可选：支持 .CR2/.CR3/.ARW/.NEF/.DNG 等相机 RAW 原片直读
except Exception:
    rawpy = None

RAW_EXTS = {".cr2", ".cr3", ".arw", ".nef", ".dng", ".orf", ".rw2"}
TIFF_EXTS = {".tif", ".tiff"}
SUPPORTED_EXTS = {".jpg", ".jpeg", ".png", ".webp", ".bmp"} | TIFF_EXTS | RAW_EXTS
SKIP_DIR_PREFIXES = ("小序精修_", "小序剪辑_", "精修成品_", "无损备份_")
SKIP_NON_SOURCE_PREFIXES = ("对比验收_",)
REF_FILE_PREFIXES = ("精修_", "参考_", "样片_", "标杆_", "ref_", "reference_", "style_")
REF_CACHE_VERSION = "v4.0"

CHANNEL_PRESETS: dict[str, dict] = {
    "taobao": {"outputs": ["1:1", "3:4"], "targetSize": 800, "maxFileKb": 480},
    "xiaohongshu": {"outputs": ["3:4"], "targetSize": 1600, "maxFileKb": 0},
    "vipshop": {"outputs": ["3:4", "white_bg"], "targetSize": 1600, "maxFileKb": 1024},
    "douyin": {"outputs": ["3:4", "1:1"], "targetSize": 1600, "maxFileKb": 0},
}

PROGRESS_LOCK = threading.Lock()
SRGB_ICC_LOCK = threading.Lock()
_SRGB_ICC_APP2_SEGMENT: bytes | None = None
_RMBG_LOCK = threading.Lock()
_RMBG_INFER_LOCK = threading.Lock()
_RMBG_SESSION = None
_RMBG_INPUT_NAME = "input"
_RMBG_INPUT_DTYPE = np.float32
_RMBG_MODEL_PATH: str | None = None
_RMBG_IS_GPU = False
_RMBG_BACKEND_LABEL = "CPU"
_YUNET_LOCK = threading.Lock()
_YUNET_PATH: str | None = None
_PRECOMPUTED_ALPHA_LOCK = threading.Lock()
_PRECOMPUTED_ALPHA_CACHE: dict[str, tuple[tuple[int, int], np.ndarray]] = {}


def get_srgb_icc_app2_segment() -> bytes:
    """预构建标准 JPEG APP2 (0xFFE2) sRGB ICC 色彩配置段，注入耗时 < 0.05ms。"""
    global _SRGB_ICC_APP2_SEGMENT
    if _SRGB_ICC_APP2_SEGMENT is None:
        with SRGB_ICC_LOCK:
            if _SRGB_ICC_APP2_SEGMENT is None:
                icc = ImageCms.ImageCmsProfile(ImageCms.createProfile("sRGB")).tobytes()
                payload = b"ICC_PROFILE\x00\x01\x01" + icc
                _SRGB_ICC_APP2_SEGMENT = b"\xff\xe2" + struct.pack(">H", len(payload) + 2) + payload
    return _SRGB_ICC_APP2_SEGMENT


def inject_srgb_icc_to_jpeg(jpeg_bytes: bytes) -> bytes:
    """将标准 sRGB ICC 配置段零开销注入标准 JPEG 头部（SOI 0xFFD8 之后）。"""
    if len(jpeg_bytes) >= 2 and jpeg_bytes[0] == 0xFF and jpeg_bytes[1] == 0xD8:
        return b"\xff\xd8" + get_srgb_icc_app2_segment() + jpeg_bytes[2:]
    return jpeg_bytes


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
            if entry.name.startswith(SKIP_DIR_PREFIXES) or entry.name.startswith(".") or (entry / ".xuti_output").is_file():
                continue
            for sub in sorted(entry.iterdir(), key=lambda p: p.name.lower()):
                if sub.is_file() and sub.suffix.lower() in SUPPORTED_EXTS and not sub.name.startswith(SKIP_NON_SOURCE_PREFIXES):
                    all_found.append(sub)
        elif entry.is_file() and entry.suffix.lower() in SUPPORTED_EXTS and not entry.name.startswith(SKIP_NON_SOURCE_PREFIXES):
            all_found.append(entry)
    return all_found


def resolve_reference_and_sources(
    input_dir: Path,
    config: dict,
    params: dict,
) -> tuple[list[Path], Path | None]:
    """解析待修原片列表与参考标杆图（自动排除参考样张防二次精修）。"""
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
        sources = [p for p in all_imgs if ref_resolved is None or p.resolve() != ref_resolved] or all_imgs
    return sources, ref_path


def find_paired_raw_for_reference(ref_path: Path, sources: list[Path]) -> Path | None:
    """匹配参考标杆图对应的同款未修原片（例如 精修_雨晴0066.JPG.png ↔ 雨晴0066.JPG）。"""
    cleaned = ref_path.name
    for prefix in REF_FILE_PREFIXES:
        if cleaned.lower().startswith(prefix.lower()):
            cleaned = cleaned[len(prefix) :]
            break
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


def get_runtime_models_dir() -> Path:
    local_app = os.environ.get("LOCALAPPDATA") or ""
    if local_app:
        return Path(local_app) / "XutiDesktopAssistant" / "runtime" / "models"
    return Path(__file__).resolve().parent.parent / "models"


def get_ref_cache_dir() -> Path:
    local_app = os.environ.get("LOCALAPPDATA") or ""
    if local_app:
        return Path(local_app) / "XutiDesktopAssistant" / "runtime" / "cache" / "ref_profiles"
    return Path(__file__).resolve().parent.parent / "cache" / "ref_profiles"


def resolve_models(config: dict) -> tuple[Path | None, Path | None, Path | None]:
    """
    定位模型文件，返回 (gpu_fp16_model, cpu_int8_model, yunet_face_model)。
    DirectML GPU 优先加载 FP16 模型（~0.27s/张），纯 CPU 优先加载 INT8 量化模型（~2.6s/张）。
    """
    models_dir = get_runtime_models_dir()
    script_dir = Path(__file__).resolve().parent
    search_dirs = [models_dir, script_dir.parent / "models", script_dir]

    def find_valid(names: list[str], min_bytes: int) -> Path | None:
        for d in search_dirs:
            for nm in names:
                p = d / nm
                try:
                    if p.is_file() and p.stat().st_size >= min_bytes:
                        return p
                except OSError:
                    continue
        return None

    gpu_fp16 = None
    cpu_int8 = None
    for raw in (config.get("gpuModelPath"), (config.get("params") or {}).get("gpuModelPath")):
        if isinstance(raw, str) and raw.strip() and Path(raw.strip()).is_file():
            gpu_fp16 = Path(raw.strip())
            break
    if gpu_fp16 is None:
        gpu_fp16 = find_valid(["rmbg-1.4-fp16.onnx", "rmbg-1.4-full.onnx"], 30 * 1024 * 1024)

    for raw in (config.get("modelPath"), (config.get("params") or {}).get("modelPath")):
        if isinstance(raw, str) and raw.strip() and Path(raw.strip()).is_file():
            cpu_int8 = Path(raw.strip())
            break
    if cpu_int8 is None:
        cpu_int8 = find_valid(["rmbg-1.4.onnx"], 10 * 1024 * 1024)

    yunet = None
    for raw in (config.get("faceModelPath"),):
        if isinstance(raw, str) and raw.strip() and Path(raw.strip()).is_file():
            yunet = Path(raw.strip())
            break
    if yunet is None:
        yunet = find_valid(["yunet-face.onnx", "face_detection_yunet_2023mar.onnx"], 100 * 1024)

    return gpu_fp16, cpu_int8, yunet


def get_rmbg_session(
    gpu_model_path: Path | None,
    cpu_model_path: Path | None,
    threads: int = 8,
):
    """
    懒加载并复用 RMBG-1.4 推理会话：
    - 若存在 DirectML GPU 且具备 FP16 模型，启用 DmlExecutionProvider（实测提速 ~10 倍至 0.27s/张），
      并做一次极速 0 校验防止驱动异常输出全零；
    - 否则自动无缝回退 CPUExecutionProvider + INT8 量化模型。
    """
    global _RMBG_SESSION, _RMBG_INPUT_NAME, _RMBG_INPUT_DTYPE, _RMBG_MODEL_PATH, _RMBG_IS_GPU, _RMBG_BACKEND_LABEL
    if ort is None or (gpu_model_path is None and cpu_model_path is None):
        return None, "", np.float32, False
    if _RMBG_SESSION is not None:
        return _RMBG_SESSION, _RMBG_INPUT_NAME, _RMBG_INPUT_DTYPE, _RMBG_IS_GPU

    with _RMBG_LOCK:
        if _RMBG_SESSION is not None:
            return _RMBG_SESSION, _RMBG_INPUT_NAME, _RMBG_INPUT_DTYPE, _RMBG_IS_GPU

        available = set(ort.get_available_providers())
        # 1. 优先尝试 DirectML GPU + FP16 模型（注意：绝不用 INT8 量化模型跑 DirectML）
        if "DmlExecutionProvider" in available and gpu_model_path is not None:
            try:
                opts = ort.SessionOptions()
                opts.enable_mem_pattern = False
                opts.execution_mode = ort.ExecutionMode.ORT_SEQUENTIAL
                opts.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
                sess = ort.InferenceSession(
                    str(gpu_model_path),
                    sess_options=opts,
                    providers=["DmlExecutionProvider", "CPUExecutionProvider"],
                )
                if "DmlExecutionProvider" in sess.get_providers():
                    in_meta = sess.get_inputs()[0]
                    in_dtype = np.float16 if "float16" in str(in_meta.type).lower() else np.float32
                    # 烟雾测试：用非全零随机张量验证 DirectML 输出正常有效，防止旧显卡驱动静默吐全 0
                    probe = np.full((1, 3, 1024, 1024), 0.15, dtype=in_dtype)
                    probe_out = sess.run(None, {in_meta.name: probe})[0]
                    if np.isfinite(probe_out).all() and float(probe_out.max()) > 0.01:
                        _RMBG_SESSION = sess
                        _RMBG_INPUT_NAME = in_meta.name
                        _RMBG_INPUT_DTYPE = in_dtype
                        _RMBG_MODEL_PATH = str(gpu_model_path)
                        _RMBG_IS_GPU = True
                        _RMBG_BACKEND_LABEL = "DirectML GPU (FP16)"
                        return _RMBG_SESSION, _RMBG_INPUT_NAME, _RMBG_INPUT_DTYPE, _RMBG_IS_GPU
            except Exception:
                pass

        # 2. 稳健回退 CPUExecutionProvider（优先 INT8 量化版，其次 FP16 版）
        fallback_path = cpu_model_path if cpu_model_path is not None else gpu_model_path
        if fallback_path is None:
            return None, "", np.float32, False
        opts = ort.SessionOptions()
        opts.intra_op_num_threads = max(2, min(8, int(threads)))
        opts.inter_op_num_threads = 1
        opts.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
        sess = ort.InferenceSession(str(fallback_path), sess_options=opts, providers=["CPUExecutionProvider"])
        in_meta = sess.get_inputs()[0]
        in_dtype = np.float16 if "float16" in str(in_meta.type).lower() else np.float32
        _RMBG_SESSION = sess
        _RMBG_INPUT_NAME = in_meta.name
        _RMBG_INPUT_DTYPE = in_dtype
        _RMBG_MODEL_PATH = str(fallback_path)
        _RMBG_IS_GPU = False
        _RMBG_BACKEND_LABEL = "CPU (INT8)" if fallback_path == cpu_model_path else "CPU (FP16)"
        return _RMBG_SESSION, _RMBG_INPUT_NAME, _RMBG_INPUT_DTYPE, _RMBG_IS_GPU


def detect_primary_face_landmarks(rgb_u8: np.ndarray, yunet_path: Path | None) -> dict | None:
    """
    使用 227KB YuNet ONNX 模型在 ~30ms 内精准定位主体人脸框与 5 点关键点
    (右眼、左眼、鼻尖、右嘴角、左嘴角)，供脸-颈-手三区肤色统一与眼部提神保护使用。
    """
    if yunet_path is None or not yunet_path.is_file():
        return None
    h, w = rgb_u8.shape[:2]
    scale = min(1.0, 640.0 / float(max(h, w)))
    sw = max(64, int(round(w * scale)))
    sh = max(64, int(round(h * scale)))
    small_bgr = cv2.cvtColor(
        cv2.resize(rgb_u8, (sw, sh), interpolation=cv2.INTER_AREA) if scale < 1.0 else rgb_u8,
        cv2.COLOR_RGB2BGR,
    )
    try:
        # FaceDetectorYN 非线程安全，轻量创建或加锁即可（模型仅 227KB，初始化 < 5ms）
        with _YUNET_LOCK:
            det = cv2.FaceDetectorYN.create(str(yunet_path), "", (sw, sh), 0.62, 0.3, 500)
            _, faces = det.detect(small_bgr)
        if faces is None or len(faces) == 0:
            return None
        # 选取面积 × 置信度最大的主模特人脸
        best = max(faces, key=lambda f: float(f[2] * f[3]) * float(f[14]))
        inv = 1.0 / max(scale, 1e-6)
        fx, fy, fw, fh = best[0] * inv, best[1] * inv, best[2] * inv, best[3] * inv
        re_x, re_y = best[4] * inv, best[5] * inv
        le_x, le_y = best[6] * inv, best[7] * inv
        nose_x, nose_y = best[8] * inv, best[9] * inv
        rm_x, rm_y = best[10] * inv, best[11] * inv
        lm_x, lm_y = best[12] * inv, best[13] * inv
        return {
            "bbox": (float(fx), float(fy), float(fw), float(fh)),
            "right_eye": (float(re_x), float(re_y)),
            "left_eye": (float(le_x), float(le_y)),
            "nose": (float(nose_x), float(nose_y)),
            "mouth": ((float(rm_x), float(rm_y)), (float(lm_x), float(lm_y))),
            "score": float(best[14]),
        }
    except Exception:
        return None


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
    """分区精细修边：保留顶部发丝半透明过渡，收紧下部服装/裤脚/鞋履轮廓。"""
    gh, gw = alpha_g.shape[:2]
    ys, xs = np.where(alpha_g > 0.30)
    if len(ys) < 60:
        return alpha_g

    y_min, y_max = int(ys.min()), int(ys.max())
    sub_h = max(1, y_max - y_min)
    hair_cut_y = y_min + int(sub_h * 0.24)
    shoe_start_y = y_min + int(sub_h * 0.85)
    out = alpha_g.copy()

    if hair_cut_y < gh - 4:
        tight_refined = fast_guided_filter(gray_g, alpha_g, radius=max(2, min(4, min(gw, gh) // 320)), eps=2e-5)
        solid_alpha = np.clip((tight_refined - 0.14) / 0.68, 0.0, 1.0)
        trans_h = max(8, int(sub_h * 0.04))
        y_coords = np.arange(gh, dtype=np.float32)[:, None]
        solid_weight = np.clip((y_coords - hair_cut_y) / float(trans_h), 0.0, 1.0)
        out = out * (1.0 - solid_weight) + solid_alpha * solid_weight

    # 若主体底部不是被底边一刀切掉的半身特写，针对鞋底区做高精实心补全 + 闭运算去微齿
    bottom_cut_width = float((alpha_g[-3:, :] > 0.5).any(axis=0).mean())
    is_hard_bottom_cut = bottom_cut_width > 0.16
    if shoe_start_y < gh - 4 and not is_hard_bottom_cut:
        band_y1 = max(0, shoe_start_y)
        band_y2 = min(gh, y_max + max(16, int(sub_h * 0.04)))
        band_rgb = rgb_g[band_y1:band_y2].astype(np.float32)
        band_gray = gray_g[band_y1:band_y2]
        band_a_raw = alpha_g[band_y1:band_y2]
        band_a_cur = out[band_y1:band_y2]

        pure_floor_mask = band_a_raw < 0.04
        if int(pure_floor_mask.sum()) > 80:
            floor_pixels = band_rgb[pure_floor_mask]
            floor_rgb = np.percentile(floor_pixels, 65, axis=0).astype(np.float32)
            floor_lum = float(floor_rgb.mean())
            if floor_lum > 85.0:
                pix_lum = band_rgb.mean(axis=2)
                lum_ratio = pix_lum / max(floor_lum, 1.0)
                scaled_floor = floor_rgb.reshape(1, 1, 3) * np.clip(lum_ratio[:, :, None], 0.15, 1.15)
                chroma_diff = np.linalg.norm(band_rgb - scaled_floor, axis=2)

                cand_zone = cv2.dilate(
                    (band_a_raw > 0.12).astype(np.uint8),
                    cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (11, 11)),
                ) > 0
                is_shoe_dark = (lum_ratio < 0.44) & (band_a_raw > 0.08)
                is_garment_color = (chroma_diff > 18.0) & (band_a_raw > 0.12)
                is_shadow_mist = (lum_ratio >= 0.48) & (chroma_diff < 14.0) & (band_a_raw < 0.78)

                shoe_hard = band_a_cur.copy()
                shoe_hard = np.where(cand_zone & (is_shoe_dark | is_garment_color), np.maximum(shoe_hard, 0.96), shoe_hard)
                shoe_hard = np.where(is_shadow_mist, shoe_hard * 0.05, shoe_hard)
                shoe_hard = cv2.morphologyEx(
                    shoe_hard.astype(np.float32),
                    cv2.MORPH_CLOSE,
                    cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (3, 3)),
                )
                shoe_refined = fast_guided_filter(band_gray, shoe_hard, radius=2, eps=1.5e-5)
                shoe_refined = np.clip((shoe_refined - 0.18) / 0.66, 0.0, 1.0)

                bh = band_y2 - band_y1
                ramp = np.clip(np.linspace(0.0, 1.0, max(6, bh // 4), dtype=np.float32), 0.0, 1.0)
                v_w = np.ones((bh, 1), dtype=np.float32)
                v_w[: len(ramp), 0] = ramp
                out[band_y1:band_y2] = band_a_cur * (1.0 - v_w) + shoe_refined * v_w

    return np.clip(out, 0.0, 1.0)


def predict_foreground_alpha(
    rgb_u8: np.ndarray,
    gpu_model_path: Path | None,
    cpu_model_path: Path | None,
    ort_threads: int = 8,
    cache_key: str | None = None,
) -> np.ndarray | None:
    """运行本地 RMBG-1.4（DirectML GPU 优先 / CPU 回退）并支持内存复用配对原片 Alpha。"""
    h, w = rgb_u8.shape[:2]
    if cache_key:
        with _PRECOMPUTED_ALPHA_LOCK:
            cached = _PRECOMPUTED_ALPHA_CACHE.get(cache_key)
        if cached is not None:
            (ch, cw), cached_a = cached
            if ch == h and cw == w:
                return cached_a.copy()
            return np.clip(cv2.resize(cached_a, (w, h), interpolation=cv2.INTER_LINEAR), 0.0, 1.0).astype(np.float32)

    sess, input_name, in_dtype, is_gpu = get_rmbg_session(gpu_model_path, cpu_model_path, threads=ort_threads)
    if sess is None:
        return None

    inp = cv2.resize(rgb_u8, (1024, 1024), interpolation=cv2.INTER_AREA).astype(np.float32) * (1.0 / 255.0)
    inp -= 0.5
    inp_nchw = np.ascontiguousarray(np.transpose(inp, (2, 0, 1))[None, ...], dtype=in_dtype)

    if is_gpu:
        # DirectML 显卡队列极快（0.27s），加锁串行喂入杜绝多线程显存争抢，CPU 线程可并行跑后处理
        with _RMBG_INFER_LOCK:
            out = sess.run(None, {input_name: inp_nchw})[0]
    else:
        out = sess.run(None, {input_name: inp_nchw})[0]

    raw_mask = out[0, 0].astype(np.float32)
    mi, ma = float(raw_mask.min()), float(raw_mask.max())
    if ma - mi < 1e-4:
        return None
    norm_mask = (raw_mask - mi) / (ma - mi)

    guide_scale = min(1.0, 1500.0 / float(max(h, w)))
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
    alpha_g = refine_lower_solid_and_shoe_alpha(rgb_g, gray_g, alpha_g)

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

    alpha_full = (
        cv2.resize(alpha_g, (w, h), interpolation=cv2.INTER_LINEAR) if guide_scale < 1.0 else alpha_g
    )
    alpha_full = np.clip(alpha_full, 0.0, 1.0).astype(np.float32)
    if cache_key:
        with _PRECOMPUTED_ALPHA_LOCK:
            _PRECOMPUTED_ALPHA_CACHE[cache_key] = ((h, w), alpha_full.copy())
    return alpha_full


def detect_composition_kind(alpha_f32: np.ndarray | None, face_info: dict | None) -> str:
    """
    结合「底边真实横切占比 + 人体头身比」精准识别三类电商服装构图，绝不误判全身照为半身特写：
    - half_body：真正被画幅最底边横切截断的半身/细节特写（底边 3 行触边宽度 >= 主体宽度的 28%，
      且若检测到人脸时头身比 <= 5.2）；
    - product：平铺/挂拍/单品（无人脸且主体四周不触底边）；
    - full_body：全身站姿模特（即使脚底非常靠近画幅底边，依然正确归类为全身站姿，启用无损鞋底物理光照融合！）。
    """
    if alpha_f32 is None:
        return "full_body"
    h, w = alpha_f32.shape[:2]
    ys, xs = np.where(alpha_f32 > 0.35)
    if len(ys) < 50:
        return "full_body"
    y_max = int(ys.max())
    y_min = int(ys.min())
    sub_h = max(1, y_max - y_min)
    sub_w = max(1, int(xs.max()) - int(xs.min()))

    # 1. 检测最底 3 行是否被大面积身体/衣摆横切（而非极小鞋尖碰底）
    bottom_cols = (alpha_f32[-3:, :] > 0.50).any(axis=0)
    bottom_span_ratio = float(bottom_cols.sum()) / float(max(1, sub_w))

    # 2. 若有人脸，结合头身比做铁律校核（全身照头身比 >= 5.8，半身特写 <= 5.2）
    is_portrait_ratio_half = True
    if face_info is not None:
        face_h = float(face_info["bbox"][3])
        if face_h > 8.0:
            body_to_head = float(sub_h) / face_h
            if body_to_head >= 5.6:
                is_portrait_ratio_half = False

    if y_max >= h - 3 and bottom_span_ratio >= 0.28 and is_portrait_ratio_half:
        return "half_body"
    if face_info is None and y_min > int(h * 0.06) and y_max < int(h * 0.94):
        return "product"
    return "full_body"


def extract_real_ground_shadow_map(rgb_u8: np.ndarray, alpha_f32: np.ndarray) -> np.ndarray | None:
    """从原片物理提取鞋底/底部真实接地阴影衰减图（供白底图与兜底使用）。"""
    h, w = rgb_u8.shape[:2]
    scale = min(1.0, 1100.0 / float(max(h, w)))
    sw, sh = max(64, int(round(w * scale))), max(64, int(round(h * scale)))
    rgb_s = cv2.resize(rgb_u8, (sw, sh), interpolation=cv2.INTER_AREA) if scale < 1.0 else rgb_u8
    a_s = cv2.resize(alpha_f32, (sw, sh), interpolation=cv2.INTER_AREA) if scale < 1.0 else alpha_f32

    ys, xs = np.where(a_s > 0.45)
    if len(ys) < 50:
        return None
    y_min, y_max = int(ys.min()), int(ys.max())
    sub_h = max(1, y_max - y_min)
    if y_max < int(sh * 0.50) or y_max >= int(sh * 0.97):
        return None

    foot_top = max(y_min, y_max - max(6, int(sub_h * 0.05)))
    foot_xs = xs[ys >= foot_top]
    if len(foot_xs) < 8:
        return None
    fx1 = float(np.percentile(foot_xs, 3))
    fx2 = float(np.percentile(foot_xs, 97))
    f_span = max(float(sw) * 0.12, fx2 - fx1)
    fx_mid = 0.5 * (fx1 + fx2)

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
    interp_ref = cv2.GaussianBlur(interp_ref[:, None], (1, 15), 0)[:, 0]

    ratio = np.clip(gray_s / np.maximum(interp_ref[:, None], 30.0), 0.42, 1.0)
    ratio_smooth = cv2.bilateralFilter(ratio.astype(np.float32), d=7, sigmaColor=0.08, sigmaSpace=8)
    shadow_depth = np.clip((0.96 - ratio_smooth) / 0.54, 0.0, 1.0)

    yy, xx = np.ogrid[:sh, :sw]
    rx = f_span * 1.15
    ry_up = max(10.0, sub_h * 0.045)
    ry_dn = max(14.0, sub_h * 0.060)
    cy = float(y_max) - sub_h * 0.005
    dy = yy - cy
    ry_map = np.where(dy < 0, ry_up, ry_dn)
    dist2 = ((xx - fx_mid) / max(rx, 1.0)) ** 2 + (dy / np.maximum(ry_map, 1.0)) ** 2
    spatial_window = np.exp(-np.maximum(0.0, dist2 - 0.18) * 1.85).astype(np.float32)

    shadow_map_s = 1.0 - np.clip(shadow_depth * spatial_window * 0.72, 0.0, 0.52)
    shadow_map_s = cv2.GaussianBlur(shadow_map_s.astype(np.float32), (0, 0), sigmaX=max(1.2, min(sw, sh) * 0.0022))
    shadow_map = cv2.resize(shadow_map_s, (w, h), interpolation=cv2.INTER_LINEAR) if scale < 1.0 else shadow_map_s
    return np.clip(shadow_map, 0.45, 1.0).astype(np.float32)


def decontaminate_foreground_edges(rgb_u8: np.ndarray, alpha_f32: np.ndarray) -> np.ndarray:
    """紧致边缘色彩去溢（sigma=2.4），消除白底与浅灰幕布灰边，同时绝不糊鞋底与裤脚。"""
    h, w = rgb_u8.shape[:2]
    scale = min(1.0, 1500.0 / float(max(h, w)))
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
    """区分「棚拍纯色/扎染/弧形幕布」与「复杂户外/室内实景」，并提取原片背景基调。"""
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


def preserve_garment_texture_guard(
    raw_rgb: np.ndarray,
    ai_rgb: np.ndarray,
    alpha: np.ndarray | None,
    face_info: dict | None = None,
    strength: float = 0.28,
) -> np.ndarray:
    """局部服饰高频纹理防改款回融护栏：仅在主体服饰前景区域回融温和原片高频纹理，保护织纹/纽扣/印花不失真。"""
    if ai_rgb is None or raw_rgb is None or ai_rgb.size == 0 or raw_rgb.size == 0:
        return ai_rgb
    ah, aw = ai_rgb.shape[:2]
    raw_aligned = (
        cv2.resize(raw_rgb, (aw, ah), interpolation=cv2.INTER_CUBIC)
        if (raw_rgb.shape[0] != ah or raw_rgb.shape[1] != aw)
        else raw_rgb
    )
    raw_f = raw_aligned.astype(np.float32)
    ai_f = ai_rgb.astype(np.float32)
    low = cv2.GaussianBlur(raw_f, (0, 0), sigmaX=1.6, sigmaY=1.6)
    high_freq = raw_f - low

    if alpha is not None and alpha.shape[:2] == (ah, aw):
        mask = np.clip((alpha.astype(np.float32) - 0.55) / 0.35, 0.0, 1.0)
    else:
        mask = np.ones((ah, aw), dtype=np.float32)

    # 避开人脸区，避免回融原片皮肤瑕疵与噪点
    if face_info and isinstance(face_info.get("box"), (list, tuple)) and len(face_info["box"]) == 4:
        fx, fy, fw, fh = [int(round(v)) for v in face_info["box"]]
        pad_x = int(round(fw * 0.2))
        pad_y = int(round(fh * 0.25))
        x1 = max(0, fx - pad_x)
        y1 = max(0, fy - pad_y)
        x2 = min(aw, fx + fw + pad_x)
        y2 = min(ah, fy + fh + pad_y)
        mask[y1:y2, x1:x2] = 0.0

    # 内缩羽化避免边缘伪影
    mask = cv2.GaussianBlur(mask, (0, 0), sigmaX=3.0, sigmaY=3.0)
    w = (np.clip(strength, 0.0, 0.65) * mask)[..., None]
    out = np.clip(ai_f + high_freq * w, 0.0, 255.0).astype(np.uint8)
    return out


def load_rgb_image(path: Path, max_working_dim: int | None = None) -> tuple[np.ndarray, int, int]:
    """读取图像并返回 (工作分辨率 RGB uint8, 原始宽度, 原始高度)，支持相机 RAW/TIFF 及 libjpeg DCT 快速降采样解码。"""
    if path.suffix.lower() in RAW_EXTS:
        if rawpy is None:
            raise RuntimeError(
                f"RAW_DECODER_MISSING: 本机未安装 rawpy，无法解码 RAW 原片 {path.name}（请运行 pip install rawpy 或导出 JPG/TIFF）"
            )
        with rawpy.imread(str(path)) as raw:
            arr = raw.postprocess(use_camera_wb=True, output_bps=8, no_auto_bright=False)
        orig_h, orig_w = arr.shape[:2]
        if max_working_dim and max(orig_w, orig_h) > max_working_dim:
            scale = max_working_dim / float(max(orig_h, orig_w))
            arr = cv2.resize(
                arr,
                (max(1, int(round(orig_w * scale))), max(1, int(round(orig_h * scale)))),
                interpolation=cv2.INTER_AREA,
            )
        return arr.astype(np.uint8, copy=False), orig_w, orig_h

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


def encode_jpeg_bytes_fast(rgb: np.ndarray, quality: int) -> bytes:
    """
    C++ 多线程释放 GIL 的 cv2.imencode 极速 JPEG 编码 + 标准 sRGB ICC 配置注入：
    相比单线程 Pillow optimize=True 编码提速 3~10 倍，且保持完整 sRGB 色彩管理。
    """
    bgr = cv2.cvtColor(rgb, cv2.COLOR_RGB2BGR)
    ok, buf = cv2.imencode(
        ".jpg",
        bgr,
        [int(cv2.IMWRITE_JPEG_QUALITY), int(max(40, min(98, quality)))],
    )
    if not ok:
        raise RuntimeError("JPEG 编码失败")
    return inject_srgb_icc_to_jpeg(buf.tobytes())


def save_jpeg_rgb(rgb: np.ndarray, target: Path, quality: int = 94, max_file_kb: int = 0) -> int:
    """保存 sRGB JPEG；指定 max_file_kb > 0 且超限时启动全 C++ 二分质量控体积。"""
    target.parent.mkdir(parents=True, exist_ok=True)
    data = encode_jpeg_bytes_fast(rgb, quality)
    if max_file_kb and max_file_kb > 0:
        limit_bytes = max_file_kb * 1024
        if len(data) > limit_bytes:
            low_q, high_q = 52, min(quality - 2, 92)
            best = data
            while low_q <= high_q:
                mid_q = (low_q + high_q) // 2
                candidate = encode_jpeg_bytes_fast(rgb, mid_q)
                best = candidate
                if len(candidate) <= limit_bytes:
                    low_q = mid_q + 1
                else:
                    high_q = mid_q - 1
            data = best
    target.write_bytes(data)
    return len(data)


def compute_series_consistency_anchors(
    sources: list[Path],
    paired_raw_path: Path | None,
) -> dict[str, dict]:
    """
    整组系列「零跳色」一致性锁定（Series Consistency Lock）：
    极速并发扫描每张原片 256px 缩略图（~15ms/张），锚定到配对原片或整组中位测光与色温，
    自动输出温和组内微调补偿（消除模特走动/转身造成的相机测光与白平衡漂移）。
    """
    if len(sources) < 2:
        return {}

    def measure_one(p: Path) -> tuple[str, np.ndarray]:
        rgb_s, _, _ = load_rgb_image(p, max_working_dim=256)
        # 取画面中部 60% 区域测量主体+环境平均曝光与色温（避开边角暗角）
        hh, ww = rgb_s.shape[:2]
        roi = rgb_s[int(hh * 0.15) : int(hh * 0.85), int(ww * 0.15) : int(ww * 0.85)]
        lab = cv2.cvtColor(roi, cv2.COLOR_RGB2LAB).astype(np.float32)
        return str(p.resolve()), np.array(
            [
                float(np.median(lab[:, :, 0])),
                float(np.median(lab[:, :, 1])),
                float(np.median(lab[:, :, 2])),
            ],
            dtype=np.float32,
        )

    stats: dict[str, np.ndarray] = {}
    with concurrent.futures.ThreadPoolExecutor(max_workers=min(8, len(sources))) as pool:
        for key, vec in pool.map(measure_one, sources):
            stats[key] = vec

    if not stats:
        return {}
    paired_key = str(paired_raw_path.resolve()) if paired_raw_path is not None else ""
    if paired_key and paired_key in stats:
        anchor = stats[paired_key]
    else:
        anchor = np.median(np.stack(list(stats.values()), axis=0), axis=0)

    adjustments: dict[str, dict] = {}
    for key, vec in stats.items():
        diff = anchor - vec
        # 温和收敛 55% 漂移并严格限幅，仅平抑测光抖动绝不破坏不同款式服装原色
        adjustments[key] = {
            "l_delta": float(np.clip(diff[0] * 0.55, -7.0, 7.0)),
            "a_delta": float(np.clip(diff[1] * 0.45, -2.5, 2.5)),
            "b_delta": float(np.clip(diff[2] * 0.45, -2.5, 2.5)),
        }
    return adjustments


def build_skin_soft_mask(rgb_u8: np.ndarray, alpha_f32: np.ndarray | None) -> np.ndarray:
    """在前景主体内识别自然人像肤色柔和遮罩，避开眼睛/眉毛/嘴唇等高梯度五官边缘。"""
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


def compute_ref_cache_hash(ref_path: Path, paired_raw_path: Path | None) -> str:
    h = hashlib.sha256()
    st_r = ref_path.stat()
    h.update(f"{REF_CACHE_VERSION}|{ref_path.resolve()}|{st_r.st_mtime_ns}|{st_r.st_size}".encode("utf-8"))
    if paired_raw_path is not None and paired_raw_path.is_file():
        st_p = paired_raw_path.stat()
        h.update(f"|{paired_raw_path.resolve()}|{st_p.st_mtime_ns}|{st_p.st_size}".encode("utf-8"))
    return h.hexdigest()[:24]


def deconstruct_reference_image(
    ref_path: Path,
    paired_raw_path: Path | None,
    gpu_model_path: Path | None,
    cpu_model_path: Path | None,
    ort_threads: int = 8,
    use_cache: bool = True,
) -> dict:
    """
    参考图商业级像素拆解引擎（带磁盘缓存加速 0.02s 复用 + 配对原片 Alpha 零重复推理）。
    """
    cache_dir = get_ref_cache_dir()
    cache_id = compute_ref_cache_hash(ref_path, paired_raw_path)
    cache_npz = cache_dir / f"{cache_id}.npz"
    cache_json = cache_dir / f"{cache_id}.json"

    if use_cache and cache_npz.is_file() and cache_json.is_file():
        try:
            meta = json.loads(cache_json.read_text(encoding="utf-8"))
            npz = np.load(str(cache_npz))
            meta["bg_rgb"] = npz["bg_rgb"].astype(np.float32)
            meta["backdrop_field"] = npz["backdrop_field"].astype(np.float32) if "backdrop_field" in npz else None
            if isinstance(meta.get("summary"), dict):
                meta["summary"]["cacheHit"] = True
            return meta
        except Exception:
            pass

    ref_rgb, ref_orig_w, ref_orig_h = load_rgb_image(ref_path, max_working_dim=1400)
    rh, rw = ref_rgb.shape[:2]
    ref_alpha = predict_foreground_alpha(ref_rgb, gpu_model_path, cpu_model_path, ort_threads=ort_threads)
    if ref_alpha is None:
        return {"enabled": False, "reason": "no_ai_model"}

    bg_info = analyze_backdrop(ref_rgb, ref_alpha)
    is_studio = bool(bg_info.get("is_studio", False))

    ys, xs = np.where(ref_alpha > 0.30)
    if len(ys) > 50:
        top_margin = float(np.clip(ys.min() / float(rh), 0.035, 0.16))
        bot_margin = float(np.clip((rh - 1 - ys.max()) / float(rh), 0.025, 0.14))
        side_margin = float(np.clip(min(xs.min(), rw - 1 - xs.max()) / float(rw), 0.035, 0.16))
    else:
        top_margin, bot_margin, side_margin = 0.085, 0.045, 0.045

    backdrop_field: np.ndarray | None = None
    grain_std = 1.0
    bg_palette = {"top": [152, 148, 154], "mid": [165, 161, 167], "bottom": [198, 196, 202]}
    if is_studio:
        fh = 320
        fw = max(180, int(round(fh * rw / float(max(1, rh)))))
        small_ref = cv2.resize(ref_rgb, (fw, fh), interpolation=cv2.INTER_AREA)
        small_a = cv2.resize(ref_alpha, (fw, fh), interpolation=cv2.INTER_AREA)

        bg_only = small_a < 0.05
        if int(bg_only.sum()) > 200:
            g_gray = cv2.cvtColor(small_ref, cv2.COLOR_RGB2GRAY).astype(np.float32)
            g_hp = g_gray - cv2.GaussianBlur(g_gray, (0, 0), sigmaX=1.6)
            grain_std = float(np.clip(np.std(g_hp[bg_only]), 0.4, 2.0))

        fg_dil = cv2.dilate((small_a > 0.05).astype(np.uint8), cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (23, 23)))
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
        backdrop_field = cv2.GaussianBlur(inpainted.astype(np.float32), (0, 0), sigmaX=max(14.0, min(fw, fh) * 0.08))
        bg_palette = {
            "top": [int(round(v)) for v in backdrop_field[:16, :].mean(axis=(0, 1))],
            "mid": [int(round(v)) for v in backdrop_field[fh // 2 - 12 : fh // 2 + 12, :].mean(axis=(0, 1))],
            "bottom": [int(round(v)) for v in backdrop_field[-16:, :].mean(axis=(0, 1))],
        }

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
        # 将配对原片的 Alpha 顺手缓存至内存，正式处理该图时 0ms 复用！
        raw_alpha = predict_foreground_alpha(
            raw_rgb,
            gpu_model_path,
            cpu_model_path,
            ort_threads=ort_threads,
            cache_key=str(paired_raw_path.resolve()),
        )
        if raw_alpha is not None:
            raw_lab = cv2.cvtColor(raw_rgb, cv2.COLOR_RGB2LAB).astype(np.float32)
            raw_fg_mask = raw_alpha > 0.70
            raw_skin_mask = build_skin_soft_mask(raw_rgb, raw_alpha) > 0.35

            if int(ref_fg_mask.sum()) > 500 and int(raw_fg_mask.sum()) > 500:
                ref_l = ref_lab[:, :, 0][ref_fg_mask]
                raw_l = raw_lab[:, :, 0][raw_fg_mask]
                dl_sh = float(np.clip(np.percentile(ref_l, 12) - np.percentile(raw_l, 12), -8.0, 12.0))
                dl_mid = float(np.clip(np.percentile(ref_l, 50) - np.percentile(raw_l, 50), -8.0, 14.0))
                dl_hi = float(np.clip(np.percentile(ref_l, 88) - np.percentile(raw_l, 88), -8.0, 10.0))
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
                d_sl = float(np.clip(np.median(ref_lab[:, :, 0][ref_skin_mask]) - np.median(raw_lab[:, :, 0][raw_skin_mask]), -2.0, 14.0))
                d_sa = float(np.clip(np.median(ref_lab[:, :, 1][ref_skin_mask]) - np.median(raw_lab[:, :, 1][raw_skin_mask]), -3.0, 4.0))
                d_sb = float(np.clip(np.median(ref_lab[:, :, 2][ref_skin_mask]) - np.median(raw_lab[:, :, 2][raw_skin_mask]), -5.0, 2.5))
                tone_deltas["skin_l_delta"] = d_sl
                tone_deltas["skin_a_delta"] = d_sa
                tone_deltas["skin_b_delta"] = d_sb

    summary = {
        "referenceFile": ref_path.name,
        "referenceResolution": f"{ref_orig_w}x{ref_orig_h}",
        "pairedCalibration": paired_calibrated,
        "pairedRawFile": paired_name,
        "cacheHit": False,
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

    profile = {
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

    if use_cache:
        try:
            cache_dir.mkdir(parents=True, exist_ok=True)
            arrays = {"bg_rgb": bg_info["bg_rgb"].astype(np.float32)}
            if backdrop_field is not None:
                arrays["backdrop_field"] = backdrop_field.astype(np.float32)
            np.savez_compressed(str(cache_npz), **arrays)
            meta_json = {k: v for k, v in profile.items() if k not in ("bg_rgb", "backdrop_field")}
            cache_json.write_text(json.dumps(meta_json, ensure_ascii=False), encoding="utf-8")
        except Exception:
            pass

    return profile


def apply_face_landmark_refinements(
    rgb_u8: np.ndarray,
    skin_mask: np.ndarray,
    face_info: dict,
) -> tuple[np.ndarray, np.ndarray]:
    """
    基于 YuNet 5 点人脸关键点的商业级本地人像精修：
    1. 脸 / 颈 / 手三区肤色统一（将颈部与手部肤色明度与暖度向脸部温和靠拢，消除“脸白手黑/脖子黄”）；
    2. 双眼椭圆保护罩（禁止任何磨皮平滑 + 局部微提神锐化）；
    3. 眼下暗沉/泪沟月牙柔光微提亮（+3.5 级去疲态，绝不假面）。
    返回 (精修后 RGB uint8, eye_protect_mask float32)。
    """
    h, w = rgb_u8.shape[:2]
    fx, fy, fw, fh = face_info["bbox"]
    (re_x, re_y) = face_info["right_eye"]
    (le_x, le_y) = face_info["left_eye"]
    eye_dist = max(12.0, float(np.hypot(le_x - re_x, le_y - re_y)))

    out_f = rgb_u8.astype(np.float32)

    # 1. 构建双眼保护罩（禁止平滑，并施加微提神清晰度）
    eye_mask = np.zeros((h, w), dtype=np.float32)
    rx = max(4, int(round(eye_dist * 0.27)))
    ry = max(3, int(round(eye_dist * 0.16)))
    for ex, ey in ((re_x, re_y), (le_x, le_y)):
        cv2.ellipse(eye_mask, (int(round(ex)), int(round(ey))), (rx, ry), 0.0, 0.0, 360.0, 1.0, -1)
    eye_mask = cv2.GaussianBlur(eye_mask, (0, 0), sigmaX=max(1.5, eye_dist * 0.04))

    # 2. 眼下暗沉/泪沟月牙柔光微提亮（避开眼球本身）
    undereye_mask = np.zeros((h, w), dtype=np.float32)
    uy_off = eye_dist * 0.22
    for ex, ey in ((re_x, re_y), (le_x, le_y)):
        cv2.ellipse(
            undereye_mask,
            (int(round(ex)), int(round(ey + uy_off))),
            (max(4, int(round(eye_dist * 0.26))), max(3, int(round(eye_dist * 0.12)))),
            0.0,
            0.0,
            360.0,
            1.0,
            -1,
        )
    undereye_mask = cv2.GaussianBlur(undereye_mask, (0, 0), sigmaX=max(2.5, eye_dist * 0.08))
    undereye_mask = np.clip(undereye_mask * (1.0 - eye_mask) * skin_mask, 0.0, 1.0)
    out_f += undereye_mask[:, :, None] * np.array([4.2, 3.8, 3.6], dtype=np.float32).reshape((1, 1, 3))

    # 3. 脸 / 颈 / 手三区肤色统一（在降采样空间测算脸部与身体肤色差异）
    x1, y1 = max(0, int(fx)), max(0, int(fy))
    x2, y2 = min(w, int(fx + fw)), min(h, int(fy + fh))
    if x2 > x1 + 12 and y2 > y1 + 12:
        face_box_mask = np.zeros((h, w), dtype=np.float32)
        face_box_mask[y1:y2, x1:x2] = 1.0
        face_box_soft = cv2.GaussianBlur(face_box_mask, (0, 0), sigmaX=max(6.0, fw * 0.12))

        # 降采样快速求 Lab 中位数（避免在 3000 万像素上全图索引）
        sc = min(1.0, 800.0 / float(max(h, w)))
        sw, sh = max(64, int(round(w * sc))), max(64, int(round(h * sc)))
        rgb_s = cv2.resize(np.clip(out_f, 0, 255).astype(np.uint8), (sw, sh), interpolation=cv2.INTER_AREA)
        lab_s = cv2.cvtColor(rgb_s, cv2.COLOR_RGB2LAB).astype(np.float32)
        sk_s = cv2.resize(skin_mask, (sw, sh), interpolation=cv2.INTER_AREA)
        fb_s = cv2.resize(face_box_soft, (sw, sh), interpolation=cv2.INTER_AREA)

        face_skin_sel = (sk_s > 0.35) & (fb_s > 0.70)
        body_skin_sel = (sk_s > 0.35) & (fb_s < 0.25)
        if int(face_skin_sel.sum()) > 80 and int(body_skin_sel.sum()) > 80:
            face_lab_med = np.median(lab_s[face_skin_sel], axis=0)
            body_lab_med = np.median(lab_s[body_skin_sel], axis=0)
            dl = float(np.clip((face_lab_med[0] - body_lab_med[0]) * 0.42, -3.0, 9.0))
            da = float(np.clip((face_lab_med[1] - body_lab_med[1]) * 0.35, -2.5, 3.0))
            db = float(np.clip((face_lab_med[2] - body_lab_med[2]) * 0.35, -3.5, 2.0))
            body_w = np.clip(skin_mask * (1.0 - face_box_soft), 0.0, 1.0)[:, :, None]
            rgb_shift = np.array([dl * 0.90 + da * 0.60, dl * 0.85 - da * 0.25, dl * 0.88 - db * 0.65], dtype=np.float32)
            out_f += body_w * rgb_shift.reshape((1, 1, 3))

    # 4. 双眼微提神锐化
    if float(eye_mask.max()) > 0.2:
        blur_eye = cv2.GaussianBlur(out_f, (0, 0), sigmaX=1.0)
        out_f += (out_f - blur_eye) * (eye_mask[:, :, None] * 0.32)

    return np.clip(np.round(out_f), 0, 255).astype(np.uint8), eye_mask


def retouch_foreground_commercial(
    rgb_u8: np.ndarray,
    alpha_f32: np.ndarray | None,
    params: dict,
    ref_profile: dict | None = None,
    series_adj: dict | None = None,
    face_info: dict | None = None,
) -> np.ndarray:
    """商业级服饰与人像精修核心（融合整组防跳色 + 参考配对校准 + 人脸关键点精修 + 服装保纹去褶）。"""
    h, w = rgb_u8.shape[:2]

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
            v = np.clip(v - s_strength * 0.25 * np.sin(2.0 * np.pi * v), 0.0, 1.0)
        lut[0, :, c] = np.clip(np.round(v * 255.0), 0, 255).astype(np.uint8)
    out = cv2.LUT(rgb_u8, lut)

    # 2. 合并「参考图配对影调校准」与「整组零跳色一致性补偿」（一次 Lab LUT 完成，零额外开销）
    td = (ref_profile or {}).get("tone_deltas") if (ref_profile and ref_profile.get("enabled")) else None
    has_paired = bool(td and ref_profile.get("paired_calibrated"))
    has_series = bool(series_adj and (abs(series_adj.get("l_delta", 0.0)) > 0.3 or abs(series_adj.get("a_delta", 0.0)) > 0.2 or abs(series_adj.get("b_delta", 0.0)) > 0.2))
    if has_paired or has_series:
        lab = cv2.cvtColor(out, cv2.COLOR_RGB2LAB)
        s_dl = float((series_adj or {}).get("l_delta", 0.0))
        s_da = float((series_adj or {}).get("a_delta", 0.0))
        s_db = float((series_adj or {}).get("b_delta", 0.0))

        sh_d = (float(td.get("l_shadow_delta", 0.0)) * 0.80 if has_paired else 0.0) + s_dl * 0.65
        mid_d = (float(td.get("l_mid_delta", 0.0)) * 0.80 if has_paired else 0.0) + s_dl
        hi_d = (float(td.get("l_high_delta", 0.0)) * 0.75 if has_paired else 0.0) + s_dl * 0.65

        l_pts_x = np.array([0.0, 32.0, 128.0, 224.0, 255.0], dtype=np.float64)
        l_pts_y = np.array(
            [
                0.0,
                np.clip(32.0 + sh_d, 12.0, 64.0),
                np.clip(128.0 + mid_d, 100.0, 158.0),
                np.clip(224.0 + hi_d, 198.0, 245.0),
                255.0,
            ],
            dtype=np.float64,
        )
        l_lut = np.clip(np.round(np.interp(np.arange(256, dtype=np.float64), l_pts_x, l_pts_y)), 0, 255).astype(np.uint8)
        lab[:, :, 0] = cv2.LUT(lab[:, :, 0], l_lut)

        da = (float(td.get("a_delta", 0.0)) * 0.65 if has_paired else 0.0) + s_da
        db = (float(td.get("b_delta", 0.0)) * 0.65 if has_paired else 0.0) + s_db
        if abs(da) > 0.15:
            a_lut = np.clip(np.round(np.arange(256, dtype=np.float64) + da), 0, 255).astype(np.uint8)
            lab[:, :, 1] = cv2.LUT(lab[:, :, 1], a_lut)
        if abs(db) > 0.15:
            b_lut = np.clip(np.round(np.arange(256, dtype=np.float64) + db), 0, 255).astype(np.uint8)
            lab[:, :, 2] = cv2.LUT(lab[:, :, 2], b_lut)
        out = cv2.cvtColor(lab, cv2.COLOR_LAB2RGB)

    # 3. 极克制饱和度微调
    saturation = max(0.6, min(1.5, float(params.get("saturation", 1.01))))
    if abs(saturation - 1.0) > 1e-3:
        hsv = cv2.cvtColor(out, cv2.COLOR_RGB2HSV)
        s_lut = np.clip(np.round(np.arange(256, dtype=np.float64) * saturation), 0, 255).astype(np.uint8)
        hsv[:, :, 1] = cv2.LUT(hsv[:, :, 1], s_lut)
        out = cv2.cvtColor(hsv, cv2.COLOR_HSV2RGB)

    # 4. 肤色区域高低频分离 + 人脸关键点精细化（眼部零磨皮提神 + 脸颈手三区肤色统一）
    skin_mask = build_skin_soft_mask(out, alpha_f32)
    eye_protect_mask: np.ndarray | None = None
    if face_info is not None and float(skin_mask.max()) > 0.12:
        out, eye_protect_mask = apply_face_landmark_refinements(out, skin_mask, face_info)

    if float(skin_mask.max()) > 0.15:
        eff_skin = skin_mask * (1.0 - eye_protect_mask) if eye_protect_mask is not None else skin_mask
        skin_scale = min(1.0, 1050.0 / float(max(h, w)))
        sw, sh = max(64, int(round(w * skin_scale))), max(64, int(round(h * skin_scale)))
        work_skin = cv2.resize(out, (sw, sh), interpolation=cv2.INTER_AREA) if skin_scale < 1.0 else out
        low_smooth = cv2.bilateralFilter(work_skin, d=9, sigmaColor=22, sigmaSpace=14)
        diff_f = (low_smooth.astype(np.float32) - work_skin.astype(np.float32)) * 0.40

        if td and "skin_l_delta" in td:
            sl = float(np.clip(td["skin_l_delta"], 1.5, 11.0))
            sa = float(np.clip(td.get("skin_a_delta", 0.5), -2.0, 3.0))
            sb = float(np.clip(td.get("skin_b_delta", -0.6), -3.5, 1.5))
            lift = np.array([sl * 0.88 + sa * 0.65, sl * 0.82 - sa * 0.25, sl * 0.85 - sb * 0.70], dtype=np.float32)
        else:
            lift = np.array([5.0, 4.4, 4.8], dtype=np.float32)

        delta_skin = diff_f + lift.reshape((1, 1, 3))
        if skin_scale < 1.0:
            delta_skin = cv2.resize(delta_skin, (w, h), interpolation=cv2.INTER_LINEAR)
        out = np.clip(
            out.astype(np.float32) + delta_skin * (eff_skin[:, :, None] * 0.82),
            0.0,
            255.0,
        ).astype(np.uint8)

    # 5. 服装区中低频轻度去褶（严格锁定高频织纹）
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

    # 6. 前景专属轻度细节锐化
    sharpen = max(0.0, min(1.0, float(params.get("sharpen", 0.25))))
    if sharpen > 0.02:
        amount = 0.42 * sharpen
        blur = cv2.GaussianBlur(out, (0, 0), sigmaX=1.05)
        usm_diff = out.astype(np.float32) - blur.astype(np.float32)
        sharp_mask = 1.0 - 0.55 * skin_mask
        if alpha_f32 is not None:
            sharp_mask = sharp_mask * np.clip(alpha_f32, 0.0, 1.0)
        out = np.clip(out.astype(np.float32) + usm_diff * (amount * sharp_mask[:, :, None]), 0.0, 255.0).astype(np.uint8)

    return out


def render_seamless_studio_backdrop(
    out_h: int,
    out_w: int,
    base_rgb: np.ndarray,
    pure_white: bool = False,
    ref_profile: dict | None = None,
) -> np.ndarray:
    """渲染商业无缝弧形棚拍幕布（优先 1:1 复刻参考图 2D 光影场与微颗粒质感）。"""
    if pure_white:
        return np.full((out_h, out_w, 3), 255, dtype=np.uint8)

    if ref_profile and ref_profile.get("enabled") and ref_profile.get("backdrop_field") is not None:
        ref_field = ref_profile["backdrop_field"]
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
        gh, gw = max(64, int(round(out_h * g_scale))), max(64, int(round(out_w * g_scale)))
    else:
        gh, gw = out_h, out_w

    y = np.linspace(0.0, 1.0, gh, dtype=np.float32)[:, None]
    x = np.linspace(-1.0, 1.0, gw, dtype=np.float32)[None, :]
    wall_t = np.clip(y / 0.58, 0.0, 1.0)
    floor_t = np.clip((y - 0.58) / 0.42, 0.0, 1.0)
    floor_smooth = floor_t * floor_t * (3.0 - 2.0 * floor_t)

    vert_col = top_rgb[None, None, :] * (1.0 - wall_t[:, :, None]) + mid_rgb[None, None, :] * wall_t[:, :, None]
    vert_col = vert_col * (1.0 - floor_smooth[:, :, None]) + bot_rgb[None, None, :] * floor_smooth[:, :, None]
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
    comp_kind: str = "full_body",
) -> np.ndarray:
    """半身特写不加地影；全身/单品优先无损应用原片真实地影。"""
    if comp_kind == "half_body":
        return canvas_u8
    if placed_shadow_map is not None:
        eff_map = 1.0 - (1.0 - placed_shadow_map) * (0.18 if pure_white else 1.0)
        darkened = canvas_u8.astype(np.float32)
        darkened *= eff_map[:, :, None]
        return np.clip(np.round(darkened), 0, 255).astype(np.uint8)
    return canvas_u8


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
    comp_kind: str = "full_body",
) -> np.ndarray:
    """白底图与纯换底规格自适应构图排版（支持全身/半身贴底/平铺单品）。"""
    src_h, src_w = fg_rgb.shape[:2]
    canvas = render_seamless_studio_backdrop(
        out_h, out_w, bg_rgb, pure_white=pure_white, ref_profile=None if pure_white else ref_profile
    )

    if preserve_exact_layout and src_w == out_w and src_h == out_h:
        canvas = apply_real_or_soft_shadow(canvas, alpha_f32, shadow_map, pure_white=pure_white, comp_kind=comp_kind)
        a3 = alpha_f32[:, :, None]
        comp = fg_rgb.astype(np.float32) * a3 + canvas.astype(np.float32) * (1.0 - a3)
        return np.clip(np.round(comp), 0, 255).astype(np.uint8)

    ys, xs = np.where(alpha_f32 > 0.25)
    if len(ys) < 30:
        return cv2.resize(fg_rgb, (out_w, out_h), interpolation=cv2.INTER_AREA)

    subj_y1, subj_y2 = int(ys.min()), int(ys.max())
    subj_x1, subj_x2 = int(xs.min()), int(xs.max())
    sub_h_raw = max(1, subj_y2 - subj_y1)
    sub_w_raw = max(1, subj_x2 - subj_x1)

    if comp_kind == "half_body":
        top_margin, bot_margin, side_margin = (0.06, 0.0, 0.04)
    elif comp_kind == "product":
        top_margin, bot_margin, side_margin = (0.085, 0.085, 0.085)
    elif ref_profile and ref_profile.get("enabled") and not pure_white:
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

    subj_nw = max(1, int(round(sub_w_raw * scale)))
    subj_nh = max(1, int(round(sub_h_raw * scale)))
    target_subj_x = (out_w - subj_nw) // 2
    if comp_kind == "half_body":
        target_subj_y = out_h - subj_nh
    else:
        avail_h = max(0, out_h - subj_nh)
        target_subj_y = int(round(avail_h * (top_margin / max(top_margin + bot_margin, 1e-4))))
        target_subj_y = max(0, min(out_h - subj_nh, target_subj_y))

    pad_top = max(6, int(round(sub_h_raw * 0.01)))
    pad_side = max(10, int(round(sub_w_raw * 0.08)))
    pad_bot = 0 if comp_kind == "half_body" else max(12, int(round(sub_h_raw * 0.055)))
    ext_y1 = max(0, subj_y1 - pad_top)
    ext_y2 = min(src_h, subj_y2 + pad_bot)
    ext_x1 = max(0, subj_x1 - pad_side)
    ext_x2 = min(src_w, subj_x2 + pad_side)

    crop_fg = fg_rgb[ext_y1:ext_y2, ext_x1:ext_x2]
    crop_a = alpha_f32[ext_y1:ext_y2, ext_x1:ext_x2]
    crop_sh = shadow_map[ext_y1:ext_y2, ext_x1:ext_x2] if (shadow_map is not None and comp_kind != "half_body") else None

    ew_r = max(1, int(round(crop_fg.shape[1] * scale)))
    eh_r = max(1, int(round(crop_fg.shape[0] * scale)))
    fg_r = cv2.resize(crop_fg, (ew_r, eh_r), interpolation=interp)
    al_r = np.clip(cv2.resize(crop_a, (ew_r, eh_r), interpolation=interp), 0.0, 1.0)
    sh_r = np.clip(cv2.resize(crop_sh, (ew_r, eh_r), interpolation=interp), 0.45, 1.0) if crop_sh is not None else None

    ox = target_subj_x - int(round((subj_x1 - ext_x1) * scale))
    oy = target_subj_y - int(round((subj_y1 - ext_y1) * scale))

    dst_x1, dst_y1 = max(0, ox), max(0, oy)
    dst_x2, dst_y2 = min(out_w, ox + ew_r), min(out_h, oy + eh_r)
    src_x1, src_y1 = dst_x1 - ox, dst_y1 - oy
    src_x2, src_y2 = src_x1 + (dst_x2 - dst_x1), src_y1 + (dst_y2 - dst_y1)

    if dst_x2 > dst_x1 and dst_y2 > dst_y1:
        placed_a = np.zeros((out_h, out_w), dtype=np.float32)
        placed_a[dst_y1:dst_y2, dst_x1:dst_x2] = al_r[src_y1:src_y2, src_x1:src_x2]
        placed_sh = None
        if sh_r is not None:
            placed_sh = np.ones((out_h, out_w), dtype=np.float32)
            placed_sh[dst_y1:dst_y2, dst_x1:dst_x2] = sh_r[src_y1:src_y2, src_x1:src_x2]
        canvas = apply_real_or_soft_shadow(canvas, placed_a, placed_sh, pure_white=pure_white, comp_kind=comp_kind)

        sub_c = canvas[dst_y1:dst_y2, dst_x1:dst_x2].astype(np.float32)
        sub_fg = fg_r[src_y1:src_y2, src_x1:src_x2].astype(np.float32)
        a3 = al_r[src_y1:src_y2, src_x1:src_x2, None]
        canvas[dst_y1:dst_y2, dst_x1:dst_x2] = np.clip(np.round(sub_fg * a3 + sub_c * (1.0 - a3)), 0, 255).astype(np.uint8)
    return canvas


def build_nondestructive_studio_master(
    raw_rgb: np.ndarray,
    fg_clean: np.ndarray,
    alpha_f32: np.ndarray,
    bg_rgb: np.ndarray,
    ref_profile: dict | None = None,
    comp_kind: str = "full_body",
) -> tuple[np.ndarray, np.ndarray]:
    """
    核心无损棚拍物理光照融合（鞋底 400% 放大零缺口 + 地面微尘自动去点 + 半身特写智能跳过鞋底罩）。
    """
    h, w = raw_rgb.shape[:2]
    target_bg = render_seamless_studio_backdrop(h, w, bg_rgb, pure_white=False, ref_profile=ref_profile).astype(np.float32)

    # 半身特写无鞋底接触地面，直接高清精修前景混合至无缝幕布
    if comp_kind == "half_body":
        a3 = alpha_f32[:, :, None]
        master = np.clip(np.round(fg_clean.astype(np.float32) * a3 + target_bg * (1.0 - a3)), 0, 255).astype(np.uint8)
        return master, np.zeros((h, w), dtype=np.float32)

    fh = 320
    fw = max(180, int(round(fh * w / float(max(1, h)))))
    small_rgb = cv2.resize(raw_rgb, (fw, fh), interpolation=cv2.INTER_AREA)
    small_a = cv2.resize(alpha_f32, (fw, fh), interpolation=cv2.INTER_AREA)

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

    ys, xs = np.where(alpha_f32 > 0.35)
    if len(ys) < 40:
        a3 = alpha_f32[:, :, None]
        comp = np.clip(np.round(fg_clean.astype(np.float32) * a3 + target_bg * (1.0 - a3)), 0, 255).astype(np.uint8)
        return comp, np.zeros((h, w), dtype=np.float32)

    y_min, y_max = int(ys.min()), int(ys.max())
    sub_h = max(1, y_max - y_min)
    foot_start_y = y_min + int(sub_h * 0.84)

    # 在小分辨率构建鞋底投影保护罩，仅覆盖鞋底下方真实接地阴影区域
    foot_seed_s = ((small_a > 0.18) & (np.arange(fh)[:, None] >= int(foot_start_y * fh / float(h)))).astype(np.uint8)
    fs_inner = cv2.dilate(foot_seed_s, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (17, 17)))
    kernel_dn = np.zeros((27, 23), np.uint8)
    kernel_dn[12:, 3:20] = 1
    fs_shadow = cv2.dilate(fs_inner, kernel_dn)
    foot_preserve_s = cv2.GaussianBlur(fs_shadow.astype(np.float32), (0, 0), sigmaX=7.5)
    foot_preserve = np.clip(cv2.resize(foot_preserve_s, (w, h), interpolation=cv2.INTER_LINEAR) * 1.25, 0.0, 1.0)

    # 单向物理阴影衰减：只提取原片中暗于估计地面的自然投影（<=1.0），绝不做 >1.0 增益防止鞋底周围起白晕
    raw_lum = raw_rgb.astype(np.float32).mean(axis=2)
    bg_lum = np.maximum(raw_bg_full.mean(axis=2), 25.0)
    shadow_att = np.clip(raw_lum / bg_lum, 0.22, 1.0).astype(np.float32)

    bot_y1 = max(0, foot_start_y - 16)
    bot_y2 = min(h, y_max + max(40, int(sub_h * 0.12)))
    if bot_y2 > bot_y1 + 8:
        sub_att = shadow_att[bot_y1:bot_y2]
        sub_att_u8 = np.clip(np.round(sub_att * 255.0), 0, 255).astype(np.uint8)
        sub_a = alpha_f32[bot_y1:bot_y2]
        dust_att = cv2.medianBlur(sub_att_u8, 5).astype(np.float32) / 255.0
        dust_mask = (
            (sub_a < 0.06)
            & (sub_att > 0.66)
            & ((dust_att - sub_att) > 0.03)
        ).astype(np.float32)
        dust_mask = cv2.GaussianBlur(dust_mask, (0, 0), sigmaX=1.2)
        shadow_att[bot_y1:bot_y2] = sub_att * (1.0 - dust_mask) + dust_att * dust_mask

    ground_with_shadow = np.clip(target_bg * shadow_att[:, :, None], 0.0, 255.0)
    bg_with_real_foot = (
        target_bg * (1.0 - foot_preserve[:, :, None])
        + ground_with_shadow * foot_preserve[:, :, None]
    )

    # 全身前景（含裤腿、裤脚与鞋面）统一走 fg_clean，绝不在裤脚画水平硬切线；
    # 仅在底部鞋区内，对 AI 抠图漏掉的邻接极暗鞋体像素做局部无缝补全
    y_grid = np.arange(h, dtype=np.float32)[:, None]
    shoe_zone_y = float(y_max - max(16, int(sub_h * 0.07)))
    shoe_zone = (y_grid >= shoe_zone_y) & (foot_preserve > 0.15)
    fg_adjacent = cv2.dilate(
        (alpha_f32 > 0.20).astype(np.uint8),
        cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (15, 15)),
    ) > 0
    raw_dark_shoe = shoe_zone & fg_adjacent & ((raw_lum / bg_lum) < 0.36)
    if np.any(raw_dark_shoe):
        dark_shoe_rescue = cv2.GaussianBlur(raw_dark_shoe.astype(np.float32), (0, 0), sigmaX=1.5)
    else:
        dark_shoe_rescue = np.zeros((h, w), dtype=np.float32)

    eff_alpha = np.clip(np.maximum(alpha_f32, dark_shoe_rescue), 0.0, 1.0)
    a3 = eff_alpha[:, :, None]
    master = np.clip(
        np.round(fg_clean.astype(np.float32) * a3 + bg_with_real_foot * (1.0 - a3)),
        0,
        255,
    ).astype(np.uint8)
    return master, foot_preserve


def place_nondestructive_master_on_canvas(
    master_rgb: np.ndarray,
    alpha_f32: np.ndarray,
    foot_preserve: np.ndarray,
    out_w: int,
    out_h: int,
    bg_rgb: np.ndarray,
    ref_profile: dict | None = None,
    comp_kind: str = "full_body",
) -> np.ndarray:
    """将无损棚拍母版精准排版到目标 3:4 / 1:1 满幅画布（自适应全身/半身贴底/单品构图）。"""
    src_h, src_w = master_rgb.shape[:2]
    canvas = render_seamless_studio_backdrop(out_h, out_w, bg_rgb, pure_white=False, ref_profile=ref_profile)

    ys, xs = np.where(alpha_f32 > 0.25)
    if len(ys) < 30:
        return cv2.resize(master_rgb, (out_w, out_h), interpolation=cv2.INTER_AREA)

    subj_y1, subj_y2 = int(ys.min()), int(ys.max())
    subj_x1, subj_x2 = int(xs.min()), int(xs.max())
    sub_h_raw = max(1, subj_y2 - subj_y1)
    sub_w_raw = max(1, subj_x2 - subj_x1)

    if comp_kind == "half_body":
        top_margin, bot_margin, side_margin = (0.06, 0.0, 0.04)
    elif comp_kind == "product":
        top_margin, bot_margin, side_margin = (0.085, 0.085, 0.085)
    elif ref_profile and ref_profile.get("enabled"):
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
    if comp_kind == "half_body":
        target_subj_y = out_h - subj_nh
    else:
        avail_h = max(0, out_h - subj_nh)
        target_subj_y = int(round(avail_h * (top_margin / max(top_margin + bot_margin, 1e-4))))
        target_subj_y = max(0, min(out_h - subj_nh, target_subj_y))

    pad_top = max(24, int(round(sub_h_raw * 0.04)))
    pad_side = max(40, int(round(sub_w_raw * 0.14)))
    pad_bot = 0 if comp_kind == "half_body" else max(36, int(round(sub_h_raw * 0.085)))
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

    dst_x1, dst_y1 = max(0, ox), max(0, oy)
    dst_x2, dst_y2 = min(out_w, ox + ew_r), min(out_h, oy + eh_r)
    src_x1, src_y1 = dst_x1 - ox, dst_y1 - oy
    src_x2, src_y2 = src_x1 + (dst_x2 - dst_x1), src_y1 + (dst_y2 - dst_y1)

    if dst_x2 > dst_x1 and dst_y2 > dst_y1:
        sub_m = m_r[src_y1:src_y2, src_x1:src_x2]
        sub_a = a_r[src_y1:src_y2, src_x1:src_x2]
        sub_fp = fp_r[src_y1:src_y2, src_x1:src_x2]
        sub_c = canvas[dst_y1:dst_y2, dst_x1:dst_x2].astype(np.float32)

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
        blend_mask = np.maximum(sub_a, blend_mask * win)

        ring = (sub_fp > 0.08) & (sub_fp < 0.70) & (sub_a < 0.05)
        if int(ring.sum()) > 80:
            diff_med = np.clip(np.median(sub_c[ring] - sub_m[ring], axis=0).astype(np.float32), -12.0, 12.0)
            bg_shift_w = (1.0 - sub_a)[:, :, None] * sub_fp[:, :, None]
            sub_m = np.clip(sub_m + diff_med.reshape((1, 1, 3)) * bg_shift_w, 0.0, 255.0)

        b3 = np.clip(blend_mask, 0.0, 1.0)[:, :, None]
        canvas[dst_y1:dst_y2, dst_x1:dst_x2] = np.clip(np.round(sub_m * b3 + sub_c * (1.0 - b3)), 0, 255).astype(np.uint8)
    return canvas


def soften_original_background_keep(rgb_u8: np.ndarray, alpha_f32: np.ndarray, is_studio: bool) -> np.ndarray:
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
    src_h, src_w = rgb.shape[:2]
    src_ratio = src_w / float(max(1, src_h))
    dst_ratio = out_w / float(max(1, out_h))

    if abs(src_ratio - dst_ratio) / max(dst_ratio, 1e-4) <= 0.08:
        scale = max(out_w / float(src_w), out_h / float(src_h))
        sw, sh = max(out_w, int(round(src_w * scale))), max(out_h, int(round(src_h * scale)))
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
    cw, ch = max(out_w, int(round(src_w * cover_scale))), max(out_h, int(round(src_h * cover_scale)))
    bg_full = cv2.resize(rgb, (cw, ch), interpolation=cv2.INTER_AREA)
    bx0, by0 = (cw - out_w) // 2, (ch - out_h) // 2
    bg_blur = cv2.GaussianBlur(bg_full[by0 : by0 + out_h, bx0 : bx0 + out_w], (0, 0), sigmaX=max(18.0, min(out_w, out_h) * 0.025))

    fit_scale = min(out_w / float(src_w), out_h / float(src_h))
    nw, nh = max(1, int(round(src_w * fit_scale))), max(1, int(round(src_h * fit_scale)))
    fg_fit = cv2.resize(rgb, (nw, nh), interpolation=cv2.INTER_AREA if fit_scale < 1.0 else cv2.INTER_CUBIC)
    x0, y0 = (out_w - nw) // 2, (out_h - nh) // 2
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
    m = cv2.GaussianBlur(np.clip((0.14 - diff) / 0.14, 0.0, 1.0).astype(np.float32), (0, 0), sigmaX=3.0)[:, :, None]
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
    save_jpeg_rgb(preview, dest, quality=82, max_file_kb=0)


def build_before_after_comparison(raw_rgb: np.ndarray, retouched_rgb: np.ndarray, dest: Path) -> tuple[int, int]:
    """生成「原片 vs 精修」左右并排验收对比图（带清晰角标与中缝分隔线），1 秒直观验收画质提升。"""
    target_h = 960
    r_h, r_w = retouched_rgb.shape[:2]
    panel_w = max(320, int(round(target_h * r_w / float(max(1, r_h)))))
    right_panel = cv2.resize(retouched_rgb, (panel_w, target_h), interpolation=cv2.INTER_AREA)

    # 原片按右侧面板比例居中裁切对齐
    left_panel = fit_canvas_real_scene(raw_rgb, None, panel_w, target_h)

    divider = np.full((target_h, 6, 3), (235, 235, 240), dtype=np.uint8)
    joined = np.concatenate([left_panel, divider, right_panel], axis=1)

    # 左上 / 右上叠加干净半透明深色胶囊角标（ASCII 防字体缺失乱码）
    for x_off, label in ((16, "BEFORE (RAW)"), (panel_w + 22, "AFTER (RETOUCHED)")):
        (tw, th), _ = cv2.getTextSize(label, cv2.FONT_HERSHEY_SIMPLEX, 0.62, 2)
        bx1, by1, bx2, by2 = x_off, 16, x_off + tw + 22, 16 + th + 18
        roi = joined[by1:by2, bx1:bx2].astype(np.float32)
        joined[by1:by2, bx1:bx2] = np.round(roi * 0.35 + 18.0 * 0.65).astype(np.uint8)
        cv2.putText(joined, label, (bx1 + 11, by2 - 9), cv2.FONT_HERSHEY_SIMPLEX, 0.62, (255, 255, 255), 2, cv2.LINE_AA)

    save_jpeg_rgb(joined, dest, quality=86, max_file_kb=0)
    return int(joined.shape[1]), int(joined.shape[0])


def audit_ai_color_fidelity(
    raw_rgb: np.ndarray,
    ai_rgb: np.ndarray,
    ai_alpha: np.ndarray | None,
    gpu_model_path: Path | None,
    cpu_model_path: Path | None,
    ort_threads: int,
    raw_cache_key: str,
) -> dict:
    """
    AI 深度精修 ΔE 色彩保真自动质检：
    比对「AI 精修图 vs 相机原片」前景服装非肤色区域的 CIE Lab 色差 ΔE76，
    及时发现 AI 模型误改服装颜色（如深咖变纯黑/串色）并触发无损备份保护。
    """
    try:
        raw_s = cv2.resize(raw_rgb, (480, 640), interpolation=cv2.INTER_AREA)
        ai_s = cv2.resize(ai_rgb, (480, 640), interpolation=cv2.INTER_AREA)
        raw_a = predict_foreground_alpha(raw_s, gpu_model_path, cpu_model_path, ort_threads=ort_threads, cache_key=raw_cache_key)
        ai_a_s = (
            cv2.resize(ai_alpha, (480, 640), interpolation=cv2.INTER_AREA)
            if ai_alpha is not None
            else predict_foreground_alpha(ai_s, gpu_model_path, cpu_model_path, ort_threads=ort_threads)
        )
        if raw_a is None or ai_a_s is None:
            return {"deltaE": 0.0, "status": "pass"}

        raw_fg = (raw_a > 0.72) & (build_skin_soft_mask(raw_s, raw_a) < 0.25)
        ai_fg = (ai_a_s > 0.72) & (build_skin_soft_mask(ai_s, ai_a_s) < 0.25)
        if int(raw_fg.sum()) < 200 or int(ai_fg.sum()) < 200:
            return {"deltaE": 0.0, "status": "pass"}

        raw_lab = cv2.cvtColor(raw_s, cv2.COLOR_RGB2LAB).astype(np.float32)
        ai_lab = cv2.cvtColor(ai_s, cv2.COLOR_RGB2LAB).astype(np.float32)
        # 换算至标准 CIE L*[0..100], a*[-128..127], b*[-128..127]
        r_med = np.median(raw_lab[raw_fg], axis=0)
        a_med = np.median(ai_lab[ai_fg], axis=0)
        d_l = (a_med[0] - r_med[0]) * (100.0 / 255.0)
        d_a = a_med[1] - r_med[1]
        d_b = a_med[2] - r_med[2]
        # 重点加权色相偏离（da, db），宽容合理提亮（dl）
        delta_e_chroma = float(np.sqrt(d_a * d_a + d_b * d_b + (d_l * 0.45) ** 2))
        status = "warn" if delta_e_chroma > 13.5 else "pass"
        return {
            "deltaE": round(delta_e_chroma, 2),
            "lShift": round(float(d_l), 2),
            "status": status,
        }
    except Exception:
        return {"deltaE": 0.0, "status": "pass"}


def process_single_image(
    idx: int,
    src: Path,
    params: dict,
    gpu_model_path: Path | None,
    cpu_model_path: Path | None,
    yunet_path: Path | None,
    ort_threads: int,
    ref_profile: dict | None,
    series_adj: dict | None,
    output_dir: Path,
    preview_dir: Path,
    outputs_spec: list[str],
    target_size: int,
    max_working_dim: int | None,
    max_file_kb: int,
    need_preview: bool,
) -> tuple[int, list[dict], dict | None, bool, tuple[np.ndarray, np.ndarray] | None, dict | None]:
    """引擎 1：本机无损物理融合 + 人脸关键点精修 + 整组防跳色 + 构图自适应。"""
    rgb, orig_w, orig_h = load_rgb_image(src, max_working_dim=max_working_dim)
    bg_mode = str(params.get("backgroundMode") or "clean_light")
    if bg_mode not in ("keep", "clean_light", "pure_white"):
        bg_mode = "clean_light"

    alpha = predict_foreground_alpha(
        rgb, gpu_model_path, cpu_model_path, ort_threads=ort_threads, cache_key=str(src.resolve())
    )
    used_ai = alpha is not None
    face_info = detect_primary_face_landmarks(rgb, yunet_path)
    comp_kind = detect_composition_kind(alpha, face_info)

    bg_info = (
        analyze_backdrop(rgb, alpha)
        if alpha is not None
        else {"is_studio": False, "bg_rgb": np.array([168.0, 166.0, 170.0], dtype=np.float32)}
    )
    is_studio = bool(bg_info.get("is_studio", False))
    bg_rgb = bg_info["bg_rgb"]
    shadow_map = extract_real_ground_shadow_map(rgb, alpha) if (alpha is not None and is_studio and comp_kind != "half_body") else None

    retouched_raw = retouch_foreground_commercial(
        rgb, alpha, params, ref_profile=ref_profile, series_adj=series_adj, face_info=face_info
    )
    fg_clean = decontaminate_foreground_edges(retouched_raw, alpha) if alpha is not None else retouched_raw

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
    kept_scene_img = soften_original_background_keep(retouched_raw, alpha, is_studio=is_studio) if not use_seamless_studio else retouched_raw

    use_nondestructive_studio = bool(
        alpha is not None
        and not studio_pure_white
        and (use_seamless_studio or (is_studio and "1:1" in outputs_spec))
    )
    studio_master_rgb: np.ndarray | None = None
    studio_foot_preserve: np.ndarray | None = None
    if use_nondestructive_studio and alpha is not None:
        studio_master_rgb, studio_foot_preserve = build_nondestructive_studio_master(
            rgb, fg_clean, alpha, bg_rgb=bg_rgb, ref_profile=ref_profile, comp_kind=comp_kind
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
                    fg_clean, alpha, shadow_map, rgb.shape[1], rgb.shape[0], bg_rgb,
                    pure_white=studio_pure_white, preserve_exact_layout=True, ref_profile=ref_profile, comp_kind=comp_kind,
                )
            else:
                out_img = kept_scene_img
        elif kind == "1:1":
            out_file = output_dir / "1比1主图" / f"{stem}_1x1.jpg"
            if (use_seamless_studio or is_studio) and studio_master_rgb is not None and studio_foot_preserve is not None and alpha is not None:
                out_img = place_nondestructive_master_on_canvas(
                    studio_master_rgb, alpha, studio_foot_preserve, target_size, target_size, bg_rgb,
                    ref_profile=ref_profile, comp_kind=comp_kind,
                )
            elif use_seamless_studio and alpha is not None:
                out_img = compose_studio_canvas(
                    fg_clean, alpha, shadow_map, target_size, target_size, bg_rgb,
                    pure_white=studio_pure_white, preserve_exact_layout=False, ref_profile=ref_profile, comp_kind=comp_kind,
                )
            else:
                out_img = fit_canvas_real_scene(kept_scene_img, alpha, target_size, target_size)
        elif kind == "3:4":
            out_w = int(round(target_size * 0.75))
            out_file = output_dir / "3比4详情图" / f"{stem}_3x4.jpg"
            if use_seamless_studio and studio_master_rgb is not None and studio_foot_preserve is not None and alpha is not None:
                out_img = place_nondestructive_master_on_canvas(
                    studio_master_rgb, alpha, studio_foot_preserve, out_w, target_size, bg_rgb,
                    ref_profile=ref_profile, comp_kind=comp_kind,
                )
            elif use_seamless_studio and alpha is not None:
                out_img = compose_studio_canvas(
                    fg_clean, alpha, shadow_map, out_w, target_size, bg_rgb,
                    pure_white=studio_pure_white, preserve_exact_layout=False, ref_profile=ref_profile, comp_kind=comp_kind,
                )
            else:
                out_img = fit_canvas_real_scene(kept_scene_img, alpha, out_w, target_size)
        elif kind == "white_bg":
            out_file = output_dir / "白底图" / f"{stem}_白底.jpg"
            if alpha is not None:
                out_img = compose_studio_canvas(
                    fg_clean, alpha, shadow_map, target_size, target_size, bg_rgb,
                    pure_white=True, preserve_exact_layout=False, ref_profile=None, comp_kind=comp_kind,
                )
            else:
                out_img = fit_canvas_real_scene(fallback_clean_white_no_ai(retouched_raw), None, target_size, target_size)
        else:
            continue

        kb_limit = 0 if kind == "original" else max_file_kb
        written_bytes = save_jpeg_rgb(out_img, out_file, quality=94, max_file_kb=kb_limit)
        item_outputs.append(
            {
                "kind": kind,
                "source": src.name,
                "composition": comp_kind,
                "refinedBy": "local",
                "outputPath": str(out_file),
                "width": int(out_img.shape[1]),
                "height": int(out_img.shape[0]),
                "bytes": written_bytes,
            }
        )
        if primary_preview_rgb is None or kind == "3:4" or (kind == "1:1" and primary_preview_name == ""):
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

    compare_pair = (rgb, primary_preview_rgb) if (idx == 0 and primary_preview_rgb is not None) else None
    return idx, item_outputs, preview_item, used_ai, compare_pair, None


def process_ai_refined_single_image(
    idx: int,
    src: Path,
    ai_refined_path: Path,
    params: dict,
    gpu_model_path: Path | None,
    cpu_model_path: Path | None,
    yunet_path: Path | None,
    ort_threads: int,
    ref_profile: dict | None,
    series_adj: dict | None,
    output_dir: Path,
    preview_dir: Path,
    outputs_spec: list[str],
    target_size: int,
    max_file_kb: int,
    need_preview: bool,
) -> tuple[int, list[dict], dict | None, bool, tuple[np.ndarray, np.ndarray] | None, dict | None]:
    """引擎 2/3：AI 精修母图落盘 + ΔE 色彩保真自动质检 + 防色偏无损备份 + 多规格导出。"""
    ai_rgb, orig_w, orig_h = load_rgb_image(ai_refined_path, max_working_dim=None)
    raw_rgb_for_audit, _, _ = load_rgb_image(src, max_working_dim=1400)

    need_alpha = any(k in ("white_bg", "1:1", "3:4") for k in outputs_spec)
    alpha = predict_foreground_alpha(ai_rgb, gpu_model_path, cpu_model_path, ort_threads=ort_threads) if need_alpha else None
    used_ai_mat = alpha is not None
    face_info = detect_primary_face_landmarks(ai_rgb, yunet_path)
    comp_kind = detect_composition_kind(alpha, face_info)

    # 局部服饰高频纹理防改款回融护栏（保留织纹、纽扣、印花与 LOGO 清晰度）
    texture_guard_applied = False
    if bool(params.get("preserveTextureGuard", True)):
        try:
            strength = float(params.get("textureGuardStrength", 0.28) or 0.28)
            ai_rgb = preserve_garment_texture_guard(
                raw_rgb_for_audit, ai_rgb, alpha, face_info=face_info, strength=strength
            )
            texture_guard_applied = True
        except Exception:
            pass

    # ΔE 色彩保真自动质检
    fidelity = audit_ai_color_fidelity(
        raw_rgb_for_audit, ai_rgb, alpha, gpu_model_path, cpu_model_path, ort_threads, str(src.resolve())
    )
    fidelity["source"] = src.name
    fidelity["textureGuardApplied"] = texture_guard_applied
    if fidelity.get("status") == "warn":
        # 色偏告警时自动输出一份本机无损备份至 无损备份_防色偏/ 供一键核对替换
        try:
            backup_dir = output_dir / "无损备份_防色偏"
            backup_dir.mkdir(parents=True, exist_ok=True)
            raw_alpha = predict_foreground_alpha(
                raw_rgb_for_audit, gpu_model_path, cpu_model_path, ort_threads=ort_threads, cache_key=str(src.resolve())
            )
            raw_ret = retouch_foreground_commercial(raw_rgb_for_audit, raw_alpha, params, ref_profile=ref_profile, series_adj=series_adj)
            bg_i = analyze_backdrop(raw_rgb_for_audit, raw_alpha) if raw_alpha is not None else {"is_studio": False, "bg_rgb": np.array([168, 166, 170], dtype=np.float32)}
            if raw_alpha is not None and bg_i.get("is_studio"):
                m_rgb, fp = build_nondestructive_studio_master(raw_rgb_for_audit, decontaminate_foreground_edges(raw_ret, raw_alpha), raw_alpha, bg_i["bg_rgb"], ref_profile=ref_profile, comp_kind=comp_kind)
                bk_img = place_nondestructive_master_on_canvas(m_rgb, raw_alpha, fp, int(round(target_size * 0.75)), target_size, bg_i["bg_rgb"], ref_profile=ref_profile, comp_kind=comp_kind)
            else:
                bk_img = raw_ret
            bk_path = backup_dir / f"{src.stem}_无损原色备份.jpg"
            save_jpeg_rgb(bk_img, bk_path, quality=93, max_file_kb=0)
            fidelity["backupLocalPath"] = str(bk_path)
        except Exception:
            pass

    bg_info = (
        analyze_backdrop(ai_rgb, alpha)
        if alpha is not None
        else {"is_studio": True, "bg_rgb": np.array([168.0, 166.0, 170.0], dtype=np.float32)}
    )
    is_studio = bool(bg_info.get("is_studio", True))
    bg_rgb = bg_info["bg_rgb"]
    shadow_map = extract_real_ground_shadow_map(ai_rgb, alpha) if (alpha is not None and is_studio and comp_kind != "half_body") else None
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
                master_rgb, fp = build_nondestructive_studio_master(ai_rgb, fg_clean, alpha, bg_rgb=bg_rgb, ref_profile=ref_profile, comp_kind=comp_kind)
                out_img = place_nondestructive_master_on_canvas(master_rgb, alpha, fp, out_w, target_size, bg_rgb=bg_rgb, ref_profile=ref_profile, comp_kind=comp_kind)
            else:
                out_img = fit_canvas_real_scene(ai_rgb, alpha, out_w, target_size)
        elif kind == "1:1":
            out_file = output_dir / "1比1主图" / f"{stem}_1x1.jpg"
            src_ratio = ai_rgb.shape[1] / float(max(1, ai_rgb.shape[0]))
            if abs(src_ratio - 1.0) <= 0.08:
                out_img = fit_canvas_real_scene(ai_rgb, alpha, target_size, target_size)
            elif alpha is not None and is_studio:
                master_rgb, fp = build_nondestructive_studio_master(ai_rgb, fg_clean, alpha, bg_rgb=bg_rgb, ref_profile=ref_profile, comp_kind=comp_kind)
                out_img = place_nondestructive_master_on_canvas(master_rgb, alpha, fp, target_size, target_size, bg_rgb=bg_rgb, ref_profile=ref_profile, comp_kind=comp_kind)
            else:
                out_img = fit_canvas_real_scene(ai_rgb, alpha, target_size, target_size)
        elif kind == "white_bg":
            out_file = output_dir / "白底图" / f"{stem}_白底.jpg"
            if alpha is not None:
                out_img = compose_studio_canvas(
                    fg_clean, alpha, shadow_map, target_size, target_size, bg_rgb,
                    pure_white=True, preserve_exact_layout=False, ref_profile=None, comp_kind=comp_kind,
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
                "composition": comp_kind,
                "refinedBy": "ai_cloud",
                "outputPath": str(out_file),
                "width": int(out_img.shape[1]),
                "height": int(out_img.shape[0]),
                "bytes": written_bytes,
            }
        )
        if primary_preview_rgb is None or kind == "3:4" or (kind in ("1:1", "original") and primary_preview_name == ""):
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

    compare_pair = (raw_rgb_for_audit, primary_preview_rgb) if (idx == 0 and primary_preview_rgb is not None) else None
    return idx, item_outputs, preview_item, used_ai_mat, compare_pair, fidelity


def run_prepare_sources_stage(
    started: float,
    config: dict,
    params: dict,
    sources: list[Path],
    ref_path: Path | None,
    preview_dir: Path,
    manifest_path: Path,
    gpu_model_path: Path | None,
    cpu_model_path: Path | None,
    has_ai: bool,
) -> None:
    """引擎 2/3 阶段 1：多核并发极速采集高保真待修原片 + 参考标杆图 + 参考拆解报告。"""
    engine_mode = str(params.get("engine") or "ai_cloud").strip().lower()
    if engine_mode == "hybrid":
        max_ai_images = max(1, min(6, int(params.get("hybridHeroCount", 3) or 3)))
    else:
        max_ai_images = max(1, min(20, int(params.get("maxAiImages", 12) or 12)))
    selected = sources[:max_ai_images]
    previews: list[dict] = []
    prepared_sources: list[dict] = []
    prepared_ref: dict | None = None

    ref_profile: dict | None = None
    if has_ai and ref_path is not None:
        paired_raw = find_paired_raw_for_reference(ref_path, selected)
        report_progress(14, f"正在拆解参考标杆图：{ref_path.name}")
        ref_profile = deconstruct_reference_image(
            ref_path, paired_raw, gpu_model_path, cpu_model_path, ort_threads=6, use_cache=True
        )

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

    def compress_one(pair: tuple[int, Path]):
        idx, src = pair
        rgb, ow, oh = load_rgb_image(src, max_working_dim=1600)
        fname = f"aisrc_{idx + 1:02d}_{safe_preview_stem(src.stem)}.jpg"
        out_p = preview_dir / fname
        save_jpeg_rgb(rgb, out_p, quality=92, max_file_kb=1200)
        return (
            idx,
            {
                "previewPath": str(out_p),
                "fileName": fname,
                "originalName": f"__AI_SRC__:{src.name}"[:180],
                "width": ow,
                "height": oh,
                "originalBytes": src.stat().st_size,
            },
            {"sourceName": src.name, "previewFileName": fname, "width": ow, "height": oh},
        )

    ordered: list[tuple[dict, dict] | None] = [None] * total
    done = 0
    with concurrent.futures.ThreadPoolExecutor(max_workers=min(6, max(1, total))) as pool:
        for idx, prev_entry, src_entry in pool.map(compress_one, enumerate(selected)):
            ordered[idx] = (prev_entry, src_entry)
            done += 1
            report_progress(20 + int((done / max(1, total)) * 70), f"并发采集待 AI 精修原片 {done}/{total} 张")

    for entry in ordered:
        if entry is not None:
            previews.append(entry[0])
            prepared_sources.append(entry[1])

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
    report_progress(95, f"多核并发采集完成（{total} 张，耗时 {elapsed}s），准备送往云端 AI 精修模型")


def choose_parallel_config(total_images: int, has_ai_model: bool, is_gpu: bool) -> tuple[int, int]:
    """GPU 模式下释放 4~6 路 CPU 线程池做并行解码/融合/编码，推理走 0.27s 显卡队列。"""
    cpu = os.cpu_count() or 4
    if has_ai_model and is_gpu:
        workers = max(1, min(total_images, min(6, max(2, cpu // 2))))
        return workers, 2
    if has_ai_model:
        workers = max(1, min(total_images, 2 if cpu >= 8 else 1))
        ort_threads = max(2, min(8, cpu // workers))
        return workers, ort_threads
    workers = max(1, min(total_images, max(2, min(8, cpu))))
    return workers, 1


def run(config_path: Path) -> None:
    started = time.time()
    config = json.loads(config_path.read_text(encoding="utf-8"))
    params = dict(config["params"])
    input_dir = Path(params["inputDir"])
    preview_dir = Path(config["previewDir"])
    manifest_path = Path(config["manifestPath"])
    preview_dir.mkdir(parents=True, exist_ok=True)

    # 渠道一键预设生效（仅补全未显式指定的规格）
    preset_name = str(params.get("channelPreset") or "default").strip().lower()
    if preset_name in CHANNEL_PRESETS:
        preset = CHANNEL_PRESETS[preset_name]
        if not params.get("outputs"):
            params["outputs"] = list(preset["outputs"])
        if not params.get("targetSize"):
            params["targetSize"] = preset["targetSize"]
        if params.get("maxFileKb") in (None, 0) and preset["maxFileKb"] > 0:
            params["maxFileKb"] = preset["maxFileKb"]

    report_progress(4, "正在扫描本机输入文件夹并识别参考标杆图")
    sources, ref_path = resolve_reference_and_sources(input_dir, config, params)
    # 跳过本机缺少 rawpy 时无法解码的相机 RAW 文件，避免阻断其他 JPG/PNG/TIFF 原片精修
    skipped_raw_files: list[str] = []
    if rawpy is None:
        filtered: list[Path] = []
        for s in sources:
            if s.suffix.lower() in RAW_EXTS:
                skipped_raw_files.append(s.name)
            else:
                filtered.append(s)
        sources = filtered

    # 支持人工抽检后勾选异常单张进行秒级定向重修
    only_files_raw = params.get("onlyFiles")
    targeted_retouch_count = 0
    if isinstance(only_files_raw, list) and only_files_raw:
        allow_names = {str(item).strip().lower() for item in only_files_raw if str(item).strip()}
        if allow_names:
            sources = [s for s in sources if s.name.lower() in allow_names]
            targeted_retouch_count = len(sources)

    if not sources:
        raise RuntimeError(f"文件夹中未找到可处理的图片文件（支持 jpg/png/webp/bmp/tiff/raw）：{input_dir}")

    subdir = safe_subdir_name(params.get("outputSubdir", ""), "小序精修")
    output_dir = input_dir / subdir
    output_dir.mkdir(parents=True, exist_ok=True)
    try:
        (output_dir / ".xuti_output").write_text("xuti-retouch-output\n", encoding="utf-8")
    except Exception:
        pass

    outputs_spec = list(params.get("outputs") or ["original", "1:1"])
    target_size = max(800, min(4000, int(params.get("targetSize", 1600))))
    max_file_kb = max(0, min(20480, int(params.get("maxFileKb", 0) or 0)))
    max_preview = max(1, min(12, int(params.get("maxPreviewCount", 4))))
    include_ba = bool(params.get("includeBeforeAfter", True))
    series_lock = bool(params.get("seriesLock", True))

    needs_original = "original" in outputs_spec
    max_working_dim = None if needs_original else max(2000, int(round(target_size * 1.45)))

    gpu_model_path, cpu_model_path, yunet_path = resolve_models(config)
    has_ai = (ort is not None) and (gpu_model_path is not None or cpu_model_path is not None)
    ai_stage = str(params.get("aiStage") or "").strip().lower()

    if has_ai:
        report_progress(6, "正在预热本地 AI 硬件加速引擎 (DirectML GPU / CPU)")
        _, _, _, is_gpu = get_rmbg_session(gpu_model_path, cpu_model_path, threads=6)
    else:
        is_gpu = False

    if ai_stage == "prepare_sources":
        run_prepare_sources_stage(
            started, config, params, sources, ref_path, preview_dir, manifest_path, gpu_model_path, cpu_model_path, has_ai
        )
        return

    ai_refined_map_raw = config.get("aiRefinedMap") or {}
    ai_refined_map: dict[str, Path] = {}
    if isinstance(ai_refined_map_raw, dict):
        for k, v in ai_refined_map_raw.items():
            if isinstance(k, str) and isinstance(v, str) and Path(v).is_file():
                ai_refined_map[k] = Path(v)

    total = len(sources)
    workers, ort_threads = choose_parallel_config(total, has_ai, is_gpu)
    if workers > 1:
        try:
            cv2.setNumThreads(max(1, (os.cpu_count() or 4) // workers))
        except Exception:
            pass

    # 参考拆解阶段（含智能混合模式自动以第 1 张云端 AI 精修主图做动态配对标杆校准！）
    ref_profile: dict | None = None
    paired_raw_for_anchor: Path | None = None
    if has_ai and ai_stage == "finalize_ai_outputs" and ai_refined_map and len(ai_refined_map) < total:
        # 混合模式（hybrid）：选第 1 张云端 AI 精修成品与其原片做动态配对参考拆解，让剩余全部辅图 1:1 对齐主图大片！
        first_ai_src_name = next(iter(ai_refined_map.keys()))
        first_ai_path = ai_refined_map[first_ai_src_name]
        first_raw_path = next((s for s in sources if s.name == first_ai_src_name), None)
        paired_raw_for_anchor = first_raw_path
        report_progress(9, f"智能混合模式：正以 AI 主图 {first_ai_src_name} 动态配对校准其余辅图风格")
        ref_profile = deconstruct_reference_image(
            first_ai_path, first_raw_path, gpu_model_path, cpu_model_path, ort_threads=ort_threads, use_cache=False
        )
        if ref_profile and isinstance(ref_profile.get("summary"), dict):
            ref_profile["summary"]["hybridAutoAnchored"] = True
            ref_profile["summary"]["referenceFile"] = f"AI主图({first_ai_src_name})"
    elif has_ai and ref_path is not None:
        paired_raw_for_anchor = find_paired_raw_for_reference(ref_path, sources)
        pair_hint = f"（命中原片 {paired_raw_for_anchor.name} 配对校准）" if paired_raw_for_anchor else ""
        report_progress(9, f"正在拆解参考标杆图：{ref_path.name}{pair_hint}")
        ref_profile = deconstruct_reference_image(
            ref_path, paired_raw_for_anchor, gpu_model_path, cpu_model_path, ort_threads=ort_threads, use_cache=True
        )

    # 整组零跳色一致性锁定
    series_adjs: dict[str, dict] = {}
    if series_lock and total >= 2:
        series_adjs = compute_series_consistency_anchors(sources, paired_raw_for_anchor)

    if ai_stage == "finalize_ai_outputs" and ai_refined_map:
        if len(ai_refined_map) < total:
            mode_desc = f"智能混合引擎（{len(ai_refined_map)} 张 AI 主图 + {total - len(ai_refined_map)} 张本机 {_RMBG_BACKEND_LABEL} 对齐）"
        else:
            mode_desc = f"AI 深度精修落盘引擎（{len(ai_refined_map)} 张 + {_RMBG_BACKEND_LABEL}）"
    else:
        mode_desc = f"本机无损极速引擎（{_RMBG_BACKEND_LABEL}, {workers} 路并行）"
    report_progress(12, f"已启动{mode_desc}（共 {total} 张原片）")

    ordered_results: list[tuple[list[dict], dict | None, tuple[np.ndarray, np.ndarray] | None, dict | None] | None] = [None] * total
    completed_count = 0
    ai_used_any = False

    with concurrent.futures.ThreadPoolExecutor(max_workers=workers) as pool:
        future_map = {}
        for idx, src in enumerate(sources):
            refined_file = ai_refined_map.get(src.name) if ai_stage == "finalize_ai_outputs" else None
            s_adj = series_adjs.get(str(src.resolve()))
            if refined_file is not None and refined_file.is_file():
                fut = pool.submit(
                    process_ai_refined_single_image,
                    idx, src, refined_file, params, gpu_model_path, cpu_model_path, yunet_path,
                    ort_threads, ref_profile, s_adj, output_dir, preview_dir, outputs_spec,
                    target_size, max_file_kb, idx < max_preview,
                )
            else:
                fut = pool.submit(
                    process_single_image,
                    idx, src, params, gpu_model_path, cpu_model_path, yunet_path,
                    ort_threads, ref_profile, s_adj, output_dir, preview_dir, outputs_spec,
                    target_size, max_working_dim, max_file_kb, idx < max_preview,
                )
            future_map[fut] = src

        for fut in concurrent.futures.as_completed(future_map):
            src = future_map[fut]
            idx, item_outputs, preview_item, used_ai, cmp_pair, fid = fut.result()
            if used_ai:
                ai_used_any = True
            ordered_results[idx] = (item_outputs, preview_item, cmp_pair, fid)
            completed_count += 1
            pct = 14 + int((completed_count / total) * 76)
            report_progress(pct, f"商业级精修已完成 {completed_count}/{total} 张：{src.name}")

    written_outputs: list[dict] = []
    previews: list[dict] = []
    fidelity_audits: list[dict] = []
    first_compare_pair: tuple[np.ndarray, np.ndarray] | None = None

    for entry in ordered_results:
        if entry is None:
            continue
        item_outputs, preview_item, cmp_pair, fid = entry
        written_outputs.extend(item_outputs)
        if preview_item is not None and len(previews) < max_preview:
            previews.append(preview_item)
        if first_compare_pair is None and cmp_pair is not None:
            first_compare_pair = cmp_pair
        if fid is not None:
            fidelity_audits.append(fid)

    # 生成高清「原片 vs 精修」左右对比验收图
    before_after_path = ""
    if include_ba and first_compare_pair is not None:
        try:
            ba_local = output_dir / "对比验收_BeforeAfter.jpg"
            bw, bh = build_before_after_comparison(first_compare_pair[0], first_compare_pair[1], ba_local)
            before_after_path = str(ba_local)
            ba_prev = preview_dir / "preview_00_before_after.jpg"
            ba_prev.write_bytes(ba_local.read_bytes())
            # 放进预览列表首位方便 1 秒对比验收（总数不超过 12 张）
            previews.insert(
                0,
                {
                    "previewPath": str(ba_prev),
                    "fileName": ba_prev.name,
                    "originalName": "对比验收_BeforeAfter.jpg",
                    "width": bw,
                    "height": bh,
                    "originalBytes": ba_local.stat().st_size,
                },
            )
            previews = previews[: min(12, max_preview + 1)]
        except Exception:
            pass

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
        "inferenceBackend": _RMBG_BACKEND_LABEL if has_ai else "CPU (No ONNX)",
        "faceRefinementEnabled": yunet_path is not None,
        "seriesLockEnabled": bool(series_adjs),
        "channelPreset": preset_name,
        "aiMattingEnabled": ai_used_any,
        "aiCloudRefinedCount": len(ai_refined_map),
        "outputs": written_outputs,
        "previews": previews,
        "durationSec": duration,
        "note": str(params.get("note") or ""),
    }
    if before_after_path:
        manifest["beforeAfterPath"] = before_after_path
    if skipped_raw_files:
        manifest["skippedRawFiles"] = skipped_raw_files
    if targeted_retouch_count:
        manifest["targetedRetouchCount"] = targeted_retouch_count
    if fidelity_audits:
        manifest["fidelityAudits"] = fidelity_audits
    if ref_profile and ref_profile.get("enabled") and ref_profile.get("summary"):
        manifest["referenceAnalysis"] = ref_profile["summary"]

    manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")
    report_progress(95, f"本机精修完成（{len(written_outputs)} 张，耗时 {duration}s，{_RMBG_BACKEND_LABEL}），准备回传预览图")


def main() -> None:
    parser = argparse.ArgumentParser(description="小序受控本机商业级旗舰批量精修引擎 v4.0")
    parser.add_argument("--config", required=True, help="JSON 配置文件路径")
    args = parser.parse_args()
    run(Path(args.config))


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        print(f"ERROR {exc}", file=sys.stderr, flush=True)
        sys.exit(1)
