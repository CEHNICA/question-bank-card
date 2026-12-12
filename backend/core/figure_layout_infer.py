"""Deterministic layout & external-caption inference for stem figures.

Pure geometry + text matching (zero network/LLM calls). Operates only on
display metadata (``row_group``, ``anchor``, ``anchor_host``) and strictly
external subfigure captions (``caption`` + transient ``caption_top_y`` crop
ceiling). Never overwrites explicit human metadata and never merges distinct
figure crops into one bitmap.
"""

from __future__ import annotations

import re
from copy import deepcopy

from . import library

_SUBFIGURE_CAPTION_RE = re.compile(
    r"^(?:"
    r"图\s*(?:"
    r"(?:[1-9]|10)(?:\s*[a-hA-H甲乙丙丁]|\s*[（(]\s*[a-hA-H1-9甲乙丙丁]\s*[)）])?"
    r"|[甲乙丙丁戊己庚辛壬癸]"
    r"|[①②③④⑤⑥⑦⑧⑨⑩]"
    r"|[ⅠⅡⅢⅣⅤⅥ]"
    r"|[（(]\s*(?:[1-9]|10|[a-hA-H]|[甲乙丙丁戊己庚辛]|[ⅠⅡⅢⅣⅤⅥ])\s*[)）]"
    r"|[a-hA-H]"
    r")"
    r"|[甲乙丙丁戊己庚辛壬癸]"
    r"|[①②③④⑤⑥⑦⑧⑨⑩]"
    r"|[（(]\s*(?:[1-9]|10|[a-hA-H]|[甲乙丙丁戊己庚辛])\s*[)）]"
    r"|[a-hA-H]"
    r")$"
)
_QUESTION_REF_RE = re.compile(r"第\s*\d+\s*题|题图|^\s*\d+\s*[.．、]")
_SENTENCE_SPLIT_RE = re.compile(r"(?<=[。！？；：.!?;:])\s*")


def _valid_box(raw) -> tuple[float, float, float, float] | None:
    if not isinstance(raw, (list, tuple)) or len(raw) != 4:
        return None
    try:
        x0, y0, x1, y1 = (float(v) for v in raw)
    except (TypeError, ValueError):
        return None
    if x1 <= x0 or y1 <= y0:
        return None
    return (x0, y0, x1, y1)


def is_subfigure_caption_text(text: str) -> bool:
    """Return True only for short, unambiguous subfigure labels (甲/乙/丙/丁, 图①, (a)…)."""
    cleaned = re.sub(r"[\r\n\t]+", " ", str(text or "")).strip()
    if not cleaned or len(cleaned) > 10:
        return False
    if _QUESTION_REF_RE.search(cleaned):
        return False
    return bool(_SUBFIGURE_CAPTION_RE.fullmatch(cleaned))


def _y_overlap_ratio(a: tuple[float, float, float, float], b: tuple[float, float, float, float]) -> float:
    overlap = min(a[3], b[3]) - max(a[1], b[1])
    if overlap <= 0:
        return 0.0
    min_h = min(a[3] - a[1], b[3] - b[1])
    return overlap / min_h if min_h > 0 else 0.0


def _centers_aligned_y(a: tuple[float, float, float, float], b: tuple[float, float, float, float]) -> bool:
    ah = a[3] - a[1]
    bh = b[3] - b[1]
    ay_mid = (a[1] + a[3]) / 2.0
    by_mid = (b[1] + b[3]) / 2.0
    return abs(ay_mid - by_mid) <= 0.35 * max(ah, bh)


def infer_external_captions(figures: list[dict], blocks: list[dict] | None) -> list[dict]:
    """Bind strictly external subfigure label blocks below stem figures to ``caption``.

    A caption block whose top edge falls inside the figure crop is ignored to avoid
    rendering duplicate captions (one baked into the image, one as text below it).
    """
    result = [deepcopy(fig) for fig in (figures or [])]
    if not result or not blocks:
        return result

    caption_blocks: list[dict] = []
    for idx, block in enumerate(blocks):
        if not isinstance(block, dict):
            continue
        btype = str(block.get("type") or "")
        if btype not in {"text", "image_caption", "caption"}:
            continue
        box = _valid_box(block.get("bbox"))
        page_idx = block.get("page_idx")
        if box is None or not isinstance(page_idx, int):
            continue
        if (box[3] - box[1]) > 48:
            continue
        text = re.sub(r"[\r\n\t]+", " ", str(block.get("text") or "")).strip()
        if not is_subfigure_caption_text(text):
            continue
        caption_blocks.append({"id": idx, "page_idx": page_idx, "bbox": box, "text": text})

    if not caption_blocks:
        return result

    stem_boxes: list[tuple[int, int, tuple[float, float, float, float]]] = []
    for f_idx, fig in enumerate(result):
        if not isinstance(fig, dict) or fig.get("slot") != "stem":
            continue
        box = _valid_box(fig.get("bbox"))
        page_idx = fig.get("page_idx")
        if box is None or not isinstance(page_idx, int):
            continue
        stem_boxes.append((f_idx, page_idx, box))

    # Assign each caption block to its single best horizontally aligned stem figure above it.
    best_for_figure: dict[int, tuple[float, dict]] = {}
    for cap in caption_blocks:
        cx0, cy0, cx1, cy1 = cap["bbox"]
        c_mid = (cx0 + cx1) / 2.0
        c_width = cx1 - cx0
        best_fig: tuple[float, int] | None = None
        for f_idx, f_page, (fx0, _fy0, fx1, fy1) in stem_boxes:
            if f_page != cap["page_idx"]:
                continue
            gap_y = cy0 - fy1
            # Strictly below the figure crop (with tiny -4 tolerance for rounding, never inside).
            if gap_y < -4.0 or gap_y > 42.0:
                continue
            if not (fx0 - 15.0 <= c_mid <= fx1 + 15.0):
                continue
            if c_width > (fx1 - fx0) + 45.0:
                continue
            f_mid = (fx0 + fx1) / 2.0
            score = abs(c_mid - f_mid) + max(0.0, gap_y) * 1.5
            if best_fig is None or score < best_fig[0]:
                best_fig = (score, f_idx)
        if best_fig is None:
            continue
        score, f_idx = best_fig
        existing = best_for_figure.get(f_idx)
        if existing is None or score < existing[0]:
            best_for_figure[f_idx] = (score, cap)

    for f_idx, (_, cap) in best_for_figure.items():
        fig = result[f_idx]
        if library._optional_figure_caption(fig):
            continue
        try:
            cleaned = library.clean_figure_caption(cap["text"])
        except ValueError:
            continue
        if cleaned:
            fig["caption"] = cleaned
            fig["caption_top_y"] = round(cap["bbox"][1], 1)

    return result


def _has_separating_text_block(
    left_box: tuple[float, float, float, float],
    right_box: tuple[float, float, float, float],
    page_idx: int,
    blocks: list[dict] | None,
) -> bool:
    if not blocks:
        return False
    band_top = min(left_box[1], right_box[1])
    band_bottom = max(left_box[3], right_box[3])
    gap_left = left_box[2]
    gap_right = right_box[0]
    if gap_right - gap_left < 20:
        return False
    for block in blocks:
        if not isinstance(block, dict) or block.get("page_idx") != page_idx:
            continue
        if str(block.get("type") or "") != "text":
            continue
        text = str(block.get("text") or "").strip()
        if not text or is_subfigure_caption_text(text):
            continue
        box = _valid_box(block.get("bbox"))
        if box is None:
            continue
        if (box[2] - box[0]) <= 40:
            continue
        bx_mid = (box[0] + box[2]) / 2.0
        if gap_left - 5 <= bx_mid <= gap_right + 5:
            overlap = min(box[3], band_bottom) - max(box[1], band_top)
            if overlap > 0 and overlap / max(1.0, min(box[3] - box[1], band_bottom - band_top)) >= 0.3:
                return True
    return False


def _crosses_column_split(
    left_box: tuple[float, float, float, float],
    right_box: tuple[float, float, float, float],
    splits: list[float] | None,
) -> bool:
    if not splits:
        return False
    return any(left_box[2] <= split_x + 10 and right_box[0] >= split_x - 10 for split_x in splits)


def infer_row_groups(
    figures: list[dict], blocks: list[dict] | None = None, page_splits: dict[int, list[float]] | None = None
) -> list[dict]:
    """Detect horizontal same-row stem figures from source ``bbox`` geometry.

    Assigns shared ``row_group`` tags (``r1``, ``r2``, …) and orders each row's
    members left-to-right by ``x0``. Existing manual ``row_group`` tags and
    explicit ``left``/``right`` floated figures are preserved untouched.
    """
    result = [deepcopy(fig) for fig in (figures or [])]
    if len(result) < 2:
        return result

    eligible_by_page: dict[int, list[tuple[int, tuple[float, float, float, float]]]] = {}
    used_tags = {library._optional_figure_row_group(f) for f in result if isinstance(f, dict)}
    for idx, fig in enumerate(result):
        if not isinstance(fig, dict) or fig.get("slot") != "stem":
            continue
        if fig.get("parts") or fig.get("layout") in {"left", "right"}:
            continue
        if library._optional_figure_row_group(fig):
            continue
        box = _valid_box(fig.get("bbox"))
        page_idx = fig.get("page_idx")
        if box is None or not isinstance(page_idx, int):
            continue
        eligible_by_page.setdefault(page_idx, []).append((idx, box))

    next_tag_num = 1

    def _alloc_tag() -> str:
        nonlocal next_tag_num
        while f"r{next_tag_num}" in used_tags:
            next_tag_num += 1
        tag = f"r{next_tag_num}"
        used_tags.add(tag)
        next_tag_num += 1
        return tag

    row_reorder: dict[int, int] = {}
    for page_idx, entries in eligible_by_page.items():
        if len(entries) < 2:
            continue
        splits = (page_splits or {}).get(page_idx)
        # Cluster into horizontal rows: sort by vertical center then x0.
        ordered = sorted(entries, key=lambda item: ((item[1][1] + item[1][3]) / 2.0, item[1][0]))
        rows: list[list[tuple[int, tuple[float, float, float, float]]]] = []
        for entry in ordered:
            _, box = entry
            placed = False
            for row in rows:
                if any(
                    _y_overlap_ratio(box, other_box) >= 0.40 or _centers_aligned_y(box, other_box)
                    for _, other_box in row
                ):
                    row.append(entry)
                    placed = True
                    break
            if not placed:
                rows.append([entry])

        for row in rows:
            if len(row) < 2:
                continue
            by_x = sorted(row, key=lambda item: item[1][0])
            # Split horizontally whenever two adjacent items overlap in X, cross a
            # column gutter, or have a real prose block sitting between them.
            segments: list[list[tuple[int, tuple[float, float, float, float]]]] = [[by_x[0]]]
            for item in by_x[1:]:
                prev_box = segments[-1][-1][1]
                curr_box = item[1]
                disjoint_x = prev_box[2] <= curr_box[0] + 18.0
                blocked = (
                    not disjoint_x
                    or _crosses_column_split(prev_box, curr_box, splits)
                    or _has_separating_text_block(prev_box, curr_box, page_idx, blocks)
                )
                if blocked:
                    segments.append([item])
                else:
                    segments[-1].append(item)

            for seg in segments:
                if not (2 <= len(seg) <= 6):
                    continue
                tag = _alloc_tag()
                indices = [idx for idx, _ in seg]
                for idx in indices:
                    result[idx]["row_group"] = tag
                # Keep members in left-to-right order at their original slot positions.
                positions = sorted(indices)
                if positions != indices:
                    for pos, src_idx in zip(positions, indices):
                        row_reorder[pos] = src_idx

    if row_reorder:
        snapshot = list(result)
        for pos, src_idx in row_reorder.items():
            result[pos] = snapshot[src_idx]

    return result


def _candidate_tail_anchors(block_text: str) -> list[str]:
    text = re.sub(r"[\r\n\t]+", " ", str(block_text or "")).strip()
    if not text:
        return []
    candidates: list[str] = []

    def _push(val: str) -> None:
        val = val.strip()
        if len(val) >= 4 and len(val) <= 80 and val not in candidates:
            candidates.append(val)

    sentences = [part.strip() for part in _SENTENCE_SPLIT_RE.split(text) if part.strip()]
    if sentences:
        last = sentences[-1]
        _push(last)
        clauses = [part.strip() for part in re.split(r"[，,、……]+|\.{3,}", last) if part.strip()]
        if clauses:
            _push(clauses[-1])
        for width in (24, 16, 12, 10, 8):
            if len(last) > width:
                _push(last[-width:])
    if len(text) > 28:
        _push(text[-28:])
    _push(text[-60:] if len(text) > 60 else text)
    return candidates


def infer_stem_anchors(stem: str, figures: list[dict], blocks: list[dict] | None) -> list[dict]:
    """Infer mid-stem ``anchor`` text for figures sandwiched between text blocks.

    Guards against:
    - Left-text / right-figure side-by-side layouts (strong Y-overlap with left prose).
    - Choice questions where text below the figure is only A/B/C/D options (not in ``stem``).
    - Ambiguous anchors or cut points inside formulas/tables.
    """
    result = [deepcopy(fig) for fig in (figures or [])]
    source = str(stem or "")
    if not source.strip() or not result or not blocks:
        return result

    fig_boxes_by_page: dict[int, list[tuple[float, float, float, float]]] = {}
    for fig in result:
        if isinstance(fig, dict) and isinstance(fig.get("page_idx"), int):
            box = _valid_box(fig.get("bbox"))
            if box is not None:
                fig_boxes_by_page.setdefault(fig["page_idx"], []).append(box)

    prose_blocks: list[dict] = []
    for order, block in enumerate(blocks):
        if not isinstance(block, dict):
            continue
        if str(block.get("type") or "") not in {"text", "title"}:
            continue
        page_idx = block.get("page_idx")
        box = _valid_box(block.get("bbox"))
        if box is None or not isinstance(page_idx, int):
            continue
        text = str(block.get("text") or "").strip()
        if not text or is_subfigure_caption_text(text):
            continue
        # Skip text that sits wholly inside a figure crop.
        cx, cy = (box[0] + box[2]) / 2.0, (box[1] + box[3]) / 2.0
        if any(fx0 <= cx <= fx1 and fy0 <= cy <= fy1 for fx0, fy0, fx1, fy1 in fig_boxes_by_page.get(page_idx, ())):
            continue
        prose_blocks.append({"page_idx": page_idx, "bbox": box, "text": text, "seq": int(block.get("seq", order))})

    if len(prose_blocks) < 2:
        return result

    # Group eligible stem figures into units (each row_group is one unit).
    units: list[dict] = []
    group_units: dict[str, dict] = {}
    for idx, fig in enumerate(result):
        if not isinstance(fig, dict) or fig.get("slot") != "stem":
            continue
        if fig.get("parts") or fig.get("layout") in {"left", "right"}:
            continue
        if library._optional_figure_anchor(fig):
            continue
        page_idx = fig.get("page_idx")
        box = _valid_box(fig.get("bbox"))
        if box is None or not isinstance(page_idx, int):
            continue
        tag = library._optional_figure_row_group(fig)
        if tag and tag in group_units and group_units[tag]["page_idx"] == page_idx:
            unit = group_units[tag]
            unit["members"].append(idx)
            ux0, uy0, ux1, uy1 = unit["bbox"]
            unit["bbox"] = (min(ux0, box[0]), min(uy0, box[1]), max(ux1, box[2]), max(uy1, box[3]))
        else:
            unit = {"page_idx": page_idx, "bbox": box, "members": [idx]}
            units.append(unit)
            if tag:
                group_units[tag] = unit

    spans = library._protected_stem_spans(source)
    for unit in units:
        page_idx = unit["page_idx"]
        ux0, uy0, ux1, uy1 = unit["bbox"]
        # Side-by-side detection: if prose sits to the left or right in the same Y band,
        # do not split mid-paragraph; for a single figure with default/unset layout, preserve
        # its original side-by-side float ("right" or "left") for screen & workbench views.
        prose_on_left = any(
            b["page_idx"] == page_idx
            and b["bbox"][2] <= ux0 + 25.0
            and b["bbox"][0] < ux0 - 30.0
            and _y_overlap_ratio(b["bbox"], unit["bbox"]) >= 0.40
            for b in prose_blocks
        )
        prose_on_right = (not prose_on_left) and any(
            b["page_idx"] == page_idx
            and b["bbox"][0] >= ux1 - 25.0
            and b["bbox"][2] > ux1 + 30.0
            and _y_overlap_ratio(b["bbox"], unit["bbox"]) >= 0.40
            for b in prose_blocks
        )
        if prose_on_left or prose_on_right:
            if len(unit["members"]) == 1:
                member = result[unit["members"][0]]
                existing_layout = str(member.get("layout") or "").strip()
                if existing_layout in {"", "auto"}:
                    member["layout"] = "right" if prose_on_left else "left"
            continue

        below = [
            b
            for b in prose_blocks
            if b["page_idx"] > page_idx or (b["page_idx"] == page_idx and b["bbox"][1] >= uy1 - 12.0)
        ]
        if not below:
            continue

        above = [
            b
            for b in prose_blocks
            if b["page_idx"] == page_idx
            and b["bbox"][3] <= uy0 + 18.0
            and ((b["bbox"][2] - b["bbox"][0]) >= 300.0 or (b["bbox"][0] < ux1 + 80.0 and b["bbox"][2] > ux0 - 80.0))
        ]
        if not above:
            above = [b for b in prose_blocks if b["page_idx"] < page_idx]
        if not above:
            continue

        preceding = max(above, key=lambda b: (b["page_idx"], b["bbox"][3], b["seq"]))
        matched_anchor = ""
        for candidate in _candidate_tail_anchors(preceding["text"]):
            cut = library._match_stem_anchor_end(source, candidate, spans)
            if cut is None:
                continue
            remaining = re.sub(r"\s+", "", source[cut:])
            if len(remaining) < 6:
                continue
            # Store the exact substring from stem (never slicing inside a $...$ math span).
            chosen = _trim_anchor_window(source, candidate, cut, spans)
            if chosen and library._match_stem_anchor_end(source, chosen, spans) == cut:
                try:
                    matched_anchor = library.clean_figure_anchor(chosen)
                except ValueError:
                    matched_anchor = ""
                if matched_anchor:
                    break
        if matched_anchor:
            for member_idx in unit["members"]:
                result[member_idx]["anchor"] = matched_anchor
                result[member_idx]["anchor_host"] = "stem"

    return result


def _adjust_start_outside_spans(source: str, start: int, cut: int, spans: list[tuple[int, int]]) -> int:
    """Never start an anchor substring strictly inside a protected LaTeX/table span."""
    pos = max(0, min(start, cut))
    for s0, s1 in spans:
        if s0 < pos < s1:
            # Prefer starting cleanly after the math span if the remainder is still unique and meaningful.
            after_tail = source[s1:cut].strip()
            if len(after_tail) >= 4 and library._match_stem_anchor_end(source, after_tail, spans) == cut:
                return s1
            # Otherwise expand left to include the entire math span intact (balanced $...$).
            return s0
    return pos


def infer_text_top_ceilings(figures: list[dict], blocks: list[dict] | None) -> list[dict]:
    """Record ``text_bottom_y`` when a text block sits right above a stem figure.

    Prevents ``imaging.crop_figure`` from expanding upward past tall thin diagram
    features and swallowing the preceding question text line.
    """
    result = [deepcopy(fig) for fig in (figures or [])]
    if not result or not blocks:
        return result

    text_boxes: list[tuple[int, tuple[float, float, float, float]]] = []
    for block in blocks:
        if not isinstance(block, dict):
            continue
        if str(block.get("type") or "") not in {"text", "title", "heading"}:
            continue
        box = _valid_box(block.get("bbox"))
        page_idx = block.get("page_idx")
        if box is None or not isinstance(page_idx, int):
            continue
        if not str(block.get("text") or "").strip():
            continue
        text_boxes.append((page_idx, box))

    if not text_boxes:
        return result

    for fig in result:
        if not isinstance(fig, dict) or fig.get("slot") != "stem":
            continue
        if fig.get("text_bottom_y") is not None:
            continue
        fbox = _valid_box(fig.get("bbox"))
        fpage = fig.get("page_idx")
        if fbox is None or not isinstance(fpage, int):
            continue
        fx0, fy0, fx1, _fy1 = fbox
        best_ty1: float | None = None
        for tpage, (tx0, _ty0, tx1, ty1) in text_boxes:
            if tpage != fpage:
                continue
            # Strictly above (allowing tiny 6/1000 rounding touch) and within 50/1000 vertical distance.
            gap = fy0 - ty1
            if gap < -6.0 or gap > 50.0:
                continue
            if tx1 < fx0 - 20.0 or tx0 > fx1 + 20.0:
                continue
            if best_ty1 is None or ty1 > best_ty1:
                best_ty1 = ty1
        if best_ty1 is not None:
            fig["text_bottom_y"] = round(best_ty1, 2)

    return result


def _trim_anchor_window(source: str, candidate: str, cut: int, spans: list[tuple[int, int]]) -> str:
    slice_start = _adjust_start_outside_spans(source, max(0, cut - min(len(candidate) + 4, 60)), cut, spans)
    exact_window = source[slice_start:cut]
    chosen = exact_window.strip()
    for sep in ("\n", "。", "！", "？", "；"):
        sep_pos = exact_window.rfind(sep, 0, max(0, len(exact_window) - 4))
        if sep_pos >= 0:
            abs_pos = _adjust_start_outside_spans(source, slice_start + sep_pos + 1, cut, spans)
            tail = source[abs_pos:cut].strip()
            if len(tail) >= 4 and library._match_stem_anchor_end(source, tail, spans) == cut:
                chosen = tail
                break
    return chosen


def enrich_stem_figure_layout(
    stem: str,
    figures: list[dict],
    blocks: list[dict] | None = None,
    *,
    page_splits: dict[int, list[float]] | None = None,
) -> list[dict]:
    """Run external-caption binding, top-text crop guards, row-group clustering, and mid-stem anchor inference."""
    if not figures:
        return list(figures or [])
    enriched = infer_external_captions(figures, blocks)
    enriched = infer_text_top_ceilings(enriched, blocks)
    enriched = infer_row_groups(enriched, blocks=blocks, page_splits=page_splits)
    enriched = infer_stem_anchors(stem, enriched, blocks=blocks)
    return enriched
