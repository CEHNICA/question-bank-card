"""对照原卷 XML 客观结构，给 real_docx 提取结果打出门禁分数。

与 `run_real_docx.py`（提取健康度体检）分工：
  - run_real_docx 看题卡本身：空题干、缺选项、unknown、公式占位缺图、版式缺字段；
  - score_real_docx 拿**原卷 document.xml 里客观存在的题号**当真值，核对提取
    结果是否漏题 / 重号 / 题型异常，并对照 manifest 的内嵌图数做参考。

真值题号口径：段落开头的手写阿拉伯题号（`1．` `2.` `3、`），跳过章节标题与
卷首须知；自动编号段（numPr）读不到文本题号，不计入手写真值。

用法:
    backend\\.venv\\Scripts\\python.exe testsets\\intake\\score_real_docx.py
    backend\\.venv\\Scripts\\python.exe testsets\\intake\\score_real_docx.py --only 01,07
"""
from __future__ import annotations

import argparse
import json
import re
import zipfile
from collections import Counter
from pathlib import Path

from lxml import etree

HERE = Path(__file__).resolve().parent
REAL = HERE / "real_docx"
RESULTS = REAL / "results-extract.json"
MANIFEST = REAL / "manifest.json"

W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
NS = {"w": W}

# 章节标题（一、选择题 / 二、填空题 / 三、解答题 …），不计题号
_SECTION_RE = re.compile(r"^\s*[一二三四五六七八九十]+[、.．]")
_NOTICE_RE = re.compile(r"注意事项|考生须知|答题前|答题卡")
_PLAIN_NUM_RE = re.compile(r"^\s*(\d{1,2})\s*[．.、]")
# 卷首须知里的编号条目（“2．回答选择题时…”），在章节标题之前一律排除
_LEAD_INSTRUCTION_RE = re.compile(r"回答选择题|选出每小题|用铅笔|将答案|填涂|答题卡")


def _paragraph_text(p_el) -> str:
    return "".join(t.text or "" for t in p_el.findall(".//w:t", NS))


def ground_truth_numbers(docx: Path) -> list[int]:
    """从原卷 XML 提取客观手写题号序列（去重保序）。"""
    numbers: list[int] = []
    seen: set[int] = set()
    passed_section = False
    with zipfile.ZipFile(docx) as zf:
        root = etree.fromstring(zf.read("word/document.xml"))
    for p_el in root.findall(".//w:p", NS):
        text = _paragraph_text(p_el).strip()
        if not text:
            continue
        if _SECTION_RE.match(text):
            passed_section = True
            continue
        if _NOTICE_RE.search(text) and not passed_section:
            continue
        m = _PLAIN_NUM_RE.match(text)
        if not m:
            continue
        if not passed_section and _LEAD_INSTRUCTION_RE.search(text):
            continue
        num = int(m.group(1))
        if 1 <= num <= 300 and num not in seen:
            seen.add(num)
            numbers.append(num)
    return numbers


def score_one(entry: dict, docx: Path, manifest_figures: int | None) -> dict:
    details = entry.get("details") or []
    got_nums = [d["number"] for d in details]
    truth = ground_truth_numbers(docx)
    truth_set = set(truth)
    got_set = set(got_nums)

    missing = sorted(truth_set - got_set)
    dup = [n for n, c in Counter(got_nums).items() if c > 1]

    option_bad: list[str] = []
    unknown: list[str] = []
    empty_stem: list[str] = []
    choice_types = {"single_choice", "multiple_choice"}
    for d in details:
        num = d["number"]
        if d["question_type"] == "unknown":
            unknown.append(str(num))
        if len(str(d.get("stem_head") or "")) < 2:
            empty_stem.append(str(num))
        if d["question_type"] in choice_types:
            opts = d.get("options") or {}
            if "A" not in opts or "B" not in opts:
                option_bad.append(str(num))

    fig_total = entry.get("figures_total", 0)
    # media 口径混杂（解析版含答案解析配图、装饰/logo、重复嵌入），与题面图不可
    # 直接强比；只作参考记录，不参与 PASS/FAIL。
    fig_ref = None
    if manifest_figures is not None:
        fig_ref = {"source_media": manifest_figures, "extracted": fig_total}

    problems: list[str] = []
    if missing:
        problems.append(f"漏题: {missing}")
    if dup:
        problems.append(f"重号: {dup}")
    if option_bad:
        problems.append(f"选择题缺 A/B: {option_bad}")
    if unknown:
        problems.append(f"题型未识别: {unknown}")
    if empty_stem:
        problems.append(f"空题干: {empty_stem}")

    return {
        "file": entry.get("file"),
        "truth_count": len(truth),
        "extracted_count": len(details),
        "missing": missing,
        "duplicate": dup,
        "option_bad": option_bad,
        "unknown": unknown,
        "empty_stem": empty_stem,
        "figures": fig_ref,
        "problems": problems,
        "passed": not problems,
    }


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--only", help="逗号分隔文件夹号")
    parser.add_argument("--out", help="报告 JSON 路径")
    args = parser.parse_args()
    only = set(args.only.split(",")) if args.only else set()

    results = json.loads(RESULTS.read_text(encoding="utf-8"))
    manifest = {m["id"]: m for m in json.loads(MANIFEST.read_text(encoding="utf-8"))}

    reports: list[dict] = []
    for entry in results:
        folder = entry.get("stem") or ""
        if only and folder not in only:
            continue
        docx = next(REAL.glob(f"{folder}/*.docx"), None)
        if docx is None:
            reports.append({"file": entry.get("file"), "error": "docx not found"})
            continue
        m_entry = manifest.get(folder)
        m_fig = None
        if m_entry:
            detail = next((d for d in m_entry["details"] if d["file"] == entry.get("file")), None)
            m_fig = detail["figures"] if detail else None
        reports.append(score_one(entry, docx, m_fig))

    out = Path(args.out) if args.out else REAL / "score-report.json"
    out.write_text(json.dumps(reports, ensure_ascii=False, indent=2), encoding="utf-8")

    passed = sum(r.get("passed") for r in reports)
    print(f"试卷 {len(reports)} 份；通过 {passed}，未过 {len(reports) - passed}")
    for r in reports:
        mark = "PASS" if r.get("passed") else "FAIL"
        extra = "；".join(r.get("problems", []))
        print(f"  {mark} {r['file'][:34]} 题卡={r.get('extracted_count')}/{r.get('truth_count')} {extra}")
    print(f"报告 -> {out}")
    return 0 if all(r.get("passed") for r in reports) else 1


if __name__ == "__main__":
    raise SystemExit(main())
