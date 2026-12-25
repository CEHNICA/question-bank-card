"""Zero-latency figure safeguards built from data the pipeline already has.

This module must stay local and deterministic: it never renders pages and never
calls MinerU or a vision model.  It combines the recognised question text with
the candidate assignments returned by the existing first reader.
"""

from __future__ import annotations

import contextlib
import contextvars
import hashlib
import json
import math
import re
import unicodedata
from copy import deepcopy
from decimal import ROUND_HALF_UP, Decimal

from . import figure_ink

BLOCKED_MISSING = "blocked_missing"
AUTO_EXCLUDED = "auto_excluded"
CONFLICT = "conflict"
CONFIRMED_NO_FIGURE = "confirmed_no_figure"
OK = "ok"
VALID_STATUSES = {BLOCKED_MISSING, AUTO_EXCLUDED, CONFLICT, CONFIRMED_NO_FIGURE, OK}
BLOCKING_STATUSES = {BLOCKED_MISSING, CONFLICT}

# Increment this whenever a deterministic cue or decision rule changes.  The
# value lives inside the JSON review so existing databases do not need a schema
# migration: old automatic decisions can be recognised and rebuilt from the
# question data already on disk.
FIGURE_REVIEW_POLICY_VERSION = 17

# 「这张候选图印在别题里」的角色写法。严格匹配 q 后跟若干数字，避免把
# q / qOtherQuestion / q1a 这种坏值也当合法 foreign。
FOREIGN_QUESTION_ROLE = re.compile(r"^q\d+$")

FLAG_NO_FIGURE = "题干说有图，但还没有配图，请点“配图”框出"
FLAG_UNFOUND_FIGURE = "原卷可能有图没有被找到，请点“配图”框出"
FLAG_UNCUED_FIGURE = "题目文字没有发现图像提示词，但识读判断有印刷配图，请确认配图或确认本题确实无图"
FLAG_FIGURE_OUTSIDE_RANGE = "这张配图落在本题范围外面，可能是范围没圈住它、也可能挂错了题；请对照原书确认范围和这张图"
FLAG_FIGURE_CUT_BY_RANGE = (
    "这道题的配图有一大半落在题目范围外面，成品卷上这张图会被切掉；请点“调整范围”把整张图框进来，或在“配图”里手动框出来"
)
LEGACY_FLAG_NO_FIGURE = "题干说“如图”，但还没有配图，请点“配图”框出"

# 教材在图的正下方另起一行印「图 4-1」这样的编号，题干照着这个编号指路。
# 识读给的图框只圈图形本身，编号是另一个文本块，就被切在框外了——印出来的卷子上
# 「确定图 4-1 中路灯灯泡所在的位置」下面是一张没有编号的照片。
# 用前缀而不是整句文案，跟 SUBITEM_GAP_PREFIX 一个道理：跑第二遍必须是 0。
FIGURE_CAPTION_PREFIX = "这张配图上没有印题干点名的编号"

# 判定「图落在自己范围外」时给浮点抖动留的余量（MinerU 的 bbox 是 0–1000 归一化）。
_RANGE_TOLERANCE = 1.0

# 一张候选图要有这么高比例落在题目范围内，才算「范围截图里已经完完整整有它」。
# 阈值不是拍的：全库落在范围外的候选图按占比排序，逐档裁图看过——82% 往上的全都
# 完整（多出来的是页边留白和学生写在旁边的字），79% 那张（九上 id=1398 两棵树的
# 影子）只少了地砖的一角边。这一档里只有两张能分辨：八下 id=999 占 80.2%，△ABC
# 的 B、C 两个顶点被切掉；初二 id=230 占 81.6%，池子和树完整。所以阈值取在两者
# 之间。宁可漏掉只切掉一小条边的，也不要拿一片虚报去教老师忽略提示。
_RANGE_COVERS_FIGURE = 0.81


def _box_inside_regions(regions: list[dict], page_idx: int, bbox) -> bool:
    try:
        cx = (float(bbox[0]) + float(bbox[2])) / 2
        cy = (float(bbox[1]) + float(bbox[3])) / 2
    except (TypeError, ValueError, IndexError):
        return True  # 形状不对就不当成越界，那属于另一条守卫的事
    for region in regions or []:
        if not isinstance(region, dict) or int(region.get("page_idx") or 0) != page_idx:
            continue
        try:
            lo, top, hi, bot = (float(value) for value in region["bbox"])
        except (KeyError, TypeError, ValueError):
            continue
        if (
            lo - _RANGE_TOLERANCE <= cx <= hi + _RANGE_TOLERANCE
            and top - _RANGE_TOLERANCE <= cy <= bot + _RANGE_TOLERANCE
        ):
            return True
    return False


def figures_outside_own_range(regions: list[dict], figures: list[dict]) -> list[dict]:
    """卡上挂着落在本题范围外面的那些图。

    卡的范围就是这道题在纸上的位置，切题的候选图正是从范围里圈的 —— 全库
    64 张 ``auto`` 图里只有 1 张在范围外。所以落在外面只有两种可能：范围切
    少了，或者图挂错了题，两种都得有人看一眼。

    真实案例（八下 p136 第 4 题 id=1083，范围 y=505–535 只有一行字，图在
    y=368–474）：这道图的 ``source`` 是 ``other`` —— 别的题的识读说「这张图属
    于第 4 题」，`assign_foreign_figures` 信了就自动挂上。那条通道刻意不提示，
    因为同行排图时它通常是对的；可一旦范围没罩住，重新识读时这个指认未必还在。
    """
    return [
        figure
        for figure in (figures or [])
        if isinstance(figure, dict)
        and figure.get("bbox")
        and not _box_inside_regions(regions, int(figure.get("page_idx") or 0), figure["bbox"])
    ]


def _box_area(bbox) -> float:
    try:
        x0, y0, x1, y1 = (float(value) for value in bbox)
    except (TypeError, ValueError):
        return 0.0
    return max(0.0, x1 - x0) * max(0.0, y1 - y0)


def candidates_cut_by_own_range(regions: list[dict], candidates: list[dict], named, attached=()) -> list[dict]:
    """识读点名要、候选池里也有，可题目范围只罩住一小半的候选图。

    这和 ``figures_outside_own_range`` 是两件事：那边是「图已经挂到卡上、却落在
    范围外」，这边是「图压根没挂、而范围又只截到它一部分」。后者没有提示，于是卡
    变黄也说不清为什么——八下第 1 题 id=777 问「求 BD 的长」，成品卷上的菱形只剩
    上半截，B、D 两个顶点不见了；九上 id=797 求 BD 与 AD，矩形也只剩上半截。
    学生没法做题，审核页上却是一张看上去正常的卡。

    ``FLAG_UNFOUND_FIGURE`` 救不了这条：它只在「识读说缺图」或「点的标签压根不在
    候选池」时报。标签是在候选池里的，所以这条路一声不吭。

    只看识读点过名、且没有单独裁出来挂在卡上的候选图——单独裁出来的那张不受范围
    影响。判据是「候选图有多少面积落在本题范围内」，取各段范围与它的交集之和，
    免得一道题跨两段范围时每一段都只盖住一半被误报。范围压根没覆盖这张图所在的
    那一页时不报：那多半是跨页题，归属由别的守卫管。
    """
    attached_labels = {str(label) for label in (attached or [])}
    by_label = {}
    for candidate in candidates or []:
        if isinstance(candidate, dict) and candidate.get("label") is not None:
            by_label.setdefault(str(candidate["label"]), candidate)

    cut = []
    for label in named or []:
        key = str(label)
        if key in attached_labels:
            continue
        candidate = by_label.get(key)
        if not isinstance(candidate, dict) or not candidate.get("bbox"):
            continue
        try:
            page_idx = int(candidate.get("page_idx") or 0)
        except (TypeError, ValueError):
            continue
        area = _box_area(candidate["bbox"])
        if area <= 0:
            continue
        on_page = []
        for region in regions or []:
            if not isinstance(region, dict):
                continue
            try:
                same_page = int(region.get("page_idx") or 0) == page_idx
                box = region["bbox"]
            except (KeyError, TypeError, ValueError):
                continue
            if same_page:
                on_page.append(box)
        if not on_page:
            continue
        covered = 0.0
        for box in on_page:
            x0 = max(float(candidate["bbox"][0]), float(box[0]))
            y0 = max(float(candidate["bbox"][1]), float(box[1]))
            x1 = min(float(candidate["bbox"][2]), float(box[2]))
            y1 = min(float(candidate["bbox"][3]), float(box[3]))
            covered += max(0.0, x1 - x0) * max(0.0, y1 - y0)
        if covered / area < _RANGE_COVERS_FIGURE:
            cut.append(candidate)
    return cut


# Only phrases that refer to an existing visual are included.  Bare words such
# as “图象/graph” are deliberately excluded because “画出函数图象 / sketch a
# graph” asks the student to create one and does not prove the paper supplies it.
_CHINESE_CUE = re.compile(
    r"(?:"
    r"如\s*(?:下|上|左|右)?\s*图(?:\s*[甲乙丙丁①②③④⑤⑥⑦⑧⑨1-9A-Za-z])?"
    r"(?:\s*(?:所示|显示|给出|为|是)|(?=$|[\s，,。．.、:：；;（()）]|可知|可得))|"
    r"(?:下|上|左|右)\s*图|"
    # “如图将△ABC放在……”“如图在菱形中……”：紧跟动词、介词或图形符号。
    r"(?<![例比譬诸假])如\s*图(?=\s*(?:将|把|在|中|的|点|直线|线段|已知|若|设|有|过|当|"
    r"[△▱⊙∠$]|Rt))|"
    r"(?:下列|以下|所给)\s*[^，,。:：；;\n]{0,12}?(?:图像|图象|图形)(?:中)?"
    r"(?=$|[\s，,。:：；;（(与和])|"
    r"(?:下列|以下|所给)\s*(?:的\s*)?(?:图像|图象|图形|图示|图案|示意图|简图)|"
    r"(?:下列|以下|所给)\s*[^，,。:：；;\n]{0,12}?(?:曲线|图线)(?:中)?(?=$|[，,。:：；;（(])|"
    r"图\s*(?:中|上|下|左|右|所示)|"
    r"(?:见|看|读)\s*(?:下|上|左|右)?\s*图"
    r"(?=$|[\s，,。:：；;（(①②③④⑤⑥⑦⑧⑨1-9]|所示|中|可知|可得)|"
    r"观察\s*(?:下|上|左|右)?\s*图|"
    r"(?:根据|依据|结合)\s*(?:下|上|左|右)?\s*图(?:\s*(?:中|所示))?"
    r"(?=$|[\s，,。:：；;（(]|可知|可得|显示)|"
    r"(?:由|从)\s*(?:下|上|左|右)?\s*图(?:\s*中)?\s*(?:可知|可得|看出|得出)|"
    r"(?:参照|参考)\s*(?:下|上|左|右|左侧|右侧)?\s*(?:的\s*)?"
    r"[^，,。:：；;\n]{0,24}?(?:示意图|简图|统计图|折线图|柱状图|扇形图|电路图|"
    r"结构图|装置图|流程图|函数图(?:像|象)|坐标图|路线图|地图|图)"
    r"(?=$|[\s，,。:：；;（(])|"
    r"(?<![\u4e00-\u9fffA-Za-z0-9])图\s*为|"
    r"图\s*(?:[（(]\s*)?[①②③④⑤⑥⑦⑧⑨一二三四五六七八九1-9][A-Za-z]?\s*[)）]?|"
    r"(?<!不)如\s*表(?!格)(?:\s*所示)?(?=$|[\s，,。:：；;（(])|"
    r"(?<![例比譬诸假不])如\s*表\s*(?=是|中|为|所列|给出)|"
    r"(?:下|上|左|右)\s*表|见\s*(?:下|上)?\s*表"
    r"(?=$|[\s，,。:：；;（(1-9]|所示|中|可知|可得)|表\s*(?:中|所示)|"
    r"(?:如下|以下|下列|上述)\s*(?:的\s*)?(?:列联|频数分布|频率分布|分布|统计|数据)\s*表|"
    r"(?:对应值|函数值|取值|数值)\s*表"
    r"(?=$|[\s，,。:：；;（(]|中|内|如下|所示)|"
    r"(?<![\u4e00-\u9fffA-Za-z0-9])表\s*\d+(?:\s*[.．·\-－—]\s*\d+){1,3}|"
    r"(?:填\s*(?:写\s*)?表|填写\s*(?:下|上)?表)|"
    r"(?:上述|前述)\s*(?:两|三|四|各|若干)?\s*(?:个|组|幅|张)?\s*表|"
    r"(?:下列|以下)\s*(?:图形|图示|图案|示意图|简图)|"
    r"(?:图像|图象|图形)\s*(?:大致|可能)?\s*是\s*[（(]|"
    # “……在区间 [a,b] 的大致图像为（ ）”: a choice among printed graphs.
    r"(?:大致|可能|近似)\s*(?:的\s*)?(?:图像|图象|图形)\s*(?:为|是)\s*[（(]|"
    r"(?:[（(]\s*[一二三四五六七八九1-9]\s*[)）]\s*){2,}\s*"
    r"分别\s*(?:为|是)[^，,。:：；;\n]{0,48}?(?:图像|图象|图形)|"
    r"(?:示意图|简图|统计图|折线图|柱状图|扇形图|电路图|结构图|装置图|流程图|"
    r"函数图(?:像|象)|坐标图|路线图|地图)\s*(?:中|上|下|所示|显示|如下)"
    r")"
)


# Requests to create a visual are not evidence that the source paper already
# contains one.  This matcher is intentionally separate from ``_CHINESE_CUE``:
# a question may both provide one figure and ask the student to draw another,
# in which case the supplied-figure cue still wins.
_STUDENT_DRAWING_REQUEST = re.compile(
    r"(?:"
    r"(?:请\s*)?(?:画|作|绘|描)\s*(?:出|制|作)?[^。；;\n]{0,160}?"
    r"(?:图像|图象|图形|示意图|简图|统计图|折线图|柱状图|扇形图|函数图|曲线)|"
    r"(?:尺规\s*)?作图(?:题)?|"
    r"\b(?:draw|sketch|plot|construct)\b[^.?!\n]{0,48}\b"
    r"(?:figure|diagram|image|graph|chart|curve)\b"
    r")",
    re.IGNORECASE,
)

# Some exercises introduce a printed data table only as “下列数据：”.  That
# phrase alone is not enough to demand an image—the values could be ordinary
# text—so it is accepted only when a concrete crop is already bound.
_BOUND_VISUAL_CUE = re.compile(
    r"(?:下列|以下|如下|所给)\s*(?:的\s*)?(?:两|三|若干)?\s*(?:组\s*)?数据\s*[:：]|"
    # “……进行检验，数据如下：” / “填写如下列联表”: printed tables.
    r"(?:数据|结果|信息|情况|成绩)\s*如下\s*[:：]|"
    r"(?:列联|频数分布|频率分布|分布|统计|数据)\s*表|"
    # 小学奥数与短视频几何题常见无“如图”视觉指代：仅在已实际绑定配图时生效，
    # 不进 _CHINESE_CUE，因此绝不会给纯文字无图题误报漏图。
    r"(?:阴影|涂色|着色|斜线|黑色|白色|灰色|红色|蓝色|绿色|黄色|橙色|紫色|空白)"
    r"(?:部分|区域|三角形|正方形|长方形|圆|扇形|图形|块|面)?\s*(?:的\s*)?"
    r"(?:面积|周长|长度|占|比|是|为|之和|之差|总)|"
    r"(?:阴影|涂色|着色|斜线|空白)\s*(?:部分|区域)|"
    r"数一数[^。；;\n]{0,16}?(?:有\s*(?:几|多少)|共\s*(?:有\s*)?(?:几|多少))\s*个?\s*"
    r"(?:三角形|正方形|长方形|圆|线段|角|梯形|平行四边形|正方体|小正方体|长方体|立方体|图形)|"
    r"(?:方格纸|方格中|网格中|点阵|数阵图|七巧板|钟面|三视图|展开图|数轴上)"
)

_ENGLISH_CUE = re.compile(
    r"(?:"
    r"\b(?:the\s+)?(?:following|above|below|accompanying)\s+"
    r"(?:figure|diagram|image|picture|illustration|graph|chart|table|map)\b|"
    r"\b(?:figure|diagram|image|picture|illustration|graph|chart|table|map)\s+"
    r"(?:above|below|shows?|illustrates?|depicts?|is\s+shown)\b|"
    r"\b(?:as\s+)?(?:shown|illustrated|depicted)\s+(?:above|below)\b|"
    r"\bas\s+shown(?=\s*[,.:;]|$)|"
    r"\b(?:as\s+)?(?:shown|illustrated|depicted)\s+(?:in|on)\s+"
    r"(?:the\s+|this\s+|following\s+)?"
    r"(?:figure|diagram|image|picture|illustration|graph|chart|table|map)\b"
    r"(?!\s+of\s+(?:speech|merit)\b)|"
    r"\bin\s+(?:the\s+|this\s+|the\s+following\s+|the\s+above\s+|the\s+below\s+)"
    r"(?:figure|diagram|image|picture|illustration|graph|chart|table|map)\b"
    r"(?!\s+of\s+(?:speech|merit)\b)|"
    r"\brefer(?:ring)?\s+to\s+(?:the\s+|this\s+|following\s+)?"
    r"(?:figure|diagram|image|picture|illustration|graph|chart|table|map)\b"
    r"(?!\s+(?:theory|method)\b|\s+of\s+(?:speech|merit)\b)|"
    r"\baccording\s+to\s+(?:the\s+|this\s+|following\s+)?"
    r"(?:figure|diagram|image|picture|illustration|graph|chart|table|map)\b"
    r"(?=\s*(?:above|below|provided|shown|[,.:;]|$))|"
    r"\b(?:using|use)\s+(?:the\s+|this\s+|following\s+)?"
    r"(?:figure|diagram|image|picture|illustration|graph|chart|table|map)\b"
    r"(?=\s*(?:above|below|provided|shown|to\b|[,.:;]|$))|"
    r"\b(?:fig\.?|figure)\s*\d+[A-Za-z]?\b|"
    r"\bwhich\s+(?:of\s+the\s+following\s+)?(?:figure|diagram|image|picture|graph|chart|circuit)s?\b|"
    r"\b(?:xy[- ]plane|coordinate\s+plane|number\s+line|grid|circuit)\s+(?:above|below)\b|"
    r"\b(?:not\s+drawn\s+to\s+scale|not\s+accurately\s+drawn|diagram\s+not\s+accurately\s+drawn|"
    r"(?:the\s+)?(?:drawing|figure|diagram)\s+is\s+not\s+to\s+scale)\b"
    r")",
    re.IGNORECASE,
)

# Options may run to E (some textbook multiple-choice questions print five).
# A picture-only choice question must still bind A–D; E is only checked when
# the paper has one.
OPTION_SLOTS = frozenset({"A", "B", "C", "D", "E", "F", "G", "H"})
REQUIRED_OPTION_SLOTS = frozenset({"A", "B", "C", "D"})


# Backwards-compatible public matcher used by older tests and callers.
MENTIONS_FIGURE = re.compile(rf"(?:{_CHINESE_CUE.pattern}|{_ENGLISH_CUE.pattern})", re.IGNORECASE)


def _question_text(stem: str, options: dict | None = None) -> str:
    values = [str(stem or "")]
    if isinstance(options, dict):
        values.extend(str(options.get(key, "") or "") for key in sorted(REQUIRED_OPTION_SLOTS))
        for key in ("E", "F", "G", "H"):
            if str(options.get(key, "") or "").strip():
                values.append(str(options[key]))
    return unicodedata.normalize("NFKC", "\n".join(values))


def has_table(text: str) -> bool:
    from .tables import has_table as _has_table

    return _has_table(text)


def cue_matches(stem: str, options: dict | None = None) -> list[str]:
    """Return a small, stable list of phrases proving the text refers to a visual."""
    text = _question_text(stem, options)
    # Remove the part that asks the student to create a visual before looking
    # for evidence that the paper already supplies one.  For example,
    # ``画出下列函数的图象`` contains the lexical shape ``下列……图象`` but
    # plainly does not refer to a printed figure.  A real supplied cue outside
    # the drawing command is retained: ``根据下图画出……`` becomes ``根据下图``.
    text = _STUDENT_DRAWING_REQUEST.sub("", text)
    matches = [match.group(0).strip() for pattern in (_CHINESE_CUE, _ENGLISH_CUE) for match in pattern.finditer(text)]
    # “如表”“填写下表”: once the table is written into the text, the text
    # itself supplies it and no crop is missing.
    if has_table(text):
        matches = [value for value in matches if "表" not in value and "table" not in value.casefold()]
    result: list[str] = []
    for value in matches:
        if value and value.casefold() not in {item.casefold() for item in result}:
            result.append(value)
        if len(result) >= 12:
            break
    return result


def has_figure_cue(stem: str, options: dict | None = None) -> bool:
    return bool(cue_matches(stem, options))


def contest_winner(claimants: list[dict]) -> int | None:
    """Pick the one card that keeps a source frame two or more cards both claimed.

    The reader judges each card from that card's own text, so a picture printed
    between two questions can be marked as this card's picture on both.  Outside the
    picture itself the printed question text is the only evidence: the card that says
    如图 needs its picture, the card that never mentions one does not.  When the text
    cannot separate them — both mention a picture, or neither does — no winner is
    returned and the conflict stays for a person, because moving a correct figure onto
    the wrong question is worse than asking.
    """
    cued = [card for card in claimants if has_figure_cue(str(card.get("stem") or ""), card.get("options") or {})]
    return cued[0]["id"] if len(cued) == 1 else None


def asks_student_to_draw(stem: str, options: dict | None = None) -> bool:
    """Return whether the task asks the student to create the visual.

    This never cancels an explicit reference such as ``根据下图画出……``.  The
    caller uses it only when no supplied-visual cue was found.
    """

    return bool(_STUDENT_DRAWING_REQUEST.search(_question_text(stem, options)))


def _has_textbook_section_badge_geometry(item: dict) -> bool:
    """Return whether a saved crop has the audited left-margin badge shape."""

    if not isinstance(item, dict):
        return False
    bbox = item.get("bbox")
    if (
        not isinstance(bbox, list)
        or len(bbox) != 4
        or any(
            isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value) for value in bbox
        )
    ):
        return False
    x0, _y0, x1, _y1 = map(float, bbox)
    width, height = x1 - x0, float(bbox[3]) - float(bbox[1])
    return 88 <= x0 <= 115 and 124 <= x1 <= 151 and 30 <= width <= 42 and 20 <= height <= 32


def is_likely_textbook_section_badge(candidate: dict) -> bool:
    """Recognise the tiny left-margin exercise-section ornaments.

    The audited textbook repeats these raster badges at almost exactly the
    same page-normalised position and size (roughly 34--39 by 22--29).  Keep
    the limits deliberately narrow: a small mathematical diagram elsewhere on
    the page is not decoration merely because it is small.
    """

    if not isinstance(candidate, dict) or candidate.get("recovered_input") is True:
        return False
    if candidate.get("source") == "manual" or not isinstance(candidate.get("seq"), int):
        return False
    return _has_textbook_section_badge_geometry(candidate)


def without_automatic_textbook_badges(figures: list[dict]) -> list[dict]:
    """Drop only automatic copies of the repeated textbook section badge.

    Manual crops are never touched.  This helper is deliberately geometry-
    specific and is used only on explicit write paths or on a newly produced
    reading, so an ordinary GET cannot silently edit the database.
    """

    return [
        figure
        for figure in (figures or [])
        if not (
            isinstance(figure, dict)
            and figure.get("source") in {"auto", "other", "row"}
            and figure.get("slot") not in OPTION_SLOTS
            and _has_textbook_section_badge_geometry(figure)
        )
    ]


def _automatic_decoration_labels(
    *, candidates: list[dict], assignments: dict[str, str], kind: str, options: dict | None
) -> set[str]:
    """Return only unassigned badges that are safe to auto-exclude.

    Image-choice questions with no textual options are the risky case: an
    unclassified tiny crop may really be option A.  Preserve every such crop
    unless another candidate has already been assigned to an option, which is
    the characteristic layout of the audited four-large-options-plus-one-badge
    pages.  Any candidate already assigned by the reader is also preserved.
    """

    choice_kind = kind in {"single_choice", "multiple_choice"}
    has_text_options = bool(options)
    has_assigned_option = any(role in OPTION_SLOTS for role in assignments.values())
    labels: set[str] = set()
    for candidate in candidates:
        if not isinstance(candidate, dict) or candidate.get("label") is None:
            continue
        label = str(candidate["label"])
        assigned_role = assignments.get(label)
        if assigned_role in OPTION_SLOTS:
            # A genuinely image-based choice may itself be small.  Never
            # override a reader's explicit option assignment.
            continue
        if assigned_role and assigned_role not in {"stem", "none", "decoration", "table"}:
            continue
        if choice_kind and not has_text_options and not has_assigned_option:
            continue
        if is_likely_textbook_section_badge(candidate):
            labels.add(label)
    return labels


def resolve_automatic_figure_assignments(
    *, stem: str, options: dict | None, kind: str, candidates: list[dict], assignments: dict | None
) -> dict[str, str]:
    """Combine saved reader labels with stronger local layout evidence."""

    resolved = {str(label): str(role) for label, role in (assignments or {}).items()}
    decorations = _automatic_decoration_labels(
        candidates=candidates, assignments=resolved, kind=str(kind or "unknown"), options=options or {}
    )
    resolved.update(dict.fromkeys(decorations, "decoration"))

    if has_figure_cue(stem, options):
        for candidate in candidates:
            if not isinstance(candidate, dict) or candidate.get("recovered_input") is not True:
                continue
            label = candidate.get("label")
            if label is not None and str(label) not in decorations:
                resolved[str(label)] = "stem"
        valid_labels = {
            str(candidate["label"])
            for candidate in candidates
            if isinstance(candidate, dict) and candidate.get("label") is not None
        }
        bound_roles = {"stem", *OPTION_SLOTS}
        # NOTE: 仅统计落在当前 ``valid_labels`` 内的已绑定角色。历史无候选识读时，
        # 模型常按题号输出悬空键（例如第 5 题返回 ``{"5": "stem"}`` 而候选仅有 ``"1"``），
        # 若把这类悬空键也算作“已有绑定配图”，会误阻止唯一候选图自动归入题干。
        bound_in_candidates = {
            role for label, role in resolved.items() if label in valid_labels and role in bound_roles
        }
        is_choice = str(kind or "unknown") in {"single_choice", "multiple_choice"}
        non_empty_option_slots = {slot for slot in OPTION_SLOTS if str((options or {}).get(slot, "") or "").strip()}
        bound_option_slots = {role for role in bound_in_candidates if role in OPTION_SLOTS}
        choice_options_complete = REQUIRED_OPTION_SLOTS.issubset(non_empty_option_slots | bound_option_slots)
        if (not is_choice and not bound_in_candidates) or (
            is_choice and choice_options_complete and "stem" not in bound_in_candidates
        ):
            # 当题干明确提示有图、且非选择题或选项文字/配图已完整的选择题恰好仅余
            # 一张普通候选图未归属时，直接归入题干；显式 ``none``/他题及教材小徽章除外。
            plausible = [
                candidate
                for candidate in candidates
                if isinstance(candidate, dict)
                and candidate.get("label") is not None
                and str(candidate.get("label")) not in resolved
                and not is_likely_textbook_section_badge(candidate)
            ]
            if len(plausible) == 1:
                resolved[str(plausible[0]["label"])] = "stem"
    return resolved


def repaired_automatic_figures(
    *, figures: list[dict], candidates: list[dict], assignments: dict[str, str]
) -> list[dict]:
    """Remove badges and restore locally resolved automatic candidate crops."""

    repaired = without_automatic_textbook_badges(figures)
    existing = {(item.get("slot"), candidate_key(item)) for item in repaired if isinstance(item, dict)}
    for candidate in candidates:
        if not isinstance(candidate, dict):
            continue
        label = str(candidate.get("label"))
        role = assignments.get(label)
        if role not in {"stem", *OPTION_SLOTS}:
            continue
        key = candidate_key(candidate)
        if key is None or (role, key) in existing:
            continue
        repaired.append({"slot": role, "page_idx": candidate["page_idx"], "bbox": candidate["bbox"], "source": "auto"})
        existing.add((role, key))
    return repaired


def _normalised_box(item: dict) -> tuple[int, tuple[float, float, float, float]] | None:
    if not isinstance(item, dict) or not isinstance(item.get("page_idx"), int):
        return None
    bbox = item.get("bbox")
    if (
        not isinstance(bbox, list)
        or len(bbox) != 4
        or any(
            isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value) for value in bbox
        )
    ):
        return None
    x0, y0, x1, y1 = (max(0, min(1000, float(value))) for value in bbox)
    if x1 - x0 < 3 or y1 - y0 < 3:
        return None
    return item["page_idx"], (x0, y0, x1, y1)


def candidate_key(item: dict) -> str | None:
    """Return the stable page/bbox identity shared with the figure editor.

    1.25.97：这里的四舍五入规则必须和网页（frontend/app.js 的 figureCandidateKey）
    **完全一样**：先取最短十进制写法，再按"四舍五入、逢五进位"保留一位小数，最后
    去掉末尾多余的 0。

    以前服务端用的是 Python 的 round(v, 1) —— 银行家舍入，90.55 得 90.5；而网页用
    Math.round(v * 10) / 10，90.55 得 90.6。同一张候选图，两边算出两个身份：网页把
    它当"无关"发给后端，后端说不认识，于是**整份配图一起存不进去**，老师看到的
    提示是"重试"，而重试永远不会成功。实测 25 万个随机坐标里有 2,174 个会分叉；
    改成和网页同一套规则后是 0 个。
    """

    box = _normalised_box(item)
    if box is None:
        return None
    page_idx, (x0, y0, x1, y1) = box

    def shown(value: float) -> str:
        return f"{value:.1f}".rstrip("0").rstrip(".")

    rounded = []
    for value in (x0, y0, x1, y1):
        rounded.append(float(Decimal(repr(float(value))).quantize(Decimal("0.1"), rounding=ROUND_HALF_UP)))
    return f"{page_idx}:" + ",".join(shown(value) for value in rounded)


def legacy_candidate_key(item: dict) -> str | None:
    """The identity rule used before 1.25.97.

    Kept so that decisions recorded by an older build (a teacher marked an image
    as "not mine") stay valid instead of silently losing their meaning.
    """

    box = _normalised_box(item)
    if box is None:
        return None
    page_idx, (x0, y0, x1, y1) = box

    def shown(number: float) -> str:
        return f"{number:.1f}".rstrip("0").rstrip(".")

    values = (round(float(value), 1) for value in (x0, y0, x1, y1))
    return f"{page_idx}:" + ",".join(shown(value) for value in values)


def canonical_candidate_key(key: str) -> str:
    """Re-render a stored identity in the current rule.

    Identities recorded by an older build use the previous rounding. Parsing the
    numbers back and printing them with today's rule makes old and new agree, so
    a decision the teacher made last month keeps matching today's candidates.
    """

    if not isinstance(key, str) or ":" not in key:
        return key
    page, _, coords = key.partition(":")
    try:
        page_idx = int(page)
        values = [float(value) for value in coords.split(",")]
    except (TypeError, ValueError):
        return key
    if len(values) != 4:
        return key
    return candidate_key({"page_idx": page_idx, "bbox": values}) or key


def paper_candidate_keys(paper) -> set[str]:
    """Every figure identity that exists anywhere in the paper.

    A teacher who marks an image as "not mine" stays right about that even after
    the question's range is narrowed and the image no longer sits inside it.
    These keys therefore stay valid for the "ignore" list, so saving the
    question is never blocked by a decision that was correct when it was made.
    """
    from . import segment

    keys: set[str] = set()
    blocks = paper.blocks.filter(type__in=segment.FIGURE_TYPES).only("page_idx", "bbox")
    for block in blocks:
        item = {"page_idx": block.page_idx, "bbox": block.bbox}
        for key in (candidate_key(item), legacy_candidate_key(item)):
            if key:
                keys.add(key)
    return keys


def _validated_layout(primary: dict, candidates: list[dict]) -> tuple[dict, dict, bool]:
    """Validate saved option-marker evidence against the current unique crops."""
    layout = primary.get("figure_layout") if isinstance(primary, dict) else None
    if not isinstance(layout, dict):
        return {}, {}, False
    current = {}
    duplicate_labels = set()
    for candidate in candidates:
        if not isinstance(candidate, dict) or candidate.get("label") is None:
            continue
        label = str(candidate["label"])
        key = candidate_key(candidate)
        if key is None:
            continue
        if label in current:
            duplicate_labels.add(label)
        current[label] = candidate
    for label in duplicate_labels:
        current.pop(label, None)
    current_keys = {label: candidate_key(candidate) for label, candidate in current.items()}
    saved_keys = layout.get("candidate_keys")
    scope_matches = (
        bool(current_keys) and not duplicate_labels and isinstance(saved_keys, dict) and saved_keys == current_keys
    )
    raw = layout.get("evidence")
    evidence = {}
    if isinstance(raw, dict):
        for raw_label, item in raw.items():
            label = str(raw_label)
            candidate = current.get(label)
            if (
                not isinstance(item, dict)
                or candidate is None
                or candidate.get("source") in {"manual", "human"}
                or candidate.get("manual") is True
                or item.get("source") != "printed_option_marker"
                or not isinstance(item.get("slot"), str)
                or item["slot"] not in OPTION_SLOTS
                or type(item.get("applied")) is not bool
                or not isinstance(item.get("candidate_key"), str)
                or current_keys[label] != item["candidate_key"]
                or type(item.get("page_idx")) is not int
                or item["page_idx"] != candidate["page_idx"]
            ):
                continue
            evidence[label] = deepcopy(item)
    return layout, evidence, scope_matches


def validated_layout_assignments(primary: dict, candidates: list[dict], assignments: dict) -> dict[str, str]:
    """Restore validated local roles without rewriting the raw reader evidence.

    Old exclusions, foreign roles, and explicit competing option roles remain
    authoritative.  This same helper is used by read-time and saved upgrades,
    so a corrected option crop cannot be restored a second time as a stem.
    """
    resolved = dict(assignments or {})
    _layout, evidence, _scope_matches = _validated_layout(primary, candidates)
    for label, item in evidence.items():
        current = resolved.get(label)
        if item["applied"] and (current is None or current == "" or current == "stem" or current == item["slot"]):
            resolved[label] = item["slot"]
    return resolved


def _validated_layout_diagnostics(primary: dict, candidates: list[dict], stored: dict) -> dict:
    layout, evidence, scope_matches = _validated_layout(primary, candidates)
    result = {"assignment_evidence": evidence} if evidence else {}
    raw_conflicts = layout.get("conflicts", stored.get("assignment_conflicts"))
    conflicts = []
    if isinstance(raw_conflicts, list):
        for item in raw_conflicts:
            if not isinstance(item, dict) or not isinstance(item.get("reason"), str):
                continue
            label = item.get("candidate_label")
            # Anonymous ambiguity diagnostics refer to the whole saved candidate
            # set.  Candidate-specific diagnostics can also use a validated crop.
            if not scope_matches and (label is None or str(label) not in evidence):
                continue
            if item not in conflicts:
                conflicts.append(deepcopy(item))
    if conflicts:
        result["assignment_conflicts"] = conflicts
    return result


def missing_choice_figure_slots(
    *, kind: str, options: dict | None, figures: list[dict], readings: list[dict] | None = None, start_source: str = ""
) -> set[str]:
    """Return image-option slots that still need a bound crop.

    A reader can occasionally label an ordinary graph question as multiple
    choice even though a second reader calls it free response.  With no option
    text and only a stem figure, treating that disagreement as four missing
    image options creates a false missing-figure warning.  Suppress only that
    narrow conflict; a single reader, reader consensus, or any bound option
    figure still keeps the existing A-D completeness safeguard.

    A card split out of a multi-question screenshot may simply have its text
    options below the crop.  Without any reading that describes image options,
    do not invent A-D crops for it; the missing option text belongs in the
    option editor, not in the figure cropper.
    """
    option_slots = REQUIRED_OPTION_SLOTS
    if kind not in {"single_choice", "multiple_choice"} or options:
        return set()
    bound = {
        figure.get("slot") for figure in figures if isinstance(figure, dict) and figure.get("slot") in option_slots
    }
    has_stem_figure = any(isinstance(figure, dict) and figure.get("slot") == "stem" for figure in figures)
    declared = {str(reading.get("type") or "unknown") for reading in (readings or []) if isinstance(reading, dict)}
    choice_types = {"single_choice", "multiple_choice"}
    non_choice_types = {"fill_blank", "true_false", "free_response"}
    if has_stem_figure and not bound and declared & choice_types and declared & non_choice_types:
        return set()
    if (
        start_source == "split"
        and not bound
        and not any(reading.get("figure_descriptions") for reading in (readings or []) if isinstance(reading, dict))
    ):
        return set()
    return option_slots - bound


def is_verified_single_image_printed(
    figures: list[dict] | None, ink_audit: dict | None, *, start_source: str = "", flags: list | tuple = ()
) -> bool:
    """Return True when a single-question screenshot only has directly verified printed/mixed MinerU crops.

    Multi-question exam pages and split screenshots stay strict so neighbouring
    figures and hand-drawn student sketches still trigger explicit confirmation.
    """
    if start_source != "single_image" or not figures:
        return False
    if any("拆出" in str(flag) or "多道题" in str(flag) for flag in (flags or ())):
        return False
    if not isinstance(ink_audit, dict):
        return False
    raw_entries = ink_audit.get("candidates")
    if not isinstance(raw_entries, dict) or not raw_entries:
        return False
    entries_by_key: dict[str, dict] = {}
    for raw_key, entry in raw_entries.items():
        if not isinstance(entry, dict) or not isinstance(raw_key, str):
            continue
        canonical = canonical_candidate_key(raw_key)
        if canonical:
            entries_by_key[canonical] = entry
        entries_by_key[raw_key] = entry
    for figure in figures:
        if not isinstance(figure, dict) or figure.get("source") != "mineru_parallel":
            return False
        key = candidate_key(figure)
        legacy = legacy_candidate_key(figure)
        entry = entries_by_key.get(key or "") or entries_by_key.get(legacy or "")
        if not isinstance(entry, dict) or entry.get("excluded") is True:
            return False
        if entry.get("stage1") not in {"printed", "mixed"}:
            return False
        if entry.get("verdict") not in {"printed", "mixed"}:
            return False
    return True


def _automatic_input_hash(
    *,
    stem: str,
    options: dict | None,
    candidate_labels: set[str],
    assignments: dict[str, str],
    figures: list[dict],
    reader_missing: bool,
    described_slots: set[str] | None,
    trusted_single_image_printed: bool = False,
) -> str:
    """Identify the saved inputs behind an automatic decision.

    This is not a security hash.  It lets a later text/figure change invalidate
    a cached decision even when a caller forgot to clear ``figure_review``.
    """
    payload = {
        "stem": unicodedata.normalize("NFKC", str(stem or "")),
        "options": options if isinstance(options, dict) else {},
        "candidate_labels": sorted(str(value) for value in candidate_labels),
        "assignments": dict(sorted((str(key), str(value)) for key, value in assignments.items())),
        "figures": figures,
        "reader_missing": bool(reader_missing),
        "described_slots": sorted(str(value) for value in (described_slots or set())),
        "trusted_single_image_printed": bool(trusted_single_image_printed),
    }
    encoded = json.dumps(payload, ensure_ascii=False, sort_keys=True, separators=(",", ":"), default=str).encode(
        "utf-8"
    )
    return hashlib.sha256(encoded).hexdigest()


def _versioned_automatic_review(review: dict, *, input_hash: str) -> dict:
    return {**review, "source": "automatic", "policy_version": FIGURE_REVIEW_POLICY_VERSION, "input_hash": input_hash}


def automatic_review(
    *,
    stem: str,
    options: dict | None,
    candidate_labels: set[str],
    assignments: dict[str, str],
    figures: list[dict],
    reader_missing: bool = False,
    described_slots: set[str] | None = None,
    own_number: int | None = None,
    trusted_single_image_printed: bool = False,
) -> dict:
    """Combine existing text/reader results without doing any additional recognition."""
    input_hash = _automatic_input_hash(
        stem=stem,
        options=options,
        candidate_labels=candidate_labels,
        assignments=assignments,
        figures=figures,
        reader_missing=reader_missing,
        described_slots=described_slots,
        trusted_single_image_printed=trusted_single_image_printed,
    )
    cues = cue_matches(stem, options)
    if figures:
        if not cues:
            text = _question_text(stem, options)
            for match in _BOUND_VISUAL_CUE.finditer(text):
                value = match.group(0).strip()
                if value and value.casefold() not in {item.casefold() for item in cues}:
                    cues.append(value)
        # Two or more printed option crops whose option text is empty *are* the
        # options: the paper itself supplies them, whatever the stem says.
        option_crops = {figure.get("slot") for figure in figures if figure.get("slot") in OPTION_SLOTS}
        texts = options or {}
        if len(option_crops) >= 2 and not any(str(texts.get(slot, "")).strip() for slot in option_crops):
            cues.append("选项为印刷图")
    bound_slots = {
        figure.get("slot") for figure in figures if figure.get("slot") == "stem" or figure.get("slot") in OPTION_SLOTS
    }
    missing_descriptions = sorted((described_slots or set()) - bound_slots)
    # assignments 里出现过的候选图都视为「已决定归属」——这是「同一件事两处各算
    # 一遍」的同类问题：老代码只把 {"none", "decoration"} 算「明确排除」，
    # 把 row / other / foreign / candidate / page_border / q / qOtherQuestion /
    # q1a 等都误判成 conflict，让通过一直卡住。
    # 任何不是 stem / 选项槽 / 表 / 别题的角色，都表示「这张候选图不归这道题」
    # ——row 共享、other 跨页异物、page_border 页边装饰，含义都是一样的。
    own_q_role = f"q{own_number}" if own_number is not None else None
    bound_labels = {
        label
        for label, role in assignments.items()
        if role == "stem" or role in OPTION_SLOTS or (own_q_role is not None and role == own_q_role)
    }
    foreign_labels = {
        label for label, role in assignments.items() if FOREIGN_QUESTION_ROLE.fullmatch(role) and role != own_q_role
    }
    decoration_labels = {label for label, role in assignments.items() if role == "decoration"}
    # A table written into the stem as text is resolved, not a missing picture.
    table_labels = {label for label, role in assignments.items() if role == "table"}
    classified_labels = bound_labels | foreign_labels | table_labels
    explicitly_excluded = set(assignments.keys()) - classified_labels
    # unclassified：连 assignments 里都没出现过的候选图 —— 这些才是真正「未分类」。
    unclassified = candidate_labels - classified_labels - explicitly_excluded
    excluded_count = len(explicitly_excluded)
    drawing_request = asks_student_to_draw(stem, options)
    # ``missing_figure`` is a coarse reader boolean.  A concrete bound crop is
    # stronger evidence that the request has been satisfied; explicit missing
    # slot descriptions below still block if an additional A/B/C/D crop is
    # absent.  Likewise, a pure instruction to draw does not mean the paper
    # omitted an input image.
    unresolved_reader_missing = bool(reader_missing) and not figures
    drawing_only_missing = unresolved_reader_missing and drawing_request and not cues and not missing_descriptions
    if drawing_only_missing:
        unresolved_reader_missing = False

    signals: list[str] = []
    if cues:
        signals.append("text_cue")
    if reader_missing:
        signals.append("reader_missing")
        if not unresolved_reader_missing:
            signals.append("reader_missing_resolved")
    if drawing_request:
        signals.append("student_drawing_request")
    if missing_descriptions:
        signals.append("unbound_figure_description")
    if figures:
        signals.append("bound_figure")
    if excluded_count:
        signals.append("candidate_excluded")
    if decoration_labels:
        signals.append("candidate_decoration")
    if table_labels:
        signals.append("candidate_text_table")
    if unclassified:
        signals.append("candidate_unclassified")

    if unresolved_reader_missing or missing_descriptions or (cues and not figures):
        return _versioned_automatic_review(
            {
                "status": BLOCKED_MISSING,
                "reason": "题目文字或现有识读表明应有图，但还没有找到完整配图",
                "signals": signals,
                "cue_matches": cues,
                "missing_slots": missing_descriptions,
                "excluded_count": excluded_count,
            },
            input_hash=input_hash,
        )
    if unclassified:
        return _versioned_automatic_review(
            {
                "status": CONFLICT,
                "reason": "有候选图尚未被现有识读明确分类，请确认是否属于本题",
                "signals": signals,
                "cue_matches": cues,
                "excluded_count": excluded_count,
                "unclassified_count": len(unclassified),
            },
            input_hash=input_hash,
        )
    if figures and not cues:
        if trusted_single_image_printed:
            return _versioned_automatic_review(
                {
                    "status": OK,
                    "reason": "题干未写“如图”，但单题截图配图已确认为印刷图形；请对照原图核对后通过",
                    "signals": [*signals, "bound_figure_without_text_cue", "single_image_printed_figure"],
                    "cue_matches": [],
                    "excluded_count": excluded_count,
                },
                input_hash=input_hash,
            )
        return _versioned_automatic_review(
            {
                "status": CONFLICT,
                "reason": "题目文字没有发现图像提示词，但现有识读绑定了印刷配图",
                "signals": [*signals, "bound_figure_without_text_cue"],
                "cue_matches": [],
                "excluded_count": excluded_count,
            },
            input_hash=input_hash,
        )
    if not figures and excluded_count:
        return _versioned_automatic_review(
            {
                "status": AUTO_EXCLUDED,
                "reason": "没有发现图像提示词；未绑定的候选图已作为无关内容排除",
                "signals": signals,
                "cue_matches": cues,
                "excluded_count": excluded_count,
            },
            input_hash=input_hash,
        )
    return _versioned_automatic_review(
        {
            "status": OK,
            "reason": "配图检查未发现矛盾",
            "signals": signals,
            "cue_matches": cues,
            "excluded_count": excluded_count,
        },
        input_hash=input_hash,
    )


def recheck_automatic_review(
    *,
    stem: str,
    options: dict | None,
    figures: list[dict],
    previous: dict | None,
    trusted_single_image_printed: bool = False,
) -> dict:
    """Re-run local safeguards after a figure is borrowed or restored.

    The earlier read may contain evidence that is not reconstructible from the
    final boxes alone (unclassified candidates, excluded candidates, or an
    explicitly described but unbound slot).  Preserve that evidence while
    checking the new figure set instead of treating one newly added box as a
    blanket resolution.
    """
    previous = previous if isinstance(previous, dict) else {}
    signals = set(previous.get("signals") or [])
    try:
        unclassified_count = max(0, int(previous.get("unclassified_count") or 0))
        excluded_count = max(0, int(previous.get("excluded_count") or 0))
    except (TypeError, ValueError):
        unclassified_count, excluded_count = 0, 0
    # 老补丁：signals 里出现 candidate_unclassified 而 unclassified_count 缺失
    # 时强行补成 1。这本补丁会留过期的不可疑信号，让用户点了「明确无关」
    # 之后还是带着 conflict。原始数据里有 unclassified_count 以外字段不要这样补丁。
    # 现在每张候选图只要进过 assignments 就算分清，unclassified_count=0
    # + 信号里仍有 candidate_unclassified 不再发生，这个补丁退役。

    pending = {f"pending-{index}" for index in range(unclassified_count)}
    excluded = {f"excluded-{index}" for index in range(excluded_count)}
    assignments = dict.fromkeys(excluded, "none")
    return automatic_review(
        stem=stem,
        options=options,
        candidate_labels=pending | excluded,
        assignments=assignments,
        figures=figures,
        reader_missing="reader_missing" in signals,
        described_slots=set(previous.get("missing_slots") or []),
        trusted_single_image_printed=trusted_single_image_printed,
    )


def _apply_automatic_upgrade_in_memory(question, review: dict) -> dict:
    """Expose an upgraded decision without writing during an ordinary read.

    ``stored_or_derived_review`` is used by list/detail serialization while the
    worker may be saving the same row.  A GET must therefore never update the
    database: doing so could overwrite a newer human/worker decision, or turn a
    harmless page load into a SQLite lock error.  Mutating only this already
    loaded instance keeps its serialized state and flags consistent.  Explicit
    write paths may subsequently save the instance inside their own transaction.
    Published snapshots are separate objects and are never touched here.
    """
    current = getattr(question, "figure_review", None)
    if current == review:
        return review

    question.figure_review = review
    if hasattr(question, "flags"):
        flags = [str(value) for value in (getattr(question, "flags", None) or []) if not figure_flag(str(value))]
        if review.get("status") == BLOCKED_MISSING:
            flags.append(
                FLAG_NO_FIGURE
                if review.get("cue_matches") and not getattr(question, "figures", None)
                else FLAG_UNFOUND_FIGURE
            )
        elif review.get("status") == CONFLICT:
            flags.append(
                FLAG_UNFOUND_FIGURE if "candidate_unclassified" in (review.get("signals") or []) else FLAG_UNCUED_FIGURE
            )
        question.flags = flags
        if getattr(question, "state", None) in {"green", "yellow"}:
            question.state = "yellow" if flags else "green"

    return review


# A page of 600+ cards asks for each card's review several times (the card,
# its approval, its publication, the counts); deriving it runs the cue rules
# every time.  Read-only views wrap their work in ``reusing_reviews()`` so each
# loaded card is derived once.  Outside it nothing is remembered, so code that
# changes a card and asks again always gets a fresh answer.
_REVIEW_MEMO: contextvars.ContextVar[dict | None] = contextvars.ContextVar("figure_review_memo", default=None)


@contextlib.contextmanager
def reusing_reviews():
    if _REVIEW_MEMO.get() is not None:
        yield
        return
    token = _REVIEW_MEMO.set({})
    try:
        yield
    finally:
        _REVIEW_MEMO.reset(token)


def stored_or_derived_review(question, *, ignored_candidates: list[str] | None = None) -> dict:
    memo = _REVIEW_MEMO.get()
    if memo is None or ignored_candidates is not None:
        return _stored_or_derived_review(question, ignored_candidates=ignored_candidates)
    held = memo.get(id(question))
    if held is None or held[0] is not question:
        held = (question, _stored_or_derived_review(question))
        memo[id(question)] = held
    return deepcopy(held[1])


def _has_active_figure_job(question) -> bool:
    qid = getattr(question, "pk", None)
    if qid is None:
        return False
    try:
        from .models import FigureJob

        return FigureJob.objects.filter(question_id=qid, status__in=("queued", "running")).exists()
    except Exception:  # noqa: BLE001 - pure in-memory SimpleTestCase or mock objects without DB
        return False


def _stored_or_derived_review(question, *, ignored_candidates: list[str] | None = None) -> dict:
    """Return a human decision or the current deterministic automatic decision.

    Human confirmations are immutable here.  An automatic (or legacy
    source-less) review is trusted only when both its policy version and input
    signature match.  Otherwise it is rebuilt from the saved question, reads,
    candidates and figure boxes; this function never invokes a model, renders a
    page, or edits a published snapshot.
    """
    stored = question.figure_review if isinstance(getattr(question, "figure_review", None), dict) else {}
    if stored.get("source") in {"human", "ai"} and stored.get("status") in VALID_STATUSES:
        return stored
    if (
        stored.get("source") == "automatic"
        and "figure_job_pending" in (stored.get("signals") or [])
        and _has_active_figure_job(question)
    ):
        return stored

    current_figures = list(getattr(question, "figures", None) or [])
    manual = any(figure.get("source") == "manual" for figure in current_figures)
    if manual:
        return {
            "status": OK,
            "source": "human",
            "reason": "配图已经由人工设置",
            "signals": ["manual_figure"],
            "cue_matches": [],
            "excluded_count": 0,
        }

    # Existing databases already contain everything the new rule needs.  Derive
    # the same decision from those saved reads so old cards gain the safeguard
    # without a reread, page render, MinerU request, or model call.
    readings = [
        value
        for value in (
            getattr(question, "read_a", None),
            getattr(question, "read_b", None),
            getattr(question, "read_c", None),
        )
        if isinstance(value, dict)
    ]
    primary = next((value for value in readings if "stem" in value or "figures" in value), {})
    candidates = list(getattr(question, "figure_candidates", None) or [])
    raw_ignored = ignored_candidates if ignored_candidates is not None else stored.get("ignored_candidates", [])
    ignored_keys = (
        {value for value in raw_ignored if isinstance(value, str)} if isinstance(raw_ignored, list) else set()
    )
    ink_audit = stored.get("ink_audit") if isinstance(stored.get("ink_audit"), dict) else None
    raw_restored = stored.get("restored_candidates", [])
    restored_keys = (
        sorted({canonical_candidate_key(value) for value in raw_restored if isinstance(value, str) and value})
        if isinstance(raw_restored, list)
        else []
    )
    ink_excluded = figure_ink.excluded_keys(ink_audit, restored=restored_keys)
    ignored_labels = {
        str(candidate.get("label"))
        for candidate in candidates
        if isinstance(candidate, dict)
        and candidate.get("label") is not None
        and candidate_key(candidate) in ignored_keys
    }
    state = str(getattr(question, "state", "") or "")
    if (primary or candidates) and state in {"green", "yellow"} and str(getattr(question, "stem", "")).strip():
        kind = str(primary.get("type") or "unknown")
        if kind == "unknown":
            kind = str(getattr(question, "question_type", "unknown") or "unknown")
        options = getattr(question, "options", None) or {}
        # ``read_a``/``read_b`` are immutable audit evidence.  The pipeline may
        # nevertheless make a conservative local type decision when one reader
        # called a bare (1)(2)... list a choice question and the other called it
        # free response.  Honour that saved decision during later policy
        # upgrades without rewriting either raw reading.
        base_figures = [
            fig
            for fig in without_automatic_textbook_badges(current_figures)
            if not (
                isinstance(fig, dict)
                and fig.get("source") in {"auto", "mineru_parallel"}
                and fig.get("slot") not in OPTION_SLOTS
                and (candidate_key(fig) in ink_excluded or legacy_candidate_key(fig) in ink_excluded)
            )
        ]
        if (
            kind in {"single_choice", "multiple_choice"}
            and str(getattr(question, "question_type", "unknown")) == "free_response"
            and any(str(value.get("type") or "unknown") == "free_response" for value in readings)
            and not options
            and not candidates
            and not base_figures
        ):
            kind = "free_response"
        # Boxes the first reading skipped were judged by a follow-up question;
        # without them an edited card fell back to “unjudged box” warnings.
        judged = (
            {**(primary.get("figures_followup") or {}), **(primary.get("figures") or {})}
            if isinstance(primary.get("figures_followup"), dict)
            else (primary.get("figures") or {})
        )
        assignments = resolve_automatic_figure_assignments(
            stem=question.stem, options=options, kind=kind, candidates=candidates, assignments=judged
        )
        assignments = validated_layout_assignments(primary, candidates, assignments)
        for candidate in candidates:
            if not isinstance(candidate, dict) or candidate.get("label") is None:
                continue
            label = str(candidate["label"])
            if assignments.get(label) in OPTION_SLOTS:
                continue
            c_key = candidate_key(candidate)
            l_key = legacy_candidate_key(candidate)
            if c_key in ink_excluded or l_key in ink_excluded:
                assignments[label] = "none"
        assignments.update(dict.fromkeys(ignored_labels, "none"))
        review_figures = repaired_automatic_figures(
            figures=base_figures, candidates=candidates, assignments=assignments
        )
        missing_option_slots = missing_choice_figure_slots(
            kind=kind,
            options=options,
            figures=review_figures,
            readings=readings,
            start_source=str(getattr(question, "start_source", "") or ""),
        )
        described_slots = {slot for reading in readings for slot in (reading.get("figure_descriptions") or [])}
        trusted_single = is_verified_single_image_printed(
            review_figures,
            ink_audit,
            start_source=str(getattr(question, "start_source", "") or ""),
            flags=getattr(question, "flags", None) or (),
        )
        derived = automatic_review(
            stem=question.stem,
            options=options,
            candidate_labels={
                str(candidate.get("label"))
                for candidate in candidates
                if isinstance(candidate, dict) and candidate.get("label") is not None
            },
            assignments=assignments,
            figures=review_figures,
            reader_missing=bool(primary.get("missing_figure") or missing_option_slots),
            described_slots=described_slots | missing_option_slots,
            own_number=getattr(question, "number", None),
            trusted_single_image_printed=trusted_single,
        )
    else:
        # If the original raw reads have already been compacted away, retain
        # only concrete safety evidence that cannot be reconstructed from the
        # final boxes (for example, the names of still-unbound option images).
        # The cue decision itself is always rerun under the current policy.
        trusted_single = is_verified_single_image_printed(
            current_figures,
            ink_audit,
            start_source=str(getattr(question, "start_source", "") or ""),
            flags=getattr(question, "flags", None) or (),
        )
        derived = recheck_automatic_review(
            stem=getattr(question, "stem", ""),
            options=getattr(question, "options", None),
            figures=current_figures,
            previous=stored if stored.get("source") in {None, "automatic"} else {},
            trusted_single_image_printed=trusted_single,
        )

    derived.update(_validated_layout_diagnostics(primary, candidates, stored))
    if ink_audit:
        derived["ink_audit"] = deepcopy(ink_audit)
    if restored_keys:
        derived["restored_candidates"] = restored_keys
    if (
        stored.get("source") == "automatic"
        and stored.get("status") in VALID_STATUSES
        and stored.get("policy_version") == FIGURE_REVIEW_POLICY_VERSION
        and stored.get("input_hash") == derived.get("input_hash")
        and all(
            stored.get(key) == derived.get(key)
            for key in ("assignment_evidence", "assignment_conflicts", "ink_audit", "restored_candidates")
        )
    ):
        return stored

    # Very old data and a few defensive call sites can contain a blocking
    # review after all raw reader/candidate evidence has already been removed.
    # Recompute first, but retain that block conservatively when there is truly
    # nothing left from which it can be disproved.  Real cue-rule upgrades have
    # text and/or figure evidence, so they take the freshly derived path above.
    has_reconstructible_evidence = bool(
        any(readings)
        or candidates
        or current_figures
        or cue_matches(getattr(question, "stem", ""), getattr(question, "options", None))
    )
    if (
        not has_reconstructible_evidence
        and stored.get("status") in BLOCKING_STATUSES
        and stored.get("source") in {None, "automatic"}
    ):
        preserved = {**stored}
        preserved.pop("confirmed_at", None)
        preserved.pop("previous_figures", None)
        return _apply_automatic_upgrade_in_memory(
            question, _versioned_automatic_review(preserved, input_hash=derived["input_hash"])
        )

    return _apply_automatic_upgrade_in_memory(question, derived)


def persist_automatic_review_upgrades(questions) -> dict[str, int]:
    """Persist current local policy results for an explicit question iterable.

    The helper performs no recognition and intentionally has no paper-wide
    discovery of its own: callers must pass the exact active queryset they
    mean to refresh, preferably inside their own transaction.  Human reviews,
    manual figures, and non-review workflow states are skipped.  Existing
    non-figure flags survive because ``stored_or_derived_review`` removes only
    flags owned by this module before deriving green/yellow state.
    """

    stats = {"seen": 0, "updated": 0, "unchanged": 0, "human_skipped": 0, "state_skipped": 0}
    iterator = questions.iterator() if hasattr(questions, "iterator") else iter(questions)
    for question in iterator:
        stats["seen"] += 1
        stored = getattr(question, "figure_review", None)
        stored = stored if isinstance(stored, dict) else {}
        if stored.get("source") == "human" or any(
            isinstance(item, dict) and item.get("source") == "manual"
            for item in (getattr(question, "figures", None) or [])
        ):
            stats["human_skipped"] += 1
            continue
        if str(getattr(question, "state", "") or "") not in {"green", "yellow"}:
            stats["state_skipped"] += 1
            continue
        if (
            stored.get("source") == "automatic"
            and "figure_job_pending" in (stored.get("signals") or [])
            and _has_active_figure_job(question)
        ):
            stats["unchanged"] += 1
            continue

        before_review = deepcopy(stored)
        before_flags = deepcopy(getattr(question, "flags", None) or [])
        before_state = getattr(question, "state", None)
        before_figures = deepcopy(getattr(question, "figures", None) or [])
        candidates = list(getattr(question, "figure_candidates", None) or [])
        readings = [
            value
            for value in (
                getattr(question, "read_a", None),
                getattr(question, "read_b", None),
                getattr(question, "read_c", None),
            )
            if isinstance(value, dict)
        ]
        primary = next((value for value in readings if "stem" in value or "figures" in value), {})
        kind = str(primary.get("type") or getattr(question, "question_type", "unknown") or "unknown")
        assignments = resolve_automatic_figure_assignments(
            stem=str(getattr(question, "stem", "") or ""),
            options=getattr(question, "options", None) or {},
            kind=kind,
            candidates=candidates,
            assignments={**(primary.get("figures_followup") or {}), **(primary.get("figures") or {})}
            if isinstance(primary.get("figures_followup"), dict)
            else (primary.get("figures") or {}),
        )
        assignments = validated_layout_assignments(primary, candidates, assignments)
        ink_audit = stored.get("ink_audit") if isinstance(stored.get("ink_audit"), dict) else None
        raw_restored = stored.get("restored_candidates", [])
        restored_keys = (
            [canonical_candidate_key(value) for value in raw_restored if isinstance(value, str) and value]
            if isinstance(raw_restored, list)
            else []
        )
        ink_excluded = figure_ink.excluded_keys(ink_audit, restored=restored_keys)
        for candidate in candidates:
            if not isinstance(candidate, dict) or candidate.get("label") is None:
                continue
            label = str(candidate["label"])
            if assignments.get(label) in OPTION_SLOTS:
                continue
            c_key = candidate_key(candidate)
            l_key = legacy_candidate_key(candidate)
            if c_key in ink_excluded or l_key in ink_excluded:
                assignments[label] = "none"
        raw_ignored = stored.get("ignored_candidates", [])
        ignored_keys = set(raw_ignored) if isinstance(raw_ignored, list) else set()
        assignments.update(
            {
                str(candidate.get("label")): "none"
                for candidate in candidates
                if isinstance(candidate, dict)
                and candidate.get("label") is not None
                and candidate_key(candidate) in ignored_keys
            }
        )
        clean_before = [
            fig
            for fig in before_figures
            if not (
                isinstance(fig, dict)
                and fig.get("source") in {"auto", "mineru_parallel"}
                and fig.get("slot") not in OPTION_SLOTS
                and (candidate_key(fig) in ink_excluded or legacy_candidate_key(fig) in ink_excluded)
            )
        ]
        repaired_figures = repaired_automatic_figures(
            figures=clean_before, candidates=candidates, assignments=assignments
        )
        if repaired_figures != before_figures:
            question.figures = repaired_figures
        review = stored_or_derived_review(question)
        if review.get("source") != "automatic":
            stats["human_skipped"] += 1
            continue

        changed_fields: list[str] = []
        if getattr(question, "figure_review", None) != before_review:
            changed_fields.append("figure_review")
        if hasattr(question, "flags") and (getattr(question, "flags", None) or []) != before_flags:
            changed_fields.append("flags")
        if hasattr(question, "state") and getattr(question, "state", None) != before_state:
            changed_fields.append("state")
        if hasattr(question, "figures") and (getattr(question, "figures", None) or []) != before_figures:
            changed_fields.append("figures")
        if not changed_fields:
            stats["unchanged"] += 1
            continue
        question.save(update_fields=changed_fields)
        stats["updated"] += 1
    return stats


def blocks_approval(review: dict | None) -> bool:
    return isinstance(review, dict) and review.get("status") in BLOCKING_STATUSES


def blocking_message(review: dict | None) -> str:
    if isinstance(review, dict) and review.get("reason"):
        return str(review["reason"])
    return "配图状态还需要确认"


# Questions to a person about figures another step placed on this card.  A
# person's own figure decision (pick figures, or confirm there is none)
# answers them; the automatic check never does.
FLAG_ROW_FIGURE = "几道题的配图印在同一行，已按从左到右的顺序分配，请核对图与题是否对应"
FLAG_FOREIGN_FIGURE = "别的题识读时认为有一张图属于本题，已加上，请确认是否需要"
FLAG_FIGURE_CLAIM_CONFLICT = "同一原卷配图被多道题或多个选项认领，请核对归属或确认共用关系"
FLAG_SHARED_FIGURE = "原卷注明多道题共用配图，已补入对应题卡，请核对共用范围"
FLAG_OPTION_ASSIGNMENT_CONFLICT = "印刷选项标签与识读的配图归属不一致，请核对对应选项"
FLAG_WITHDRAWN_FIGURE = "自动撤下了疑似手写的配图（整幅没有一笔印刷内容）；若原卷确实印了这张图，请点“配图”框回来"
FLAG_DOUBTFUL_FIGURE = "这张配图整幅没有一笔印刷内容，像是学生写上去的；请确认要不要删掉"
FLAG_UNCERTAIN_FIGURE_INK = "有配图来源不太确定（难以区分印刷还是手写），请对照原卷核对"
FLAG_AUTO_EXCLUDED_HANDWRITTEN = "已自动过滤疑似手写草稿的候选图；若原卷确有此图，可在配图记录中一键恢复"
FLAG_SLOTTED_NON_CHOICE = (
    "这不是选择题，但有配图被分到 A/B/C/D 选项里，成品卷上会凭空印出这些字母；"
    "请把这些图改挂到题干下，或把本题改成选择题"
)
DECISION_FLAGS = frozenset(
    {
        FLAG_ROW_FIGURE,
        FLAG_FOREIGN_FIGURE,
        FLAG_FIGURE_CLAIM_CONFLICT,
        FLAG_SHARED_FIGURE,
        FLAG_OPTION_ASSIGNMENT_CONFLICT,
        FLAG_WITHDRAWN_FIGURE,
        FLAG_DOUBTFUL_FIGURE,
        FLAG_UNCERTAIN_FIGURE_INK,
        FLAG_AUTO_EXCLUDED_HANDWRITTEN,
    }
)


def figure_flag(flag: str) -> bool:
    # A null in the flags column used to raise here ("argument of type 'NoneType'
    # is not iterable").  Every caller iterates a whole card's flags, so one bad
    # row stopped the card instead of just its flag.
    if not isinstance(flag, str):
        return False
    return (
        flag in {FLAG_NO_FIGURE, LEGACY_FLAG_NO_FIGURE, FLAG_UNFOUND_FIGURE, FLAG_UNCUED_FIGURE} or "选项是图" in flag
    )
