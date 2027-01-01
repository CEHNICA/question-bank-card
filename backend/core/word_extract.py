"""Direct lossless extraction of questions, formulas, tables, images, and answers from DOCX."""

from __future__ import annotations

import hashlib
import html as html_lib
import io
import json
import posixpath
import re
import sys
import zipfile
from pathlib import Path
from typing import Any

from PIL import Image

from . import printed_answers, prose, qtypes, textnorm
from .word_mtef import ole_equation_to_latex
from .word_omml import OMML_NS, WORD_NS, omml_to_latex

REL_NS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
PKG_REL_NS = "http://schemas.openxmlformats.org/package/2006/relationships"
DRAWING_A_NS = "http://schemas.openxmlformats.org/drawingml/2006/main"
WP_NS = "http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"
MC_NS = "http://schemas.openxmlformats.org/markup-compatibility/2006"
VML_NS = "urn:schemas-microsoft-com:vml"
OFFICE_O_NS = "urn:schemas-microsoft-com:office:office"

FLAG_OLE_EQUATION_FALLBACK = "含未能自动转成可编辑公式的旧版公式对象，已保留原公式图，请对照原卷核对"
FLAG_VECTOR_DRAWING = "检测到 Word 线条或矢量绘图，未内嵌为独立图片；请对照左侧原卷点“配图”框选补图，或确认无图"
FLAG_VECTOR_IMAGE_UNREADABLE = "含无法直接转码的矢量图元（WMF/EMF），请对照左侧原卷点“配图”框选补图"
FLAG_ANSWER_MISMATCH_PREFIX = "卷末参考答案核对提醒："

_SYM_CHAR_MAP: dict[str, str] = {
    "F044": "△",
    "F0D0": "∠",
    "F05E": "⊥",
    "F0B0": "°",
    "F0B1": "±",
    "F0B4": "×",
    "F0B8": "÷",
    "F0A3": "≤",
    "F0B3": "≥",
    "F0B9": "≠",
    "F0BB": "≈",
    "F0BA": "≡",
    "F0A5": "∞",
    "F0CE": "∈",
    "F0CF": "∉",
    "F0CC": "⊂",
    "F0CD": "⊆",
    "F0C8": "∪",
    "F0C7": "∩",
    "F0C6": "∅",
    "F0AE": "→",
    "F0DE": "⇒",
    "F0DB": "⇔",
    "F070": "π",
    "F061": "α",
    "F062": "β",
    "F067": "γ",
    "F071": "θ",
    "F06C": "λ",
    "F077": "ω",
    # The rest of the Adobe Symbol encoding.  Word stores these as F0xx;
    # without them a square root, sum, integral or arrow silently vanished
    # from the imported stem.
    "F022": "∀",
    "F024": "∃",
    "F027": "∋",
    "F02A": "∗",
    "F02D": "−",
    "F040": "≅",
    "F05C": "∴",
    "F07E": "∼",
    "F0A0": "€",
    "F0A1": "ϒ",
    "F0A2": "′",
    "F0A4": "⁄",
    "F0A6": "ƒ",
    "F0A7": "♣",
    "F0A8": "♦",
    "F0A9": "♥",
    "F0AA": "♠",
    "F0AB": "↔",
    "F0AC": "←",
    "F0AD": "↑",
    "F0AF": "↓",
    "F0B2": "″",
    "F0B5": "∝",
    "F0B6": "∂",
    "F0B7": "•",
    "F0BC": "…",
    "F0BF": "↵",
    "F0C0": "ℵ",
    "F0C1": "ℑ",
    "F0C2": "ℜ",
    "F0C3": "℘",
    "F0C4": "⊗",
    "F0C5": "⊕",
    "F0C9": "⊃",
    "F0CA": "⊇",
    "F0CB": "⊄",
    "F0D1": "∇",
    "F0D2": "®",
    "F0D3": "©",
    "F0D4": "™",
    "F0D5": "∏",
    "F0D6": "√",
    "F0D7": "⋅",
    "F0D8": "¬",
    "F0D9": "∧",
    "F0DA": "∨",
    "F0DC": "⇐",
    "F0DD": "⇑",
    "F0DF": "⇓",
    "F0E0": "◊",
    "F0E1": "⟨",
    "F0E2": "®",
    "F0E3": "©",
    "F0E4": "™",
    "F0E5": "∑",
    "F0F1": "⟩",
    "F0F2": "∫",
    "F0F3": "⌠",
    "F0F5": "⌡",
    "F041": "Α",
    "F042": "Β",
    "F043": "Χ",
    "F045": "Ε",
    "F046": "Φ",
    "F047": "Γ",
    "F048": "Η",
    "F049": "Ι",
    "F04A": "ϑ",
    "F04B": "Κ",
    "F04C": "Λ",
    "F04D": "Μ",
    "F04E": "Ν",
    "F04F": "Ο",
    "F050": "Π",
    "F051": "Θ",
    "F052": "Ρ",
    "F053": "Σ",
    "F054": "Τ",
    "F055": "Υ",
    "F056": "ς",
    "F057": "Ω",
    "F058": "Ξ",
    "F059": "Ψ",
    "F05A": "Ζ",
    "F063": "χ",
    "F064": "δ",
    "F065": "ε",
    "F066": "φ",
    "F068": "η",
    "F069": "ι",
    "F06A": "ϕ",
    "F06B": "κ",
    "F06D": "µ",
    "F06E": "ν",
    "F06F": "ο",
    "F072": "ρ",
    "F073": "σ",
    "F074": "τ",
    "F075": "υ",
    "F076": "ϖ",
    "F078": "ξ",
    "F079": "ψ",
    "F07A": "ζ",
}

# Common non-math Word symbol fonts.  They are not exhaustive; the important
# part is that a known glyph is kept instead of silently disappearing.
_WINGDINGS3_CHAR_MAP: dict[str, str] = {"F07C": "◂", "F07D": "▸", "F07E": "◃"}
_WINGDINGS2_CHAR_MAP: dict[str, str] = {"F050": "✓", "F052": "☑", "F053": "☒", "F054": "☒"}
_WINGDINGS_CHAR_MAP: dict[str, str] = {"F0FC": "✔", "F0FD": "☒", "F0FE": "☑"}
_WEBDINGS_CHAR_MAP: dict[str, str] = {"F061": "✔", "F063": "□", "F067": "■", "F078": "⊖"}


def _symbol_char(font: str, code: str, warnings: list[str]) -> str:
    """Decode a ``w:sym`` run, keeping the font's real glyph.

    The old code always used the Symbol table and ignored ``w:font``, so a
    Wingdings 3 arrow or a Wingdings 2 check mark was dropped.  Unknown codes
    are recorded instead of vanishing without a trace.
    """
    code = (code or "").upper()
    if len(code) == 2 and all(character in "0123456789ABCDEF" for character in code):
        code = f"F0{code}"
    normalized = re.sub(r"[\s_-]+", "", font or "").lower()
    table = _SYM_CHAR_MAP
    if normalized in {"wingdings3", "wingdingsiii"}:
        table = _WINGDINGS3_CHAR_MAP
    elif normalized in {"wingdings2", "wingdingsii"}:
        table = _WINGDINGS2_CHAR_MAP
    elif normalized in {"wingdings", "wingdings1", "wingdingsi"}:
        table = _WINGDINGS_CHAR_MAP
    elif normalized == "webdings":
        table = _WEBDINGS_CHAR_MAP
    value = table.get(code)
    if value is not None:
        return value
    # Some producers put a plain Unicode code point in w:char (for example
    # 221A for a square root) instead of the font's F0xx slot.  Keep it when
    # it is a real character; private-use F0xx values are not.
    try:
        point = int(code, 16)
    except ValueError:
        point = -1
    # The ASCII slots of Adobe Symbol are the ASCII characters themselves.
    if table is _SYM_CHAR_MAP and 0xF020 <= point <= 0xF07E:
        return chr(point - 0xF000)
    if 0x20 <= point <= 0x10FFFF and not (0xE000 <= point <= 0xF8FF) and not (0xD800 <= point <= 0xDFFF):
        return chr(point)
    warnings.append(f"{font or 'Symbol'} {code}")
    return ""


_CN_DIGITS = ("零", "一", "二", "三", "四", "五", "六", "七", "八", "九", "十")
_CN_DIGIT_VAL: dict[str, int] = {
    "零": 0,
    "〇": 0,
    "一": 1,
    "二": 2,
    "两": 2,
    "三": 3,
    "四": 4,
    "五": 5,
    "六": 6,
    "七": 7,
    "八": 8,
    "九": 9,
}
_FULLWIDTH_DIGITS_TRANS = str.maketrans("０１２３４５６７８９", "0123456789")
_INVISIBLE_LEAD_CHARS = "\ufeff\u200b\u200c\u200d\u2060"
_BRACKET_PAIRS: dict[str, str] = {"【": "】", "[": "]", "［": "］", "〖": "〗", "〔": "〕", "(": ")", "（": "）"}
_LEAD_DECOR = r"[*※＊▲△★☆◆◇●○■□▶▸►❖✦•·\s]*"

_NOTICE_HEADER_RE = re.compile(r"^\s*(?:注意事项|考生须知|答题须知|考试须知|答卷须知)\s*[：:]?")
_INSTRUCTION_RE = re.compile(
    r"答题前|答卷前|答题卡|答题纸|准考证|考生号|考籍号|条形码|考试结束|签字笔|2B\s*铅笔|"
    r"试题卷|试卷上|本试卷|考试时间|草稿纸|选涂|涂黑|作答无效|答题无效|交回"
)
_SEAL_LINE_RE = re.compile(r"密\s*封\s*线|装\s*订\s*线|不要答题|不得答题")
_SECTION_RE = re.compile(
    r"^\s*(?:[一二三四五六七八九十]{1,3}\s*[、.．]|第\s*[一二三四五六七八九十0-9]{1,3}\s*[部分大题章节讲篇单元课]|"
    r"[ⅠⅡⅢⅣⅤⅥⅦⅧⅨⅩ]+\s*[、.．])\s*\S"
)
_PAREN_CN_SECTION_RE = re.compile(r"^\s*[（(]\s*[一二三四五六七八九十]{1,2}\s*[)）]\s*\S")
_HANDOUT_NUMBERED_SECTION_RE = re.compile(
    rf"^{_LEAD_DECOR}(?:\*{{1,2}}\s*)?(?P<open>[【\[［〖〔(（])?\s*"
    r"(?:核心考点|高频考点|知识清单|典例剖析|微专题|知识点|重难点|探究点|能力点|易错点|"
    r"题型|考点|专题|模块|类型|考法|方法|角度|方向|模型|热点|重点|难点|板块)\s*"
    r"(?:[一二三四五六七八九十]{1,3}|\d{1,2}(?:\.\d{1,2})?(?!\d))\s*"
    r"(?P<close>[】\]］〗〕)）])?(?:\s*\*{1,2})?(?:\s*[:：.．、\-—–]?\s*.*)$"
)
_PURE_SECTION_BANNER_RE = re.compile(
    rf"^{_LEAD_DECOR}(?:\*{{1,2}}\s*)?(?P<open>[【\[［〖〔(（])?\s*"
    r"(?:知识梳理|知识回顾|知识清单|知识点归纳|知识归纳|知识小结|必备知识|核心知识|概念辨析|"
    r"典例精讲|典例剖析|典例分析|典型例题|例题精讲|课堂例题|名师点睛|规律方法|方法总结|归纳总结|"
    r"解题通法|类题通法|思维建模|易错提醒|易错警示|易错辨析|课堂小结|反思感悟|新知探究|合作探究|"
    r"自主学习|课前预习|课前热身|课后巩固练习|课后练习|课后作业|课后巩固|课后提升|课后训练|"
    r"课堂练习|课堂检测|课堂小测|随堂练习|随堂检测|当堂检测|"
    r"达标检测|过关检测|自我检测|基础过关|基础巩固|能力提升|拓展提升|培优提升|分层训练|"
    r"综合训练|强化训练|同步训练|课时作业|复习巩固|综合运用|拓广探索|真题演练|真题体验|真题再现|"
    r"实战演练|模拟演练|高考真题|中考真题)"
    r"\s*(?P<close>[】\]］〗〕)）])?(?:\s*\*{1,2})?\s*[:：]?\s*$"
)

# 教辅/讲义常见命名题号关键词：按最长优先排序，区分「例题族」「变式族」「强训练词」「受限词」。
_EXAMPLE_KEYWORDS = (
    "典型例题",
    "经典例题",
    "例题",
    "典例",
    "范例",
    "引例",
    "精例",
    "考例",
    "母题",
    "例",
    "Example",
    "Ex.",
    "Ex",
)
_VARIANT_KEYWORDS = (
    "同类变式",
    "母题变式",
    "延伸变式",
    "拓展变式",
    "变式训练",
    "变式练习",
    "变式探究",
    "变式拓展",
    "变式演练",
    "变式巩固",
    "变式提升",
    "变式题",
    "变式",
    "类题",
)
_STRONG_EXERCISE_KEYWORDS = (
    "跟踪训练",
    "跟踪练习",
    "针对训练",
    "针对练习",
    "对点训练",
    "对点练习",
    "即时训练",
    "即时练习",
    "同步训练",
    "同步练习",
    "巩固训练",
    "巩固练习",
    "强化训练",
    "强化练习",
    "拓展训练",
    "拓展练习",
    "提升训练",
    "迁移训练",
    "基础训练",
    "能力训练",
    "分层训练",
    "综合训练",
    "过关训练",
    "实战演练",
    "真题演练",
    "举一反三",
    "小试牛刀",
    "牛刀小试",
    "试一试",
    "做一做",
    "练一练",
    "高考真题",
    "中考真题",
    "练习题",
    "训练题",
    "模拟题",
    "预测题",
    "改编题",
    "自测题",
    "检测题",
    "热身题",
    "基础题",
    "提升题",
    "拓展题",
    "压轴题",
    "习题",
    "考题",
    "真题",
)
_GUARDED_EXERCISE_KEYWORDS = (
    "练习",
    "训练",
    "演练",
    "练",
    "检测",
    "自测",
    "巩固",
    "过关",
    "模拟",
    "押题",
    "预测",
    "改编",
    "热身",
    "思考",
    "探究",
    "问题",
)
_UNNUMBERED_BANNER_KEYWORDS = (
    "变式训练",
    "变式练习",
    "变式探究",
    "变式拓展",
    "变式演练",
    "同类变式",
    "母题变式",
    "变式题",
    "变式",
    "跟踪训练",
    "跟踪练习",
    "针对训练",
    "针对练习",
    "对点训练",
    "对点练习",
    "即时训练",
    "即时练习",
    "巩固练习",
    "巩固训练",
    "举一反三",
    "小试牛刀",
    "牛刀小试",
    "试一试",
    "做一做",
    "练一练",
    "典型例题",
    "经典例题",
    "例题",
    "典例",
    "母题",
    "练习",
)
_EXAMPLE_KW_SET = {k.lower().rstrip(".") for k in _EXAMPLE_KEYWORDS}
_VARIANT_KW_SET = set(_VARIANT_KEYWORDS)
_GUARDED_KW_SET = set(_GUARDED_EXERCISE_KEYWORDS)

_ALL_NAMED_KW_ALT = "|".join(
    re.escape(k)
    for k in sorted(
        (*_EXAMPLE_KEYWORDS, *_VARIANT_KEYWORDS, *_STRONG_EXERCISE_KEYWORDS, *_GUARDED_EXERCISE_KEYWORDS),
        key=len,
        reverse=True,
    )
)
_UNNUMBERED_KW_ALT = "|".join(re.escape(k) for k in sorted(_UNNUMBERED_BANNER_KEYWORDS, key=len, reverse=True))

_NAMED_QUESTION_RE = re.compile(
    rf"^{_LEAD_DECOR}(?:\*{{1,2}}\s*)?(?P<open>[【\[［〖〔(（])?\s*"
    rf"(?P<kw>{_ALL_NAMED_KW_ALT})\s*(?P<kw_close>[】\]］〗〕)）])?\s*"
    r"(?P<num>\d{1,3}(?!\d)(?:\s*[-－—–―−.．_]\s*\d{1,3}(?!\d)){0,2}"
    r"|[一二三四五六七八九十]{1,3}(?:\s*[-－—–―−]\s*\d{1,3}(?!\d))?)"
    r"\s*(?P<close>[】\]］〗〕)）])?(?:\s*\*{1,2})?"
    r"(?P<sep>\s*[.．、:：,，)）]\s*|\s+)?(?P<rest>.*)$",
    re.S | re.I,
)
_ORDINAL_TI_RE = re.compile(
    rf"^{_LEAD_DECOR}(?:\*{{1,2}}\s*)?(?P<open>[【\[［〖〔(（])?\s*"
    r"第\s*(?P<num>\d{1,3}(?!\d)|[一二三四五六七八九十]{1,3})\s*小?题\s*"
    r"(?P<close>[】\]］〗〕)）])?(?:\s*\*{1,2})?"
    r"(?P<sep>\s*[.．、:：)）]\s*|\s+)?(?P<rest>.*)$",
    re.S,
)
_SHORT_TI_RE = re.compile(
    rf"^{_LEAD_DECOR}(?:\*{{1,2}}\s*)?(?P<open>[【\[［〖〔])?\s*"
    r"(?P<prefix>题|[TQ])\s*(?P<num>\d{1,3}(?!\d)(?:\s*[-－—–―−]\s*\d{1,3}(?!\d))?)\s*"
    r"(?P<close>[】\]］〗〕])?(?:\s*\*{1,2})?"
    r"(?P<sep>\s*[.．、:：)）]\s*|\s+)?(?P<rest>.*)$",
    re.S,
)
_BRACKET_NUM_RE = re.compile(
    rf"^{_LEAD_DECOR}(?:\*{{1,2}}\s*)?(?P<open>[【\[［〖〔])\s*"
    r"(?P<num>\d{1,3}(?!\d)(?:\s*[-－—–―−]\s*\d{1,3}(?!\d))?)\s*"
    r"(?P<close>[】\]］〗〕])(?:\s*\*{1,2})?"
    r"(?P<sep>\s*[.．、:：]\s*|\s+)?(?P<rest>.*)$",
    re.S,
)
_COMPOUND_NUM_RE = re.compile(
    rf"^{_LEAD_DECOR}(?:\*{{1,2}}\s*)?(?P<a>\d{{1,2}})\s*[-－—–―−]\s*(?P<b>\d{{1,2}})(?!\d)"
    r"(?:\s*\*{1,2})?(?P<sep>\s*[.．、:：)）]\s*|\s+)(?P<rest>.+)$",
    re.S,
)
_PLAIN_NUM_RE = re.compile(
    rf"^{_LEAD_DECOR}(?:\*{{1,2}}\s*)?(?P<num>\d{{1,3}})(?!\d)(?:\s*\*{{1,2}})?"
    r"(?P<sep>\s*[.．、:：]\s*)(?P<rest>.*)$",
    re.S,
)
_RIGHT_PAREN_NUM_RE = re.compile(
    rf"^{_LEAD_DECOR}(?:\*{{1,2}}\s*)?(?P<num>\d{{1,3}})(?!\d)(?:\s*\*{{1,2}})?"
    r"(?P<sep>\s*[)）]\s*)(?P<rest>.*)$",
    re.S,
)
_PAREN_NUM_RE = re.compile(
    rf"^{_LEAD_DECOR}(?:\*{{1,2}}\s*)?(?P<open>[（(])\s*(?P<num>\d{{1,2}})(?!\d)\s*(?P<close>[）)])"
    r"(?:\s*\*{1,2})?(?P<sep>\s*[.．、:：]?\s*)(?P<rest>.+)$",
    re.S,
)
_UNNUMBERED_BANNER_RE = re.compile(
    rf"^{_LEAD_DECOR}(?:\*{{1,2}}\s*)?(?P<open>[【\[［〖〔(（])?\s*"
    rf"(?P<kw>{_UNNUMBERED_KW_ALT})\s*"
    r"(?P<close>[】\]］〗〕)）])?(?:\s*\*{1,2})?"
    r"(?P<sep>\s*[:：.．、]\s*|\s+)?(?P<rest>.*)$",
    re.S,
)

# 防止把题干/解析中的回指语句或普通量词误拆成新题
_LABEL_REFERENCE_RE = re.compile(
    r"^(?:中(?:的|命题|已知|所述|给出|求)?|的(?:结果|证明|解法|结论|条件|方法|思路|答案|解析)|"
    r"参见|见上?例|所示|类似|同理|相同|不同|[和与及到至]\s*(?:例|变式|题|\d))"
)
_MEASURE_WORD_RE = re.compile(
    r"^(?:天|日|周|月|年|岁|小时|分钟|分种|秒|次|遍|轮|场|回|个|件|名|人|批|组|种|步|"
    r"米|千米|厘米|毫米|克|千克|吨|元|角|块|页|倍|题|小题|道|篇|节|章|卷|套|份|张|"
    r"(?:cm|mm|km|kg|ml|m|g|L)(?![A-Za-z])|%|℃)"
)
_QUESTION_CUE_RE = re.compile(
    r"[？?]|_{2,}|（\s*）|\(\s*\)|\$|"
    r"(?:已知|若|设|求|证明|求证|判断|计算|选择|填空|下列|如图|观察|说明|比较|解答|化简|解方程|解不等式|把|将|在\S{0,16}(?:中|上))"
)
_QUESTION_START_RE = _PLAIN_NUM_RE
_OPTION_TOKEN_RE = re.compile(r"(?:^|(?<=[\s\t　;；]))([A-HＡ-Ｈ])\s*[.．、:：)）]\s*")
_SINGLE_CELL_OPT_RE = re.compile(r"^\s*([A-HＡ-Ｈ])\s*[.．、:：)）]\s*(.*)$", re.S)


def _parse_cn_number(token: str) -> int | None:
    s = str(token or "").strip()
    if not s:
        return None
    if s.isdigit():
        val = int(s)
        return val if val >= 1 else None
    if s == "十":
        return 10
    if "十" in s:
        parts = s.split("十", 1)
        tens = 1 if not parts[0] else _CN_DIGIT_VAL.get(parts[0])
        ones = 0 if not parts[1] else _CN_DIGIT_VAL.get(parts[1])
        if tens is None or ones is None:
            return None
        val = tens * 10 + ones
        return val if val >= 1 else None
    if len(s) == 1 and s in _CN_DIGIT_VAL:
        val = _CN_DIGIT_VAL[s]
        return val if val >= 1 else None
    return None


def _brackets_match(open_br: str | None, close_br: str | None) -> bool:
    if open_br:
        return bool(close_br and _BRACKET_PAIRS.get(open_br) == close_br)
    return not close_br


def _normalize_num_token(raw_num: str) -> tuple[str, int | None, bool]:
    """Normalize a number token such as ``1－1``, ``1.2``, ``一`` -> (norm_str, first_int, is_compound)."""
    compact = re.sub(r"\s+", "", raw_num.translate(_FULLWIDTH_DIGITS_TRANS))
    compact = re.sub(r"[－—–―−_]", "-", compact).replace("．", ".")
    if re.search(r"[-.]", compact):
        parts = re.split(r"[-.]", compact)
        norm_parts: list[str] = []
        first_int: int | None = None
        for p in parts:
            n = _parse_cn_number(p)
            if n is None:
                return compact, None, True
            if first_int is None:
                first_int = n
            norm_parts.append(str(n))
        sep = "." if "." in compact and "-" not in compact else "-"
        return sep.join(norm_parts), first_int, True
    n = _parse_cn_number(compact)
    return (str(n) if n is not None else compact), n, False


def _canonical_kw_family(kw: str) -> str:
    clean = kw.strip()
    low = clean.lower().rstrip(".")
    if low in _EXAMPLE_KW_SET:
        return "例"
    if clean in _VARIANT_KW_SET:
        return "变式"
    return clean


def match_question_start(
    text: str, *, allow_right_paren: bool = False, allow_paren_num: bool = False, allow_unnumbered: bool = False
) -> dict[str, Any] | None:
    """Match a Word question start line (numeric, compound, 例1, 变式1-1, 跟踪训练1-2, etc.).

    Returns a dict ``{label, label_key, alias_key, number, is_plain_numeric, is_example,
    is_compound, is_unnumbered, style, rest}`` or ``None``.
    """
    scan = str(text or "").lstrip(_INVISIBLE_LEAD_CHARS)
    if not scan.strip():
        return None
    norm = scan.translate(_FULLWIDTH_DIGITS_TRANS)

    # 1. Named handout labels: 例1, 【例1】, 【变式】1-1, 变式1-1, 【变式 1－1】, 跟踪训练1-2, 典例1, 举一反三1, ...
    m = _NAMED_QUESTION_RE.match(norm)
    if m:
        open_br = m.group("open") or ""
        kw_close = m.group("kw_close") or ""
        close_br = m.group("close") or ""
        trailing_rp = not open_br and not kw_close and close_br in {")", "）"}
        brackets_ok = (
            (not open_br and not kw_close and not close_br)
            or trailing_rp
            or (bool(open_br) and bool(kw_close) and not close_br and _BRACKET_PAIRS.get(open_br) == kw_close)
            or (bool(open_br) and not kw_close and bool(close_br) and _BRACKET_PAIRS.get(open_br) == close_br)
        )
    else:
        trailing_rp = False
        brackets_ok = False
    if m and brackets_ok:
        kw = m.group("kw")
        sep = m.group("sep") or ""
        rest = scan[m.start("rest") :]
        norm_num, first_int, is_compound = _normalize_num_token(m.group("num"))
        if first_int is not None and 1 <= first_int <= 300:
            # English Example / Ex requires a boundary so words cannot collide.
            is_ascii_kw = kw.isascii()
            has_strong_sep = bool(open_br) or trailing_rp or any(ch in sep for ch in ".．、:：)）")
            if is_ascii_kw and not has_strong_sep and not sep and rest and rest[0].isalnum():
                m = None
            else:
                rest_stripped = rest.lstrip()
                rejected = False
                if not has_strong_sep and rest_stripped and _LABEL_REFERENCE_RE.match(rest_stripped):
                    rejected = True
                if not rejected and not open_br and not is_compound and rest_stripped:
                    if (kw in _GUARDED_KW_SET or not sep) and _MEASURE_WORD_RE.match(rest_stripped):
                        rejected = True
                if not rejected:
                    fam = _canonical_kw_family(kw)
                    is_ex = fam == "例"
                    label_kw = "例" if kw.lower().rstrip(".") in {"example", "ex"} else kw
                    label = f"{label_kw}{norm_num}"
                    return {
                        "label": label,
                        "label_key": f"{kw}:{norm_num}",
                        "alias_key": f"{fam}:{norm_num}",
                        "number": first_int,
                        "is_plain_numeric": False,
                        "is_example": is_ex,
                        "is_compound": is_compound,
                        "is_unnumbered": False,
                        "style": "named",
                        "rest": rest_stripped,
                    }

    # 2. Ordinal "第1题" / "【第12题】" / "第一题"
    m = _ORDINAL_TI_RE.match(norm)
    if m and (
        _brackets_match(m.group("open"), m.group("close")) or (not m.group("open") and m.group("close") in {")", "）"})
    ):
        norm_num, first_int, _ = _normalize_num_token(m.group("num"))
        if first_int is not None and 1 <= first_int <= 300:
            open_br = m.group("open") or ""
            sep = m.group("sep") or ""
            rest_stripped = scan[m.start("rest") :].lstrip()
            has_strong_sep = bool(open_br) or any(ch in sep for ch in ".．、:：)）")
            if not (not has_strong_sep and rest_stripped and _LABEL_REFERENCE_RE.match(rest_stripped)):
                return {
                    "label": f"第{norm_num}题",
                    "label_key": f"num:{norm_num}",
                    "alias_key": f"num:{norm_num}",
                    "number": first_int,
                    "is_plain_numeric": True,
                    "is_example": False,
                    "is_compound": False,
                    "is_unnumbered": False,
                    "style": "ordinal",
                    "rest": rest_stripped,
                }

    # 3. Short "题1" / "【题1-1】" / "T1." / "Q1."
    m = _SHORT_TI_RE.match(norm)
    if m and _brackets_match(m.group("open"), m.group("close")):
        prefix = m.group("prefix")
        open_br = m.group("open") or ""
        sep = m.group("sep") or ""
        rest_stripped = scan[m.start("rest") :].lstrip()
        norm_num, first_int, is_compound = _normalize_num_token(m.group("num"))
        has_punct_sep = bool(open_br) or any(ch in sep for ch in ".．、:：)）")
        if first_int is not None and 1 <= first_int <= 300:
            # T1 / Q1 must have brackets or explicit punctuation (avoid physics T1 = 300K, Q1 = 5C).
            if not (
                (prefix in {"T", "Q"} and not has_punct_sep)
                or (not has_punct_sep and rest_stripped and _LABEL_REFERENCE_RE.match(rest_stripped))
            ):
                return {
                    "label": f"{prefix}{norm_num}",
                    "label_key": f"num:{norm_num}",
                    "alias_key": f"num:{norm_num}",
                    "number": first_int,
                    "is_plain_numeric": not is_compound,
                    "is_example": False,
                    "is_compound": is_compound,
                    "is_unnumbered": False,
                    "style": "short_ti",
                    "rest": rest_stripped,
                }

    # 4. Bracketed numeric: 【1】 / [1] / 【1-1】
    m = _BRACKET_NUM_RE.match(norm)
    if m and _brackets_match(m.group("open"), m.group("close")):
        norm_num, first_int, is_compound = _normalize_num_token(m.group("num"))
        rest_stripped = scan[m.start("rest") :].lstrip()
        if first_int is not None and 1 <= first_int <= 300:
            return {
                "label": norm_num,
                "label_key": f"num:{norm_num}",
                "alias_key": f"num:{norm_num}",
                "number": first_int,
                "is_plain_numeric": not is_compound,
                "is_example": False,
                "is_compound": is_compound,
                "is_unnumbered": False,
                "style": "bracket_num",
                "rest": rest_stripped,
            }

    # 5. Compound hyphenated numeric: 1-1. / 1-1、 / 1-1： / 1-1 已知...
    m = _COMPOUND_NUM_RE.match(norm)
    if m:
        a_val, b_val = int(m.group("a")), int(m.group("b"))
        sep = m.group("sep") or ""
        rest_stripped = scan[m.end("sep") :].lstrip()
        has_punct_sep = any(ch in sep for ch in ".．、:：)）")
        if 1 <= a_val <= 99 and 1 <= b_val <= 99 and rest_stripped:
            is_range_unit = bool(_MEASURE_WORD_RE.match(rest_stripped))
            compact_letters = re.findall(r"[A-Ha-h]", rest_stripped)
            is_compact_ans = bool(
                not has_punct_sep
                and b_val >= a_val
                and len(compact_letters) >= 2
                and len(compact_letters) == (b_val - a_val + 1)
                and re.fullmatch(r"[A-Ha-h\s,，、;；]+", rest_stripped)
            )
            starts_math_op = rest_stripped[0] in "=＝+＋-－×÷<>≤≥≠≈/"
            has_space_around_dash = bool(re.search(r"\d\s+[-－—–―−]|[-－—–―−]\s+\d", norm[: m.end("b")]))
            if (
                not is_range_unit
                and not is_compact_ans
                and not starts_math_op
                and (has_punct_sep or (not has_space_around_dash and not rest_stripped[0].isdigit()))
            ):
                norm_num = f"{a_val}-{b_val}"
                return {
                    "label": norm_num,
                    "label_key": f"num:{norm_num}",
                    "alias_key": f"num:{norm_num}",
                    "number": a_val,
                    "is_plain_numeric": False,
                    "is_example": False,
                    "is_compound": True,
                    "is_unnumbered": False,
                    "style": "compound_num",
                    "rest": rest_stripped,
                }

    # 6. Standard numeric: 1. / 1． / 1、 / 1： / 1:
    m = _PLAIN_NUM_RE.match(norm)
    if m:
        num_val = int(m.group("num"))
        sep_raw = m.group("sep")
        sep_ch = sep_raw.strip()
        rest_raw = scan[m.end("sep") :]
        rest_stripped = rest_raw.lstrip()
        has_space_after_sep = sep_raw.endswith((" ", "\t", "\u3000", "\u00a0"))
        if 1 <= num_val <= 300:
            rejected = False
            # Decimal guard: 3.14 is a decimal, while 2.2025年 is a year after question number.
            if sep_ch in {".", "．"} and not has_space_after_sep and rest_raw[:1].isdigit():
                if not re.match(r"^\d{4}\s*年", rest_raw):
                    rejected = True
            # Ratio guard: 1:2 / 1：3 is a ratio, not question 1.
            elif sep_ch in {":", "："}:
                if (not has_space_after_sep and rest_raw[:1].isdigit()) or re.match(
                    r"^\d+(?:\s*[:：]\s*\d+)*\s*(?:$|[,，。;；=＝的])", rest_stripped
                ):
                    rejected = True
            # Enumeration guard: 1、2、3都是正数 is a list, not question 1.
            elif sep_ch == "、" and not has_space_after_sep and re.match(r"^\d{1,3}\s*、", rest_raw):
                rejected = True
            if not rejected:
                return {
                    "label": str(num_val),
                    "label_key": f"num:{num_val}",
                    "alias_key": f"num:{num_val}",
                    "number": num_val,
                    "is_plain_numeric": True,
                    "is_example": False,
                    "is_compound": False,
                    "is_unnumbered": False,
                    "style": "plain_num",
                    "rest": rest_stripped,
                }

    # 7. Right-paren numeric: 1) / 1） (only when allowed so sub-questions inside an active card are safe)
    if allow_right_paren:
        m = _RIGHT_PAREN_NUM_RE.match(norm)
        if m:
            num_val = int(m.group("num"))
            rest_stripped = scan[m.end("sep") :].lstrip()
            if 1 <= num_val <= 300 and rest_stripped:
                return {
                    "label": str(num_val),
                    "label_key": f"num:{num_val}",
                    "alias_key": f"num:{num_val}",
                    "number": num_val,
                    "is_plain_numeric": True,
                    "is_example": False,
                    "is_compound": False,
                    "is_unnumbered": False,
                    "style": "right_paren",
                    "rest": rest_stripped,
                }

    # 7b. Parenthesized numeric: (1) / （1） ONLY when no active parent question exists and text looks like a question.
    if allow_paren_num:
        m = _PAREN_NUM_RE.match(norm)
        if m and _brackets_match(m.group("open"), m.group("close")):
            num_val = int(m.group("num"))
            rest_stripped = scan[m.end("sep") :].lstrip()
            if 1 <= num_val <= 99 and rest_stripped and _QUESTION_CUE_RE.search(rest_stripped):
                return {
                    "label": f"({num_val})",
                    "label_key": f"num:{num_val}",
                    "alias_key": f"num:{num_val}",
                    "number": num_val,
                    "is_plain_numeric": True,
                    "is_example": False,
                    "is_compound": False,
                    "is_unnumbered": False,
                    "style": "paren_num",
                    "rest": rest_stripped,
                }

    # 8. Optional unnumbered banner with inline stem or standalone header (e.g., 【变式】已知... / 变式：...)
    if allow_unnumbered:
        m = _UNNUMBERED_BANNER_RE.match(norm)
        if m and _brackets_match(m.group("open"), m.group("close")):
            kw = m.group("kw")
            open_br = m.group("open") or ""
            sep = m.group("sep") or ""
            rest_stripped = scan[m.start("rest") :].lstrip()
            # Require brackets, colon/punct separator, or standalone empty rest so prose starting with "练习..." won't hit.
            has_marker = bool(open_br) or any(ch in sep for ch in ":：.．、") or not rest_stripped
            if has_marker:
                fam = _canonical_kw_family(kw)
                return {
                    "label": kw,
                    "label_key": f"{kw}:unnumbered",
                    "alias_key": f"{fam}:unnumbered",
                    "number": 0,
                    "is_plain_numeric": False,
                    "is_example": fam == "例",
                    "is_compound": False,
                    "is_unnumbered": True,
                    "style": "unnumbered",
                    "rest": rest_stripped,
                }

    return None


def is_section_heading(text: str) -> bool:
    """Detect exam/handout section headings without colliding with question starts or solution tags."""
    cleaned = str(text or "").lstrip(_INVISIBLE_LEAD_CHARS).strip()
    if not cleaned or len(cleaned) > 80:
        return False
    if "?" in cleaned or "？" in cleaned or "$" in cleaned:
        return False
    if match_question_start(cleaned) is not None:
        return False
    if _SECTION_RE.match(cleaned):
        return True
    if len(cleaned) <= 40 and "=" not in cleaned and _PAREN_CN_SECTION_RE.match(cleaned):
        return True
    m_handout = _HANDOUT_NUMBERED_SECTION_RE.match(cleaned.translate(_FULLWIDTH_DIGITS_TRANS))
    if m_handout and _brackets_match(m_handout.group("open"), m_handout.group("close")):
        return True
    m_pure = _PURE_SECTION_BANNER_RE.match(cleaned)
    return bool(m_pure and _brackets_match(m_pure.group("open"), m_pure.group("close")))


def _looks_like_short_subtitle(text: str) -> bool:
    cleaned = str(text or "").strip()
    if not cleaned:
        return True
    if len(cleaned) > 20:
        return False
    if _QUESTION_CUE_RE.search(cleaned):
        return False
    return not any(ch in cleaned for ch in "，。；,;!！")


def _local(el: Any) -> str:
    tag = str(getattr(el, "tag", "") or "")
    return tag.rsplit("}", 1)[-1] if "}" in tag else tag


def _w_attr(el: Any, name: str, default: str = "") -> str:
    for key in (f"{{{WORD_NS}}}{name}", f"{{{REL_NS}}}{name}", name):
        val = el.get(key)
        if val is not None:
            return str(val)
    return default


def _cn_numeral(n: int) -> str:
    if 1 <= n <= 10:
        return _CN_DIGITS[n]
    if 11 <= n <= 19:
        return "十" + _CN_DIGITS[n - 10]
    if 20 <= n <= 99:
        tens, ones = divmod(n, 10)
        return _CN_DIGITS[tens] + "十" + (_CN_DIGITS[ones] if ones else "")
    return str(n)


def _format_num(n: int, fmt: str) -> str:
    if fmt == "none":
        return ""
    if fmt in {
        "chineseCounting",
        "chineseCountingThousand",
        "ideographTraditional",
        "ideographDigital",
        "taiwaneseCounting",
        "japaneseCounting",
    }:
        return _cn_numeral(n)
    if fmt == "decimalZero":
        return f"{n:02d}"
    if fmt == "decimalEnclosedCircle":
        return chr(0x2460 + n - 1) if 1 <= n <= 20 else str(n)
    if fmt == "upperLetter":
        return chr(ord("A") + (max(1, n) - 1) % 26)
    if fmt == "lowerLetter":
        return chr(ord("a") + (max(1, n) - 1) % 26)
    if fmt == "upperRoman":
        romans = ("I", "II", "III", "IV", "V", "VI", "VII", "VIII", "IX", "X")
        return romans[n - 1] if 1 <= n <= len(romans) else str(n)
    return str(n)


class _NumberingResolver:
    """Resolve Word automatic paragraph numbering (word/numbering.xml + word/styles.xml)."""

    def __init__(self, numbering_root: Any | None, styles_root: Any | None) -> None:
        self.abstract_lvls: dict[tuple[str, int], dict[str, Any]] = {}
        self.num_to_abstract: dict[str, str] = {}
        self.overrides: dict[tuple[str, int], int] = {}
        self.style_numpr: dict[str, tuple[str, int]] = {}
        self.counters: dict[tuple[str, int], int] = {}

        if styles_root is not None:
            based_on: dict[str, str] = {}
            for st in styles_root.findall(f".//{{{WORD_NS}}}style"):
                sid = _w_attr(st, "styleId")
                if not sid:
                    continue
                bo = st.find(f"{{{WORD_NS}}}basedOn")
                if bo is not None:
                    parent_sid = _w_attr(bo, "val")
                    if parent_sid:
                        based_on[sid] = parent_sid
                num_pr = st.find(f".//{{{WORD_NS}}}pPr/{{{WORD_NS}}}numPr")
                if num_pr is not None:
                    nid_el = num_pr.find(f"{{{WORD_NS}}}numId")
                    ilvl_el = num_pr.find(f"{{{WORD_NS}}}ilvl")
                    if nid_el is not None:
                        nid = _w_attr(nid_el, "val")
                        ilvl = int(_w_attr(ilvl_el, "val", "0") or "0") if ilvl_el is not None else 0
                        if nid and nid != "0":
                            self.style_numpr[sid] = (nid, ilvl)
            # Inherit numPr through w:basedOn chains (bounded to avoid cycles).
            for sid in list(based_on):
                if sid in self.style_numpr:
                    continue
                cur = sid
                seen: set[str] = {cur}
                while cur in based_on:
                    cur = based_on[cur]
                    if cur in seen:
                        break
                    seen.add(cur)
                    if cur in self.style_numpr:
                        self.style_numpr[sid] = self.style_numpr[cur]
                        break

        if numbering_root is not None:
            for abs_el in numbering_root.findall(f"{{{WORD_NS}}}abstractNum"):
                aid = _w_attr(abs_el, "abstractNumId")
                for lvl in abs_el.findall(f"{{{WORD_NS}}}lvl"):
                    ilvl = int(_w_attr(lvl, "ilvl", "0") or "0")
                    start_el = lvl.find(f"{{{WORD_NS}}}start")
                    fmt_el = lvl.find(f"{{{WORD_NS}}}numFmt")
                    txt_el = lvl.find(f"{{{WORD_NS}}}lvlText")
                    suff_el = lvl.find(f"{{{WORD_NS}}}suff")
                    self.abstract_lvls[(aid, ilvl)] = {
                        "start": int(_w_attr(start_el, "val", "1") or "1") if start_el is not None else 1,
                        "fmt": _w_attr(fmt_el, "val", "decimal") if fmt_el is not None else "decimal",
                        "text": _w_attr(txt_el, "val", f"%{ilvl + 1}.") if txt_el is not None else f"%{ilvl + 1}.",
                        "suff": _w_attr(suff_el, "val", "tab") if suff_el is not None else "tab",
                    }
            for num_el in numbering_root.findall(f"{{{WORD_NS}}}num"):
                nid = _w_attr(num_el, "numId")
                abs_ref = num_el.find(f"{{{WORD_NS}}}abstractNumId")
                if nid and abs_ref is not None:
                    self.num_to_abstract[nid] = _w_attr(abs_ref, "val")
                for ov in num_el.findall(f"{{{WORD_NS}}}lvlOverride"):
                    ilvl = int(_w_attr(ov, "ilvl", "0") or "0")
                    st_ov = ov.find(f"{{{WORD_NS}}}startOverride")
                    if st_ov is not None:
                        self.overrides[(nid, ilvl)] = int(_w_attr(st_ov, "val", "1") or "1")

    def prefix_for_paragraph(self, p_el: Any) -> str:
        ppr = p_el.find(f"{{{WORD_NS}}}pPr")
        if ppr is None:
            return ""
        nid = ""
        ilvl = 0
        num_pr = ppr.find(f"{{{WORD_NS}}}numPr")
        if num_pr is not None:
            nid_el = num_pr.find(f"{{{WORD_NS}}}numId")
            ilvl_el = num_pr.find(f"{{{WORD_NS}}}ilvl")
            nid = _w_attr(nid_el, "val") if nid_el is not None else ""
            ilvl = int(_w_attr(ilvl_el, "val", "0") or "0") if ilvl_el is not None else 0
            if nid == "0":
                return ""
        if not nid:
            pstyle = ppr.find(f"{{{WORD_NS}}}pStyle")
            sid = _w_attr(pstyle, "val") if pstyle is not None else ""
            if sid in self.style_numpr:
                nid, ilvl = self.style_numpr[sid]
        if not nid or nid not in self.num_to_abstract:
            return ""
        aid = self.num_to_abstract[nid]
        spec = self.abstract_lvls.get((aid, ilvl))
        if not spec or spec["fmt"] == "bullet":
            return ""
        key = (nid, ilvl)
        if key not in self.counters:
            self.counters[key] = self.overrides.get(key, spec["start"])
        else:
            self.counters[key] += 1
        for deeper in range(ilvl + 1, 9):
            self.counters.pop((nid, deeper), None)

        rendered = str(spec["text"])
        for lv in range(ilvl + 1):
            lv_spec = self.abstract_lvls.get((aid, lv), spec)
            val = self.counters.get((nid, lv), lv_spec["start"])
            rendered = rendered.replace(f"%{lv + 1}", _format_num(val, lv_spec["fmt"]))
        if ilvl == 0 and re.fullmatch(r"\d{1,3}", rendered.strip()):
            rendered = f"{rendered.strip()}."
        sep = " " if spec["suff"] in {"tab", "space"} else ""
        return f"{rendered}{sep}"


def _decode_media_to_png(raw_bytes: bytes, suffix: str = "") -> dict[str, Any] | None:
    """Convert embedded Word raster/metafile bytes into a verified PNG asset dict."""
    try:
        suffix = (suffix or "").lower()
        if suffix in {".emz", ".wmz"}:
            # Compressed metafile: gzip container around EMF/WMF.
            import gzip

            raw_bytes = gzip.decompress(raw_bytes)
            suffix = ".emf" if suffix == ".emz" else ".wmf"
        with Image.open(io.BytesIO(raw_bytes)) as img:
            if suffix in {".wmf", ".emf"}:
                # Metafiles default to a low logical DPI; rasterize sharply.
                try:
                    img.load(dpi=300)  # type: ignore[call-arg]
                except TypeError:
                    img.load()
            else:
                img.load()
            if img.width < 2 or img.height < 2:
                return None
            if img.mode in {"RGBA", "LA"} or (img.mode == "P" and "transparency" in img.info):
                rgba = img.convert("RGBA")
                bg = Image.new("RGB", rgba.size, (255, 255, 255))
                bg.paste(rgba, mask=rgba.split()[3])
                rgb = bg
            else:
                rgb = img.convert("RGB")
            max_edge = 2000
            if max(rgb.size) > max_edge:
                scale = max_edge / max(rgb.size)
                rgb = rgb.resize(
                    (max(1, int(rgb.width * scale)), max(1, int(rgb.height * scale))), Image.Resampling.LANCZOS
                )
            buf = io.BytesIO()
            rgb.save(buf, format="PNG", optimize=True)
            png_bytes = buf.getvalue()
            sha = hashlib.sha256(png_bytes).hexdigest()
            return {"bytes": png_bytes, "width": rgb.width, "height": rgb.height, "sha256": sha}
    except Exception:
        return None


def _object_display_pt(obj: Any) -> tuple[float, float]:
    """Word 给嵌入对象标的显示尺寸（pt）：优先 w:object 的 dxaOrig/dyaOrig（twips），
    其次 <v:shape style="width:..pt;height:..pt">。拿不到返回 (0, 0)。"""
    dxa, dya = _w_attr(obj, "dxaOrig"), _w_attr(obj, "dyaOrig")
    try:
        if dxa and dya:
            w, h = float(dxa) / 20.0, float(dya) / 20.0
            if w > 0 and h > 0:
                return round(w, 2), round(h, 2)
    except ValueError:
        pass
    shape = obj.find(f".//{{{VML_NS}}}shape")
    style = (shape.get("style") or "") if shape is not None else ""
    mw = re.search(r"width:\s*([\d.]+)pt", style)
    mh = re.search(r"height:\s*([\d.]+)pt", style)
    if mw and mh:
        w, h = float(mw.group(1)), float(mh.group(1))
        if w > 0 and h > 0:
            return round(w, 2), round(h, 2)
    return 0.0, 0.0


EMU_PER_MM = 36000.0
PT_TO_MM = 25.4 / 72.0


def _extent_mm(container: Any) -> tuple[float, float]:
    """Read DrawingML ``wp:extent`` display size (EMU) as millimeters; (0, 0) if absent."""
    extent = container.find(f".//{{{WP_NS}}}extent")
    if extent is None:
        return 0.0, 0.0
    try:
        w = float(_w_attr(extent, "cx")) / EMU_PER_MM
        h = float(_w_attr(extent, "cy")) / EMU_PER_MM
        if w > 0 and h > 0:
            return round(w, 2), round(h, 2)
    except ValueError:
        pass
    return 0.0, 0.0


def _paragraph_align(p_el: Any) -> str:
    """Map the paragraph's ``w:jc`` alignment to the figure align vocabulary."""
    jc = p_el.find(f"{{{WORD_NS}}}pPr/{{{WORD_NS}}}jc")
    if jc is None:
        return ""
    val = _w_attr(jc, "val")
    return {"start": "left", "both": "left", "left": "left", "center": "center", "right": "right", "end": "right"}.get(
        val, ""
    )


def _wrap_side(container: Any) -> str:
    """Return "left"/"right" when the object is a floating anchor that wraps text, else ""."""
    anchor = container.find(f".//{{{WP_NS}}}anchor")
    if anchor is None and str(container.tag).endswith("}anchor"):
        anchor = container
    if anchor is None:
        return ""
    wraps = ("wrapSquare", "wrapTight", "wrapThrough")
    if not any(anchor.find(f"{{{WP_NS}}}{w}") is not None for w in wraps):
        return ""
    pos_h = anchor.find(f"{{{WP_NS}}}positionH")
    align_el = pos_h.find(f"{{{WP_NS}}}align") if pos_h is not None else None
    align_val = (align_el.text or "").strip() if align_el is not None else ""
    return "right" if align_val == "left" else ("left" if align_val == "right" else "")


def _trim_white_margins(png_bytes: bytes, threshold: int = 245, pad: int = 1) -> tuple[bytes, int, int] | None:
    """Crop the uniform white padding around a rendered formula so the PNG is
    only as large as its ink. Returns (png_bytes, width, height) or None."""
    try:
        with Image.open(io.BytesIO(png_bytes)) as src:
            rgb = src.convert("RGB")
        gray = rgb.convert("L")
        mask = gray.point(lambda value: 255 if value < threshold else 0)
        box = mask.getbbox()
        if not box:
            return None
        left = max(0, box[0] - pad)
        top = max(0, box[1] - pad)
        right = min(rgb.width, box[2] + pad)
        bottom = min(rgb.height, box[3] + pad)
        cropped = rgb.crop((left, top, right, bottom))
        buf = io.BytesIO()
        cropped.save(buf, format="PNG", optimize=True)
        return buf.getvalue(), cropped.width, cropped.height
    except Exception:
        return None


# 每 pt 渲染成 4 像素：CSS 里 1pt = 96/72 px，相当于 3 倍屏清晰度；上限 1600px。
_GDI_PX_PER_PT = 4.0
_GDI_MAX_W = 1600
_GDI_DEFAULT_W = 480

_GDI_METAFILE_PS = r"""param([string]$InDir,[string]$OutDir,[int]$DefaultW=480,[string]$SizesFile="")
Add-Type -AssemblyName System.Drawing
$sizes = @{}
if ($SizesFile -and (Test-Path -LiteralPath $SizesFile)) {
  $map = Get-Content -LiteralPath $SizesFile -Raw -Encoding UTF8 | ConvertFrom-Json
  foreach ($p in $map.PSObject.Properties) { $sizes[$p.Name] = [int]$p.Value }
}
Get-ChildItem -LiteralPath $InDir -File | Where-Object { $_.Extension -match '^\.(wmf|emf)$' } | ForEach-Object {
  $mf = $null; $bmp = $null; $g = $null
  try {
    $mf = New-Object System.Drawing.Imaging.Metafile($_.FullName)
    $ratio = $mf.Height / [double]$mf.Width
    if ($ratio -le 0 -or $ratio -gt 20) { $ratio = 0.3 }
    $w = $DefaultW
    if ($sizes.ContainsKey($_.BaseName)) { $w = [int]$sizes[$_.BaseName] }
    $h = [int][Math]::Max(24, [Math]::Round($w * $ratio))
    $bmp = New-Object System.Drawing.Bitmap($w, $h)
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.Clear([System.Drawing.Color]::White)
    $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::HighQuality
    $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
    $g.DrawImage($mf, 0, 0, $w, $h)
    $bmp.Save((Join-Path $OutDir ($_.BaseName + '.png')), [System.Drawing.Imaging.ImageFormat]::Png)
  } catch {
    Write-Output ("FAIL " + $_.Name)
  } finally {
    if ($g) { $g.Dispose() }
    if ($bmp) { $bmp.Dispose() }
    if ($mf) { $mf.Dispose() }
  }
}
"""


class _DocxContentReader:
    def __init__(self, archive: zipfile.ZipFile, rels: dict[str, str], num_resolver: _NumberingResolver) -> None:
        self.archive = archive
        self.rels = rels
        self.num = num_resolver
        self._media_cache: dict[str, dict[str, Any] | None] = {}
        self.sym_warnings: list[str] = []
        self.omml_warnings: list[str] = []
        self.ole_seq = 0
        self._gdi_assets: dict[str, dict[str, Any]] | None = None
        # Word 给每个公式对象标的显示尺寸（pt）：archive 路径 -> (宽pt, 高pt)。
        # 没标尺寸的公式图退回默认宽度渲染，不再一律拉成 1600px 巨图。
        self._meta_display: dict[str, tuple[float, float]] = {}
        # 同段并排配图的同行分组序号（每个含 ≥2 张题图的段落递增一个组）。
        self._para_group_seq = 0

    def _archive_path(self, r_id: str) -> str:
        target = self.rels.get(r_id)
        if not target:
            return ""
        clean = target.lstrip("/")
        if not clean.startswith("word/"):
            clean = posixpath.normpath(posixpath.join("word", clean))
        return clean

    def scan_object_sizes(self, root: Any) -> None:
        """Record the display size Word assigned to each embedded object's preview."""
        for obj in root.iter(f"{{{WORD_NS}}}object"):
            w_pt, h_pt = _object_display_pt(obj)
            if w_pt <= 0 or h_pt <= 0:
                continue
            img_el = obj.find(f".//{{{VML_NS}}}imagedata")
            if img_el is None:
                continue
            rid = _w_attr(img_el, "id")
            path = self._archive_path(rid) if rid else ""
            if not path:
                continue
            prev = self._meta_display.get(path)
            if prev is None or w_pt > prev[0]:
                self._meta_display[path] = (round(w_pt, 2), round(h_pt, 2))

    def _read_rel_bytes(self, r_id: str) -> tuple[str, bytes] | None:
        clean = self._archive_path(r_id)
        if not clean:
            return None
        try:
            return clean, self.archive.read(clean)
        except KeyError:
            return None

    _META_EXTS = (".wmf", ".emf", ".emz", ".wmz")

    def _gdi_render_all_metafiles(self) -> dict[str, dict[str, Any]]:
        """Rasterize every WMF/EMF media part in one GDI+ batch (Windows only).

        Equation Editor/MathType preview metafiles place glyphs incorrectly in
        Pillow's WMF decoder, while the Windows GDI+ metafile player (the same
        engine Word uses) reproduces them faithfully. Returns a mapping of
        archive path -> PNG asset; empty off Windows or when unavailable.
        """
        if self._gdi_assets is not None:
            return self._gdi_assets
        assets: dict[str, dict[str, Any]] = {}
        self._gdi_assets = assets
        if sys.platform != "win32":
            return assets

        import gzip
        import shutil
        import subprocess
        import tempfile

        tmp: Path | None = None
        try:
            tmp = Path(tempfile.mkdtemp(prefix="qbc-wmf-"))
            in_dir = tmp / "in"
            out_dir = tmp / "out"
            in_dir.mkdir()
            out_dir.mkdir()

            index_to_path: dict[str, str] = {}
            idx = 0
            for name in self.archive.namelist():
                low = name.lower()
                if not low.startswith("word/media/") or not low.endswith(self._META_EXTS):
                    continue
                try:
                    raw = self.archive.read(name)
                except KeyError:
                    continue
                ext = "." + low.rsplit(".", 1)[-1]
                if ext == ".wmz":
                    try:
                        raw, ext = gzip.decompress(raw), ".wmf"
                    except OSError:
                        continue
                elif ext == ".emz":
                    try:
                        raw, ext = gzip.decompress(raw), ".emf"
                    except OSError:
                        continue
                base = f"m{idx}"
                idx += 1
                (in_dir / f"{base}{ext}").write_bytes(raw)
                index_to_path[base] = name

            if not index_to_path:
                return assets

            # 各公式按 Word 里标的显示尺寸渲染（css px 宽 = pt * 96/72，再乘 3 倍清晰度）。
            # 没尺寸的给默认宽度，不能像以前那样统一拉成 1600 宽。
            sizes_by_base: dict[str, int] = {}
            for base, rel_path in index_to_path.items():
                dims = self._meta_display.get(rel_path)
                if dims and dims[0] > 0:
                    px = int(round(dims[0] * _GDI_PX_PER_PT))
                    sizes_by_base[base] = max(24, min(_GDI_MAX_W, px))
            sizes_file = tmp / "sizes.json"
            sizes_file.write_text(json.dumps(sizes_by_base, ensure_ascii=False), encoding="utf-8")

            ps1 = tmp / "conv.ps1"
            ps1.write_text(_GDI_METAFILE_PS, encoding="utf-8-sig")
            powershell = shutil.which("powershell") or "powershell.exe"
            subprocess.run(
                [
                    powershell,
                    "-NoProfile",
                    "-ExecutionPolicy",
                    "Bypass",
                    "-File",
                    str(ps1),
                    "-InDir",
                    str(in_dir),
                    "-OutDir",
                    str(out_dir),
                    "-DefaultW",
                    str(_GDI_DEFAULT_W),
                    "-SizesFile",
                    str(sizes_file),
                ],
                capture_output=True,
                timeout=600,
                check=False,
            )

            for png in out_dir.glob("*.png"):
                arc_path = index_to_path.get(png.stem)
                if not arc_path:
                    continue
                data = png.read_bytes()
                try:
                    with Image.open(io.BytesIO(data)) as im:
                        width, height = im.size
                except Exception:
                    continue
                # 公式预览的 metafile 边界常带大片白边（单个字符也可能画在
                # 一张瘦长画布里）；裁到有墨迹的范围，图才不会被白边撑大。
                trimmed = _trim_white_margins(data)
                if trimmed is not None:
                    data, width, height = trimmed
                asset: dict[str, Any] = {
                    "bytes": data,
                    "width": width,
                    "height": height,
                    "sha256": hashlib.sha256(data).hexdigest(),
                }
                dims = self._meta_display.get(arc_path)
                if dims:
                    asset["display_w_pt"] = dims[0]
                    asset["display_h_pt"] = dims[1]
                assets[arc_path] = asset
        except Exception:
            # GDI rendering is an enhancement; never fail the whole import.
            return assets
        finally:
            if tmp is not None:
                shutil.rmtree(tmp, ignore_errors=True)
        return assets

    def _media_asset(self, r_id: str) -> tuple[dict[str, Any] | None, bool]:
        """Return (decoded_png_dict, is_unreadable_vector_metafile)."""
        if r_id in self._media_cache:
            cached = self._media_cache[r_id]
            return cached, cached is None
        fetched = self._read_rel_bytes(r_id)
        if fetched is None:
            return None, False
        path_str, raw = fetched
        lower_path = path_str.lower()
        suffix = "." + lower_path.rsplit(".", 1)[-1] if "." in lower_path else ""
        is_meta = lower_path.endswith(self._META_EXTS)

        decoded: dict[str, Any] | None = None
        if is_meta and sys.platform == "win32":
            decoded = self._gdi_render_all_metafiles().get(path_str)
        if decoded is None:
            decoded = _decode_media_to_png(raw, suffix)

        self._media_cache[r_id] = decoded
        return decoded, (decoded is None and is_meta)

    def _append_image(self, state: dict[str, Any], asset: dict[str, Any]) -> None:
        state["images"].append(asset)
        state["image_lines"].append(state.get("line_idx", 0))

    def _inspect_visual_container(self, container: Any, state: dict[str, Any]) -> str:
        """Inspect <w:object>, <w:drawing>, <w:pict>, or <mc:AlternateContent>."""
        tag = _local(container)
        if tag == "AlternateContent":
            choice = container.find(f"{{{MC_NS}}}Choice")
            fallback = container.find(f"{{{MC_NS}}}Fallback")
            if choice is not None:
                # If Choice has OMML, raster blip, or OLE object, prefer Choice alone to avoid duplicating Fallback
                has_primary = bool(
                    choice.findall(f".//{{{OMML_NS}}}oMath")
                    or choice.findall(f".//{{{DRAWING_A_NS}}}blip")
                    or choice.findall(f".//{{{OFFICE_O_NS}}}OLEObject")
                )
                if has_primary or fallback is None:
                    return self._inspect_visual_container(choice, state)
                # Vector shape in Choice: check if Fallback has a rasterized preview image
                fb_blips = fallback.findall(f".//{{{VML_NS}}}imagedata") + fallback.findall(
                    f".//{{{DRAWING_A_NS}}}blip"
                )
                if fb_blips:
                    return self._inspect_visual_container(fallback, state)
                return self._inspect_visual_container(choice, state)
            if fallback is not None:
                return self._inspect_visual_container(fallback, state)
            return ""

        # Check for embedded OMML inside textboxes/shapes
        omaths = container.findall(f".//{{{OMML_NS}}}oMath")
        if omaths and not container.findall(f".//{{{OFFICE_O_NS}}}OLEObject"):
            parts = []
            for om in omaths:
                tex, warns = omml_to_latex(om)
                if tex:
                    parts.append(f"${tex}$")
                if warns:
                    state["omml_warnings"].extend(warns)
            if parts:
                return " ".join(parts)

        # 1. Check OLE Equation (MathType / Microsoft Equation 3.0)
        ole_nodes = container.findall(f".//{{{OFFICE_O_NS}}}OLEObject")
        if ole_nodes:
            for ole in ole_nodes:
                ole_rid = _w_attr(ole, "id")
                fetched = self._read_rel_bytes(ole_rid) if ole_rid else None
                if fetched is not None:
                    latex = ole_equation_to_latex(fetched[1])
                    if latex:
                        return f"${latex}$"
                # Fallback: preserve preview image + mark yellow flag
                state["ole_fallback"] = True
                self.ole_seq += 1
                seq = self.ole_seq
                w_pt, h_pt = _object_display_pt(container)
                tagged = False
                for img_el in container.findall(f".//{{{VML_NS}}}imagedata"):
                    img_rid = _w_attr(img_el, "id")
                    if img_rid:
                        asset, unreadable_meta = self._media_asset(img_rid)
                        if asset is not None:
                            if not tagged:
                                # 记下这是第几个【公式N】占位，以及 Word 给它的显示尺寸：
                                # 前端据此把占位换成行内原图，不再当块级配图堆在题后。
                                asset = {**asset, "formula_seq": seq}
                                if w_pt > 0 and h_pt > 0:
                                    asset["display_w_pt"] = w_pt
                                    asset["display_h_pt"] = h_pt
                                tagged = True
                            self._append_image(state, asset)
                        elif unreadable_meta:
                            state["unreadable_meta"] = True
            # Visible inline anchor so the stem never collapses into a gap.
            # The preview image (if decodable) is attached to this paragraph and
            # the question carries the ole_fallback yellow flag for review.
            return f"【公式{self.ole_seq}】"

        # 2. Check embedded raster images (DrawingML a:blip or VML v:imagedata)
        found_raster = False
        ew, eh = _extent_mm(container)
        wrap_side = _wrap_side(container)
        for blip in container.findall(f".//{{{DRAWING_A_NS}}}blip"):
            embed_id = blip.get(f"{{{REL_NS}}}embed") or ""
            if embed_id:
                asset, unreadable_meta = self._media_asset(embed_id)
                if asset is not None:
                    if ew > 0:
                        asset["extent_w_mm"] = ew
                        asset["extent_h_mm"] = eh
                    if wrap_side:
                        asset["source_wrap"] = wrap_side
                    self._append_image(state, asset)
                    found_raster = True
                elif unreadable_meta:
                    state["unreadable_meta"] = True
                    found_raster = True
        if not found_raster:
            for img_el in container.findall(f".//{{{VML_NS}}}imagedata"):
                img_rid = _w_attr(img_el, "id")
                if img_rid:
                    asset, unreadable_meta = self._media_asset(img_rid)
                    if asset is not None:
                        if ew > 0:
                            asset["extent_w_mm"] = ew
                            asset["extent_h_mm"] = eh
                        if wrap_side:
                            asset["source_wrap"] = wrap_side
                        self._append_image(state, asset)
                        found_raster = True
                    elif unreadable_meta:
                        state["unreadable_meta"] = True
                        found_raster = True
        if found_raster:
            return ""

        # 3. Check Word vector shapes / InkML (lines, arcs, grouped geometry without raster blip)
        txbx_nodes = container.findall(f".//{{{WORD_NS}}}txbxContent")
        if txbx_nodes:
            para_lines = [
                "".join(t.text or "" for t in p.findall(f".//{{{WORD_NS}}}t")).strip()
                for txbx in txbx_nodes
                for p in txbx.findall(f"{{{WORD_NS}}}p")
            ]
            inner_text = "\n".join(line for line in para_lines if line).strip()
        else:
            inner_text = "".join(t.text or "" for t in container.findall(f".//{{{WORD_NS}}}t")).strip()
        if inner_text and _SEAL_LINE_RE.search(inner_text):
            return ""
        geom_tags = {"line", "oval", "arc", "polyline", "curve", "group", "wgp", "contentPart"}
        vector_tags = geom_tags | {"wsp", "rect", "shape"}
        sub_tags = {_local(sub) for sub in container.iter()}
        has_geom = bool(sub_tags & geom_tags)
        # Decorative badge textbox holding a question label (e.g. 例1 / 变式1-1) or section heading
        # is text chrome, not a geometry drawing that needs manual recropping.
        if txbx_nodes and inner_text and not has_geom:
            if (
                match_question_start(inner_text, allow_unnumbered=True) is not None
                or is_section_heading(inner_text)
                or printed_answers.is_answer_chapter_heading(inner_text)
            ):
                return f"{inner_text} "
        if sub_tags & vector_tags:
            state["has_vector"] = True
            if inner_text and len(inner_text) <= 24:
                return ""
        return inner_text

    def _read_run(self, r_el: Any, state: dict[str, Any]) -> tuple[str, str]:
        """Return (text, vert_align) where vert_align is '', 'superscript', or 'subscript'."""
        rpr = r_el.find(f"{{{WORD_NS}}}rPr")
        vert = ""
        has_underline = False
        if rpr is not None:
            va = rpr.find(f"{{{WORD_NS}}}vertAlign")
            if va is not None:
                vert = _w_attr(va, "val")
            u_el = rpr.find(f"{{{WORD_NS}}}u")
            if u_el is not None and _w_attr(u_el, "val", "single") not in {"none", "0", "false"}:
                has_underline = True

        chunks: list[str] = []
        for child in r_el:
            ctag = _local(child)
            if ctag == "t":
                raw = child.text or ""
                if has_underline and raw and not raw.strip() and len(raw) >= 2:
                    chunks.append("______")
                else:
                    chunks.append(raw)
            elif ctag == "tab":
                chunks.append("______" if has_underline else "\t")
            elif ctag in {"br", "cr"}:
                if _w_attr(child, "type") == "page":
                    state["page_break"] = True
                else:
                    chunks.append("\n")
                    state["line_idx"] = state.get("line_idx", 0) + 1
            elif ctag == "sym":
                code = _w_attr(child, "char")
                font = _w_attr(child, "font")
                chunks.append(_symbol_char(font, code, state["sym_warnings"]))
            elif ctag in {"drawing", "pict", "object", "AlternateContent", "contentPart"}:
                piece = self._inspect_visual_container(child, state)
                if piece:
                    chunks.append(piece)
        return "".join(chunks), vert

    def _walk_inline(self, parent: Any, out_tokens: list[tuple[str, str]], state: dict[str, Any]) -> None:
        for child in parent:
            tag = _local(child)
            if tag in {
                "pPr",
                "del",
                "commentRangeStart",
                "commentRangeEnd",
                "bookmarkStart",
                "bookmarkEnd",
                "proofErr",
            }:
                continue
            if tag == "r":
                txt, vert = self._read_run(child, state)
                if txt:
                    out_tokens.append((txt, vert))
            elif tag == "oMathPara":
                omaths = [sub for sub in child if _local(sub) == "oMath"] or [child]
                rendered = []
                for om in omaths:
                    tex, warns = omml_to_latex(om)
                    if tex:
                        rendered.append(tex)
                    if warns:
                        state["omml_warnings"].extend(warns)
                if rendered:
                    out_tokens.append((f"$${' '.join(rendered)}$$", "math"))
            elif tag == "oMath":
                tex, warns = omml_to_latex(child)
                if tex:
                    out_tokens.append((f"${tex}$", "math"))
                if warns:
                    state["omml_warnings"].extend(warns)
            elif tag in {"AlternateContent", "drawing", "pict", "object", "contentPart"}:
                piece = self._inspect_visual_container(child, state)
                if piece:
                    out_tokens.append((piece, ""))
            elif tag in {"hyperlink", "smartTag", "ins", "sdt", "sdtContent", "customXml", "fldSimple"}:
                self._walk_inline(child, out_tokens, state)

    def _annotate_paragraph_layout(self, p_el: Any, state: dict[str, Any]) -> None:
        """Carry the source paragraph's alignment, original width, and same-row
        grouping onto the paragraph's geometry figures. Formula fallbacks keep
        their inline treatment and are excluded from align/row-group/width hints."""
        align = _paragraph_align(p_el)

        def _is_formula(img: dict[str, Any]) -> bool:
            seq = img.get("formula_seq")
            return isinstance(seq, int) and not isinstance(seq, bool) and seq > 0

        geometry = [img for img in state["images"] if not _is_formula(img)]
        row_tag = ""
        if len(geometry) >= 2:
            self._para_group_seq += 1
            row_tag = f"g{self._para_group_seq}"

        for img in state["images"]:
            if _is_formula(img):
                continue
            if align:
                img["align"] = align
            w_mm = img.get("extent_w_mm")
            if not isinstance(w_mm, (int, float)) or isinstance(w_mm, bool) or w_mm <= 0:
                pt = img.get("display_w_pt")
                if isinstance(pt, (int, float)) and not isinstance(pt, bool) and pt > 0:
                    w_mm = pt * PT_TO_MM
            if isinstance(w_mm, (int, float)) and not isinstance(w_mm, bool) and w_mm > 0:
                img["width_mm"] = round(min(float(w_mm), 178.0), 1)
            if row_tag:
                img["row_group"] = row_tag
            wrap = img.get("source_wrap")
            if wrap in ("left", "right"):
                img["layout"] = wrap

    def read_paragraph(self, p_el: Any, *, allow_numbering: bool = True) -> dict[str, Any]:
        state: dict[str, Any] = {
            "images": [],
            "image_lines": [],
            "line_idx": 0,
            "has_vector": False,
            "ole_fallback": False,
            "unreadable_meta": False,
            "omml_warnings": [],
            "sym_warnings": [],
            "page_break": False,
        }
        prefix = self.num.prefix_for_paragraph(p_el) if allow_numbering else ""
        auto_number = bool(prefix)
        tokens: list[tuple[str, str]] = []
        self._walk_inline(p_el, tokens, state)
        self.sym_warnings.extend(state["sym_warnings"])
        self.omml_warnings.extend(state["omml_warnings"])
        self._annotate_paragraph_layout(p_el, state)

        # Merge adjacent superscript/subscript runs into clean LaTeX
        assembled: list[str] = []
        i = 0
        while i < len(tokens):
            txt, vert = tokens[i]
            if vert in {"superscript", "subscript"} and txt.strip():
                op = "^" if vert == "superscript" else "_"
                script_val = txt.strip()
                if assembled and assembled[-1] and not assembled[-1].endswith("$"):
                    prev = assembled[-1]
                    m_base = re.search(r"([A-Za-z0-9)\]}]+)$", prev)
                    if m_base:
                        base = m_base.group(1)
                        assembled[-1] = prev[: m_base.start()] + f"${base}{op}{{{script_val}}}$"
                        i += 1
                        continue
                assembled.append(f"${op}{{{script_val}}}$")
            else:
                assembled.append(txt)
            i += 1

        body_text = "".join(assembled)
        # Collapse inline $$...$$ into $...$ if surrounded by text on the same paragraph
        if "$$" in body_text and body_text.strip() != body_text[body_text.find("$$") : body_text.rfind("$$") + 2]:
            body_text = re.sub(r"\$\$(.+?)\$\$", r"$\1$", body_text)

        full_text = f"{prefix}{body_text}" if (prefix and (body_text.strip() or state["images"])) else body_text
        full_text = re.sub(r"_{6,}", "______", full_text)
        block: dict[str, Any] = {
            "kind": "paragraph",
            "text": full_text.strip("\r"),
            "images": state["images"],
            "has_vector": state["has_vector"],
            "ole_fallback": state["ole_fallback"],
            "unreadable_meta": state["unreadable_meta"],
            "is_table": False,
            "auto_number": auto_number,
        }
        if state["images"] and "\n" in block["text"]:
            block["_image_lines"] = list(state["image_lines"])
        return block

    def read_table(self, tbl_el: Any) -> dict[str, Any]:
        raw_grid: list[list[dict[str, Any]]] = []
        all_images: list[dict[str, Any]] = []
        has_vector = False
        ole_fallback = False
        unreadable_meta = False

        trs = [c for c in tbl_el if _local(c) == "tr"]
        is_single_col_tbl = bool(trs) and all(len([c for c in tr if _local(c) == "tc"]) == 1 for tr in trs)

        for tr in trs:
            row_cells: list[dict[str, Any]] = []
            for tc in [c for c in tr if _local(c) == "tc"]:
                tc_pr = tc.find(f"{{{WORD_NS}}}tcPr")
                colspan = 1
                vmerge: str | None = None
                if tc_pr is not None:
                    gs = tc_pr.find(f"{{{WORD_NS}}}gridSpan")
                    if gs is not None:
                        colspan = max(1, int(_w_attr(gs, "val", "1") or "1"))
                    vm = tc_pr.find(f"{{{WORD_NS}}}vMerge")
                    if vm is not None:
                        vmerge = _w_attr(vm, "val", "continue") or "continue"

                p_texts: list[str] = []
                cell_imgs: list[dict[str, Any]] = []
                cell_paras: list[dict[str, Any]] = []
                for p in [c for c in tc if _local(c) == "p"]:
                    p_info = self.read_paragraph(p, allow_numbering=is_single_col_tbl)
                    cell_paras.append(p_info)
                    if p_info["text"].strip():
                        p_texts.append(p_info["text"].strip())
                    cell_imgs.extend(p_info["images"])
                    has_vector = has_vector or p_info["has_vector"]
                    ole_fallback = ole_fallback or p_info["ole_fallback"]
                    unreadable_meta = unreadable_meta or p_info["unreadable_meta"]
                all_images.extend(cell_imgs)
                row_cells.append(
                    {
                        "text": " ".join(p_texts).strip(),
                        "images": cell_imgs,
                        "paragraphs": cell_paras,
                        "colspan": colspan,
                        "vmerge": vmerge,
                        "rowspan": 1,
                    }
                )
            if row_cells:
                raw_grid.append(row_cells)

        # Unwrap 1-column decorative border boxes or 2-column (label | question body) handout tables.
        unwrap_blocks: list[dict[str, Any]] | None = None
        if raw_grid and all(len(row) == 1 for row in raw_grid):
            inner_paras = [p for row in raw_grid for p in row[0]["paragraphs"]]
            if any(
                match_question_start(p.get("text", ""), allow_unnumbered=True) is not None
                or is_section_heading(p.get("text", ""))
                or printed_answers.is_answer_chapter_heading(p.get("text", ""))
                for p in inner_paras
            ):
                unwrap_blocks = inner_paras
        elif raw_grid and all(len(row) == 2 for row in raw_grid):
            non_empty_rows = [row for row in raw_grid if row[0]["text"] or row[1]["text"] or row[1]["images"]]
            if non_empty_rows:
                all_label_rows = True
                candidate_blocks: list[dict[str, Any]] = []
                for row in non_empty_rows:
                    c0_text = row[0]["text"].strip()
                    m_lbl = match_question_start(c0_text, allow_unnumbered=True)
                    if (
                        m_lbl is None
                        or m_lbl["is_plain_numeric"]
                        or m_lbl["rest"].strip()
                        or (not row[1]["text"] and not row[1]["images"])
                    ):
                        all_label_rows = False
                        break
                    c1_paras = [
                        p
                        for p in row[1]["paragraphs"]
                        if p["text"].strip() or p["images"] or p["has_vector"] or p["ole_fallback"]
                    ]
                    if c1_paras:
                        first_p = {**c1_paras[0], "text": f"{c0_text} {c1_paras[0]['text']}".strip()}
                        candidate_blocks.append(first_p)
                        candidate_blocks.extend(c1_paras[1:])
                if all_label_rows and candidate_blocks:
                    unwrap_blocks = candidate_blocks

        # Resolve vertical merges (vMerge='restart' followed by 'continue')
        has_merge = False
        for r_idx, row in enumerate(raw_grid):
            col_cursor = 0
            for cell in row:
                cell["_col"] = col_cursor
                if cell["colspan"] > 1:
                    has_merge = True
                if cell["vmerge"] == "continue":
                    has_merge = True
                    for prev_r in range(r_idx - 1, -1, -1):
                        anchor = next(
                            (c for c in raw_grid[prev_r] if c.get("_col") == col_cursor and c["vmerge"] != "continue"),
                            None,
                        )
                        if anchor is not None:
                            anchor["rowspan"] += 1
                            if cell["text"]:
                                anchor["text"] = f"{anchor['text']} {cell['text']}".strip()
                            anchor["images"].extend(cell["images"])
                            break
                col_cursor += cell["colspan"]

        # Check if this table is an option-layout table (A., B., C., D. ...)
        flat_cells = [c for row in raw_grid for c in row if c["vmerge"] != "continue" and (c["text"] or c["images"])]
        option_cells: dict[str, dict[str, Any]] = {}
        if 2 <= len(flat_cells) <= 8:
            valid_opt_table = True
            for cell in flat_cells:
                # A single cell might even hold "A. xxx   B. yyy" or just "A. xxx"
                m = _SINGLE_CELL_OPT_RE.match(cell["text"])
                if not m:
                    valid_opt_table = False
                    break
                key = (
                    chr(ord(m.group(1).upper()) - 0xFEE0) if "Ａ" <= m.group(1).upper() <= "Ｈ" else m.group(1).upper()
                )
                if key in option_cells:
                    valid_opt_table = False
                    break
                option_cells[key] = {"text": m.group(2).strip(), "images": list(cell["images"])}
            if not valid_opt_table or "A" not in option_cells or "B" not in option_cells:
                option_cells = {}

        plain_rows = [[c["text"] for c in row if c["vmerge"] != "continue"] for row in raw_grid]
        if option_cells:
            rendered = "\n".join(f"{k}. {v['text']}".rstrip() for k, v in option_cells.items())
        elif has_merge:
            tr_html: list[str] = []
            for row in raw_grid:
                tds: list[str] = []
                for c in row:
                    if c["vmerge"] == "continue":
                        continue
                    attrs = ""
                    if c["rowspan"] > 1:
                        attrs += f' rowspan="{c["rowspan"]}"'
                    if c["colspan"] > 1:
                        attrs += f' colspan="{c["colspan"]}"'
                    tds.append(f"<td{attrs}>{html_lib.escape(c['text'], quote=False)}</td>")
                if tds:
                    tr_html.append(f"<tr>{''.join(tds)}</tr>")
            rendered = f"<table>{''.join(tr_html)}</table>" if tr_html else ""
        else:
            width = max((len(r) for r in plain_rows), default=0)
            pipe_lines: list[str] = []
            for r_idx, r in enumerate(plain_rows):
                padded = [self._escape_pipe(cell) for cell in r] + [""] * (width - len(r))
                pipe_lines.append("| " + " | ".join(padded) + " |")
                if r_idx == 0 and len(plain_rows) >= 2:
                    pipe_lines.append("|" + "|".join(["---"] * width) + "|")
            rendered = "\n".join(pipe_lines) if width > 0 else ""

        return {
            "kind": "table",
            "text": rendered,
            "images": all_images,
            "has_vector": has_vector,
            "ole_fallback": ole_fallback,
            "unreadable_meta": unreadable_meta,
            "is_table": True,
            "table_rows": plain_rows,
            "option_cells": option_cells or None,
            "unwrap_blocks": unwrap_blocks,
        }

    @staticmethod
    def _escape_pipe(text: str) -> str:
        parts = re.split(r"(\$[^$]*\$)", text)
        return "".join(p if p.startswith("$") else p.replace("|", r"\|") for p in parts)


def _norm_letter(raw: str) -> str:
    ch = raw.strip().upper()
    if "Ａ" <= ch <= "Ｈ":
        return chr(ord(ch) - 0xFEE0)
    return ch


def _option_token_hits(text: str) -> list[tuple[int, int, str]]:
    """Option-like tokens outside $...$ math spans: ``A.``, ``B、``, ``(C)`` etc."""
    hits: list[tuple[int, int, str]] = []
    for m in _OPTION_TOKEN_RE.finditer(text):
        prefix_dollars = len(re.findall(r"(?<!\\)\$", text[: m.start()]))
        if prefix_dollars % 2 == 1:
            continue
        hits.append((m.start(), m.end(), _norm_letter(m.group(1))))
    return hits


def _option_a_has_value(q_blocks: list[dict[str, Any]], first_tok: tuple, next_tok: tuple) -> bool:
    """Whether option A has real text/image content before option B starts.

    Rejects geometry prose such as ``点 A. B 两点`` where the ``A.`` and ``B``
    tokens sit back-to-back with nothing in between.
    """
    first_b_idx, _first_h_idx, _first_st, first_ed, _first_letter = first_tok
    next_b_idx, _next_h_idx, next_st, _next_ed, _next_letter = next_tok
    first_text = str(q_blocks[first_b_idx].get("text") or "")
    if first_b_idx == next_b_idx:
        return bool(first_text[first_ed:next_st].strip()) or bool(q_blocks[first_b_idx].get("images"))
    if first_text[first_ed:].strip() or q_blocks[first_b_idx].get("images"):
        return True
    for block in q_blocks[first_b_idx + 1 : next_b_idx]:
        if block.get("images") or block.get("is_table") or str(block.get("text") or "").strip():
            return True
    next_text = str(q_blocks[next_b_idx].get("text") or "")
    return bool(next_text[:next_st].strip())


def _find_text_option_start(
    q_blocks: list[dict[str, Any]], block_hits: list[list[tuple[int, int, str]] | None]
) -> tuple[int, int] | None:
    """Find the confirmed A marker that begins a real text option list.

    A single ``A.`` inside stem prose (``点 A.`` / ``点 A. B 两点``) must not
    start option A.  Prefer the latest A that is followed by a consecutive
    A→B→… chain with real A content; earlier A tokens stay in the stem.
    """
    tokens: list[tuple[int, int, int, int, str]] = []
    for b_idx, hits in enumerate(block_hits):
        if not hits:
            continue
        for h_idx, (st, ed, letter) in enumerate(hits):
            tokens.append((b_idx, h_idx, st, ed, letter))
    if len(tokens) < 2:
        return None

    best: tuple[int, int] | None = None
    for idx, tok in enumerate(tokens):
        if tok[4] != "A":
            continue
        expected = ord("B")
        confirmed_b = False
        for other in tokens[idx + 1 :]:
            letter = other[4]
            if letter == "A":
                if not _option_a_has_value(q_blocks, tok, other):
                    break
                # An A. inside option A's own text (e.g. "点 A. 在…") is content, not a new option label.
                continue
            if ord(letter) != expected:
                if letter in "ABCDEFGH":
                    break
                continue
            if not confirmed_b:
                if not _option_a_has_value(q_blocks, tok, other):
                    break
                confirmed_b = True
                expected += 1
            else:
                expected += 1
            if expected > ord("H"):
                break
        if confirmed_b:
            best = (tok[0], tok[1])
    return best


def _extract_stem_and_options(q_blocks: list[dict[str, Any]]) -> tuple[str, dict[str, str], list[dict[str, Any]]]:
    """Split question blocks into (stem, options_dict, bound_figures_with_slot)."""
    stem_lines: list[str] = []
    options: dict[str, str] = {}
    figures: list[dict[str, Any]] = []
    current_opt: str | None = None

    option_table_idx = next(
        (
            idx
            for idx, block in enumerate(q_blocks)
            if isinstance(block.get("option_cells"), dict) and block.get("option_cells")
        ),
        None,
    )
    block_hits: list[list[tuple[int, int, str]] | None] = [
        None
        if block.get("is_table") or (isinstance(block.get("option_cells"), dict) and block.get("option_cells"))
        else _option_token_hits(str(block.get("text") or ""))
        for block in q_blocks
    ]
    text_option_start = None if option_table_idx is not None else _find_text_option_start(q_blocks, block_hits)

    for b_idx, block in enumerate(q_blocks):
        opt_cells = block.get("option_cells")
        if isinstance(opt_cells, dict) and opt_cells:
            for letter, spec in opt_cells.items():
                options[letter] = spec["text"]
                for img in spec["images"]:
                    figures.append({"slot": letter, **img})
                current_opt = letter
            continue

        text = str(block.get("text") or "")
        imgs = list(block.get("images") or [])
        if block.get("is_table"):
            if current_opt and current_opt in options:
                options[current_opt] = f"{options[current_opt]}\n{text}".strip()
                for img in imgs:
                    figures.append({"slot": current_opt, **img})
            else:
                if text.strip():
                    stem_lines.append(text.strip())
                for img in imgs:
                    figures.append({"slot": "stem", **img})
            continue

        # Only use option markers from the confirmed option start onward.
        # A stray ``A.`` in stem prose (e.g. ``点 A. B 两点``) stays in the stem.
        if option_table_idx is not None:
            hits = list(block_hits[b_idx] or []) if b_idx > option_table_idx else []
        elif text_option_start is None:
            hits = []
        else:
            start_b, start_h = text_option_start
            if b_idx < start_b:
                hits = []
            elif b_idx == start_b:
                hits = list((block_hits[b_idx] or [])[start_h:])
            else:
                hits = list(block_hits[b_idx] or [])

        # Validate monotonic option progression (e.g. starts at A if no options yet, or continues next letter)
        valid_hits: list[tuple[int, int, str]] = []
        expected_ord = ord(current_opt) + 1 if current_opt else ord("A")
        for st, ed, letter in hits:
            if ord(letter) == expected_ord or (not options and not valid_hits and letter == "A"):
                valid_hits.append((st, ed, letter))
                expected_ord = ord(letter) + 1

        if valid_hits:
            first_st = valid_hits[0][0]
            before_opts = text[:first_st].strip()
            if before_opts:
                if current_opt and current_opt in options:
                    options[current_opt] = f"{options[current_opt]}\n{before_opts}".strip()
                else:
                    stem_lines.append(before_opts)
            for idx, (_st, ed, letter) in enumerate(valid_hits):
                next_st = valid_hits[idx + 1][0] if idx + 1 < len(valid_hits) else len(text)
                val = text[ed:next_st].strip()
                options[letter] = val
                current_opt = letter
            if imgs:
                if len(valid_hits) > 1 and len(imgs) == len(valid_hits) and all(not options[h[2]] for h in valid_hits):
                    for (_st, _ed, letter), img in zip(valid_hits, imgs):
                        figures.append({"slot": letter, **img})
                else:
                    slot = current_opt if (len(valid_hits) == 1 and current_opt) else "stem"
                    for img in imgs:
                        figures.append({"slot": slot, **img})
        else:
            stripped = text.strip()
            if stripped:
                if current_opt and current_opt in options:
                    options[current_opt] = f"{options[current_opt]}\n{stripped}".strip()
                else:
                    stem_lines.append(stripped)
            for img in imgs:
                figures.append({"slot": current_opt or "stem", **img})

    if "A" not in options or "B" not in options:
        # A solitary "A." without "B." is not a multiple-choice option list
        if options:
            restored = [f"{k}. {v}".strip() for k, v in options.items()]
            stem_lines.extend(restored)
            options = {}
            for fig in figures:
                fig["slot"] = "stem"

    return "\n".join(stem_lines).strip(), options, figures


def _infer_word_question_type(
    section: str,
    labelled_type: str | None,
    stem: str,
    options: dict[str, str],
    figures: list[dict[str, Any]],
    answer: str,
) -> str:
    sec_choice = qtypes.section_kind(section)
    sec_word = qtypes.from_words(section)
    has_opts = bool(options) or any(f.get("slot") in set("ABCDEFGH") for f in figures)
    clean_ans = answer.strip().upper()

    if labelled_type and qtypes.decided(labelled_type):
        return labelled_type
    if has_opts:
        if sec_choice in qtypes.CHOICE_TYPES:
            return sec_choice
        if re.fullmatch(r"[A-H]{2,8}", clean_ans):
            return "multiple_choice"
        # 选项可能是纯图片（A–D 槽位各挂一张图，选项文本为空）：只要有选项槽位
        # 就是选择题；题干没有多选线索时按单选处理，避免整道图象题落到 unknown。
        if qtypes.infer("unknown", stem, options) != "unknown":
            return qtypes.infer("unknown", stem, options)
        return "multiple_choice" if qtypes.has_multiple_cue(stem) else "single_choice"
    if sec_word in {"fill_blank", "true_false", "free_response"}:
        return sec_word
    if clean_ans in {"√", "×", "✓", "✗", "对", "错"}:
        return "true_false"
    inferred = qtypes.infer("unknown", stem, {})
    if qtypes.decided(inferred):
        return inferred
    if re.search(r"_{3,}|\\underline|（\s*）|\(\s*\)", stem) and not qtypes.subquestion_count(stem):
        return "fill_blank"
    return "unknown"


def _iter_body_blocks(body: Any, reader: _DocxContentReader) -> list[dict[str, Any]]:
    blocks: list[dict[str, Any]] = []

    def visit(container: Any) -> None:
        for child in container:
            tag = _local(child)
            if tag == "p":
                blocks.append(reader.read_paragraph(child))
            elif tag == "tbl":
                tbl_block = reader.read_table(child)
                unwrapped = tbl_block.get("unwrap_blocks")
                if unwrapped:
                    blocks.extend(unwrapped)
                else:
                    blocks.append(tbl_block)
            elif tag in {"sdt", "sdtContent", "customXml"}:
                visit(child)

    visit(body)
    return blocks


def _expand_multiline_blocks(blocks: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Split <w:br/>-joined paragraph blocks when a later line starts a heading, notice, or new question."""
    expanded: list[dict[str, Any]] = []
    for block in blocks:
        if block.get("is_table"):
            expanded.append(block)
            continue
        text = str(block.get("text") or "")
        if "\n" not in text:
            expanded.append(block)
            continue
        lines = text.split("\n")
        has_boundary = any(
            printed_answers.is_answer_chapter_heading(line)
            or _NOTICE_HEADER_RE.match(line)
            or is_section_heading(line)
            or match_question_start(line, allow_unnumbered=True) is not None
            for line in lines[1:]
        )
        if not has_boundary:
            expanded.append(block)
            continue
        imgs = list(block.get("images") or [])
        img_lines = list(block.get("_image_lines") or [])
        by_line: dict[int, list[dict[str, Any]]] = {}
        for idx_i, img in enumerate(imgs):
            li = img_lines[idx_i] if idx_i < len(img_lines) else len(lines) - 1
            li = max(0, min(len(lines) - 1, int(li)))
            by_line.setdefault(li, []).append(img)
        for li, line in enumerate(lines):
            sub_imgs = by_line.get(li, [])
            if not line.strip() and not sub_imgs:
                continue
            expanded.append(
                {
                    "kind": "paragraph",
                    "text": line,
                    "images": sub_imgs,
                    "has_vector": bool(block.get("has_vector")) if li == 0 else False,
                    "ole_fallback": bool(block.get("ole_fallback")) if li == 0 else False,
                    "unreadable_meta": bool(block.get("unreadable_meta")) if li == 0 else False,
                    "is_table": False,
                }
            )
    return expanded


def _block_has_option_pair(block: dict[str, Any]) -> bool:
    if block.get("option_cells"):
        return True
    text = str(block.get("text") or "")
    letters = {_norm_letter(m.group(1)) for m in _OPTION_TOKEN_RE.finditer(text)}
    return "A" in letters and "B" in letters


def find_answer_chapter_split(blocks: list[dict[str, Any]]) -> int | None:
    """Locate a genuine end-of-document answer chapter heading without mistaking per-question inline tags."""
    candidates: list[tuple[int, str]] = []
    counts: dict[str, int] = {}
    for idx, block in enumerate(blocks):
        if block.get("is_table"):
            continue
        raw = str(block.get("text") or "").strip()
        if printed_answers.is_answer_chapter_heading(raw):
            norm_key = re.sub(r"\s+", "", raw)
            candidates.append((idx, norm_key))
            counts[norm_key] = counts.get(norm_key, 0) + 1

    if not candidates:
        return _find_numbered_tag_answer_split(blocks)

    for idx, norm_key in candidates:
        # A heading text repeated multiple times (e.g. 【参考答案】 under every question) is inline, not a chapter.
        if counts.get(norm_key, 0) >= 2:
            continue
        tail = blocks[idx + 1 :]
        # Real answer chapters do not contain student multiple-choice option lists (A. ... B. ...).
        if any(_block_has_option_pair(b) for b in tail):
            continue
        # If bracketed like 【参考答案】 right after the first question and followed immediately by an
        # unnumbered answer before later questions, treat it as an inline tag.
        raw_heading = str(blocks[idx].get("text") or "").strip()
        if raw_heading.startswith(("【", "[")):
            next_non_empty = next(
                (b for b in tail if str(b.get("text") or "").strip() or b.get("images") or b.get("table_rows")), None
            )
            if next_non_empty is not None and not next_non_empty.get("table_rows"):
                nxt_txt = str(next_non_empty.get("text") or "").strip()
                starts_entry = bool(
                    match_question_start(nxt_txt) is not None
                    or is_section_heading(nxt_txt)
                    or printed_answers.COMPACT_RANGE_RE.search(nxt_txt)
                    or len(list(printed_answers.COMPACT_PAIR_RE.finditer(nxt_txt))) >= 2
                )
                if not starts_entry:
                    later_questions = sum(
                        1
                        for b in tail[1:]
                        if not b.get("is_table") and match_question_start(str(b.get("text") or "")) is not None
                    )
                    if later_questions >= 1:
                        continue
        return idx

    return _find_numbered_tag_answer_split(blocks)


def _find_numbered_tag_answer_split(blocks: list[dict[str, Any]]) -> int | None:
    """Fallback for question-bank exports whose answer chapter uses【N题答案】tags."""
    # Fallback: question-bank export answer chapters delimited by【N题答案】tags
    # instead of a "参考答案" chapter heading (e.g. 03青州卷).
    tag_seq_re = re.compile(r"^\s*[【\[（(]\s*(\d{1,3})\s*题答案\s*[】\]）)]\s*$")
    tag_indices: dict[int, int] = {}
    for i, b in enumerate(blocks):
        if b.get("is_table"):
            continue
        m = tag_seq_re.match(str(b.get("text") or ""))
        if m:
            num = int(m.group(1))
            tag_indices.setdefault(num, i)

    if 1 in tag_indices:
        first_idx = tag_indices[1]
        consecutive = 0
        expected = 1
        for n in sorted({k for k in tag_indices if tag_indices[k] >= first_idx}, key=lambda x: tag_indices[x]):
            if n == expected:
                consecutive += 1
                expected += 1
            else:
                break
        tail = blocks[first_idx:]
        if (
            consecutive >= 5
            and not any(_block_has_option_pair(b) for b in tail)
            and first_idx >= 1
            and not match_question_start(str(blocks[first_idx - 1].get("text") or ""))
        ):
            # Return index of the block immediately before【1题答案】so slicing
            # [split_idx + 1:] starts right at【1题答案】and excludes the repeated header.
            return first_idx - 1
    return None


def _next_non_empty_block(blocks: list[dict[str, Any]], start_idx: int) -> dict[str, Any] | None:
    for j in range(start_idx, len(blocks)):
        b = blocks[j]
        if (
            str(b.get("text") or "").strip()
            or b.get("images")
            or b.get("has_vector")
            or b.get("ole_fallback")
            or b.get("is_table")
        ):
            return b
    return None


def _block_is_empty(block: dict[str, Any]) -> bool:
    return not (
        str(block.get("text") or "").strip()
        or block.get("images")
        or block.get("has_vector")
        or block.get("ole_fallback")
    )


def extract_docx(source: Path) -> dict[str, Any]:
    """Extract structured questions, answers, analyses, images, and warnings from a .docx file."""
    from lxml import etree

    if not zipfile.is_zipfile(source):
        raise ValueError("不是有效的 DOCX 压缩文档")

    parser = etree.XMLParser(resolve_entities=False, load_dtd=False, no_network=True, huge_tree=False)
    with zipfile.ZipFile(source, "r") as archive:
        if "word/document.xml" not in archive.namelist():
            raise ValueError("DOCX 中缺少 word/document.xml 正文")

        rels: dict[str, str] = {}
        if "word/_rels/document.xml.rels" in archive.namelist():
            rels_root = etree.fromstring(archive.read("word/_rels/document.xml.rels"), parser)
            for rel in rels_root.findall(f"{{{PKG_REL_NS}}}Relationship"):
                rid = rel.get("Id")
                target = rel.get("Target")
                if rid and target and rel.get("TargetMode") != "External":
                    rels[rid] = target

        num_root = (
            etree.fromstring(archive.read("word/numbering.xml"), parser)
            if "word/numbering.xml" in archive.namelist()
            else None
        )
        styles_root = (
            etree.fromstring(archive.read("word/styles.xml"), parser)
            if "word/styles.xml" in archive.namelist()
            else None
        )
        doc_root = etree.fromstring(archive.read("word/document.xml"), parser)
        body = doc_root.find(f"{{{WORD_NS}}}body")
        if body is None:
            raise ValueError("DOCX 正文为空")

        reader = _DocxContentReader(archive, rels, _NumberingResolver(num_root, styles_root))
        reader.scan_object_sizes(body)
        raw_body_blocks = _iter_body_blocks(body, reader)
        all_blocks = _expand_multiline_blocks(raw_body_blocks)

    # 1. Split document body into exam blocks and optional end-of-document answer chapter
    answer_split_idx = find_answer_chapter_split(all_blocks)
    exam_blocks = all_blocks[:answer_split_idx] if answer_split_idx is not None else all_blocks
    answer_chapter_blocks = all_blocks[answer_split_idx + 1 :] if answer_split_idx is not None else []

    # 2. Segment exam_blocks into sections & numbered/handout questions (skipping front-matter instructions)
    raw_questions: list[dict[str, Any]] = []
    current_section = ""
    group_idx = 0
    last_plain_num_in_group: int | None = None
    section_fresh = False
    in_notice = False
    current_q: dict[str, Any] | None = None

    def flush_q() -> None:
        nonlocal current_q
        if current_q is not None:
            if any(not _block_is_empty(b) for b in current_q["blocks"]):
                raw_questions.append(current_q)
            current_q = None

    for b_idx, block in enumerate(exam_blocks):
        text = str(block.get("text") or "").strip()
        has_imgs = bool(block.get("images"))
        if not text and not has_imgs and not block.get("has_vector") and not block.get("ole_fallback"):
            continue

        if not block.get("is_table") and _NOTICE_HEADER_RE.match(text):
            in_notice = True
            continue

        # Check explicit section headings (一、选择题 / 题型一 / 考点二 / 课后巩固练习 ...)
        if not block.get("is_table") and is_section_heading(text):
            in_notice = False
            flush_q()
            current_section = text[:120]
            last_plain_num_in_group = None
            section_fresh = True
            continue

        allow_rp = current_q is None or current_q.get("style") == "right_paren"
        allow_pn = current_q is None or current_q.get("style") == "paren_num"
        q_match = (
            None
            if block.get("is_table")
            else match_question_start(text, allow_right_paren=allow_rp, allow_paren_num=allow_pn, allow_unnumbered=True)
        )
        # “注意事项/考生须知”标题之下的编号条目（1．… 2．…）是须知正文，不是题目，
        # 在进入首个章节标题前一律不计为题卡。
        if in_notice and q_match is not None:
            continue
        # 题干内的枚举说明（如 "1．本次满分…；2．得分情况…"）被当成新题号时，
        # 题号在同一大题内倒退（≤上一题号）且不在章节标题后，应并入当前题，不另切卡。
        if (
            q_match is not None
            and q_match["is_plain_numeric"]
            and current_q is not None
            and last_plain_num_in_group is not None
            and int(q_match["number"]) <= last_plain_num_in_group
            and not section_fresh
            and not block.get("auto_number")
        ):
            q_match = None
        if q_match is not None and q_match["is_unnumbered"]:
            # Distinguish unnumbered section banner (e.g. 【变式训练】 followed by 1. / 变式1-1)
            # from an unnumbered single question (e.g. 【变式】已知... or 【变式】\n已知...).
            rest = q_match["rest"].strip()
            nxt = _next_non_empty_block(exam_blocks, b_idx + 1)
            nxt_txt = str(nxt.get("text") or "").strip() if nxt is not None else ""
            nxt_is_q = bool(
                nxt is not None
                and not nxt.get("is_table")
                and match_question_start(nxt_txt, allow_right_paren=True, allow_unnumbered=False) is not None
            )
            nxt_is_sec = bool(nxt is not None and not nxt.get("is_table") and is_section_heading(nxt_txt))
            nxt_is_sol = bool(nxt is not None and printed_answers.INLINE_TAG_RE.match(nxt_txt))
            if not rest:
                if nxt is None or nxt_is_q or nxt_is_sec or nxt_is_sol:
                    in_notice = False
                    flush_q()
                    current_section = text[:120]
                    continue
            elif _looks_like_short_subtitle(rest) and (nxt_is_q or nxt_is_sec):
                in_notice = False
                flush_q()
                current_section = text[:120]
                continue

        if q_match is not None:
            num = int(q_match["number"])
            rest = q_match["rest"].strip()
            if in_notice and not raw_questions and not current_section and _INSTRUCTION_RE.search(rest):
                continue
            in_notice = False
            # 手写题号与 Word 自动编号混用的卷里，自动编号计数可能与手写题号错位；
            # 自动编号段若编号不大于上一真题，按上一真题 +1 校正，避免并入上一题或重号。
            if (
                q_match["is_plain_numeric"]
                and block.get("auto_number")
                and last_plain_num_in_group is not None
                and num <= last_plain_num_in_group
            ):
                num = last_plain_num_in_group + 1
            if (
                q_match["is_plain_numeric"]
                and num == 1
                and (
                    (last_plain_num_in_group is not None and last_plain_num_in_group >= 1)
                    or (section_fresh and raw_questions)
                )
            ):
                # Per-section restarted numbering (e.g., 二、填空题 starts from 1 again)
                flush_q()
                group_idx += 1
                last_plain_num_in_group = None
            else:
                flush_q()
            if q_match["is_plain_numeric"]:
                last_plain_num_in_group = num
            section_fresh = False
            first_block = {**block, "text": rest}
            current_q = {
                "group_idx": group_idx,
                "section": current_section,
                "number": num,
                "raw_number": num,
                "label": q_match["label"],
                "label_key": q_match["label_key"],
                "alias_key": q_match["alias_key"],
                "is_plain_numeric": q_match["is_plain_numeric"],
                "is_example": q_match["is_example"],
                "is_compound": q_match["is_compound"],
                "is_unnumbered": q_match["is_unnumbered"],
                "style": q_match["style"],
                "blocks": [first_block],
            }
            continue

        if current_q is not None:
            current_q["blocks"].append(block)

    flush_q()

    # 2b. Normalize card numbers & groups so handout docs (例1 / 变式1-1 / 1-1) stay in exact reading order
    # without fragmented groups, while plain numeric exams and pure monotonic example sheets preserve printed numbers.
    has_non_plain = any(not item["is_plain_numeric"] for item in raw_questions)
    pure_monotonic_examples = (
        bool(raw_questions)
        and all(item["is_example"] and not item["is_compound"] and not item["is_unnumbered"] for item in raw_questions)
        and all(
            raw_questions[i]["raw_number"] > raw_questions[i - 1]["raw_number"] for i in range(1, len(raw_questions))
        )
    )
    if has_non_plain and not pure_monotonic_examples:
        for seq_idx, item in enumerate(raw_questions, start=1):
            item["group_idx"] = 0
            item["number"] = seq_idx
            item["source_kind"] = "unknown"
    elif pure_monotonic_examples:
        for item in raw_questions:
            item["group_idx"] = 0
            item["number"] = item["raw_number"]
            item["source_kind"] = "example"
    else:
        for item in raw_questions:
            item["source_kind"] = "unknown"

    # 3. Parse each question: strip inline answers/analyses, parse options, normalize prose/math
    parsed_questions: list[dict[str, Any]] = []
    for item in raw_questions:
        sec_word = qtypes.from_words(item["section"])
        split = printed_answers.split_question_blocks(
            item["blocks"], allow_worked_start=(sec_word not in qtypes.CHOICE_TYPES)
        )
        q_blocks = split["question_blocks"]
        raw_stem, raw_opts, bound_figs = _extract_stem_and_options(q_blocks)
        fixed_stem = textnorm.fix_symbols(raw_stem)
        fixed_stem, leading_type = textnorm.strip_type_label(fixed_stem)
        fixed_opts = {k: textnorm.fix_symbols(v) for k, v in raw_opts.items()}
        fixed_ans = textnorm.fix_symbols(split["answer"])
        fixed_ana = textnorm.fix_symbols(split["analysis"])

        tidied = prose.tidy_fields(
            {
                "stem": fixed_stem,
                "options": fixed_opts,
                "answer": fixed_ans,
                "analysis": fixed_ana,
                "question_type": leading_type or "unknown",
            }
        )
        qtype = _infer_word_question_type(
            item["section"],
            tidied.get("question_type") or leading_type,
            tidied["stem"],
            tidied.get("options") or {},
            bound_figs,
            tidied.get("answer") or "",
        )
        flags: list[str] = []
        if any(b.get("ole_fallback") for b in item["blocks"]):
            flags.append(FLAG_OLE_EQUATION_FALLBACK)
        if any(b.get("has_vector") for b in q_blocks):
            flags.append(FLAG_VECTOR_DRAWING)
        if any(b.get("unreadable_meta") for b in item["blocks"]):
            flags.append(FLAG_VECTOR_IMAGE_UNREADABLE)

        parsed_questions.append(
            {
                "group_idx": item["group_idx"],
                "section": item["section"],
                "number": item["number"],
                "raw_number": item["raw_number"],
                "label": item["label"],
                "label_key": item["label_key"],
                "alias_key": item["alias_key"],
                "is_plain_numeric": item["is_plain_numeric"],
                "source_kind": item["source_kind"],
                "question_type": qtype,
                "stem": tidied["stem"].strip(),
                "options": tidied.get("options") or {},
                "origin": tidied.get("origin") or "",
                "answer": (tidied.get("answer") or "").strip(),
                "analysis": (tidied.get("analysis") or "").strip(),
                "figures": bound_figs,
                "solution_images": list(split["solution_images"]),
                "flags": flags,
            }
        )

    # 4. Align end-of-document answer chapter entries onto parsed_questions
    warnings: list[str] = []
    if answer_chapter_blocks:
        chapter_entries = printed_answers.parse_answer_chapter(answer_chapter_blocks)
        _align_chapter_answers(parsed_questions, chapter_entries, warnings)
    if reader.sym_warnings:
        unique = sorted(set(reader.sym_warnings))
        warnings.append(
            f"Word 中有 {len(unique)} 种符号未能识别（{'、'.join(unique[:8])}），请对照原卷核对；"
            "如为数学符号，请手动补全。"
        )
    if reader.omml_warnings:
        unique = sorted(set(reader.omml_warnings))
        warnings.append(f"Word 公式中有 {len(unique)} 处结构未能完全转换（{'、'.join(unique[:6])}），请对照原卷核对。")

    return {
        "questions": parsed_questions,
        "all_blocks": all_blocks,
        "exam_blocks": exam_blocks,
        "has_answer_chapter": bool(answer_chapter_blocks),
        "warnings": warnings,
    }


def _align_chapter_answers(questions: list[dict[str, Any]], entries: list[dict[str, Any]], warnings: list[str]) -> None:
    if not entries:
        warnings.append("检测到卷末参考答案标题，但未解析出按题号排列的答案条目，请人工核对。")
        for q in questions:
            if not q["answer"] and not q["analysis"]:
                q["flags"].append(f"{FLAG_ANSWER_MISMATCH_PREFIX}未自动匹配到本题答案，请对照原卷核对")
        return

    by_group_label: dict[tuple[int, str], list[dict[str, Any]]] = {}
    by_label: dict[str, list[dict[str, Any]]] = {}
    by_alias: dict[str, list[dict[str, Any]]] = {}
    by_group_num: dict[tuple[int, int], list[dict[str, Any]]] = {}
    by_num: dict[int, list[dict[str, Any]]] = {}
    for q in questions:
        lkey = str(q.get("label_key") or f"num:{q['number']}")
        akey = str(q.get("alias_key") or lkey)
        by_group_label.setdefault((q["group_idx"], lkey), []).append(q)
        by_label.setdefault(lkey, []).append(q)
        by_alias.setdefault(akey, []).append(q)
        by_group_num.setdefault((q["group_idx"], q["number"]), []).append(q)
        by_num.setdefault(q["number"], []).append(q)

    # Count how many entries share each label_key so repeated handout exercises (e.g. two 变式训练 1., 2.)
    # align sequentially in order when counts match, while genuine ambiguity in an exam is still flagged.
    entry_label_counts: dict[str, int] = {}
    for entry in entries:
        e_lkey = str(entry.get("label_key") or f"num:{entry['number']}")
        entry_label_counts[e_lkey] = entry_label_counts.get(e_lkey, 0) + 1
    has_handout_labels = any(not q.get("is_plain_numeric", True) for q in questions)

    matched_q_ids: set[int] = set()
    unmatched_labels: list[str] = []

    for entry in entries:
        num = int(entry.get("number") or 0)
        sec_idx = int(entry.get("section_idx") or 0)
        e_lkey = str(entry.get("label_key") or f"num:{num}")
        e_akey = str(entry.get("alias_key") or e_lkey)
        e_disp = str(entry.get("label") or num)
        is_named_entry = not e_lkey.startswith("num:") or "-" in e_lkey

        target: dict[str, Any] | None = None
        candidates_gl = by_group_label.get((sec_idx, e_lkey), [])
        candidates_l = by_label.get(e_lkey, [])
        candidates_a = by_alias.get(e_akey, [])
        candidates_gn = by_group_num.get((sec_idx, num), []) if num > 0 else []
        candidates_n = by_num.get(num, []) if num > 0 else []

        if len(candidates_gl) == 1:
            target = candidates_gl[0]
        elif len(candidates_l) == 1:
            target = candidates_l[0]
        elif len(candidates_a) == 1:
            target = candidates_a[0]
        elif has_handout_labels and len(candidates_l) > 1 and entry_label_counts.get(e_lkey, 0) == len(candidates_l):
            target = next((c for c in candidates_l if id(c) not in matched_q_ids), None)
        elif not is_named_entry and len(candidates_gn) == 1:
            target = candidates_gn[0]
        elif not is_named_entry and len(candidates_n) == 1:
            target = candidates_n[0]
        elif not is_named_entry and len(candidates_n) > 1:
            for cand in candidates_n:
                cand["flags"].append(
                    f"{FLAG_ANSWER_MISMATCH_PREFIX}题号 {num} 在卷中重复出现，答案未能唯一对应，请对照原卷核对"
                )
            unmatched_labels.append(e_disp)
            continue
        else:
            unmatched_labels.append(e_disp)
            continue

        if target is None:
            unmatched_labels.append(e_disp)
            continue

        matched_q_ids.add(id(target))
        ans = prose.tidy_value(textnorm.fix_symbols(entry["answer"])).strip()
        ana = prose.tidy_value(textnorm.fix_symbols(entry["analysis"])).strip()
        if target["answer"] and ans and target["answer"] != ans:
            target["flags"].append(
                f"{FLAG_ANSWER_MISMATCH_PREFIX}随题答案（{target['answer'][:24]}）与卷末答案（{ans[:24]}）不一致，请核对"
            )
        elif ans and not target["answer"]:
            target["answer"] = ans
            if target["question_type"] == "single_choice" and re.fullmatch(r"[A-H]{2,8}", ans.upper()):
                target["question_type"] = "multiple_choice"

        if ana:
            if target["analysis"] and ana not in target["analysis"]:
                target["analysis"] = f"{target['analysis']}\n{ana}".strip()
            elif not target["analysis"]:
                target["analysis"] = ana
        if entry["images"]:
            target["solution_images"].extend(entry["images"])

    if unmatched_labels:
        unique_unmatched = list(dict.fromkeys(unmatched_labels))
        if all(lbl.isdigit() for lbl in unique_unmatched):
            nums_str = "、".join(str(n) for n in sorted({int(x) for x in unique_unmatched})[:10])
            warnings.append(f"卷末参考答案中有题号（第 {nums_str} 题）未能对应到正文题目，请对照原卷核对。")
        else:
            lbls_str = "、".join(unique_unmatched[:10])
            warnings.append(f"卷末参考答案中有题号（{lbls_str}）未能对应到正文题目，请对照原卷核对。")

    for q in questions:
        if id(q) not in matched_q_ids and not q["answer"] and not q["analysis"]:
            if q.get("is_plain_numeric", True):
                q_desc = f"第 {q['number']} 题"
            else:
                q_desc = f"第 {q['number']} 题（{q.get('label') or q['number']}）"
            q["flags"].append(f"{FLAG_ANSWER_MISMATCH_PREFIX}本卷附有参考答案章节，但未匹配到{q_desc}答案，请核对")
