#!/usr/bin/env python
"""题面 LaTeX 自检：分隔符配对 + 环境配对 + 结构违规。

规则与题有据前端 `frontend/qb-render.js` 的 `EXPLICIT_MATH` 保持一致：
  独立公式 $$…$$ / \\[…\\]
  行内公式 $…$ / \\(…\\)

在配对之外，另查录题口径上的几类问题：
  * 多行环境（cases/array/matrix…）塞进行内公式；
  * 环境写在数学块之外；
  * 同一行挤了多个行内公式；
  * 用了题有据内置 KaTeX 不支持的环境名。

用法：
  python check_latex_stem.py --file "<题面文件>"
  python check_latex_stem.py --text "解下列方程组：$$\\begin{cases}x+y=3 \\\\ x-y=1\\end{cases}$$"
  python check_latex_stem.py --file "<题面文件>" --strict        # 有警告也返回 1
  python check_latex_stem.py --file "<题面文件>" --katex "<katex.min.js 路径>"

退出码：0 = 通过（可能有警告）；1 = 有错误，或 --strict 下有警告；2 = 用法/读取失败。
"""
from __future__ import annotations

import argparse
import json
import re
import subprocess
import sys
import tempfile
from pathlib import Path

# 题有据内置 KaTeX 支持的环境（frontend/vendor/katex 实际可用的）
SUPPORTED_ENVS = {
    "cases", "dcases", "rcases", "array", "darray", "subarray",
    "matrix", "pmatrix", "bmatrix", "Bmatrix", "vmatrix", "Vmatrix", "smallmatrix",
    "aligned", "gathered", "align", "alignat", "gather", "split", "equation",
    "CD",
}

ENV_NAME_RE = re.compile(r"\\(begin|end)\{([A-Za-z*]+)\}")
# 漏写反斜杠的环境命令：begin{cases} / end{cases}
BARE_ENV_RE = re.compile(r"(?<!\\)\b(begin|end)\{([A-Za-z*]+)\}")
QUESTION_ID_RE = re.compile(r"(?:第\s*(\d+)\s*题)|(?:Q-[0-9a-fA-F]{6,12})")


class Problem:
    __slots__ = ("severity", "line", "message")

    def __init__(self, severity: str, line: int, message: str):
        self.severity = severity
        self.line = line
        self.message = message

    def __str__(self) -> str:
        return f"{self.severity} 第 {self.line} 行：{self.message}"


def line_of(text: str, pos: int) -> int:
    """字符偏移 -> 1 起始的行号。"""
    return text.count("\n", 0, pos) + 1


def scan_math(text: str):
    """扫出所有数学块与未闭合的分隔符。

    返回 (segments, problems)：
      segment = dict(start, end, kind, display, body)
      kind: "$$" | "$" | "\\(" | "\\["
    """
    segments = []
    problems = []
    i = 0
    n = len(text)
    while i < n:
        ch = text[i]
        if ch == "\\" and i + 1 < n and text[i + 1] in "$":
            i += 2  # 转义美元号，不是分隔符
            continue
        if text.startswith("$$", i):
            close = text.find("$$", i + 2)
            if close == -1:
                problems.append(Problem("错误", line_of(text, i), "独立公式 $$ 未闭合"))
                end = text.find("\n", i)
                end = len(text) if end == -1 else end
                segments.append(
                    {
                        "start": i,
                        "end": end,
                        "kind": "$$",
                        "display": True,
                        "body": text[i + 2 : end],
                        "unclosed": True,
                    }
                )
                i = end
                continue
            segments.append({"start": i, "end": close + 2, "kind": "$$", "display": True, "body": text[i + 2 : close]})
            i = close + 2
            continue
        if text.startswith("\\[", i):
            close = text.find("\\]", i + 2)
            if close == -1:
                problems.append(Problem("错误", line_of(text, i), "独立公式 \\[ 未闭合"))
                i = text.find("\n", i)
                if i == -1:
                    break
                continue
            segments.append({"start": i, "end": close + 2, "kind": "\\[", "display": True, "body": text[i + 2 : close]})
            i = close + 2
            continue
        if text.startswith("\\(", i):
            close = text.find("\\)", i + 2)
            if close == -1:
                problems.append(Problem("错误", line_of(text, i), "行内公式 \\( 未闭合"))
                i = text.find("\n", i)
                if i == -1:
                    break
                continue
            segments.append(
                {"start": i, "end": close + 2, "kind": "\\(", "display": False, "body": text[i + 2 : close]}
            )
            i = close + 2
            continue
        if ch == "$":
            close = text.find("$", i + 1)
            if close == -1 or "\n" in text[i + 1 : close]:
                problems.append(Problem("错误", line_of(text, i), "行内公式 $ 未闭合"))
                end = text.find("\n", i)
                end = len(text) if end == -1 else end
                segments.append(
                    {
                        "start": i,
                        "end": end,
                        "kind": "$",
                        "display": False,
                        "body": text[i + 1 : end],
                        "unclosed": True,
                    }
                )
                i = end
                continue
            segments.append({"start": i, "end": close + 1, "kind": "$", "display": False, "body": text[i + 1 : close]})
            i = close + 1
            continue
        i += 1
    return segments, problems


def check(text: str, source: str = "") -> list[Problem]:
    problems: list[Problem] = []
    segments, seg_problems = scan_math(text)
    problems.extend(seg_problems)

    # 1) 环境配对（按栈）
    stack: list[tuple[str, int]] = []
    for match in ENV_NAME_RE.finditer(text):
        kind, name = match.group(1), match.group(2)
        line = line_of(text, match.start())
        if kind == "begin":
            stack.append((name, line))
        else:
            if not stack:
                problems.append(Problem("错误", line, f"\\end{{{name}}} 没有对应的 \\begin"))
            else:
                begin_name, begin_line = stack.pop()
                if begin_name != name:
                    problems.append(Problem(
                        "错误", line,
                        f"\\end{{{name}}} 与第 {begin_line} 行 \\begin{{{begin_name}}} 不配对"))
    for name, begin_line in stack:
        problems.append(Problem("错误", begin_line, f"\\begin{{{name}}} 没有对应的 \\end"))

    # 1b) 漏写反斜杠的环境命令（begin{cases}）
    for match in BARE_ENV_RE.finditer(text):
        problems.append(Problem("错误", line_of(text, match.start()),
                                f"{match.group(1)}{{{match.group(2)}}} 漏了开头的反斜杠，"
                                f"应写成 \\{match.group(1)}{{{match.group(2)}}}"))

    # 2) 环境必须在数学块里，且多行环境不能塞进行内公式
    for match in ENV_NAME_RE.finditer(text):
        line = line_of(text, match.start())
        name = match.group(2)
        owner = None
        for seg in segments:
            if seg["start"] <= match.start() < seg["end"]:
                owner = seg
                break
        if owner is None:
            problems.append(Problem("错误", line,
                                    f"\\{match.group(1)}{{{name}}} 写在数学块之外，"
                                    f"请放进 $$…$$ 或 \\[…\\] 里"))
        elif not owner["display"]:
            problems.append(Problem("错误", line,
                                    f"\\{match.group(1)}{{{name}}} 放在行内公式 "
                                    f"{owner['kind']}…{owner['kind']} 里，"
                                    f"多行环境请改用 $$…$$"))
        if name not in SUPPORTED_ENVS:
            problems.append(Problem("警告", line,
                                    f"环境 {name} 不在题有据内置 KaTeX 支持清单里，"
                                    f"可能渲染不出来"))

    # 3) 同一行挤了多个行内公式
    inline_per_line: dict[int, list[str]] = {}
    for seg in segments:
        if seg["display"]:
            continue
        inline_per_line.setdefault(line_of(text, seg["start"]), []).append(seg["kind"])
    for line, kinds in sorted(inline_per_line.items()):
        if len(kinds) >= 3:
            problems.append(Problem("警告", line,
                                    f"同一行有 {len(kinds)} 个行内公式（{'、'.join(kinds)}），"
                                    f"版面容易挤，酌情合并或改独立公式"))

    # 4) 行内公式内含换行
    for seg in segments:
        if not seg["display"] and "\n" in seg["body"]:
            problems.append(Problem("错误", line_of(text, seg["start"]),
                                    "行内公式内部含换行"))
    return problems


def question_ids(text: str) -> list[tuple[int, str]]:
    """返回 [(行号, 题号文本)]，用于给报错定位到题号。"""
    found = []
    for match in QUESTION_ID_RE.finditer(text):
        if match.group(1):
            found.append((line_of(text, match.start()), f"第{match.group(1)}题"))
        else:
            found.append((line_of(text, match.start()), match.group(0)))
    return found


def nearest_id(ids: list[tuple[int, str]], line: int) -> str:
    best = ""
    best_line = -1
    for id_line, ident in ids:
        if id_line <= line and id_line > best_line:
            best_line, best = id_line, ident
    return best


def katex_check(text: str, katex_js: str, node: str = "node") -> list[Problem]:
    """用题有据自带的 KaTeX 离线渲染每个数学块，渲染失败的算错误。"""
    segments, _ = scan_math(text)
    if not segments:
        return []
    harness = """
const path = require('path');
const katex = require(process.argv[2]);
const items = JSON.parse(process.argv[3]);
const out = [];
for (const it of items) {
  try {
    katex.renderToString(it.latex, {displayMode: it.display, throwOnError: true,
      strict: 'ignore', trust: false, maxSize: 10, maxExpand: 1000});
    out.push({index: it.index, ok: true});
  } catch (e) {
    out.push({index: it.index, ok: false, error: String(e.message || e)});
  }
}
process.stdout.write(JSON.stringify(out));
"""
    items = [{"index": idx, "latex": seg["body"], "display": bool(seg["display"])}
             for idx, seg in enumerate(segments)]
    with tempfile.TemporaryDirectory() as tmp:
        script = Path(tmp) / "katex_probe.cjs"
        script.write_text(harness, encoding="utf-8")
        try:
            proc = subprocess.run(
                [node, str(script), str(Path(katex_js).resolve()), json.dumps(items)],
                capture_output=True, text=True, encoding="utf-8", timeout=120)
        except (OSError, subprocess.SubprocessError) as error:
            return [Problem("警告", 1, f"无法调用 KaTeX 校验（{error}）")]
        if proc.returncode != 0:
            return [Problem("警告", 1, f"KaTeX 校验脚本执行失败：{proc.stderr.strip()[:300]}")]
        try:
            results = json.loads(proc.stdout)
        except json.JSONDecodeError:
            return [Problem("警告", 1, "KaTeX 校验脚本输出无法解析")]
    problems = []
    for item in results:
        if item.get("ok"):
            continue
        seg = segments[item["index"]]
        problems.append(Problem("错误", line_of(text, seg["start"]),
                                f"KaTeX 渲染失败：{item.get('error', '未知错误')}"))
    return problems


def read_text(args) -> tuple[str, str]:
    if args.text is not None:
        return args.text, "<命令行文本>"
    path = Path(args.file)
    try:
        return path.read_text(encoding="utf-8"), str(path)
    except OSError as error:
        raise SystemExit(f"读取失败：{error}") from error


def main() -> int:
    ap = argparse.ArgumentParser(description="题面 LaTeX 校验器")
    ap.add_argument("--file", help="题面文件（UTF-8）")
    ap.add_argument("--text", help="直接给出题面文本")
    ap.add_argument("--strict", action="store_true", help="有警告也返回退出码 1")
    ap.add_argument("--katex", help="题有据内置 katex.min.js 路径，做离线渲染校验")
    args = ap.parse_args()

    if bool(args.file) == bool(args.text):
        ap.error("必须且只能给 --file 或 --text 其中之一")

    text, source = read_text(args)
    problems = check(text, source)
    if args.katex:
        problems.extend(katex_check(text, args.katex))

    ids = question_ids(text)
    errors = [p for p in problems if p.severity == "错误"]
    warns = [p for p in problems if p.severity == "警告"]

    print(f"来源：{source}")
    if ids:
        print("题号：" + "、".join(f"{ident}（第{line}行）" for line, ident in ids[:20]))
    if not problems:
        print("OK：未发现分隔符、环境配对或结构问题")
        return 0

    for problem in sorted(problems, key=lambda p: (p.line, p.severity)):
        ident = nearest_id(ids, problem.line)
        suffix = f"　题号 {ident}" if ident else ""
        print(f"{problem.severity} 第 {problem.line} 行：{problem.message}{suffix}")

    print(f"合计：错误 {len(errors)} 条，警告 {len(warns)} 条")
    if errors:
        return 1
    return 1 if (args.strict and warns) else 0


if __name__ == "__main__":
    sys.exit(main())
