"""MCP 工具模块：library。"""

from __future__ import annotations

from typing import Any

from ..core import TYPES, Client, CliError, find_paper
from ..folders import SORT_MODES
from ..library import (
    cmd_annotate,
    cmd_annotations,
    cmd_clear_ai_answers,
    cmd_dedup,
    cmd_detail,
    cmd_drafts,
    cmd_export,
    cmd_library,
    cmd_links,
    cmd_locate,
    cmd_onenote,
    cmd_regroup,
    cmd_relation,
    cmd_stats,
    cmd_tags,
    cmd_usage,
    cmd_variants,
    resolve_publication_id,
)
from .registry import PAPER, McpRegistry, _ns, _schema


def _relation_handler(action: str):
    def _handle(client: Client, a: dict[str, Any], _profile: str | None) -> tuple[dict | list, list[str]]:
        return cmd_relation(
            client,
            _ns(
                action=action,
                parent_id=a.get("publication_id") if action == "tree" else a.get("parent_id"),
                child_id=a.get("child_id"),
                relation_type=a.get("relation_type", "guiding"),
                sort_order=a.get("sort_order", 0),
                note=a.get("note", ""),
            ),
        ), []

    return _handle


def _handle_search_library(client: Client, a: dict[str, Any], _profile: str | None) -> tuple[dict | list, list[str]]:
    return cmd_library(
        client,
        _ns(
            keywords=str(a.get("keywords") or "").split(),
            paper=a.get("paper"),
            folder=a.get("folder"),
            type=a.get("type"),
            review=a.get("review"),
            answer=a.get("answer"),
            tag=a.get("tag"),
            limit=int(a.get("limit") or 20),
            offset=a.get("offset"),
            sort=a.get("sort"),
            exclude_used_days=a.get("exclude_used_days"),
            has_analysis=bool(a.get("has_analysis")),
            untagged=bool(a.get("untagged")),
        ),
    ), []


def _handle_library_stats(client: Client, a: dict[str, Any], _profile: str | None) -> tuple[dict | list, list[str]]:
    return cmd_stats(client, _ns(paper=a.get("paper"))), []


def _handle_locate_question(client: Client, a: dict[str, Any], _profile: str | None) -> tuple[dict | list, list[str]]:
    result = cmd_locate(client, _ns(ref=[str(a.get("ref") or "")]))
    paths = [str(p) for p in (result.get("local_images") or []) if p]
    return result, paths


def _handle_get_question_detail(client: Client, a: dict[str, Any], _profile: str | None) -> tuple[dict | list, list[str]]:
    result = cmd_detail(client, _ns(ref=[str(a.get("ref") or "")]))
    paths = [str(p) for p in (result.get("local_images") or []) if p]
    return result, paths


def _handle_set_question_links(client: Client, a: dict[str, Any], _profile: str | None) -> tuple[dict | list, list[str]]:
    result = cmd_links(
        client, _ns(ref=[str(a.get("ref") or "")], link=a.get("links") or [], clear=bool(a.get("clear_links")))
    )
    return result, []


def _handle_set_question_annotation(client: Client, a: dict[str, Any], _profile: str | None) -> tuple[dict | list, list[str]]:
    result = cmd_annotate(
        client,
        _ns(
            ref=[str(a.get("ref") or "")],
            name=a.get("name"),
            note=a.get("note"),
            clear_name=bool(a.get("clear_name")),
            clear_note=bool(a.get("clear_note")),
        ),
    )
    return result, []


def _handle_clear_ai_answers(client: Client, a: dict[str, Any], _profile: str | None) -> tuple[dict | list, list[str]]:
    return (
        cmd_clear_ai_answers(
            client,
            _ns(
                questions=list(a.get("questions") or []),
                paper=a.get("paper"),
                group_id=a.get("group_id"),
                all=bool(a.get("all")),
                apply=bool(a.get("apply")),
                undo=None,
            ),
        ),
        [],
    )


def _handle_regroup_questions(client: Client, a: dict[str, Any], _profile: str | None) -> tuple[dict | list, list[str]]:
    return (
        cmd_regroup(
            client,
            _ns(
                refs=list(a.get("refs") or []),
                group_id=a.get("group_id"),
                group_title=a.get("group_title"),
                dry_run=bool(a.get("dry_run")),
                undo=None,
            ),
        ),
        [],
    )


def _handle_undo_metadata_batch(client: Client, a: dict[str, Any], _profile: str | None) -> tuple[dict | list, list[str]]:
    return (
        cmd_clear_ai_answers(
            client,
            _ns(questions=[], paper=None, group_id=None, all=False, apply=False, undo=str(a.get("batch_id") or "")),
        ),
        [],
    )


def _handle_export_question_annotations(client: Client, a: dict[str, Any], _profile: str | None) -> tuple[dict | list, list[str]]:
    return (cmd_annotations(client, _ns(annotations_command="export", file=str(a.get("path") or ""))), [])


def _handle_import_question_annotations(client: Client, a: dict[str, Any], _profile: str | None) -> tuple[dict | list, list[str]]:
    return (
        cmd_annotations(
            client,
            _ns(
                annotations_command="import",
                file=str(a.get("path") or ""),
                overwrite=bool(a.get("overwrite")),
                dry_run=True if a.get("dry_run") is None else bool(a.get("dry_run")),
            ),
        ),
        [],
    )


def _handle_list_tags(client: Client, a: dict[str, Any], _profile: str | None) -> tuple[dict | list, list[str]]:
    return cmd_tags(client, _ns(kind=a.get("kind"))), []


def _handle_scan_duplicates(client: Client, a: dict[str, Any], _profile: str | None) -> tuple[dict | list, list[str]]:
    return cmd_dedup(client, _ns()), []


def _handle_bind_variants(client: Client, a: dict[str, Any], _profile: str | None) -> tuple[dict | list, list[str]]:
    return cmd_variants(client, _ns(variants_command="bind", questions=list(a.get("question_ids") or []))), []


def _handle_unbind_variant(client: Client, a: dict[str, Any], _profile: str | None) -> tuple[dict | list, list[str]]:
    return cmd_variants(client, _ns(variants_command="unbind", question=str(a.get("question_id") or ""))), []


def _handle_list_onenote_notes(client: Client, a: dict[str, Any], _profile: str | None) -> tuple[dict | list, list[str]]:
    return cmd_onenote(
        client,
        _ns(
            onenote_command="list",
            paper=a.get("paper"),
            q=a.get("q"),
            days=a.get("days"),
            limit=int(a.get("limit") or 50),
        ),
    ), []


def _handle_read_onenote_note(client: Client, a: dict[str, Any], _profile: str | None) -> tuple[dict | list, list[str]]:
    include_images = True if a.get("include_images") is None else bool(a.get("include_images"))
    result = cmd_onenote(
        client,
        _ns(
            onenote_command="read",
            ref=[str(a.get("ref") or "")],
            no_images=not include_images,
            max_pages=int(a.get("max_pages") or 3),
        ),
    )
    paths = [str(p) for p in (result.get("image_paths") or []) if p]
    return result, paths


def _handle_open_onenote_note(client: Client, a: dict[str, Any], _profile: str | None) -> tuple[dict | list, list[str]]:
    return cmd_onenote(client, _ns(onenote_command="open", ref=[str(a.get("ref") or "")])), []


def _handle_create_onenote_note(client: Client, a: dict[str, Any], _profile: str | None) -> tuple[dict | list, list[str]]:
    return cmd_onenote(client, _ns(onenote_command="create", ref=[str(a.get("ref") or "")])), []


def _handle_list_exam_usage(client: Client, a: dict[str, Any], _profile: str | None) -> tuple[dict | list, list[str]]:
    return cmd_usage(client, _ns(limit=int(a.get("limit") or 20))), []


def _handle_list_drafts(client: Client, a: dict[str, Any], _profile: str | None) -> tuple[dict | list, list[str]]:
    return cmd_drafts(client, _ns(drafts_command="list")), []


def _handle_get_draft(client: Client, a: dict[str, Any], _profile: str | None) -> tuple[dict | list, list[str]]:
    return cmd_drafts(client, _ns(drafts_command="show", draft_id=str(a.get("draft_id") or ""))), []


def _handle_save_draft(client: Client, a: dict[str, Any], _profile: str | None) -> tuple[dict | list, list[str]]:
    draft_id = str(a.get("draft_id") or "").strip()
    qids = [resolve_publication_id(client, str(ref)) for ref in (a.get("question_ids") or [])]
    if not qids:
        raise CliError("请提供 question_ids")
    print_opts = a.get("print_options") if isinstance(a.get("print_options"), dict) else None
    if draft_id:
        cur = client.get(f"/api/library/drafts/{draft_id}").get("draft") or {}
        if not cur:
            raise CliError(f"找不到组卷草稿 {draft_id}")
        merged_opts = {**(cur.get("print_options") or {}), **(print_opts or {})}
        return client.put(
            f"/api/library/drafts/{cur['id']}",
            {
                "title": str(a.get("title") or cur.get("title") or "").strip(),
                "ids": qids,
                "print_options": merged_opts,
                "revision": cur.get("revision"),
            },
        ), []
    title = str(a.get("title") or "").strip()
    if not title:
        raise CliError("新建组卷草稿需要提供 title")
    payload = {"title": title, "ids": qids}
    if print_opts:
        payload["print_options"] = print_opts
    return client.post("/api/library/drafts", payload), []


def _handle_export_paper(client: Client, a: dict[str, Any], _profile: str | None) -> tuple[dict | list, list[str]]:
    draft_id = str(a.get("draft_id") or "").strip() or None
    raw_questions = a.get("questions")
    if raw_questions is not None and not isinstance(raw_questions, list):
        raise CliError("questions 必须是题目短码或 UUID 列表")
    questions = [str(item) for item in (raw_questions or [])] or None
    formats = a.get("formats")
    if isinstance(formats, str):
        formats = [formats]
    if formats is not None and not isinstance(formats, list):
        raise CliError("formats 必须是格式列表")
    print_opts = a.get("print_options") if isinstance(a.get("print_options"), dict) else None
    result = cmd_export(
        client,
        _ns(
            draft=draft_id,
            questions=questions,
            title=a.get("title"),
            formats=formats,
            out=str(a.get("out") or "").strip() or None,
            print_options=print_opts,
            print_options_file=None,
            paper_spec=a.get("paper_spec"),
            document=a.get("document"),
            answer_layout=None,
            option_layout=None,
            group_mode=None,
            font_size=None,
            answer_space=None,
            origin=None,
            student_info=None,
            scoring=None,
        ),
    )
    return result, [entry["path"] for entry in result.get("exported") or [] if entry.get("path")]


def _handle_list_folders(client: Client, a: dict[str, Any], _profile: str | None) -> tuple[dict | list, list[str]]:
    return client.get("/api/library/folders"), []


def _handle_manage_folder(client: Client, a: dict[str, Any], _profile: str | None) -> tuple[dict | list, list[str]]:
    action = a.get("action")
    if action == "undo":
        body = {}
        if a.get("operation_id"):
            body["operation_id"] = a["operation_id"]
        return client.post("/api/library/folders/undo", body), []
    if action == "archive_doc":
        body = {k: v for k, v in a.items() if v is not None}
        if body.get("doc_id"):
            body["doc_id"] = find_paper(client, str(body["doc_id"]))["id"]
        return client.post("/api/library/folders", body), []
    return client.post("/api/library/folders", a), []


def _handle_apply_folder_tree(client: Client, a: dict[str, Any], _profile: str | None) -> tuple[dict | list, list[str]]:
    body = {k: v for k, v in a.items() if v is not None}
    body["action"] = "apply_tree"
    return client.post("/api/library/folders", body), []


def _handle_set_question_sections(client: Client, a: dict[str, Any], _profile: str | None) -> tuple[dict | list, list[str]]:
    return client.post(
        "/api/library/folders",
        {
            "action": "set_section",
            "section": a.get("section"),
            "question_ids": a.get("question_ids"),
            "items": a.get("items"),
        },
    ), []


def _handle_update_paper_folder(client: Client, a: dict[str, Any], _profile: str | None) -> tuple[dict | list, list[str]]:
    paper = find_paper(client, a.get("paper", ""))
    body = {}
    if a.get("name") is not None:
        body["name"] = a["name"]
    if a.get("material_type") is not None:
        body["material_type"] = a["material_type"]
    if not body:
        raise CliError("请提供 name 或 material_type")
    return client.patch(f"/api/papers/{paper['id']}", body), []


def _handle_manage_tag_groups(client: Client, a: dict[str, Any], _profile: str | None) -> tuple[dict | list, list[str]]:
    if a.get("action") == "list":
        return client.get("/api/library/tag-groups"), []
    return client.post("/api/library/tag-groups", a), []


def register(reg: McpRegistry) -> None:
    """题库检索、详情、标注、关系、变式、OneNote、草稿与导出。"""
    reg.add(
        "search_library",
            "在正式题库里搜题（支持试卷、题型、标签、分页、排序及排除近期已用题，用于分析特点和选题组卷）。",
            _schema(
                {
                    "keywords": {"type": "string"},
                    "paper": PAPER,
                    "folder": {
                        "type": "string",
                        "description": "题库文件夹名称、ID 或 “上级/子文件夹” 路径，或 paper:<id>/book:<id>；按文件夹筛选",
                    },
                    "type": {"type": "string", "enum": list(TYPES)},
                    "review": {"type": "string", "enum": ["human", "ai"]},
                    "answer": {
                        "type": "string",
                        "enum": ["yes", "no"],
                        "description": "yes 只要有答案的，no 只要原卷没答案的",
                    },
                    "tag": {"type": "string", "description": "知识点标签（设置里打开“知识点标签”后才有）"},
                    "sort": {
                        "type": "string",
                        "enum": ["recent", "source", "number", "display"],
                        "description": "排序方式",
                    },
                    "offset": {"type": "integer", "minimum": 0, "description": "分页偏移量"},
                    "exclude_used_days": {
                        "type": "integer",
                        "minimum": 1,
                        "description": "排除最近 N 天内已在组卷中出现过的题目",
                    },
                    "has_analysis": {"type": "boolean", "description": "true 只要有参考答案或解析的题目"},
                    "untagged": {"type": "boolean", "description": "true 只要尚未贴知识点标签的题目"},
                    "limit": {"type": "integer", "minimum": 1, "maximum": 100},
                }
            ),
        _handle_search_library,
    )
    reg.add(
        "library_stats",
            "只读统计全库或指定试卷的题型、审核、答案、OneNote 笔记及草稿全景概览。",
            _schema({"paper": PAPER}),
        _handle_library_stats,
    )
    reg.add(
        "locate_question",
            "通过题目短码（如 Q-xxxxxxxx）、UUID 或整段定位文本秒查一道已入库题，并返回题干、标签与本机原卷/配图。",
            _schema({"ref": {"type": "string", "description": "Q-xxxxxxxx 短码、UUID 或粘贴的位置文本"}}, ["ref"]),
        _handle_locate_question,
    )
    reg.add(
        "get_question_detail",
            "获取已入库题目的完整详情：版本历史、一题多源证据、已保存答案解析与本机原卷图。",
            _schema({"ref": {"type": "string", "description": "Q-xxxxxxxx 短码、UUID 或粘贴的位置文本"}}, ["ref"]),
        _handle_get_question_detail,
    )
    reg.add(
        "set_question_links",
            "查看或设置已入库题的参考讲解链接。链接是题卡元数据，不改题面、不生成新版本；传 links 覆盖，clear_links=true 清空，都不传只读取。",
            _schema(
                {
                    "ref": {"type": "string", "description": "Q-xxxxxxxx 短码、UUID 或粘贴的位置文本"},
                    "links": {
                        "type": "array",
                        "description": "参考链接；每条含 url，可选 label 与 published_at（YYYY-MM-DD）",
                        "items": {
                            "type": "object",
                            "properties": {
                                "url": {"type": "string"},
                                "label": {"type": "string"},
                                "published_at": {"type": "string"},
                                "t": {"type": "integer", "description": "视频秒点（秒），如 270 表示 04:30"},
                                "t_end": {"type": "integer", "description": "视频结束秒点（秒），可选"},
                            },
                            "required": ["url"],
                        },
                    },
                    "clear_links": {"type": "boolean", "description": "清空本题全部参考链接"},
                },
                ["ref"],
            ),
        _handle_set_question_links,
    )
    reg.add(
        "set_question_annotation",
            "查看或设置已入库题的名称与备注。注释不改题面、不生成新版本；clear_name/clear_note 可清空。",
            _schema(
                {
                    "ref": {"type": "string", "description": "Q-xxxxxxxx 短码、UUID 或粘贴的位置文本"},
                    "name": {"type": "string", "description": "题目名称（最多 80 字）"},
                    "note": {"type": "string", "description": "备注（最多 4000 字）"},
                    "clear_name": {"type": "boolean", "description": "清空题目名称"},
                    "clear_note": {"type": "boolean", "description": "清空备注"},
                },
                ["ref"],
            ),
        _handle_set_question_annotation,
    )
    reg.add(
        "clear_ai_answers",
            "批量清除已入库题的 AI 参考答案（extras.ai_answer）。范围四选一：questions（Q短码/UUID列表）、paper（试卷）、group_id（题组编号）、all（全库）。默认只预览，apply=true 才清除并留下可撤销批次。",
            _schema(
                {
                    "questions": {"type": "array", "items": {"type": "string"}, "description": "题目编号列表"},
                    "paper": PAPER,
                    "group_id": {"type": "integer", "description": "题组编号（入库时的来源题组 id）"},
                    "all": {"type": "boolean", "description": "清除全库"},
                    "apply": {"type": "boolean", "description": "true 才真正清除；默认只预览"},
                }
            ),
        _handle_clear_ai_answers,
    )
    reg.add(
        "link_questions",
            "关联已入库的主线题和子题。同类型再次添加会更新顺序和说明。",
            _schema(
                {
                    "parent_id": {"type": "string"},
                    "child_id": {"type": "string"},
                    "relation_type": {"type": "string", "enum": ["guiding", "subproblem", "variant", "prerequisite"]},
                    "sort_order": {"type": "integer", "minimum": 0},
                    "note": {"type": "string", "maxLength": 200},
                },
                ["parent_id", "child_id"],
            ),
        _relation_handler("add"),
    )
    reg.add(
        "unlink_questions",
            "移除一条题目关联，默认引导子问。",
            _schema(
                {"parent_id": {"type": "string"}, "child_id": {"type": "string"}, "relation_type": {"type": "string"}},
                ["parent_id", "child_id"],
            ),
        _relation_handler("remove"),
    )
    reg.add(
        "get_question_tree",
            "查看问题脉络、上级、顺序和视频时间点。",
            _schema({"publication_id": {"type": "string"}}, ["publication_id"]),
        _relation_handler("tree"),
    )
    reg.add(
        "regroup_questions",
            "把已入库题目挪到另一题组，保留审核状态、不生成新版本。给 refs（Q短码/UUID列表）加 group_id 或 group_title（二选一）；dry_run=true 只预览。执行后留撤销批次，用 undo_metadata_batch 恢复。",
            _schema(
                {
                    "refs": {"type": "array", "items": {"type": "string"}},
                    "group_id": {"type": "integer", "description": "目标题组编号（须属于同一份资料）"},
                    "group_title": {"type": "string", "description": "目标题组标题（找不到就在该资料里新建）"},
                    "dry_run": {"type": "boolean", "description": "true 只预览不写库"},
                },
                ["refs"],
            ),
        _handle_regroup_questions,
    )
    reg.add(
        "undo_metadata_batch",
            "撤销一次批量清除 AI 答案或变更题组（按 batch_id 整批恢复）。",
            _schema({"batch_id": {"type": "string", "description": "批次号"}}, ["batch_id"]),
        _handle_undo_metadata_batch,
    )
    reg.add(
        "export_question_annotations",
            "把题卡名称、备注和参考链接导出成轻量 JSON 文件，不搬整库。",
            _schema({"path": {"type": "string", "description": "导出的 JSON 文件路径"}}, ["path"]),
        _handle_export_question_annotations,
    )
    reg.add(
        "import_question_annotations",
            "从轻量 JSON 文件导入题卡注释。默认只预览（dry_run=true），明确写 apply 时才落库；默认只补空，overwrite=true 才覆盖。",
            _schema(
                {
                    "path": {"type": "string", "description": "要导入的 JSON 文件路径"},
                    "overwrite": {"type": "boolean", "description": "覆盖已有名称/备注（默认只补空）"},
                    "dry_run": {"type": "boolean", "description": "只预览不写库，默认 true"},
                },
                ["path"],
            ),
        _handle_import_question_annotations,
    )
    reg.add(
        "list_tags",
            "只读查看用户当前的知识点与解题方法标签目录树（含题目计数，绝不修改目录）。",
            _schema({"kind": {"type": "string", "enum": ["knowledge", "method"], "description": "筛选知识标签或方法标签"}}),
        _handle_list_tags,
    )
    reg.add(
        "scan_duplicates", "只读扫描潜在重题簇、相似变式建议与已有变式题组（不自动合并或删题）。", _schema({}),
        _handle_scan_duplicates,
    )
    reg.add(
        "bind_variants",
            "将多道同类题目绑定为可互换变式题组（至少 2 道，支持短码或 UUID）。",
            _schema({"question_ids": {"type": "array", "minItems": 2, "items": {"type": "string"}}}, ["question_ids"]),
        _handle_bind_variants,
    )
    reg.add(
        "unbind_variant",
            "将一道题从所属变式题组解绑。",
            _schema({"question_id": {"type": "string", "description": "Q-xxxxxxxx 短码或 UUID"}}, ["question_id"]),
        _handle_unbind_variant,
    )
    reg.add(
        "list_onenote_notes",
            "只读列出已关联 OneNote 笔记的入库题目（按最近 OneNote 活动时间倒序，可按试卷、关键词或最近天数筛选）。",
            _schema(
                {
                    "paper": PAPER,
                    "q": {"type": "string", "description": "按题目或笔记标题关键词过滤"},
                    "days": {"type": "integer", "minimum": 1, "maximum": 3650, "description": "只看最近 N 天内处理过的"},
                    "limit": {"type": "integer", "minimum": 1, "maximum": 100},
                }
            ),
        _handle_list_onenote_notes,
    )
    reg.add(
        "read_onenote_note",
            "只读返回题库的完整题干、选项、题图，以及关联 OneNote 的笔记文字和可选手写截图，供 AI 批改。",
            _schema(
                {
                    "ref": {"type": "string", "description": "Q-xxxxxxxx 短码、UUID 或完整定位文本"},
                    "include_images": {"type": "boolean", "description": "是否同时导出裁边后的手写步骤截图（默认 true）"},
                    "max_pages": {
                        "type": "integer",
                        "minimum": 1,
                        "maximum": 5,
                        "description": "最多导出前几页截图（默认 3）",
                    },
                },
                ["ref"],
            ),
        _handle_read_onenote_note,
    )
    reg.add(
        "open_onenote_note",
            "唤起桌面版 OneNote 并跳到指定题目的笔记页（方便老师直接手写）。",
            _schema({"ref": {"type": "string", "description": "Q-xxxxxxxx 短码、UUID 或定位文本"}}, ["ref"]),
        _handle_open_onenote_note,
    )
    reg.add(
        "create_onenote_note",
            "为尚未关联笔记的题目在桌面版 OneNote 中新建专属答题页并双向绑定。",
            _schema({"ref": {"type": "string", "description": "Q-xxxxxxxx 短码、UUID 或定位文本"}}, ["ref"]),
        _handle_create_onenote_note,
    )
    reg.add(
        "list_exam_usage",
            "只读查看近期组卷出题使用记录，出新卷时避开近期已用题。",
            _schema({"limit": {"type": "integer", "minimum": 1, "maximum": 100}}),
        _handle_list_exam_usage,
    )
    reg.add(
        "list_drafts", "只读列出已保存的组卷草稿。", _schema({}),
        _handle_list_drafts,
    )
    reg.add(
        "get_draft",
            "读取指定组卷草稿的详细题目顺序与打印排版设置。",
            _schema({"draft_id": {"type": "string"}}, ["draft_id"]),
        _handle_get_draft,
    )
    reg.add(
        "save_draft",
            "新建或更新一份组卷草稿（传入 title 与 question_ids 列表，支持 Q-xxxxxxxx 短码；传 draft_id 为更新，不删已有草稿）。",
            _schema(
                {
                    "draft_id": {"type": "string", "description": "可选：传则更新该草稿"},
                    "title": {"type": "string", "description": "试卷草稿标题"},
                    "question_ids": {
                        "type": "array",
                        "minItems": 1,
                        "items": {"type": "string"},
                        "description": "入库题目短码或 UUID 列表",
                    },
                    "print_options": {
                        "type": "object",
                        "description": "可选：paper_spec(a4/a3_2col)、document(questions/answers/combined)、scoring_enabled 等",
                    },
                },
                ["question_ids"],
            ),
        _handle_save_draft,
    )
    reg.add(
        "export_paper",
            "把组卷草稿或指定题目导出为 PDF / Word 文件并保存到本机（服务端自动排版公式，不需要打开预览；"
            "传 draft_id 或 questions 二选一，formats 支持 pdf、docx、split，out 为输出目录或单个文件路径，"
            "返回每个文件的绝对路径、页数与排版提示）。",
            _schema(
                {
                    "draft_id": {"type": "string", "description": "组卷草稿编号（与 questions 二选一）"},
                    "questions": {
                        "type": "array",
                        "items": {"type": "string"},
                        "description": "入库题目短码或 UUID 列表（与 draft_id 二选一，按此顺序组卷）",
                    },
                    "title": {"type": "string", "description": "可选：覆盖试卷标题"},
                    "formats": {
                        "type": "array",
                        "items": {"type": "string", "enum": ["pdf", "docx", "split"]},
                        "description": "输出格式，可多选：pdf、docx、split（题目卷+答案卷 ZIP）；默认 pdf",
                    },
                    "out": {
                        "type": "string",
                        "description": "输出目录；只有一种格式时也可直接给本机绝对文件路径（如 D:\\试卷\\练习.pdf）",
                    },
                    "print_options": {
                        "type": "object",
                        "description": "可选：完整排版设置（paper_spec、document、font_size、answer_space、option_layout、origin 等）",
                    },
                    "paper_spec": {"type": "string", "enum": ["a4", "a3_2col"], "description": "可选：纸张版式"},
                    "document": {
                        "type": "string",
                        "enum": ["questions", "answers", "combined"],
                        "description": "可选：题目卷 / 答案解析卷 / 合卷",
                    },
                },
            ),
        _handle_export_paper,
    )


def register_folders(reg: McpRegistry) -> None:
    """文件夹树、章节归属与个人标签分组。"""
    reg.add(
        "list_folders",
            "查看题库文件夹树（我的文件夹、试卷夹、教材章节树、自定义目录、资料归类、智能文件夹、排序方式与标签个人分组）。",
            _schema({}),
        _handle_list_folders,
    )
    reg.add(
        "manage_folder",
            "直接整理我的文件夹、智能文件夹、资料位置、手动排序、书本自定义目录接管与题目归档（最多 8 层，支持 undo 撤销）。merge=并集（来源并入目标）、intersect=交集（新建共同题目文件夹）、archive_doc=删除资料文件夹（默认只删文件夹不删题，delete_questions=true 才把题目移入回收站）。",
            _schema(
                {
                    "action": {
                        "type": "string",
                        "enum": [
                            "create",
                            "rename",
                            "move",
                            "move_doc",
                            "delete",
                            "merge",
                            "intersect",
                            "archive_doc",
                            "add_questions",
                            "remove_questions",
                            "set_sort",
                            "reorder",
                            "set_custom_tree",
                            "create_smart",
                            "rename_smart",
                            "move_smart",
                            "delete_smart",
                            "undo",
                        ],
                    },
                    "name": {
                        "type": "string",
                        "description": "文件夹名称（create/rename/create_smart/rename_smart 用；merge/intersect 时可选覆盖结果名称）",
                    },
                    "folder_id": {"type": "string", "description": "目标文件夹 ID 或名称"},
                    "source_id": {"type": "string", "description": "来源文件夹 ID 或名称（merge/intersect 用）"},
                    "doc_id": {
                        "type": "string",
                        "description": "试卷/教材 UUID、paper:<uuid> / book:<uuid> 或名称片段（move_doc / set_custom_tree / archive_doc 用）",
                    },
                    "parent_id": {
                        "type": "string",
                        "description": "父级节点 ID（为空或 section:folders 表示根目录；default 表示恢复默认分组；也可传 group:papers / group:books / paper:<uuid> / book:<uuid> / 文件夹ID）",
                    },
                    "target_id": {
                        "type": "string",
                        "description": "归档目标（folder_id、userfolder:<id>、paper:<uuid>、book:<uuid>）、排序节点 ID（global 表示全局默认），或 merge/intersect 的目标文件夹 ID/名称",
                    },
                    "delete_questions": {
                        "type": "boolean",
                        "description": "archive_doc 时是否同时把该资料文件夹下题目移入回收站（默认 false：只删除文件夹，题目保留）",
                    },
                    "question_ids": {
                        "type": "array",
                        "items": {"type": "string"},
                        "description": "入库题目 UUID 或 Q-xxxxxxxx 短码列表",
                    },
                    "order": {
                        "type": "array",
                        "items": {"type": "string"},
                        "description": "同级子节点 ID 或名称的期望顺序列表（reorder 用）",
                    },
                    "set_manual": {
                        "type": "boolean",
                        "description": "reorder 时是否同时将该父级切为 manual 手动排序（默认 true）",
                    },
                    "sort_order": {"type": "integer", "description": "可选手动排序权重（create/move/move_doc 用）"},
                    "enabled": {
                        "type": "boolean",
                        "description": "是否启用书本自定义目录树接管（set_custom_tree 用，默认 true）",
                    },
                    "kind": {"type": "string", "enum": ["folder", "smart"], "description": "reorder 对象类型，默认 folder"},
                    "mode": {"type": "string", "enum": list(SORT_MODES), "description": "排序方式（set_sort 用）"},
                    "filter": {"type": "object", "description": "智能文件夹筛选条件（create_smart 用）"},
                    "operation_id": {"type": "string", "description": "指定要撤销的操作 ID（undo 可选）"},
                },
                ["action"],
            ),
        _handle_manage_folder,
    )
    reg.add(
        "apply_folder_tree",
            "一次性原子提交整棵多级文件夹或书本自定义目录树（最多 8 层，支持 dry_run 预览、稳定复用 ID、树内挂载资料、可选同步 section 及单步 undo 撤销）。",
            _schema(
                {
                    "root": {
                        "type": "string",
                        "description": "挂载根（默认 section:folders；可传 book:<uuid>、paper:<uuid> 或文件夹 ID）",
                    },
                    "tree": {
                        "type": "array",
                        "description": "目录树节点列表：每项含 name，及可选 id、questions、docs、sortOrder、children",
                        "items": {"type": "object"},
                    },
                    "mode": {
                        "type": "string",
                        "enum": ["replace", "merge"],
                        "description": "replace（默认，替换该根下旧子目录）或 merge（保留未提及兄弟）",
                    },
                    "takeover": {
                        "type": "boolean",
                        "description": "当 root 为 book:<uuid> 时是否开启自定义目录接管（默认 true）",
                    },
                    "set_manual_sort": {
                        "type": "boolean",
                        "description": "是否按数组顺序写入 sortOrder 并开启 manual 排序（默认 true）",
                    },
                    "sync_sections": {
                        "type": "boolean",
                        "description": "是否同步把路径写入题目的 section 字段（不新建题目版本，默认 false）",
                    },
                    "dry_run": {"type": "boolean", "description": "为 true 时只预览变更摘要不落盘"},
                },
                ["tree"],
            ),
        _handle_apply_folder_tree,
    )
    reg.add(
        "set_question_sections",
            "批量整理已入库教材/教辅题目的章节小节目录（section），直接生效且可通过 manage_folder(action=undo) 撤销。",
            _schema(
                {
                    "section": {"type": "string", "description": "统一设置的章节小节名（配合 question_ids 使用）"},
                    "question_ids": {
                        "type": "array",
                        "items": {"type": "string"},
                        "description": "入库题目 UUID 或 Q-xxxxxxxx 短码列表",
                    },
                    "items": {
                        "type": "array",
                        "description": "逐题映射列表：[{publication_id, section}]（最多 500 项）",
                        "items": {
                            "type": "object",
                            "properties": {"publication_id": {"type": "string"}, "section": {"type": "string"}},
                            "required": ["publication_id", "section"],
                        },
                    },
                }
            ),
        _handle_set_question_sections,
    )
    reg.add(
        "update_paper_folder",
            "重命名试卷/教材显示名称，或在「试卷(exam) ↔ 教材(book)」之间切换资料类型。",
            _schema(
                {
                    "paper": PAPER,
                    "name": {"type": "string", "description": "新的显示名称"},
                    "material_type": {
                        "type": "string",
                        "enum": ["exam", "book"],
                        "description": "资料类型：exam 试卷，book 教材教辅",
                    },
                },
                ["paper"],
            ),
        _handle_update_paper_folder,
    )
    reg.add(
        "manage_tag_groups",
            "查看或整理标签管理里的「个人分组」（建组/改名/删组/增减标签/撤销），不改动知识上下级。",
            _schema(
                {
                    "action": {
                        "type": "string",
                        "enum": [
                            "list",
                            "create_group",
                            "update_group",
                            "delete_group",
                            "add_tags",
                            "remove_tags",
                            "set_tags",
                            "undo",
                        ],
                    },
                    "group_id": {"type": "string", "description": "个人分组 UUID 或名称"},
                    "name": {"type": "string", "description": "分组名称"},
                    "color": {"type": "string", "description": "#RRGGBB 颜色（可选）"},
                    "position": {"type": "integer", "minimum": 0, "description": "排序位置（可选）"},
                    "tag_ids": {"type": "array", "items": {"type": "string"}, "description": "标签 UUID 或精确标签名列表"},
                    "operation_id": {"type": "string", "description": "指定要撤销的个人分组操作 ID"},
                },
                ["action"],
            ),
        _handle_manage_tag_groups,
    )
