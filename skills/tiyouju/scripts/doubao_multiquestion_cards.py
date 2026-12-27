#!/usr/bin/env python3
"""把豆包手机版「多题」截图里的亮色候选块检测并裁剪出来。

适用：豆包手机版「多题」功能给出的题目图——书页上叠着若干半透明亮色圆角框，
每块带一个深色圆形数字标（1、2、3…）。不适用于未标注的普通试卷页照片。

只依赖 Pillow（无需 OpenCV / numpy）：
    python doubao_multiquestion_cards.py shot.png --out split_dir
    python doubao_multiquestion_cards.py shot.png --out split_dir --json

输出：
    overlay.jpg         在原图上画出检测框与序号，供肉眼核对
    cards/card_01.png   按左列→右列、每列从上到下裁出的候选块
    cards_contact_sheet.jpg  裁剪结果拼图
    manifest.json       每块的像素框、0–1000 归一化坐标（可直接放到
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

# 这张截图类的检测参数（按截图亮度/分辨率标定；换图后先看 overlay.jpg 再采用）
AUTOCONTRAST_CUTOFF = 1
BRIGHT_THRESHOLD = 220
SEED_MIN_AREA_RATIO = 0.004
SEED_MAX_AREA_RATIO = 0.12
SEED_MIN_WIDTH_RATIO = 0.12
SEED_MIN_HEIGHT_RATIO = 0.04


def _odd(value: float, floor: int = 5) -> int:
    return max(floor, int(round(value)) | 1)


def _pick_font(size: int) -> ImageFont.ImageFont:
    for path in FONT_CANDIDATES:
        if os.path.exists(path):
            try:
                return ImageFont.truetype(path, size)
            except Exception:
                pass
    try:
        return ImageFont.load_default(size=size)
    except TypeError:
        return ImageFont.load_default()


def _connected_components(mask: Image.Image) -> list[tuple[int, int, int, int, int]]:
    """返回 (x, y, w, h, area)；用纯 Python 四连通，720×960 约 1 秒。"""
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


def _edge_x_profile(smooth: Image.Image, x0: int, x1: int, y0: int, y1: int) -> tuple[list[int], list[float]]:
    """在 [x0, x1] 上求竖直边缘强度（每行 |g[x+1]-g[x-1]| 的均值）。"""
    w, h = smooth.size
    x0, x1 = max(1, int(x0)), min(w - 2, int(x1))
    y0, y1 = max(0, int(y0)), min(h, int(y1))
    if x1 < x0 or y1 - y0 < 2:
        return [], []
    crop = smooth.crop((x0 - 1, y0, x1 + 2, y1))
    cw, ch = crop.size
    data = crop.tobytes()
    values: list[float] = []
    for col in range(1, cw - 1):
        total = 0
        for row in range(ch):
            idx = row * cw + col
            total += abs(data[idx + 1] - data[idx - 1])
        values.append(total / ch)
    return list(range(x0, x1 + 1)), values


def _edge_y_profile(smooth: Image.Image, x0: int, x1: int, y0: int, y1: int) -> tuple[list[int], list[float]]:
    """在 [y0, y1] 上求水平边缘强度（每列 |g[y+1]-g[y-1]| 的均值）。"""
    w, h = smooth.size
    x0, x1 = max(0, int(x0)), min(w, int(x1))
    y0, y1 = max(1, int(y0)), min(h - 2, int(y1))
    if y1 < y0 or x1 - x0 < 2:
        return [], []
    crop = smooth.crop((x0, y0 - 1, x1, y1 + 2))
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
    return list(range(y0, y1 + 1)), values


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


def detect_cards(img: Image.Image) -> list[tuple[int, int, int, int]]:
    """返回按左列→右列、每列从上到下排序的 (x, y, w, h) 列表。"""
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
    seeds = []
    for sx, sy, sw, sh, area in _connected_components(mask):
        if area_min < area < area_max and sw > SEED_MIN_WIDTH_RATIO * w and sh > SEED_MIN_HEIGHT_RATIO * h:
            seeds.append((sx, sy, sw, sh))
    if not seeds:
        return []

    # 2) 用种子周围的边缘投影，把四条边推到真正的圆角框边界
    smooth = gray.filter(ImageFilter.GaussianBlur(2.0))
    boxes: list[tuple[int, int, int, int]] = []
    for sx, sy, sw, sh in seeds:
        inner_y0, inner_y1 = sy + 0.15 * sh, sy + sh - 0.15 * sh
        inner_x0, inner_x1 = sx + 0.12 * sw, sx + sw - 0.12 * sw

        xs, vals = _edge_x_profile(smooth, sx - 0.18 * sw, sx + 0.18 * sw, inner_y0, inner_y1)
        left = _pick_near(_peaks(xs, vals), sx, rel=0.45)
        xs, vals = _edge_x_profile(smooth, sx + sw - 0.08 * sw, sx + sw + 0.55 * sw, inner_y0, inner_y1)
        right = _pick_near(_peaks(xs, vals), sx + sw, rel=0.70)

        ys, vals = _edge_y_profile(smooth, inner_x0, inner_x1, sy - 1.25 * sh, sy + 0.15 * sh)
        top_candidates = _peaks(ys, vals)
        top = top_candidates[0][0] if top_candidates else None
        ys, vals = _edge_y_profile(smooth, inner_x0, inner_x1, sy + sh - 0.15 * sh, sy + sh + 0.62 * sh)
        bottom = _pick_near(_peaks(ys, vals), sy + sh, rel=0.45)

        if left is None or right is None or top is None or bottom is None:
            continue
        x0, x1 = sorted((max(0, left), min(w - 1, right)))
        y0, y1 = sorted((max(0, top), min(h - 1, bottom)))
        bw, bh = x1 - x0 + 1, y1 - y0 + 1
        if bw > 0.08 * w and bh > 0.03 * h:
            boxes.append((x0, y0, bw, bh))

    # 3) 阅读顺序：左列从上到下，再右列从上到下（和例图的 1/2、3/4/5 一致）
    boxes.sort(key=lambda b: (0 if b[0] + b[2] / 2 < w / 2 else 1, b[1], b[0]))
    return boxes


def _draw_overlay(img: Image.Image, boxes: list[tuple[int, int, int, int]]) -> Image.Image:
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
    if not crops:
        return
    pad = 16
    cell_w = 560
    scaled = []
    for crop in crops:
        cw, ch = crop.size
        nh = max(1, int(round(ch * cell_w / cw)))
        scaled.append(crop.resize((cell_w, nh), Image.LANCZOS))
    sheet_w = cell_w + pad * 2
    sheet_h = sum(im.height + pad for im in scaled) + pad
    sheet = Image.new("RGB", (sheet_w, sheet_h), (245, 246, 248))
    draw = ImageDraw.Draw(sheet)
    font = _pick_font(20)
    y = pad
    for image, label in zip(scaled, labels):
        sheet.paste(image, (pad, y))
        draw.rectangle((pad, y, pad + cell_w, y + 26), fill=(255, 255, 255))
        draw.text((pad + 6, y + 2), label, font=font, fill=(200, 30, 30))
        y += image.height + pad
    sheet.save(out_path, quality=92)


def _build_manifest(source: Path, img: Image.Image, boxes: list[tuple[int, int, int, int]]) -> dict:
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


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="检测并裁剪豆包手机版「多题」截图里的亮色候选题块（只依赖 Pillow）。")
    parser.add_argument("image", help="豆包多题截图（已去掉聊天 UI 的题目图）")
    parser.add_argument("--out", default="", help="输出目录（默认：<图片名>_多题切块）")
    parser.add_argument("--json", action="store_true", help="只向 stdout 输出 manifest JSON")
    args = parser.parse_args(argv)

    source = Path(args.image).expanduser().resolve()
    if not source.is_file():
        msg = f"图片不存在：{source}"
        print(
            json.dumps({"ok": False, "error": msg}, ensure_ascii=False) if args.json else msg,
            file=sys.stdout if args.json else sys.stderr,
        )
        return 1
    try:
        img = Image.open(source).convert("RGB")
    except Exception as exc:
        msg = f"读不到图片：{exc}"
        print(
            json.dumps({"ok": False, "error": msg}, ensure_ascii=False) if args.json else msg,
            file=sys.stdout if args.json else sys.stderr,
        )
        return 1

    boxes = detect_cards(img)
    if not boxes:
        msg = (
            "未检测到高亮候选块。请确认这张图是豆包手机版「多题」的亮框截图且已去掉聊天界面；"
            "普通无标注试卷照片请走常规整页录题流程，或直接由助手看图切块。"
        )
        if args.json:
            print(json.dumps({"ok": False, "error": msg}, ensure_ascii=False))
        else:
            print(msg, file=sys.stderr)
        return 1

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
        labels.append(f"card {idx}")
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
