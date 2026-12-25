#!/usr/bin/env python3
"""共享的时间轴/句级加载器：把 ASR 产物还原成带时间戳的句子序列。

支持两种输入布局（自动探测）：
1. <dir>/words_global.json —— [[start, end, "文本"], ...] 的全局词级索引；
2. <dir>/seg1.srt, seg2.srt, ... + <dir>/meta.json —— 逐段 SRT，
   meta.json 的 chunks 里带 {"seg": n, "offset": off}，段内时间戳加 offset 得全局秒。

只依赖标准库。
"""
import json
import re
from pathlib import Path

# 句末标点：遇到即断句
END_PUNCT = "。？！；…"
# 逗号级停顿（长讲课时可作为软断点，由 --soft-break 开启）
SOFT_PUNCT = "，,、"


def parse_ts(s: str) -> float:
    """SRT 时间戳 'HH:MM:SS,mmm' → 秒。"""
    h, m, rest = s.split(":")
    sec, ms = rest.replace(".", ",").split(",")
    return int(h) * 3600 + int(m) * 60 + int(sec) + int(ms) / 1000.0


def _split_chars(start: float, end: float, text: str):
    """把一个可能多字的文本片段拆成单字，并在片段内按字数线性插值时间戳。"""
    n = len(text)
    out = []
    for i, ch in enumerate(text):
        cs = start
        ce = end
        if n > 1:
            cs = start + (end - start) * i / n
            ce = start + (end - start) * (i + 1) / n
        out.append((cs, ce, ch))
    return out


def load_chars(episode_dir):
    """返回排序后的 [(start, end, char), ...]。"""
    d = Path(episode_dir)
    wg = d / "words_global.json"
    if wg.exists():
        raw = json.loads(wg.read_text(encoding="utf-8"))
        chars = []
        for item in raw:
            s, e, t = item[0], item[1], item[2]
            chars.extend(_split_chars(float(s), float(e), t))
        chars.sort(key=lambda x: x[0])
        return chars

    # 回退：seg*.srt + meta.json
    meta_path = d / "meta.json"
    offsets = {}
    if meta_path.exists():
        try:
            meta = json.loads(meta_path.read_text(encoding="utf-8"))
            for c in meta.get("chunks", []):
                if "seg" in c and "offset" in c:
                    offsets[int(c["seg"])] = float(c["offset"])
        except Exception:
            offsets = {}

    chars = []
    for srt in sorted(d.glob("seg*.srt")):
        try:
            seg = int(re.search(r"seg(\d+)", srt.stem).group(1))
        except Exception:
            seg = 0
        off = offsets.get(seg, 0.0)
        txt = srt.read_text(encoding="utf-8", errors="ignore")
        for block in re.split(r"\n\s*\n", txt.strip()):
            lines = [x for x in block.splitlines() if x.strip()]
            if len(lines) < 2:
                continue
            m = re.match(r"([\d:,.]+)\s*-->\s*([\d:,.]+)", lines[1])
            if not m:
                continue
            start = parse_ts(m.group(1)) + off
            end = parse_ts(m.group(2)) + off
            body = "".join(lines[2:])
            chars.extend(_split_chars(start, end, body))
    chars.sort(key=lambda x: x[0])
    return chars


def to_sentences(chars, soft_break=False):
    """切成 [(起始秒, 句子文本), ...]。soft_break=True 时逗号也断句。"""
    ends = END_PUNCT + (SOFT_PUNCT if soft_break else "")
    sentences = []
    cur = []
    for s, _e, ch in chars:
        cur.append((s, ch))
        if ch in ends:
            sentences.append((cur[0][0], "".join(c for _, c in cur).strip()))
            cur = []
    if cur:
        sentences.append((cur[0][0], "".join(c for _, c in cur).strip()))
    return [(t, txt) for t, txt in sentences if txt]


def write_chunks(sentences, out_dir, chunk_seconds=600, prefix="c"):
    """把句子按固定长度切成 chunks_txt/c_000.txt…，便于按块检索。"""
    out = Path(out_dir)
    out.mkdir(parents=True, exist_ok=True)
    idx = 0
    cur = []
    cur_start = sentences[0][0] if sentences else 0
    files = []
    for t, txt in sentences:
        if cur and t - cur_start >= chunk_seconds:
            p = out / f"{prefix}_{idx:03d}.txt"
            p.write_text("\n".join(cur), encoding="utf-8")
            files.append(str(p))
            idx += 1
            cur = []
            cur_start = t
        cur.append(f"[{t:8.2f}] {txt}")
    if cur:
        p = out / f"{prefix}_{idx:03d}.txt"
        p.write_text("\n".join(cur), encoding="utf-8")
        files.append(str(p))
    return files
