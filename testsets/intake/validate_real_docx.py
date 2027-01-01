"""校验 real_docx 真实 Word 试卷语料：逐个 .docx 确认是有效 OOXML，
统计内嵌图片 / OLE 公式对象，并生成 manifest.json 作为语料清单。

用法：
    python testsets/intake/validate_real_docx.py
"""
from __future__ import annotations

import json
import re
import zipfile
from collections import Counter
from pathlib import Path

ROOT = Path(__file__).resolve().parent / "real_docx"

# 来源：学科网 soft/<id>，均为网校通免费下载的初中数学 Word 试卷
METADATA = {
    "01": {"source_id": "58244245", "grade": "七年级", "title": "北师大版七下第二次月考质量监测卷（第1–5章）", "scope": "七年级下"},
    "02": {"source_id": "58213705", "grade": "七年级", "title": "人教版七下第二次月考质量监测卷（第7–11章）", "scope": "七年级下"},
    "03": {"source_id": "58617976", "grade": "七年级", "title": "山东青州王坟初级中学 七下6月阶段学情自测", "scope": "七年级下"},
    "04": {"source_id": "58075587", "grade": "七年级", "title": "人教版七下第二次月考质量监测试题（第7–11章）", "scope": "七年级下"},
    "05": {"source_id": "58306750", "grade": "七年级", "title": "聊城东昌府区部分校 七下第一次巩固练习（精品解析）", "scope": "七年级下"},
    "06": {"source_id": "58552147", "grade": "七年级", "title": "菏泽单县湖西学校 七下6月阶段检测（精品解析）", "scope": "七年级下"},
    "07": {"source_id": "61521233", "grade": "八年级", "title": "聊城第六中学 八上第三次学情调研（精品解析）", "scope": "八年级上"},
    "08": {"source_id": "61522013", "grade": "八年级", "title": "济南育英中学 八上12月学情自测", "scope": "八年级上"},
    "09": {"source_id": "61520568", "grade": "八年级", "title": "青岛西海岸隐珠初中 八上第二次学情自测（精品解析）", "scope": "八年级上"},
    "10": {"source_id": "61350753", "grade": "八年级", "title": "无锡天一实验学校 八上12月学情调研（精品解析）", "scope": "八年级上"},
}


def inspect_docx(path: Path) -> dict:
    info: dict = {"file": path.name, "bytes": path.stat().st_size, "ok": False,
                  "figures": 0, "ole": 0, "media": [], "error": None}
    try:
        with zipfile.ZipFile(path) as zf:
            names = zf.namelist()
            if "word/document.xml" not in names:
                info["error"] = "missing word/document.xml"
                return info
            media = [n for n in names if n.startswith("word/media/")]
            ole = [n for n in names if n.startswith("word/embeddings/")]
            info["figures"] = len(media)
            info["ole"] = len(ole)
            info["media"] = sorted(media)
            names_lower = [n.lower() for n in names]
            if not any(n.endswith(".xml") for n in names_lower):
                info["error"] = "no xml parts"
                return info
            info["ok"] = True
    except zipfile.BadZipFile as exc:
        info["error"] = f"bad zip: {exc}"
    except OSError as exc:
        info["error"] = f"os error: {exc}"
    return info


def main() -> int:
    manifest = []
    folders = sorted(p for p in ROOT.iterdir() if p.is_dir())
    bad = 0
    for folder in folders:
        docxs = sorted(folder.rglob("*.docx"))
        entries = [inspect_docx(p) for p in docxs]
        ok = all(e["ok"] for e in entries)
        if not ok:
            bad += 1
        ext_counts = Counter(Path(e["file"]).suffix for e in entries)
        meta = METADATA.get(folder.name, {})
        manifest.append({
            "id": folder.name,
            "dir": folder.name,
            "source_id": meta.get("source_id"),
            "source_url": f"https://www.zxxk.com/soft/{meta['source_id']}.html" if meta.get("source_id") else None,
            "grade": meta.get("grade"),
            "title": meta.get("title"),
            "scope": meta.get("scope"),
            "files": [e["file"] for e in entries],
            "ok": ok,
            "doc_count": len(entries),
            "figures_total": sum(e["figures"] for e in entries),
            "ole_total": sum(e["ole"] for e in entries),
            "errors": [e["error"] for e in entries if e["error"]],
            "details": [
                {k: v for k, v in e.items() if k != "media"} for e in entries
            ],
        })

    out = ROOT / "manifest.json"
    out.write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")

    print(f"folders: {len(manifest)}  docx: {sum(m['doc_count'] for m in manifest)}  bad: {bad}")
    for m in manifest:
        print(f"  {m['id']:>3}  docx={m['doc_count']}  figs={m['figures_total']:>3}  ole={m['ole_total']:>3}  "
              f"{'OK' if m['ok'] else 'FAIL ' + str(m['errors'])}")
    print(f"manifest -> {out}")
    return 1 if bad else 0


if __name__ == "__main__":
    raise SystemExit(main())
