"""正式题库：把终审通过的题卡保存成不可变快照（与 M3 题库页面的数据格式一致）。"""

from __future__ import annotations

import hashlib
import json
import logging
import math
import re
import shutil
import unicodedata
import uuid
from copy import deepcopy
from difflib import SequenceMatcher
from pathlib import Path

from django.conf import settings
from django.db import transaction
from django.db.models import Count
from django.utils import timezone

from . import demo, features, imaging, prose, qtypes, question_annotations, question_links, source_images
from .figure_policy import CONFIRMED_NO_FIGURE, DECISION_FLAGS, blocking_message, blocks_approval, reusing_reviews
from .models import (
    LibrarySolution,
    MetadataUndoBatch,
    Paper,
    PublishedQuestion,
    Question,
    QuestionGroup,
    WhiteboardBoard,
)
from .textnorm import strip_example_label, strip_type_label

logger = logging.getLogger(__name__)

CHOICE_TYPES = set(qtypes.CHOICE_TYPES)
OPTION_KEYS = ("A", "B", "C", "D", "E", "F", "G", "H")
# 每道选择题固定保留 A–D 以保持既有四选题哈希完全兼容；E–H 按需仅在非空时写入。
BASE_OPTION_KEYS = ("A", "B", "C", "D")
EXTRA_OPTION_KEYS = ("E", "F", "G", "H")
TEXT_DIRECT_FLAG = "由 AI 助手切题并直接录入文字，请对照原卷核对。"
NO_REGION_FLAG = "本题无原卷位置（外部来源），请核对题面。"


def question_image_paths(publication: PublishedQuestion) -> list[str]:
    """Return the local original crop and saved question figures in reading order."""
    directory = settings.DATA_ROOT / "library" / str(publication.pk)
    content = publication.content if isinstance(publication.content, dict) else {}
    paths = [directory / "crop.png"]
    for field in ("question_images", "figures"):
        for entry in content.get(field) or []:
            if isinstance(entry, dict) and entry.get("file"):
                paths.append(directory / str(entry["file"]))
    return list(dict.fromkeys(str(path) for path in paths if path.is_file()))


def option_content(options: dict | None, *, plain: bool = False) -> dict:
    options = options or {}
    text = prose.plain_markup if plain else (lambda value: value)
    content = {key: text(options.get(key, "")) for key in BASE_OPTION_KEYS}
    for key in EXTRA_OPTION_KEYS:
        if str(options.get(key) or "").strip():
            content[key] = text(options[key])
    return content


REVIEWABLE_STATES = {Question.State.GREEN, Question.State.YELLOW}


# A figure may continue on the next page (a table cut by a page break): the
# extra pieces are kept in ``parts`` and joined below the first one.
MAX_FIGURE_PARTS = 4
MAX_FIGURE_CAPTION_LENGTH = 80
MAX_FIGURE_NUMBER_LENGTH = 24
MAX_FIGURE_ANCHOR_LENGTH = 120
FIGURE_WIDTH_MIN_MM = 5.0
FIGURE_WIDTH_MAX_MM = 178.0
FIGURE_ROW_GROUP_RE = re.compile(r"^[A-Za-z0-9_-]{1,24}$")
FIGURE_LAYOUTS = {"auto", "block", "left", "right"}
FIGURE_ALIGNS = {"left", "center", "right"}
_EXPLICIT_MATH_RE = re.compile(r"\$\$[\s\S]+?\$\$|\$[^$\n]+?\$|\\\([\s\S]+?\\\)|\\\[[\s\S]+?\\\]")
_HTML_TABLE_RE = re.compile(r"<table\b[^>]*>[\s\S]*?</table\s*>", re.IGNORECASE)
_ANCHOR_TRIM_PUNCT_RE = re.compile(r"[。．.：:；;，,！？!?\s]+$")
_ANCHOR_FOLLOW_PUNCT_RE = re.compile(r"^[。．.：:；;！？!?）)】」』\"']")
_ANCHOR_WS_RE = re.compile(r"[ \t\u3000]")


def clean_figure_caption(value) -> str:
    """Normalize and validate optional per-figure caption text."""
    if not isinstance(value, str) or any(
        (ord(c) < 32 and c not in "\r\n\t") or 0xD800 <= ord(c) <= 0xDFFF for c in value
    ):
        raise ValueError(f"图下小字应为不超过 {MAX_FIGURE_CAPTION_LENGTH} 字的文字")
    cleaned = re.sub(r"[\r\n\t]+", " ", value).strip()
    if len(cleaned.encode("utf-16-le")) // 2 > MAX_FIGURE_CAPTION_LENGTH:
        raise ValueError(f"图下小字应为不超过 {MAX_FIGURE_CAPTION_LENGTH} 字的文字")
    return cleaned


def _optional_figure_caption(figure: dict) -> str:
    """Best-effort extraction of valid non-empty figure caption; returns '' otherwise."""
    raw = figure.get("caption") if isinstance(figure, dict) else None
    if not isinstance(raw, str):
        return ""
    try:
        return clean_figure_caption(raw)
    except ValueError:
        return ""


def clean_figure_number(value) -> str:
    """Normalize and validate optional figure number label (e.g. '图3', display metadata)."""
    if value is None:
        return ""
    if not isinstance(value, str) or any(
        (ord(c) < 32 and c not in "\r\n\t") or 0xD800 <= ord(c) <= 0xDFFF for c in value
    ):
        raise ValueError(f"图题编号应为不超过 {MAX_FIGURE_NUMBER_LENGTH} 字的文字")
    cleaned = re.sub(r"[\r\n\t]+", " ", value).strip()
    if len(cleaned.encode("utf-16-le")) // 2 > MAX_FIGURE_NUMBER_LENGTH:
        raise ValueError(f"图题编号应为不超过 {MAX_FIGURE_NUMBER_LENGTH} 字的文字")
    return cleaned


def _optional_figure_number(figure: dict) -> str:
    raw = figure.get("number") if isinstance(figure, dict) else None
    if not isinstance(raw, str):
        return ""
    try:
        return clean_figure_number(raw)
    except ValueError:
        return ""


def clean_figure_anchor(value) -> str:
    """Normalize and validate optional figure anchor text (display metadata)."""
    if not isinstance(value, str) or any(
        (ord(c) < 32 and c not in "\r\n\t") or 0xD800 <= ord(c) <= 0xDFFF for c in value
    ):
        raise ValueError(f"配图锚点应为不超过 {MAX_FIGURE_ANCHOR_LENGTH} 字的文字")
    cleaned = re.sub(r"[\r\n\t]+", " ", value).strip()
    if len(cleaned.encode("utf-16-le")) // 2 > MAX_FIGURE_ANCHOR_LENGTH:
        raise ValueError(f"配图锚点应为不超过 {MAX_FIGURE_ANCHOR_LENGTH} 字的文字")
    return cleaned


def _optional_figure_anchor(figure: dict) -> str:
    raw = figure.get("anchor") if isinstance(figure, dict) else None
    if not isinstance(raw, str):
        return ""
    try:
        return clean_figure_anchor(raw)
    except ValueError:
        return ""


def clean_figure_row_group(value) -> str:
    """Normalize and validate optional horizontal row-group tag (display metadata)."""
    if not isinstance(value, str):
        raise ValueError("配图同行分组标识格式不正确")
    cleaned = value.strip()
    if not cleaned:
        return ""
    if not FIGURE_ROW_GROUP_RE.fullmatch(cleaned):
        raise ValueError("配图同行分组标识应为 1–24 位字母、数字、下划线或连字符")
    return cleaned


def _optional_figure_row_group(figure: dict) -> str:
    raw = figure.get("row_group") if isinstance(figure, dict) else None
    if not isinstance(raw, str):
        return ""
    try:
        return clean_figure_row_group(raw)
    except ValueError:
        return ""


def clean_figure_width_mm(value) -> float | None:
    """Normalize and validate optional per-figure paper width in mm (display metadata)."""
    if value is None or value == "":
        return None
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise ValueError(f"配图宽度应为 {int(FIGURE_WIDTH_MIN_MM)}–{int(FIGURE_WIDTH_MAX_MM)} 毫米之间的数字")
    width = float(value)
    if not math.isfinite(width) or not FIGURE_WIDTH_MIN_MM <= width <= FIGURE_WIDTH_MAX_MM:
        raise ValueError(f"配图宽度应为 {int(FIGURE_WIDTH_MIN_MM)}–{int(FIGURE_WIDTH_MAX_MM)} 毫米之间的数字")
    return round(width, 1)


def _optional_figure_width_mm(figure: dict) -> float | None:
    raw = figure.get("width_mm") if isinstance(figure, dict) else None
    if raw is None or raw == "":
        return None
    try:
        return clean_figure_width_mm(raw)
    except ValueError:
        return None


def clean_figure_align(value) -> str:
    """Normalize and validate optional horizontal alignment for block stem figures."""
    if value is None or value == "":
        return ""
    if not isinstance(value, str):
        raise ValueError("配图对齐应为靠左、居中或靠右")
    cleaned = value.strip()
    if not cleaned:
        return ""
    if cleaned not in FIGURE_ALIGNS:
        raise ValueError("配图对齐应为靠左、居中或靠右")
    return cleaned


def _optional_figure_align(figure: dict) -> str:
    raw = figure.get("align") if isinstance(figure, dict) else None
    if not isinstance(raw, str):
        return ""
    try:
        return clean_figure_align(raw)
    except ValueError:
        return ""


def _protected_stem_spans(source: str) -> list[tuple[int, int]]:
    spans: list[tuple[int, int]] = [(m.start(), m.end()) for m in _EXPLICIT_MATH_RE.finditer(source)]
    for m in _HTML_TABLE_RE.finditer(source):
        spans.append((m.start(), m.end()))
    if "|" in source:
        lines = source.split("\n")
        offset = 0
        starts = []
        for line in lines:
            starts.append(offset)
            offset += len(line) + 1
        index = 0
        while index < len(lines):
            stripped = lines[index].strip()
            if stripped.startswith("|") and stripped.count("|") >= 2:
                last = index
                while last + 1 < len(lines):
                    nxt = lines[last + 1].strip()
                    if nxt.startswith("|") and nxt.count("|") >= 2:
                        last += 1
                    else:
                        break
                if last > index:
                    spans.append((starts[index], starts[last] + len(lines[last])))
                    index = last + 1
                    continue
            index += 1
    return spans


def _inside_any_span(pos: int, spans: list[tuple[int, int]]) -> bool:
    return any(start < pos < finish for start, finish in spans)


def _match_stem_anchor_end(source: str, anchor: str, spans: list[tuple[int, int]]) -> int | None:
    """Find a unique, safe character offset right after ``anchor`` in ``source``."""
    needle = anchor.strip()
    if not needle or not source:
        return None
    end: int | None = None
    first = source.find(needle)
    if first >= 0:
        if source.find(needle, first + 1) >= 0:
            return None
        end = first + len(needle)
    else:
        norm_needle = _ANCHOR_WS_RE.sub("", _ANCHOR_TRIM_PUNCT_RE.sub("", needle))
        if len(norm_needle) < 4:
            return None
        norm_chars: list[str] = []
        raw_indices: list[int] = []
        for idx, ch in enumerate(source):
            if ch in {" ", "\t", "\u3000"}:
                continue
            norm_chars.append(ch)
            raw_indices.append(idx)
        norm_source = "".join(norm_chars)
        hit = norm_source.find(norm_needle)
        if hit < 0 or norm_source.find(norm_needle, hit + 1) >= 0:
            return None
        end = raw_indices[hit + len(norm_needle) - 1] + 1
        while end < len(source) and _ANCHOR_FOLLOW_PUNCT_RE.match(source[end:]):
            if _inside_any_span(end, spans):
                break
            end += 1
    if end is None or end <= 0 or end > len(source):
        return None
    if _inside_any_span(end, spans):
        return None
    return end


def stem_anchor_candidates(stem: str, *, limit: int = 5) -> list[str]:
    """Extract up to ``limit`` unique, valid candidate anchor snippets from ``stem``."""
    source = str(stem or "")
    if not source.strip() or limit <= 0:
        return []
    spans = _protected_stem_spans(source)
    raw_segments: list[str] = []
    for line in source.splitlines():
        stripped = line.strip()
        if not stripped:
            continue
        # Split on sentence-ending punctuation while keeping the punctuation attached.
        parts = re.split(r"(?<=[。．.；;！？!?])\s*", stripped)
        for part in parts:
            piece = part.strip()
            if piece:
                raw_segments.append(piece)
        if stripped not in raw_segments:
            raw_segments.append(stripped)
    candidates: list[str] = []
    seen: set[str] = set()
    for seg in raw_segments:
        if len(candidates) >= limit:
            break
        piece = seg
        if len(piece) > MAX_FIGURE_ANCHOR_LENGTH:
            piece = piece[:MAX_FIGURE_ANCHOR_LENGTH].strip()
        if len(piece) < 2 or piece in seen:
            continue
        if _match_stem_anchor_end(source, piece, spans) is not None:
            seen.add(piece)
            candidates.append(piece)
    return candidates


def resolve_stem_figure_anchors(stem: str, stem_figures: list[dict]) -> list[dict]:
    """Split ``stem`` into ordered ``{start, end, figures}`` chunks for interleaved stem figures.

    Figures whose ``anchor`` matches uniquely before remaining non-whitespace stem text
    are attached at that interior cut point (multiple figures sharing a cut point stay
    together in original order). Unanchored or unmatched figures remain at the final chunk.
    """
    source = str(stem or "")
    figures = list(stem_figures or [])
    if not source or not figures:
        return [{"start": 0, "end": len(source), "figures": figures}]
    spans = _protected_stem_spans(source)
    by_cut: dict[int, list[dict]] = {}
    next_starts: dict[int, int] = {}
    trailing: list[dict] = []
    for figure in figures:
        anchor = _optional_figure_anchor(figure)
        host = figure.get("anchor_host") if isinstance(figure, dict) else None
        if not anchor or host == "analysis":
            trailing.append(figure)
            continue
        cut = _match_stem_anchor_end(source, anchor, spans)
        if cut is None:
            trailing.append(figure)
            continue
        cursor = cut
        while cursor < len(source) and source[cursor] in {" ", "\t"}:
            cursor += 1
        while cursor < len(source) and source[cursor] in {"\r", "\n"}:
            cursor += 1
            while cursor < len(source) and source[cursor] in {" ", "\t"}:
                cursor += 1
        if not source[cursor:].strip():
            trailing.append(figure)
            continue
        by_cut.setdefault(cut, []).append(figure)
        next_starts[cut] = cursor
    if not by_cut:
        return [{"start": 0, "end": len(source), "figures": figures}]
    chunks: list[dict] = []
    cursor = 0
    for cut in sorted(by_cut):
        if cut < cursor:
            trailing.extend(by_cut[cut])
            continue
        chunks.append({"start": cursor, "end": cut, "figures": by_cut[cut]})
        cursor = next_starts[cut]
    chunks.append({"start": cursor, "end": len(source), "figures": trailing})
    return chunks


def rebind_figure_anchors_after_stem_edit(old_stem: str, new_stem: str, figures: list[dict]) -> list[dict]:
    """Keep mid-stem figure anchors attached when the teacher edits the anchored paragraph."""
    old_src = str(old_stem or "")
    new_src = str(new_stem or "")
    if not figures or old_src == new_src or not new_src.strip():
        return figures
    old_spans = _protected_stem_spans(old_src)
    new_spans = _protected_stem_spans(new_src)

    def _nonempty_lines(src: str) -> list[tuple[int, int, str]]:
        out = []
        pos = 0
        for raw_line in src.split("\n"):
            end = pos + len(raw_line)
            trimmed = raw_line.rstrip("\r")
            if trimmed.strip():
                out.append((pos, pos + len(trimmed), trimmed))
            pos = end + 1
        return out

    old_lines = _nonempty_lines(old_src)
    new_lines = _nonempty_lines(new_src)
    if not old_lines or len(new_lines) < 2:
        return figures
    updated = deepcopy(figures)
    changed = False
    for fig in updated:
        if not isinstance(fig, dict) or fig.get("slot") != "stem" or fig.get("anchor_host") == "analysis":
            continue
        anchor = _optional_figure_anchor(fig)
        if not anchor:
            continue
        if _match_stem_anchor_end(new_src, anchor, new_spans) is not None:
            continue
        old_cut = _match_stem_anchor_end(old_src, anchor, old_spans)
        if old_cut is None:
            continue
        line_idx = next((idx for idx, (a, b, _) in enumerate(old_lines) if a < old_cut <= b + 1), None)
        if line_idx is None or line_idx >= len(new_lines) - 1:
            continue
        old_line_text = old_lines[line_idx][2].strip()
        new_start, new_end, new_line_raw = new_lines[line_idx]
        new_line_text = new_line_raw.rstrip()
        if SequenceMatcher(None, old_line_text, new_line_text.strip()).ratio() < 0.45:
            continue
        actual_end = new_start + len(new_line_text)
        replacement = ""
        for width in (18, 28, 44, 80, len(new_line_text)):
            piece = new_line_text[max(0, len(new_line_text) - width) :].strip()
            if (
                2 <= len(piece) <= MAX_FIGURE_ANCHOR_LENGTH
                and _match_stem_anchor_end(new_src, piece, new_spans) == actual_end
            ):
                replacement = piece
                break
        if replacement:
            fig["anchor"] = replacement
            fig["anchor_host"] = "stem"
            changed = True
    return updated if changed else figures


def apply_figure_layout_overrides(figures: list[dict], override: dict | None) -> list[dict]:
    """Apply per-paper ``figure_overrides`` (``anchor``, ``same_row``, ``layout``, ``width``, ``items``) onto stem figures without mutating input."""
    items = list(figures or ())
    if not items or not isinstance(override, dict):
        return items
    has_anchor = "anchor" in override and isinstance(override.get("anchor"), str)
    has_same_row = "same_row" in override and isinstance(override.get("same_row"), bool)
    raw_layout = override.get("layout")
    has_layout = isinstance(raw_layout, str) and raw_layout in FIGURE_LAYOUTS
    raw_items = override.get("items") if isinstance(override.get("items"), dict) else None
    has_items = bool(raw_items)
    raw_widths = override.get("width") if isinstance(override.get("width"), dict) else None
    has_widths = bool(raw_widths)
    if not has_anchor and not has_same_row and not has_layout and not has_items and not has_widths:
        return items
    stem_count = sum(1 for fig in items if isinstance(fig, dict) and fig.get("slot") == "stem")
    anchor_val = clean_figure_anchor(override["anchor"]) if has_anchor else ""
    same_row_val = bool(override["same_row"]) if has_same_row else False
    # 「同行一行」要求多张图真的挨在一起：题干按段落锚点分块时，挂在不同段落后的图即使
    # row_group 相同也会被拆进不同块。老师没有显式指定插入位置时，统一跟随第一张题干图的
    # 位置（它没有锚点就都放题干末尾）。与 frontend/qb-render.js 的同名函数保持一致。
    unify_anchor = has_same_row and same_row_val and stem_count >= 2 and not has_anchor
    group_anchor = ""
    if unify_anchor:
        first_stem = next((fig for fig in items if isinstance(fig, dict) and fig.get("slot") == "stem"), None)
        if first_stem is not None and first_stem.get("anchor_host") != "analysis":
            group_anchor = _optional_figure_anchor(first_stem)
    out = []
    stem_entries: list[dict] = []
    stem_ord = 0
    for fig in items:
        if not isinstance(fig, dict) or fig.get("slot") != "stem":
            out.append(fig)
            continue
        cloned = dict(fig)
        if has_anchor:
            if anchor_val:
                cloned["anchor"] = anchor_val
                cloned["anchor_host"] = "stem"
            else:
                cloned.pop("anchor", None)
                cloned.pop("anchor_host", None)
        if has_layout:
            cloned["layout"] = raw_layout
            if raw_layout in {"left", "right"}:
                cloned.pop("row_group", None)
                cloned.pop("align", None)
        if has_same_row:
            if same_row_val and stem_count >= 2:
                cloned["row_group"] = "paper_r1"
                if cloned.get("layout") in {"left", "right"}:
                    cloned["layout"] = "block"
                if unify_anchor:
                    if group_anchor:
                        cloned["anchor"] = group_anchor
                        cloned["anchor_host"] = "stem"
                    else:
                        cloned.pop("anchor", None)
                        cloned.pop("anchor_host", None)
            else:
                cloned.pop("row_group", None)
        # 逐图覆写（按题干图稳定序号 0, 1, 2...）：让多图题拖动/缩放其中一张图时绝不误伤其它图。
        item_ov = None
        if raw_items is not None:
            item_ov = raw_items.get(stem_ord)
            if item_ov is None:
                item_ov = raw_items.get(str(stem_ord))
        if isinstance(item_ov, dict):
            if "anchor" in item_ov and isinstance(item_ov.get("anchor"), str):
                item_anchor = clean_figure_anchor(item_ov["anchor"])
                if item_anchor:
                    cloned["anchor"] = item_anchor
                    cloned["anchor_host"] = "stem"
                else:
                    cloned.pop("anchor", None)
                    cloned.pop("anchor_host", None)
            item_layout = item_ov.get("layout")
            if isinstance(item_layout, str) and item_layout in FIGURE_LAYOUTS:
                cloned["layout"] = item_layout
                if item_layout in {"left", "right"}:
                    cloned.pop("row_group", None)
                    cloned.pop("align", None)
            if "align" in item_ov and isinstance(item_ov.get("align"), str):
                item_align = item_ov["align"].strip()
                if item_align in FIGURE_ALIGNS and cloned.get("layout") not in {"left", "right"}:
                    cloned["align"] = item_align
                elif item_align == "":
                    cloned.pop("align", None)
            if "width_mm" in item_ov and item_ov.get("width_mm") is not None:
                mm = _optional_figure_width_mm({"width_mm": item_ov["width_mm"]})
                if mm is not None:
                    cloned["width_mm"] = mm
        out.append(cloned)
        stem_entries.append(cloned)
        stem_ord += 1
    # NOTE: 将整题 override.width 同步到 width_mm，确保 PDF/预览在进入 isEligibleFloat 与 row_group
    # 权重计算前就能感知老师缩窄/放宽后的真实宽度（例如原宽 130mm 缩到 55mm 后应允许左右环绕）。
    if has_widths and stem_entries:
        floats = [f for f in stem_entries if f.get("layout") in {"left", "right"} and not _optional_figure_row_group(f)]
        float_ids = {id(f) for f in floats}
        ordered = [*floats, *(f for f in stem_entries if id(f) not in float_ids)]
        for idx, fig_entry in enumerate(ordered):
            val = raw_widths.get(idx)
            if val is None:
                val = raw_widths.get(str(idx))
            if val is not None:
                mm = _optional_figure_width_mm({"width_mm": val})
                if mm is not None:
                    fig_entry["width_mm"] = mm
    return out


def figure_parts(figure: dict) -> list[dict]:
    parts = figure.get("parts") if isinstance(figure, dict) else None
    if not isinstance(parts, list):
        return []
    return [
        {"page_idx": part["page_idx"], "bbox": part["bbox"]}
        for part in parts
        if isinstance(part, dict)
        and isinstance(part.get("page_idx"), int)
        and isinstance(part.get("bbox"), list)
        and len(part["bbox"]) == 4
    ]


def figure_identity(figure: dict) -> str:
    """What the cropped image depends on.  A one-piece figure keeps its old key."""
    word_asset = figure.get("word_asset") if isinstance(figure, dict) else None
    if isinstance(word_asset, str) and word_asset:
        return json.dumps(["word", word_asset])
    parts = figure_parts(figure)
    if not parts:
        return json.dumps([figure["page_idx"], figure["bbox"]])
    return json.dumps([[figure["page_idx"], figure["bbox"]]] + [[p["page_idx"], p["bbox"]] for p in parts])


FIGURE_CROP_CACHE_VERSION = "v2"


def figure_is_manual(figure: dict) -> bool:
    """老师在「配图 / 重新裁配图」里人工框选或保存的配图，裁图必须严格所见即所得。"""
    return isinstance(figure, dict) and (figure.get("source") in {"manual", "human"} or figure.get("manual") is True)


def figure_cache_digest(figure: dict, length: int = 12) -> str:
    """缓存文件名与浏览器 URL ``?v=`` 用的裁图指纹（不改历史 ``figure_identity`` / ``content_hash``）。"""
    mode = "m" if figure_is_manual(figure) else "a"
    raw = f"{FIGURE_CROP_CACHE_VERSION}:{mode}:{figure_identity(figure)}"
    if mode == "a" and isinstance(figure, dict):
        cap_top = figure.get("caption_top_y")
        if isinstance(cap_top, (int, float)) and not isinstance(cap_top, bool) and 0 < cap_top <= 1000:
            raw += f":ct={round(float(cap_top), 1)}"
        text_bot = figure.get("text_bottom_y")
        if isinstance(text_bot, (int, float)) and not isinstance(text_bot, bool) and 0 <= text_bot < 1000:
            raw += f":tb={round(float(text_bot), 1)}"
    return hashlib.sha1(raw.encode()).hexdigest()[:length]


def figure_file(question: Question, index: int) -> Path:
    """按题卡保存的配图坐标从高清原页裁图（缓存，坐标或裁图模式变化时自动重裁）。

    - 人工框选/保存的配图（``source == "manual"``）：严格按 ``bbox`` 原样裁剪，
      避免悄悄外扩把邻近题干文字、黑边或水印拖进图里（所见即所得）。
    - 自动识读给出的配图：用 :func:`imaging.crop_figure`（带纸底自适应阈值与
      ``revert_unsettled=True``），仅在确实切到半行图注且能在余量内让出干净边时
      外扩，既保住教材「（第 N 题）」图注，又不拖入灰底拍照纸或连续坐标轴外的杂物。
    """
    from .pipeline import PageStore, paper_dir

    figure = question.figures[index]
    word_asset = figure.get("word_asset") if isinstance(figure, dict) else None
    if isinstance(word_asset, str) and re.fullmatch(r"[A-Za-z0-9_.-]{1,80}", word_asset):
        embedded = paper_dir(question.paper) / "word-figures" / word_asset
        if embedded.is_file():
            return embedded
    digest = figure_cache_digest(figure, 12)
    target = paper_dir(question.paper) / "figures" / f"q{question.id}_{digest}.png"
    if not target.is_file():
        store = PageStore(question.paper)
        target.parent.mkdir(parents=True, exist_ok=True)
        parts = figure_parts(figure)
        if parts:
            pieces = []
            for piece in [{"page_idx": figure["page_idx"], "bbox": figure["bbox"]}, *parts]:
                page = store.load(piece["page_idx"])
                pieces.append((page, imaging.to_pixels(piece["bbox"], page.size)))
            # 多片是同一张图被页断切开，每片的余量必须一样大，否则拼回去列对不齐。
            image = imaging.stack_figure_pieces(pieces)
            image.save(target, format="PNG", optimize=True)
        else:
            page = store.load(figure["page_idx"])
            pixel_box = imaging.to_pixels(figure["bbox"], page.size)
            guard_pad = max(4, int(round(page.height * 0.002)))
            min_top_y = None
            raw_text_bot = figure.get("text_bottom_y") if isinstance(figure, dict) else None
            if (
                isinstance(raw_text_bot, (int, float))
                and not isinstance(raw_text_bot, bool)
                and 0 <= raw_text_bot < 1000
            ):
                tb_px = int(round(float(raw_text_bot) * page.height / 1000.0)) + guard_pad
                if tb_px <= pixel_box[1]:
                    min_top_y = tb_px
                elif tb_px <= pixel_box[1] + 16:
                    min_top_y = pixel_box[1]
            max_bottom_y = None
            raw_cap_top = figure.get("caption_top_y") if isinstance(figure, dict) else None
            if isinstance(raw_cap_top, (int, float)) and not isinstance(raw_cap_top, bool) and 0 < raw_cap_top <= 1000:
                cap_px = int(round(float(raw_cap_top) * page.height / 1000.0)) - guard_pad
                if cap_px >= pixel_box[3]:
                    max_bottom_y = cap_px
                elif cap_px >= pixel_box[3] - 16:
                    max_bottom_y = pixel_box[3]
            cropped = (
                page.crop(pixel_box)
                if figure_is_manual(figure)
                else imaging.crop_figure(
                    page, pixel_box, revert_unsettled=True, min_top_y=min_top_y, max_bottom_y=max_bottom_y
                )
            )
            cropped.save(target, format="PNG", optimize=True)
    return target


def _content_figure(figure: dict) -> dict:
    item = {
        "slot": figure["slot"],
        "page_idx": figure.get("page_idx", 0),
        "bbox": figure.get("bbox", [0, 0, 0, 0]),
        "source": figure.get("source", "unknown"),
    }
    word_asset = figure.get("word_asset")
    if isinstance(word_asset, str) and word_asset:
        item["word_asset"] = word_asset
    # 旧版公式降级图：对应题干【公式N】占位序号 + Word 给的显示尺寸（pt）。
    # 只影响显示（行内公式还原），不参与 content_hash。
    formula_seq = figure.get("formula_seq")
    if isinstance(formula_seq, int) and not isinstance(formula_seq, bool) and formula_seq > 0:
        item["formula_seq"] = formula_seq
    for pt_key in ("display_w_pt", "display_h_pt"):
        pt_value = figure.get(pt_key)
        if isinstance(pt_value, (int, float)) and not isinstance(pt_value, bool) and pt_value > 0:
            item[pt_key] = round(float(pt_value), 2)
    parts = figure_parts(figure)
    if parts:
        item["parts"] = parts
    # 配图随文：anchor 是正文里引用这张图的那句话，anchor_host 说明这段话
    # 在题干（stem）还是在解析（analysis）里。渲染时按它把图贴回那段话旁边，
    # 图就不再全堆在题干末尾。这两个字段不参与版本身份比对，也不进指纹。
    anchor = figure.get("anchor")
    if isinstance(anchor, str) and anchor.strip():
        item["anchor"] = anchor
        item["anchor_host"] = "analysis" if figure.get("anchor_host") == "analysis" else "stem"
    elif item["slot"] == "stem" and figure.get("anchor_host") == "analysis":
        item["anchor_host"] = "analysis"
    # 题目配图的排法也是显示元数据：right/left 让题干文字绕图，block 保持整行。
    # 它不参与 content_hash，也不改变裁图身份。
    layout = figure.get("layout")
    if layout in FIGURE_LAYOUTS:
        item["layout"] = layout
    # 原卷同行排布分组也是显示元数据：同组题干图横向同行、共享统一缩放系数，不进 content_hash。
    row_group = _optional_figure_row_group(figure)
    if row_group:
        item["row_group"] = row_group
    # 题图自定义纸面宽度（毫米）与整行对齐方式同样属于显示元数据，不进 content_hash。
    width_mm = _optional_figure_width_mm(figure)
    if width_mm is not None:
        item["width_mm"] = width_mm
    if item["slot"] == "stem" and layout not in {"left", "right"}:
        align = _optional_figure_align(figure)
        if align:
            item["align"] = align
    caption = _optional_figure_caption(figure)
    if caption:
        item["caption"] = caption
    number = _optional_figure_number(figure)
    if number:
        item["number"] = number
    if figure.get("span_columns") is True:
        item["span_columns"] = True
    return item


def final_content(question: Question) -> dict:
    is_choice = question.question_type in CHOICE_TYPES or bool(question.options)
    source_origin = (
        "manual"
        if question.start_source == "manual" or question.regions != question.regions_auto
        else question.start_source
    )
    # 入库版是要印给人看的，所以这里再清一次识读标记。早于清理规则的旧题，
    # 题卡里留着“**做一做**”“<!-- Image(268, 493, 650, 637) -->”这样的原文，
    # 审核时看得见原样，印出去的卷子上不该有它们。题卡本身一个字不改。
    content = {
        "number": question.number,
        "section": prose.plain_markup(question.section or ""),
        "question_type": question.question_type,
        "stem": prose.plain_markup(question.stem or ""),
        "options": option_content(question.options, plain=True) if is_choice else {},
        "answer": prose.plain_markup(question.answer or ""),
        "analysis": prose.plain_markup(question.analysis or ""),
        "origin": prose.plain_markup(question.origin or ""),
        "figures": [_content_figure(f) for f in question.figures],
        "sources": [
            {"page_idx": r["page_idx"], "bbox": r["bbox"], "type": "text", "source": source_origin}
            for r in question.regions
        ],
        "document_id": str(question.paper_id),
        "source_filename": question.paper.display_name,
        "source_group": (
            {"id": question.group_id, "title": question.group.display_title(), "sequence": question.group.sequence}
            if question.group_id
            else None
        ),
        # 审核记录随不可变快照保存。一般提示不参与版本身份；人工“确实无图”的决定例外，
        # 因为它是允许一条原本会被阻止的题目入库的关键依据。
        "review": {
            "state": question.state,
            "flags": list(question.flags or []),
            "approved_at": question.approved_at.isoformat() if question.approved_at else None,
            "approved_content_hash": question.approved_content_hash,
            "text_source": question.text_source,
            "edited": question.edited,
            "figure_review": deepcopy(source_images.review(question)),
        },
    }
    if source_images.is_image(question):
        content["body_mode"] = "source_image"
        content["question_images"] = source_images.assets(question)
        # The complete body crop already includes all original illustrations.
        content["figures"] = []
    return content


def content_hash(content: dict) -> str:
    """题目内容与追溯来源的稳定哈希；忽略图片 URL 等发布时生成的字段。"""
    material = {
        k: content.get(k)
        for k in (
            "number",
            "section",
            "question_type",
            "stem",
            "options",
            "answer",
            "analysis",
            "document_id",
            "source_filename",
        )
    }
    material["figures"] = [
        {k: f.get(k) for k in ("slot", "page_idx", "bbox", "source")}
        # Only a stitched figure carries parts, so every other hash is unchanged.
        | ({"parts": figure_parts(f)} if figure_parts(f) else {})
        # Empty caption omits the key so existing/empty cards keep identical hashes.
        | ({"caption": caption} if (caption := _optional_figure_caption(f)) else {})
        for f in content.get("figures", [])
    ]
    material["sources"] = [
        {k: source.get(k) for k in ("page_idx", "bbox", "type", "source")} for source in content.get("sources", [])
    ]
    if content.get("body_mode") == "source_image":
        material["body_mode"] = "source_image"
        material["question_images"] = [
            {
                key: item.get(key)
                for key in ("page_idx", "bbox", "order", "source", "render_sha256", "image_sha256", "width", "height")
            }
            for item in content.get("question_images", [])
        ]
    # 题源为空时不进校验：升级前通过、入库的题，校验值和以前一模一样。
    if str(content.get("origin") or "").strip():
        material["origin"] = content["origin"]
    figure_review = (content.get("review") or {}).get("figure_review") or {}
    if figure_review.get("status") == CONFIRMED_NO_FIGURE and figure_review.get("source") == "human":
        material["figure_review_decision"] = {
            "status": CONFIRMED_NO_FIGURE,
            "source": "human",
            "confirmed_at": figure_review.get("confirmed_at"),
        }
    canonical = json.dumps(material, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


def approval_hash(question: Question) -> str:
    """当前草稿需要由人确认的精确内容版本。"""
    return content_hash(final_content(question))


# 谁打的勾。人对照原卷确认是 human；AI 助手（tiyouju 命令行、MCP）打的勾是 ai。
APPROVAL_SOURCES = ("human", "ai")
DEFAULT_AGENT = "AI 助手"


def agent_name(value) -> str:
    """A short, printable name for the AI assistant that approved a card."""
    text = unicodedata.normalize("NFKC", str(value or ""))
    text = "".join(character if character.isprintable() else " " for character in text)
    return " ".join(text.split())[:40] or DEFAULT_AGENT


def approval_source(question: Question) -> str:
    """human / ai for an approved card ("" when not approved); old approvals are human."""
    if not question.approved:
        return ""
    return question.approval_source if question.approval_source in APPROVAL_SOURCES else "human"


def approve(question: Question, *, now, source: str = "human", agent: str = "") -> bool:
    """Approve the version on screen.  An AI tick never replaces a person's.

    Returns whether anything changed.  The caller has already checked that the
    card can be approved and saves it.
    """
    if source not in APPROVAL_SOURCES:
        raise ValueError("approval source must be human or ai")
    if source == "ai" and approval_is_current(question) and approval_source(question) == "human":
        return False
    question.approved = True
    question.approved_at = now
    question.approved_content_hash = approval_hash(question)
    question.approval_source = source
    question.approval_agent = agent_name(agent) if source == "ai" else ""
    return True


def text_direct_block_reason(question: Question) -> str:
    """Why a direct-cut text card may not be batch AI-approved ("" = eligible)."""
    if question.deleted_at:
        return "已删除"
    if question.approved:
        return "已经通过"
    if question.body_mode != "text" or source_images.is_image(question):
        return "不是纯文字题"
    if question.start_source != "assistant":
        return "不是助手直切题"
    if question.state not in REVIEWABLE_STATES:
        return "还在识读或已失败"
    if not str(question.stem or "").strip():
        return "还没读出题干"
    if question.figures:
        return "已经配有图片"
    if question.figure_candidates:
        return "还有候选图没处理"
    if question.reread_requested or question.ocr_pending:
        return "还在等待重读"
    extra = [str(flag) for flag in (question.flags or []) if str(flag) != TEXT_DIRECT_FLAG]
    if extra:
        return "还有待核查提醒：" + "；".join(extra[:3])
    if not source_images.body_valid(question):
        return "缺少有效正文或原卷裁片"
    if figure_job_blocks_approval(question):
        return "配图还在后台处理"
    review = source_images.review(question)
    if blocks_approval(review):
        return blocking_message(review)
    if type_blocks_approval(question):
        return qtypes.BLOCK_MESSAGE
    # Empty regions are allowed for direct text cards: external-source
    # questions carry NO_REGION_FLAG and are skipped above as an extra flag,
    # so only in-paper text cards reach here.
    return ""


def approve_text_direct(paper, *, dry_run: bool = True, agent: str = "") -> dict:
    """Batch AI-approve assistant direct-cut text cards, never artwork cards.

    A dry run only reports which cards qualify.  Applying marks them as AI
    reviewed and publishes the same version, matching the existing single-card
    approval flow.  Any card with figures, candidates, extra warnings or an
    undecided type is left untouched.
    """
    if demo.is_demo(paper):
        raise ValueError(demo.PUBLISH_REFUSED)
    questions = list(
        paper.questions.select_related("paper", "group")
        .filter(deleted_at__isnull=True, approved=False)
        .order_by("number", "id")
    )
    eligible: list[Question] = []
    skipped = []
    with reusing_reviews():
        for question in questions:
            reason = text_direct_block_reason(question)
            if reason:
                skipped.append({"id": question.pk, "number": question.number, "reason": reason})
            else:
                eligible.append(question)
    result = {
        "dry_run": dry_run,
        "eligible": [{"id": question.pk, "number": question.number} for question in eligible],
        "skipped": skipped,
        "approved": 0,
        "published": 0,
        "problems": [],
    }
    if dry_run or not eligible:
        return result
    now = timezone.now()
    for question in eligible:
        previous_state = question.state
        previous_flags = list(question.flags or [])
        if not approve(question, now=now, source="ai", agent=agent):
            continue
        question.flags = [flag for flag in previous_flags if str(flag) != TEXT_DIRECT_FLAG]
        if question.state == Question.State.YELLOW:
            question.state = Question.State.GREEN
        question.updated_at = now
        question.save(
            update_fields=[
                "approved",
                "approved_at",
                "approved_content_hash",
                "approval_source",
                "approval_agent",
                "flags",
                "state",
                "updated_at",
            ]
        )
        try:
            publish(question)
        except (ValueError, OSError) as error:
            question.approved = False
            question.approved_at = None
            question.approved_content_hash = ""
            question.approval_source = ""
            question.approval_agent = ""
            question.state = previous_state
            question.flags = previous_flags
            question.save(
                update_fields=[
                    "approved",
                    "approved_at",
                    "approved_content_hash",
                    "approval_source",
                    "approval_agent",
                    "state",
                    "flags",
                ]
            )
            result["problems"].append(f"第 {question.number} 题：{error}")
        else:
            result["approved"] += 1
            result["published"] += 1
    return result


def confirm_published_review(question: Question) -> int:
    """A person confirmed a card an AI had passed and published: the library
    copy of that same version now counts as human-reviewed (no new version)."""
    if approval_source(question) != "human" or not question.approved_content_hash:
        return 0
    return question.publications.filter(
        status=PublishedQuestion.Status.PUBLISHED,
        review_source="ai",
        content_hash=content_hash(final_content(question)),
    ).update(review_source="human", review_agent="")


def type_blocks_approval(question: Question) -> bool:
    """文字题题型还没定不能通过入库；原图题允许带「题型未定」先入库，后续在题库随时补选。"""
    if source_images.is_image(question):
        return False
    return not qtypes.decided(question.question_type)


def figure_job_blocks_approval(question: Question) -> bool:
    qid = getattr(question, "pk", None)
    if qid is None:
        return False
    from . import figure_jobs

    return figure_jobs.has_active_job(qid, paper_id=getattr(question, "paper_id", None))


def approval_is_current(question: Question) -> bool:
    if (
        blocks_approval(source_images.review(question))
        or type_blocks_approval(question)
        or figure_job_blocks_approval(question)
    ):
        return False
    return bool(
        question.approved
        and question.approved_content_hash
        and question.state in REVIEWABLE_STATES
        and source_images.body_valid(question)
        and question.approved_content_hash == approval_hash(question)
    )


_LATEX_SYMBOLS = {
    "angle": "∠",
    "parallel": "∥",
    "perp": "⊥",
    "bot": "⊥",
    "triangle": "△",
    "times": "×",
    "div": "÷",
    "leqslant": "≤",
    "geqslant": "≥",
    "leq": "≤",
    "le": "≤",
    "geq": "≥",
    "ge": "≥",
    "neq": "≠",
    "ne": "≠",
    "pi": "π",
    "circ": "°",
    "sqrt": "√",
    "cdot": "·",
    "in": "∈",
    "cup": "∪",
    "cap": "∩",
    "infty": "∞",
    "mid": "|",
    "pm": "±",
    "because": "∵",
    "therefore": "∴",
    "alpha": "α",
    "beta": "β",
    "gamma": "γ",
    "theta": "θ",
    "square": "□",
    "cong": "≅",
    "sim": "∽",
    "forall": "∀",
    "exists": "∃",
    "emptyset": "∅",
    "varnothing": "∅",
    "subset": "⊂",
    "subseteq": "⊆",
    # 这几个是 KaTeX 排出来就长这样的正体英文函数名。表里没有它们，``replace``
    # 会把命令整个删掉（``\\sin A`` 变成 ``a``），于是卡面上明明印着 sin 30°，
    # 老师搜「sin」却一张都搜不到——不报错、不提示，只是静静地少一批题。
    # 只收真库里真出现过的：``\\sec`` 之类一次都没用到，收了反而可能撞上英文单词
    # （section 里有 sec）。正体函数名保持和屏幕上一致，搜到就是搜到。
    "sin": "sin",
    "cos": "cos",
    "tan": "tan",
    "log": "log",
    "ln": "ln",
}
_LATEX_COMMAND = re.compile(r"\\([A-Za-z]+)|\\([{}|,;!% ])")


def search_key(value: str) -> str:
    text = unicodedata.normalize("NFKC", str(value or ""))

    def replace(match: re.Match) -> str:
        if match.group(1):
            return _LATEX_SYMBOLS.get(match.group(1), "")
        return match.group(2) if match.group(2) in "{}|" else ""

    text = _LATEX_COMMAND.sub(replace, text)
    text = text.replace("//", "∥").replace("▱", "□").replace("丄", "⊥")
    text = re.sub(r"[\s$^_{}]", "", text)
    return text.lower()


SECTION_LABEL_MAX = 12
SECTION_LABEL_MAX_NUMBERED = 20
SECTION_LABEL_STOP = re.compile(r"[：:，,。;；]")
SECTION_LABEL_TITLE_STOP = re.compile(r"[：:，,。;；、！!？?…—～~]")
SECTION_NUMBERED = re.compile(r"^(\d+(?:\.\d+)+)\s*(.*)$")
SECTION_HAS_HAN = re.compile(r"[\u4e00-\u9fff]")


def first_page(regions) -> int | None:
    """这道题在原卷上第一次出现的那一页（一基）。

    原图位置可能横跨两页，这道题是从前面那页开始的，所以取最小的那页。
    全库只认这一条规矩：结果面板、回收站、题库卡片墙报的页码都得一样，
    不能一处按第一个框、一处按最小值。
    """
    pages = []
    for region in regions or []:
        if not isinstance(region, dict):
            continue
        index = region.get("page_idx")
        if isinstance(index, int) and index >= 0:
            pages.append(index + 1)
    return min(pages) if pages else None


def section_label(section) -> str:
    """卡面上真的印出来的那段章节名，空串表示卡面不显示。

    甲、短标签：教材的「习题 6.1」「复习题」短到 12 字、也不带冒号逗号，印在卡面上。
    乙、教材的小节名：「5.5.2 简单的三角恒等变换」这种，前面是多级点号编号
        （4.5.3），后面是中文标题、标题里没有句读。教材的小节名本来就长，
        只按 12 字卡会把整段丢掉（1.26.44 修的），丢掉就等于没定位。
    丙、一律不显示：试卷的 section 是一整段大题说明（「一、选择题：本大题共8
        小题，每小题5分…」）、数字噪音（「1.178 097 245.」）、一整句话
        （「1. 观察实际情景，发现和提出问题」）。那种一个字都不显示，也不该进
        搜索——它带着「本题共 N 小题」这类套话，进了搜索会把一堆不相干的卷子
        都搜出来。
    前端卡面用同一套规则切出章节名（frontend/question-locator.js 的 sectionLabel），
    两边都拿同一份 fixture 断言，改一边就会红。
    """
    text = str(section or "").strip()
    if not text:
        return ""
    if "\n" in text or "\r" in text:
        return ""
    if len(text) <= SECTION_LABEL_MAX and not SECTION_LABEL_STOP.search(text):
        return text
    matched = SECTION_NUMBERED.match(text)
    if matched:
        title = matched.group(2).strip()
        if (
            len(text) <= SECTION_LABEL_MAX_NUMBERED
            and title
            and SECTION_HAS_HAN.search(title)
            and not SECTION_LABEL_TITLE_STOP.search(title)
        ):
            return text
    return ""


def _bound_solution_text_parts(extras: dict | None) -> list[str]:
    """读取题目绑定的正式解析版本，让解析编辑器保存的答案与解析进入全文检索。"""
    raw_id = str((extras or {}).get("solution_id") or "").strip()
    if not raw_id:
        return []
    try:
        sol_uuid = uuid.UUID(raw_id)
    except (ValueError, TypeError, AttributeError):
        return []
    try:
        from django.db import DatabaseError

        row = LibrarySolution.objects.filter(pk=sol_uuid).values_list("answer", "analysis").first()
    except DatabaseError:
        return []
    if not row:
        return []
    return [str(row[0] or ""), str(row[1] or "")]


def _search_text(content: dict, extras: dict | None = None, *, display_name: str = "", note: str = "") -> str:
    options = content.get("options") or {}
    option_values = options.values() if isinstance(options, dict) else []
    qtype_label = qtypes.TYPE_LABELS.get(str(content.get("question_type") or "").strip(), "")
    onenote_meta = (extras or {}).get("onenote")
    onenote_title = ""
    if isinstance(onenote_meta, dict):
        onenote_title = str(onenote_meta.get("title") or onenote_meta.get("page_title") or "")
    parts = [
        content.get("stem") or "",
        *option_values,
        content.get("answer") or "",
        content.get("analysis") or "",
        *_bound_solution_text_parts(extras),
        qtype_label,
        content.get("source_filename") or "",
        (content.get("source_group") or {}).get("title", ""),
        section_label(content.get("section")),
        str(content.get("origin") or ""),
        onenote_title,
        str(display_name or ""),
        str(note or ""),
        *tags_of(extras),
    ]
    return search_key(" ".join(str(part) for part in parts))


def publication_search_text(publication: PublishedQuestion, *, extras: dict | None = None) -> str:
    """按统一口径为已入库题目计算全文检索文本（含正式解析、自定义题名与笔记）。"""
    effective_extras = publication.extras if extras is None else extras
    return _search_text(
        publication.content or {},
        effective_extras,
        display_name=str(getattr(publication, "display_name", None) or ""),
        note=str(getattr(publication, "note", None) or ""),
    )


def tags_of(extras: dict | None) -> list[str]:
    tags = (extras or {}).get("tags")
    return [str(tag) for tag in tags if str(tag).strip()] if isinstance(tags, list) else []


def tags_text(tags) -> str:
    """“|甲|乙|”：一个标签一段，筛选时整段匹配，“函数”不会命中“函数的应用”。"""
    cleaned = [str(tag).replace("|", " ").strip() for tag in (tags or []) if str(tag).strip()]
    return f"|{'|'.join(cleaned)}|" if cleaned else ""


def generation_fingerprint(content: dict, publication_id=None) -> str:
    """Bind generated extras to task text, crop identity and actual image bytes.

    A publication's download URL changes between versions, but that alone is
    not a new mathematical task. Image bytes and crop metadata must both match.
    Paths are restricted to this publication's immutable local asset folder.
    """
    material = {key: deepcopy(content.get(key)) for key in ("question_type", "stem", "options")}
    if content.get("body_mode") == "source_image":
        material["body_mode"] = "source_image"
        material["question_images"] = [
            {key: deepcopy(item.get(key)) for key in ("page_idx", "bbox", "order", "image_sha256")}
            for item in content.get("question_images", [])
        ]
        for item, image in zip(material["question_images"], content.get("question_images", [])):
            owner = str(publication_id or "")
            if not owner:
                match = re.fullmatch(
                    r"/api/library/([0-9a-fA-F-]{36})/question-images/[^/]+", str(image.get("url") or "")
                )
                owner = match.group(1) if match else ""
            name = str(image.get("file") or "")
            try:
                owner = str(uuid.UUID(owner))
                if not re.fullmatch(r"question-\d{1,2}\.png", name):
                    raise ValueError
                actual = hashlib.sha256((Path(settings.DATA_ROOT) / "library" / owner / name).read_bytes()).hexdigest()
                if actual != image.get("image_sha256"):
                    item["invalid"] = True
                item["actual_sha256"] = actual
            except (ValueError, OSError):
                item["missing"] = True
    images = []
    for figure in content.get("figures") or []:
        if not isinstance(figure, dict):
            images.append({"invalid": True})
            continue
        image = {key: deepcopy(figure.get(key)) for key in ("slot", "page_idx", "bbox", "parts", "source")}
        name = str(figure.get("file") or "")
        owner = str(publication_id or "")
        if not owner:
            match = re.fullmatch(r"/api/library/([0-9a-fA-F-]{36})/figures/[^/]+", str(figure.get("url") or ""))
            owner = match.group(1) if match else ""
        try:
            owner = str(uuid.UUID(owner))
            if not name or Path(name).name != name or "/" in name or "\\" in name:
                raise ValueError
            data = (Path(settings.DATA_ROOT) / "library" / owner / name).read_bytes()
            image["sha256"] = hashlib.sha256(data).hexdigest()
        except (OSError, ValueError):
            image["missing"] = True
        images.append(image)
    material["figures"] = images
    return hashlib.sha256(
        json.dumps(material, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode("utf-8")
    ).hexdigest()


def carried_extras(previous: PublishedQuestion | None, content: dict) -> dict:
    """Inherit extras only for the same task; legacy answers stay on their source version."""
    if previous is None or not isinstance(previous.extras, dict):
        return {}
    extras = {}
    old_fingerprint = generation_fingerprint(previous.content or {}, previous.id)
    same_task = old_fingerprint == generation_fingerprint(content)
    tag_binding = previous.extras.get("tags_fingerprint")
    if same_task and tags_of(previous.extras) and (not tag_binding or tag_binding == old_fingerprint):
        extras["tags"] = tags_of(previous.extras)
        if previous.extras.get("tags_source"):
            extras["tags_source"] = previous.extras["tags_source"]
        for key in (
            "tags_at",
            "tags_fingerprint",
            "tags_publication_id",
            "tags_agent",
            "tags_executor",
            "tags_checked",
        ):
            if key in previous.extras:
                extras[key] = previous.extras[key]
    answer = previous.extras.get("ai_answer")
    if same_task and isinstance(answer, dict) and answer.get("fingerprint") == old_fingerprint:
        # Fingerprint binding is evidence of which task was generated, never
        # evidence that the mathematical answer has been checked by a person.
        extras["ai_answer"] = deepcopy(answer)
    if "onenote" in previous.extras:
        extras["onenote"] = deepcopy(previous.extras["onenote"])
    for key in ("evidence_sources", "variant_group_id", "dismissed_similarity_ids"):
        if key in previous.extras:
            extras[key] = deepcopy(previous.extras[key])
    if previous.extras.get("solution_id"):
        # The old immutable solution and its assets stay with the old version.
        # Never silently apply an edited solution to a replacement question.
        extras["solution_needs_review_id"] = previous.extras["solution_id"]
    return extras


def needs_tags(extras: dict | None) -> bool:
    return not tags_of(extras)


def has_saved_solution(extras: dict | None) -> bool:
    """判断入库题是否绑定了已保存的解析版本。"""
    return isinstance(extras, dict) and bool(str(extras.get("solution_id") or "").strip())


def has_formal_answer(content: dict | None, extras: dict | None) -> bool:
    """判断入库题是否已有正式答案（原卷答案或已保存解析版本）。"""
    return bool(str((content or {}).get("answer") or "").strip()) or has_saved_solution(extras)


def needs_answer(extras: dict | None, content: dict | None) -> bool:
    return not (has_formal_answer(content, extras) or bool((extras or {}).get("ai_answer")))


def generation_backlog() -> dict:
    """题库里还差几道才补齐：{tags, answer, total}。

    生成要花钱，开关旁边就得摆着数字，让用户看着数字决定，而不是点下去才知道。
    这里只数「还差什么」，不数「正在跑」——正在跑的由任务列表说。
    判据和 ``library_jobs.queue_on_intake`` 是同一套，别各数一遍。
    """
    live = PublishedQuestion.objects.filter(status=PublishedQuestion.Status.PUBLISHED)
    tags = answer = 0
    for extras, content in live.values_list("extras", "content"):
        tags += needs_tags(extras)
        answer += needs_answer(extras, content)
    return {"tags": tags, "answer": answer, "total": live.count()}


def save_extras(publication: PublishedQuestion, extras: dict) -> PublishedQuestion:
    """Store tags / AI answer on a library entry: no new version, no re-approval."""
    # The tag editor and answer editor are independent sidecar writes. Preserve
    # the latest tag projection when an answer editor submitted an older copy
    # of extras, and preserve the latest answer when a tag operation refreshes
    # its projection.
    current = PublishedQuestion.objects.filter(pk=publication.pk).values("extras").first()
    saved = current.get("extras") if current and isinstance(current.get("extras"), dict) else {}
    extras = deepcopy(extras) if isinstance(extras, dict) else {}
    preserve_keys = (
        "tags",
        "tags_source",
        "tags_at",
        "tags_fingerprint",
        "tags_publication_id",
        "tags_agent",
        "tags_executor",
        "tags_checked",
        "tags_legacy_original",
        "evidence_sources",
        "variant_group_id",
        "dismissed_similarity_ids",
    )
    for key in preserve_keys:
        if key in saved:
            extras[key] = deepcopy(saved[key])
        else:
            extras.pop(key, None)
    publication.extras = extras
    publication.tags_text = tags_text(tags_of(extras))
    publication.search_text = publication_search_text(publication, extras=extras)
    publication.save(update_fields=["extras", "tags_text", "search_text"])
    return publication


def already_published(question: Question) -> bool:
    """The card's newest library version is live and is exactly what was approved:
    ``publish`` would change nothing.  Uses ``question.versions`` (all versions,
    newest first) when the caller prefetched them.  A version an AI passed that a
    person has since approved is left to ``publish``, which relabels it."""
    versions = getattr(question, "versions", None)
    if versions is None:
        latest = question.publications.order_by("-version").first()
    else:
        latest = versions[0] if versions else None
    if latest is None or latest.status != PublishedQuestion.Status.PUBLISHED:
        return False
    if latest.review_source == "ai" and approval_source(question) == "human":
        return False
    return (
        bool(question.approved_content_hash)
        and latest.content_hash == question.approved_content_hash
        and approval_is_current(question)
    )


def apply_intake_meta(publication: PublishedQuestion, question: Question) -> bool:
    """审核页顺手打的知识点与评分，随入库带成正式数据。

    两样都是题卡元数据：不进 content_hash，不生成新版本、不要求重新终审。
    标签必须落成 LibraryTagAssignment（不能只写 extras["tags"]），否则下一次
    标签投影会把人打的标抹掉 —— 见 library_tagging._sync_projection。
    """
    changed = False
    from . import library_tagging

    if library_tagging.apply_intake_tags(publication, question.intake_tag_ids):
        changed = True
    stars = question.intake_stars if question.intake_stars in (1, 2, 3, 4, 5) else None
    if stars and publication.difficulty_stars != stars:
        publication.difficulty_stars = stars
        publication.save(update_fields=["difficulty_stars"])
        changed = True
    return changed


def publish(
    question: Question, *, queue_enrichment: bool = True, force_new_version: bool = False
) -> tuple[PublishedQuestion, bool]:
    """入库一题。内容没变就不重复生成版本。返回 (快照, 是否新建)。"""
    with transaction.atomic():
        try:
            paper = Paper.objects.select_for_update().get(pk=question.paper_id)
        except Paper.DoesNotExist:
            raise ValueError("这份试卷任务已删除，不能再入库") from None
        if demo.is_demo(paper):
            raise ValueError(demo.PUBLISH_REFUSED)
        try:
            question = Question.objects.select_for_update().select_related("paper").get(pk=question.pk)
        except Question.DoesNotExist:
            raise ValueError("这道题已放入回收站，请恢复后再入库") from None
        if not question.approved:
            raise ValueError(f"第 {question.number} 题还没有通过终审")
        if question.state not in REVIEWABLE_STATES:
            raise ValueError(f"第 {question.number} 题当前状态不能入库，请先完成识读或人工修正")
        if not source_images.body_valid(question):
            raise ValueError(f"第 {question.number} 题没有有效正文或原卷裁片")
        if figure_job_blocks_approval(question):
            raise ValueError(f"第 {question.number} 题配图还在后台处理中，请稍候或先手动框图/确认无图，再入库")
        figure_review = source_images.review(question)
        if blocks_approval(figure_review):
            raise ValueError(f"第 {question.number} 题暂时不能入库：{blocking_message(figure_review)}")
        if type_blocks_approval(question):
            raise ValueError(f"第 {question.number} 题{qtypes.BLOCK_MESSAGE}，再入库")
        content = final_content(question)
        links = question_links.normalize_links(question.links)
        annotations = question_annotations.fields(question)
        digest = content_hash(content)
        if not question.approved_content_hash or question.approved_content_hash != digest:
            raise ValueError(f"第 {question.number} 题通过后内容已变化，请重新终审")
        source = approval_source(question) or "human"
        agent = question.approval_agent if source == "ai" else ""
        latest = question.publications.order_by("-version").first()
        if (
            not force_new_version
            and latest
            and latest.status == PublishedQuestion.Status.PUBLISHED
            and latest.content_hash == digest
        ):
            # A person confirmed what an AI assistant had passed: same version, now human-reviewed.
            if latest.review_source == "ai" and source == "human":
                latest.review_source, latest.review_agent = "human", ""
                latest.save(update_fields=["review_source", "review_agent"])
            if links != list(latest.links or []):
                latest.links = links
                latest.save(update_fields=["links"])
            if annotations["name"] != str(latest.display_name or "") or annotations["note"] != str(latest.note or ""):
                latest.display_name = annotations["name"]
                latest.note = annotations["note"]
                latest.search_text = publication_search_text(latest)
                latest.save(update_fields=["display_name", "note", "search_text"])
            sync_figure_display_metadata(latest, content)
            # 内容没变沿用旧快照时，审核页新打的知识点与评分仍然要落下来：
            # 老师是刚打完勾的人，不该因为“没出新版本”把标签和星扔掉。
            apply_intake_meta(latest, question)
            return latest, False
        publication_id = uuid.uuid4()
        folder = settings.DATA_ROOT / "library" / str(publication_id)
        folder.mkdir(parents=True, exist_ok=False)
        try:
            for index, image in enumerate(content.get("question_images", [])):
                name = f"question-{index + 1}.png"
                original = Path(settings.DATA_ROOT) / str(question.paper_id) / "question-images" / image["file"]
                shutil.copyfile(original, folder / name)
                if hashlib.sha256((folder / name).read_bytes()).hexdigest() != image["image_sha256"]:
                    raise ValueError("原卷裁片已变化，请重新终审")
                image["file"] = name
                image["url"] = f"/api/library/{publication_id}/question-images/{name}"
            for index, figure in enumerate(content["figures"]):
                name = f"figure-{index + 1}.png"
                shutil.copyfile(figure_file(question, index), folder / name)
                figure["file"] = name
                figure["url"] = f"/api/library/{publication_id}/figures/{name}"
            extras = carried_extras(latest, content)
            if latest is not None and extras.get("evidence_sources"):
                prev_dir = settings.DATA_ROOT / "library" / str(latest.pk)
                carried_sources = []
                for ev in extras["evidence_sources"]:
                    if not isinstance(ev, dict):
                        continue
                    ev_copy = deepcopy(ev)
                    crop_file = str(ev_copy.get("crop_file") or "").strip()
                    ev_id = str(ev_copy.get("id") or "").strip()
                    if crop_file:
                        src_crop = prev_dir / crop_file
                        if src_crop.is_file():
                            shutil.copyfile(src_crop, folder / crop_file)
                            ev_copy["crop_url"] = f"/api/library/{publication_id}/evidence/{ev_id}.png"
                        else:
                            ev_copy["crop_file"] = ""
                            ev_copy["crop_url"] = ""
                    carried_sources.append(ev_copy)
                extras["evidence_sources"] = carried_sources
            publication = PublishedQuestion.objects.create(
                id=publication_id,
                question=question,
                paper=paper,
                source_filename=paper.display_name,
                number=question.number,
                question_type=question.question_type,
                version=(latest.version if latest else 0) + 1,
                content=content,
                content_hash=digest,
                search_text=_search_text(content, extras, display_name=annotations["name"], note=annotations["note"]),
                review_source=source,
                review_agent=agent,
                extras=extras,
                links=links,
                display_name=annotations["name"],
                note=annotations["note"],
                tags_text=tags_text(tags_of(extras)),
                last_viewed_at=latest.last_viewed_at if latest else None,
                view_count=(latest.view_count or 0) if latest else 0,
            )
            from . import library_fts

            superseded_ids = list(
                question.publications.filter(status=PublishedQuestion.Status.PUBLISHED)
                .exclude(pk=publication.pk)
                .values_list("id", flat=True)
            )
            if superseded_ids:
                PublishedQuestion.objects.filter(id__in=superseded_ids).update(
                    status=PublishedQuestion.Status.SUPERSEDED
                )
                from .question_relations import carry

                carry(superseded_ids, publication)
                library_fts.delete_publications(superseded_ids)
                from . import library_folders

                def carry_folder_refs(old_ids=superseded_ids, new_id=publication.pk):
                    try:
                        library_folders.carry_publication_reference(old_ids, new_id)
                    except Exception:
                        logger.warning("新版本发布后同步文件夹引用失败，等待下次读取时自动修复", exc_info=True)

                transaction.on_commit(carry_folder_refs)
            if latest is not None:
                from . import library_tagging

                if library_tagging.carry_assignments(latest, publication):
                    publication.refresh_from_db()
            # 审核页打的知识点/评分在这里落成正式数据（新快照的 tag_revision 从 0 起）。
            apply_intake_meta(publication, question)
            _materialize_word_solution_figures(question, publication)
            from . import library_similarity

            bind_peer = (
                str((question.read_a or {}).get("bind_variant_pub_id") or "").strip()
                if isinstance(question.read_a, dict)
                else ""
            )
            if bind_peer:
                try:
                    library_similarity.bind_variant_group([str(publication.pk), bind_peer])
                    publication.refresh_from_db()
                except library_similarity.SimilarityError:
                    pass
            transaction.on_commit(library_similarity.bump_similarity_revision)
            # A queued or running enrichment job keeps its original snapshot.
            # The worker rejects replaced versions; a new version needs its own job.
            if queue_enrichment:
                from .library_jobs import queue_on_intake

                queue_on_intake(publication)
        except Exception:
            shutil.rmtree(folder, ignore_errors=True)
            shutil.rmtree(settings.DATA_ROOT / "library-solutions" / str(publication_id), ignore_errors=True)
            raise
    return publication, True


def sync_figure_anchors(publication: PublishedQuestion, content: dict) -> bool:
    """把配图锚点同步进已发布的快照，返回是否真的改了。

    锚点只决定「图摆在哪」，不参与版本身份（content_hash 不含它），所以内容
    身份没变时 publish 会沿用旧快照，新加的锚点就落不进去。这里把锚点就地
    同步到快照里对应的图上，别的字段一个字不动，content_hash 也不用重算。

    锚点是渲染元数据而不是题目内容，所以不需要新版本 —— 题面、答案、解析、
    裁框都没变，学生看到的还是同一道题。
    """
    old_figures = (publication.content or {}).get("figures") or []
    new_figures = content.get("figures") or []

    def _anchor_pair(fig):
        anchor = _optional_figure_anchor(fig)
        if anchor:
            return (anchor, "analysis" if fig.get("anchor_host") == "analysis" else "stem")
        if fig.get("slot") == "stem" and fig.get("anchor_host") == "analysis":
            return ("", "analysis")
        return ("", None)

    old_anchors = [_anchor_pair(f) for f in old_figures if isinstance(f, dict)]
    new_anchors = [_anchor_pair(f) for f in new_figures if isinstance(f, dict)]
    if old_anchors == new_anchors:
        return False
    figures = deepcopy(old_figures)
    for figure, source in zip(figures, new_figures):
        if not isinstance(figure, dict) or not isinstance(source, dict):
            continue
        anchor = _optional_figure_anchor(source)
        if anchor:
            figure["anchor"] = anchor
            figure["anchor_host"] = "analysis" if source.get("anchor_host") == "analysis" else "stem"
        elif (source.get("slot") or figure.get("slot")) == "stem" and source.get("anchor_host") == "analysis":
            figure.pop("anchor", None)
            figure["anchor_host"] = "analysis"
        else:
            figure.pop("anchor", None)
            figure.pop("anchor_host", None)
    publication.content = {**(publication.content or {}), "figures": figures}
    publication.save(update_fields=["content"])
    return True


def sync_figure_layouts(publication: PublishedQuestion, content: dict) -> bool:
    """把题目配图的排法同步进已发布快照，返回是否真的改了。

    排法只决定图在题干里是整行还是左右环绕，不参与版本身份。老师只改排法
    时 content_hash 不变，publish 会沿用旧快照；这里把新排法补进快照，不生成
    新版本、不重算哈希，也不碰题面、裁框和原卷。
    """
    old_figures = (publication.content or {}).get("figures") or []
    new_figures = content.get("figures") or []
    old_layouts = [f.get("layout") for f in old_figures if isinstance(f, dict)]
    new_layouts = [f.get("layout") for f in new_figures if isinstance(f, dict)]
    if old_layouts == new_layouts:
        return False
    figures = deepcopy(old_figures)
    for figure, source in zip(figures, new_figures):
        if not isinstance(figure, dict) or not isinstance(source, dict):
            continue
        layout = source.get("layout")
        if layout in FIGURE_LAYOUTS:
            figure["layout"] = layout
        else:
            figure.pop("layout", None)
    publication.content = {**(publication.content or {}), "figures": figures}
    publication.save(update_fields=["content"])
    return True


def sync_figure_display_metadata(publication: PublishedQuestion, content: dict) -> bool:
    """将所有非内容哈希配图显示元数据（anchor / anchor_host / layout / row_group / width_mm / align）就地同步进快照。"""
    old_figures = (publication.content or {}).get("figures") or []
    new_figures = content.get("figures") or []

    def _signature(items):
        out = []
        for f in items:
            if not isinstance(f, dict):
                continue
            anchor = _optional_figure_anchor(f)
            host = (
                "analysis"
                if (f.get("anchor_host") == "analysis" and (anchor or f.get("slot") == "stem"))
                else ("stem" if anchor else None)
            )
            layout = f.get("layout") if f.get("layout") in FIGURE_LAYOUTS else None
            row_group = _optional_figure_row_group(f) or None
            width_mm = _optional_figure_width_mm(f)
            align = _optional_figure_align(f) or None
            number = _optional_figure_number(f) or None
            span_columns = bool(f.get("span_columns")) if f.get("span_columns") is True else False
            out.append((anchor or None, host, layout, row_group, width_mm, align, number, span_columns))
        return out

    if _signature(old_figures) == _signature(new_figures):
        return False
    figures = deepcopy(old_figures)
    for figure, source in zip(figures, new_figures):
        if not isinstance(figure, dict) or not isinstance(source, dict):
            continue
        anchor = _optional_figure_anchor(source)
        if anchor:
            figure["anchor"] = anchor
            figure["anchor_host"] = "analysis" if source.get("anchor_host") == "analysis" else "stem"
        elif (source.get("slot") or figure.get("slot")) == "stem" and source.get("anchor_host") == "analysis":
            figure.pop("anchor", None)
            figure["anchor_host"] = "analysis"
        else:
            figure.pop("anchor", None)
            figure.pop("anchor_host", None)
        layout = source.get("layout")
        if layout in FIGURE_LAYOUTS:
            figure["layout"] = layout
        else:
            figure.pop("layout", None)
        row_group = _optional_figure_row_group(source)
        if row_group:
            figure["row_group"] = row_group
        else:
            figure.pop("row_group", None)
        width_mm = _optional_figure_width_mm(source)
        if width_mm is not None:
            figure["width_mm"] = width_mm
        else:
            figure.pop("width_mm", None)
        align = (
            _optional_figure_align(source) if (source.get("slot") == "stem" and layout not in {"left", "right"}) else ""
        )
        if align:
            figure["align"] = align
        else:
            figure.pop("align", None)
        number = _optional_figure_number(source)
        if number:
            figure["number"] = number
        else:
            figure.pop("number", None)
        if source.get("span_columns") is True:
            figure["span_columns"] = True
        else:
            figure.pop("span_columns", None)
    publication.content = {**(publication.content or {}), "figures": figures}
    publication.save(update_fields=["content"])
    return True


def _materialize_word_solution_figures(question: Question, publication: PublishedQuestion) -> None:
    """将 Word 直读拆出的解析内嵌配图自动落入正式题库解析版本层（LibrarySolution）。"""
    read_meta = question.read_a if isinstance(question.read_a, dict) else {}
    raw_items = read_meta.get("solution_figures")
    if not isinstance(raw_items, list) or not raw_items:
        return
    if (publication.extras or {}).get("solution_id"):
        return
    from .pipeline import paper_dir

    src_dir = paper_dir(question.paper) / "word-solution-figures"
    if not src_dir.is_dir():
        return
    dest_dir = Path(settings.DATA_ROOT) / "library-solutions" / str(publication.pk)
    normalized_figs: list[dict] = []
    for item in raw_items[:24]:
        if not isinstance(item, dict):
            continue
        fname = item.get("file")
        width = item.get("width")
        height = item.get("height")
        sha = item.get("sha256")
        if (
            not isinstance(fname, str)
            or not re.fullmatch(r"[A-Za-z0-9_.-]{1,80}", fname)
            or type(width) is not int
            or type(height) is not int
            or not isinstance(sha, str)
            or len(sha) != 64
        ):
            continue
        src_file = src_dir / fname
        if not src_file.is_file():
            continue
        data = src_file.read_bytes()
        if hashlib.sha256(data).hexdigest() != sha:
            continue
        dest_dir.mkdir(parents=True, exist_ok=True)
        asset_id = str(uuid.uuid4())
        (dest_dir / f"{asset_id}.png").write_bytes(data)
        spec = {"id": asset_id, "publication_id": str(publication.pk), "sha256": sha, "width": width, "height": height}
        (dest_dir / f"{asset_id}.json").write_text(json.dumps(spec, ensure_ascii=False), encoding="utf-8")
        disp_w = round(min(178.0, max(20.0, width * 25.4 / 150.0)), 1)
        normalized_figs.append({"id": asset_id, "display_width": disp_w, "position": "after", "paragraph": 0})
    if not normalized_figs:
        return
    content = publication.content or {}
    row = LibrarySolution.objects.create(
        publication=publication,
        parent=None,
        fingerprint=generation_fingerprint(content, publication.pk),
        answer=str(content.get("answer") or ""),
        analysis=str(content.get("analysis") or ""),
        figures=normalized_figs,
    )
    save_extras(publication, {**deepcopy(publication.extras or {}), "solution_id": str(row.pk)})


def rename_paper(paper: Paper, name: str) -> tuple[Paper, bool]:
    """修改任务显示名，并同步所有草稿审批与正式题来源标签。

    filename 始终保留原上传文件名。任务名属于来源元数据；重命名不会新建题目版本，
    也不会把原本已经失效的人工审批重新变成有效。
    """
    with transaction.atomic():
        paper = Paper.objects.select_for_update().get(pk=paper.pk)
        old_name = paper.display_name
        if name == old_name:
            return paper, False

        questions = list(Question.all_objects.select_for_update().select_related("paper", "group").filter(paper=paper))
        groups = list(QuestionGroup.objects.select_for_update().filter(paper=paper))
        current_approval_ids = [question.pk for question in questions if approval_is_current(question)]
        publications = list(PublishedQuestion.objects.select_for_update().filter(paper=paper))

        # 输入恢复为原文件名时不保存一份重复值。
        paper.task_name = "" if name == paper.filename else name
        paper.save(update_fields=["task_name", "updated_at"])

        renamed_groups = {}
        for group in groups:
            if group.title == old_name:
                group.title = name
            elif group.title.startswith(f"{old_name}（"):
                group.title = f"{name}{group.title[len(old_name) :]}"[:255]
            else:
                continue
            group.updated_at = timezone.now()
            renamed_groups[group.pk] = group.title
        if renamed_groups:
            QuestionGroup.objects.bulk_update(
                [group for group in groups if group.pk in renamed_groups], ["title", "updated_at"]
            )

        if current_approval_ids:
            approved_questions = list(
                Question.all_objects.select_related("paper", "group").filter(pk__in=current_approval_ids)
            )
            for question in approved_questions:
                question.approved_content_hash = approval_hash(question)
            Question.all_objects.bulk_update(approved_questions, ["approved_content_hash"])

        for publication in publications:
            old_hash = publication.content_hash
            content = deepcopy(publication.content)
            content["source_filename"] = paper.display_name
            source_group = content.get("source_group")
            if isinstance(source_group, dict) and source_group.get("id") in renamed_groups:
                source_group["title"] = renamed_groups[source_group["id"]]
            new_hash = content_hash(content)
            review = content.get("review")
            if isinstance(review, dict) and review.get("approved_content_hash") == old_hash:
                review["approved_content_hash"] = new_hash
            publication.source_filename = paper.display_name
            publication.content = content
            publication.content_hash = new_hash
            publication.search_text = publication_search_text(publication)
        if publications:
            from . import library_fts, library_similarity

            PublishedQuestion.objects.bulk_update(
                publications, ["source_filename", "content", "content_hash", "search_text"]
            )
            library_fts.upsert_publications(publications)
            transaction.on_commit(library_similarity.bump_similarity_revision)
    return paper, True


def set_paper_material_type(paper: Paper, material_type: str) -> tuple[Paper, bool]:
    """切换资料类型（exam 试卷 / book 教材教辅），不改动题卡与已入库版本。"""
    if material_type not in Paper.MaterialType.values:
        raise ValueError("资料类型只能是 exam（试卷）或 book（教材）")
    with transaction.atomic():
        paper = Paper.objects.select_for_update().get(pk=paper.pk)
        if paper.material_type == material_type:
            return paper, False
        paper.material_type = material_type
        paper.save(update_fields=["material_type", "updated_at"])
    return paper, True


def update_published_sections(section_by_pub_id: dict[str, str]) -> tuple[int, dict[str, str]]:
    """批量修改已入库题目的章节小节归属（section），保持原审核状态且不生成新版本。

    返回 (实际变更条数, {publication_id: 修改前 section}) 供撤销恢复。
    """
    if not section_by_pub_id:
        return 0, {}
    ordered_ids = list(section_by_pub_id.keys())
    before_sections: dict[str, str] = {}
    updated_publications: list[PublishedQuestion] = []
    updated_questions: list[Question] = []
    with transaction.atomic():
        publications = {
            str(pub.pk): pub
            for pub in PublishedQuestion.objects.select_for_update().filter(
                pk__in=ordered_ids, status=PublishedQuestion.Status.PUBLISHED
            )
        }
        missing = [pid for pid in ordered_ids if pid not in publications]
        if missing:
            raise ValueError(f"找不到已入库题目：{missing[0]}")
        question_ids = [pub.question_id for pub in publications.values() if pub.question_id]
        questions_by_id = {
            q.pk: q
            for q in Question.all_objects.select_for_update()
            .select_related("paper", "group")
            .filter(pk__in=question_ids)
        }
        for pub_id in ordered_ids:
            pub = publications[pub_id]
            raw_section = str(section_by_pub_id[pub_id] or "").strip()[:120]
            clean_section = prose.plain_markup(raw_section)
            content = deepcopy(pub.content) if isinstance(pub.content, dict) else {}
            old_section = str(content.get("section") or "")
            question = questions_by_id.get(pub.question_id) if pub.question_id else None
            before_sections[pub_id] = question.section if question is not None else old_section
            if old_section == clean_section and (question is None or question.section == raw_section):
                continue
            old_hash = pub.content_hash
            content["section"] = clean_section
            new_hash = content_hash(content)
            review = content.get("review")
            if isinstance(review, dict) and review.get("approved_content_hash") == old_hash:
                review["approved_content_hash"] = new_hash
            pub.content = content
            pub.content_hash = new_hash
            pub.search_text = publication_search_text(pub)
            updated_publications.append(pub)
            if question is not None:
                was_current = approval_is_current(question) and question.approved_content_hash == old_hash
                question.section = raw_section
                if was_current:
                    question.approved_content_hash = approval_hash(question)
                updated_questions.append(question)
        if updated_questions:
            Question.all_objects.bulk_update(updated_questions, ["section", "approved_content_hash"])
        if updated_publications:
            from . import library_fts

            PublishedQuestion.objects.bulk_update(updated_publications, ["content", "content_hash", "search_text"])
            library_fts.upsert_publications(updated_publications)
    return len(updated_publications), before_sections


def _has_ai_answer(publication: PublishedQuestion) -> bool:
    extras = publication.extras if isinstance(publication.extras, dict) else {}
    value = extras.get("ai_answer")
    return bool(value)


def clear_published_ai_answers(publications, *, agent: str = "", scope: dict | None = None) -> MetadataUndoBatch:
    """Remove ``extras.ai_answer`` from the given publications as one undoable batch."""
    targets = [pub for pub in publications if _has_ai_answer(pub)]
    items = []
    with transaction.atomic():
        locked = {
            pub.pk: pub
            for pub in PublishedQuestion.objects.select_for_update().filter(
                pk__in=[pub.pk for pub in targets], status=PublishedQuestion.Status.PUBLISHED
            )
        }
        for pk, pub in locked.items():
            if not _has_ai_answer(pub):
                continue
            extras = deepcopy(pub.extras) if isinstance(pub.extras, dict) else {}
            items.append({"id": str(pk), "ai_answer": deepcopy(extras.pop("ai_answer"))})
            pub.extras = extras
            pub.save(update_fields=["extras"])
    batch = MetadataUndoBatch.objects.create(
        kind=MetadataUndoBatch.Kind.CLEAR_AI_ANSWER, agent=agent_name(agent), scope=scope or {}, items=items
    )
    return batch


def _group_payload(group: QuestionGroup | None) -> dict | None:
    if group is None:
        return None
    return {"id": group.pk, "title": group.display_title(), "sequence": group.sequence}


def regroup_published(
    publications, *, group_id: int | None = None, group_title: str | None = None, agent: str = ""
) -> MetadataUndoBatch:
    """Move published questions to another source group, as one undoable batch.

    The group is stamped into each publication's ``content.source_group`` at
    publish time, so both the source card and the published snapshot change.
    The question text hash does not cover the group, so approval state is kept.
    """
    publications = list(publications)
    if not publications:
        raise ValueError("没有找到要变更题组的已入库题目。")
    if (group_id is None) == (group_title is None):
        raise ValueError("请给出目标题组：--group-id 或 --group-title 二选一。")
    title = str(group_title or "").strip()
    if group_title is not None and not title:
        raise ValueError("目标题组标题不能为空。")
    items = []
    with transaction.atomic():
        locked = list(
            PublishedQuestion.objects.select_for_update()
            .select_related("question", "question__group")
            .filter(pk__in=[pub.pk for pub in publications], status=PublishedQuestion.Status.PUBLISHED)
            .order_by("source_filename", "number", "id")
        )
        if len(locked) != len({pub.pk for pub in publications}):
            raise ValueError("有题目不是已入库版本，无法变更题组。")
        target_by_paper: dict = {}
        if group_id is not None:
            group = QuestionGroup.objects.filter(pk=group_id).first()
            if group is None:
                raise ValueError(f"找不到题组 #{group_id}。")
            papers = {pub.paper_id for pub in locked}
            if papers != {group.paper_id}:
                raise ValueError("题组属于另一份资料；跨资料移动请用 --group-title 按标题分别落组。")
            target_by_paper[group.paper_id] = group
        else:
            for paper_id in sorted({pub.paper_id for pub in locked}):
                group = QuestionGroup.objects.filter(paper_id=paper_id, title=title).order_by("sequence", "id").first()
                if group is None:
                    sequence = (
                        QuestionGroup.objects.filter(paper_id=paper_id)
                        .order_by("-sequence")
                        .values_list("sequence", flat=True)
                        .first()
                        or 0
                    ) + 1
                    group = QuestionGroup.objects.create(paper_id=paper_id, title=title, sequence=sequence)
                target_by_paper[paper_id] = group
        questions_by_id = {
            q.pk: q
            for q in Question.all_objects.select_for_update()
            .select_related("paper", "group")
            .filter(pk__in=[pub.question_id for pub in locked if pub.question_id])
        }
        updated_questions = []
        for pub in locked:
            target = target_by_paper[pub.paper_id]
            content = deepcopy(pub.content) if isinstance(pub.content, dict) else {}
            before_group = content.get("source_group") if isinstance(content.get("source_group"), dict) else None
            question = questions_by_id.get(pub.question_id) if pub.question_id else None
            items.append(
                {
                    "id": str(pub.pk),
                    "question_id": question.pk if question else None,
                    "before_group": deepcopy(before_group),
                    "before_group_id": question.group_id if question else (before_group or {}).get("id"),
                }
            )
            content["source_group"] = _group_payload(target)
            pub.content = content
            pub.content_hash = content_hash(content)
            pub.search_text = publication_search_text(pub)
            pub.save(update_fields=["content", "content_hash", "search_text"])
            if question is not None and question.group_id != target.pk:
                question.group = target
                updated_questions.append(question)
        if updated_questions:
            Question.all_objects.bulk_update(updated_questions, ["group"])
        if locked:
            from . import library_fts

            library_fts.upsert_publications(locked)
    return MetadataUndoBatch.objects.create(
        kind=MetadataUndoBatch.Kind.REGROUP,
        agent=agent_name(agent),
        scope={"group_id": group_id, "group_title": title or None},
        items=items,
    )


def undo_metadata_batch(batch_id) -> dict:
    """Reverse one clear/regroup batch.  Already-undone batches are idempotent."""
    with transaction.atomic():
        try:
            batch = MetadataUndoBatch.objects.select_for_update().get(pk=batch_id)
        except (MetadataUndoBatch.DoesNotExist, ValueError, TypeError):
            raise ValueError("找不到这个撤销批次。") from None
        already = batch.undone_at is not None
        restored = 0
        if not already:
            if batch.kind == MetadataUndoBatch.Kind.CLEAR_AI_ANSWER:
                pubs = {
                    str(pub.pk): pub
                    for pub in PublishedQuestion.objects.select_for_update().filter(
                        pk__in=[item.get("id") for item in batch.items]
                    )
                }
                for item in batch.items:
                    pub = pubs.get(str(item.get("id")))
                    if pub is None:
                        continue
                    extras = deepcopy(pub.extras) if isinstance(pub.extras, dict) else {}
                    extras["ai_answer"] = deepcopy(item.get("ai_answer"))
                    pub.extras = extras
                    pub.save(update_fields=["extras"])
                    restored += 1
            elif batch.kind == MetadataUndoBatch.Kind.REGROUP:
                pubs = {
                    str(pub.pk): pub
                    for pub in PublishedQuestion.objects.select_for_update().filter(
                        pk__in=[item.get("id") for item in batch.items]
                    )
                }
                questions = {
                    q.pk: q
                    for q in Question.all_objects.select_for_update().filter(
                        pk__in=[item.get("question_id") for item in batch.items if item.get("question_id")]
                    )
                }
                for item in batch.items:
                    pub = pubs.get(str(item.get("id")))
                    if pub is None:
                        continue
                    content = deepcopy(pub.content) if isinstance(pub.content, dict) else {}
                    content["source_group"] = deepcopy(item.get("before_group"))
                    pub.content = content
                    pub.content_hash = content_hash(content)
                    pub.search_text = _search_text(content, pub.extras)
                    pub.save(update_fields=["content", "content_hash", "search_text"])
                    question = questions.get(item.get("question_id"))
                    if question is not None:
                        question.group_id = item.get("before_group_id")
                        question.save(update_fields=["group"])
                    restored += 1
                if pubs:
                    from . import library_fts

                    library_fts.upsert_publications(list(pubs.values()))
            else:
                raise ValueError("这个批次不能撤销。")
            batch.undone_at = timezone.now()
            batch.save(update_fields=["undone_at"])
    return {"batch_id": str(batch.id), "kind": batch.kind, "restored": restored, "already_undone": already}


LIVE_PUBLICATION_FIELDS = ("id", "question_id", "version", "content_hash", "status")


def live_publications_prefetch():
    """For a list of cards: each card's published versions in one query (``publication_state`` uses it)."""
    from django.db.models import Prefetch

    return Prefetch(
        "publications",
        queryset=PublishedQuestion.objects.filter(status=PublishedQuestion.Status.PUBLISHED)
        .only(*LIVE_PUBLICATION_FIELDS)
        .order_by("-version"),
        to_attr="live_publications",
    )


def publication_state(question: Question) -> dict | None:
    prefetched = getattr(question, "live_publications", None)
    if prefetched is not None:
        live = prefetched[0] if prefetched else None
    else:
        live = question.publications.filter(status=PublishedQuestion.Status.PUBLISHED).order_by("-version").first()
    if live is None:
        return None
    return {
        "id": str(live.id),
        "version": live.version,
        "up_to_date": live.content_hash == content_hash(final_content(question)),
    }


def withdraw(publication: PublishedQuestion) -> PublishedQuestion:
    if publication.status == PublishedQuestion.Status.PUBLISHED:
        publication.status = PublishedQuestion.Status.WITHDRAWN
        publication.withdrawn_at = timezone.now()
        publication.save(update_fields=["status", "withdrawn_at"])
        from . import library_similarity

        library_similarity.bump_similarity_revision()
    return publication


def _content_with_figure_state(publication: PublishedQuestion) -> dict:
    """题面里的配图文件和题面分开存。换机器、原卷被挪走或清理过之后，
    库里的记录还在、文件已经不在了 —— 这时界面不该去取一张必然 404 的图，
    也不该只留个裂图，标出来由界面照实说。"""
    content = publication.content or {}
    figures = content.get("figures") or []
    if not figures:
        return content
    folder = settings.DATA_ROOT / "library" / str(publication.pk)
    missing = set()
    for index, figure in enumerate(figures):
        if not isinstance(figure, dict):
            continue
        name = figure.get("file") or f"figure-{index + 1}.png"
        if not (folder / str(name)).is_file():
            missing.add(index)
    if not missing:
        return content
    marked = deepcopy(content)
    for index in missing:
        marked["figures"][index]["missing"] = True
    return marked


_LOCATOR_UUID_RE = re.compile(r"[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}")
_LOCATOR_SHORT_RE = re.compile(r"(?:^|[^0-9a-fA-F])Q-([0-9a-fA-F]{6,32})\b", re.IGNORECASE)


def short_id_for(publication_id, length: int = 8) -> str:
    """生成题目“身份证”短定位码（形如 Q-c65f1f5f），供用户复制并由 AI Agent 快速定位。"""
    hex_id = str(publication_id).replace("-", "").lower()
    return f"Q-{hex_id[:length]}"


def question_locator(publication: PublishedQuestion, *, short_id: str | None = None) -> dict:
    """构造题目的结构化位置卡片，同时包含可读题源、短定位码与可复制定位串。"""
    sid = short_id or short_id_for(publication.pk)
    title = str(publication.source_filename or "").strip() or "未命名资料"
    return {
        "short_id": sid,
        "id": str(publication.pk),
        "source": title,
        "number": publication.number,
        "version": publication.version,
        "url": f"/eagle?q={publication.pk}",
        "copy_text": f"[题有据题目 {sid}] 《{title}》第{publication.number}题 (id: {publication.pk})",
    }


def resolve_publication_ref(raw_ref: str) -> PublishedQuestion:
    """从 UUID、短码（Q-xxxxxxxx）或整段复制定位文本中解析唯一的已入库题目。"""
    text = str(raw_ref or "").strip()
    if not text:
        raise ValueError("请提供题目定位码或 UUID。")

    uuid_match = _LOCATOR_UUID_RE.search(text)
    if uuid_match:
        target_uuid = uuid.UUID(uuid_match.group(0))
        pub = PublishedQuestion.objects.filter(pk=target_uuid).first()
        if pub is None:
            raise ValueError(f"未找到编号为 {target_uuid} 的题库题目。")
        return pub

    short_match = _LOCATOR_SHORT_RE.search(text)
    prefix = (
        (short_match.group(1) if short_match else text.removeprefix("Q-").removeprefix("q-")).replace("-", "").lower()
    )
    if not re.fullmatch(r"[0-9a-f]{6,32}", prefix):
        raise ValueError(f"无法识别的题目定位格式：{text}")

    candidates = list(
        PublishedQuestion.objects.filter(status=PublishedQuestion.Status.PUBLISHED).only(
            "id", "status", "source_filename", "number", "version"
        )
    )
    matched = [item for item in candidates if str(item.pk).replace("-", "").lower().startswith(prefix)]
    if not matched:
        # 兜底查全库（包含已替代或撤回版本），给出准确对象或引导
        all_candidates = list(PublishedQuestion.objects.all().only("id"))
        matched_ids = [item.pk for item in all_candidates if str(item.pk).replace("-", "").lower().startswith(prefix)]
        if len(matched_ids) == 1:
            return PublishedQuestion.objects.get(pk=matched_ids[0])
        if len(matched_ids) > 1:
            raise ValueError(f"定位前缀 {prefix} 匹配到 {len(matched_ids)} 条记录，请提供更长前缀或完整 UUID。")
        raise ValueError(f"题库中没有匹配 {text} 的题目。")
    if len(matched) > 1:
        raise ValueError(f"定位前缀 Q-{prefix} 匹配到 {len(matched)} 道题目，请改用完整 UUID。")
    return PublishedQuestion.objects.get(pk=matched[0].pk)


def _normalized_evidence_sources(publication_id, extras: dict | None) -> list[dict]:
    if not isinstance(extras, dict):
        return []
    out: list[dict] = []
    for item in extras.get("evidence_sources") or []:
        if not isinstance(item, dict):
            continue
        entry = deepcopy(item)
        crop_file = str(entry.get("crop_file") or "").strip()
        ev_id = str(entry.get("id") or "").strip()
        entry["crop_url"] = f"/api/library/{publication_id}/evidence/{ev_id}.png" if (crop_file and ev_id) else ""
        out.append(entry)
    return out


def _variant_peer_summary(publication: PublishedQuestion) -> dict:
    content = publication.content if isinstance(publication.content, dict) else {}
    stem = str(content.get("stem") or "").strip()
    return {
        "id": str(publication.pk),
        "short_id": short_id_for(publication.pk),
        "source_filename": str(publication.source_filename or ""),
        "number": publication.number,
        "question_type": publication.question_type,
        "stem_preview": stem[:120],
    }


def _variant_peers_map(publications: list[PublishedQuestion]) -> dict[str, list[dict]]:
    groups_by_pub: dict[str, str] = {}
    group_ids: set[str] = set()
    for pub in publications:
        vg = str((pub.extras or {}).get("variant_group_id") or "").strip() if isinstance(pub.extras, dict) else ""
        if vg:
            groups_by_pub[str(pub.pk)] = vg
            group_ids.add(vg)
    if not group_ids:
        return {}
    buckets: dict[str, list[dict]] = {}
    peers = PublishedQuestion.objects.filter(
        status=PublishedQuestion.Status.PUBLISHED, extras__variant_group_id__in=list(group_ids)
    ).only("id", "source_filename", "number", "question_type", "content", "extras")
    for peer in peers:
        vg = str((peer.extras or {}).get("variant_group_id") or "").strip() if isinstance(peer.extras, dict) else ""
        if vg:
            buckets.setdefault(vg, []).append(_variant_peer_summary(peer))
    out: dict[str, list[dict]] = {}
    for pub_id, vg in groups_by_pub.items():
        out[pub_id] = [item for item in buckets.get(vg, []) if item["id"] != pub_id]
    return out


def _slim_onenote(record: object) -> object:
    """列表只带最近几次练习的日期与链接；完整历史留在库里供时间轴使用。"""
    if not isinstance(record, dict):
        return record
    practices = record.get("practices")
    if not isinstance(practices, list) or not practices:
        return record
    slim = dict(record)
    slim["practices"] = [
        {key: item.get(key) for key in ("date", "created_at", "section", "page_id", "url", "title", "count")}
        for item in practices[:8]
        if isinstance(item, dict)
    ]
    slim["practice_count"] = len(practices)
    return slim


def _whiteboard_counts_map(publications: list[PublishedQuestion]) -> dict[str, int]:
    pub_ids = [item.pk for item in publications if item.pk]
    if not pub_ids:
        return {}
    rows = (
        WhiteboardBoard.objects.filter(publication_id__in=pub_ids).values("publication_id").annotate(total=Count("id"))
    )
    return {str(row["publication_id"]): int(row["total"] or 0) for row in rows}


def publication_json(
    publication: PublishedQuestion,
    *,
    include_tag_details: bool = True,
    prefetched_solutions: dict | None = None,
    prefetched_variant_peers: dict[str, list[dict]] | None = None,
    prefetched_usage: dict[str, dict] | None = None,
    prefetched_whiteboard_counts: dict[str, int] | None = None,
    prefetched_source_anchors: dict | None = None,
) -> dict:
    from . import library_solutions, library_usage

    solution, solution_error = None, ""
    raw_solution_id = (publication.extras or {}).get("solution_id") if isinstance(publication.extras, dict) else None
    if raw_solution_id:
        try:
            expected_fp = generation_fingerprint(publication.content, publication.pk)
            if prefetched_solutions is not None:
                key = library_solutions.identity(raw_solution_id)
                row = prefetched_solutions.get(key)
                if row is None or row.publication_id != publication.pk:
                    raise library_solutions.SolutionError("解析版本不属于这道题或已经不存在", 409)
                if row.fingerprint != expected_fp:
                    raise library_solutions.SolutionError("解析对应的题面或配图已变化，请重新核对并保存解析", 409)
            else:
                row = library_solutions.selected(publication)
            solution = library_solutions.solution_json(row, fingerprint=expected_fp)
        except library_solutions.SolutionError as error:
            solution_error = str(error)
    content = _content_with_figure_state(publication)
    locator = question_locator(publication)
    extras_dict = publication.extras if isinstance(publication.extras, dict) else {}
    variant_group_id = str(extras_dict.get("variant_group_id") or "").strip() or None
    if prefetched_variant_peers is not None:
        variant_peers = prefetched_variant_peers.get(str(publication.pk), [])
    else:
        variant_peers = _variant_peers_map([publication]).get(str(publication.pk), [])
    usage_map = prefetched_usage if prefetched_usage is not None else library_usage.question_usage_map()
    if prefetched_whiteboard_counts is not None:
        whiteboard_count = int(prefetched_whiteboard_counts.get(str(publication.pk), 0))
    elif getattr(publication, "_whiteboard_count", None) is not None:
        whiteboard_count = int(getattr(publication, "_whiteboard_count", 0) or 0)
    else:
        whiteboard_count = int(WhiteboardBoard.objects.filter(publication_id=publication.pk).count())
    if prefetched_source_anchors is not None:
        source_anchor_seq = prefetched_source_anchors.get(publication.question_id)
    else:
        try:
            anchor_question = publication.question
        except Question.DoesNotExist:
            anchor_question = None
        source_anchor_seq = getattr(anchor_question, "source_anchor_seq", None)
    data = {
        "id": str(publication.id),
        "short_id": locator["short_id"],
        "locator": locator,
        "draft_id": publication.question_id,
        "document_id": str(publication.paper_id) if publication.paper_id else None,
        "source_filename": publication.source_filename,
        "number": publication.number,
        "question_type": publication.question_type,
        "version": publication.version,
        "status": publication.status,
        "review": {"source": publication.review_source or "human", "agent": publication.review_agent},
        "published_at": publication.published_at.isoformat(),
        "withdrawn_at": publication.withdrawn_at.isoformat() if publication.withdrawn_at else None,
        "last_viewed_at": publication.last_viewed_at.isoformat() if publication.last_viewed_at else None,
        "view_count": int(publication.view_count or 0),
        "content": content,
        "links": question_links.normalize_links(publication.links),
        "display_name": str(publication.display_name or ""),
        "note": str(publication.note or ""),
        "page": first_page(content.get("sources")),
        "source_anchor_seq": source_anchor_seq,
        "origin": str((publication.content or {}).get("origin") or ""),
        "has_answer": bool(str((publication.content or {}).get("answer") or "").strip()) or bool(solution),
        "subquestions": qtypes.subquestion_count((publication.content or {}).get("stem")),
        "tags": tags_of(publication.extras),
        # 老师人工评的难度（1–5 星，空=未评）。它住在题库快照上，跟着数据库备份走，
        # 换浏览器/换电脑/还原备份都还在 —— 以前只存 localStorage，一换机器就全丢。
        "difficulty_stars": publication.difficulty_stars if publication.difficulty_stars in (1, 2, 3, 4, 5) else None,
        "ai_answer": extras_dict.get("ai_answer"),
        "onenote": _slim_onenote(extras_dict.get("onenote")),
        "whiteboard_count": whiteboard_count,
        "shared_onenote_solution_ids": extras_dict.get("shared_onenote_solution_ids") or [],
        "evidence_sources": _normalized_evidence_sources(publication.pk, extras_dict),
        "variant_group_id": variant_group_id,
        "variant_peers": variant_peers,
        "usage_summary": usage_map.get(str(publication.pk)),
        "solution": solution,
        "solution_needs_review": bool(solution_error or extras_dict.get("solution_needs_review_id")),
        "previous_solution_id": extras_dict.get("solution_needs_review_id"),
        "solution_error": solution_error,
    }
    if not include_tag_details:
        data.update(tags=[], tag_revision=publication.tag_revision, tag_assignments=[], tag_suggestion=None)
        return data
    from . import library_tagging

    return library_tagging.attach_to_publication_json(publication, data)


def publications_json(publications) -> list[dict]:
    """一页题一次查完标签关联和建议，别一道题一道题地查。

    1.26.47：题库页一次要出四十道题。原来每道题都要单独查自己的标签关联、
    AI 建议、退役标签名和上下级关系 —— 一百多次查库，页面得多等半秒。
    出来的内容跟一道题一道题查完全一样。
    """
    from . import library_tagging, library_usage

    publications = list(publications)
    solution_ids = []
    for item in publications:
        raw_sid = (item.extras or {}).get("solution_id") if isinstance(item.extras, dict) else None
        if raw_sid:
            try:
                solution_ids.append(uuid.UUID(str(raw_sid)))
            except (ValueError, AttributeError):
                continue
    prefetched_solutions = (
        {str(row.pk): row for row in LibrarySolution.objects.filter(pk__in=set(solution_ids))} if solution_ids else {}
    )
    prefetched_variant_peers = _variant_peers_map(publications)
    prefetched_usage = library_usage.question_usage_map()
    prefetched_whiteboard_counts = _whiteboard_counts_map(publications)
    question_ids = {item.question_id for item in publications if item.question_id}
    prefetched_source_anchors = (
        dict(Question.objects.filter(pk__in=question_ids).values_list("id", "source_anchor_seq"))
        if question_ids
        else {}
    )
    rows = [
        publication_json(
            item,
            include_tag_details=False,
            prefetched_solutions=prefetched_solutions,
            prefetched_variant_peers=prefetched_variant_peers,
            prefetched_usage=prefetched_usage,
            prefetched_whiteboard_counts=prefetched_whiteboard_counts,
            prefetched_source_anchors=prefetched_source_anchors,
        )
        for item in publications
    ]
    return library_tagging.attach_batch_to_publications(publications, rows)


HISTORY_FIELDS = (
    ("body_mode", "正文形式"),
    ("question_images", "原图正文"),
    ("stem", "题干"),
    ("options", "选项"),
    ("answer", "答案"),
    ("analysis", "解析"),
    ("origin", "题源"),
    ("question_type", "题型"),
    ("figures", "配图"),
    ("sources", "原卷位置"),
    ("number", "原卷题号"),
    ("section", "大题分组"),
)


def _history_value(content: dict, key: str):
    value = content.get(key)
    if key == "body_mode":
        return "原图正文" if value == "source_image" else "文字正文"
    if key == "question_images":
        return [
            {name: image.get(name) for name in ("page_idx", "bbox", "order", "image_sha256")} for image in (value or [])
        ]
    if key == "figures":
        # Every publication gets new file names/URLs. Compare the actual crop,
        # slot and provenance instead, including all cross-page pieces.
        return [
            {name: figure.get(name) for name in ("slot", "page_idx", "bbox", "source", "parts")}
            | ({"caption": caption} if (caption := _optional_figure_caption(figure)) else {})
            for figure in (value or [])
        ]
    if key == "sources":
        return {
            "document_id": content.get("document_id"),
            "regions": [
                {name: region.get(name) for name in ("page_idx", "bbox", "type", "source")} for region in (value or [])
            ],
        }
    if key == "options":
        return {name: str(text) for name, text in (value or {}).items() if str(text).strip()}
    return value if value is not None else ""


def publication_changes(before: PublishedQuestion, after: PublishedQuestion, *, with_text: bool = True) -> list[dict]:
    """Compare two stored snapshots; never read the mutable draft or AI extras."""
    changes = []
    for key, label in HISTORY_FIELDS:
        old = _history_value(before.content, key)
        new = _history_value(after.content, key)
        if old == new:
            continue
        field = {"key": key, "label": label}
        if with_text and key not in {"figures", "sources", "question_images"}:
            if key == "options":
                old = "\n".join(f"{name}. {old[name]}" for name in sorted(old))
                new = "\n".join(f"{name}. {new[name]}" for name in sorted(new))
            elif key == "question_type":
                old, new = qtypes.TYPE_LABELS.get(old, old), qtypes.TYPE_LABELS.get(new, new)
            old, new = str(old), str(new)
            field.update(before=old, after=new)
            # Bound character comparison for very long textbook questions.
            # The complete snapshot remains available in the rendered panels.
            if len(old) + len(new) <= 20_000:
                field["segments"] = [
                    {"kind": kind, "before": old[a:b], "after": new[c:d]}
                    for kind, a, b, c, d in SequenceMatcher(None, old, new).get_opcodes()
                ]
        changes.append(field)
    return changes


def publication_history(publication: PublishedQuestion) -> list[dict]:
    """All versions of this exact card, including the selected snapshot.

    Orphan snapshots must never be grouped merely because their question FK
    is NULL (nor by number or filename, which repeat across chapters).
    """
    rows = (
        list(PublishedQuestion.objects.filter(question_id=publication.question_id).order_by("version"))
        if publication.question_id
        else [publication]
    )
    history = []
    previous = None
    for row in rows:
        history.append(
            {
                "id": str(row.id),
                "version": row.version,
                "status": row.status,
                "published_at": row.published_at.isoformat(),
                "review": {"source": row.review_source or "human", "agent": row.review_agent},
                "changes": [field["label"] for field in publication_changes(previous, row, with_text=False)]
                if previous
                else [],
                "previous_id": str(previous.id) if previous else None,
            }
        )
        previous = row
    return list(reversed(history))


# Source discovery is deliberately separate from version identity.  A similar
# question in another paper is evidence to inspect, never a licence to move a
# review, merge a draft or compare unrelated version numbers.
RELATED_SOURCE_LIMIT = 20
_SOURCE_PUNCTUATION = str.maketrans(
    {
        "，": ",",
        "。": ".",
        "．": ".",
        "；": ";",
        "：": ":",
        "！": "!",
        "？": "?",
        "（": "(",
        "）": ")",
        "［": "[",
        "］": "]",
        "｛": "{",
        "｝": "}",
        "“": '"',
        "”": '"',
        "＂": '"',
        "‘": "'",
        "’": "'",
        "＇": "'",
    }
)
_SOURCE_PROTECTED = re.compile(
    r"(`+)[\s\S]*?\1|\\\[[\s\S]*?\\\]|\\\([\s\S]*?\\\)"
    r"|(?<!\\)\$\$[\s\S]*?(?<!\\)\$\$|(?<!\\)\$(?:\\.|[^$])*?(?<!\\)\$"
)
_SOURCE_IMAGE = re.compile(r"!\[|<\s*(?:img|svg)\b|\\includegraphics\b|如图|图示|下图|右图|左图|见图|图中", re.I)
_CJK_OR_PUNCT = r"[\u3400-\u9fff,.;:!?()\[\]{}\"'、]"


def _source_match_text(value: str, *, possible: bool = False) -> list[list[str]]:
    """Fold prose typography only; mathematical/code bytes remain exact.

    NFKC is unsafe here: it turns squared units into ordinary digits.  Do not
    strip symbols, rewrite LaTeX commands, change option labels or join English
    words.  Tables and malformed math also keep their original text.
    """
    if re.search(r"(?m)^\s*(?:#{1,6}\s|[-*+]\s|\d+[.)]\s)", value):
        return [["literal", value]]
    pieces = []
    start = 0
    for match in _SOURCE_PROTECTED.finditer(value):
        pieces.append(["prose", value[start : match.start()]])
        pieces.append(["literal", match.group()])
        start = match.end()
    pieces.append(["prose", value[start:]])
    if any(re.search(r"(?<!\\)\$|\\[([]|\||`", text) for kind, text in pieces if kind == "prose"):
        return [["literal", value]]
    for piece in pieces:
        if piece[0] != "prose":
            if (
                possible
                and not piece[1].startswith("`")
                and not re.search(r"\\(?:text\w*|mbox|hbox|operatorname)\b", piece[1])
            ):
                # These two TeX presentation differences only suggest an
                # inspection.  Even a candidate never alters exact history.
                text = re.sub(r"\\mid\b", "|", piece[1])
                # The separator command needs a following token boundary,
                # whereas its literal spelling does not.  Fold horizontal
                # layout around this separator only, not other math spaces.
                text = re.sub(r"[ \t]*\|[ \t]*", "|", text)
                text = re.sub(r"_\{([A-Za-z])\}", r"_\1", text)
                # A single-letter TeX subscript consumes one character; the
                # following horizontal space is only math layout, not a name.
                piece[1] = re.sub(r"_([A-Za-z])[ \t]+(?=[A-Za-z(\\])", r"_\1", text)
            continue
        text = re.sub(r"\s+", " ", piece[1].translate(_SOURCE_PUNCTUATION)).strip()
        text = re.sub(rf"(?<={_CJK_OR_PUNCT}) +| +(?={_CJK_OR_PUNCT})", "", text)
        piece[1] = text
    return pieces


def source_match_fingerprint(publication: PublishedQuestion, *, possible: bool = False) -> str | None:
    """Conservative identity for a text-only stored question, without writes."""
    content = publication.content
    if (
        not isinstance(content, dict)
        or content.get("body_mode") == "source_image"
        or content.get("figures")
        or ("figures" in content and not isinstance(content["figures"], list))
    ):
        return None
    kind = content.get("question_type")
    stem, options = content.get("stem"), content.get("options", {})
    if (
        kind != publication.question_type
        or kind not in qtypes.TYPE_LABELS
        or kind == "unknown"
        or not isinstance(stem, str)
        or not stem.strip()
        or not isinstance(options, dict)
    ):
        return None
    if any(key not in OPTION_KEYS or not isinstance(value, str) for key, value in options.items()):
        return None
    options = {key: value for key, value in options.items() if value.strip()}
    if (kind in CHOICE_TYPES and len(options) < 2) or (kind not in CHOICE_TYPES and options):
        return None
    if any(_SOURCE_IMAGE.search(value) for value in [stem, *options.values()]):
        return None
    material = {
        "type": kind,
        "stem": _source_match_text(stem, possible=possible),
        "options": {key: _source_match_text(value, possible=possible) for key, value in options.items()},
    }
    return hashlib.sha256(json.dumps(material, ensure_ascii=False, sort_keys=True).encode("utf-8")).hexdigest()


def _publication_document(publication: PublishedQuestion) -> str:
    """Use the saved document UUID even when the original paper was deleted."""
    content = publication.content if isinstance(publication.content, dict) else {}
    document = publication.paper_id or content.get("document_id")
    try:
        return str(uuid.UUID(str(document))) if document else ""
    except (TypeError, ValueError, AttributeError):
        return ""


def related_publication_sources(publication: PublishedQuestion) -> dict:
    """Other live papers with exact text, or explicitly unconfirmed candidates.

    Exact source matches and limited TeX-notation candidates are disjoint.  Each
    result retains its own question, source, review and complete version history.
    Missing original answers mean that paper supplied no answer.  Contradictory
    non-empty answers or analyses are never silently treated as one question.
    AI reference answers in mutable extras cannot decide this relation.
    """
    fingerprint, document = source_match_fingerprint(publication), _publication_document(publication)
    possible_fingerprint = source_match_fingerprint(publication, possible=True)
    result = {
        f"{name}{suffix}": (False if suffix == "_truncated" else 0 if suffix == "_count" else [])
        for name in ("related_sources", "possible_sources")
        for suffix in ("", "_count", "_truncated")
    }
    if not fingerprint or not document:
        return result
    candidates = (
        PublishedQuestion.objects.filter(
            status=PublishedQuestion.Status.PUBLISHED, question_type=publication.question_type
        )
        .select_related("question")
        .exclude(pk=publication.pk)
        .order_by("source_filename", "number", "-version", "id")
    )
    if publication.question_id:
        candidates = candidates.exclude(question_id=publication.question_id)
    if publication.paper_id:
        candidates = candidates.exclude(paper_id=publication.paper_id)
    seen_cards = set()
    matches = {"related_sources": [], "possible_sources": []}
    for candidate in candidates.iterator(chunk_size=200):
        other_document = _publication_document(candidate)
        if not other_document or other_document == document:
            continue
        other_fingerprint = source_match_fingerprint(candidate)
        if not other_fingerprint:
            continue
        name = "related_sources" if other_fingerprint == fingerprint else "possible_sources"
        if name == "possible_sources" and source_match_fingerprint(candidate, possible=True) != possible_fingerprint:
            continue
        if any(
            str(publication.content.get(key) or "").strip()
            and str(candidate.content.get(key) or "").strip()
            and _source_match_text(str(publication.content[key])) != _source_match_text(str(candidate.content[key]))
            for key in ("answer", "analysis")
        ):
            continue
        card_identity = candidate.question_id or str(candidate.pk)
        if card_identity in seen_cards:
            continue
        seen_cards.add(card_identity)
        result[f"{name}_count"] += 1
        if len(matches[name]) < RELATED_SOURCE_LIMIT:
            matches[name].append(candidate)
    for name, rows in matches.items():
        result[f"{name}_truncated"] = result[f"{name}_count"] > len(rows)
    matched_rows = [row for rows in matches.values() for row in rows]
    if matched_rows:
        from django.db.models import Count

        counts = dict(
            PublishedQuestion.objects.filter(
                question_id__in=[row.question_id for row in matched_rows if row.question_id]
            )
            .values("question_id")
            .annotate(total=Count("id"))
            .values_list("question_id", "total")
        )
        for name, rows in matches.items():
            result[name] = [
                publication_json(row, include_tag_details=False, prefetched_whiteboard_counts={})
                | {"version_count": counts.get(row.question_id, 1)}
                for row in rows
            ]
    return result


_E_TAG = re.compile(r"\s*【\s*E\s*】\s*")
_LABEL_SETS_TYPE = {"unknown", "", "single_choice", "multiple_choice"}


def tidy_text(
    stem: str, options: dict | None, question_type: str, origin: str = "", *, switches: dict | None = None
) -> tuple[str, dict, str, str]:
    """Apply the saved-card fixes that only reformat, never re-read.

    * a leading “例1” label is dropped (1.5.1);
    * a leading “（多项选择题）” note is dropped and names the type, unless a
      person already made it a fill-in or free-response question;
    * “3个【E】4个” in option D — an E the parser did not know about — is
      split into D “3个” and E “4个”;
    * a printed source note in front (“[2026××中学月考]”) moves to the origin,
      and "…" in Chinese text becomes “…” (1.10, both switchable).

    Returns (stem, options, type, origin).  A person's origin is kept.
    """
    switches = switches if switches is not None else features.load()
    new_stem = strip_example_label(stem or "")
    new_stem, labelled = strip_type_label(new_stem)
    if new_stem != (stem or ""):
        new_stem = new_stem.lstrip()
    new_type = question_type or "unknown"
    if labelled and new_type in _LABEL_SETS_TYPE:
        new_type = labelled
    new_stem, new_origin, labelled = prose.tidy_stem(new_stem, origin=origin or "", switches=switches)
    if labelled and new_type in _LABEL_SETS_TYPE:
        new_type = labelled
    new_options = dict(options or {})
    fourth = new_options.get("D")
    if isinstance(fourth, str) and _E_TAG.search(fourth) and not str(new_options.get("E") or "").strip():
        before, after = _E_TAG.split(fourth, maxsplit=1)
        if before.strip() and after.strip():
            new_options["D"] = before.strip()
            new_options["E"] = after.strip()
    new_options = {
        key: prose.tidy_value(value, switches=switches) if isinstance(value, str) else value
        for key, value in new_options.items()
    }
    return new_stem, new_options, new_type, new_origin


def _tidy_reading(reading, switches: dict | None = None, origin: str = ""):
    if not isinstance(reading, dict):
        return reading
    stem, options, _kind, _origin = tidy_text(
        reading.get("stem") if isinstance(reading.get("stem"), str) else "",
        reading.get("options") if isinstance(reading.get("options"), dict) else {},
        "unknown",
        origin,
        switches=switches,
    )
    changed = dict(reading)
    if isinstance(reading.get("stem"), str):
        changed["stem"] = stem
    if isinstance(reading.get("options"), dict):
        changed["options"] = options
    return changed


OBSOLETE_SECOND_READ_FLAG_PREFIX = "只有一次识读成功（另一次："
OBSOLETE_NUMBER_SEEN_PREFIX = "AI 看到的题号是 "
OBSOLETE_EXTRA_NUMBER_PREFIX = "这张卡的范围里还印着第 "
OBSOLETE_EXTRA_NUMBER_MARKER = "题的题号，卡上只有这一道；请对照原书确认那几道题是不是漏进来了"
OBSOLETE_REEXTRACT_PREFIX = "按章节结构重新提取，"
OBSOLETE_REEXTRACT_MARKER = "原审核记录保留在旧版本中"
OBSOLETE_CANDIDATE_TEXT_PREFIX = "文字是本次候选，"


def is_obsolete_second_read_flag(flag: object) -> bool:
    """判断是否为已废弃的二次复核模型警告旗标。"""
    return str(flag or "").startswith(OBSOLETE_SECOND_READ_FLAG_PREFIX)


def is_obsolete_number_warning_flag(flag: object) -> bool:
    """判断是否为已取消的题号核对或范围内印着其他题号提示。"""
    text = str(flag or "")
    if text.startswith(OBSOLETE_NUMBER_SEEN_PREFIX) and text.endswith("，请确认"):
        return True
    return text.startswith(OBSOLETE_EXTRA_NUMBER_PREFIX) and OBSOLETE_EXTRA_NUMBER_MARKER in text


def is_obsolete_reextract_flag(flag: object) -> bool:
    """判断是否为旧版按章节结构重提取与候选文字提示条。"""
    text = str(flag or "")
    if text.startswith(OBSOLETE_REEXTRACT_PREFIX) and OBSOLETE_REEXTRACT_MARKER in text:
        return True
    return text.startswith(OBSOLETE_CANDIDATE_TEXT_PREFIX)


def is_obsolete_review_flag(flag: object) -> bool:
    """判断是否为版本升级后不再展示、应自动清理的历史提示旗标。"""
    return (
        is_obsolete_second_read_flag(flag) or is_obsolete_number_warning_flag(flag) or is_obsolete_reextract_flag(flag)
    )


_BRACKET_NOTE = re.compile(r"[（(【\[][^）)】\]]{0,14}[）)】\]]")


def _without_invented_options(options: dict, figure_slots: set[str] = frozenset()) -> tuple[dict, list[str]]:
    """Options without a model's “（原卷此处为配图…）” note, and the letters that were only that.

    An option that has its picture (a picture option) just loses the note.
    """
    from .readers import strip_bracketed_figure_descriptions

    kept, dropped = {}, []
    for key, value in (options or {}).items():
        text, described = strip_bracketed_figure_descriptions(str(value or ""))
        if described and not text.strip():
            if key not in figure_slots:
                dropped.append(key)
            continue
        kept[key] = text if described else value
    return kept, sorted(dropped)


def _restore_from_readings(options: dict, letters: list[str], question: Question) -> tuple[dict, list[str]]:
    """Take a dropped option from a reading that did read it (高一质量检测一第 11 题：读法甲读出了
    “f(1,5)=f(5,1)”，裁决却写成了配图说明)."""
    from .readers import strip_bracketed_figure_descriptions
    from .textnorm import canon

    restored: list[str] = []
    kept = dict(options)
    existing = {canon(str(value)) for value in kept.values() if str(value or "").strip()}
    for letter in letters:
        for reading in (question.read_a, question.read_b):
            if not isinstance(reading, dict) or not isinstance(reading.get("options"), dict):
                continue
            text, described = strip_bracketed_figure_descriptions(str(reading["options"].get(letter) or ""))
            # “（图片）”, “（图略）”: another note, not the option.
            note = _BRACKET_NOTE.fullmatch(text.strip()) and "图" in text
            if described or note or not text.strip() or canon(text) in existing:
                continue
            kept[letter] = text.strip()
            existing.add(canon(text))
            restored.append(letter)
            break
    return dict(sorted(kept.items())), restored


def tidy_saved_cards() -> dict[str, int]:
    """Bring cards read by older versions up to the current text rules.

    Only formatting moves (see tidy_text); every word, figure and range stays.
    A card whose approval was current keeps it: the reviewer approved that
    task, and a label or a misplaced “【E】” is not part of it.  Published
    snapshots get the same treatment in place, as a task rename updates
    their file name, so publishing again does not mint a new version.  Safe
    to run on every start: once everything is tidy it changes nothing.

    1.10: a readable card whose type is still undecided gets the “题型没读出来”
    reminder (yellow); it cannot be approved until a type is chosen.
    """

    from . import cut_guard
    from .pipeline import read_c_with_spots

    switches = features.load()
    counts = {"questions": 0, "publications": 0}
    with transaction.atomic():
        for question in Question.all_objects.select_for_update().select_related("paper", "group"):
            raw_flags = list(question.flags or [])
            clear_candidate_source = cut_guard.is_unconfirmed_candidate_source_card(question)
            edited_value = False if clear_candidate_source else bool(question.edited)
            text_source_value = "" if clear_candidate_source else str(question.text_source or "")
            if clear_candidate_source:
                stem, options = "", {}
                kind = question.question_type
                origin = question.origin
            else:
                stem, options, kind, origin = tidy_text(
                    question.stem, question.options, question.question_type, question.origin, switches=switches
                )
            if not (question.approved or edited_value or question.type_locked):
                # 1.10.1: a choice card under “…有多项符合题目要求…” is multiple
                # choice, whatever the reader said.  Only cards nobody has
                # approved, edited or typed by hand.
                kind = qtypes.with_section(kind, question.section)
            invented: list[str] = []
            if not (question.approved or edited_value or question.body_mode == "source_image"):
                # 1.10.2: an option the model wrote as “（原卷此处为配图，无印刷文字）”
                # was not read; say so instead of keeping the note as its text.
                figure_slots = {figure.get("slot") for figure in question.figures or [] if isinstance(figure, dict)}
                options, invented = _without_invented_options(options, figure_slots)
            answer = prose.tidy_value(question.answer, switches=switches)
            analysis = prose.tidy_value(question.analysis, switches=switches)
            current_flags = [flag for flag in raw_flags if not is_obsolete_review_flag(flag)]
            removed_obsolete = len(current_flags) != len(raw_flags)
            if invented:
                options, restored = _restore_from_readings(options, invented, question)
                current_flags.extend(f"选项 {letter} 只有一次识读读到，已补上，请对照原卷核对" for letter in restored)
                missing = [letter for letter in invented if letter not in restored]
                if missing:
                    current_flags.append(f"选项 {'、'.join(missing)} 没有读出来，请对照原卷补上")
            base_state = question.state
            review = question.figure_review if isinstance(question.figure_review, dict) else {}
            if review.get("source") == "human" and any(flag in DECISION_FLAGS for flag in current_flags):
                # 1.10.2: a person already settled the figures (e.g. confirmed 无图), yet
                # “别的题认为有一张图属于本题，请确认是否需要” stayed on the card.
                current_flags = [flag for flag in current_flags if flag not in DECISION_FLAGS]
                if not current_flags and base_state == Question.State.YELLOW:
                    base_state = Question.State.GREEN
            if (
                removed_obsolete
                and not current_flags
                and base_state == Question.State.YELLOW
                and review.get("status") not in {"blocked_missing", "conflict"}
                and not question.error
                and question.body_mode != "source_image"
            ):
                base_state = Question.State.GREEN
            flags, state = qtypes.sync(current_flags, base_state, kind)
            if invented and state == Question.State.GREEN:
                state = Question.State.YELLOW
            before = (
                question.stem,
                dict(question.options or {}),
                question.question_type,
                question.origin,
                question.answer,
                question.analysis,
                list(question.flags or []),
                question.state,
                bool(question.edited),
                str(question.text_source or ""),
            )
            if (stem, options, kind, origin, answer, analysis, flags, state, edited_value, text_source_value) == before:
                # 1.10.2: store where the “MinerU 读法不同” spots are, once, so the
                # review page need not look them up again on every load.
                spotted = read_c_with_spots(question)
                if spotted is not None:
                    Question.all_objects.filter(pk=question.pk).update(read_c=spotted)
                continue
            approval_was_current = approval_is_current(question)
            question.stem, question.options, question.question_type = stem, options, kind
            question.origin, question.answer, question.analysis = origin, answer, analysis
            question.flags, question.state = flags, state
            question.edited, question.text_source = edited_value, text_source_value
            spotted = read_c_with_spots(question)
            if spotted is not None:
                question.read_c = spotted
            for field in ("read_a", "read_b", "read_c"):
                setattr(question, field, _tidy_reading(getattr(question, field), switches, origin))
            if approval_was_current and approval_is_current_ignoring_hash(question):
                question.approved_content_hash = approval_hash(question)
            question.save(
                update_fields=[
                    "stem",
                    "options",
                    "question_type",
                    "origin",
                    "answer",
                    "analysis",
                    "flags",
                    "state",
                    "edited",
                    "text_source",
                    "read_a",
                    "read_b",
                    "read_c",
                    "approved_content_hash",
                    "updated_at",
                ]
            )
            counts["questions"] += 1

        for publication in PublishedQuestion.objects.select_for_update():
            content = deepcopy(publication.content)
            original = (
                content.get("stem") or "",
                dict(content.get("options") or {}),
                content.get("question_type") or "unknown",
                str(content.get("origin") or ""),
                content.get("answer") or "",
                content.get("analysis") or "",
            )
            stem, options, kind, origin = tidy_text(*original[:4], switches=switches)
            answer = prose.tidy_value(original[4], switches=switches)
            analysis = prose.tidy_value(original[5], switches=switches)
            if (stem, options, kind, origin, answer, analysis) == original:
                continue
            old_hash = publication.content_hash
            content["stem"], content["question_type"] = stem, kind
            content["answer"], content["analysis"] = answer, analysis
            if origin:
                content["origin"] = origin
            if content.get("options") or options:
                content["options"] = option_content(options)
            new_hash = content_hash(content)
            review = content.get("review")
            if isinstance(review, dict) and review.get("approved_content_hash") == old_hash:
                review["approved_content_hash"] = new_hash
            publication.content = content
            publication.content_hash = new_hash
            publication.question_type = kind
            publication.search_text = _search_text(content, publication.extras)
            publication.save(update_fields=["content", "content_hash", "question_type", "search_text"])
            counts["publications"] += 1
    return counts


def approval_is_current_ignoring_hash(question: Question) -> bool:
    """Whether the card could carry an approval at all (figures settled, type chosen…)."""
    if (
        blocks_approval(source_images.review(question))
        or type_blocks_approval(question)
        or figure_job_blocks_approval(question)
    ):
        return False
    return bool(question.approved and question.state in REVIEWABLE_STATES and source_images.body_valid(question))


# 1.5.1 name for the same cleanup.
strip_saved_example_labels = tidy_saved_cards
