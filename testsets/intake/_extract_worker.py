"""子进程 worker：提取单个 .docx 并把题卡摘要以 JSON 打到 stdout。

被 `run_real_docx.py` 用 subprocess 逐份调用——一份文档一个独立进程，
贴近真实入库（一份试卷一次 extract），避免同进程连续提取时的跨文档状态干扰。

用法:
    python _extract_worker.py <docx_path>
"""
from __future__ import annotations

import json
import os
import re
import sys
from pathlib import Path

os.environ.setdefault("DJANGO_SETTINGS_MODULE", "qb_server.settings")
BACKEND = Path(__file__).resolve().parent.parent.parent / "backend"
sys.path.insert(0, str(BACKEND))
import django  # noqa: E402

django.setup()
from core import qtypes  # noqa: E402
from core import word_extract  # noqa: E402

FORMULA_PLACEHOLDER = re.compile(r"【公式\s*(\d+)】")


def is_formula_fig(fig: dict) -> bool:
    seq = fig.get("formula_seq")
    return isinstance(seq, int) and not isinstance(seq, bool) and seq > 0


def inspect(q: dict) -> dict:
    stem = str(q.get("stem") or "").strip()
    options = q.get("options") or {}
    qtype = q.get("question_type") or "unknown"
    figures = q.get("figures") or []
    issues: list[str] = []

    if len(stem) < 2:
        issues.append("题干为空或过短")
    if qtype in qtypes.CHOICE_TYPES:
        if len(options) < 2:
            issues.append(f"选择题只有 {len(options)} 个选项")
        elif "A" not in options or "B" not in options:
            issues.append("选择题选项缺 A/B")
    elif qtype == "unknown":
        issues.append("题型没读出来")

    ph_nums = sorted({int(m) for m in FORMULA_PLACEHOLDER.findall(stem)})
    if ph_nums:
        issues.append(f"题干含 {len(ph_nums)} 个旧版公式占位（降级成原图，需前端按占位换回）")

    geometry = [f for f in figures if not is_formula_fig(f)]
    fig_seqs = sorted(f.get("formula_seq") for f in figures if is_formula_fig(f))
    missing = [n for n in ph_nums if n not in fig_seqs]
    if missing:
        issues.append(f"公式占位 {missing} 没有对应公式图")

    fig_layout = {
        "total": len(figures),
        "geometry": len(geometry),
        "formula": len(fig_seqs),
        "with_align": sum(1 for f in geometry if f.get("align")),
        "with_width": sum(1 for f in geometry if f.get("width_mm")),
        "with_row_group": sum(1 for f in geometry if f.get("row_group")),
        "with_layout": sum(1 for f in geometry if f.get("layout")),
    }
    for idx, fig in enumerate(geometry):
        if not fig.get("align") and not fig.get("width_mm"):
            issues.append(f"几何图#{idx + 1} 缺对齐/原宽")
            break

    return {
        "number": q.get("number"),
        "question_type": qtype,
        "stem_len": len(stem),
        "stem_head": stem[:30],
        "options": {k: str(v)[:40] for k, v in options.items()},
        "answer": str(q.get("answer") or "").strip()[:30],
        "figures": fig_layout,
        "formula_placeholders": ph_nums,
        "formula_figs": fig_seqs,
        "flags": q.get("flags") or [],
        "issues": issues,
    }


def main() -> int:
    docx = Path(sys.argv[1])
    try:
        extracted = word_extract.extract_docx(docx)
    except Exception as exc:  # 单份失败不阻断其余，错误回传
        print(json.dumps({"file": docx.name, "error": f"{type(exc).__name__}: {exc}"}, ensure_ascii=False))
        return 0

    questions = extracted.get("questions") or []
    details = [inspect(q) for q in questions]
    numbers = [d["number"] for d in details]
    issues: list[str] = []
    for d in details:
        for issue in d["issues"]:
            issues.append(f"#{d['number']} {issue}")
    dup = [n for n, c in __import__("collections").Counter(numbers).items() if c > 1]
    if dup:
        issues.append(f"题号重复: {sorted(dup)}")
    if numbers:
        missing = [n for n in range(1, max(numbers) + 1) if n not in numbers]
        if missing:
            issues.append(f"题号缺号: {missing}")

    report = {
        "file": docx.name,
        "stem": docx.parent.name,
        "questions": len(questions),
        "seq": numbers,
        "figures_total": sum(d["figures"]["total"] for d in details),
        "geometry_total": sum(d["figures"]["geometry"] for d in details),
        "warnings": extracted.get("warnings") or [],
        "has_answer_chapter": bool(extracted.get("has_answer_chapter")),
        "issues": issues,
        "details": details,
    }
    print(json.dumps(report, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
