"""题库文件夹、资料归组、章节目录与标签个人分组。"""

from __future__ import annotations

import json
from pathlib import Path

from .core import Client, CliError, find_paper, short

SORT_MODES = ("time_desc", "time_asc", "name", "count_desc", "manual", "default")


def _load_section_map(path: str) -> list[dict]:
    raw_text = Path(path).expanduser().read_text(encoding="utf-8-sig")
    try:
        parsed = json.loads(raw_text)
    except ValueError as exc:
        raise CliError(f"章节映射文件不是合法 JSON：{exc}") from None
    if isinstance(parsed, dict):
        return [{"publication_id": str(k), "section": str(v or "")} for k, v in parsed.items()]
    if isinstance(parsed, list):
        items = []
        for entry in parsed:
            if not isinstance(entry, dict) or not entry.get("publication_id"):
                raise CliError("章节映射列表每项必须包含 publication_id 和 section")
            items.append({"publication_id": str(entry["publication_id"]), "section": str(entry.get("section") or "")})
        return items
    raise CliError("章节映射文件格式应为 {题目ID: 章节名} 或 [{publication_id, section}]")


def _load_tree_payload(path: str) -> dict:
    raw_text = Path(path).expanduser().read_text(encoding="utf-8-sig")
    try:
        parsed = json.loads(raw_text)
    except ValueError as exc:
        raise CliError(f"目录树文件不是合法 JSON：{exc}") from None
    if isinstance(parsed, list):
        return {"tree": parsed}
    if isinstance(parsed, dict):
        if "tree" not in parsed or not isinstance(parsed["tree"], list):
            raise CliError("目录树 JSON 对象必须包含 tree 数组")
        return dict(parsed)
    raise CliError("目录树文件应为节点数组 [...] 或包含 tree 字段的 JSON 对象")


def cmd_folders(client: Client, args) -> dict:
    sub = getattr(args, "folders_command", None) or "list"
    if sub in {"list", "tree"}:
        return client.get("/api/library/folders")
    if sub == "create":
        payload: dict = {"action": "create", "name": args.name}
        if getattr(args, "parent", None):
            payload["parent_id"] = args.parent
        if getattr(args, "questions", None):
            payload["question_ids"] = list(args.questions)
        if getattr(args, "sort_order", None) is not None:
            payload["sort_order"] = args.sort_order
        return client.post("/api/library/folders", payload)
    if sub == "rename":
        return client.post("/api/library/folders", {"action": "rename", "folder_id": args.folder, "name": args.name})
    if sub == "move":
        target = str(args.folder or "").strip()
        raw_parent = getattr(args, "parent", None)
        payload = {}
        if getattr(args, "sort_order", None) is not None:
            payload["sort_order"] = args.sort_order
        if target.startswith(("paper:", "book:")):
            payload["action"] = "move_doc"
            payload["doc_id"] = target
            payload["parent_id"] = "section:folders" if raw_parent is None else raw_parent
        else:
            payload["action"] = "move"
            payload["folder_id"] = target
            payload["parent_id"] = raw_parent
        return client.post("/api/library/folders", payload)
    if sub == "delete":
        return client.post("/api/library/folders", {"action": "delete", "folder_id": args.folder})
    if sub == "merge":
        payload = {"action": "merge", "source_id": args.source, "target_id": args.target}
        if getattr(args, "name", None):
            payload["name"] = args.name
        return client.post("/api/library/folders", payload)
    if sub == "intersect":
        payload = {"action": "intersect", "source_id": args.source, "target_id": args.target}
        if getattr(args, "name", None):
            payload["name"] = args.name
        return client.post("/api/library/folders", payload)
    if sub in {"delete-doc", "archive-doc"}:
        paper = find_paper(client, args.doc)
        return client.post(
            "/api/library/folders",
            {
                "action": "archive_doc",
                "doc_id": paper["id"],
                "delete_questions": bool(getattr(args, "delete_questions", False)),
            },
        )
    if sub == "add":
        return client.post(
            "/api/library/folders",
            {"action": "add_questions", "target_id": args.target, "question_ids": list(args.questions)},
        )
    if sub == "remove":
        return client.post(
            "/api/library/folders",
            {"action": "remove_questions", "target_id": args.target, "question_ids": list(args.questions)},
        )
    if sub == "sort":
        return client.post("/api/library/folders", {"action": "set_sort", "target_id": args.target, "mode": args.mode})
    if sub == "reorder":
        payload = {
            "action": "reorder",
            "parent_id": args.parent,
            "order": list(args.children),
            "set_manual": not getattr(args, "no_manual", False),
        }
        if getattr(args, "smart", False):
            payload["kind"] = "smart"
        return client.post("/api/library/folders", payload)
    if sub == "apply-tree":
        payload = _load_tree_payload(args.file)
        payload["action"] = "apply_tree"
        if getattr(args, "root", None) is not None:
            payload["root"] = args.root
        if getattr(args, "mode", None) is not None:
            payload["mode"] = args.mode
        if getattr(args, "no_takeover", False):
            payload["takeover"] = False
        if getattr(args, "no_manual_sort", False):
            payload["set_manual_sort"] = False
        if getattr(args, "sync_sections", False):
            payload["sync_sections"] = True
        if getattr(args, "dry_run", False):
            payload["dry_run"] = True
        return client.post("/api/library/folders", payload, timeout=300)
    if sub == "custom-tree":
        paper = find_paper(client, args.paper)
        return client.post(
            "/api/library/folders", {"action": "set_custom_tree", "doc_id": paper["id"], "enabled": args.state == "on"}
        )
    if sub == "set-section":
        if getattr(args, "map_file", None):
            items = _load_section_map(args.map_file)
            return client.post("/api/library/folders", {"action": "set_section", "items": items})
        if args.section is None or not getattr(args, "questions", None):
            raise CliError("请提供 --section 和至少一道题目编号，或使用 --map-file 指定映射 JSON")
        return client.post(
            "/api/library/folders",
            {"action": "set_section", "section": args.section, "question_ids": list(args.questions)},
        )
    if sub == "paper":
        paper = find_paper(client, args.paper)
        body: dict = {}
        if getattr(args, "name", None) is not None:
            body["name"] = args.name
        if getattr(args, "type", None) is not None:
            body["material_type"] = args.type
        if not body:
            raise CliError("请指定 --name 新名称或 --type exam|book")
        return client.patch(f"/api/papers/{paper['id']}", body)
    if sub == "tag-group":
        tg_sub = getattr(args, "tag_group_command", None) or "list"
        if tg_sub == "list":
            return client.get("/api/library/tag-groups")
        if tg_sub == "create":
            payload = {"action": "create_group", "name": args.name}
            if getattr(args, "color", None):
                payload["color"] = args.color
            if getattr(args, "tags", None):
                payload["tag_ids"] = list(args.tags)
            return client.post("/api/library/tag-groups", payload)
        if tg_sub == "rename":
            return client.post(
                "/api/library/tag-groups", {"action": "update_group", "group_id": args.group, "name": args.name}
            )
        if tg_sub == "delete":
            return client.post("/api/library/tag-groups", {"action": "delete_group", "group_id": args.group})
        if tg_sub == "add-tags":
            return client.post(
                "/api/library/tag-groups", {"action": "add_tags", "group_id": args.group, "tag_ids": list(args.tags)}
            )
        if tg_sub == "remove-tags":
            return client.post(
                "/api/library/tag-groups", {"action": "remove_tags", "group_id": args.group, "tag_ids": list(args.tags)}
            )
        if tg_sub == "set-tags":
            return client.post(
                "/api/library/tag-groups",
                {"action": "set_tags", "group_id": args.group, "tag_ids": list(getattr(args, "tags", None) or [])},
            )
        if tg_sub == "undo":
            payload = {"action": "undo"}
            if getattr(args, "operation_id", None):
                payload["operation_id"] = args.operation_id
            return client.post("/api/library/tag-groups", payload)
        raise CliError(f"不支持的个人分组操作：{tg_sub}")
    if sub == "undo":
        payload = {}
        if getattr(args, "operation_id", None):
            payload["operation_id"] = args.operation_id
        return client.post("/api/library/folders/undo", payload)
    raise CliError(f"不支持的文件夹命令：{sub}")


def _format_placed_doc(doc: dict, indent: int = 2) -> list[str]:
    lines: list[str] = []
    pad = " " * indent
    icon = "📚" if doc.get("material_type") == "book" else "📄"
    custom_tag = " [自定义目录]" if doc.get("custom_tree") else ""
    sort_tag = f" [排序:{doc['sort_mode']}]" if doc.get("sort_mode") else ""
    lines.append(
        f"{pad}- {icon} {doc['name']} ({doc.get('folder_count', 0)} 题){custom_tag}{sort_tag}  node={doc['node_id']}"
    )
    if doc.get("subfolders"):
        lines.extend(_format_uf_tree(doc["subfolders"], indent + 2))
    for sub_doc in doc.get("placed_docs") or []:
        lines.extend(_format_placed_doc(sub_doc, indent + 2))
    return lines


def _format_uf_tree(nodes: list[dict], indent: int = 2) -> list[str]:
    lines: list[str] = []
    pad = " " * indent
    for node in nodes:
        sort_tag = f" [排序:{node['sort_mode']}]" if node.get("sort_mode") else ""
        lines.append(f"{pad}- 📁 {node['name']} ({node.get('count', 0)} 题){sort_tag}  id={node['id']}")
        if node.get("children"):
            lines.extend(_format_uf_tree(node["children"], indent + 2))
        for doc in node.get("placed_docs") or []:
            lines.extend(_format_placed_doc(doc, indent + 2))
    return lines


def _format_preview_tree(nodes: list[dict], indent: int = 2) -> list[str]:
    lines: list[str] = []
    pad = " " * indent
    for node in nodes:
        lines.append(f"{pad}- 📁 {node['name']} ({node.get('question_count', 0)} 题)  id={node['id']}")
        for doc in node.get("docs") or []:
            lines.append(f"{pad}  - 📄 {doc['name']}  node={doc['node_id']}")
        if node.get("children"):
            lines.extend(_format_preview_tree(node["children"], indent + 2))
    return lines


def show_folders(result: dict) -> str:
    if result.get("dry_run"):
        lines = [result.get("message") or "目录树干跑预览："]
        s = result.get("summary") or {}
        lines.append(
            f"目标={result.get('root')} 模式={result.get('mode')} 自定义目录接管={result.get('takeover')} "
            f"最大深度={s.get('max_depth_used', 0)}"
        )
        if result.get("preview_tree"):
            lines.extend(_format_preview_tree(result["preview_tree"]))
        return "\n".join(lines)
    if "paper" in result and "tree" not in result:
        p = result["paper"]
        kind = "教材" if p.get("material_type") == "book" else "试卷"
        return f"已更新资料：{p.get('name')}（{kind}，id={short(p.get('id', ''))}）"
    if result.get("archived") is True and result.get("doc_id"):
        lines = [result.get("message") or "已删除资料文件夹"]
        if result.get("withdrawn_count"):
            lines.append(f"已移入回收站题目：{result['withdrawn_count']} 道")
        else:
            lines.append("文件夹内题目均保留在题库中，未删除任何题目")
        return "\n".join(lines)
    if "groups" in result and "tree" not in result:
        lines = [result["message"]] if result.get("message") else []
        groups = result.get("groups") or []
        lines.append(f"个人分组（共 {len(groups)} 个）：")
        for g in groups:
            tag_names = "、".join(t["name"] for t in (g.get("tags") or [])) or "空"
            lines.append(f"  - {g['name']}（id={short(g['id'])}）：{tag_names}")
        return "\n".join(lines)
    lines: list[str] = []
    if result.get("message"):
        lines.append(result["message"])
    tree = result.get("tree")
    if not isinstance(tree, dict):
        return "\n".join(lines) or "文件夹已更新。"
    lines.append(
        f"题库文件夹树（全局排序：{tree.get('global_sort_mode', 'time_desc')}，版本 rev={result.get('revision', 0)}）："
    )
    lines.append("我的文件夹：")
    uf_lines = _format_uf_tree(tree.get("user_folders") or [])
    for doc in tree.get("root_placed_docs") or []:
        uf_lines.extend(_format_placed_doc(doc, 2))
    lines.extend(uf_lines or ["  （暂无自建文件夹）"])
    papers_list = tree.get("papers") or []
    lines.append(f"试卷（{len(papers_list)} 份）：")
    for p in papers_list[:30]:
        lines.append(f"  - 📄 {p['name']} ({p.get('folder_count', 0)} 题)  node={p['node_id']}")
        lines.extend(_format_uf_tree(p.get("subfolders") or [], 4))
        for doc in p.get("placed_docs") or []:
            lines.extend(_format_placed_doc(doc, 4))
    books_list = tree.get("books") or []
    lines.append(f"教材版本（{len(books_list)} 本）：")
    for b in books_list[:30]:
        custom_tag = " [自定义目录]" if b.get("custom_tree") else ""
        lines.append(f"  - 📚 {b['name']} ({b.get('folder_count', 0)} 题){custom_tag}  node={b['node_id']}")
        for sec in (b.get("sections") or [])[:20]:
            lines.append(f"    · {sec['name']} ({sec['count']} 题)")
        lines.extend(_format_uf_tree(b.get("subfolders") or [], 4))
        for doc in b.get("placed_docs") or []:
            lines.extend(_format_placed_doc(doc, 4))
    tgroups = tree.get("tag_groups") or []
    lines.append(f"标签个人分组（{len(tgroups)} 个）：")
    for g in tgroups:
        tag_names = "、".join(t["name"] for t in (g.get("tags") or [])) or "空"
        lines.append(f"  - 🏷 {g['name']}（id={short(g['id'])}）：{tag_names}")
    return "\n".join(lines)
