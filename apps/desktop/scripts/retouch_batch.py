#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
小序桌面助手受控批量修图脚本（多核并行加速版）。
仅接受 --config <config.json> 结构化参数，只读原始素材并输出至独立子目录，同时生成压缩预览图供网页端展示与验收。
"""

import argparse
import concurrent.futures
import datetime
import io
import json
import os
import sys
import threading
import time
from pathlib import Path

import cv2
import numpy as np
from PIL import Image, ImageOps

SUPPORTED_EXTS = {".jpg", ".jpeg", ".png", ".webp", ".bmp"}
SKIP_DIR_PREFIXES = ("小序精修_", "小序剪辑_")
PROGRESS_LOCK = threading.Lock()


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
            # 最多下钻一层子文件夹（跳过系统与输出目录），避免无限遍历
            for sub in sorted(entry.iterdir(), key=lambda p: p.name.lower()):
                if sub.is_file() and sub.suffix.lower() in SUPPORTED_EXTS:
                    found.append(sub)
        elif entry.is_file() and entry.suffix.lower() in SUPPORTED_EXTS:
            found.append(entry)
    return found


def load_rgb_image(path: Path) -> np.ndarray:
    with Image.open(path) as img:
        transposed = ImageOps.exif_transpose(img)
        if transposed.mode in ("RGBA", "LA") or (
            transposed.mode == "P" and "transparency" in transposed.info
        ):
            rgba = transposed.convert("RGBA")
            bg = Image.new("RGBA", rgba.size, (255, 255, 255, 255))
            composited = Image.alpha_composite(bg, rgba).convert("RGB")
            return np.array(composited, dtype=np.uint8)
        return np.array(transposed.convert("RGB"), dtype=np.uint8)


def encode_jpeg_bytes(rgb: np.ndarray, quality: int) -> bytes:
    buf = io.BytesIO()
    Image.fromarray(rgb, mode="RGB").save(
        buf,
        format="JPEG",
        quality=quality,
        subsampling=0 if quality >= 94 else 2,
        optimize=True,
    )
    return buf.getvalue()


def save_jpeg_rgb(rgb: np.ndarray, target: Path, quality: int = 95, max_file_kb: int = 0) -> int:
    """保存 RGB 图像为 JPEG；若指定 max_file_kb > 0，自动递减质量控制单张文件体积符合平台要求。"""
    target.parent.mkdir(parents=True, exist_ok=True)
    data = encode_jpeg_bytes(rgb, quality)
    if max_file_kb and max_file_kb > 0:
        limit_bytes = max_file_kb * 1024
        if len(data) > limit_bytes:
            low_q, high_q = 52, min(quality - 2, 92)
            best = data
            while low_q <= high_q:
                mid_q = (low_q + high_q) // 2
                candidate = encode_jpeg_bytes(rgb, mid_q)
                best = candidate
                if len(candidate) <= limit_bytes:
                    low_q = mid_q + 1
                else:
                    high_q = mid_q - 1
            data = best
    target.write_bytes(data)
    return len(data)


def apply_retouch_pipeline(rgb: np.ndarray, params: dict) -> np.ndarray:
    img = rgb.astype(np.float32) * (1.0 / 255.0)

    # 1. 温和灰世界自动白平衡（保留 70% 原片影棚氛围，防止服饰偏色）
    means = img.mean(axis=(0, 1))
    gray = float(means.mean())
    if gray > 0.05:
        gains = np.clip(gray / np.maximum(means, 0.05), 0.85, 1.18)
        blended_gains = (0.70 + 0.30 * gains).astype(np.float32)
        img = np.clip(img * blended_gains.reshape((1, 1, 3)), 0.0, 1.0)

    # 2. 色温偏移与曝光/伽马调节
    warmth = float(params.get("warmth", 0.0))
    if abs(warmth) > 1e-4:
        img[:, :, 0] = np.clip(img[:, :, 0] * (1.0 + warmth * 0.25), 0.0, 1.0)
        img[:, :, 2] = np.clip(img[:, :, 2] * (1.0 - warmth * 0.25), 0.0, 1.0)

    exposure = float(params.get("exposure", 0.04))
    if abs(exposure) > 1e-4:
        img = np.clip(img * float(2.0 ** exposure), 0.0, 1.0)

    gamma = max(0.6, min(1.6, float(params.get("gamma", 1.0))))
    if abs(gamma - 1.0) > 1e-3:
        img = np.power(np.clip(img, 0.0, 1.0), 1.0 / gamma)

    # 3. 对比度调整
    contrast = max(0.7, min(1.5, float(params.get("contrast", 1.06))))
    if abs(contrast - 1.0) > 1e-3:
        img = np.clip((img - 0.5) * contrast + 0.5, 0.0, 1.0)

    # 4. 饱和度微调（HSV S 通道）
    saturation = max(0.6, min(1.5, float(params.get("saturation", 1.04))))
    if abs(saturation - 1.0) > 1e-3:
        hsv = cv2.cvtColor((img * 255.0).astype(np.uint8), cv2.COLOR_RGB2HSV).astype(np.float32)
        hsv[:, :, 1] = np.clip(hsv[:, :, 1] * saturation, 0.0, 255.0)
        img = cv2.cvtColor(hsv.astype(np.uint8), cv2.COLOR_HSV2RGB).astype(np.float32) * (1.0 / 255.0)

    # 5. 保面料高频纹理的轻度去褶（在较小工作图计算平滑层再映射回原图，兼顾速度与原画质）
    wrinkle = max(0.0, min(1.0, float(params.get("wrinkleSmooth", 0.35))))
    if wrinkle > 0.02:
        h, w = img.shape[:2]
        scale = min(1.0, 1200.0 / max(h, w))
        work_u8 = (
            cv2.resize(
                (img * 255.0).astype(np.uint8),
                (max(32, int(w * scale)), max(32, int(h * scale))),
                interpolation=cv2.INTER_AREA,
            )
            if scale < 1.0
            else (img * 255.0).astype(np.uint8)
        )
        smooth_low = cv2.bilateralFilter(work_u8, d=7, sigmaColor=24 + int(22 * wrinkle), sigmaSpace=14)
        low_diff = smooth_low.astype(np.float32) - work_u8.astype(np.float32)
        if scale < 1.0:
            low_diff = cv2.resize(low_diff, (w, h), interpolation=cv2.INTER_LINEAR)
        img = np.clip(img + (low_diff * (1.0 / 255.0)) * (0.48 * wrinkle), 0.0, 1.0)

    # 6. 棚拍背景提纯（clean_light / pure_white）
    bg_mode = str(params.get("backgroundMode", "keep"))
    if bg_mode in ("clean_light", "pure_white"):
        img = clean_studio_background(img, pure_white=(bg_mode == "pure_white"))

    # 7. 轻度细节锐化（USM）
    sharpen = max(0.0, min(1.0, float(params.get("sharpen", 0.25))))
    if sharpen > 0.02:
        blur = cv2.GaussianBlur(img, (0, 0), sigmaX=1.2)
        img = np.clip(img * (1.0 + 0.55 * sharpen) - blur * (0.55 * sharpen), 0.0, 1.0)

    return np.clip(np.round(img * 255.0), 0, 255).astype(np.uint8)


def clean_studio_background(img: np.ndarray, pure_white: bool) -> np.ndarray:
    h, w = img.shape[:2]
    border = max(8, min(h, w) // 25)
    samples = np.concatenate(
        [
            img[:border, :border].reshape(-1, 3),
            img[:border, -border:].reshape(-1, 3),
            img[-border:, :border].reshape(-1, 3),
            img[-border:, -border:].reshape(-1, 3),
        ],
        axis=0,
    )
    bg_color = np.median(samples, axis=0).astype(np.float32)
    bg_luma = float(bg_color.mean())
    if bg_luma < 0.45:
        # 深色背景或实景街拍不强行漂白，避免误伤人物与服饰
        return img

    diff = img - bg_color.reshape((1, 1, 3))
    dist = np.sqrt(np.sum(diff * diff, axis=2))
    threshold = 0.16 if pure_white else 0.13
    mask = np.clip((threshold - dist) / max(threshold, 1e-4), 0.0, 1.0)
    # 中心 40% 核心区域降低背景替换权重，保护浅色米白/象牙白服装主体
    yy, xx = np.ogrid[:h, :w]
    cy, cx = h * 0.5, w * 0.5
    elliptical = np.sqrt(((yy - cy) / (h * 0.42)) ** 2 + ((xx - cx) / (w * 0.36)) ** 2)
    spatial_guard = np.clip((elliptical - 0.55) / 0.45, 0.15 if pure_white else 0.08, 1.0)
    alpha = cv2.GaussianBlur((mask * spatial_guard).astype(np.float32), (0, 0), sigmaX=3.0)
    target = np.ones_like(img) if pure_white else np.clip(bg_color.reshape((1, 1, 3)) * 0.35 + 0.65, 0.92, 0.99)
    strength = 0.88 if pure_white else 0.52
    blend = (alpha[:, :, None] * strength).astype(np.float32)
    return np.clip(img * (1.0 - blend) + target * blend, 0.0, 1.0)


def fit_canvas(rgb: np.ndarray, out_w: int, out_h: int, white_bg: bool = False) -> np.ndarray:
    src_h, src_w = rgb.shape[:2]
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


def build_compressed_preview(rgb: np.ndarray, dest: Path) -> tuple[int, int]:
    h, w = rgb.shape[:2]
    scale = min(1.0, 1280.0 / max(h, w))
    preview = (
        cv2.resize(rgb, (max(1, int(w * scale)), max(1, int(h * scale))), interpolation=cv2.INTER_AREA)
        if scale < 1.0
        else rgb
    )
    save_jpeg_rgb(preview, dest, quality=82, max_file_kb=0)
    return w, h


def process_single_image(
    idx: int,
    src: Path,
    params: dict,
    output_dir: Path,
    preview_dir: Path,
    outputs_spec: list[str],
    target_size: int,
    max_file_kb: int,
    need_preview: bool,
) -> tuple[int, list[dict], dict | None]:
    """单张图片完整精修与多规格导出任务，供线程池多核并行调用。"""
    rgb = load_rgb_image(src)
    retouched = apply_retouch_pipeline(rgb, params)
    orig_h, orig_w = retouched.shape[:2]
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
            if bg_already_white:
                whitened_u8 = retouched
            else:
                whitened = clean_studio_background(retouched.astype(np.float32) * (1.0 / 255.0), pure_white=True)
                whitened_u8 = np.clip(np.round(whitened * 255.0), 0, 255).astype(np.uint8)
            out_img = fit_canvas(whitened_u8, target_size, target_size, white_bg=True)
            out_file = output_dir / "白底图" / f"{stem}_白底.jpg"
        else:
            continue

        # 高清原寸默认保持原画质，标准主图/详情图/白底图应用 maxFileKb 平台控体积限制
        kb_limit = 0 if kind == "original" else max_file_kb
        written_bytes = save_jpeg_rgb(out_img, out_file, quality=95, max_file_kb=kb_limit)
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
        if primary_preview_rgb is None or kind == "1:1":
            primary_preview_rgb = out_img
            primary_preview_name = out_file.name

    preview_item = None
    if need_preview and primary_preview_rgb is not None:
        prev_file = preview_dir / f"preview_{idx + 1:02d}_{stem}.jpg"
        build_compressed_preview(primary_preview_rgb, prev_file)
        preview_item = {
            "previewPath": str(prev_file),
            "fileName": prev_file.name,
            "originalName": primary_preview_name or src.name,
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
    max_preview = max(1, min(12, int(params.get("maxPreviewCount", 8))))

    total = len(sources)
    workers = choose_parallel_workers(total)
    # 多线程并行处理不同图片时限制单次 OpenCV 内部线程数，避免多核争抢开销
    if workers > 1:
        try:
            cv2.setNumThreads(1)
        except Exception:
            pass

    report_progress(8, f"已启动本机 {workers} 核并行精修通道（共 {total} 张原片）")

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
