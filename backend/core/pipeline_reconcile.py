"""存量题卡规则核查与局部维护（从 core.pipeline 拆出）。

包含 5 条幂等旗标核查（选项槽非选择、两栏小问漏读、图注落框外、几何挂图、题号锚点）
以及教材例题解答尾部本地裁切；由 core.pipeline 原名重导出，保持外部调用与测试 monkeypatch 兼容。
"""

from __future__ import annotations

import re
from collections import defaultdict
from pathlib import Path

from django.db import transaction

from . import figure_policy, qtypes, textnorm
from .models import Paper, Question

SUBITEM_GAP_PREFIX = "这道题的小问从"
_SUBITEM_MARK = re.compile(r"(?m)^\s*[（(]\s*(\d{1,2})\s*[）)]")
_PRINTED_SUBITEM_MARK = re.compile(r"[（(]\s*(\d{1,2})\s*[）)]")
_COLUMN_GAP_POINTS = 140.0
_COLUMN_BAND_PAD = 4.0

_FIGURE_NUMBER = re.compile(r"图\s*(\d+)\s*[-—.．]\s*(\d+)")
_FIGURE_CAPTION_LINE = re.compile(r"^\s*图\s*\d+\s*[-—.．]\s*\d+\s*$")
_CAPTION_GAP_POINTS = 30.0

ANCHOR_MISMATCH_FLAG_PREFIX = "这张卡题号那一行印着「"


def _pipeline():
    from . import pipeline

    return pipeline


def renders_as_choice(question: Question) -> bool:
    """这道题印在卷面上会不会带选项行。口径跟 ``library.final_content`` 一致：
    题型是选择题、或者卡上留着选项文字，任一条成立就算。"""
    return question.question_type in qtypes.CHOICE_TYPES or bool(question.options)


def reconcile_slotted_figure_flags(paper: Paper, dry_run: bool = False) -> int:
    """把「非选择题却把配图挂进了 A~E 选项槽」这条兜底补回存量卡。"""
    pipe = _pipeline()
    changed = 0
    for question in paper.questions.filter(processing_mode="auto", body_mode="text").order_by("id"):
        if pipe._figure_decision_protected(question):
            continue
        if figure_policy.FLAG_SLOTTED_NON_CHOICE in (question.flags or []):
            continue
        if renders_as_choice(question):
            continue
        if not any(str(figure.get("slot") or "stem") in pipe.SLOT_OPTION_KEYS for figure in question.figures or []):
            continue
        question.flags = [*(question.flags or []), figure_policy.FLAG_SLOTTED_NON_CHOICE]
        if question.state in {Question.State.GREEN, Question.State.YELLOW}:
            question.state = Question.State.YELLOW
        if not dry_run:
            pipe._invalidate_approval(question)
            question.save()
        changed += 1
    return changed


def _missing_subitem_numbers(stem: str) -> list[int]:
    """题干里（1）（2）（3）这样的小问，缺了哪几个。只认行首的写法。"""
    marks = [int(value) for value in _SUBITEM_MARK.findall(stem or "")]
    marks = [mark for mark in marks if 1 <= mark <= 20]
    if len(marks) < 2 or marks[0] != 1:
        return []
    return sorted(set(range(1, max(marks) + 1)) - set(marks))


def _page_subitem_marks(page) -> list:
    """这一页上每一个小问编号出现在哪（编号, x, y），单位磅。"""
    found = []
    for block in page.get_text("rawdict").get("blocks", []):
        if block.get("type") != 0:
            continue
        for line in block.get("lines", []):
            chars = [
                (char.get("c", ""), char.get("bbox"))
                for span in line.get("spans", [])
                for char in span.get("chars", [])
            ]
            flat = "".join(char for char, _ in chars)
            for match in _PRINTED_SUBITEM_MARK.finditer(flat):
                value = int(match.group(1))
                if not 1 <= value <= 20:
                    continue
                head, tail = chars[match.start()][1], chars[match.end() - 1][1]
                if head is None or tail is None:
                    continue
                found.append((value, min(head[0], tail[0]), head[1]))
    return found


def _subitem_claimed_elsewhere(question, number, x, y, page_idx, size, others) -> bool:
    """这个编号是不是其实在同一份资料的另一张卡里，只是没并进这一张。"""
    width, height = size
    for other, stem, regions in others:
        if other.pk == question.pk:
            continue
        if number not in [int(value) for value in _SUBITEM_MARK.findall(stem or "")]:
            continue
        for region in regions:
            if region.get("page_idx") != page_idx:
                continue
            bbox = region.get("bbox")
            if not bbox or len(bbox) < 4:
                continue
            if (
                bbox[0] * width / 1000 <= x <= bbox[2] * width / 1000
                and bbox[1] * height / 1000 <= y <= bbox[3] * height / 1000
            ):
                return True
    return False


def _column_lost_numbers(question, missing, printed, mine, page_idx, size, others) -> list[int]:
    """右栏同一高度带里，本卡题干没收下、别的卡也没收下的小问编号。"""
    if not mine:
        return []
    right = max(box[2] for box in mine)
    top = min(box[1] for box in mine) - _COLUMN_BAND_PAD
    bottom = max(box[3] for box in mine) + _COLUMN_BAND_PAD
    mine_numbers = {int(value) for value in _SUBITEM_MARK.findall(question.stem or "")}
    lost = []
    for value, x, y in printed:
        if value in mine_numbers:
            continue
        if not right - 5.0 <= x <= right + _COLUMN_GAP_POINTS:
            continue
        if not top <= y <= bottom:
            continue
        if _subitem_claimed_elsewhere(question, value, x, y, page_idx, size, others):
            continue
        lost.append(value)
    return sorted(set(lost))


def reconcile_subitem_column_flags(paper: Paper, dry_run: bool = False) -> int:
    """把「一题的小问排成两栏、只读到左栏」这条兜底补回存量卡。"""
    pipe = _pipeline()
    source = Path(paper.source_path or "")
    questions = list(paper.questions.filter(processing_mode="auto", body_mode="text").order_by("id"))
    gaps = [(question, _missing_subitem_numbers(question.stem)) for question in questions]
    gaps = [(question, missing) for question, missing in gaps if missing]
    if not source.is_file() or not gaps:
        return 0

    import pymupdf as fitz

    others = [(question, question.stem, question.regions or []) for question in questions]
    printed: dict[int, list] = {}
    changed = 0
    with fitz.open(source) as pdf:
        for question, missing in gaps:
            if pipe._figure_decision_protected(question):
                continue
            if any(str(flag).startswith(SUBITEM_GAP_PREFIX) for flag in (question.flags or [])):
                continue
            regions = question.regions
            if not isinstance(regions, list) or not regions:
                continue
            page_idx = regions[0].get("page_idx")
            if not isinstance(page_idx, int) or not 0 <= page_idx < len(pdf):
                continue
            page = pdf[page_idx]
            width, height = page.rect.width, page.rect.height
            mine = [
                (
                    region["bbox"][0] * width / 1000,
                    region["bbox"][1] * height / 1000,
                    region["bbox"][2] * width / 1000,
                    region["bbox"][3] * height / 1000,
                )
                for region in regions
                if region.get("page_idx") == page_idx
                and isinstance(region.get("bbox"), list)
                and len(region["bbox"]) >= 4
            ]
            if page_idx not in printed:
                printed[page_idx] = _page_subitem_marks(page)
            lost = _column_lost_numbers(question, missing, printed[page_idx], mine, page_idx, (width, height), others)
            if not lost:
                continue
            present = [int(value) for value in _SUBITEM_MARK.findall(question.stem or "")]
            labels = "、".join(f"（{value}）" for value in lost)
            question.flags = [
                *(question.flags or []),
                f"{SUBITEM_GAP_PREFIX}（{present[0]}）跳到（{present[-1]}），{labels}没有读出来；"
                "原书把这一题排成左右两栏，请对照原卷把右栏的小问补上",
            ]
            if question.state in {Question.State.GREEN, Question.State.YELLOW}:
                question.state = Question.State.YELLOW
            if not dry_run:
                pipe._invalidate_approval(question)
                question.save()
            changed += 1
    return changed


def _page_figure_captions(page) -> dict:
    """这一页上每一行「图 N-M」编号的位置，单位磅。"""
    found: dict[str, list] = {}
    for block in page.get_text("dict").get("blocks", []):
        if block.get("type") != 0:
            continue
        for line in block.get("lines", []):
            key = _figure_number_key("".join(span.get("text", "") for span in line.get("spans", [])))
            if key and _FIGURE_CAPTION_LINE.match("".join(span.get("text", "") for span in line.get("spans", []))):
                x0, y0, x1, y1 = line["bbox"]
                found.setdefault(key, []).append((float(x0), float(y0), float(x1), float(y1)))
    return found


def _figure_number_key(text: str) -> str:
    keys = _figure_number_keys(text)
    return keys.pop() if len(keys) == 1 else ""


def _figure_number_keys(text: str) -> set:
    return {f"{int(match.group(1))}-{int(match.group(2))}" for match in _FIGURE_NUMBER.finditer(text or "")}


def _caption_inside(x0: float, y0: float, x1: float, y1: float, box) -> bool:
    cx0, cy0, cx1, cy1 = box
    return cx0 < x1 and x0 < cx1 and cy0 < y1 and y0 < cy1


def _caption_is_cut_out(cuts, captions, number: str) -> bool:
    for page_idx, x0, y0, x1, y1 in cuts:
        for box in captions.get(page_idx, {}).get(number, []):
            if _caption_inside(x0, y0, x1, y1, box):
                return True
    return False


def _caption_owner(cuts, captions, number: str):
    best = None
    for page_idx, x0, _y0, x1, y1 in cuts:
        for box in captions.get(page_idx, {}).get(number, []):
            cx0, cy0, cx1, cy1 = box
            gap = cy0 - y1
            if not -2.0 <= gap <= _CAPTION_GAP_POINTS:
                continue
            if cx1 < x0 - 40 or cx0 > x1 + 40:
                continue
            if best is None or gap < best[0]:
                best = (gap, box)
    return best[1] if best else None


def reconcile_figure_caption_flags(paper: Paper, dry_run: bool = False) -> int:
    """把「题干点名的图号被切在框外」这条兜底补回存量卡。"""
    pipe = _pipeline()
    source = Path(paper.source_path or "")
    if not source.is_file():
        return 0
    if not any(_figure_number_key(question.stem or "") for question in paper.questions.only("id", "stem")):
        return 0

    import pymupdf as fitz

    changed = 0
    with fitz.open(source) as pdf:
        captions: dict[int, dict] = {}
        sizes: dict[int, tuple] = {}
        for question in paper.questions.filter(processing_mode="auto", body_mode="text").order_by("id"):
            if pipe._figure_decision_protected(question):
                continue
            if any(str(flag).startswith(figure_policy.FIGURE_CAPTION_PREFIX) for flag in (question.flags or [])):
                continue
            named = _figure_number_keys(question.stem or "")
            figures = [figure for figure in (question.figures or []) if figure.get("bbox")]
            if not named or not figures:
                continue

            cuts = []
            for figure in figures:
                page_idx = figure.get("page_idx")
                if not isinstance(page_idx, int) or not 0 <= page_idx < len(pdf):
                    continue
                if page_idx not in captions:
                    page = pdf[page_idx]
                    captions[page_idx] = _page_figure_captions(page)
                    sizes[page_idx] = page.rect.width, page.rect.height
                width, height = sizes[page_idx]
                x0, y0, x1, y1 = figure["bbox"]
                cuts.append((page_idx, x0 * width / 1000, y0 * height / 1000, x1 * width / 1000, y1 * height / 1000))
            if not cuts:
                continue

            missing = [
                number
                for number in sorted(named)
                if not _caption_is_cut_out(cuts, captions, number)
                and _caption_owner(cuts, captions, number) is not None
            ]
            if not missing:
                continue

            labels = "、".join(f"图 {number}" for number in missing)
            question.flags = [
                *(question.flags or []),
                f"{figure_policy.FIGURE_CAPTION_PREFIX}（{labels}）；原书把它印在图下方，"
                "被切在框外，请核对，或把配图的框往下拉一点",
            ]
            if len(missing) >= 2 and question.state in {Question.State.GREEN, Question.State.YELLOW}:
                question.state = Question.State.YELLOW
            if not dry_run:
                pipe._invalidate_approval(question)
                question.save()
            changed += 1
    return changed


def trim_book_example_solutions_locally(paper: Paper) -> dict[str, int]:
    """Shorten already-read textbook examples without touching other cards."""
    pipe = _pipeline()
    if paper.material_type != Paper.MaterialType.BOOK:
        raise RuntimeError("只有教材任务需要去除例题解答")
    if paper.questions.filter(state__in=[Question.State.WAITING, Question.State.READING]).exists():
        raise RuntimeError("仍有题卡正在识读；完成后才能本地去除例题解答")
    groups = list(paper.question_groups.order_by("sequence", "id"))
    if not groups:
        raise RuntimeError("这项教材任务没有稳定题组")
    blocks, desired, _notes, _diagnostics = pipe._collect_segmentation_items(
        paper, groups, locate_gaps=False, page_store=pipe.PageStore(paper)
    )
    examples = [
        item
        for item in desired
        if item.get("source_kind") == Question.SourceKind.EXAMPLE
        and isinstance(item.get("segmentation"), dict)
        and item["segmentation"].get("solution_trimmed") is True
    ]
    counts = {"found": len(examples), "trimmed": 0, "unchanged": 0, "protected": 0, "unsafe": 0}
    with transaction.atomic():
        active = list(
            Question.objects.select_for_update()
            .filter(paper=paper, source_kind=Question.SourceKind.EXAMPLE, source_anchor_seq__isnull=False)
            .select_related("group")
            .prefetch_related("publications")
        )
        by_anchor: dict[int, list[Question]] = defaultdict(list)
        for question in active:
            if question.source_anchor_seq is not None:
                by_anchor[question.source_anchor_seq].append(question)
        for item in examples:
            anchor_seq = item.get("source_anchor_seq")
            matches = by_anchor.get(anchor_seq, []) if isinstance(anchor_seq, int) else []
            if len(matches) != 1:
                counts["unsafe"] += 1
                continue
            question = matches[0]
            if pipe._question_range_is_human_protected(question):
                counts["protected"] += 1
                continue
            solution_text_present = pipe._saved_example_solution_text_present(question)
            old_candidate_keys = {
                key
                for candidate in (question.figure_candidates or [])
                if (key := pipe.candidate_key(candidate)) is not None
            }
            new_candidate_keys = {
                key
                for candidate in (item.get("figure_candidates") or [])
                if (key := pipe.candidate_key(candidate)) is not None
            }
            if (
                question.regions == item.get("regions")
                and not solution_text_present
                and old_candidate_keys == new_candidate_keys
            ):
                counts["unchanged"] += 1
                continue
            if not pipe._solution_only_shortening(question, item, blocks):
                counts["unsafe"] += 1
                continue
            pipe._apply_local_solution_shortening(
                question,
                item,
                group=item["group"],
                regions=item["regions"],
                candidates=pipe._label_candidates(item.get("figure_candidates") or []),
            )
            counts["trimmed"] += 1
        if counts["trimmed"]:
            paper = Paper.objects.select_for_update().get(pk=paper.pk)
            paper.notes = [
                *(paper.notes or []),
                f"教材例题：{counts['trimmed']} 张已在本地去除“分析/解答/证明”尾部；沿用已有题干识读，未调用模型。",
            ]
            paper.save(update_fields=["notes", "updated_at"])
    return counts


def reconcile_geometric_figure_flags(paper: Paper, dry_run: bool = False) -> int:
    """把「几何挂图必然带一句请核对」这条约定补回来。"""
    pipe = _pipeline()
    already_flagged = {*pipe.GEOMETRIC_FLAG_BY_SOURCE.values(), figure_policy.FLAG_FIGURE_OUTSIDE_RANGE}
    changed = 0
    for question in paper.questions.filter(processing_mode="auto", body_mode="text").order_by("id"):
        figures = question.figures or []
        if not any(isinstance(figure, dict) and figure.get("source") in pipe.GEOMETRIC_SOURCES for figure in figures):
            continue
        if pipe._figure_decision_protected(question) or set(question.flags or []) & already_flagged:
            continue
        if not figure_policy.figures_outside_own_range(question.regions, figures):
            continue
        question.flags = [
            *[flag for flag in question.flags or [] if flag != figure_policy.FLAG_FIGURE_OUTSIDE_RANGE],
            figure_policy.FLAG_FIGURE_OUTSIDE_RANGE,
        ]
        if question.state in {Question.State.GREEN, Question.State.YELLOW}:
            question.state = Question.State.YELLOW
        if not dry_run:
            pipe._invalidate_approval(question)
            question.save()
        changed += 1
    return changed


def reconcile_anchor_reading_flags(paper: Paper, dry_run: bool = False) -> int:
    """把「卡号那一行的话，识读出来的内容里认不出」这条兜底补回来。"""
    pipe = _pipeline()
    printed_by_seq = {
        block.get("seq"): str(block.get("text") or "")
        for block in pipe._block_dicts(paper)
        if block.get("seq") is not None
    }
    changed = 0
    for question in paper.questions.filter(processing_mode="auto", body_mode="text").order_by("id"):
        printed = printed_by_seq.get(question.source_anchor_seq)
        reading = "".join([question.stem or "", *(question.options or {}).values(), question.analysis or ""])
        if any(str(flag).startswith(ANCHOR_MISMATCH_FLAG_PREFIX) for flag in question.flags or []):
            if not printed or question.approved or question.edited:
                continue
            if textnorm.anchor_reading_mismatch(printed, reading, question.origin or ""):
                continue
            question.flags = [
                flag for flag in (question.flags or []) if not str(flag).startswith(ANCHOR_MISMATCH_FLAG_PREFIX)
            ]
            if question.state in {Question.State.GREEN, Question.State.YELLOW}:
                question.state = Question.State.YELLOW if question.flags else Question.State.GREEN
            if not dry_run:
                question.save()
            changed += 1
            continue
        if pipe._figure_decision_protected(question):
            continue
        if not printed:
            continue
        probe = textnorm.anchor_reading_mismatch(printed, reading, question.origin or "")
        if not probe:
            continue
        question.flags = [
            *(question.flags or []),
            (
                f"这张卡题号那一行印着「{probe}…」，但识读出来的内容里认不出这句话，"
                "卡上可能是另一道题；请对照原书确认这张卡的范围和内容"
            ),
        ]
        if question.state in {Question.State.GREEN, Question.State.YELLOW}:
            question.state = Question.State.YELLOW
        if not dry_run:
            pipe._invalidate_approval(question)
            question.save()
        changed += 1
    return changed
