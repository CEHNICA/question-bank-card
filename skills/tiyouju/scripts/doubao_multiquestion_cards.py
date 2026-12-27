#!/usr/bin/env python3
"""把豆包手机版「多题」截图里的亮色候选块检测并裁剪出来。

适用：豆包手机版「多题」功能给出的题目图——书页上叠着若干半透明亮色圆角框，
每块带一个深色圆形数字标（1、2、3…）。不适用于未标注的普通试卷页照片。

只依赖 Pillow（无需 OpenCV / numpy）：
    python doubao_multiquestion_cards.py shot.png --out split_dir
    python doubao_multiquestion_cards.py shot.png --out split_dir --json

输出：
    overlay.jpg              在原图上画出检测框与序号，供肉眼核对
    cards/card_01.png        按阅读顺序（双栏左列→右列，单栏从上到下）裁出的候选块
    cards_contact_sheet.jpg  裁剪结果拼图（带独立顶部标题栏，不遮挡裁片）
    manifest.json            每块的像素框、0–1000 归一化坐标（可直接放到
                             `tiyouju cut --file` 的 questions[].regions）与文件位置

注意：亮块只是候选内容块，不等于都是题目；技巧点拨、规律总结、解析等讲解块
要在语义检查后过滤掉。深色数字圆标会遮住少量原文，有未标注原图时优先用原图。
"""

from __future__ import annotations

import argparse
import json
import os
import sys
from pathlib import Path

try:
    from PIL import Image, ImageDraw, ImageFilter, ImageFont, ImageOps
except ImportError:  # pragma: no cover - 环境提示
    sys.exit("需要 Pillow：python -m pip install Pillow")

FONT_CANDIDATES = [
    r"C:\Windows\Fonts\msyhbd.ttc",
    r"C:\Windows\Fonts\msyh.ttc",
    r"C:\Windows\Fonts\simhei.ttf",
    r"C:\Windows\Fonts\arialbd.ttf",
    r"C:\Windows\Fonts\arial.ttf",
]

# NOTE: 检测阶段统一把长边缩放到 DETECT_MAX_SIDE 以内，再把坐标等比映射回原图。
# 既能让纯 Python 连通域与大核形态学滤波在 1440×3200 手机原图上保持亚秒级耗时，
# 也能让形态学核尺寸和亮度阈值始终处于同一标定尺度。
DETECT_MAX_SIDE = 960
AUTOCONTRAST_CUTOFF = 1
BRIGHT_THRESHOLD = 220
SEED_MIN_AREA_RATIO = 0.004
# 单栏大解答题的亮块面积可达页面 25%–35%，放宽上限到 0.42 以防漏检，仍拦截整页过曝背景
SEED_MAX_AREA_RATIO = 0.42
SEED_MIN_WIDTH_RATIO = 0.12
SEED_MIN_HEIGHT_RATIO = 0.04
CONTACT_SHEET_HEADER_H = 28

Box = tuple[int, int, int, int]


def _odd(value: float, floor: int = 5) -> int:
    """返回不小于 floor 的奇数核尺寸。"""
    return max(floor, int(round(value)) | 1)


def _pick_font(size: int) -> ImageFont.ImageFont | ImageFont.FreeTypeFont:
    """按 Windows 常见中文字体顺位加载字体，失败时退回 Pillow 默认字体。"""
    for path in FONT_CANDIDATES:
        if os.path.exists(path):
            try:
                return ImageFont.truetype(path, size)
            except OSError:
                pass
    try:
        return ImageFont.load_default(size=size)
    except TypeError:
        return ImageFont.load_default()


def _connected_components(mask: Image.Image) -> list[tuple[int, int, int, int, int]]:
    """返回四连通区域 (x, y, w, h, area)；在 ≤960 长边图上纯 Python 耗时 < 0.3 秒。"""
    w, h = mask.size
    data = mask.tobytes()
    visited = bytearray(w * h)
    comps: list[tuple[int, int, int, int, int]] = []
    for start in range(w * h):
        if not data[start] or visited[start]:
            continue
        stack = [start]
        visited[start] = 1
        area = 0
        min_x = max_x = start % w
        min_y = max_y = start // w
        while stack:
            pos = stack.pop()
            y, x = divmod(pos, w)
            area += 1
            if x < min_x:
                min_x = x
            elif x > max_x:
                max_x = x
            if y < min_y:
                min_y = y
            elif y > max_y:
                max_y = y
            if x > 0 and data[pos - 1] and not visited[pos - 1]:
                visited[pos - 1] = 1
                stack.append(pos - 1)
            if x + 1 < w and data[pos + 1] and not visited[pos + 1]:
                visited[pos + 1] = 1
                stack.append(pos + 1)
            if y > 0 and data[pos - w] and not visited[pos - w]:
                visited[pos - w] = 1
                stack.append(pos - w)
            if y + 1 < h and data[pos + w] and not visited[pos + w]:
                visited[pos + w] = 1
                stack.append(pos + w)
        comps.append((min_x, min_y, max_x - min_x + 1, max_y - min_y + 1, area))
    return comps


def _edge_x_profile(smooth: Image.Image, x0: float, x1: float, y0: float, y1: float) -> tuple[list[int], list[float]]:
    """在 [x0, x1] 上求竖直边缘强度（每行 |g[x+1]-g[x-1]| 的均值）。"""
    w, h = smooth.size
    ix0, ix1 = max(1, int(x0)), min(w - 2, int(x1))
    iy0, iy1 = max(0, int(y0)), min(h, int(y1))
    if ix1 < ix0 or iy1 - iy0 < 2:
        return [], []
    crop = smooth.crop((ix0 - 1, iy0, ix1 + 2, iy1))
    cw, ch = crop.size
    data = crop.tobytes()
    values: list[float] = []
    for col in range(1, cw - 1):
        total = 0
        for row in range(ch):
            idx = row * cw + col
            total += abs(data[idx + 1] - data[idx - 1])
        values.append(total / ch)
    return list(range(ix0, ix1 + 1)), values


def _edge_y_profile(smooth: Image.Image, x0: float, x1: float, y0: float, y1: float) -> tuple[list[int], list[float]]:
    """在 [y0, y1] 上求水平边缘强度（每列 |g[y+1]-g[y-1]| 的均值）。"""
    w, h = smooth.size
    ix0, ix1 = max(0, int(x0)), min(w, int(x1))
    iy0, iy1 = max(1, int(y0)), min(h - 2, int(y1))
    if iy1 < iy0 or ix1 - ix0 < 2:
        return [], []
    crop = smooth.crop((ix0, iy0 - 1, ix1, iy1 + 2))
    cw, ch = crop.size
    data = crop.tobytes()
    values: list[float] = []
    for row in range(1, ch - 1):
        top = (row - 1) * cw
        bottom = (row + 1) * cw
        total = 0
        for col in range(cw):
            total += abs(data[bottom + col] - data[top + col])
        values.append(total / cw)
    return list(range(iy0, iy1 + 1)), values


def _peaks(coords: list[int], values: list[float], min_sep: int = 3, limit: int = 10) -> list[tuple[int, float]]:
    """按强度从大到小取非极大值抑制后的候选峰，返回 (坐标, 强度)。"""
    if not coords or not values:
        return []
    candidates: list[tuple[int, float]] = []
    for idx in sorted(range(len(values)), key=lambda i: values[i], reverse=True):
        if all(abs(coords[idx] - c) > min_sep for c, _ in candidates):
            candidates.append((coords[idx], values[idx]))
            if len(candidates) >= limit:
                break
    return candidates


def _pick_near(candidates: list[tuple[int, float]], prior: float, rel: float = 0.45) -> int | None:
    """在强度达到最大值 rel 倍的峰里，选离先验位置最近的。"""
    if not candidates:
        return None
    strongest = max(v for _, v in candidates)
    filtered = [c for c, v in candidates if v >= rel * strongest]
    return min(filtered, key=lambda c: abs(c - prior))


def _neighbor_bounds(seeds: list[Box], idx: int) -> tuple[int | None, int | None, int | None]:
    """计算第 idx 个种子在同列/同行方向上的紧邻边界，防止边缘搜索串入相邻亮块。"""
    sx, sy, sw, sh = seeds[idx]
    upper_y: int | None = None
    lower_y: int | None = None
    right_x: int | None = None
    for j, (ox, oy, ow, oh) in enumerate(seeds):
        if j == idx:
            continue
        x_overlap = min(sx + sw, ox + ow) - max(sx, ox)
        if x_overlap > 0.35 * min(sw, ow):
            if oy + oh <= sy + 0.15 * sh:
                cand = oy + oh
                upper_y = cand if upper_y is None else max(upper_y, cand)
            elif oy >= sy + sh - 0.15 * sh:
                lower_y = oy if lower_y is None else min(lower_y, oy)
        y_overlap = min(sy + sh, oy + oh) - max(sy, oy)
        if y_overlap > 0.35 * min(sh, oh) and ox >= sx + sw - 0.1 * sw:
            right_x = ox if right_x is None else min(right_x, ox)
    return upper_y, lower_y, right_x


def _deduplicate_boxes(boxes: list[Box], iou_threshold: float = 0.55, contain_threshold: float = 0.80) -> list[Box]:
    """去除高度重合或被吞并的重复检测框（例如同一亮块被密集文字切出两个种子）。"""
    if len(boxes) <= 1:
        return list(boxes)
    ordered = sorted(boxes, key=lambda b: b[2] * b[3], reverse=True)
    kept: list[Box] = []
    for box in ordered:
        x, y, bw, bh = box
        area = bw * bh
        duplicate = False
        for kx, ky, kw, kh in kept:
            ix0, iy0 = max(x, kx), max(y, ky)
            ix1, iy1 = min(x + bw, kx + kw), min(y + bh, ky + kh)
            if ix1 <= ix0 or iy1 <= iy0:
                continue
            inter = (ix1 - ix0) * (iy1 - iy0)
            union = area + kw * kh - inter
            if (union > 0 and inter / union >= iou_threshold) or (area > 0 and inter / area >= contain_threshold):
                duplicate = True
                break
        if not duplicate:
            kept.append(box)
    return kept


def _is_multi_column(boxes: list[Box], width: int) -> bool:
    """判断检测框是否呈左右分栏布局，避免单栏截图因框中心略偏移而排乱阅读顺序。"""
    if len(boxes) < 2 or width <= 0:
        return False
    # 存在横向分离且纵向重叠的一对框，是最直接的双栏/多栏证据
    for i, (ax, ay, aw, ah) in enumerate(boxes):
        for bx, by, bw, bh in boxes[i + 1 :]:
            y_overlap = min(ay + ah, by + bh) - max(ay, by)
            if y_overlap >= 0.25 * min(ah, bh):
                if ax + aw <= bx + 0.05 * width or bx + bw <= ax + 0.05 * width:
                    return True
    # 即使左右栏上下错开，只要所有块宽度都窄于半页且分布在左右两侧，也按双栏处理
    if all(b[2] < 0.55 * width for b in boxes):
        has_left = any(b[0] + b[2] / 2 < 0.45 * width for b in boxes)
        has_right = any(b[0] + b[2] / 2 > 0.55 * width for b in boxes)
        if has_left and has_right:
            return True
    return False


def _sort_reading_order(boxes: list[Box], width: int) -> list[Box]:
    """按阅读顺序排序：双栏左列从上到下再右列从上到下；单栏直接从上到下。"""
    if _is_multi_column(boxes, width):
        return sorted(boxes, key=lambda b: (0 if b[0] + b[2] / 2 < width / 2 else 1, b[1], b[0]))
    return sorted(boxes, key=lambda b: (b[1], b[0]))


def _detect_on_work_image(img: Image.Image) -> list[Box]:
    """在已缩放的工作图上执行亮核种子提取与边缘外扩。"""
    w, h = img.size
    gray = img.convert("L")

    # 1) 全局对比度拉伸 + 高亮阈值 → 形态学闭/开，得到每条题卡的亮核种子
    auto = ImageOps.autocontrast(gray, cutoff=AUTOCONTRAST_CUTOFF)
    mask = auto.point(lambda v: 255 if v >= BRIGHT_THRESHOLD else 0)
    short = min(w, h)
    k_close = _odd(short * 0.021)
    k_open = _odd(short * 0.015)
    mask = mask.filter(ImageFilter.MaxFilter(k_close)).filter(ImageFilter.MinFilter(k_close))
    mask = mask.filter(ImageFilter.MinFilter(k_open)).filter(ImageFilter.MaxFilter(k_open))

    area_min = SEED_MIN_AREA_RATIO * w * h
    area_max = SEED_MAX_AREA_RATIO * w * h
    seeds: list[Box] = []
    for sx, sy, sw, sh, area in _connected_components(mask):
        if area_min < area < area_max and sw > SEED_MIN_WIDTH_RATIO * w and sh > SEED_MIN_HEIGHT_RATIO * h:
            seeds.append((sx, sy, sw, sh))
    if not seeds:
        return []

    # 2) 用种子周围的边缘投影，把四条边推到真正的圆角框边界（同时受紧邻种子约束防串框）
    smooth = gray.filter(ImageFilter.GaussianBlur(2.0))
    boxes: list[Box] = []
    for idx, (sx, sy, sw, sh) in enumerate(seeds):
        upper_y, lower_y, right_x = _neighbor_bounds(seeds, idx)
        inner_y0, inner_y1 = sy + 0.15 * sh, sy + sh - 0.15 * sh
        inner_x0, inner_x1 = sx + 0.12 * sw, sx + sw - 0.12 * sw

        xs, vals = _edge_x_profile(smooth, sx - 0.18 * sw, sx + 0.18 * sw, inner_y0, inner_y1)
        left = _pick_near(_peaks(xs, vals), sx, rel=0.45)

        right_hi = sx + sw + 0.55 * sw
        if right_x is not None:
            right_hi = min(right_hi, float(right_x))
        xs, vals = _edge_x_profile(smooth, sx + sw - 0.08 * sw, right_hi, inner_y0, inner_y1)
        right = _pick_near(_peaks(xs, vals), sx + sw, rel=0.70)

        top_lo = sy - 1.25 * sh
        if upper_y is not None:
            top_lo = max(top_lo, float(upper_y))
        ys, vals = _edge_y_profile(smooth, inner_x0, inner_x1, top_lo, sy + 0.15 * sh)
        top = _pick_near(_peaks(ys, vals), sy, rel=0.55)

        bottom_hi = sy + sh + 0.62 * sh
        if lower_y is not None:
            bottom_hi = min(bottom_hi, float(lower_y))
        ys, vals = _edge_y_profile(smooth, inner_x0, inner_x1, sy + sh - 0.15 * sh, bottom_hi)
        bottom = _pick_near(_peaks(ys, vals), sy + sh, rel=0.45)

        if left is None or right is None or top is None or bottom is None:
            continue
        x0, x1 = sorted((max(0, left), min(w - 1, right)))
        y0, y1 = sorted((max(0, top), min(h - 1, bottom)))
        bw, bh = x1 - x0 + 1, y1 - y0 + 1
        if bw > 0.08 * w and bh > 0.03 * h:
            boxes.append((x0, y0, bw, bh))

    return _sort_reading_order(_deduplicate_boxes(boxes), w)


def detect_cards(img: Image.Image) -> list[Box]:
    """检测亮色候选题块，返回按阅读顺序排列的原图坐标 (x, y, w, h) 列表。"""
    orig_w, orig_h = img.size
    if orig_w < 16 or orig_h < 16:
        return []

    longest = max(orig_w, orig_h)
    if longest <= DETECT_MAX_SIDE:
        return _detect_on_work_image(img)

    scale = DETECT_MAX_SIDE / longest
    work_w = max(1, int(round(orig_w * scale)))
    work_h = max(1, int(round(orig_h * scale)))
    work_img = img.resize((work_w, work_h), Image.BILINEAR)
    work_boxes = _detect_on_work_image(work_img)

    mapped: list[Box] = []
    for bx, by, bw, bh in work_boxes:
        x0 = max(0, min(orig_w - 1, int(round(bx * orig_w / work_w))))
        y0 = max(0, min(orig_h - 1, int(round(by * orig_h / work_h))))
        x1 = max(x0 + 1, min(orig_w, int(round((bx + bw) * orig_w / work_w))))
        y1 = max(y0 + 1, min(orig_h, int(round((by + bh) * orig_h / work_h))))
        mapped.append((x0, y0, x1 - x0, y1 - y0))
    return _sort_reading_order(_deduplicate_boxes(mapped), orig_w)


def _draw_overlay(img: Image.Image, boxes: list[Box]) -> Image.Image:
    """在原图副本上绘制红色检测框与序号标记，供核对边界。"""
    w, h = img.size
    base = img.convert("RGBA")
    layer = Image.new("RGBA", base.size, (0, 0, 0, 0))
    draw = ImageDraw.Draw(layer)
    line_w = max(2, int(round(min(w, h) * 0.004)))
    font = _pick_font(max(14, int(round(min(w, h) * 0.032))))
    tag = max(26, int(round(min(w, h) * 0.045)))
    for idx, (x, y, bw, bh) in enumerate(boxes, 1):
        draw.rounded_rectangle(
            (x, y, x + bw - 1, y + bh - 1),
            radius=max(4, int(round(min(bw, bh) * 0.08))),
            outline=(220, 38, 38, 255),
            width=line_w,
        )
        draw.rectangle((x, y, min(x + tag, x + bw - 1), min(y + tag, y + bh - 1)), fill=(220, 38, 38, 255))
        draw.text((x + tag / 2, y + tag / 2), str(idx), font=font, fill=(255, 255, 255, 255), anchor="mm")
    return Image.alpha_composite(base, layer).convert("RGB")


def _make_contact_sheet(crops: list[Image.Image], labels: list[str], out_path: Path) -> None:
    """把各块裁剪结果竖向拼成核对图，每块顶部独立留白标题栏，避免遮挡题干首行。"""
    if not crops:
        return
    pad = 16
    cell_w = 560
    header_h = CONTACT_SHEET_HEADER_H
    scaled: list[Image.Image] = []
    for crop in crops:
        cw, ch = crop.size
        nh = max(1, int(round(ch * cell_w / cw)))
        scaled.append(crop.resize((cell_w, nh), Image.LANCZOS))
    sheet_w = cell_w + pad * 2
    sheet_h = sum(header_h + im.height + pad for im in scaled) + pad
    sheet = Image.new("RGB", (sheet_w, sheet_h), (245, 246, 248))
    draw = ImageDraw.Draw(sheet)
    font = _pick_font(18)
    y = pad
    for image, label in zip(scaled, labels):
        draw.rectangle((pad, y, pad + cell_w, y + header_h), fill=(255, 255, 255))
        draw.line((pad, y + header_h - 1, pad + cell_w, y + header_h - 1), fill=(226, 232, 240), width=1)
        draw.text((pad + 8, y + 4), label, font=font, fill=(200, 30, 30))
        sheet.paste(image, (pad, y + header_h))
        y += header_h + image.height + pad
    sheet.save(out_path, quality=92)


def _build_manifest(source: Path, img: Image.Image, boxes: list[Box]) -> dict:
    """构建 machine-readable 的 manifest.json 字典（含 0–1000 归一化 regions）。"""
    w, h = img.size
    cards = []
    for idx, (x, y, bw, bh) in enumerate(boxes, 1):
        bbox_1000 = [
            max(0, min(1000, round(x / w * 1000))),
            max(0, min(1000, round(y / h * 1000))),
            max(0, min(1000, round((x + bw) / w * 1000))),
            max(0, min(1000, round((y + bh) / h * 1000))),
        ]
        cards.append(
            {
                "index": idx,
                "bbox_px": [x, y, x + bw, y + bh],
                "size_px": [bw, bh],
                "bbox_1000": bbox_1000,
                "regions": [{"page_idx": 0, "bbox": bbox_1000}],
                "crop": f"cards/card_{idx:02d}.png",
            }
        )
    return {
        "ok": True,
        "source": str(source),
        "image_size": [w, h],
        "candidate_only": True,
        "notes": [
            "亮块是豆包多题模式标出的候选内容块，不等于都是题目；技巧点拨、规律总结、思路、答案、解析等讲解块请在录题前过滤。",
            "深色圆形数字标会遮挡少量原文；有未标注原图时优先用原图，遮挡处不要猜测。",
            "regions 为 0–1000 归一化坐标，可放入 tiyouju cut --file 的 questions[].regions；仅当上传页面与这张图画面/宽高比一致时可直接使用。",
            "截图里若带聊天界面，请先裁出中间的题目图再运行本脚本。",
        ],
        "cards": cards,
    }


def _emit_error(msg: str, as_json: bool) -> int:
    """统一输出错误信息并返回非零退出码。"""
    print(
        json.dumps({"ok": False, "error": msg}, ensure_ascii=False) if as_json else msg,
        file=sys.stdout if as_json else sys.stderr,
    )
    return 1


def main(argv: list[str] | None = None) -> int:
    """CLI 入口：检测豆包多题截图中的亮色候选块并写出裁剪、拼图与清单。"""
    parser = argparse.ArgumentParser(description="检测并裁剪豆包手机版「多题」截图里的亮色候选题块（只依赖 Pillow）。")
    parser.add_argument("image", help="豆包多题截图（已去掉聊天 UI 的题目图）")
    parser.add_argument("--out", default="", help="输出目录（默认：<图片名>_多题切块）")
    parser.add_argument("--json", action="store_true", help="只向 stdout 输出 manifest JSON")
    args = parser.parse_args(argv)

    source = Path(args.image).expanduser().resolve()
    if not source.is_file():
        return _emit_error(f"图片不存在：{source}", args.json)
    try:
        with Image.open(source) as raw_img:
            # 手机拍图/转存常带 EXIF 方向标记，先转正以和题有据上传后的页面方向保持一致
            img = ImageOps.exif_transpose(raw_img).convert("RGB")
    except (OSError, ValueError) as exc:
        return _emit_error(f"读不到图片：{exc}", args.json)

    boxes = detect_cards(img)
    if not boxes:
        msg = (
            "未检测到高亮候选块。请确认这张图是豆包手机版「多题」的亮框截图且已去掉聊天界面；"
            "普通无标注试卷照片请走常规整页录题流程，或直接由助手看图切块。"
        )
        return _emit_error(msg, args.json)

    out_dir = Path(args.out).expanduser().resolve() if args.out else source.with_name(source.stem + "_多题切块")
    cards_dir = out_dir / "cards"
    cards_dir.mkdir(parents=True, exist_ok=True)

    overlay = _draw_overlay(img, boxes)
    overlay.save(out_dir / "overlay.jpg", quality=92)

    crops: list[Image.Image] = []
    labels: list[str] = []
    for idx, (x, y, bw, bh) in enumerate(boxes, 1):
        crop = img.crop((x, y, x + bw, y + bh))
        crop.save(cards_dir / f"card_{idx:02d}.png")
        crops.append(crop)
        labels.append(f"card {idx} ({bw}x{bh})")
    _make_contact_sheet(crops, labels, out_dir / "cards_contact_sheet.jpg")

    manifest = _build_manifest(source, img, boxes)
    manifest_path = out_dir / "manifest.json"
    manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")

    if args.json:
        print(json.dumps(manifest, ensure_ascii=False))
        return 0

    print(f"检测到 {len(boxes)} 个候选高亮块：")
    for card in manifest["cards"]:
        x0, y0, x1, y1 = card["bbox_px"]
        print(f"  {card['index']}. 像素框 ({x0}, {y0})–({x1}, {y1})  裁剪: {card['crop']}")
    print(f"overlay: {out_dir / 'overlay.jpg'}")
    print(f"manifest: {manifest_path}")
    print("提示：亮块只是候选内容块，技巧点拨/规律总结等讲解块请过滤；编号圆标遮挡处不要猜。")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
