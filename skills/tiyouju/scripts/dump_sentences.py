#!/usr/bin/env python3
"""按句 + 时间戳导出整集文本，供逐句挑题。

用法:
  python dump_sentences.py --episode-dir <本集目录>                    → 打印全部句子并落盘 sentences.txt
  python dump_sentences.py --episode-dir <本集目录> --start 800 --end 900 → 只打印该时间窗内的句子
  python dump_sentences.py --episode-dir <本集目录> --chunks-dir <dir> → 额外切出 chunks_txt/c_000.txt…

参数:
  --episode-dir  含 words_global.json（或 seg*.srt + meta.json）的目录
  --start/--end  时间窗（秒），可选
  --chunks-dir   输出分块文本的目录，可选
  --chunk-seconds 每块秒数，默认 600
  --soft-break   逗号也断句（默认只在句末标点断）
"""
import argparse
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from timeline import load_chars, to_sentences, write_chunks  # noqa: E402


def main():
    ap = argparse.ArgumentParser(description="按句+时间戳导出整集文本")
    ap.add_argument("--episode-dir", required=True, help="本集 ASR 产物目录")
    ap.add_argument("--start", type=float, default=None, help="起始秒")
    ap.add_argument("--end", type=float, default=None, help="结束秒")
    ap.add_argument("--chunks-dir", default=None, help="额外输出分块文本的目录")
    ap.add_argument("--chunk-seconds", type=float, default=600.0)
    ap.add_argument("--soft-break", action="store_true", help="逗号也作为断句点")
    ap.add_argument("--out", default=None, help="输出文件（默认 <episode-dir>/sentences.txt）")
    args = ap.parse_args()

    ep = Path(args.episode_dir)
    chars = load_chars(ep)
    if not chars:
        raise SystemExit(f"{ep}: 没读到任何 ASR 文本，先把整集转写出来（words_global.json 或 seg*.srt+meta.json）")
    sents = to_sentences(chars, soft_break=args.soft_break)

    lo = args.start if args.start is not None else float("-inf")
    hi = args.end if args.end is not None else float("inf")
    picked = [(t, x) for t, x in sents if lo <= t <= hi]

    out = Path(args.out) if args.out else ep / "sentences.txt"
    out.parent.mkdir(parents=True, exist_ok=True)
    with out.open("w", encoding="utf-8") as f:
        for t, txt in picked:
            f.write(f"[{t:8.2f}] {txt}\n")

    if args.chunks_dir:
        files = write_chunks(sents, args.chunks_dir, args.chunk_seconds)
        print(f"分块 {len(files)} 份 → {args.chunks_dir}")

    print(f"句子 {len(sents)} 句，命中 {len(picked)} 句 → {out}")
    for t, txt in picked:
        print(f"[{t:8.2f}] {txt}")


if __name__ == "__main__":
    main()
