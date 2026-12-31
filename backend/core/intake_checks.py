"""Local evidence checks for the whole-page intake path. Never call a model here."""

from __future__ import annotations

import json
import re

from PIL import Image, ImageDraw, ImageFilter, ImageOps

from . import figure_ink, figure_policy, imaging, qtypes, segment, textnorm

LINE_PROMPT = """若原行下方有放大细节，它们是原行的分子，核对上标，不重复抄写。只抄录裁图中的印刷公式和文字。保留原有顺序、变量、上下标与不等号，忽略手写演算。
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
        place = textnorm.spot_place(card["stem"], card.get("options") or {}, spot)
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


INK_CHECK = "按图片输入顺序从 1 起逐幅检查试卷裁图。只判定是否有印刷插图，不解题。印刷的坐标轴、图形、线条、表格或图像即使有手写覆盖也标 P。若全部图形均是学生徒手草稿或演算，没有任何印刷图形，纯手写标 H，仅夹杂少量印刷选项字母或正文公式标 T。仅印刷文字也标 T。有疑问标 U。只返回 JSON 对象，键是连续图片编号，值是 P、H、T 或 U。"
PRINT_CHECK = "逐图检查是否存在原题印刷插图。印刷几何图、示意图、图表、坐标轴、照片、规则线条（即使被笔迹涂改）都回答 Y。注意判断线条是否徒手画出，若只有手绘图形、手写文字或印刷选项、正文、公式，且确定没有印刷插图，则回答 N。印刷文字与印刷插图要区分。无法确认回答 U。仅输出 JSON 对象，键是输入顺序从 1 开始的连续编号，值是 Y、N 或 U。"
MAX_INK_IMAGES = 14


def unassigned_images(cards, blocks):
    """Inspect only unclaimed candidates in text questions without illustration cues. Never withdraw a selected figure."""
    if not figure_ink.auto_exclude_enabled():
        return []
    claimed = [fig for card in cards for fig in card.get("figures", [])]
    images = [
        b
        for b in blocks
        if b["type"] == "image" and b.get("bbox") and not segment.figure_in_regions(b["page_idx"], b["bbox"], claimed)
    ]
    pending = {}
    for card in cards:
        options = card.get("options") or {}
        choice = card.get("question_type") in qtypes.CHOICE_TYPES and set("ABCD").issubset(options)
        written = card.get("question_type") == "free_response" and not options
        if (
            not (choice or written)
            or card.get("figures")
            or not card.get("stem")
            or "无法辨认" in card["stem"]
            or re.search("如图|图示|下图|图象|图像|附表|见表", card["stem"])
            or any(not text.strip() or "无法辨认" in text for text in options.values())
            or figure_policy.has_figure_cue(card["stem"], options)
            or any(flag in card.get("_audit_flags", []) for flag in ("选项有缺读", "选项不足"))
        ):
            continue
        for img in images:
            if segment.figure_in_regions(img["page_idx"], img["bbox"], card["regions"]):
                key = figure_policy.candidate_key(img)
                if key:
                    pending[key] = (card, img) if key not in pending else None
    return [pair for pair in pending.values() if pair is not None][:MAX_INK_IMAGES]


def check_printed_images(pairs, load_page, classify):
    """Compare independent readings with different scale, order and instructions."""

    def examine(items, second):
        images = []
        for _, block in items:
            crop = imaging.crop_candidate_clean(
                load_page, block, min_short_side=280 if second else 180, max_pad_px=0 if second else 4
            )
            if crop is None:
                return {}
            # Keep IDs outside the crop. Similar scraps must remain distinct.
            tile = ImageOps.expand(crop, border=(0, 36, 0, 0), fill="white")
            ImageDraw.Draw(tile).text((5, 2), f"#{len(images) + 1}", fill="#225fa8", font=imaging._font(24))
            images.append(imaging.jpeg_data_url(tile, long_side=640))
        verdicts = classify(PRINT_CHECK if second else INK_CHECK, images)
        if not isinstance(verdicts, dict) or set(verdicts) != {str(i + 1) for i in range(len(items))}:
            return {}
        return {figure_policy.candidate_key(block): verdicts[str(i + 1)] for i, (_, block) in enumerate(items)}

    if not pairs:
        return 0
    first = examine(pairs, False)
    suspects = [(card, b) for card, b in reversed(pairs) if first.get(figure_policy.candidate_key(b)) in ("H", "T")]
    if not suspects:
        return 0
    second = examine(suspects, True)
    excluded = 0
    for card, b in suspects:
        key = figure_policy.candidate_key(b)
        if second.get(key) == "N":
            card.setdefault("_ink_checks", {})[key] = {
                "stage1": "handwritten" if first[key] == "H" else "non_figure",
                "stage2": "no_printed_figure",
                "verdict": "non_figure",
                "excluded": True,
                "slot_proposed": "",
                "option_protected": False,
            }
            excluded += 1
    return excluded


BATCH_LINE_PROMPT = "若原行下方有放大细节，它们是原行的分子，请先核对放大部分上标，按放大部分填写原行，不重复抄写。分别逐字抄录裁图中的印刷文字和公式。先看小字，尤其每个分式横线上面分子右上角的数字和字母下标，按可见笔画辨认，勿根据常见题型猜测指数。忽略手写，不解题，不改错。按图片顺序一图一项，不跳项。严格只输出 JSON 对象，texts 是 LaTeX 字符串数组。"


def split_transcripts(outcome, count):
    from .intake_fast import decode_json

    if isinstance(outcome, Exception):
        return [outcome] * count
    try:
        values = decode_json(outcome).get("texts")
        if isinstance(values, list) and len(values) == count and all(isinstance(s, str) for s in values):
            return [json.dumps({"text": value}) for value in values]
    except (ValueError, TypeError, AttributeError):
        pass
    return [None] * count


def build_spot_choice_prompt(spots: list[dict], *, magnified: bool = False) -> tuple[str, list[dict[str, str]]]:
    """Build an unbiased, deterministic either/or prompt without revealing OCR source."""
    order: list[dict[str, str]] = []
    lines: list[str] = []
    for index, spot in enumerate(spots, 1):
        # 根据上下文做确定性伪随机分配，避免某个来源固定出现在“甲”位产生位置偏置
        seed = str(spot.get("before") or "") + str(spot.get("after") or "") + str(index)
        reading_first = sum(map(ord, seed)) % 2 == 0
        first, second = (spot["reading"], spot["mineru"]) if reading_first else (spot["mineru"], spot["reading"])
        order.append({"甲": "reading" if reading_first else "mineru", "乙": "mineru" if reading_first else "reading"})
        lines.append(f"#{index}：…{spot.get('before', '')}＿{spot.get('after', '')}…　甲：{first}　乙：{second}")
    header = (
        "图片上方是原公式整行（可用同行分母、题号等同字体印刷数字作笔画对照），"
        "下方 #1、#2… 是对应各处分子的局部放大图。"
        if magnified
        else "请仔细观察图片中的印刷体公式（忽略手写演算与涂画）。"
    )
    prompt = (
        header
        + "逐处比较墨迹几何形态（例如底部是否为平直横底的 2，还是弯曲弧线的 3，留意浅印或断墨情况），"
        + "判断下面每一处空位上印的是候选甲还是候选乙。"
        + '严禁根据数学公式习惯、对称性、常见不等式或语境猜测；两种写法都有可能正确，实在无法分辨填 "U"。\n'
        + "\n".join(lines)
        + '\n\n严格只返回一个 JSON 对象，键是 "1" 到 "'
        + str(len(spots))
        + '"，值只能是 "甲"、"乙" 或 "U"。'
    )
    return prompt, order


def confirm_spot_choices(card: dict, raw_outcome: str, order: list[dict[str, str]], spots: list[dict]) -> int:
    """Apply only blind verdicts that explicitly pick MinerU's printed symbol."""
    from .intake_fast import decode_json

    verdicts = decode_json(raw_outcome)
    if not isinstance(verdicts, dict):
        raise ValueError("局部放大核对结果格式异常")
    changes: list[tuple[dict, str, int, int, str]] = []
    for index, (spot, mapping) in enumerate(zip(spots, order), 1):
        raw_verdict = verdicts.get(str(index))
        verdict = str(raw_verdict).strip() if isinstance(raw_verdict, str) else ""
        if mapping.get(verdict) != "mineru":
            continue
        old = str(spot.get("reading") or "")
        new = str(spot.get("mineru") or "")
        if not (1 <= len(old) <= 2 and 1 <= len(new) <= 2 and old != new):
            continue
        place = textnorm.spot_place(card["stem"], card.get("options") or {}, spot)
        if not place:
            continue
        field, start, end = place
        target = card if field == "stem" else card["options"]
        if target[field][start:end] == old:
            changes.append((target, field, start, end, new))
    # 按字段分组并逆序替换，避免多处同时替换时索引发生偏移
    grouped: dict[tuple[int, str], tuple[dict, list[tuple[int, int, str]]]] = {}
    for target, field, start, end, new in changes:
        bucket = grouped.setdefault((id(target), field), (target, []))
        bucket[1].append((start, end, new))
    applied = 0
    for (_, field), (target, edits) in grouped.items():
        edits.sort(key=lambda item: item[0], reverse=True)
        # 防止同一字段出现重叠替换区间
        last_start: int | None = None
        valid_edits: list[tuple[int, int, str]] = []
        for start, end, new in edits:
            if last_start is not None and end > last_start:
                continue
            valid_edits.append((start, end, new))
            last_start = start
        text = target[field]
        for start, end, new in valid_edits:
            text = text[:start] + new + text[end:]
            applied += 1
        target[field] = text
    return applied


def magnify_numerators(crop, spots):
    """Give repeated exponent conflicts more pixels without changing the source regions."""
    if (
        crop is None
        or len(spots) < 2
        or len(line_regions(spots)) != 1
        or not all(s["before"].endswith("^") for s in spots)
    ):
        return crop
    w, h = crop.size
    if w < 3 * h:
        return crop
    # A fraction bar is a long horizontal dark run. Only add magnifications
    # if the number of separate bars agrees with the disputed numerators.
    gray = crop.convert("L")
    runs = []
    for y in range(h // 3, 2 * h // 3):
        row = gray.crop((0, y, w, y + 1)).tobytes()
        spans = [m.span() for m in re.finditer(rb"[\x00-\x88]+", row) if m.end() - m.start() >= max(35, h // 2)]
        runs.extend((b - a, a, b, y) for a, b in spans)
    bars = []
    for _, a, b, y in sorted(runs, reverse=True):
        if all(b <= x0 or a >= x1 for x0, x1, _ in bars):
            bars.append((a, b, y))
    if len(bars) != len(spots):
        return crop
    bars.sort()
    tiles = [crop.crop((x0, max(0, y - (x1 - x0) // 2), x1, y)) for x0, x1, y in bars]
    if any(tile.height < 2 for tile in tiles):
        return crop
    # The full line stays above the enlargement. Don't pass any guessed text.
    gap = 6 if len(bars) > 1 and (w - 6 * (len(bars) - 1)) // len(bars) >= 80 else 0
    cell = min((w - gap * (len(bars) - 1)) // len(bars), int(h * 2.8))
    tile_heights = [max(2, round(cell * tile.height / tile.width)) for tile in tiles]
    label_h = 30
    total_width = cell * len(bars) + gap * (len(bars) - 1)
    start_x = (w - total_width) // 2
    out = Image.new("RGB", (w, h + 12 + label_h + max(tile_heights) + 10), "white")
    out.paste(crop, (0, 0))
    draw = ImageDraw.Draw(out)
    label_font = imaging._font(20)
    for i, (tile, tile_h) in enumerate(zip(tiles, tile_heights)):
        large = tile.resize((cell, tile_h), Image.Resampling.LANCZOS)
        # 轻度拉伸对比度并锐化细笔画，凸显断墨/浅印的真实折角而不凭空补笔
        enhanced = (
            ImageOps.autocontrast(large.convert("L"), cutoff=1)
            .filter(ImageFilter.UnsharpMask(radius=1.2, percent=140, threshold=2))
            .convert("RGB")
        )
        left = start_x + i * (cell + gap)
        top = h + 12 + label_h
        # 编号放在放大块外侧上方留白处，绝不遮挡印刷墨迹
        draw.text((left + 4, h + 12 + 4), f"#{i + 1}", fill="#225fa8", font=label_font)
        out.paste(enhanced, (left, top))
        draw.rectangle((left, top, left + cell - 1, top + tile_h - 1), outline="#cbd5e1", width=1)
    return out
