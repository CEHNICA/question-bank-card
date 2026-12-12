"""页面渲染、题图拼接与裁图。坐标均为页面归一化 0–1000。"""

from __future__ import annotations

import base64
import io
import math
import threading
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont, ImageOps

PAGE_LONG_SIDE = 3000  # 本地保存的原页图（读题、裁图用）
PREVIEW_LONG_SIDE = 2000  # 网页显示用
SEGMENT_GAP = 18
_FONT_LOCK = threading.Lock()


class NotAPdfFile(ValueError):
    """内容不是 PDF，只是文件名叫 .pdf。

    PyMuPDF 不只认 PDF：改名为 .pdf 的网页、PNG、SVG 都能打开，还会被赋予一个
    **假的页面尺寸**（HTML 恒为 400×600，图片按像素数当磅）。所以「能不能打开」
    不能证明它是 PDF。以前只判「能不能打开」，这样的文件会被当成一份正常卷子
    收下：库里记着 1 页，预览是一片空白（渲染出来只有一个灰阶），失败原因还说
    「本地文字层没有可靠题卡」——老师看到的是「切题坏了」，真实原因是文件根本
    不是 PDF。

    现实里最常见的一种是下载链接失效存下了 404 页面：内容是
    ``<!DOCTYPE html><html><body>404</body></html>``。
    """


# PyMuPDF 自报的实际格式 -> 老师看得懂的一句话。
_WRONG_PDF_FORMATS = {"HTML5": "这其实是一个网页", "Image": "这其实是一张图片", "SVG": "这其实是一张矢量图"}


def _not_pdf_message(pdf) -> str:
    actual = (pdf.metadata or {}).get("format") or "别的格式"
    what = _WRONG_PDF_FORMATS.get(actual, "这不是 PDF")
    return f"{what}，只是文件名叫 .pdf。请把原文件另存为真正的 PDF 再传；如果是试卷照片，直接上传照片即可。"


def render_source_page(source: Path, kind: str, page_idx: int, long_side: int = PAGE_LONG_SIDE) -> Image.Image:
    if kind == "image":
        if page_idx != 0:
            raise IndexError("图片只有 1 页")
        with Image.open(source) as raw:
            image = ImageOps.exif_transpose(raw)
            image.load()
            image = image.convert("RGB")
        if max(image.size) > long_side:
            image.thumbnail((long_side, long_side), Image.Resampling.LANCZOS)
        return image
    import pymupdf as fitz

    with fitz.open(source) as pdf:
        page = pdf[page_idx]
        scale = long_side / max(page.rect.width, page.rect.height)
        pixmap = page.get_pixmap(matrix=fitz.Matrix(scale, scale), alpha=False)
        return Image.frombytes("RGB", [pixmap.width, pixmap.height], pixmap.samples)


def page_sizes(source: Path, kind: str) -> list[dict]:
    if kind == "image":
        with Image.open(source) as raw:
            image = ImageOps.exif_transpose(raw)
            return [{"page_idx": 0, "width": image.width, "height": image.height}]
    import pymupdf as fitz

    with fitz.open(source) as pdf:
        if not pdf.is_pdf:
            raise NotAPdfFile(_not_pdf_message(pdf))
        return [
            {"page_idx": i, "width": round(p.rect.width, 2), "height": round(p.rect.height, 2)}
            for i, p in enumerate(pdf)
        ]


def _finite_box(bbox) -> tuple[float, float, float, float] | None:
    """四个有限的数字就算一个框；超出页面由 ``to_pixels`` 的 clamp 负责。

    以前这里直接 ``x0, y0, x1, y1 = bbox``：少一维、坐标是字符串、坐标是 None、
    NaN 或无穷，分别会抛「解包不够」「拿字符串比大小」「NaN 转整数」「无穷转整数」
    四种异常。调用方写的是 ``except ValueError``，其中三种根本接不住——一道题的
    配图框坏掉，整份卷子的识读就停在半路，而不是这一张图不出来。

    注意这里**不**拒绝超出 0–1000 的坐标：``figure_strip`` 加边距、
    ``stack_regions`` 收整段范围，都会故意算出负数或超过页宽的框，交给 clamp。
    """
    if not isinstance(bbox, (list, tuple)) or len(bbox) != 4:
        return None
    if any(type(value) not in {int, float} or not math.isfinite(value) for value in bbox):
        return None
    return (float(bbox[0]), float(bbox[1]), float(bbox[2]), float(bbox[3]))


def _croppable(bbox) -> tuple[float, float, float, float] | None:
    """再加一条：框确实落在这一页里面，否则裁不出东西。

    判定和 ``figure_claims.frame`` 一致，所以「这张图裁不出来」在清单、进编号、
    发请求三处是同一个答案，不会出现某一处说裁得出、另一处崩掉。
    """
    box = _finite_box(bbox)
    if box is None:
        return None
    x0, y0, x1, y1 = box
    return box if 0 <= x0 < x1 <= 1000 and 0 <= y0 < y1 <= 1000 else None


def to_pixels(bbox: list[float], size: tuple[int, int]) -> tuple[int, int, int, int]:
    box_in_page = _finite_box(bbox)
    if box_in_page is None:
        raise ValueError("配图范围格式不正确")
    width, height = size
    x0, y0, x1, y1 = box_in_page
    box = (
        max(0, min(width - 1, math.floor(x0 * width / 1000))),
        max(0, min(height - 1, math.floor(y0 * height / 1000))),
        max(1, min(width, math.ceil(x1 * width / 1000))),
        max(1, min(height, math.ceil(y1 * height / 1000))),
    )
    if box[2] <= box[0] or box[3] <= box[1]:
        raise ValueError("范围小于一个像素")
    return box


# 严格按自动识读给的框裁，一点余量都不留：框边一旦压在某行字上，裁出来那行字就只剩
# 半截。教材里最常见的是压在图注上——图注「第 N 题」被切成上半行（八下 #1048、
# #1034，九上第 205 题印出来那张反比例函数图，底部一整行坐标数字被切掉）。
#
# 所以自动框裁之前把边往外让一点，让到边上没有墨为止。原页长边 3000 像素，一行正文
# 约 40 像素，让 56 像素足够把一整行图注收进来；小分辨率截图按长边比例缩小余量。
# 人工在「配图」里框选/调整的框不走外扩，严格所见即所得（见 library.figure_file）。
FIGURE_CROP_SLACK_PX = 56
FIGURE_CROP_REF_LONG_SIDE = 3000
INK_MAX = 200  # 纯白扫描/PDF 页的默认墨迹上限；亮度高于这个算「白」。
_WHITE_PAPER_MIN = 235  # 纸底亮度 >= 此值按纯白页处理，沿用 INK_MAX。
_DARK_PAPER_MAX = 120  # 暗底照片/深色截图不做自动外扩。
_ADAPTIVE_CONTRAST = 48  # 偏灰/偏黄拍照纸底时，至少比纸底暗此值才算墨迹。


def _default_figure_slack(size: tuple[int, int]) -> int:
    long_side = max(size[0], size[1], 1)
    return min(FIGURE_CROP_SLACK_PX, max(16, round(long_side * FIGURE_CROP_SLACK_PX / FIGURE_CROP_REF_LONG_SIDE)))


def _perimeter_ink_threshold(gray: Image.Image, box: tuple[int, int, int, int]) -> int | None:
    """估算框四周纸底亮度并返回相对墨迹阈值；暗底图返回 None 表示不外扩。"""
    left, top, right, bottom = box
    width, height = gray.size
    left_c = max(0, min(width - 1, left))
    top_c = max(0, min(height - 1, top))
    right_c = max(left_c + 1, min(width, right))
    bottom_c = max(top_c + 1, min(height, bottom))
    samples = bytearray()
    samples.extend(gray.crop((left_c, top_c, right_c, top_c + 1)).tobytes())
    samples.extend(gray.crop((left_c, bottom_c - 1, right_c, bottom_c)).tobytes())
    samples.extend(gray.crop((left_c, top_c, left_c + 1, bottom_c)).tobytes())
    samples.extend(gray.crop((right_c - 1, top_c, right_c, bottom_c)).tobytes())
    if not samples:
        return INK_MAX
    ordered = sorted(samples)
    paper_luma = ordered[min(len(ordered) - 1, int(len(ordered) * 0.9))]
    if paper_luma < _DARK_PAPER_MAX:
        return None
    if paper_luma >= _WHITE_PAPER_MIN:
        return INK_MAX
    return max(0, min(INK_MAX, paper_luma - _ADAPTIVE_CONTRAST))


def crop_figure(
    page: Image.Image,
    box: tuple[int, int, int, int],
    slack: int | None = None,
    *,
    revert_unsettled: bool = False,
    min_top_y: int | None = None,
    max_bottom_y: int | None = None,
) -> Image.Image:
    """按框裁图，但把切到字的那几条边往外让开，让到边上干净为止。

    四条边各自独立判断：有墨的那条才让，别的边一动不动，所以整张图不会平白
    胀一圈。偏灰/带阴影的拍照图会先按框边纸底亮度自适应降阈值，避免把空白灰底
    当成墨迹导致四边无故外扩。

    当 ``revert_unsettled=True`` 时，若某条边让满余量后仍压着墨（例如延伸出框的
    坐标轴、射线、整张照片或黑边），说明不是被切半行的图注，撤回该边回到原框。
    当 ``min_top_y`` / ``max_bottom_y`` 给出时，顶边/底边外扩分别不超过对应像素
    坐标（防止向上吞掉题干正文行或向下吞掉外部图注）。
    """
    orig_left, orig_top, orig_right, orig_bottom = box
    width, height = page.size
    limit = _default_figure_slack(page.size) if slack is None else max(0, int(slack))
    if limit <= 0:
        return page.crop((orig_left, orig_top, orig_right, orig_bottom))

    roi_left = max(0, orig_left - limit)
    roi_top = max(0, orig_top - limit)
    roi_right = min(width, orig_right + limit)
    roi_bottom = min(height, orig_bottom + limit)
    if min_top_y is not None:
        roi_top = min(orig_top, max(roi_top, int(min_top_y)))
    if max_bottom_y is not None:
        roi_bottom = max(orig_bottom, min(roi_bottom, int(max_bottom_y)))
    gray = page.crop((roi_left, roi_top, roi_right, roi_bottom)).convert("L")

    left = orig_left - roi_left
    top = orig_top - roi_top
    right = orig_right - roi_left
    bottom = orig_bottom - roi_top
    rel_orig = (left, top, right, bottom)
    roi_w, roi_h = gray.size

    threshold = _perimeter_ink_threshold(gray, rel_orig)
    if threshold is None:
        return page.crop((orig_left, orig_top, orig_right, orig_bottom))

    def has_ink(strip_box: tuple[int, int, int, int]) -> bool:
        return gray.crop(strip_box).getextrema()[0] < threshold

    for _ in range(limit):
        grew = False
        if left > 0 and has_ink((left, top, left + 1, bottom)):
            left -= 1
            grew = True
        if right < roi_w and has_ink((right - 1, top, right, bottom)):
            right += 1
            grew = True
        if top > 0 and has_ink((left, top, right, top + 1)):
            top -= 1
            grew = True
        if bottom < roi_h and has_ink((left, bottom - 1, right, bottom)):
            bottom += 1
            grew = True
        if not grew:
            break

    if revert_unsettled:
        ro_l, ro_t, ro_r, ro_b = rel_orig
        if top < ro_t and has_ink((ro_l, top, ro_r, top + 1)):
            top = ro_t
        if bottom > ro_b and has_ink((ro_l, bottom - 1, ro_r, bottom)):
            bottom = ro_b
        if left < ro_l and has_ink((left, ro_t, left + 1, ro_b)):
            left = ro_l
        if right > ro_r and has_ink((right - 1, ro_t, right, ro_b)):
            right = ro_r

    return page.crop((roi_left + left, roi_top + top, roi_left + right, roi_top + bottom))


def stack_figure_pieces(pieces: list[tuple[Image.Image, tuple[int, int, int, int]]]) -> Image.Image:
    """Join the pieces of one figure (a table cut by a page break) into one image.

    pieces: (page image, pixel box) in reading order.  Each crop keeps its
    horizontal position on the page, so the columns of a table split across
    two pages line up again; pages of a different pixel width are scaled to
    the first one.  No gap: the halves meet like the uncut table.
    """
    if not pieces:
        raise ValueError("没有可拼接的配图")
    base_width = pieces[0][0].width
    placed = []
    for page, box in pieces:
        crop = page.crop(box).convert("RGB")
        scale = base_width / max(1, page.width)
        if abs(scale - 1) > 0.02:
            crop = crop.resize(
                (max(1, round(crop.width * scale)), max(1, round(crop.height * scale))), Image.Resampling.LANCZOS
            )
        placed.append((crop, round(box[0] * scale)))
    left_most = min(left for _, left in placed)
    width = max(left - left_most + crop.width for crop, left in placed)
    height = sum(crop.height for crop, _ in placed)
    canvas = Image.new("RGB", (width, height), "white")
    y = 0
    for crop, left in placed:
        canvas.paste(crop, (left - left_most, y))
        y += crop.height
    return canvas


def stack_regions(regions: list[dict], page_loader, marks: list[dict] | None = None) -> tuple[Image.Image, list[dict]]:
    """把一道题的若干原卷矩形自上而下拼成一张图。

    marks: [{"label": "图1", "page_idx": p, "bbox": [...]}] 画成细框加标签（只用于发给模型的图）。
    返回 (图像, 段落位置表)；段落位置表用于把模型给出的图内位置换回页面坐标。
    """
    pieces, layout = [], []
    for region in regions:
        page = page_loader(region["page_idx"])
        box = to_pixels(region["bbox"], page.size)
        piece = page.crop(box)
        if marks:
            draw = ImageDraw.Draw(piece)
            font = _font(max(18, piece.width // 40))
            for mark in marks:
                if mark["page_idx"] != region["page_idx"]:
                    continue
                mx0, my0, mx1, my1 = to_pixels(mark["bbox"], page.size)
                rect = (mx0 - box[0], my0 - box[1], mx1 - box[0], my1 - box[1])
                if rect[2] < 0 or rect[3] < 0 or rect[0] > piece.width or rect[1] > piece.height:
                    continue
                draw.rectangle(rect, outline=(0, 90, 255), width=max(2, piece.width // 500))
                label_xy = (max(0, rect[0]), max(0, rect[1] - font.size - 6))
                text_box = draw.textbbox(label_xy, mark["label"], font=font)
                draw.rectangle((text_box[0] - 3, text_box[1] - 2, text_box[2] + 3, text_box[3] + 2), fill=(0, 90, 255))
                draw.text(label_xy, mark["label"], fill=(255, 255, 255), font=font)
        pieces.append(piece)
        layout.append({"page_idx": region["page_idx"], "bbox": region["bbox"], "pixels": box})
    if not pieces:
        raise ValueError("没有可拼接的范围")
    if len(pieces) == 1 and pieces[0].mode == "RGB":
        piece = pieces[0]
        piece.info.clear()  # Match the fresh canvas, without carrying page metadata.
        layout[0].update(offset=0, height=piece.height)
        return piece, layout
    width = max(piece.width for piece in pieces)
    height = sum(piece.height for piece in pieces) + SEGMENT_GAP * (len(pieces) - 1)
    canvas = Image.new("RGB", (width, height), "white")
    y = 0
    draw = ImageDraw.Draw(canvas)
    for index, piece in enumerate(pieces):
        canvas.paste(piece, (0, y))
        layout[index]["offset"] = y
        layout[index]["height"] = piece.height
        y += piece.height
        if index < len(pieces) - 1:
            line_y = y + SEGMENT_GAP // 2
            draw.line((0, line_y, width, line_y), fill=(200, 200, 200), width=2)
            y += SEGMENT_GAP
    return canvas, layout


TRIM_MIN_BLANK = 30.0  # 页面坐标（0–1000）：底部空白至少这么高才裁掉
_TRIM_INK_LUT = tuple(255 if value < 170 else 0 for value in range(256))
_TRIM_MASK_LUT = tuple(255 if value > 40 else 0 for value in range(256))


def trim_regions(regions: list[dict], page_loader) -> list[dict]:
    """去掉每段范围底部的大片空白（解答题的作答空间）。有字迹（含手写）处保留。

    先二值化再缩小：直接缩小灰度图会把分式分母、下标这类细笔画平均成浅灰，
    被误判为空白而裁掉（实测：高考卷 V甲/V乙 的“乙”被切掉半截）。小段空白
    不值得冒险，只有底部空白足够大时才裁。
    """
    trimmed = []
    for region in regions:
        page = page_loader(region["page_idx"])
        box = to_pixels(region["bbox"], page.size)
        ink = page.crop(box).convert("L").point(_TRIM_INK_LUT)
        width, height = ink.size
        small = ink.resize((max(1, width // 4), max(1, height // 4)), Image.Resampling.BOX)
        sw, sh = small.size
        # Count thresholded pixels in native code; only rows below the last ink matter.
        mask = small.point(_TRIM_MASK_LUT).tobytes()
        minimum = max(2, sw // 300)
        last_ink = -1
        for y in reversed(range(sh)):
            if mask.count(b"\xff", y * sw, (y + 1) * sw) >= minimum:
                last_ink = y
                break
        x0, y0, x1, y1 = region["bbox"]
        if last_ink < 0:
            continue  # 整段空白
        keep = min(sh, last_ink + 1 + max(6, sh // 25)) / sh
        blank = (y1 - y0) * (1 - keep)
        if keep < 0.85 and blank >= TRIM_MIN_BLANK:
            y1 = y0 + (y1 - y0) * keep
        trimmed.append({"page_idx": region["page_idx"], "bbox": [x0, y0, x1, round(y1, 1)]})
    return trimmed or regions


def add_ruler(image: Image.Image, bands: int = 30) -> tuple[Image.Image, int]:
    """在左侧加一列带编号的横向刻度（01…），用于让模型报告"第几格"而不是坐标。"""
    margin = max(70, image.width // 16)
    ruled = Image.new("RGB", (image.width + margin, image.height), "white")
    ruled.paste(image, (margin, 0))
    draw = ImageDraw.Draw(ruled)
    band = image.height / bands
    font = _font(max(16, min(int(band * 0.7), margin // 2)))
    for index in range(bands):
        top = round(index * band)
        color = (220, 0, 0) if index % 2 == 0 else (0, 110, 0)
        draw.line((0, top, ruled.width, top), fill=color + (0,), width=1)
        draw.text((4, top + 2), f"{index + 1:02d}", fill=color, font=font)
    return ruled, bands


def band_to_page(layout: list[dict], band: int | float, bands: int, total_height: int) -> tuple[int, float] | None:
    """把刻度编号（1 起）换回 (页码, 页面 y 坐标)。"""
    y_pixel = (band - 1) * total_height / bands
    for segment in layout:
        if segment["offset"] - SEGMENT_GAP <= y_pixel < segment["offset"] + segment["height"]:
            local = max(0.0, y_pixel - segment["offset"])
            x0, y0, x1, y1 = segment["bbox"]
            fraction = local / max(1, segment["height"])
            return segment["page_idx"], y0 + fraction * (y1 - y0)
    return None


def jpeg_data_url(image: Image.Image, long_side: int = 2000, quality: int = 88) -> str:
    # convert returns an independent image, including for an RGB source.
    image = image.convert("RGB")
    if max(image.size) > long_side:
        image.thumbnail((long_side, long_side), Image.Resampling.LANCZOS)
    buffer = io.BytesIO()
    image.save(buffer, format="JPEG", quality=quality, optimize=True)
    return "data:image/jpeg;base64," + base64.b64encode(buffer.getvalue()).decode("ascii")


_FONT_CACHE: dict[int, ImageFont.ImageFont] = {}


STRIP_TILE_HEIGHT = 560  # 每幅候选图归一到这个高度（页面短边单位）
STRIP_GAP = 24
STRIP_MAX_ZOOM = 3.0


def figure_strip(page_loader, figures: list[dict]) -> Image.Image | None:
    """Crop every candidate figure on its own, scale them to one height, number them.

    按题卡范围整段裁（``stack_regions``）在范围接近整页时会失效：跨栏大题、题组
    的范围能到页面的七成以上，那张候选在整段图里只剩几十像素，模型看不清就答
    「不是印刷插图」——实测 shengliesans 第 7 题就是这样被误否的。这里每张单独
    裁、按自己的尺寸放大再横排，每一幅都看得清。

    任何一幅的 bbox 裁不出图就返回 None，调用方必须放弃这次提问：发一张缺图的
    裁图等于让模型对着不存在的东西回答，它的「不是印刷插图」会读起来像结论。
    框写得不对（少一维、坐标是字符串或 None、NaN、无穷、超出页面）同样算裁不出图，
    一律返回 None 而不是往上抛——这条承诺以前只对「坐标反了」成立。
    """
    tiles = []
    for index, figure in enumerate(figures, 1):
        box_in_page = _croppable(figure.get("bbox"))
        if box_in_page is None:
            return None
        try:
            page = page_loader(figure.get("page_idx"))
            width, height = page.size
        except (LookupError, AttributeError, TypeError, ValueError):
            # 页取不出来（页码越界、缓存损坏、page_loader 拿到不是图像的东西），
            # 同样是不给图，而不是让整条流水线带着这一道题崩掉。
            return None
        x0, y0, x1, y1 = box_in_page
        pad = max(2.0, (y1 - y0) * 0.04)
        box = (
            max(0, min(width - 1, math.floor((x0 - pad) * width / 1000))),
            max(0, min(height - 1, math.floor((y0 - pad) * height / 1000))),
            max(1, min(width, math.ceil((x1 + pad) * width / 1000))),
            max(1, min(height, math.ceil((y1 + pad) * height / 1000))),
        )
        if box[2] <= box[0] or box[3] <= box[1]:
            return None
        tiles.append((index, page.crop(box).convert("RGB")))
    if not tiles:
        return None

    scaled = []
    for index, tile in tiles:
        factor = min(STRIP_MAX_ZOOM, STRIP_TILE_HEIGHT / max(1, tile.height))
        if abs(factor - 1) > 0.01:
            tile = tile.resize((max(1, round(tile.width * factor)), STRIP_TILE_HEIGHT), Image.Resampling.LANCZOS)
        scaled.append((index, tile))
    canvas = Image.new(
        "RGB", (sum(tile.width for _, tile in scaled) + STRIP_GAP * (len(scaled) + 1), STRIP_TILE_HEIGHT), "white"
    )
    draw = ImageDraw.Draw(canvas)
    font = _font(max(24, STRIP_TILE_HEIGHT // 12))
    x = STRIP_GAP
    for index, tile in scaled:
        canvas.paste(tile, (x, 0))
        draw.rectangle(
            [x, 0, x + tile.width - 1, STRIP_TILE_HEIGHT - 1], outline=(0, 90, 255), width=max(3, tile.width // 300)
        )
        draw.rectangle([x, 0, x + font.size + 26, font.size + 12], fill=(0, 90, 255))
        draw.text((x + 12, 6), str(index), fill=(255, 255, 255), font=font)
        x += tile.width + STRIP_GAP
    return canvas


CLEAN_CROP_PAD_RATIO = 0.01
CLEAN_CROP_MAX_PAD_PX = 8
INK_BATCH_SIZE = 4
INK_BATCH_WIDE_RATIO = 3.5
INK_BATCH_MAX_SIDE = 1800
INK_BATCH_HEADER_PX = 36
INK_BATCH_GAP_PX = 18


def crop_candidate_clean(
    page_loader,
    figure: dict,
    *,
    pad_ratio: float = CLEAN_CROP_PAD_RATIO,
    max_pad_px: int = CLEAN_CROP_MAX_PAD_PX,
    min_short_side: int = 0,
    max_zoom: float = 3.0,
) -> Image.Image | None:
    """干净裁出单张候选图：极小留白、不画蓝框、不压编号、不触发 56px 外扩。"""
    if not isinstance(figure, dict):
        return None
    box_in_page = _croppable(figure.get("bbox"))
    if box_in_page is None:
        return None
    try:
        page = page_loader(figure.get("page_idx"))
        width, height = page.size
    except (LookupError, AttributeError, TypeError, ValueError, OSError):
        return None
    x0, y0, x1, y1 = box_in_page
    px0 = max(0, min(width - 1, math.floor(x0 * width / 1000)))
    py0 = max(0, min(height - 1, math.floor(y0 * height / 1000)))
    px1 = max(1, min(width, math.ceil(x1 * width / 1000)))
    py1 = max(1, min(height, math.ceil(y1 * height / 1000)))
    if px1 <= px0 or py1 <= py0:
        return None
    pad_x = min(max_pad_px, max(1, round((px1 - px0) * pad_ratio))) if max_pad_px > 0 else 0
    pad_y = min(max_pad_px, max(1, round((py1 - py0) * pad_ratio))) if max_pad_px > 0 else 0
    crop_box = (max(0, px0 - pad_x), max(0, py0 - pad_y), min(width, px1 + pad_x), min(height, py1 + pad_y))
    if crop_box[2] <= crop_box[0] or crop_box[3] <= crop_box[1]:
        return None
    try:
        crop = page.crop(crop_box).convert("RGB")
    except (AttributeError, TypeError, ValueError, OSError):
        return None
    if min_short_side > 0 and min(crop.width, crop.height) < min_short_side:
        factor = min(max_zoom, min_short_side / max(1, min(crop.width, crop.height)))
        if max(crop.width, crop.height) * factor > INK_BATCH_MAX_SIDE:
            factor = INK_BATCH_MAX_SIDE / max(1, max(crop.width, crop.height))
        if factor > 1.02:
            crop = crop.resize(
                (max(1, round(crop.width * factor)), max(1, round(crop.height * factor))), Image.Resampling.LANCZOS
            )
    return crop


def _render_batch_sheet(tiles: list[tuple[dict, Image.Image]], *, layout: str) -> dict:
    gap = INK_BATCH_GAP_PX
    header_h = INK_BATCH_HEADER_PX
    font = _font(max(18, header_h - 14))
    count = len(tiles)
    if layout == "stack":
        cols, rows = 1, count
        max_cell_w = INK_BATCH_MAX_SIDE - 2 * gap
        max_cell_h = max(160, (INK_BATCH_MAX_SIDE - gap * (rows + 1) - rows * header_h) // rows)
    elif count <= 2:
        cols, rows = count, 1
        max_cell_w = max(240, (INK_BATCH_MAX_SIDE - gap * (cols + 1)) // cols)
        max_cell_h = INK_BATCH_MAX_SIDE - 2 * gap - header_h
    else:
        cols, rows = 2, 2
        max_cell_w = max(240, (INK_BATCH_MAX_SIDE - gap * (cols + 1)) // cols)
        max_cell_h = max(200, (INK_BATCH_MAX_SIDE - gap * (rows + 1) - rows * header_h) // rows)

    fitted: list[tuple[dict, Image.Image]] = []
    for candidate, tile in tiles:
        scale_down = min(1.0, max_cell_w / max(1, tile.width), max_cell_h / max(1, tile.height))
        min_target_w = min(max_cell_w, 360)
        min_target_h = min(max_cell_h, 240)
        scale_up = min(3.0, max_cell_w / max(1, tile.width), max_cell_h / max(1, tile.height))
        scale = scale_up if tile.width < min_target_w and tile.height < min_target_h and scale_up > 1.05 else scale_down
        if abs(scale - 1.0) > 0.02:
            tile = tile.resize(
                (max(1, round(tile.width * scale)), max(1, round(tile.height * scale))), Image.Resampling.LANCZOS
            )
        fitted.append((candidate, tile))

    col_widths = [0] * cols
    row_heights = [0] * rows
    for idx, (_candidate, tile) in enumerate(fitted):
        r, c = divmod(idx, cols)
        col_widths[c] = max(col_widths[c], tile.width, 160)
        row_heights[r] = max(row_heights[r], tile.height + header_h)

    canvas_w = sum(col_widths) + gap * (cols + 1)
    canvas_h = sum(row_heights) + gap * (rows + 1)
    canvas = Image.new("RGB", (canvas_w, canvas_h), "white")
    draw = ImageDraw.Draw(canvas)

    items = []
    y_offsets = []
    y_cursor = gap
    for r in range(rows):
        y_offsets.append(y_cursor)
        y_cursor += row_heights[r] + gap
    x_offsets = []
    x_cursor = gap
    for c in range(cols):
        x_offsets.append(x_cursor)
        x_cursor += col_widths[c] + gap

    for idx, (candidate, tile) in enumerate(fitted, 1):
        r, c = divmod(idx - 1, cols)
        cell_x = x_offsets[c]
        cell_y = y_offsets[r]
        cell_w = col_widths[c]
        # 编号写在图外独立浅灰标题条上，不压原图、不画蓝框。
        draw.rectangle([cell_x, cell_y, cell_x + cell_w - 1, cell_y + header_h - 1], fill=(241, 245, 249))
        draw.line([(cell_x, cell_y + header_h - 1), (cell_x + cell_w - 1, cell_y + header_h - 1)], fill=(203, 213, 225))
        draw.text(
            (cell_x + 10, cell_y + max(2, (header_h - font.size) // 2 - 1)), f"图 {idx}", fill=(15, 23, 42), font=font
        )
        paste_x = cell_x + (cell_w - tile.width) // 2
        paste_y = cell_y + header_h + 2
        canvas.paste(tile, (paste_x, paste_y))
        items.append({"index": idx, "label": str(candidate.get("label") or ""), "candidate": candidate})

    return {"image": canvas, "items": items, "layout": layout}


def _balanced_chunks(items: list, max_size: int) -> list[list]:
    """把候选均匀分成不超过 ``max_size`` 的批次（例如 10 -> 4 + 3 + 3，避免出现孤零零的 1 张尾批）。"""
    total = len(items)
    if total == 0:
        return []
    batches = math.ceil(total / max_size)
    base, extra = divmod(total, batches)
    chunks: list[list] = []
    cursor = 0
    for idx in range(batches):
        size = base + (1 if idx < extra else 0)
        chunks.append(items[cursor : cursor + size])
        cursor += size
    return chunks


def figure_batch_sheets(page_loader, candidates: list[dict], *, batch_size: int = INK_BATCH_SIZE) -> list[dict]:
    """按 3–4 张分批拼出带外部白边编号的候选图；超宽扁图自动改为竖排，防止缩放压糊。"""
    step = max(1, min(4, int(batch_size or INK_BATCH_SIZE)))
    normal: list[tuple[dict, Image.Image]] = []
    wide: list[tuple[dict, Image.Image]] = []
    for candidate in candidates or []:
        crop = crop_candidate_clean(page_loader, candidate)
        if crop is None:
            continue
        if crop.width / max(1, crop.height) > INK_BATCH_WIDE_RATIO:
            wide.append((candidate, crop))
        else:
            normal.append((candidate, crop))

    sheets: list[dict] = []
    for chunk in _balanced_chunks(normal, step):
        sheets.append(_render_batch_sheet(chunk, layout="grid"))
    wide_step = min(3, step)
    for chunk in _balanced_chunks(wide, wide_step):
        sheets.append(_render_batch_sheet(chunk, layout="stack"))
    return sheets


def is_dark_ui_box(crop: Image.Image | None) -> bool:
    """识别手机相册黑边、暗色工具栏等明显不属于试题插图的暗色候选框。

    保留黑板、深色护眼模式或视频截图中的白线/彩色几何插图，交由看图分类器进一步判断。
    """
    if crop is None:
        return False
    rgb = crop.convert("RGB")
    gray = rgb.convert("L")
    orig_w, orig_h = gray.size
    if orig_w <= 0 or orig_h <= 0:
        return False
    if max(gray.size) > 160:
        rgb = rgb.copy()
        rgb.thumbnail((160, 160), Image.Resampling.BILINEAR)
        gray = gray.copy()
        gray.thumbnail((160, 160), Image.Resampling.BILINEAR)
    w, h = gray.size
    if w <= 0 or h <= 0:
        return False
    pixels = gray.tobytes()
    total = len(pixels)
    if total == 0:
        return False
    mean_luma = sum(pixels) / total
    dark_ratio = sum(1 for v in pixels if v < 95) / total
    white_ratio = sum(1 for v in pixels if v >= 220) / total
    border_vals: list[int] = []
    for y in range(h):
        row_off = y * w
        if y < 2 or y >= h - 2:
            border_vals.extend(pixels[row_off : row_off + w])
        else:
            border_vals.extend(pixels[row_off : row_off + min(2, w)])
            if w > 2:
                border_vals.extend(pixels[row_off + max(0, w - 2) : row_off + w])
    border_dark_ratio = sum(1 for v in border_vals if v < 100) / max(1, len(border_vals))
    looks_dark = (
        (mean_luma < 35 and white_ratio < 0.12)
        or (border_dark_ratio >= 0.78 and dark_ratio >= 0.65 and white_ratio < 0.15)
        or (dark_ratio >= 0.85 and white_ratio < 0.08 and mean_luma < 95)
    )
    if not looks_dark:
        return False
    # 细长横向深色条（如手机顶部状态栏、底部导航/播放器控制条）直接判为暗色 UI。
    if (orig_w / max(1, orig_h)) >= 3.2 and mean_luma < 55:
        return True
    rgb_bytes = rgb.tobytes()
    chroma_count = 0
    for offset in range(0, len(rgb_bytes), 3):
        r, g, b = rgb_bytes[offset], rgb_bytes[offset + 1], rgb_bytes[offset + 2]
        if max(r, g, b) - min(r, g, b) >= 35:
            chroma_count += 1
    chroma_ratio = chroma_count / total
    y_lo, y_hi = max(1, int(h * 0.15)), max(2, min(h - 1, int(h * 0.85)))
    x_lo, x_hi = max(1, int(w * 0.05)), max(2, min(w - 1, int(w * 0.95)))
    if y_hi > y_lo and x_hi > x_lo:
        interior_total = (y_hi - y_lo) * (x_hi - x_lo)
        bright_thresh = max(155, int(mean_luma) + 70)
        interior_bright = 0
        interior_edges = 0
        for y in range(y_lo, y_hi):
            row = y * w
            for x in range(x_lo, x_hi):
                v = pixels[row + x]
                if v >= bright_thresh:
                    interior_bright += 1
                if (
                    abs(v - pixels[row + x - 1]) >= 55
                    or abs(v - pixels[row + x + 1]) >= 55
                    or abs(v - pixels[row - w + x]) >= 55
                    or abs(v - pixels[row + w + x]) >= 55
                ):
                    interior_edges += 1
        interior_bright_ratio = interior_bright / interior_total
        interior_edge_ratio = interior_edges / interior_total
        if interior_edge_ratio >= 0.025 and (interior_bright_ratio >= 0.010 or chroma_ratio >= 0.25):
            return False
    return True


def _font(size: int):
    with _FONT_LOCK:
        if size in _FONT_CACHE:
            return _FONT_CACHE[size]
        for name in (
            "msyh.ttc",
            "simhei.ttf",
            "PingFang.ttc",
            "NotoSansCJK-Regular.ttc",
            "DejaVuSans.ttf",
            "arial.ttf",
        ):
            try:
                font = ImageFont.truetype(name, size)
                break
            except OSError:
                continue
        else:
            font = ImageFont.load_default(size=size)
        _FONT_CACHE[size] = font
        return font


def render_grid_overlay(path: Path) -> bytes:
    """在内存副本上绘制 0–1000 归一化坐标网格，不修改磁盘上的原页缓存文件。"""
    with Image.open(path) as raw:
        canvas = ImageOps.exif_transpose(raw).convert("RGBA")
    width, height = canvas.size
    overlay = Image.new("RGBA", (width, height), (0, 0, 0, 0))
    draw = ImageDraw.Draw(overlay)
    font = _font(max(16, min(width, height) // 55))
    major_color = (220, 48, 48, 120)
    minor_color = (220, 48, 48, 55)
    label_bg = (255, 255, 255, 195)
    label_fg = (180, 20, 20, 235)
    for tick in range(50, 1000, 50):
        x = round(tick * width / 1000)
        y = round(tick * height / 1000)
        is_major = tick % 100 == 0
        color = major_color if is_major else minor_color
        line_width = 2 if is_major else 1
        draw.line([(x, 0), (x, height)], fill=color, width=line_width)
        draw.line([(0, y), (width, y)], fill=color, width=line_width)
        if is_major:
            label = str(tick)
            box_x = draw.textbbox((0, 0), label, font=font)
            tw, th = box_x[2] - box_x[0], box_x[3] - box_x[1]
            draw.rectangle([x + 2, 2, x + tw + 8, th + 8], fill=label_bg)
            draw.text((x + 5, 4), label, fill=label_fg, font=font)
            draw.rectangle([2, y + 2, tw + 8, y + th + 8], fill=label_bg)
            draw.text((5, y + 4), label, fill=label_fg, font=font)
    result = Image.alpha_composite(canvas, overlay).convert("RGB")
    buffer = io.BytesIO()
    result.save(buffer, format="JPEG", quality=88)
    return buffer.getvalue()
