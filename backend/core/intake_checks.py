"""Local evidence checks for the whole-page intake path. Never call a model here."""

from __future__ import annotations

import re

from . import qtypes, segment, textnorm

LINE_PROMPT = """只抄录裁图中的印刷公式和文字。保留原有顺序、变量、上下标与不等号，忽略手写演算。
不要解题或猜测，无法辨认用问号。返回一个 JSON 对象，text 为逐字转录的 LaTeX 字符串。"""


def assign_grid(card, blocks):
    """A two-by-two image choice needs aligned rows and supporting printed labels."""
    figures = card.get("figures") or []
    if len(figures) != 4 or card.get("options") or card.get("question_type") not in qtypes.CHOICE_TYPES:
        return False
    page = figures[0]["page_idx"]
    if any(f["page_idx"] != page or f.get("slot") != "stem" for f in figures):
        return False
    ordered = sorted(figures, key=lambda f: f["bbox"][1])
    rows = [sorted(ordered[i : i + 2], key=lambda f: f["bbox"][0]) for i in (0, 2)]
    for row in rows:
        left, right = (f["bbox"] for f in row)
        if left[2] > right[0] or min(left[3], right[3]) - max(left[1], right[1]) < 0.6 * max(
            left[3] - left[1], right[3] - right[1]
        ):
            return False
    for top, bottom in zip(*rows):
        a, b = top["bbox"], bottom["bbox"]
        if a[3] > b[1] + 5 or abs(a[0] - b[0]) > 35:
            return False
    grid = rows[0] + rows[1]
    supported = set()
    for block in blocks:
        if block.get("page_idx") != page or not block.get("bbox"):
            continue
        label = re.fullmatch(r"\s*([A-DＡ-Ｄ])\s*[.．、:：)）]?\s*", block.get("text") or "")
        if not label:
            continue
        x, y, r, b = block["bbox"]
        for key, fig in zip("ABCD", grid):
            left, top, _, end = fig["bbox"]
            if -12 <= left - r <= 45 and top <= (y + b) / 2 <= end:
                if label[1].translate(str.maketrans("ＡＢＣＤ", "ABCD")) != key:
                    return False
                supported.add(key)
    if len(supported) < 2:
        return False
    for key, fig in zip("ABCD", grid):
        fig["slot"] = key
    card["figures"] = grid
    card["_grid_bound"] = True
    return True


def math_spots(card, blocks):
    """Only localize short, checkable symbol conflicts inside a matched print line."""
    if not blocks or not card.get("stem"):
        return []
    ids = set(card.get("_block_ids") or ())
    local = [
        b
        for b in blocks
        if b.get("text")
        and b.get("bbox")
        and (b["seq"] in ids or segment.center_in_regions(b["page_idx"], b["bbox"], card["regions"]))
    ]
    witness = "\n".join(b["text"] for b in local)
    if not witness:
        return []
    found = []
    for spot in textnorm.witness_objections(card, witness):
        before = spot["before"]
        values = (spot["reading"], spot["mineru"])
        if not (
            before.endswith(("^", "_"))
            and all(re.fullmatch(r"[0-9A-Za-z]{1,2}", s) for s in values)
            or all(s in ("≤", "≥", "<", ">", "=", "+", "-") for s in values)
        ):
            continue
        box = textnorm.spot_block(spot, local)
        if box and textnorm.spot_place(card["stem"], card.get("options"), spot):
            found.append(dict(spot, **box, n=len(found) + 1))
    return found


def line_regions(spots):
    regions = []
    for spot in spots:
        region = {k: spot[k] for k in ("page_idx", "bbox")}
        if region not in regions:
            regions.append(region)
    return regions[:4]


def confirm_symbols(card, transcript):
    """Change only a localized symbol supported by both the crop and OCR."""
    key = textnorm.witness_key(transcript)
    changes = []
    regions = line_regions(card["_math_spots"])
    original = textnorm.witness_key(textnorm.reading_witness_text(card))
    for spot in card["_math_spots"]:
        if {"page_idx": spot["page_idx"], "bbox": spot["bbox"]} not in regions:
            continue
        before, after = spot["before"], spot["after"]
        old, new = spot["reading"], spot["mineru"]
        if (
            not before
            or not after
            or original.count(before + old + after) != 1
            or key.count(before + new + after) != 1
            or before + old + after in key
        ):
            continue
        place = textnorm.spot_place(card["stem"], card.get("options"), spot)
        if not place:
            continue
        field, start, end = place
        target = card if field == "stem" else card["options"]
        if target[field][start:end] == old and len(old) == len(new):
            changes.append((target, field, start, end, new))
    for target, field, start, end, new in changes:
        target[field] = target[field][:start] + new + target[field][end:]
    return len(changes)


def order_columns(rows, notes):
    """Reconcile independently read columns only for one uninterrupted number sequence."""
    if len(rows) < 3:
        return
    numbers = [c["number"] for c in rows]
    if sorted(numbers) != list(range(min(numbers), max(numbers) + 1)):
        return
    if any(c.get("continued") and c["number"] != min(numbers) for c in rows):
        return
    ordered = sorted(rows, key=lambda c: c["number"])
    if any(a["regions"][0]["bbox"][0] > b["regions"][0]["bbox"][0] + 200 for a, b in zip(ordered, ordered[1:])):
        return
    if numbers != sorted(numbers):
        rows[:] = ordered
        notes.append("分栏识读的结果已按连续题号排列，请核对。")
    # A repeated, abbreviated heading on the right may have a made-up numeral.
    # Only propagate a section when its printed question count supports the span.
    for i, c in enumerate(rows):
        title = c.get("section", "")
        match = re.search(r"([一二三四五六七八九十]+)[、.．]\s*(解答题|填空题|选择题).*?共\s*(\d+)\s*小题", title)
        if not match or (i and title == rows[i - 1].get("section")):
            continue
        for row in rows[i + 1 : i + int(match[3])]:
            if re.fullmatch(r"[一二三四五六七八九十]+[、.．]\s*" + match[2], row.get("section", "")):
                row["section"] = title
