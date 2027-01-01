"""把 real_docx 试卷转成 PDF 逐页 PNG，并和提取题卡并排生成对照 HTML。

离线、不走服务：后端 `convert_docx_to_pdf` 转 PDF，PyMuPDF 渲染每页 PNG，
`extract_docx` 出题卡并把题面配图（PNG bytes）落盘，最后在 `index.html` 里
左看原卷版面、右看提取题卡（题号 / 题型 / 选项 / 配图 / 版式字段），用来人工
核对配图位置、对齐、原宽、并排分组是否与原卷一致。

用法（backend 虚拟环境下）:
    backend\\.venv\\Scripts\\python.exe testsets\\intake\\visual_diff.py
    backend\\.venv\\Scripts\\python.exe testsets\\intake\\visual_diff.py --only 01,07
    backend\\.venv\\Scripts\\python.exe testsets\\intake\\visual_diff.py --max-pages 3

产物: real_docx/visual/<文件夹号>/<docx 名>/
    pages/page-01.png ...   原卷逐页
    figs/<sha256>.png       题面配图（按内容去重）
    index.html              对照页
"""
from __future__ import annotations

import argparse
import html
import os
import re
import sys
from pathlib import Path

os.environ.setdefault("DJANGO_SETTINGS_MODULE", "qb_server.settings")
BACKEND = Path(__file__).resolve().parent.parent.parent / "backend"
sys.path.insert(0, str(BACKEND))

import django  # noqa: E402

django.setup()

import pymupdf  # noqa: E402

from core import word, word_extract  # noqa: E402

HERE = Path(__file__).resolve().parent
REAL = HERE / "real_docx"
VISUAL = REAL / "visual"

CSS = """
body { font-family: system-ui, sans-serif; margin: 0; background: #f4f5f7; color: #1f2329; }
header { padding: 16px 24px; background: #fff; border-bottom: 1px solid #e5e6eb; }
h1 { font-size: 18px; margin: 0 0 6px; }
.meta { color: #646a73; font-size: 13px; }
.wrap { display: flex; gap: 20px; padding: 20px 24px; align-items: flex-start; }
.pages { flex: 1 1 46%; }
.cards { flex: 1 1 54%; }
.page { background: #fff; border: 1px solid #e5e6eb; border-radius: 8px; margin-bottom: 16px; padding: 10px; }
.page img { width: 100%; border: 1px solid #eee; }
.page .cap { font-size: 12px; color: #646a73; margin-top: 6px; }
.card { background: #fff; border: 1px solid #e5e6eb; border-radius: 8px; padding: 14px 16px; margin-bottom: 14px; }
.card .head { display: flex; gap: 10px; align-items: baseline; margin-bottom: 8px; }
.card .num { font-weight: 700; font-size: 15px; }
.card .type { font-size: 12px; color: #fff; background: #2b6cb0; border-radius: 4px; padding: 1px 7px; }
.card .section { font-size: 12px; color: #646a73; }
.stem { white-space: pre-wrap; line-height: 1.6; margin: 6px 0; }
.opts { margin: 6px 0; font-size: 14px; }
.opts .opt { margin: 2px 0; }
.figs { display: flex; flex-wrap: wrap; gap: 12px; margin-top: 8px; }
.fig { border: 1px solid #e5e6eb; border-radius: 6px; padding: 6px; font-size: 12px; }
.fig img { max-width: 150px; max-height: 150px; display: block; }
.fig .meta { margin-top: 4px; line-height: 1.5; }
.flag { color: #b7791f; font-size: 12px; margin-top: 6px; }
.tag { display: inline-block; background: #edf2f7; border-radius: 4px; padding: 0 6px; margin-right: 4px; }
"""


def esc(text: str) -> str:
    return html.escape(str(text or "")).replace("\n", "<br>")


def render_pdf_pages(pdf_path: Path, out_dir: Path) -> list[Path]:
    pages: list[Path] = []
    page_dir = out_dir / "pages"
    page_dir.mkdir(parents=True, exist_ok=True)
    with pymupdf.open(pdf_path) as pdf:
        for idx, page in enumerate(pdf):
            pix = page.get_pixmap(matrix=pymupdf.Matrix(1.4, 1.4), alpha=False)
            pg = page_dir / f"page-{idx + 1:02d}.png"
            pix.save(pg)
            pages.append(pg)
    return pages


def render_question_card(q: dict, figs_dir: Path) -> str:
    bits: list[str] = ['<div class="card">']
    bits.append(
        '<div class="head">'
        f'<span class="num">#{q.get("number")}</span>'
        f'<span class="type">{esc(q.get("question_type"))}</span>'
        f'<span class="section">{esc(q.get("section"))}</span>'
        "</div>"
    )
    stem_raw = re.sub(r"</?(?:script|iframe)[^>]*>", "", str(q.get("stem") or "")).replace("\n", "<br>")
    bits.append(f'<div class="stem">{stem_raw}</div>')

    options = q.get("options") or {}
    if options:
        bits.append('<div class="opts">')
        for key, value in options.items():
            bits.append(f'<div class="opt"><span class="tag">{esc(key)}</span>{esc(value)}</div>')
        bits.append("</div>")

    figures = q.get("figures") or []
    if figures:
        bits.append('<div class="figs">')
        for fig in figures:
            sha = fig.get("sha256") or "fig"
            img_path = figs_dir / f"{sha}.png"
            raw = fig.get("bytes") or b""
            if raw and not img_path.exists():
                img_path.write_bytes(raw)
            if isinstance(fig.get("formula_seq"), int):
                meta = f"公式占位 #{fig['formula_seq']}"
            else:
                meta = (
                    f"align={esc(fig.get('align') or '—')} "
                    f"宽={esc(fig.get('width_mm') or '—')}mm "
                    f"组={esc(fig.get('row_group') or '—')} "
                    f"原尺寸={esc(fig.get('extent_w_mm') or '—')}×{esc(fig.get('extent_h_mm') or '—')}mm"
                )
            img_tag = f'<img src="figs/{img_path.name}">' if img_path.exists() else "(图未落地)"
            bits.append(f'<div class="fig">{img_tag}<div class="meta">{meta}</div></div>')
        bits.append("</div>")

    flags = q.get("flags") or []
    if flags:
        bits.append(f'<div class="flag">⚠ {esc("；".join(flags))}</div>')
    bits.append("</div>")
    return "".join(bits)


def build_one(docx: Path, out_root: Path, max_pages: int | None) -> dict:
    stem = docx.stem
    out_dir = out_root / docx.parent.name / stem
    figs_dir = out_dir / "figs"
    figs_dir.mkdir(parents=True, exist_ok=True)

    pdf_path = out_dir / "source.pdf"
    word.convert_docx_to_pdf(docx, pdf_path)
    pages = render_pdf_pages(pdf_path, out_dir)
    if max_pages:
        pages = pages[:max_pages]

    extracted = word_extract.extract_docx(docx)
    questions = extracted.get("questions") or []

    page_imgs = "".join(
        f'<div class="page"><img src="pages/{p.name}"><div class="cap">{p.name}</div></div>'
        for p in pages
    )
    cards = "".join(render_question_card(q, figs_dir) for q in questions)

    type_counter: dict[str, int] = {}
    for q in questions:
        t = q.get("question_type") or "unknown"
        type_counter[t] = type_counter.get(t, 0) + 1
    fig_total = sum(len(q.get("figures") or []) for q in questions)

    katex_dir = (BACKEND.parent / "frontend" / "vendor" / "katex").resolve()
    katex_assets = ""
    if (katex_dir / "katex.min.js").exists():
        kurl = katex_dir.as_uri()
        katex_assets = (
            f'<link rel="stylesheet" href="{kurl}/katex.min.css">'
            f'<script defer src="{kurl}/katex.min.js"></script>'
            f'<script defer src="{kurl}/contrib/auto-render.min.js"></script>'
            "<script>window.addEventListener('DOMContentLoaded', function () {"
            "if (window.renderMathInElement) renderMathInElement(document.body, {"
            "delimiters: [{left:'$$', right:'$$', display:true}, {left:'$', right:'$', display:false}],"
            "throwOnError: false});});</script>"
        )
    html_doc = (
        "<!doctype html><html><head><meta charset='utf-8'>"
        + katex_assets
        + "<style>"
        + CSS
        + "</style></head><body>"
        f"<header><h1>{esc(docx.parent.name)} · {esc(stem)}</h1>"
        f'<div class="meta">题卡 {len(questions)} 道 · 题面配图 {fig_total} 张 · 题型 {esc(type_counter)} · 原卷 {len(pages)} 页</div></header>'
        '<div class="wrap"><div class="pages">' + page_imgs + "</div>"
        '<div class="cards">' + cards + "</div></div></body></html>"
    )
    (out_dir / "index.html").write_text(html_doc, encoding="utf-8")
    return {"docx": docx.name, "out": str(out_dir), "cards": len(questions), "pages": len(pages)}


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--only", help="逗号分隔文件夹号，如 01,07")
    parser.add_argument("--max-pages", type=int, help="每份卷最多渲染前 N 页")
    parser.add_argument("--out", help="产物根目录")
    args = parser.parse_args()

    only = set(args.only.split(",")) if args.only else set()
    out_root = Path(args.out) if args.out else VISUAL
    folders = sorted(p for p in REAL.iterdir() if p.is_dir())
    results: list[dict] = []
    for folder in folders:
        if only and folder.name not in only:
            continue
        for docx in sorted(folder.glob("*.docx")):
            print(f"== {folder.name} {docx.name[:30]}", flush=True)
            try:
                info = build_one(docx, out_root, args.max_pages)
                results.append(info)
                print(f"   cards={info['cards']} pages={info['pages']} -> {info['out']}", flush=True)
            except Exception as exc:  # 单份失败不阻断其余
                results.append({"docx": docx.name, "error": f"{type(exc).__name__}: {exc}"})
                print(f"   ERROR {type(exc).__name__}: {exc}", flush=True)

    (out_root / "summary.json").write_text(
        __import__("json").dumps(results, ensure_ascii=False, indent=2), encoding="utf-8"
    )
    print(f"对照页目录: {out_root}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
