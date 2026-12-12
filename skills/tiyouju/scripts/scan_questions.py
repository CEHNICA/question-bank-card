#!/usr/bin/env python3
"""全片扫描设问候选：按标点成句 + 设问句式筛选，输出 秒数+句子。

用途：防漏题——先把整集扫一遍得到候选，再逐条定位秒数。只看前几分钟必然漏题。

用法:
  python scan_questions.py --episode-dir <本集目录>
  python scan_questions.py --episode-dir <本集目录> --extra "特征向量的定义是什么"
  python scan_questions.py --episode-dir <本集目录> --no-chatter-filter --out cand.txt

默认识别的设问标记：疑问词（什么/为什么/怎么/如何/是不是/能否/多少/哪些/哪个/何）
与设问句式（求/解/试/证明/我们来看/请注意/有没有/可不可以），加上祈使式解题话术。
默认过滤闲聊句（大家好/下课/休息/谢谢…）。
"""
import argparse
import re
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from timeline import load_chars, to_sentences  # noqa: E402

QUESTION_PAT = re.compile(
    r"(为什么|为啥|怎么|怎样|如何|是什么|什么是|有没有|是不是|多少|哪些|哪个|哪个是|为何"
    r"|能不能|可不可以|可不可以|能不能|会不会|有没有|区别|关系|判别|什么叫|所谓"
    r"|求|解|试|证明|推导|我们来看|我们来看一下|请注意|想一想|考虑一下|猜猜"
    r"|吗|呢|\?|\？)"
)

CHATTER_PAT = re.compile(
    r"(大家好|各位同学|下课|下课了|休息一下|我们休息|喝口水|擦擦汗|这个同学|谢谢大家"
    r"|好的|好吧|对不对|是不是这样|擦一下|等等|再见|咱们下节课|下节课见)"
)

# 明显是解题陈述而非设问的收尾语，用于二次降噪
STATEMENT_PAT = re.compile(r"(我们解答完了|这道题就|答案就是|结论就是|到此为止)")


def main():
    ap = argparse.ArgumentParser(description="全片扫描设问候选")
    ap.add_argument("--episode-dir", required=True, help="本集 ASR 产物目录")
    ap.add_argument("--out", default=None, help="候选输出文件（默认 <episode-dir>/candidates.txt）")
    ap.add_argument("--extra", action="append", default=[], help="追加自定义设问标记，可重复")
    ap.add_argument("--exclude", action="append", default=[], help="追加要排除的关键词，可重复")
    ap.add_argument("--no-chatter-filter", action="store_true", help="不滤闲聊句")
    ap.add_argument("--soft-break", action="store_true", help="逗号也断句（会出更多短句候选）")
    ap.add_argument("--start", type=float, default=None)
    ap.add_argument("--end", type=float, default=None)
    args = ap.parse_args()

    ep = Path(args.episode_dir)
    chars = load_chars(ep)
    if not chars:
        raise SystemExit(f"{ep}: 没读到任何 ASR 文本，先做整集转写")
    sents = to_sentences(chars, soft_break=args.soft_break)

    pat = QUESTION_PAT
    if args.extra:
        pat = re.compile(pat.pattern + "|" + "|".join(re.escape(x) for x in args.extra))
    excl = CHATTER_PAT
    if args.exclude:
        excl = re.compile(excl.pattern + "|" + "|".join(re.escape(x) for x in args.exclude))

    lo = args.start if args.start is not None else float("-inf")
    hi = args.end if args.end is not None else float("inf")

    picked = []
    for t, txt in sents:
        if not (lo <= t <= hi):
            continue
        if not pat.search(txt):
            continue
        if not args.no_chatter_filter and excl.search(txt):
            continue
        if STATEMENT_PAT.search(txt):
            continue
        picked.append((t, txt))

    out = Path(args.out) if args.out else ep / "candidates.txt"
    out.parent.mkdir(parents=True, exist_ok=True)
    with out.open("w", encoding="utf-8") as f:
        for t, txt in picked:
            f.write(f"[{t:8.2f}] {txt}\n")

    print(f"共 {len(sents)} 句，疑问候选 {len(picked)} 条 → {out}")
    for t, txt in picked:
        print(f"[{t:8.2f}] {txt}")


if __name__ == "__main__":
    main()
