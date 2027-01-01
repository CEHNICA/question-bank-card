"""题型：唯一的一份题型表、题型词表，以及“题型未定”的提醒和兜底判断。

题型以前在三处各写一份（读题、切题、网页），词表也不一样：读题只认
“单选/多选/选择/填空/解答”，切题还认“计算/证明/简答/应用”。模型写了
“计算题”，读题这边就落成“未定”，题卡照样是绿卡，一键通过后带着
“题型待核对”进了题库，而题库页又改不了题型。

这里集中三件事：
- 一份题型表（含 1.10 新增的判断题）和一份共用的词表；
- 兜底判断：只在证据很明确时补上题型（有 A–D 选项是选择题；没有选项、
  从 (1)(2) 起分小问的是解答题），其余仍是“未定”，交给人选；
- “题型未定”的提醒：题卡标黄，并且不能通过、不能入库，直到选好题型。
"""

from __future__ import annotations

import re

TYPE_LABELS = {
    "single_choice": "单选题",
    "multiple_choice": "多选题",
    "fill_blank": "填空题",
    "true_false": "判断题",
    "free_response": "解答题",
    "unknown": "题型未定",
}
TYPES = frozenset(TYPE_LABELS)
DECIDED_TYPES = frozenset(TYPES - {"unknown"})
CHOICE_TYPES = frozenset({"single_choice", "multiple_choice"})

# 词 → 题型。顺序有意义：“多项选择”要先于“选择”，“不定项”是多选。
# 读题模型写的【题型】、试卷上的大题标题（“三、解答题”）都用这一份。
TYPE_WORDS: tuple[tuple[str, str], ...] = (
    ("多选", "multiple_choice"),
    ("多项选择", "multiple_choice"),
    ("不定项", "multiple_choice"),
    ("单选", "single_choice"),
    ("单项选择", "single_choice"),
    ("选择", "single_choice"),
    ("填空", "fill_blank"),
    ("判断", "true_false"),
    ("解答", "free_response"),
    ("计算", "free_response"),
    ("证明", "free_response"),
    ("应用", "free_response"),
    ("简答", "free_response"),
    ("作图", "free_response"),
)

FLAG_TYPE_UNKNOWN = "题型没读出来，请在题卡上选一下题型（单选、多选、填空、判断或解答）"
FLAG_FILL_NO_SLOT = "题型标成填空题，但题干里没有可填的空格；请对照原卷选一下题型"
BLOCK_MESSAGE = "题型还没定，请先在题卡上选题型"
SECTION_CONFLICT_FLAG_RE = re.compile(r"^卷面的大题标题写着这一段是([^，]+)，卡上却是([^；]+)；请在题卡上选一下题型$")

# 小问标号只认行首的 (1)(2)…，“f(1)”“$x(2)$”不算。
_SUBQUESTION_LINE = re.compile(r"(?:^|\n)[ \t　]*[（(]\s*(\d{1,2})\s*[)）]")
_MULTIPLE_CUE = re.compile(r"多选|多项选择|不定项|有多项符合|多个选项")


def has_multiple_cue(text: str | None) -> bool:
    """题干/说明里出现多选线索（多选、不定项、多项符合…）时为真。"""
    return bool(_MULTIPLE_CUE.search(str(text or "")))


# 题干里“可填的位置”的全部真实写法。逐张看过 42 张候选之后补齐的：
#   * LaTeX 转义的下划线 `\_\_\_\_\_\_`（九上第3题 id=1168，真填空题）
#   * 空括号 `(  )` / `（　）`，半角空格也算（九上第2题 id=1312）
#   * 填空位画在图里或表里 —— 「填表」「填在…上」「填入」这些动词本身就是信号
#     （九上第1题 id=1293 填表、八下第19题 id=846 填在箭头上、九上第3题 id=1426）
# 表格里那两个竖线只认行内的：`\s` 会吃掉换行，普通管道表的每行都变成「空单元格」。
_BLANK_SLOT = re.compile(
    r"_{2,}|\\_+|＿+|[（(]\s*[）)]|　{2,}|\\underline|\\qquad"
    r"|□|口|【\s*】|填空|填写|填入|填表|填在|填出|填上|横线上|答案处"
    r"|括号内|\|[ \t]*\|"
)


def fill_blank_without_slot(kind: str | None, stem: str | None) -> bool:
    """题型是填空题，而题干里没有任何可填的位置。

    真实数据：教材里的计算/解答题被标成填空题，两本书共 37 张，逐张看过没有一张
    是真填空题（八下「化简 √36」「求它的边长」、九上「用计算器求下列各式的值」…
    都是解答题，30 张原本是绿卡零旗标）。成品卷按填空题排版时学生只写得出一个短
    答案，而这几道题要的是解题过程。

    卷面大题标题那一层的对照由 `_section_kind_conflict` 负责；教材卡没有大题标题，
    抓不到这一类，所以在这里补一条只看题干的判据。
    """
    return str(kind or "") == "fill_blank" and not _BLANK_SLOT.search(str(stem or ""))


# What a section heading says about every question in it.  “选择题” alone says
# nothing about one answer or several; the instruction under it does.
_SECTION_SINGLE = re.compile(r"只有一[项个]|单选题|单项选择")
# Not a bare “多选”: single-choice rules say “多选、错选、不选均不得分”.
_SECTION_MULTIPLE = re.compile(r"有多项符合|多选题|多项选择|不定项|部分选对|有多个选项")
# “第 1~8 题只有一项…，第 9~11 题有多项…”: the rule depends on the number, and
# a heading cut short (headings are kept to 80 characters) may show one half.
_SECTION_NUMBER_RANGE = re.compile(r"第\s*\$?\s*\d|\d+\s*\$?\s*(?:[~～—–-]|\\sim|至|到)\s*\$?\s*\d+\s*\$?\s*题")


def section_kind(text: str | None) -> str:
    """single_choice / multiple_choice when a heading fixes it unambiguously, else unknown.

    “二、选择题：…在每小题给出的选项中，有多项符合题目要求…” is multiple
    choice although its name is only “选择题”.  A heading that mentions both,
    or ties the rule to question numbers, fixes nothing.
    """
    value = str(text or "")
    if _SECTION_NUMBER_RANGE.search(value):
        return "unknown"
    single, multiple = bool(_SECTION_SINGLE.search(value)), bool(_SECTION_MULTIPLE.search(value))
    if multiple and not single:
        return "multiple_choice"
    if single and not multiple:
        return "single_choice"
    return "unknown"


def with_section(kind: str | None, section: str | None) -> str:
    """A choice question's type as its section heading states it.

    Readers judge single or multiple from one question and often say 单选 for
    every choice question; the printed instruction of the section is the
    better evidence.  Only choice types move; a section never turns a fill-in
    or free-response reading into a choice question.
    """
    current = str(kind or "unknown")
    fixed = section_kind(section)
    if fixed != "unknown" and current in CHOICE_TYPES:
        return fixed
    return current


def label(kind: str | None) -> str:
    return TYPE_LABELS.get(str(kind or "unknown"), str(kind or ""))


def from_words(text: str | None) -> str:
    """The type a printed or written name means (“解答题”“计算”“（多选）”), or unknown."""
    value = str(text or "")
    for word, kind in TYPE_WORDS:
        if word in value:
            return kind
    return "unknown"


def decided(kind: str | None) -> bool:
    return str(kind or "") in DECIDED_TYPES


def consensus(kinds) -> str:
    """The type every reading that named one agrees on; unknown when none or they differ.

    An arbiter's output has no 【题型】: when its text wins, the readers'
    shared type is still known and must not be thrown away.
    """
    named = {str(kind) for kind in kinds if decided(kind)}
    return named.pop() if len(named) == 1 else "unknown"


def subquestion_labels(stem: str | None) -> list[int]:
    """Sub-question numbers printed at the start of a line, in order: [1, 2, 3]."""
    return [int(value) for value in _SUBQUESTION_LINE.findall(str(stem or ""))]


def subquestion_count(stem: str | None) -> int:
    """How many sub-questions (1)(2)… the stem has, counted only when they run 1, 2, 3…"""
    labels = subquestion_labels(stem)
    count = 0
    for value in labels:
        if value == count + 1:
            count = value
    return count if count >= 2 else 0


def infer(kind: str | None, stem: str | None, options: dict | None) -> str:
    """Fill in an undecided type only where the text leaves no doubt.

    * printed options A–D → a choice question (multiple when the stem says so);
    * no options and sub-questions that start at (1), (2) → free response.

    Anything else stays unknown and is flagged for a person.  A decided type
    is never changed here.
    """
    current = str(kind or "unknown")
    if decided(current):
        return current
    text = str(stem or "")
    if any(str(value or "").strip() for value in (options or {}).values()):
        return "multiple_choice" if _MULTIPLE_CUE.search(text) else "single_choice"
    if subquestion_count(text) >= 2:
        return "free_response"
    return "unknown"


def with_flag(flags, kind: str | None) -> list[str]:
    """Flags with the “题型没读出来” reminder present exactly when the type is undecided."""
    kept = [flag for flag in (flags or []) if flag != FLAG_TYPE_UNKNOWN]
    if not decided(kind):
        kept.append(FLAG_TYPE_UNKNOWN)
    return kept


def resolved_flags(flags, kind: str | None, *, confirmed: bool = False) -> list[str]:
    """Return flags after applying a question type decision or explicit confirmation.

    - Always syncs ``FLAG_TYPE_UNKNOWN`` with ``decided(kind)``;
    - Drops ``FLAG_FILL_NO_SLOT`` when the card is no longer ``fill_blank``, or when a person
      explicitly confirmed/locked ``fill_blank``;
    - Drops section-heading kind conflict notices when a person explicitly chose/confirmed the
      type, or when ``kind`` now matches the printed heading type.
    """
    current = str(kind or "unknown")
    current_label = label(current)
    kept: list[str] = []
    for flag in with_flag(flags, current):
        text = str(flag or "")
        if text == FLAG_FILL_NO_SLOT and (confirmed or current != "fill_blank"):
            continue
        match = SECTION_CONFLICT_FLAG_RE.match(text)
        if match and (confirmed or (decided(current) and match.group(1) == current_label)):
            continue
        kept.append(flag)
    return kept


def sync(flags, state: str, kind: str | None, *, confirmed: bool = False) -> tuple[list[str], str]:
    """Flags and state after adding/removing type reminders on a readable card.

    Only a change of the reminders themselves moves the state, so a card's other
    flags keep deciding its colour exactly as before.
    """
    current = list(flags or [])
    if state not in {"green", "yellow"}:
        return current, state
    updated = resolved_flags(current, kind, confirmed=confirmed)
    if updated == current:
        return current, state
    return updated, "yellow" if updated else "green"
