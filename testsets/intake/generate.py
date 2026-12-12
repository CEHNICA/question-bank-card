"""Generate the intake-agent test corpus (synthetic pages + ground truth).

Run:  python testsets/intake/generate.py
Outputs one folder per case under testsets/intake/cases/<name>/ with
page.png and expected.json.  Pages are drawn programmatically so the true
question text and figure boxes are known by construction — no real exam
papers are shipped in the repo.
"""

from __future__ import annotations

import json
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

HERE = Path(__file__).resolve().parent
CASES = HERE / "cases"
W, H = 1600, 2200


def font(size=44, bold=False):
    candidates = [
        "C:/Windows/Fonts/msyhbd.ttc" if bold else "C:/Windows/Fonts/msyh.ttc",
        "C:/Windows/Fonts/simsun.ttc",
        "C:/Windows/Fonts/DejaVuSans.ttf",
    ]
    for path in candidates:
        try:
            return ImageFont.truetype(path, size)
        except OSError:
            continue
    return ImageFont.load_default()


def norm_box(box):
    x0, y0, x1, y1 = box
    return [round(x0 * 1000 / W, 1), round(y0 * 1000 / H, 1), round(x1 * 1000 / W, 1), round(y1 * 1000 / H, 1)]


def new_page(title):
    image = Image.new("RGB", (W, H), "white")
    draw = ImageDraw.Draw(image)
    f_title = font(52, bold=True)
    draw.text((120, 70), title, fill="black", font=f_title)
    return image, draw


def write_case(name, image, expected):
    folder = CASES / name
    folder.mkdir(parents=True, exist_ok=True)
    image.save(folder / "page.png")
    (folder / "expected.json").write_text(json.dumps(expected, ensure_ascii=False, indent=2), encoding="utf-8")
    print("generated", name)


def text3():
    image, draw = new_page("测试卷一")
    f = font(46)
    draw.text((120, 260), "1. 计算 12 + 34 × 2 的结果是（      ）。", fill="black", font=f)
    draw.text((120, 420), "2. 下列各数中，是质数的是（ ）。", fill="black", font=f)
    for i, opt in enumerate(["A. 21", "B. 29", "C. 33", "D. 39"]):
        draw.text((220 + (i % 2) * 560, 540 + (i // 2) * 90), opt, fill="black", font=f)
    draw.text((120, 800), "3. 一个长方形的长是 10 厘米，宽是 6 厘米，", fill="black", font=f)
    draw.text((120, 880), "求它的周长和面积，并写出计算过程。", fill="black", font=f)
    return image, {
        "questions": [
            {"number": 1, "stem": "计算 12 + 34 × 2 的结果是", "options": {}, "figures": []},
            {
                "number": 2,
                "stem": "下列各数中，是质数的是",
                "options": {"A": "21", "B": "29", "C": "33", "D": "39"},
                "figures": [],
            },
            {"number": 3, "stem": "长方形的长是 10 厘米，宽是 6 厘米", "options": {}, "figures": []},
        ]
    }


def geometry2():
    image, draw = new_page("测试卷二")
    f = font(46)
    small = font(38)
    draw.text((120, 240), "1. 如图，三角形 ABC 中，AB = AC，", fill="black", font=f)
    draw.text((120, 320), "BC = 8，求三角形 ABC 的面积。", fill="black", font=f)
    # Triangle with vertices A top, B bottom-left, C bottom-right.
    a, b, c = (700, 450), (400, 850), (1000, 850)
    draw.line([a, b, c, a], fill="black", width=6)
    draw.text((685, 400), "A", fill="black", font=small)
    draw.text((360, 865), "B", fill="black", font=small)
    draw.text((1010, 865), "C", fill="black", font=small)
    fig1 = norm_box((380, 430, 1040, 890))

    draw.text((120, 1020), "2. 如图，长方形 ABCD 的长为 12，", fill="black", font=f)
    draw.text((120, 1100), "宽为 7，求周长。", fill="black", font=f)
    draw.rectangle([420, 1220, 1080, 1620], outline="black", width=6)
    draw.text((405, 1180), "A", fill="black", font=small)
    draw.text((1090, 1180), "B", fill="black", font=small)
    draw.text((405, 1630), "D", fill="black", font=small)
    draw.text((1090, 1630), "C", fill="black", font=small)
    fig2 = norm_box((400, 1200, 1100, 1650))
    return image, {
        "questions": [
            {"number": 1, "stem": "三角形 ABC 中", "options": {}, "figures": [{"slot": "stem", "bbox": fig1}]},
            {"number": 2, "stem": "长方形 ABCD 的长为 12", "options": {}, "figures": [{"slot": "stem", "bbox": fig2}]},
        ]
    }


def twocolumn():
    image, draw = new_page("测试卷三（双栏）")
    f = font(42)
    left = ["1. 2 的 3 次方是（ ）。", "2. 8 的平方根是（ ）。"]
    right = ["3. 圆周率 π 约等于（ ）。", "4. 90 度角是（ ）。"]
    y = 300
    for line in left:
        draw.text((110, y), line, fill="black", font=f)
        y += 120
    y = 300
    for line in right:
        draw.text((850, y), line, fill="black", font=f)
        y += 120
    draw.text((110, 700), "5. 写出 1 到 5 的所有质数。", fill="black", font=f)
    return image, {
        "questions": [
            {"number": 1, "stem": "2 的 3 次方", "options": {}, "figures": []},
            {"number": 2, "stem": "8 的平方根", "options": {}, "figures": []},
            {"number": 3, "stem": "圆周率", "options": {}, "figures": []},
            {"number": 4, "stem": "90 度角", "options": {}, "figures": []},
            {"number": 5, "stem": "写出 1 到 5 的所有质数", "options": {}, "figures": []},
        ]
    }


def rotated180():
    image, expected = text3()
    return image.rotate(180), expected


def dense():
    # Small dense print: low effective resolution per glyph on a whole-page
    # read — the case where silent misreads are most likely.
    image, draw = new_page("测试卷五（密排小字）")
    f = font(30)
    lines = [
        "1. 已知函数 f(x) = 2x^3 - 3x^2 + 1，求它在 x = 2 处的切线方程，",
        "并说明单调区间；其中切线斜率 k = f'(2) = 24 - 12 = 12。",
        "2. 设集合 A = {x | x^2 - 5x + 6 < 0}，B = {x | 2x + 1 > 0}，",
        "求 A ∩ B，并写出 A ∪ B 的补集（在实数范围内）。",
        "3. 在坐标系中，直线 l: 3x + 4y - 12 = 0 与圆 (x-1)^2 + (y-2)^2 = 25",
        "相交于 P、Q 两点，求弦长 |PQ| 及圆心到直线的距离。",
        "4. 数列 {an} 满足 a1 = 2，a(n+1) = 3an + 1，求通项公式 an，",
        "并证明它等于 (3^n - 1) + 2·3^(n-1) 对一切正整数 n 成立。",
    ]
    y = 240
    for line in lines:
        draw.text((100, y), line, fill="black", font=f)
        y += 52
    return image, {
        "questions": [
            {"number": 1, "stem": "已知函数 f(x)", "options": {}, "figures": []},
            {"number": 2, "stem": "设集合 A", "options": {}, "figures": []},
            {"number": 3, "stem": "在坐标系中，直线 l", "options": {}, "figures": []},
            {"number": 4, "stem": "数列", "options": {}, "figures": []},
        ]
    }


def imageoptions():
    image, draw = new_page("测试卷四")
    f = font(46)
    small = font(40)
    draw.text((120, 240), "1. 下列图形中，是轴对称图形的是（ ）。", fill="black", font=f)
    figures = []
    labels = ["A", "B", "C", "D"]
    for i, label in enumerate(labels):
        x = 160 + i * 370
        y = 520
        if i == 0:  # isosceles-like triangle (symmetric)
            draw.polygon([(x + 90, y), (x, y + 170), (x + 180, y + 170)], outline="black", width=5)
        elif i == 1:  # parallelogram (not axisymmetric)
            draw.polygon([(x + 40, y), (x + 200, y), (x + 150, y + 170), (x - 10, y + 170)], outline="black", width=5)
        elif i == 2:  # circle (symmetric)
            draw.ellipse([x, y, x + 170, y + 170], outline="black", width=5)
        else:  # scalene triangle
            draw.polygon([(x + 30, y + 20), (x + 190, y + 60), (x + 60, y + 170)], outline="black", width=5)
        draw.text((x + 70, y + 190), label, fill="black", font=small)
        figures.append({"slot": label, "bbox": norm_box((x - 15, y - 15, x + 215, y + 185))})
    return image, {"questions": [{"number": 1, "stem": "轴对称图形", "options": {}, "figures": figures}]}


def main():
    builders = {
        "text3": text3,
        "geometry2": geometry2,
        "twocolumn": twocolumn,
        "rotated180": rotated180,
        "imageoptions": imageoptions,
        "dense": dense,
    }
    # Fix the accidental walrus-style tuple above in geometry2 by rebuilding cleanly.
    for name, build in builders.items():
        image, expected = build()
        write_case(name, image, expected)


if __name__ == "__main__":
    main()
