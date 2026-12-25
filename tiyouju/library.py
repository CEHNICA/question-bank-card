"""读正式题库、查题、共研、组卷草稿与 OneNote 协同。"""

from __future__ import annotations

import json
import re
import urllib.error
import urllib.parse
import urllib.request
import uuid
from pathlib import Path

from .core import OPTION_KEYS, TYPES, Client, CliError, find_paper, first_line, link_payload_from_values, link_suffix
from .ingest import paper_summary


def cmd_library(client: Client, args) -> dict:
    query = {"limit": str(args.limit)}
    if getattr(args, "offset", None):
        query["offset"] = str(max(0, int(args.offset)))
    if getattr(args, "sort", None):
        query["sort"] = str(args.sort)
    if args.keywords:
        query["q"] = " ".join(args.keywords)
    if args.paper:
        query["document"] = find_paper(client, args.paper)["id"]
    if getattr(args, "folder", None):
        query["mobile_folder"] = resolve_folder_ref(client, args.folder)["id"]
    if args.type:
        query["type"] = args.type
    if args.review:
        query["review"] = args.review
    if getattr(args, "answer", None):
        query["answer"] = args.answer
    if getattr(args, "tag", None):
        query["tag"] = args.tag
    if getattr(args, "has_analysis", False):
        query["has_analysis"] = "yes"
    if getattr(args, "untagged", False):
        query["untagged_knowledge"] = "1"
    if getattr(args, "exclude_used_days", None):
        query["exclude_used_days"] = str(max(1, int(args.exclude_used_days)))
    result = client.get("/api/library?" + urllib.parse.urlencode(query))
    items = []
    for item in result.get("items", []):
        content = item.get("content") or {}
        figures = [figure for figure in (content.get("figures") or []) if isinstance(figure, dict)]
        items.append(
            {
                "id": item["id"],
                "short_id": item.get("short_id") or f"Q-{str(item['id']).replace('-', '')[:8].lower()}",
                "source": item.get("source_filename"),
                "number": item.get("number"),
                "type": item.get("question_type"),
                "version": item.get("version"),
                "review": (item.get("review") or {}).get("source", "human"),
                "origin": item.get("origin") or "",
                "links": item.get("links") or [],
                "display_name": item.get("display_name") or "",
                "note": item.get("note") or "",
                "section": content.get("section", ""),
                "stem": content.get("stem", ""),
                "options": content.get("options") or {},
                "answer": content.get("answer", ""),
                "tags": item.get("tags") or [],
                "subquestions": item.get("subquestions") or 0,
                "figure_count": len(figures),
            }
        )
    return {
        "total": result.get("total", 0),
        "offset": result.get("offset", 0),
        "has_more": bool(result.get("has_more")),
        "next_offset": result.get("next_offset"),
        "items": items,
    }


def show_library(result: dict) -> str:
    lines = [
        f"题库里找到 {result['total']} 道" + (f"，下面是前 {len(result['items'])} 道：" if result["items"] else "。")
    ]
    for item in result["items"]:
        review = "（AI 审核）" if item["review"] == "ai" else ""
        origin = f"〔{item['origin']}〕" if item.get("origin") else ""
        sid = item.get("short_id") or f"Q-{str(item['id']).replace('-', '')[:8].lower()}"
        figure_note = f"（配图 {item['figure_count']} 张）" if item.get("figure_count") else ""
        lines.append(
            f"  [{sid}] {item['source']} 第 {item['number']} 题{review}{origin}{figure_note}：{first_line(item['stem'], 50)}"
        )
        if item.get("tags"):
            lines.append(f"      知识点：{'、'.join(item['tags'])}")
    return "\n".join(lines)


def resolve_publication_id(client: Client, ref: str) -> str:
    """支持将 Q-xxxxxxxx 短码、粘贴定位文本或 UUID 解析为标准题目 UUID。"""
    text = str(ref or "").strip()
    if not text:
        raise CliError("请给出题目 UUID 或定位码（如 Q-xxxxxxxx）")
    try:
        return str(uuid.UUID(text))
    except (ValueError, TypeError, AttributeError):
        pass
    located = client.get("/api/library/locate?" + urllib.parse.urlencode({"ref": text}))
    pub = located.get("publication") or {}
    pub_id = str(pub.get("id") or "").strip()
    if not pub_id:
        raise CliError(f"未能定位到题目：{text}")
    return pub_id


def resolve_folder_ref(client: Client, ref: str) -> dict:
    """把文件夹名称/ID、试卷或教材名称解析为 /api/library 的 mobile_folder 参数。

    支持：
    - 我的文件夹的原始 ID（也接受带 userfolder: 前缀）
    - 我的文件夹名称（重名时列出候选，要求改用 ID）
    - 试卷/教材的节点 ID：paper:<id> / book:<id>
    - 试卷/教材的完整名称（重名时列出候选）
    """
    raw = str(ref or "").strip()
    if not raw:
        raise CliError("请提供题库文件夹名称或 ID。")
    if raw.startswith(("paper:", "book:")):
        return {"id": raw, "name": raw, "kind": "document"}
    lookup = raw.split(":", 1)[1].strip() if raw.startswith("userfolder:") else raw
    folders_payload = client.get("/api/library/folders")
    folders = [item for item in (folders_payload.get("user_folders") or []) if isinstance(item, dict)]
    by_id = [item for item in folders if str(item.get("id") or "") == lookup]
    if len(by_id) == 1:
        return {"id": str(by_id[0]["id"]), "name": str(by_id[0].get("name") or lookup), "kind": "folder"}
    by_name = [item for item in folders if str(item.get("name") or "").strip() == lookup]
    if len(by_name) == 1:
        return {"id": str(by_name[0]["id"]), "name": str(by_name[0].get("name") or lookup), "kind": "folder"}
    if len(by_name) > 1:
        candidates = "、".join(f"{item.get('name')}（ID {item.get('id')}）" for item in by_name)
        raise CliError(f"有多个同名文件夹：{candidates}；请改用文件夹 ID。")
    segments = [part.strip() for part in re.split(r"[/>]+", lookup) if part.strip()]
    if len(segments) >= 2:
        by_id_map = {str(item.get("id") or ""): item for item in folders}
        by_path = []
        for item in folders:
            chain = []
            cursor = item
            visited = set()
            while isinstance(cursor, dict):
                folder_id = str(cursor.get("id") or "")
                if not folder_id or folder_id in visited:
                    break
                visited.add(folder_id)
                chain.append(str(cursor.get("name") or "").strip())
                cursor = by_id_map.get(str(cursor.get("parentId") or ""))
            chain.reverse()
            if chain[-len(segments) :] == segments:
                by_path.append(item)
        if len(by_path) == 1:
            return {"id": str(by_path[0]["id"]), "name": str(by_path[0].get("name") or lookup), "kind": "folder"}
        if len(by_path) > 1:
            candidates = "、".join(f"{item.get('name')}（ID {item.get('id')}）" for item in by_path)
            raise CliError(f"有多条同名文件夹路径：{candidates}；请改用文件夹 ID。")
    paper_items = client.get("/api/papers").get("papers") or []
    paper_matches = [
        item for item in paper_items if isinstance(item, dict) and str(item.get("name") or "").strip() == lookup
    ]
    if len(paper_matches) == 1:
        paper = paper_matches[0]
        prefix = "book" if str(paper.get("material_type") or "") == "book" else "paper"
        return {"id": f"{prefix}:{paper['id']}", "name": str(paper.get("name") or lookup), "kind": "document"}
    if len(paper_matches) > 1:
        candidates = "、".join(
            f"{paper.get('name')}（{paper.get('material_type') or 'exam'} ID {paper.get('id')}）"
            for paper in paper_matches
        )
        raise CliError(f"有多个同名试卷/教材：{candidates}；请改用 paper:<id> 或 book:<id>。")
    raise CliError(
        f"找不到题库文件夹“{raw}”。先用 `tiyouju folders list` 查看文件夹名称和 ID，"
        "或按 “上级文件夹/子文件夹” 写路径，或传 paper:<id>/book:<id>。"
    )


def _link_payload(values) -> list[dict]:
    return link_payload_from_values(values)


def cmd_links(client: Client, args) -> dict:
    """查看或设置已入库题的参考链接。链接只是题卡元数据，不改题面版本。"""
    raw_ref = " ".join(getattr(args, "ref", None) or []).strip()
    if not raw_ref:
        raise CliError("请给出题目编号（Q-xxxxxxxx）、UUID 或定位文本")
    pub_id = resolve_publication_id(client, raw_ref)
    link_values = getattr(args, "link", None) or []
    clear = bool(getattr(args, "clear", False))
    if clear and link_values:
        raise CliError("--clear 和 --link 不能同时用")
    if not link_values and not clear:
        detail = client.get(f"/api/library/{pub_id}")
        return {"publication_id": pub_id, "links": (detail.get("publication") or {}).get("links") or []}
    result = client.post(f"/api/library/{pub_id}/links", {"links": [] if clear else _link_payload(link_values)})
    return {"publication_id": pub_id, "links": result.get("links") or []}


def show_links(result: dict) -> str:
    links = result.get("links") or []
    if not links:
        return "这道题还没有参考链接。"
    lines = ["参考链接："]
    for link in links:
        if not isinstance(link, dict) or not link.get("url"):
            continue
        extra = link_suffix(link)
        lines.append(f"  {link['url']}" + (f"（{extra}）" if extra else ""))
    return "\n".join(lines)


def cmd_clear_ai_answers(client: Client, args) -> dict:
    """批量清除已入库题的 AI 参考答案（extras.ai_answer），默认只预览，--apply 才清。"""
    undo = getattr(args, "undo", None)
    if undo:
        return client.post("/api/library/metadata/undo", {"batch_id": undo})
    apply_flag = bool(getattr(args, "apply", False))
    if apply_flag and bool(getattr(args, "dry_run", False)):
        raise CliError("--apply 和 --dry-run 不能同时使用")
    body: dict = {"dry_run": not apply_flag, "agent": client.agent}
    refs = list(getattr(args, "questions", None) or [])
    paper = getattr(args, "paper", None)
    group_id = getattr(args, "group_id", None)
    clear_all = bool(getattr(args, "all", False))
    scopes = sum(1 for item in (refs, paper, group_id) if item not in (None, "", [])) + (1 if clear_all else 0)
    if scopes != 1:
        raise CliError("请只给一种范围：题目编号、--paper、--group-id 或 --all。")
    if refs:
        body["ids"] = [resolve_publication_id(client, str(ref)) for ref in refs]
    elif paper:
        body["paper"] = find_paper(client, paper)["id"]
    elif group_id is not None:
        body["group_id"] = int(group_id)
    elif clear_all:
        body["all"] = True
    return client.post("/api/library/ai-answers/clear", body)


def show_clear_ai_answers(result: dict) -> str:
    if "kind" in result and "restored" in result:
        return f"撤销完成：恢复 {result.get('restored', 0)} 道（批次 {result.get('batch_id')}）。"
    if result.get("dry_run"):
        return f"预览：{result.get('count', 0)} 道题带着 AI 参考答案，加 --apply 才会清除（会留撤销批次）。"
    return (
        f"已清除 {result.get('count', 0)} 道题的 AI 参考答案。"
        f"撤销批次：{result.get('batch_id')}（可用 clear-ai-answers --undo <批次> 恢复）。"
    )


def cmd_relation(client: Client, args) -> dict:
    if args.action == "import":
        try:
            items = json.loads(Path(args.parent_id).read_text(encoding="utf-8-sig"))
        except (OSError, ValueError) as error:
            raise CliError(f"无法读取问题关联 JSON 文件。{error}") from error
        return client.post("/api/library/relations", {"action": "import", "items": items})
    body = {"action": args.action, "parent_id": args.parent_id}
    if args.action != "tree":
        if not args.child_id:
            raise CliError("请指定子题。")
        body.update(
            child_id=args.child_id, relation_type=args.relation_type, sort_order=args.sort_order, note=args.note
        )
    elif args.child_id:
        raise CliError("查看问题脉络只需要一个题目编号。")
    return client.post("/api/library/relations", body)


def show_relation(result: dict) -> str:
    if "root" not in result:
        return json.dumps(result, ensure_ascii=False)

    def label(pk):
        item = result["nodes"][pk]
        return f"{item['short_id']} {item['stem']}"

    lines = [label(result["root"])]
    for edge in result["parents"]:
        lines.append("上级 " + label(edge["parent_id"]))
    children = {}
    for edge in result["edges"]:
        children.setdefault(edge["parent_id"], []).append(edge)
    seen = set()
    stack = [(result["root"], 0, "")]
    while stack:
        pk, level, kind = stack.pop()
        if level:
            lines.append("  " * level + kind + " " + label(pk))
        if pk in seen or kind == "variant":
            continue
        seen.add(pk)
        for e in reversed(children.get(pk, [])):
            stack.append((e["child_id"], level + 1, e["relation_type"]))
    return "\n".join(lines)


def cmd_regroup(client: Client, args) -> dict:
    """把已入库题目挪到另一题组（保留审核状态），可用 --undo 撤销整批。"""
    undo = getattr(args, "undo", None)
    if undo:
        return client.post("/api/library/metadata/undo", {"batch_id": undo})
    refs = list(getattr(args, "refs", None) or [])
    if not refs:
        raise CliError("请给出要变更题组的题目编号（Q-xxxxxxxx 或 UUID）。")
    body: dict = {
        "ids": [resolve_publication_id(client, str(ref)) for ref in refs],
        "dry_run": bool(getattr(args, "dry_run", False)),
        "agent": client.agent,
    }
    if getattr(args, "group_id", None) is not None:
        body["group_id"] = int(args.group_id)
    elif getattr(args, "group_title", None):
        body["group_title"] = args.group_title
    else:
        raise CliError("请给出 --group-id 或 --group-title。")
    return client.post("/api/library/regroup", body)


def show_regroup(result: dict) -> str:
    if "kind" in result and "restored" in result:
        return f"撤销完成：恢复 {result.get('restored', 0)} 道（批次 {result.get('batch_id')}）。"
    if result.get("dry_run"):
        return f"预览：{result.get('count', 0)} 道题会变更题组；去掉 --dry-run 即执行（会留撤销批次）。"
    return (
        f"已变更 {result.get('count', 0)} 道题的题组。"
        f"撤销批次：{result.get('batch_id')}（可用 regroup --undo <批次> 恢复）。"
    )


def cmd_annotate(client: Client, args) -> dict:
    """查看或设置已入库题的名称和备注；它们只是题卡注释，不改题面版本。"""
    raw_ref = " ".join(getattr(args, "ref", None) or []).strip()
    if not raw_ref:
        raise CliError("请给出题目编号（Q-xxxxxxxx）、UUID 或定位文本")
    pub_id = resolve_publication_id(client, raw_ref)
    clear_name = bool(getattr(args, "clear_name", False))
    clear_note = bool(getattr(args, "clear_note", False))
    if clear_name and getattr(args, "name", None) is not None:
        raise CliError("--clear-name 和 --name 不能同时用")
    if clear_note and getattr(args, "note", None) is not None:
        raise CliError("--clear-note 和 --note 不能同时用")
    body = {}
    if clear_name:
        body["name"] = ""
    elif getattr(args, "name", None) is not None:
        body["name"] = args.name
    if clear_note:
        body["note"] = ""
    elif getattr(args, "note", None) is not None:
        body["note"] = args.note
    if not body:
        detail = client.get(f"/api/library/{pub_id}")
        pub = detail.get("publication") or {}
        return {
            "publication_id": pub_id,
            "name": str(pub.get("display_name") or ""),
            "note": str(pub.get("note") or ""),
        }
    payload = client.post(f"/api/library/{pub_id}/annotations", body)
    return {"publication_id": pub_id, "name": str(payload.get("name") or ""), "note": str(payload.get("note") or "")}


def show_annotate(result: dict) -> str:
    lines = []
    if result.get("name"):
        lines.append(f"名称：{result['name']}")
    if result.get("note"):
        lines.append(f"备注：{result['note']}")
    if not lines:
        return "这道题还没有名称或备注。"
    return "\n".join(lines)


def cmd_annotations(client: Client, args) -> dict:
    """导出/导入题卡的名称、备注与参考链接（轻量 JSON，不搬整库）。"""
    action = str(getattr(args, "annotations_command", "") or "")
    if action == "export":
        payload = client.get("/api/library/annotations/export")
        target = Path(str(args.file)).expanduser()
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
        return {"file": str(target.resolve()), "count": len(payload.get("items") or [])}
    if action == "import":
        source = Path(str(args.file)).expanduser()
        try:
            payload = json.loads(source.read_text(encoding="utf-8"))
        except OSError as error:
            raise CliError(f"读不了这个注释文件：{error}") from None
        except ValueError:
            raise CliError("注释文件不是有效的 JSON") from None
        items = payload.get("items") if isinstance(payload, dict) else payload
        if not isinstance(items, list):
            raise CliError("注释文件里没有 items 列表")
        result = client.post(
            "/api/library/annotations/import",
            {
                "items": items,
                "overwrite": bool(getattr(args, "overwrite", False)),
                "dry_run": bool(getattr(args, "dry_run", False)),
            },
        )
        return {**result, "file": str(source.resolve())}
    raise CliError("请用 annotations export <文件> 或 annotations import <文件>")


def show_annotations(result: dict) -> str:
    if "count" in result:
        return f"已导出 {result['count']} 道题的注释：{result['file']}"
    prefix = "预览（未写入）" if result.get("dry_run") else "已导入"
    return f"{prefix}：会更新 {result.get('updated', 0)} 道题，跳过 {result.get('skipped', 0)} 道。"


def cmd_locate(client: Client, args) -> dict:
    """按短码（Q-xxxxxxxx）、UUID 或整段复制的位置信息快速定位一道已入库题。"""
    raw_ref = " ".join(args.ref).strip()
    if not raw_ref:
        raise CliError("请给出要定位的题目编号或复制的位置文本")
    return client.get("/api/library/locate?" + urllib.parse.urlencode({"ref": raw_ref}))


def show_locate(result: dict) -> str:
    pub = result.get("publication") or {}
    locator = result.get("locator") or pub.get("locator") or {}
    content = pub.get("content") or {}
    tags = [t.get("name") for t in (pub.get("tags") or []) if isinstance(t, dict) and t.get("name")]
    lines = [
        f"定位成功：{locator.get('copy_text') or pub.get('id')}",
        f"题型：{TYPES.get(pub.get('question_type'), pub.get('question_type') or '')}  版本：v{pub.get('version', 1)}  UUID：{pub.get('id')}",
        f"题干：{content.get('stem') or '(无文字题干)'}",
    ]
    options = content.get("options") or {}
    for key in OPTION_KEYS:
        if str(options.get(key) or "").strip():
            lines.append(f"  {key}. {options[key]}")
    if str(content.get("answer") or "").strip():
        lines.append(f"原卷答案：{content['answer']}")
    if tags:
        lines.append(f"当前标签：{'、'.join(tags)}")
    for img in result.get("local_images") or []:
        lines.append(f"本机原图：{img}")
    extras = pub.get("extras") or {}
    onenote = extras.get("onenote") if isinstance(extras, dict) else None
    if isinstance(onenote, dict) and (onenote.get("page_id") or onenote.get("url")):
        sid = locator.get("short_id") or f"Q-{str(pub.get('id') or '').replace('-', '')[:8].lower()}"
        lines.append(f"OneNote 笔记：已关联（{onenote.get('title') or '答题页'}），可运行 tiyouju onenote read {sid}")
    return "\n".join(lines)


def _agent_name(client: Client, args) -> str:
    value = " ".join(str(getattr(args, "agent", None) or client.agent or "AI 助手").split())
    if not value or len(value) > 40:
        raise CliError("助手名字需为 1–40 个字符")
    return value


def _read_utf8_file(path: str, label: str) -> str:
    try:
        return Path(path).expanduser().read_text(encoding="utf-8-sig")
    except OSError as exc:
        raise CliError(f"无法读取{label}文件：{exc}") from None


def edit_library(
    client: Client, ref: str, patch: dict, *, agent: str, dry_run: bool = False
) -> dict:
    """直接编辑已入库题目（题面/选项/题型/配图/原卷范围/答案解析），返回新版本信息。"""
    raw_ref = str(ref or "").strip()
    if not raw_ref:
        raise CliError("请给出题目 UUID 或定位码（如 Q-xxxxxxxx）")
    publication_id = resolve_publication_id(client, raw_ref)
    if not isinstance(patch, dict):
        raise CliError("编辑内容必须是 JSON 对象")
    content_keys = {"stem", "options", "question_type", "body_mode", "figures", "regions"}
    unknown = set(patch) - content_keys - {"answer", "analysis"}
    if unknown:
        raise CliError("不支持的编辑字段：" + "、".join(sorted(unknown)))
    answer = patch.get("answer")
    analysis = patch.get("analysis")
    content_patch = {key: patch[key] for key in patch if key in content_keys}
    if not content_patch and answer is None and analysis is None:
        raise CliError("请至少给出要修改的题面、选项、题型、配图、范围、答案或解析")
    result: dict = {"ok": True, "publication_id": publication_id, "dry_run": bool(dry_run)}
    target_publication_id = publication_id
    if content_patch:
        current = client.get(f"/api/library/{publication_id}/question")
        if not current.get("editable"):
            raise CliError(f"这道题现在不能编辑：{current.get('reason') or '来源题卡状态不允许编辑'}")
        options = dict(current.get("options") or {})
        if "options" in content_patch:
            incoming = content_patch.get("options")
            if not isinstance(incoming, dict):
                raise CliError("options 必须是 A–H 选项对象")
            for key, value in incoming.items():
                if str(key).upper() not in OPTION_KEYS:
                    raise CliError("选项只能写 A 到 H")
                if value is not None and not isinstance(value, str):
                    raise CliError("选项内容必须是文字")
                options[str(key).upper()] = value or ""
        payload: dict = {
            "revision": current.get("revision"),
            "content_hash": current.get("content_hash"),
            "stem": content_patch.get("stem", current.get("stem", "")),
            "options": options,
            "question_type": content_patch.get("question_type", current.get("question_type")),
            "body_mode": content_patch.get("body_mode", current.get("body_mode", "text")),
        }
        for key in ("figures", "regions"):
            if key in content_patch:
                payload[key] = content_patch[key]
        if dry_run:
            result["preview"] = payload
        else:
            payload["agent"] = agent
            saved = client.post(f"/api/library/{publication_id}/question", payload)
            result["content"] = saved
            publication = saved.get("publication") or {}
            target_publication_id = str(publication.get("id") or publication_id)
            result["publication_id"] = target_publication_id
            result["publication"] = publication
            result["revision"] = saved.get("revision")
            result["content_hash"] = saved.get("content_hash")
            result["created"] = saved.get("created")
    if answer is not None or analysis is not None:
        item: dict = {"publication_id": target_publication_id}
        if answer is not None:
            item["answer"] = answer
        if analysis is not None:
            item["analysis"] = analysis
        solution_payload = {
            "items": [item],
            "overwrite": True,
            "dry_run": bool(dry_run),
            "agent": agent,
            "note": "助手直接编辑答案解析",
        }
        try:
            solution = client.post("/api/library/solutions/batch", solution_payload)
        except CliError as exc:
            if content_patch and not dry_run:
                raise CliError(f"题面已更新为 {target_publication_id}，但答案解析写入失败：{exc}") from None
            raise
        if solution.get("errors"):
            detail = solution.get("message") or solution.get("errors")
            if content_patch and not dry_run:
                raise CliError(f"题面已更新为 {target_publication_id}，但答案解析写入失败：{detail}")
            raise CliError(f"答案解析写入失败：{detail}")
        result["solution"] = solution
    if dry_run:
        result["message"] = "预览通过：尚未写入题库。"
    else:
        result["message"] = f"已更新题库题目 {target_publication_id}。"
    return result


def cmd_edit_library(client: Client, args) -> dict:
    ref = " ".join(getattr(args, "ref", []) or []).strip()
    patch: dict = {}
    patch_file = getattr(args, "file", None)
    if patch_file:
        try:
            loaded = json.loads(_read_utf8_file(patch_file, "编辑内容"))
        except ValueError as exc:
            raise CliError(f"编辑内容不是合法 JSON：{exc}") from None
        if not isinstance(loaded, dict):
            raise CliError("编辑内容 JSON 必须是对象")
        patch.update(loaded)
    stem = getattr(args, "stem", None)
    if stem is None and getattr(args, "stem_file", None):
        stem = _read_utf8_file(args.stem_file, "题干")
    if stem is not None:
        patch["stem"] = stem
    option_items = getattr(args, "option", None) or []
    if option_items:
        options = dict(patch.get("options") or {})
        if not isinstance(options, dict):
            raise CliError("options 必须是 A–H 选项对象")
        for item in option_items:
            key, sep, value = str(item).partition("=")
            key = key.strip().upper()
            if not sep or key not in OPTION_KEYS:
                raise CliError(f"--option 写成 A=内容（A 到 H），收到的是“{item}”")
            options[key] = value
        patch["options"] = options
    if getattr(args, "type", None):
        patch["question_type"] = args.type
    if getattr(args, "body_mode", None):
        patch["body_mode"] = args.body_mode
    answer = getattr(args, "answer", None)
    if answer is None and getattr(args, "answer_file", None):
        answer = _read_utf8_file(args.answer_file, "答案")
    if answer is not None:
        patch["answer"] = answer
    analysis = getattr(args, "analysis", None)
    if analysis is None and getattr(args, "analysis_file", None):
        analysis = _read_utf8_file(args.analysis_file, "解析")
    if analysis is not None:
        patch["analysis"] = analysis
    return edit_library(
        client, ref, patch, agent=_agent_name(client, args), dry_run=bool(getattr(args, "dry_run", False))
    )


def show_edit_library(result: dict) -> str:
    if result.get("dry_run"):
        return str(result.get("message") or "预览通过：尚未写入题库。")
    lines = [f"已更新题目：{result.get('publication_id')}"]
    pub = result.get("publication") or {}
    if pub.get("version") is not None:
        lines.append(f"版本：v{pub.get('version')}")
    solution = result.get("solution")
    if isinstance(solution, dict):
        written = int(solution.get("created") or 0) + int(solution.get("overwritten") or 0)
        if written:
            lines.append(
                f"答案解析已写入（新增 {solution.get('created', 0)}，更新 {solution.get('overwritten', 0)}）"
            )
        elif solution.get("skipped_existing") or solution.get("skipped") or solution.get("errors"):
            lines.append(
                f"答案解析部分未写入：{solution.get('message') or solution.get('errors') or solution.get('skipped_existing') or solution.get('skipped')}"
            )
    return "\n".join(lines)


def cmd_library_trash(client: Client, args) -> dict:
    query = "?summary=1" if getattr(args, "summary", False) else ""
    return client.get("/api/library/trash" + query)


def show_library_trash(result: dict) -> str:
    counts = result.get("counts") or {}
    papers = result.get("archived_papers") or []
    questions = result.get("withdrawn_questions") or []
    paper_count = counts.get("papers", len(papers))
    question_count = counts.get("questions", len(questions))
    return f"回收站：资料 {paper_count} 份，已下架题目 {question_count} 道。"


def _resolve_publication_refs(client: Client, refs) -> list[str]:
    raw = [str(item).strip() for item in (refs or []) if str(item).strip()]
    if not raw:
        raise CliError("请给出至少一道题目的 UUID 或定位码")
    if len(raw) > 500:
        raise CliError("一次最多处理 500 道题")
    return list(dict.fromkeys(resolve_publication_id(client, item) for item in raw))


def cmd_withdraw(client: Client, args) -> dict:
    ids = _resolve_publication_refs(client, getattr(args, "refs", None))
    return client.post("/api/library/withdraw-batch", {"ids": ids})


def show_withdraw(result: dict) -> str:
    lines = [f"已撤回 {result.get('withdrawn_count', len(result.get('withdrawn') or []))} 道题。"]
    for item in result.get("skipped") or []:
        lines.append(f"  跳过 {item.get('id')}：{item.get('reason')}")
    return "\n".join(lines)


def cmd_restore(client: Client, args) -> dict:
    ids = _resolve_publication_refs(client, getattr(args, "refs", None))
    return client.post("/api/library/restore-batch", {"ids": ids})


def show_restore(result: dict) -> str:
    lines = [f"已恢复 {result.get('restored_count', len(result.get('restored') or []))} 道题。"]
    for item in result.get("skipped") or []:
        lines.append(f"  跳过 {item.get('id')}：{item.get('reason')}")
    return "\n".join(lines)


def cmd_purge(client: Client, args) -> dict:
    if not getattr(args, "confirm", False):
        raise CliError("永久删除不可恢复；确认要彻底删除时请加 --confirm")
    ids = _resolve_publication_refs(client, getattr(args, "refs", None))
    return client.post("/api/library/purge-batch", {"ids": ids})


def show_purge(result: dict) -> str:
    lines = [f"已永久删除 {result.get('purged_count', len(result.get('purged') or []))} 道题。"]
    for item in result.get("skipped") or []:
        lines.append(f"  跳过 {item.get('id')}：{item.get('reason')}")
    return "\n".join(lines)


def cmd_onenote(client: Client, args) -> dict:
    """只读查看或读取与题目关联的 OneNote 笔记内容与手写步骤图。"""
    action = getattr(args, "onenote_command", None)
    if action == "list":
        query: dict[str, str] = {"limit": str(max(1, min(100, int(getattr(args, "limit", 50) or 50))))}
        paper_ref = str(getattr(args, "paper", None) or "").strip()
        if paper_ref:
            query["document"] = find_paper(client, paper_ref)["id"]
        q = str(getattr(args, "q", None) or "").strip()
        if q:
            query["q"] = q
        days = getattr(args, "days", None)
        if days is not None:
            query["days"] = str(max(1, min(3650, int(days))))
        return client.get("/api/library/onenote/notes?" + urllib.parse.urlencode(query))
    if action == "read":
        raw_ref = " ".join(getattr(args, "ref", None) or []).strip()
        pub_id = resolve_publication_id(client, raw_ref)
        include_images = not bool(getattr(args, "no_images", False))
        max_pages = max(1, min(5, int(getattr(args, "max_pages", 3) or 3)))
        params: dict[str, str] = {"images": "1" if include_images else "0", "max_pages": str(max_pages)}
        requested_page_id = str(getattr(args, "page_id", None) or "").strip()
        if requested_page_id:
            params["page_id"] = requested_page_id
        qs = urllib.parse.urlencode(params)
        return client.get(f"/api/library/{pub_id}/onenote/read?{qs}", timeout=60)
    if action == "open":
        raw_ref = " ".join(getattr(args, "ref", None) or []).strip()
        pub_id = resolve_publication_id(client, raw_ref)
        resp = client.post(f"/api/library/{pub_id}/onenote/open?wait=1", {}, timeout=30)
        return {"action": "open", "publication_id": pub_id, **resp}
    if action == "create":
        raw_ref = " ".join(getattr(args, "ref", None) or []).strip()
        pub_id = resolve_publication_id(client, raw_ref)
        resp = client.post(f"/api/library/{pub_id}/onenote/create", {}, timeout=90)
        return {"action": "create", "publication_id": pub_id, **resp}
    raise CliError("请使用 onenote list、read、open 或 create")


def _onenote_location(note: dict) -> str:
    nb = str(note.get("notebook_name") or note.get("notebook") or "").strip()
    sec = str(note.get("section_name") or note.get("section") or "").strip()
    if nb and sec:
        return f"{nb}/{sec}"
    return nb or sec


def show_onenote(result: dict) -> str:
    if result.get("action") in {"open", "create"}:
        on = result.get("onenote") or {}
        verb = "已在桌面版 OneNote 中打开" if result["action"] == "open" else "已在 OneNote 创建并绑定笔记页"
        loc_text = _onenote_location(on)
        loc = f"（{loc_text}）" if loc_text else ""
        return f"{verb}：{on.get('title') or result.get('publication_id')}{loc}"
    if "items" in result:
        items = result.get("items") or []
        lines = [
            f"共找到 {result.get('total', len(items))} 道已关联 OneNote 的题目"
            + (f"（显示前 {len(items)} 条）：" if items else "。")
        ]
        for item in items:
            sid = item.get("short_id") or ""
            on = item.get("onenote") or {}
            note_title = on.get("title") or "答题页"
            loc_text = _onenote_location(on)
            loc = f" · {loc_text}" if loc_text else ""
            lines.append(f"  [{sid}] {item.get('source_filename')} 第 {item.get('number')} 题 → 「{note_title}」{loc}")
            if item.get("stem_preview"):
                lines.append(f"      {item['stem_preview']}")
        return "\n".join(lines)
    lines = [
        f"OneNote 笔记：{result.get('title') or '(无标题)'}  （关联题目 {result.get('short_id')} · {result.get('source_filename')} 第 {result.get('number')} 题）"
    ]
    if "stem" in result:
        lines.append(f"题干：{result['stem'] or '(无文字题干)'}")
        options = result.get("options") or {}
        for key in OPTION_KEYS:
            if str(options.get(key) or "").strip():
                lines.append(f"  {key}. {options[key]}")
        for image in result.get("question_image_paths") or []:
            lines.append(f"题面原图：{image}")
    elif result.get("stem_preview"):
        lines.append(f"题干摘要：{result['stem_preview']}")
    text = str(result.get("text") or "").strip()
    lines.append("笔记文字：\n" + text if text else "笔记文字：（当前页以手写墨迹/图片为主，无纯文本）")
    for img in result.get("image_paths") or []:
        lines.append(f"手写步骤图：{img}")
    if result.get("image_warning"):
        lines.append(f"截图提示：{result['image_warning']}")
    return "\n".join(lines)


def cmd_stats(client: Client, args) -> dict:
    """只读统计全库或指定试卷的题型、审核、答案、标签与 OneNote 关联全景。"""
    query: dict[str, str] = {"limit": "1"}
    on_query: dict[str, str] = {"limit": "1"}
    paper_info = None
    paper_ref = str(getattr(args, "paper", None) or "").strip()
    if paper_ref:
        paper_info = find_paper(client, paper_ref)
        query["document"] = paper_info["id"]
        on_query["document"] = paper_info["id"]
    lib = client.get("/api/library?" + urllib.parse.urlencode(query))
    notes = client.get("/api/library/onenote/notes?" + urllib.parse.urlencode(on_query))
    usage = client.get("/api/library/usage")
    drafts = client.get("/api/library/drafts")
    return {
        "paper": paper_summary(paper_info) if paper_info else None,
        "total_questions": int(lib.get("total") or 0),
        "facets": lib.get("facets") or {},
        "presence": lib.get("presence") or {},
        "tag_work": lib.get("tag_work") or {},
        "onenote_linked_total": int(notes.get("total") or 0),
        "usage_batches_total": int(usage.get("total") or len(usage.get("batches") or [])),
        "drafts_total": int(drafts.get("total") or len(drafts.get("drafts") or [])),
    }


def show_stats(result: dict) -> str:
    scope = f"资料《{result['paper']['name']}》" if result.get("paper") else "正式题库全局"
    facets = result.get("facets") or {}
    lines = [
        f"{scope}全景统计：共 {result.get('total_questions', 0)} 道已入库题目",
        f"  OneNote 已关联笔记：{result.get('onenote_linked_total', 0)} 道 | 出卷使用记录：{result.get('usage_batches_total', 0)} 批 | 组卷草稿：{result.get('drafts_total', 0)} 份",
    ]
    by_type = facets.get("type") or {}
    if by_type:
        type_str = "、".join(f"{TYPES.get(k, k)} {v}" for k, v in by_type.items() if v)
        if type_str:
            lines.append(f"  题型分布：{type_str}")
    by_review = facets.get("review") or {}
    if by_review:
        lines.append(f"  审核来源：人工 {by_review.get('human', 0)} / AI {by_review.get('ai', 0)}")
    by_ans = facets.get("answer") or {}
    if by_ans:
        lines.append(f"  答案情况：有答案/解析 {by_ans.get('yes', 0)} / 暂缺 {by_ans.get('no', 0)}")
    return "\n".join(lines)


def cmd_detail(client: Client, args) -> dict:
    """读取已入库题目的完整详情：定位信息、版本历史、一题多源证据、已保存答案解析及本机原图。"""
    raw_ref = " ".join(getattr(args, "ref", None) or []).strip()
    if not raw_ref:
        raise CliError("请给出题目编号（Q-xxxxxxxx）、UUID 或定位文本")
    located = client.get("/api/library/locate?" + urllib.parse.urlencode({"ref": raw_ref}))
    pub = located.get("publication") or {}
    pub_id = str(pub.get("id") or "").strip()
    if not pub_id:
        raise CliError(f"未能定位到题目：{raw_ref}")
    detail = client.get(f"/api/library/{pub_id}")
    sol = client.get(f"/api/library/{pub_id}/solution")
    return {
        "publication": detail.get("publication") or pub,
        "locator": located.get("locator") or pub.get("locator") or {},
        "local_images": located.get("local_images") or [],
        "history": detail.get("history") or [],
        "versions": detail.get("versions") or [],
        "sources": detail.get("sources") or [],
        "solution": sol.get("solution"),
        "previous_solution": sol.get("previous_solution"),
    }


def show_detail(result: dict) -> str:
    pub = result.get("publication") or {}
    locator = result.get("locator") or {}
    content = pub.get("content") or {}
    sid = locator.get("short_id") or f"Q-{str(pub.get('id') or '').replace('-', '')[:8].lower()}"
    lines = [
        f"[{sid}] {pub.get('source_filename') or ''} 第 {pub.get('number')} 题 · v{pub.get('version', 1)} · {TYPES.get(pub.get('question_type'), pub.get('question_type') or '')}",
        f"题干：{content.get('stem') or '(无文字题干)'}",
    ]
    options = content.get("options") or {}
    for key in OPTION_KEYS:
        if str(options.get(key) or "").strip():
            lines.append(f"  {key}. {options[key]}")
    sol = result.get("solution") or {}
    ans = sol.get("answer") or content.get("answer") or ""
    ana = sol.get("analysis") or content.get("analysis") or ""
    if ans:
        lines.append(f"当前答案：{ans}")
    if ana:
        lines.append(f"当前解析：{first_line(str(ana), 140)}")
    tags = [t.get("name") for t in (pub.get("tags") or []) if isinstance(t, dict) and t.get("name")]
    if tags:
        lines.append(f"已贴标签：{'、'.join(tags)}")
    if pub.get("display_name"):
        lines.append(f"名称：{pub['display_name']}")
    if pub.get("note"):
        lines.append(f"备注：{pub['note']}")
    for link in pub.get("links") or []:
        if not isinstance(link, dict) or not link.get("url"):
            continue
        extra = link_suffix(link)
        lines.append(f"参考链接：{link['url']}" + (f"（{extra}）" if extra else ""))
    sources = result.get("sources") or []
    history = result.get("history") or []
    lines.append(f"溯源与版本：{len(sources)} 份原卷证据 · 共 {len(history)} 个版本")
    for img in result.get("local_images") or []:
        lines.append(f"本机原图：{img}")
    return "\n".join(lines)


def cmd_tags(client: Client, args) -> dict:
    """只读查看当前用户的知识点与解题方法标签目录（绝不修改目录结构）。"""
    data = client.get("/api/library/tags")
    kind = str(getattr(args, "kind", None) or "").strip()
    tags = list(data.get("tags") or [])
    if kind:
        tags = [t for t in tags if t.get("kind") == kind]
    return {
        "kind": kind or "all",
        "total": len(tags),
        "published_questions": data.get("published_questions", 0),
        "tagged_questions": data.get("tagged_questions", 0),
        "questions_pending_review": data.get("questions_pending_review", 0),
        "tags": tags,
    }


def show_tags(result: dict) -> str:
    tags = result.get("tags") or []
    lines = [
        f"标签目录（筛选：{result.get('kind', 'all')}）：共 {result.get('total', len(tags))} 个标签 "
        f"| 全库 {result.get('published_questions', 0)} 题，已贴标 {result.get('tagged_questions', 0)} 题"
    ]
    for t in tags[:40]:
        kind_label = "方法" if t.get("kind") == "method" else "知识点"
        lines.append(
            f"  [{kind_label}] {t.get('name')}（直接 {t.get('count', 0)} / 含子级 {t.get('subtree_count', 0)} 题）"
        )
    if len(tags) > 40:
        lines.append(f"  ……还有 {len(tags) - 40} 个标签（加 --json 查看完整目录）")
    return "\n".join(lines)


def cmd_usage(client: Client, args) -> dict:
    """只读查看近期组卷/打印用题记录，防止新组卷与近期周测/考试撞车。"""
    data = client.get("/api/library/usage")
    limit = max(1, min(100, int(getattr(args, "limit", 20) or 20)))
    batches = list(data.get("batches") or [])[:limit]
    return {"total": int(data.get("total") or len(data.get("batches") or [])), "batches": batches}


def show_usage(result: dict) -> str:
    batches = result.get("batches") or []
    lines = [
        f"共 {result.get('total', len(batches))} 条近期组卷记录"
        + (f"（显示前 {len(batches)} 条）：" if batches else "。")
    ]
    for b in batches:
        lines.append(
            f"  [{b.get('id', '')[:8]}] 《{b.get('title')}》 · {len(b.get('ids') or [])} 题 · {b.get('paper_spec', 'a4')} · {str(b.get('created_at') or '')[:10]}"
        )
    return "\n".join(lines)


def _draft_print_options(args, existing: dict | None = None) -> dict:
    opts = dict(existing or {})
    if getattr(args, "paper_spec", None):
        opts["paper_spec"] = args.paper_spec
    if getattr(args, "document", None):
        opts["document"] = args.document
    if getattr(args, "scoring", None) is True:
        opts["scoring_enabled"] = True
    elif getattr(args, "scoring", None) is False:
        opts["scoring_enabled"] = False
    return opts


def cmd_drafts(client: Client, args) -> dict:
    """查看或保存组卷草稿（严禁通过 CLI/MCP 删除草稿）。"""
    action = getattr(args, "drafts_command", None) or "list"
    if action == "list":
        return client.get("/api/library/drafts")
    if action == "show":
        return client.get(f"/api/library/drafts/{args.draft_id}")
    if action == "create":
        file_path = getattr(args, "file", None)
        if file_path:
            payload = json.loads(Path(file_path).expanduser().read_text(encoding="utf-8-sig"))
            if not isinstance(payload, dict):
                raise CliError("草稿 JSON 文件必须是对象")
            return client.post("/api/library/drafts", payload)
        raw_qids = list(getattr(args, "questions", None) or [])
        if not raw_qids:
            raise CliError("请用 --questions 指定至少一道题目（短码或 UUID），或用 --file 传草稿 JSON")
        resolved_ids = [resolve_publication_id(client, ref) for ref in raw_qids]
        title = str(getattr(args, "title", None) or "").strip()
        if not title:
            raise CliError("请用 --title 指定试卷草稿标题")
        body: dict = {"title": title, "ids": resolved_ids}
        opts = _draft_print_options(args)
        if opts:
            body["print_options"] = opts
        return client.post("/api/library/drafts", body)
    if action == "update":
        cur_resp = client.get(f"/api/library/drafts/{args.draft_id}")
        cur = cur_resp.get("draft") or {}
        if not cur:
            raise CliError(f"找不到组卷草稿 {args.draft_id}")
        raw_qids = getattr(args, "questions", None)
        ids = [resolve_publication_id(client, ref) for ref in raw_qids] if raw_qids else list(cur.get("ids") or [])
        title = str(getattr(args, "title", None) or cur.get("title") or "").strip()
        opts = _draft_print_options(args, cur.get("print_options") or {})
        body = {"title": title, "ids": ids, "print_options": opts, "revision": cur.get("revision")}
        return client.put(f"/api/library/drafts/{cur['id']}", body)
    raise CliError("请使用 drafts list、show、create 或 update")


def show_drafts(result: dict) -> str:
    if "draft" in result:
        d = result["draft"]
        opts = d.get("print_options") or {}
        return (
            f"组卷草稿：[{d.get('id')}] 《{d.get('title')}》（v{d.get('revision', 1)}）\n"
            f"  题数：{len(d.get('ids') or [])} 道 · 版式：{opts.get('paper_spec', 'a4')} · 卷种：{opts.get('document', 'questions')} · 赋分：{'开' if opts.get('scoring_enabled') else '关'}"
        )
    drafts = result.get("drafts") or []
    lines = [f"共 {result.get('total', len(drafts))} 份组卷草稿："]
    for d in drafts:
        lines.append(
            f"  [{d.get('id', '')[:8]}] 《{d.get('title')}》 · {len(d.get('ids') or [])} 题 · 更新于 {str(d.get('updated_at') or '')[:16]}"
        )
    return "\n".join(lines)


_EXPORT_FORMATS = ("pdf", "docx", "split")
_EXPORT_SUFFIX = {"pdf": ".pdf", "docx": ".docx", "split": ".zip"}
_EXPORT_MIME = {
    "pdf": "application/pdf",
    "docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    "split": "application/zip",
}


def _export_print_options(args, base: dict | None = None) -> dict:
    opts = dict(base or {})
    inline = getattr(args, "print_options", None)
    if isinstance(inline, dict):
        opts.update(inline)
    file_path = getattr(args, "print_options_file", None)
    if file_path:
        try:
            loaded = json.loads(Path(file_path).expanduser().read_text(encoding="utf-8-sig"))
        except (OSError, ValueError) as error:
            raise CliError(f"读取排版设置文件失败：{error}") from None
        if not isinstance(loaded, dict):
            raise CliError("排版设置文件必须是 JSON 对象")
        opts.update(loaded)
    if getattr(args, "paper_spec", None):
        opts["paper_spec"] = args.paper_spec
    if getattr(args, "document", None):
        opts["document"] = args.document
    if getattr(args, "answer_layout", None):
        opts["answer_layout"] = args.answer_layout
    if getattr(args, "option_layout", None):
        opts["option_layout"] = args.option_layout
    if getattr(args, "group_mode", None):
        opts["group_mode"] = args.group_mode
    if getattr(args, "font_size", None):
        opts["font_size"] = args.font_size
    if getattr(args, "answer_space", None) is not None:
        text = str(args.answer_space).strip()
        if text == "auto":
            opts["answer_space"] = "auto"
        else:
            try:
                value = float(text)
            except ValueError:
                raise CliError("--answer-space 只能填 auto 或 0–200 的毫米数") from None
            if value < 0 or value > 200 or value != int(value):
                raise CliError("--answer-space 只能填 auto 或 0–200 的整数毫米数")
            opts["answer_space"] = int(value)
    if getattr(args, "origin", None) is not None:
        opts["origin"] = bool(args.origin)
    if getattr(args, "student_info", None) is not None:
        opts["student_info"] = bool(args.student_info)
    if getattr(args, "scoring", None) is not None:
        opts["scoring_enabled"] = bool(args.scoring)
    return opts


def _export_filename(disposition: str | None, title: str, fmt: str) -> str:
    fallback = (re.sub(r'[\\/:*?"<>|]+', "_", title).strip() or "练习") + _EXPORT_SUFFIX[fmt]
    if not disposition:
        return fallback
    match = re.search(r"filename\*\s*=\s*UTF-8''([^;]+)", disposition, re.I)
    if match:
        try:
            name = urllib.parse.unquote(match.group(1).strip().strip('"'))
        except Exception:
            name = ""
        if name:
            return Path(name.replace("\\", "/")).name or fallback
    match = re.search(r'filename\s*=\s*"([^"]+)"', disposition, re.I)
    if match:
        return Path(match.group(1).replace("\\", "/")).name or fallback
    return fallback


def cmd_export(client: Client, args) -> dict:
    """导出组卷草稿或指定题目为 PDF / Word（公式由服务端自动排版，不需要浏览器预览）。"""
    draft_id = getattr(args, "draft", None)
    raw_qids = list(getattr(args, "questions", None) or [])
    if bool(draft_id) == bool(raw_qids):
        raise CliError("请用 --draft 指定一份组卷草稿，或用 --questions 指定题目（二选一）")
    draft: dict = {}
    if draft_id:
        draft = client.get(f"/api/library/drafts/{draft_id}").get("draft") or {}
        if not draft:
            raise CliError(f"找不到组卷草稿 {draft_id}")
        ids = list(draft.get("ids") or [])
        if not ids:
            raise CliError("这份组卷草稿里还没有题目")
    else:
        ids = [resolve_publication_id(client, ref) for ref in raw_qids]
    title = str(getattr(args, "title", None) or draft.get("title") or "练习").strip() or "练习"
    opts = _export_print_options(args, draft.get("print_options") or {})
    formats: list[str] = []
    for raw in getattr(args, "formats", None) or ["pdf"]:
        for piece in str(raw).replace("，", ",").split(","):
            name = piece.strip().lower()
            if not name:
                continue
            if name == "word":
                name = "docx"
            if name == "all":
                formats.extend(["pdf", "docx"])
            elif name in _EXPORT_FORMATS:
                formats.append(name)
            else:
                raise CliError("--formats 只能选 pdf、docx、split 或 all")
    formats = list(dict.fromkeys(formats)) or ["pdf"]
    out_arg = getattr(args, "out", None)
    out = Path(out_arg).expanduser().resolve() if out_arg else Path.cwd()
    single_target = None
    if len(formats) == 1 and out.suffix.lower() == _EXPORT_SUFFIX[formats[0]] and (not out.exists() or out.is_file()):
        single_target = out
    elif out.exists() and not out.is_dir():
        raise CliError("导出多个格式时，--out 请填写目录路径")
    exported = []
    for fmt in formats:
        body = {"ids": ids, "title": title, "print_options": opts, "format": fmt}
        if draft.get("solutions"):
            body["solutions"] = draft["solutions"]
        data, headers = client.download("/api/library/export-auto", body, timeout=300)
        mime = headers.get("content-type", "").split(";", 1)[0].strip()
        if mime != _EXPORT_MIME[fmt]:
            raise CliError(f"导出返回类型不正确（{mime or '未知'}），未保存文件")
        count = headers.get("x-question-count")
        if count is not None and str(count) != str(len(ids)):
            raise CliError("导出题目数量与草稿不一致，未保存文件")
        if fmt == "pdf" and not data.startswith(b"%PDF-"):
            raise CliError("PDF 文件不完整，未保存文件")
        if fmt in {"docx", "split"} and not data.startswith(b"PK\x03\x04"):
            raise CliError("Word 文件不完整，未保存文件")
        filename = _export_filename(headers.get("content-disposition"), title, fmt)
        target = single_target if single_target is not None else out / filename
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(data)
        warning = ""
        raw_warning = " ".join(filter(None, [headers.get("x-qb-layout-warning"), headers.get("x-qb-export-warning")]))
        if raw_warning:
            try:
                warning = urllib.parse.unquote(raw_warning)
            except Exception:
                warning = raw_warning
        entry: dict = {
            "format": fmt,
            "path": str(target),
            "filename": filename,
            "bytes": len(data),
            "question_count": len(ids),
        }
        if headers.get("x-page-count", "").isdigit():
            entry["pages"] = int(headers["x-page-count"])
        if warning:
            entry["warning"] = warning
        exported.append(entry)
    return {"title": title, "question_count": len(ids), "exported": exported}


def show_export(result: dict) -> str:
    labels = {"pdf": "PDF", "docx": "Word", "split": "Word（题目卷+答案卷 ZIP）"}
    lines = [f"已导出《{result.get('title', '练习')}》（{result.get('question_count', 0)} 题）："]
    for entry in result.get("exported") or []:
        fmt = entry.get("format", "")
        size = max(1, round(int(entry.get("bytes", 0)) / 1024))
        pages = f" · {entry['pages']} 页" if entry.get("pages") else ""
        lines.append(f"  {labels.get(fmt, fmt)}：{entry.get('path')}（{size} KB{pages}）")
        if entry.get("warning"):
            lines.append(f"    提示：{entry['warning']}")
    return "\n".join(lines)


def cmd_dedup(client: Client, _args) -> dict:
    """只读扫描潜在重题簇、相似变式建议与已有变式题组（绝不自动合并或删题）。"""
    return client.get("/api/library/dedup/scan", timeout=60)


def show_dedup(result: dict) -> str:
    dups = result.get("duplicate_groups") or []
    sugg = result.get("variant_suggestions") or []
    groups = result.get("variant_groups") or []
    lines = [f"重题与变式扫描：疑似重题簇 {len(dups)} 组 · 变式建议 {len(sugg)} 对 · 已建变式组 {len(groups)} 组"]
    for g in dups[:10]:
        items = g.get("items") or []
        sids = "、".join(it.get("short_id") or it.get("id", "")[:8] for it in items)
        lines.append(f"  [重题 {g.get('score', 0):.0%}] {sids}")
    for s in sugg[:10]:
        a, b = s.get("a") or {}, s.get("b") or {}
        lines.append(f"  [建议变式 {s.get('score', 0):.0%}] {a.get('short_id', '')} ↔ {b.get('short_id', '')}")
    return "\n".join(lines)


def cmd_variants(client: Client, args) -> dict:
    """将多道入库题目绑定为可互换变式题组，或解除某道题的绑定（均可在软件或 CLI 互逆还原）。"""
    action = getattr(args, "variants_command", None)
    if action == "bind":
        refs = list(getattr(args, "questions", None) or [])
        if len(refs) < 2:
            raise CliError("绑定变式题至少需要指定 2 道题")
        pub_ids = [resolve_publication_id(client, ref) for ref in refs]
        return client.post("/api/library/variants/bind", {"publication_ids": pub_ids})
    if action == "unbind":
        pub_id = resolve_publication_id(client, getattr(args, "question", ""))
        return client.post("/api/library/variants/unbind", {"publication_id": pub_id})
    raise CliError("请使用 variants bind 或 variants unbind")


def show_variants(result: dict) -> str:
    if result.get("variant_group_id") and result.get("items"):
        sids = "、".join(it.get("short_id") or it.get("id", "")[:8] for it in result["items"])
        return f"已绑定变式题组 {result['variant_group_id']}：{sids}"
    return "已完成变式题组操作。"
