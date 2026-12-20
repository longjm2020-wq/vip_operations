#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
小序桌面端 v1.9.0 — 通用本机后台静默数据/文件批处理引擎 (0 Token · 无窗 · 绝不抢占前台)
严格只读输入目录，所有产物一律输出至独立子目录，绝不破坏用户原件。
支持四大商业高频模式：
  1. folder_inventory  : 全量目录盘点、类型体积统计与重复文件 SHA-256 去重检测
  2. table_clean_merge : Excel(.xlsx)/CSV 批量合并、去重、分组求和汇总并输出清洗总表
  3. batch_rename      : 安全规则批量复制重命名（独立目录输出 + 完整原名->新名映射回滚表）
  4. doc_extract_merge : 批量提取 TXT/MD/CSV/JSON/DOCX/PDF 文本汇总，大幅削减云端 AI Token
"""

import argparse
import csv
import datetime
import hashlib
import json
import os
import re
import shutil
import sys
import xml.etree.ElementTree as ET
import zipfile
from collections import Counter, defaultdict


def emit_progress(pct: int, stage: str) -> None:
    safe_pct = max(1, min(99, int(pct)))
    print(f"PROGRESS {safe_pct} {stage}", flush=True)


def safe_subdir_name(raw: str, default_prefix: str) -> str:
    cleaned = re.sub(r'[\\/:*?"<>|\x00-\x1f]+', "_", str(raw or "")).strip(" .")
    if not cleaned or ".." in cleaned:
        stamp = datetime.datetime.now().strftime("%Y%m%d_%H%M%S")
        return f"{default_prefix}_{stamp}"
    return cleaned[:80]


FULL_HASH_LIMIT_BYTES = 32 * 1024 * 1024
HEAD_SAMPLE_BYTES = 16 * 1024 * 1024
MID_SAMPLE_BYTES = 8 * 1024 * 1024
TAIL_SAMPLE_BYTES = 8 * 1024 * 1024
DOC_MAX_CHARS = 200_000
_NUMERIC_LITERAL_RE = re.compile(r"^[+-]?\d+(?:\.\d+)?$")


def csv_safe_cell(val):
    """防止 Excel 打开 CSV 时将公式前缀字符解释为可执行公式，保留合法负数与数值。"""
    if val is None or isinstance(val, (int, float, bool)):
        return val
    text = str(val)
    stripped = text.lstrip(" ")
    if not stripped:
        return text
    if stripped[0] in ("=", "+", "-", "@", "\t", "\r"):
        if _NUMERIC_LITERAL_RE.match(stripped):
            return text
        return "'" + text
    return text


def sha256_file(path: str):
    """<=32MB 做全量 SHA-256；>32MB 结合文件大小做头 16MB + 中 8MB + 尾 8MB 分块哈希。"""
    h = hashlib.sha256()
    size = os.path.getsize(path)
    if size <= FULL_HASH_LIMIT_BYTES:
        with open(path, "rb") as f:
            while True:
                chunk = f.read(65536)
                if not chunk:
                    break
                h.update(chunk)
        return h.hexdigest()[:24], "full"

    h.update(f"{size}:".encode("ascii"))
    with open(path, "rb") as f:
        h.update(f.read(HEAD_SAMPLE_BYTES))
        mid_offset = max(0, (size // 2) - (MID_SAMPLE_BYTES // 2))
        f.seek(mid_offset)
        h.update(f.read(MID_SAMPLE_BYTES))
        tail_offset = max(0, size - TAIL_SAMPLE_BYTES)
        f.seek(tail_offset)
        h.update(f.read(TAIL_SAMPLE_BYTES))
    return h.hexdigest()[:24], "sampled_head_mid_tail_32mb"


def collect_files(input_dir: str, recursive: bool, extensions: list, exclude_dir: str) -> list:
    norm_exts = {
        (e.lower() if e.startswith(".") else "." + e.lower())
        for e in (extensions or [])
        if str(e).strip()
    }
    exclude_abs = os.path.abspath(exclude_dir).lower() if exclude_dir else ""
    found = []
    if recursive:
        for root, dirs, files in os.walk(input_dir):
            # 跳过输出目录和系统隐藏目录
            dirs[:] = [
                d
                for d in dirs
                if not d.startswith(".")
                and not d.startswith("小序静默处理_")
                and not d.startswith("小序精修_")
                and not d.startswith("小序剪辑_")
                and os.path.abspath(os.path.join(root, d)).lower() != exclude_abs
            ]
            for fn in sorted(files):
                if fn.startswith("~$") or fn.startswith("."):
                    continue
                full = os.path.join(root, fn)
                ext = os.path.splitext(fn)[1].lower()
                if norm_exts and ext not in norm_exts:
                    continue
                found.append(full)
    else:
        for fn in sorted(os.listdir(input_dir)):
            if fn.startswith("~$") or fn.startswith("."):
                continue
            full = os.path.join(input_dir, fn)
            if not os.path.isfile(full):
                continue
            ext = os.path.splitext(fn)[1].lower()
            if norm_exts and ext not in norm_exts:
                continue
            found.append(full)
    return found


def read_xlsx_rows_pure(path: str) -> list:
    """不依赖第三方库，直接解析标准 .xlsx 首个工作表，兼容极简 Python 环境。"""
    rows_out = []
    try:
        import openpyxl  # type: ignore

        wb = openpyxl.load_workbook(path, read_only=True, data_only=True)
        ws = wb.active
        for row in ws.iter_rows(values_only=True):
            if any(cell is not None and str(cell).strip() != "" for cell in row):
                rows_out.append(["" if cell is None else str(cell).strip() for cell in row])
        wb.close()
        return rows_out
    except Exception:
        pass

    with zipfile.ZipFile(path, "r") as zf:
        shared_strings = []
        if "xl/sharedStrings.xml" in zf.namelist():
            root = ET.fromstring(zf.read("xl/sharedStrings.xml"))
            for si in root.iter():
                if si.tag.endswith("}si") or si.tag == "si":
                    parts = [t.text or "" for t in si.iter() if t.tag.endswith("}t") or t.tag == "t"]
                    shared_strings.append("".join(parts))
        sheet_names = sorted(
            n for n in zf.namelist() if re.match(r"^xl/worksheets/sheet\d+\.xml$", n)
        )
        if not sheet_names:
            return []
        sroot = ET.fromstring(zf.read(sheet_names[0]))
        for row_el in sroot.iter():
            if not (row_el.tag.endswith("}row") or row_el.tag == "row"):
                continue
            row_vals = []
            for cell in row_el:
                if not (cell.tag.endswith("}c") or cell.tag == "c"):
                    continue
                ctype = cell.attrib.get("t", "")
                val_text = ""
                for child in cell:
                    if child.tag.endswith("}v") or child.tag == "v":
                        val_text = child.text or ""
                    elif child.tag.endswith("}is") or child.tag == "is":
                        val_text = "".join(
                            t.text or "" for t in child.iter() if t.tag.endswith("}t") or t.tag == "t"
                        )
                if ctype == "s" and val_text.isdigit():
                    idx = int(val_text)
                    val_text = shared_strings[idx] if 0 <= idx < len(shared_strings) else ""
                row_vals.append(val_text.strip())
            if any(v != "" for v in row_vals):
                rows_out.append(row_vals)
    return rows_out


def read_csv_rows(path: str) -> list:
    for enc in ("utf-8-sig", "gb18030", "utf-8"):
        try:
            with open(path, "r", encoding=enc, newline="") as f:
                return [
                    [str(c).strip() for c in r]
                    for r in csv.reader(f)
                    if any(str(c).strip() != "" for c in r)
                ]
        except UnicodeDecodeError:
            continue
    return []


def parse_numeric_cell(raw: str):
    """解析数值单元格并保留是否包含百分号，避免百分比列被错误累加。"""
    if raw is None:
        return None, False
    text = str(raw).strip()
    if not text:
        return None, False
    is_pct = "%" in text
    cleaned = text.replace(",", "").replace("¥", "").replace("￥", "").replace("%", "").strip()
    if not cleaned:
        return None, False
    try:
        return float(cleaned), is_pct
    except ValueError:
        return None, False


def parse_number(raw: str):
    val, _ = parse_numeric_cell(raw)
    return val


def read_docx_text(path: str) -> str:
    try:
        with zipfile.ZipFile(path, "r") as zf:
            if "word/document.xml" not in zf.namelist():
                return ""
            root = ET.fromstring(zf.read("word/document.xml"))
            paras = []
            for p in root.iter():
                if p.tag.endswith("}p") or p.tag == "p":
                    texts = [t.text or "" for t in p.iter() if t.tag.endswith("}t") or t.tag == "t"]
                    line = "".join(texts).strip()
                    if line:
                        paras.append(line)
            return "\n".join(paras)
    except Exception:
        return ""


def detect_pdf_engine() -> bool:
    for mod in ("pypdf", "PyPDF2"):
        try:
            __import__(mod)
            return True
        except Exception:
            continue
    return False


def read_pdf_text(path: str):
    for mod in ("pypdf", "PyPDF2"):
        try:
            m = __import__(mod)
            reader = m.PdfReader(path)
            return (
                "\n".join((page.extract_text() or "").strip() for page in reader.pages[:60]),
                True,
            )
        except Exception:
            continue
    return "[未安装 pypdf，跳过 PDF 文本提取，已保留文件名元数据]", False


def run_folder_inventory(input_dir: str, output_dir: str, params: dict) -> dict:
    emit_progress(15, "正在后台静默扫描目录与文件统计...")
    files = collect_files(
        input_dir, bool(params.get("recursive", True)), params.get("extensions") or [], output_dir
    )
    ext_counts = Counter()
    ext_bytes = defaultdict(int)
    size_groups = defaultdict(list)
    total_bytes = 0
    rows_csv = []
    total = max(1, len(files))

    for i, fp in enumerate(files):
        try:
            st = os.stat(fp)
            sz = st.st_size
            mtime = datetime.datetime.fromtimestamp(st.st_mtime).strftime("%Y-%m-%d %H:%M:%S")
        except OSError:
            continue
        rel = os.path.relpath(fp, input_dir)
        ext = os.path.splitext(fp)[1].lower() or "(无后缀)"
        ext_counts[ext] += 1
        ext_bytes[ext] += sz
        total_bytes += sz
        if sz > 0:
            size_groups[sz].append(fp)
        rows_csv.append([rel, ext, sz, round(sz / 1024.0, 2), mtime])
        if i % 80 == 0:
            emit_progress(15 + int((i / total) * 50), f"盘点中 ({i + 1}/{len(files)})...")

    emit_progress(72, "正在执行重复文件 SHA-256 指纹核验...")
    dup_groups = []
    for sz, paths in size_groups.items():
        if len(paths) < 2:
            continue
        by_hash = defaultdict(list)
        mode_by_hash = {}
        for p in paths:
            try:
                digest, hash_mode = sha256_file(p)
                by_hash[digest].append(os.path.relpath(p, input_dir))
                mode_by_hash[digest] = hash_mode
            except OSError:
                continue
        for digest, rels in by_hash.items():
            if len(rels) > 1:
                dup_groups.append(
                    {
                        "sha256": digest,
                        "hashMode": mode_by_hash[digest],
                        "sizeBytes": sz,
                        "files": rels[:10],
                    }
                )

    csv_path = os.path.join(output_dir, "目录盘点清单.csv")
    with open(csv_path, "w", encoding="utf-8-sig", newline="") as f:
        w = csv.writer(f)
        w.writerow(["相对路径", "扩展名", "字节数", "大小(KB)", "修改时间"])
        for row_item in rows_csv:
            w.writerow([csv_safe_cell(c) for c in row_item])

    top_exts = [
        {"ext": ext, "count": cnt, "sizeMB": round(ext_bytes[ext] / (1024 * 1024), 2)}
        for ext, cnt in ext_counts.most_common(12)
    ]
    summary = {
        "operation": "folder_inventory",
        "totalFiles": len(rows_csv),
        "processedCount": len(rows_csv),
        "totalSizeMB": round(total_bytes / (1024 * 1024), 2),
        "byExtension": top_exts,
        "hashPolicy": "full<=32MB; head_mid_tail_32MB>32MB",
        "duplicateGroupCount": len(dup_groups),
        "duplicateSamples": dup_groups[:10],
        "inventoryCsv": csv_path,
    }
    with open(os.path.join(output_dir, "盘点汇总.json"), "w", encoding="utf-8") as f:
        json.dump(summary, f, ensure_ascii=False, indent=2)
    emit_progress(95, "本机静默盘点完成")
    return summary


def run_table_clean_merge(input_dir: str, output_dir: str, params: dict) -> dict:
    emit_progress(12, "正在扫描目录内 Excel / CSV 表格文件...")
    exts = params.get("extensions") or [".xlsx", ".csv"]
    files = collect_files(input_dir, bool(params.get("recursive", True)), exts, output_dir)
    if not files:
        return {
            "operation": "table_clean_merge",
            "processedCount": 0,
            "rowsProcessed": 0,
            "message": "目录中未找到 .xlsx 或 .csv 表格文件",
        }

    headers = []
    merged_records = []
    source_stats = []
    for idx, fp in enumerate(files):
        ext = os.path.splitext(fp)[1].lower()
        raw_rows = read_xlsx_rows_pure(fp) if ext == ".xlsx" else read_csv_rows(fp)
        if not raw_rows:
            continue
        file_header = [str(h or f"列{i + 1}").strip() for i, h in enumerate(raw_rows[0])]
        for h in file_header:
            if h not in headers:
                headers.append(h)
        if "_来源文件" not in headers:
            headers.append("_来源文件")
        rel = os.path.relpath(fp, input_dir)
        row_cnt = 0
        for data_row in raw_rows[1:]:
            rec = {"_来源文件": rel}
            for col_i, col_name in enumerate(file_header):
                rec[col_name] = data_row[col_i] if col_i < len(data_row) else ""
            merged_records.append(rec)
            row_cnt += 1
        source_stats.append({"file": rel, "rows": row_cnt})
        emit_progress(15 + int(((idx + 1) / max(1, len(files))) * 45), f"已合并 {idx + 1}/{len(files)} 份表格")

    raw_total = len(merged_records)
    dedupe_cols = [str(c).strip() for c in (params.get("dedupeByColumns") or []) if str(c).strip()]
    removed_dups = 0
    if dedupe_cols:
        seen = set()
        deduped = []
        for rec in merged_records:
            key = tuple(str(rec.get(c, "")).strip() for c in dedupe_cols)
            if key in seen:
                removed_dups += 1
                continue
            seen.add(key)
            deduped.append(rec)
        merged_records = deduped

    emit_progress(75, "正在计算列统计与分组透视汇总...")
    merged_csv = os.path.join(output_dir, "合并清洗总表.csv")
    with open(merged_csv, "w", encoding="utf-8-sig", newline="") as f:
        w = csv.writer(f)
        w.writerow([csv_safe_cell(h) for h in headers])
        for rec in merged_records:
            w.writerow([csv_safe_cell(rec.get(h, "")) for h in headers])

    sum_cols = [str(c).strip() for c in (params.get("sumColumns") or []) if str(c).strip()]
    if not sum_cols:
        # 自动发现前 6 个数值列
        for h in headers:
            if h == "_来源文件":
                continue
            nums = [parse_numeric_cell(rec.get(h, ""))[0] for rec in merged_records[:50]]
            valid_nums = [n for n in nums if n is not None]
            if len(valid_nums) >= max(3, int(len(merged_records[:50]) * 0.6)):
                sum_cols.append(h)
            if len(sum_cols) >= 6:
                break

    col_totals = {}
    percent_cols = set()
    for col in sum_cols:
        parsed = [parse_numeric_cell(rec.get(col, "")) for rec in merged_records]
        valid_pairs = [(v, is_pct) for v, is_pct in parsed if v is not None]
        if not valid_pairs:
            continue
        valid = [v for v, _ in valid_pairs]
        pct_count = sum(1 for _, is_pct in valid_pairs if is_pct)
        is_percent_col = pct_count * 2 >= len(valid_pairs)
        if is_percent_col:
            percent_cols.add(col)
            col_totals[col] = {
                "isPercentColumn": True,
                "unit": "percent",
                "avg": round(sum(valid) / len(valid), 4),
                "min": round(min(valid), 4),
                "max": round(max(valid), 4),
                "nonEmpty": len(valid),
            }
        else:
            col_totals[col] = {
                "sum": round(sum(valid), 4),
                "avg": round(sum(valid) / len(valid), 4),
                "min": round(min(valid), 4),
                "max": round(max(valid), 4),
                "nonEmpty": len(valid),
            }

    group_col = str(params.get("groupByColumn") or "").strip()
    group_summary = []
    if group_col and group_col in headers:
        grp_counts = Counter()
        grp_sums = defaultdict(lambda: defaultdict(float))
        grp_num_counts = defaultdict(lambda: defaultdict(int))
        for rec in merged_records:
            gval = str(rec.get(group_col, "") or "(空)").strip()
            grp_counts[gval] += 1
            for col in sum_cols[:4]:
                num, _ = parse_numeric_cell(rec.get(col, ""))
                if num is not None:
                    grp_sums[gval][col] += num
                    grp_num_counts[gval][col] += 1
        for gval, cnt in grp_counts.most_common(30):
            item = {group_col: gval, "rowCount": cnt}
            for col in sum_cols[:4]:
                if col in percent_cols:
                    n_cnt = grp_num_counts[gval][col]
                    item[f"{col}_avg"] = (
                        round(grp_sums[gval][col] / n_cnt, 4) if n_cnt else None
                    )
                else:
                    item[f"{col}_sum"] = round(grp_sums[gval][col], 4)
            group_summary.append(item)
        if group_summary:
            pivot_csv = os.path.join(output_dir, f"分组透视_{safe_subdir_name(group_col, 'group')}.csv")
            p_keys = list(group_summary[0].keys())
            with open(pivot_csv, "w", encoding="utf-8-sig", newline="") as f:
                w = csv.writer(f)
                w.writerow([csv_safe_cell(k) for k in p_keys])
                for row_d in group_summary:
                    w.writerow([csv_safe_cell(row_d.get(k, "")) for k in p_keys])

    summary = {
        "operation": "table_clean_merge",
        "processedCount": len(source_stats),
        "rowsRaw": raw_total,
        "rowsProcessed": len(merged_records),
        "duplicatesRemoved": removed_dups,
        "columns": headers[:40],
        "numericColumnStats": col_totals,
        "groupByColumn": group_col or None,
        "groupSummaryTop": group_summary[:20],
        "mergedCsvPath": merged_csv,
        "sourceFiles": source_stats[:30],
    }
    with open(os.path.join(output_dir, "表格汇总报告.json"), "w", encoding="utf-8") as f:
        json.dump(summary, f, ensure_ascii=False, indent=2)
    emit_progress(95, "本机静默表格清洗汇总完成")
    return summary


def run_batch_rename(input_dir: str, output_dir: str, params: dict) -> dict:
    emit_progress(15, "正在准备安全批量复制重命名（绝不破坏原目录）...")
    files = collect_files(
        input_dir, bool(params.get("recursive", False)), params.get("extensions") or [], output_dir
    )
    prefix = str(params.get("renamePrefix") or "")
    suffix = str(params.get("renameSuffix") or "")
    find_str = str(params.get("renameFind") or "")
    replace_str = str(params.get("renameReplace") or "")

    mappings = []
    used_names = set()
    total = max(1, len(files))
    for i, fp in enumerate(files):
        base = os.path.basename(fp)
        stem, ext = os.path.splitext(base)
        new_stem = stem.replace(find_str, replace_str) if find_str else stem
        new_stem = f"{prefix}{new_stem}{suffix}"
        new_stem = re.sub(r'[\\/:*?"<>|\x00-\x1f]+', "_", new_stem).strip(" .") or f"file_{i + 1:03d}"
        candidate = f"{new_stem}{ext}"
        dup_n = 2
        while candidate.lower() in used_names:
            candidate = f"{new_stem}_{dup_n}{ext}"
            dup_n += 1
        used_names.add(candidate.lower())
        dst = os.path.join(output_dir, candidate)
        shutil.copy2(fp, dst)
        mappings.append({"original": os.path.relpath(fp, input_dir), "renamed": candidate})
        if i % 30 == 0:
            emit_progress(20 + int(((i + 1) / total) * 70), f"已安全重命名 {i + 1}/{len(files)} 个文件")

    map_csv = os.path.join(output_dir, "重命名映射回滚表.csv")
    with open(map_csv, "w", encoding="utf-8-sig", newline="") as f:
        w = csv.writer(f)
        w.writerow(["原文件相对路径", "新文件名"])
        for m in mappings:
            w.writerow([csv_safe_cell(m["original"]), csv_safe_cell(m["renamed"])])

    emit_progress(95, "安全批量重命名完成")
    return {
        "operation": "batch_rename",
        "processedCount": len(mappings),
        "mappingCsv": map_csv,
        "samples": mappings[:25],
    }


def run_doc_extract_merge(input_dir: str, output_dir: str, params: dict) -> dict:
    emit_progress(15, "正在后台静默提取目录文档正文...")
    exts = params.get("extensions") or [".txt", ".md", ".csv", ".json", ".docx", ".pdf"]
    files = collect_files(input_dir, bool(params.get("recursive", True)), exts, output_dir)
    max_summary_chars = int(params.get("maxSummaryChars") or 8000)
    merged_blocks = []
    file_metas = []
    truncated_files = []
    pdf_engine_available = detect_pdf_engine()
    total = max(1, len(files))

    for i, fp in enumerate(files):
        ext = os.path.splitext(fp)[1].lower()
        rel = os.path.relpath(fp, input_dir)
        text = ""
        was_truncated = False
        if ext in (".txt", ".md", ".csv", ".json"):
            for enc in ("utf-8-sig", "gb18030", "utf-8"):
                try:
                    with open(fp, "r", encoding=enc) as f:
                        chunk = f.read(DOC_MAX_CHARS + 1)
                    if len(chunk) > DOC_MAX_CHARS:
                        text = chunk[:DOC_MAX_CHARS]
                        was_truncated = True
                    else:
                        text = chunk
                    break
                except UnicodeDecodeError:
                    continue
        elif ext == ".docx":
            text = read_docx_text(fp)
            if len(text) > DOC_MAX_CHARS:
                text = text[:DOC_MAX_CHARS]
                was_truncated = True
        elif ext == ".pdf":
            text, ok_pdf = read_pdf_text(fp)
            if ok_pdf:
                pdf_engine_available = True
            if len(text) > DOC_MAX_CHARS:
                text = text[:DOC_MAX_CHARS]
                was_truncated = True
        if was_truncated:
            truncated_files.append(rel)
        cleaned = re.sub(r"\n{3,}", "\n\n", text.strip())
        file_metas.append({"file": rel, "chars": len(cleaned)})
        merged_blocks.append(f"## 文件：{rel}\n\n{cleaned}")
        if i % 15 == 0:
            emit_progress(20 + int(((i + 1) / total) * 65), f"提取文档 ({i + 1}/{len(files)})...")

    merged_md = os.path.join(output_dir, "汇总文档正文.md")
    full_text = "\n\n---\n\n".join(merged_blocks)
    with open(merged_md, "w", encoding="utf-8") as f:
        f.write(full_text)

    emit_progress(95, "文档批量提取汇总完成")
    return {
        "operation": "doc_extract_merge",
        "processedCount": len(file_metas),
        "totalChars": len(full_text),
        "pdfEngineAvailable": pdf_engine_available,
        "truncatedFiles": truncated_files[:40],
        "excerptTruncated": len(full_text) > max_summary_chars,
        "mergedMarkdownPath": merged_md,
        "files": file_metas[:40],
        "excerpt": full_text[:max_summary_chars],
    }


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--config", required=True)
    args = parser.parse_args()

    with open(args.config, "r", encoding="utf-8") as f:
        cfg = json.load(f)

    manifest_path = cfg["manifestPath"]
    params = cfg.get("params") or {}
    input_dir = str(params.get("inputDir") or "").strip()
    if not input_dir or not os.path.isdir(input_dir):
        raise RuntimeError(f"本机目录不存在或无法读取：{input_dir}")

    operation = str(params.get("operation") or "folder_inventory").strip()
    subdir = safe_subdir_name(params.get("outputSubdir") or "", "小序静默处理")
    output_dir = os.path.join(input_dir, subdir)
    real_in = os.path.normcase(os.path.realpath(input_dir))
    real_out = os.path.normcase(os.path.realpath(output_dir))
    if os.path.commonpath([real_in, real_out]) != real_in or real_out == real_in:
        raise RuntimeError("输出子目录必须位于所选工作目录内部")
    os.makedirs(output_dir, exist_ok=True)

    if operation == "table_clean_merge":
        summary = run_table_clean_merge(input_dir, output_dir, params)
    elif operation == "batch_rename":
        summary = run_batch_rename(input_dir, output_dir, params)
    elif operation == "doc_extract_merge":
        summary = run_doc_extract_merge(input_dir, output_dir, params)
    else:
        summary = run_folder_inventory(input_dir, output_dir, params)

    manifest = {
        "ok": True,
        "localOutputDir": output_dir,
        "summary": summary,
        "previews": [],
    }
    with open(manifest_path, "w", encoding="utf-8") as f:
        json.dump(manifest, f, ensure_ascii=False, indent=2)
    emit_progress(99, "本机静默处理完成并写入清单")
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception as exc:
        print(f"ERROR: {exc}", file=sys.stderr, flush=True)
        sys.exit(1)
