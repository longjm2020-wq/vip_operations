#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
小序桌面端 · 0 Token 本机 GPU/CPU 物理级锁脸与 512 维人脸一致性脚本。

特性：
1. 复用现有便携 Python 环境（numpy / cv2 / PIL / onnxruntime），零新增 pip 包；
2. 优先使用 DirectML GPU（GTX 1660 SUPER / Intel / AMD 通用），异常自动回退 Local CPU；
3. 模型按需从国内镜像优先三源容灾下载到 %LOCALAPPDATA%\\XutiDesktopAssistant\\runtime\\models\\；
4. 内置纯 Python ONNX Protobuf wire parser，零额外依赖提取 inswapper 512x512 emap（支持 fp32/fp16）；
5. 绝不重绘衣服、发型与场景，采用内缩椭圆羽化蒙版与肤色光影匹配贴回原分辨率底图。
"""

from __future__ import annotations

import argparse
import json
import math
import os
import struct
import sys
import time
import urllib.request
from pathlib import Path
from typing import Dict, List, Optional, Tuple

import cv2
import numpy as np
import onnxruntime as ort
from PIL import Image, ImageOps

ARCFACE_DST_112 = np.array(
    [
        [38.2946, 51.6963],
        [73.5318, 51.5014],
        [56.0252, 71.7366],
        [41.5493, 92.3655],
        [70.7299, 92.2041],
    ],
    dtype=np.float32,
)
INSWAPPER_DST_128 = ARCFACE_DST_112 + np.array([8.0, 0.0], dtype=np.float32)
GFPGAN_DST_512 = INSWAPPER_DST_128 * 4.0

MODEL_SPECS: Dict[str, dict] = {
    "yunet": {
        "file": "yunet-face.onnx",
        "min_bytes": 150 * 1024,
        "label": "人脸检测模型 YuNet (0.2MB)",
        "urls": [
            "https://hf-mirror.com/opencv/face_detection_yunet/resolve/main/face_detection_yunet_2023mar.onnx",
            "https://huggingface.co/opencv/face_detection_yunet/resolve/main/face_detection_yunet_2023mar.onnx",
            "https://raw.githubusercontent.com/opencv/opencv_zoo/main/models/face_detection_yunet/face_detection_yunet_2023mar.onnx",
        ],
    },
    "arcface": {
        "file": "arcface_w600k_r50.onnx",
        "min_bytes": 100 * 1024 * 1024,
        "label": "512 维人脸特征模型 ArcFace (166MB)",
        "urls": [
            "https://hf-mirror.com/facefusion/models-3.0.0/resolve/main/arcface_w600k_r50.onnx",
            "https://huggingface.co/facefusion/models-3.0.0/resolve/main/arcface_w600k_r50.onnx",
            "https://github.com/facefusion/facefusion-assets/releases/download/models-3.0.0/arcface_w600k_r50.onnx",
        ],
    },
    "inswapper": {
        "file": "inswapper_128_fp16.onnx",
        "min_bytes": 200 * 1024 * 1024,
        "label": "物理级换脸模型 Inswapper FP16 (265MB)",
        "urls": [
            "https://hf-mirror.com/facefusion/models-3.0.0/resolve/main/inswapper_128_fp16.onnx",
            "https://huggingface.co/facefusion/models-3.0.0/resolve/main/inswapper_128_fp16.onnx",
            "https://github.com/facefusion/facefusion-assets/releases/download/models-3.0.0/inswapper_128_fp16.onnx",
        ],
    },
    "gfpgan": {
        "file": "gfpgan_1.4.onnx",
        "min_bytes": 250 * 1024 * 1024,
        "label": "五官高清还原模型 GFPGAN 1.4 (325MB)",
        "optional": True,
        "urls": [
            "https://hf-mirror.com/facefusion/models-3.0.0/resolve/main/gfpgan_1.4.onnx",
            "https://huggingface.co/facefusion/models-3.0.0/resolve/main/gfpgan_1.4.onnx",
            "https://github.com/facefusion/facefusion-assets/releases/download/models-3.0.0/gfpgan_1.4.onnx",
        ],
    },
}


def report_progress(pct: int, stage: str) -> None:
    clamped = max(0, min(100, int(pct)))
    print(f"PROGRESS {clamped} {stage}", flush=True)


def default_model_dir() -> Path:
    local_app = os.environ.get("LOCALAPPDATA") or str(Path.home() / "AppData" / "Local")
    return Path(local_app) / "XutiDesktopAssistant" / "runtime" / "models"


def download_model_with_fallback(
    spec_key: str,
    model_dir: Path,
    pct_start: int,
    pct_end: int,
) -> Path:
    spec = MODEL_SPECS[spec_key]
    model_dir.mkdir(parents=True, exist_ok=True)
    target = model_dir / spec["file"]
    if target.is_file() and target.stat().st_size >= spec["min_bytes"]:
        return target

    last_err: Optional[Exception] = None
    for idx, url in enumerate(spec["urls"]):
        part = target.with_name(f"{target.name}.part.{os.getpid()}")
        try:
            report_progress(pct_start, f"首次准备{spec['label']}（镜像 {idx + 1}/{len(spec['urls'])}）...")
            req = urllib.request.Request(url, headers={"User-Agent": "XutiDesktopAssistant/1.21.2"})
            with urllib.request.urlopen(req, timeout=180) as resp:
                total = int(resp.headers.get("Content-Length") or 0)
                downloaded = 0
                last_reported = -1
                with open(part, "wb") as fp:
                    while True:
                        chunk = resp.read(1024 * 256)
                        if not chunk:
                            break
                        fp.write(chunk)
                        downloaded += len(chunk)
                        if total > 0:
                            ratio = min(1.0, downloaded / total)
                            cur_pct = pct_start + int((pct_end - pct_start) * ratio)
                            if cur_pct >= last_reported + 3:
                                last_reported = cur_pct
                                mb_done = downloaded / (1024 * 1024)
                                mb_all = total / (1024 * 1024)
                                report_progress(
                                    cur_pct,
                                    f"下载{spec['label']}：{mb_done:.1f}/{mb_all:.1f} MB",
                                )
            if part.stat().st_size < spec["min_bytes"]:
                raise IOError(f"下载文件大小异常: {part.stat().st_size} bytes")
            os.replace(part, target)
            return target
        except Exception as exc:
            last_err = exc
            try:
                if part.exists():
                    part.unlink()
            except OSError:
                pass
    raise RuntimeError(f"模型下载失败 ({spec['file']}): {last_err}")


def create_ort_session(model_path: Path) -> Tuple[ort.InferenceSession, str]:
    """优先启用 DirectML GPU，失败时无缝降级 CPU。"""
    available = ort.get_available_providers()
    sess_opts = ort.SessionOptions()
    sess_opts.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
    if "DmlExecutionProvider" in available:
        try:
            sess = ort.InferenceSession(
                str(model_path),
                sess_options=sess_opts,
                providers=["DmlExecutionProvider", "CPUExecutionProvider"],
            )
            if "DmlExecutionProvider" in sess.get_providers():
                return sess, "DirectML GPU"
            return sess, "Local CPU"
        except Exception:
            pass
    sess = ort.InferenceSession(
        str(model_path),
        sess_options=sess_opts,
        providers=["CPUExecutionProvider"],
    )
    return sess, "Local CPU"


def _read_varint(buf: memoryview, pos: int, end: int) -> Tuple[int, int]:
    result = 0
    shift = 0
    while pos < end:
        b = buf[pos]
        pos += 1
        result |= (b & 0x7F) << shift
        if (b & 0x80) == 0:
            return result, pos
        shift += 7
        if shift > 63:
            break
    raise ValueError("Protobuf varint 解析越界")


def _skip_field(buf: memoryview, pos: int, end: int, wire_type: int) -> int:
    if wire_type == 0:
        _, pos = _read_varint(buf, pos, end)
        return pos
    if wire_type == 1:
        return pos + 8
    if wire_type == 2:
        length, pos = _read_varint(buf, pos, end)
        return pos + length
    if wire_type == 5:
        return pos + 4
    raise ValueError(f"不支持的 Protobuf wire type: {wire_type}")


def _parse_tensor_proto(buf: memoryview, start: int, end: int) -> Tuple[List[int], int, bytes, List[float]]:
    dims: List[int] = []
    data_type = 0
    raw_data = b""
    float_data: List[float] = []
    pos = start
    while pos < end:
        tag, pos = _read_varint(buf, pos, end)
        field_no = tag >> 3
        wire_type = tag & 0x07
        if field_no == 1 and wire_type == 0:
            d, pos = _read_varint(buf, pos, end)
            dims.append(d)
        elif field_no == 1 and wire_type == 2:
            length, sub_start = _read_varint(buf, pos, end)
            sub_end = min(end, sub_start + length)
            p = sub_start
            while p < sub_end:
                d, p = _read_varint(buf, p, sub_end)
                dims.append(d)
            pos = sub_end
        elif field_no == 2 and wire_type == 0:
            data_type, pos = _read_varint(buf, pos, end)
        elif field_no == 4 and wire_type == 5:
            float_data.append(struct.unpack_from("<f", buf, pos)[0])
            pos += 4
        elif field_no == 4 and wire_type == 2:
            length, sub_start = _read_varint(buf, pos, end)
            sub_end = min(end, sub_start + length)
            cnt = (sub_end - sub_start) // 4
            if cnt > 0:
                float_data.extend(struct.unpack_from(f"<{cnt}f", buf, sub_start))
            pos = sub_end
        elif field_no == 9 and wire_type == 2:
            length, sub_start = _read_varint(buf, pos, end)
            sub_end = min(end, sub_start + length)
            raw_data = bytes(buf[sub_start:sub_end])
            pos = sub_end
        else:
            pos = _skip_field(buf, pos, end, wire_type)
    return dims, data_type, raw_data, float_data


def extract_inswapper_emap(onnx_bytes: bytes) -> np.ndarray:
    """零依赖解析 ONNX Protobuf，提取 inswapper 512x512 emap（支持 fp32 与 fp16）。"""
    mv = memoryview(onnx_bytes)
    end = len(mv)
    pos = 0
    graph_start = -1
    graph_end = -1
    while pos < end:
        tag, pos = _read_varint(mv, pos, end)
        field_no = tag >> 3
        wire_type = tag & 0x07
        if field_no == 7 and wire_type == 2:
            length, sub_start = _read_varint(mv, pos, end)
            graph_start = sub_start
            graph_end = min(end, sub_start + length)
            break
        pos = _skip_field(mv, pos, end, wire_type)

    if graph_start < 0:
        raise ValueError("ONNX 文件缺少 GraphProto")

    last_slice: Optional[Tuple[int, int]] = None
    matched: Optional[Tuple[List[int], int, bytes, List[float]]] = None
    pos = graph_start
    while pos < graph_end:
        tag, pos = _read_varint(mv, pos, graph_end)
        field_no = tag >> 3
        wire_type = tag & 0x07
        if field_no == 5 and wire_type == 2:
            length, sub_start = _read_varint(mv, pos, graph_end)
            sub_end = min(graph_end, sub_start + length)
            last_slice = (sub_start, sub_end)
            if 512 * 512 * 2 <= length <= 512 * 512 * 4 + 4096:
                parsed = _parse_tensor_proto(mv, sub_start, sub_end)
                if parsed[0] == [512, 512]:
                    matched = parsed
            pos = sub_end
        else:
            pos = _skip_field(mv, pos, graph_end, wire_type)

    chosen = matched or (_parse_tensor_proto(mv, last_slice[0], last_slice[1]) if last_slice else None)
    if chosen is None:
        raise ValueError("ONNX GraphProto 缺少 initializer")
    _, data_type, raw_data, float_data = chosen
    if raw_data:
        if data_type == 1:
            arr = np.frombuffer(raw_data, dtype=np.float32).copy()
        elif data_type == 10:
            arr = np.frombuffer(raw_data, dtype=np.float16).astype(np.float32)
        else:
            raise ValueError(f"不支持的 emap data_type: {data_type}")
    elif float_data:
        arr = np.asarray(float_data, dtype=np.float32)
    else:
        raise ValueError("emap initializer 无有效权重数据")
    if arr.size != 512 * 512:
        raise ValueError(f"emap 元素数异常: {arr.size}")
    return arr.reshape((512, 512))


def estimate_similarity_transform_5pts(src: np.ndarray, dst: np.ndarray) -> np.ndarray:
    """标准 2D Umeyama 无反射相似变换，返回 2x3 仿射矩阵。"""
    src_f = np.asarray(src, dtype=np.float64)
    dst_f = np.asarray(dst, dtype=np.float64)
    mean_s = src_f.mean(axis=0)
    mean_d = dst_f.mean(axis=0)
    cs = src_f - mean_s
    cd = dst_f - mean_d
    var_s = float(np.sum(cs * cs))
    if var_s < 1e-8:
        tx, ty = mean_d - mean_s
        return np.array([[1.0, 0.0, tx], [0.0, 1.0, ty]], dtype=np.float32)
    num_cos = float(np.sum(cs[:, 0] * cd[:, 0] + cs[:, 1] * cd[:, 1]))
    num_sin = float(np.sum(cs[:, 0] * cd[:, 1] - cs[:, 1] * cd[:, 0]))
    a = num_cos / var_s
    c = num_sin / var_s
    b = -c
    d = a
    tx = mean_d[0] - (a * mean_s[0] + b * mean_s[1])
    ty = mean_d[1] - (c * mean_s[0] + d * mean_s[1])
    return np.array([[a, b, tx], [c, d, ty]], dtype=np.float32)


def load_image_rgb(path: Path) -> np.ndarray:
    with Image.open(path) as img:
        oriented = ImageOps.exif_transpose(img).convert("RGB")
        return np.asarray(oriented, dtype=np.uint8)


def detect_primary_face(rgb: np.ndarray, yunet_path: Path) -> Optional[dict]:
    h, w = rgb.shape[:2]
    max_side = 640.0
    scale = min(1.0, max_side / max(w, h))
    rw = max(1, int(round(w * scale)))
    rh = max(1, int(round(h * scale)))
    bgr_small = cv2.cvtColor(cv2.resize(rgb, (rw, rh), interpolation=cv2.INTER_AREA), cv2.COLOR_RGB2BGR)
    detector = cv2.FaceDetectorYN_create(str(yunet_path), "", (rw, rh), 0.62, 0.3, 5000)
    _, faces = detector.detect(bgr_small)
    if faces is None or len(faces) == 0:
        return None
    # 按面积 * 置信度挑选主脸
    best = max(faces, key=lambda f: float(f[2]) * float(f[3]) * float(f[14]))
    kps = np.array(
        [
            [best[4] / scale, best[5] / scale],
            [best[6] / scale, best[7] / scale],
            [best[8] / scale, best[9] / scale],
            [best[10] / scale, best[11] / scale],
            [best[12] / scale, best[13] / scale],
        ],
        dtype=np.float32,
    )
    return {
        "bbox": [float(best[0] / scale), float(best[1] / scale), float(best[2] / scale), float(best[3] / scale)],
        "score": float(best[14]),
        "landmarks": kps,
    }


def cosine_to_score(cosine: float) -> Tuple[int, str, str]:
    c = max(-1.0, min(1.0, float(cosine)))
    if c >= 0.42:
        return min(100, int(round(90 + ((c - 0.42) / 0.48) * 10))), "pass", "高度一致"
    if c >= 0.30:
        return int(round(65 + ((c - 0.30) / 0.12) * 24)), "warn", "轻微漂移"
    return max(0, int(round((max(0.0, c) / 0.30) * 64))), "fail", "明显漂移"


def l2_normalize(vec: np.ndarray) -> np.ndarray:
    norm = float(np.linalg.norm(vec))
    if norm < 1e-12:
        return np.zeros_like(vec, dtype=np.float32)
    return (vec / norm).astype(np.float32)


def extract_embedding(session: ort.InferenceSession, rgb: np.ndarray, landmarks: np.ndarray) -> np.ndarray:
    m = estimate_similarity_transform_5pts(landmarks, ARCFACE_DST_112)
    aligned = cv2.warpAffine(rgb, m, (112, 112), flags=cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE)
    inp = (aligned.astype(np.float32) - 127.5) / 127.5
    inp = np.transpose(inp, (2, 0, 1))[None, ...]
    inp_info = session.get_inputs()[0]
    if "float16" in inp_info.type:
        inp = inp.astype(np.float16)
    out = session.run(None, {inp_info.name: inp})[0]
    return l2_normalize(np.asarray(out, dtype=np.float32).reshape(-1))


def build_soft_face_mask(w: int, h: int) -> np.ndarray:
    yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
    nx = (xx - w * 0.5) / (w * 0.40)
    ny = (yy - h * 0.52) / (h * 0.43)
    dist = np.sqrt(nx * nx + ny * ny)
    inner = 0.62
    t = np.clip((dist - inner) / (1.0 - inner), 0.0, 1.0)
    mask = 1.0 - t * t * (3.0 - 2.0 * t)
    edge_x = np.minimum(xx / (w * 0.08), (w - 1 - xx) / (w * 0.08))
    edge_y = np.minimum(yy / (h * 0.08), (h - 1 - yy) / (h * 0.08))
    border = np.clip(np.minimum(edge_x, edge_y), 0.0, 1.0)
    return (mask * border).astype(np.float32)


def paste_back_with_color_match(
    base_rgb: np.ndarray,
    face_rgb: np.ndarray,
    forward_m: np.ndarray,
) -> np.ndarray:
    base_h, base_w = base_rgb.shape[:2]
    fh, fw = face_rgb.shape[:2]
    mask = build_soft_face_mask(fw, fh)

    target_crop = cv2.warpAffine(base_rgb, forward_m, (fw, fh), flags=cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE)
    core = mask >= 0.72
    face_f = face_rgb.astype(np.float32)
    if np.count_nonzero(core) > 16:
        weights = mask[core][:, None]
        w_sum = float(np.sum(weights))
        mean_f = np.sum(face_f[core] * weights, axis=0) / w_sum
        mean_t = np.sum(target_crop[core].astype(np.float32) * weights, axis=0) / w_sum
        var_f = np.sum(((face_f[core] - mean_f) ** 2) * weights, axis=0) / w_sum
        var_t = np.sum(((target_crop[core].astype(np.float32) - mean_t) ** 2) * weights, axis=0) / w_sum
        sf = np.sqrt(var_f)
        st = np.sqrt(var_t)
        gain = np.ones(3, dtype=np.float32)
        for c in range(3):
            if sf[c] > 2.0:
                raw = float(st[c] / sf[c])
                gain[c] = 1.0 + (max(0.75, min(1.28, raw)) - 1.0) * 0.65
        target_mean = mean_f + (mean_t - mean_f) * 0.72
        adjusted = np.clip((face_f - mean_f) * gain + target_mean, 0.0, 255.0)
    else:
        adjusted = face_f

    inv_m = cv2.invertAffineTransform(forward_m)
    warped_face = cv2.warpAffine(
        adjusted,
        inv_m,
        (base_w, base_h),
        flags=cv2.INTER_LINEAR,
        borderMode=cv2.BORDER_CONSTANT,
        borderValue=(0, 0, 0),
    )
    warped_mask = cv2.warpAffine(
        mask,
        inv_m,
        (base_w, base_h),
        flags=cv2.INTER_LINEAR,
        borderMode=cv2.BORDER_CONSTANT,
        borderValue=0.0,
    )
    # 轻量高斯平滑让边缘更自然
    ksize = max(3, (int(round(min(base_w, base_h) * 0.008)) | 1))
    warped_mask = cv2.GaussianBlur(warped_mask, (ksize, ksize), 0)[..., None]
    out = base_rgb.astype(np.float32) * (1.0 - warped_mask) + warped_face * warped_mask
    return np.clip(np.round(out), 0, 255).astype(np.uint8)


def run_self_test() -> int:
    # 1. 测试 Protobuf emap fp32 与 fp16 提取
    def encode_varint(n: int) -> bytes:
        out = bytearray()
        while True:
            b = n & 0x7F
            n >>= 7
            if n:
                out.append(b | 0x80)
            else:
                out.append(b)
                break
        return bytes(out)

    def encode_len_field(field_no: int, payload: bytes) -> bytes:
        return encode_varint((field_no << 3) | 2) + encode_varint(len(payload)) + payload

    for dtype_code, np_dtype in ((1, np.float32), (10, np.float16)):
        mat = np.linspace(-0.5, 0.5, 512 * 512, dtype=np_dtype)
        tensor = (
            encode_varint((1 << 3) | 0) + encode_varint(512)
            + encode_varint((1 << 3) | 0) + encode_varint(512)
            + encode_varint((2 << 3) | 0) + encode_varint(dtype_code)
            + encode_len_field(9, mat.tobytes())
        )
        graph = encode_len_field(5, tensor)
        model = encode_len_field(7, graph)
        parsed = extract_inswapper_emap(model)
        assert parsed.shape == (512, 512)
        assert np.allclose(parsed, mat.reshape((512, 512)).astype(np.float32), atol=1e-3), f"emap mismatch for dtype {dtype_code}"

    # 2. 测试 5 点相似变换正逆误差
    theta = 0.25
    scale = 1.4
    rot = np.array([[math.cos(theta) * scale, -math.sin(theta) * scale], [math.sin(theta) * scale, math.cos(theta) * scale]])
    shift = np.array([120.0, 80.0])
    dst_pts = (ARCFACE_DST_112 @ rot.T) + shift
    m = estimate_similarity_transform_5pts(ARCFACE_DST_112, dst_pts)
    ones = np.ones((5, 1), dtype=np.float32)
    mapped = (np.hstack([ARCFACE_DST_112, ones]) @ m.T)
    assert np.max(np.abs(mapped - dst_pts)) < 1e-3, "Umeyama forward transform error too large"

    # 3. 测试贴回与色彩匹配
    base = np.full((320, 240, 3), 180, dtype=np.uint8)
    face = np.full((128, 128, 3), 120, dtype=np.uint8)
    m_paste = np.array([[0.8, 0.0, 0.0], [0.0, 0.8, 0.0]], dtype=np.float32)
    pasted = paste_back_with_color_match(base, face, m_paste)
    assert pasted.shape == base.shape and pasted.dtype == np.uint8
    assert np.all(pasted[300, 220] == 180), "Corner pixels outside face mask must stay untouched"

    print(json.dumps({"ok": True, "providers": ort.get_available_providers()}))
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description="XUTI 0 Token local GPU face lock")
    parser.add_argument("--mode", choices=["swap", "verify"], default="swap")
    parser.add_argument("--source", type=str, default="")
    parser.add_argument("--target", type=str, default="")
    parser.add_argument("--output", type=str, default="")
    parser.add_argument("--model-dir", type=str, default="")
    parser.add_argument("--manifest", type=str, default="")
    parser.add_argument("--no-enhance", action="store_true")
    parser.add_argument("--self-test", action="store_true")
    args = parser.parse_args()

    if args.self_test:
        return run_self_test()

    t0 = time.time()
    model_dir = Path(args.model_dir) if args.model_dir else default_model_dir()
    source_path = Path(args.source)
    target_path = Path(args.target)
    if not source_path.is_file() or not target_path.is_file():
        raise FileNotFoundError("源人脸图或目标图不存在")

    yunet_path = download_model_with_fallback("yunet", model_dir, 5, 10)
    arcface_path = download_model_with_fallback("arcface", model_dir, 10, 32)

    report_progress(35, "正在检测人脸与 5 点关键点...")
    src_rgb = load_image_rgb(source_path)
    tgt_rgb = load_image_rgb(target_path)
    src_face = detect_primary_face(src_rgb, yunet_path)
    if src_face is None:
        raise ValueError("基准人脸图中未检测到清晰正侧脸，请更换更清晰的面部特写")
    tgt_face = detect_primary_face(tgt_rgb, yunet_path)

    if args.mode == "verify":
        if tgt_face is None:
            result = {
                "ok": True,
                "mode": "verify",
                "faceDetected": False,
                "score": 100,
                "cosine": None,
                "provider": "Local CPU",
                "durationMs": int((time.time() - t0) * 1000),
            }
        else:
            arc_sess, provider = create_ort_session(arcface_path)
            src_emb = extract_embedding(arc_sess, src_rgb, src_face["landmarks"])
            tgt_emb = extract_embedding(arc_sess, tgt_rgb, tgt_face["landmarks"])
            cos = float(np.dot(src_emb, tgt_emb))
            score, status, label = cosine_to_score(cos)
            result = {
                "ok": True,
                "mode": "verify",
                "faceDetected": True,
                "score": score,
                "status": status,
                "label": label,
                "cosine": round(cos, 6),
                "provider": provider,
                "durationMs": int((time.time() - t0) * 1000),
            }
        if args.manifest:
            Path(args.manifest).write_text(json.dumps(result, ensure_ascii=False), encoding="utf-8")
        print(json.dumps(result, ensure_ascii=False))
        return 0

    if tgt_face is None:
        raise ValueError("当前分镜底图中未检测到清晰人脸，无需执行物理锁脸")
    if not args.output:
        raise ValueError("swap 模式缺少 --output 参数")

    inswapper_path = download_model_with_fallback("inswapper", model_dir, 36, 62)
    gfpgan_path: Optional[Path] = None
    if not args.no_enhance:
        try:
            gfpgan_path = download_model_with_fallback("gfpgan", model_dir, 62, 82)
        except Exception:
            gfpgan_path = None

    report_progress(84, "正在加载本机推理引擎...")
    arc_sess, provider = create_ort_session(arcface_path)
    src_emb = extract_embedding(arc_sess, src_rgb, src_face["landmarks"])
    before_emb = extract_embedding(arc_sess, tgt_rgb, tgt_face["landmarks"])
    before_cos = float(np.dot(src_emb, before_emb))
    before_score, _, _ = cosine_to_score(before_cos)

    report_progress(88, f"正在使用 {provider} 执行 0 Token 物理级锁脸...")
    emap = extract_inswapper_emap(inswapper_path.read_bytes())
    latent = l2_normalize(src_emb @ emap)
    swap_sess, swap_provider = create_ort_session(inswapper_path)
    if swap_provider == "DirectML GPU":
        provider = swap_provider

    m128 = estimate_similarity_transform_5pts(tgt_face["landmarks"], INSWAPPER_DST_128)
    crop128 = cv2.warpAffine(tgt_rgb, m128, (128, 128), flags=cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE)
    tgt_tensor = np.transpose(crop128.astype(np.float32) / 255.0, (2, 0, 1))[None, ...]
    latent_tensor = latent[None, :]

    feeds: Dict[str, np.ndarray] = {}
    for inp in swap_sess.get_inputs():
        is_fp16 = "float16" in inp.type
        if "source" in inp.name.lower() or (len(inp.shape) == 2 and inp.shape[1] == 512):
            feeds[inp.name] = latent_tensor.astype(np.float16 if is_fp16 else np.float32)
        else:
            feeds[inp.name] = tgt_tensor.astype(np.float16 if is_fp16 else np.float32)

    swap_out = swap_sess.run(None, feeds)[0]
    swap_rgb = np.transpose(np.asarray(swap_out[0], dtype=np.float32), (1, 2, 0))
    swapped128 = np.clip(np.round(swap_rgb * 255.0), 0, 255).astype(np.uint8)

    enhanced = False
    final_face = swapped128
    final_m = m128
    if gfpgan_path is not None:
        try:
            report_progress(92, "正在执行 GFPGAN 512×512 五官高清还原...")
            gf_sess, _ = create_ort_session(gfpgan_path)
            up512 = cv2.resize(swapped128, (512, 512), interpolation=cv2.INTER_LANCZOS4)
            gf_inp = np.transpose(up512.astype(np.float32) / 127.5 - 1.0, (2, 0, 1))[None, ...]
            gf_info = gf_sess.get_inputs()[0]
            if "float16" in gf_info.type:
                gf_inp = gf_inp.astype(np.float16)
            gf_out = gf_sess.run(None, {gf_info.name: gf_inp})[0]
            gf_rgb = np.transpose(np.asarray(gf_out[0], dtype=np.float32), (1, 2, 0))
            gf_u8 = np.clip((gf_rgb + 1.0) * 127.5, 0.0, 255.0)
            # 0.78 融合保留真实毛孔与皮肤纹理
            final_face = np.clip(np.round(gf_u8 * 0.78 + up512.astype(np.float32) * 0.22), 0, 255).astype(np.uint8)
            final_m = estimate_similarity_transform_5pts(tgt_face["landmarks"], GFPGAN_DST_512)
            enhanced = True
        except Exception:
            enhanced = False

    report_progress(96, "正在匹配肤色光影并羽化贴回原图...")
    pasted = paste_back_with_color_match(tgt_rgb, final_face, final_m)
    after_emb = extract_embedding(arc_sess, pasted, tgt_face["landmarks"])
    after_cos = float(np.dot(src_emb, after_emb))
    after_score, _, _ = cosine_to_score(after_cos)

    out_path = Path(args.output)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    Image.fromarray(pasted).save(out_path, format="PNG", compress_level=6)

    result = {
        "ok": True,
        "mode": "swap",
        "faceDetected": True,
        "provider": provider,
        "enhanced": enhanced,
        "beforeCosine": round(before_cos, 6),
        "afterCosine": round(after_cos, 6),
        "beforeScore": before_score,
        "afterScore": after_score,
        "width": int(pasted.shape[1]),
        "height": int(pasted.shape[0]),
        "durationMs": int((time.time() - t0) * 1000),
    }
    if args.manifest:
        Path(args.manifest).write_text(json.dumps(result, ensure_ascii=False), encoding="utf-8")
    report_progress(100, f"物理锁脸完成（{provider}）")
    print(json.dumps(result, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception as exc:
        print(str(exc), file=sys.stderr, flush=True)
        sys.exit(1)
