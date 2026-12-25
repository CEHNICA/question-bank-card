"""MCP 工具模块：intake。"""

from __future__ import annotations

from typing import Any

from ..core import FILTERS, TYPES, Client, CliError, card_summary, find_paper, paper_detail
from ..fast_intake import cmd_fast_intake
from ..ingest import (
    card_detail,
    card_detail_from_detail,
    cmd_approve,
    cmd_batch_fix,
    cmd_cards,
    cmd_fix,
    cmd_papers,
    cmd_publish,
    cmd_reread,
    cmd_unapprove,
    cmd_upload,
    paper_summary,
    wait_for,
)
from ..scanning import cmd_blocks, cmd_confirm_structure, cmd_layout, cmd_pages, cmd_read_cuts
from .registry import CARD, PAPER, McpRegistry, _card_image_paths, _ns, _schema


def _handle_list_papers(client: Client, a: dict[str, Any], _profile: str | None) -> tuple[dict | list, list[str]]:
    return cmd_papers(client, _ns()), []


def _handle_fast_intake_paper(client: Client, a: dict[str, Any], _profile: str | None) -> tuple[dict | list, list[str]]:
    timeout = a.get("timeout")
    timeout = 900 if timeout is None else int(timeout)
    return cmd_fast_intake(
        client,
        _ns(
            files=a.get("paths") or [],
            paper=a.get("paper") or "",
            book=bool(a.get("book")),
            parse_mode=a.get("parse_mode") or "auto",
            strategy=a.get("strategy") or "auto",
            allow_cloud=a.get("allow_cloud") is True,
            budget=a.get("budget"),
            timeout=min(900, max(5, timeout)),
            json=True,
        ),
    ), []


def _handle_upload_paper(client: Client, a: dict[str, Any], _profile: str | None) -> tuple[dict | list, list[str]]:
    return cmd_upload(
        client,
        _ns(
            files=a.get("paths") or [],
            book=bool(a.get("book")),
            parse_mode=a.get("parse_mode"),
            allow_cloud=a.get("allow_cloud") is True,
            cut_only=bool(a.get("cut_only")),
            scan_only=bool(a.get("scan_only")),
            archive_only=bool(a.get("archive_only")),
            wait=False,
            timeout=0,
        ),
    ), []


def _handle_wait_paper(client: Client, a: dict[str, Any], _profile: str | None) -> tuple[dict | list, list[str]]:
    return wait_for(
        client, find_paper(client, a.get("paper", "")), min(600, int(a.get("timeout") or 300)), quiet=True
    ), []


def _handle_list_cards(client: Client, a: dict[str, Any], _profile: str | None) -> tuple[dict | list, list[str]]:
    return cmd_cards(
        client, _ns(paper=a.get("paper", ""), filter=a.get("filter") or "all", summary=bool(a.get("summary")))
    ), []


def _handle_show_card(client: Client, a: dict[str, Any], _profile: str | None) -> tuple[dict | list, list[str]]:
    if a.get("cards") is not None:
        if a.get("card"):
            raise CliError("card 和 cards 只传一个。")
        cards = a.get("cards")
        if not isinstance(cards, list) or not cards:
            raise CliError("cards 必须是非空的题号数组。")
        refs = [str(ref) for ref in cards]
    elif a.get("card") not in (None, ""):
        refs = [str(a.get("card"))]
    else:
        raise CliError("请提供 card 或 cards。")
    if len(refs) == 1:
        result = card_detail(client, a.get("paper", ""), refs[0])
        return result, _card_image_paths(result)
    paper = find_paper(client, a.get("paper", ""))
    detail = paper_detail(client, paper)
    results = [card_detail_from_detail(client, detail, ref) for ref in refs]
    paths: list[str] = []
    for item in results:
        paths.extend(_card_image_paths(item))
    return {"paper": paper_summary(detail["paper"]), "cards": results}, paths


def _handle_fix_card(client: Client, a: dict[str, Any], _profile: str | None) -> tuple[dict | list, list[str]]:
    options = a.get("options") or {}
    return cmd_fix(
        client,
        _ns(
            paper=a.get("paper", ""),
            card=a.get("card", ""),
            stem=a.get("stem"),
            stem_file=None,
            option=[f"{key}={value}" for key, value in options.items() if str(value).strip()],
            clear_option=[key for key, value in options.items() if not str(value).strip()],
            type=a.get("type"),
            answer=a.get("answer"),
            analysis=a.get("analysis"),
            origin=a.get("origin"),
            section=a.get("section"),
            link=a.get("links") or [],
            clear_links=bool(a.get("clear_links")),
        ),
    ), []


def _handle_batch_fix_cards(client: Client, a: dict[str, Any], _profile: str | None) -> tuple[dict | list, list[str]]:
    return cmd_batch_fix(
        client, _ns(paper=a.get("paper", ""), items=a.get("items"), file=None, force=bool(a.get("force")))
    ), []


def _handle_approve_cards(client: Client, a: dict[str, Any], _profile: str | None) -> tuple[dict | list, list[str]]:
    return cmd_approve(
        client,
        _ns(
            paper=a.get("paper", ""),
            cards=a.get("cards") or [],
            green=bool(a.get("green")),
            text_only=False,
            apply=False,
        ),
    ), []


def _handle_approve_text_direct_cards(client: Client, a: dict[str, Any], _profile: str | None) -> tuple[dict | list, list[str]]:
    return cmd_approve(
        client, _ns(paper=a.get("paper", ""), cards=[], green=False, text_only=True, apply=bool(a.get("apply")))
    ), []


def _handle_unapprove_card(client: Client, a: dict[str, Any], _profile: str | None) -> tuple[dict | list, list[str]]:
    return cmd_unapprove(client, _ns(paper=a.get("paper", ""), card=a.get("card", ""))), []


def _handle_reread_card(client: Client, a: dict[str, Any], _profile: str | None) -> tuple[dict | list, list[str]]:
    return cmd_reread(client, _ns(paper=a.get("paper", ""), card=a.get("card", ""))), []


def _handle_publish_paper(client: Client, a: dict[str, Any], _profile: str | None) -> tuple[dict | list, list[str]]:
    return cmd_publish(client, _ns(paper=a.get("paper", ""))), []


def _handle_get_paper_pages(client: Client, a: dict[str, Any], _profile: str | None) -> tuple[dict | list, list[str]]:
    result = cmd_pages(
        client, _ns(paper=a.get("paper", ""), pages=a.get("pages"), grid=bool(a.get("grid")), out=None)
    )
    all_paths = list(result.get("image_paths") or [])
    attached = all_paths[:8]
    result["attached_count"] = len(attached)
    result["truncated"] = len(all_paths) > 8
    return result, attached


def _handle_get_paper_blocks(client: Client, a: dict[str, Any], _profile: str | None) -> tuple[dict | list, list[str]]:
    return cmd_blocks(client, _ns(paper=a.get("paper", ""), pages=a.get("pages"))), []


def _handle_cut_questions(client: Client, a: dict[str, Any], _profile: str | None) -> tuple[dict | list, list[str]]:
    paper = find_paper(client, a.get("paper", ""))
    body = {k: v for k, v in a.items() if k != "paper" and v is not None}
    body.setdefault("agent", client.agent)
    resp = client.post(f"/api/papers/{paper['id']}/agent-cut", body)
    created_set = set(resp.get("created_ids") or [])
    return {
        "paper": paper_summary(resp["paper"]),
        "layout_revision": resp.get("layout_revision"),
        "operation_id": (resp.get("operation") or {}).get("id"),
        "already_applied": bool(resp.get("already_applied")),
        "snapped_questions": int(((resp.get("operation") or {}).get("after_snapshot") or {}).get("snapped_questions") or 0),
        "created_ids": resp.get("created_ids") or [],
        "replaced_ids": resp.get("replaced_ids") or [],
        "skipped_protected": resp.get("skipped_protected") or [],
        "questions": [card_summary(q) for q in (resp.get("questions") or []) if q.get("id") in created_set],
    }, []


def _handle_edit_question_layout(client: Client, a: dict[str, Any], _profile: str | None) -> tuple[dict | list, list[str]]:
    action = a.get("action")
    region_strs = [
        f"{r['page_idx']}:{','.join(str(v) for v in r['bbox'])}"
        for r in (a.get("regions") or [])
        if isinstance(r, dict) and "page_idx" in r and isinstance(r.get("bbox"), list)
    ]
    part_strs = []
    if action == "split" and isinstance(a.get("targets"), list):
        for t in a["targets"]:
            if isinstance(t, dict) and isinstance(t.get("regions"), list):
                segs = [
                    f"{r['page_idx']}:{','.join(str(v) for v in r['bbox'])}"
                    for r in t["regions"]
                    if isinstance(r, dict) and "page_idx" in r and isinstance(r.get("bbox"), list)
                ]
                if segs:
                    part_strs.append(";".join(segs))
    return cmd_layout(
        client,
        _ns(
            paper=a.get("paper", ""),
            layout_action=action,
            card=a.get("card"),
            cards=a.get("cards") or [],
            region=region_strs,
            part=part_strs,
            number=a.get("number"),
            operation_id=a.get("operation_id"),
            file=None,
        ),
    ), []


def _handle_confirm_paper_structure(client: Client, a: dict[str, Any], _profile: str | None) -> tuple[dict | list, list[str]]:
    return cmd_confirm_structure(client, _ns(paper=a.get("paper", ""), wait=False, timeout=0)), []


def _handle_read_cut_questions(client: Client, a: dict[str, Any], _profile: str | None) -> tuple[dict | list, list[str]]:
    return cmd_read_cuts(
        client,
        _ns(
            paper=a.get("paper", ""),
            cards=a.get("cards") or [],
            wait=bool(a.get("wait")),
            timeout=int(a.get("timeout") or 1800),
        ),
    ), []


def register_intake(reg: McpRegistry) -> None:
    """试卷上传、快速录卷、题卡查看与修改。"""
    reg.add(
        "list_papers", "列出所有试卷和进度。", _schema({}),
        _handle_list_papers,
    )
    reg.add(
        "fast_intake_paper",
            "调用软件「API 配置」中的看图模型整页直出结构化试卷（适合 >8 页大卷、纯文本客户端或用户明确要求软件后台跑；常规 ≤8 页且当前助手能看图时优先用 upload_paper + get_paper_pages + cut_questions(snap_blocks=true) 省软件 API 额度）："
            "上传照片/PDF（或传已有试卷 paper）→ 块引导整页单遍直出 → 规则后处理与黄卡局部重读 → 返回待核对题卡、疑点与统计。"
            "必须显式 allow_cloud=true（已得到使用者同意把原卷发送给软件配置的看图模型）；只生成待核对题卡，不自动通过或入库。",
            _schema(
                {
                    "paths": {"type": "array", "items": {"type": "string"}, "description": "本机文件完整路径（与 paper 二选一）"},
                    "paper": PAPER,
                    "book": {"type": "boolean", "description": "是一本教材/讲义而不是一份试卷"},
                    "parse_mode": {
                        "type": "string",
                        "enum": ["auto", "native", "mineru"],
                        "description": (
                            "默认 auto：配置了 MinerU 后台扫描，否则 native；"
                            "native 不调用也不等待 MinerU（扫描件直接纯视觉）；"
                            "mineru 明确云解析，后端单次等块走块引导基线（CLI/MCP 侧不再重复空等）"
                        ),
                    },
                    "strategy": {
                        "type": "string",
                        "enum": ["auto", "block_guided", "vision_then_snap"],
                        "description": (
                            "可选整页直出策略：默认 auto（沿用最稳的 block_guided 块引导）；"
                            "block_guided 后端单次等块后块引导；"
                            "vision_then_snap 可选提速模式，零等待立即纯视觉、块到后只做本地题框/配图校准不重调模型"
                        ),
                    },
                    "allow_cloud": {
                        "type": "boolean",
                        "description": "必须为 true：已得到使用者明确同意把原卷发送给当前配置的看图模型",
                    },
                    "budget": {"type": "integer", "minimum": 1, "maximum": 200, "description": "总调用上限，省略按页数估算"},
                    "timeout": {"type": "integer", "minimum": 5, "maximum": 900, "description": "最多等待秒数，省略 900"},
                }
            ),
        _handle_fast_intake_paper,
    )
    reg.add(
        "upload_paper",
            "上传一份试卷（PDF、Word，或几张照片合成一份）。常规 ≤8 页由助手亲自看图直录时先用此工具（manual 或 mineru+scan_only）再 get_paper_pages + cut_questions(snap_blocks=true)；大卷/后台自动识读用 fast_intake_paper。",
            _schema(
                {
                    "paths": {"type": "array", "items": {"type": "string"}, "description": "本机文件的完整路径"},
                    "book": {"type": "boolean", "description": "是一本书/讲义而不是一份试卷"},
                    "parse_mode": {
                        "type": "string",
                        "enum": ["auto", "manual", "native", "mineru"],
                        "description": "默认auto先处理本地文字，无可靠题卡则手工；manual手工；native本地文字；mineru明确云解析",
                    },
                    "allow_cloud": {
                        "type": "boolean",
                        "description": "默认false；明确同意auto本地无可靠结果时尝试已配置MinerU，不另选付费服务",
                    },
                    "cut_only": {"type": "boolean", "description": "默认false；只切题不调用看图识读，保留原图题卡"},
                    "scan_only": {
                        "type": "boolean",
                        "description": "默认false；仅保留原页及版面扫描块(blocks)，跳过自动切题与自动分组停在READY，供助手自主探查切题",
                    },
                    "archive_only": {
                        "type": "boolean",
                        "description": "默认false；仅收档入库（跳过切题与识读队列），原卷立即就绪供浏览和按需抽题",
                    },
                },
                ["paths"],
            ),
        _handle_upload_paper,
    )
    reg.add(
        "wait_paper",
            "等一份试卷读完（最多等 timeout 秒，没读完可以再调一次）。",
            _schema({"paper": PAPER, "timeout": {"type": "integer", "minimum": 5, "maximum": 600}}, ["paper"]),
        _handle_wait_paper,
    )
    reg.add(
        "list_cards",
            "列出一份试卷的题卡和疑点。filter：todo 需逐题核对、green 识读完成未通过、approved、ai、human、all；summary=true 时只返回汇总统计。",
            _schema(
                {
                    "paper": PAPER,
                    "filter": {"type": "string", "enum": list(FILTERS)},
                    "summary": {"type": "boolean", "description": "是否仅返回状态与疑点统计"},
                },
                ["paper"],
            ),
        _handle_list_cards,
    )
    reg.add(
        "show_card",
            "看一道或几道题：读出的文字、疑点、识读记录，以及原卷截图（有候选图时另给一张标了 图1、图2… 的截图）和配图。"
            "一次看多道题传 cards 数组（试卷详情只查一次，裁片/配图一次导出），配清图时省往返。",
            _schema(
                {
                    "paper": PAPER,
                    "card": CARD,
                    "cards": {
                        "type": "array",
                        "items": CARD,
                        "minItems": 2,
                        "description": "一次看多道题（与 card 二选一），如 [\"3\", \"5\", \"12\"]",
                    },
                },
                ["paper"],
            ),
        _handle_show_card,
    )
    reg.add(
        "fix_card",
            "改一道题的文字。只传要改的字段；公式用 $...$ 包住的 LaTeX；表格用 Markdown。",
            _schema(
                {
                    "paper": PAPER,
                    "card": CARD,
                    "stem": {"type": "string"},
                    "options": {
                        "type": "object",
                        "description": '要改的选项，例如 {"B": "-3"}；值为空字符串表示删掉该选项',
                        "additionalProperties": {"type": "string"},
                    },
                    "type": {"type": "string", "enum": list(TYPES), "description": "只传 type 时只改题型"},
                    "answer": {"type": "string"},
                    "analysis": {"type": "string"},
                    "origin": {"type": "string", "description": "题源：题干前印的出处，如“2026××中学月考”"},
                    "section": {"type": "string", "description": "章节小节目录（如 第1章 / 1.1 或 第1节 公式法 · 例题）"},
                    "links": {
                        "type": "array",
                        "description": "参考讲解链接；每条含 url，可选 label 与 published_at（YYYY-MM-DD）",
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
                    "clear_links": {"type": "boolean", "description": "清空本题参考链接"},
                },
                ["paper", "card"],
            ),
        _handle_fix_card,
    )
    reg.add(
        "batch_fix_cards",
            "批量修改同一份试卷的多道草稿题（单次最多 500 条）。逐条独立执行并汇总成功/失败明细；严格遵守红线，已入库题自动跳过拒绝而不篡改正式题库。",
            _schema(
                {
                    "paper": PAPER,
                    "items": {
                        "type": "array",
                        "minItems": 1,
                        "maxItems": 500,
                        "description": "待改草稿题列表，每项须含 card（题号或 #id），以及 stem/options/type/answer/analysis/origin/section/links/clear_links/force 等要改字段",
                        "items": {
                            "type": "object",
                            "properties": {
                                "card": CARD,
                                "stem": {"type": "string"},
                                "options": {
                                    "type": "object",
                                    "description": '选项映射，例如 {"B": "-3"}；值为空字符串表示删掉该选项',
                                    "additionalProperties": {"type": "string"},
                                },
                                "type": {"type": "string", "enum": list(TYPES)},
                                "answer": {"type": "string"},
                                "analysis": {"type": "string"},
                                "origin": {"type": "string"},
                                "section": {"type": "string"},
                                "links": {
                                    "type": "array",
                                    "items": {
                                        "type": "object",
                                        "properties": {
                                            "url": {"type": "string"},
                                            "label": {"type": "string"},
                                            "published_at": {"type": "string"},
                                            "t": {"type": "integer"},
                                            "t_end": {"type": "integer"},
                                        },
                                        "required": ["url"],
                                    },
                                },
                                "clear_links": {"type": "boolean"},
                                "force": {"type": "boolean"},
                            },
                            "required": ["card"],
                            "additionalProperties": False,
                        },
                    },
                    "force": {
                        "type": "boolean",
                        "description": "默认 false；是否允许修改人工通过的草稿题（仍严格拒绝已入库题）",
                    },
                },
                ["paper", "items"],
            ),
        _handle_batch_fix_cards,
    )


def register_review(reg: McpRegistry) -> None:
    """题卡审核、重读与入库发布。"""
    reg.add(
        "approve_cards",
            "逐题对照原卷无误后打勾（记为 AI 通过）。cards 写题号；green=true 一起通过已核对的绿卡。",
            _schema(
                {"paper": PAPER, "cards": {"type": "array", "items": {"type": "string"}}, "green": {"type": "boolean"}},
                ["paper"],
            ),
        _handle_approve_cards,
    )
    reg.add(
        "approve_text_direct_cards",
            "只批量通过纯文字直切题（助手切题并直接录入文字，无图、无候选图、无其他疑点）。默认只预览，apply=true 才通过并入库；记为 AI 审核，不冒充人工。",
            _schema(
                {"paper": PAPER, "apply": {"type": "boolean", "description": "false/不传只预览；true 才真正通过并入库"}},
                ["paper"],
            ),
        _handle_approve_text_direct_cards,
    )
    reg.add(
        "unapprove_card",
            "撤销自己（AI）打的勾。人工通过的不能撤。",
            _schema({"paper": PAPER, "card": CARD}, ["paper", "card"]),
        _handle_unapprove_card,
    )
    reg.add(
        "reread_card", "让题有据的读题模型重读一道题。", _schema({"paper": PAPER, "card": CARD}, ["paper", "card"]),
        _handle_reread_card,
    )
    reg.add(
        "publish_paper", "把已通过的题入库（AI 通过的题在题库里标着“AI 审核”）。", _schema({"paper": PAPER}, ["paper"]),
        _handle_publish_paper,
    )


def register_scanning(reg: McpRegistry) -> None:
    """页面切题、版面编辑与结构确认。"""
    reg.add(
        "get_paper_pages",
            "导出指定页的原页高清截图（可选叠加 0–1000 网格），单次最多附加 8 张图片。",
            _schema(
                {
                    "paper": PAPER,
                    "pages": {
                        "type": "string",
                        "description": '页码范围（从0起，如 "0,1" 或 "0-3"）；不传则从第0页起取最多8页',
                    },
                    "grid": {"type": "boolean", "description": "是否在图像副本上绘制 0–1000 归一化坐标网格"},
                },
                ["paper"],
            ),
        _handle_get_paper_pages,
    )
    reg.add(
        "get_paper_blocks",
            "获取资料已扫描的版面块（MinerU/本地文字层文本、表格Markdown、bbox坐标及suggested_scopes结构）。",
            _schema(
                {"paper": PAPER, "pages": {"type": "string", "description": '可选，只看某几页（如 "0,1" 或 "0-5"）'}},
                ["paper"],
            ),
        _handle_get_paper_blocks,
    )
    reg.add(
        "cut_questions",
            "助手批量切分题卡（适合当前助手亲自看图直录，无需软件看图 Key），支持双轨：传入 stem 直接跳过OCR录为文字题；不传 stem 存为原图题卡（可后续调 read_cut_questions）。"
            "原卷已有 MinerU/本地版面块时可传 snap_blocks=true 纯本机把粗框与配图吸附到版面块。支持安全重切 replace_scope。",
            _schema(
                {
                    "paper": PAPER,
                    "questions": {
                        "type": "array",
                        "description": "1–500 道待建题卡：每项需包含 regions:[{page_idx, bbox}]；可选 figures/confirm_no_figure/number/group_id/group_title/section/source_kind/question_type/stem/options/answer/analysis/origin",
                        "items": {"type": "object"},
                    },
                    "snap_blocks": {
                        "type": "boolean",
                        "description": "默认 false；为 true 且原卷已有 MinerU/本地版面块时，纯本机把助手给的粗框与配图自动吸附到高精度版面块（不重调模型改写文字）",
                    },
                    "replace_scope": {
                        "type": "string",
                        "enum": ["none", "page", "group", "paper", "question_ids"],
                        "description": "重切范围（默认none）。仅替换未审核、未入库、未编辑的旧草稿，受保护题卡绝不删除",
                    },
                    "replace_pages": {
                        "type": "array",
                        "items": {"type": "integer"},
                        "description": "replace_scope=page 时指定页码",
                    },
                    "replace_group_id": {"type": "integer", "description": "replace_scope=group 时指定题组 ID"},
                    "replace_question_ids": {
                        "type": "array",
                        "items": {"type": "integer"},
                        "description": "replace_scope=question_ids 时指定旧题 ID",
                    },
                    "layout_revision": {"type": "integer", "description": "可选乐观锁版本号"},
                    "agent": {"type": "string"},
                },
                ["paper", "questions"],
            ),
        _handle_cut_questions,
    )
    reg.add(
        "edit_question_layout",
            "调整已切题卡的原卷布局：改范围(regions)、改题号(renumber)、拆题(split)、合题(merge)或撤销(undo)。",
            _schema(
                {
                    "paper": PAPER,
                    "action": {"type": "string", "enum": ["regions", "renumber", "split", "merge", "undo"]},
                    "card": {"type": "string", "description": "源题号或 #id（regions/renumber/split 用）"},
                    "cards": {
                        "type": "array",
                        "items": {"type": "string"},
                        "description": "待合并的多道题号或 #id（merge 用）",
                    },
                    "regions": {
                        "type": "array",
                        "description": "新的 [{page_idx, bbox}]（regions 用）",
                        "items": {"type": "object"},
                    },
                    "number": {"type": "integer", "description": "新题号（renumber/merge 可用）"},
                    "targets": {
                        "type": "array",
                        "description": "拆题目标列表 [{number, regions, question_type}]（split 用）",
                        "items": {"type": "object"},
                    },
                    "operation_id": {"type": "string", "description": "要撤销的操作 UUID（undo 可选）"},
                },
                ["paper", "action"],
            ),
        _handle_edit_question_layout,
    )
    reg.add(
        "confirm_paper_structure",
            "任务因题号重启/疑似合订卷停在 needs_grouping 时：确认属于同一份资料，按建议分组继续切题；重复题号分属不同题组。"
            "确实是多份资料要拆分时不要调用，交给用户在软件里拆分。",
            _schema({"paper": PAPER}, ["paper"]),
        _handle_confirm_paper_structure,
    )
    reg.add(
        "read_cut_questions",
            "把已切好但还是原图状态（source_image）的题卡提交给软件内置看图模型进行识读。",
            _schema(
                {
                    "paper": PAPER,
                    "cards": {
                        "type": "array",
                        "items": {"type": "string"},
                        "description": "指定题号或 #id；不传则识读该资料所有待识读原图题卡",
                    },
                    "wait": {"type": "boolean", "description": "是否阻塞等待识读完成"},
                    "timeout": {"type": "integer", "minimum": 5, "maximum": 1800},
                },
                ["paper"],
            ),
        _handle_read_cut_questions,
    )
