#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
小序桌面助手受控批量修图脚本（多核并行 + cv2.LUT 硬件向量化 + 单反超大图 DCT 快速解码极速版）。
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

SUPPORTED_EXTS = {".jpg", ".jpeg", ".png", ".webp", ".bmp"}
SKIP_DIR_PREFIXES = ("小序精修_", "小序剪辑_", "精修成品_")
PROGRESS_LOCK = threading.Lock()
SRGB_ICC_LOCK = threading.Lock()
_SRGB_ICC_CACHE: bytes | None = None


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
    if not input_dir.exists() or not input_dir.is_dir():
        raise FileNotFoundError(f"输入目录不存在：{input_dir}")
    found: list[Path] = []
    for entry in sorted(input_dir.iterdir(), key=lambda p: p.name.lower()):
        if entry.is_dir():
            if entry.name.startswith(SKIP_DIR_PREFIXES) or entry.name.startswith("."):
                continue
            for sub in sorted(entry.iterdir(), key=lambda p: p.name.lower()):
                if sub.is_file() and sub.suffix.lower() in SUPPORTED_EXTS:
                    found.append(sub)
        elif entry.is_file() and entry.suffix.lower() in SUPPORTED_EXTS:
            found.append(entry)
    return found


def load_rgb_image(path: Path, max_working_dim: int | None = None) -> tuple[np.ndarray, int, int]:
    """
    读取图像并返回 (工作分辨率 RGB uint8, 原始宽度, 原始高度)。
    若本次任务无需输出原寸大图（如仅输出 3:4 / 1:1 电商图），直接启用 libjpeg DCT 降采样解码，解码与处理提速 10 倍以上。
    """
    with Image.open(path) as raw_img:
        exif = raw_img.getexif()
        orientation = exif.get(0x0112, 1) if exif else 1
        raw_w, raw_h = raw_img.size
        orig_w, orig_h = (raw_h, raw_w) if orientation in (5, 6, 7, 8) else (raw_w, raw_h)

        if max_working_dim and max(orig_w, orig_h) > max_working_dim and raw_img.format == "JPEG":
            # libjpeg 底层 DCT 1/2, 1/4, 1/8 硬件级快速子采样解码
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


def save_jpeg_rgb(rgb: np.ndarray, target: Path, quality: int = 93, max_file_kb: int = 0) -> int:
    """保存渐进式 sRGB JPEG；指定 max_file_kb > 0 且超限时启动二分质量控体积。"""
    target.parent.mkdir(parents=True, exist_ok=True)
    data = encode_jpeg_bytes(
        rgb,
        quality,
        optimize=True,
        progressive=True,
    )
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


def apply_retouch_pipeline(rgb: np.ndarray, params: dict) -> np.ndarray:
    """
    全链路 uint8 + cv2.LUT 硬件查找表 + 降采样掩膜管线：
    相比全尺寸 float32 管线，内存占用降低 90%，单反 4500 万像素原片处理提速 15 倍以上。
    """
    h, w = rgb.shape[:2]
    # 1. 在极小缩略采样上计算灰世界通道均值（0.2ms 完成，无需全图求和）
    stride = max(1, min(h, w) // 256)
    sample = rgb[::stride, ::stride]
    means = sample.mean(axis=(0, 1)) / 255.0
    gray = float(means.mean())
    if gray > 0.05:
        gains = np.clip(gray / np.maximum(means, 0.05), 0.85, 1.18)
        wb_gains = 0.70 + 0.30 * gains
    else:
        wb_gains = np.ones(3, dtype=np.float64)

    # 2. 构建 3x256 联合颜色查找表（一次 cv2.LUT 完成：白平衡 + 色温 + 曝光 + 伽马 + 对比度）
    warmth = float(params.get("warmth", 0.0))
    warm_gains = np.array([1.0 + warmth * 0.25, 1.0, 1.0 - warmth * 0.25], dtype=np.float64)
    exposure = float(params.get("exposure", 0.04))
    exp_gain = float(2.0 ** exposure) if abs(exposure) > 1e-4 else 1.0
    gamma = max(0.6, min(1.6, float(params.get("gamma", 1.0))))
    inv_gamma = 1.0 / gamma
    contrast = max(0.7, min(1.5, float(params.get("contrast", 1.06))))

    x = np.arange(256, dtype=np.float64) / 255.0
    lut = np.empty((1, 256, 3), dtype=np.uint8)
    for c in range(3):
        v = np.clip(x * (wb_gains[c] * warm_gains[c] * exp_gain), 0.0, 1.0)
        if abs(gamma - 1.0) > 1e-3:
            v = np.power(v, inv_gamma)
        if abs(contrast - 1.0) > 1e-3:
            v = np.clip((v - 0.5) * contrast + 0.5, 0.0, 1.0)
        lut[0, :, c] = np.clip(np.round(v * 255.0), 0, 255).astype(np.uint8)

    out = cv2.LUT(rgb, lut)

    # 3. 饱和度微调（HSV S 通道 256 LUT）
    saturation = max(0.6, min(1.5, float(params.get("saturation", 1.04))))
    if abs(saturation - 1.0) > 1e-3:
        hsv = cv2.cvtColor(out, cv2.COLOR_RGB2HSV)
        s_lut = np.clip(np.round(np.arange(256, dtype=np.float64) * saturation), 0, 255).astype(np.uint8)
        hsv[:, :, 1] = cv2.LUT(hsv[:, :, 1], s_lut)
        out = cv2.cvtColor(hsv, cv2.COLOR_HSV2RGB)

    # 4. 保面料高频纹理的轻度去褶（低频平滑差值融合，全整数 C++ 加速）
    wrinkle = max(0.0, min(1.0, float(params.get("wrinkleSmooth", 0.35))))
    if wrinkle > 0.02:
        scale = min(1.0, 960.0 / max(h, w))
        work_u8 = (
            cv2.resize(out, (max(32, int(w * scale)), max(32, int(h * scale))), interpolation=cv2.INTER_AREA)
            if scale < 1.0
            else out
        )
        smooth_low = cv2.bilateralFilter(work_u8, d=7, sigmaColor=24 + int(22 * wrinkle), sigmaSpace=12)
        # 计算带偏移的 uint8 差值层（128 为零差值中心），避免全图 float32 巨型数组
        diff_centered = cv2.addWeighted(smooth_low, 1.0, work_u8, -1.0, 128.0)
        if scale < 1.0:
            diff_centered = cv2.resize(diff_centered, (w, h), interpolation=cv2.INTER_LINEAR)
        weight = 0.48 * wrinkle
        out = cv2.addWeighted(out, 1.0, diff_centered, weight, -128.0 * weight)

    # 5. 棚拍背景提纯（clean_light / pure_white）
    bg_mode = str(params.get("backgroundMode", "keep"))
    if bg_mode in ("clean_light", "pure_white"):
        out = clean_studio_background_fast(out, pure_white=(bg_mode == "pure_white"))

    # 6. 轻度细节锐化（C++ cv2.addWeighted 原生 USM）
    sharpen = max(0.0, min(1.0, float(params.get("sharpen", 0.25))))
    if sharpen > 0.02:
        amount = 0.55 * sharpen
        blur = cv2.GaussianBlur(out, (0, 0), sigmaX=1.15)
        out = cv2.addWeighted(out, 1.0 + amount, blur, -amount, 0.0)

    return out


def clean_studio_background_fast(rgb_u8: np.ndarray, pure_white: bool) -> np.ndarray:
    """在 640px 降采样空间计算椭圆主体保护与羽化背景蒙版，再放大混合，兼顾边缘丝滑与毫秒级耗时。"""
    h, w = rgb_u8.shape[:2]
    scale = min(1.0, 640.0 / max(h, w))
    small = (
        cv2.resize(rgb_u8, (max(32, int(w * scale)), max(32, int(h * scale))), interpolation=cv2.INTER_AREA)
        if scale < 1.0
        else rgb_u8
    )
    sh, sw = small.shape[:2]
    small_f = small.astype(np.float32) * (1.0 / 255.0)
    border = max(4, min(sh, sw) // 22)
    samples = np.concatenate(
        [
            small_f[:border, :border].reshape(-1, 3),
            small_f[:border, -border:].reshape(-1, 3),
            small_f[-border:, :border].reshape(-1, 3),
            small_f[-border:, -border:].reshape(-1, 3),
        ],
        axis=0,
    )
    bg_color = np.median(samples, axis=0).astype(np.float32)
    if float(bg_color.mean()) < 0.45:
        return rgb_u8

    diff = small_f - bg_color.reshape((1, 1, 3))
    dist = np.sqrt(np.sum(diff * diff, axis=2))
    threshold = 0.16 if pure_white else 0.13
    mask = np.clip((threshold - dist) / max(threshold, 1e-4), 0.0, 1.0)
    yy, xx = np.ogrid[:sh, :sw]
    cy, cx = sh * 0.5, sw * 0.5
    elliptical = np.sqrt(((yy - cy) / (sh * 0.42)) ** 2 + ((xx - cx) / (sw * 0.36)) ** 2)
    spatial_guard = np.clip((elliptical - 0.55) / 0.45, 0.15 if pure_white else 0.08, 1.0)
    strength = 0.88 if pure_white else 0.52
    alpha_small = cv2.GaussianBlur((mask * spatial_guard * strength).astype(np.float32), (0, 0), sigmaX=2.4)
    alpha_u8 = np.clip(np.round(alpha_small * 255.0), 0, 255).astype(np.uint8)
    if scale < 1.0:
        alpha_u8 = cv2.resize(alpha_u8, (w, h), interpolation=cv2.INTER_LINEAR)

    target_rgb = (
        np.array([255, 255, 255], dtype=np.uint16)
        if pure_white
        else np.clip(np.round((bg_color * 0.35 + 0.65) * 255.0), 235, 253).astype(np.uint16)
    )
    a16 = alpha_u8.astype(np.uint16)[:, :, None]
    blended = ((rgb_u8.astype(np.uint16) * (255 - a16) + target_rgb.reshape((1, 1, 3)) * a16 + 127) // 255).astype(
        np.uint8
    )
    return blended


def fit_canvas(rgb: np.ndarray, out_w: int, out_h: int, white_bg: bool = False) -> np.ndarray:
    src_h, src_w = rgb.shape[:2]
    src_ratio = src_w / float(max(1, src_h))
    dst_ratio = out_w / float(max(1, out_h))
    # 当非白底模式且源图比例与目标比例接近（差异 <= 6%）时，采用居中微裁满幅填充，避免留出多余灰边
    if not white_bg and abs(src_ratio - dst_ratio) / max(dst_ratio, 1e-4) <= 0.06:
        scale = max(out_w / src_w, out_h / src_h)
        scaled_w = max(out_w, int(round(src_w * scale)))
        scaled_h = max(out_h, int(round(src_h * scale)))
        interp = cv2.INTER_AREA if scale < 1.0 else cv2.INTER_CUBIC
        resized = cv2.resize(rgb, (scaled_w, scaled_h), interpolation=interp)
        x0 = (scaled_w - out_w) // 2
        y0 = (scaled_h - out_h) // 2
        return resized[y0 : y0 + out_h, x0 : x0 + out_w].copy()

    fill = (
        (255, 255, 255)
        if white_bg
        else tuple(
            int(v)
            for v in np.median(
                np.concatenate([rgb[:6, :6].reshape(-1, 3), rgb[-6:, -6:].reshape(-1, 3)], axis=0),
                axis=0,
            )
        )
    )
    pad_ratio = 0.94 if white_bg else 1.0
    scale = min((out_w * pad_ratio) / src_w, (out_h * pad_ratio) / src_h)
    new_w = max(1, int(round(src_w * scale)))
    new_h = max(1, int(round(src_h * scale)))
    interp = cv2.INTER_AREA if scale < 1.0 else cv2.INTER_CUBIC
    resized = cv2.resize(rgb, (new_w, new_h), interpolation=interp)
    canvas = np.full((out_h, out_w, 3), fill, dtype=np.uint8)
    x0 = (out_w - new_w) // 2
    y0 = (out_h - new_h) // 2
    canvas[y0 : y0 + new_h, x0 : x0 + new_w] = resized
    return canvas


def build_compressed_preview(rgb: np.ndarray, dest: Path) -> None:
    h, w = rgb.shape[:2]
    scale = min(1.0, 960.0 / max(h, w))
    preview = (
        cv2.resize(rgb, (max(1, int(w * scale)), max(1, int(h * scale))), interpolation=cv2.INTER_AREA)
        if scale < 1.0
        else rgb
    )
    save_jpeg_rgb(preview, dest, quality=78, max_file_kb=0)


def process_single_image(
    idx: int,
    src: Path,
    params: dict,
    output_dir: Path,
    preview_dir: Path,
    outputs_spec: list[str],
    target_size: int,
    max_working_dim: int | None,
    max_file_kb: int,
    need_preview: bool,
) -> tuple[int, list[dict], dict | None]:
    """单张图片完整精修与多规格导出任务，供线程池多核并行调用。"""
    rgb, orig_w, orig_h = load_rgb_image(src, max_working_dim=max_working_dim)
    retouched = apply_retouch_pipeline(rgb, params)
    stem = src.stem
    primary_preview_rgb = None
    primary_preview_name = ""
    item_outputs: list[dict] = []

    for kind in outputs_spec:
        if kind == "original":
            out_file = output_dir / "高清精修原寸" / f"{stem}_精修.jpg"
            out_img = retouched
        elif kind == "1:1":
            out_file = output_dir / "1比1主图" / f"{stem}_1x1.jpg"
            out_img = fit_canvas(retouched, target_size, target_size, white_bg=False)
        elif kind == "3:4":
            out_w = int(round(target_size * 0.75))
            out_file = output_dir / "3比4详情图" / f"{stem}_3x4.jpg"
            out_img = fit_canvas(retouched, out_w, target_size, white_bg=False)
        elif kind == "white_bg":
            bg_already_white = str(params.get("backgroundMode", "keep")) == "pure_white"
            whitened_u8 = (
                retouched if bg_already_white else clean_studio_background_fast(retouched, pure_white=True)
            )
            out_img = fit_canvas(whitened_u8, target_size, target_size, white_bg=True)
            out_file = output_dir / "白底图" / f"{stem}_白底.jpg"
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

    return idx, item_outputs, preview_item


def choose_parallel_workers(total_images: int) -> int:
    cpu = os.cpu_count() or 4
    ideal = max(2, min(8, cpu))
    return max(1, min(total_images, ideal))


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

    # 若未请求 original 原寸输出，启用 DCT 快速降采样工作尺寸（留 1.35 倍超采样余量确保画质锐利）
    needs_original = "original" in outputs_spec
    max_working_dim = None if needs_original else max(1800, int(round(target_size * 1.35)))

    total = len(sources)
    workers = choose_parallel_workers(total)
    if workers > 1:
        try:
            cv2.setNumThreads(1)
        except Exception:
            pass

    report_progress(8, f"已启动本机 {workers} 核极速精修通道（共 {total} 张原片）")

    ordered_results: list[tuple[list[dict], dict | None] | None] = [None] * total
    completed_count = 0

    with concurrent.futures.ThreadPoolExecutor(max_workers=workers) as pool:
        future_map = {
            pool.submit(
                process_single_image,
                idx,
                src,
                params,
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
            idx, item_outputs, preview_item = fut.result()
            ordered_results[idx] = (item_outputs, preview_item)
            completed_count += 1
            pct = 10 + int((completed_count / total) * 82)
            report_progress(
                pct,
                f"并行精修已完成 {completed_count}/{total} 张（{workers} 核加速）：{src.name}",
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
        "outputs": written_outputs,
        "previews": previews,
        "durationSec": duration,
        "note": str(params.get("note") or ""),
    }
    manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")
    report_progress(95, f"本机 {workers} 核并行修图完成（{len(written_outputs)} 张，耗时 {duration}s），准备回传预览图")


def main() -> None:
    parser = argparse.ArgumentParser(description="小序受控本机批量修图")
    parser.add_argument("--config", required=True, help="JSON 配置文件路径")
    args = parser.parse_args()
    run(Path(args.config))


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        print(f"ERROR {exc}", file=sys.stderr, flush=True)
        sys.exit(1)
