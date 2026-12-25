#!/usr/bin/env python3
"""抽帧复核：对疑似重复的候选取该秒附近的高清帧，看板书/画面确认是不是同一道题。

用法:
  python extract_frames.py --video "D:\\...\\P1.mp4" --times 2412 1500 --out-dir "D:\\...\frames"

每个候选 t 会输出：t-3s 一帧、t 当帧、t+3s 一帧，文件名带秒数，方便直接看图。

判据（详见 references/question-criteria.md）：
  * 画面确认与已入库题同一道 → 一题一面合并，不重复出题；
  * 画面里没有设问（老师在闲聊/比喻/写板书）→ 不算设问，不录。
"""
import argparse
import subprocess
from pathlib import Path


def grab(video, out_png, t):
    subprocess.run(["ffmpeg", "-y", "-hide_banner", "-loglevel", "error",
                    "-ss", str(max(0.0, t)), "-i", str(video),
                    "-frames:v", "1", "-q:v", "2", str(out_png)], check=True)
    return out_png


def main():
    ap = argparse.ArgumentParser(description="按秒抽帧复核")
    ap.add_argument("--video", required=True)
    ap.add_argument("--times", type=float, nargs="+", required=True)
    ap.add_argument("--out-dir", required=True)
    ap.add_argument("--offsets", type=float, nargs="+", default=[-3.0, 0.0, 3.0],
                    help="相对 t 的抽帧偏移秒，默认 -3 0 3")
    args = ap.parse_args()

    out = Path(args.out_dir)
    out.mkdir(parents=True, exist_ok=True)
    for t in args.times:
        for d in args.offsets:
            ts = max(0.0, t + d)
            p = out / f"t{int(t)}_{ts:.0f}s.png"
            grab(args.video, p, ts)
            print(f"t={t:.0f} offset={d:+.0f}s → {p}")
    print(f"帧已写入 {out}，逐张看图判定是否重复题 / 是否真设问。")


if __name__ == "__main__":
    main()
