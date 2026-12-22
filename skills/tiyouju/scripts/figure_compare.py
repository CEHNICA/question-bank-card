"""配图清稿对照图生成器：左原图、右清稿。

用法：
  python figure_compare.py single --orig a.png --clean b.png --out single.png [--title "第98题 正方体"]
  python figure_compare.py batch  --manifest manifest.json --out table.png [--title "批量对照表"]
"""

import argparse
import json
import os
import sys

from PIL import Image, ImageDraw, ImageFont

FONT_CANDIDATES = [
    r"C:\Windows\Fonts\msyhbd.ttc",
    r"C:\Windows\Fonts\msyh.ttc",
    r"C:\Windows\Fonts\simhei.ttf",
    r"C:\Windows\Fonts\simsun.ttc",
]
REG_FONT_CANDIDATES = [r"C:\Windows\Fonts\msyh.ttc", r"C:\Windows\Fonts\simhei.ttf", r"C:\Windows\Fonts\simsun.ttc"]

BG = (255, 255, 255)
LINE = (40, 40, 40)
HEAD_BG = (242, 244, 247)
MUTED = (110, 110, 110)
PH = (250, 250, 250)  # 原图/清稿占位底色


def pick_font(cands, size):
    for p in cands:
        if os.path.exists(p):
            try:
                return ImageFont.truetype(p, size)
            except Exception:
                pass
    return ImageFont.load_default()


def fit_image(path, box_w, box_h, pad=10):
    """把图片等比缩放到 box 内，返回 RGB 图与居中偏移。"""
    im = Image.open(path).convert("RGB")
    w, h = im.size
    tw, th = box_w - pad * 2, box_h - pad * 2
    scale = min(tw / w, th / h)
    nw, nh = max(1, int(w * scale)), max(1, int(h * scale))
    im = im.resize((nw, nh), Image.LANCZOS)
    return im, (box_w - nw) // 2, (box_h - nh) // 2


def draw_top(draw, x, y, w, h, text, font, fill=(150, 150, 150)):
    """在每个图格顶部画一个小标签（左=原图，右=清稿）。"""
    draw.rectangle([x, y, x + w, y + h], fill=fill)
    draw.text((x + 8, y + 3), text, font=font, fill=(255, 255, 255))


def cmd_single(args):
    title_h = 64
    gap = 24
    pad = 28
    cell = 620  # 每张图展示框边长
    tag_h = 34
    W = pad * 2 + cell * 2 + gap
    H = title_h + pad + tag_h + cell + pad
    canvas = Image.new("RGB", (W, H), BG)
    d = ImageDraw.Draw(canvas)
    f_title = pick_font(FONT_CANDIDATES, 30)
    f_tag = pick_font(REG_FONT_CANDIDATES, 20)

    title = args.title or "原图 vs 清稿图"
    d.text((pad, (title_h - 34) // 2), title, font=f_title, fill=(20, 20, 20))
    d.line([(pad, title_h - 2), (W - pad, title_h - 2)], fill=(210, 210, 210), width=2)

    top = title_h + pad
    for i, (path, tag, col) in enumerate([(args.orig, "原图", (120, 120, 120)), (args.clean, "清稿图", (52, 110, 52))]):
        cx = pad + i * (cell + gap)
        d.text((cx + 2, top + 2), tag, font=f_tag, fill=col)
        box_top = top + tag_h
        d.rectangle([cx, box_top, cx + cell, box_top + cell], fill=BG, outline=(225, 225, 225), width=1)
        im, ox, oy = fit_image(path, cell, cell)
        canvas.paste(im, (cx + ox, box_top + oy))

    canvas.save(args.out, "PNG")
    print("saved", args.out, canvas.size)


def cmd_batch(args):
    here = os.path.dirname(os.path.abspath(args.manifest))
    with open(args.manifest, encoding="utf-8") as f:
        payload = json.load(f)
    if isinstance(payload, dict) and isinstance(payload.get("items"), list):
        items = []
        for raw in payload["items"]:
            if not isinstance(raw, dict):
                continue
            clean_name = raw.get("target") or raw.get("source") or f"{raw.get('id', '')}.png"
            title = f"第{raw.get('number')}题 · 图{raw.get('figure_number')}"
            source_name = str(raw.get("source_filename") or "").strip()
            caption = str(raw.get("caption") or "").strip()
            if source_name:
                title += f"\n{source_name}"
            if caption:
                title += f"\n图注：{caption}"
            note = f"{raw.get('id', '')}\n{raw.get('slot', '')}".strip()
            items.append(
                {
                    "id": raw.get("id", ""),
                    "title": title,
                    "orig": raw.get("source", ""),
                    "clean": clean_name,
                    "note": note,
                }
            )
    elif isinstance(payload, list):
        items = payload
    else:
        print("manifest is invalid", file=sys.stderr)
        return 1
    if not items:
        print("manifest is empty", file=sys.stderr)
        return 1

    f_title = pick_font(FONT_CANDIDATES, 28)
    f_cell = pick_font(REG_FONT_CANDIDATES, 19)
    f_id = pick_font(FONT_CANDIDATES, 22)
    f_note = pick_font(REG_FONT_CANDIDATES, 18)

    cols = [("序号", 230), ("原图", 360), ("清稿图", 360), ("核对备注", 300)]
    table_w = sum(w for _, w in cols)
    pad = 24
    row_h = 300
    head_h = 46
    title_h = 62 if args.title else 0
    W = table_w + pad * 2
    H = title_h + head_h + row_h * len(items) + pad
    canvas = Image.new("RGB", (W, H), BG)
    d = ImageDraw.Draw(canvas)

    if args.title:
        d.text((pad, (title_h - 32) // 2), args.title, font=f_title, fill=(20, 20, 20))

    y = title_h
    x = pad
    for name, w in cols:
        d.rectangle([x, y, x + w, y + head_h], fill=HEAD_BG, outline=LINE, width=1)
        d.text((x + 12, y + 11), name, font=f_id, fill=(30, 30, 30))
        x += w
    y += head_h

    for idx, it in enumerate(items, 1):
        x = pad
        # 序号列：题号 + 标题
        d.rectangle([x, y, x + cols[0][1], y + row_h], fill=BG, outline=LINE, width=1)
        d.text((x + 12, y + 12), str(it.get("id", idx)), font=f_id, fill=(20, 20, 20))
        ty = y + 48
        for line in str(it.get("title", "")).split("\n"):
            if ty > y + row_h - 26:
                break
            d.text((x + 12, ty), line, font=f_cell, fill=(70, 70, 70))
            ty += 26
        x += cols[0][1]

        # 图片列：原图 / 清稿（顶部留一条标签栏，不压图）
        tag_h = 32
        for key, tag, col in [("orig", "原图", (120, 120, 120)), ("clean", "清稿图", (52, 110, 52))]:
            cw = cols[1][1] if key == "orig" else cols[2][1]
            d.rectangle([x, y, x + cw, y + row_h], fill=BG, outline=LINE, width=1)
            d.text((x + 10, y + 4), tag, font=f_note, fill=col)
            p = it.get(key, "")
            full = p if os.path.isabs(p) else os.path.join(here, p)
            if p and os.path.exists(full):
                im, ox, oy = fit_image(full, cw, row_h - tag_h, pad=10)
                canvas.paste(im, (x + ox, y + tag_h + oy))
            else:
                d.text((x + 12, y + tag_h + 8), "（缺图）", font=f_cell, fill=(190, 60, 60))
            x += cw

        # 备注列
        d.rectangle([x, y, x + cols[3][1], y + row_h], fill=BG, outline=LINE, width=1)
        ty = y + 12
        for line in str(it.get("note", "")).split("\n"):
            if ty > y + row_h - 24:
                break
            d.text((x + 10, ty), line, font=f_note, fill=(60, 60, 60))
            ty += 24
        y += row_h

    canvas.save(args.out, "PNG")
    print("saved", args.out, canvas.size)


def configure_streams():
    """避免 Windows 非 UTF-8 控制台在打印中文输出路径时抛 UnicodeEncodeError。"""
    for stream in (sys.stdout, sys.stderr):
        reconfigure = getattr(stream, "reconfigure", None)
        if callable(reconfigure):
            reconfigure(encoding="utf-8", errors="replace")


def main():
    configure_streams()
    ap = argparse.ArgumentParser(description="原图 / 清稿图对照表生成器")
    sub = ap.add_subparsers(dest="cmd", required=True)

    s = sub.add_parser("single")
    s.add_argument("--orig", required=True)
    s.add_argument("--clean", required=True)
    s.add_argument("--out", required=True)
    s.add_argument("--title", default="")
    s.set_defaults(func=cmd_single)

    b = sub.add_parser("batch")
    b.add_argument("--manifest", required=True)
    b.add_argument("--out", required=True)
    b.add_argument("--title", default="")
    b.set_defaults(func=cmd_batch)

    args = ap.parse_args()
    os.makedirs(os.path.dirname(os.path.abspath(args.out)), exist_ok=True)
    sys.exit(args.func(args) or 0)


if __name__ == "__main__":
    main()
