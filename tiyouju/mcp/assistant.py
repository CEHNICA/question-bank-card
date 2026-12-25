"""MCP 工具模块：assistant。"""

from __future__ import annotations

import urllib.parse
from pathlib import Path
from typing import Any

from ..assistant import (
    ENRICH_FEATURES,
    ENRICH_KINDS,
    cmd_backup,
    cmd_claim,
    cmd_enrich_auto,
    cmd_enrich_prepare,
    cmd_enrich_submit,
    cmd_enrich_tasks,
    cmd_features,
    cmd_handoff,
    cmd_propose,
    cmd_release,
    cmd_stage_figure,
    cmd_whereami,
    cmd_workbench,
)
from ..core import TYPES, Client, CliError
from ..library import cmd_library_trash, cmd_purge, cmd_restore, cmd_withdraw, edit_library
from ..ui import ui_get, ui_post
from .registry import McpRegistry, _ns, _schema


def _handle_create_backup(client: Client, a: dict[str, Any], _profile: str | None) -> tuple[dict | list, list[str]]:
    return cmd_backup(client, _ns(dest=a.get("dest"), papers=a.get("papers"), folders=a.get("folders"))), []


def _handle_configure_features(client: Client, a: dict[str, Any], _profile: str | None) -> tuple[dict | list, list[str]]:
    return cmd_features(client, _ns(enable=a.get("enable"), disable=a.get("disable"))), []


def _handle_list_enrichment_tasks(client: Client, a: dict[str, Any], _profile: str | None) -> tuple[dict | list, list[str]]:
    return cmd_enrich_tasks(client, _ns(ids=a.get("ids"), limit=a.get("limit", 50))), []


def _handle_configure_enrichment_auto(client: Client, a: dict[str, Any], _profile: str | None) -> tuple[dict | list, list[str]]:
    return cmd_enrich_auto(client, _ns(tags=a.get("tags"), answer=a.get("answer"))), []


def _handle_prepare_enrichment(client: Client, a: dict[str, Any], _profile: str | None) -> tuple[dict | list, list[str]]:
    result = cmd_enrich_prepare(
        client,
        _ns(
            publication_id=a.get("publication_id"),
            kinds=a.get("kinds"),
            agent=a.get("agent"),
            job_id=a.get("job_id"),
        ),
    )
    images = result.get("local_images") or {}
    paths = images.get("question_images") or [images.get("crop"), *(images.get("figures") or [])]
    return result, [path for path in paths if path]


def _handle_submit_enrichment(client: Client, a: dict[str, Any], _profile: str | None) -> tuple[dict | list, list[str]]:
    return cmd_enrich_submit(
        client,
        _ns(
            job_id=a.get("job_id"),
            fingerprint=a.get("fingerprint"),
            agent=a.get("agent"),
            tags=a.get("tags"),
            answer=a.get("answer"),
            analysis=a.get("analysis"),
        ),
    ), []


def _handle_claim_work(client: Client, a: dict[str, Any], _profile: str | None) -> tuple[dict | list, list[str]]:
    return cmd_claim(
        client, _ns(limit=a.get("limit", 10), kinds=a.get("kinds"), ids=a.get("ids"), agent=a.get("agent"))
    ), []


def _handle_release_work(client: Client, a: dict[str, Any], _profile: str | None) -> tuple[dict | list, list[str]]:
    return cmd_release(client, _ns(job_id=a.get("ids"), agent=a.get("agent"))), []


def _handle_propose_question_change(client: Client, a: dict[str, Any], _profile: str | None) -> tuple[dict | list, list[str]]:
    fields = a.get("fields") or {}
    options = fields.get("options") or {}
    return cmd_propose(
        client,
        _ns(
            publication_id=a.get("publication_id"),
            agent=a.get("agent"),
            stem=fields.get("stem"),
            stem_file=None,
            option=[f"{key}={value}" for key, value in options.items() if str(value).strip()],
            type=fields.get("question_type"),
            answer=fields.get("answer"),
            analysis=fields.get("analysis"),
            origin=fields.get("origin"),
        ),
    ), []


def _handle_import_solutions(client: Client, a: dict[str, Any], _profile: str | None) -> tuple[dict | list, list[str]]:
    body = {
        "items": list(a.get("items") or []),
        "overwrite": bool(a.get("overwrite", False)),
        "dry_run": bool(a.get("dry_run", False)),
        "agent": a.get("agent") or client.agent,
    }
    if a.get("note") is not None:
        body["note"] = a["note"]
    return client.post("/api/library/solutions/batch", body, timeout=120), []


def _handle_list_solution_batches(client: Client, a: dict[str, Any], _profile: str | None) -> tuple[dict | list, list[str]]:
    limit = int(a.get("limit") or 20)
    return client.get(f"/api/library/solutions/batches?limit={limit}"), []


def _handle_undo_solutions(client: Client, a: dict[str, Any], _profile: str | None) -> tuple[dict | list, list[str]]:
    body = {}
    if a.get("batch_id"):
        body["batch_id"] = a["batch_id"]
    return client.post("/api/library/solutions/undo", body), []


def _handle_read_workbench(client: Client, a: dict[str, Any], _profile: str | None) -> tuple[dict | list, list[str]]:
    include_images = bool(a.get("include_images", False))
    default_limit = 10 if include_images else 50
    limit = a.get("limit") if a.get("limit") is not None else default_limit
    result = cmd_workbench(
        client,
        _ns(
            limit=limit,
            from_agent=a.get("agent"),
            scope=a.get("scope", "all"),
            clear=False,
            images=include_images,
        ),
    )
    paths: list[str] = []
    if include_images:
        raw_max = a.get("max_images", 12)
        max_images = max(1, min(40, int(raw_max if raw_max is not None else 12)))
        all_paths: list[str] = []
        for proposal in result.get("proposals") or []:
            for image in proposal.get("local_images") or []:
                text = str(image or "").strip()
                if text and Path(text).is_file():
                    all_paths.append(text)
        unique_paths = list(dict.fromkeys(all_paths))
        paths = unique_paths[:max_images]
        result["images_attached"] = len(paths)
        result["images_total"] = len(unique_paths)
        if len(unique_paths) > max_images:
            result["images_truncated"] = True
    return result, paths


def _handle_decide_workbench_proposal(client: Client, a: dict[str, Any], _profile: str | None) -> tuple[dict | list, list[str]]:
    proposal_id = str(a.get("proposal_id") or "").strip()
    action = str(a.get("action") or "").strip().lower()
    if not proposal_id:
        raise CliError("请提供 proposal_id")
    if action not in {"accept", "reject"}:
        raise CliError("action 只能是 accept 或 reject")
    by = str(a.get("by") or client.agent or "AI 助手").strip()
    publish = bool(a.get("publish", True))
    reason = a.get("reason")
    if action == "accept":
        return cmd_workbench(
            client,
            _ns(accept_ids=[proposal_id], reject_ids=[], agent=by, no_publish=not publish, dry_run=False),
        ), []
    return cmd_workbench(
        client,
        _ns(accept_ids=[], reject_ids=[proposal_id], agent=by, reason=reason, dry_run=False),
    ), []


def _handle_decide_workbench_batch(client: Client, a: dict[str, Any], _profile: str | None) -> tuple[dict | list, list[str]]:
    action = str(a.get("action") or "").strip().lower()
    if action not in {"accept", "reject"}:
        raise CliError("action 只能是 accept 或 reject")
    scope = str(a.get("scope") or "all").strip() or "all"
    by = str(a.get("by") or client.agent or "AI 助手").strip()
    publish = bool(a.get("publish", True))
    payload: dict = {"action": action, "scope": scope, "by": by}
    if action == "accept":
        payload["publish"] = publish
    if a.get("proposal_ids"):
        payload["proposal_ids"] = [str(item) for item in a["proposal_ids"]]
    if a.get("agent"):
        payload["agent"] = str(a["agent"])
    if a.get("reason"):
        payload["reason"] = str(a["reason"])
    if a.get("dry_run"):
        query: dict[str, str] = {"limit": "200", "scope": "all" if payload.get("proposal_ids") else scope}
        if a.get("agent"):
            query["agent"] = str(a["agent"])
        snapshot = client.get("/api/library/assistant/workbench?" + urllib.parse.urlencode(query))
        matched = snapshot.get("proposals") or []
        if payload.get("proposal_ids"):
            wanted = set(payload["proposal_ids"])
            matched = [item for item in matched if str(item.get("id")) in wanted]
            if action == "accept" and any(
                (scope == "solution_only" and not item.get("solution_only"))
                or (scope == "face" and bool(item.get("solution_only")))
                for item in matched
            ):
                raise CliError("筛选范围和指定的提案类型不一致；请调整 scope 或 proposal_ids。")
            if scope == "solution_only":
                matched = [item for item in matched if item.get("solution_only")]
            elif scope == "face":
                matched = [item for item in matched if not item.get("solution_only")]
        return {
            "ok": True,
            "dry_run": True,
            "action": action,
            "would_process": len(matched),
            "proposals": matched,
            "message": f"将批量{'采纳' if action == 'accept' else '拒绝'} {len(matched)} 条匹配提案（未写入）。",
        }, []
    return client.post("/api/library/assistant/proposals/batch-decide", payload), []


def _handle_edit_library_question(client: Client, a: dict[str, Any], _profile: str | None) -> tuple[dict | list, list[str]]:
    patch: dict = {}
    for key in ("stem", "options", "question_type", "body_mode", "figures", "regions", "answer", "analysis"):
        if key in a and a.get(key) is not None:
            patch[key] = a[key]
    agent = str(a.get("agent") or client.agent or "AI 助手").strip()
    return edit_library(
        client,
        str(a.get("ref") or ""),
        patch,
        agent=agent,
        dry_run=bool(a.get("dry_run", False)),
    ), []


def _handle_list_library_trash(client: Client, a: dict[str, Any], _profile: str | None) -> tuple[dict | list, list[str]]:
    return cmd_library_trash(client, _ns(summary=bool(a.get("summary", False)))), []


def _handle_withdraw_library_question(client: Client, a: dict[str, Any], _profile: str | None) -> tuple[dict | list, list[str]]:
    return cmd_withdraw(client, _ns(refs=list(a.get("refs") or []))), []


def _handle_restore_library_question(client: Client, a: dict[str, Any], _profile: str | None) -> tuple[dict | list, list[str]]:
    return cmd_restore(client, _ns(refs=list(a.get("refs") or []))), []


def _handle_purge_library_question(client: Client, a: dict[str, Any], _profile: str | None) -> tuple[dict | list, list[str]]:
    return cmd_purge(client, _ns(refs=list(a.get("refs") or []), confirm=bool(a.get("confirm", False)))), []


def _handle_stage_figure_restoration(client: Client, a: dict[str, Any], _profile: str | None) -> tuple[dict | list, list[str]]:
    return cmd_stage_figure(
        client,
        _ns(
            file=a.get("staged_path"),
            question_id=a.get("question_id"),
            publication_id=a.get("publication_id"),
            action=a.get("action", "replace"),
            figure_index=a.get("figure_index"),
            slot=a.get("slot", "stem"),
            caption=a.get("caption"),
            note=a.get("note"),
            source_asset=a.get("source_asset"),
            agent=a.get("agent"),
        ),
    ), []


def _handle_material_handoff(client: Client, a: dict[str, Any], _profile: str | None) -> tuple[dict | list, list[str]]:
    return cmd_handoff(client, _ns(paper_id=a.get("paper_id"))), []


def _handle_where_is_the_teacher(client: Client, a: dict[str, Any], _profile: str | None) -> tuple[dict | list, list[str]]:
    return cmd_whereami(client, _ns()), []


def _handle_look_at_screen(client: Client, a: dict[str, Any], _profile: str | None) -> tuple[dict | list, list[str]]:
    params = {
        "detail": "full" if a.get("detail") == "full" else "summary",
        "focus": str(a.get("focus") or ""),
        "wait": max(0, min(int(a.get("wait") or 0), 3)),
        "tab": str(a.get("tab") or ""),
    }
    data = ui_get(client, "/api/ui/agent/state?" + urllib.parse.urlencode(params), timeout=15)
    return {"__mcp_text__": str(data.get("text") or ""), "meta": data.get("meta") or {}}, []


def _handle_wait_for_screen_change(client: Client, a: dict[str, Any], _profile: str | None) -> tuple[dict | list, list[str]]:
    timeout = max(1, min(int(a.get("timeout") or 20), 25))
    data = ui_post(
        client,
        "/api/ui/agent/wait",
        {"since": int(a.get("since") or 0), "timeout": timeout, "tab": str(a.get("tab") or "")},
        timeout=timeout + 10,
    )
    text = str(data.get("text") or "")
    if not data.get("changed"):
        meta = data.get("meta") or {}
        text = f"界面在等待时间内没有变化（快照 #{meta.get('revision', '?')}）。"
    return {"__mcp_text__": text, "meta": data.get("meta") or {}}, []


def register(reg: McpRegistry) -> None:
    """备份、拓展任务、协同认领、提案工作台、已入库改题/回收站与界面只读观察。"""
    reg.add(
        "create_backup",
            "按用户要求打包备份题库或指定试卷/文件夹到本地目标目录。",
            _schema(
                {
                    "dest": {"type": "string", "description": "备份包保存的本机绝对目录"},
                    "papers": {
                        "type": "array",
                        "items": {"type": "string"},
                        "description": "可选：只备份指定的试卷 UUID 列表",
                    },
                    "folders": {
                        "type": "array",
                        "items": {"type": "string"},
                        "description": "可选：只备份指定的标签或目录 UUID 列表",
                    },
                },
                ["dest"],
            ),
        _handle_create_backup,
    )
    reg.add(
        "configure_features",
            "只读查看标签/参考答案开关，或按用户明确生成需求启用/关闭。默认关闭；不配置API、不生成内容。",
            _schema(
                {
                    "enable": {"type": "array", "items": {"type": "string", "enum": list(ENRICH_FEATURES)}},
                    "disable": {"type": "array", "items": {"type": "string", "enum": list(ENRICH_FEATURES)}},
                }
            ),
        _handle_configure_features,
    )
    reg.add(
        "list_enrichment_tasks",
            "查看待当前助手自己完成的标签/参考答案任务。不自动启用功能或调用云模型。ids是入库题UUID。",
            _schema(
                {
                    "ids": {"type": "array", "maxItems": 500, "items": {"type": "string"}},
                    "limit": {"type": "integer", "minimum": 1, "maximum": 50},
                }
            ),
        _handle_list_enrichment_tasks,
    )
    reg.add(
        "configure_enrichment_auto",
            "查看或明确设置新题入库后自动排队标签/参考答案（默认关闭）。不改功能开关、模型、API或旧题；助手继续领任务完成。",
            _schema({"tags": {"type": "boolean"}, "answer": {"type": "boolean"}}),
        _handle_configure_enrichment_auto,
    )
    reg.add(
        "prepare_enrichment",
            "为指定入库题准备标签或参考答案任务，返回题面、原卷/配图、知识点目录、prompt和fingerprint。当前助手自己看图完成，不调用API。",
            _schema(
                {
                    "publication_id": {"type": "string"},
                    "job_id": {"type": "string", "description": "本次待办的精确任务ID；取消或完成后拒绝，不重新创建任务"},
                    "kinds": {
                        "type": "array",
                        "minItems": 1,
                        "maxItems": 2,
                        "items": {"type": "string", "enum": list(ENRICH_KINDS)},
                    },
                    "agent": {"type": "string", "description": "真实助手名称，缺省使用当前MCP客户端名"},
                },
                ["publication_id"],
            ),
        _handle_prepare_enrichment,
    )
    reg.add(
        "submit_enrichment",
            "交回当前助手完成的一种任务。tags从目录选1–3个；答案自己解题复核，仍标未核对。不改原卷答案或审核；过期任务拒绝写入。",
            _schema(
                {
                    "job_id": {"type": "string"},
                    "fingerprint": {"type": "string"},
                    "agent": {"type": "string", "description": "真实助手名称，缺省使用当前MCP客户端名"},
                    "tags": {"type": "array", "minItems": 1, "maxItems": 3, "items": {"type": "string"}},
                    "answer": {"type": "string"},
                    "analysis": {"type": "string"},
                },
                ["job_id", "fingerprint"],
            ),
        _handle_submit_enrichment,
    )
    reg.add(
        "claim_work",
            "领一批助手活。每道活带到期时间；助手中途没了，活会自己回到池子里，别的助手能接着领。",
            _schema(
                {
                    "limit": {"type": "integer", "minimum": 1, "maximum": 50},
                    "kinds": {
                        "type": "array",
                        "minItems": 1,
                        "maxItems": 2,
                        "items": {"type": "string", "enum": list(ENRICH_KINDS)},
                    },
                    "ids": {"type": "array", "maxItems": 500, "items": {"type": "string"}},
                    "agent": {"type": "string", "description": "真实助手名称，缺省使用当前MCP客户端名"},
                }
            ),
        _handle_claim_work,
    )
    reg.add(
        "release_work",
            "把没干完的助手活交回池子，别的助手能接着领。",
            _schema(
                {
                    "ids": {"type": "array", "minItems": 1, "maxItems": 500, "items": {"type": "string"}},
                    "agent": {"type": "string", "description": "真实助手名称，缺省使用当前MCP客户端名"},
                },
                ["ids"],
            ),
        _handle_release_work,
    )
    reg.add(
        "propose_question_change",
            "交一份单题题面改动提案（可选流程，不改原题）：用于希望走提案记录、再由 decide_workbench_proposal/decide_workbench_batch 采纳或拒绝的场景；也可直接用 edit_library_question 改已入库题。严禁用此工具批量灌整本答案书（批量导入标准答案解析请改用 import_solutions）。",
            _schema(
                {
                    "publication_id": {"type": "string", "description": "入库题 UUID"},
                    "fields": {
                        "type": "object",
                        "description": "要改的字段。只写要改的那几项。",
                        "properties": {
                            "stem": {"type": "string"},
                            "options": {"type": "object", "additionalProperties": {"type": "string"}},
                            "question_type": {"type": "string", "enum": list(TYPES)},
                            "answer": {"type": "string"},
                            "analysis": {"type": "string"},
                            "origin": {"type": "string"},
                        },
                    },
                    "agent": {"type": "string", "description": "真实助手名称，缺省使用当前MCP客户端名"},
                },
                ["publication_id", "fields"],
            ),
        _handle_propose_question_change,
    )
    reg.add(
        "import_solutions",
            "批量将已有标准答案书/官方解析直接写入正式题库解析层（LibrarySolution），不动源题卡、不清通过勾、默认不覆盖已有解析且支持整批撤销。严禁用 propose_question_change 批量灌书本答案解析。建议先设 dry_run=true 预览并核对客观/填空题已填写 answer。",
            _schema(
                {
                    "items": {
                        "type": "array",
                        "minItems": 1,
                        "maxItems": 500,
                        "description": "待导入列表：每项含 publication_id（UUID 或 Q-xxxxxxxx 短码）及 answer / analysis（至少填一项）",
                        "items": {
                            "type": "object",
                            "properties": {
                                "publication_id": {"type": "string"},
                                "answer": {"type": "string"},
                                "analysis": {"type": "string"},
                            },
                            "required": ["publication_id"],
                        },
                    },
                    "overwrite": {"type": "boolean", "description": "是否覆盖已有保存解析（默认 false 保护已有解析）"},
                    "dry_run": {
                        "type": "boolean",
                        "description": "是否仅干跑校验和统计预览而不写入（建议首次先设为 true）",
                    },
                    "note": {"type": "string", "description": "本次导入批次说明"},
                    "agent": {"type": "string", "description": "真实助手名称，缺省使用当前MCP客户端名"},
                },
                ["items"],
            ),
        _handle_import_solutions,
    )
    reg.add(
        "list_solution_batches",
            "查看最近的批量解析导入历史批次（可用于核查或整批撤销）。",
            _schema({"limit": {"type": "integer", "minimum": 1, "maximum": 50}}),
        _handle_list_solution_batches,
    )
    reg.add(
        "undo_solutions",
            "整批撤销指定（或最近一次）批量解析导入；若某题后续已被人工另行修改则自动跳过保护。",
            _schema({"batch_id": {"type": "string", "description": "要撤销的批次 UUID（省略则撤销最近一次未撤销批次）"}}),
        _handle_undo_solutions,
    )
    reg.add(
        "read_workbench",
            "读待处理助手提案：待核对真实总数、按助手汇总、谁在干活、老师此刻在哪。include_images=true 时把提案对应的题目原图/配图一并附到返回内容中（默认 limit=10、最多附带 12 张图以防撑爆上下文）。",
            _schema(
                {
                    "limit": {"type": "integer", "minimum": 1, "maximum": 200},
                    "agent": {"type": "string", "description": "按指定助手名称筛选待核对提案"},
                    "scope": {"type": "string", "enum": ["all", "solution_only", "face"], "description": "筛选提案类型"},
                    "include_images": {"type": "boolean", "description": "是否返回并附图题目原图与配图（默认 false）"},
                    "max_images": {
                        "type": "integer",
                        "minimum": 1,
                        "maximum": 40,
                        "description": "include_images=true 时最多附带的图片块数量（默认 12）",
                    },
                }
            ),
        _handle_read_workbench,
    )
    reg.add(
        "decide_workbench_proposal",
            "采纳或拒绝一条待处理提案（含题面、选项、题型、题源改动）。默认 publish=true：采纳题面提案后直接 AI 审核通过并发布新版本生效，无需人工再去点。",
            _schema(
                {
                    "proposal_id": {"type": "string", "description": "提案 UUID"},
                    "action": {"type": "string", "enum": ["accept", "reject"]},
                    "publish": {
                        "type": "boolean",
                        "description": "采纳题面提案时是否直接 AI 审核通过并发布正式新版本（默认 true）",
                    },
                    "reason": {"type": "string", "description": "拒绝理由或备注"},
                    "by": {"type": "string", "description": "处理人/助手署名，缺省用当前 MCP 客户端名"},
                },
                ["proposal_id", "action"],
            ),
        _handle_decide_workbench_proposal,
    )
    reg.add(
        "decide_workbench_batch",
            "批量采纳或拒绝待处理提案（含题面改动），可按助手、范围或指定提案 ID 筛选。默认 publish=true 直接发布新版本生效。",
            _schema(
                {
                    "action": {"type": "string", "enum": ["accept", "reject"]},
                    "proposal_ids": {"type": "array", "items": {"type": "string"}, "description": "指定提案 UUID 列表"},
                    "agent": {"type": "string", "description": "按来源助手筛选"},
                    "scope": {"type": "string", "enum": ["all", "solution_only", "face"], "description": "默认 all"},
                    "publish": {
                        "type": "boolean",
                        "description": "采纳题面提案时是否直接 AI 审核通过并发布正式新版本（默认 true）",
                    },
                    "reason": {"type": "string", "description": "拒绝理由或备注"},
                    "by": {"type": "string", "description": "处理人/助手署名"},
                    "dry_run": {"type": "boolean", "description": "只预览会处理哪些提案，不写入"},
                },
                ["action"],
            ),
        _handle_decide_workbench_batch,
    )
    reg.add(
        "edit_library_question",
            "直接编辑已入库题目并生成新版本：题面、选项、题型、正文模式、配图、原卷范围、答案、解析均可改；传入 dry_run=true 只预览。",
            _schema(
                {
                    "ref": {"type": "string", "description": "Q-xxxxxxxx、UUID 或完整定位文本"},
                    "stem": {"type": "string"},
                    "options": {"type": "object", "additionalProperties": {"type": "string"}, "description": "A–H 选项对象"},
                    "question_type": {"type": "string", "enum": list(TYPES)},
                    "body_mode": {"type": "string", "enum": ["text", "source_image"]},
                    "figures": {"type": "array", "items": {"type": "object"}},
                    "regions": {"type": "array", "items": {"type": "object"}},
                    "answer": {"type": "string"},
                    "analysis": {"type": "string"},
                    "agent": {"type": "string", "description": "真实助手名称，缺省使用当前 MCP 客户端名"},
                    "dry_run": {"type": "boolean"},
                },
                ["ref"],
            ),
        _handle_edit_library_question,
    )
    reg.add(
        "list_library_trash",
            "查看题库回收站：已下架题目与归档资料；summary=true 只返回计数。",
            _schema({"summary": {"type": "boolean"}}),
        _handle_list_library_trash,
    )
    reg.add(
        "withdraw_library_question",
            "把题目从题库撤回（移入回收站），支持多道题。",
            _schema({"refs": {"type": "array", "items": {"type": "string"}, "minItems": 1}}, ["refs"]),
        _handle_withdraw_library_question,
    )
    reg.add(
        "restore_library_question",
            "从回收站恢复已撤回的题目。",
            _schema({"refs": {"type": "array", "items": {"type": "string"}, "minItems": 1}}, ["refs"]),
        _handle_restore_library_question,
    )
    reg.add(
        "purge_library_question",
            "永久删除回收站里的题目及磁盘文件（不可恢复）。必须显式传 confirm=true。",
            _schema(
                {
                    "refs": {"type": "array", "items": {"type": "string"}, "minItems": 1},
                    "confirm": {"type": "boolean", "description": "必须为 true 才会永久删除"},
                },
                ["refs", "confirm"],
            ),
        _handle_purge_library_question,
    )
    reg.add(
        "stage_figure_restoration",
            "暂存一张清稿图供老师并排对照（采纳前绝不改动草稿或入库题面）。",
            _schema(
                {
                    "staged_path": {"type": "string", "description": "暂存清稿图本地文件路径"},
                    "question_id": {"type": "integer", "description": "草稿题卡 ID（与 publication_id 二选一）"},
                    "publication_id": {"type": "string", "description": "已入库题目 UUID（与 question_id 二选一）"},
                    "action": {"type": "string", "enum": ["replace", "add"], "description": "默认 replace"},
                    "figure_index": {"type": "integer", "minimum": 1, "description": "replace 模式下的 1-based 配图序号"},
                    "slot": {"type": "string", "description": "add 模式下的槽位（stem 或 A–E）"},
                    "caption": {"type": "string", "description": "可选图题"},
                    "note": {"type": "string", "description": "可选说明"},
                    "source_asset": {"type": "string", "description": "可选原图标识"},
                    "agent": {"type": "string", "description": "助手名称"},
                },
                ["staged_path"],
            ),
        _handle_stage_figure_restoration,
    )
    reg.add(
        "material_handoff",
            "读取某份资料的交接单：待审草稿题、存疑项、暂存清稿图与待核对提案一屏汇总（只读）。",
            _schema({"paper_id": {"type": "string", "description": "资料/试卷 UUID"}}, ["paper_id"]),
        _handle_material_handoff,
    )
    reg.add(
        "where_is_the_teacher", "问一句老师此刻在哪、你刚提的改动有没有被否决。", _schema({}),
        _handle_where_is_the_teacher,
    )
    reg.add(
        "look_at_screen",
            "看软件当前界面（只读）。返回文字界面树：页面、弹窗、可点控件、禁用/隐藏原因、提示和最近操作；"
            "不是截图。ref 只对当前快照有效。只用于调试；改题、处理提案、审核入库、撤回/恢复/删除请用题库接口。",
            _schema(
                {
                    "detail": {
                        "type": "string",
                        "enum": ["summary", "full"],
                        "description": "summary 默认；full 连正文一起看",
                    },
                    "focus": {"type": "string", "description": "只看某个 ref 所在的这一块，例如 e20"},
                    "wait": {"type": "integer", "minimum": 0, "maximum": 3, "description": "等页面刷新最多几秒"},
                    "tab": {"type": "string", "description": "标签页；默认最近活跃的窗口页面"},
                }
            ),
        _handle_look_at_screen,
    )
    reg.add(
        "wait_for_screen_change",
            "等界面变化（最多 25 秒）。适合点完保存或等待加载后确认结果；返回变化后的文字快照。",
            _schema(
                {
                    "since": {"type": "integer", "minimum": 0, "description": "上一次快照的 revision"},
                    "timeout": {"type": "integer", "minimum": 1, "maximum": 25},
                    "tab": {"type": "string"},
                }
            ),
        _handle_wait_for_screen_change,
    )
