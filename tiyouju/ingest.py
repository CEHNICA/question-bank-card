"""录入与逐题核对：导入试卷、读题卡、改字、配图、打勾、入库。"""

from __future__ import annotations

import json
import sys
import tempfile
import time
from pathlib import Path

from .core import (
    DECIDED_TYPES,
    EXIT_NEEDS_USER,
    FIGURE_BLOCKS,
    OPTION_KEYS,
    SLOTS,
    STATES,
    TYPES,
    Client,
    CliError,
    approval,
    candidates,
    card_summary,
    find_card,
    find_paper,
    first_line,
    link_payload_from_values,
    link_suffix,
    matches_filter,
    paper_detail,
    papers,
    short,
)


def paper_summary(item: dict) -> dict:
    counts = item.get("counts") or {}
    return {
        "id": item["id"],
        "name": item.get("name"),
        "status": item.get("status"),
        "status_label": item.get("status_label"),
        "material_type": item.get("material_type"),
        "demo": bool(item.get("demo")),
        "created_at": item.get("created_at"),
        "total": counts.get("total", item.get("total", 0)),
        "approved": counts.get("approved", 0),
        "published": counts.get("published", 0),
        "yellow": counts.get("yellow", 0),
        "red": counts.get("red", 0),
        "error": item.get("error") or "",
        "processing_plan": item.get("processing_plan") or {},
        "notes": list(item.get("notes") or []),
    }


def cmd_papers(client: Client, args) -> list[dict]:
    return [
        paper_summary(item)
        for item in sorted(papers(client), key=lambda item: item.get("created_at") or "", reverse=True)
    ]


def show_papers(result: list[dict]) -> str:
    if not result:
        return "还没有试卷。"
    lines = []
    for item in result:
        tail = f"{item['total']} 题 · 通过 {item['approved']} · 入库 {item['published']}" if item["total"] else ""
        demo = "（练习用）" if item["demo"] and "练习" not in str(item["name"]) else ""
        lines.append(f"{short(item['id'])}  {item['name']}{demo}  [{item['status_label']}]  {tail}".rstrip())
    return "\n".join(lines)


def cmd_upload(client: Client, args) -> dict:
    files = [Path(item).expanduser() for item in args.files]
    missing = [str(item) for item in files if not item.is_file()]
    if missing:
        raise CliError("找不到文件：" + "、".join(missing))
    parameters = {"material_type": "book" if args.book else "exam"}
    parse_mode = getattr(args, "parse_mode", None) or "auto"
    if parse_mode not in {"auto", "manual", "native", "mineru"}:
        raise CliError("处理方式只能是 auto、manual、native 或 mineru")
    archive_only = getattr(args, "archive_only", False) is True
    allow_cloud = getattr(args, "allow_cloud", False) is True
    cut_only = getattr(args, "cut_only", False) is True
    scan_only = getattr(args, "scan_only", False) is True
    if archive_only:
        if parse_mode not in {"auto", "manual"} or allow_cloud or cut_only or scan_only:
            raise CliError(
                "--archive-only 仅归档原卷，不能与 --parse-mode native/mineru、--allow-cloud、--cut-only 或 --scan-only 同时使用"
            )
        parse_mode = "manual"
        parameters["archive_only"] = "1"
    parameters["parse_mode"] = parse_mode
    parameters["allow_cloud"] = "1" if allow_cloud else "0"
    if cut_only:
        parameters["cut_only"] = "1"
    if scan_only:
        parameters["scan_only"] = "1"
    result = client.upload(files, parameters)
    paper = result["paper"]
    summary = {"paper": paper_summary(paper), "duplicate": bool(result.get("duplicate"))}
    if archive_only:
        summary["archive_only"] = True
    if args.wait:
        summary["wait"] = wait_for(client, paper, args.timeout, quiet=args.json)
    return summary


def show_upload(result: dict) -> str:
    paper = result["paper"]
    head = "这份文件以前上传过，" if result["duplicate"] else "已上传，"
    text = f"{head}试卷编号 {short(paper['id'])}（{paper['name']}），状态：{paper['status_label']}。"
    if "wait" in result:
        text += "\n" + show_wait(result["wait"])
    else:
        plan = paper.get("processing_plan") or {}
        if result.get("archive_only") or plan.get("archive_only"):
            text += (
                f"\n已仅收档（archive_only），跳过切题与识读队列；原卷已就绪，可随时在软件浏览原页或按需用 "
                f"`tiyouju pages {short(paper['id'])}` / `tiyouju cut {short(paper['id'])}` 抽取单题。"
            )
        elif plan.get("scan_only"):
            text += f"\n已启用仅扫描模式（scan_only）；就绪后可用 `tiyouju blocks {short(paper['id'])} --json` 或 `tiyouju pages {short(paper['id'])} --grid` 探查并切题。"
        elif plan.get("cut_only"):
            text += f"\n已启用只切题模式（cut_only）；`tiyouju wait {short(paper['id'])}` 等切完，用 `tiyouju cards {short(paper['id'])} --json` 复核跨页/双栏/漏切与配图，需要转文字的题用 `tiyouju read-cuts {short(paper['id'])}`。"
        elif plan.get("word_direct"):
            text += f"\n已从 Word 原件直接提取题面与答案解析，可用 `tiyouju cards {short(paper['id'])}` 对照原卷核对。"
        elif plan.get("mode") == "manual":
            text += "\n原卷已在本机准备好，可在软件中手工框题或由助手 `tiyouju pages`/`cut`；没有发起识读。"
        else:
            text += f"\n用 `tiyouju wait {short(paper['id'])}` 等它读完。"
    return text


WAIT_STALL_THRESHOLD_SECONDS = 90


def _remaining_source_image_count(questions: list[dict]) -> int:
    return sum(1 for question in questions if (question.get("body_mode") or "text") == "source_image")


def wait_for(client: Client, paper: dict, timeout: float, quiet: bool = False, interval: float = 5) -> dict:
    now = time.monotonic()
    deadline = now + max(1, timeout)
    last_progress_at = now
    last_signature = None
    last = None
    while True:
        detail = paper_detail(client, paper)
        current = detail["paper"]
        questions = detail.get("questions", [])
        status = current.get("status")
        remaining_source_image_count = _remaining_source_image_count(questions)
        signature = (status, current.get("progress") or 0, current.get("total") or 0, remaining_source_image_count)
        now = time.monotonic()
        if last_signature is None or signature != last_signature:
            last_signature = signature
            last_progress_at = now
        stalled_seconds = int(max(0, now - last_progress_at))
        stalled = stalled_seconds >= WAIT_STALL_THRESHOLD_SECONDS
        line = f"{current.get('status_label')} {current.get('progress') or 0}/{current.get('total') or '?'}"
        if line != last and not quiet:
            print(f"  … {line}", file=sys.stderr, flush=True)
            last = line
        if status == "ready":
            cards = [card_summary(question) for question in questions]
            return {
                "paper": paper_summary(current),
                "done": True,
                "stage": status,
                "cards": len(cards),
                "todo": sum(card["needs_check"] for card in cards),
                "green": sum(matches_filter(question, "green") for question in questions),
                "remaining_source_image_count": remaining_source_image_count,
                "stalled_seconds": stalled_seconds,
                "stalled": stalled,
            }
        if status == "failed":
            raise CliError(f"这份试卷处理失败：{current.get('error') or '原因不明'}。可以让使用者在软件里点“重试”。")
        if status == "needs_grouping":
            raise CliError(
                "这份资料的题号重复或重新开始了，需要确认是一份资料还是几份。"
                "确认是同一份资料可运行 `tiyouju confirm-structure " + short(current["id"]) + "`"
                "（MCP `confirm_paper_structure`）；确实是几份资料需要使用者在软件里拆分。",
                EXIT_NEEDS_USER,
            )
        if current.get("recoverable_pause"):
            raise CliError("读题服务的额度用完了，已暂停。请使用者充值或换密钥后在软件里继续。", EXIT_NEEDS_USER)
        if now >= deadline:
            return {
                "paper": paper_summary(current),
                "done": False,
                "stage": status or "",
                "remaining_source_image_count": remaining_source_image_count,
                "stalled_seconds": stalled_seconds,
                "stalled": stalled,
            }
        time.sleep(interval)


def cmd_wait(client: Client, args) -> dict:
    return wait_for(client, find_paper(client, args.paper), args.timeout, quiet=args.json)


def show_wait(result: dict) -> str:
    paper = result["paper"]
    remaining = int(result.get("remaining_source_image_count") or 0)
    stalled_seconds = int(result.get("stalled_seconds") or 0)
    if not result["done"]:
        extra = []
        if remaining > 0:
            extra.append(f"剩余原图题 {remaining} 道")
        if result.get("stalled"):
            extra.append(f"已停滞 {stalled_seconds} 秒")
        suffix = f"（{'，'.join(extra)}）" if extra else ""
        return f"{short(paper['id'])} 还在处理（{paper['status_label']}）{suffix}，再运行一次 wait 接着等。"
    if paper.get("processing_plan", {}).get("mode") == "manual":
        return f"{short(paper['id'])} 原卷准备好了：{result['cards']} 道手工题，需核对 {result['todo']} 道。可以继续手工框题和配图。"
    extra = f"（仍有 {remaining} 道原图题待识读）" if remaining > 0 else ""
    return (
        f"{short(paper['id'])} 读完了：{result['cards']} 道题，需逐题核对 {result['todo']} 道，"
        f"绿卡 {result['green']} 道{extra}，仍须对照原卷。下一步：`tiyouju cards {short(paper['id'])} --filter todo`。"
    )


def summarize_cards(cards: list[dict]) -> dict:
    """统计试卷题卡的状态大盘与疑点分类。"""
    from collections import Counter

    total = len(cards)
    human_approved = sum(1 for c in cards if c.get("approved_by") == "human")
    ai_approved = sum(1 for c in cards if c.get("approved_by") == "ai")
    approved = human_approved + ai_approved
    todo = sum(1 for c in cards if c.get("needs_check"))
    green = sum(1 for c in cards if not c.get("approved_by") and c.get("state") == "green" and not c.get("needs_check"))
    published = sum(1 for c in cards if c.get("published"))

    type_blocked_cnt = sum(1 for c in cards if c.get("type_blocked"))
    # 只数真正的配图疑点（figure_status），不把"MinerU 切题原图卡""已确认无图"等标记算成配图问题
    figure_issues_cnt = sum(1 for c in cards if c.get("figure_status") in FIGURE_BLOCKS)
    source_image_cnt = sum(1 for c in cards if c.get("body_mode") == "source_image")

    issue_counter: Counter[str] = Counter()
    for c in cards:
        for iss in c.get("issues", []):
            issue_counter[str(iss)] += 1

    return {
        "total": total,
        "approved": approved,
        "human_approved": human_approved,
        "ai_approved": ai_approved,
        "todo": todo,
        "green": green,
        "published": published,
        "type_blocked": type_blocked_cnt,
        "figure_issues": figure_issues_cnt,
        "source_image_mode": source_image_cnt,
        "top_issues": issue_counter.most_common(5),
    }


def cmd_cards(client: Client, args) -> dict:
    paper = find_paper(client, args.paper)
    detail = paper_detail(client, paper)
    all_cards = [
        card_summary(question) for question in detail.get("questions", []) if matches_filter(question, args.filter)
    ]
    summary = summarize_cards(all_cards)
    only_summary = getattr(args, "summary", False)
    return {
        "paper": paper_summary(detail["paper"]),
        "filter": args.filter,
        "summary": summary,
        "cards": [] if only_summary else all_cards,
    }


def approval_label(card: dict) -> str:
    if card["approved_by"] == "human":
        return "人工通过"
    if card["approved_by"] == "ai":
        return f"{card['approval_agent'] or 'AI'} 通过"
    return ""


def show_cards(result: dict) -> str:
    paper = result["paper"]
    summary = result.get("summary")
    count_str = f"{summary['total']} 道" if summary else f"{len(result['cards'])} 道"
    lines = [f"{short(paper['id'])} {paper['name']}：{count_str}（筛选：{result['filter']}）"]
    if summary:
        lines.append(
            f"  审核状态：已通过 {summary['approved']}（人工 {summary['human_approved']} / AI {summary['ai_approved']}），"
            f"待核对 {summary['todo']}，就绪绿卡 {summary['green']}，已入库 {summary['published']}"
        )
        blocks = []
        if summary.get("type_blocked"):
            blocks.append(f"题型未定 {summary['type_blocked']} 道")
        if summary.get("figure_issues"):
            blocks.append(f"配图待确认 {summary['figure_issues']} 道")
        if summary.get("source_image_mode"):
            blocks.append(f"原图题 {summary['source_image_mode']} 道")
        if blocks:
            lines.append("  拦截疑点：" + "，".join(blocks))
        if summary.get("top_issues"):
            lines.append("  高频疑点：")
            for issue, count in summary["top_issues"][:5]:
                lines.append(f"    - {issue} ({count} 道)")
    for card in result.get("cards", []):
        state = approval_label(card) or STATES.get(card["state"], card["state"])
        group = f"[{card['group']}] " if card["group"] else ""
        caption = "原卷图片题" if card.get("body_mode") == "source_image" else first_line(card["stem"], 46)
        lines.append(f"  第 {card['number']} 题 {group}#{card['id']}  {state}  {caption}")
        for issue in card["issues"][:3]:
            lines.append(f"      ! {issue}")
    return "\n".join(lines)


def images_dir(paper: dict, out: str | None) -> Path:
    folder = Path(out).expanduser() if out else Path(tempfile.gettempdir()) / "tiyouju" / short(paper["id"])
    folder.mkdir(parents=True, exist_ok=True)
    return folder


def card_detail(client: Client, paper_ref: str, card_ref: str, out: str | None = None, images: bool = True) -> dict:
    paper = find_paper(client, paper_ref)
    detail = paper_detail(client, paper)
    return card_detail_from_detail(client, detail, card_ref, out=out, images=images)


def card_detail_from_detail(
    client: Client, detail: dict, card_ref: str, out: str | None = None, images: bool = True
) -> dict:
    """Same as ``card_detail`` but reuses an already-loaded paper detail (多题一次导出时少查几遍库)."""
    question = find_card(detail, card_ref)
    reads = question.get("reads") or {}
    result = {
        **card_summary(question),
        "paper": paper_summary(detail["paper"]),
        "options": question.get("options") or {},
        "answer": question.get("answer") or "",
        "analysis": question.get("analysis") or "",
        "figure_reason": (question.get("figure_review") or {}).get("reason", ""),
        "candidates": candidates(question),
        "figure_slots": [figure.get("slot", "stem") for figure in question.get("figures") or []],
        "readings": {
            name: {
                "stem": (reads.get(name) or {}).get("stem", ""),
                "options": (reads.get(name) or {}).get("options") or {},
            }
            for name in ("a", "b", "c")
            if (reads.get(name) or {}).get("stem")
        },
        "images": {},
    }
    if images:
        folder = images_dir(detail["paper"], out)
        tag = f"q{question.get('number')}-{question['id']}"
        crop = folder / f"{tag}-crop.png"
        crop.write_bytes(client.get_bytes(f"/api/questions/{question['id']}/crop"))
        result["images"]["crop"] = str(crop)
        if result["candidates"]:
            marked = folder / f"{tag}-candidates.png"
            marked.write_bytes(client.get_bytes(f"/api/questions/{question['id']}/crop?marks=1"))
            result["images"]["candidates"] = str(marked)
        figures = []
        for index, _figure in enumerate(question.get("figures") or []):
            target = folder / f"{tag}-figure{index + 1}.png"
            target.write_bytes(client.get_bytes(f"/api/questions/{question['id']}/figures/{index}"))
            figures.append(str(target))
        result["images"]["figures"] = figures
        if question.get("body_mode") == "source_image":
            fragments = []
            for index, _fragment in enumerate(question.get("question_images") or []):
                target = folder / f"{tag}-question{index + 1}.png"
                target.write_bytes(client.get_bytes(f"/api/questions/{question['id']}/question-images/{index}"))
                fragments.append(str(target))
            result["images"]["question_images"] = fragments
    return result


def cmd_show(client: Client, args) -> dict:
    raw = getattr(args, "card", None)
    refs = [str(ref).strip() for ref in raw if str(ref).strip()] if isinstance(raw, (list, tuple)) else [str(raw)]
    if len(refs) == 1:
        return card_detail(client, args.paper, refs[0], args.out, images=not args.no_images)
    # 多题一次看：试卷详情只取一次，逐题导出原卷裁片/候选图编号/配图。
    paper = find_paper(client, args.paper)
    detail = paper_detail(client, paper)
    cards = [
        card_detail_from_detail(client, detail, ref, out=args.out, images=not args.no_images)
        for ref in refs
        if ref
    ]
    return {"paper": paper_summary(detail["paper"]), "cards": cards}


def show_card(result: dict) -> str:
    if isinstance(result.get("cards"), list):
        paper = result.get("paper") or {}
        header = f"{short(paper.get('id', ''))} {paper.get('name', '')}：共 {len(result['cards'])} 道题".strip()
        return header + "\n\n" + "\n\n".join(show_card(card) for card in result["cards"])
    lines = [
        f"第 {result['number']} 题 #{result['id']}  {TYPES.get(result['type'], result['type'])}  "
        f"{approval_label(result) or STATES.get(result['state'], result['state'])}"
    ]
    if result.get("origin"):
        lines.append(f"题源：{result['origin']}（题干前印的出处，单独存放）")
    for link in result.get("links") or []:
        if not isinstance(link, dict) or not link.get("url"):
            continue
        extra = link_suffix(link)
        lines.append(f"链接：{link['url']}" + (f"（{extra}）" if extra else ""))
    if result.get("display_name"):
        lines.append(f"名称：{result['display_name']}")
    if result.get("note"):
        lines.append(f"备注：{result['note']}")
    if result.get("body_mode") == "source_image":
        lines.append("题面：原卷图片题，按下列片段顺序核对；可以后补识读文字。")
    else:
        lines += [f"题干：{result['stem'] or '（空）'}"]
    for key, value in result["options"].items():
        lines.append(f"  {key}. {value}")
    if result["answer"]:
        lines.append(f"答案：{result['answer']}")
    if result["analysis"]:
        lines.append(f"解析：{result['analysis']}")
    for issue in result["issues"]:
        lines.append(f"! {issue}")
    if len({reading["stem"] for reading in result["readings"].values()}) > 1:
        lines.append("几次识读（写法不同不一定是错，以原卷为准）：")
        for name, reading in result["readings"].items():
            options = "；".join(f"{key}.{value}" for key, value in reading["options"].items())
            lines.append(f"  [{name}] {reading['stem']}" + (f"  {options}" if options else ""))
    if result["candidates"] or result["figure_slots"]:
        lines.append(f"配图：{len(result['figure_slots'])} 张（{result['figure_reason'] or result['figure_status']}）")
        for item in result["candidates"]:
            used = (
                f"→ 用作{'题干' if item['used_as'] == 'stem' else '选项' + item['used_as']}"
                if item["used_as"]
                else "→ 没用上"
            )
            lines.append(
                f"  图{item['number']}（候选图编号截图里蓝框上的 {item['number']}）：第 {item['page']} 页 {used}"
            )
    images = result.get("images") or {}
    if images:
        lines.append("图片（请打开看）：")
        lines.append(f"  原卷截图：{images['crop']}")
        for index, path in enumerate(images.get("question_images") or [], 1):
            lines.append(f"  题目片段 {index}：{path}")
        if images.get("candidates"):
            lines.append(f"  候选图编号：{images['candidates']}")
        for path in images.get("figures") or []:
            lines.append(f"  配图：{path}")
    return "\n".join(lines)


def read_text_arg(value: str | None, file: str | None) -> str | None:
    if file:
        return Path(file).expanduser().read_text(encoding="utf-8-sig")
    if value == "-":
        return sys.stdin.read()
    return value


def guard_human(question: dict, force: bool) -> None:
    if approval(question) == "human" and not force:
        raise CliError(
            "这道题使用者已经人工通过了。除非使用者让你改，否则不要动它（确实要改就加 --force）。", EXIT_NEEDS_USER
        )


def _fix_single_card(client: Client, question: dict, args) -> dict:
    stem = read_text_arg(args.stem, args.stem_file)
    options = dict(question.get("options") or {})
    for item in args.option or []:
        key, sep, value = item.partition("=")
        key = key.strip().upper()
        if not sep or key not in OPTION_KEYS:
            raise CliError(f"--option 写成 A=内容（A 到 E），收到的是“{item}”")
        options[key] = value
    for key in args.clear_option or []:
        options.pop(key.strip().upper(), None)
    kind = args.type or question.get("question_type")
    if kind not in TYPES:
        raise CliError("--type 只能是 " + "、".join(TYPES))
    origin = getattr(args, "origin", None)
    section = getattr(args, "section", None)
    link_values = getattr(args, "link", None) or []
    clear_links = bool(getattr(args, "clear_links", False))
    if clear_links and link_values:
        raise CliError("--clear-links 和 --link 不能同时用")
    links_given = bool(link_values or clear_links)

    def link_payload():
        return link_payload_from_values(link_values)

    def save_links():
        return client.post(
            f"/api/questions/{question['id']}/links",
            {"links": [] if clear_links else link_payload(), "by": "ai", "agent": client.agent},
        )["question"]

    text_given = any(value is not None for value in (stem, args.answer, args.analysis, origin)) or bool(
        args.option or args.clear_option
    )
    links_only = links_given and not text_given and not args.type and section is None
    # 链接是题卡元数据，改它不动题面；人工通过的题也不必为换链接加 --force。
    guard_human(question, bool(args.force) or links_only)
    if links_only:
        saved = save_links()
        return {"saved": True, **card_summary(saved), "options": saved.get("options") or {}}
    if args.type and not text_given and section is None:
        # Only the type: keep the text, its reading record and the other reminders.
        if args.type == "unknown":
            raise CliError("请选一个题型：" + "、".join(DECIDED_TYPES))
        saved = client.post(
            f"/api/questions/{question['id']}/type", {"question_type": args.type, "by": "ai", "agent": client.agent}
        )["question"]
        if links_given:
            saved = save_links()
        return {"saved": True, **card_summary(saved), "options": saved.get("options") or {}}
    if section is not None and not text_given and not args.type:
        saved = client.post(
            f"/api/questions/{question['id']}/section",
            {"section": section, "by": "ai", "agent": client.agent, "force": bool(args.force)},
        )["question"]
        if links_given:
            saved = save_links()
        return {"saved": True, **card_summary(saved), "options": saved.get("options") or {}}
    body = {
        "stem": stem if stem is not None else question.get("stem", ""),
        "options": {key: value for key, value in options.items() if str(value).strip()},
        "question_type": kind,
        "answer": args.answer if args.answer is not None else question.get("answer", ""),
        "analysis": read_text_arg(args.analysis, None) if args.analysis is not None else question.get("analysis", ""),
        "approve": False,
        "by": "ai",
        "agent": client.agent,
    }
    if origin is not None:
        body["origin"] = origin
    if section is not None:
        body["section"] = section
    saved = client.post(f"/api/questions/{question['id']}/text", body)["question"]
    if links_given:
        saved = save_links()
    return {"saved": True, **card_summary(saved), "options": saved.get("options") or {}}


def cmd_fix(client: Client, args) -> dict:
    paper = find_paper(client, args.paper)
    detail = paper_detail(client, paper)
    question = find_card(detail, args.card)
    return _fix_single_card(client, question, args)


def _load_batch_fix_items(args) -> list[dict]:
    items = getattr(args, "items", None)
    if items is not None:
        if not isinstance(items, list) or not items:
            raise CliError("items 必须是非空数组。")
        if len(items) > 500:
            raise CliError("单次最多批量修改 500 道草稿题。")
        return items
    file_arg = getattr(args, "file", None)
    if not file_arg:
        raise CliError("请提供 --file JSON 路径或 items 数组。")
    raw_text = sys.stdin.read() if file_arg == "-" else Path(file_arg).expanduser().read_text(encoding="utf-8")
    try:
        parsed = json.loads(raw_text)
    except ValueError as err:
        raise CliError(f"JSON 格式有误：{err}") from err
    if isinstance(parsed, dict):
        parsed = parsed.get("items")
    if not isinstance(parsed, list) or not parsed:
        raise CliError("批量修改文件须为非空数组，或包含非空 items 数组的对象。")
    if len(parsed) > 500:
        raise CliError("单次最多批量修改 500 道草稿题。")
    return parsed


def _is_published_card(question: dict) -> bool:
    return bool(question.get("publication") or question.get("published"))


def cmd_batch_fix(client: Client, args) -> dict:
    import argparse

    items = _load_batch_fix_items(args)
    paper = find_paper(client, args.paper)
    detail = paper_detail(client, paper)
    default_force = bool(getattr(args, "force", False))
    results: list[dict] = []
    updated: list[dict] = []
    failed: list[dict] = []
    skipped_published_count = 0

    for idx, raw_item in enumerate(items, start=1):
        if not isinstance(raw_item, dict):
            entry = {"index": idx, "card": "", "ok": False, "code": "invalid_item", "error": "条目必须是对象。"}
            results.append(entry)
            failed.append(entry)
            continue
        card_ref = str(raw_item.get("card") or "").strip()
        if not card_ref:
            entry = {"index": idx, "card": "", "ok": False, "code": "missing_card", "error": "缺少 card 题号或 #id。"}
            results.append(entry)
            failed.append(entry)
            continue
        try:
            question = find_card(detail, card_ref)
        except CliError as err:
            entry = {
                "index": idx,
                "card": card_ref,
                "ok": False,
                "code": err.error_code or "card_not_found",
                "error": str(err),
            }
            results.append(entry)
            failed.append(entry)
            continue

        if _is_published_card(question):
            skipped_published_count += 1
            entry = {
                "index": idx,
                "card": card_ref,
                "id": question.get("id"),
                "number": question.get("number"),
                "ok": False,
                "code": "published_card_readonly",
                "error": "这道题已入库，batch_fix_cards 仅允许修改草稿题；已入库题请改用 propose_question_change 提提案。",
            }
            results.append(entry)
            failed.append(entry)
            continue

        raw_options = raw_item.get("options")
        if raw_options is not None and not isinstance(raw_options, dict):
            entry = {
                "index": idx,
                "card": card_ref,
                "id": question.get("id"),
                "ok": False,
                "code": "invalid_options",
                "error": "options 必须是选项字母到内容的对象。",
            }
            results.append(entry)
            failed.append(entry)
            continue
        options_dict = raw_options or {}
        item_ns = argparse.Namespace(
            stem=raw_item.get("stem"),
            stem_file=None,
            option=[f"{key}={value}" for key, value in options_dict.items() if str(value).strip()],
            clear_option=[key for key, value in options_dict.items() if not str(value).strip()],
            type=raw_item.get("type"),
            answer=raw_item.get("answer"),
            analysis=raw_item.get("analysis"),
            origin=raw_item.get("origin"),
            section=raw_item.get("section"),
            link=raw_item.get("links") or [],
            clear_links=bool(raw_item.get("clear_links", False)),
            force=bool(raw_item.get("force", default_force)),
        )
        try:
            saved = _fix_single_card(client, question, item_ns)
        except CliError as err:
            entry = {
                "index": idx,
                "card": card_ref,
                "id": question.get("id"),
                "number": question.get("number"),
                "ok": False,
                "code": err.error_code or "fix_failed",
                "error": str(err),
            }
            results.append(entry)
            failed.append(entry)
            continue
        entry = {"index": idx, "card": card_ref, "ok": True, **saved}
        results.append(entry)
        updated.append(entry)

    return {
        "paper": paper_summary(paper),
        "total": len(items),
        "updated_count": len(updated),
        "failed_count": len(failed),
        "skipped_published_count": skipped_published_count,
        "results": results,
        "updated": updated,
        "failed": failed,
    }


def show_batch_fix(result: dict) -> str:
    head = (
        f"批量修改草稿题完成：共 {result['total']} 条，成功 {result['updated_count']} 条，"
        f"失败/跳过 {result['failed_count']} 条"
    )
    if result.get("skipped_published_count"):
        head += f"（其中已入库跳过 {result['skipped_published_count']} 条）"
    lines = [head + "。"]
    for item in result.get("failed") or []:
        lines.append(f"  - 第 {item.get('index')} 项（{item.get('card') or '?'}）：{item.get('error')}")
    return "\n".join(lines)


def show_fix(result: dict) -> str:
    text = f"第 {result['number']} 题已保存。现在：{STATES.get(result['state'], result['state'])}"
    if result["issues"]:
        text += "；还有：" + "；".join(result["issues"])
    return text + "。再用 show 看一眼，确认无误后 approve。"


def parse_uses(values: list[str]) -> list[tuple[int, str]]:
    uses = []
    for value in values:
        for piece in value.replace("，", ",").split(","):
            piece = piece.strip()
            if not piece:
                continue
            number, _sep, slot = piece.partition(":")
            slot = slot.strip() or "stem"
            slot = slot if slot == "stem" else slot.upper()
            try:
                uses.append((int(number.strip().removeprefix("图")), slot))
            except ValueError:
                raise CliError(f"--use 写成 1 或 1:stem、2:A（图的编号:用在哪），收到的是“{piece}”") from None
            if slot not in SLOTS:
                raise CliError(f"配图只能用在 stem（题干）或 A–E 选项，收到的是“{slot}”")
    return uses


def parse_indexed_values(values: list[str] | None, flag_name: str, *, split_commas: bool = True) -> dict[int, str]:
    parsed: dict[int, str] = {}
    for value in values or []:
        if not isinstance(value, str):
            raise CliError(f"{flag_name} 写成 编号=值，例如 1=62mm")
        pieces = value.replace("，", ",").split(",") if split_commas else [value]
        for raw_piece in pieces:
            piece = raw_piece.strip() if split_commas else raw_piece
            if not piece:
                continue
            if "=" not in piece:
                raise CliError(f"{flag_name} 写成 编号=值，收到的是“{piece}”")
            raw_num, _, text = piece.partition("=")
            try:
                num = int(raw_num.strip().removeprefix("图"))
            except ValueError:
                raise CliError(f"{flag_name} 的编号必须是正整数，收到的是“{raw_num}”") from None
            if num < 1:
                raise CliError(f"{flag_name} 的编号必须从 1 开始，收到的是“{raw_num}”")
            parsed[num] = text.strip() if split_commas else text
    return parsed


def parse_indexed_bools(values: list[str] | None, flag_name: str) -> dict[int, bool]:
    raw_map = parse_indexed_values(values, flag_name, split_commas=True)
    result: dict[int, bool] = {}
    for num, text in raw_map.items():
        low = text.strip().lower()
        if low in {"1", "true", "yes", "on"}:
            result[num] = True
        elif low in {"0", "false", "no", "off", ""}:
            result[num] = False
        else:
            raise CliError(f"{flag_name} 的值应为 true 或 false，收到的是“{text}”")
    return result


def parse_captions(values: list[str] | None) -> dict[int, str]:
    captions: dict[int, str] = {}
    for value in values or []:
        if not isinstance(value, str) or "=" not in value:
            raise CliError("--caption 写成 编号=图下小字，例如 1=甲图 或 1= 清空")
        raw_num, _, text = value.partition("=")
        try:
            num = int(raw_num.strip().removeprefix("图"))
        except ValueError:
            raise CliError(f"--caption 的编号必须是正整数，收到的是“{raw_num}”") from None
        if num < 1:
            raise CliError(f"--caption 的编号必须从 1 开始，收到的是“{raw_num}”")
        captions[num] = text
    return captions


def _existing_image_file(raw_text: str, flag_name: str) -> Path:
    text = raw_text.strip().strip('"')
    if not text:
        raise CliError(f"{flag_name} 缺少本地图片路径，例如 1=清稿.png")
    path = Path(text).expanduser()
    if not path.is_file():
        raise CliError(f"找不到图片文件：{path}")
    return path


def parse_replace_figures(values: list[str] | None) -> dict[int, Path]:
    parsed: dict[int, Path] = {}
    for value in values or []:
        if not isinstance(value, str) or "=" not in value:
            raise CliError(f"--replace-figure 写成 序号=本地图片，收到的是“{value}”（如 1=清稿.png）")
        raw_num, _, raw_path = value.partition("=")
        try:
            num = int(raw_num.strip().removeprefix("图"))
        except ValueError:
            raise CliError(f"--replace-figure 的序号必须是正整数，收到的是“{raw_num}”") from None
        if num < 1:
            raise CliError(f"--replace-figure 的序号必须从 1 开始，收到的是“{raw_num}”")
        parsed[num] = _existing_image_file(raw_path, "--replace-figure")
    return parsed


def parse_add_figures(values: list[str] | None) -> list[tuple[str, Path]]:
    parsed: list[tuple[str, Path]] = []
    for value in values or []:
        if not isinstance(value, str) or "=" not in value:
            raise CliError(f"--add-figure 写成 位置=本地图片，收到的是“{value}”（如 stem=清稿.png 或 A=清稿.png）")
        raw_slot, _, raw_path = value.partition("=")
        slot = raw_slot.strip()
        slot = slot if slot == "stem" else slot.upper()
        if slot not in SLOTS:
            raise CliError(f"配图只能用在 stem（题干）或 A–E 选项，收到的是“{raw_slot}”")
        parsed.append((slot, _existing_image_file(raw_path, "--add-figure")))
    return parsed


def _published_figure_replacement(figure: dict, uploaded_asset: str) -> dict:
    entry = {"uploaded_asset": uploaded_asset, "slot": figure.get("slot") or "stem"}
    for key in (
        "layout",
        "caption",
        "number",
        "width_mm",
        "align",
        "anchor",
        "anchor_host",
        "row_group",
        "span_columns",
    ):
        if key in figure and figure[key] is not None:
            entry[key] = figure[key]
    return entry


def _column_width_mm(paper_size: str = "a4", columns: int | None = None, seal_line: bool = False) -> float:
    size = (paper_size or "a4").strip().lower()
    col_count = (2 if size == "a3" else 1) if columns is None else int(columns)
    if size == "a3" and col_count == 2:
        return 180.0 if seal_line else 184.0
    if size == "a3" and col_count == 1:
        return 374.0 if seal_line else 384.0
    if size == "a4" and col_count == 2:
        return 80.0 if seal_line else 84.0
    return 168.0 if seal_line else 178.0


def _parse_published_width_mm(raw, *, col_width_mm: float = 178.0) -> float | None:
    if raw is None:
        return None
    if isinstance(raw, (int, float)) and not isinstance(raw, bool):
        return round(float(raw), 1)
    text = str(raw).strip().lower()
    if not text or text == "auto":
        return None
    if text.endswith("%"):
        try:
            pct = float(text[:-1].strip())
        except ValueError:
            raise CliError(f"配图宽度格式不正确：{raw}") from None
        if pct <= 0 or pct > 100:
            raise CliError(f"配图百分比宽度 {raw} 超出合法范围（0%–100%）。")
        return round(col_width_mm * pct / 100.0, 1)
    if text.endswith("mm"):
        text = text[:-2].strip()
    try:
        return round(float(text), 1)
    except ValueError:
        raise CliError(f"配图宽度格式不正确：{raw}") from None


def _apply_published_figure_overrides(
    entry: dict,
    *,
    caption: str | None = None,
    has_caption: bool = False,
    layout_fields: dict,
    col_width_mm: float = 178.0,
) -> None:
    if has_caption:
        entry["caption"] = caption or ""
    if "width" in layout_fields:
        entry["width_mm"] = _parse_published_width_mm(layout_fields["width"], col_width_mm=col_width_mm)
    if "number" in layout_fields:
        entry["number"] = layout_fields["number"]
    if "span_columns" in layout_fields:
        entry["span_columns"] = bool(layout_fields["span_columns"])
    if "after" in layout_fields:
        entry["anchor"] = layout_fields["after"]
    if "row" in layout_fields:
        entry["row_group"] = layout_fields["row"]

    has_mode = "mode" in layout_fields
    has_align = "align" in layout_fields
    if has_mode or has_align:
        raw_mode = str(layout_fields.get("mode") or "").strip().lower() if has_mode else ""
        raw_align = str(layout_fields.get("align") or "").strip().lower() if has_align else ""
        if has_align and raw_align not in {"", "left", "center", "right"}:
            raise CliError(f"配图对齐仅支持 left、center 或 right，收到的是“{layout_fields.get('align')}”。")
        if has_mode:
            if raw_mode in {"wrap", "float"}:
                if raw_align == "center":
                    raise CliError("环绕模式（wrap）仅支持 align=left 或 align=right。")
                entry["layout"] = raw_align if raw_align in {"left", "right"} else "right"
                entry.pop("align", None)
            elif raw_mode in {"block", "auto"}:
                entry["layout"] = raw_mode
                if has_align:
                    entry["align"] = raw_align or None
            elif raw_mode in {"left", "right"}:
                entry["layout"] = raw_mode
                entry.pop("align", None)
            else:
                raise CliError(
                    f"配图排法仅支持 auto、block、wrap、float、left 或 right，收到的是“{layout_fields.get('mode')}”。"
                )
        else:
            current_layout = str(entry.get("layout") or "")
            if current_layout in {"left", "right"}:
                if raw_align in {"left", "right"}:
                    entry["layout"] = raw_align
                    entry.pop("align", None)
                elif raw_align == "center":
                    entry["layout"] = "block"
                    entry["align"] = "center"
                else:
                    entry["align"] = None
            else:
                entry["align"] = raw_align or None


def _collect_upload_patch_indices(captions: dict[int, str], layout_maps: tuple[tuple[str, dict], ...]) -> list[int]:
    return sorted({*captions, *(idx for _, mapping in layout_maps for idx in mapping)})


def _save_draft_uploaded_figures(
    client: Client,
    question: dict,
    replace_files: dict[int, Path],
    add_files: list[tuple[str, Path]],
    *,
    captions: dict[int, str] | None = None,
    layout_maps: tuple[tuple[str, dict], ...] = (),
    paper_size: str = "a4",
    columns: int | None = None,
    seal_line: bool = False,
    tag: dict | None = None,
) -> dict:
    existing = question.get("figures") or []
    captions = captions or {}
    for index in sorted(replace_files):
        if index > len(existing):
            raise CliError(f"第 {question['number']} 题当前只有 {len(existing)} 张配图，没有第 {index} 张。")
    total_after = len(existing) + len(add_files)
    patch_indices = _collect_upload_patch_indices(captions, layout_maps)
    for idx in patch_indices:
        if idx > total_after:
            raise CliError(f"第 {question['number']} 题换图后共有 {total_after} 张配图，没有第 {idx} 张。")
    saved = question
    for index, path in sorted(replace_files.items()):
        resp = client.upload_image(
            f"/api/questions/{question['id']}/figures/upload", path, {"replace_index": str(index - 1)}
        )
        saved = resp["question"]
    for slot, path in add_files:
        resp = client.upload_image(f"/api/questions/{question['id']}/figures/upload", path, {"slot": slot})
        saved = resp["question"]
    if patch_indices:
        patches = []
        for idx in patch_indices:
            patch: dict = {"index": idx - 1}
            if idx in captions:
                patch["caption"] = captions[idx]
            for field_name, mapping in layout_maps:
                if idx in mapping:
                    patch[field_name] = mapping[idx]
            patches.append(patch)
        body = {
            "figures": patches,
            "strict_anchors": True,
            "paper_size": paper_size,
            "seal_line": seal_line,
            **(tag or {}),
        }
        if columns is not None:
            body["columns"] = columns
        resp = client.post(f"/api/questions/{question['id']}/figure-display", body)
        saved = resp["question"]
    return {
        "saved": True,
        "uploaded": True,
        "published": False,
        "replaced": sorted(replace_files),
        "added": [slot for slot, _path in add_files],
        **card_summary(saved),
        "figure_reason": (saved.get("figure_review") or {}).get("reason", ""),
    }


def _save_published_uploaded_figures(
    client: Client,
    question: dict,
    publication_id: str,
    replace_files: dict[int, Path],
    add_files: list[tuple[str, Path]],
    *,
    captions: dict[int, str] | None = None,
    layout_maps: tuple[tuple[str, dict], ...] = (),
    paper_size: str = "a4",
    columns: int | None = None,
    seal_line: bool = False,
) -> dict:
    info = client.get(f"/api/library/{publication_id}/question")
    if not info.get("editable"):
        raise CliError(f"这道入库题现在不能改配图：{info.get('reason') or '请重新打开题目'}")
    figures = info.get("figures") or []
    captions = captions or {}
    for index in sorted(replace_files):
        if index > len(figures):
            raise CliError(f"第 {question['number']} 题当前只有 {len(figures)} 张配图，没有第 {index} 张。")
    for slot, _path in add_files:
        if (info.get("body_mode") or "text") == "source_image":
            raise CliError("原图题没有独立配图，不能另加配图。")
        if slot not in SLOTS:
            raise CliError(f"配图只能用在 stem（题干）或 A–E 选项，收到的是“{slot}”")
    total_after = len(figures) + len(add_files)
    patch_indices = _collect_upload_patch_indices(captions, layout_maps)
    for idx in patch_indices:
        if idx > total_after:
            raise CliError(f"第 {question['number']} 题换图后共有 {total_after} 张配图，没有第 {idx} 张。")
    col_width_mm = _column_width_mm(paper_size=paper_size, columns=columns, seal_line=seal_line)
    # Validate layout overrides before uploading any files
    per_index_overrides: dict[int, dict] = {}
    for idx in patch_indices:
        layout_fields = {field_name: mapping[idx] for field_name, mapping in layout_maps if idx in mapping}
        per_index_overrides[idx] = layout_fields
        probe: dict = {}
        if idx <= len(figures) and isinstance(figures[idx - 1], dict):
            probe["layout"] = figures[idx - 1].get("layout")
        _apply_published_figure_overrides(
            probe,
            caption=captions.get(idx),
            has_caption=idx in captions,
            layout_fields=layout_fields,
            col_width_mm=col_width_mm,
        )
    uploaded: dict[int, dict] = {}
    for index, path in sorted(replace_files.items()):
        figure = figures[index - 1] if isinstance(figures[index - 1], dict) else {}
        slot = figure.get("slot") if figure.get("slot") in SLOTS else "stem"
        resp = client.upload_image(f"/api/library/{publication_id}/question-figures", path, {"slot": slot})
        asset = (resp.get("figure") or {}).get("uploaded_asset") or ""
        if not asset:
            raise CliError("图片上传失败：后台没有返回可用的配图文件。")
        uploaded[index] = _published_figure_replacement(figure, asset)
    added: list[dict] = []
    for slot, path in add_files:
        resp = client.upload_image(f"/api/library/{publication_id}/question-figures", path, {"slot": slot})
        asset = (resp.get("figure") or {}).get("uploaded_asset") or ""
        if not asset:
            raise CliError("图片上传失败：后台没有返回可用的配图文件。")
        added.append({"uploaded_asset": asset, "slot": slot, "layout": "auto"})
    payload_figures: list[dict] = []
    for index, figure in enumerate(figures, 1):
        if index in uploaded:
            payload_figures.append(uploaded[index])
            continue
        source = figure if isinstance(figure, dict) else {}
        name = source.get("file")
        if not isinstance(name, str) or not name:
            raise CliError("这道入库题的配图数据不完整，请先在桌面端重新设置配图。")
        payload_figures.append({"file": name, "slot": source.get("slot") or "stem"})
    payload_figures.extend(added)
    for idx in patch_indices:
        _apply_published_figure_overrides(
            payload_figures[idx - 1],
            caption=captions.get(idx),
            has_caption=idx in captions,
            layout_fields=per_index_overrides[idx],
            col_width_mm=col_width_mm,
        )
    body = {
        "revision": info.get("revision"),
        "content_hash": info.get("content_hash"),
        "stem": info.get("stem") or "",
        "options": info.get("options") or {},
        "question_type": info.get("question_type"),
        "body_mode": info.get("body_mode") or "text",
        "figures": payload_figures,
    }
    resp = client.post(f"/api/library/{publication_id}/question", body)
    publication = resp.get("publication") or {}
    content_figures = (publication.get("content") or {}).get("figures") or []
    return {
        "saved": True,
        "uploaded": True,
        "published": True,
        "number": question.get("number"),
        "question_id": question["id"],
        "publication_id": publication.get("id") or publication_id,
        "version": publication.get("version"),
        "figures": len(content_figures),
        "replaced": sorted(replace_files),
        "added": [slot for slot, _path in add_files],
    }


def _normalize_batch_layout_item(raw):
    if not isinstance(raw, dict) or "figures" in raw:
        return raw
    layout_keys = {
        "width",
        "width_mm",
        "mode",
        "layout",
        "align",
        "after",
        "anchor",
        "anchor_host",
        "row",
        "row_group",
        "number",
        "span_columns",
        "caption",
    }
    patch = {key: raw[key] for key in layout_keys if key in raw}
    if not patch:
        return raw
    patch["index"] = raw.get("index", 1)
    card_ref = raw.get("card") if "card" in raw else raw.get("question_id")
    return {"card": card_ref, "figures": [patch]}


def cmd_figures(client: Client, args) -> dict:
    paper = find_paper(client, args.paper)
    tag = {"by": "ai", "agent": client.agent}
    paper_size = getattr(args, "paper_size", None) or "a4"
    columns = getattr(args, "columns", None)
    seal_line = bool(getattr(args, "seal_line", False))

    from_file = getattr(args, "from_file", None)
    direct_items = getattr(args, "items", None)
    raw_card = getattr(args, "card", None)
    if isinstance(raw_card, (list, tuple)):
        card_refs = [str(ref).strip() for ref in raw_card if str(ref).strip()]
    else:
        card_refs = [str(raw_card).strip()] if raw_card else []
    if from_file or direct_items is not None:
        if (
            card_refs
            or getattr(args, "use", None)
            or getattr(args, "keep", False)
            or getattr(args, "none", False)
            or getattr(args, "replace_figure", None)
            or getattr(args, "add_figure", None)
        ):
            raise CliError("批量配图排版（--from-file / items）不能同时指定单题题号或 --use/--keep/--none。")
        if from_file:
            raw_text = (
                sys.stdin.read() if from_file == "-" else Path(from_file).expanduser().read_text(encoding="utf-8-sig")
            )
            try:
                loaded = json.loads(raw_text)
            except json.JSONDecodeError as error:
                raise CliError(f"配图排版 JSON 解析失败：{error}") from None
        else:
            loaded = direct_items
        if isinstance(loaded, list):
            batch_body = {"items": [_normalize_batch_layout_item(entry) for entry in loaded]}
        elif isinstance(loaded, dict):
            raw_items = loaded.get("items")
            if not isinstance(raw_items, list):
                raise CliError("配图排版 JSON 需要为数组，或包含 items 数组字段的对象。")
            batch_body = {**loaded, "items": [_normalize_batch_layout_item(entry) for entry in raw_items]}
        else:
            raise CliError("配图排版 JSON 需要为数组或包含 items 的对象。")
        batch_body.setdefault("paper_size", paper_size)
        if columns is not None:
            batch_body.setdefault("columns", columns)
        if seal_line:
            batch_body.setdefault("seal_line", True)
        batch_body.update(tag)
        resp = client.post(f"/api/papers/{paper['id']}/figure-layout-batch", batch_body)
        return {"batch": True, "saved": int(resp.get("succeeded") or 0) > 0, "paper": paper_summary(paper), **resp}

    if not card_refs:
        raise CliError("请指定题号（或用 --from-file 批量提交整卷配图排版）。")
    if len(card_refs) > 1:
        # 一次确认多道题「没有配图」：只允许 --none，别的配图动作仍是一题一调。
        if not getattr(args, "none", False):
            raise CliError("多个题号只在 --none 批量确认无图时支持；--use/--keep/--replace-figure 请一次传一个题号。")
        if (
            getattr(args, "use", None)
            or getattr(args, "keep", False)
            or getattr(args, "replace_figure", None)
            or getattr(args, "add_figure", None)
            or getattr(args, "caption", None)
            or getattr(args, "width", None)
            or getattr(args, "mode", None)
            or getattr(args, "align", None)
            or getattr(args, "after", None)
            or getattr(args, "row", None)
            or getattr(args, "number", None)
            or getattr(args, "span_columns", None)
        ):
            raise CliError("--none 批量确认无图不能同时带配图选用、换图或版式参数。")
        detail = paper_detail(client, paper)
        results: list[dict] = []
        for ref in card_refs:
            try:
                question = find_card(detail, ref)
                resp = client.post(
                    f"/api/questions/{question['id']}/figure-review", {"decision": "confirm_no_figure", **tag}
                )
                saved = resp["question"]
                results.append(
                    {
                        "card": ref,
                        "ok": True,
                        **card_summary(saved),
                        "figure_reason": (saved.get("figure_review") or {}).get("reason", ""),
                    }
                )
            except CliError as error:
                results.append({"card": ref, "ok": False, "error": str(error)})
        updated = sum(1 for item in results if item["ok"])
        return {
            "batch": True,
            "action": "confirm_no_figure",
            "saved": updated > 0,
            "updated": updated,
            "failed": len(results) - updated,
            "paper": paper_summary(detail["paper"]),
            "results": results,
        }

    detail = paper_detail(client, paper)
    question = find_card(detail, card_refs[0])
    captions = parse_captions(getattr(args, "caption", None))
    widths = parse_indexed_values(getattr(args, "width", None), "--width", split_commas=True)
    modes = parse_indexed_values(getattr(args, "mode", None), "--mode", split_commas=True)
    aligns = parse_indexed_values(getattr(args, "align", None), "--align", split_commas=True)
    anchors = parse_indexed_values(getattr(args, "after", None), "--after", split_commas=False)
    rows = parse_indexed_values(getattr(args, "row", None), "--row", split_commas=True)
    numbers = parse_indexed_values(getattr(args, "number", None), "--number", split_commas=True)
    span_columns = parse_indexed_bools(getattr(args, "span_columns", None), "--span-columns")
    replace_files = parse_replace_figures(getattr(args, "replace_figure", None))
    add_files = parse_add_figures(getattr(args, "add_figure", None))
    has_upload = bool(replace_files or add_files)

    layout_maps = (
        ("width", widths),
        ("mode", modes),
        ("align", aligns),
        ("after", anchors),
        ("row", rows),
        ("number", numbers),
        ("span_columns", span_columns),
    )
    has_layout = any(mapping for _, mapping in layout_maps)
    if has_upload and (getattr(args, "use", None) or getattr(args, "keep", False) or getattr(args, "none", False)):
        raise CliError("用 --replace-figure / --add-figure 换图时不能同时使用 --use、--keep 或 --none。")
    pure_layout_only = (
        not getattr(args, "use", None)
        and not getattr(args, "none", False)
        and not captions
        and not has_upload
        and has_layout
    )
    # 纯配图版式（宽高/排法/对齐/锚点/同行/编号）不动题面文字也不重置人工审核；已入库题由后端保护拒绝。
    guard_human(question, bool(args.force) or pure_layout_only)

    if has_upload:
        publication = question.get("publication") or {}
        if publication.get("id"):
            return _save_published_uploaded_figures(
                client,
                question,
                str(publication["id"]),
                replace_files,
                add_files,
                captions=captions,
                layout_maps=layout_maps,
                paper_size=paper_size,
                columns=columns,
                seal_line=seal_line,
            )
        return _save_draft_uploaded_figures(
            client,
            question,
            replace_files,
            add_files,
            captions=captions,
            layout_maps=layout_maps,
            paper_size=paper_size,
            columns=columns,
            seal_line=seal_line,
            tag=tag,
        )

    if args.none:
        if captions or has_layout:
            raise CliError("确认无图时不能同时设置图下小字或配图版式。")
        resp = client.post(f"/api/questions/{question['id']}/figure-review", {"decision": "confirm_no_figure", **tag})
        saved = resp["question"]
        return {
            "saved": True,
            "unchanged": False,
            **card_summary(saved),
            "figure_reason": (saved.get("figure_review") or {}).get("reason", ""),
        }

    if pure_layout_only and (
        not getattr(args, "keep", False) or (question.get("figure_review") or {}).get("status") == "ok"
    ):
        existing_figures = question.get("figures") or []
        if not existing_figures:
            raise CliError("这道题现在没有配图可调整版式。先用 --use 选候选图，或 --none 确认无图。")
        all_indices = sorted({idx for _, mapping in layout_maps for idx in mapping})
        for idx in all_indices:
            if idx > len(existing_figures):
                raise CliError(f"第 {question['number']} 题当前只有 {len(existing_figures)} 张配图，没有第 {idx} 张。")
        patches = []
        for idx in all_indices:
            patch: dict = {"index": idx - 1}
            for field_name, mapping in layout_maps:
                if idx in mapping:
                    patch[field_name] = mapping[idx]
            patches.append(patch)
        body = {"figures": patches, "strict_anchors": True, "paper_size": paper_size, "seal_line": seal_line, **tag}
        if columns is not None:
            body["columns"] = columns
        resp = client.post(f"/api/questions/{question['id']}/figure-display", body)
        saved = resp["question"]
        return {
            "saved": True,
            "unchanged": bool(resp.get("unchanged")),
            "display_only": True,
            **card_summary(saved),
            "figure_reason": (saved.get("figure_review") or {}).get("reason", ""),
        }

    listed = candidates(question)
    by_number = {item["number"]: item for item in listed}
    use_existing = bool(getattr(args, "keep", False)) or (not getattr(args, "use", None) and (captions or has_layout))
    if use_existing:
        keep_keys = (
            "slot",
            "page_idx",
            "bbox",
            "candidate_key",
            "parts",
            "label_offset",
            "caption",
            "number",
            "width_mm",
            "layout",
            "align",
            "anchor",
            "anchor_host",
            "row_group",
            "span_columns",
        )
        figures = [{key: figure[key] for key in keep_keys if key in figure} for figure in question.get("figures") or []]
        if not figures:
            raise CliError("这道题现在没有配图可保留。用 --use 选候选图，或 --none 确认无图。")
        for idx, text in captions.items():
            if idx > len(figures):
                raise CliError(f"第 {question['number']} 题当前只有 {len(figures)} 张配图，没有第 {idx} 张。")
            figures[idx - 1]["caption"] = text
        for field_name, mapping in layout_maps:
            for idx, val in mapping.items():
                if idx > len(figures):
                    raise CliError(f"第 {question['number']} 题当前只有 {len(figures)} 张配图，没有第 {idx} 张。")
                figures[idx - 1][field_name] = val
    else:
        uses = parse_uses(args.use or [])
        if not uses:
            raise CliError(
                "请用 --use 选候选图（编号见 show），或 --keep 保留现在的配图，或 --none 确认无图，或传入版式参数。"
            )
        used_numbers = {number for number, _ in uses}
        unknown_cap = sorted(num for num in captions if num not in used_numbers)
        if unknown_cap:
            raise CliError(f"--caption 的编号 {', '.join(map(str, unknown_cap))} 不在这次选用的候选图中。")
        for field_name, mapping in layout_maps:
            unknown = sorted(num for num in mapping if num not in used_numbers)
            if unknown:
                raise CliError(f"--{field_name} 的编号 {', '.join(map(str, unknown))} 不在这次选用的候选图中。")
        figures = []
        for number, slot in uses:
            item = by_number.get(number)
            if item is None:
                raise CliError(
                    f"没有图{number}。这道题的候选图是："
                    + ("、".join(f"图{entry['number']}" for entry in listed) or "没有")
                )
            page_idx = int(item["key"].split(":", 1)[0])
            entry: dict = {"slot": slot, "page_idx": page_idx, "bbox": item["bbox"], "candidate_key": item["key"]}
            if number in captions:
                entry["caption"] = captions[number]
            for field_name, mapping in layout_maps:
                if number in mapping:
                    entry[field_name] = mapping[number]
            figures.append(entry)
    chosen = {piece.get("candidate_key") for figure in figures for piece in (figure, *(figure.get("parts") or []))}
    # The assistant looked at every candidate: the ones not chosen are not this question's figures.
    ignored = sorted(item["key"] for item in listed if item["key"] not in chosen)
    req_body = {
        "figures": figures,
        "ignored_candidates": ignored,
        "strict_anchors": True,
        "paper_size": paper_size,
        "seal_line": seal_line,
        **tag,
    }
    if columns is not None:
        req_body["columns"] = columns
    resp = client.post(f"/api/questions/{question['id']}/figures", req_body)
    saved = resp["question"]
    return {
        "saved": True,
        "unchanged": bool(resp.get("unchanged")),
        **({"display_only": True} if resp.get("display_only") else {}),
        **card_summary(saved),
        "figure_reason": (saved.get("figure_review") or {}).get("reason", ""),
    }


def show_figures(result: dict) -> str:
    if result.get("batch") and result.get("action") == "confirm_no_figure":
        lines = [
            f"批量确认无图：成功 {result.get('updated', 0)} 道"
            + (f"，失败 {result.get('failed', 0)} 道" if result.get("failed") else "")
            + "。"
        ]
        for item in result.get("results") or []:
            if item.get("ok"):
                lines.append(f"  第 {item.get('number')} 题 #{item.get('id')}：已确认无图")
            else:
                lines.append(f"  ! 题 {item.get('card')}：{item.get('error')}")
        return "\n".join(lines)
    if result.get("batch"):
        lines = [
            f"批量配图排版完成：成功 {result.get('succeeded', 0)} 条，失败 {result.get('failed', 0)} 条"
            + (
                f"（operation_id={result['operation_id']}，可用 layout undo 整批回滚）"
                if result.get("operation_id")
                else ""
            )
            + "。"
        ]
        for item in result.get("results") or []:
            if not item.get("ok"):
                code = f"[{item['code']}] " if item.get("code") else ""
                lines.append(
                    f"  ! 第 {item.get('index', 0) + 1} 条（题 {item.get('card')}）：{code}{item.get('error')}"
                )
        return "\n".join(lines)
    if result.get("uploaded"):
        actions = []
        if result.get("replaced"):
            actions.append("替换第 " + "、".join(str(index) for index in result["replaced"]) + " 张配图")
        if result.get("added"):
            actions.append("新增 " + "、".join(result["added"]) + " 配图")
        state = f"已入库，生成新版本 v{result.get('version')}" if result.get("published") else "草稿题卡"
        lines = [
            f"第 {result.get('number')} 题配图已更新（{state}）："
            f"{'，'.join(actions) or '已保存'}，共 {result.get('figures')} 张配图。"
        ]
        if result.get("publication_id"):
            lines.append(f"题目编号：{result['publication_id']}")
        lines.append("用 show 看一眼配图图片，确认无误。")
        return "\n".join(lines)
    if result.get("unchanged"):
        return f"第 {result['number']} 题的配图版式未变化（幂等跳过写入）：{result['figures']} 张。"
    if result.get("display_only"):
        return f"第 {result['number']} 题的配图版式已更新：{result['figures']} 张（审批状态与题面文字均未变动）。"
    return (
        f"第 {result['number']} 题的配图已保存：{result['figures']} 张（{result['figure_reason']}）。"
        "用 show 看一眼配图图片，确认无误后 approve。"
    )


def cmd_figure_layout(client: Client, args) -> dict:
    paper = find_paper(client, args.paper)
    detail = paper_detail(client, paper)
    question = find_card(detail, args.card)
    return client.get(f"/api/questions/{question['id']}/figure-layout")


def show_figure_layout(result: dict) -> str:
    figs = result.get("figures") or []
    lines = [f"第 {result.get('number')} 题 #{result.get('question_id')} 配图版式（共 {len(figs)} 张）："]
    for fig in figs:
        width = (
            f"{fig['width_mm']}mm" if fig.get("width_mm") is not None else f"自动({fig.get('effective_width_mm')}mm)"
        )
        parts = [f"图{fig['index']} [{fig.get('slot', 'stem')}]", f"宽={width}", f"排法={fig.get('mode', 'auto')}"]
        if fig.get("align"):
            parts.append(f"对齐={fig['align']}")
        if fig.get("anchor"):
            status = "已命中" if fig.get("anchor_matched") else "未命中"
            parts.append(f'锚点="{fig["anchor"]}"({status})')
        if fig.get("row_group"):
            parts.append(f"同行={fig['row_group']}")
        if fig.get("number"):
            parts.append(f"编号={fig['number']}")
        if fig.get("caption"):
            parts.append(f"图注={fig['caption']}")
        if fig.get("span_columns"):
            parts.append("跨栏")
        lines.append("  " + " · ".join(parts))
    if not figs:
        lines.append("  （当前无配图）")
    return "\n".join(lines)


def cmd_layout_check(client: Client, args) -> dict:
    paper = find_paper(client, args.paper)
    body: dict = {
        "paper_size": getattr(args, "paper_size", None) or "a4",
        "seal_line": bool(getattr(args, "seal_line", False)),
    }
    if getattr(args, "columns", None) is not None:
        body["columns"] = int(args.columns)
    cards_arg = getattr(args, "cards", None)
    if cards_arg:
        refs = (
            [str(item).strip() for item in cards_arg if str(item).strip()]
            if isinstance(cards_arg, list)
            else [piece.strip() for piece in str(cards_arg).replace("，", ",").split(",") if piece.strip()]
        )
        if refs:
            detail = paper_detail(client, paper)
            body["question_ids"] = [find_card(detail, ref)["id"] for ref in refs]
    return client.post(f"/api/papers/{paper['id']}/layout-check", body)


def show_layout_check(result: dict) -> str:
    size = str(result.get("paper_size") or "a4").upper()
    cols = result.get("columns", 1)
    lines = [
        f"排版自检（{result.get('paper_name')} · {size} {cols}栏 · 栏宽 {result.get('col_width_mm')}mm）："
        f"检查 {result.get('checked_cards', 0)} 题 {result.get('checked_figures', 0)} 图，"
        f"发现 {result.get('issues_count', 0)} 处问题。"
    ]
    for item in result.get("items") or []:
        flags = []
        if item.get("wrap_downgraded"):
            flags.append("环绕降级")
        if item.get("column_conflict"):
            flags.append("跨栏冲突")
        if item.get("page_break_risk"):
            flags.append("跨页风险")
        if item.get("anchor_unmatched"):
            flags.append("锚点未命中")
        status = "、".join(flags) if flags else "正常"
        ratio_pct = round(float(item.get("width_ratio") or 0) * 100, 1)
        rem = f" 剩字宽={item['remaining_text_mm']}mm" if item.get("remaining_text_mm") is not None else ""
        lines.append(
            f"  第 {item['card_number']} 题 图{item['figure_index']} [{item['mode']}/{item.get('align') or '-'}] "
            f"宽={item['width_mm']}mm({ratio_pct}%){rem} → {status}"
        )
        if item.get("suggestion"):
            lines.append(f"      建议：{item['suggestion']}")
    return "\n".join(lines)


def cmd_approve(client: Client, args) -> dict:
    paper = find_paper(client, args.paper)
    tag = {"by": "ai", "agent": client.agent}
    if getattr(args, "text_only", False):
        if args.green or args.cards:
            raise CliError("--text-only 只按整卷批量处理，不能再写题号或和 --green 一起用")
        apply_flag = bool(getattr(args, "apply", False))
        if apply_flag and bool(getattr(args, "dry_run", False)):
            raise CliError("--apply 和 --dry-run 不能同时使用")
        result = client.post(
            f"/api/papers/{paper['id']}/approve-text-direct",
            {"dry_run": not apply_flag, **tag},
        )
        return {
            "text_only": True,
            "dry_run": bool(result.get("dry_run")),
            "eligible": result.get("eligible") or [],
            "skipped": result.get("skipped") or [],
            "approved": int(result.get("approved") or 0),
            "published": int(result.get("published") or 0),
            "problems": result.get("problems") or [],
            "paper": paper_summary(result.get("paper") or paper),
        }
    if getattr(args, "apply", False):
        raise CliError("--apply 只和 --text-only 一起用")
    if getattr(args, "dry_run", False):
        raise CliError("--dry-run 只和 --text-only 一起用")
    if args.green:
        result = client.post(f"/api/papers/{paper['id']}/approve-green", tag)
        return {"paper": paper_summary(result["paper"]), "approved": result.get("approved", 0), "results": []}
    if not args.cards:
        raise CliError("请写已对照原卷核对的题号（可以写好几个），或用 --green 一起通过已核对的绿卡。")
    detail = paper_detail(client, paper)
    results = []
    for ref in args.cards:
        try:
            question = find_card(detail, ref)
            saved = client.post(f"/api/questions/{question['id']}/approve", {"approved": True, **tag})["question"]
            results.append({"card": ref, "ok": True, "approved_by": approval(saved)})
        except CliError as error:
            results.append({"card": ref, "ok": False, "error": str(error)})
    return {
        "paper": paper_summary(paper_detail(client, paper)["paper"]),
        "approved": sum(item["ok"] for item in results),
        "results": results,
    }


def show_approve(result: dict) -> str:
    if result.get("text_only"):
        if result.get("dry_run"):
            lines = [
                f"预览：{len(result.get('eligible') or [])} 道纯文字直切题可以批量 AI 通过，"
                f"{len(result.get('skipped') or [])} 道被跳过。"
            ]
            for item in (result.get("eligible") or [])[:20]:
                lines.append(f"  第 {item.get('number')} 题")
            for item in (result.get("skipped") or [])[:10]:
                lines.append(f"  第 {item.get('number')} 题跳过：{item.get('reason')}")
            lines.append("确认后加 --apply 才会真正通过并入库；不会冒充人工通过。")
            return "\n".join(lines)
        lines = [
            f"批量 AI 通过 {result.get('approved', 0)} 道，入库 {result.get('published', 0)} 道；"
            f"跳过 {len(result.get('skipped') or [])} 道。"
        ]
        for problem in result.get("problems") or []:
            lines.append(f"  {problem}")
        for item in (result.get("skipped") or [])[:10]:
            lines.append(f"  第 {item.get('number')} 题：{item.get('reason')}")
        return "\n".join(lines)
    lines = [f"通过了 {result['approved']} 道（记为 AI 通过，使用者会在题卡上看到并核对）。"]
    for item in result["results"]:
        if not item["ok"]:
            lines.append(f"  第 {item['card']} 题没通过：{item['error']}")
        elif item["approved_by"] == "human":
            lines.append(f"  第 {item['card']} 题本来就是人工通过的，没有改动。")
    return "\n".join(lines)


def cmd_unapprove(client: Client, args) -> dict:
    paper = find_paper(client, args.paper)
    question = find_card(paper_detail(client, paper), args.card)
    saved = client.post(
        f"/api/questions/{question['id']}/approve", {"approved": False, "by": "ai", "agent": client.agent}
    )["question"]
    return {"saved": True, **card_summary(saved)}


def cmd_reread(client: Client, args) -> dict:
    paper = find_paper(client, args.paper)
    question = find_card(paper_detail(client, paper), args.card)
    guard_human(question, args.force)
    saved = client.post(
        f"/api/questions/{question['id']}/reread", {"by": "ai", "agent": client.agent, "force": args.force is True}
    )["question"]
    return {"saved": True, **card_summary(saved)}


def show_unapprove(result: dict) -> str:
    return f"已撤销第 {result['number']} 题上 AI 打的勾。"


def show_reread(result: dict) -> str:
    return f"第 {result['number']} 题已交给软件重读，过一会儿用 `tiyouju show` 看结果。"


def cmd_publish(client: Client, args) -> dict:
    paper = find_paper(client, args.paper)
    detail = paper_detail(client, paper)
    waiting = [question.get("number") for question in detail.get("questions", []) if not approval(question)]
    result = client.post(f"/api/papers/{paper['id']}/publish", {})
    return {
        "paper": paper_summary(result.get("paper") or detail["paper"]),
        "created": result.get("created", 0),
        "unchanged": result.get("unchanged", 0),
        "problems": result.get("problems") or [],
        "not_approved": waiting,
    }


def show_publish(result: dict) -> str:
    lines = [f"入库：新增 {result['created']} 道，没变的 {result['unchanged']} 道。"]
    if result["not_approved"]:
        lines.append(f"还没通过、没有入库的：第 {'、'.join(map(str, result['not_approved'][:30]))} 题。")
    lines += [f"  ! {problem}" for problem in result["problems"]]
    return "\n".join(lines)
