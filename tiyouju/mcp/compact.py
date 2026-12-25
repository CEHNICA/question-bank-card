"""MCP compact 档位：将 88 个原子工具聚合为 30 个高内聚工具，同时保持 100% 旧工具名兼容。"""

from __future__ import annotations

import copy
from typing import Any

from ..core import Client, CliError
from .registry import McpHandler, McpRegistry, _schema

COMPACT_INSTRUCTIONS = (
    "题有据（compact 30 工具档位，覆盖全部题库与录题能力，且 tools/call 兼容全部旧工具名）。\n"
    "录卷先静默调用 manage_system(action='status')，优先帮用户省软件付费 API 额度：\n"
    "① 常规小卷（≤8 页）且当前助手能看图：manage_paper(action='upload', parse_mode='manual' 或配了免费 MinerU 且获云授权时 parse_mode='mineru', scan_only=true, allow_cloud=true) "
    "→ inspect_paper_scan(mode='pages', grid=true) 看原页图 → cut_questions(带 stem/options/regions/figures, snap_blocks=true) 一次落库；"
    "局部调整用 manage_scan_layout。\n"
    "② 大卷（>8 页）/ 纯文本客户端 / 用户要求软件后台跑：改用 fast_intake_paper(paths=[...], allow_cloud=true) 整页直出。\n"
    "③ 逐题核对与入库：inspect_cards(action='list'|'show') → fix_cards（单题传 card，批量传 items）→ set_figures / batch_question_figures → review_cards(action='approve') → manage_paper(action='publish')。\n"
    "④ 题库全权限：search_library / read_library_question 查题；edit_library_question 直接改已入库题（如实记录 AI 来源）；"
    "manage_library_trash 撤回/恢复/永久删除（purge 必须 confirm=true）；manage_workbench 读写与处理待处理提案（现行 Eagle 界面无独立「助手工作台」入口）；"
    "manage_solutions 批量导入/撤销标准解析；manage_folder / manage_tag_groups 整理目录与标签分组；manage_enrichment 补标签与参考答案；"
    "manage_onenote 批改与读写笔记；manage_drafts / export_paper 组卷导出；inspect_ui_presence 查看用户当前位置与只读屏幕快照。\n"
    "按需用 capabilities(query=...) 查参数；不索取密钥或配对码；云端上传、写回、发布或开启共享按用户明确授权执行。"
)


def _merge_props(
    schemas: dict[str, dict[str, Any]],
    tool_names: tuple[str, ...],
    *,
    exclude: tuple[str, ...] = (),
    overrides: dict[str, dict[str, Any]] | None = None,
) -> dict[str, Any]:
    merged: dict[str, Any] = {}
    excluded = set(exclude)
    for name in tool_names:
        props = schemas[name].get("properties") or {}
        for key, value in props.items():
            if key in excluded:
                continue
            if key not in merged:
                merged[key] = copy.deepcopy(value)
    if overrides:
        for key, value in overrides.items():
            merged[key] = copy.deepcopy(value)
    return merged


def _strip_keys(arguments: dict[str, Any], *keys: str) -> dict[str, Any]:
    return {k: v for k, v in arguments.items() if k not in keys}


def _action_router(
    tool_name: str, action_map: dict[str, str], handlers: dict[str, McpHandler], *, key: str = "action"
) -> McpHandler:
    allowed = " / ".join(action_map)

    def _dispatch(client: Client, a: dict[str, Any], profile: str | None) -> tuple[dict | list, list[str]]:
        value = a.get(key)
        if not isinstance(value, str) or value not in action_map:
            raise CliError(f"{tool_name} 需要有效的 {key} 参数（可选：{allowed}）。")
        target = action_map[value]
        return handlers[target](client, _strip_keys(a, key), profile)

    return _dispatch


def build_compact_registry(base: McpRegistry) -> tuple[McpRegistry, dict[str, tuple[str, ...]], dict[str, str]]:
    """从基础 88 工具注册表构建 30 个 compact 聚合工具及双向映射表。"""
    tools_by_name = {name: (desc, schema) for name, desc, schema in base.tools}
    schemas = {name: schema for name, _, schema in base.tools}
    handlers = base.handlers

    reg = McpRegistry()
    mapping: dict[str, tuple[str, ...]] = {}

    def _add_passthrough(name: str) -> None:
        desc, schema = tools_by_name[name]
        reg.add(name, desc, copy.deepcopy(schema), handlers[name])
        mapping[name] = (name,)

    def _add_action_group(
        name: str,
        description: str,
        action_map: dict[str, str],
        *,
        key: str = "action",
        key_desc: str = "操作类型",
        exclude: tuple[str, ...] = (),
        overrides: dict[str, dict[str, Any]] | None = None,
    ) -> None:
        members = tuple(action_map.values())
        props = {
            key: {"type": "string", "enum": list(action_map), "description": key_desc},
            **_merge_props(schemas, members, exclude=exclude, overrides=overrides),
        }
        reg.add(name, description, _schema(props, [key]), _action_router(name, action_map, handlers, key=key))
        mapping[name] = members

    # ---------------------------------------------------------------- 1. system (7 -> 3)
    _add_passthrough("skill_guide")
    _add_passthrough("capabilities")
    _add_action_group(
        "manage_system",
        "系统状态检查、局域网只读诊断、启动软件、配置读题方式与创建备份（action: status / lan_status / start / configure_reading / backup）。",
        {
            "status": "status",
            "lan_status": "lan_status",
            "start": "start_app",
            "configure_reading": "configure_reading",
            "backup": "create_backup",
        },
        key_desc="status 查运行与密钥，lan_status 只读查局域网，start 启动软件，configure_reading 改读题方式，backup 创建备份",
    )

    # ---------------------------------------------------------------- 2. intake (19 -> 8)
    _add_passthrough("fast_intake_paper")
    _add_action_group(
        "manage_paper",
        "试卷生命周期管理：列表、上传、等待解析完成、确认合订卷结构与发布入库（action: list / upload / wait / confirm_structure / publish）。",
        {
            "list": "list_papers",
            "upload": "upload_paper",
            "wait": "wait_paper",
            "confirm_structure": "confirm_paper_structure",
            "publish": "publish_paper",
        },
        key_desc="list 列出试卷，upload 上传文件，wait 等待后台完成，confirm_structure 确认分组结构，publish 发布入库",
    )
    _add_action_group(
        "inspect_paper_scan",
        "查看试卷原页高清图（含 0-1000 网格）或 MinerU/本地版面块坐标（mode: pages / blocks）。",
        {"pages": "get_paper_pages", "blocks": "get_paper_blocks"},
        key="mode",
        key_desc="pages 取原页图（可带 grid=true），blocks 取版面块坐标",
    )
    _add_passthrough("cut_questions")

    # manage_scan_layout: edit_question_layout + read_cut_questions
    edit_layout_actions = list(schemas["edit_question_layout"]["properties"]["action"]["enum"])
    scan_layout_actions = [*edit_layout_actions, "read_cuts"]

    def _handle_manage_scan_layout(
        client: Client, a: dict[str, Any], profile: str | None
    ) -> tuple[dict | list, list[str]]:
        action = a.get("action")
        if not isinstance(action, str) or action not in scan_layout_actions:
            raise CliError(f"manage_scan_layout 需要有效的 action 参数（可选：{' / '.join(scan_layout_actions)}）。")
        if action == "read_cuts":
            return handlers["read_cut_questions"](client, _strip_keys(a, "action"), profile)
        return handlers["edit_question_layout"](client, a, profile)

    scan_layout_props = {
        "action": {
            "type": "string",
            "enum": scan_layout_actions,
            "description": "regions/renumber/split/merge/undo 调整切题版面，read_cuts 对已切题卡启动 OCR 读题",
        },
        **_merge_props(schemas, ("edit_question_layout", "read_cut_questions"), exclude=("action",)),
    }
    reg.add(
        "manage_scan_layout",
        "微调已切题卡版面（框选/重编号/拆分/合并/撤销）或对已切题卡启动 OCR 读题（action: regions / renumber / split / merge / undo / read_cuts）。",
        _schema(scan_layout_props, ["paper", "action"]),
        _handle_manage_scan_layout,
    )
    mapping["manage_scan_layout"] = ("edit_question_layout", "read_cut_questions")

    _add_action_group(
        "inspect_cards",
        "列出试卷题卡或查看单题/批量题卡详情与原卷截图（action: list / show）。",
        {"list": "list_cards", "show": "show_card"},
        key_desc="list 列出题卡清单，show 返回题卡文字、配图与原卷截图",
    )

    # fix_cards: fix_card (single) + batch_fix_cards (batch)
    def _handle_fix_cards(client: Client, a: dict[str, Any], profile: str | None) -> tuple[dict | list, list[str]]:
        has_card = a.get("card") not in (None, "")
        has_items = a.get("items") is not None
        if has_card and has_items:
            raise CliError("fix_cards 的 card（单题）和 items（批量）只传一个。")
        if has_items:
            return handlers["batch_fix_cards"](client, a, profile)
        if has_card:
            return handlers["fix_card"](client, a, profile)
        raise CliError("fix_cards 请传 card（单题修改）或 items（批量修改）。")

    fix_cards_props = _merge_props(schemas, ("fix_card", "batch_fix_cards"))
    reg.add(
        "fix_cards",
        "修改未入库题卡内容：传 card 修改单题，传 items 数组批量修改多题（同一工具兼容单题与批量）。",
        _schema(fix_cards_props, ["paper"]),
        _handle_fix_cards,
    )
    mapping["fix_cards"] = ("fix_card", "batch_fix_cards")

    _add_action_group(
        "review_cards",
        "核对题卡状态流转：通过审核、批量通过文字直出卡、撤销 AI 通过或重读题卡（action: approve / approve_text_direct / unapprove / reread）。",
        {
            "approve": "approve_cards",
            "approve_text_direct": "approve_text_direct_cards",
            "unapprove": "unapprove_card",
            "reread": "reread_card",
        },
        key_desc="approve 标记 AI 通过，approve_text_direct 批量通过文字直出卡，unapprove 撤销 AI 通过，reread 重读单题",
    )

    # ---------------------------------------------------------------- 3. figures (5 -> 3)
    _add_passthrough("set_figures")
    _add_action_group(
        "batch_question_figures",
        "批量导出题库配图（含 manifest）或按清单回写清稿配图（action: export / apply）。",
        {"export": "export_question_figures", "apply": "apply_question_figures"},
        key_desc="export 导出配图与清单，apply 按清单预览或回写清稿图",
    )
    _add_action_group(
        "inspect_figure_layout",
        "查看单题配图版式配置或批量检查试卷配图排版问题（action: get / check）。",
        {"get": "get_figure_layout", "check": "check_layout"},
        key_desc="get 查单题配图版式，check 检查整卷或多题排版溢出与布局",
    )

    # ---------------------------------------------------------------- 4. library (38 -> 11)
    _add_passthrough("search_library")
    _add_action_group(
        "read_library_question",
        "只读查询已入库题目、完整详情、题库统计与标签目录（action: locate / detail / stats / tags）。",
        {"locate": "locate_question", "detail": "get_question_detail", "stats": "library_stats", "tags": "list_tags"},
        key_desc="locate 按题号/编码定位题卡，detail 查完整详情，stats 查题库统计，tags 列标签",
    )
    _add_passthrough("edit_library_question")
    _add_action_group(
        "manage_library_trash",
        "题库回收站与生命周期管理：查看回收站、撤回入库、恢复或永久删除（action: list / withdraw / restore / purge；purge 须 confirm=true）。",
        {
            "list": "list_library_trash",
            "withdraw": "withdraw_library_question",
            "restore": "restore_library_question",
            "purge": "purge_library_question",
        },
        key_desc="list 看回收站，withdraw 撤回已入库题，restore 从回收站恢复，purge 永久删除（不可恢复，须 confirm=true）",
    )
    _add_action_group(
        "manage_question_metadata",
        "管理已入库题目的外链、名称/备注批注、AI 参考答案清理、重新分组与元数据批次撤销。",
        {
            "set_links": "set_question_links",
            "set_annotation": "set_question_annotation",
            "export_annotations": "export_question_annotations",
            "import_annotations": "import_question_annotations",
            "clear_ai_answers": "clear_ai_answers",
            "regroup": "regroup_questions",
            "undo_batch": "undo_metadata_batch",
        },
        key_desc="set_links / set_annotation / export_annotations / import_annotations / clear_ai_answers / regroup / undo_batch",
    )
    _add_action_group(
        "manage_question_relations",
        "管理题目层级关系（母题/子题/前置/变式）、关系树查询、题库查重与变式绑定。",
        {
            "link": "link_questions",
            "unlink": "unlink_questions",
            "tree": "get_question_tree",
            "scan_duplicates": "scan_duplicates",
            "bind_variants": "bind_variants",
            "unbind_variant": "unbind_variant",
        },
        key_desc="link 建立关系，unlink 解除关系，tree 查关系树，scan_duplicates 扫描重复题，bind_variants / unbind_variant 管理变式组",
        overrides={"relation_type": copy.deepcopy(schemas["link_questions"]["properties"]["relation_type"])},
    )
    _add_action_group(
        "manage_onenote",
        "OneNote 笔记列表、读取手写/批注内容与截图、打开或新建题目笔记（action: list / read / open / create）。",
        {
            "list": "list_onenote_notes",
            "read": "read_onenote_note",
            "open": "open_onenote_note",
            "create": "create_onenote_note",
        },
        key_desc="list 列出笔记，read 读取页面文字与截图，open 在 OneNote 打开，create 创建绑定笔记",
    )
    _add_action_group(
        "manage_drafts",
        "组卷草稿列表、读取、保存以及历史考试使用记录查询（action: list / get / save / exam_usage）。",
        {"list": "list_drafts", "get": "get_draft", "save": "save_draft", "exam_usage": "list_exam_usage"},
        key_desc="list 列出草稿，get 读草稿详情，save 新建或更新草稿，exam_usage 查最近组卷使用记录",
    )
    _add_passthrough("export_paper")

    # manage_folder: original 18 actions + list / apply_tree / set_sections / update_paper_folder
    folder_extra_map = {
        "list": "list_folders",
        "apply_tree": "apply_folder_tree",
        "set_sections": "set_question_sections",
        "update_paper_folder": "update_paper_folder",
    }
    orig_folder_actions = list(schemas["manage_folder"]["properties"]["action"]["enum"])
    all_folder_actions = [*orig_folder_actions, *folder_extra_map]
    folder_modes = list(
        dict.fromkeys(
            [
                *schemas["manage_folder"]["properties"]["mode"]["enum"],
                *schemas["apply_folder_tree"]["properties"]["mode"]["enum"],
            ]
        )
    )

    def _handle_manage_folder_compact(
        client: Client, a: dict[str, Any], profile: str | None
    ) -> tuple[dict | list, list[str]]:
        action = a.get("action")
        if isinstance(action, str) and action in folder_extra_map:
            return handlers[folder_extra_map[action]](client, _strip_keys(a, "action"), profile)
        return handlers["manage_folder"](client, a, profile)

    folder_members = (
        "manage_folder",
        "list_folders",
        "apply_folder_tree",
        "set_question_sections",
        "update_paper_folder",
    )
    folder_props = {
        "action": {
            "type": "string",
            "enum": all_folder_actions,
            "description": "原文件夹全部操作 + list 查目录树 / apply_tree 批量套用目录树 / set_sections 批量设章节 / update_paper_folder 改试卷归属信息",
        },
        **_merge_props(
            schemas,
            folder_members,
            exclude=("action",),
            overrides={
                "mode": {
                    "type": "string",
                    "enum": folder_modes,
                    "description": "排序方式（set_sort：time_desc/time_asc/name/count_desc/manual/default）或目录树合并模式（apply_tree：replace/merge）",
                }
            },
        ),
    }
    reg.add(
        "manage_folder",
        "文件夹与章节全功能管理：查目录树（list）、增删改移合并排序、套用目录树（apply_tree）、设章节（set_sections）、改试卷信息（update_paper_folder）与撤销。",
        _schema(folder_props, ["action"]),
        _handle_manage_folder_compact,
    )
    mapping["manage_folder"] = folder_members

    _add_passthrough("manage_tag_groups")

    # ---------------------------------------------------------------- 5. assistant (19 -> 5)
    _add_action_group(
        "manage_enrichment",
        "AI 补全（知识点标签/参考答案）全流程：功能开关、自动排队配置、查任务、认领/交回、准备素材与提交结果。",
        {
            "configure_features": "configure_features",
            "configure_auto": "configure_enrichment_auto",
            "list_tasks": "list_enrichment_tasks",
            "claim": "claim_work",
            "release": "release_work",
            "prepare": "prepare_enrichment",
            "submit": "submit_enrichment",
        },
        key_desc="configure_features / configure_auto / list_tasks / claim / release / prepare / submit",
        overrides={
            "tags": {
                "description": "configure_auto 时传 boolean 开关；submit 时传标签字符串数组",
                "oneOf": [{"type": "boolean"}, {"type": "array", "items": {"type": "string"}}],
            },
            "answer": {
                "description": "configure_auto 时传 boolean 开关；submit 时传参考答案文本",
                "oneOf": [{"type": "boolean"}, {"type": "string"}],
            },
        },
    )
    _add_action_group(
        "manage_solutions",
        "标准答案书/官方解析批量导入、查导入批次与整批撤销（action: import / list_batches / undo）。",
        {"import": "import_solutions", "list_batches": "list_solution_batches", "undo": "undo_solutions"},
        key_desc="import 批量写入版本化解析，list_batches 查导入批次，undo 撤销整批解析",
    )

    # manage_workbench: propose / read / accept / reject / batch_accept / batch_reject
    workbench_actions = ("propose", "read", "accept", "reject", "batch_accept", "batch_reject")

    def _handle_manage_workbench(
        client: Client, a: dict[str, Any], profile: str | None
    ) -> tuple[dict | list, list[str]]:
        action = a.get("action")
        if action == "propose":
            return handlers["propose_question_change"](client, _strip_keys(a, "action"), profile)
        if action == "read":
            return handlers["read_workbench"](client, _strip_keys(a, "action"), profile)
        if action in ("accept", "reject"):
            return handlers["decide_workbench_proposal"](
                client, {**_strip_keys(a, "action"), "action": action}, profile
            )
        if action in ("batch_accept", "batch_reject"):
            decision = "accept" if action == "batch_accept" else "reject"
            return handlers["decide_workbench_batch"](client, {**_strip_keys(a, "action"), "action": decision}, profile)
        raise CliError(f"manage_workbench 需要有效的 action 参数（可选：{' / '.join(workbench_actions)}）。")

    workbench_members = (
        "propose_question_change",
        "read_workbench",
        "decide_workbench_proposal",
        "decide_workbench_batch",
    )
    workbench_props = {
        "action": {
            "type": "string",
            "enum": list(workbench_actions),
            "description": "propose 提交修改提案，read 读待处理提案（可带 include_images=true），accept/reject 处理单条，batch_accept/batch_reject 批量处理",
        },
        **_merge_props(schemas, workbench_members, exclude=("action",)),
    }
    reg.add(
        "manage_workbench",
        "助手提案工作台：提交修改提案、读取待处理提案与图片、单条或批量采纳/驳回并直接发布生效。",
        _schema(workbench_props, ["action"]),
        _handle_manage_workbench,
    )
    mapping["manage_workbench"] = workbench_members

    # manage_handoff: stage_figure (with figure_action=replace|add) + material_handoff
    def _handle_manage_handoff(client: Client, a: dict[str, Any], profile: str | None) -> tuple[dict | list, list[str]]:
        action = a.get("action")
        if action == "stage_figure":
            forwarded = _strip_keys(a, "action", "figure_action")
            if a.get("figure_action") is not None:
                forwarded["action"] = a["figure_action"]
            return handlers["stage_figure_restoration"](client, forwarded, profile)
        if action == "material_handoff":
            return handlers["material_handoff"](client, _strip_keys(a, "action"), profile)
        raise CliError("manage_handoff 需要有效的 action 参数（可选：stage_figure / material_handoff）。")

    handoff_members = ("stage_figure_restoration", "material_handoff")
    handoff_props = {
        "action": {
            "type": "string",
            "enum": ["stage_figure", "material_handoff"],
            "description": "stage_figure 暂存清稿配图待审，material_handoff 生成整份资料交接包",
        },
        "figure_action": {
            "type": "string",
            "enum": ["replace", "add"],
            "description": "stage_figure 时的配图写入方式（默认 replace）",
        },
        **_merge_props(schemas, handoff_members, exclude=("action",)),
    }
    reg.add(
        "manage_handoff",
        "暂存配图清稿或生成整份试卷交接摘要包（action: stage_figure / material_handoff）。",
        _schema(handoff_props, ["action"]),
        _handle_manage_handoff,
    )
    mapping["manage_handoff"] = handoff_members

    _add_action_group(
        "inspect_ui_presence",
        "只读感知老师当前所在题目或获取软件屏幕文字快照与变更等待（action: whereami / look_at_screen / wait_for_screen_change）。",
        {
            "whereami": "where_is_the_teacher",
            "look_at_screen": "look_at_screen",
            "wait_for_screen_change": "wait_for_screen_change",
        },
        key_desc="whereami 看老师正在改哪道题，look_at_screen 读屏幕快照，wait_for_screen_change 等界面变化",
    )

    legacy_to_compact: dict[str, str] = {}
    for compact_name, legacy_names in mapping.items():
        for legacy_name in legacy_names:
            legacy_to_compact[legacy_name] = compact_name

    return reg, mapping, legacy_to_compact
