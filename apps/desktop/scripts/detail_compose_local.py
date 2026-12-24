#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
小序桌面助手 · 电商详情页纯本机离线精修、商业矢量排版与平台切片导出脚本（v1.0）：
1. 零上传直读授权本机目录内原图（JPG/PNG/WebP/BMP/TIFF 及可选相机 RAW）；
2. 严守路径安全边界（拒绝任何上级目录穿越与盘符跳出）与原件只读保护；
3. 支持商业暗房轻度精修（EXIF 旋正 / 白平衡与曝光柔和提亮 / 织物微锐化 / sRGB）；
4. 完整对齐服务端 4 套视觉主题（杂志轻奢白 / 秀场深空暗 / 极简画册 / 转化大促）与纯数据表格卡；
5. 按淘宝 750px / 唯品会 790px / 抖音 1080px / 小红书 3:4 / 原图规范自动切片落盘，
   同步生成 layers.json、可双击离线预演的 preview.html 以及供网页预演的 420px 轻量预览图。
"""

import argparse
import datetime
import html
import io
import json
import os
import re
import sys
import threading
import time
from pathlib import Path

from PIL import Image, ImageDraw, ImageEnhance, ImageFilter, ImageFont, ImageOps

try:
    import rawpy  # 可选：直读相机 RAW 原片
except Exception:
    rawpy = None

RAW_EXTS = {".cr2", ".cr3", ".arw", ".nef", ".dng", ".orf", ".rw2"}
PURE_DATA_TYPES = {"material", "size", "fitting"}
PROGRESS_LOCK = threading.Lock()

# 与 apps/api/src/modules/aigc/detail-commerce.ts 完全对齐的 4 套商业视觉主题令牌
THEME_TOKENS = {
    "morandi_orient": {
        "canvas_bg": (244, 241, 236, 255),
        "panel_bg": (251, 249, 245, 240),
        "panel_border": (140, 90, 60, 56),
        "text_primary": (36, 33, 30, 255),
        "text_secondary": (108, 102, 95, 255),
        "accent": (140, 90, 60, 255),
        "accent_text": (251, 249, 245, 255),
        "row_alt": (235, 229, 220, 255),
        "grad_rgb": (244, 241, 236),
        "divider": (140, 90, 60, 46),
    },
    "editorial_light": {
        "canvas_bg": (247, 245, 242, 255),
        "panel_bg": (255, 255, 255, 235),
        "panel_border": (24, 24, 27, 24),
        "text_primary": (24, 24, 27, 255),
        "text_secondary": (82, 82, 91, 255),
        "accent": (24, 24, 27, 255),
        "accent_text": (255, 255, 255, 255),
        "row_alt": (241, 239, 234, 255),
        "grad_rgb": (247, 245, 242),
        "divider": (24, 24, 27, 28),
    },
    "editorial_dark": {
        "canvas_bg": (17, 18, 22, 255),
        "panel_bg": (20, 22, 28, 224),
        "panel_border": (255, 255, 255, 32),
        "text_primary": (244, 244, 245, 255),
        "text_secondary": (161, 161, 170, 255),
        "accent": (228, 228, 231, 255),
        "accent_text": (17, 18, 22, 255),
        "row_alt": (255, 255, 255, 14),
        "grad_rgb": (17, 18, 22),
        "divider": (255, 255, 255, 28),
    },
    "minimal_luxury": {
        "canvas_bg": (251, 249, 246, 255),
        "panel_bg": (251, 249, 246, 230),
        "panel_border": (120, 98, 74, 42),
        "text_primary": (43, 38, 32, 255),
        "text_secondary": (107, 98, 87, 255),
        "accent": (124, 95, 66, 255),
        "accent_text": (255, 255, 255, 255),
        "row_alt": (243, 238, 231, 255),
        "grad_rgb": (251, 249, 246),
        "divider": (120, 98, 74, 38),
    },
    "promo_bold": {
        "canvas_bg": (255, 255, 255, 255),
        "panel_bg": (255, 255, 255, 245),
        "panel_border": (194, 65, 12, 48),
        "text_primary": (24, 24, 27, 255),
        "text_secondary": (82, 82, 91, 255),
        "accent": (180, 83, 9, 255),
        "accent_text": (255, 255, 255, 255),
        "row_alt": (254, 243, 199, 255),
        "grad_rgb": (255, 255, 255),
        "divider": (24, 24, 27, 26),
    },
}

PLATFORM_SPECS = {
    "taobao": {
        "label": "淘宝 / 天猫",
        "detail_width": 750,
        "max_slice_height": 1500,
        "main_size": (800, 800),
        "main_max_bytes": 480 * 1024,
    },
    "vipshop": {
        "label": "唯品会",
        "detail_width": 790,
        "max_slice_height": 1600,
        "main_size": (1000, 1333),
        "main_max_bytes": 1024 * 1024,
    },
    "douyin": {
        "label": "抖音电商",
        "detail_width": 1080,
        "max_slice_height": 1920,
        "main_size": (1080, 1080),
        "main_max_bytes": 1536 * 1024,
    },
    "xiaohongshu": {
        "label": "小红书",
        "detail_width": 1242,
        "max_slice_height": 1656,
        "main_size": (1242, 1656),
        "main_max_bytes": 2048 * 1024,
    },
    "original": {
        "label": "原图与图层包",
        "detail_width": 0,
        "max_slice_height": 0,
        "main_size": (0, 0),
        "main_max_bytes": 0,
    },
}


def report_progress(pct: int, stage: str) -> None:
    clamped = max(0, min(100, int(pct)))
    clean = str(stage or "").replace("\r", " ").replace("\n", " ").strip()
    with PROGRESS_LOCK:
        print(f"PROGRESS {clamped} {clean}", flush=True)


def safe_slug(raw: str, fallback: str = "detail") -> str:
    cleaned = re.sub(r"[^\w\u4e00-\u9fff-]+", "_", str(raw or "")).strip("_")
    return (cleaned[:36] or fallback)


def resolve_safe_local_file(input_dir: Path, raw_rel: str) -> Path:
    """强校验相对路径严格位于授权 input_dir 内部，拒绝任何上级穿越或绝对路径跳出。"""
    if not raw_rel or not isinstance(raw_rel, str):
        raise ValueError("空的本机素材相对路径")
    rel_text = raw_rel.strip().replace("/", os.sep)
    if rel_text.startswith(os.sep) or re.match(r"^[A-Za-z]:", rel_text):
        raise ValueError(f"拒绝访问目录外路径：{raw_rel}")
    root_resolved = input_dir.resolve()
    candidate = (root_resolved / rel_text).resolve()
    try:
        candidate.relative_to(root_resolved)
    except ValueError as exc:
        raise ValueError(f"拒绝路径穿越访问：{raw_rel}") from exc
    if not candidate.is_file():
        raise FileNotFoundError(f"本机素材不存在：{raw_rel}")
    return candidate


def load_font(size: int, bold: bool = False, serif: bool = False) -> ImageFont.ImageFont:
    """按优先级探测 Windows/Linux/macOS 常用中文字体（支持无衬线黑体与衬线宋体），缺失时回退默认字体。"""
    win_dir = os.environ.get("WINDIR", r"C:\Windows")
    fonts_dir = Path(win_dir) / "Fonts"
    if serif:
        candidates = (
            [
                fonts_dir / "simsunb.ttf",
                fonts_dir / "simsun.ttc",
                fonts_dir / "STSONG.TTF",
                fonts_dir / "NotoSerifCJKsc-Bold.otf",
                Path("/System/Library/Fonts/Supplemental/Songti.ttc"),
                Path("/usr/share/fonts/opentype/noto/NotoSerifCJK-Bold.ttc"),
                fonts_dir / "msyhbd.ttc",
                fonts_dir / "msyh.ttc",
            ]
            if bold
            else [
                fonts_dir / "simsun.ttc",
                fonts_dir / "STSONG.TTF",
                fonts_dir / "NotoSerifCJKsc-Regular.otf",
                Path("/System/Library/Fonts/Supplemental/Songti.ttc"),
                Path("/usr/share/fonts/opentype/noto/NotoSerifCJK-Regular.ttc"),
                fonts_dir / "msyh.ttc",
            ]
        )
    else:
        candidates = (
            [
                fonts_dir / "msyhbd.ttc",
                fonts_dir / "simhei.ttf",
                fonts_dir / "msyh.ttc",
                fonts_dir / "NotoSansCJKsc-Bold.otf",
                fonts_dir / "simsun.ttc",
            ]
            if bold
            else [
                fonts_dir / "msyh.ttc",
                fonts_dir / "NotoSansCJKsc-Regular.otf",
                fonts_dir / "simsun.ttc",
                fonts_dir / "simhei.ttf",
            ]
        )
    for fp in candidates:
        if fp.is_file():
            try:
                return ImageFont.truetype(str(fp), size=size)
            except Exception:
                continue
    return ImageFont.load_default()


def _measure_cjk_units(line: str) -> float:
    """与前端共享布局一致的等效全角字符宽度估算。"""
    narrow = set(" \t.,:;!'|iIl")
    cjk_punct = set("，。、；：！？（）【】《》“”‘’")
    units = 0.0
    for ch in str(line or ""):
        if ord(ch) <= 0x7F:
            units += 0.38 if ch in narrow else 0.58
        elif ch in cjk_punct:
            units += 0.85
        else:
            units += 1.0
    return units


def wrap_cjk_text(text: str, max_visual_units: float, max_lines: int = 4) -> list[str]:
    """按中英文字符视觉宽度进行确定性折行。"""
    normalized = str(text or "").replace("\r\n", "\n").strip()
    if not normalized:
        return []
    lines: list[str] = []
    for para in normalized.split("\n"):
        clean = para.strip()
        if not clean:
            continue
        cur = ""
        width = 0.0
        for ch in clean:
            unit = 1.0 if ord(ch) > 127 else 0.56
            if cur and width + unit > max_visual_units:
                lines.append(cur)
                cur = ch
                width = unit
                if len(lines) >= max_lines:
                    break
            else:
                cur += ch
                width += unit
        if len(lines) >= max_lines:
            break
        if cur:
            lines.append(cur)
        if len(lines) >= max_lines:
            break
    return lines[:max_lines]


def load_source_image(path: Path) -> Image.Image:
    """读取本机图片原件（支持 EXIF 旋正与可选相机 RAW 解码）。"""
    ext = path.suffix.lower()
    if ext in RAW_EXTS:
        if rawpy is None:
            raise RuntimeError(f"当前运行环境缺少 rawpy，暂无法解码 RAW 原片：{path.name}")
        with rawpy.imread(str(path)) as raw:
            rgb = raw.postprocess(use_camera_wb=True, output_bps=8)
        return Image.fromarray(rgb, mode="RGB")
    with Image.open(path) as img:
        oriented = ImageOps.exif_transpose(img)
        if oriented.mode in ("RGBA", "LA") or (oriented.mode == "P" and "transparency" in oriented.info):
            bg = Image.new("RGB", oriented.size, (255, 255, 255))
            rgba = oriented.convert("RGBA")
            bg.paste(rgba, mask=rgba.split()[3])
            return bg
        return oriented.convert("RGB")


def retouch_commercial_photo(img: Image.Image) -> Image.Image:
    """商业棚拍暗房轻度精修：温和提亮、通透色彩、微对比与织物纹理锐化。"""
    work = img.convert("RGB")
    work = ImageEnhance.Brightness(work).enhance(1.03)
    work = ImageEnhance.Contrast(work).enhance(1.04)
    work = ImageEnhance.Color(work).enhance(1.04)
    work = work.filter(ImageFilter.UnsharpMask(radius=1.1, percent=115, threshold=3))
    return work


def is_main_module(mod: dict) -> bool:
    return str(mod.get("id") or "").startswith("MAIN-") or mod.get("type") == "main"


def resolve_canvas_size(ratio: str | None, is_main: bool) -> tuple[int, int]:
    base_w = 1200
    fallback = "1:1" if is_main else "3:4"
    m = re.match(r"^(\d+):(\d+)$", str(ratio or fallback))
    if not m:
        return (base_w, base_w if is_main else 1600)
    rw, rh = int(m.group(1)), int(m.group(2))
    if rw <= 0 or rh <= 0:
        return (base_w, base_w if is_main else 1600)
    height = max(800, min(2200, round((base_w * rh) / rw)))
    return (base_w, height)


def resolve_table_rows(mod: dict, project: dict) -> list[dict]:
    overlay = mod.get("overlay") or {}
    explicit = overlay.get("tableRows") or []
    if explicit:
        return [r for r in explicit if isinstance(r, dict) and (r.get("label") or r.get("value"))]
    product = project.get("product") or {}
    mod_type = str(mod.get("type") or "")
    out: list[dict] = []
    if mod_type == "material":
        if product.get("material"):
            out.append({"label": "面料成分", "value": str(product["material"])})
        if product.get("primaryColor"):
            out.append({"label": "主色", "value": str(product["primaryColor"])})
        if product.get("category"):
            out.append({"label": "品类", "value": str(product["category"])})
        for field in product.get("truthFields") or []:
            if isinstance(field, dict) and field.get("name") and field.get("value"):
                out.append({"label": str(field["name"]), "value": str(field["value"])})
        return out[:14]
    if mod_type in ("size", "fitting"):
        for field in product.get("truthFields") or []:
            if isinstance(field, dict) and field.get("name") and field.get("value"):
                out.append({"label": str(field["name"]), "value": str(field["value"])})
        if out:
            return out[:14]
        body = str((mod.get("content") or {}).get("body") or "")
        parts = [s.strip() for s in re.split(r"[；;\n]", body) if s.strip()]
        for i, line in enumerate(parts[:12]):
            idx = line.find("：")
            if idx <= 0:
                idx = line.find(":")
            if idx > 0:
                out.append({"label": line[:idx].strip(), "value": line[idx + 1 :].strip()})
            else:
                out.append({"label": f"条目 {i + 1}", "value": line})
        return out
    return []


def draw_data_card(width: int, height: int, theme_key: str, mod: dict, project: dict) -> Image.Image:
    """绘制纯矢量质感的数据卡（面料成分 / 尺码表 / 试穿报告）。"""
    t = THEME_TOKENS.get(theme_key, THEME_TOKENS["editorial_light"])
    canvas = Image.new("RGBA", (width, height), t["canvas_bg"])
    draw = ImageDraw.Draw(canvas, "RGBA")
    pad_x = 72
    draw.rounded_rectangle(
        [pad_x - 16, 56, width - (pad_x - 16), height - 56],
        radius=20,
        fill=t["panel_bg"],
        outline=t["panel_border"],
        width=2,
    )

    overlay = mod.get("overlay") or {}
    content = mod.get("content") or {}
    mod_type = str(mod.get("type") or "")
    badge = str(
        overlay.get("badgeText")
        or ("实测参数" if mod_type == "size" else "面料档案" if mod_type == "material" else "试穿参考")
    )
    font_badge = load_font(26, bold=True)
    font_brand = load_font(28, bold=False)
    font_title = load_font(60, bold=True)
    font_sub = load_font(34, bold=False)
    font_label = load_font(30, bold=True)
    font_val = load_font(32, bold=False)
    font_foot = load_font(24, bold=False)

    badge_w = max(144, len(badge) * 30 + 48)
    draw.rounded_rectangle([pad_x + 16, 98, pad_x + 16 + badge_w, 148], radius=8, fill=t["accent"])
    draw.text((pad_x + 38, 108), badge, font=font_badge, fill=t["accent_text"])

    brand_name = str((project.get("brand") or {}).get("name") or "")
    if brand_name:
        draw.text((width - pad_x - 16, 108), brand_name, font=font_brand, fill=t["text_secondary"], anchor="ra")

    headline = str(content.get("headline") or mod.get("name") or "")
    subheadline = str(content.get("subheadline") or (project.get("product") or {}).get("name") or "")
    title_lines = wrap_cjk_text(headline, 12, 2)
    sub_lines = wrap_cjk_text(subheadline, 20, 2)

    y = 180
    for line in title_lines:
        draw.text((pad_x + 16, y), line, font=font_title, fill=t["text_primary"])
        y += 76
    for line in sub_lines:
        draw.text((pad_x + 16, y), line, font=font_sub, fill=t["text_secondary"])
        y += 46

    table_start_y = max(y + 44, 268 + len(title_lines) * 76 + len(sub_lines) * 46)
    draw.line([(pad_x + 16, table_start_y - 24), (width - pad_x - 16, table_start_y - 24)], fill=t["divider"], width=2)

    rows = resolve_table_rows(mod, project)
    if rows:
        row_h = min(86, max(64, (height - table_start_y - 140) // max(len(rows), 4)))
        inner_w = width - (pad_x + 16) * 2
        label_col_w = round(inner_w * 0.34)
        for idx, row in enumerate(rows[:12]):
            ry = table_start_y + idx * row_h
            if idx % 2 == 0:
                draw.rounded_rectangle(
                    [pad_x + 16, ry, pad_x + 16 + inner_w, ry + row_h],
                    radius=8,
                    fill=t["row_alt"],
                )
            label_txt = (wrap_cjk_text(str(row.get("label") or ""), 8, 1) or [""])[0]
            val_txt = (wrap_cjk_text(str(row.get("value") or ""), 15, 1) or [""])[0]
            cy = ry + row_h // 2
            draw.text((pad_x + 44, cy), label_txt, font=font_label, fill=t["text_secondary"], anchor="lm")
            draw.text((pad_x + 16 + label_col_w, cy), val_txt, font=font_val, fill=t["text_primary"], anchor="lm")
    else:
        body_txt = str(content.get("body") or "请补充已核实的商品数据后刷新排版。")
        by = table_start_y + 22
        for line in wrap_cjk_text(body_txt, 20, 6):
            draw.text((pad_x + 16, by), line, font=font_sub, fill=t["text_secondary"])
            by += 50

    draw.text(
        (pad_x + 16, height - 96),
        "数据来源：商品档案与实测记录 · 本机离线矢量排版",
        font=font_foot,
        fill=t["text_secondary"],
    )
    return canvas.convert("RGB")


def parse_color_rgba(raw: str | None, fallback: tuple[int, int, int, int]) -> tuple[int, int, int, int]:
    """解析 #RGB/#RRGGBB 或 rgba(...) 为 Pillow RGBA 四元组。"""
    if not raw or not isinstance(raw, str):
        return fallback
    s = raw.strip()
    m = re.match(r"^#([0-9a-fA-F]{6})$", s)
    if m:
        hx = m.group(1)
        return (int(hx[0:2], 16), int(hx[2:4], 16), int(hx[4:6], 16), 255)
    m3 = re.match(r"^#([0-9a-fA-F]{3})$", s)
    if m3:
        hx = m3.group(1)
        return (int(hx[0] * 2, 16), int(hx[1] * 2, 16), int(hx[2] * 2, 16), 255)
    mr = re.match(r"^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*(?:,\s*([0-9.]+)\s*)?\)$", s)
    if mr:
        r, g, b = min(255, int(mr.group(1))), min(255, int(mr.group(2))), min(255, int(mr.group(3)))
        a = int(round(max(0.0, min(1.0, float(mr.group(4)))) * 255)) if mr.group(4) is not None else 255
        return (r, g, b, a)
    return fallback


def _smooth_curve(values: list[float], radius: int) -> list[float]:
    n = len(values)
    if n <= 2 or radius <= 0:
        return values
    out = []
    for i in range(n):
        lo = max(0, i - radius)
        hi = min(n - 1, i + radius)
        seg = values[lo : hi + 1]
        out.append(sum(seg) / len(seg))
    return out


def _build_coons_patch(canvas_rgb: Image.Image, orig_box: dict) -> tuple[Image.Image, int, int] | None:
    """基于四边外环 RGB 中位数平滑曲线的双线性插值（Coons Patch + smoothstep 羽化）生成无痕修补补丁。"""
    width, height = canvas_rgb.size
    pixels = canvas_rgb.load()
    pad_x = max(3, round(0.005 * width))
    pad_y = max(2, round(0.003 * height))
    x0 = max(0, min(width - 2, round((float(orig_box.get("x") or 0) / 100.0) * width) - pad_x))
    y0 = max(0, min(height - 2, round((float(orig_box.get("y") or 0) / 100.0) * height) - pad_y))
    x1 = max(x0 + 1, min(width - 1, round(((float(orig_box.get("x") or 0) + float(orig_box.get("width") or 20)) / 100.0) * width) + pad_x))
    y1 = max(y0 + 1, min(height - 1, round(((float(orig_box.get("y") or 0) + float(orig_box.get("height") or 6)) / 100.0) * height) + pad_y))
    pw = x1 - x0 + 1
    ph = y1 - y0 + 1
    if pw < 2 or ph < 2:
        return None

    ring = max(4, min(10, round(min(width, height) * 0.012)))

    def read_median(cx0: int, cy0: int, cx1: int, cy1: int):
        rs, gs, bs = [], [], []
        sx0, sy0 = max(0, cx0), max(0, cy0)
        sx1, sy1 = min(width - 1, cx1), min(height - 1, cy1)
        for py in range(sy0, sy1 + 1):
            for px in range(sx0, sx1 + 1):
                r, g, b = pixels[px, py]
                rs.append(r)
                gs.append(g)
                bs.append(b)
        if not rs:
            return None
        rs.sort()
        gs.sort()
        bs.sort()
        mid = len(rs) // 2
        return (float(rs[mid]), float(gs[mid]), float(bs[mid]))

    top_raw = [read_median(x0 + ix - 2, y0 - ring, x0 + ix + 2, y0 - 2) for ix in range(pw)]
    bot_raw = [read_median(x0 + ix - 2, y1 + 1, x0 + ix + 2, y1 + ring) for ix in range(pw)]
    left_raw = [read_median(x0 - ring, y0 + iy - 2, x0 - 2, y0 + iy + 2) for iy in range(ph)]
    right_raw = [read_median(x1 + 1, y0 + iy - 2, x1 + ring, y0 + iy + 2) for iy in range(ph)]

    fb = (244.0, 241.0, 236.0)

    def fill_pairs(primary, opposite):
        ln = len(primary)
        ra, ga, ba = [], [], []
        for i in range(ln):
            c = primary[i] if primary[i] is not None else (opposite[i] if opposite[i] is not None else fb)
            ra.append(c[0])
            ga.append(c[1])
            ba.append(c[2])
        rad = max(2, round(ln * 0.06))
        return (_smooth_curve(ra, rad), _smooth_curve(ga, rad), _smooth_curve(ba, rad))

    top = fill_pairs(top_raw, bot_raw)
    bot = fill_pairs(bot_raw, top_raw)
    left = fill_pairs(left_raw, right_raw)
    right = fill_pairs(right_raw, left_raw)

    c_tl = [(top[k][0] + left[k][0]) / 2.0 for k in range(3)]
    c_tr = [(top[k][pw - 1] + right[k][0]) / 2.0 for k in range(3)]
    c_bl = [(bot[k][0] + left[k][ph - 1]) / 2.0 for k in range(3)]
    c_br = [(bot[k][pw - 1] + right[k][ph - 1]) / 2.0 for k in range(3)]

    patch = Image.new("RGBA", (pw, ph), (0, 0, 0, 0))
    out_px = patch.load()
    feather = max(3, min(8, min(pw, ph) * 16 // 100))
    for iy in range(ph):
        v = iy / (ph - 1) if ph > 1 else 0.0
        inv_v = 1.0 - v
        for ix in range(pw):
            u = ix / (pw - 1) if pw > 1 else 0.0
            inv_u = 1.0 - u
            rgb = []
            for k in range(3):
                val = (
                    inv_v * top[k][ix]
                    + v * bot[k][ix]
                    + inv_u * left[k][iy]
                    + u * right[k][iy]
                    - (inv_u * inv_v * c_tl[k] + u * inv_v * c_tr[k] + inv_u * v * c_bl[k] + u * v * c_br[k])
                )
                rgb.append(max(0, min(255, round(val))))
            d = min(ix, pw - 1 - ix, iy, ph - 1 - iy)
            if d < feather:
                t = (d + 1) / (feather + 1)
                a = round(255 * t * t * (3 - 2 * t))
            else:
                a = 255
            out_px[ix, iy] = (rgb[0], rgb[1], rgb[2], a)
    return patch, x0, y0


def draw_custom_elements(canvas: Image.Image, t: dict, elements: list) -> Image.Image:
    """按用户自定义百分比坐标绘制元素，支持四边光影无痕修补（auto）与自定义纯色擦除。"""
    width, height = canvas.size
    scale = width / 1200.0
    canvas_rgb = canvas.convert("RGB")
    erase_layer = Image.new("RGBA", (width, height), (0, 0, 0, 0))
    erase_draw = ImageDraw.Draw(erase_layer, "RGBA")
    has_erase = False

    # 第一层：对已改动/隐藏/删除的 origBox 元素执行光影无痕修补（auto）或纯色羽化补丁
    for el in elements:
        if not isinstance(el, dict):
            continue
        orig_box = el.get("origBox")
        if not isinstance(orig_box, dict):
            continue
        is_detected = el.get("source") == "detected"
        is_dirty = bool(el.get("deleted") or el.get("visible") is False or el.get("modified")) if is_detected else True
        raw_erase = str(el.get("eraseBg") or "").strip().lower()
        if not is_dirty or raw_erase == "transparent":
            continue
        if not raw_erase or raw_erase == "auto":
            built = _build_coons_patch(canvas_rgb, orig_box)
            if built is not None:
                patch_img, px0, py0 = built
                canvas.alpha_composite(patch_img, dest=(px0, py0))
                continue
        pad_x = max(4, round(0.006 * width))
        pad_y = max(3, round(0.0035 * height))
        ex = max(0, round((float(orig_box.get("x") or 0) / 100.0) * width) - pad_x)
        ey = max(0, round((float(orig_box.get("y") or 0) / 100.0) * height) - pad_y)
        ew = min(width - ex, round((float(orig_box.get("width") or 20) / 100.0) * width) + pad_x * 2)
        eh = min(height - ey, round((float(orig_box.get("height") or 6) / 100.0) * height) + pad_y * 2)
        if ew <= 0 or eh <= 0:
            continue
        fill = parse_color_rgba(el.get("eraseBg"), t["canvas_bg"])
        erase_draw.rounded_rectangle([ex, ey, ex + ew, ey + eh], radius=max(3, round(4 * scale)), fill=fill)
        has_erase = True

    if has_erase:
        erase_layer = erase_layer.filter(ImageFilter.GaussianBlur(radius=2))
        canvas = Image.alpha_composite(canvas, erase_layer)

    overlay_layer = Image.new("RGBA", (width, height), (0, 0, 0, 0))
    draw = ImageDraw.Draw(overlay_layer, "RGBA")
    for el in elements:
        if not isinstance(el, dict) or el.get("deleted") is True or el.get("visible") is False:
            continue
        if el.get("source") == "detected" and not el.get("modified"):
            continue
        kind = str(el.get("kind") or "text")
        if kind == "logo":
            continue
        if kind == "divider":
            px_x = round((float(el.get("x") or 0) / 100.0) * width)
            px_y = round((float(el.get("y") or 0) / 100.0) * height)
            px_w = max(16, round((float(el.get("width") if el.get("width") is not None else 14) / 100.0) * width))
            line_thick = max(2, round(2.5 * scale))
            fg = parse_color_rgba(el.get("color"), t["divider"])
            draw.rounded_rectangle([px_x, px_y, px_x + px_w, px_y + line_thick], radius=max(1, line_thick // 2), fill=fg)
            continue
        text = str(el.get("text") or "").strip()
        if not text:
            continue
        px_x = round((float(el.get("x") or 0) / 100.0) * width)
        px_y = round((float(el.get("y") or 0) / 100.0) * height)
        default_w = 28 if kind == "badge" else 80
        px_w = max(40, round((float(el.get("width") if el.get("width") is not None else default_w) / 100.0) * width))
        min_readable = 24 if width >= 1000 else 20
        font_size = max(min_readable, round(float(el.get("fontSize") or 34) * scale))
        weight = str(el.get("fontWeight") or ("600" if el.get("role") == "headline" else "500"))
        is_serif = str(el.get("fontFamily") or "") == "serif"
        font = load_font(font_size, bold=weight in ("600", "700"), serif=is_serif)
        align = str(el.get("align") or "left")
        fg = parse_color_rgba(el.get("color"), t["accent_text"] if kind == "badge" else t["text_primary"])

        if kind == "badge":
            bg = parse_color_rgba(el.get("bgColor"), t["accent"])
            line_h = round(font_size * 1.9)
            max_badge_w = max(round(font_size * 2.5), width - round(24 * scale))
            est_w = max(
                round(font_size * 2.5),
                min(max_badge_w, round(_measure_cjk_units(text) * font_size + font_size * 1.8)),
            )
            box_x = (
                round(px_x + (px_w - est_w) / 2)
                if align == "center"
                else (px_x + px_w - est_w if align == "right" else px_x)
            )
            box_x = max(0, min(width - est_w, box_x))
            draw.rounded_rectangle([box_x, px_y, box_x + est_w, px_y + line_h], radius=max(4, round(6 * scale)), fill=bg)
            draw.text((box_x + est_w // 2, px_y + line_h // 2), text, font=font, fill=fg, anchor="mm")
            continue

        line_h = round(font_size * 1.32)
        max_units = max(2.0, (px_w / font_size) * 1.04)
        lines = wrap_cjk_text(text, max_units, 8)
        if not lines:
            continue
        if el.get("bgColor"):
            bg = parse_color_rgba(el.get("bgColor"), (0, 0, 0, 0))
            pad = round(12 * scale)
            bg_h = len(lines) * line_h + pad * 2
            draw.rounded_rectangle(
                [max(0, px_x - pad), max(0, px_y - pad), min(width, px_x + px_w + pad), px_y + bg_h - pad],
                radius=max(4, round(8 * scale)),
                fill=bg,
            )
        tx = round(px_x + px_w / 2) if align == "center" else (px_x + px_w if align == "right" else px_x)
        raw_h = el.get("height")
        if len(lines) == 1 and raw_h is not None:
            box_h = round((float(raw_h) / 100.0) * height)
            if box_h > font_size * 1.05:
                m_anchor = "mm" if align == "center" else ("rm" if align == "right" else "lm")
                draw.text((tx, px_y + box_h // 2), lines[0], font=font, fill=fg, anchor=m_anchor)
                continue
        anchor = "ma" if align == "center" else ("ra" if align == "right" else "la")
        for idx, line in enumerate(lines):
            draw.text((tx, px_y + idx * line_h), line, font=font, fill=fg, anchor=anchor)

    return Image.alpha_composite(canvas, overlay_layer).convert("RGB")


def draw_visual_module(
    width: int,
    height: int,
    theme_key: str,
    mod: dict,
    project: dict,
    base_image: Image.Image | None,
) -> Image.Image:
    """将底图/实拍图智能居中铺满并叠加商业渐层面板或用户自定义矢量元素。"""
    t = THEME_TOKENS.get(theme_key, THEME_TOKENS["editorial_light"])
    if base_image is not None:
        canvas = ImageOps.fit(base_image.convert("RGB"), (width, height), method=Image.Resampling.LANCZOS, centering=(0.5, 0.35)).convert("RGBA")
    else:
        canvas = Image.new("RGBA", (width, height), t["canvas_bg"])

    overlay = mod.get("overlay") or {}
    if overlay.get("enabled") is False:
        return canvas.convert("RGB")

    if isinstance(overlay.get("elements"), list):
        return draw_custom_elements(canvas, t, overlay["elements"])

    content = mod.get("content") or {}
    headline = str(content.get("headline") or "").strip()
    subheadline = str(content.get("subheadline") or "").strip()
    body = str(content.get("body") or "").strip()
    badge = str(overlay.get("badgeText") or "").strip()
    price = str(overlay.get("priceText") or "").strip()

    if not any([headline, subheadline, body, badge, price]):
        return canvas.convert("RGB")

    # 底部柔和渐变遮罩，保证深浅底图上的文字均可读
    grad_h = int(height * 0.44)
    grad_layer = Image.new("RGBA", (width, grad_h), (0, 0, 0, 0))
    grad_draw = ImageDraw.Draw(grad_layer)
    gr, gg, gb = t["grad_rgb"]
    for y_off in range(grad_h):
        alpha = int((y_off / max(1, grad_h - 1)) ** 1.35 * 242)
        grad_draw.line([(0, y_off), (width, y_off)], fill=(gr, gg, gb, alpha))
    canvas.alpha_composite(grad_layer, (0, height - grad_h))

    draw = ImageDraw.Draw(canvas, "RGBA")
    pad_x = 64
    font_badge = load_font(28, bold=True)
    font_title = load_font(64, bold=True)
    font_sub = load_font(36, bold=False)
    font_body = load_font(32, bold=False)
    font_price = load_font(52, bold=True)

    if badge:
        bw = max(140, len(badge) * 32 + 44)
        draw.rounded_rectangle([pad_x, 56, pad_x + bw, 108], radius=8, fill=t["accent"])
        draw.text((pad_x + 22, 82), badge, font=font_badge, fill=t["accent_text"], anchor="lm")

    title_lines = wrap_cjk_text(headline, 11 if price else 13, 2)
    sub_lines = wrap_cjk_text(subheadline, 18, 2)
    body_lines = wrap_cjk_text(body, 22, 3)

    text_block_h = len(title_lines) * 82 + len(sub_lines) * 48 + len(body_lines) * 44
    start_y = height - 76 - text_block_h
    cur_y = start_y

    for line in title_lines:
        draw.text((pad_x, cur_y), line, font=font_title, fill=t["text_primary"])
        cur_y += 82
    for line in sub_lines:
        draw.text((pad_x, cur_y), line, font=font_sub, fill=t["text_secondary"])
        cur_y += 48
    for line in body_lines:
        draw.text((pad_x, cur_y), line, font=font_body, fill=t["text_secondary"])
        cur_y += 44

    if price:
        pw = max(150, len(price) * 30 + 48)
        px2 = width - pad_x
        px1 = px2 - pw
        py1 = max(start_y, height - 148)
        draw.rounded_rectangle([px1, py1, px2, py1 + 72], radius=12, fill=t["accent"])
        draw.text(((px1 + px2) // 2, py1 + 36), price, font=font_price, fill=t["accent_text"], anchor="mm")

    return canvas.convert("RGB")


def encode_bounded_jpeg(img: Image.Image, max_bytes: int) -> bytes:
    """按目标体积上限逐档降低 JPEG 质量，确保主图满足平台上传大小要求。"""
    quality = 90
    data = b""
    while quality >= 50:
        buf = io.BytesIO()
        img.convert("RGB").save(buf, format="JPEG", quality=quality, optimize=True, progressive=True)
        data = buf.getvalue()
        if max_bytes <= 0 or len(data) <= max_bytes:
            return data
        quality -= 8
    return data


def build_output_dir(input_dir: Path, slug: str, platform: str) -> Path:
    stamp = datetime.datetime.now().strftime("%Y%m%d_%H%M%S")
    base = input_dir / f"详情页成品_{slug}_{platform}_{stamp}"
    candidate = base
    suffix = 1
    while candidate.exists():
        suffix += 1
        candidate = Path(f"{base}_{suffix}")
    candidate.mkdir(parents=True, exist_ok=True)
    # 写入输出目录标记，后续扫描本机素材目录时自动跳过
    (candidate / ".xuti_output").write_text("xuti-detail-output\n", encoding="utf-8")
    return candidate


def run_job(config_path: Path) -> None:
    started = time.time()
    config = json.loads(config_path.read_text(encoding="utf-8"))
    input_dir = Path(str(config.get("inputDir") or "")).resolve()
    if not input_dir.is_dir():
        raise FileNotFoundError(f"输入素材目录不存在：{input_dir}")

    preview_dir = Path(str(config["previewDir"]))
    manifest_path = Path(str(config["manifestPath"]))
    preview_dir.mkdir(parents=True, exist_ok=True)
    manifest_path.parent.mkdir(parents=True, exist_ok=True)

    project = config.get("project") or {}
    project_name = str(project.get("name") or "详情页项目")
    platform = str(config.get("platform") or project.get("platformPreset") or "taobao").lower()
    if platform not in PLATFORM_SPECS:
        platform = "taobao"
    spec = PLATFORM_SPECS[platform]
    global_theme = str(config.get("theme") or "morandi_orient")
    if global_theme not in THEME_TOKENS:
        global_theme = "editorial_light"
    auto_retouch = config.get("autoRetouch", True) is not False
    editorial_cfg = project.get("editorialConfig") or {}
    raw_gap = editorial_cfg.get("screenGapPx", 0)
    try:
        screen_gap_px = max(0, min(120, int(round(float(raw_gap or 0)))))
    except Exception:
        screen_gap_px = 0
    raw_gap_color = str(editorial_cfg.get("screenGapColor") or "").strip()
    theme_canvas_rgba = THEME_TOKENS[global_theme]["canvas_bg"]
    gap_rgba = parse_color_rgba(raw_gap_color, theme_canvas_rgba)
    gap_hex = "#{:02X}{:02X}{:02X}".format(gap_rgba[0], gap_rgba[1], gap_rgba[2])
    modules = [m for m in (config.get("modules") or []) if isinstance(m, dict) and m.get("enabled") is not False]
    if not modules:
        raise ValueError("没有可排版的启用模块")
    total_detail_count = sum(1 for m in modules if not is_main_module(m) and str(m.get("type") or "") != "parse_sheet")

    output_dir = build_output_dir(input_dir, safe_slug(project_name), platform)
    detail_dir = output_dir / "detail"
    main_dir = output_dir / "main"
    detail_dir.mkdir(parents=True, exist_ok=True)
    main_dir.mkdir(parents=True, exist_ok=True)

    # 先校验全部模块指定的本机相对路径均合法，防止半途失败留下残余文件
    resolved_module_sources: dict[str, Path | None] = {}
    for mod in modules:
        mod_id = str(mod.get("id") or "")
        rel = mod.get("localRelativePath")
        if rel:
            resolved_module_sources[mod_id] = resolve_safe_local_file(input_dir, str(rel))
        else:
            resolved_module_sources[mod_id] = None

    detail_html_imgs: list[str] = []
    manifest_modules: list[dict] = []
    file_count = 0
    main_idx = 0
    detail_idx = 0
    total = len(modules)
    ratios = project.get("outputRatios") or {}

    for idx, mod in enumerate(modules):
        mod_id = str(mod.get("id") or f"MOD-{idx + 1}")
        mod_name = str(mod.get("name") or mod_id)
        mod_type = str(mod.get("type") or "")
        is_main = is_main_module(mod)
        ratio = ratios.get("main_image") if is_main else ratios.get("detail_page")
        width, height = resolve_canvas_size(ratio, is_main)
        mod_theme = str((mod.get("overlay") or {}).get("theme") or global_theme)
        if mod_theme not in THEME_TOKENS:
            mod_theme = global_theme

        pct = 10 + int((idx / max(1, total)) * 78)
        report_progress(pct, f"正在本机精修与排版：{mod_name}（{idx + 1}/{total}）")

        if mod_type in PURE_DATA_TYPES:
            composed = draw_data_card(width, height, mod_theme, mod, project)
        else:
            src_path = resolved_module_sources.get(mod_id)
            src_img = None
            if src_path is not None:
                src_img = load_source_image(src_path)
                if auto_retouch:
                    src_img = retouch_commercial_photo(src_img)
            composed = draw_visual_module(width, height, mod_theme, mod, project, src_img)

        # 生成轻量预览 JPEG 供网页手机长图预演（420px 宽，极速传输零卡顿）
        prev_w = 420
        prev_h = max(1, round((composed.height * prev_w) / composed.width))
        prev_img = composed.resize((prev_w, prev_h), Image.Resampling.LANCZOS)
        prev_name = f"{safe_slug(mod_id, f'm{idx}')}.jpg"
        prev_path = preview_dir / prev_name
        prev_img.save(prev_path, format="JPEG", quality=82, optimize=True)
        manifest_modules.append(
            {
                "moduleId": mod_id,
                "name": mod_name,
                "previewPath": str(prev_path),
                "width": width,
                "height": height,
            }
        )

        # 按目标平台规范导出与自动切片（非末屏详情图支持底部物理间距扩展）
        if platform == "original":
            if is_main:
                main_idx += 1
                rel_out = f"main/{main_idx:02d}_{safe_slug(mod_id)}.png"
                composed.save(output_dir / rel_out, format="PNG")
            else:
                detail_idx += 1
                rel_out = f"detail/{detail_idx:02d}_{safe_slug(mod_id)}.png"
                out_img = composed
                if mod_type != "parse_sheet" and screen_gap_px > 0 and detail_idx < total_detail_count:
                    padded = Image.new("RGB", (out_img.width, out_img.height + screen_gap_px), gap_rgba[:3])
                    padded.paste(out_img, (0, 0))
                    out_img = padded
                out_img.save(output_dir / rel_out, format="PNG")
                detail_html_imgs.append(rel_out)
            file_count += 1
            continue

        if is_main:
            main_idx += 1
            mw, mh = spec["main_size"]
            main_img = ImageOps.fit(composed, (mw, mh), method=Image.Resampling.LANCZOS, centering=(0.5, 0.35))
            jpg_bytes = encode_bounded_jpeg(main_img, spec["main_max_bytes"])
            rel_out = f"main/main_{main_idx:02d}.jpg"
            (output_dir / rel_out).write_bytes(jpg_bytes)
            file_count += 1
            continue

        detail_idx += 1
        target_w = spec["detail_width"]
        base_target_h = max(1, round((composed.height * target_w) / composed.width))
        norm = composed.resize((target_w, base_target_h), Image.Resampling.LANCZOS)
        export_gap_px = (
            max(1, round((screen_gap_px * target_w) / 750.0))
            if mod_type != "parse_sheet" and screen_gap_px > 0 and detail_idx < total_detail_count
            else 0
        )
        if export_gap_px > 0:
            padded = Image.new("RGB", (target_w, base_target_h + export_gap_px), gap_rgba[:3])
            padded.paste(norm, (0, 0))
            norm = padded
        target_h = base_target_h + export_gap_px
        max_slice_h = spec["max_slice_height"]
        if max_slice_h > 0 and target_h > max_slice_h:
            slice_count = (target_h + max_slice_h - 1) // max_slice_h
            for s_idx in range(slice_count):
                top = s_idx * max_slice_h
                bottom = min(target_h, top + max_slice_h)
                suffix = chr(97 + (s_idx % 26))
                rel_out = f"detail/detail_{detail_idx:02d}_{suffix}.jpg"
                norm.crop((0, top, target_w, bottom)).save(
                    output_dir / rel_out, format="JPEG", quality=90, optimize=True
                )
                detail_html_imgs.append(rel_out)
                file_count += 1
        else:
            rel_out = f"detail/detail_{detail_idx:02d}.jpg"
            norm.save(output_dir / rel_out, format="JPEG", quality=90, optimize=True)
            detail_html_imgs.append(rel_out)
            file_count += 1

    # 写出 layers.json 可编辑图层记录
    layers_data = {
        "projectId": project.get("id") or "",
        "name": project_name,
        "platform": platform,
        "platformLabel": spec["label"],
        "exportedAt": datetime.datetime.now(datetime.timezone.utc).isoformat(),
        "renderMode": project.get("renderMode") or "layered",
        "productionMode": project.get("productionMode") or "flatlay_ai",
        "screenGapPx": screen_gap_px,
        "screenGapColor": gap_hex,
        "product": project.get("product") or {},
        "modules": [
            {
                "id": m.get("id"),
                "name": m.get("name"),
                "type": m.get("type"),
                "enabled": True,
                "content": m.get("content") or {},
                "overlay": m.get("overlay") or {},
                "localRelativePath": m.get("localRelativePath") or "",
            }
            for m in modules
        ],
    }
    (output_dir / "layers.json").write_text(
        json.dumps(layers_data, ensure_ascii=False, indent=2), encoding="utf-8"
    )
    file_count += 1

    # 写出可双击直接查看效果的离线 preview.html
    imgs_html = "\n".join(f'<img src="{html.escape(src)}" alt="" />' for src in detail_html_imgs)
    preview_html = f"""<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>{html.escape(project_name)} · {html.escape(spec["label"])}本机预览</title>
<style>
  body {{ margin: 0; background: #141416; color: #f4f4f5; font-family: "Microsoft YaHei", sans-serif; display: flex; flex-direction: column; align-items: center; padding: 24px 12px; }}
  header {{ width: 100%; max-width: 420px; margin-bottom: 12px; font-size: 13px; color: #a1a1aa; display: flex; justify-content: space-between; }}
  main {{ width: 100%; max-width: 420px; background: {gap_hex}; border-radius: 14px; overflow: hidden; box-shadow: 0 24px 48px rgba(0,0,0,0.45); }}
  img {{ display: block; width: 100%; height: auto; }}
</style>
</head>
<body>
<header><span>{html.escape(project_name)}</span><span>{html.escape(spec["label"])}</span></header>
<main>{imgs_html}</main>
</body>
</html>"""
    preview_html_path = output_dir / "preview.html"
    preview_html_path.write_text(preview_html, encoding="utf-8")
    file_count += 1

    duration_sec = round(time.time() - started, 2)
    manifest = {
        "localOutputDir": str(output_dir),
        "previewHtmlPath": str(preview_html_path),
        "platform": platform,
        "platformLabel": spec["label"],
        "fileCount": file_count,
        "durationSec": duration_sec,
        "modules": manifest_modules,
    }
    manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")
    report_progress(100, f"本机精修排版与切片完成，共输出 {file_count} 个文件（耗时 {duration_sec}s）")


def main() -> int:
    parser = argparse.ArgumentParser(description="XUTI 详情页纯本机离线精修排版与切片导出")
    parser.add_argument("--config", required=True, help="任务配置文件路径")
    args = parser.parse_args()
    try:
        run_job(Path(args.config))
        return 0
    except Exception as exc:
        print(f"ERROR: {exc}", file=sys.stderr, flush=True)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
