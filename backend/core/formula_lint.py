"""Pure-Python formula, table, and mojibake lint helpers for question text.

Detects the classes of rendering bugs found in real textbook/workbook audits
(#153): nested ``$`` inside ``$$...$$``, unescaped special characters inside
``\\text{...}``, unmatched ``$`` delimiters, unbalanced LaTeX environments,
bare Unicode math symbols inside math mode, bordered ``\\begin{array}{|...|}``
tables, replacement/control/zero-width characters, and empty stems.
"""

from __future__ import annotations

import re
from typing import Any

MATH_UNICODE_TO_LATEX: dict[str, str] = {
    "∥": r"\parallel",
    "⊥": r"\perp",
    "∠": r"\angle",
    "≤": r"\leq",
    "≥": r"\geq",
    "≠": r"\neq",
    "≈": r"\approx",
    "≡": r"\equiv",
    "≌": r"\cong",
    "∽": r"\sim",
    "△": r"\triangle",
    "∵": r"\because",
    "∴": r"\therefore",
}

_MATH_UNICODE_RE = re.compile("[" + "".join(MATH_UNICODE_TO_LATEX.keys()) + "]")
_ZERO_WIDTH_RE = re.compile(r"[\u200b-\u200f\u202a-\u202e\ufeff]")
_CONTROL_CHAR_RE = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]")
_MOJIBAKE_RE = re.compile(r"(?:Ã©|â€™|â€œ|â€\x9d|ï¼|æ\x88|ç\x9a|锟斤拷|烫烫烫)")
_BORDERED_ARRAY_RE = re.compile(r"\\begin\{array\}\s*(?:\[[^\]]*\])?\s*\{([^}]*\|[^}]*)\}([\s\S]*?)\\end\{array\}")
_BEGIN_ENV_RE = re.compile(r"\\begin\{([A-Za-z*]+)\}")
_END_ENV_RE = re.compile(r"\\end\{([A-Za-z*]+)\}")
_TEXT_CMD_RE = re.compile(r"\\text\s*\{")


def _is_escaped(text: str, idx: int) -> bool:
    slashes = 0
    pos = idx - 1
    while pos >= 0 and text[pos] == "\\":
        slashes += 1
        pos -= 1
    return (slashes % 2) == 1


def split_math_segments(text: str) -> tuple[list[tuple[bool, str, str]], bool]:
    """Split ``text`` into ``(is_math, delim, content)`` tuples.

    Returns ``(segments, has_unmatched_dollar)``.  Recognizes ``$$...$$``,
    ``\\[...\\]``, ``\\(...\\)``, and ``$...$`` while honoring backslash escapes.
    """
    src = str(text or "")
    segments: list[tuple[bool, str, str]] = []
    plain_start = 0
    i = 0
    n = len(src)
    unmatched_dollar = False

    def flush_plain(end: int) -> None:
        if end > plain_start:
            segments.append((False, "", src[plain_start:end]))

    while i < n:
        ch = src[i]
        if ch == "$" and not _is_escaped(src, i):
            if i + 1 < n and src[i + 1] == "$":
                j = i + 2
                found = -1
                while j < n - 1:
                    if src[j] == "$" and src[j + 1] == "$" and not _is_escaped(src, j):
                        found = j
                        break
                    j += 1
                if found != -1:
                    flush_plain(i)
                    segments.append((True, "$$", src[i + 2 : found]))
                    i = found + 2
                    plain_start = i
                    continue
                unmatched_dollar = True
                i += 2
                continue
            j = i + 1
            found = -1
            while j < n:
                if src[j] == "$" and not _is_escaped(src, j):
                    found = j
                    break
                j += 1
            if found != -1:
                flush_plain(i)
                segments.append((True, "$", src[i + 1 : found]))
                i = found + 1
                plain_start = i
                continue
            unmatched_dollar = True
            i += 1
            continue
        if ch == "\\" and not _is_escaped(src, i) and i + 1 < n and src[i + 1] in ("[", "("):
            close = r"\]" if src[i + 1] == "[" else r"\)"
            delim = src[i : i + 2]
            j = i + 2
            found = -1
            while j < n - 1:
                if src[j : j + 2] == close and not _is_escaped(src, j):
                    found = j
                    break
                j += 1
            if found != -1:
                flush_plain(i)
                segments.append((True, delim, src[i + 2 : found]))
                i = found + 2
                plain_start = i
                continue
        i += 1
    flush_plain(n)
    return segments, unmatched_dollar


def normalize_math_unicode_in_math(expr: str) -> str:
    """Replace bare Unicode math symbols inside a LaTeX math expression."""

    def _repl(match: re.Match[str]) -> str:
        cmd = MATH_UNICODE_TO_LATEX[match.group(0)]
        end = match.end()
        if end < len(expr) and expr[end].isascii() and expr[end].isalpha():
            return cmd + " "
        return cmd

    return _MATH_UNICODE_RE.sub(_repl, expr)


def normalize_math_unicode_text(text: str) -> str:
    """Normalize bare Unicode math symbols without introducing nested ``$``."""
    segments, _ = split_math_segments(text)
    out: list[str] = []
    for is_math, delim, content in segments:
        if is_math:
            close = {"$$": "$$", "$": "$", r"\[": r"\]", r"\(": r"\)"}[delim]
            out.append(delim + normalize_math_unicode_in_math(content) + close)
        else:
            out.append(_MATH_UNICODE_RE.sub(lambda m: f"${MATH_UNICODE_TO_LATEX[m.group(0)]}$", content))
    return "".join(out)


def _iter_text_brace_bodies(expr: str) -> list[tuple[int, str]]:
    """Return ``(start_offset, body)`` for each ``\\text{...}`` inside ``expr``."""
    found: list[tuple[int, str]] = []
    for match in _TEXT_CMD_RE.finditer(expr):
        depth = 1
        pos = match.end()
        while pos < len(expr) and depth > 0:
            c = expr[pos]
            if c == "{" and not _is_escaped(expr, pos):
                depth += 1
            elif c == "}" and not _is_escaped(expr, pos):
                depth -= 1
            pos += 1
        if depth == 0:
            found.append((match.start(), expr[match.end() : pos - 1]))
    return found


def _has_unescaped_text_special(body: str) -> list[str]:
    bad: list[str] = []
    for idx, ch in enumerate(body):
        if ch in {"_", "^", "%", "#", "&"} and not _is_escaped(body, idx):
            if ch not in bad:
                bad.append(ch)
    return bad


def convert_bordered_array_to_markdown(text: str) -> str:
    """Convert simple bordered ``\\begin{array}{|c|c|}`` blocks to Markdown pipe tables.

    Strips redundant outer ``$$...$$`` wrappers and preserves inner cell ``$...$``
    while escaping unescaped ``|`` outside math mode.
    """
    src = str(text or "")
    pattern = re.compile(
        r"(?:\$\$\s*)?\\begin\{array\}\s*(?:\[[^\]]*\])?\s*\{([^}]*\|[^}]*)\}([\s\S]*?)\\end\{array\}(?:\s*\$\$)?"
    )

    def _replace(match: re.Match[str]) -> str:
        body = match.group(2)
        if r"\multicolumn" in body or r"\multirow" in body:
            return match.group(0)
        raw_rows = re.split(r"\\\\", body)
        rows: list[list[str]] = []
        for raw in raw_rows:
            cleaned = re.sub(r"\\hline\b", "", raw).strip()
            if not cleaned:
                continue
            cells = _split_array_row(cleaned)
            if cells:
                rows.append([_escape_md_cell(c) for c in cells])
        if len(rows) < 1:
            return match.group(0)
        width = max(len(r) for r in rows)
        if width < 2:
            return match.group(0)
        lines: list[str] = []
        for idx, row in enumerate(rows):
            padded = row + [""] * (width - len(row))
            lines.append("| " + " | ".join(padded) + " |")
            if idx == 0:
                lines.append("|" + " --- |" * width)
        return "\n".join(lines)

    return pattern.sub(_replace, src)


def _split_array_row(row: str) -> list[str]:
    cells: list[str] = []
    cur: list[str] = []
    brace_depth = 0
    in_math = False
    i = 0
    while i < len(row):
        ch = row[i]
        if ch == "$" and not _is_escaped(row, i):
            in_math = not in_math
        elif not in_math:
            if ch == "{" and not _is_escaped(row, i):
                brace_depth += 1
            elif ch == "}" and not _is_escaped(row, i) and brace_depth > 0:
                brace_depth -= 1
            elif ch == "&" and brace_depth == 0 and not _is_escaped(row, i):
                cells.append("".join(cur).strip())
                cur = []
                i += 1
                continue
        cur.append(ch)
        i += 1
    cells.append("".join(cur).strip())
    return cells


def _escape_md_cell(cell: str) -> str:
    text = cell.replace("\n", " ").strip()
    if not text:
        return ""
    out: list[str] = []
    in_math = False
    for i, ch in enumerate(text):
        if ch == "$" and not _is_escaped(text, i):
            in_math = not in_math
            out.append(ch)
        elif ch == "|" and not in_math and not _is_escaped(text, i):
            out.append(r"\|")
        else:
            out.append(ch)
    return "".join(out)


def lint_text_field(text: str, *, field: str = "stem") -> list[dict[str, Any]]:
    """Return structured rendering/encoding warnings for a single text field."""
    src = str(text or "")
    if not src:
        return []
    issues: list[dict[str, Any]] = []

    if "\ufffd" in src:
        issues.append({"code": "mojibake_char", "field": field, "message": "包含 U+FFFD 替换字符（疑似编码损坏）"})
    if _CONTROL_CHAR_RE.search(src):
        issues.append({"code": "control_char", "field": field, "message": "包含不可见控制字符"})
    if _ZERO_WIDTH_RE.search(src):
        issues.append({"code": "zero_width_char", "field": field, "message": "包含零宽字符"})
    mojibake = _MOJIBAKE_RE.search(src)
    if mojibake:
        issues.append({"code": "mojibake_marker", "field": field, "message": f"包含疑似乱码片段：{mojibake.group(0)}"})

    segments, unmatched_dollar = split_math_segments(src)
    if unmatched_dollar:
        issues.append({"code": "unmatched_dollar", "field": field, "message": "存在未配对的 $ 公式定界符"})

    begin_counts: dict[str, int] = {}
    end_counts: dict[str, int] = {}
    for m in _BEGIN_ENV_RE.finditer(src):
        name = m.group(1)
        begin_counts[name] = begin_counts.get(name, 0) + 1
    for m in _END_ENV_RE.finditer(src):
        name = m.group(1)
        end_counts[name] = end_counts.get(name, 0) + 1
    for name in sorted(set(begin_counts) | set(end_counts)):
        if begin_counts.get(name, 0) != end_counts.get(name, 0):
            issues.append(
                {
                    "code": "unbalanced_env",
                    "field": field,
                    "message": f"LaTeX 环境 {name} 不配对（begin={begin_counts.get(name, 0)}, end={end_counts.get(name, 0)}）",
                }
            )

    if _BORDERED_ARRAY_RE.search(src):
        issues.append(
            {
                "code": "bordered_array_table",
                "field": field,
                "message": r"检测到带竖线边框的 \begin{array} 表格，建议改用 Markdown 管道表以避免单元格公式错误",
            }
        )

    for is_math, delim, expr in segments:
        if not is_math:
            continue
        if delim == "$$":
            for idx, ch in enumerate(expr):
                if ch == "$" and not _is_escaped(expr, idx):
                    issues.append(
                        {
                            "code": "nested_dollar_in_display",
                            "field": field,
                            "message": "显示公式 $$...$$ 内嵌套了未转义的 $",
                        }
                    )
                    break
        unicode_hit = _MATH_UNICODE_RE.search(expr)
        if unicode_hit:
            issues.append(
                {
                    "code": "unicode_in_math",
                    "field": field,
                    "message": f"数学环境内直接出现了 Unicode 数学符号（{unicode_hit.group(0)}），建议改为 LaTeX 命令",
                }
            )
        for _, body in _iter_text_brace_bodies(expr):
            bad_chars = _has_unescaped_text_special(body)
            if bad_chars:
                chars_str = " ".join(bad_chars)
                issues.append(
                    {
                        "code": "text_special_char",
                        "field": field,
                        "message": f"\\text{{...}} 内包含未转义特殊字符：{chars_str}",
                    }
                )
                break
    return issues


def lint_question_fields(
    *,
    stem: str = "",
    options: dict[str, Any] | None = None,
    answer: str = "",
    analysis: str = "",
    body_mode: str = "text",
    check_empty_answer: bool = False,
) -> list[dict[str, Any]]:
    """Run ``lint_text_field`` across stem, options, answer, and analysis."""
    issues: list[dict[str, Any]] = []
    if body_mode == "text" and not str(stem or "").strip():
        issues.append({"code": "empty_stem", "field": "stem", "message": "文字题题干为空"})
    issues.extend(lint_text_field(stem, field="stem"))
    for key, val in sorted((options or {}).items()):
        if isinstance(val, str) and val:
            issues.extend(lint_text_field(val, field=f"option_{key}"))
    if answer:
        issues.extend(lint_text_field(answer, field="answer"))
    elif check_empty_answer:
        issues.append({"code": "empty_answer", "field": "answer", "message": "答案为空"})
    if analysis:
        issues.extend(lint_text_field(analysis, field="analysis"))
    return issues
