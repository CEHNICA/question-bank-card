"""对 real_docx 真实 Word 试卷跑后端 Word 直录提取器，做结构化体检。

与 `run.py`（图片/PDF 走 HTTP 上传 + AI 打分）不同，这里直接复用入库前的
提取函数 `core.word_extract.extract_docx`，逐份在**独立子进程**里提取（一份
试卷一次 extract，贴近真实入库），检查题卡是否被正确切出：
  - 题干是否为空、选择题是否缺选项、题型是否没读出来；
  - 题干里旧版公式降级占位是否都有对应公式图；
  - 几何配图有没有带上原卷版式（对齐 / 原宽 mm / 同行分组）；
  - 题号是否重复或断号。

用法（在 backend 虚拟环境下）：
    backend\\.venv\\Scripts\\python.exe testsets\\intake\\run_real_docx.py
    python testsets\\intake\\run_real_docx.py --only 01,03 --out 路径.json

结果写到 real_docx/results-extract.json；每份一行摘要 + 问题清单。存在除
"旧版公式降级"已知项之外的严重问题时退出码为 1。
"""
from __future__ import annotations

import argparse
import json
import subprocess
from collections import Counter
from pathlib import Path

ROOT = Path(__file__).resolve().parent
REAL = ROOT / "real_docx"
BACKEND = ROOT.parent.parent / "backend"
WORKER = ROOT / "_extract_worker.py"
PYTHON = BACKEND / ".venv" / "Scripts" / "python.exe"

# 已知降级 / 提示类，不计入严重问题退出码
BENIGN_ISSUE_MARKERS = ("旧版公式占位", "几何图#")


def is_benign(issue: str) -> bool:
    return any(mark in issue for mark in BENIGN_ISSUE_MARKERS)


def extract_one(docx: Path) -> dict:
    proc = subprocess.run(
        [str(PYTHON), str(WORKER), str(docx)],
        capture_output=True,
        text=True,
        encoding="utf-8",
        cwd=str(BACKEND),
    )
    if proc.returncode != 0:
        return {"file": docx.name, "stem": docx.parent.name, "error": proc.stderr.strip()[-300:]}
    line = proc.stdout.strip().splitlines()[-1] if proc.stdout.strip() else "{}"
    try:
        return json.loads(line)
    except json.JSONDecodeError as exc:
        return {"file": docx.name, "stem": docx.parent.name, "error": f"worker 输出解析失败: {exc}"}


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--only", help="逗号分隔的文件夹编号，如 01,03")
    parser.add_argument("--out", help="结果 JSON 路径")
    args = parser.parse_args()

    only = set(args.only.split(",")) if args.only else set()
    folders = sorted(p for p in REAL.iterdir() if p.is_dir())
    reports: list[dict] = []
    severe = 0

    for folder in folders:
        if only and folder.name not in only:
            continue
        for docx in sorted(folder.glob("*.docx")):
            rep = extract_one(docx)
            reports.append(rep)
            if rep.get("error"):
                severe += 1
                print(f"== {folder.name}  {docx.name[:30]}  ERROR {rep['error']}")
                continue
            issues = rep.get("issues", [])
            bad = [i for i in issues if not is_benign(i)]
            severe += len(bad)
            geo = rep.get("geometry_total", 0)
            print(
                f"== {folder.name}  {docx.name[:30]}  Q={rep.get('questions')}  "
                f"fig={rep.get('figures_total')} geo={geo}  issues={len(issues)}"
            )
            for issue in bad[:12]:
                print(f"   ! {issue}")
            for warn in rep.get("warnings", []):
                print(f"   ~ {warn}")

    out_path = Path(args.out) if args.out else REAL / "results-extract.json"
    out_path.write_text(json.dumps(reports, ensure_ascii=False, indent=2), encoding="utf-8")

    # 卷级汇总
    type_counter: Counter = Counter()
    geo = align = width = row_group = 0
    for rep in reports:
        for d in rep.get("details", []):
            type_counter[d["question_type"]] += 1
            f = d["figures"]
            geo += f["geometry"]
            align += f["with_align"]
            width += f["with_width"]
            row_group += f["with_row_group"]
    print("\n--- 汇总 ---")
    print(f"试卷 {len(reports)} 份；题型分布 {dict(type_counter)}")
    if geo:
        print(
            f"几何图 {geo}：对齐 {align} ({align / geo * 100:.0f}%)，"
            f"原宽 {width} ({width / geo * 100:.0f}%)，并排分组 {row_group} ({row_group / geo * 100:.0f}%)"
        )
    print(f"严重问题 {severe} 条，结果 -> {out_path}")
    return 1 if severe else 0


if __name__ == "__main__":
    raise SystemExit(main())
