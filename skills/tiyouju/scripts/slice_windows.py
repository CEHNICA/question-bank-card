#!/usr/bin/env python3
"""离线切窗：从整集词级索引 words_global.json 切出 [t-2.5,t+2.5] 与 [t-0.5,t+1.5] 的原文。

用途：在没有 MiniMax ASR 凭据时，仍能为每个候选秒数取出两窗原文作为定位依据。

重要：这是**同源切片**（与整集文本来自同一次 ASR），只能作定位佐证，
**不等于**独立窗口 ASR 交叉验证。两者不可互相冒充。
要真正的独立验证，用 scripts/verify_windows.py（需要 MINIMAX_API_KEY）。

用法:
  python slice_windows.py --episode-dir <本集目录> --times 205 259 617 --out-dir <目录>
"""
import argparse
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from timeline import load_chars  # noqa: E402


def main():
    ap = argparse.ArgumentParser(description="离线切窗导出两窗原文")
    ap.add_argument("--episode-dir", required=True)
    ap.add_argument("--times", type=float, nargs="+", required=True)
    ap.add_argument("--out-dir", required=True)
    args = ap.parse_args()

    ep = Path(args.episode_dir)
    chars = load_chars(ep)
    if not chars:
        raise SystemExit(f"{ep}: 没读到词级索引")
    out = Path(args.out_dir)
    out.mkdir(parents=True, exist_ok=True)

    log = {}
    for t in args.times:
        entry = {}
        for tag, start, dur in (("w5", t - 2.5, 5.0), ("w2", t - 0.5, 2.0)):
            lo, hi = max(0.0, start), max(0.0, start) + dur
            text = "".join(ch for s, e, ch in chars if lo <= s <= hi)
            (out / f"t{int(t)}_{tag}.txt").write_text(text, encoding="utf-8")
            entry[tag] = {"start": round(lo, 2), "dur": dur, "text": text}
            print(f"[{t:g} {tag}] {text}")
        log[str(t)] = entry
        print("-" * 40)
    (out / "windows.json").write_text(json.dumps(log, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"同源切片已写入 {out}（不是独立 ASR 验证）")


if __name__ == "__main__":
    main()
