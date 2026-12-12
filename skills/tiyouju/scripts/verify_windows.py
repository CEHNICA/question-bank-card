#!/usr/bin/env python3
"""秒数交叉验证：对每个候选 t 切 5 秒窗与 2 秒窗，各跑一次独立 ASR。

两次结果都指向同一处题面 → 采用该 t；任一窗口定位不到 → 该候选标「t 待定」，不录。

用法:
  $env:MINIMAX_API_KEY = "<你的 key>"
  python verify_windows.py --video "D:\...\P3.mp4" --times 195 419 600 --out-dir "D:\...\win"

注意:
  * 需要 PATH 里有 ffmpeg。
  * API key 只从环境变量 MINIMAX_API_KEY 或 --api-key 读，不读任何应用配置目录。
  * 5 秒窗取 [t-2.5, t+2.5]，2 秒窗取 [t-0.5, t+1.5]；两次文本都要抄进题稿作为定位依据。
"""
import argparse
import json
import os
import subprocess
import sys
import urllib.request
from pathlib import Path

ENDPOINT = "https://api.minimaxi.com/v1/speech_to_text"


def asr(path, key, timeout=300):
    boundary = "----mcode" + "0" * 16
    fname = Path(path).name
    body = b""
    body += f"--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"{fname}\"\r\n".encode()
    body += b"Content-Type: audio/mpeg\r\n\r\n" + Path(path).read_bytes() + b"\r\n"
    for k, v in (("model", "asr-1.0"), ("response_format", "verbose_json"),
                 ("timestamp_level", "word"), ("stream", "false")):
        body += f"--{boundary}\r\nContent-Disposition: form-data; name=\"{k}\"\r\n\r\n{v}\r\n".encode()
    body += f"--{boundary}--\r\n".encode()
    req = urllib.request.Request(ENDPOINT, data=body, headers={
        "Authorization": f"Bearer {key}",
        "Content-Type": f"multipart/form-data; boundary={boundary}",
    })
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.loads(r.read().decode("utf-8"))


def cut(video, out_mp3, start, dur):
    subprocess.run(["ffmpeg", "-y", "-hide_banner", "-loglevel", "error",
                    "-ss", str(start), "-t", str(dur), "-i", str(video),
                    "-vn", "-acodec", "libmp3lame", "-ar", "16000", "-ac", "1",
                    "-b:a", "64k", str(out_mp3)], check=True)
    return out_mp3


def main():
    ap = argparse.ArgumentParser(description="2 秒/5 秒窗 ASR 交叉验证秒数")
    ap.add_argument("--video", required=True, help="视频文件路径")
    ap.add_argument("--times", type=float, nargs="+", required=True, help="候选秒数列表")
    ap.add_argument("--out-dir", required=True, help="窗音频与文本输出目录")
    ap.add_argument("--api-key", default=None, help="API key（默认读环境变量 MINIMAX_API_KEY）")
    args = ap.parse_args()

    key = args.api_key or os.environ.get("MINIMAX_API_KEY")
    if not key:
        raise SystemExit("缺少 API key：设 $env:MINIMAX_API_KEY 或传 --api-key")

    out = Path(args.out_dir)
    out.mkdir(parents=True, exist_ok=True)
    log = {}
    for t in args.times:
        entry = {}
        for tag, start, dur in (("w5", t - 2.5, 5.0), ("w2", t - 0.5, 2.0)):
            mp3 = out / f"t{int(t)}_{tag}.mp3"
            cut(args.video, mp3, max(0.0, start), dur)
            j = asr(mp3, key)
            text = j.get("text", "")
            (out / f"t{int(t)}_{tag}.txt").write_text(text, encoding="utf-8")
            entry[tag] = {"start": round(max(0.0, start), 2), "dur": dur, "text": text}
            print(f"[{t} {tag}] {text}", flush=True)
        log[str(t)] = entry
        print("-" * 40, flush=True)
    (out / "verify.json").write_text(json.dumps(log, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"验证完成 → {out/'verify.json'}")
    print("判据：两窗都含同一处题面 → 采用该 t；否则标「t 待定」，不录。")


if __name__ == "__main__":
    main()
