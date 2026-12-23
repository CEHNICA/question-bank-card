"""配图版式（尺寸 / 位置 / 排法 / 锚点 / 同行 / 编号）统一校验、读回、体检与批量回滚服务（#90）。

与前端 `frontend/exam-layout.js` 及 Word 导出 `library_export.py` 共用同一套栏宽与环绕降级阈值，
避免 CLI / MCP / UI / 导出之间出现四套口径。
"""

from __future__ import annotations

import math
import re
import uuid
from copy import deepcopy
from pathlib import Path

from django.conf import settings
from django.db import transaction
from PIL import Image

from . import library, question_layout
from .models import Paper, PublishedQuestion, Question, QuestionLayoutOperation

MM_PER_INCH = 25.4
PREVIEW_FIGURE_DPI = 150.0
PAGE_HEIGHT_CAP_MM = 210.0

# 与 frontend/exam-layout.js:467-468 严格一致的环绕智能兜底阈值
WRAP_MAX_WIDTH_RATIO = 0.58
WRAP_MIN_REMAINING_TEXT_MM = 40.0
WRAP_MAX_HEIGHT_MM = 140.0
WRAP_MIN_AVAILABLE_MM = 20.0
PAGE_BREAK_RISK_HEIGHT_MM = 160.0

FIGURE_MODES = {"auto", "block", "wrap", "float", "left", "right"}
_WIDTH_MM_RE = re.compile(r"^\s*([+-]?\d+(?:\.\d+)?)\s*(?:mm)?\s*$", re.IGNORECASE)
_WIDTH_PCT_RE = re.compile(r"^\s*([+-]?\d+(?:\.\d+)?)\s*%\s*$")


class FigureLayoutError(ValueError):
    """Structured figure-layout validation error returned to API / CLI / MCP."""

    def __init__(
        self, message: str, *, code: str = "invalid_figure_layout", status: int = 400, details: dict | None = None
    ):
        super().__init__(message)
        self.code = code
        self.status = status
        self.details = dict(details or {})

    def to_dict(self) -> dict:
        payload = {"error": str(self), "code": self.code}
        if self.details:
            payload.update(self.details)
        return payload


def paper_column_spec(paper_size: str = "a4", columns: int | None = None, *, seal_line: bool = False) -> dict:
    """Return paper & column geometry matching ``frontend/exam-layout.js:pageSpec``."""
    size = str(paper_size or "a4").strip().lower()
    if size not in {"a4", "a3"}:
        raise FigureLayoutError("纸张规格仅支持 a4 或 a3", code="invalid_paper_size")
    if columns is None:
        col_count = 2 if size == "a3" else 1
    else:
        try:
            col_count = int(columns)
        except (TypeError, ValueError):
            raise FigureLayoutError("栏数仅支持 1 或 2", code="invalid_columns") from None
        if col_count not in {1, 2}:
            raise FigureLayoutError("栏数仅支持 1 或 2", code="invalid_columns")

    if size == "a3" and col_count == 2:
        col_w = 180.0 if seal_line else 184.0
        body_h = 261.0
    elif size == "a3" and col_count == 1:
        col_w = 374.0 if seal_line else 384.0
        body_h = 261.0
    elif size == "a4" and col_count == 2:
        col_w = 80.0 if seal_line else 84.0
        body_h = 261.0
    else:
        col_w = 168.0 if seal_line else 178.0
        body_h = 261.0

    return {
        "paper_size": size,
        "columns": col_count,
        "seal_line": bool(seal_line),
        "col_width_mm": col_w,
        "body_height_mm": body_h,
    }


def parse_width_spec(raw, *, col_width_mm: float = 178.0) -> float | None:
    """Parse strict mm or percentage width specification. Never silently clamps out-of-range values."""
    if raw is None or raw == "":
        return None
    valid_range = {"min_mm": library.FIGURE_WIDTH_MIN_MM, "max_mm": library.FIGURE_WIDTH_MAX_MM}
    if isinstance(raw, bool):
        raise FigureLayoutError(
            f"配图宽度应为 {int(library.FIGURE_WIDTH_MIN_MM)}–{int(library.FIGURE_WIDTH_MAX_MM)}mm 或栏宽百分比",
            code="width_out_of_range",
            details={"valid_range": valid_range},
        )
    if isinstance(raw, (int, float)):
        val = float(raw)
        if not math.isfinite(val) or not library.FIGURE_WIDTH_MIN_MM <= val <= library.FIGURE_WIDTH_MAX_MM:
            raise FigureLayoutError(
                f"配图宽度 {raw} 超出合法范围（{int(library.FIGURE_WIDTH_MIN_MM)}–{int(library.FIGURE_WIDTH_MAX_MM)}mm），未做静默截断。",
                code="width_out_of_range",
                details={"valid_range": valid_range, "received": raw},
            )
        return round(val, 1)
    if not isinstance(raw, str):
        raise FigureLayoutError("配图宽度格式不正确", code="width_out_of_range", details={"valid_range": valid_range})

    text = raw.strip()
    if not text:
        return None
    pct_match = _WIDTH_PCT_RE.fullmatch(text)
    if pct_match:
        pct = float(pct_match.group(1))
        if not math.isfinite(pct) or pct <= 0 or pct > 100:
            raise FigureLayoutError(
                f"配图百分比宽度 {text} 超出合法范围（0%–100%）。",
                code="width_out_of_range",
                details={"valid_range": {**valid_range, "min_pct": 1, "max_pct": 100}, "received": text},
            )
        mm_val = round(float(col_width_mm) * pct / 100.0, 1)
        if not library.FIGURE_WIDTH_MIN_MM <= mm_val <= library.FIGURE_WIDTH_MAX_MM:
            raise FigureLayoutError(
                f"配图宽度 {text} 折合 {mm_val}mm，超出合法范围（{int(library.FIGURE_WIDTH_MIN_MM)}–{int(library.FIGURE_WIDTH_MAX_MM)}mm）。",
                code="width_out_of_range",
                details={"valid_range": valid_range, "received": text, "resolved_mm": mm_val},
            )
        return mm_val

    mm_match = _WIDTH_MM_RE.fullmatch(text)
    if mm_match:
        val = float(mm_match.group(1))
        if not math.isfinite(val) or not library.FIGURE_WIDTH_MIN_MM <= val <= library.FIGURE_WIDTH_MAX_MM:
            raise FigureLayoutError(
                f"配图宽度 {text} 超出合法范围（{int(library.FIGURE_WIDTH_MIN_MM)}–{int(library.FIGURE_WIDTH_MAX_MM)}mm），未做静默截断。",
                code="width_out_of_range",
                details={"valid_range": valid_range, "received": text},
            )
        return round(val, 1)

    raise FigureLayoutError(
        f"无法识别配图宽度“{text}”，请写成如 62mm 或 40%。",
        code="invalid_width_format",
        details={"valid_range": valid_range, "received": text},
    )


def resolve_mode_and_align(
    mode: str | None,
    align: str | None,
    *,
    current_layout: str = "",
    current_align: str = "",
    span_columns: bool = False,
) -> tuple[str, str]:
    """Map CLI/MCP ``mode`` + ``align`` onto canonical backend ``(layout, align)``."""
    cleaned_mode = None if mode is None else str(mode).strip().lower()
    if cleaned_mode is not None and cleaned_mode != "" and cleaned_mode not in FIGURE_MODES:
        raise FigureLayoutError(
            f"配图排法 mode 不支持“{mode}”，合法值：auto、block、wrap、float（或 left/right）。",
            code="invalid_mode",
            details={"valid_modes": sorted(FIGURE_MODES)},
        )

    cleaned_align: str | None = None
    if align is not None:
        raw_align = str(align).strip().lower()
        if raw_align == "":
            cleaned_align = ""
        else:
            try:
                cleaned_align = library.clean_figure_align(raw_align)
            except ValueError as err:
                raise FigureLayoutError(
                    str(err), code="invalid_align", details={"valid_aligns": sorted(library.FIGURE_ALIGNS)}
                ) from err

    if cleaned_mode in {"wrap", "float"}:
        if span_columns:
            raise FigureLayoutError(
                "双栏模式下环绕排法（wrap/float）不允许跨栏，请改用 mode=block 或关闭 span_columns。",
                code="column_conflict",
            )
        if cleaned_align == "center":
            raise FigureLayoutError(
                "环绕排法（wrap/float）仅支持 align=left 或 align=right，不支持 center。", code="invalid_wrap_align"
            )
        if cleaned_align in {"left", "right"}:
            return cleaned_align, ""
        return ("left" if current_layout == "left" else "right"), ""

    if cleaned_mode in {"left", "right"}:
        if span_columns:
            raise FigureLayoutError(
                "双栏模式下环绕排法（left/right）不允许跨栏，请改用 mode=block 或关闭 span_columns。",
                code="column_conflict",
            )
        return cleaned_mode, ""

    if cleaned_mode == "block":
        out_align = cleaned_align if cleaned_align is not None else current_align
        return "block", out_align

    if cleaned_mode == "auto":
        out_align = cleaned_align if cleaned_align is not None else ""
        return "auto", out_align

    if cleaned_mode == "":
        out_align = cleaned_align if cleaned_align is not None else ""
        return "", out_align

    # mode not specified; only align may have been updated
    if cleaned_align is not None:
        if current_layout in {"left", "right"}:
            if cleaned_align in {"left", "right"}:
                if span_columns:
                    raise FigureLayoutError("双栏模式下环绕排法不允许跨栏，请改用 mode=block。", code="column_conflict")
                return cleaned_align, ""
            if cleaned_align == "center":
                raise FigureLayoutError(
                    "当前配图为环绕排法，不能设为 align=center；请先改为 mode=block。", code="invalid_wrap_align"
                )
        return current_layout, cleaned_align

    if span_columns and current_layout in {"left", "right"}:
        raise FigureLayoutError("双栏模式下环绕排法不允许跨栏，请改用 mode=block。", code="column_conflict")
    return current_layout, current_align


def validate_anchor_for_question(stem: str, raw_anchor) -> str:
    """Strictly validate ``--after`` anchor against question stem without mutating stem text."""
    if raw_anchor is None or raw_anchor == "":
        return ""
    try:
        cleaned = library.clean_figure_anchor(raw_anchor)
    except ValueError as err:
        raise FigureLayoutError(str(err), code="invalid_anchor") from err
    if not cleaned:
        return ""
    source = str(stem or "")
    spans = library._protected_stem_spans(source)
    if library._match_stem_anchor_end(source, cleaned, spans) is None:
        candidates = library.stem_anchor_candidates(source, limit=5)
        raise FigureLayoutError(
            f"题干中未找到唯一且安全的锚点文本“{cleaned}”，未修改配图位置。",
            code="anchor_not_found",
            details={"anchor": cleaned, "candidates": candidates},
        )
    return cleaned


def apply_layout_fields_to_figure(
    target: dict, patch: dict, *, stem: str = "", col_width_mm: float = 178.0, strict_anchor: bool = True
) -> bool:
    """Apply validated display/layout metadata fields in place onto one figure dict."""
    before = deepcopy(target)
    is_stem = target.get("slot") == "stem"

    if "width_mm" in patch or "width" in patch:
        raw_w = patch["width_mm"] if "width_mm" in patch else patch["width"]
        width_mm = parse_width_spec(raw_w, col_width_mm=col_width_mm)
        if width_mm is not None:
            target["width_mm"] = width_mm
        else:
            target.pop("width_mm", None)

    if "caption" in patch:
        raw_cap = patch.get("caption")
        try:
            caption = "" if raw_cap is None else library.clean_figure_caption(raw_cap)
        except ValueError as err:
            raise FigureLayoutError(str(err), code="invalid_caption") from err
        if caption:
            target["caption"] = caption
        else:
            target.pop("caption", None)

    if "number" in patch:
        raw_num = patch.get("number")
        try:
            number = "" if raw_num is None else library.clean_figure_number(raw_num)
        except ValueError as err:
            raise FigureLayoutError(str(err), code="invalid_number") from err
        if number:
            target["number"] = number
        else:
            target.pop("number", None)

    has_mode = "mode" in patch or "layout" in patch
    has_align = "align" in patch
    has_anchor = "anchor" in patch or "after" in patch
    has_row = "row_group" in patch or "row" in patch
    has_span = "span_columns" in patch

    if not is_stem:
        if has_mode or has_align or has_anchor or has_row or has_span:
            raise FigureLayoutError(
                f"选项配图（slot={target.get('slot')}）仅支持调整 width_mm / caption / number，不支持题干环绕/锚点/同行排版。",
                code="option_figure_layout_unsupported",
            )
        target.pop("align", None)
        target.pop("anchor", None)
        target.pop("anchor_host", None)
        target.pop("row_group", None)
        target.pop("span_columns", None)
        return target != before

    raw_mode = patch["mode"] if "mode" in patch else patch.get("layout") if "layout" in patch else None
    raw_align = patch.get("align") if has_align else None
    next_span = bool(patch.get("span_columns")) if has_span else bool(target.get("span_columns"))

    next_layout, next_align = resolve_mode_and_align(
        raw_mode if has_mode else None,
        raw_align if has_align else None,
        current_layout=str(target.get("layout") or ""),
        current_align=str(target.get("align") or ""),
        span_columns=next_span,
    )

    if has_span:
        if next_span:
            target["span_columns"] = True
        else:
            target.pop("span_columns", None)

    if next_layout:
        target["layout"] = next_layout
    elif has_mode:
        target.pop("layout", None)

    if next_align and next_layout not in {"left", "right"}:
        target["align"] = next_align
    elif has_align or next_layout in {"left", "right"}:
        target.pop("align", None)

    if has_anchor:
        raw_anchor = patch["anchor"] if "anchor" in patch else patch.get("after")
        if strict_anchor:
            anchor = validate_anchor_for_question(stem, raw_anchor)
        else:
            try:
                anchor = "" if raw_anchor is None else library.clean_figure_anchor(raw_anchor)
            except ValueError as err:
                raise FigureLayoutError(str(err), code="invalid_anchor") from err
        if anchor:
            target["anchor"] = anchor
            target["anchor_host"] = "analysis" if patch.get("anchor_host") == "analysis" else "stem"
        else:
            target.pop("anchor", None)
            target.pop("anchor_host", None)

    if has_row:
        raw_row = patch["row_group"] if "row_group" in patch else patch.get("row")
        try:
            row_group = "" if raw_row is None else library.clean_figure_row_group(raw_row)
        except ValueError as err:
            raise FigureLayoutError(str(err), code="invalid_row_group") from err
        if row_group:
            if target.get("layout") in {"left", "right"}:
                if has_mode:
                    raise FigureLayoutError(
                        "环绕排法（wrap/float）与并列同行（row）互斥，请改用 mode=block 或去掉 --row。",
                        code="row_wrap_conflict",
                    )
                target["layout"] = "block"
            target["row_group"] = row_group
        else:
            target.pop("row_group", None)
    elif target.get("layout") in {"left", "right"}:
        target.pop("row_group", None)

    return target != before


def _page_image_size(paper: Paper, page_idx: int) -> tuple[int, int] | None:
    pages = paper.pages if isinstance(paper.pages, list) else []
    page_info = next((p for p in pages if isinstance(p, dict) and p.get("page_idx") == page_idx), None)
    if page_info:
        w = page_info.get("width")
        h = page_info.get("height")
        if isinstance(w, (int, float)) and isinstance(h, (int, float)) and w > 0 and h > 0:
            return int(w), int(h)
        rel = page_info.get("image") or page_info.get("path")
        if isinstance(rel, str) and rel:
            candidate = Path(rel)
            if not candidate.is_absolute():
                candidate = settings.DATA_ROOT / rel
            if candidate.is_file():
                try:
                    with Image.open(candidate) as img:
                        return int(img.width), int(img.height)
                except OSError:
                    pass
    for fname in (f"page_{page_idx}.png", f"page_{page_idx:03d}.png"):
        fallback = settings.DATA_ROOT / "papers" / str(paper.pk) / "pages" / fname
        if fallback.is_file():
            try:
                with Image.open(fallback) as img:
                    return int(img.width), int(img.height)
            except OSError:
                pass
    return None


def _figure_natural_pixels(question: Question, figure: dict) -> tuple[int, int] | None:
    """Estimate natural cropped pixel dimensions for a figure from page dimensions and bbox."""
    word_asset = figure.get("word_asset")
    if isinstance(word_asset, str) and word_asset:
        asset_path = settings.DATA_ROOT / "papers" / str(question.paper_id) / "word_assets" / word_asset
        if asset_path.is_file():
            try:
                with Image.open(asset_path) as img:
                    return int(img.width), int(img.height)
            except OSError:
                pass

    pieces = [figure, *(figure.get("parts") or [])]
    widths: list[int] = []
    total_h = 0
    for piece in pieces:
        if not isinstance(piece, dict):
            continue
        bbox = piece.get("bbox")
        page_idx = piece.get("page_idx", 0)
        if not isinstance(bbox, list) or len(bbox) != 4:
            continue
        page_size = _page_image_size(question.paper, int(page_idx))
        if not page_size:
            continue
        pw, ph = page_size
        x0, y0, x1, y1 = [float(v) for v in bbox]
        if max(abs(x1), abs(y1)) <= 1000.5:
            crop_w = max(1, round((x1 - x0) / 1000.0 * pw))
            crop_h = max(1, round((y1 - y0) / 1000.0 * ph))
        else:
            crop_w = max(1, round(x1 - x0))
            crop_h = max(1, round(y1 - y0))
        widths.append(crop_w)
        total_h += crop_h
    if widths and total_h > 0:
        return max(widths), total_h
    return None


def estimate_figure_paper_size_mm(
    question: Question, figure: dict, *, col_width_mm: float = 178.0
) -> tuple[float, float, tuple[int, int] | None]:
    """Compute paper (width_mm, height_mm) using the exact same formula as exam-layout.js & library_export.py."""
    nat = _figure_natural_pixels(question, figure)
    chosen_w = library._optional_figure_width_mm(figure)
    if nat is None:
        w_mm = min(chosen_w if chosen_w is not None else 60.0, col_width_mm)
        h_mm = round(w_mm * 0.65, 1)
        return round(w_mm, 1), h_mm, None

    px_w, px_h = nat
    natural_w_mm = px_w * MM_PER_INCH / PREVIEW_FIGURE_DPI
    natural_h_mm = px_h * MM_PER_INCH / PREVIEW_FIGURE_DPI
    # 与 library_export._figure_paper_size / exam-layout.js 一致：没写毫米数时
    # 还要受题库卡片 max-width 300px 宽度上限约束（竖长图仍由页高上限兜底）。
    card_w_mm = 300 * MM_PER_INCH / 96
    target_w_mm = chosen_w if chosen_w is not None else min(natural_w_mm, card_w_mm)
    scale_w = min(target_w_mm, col_width_mm, library.FIGURE_WIDTH_MAX_MM) / max(1e-6, natural_w_mm)
    scale_h = PAGE_HEIGHT_CAP_MM / max(1e-6, natural_h_mm)
    scale = min(scale_w, scale_h)
    return round(natural_w_mm * scale, 1), round(natural_h_mm * scale, 1), nat


def serialize_figure_layout(question: Question) -> dict:
    """Readback payload for CLI ``figure_layout`` and MCP ``get_figure_layout``."""
    stem = str(question.stem or "")
    spans = library._protected_stem_spans(stem)
    items = []
    for idx, fig in enumerate(question.figures or [], start=1):
        if not isinstance(fig, dict):
            continue
        layout = fig.get("layout") if fig.get("layout") in library.FIGURE_LAYOUTS else "auto"
        is_wrap = layout in {"left", "right"}
        mode = "wrap" if is_wrap else layout
        align = layout if is_wrap else (library._optional_figure_align(fig) or "")
        anchor = library._optional_figure_anchor(fig)
        anchor_host = (
            "analysis"
            if (fig.get("anchor_host") == "analysis" and (anchor or fig.get("slot", "stem") == "stem"))
            else ("stem" if anchor else "")
        )
        anchor_matched = bool(anchor and library._match_stem_anchor_end(stem, anchor, spans) is not None)
        eff_w, eff_h, nat = estimate_figure_paper_size_mm(question, fig, col_width_mm=178.0)
        items.append(
            {
                "index": idx,
                "slot": fig.get("slot", "stem"),
                "candidate_key": fig.get("candidate_key") or "",
                "width_mm": library._optional_figure_width_mm(fig),
                "effective_width_mm": eff_w,
                "effective_height_mm": eff_h,
                "natural_size_px": list(nat) if nat else None,
                "layout": layout,
                "mode": mode,
                "align": align,
                "anchor": anchor,
                "anchor_host": anchor_host,
                "anchor_matched": anchor_matched if anchor else None,
                "row_group": library._optional_figure_row_group(fig),
                "number": library._optional_figure_number(fig),
                "caption": library._optional_figure_caption(fig),
                "span_columns": bool(fig.get("span_columns") is True),
            }
        )
    return {
        "question_id": question.pk,
        "number": question.number,
        "paper_id": str(question.paper_id),
        "figures_count": len(items),
        "figures": items,
        "anchor_candidates": library.stem_anchor_candidates(stem, limit=5),
    }


def check_paper_layout(
    paper: Paper,
    *,
    question_ids: list[int] | None = None,
    paper_size: str = "a4",
    columns: int | None = None,
    seal_line: bool = False,
) -> dict:
    """Self-check figure layout across a paper or selected cards (CLI ``layout_check`` / MCP ``check_layout``)."""
    spec = paper_column_spec(paper_size=paper_size, columns=columns, seal_line=seal_line)
    col_w = spec["col_width_mm"]
    body_h = spec["body_height_mm"]
    max_wrap_w = min(col_w * WRAP_MAX_WIDTH_RATIO, max(0.0, col_w - WRAP_MIN_REMAINING_TEXT_MM))

    qs = Question.objects.filter(paper=paper).select_related("paper").order_by("group_id", "number", "id")
    if question_ids is not None:
        qs = qs.filter(pk__in=question_ids)
    questions = list(qs)

    reports = []
    issues_count = 0
    wrap_downgraded_count = 0
    column_conflict_count = 0
    page_break_risk_count = 0

    for question in questions:
        stem = str(question.stem or "")
        spans = library._protected_stem_spans(stem)
        for idx, fig in enumerate(question.figures or [], start=1):
            if not isinstance(fig, dict):
                continue
            slot = fig.get("slot", "stem")
            layout = fig.get("layout") if fig.get("layout") in library.FIGURE_LAYOUTS else "auto"
            is_wrap = layout in {"left", "right"}
            mode = "wrap" if is_wrap else layout
            align = layout if is_wrap else (library._optional_figure_align(fig) or "")
            span_cols = bool(fig.get("span_columns") is True)
            explicit_w = library._optional_figure_width_mm(fig)
            w_mm, h_mm, _nat = estimate_figure_paper_size_mm(question, fig, col_width_mm=col_w)
            raw_w_mm = explicit_w if explicit_w is not None else w_mm
            width_ratio = round(raw_w_mm / max(1e-6, col_w), 3)
            remaining_text_mm = round(max(0.0, col_w - raw_w_mm), 1) if is_wrap else None

            downgrade_reasons = []
            if is_wrap:
                if raw_w_mm > col_w * WRAP_MAX_WIDTH_RATIO + 0.05:
                    downgrade_reasons.append("width_ratio_exceeded")
                if col_w - raw_w_mm < WRAP_MIN_REMAINING_TEXT_MM - 0.05:
                    downgrade_reasons.append("remaining_text_too_narrow")
                if h_mm > WRAP_MAX_HEIGHT_MM + 0.05:
                    downgrade_reasons.append("height_exceeded")
                if max_wrap_w < WRAP_MIN_AVAILABLE_MM:
                    downgrade_reasons.append("column_too_narrow_for_wrap")
            wrap_downgraded = bool(downgrade_reasons)

            column_conflict = bool(spec["columns"] == 2 and is_wrap and (span_cols or raw_w_mm > col_w + 0.05))
            page_break_risk = bool(h_mm > min(PAGE_BREAK_RISK_HEIGHT_MM, body_h * 0.65))

            anchor = library._optional_figure_anchor(fig)
            anchor_unmatched = bool(
                anchor
                and fig.get("anchor_host") != "analysis"
                and library._match_stem_anchor_end(stem, anchor, spans) is None
            )

            suggestions = []
            if column_conflict:
                suggestions.append("A3 双栏下环绕图不可跨栏，建议改 mode=block 或缩小 width 至单栏内")
            if wrap_downgraded:
                safe_w = max(library.FIGURE_WIDTH_MIN_MM, math.floor(max_wrap_w))
                if "height_exceeded" in downgrade_reasons and raw_w_mm <= max_wrap_w:
                    suggestions.append(
                        f"图高 {h_mm}mm 超过环绕上限 {int(WRAP_MAX_HEIGHT_MM)}mm，建议调小 width 或改 mode=block"
                    )
                else:
                    suggestions.append(f"建议将 width 从 {raw_w_mm:g}mm 降到 ≤{int(safe_w)}mm 或改 mode=block")
            if page_break_risk:
                suggestions.append(f"图高 {h_mm}mm 偏大，存在跨页断裂风险，建议适当缩小 width")
            if anchor_unmatched:
                suggestions.append("配图锚点未命中题干原文，请用 figure_layout 查看可用锚点候选后重新指定 --after")

            has_issue = wrap_downgraded or column_conflict or page_break_risk or anchor_unmatched
            if has_issue:
                issues_count += 1
            if wrap_downgraded:
                wrap_downgraded_count += 1
            if column_conflict:
                column_conflict_count += 1
            if page_break_risk:
                page_break_risk_count += 1

            reports.append(
                {
                    "question_id": question.pk,
                    "card_number": question.number,
                    "figure_index": idx,
                    "slot": slot,
                    "mode": mode,
                    "layout": layout,
                    "align": align,
                    "width_mm": raw_w_mm,
                    "height_mm": h_mm,
                    "col_width_mm": col_w,
                    "width_ratio": width_ratio,
                    "remaining_text_mm": remaining_text_mm,
                    "wrap_downgraded": wrap_downgraded,
                    "downgrade_reasons": downgrade_reasons,
                    "page_break_risk": page_break_risk,
                    "column_conflict": column_conflict,
                    "anchor_unmatched": anchor_unmatched,
                    "suggestion": "；".join(suggestions),
                }
            )

    return {
        "paper_id": str(paper.pk),
        "paper_name": paper.display_name,
        **spec,
        "checked_cards": len(questions),
        "checked_figures": len(reports),
        "issues_count": issues_count,
        "wrap_downgraded_count": wrap_downgraded_count,
        "column_conflict_count": column_conflict_count,
        "page_break_risk_count": page_break_risk_count,
        "ok": issues_count == 0,
        "items": reports,
    }


def apply_figure_layout_batch(paper_id, payload: dict, *, actor: tuple[str, str]) -> dict:
    """Apply batch per-card figure layout items with per-item isolation and a single undoable operation."""
    if not isinstance(payload, dict):
        raise FigureLayoutError("请求体应为 JSON 对象", code="invalid_payload")
    raw_items = payload.get("items")
    if not isinstance(raw_items, list) or not raw_items:
        raise FigureLayoutError("items 必须为非空数组", code="invalid_items")
    paper_size = str(payload.get("paper_size") or "a4")
    columns = payload.get("columns")
    seal_line = bool(payload.get("seal_line"))
    spec = paper_column_spec(paper_size=paper_size, columns=columns, seal_line=seal_line)
    col_w = spec["col_width_mm"]

    req_id_raw = payload.get("client_request_id") or str(uuid.uuid4())
    try:
        client_request_id = uuid.UUID(str(req_id_raw))
    except (ValueError, TypeError):
        raise FigureLayoutError("client_request_id 必须是有效的 UUID", code="invalid_request_id") from None

    with transaction.atomic():
        paper = Paper.objects.select_for_update().get(pk=paper_id)
        existing_op = QuestionLayoutOperation.objects.filter(paper=paper, client_request_id=client_request_id).first()
        if existing_op is not None:
            return {
                "paper_id": str(paper.pk),
                "operation_id": str(existing_op.pk),
                "layout_revision": paper.layout_revision,
                "already_applied": True,
                "succeeded": len(existing_op.target_ids or []),
                "failed": 0,
                "results": [],
            }

        all_questions = list(
            Question.objects.select_for_update().filter(paper=paper).order_by("group_id", "number", "id")
        )
        by_id = {q.pk: q for q in all_questions}
        by_number: dict[int, list[Question]] = {}
        for q in all_questions:
            by_number.setdefault(int(q.number), []).append(q)

        before_map: dict[int, dict] = {}
        changed_questions: dict[int, Question] = {}
        results = []

        for entry_idx, item in enumerate(raw_items):
            if not isinstance(item, dict):
                results.append(
                    {"index": entry_idx, "card": None, "ok": False, "code": "invalid_item", "error": "条目必须是对象"}
                )
                continue
            card_ref = item.get("card") if "card" in item else item.get("question_id")
            question = None
            if isinstance(card_ref, int):
                question = by_id.get(card_ref) or (
                    by_number.get(card_ref, [None])[0] if len(by_number.get(card_ref, [])) == 1 else None
                )
            elif isinstance(card_ref, str):
                ref_s = card_ref.strip()
                if ref_s.startswith("#") and ref_s[1:].isdigit():
                    question = by_id.get(int(ref_s[1:]))
                elif ref_s.isdigit():
                    num = int(ref_s)
                    matches = by_number.get(num, [])
                    if len(matches) == 1:
                        question = matches[0]
                    elif len(matches) > 1:
                        results.append(
                            {
                                "index": entry_idx,
                                "card": card_ref,
                                "ok": False,
                                "code": "ambiguous_card",
                                "error": f"卷中有多道第 {num} 题，请改用 #id 指定。",
                            }
                        )
                        continue
            if question is None:
                results.append(
                    {
                        "index": entry_idx,
                        "card": card_ref,
                        "ok": False,
                        "code": "card_not_found",
                        "error": f"找不到题卡 {card_ref}。",
                    }
                )
                continue

            if (
                actor[0] == "ai"
                and PublishedQuestion.objects.filter(
                    question=question, status=PublishedQuestion.Status.PUBLISHED
                ).exists()
            ):
                results.append(
                    {
                        "index": entry_idx,
                        "card": card_ref,
                        "question_id": question.pk,
                        "ok": False,
                        "code": "published_protected",
                        "error": "这道题已入库，AI 助手不能直接修改配图排版。",
                    }
                )
                continue

            fig_patches = item.get("figures")
            if not isinstance(fig_patches, list) or not fig_patches:
                results.append(
                    {
                        "index": entry_idx,
                        "card": card_ref,
                        "question_id": question.pk,
                        "ok": False,
                        "code": "empty_figures_patch",
                        "error": "条目缺少 figures 排版指令数组。",
                    }
                )
                continue

            try:
                working = deepcopy(list(question.figures or []))
                if not working:
                    raise FigureLayoutError("这道题当前没有可调整的配图。", code="no_figures")
                item_changed = False
                for fp in fig_patches:
                    if not isinstance(fp, dict):
                        raise FigureLayoutError("配图排版指令必须是对象。", code="invalid_figure_patch")
                    if "caption" in fp:
                        raise FigureLayoutError(
                            "批量排版接口仅支持版式元数据，不支持修改图下小字（caption 会影响内容哈希）。",
                            code="caption_not_allowed_in_layout_batch",
                        )
                    raw_fig_idx = fp.get("index", 1)
                    if type(raw_fig_idx) is not int or raw_fig_idx < 1 or raw_fig_idx > len(working):
                        raise FigureLayoutError(
                            f"配图序号 {raw_fig_idx} 超出范围（1–{len(working)}）。",
                            code="figure_index_out_of_range",
                            details={"valid_range": [1, len(working)]},
                        )
                    target = working[raw_fig_idx - 1]
                    if apply_layout_fields_to_figure(
                        target, fp, stem=question.stem or "", col_width_mm=col_w, strict_anchor=True
                    ):
                        item_changed = True
                if item_changed:
                    if question.pk not in before_map:
                        before_map[question.pk] = {
                            "id": question.pk,
                            "figures": deepcopy(list(question.figures or [])),
                            "figure_review": deepcopy(question.figure_review),
                        }
                    question.figures = working
                    question.save(update_fields=["figures", "updated_at"])
                    changed_questions[question.pk] = question
                results.append(
                    {
                        "index": entry_idx,
                        "card": card_ref,
                        "question_id": question.pk,
                        "number": question.number,
                        "ok": True,
                        "changed": item_changed,
                    }
                )
            except FigureLayoutError as err:
                results.append(
                    {"index": entry_idx, "card": card_ref, "question_id": question.pk, "ok": False, **err.to_dict()}
                )

        operation_id = None
        if changed_questions:
            paper.layout_revision += 1
            paper.save(update_fields=["layout_revision", "updated_at"])
            changed_list = [changed_questions[qid] for qid in sorted(changed_questions)]
            op = QuestionLayoutOperation.objects.create(
                paper=paper,
                client_request_id=client_request_id,
                request_hash=question_layout.digest(payload),
                kind="figure_layout",
                source_ids=[q.pk for q in changed_list],
                target_ids=[q.pk for q in changed_list],
                before_snapshot={"questions": [before_map[q.pk] for q in changed_list]},
                after_snapshot={
                    "questions": [{"id": q.pk, "figures": deepcopy(list(q.figures or []))} for q in changed_list]
                },
                after_fingerprints={str(q.pk): question_layout.fingerprint(q) for q in changed_list},
                after_layout_revision=paper.layout_revision,
                page_epoch=paper.layout_page_epoch,
                source_epoch=question_layout.source_epoch(paper),
            )
            operation_id = str(op.pk)

    succeeded = sum(1 for r in results if r.get("ok"))
    failed = len(results) - succeeded
    return {
        "paper_id": str(paper.pk),
        "operation_id": operation_id,
        "layout_revision": paper.layout_revision,
        "already_applied": False,
        "succeeded": succeeded,
        "failed": failed,
        "changed_cards": len(changed_questions),
        "results": results,
    }
