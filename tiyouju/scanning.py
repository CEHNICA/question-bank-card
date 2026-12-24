"""扫描与切题：原页导出、版面块、助手切题、布局调整。"""

from __future__ import annotations

import json
import sys
import uuid
from pathlib import Path

from .core import OPTION_KEYS, Client, CliError, card_summary, find_card, find_paper, paper_detail
from .ingest import images_dir, paper_summary, read_text_arg, show_wait, wait_for

CUT_BODY_LIMIT = 2_000_000


def _parse_pages_arg(raw: str | None, total_pages: int) -> list[int]:
    if total_pages <= 0:
        return []
    if raw is None or not str(raw).strip():
        return list(range(total_pages))
    pages: list[int] = []
    seen: set[int] = set()
    for part in str(raw).split(","):
        token = part.strip()
        if not token:
            continue
        if "-" in token:
            start_s, _, end_s = token.partition("-")
            try:
                start, end = int(start_s.strip()), int(end_s.strip())
            except ValueError:
                raise CliError(f"页码范围格式不正确：{token}（例：0-3 或 0,2,4）") from None
            if start < 0 or end >= total_pages or start > end:
                raise CliError(f"页码范围越界：{token}（有效页码 0–{total_pages - 1}）")
            for p in range(start, end + 1):
                if p not in seen:
                    seen.add(p)
                    pages.append(p)
        else:
            try:
                p = int(token)
            except ValueError:
                raise CliError(f"页码格式不正确：{token}") from None
            if not 0 <= p < total_pages:
                raise CliError(f"页码越界：{p}（有效页码 0–{total_pages - 1}）")
            if p not in seen:
                seen.add(p)
                pages.append(p)
    if not pages:
        raise CliError("请至少指定一个有效页码")
    return pages


def _parse_region_spec(raw: str) -> dict:
    page_part, sep, box_part = str(raw).strip().partition(":")
    if not sep:
        raise CliError(f"区域格式应为 页码:x0,y0,x1,y1，收到：{raw}")
    try:
        page_idx = int(page_part.strip())
        coords = [float(v.strip()) for v in box_part.split(",")]
    except ValueError:
        raise CliError(f"区域数字格式不正确：{raw}") from None
    if len(coords) != 4:
        raise CliError(f"区域需要 4 个 0–1000 坐标值：{raw}")
    return {"page_idx": page_idx, "bbox": coords}


def _parse_figure_spec(raw: str) -> dict:
    parts = [segment.strip() for segment in str(raw).strip().split(":")]
    if len(parts) == 2:
        slot = "stem"
        region_str = f"{parts[0]}:{parts[1]}"
    elif len(parts) == 3:
        slot = parts[0]
        region_str = f"{parts[1]}:{parts[2]}"
    else:
        raise CliError(f"配图格式应为 [槽位:]页码:x0,y0,x1,y1，收到：{raw}")
    parsed = _parse_region_spec(region_str)
    parsed["slot"] = slot
    return parsed


def cmd_pages(client: Client, args) -> dict:
    paper = find_paper(client, args.paper)
    detail = paper_detail(client, paper)
    raw_pages = detail["paper"].get("pages") or []
    total_pages = len(raw_pages)
    if total_pages == 0:
        raise CliError("这份资料还没有渲染出页面。")
    selected = _parse_pages_arg(getattr(args, "pages", None), total_pages)
    grid = bool(getattr(args, "grid", False))
    folder = images_dir(detail["paper"], getattr(args, "out", None))
    page_info = {p["page_idx"]: p for p in raw_pages if isinstance(p, dict) and "page_idx" in p}
    saved_pages: list[dict] = []
    image_paths: list[str] = []
    suffix = "-grid" if grid else ""
    query = "?grid=1" if grid else ""
    for page_idx in selected:
        target = folder / f"page-{page_idx + 1}{suffix}.jpg"
        target.write_bytes(client.get_bytes(f"/api/papers/{paper['id']}/pages/{page_idx}/preview{query}"))
        meta = page_info.get(page_idx, {})
        path_str = str(target)
        saved_pages.append(
            {
                "page_idx": page_idx,
                "width": meta.get("width"),
                "height": meta.get("height"),
                "grid": grid,
                "path": path_str,
            }
        )
        image_paths.append(path_str)
    return {
        "paper": paper_summary(detail["paper"]),
        "total_pages": total_pages,
        "grid": grid,
        "pages": saved_pages,
        "image_paths": image_paths,
    }


def show_pages(result: dict) -> str:
    tag = "（含 0–1000 网格）" if result.get("grid") else ""
    lines = [f"{result['paper']['name']} · 共 {result['total_pages']} 页，已导出 {len(result['pages'])} 页{tag}："]
    for item in result["pages"]:
        lines.append(f"  第 {item['page_idx'] + 1} 页 (page_idx={item['page_idx']}): {item['path']}")
    return "\n".join(lines)


def cmd_blocks(client: Client, args) -> dict:
    paper = find_paper(client, args.paper)
    raw_pages = getattr(args, "pages", None)
    query = ""
    if raw_pages and str(raw_pages).strip():
        total_pages = len(paper.get("pages") or []) or len((paper_detail(client, paper)["paper"]).get("pages") or [])
        selected = _parse_pages_arg(raw_pages, total_pages) if total_pages else []
        if selected:
            query = "?pages=" + ",".join(str(p) for p in selected)
    data = client.get(f"/api/papers/{paper['id']}/blocks{query}")
    blocks = data.get("blocks") or []
    return {
        "paper": paper_summary(data["paper"]),
        "pages": data.get("pages") or [],
        "structure": data.get("structure") or {},
        "count": len(blocks),
        "blocks": blocks,
    }


def show_blocks(result: dict) -> str:
    lines = [f"{result['paper']['name']} · 共 {len(result.get('pages') or [])} 页 · {result['count']} 个版面块："]
    for block in result.get("blocks", [])[:60]:
        preview = " ".join((block.get("table_markdown") or block.get("text") or "").split())[:90]
        lines.append(
            f"  [p{block.get('page_idx')} #{block.get('seq')} {block.get('type')}] bbox={block.get('bbox')}  {preview}"
        )
    if result["count"] > 60:
        lines.append(f"  …… 其余 {result['count'] - 60} 个块请用 --json 或按 --pages 分页查看。")
    return "\n".join(lines)


def cmd_cut(client: Client, args) -> dict:
    paper = find_paper(client, args.paper)
    if getattr(args, "file", None):
        raw_text = (
            sys.stdin.read() if args.file == "-" else Path(args.file).expanduser().read_text(encoding="utf-8-sig")
        )
        try:
            loaded = json.loads(raw_text)
        except json.JSONDecodeError as error:
            raise CliError(f"JSON 文件解析失败：{error}") from None
        body = {"questions": loaded} if isinstance(loaded, list) else dict(loaded or {})
    else:
        raw_regions = getattr(args, "region", None) or []
        if not raw_regions:
            raise CliError("请提供 --file <json> 或至少一个 --region 页码:x0,y0,x1,y1")
        item: dict = {"regions": [_parse_region_spec(r) for r in raw_regions]}
        if getattr(args, "figure", None):
            item["figures"] = [_parse_figure_spec(f) for f in args.figure]
        if getattr(args, "confirm_no_figure", False):
            item["confirm_no_figure"] = True
        if getattr(args, "number", None) is not None:
            item["number"] = args.number
        if getattr(args, "section", None) is not None:
            item["section"] = args.section
        if getattr(args, "group_id", None) is not None:
            item["group_id"] = args.group_id
        if getattr(args, "group_title", None) is not None:
            item["group_title"] = args.group_title
        if getattr(args, "source_kind", None):
            item["source_kind"] = args.source_kind
        if getattr(args, "type", None):
            item["question_type"] = args.type
        stem = read_text_arg(getattr(args, "stem", None), getattr(args, "stem_file", None))
        if stem is not None:
            item["stem"] = stem
        if getattr(args, "option", None):
            opts: dict[str, str] = {}
            for opt in args.option:
                key, sep, val = opt.partition("=")
                key = key.strip().upper()
                if not sep or key not in OPTION_KEYS:
                    raise CliError(f"--option 写成 A=内容，收到：{opt}")
                opts[key] = val
            item["options"] = opts
        if getattr(args, "answer", None) is not None:
            item["answer"] = args.answer
        if getattr(args, "analysis", None) is not None:
            item["analysis"] = args.analysis
        if getattr(args, "origin", None) is not None:
            item["origin"] = args.origin
        body = {"questions": [item]}

    if getattr(args, "replace_scope", None) and args.replace_scope != "none":
        body["replace_scope"] = args.replace_scope
    if getattr(args, "replace_pages", None):
        total_pages = len(paper.get("pages") or []) or len((paper_detail(client, paper)["paper"]).get("pages") or [])
        body["replace_pages"] = _parse_pages_arg(args.replace_pages, total_pages)
    if getattr(args, "replace_group_id", None) is not None:
        body["replace_group_id"] = args.replace_group_id
    if getattr(args, "replace_question_ids", None):
        try:
            body["replace_question_ids"] = [
                int(x.strip()) for x in str(args.replace_question_ids).split(",") if x.strip()
            ]
        except ValueError:
            raise CliError("--replace-question-ids 需要逗号分隔的整数题目 ID") from None
    if getattr(args, "layout_revision", None) is not None:
        body["layout_revision"] = args.layout_revision
    if getattr(args, "snap_blocks", False):
        body["snap_blocks"] = True
    if getattr(args, "request_id", None):
        body["client_request_id"] = str(args.request_id).strip()
    body.setdefault("agent", client.agent)

    encoded_size = len(json.dumps(body, ensure_ascii=False).encode("utf-8"))
    if encoded_size > CUT_BODY_LIMIT:
        raise CliError(
            f"cut 请求体超过 {CUT_BODY_LIMIT // 1024}KB 上限（当前 {encoded_size} 字节，上限 {CUT_BODY_LIMIT} 字节）；"
            "请减少单次提交题数并分批调用 `tiyouju cut`。",
            error_code="payload_too_large",
        )

    resp = client.post(f"/api/papers/{paper['id']}/agent-cut", body, timeout=300)
    created_set = set(resp.get("created_ids") or [])
    return {
        "paper": paper_summary(resp["paper"]),
        "layout_revision": resp.get("layout_revision"),
        "operation_id": (resp.get("operation") or {}).get("id"),
        "already_applied": bool(resp.get("already_applied")),
        "created_ids": resp.get("created_ids") or [],
        "replaced_ids": resp.get("replaced_ids") or [],
        "skipped_protected": resp.get("skipped_protected") or [],
        "questions": [card_summary(q) for q in (resp.get("questions") or []) if q.get("id") in created_set],
    }


def show_cut(result: dict) -> str:
    lines = [
        f"切题已保存（operation_id={result.get('operation_id')} · layout_revision={result.get('layout_revision')}）："
        f"新建 {len(result.get('created_ids') or [])} 道，替换草稿 {len(result.get('replaced_ids') or [])} 道。"
    ]
    if result.get("skipped_protected"):
        lines.append(f"受保护未覆盖（{len(result['skipped_protected'])} 道）：")
        for item in result["skipped_protected"]:
            lines.append(f"  - 第 {item.get('number')} 题 #{item.get('id')}：{item.get('reason')}")
    for q in result.get("questions") or []:
        mode = "原图待核对/识读" if q.get("body_mode") == "source_image" else "助手直录文字"
        lines.append(f"  第 {q['number']} 题 #{q['id']}  [{mode}]  {q.get('section') or ''}".rstrip())
    return "\n".join(lines)


def cmd_layout(client: Client, args) -> dict:
    paper = find_paper(client, args.paper)
    action = args.layout_action
    if action == "backfill-anchors":
        resp = client.post(
            f"/api/papers/{paper['id']}/backfill-anchors", {"force": bool(getattr(args, "force", False))}, timeout=180
        )
        return {
            "paper": paper_summary(paper),
            "action": "backfill-anchors",
            "updated": int(resp.get("updated") or 0),
            "question_ids": resp.get("question_ids") or [],
        }
    layout_state = client.get(f"/api/papers/{paper['id']}/question-layout")
    layout_revision = layout_state.get("layout_revision")
    if action == "undo":
        op_id = getattr(args, "operation_id", None) or (layout_state.get("latest_operation") or {}).get("id")
        if not op_id:
            raise CliError("当前没有可撤销的原卷布局操作。")
        resp = client.post(
            f"/api/papers/{paper['id']}/question-layout/{op_id}/undo",
            {"layout_revision": layout_revision, "client_request_id": str(uuid.uuid4())},
        )
        return {
            "paper": paper_summary(resp["paper"]),
            "layout_revision": resp.get("layout_revision"),
            "operation": resp.get("operation"),
            "already_undone": bool(resp.get("already_undone")),
        }

    def src_entry(card_row: dict) -> dict:
        return {
            "id": card_row["id"],
            "revision": card_row["content_revision"],
            "fingerprint": card_row["layout_fingerprint"],
        }

    if action == "regions":
        card = find_card(layout_state, args.card)
        regions = [_parse_region_spec(r) for r in (args.region or [])]
        if not regions:
            raise CliError("请提供至少一个 --region 页码:x0,y0,x1,y1")
        payload = {
            "kind": "regions",
            "layout_revision": layout_revision,
            "client_request_id": str(uuid.uuid4()),
            "sources": [src_entry(card)],
            "targets": [{"regions": regions}],
        }
    elif action == "renumber":
        card = find_card(layout_state, args.card)
        payload = {
            "kind": "renumber",
            "layout_revision": layout_revision,
            "client_request_id": str(uuid.uuid4()),
            "sources": [src_entry(card)],
            "targets": [{"number": int(args.number)}],
        }
    elif action == "split":
        card = find_card(layout_state, args.card)
        if getattr(args, "file", None):
            raw = sys.stdin.read() if args.file == "-" else Path(args.file).expanduser().read_text(encoding="utf-8-sig")
            targets = json.loads(raw)
        else:
            parts = getattr(args, "part", None) or []
            if len(parts) < 2:
                raise CliError("split 需要至少 2 个 --part（或传 --file JSON 列表）")
            used = {
                int(q["number"])
                for q in (layout_state.get("questions") or [])
                if (q.get("group") or {}).get("id") == (card.get("group") or {}).get("id")
                and q.get("id") != card.get("id")
            }
            next_num = max(used | {int(card.get("number") or 1)}) + 1
            targets = []
            for idx, part in enumerate(parts):
                regions = [_parse_region_spec(seg.strip()) for seg in str(part).split(";") if seg.strip()]
                num = card["number"] if idx == 0 and card["number"] not in used else next_num
                if num == next_num:
                    next_num += 1
                targets.append(
                    {"number": num, "question_type": card.get("question_type") or "unknown", "regions": regions}
                )
        payload = {
            "kind": "split",
            "layout_revision": layout_revision,
            "client_request_id": str(uuid.uuid4()),
            "sources": [src_entry(card)],
            "targets": targets,
        }
    elif action == "merge":
        refs = getattr(args, "cards", None) or []
        if len(refs) < 2:
            raise CliError("merge 需要至少 2 个题卡编号")
        source_cards = [find_card(layout_state, ref) for ref in refs]
        combined_regions = [region for row in source_cards for region in (row.get("regions") or [])]
        target_num = getattr(args, "number", None) or source_cards[0]["number"]
        payload = {
            "kind": "merge",
            "layout_revision": layout_revision,
            "client_request_id": str(uuid.uuid4()),
            "sources": [src_entry(c) for c in source_cards],
            "targets": [
                {
                    "number": target_num,
                    "question_type": source_cards[0].get("question_type") or "unknown",
                    "regions": combined_regions,
                }
            ],
        }
    else:
        raise CliError(f"不支持的布局操作：{action}")

    resp = client.post(f"/api/papers/{paper['id']}/question-layout", payload)
    op = resp.get("operation") or {}
    target_set = set(op.get("target_ids") or [])
    return {
        "paper": paper_summary(resp["paper"]),
        "layout_revision": resp.get("layout_revision"),
        "operation": op,
        "already_applied": bool(resp.get("already_applied")),
        "questions": [card_summary(q) for q in (resp.get("questions") or []) if q.get("id") in target_set],
    }


def show_layout(result: dict) -> str:
    if result.get("action") == "backfill-anchors":
        return (
            f"已为 {result['paper']['name']} 补齐 {result.get('updated', 0)} 道题的原卷顺序锚点（source_anchor_seq）。"
        )
    op = result.get("operation") or {}
    if op.get("undone_at"):
        return f"已撤销布局操作 {op.get('id')}（layout_revision={result.get('layout_revision')}）。"
    lines = [
        f"布局操作完成（{op.get('kind')} · operation_id={op.get('id')} · layout_revision={result.get('layout_revision')}）："
    ]
    for q in result.get("questions") or []:
        lines.append(f"  第 {q['number']} 题 #{q['id']}")
    return "\n".join(lines)


def cmd_confirm_structure(client: Client, args) -> dict:
    """Confirm suggested numbering scopes (one material) and continue cutting."""
    paper = find_paper(client, args.paper)
    resp = client.post(f"/api/papers/{paper['id']}/confirm-structure", {})
    result = {"paper": paper_summary(resp["paper"]), "message": resp.get("message") or ""}
    if getattr(args, "wait", False):
        result["wait"] = wait_for(client, resp["paper"], getattr(args, "timeout", 1800), quiet=args.json)
    return result


def show_confirm_structure(result: dict) -> str:
    lines = [result.get("message") or "已确认资料结构，继续切题。"]
    if "wait" in result:
        lines.append(show_wait(result["wait"]))
    return "\n".join(lines)


def cmd_read_cuts(client: Client, args) -> dict:
    paper = find_paper(client, args.paper)
    detail = paper_detail(client, paper)
    plan_rev = int((detail["paper"].get("processing_plan") or {}).get("revision", 0))
    body: dict = {"revision": plan_rev}
    if getattr(args, "cards", None):
        selected = [find_card(detail, ref) for ref in args.cards]
        body["question_ids"] = [q["id"] for q in selected]
        body["revisions"] = {str(q["id"]): int(q.get("content_revision") or 0) for q in selected}
    else:
        body["question_ids"] = []
    resp = client.post(f"/api/papers/{paper['id']}/read-cut-questions", body)
    result = {
        "paper": paper_summary(resp["paper"]),
        "queued": resp.get("queued", 0),
        "queued_ids": resp.get("queued_ids") or [],
        "converted_ids": resp.get("converted_ids") or [],
        "skipped": resp.get("skipped") or [],
        "message": resp.get("message") or "",
    }
    if getattr(args, "wait", False) and result["queued"] > 0:
        result["wait"] = wait_for(client, resp["paper"], getattr(args, "timeout", 1800), quiet=args.json)
    return result


def show_read_cuts(result: dict) -> str:
    lines = [result.get("message") or f"已提交 {result['queued']} 道原图题卡进行看图识读。"]
    if result.get("skipped"):
        lines.append(f"已跳过 {len(result['skipped'])} 道：")
        for item in result["skipped"][:10]:
            lines.append(f"  - #{item.get('id')}：{item.get('reason')}")
    if "wait" in result:
        lines.append(show_wait(result["wait"]))
    return "\n".join(lines)
