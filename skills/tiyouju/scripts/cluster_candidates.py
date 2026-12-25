#!/usr/bin/env python3
"""把一集的 ASR 疑问候选按时间窗口聚类，供「同题只录一次」的量化判定用。

只做**时间聚类**这一步：把候选按锚点秒排序，相邻两条间隔 <= window 秒的划进同一簇。
「这一簇是不是同一道题」的**语义判定仍由人/模型逐簇做**，脚本不替判。
判定口径见 references/duplicate-merging.md。

用法:
  python cluster_candidates.py --in "D:\\cs\\P9\\P9_candidates.txt"
  python cluster_candidates.py --in "...\\P9_candidates.txt" --window 60 --out "...\\P9_clusters.json"
  python cluster_candidates.py P9 --in "...\\P9_candidates.txt"     # 兼容旧写法：第一个位置参数当集号

输入格式：每行 `[  36.38] 原话`（秒数在方括号里，可带小数）；其余行忽略。
  注意输入应是**自己整理过的候选清单**，不要直接喂全片扫描的 <ep>_picked.txt ——
  那里混着「是吧 / 对吧」这类陈述句，会把不相干的句子串成一个大簇。

输出：JSON（--out，缺省写在输入文件同目录的 <输入名>_clusters.json）+ 控制台表格。
  window 缺省 60 秒，可按集调（`--window 45`）；调小更保守，调大更容易把两问并进一簇。
"""
import argparse
import json
import re
import sys
from pathlib import Path

LINE = re.compile(r"^\[\s*([0-9.]+)\]\s*(.*)$")


def parse_candidates(path):
    """读 `[  36.38] 原话` 形式的候选清单。"""
    cands = []
    for ln in path.read_text(encoding="utf-8").splitlines():
        m = LINE.match(ln.strip())
        if m:
            cands.append({"t": round(float(m.group(1)), 1), "text": m.group(2).strip()})
    return cands


def cluster(cands, window):
    """按锚点秒排序后，相邻间隔 <= window 的进同一簇。"""
    cands = sorted(cands, key=lambda x: x["t"])
    clusters = []
    for c in cands:
        if clusters and c["t"] - clusters[-1][-1]["t"] <= window:
            clusters[-1].append(c)
        else:
            clusters.append([c])
    return clusters


def main():
    ap = argparse.ArgumentParser(description="按时间窗口聚类 ASR 疑问候选（只做时间聚类，语义仍人工判）")
    ap.add_argument("ep", nargs="?", default=None, help="集号，如 P9（仅用于标注与输出文件名，可省略）")
    ap.add_argument("--in", dest="infile", required=True, help="候选清单 .txt（每行 `[  36.38] 原话`）")
    ap.add_argument("--window", type=float, default=60.0, help="时间窗口秒数，缺省 60")
    ap.add_argument("--out", dest="outfile", default=None, help="输出 JSON 路径，缺省=input 同目录 <名>_clusters.json")
    a = ap.parse_args()

    src = Path(a.infile)
    if not src.is_file():
        sys.exit(f"输入清单不存在: {src}")
    cands = parse_candidates(src)
    if not cands:
        sys.exit(f"{src} 里没读到 `[  秒数] 原话` 形式的候选行，检查输入格式")

    ep = a.ep or src.stem.split("_")[0]
    app = cluster(cands, a.window)

    out = []
    for i, cl in enumerate(app, 1):
        out.append({
            "cluster": i,
            "anchor_first": cl[0]["t"],
            "span": [cl[0]["t"], cl[-1]["t"]],
            "size": len(cl),
            "members": cl,
        })

    dst = Path(a.outfile) if a.outfile else src.with_name(f"{src.stem}_clusters.json")
    dst.parent.mkdir(parents=True, exist_ok=True)
    dst.write_text(json.dumps({"episode": ep, "window": a.window,
                               "source": str(src), "candidates": len(cands),
                               "clusters": out}, ensure_ascii=False, indent=1),
                   encoding="utf-8")

    sys.stdout.reconfigure(encoding="utf-8")
    print(f"{ep}: 候选 {len(cands)} 条 → 簇 {len(out)} 个（窗口 {a.window:g}s）→ {dst}")
    multi = [c for c in out if c["size"] > 1]
    print(f"其中多成员簇 {len(multi)} 个 —— 只需对这几簇判语义；单成员簇直接算一题。")
    for c in out:
        ts = " / ".join(f"{m['t']:g}" for m in c["members"])
        print(f"\n[簇{c['cluster']}] 首锚点 {c['anchor_first']:g}s  跨度 {c['span'][0]:g}-{c['span'][1]:g}s  共 {c['size']} 条  t={ts}")
        for m in c["members"]:
            print(f"    {m['t']:8g}  {m['text'][:90]}")


if __name__ == "__main__":
    main()
