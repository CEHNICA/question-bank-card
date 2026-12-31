"""Whole-page single-pass structured intake helpers.

The fast intake mode sends exactly one structured request per page.  When
MinerU blocks are available the page is drawn with numbered block boxes and
the model only has to reference ``block_ids`` (the box geometry comes from
those blocks); otherwise the model returns ordinary boxes as a fallback.
Rule-based audit lives here too; the coordinator in ``intake_agent`` owns
database writes, call budgeting and local re-reads of flagged cards.
"""

from __future__ import annotations

import json
import re
from difflib import SequenceMatcher

from PIL import ImageDraw, ImageFont

from . import imaging, qtypes, segment, tables, textnorm

BLOCK_PROMPT = """你是题有据的试卷结构化录入员。页面上的彩色框和数字是版面块编号，下方按 seq 给出块列表（[id|type|bbox 0-1000|文字]）。请结合原页图像与版面块，按阅读顺序提取本页所有独立印刷题目，直接生成结构化题卡，严格输出一个 JSON 对象。

【输出字段】
{"questions":[{"number":1,"section":"","question_type":"single_choice","block_ids":[12,13],"stem":"...","options":{"A":"...","B":"...","C":"...","D":"..."},"printed_answer":"","printed_analysis":"","confidence":0.95,"warnings":[]}],"warnings":[]}

【规则】
1. 阅读顺序：单栏自上而下；多栏先左栏再右栏。每道独立印刷题目一条；题号写整数 number。不要把栏目名、页眉页脚、页码、纯讲解正文当题。
2. 每道题必须给 block_ids：把属于这道题的题干、小问、选项、配图的全部块编号都列进去，按阅读顺序；题框由这些块边界自动合并，不要自己输出坐标。若一道题包含图像选项，也把对应选项文字块与图片块都列入 block_ids。若一个块混合了标题/相邻题/上一题选项等无法拆干净，保留该块并在 warnings 写明“块X混合…”。块列表文字只是 OCR 参考：公式、上下标、分数、指数、字母、数字和选项正文必须以原图为准；OCR 漏字或识别错误时不要照抄，要按原图写对。
3. section 只填本页实际印刷的最近一道大题/栏目标题原文（如“二、多选题：本题共3小题……”“三、填空题：本题共3小题……”）；本页未印出标题就留空字符串，不要猜上一页或下一页的标题。
4. question_type 只能是 single_choice / multiple_choice / fill_blank / free_response / true_false / unknown。选项必须分别放进 options；填空题看题干空位/横线，不看选项数。选项是图片时，options 可省略或对应键留空，但必须把选项图片块列入 block_ids。
5. stem 只写题干原文（含小问和公式，不含题号、选项正文、印刷答案/解析/解答）。看不清写 "[无法辨认]" 并写 warnings，不要凭常识补全。公式用 LaTeX，行内 $...$；保留上下标、分数、根号、正负号、指数、集合、向量字重（\\boldsymbol{...} / \\overrightarrow{...}）。
6. printed_answer / printed_analysis：只有原图明确印有【答案】【分析】【解答】【解析】【考点】等才填，并保持原样；本页没有印就都留空字符串，绝不自行解题或编造。
7. 忽略手写、批改、纸夹、桌面和阴影；手写答案不是印刷答案，绝不要抄进 stem 或 printed_answer。confidence 取 0–1，疑点写 warnings。
8. 若本页第一题是上一页最后一题的续写，设 "continued": true；知道上页末题号就沿用该题号，不知道时题号填 0，系统会并入上页末题；否则不要设置 continued。
9. 本任务只做抄录与选块，不要解题或验算选项对错，也不要在思考中整段复述题干或预演完整 JSON；核对清符号后直接输出紧凑 JSON，避免超长截断。
10. 只输出 JSON，不要 Markdown 代码块，不要解释。
"""

VISION_PROMPT = """你是题有据的试卷结构化录入员。只看这一页原卷图像，按阅读顺序提取本页所有独立印刷题目，直接生成结构化题卡，严格输出一个 JSON 对象。

【输出字段】
{"questions":[{"number":1,"section":"","question_type":"single_choice","boxes":[[x0,y0,x1,y1]],"stem":"...","options":{"A":"...","B":"...","C":"...","D":"..."},"printed_answer":"","printed_analysis":"","figures":[{"slot":"stem","bbox":[x0,y0,x1,y1]}],"confidence":0.95,"warnings":[]}],"warnings":[]}

【结构化规则】
1. 阅读顺序：单栏自上而下；多栏先左栏再右栏。每道独立印刷题目一条；题号写整数 number。不要把栏目名、页眉页脚、页码、纯讲解正文或手写内容当题。
2. section 只填本页实际印刷的最近一道大题/栏目标题原文（如“二、多选题：本题共3小题……”“三、填空题：本题共3小题……”）；本页未印出标题就留空字符串，不要猜上一页或下一页的标题。
3. question_type 只能是 single_choice / multiple_choice / fill_blank / free_response / true_false / unknown 之一。选择题（选项 A/B/C/D…）必须把选项正文放入 options 对应字母，绝不要把选项留在 stem；选项是图片时 options 可省略，图框 slot 用对应字母；填空题看题干是否有空位/横线（不是看选项数）；解答题用 free_response。
4. stem 只写题干原文（含小问与必要公式，不含题号、不含选项正文、不含印刷答案/解析/解答）。看不清就写 "[无法辨认]" 并写入 warnings，不要凭常识补全或改写。
5. 公式一律用 LaTeX，行内用 $...$：保留上下标、分数、根号、正负号、指数、集合、向量字重（黑体向量用 \\boldsymbol{...}，箭头用 \\overrightarrow{...} 或 \\vec{...}）。逐字准确优先于漂亮。
6. options 写 {"A":"...","B":"..."}；没有选项写 {}。只有原图明确印有答案/解析（【答案】【分析】【解答】【解析】【考点】等）时才填 printed_answer / printed_analysis，并保持原样；本页没有印就两个字段都留空字符串，绝不自行解题或编造。
7. boxes 是本题完整范围，坐标 [左,上,右,下]，相对整页左上角 0–1000；必须包含题干、小问、选项、配图/表格，多栏或多块不连续时可以给多个 boxes；不要包含其他题或页眉页脚。
8. figures 只填本题内明显配图/图表的小框（slot 为 stem 或 A/B/C/D...，bbox 0–1000）；没有配图就 []。figures 的框要落在 boxes 内。
9. 忽略手写、批改、纸夹、桌面和阴影；手写答案不是印刷答案，绝不要抄进 printed_answer 或 stem。
10. 若本页第一题是上一页最后一题的续写，设 "continued": true；知道上页末题号就沿用该题号，不知道时题号填 0，系统会并入上页末题；否则不要设置 continued。
11. confidence 取 0–1；warnings 只写确实看不清、影响文字/公式/选项/配图准确性的实质疑点，能看清的题留空 []。
12. 本任务只做抄录与定位，不要解题或验算选项对错，也不要在思考中反复推敲坐标、整段复述题干或预演完整 JSON；核对清符号后直接输出紧凑 JSON，避免超长截断。只输出 JSON，不要 Markdown 代码块或解释。
"""

REREAD_PROMPT = """你是题有据的试卷结构化录入员。这是一次独立复核：原图已按本题范围裁出并放大，只看这张裁图重新核对，不要参考任何已有的识读结果，也不要为了迎合显示编号补写题号。请输出这一题的结构化题卡 JSON，严格只输出一个 JSON 对象。

字段：
{"number":题号整数,"question_type":"single_choice|multiple_choice|fill_blank|free_response|true_false|unknown","stem":"题干原文（含小问，不含题号、不含选项正文、不含答案解析）","options":{"A":"...","B":"..."},"printed_answer":"","printed_analysis":"","confidence":0.95,"warnings":[]}

规则：
1. 公式用 LaTeX，行内 $...$；逐字核对指数、分数、根号、正负号、上下标、字母；看不清写 "[无法辨认]" 并写 warnings，不凭常识补全。
2. 本图可能拼接了多页。逐行检查选项，尤其是题干末尾与下一页首个选项之间的印刷公式。字母被手写划掉时仍须核对印刷正文和排列位置；证据不足时在 warnings 指明缺项，禁止编造或重排字母。选项正文分别放 options；没有选项写 {}。选项是图片时 options 可留空；填空题看空位/横线，不看选项数；解答题 free_response。
3. 本裁图没有印答案/解析就两个字段都留空字符串，绝不自行解题或编造；忽略手写。
若图中所有图形均为手写草稿，且无印刷配图，才额外返回 only_handwritten_diagrams=true；没有图或无法确认时省略。
4. 只做逐字抄录复核，不要解题或验算答案，也不要在思考中预演完整 JSON；核对后直接输出紧凑 JSON，不要 Markdown 代码块或解释。
"""

AUDIT_WORDS = (
    "无法辨认",
    "无法确定",
    "不能确定",
    "不确定",
    "可能不完整",
    "不完整",
    "需核对",
    "存疑",
    "可能有误",
    "无法完全",
    "无法拆",
    "无法识别",
)

BENIGN_FLAGS = {"图片选项，需看图确认", "带印刷答案解析"}
_GEOMETRY_WARNING_WORDS = ("题框", "配图框", "框选", "边界", "切分", "跨栏", "重叠", "混合块", "位置")
_TEXT_WARNING_WORDS = (
    "无法辨认",
    "辨认",
    "模糊",
    "看不清",
    "看清",
    "公式",
    "符号",
    "字母",
    "数字",
    "指数",
    "下标",
    "上标",
    "选项",
    "题干",
    "文字",
    "漏字",
    "缺字",
    "错字",
    "遮挡",
    "不完整",
    "缺读",
    "漏读",
    "涂改",
    "手写覆盖",
)
_HARD_WARNING_WORDS = ("无法辨认", "无法识别", "不完整", "缺读", "漏读", "漏字", "缺字")
PALETTE = (
    (230, 57, 70),
    (29, 53, 87),
    (42, 157, 143),
    (244, 162, 97),
    (111, 45, 189),
    (0, 119, 182),
    (188, 108, 37),
    (131, 56, 236),
    (2, 128, 144),
    (214, 40, 57),
)


_HEX4_RE = re.compile(r"^[0-9A-Fa-f]{4}$")
_THINK_TAG_RE = re.compile(r"<think>.*?</think>", re.I | re.S)
_FENCE_BLOCK_RE = re.compile(r"```(?:json)?\s*(.*?)\s*```", re.I | re.S)
_LATEX_BFNRT_CMD = re.compile(
    r"^(?:frac|forall|flat|frown|beta|boldsymbol|mathbf|bm|binom|bar|begin|big|Big|bigg|Bigg|bot|bullet|"
    r"neq|ne|nabla|nu|neg|notin|ni|nless|ngtr|nleq|ngeq|natural|"
    r"right|rightarrow|Rightarrow|rho|rangle|rceil|rfloor|rm|mathrm|"
    r"times|theta|Theta|tan|text|textbf|textrm|textit|triangle|to|top|tfrac|tilde|tau|therefore)"
    r"(?![A-Za-z])"
)


def _repair_json_text(text: str) -> str:
    """Repair common LLM JSON glitches: unescaped LaTeX backslashes, raw newlines, trailing commas."""
    out: list[str] = []
    in_string = False
    i = 0
    n = len(text)
    while i < n:
        ch = text[i]
        if not in_string:
            if ch == '"':
                in_string = True
                out.append(ch)
                i += 1
                continue
            if ch == ",":
                # Drop trailing comma immediately before '}' or ']'.
                j = i + 1
                while j < n and text[j] in " \t\r\n":
                    j += 1
                if j < n and text[j] in "}]":
                    i += 1
                    continue
            out.append(ch)
            i += 1
            continue
        # Inside a JSON string literal.
        if ch == '"':
            in_string = False
            out.append(ch)
            i += 1
            continue
        if ch == "\n":
            out.append("\\n")
            i += 1
            continue
        if ch == "\r":
            out.append("\\r")
            i += 1
            continue
        if ch == "\t":
            out.append("\\t")
            i += 1
            continue
        if ch == "\\" and i + 1 < n:
            nxt = text[i + 1]
            if nxt == "\\" or nxt == '"' or nxt == "/":
                out.append("\\" + nxt)
                i += 2
                continue
            if nxt == "u":
                if i + 6 <= n and _HEX4_RE.match(text[i + 2 : i + 6]):
                    out.append(text[i : i + 6])
                    i += 6
                    continue
                out.append("\\\\u")
                i += 2
                continue
            if nxt in "bfnrt":
                if _LATEX_BFNRT_CMD.match(text[i + 1 :]):
                    out.append("\\\\" + nxt)
                else:
                    out.append("\\" + nxt)
                i += 2
                continue
            # Any other backslash escape (\%, \_, \ , \:, \(, \), \{, \}, \a, \c, \s, ...)
            # is illegal in JSON and comes from LaTeX.
            out.append("\\\\" + nxt)
            i += 2
            continue
        out.append(ch)
        i += 1
    return "".join(out)


def decode_json(raw: str):
    """Decode model JSON, tolerating TeX backslashes, prose, trailing commas, and fences."""
    s = _THINK_TAG_RE.sub("", (raw or "")).strip()
    candidates: list[str] = []
    for match in _FENCE_BLOCK_RE.finditer(s):
        body = match.group(1).strip()
        if body and body not in candidates:
            candidates.append(body)
    stripped = re.sub(r"^```(?:json)?\s*", "", s, flags=re.I)
    stripped = re.sub(r"\s*```$", "", stripped).strip()
    if stripped and stripped not in candidates:
        candidates.append(stripped)

    repaired_candidates = []
    for cand in candidates:
        repaired = _repair_json_text(cand)
        repaired_candidates.append(repaired)
        for attempt in (repaired, cand):
            try:
                obj = json.loads(attempt)
                if isinstance(obj, dict):
                    return obj
            except Exception:
                pass

    decoder = json.JSONDecoder()
    fallback_dict = None
    for cand in repaired_candidates + candidates:
        pos = 0
        while True:
            idx = cand.find("{", pos)
            if idx == -1:
                break
            try:
                obj, end = decoder.raw_decode(cand[idx:])
            except Exception:
                pos = idx + 1
                continue
            if isinstance(obj, dict):
                if "questions" in obj or "stem" in obj or "number" in obj:
                    return obj
                if fallback_dict is None:
                    fallback_dict = obj
            pos = idx + max(1, end)
    if fallback_dict is not None:
        return fallback_dict
    raise ValueError("no JSON object in model output")


def _block_seq(block):
    value = block.get("seq", block.get("id"))
    return value if type(value) is int else None


def visible_blocks(blocks, max_blocks=120):
    result = []
    for block in blocks or []:
        if _block_seq(block) is None:
            continue
        bbox = block.get("bbox")
        if not isinstance(bbox, (list, tuple)) or len(bbox) != 4:
            continue
        try:
            box = [round(float(v), 1) for v in bbox]
        except (TypeError, ValueError):
            continue
        if box[2] - box[0] < 1 or box[3] - box[1] < 1:
            continue
        result.append({**block, "seq": _block_seq(block), "bbox": box})
        if len(result) >= max_blocks:
            break
    return result


def compact_blocks(blocks):
    out = []
    for block in blocks:
        text = str(block.get("text") or "")
        if not text.strip() and block.get("html"):
            try:
                text = tables.to_text(block["html"])
            except Exception:
                text = ""
        text = re.sub(r"\s+", " ", text).strip()
        if len(text) > 800:
            text = text[:800] + "…"
        out.append(f"[{block['seq']}|{block.get('type') or 'text'}|{block['bbox']}] {text}")
    return "\n".join(out)


def _font(size):
    for name in ("C:/Windows/Fonts/arialbd.ttf", "arialbd.ttf", "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf"):
        try:
            return ImageFont.truetype(name, size)
        except Exception:
            continue
    try:
        return ImageFont.load_default(size=size)
    except TypeError:
        return ImageFont.load_default()


def overlay_image(image, blocks):
    """Draw numbered block rectangles on a copy of the page image."""
    img = image.convert("RGB").copy()
    draw = ImageDraw.Draw(img)
    width, height = img.size
    font_size = max(12, min(24, max(width, height) // 80))
    font = _font(font_size)
    stroke = max(2, max(width, height) // 900)
    for position, block in enumerate(blocks):
        x0, y0, x1, y1 = block["bbox"]
        px0 = max(0, min(width - 1, round(x0 * width / 1000)))
        py0 = max(0, min(height - 1, round(y0 * height / 1000)))
        px1 = max(0, min(width - 1, round(x1 * width / 1000)))
        py1 = max(0, min(height - 1, round(y1 * height / 1000)))
        color = PALETTE[position % len(PALETTE)]
        draw.rectangle([px0, py0, px1, py1], outline=color, width=stroke)
        label = str(block["seq"])
        try:
            text_width = int(draw.textlength(label, font=font))
        except Exception:
            text_width = font_size * max(1, len(label)) // 2
        box_width = text_width + 8
        box_height = font_size + 6
        # Put the badge in the margin beside the block so it never covers
        # the block's own formula superscripts or handwritten annotations.
        badge_x = px0 - box_width - 2
        if badge_x < 0:
            badge_x = px1 + 2
        if badge_x + box_width > width:
            badge_x = max(0, min(width - box_width, px0))
        badge_y = max(0, min(height - box_height, py0))
        badge_right = min(width - 1, badge_x + box_width)
        badge_bottom = min(height - 1, badge_y + box_height)
        draw.rectangle([badge_x, badge_y, badge_right, badge_bottom], fill=color)
        draw.text((badge_x + 4, badge_y + 2), label, fill=(255, 255, 255), font=font)
    return img


def build_page_request(paper, idx, image, page_blocks, total_pages, previous_number=None):
    """Return (prompt, image_data_urls, kind, visible_blocks_for_page)."""
    blocks = visible_blocks(page_blocks)
    hint = f"\n本页：第 {idx + 1}/{total_pages} 页。"
    hint += "\n检查页末题干下方被笔迹划过的印刷选项，保留其范围。页首若从 B、C 等选项开始，按续题返回，保留原字母和正文，不要从 A 重新编号。"
    hint += "\n有划痕的选项字母旁边仍可能有清晰的印刷公式。逐行核对，不要将右侧手绘草图、草稿演算当成题目配图或选项。"
    if previous_number is not None:
        hint += f" 上页参考末题号：{previous_number}（只有本页第一题确实是续写时才沿用该题号并设 continued=true）。"
    elif idx > 0:
        hint += " 如果本页第一题是上一页最后一题的续写但不知道上页末题号，设 continued=true 且 number 填 0，系统会并入上页末题。"
    if blocks:
        prompt = BLOCK_PROMPT + hint + "\n块列表（[id|type|bbox 0-1000] 文字）：\n" + compact_blocks(blocks) + "\n"
        overlay = overlay_image(image, blocks)
        return prompt, [imaging.jpeg_data_url(overlay, long_side=1900)], "block", blocks
    prompt = VISION_PROMPT + hint
    return prompt, [imaging.jpeg_data_url(image, long_side=1900)], "vision", []


def _valid_box(bbox):
    if not isinstance(bbox, (list, tuple)) or len(bbox) != 4:
        return None
    try:
        x0, y0, x1, y1 = [float(v) for v in bbox]
    except (TypeError, ValueError):
        return None
    x0, x1 = sorted((max(0.0, min(1000.0, x0)), max(0.0, min(1000.0, x1))))
    y0, y1 = sorted((max(0.0, min(1000.0, y0)), max(0.0, min(1000.0, y1))))
    if x1 - x0 < 3 or y1 - y0 < 3:
        return None
    return [round(x0, 1), round(y0, 1), round(x1, 1), round(y1, 1)]


def _union(boxes):
    return [
        round(min(b[0] for b in boxes), 1),
        round(min(b[1] for b in boxes), 1),
        round(max(b[2] for b in boxes), 1),
        round(max(b[3] for b in boxes), 1),
    ]


def _option_labels(block_ids, by_id):
    labels = []
    trans = str.maketrans("ＡＢＣＤＥＦＧＨａｂｃｄｅｆｇｈ", "ABCDEFGHabcdefgh")
    for bid in block_ids:
        block = by_id.get(bid)
        if not block or block.get("type") in segment.FIGURE_TYPES:
            continue
        text = str(block.get("text") or "").strip().translate(trans)
        match = re.match(r"^([A-H])\s*[.．、:：)）]?$", text)
        if match:
            labels.append((match.group(1), block["bbox"]))
    return labels


def attach_block_geometry(obj, blocks):
    """Fill row boxes and missing figures from the block ids chosen by the model."""
    if not isinstance(obj, dict) or not isinstance(obj.get("questions"), list):
        return obj
    by_id = {b["seq"]: b for b in blocks}
    for row in obj["questions"]:
        if not isinstance(row, dict):
            continue
        raw_ids = row.get("block_ids")
        if not isinstance(raw_ids, list):
            continue
        ids = []
        for value in raw_ids:
            if isinstance(value, str) and value.strip().isdigit():
                value = int(value.strip())
            if type(value) is int and value in by_id and value not in ids:
                ids.append(value)
        if not ids:
            continue
        row["block_ids"] = ids
        boxes = []
        for bid in ids:
            box = _valid_box(by_id[bid]["bbox"])
            if box and box not in boxes:
                boxes.append(box)
        if not boxes:
            continue
        if len(boxes) > 12:
            boxes = [_union(boxes)]
        row["boxes"] = boxes
        if row.get("figures"):
            continue
        figure_blocks = [
            by_id[bid]
            for bid in ids
            if by_id[bid].get("type") in segment.FIGURE_TYPES and _valid_box(by_id[bid]["bbox"])
        ]
        if not figure_blocks:
            continue
        labels = _option_labels(ids, by_id)
        figures = []
        if len(labels) >= 2 and len(labels) == len(figure_blocks):
            labels = sorted(labels, key=lambda item: (item[1][1], item[1][0]))
            figure_blocks = sorted(figure_blocks, key=lambda b: (b["bbox"][1], b["bbox"][0]))
            for (key, _), block in zip(labels, figure_blocks):
                figures.append({"slot": key, "bbox": block["bbox"]})
        else:
            for block in sorted(figure_blocks, key=lambda b: (b["bbox"][1], b["bbox"][0])):
                figures.append({"slot": "stem", "bbox": block["bbox"]})
        row["figures"] = figures
        options = row.get("options")
        if isinstance(options, dict):
            for figure in figures:
                key = figure.get("slot")
                value = str(options.get(key) or "").strip()
                if key in options and (
                    not value
                    or "见块" in value
                    or re.match(
                        r"^[\[【（(]\s*(图象|图像|图片|图)\s*[A-Ha-h]?\s*(?:[，,：:]?\s*见块\s*\d+)?\s*[\]】）)]", value
                    )
                ):
                    options[key] = ""
    return obj


def _shared_block_notes(obj, blocks, idx):
    """Warn when one MinerU block is assigned to several questions.

    A merged block (for example the tail of one question plus the next
    question's stem) can legitimately be referenced by both cards.  In that
    case the block bbox becomes an overlapping region on both cards; keep the
    cards instead of aborting the whole paper, but make the overlap explicit
    for review.
    """
    known = {b.get("seq") for b in blocks or [] if isinstance(b, dict) and type(b.get("seq")) is int}
    usage = {}
    for row in obj.get("questions", []) if isinstance(obj, dict) else []:
        if not isinstance(row, dict) or not isinstance(row.get("block_ids"), list):
            continue
        number = row.get("number")
        label = number if type(number) is int else "?"
        for value in row["block_ids"]:
            if isinstance(value, str) and value.strip().isdigit():
                value = int(value.strip())
            if type(value) is int and value in known:
                usage.setdefault(value, [])
                if label not in usage[value]:
                    usage[value].append(label)
    notes = []
    for seq, labels in sorted(usage.items()):
        if len(labels) > 1:
            notes.append(
                f"第 {idx + 1} 页块{seq}同时被第{'、'.join(str(n) for n in labels)}题引用，题框会重叠，请核对。"
            )
    return notes


_SNAP_NON_CONTENT = segment.NON_CONTENT | {"discarded", "page_header", "page_footer", "footnote", "watermark"}
_SNAP_HEADER_KEYWORDS = re.compile(
    r"(?:试卷|试题卷|考试时间|满分\s*\d+|注意事项|密封线|第[一二三四]卷|秘密★|"
    r"第\s*\d+\s*页\s*[（(]?\s*共\s*\d+\s*页|"
    r"符合题目要求|全部选对|部分选对|有选错的得|每小题\s*\d+\s*分|本题共\s*\d+\s*小题|"
    r"本试卷共|答卷前|评卷人|得分|答题卡|非选择题)"
)
_SNAP_CJK_CHAR_RE = re.compile(r"[\u4e00-\u9fff]")
_SNAP_LEADING_NUM_RE = re.compile(
    r"^\s*(?:\*{1,2}\s*)?(?:例题?\s*)?([1-9]\d{0,2})\s*(?:[.．、]{1,2}(?!\d)|(?=\d{4}\s*年))"
)
_SNAP_EMBEDDED_NUM_RE = re.compile(
    r"(?:^|\n|(?<=[。．.!?！？；;）)]))\s*(?:\*{1,2}\s*)?([1-9]\d{0,2})\s*[.．、]{1,2}(?!\d)"
)
_SNAP_BARE_ONE_RE = re.compile(r"^\s*1\s+(?=[\u4e00-\u9fff])")
_SNAP_OPT_TRANS = str.maketrans("ＡＢＣＤＥＦＧＨａｂｃｄｅｆｇｈ", "ABCDEFGHabcdefgh")
_SNAP_OPTION_LABEL_RE = re.compile(r"^([A-H])\s*[.．、:：)）]?$")
_SNAP_OPTION_PART_RE = re.compile(r"(?:^|[\s\n])([A-H])\s*[.．、:：)）]\s*")
_SNAP_VISUAL_TYPES = {"image", "chart"}


def _box_area(box):
    return max(0.0, box[2] - box[0]) * max(0.0, box[3] - box[1])


def _box_inter_area(a, b):
    ix = max(0.0, min(a[2], b[2]) - max(a[0], b[0]))
    iy = max(0.0, min(a[3], b[3]) - max(a[1], b[1]))
    return ix * iy


def _box_y_dist(a, b):
    if a[3] < b[1]:
        return b[1] - a[3]
    if b[3] < a[1]:
        return a[1] - b[3]
    return 0.0


def _block_plain_text(block):
    text = ""
    if block.get("html"):
        try:
            text = tables.to_text(block["html"])
        except Exception:
            text = ""
    if not text.strip():
        text = str(block.get("text") or "")
    return segment._plain_block_text(text).strip()


def _leading_question_number(raw_text, page_card_numbers):
    if not raw_text or segment.instruction_like(raw_text):
        return None
    match = _SNAP_LEADING_NUM_RE.match(raw_text)
    if match:
        return int(match.group(1))
    if 1 in page_card_numbers and _SNAP_BARE_ONE_RE.match(raw_text):
        return 1
    return None


def _embedded_question_numbers(raw_text, page_card_numbers):
    if not raw_text or not page_card_numbers:
        return []
    found = []
    for match in _SNAP_EMBEDDED_NUM_RE.finditer(raw_text):
        num = int(match.group(1))
        if num in page_card_numbers and num not in found:
            found.append(num)
    return found


def _option_label_key(raw_text):
    text = str(raw_text or "").strip().translate(_SNAP_OPT_TRANS)
    match = _SNAP_OPTION_LABEL_RE.match(text)
    return match.group(1) if match else ""


def _split_option_parts(raw_text):
    text = str(raw_text or "").translate(_SNAP_OPT_TRANS)
    matches = list(_SNAP_OPTION_PART_RE.finditer(text))
    if not matches:
        return []
    parts = []
    for idx, match in enumerate(matches):
        key = match.group(1)
        start = match.end()
        end = matches[idx + 1].start() if idx + 1 < len(matches) else len(text)
        body = text[start:end].strip()
        if body:
            parts.append((key, body))
    return parts


def _text_match_scores(raw_text, card_info):
    """Return (coverage, reverse_coverage, effective_len, matched_chars) for block vs card."""
    stripped = _SNAP_LEADING_NUM_RE.sub("", raw_text, count=1).strip()
    blk_norm = textnorm.canon(stripped)
    full_norm = card_info["full_norm"]
    cov = 0.0
    rev_cov = 0.0
    matched_chars = 0
    if len(blk_norm) >= 4 and full_norm:
        min_run = 3 if len(blk_norm) >= 6 else 2
        matched_chars = sum(
            block.size
            for block in SequenceMatcher(None, blk_norm, full_norm, autojunk=False).get_matching_blocks()
            if block.size >= min_run
        )
        cov = matched_chars / len(blk_norm)
        rev_cov = matched_chars / max(1, len(full_norm))

    opt_cov = 0.0
    opt_eff_len = 0
    opts_norm = card_info["opts_norm"]
    if opts_norm:
        parts = _split_option_parts(raw_text)
        if parts:
            matched_keys = 0
            matched_opt_chars = 0
            total_opt_chars = 0
            for key, body in parts:
                body_norm = textnorm.canon(body)
                if not body_norm:
                    continue
                total_opt_chars += len(body_norm)
                target = opts_norm.get(key)
                if not target:
                    continue
                if body_norm == target or (len(body_norm) >= 2 and (body_norm in target or target in body_norm)):
                    matched_keys += 1
                    matched_opt_chars += len(body_norm)
                else:
                    min_r = 2 if len(body_norm) >= 3 else 1
                    m = sum(
                        blk.size
                        for blk in SequenceMatcher(None, body_norm, target, autojunk=False).get_matching_blocks()
                        if blk.size >= min_r
                    )
                    if m / len(body_norm) >= 0.6:
                        matched_keys += 1
                        matched_opt_chars += m
            if total_opt_chars > 0 and matched_keys > 0:
                opt_cov = matched_opt_chars / total_opt_chars
                # Multi-option lines (e.g. "A. 3 B. 4 C. 5 D. 7") are highly
                # discriminative even when individual values are 1–2 chars.
                opt_eff_len = matched_opt_chars + (matched_keys * 2 if matched_keys >= 2 else 0)

    if opt_cov > cov and opt_eff_len >= 3:
        return opt_cov, rev_cov, max(len(blk_norm), opt_eff_len), max(matched_chars, opt_eff_len)
    return cov, rev_cov, len(blk_norm), matched_chars


def _page_column_splits(page_idx, card_infos, content_blocks):
    xs = []
    for info in card_infos:
        for box in info["vision_boxes"]:
            xs.append(box[0])
    card_nums = {info["number"] for info in card_infos if type(info["number"]) is int}
    for blk in content_blocks:
        if _leading_question_number(blk["_plain"], card_nums) is not None:
            xs.append(blk["bbox"][0])
    if len(xs) < 2:
        return []
    margins = segment._cluster_margins(xs)
    if len(margins) < 2:
        return []
    norm_blocks = [{**b, "page_idx": page_idx} for b in content_blocks]
    return [
        split
        for split in (max(0.0, margin - 15.0) for margin in margins[1:])
        if segment._valid_split(page_idx, split, norm_blocks)
    ]


def _sort_blocks_reading_order(blocks, page_splits):
    """Sort blocks by (column, visual_row, x0, seq) and mark midline fragments."""
    by_col: dict[int, list[dict]] = {}
    for block in blocks:
        bbox = block["bbox"]
        col = segment.column_of(page_splits, (bbox[0] + bbox[2]) / 2)
        block["_col"] = col
        by_col.setdefault(col, []).append(block)
    ordered = []
    for col in sorted(by_col):
        col_blocks = sorted(by_col[col], key=lambda b: (b["bbox"][1], b["bbox"][0], b["seq"]))
        rows: list[list[dict]] = []
        row_bounds: list[list[float]] = []
        for blk in col_blocks:
            y0, y1 = blk["bbox"][1], blk["bbox"][3]
            h = max(1.0, y1 - y0)
            placed = False
            if rows:
                ry0, ry1 = row_bounds[-1]
                rh = max(1.0, ry1 - ry0)
                overlap = min(y1, ry1) - max(y0, ry0)
                if overlap >= 0.5 * min(h, rh):
                    rows[-1].append(blk)
                    row_bounds[-1][0] = min(ry0, y0)
                    row_bounds[-1][1] = max(ry1, y1)
                    placed = True
            if not placed:
                rows.append([blk])
                row_bounds.append([y0, y1])
        for row in rows:
            row.sort(key=lambda b: (b["bbox"][0], b["seq"]))
            for pos, blk in enumerate(row):
                blk["_midline"] = any(other["bbox"][2] <= blk["bbox"][0] + 2.0 for other in row[:pos])
                ordered.append(blk)
    return ordered


def _conflicts_foreign(box, foreign_bboxes):
    for fb in foreign_bboxes:
        farea = _box_area(fb)
        if farea <= 0:
            continue
        if _box_inter_area(box, fb) / farea >= 0.20:
            return True
    return False


def _build_safe_regions(page_idx, owned_blocks, foreign_bboxes, page_splits):
    """Build tight per-column unions of owned blocks without swallowing foreign blocks."""
    by_col: dict[int, list[dict]] = {}
    for blk in owned_blocks:
        bbox = blk["bbox"]
        col = segment.column_of(page_splits, (bbox[0] + bbox[2]) / 2)
        by_col.setdefault(col, []).append(blk)
    boxes = []
    for col in sorted(by_col):
        col_blocks = sorted(by_col[col], key=lambda b: (b["bbox"][1], b["bbox"][0], b["seq"]))
        col_bboxes = [b["bbox"] for b in col_blocks]
        whole = _union(col_bboxes)
        if not _conflicts_foreign(whole, foreign_bboxes):
            boxes.append(whole)
            continue
        clusters = [col_bboxes[0]]
        for box in col_bboxes[1:]:
            merged = _union([clusters[-1], box])
            if not _conflicts_foreign(merged, foreign_bboxes):
                clusters[-1] = merged
            else:
                clusters.append(box)
        if len(clusters) > 12:
            # Collapse closest pairs only when needed to stay within region cap.
            while len(clusters) > 12:
                best_idx = min(range(len(clusters) - 1), key=lambda k: _box_y_dist(clusters[k], clusters[k + 1]))
                clusters[best_idx : best_idx + 2] = [_union([clusters[best_idx], clusters[best_idx + 1]])]
        boxes.extend(clusters)
    regions = []
    for box in boxes:
        valid = _valid_box(box)
        if valid and not any(r["bbox"] == valid for r in regions):
            regions.append({"page_idx": page_idx, "bbox": valid})
    return regions


def _add_snap_flag(card, flag):
    flags = card.setdefault("_snap_flags", [])
    if flag not in flags:
        flags.append(flag)


def _merge_card_block_ids(card, seqs):
    existing = [v for v in (card.get("_block_ids") or []) if type(v) is int]
    for seq in seqs:
        if type(seq) is int and seq not in existing:
            existing.append(seq)
    card["_block_ids"] = existing[:80]


def snap_page_to_blocks(cards, page_idx, page_blocks):
    """Snap pure-vision card geometry on ``page_idx`` to MinerU blocks locally.

    Never calls a model and never rewrites question text.  Combines question
    number anchors, canonical text matching, 2D spatial overlap and monotonic
    reading-order partitioning to align regions, figures and ``_block_ids``.
    Ambiguous boundaries (shared mixed blocks, missing blocks, severe block
    truncation) are surfaced via notes and ``_snap_flags`` without triggering
    extra LLM re-reads.
    """
    blocks = visible_blocks(page_blocks)
    page_entries = []
    for card in cards or []:
        vision_boxes = [
            _valid_box(r.get("bbox"))
            for r in (card.get("regions") or [])
            if isinstance(r, dict) and r.get("page_idx") == page_idx
        ]
        vision_boxes = [b for b in vision_boxes if b is not None]
        if vision_boxes:
            page_entries.append((card, vision_boxes))
    if not blocks or not page_entries:
        return {"snapped": 0, "total": len(page_entries), "notes": [], "blocks": len(blocks)}

    # Build card descriptors once.
    card_infos = []
    page_card_numbers = set()
    for card, vision_boxes in page_entries:
        number = card.get("number")
        if type(number) is int:
            page_card_numbers.add(number)
        stem = str(card.get("stem") or "")
        options = card.get("options") or {}
        stem_norm = textnorm.canon(stem)
        opts_norm = {str(k): textnorm.canon(v) for k, v in options.items() if isinstance(v, str) and str(v).strip()}
        full_norm = stem_norm + "".join(f"{k}{v}" for k, v in sorted(opts_norm.items()))
        is_cont = any(
            isinstance(r, dict) and type(r.get("page_idx")) is int and r["page_idx"] < page_idx
            for r in (card.get("regions") or [])
        )
        is_choice = card.get("question_type") in qtypes.CHOICE_TYPES or len(options) >= 2
        card_infos.append(
            {
                "card": card,
                "number": number,
                "vision_boxes": vision_boxes,
                "stem": stem,
                "stem_norm": stem_norm,
                "opts_norm": opts_norm,
                "full_norm": full_norm,
                "is_cont": is_cont,
                "is_choice": is_choice,
                "section": str(card.get("section") or "").strip(),
            }
        )

    # Stage 1: Classify blocks into content blocks, visual blocks and skipped headings/headers.
    content_blocks = []
    visual_blocks = []
    heading_blocks = []
    by_seq = {}
    for raw in blocks:
        blk = dict(raw)
        by_seq[blk["seq"]] = blk
        btype = str(blk.get("type") or "text")
        bbox = blk["bbox"]
        bw, bh = bbox[2] - bbox[0], bbox[3] - bbox[1]
        if btype in _SNAP_NON_CONTENT:
            continue
        if btype in _SNAP_VISUAL_TYPES:
            # Skip full-page scan artifacts and tiny noise specks.
            if (bw > 850 and bh > 700) or bw < 12 or bh < 12:
                continue
            visual_blocks.append(blk)
            continue
        plain = _block_plain_text(blk)
        if not plain:
            continue
        blk["_plain"] = plain
        blk["_opt_label"] = _option_label_key(plain)
        lead_num = _leading_question_number(plain, page_card_numbers)
        emb_nums = _embedded_question_numbers(plain, page_card_numbers)
        if lead_num is not None and lead_num in page_card_numbers and lead_num not in emb_nums:
            emb_nums.insert(0, lead_num)
        blk["_lead_num"] = lead_num
        blk["_emb_nums"] = emb_nums

        # Determine whether this is a pure heading / page header / footer / exam notice.
        is_heading = bool(segment.HEADING_RE.match(plain) or segment.EXAM_SUBHEADING_RE.match(plain))
        is_notice = bool(segment.instruction_like(plain) or _SNAP_HEADER_KEYWORDS.search(plain))
        is_edge_noise = (bbox[3] < 55 or bbox[1] > 945) and len(plain) <= 40 and not blk["_opt_label"]
        if is_heading or is_notice or is_edge_noise:
            # Keep if it actually embeds one of this page's questions or matches a card stem strongly.
            has_card_content = bool(emb_nums)
            if not has_card_content:
                for info in card_infos:
                    cov, rev_cov, eff_len, _ = _text_match_scores(plain, info)
                    if (eff_len >= 8 and cov >= 0.50) or (rev_cov >= 0.45 and eff_len >= 6):
                        has_card_content = True
                        break
            if not has_card_content:
                if is_heading:
                    heading_blocks.append(blk)
                continue
        content_blocks.append(blk)

    if not content_blocks and not visual_blocks:
        return {"snapped": 0, "total": len(card_infos), "notes": [], "blocks": len(blocks)}

    # Detect page columns & sort content blocks in reading order.
    page_splits = _page_column_splits(page_idx, card_infos, content_blocks)
    for info in card_infos:
        info["vision_cols"] = {segment.column_of(page_splits, (b[0] + b[2]) / 2) for b in info["vision_boxes"]}
    content_blocks = _sort_blocks_reading_order(content_blocks, page_splits)
    heading_positions = [
        (segment.column_of(page_splits, (hb["bbox"][0] + hb["bbox"][2]) / 2), hb["bbox"][1], hb["bbox"][3])
        for hb in heading_blocks
    ]

    # Stage 2: Score every (card_i, block_j) and solve monotonic DP partition.
    num_cards = len(card_infos)
    num_blocks = len(content_blocks)
    match_cache = [[(0.0, 0.0, 0, 0) for _ in range(num_blocks)] for _ in range(num_cards)]
    best_text_cov_by_block = [0.0] * num_blocks
    best_text_owner_by_block = [-1] * num_blocks
    for j, blk in enumerate(content_blocks):
        for i, info in enumerate(card_infos):
            scores = _text_match_scores(blk["_plain"], info)
            match_cache[i][j] = scores
            if scores[2] >= 6 and scores[0] > best_text_cov_by_block[j]:
                best_text_cov_by_block[j] = scores[0]
                best_text_owner_by_block[j] = i

    # Locate each non-continuation card's confirmed start anchor ("N. ...") so
    # stray rubric/header/previous-question blocks strictly above it are blocked.
    confirmed_anchor: list[tuple[int, int, float] | None] = [None] * num_cards
    for i, info in enumerate(card_infos):
        num_i = info["number"]
        if info["is_cont"] or type(num_i) is not int:
            continue
        vboxes = info["vision_boxes"]
        anchor_cands = []
        for j, blk in enumerate(content_blocks):
            if blk.get("_midline") or blk.get("_lead_num") != num_i:
                continue
            y_dist = min(_box_y_dist(blk["bbox"], vb) for vb in vboxes)
            cov, rev_cov, eff_len, _ = match_cache[i][j]
            if cov >= 0.30 or rev_cov >= 0.30 or y_dist <= 180.0:
                anchor_cands.append((j, blk["_col"], blk["bbox"][1], cov, y_dist))
        if len(anchor_cands) == 1:
            j_a, col_a, y0_a, _c, _d = anchor_cands[0]
            confirmed_anchor[i] = (j_a, col_a, y0_a)
        elif len(anchor_cands) > 1:
            best_a = max(anchor_cands, key=lambda item: (item[3], -item[4]))
            if best_a[3] >= 0.35:
                confirmed_anchor[i] = (best_a[0], best_a[1], best_a[2])

    emit = [[0.0] * num_blocks for _ in range(num_cards)]
    for i, info in enumerate(card_infos):
        vboxes = info["vision_boxes"]
        vcols = info["vision_cols"]
        num_i = info["number"]
        v_top = min(b[1] for b in vboxes)
        v_bot = max(b[3] for b in vboxes)
        anchor_info = confirmed_anchor[i]
        for j, blk in enumerate(content_blocks):
            bbox = blk["bbox"]
            barea = max(1.0, _box_area(bbox))
            bcx, bcy = (bbox[0] + bbox[2]) / 2, (bbox[1] + bbox[3]) / 2
            bcol = blk["_col"]
            cov, rev_cov, eff_len, _ = match_cache[i][j]

            # 1) Question number anchor signal.
            anchor_score = 0.0
            lead_num = None if blk.get("_midline") else blk.get("_lead_num")
            emb_nums = blk.get("_emb_nums") or []
            if lead_num is not None and type(num_i) is int:
                if lead_num == num_i:
                    anchor_score = 4.0 if not info["is_cont"] else 1.5
                elif lead_num in page_card_numbers:
                    # Mixed block containing num_i too is not penalized here.
                    if num_i not in emb_nums and not (eff_len >= 8 and cov >= 0.45):
                        anchor_score = -6.0
            elif type(num_i) is int and num_i in emb_nums and not info["is_cont"]:
                anchor_score = 2.5

            # 2) Text witness signal.
            text_score = 0.0
            if eff_len >= 4:
                len_weight = min(1.0, (eff_len - 2) / 10.0)
                if cov >= 0.42:
                    text_score = 3.5 * cov * len_weight
                elif rev_cov >= 0.50 and eff_len >= 8:
                    text_score = 2.5 * rev_cov
                elif (
                    cov < 0.20
                    and eff_len >= 6
                    and best_text_owner_by_block[j] not in (-1, i)
                    and best_text_cov_by_block[j] >= 0.50
                ):
                    text_score = -2.8
                elif (
                    cov < 0.15
                    and rev_cov < 0.15
                    and eff_len >= 8
                    and anchor_score == 0.0
                    and not blk["_opt_label"]
                    and best_text_cov_by_block[j] < 0.25
                    and len(_SNAP_CJK_CHAR_RE.findall(blk["_plain"])) >= 3
                ):
                    # Unmatched Chinese prose (split rubric, exam header, or student
                    # handwritten notes) must outweigh a loose 100%-overlapping vision box (+2.4).
                    text_score = -2.8

            # 3) 2D geometry signal (soft against vision vertical drift).
            overlap_frac = max(_box_inter_area(bbox, vb) / barea for vb in vboxes)
            center_in = any(vb[0] <= bcx <= vb[2] and vb[1] <= bcy <= vb[3] for vb in vboxes)
            y_dist = min(_box_y_dist(bbox, vb) for vb in vboxes)
            x_overlap_frac = max(
                max(0.0, min(bbox[2], vb[2]) - max(bbox[0], vb[0])) / max(1.0, min(bbox[2] - bbox[0], vb[2] - vb[0]))
                for vb in vboxes
            )
            geo_score = 1.8 * overlap_frac + (0.6 if center_in else 0.0)
            if y_dist > 0:
                geo_score -= min(2.5, y_dist / 80.0)
                if y_dist <= 18.0 and x_overlap_frac >= 0.35 and anchor_score >= 0 and text_score >= 0:
                    geo_score += 0.35 * (1.0 - y_dist / 25.0)
            if page_splits and bcol not in vcols:
                if anchor_score < 2.5 and text_score < 1.8:
                    geo_score -= 4.0
            elif not page_splits and x_overlap_frac < 0.10:
                geo_score -= 0.4

            # Option-label blocks ("A.", "B.", ...) attach naturally to nearby choice cards.
            if blk["_opt_label"] and info["is_choice"] and (not page_splits or bcol in vcols) and y_dist <= 65.0:
                geo_score += 0.8

            # Pre-anchor guard: text blocks above a card's confirmed "N." start
            # block in the same column (including slightly tilted photo headers)
            # do not belong to this card.
            if (
                anchor_info is not None
                and j < anchor_info[0]
                and bcol == anchor_info[1]
                and (bbox[3] <= anchor_info[2] + 5.0 or bcy <= anchor_info[2] + 5.0 or bbox[1] < anchor_info[2] - 4.0)
                and text_score < 1.5
            ):
                geo_score -= 3.5

            # Post-next-anchor guard: blocks at or below the next card's confirmed
            # start block in the same column do not belong to this card.
            next_anchor = confirmed_anchor[i + 1] if i + 1 < num_cards else None
            if (
                next_anchor is not None
                and j >= next_anchor[0]
                and bcol == next_anchor[1]
                and bbox[1] >= next_anchor[2] - 4.0
                and text_score < 1.5
            ):
                geo_score -= 3.5

            # 4) Section heading barrier: avoid crossing a skipped section heading
            # when another card lies on the opposite side of that heading.
            section_penalty = 0.0
            for hcol, hy0, hy1 in heading_positions:
                if hcol != bcol:
                    continue
                if v_bot <= hy0 + 5.0 and bbox[1] >= hy1 - 5.0 and anchor_score < 2.5 and text_score < 1.8:
                    section_penalty = -4.0
                    break
                if v_top >= hy1 - 5.0 and bbox[3] <= hy0 + 5.0 and anchor_score < 2.5 and text_score < 1.8:
                    section_penalty = -4.0
                    break

            emit[i][j] = anchor_score + text_score + geo_score + section_penalty

    assigned: list[list[dict]] = [[] for _ in range(num_cards)]
    owner_of_block: list[int | None] = [None] * num_blocks
    if num_blocks > 0:
        # 2*M + 1 monotonic states: even = skipped gap, odd 2*i + 1 = card i.
        num_states = 2 * num_cards + 1
        neg_inf = -1e18
        dp = [[neg_inf] * num_states for _ in range(num_blocks)]
        back = [[-1] * num_states for _ in range(num_blocks)]
        for s in range(num_states):
            dp[0][s] = emit[s // 2][0] if (s % 2 == 1) else 0.0
        for j in range(1, num_blocks):
            best_prev_val = neg_inf
            best_prev_state = 0
            for s in range(num_states):
                if dp[j - 1][s] > best_prev_val:
                    best_prev_val = dp[j - 1][s]
                    best_prev_state = s
                val = emit[s // 2][j] if (s % 2 == 1) else 0.0
                dp[j][s] = best_prev_val + val
                back[j][s] = best_prev_state
        best_last = max(range(num_states), key=lambda s: dp[num_blocks - 1][s])
        states = [0] * num_blocks
        states[num_blocks - 1] = best_last
        for j in range(num_blocks - 1, 0, -1):
            states[j - 1] = back[j][states[j]]
        for j, state in enumerate(states):
            if state % 2 == 1:
                owner = state // 2
                owner_of_block[j] = owner
                assigned[owner].append(content_blocks[j])

    # Stage 2C: Detect genuine mixed blocks shared by two adjacent cards.
    notes = []
    shared_seq_cards: dict[int, set[int]] = {}
    for j, blk in enumerate(content_blocks):
        owner = owner_of_block[j]
        if owner is None:
            continue
        plain = blk.get("_plain") or ""
        emb_nums = blk.get("_emb_nums") or []
        emb_matches = [
            (match.start(), int(match.group(1)))
            for match in _SNAP_EMBEDDED_NUM_RE.finditer(plain)
            if int(match.group(1)) in page_card_numbers
        ]
        for other in (owner - 1, owner + 1):
            if not (0 <= other < num_cards):
                continue
            if blk in assigned[other]:
                continue
            other_info = card_infos[other]
            other_num = other_info["number"]
            cov, rev_cov, eff_len, matched_chars = match_cache[other][j]
            has_other_num = type(other_num) is int and other_num in emb_nums
            strong_split = False
            if other == owner - 1:
                # Common MinerU merge: tail/options of Q_k followed by "\n(k+1). stem..."
                owner_num = card_infos[owner]["number"]
                split_pos = next((pos for pos, num in emb_matches if pos > 0 and num == owner_num), None)
                if split_pos is not None:
                    prefix = plain[:split_pos].strip()
                    pcov, prev_cov, peff, pmatched = _text_match_scores(prefix, other_info)
                    if (peff >= 4 and pcov >= 0.45) or (pmatched >= 6 and prev_cov >= 0.30):
                        strong_split = True
                if not strong_split and has_other_num and (not assigned[other] or cov >= 0.30 or rev_cov >= 0.30):
                    strong_split = True
            else:
                split_pos = next((pos for pos, num in emb_matches if pos > 0 and num == other_num), None)
                if split_pos is not None:
                    suffix = plain[split_pos:].strip()
                    scov, srev_cov, seff, smatched = _text_match_scores(suffix, other_info)
                    if (not assigned[other]) or (seff >= 4 and scov >= 0.40) or (smatched >= 6 and srev_cov >= 0.30):
                        strong_split = True
                if not strong_split and has_other_num and (not assigned[other] or cov >= 0.30 or rev_cov >= 0.30):
                    strong_split = True
            rescue_empty = (not assigned[other]) and rev_cov >= 0.45 and matched_chars >= 6
            if strong_split or rescue_empty:
                assigned[other].append(blk)
                shared_seq_cards.setdefault(blk["seq"], set()).update({owner, other})

    for seq, owners in sorted(shared_seq_cards.items()):
        labels = [card_infos[idx]["number"] for idx in sorted(owners)]
        notes.append(
            f"第 {page_idx + 1} 页块{seq}同时匹配第{'、'.join(str(n) for n in labels)}题，题框会重叠，请核对。"
        )
        for idx in owners:
            _add_snap_flag(card_infos[idx]["card"], "混合版面块重叠，需核对")

    # Stage 3: Align existing vision figures and rescue missing image-option / "如图" figures.
    claimed_visuals: set[int] = set()
    for i, info in enumerate(card_infos):
        card = info["card"]
        for fig in card.get("figures") or []:
            if not isinstance(fig, dict) or fig.get("page_idx") != page_idx:
                continue
            pred = _valid_box(fig.get("bbox"))
            if not pred:
                continue
            px0, py0, px1, py1 = pred
            parea = max(1.0, _box_area(pred))
            pcx, pcy = (px0 + px1) / 2, (py0 + py1) / 2
            pcol = segment.column_of(page_splits, pcx)
            best_vb = None
            best_score = 0.0
            for vb in visual_blocks:
                bx0, by0, bx1, by1 = vb["bbox"]
                barea = max(1.0, _box_area(vb["bbox"]))
                bcx, bcy = (bx0 + bx1) / 2, (by0 + by1) / 2
                inter = _box_inter_area(pred, vb["bbox"])
                overlap = inter / min(parea, barea)
                pad_x, pad_y = 0.25 * (bx1 - bx0), 0.25 * (by1 - by0)
                ppad_x, ppad_y = 0.25 * (px1 - px0), 0.25 * (py1 - py0)
                centre_in = (bx0 - pad_x <= pcx <= bx1 + pad_x and by0 - pad_y <= pcy <= by1 + pad_y) or (
                    px0 - ppad_x <= bcx <= px1 + ppad_x and py0 - ppad_y <= bcy <= py1 + ppad_y
                )
                dist = ((pcx - bcx) ** 2 + (pcy - bcy) ** 2) ** 0.5
                near_limit = max(55.0, 0.75 * max(px1 - px0, py1 - py0, bx1 - bx0, by1 - by0))
                same_col = not page_splits or segment.column_of(page_splits, bcx) == pcol
                if (
                    centre_in
                    or overlap >= 0.30
                    or (same_col and dist <= near_limit and vb["seq"] not in claimed_visuals)
                ):
                    score = overlap + (0.6 if centre_in else 0.0) + max(0.0, 0.4 * (1.0 - dist / max(1.0, near_limit)))
                    if vb["seq"] in claimed_visuals:
                        score -= 0.35
                    if score > best_score:
                        best_vb = vb
                        best_score = score
            if best_vb is not None:
                fig["bbox"] = list(best_vb["bbox"])
                claimed_visuals.add(best_vb["seq"])
                if best_vb not in assigned[i]:
                    assigned[i].append(best_vb)

    # Pass 3B: Rescue image options, "如图" cues, and strictly enclosed visual blocks.
    def _card_vertical_window(idx):
        blks = assigned[idx]
        if blks:
            top = min(b["bbox"][1] for b in blks)
            bot = max(b["bbox"][3] for b in blks)
            cols = {segment.column_of(page_splits, (b["bbox"][0] + b["bbox"][2]) / 2) for b in blks}
        else:
            vboxes = card_infos[idx]["vision_boxes"]
            top = min(b[1] for b in vboxes)
            bot = max(b[3] for b in vboxes)
            cols = set(card_infos[idx]["vision_cols"])
        next_top = 1000.0
        for nxt in range(idx + 1, num_cards):
            nblks = assigned[nxt]
            nboxes = [b["bbox"] for b in nblks] if nblks else card_infos[nxt]["vision_boxes"]
            for nb in nboxes:
                if not page_splits or segment.column_of(page_splits, (nb[0] + nb[2]) / 2) in cols:
                    next_top = min(next_top, nb[1])
                    break
            if next_top < 1000.0:
                break
        return top, bot, next_top, cols

    for i, info in enumerate(card_infos):
        card = info["card"]
        top, bot, next_top, cols = _card_vertical_window(i)
        page_figs = [f for f in (card.get("figures") or []) if isinstance(f, dict) and f.get("page_idx") == page_idx]
        owned_ids = [b["seq"] for b in assigned[i]]
        labels = _option_labels(owned_ids, by_seq)
        options = card.get("options") if isinstance(card.get("options"), dict) else {}
        needs_option_images = (
            info["is_choice"]
            and len(labels) >= 2
            and len(page_figs) < len(labels)
            and (
                len(options) < len(labels)
                or any(not str(options.get(k) or "").strip() or "见块" in str(options.get(k) or "") for k, _ in labels)
            )
        )
        if needs_option_images:
            cand_vbs = [
                vb
                for vb in visual_blocks
                if vb["seq"] not in claimed_visuals
                and (not page_splits or segment.column_of(page_splits, (vb["bbox"][0] + vb["bbox"][2]) / 2) in cols)
                and vb["bbox"][3] >= top - 25.0
                and vb["bbox"][1] <= min(1000.0, next_top - 2.0)
            ]
            if len(cand_vbs) >= 2:
                sorted_labels = sorted(labels, key=lambda item: (item[1][1], item[1][0]))
                sorted_vbs = sorted(cand_vbs, key=lambda b: (b["bbox"][1], b["bbox"][0]))
                existing_slots = {f.get("slot") for f in page_figs}
                pairs = list(zip(sorted_labels, sorted_vbs)) if len(sorted_labels) == len(sorted_vbs) else []
                if not pairs:
                    used_vb = set()
                    for key, lb in sorted_labels:
                        if key in existing_slots:
                            continue
                        lcx, lcy = (lb[0] + lb[2]) / 2, (lb[1] + lb[3]) / 2
                        avail = [vb for vb in sorted_vbs if vb["seq"] not in used_vb]
                        if not avail:
                            break
                        best = min(
                            avail,
                            key=lambda vb: (
                                abs((vb["bbox"][1] + vb["bbox"][3]) / 2 - lcy) * 2.0
                                + abs((vb["bbox"][0] + vb["bbox"][2]) / 2 - lcx)
                            ),
                        )
                        used_vb.add(best["seq"])
                        pairs.append(((key, lb), best))
                for (key, _), vb in pairs:
                    if key in existing_slots:
                        continue
                    card.setdefault("figures", []).append({"page_idx": page_idx, "bbox": list(vb["bbox"]), "slot": key})
                    existing_slots.add(key)
                    claimed_visuals.add(vb["seq"])
                    if vb not in assigned[i]:
                        assigned[i].append(vb)
                    if isinstance(options, dict) and key in options:
                        val = str(options.get(key) or "").strip()
                        if (
                            not val
                            or "见块" in val
                            or re.match(
                                r"^[\[【（(]\s*(图象|图像|图片|图)\s*[A-Ha-h]?\s*(?:[，,：:]?\s*见块\s*\d+)?\s*[\]】）)]",
                                val,
                            )
                        ):
                            options[key] = ""
                page_figs = [
                    f for f in (card.get("figures") or []) if isinstance(f, dict) and f.get("page_idx") == page_idx
                ]

        if not page_figs and ("如图" in info["stem"] or "下图" in info["stem"]):
            cand_vbs = [
                vb
                for vb in visual_blocks
                if vb["seq"] not in claimed_visuals
                and (not page_splits or segment.column_of(page_splits, (vb["bbox"][0] + vb["bbox"][2]) / 2) in cols)
                and (
                    any(_box_inter_area(vb["bbox"], vbox) > 0 for vbox in info["vision_boxes"])
                    or (vb["bbox"][3] >= top - 20.0 and vb["bbox"][1] <= min(bot + 45.0, next_top - 2.0))
                )
            ]
            if cand_vbs:
                best = min(
                    cand_vbs,
                    key=lambda vb: (
                        min(_box_y_dist(vb["bbox"], b["bbox"]) for b in assigned[i])
                        if assigned[i]
                        else min(_box_y_dist(vb["bbox"], vbox) for vbox in info["vision_boxes"])
                    ),
                )
                card.setdefault("figures", []).append(
                    {"page_idx": page_idx, "bbox": list(best["bbox"]), "slot": "stem"}
                )
                claimed_visuals.add(best["seq"])
                if best not in assigned[i]:
                    assigned[i].append(best)

        # Strictly enclosed unclaimed visual blocks belong to the card's block set
        # only when within both vertical and horizontal bounds (or when the card has
        # an explicit figure cue), avoiding stray margin doodles.
        if assigned[i]:
            min_x = min(b["bbox"][0] for b in assigned[i])
            max_x = max(b["bbox"][2] for b in assigned[i])
            has_fig_cue = bool(page_figs) or any(word in info["stem"] for word in ("如图", "下图", "图", "表"))
            for vb in visual_blocks:
                if vb["seq"] in claimed_visuals or vb in assigned[i]:
                    continue
                if page_splits and segment.column_of(page_splits, (vb["bbox"][0] + vb["bbox"][2]) / 2) not in cols:
                    continue
                vertically_in = vb["bbox"][1] >= top - 5.0 and vb["bbox"][3] <= bot + 5.0
                horizontally_in = vb["bbox"][0] >= min_x - 20.0 and vb["bbox"][2] <= max_x + 20.0
                if vertically_in and (horizontally_in or has_fig_cue):
                    assigned[i].append(vb)
                    claimed_visuals.add(vb["seq"])

    # Stage 4: Build safe regions, enforce figure containment & guard against severe truncation.
    snapped_count = 0
    for i, info in enumerate(card_infos):
        card = info["card"]
        owned = assigned[i]
        if not owned:
            _add_snap_flag(card, "未匹配版面块，保留视觉题框")
            notes.append(
                f"第 {page_idx + 1} 页第 {card.get('number')} 题未匹配到 MinerU 版面块，保留纯视觉题框，请核对。"
            )
            refresh_audit(card)
            continue

        # Truncation guardrail: if MinerU missed the text stem or almost the
        # whole question compared to pure vision, keep vision regions intact
        # (any snapped figure boxes from Stage 3 are still preserved).
        has_text_block = any(b.get("type") not in _SNAP_VISUAL_TYPES for b in owned)
        vision_h = max(b[3] for b in info["vision_boxes"]) - min(b[1] for b in info["vision_boxes"])
        snapped_h = max(b["bbox"][3] for b in owned) - min(b["bbox"][1] for b in owned)
        owned_text_norm = textnorm.canon(" ".join(b.get("_plain", "") for b in owned))
        severe_truncation = (
            not info["is_cont"]
            and len(info["full_norm"]) >= 20
            and len(owned) == 1
            and len(owned_text_norm) < 0.28 * len(info["full_norm"])
            and vision_h >= 60.0
            and snapped_h < 0.42 * vision_h
        )
        missing_stem_blocks = not has_text_block and len(info["stem_norm"]) >= 8
        if severe_truncation or missing_stem_blocks:
            _add_snap_flag(card, "版面块覆盖不全，保留视觉题框")
            notes.append(
                f"第 {page_idx + 1} 页第 {card.get('number')} 题 MinerU 块覆盖不完整，已保留视觉题框，请核对。"
            )
            _merge_card_block_ids(card, [b["seq"] for b in owned])
            refresh_audit(card)
            continue

        owned_seqs = {b["seq"] for b in owned}
        foreign_bboxes = [
            b["bbox"] for other in range(num_cards) if other != i for b in assigned[other] if b["seq"] not in owned_seqs
        ]
        new_page_regions = _build_safe_regions(page_idx, owned, foreign_bboxes, page_splits)
        if not new_page_regions:
            _add_snap_flag(card, "未匹配版面块，保留视觉题框")
            refresh_audit(card)
            continue

        # Keep every figure on this page inside the card's snapped regions.
        for fig in card.get("figures") or []:
            if not isinstance(fig, dict) or fig.get("page_idx") != page_idx:
                continue
            fbox = _valid_box(fig.get("bbox"))
            if not fbox or segment.center_in_regions(page_idx, fbox, new_page_regions):
                continue
            fcol = segment.column_of(page_splits, (fbox[0] + fbox[2]) / 2)
            expanded = False
            for reg in new_page_regions:
                if page_splits and segment.column_of(page_splits, (reg["bbox"][0] + reg["bbox"][2]) / 2) != fcol:
                    continue
                candidate = _union([reg["bbox"], fbox])
                if not _conflicts_foreign(candidate, foreign_bboxes):
                    reg["bbox"] = candidate
                    expanded = True
                    break
            if not expanded:
                new_page_regions.append({"page_idx": page_idx, "bbox": fbox})

        before_regions = [
            r for r in (card.get("regions") or []) if isinstance(r, dict) and r.get("page_idx", -1) < page_idx
        ]
        after_regions = [
            r for r in (card.get("regions") or []) if isinstance(r, dict) and r.get("page_idx", -1) > page_idx
        ]
        card["regions"] = before_regions + new_page_regions + after_regions
        _merge_card_block_ids(card, [b["seq"] for b in owned])
        if card.get("_fast_source") == "vision":
            card["_fast_source"] = "vision_snapped"
        snapped_count += 1
        refresh_audit(card)

    return {
        "snapped": snapped_count,
        "total": len(card_infos),
        "notes": list(dict.fromkeys(notes)),
        "blocks": len(blocks),
    }


def _recover_unnumbered_options(obj, previous):
    """Some page reads use our sentinel 0 but omit continued. Require independent evidence."""
    rows = obj.get("questions") if isinstance(obj, dict) else None
    if not previous or not isinstance(rows, list) or not rows or not isinstance(rows[0], dict):
        return False
    row = rows[0]
    if (
        row.get("number") not in (0, "0")
        or row.get("continued") is not None
        or str(row.get("stem") or "").strip()
        or not previous.get("stem")
        or previous.get("question_type") not in (*qtypes.CHOICE_TYPES, "unknown")
        or row.get("question_type") not in qtypes.CHOICE_TYPES
        or (row.get("section") and previous.get("section") and row["section"] != previous["section"])
    ):
        return False
    options = row.get("options")
    if not isinstance(options, dict) or len(options) < 2 or not set(options).issubset("ABCDEFGH"):
        return False
    keys = "".join(sorted(options))
    if keys not in "ABCDEFGH" or "A" in keys:
        return False
    if len(rows) > 1 and (not isinstance(rows[1], dict) or str(rows[1].get("number")) != str(previous["number"] + 1)):
        return False
    old = previous.get("options") or {}
    if any(k >= keys[0] and str(v).strip() not in ("", "[无法辨认]") for k, v in old.items()):
        return False
    if any(f.get("slot") in options for f in previous.get("figures", [])):
        return False
    row["continued"] = True
    return True


def normalize_response(raw, paper, idx, previous, parse_page, *, blocks=None):
    """Decode one page response and run it through the shared card parser."""
    obj = decode_json(raw)
    overlap_notes = []
    if blocks:
        attach_block_geometry(obj, blocks)
        overlap_notes = _shared_block_notes(obj, blocks, idx)
    _recover_unnumbered_options(obj, previous)
    payload = json.dumps(obj, ensure_ascii=False)
    cards, notes = parse_page(payload, paper, idx, previous, structured=True, allow_shared_regions=True)
    source = "block" if blocks else "vision"
    for card in cards:
        card["_fast_source"] = source
    return cards, notes + overlap_notes


def _section_choice_kind(section):
    explicit = qtypes.section_kind(section)
    if explicit in qtypes.CHOICE_TYPES:
        return explicit
    head = re.split(r"[：:]", str(section or ""), maxsplit=1)[0]
    if "多选" in head or "多项选择" in head:
        return "multiple_choice"
    if "单选" in head or "单项选择" in head:
        return "single_choice"
    return ""


def postprocess(cards):
    """Propagate sections across pages and fix choice types from section titles."""
    notes = []
    last_section = ""
    previous_number = None
    for card in cards:
        section = str(card.get("section") or "").strip()
        number = card.get("number")
        if section:
            card["section"] = section
            last_section = section
        elif last_section and (previous_number is None or type(number) is int and number > previous_number):
            card["section"] = last_section
        if type(number) is int:
            previous_number = number
    for card in cards:
        section = str(card.get("section") or "")
        kind = _section_choice_kind(section)
        options = card.get("options") or {}
        figures = card.get("figures") or []
        current = card.get("question_type")
        is_choice = len(options) >= 2 or len(figures) >= 2
        if not is_choice:
            continue
        if current in ("single_choice", "multiple_choice") or kind:
            target = kind or ("multiple_choice" if current == "multiple_choice" else "single_choice")
            if current != target and target:
                card["question_type"] = target
                notes.append(f"第 {card.get('number')} 题按大题标题「{section[:40]}」修正题型为 {target}，请核对。")
            elif current not in ("single_choice", "multiple_choice") and target:
                card["question_type"] = target
    return notes


def option_keys(card):
    keys = set(card.get("options") or {})
    keys.update(f.get("slot") for f in card.get("figures") or [])
    return keys.intersection("ABCDEFGH")


def mark_option_fragment(row, blocks):
    """A stemless image draft can still contain clear printed option labels."""
    if not blocks or (
        row.get("stem") and not row.get("options") and row.get("question_type") not in qtypes.CHOICE_TYPES
    ):
        return
    labels = re.findall(r"(?:^|\s)([A-H])\s*[.．、:：)）]", witness_text(row, blocks))
    if len(labels) >= 2 and labels == sorted(set(labels)):
        row["_printed_options"] = labels


def trim_option_tail(card, blocks):
    """Stop an oversized continuation frame before a printed next-section title."""
    regions = card.get("regions") or []
    if len(regions) < 2 or regions[0]["page_idx"] == regions[-1]["page_idx"] or card.get("figures"):
        return
    last = regions[-1]
    page = last["page_idx"]
    if regions[-2]["page_idx"] == page:
        return
    keys = set(card.get("options") or {})
    if not set("ABCD").issubset(keys):
        return
    left, top, right, bottom = last["bbox"]
    local = sorted(
        (
            b
            for b in blocks
            if b.get("page_idx") == page
            and b.get("bbox")
            and b.get("type") == "text"
            and abs(b["bbox"][0] - left) < 35
            and top <= b["bbox"][1] < bottom
        ),
        key=lambda b: b["bbox"][1],
    )
    labels = []
    for b in local:
        text = (b.get("text") or "").strip()
        if re.match(r"^[一二三四五六七八九十]+[、.．]\s*(?:填空题|解答题|选择题|判断题|单项选择题|多项选择题)", text):
            y = b["bbox"][1]
            letters = "".join(k for k, _ in labels)
            if (
                len(labels) >= 2
                and letters in "ABCDEFGH"
                and letters[-1] == max(keys)
                and max(end for _, end in labels) < y - 2
            ):
                last["bbox"] = [left, top, right, y - 2]
            return
        labels.extend((k, b["bbox"][3]) for k in re.findall(r"(?:^|\s)([A-H])\s*[.．、:：)）]", text))


def recover_option_region(card, blocks, notes):
    """Include the next unlabelled formula in the review crop, never guess its text."""
    keys = option_keys(card) | set(card.get("_printed_options", []))
    regions = card["regions"]
    if "B" not in keys or not 1 < len(regions) <= 12:
        return
    first = regions[0]["page_idx"]
    if regions[-1]["page_idx"] != first + 1 or card.get("_option_context"):
        return
    # A diagram in the margin can extend below the last line of print.
    text_boxes = [b["bbox"] for b in blocks if b.get("page_idx") == first and b.get("type") == "text"]
    front = [
        (reg, box)
        for reg in regions
        if reg["page_idx"] == first
        for box in text_boxes
        if box and segment.center_in_regions(first, box, [reg]) and box[0] >= reg["bbox"][0] - 10
    ]
    if not front:
        return
    anchor, (x, _, right, bottom) = max(front, key=lambda pair: pair[1][3])
    candidates = []
    for block in blocks:
        if block.get("page_idx") != first or not block.get("bbox"):
            continue
        left, t, r, b = block["bbox"]
        if 0 <= t - bottom <= 25 and x - 10 <= left < right and left - x <= 65:
            candidates.append((t, block["seq"], block))
    if not candidates:
        return
    _, seq, block = min(candidates)
    if block["type"] != "equation":
        return
    left, t, r, b = block["bbox"]
    if b - t > 60 or r > max(box[2] for _, box in front) + 20 or left - x < 15:
        return
    existing = next((reg for reg in regions if reg["page_idx"] == first and reg["bbox"] == block["bbox"]), None)
    expanded = [max(x, left - 30), t, r, b]
    if existing:
        existing["bbox"] = expanded
        card["_option_context"] = True
        return
    missing_a = "A" not in keys or "无法辨认" in (card.get("options") or {}).get("A", "")
    if not missing_a:
        return
    for region in regions:
        if region["page_idx"] != first:
            continue
        x0, y0, x1, y1 = region["bbox"]
        if x0 <= left and x1 >= r and y0 <= t <= y1:
            region["bbox"] = [min(x0, expanded[0]), y0, x1, max(y1, b)]
            card["_option_context"] = True
            return
    if len(regions) == 12:
        return
    regions.insert(regions.index(anchor) + 1, {"page_idx": first, "bbox": expanded})
    if card.get("_block_ids"):
        _merge_card_block_ids(card, [seq])
    card["_option_context"] = True
    notes.append(f"第 {card['number']} 题跨页选项从 B 开始，已纳入上页相邻公式，请核对 A 项。")


def refresh_audit(card):
    flags = []
    stem = str(card.get("stem") or "")
    options = card.get("options") or {}
    figures = card.get("figures") or []
    text_all = stem + "\n" + "\n".join(str(v or "") for v in options.values())
    if "[无法辨认]" in text_all or "无法辨认" in text_all:
        flags.append("含[无法辨认]")
    confidence = card.get("_confidence")
    if isinstance(confidence, (int, float)) and not isinstance(confidence, bool) and confidence < 0.80:
        flags.append(f"低置信度{confidence:.2f}")
    question_type = card.get("question_type")
    keys = option_keys(card)
    seen = keys | set(card.get("_printed_options", []))
    if seen and len(keys) < ord(max(seen)) - ord("A") + 1:
        flags.append("选项有缺读")
    if card.get("_math_spots"):
        flags.append("公式符号有分歧")
    if card.get("_grid_bound"):
        flags.append("图片选项，需看图确认")
    if card.get("_ignored_sketches"):
        flags.append("请核对排除的手写草图")
    if question_type in ("single_choice", "multiple_choice"):
        if len(keys) < 3:
            if not options and len(figures) >= 2:
                flags.append("图片选项，需看图确认")
            else:
                flags.append("选项不足")
        elif any(str(v).strip() in ("", "[无法辨认]") for v in options.values()):
            flags.append("选项有缺读")
    if not stem.strip():
        flags.append("空题干")
    if "如图" in stem and not figures:
        flags.append("题干提如图但无配图")
    if card.get("answer") or card.get("analysis"):
        flags.append("带印刷答案解析")
    for warning in card.get("_warnings") or []:
        text = str(warning)
        if any(word in text for word in AUDIT_WORDS):
            flags.append("模型疑点:" + text[:70])
    for snap_flag in card.get("_snap_flags") or []:
        text = str(snap_flag).strip()
        if text:
            flags.append(text)
    card["_audit_flags"] = list(dict.fromkeys(flags))
    return card["_audit_flags"]


def _is_geometry_only_warning(text):
    value = str(text or "")
    return any(word in value for word in _GEOMETRY_WARNING_WORDS) and not any(
        word in value for word in _TEXT_WARNING_WORDS
    )


def has_hard_reread_flag(card):
    flags = card.get("_audit_flags") or refresh_audit(card)
    for flag in flags:
        if flag in ("公式符号有分歧", "含[无法辨认]", "选项不足", "选项有缺读", "空题干"):
            return True
        if flag.startswith("模型疑点:"):
            body = flag[5:]
            if not _is_geometry_only_warning(body) and any(word in body for word in _HARD_WARNING_WORDS):
                return True
    return False


def witness_confirms_card(card, witness):
    """Whether independent MinerU OCR strongly agrees with a vision_snapped card."""
    if card.get("_fast_source") != "vision_snapped":
        return False
    if has_hard_reread_flag(card):
        return False
    witness_norm = textnorm.canon(witness or "")
    stem_norm = textnorm.canon(card.get("stem") or "")
    if len(stem_norm) < 15 or len(witness_norm) < 15:
        return False
    stem_matched = sum(
        blk.size
        for blk in SequenceMatcher(None, stem_norm, witness_norm, autojunk=False).get_matching_blocks()
        if blk.size >= 3
    )
    if stem_matched / len(stem_norm) < 0.88:
        return False
    options = card.get("options") or {}
    for val in options.values():
        opt_norm = textnorm.canon(val)
        if not opt_norm:
            continue
        if opt_norm in witness_norm:
            continue
        if len(opt_norm) < 4:
            return False
        opt_matched = sum(
            blk.size
            for blk in SequenceMatcher(None, opt_norm, witness_norm, autojunk=False).get_matching_blocks()
            if blk.size >= 2
        )
        if opt_matched / len(opt_norm) < 0.85:
            return False
    return True


def has_strong_flag(card):
    flags = card.get("_audit_flags") or refresh_audit(card)
    for flag in flags:
        if flag in BENIGN_FLAGS:
            continue
        if flag in ("公式符号有分歧", "含[无法辨认]", "选项不足", "选项有缺读"):
            return True
        if flag.startswith("模型疑点:") and not _is_geometry_only_warning(flag[5:]):
            return True
    return False


def needs_reread(card):
    flags = card.get("_audit_flags") or refresh_audit(card)
    for flag in flags:
        if flag in BENIGN_FLAGS:
            continue
        if flag.startswith("低置信度") or flag in ("公式符号有分歧", "含[无法辨认]", "选项不足", "选项有缺读"):
            return True
        if flag.startswith("模型疑点:") and not _is_geometry_only_warning(flag[5:]):
            return True
    return False


def reread_priority(card):
    card.get("_audit_flags") or refresh_audit(card)
    strong = 0 if has_strong_flag(card) else 1
    confidence = card.get("_confidence")
    if not isinstance(confidence, (int, float)) or isinstance(confidence, bool):
        confidence = 1.0
    number = card.get("number")
    return (strong, confidence, number if type(number) is int else 9999)


def primary_page(card):
    pages = sorted({r["page_idx"] for r in card.get("regions", []) if isinstance(r, dict)})
    return pages[0] if pages else None


def witness_text(card, blocks):
    """Printed text witness for a fast card, preferring its assigned block ids."""
    by_seq = {b.get("seq"): b for b in blocks or [] if isinstance(b, dict)}
    selected = [by_seq[bid] for bid in card.get("_block_ids") or [] if bid in by_seq]
    regions = [r for r in card.get("regions", []) if isinstance(r, dict)]
    if not selected and regions:
        selected = [
            b
            for b in blocks or []
            if isinstance(b, dict)
            and b.get("bbox")
            and any(
                b.get("page_idx") == r.get("page_idx") and segment.center_in_regions(r["page_idx"], b["bbox"], [r])
                for r in regions
            )
        ]
    parts = []
    for block in selected:
        text = ""
        if block.get("html"):
            try:
                text = tables.to_text(block["html"])
            except Exception:
                text = ""
        if not text:
            text = str(block.get("text") or "")
        if text.strip():
            parts.append(text)
    return "\n".join(parts)


def crop_card(card, page_loader):
    """Crop every region of a card (also cross-page) with the shared recheck helpers."""
    from . import doubt_recheck

    padded = doubt_recheck._padded_regions(card.get("regions") or [])
    if not padded:
        return None
    try:
        image, _ = imaging.stack_regions(padded, page_loader)
    except Exception:
        return None
    if image.width < 20 or image.height < 20:
        return None
    return doubt_recheck._upscale_for_recheck(image)


def parse_reread(raw, paper, idx, original, parse_page):
    obj = decode_json(raw)
    if isinstance(obj, dict) and isinstance(obj.get("questions"), list):
        obj = obj["questions"][0] if obj["questions"] else {}
    if not isinstance(obj, dict):
        raise ValueError("局部重读没有返回 JSON 对象。")
    boxes = [r["bbox"] for r in original.get("regions", []) if r.get("page_idx") == idx]
    if not boxes:
        raise ValueError("待重读题缺少本页题框。")
    row = {
        "number": original["number"],
        "boxes": boxes,
        "stem": obj.get("stem", ""),
        "options": obj.get("options") if isinstance(obj.get("options"), dict) else {},
        "question_type": obj.get("question_type") or original.get("question_type") or "unknown",
        "printed_answer": obj.get("printed_answer", ""),
        "printed_analysis": obj.get("printed_analysis", ""),
        "confidence": obj.get("confidence"),
        "warnings": obj.get("warnings") if isinstance(obj.get("warnings"), list) else [],
    }
    payload = json.dumps({"questions": [row]}, ensure_ascii=False)
    cards, _ = parse_page(payload, paper, idx, None, structured=True)
    if not cards:
        raise ValueError("局部重读没有生成题卡。")
    cards[0]["_only_handwriting"] = obj.get("only_handwritten_diagrams") is True
    return cards[0]


def apply_reread(original, updated, witness=""):
    """Merge a focused re-read conservatively.

    Reuses the old doubt-recheck guard: an independent re-read is evidence,
    not an unconditional replacement.  It is accepted when MinerU's printed
    text settles a difference in its favour; otherwise it must remove at
    least one concrete doubt without introducing a new one.  The original
    page geometry and figures are always kept.
    Returns ``accepted`` / ``same`` / ``kept`` / ``diff`` / ``rejected``.
    """
    stem = str(updated.get("stem") or "").strip()
    if not stem or stem == "续题":
        return "rejected"
    if "[无法辨认]" in stem and "[无法辨认]" not in str(original.get("stem") or ""):
        return "rejected"
    before_flags = refresh_audit(original)
    if updated.get("options") and not set(original.get("options") or {}).issubset(updated["options"]):
        return "rejected"
    candidate = dict(original)
    candidate["stem"] = updated["stem"]
    if updated.get("options") or not original.get("options"):
        candidate["options"] = updated.get("options") or {}
    if updated.get("question_type") and updated.get("question_type") != "unknown":
        candidate["question_type"] = updated["question_type"]
    candidate["_confidence"] = updated.get("_confidence", original.get("_confidence"))
    candidate["_warnings"] = updated.get("_warnings") or []
    after_flags = refresh_audit(candidate)
    if textnorm.same_reading(original, updated):
        original["_reread"] = True
        return "same"
    choice = textnorm.witness_choice(original, updated, witness) if witness else None
    accept = False
    if choice == "b":
        accept = True
    elif choice == "a":
        accept = False
    else:
        before_core = [flag for flag in before_flags if flag not in BENIGN_FLAGS]
        after_core = [flag for flag in after_flags if flag not in BENIGN_FLAGS]
        accept = len(after_core) < len(before_core)
    original["_reread"] = True
    if not accept:
        return "kept" if choice == "a" else "diff"
    original["stem"] = updated["stem"]
    if updated.get("options") or not original.get("options"):
        original["options"] = updated.get("options") or {}
    if updated.get("question_type") and updated.get("question_type") != "unknown":
        original["question_type"] = updated["question_type"]
    for key in ("answer", "analysis"):
        if updated.get(key):
            original[key] = updated[key]
    if updated.get("_confidence") is not None:
        original["_confidence"] = updated["_confidence"]
    original["_warnings"] = updated.get("_warnings") or []
    return "accepted"


def strip_internal(cards):
    return [{key: value for key, value in card.items() if not str(key).startswith("_")} for card in cards]
