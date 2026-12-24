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

from PIL import Image, ImageDraw, ImageFont

from . import imaging, segment, tables, textnorm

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
9. 只输出 JSON，不要 Markdown 代码块，不要解释。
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
11. confidence 取 0–1；疑点写入 warnings。只输出 JSON，不要 Markdown 代码块或解释。
"""

REREAD_PROMPT = """你是题有据的试卷结构化录入员。这是一次独立复核：原图已按本题范围裁出并放大，只看这张裁图重新核对，不要参考任何已有的识读结果，也不要为了迎合显示编号补写题号。请输出这一题的结构化题卡 JSON，严格只输出一个 JSON 对象。

字段：
{"number":题号整数,"question_type":"single_choice|multiple_choice|fill_blank|free_response|true_false|unknown","stem":"题干原文（含小问，不含题号、不含选项正文、不含答案解析）","options":{"A":"...","B":"..."},"printed_answer":"","printed_analysis":"","confidence":0.95,"warnings":[]}

规则：
1. 公式用 LaTeX，行内 $...$；逐字核对指数、分数、根号、正负号、上下标、字母；看不清写 "[无法辨认]" 并写 warnings，不凭常识补全。
2. 选择题选项正文分别放 options；没有选项写 {}。选项是图片时 options 可留空；填空题看空位/横线，不看选项数；解答题 free_response。
3. 本裁图没有印答案/解析就两个字段都留空字符串，绝不自行解题或编造；忽略手写。
4. 只输出 JSON，不要 Markdown 代码块或解释。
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


def decode_json(raw: str):
    """Decode model JSON, tolerating TeX backslashes and a surrounding fence."""
    s = (raw or "").strip()
    s = re.sub(r"^```(?:json)?\s*", "", s, flags=re.I)
    s = re.sub(r"\s*```$", "", s)
    repaired = re.sub(r"(?<!\\)\\(?=[A-Za-z]{2,})", r"\\\\", s)
    repaired = re.sub(r"(?<!\\)\\(?=[()\[\]{},;!|])", r"\\\\", repaired)
    for candidate in (s, repaired):
        try:
            return json.loads(candidate)
        except Exception:
            pass
    match = re.search(r"\{", repaired)
    if match:
        try:
            obj, _ = json.JSONDecoder().raw_decode(repaired[match.start() :])
            return obj
        except Exception:
            pass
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
        out.append(f'[{block["seq"]}|{block.get("type") or "text"}|{block["bbox"]}] {text}')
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
                    or re.match(r"^[\[【（(]\s*(图象|图像|图片|图)\s*[A-Ha-h]?\s*(?:[，,：:]?\s*见块\s*\d+)?\s*[\]】）)]", value)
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
            notes.append(f"第 {idx + 1} 页块{seq}同时被第{'、'.join(str(n) for n in labels)}题引用，题框会重叠，请核对。")
    return notes


def normalize_response(raw, paper, idx, previous, parse_page, *, blocks=None):
    """Decode one page response and run it through the shared card parser."""
    obj = decode_json(raw)
    overlap_notes = []
    if blocks:
        attach_block_geometry(obj, blocks)
        overlap_notes = _shared_block_notes(obj, blocks, idx)
    payload = json.dumps(obj, ensure_ascii=False)
    cards, notes = parse_page(payload, paper, idx, previous, structured=True, allow_shared_regions=bool(blocks))
    source = "block" if blocks else "vision"
    for card in cards:
        card["_fast_source"] = source
    return cards, notes + overlap_notes


def _section_choice_kind(section):
    head = re.split(r"[：:]", str(section or ""), 1)[0]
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
    if question_type in ("single_choice", "multiple_choice"):
        if len(options) < 3:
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
    card["_audit_flags"] = list(dict.fromkeys(flags))
    return card["_audit_flags"]


def has_strong_flag(card):
    flags = card.get("_audit_flags") or refresh_audit(card)
    for flag in flags:
        if flag in BENIGN_FLAGS:
            continue
        if flag in ("含[无法辨认]", "选项不足", "选项有缺读"):
            return True
        if flag.startswith("模型疑点:"):
            return True
    return False


def needs_reread(card):
    flags = card.get("_audit_flags") or refresh_audit(card)
    for flag in flags:
        if flag in BENIGN_FLAGS:
            continue
        if flag.startswith("低置信度") or flag in ("含[无法辨认]", "选项不足", "选项有缺读"):
            return True
        if flag.startswith("模型疑点:"):
            return True
    return False


def reread_priority(card):
    flags = card.get("_audit_flags") or refresh_audit(card)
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
                b.get("page_idx") == r.get("page_idx")
                and segment.center_in_regions(r["page_idx"], b["bbox"], [r])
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