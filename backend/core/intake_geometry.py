"""Refine proposed page rectangles against the ink of the original page, offline."""

from __future__ import annotations

import re
from statistics import median

from PIL import Image, ImageChops, ImageFilter

from .imaging import to_pixels


def _ink(image):
    gray = image.convert("L")
    # Compare with nearby paper, so a folded edge or a gradual shadow is not a text row.
    background = gray.filter(ImageFilter.BoxBlur(max(3, round(max(image.size) / 225))))
    return ImageChops.subtract(background, gray).point(lambda value: 255 if value >= 35 else 0)


def _rows(mask):
    width, height = mask.size
    data = mask.tobytes()
    return [data.count(255, y * width, (y + 1) * width) for y in range(height)]


def _bands(values, threshold, offset, gap):
    runs = []
    for y, count in enumerate(values, offset):
        if count >= threshold:
            if not runs or y > runs[-1][1] + gap:
                runs.append([y, y + 1])
            else:
                runs[-1][1] = y + 1
    return [(a, b) for a, b in runs if b - a > gap + 1]


def _quiet(values, target, low, high, pad):
    """Closest clean edge; on skewed lines minimise crossed strokes, then distance."""
    low = max(0, low)
    high = min(len(values) - 1, high)
    if low >= high:
        return low

    def penalty(y):
        strip = values[max(y - pad, 0) : y + pad + 1]
        return sum(strip) / len(strip) + abs(y - target) / max(1, pad * 2)

    return min(range(low, high + 1), key=penalty)


def _line_extent(ink, x, r, band):
    a, b = band
    support = _rows(ink.crop((x, a, r, b)).transpose(Image.Transpose.TRANSPOSE))
    hits = [i for i, n in enumerate(support) if n >= max(2, (b - a) // 10)]
    if not hits:
        return r - x, 0
    # Exclude stray ticks or tops of handwriting at the other end of a short line.
    limit = max(2 * (b - a), (r - x) // 9)
    end = next((p for p, q in zip(hits, hits[1:]) if q - p > limit), hits[-1])
    return hits[0], end


def _text_edges(ink, box, card, bounds):
    x, y, r, b = box
    left, top, right, bottom = bounds
    width = r - x
    unit = max(1, round(max(ink.size) / 1000))
    a, z = max(top, y - 38 * unit), min(bottom, b + 42 * unit)
    # At the start of a line, descenders, formula bars and handwriting from
    # the other end of the column are less likely to join consecutive rows.
    probe = ink.crop((x, a, x + round(width * 0.21), z))
    runs = _bands(_rows(probe), max(3, width // 170), a, unit)
    sizes = [end - start for start, end in runs if 2 * unit <= end - start <= 20 * unit]
    h = round(median(sizes)) if sizes else 8 * unit
    h = min(18 * unit, max(4 * unit, h))
    pad = max(1, round(h * 0.12))
    lines = [(start, end) for start, end in runs if 0.55 * h <= end - start <= 1.6 * h]
    inside = [(start, end) for start, end in lines if start < b and end > y]
    edge_top, edge_bottom = y, b
    if inside:
        first, last = inside[0], inside[-1]
        if len(inside) > 1 and first[0] <= y + 0.2 * h and inside[1][0] - y < 2 * h:
            # A title can share a generous model box with the ragged tail of
            # the previous paragraph. Require a new flush-left, longer line.
            prior_x, prior_r = _line_extent(ink, x, r, first)
            new_x, new_r = _line_extent(ink, x, r, inside[1])
            if prior_x - new_x > 0.45 * h and prior_r < 0.78 * new_r and inside[1][1] - inside[1][0] >= h:
                first = inside[1]
        if abs(first[0] - y) <= 2 * h and not any(a0 < y < b0 and b0 - a0 > 1.6 * h for a0, b0 in runs):
            edge_top = first[0] - pad - 1
        if b - last[1] < 0.8 * h:
            edge_bottom = last[1] + pad + 1
        following = next((row for row in lines if row[0] >= b), None)
        if following and len(inside) >= 2 and following[0] - b <= 1.75 * h and following[0] - last[1] <= 1.95 * h:
            # A short wrapped final word or an omitted final subquestion.
            prev_x, prev_r = _line_extent(ink, x, r, last)
            next_x, next_r = _line_extent(ink, x, r, following)
            short_tail = prev_r >= 0.91 * width and next_r < 0.42 * width
            has_parts = len(re.findall(r"[（(]\s*\d+\s*[)）]", card.get("stem", ""))) >= 2
            subquestion = has_parts and following[0] - b < 0.44 * h and next_r < 0.93 * width
            if (short_tail or subquestion) and abs(next_x - prev_x) < 0.65 * h:
                edge_bottom = following[1] + pad + 1

    profile = _rows(ink.crop((x, a, r, z)))
    radius = round(h * 0.7)
    start = _quiet(profile, edge_top - a, edge_top - a - radius, edge_top - a + pad, pad) + a
    end = _quiet(profile, edge_bottom - a, edge_bottom - a - pad, edge_bottom - a + radius, pad) + a
    if end - start < max(3 * unit, 0.4 * (b - y)):
        return box, h
    outward = round(h * 0.85)
    lo = max(left, x - outward)
    hi = min(right, r + outward)
    columns = _rows(ink.crop((lo, start, hi, end)).transpose(Image.Transpose.TRANSPOSE))
    x0 = _quiet(columns, x - lo - pad, 0, x - lo, pad) + lo
    x1 = _quiet(columns, r - lo + pad, r - lo, hi - lo - 1, pad) + lo
    return (max(left, min(x0, x)), max(top, start), min(right, max(x1, r)), min(bottom, end)), h


def _snap_figure(ink, box):
    """Snap one predicted figure box to the ink cluster it was aiming at.

    Figures arrive as model estimates from a downscaled overview, so they are
    routinely off by a few percent while the transcription (read from the full
    page) stays correct.  Projection bands find the drawing's own ink extent;
    anything ambiguous (merged into a text block, barely overlapping the
    prediction) keeps the predicted box untouched.
    """
    x, y, r, b = box
    width, height = r - x, b - y
    if width < 8 or height < 8:
        return box
    unit = max(1, round(max(ink.size) / 1000))
    padx = max(round(width * 0.35), 12 * unit)
    pady = max(round(height * 0.35), 12 * unit)
    x0, y0 = max(0, x - padx), max(0, y - pady)
    x1, y1 = min(ink.width, r + padx), min(ink.height, b + pady)
    window = ink.crop((x0, y0, x1, y1))
    gap = max(3, 4 * unit)
    rows = _bands(_rows(window), 1, y0, gap)
    cy = (y + b) // 2
    band = next((candidate for candidate in rows if candidate[0] <= cy < candidate[1]), None)
    if band is None:
        band = next((candidate for candidate in rows if candidate[0] < b and candidate[1] > y), None)
    if band is None or band[1] - band[0] > max(3 * height, height + 40 * unit):
        return box
    columns_src = window.crop((0, band[0] - y0, window.width, band[1] - y0))
    columns = _bands(_rows(columns_src.transpose(Image.Transpose.TRANSPOSE)), 1, x0, gap)
    cx = (x + r) // 2
    cband = next((candidate for candidate in columns if candidate[0] <= cx < candidate[1]), None)
    if cband is None:
        cband = next((candidate for candidate in columns if candidate[0] < r and candidate[1] > x), None)
    if cband is None or cband[1] - cband[0] > max(3 * width, width + 40 * unit):
        return box
    snapped = (
        max(0, cband[0] - unit),
        max(0, band[0] - unit),
        min(ink.width, cband[1] + unit),
        min(ink.height, band[1] + unit),
    )
    overlap_x = max(0, min(r, snapped[2]) - max(x, snapped[0]))
    overlap_y = max(0, min(b, snapped[3]) - max(y, snapped[1]))
    if overlap_x < 0.3 * width or overlap_y < 0.3 * height:
        return box
    return snapped


def _overlap(a, b):
    return max(0, min(a[2], b[2]) - max(a[0], b[0]))


def _limits(box, columns):
    x, y, r, b = box
    col = max(columns, key=lambda c: _overlap(box, c) * max(0, min(b, c[3]) - max(y, c[1])))
    return min(x, col[0]), min(y, col[1]), max(r, col[2]), max(b, col[3])


def refine_page(image: Image.Image, cards: list[dict], page_idx: int, *, bounds=None) -> list[str]:
    """Snap page regions in place. Accept one or several normalised page bounds."""
    if not cards or min(image.size) < 100:
        return []
    ink = _ink(image)
    if not ink.getbbox():
        return []
    if not bounds:
        bounds = [[0, 0, 1000, 1000]]
    elif isinstance(bounds[0], (int, float)):
        bounds = [bounds]
    columns = [to_pixels(bound, image.size) for bound in bounds]
    records = []
    notes = []
    for card in cards:
        for region in card.get("regions", []):
            if region["page_idx"] != page_idx:
                continue
            box = to_pixels(region["bbox"], image.size)
            if box[2] - box[0] < 18 or box[3] - box[1] < 8:
                continue
            adjusted, h = _text_edges(ink, box, card, _limits(box, columns))
            if abs(adjusted[3] - box[3]) > 1.3 * h or abs(adjusted[1] - box[1]) > 1.3 * h:
                notes.append(f"第 {page_idx + 1} 页第 {card['number']} 题按印刷行调整了边界，请核对首末行。")
            records.append((box, list(adjusted), h, card, region))
    records.sort(key=lambda entry: entry[0][1])
    for idx, (box, new, h, card, region) in enumerate(records):
        for other, after, oh, _, _ in records[idx + 1 :]:
            if other[1] - box[3] > 4 * h:
                break
            if _overlap(box, other) < 0.48 * min(box[2] - box[0], other[2] - other[0]):
                continue
            if new[3] <= after[1]:
                continue
            gap = round(min(h, oh) * 0.9)
            if other[1] < box[3] - gap:
                notes.append(f"第 {page_idx + 1} 页第 {card['number']} 题与相邻题框重叠，请核对。")
                continue
            mid = (box[3] + other[1]) // 2
            start = max(0, mid - gap, new[1] + 4)
            end = min(image.height, mid + gap, after[3] - 4)
            if end - start < 4:
                continue
            probe = ink.crop((min(new[0], after[0]), start, max(new[2], after[2]), end))
            edge = start + _quiet(_rows(probe), mid - start, 0, end - start - 1, max(1, gap // 8))
            new[3] = after[1] = edge
        for fig in card.get("figures", []):
            if fig["page_idx"] != page_idx:
                continue
            fx, fy, fr, fb = to_pixels(fig["bbox"], image.size)
            snapped = _snap_figure(ink, (fx, fy, fr, fb))
            if snapped != (fx, fy, fr, fb):
                fig["bbox"] = [round(v * 1000 / image.size[i % 2], 1) for i, v in enumerate(snapped)]
                notes.append(f"第 {page_idx + 1} 页第 {card['number']} 题的配图框已按原图墨迹校正，请核对。")
                fx, fy, fr, fb = snapped
            if box[0] <= (fx + fr) / 2 <= box[2] and box[1] <= (fy + fb) / 2 <= box[3]:
                new[:] = min(new[0], fx), min(new[1], fy), max(new[2], fr), max(new[3], fb)
        result = [round(v * 1000 / image.size[i % 2], 1) for i, v in enumerate(new)]
        if result[2] - result[0] >= 3 and result[3] - result[1] >= 3:
            region["bbox"] = result
    return list(dict.fromkeys(notes))
